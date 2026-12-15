// Clip That hands-free "Test it" (design-voice-trigger-027 §4): your
// microphone through the same noise filter and the same Opus settings
// Soundstage sends (32 kbps, mono, 20 ms), encoded HERE and handed to Clip
// Ears only. Nothing extra is sent to the server and nothing is saved.
//   - In a call and unmuted: the live capture's processed output (the
//     channel hears you as usual, exactly like the microphone test).
//   - Muted or not connected: a private capture with the chosen input,
//     processing and input gain, released the moment the test ends.
// Speech bursts (voice activity at your threshold) mark tries; the page
// matches Clip Ears' "heard" events against them.
import {prefs,audioPro} from './prefs.js'
import {Filter,constraints} from './noise-filter.js'
import {input} from './voice.js'

const HANG_MS = 300
const $ = id => document.getElementById(id)

// onLevel(0..1), onBurst({start, end, ms}), onError(text). Returns {stop(), own, startedAt}.
export async function startClipTest({voice, send, onLevel, onBurst, onSpeech}) {
  const v = voice()
  const tap = v?.tap
  let ctx, from, own = null
  if (tap) { ctx = tap.context; from = tap }
  else {
    if (!input.ready) throw new Error(`Choose a microphone first (lost: ${input.chosen.label}).`)
    ctx = v ? v.ctx : new AudioContext({sampleRate: 48000, latencyHint: 'interactive', sinkId: {type: 'none'}})
    const audio = constraints(), device = input.chosen
    if (device.id) audio.deviceId = {exact: device.id}
    let stream
    try { stream = await navigator.mediaDevices.getUserMedia({audio}) } catch {
      if (!v) ctx.close().catch(() => {})
      throw new Error('Could not open the microphone. Check permissions and device settings.')
    }
    const filter = new Filter(ctx, {onchange: () => {}, onfail: () => {}})
    const src = ctx.createMediaStreamSource(stream)
    filter.input.gain.value = audioPro.get('inputGain') / 100
    src.connect(filter.input)
    void filter.set(prefs.get('noiseSuppression'))
    from = filter.output
    own = {stream, src, filter, private: !v}
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  const dest = ctx.createMediaStreamDestination()
  dest.channelCount = 1
  from.connect(dest)
  const [track] = dest.stream.getAudioTracks()
  const reader = new MediaStreamTrackProcessor({track}).readable.getReader()
  let stopped = false, scratch = null, speaking = false, burstStart = 0, lastVoice = 0, time = 0
  const encoder = new AudioEncoder({
    output: chunk => { if (stopped) return; const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); send(bytes) },
    error: () => {},
  })
  encoder.configure({codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000, opus: {frameDuration: 20000}})
  const threshold = () => Number($('threshold')?.value ?? 12) / 1000
  ;(async () => {
    for (;;) {
      let r
      try { r = await reader.read() } catch { break }
      if (r.done || stopped) { r.value?.close(); break }
      const data = r.value
      try {
        // Level, read in the frame's own sample format (plane 0).
        const size = data.allocationSize({planeIndex: 0})
        if (!scratch || scratch.byteLength < size) scratch = new ArrayBuffer(size)
        data.copyTo(scratch, {planeIndex: 0})
        const f = data.format
        const view = f?.startsWith('f32') ? new Float32Array(scratch, 0, size >> 2) : f?.startsWith('s16') ? new Int16Array(scratch, 0, size >> 1) : new Int32Array(scratch, 0, size >> 2)
        const scale = f?.startsWith('f32') ? 1 : f?.startsWith('s16') ? 1 / 32768 : 1 / 2147483648
        let sum = 0
        for (let i = 0; i < view.length; i++) { const x = view[i] * scale; sum += x * x }
        const rms = Math.sqrt(sum / Math.max(1, view.length))
        onLevel(Math.min(1, Math.max(0, (20 * Math.log10(Math.max(rms, 1e-6)) + 60) / 60)), rms)
        const now = performance.now()
        if (rms > threshold()) {
          if (!speaking) { speaking = true; burstStart = now; onSpeech?.(true) }
          lastVoice = now
        } else if (speaking && now - lastVoice > HANG_MS) {
          speaking = false
          onSpeech?.(false)
          onBurst({start: burstStart, end: lastVoice, ms: lastVoice - burstStart})
        }
        // Encode exactly what Soundstage would send (mono; the encoder makes
        // 20 ms packets). Plane 0 is the first channel, or all of a mono frame.
        const mono = data.numberOfChannels === 1 || f?.endsWith('-planar')
        const frame = mono ? new AudioData({format: data.format, sampleRate: data.sampleRate, numberOfFrames: data.numberOfFrames, numberOfChannels: 1, timestamp: time, data: scratch.slice(0, size)}) : null
        if (!frame) continue
        time += Math.round(data.numberOfFrames / data.sampleRate * 1e6)
        if (encoder.state === 'configured' && encoder.encodeQueueSize < 8) encoder.encode(frame)
        frame.close()
      } catch { /* a bad frame is skipped */ } finally { data.close() }
    }
  })()
  return {
    own: !!own,
    get speaking() { return speaking },
    get lastVoice() { return lastVoice },
    stop() {
      if (stopped) return
      stopped = true
      try { reader.cancel().catch(() => {}) } catch { /* gone */ }
      try { from.disconnect(dest) } catch { /* graph gone */ }
      track.stop()
      try { if (encoder.state !== 'closed') encoder.close() } catch { /* closed */ }
      if (own) {
        own.stream.getTracks().forEach(t => t.stop())
        try { own.src.disconnect() } catch { /* closed */ }
        own.filter.close()
        if (own.private) ctx.close().catch(() => {})
      }
      send(null)
    },
  }
}
