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
// decoded to mono PCM at its own rate. A JSON body, a WAV header or MP3 bytes
// are never played as PCM (pcm.mjs).
//
// Live calls: 16 kHz PCM16 mono in (input_audio_buffer.append), 24 kHz out
// (response.audio.delta). The persona and voice are fixed by the session.
// Voices belong to models (GET /v1/models names each model's own): a voice of
// another model is a 400 everywhere, so it is never sent or swapped in silence.
// spicy-live-1 is push-to-talk (TeamSpeak's own talk edges commit and ask for
// each reply, like every other engine here). It ignores `turn_detection: null`
// when the session is created and takes it only over the socket (live check
// 2026-12-20); with its own detection left on, every commit after the first
// turn finds an empty buffer and the previous question is answered again;
// spicy-live-2 takes turns by itself (commit/clear/response.* are ignored),
// so each turn ends with a short silence tail and barge-in stops playback
// locally. Billed charges arrive as `spicy.usage` events (exact USD).
import {clipURL, fail, json, readAll, request} from './endpoints.mjs'
import {pcmBody} from './pcm.mjs'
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
    // Live calls billed per connected minute (spicy-live-2: pricing.usd_per_minute).
    const perMinute = Number(m.raw?.pricing?.usd_per_minute)
    // The voices it speaks ([] with ownVoices: only the ones made with this key).
    const spoken = m.raw?.realtime?.voices ?? m.raw?.speech?.voices
    if (c && Array.isArray(spoken)) {
      c.voices = spoken.map(cleanVoice).filter(v => VOICE_NAME.test(v)).slice(0, 300)
      if (m.raw?.speech?.custom_voices === true) c.ownVoices = true
      else c.voice = defaultVoice(m.id, c.voices)
    }
    if (c) out.push({id: m.id, ...c, ...(c.kind === 'realtime' && Number.isFinite(perMinute) && perMinute > 0 && perMinute < 10 ? {usdPerMinute: perMinute} : {})})
  }
  return out
}

const cleanVoice = v => typeof v === 'string' ? v.trim().slice(0, 64) : ''
// The voice a model starts with: the first of these it speaks.
const FIRST = ['Bella Bright', 'Tina', 'Eva', 'Cherry']
export function defaultVoice(model, offered) {
  if (offered) return FIRST.find(v => offered.includes(v)) ?? offered[0] ?? ''
  return /^spicy-live-1/i.test(model) ? 'Tina' : /^spicy-voice-2-flash/i.test(model) ? 'Eva' : /^spicy-voice-1/i.test(model) ? 'Cherry' : VOICE
}
// Before alpha.14 a live call left out a voice of the other live model, so
// SpicyAPI's own default spoke while the saved name said otherwise. The voice
// that was really heard (ai-agents-store.mjs renames it once).
export const heardVoice = (model, voice) => isLive2(model || LIVE) ? (LIVE1.includes(voice) ? 'Sarah' : voice) : VOICE3.includes(voice) ? 'Tina' : voice
// Every voice this key can use, each with the models that speak it: presets
// and own voices (GET /v1/voices) plus the live-call voices of the model list.
// Fails when either list does: half a list would look like a refreshed one.
export async function voices({t, key, signal}) {
  const seen = new Map()
  const add = (id, name, models, own) => {
    id = cleanVoice(id)
    const known = seen.get(id.toLowerCase())
    // One voice listed twice works with the models of both lists.
    if (known) { if (known.models && models?.length) known.models = [...new Set([...known.models, ...models.filter(x => typeof x === 'string')])].slice(0, 16); return }
    if (!id || !VOICE_NAME.test(id) || seen.size >= 300) return
    seen.set(id.toLowerCase(), {id, name: cleanVoice(name) || id, ...(models?.length ? {models: models.filter(x => typeof x === 'string').slice(0, 16)} : {}), ...(own ? {own: true} : {})})
  }
  const [body, live] = await Promise.all([
    json(t, `${t.http}/v1/voices`, {headers: auth(key), signal}),
    listed({t, key, signal}),
  ])
  // Spicy Voice 3 voices first (Bella Bright leads), then the rest.
  const list = Array.isArray(body?.data) ? body.data.filter(v => v && typeof v.id === 'string') : fail(t.provider, 'bad')
  const rank = v => VOICE3.includes(v.id) ? VOICE3.indexOf(v.id) : 100
  for (const v of [...list].sort((a, b) => rank(a) - rank(b))) add(v.id, v.name, Array.isArray(v.models) ? v.models : null, v.kind === 'cloned' || v.kind === 'designed')
  for (const m of live) {
    const r = m.raw?.realtime
    if (r && Array.isArray(r.voices)) for (const v of r.voices) add(v, v, [m.id])
  }
  return [...seen.values()]
}

