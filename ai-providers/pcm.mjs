// Provider PCM, byte-exact and at its own rate. Nothing here resamples: every
// chunk goes up with the true rate it was made at, and the audio engine
// (ui/ai-audio.js) does the one 48 kHz conversion.
//   frames()     joins chunk boundaries: a sample split across two network
//                chunks or base64 deltas is kept whole (dropping the odd byte
//                would shift every later sample: loud static)
//   edgeTrim()   clip padding between the sentences of one reply
//   pcmBody()    a streamed HTTP speech answer: raw s16le or WAV
import {bodyChunks, fail} from './endpoints.mjs'

// One per reply stream; reset() at a reply's start, end and cancel. `width`
// is the bytes of one whole frame (2 = mono s16).
export function frames(width = 2) {
  let held = Buffer.alloc(0)
  const bytes = chunk => {
    const all = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const whole = all.length - all.length % width
    held = Buffer.from(all.subarray(whole))
    return all.subarray(0, whole)
  }
  const pcm = chunk => new Int16Array(Uint8Array.from(bytes(chunk)).buffer)
  return {bytes, pcm, base64: text => pcm(Buffer.from(text, 'base64')), reset() { held = Buffer.alloc(0) }}
}

// A usable sample rate, or null.
export const rateOf = value => { const n = Number(value); return Number.isInteger(n) && n >= 8000 && n <= 192000 ? n : null }

// Each sentence is its own clip and engines pad clips with silence, which
// between two sentences reads as a break. Keeps 20 ms before the first sound
// and at most 150 ms after the last one; pauses inside the clip stay as they
// are (silence past 150 ms waits until sound follows it, or is dropped at the
// end). Measured on spicy-voice-3-flash (2026-12-20): 0-47 ms before, 91-149 ms
// after at this threshold (-50 dBFS); the last 50 ms peak at 8 or less.
export const QUIET = 100, LEAD_MS = 20, TAIL_MS = 150
export function edgeTrim(emit) {
  let started = false, before = new Int16Array(0), beforeRate = 0, held = [], quietS = 0
  const loud = x => x > QUIET || x < -QUIET
  const push = (pcm, rate) => {
    if (!pcm.length) return
    if (!started) {
      const at = pcm.findIndex(loud), keep = Math.round(rate * LEAD_MS / 1000)
      const pad = beforeRate === rate ? before : new Int16Array(0)
      const all = new Int16Array(pad.length + pcm.length)
      all.set(pad); all.set(pcm, pad.length)
      if (at < 0) { before = all.slice(-keep); beforeRate = rate; return }
      started = true
      pcm = all.slice(Math.max(0, pad.length + at - keep))
      before = null
    }
    let end = pcm.length
    while (end && !loud(pcm[end - 1])) end--
    if (end) { for (const h of held) emit(h.pcm, h.rate); held = []; quietS = 0 }
    const cut = Math.min(pcm.length, end + Math.max(0, Math.round((TAIL_MS / 1000 - quietS) * rate)))
    quietS += (pcm.length - end) / rate
    if (cut) emit(cut === pcm.length ? pcm : pcm.slice(0, cut), rate)
    if (cut < pcm.length) held.push({pcm: pcm.slice(cut), rate})
  }
  // quiet: seconds of silence since the last sound.
  return {push, get quiet() { return quietS }}
}

