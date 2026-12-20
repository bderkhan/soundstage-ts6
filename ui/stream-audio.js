// Stream audio in the page. Main (stream-audio.mjs) starts the sources the
// user ticked; this turns them into the one audio track that is published
// with the stream:
//   'pcm': 48 kHz stereo float chunks per app (Windows loopback helpers,
//     Linux per-stream captures), mixed with each app's volume by
//     ui/pcm-feed-worklet.js.
//   'device' (Linux): PipeWire's virtual source "vencord-screen-share", fed
//     by venmic with every app except Soundstage (or, where single streams
//     cannot be captured, only the ticked apps at one common volume).
// Both go through a dedicated AudioContext that outputs nowhere
// (sinkId none) into a MediaStreamAudioDestinationNode, so the published
// track never ends because a source did: a lost source becomes silence
// plus a notice, never another source (no microphone substitution).
// Teardown: the stream's MediaStream going inactive (stop, channel change,
// disconnect) releases everything here and in main.

// venmic's virtual nodes. They are not microphones or speakers.
const VIRTUAL_INPUT = 'vencord-screen-share'
const VIRTUAL_OUTPUT = 'vencord-sink'
const virtual = device => (device.kind === 'audioinput' && device.label === VIRTUAL_INPUT) ||
  (device.kind === 'audiooutput' && device.label === VIRTUAL_OUTPUT)

const enumerate = MediaDevices.prototype.enumerateDevices
let hidden = false
// Microphone and speaker lists never offer the stream-audio virtual nodes
// (they exist only while sharing app sound on Linux).
export function hideStreamSources() {
  if (hidden) return
  hidden = true
  MediaDevices.prototype.enumerateDevices = async function () {
    return (await enumerate.call(this)).filter(device => !virtual(device))
  }
}

const SILENT = 'Your stream continues without sound. Nothing else is shared instead.'
const NOTICES = {
  ERR_WORKER: `Stream sound stopped: the audio helper closed. ${SILENT}`,
  ERR_EXIT: `Stream sound stopped. ${SILENT}`,
}
function appNotice({ app, state, rest }) {
  const what = state === 'gone' ? `${app.name} closed, so its sound stopped.` : `Couldn’t capture sound from ${app.name}.`
  return `${what} ${rest ? 'The other apps you picked are still shared.' : SILENT}`
}
const sessions = new Map() // id -> {ctx, media, feed?, level?, inputs, volume(name), known, told, onEnded, onNote}
const lists = new Map() // id -> {onApps, onLevels}: shown app lists
let listening = false
function listen() {
  if (listening) return
  listening = true
  window.stage.streamAudioEvents((kind, value) => {
    if (kind === 'apps') { for (const list of lists.values()) list.onApps?.(value); return }
    if (kind === 'levels') { for (const list of lists.values()) list.onLevels?.(value.levels); return }
    const session = sessions.get(value?.id)
    if (kind === 'state' && value?.app) { lists.get(value.id)?.onState?.(value); if (session) told(session, value); return }
    if (!session) return
    if (kind === 'pcm' && session.feed && value.pcm instanceof Float32Array) {
      const { src, app, name, pcm } = value
      // An app's volume is set before its first sample is.
      if (!session.known.has(app)) { session.known.set(app, name); session.feed.port.postMessage({ app, gain: session.volume(name) }) }
      session.feed.port.postMessage({ src, app, pcm }, [pcm.buffer])
    } else if (kind === 'state' && (value.state === 'ended' || value.state === 'error')) {
      // The published track stays (silent); only its source is gone.
      stopInputs(session)
      session.feed?.port.postMessage('clear')
      session.onEnded(NOTICES[value.code] ?? NOTICES.ERR_EXIT)
    }
  })
}
// One notice per app that closed or failed.
function told(session, value) {
  if (value.state !== 'gone' && value.state !== 'failed') { session.told.delete(value.app.key); return }
  if (session.told.has(value.app.key)) return
  session.told.add(value.app.key)
  session.onNote(appNotice(value))
}
const stopInputs = session => { for (const track of session.inputs.splice(0)) track.stop() }