// Text: Chat Completions SSE; SpicyAPI puts usage in the final chunk by itself.
export const text = opts => chat({...opts, usageOption: false})

export const transcribe = opts => openaiTranscribe({...opts, model: opts.model || STT})

// ---------- speech ----------
// A WAV clip from the SpicyAPI CDN (JSON `url` answer), played as it downloads.
export async function clip(t, raw, {signal, onPcm}) {
  const c = clipURL(t.provider, raw)
  await pcmBody(c, await request(c, c.url, {signal, timeoutMs: 30000}), {signal, onPcm, wavOnly: true, max: MAX_CLIP})
}

export const streams = model => !/^spicy-voice-1/i.test(model ?? '')
// POST /v1/audio/speech. Streaming models: raw PCM as it is made, at the
// rate the answer names (24 kHz).
// Inline tags ([excited], [giggles], [whispers]) are sent untouched.
export async function speech({t, key, model, voice, input, signal, onPcm}) {
  model ||= TTS
  const stream = streams(model)
  const body = {model, input: String(input).slice(0, /^spicy-voice-1/i.test(model) ? 600 : 5000), voice: voice || defaultVoice(model), ...(stream ? {stream: true, response_format: 'pcm'} : {response_format: 'wav'})}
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
  await pcmBody(t, response, {signal, rate: RATE_OUT, onPcm})
}

// ---------- wrong declines ----------
// POST /v1/moderations/appeals {moderation_id}: the user's own report that a
// content-screening refusal was wrong (free; one report per decline). Only
// ever sent on the user's click.
export async function appeal({t, key, moderationId, signal}) {
  if (typeof moderationId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(moderationId)) fail(t.provider, 'request')
  const response = await request(t, `${t.http}/v1/moderations/appeals`, {method: 'POST', headers: {...auth(key), 'Content-Type': 'application/json'}, body: JSON.stringify({moderation_id: moderationId}), signal})
  await response.body?.cancel().catch(() => {})
  response.release()
  return {reported: true}
}

// ---------- live calls ----------
const isLive2 = model => /^spicy-live-2/i.test(model ?? '')
// Opens a session (the key stays here) and describes the socket for
// realtime.mjs. The ticket is the socket's only credential.
export async function realtime({t, key, model, voice, instructions, signal}) {
  model ||= LIVE
  const live2 = isLive2(model)
  const body = {model, voice: cleanVoice(voice) || defaultVoice(model), ...(instructions ? {instructions: String(instructions).slice(0, MAX_INSTRUCTIONS)} : {}),
    ...(live2 ? {} : {turn_detection: null})}
  const session = await json(t, `${t.http}/v1/realtime/sessions`, {method: 'POST', headers: {...auth(key), 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal})
  const ticket = session?.client_secret?.value
  if (typeof ticket !== 'string' || !TICKET.test(ticket)) fail(t.provider, 'bad')
  // The call's own time limit (780 s live): the runtime opens the next
  // session at a quiet moment before it.
  const maxSeconds = Number.isInteger(session?.max_seconds) && session.max_seconds >= 60 ? session.max_seconds : null
  return {
    // Built from our own fixed origin, never from the answer's `url`.
    url: `${t.ws}/v1/realtime?session=${encodeURIComponent(ticket)}`,
    headers: {}, model, maxSeconds,
    rateIn: RATE_IN, rateOut: RATE_OUT,
    session: null, ...(live2 ? {} : {manual: {type: 'session.update', session: {turn_detection: null}}}), update: null, maxOutput: false, truncate: false,
    // spicy-live-1: manual turns + its own input transcripts (provider gate).
    // spicy-live-2: turns by itself; the runtime gates by name on this PC.
    transcribe: !live2, autoTurns: live2,
    quiet: /^(unsupported_(event|item|field)|invalid_event|invalid_json)$/,
    probe: null,
  }
}
