// Pipeline voice for any text model (Claude first): STT -> LLM -> TTS, with
// the same adapter shape as realtime.mjs.
//   STT: ElevenLabs Scribe realtime (48 kHz, committed at TeamSpeak's end
//        of speech), or a batch WAV per utterance: OpenAI /audio/
//        transcriptions, Cartesia /stt (ink-whisper), any OpenAI-compatible
//        server (Groq whisper-large-v3-turbo, local whisper).
//   TTS: ElevenLabs multi-context WebSocket (48 kHz, eleven_v4_turbo),
//        OpenAI "Realtime-mini speak" (a Realtime session, 24 kHz; replaces
//        /audio/speech gpt-4o-mini-tts / tts-1*, shut down 2027-01-06),
//        Cartesia Sonic /tts/bytes (24 kHz), SpicyAPI /v1/audio/speech
//        (streamed 24 kHz PCM, or a decoded WAV clip for Spicy Voice 1),
//        or OpenAI-compatible /audio/speech (24 kHz).
// The LLM reply streams into a sentence chunker that feeds TTS. Barge-in
// aborts the LLM request (its socket closes) and the TTS piece/context.
// The conversation lives in the runtime (`history`, passed in), so Pause
// (which closes every socket here) keeps it.
import * as eleven from './elevenlabs.mjs'
import * as openai from './openai.mjs'
import * as compat from './compat.mjs'
import * as cartesia from './cartesia.mjs'
import * as spicyapi from './spicyapi.mjs'

const MAX_BUFFER_S = 15
const HISTORY = 12
// A sentence ends at . ! ? ; (or a newline) followed by space, or at 120 characters.
export function chunker(emit) {
  let buffer = ''
  return {
    push(text) {
      buffer += text
      for (;;) {
        const m = /[.!?;\n](\s|$)/.exec(buffer)
        const at = m && m.index + 1 < buffer.length ? m.index + 1 : buffer.length >= 120 ? (buffer.lastIndexOf(' ', 120) > 40 ? buffer.lastIndexOf(' ', 120) : 120) : -1
        if (at < 0) return
        const piece = buffer.slice(0, at).trim()
        buffer = buffer.slice(at)
        if (piece) emit(piece)
      }
    },
    end() { const piece = buffer.trim(); buffer = ''; if (piece) emit(piece) },
  }
}
// OpenAI TTS goes through Realtime unless an explicit legacy /audio/speech model is chosen.
const legacySpeech = model => /^(tts-|gpt-4o-mini-tts)/.test(model ?? '')

