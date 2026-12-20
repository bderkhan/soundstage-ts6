// Stream audio (main process): the sound of the apps the user ticks, or of
// every app except Soundstage. Off until a share dialog asks for it; nothing
// starts, loads or spawns at startup.
//   Windows, apps: one resources/native/soundstage-loopback.exe per ticked
//     app (INCLUDE mode: that app's process tree), plus one in --list mode
//     while a dialog or popover shows the list. Windows, system: Chromium
//     loopback with restrictOwnAudio (Windows 11 keeps Soundstage's own
//     playback out), or one helper in EXCLUDE mode (Windows 10).
//   Linux, apps: a utility process (stream-audio-worker.mjs) records each
//     ticked app's own playback streams through pipewire-pulse
//     (pulse-lite.mjs). Linux, system: the same process runs venmic, which
//     links every app except Soundstage into PipeWire's virtual source
//     "vencord-screen-share"; ui/stream-audio.js captures that. Where the
//     first is refused, venmic links the ticked apps instead ('device': no
//     separate volumes or levels).
// Each app reaches the page as its own 48 kHz stereo 'stream-pcm' chunks of
// 20 ms; ui/pcm-feed-worklet.js applies the volumes and mixes them. An app
// that closes or fails drops out with a notice while the others go on.
// Nothing ever takes its place, and no app is added that was not ticked.
// Audio belongs to one share-picker id: granted with the capture, handed to
// the stream on 'finish', and released on cancel, expiry, failure, stream
// end ('release'), channel change, disconnect or a renderer crash. Process
// IDs and window handles stay in main; the page sees app names and random
// keys only. Nothing is logged.
import {app, utilityProcess} from 'electron'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {release as osRelease} from 'node:os'
import {join} from 'node:path'
import {resolveNative} from './native.mjs'

const linux = process.platform === 'linux' && process.arch === 'x64'
const windows = process.platform === 'win32' && process.arch === 'x64'
// Chromium honours restrictOwnAudio only where Windows can exclude a process
// tree from loopback capture; it is reliable from Windows 11 (build 22000).
const windowsBuild = windows ? Number(osRelease().split('.')[2]) || 0 : 0
// Process loopback: Windows 10 version 2004 (build 19041).
const APPS_BUILD = 19041
export const MAX_APPS = 8 // ticked at once: one helper each on Windows
const MAX_LISTED = 48
const FRAME = 960 // 20 ms at 48 kHz
const MAX_FRAMES = 4800 // a helper packet above 100 ms is a protocol error
const HELPER_CODES = new Set(['READY', 'ERR_OS_TOO_OLD', 'ERR_TARGET_GONE', 'ERR_SELF', 'ERR_DENIED', 'ERR_ACTIVATE', 'ERR_INIT', 'ERR_ARGS', 'ERR_CAPTURE'])

const counts = {workers: 0, helpers: 0}
// Smoke/diagnostics: a fresh start spawns nothing.
export const activity = () => ({...counts})

let instance
// [lane-leave]: everything ends with the connection.
export function stopStreamAudio() { instance?.reset() }

// Helper stdout protocol: 'SSLB', uint32le frame count, then count x 2
// float32le samples. Calls onChunk(Float32Array) with exactly 20 ms (960
// stereo frames) each; returns write(buffer) -> false on a protocol error.
export function createFrameReader(onChunk) {
  let buffer = Buffer.alloc(0), chunk = new Float32Array(FRAME * 2), filled = 0
  return data => {
    buffer = buffer.length ? Buffer.concat([buffer, data]) : data
    while (buffer.length >= 8) {
      if (buffer.toString('ascii', 0, 4) !== 'SSLB') return false
      const count = buffer.readUInt32LE(4)
      if (count > MAX_FRAMES) return false
      const size = 8 + count * 8
      if (buffer.length < size) return true
      const samples = new Float32Array(buffer.buffer.slice(buffer.byteOffset + 8, buffer.byteOffset + size))
      buffer = buffer.subarray(size)
      for (let i = 0; i < samples.length;) {
        const take = Math.min(samples.length - i, chunk.length - filled)
        chunk.set(samples.subarray(i, i + take), filled)
        filled += take
        i += take
        if (filled === chunk.length) {
          onChunk(chunk)
          chunk = new Float32Array(FRAME * 2)
          filled = 0
        }
      }
    }
    return true
  }
}