async function findSource(deadline) {
  // The virtual source appears a moment after venmic links.
  for (;;) {
    const devices = await enumerate.call(navigator.mediaDevices)
    const device = devices.find(d => d.kind === 'audioinput' && d.label === VIRTUAL_INPUT && d.deviceId)
    if (device) return device.deviceId
    if (performance.now() > deadline) return null
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

// Adds the stream-audio track for picker/stream id to media and returns it,
// or null (nothing added; main's grant is released). via is what main
// reported for id ('device' or 'pcm'); volume(name) -> 0..1 is an app's
// volume (name undefined: all of it). onEnded(message) is called once if the
// sound goes away while sharing, onNote(message) when one app does.
export async function attach(media, { id, via, volume = () => 1, onEnded = () => {}, onNote = () => {} }) {
  if (sessions.has(id) || (via !== 'device' && via !== 'pcm')) return null
  listen()
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId: { type: 'none' } })
  const session = { ctx, media, volume, onNote, known: new Map(), told: new Set(), inputs: [], ended: false, onEnded: message => { if (!session.ended) { session.ended = true; onEnded(message) } } }
  sessions.set(id, session)
  const destination = ctx.createMediaStreamDestination()
  destination.channelCount = 2
  let track
  try {
    if (via === 'pcm') {
      await ctx.audioWorklet.addModule(new URL('./pcm-feed-worklet.js', import.meta.url))
      session.feed = new AudioWorkletNode(ctx, 'pcm-feed', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
      session.feed.connect(destination)
    } else {
      const deviceId = await findSource(performance.now() + 3000)
      if (!deviceId) throw new Error('No stream audio source')
      // Exactly that source, unprocessed, stereo. Never another device.
      const input = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } } })
      session.inputs.push(...input.getTracks())
      const [sourceTrack] = input.getAudioTracks()
      if (sessions.get(id) !== session || sourceTrack?.getSettings().deviceId !== deviceId) throw new Error('Unexpected stream audio source')
      sourceTrack.addEventListener('ended', () => session.onEnded(NOTICES.ERR_WORKER), { once: true })
      session.level = new GainNode(ctx, { gain: volume() })
      ctx.createMediaStreamSource(input).connect(session.level).connect(destination)
    }
    if (ctx.state !== 'running') await ctx.resume().catch(() => {})
    track = destination.stream.getAudioTracks()[0]
    track.contentHint = 'music'
  } catch {
    release(id)
    return null
  }
  if (sessions.get(id) !== session) { track.stop(); return null }
  media.addTrack(track)
  session.track = track
  // The stream owns the track from here; when the stream's media is done,
  // so is the audio.
  const done = () => release(id)
  media.addEventListener('inactive', done, { once: true })
  track.addEventListener('ended', done, { once: true })
  // stop() fires no 'ended' on the track itself: also notice a stopped track.
  session.watch = setInterval(() => { if (track.readyState === 'ended') done() }, 1000)
  // Apps that closed or failed before this page listened.
  const { apps = [], wants = [] } = await state({ id }).catch(() => ({}))
  const rest = wants.length > 0 || apps.some(app => ['live', 'idle', 'included'].includes(app.state))
  if (sessions.get(id) === session) for (const app of apps) told(session, { app, state: app.state, rest })
  return track
}

// Ends the page side and tells main (no gesture needed).
export function release(id) {
  lists.delete(id)
  const session = sessions.get(id)
  sessions.delete(id)
  if (session) {
    clearInterval(session.watch)
    stopInputs(session)
    session.feed?.port.postMessage('stop')
    session.track?.stop()
    void session.ctx.close().catch(() => {})
  }
  return window.stage.streamAudio('release', { id }).catch(() => {})
}

// The sound id behind a published MediaStream, or null (no stream sound).
export const soundOf = media => [...sessions].find(([, session]) => session.media === media)?.[0] ?? null

// Live volume: of one app by its name, or of everything on 'device'.
export function setVolume(id, name, value) {
  const session = sessions.get(id)
  if (!session) return
  if (session.level) { if (name === undefined) session.level.gain.setTargetAtTime(value, session.ctx.currentTime, 0.01); return }
  for (const [app, known] of session.known) if (known === name) session.feed.port.postMessage({ app, gain: value })
}

export const state = arg => window.stage.streamAudio('state', arg)
// Shows the apps playing sound for picker/stream id until unwatch(id):
// {apps, levels, volume} or {error, code}. handlers: onApps({apps, error?}),
// onLevels({key: peak 0..1}), onState({app, state}).
export async function watch(id, { levels = false, ...handlers } = {}) {
  listen()
  lists.set(id, handlers)
  const result = await window.stage.streamAudio('watch', { id, levels }).catch(() => ({ error: 'Unavailable' }))
  if (result.error && lists.get(id) === handlers) lists.delete(id)
  return result
}
export function unwatch(id) {
  if (lists.delete(id)) void window.stage.streamAudio('unwatch', { id }).catch(() => {})
}
// Changes the ticked apps of a running stream, on the user's click.
export async function pick(id, keys, wants, volume) {
  const session = sessions.get(id)
  if (session && volume) session.volume = volume
  if (session?.feed) for (const app of [...session.known.keys()]) if (!keys.includes(app)) { session.known.delete(app); session.feed.port.postMessage({ end: app }) }
  return window.stage.streamAudio('pick', { id, keys, wants }).catch(() => ({ error: 'Unavailable' }))
}
