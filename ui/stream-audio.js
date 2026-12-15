// Per-app stream audio in the page. Main (stream-audio.mjs) starts the
// source for a share picker; this turns it into the one audio track that is
// published with the stream:
//   'device' (Linux): PipeWire's virtual source "vencord-screen-share", fed
//     by venmic with only the chosen app (or every app except Soundstage).
//   'pcm' (Windows): 48 kHz stereo float chunks from the loopback helper,
//     played by ui/pcm-feed-worklet.js.
// Both go through a dedicated AudioContext that outputs nowhere
// (sinkId none) into a MediaStreamAudioDestinationNode, so the published
// track never ends because its source did: a lost source becomes silence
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

const NOTICES = {
  ERR_WORKER: 'Stream sound stopped: the audio helper closed. Your stream continues without sound.',
  ERR_TARGET_GONE: 'Stream sound stopped: the app you shared sound from closed. Your stream continues without sound.',
  ERR_EXIT: 'Stream sound stopped. Your stream continues without sound.',
}
const sessions = new Map() // id -> {ctx, feed?, inputs, onEnded}
const taps = new Map() // id -> fn(Float32Array): level meters on helper PCM (monitor)
let listening = false
function listen() {
  if (listening) return
  listening = true
  window.stage.streamAudioEvents((kind, value) => {
    // A meter reads the chunk before the stream's worklet takes it over.
    const tap = taps.get(value?.id)
    if (tap && kind === 'pcm' && value.pcm instanceof Float32Array) tap(value.pcm)
    const session = sessions.get(value?.id)
    if (!session) return
    if (kind === 'pcm' && session.feed && value.pcm instanceof Float32Array) session.feed.port.postMessage(value.pcm, [value.pcm.buffer])
    else if (kind === 'state' && (value.state === 'ended' || value.state === 'error')) {
      // The published track stays (silent); only its source is gone.
      stopInputs(session)
      session.feed?.port.postMessage('stop')
      session.onEnded(NOTICES[value.code] ?? NOTICES.ERR_EXIT)
    }
  })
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
// reported for id ('device' or 'pcm'). onEnded(message) is called once if the
// source goes away while sharing.
export async function attach(media, { id, via, onEnded = () => {} }) {
  if (sessions.has(id) || (via !== 'device' && via !== 'pcm')) return null
  listen()
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId: { type: 'none' } })
  const session = { ctx, inputs: [], ended: false, onEnded: message => { if (!session.ended) { session.ended = true; onEnded(message) } } }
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
      ctx.createMediaStreamSource(input).connect(destination)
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
  return track
}

const peakOf = samples => { let peak = 0; for (const v of samples) { const a = v < 0 ? -v : v; if (a > peak) peak = a } return peak }
// Level meter for the share dialog's preview: onLevel(peak 0..1) about every
// 100 ms from the sound main already granted to picker id (it starts
// nothing). Reads the same source the stream will publish, outputs nowhere
// and sends nothing. Returns {stop()} or null when there is no such source.
export async function monitor(id, via, onLevel) {
  if (via === 'pcm') {
    listen()
    let peak = 0, last = 0
    const tap = pcm => {
      peak = Math.max(peak, peakOf(pcm))
      const now = performance.now()
      if (now - last >= 100) { last = now; onLevel(peak); peak = 0 }
    }
    taps.set(id, tap)
    return { stop() { if (taps.get(id) === tap) taps.delete(id) } }
  }
  if (via !== 'device') return null
  const deviceId = await findSource(performance.now() + 3000)
  if (!deviceId) return null
  let input
  try {
    input = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } } })
  } catch { return null }
  const [track] = input.getAudioTracks()
  // Exactly the stream-audio source, or nothing (never another microphone).
  if (track?.getSettings().deviceId !== deviceId) { input.getTracks().forEach(t => t.stop()); return null }
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'playback', sinkId: { type: 'none' } })
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  ctx.createMediaStreamSource(input).connect(analyser)
  if (ctx.state !== 'running') await ctx.resume().catch(() => {})
  const buffer = new Float32Array(analyser.fftSize)
  const timer = setInterval(() => { analyser.getFloatTimeDomainData(buffer); onLevel(peakOf(buffer)) }, 100)
  let stopped = false
  return { stop() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    input.getTracks().forEach(t => t.stop())
    void ctx.close().catch(() => {})
  } }
}

// Ends the page side and tells main (no gesture needed).
export function release(id) {
  taps.delete(id)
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

export const state = arg => window.stage.streamAudio('state', arg)
export const apps = id => window.stage.streamAudio('apps', { id })
