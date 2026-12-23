// Provider registry (Option B: protocol families, live discovery, custom
// endpoints): what each provider offers, editable default model IDs (stable
// aliases where the vendor has one; never a gpt-4o* default: those retire in
// early 2027), the price table for budget estimates, the per-key model
// catalog, and one entry point per capability. Keys arrive here only inside
// ai-agents-store.withKey() callbacks and never leave main.
//
// Voice protocol families:
//   openai-realtime  realtime.mjs   OpenAI, xAI Grok Voice, ElevenLabs Realtime,
//                                   Azure OpenAI, OpenRouter Realtime, custom wss://
//   gemini-live      gemini-live.mjs Google AI Studio (gemini-4-live+), custom wss://
//   pipeline         pipeline.mjs   STT -> any text model -> TTS
//   (gpt-live: listed in catalogs as unsupported until its adapter lands)
import {NAMES, ProviderError, configureEndpoints, customBase, customRealtime, redact, target} from './endpoints.mjs'
import * as openai from './openai.mjs'
import * as xai from './xai.mjs'
import * as anthropic from './anthropic.mjs'
import * as compat from './compat.mjs'
import * as elevenlabs from './elevenlabs.mjs'
import * as google from './google.mjs'
import * as cartesia from './cartesia.mjs'
import * as spicyapi from './spicyapi.mjs'
import {createRealtime} from './realtime.mjs'
import {createGeminiLive} from './gemini-live.mjs'
import {createPipeline} from './pipeline.mjs'

export {NAMES, ProviderError, configureEndpoints, customBase, customRealtime, redact, target}
export const PROVIDERS = Object.freeze(['openai', 'xai', 'elevenlabs', 'anthropic', 'google', 'cartesia', 'spicyapi', 'compat'])
// Voice engines an agent can pick (voice.provider). 'custom-realtime' uses a
// compat credential that has a realtimeURL.
export const VOICE_PROVIDERS = Object.freeze(['openai', 'xai', 'elevenlabs', 'google', 'spicyapi', 'custom-realtime', 'pipeline'])
export const CAPS = Object.freeze({
  openai: {text: true, realtime: true, stt: true, tts: true},
  xai: {text: true, realtime: true, voices: true},
  elevenlabs: {realtime: true, stt: true, tts: true, voices: true},
  anthropic: {text: true},
  google: {text: true, live: true, voices: true},
  cartesia: {stt: true, tts: true, voices: true},
  spicyapi: {text: true, realtime: true, stt: true, tts: true, voices: true},
  compat: {text: true, stt: true, tts: true, realtime: 'realtimeURL'},
})
// Which credential providers can serve each role.
export const ROLES = Object.freeze({
  text: ['openai', 'xai', 'anthropic', 'google', 'spicyapi', 'compat'],
  stt: ['openai', 'elevenlabs', 'cartesia', 'spicyapi', 'compat'],
  tts: ['openai', 'elevenlabs', 'cartesia', 'spicyapi', 'compat'],
})
export const DEFAULTS = Object.freeze({
  openai: {text: 'gpt-6-luna', realtime: 'gpt-realtime-2.1-mini', voice: 'marin', stt: 'gpt-transcribe', tts: 'gpt-realtime-2.1-mini', ttsVoice: 'marin'},
  xai: {text: 'grok-4.7', realtime: xai.LATEST_VOICE, voice: 'eve'},
  anthropic: {text: 'claude-haiku-5-5'},
  google: {realtime: google.LIVE_DEFAULT, live: google.LIVE_DEFAULT, voice: ''},
  elevenlabs: {realtime: 'eleven_realtime_v1_mini', voice: '', stt: elevenlabs.STT_LIVE, sttBatch: elevenlabs.STT_BATCH, tts: elevenlabs.TTS},
  cartesia: {tts: cartesia.TTS, stt: cartesia.STT},
  spicyapi: {text: spicyapi.TEXT, realtime: spicyapi.LIVE, voice: spicyapi.VOICE, stt: spicyapi.STT, tts: spicyapi.TTS, ttsVoice: spicyapi.VOICE},
  compat: {stt: compat.GROQ_STT},
  'custom-realtime': {},
})
// The voice a model starts with. SpicyAPI's differ per model (`offered`: the
// voices the live list gives it); elsewhere it is the provider's.
export const defaultVoice = (provider, model, offered) => provider === 'spicyapi' ? spicyapi.defaultVoice(model || spicyapi.LIVE, offered) : DEFAULTS[provider]?.voice ?? ''
export const heardVoice = spicyapi.heardVoice
// When several keys could drive voice, OpenAI is the default (owner, 2026-12-14).
export const VOICE_PREFERENCE = Object.freeze(['openai', 'google', 'xai', 'elevenlabs', 'spicyapi', 'compat'])
// USD estimates (Dec 2026 list prices). Text: per 1M tokens in/out.
const TEXT = {'gpt-6-luna': [0.1, 0.5], 'gpt-6.2-sol': [2, 10], 'gpt-6.2-astra': [8, 40], 'gpt-6.3-astra': [8, 40], 'gpt-6.1-terra': [1, 5],
  'grok-4.7': [2, 6], 'grok-4.3': [1.25, 2.5], 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20],
  'spicy-companion-1': [1, 2.8], 'spicy-companion-1-flash': [0.1, 0.8], 'spicy-chat-1': [0.8, 2.4]}
