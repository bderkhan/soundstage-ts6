// Gemini Live (BidiGenerateContent over WebSocket): Google AI Studio keys
// (gemini-4-live and later) and custom endpoints that speak the same
// protocol. 16 kHz PCM in, 24 kHz PCM out. Same adapter shape as
// realtime.mjs (see there).
//
// Turn-taking for TeamSpeak:
//   - automaticActivityDetection disabled: the runtime's talk edges send
//     activityStart / activityEnd, so every turn belongs to one speaker;
//   - activityHandling NO_INTERRUPTION: new speech never cuts a reply off
//     (laughs, "nice!", cross-talk); the runtime's stop paths still can;
//   - proactivity.proactiveAudio: the model may stay silent when speech was
//     not meant for it (group mode's provider-native name gating). A key or
//     model that refuses the field is retried once without it; the adapter
//     then reports proactive:false and the runtime uses hybrid gating;
//   - sessionResumption: the newest resumable handle (valid 2 h) lets Play
//     continue the same conversation; contextWindowCompression lets one
//     session outlive the 15-minute audio limit; goAway reconnects with it.
// Stopping a reply (no response.cancel here): a clientContent message
// "interrupts any current model generation" (API reference); its audio
// already in flight is dropped locally.
import {ProviderError, socket} from './endpoints.mjs'
import {pcmFrom64} from './realtime.mjs'

const b64 = int16 => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64')
const PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const SETUP_MS = 10000
export const RESUME_MS = 2 * 3600000

function failKind(code, reason) {
  const r = String(reason ?? '')
  if (/api.?key|permission|unauthori|unauthenticated|credential/i.test(r) || code === 4001 || code === 4003) return 'auth'
  if (/quota|rate|exhausted|too many/i.test(r) || code === 1013 || code === 4029) return 'rate'
  if (/not found|not supported|unknown model|is not available|does not exist/i.test(r)) return 'notFound'
  if (code === 1007 || code === 1008 || /invalid|argument/i.test(r)) return 'request'
  return 'down'
}

