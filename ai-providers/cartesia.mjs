// Cartesia (pipeline parts): Sonic text-to-speech (POST /tts/bytes, raw
// s16le PCM at 24 kHz, voice chosen per request so a voice change needs no
// reconnect) and batch speech-to-text (POST /stt, `ink-whisper`: the batch
// endpoint accepts that family only; Ink 2 is streaming-only and is not
// wired yet). Key in Authorization: Bearer, API version header pinned.
// Docs checked 2026-12-15: docs.cartesia.ai/api-reference/tts/bytes,
// /api-reference/stt/transcribe, /use-the-api/stt/compare-endpoints.
import {bodyChunks, fail, json, request} from './endpoints.mjs'
import {wav} from './openai.mjs'

export const VERSION = '2026-08-14'
export const TTS = 'sonic-3.6', STT = 'ink-whisper'
const TTS_MODELS = ['sonic-3.6', 'sonic-3.5', 'sonic-3', 'sonic-latest']
const STT_MODELS = ['ink-whisper', 'ink-2', 'ink-preview']
const headers = key => ({Authorization: `Bearer ${key}`, 'Cartesia-Version': VERSION})

export async function voices({t, key, signal}) {
  const body = await json(t, `${t.http}/voices?limit=100`, {headers: headers(key), signal})
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.map(v => ({id: String(v?.id ?? '').slice(0, 64), name: String(v?.name ?? v?.id ?? '').slice(0, 64)})).filter(v => /^[\w.-]{1,64}$/.test(v.id))
}
// No public model list: the key test lists voices; the catalog is fixed.
export async function models({t, key, signal}) { await voices({t, key, signal}); return [...TTS_MODELS, ...STT_MODELS] }
export async function catalog({t, key, signal}) {
  await voices({t, key, signal})
  return [...TTS_MODELS.map(id => ({id, kind: 'tts', ...(id === 'sonic-latest' ? {alias: true} : {})})),
    ...STT_MODELS.map(id => ({id, kind: 'stt', ...(id === STT ? {} : {supported: false, note: 'streaming only'})}))]
}

export async function speech({t, key, model = TTS, voice, input, signal, onPcm}) {
  const body = JSON.stringify({model_id: model, transcript: input, voice, output_format: {container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000}})
  const response = await request(t, `${t.http}/tts/bytes`, {method: 'POST', headers: {...headers(key), 'Content-Type': 'application/json'}, body, signal})
  let odd = null
  try {
    for await (let chunk of bodyChunks(t, response, signal)) {
      if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null }
      if (chunk.length & 1) { odd = Buffer.from(chunk.subarray(chunk.length - 1)); chunk = chunk.subarray(0, chunk.length - 1) }
      if (chunk.length) onPcm(new Int16Array(Uint8Array.from(chunk).buffer), 24000)
    }
  } finally { response.release() }
}

export async function transcribe({t, key, model = STT, pcm, rate, signal}) {
  const form = new FormData()
  form.append('model', model === 'ink-whisper' ? model : STT)
  form.append('file', new Blob([wav(pcm, rate)], {type: 'audio/wav'}), 'speech.wav')
  const body = await json(t, `${t.http}/stt`, {method: 'POST', headers: headers(key), body: form, signal, timeoutMs: 30000})
  return typeof body?.text === 'string' ? body.text.slice(0, 4000) : fail(t.provider, 'bad')
}