export async function createPipeline({stt, llm, tts, system, maxTokens, signal, onAudio, onText, onEvent, accept, history = []}) {
  const life = new AbortController()
  const lifeSignal = signal ? AbortSignal.any([signal, life.signal]) : life.signal
  let closed = false, turn = null, turns = 0, sttSeconds = 0, ttsChars = 0, pending = null, groupCap = null
  // STT
  let scribe = null, buffer = [], buffered = 0
  const rateIn = stt.kind === 'elevenlabs' ? 48000 : 24000
  if (stt.kind === 'elevenlabs') {
    scribe = await eleven.openScribe({t: stt.t, key: stt.key, model: stt.model, signal: lifeSignal, onTranscript: text => { const p = pending; pending = null; p?.(text) }, onEvent})
  }
  // TTS
  let ttsSocket = null, speaker = null
  const rateOut = tts.kind === 'elevenlabs' ? 48000 : 24000
  const realtimeSpeak = tts.kind === 'openai' && !legacySpeech(tts.model)
  async function socketTts() {
    if (ttsSocket && !ttsSocket.closed) return ttsSocket
    ttsSocket = await eleven.openTts({t: tts.t, key: tts.key, voiceId: tts.voice, model: tts.model, signal: lifeSignal,
      onAudio: (pcm, rate, id) => { if (turn && turn.id === id && !turn.cancelled) { turn.audio = true; onAudio(pcm, rate); if (turn.flushed) settle(turn) } },
      onEvent: (kind, id) => { if (kind === 'contextDone' && turn?.id === id) finish(turn) }})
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
  // After the last text is flushed, the reply is over at isFinal, or once its
  // context has been quiet for 900 ms.
  function settle(t) { clearTimeout(t.quiet); t.quiet = setTimeout(() => finish(t), 900) }
  function finish(t, status = 'completed') {
    if (turn !== t || t.finished) return
    t.finished = true
    clearTimeout(t.quiet)
    // close_context cancels on ElevenLabs: only once the reply is done (or for barge-in).
    if (ttsSocket && status === 'completed') ttsSocket.end(t.id)
    turn = null
    onEvent('usage', {tokens: t.usage, sttSeconds, ttsChars})
    sttSeconds = 0; ttsChars = 0
    onEvent('done', {status})
  }
  async function transcript() {
    if (scribe) {
      const text = new Promise(resolve => { pending = resolve; setTimeout(() => { if (pending === resolve) { pending = null; resolve('') } }, 8000) })
      scribe.commit()
      return text
    }
    if (!buffered) return ''
    const pcm = new Int16Array(buffered)
    let o = 0
    for (const b of buffer) { pcm.set(b, o); o += b.length }
    buffer = []; buffered = 0
    const lib = stt.kind === 'compat' ? compat : stt.kind === 'cartesia' ? cartesia : stt.kind === 'spicyapi' ? spicyapi : openai
    return lib.transcribe({t: stt.t, key: stt.key, model: stt.model, pcm, rate: rateIn, signal: lifeSignal})
  }
  const remember = entry => { history.push(entry); while (history.length > HISTORY) history.shift() }
  async function reply(text, speakerName, group = false) {
    const t = turn = {id: `t${++turns}`, controller: new AbortController(), usage: null, audio: false, finished: false, cancelled: false}
    const turnSignal = AbortSignal.any([lifeSignal, t.controller.signal])
    remember({role: 'user', content: speakerName ? `${speakerName}: ${text}` : text})
    let said = ''
    let speaking = Promise.resolve()
    const say24 = piece => {
      speaking = speaking.then(async () => {
        if (t.cancelled) return
        ttsChars += piece.length
        const onPcm = (pcm, rate) => { if (!t.cancelled) { t.audio = true; onAudio(pcm, rate) } }
        if (realtimeSpeak) await (await realtimeSpeaker()).speak(piece, onPcm, turnSignal)
        else {
          const lib = tts.kind === 'compat' ? compat : tts.kind === 'cartesia' ? cartesia : tts.kind === 'spicyapi' ? spicyapi : openai
          await lib.speech({t: tts.t, key: tts.key, model: tts.model, voice: tts.voice, input: piece, signal: turnSignal, onPcm})
        }
      })
    }
    const sock = tts.kind === 'elevenlabs' ? await socketTts() : null
    const chunks = chunker(piece => {
      if (t.cancelled) return
      if (sock) { ttsChars += piece.length; sock.speak(t.id, piece) } else say24(piece)
    })
    try {
      const result = await llm.fn({t: llm.t, key: llm.key, model: llm.model, version: llm.version, api: llm.api, temperature: llm.temperature,
        system, messages: history, maxTokens: group && groupCap ? Math.min(maxTokens, groupCap) : maxTokens, signal: turnSignal, onDelta: delta => { said += delta; onText(delta, false); chunks.push(delta) }})
      t.usage = result.usage
      chunks.end()
      if (said) { remember({role: 'assistant', content: said}); onText(said, true) }
      if (sock) { if (!said) finish(t); else { sock.flush(t.id); t.flushed = true; settle(t) } }
      else { await speaking; finish(t) }
    } catch (error) {
      if (t.cancelled || lifeSignal.aborted) return
      finish(t, 'failed')
      onEvent('error', error?.name === 'ProviderError' ? error.message : 'The AI provider is unavailable.')
    }
  }
  return {
    rateIn, rateOut,
    ready: Promise.resolve(),
    // The pipeline's own STT decides the wake word (accept()); context lines
    // for other speakers are kept as text.
    hears: 'transcript', contextAudio: true,
    get speaking() { return !!turn },
    get busy() { return !!turn },
    append(int16) {
      if (!int16.length || closed) return
      sttSeconds += int16.length / rateIn
      if (scribe) return scribe.append(int16)
      if (buffered + int16.length > rateIn * MAX_BUFFER_S) return
      buffer.push(int16); buffered += int16.length
    },
    discard() { buffer = []; buffered = 0 },
    commit({speaker: who, respond = true, group = false} = {}) {
      void (async () => {
        let text
        try { text = (await transcript()).trim() } catch (error) { onEvent('error', error?.name === 'ProviderError' ? error.message : 'Speech recognition is unavailable.'); onEvent('done', {status: 'failed'}); return }
        if (closed) return
        onEvent('heard', {speaker: who, text})
        // Context only: remembered for the owner's next question, not answered.
        if (!respond) { if (text) remember({role: 'user', content: who ? `${who}: ${text}` : text}); return }
        if (!text || (accept && !accept(text, who))) { if (text) remember({role: 'user', content: who ? `${who}: ${text}` : text}); onEvent('done', {status: 'ignored'}); return }
        await reply(text, who, group)
      })()
    },
    respond() {},
    ask(text, {speaker: who, group = false} = {}) { void reply(text, who, group) },
    cancel() {
      const t = turn
      if (!t) return false
      t.cancelled = true
      t.controller.abort()
      ttsSocket?.cancel(t.id)
      speaker?.cancel()
      finish(t, 'cancelled')
      return true
    },
    // The system prompt is read per reply: a change applies to the next one.
    setInstructions(text) { system = text },
    setGroupCap(tokens) { groupCap = tokens },
    close() {
      if (closed) return
      closed = true
      if (turn) { turn.cancelled = true; turn.controller.abort() }
      scribe?.close(); ttsSocket?.close(); speaker?.close()
      life.abort()
    },
    get closed() { return closed },
  }
}
