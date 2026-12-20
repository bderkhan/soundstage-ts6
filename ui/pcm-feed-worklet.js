// AudioWorklet: mixes 48 kHz stereo PCM pushed over its port (interleaved
// Float32Array chunks of 20 ms, one 'src' per captured app or app stream)
// into one steady stream for a MediaStreamAudioDestinationNode.
// Every source has its own 200 ms ring against IPC jitter. Its output starts
// once 40 ms are buffered; an underrun plays silence and buffers again, 20 ms
// more (up to 80) if the audio was only late, so one jittery app does not keep
// crackling; more than 120 ms queued drops the oldest audio so latency stays
// bounded.
// So one app pausing, stalling or closing never touches the others, and
// nothing is ever substituted for missing input.
// Volumes belong to apps ({app, gain}, 10 ms ramp). The sum is limited only
// where it would clip: below full scale every sample passes unchanged.
const CAPACITY = 9600 // frames (200 ms)
const TARGET = 1920 // 40 ms
const STEP = 960, MAX_TARGET = 3840 // 20 ms, 80 ms
const LATE = 9600 // back within 200 ms: late, not paused
const CEILING = 5760 // 120 ms
const MAX_SOURCES = 64
const RAMP = 1 - Math.exp(-1 / 480) // volume: 10 ms
const RECOVER = 1 - Math.exp(-1 / 2400) // limiter release: 50 ms

class PcmFeed extends AudioWorkletProcessor {
  constructor() {
    super()
    this.sources = new Map() // src -> {app, ring, read, size, target, primed, ran (dry), idle}
    this.gains = new Map() // app -> {now, to}
    this.limit = 1
    this.stats = {received: 0, underruns: 0, dropped: 0}
    this.port.onmessage = ({data}) => {
      if (data === 'stop') { this.stopped = true; return }
      if (data === 'clear') { this.sources.clear(); return } // the source is gone: silence from here on
      if (data?.pcm instanceof Float32Array && data.pcm.length % 2 === 0) this.push(data)
      else if (Number.isFinite(data?.gain)) {
        const to = Math.min(1, Math.max(0, data.gain)), gain = this.gains.get(data.app)
        if (gain) gain.to = to
        else this.gains.set(data.app, {now: to, to})
      } else if (data?.end) this.drop(data.end)
    }
  }
  // An app was unticked: silent at once.
  drop(app) {
    for (const [src, source] of this.sources) if (source.app === app) this.sources.delete(src)
    this.gains.delete(app)
  }
  push({src, app, pcm}) {
    let source = this.sources.get(src)
    if (!source) {
      if (this.sources.size >= MAX_SOURCES) this.sources.delete(this.sources.keys().next().value)
      this.sources.set(src, source = {app, ring: new Float32Array(CAPACITY * 2), read: 0, size: 0, target: TARGET, primed: false, ran: false, idle: 0})
    }
    if (source.ran) {
      source.ran = false
      if (source.idle < LATE) source.target = Math.min(MAX_TARGET, source.target + STEP)
    }
    const frames = pcm.length / 2
    this.stats.received += frames
    for (let i = 0; i < frames; i++) {
      if (source.size === CAPACITY) { source.read = (source.read + 1) % CAPACITY; source.size--; this.stats.dropped++ }
      const at = ((source.read + source.size) % CAPACITY) * 2
      source.ring[at] = pcm[2 * i]
      source.ring[at + 1] = pcm[2 * i + 1]
      source.size++
    }
    if (source.size > CEILING) {
      const skip = source.size - source.target
      source.read = (source.read + skip) % CAPACITY
      source.size -= skip
      this.stats.dropped += skip
    }
  }
  process(_inputs, outputs) {
    if (this.stopped) return false
    const [left, right = left] = outputs[0]
    left.fill(0)
    right.fill(0)
    for (const [src, source] of this.sources) {
      if (!source.primed && source.size >= source.target) source.primed = true
      // Each source starts from the app's volume at the top of this block.
      const gain = this.gains.get(source.app)
      let now = gain?.now ?? 1
      const to = gain?.to ?? 1
      for (let i = 0; i < left.length; i++) {
        if (now !== to) { now += (to - now) * RAMP; if (Math.abs(to - now) < 1e-4) now = to }
        if (!source.primed) break
        if (source.size === 0) { source.primed = false; source.ran = true; this.stats.underruns++; break }
        const at = source.read * 2
        left[i] += source.ring[at] * now
        right[i] += source.ring[at + 1] * now
        source.read = (source.read + 1) % CAPACITY
        source.size--
      }
      // Ended streams (a closed app, the previous track): forget after 10 s.
      source.idle = source.primed ? 0 : source.idle + left.length
      if (source.idle > 480000) this.sources.delete(src)
    }
    for (const gain of this.gains.values()) {
      for (let i = 0; i < left.length && gain.now !== gain.to; i++) { gain.now += (gain.to - gain.now) * RAMP; if (Math.abs(gain.to - gain.now) < 1e-4) gain.now = gain.to }
    }
    for (let i = 0; i < left.length; i++) {
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]))
      if (this.limit < 1) { this.limit += (1 - this.limit) * RECOVER; if (this.limit > 0.9999) this.limit = 1 }
      if (peak * this.limit > 1) this.limit = 1 / peak
      if (this.limit < 1) { left[i] *= this.limit; right[i] *= this.limit }
    }
    return true
  }
}
registerProcessor('pcm-feed', PcmFeed)
