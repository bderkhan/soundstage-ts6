// Pipeline voice for any text model (Claude first): STT -> LLM -> TTS, with
// the same adapter shape as realtime.mjs.
//   STT: ElevenLabs Scribe realtime (48 kHz, committed at TeamSpeak's end
//        of speech), or a batch WAV per utterance: OpenAI /audio/
//        transcriptions, Cartesia /stt (ink-whisper), any OpenAI-compatible
//        server (Groq whisper-large-v3-turbo, local whisper).
//   TTS: ElevenLabs multi-context WebSocket (48 kHz, eleven_v4_turbo),
//        OpenAI "Realtime-mini speak" (a Realtime session, 24 kHz; replaces
//        /audio/speech gpt-4o-mini-tts / tts-1*, shut down 2027-01-06),
//        Cartesia Sonic /tts/bytes (48 kHz), SpicyAPI /v1/audio/speech
//        (streamed 24 kHz PCM, or a decoded WAV clip for Spicy Voice 1),
//        or OpenAI-compatible /audio/speech (24 kHz unless it says otherwise).
// The LLM reply streams into a sentence chunker that feeds TTS; the next
// sentences are made while the current one arrives (speechLine). Barge-in
// aborts the LLM request (its socket closes) and every TTS piece/context.
// Replies never overlap: a question asked during one is answered after it.
// The conversation lives in the runtime (`history`, passed in), so Pause
// (which closes every socket here) keeps it.
import * as eleven from './elevenlabs.mjs'
import * as openai from './openai.mjs'
import * as compat from './compat.mjs'
import * as cartesia from './cartesia.mjs'
import * as spicyapi from './spicyapi.mjs'
import {ProviderError} from './endpoints.mjs'
import {edgeTrim} from './pcm.mjs'

