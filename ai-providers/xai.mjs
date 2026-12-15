// xAI Grok: Responses text streaming (OpenAI-compatible SSE; Chat
// Completions is xAI's legacy endpoint and stays selectable), key test,
// model list, voices, and the Grok Voice realtime session description
// (48 kHz PCM both ways: no resampling against TeamSpeak's 48 kHz Opus).
import {fail, json} from './endpoints.mjs'
import {auth, chat, models, responses} from './openai.mjs'

export {models}
export const text = opts => opts.api === 'chat' ? chat(opts) : responses(opts)

export async function voices({t, key, signal}) {
  const body = await json(t, `${t.http}/v1/tts/voices`, {headers: auth(key), signal})
  const list = Array.isArray(body?.voices) ? body.voices : Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.map(v => ({id: String(v?.voice_id ?? v?.id ?? '').slice(0, 64), name: String(v?.name ?? v?.voice_id ?? v?.id ?? '').slice(0, 64)})).filter(v => v.id).slice(0, 200)
}

// Grok Voice: flat session.voice / session.turn_detection (null = manual turns).
export function realtime({t, key, model, voice, instructions}) {
  return {
    url: `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}`,
    headers: auth(key),
    rateIn: 48000, rateOut: 48000,
    session: {type: 'session.update', session: {instructions, voice, turn_detection: null,
      audio: {input: {format: {type: 'audio/pcm', rate: 48000}}, output: {format: {type: 'audio/pcm', rate: 48000}}}}},
    probe: () => models({t, key}),
  }
}
