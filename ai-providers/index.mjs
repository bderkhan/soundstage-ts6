// Provider registry: what each provider offers, editable default model IDs
// (never hard-wired: several are retired in early 2027), the price table for
// budget estimates, and one entry point per capability. Keys arrive here
// only inside ai-agents-store.withKey() callbacks and never leave main.
import {NAMES, ProviderError, configureEndpoints, customBase, redact, target} from './endpoints.mjs'
import * as openai from './openai.mjs'
import * as xai from './xai.mjs'
import * as anthropic from './anthropic.mjs'
import * as compat from './compat.mjs'
import * as elevenlabs from './elevenlabs.mjs'
import {createRealtime} from './realtime.mjs'
import {createPipeline} from './pipeline.mjs'

export {NAMES, ProviderError, configureEndpoints, customBase, redact, target}
export const PROVIDERS = Object.freeze(['openai', 'xai', 'elevenlabs', 'anthropic', 'compat'])
export const CAPS = Object.freeze({
  openai: {text: true, realtime: true, stt: true, tts: true},
  xai: {text: true, realtime: true, voices: true},
  elevenlabs: {convai: true, stt: true, tts: true, voices: true},
  anthropic: {text: true},
  compat: {text: true, stt: true, tts: true},
})
export const DEFAULTS = Object.freeze({
  openai: {text: 'gpt-6-luna', realtime: 'gpt-realtime-2.1-mini', voice: 'marin', stt: 'gpt-transcribe', tts: 'gpt-4o-mini-tts', ttsVoice: 'marin'},
  xai: {text: 'grok-4.7', realtime: 'grok-voice-3.0', voice: 'eve'},
  anthropic: {text: 'claude-haiku-5-5'},
  elevenlabs: {stt: 'scribe_v2_realtime', tts: 'eleven_flash_v2_5', llm: 'claude-haiku-5-5'},
  compat: {},
})
// USD estimates (Dec 2026 list prices). Text: per 1M tokens in/out.
const TEXT = {'gpt-6-luna': [0.1, 0.5], 'gpt-6.2-sol': [2, 10], 'gpt-6.2-astra': [8, 40], 'gpt-6.1-terra': [1, 5],
  'grok-4.7': [2, 6], 'grok-4.3': [1.25, 2.5], 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20]}
const FALLBACK_TEXT = [2, 10]
export const PRICES = Object.freeze({
  realtimeAudio: {mini: [10, 20], full: [32, 64]},      // OpenAI per 1M audio tokens in/out
  realtimeText: {mini: [0.6, 2.4], full: [4, 24]},
  xaiVoicePerMin: 0.08, elevenAgentPerMin: 0.08,
  sttPerMin: {elevenlabs: 0.22 / 60, openai: 0.0045, compat: 0},
  ttsPerChar: {elevenlabs: 0.08 / 1000, openai: 15 / 1e6, compat: 0},
})
export function textUsd(provider, model, usage) {
  if (provider === 'compat' || !usage) return 0
  const [i, o] = TEXT[model] ?? FALLBACK_TEXT
  return ((usage.input ?? 0) * i + (usage.output ?? 0) * o) / 1e6
}
export function voiceUsd(provider, model, u) {
  if (!u) return 0
  if (provider === 'openai') {
    const tier = /mini/.test(model) ? 'mini' : 'full'
    if (u.tokens) {
      const [ai, ao] = PRICES.realtimeAudio[tier], [ti, to] = PRICES.realtimeText[tier]
      return (u.tokens.audioIn * ai + u.tokens.audioOut * ao + u.tokens.textIn * ti + u.tokens.textOut * to) / 1e6
    }
    // No usage block: ~10 audio tokens per second in, ~20 out (estimate).
    const [ai, ao] = PRICES.realtimeAudio[tier]
    return ((u.audioIn ?? 0) * 10 * ai + (u.audioOut ?? 0) * 20 * ao) / 1e6
  }
  if (provider === 'xai') return (((u.audioIn ?? 0) + (u.audioOut ?? 0)) / 60) * PRICES.xaiVoicePerMin
  if (provider === 'elevenlabs') return (u.minutes ?? 0) * PRICES.elevenAgentPerMin
  return 0
}

const lib = {openai, xai, anthropic, compat, elevenlabs}
// cred: {provider, baseURL?, region?}; key: the secret (may be '' for compat).
export function where(cred) { return target(cred.provider, {baseURL: cred.baseURL, region: cred.region}) }

// Key test: the provider's own models list (ElevenLabs: plus the agents scope).
export async function test(cred, key, signal) {
  const t = where(cred)
  const list = await lib[cred.provider].models({t, key, signal, version: cred.version})
  let agents
  if (cred.provider === 'elevenlabs') agents = await elevenlabs.scope({t, key, signal}).then(() => true, error => { if (error?.kind === 'auth') return false; throw error })
  return {models: list.length, ...(agents === undefined ? {} : {agents})}
}
export const models = (cred, key, signal) => lib[cred.provider].models({t: where(cred), key, signal, version: cred.version})
export function voices(cred, key, signal) {
  if (cred.provider === 'elevenlabs') return elevenlabs.voices({t: where(cred), key, signal})
  if (cred.provider === 'xai') return xai.voices({t: where(cred), key, signal})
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

// Batch transcription for the wake-word gatekeeper.
export function transcribe(cred, key, {model, pcm, rate, signal}) {
  const t = where(cred)
  if (cred.provider === 'elevenlabs') return elevenlabs.transcribe({t, key, model: model && !/realtime|live/.test(model) ? model : 'scribe_v2', pcm, rate, signal})
  if (cred.provider === 'openai') return openai.transcribe({t, key, model: model || DEFAULTS.openai.stt, pcm, rate, signal})
  if (cred.provider === 'compat') return compat.transcribe({t, key, model, pcm, rate, signal})
  throw new ProviderError(cred.provider, 'request')
}

// A voice adapter (see realtime.mjs). kind: 'openai' | 'xai' (realtime),
// 'elevenlabs' (agent conversation), 'pipeline'. `parts` carries
// {cred, key} per role so keys stay bound to their own provider origin.
export async function createVoice(kind, {parts, model, voice, instructions, elevenAgentId, maxTokens, signal, onAudio, onText, onEvent, accept}) {
  if (kind === 'openai' || kind === 'xai') {
    const {cred, key} = parts.voice, t = where(cred)
    const desc = lib[kind].realtime({t, key, model, voice, instructions})
    return createRealtime({t, desc, signal, onAudio, onText, onEvent})
  }
  if (kind === 'elevenlabs') {
    const {cred, key} = parts.voice
    if (!elevenAgentId) throw new ProviderError('elevenlabs', 'request')
    return elevenlabs.createConvai({t: where(cred), key, agentId: elevenAgentId, signal, onAudio, onText, onEvent})
  }
  if (kind === 'pipeline') {
    const s = parts.stt, l = parts.text, o = parts.tts
    return createPipeline({
      stt: {kind: s.cred.provider, t: where(s.cred), key: s.key, model: s.model},
      llm: {fn: lib[l.cred.provider].text, t: where(l.cred), key: l.key, model: l.model, version: l.cred.version, api: l.api, temperature: l.temperature},
      tts: {kind: o.cred.provider, t: where(o.cred), key: o.key, voice: o.voice, model: o.model},
      system: instructions, maxTokens, signal, onAudio, onText, onEvent, accept,
    })
  }
  throw new ProviderError('compat', 'request')
}