const FALLBACK_TEXT = [2, 10]
export const PRICES = Object.freeze({
  realtimeAudio: {mini: [10, 20], full: [32, 64]},      // OpenAI per 1M audio tokens in/out
  realtimeText: {mini: [0.6, 2.4], full: [4, 24]},
  geminiLiveAudio: [3, 12], geminiLiveText: [0.75, 4.5], // Google per 1M tokens in/out
  elevenRealtimeTokens: {mini: [0.2, 6], max: [1.8, 9]},
  xaiVoicePerMin: 0.08, elevenRealtimePerMin: 0.08, elevenAgentPerMin: 0.08,
  // spicy-live-2 connected time (live GET /v1/models usd_per_minute wins when loaded).
  spicyLivePerMin: 0.08,
  sttPerMin: {elevenlabs: 0.22 / 60, openai: 0.0045, cartesia: 0.39 / 60, spicyapi: 0.0042, compat: 0},
  // OpenAI = Realtime-mini speak: ~20 audio tokens/s out at $20/1M, ~15 characters/s.
  // SpicyAPI: Spicy Voice 3 Flash, $0.40 per 10K characters (spicy-voice-3 is $0.80).
  ttsPerChar: {elevenlabs: 0.04 / 1000, openai: 27 / 1e6, cartesia: 38 / 1e6, spicyapi: 0.4 / 1e4, compat: 0},
})
// Billing model per voice engine: 'tokens' (an idle socket is ~$0) or
// 'minutes' (billed per connected minute: close as soon as possible).
// SpicyAPI reports each exact charge (spicy.usage), so it counts as 'tokens'
// here; spicy-live-2 still bills connected minutes (see idleBilled).
export const BILLING = Object.freeze({openai: 'tokens', google: 'tokens', 'custom-realtime': 'tokens', pipeline: 'tokens', spicyapi: 'tokens', xai: 'minutes', elevenlabs: 'minutes'})
// Does an open, quiet voice socket cost money? (hybrid sleep closes it sooner)
export const idleBilled = (kind, model) => BILLING[kind] === 'minutes' || (kind === 'spicyapi' && /^spicy-live-2/i.test(model || spicyapi.LIVE))
export function textUsd(provider, model, usage) {
  if (provider === 'compat' || !usage) return 0
  const [i, o] = TEXT[model] ?? FALLBACK_TEXT
  return ((usage.input ?? 0) * i + (usage.output ?? 0) * o) / 1e6
}
export function voiceUsd(provider, model, u) {
  if (!u) return 0
  // SpicyAPI: the exact amount it debited (spicy.usage events).
  if (provider === 'spicyapi') return Number.isFinite(u.usd) && u.usd >= 0 ? u.usd : 0
  const t = u.tokens
  if (provider === 'openai' || provider === 'custom-realtime') {
    const tier = /mini/.test(model) ? 'mini' : 'full'
    if (t) {
      const [ai, ao] = PRICES.realtimeAudio[tier], [ti, to] = PRICES.realtimeText[tier]
      return (t.audioIn * ai + t.audioOut * ao + t.textIn * ti + t.textOut * to) / 1e6
    }
    // No usage block: ~10 audio tokens per second in, ~20 out (estimate).
    const [ai, ao] = PRICES.realtimeAudio[tier]
    return ((u.audioIn ?? 0) * 10 * ai + (u.audioOut ?? 0) * 20 * ao) / 1e6
  }
  if (provider === 'google') {
    if (!t) return 0
    const [ai, ao] = PRICES.geminiLiveAudio, [ti, to] = PRICES.geminiLiveText
    return (t.audioIn * ai + t.audioOut * ao + t.textIn * ti + t.textOut * to) / 1e6
  }
  // Per-minute engines: the runtime bills connected minutes ({minutes}); token
  // usage blocks add nothing for xAI.
  if (provider === 'xai') return (u.minutes ?? 0) * PRICES.xaiVoicePerMin
  if (provider === 'elevenlabs') {
    const [ti, to] = PRICES.elevenRealtimeTokens[/max/.test(model) ? 'max' : 'mini']
    return (u.minutes ?? 0) * PRICES.elevenRealtimePerMin + (t ? ((t.audioIn + t.textIn) * ti + (t.audioOut + t.textOut) * to) / 1e6 : 0)
  }
  return 0
}

