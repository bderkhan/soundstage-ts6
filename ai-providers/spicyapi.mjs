// SpicyAPI (api.spicyapi.com, OpenAI-compatible, checked against its live
// OpenAPI 3.1 spec 2026-12-19): key test + classified catalog (GET
// /v1/models `kind`), voices (GET /v1/voices + live-call voices), streaming
// chat (POST /v1/chat/completions, usage in the final chunk), batch
// transcription (POST /v1/audio/transcriptions, multipart WAV), speech
// (POST /v1/audio/speech) and live calls (POST /v1/realtime/sessions ->
// one-time ticket -> wss://api.spicyapi.com/v1/realtime?session=<ticket>).
//
// Speech: Spicy Voice 2/3 models stream with `stream: true` +
// `response_format: 'pcm'` (24 kHz s16le mono, no header). Without stream
// (Spicy Voice 1*) the answer is JSON with a CDN `url` to a WAV clip: the
// URL must be https://cdn.spicyapi.com/..., is fetched without the key and
// decoded to 24 kHz mono PCM. A JSON body, a WAV header or MP3 bytes are
// never played as PCM.
//
// Live calls: 16 kHz PCM16 mono in (input_audio_buffer.append), 24 kHz out
// (response.audio.delta). The persona and voice are fixed by the session.
// spicy-live-1 takes `turn_detection: null` (push-to-talk: TeamSpeak's own
// talk edges commit and ask for each reply, like every other engine here);
// spicy-live-2 takes turns by itself (commit/clear/response.* are ignored),
// so each turn ends with a short silence tail and barge-in stops playback
// locally. Billed charges arrive as `spicy.usage` events (exact USD).
import {bodyChunks, clipURL, fail, json, readAll, request} from './endpoints.mjs'
import {auth, chat, listed, transcribe as openaiTranscribe} from './openai.mjs'

export const TEXT = 'spicy-companion-1'
export const LIVE = 'spicy-live-2'
export const TTS = 'spicy-voice-3-flash'
export const STT = 'spicy-transcribe-1'
export const VOICE = 'Bella Bright'
export const RATE_IN = 16000, RATE_OUT = 24000
// Spicy Voice 3 / spicy-live-2 presets (spec, 2026-12-19); the live list wins.
export const VOICE3 = Object.freeze(['Bella Bright', 'Roger', 'Sarah', 'Laura', 'Charlie', 'George', 'Callum', 'River', 'Harry', 'Liam', 'Alice', 'Matilda', 'Will', 'Jessica', 'Eric Smooth', 'Chris', 'Brian', 'Daniel', 'Lily', 'Adam', 'Bill'])
export const LIVE1 = Object.freeze(['Tina', 'Cindy', 'Liora Mira', 'Serena', 'Maia', 'Mia', 'Katerina', 'Jennifer', 'Sonrisa', 'Hana', 'Griet', 'Sigga', 'Bea', 'Chloe', 'Kiki', 'Sohee', 'Zane', 'Ryan', 'Raymond', 'Theo Calm', 'Aiden', 'Andre', 'Dolce', 'Bodega', 'Jakub', 'Alek', 'Emilien', 'Evan'])
const MAX_CLIP = 16 * 1024 * 1024
const MAX_INSTRUCTIONS = 8000
const TICKET = /^[A-Za-z0-9_.~-]{8,512}$/
const VOICE_NAME = /^[\w.-]+(?: [\w.-]+)*$/

export const models = async ({t, key, signal}) => (await listed({t, key, signal})).map(m => m.id)

// Agent-usable models only (no image, video, motion, embeddings, moderation).
const NOT_AGENT = /image|video|motion|cinema|animate|embed|moderation|upscale|edit|character|draft/i
export function classify(id, kind) {
  if (NOT_AGENT.test(id)) return null
  if (kind === 'realtime' || /^spicy-live-/i.test(id)) return {kind: 'realtime', protocol: 'openai-realtime'}
  if (kind === 'speech' || /^spicy-voice-/i.test(id)) return {kind: 'tts', ...(/^spicy-voice-[23]/i.test(id) ? {stream: true} : {})}
  if (kind === 'transcription' || /^spicy-transcribe-/i.test(id)) return {kind: 'stt'}
  if (kind === 'chat' || /^spicy-(chat|companion)-/i.test(id)) return {kind: 'text'}
  return null
}
export async function catalog({t, key, signal}) {
  const out = []
  for (const m of await listed({t, key, signal})) {
    const c = classify(m.id, typeof m.raw?.kind === 'string' ? m.raw.kind : '')
    if (c) out.push({id: m.id, ...c})
  }
  return out
}

