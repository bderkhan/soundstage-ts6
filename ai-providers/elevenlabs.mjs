// ElevenLabs: key test, models + catalog, voices, Eleven Realtime voice
// sessions (OpenAI Realtime protocol, realtime.mjs; no hosted agent), Scribe
// v3 realtime STT and multi-context TTS (eleven_v4_turbo) over WebSocket at
// 48 kHz (pcm_48000), so pipeline audio is not resampled against
// TeamSpeak's 48 kHz Opus. The legacy private Agents path (syncAgent,
// createConvai over a signed URL) stays for the syncEleven op only.
// The key goes in the xi-api-key header only; the conversation socket uses
// the documented signed URL, accepted only on this credential's own host.
import {ProviderError, closeKind, fail, json, request} from './endpoints.mjs'
import {frames, rateOf} from './pcm.mjs'
import {openWithProbe} from './realtime.mjs'
import {gaSession, gaUpdate} from './openai.mjs'

const auth = key => ({'xi-api-key': key})
const b64 = int16 => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64')
const RATE = 48000, FORMAT = 'pcm_48000'
// Eleven Realtime (2026-10-20): the OpenAI Realtime GA wire protocol at
// /v1/convai/realtime, no hosted agent. The key goes in xi-api-key; the
// model is chosen with session.model (the server ignores ?model=).
export const REALTIME_MODELS = Object.freeze(['eleven_realtime_v1_mini', 'eleven_realtime_v1_max'])
export const STT_LIVE = 'scribe_v3_live', STT_BATCH = 'scribe_v3', TTS = 'eleven_v4_turbo'

async function rawModels({t, key, signal}) {
  const body = await json(t, `${t.http}/v1/models`, {headers: auth(key), signal})
  return Array.isArray(body) ? body.filter(m => typeof m?.model_id === 'string') : fail(t.provider, 'bad')
}
export async function models({t, key, signal}) {
  return (await rawModels({t, key, signal})).map(m => m.model_id.slice(0, 128))
}
export async function catalog({t, key, signal}) {
  const out = REALTIME_MODELS.map(id => ({id, kind: 'realtime', protocol: 'openai-realtime'}))
  for (const m of await rawModels({t, key, signal})) {
    const id = m.model_id.slice(0, 128)
    if (out.some(x => x.id === id)) continue
    if (/^scribe/i.test(id)) out.push({id, kind: 'stt'})
    else if (m.can_do_text_to_speech !== false && /^eleven_/i.test(id) && !/realtime|music|sts|ttv/i.test(id)) out.push({id, kind: 'tts', ...(/flash_v2|turbo_v2|multilingual_v1|monolingual/i.test(id) ? {legacy: true} : {})})
  }
  for (const id of [STT_LIVE, STT_BATCH]) if (!out.some(x => x.id === id)) out.push({id, kind: 'stt'})
  return out
}
export function realtime({t, key, model, voice, instructions}) {
  return {
    url: `${t.ws}/v1/convai/realtime`,
    headers: auth(key), model,
    rateIn: 24000, rateOut: 24000,
    session: gaSession({instructions, voice, model, transcribeModel: STT_LIVE}),
    update: gaUpdate, transcribe: true, maxOutput: true,
    probe: null,
  }
}
// The scope agents need: listing agents (a TTS-only key fails here).
export async function scope({t, key, signal}) {
  await json(t, `${t.http}/v1/convai/agents?page_size=1`, {headers: auth(key), signal})
  return true
}
export async function voices({t, key, signal}) {
  const body = await json(t, `${t.http}/v2/voices?page_size=100`, {headers: auth(key), signal})
  const list = Array.isArray(body?.voices) ? body.voices : fail(t.provider, 'bad')
  return list.map(v => ({id: String(v?.voice_id ?? '').slice(0, 64), name: String(v?.name ?? '').slice(0, 64)})).filter(v => v.id)
}

// A private agent (signed URLs only) mirroring the Soundstage agent. Created
// once, then updated on every sync. Returns the ElevenLabs agent_id.
export async function syncAgent({t, key, agentId, name, instructions, llm, voiceId, ttsModel, signal}) {
  const conversation_config = {
    agent: {first_message: '', language: 'en', prompt: {prompt: instructions, ...(llm ? {llm} : {})}},
    asr: {user_input_audio_format: FORMAT},
    tts: {agent_output_audio_format: FORMAT, ...(voiceId ? {voice_id: voiceId} : {}), ...(ttsModel ? {model_id: ttsModel} : {})},
  }
  const body = JSON.stringify({name: `Soundstage: ${name}`.slice(0, 64), conversation_config, platform_settings: {auth: {enable_auth: true}}})
  const headers = {...auth(key), 'Content-Type': 'application/json'}
  if (agentId) {
    const answer = await request(t, `${t.http}/v1/convai/agents/${encodeURIComponent(agentId)}`, {method: 'PATCH', headers, body, signal})
    await answer.body?.cancel().catch(() => {}); answer.release()
    return agentId
  }
  const created = await json(t, `${t.http}/v1/convai/agents/create`, {method: 'POST', headers, body, signal})
  const id = created?.agent_id
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : fail(t.provider, 'bad')
}

