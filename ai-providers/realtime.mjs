// Speech-to-speech over the OpenAI Realtime (GA) protocol family: OpenAI,
// xAI Grok Voice, ElevenLabs Realtime, Azure OpenAI, OpenRouter Realtime and
// any custom wss:// endpoint that speaks it. Manual turns only
// (turn_detection null): TeamSpeak's own talk edges decide when a turn ends,
// so audio is attributed to one speaker, the provider never interrupts a
// reply by itself (the manual-turn equivalent of interrupt_response:false),
// and nothing is answered unless the runtime asks for it.
//
// Voice adapter shape (shared with gemini-live.mjs and pipeline.mjs):
//   adapter.rateIn / rateOut          PCM sample rates (s16 mono)
//   adapter.ready                     resolves once the session is configured
//   adapter.append(int16)             caller's audio for the current turn
//   adapter.commit({speaker, respond, group})  end the turn; respond:false
//                                     keeps it as context only (the runtime
//                                     may still call respond() later)
//   adapter.respond({group})          ask for a reply to what was committed
//   adapter.ask(text, {speaker, group}) a typed question, answered aloud
//   adapter.cancel({playedMs})        barge-in / stop: stop and truncate
//   adapter.setInstructions(text)     new instructions mid-session (0 gap)
//   adapter.close()                   close(1000); idempotent, no 'closed' retry
//   adapter.hears                     'transcript' when the provider reports
//                                     what it heard ('heard' events), else null
//   adapter.resume                    {kind, id} for a native resume, or null
// Callbacks: onAudio(int16, rate), onText(text, final), onEvent(kind, value)
// with kinds 'done' (reply finished), 'usage' {audioIn, audioOut, tokens,
// minutes}, 'heard' {text} (provider input transcription), 'resume'
// {kind, id}, 'error' (fixed message), 'closed' (fixed kind or null).
//
// desc (built per provider): {url, headers, rateIn, rateOut, model, session
// (the session.update message), update(instructions) -> message, transcribe
// (bool: session asks for input transcription), maxOutput (bool: the
// response cap field is accepted), resume ({kind:'xai', id}|null), probe,
// and optional: truncate:false (no conversation.item.truncate), quiet
// (RegExp of non-fatal error codes to ignore), autoTurns (the server takes
// turns by itself, e.g. spicy-live-2: commit ends the turn with a silence
// tail instead of commit + response.create, barge-in stops playback here).
// SpicyAPI extras: 'spicy.usage' {cost_usd} -> usage {usd}; after
// 'spicy.session_expired' the close reports 'down' (one fresh session).
import {ProviderError, closeKind, socket} from './endpoints.mjs'

const b64 = int16 => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64')
export const pcmFrom64 = text => { const raw = Buffer.from(text, 'base64'); return new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1))) }
// A group reply stays short: ~12 s of speech is ~240 audio tokens out (1 per
// 50 ms) plus its transcript; this hard cap sits above the spoken target.
export const GROUP_MAX_OUTPUT = 400
const READY_MS = 2500

// A refused WebSocket upgrade has no readable status: one models request
// with the same key tells a bad key or quota from an outage, and a model the
// key's own list does not offer from both (rolled back by the runtime).
export async function openWithProbe(t, url, options, probe, model) {
  try { return await socket(t, url, options) } catch (error) {
    if (options.signal?.aborted || !(error instanceof ProviderError) || error.kind !== 'down' || !probe) throw error
    let list = null
    try { list = await probe() } catch (probeError) { if (probeError instanceof ProviderError && probeError.kind !== 'bad') throw probeError }
    if (model && Array.isArray(list) && list.length && !list.some(m => (typeof m === 'string' ? m : m?.id) === model)) throw new ProviderError(t.provider, 'notFound')
    throw error
  }
}

const errorKind = code => /model|not[_ ]?found|unknown/i.test(code) ? 'notFound' : /rate|quota|insufficient|limit/i.test(code) ? 'rate' : /auth|key|permission|unauthori/i.test(code) ? 'auth' : 'request'