const cleanVoice = v => typeof v === 'string' ? v.trim().slice(0, 64) : ''
// Preset and own voices (GET /v1/voices) plus the live-call voices from the
// model list. Fallback: the Spicy Voice 3 presets, Bella Bright first.
export async function voices({t, key, signal}) {
  const seen = new Map()
  const add = (id, name, models) => {
    id = cleanVoice(id)
    if (!id || !VOICE_NAME.test(id) || seen.has(id.toLowerCase()) || seen.size >= 300) return
    seen.set(id.toLowerCase(), {id, name: cleanVoice(name) || id, ...(models?.length ? {models: models.filter(x => typeof x === 'string').slice(0, 16)} : {})})
  }
  const [listedVoices, live] = await Promise.allSettled([
    json(t, `${t.http}/v1/voices`, {headers: auth(key), signal}),
    listed({t, key, signal}),
  ])
  if (listedVoices.status === 'rejected' && live.status === 'rejected') {
    const e = listedVoices.reason
    if (e?.kind === 'auth' || e?.kind === 'rate' || signal?.aborted) throw e
  }
  if (listedVoices.status === 'fulfilled' && Array.isArray(listedVoices.value?.data)) {
    // Spicy Voice 3 voices first (Bella Bright leads), then the rest.
    const list = listedVoices.value.data.filter(v => v && typeof v.id === 'string')
    const rank = v => VOICE3.includes(v.id) ? VOICE3.indexOf(v.id) : 100
    for (const v of [...list].sort((a, b) => rank(a) - rank(b))) add(v.id, v.name, Array.isArray(v.models) ? v.models : null)
  }
  if (live.status === 'fulfilled') {
    for (const m of live.value) {
      const r = m.raw?.realtime
      if (r && Array.isArray(r.voices)) for (const v of r.voices) add(v, v, [m.id])
    }
  }
  if (!seen.size) for (const v of VOICE3) add(v, v, ['spicy-voice-3', 'spicy-voice-3-flash', 'spicy-live-2'])
  return [...seen.values()]
}

// Text: Chat Completions SSE; SpicyAPI puts usage in the final chunk by itself.
export const text = opts => chat({...opts, usageOption: false})

export const transcribe = opts => openaiTranscribe({...opts, model: opts.model || STT})

// ---------- speech ----------
// Linear resampler that keeps its phase across chunks (mono s16). `t` is the
// next output position in the current chunk's index space; -1 <= t < 0 sits
// between the previous chunk's last sample and this chunk's first.
export function resampler(from, to) {
  if (from === to) return pcm => pcm
  const step = from / to
  let t = 0, prev = 0
  return pcm => {
    if (!pcm.length) return new Int16Array(0)
    const out = new Int16Array(Math.max(0, Math.ceil((pcm.length - t) / step)) + 1)
    let k = 0
    while (t < pcm.length - 1) {
      const i = Math.floor(t), f = t - i
      const a = i < 0 ? prev : pcm[i], b = pcm[i + 1]
      out[k++] = Math.round(a + (b - a) * f)
      t += step
    }
    t -= pcm.length
    prev = pcm[pcm.length - 1]
    return out.subarray(0, k)
  }
}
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
// Interleaved WAV sample bytes -> mono s16 (16-bit PCM or 32-bit float).
function toMono(bytes, {format, channels, bits}) {
  const width = bits / 8, frame = width * channels, n = Math.floor(bytes.length / frame)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      const o = i * frame + c * width
      sum += format === 3 ? Math.max(-1, Math.min(1, bytes.readFloatLE(o))) * 32767 : bytes.readInt16LE(o)
    }
    out[i] = Math.round(sum / channels)
  }
  return {pcm: out, used: n * frame}
}
const playable = h => h && h.channels >= 1 && h.channels <= 8 && h.rate >= 8000 && h.rate <= 192000 && ((h.format === 1 && h.bits === 16) || (h.format === 3 && h.bits === 32))
const toInt16 = buf => new Int16Array(Uint8Array.from(buf).buffer)

// A WAV clip from the SpicyAPI CDN (JSON `url` answer), as 24 kHz mono.
export async function clip(t, raw, {signal, onPcm}) {
  const c = clipURL(t.provider, raw)
  const response = await request(c, c.url, {signal, timeoutMs: 30000})
  let bytes
  try { bytes = await readAll(c, response, MAX_CLIP, signal) } finally { response.release() }
  let head
  try { head = wavHeader(bytes) } catch { fail(t.provider, 'bad') }
  if (!playable(head)) fail(t.provider, 'bad')
  const end = head.dataSize && head.dataSize !== 0xffffffff ? Math.min(bytes.length, head.dataAt + head.dataSize) : bytes.length
  const {pcm} = toMono(bytes.subarray(head.dataAt, end), head)
  const out = resampler(head.rate, RATE_OUT)(pcm)
  // In 100 ms pieces, like a stream (the bridge paces playback).
  for (let i = 0; i < out.length && !signal?.aborted; i += RATE_OUT / 10) onPcm(out.subarray(i, i + RATE_OUT / 10), RATE_OUT)
}