const MAX_BUFFER_S = 60
// A memory bound only (about a 3-hour conversation); the text model gets all
// of it. A refused request trims it (see remember/ask below).
const HISTORY_MAX = 2000
// Sentences asked for while an earlier one is still arriving (SpicyAPI: 0.7 s
// to the first sound of each, so one after the other leaves holes).
const AHEAD = 2
// Nobody speaks more characters a second: less audio than that is not all of it.
const FASTEST = 25
// Where the reply is cut into spoken pieces. Each is its own clip with its own
// intonation, so cuts belong at sentence ends: short sentences stay together
// and a long one is only split when it runs away. The first piece may end at a
// clause, so that the voice starts soon.
const FIRST_MIN = 12, FIRST_CLAUSE = 40, NEXT_MIN = 60, FIRST_MAX = 120, NEXT_MAX = 260
const SENTENCE = /[.!?;\u2026]+["'\u201d\u2019)\]*_]*(?=\s)|[\u3002\uff01\uff1f]|\n/g, CLAUSE = /[,:\u2013\u2014](?=\s)|[\uff0c\u3001]/g
const ABBREVIATION = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|approx|No|e\.g|i\.e|[A-Z])\.$|\n\s*\d{1,2}\.$/
// Never inside a [stage direction] for the voice.
const OPEN_TAG = /\[[^\]]{0,60}$/
export function chunker(emit) {
  let buffer = '', first = true
  const ends = (mark, min, max = Infinity) => [...buffer.matchAll(mark)].map(m => m.index + m[0].length).filter(at => at <= max && buffer.slice(0, at).trim().length >= min && !ABBREVIATION.test(buffer.slice(0, at)) && !OPEN_TAG.test(buffer.slice(0, at)))
  function cut() {
    const max = first ? FIRST_MAX : NEXT_MAX
    const at = ends(SENTENCE, first ? FIRST_MIN : NEXT_MIN, max)[0] ?? (first ? ends(CLAUSE, FIRST_CLAUSE, max)[0] : undefined)
    if (at || buffer.length < max) return at
    // Too long: the last sentence end (however short), clause or word before the limit.
    const word = buffer.lastIndexOf(' ', max)
    return ends(SENTENCE, 1, max).at(-1) ?? ends(CLAUSE, FIRST_CLAUSE, max).at(-1) ?? (word > FIRST_CLAUSE ? word : max)
  }
  const say = piece => { piece = piece.trim(); if (/[\p{L}\p{N}]/u.test(piece)) { first = false; emit(piece) } }
  return {
    push(text) {
      buffer += text
      for (let at; (at = cut());) { const piece = buffer.slice(0, at); buffer = buffer.slice(at); say(piece) }
    },
    end() { const piece = buffer; buffer = ''; say(piece) },
  }
}
// The spoken pieces of one reply: made up to `limit.n` at a time, handed up
// strictly in order with nothing between them. The front piece goes straight
// through; later ones wait complete or half-made until it is done.
//   make(text, onPcm) -> promise    emit(pcm, rate)    skipped(error)
// A server may keep the answer open long after its last sound (SpicyAPI: 0.35
// to 3.5 s, no end marker). A piece that came to rest (all of the text's worth
// of audio, then silence, then nothing for REST_MS; its longest gap between
// two chunks was 0.2 s) no longer holds up the next request, and is over once
// what was handed up is about to run out.
// A piece that failed before it was heard is asked for once more. A server
// that takes fewer requests at once (429) gets fewer. One it declines to say
// (422, content screening) is left out; any other failure ends the reply.
// With RESERVE_MS of speech in hand no further piece is asked for yet: players
// hold a limited queue, and a stop would throw paid speech away.
const RESERVE_MS = 6000, TYPICAL = 15   // characters spoken per second
const REST_MS = 300, REST_QUIET = 0.06, RUN_OUT_MS = 250
export function speechLine({make, emit, limit, skipped}) {
  const line = []
  let over = false, ended = false, busy = 0, until = 0, timer, finish
  const finished = new Promise(resolve => { finish = error => { if (over) return; over = true; clearTimeout(timer); line.length = 0; resolve(error ?? null) } })
  const say = (p, pcm, rate) => {
    p.heard = true
    until = Math.max(until, performance.now()) + pcm.length / rate * 1000
    emit(pcm, rate)
  }
  const free = p => { if (p.busy) { p.busy = false; busy-- } }
  const atRest = p => p.seconds >= p.text.length / FASTEST && p.trim.quiet >= REST_QUIET && performance.now() - p.last >= REST_MS
  function start(p) {
    Object.assign(p, {state: 'busy', busy: true, pcm: [], seconds: 0, last: 0})
    p.trim = edgeTrim((pcm, rate) => { if (line[0] === p && !p.pcm.length) say(p, pcm, rate); else p.pcm.push([pcm, rate]) })
    busy++
    make(p.text, (pcm, rate) => {
      if (over || p.state !== 'busy') return
      p.seconds += pcm.length / rate; p.last = performance.now()
      p.trim.push(pcm, rate)
      watch()
    }).then(() => { p.state = 'done' }, error => {
      const kind = error?.kind
      if (over || p.state === 'done') return
      if (error?.status === 422) { p.state = 'done'; skipped(error); return }
      if (p.heard || (kind !== 'rate' && kind !== 'down' && kind !== 'bad')) return finish(error)
      if (kind === 'rate' && limit.n > 1) limit.n--
      else if (p.again) return finish(error)
      else p.again = true
      p.pcm = []; p.state = 'new'
    }).finally(() => { free(p); next() })
  }
  // Speech in hand: handed up and not yet played, waiting here, still being made.
  const reserve = () => {
    let ms = Math.max(0, until - performance.now())
    for (const p of line) {
      for (const [pcm, rate] of p.pcm) ms += pcm.length / rate * 1000
      if (p.busy) ms += Math.max(0, p.text.length / TYPICAL - p.seconds) * 1000
    }
    return ms
  }
  // Looks again when a piece may have come to rest (after that, only new audio
  // or the end of its answer changes anything), or the reserve has gone down.
  function watch() {
    if (timer || over) return
    const now = performance.now(), due = []
    for (const p of line) if (p.state === 'busy' && p.last && (p.busy || p === line[0])) due.push(p.busy ? p.last + REST_MS : Math.max(until - RUN_OUT_MS, p.last + REST_MS))
    if (busy < limit.n && line.slice(0, limit.n + 1).some(p => p.state === 'new')) due.push(now + Math.max(20, reserve() - RESERVE_MS))
    const at = Math.min(...due.filter(x => x > now))
    if (at < Infinity) timer = setTimeout(() => { timer = null; next() }, Math.ceil(at - now) + 1)
  }
  function next() {
    while (!over && line.length) {
      const p = line[0]
      while (!over && p.state !== 'new' && p.pcm.length) say(p, ...p.pcm.shift())
      if (!over && p.state === 'busy' && atRest(p) && until - performance.now() <= RUN_OUT_MS) p.state = 'done'
      if (over || p.state !== 'done') break
      free(p)
      line.shift()
    }
    if (over) return
    if (!line.length && ended) return finish()
    for (const p of line) if (p.state === 'busy' && p.busy && atRest(p)) free(p)
    for (const p of line.slice(0, limit.n + 1)) if (p.state === 'new' && busy < limit.n && reserve() < RESERVE_MS) start(p)
    watch()
  }
  return {
    say(text) { if (!over) { line.push({text, state: 'new', pcm: [], heard: false, again: false}); next() } },
    // Resolves to null, or to the error that ended the reply.
    end() { ended = true; next(); return finished },
    stop: () => finish(),
    finished,
  }
}
// OpenAI TTS goes through Realtime unless an explicit legacy /audio/speech model is chosen.
const legacySpeech = model => /^(tts-|gpt-4o-mini-tts)/.test(model ?? '')

