// One Opus track in a WebM file, written as it arrives (recording.mjs).
// Every append is a whole cluster of known size, so a file cut off by a crash
// still plays up to its last half second. finish() adds the seek index and
// writes the real length and size into the header, whose size never changes.
// All packets are 20 ms (960 samples at 48 kHz), stereo. Frame n of every
// track of one recording is the same 20 ms of the call.
export const FRAME_MS = 20
// A 20 ms stereo CELT packet that decodes to digital silence.
export const SILENCE = Uint8Array.from([0xfc, 0xff, 0xfe])
// The encoder's look-ahead (libopus, 48 kHz). The same for every track.
const PRE_SKIP = 312
const CUE_EVERY = 250, SILENT_RUN = 250
const HEADER_SEEK = 80

const concat = parts => Buffer.concat(parts.map(p => Buffer.from(p.buffer ?? p, p.byteOffset ?? 0, p.byteLength ?? p.length)))
function uint(n, bytes = Math.max(1, Math.ceil(n.toString(2).length / 8))) {
  const b = Buffer.alloc(bytes)
  for (let i = bytes - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256) }
  return b
}
// Element size as an EBML vint of 1-8 bytes; width fixes it.
function size(n, width = 0) {
  let w = width || 1
  if (!width) while (n >= 2 ** (7 * w) - 1) w++
  const b = uint(n, w)
  b[0] |= 0x80 >> (w - 1)
  return b
}
const el = (id, body, width) => { const b = Array.isArray(body) ? concat(body) : body; return concat([uint(id), size(b.length, width), b]) }
const num = (id, n, bytes) => el(id, uint(n, bytes))
const str = (id, s) => el(id, Buffer.from(s, 'utf8'))
const f64 = (id, n) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return el(id, b) }

const EBML = el(0x1a45dfa3, [num(0x4286, 1), num(0x42f7, 1), num(0x42f2, 4), num(0x42f3, 8), str(0x4282, 'webm'), num(0x4287, 4), num(0x4285, 2)])
const UNKNOWN = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
const OPUS_HEAD = (() => {
  const b = Buffer.alloc(19)
  b.write('OpusHead', 0, 'latin1'); b[8] = 1; b[9] = 2; b.writeUInt16LE(PRE_SKIP, 10); b.writeUInt32LE(48000, 12)
  return b
})()
const TRACKS = el(0x1654ae6b, el(0xae, [num(0xd7, 1), num(0x73c5, 1), num(0x9c, 0), num(0x83, 2), str(0x86, 'A_OPUS'),
  num(0x56aa, 6500000), num(0x56bb, 80000000), el(0xe1, [f64(0xb5, 48000), num(0x9f, 2)]), el(0x63a2, OPUS_HEAD)]))
const info = ms => el(0x1549a966, [num(0x2ad7b1, 1000000), str(0x4d80, 'Soundstage'), str(0x5741, 'Soundstage'), f64(0x4489, ms)])
const START = EBML.length + 4 + 8            // first byte inside the segment
const INFO = info(0)
// done: {ms, cues (offset inside the segment), bytes (segment size)} at the end.
function header(done) {
  let seek = Buffer.alloc(0)
  if (done) {
    const entry = (id, at) => el(0x4dbb, [el(0x53ab, uint(id)), num(0x53ac, at, 8)])
    seek = el(0x114d9b74, [entry(0x1549a966, HEADER_SEEK), entry(0x1654ae6b, HEADER_SEEK + INFO.length), ...(done.cues ? [entry(0x1c53bb6b, done.cues)] : [])])
  }
  const room = HEADER_SEEK - seek.length
  return concat([EBML, uint(0x18538067), done ? size(done.bytes, 8) : UNKNOWN, seek, concat([uint(0xec), size(room - 2), Buffer.alloc(room - 2)]), info(done?.ms ?? 0), TRACKS])
}
const HEADER = header(null)

// blocks: [Uint8Array] packets from frame `at`.
function cluster(at, packets) {
  const parts = [num(0xe7, at * FRAME_MS, 8)]
  packets.forEach((p, i) => {
    const ms = i * FRAME_MS
    parts.push(uint(0xa3), size(p.length + 4), Buffer.from([0x81, ms >> 8, ms & 255, 0x80]), p)
  })
  return el(0x1f43b675, parts)
}

export class OpusWebm {
  #file; #cues = []; #at = 0
  frames = 0
  // file: an open, empty FileHandle this writer owns until finish().
  constructor(file) { this.#file = file }
  get bytes() { return this.#at }
  async #write(bytes, position = this.#at) {
    let done = 0
    while (done < bytes.length) {
      const {bytesWritten} = await this.#file.write(bytes, done, bytes.length - done, position + done)
      if (!bytesWritten) throw Object.assign(Error('Short write'), {code: 'ENOSPC'})
      done += bytesWritten
    }
  }
  async open() { await this.#write(HEADER, 0); this.#at = HEADER.length }
  // packets: one Uint8Array per 20 ms; an empty one is silence. At most 10 s.
  async append(packets) {
    const bytes = cluster(this.frames, packets.map(p => p.length ? p : SILENCE))
    await this.#write(bytes)
    if (!this.#cues.length || this.frames - this.#cues.at(-1).frame >= CUE_EVERY) this.#cues.push({frame: this.frames, at: this.#at - START})
    this.#at += bytes.length
    this.frames += packets.length
  }
  async silence(frames) {
    const run = Array(SILENT_RUN).fill(SILENCE)
    while (frames > 0) { const n = Math.min(frames, SILENT_RUN); await this.append(n === SILENT_RUN ? run : run.slice(0, n)); frames -= n }
  }
  // Seek index, then the header. A full disk can refuse the index: the file
  // then plays without it, with its real length.
  async finish() {
    const ms = this.frames * FRAME_MS
    let cues = 0
    if (this.#cues.length) {
      const bytes = el(0x1c53bb6b, this.#cues.map(c => el(0xbb, [num(0xb3, c.frame * FRAME_MS), el(0xb7, [num(0xf7, 1), num(0xf1, c.at)])])))
      try { await this.#write(bytes); cues = this.#at - START; this.#at += bytes.length } catch { await this.#file.truncate(this.#at).catch(() => {}) }
    }
    await this.#write(header({ms, cues, bytes: this.#at - START}), 0)
  }
}
