// Recording encoder (ui/recorder.js), off the page's main thread. It gets 20 ms
// of audio per input from ui/rec-tap.js and turns each track into one Opus
// packet per 20 ms. Frame n of every track is the same 20 ms. A track that is
// silent is not encoded: its packet is empty and main writes silence.
//   in:  {start, port, tracks, max}   tracks: a file per person too
//        {watch: bool}                levels for the open panel, 10 a second
//        {finish: true}               the tap is gone: end with what arrived
//   out: {batch: {frames, tracks: [{track, input, sizes, data}]}}  ~2 a second
//        {frames, levels?}            how much is recorded, 20 ms frames
//        {full: input}                heard, but every track is taken
//        {error} or {end: true, frames}
const FRAME = 960, BATCH = 25
// Frames of real zeros after a sound, so the codec's tail is written out.
const TAIL = 4
// Wait this long before encoding: your own outgoing frame is encoded at the same
// moment, and must never queue behind a recording for a CPU core. (Measured:
// without it, live frames left up to 9 ms later at p99 on a busy machine.)
const YIELD_MS = 10
const EMPTY = new Uint8Array(0)
const CONFIG = {codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 96000, opus: {frameDuration: 20000, application: 'audio', complexity: 9}}
let tracks = [], byInput = new Map(), perPerson = false, max = 1
let frame = 0, sent = 0, ended = false, failed = false, watching = false, peaks = new Map(), ticks = 0

function fail() {
  if (failed) return
  failed = true
  postMessage({error: true})
}
// The recording branch alone can look ahead one frame. Leave ~3 dB for
// Opus reconstruction peaks, without turning down ordinary speech. Both
// ends of the gain ramp must fit this frame; the end must also fit the
// next. Link L/R, and recover at most 0.08 per 20 ms to avoid a gain jump.
const CEILING = 0.7, RELEASE = 0.08
function headroom(pcm) {
  let peak = CEILING
  if (pcm) for (let i = 0; i < pcm.length; i++) {
    // A single bad sample must not poison this track's gain for later frames.
    if (!Number.isFinite(pcm[i])) pcm[i] = 0
    peak = Math.max(peak, Math.abs(pcm[i]))
  }
  return CEILING / peak
}
class Track {
  // Packets from frame `from` on: a Uint8Array, or null while encoding.
  packets = []; waiting = []; tail = 0; time = 0; encoder = null
  constructor(index, input) { this.index = index; this.input = input; this.from = sent }
  get ready() { const n = this.packets.indexOf(null); return n < 0 ? this.packets.length : n }
  pending = undefined; gain = 1; limit = 1
  add(pcm) {
    const next = headroom(pcm)
    this.drain(next)
    this.pending = pcm ?? null // null is a frame of silence; undefined means no frame yet
    this.limit = next
  }
  drain(next = 1) {
    let pcm = this.pending
    if (pcm === undefined) return
    const start = Math.min(this.gain, this.limit), end = Math.min(this.limit, next, start + RELEASE)
    if (pcm && (start < 1 || end < 1)) {
      for (let i = 0; i < FRAME; i++) {
        const gain = start + (end - start) * i / FRAME
        pcm[i] *= gain; pcm[i + FRAME] *= gain
      }
    }
    this.gain = end
    if (pcm) this.tail = TAIL
    else if (this.tail) { this.tail--; pcm = new Float32Array(FRAME * 2) }
    if (!pcm) { this.packets.push(EMPTY); return }
    if (!this.encoder) {
      this.encoder = new AudioEncoder({error: fail, output: chunk => {
        const data = new Uint8Array(chunk.byteLength), slot = this.waiting.shift()
        chunk.copyTo(data)
        if (slot !== undefined) this.packets[slot - this.from] = data
        flush()
      }})
      this.encoder.configure(CONFIG)
    }
    this.waiting.push(this.from + this.packets.length)
    this.packets.push(null)
    const data = new AudioData({format: 'f32-planar', sampleRate: 48000, numberOfFrames: FRAME, numberOfChannels: 2, timestamp: this.time, data: pcm})
    this.time += 20000
    this.encoder.encode(data); data.close()
  }
}
function trackFor(input) {
  let t = byInput.get(input)
  if (t !== undefined) return t
  if (!perPerson && input !== 0) return null
  if (tracks.length >= max) { byInput.set(input, null); postMessage({full: input}); return null }
  t = new Track(tracks.length, input)
  // Silent up to here within this batch; main fills everything before it.
  for (let i = sent; i < frame; i++) t.packets.push(EMPTY)
  tracks.push(t); byInput.set(input, t)
  return t
}
// Whole batches, as far as every track is encoded.
function flush(all = false) {
  if (failed) return
  for (;;) {
    let n = frame - sent
    for (const t of tracks) n = Math.min(n, t.ready)
    if (!all && n < BATCH || n < 1) return
    n = Math.min(n, 400)
    const list = [], moved = []
    for (const t of tracks) {
      const packets = t.packets.splice(0, n)
      t.from += n
      const total = packets.reduce((s, p) => s + p.length, 0)
      // Nothing but silence: main knows what to do without it.
      if (!total) continue
      const sizes = Uint16Array.from(packets, p => p.length), data = new Uint8Array(total)
      let at = 0
      for (const p of packets) { data.set(p, at); at += p.length }
      list.push({track: t.index, input: t.input, sizes, data}); moved.push(sizes.buffer, data.buffer)
    }
    sent += n
    postMessage({batch: {frames: n, tracks: list}}, moved)
  }
}
async function finish() {
  if (ended) return
  ended = true
  try {
    for (const t of tracks) t.drain()
    await Promise.all(tracks.map(t => t.encoder?.state === 'configured' ? t.encoder.flush() : null))
  } catch { fail() }
  flush(true)
  for (const t of tracks) if (t.encoder && t.encoder.state !== 'closed') t.encoder.close()
  postMessage({end: true, frames: sent})
}
function receive({data}) {
  if (data.end) return void finish()
  if (ended || failed) return
  const got = new Map()
  for (let i = 0; i < data.blocks.length; i += 2) got.set(data.blocks[i], data.blocks[i + 1])
  try {
    for (const input of got.keys()) trackFor(input)
    for (const t of tracks) t.add(got.get(t.input))
  } catch { return fail() }
  frame++
  if (watching) for (const [input, pcm] of got) {
    let p = peaks.get(input) ?? 0
    for (let i = 0; i < pcm.length; i += 4) { const v = Math.abs(pcm[i]); if (v > p) p = v }
    peaks.set(input, p)
  }
  if (++ticks % (watching ? 5 : 25) === 0) { postMessage({frames: frame, levels: watching ? [...peaks] : undefined}); peaks.clear() }
  flush()
}
onmessage = ({data}) => {
  if (data.start) {
    perPerson = data.tracks === true; max = data.max
    trackFor(0)
    if (perPerson) trackFor(1)
    data.port.onmessage = e => setTimeout(receive, YIELD_MS, e)
  }
  if (typeof data.watch === 'boolean') { watching = data.watch; peaks.clear() }
  if (data.finish) void finish()
}