const lib = {openai, xai, anthropic, compat, elevenlabs, google, cartesia, spicyapi}
// cred: {provider, baseURL?, region?, realtimeURL?}; key: the secret (may be '' for compat).
export function where(cred) { return target(cred.provider, {baseURL: cred.baseURL, region: cred.region, realtimeURL: cred.realtimeURL}) }

// Key test: the provider's own models list (Cartesia: its voices).
export async function test(cred, key, signal) {
  const t = where(cred)
  const list = await lib[cred.provider].models({t, key, signal, version: cred.version})
  return {models: list.length}
}
export const models = (cred, key, signal) => lib[cred.provider].models({t: where(cred), key, signal, version: cred.version})

// Classified live catalog for one key: {models:[{id, kind, protocol?,
// shutdown?, alias?, supported?}], defaults, notices, custom:true}.
// kind: 'realtime' | 'live' | 'text' | 'stt' | 'tts'. Cached per credential
// in memory (the runtime keeps it; "Refresh list" asks again).
export async function catalog(cred, key, signal) {
  const t = where(cred), p = cred.provider
  let list
  if (p === 'anthropic') list = (await anthropic.models({t, key, signal, version: cred.version})).map(id => ({id, kind: 'text'}))
  else if (p === 'compat') list = await compat.catalog({t, key, signal, cred})
  else list = await lib[p].catalog({t, key, signal})
  const seen = new Set(), models = []
  for (const m of list) {
    if (!m?.id || seen.has(m.id) || !/^[\w.:/@+-]{1,128}$/.test(m.id)) continue
    seen.add(m.id)
    models.push(m)
    if (models.length >= 500) break
  }
  const notices = models.filter(m => m.shutdown).map(m => ({id: m.id, shutdown: m.shutdown, message: `${m.id} retires on ${m.shutdown}.`}))
  return {provider: p, models, defaults: DEFAULTS[p] ?? {}, notices, custom: true}
}
// Retirement date for a model id we know about (agent cards, right-click header).
export const retires = (provider, id) => provider === 'openai' ? openai.RETIRING[id] ?? null : null

export function voices(cred, key, signal) {
  const t = where(cred)
  if (cred.provider === 'elevenlabs') return elevenlabs.voices({t, key, signal})
  if (cred.provider === 'xai') return xai.voices({t, key, signal})
  if (cred.provider === 'google') return google.voices({t, key, signal})
  if (cred.provider === 'cartesia') return cartesia.voices({t, key, signal})
  if (cred.provider === 'spicyapi') return spicyapi.voices({t, key, signal})
  if (cred.provider === 'openai') return Promise.resolve(['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'].map(id => ({id, name: id})))
  return Promise.resolve([])
}

// Streaming text reply: {text, usage, usd}.
export async function text(cred, key, {model, system, messages, maxTokens, temperature, api, signal, onDelta}) {
  const fn = lib[cred.provider]?.text ?? (() => { throw new ProviderError(cred.provider, 'request') })
  const result = await fn({t: where(cred), key, model, system, messages, maxTokens, temperature, api, version: cred.version, signal, onDelta})
  return {...result, usd: textUsd(cred.provider, model, result.usage)}
}

export async function syncElevenAgent(cred, key, options) { return elevenlabs.syncAgent({t: where(cred), key, ...options}) }

// The user's own report that a content-filter refusal was wrong (SpicyAPI
// moderation appeals). Other providers have no such endpoint.
export function appeal(cred, key, moderationId, signal) {
  if (cred.provider !== 'spicyapi') throw new ProviderError(cred.provider, 'request')
  return spicyapi.appeal({t: where(cred), key, moderationId, signal})
}
// Price of a connected minute for a live voice engine, or 0 when it bills
// only what is said and heard: the live catalog's own figure first
// (SpicyAPI usd_per_minute), else this table's per-minute engines.
export function perMinute(kind, model, catalogModel) {
  if (Number.isFinite(catalogModel?.usdPerMinute) && catalogModel.usdPerMinute > 0) return catalogModel.usdPerMinute
  if (kind === 'xai') return PRICES.xaiVoicePerMin
  if (kind === 'elevenlabs') return PRICES.elevenRealtimePerMin
  if (kind === 'spicyapi' && /^spicy-live-2/i.test(model || spicyapi.LIVE)) return PRICES.spicyLivePerMin
  return 0
}