// --list stdout of the helper (see soundstage-loopback.c). Calls back with
// onApps([{pid, started, under, playing, binary, name}]), onLevels(Map pid ->
// 0..1) and onOwner(hwnd, app | null); returns write(text) -> false on a
// protocol error.
export function createListReader({onApps, onLevels, onOwner}) {
  let rest = '', apps, missing = 0
  const app = (pid, started, binary, name) => ({pid: Number(pid), started, binary, name: name || binary || 'Unknown app'})
  return data => {
    const lines = (rest + data).split('\n')
    rest = lines.pop()
    if (rest.length > 65536) return false
    for (const line of lines) {
      const [kind, ...f] = line.split('\t')
      if (kind === 'APPS' && /^\d{1,2}$/.test(f[0])) { apps = []; missing = Number(f[0]) }
      else if (kind === 'A' && missing > 0 && f.length === 6 && /^\d{1,10}$/.test(f[0]) && /^\d{1,20}$/.test(f[1])) {
        apps.push({...app(f[0], f[1], f[4], f[5]), under: Number(f[2]) || 0, playing: f[3] === '1'})
        missing--
      } else if (kind === 'L') onLevels(new Map(f.map(item => item.split(':').map(Number)).map(([pid, level]) => [pid, Math.min(1, level / 1000 || 0)])))
      else if (kind === 'W' && f.length === 5) onOwner(f[0], f[1] === '0' ? null : app(f[1], f[2], f[3], f[4]))
      else return false
      if (apps && !missing) { onApps(apps); apps = undefined }
    }
    return true
  }
}

const running = pid => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
// Linux: kill(pid, 0) succeeds even for zombies and recycled PIDs. Compare
// state and start time (fields 3 and 22, after the parenthesised name).
function processInfo(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'latin1').replace(/^.*\) /s, '').split(' ')
    return {started: fields[19], exited: /^[ZXx]$/.test(fields[0])}
  } catch { return null }
}
function closed(entry) {
  if (windows) return !running(entry.pid)
  if (!entry.started) return false // no local process to compare
  const now = processInfo(entry.pid)
  return now ? now.exited || now.started !== entry.started : !running(entry.pid)
}

