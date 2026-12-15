// Custom OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter, Gemini,
// Groq, self-hosted): {base}/models and {base}/chat/completions, plus the
// optional {base}/audio/transcriptions and {base}/audio/speech where the
// server offers them. The base URL (which carries its own version path, e.g.
// …/v1) passed endpoints.customBase(); the key is optional and bound to that
// base only. OpenRouter attribution headers stay off (privacy).
//
// Custom realtime (Option B protocol families): an optional realtimeURL
// (endpoints.customRealtime) speaking the OpenAI Realtime protocol
// (OpenRouter Realtime alpha, Azure OpenAI, self-hosted) or Gemini Live,
// with the key sent as Bearer, a named header (Azure: api-key) or a named
// query parameter, added only when the socket opens.
import {chat, gaSession, gaUpdate, listed, speech as say, transcribe as stt} from './openai.mjs'

export const PRESETS = Object.freeze({
  ollama: 'http://localhost:11434/v1', lmstudio: 'http://localhost:1234/v1', openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai', groq: 'https://api.groq.com/openai/v1',
})
// Realtime presets: base URL + realtime URL + protocol + auth (the UI fills
// <resource> for Azure). OpenRouter's realtime endpoint is alpha.
export const REALTIME_PRESETS = Object.freeze({
  openrouter: {baseURL: 'https://openrouter.ai/api/v1', realtimeURL: 'wss://openrouter.ai/api/alpha/realtime', protocol: 'openai-realtime', authStyle: 'bearer', sampleRate: 24000},
  azure: {baseURL: 'https://<resource>.openai.azure.com/openai/v1', realtimeURL: 'wss://<resource>.openai.azure.com/openai/v1/realtime', protocol: 'openai-realtime', authStyle: 'header', authName: 'api-key', sampleRate: 24000},
})
// Pipeline speech-to-text default on Groq (OpenAI-compatible /audio/transcriptions).
export const GROQ_STT = 'whisper-large-v3-turbo'
const headers = key => key ? {Authorization: `Bearer ${key}`} : {}
export const models = opts => listed({...opts, path: '/models', headers: headers(opts.key)}).then(list => list.map(m => m.id))
export const text = opts => chat({...opts, path: '/chat/completions', headers: headers(opts.key)})
export const transcribe = opts => stt({...opts, path: '/audio/transcriptions', headers: headers(opts.key)})
export const speech = opts => say({...opts, path: '/audio/speech', headers: headers(opts.key)})

export async function catalog({t, key, signal, cred}) {
  const out = []
  for (const m of await listed({t, key, signal, path: '/models', headers: headers(key)})) {
    const id = m.id, a = m.raw?.architecture
    const outAudio = Array.isArray(a?.output_modalities) && a.output_modalities.includes('audio')
    if (/embed|rerank|image|moderation/i.test(id)) continue
    if (/realtime|-live\b|live-|voice/i.test(id) || outAudio) { if (cred?.realtimeURL) out.push({id, kind: cred.protocol === 'gemini-live' ? 'live' : 'realtime', protocol: cred.protocol}); continue }
    if (/whisper|transcribe|stt/i.test(id)) out.push({id, kind: 'stt'})
    else if (/tts|speech/i.test(id)) out.push({id, kind: 'tts'})
    else out.push({id, kind: 'text'})
  }
  return out
}

// Where and how a custom realtime socket connects. Never logs the URL.
export function realtimeAuth(cred, key, model, url = cred.realtimeURL) {
  const u = new URL(url)
  if (model && cred.protocol !== 'gemini-live' && !u.searchParams.has('model') && !u.searchParams.has('deployment')) u.searchParams.set('model', model)
  const h = {}
  if (key) {
    if (cred.authStyle === 'header') h[cred.authName || 'api-key'] = key
    else if (cred.authStyle === 'query') u.searchParams.set(cred.authName || 'key', key)
    else h.Authorization = `Bearer ${key}`
  }
  return {url: u.href, headers: h}
}
export function realtime({t, key, cred, model, voice, instructions}) {
  const {url, headers: h} = realtimeAuth(cred, key, model, t.realtime)
  const rate = [16000, 24000, 48000].includes(cred.sampleRate) ? cred.sampleRate : 24000
  return {
    url, headers: h, model,
    rateIn: rate, rateOut: rate,
    session: gaSession({instructions, voice, rate, transcribeModel: cred.transcribeModel || undefined}),
    update: gaUpdate, transcribe: !!cred.transcribeModel, maxOutput: true,
    probe: null,
  }
}
