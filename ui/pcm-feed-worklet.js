// AudioWorklet: plays 48 kHz stereo PCM pushed over its port (interleaved
// Float32Array chunks, normally 20 ms each from the Windows loopback helper)
// as a steady audio stream for a MediaStreamAudioDestinationNode.
// A 200 ms ring absorbs IPC jitter. Output starts once 40 ms are buffered;
// an underrun plays silence and buffers 40 ms again; more than 120 ms queued
// drops the oldest audio so latency stays bounded. Nothing is ever
// substituted for missing input.
const CAPACITY = 9600 // frames (200 ms)
const TARGET = 1920 // 40 ms
const CEILING = 5760 // 120 ms

class PcmFeed extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ring = new Float32Array(CAPACITY * 2)
    this.read = 0
    this.size = 0
    this.primed = false
    this.stats = {received: 0, underruns: 0, dropped: 0}
    this.port.onmessage = ({data}) => {
      if (data === 'stop') { this.stopped = true; return }
      if (!(data instanceof Float32Array) || data.length % 2) return
      this.push(data)
    }
  }
  push(samples) {
    const frames = samples.length / 2
    this.stats.received += frames
    for (let i = 0; i < frames; i++) {
      if (this.size === CAPACITY) { this.read = (this.read + 1) % CAPACITY; this.size--; this.stats.dropped++ }
      const at = ((this.read + this.size) % CAPACITY) * 2
      this.ring[at] = samples[2 * i]
      this.ring[at + 1] = samples[2 * i + 1]
      this.size++
    }
    if (this.size > CEILING) {
      const skip = this.size - TARGET
      this.read = (this.read + skip) % CAPACITY
      this.size -= skip
      this.stats.dropped += skip
    }
  }
  process(_inputs, outputs) {
    if (this.stopped) return false
    const [left, right = left] = outputs[0]
    if (!this.primed && this.size >= TARGET) this.primed = true
    for (let i = 0; i < left.length; i++) {
      if (!this.primed || this.size === 0) {
        if (this.primed) { this.primed = false; this.stats.underruns++ }
        left[i] = right[i] = 0
        continue
      }
      const at = this.read * 2
      left[i] = this.ring[at]
      right[i] = this.ring[at + 1]
      this.read = (this.read + 1) % CAPACITY
      this.size--
    }
    return true
  }
}
registerProcessor('pcm-feed', PcmFeed)