// desc: {t, url?, headers?, model, voice, instructions, seed, resume:{id, at}|null}
export async function createGeminiLive({t, key, url, headers, model, voice, instructions, seed = '', resume, signal, onAudio, onText, onEvent}) {
  const fresh = resume?.id && Date.now() - (resume.at ?? 0) < RESUME_MS ? resume.id : null
  const attempts = [
    {proactive: true, handle: fresh},
    ...(fresh ? [{proactive: true, handle: null}] : []),
    {proactive: false, handle: null},
  ]
  let last
  for (const a of attempts) {
    try { return await open(a) } catch (error) {
      last = error
      if (signal?.aborted || !(error instanceof ProviderError) || error.kind === 'auth' || error.kind === 'rate' || error.kind === 'notFound' || error.kind === 'down') throw error
    }
  }
  throw last

  async function open({proactive, handle}) {
    const name = String(model).startsWith('models/') ? model : `models/${model}`
    const ws = await socket(t, url ?? `${t.ws}${PATH}`, {headers: headers ?? {'x-goog-api-key': key}, signal})
    const setup = {
      model: name,
      generationConfig: {responseModalities: ['AUDIO'], ...(voice ? {speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName: voice}}}} : {})},
      systemInstruction: {parts: [{text: handle ? instructions : [instructions, seed].filter(Boolean).join('\n\n')}]},
      realtimeInputConfig: {automaticActivityDetection: {disabled: true}, activityHandling: 'NO_INTERRUPTION'},
      sessionResumption: handle ? {handle} : {},
      contextWindowCompression: {slidingWindow: {}},
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      ...(proactive ? {proactivity: {proactiveAudio: true}} : {}),
    }
    let closed = false, ready = false, responding = false, audio = false, inActivity = false, dropping = false, goingAway = false
    let said = '', heard = '', rateOut = 24000, latestHandle = handle, pendingNote = null
    const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
    const close = () => { if (closed) return; closed = true; try { ws.close(1000) } catch {} }
    let settle
    const setupDone = new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(new ProviderError(t.provider, 'down')), SETUP_MS)
      settle = error => { clearTimeout(timer); settle = () => {}; if (error) { close(); reject(error) } else resolve() }
    })
    signal?.addEventListener('abort', close, {once: true})
    ws.addEventListener('close', event => {
      closed = true
      settle(new ProviderError(t.provider, failKind(event.code, event.reason)))
      if (!ready) return
      // A planned server disconnect (goAway) or an outage: the runtime
      // reconnects once with the resumption handle; a clean 1000 is the end.
      onEvent('closed', goingAway ? 'down' : event.code === 1000 || event.code === 1005 ? null : failKind(event.code, event.reason) === 'auth' ? 'refused' : 'down')
    })
    const finishTurn = status => {
      if (heard) { onEvent('heard', {text: heard.slice(0, 4000)}); heard = '' }
      if (said) { onText(said, true); said = '' }
      const was = responding
      responding = false; audio = false; dropping = false
      onEvent('done', {status: was ? status : 'ignored'})
      if (pendingNote && !responding) { const note = pendingNote; pendingNote = null; note() }
    }
    ws.addEventListener('message', ({data}) => {
      let m
      try { m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()) } catch { return }
      if (m.setupComplete) { ready = true; settle(); return }
      if (m.sessionResumptionUpdate) {
        const u = m.sessionResumptionUpdate
        if (u.resumable !== false && typeof u.newHandle === 'string' && u.newHandle) { latestHandle = u.newHandle.slice(0, 2048); onEvent('resume', {kind: 'gemini', id: latestHandle, resumed: !!handle}) }
        return
      }
      if (m.goAway) { goingAway = true; return }
      if (m.usageMetadata) {
        const u = m.usageMetadata, by = (list, kind) => (Array.isArray(list) ? list : []).filter(d => d?.modality === kind).reduce((s, d) => s + (Number(d.tokenCount) || 0), 0)
        onEvent('usage', {tokens: {audioIn: by(u.promptTokensDetails, 'AUDIO'), textIn: by(u.promptTokensDetails, 'TEXT'), audioOut: by(u.responseTokensDetails, 'AUDIO'), textOut: by(u.responseTokensDetails, 'TEXT')}})
      }
      const c = m.serverContent
      if (!c) return
      if (c.inputTranscription?.text) heard += c.inputTranscription.text
      if (c.outputTranscription?.text && !dropping) { said += c.outputTranscription.text; onText(c.outputTranscription.text, false) }
      for (const part of c.modelTurn?.parts ?? []) {
        const inline = part?.inlineData
        if (!inline || typeof inline.data !== 'string' || !/^audio\/pcm/i.test(String(inline.mimeType))) continue
        const rate = Number(/rate=(\d{4,5})/.exec(inline.mimeType)?.[1]) || 24000
        if (rate !== rateOut) rateOut = rate
        if (dropping) continue
        responding = true; audio = true
        onAudio(pcmFrom64(inline.data), rateOut)
      }
      if (c.interrupted) { if (responding) onEvent('interrupted', {}); responding = false; dropping = true }
      if (c.turnComplete) finishTurn(dropping ? 'cancelled' : 'completed')
    })
    send({setup})
    await setupDone
    return {
      rateIn: 16000, get rateOut() { return rateOut },
      ready: Promise.resolve(),
      // Provider-native group gating (the model decides who it answers).
      proactive, hears: 'transcript', native: 'gemini-live',
      // Gemini answers every finished activity: other people's speech can't
      // be kept as unanswered context, so the Local Assistant streams only
      // the owner's own questions here.
      contextAudio: false,
      get resume() { return latestHandle ? {kind: 'gemini', id: latestHandle} : null },
      get speaking() { return responding },
      get busy() { return responding },
      append(int16) {
        if (!int16.length || closed) return
        if (!inActivity) { inActivity = true; heard = ''; send({realtimeInput: {activityStart: {}}}) }
        send({realtimeInput: {audio: {data: b64(int16), mimeType: 'audio/pcm;rate=16000'}}})
      },
      commit({speaker} = {}) {
        if (!inActivity) return
        inActivity = false
        if (speaker) send({clientContent: {turns: [{role: 'user', parts: [{text: `[Speaker: ${speaker}]`}]}], turnComplete: false}})
        send({realtimeInput: {activityEnd: {}}})
      },
      respond() {},
      discard() { if (inActivity) { inActivity = false; send({realtimeInput: {activityEnd: {}}}) } },
      ask(text, {speaker} = {}) { send({clientContent: {turns: [{role: 'user', parts: [{text: speaker ? `${speaker}: ${text}` : text}]}], turnComplete: true}}) },
      cancel() {
        const was = responding
        if (!was) return false
        responding = false; dropping = true
        send({clientContent: {turns: [{role: 'user', parts: [{text: '[Stop talking now. Do not continue that answer.]'}]}], turnComplete: false}})
        return true
      },
      // A room note (1:1 <-> group): added as context, never mid-reply.
      setInstructions(text, roomNote) {
        const note = () => send({clientContent: {turns: [{role: 'user', parts: [{text: `[Room update for you, not a question: ${roomNote ?? text}]`}]}], turnComplete: false}})
        if (responding) pendingNote = note; else note()
      },
      close,
      get closed() { return closed },
    }
  }
}
