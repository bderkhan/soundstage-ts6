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
// Callbacks: onAudio(int16, rate) with the true rate of that chunk (never
// resampled here; rateOut is only the usual one), onText(text, final),
// onEvent(kind, value) with kinds 'done' (no more audio of this reply: status
// 'completed' whenever some was handed up and we did not cancel it, also when
// the server cut it short, so it is played out; else 'failed', 'cancelled' or
// 'ignored'), 'usage' {audioIn, audioOut, tokens,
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
// tail instead of commit + response.create, barge-in stops playback here),
// manual (sent when the server reports its own turn detection still on).
// SpicyAPI extras: 'spicy.usage' {cost_usd} -> usage {usd}; after
// 'spicy.session_expired' the close reports 'down' (one fresh session).
import {ProviderError, closeKind, socket} from './endpoints.mjs'
import {frames, looksJson, rateOf} from './pcm.mjs'

const b64 = int16 => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64')
// No output cap is sent (owner, 2026-12-21: "don't limit speech output"):
// a reply runs as long as the provider lets it. Length is the agent's
// Answers setting, in its instructions only.
const READY_MS = 2500
// A provider error that ends the call (the server closes right after it):
// the close reports this kind instead of a plain end.
//   screened  a content filter ended it (SpicyAPI content_blocked)
//   balance   the account ran out (SpicyAPI payment_required)
//   down      the provider's own service failed (moderation_unavailable,
//             upstream_unavailable): transient
const FATAL = [[/payment_required|insufficient_(balance|funds|quota)/i, 'balance'], [/content_blocked/i, 'screened'], [/moderation_unavailable|upstream_unavailable/i, 'down']]
const fatalKind = code => FATAL.find(([re]) => re.test(code))?.[1] ?? null
// A fatal error the server does not follow with a close: we close after this.
const FATAL_CLOSE_MS = 1500
// What one transcript may hold (display and context; never what is spoken).
const MAX_TRANSCRIPT = 100000
// A reply with no event for this long is over (it must not hold the floor).
const STALL_MS = 30000
// How long a cancelled reply may take to report its own end (spicy-live-1
// ignores the cancel and finishes sending it). The next reply's own
// response.created ends the wait sooner.
const CANCEL_MS = 3000
// Servers that take turns themselves (spicy-live-2), after a speaker's turn:
//  KEEP_MS   real-time silence keeps flowing until the server ends the turn
//            (speech_stopped / committed) or answers. A 0.8 s burst alone
//            sometimes left its VAD waiting (QA alpha.12 H1).
//  NUDGE_MS  no answer yet: 'unanswered' stage 1 (the runtime re-asks the
//            transcribed question as text, which spicy-live-2 answers;
//            response.create is accepted and ignored there).
//  SILENT_MS still none: stage 2 (the runtime opens a fresh session).
// While a reply is playing, the stage waits for it.
const KEEP_MS = 5000, NUDGE_MS = 8000, SILENT_MS = 15000
// How long after a reply's last audio (once its done came) the reply ends.
const DRAIN_MS = 1500
// The output rate the server says it uses (session.updated), or null.
export const sessionRate = session => rateOf(session?.audio?.output?.format?.rate)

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

export const errorKind = code => /blocked|content_(filter|policy)/i.test(code) ? 'declined' : /unavailable|overloaded|server_error/i.test(code) ? 'down' : /model|not[_ ]?found|unknown/i.test(code) ? 'notFound' : /\brate|quota|insufficient|limit|payment/i.test(code) ? 'rate' : /auth|key|permission|unauthori/i.test(code) ? 'auth' : 'request'