// A conversation with that private agent. Turn-taking is ElevenLabs' own
// (server VAD); the runtime streams only the audio it allows and labels the
// speaker with contextual_update. Barge-in: drop queued audio up to the
// server's interruption event_id, or locally up to the last seen one.
export async function createConvai({t, key, agentId, signal, onAudio, onText, onEvent}) {
  const signed = await json(t, `${t.http}/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`, {headers: auth(key), signal})
  const url = signed?.signed_url
  let u
  try { u = new URL(url) } catch { fail(t.provider, 'bad') }
  if (!t.origins.has(u.origin) || u.username || u.password) fail(t.provider, 'redirect')
  const ws = await openWithProbe(t, u.href, {signal}, () => models({t, key}))
  let closed = false, rateOut = RATE, lastEvent = -1, dropUpTo = -1, speaking = false, quiet, started = performance.now(), inSamples = 0
  const carry = frames()
  const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
  const close = () => { if (closed) return; closed = true; clearTimeout(quiet); try { ws.close(1000) } catch {} }
  signal?.addEventListener('abort', close, {once: true})
  const finish = () => { if (!speaking) return; speaking = false; carry.reset(); onEvent('done', {status: 'completed'}) }
  ws.addEventListener('close', event => { closed = true; clearTimeout(quiet); onEvent('usage', {minutes: (performance.now() - started) / 60000, audioIn: inSamples / RATE}); onEvent('closed', closeKind(event.code)) })
  ws.addEventListener('message', ({data}) => {
    let m
    try { m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()) } catch { return }
    switch (m?.type) {
      case 'conversation_initiation_metadata': {
        const format = String(m.conversation_initiation_metadata_event?.agent_output_audio_format ?? FORMAT)
        rateOut = rateOf(/^pcm_(\d+)$/.exec(format)?.[1]) ?? RATE
        break
      }
      case 'ping': send({type: 'pong', event_id: m.ping_event?.event_id}); break
      case 'audio': {
        const id = Number(m.audio_event?.event_id)
        if (Number.isFinite(id)) { lastEvent = Math.max(lastEvent, id); if (id <= dropUpTo) break }
        if (typeof m.audio_event?.audio_base_64 !== 'string') break
        speaking = true
        const pcm = carry.base64(m.audio_event.audio_base_64)
        if (pcm.length) onAudio(pcm, rateOut)
        clearTimeout(quiet); quiet = setTimeout(finish, 700)
        break
      }
      case 'agent_response': if (typeof m.agent_response_event?.agent_response === 'string') onText(m.agent_response_event.agent_response, true); break
      case 'agent_response_complete': clearTimeout(quiet); quiet = setTimeout(finish, 150); break
      case 'interruption': {
        const id = Number(m.interruption_event?.event_id)
        if (Number.isFinite(id)) dropUpTo = Math.max(dropUpTo, id)
        clearTimeout(quiet); carry.reset()
        if (speaking) { speaking = false; onEvent('interrupted', {eventId: id}) }
        break
      }
      case 'client_error': onEvent('error', new ProviderError(t.provider, 'request').message); break
    }
  })
  send({type: 'conversation_initiation_client_data'})
  return {
    rateIn: RATE, get rateOut() { return rateOut },
    get speaking() { return speaking },
    append(int16) { if (int16.length) { inSamples += int16.length; send({user_audio_chunk: b64(int16)}) } },
    // Speaker label as non-interrupting context, then 600 ms of silence so
    // the server's VAD sees the end of the turn TeamSpeak already reported.
    commit({speaker} = {}) {
      if (speaker) send({type: 'contextual_update', text: `The next speaker is ${speaker}.`})
      send({user_audio_chunk: b64(new Int16Array(RATE * 0.6))})
    },
    discard() {},
    ask(text, {speaker} = {}) { send({type: 'user_message', text: speaker ? `${speaker}: ${text}` : text}) },
    cancel() {
      const was = speaking
      dropUpTo = Math.max(dropUpTo, lastEvent)
      speaking = false
      clearTimeout(quiet); carry.reset()
      send({type: 'user_activity'})
      return was
    },
    close,
    get closed() { return closed },
  }
}

