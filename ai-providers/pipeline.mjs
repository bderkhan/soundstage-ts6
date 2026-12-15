// Pipeline voice for any text model (Claude first): STT -> LLM -> TTS, with
// the same adapter shape as realtime.mjs. STT is ElevenLabs Scribe realtime
// (48 kHz, committed at TeamSpeak's end of speech) or a batch
// /audio/transcriptions WAV per utterance (OpenAI, OpenAI-compatible). The
// LLM reply streams into a sentence chunker that feeds TTS: ElevenLabs
// multi-context WebSocket (48 kHz) or /audio/speech PCM (24 kHz).
// Barge-in aborts the LLM request (its socket closes) and the TTS context.
import * as eleven from './elevenlabs.mjs'
import * as openai from './openai.mjs'
import * as compat from './compat.mjs'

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

export async function createPipeline({stt, llm, tts, system, maxTokens, signal, onAudio, onText, onEvent, accept}) {
  const life = new AbortController()
  const lifeSignal = signal ? AbortSignal.any([signal, life.signal]) : life.signal
  const history = []
  let closed = false, turn = null, turns = 0, sttSeconds = 0, ttsChars = 0, pending = null
  // STT
  let scribe = null, buffer = [], buffered = 0
  const rateIn = stt.kind === 'elevenlabs' ? 48000 : 24000
  if (stt.kind === 'elevenlabs') {
    scribe = await eleven.openScribe({t: stt.t, key: stt.key, model: stt.model, signal: lifeSignal, onTranscript: text => { const p = pending; pending = null; p?.(text) }, onEvent})
  }
  // TTS
  let ttsSocket = null
  const rateOut = tts.kind === 'elevenlabs' ? 48000 : 24000
  async function socketTts() {
    if (ttsSocket && !ttsSocket.closed) return ttsSocket
    ttsSocket = await eleven.openTts({t: tts.t, key: tts.key, voiceId: tts.voice, model: tts.model, signal: lifeSignal,
      onAudio: (pcm, rate, id) => { if (turn && turn.id === id && !turn.cancelled) { turn.audio = true; onAudio(pcm, rate); if (turn.flushed) settle(turn) } },
      onEvent: (kind, id) => { if (kind === 'contextDone' && turn?.id === id) finish(turn) }})
    return ttsSocket
  }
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
    const lib = stt.kind === 'compat' ? compat : openai
    return lib.transcribe({t: stt.t, key: stt.key, model: stt.model, pcm, rate: rateIn, signal: lifeSignal})
  }
  async function reply(text, speaker) {
    const t = turn = {id: `t${++turns}`, controller: new AbortController(), usage: null, audio: false, finished: false, cancelled: false}
    const turnSignal = AbortSignal.any([lifeSignal, t.controller.signal])
    history.push({role: 'user', content: speaker ? `${speaker}: ${text}` : text})
    while (history.length > HISTORY) history.shift()
    let said = ''
    const speakQueue = []
    let speaking = Promise.resolve()
    const tts24 = piece => {
      speaking = speaking.then(async () => {
        if (t.cancelled) return
        ttsChars += piece.length
        const lib = tts.kind === 'compat' ? compat : openai
        await lib.speech({t: tts.t, key: tts.key, model: tts.model, voice: tts.voice, input: piece, signal: turnSignal, onPcm: (pcm, rate) => { if (!t.cancelled) { t.audio = true; onAudio(pcm, rate) } }})
      })
      speakQueue.push(speaking)
    }
    const sock = tts.kind === 'elevenlabs' ? await socketTts() : null
    const chunks = chunker(piece => {
      if (t.cancelled) return
      if (sock) { ttsChars += piece.length; sock.speak(t.id, piece) } else tts24(piece)
    })
    try {
      const result = await llm.fn({t: llm.t, key: llm.key, model: llm.model, version: llm.version, api: llm.api, temperature: llm.temperature,
        system, messages: history, maxTokens, signal: turnSignal, onDelta: delta => { said += delta; onText(delta, false); chunks.push(delta) }})
      t.usage = result.usage
      chunks.end()
      if (said) { history.push({role: 'assistant', content: said}); onText(said, true) }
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
    get speaking() { return !!turn },
    append(int16) {
      if (!int16.length || closed) return
      sttSeconds += int16.length / rateIn
      if (scribe) return scribe.append(int16)
      if (buffered + int16.length > rateIn * MAX_BUFFER_S) return
      buffer.push(int16); buffered += int16.length
    },
    discard() { buffer = []; buffered = 0 },
    commit({speaker, respond = true} = {}) {
      void (async () => {
        let text
        try { text = (await transcript()).trim() } catch (error) { onEvent('error', error?.name === 'ProviderError' ? error.message : 'Speech recognition is unavailable.'); onEvent('done', {status: 'failed'}); return }
        if (closed) return
        onEvent('heard', {speaker, text})
        // Context only: remembered for the owner's next question, not answered.
        if (!respond) { if (text) { history.push({role: 'user', content: speaker ? `${speaker}: ${text}` : text}); while (history.length > HISTORY) history.shift() } return }
        if (!text || (accept && !accept(text, speaker))) { onEvent('done', {status: 'ignored'}); return }
        await reply(text, speaker)
      })()
    },
    ask(text, {speaker} = {}) { void reply(text, speaker) },
    cancel() {
      const t = turn
      if (!t) return false
      t.cancelled = true
      t.controller.abort()
      ttsSocket?.cancel(t.id)
      finish(t, 'cancelled')
      return true
    },
    close() {
      if (closed) return
      closed = true
      if (turn) { turn.cancelled = true; turn.controller.abort() }
      scribe?.close(); ttsSocket?.close()
      life.abort()
    },
    get closed() { return closed },
  }
}