export async function createRealtime({t, desc, signal, onAudio, onText, onEvent}) {
  const ws = await openWithProbe(t, desc.url, {headers: desc.headers, signal}, desc.probe, desc.model)
  let closed = false, responding = false, pending = false, itemId = null, inSamples = 0, outSeconds = 0, transcript = '', configured = false
  let conversationId = null, resumeChecked = false, seeded = false, expired = false, fatal = null, fatalTimer
  let rateOut = desc.rateOut, spoke = false, itemSeconds = 0, stall, unanswered
  // autoTurns: the silence keeper and how much speech the last turn held.
  let keeper = null, keepUntil = 0, turnSamples = 0
  const stopKeeper = () => { clearInterval(keeper); keeper = null }
  // awaiting: a turn asked for an answer that hasn't started (the runtime
  // must not hang up or rotate then). reasked: 0 | 1 a re-ask is out | 2 one
  // reply came after it; a second one before anyone talks again is the slow
  // original AND the re-ask both answering: it is muted.
  let awaiting = false, reasked = 0
  const userTurn = () => { reasked = 0 }
  const carry = frames()
  const tags = [], items = new Map()
  // spicy-live-2 sends a reply's audio BEFORE its response.created, and with
  // a response_id one behind the reply's own (live: audio resp_1, then
  // created/done resp_2), so audio may start a reply by itself and ids can't
  // tell replies apart. A cancelled reply is muted until the user's next turn
  // (speech, a committed turn, a reply we ask for), never by id.
  let muted = false
  // Where replies are asked for one by one, a cancelled reply still ends with
  // its own response.done. Until then (CANCEL_MS at most) everything is its
  // tail, even after the next question: neither played nor taken for that
  // question's answer. {created: its response.created was seen, timer}
  let stale = null, created = false
  const settled = () => { clearTimeout(stale?.timer); stale = null }
  const dropped = () => muted || !!stale
  const alive = () => {
    clearTimeout(stall)
    if (responding || pending) stall = setTimeout(() => { if (closed) return; end('failed'); onEvent('error', new ProviderError(t.provider, 'down').message) }, STALL_MS)
  }
  const begin = () => { if (!responding) { responding = true; pending = false; transcript = ''; spoke = false; carry.reset(); clearTimeout(unanswered); stopKeeper(); awaiting = false; if (reasked === 1) reasked = 2 } alive() }
  // A new reply that would be the second answer to one re-asked question.
  const duplicate = () => { if (responding || reasked !== 2) return false; muted = true; reasked = 0; return true }
  // spicy-live-2 (autoTurns) often sends response.done BEFORE most of the
  // reply's audio (live: 9.5-12 s of audio after it, QA alpha.12 H1-b). Its
  // done only arms the end: the reply ends when no audio came for DRAIN_MS.
  // Ending at the done made that audio a new reply with no done of its own:
  // busy for STALL_MS (30 s), the room locked, the next questions unheard.
  let drain = null
  let drainedAt = 0
  const drained = () => { if (!drain) return; const {status} = drain; clearTimeout(drain.timer); drain = null; drainedAt = Date.now(); if (responding) end(status) }
  // Audio while it drains: still speaking, so nothing waits for an answer now.
  const holdDrain = () => { if (drain) { clearTimeout(drain.timer); drain.timer = setTimeout(drained, DRAIN_MS); clearTimeout(unanswered); stopKeeper(); awaiting = false } }
  // The reply is over: what was handed up is played out whatever the server calls it.
  const end = status => {
    if (drain) { clearTimeout(drain.timer); drain = null }
    responding = false; pending = false
    clearTimeout(stall); carry.reset()
    const played = spoke
    spoke = false
    onEvent('done', {status: played ? 'completed' : status})
  }
  const play = pcm => {
    if (!pcm.length) return
    spoke = true; outSeconds += pcm.length / rateOut; itemSeconds += pcm.length / rateOut
    onAudio(pcm, rateOut)
  }
  const send = message => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(message)) }
  // Native resume asked for but not confirmed: carry the conversation as text.
  const seedNow = () => { if (!seeded && desc.seedInstructions && desc.update) { seeded = true; send(desc.update(desc.seedInstructions)) } }
  let closedByUs = false
  const close = (code = 1000) => {
    if (closed) return
    closed = true; closedByUs = true
    clearTimeout(stall); clearTimeout(unanswered); clearTimeout(drain?.timer); drain = null; stopKeeper(); settled()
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
    // Why it ended: a fatal provider error first (the server closes 1000
    // right after content_blocked), then the provider's time limit (not ours,
    // not a Pause: one fresh session), then the close code.
    const kind = fatal && !closedByUs ? fatal : expired && !closedByUs ? 'down' : closeKind(event.code)
    closed = true
    clearTimeout(stall); clearTimeout(unanswered); clearTimeout(fatalTimer); clearTimeout(drain?.timer); drain = null; stopKeeper(); settled()
    // Closed before the session was configured: refused (bad model, key or
    // quota), else a dropped connection (transient; the runtime retries).
    settle(new ProviderError(t.provider, kind === 'refused' || kind === 'rate' || kind === 'screened' || kind === 'balance' ? kind : 'down'))
    // A clean close nobody asked for is not a normal end: 'dropped'.
    onEvent('closed', kind ?? (closedByUs ? null : 'dropped'))
  })
  ws.addEventListener('message', ({data}) => {
    let event
    if (typeof data !== 'string') {
      // Binary transport (xAI): raw PCM at the output rate. Some gateways send
      // their JSON events in binary frames.
      const raw = Buffer.from(data)
      if (looksJson(raw)) try { event = JSON.parse(raw.toString()) } catch {}
      if (!event) { if (!dropped()) { begin(); play(carry.pcm(raw)) } return }
    } else try { event = JSON.parse(data) } catch { return }
    switch (event?.type) {
      case 'session.created': case 'session.updated':
        // Its own turn detection would compete with ours for the same audio
        // (see spicyapi.mjs): switch it off, the next session.updated confirms.
        if (desc.manual && event.session?.turn_detection) { if (event.type === 'session.updated') send(desc.manual); break }
        if (event.type === 'session.updated' || !desc.session) {
          const rate = sessionRate(event.session)
          if (rate && rate !== rateOut) { rateOut = rate; carry.reset() }
          configured = true; settle()
        }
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
      case 'response.created':
        if (stale && !stale.created) { stale.created = true; break }
        if (stale) settled()
        // The next reply while the last one drains: one continuous reply on
        // our side (its audio may already be flowing), with its own transcript.
        // (The second answer to one re-asked question ends the first and is muted.)
        if (drain && !muted && reasked === 2) drained()
        if (drain && !muted) { clearTimeout(drain.timer); drain = null; transcript = ''; created = true; clearTimeout(unanswered); stopKeeper(); awaiting = false; if (reasked === 1) reasked = 2; alive(); break }
        duplicate()
        if (!muted) { created = true; begin() }
        break
      case 'input_audio_buffer.speech_started': muted = false; userTurn(); break
      // The server ended the turn: the silence keeper's job is done.
      case 'input_audio_buffer.speech_stopped': stopKeeper(); break
      case 'response.output_item.added': if (typeof event.item?.id === 'string' && !dropped()) { itemId = event.item.id; itemSeconds = 0 } break
      case 'response.output_audio.delta': case 'response.audio.delta':
        duplicate()
        if (!dropped() && typeof event.delta === 'string') {
          // More audio within 5 s of a reply that ended by draining (a gap in
          // its late audio, or the next reply's audio before its created):
          // it ends the same way, never waiting STALL_MS for a done.
          const tail = desc.autoTurns && !responding && Date.now() - drainedAt < 5000
          begin()
          if (tail && !drain) drain = {status: 'completed', timer: setTimeout(drained, DRAIN_MS)}
          else holdDrain()
          play(carry.base64(event.delta))
        }
        break
      // One audio part is over: the next starts on a whole sample.
      case 'response.output_audio.done': case 'response.audio.done': if (!dropped()) carry.reset(); break
      case 'response.output_audio_transcript.delta': case 'response.audio_transcript.delta': case 'response.output_text.delta':
        if (!dropped() && typeof event.delta === 'string') { alive(); transcript += event.delta; onText(event.delta, false) }
        break
      // spicy-live-2 sends the whole transcript once, with no deltas before it.
      case 'response.output_audio_transcript.done': case 'response.audio_transcript.done':
        if (!dropped() && !transcript && typeof event.transcript === 'string') { transcript = event.transcript.slice(0, MAX_TRANSCRIPT); onText(transcript, false) }
        break
      case 'input_audio_buffer.committed':
        muted = false
        stopKeeper()
        userTurn()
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
        // Billed whether or not it was cancelled.
        const u = event.response?.usage, status = event.response?.status ?? 'completed'
        onEvent('usage', {audioIn: inSamples / desc.rateIn, audioOut: outSeconds, tokens: u ? {
          audioIn: u.input_token_details?.audio_tokens ?? 0, textIn: u.input_token_details?.text_tokens ?? 0,
          audioOut: u.output_token_details?.audio_tokens ?? 0, textOut: u.output_token_details?.text_tokens ?? 0} : null})
        inSamples = outSeconds = 0
        // The end of a cancelled reply: finished on our side already.
        if (dropped()) { settled(); if (!pending) transcript = ''; break }
        if (transcript) onText(transcript, true)
        if (status === 'failed') onEvent('error', new ProviderError(t.provider, errorKind(String(event.response?.status_details?.error?.code ?? event.response?.status_details?.error?.type ?? ''))).message)
        if (responding && desc.autoTurns && status !== 'failed') {
          // Its transcript is final now; the next reply's starts empty.
          transcript = ''
          clearTimeout(drain?.timer); drain = {status, timer: setTimeout(drained, DRAIN_MS)}
        } else if (responding || (pending && status === 'failed')) end(status)
        else pending = false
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
        // (Some servers say so in the message only.)
        const said = `${code} ${event.error?.message ?? ''}`
        if (/no[_ ]active[_ ]response|cancel/i.test(said)) { settled(); break }
        if (/already[_ ]has[_ ](an[_ ])?active[_ ]response/i.test(said)) break
        // The provider's session time limit: the close that follows reconnects.
        if (configured && /expired|session_timeout/i.test(code)) { expired = true; break }
        // A call-ending error (content filter, balance, provider outage): the
        // runtime acts on the close, which reports this kind. No message here
        // (the old "declined to say part of that reply" was wrong: the call ended).
        const ends = fatalKind(code)
        if (ends) {
          // A refusal outranks an earlier outage report.
          if (ends !== 'down') fatal = ends; else fatal ??= ends
          if (!configured) settle(new ProviderError(t.provider, ends))
          // Only a filter or balance refusal ends the call on our side; a
          // provider outage ('down') is acted on only if the server closes.
          if (ends !== 'down' || !configured) {
            clearTimeout(fatalTimer)
            fatalTimer = setTimeout(() => { if (!closed) try { ws.close(4000) } catch {} }, FATAL_CLOSE_MS)
          }
          break
        }
        // The turn held no usable audio. An answer now would repeat the last
        // one: take the question back, quietly (a cough, a click).
        if (/commit/i.test(said)) {
          if (desc.transcribe && tags.length) onEvent('heard', {text: '', tag: tags.shift()})
          if (pending && !responding) {
            muted = true; settled(); stale = {created: false, timer: setTimeout(settled, CANCEL_MS)}
            send({type: 'response.cancel'})
            end('ignored')
          }
          break
        }
        // Events this provider does not take (the session goes on).
        if (desc.quiet?.test(code)) break
        const error = new ProviderError(t.provider, errorKind(code))
        if (!configured) settle(error)
        onEvent('error', error.message)
        // A refused question gets no answer; a running reply goes on to its response.done.
        if (pending && !responding) end('failed')
        break
      }
    }
  })
  if (desc.session) send(desc.session); else if (!desc.manual) settle()
  const reply = () => {
    pending = true; muted = false; created = false; spoke = false; itemId = null; reasked = 0
    alive()
    send({type: 'response.create'})
  }
  await ready
  if (desc.resume?.id && !resumeChecked) seedNow()
  // Server-side turns: ~0.8 s of silence after the speaker's last frame lets
  // its VAD end the turn (TeamSpeak sends nothing while nobody talks).
  const tail = () => {
    const chunk = Math.round(desc.rateIn / 10)
    for (let i = 0; i < 8; i++) send({type: 'input_audio_buffer.append', audio: b64(new Int16Array(chunk))})
    // Then real-time silence (100 ms every 100 ms) until the server ends the
    // turn or answers, at most KEEP_MS: like an open mic in a quiet room.
    if (!desc.autoTurns) return
    stopKeeper(); keepUntil = Date.now() + KEEP_MS
    keeper = setInterval(() => { if (closed || Date.now() > keepUntil) return stopKeeper(); send({type: 'input_audio_buffer.append', audio: b64(new Int16Array(chunk))}) }, 100)
  }
  // No answer after a turn: stage 1 at NUDGE_MS, stage 2 at SILENT_MS. A
  // reply that is still playing (an earlier question's) holds the stage.
  const arm = (stage, ms, speechMs) => {
    clearTimeout(unanswered)
    unanswered = setTimeout(() => {
      if (closed) return
      if (responding || pending) return arm(stage, 2000, speechMs)
      if (stage === 2) awaiting = false
      onEvent('unanswered', {stage, speechMs})
      if (stage === 1) arm(2, SILENT_MS - NUDGE_MS, speechMs)
    }, ms)
  }
  return {
    rateIn: desc.rateIn, get rateOut() { return rateOut },
    ready: Promise.resolve(),
    hears: desc.transcribe ? 'transcript' : null,
    // A server that answers by itself can't keep speech as unanswered context.
    ...(desc.autoTurns ? {contextAudio: false} : {}),
    // Instructions fixed when the session opened (SpicyAPI): a new persona
    // needs a fresh session.
    fixedInstructions: !desc.update,
    get resume() { return conversationId ? {kind: 'xai', id: conversationId} : null },
    // The call's own time limit in seconds (SpicyAPI max_seconds), or null.
    maxSeconds: desc.maxSeconds ?? null,
    get speaking() { return responding },
    get busy() { return responding || pending },
    // A question is waiting for its answer (server turns only).
    get awaiting() { return awaiting },
    append(int16) {
      if (!int16.length) return
      inSamples += int16.length; turnSamples += int16.length
      // Real speech again: it replaces the keeper's silence.
      stopKeeper()
      send({type: 'input_audio_buffer.append', audio: b64(int16)})
    },
    commit({speaker, respond = true, group = false, tag} = {}) {
      if (desc.autoTurns) {
        // Transcript lines still map to the asker; respond:false is not
        // possible here (the runtime gates by name on this PC instead).
        tags.push(tag ?? null); if (tags.length > 32) tags.shift()
        // A new spoken turn: its reply is a real answer, never a re-ask duplicate
        // (live spicy-live-2 sends no speech_started / committed).
        userTurn()
        if (respond) {
          const speechMs = Math.round(turnSamples * 1000 / desc.rateIn)
          turnSamples = 0
          tail()
          // A question already waiting keeps its clock: in a lively room new
          // turns every few seconds must not push the 8 s / 15 s stages away (QA H1-c).
          if (!awaiting) arm(1, NUDGE_MS, speechMs)
          awaiting = true
        }
        return
      }
      if (speaker) send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: `[Speaker: ${speaker}]`}]}})
      if (desc.transcribe) { tags.push(tag ?? null); if (tags.length > 32) tags.shift(); if (items.size > 64) items.delete(items.keys().next().value) }
      send({type: 'input_audio_buffer.commit'})
      if (respond) reply(group)
    },
    respond({group = false} = {}) { if (desc.autoTurns) return tail(); if (!responding && !pending) reply(group) },
    discard() { if (!desc.autoTurns) send({type: 'input_audio_buffer.clear'}) },
    // autoTurns recovery: ask a question that went unanswered again, as text
    // (spicy-live-2 answers a user text item; response.create is ignored
    // there). Not a pending reply: stage 2 still follows if nothing comes.
    reask(text, speaker) {
      if (!desc.autoTurns || closed || typeof text !== 'string' || !text.trim()) return false
      muted = false
      send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: speaker ? `${speaker}: ${text}` : text}]}})
      // On a fresh call (stage 2) nothing waits yet: start the clock, so a
      // deaf fresh call still reaches stage 2 and, in the end, Offline.
      reasked = 1; if (!awaiting) arm(1, NUDGE_MS, 0); awaiting = true
      return true
    },
    ask(text, {speaker, group = false} = {}) {
      send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: speaker ? `${speaker}: ${text}` : text}]}})
      reply(group)
    },
    cancel({playedMs = 0} = {}) {
      const wasResponding = responding || pending
      // Everything of the stopped reply is dropped until the user's next turn
      // (see muted), also where the server ignores the cancel.
      if (wasResponding) {
        muted = true
        if (!desc.autoTurns) { settled(); stale = {created, timer: setTimeout(settled, CANCEL_MS)} }
      }
      responding = false; pending = false; spoke = false; clearTimeout(drain?.timer); drain = null
      clearTimeout(stall); clearTimeout(unanswered); awaiting = false; carry.reset()
      if (!desc.autoTurns) send({type: 'response.cancel'})
      // Past its own length the server refuses the cut (nothing to cut then).
      if (itemId && desc.truncate !== false && playedMs < itemSeconds * 1000) send({type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.max(0, Math.round(playedMs))})
      itemId = null
      return wasResponding
    },
    // A room note (1:1 <-> group) rides along with the instructions.
    setInstructions(text, note) { if (desc.update) send(desc.update(note ? `${text}\n${note}` : text)) },
    close,
    get closed() { return closed },
  }
}
