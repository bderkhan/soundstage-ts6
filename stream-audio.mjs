// Per-app stream audio (main process). Off until the user picks a sound
// source in the share dialog; nothing starts, loads or spawns at startup.
//   Windows: system audio = Chromium loopback with restrictOwnAudio (Windows
//     11 keeps Soundstage's own playback out), or our helper
//     resources/native/soundstage-loopback.exe in EXCLUDE mode (Windows 10);
//     one app = the helper in INCLUDE mode for the shared window's process
//     tree. The helper writes 48 kHz stereo float frames to stdout; they reach
//     the page as 'stream-pcm' chunks of 20 ms for ui/pcm-feed-worklet.js.
//   Linux: a utility process (stream-audio-worker.mjs) runs venmic, which
//     links the chosen app (or every app except Soundstage) into PipeWire's
//     virtual source "vencord-screen-share"; ui/stream-audio.js captures it.
// Audio belongs to one share-picker id: granted with the capture, handed to
// the stream on 'finish', and released on cancel, expiry, failure, stream
// end ('release'), channel change, disconnect or a renderer crash. Process
// IDs and window handles stay in main; the page sees app names and random
// keys only. Nothing is logged.
import {app, utilityProcess} from 'electron'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {release as osRelease} from 'node:os'
import {join} from 'node:path'
import {resolveNative} from './native.mjs'

const linux = process.platform === 'linux' && process.arch === 'x64'
const windows = process.platform === 'win32' && process.arch === 'x64'
// Chromium honours restrictOwnAudio only where Windows can exclude a process
// tree from loopback capture; it is reliable from Windows 11 (build 22000).
const windowsBuild = windows ? Number(osRelease().split('.')[2]) || 0 : 0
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