export async function createPipeline({stt, llm, tts, system, maxTokens, signal, onAudio, onText, onEvent, accept, history = []}) {
  const life = new AbortController()
  const lifeSignal = signal ? AbortSignal.any([signal, life.signal]) : life.signal
  let closed = false, turn = null, turns = 0, sttSeconds = 0, ttsChars = 0
  // Replies waiting for the running one; cancel() drops them (epoch).
  // hearing: questions still with the speech-to-text; a cancel drops those too.
  let replies = Promise.resolve(), waiting = 0, epoch = 0, hearing = 0, asking = new AbortController(), fed = 0
  const message = error => error?.name === 'ProviderError' ? error.message : 'The AI provider is unavailable.'
  // STT
  let scribe = null, buffer = [], buffered = 0
  const transcripts = []   // commits waiting for their transcript, in order
  const rateIn = stt.kind === 'elevenlabs' ? 48000 : 24000
  if (stt.kind === 'elevenlabs') {
    scribe = await eleven.openScribe({t: stt.t, key: stt.key, model: stt.model, signal: lifeSignal, onTranscript: text => transcripts.shift()?.(text), onEvent})
  }
  // TTS
  let ttsSocket = null, speaker = null
  let rateOut = tts.kind === 'elevenlabs' ? 48000 : tts.kind === 'cartesia' ? cartesia.RATE : 24000
  const limit = {n: 1 + AHEAD}
  const play = (t, pcm, rate) => { t.seconds += pcm.length / rate; rateOut = rate; onAudio(pcm, rate) }
  const realtimeSpeak = tts.kind === 'openai' && !legacySpeech(tts.model)
  async function socketTts() {
    if (ttsSocket && !ttsSocket.closed) return ttsSocket
    ttsSocket = await eleven.openTts({t: tts.t, key: tts.key, voiceId: tts.voice, model: tts.model, signal: lifeSignal,
      onAudio: (pcm, rate, id) => { if (turn && turn.id === id && !turn.cancelled) { play(turn, pcm, rate); if (turn.flushed) settle(turn) } },
      onEvent: (kind, id) => {
        if (kind === 'contextDone' && turn?.id === id && turn.flushed) finish(turn)
        // Dropped mid-reply: nothing more will come. The next reply reconnects.
        if (kind === 'closed' && turn && !closed && !lifeSignal.aborted) { turn.failure ??= new ProviderError(tts.t.provider, 'down'); turn.controller.abort(); finish(turn) }
      }})
    return ttsSocket
  }
  async function realtimeSpeaker() {
    if (speaker && !speaker.closed) return speaker
    speaker = await openai.realtimeSpeaker({t: tts.t, key: tts.key, model: tts.model, voice: tts.voice, signal: lifeSignal})
    return speaker
  }
  // Fail early (summon/Play) if TTS can't open, not on the first reply.
  if (tts.kind === 'elevenlabs') await socketTts()
  else if (realtimeSpeak) await realtimeSpeaker()
  // After the last text is flushed, the reply is over at isFinal (the real
  // end), or once its context has been quiet for a while: 2.5 s when about
  // all of the text has been spoken, longer while the server still owes
  // audio, so a slow moment never cuts the reply off.
  function settle(t) { clearTimeout(t.quiet); t.quiet = setTimeout(() => finish(t), !t.seconds ? 8000 : t.seconds < t.chars / FASTEST ? 4000 : 2500) }
  function finish(t, status = 'completed') {
    if (turn !== t || t.finished) return
    if (t.failure && status === 'completed') status = 'failed'
    t.finished = true
    clearTimeout(t.quiet)
    // close_context cancels on ElevenLabs: only once the reply is done (or for barge-in).
    if (status !== 'cancelled') ttsSocket?.end(t.id)
    turn = null
    onEvent('usage', {tokens: t.usage, sttSeconds, ttsChars})
    sttSeconds = 0; ttsChars = 0
    // What was handed up is played out, also when the rest failed (see realtime.mjs).
    onEvent('done', {status: status === 'failed' && t.seconds ? 'completed' : status})
    if (t.failure) onEvent('error', message(t.failure))
    t.over()
  }
  async function transcript(stop) {
    if (scribe) {
      if (!fed) return ''
      fed = 0
      const text = new Promise(resolve => {
        transcripts.push(resolve)
        setTimeout(() => { const at = transcripts.indexOf(resolve); if (at >= 0) { transcripts.splice(at, 1); resolve('') } }, 8000)
      })
      scribe.commit()
      return text
    }
    if (!buffered) return ''
    const pcm = new Int16Array(buffered)
    let o = 0
    for (const b of buffer) { pcm.set(b, o); o += b.length }
    buffer = []; buffered = 0
    const lib = stt.kind === 'compat' ? compat : stt.kind === 'cartesia' ? cartesia : stt.kind === 'spicyapi' ? spicyapi : openai
    return lib.transcribe({t: stt.t, key: stt.key, model: stt.model, pcm, rate: rateIn, signal: AbortSignal.any([lifeSignal, stop])})
  }
  // The whole conversation goes to the text model; only a refusal (most
  // often a context window smaller than the talk so far) drops its older
  // half once, so the reply still comes.
  const remember = entry => { history.push(entry); while (history.length > HISTORY_MAX) history.shift() }
  const ask = opts => llm.fn({t: llm.t, key: llm.key, model: llm.model, version: llm.version, api: llm.api, temperature: llm.temperature, system, messages: history, maxTokens, ...opts})
  function reply(...question) {
    const asked = epoch
    waiting++
    replies = replies.then(() => {
      waiting--
      if (asked !== epoch || closed) return
      return new Promise(over => {
        turn = {id: `t${++turns}`, controller: new AbortController(), usage: null, seconds: 0, chars: 0, finished: false, cancelled: false, flushed: false, failure: null, line: null, over}
        void answer(turn, ...question)
      })
    })
  }
  async function answer(t, text, speakerName, group = false) {
    const turnSignal = AbortSignal.any([lifeSignal, t.controller.signal])
    const gone = () => t.cancelled || t.finished || lifeSignal.aborted
    remember({role: 'user', content: speakerName ? `${speakerName}: ${text}` : text})
    let said = '', sock = null
    const billed = piece => { ttsChars += piece.length; t.chars += piece.length }
    const make = async (piece, onPcm) => {
      if (realtimeSpeak) { const voice = await realtimeSpeaker(); if (gone()) return; billed(piece); return voice.speak(piece, onPcm, turnSignal) }
      billed(piece)
      const lib = tts.kind === 'compat' ? compat : tts.kind === 'cartesia' ? cartesia : tts.kind === 'spicyapi' ? spicyapi : openai
      return lib.speech({t: tts.t, key: tts.key, model: tts.model, voice: tts.voice, input: piece, signal: turnSignal, onPcm})
    }
    try {
      if (tts.kind === 'elevenlabs') sock = await socketTts()
      else {
        t.line = speechLine({make, limit, emit: (pcm, rate) => { if (!gone()) play(t, pcm, rate) },
          skipped: error => { t.failure ??= new ProviderError(error.provider, 'declined') }})
        // A voice that can't go on ends the text too.
        void t.line.finished.then(error => { if (error) { t.failure = error; t.controller.abort() } })
      }
      if (gone()) return
      const chunks = chunker(piece => {
        if (gone()) return
        if (sock) { billed(piece); sock.speak(t.id, piece) } else t.line.say(piece)
      })
      try {
        const opts = {signal: turnSignal, onDelta: delta => { if (gone()) return; said += delta; onText(delta, false); chunks.push(delta) }}
        let result
        try { result = await ask(opts) } catch (error) {
          if (gone() || said || error?.kind !== 'request' || history.length < 4) throw error
          history.splice(0, Math.floor((history.length - 1) / 2))
          result = await ask(opts)
        }
        t.usage = result.usage
        chunks.end()
      } catch (error) {
        if (gone()) return
        // The text broke off: the whole sentences so far are still spoken.
        t.failure ??= error
      }
      if (said) { remember({role: 'assistant', content: said}); onText(said, true) }
      if (sock) { if (!t.chars) finish(t); else { sock.flush(t.id); t.flushed = true; settle(t) } }
      else { await t.line.end(); finish(t) }
    } catch (error) {
      if (gone()) return
      t.failure ??= error
      finish(t, 'failed')
    }
  }
  return {
    rateIn, get rateOut() { return rateOut },
    ready: Promise.resolve(),
    // The pipeline's own STT decides the wake word (accept()); context lines
    // for other speakers are kept as text.
    hears: 'transcript', contextAudio: true,
    get speaking() { return !!turn },
    get busy() { return !!turn || waiting > 0 || hearing > 0 },
    append(int16) {
      if (!int16.length || closed) return
      if (!scribe && buffered + int16.length > rateIn * MAX_BUFFER_S) return
      sttSeconds += int16.length / rateIn
      if (scribe) { fed += int16.length; return scribe.append(int16) }
      buffer.push(int16); buffered += int16.length
    },
    discard() {
      buffer = []; buffered = 0
      // Scribe has no way to forget: commit what it has and drop the text.
      if (scribe && fed) transcript(asking.signal).catch(() => {})
    },
    // tag: the runtime's own turn (its floor), handed back to accept() so a
    // late transcript is judged for the speaker who said it.
    commit({speaker: who, respond = true, group = false, tag} = {}) {
      void (async () => {
        let text
        const asked = epoch, stop = respond ? asking.signal : life.signal
        if (respond) hearing++
        try { text = (await transcript(stop)).trim() } catch (error) {
          if (respond && asked !== epoch) return
          onEvent('error', error?.name === 'ProviderError' ? error.message : 'Speech recognition is unavailable.'); onEvent('done', {status: 'failed'}); return
        } finally { if (respond && asked === epoch) hearing-- }
        if (closed || (respond && asked !== epoch)) return
        onEvent('heard', {speaker: who, text})
        // Context only: remembered for the owner's next question, not answered.
        if (!respond) { if (text) remember({role: 'user', content: who ? `${who}: ${text}` : text}); return }
        if (!text || (accept && !accept(text, who, tag))) { if (text) remember({role: 'user', content: who ? `${who}: ${text}` : text}); onEvent('done', {status: 'ignored'}); return }
        reply(text, who, group)
      })()
    },
    respond() {},
    ask(text, {speaker: who, group = false} = {}) { reply(text, who, group) },
    cancel() {
      const t = turn
      epoch++
      const heard = hearing
      hearing = 0
      asking.abort(); asking = new AbortController()
      if (!t) { if (!waiting && !heard) return false; onEvent('done', {status: 'cancelled'}); return true }
      t.cancelled = true
      t.line?.stop()
      t.controller.abort()
      ttsSocket?.cancel(t.id)
      finish(t, 'cancelled')
      return true
    },
    // The system prompt is read per reply: a change applies to the next one.
    setInstructions(text) { system = text },
    close() {
      if (closed) return
      closed = true
      if (turn) { turn.cancelled = true; clearTimeout(turn.quiet); turn.line?.stop(); turn.controller.abort() }
      scribe?.close(); ttsSocket?.close(); speaker?.close()
      life.abort()
    },
    get closed() { return closed },
  }
}