export async function createRealtime({t, desc, signal, onAudio, onText, onEvent}) {
  const ws = await openWithProbe(t, desc.url, {headers: desc.headers, signal}, desc.probe, desc.model)
  let closed = false, responding = false, pending = false, itemId = null, inSamples = 0, outSamples = 0, transcript = '', configured = false
  let conversationId = null, resumeChecked = false, seeded = false, expired = false
  const tags = [], items = new Map()
  // spicy-live-2 sends a reply's audio BEFORE its response.created, and with
  // a response_id one behind the reply's own (live: audio resp_1, then
  // created/done resp_2), so audio may start a reply by itself and ids can't
  // tell replies apart. A cancelled reply is muted until the user's next turn
  // (speech, a committed turn, a reply we ask for), never by id.
  let muted = false
  const begin = () => { if (!responding) { responding = true; pending = false; transcript = '' } }
  const send = message => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(message)) }
  // Native resume asked for but not confirmed: carry the conversation as text.
  const seedNow = () => { if (!seeded && desc.seedInstructions && desc.update) { seeded = true; send(desc.update(desc.seedInstructions)) } }
  let closedByUs = false
  const close = (code = 1000) => {
    if (closed) return
    closed = true; closedByUs = true
    try { ws.close(code) } catch {}
  }
  let settle
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(), READY_MS)
    settle = error => { clearTimeout(timer); settle = () => {}; if (error) reject(error); else resolve() }
    const done = () => settle()
  })
  ready.catch(() => {})
  signal?.addEventListener('abort', () => close(), {once: true})
  ws.addEventListener('close', event => {
    // The provider's time limit (not ours, not a Pause): one fresh session.
    const kind = expired && !closedByUs ? 'down' : closeKind(event.code)
    closed = true
    // Refused before the session was configured: a bad model, key or quota.
    settle(new ProviderError(t.provider, kind === 'refused' ? 'refused' : kind === 'rate' ? 'rate' : kind ? 'down' : 'request'))
    onEvent('closed', kind)
  })
  ws.addEventListener('message', ({data}) => {
    if (typeof data !== 'string') {
      // Binary transport (xAI): raw PCM at the output rate.
      const pcm = new Int16Array(data.slice(0, data.byteLength & ~1))
      if (responding && pcm.length) { outSamples += pcm.length; onAudio(pcm, desc.rateOut) }
      return
    }
    let event
    try { event = JSON.parse(data) } catch { return }
    switch (event?.type) {
      case 'session.created': case 'session.updated':
        if (event.type === 'session.updated' || !desc.session) { configured = true; settle() }
        break
      case 'conversation.created': {
        // xAI session resumption: the server-assigned id (30-minute window).
        const id = typeof event.conversation?.id === 'string' ? event.conversation.id.slice(0, 128) : null
        if (id && desc.resume !== undefined) {
          const resumed = !!desc.resume?.id && desc.resume.id === id
          conversationId = id
          if (desc.resume?.id) { resumeChecked = true; if (!resumed) seedNow() }
          onEvent('resume', {kind: 'xai', id, resumed})
        }
        break
      }
      case 'response.created': if (!muted) begin(); break
      case 'input_audio_buffer.speech_started': muted = false; break
      case 'response.output_item.added': if (typeof event.item?.id === 'string' && !muted) itemId = event.item.id; break
      case 'response.output_audio.delta': case 'response.audio.delta':
        if (!muted && typeof event.delta === 'string') { begin(); const pcm = pcmFrom64(event.delta); outSamples += pcm.length; onAudio(pcm, desc.rateOut) }
        break
      case 'response.output_audio_transcript.delta': case 'response.audio_transcript.delta': case 'response.output_text.delta':
        if (!muted && typeof event.delta === 'string') { transcript += event.delta; onText(event.delta, false) }
        break
      // spicy-live-2 sends the whole transcript once, with no deltas before it.
      case 'response.output_audio_transcript.done': case 'response.audio_transcript.done':
        if (!muted && !transcript && typeof event.transcript === 'string') { transcript = event.transcript.slice(0, 8000); onText(transcript, false) }
        break
      case 'input_audio_buffer.committed':
        muted = false
        // Which committed turn became which item (for its transcript below).
        if (typeof event.item_id === 'string' && tags.length) items.set(event.item_id, tags.shift())
        break
      case 'conversation.item.input_audio_transcription.completed': {
        // What the provider heard (its own transcription of the committed
        // turn), with the caller's tag for that turn.
        if (typeof event.transcript !== 'string') break
        // Engines that take turns themselves: a new user turn ends the mute
        // (spicy-live-2 doesn't always say speech_started first). Elsewhere a
        // late transcript of the earlier turn must not unmute a cancelled reply.
        if (desc.autoTurns) muted = false
        const known = items.has(event.item_id)
        const tag = known ? items.get(event.item_id) : tags.shift()
        items.delete(event.item_id)
        onEvent('heard', {text: event.transcript.slice(0, 4000), tag})
        break
      }
      case 'response.done': {
        // The end of a cancelled reply: finished on our side already.
        if (muted) { transcript = ''; break }
        const wasResponding = responding
        responding = false; pending = false
        const u = event.response?.usage
        onEvent('usage', {audioIn: inSamples / desc.rateIn, audioOut: outSamples / desc.rateOut, tokens: u ? {
          audioIn: u.input_token_details?.audio_tokens ?? 0, textIn: u.input_token_details?.text_tokens ?? 0,
          audioOut: u.output_token_details?.audio_tokens ?? 0, textOut: u.output_token_details?.text_tokens ?? 0} : null})
        inSamples = outSamples = 0
        if (transcript) onText(transcript, true)
        if (wasResponding) onEvent('done', {status: event.response?.status ?? 'completed'})
        break
      }
      case 'spicy.usage': {
        const usd = Number(event.cost_usd)
        if (Number.isFinite(usd) && usd >= 0 && usd < 100) onEvent('usage', {usd})
        break
      }
      case 'spicy.session_expired': expired = true; break
      case 'error': {
        const code = String(event.error?.code ?? event.error?.type ?? '')
        // Cancelling with nothing to cancel, or a reply already running, is harmless.
        if (/no_active_response|response_cancel_not_active|cancel|already_has_active_response/i.test(code)) break
        // Events this provider does not take (the session goes on).
        if (desc.quiet?.test(code)) break
        const error = new ProviderError(t.provider, errorKind(code))
        if (!configured) settle(error)
        onEvent('error', error.message)
        if (responding || pending) { responding = false; pending = false; onEvent('done', {status: 'failed'}) }
        break
      }
    }
  })
  if (desc.session) send(desc.session); else settle()
  const reply = group => {
    pending = true; muted = false
    send(group && desc.maxOutput ? {type: 'response.create', response: {max_output_tokens: GROUP_MAX_OUTPUT}} : {type: 'response.create'})
  }
  await ready
  if (desc.resume?.id && !resumeChecked) seedNow()
  // Server-side turns: ~0.8 s of silence after the speaker's last frame lets
  // its VAD end the turn (TeamSpeak sends nothing while nobody talks).
  const tail = () => {
    const chunk = Math.round(desc.rateIn / 10)
    for (let i = 0; i < 8; i++) send({type: 'input_audio_buffer.append', audio: b64(new Int16Array(chunk))})
  }
  return {
    rateIn: desc.rateIn, rateOut: desc.rateOut,
    ready: Promise.resolve(),
    hears: desc.transcribe ? 'transcript' : null,
    // A server that answers by itself can't keep speech as unanswered context.
    ...(desc.autoTurns ? {contextAudio: false} : {}),
    // Instructions fixed when the session opened (SpicyAPI): a new persona
    // needs a fresh session.
    fixedInstructions: !desc.update,
    get resume() { return conversationId ? {kind: 'xai', id: conversationId} : null },
    get speaking() { return responding },
    get busy() { return responding || pending },
    append(int16) {
      if (!int16.length) return
      inSamples += int16.length
      send({type: 'input_audio_buffer.append', audio: b64(int16)})
    },
    commit({speaker, respond = true, group = false, tag} = {}) {
      if (desc.autoTurns) {
        // Transcript lines still map to the asker; respond:false is not
        // possible here (the runtime gates by name on this PC instead).
        tags.push(tag ?? null); if (tags.length > 32) tags.shift()
        if (respond) tail()
        return
      }
      if (speaker) send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: `[Speaker: ${speaker}]`}]}})
      if (desc.transcribe) { tags.push(tag ?? null); if (tags.length > 32) tags.shift(); if (items.size > 64) items.delete(items.keys().next().value) }
      send({type: 'input_audio_buffer.commit'})
      if (respond) reply(group)
    },
    respond({group = false} = {}) { if (desc.autoTurns) return tail(); if (!responding && !pending) reply(group) },
    discard() { if (!desc.autoTurns) send({type: 'input_audio_buffer.clear'}) },
    ask(text, {speaker, group = false} = {}) {
      send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: speaker ? `${speaker}: ${text}` : text}]}})
      reply(group)
    },
    cancel({playedMs = 0} = {}) {
      const wasResponding = responding || pending
      // Everything of the stopped reply is dropped until the user's next turn
      // (see muted), also where the server ignores the cancel.
      if (wasResponding) muted = true
      responding = false; pending = false
      if (!desc.autoTurns) send({type: 'response.cancel'})
      if (itemId && desc.truncate !== false) send({type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.max(0, Math.round(playedMs))})
      return wasResponding
    },
    // A room note (1:1 <-> group) rides along with the instructions.
    setInstructions(text, note) { if (desc.update) send(desc.update(note ? `${text}\n${note}` : text)) },
    close,
    get closed() { return closed },
  }
}
