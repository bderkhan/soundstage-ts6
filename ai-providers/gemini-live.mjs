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
import {frames, rateOf} from './pcm.mjs'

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
      if (signal?.aborted || !(error instanceof ProviderError) || error.kind === 'auth' || error.kind === 'rate' || error.kind === 'balance' || error.kind === 'notFound' || error.kind === 'down') throw error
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
    let closed = false, ready = false, responding = false, inActivity = false, dropping = false, goingAway = false
    let said = '', heard = '', rateOut = 24000, latestHandle = handle, pendingNote = null, cancelledAt = 0, thinking
    const carry = frames()
    const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
    const close = () => { if (closed) return; closed = true; clearTimeout(thinking); try { ws.close(1000) } catch {} }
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
    // A finished question holds the floor until it is answered, or until the
    // model has clearly chosen not to (proactive audio may say nothing at all).
    const think = () => { clearTimeout(thinking); thinking = setTimeout(() => { thinking = null }, 6000) }
    const answered = () => { clearTimeout(thinking); thinking = null }
    const finishTurn = status => {
      answered()
      if (heard) { onEvent('heard', {text: heard.slice(0, 4000)}); heard = '' }
      if (said) { onText(said, true); said = '' }
      const was = responding
      responding = false; dropping = false; carry.reset()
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
        if (dropping) continue
        // Each part names its own rate; one that doesn't keeps the last.
        const rate = rateOf(/rate=(\d+)/i.exec(inline.mimeType)?.[1]) ?? rateOut
        if (rate !== rateOut) { rateOut = rate; carry.reset() }
        responding = true; answered()
        const pcm = carry.base64(inline.data)
        if (pcm.length) onAudio(pcm, rate)
      }
      if (c.interrupted) { if (responding) onEvent('interrupted', {}); responding = false; dropping = true; carry.reset() }
      if (c.turnComplete) finishTurn(dropping ? 'cancelled' : 'completed')
    })
    // The stopped answer ends with its own turnComplete; if that never comes,
    // the next question must not be dropped with it.
    const newTurn = () => { if (dropping && Date.now() - cancelledAt > 2000) dropping = false }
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
      get busy() { return responding || !!thinking },
      append(int16) {
        if (!int16.length || closed) return
        if (!inActivity) { inActivity = true; heard = ''; newTurn(); send({realtimeInput: {activityStart: {}}}) }
        send({realtimeInput: {audio: {data: b64(int16), mimeType: 'audio/pcm;rate=16000'}}})
      },
      commit({speaker} = {}) {
        if (!inActivity) return
        inActivity = false
        if (speaker) send({clientContent: {turns: [{role: 'user', parts: [{text: `[Speaker: ${speaker}]`}]}], turnComplete: false}})
        send({realtimeInput: {activityEnd: {}}})
        think()
      },
      respond() {},
      // An activity can only be ended, and ending it asks for an answer: drop that.
      discard() { if (inActivity) { inActivity = false; send({realtimeInput: {activityEnd: {}}}); if (!responding) { dropping = true; cancelledAt = Date.now() } } },
      ask(text, {speaker} = {}) { newTurn(); send({clientContent: {turns: [{role: 'user', parts: [{text: speaker ? `${speaker}: ${text}` : text}]}], turnComplete: true}}); think() },
      cancel() {
        const was = responding || !!thinking
        if (!was) return false
        answered()
        responding = false; dropping = true; cancelledAt = Date.now(); carry.reset()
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