// Batch transcription (pipeline parts and tools; the wake word is local now).
export function transcribe(cred, key, {model, pcm, rate, signal}) {
  const t = where(cred)
  if (cred.provider === 'elevenlabs') return elevenlabs.transcribe({t, key, model: model && !/realtime|live/.test(model) ? model : elevenlabs.STT_BATCH, pcm, rate, signal})
  if (cred.provider === 'openai') return openai.transcribe({t, key, model: model || DEFAULTS.openai.stt, pcm, rate, signal})
  if (cred.provider === 'cartesia') return cartesia.transcribe({t, key, model, pcm, rate, signal})
  if (cred.provider === 'compat') return compat.transcribe({t, key, model, pcm, rate, signal})
  if (cred.provider === 'spicyapi') return spicyapi.transcribe({t, key, model, pcm, rate, signal})
  throw new ProviderError(cred.provider, 'request')
}

// Protocol family of a voice engine + credential.
export function family(kind, cred) {
  if (kind === 'pipeline') return 'pipeline'
  if (kind === 'google') return 'gemini-live'
  if (kind === 'custom-realtime') return cred?.protocol === 'gemini-live' ? 'gemini-live' : 'openai-realtime'
  return 'openai-realtime'
}

// A voice adapter. kind: VOICE_PROVIDERS. `parts` carries {cred, key} per
// role so keys stay bound to their own provider origin. `resume` is the
// agent's last native resume point ({kind, id, at}); `seed` the text
// context (last turns) used when there is no native resume.
export async function createVoice(kind, {parts, model, voice, instructions, seed = '', resume, maxTokens, signal, onAudio, onText, onEvent, accept, history}) {
  if (kind === 'pipeline') {
    const s = parts.stt, l = parts.text, o = parts.tts
    return createPipeline({
      stt: {kind: s.cred.provider, t: where(s.cred), key: s.key, model: s.model},
      llm: {fn: lib[l.cred.provider].text, t: where(l.cred), key: l.key, model: l.model, version: l.cred.version, api: l.api, temperature: l.temperature},
      tts: {kind: o.cred.provider, t: where(o.cred), key: o.key, voice: o.voice, model: o.model},
      system: [instructions, seed].filter(Boolean).join('\n\n'), maxTokens, signal, onAudio, onText, onEvent, accept, history,
    })
  }
  const {cred, key} = parts.voice, t = where(cred)
  if (family(kind, cred) === 'gemini-live') {
    const custom = kind === 'custom-realtime' ? compat.realtimeAuth(cred, key, null, t.realtime) : null
    return createGeminiLive({t, key, url: custom?.url, headers: custom?.headers, model, voice, instructions, seed, resume: resume?.kind === 'gemini' ? resume : null, signal, onAudio, onText, onEvent})
  }
  let desc
  if (kind === 'openai') desc = openai.realtime({t, key, model, voice, instructions: [instructions, seed].filter(Boolean).join('\n\n')})
  else if (kind === 'xai') {
    // Too old to resume: the conversation goes along as text instead.
    const r = resume?.kind === 'xai' && Date.now() - (resume.at ?? 0) < xai.RESUME_MS ? resume : null
    desc = xai.realtime({t, key, model, voice, instructions: r ? instructions : [instructions, seed].filter(Boolean).join('\n\n'), resume: r})
    // Resume not confirmed by the server: carry the conversation as text.
    if (desc.resume && seed) desc.seedInstructions = [instructions, seed].join('\n\n')
  } else if (kind === 'elevenlabs') desc = elevenlabs.realtime({t, key, model, voice, instructions: [instructions, seed].filter(Boolean).join('\n\n')})
  // SpicyAPI live calls: the persona is fixed per session (ticket first).
  else if (kind === 'spicyapi') desc = await spicyapi.realtime({t, key, model, voice, instructions: [instructions, seed].filter(Boolean).join('\n\n'), signal})
  else if (kind === 'custom-realtime') {
    if (!t.realtime) throw new ProviderError('compat', 'policy')
    desc = compat.realtime({t, key, cred, model, voice, instructions: [instructions, seed].filter(Boolean).join('\n\n')})
  } else throw new ProviderError('compat', 'request')
  return createRealtime({t, desc, signal, onAudio, onText, onEvent})
}
