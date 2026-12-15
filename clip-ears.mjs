// Clip That hands-free, main side (IPC 'clip-ears', events 'clip-ears-event').
//
// "Soundstage Clip Ears" (clip-ears-worker.mjs) is an Electron utility
// process that runs ONLY while the page says Clip That is on with hands-free
// or Mark big moments on, or while Settings runs "Test it"; it is killed the
// moment none of that holds. A fresh profile never starts it.
//
// What it hears (all already-encoded Opus, never the microphone itself):
//   own   the packet main just handed to Session.send (main.mjs calls own()
//         AFTER send returns, so nothing in the voice path waits), only while
//         that send could carry voice: connected, not muted or deafened, not
//         whispering, and not while the soundboard plays (plus a short tail).
//         Paused while a Test runs.
//   peer  a friend's received packet (the session's voice event, which is
//         already silent while you are deafened), only with "Anyone in the
//         channel", only while the server shows you recording for Clip That
//         (owner 'replay'), only from someone in your channel, never a
//         whisper and never an AI agent (theirs or yours).
//   test  frames the page encodes locally from your microphone during
//         "Test it" (nothing is sent to the server for them).
// It answers with {t:'hit'} (who said "clip that") and {t:'mark'} (a big
// moment in your own voice); the page decides what to save. Detection only:
// no transcript exists anywhere.
//
//   ai    (ai-runtime.mjs, main only) packets a voice AI agent's own
//         connection received, while that agent is in group mode: its
//         "<name>, stop" words (and, with hybrid gating, "hey <name>"), so
//         the agent can be stopped by voice even when its provider never
//         interrupts. Never AIs, never whispers, only allowed speakers.
// Crash policy: an unexpected exit restarts it once, silently. If that
// restart fails, or it exits again within 60 s, it stays down ('stopped')
// until the page asks again; voice, calls and the replay buffer are untouched.
import {app, ipcMain, utilityProcess} from 'electron'
import {join} from 'node:path'

const SERVICE = 'Soundstage Clip Ears'
const READY_MS = 20000
const BOARD_TAIL_MS = 600
const TEST_MAX_MS = 75000
const AI_MARKER = 'soundstage-ai/1'
const LEVELS = ['low', 'medium', 'high']
const activity = {started: 0, exits: 0, restarts: 0, own: 0, peer: 0, test: 0, hits: 0, marks: 0}
export const clipEarsActivity = () => ({...activity})