// ---------- HTTP speech bodies ----------
// WAV header: {format, channels, rate, bits, dataAt, dataSize} once the
// 'data' chunk header is in `buf`; null while incomplete; throws on non-WAV.
export function wavHeader(buf) {
  if (buf.length < 12) return null
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not wav')
  let at = 12, fmt = null
  while (at + 8 <= buf.length) {
    const id = buf.toString('latin1', at, at + 4), size = buf.readUInt32LE(at + 4)
    if (id === 'data') {
      if (!fmt) throw new Error('no fmt')
      return {...fmt, dataAt: at + 8, dataSize: size}
    }
    if (at + 8 + size > buf.length) return null
    if (id === 'fmt ') {
      if (size < 16) throw new Error('fmt')
      let format = buf.readUInt16LE(at + 8)
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(at + 8 + 24)
      fmt = {format, channels: buf.readUInt16LE(at + 10), rate: buf.readUInt32LE(at + 12), bits: buf.readUInt16LE(at + 22)}
    }
    at += 8 + size + (size & 1)
    if (at > 1024 * 1024) throw new Error('header')
  }
  return null
}
const playable = h => h.channels >= 1 && h.channels <= 8 && rateOf(h.rate) && ((h.format === 1 && h.bits === 16) || (h.format === 3 && h.bits === 32))
// Whole interleaved WAV frames (16-bit PCM or 32-bit float) -> mono s16.
function toMono(bytes, {format, channels, bits}) {
  const width = bits / 8, frame = width * channels, out = new Int16Array(bytes.length / frame)
  for (let i = 0; i < out.length; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      const o = i * frame + c * width
      sum += format === 3 ? Math.max(-1, Math.min(1, bytes.readFloatLE(o))) * 32767 : bytes.readInt16LE(o)
    }
    out[i] = Math.round(sum / channels)
  }
  return out
}
export const looksJson = b => b[0] === 0x7b && [0x22, 0x20, 0x0a, 0x0d, 0x7d].includes(b[1])
// Compressed audio or JSON where PCM was asked for. Strict on purpose: PCM
// may well start with a sample of -1 (ff ff) or 123 (7b 00), which looser
// checks took for MP3 and JSON and so refused whole sentences.
const notPcm = b => looksJson(b) || ['ID3\x03', 'ID3\x04', 'OggS', 'fLaC'].includes(b.toString('latin1', 0, 4)) ||
  (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) ||
  (b[0] === 0xff && (b[1] & 0xe6) === 0xe2 && (b[1] & 0x18) !== 0x08 && b[2] >> 4 !== 0 && b[2] >> 4 !== 15 && (b[2] & 0x0c) !== 0x0c)

// Hands a speech answer up as mono s16 chunks while it downloads. The rate is
// the WAV header's, else the one the answer names, else `rate`.
export async function pcmBody(t, response, {signal, rate = 24000, onPcm, wavOnly = false, max = Infinity}) {
  const type = String(response.headers.get('content-type') ?? '')
  rate = rateOf(/rate=(\d{4,6})/i.exec(type)?.[1]) ?? rateOf(response.headers.get('x-spicyapi-sample-rate')) ?? rate
  let head = Buffer.alloc(0), format = null, stream = null, left = Infinity, size = 0, sent = 0
  const out = chunk => {
    chunk = chunk.subarray(0, Math.min(chunk.length, left))
    left -= chunk.length
    const pcm = format ? toMono(stream.bytes(chunk), format) : stream.pcm(chunk)
    if (pcm.length) { sent += pcm.length; onPcm(pcm, rate) }
  }
  // True once the start of the body says what it is.
  const open = last => {
    if (head.length < 12 && !last) return false
    if (head.toString('latin1', 0, 4) === 'RIFF') {
      let h
      try { h = wavHeader(head) } catch { fail(t.provider, 'bad') }
      if (!h) { if (last || head.length > 65536) fail(t.provider, 'bad'); return false }
      if (!playable(h)) fail(t.provider, 'bad')
      format = h; rate = h.rate; stream = frames(h.channels * h.bits / 8)
      // Chunks after 'data' (tags) aren't sound. Streams write 0 or a huge size.
      if (h.dataSize && h.dataSize < 0x7ffff000) left = h.dataSize
      head = head.subarray(h.dataAt)
    } else {
      if (wavOnly || notPcm(head)) fail(t.provider, 'bad')
      stream = frames()
    }
    return true
  }
  try {
    for await (const chunk of bodyChunks(t, response, signal)) {
      if ((size += chunk.length) > max) fail(t.provider, 'bad')
      if (stream) { out(chunk); continue }
      head = Buffer.concat([head, chunk])
      if (open(false)) out(head)
    }
    if (!stream && head.length && open(true)) out(head)
    if (!sent) fail(t.provider, 'bad')
  } finally { response.release() }
}
