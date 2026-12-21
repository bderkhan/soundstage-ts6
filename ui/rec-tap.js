// Recording tap (ui/recorder.js): an AudioWorkletProcessor with no output. It
// copies what reaches its inputs, all in the same render quantum, so every
// track of a recording is cut on the same samples. Input 0 is the mix, input
// 1 is you, 2 and up are one person each. Every 20 ms it posts
// {at, blocks: [input, Float32Array(left 960, right 960), ...]} to the
// recording worker; an input that was silent is left out. It sends nothing
// back into the graph.
// Control (node.port): {port} once; {pause: bool}; {stop: true}, which posts
// the last part frame (padded) and then {end: true}.
const FRAME = 960
class RecordTap extends AudioWorkletProcessor {
  out = null
  paused = false
  ended = false
  pos = 0
  bufs = []
  loud = []
  constructor() {
    super()
    this.port.onmessage = ({data}) => {
      if (data.port) this.out = data.port
      if (typeof data.pause === 'boolean') this.paused = data.pause
      if (data.stop && !this.ended) {
        if (this.pos) this.post()
        this.ended = true
        this.out?.postMessage({end: true})
      }
    }
  }
  post() {
    const blocks = [], moved = []
    for (let i = 0; i < this.bufs.length; i++) {
      if (!this.loud[i]) continue
      blocks.push(i, this.bufs[i]); moved.push(this.bufs[i].buffer)
      this.bufs[i] = null; this.loud[i] = false
    }
    this.pos = 0
    this.out?.postMessage({blocks}, moved)
  }
  process(inputs) {
    if (this.ended) return false
    if (this.paused || !this.out) return true
    // A render quantum is 128 samples; 960 is not a multiple of it.
    const n = inputs.find(x => x.length)?.[0].length ?? 128
    for (let from = 0; from < n;) {
      const take = Math.min(n - from, FRAME - this.pos)
      for (let i = 0; i < inputs.length; i++) {
        const left = inputs[i][0]
        if (!left) continue
        const right = inputs[i][1] ?? left
        let loud = this.loud[i] === true
        if (!loud) for (let k = from; k < from + take; k++) if (left[k] || right[k]) { loud = true; break }
        if (!loud) continue
        this.loud[i] = true
        const buf = this.bufs[i] ??= new Float32Array(FRAME * 2)
        for (let k = 0; k < take; k++) { buf[this.pos + k] = left[from + k]; buf[FRAME + this.pos + k] = right[from + k] }
      }
      this.pos += take; from += take
      if (this.pos === FRAME) this.post()
    }
    return true
  }
}
registerProcessor('rec-tap', RecordTap)
