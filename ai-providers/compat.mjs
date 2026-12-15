// Custom OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter, Gemini,
// Groq, self-hosted): {base}/models and {base}/chat/completions, plus the
// optional {base}/audio/transcriptions and {base}/audio/speech where the
// server offers them. The base URL (which carries its own version path, e.g.
// …/v1) passed endpoints.customBase(); the key is optional and bound to that
// base only. OpenRouter attribution headers stay off (privacy).
import {chat, models as list, speech as say, transcribe as stt} from './openai.mjs'

export const PRESETS = Object.freeze({
  ollama: 'http://localhost:11434/v1', lmstudio: 'http://localhost:1234/v1', openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai', groq: 'https://api.groq.com/openai/v1',
})
const headers = key => key ? {Authorization: `Bearer ${key}`} : {}
export const models = opts => list({...opts, path: '/models', headers: headers(opts.key)})
export const text = opts => chat({...opts, path: '/chat/completions', headers: headers(opts.key)})
export const transcribe = opts => stt({...opts, path: '/audio/transcriptions', headers: headers(opts.key)})
export const speech = opts => say({...opts, path: '/audio/speech', headers: headers(opts.key)})