export function installClipEars({win, trusted, session}) {
  let want = {armed: false, phrase: false, moments: false, anyone: false, sensitivity: 'medium'}
  let testing = 0                    // deadline (ms) while a Test runs, else 0
  let proc = null, state = 'off', reason = '', stopping = null
  let restartedAt = 0, silent = false, readyTimer = 0, boardUntil = 0, board = false
  let channel = null, metricsAt = null
  // AI agents in group mode (ai-runtime.mjs): agentId -> {n, wake, stop}.
  // Their keywords keep the process running; nothing else about Clip That changes.
  const aiWant = new Map(), aiHits = new Set(), aiStates = new Set()
  let aiSeq = 0, aiKeywords = {ok: [], failed: []}
  const send = ev => { if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('clip-ears-event', ev) }
  // forAi: the process runs (also) for AI agents' wake/stop words.
  const view = () => ({state, reason, running: !!proc, testing: testing > 0, forAi: aiWant.size > 0})
  function setState(next, why = '') {
    if (state === next && reason === why) return
    state = next; reason = why
    send({t: 'state', ...view()})
    for (const fn of aiStates) { try { fn(state, reason) } catch { /* listener */ } }
  }
  const needed = () => (want.armed && (want.phrase || want.moments)) || testing > 0 || aiWant.size > 0
  const configure = () => proc?.postMessage({t: 'config', phrase: (want.armed && want.phrase) || testing > 0, moments: want.armed && want.moments, sensitivity: want.sensitivity,
    ai: [...aiWant.values()].map(({n, wake, stop}) => ({n, wake, stop}))})

  function start() {
    if (proc) return
    let child
    try {
      // Packaged: the model sits flat in resources (see clip-ears-worker.mjs MODEL).
      child = utilityProcess.fork(join(import.meta.dirname, 'clip-ears-worker.mjs'), app.isPackaged ? [`--resources=${process.resourcesPath}`] : [], {serviceName: SERVICE, stdio: 'ignore'})
    } catch { return setState('failed', 'start') }
    proc = child
    activity.started++
    metricsAt = null
    setState('starting')
    clearTimeout(readyTimer)
    readyTimer = setTimeout(() => { if (proc === child && state === 'starting') fail(child, 'timeout') }, READY_MS)
    child.on('message', m => {
      if (proc !== child || !m || typeof m !== 'object') return
      if (m.t === 'ready') { clearTimeout(readyTimer); silent = false; configure(); setState('listening') }
      else if (m.t === 'failed') fail(child, m.where === 'model' ? 'model' : 'load')
      else if (m.t === 'hit') hit(m)
      else if (m.t === 'mark' && m.who === 'self' && want.armed && want.moments && testing === 0) { activity.marks++; send({t: 'mark', at: Number(m.at) || Date.now(), jump: Number(m.jump) || 0}) }
      else if (m.t === 'spotter') send({t: 'spotter', level: m.level, ms: m.ms})
      else if (m.t === 'ai-keywords') aiKeywords = {ok: Array.isArray(m.ok) ? m.ok : [], failed: Array.isArray(m.failed) ? m.failed : []}
    })
    child.on('exit', code => {
      if (proc !== child) return
      proc = null
      clearTimeout(readyTimer)
      if (stopping === child) { stopping = null; return }
      activity.exits++
      // Unexpected: once, silently; a second exit within a minute stays down.
      const now = Date.now()
      if (needed() && now - restartedAt > 60000) {
        restartedAt = now; silent = true; activity.restarts++
        start()
      } else setState('stopped', `exit ${code}`)
    })
  }
  function fail(child, why) {
    // A restart that fails is 'stopped'; a first start that fails is 'failed'.
    const after = silent
    stop()
    setState(after ? 'stopped' : 'failed', why)
  }
  function stop() {
    clearTimeout(readyTimer)
    silent = false
    const child = proc
    proc = null
    if (child) { stopping = child; try { child.kill() } catch { /* gone */ } }
  }
  function sync() {
    if (!needed()) { stop(); setState('off'); return }
    if (state === 'stopped' || state === 'failed') return
    if (!proc) start(); else configure()
  }
  function hit(m) {
    const ai = /^a(\d+):(\d+)$/.exec(m.who ?? '')
    if (ai) {
      const tag = /^ai_(\d+)_(wake|stop)$/.exec(m.keyword ?? '')
      const entry = [...aiWant.entries()].find(([, w]) => String(w.n) === ai[1])
      if (!tag || tag[1] !== ai[1] || !entry) return
      activity.hits++
      const event = {agentId: entry[0], clid: Number(ai[2]), kind: tag[2], at: Number(m.at) || Date.now(), sent: m.sent ?? null}
      for (const fn of aiHits) { try { fn(event) } catch { /* listener */ } }
      return
    }
    if (m.keyword !== undefined && m.keyword !== 'clip_that') return
    if (m.who === 'test') {
      if (testing === 0) return
      activity.hits++
      return send({t: 'hit', who: 'test', at: Number(m.at) || Date.now(), sent: m.sent ?? null})
    }
    if (!want.armed || !want.phrase || testing > 0 && m.who === 'self') return
    const s = session()
    if (!s?.live) return
    if (m.who === 'self') { activity.hits++; return send({t: 'hit', who: 'self', at: Number(m.at) || Date.now(), sent: m.sent ?? null}) }
    const id = /^p(\d+)$/.exec(m.who)?.[1]
    const p = id && s.client.view.client(Number(id))
    // Still here, still in your channel, still allowed.
    if (!p || p.channelID !== s.client.channelID || !listensTo(s)) return
    activity.hits++
    send({t: 'hit', who: 'peer', id: p.id, name: String(p.nickname ?? '').slice(0, 64), at: Number(m.at) || Date.now(), sent: m.sent ?? null})
  }
  // Others' voices: only while Clip That holds the recording flag and the
  // server confirmed it (session.recording), and the page says the ring keeps
  // party chat (`anyone` is the page's effective scope, P4).
  const listensTo = s => want.armed && want.phrase && want.anyone && !s.deaf && s.recording === true && s.recordingOwners?.has('replay')
  // The same test ai-runtime.mjs uses (marker, [AI]/[BOT]/robot name, query clients), plus your own companions.
  const isAi = (s, p) => (typeof p.metaData === 'string' && p.metaData.includes(AI_MARKER)) || /\[(AI|BOT)\]|\u{1F916}/iu.test(p.nickname ?? '') || (p.type !== undefined && p.type !== 0) || s.ownCompanion?.(p.id) === true
  function moved(s) {
    const now = String(s.client.channelID)
    if (channel === now) return
    channel = now
    batch = []
    proc?.postMessage({t: 'reset'})
  }

  // ---- taps (called by main.mjs; never throw, never wait)
  // A tap only copies the packet into a queue; one postMessage per event-loop
  // turn carries them to the process, after the IPC/voice handler returned.
  let batch = [], flushing = false
  function tee(who, data) {
    batch.push({who, data: data?.length ? new Uint8Array(data) : null, sent: Date.now()})
    if (flushing) return
    flushing = true
    setImmediate(() => {
      flushing = false
      const items = batch
      batch = []
      if (proc && items.length) proc.postMessage({t: 'opus-batch', items})
    })
  }
  function own(s, bytes) {
    if (!proc || state !== 'listening' || testing > 0 || !want.armed || !(want.phrase || want.moments)) return
    if (s !== session() || !s.live || s.muted || s.deaf || s.whispering || !(bytes instanceof Uint8Array)) return
    if (board || Date.now() < boardUntil) return
    moved(s)
    activity.own++
    tee('self', bytes)
  }
  function peer(s, v) {
    if (!proc || state !== 'listening' || s !== session() || !s.live || !v || v.whisper || !listensTo(s)) return
    const p = s.client.view.client(v.clientID)
    if (!p || p.id === s.client.clientID || p.channelID !== s.client.channelID || isAi(s, p)) return
    moved(s)
    activity.peer++
    tee(`p${p.id}`, v.data)
  }
  ipcMain.on('clip-ears-frame', (e, bytes) => {
    if (!trusted(e) || testing === 0 || !proc || state !== 'listening') return
    if (Date.now() > testing) { testing = 0; sync(); return }
    if (bytes !== null && !(bytes instanceof Uint8Array && bytes.length <= 1275)) return
    activity.test++
    tee('test', bytes)
  })

  // ---- CPU and memory of the process, for Settings (asked once a second while open)
  function metrics() {
    const pid = proc?.pid
    const m = pid && app.getAppMetrics().find(x => x.pid === pid)
    if (!m) return null
    const now = performance.now(), cpu = Number(m.cpu?.cumulativeCPUUsage)
    let percent = null
    if (Number.isFinite(cpu) && metricsAt && now > metricsAt.t) percent = Math.max(0, (cpu - metricsAt.cpu) / ((now - metricsAt.t) / 1000) * 100)
    if (Number.isFinite(cpu)) metricsAt = {t: now, cpu}
    return {cpu: percent === null ? null : Math.round(percent * 10) / 10, memory: (Number(m.memory?.workingSetSize) || 0) * 1024}
  }

  function reset() {
    want = {...want, armed: false}
    channel = null
    board = false; boardUntil = 0
    sync()
  }
  for (const name of ['did-start-navigation', 'render-process-gone', 'destroyed']) win.webContents.on(name, () => {
    want = {armed: false, phrase: false, moments: false, anyone: false, sensitivity: 'medium'}
    testing = 0
    stop(); state = 'off'; reason = ''
  })
  app.on('will-quit', () => stop())

  async function handle(e, op, arg) {
    if (!trusted(e)) return {error: 'Unavailable'}
    switch (op) {
      case 'state': return view()
      case 'config': {
        const a = arg && typeof arg === 'object' ? arg : {}
        const was = board
        board = a.board === true
        if (was && !board) boardUntil = Date.now() + BOARD_TAIL_MS
        const next = {armed: a.armed === true, phrase: a.phrase === true, moments: a.moments === true, anyone: a.anyone === true, sensitivity: LEVELS.includes(a.sensitivity) ? a.sensitivity : 'medium'}
        const relaunch = (state === 'stopped' || state === 'failed') && (!needed() || (!want.phrase && next.phrase) || (!want.moments && next.moments) || (!want.armed && next.armed))
        want = next
        if (relaunch) { restartedAt = 0; state = 'off' }
        sync()
        return view()
      }
      case 'restart': {
        if (!needed()) return view()
        stop()
        restartedAt = 0; state = 'off'
        sync()
        return view()
      }
      case 'test': {
        testing = arg?.on === true ? Date.now() + TEST_MAX_MS : 0
        if (testing && (state === 'stopped' || state === 'failed')) { restartedAt = 0; state = 'off' }
        proc?.postMessage({t: 'reset', who: 'test'})
        sync()
        return view()
      }
      case 'metrics': return {value: metrics()}
      default: return {error: 'Unavailable'}
    }
  }
  // ---- AI agents (main process only; ai-runtime.mjs) ----
  // configure(agentId, {wake:[phrases], stop:[phrases]} | null): the
  //   agent's keywords (null removes them; the process stops when nothing
  //   needs it). feed(agentId, clid, opus|null): a packet the agent's own
  //   connection received (null = end of speech). onHit(fn): {agentId,
  //   clid, kind:'wake'|'stop', at}. onState(fn): (state, reason).
  // Nothing is transcribed; no audio leaves the PC.
  const ai = {
    configure(agentId, words) {
      const before = aiWant.get(agentId)
      if (!words) { if (!before) return; aiWant.delete(agentId) }
      else {
        const clean = list => (Array.isArray(list) ? list : []).filter(p => typeof p === 'string' && p.trim() && p.length <= 64).slice(0, 6)
        const next = {n: before?.n ?? aiSeq++ % 1000, wake: clean(words.wake), stop: clean(words.stop)}
        if (before && JSON.stringify(before) === JSON.stringify(next)) return
        aiWant.set(agentId, next)
      }
      if (state === 'stopped' || state === 'failed') { if (aiWant.size) { restartedAt = 0; state = 'off' } }
      sync()
    },
    feed(agentId, clid, data) {
      const w = aiWant.get(agentId)
      if (!w || !proc || state !== 'listening' || !Number.isInteger(clid)) return
      tee(`a${w.n}:${clid}`, data instanceof Uint8Array ? data : null)
    },
    onHit(fn) { aiHits.add(fn); return () => aiHits.delete(fn) },
    onState(fn) { aiStates.add(fn); return () => aiStates.delete(fn) },
    get state() { return state },
    get ready() { return !!proc && state === 'listening' },
    // Which agents' names this model could not spell (non-Latin letters).
    unsupported: agentId => { const w = aiWant.get(agentId); return !!w && aiKeywords.failed.includes(w.n) },
  }
  return {handle, own, peer, reset, ai, activity: () => ({...activity, running: !!proc, state})}
}