export function installStreamAudio({win, isLive, picker, resourcesPath = process.resourcesPath}) {
  const contents = win.webContents
  const sessions = new Map() // picker/stream id -> {mode, via, owner, state, helper?, apps?}
  const lists = new Map() // picker id -> Map(appKey -> {pid, name})
  let worker // {child, seq, pending, ready}

  const page = () => !win.isDestroyed() && !contents.isDestroyed()
  const tell = (channel, value) => { if (page()) contents.send(channel, value) }
  const state = (id, value, code) => {
    const session = sessions.get(id)
    if (session) { session.state = value; session.code = code }
    tell('stream-audio-state', {id, state: value, ...(code && {code})})
  }

  // Every process Electron runs for Soundstage (browser, GPU, audio service,
  // renderers, utilities). Their playback is never offered or captured.
  function ownPids() {
    const pids = new Set([process.pid])
    try { for (const metric of app.getAppMetrics()) if (Number.isInteger(metric.pid)) pids.add(metric.pid) } catch { /* main only */ }
    return pids
  }

  // ---------- Linux: venmic worker ----------
  function startWorker() {
    if (worker) return worker.ready
    // venmic writes a log file only when VENMIC_* debug variables are set:
    // never pass them on (it would record app names).
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VENMIC_')))
    const child = utilityProcess.fork(join(import.meta.dirname, 'stream-audio-worker.mjs'), [], {serviceName: 'Soundstage Stream Audio', stdio: 'ignore', env})
    counts.workers++
    const own = worker = {child, seq: 0, pending: new Map()}
    child.on('message', message => {
      const done = own.pending.get(message?.seq)
      if (!done) return
      own.pending.delete(message.seq)
      done(message)
    })
    child.once('exit', () => {
      if (worker === own) worker = undefined
      for (const done of own.pending.values()) done({ok: false, code: 'ERR_WORKER'})
      own.pending.clear()
      // A crashed or stopped worker took its virtual source with it.
      for (const [id, session] of sessions) {
        if (session.via !== 'device') continue
        sessions.delete(id)
        if (session.owner !== 'quit') tell('stream-audio-state', {id, state: 'ended', code: 'ERR_WORKER'})
      }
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
    for (const session of sessions.values()) if (session.via === 'device') session.owner = 'quit'
    try { own.child.postMessage({op: 'quit'}) } catch { /* already gone */ }
    // venmic unlinks on quit; a worker that does not exit in time is killed
    // (PipeWire then drops its nodes with the connection).
    const timer = setTimeout(() => { try { own.child.kill() } catch { /* gone */ } }, 1000)
    own.child.once('exit', () => clearTimeout(timer))
  }
  // The worker lives while a picker lists apps or any Linux audio is granted.
  function idleWorker() {
    if (!lists.size && ![...sessions.values()].some(session => session.via === 'device')) stopWorker()
  }

  async function apps(id) {
    if (!linux) return {error: 'Unavailable'}
    if (!picker(id) || !isLive()) return {error: 'Unavailable'}
    const ready = await startWorker()
    if (!ready.ok) return {error: ready.code === 'ERR_NO_PIPEWIRE' ? 'Stream audio on Linux needs PipeWire.' : 'Stream audio is unavailable.', code: ready.code}
    const reply = await ask('list')
    if (!picker(id)) { idleWorker(); return {error: 'Unavailable'} }
    if (!reply.ok) return {error: 'Could not list apps playing sound.', code: reply.code}
    const own = ownPids()
    // Soundstage's own nodes (by process, and by name for its pid-less
    // twins) and venmic's loopback nodes are never offered.
    const ownNames = new Set(reply.nodes.filter(node => own.has(node.pid)).map(node => node.name))
    const apps = new Map()
    for (const node of reply.nodes) {
      if (own.has(node.pid) || node.node.startsWith('venmic-') || node.node.startsWith('vencord-')) continue
      if (node.pid === null && (!node.name || ownNames.has(node.name))) continue
      // One entry per process; pid-less native clients group by name.
      const id = node.pid !== null ? `pid:${node.pid}` : `name:${node.name}`
      if (!apps.has(id)) apps.set(id, {pid: node.pid, name: node.name || node.binary || 'Unknown app', binary: node.binary, match: node.name})
    }
    const keys = new Map()
    const items = []
    for (const entry of apps.values()) {
      const appKey = randomUUID()
      keys.set(appKey, entry)
      items.push({appKey, name: entry.name, binary: entry.binary})
    }
    // A new list replaces the keys of the previous one.
    lists.set(id, keys)
    return {apps: items.sort((a, b) => a.name.localeCompare(b.name))}
  }

  async function linkLinux(id, mode, appKey) {
    const exclude = [{'media.class': 'Stream/Input/Audio'}, ...[...ownPids()].map(pid => ({'application.process.id': String(pid)}))]
    let include = []
    if (mode === 'app') {
      const entry = lists.get(id)?.get(appKey)
      if (!entry) return {error: 'gone'}
      // Every playback stream of that process (or, for a native PipeWire
      // client without a process id, of that application name), nothing it
      // records. Soundstage's own processes stay excluded either way.
      include = [entry.pid !== null ? {'application.process.id': String(entry.pid), 'media.class': 'Stream/Output/Audio'}
        : {'application.name': entry.match, 'media.class': 'Stream/Output/Audio'}]
    }
    const ready = await startWorker()
    if (!ready.ok) return {error: 'unavailable', code: ready.code}
    // One shared virtual source: a newer grant replaces an older unfinished one.
    for (const [other, session] of sessions) if (session.via === 'device' && session.owner === 'picker' && other !== id) sessions.delete(other)
    const reply = await ask('link', {data: {include, exclude}})
    if (!reply.ok) return {error: 'unavailable', code: reply.code}
    return {via: 'device'}
  }

  // ---------- Windows: soundstage-loopback.exe ----------
  function startHelper(id, args) {
    const found = resolveNative('loopback')
    if (found.error) return Promise.resolve({error: 'unavailable', code: 'ERR_MISSING'})
    let child
    try {
      child = spawn(found.path, ['--parent', String(process.pid), ...args], {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false})
    } catch { return Promise.resolve({error: 'unavailable', code: 'ERR_SPAWN'}) }
    counts.helpers++
    const helper = {child, line: ''}
    const read = createFrameReader(pcm => { if (sessions.get(id)?.helper === helper) tell('stream-pcm', {id, pcm}) })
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
          if (code === 'READY') settle({via: 'pcm', helper})
          else { stopHelper(helper); settle({error: code === 'ERR_DENIED' || code === 'ERR_SELF' ? 'denied' : 'unavailable', code}) }
        }
      })
      child.stdout.on('data', data => { if (!read(data)) stopHelper(helper) })
      child.once('error', () => settle({error: 'unavailable', code: 'ERR_SPAWN'}))
      child.once('exit', () => {
        settle({error: 'unavailable', code: helper.code ?? 'ERR_EXIT'})
        const session = sessions.get(id)
        if (session?.helper !== helper) return
        sessions.delete(id)
        if (!helper.stopped) tell('stream-audio-state', {id, state: 'ended', code: helper.last !== 'READY' && helper.last || 'ERR_EXIT'})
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
  // "window:<HWND>:<n>" from desktopCapturer. Only the handle crosses.
  const hwnd = windowId => /^window:(\d{1,20}):\d+$/.exec(String(windowId))?.[1]

  async function grantWindows(id, mode, windowId) {
    if (mode === 'system') {
      if (windowsBuild >= 22000) return {via: 'loopback'}
      // Windows 10: Chromium cannot keep Soundstage out; our helper can.
      const helped = await startHelper(id, ['--exclude-pid', String(process.pid)])
      if (helped.via) return helped
      // Without the helper the page verifies restrictOwnAudio and drops
      // the track (with a notice) if Windows did not honour it.
      return {via: 'loopback', code: helped.code}
    }
    const handle = hwnd(windowId)
    if (!handle) return {error: 'unavailable'}
    return startHelper(id, ['--hwnd', handle])
  }

  // Called by capture-policy for the current picker. {via} or {error, code}.
  // via: 'loopback' (Chromium system audio), 'pcm' (helper), 'device' (venmic).
  async function grant(id, {mode, appKey, windowId} = {}) {
    drop(id)
    if (mode !== 'system' && mode !== 'app') return {via: null}
    if (!isLive()) return {error: 'unavailable'}
    let result
    if (windows) result = await grantWindows(id, mode, windowId)
    else if (linux) result = await linkLinux(id, mode, typeof appKey === 'string' ? appKey : '')
    else result = {error: 'unavailable'}
    if (result.error) { idleWorker(); return result }
    if (!picker(id) || !isLive()) {
      if (result.helper) stopHelper(result.helper)
      idleWorker()
      return {error: 'unavailable'}
    }
    sessions.set(id, {mode, via: result.via, owner: 'picker', state: 'ready', helper: result.helper})
    if (result.via !== 'device') lists.delete(id)
    return {via: result.via, ...(result.code && {code: result.code})}
  }
  // The user confirmed the share: audio now lives as long as the stream.
  function finish(id) {
    lists.delete(id)
    const session = sessions.get(id)
    if (session) session.owner = 'stream'
    idleWorker()
  }
  function release(id) {
    lists.delete(id)
    drop(id)
  }
  // Ends the audio granted to id; a picker's app list stays usable.
  function drop(id) {
    const session = sessions.get(id)
    sessions.delete(id)
    if (session?.helper) stopHelper(session.helper)
    if (session?.via === 'device' && worker && ![...sessions.values()].some(other => other.via === 'device')) void ask('unlink')
    idleWorker()
  }
  function reset() {
    for (const id of [...sessions.keys(), ...lists.keys()]) release(id)
    stopWorker()
  }

  async function handle(_event, op, arg) {
    const id = typeof arg?.id === 'string' ? arg.id : undefined
    if (op === 'state') {
      if (id && sessions.has(id)) {
        const {mode, via, state: value, code} = sessions.get(id)
        return {mode, via, state: value, ...(code && {code})}
      }
      return {platform: windows ? 'windows' : linux ? 'linux' : 'other',
        app: windows ? !resolveNative('loopback').error : linux, system: windows || linux, helper: windows ? !resolveNative('loopback').error : false}
    }
    if (op === 'apps' && id) return apps(id)
    if (op === 'release' && id) { release(id); return true }
    return {error: 'Unavailable'}
  }

  contents.once('destroyed', reset)
  instance = {handle, grant, finish, release, reset}
  return instance
}
