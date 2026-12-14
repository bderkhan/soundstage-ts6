class Frames extends AudioWorkletProcessor {
  samples = new Float32Array(960)
  pos = 0
  process([input]) {
    if (input[0]) for (const sample of input[0]) {
      this.samples[this.pos++] = sample
      if (this.pos === this.samples.length) {
        this.port.postMessage(this.samples)
        this.pos = 0
      }
    }
    return true
  }
}
registerProcessor('frames', Frames)
