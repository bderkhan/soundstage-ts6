// 20 ms frames (960 samples at 48 kHz) of the processed microphone (input 0)
// for voice activity and the Opus encoder. Input 1 is the optional soundboard
// bus (ui/voice.js board): unconnected while the board is idle, so it has no
// channels and each frame is posted exactly as before, as the bare
// Float32Array. While the bus is connected the frame is posted as
// {mic, board}, sample-aligned (a bus that joins mid-frame is zero before it).
class Frames extends AudioWorkletProcessor {
  samples = new Float32Array(960)
  board = new Float32Array(960)
  boarded = false
  pos = 0
  process([input, bus]) {
    const mic = input?.[0]
    if (!mic) return true
    const channels = bus?.length ?? 0
    for (let i = 0; i < mic.length; i++) {
      if (channels) {
        if (!this.boarded) { this.board.fill(0, 0, this.pos); this.boarded = true }
        let v = bus[0][i]
        if (channels > 1) { for (let c = 1; c < channels; c++) v += bus[c][i]; v /= channels }
        this.board[this.pos] = v
      } else if (this.boarded) this.board[this.pos] = 0
      this.samples[this.pos++] = mic[i]
      if (this.pos === this.samples.length) {
        this.port.postMessage(this.boarded ? {mic: this.samples, board: this.board} : this.samples)
        this.pos = 0
        this.boarded = false
      }
    }
    return true
  }
}
registerProcessor('frames', Frames)