export const streams = model => !/^spicy-voice-1/i.test(model ?? '')
// POST /v1/audio/speech. Streaming models: raw 24 kHz PCM as it is made.
// Inline tags ([excited], [giggles], [whispers]) are sent untouched.
export async function speech({t, key, model, voice, input, signal, onPcm}) {
  model ||= TTS
  const stream = streams(model)
  const body = {model, input: String(input).slice(0, /^spicy-voice-1/i.test(model) ? 600 : 5000), voice: voice || VOICE, ...(stream ? {stream: true, response_format: 'pcm'} : {response_format: 'wav'})}
  const response = await request(t, `${t.http}/v1/audio/speech`, {method: 'POST', headers: {...auth(key), 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal, timeoutMs: 30000})
  const type = String(response.headers.get('content-type') ?? '').toLowerCase()
  if (type.includes('json') || !stream) {
    // A clip URL (Spicy Voice 1, or a server that did not stream).
    let answer
    try { answer = JSON.parse(new TextDecoder().decode(await readAll(t, response, 1024 * 1024, signal))) } catch (error) { if (error?.name === 'ProviderError' || signal?.aborted) throw error; fail(t.provider, 'bad') } finally { response.release() }
    if (typeof answer?.url !== 'string') fail(t.provider, 'bad')
    return clip(t, answer.url, {signal, onPcm})
  }
  if (type.includes('mpeg') || type.includes('mp3') || type.includes('ogg')) { response.release(); await response.body?.cancel().catch(() => {}); fail(t.provider, 'bad') }
  const header = Number(response.headers.get('x-spicyapi-sample-rate'))
  let rate = Number.isFinite(header) && header >= 8000 && header <= 192000 ? header : RATE_OUT
  const rateParam = /rate=(\d{4,6})/.exec(type)
  if (rateParam) rate = Number(rateParam[1])
  // WAV on the stream: strip the header (sniffed, not trusted from the type).
  let pending = Buffer.alloc(0), head = null, sniffed = false, convert = resampler(rate, RATE_OUT), fmt = {format: 1, channels: 1, bits: 16}
  try {
    for await (const chunk of bodyChunks(t, response, signal)) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk)
      if (!sniffed) {
        if (pending.length < 12) continue
        sniffed = true
        const tag = pending.toString('latin1', 0, 4)
        if (tag === 'RIFF') head = 'wav'
        else if (pending[0] === 0x7b || pending[0] === 0x5b) fail(t.provider, 'bad')                 // JSON
        else if (tag.startsWith('ID3') || (pending[0] === 0xff && (pending[1] & 0xe0) === 0xe0)) fail(t.provider, 'bad') // MP3
      }
      if (head === 'wav') {
        let h
        try { h = wavHeader(pending) } catch { fail(t.provider, 'bad') }
        if (!h) { if (pending.length > 65536) fail(t.provider, 'bad'); continue }
        if (!playable(h)) fail(t.provider, 'bad')
        fmt = h; convert = resampler(h.rate, RATE_OUT); pending = pending.subarray(h.dataAt); head = 'data'
      }
      const {pcm, used} = fmt.format === 1 && fmt.channels === 1 ? {pcm: toInt16(pending.subarray(0, pending.length & ~1)), used: pending.length & ~1} : toMono(pending, fmt)
      pending = pending.subarray(used)
      if (pcm.length) { const out = convert(pcm); if (out.length) onPcm(out, RATE_OUT) }
    }
  } finally { response.release() }
}

// ---------- live calls ----------
const isLive2 = model => /^spicy-live-2/i.test(model ?? '')
// Opens a session (the key stays here) and describes the socket for
// realtime.mjs. The ticket is the socket's only credential.
export async function realtime({t, key, model, voice, instructions, signal}) {
  model ||= LIVE
  const live2 = isLive2(model)
  let v = cleanVoice(voice)
  // A Spicy Voice 3 name on spicy-live-1 (or the reverse) is a 400: leave it
  // to the model's own default instead.
  if (v && (live2 ? LIVE1.includes(v) : VOICE3.includes(v))) v = ''
  const body = {model, ...(v ? {voice: v} : {}), ...(instructions ? {instructions: String(instructions).slice(0, MAX_INSTRUCTIONS)} : {}),
    ...(live2 ? {} : {turn_detection: null})}
  const session = await json(t, `${t.http}/v1/realtime/sessions`, {method: 'POST', headers: {...auth(key), 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal})
  const ticket = session?.client_secret?.value
  if (typeof ticket !== 'string' || !TICKET.test(ticket)) fail(t.provider, 'bad')
  return {
    // Built from our own fixed origin, never from the answer's `url`.
    url: `${t.ws}/v1/realtime?session=${encodeURIComponent(ticket)}`,
    headers: {}, model,
    rateIn: RATE_IN, rateOut: RATE_OUT,
    session: null, update: null, maxOutput: false, truncate: false,
    // spicy-live-1: manual turns + its own input transcripts (provider gate).
    // spicy-live-2: turns by itself; the runtime gates by name on this PC.
    transcribe: !live2, autoTurns: live2,
    quiet: /^(unsupported_(event|item|field)|invalid_event|invalid_json)$/,
    probe: null,
  }
}
