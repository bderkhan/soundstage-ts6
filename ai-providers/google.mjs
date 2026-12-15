// Google AI Studio (Gemini API) key: model list + classified catalog, the
// Live voice list, and text replies through Gemini's OpenAI-compatible Chat
// Completions endpoint. The key goes in the x-goog-api-key header only
// (never in a URL). Voice: gemini-live.mjs (BidiGenerateContent).
import {fail, json} from './endpoints.mjs'
import {chat} from './openai.mjs'

export const auth = key => ({'x-goog-api-key': key})
export const LIVE_DEFAULT = 'gemini-4-live'
// Long-standing prebuilt Live voices, used only when /v1beta/voices is not
// offered to this key; gemini-4-live lists 2,000+ through that endpoint.
const PREBUILT = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr']

async function rawModels({t, key, signal}) {
  const body = await json(t, `${t.http}/v1beta/models?pageSize=1000`, {headers: auth(key), signal})
  const list = Array.isArray(body?.models) ? body.models : fail(t.provider, 'bad')
  return list.filter(m => typeof m?.name === 'string').slice(0, 1000).map(m => ({id: m.name.replace(/^models\//, '').slice(0, 128), methods: Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.map(String) : []}))
}
export async function models({t, key, signal}) { return (await rawModels({t, key, signal})).map(m => m.id) }

export function classify({id, methods}) {
  if (/embed|imagen|veo|aqa|image|lyria/i.test(id)) return null
  if (methods.some(m => /bidiGenerateContent/i.test(m)) || /-live\b|live-/i.test(id)) return {kind: 'live', protocol: 'gemini-live'}
  if (/transcribe/i.test(id)) return {kind: 'stt'}
  if (/tts/i.test(id)) return {kind: 'tts'}
  if (methods.includes('generateContent') || /^gemini-/i.test(id)) return {kind: 'text'}
  return null
}
export async function catalog({t, key, signal}) {
  const out = []
  for (const m of await rawModels({t, key, signal})) { const c = classify(m); if (c) out.push({id: m.id, ...c}) }
  if (!out.some(m => m.id === LIVE_DEFAULT)) out.unshift({id: LIVE_DEFAULT, kind: 'live', protocol: 'gemini-live', alias: true})
  return out
}

export async function voices({t, key, signal}) {
  try {
    const body = await json(t, `${t.http}/v1beta/voices?type=prebuilt&pageSize=1000`, {headers: auth(key), signal})
    const list = Array.isArray(body?.voices) ? body.voices : []
    const out = list.map(v => {
      const id = String(v?.voiceName ?? v?.name ?? v?.id ?? '').replace(/^voices\//, '').slice(0, 64)
      return {id, name: String(v?.displayName ?? id).slice(0, 64)}
    }).filter(v => /^[\w.-]{1,64}$/.test(v.id))
    if (out.length) return out.slice(0, 2500)
  } catch (error) { if (error?.kind === 'auth' || signal?.aborted) throw error }
  return PREBUILT.map(id => ({id, name: id}))
}

// Text through generativelanguage.googleapis.com/v1beta/openai (Bearer key,
// same host as the credential, so the key never leaves Google's origin).
export const text = opts => chat({...opts, path: '/v1beta/openai/chat/completions', headers: {Authorization: `Bearer ${opts.key}`}})