export function installStreamAudio({win, isLive, picker, resourcesPath = process.resourcesPath}) {
  const contents = win.webContents
  // Picker/stream id -> {mode, via, owner, state, code?, helper? (system),
  //   picks?: Map(appKey -> {key, name, state, code?, helper?}), wants?: Set(name)}
  // Pick states: 'live', 'idle' (running, not playing), 'included' (part of
  // another ticked app's process tree), 'gone' and 'failed' (silent for good).
  const sessions = new Map()
  const watchers = new Map() // picker/stream id -> {levels}: who shows the app list
  // Apps playing sound now or lately: appKey -> {key, identity, pid, started,
  // name, binary, playing, inputs: [pulse stream index], under, sandboxed, window}
  const directory = new Map()
  let worker // {child, seq, pending, ready}
  let lister // Windows: the --list helper
  let sweeper

  const page = () => !win.isDestroyed() && !contents.isDestroyed()
  const tell = (channel, value) => { if (page()) contents.send(channel, value) }
  // rest: is any other ticked app of this stream still heard (or awaited)?
  const pickState = (id, pick, value, code) => {
    if (pick.state === value) return
    pick.state = value
    pick.code = code
    const session = sessions.get(id)
    tell('stream-audio-state', {id, app: {key: pick.key, name: pick.name}, state: value, rest: !!session?.picks && heard(session), ...(code && {code})})
  }

  // Every process Electron runs for Soundstage (browser, GPU, audio service,
  // renderers, utilities). Their playback is never offered or captured.
  function ownPids() {
    const pids = new Set([process.pid])
    try { for (const metric of app.getAppMetrics()) if (Number.isInteger(metric.pid)) pids.add(metric.pid) } catch { /* main only */ }
    return pids
  }

  // ---------- the app list ----------
  const picked = key => [...sessions.values()].some(session => session.picks?.has(key))
  const listed = () => [...directory.values()].map(({key, name, binary, playing, under, window, started}) =>
    ({key, name, binary, playing, ...(linux && !started && {untracked: true}), ...(window && {window}), ...(under && {under: byPid(under)?.key})}))
  const byPid = pid => [...directory.values()].find(entry => entry.pid === pid)
  function remember(entry) {
    let known = [...directory.values()].find(other => other.identity === entry.identity)
    if (!known) {
      if (directory.size >= MAX_LISTED) return null
      known = {key: randomUUID(), inputs: []}
      directory.set(known.key, known)
    }
    return Object.assign(known, entry)
  }
  // entries: every app with a playback stream right now. An app that is not
  // among them stays listed while its process runs (paused); one whose
  // process ended is gone for every stream that had it.
  function update(entries) {
    const here = new Set(entries.map(entry => remember(entry)?.key))
    for (const entry of [...directory.values()]) {
      if (here.has(entry.key)) continue
      entry.playing = false
      entry.inputs = []
      const gone = closed(entry)
      if (!gone && (entry.window || picked(entry.key))) continue
      directory.delete(entry.key)
      if (!gone) continue
      for (const [id, session] of sessions) {
        const pick = session.picks?.get(entry.key)
        if (pick && pick.state !== 'failed') { stopHelper(pick.helper); pickState(id, pick, 'gone', 'ERR_TARGET_GONE') }
      }
    }
    // Ticked by name while not playing (the dialog shows those rows).
    for (const session of sessions.values()) {
      for (const entry of directory.values()) {
        if (entry.playing && session.wants?.delete(entry.name) && !session.picks.has(entry.key)) session.picks.set(entry.key, {key: entry.key, name: entry.name})
      }
    }
    for (const [id, session] of sessions) if (session.picks) void reconcile(id, session)
    if (watchers.size) tell('stream-audio-apps', {apps: listed()})
    syncMeters()
  }
  function showLevels(levels) {
    if ([...watchers.values()].some(watcher => watcher.levels)) tell('stream-audio-levels', {levels})
  }
  function listLost() {
    if (!watchers.size) return
    watchers.clear()
    tell('stream-audio-apps', {apps: [], error: true})
  }
  // The list runs while someone looks at it; on Linux also while a stream has
  // ticked apps (their playback streams come and go: pause, next track).
  const wantsList = () => watchers.size > 0 || linux && [...sessions.values()].some(session => session.picks)
  async function startList() {
    if (windows) return startLister()
    const ready = await startWorker()
    if (!ready.ok) return {error: 'unavailable', code: ready.code}
    if (!sweeper) {
      sweeper = setInterval(() => { void refresh() }, 2000)
      const first = await refresh()
      if (!first) return {error: 'unavailable', code: 'ERR_LIST'}
    }
    return {levels: ready.backend === 'pulse', volume: ready.backend === 'pulse'}
  }
  function idle() {
    if (!wantsList()) {
      clearInterval(sweeper)
      sweeper = undefined
      // A running stream's apps keep their keys for the next time it is shown.
      for (const key of directory.keys()) if (!picked(key)) directory.delete(key)
      stopHelper(lister?.helper)
      lister = undefined
    }
    if (linux && !wantsList() && ![...sessions.values()].some(session => session.via === 'device')) stopWorker()
    syncMeters()
  }

  // ---------- Linux: worker (pulse-lite, venmic) ----------
  function startWorker() {
    if (worker) return worker.ready
    // venmic writes a log file only when VENMIC_* debug variables are set:
    // never pass them on (it would record app names).
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VENMIC_')))
    const child = utilityProcess.fork(join(import.meta.dirname, 'stream-audio-worker.mjs'), [], {serviceName: 'Soundstage Stream Audio', stdio: 'ignore', env})
    counts.workers++
    const own = worker = {child, seq: 0, pending: new Map(), routes: new Map(), captures: '', meters: ''}
    child.on('message', message => {
      if (worker !== own) return
      if (message?.event === 'pcm') {
        for (const route of own.routes.get(message.input) ?? []) tell('stream-pcm', {...route, pcm: message.pcm})
        return
      }
      if (message?.event === 'nodes') return showNodes(message.nodes)
      if (message?.event === 'levels') return showNodeLevels(message.levels)
      const done = own.pending.get(message?.seq)
      if (!done) return
      own.pending.delete(message.seq)
      done(message)
    })
    child.once('exit', () => {
      const crashed = worker === own
      if (crashed) worker = undefined
      for (const done of own.pending.values()) done({ok: false, code: 'ERR_WORKER'})
      own.pending.clear()
      // A crashed or stopped worker took its captures and virtual source with it.
      for (const [id, session] of sessions) {
        if (session.worker !== own) continue
        sessions.delete(id)
        if (session.owner !== 'quit') tell('stream-audio-state', {id, state: 'ended', code: 'ERR_WORKER'})
      }
      if (crashed) { listLost(); idle() }
    })
    own.ready = ask('init', {resourcesPath: app.isPackaged ? resourcesPath : undefined}, own).then(reply => {
      if (!reply.ok) stopWorker()
      return reply
    })
    return own.ready
  }
  function ask(op, fields = {}, target = worker) {
    if (!target) return Promise.resolve({ok: false, code: 'ERR_WORKER'})
    const seq = ++target.seq
    return new Promise(resolve => {
      const timer = setTimeout(() => { target.pending.delete(seq); resolve({ok: false, code: 'ERR_TIMEOUT'}) }, 5000)
      target.pending.set(seq, reply => { clearTimeout(timer); resolve(reply) })
      try { target.child.postMessage({seq, op, ...fields}) } catch { target.pending.delete(seq); clearTimeout(timer); resolve({ok: false, code: 'ERR_WORKER'}) }
    })
  }
  function stopWorker() {
    const own = worker
    if (!own) return
    worker = undefined
    for (const session of sessions.values()) if (session.worker === own) session.owner = 'quit'
    try { own.child.postMessage({op: 'quit'}) } catch { /* already gone */ }
    // venmic unlinks on quit; a worker that does not exit in time is killed
    // (PipeWire then drops its nodes with the connection).
    const timer = setTimeout(() => { try { own.child.kill() } catch { /* gone */ } }, 1000)
    own.child.once('exit', () => clearTimeout(timer))
  }
  async function refresh() {
    const reply = await ask('list')
    if (reply.ok) showNodes(reply.nodes)
    return reply.ok
  }
  function showNodes(nodes) {
    if (!wantsList()) return
    const own = ownPids()
    // Soundstage's own nodes (by process, and by name for its pid-less
    // twins) and venmic's loopback nodes are never offered.
    const ownNames = new Set(nodes.filter(node => own.has(node.pid)).map(node => node.name))
    const entries = new Map()
    for (const node of nodes) {
      if (own.has(node.pid) || node.node.startsWith('venmic-') || node.node.startsWith('vencord-')) continue
      if (node.pid === null && (!node.name || ownNames.has(node.name))) continue
      // One entry per process; pid-less clients group by name. A process ID
      // from inside a sandbox (Flatpak) is not unique, so its name counts too.
      const started = node.pid === null || node.sandboxed ? '' : processInfo(node.pid)?.started ?? ''
      const identity = node.pid === null ? `name:${node.name}` : `pid:${node.pid}:${started}${node.sandboxed ? `:${node.name}` : ''}`
      const entry = entries.get(identity)
      if (entry) { if (node.input !== undefined) entry.inputs.push(node.input); continue }
      entries.set(identity, {identity, pid: node.pid, started, name: node.name || node.binary || 'Unknown app', binary: node.binary, match: node.name,
        sandboxed: !!node.sandboxed, playing: true, inputs: node.input === undefined ? [] : [node.input]})
    }
    update([...entries.values()])
  }
  function showNodeLevels(levels) {
    const out = {}
    for (const entry of directory.values()) out[entry.key] = Math.max(0, ...entry.inputs.map(input => levels[input] ?? 0))
    showLevels(out)
  }
  function syncMeters() {
    if (!linux || !worker) return
    const inputs = [...watchers.values()].some(watcher => watcher.levels) ? [...directory.values()].flatMap(entry => entry.inputs) : []
    const same = inputs.join()
    if (worker.meters === same) return
    worker.meters = same
    void ask('levels', {inputs})
  }
  // Every playback stream of the ticked apps, nothing else. One capture may
  // feed two streams (a share and Clip That).
  async function syncCaptures() {
    const own = worker
    if (!own) return new Set()
    own.routes.clear()
    for (const [id, session] of sessions) {
      if (session.via !== 'pcm' || !session.picks) continue
      for (const key of session.picks.keys()) {
        for (const input of directory.get(key)?.inputs ?? []) {
          if (!own.routes.has(input)) own.routes.set(input, [])
          own.routes.get(input).push({id, app: key, name: session.picks.get(key).name, src: `${key}:${input}`})
        }
      }
    }
    const inputs = [...own.routes.keys()], same = inputs.join()
    if (own.captures !== same) {
      own.captures = same
      own.capturing = ask('capture', {inputs}, own).then(reply => new Set(reply.ok ? reply.failed : inputs))
    }
    return own.capturing ?? new Set()
  }

  async function linkLinux(id, mode, keys) {
    const exclude = [{'media.class': 'Stream/Input/Audio'}, ...[...ownPids()].map(pid => ({'application.process.id': String(pid)}))]
    // Every playback stream of each app's process (or, for a native PipeWire
    // client without a process id, of that application name), nothing it
    // records. Soundstage's own processes stay excluded either way.
    const include = mode === 'system' ? [] : keys.map(key => directory.get(key)).filter(Boolean).map(entry =>
      entry.pid !== null ? {'application.process.id': String(entry.pid), 'media.class': 'Stream/Output/Audio'}
        : {'application.name': entry.match, 'media.class': 'Stream/Output/Audio'})
    const ready = await startWorker()
    if (!ready.ok) return {error: 'unavailable', code: ready.code}
    // An empty include list would mean "everything": unlink instead.
    if (mode === 'apps' && !include.length) { await ask('unlink'); return {via: 'device'} }
    // One shared virtual source: a newer grant replaces an older unfinished one.
    for (const [other, session] of sessions) if (session.via === 'device' && session.owner === 'picker' && other !== id) sessions.delete(other)
    const reply = await ask('link', {data: {include, exclude, all: mode === 'system'}})
    if (!reply.ok) return {error: 'unavailable', code: reply.code}
    return {via: 'device'}
  }

  // ---------- Windows: soundstage-loopback.exe ----------
  // onData(chunk) -> false ends a helper that broke its protocol; onEnd(code)
  // runs once when a helper that was READY ends without being stopped.
  function startHelper(args, onData, onEnd) {
    const found = resolveNative('loopback')
    if (found.error) return Promise.resolve({error: 'unavailable', code: 'ERR_MISSING'})
    let child
    try {
      child = spawn(found.path, ['--parent', String(process.pid), ...args], {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false})
    } catch { return Promise.resolve({error: 'unavailable', code: 'ERR_SPAWN'}) }
    counts.helpers++
    const helper = {child, line: ''}
    child.stdin.on('error', () => { /* it closed first */ })
    return new Promise(resolve => {
      let settled = false
      const settle = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
      const timer = setTimeout(() => { stopHelper(helper); settle({error: 'unavailable', code: 'ERR_TIMEOUT'}) }, 5000)
      // One status word per line (READY, then at most one ERR_* when it stops).
      child.stderr.setEncoding('ascii')
      child.stderr.on('data', data => {
        const lines = (helper.line + data).split('\n')
        helper.line = lines.pop().slice(-64)
        for (const line of lines) {
          const code = /^([A-Z_]+)/.exec(line)?.[1]
          if (!HELPER_CODES.has(code)) continue
          helper.last = code
          if (helper.code) continue
          helper.code = code
          if (code === 'READY') settle({helper})
          else { stopHelper(helper); settle({error: code === 'ERR_TARGET_GONE' ? 'gone' : code === 'ERR_DENIED' || code === 'ERR_SELF' ? 'denied' : 'unavailable', code}) }
        }
      })
      child.stdout.on('data', data => { if (!helper.stopped && onData(data) === false) { helper.last = 'ERR_PROTOCOL'; stopHelper(helper); onEnd('ERR_PROTOCOL') } })
      child.once('error', () => settle({error: 'unavailable', code: 'ERR_SPAWN'}))
      // 'exit' can precede the final ERR_TARGET_GONE on stderr.
      child.once('close', () => {
        const ready = helper.code === 'READY' && !helper.stopped
        helper.stopped = true
        settle({error: 'unavailable', code: helper.code ?? 'ERR_EXIT'})
        if (ready) onEnd(helper.last !== 'READY' && helper.last || 'ERR_EXIT')
      })
    })
  }
  function stopHelper(helper) {
    if (!helper || helper.stopped) return
    helper.stopped = true
    // Closing stdin asks the helper to stop; it also watches our process.
    try { helper.child.stdin.end() } catch { /* gone */ }
    const timer = setTimeout(() => { try { helper.child.kill() } catch { /* gone */ } }, 1000)
    helper.child.once('exit', () => clearTimeout(timer))
  }
  function startLister() {
    if (lister) return lister.ready
    const own = lister = {owners: new Map()}
    let arrived
    const first = new Promise(resolve => { arrived = resolve })
    const read = createListReader({
      onApps: list => {
        if (lister !== own) return
        update(list.map(entry => ({...entry, identity: `pid:${entry.pid}:${entry.started}`, inputs: []})))
        arrived()
      },
      onLevels: levels => {
        if (lister === own) showLevels(Object.fromEntries([...directory.values()].map(entry => [entry.key, levels.get(entry.pid) ?? 0])))
      },
      onOwner: (handle, entry) => { own.owners.get(handle)?.(entry); own.owners.delete(handle) },
    })
    const decoder = new TextDecoder()
    own.ready = startHelper(['--list'], data => read(decoder.decode(data, {stream: true})), () => { if (lister === own) { lister = undefined; listLost(); idle() } })
      .then(async started => {
        own.helper = started.helper
        if (started.error) { if (lister === own) lister = undefined; return started }
        if (lister !== own) { stopHelper(started.helper); return {error: 'unavailable'} }
        await Promise.race([first, new Promise(resolve => setTimeout(resolve, 1000))])
        return {levels: true, volume: true}
      })
    return own.ready
  }
  // The app a window from the share list belongs to: its key, or null. An app
  // that is not playing yet (a game still loading) is added to the list.
  async function ownerOf(id, windowId) {
    const handle = /^window:(\d{1,20}):\d+$/.exec(String(windowId))?.[1] // "window:<HWND>:<n>" from desktopCapturer
    if (!windows || !handle || !watchers.has(id) || !lister) return null
    const own = lister
    await own.ready
    if (!own.helper || own.helper.stopped) return null
    const entry = await new Promise(resolve => {
      const timer = setTimeout(() => { own.owners.delete(handle); resolve(null) }, 1500)
      own.owners.set(handle, value => { clearTimeout(timer); resolve(value) })
      own.helper.child.stdin.write(`${handle}\n`)
    })
    if (!entry || lister !== own) return null
    const known = byPid(entry.pid)
    if (known?.started === entry.started) return known.key
    const added = remember({...entry, identity: `pid:${entry.pid}:${entry.started}`, under: 0, playing: false, window: true})
    if (added) tell('stream-audio-apps', {apps: listed()})
    return added?.key ?? null
  }

  // ---------- ticked apps of one stream ----------
  // Is this app inside the process tree of another ticked app? Then that
  // capture already has its sound; a second one would double it.
  function coveredBy(session, entry) {
    for (let depth = 0, under = entry?.under && byPid(entry.under); under && depth < 8; depth++, under = under.under && byPid(under.under)) {
      const pick = session.picks.get(under.key)
      if (pick && pick.state !== 'gone' && pick.state !== 'failed') return true
    }
    return false
  }
  // Starts what is ticked and not captured yet; never throws.
  async function reconcile(id, session) {
    if (session.via === 'device') {
      const keys = [...session.picks.keys()].filter(key => directory.has(key)), same = keys.join()
      if (session.linked !== same) {
        session.linked = same
        const linked = await linkLinux(id, 'apps', keys)
        if (session.ended) return
        if (linked.error) { for (const key of keys) pickState(id, session.picks.get(key), 'failed', linked.code); return }
      }
      for (const key of keys) if (session.picks.has(key) && session.picks.get(key).state !== 'failed') pickState(id, session.picks.get(key), directory.get(key)?.playing ? 'live' : 'idle')
      return
    }
    if (linux) {
      const failed = await syncCaptures()
      if (sessions.get(id) !== session) return
      for (const pick of session.picks.values()) {
        const inputs = directory.get(pick.key)?.inputs
        if (!inputs || pick.state === 'gone') continue
        // A stream that ended between listing and capture is not a failure.
        if (!inputs.length) pickState(id, pick, 'idle')
        else if (inputs.every(input => failed.has(input))) pickState(id, pick, 'failed', 'ERR_CAPTURE')
        else pickState(id, pick, 'live')
      }
      return
    }
    await Promise.all([...session.picks.values()].map(async pick => {
      const entry = directory.get(pick.key)
      if (entry && coveredBy(session, entry)) {
        stopHelper(pick.helper)
        pick.helper = undefined
        pickState(id, pick, 'included')
        return
      }
      if (!entry || pick.helper || pick.state && pick.state !== 'included') return
      pick.state = 'starting'
      const read = createFrameReader(pcm => tell('stream-pcm', {id, app: pick.key, name: pick.name, src: pick.key, pcm}))
      const started = await startHelper(['--pid', String(entry.pid), '--started', entry.started], read, code => {
        pick.helper = undefined
        if (sessions.get(id)?.picks?.get(pick.key) === pick) pickState(id, pick, code === 'ERR_TARGET_GONE' ? 'gone' : 'failed', code)
      })
      // Unticked, released or covered by another app meanwhile.
      if (session.picks.get(pick.key) !== pick || session.ended) return stopHelper(started.helper)
      if (coveredBy(session, entry)) { stopHelper(started.helper); return pickState(id, pick, 'included') }
      pick.helper = started.helper
      pickState(id, pick, started.helper ? 'live' : started.error === 'gone' ? 'gone' : 'failed', started.code)
    }))
  }
  // keys: app keys from the list; wants: names of ticked apps that are not
  // playing yet. Unknown keys are skipped (they closed, or never existed).
  function choose(session, keys, wants) {
    const wanted = new Set((Array.isArray(keys) ? keys : []).filter(key => typeof key === 'string' && (directory.has(key) || session.picks.has(key))).slice(0, MAX_APPS))
    for (const [key, pick] of session.picks) if (!wanted.has(key)) { session.picks.delete(key); stopHelper(pick.helper) }
    for (const key of wanted) {
      const pick = session.picks.get(key), entry = directory.get(key)
      if (!pick && entry) session.picks.set(key, {key, name: entry.name})
    }
    session.wants = new Set((Array.isArray(wants) ? wants : []).filter(name => typeof name === 'string' && name.length <= 120).slice(0, MAX_APPS - wanted.size))
  }
  const heard = session => [...session.picks.values()].some(pick => ['live', 'idle', 'included'].includes(pick.state)) || session.wants.size > 0

  async function grantApps(id, {keys, wants}) {
    if (!watchers.has(id)) return {error: 'unavailable'} // keys come from a list this picker shows
    const ready = await startList()
    if (ready.error) return ready
    if (!picker(id)) return {error: 'unavailable'}
    const session = {mode: 'apps', via: ready.volume ? 'pcm' : 'device', owner: 'picker', state: 'ready', worker, picks: new Map(), wants: new Set()}
    choose(session, keys, wants)
    if (!session.picks.size && !session.wants.size) return {error: 'gone'}
    sessions.set(id, session)
    await reconcile(id, session)
    // Every ticked app failed or closed: nothing to share yet, so the user
    // picks again. Some failed: the rest goes on and the page says which.
    if (!heard(session)) { const all = [...session.picks.values()]; drop(id); return {error: all.every(pick => pick.state === 'gone') ? 'gone' : 'unavailable'} }
    return {session}
  }
  async function grantSystem(id) {
    const session = {mode: 'system', owner: 'picker', state: 'ready'}
    if (linux) {
      const linked = await linkLinux(id, 'system')
      return linked.error ? linked : {session: Object.assign(session, {via: 'device', worker})}
    }
    if (windowsBuild >= 22000) return {session: Object.assign(session, {via: 'loopback'})}
    // Windows 10: Chromium cannot keep Soundstage out; our helper can.
    const read = createFrameReader(pcm => { if (sessions.get(id) === session) tell('stream-pcm', {id, app: 'all', src: 'all', pcm}) })
    const started = await startHelper(['--exclude-pid', String(process.pid)], read, code => {
      if (sessions.get(id) !== session) return
      sessions.delete(id)
      tell('stream-audio-state', {id, state: 'ended', code})
    })
    // Without the helper the page verifies restrictOwnAudio and drops the
    // track (with a notice) if Windows did not honour it.
    return {session: Object.assign(session, started.helper ? {via: 'pcm', helper: started.helper} : {via: 'loopback', code: started.code})}
  }

  // Called by capture-policy for the current picker. {via} or {error, code}.
  // via: 'loopback' (Chromium system audio), 'pcm' (page mixes), 'device' (venmic).
  async function grant(id, {mode, keys, wants} = {}) {
    drop(id)
    if (mode !== 'system' && mode !== 'apps') return {via: null}
    if (!isLive() || !windows && !linux) return {error: 'unavailable'}
    const result = mode === 'apps' ? await grantApps(id, {keys, wants}) : await grantSystem(id)
    if (result.error) { idle(); return result }
    const {session} = result
    if (!picker(id) || !isLive()) { end(session); if (sessions.get(id) === session) sessions.delete(id); idle(); return {error: 'unavailable'} }
    sessions.set(id, session)
    return {via: session.via}
  }
  // The user confirmed the share: audio now lives as long as the stream.
  function finish(id) {
    const session = sessions.get(id)
    if (session) session.owner = 'stream'
    watchers.delete(id) // the dialog is done; Stream sound watches again
    idle()
  }
  function release(id) {
    watchers.delete(id)
    drop(id)
  }
  function end(session) {
    session.ended = true
    stopHelper(session.helper)
    for (const pick of session.picks?.values() ?? []) stopHelper(pick.helper)
  }
  // Ends the audio granted to id; a picker's app list stays usable.
  function drop(id) {
    const session = sessions.get(id)
    sessions.delete(id)
    if (session) {
      end(session)
      if (session.via === 'device' && worker && ![...sessions.values()].some(other => other.via === 'device')) void ask('unlink')
      if (linux && session.picks && session.via === 'pcm') void syncCaptures()
    }
    idle()
  }
  function reset() {
    for (const id of new Set([...sessions.keys(), ...watchers.keys()])) release(id)
    stopWorker()
  }

  const describe = session => ({mode: session.mode, via: session.via, state: session.state, ...(session.code && {code: session.code}),
    ...(session.picks && {volume: session.via === 'pcm', wants: [...session.wants], apps: [...session.picks.values()].map(({key, name, state, code}) => ({key, name, state, ...(code && {code})}))})})

  async function handle(_event, op, arg) {
    const id = typeof arg?.id === 'string' ? arg.id : undefined
    if (op === 'state') {
      if (id) return sessions.has(id) ? describe(sessions.get(id)) : {mode: 'none', via: null}
      const helper = windows && !resolveNative('loopback').error
      return {platform: windows ? 'windows' : linux ? 'linux' : 'other', system: windows || linux, max: MAX_APPS,
        apps: linux || helper && windowsBuild >= APPS_BUILD, ...(windows && windowsBuild < APPS_BUILD && {reason: 'windows'})}
    }
    // Show the app list (and levels) for a picker, or for a running stream.
    if (op === 'watch' && id) {
      if (!isLive() || !picker(id) && !sessions.has(id)) return {error: 'Unavailable'}
      if (!linux && !(windows && windowsBuild >= APPS_BUILD)) return {error: 'Unavailable'}
      watchers.set(id, {levels: arg.levels === true})
      const ready = await startList()
      if (ready.error) {
        watchers.delete(id)
        idle()
        return {error: 'Unavailable', code: ready.code}
      }
      syncMeters()
      return {apps: listed(), levels: ready.levels, volume: ready.volume}
    }
    if (op === 'unwatch' && id) { watchers.delete(id); idle(); return true }
    // Change the ticked apps of a running stream (the user's click: gesture-
    // gated in preload). The video and the published track are not touched.
    if (op === 'pick' && id && sessions.get(id)?.picks) {
      const session = sessions.get(id)
      choose(session, arg.keys, arg.wants)
      await reconcile(id, session)
      return sessions.get(id) === session ? describe(session) : {error: 'Unavailable'}
    }
    if (op === 'release' && id) { release(id); return true }
    return {error: 'Unavailable'}
  }

  contents.once('destroyed', reset)
  instance = {handle, grant, ownerOf, finish, release, reset}
  return instance
}