// Scribe realtime STT, manual commit (TeamSpeak's end of speech).
export async function openScribe({t, key, model = STT_LIVE, signal, onTranscript, onEvent}) {
  const url = `${t.ws}/v1/speech-to-text/realtime?model_id=${encodeURIComponent(model)}&audio_format=${FORMAT}&commit_strategy=manual`
  const ws = await openWithProbe(t, url, {headers: auth(key), signal}, () => models({t, key}))
  let closed = false
  const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
  signal?.addEventListener('abort', () => { closed = true; try { ws.close(1000) } catch {} }, {once: true})
  ws.addEventListener('close', event => { closed = true; onEvent?.('closed', closeKind(event.code)) })
  ws.addEventListener('message', ({data}) => {
    let m
    try { m = JSON.parse(String(data)) } catch { return }
    if (m?.message_type === 'committed_transcript' || m?.message_type === 'committed_transcript_with_timestamps') onTranscript(String(m.text ?? '').slice(0, 4000))
    else if (/error/.test(String(m?.message_type))) onEvent?.('error', new ProviderError(t.provider, /auth/.test(m.message_type) ? 'auth' : /quota|rate/.test(m.message_type) ? 'rate' : 'request').message)
  })
  return {
    rate: RATE,
    append(int16) { send({message_type: 'input_audio_chunk', audio_base_64: b64(int16), commit: false, sample_rate: RATE}) },
    commit() { send({message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: RATE}) },
    close() { if (!closed) { closed = true; try { ws.close(1000) } catch {} } },
    get closed() { return closed },
  }
}

// Multi-context TTS: one socket, one context per reply; barge-in closes the
// context and its late audio is dropped. auto_mode: whole sentences are sent,
// so none waits for the server's 120-character buffer. inactivity_timeout:
// the longest allowed, so a pause in the talk does not cost a reconnect.
export async function openTts({t, key, voiceId, model = TTS, signal, onAudio, onEvent}) {
  const url = `${t.ws}/v1/text-to-speech/${encodeURIComponent(voiceId)}/multi-stream-input?model_id=${encodeURIComponent(model)}&output_format=${FORMAT}&auto_mode=true&inactivity_timeout=180`
  const ws = await openWithProbe(t, url, {headers: auth(key), signal}, () => models({t, key}))
  let closed = false, chars = 0
  // Open contexts, each with its own byte carry.
  const live = new Map()
  const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
  signal?.addEventListener('abort', () => { closed = true; try { ws.close(1000) } catch {} }, {once: true})
  ws.addEventListener('close', event => { closed = true; onEvent?.('closed', closeKind(event.code)) })
  ws.addEventListener('message', ({data}) => {
    let m
    try { m = JSON.parse(String(data)) } catch { return }
    const id = m?.contextId ?? m?.context_id
    if (!live.has(id)) return
    if (typeof m?.audio === 'string' && m.audio) { const pcm = live.get(id).base64(m.audio); if (pcm.length) onAudio(pcm, RATE, id) }
    if (m?.isFinal || m?.is_final) { live.delete(id); onEvent?.('contextDone', id) }
  })
  return {
    rate: RATE,
    get chars() { return chars },
    speak(id, text) {
      if (!live.has(id)) { live.set(id, frames()); send({text: ' ', context_id: id}) }
      chars += text.length
      send({text: text.endsWith(' ') ? text : text + ' ', context_id: id})
    },
    flush(id) { send({context_id: id, flush: true}) },
    // Frees a finished context (late audio for it is ignored).
    end(id) { if (live.delete(id)) { send({context_id: id, close_context: true}) } },
    cancel(id) { if (live.delete(id)) { send({context_id: id, close_context: true}) } },
    close() { if (!closed) { send({close_socket: true}); closed = true; try { ws.close(1000) } catch {} } },
    get closed() { return closed },
  }
}

// Batch STT (wake-word gatekeeper with an ElevenLabs key): multipart WAV.
export async function transcribe({t, key, model = STT_BATCH, pcm, rate, signal}) {
  const {wav} = await import('./openai.mjs')
  const form = new FormData()
  form.append('model_id', model)
  form.append('file', new Blob([wav(pcm, rate)], {type: 'audio/wav'}), 'speech.wav')
  const body = await json(t, `${t.http}/v1/speech-to-text`, {method: 'POST', headers: auth(key), body: form, signal, timeoutMs: 30000})
  return typeof body?.text === 'string' ? body.text.slice(0, 4000) : fail(t.provider, 'bad')
}
