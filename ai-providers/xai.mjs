// xAI Grok: Responses text streaming (OpenAI-compatible SSE; Chat
// Completions is xAI's legacy endpoint and stays selectable), key test,
// model list + catalog, voices, and the Grok Voice realtime session
// description (48 kHz PCM both ways: no resampling against TeamSpeak's
// 48 kHz Opus). Session resumption (docs.x.ai speech-to-speech, 2026-12-10):
// opt in with session.resumption.enabled, read conversation.created's id,
// reconnect within 30 minutes with ?conversation_id=<id>.
import {fail, json} from './endpoints.mjs'
import {auth, chat, listed, models, responses} from './openai.mjs'

export {models}
export const text = opts => opts.api === 'chat' ? chat(opts) : responses(opts)
export const LATEST_VOICE = 'grok-voice-latest'
export const RESUME_MS = 30 * 60000

export async function voices({t, key, signal}) {
  const body = await json(t, `${t.http}/v1/tts/voices`, {headers: auth(key), signal})
  const list = Array.isArray(body?.voices) ? body.voices : Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.map(v => ({id: String(v?.voice_id ?? v?.id ?? '').slice(0, 64), name: String(v?.name ?? v?.voice_id ?? v?.id ?? '').slice(0, 64)})).filter(v => v.id).slice(0, 200)
}

export async function catalog({t, key, signal}) {
  const out = []
  for (const m of await listed({t, key, signal})) {
    const id = m.id
    if (/^grok-voice/i.test(id) && !/transcribe|tts/i.test(id)) out.push({id, kind: 'realtime', protocol: 'openai-realtime'})
    else if (/transcribe|stt/i.test(id)) out.push({id, kind: 'stt'})
    else if (/tts/i.test(id)) out.push({id, kind: 'tts'})
    else if (/^grok-/i.test(id) && !/image|vision-only|embed/i.test(id)) out.push({id, kind: 'text'})
  }
  // The stable alias follows upgrades (grok-voice-latest -> grok-voice-3.0 today).
  if (!out.some(m => m.id === LATEST_VOICE)) out.unshift({id: LATEST_VOICE, kind: 'realtime', protocol: 'openai-realtime', alias: true})
  else out.find(m => m.id === LATEST_VOICE).alias = true
  return out
}

// Grok Voice: flat session.voice / session.turn_detection (null = manual
// turns). resume: {id, at} from an earlier session of this agent, or null.
export function realtime({t, key, model, voice, instructions, resume}) {
  const fresh = resume?.id && Date.now() - (resume.at ?? 0) < RESUME_MS ? resume.id : null
  return {
    url: `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}${fresh ? `&conversation_id=${encodeURIComponent(fresh)}` : ''}`,
    headers: auth(key), model,
    rateIn: 48000, rateOut: 48000,
    session: {type: 'session.update', session: {instructions, voice, turn_detection: null, resumption: {enabled: true},
      audio: {input: {format: {type: 'audio/pcm', rate: 48000}}, output: {format: {type: 'audio/pcm', rate: 48000}}}}},
    update: text => ({type: 'session.update', session: {instructions: text}}),
    // Grok Voice reports its input transcription without a separate setting;
    // if it never does, the runtime switches the agent to hybrid gating.
    transcribe: true, maxOutput: false,
    resume: fresh ? {kind: 'xai', id: fresh} : null,
    probe: () => models({t, key}),
  }
}
