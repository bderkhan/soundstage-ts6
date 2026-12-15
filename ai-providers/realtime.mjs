// Speech-to-speech over the OpenAI Realtime (GA) protocol, used for OpenAI
// and xAI Grok Voice (OpenAI-compatible). Manual turns only: TeamSpeak's own
// talk edges decide when a turn ends, so audio is attributed to one speaker
// and nothing is answered unless the runtime commits it.
//
// Voice adapter shape (shared with elevenlabs.mjs and pipeline.mjs):
//   adapter.rateIn / rateOut          PCM sample rates (s16 mono)
//   adapter.append(int16)             caller's audio for the current turn
//   adapter.commit({speaker})         end the turn and ask for a reply
//   adapter.ask(text, {speaker})      a typed question, answered aloud
//   adapter.cancel({playedMs})        barge-in: stop and truncate the reply
//   adapter.close()                   close(1000); idempotent
// Callbacks: onAudio(int16, rate), onText(text, final), onEvent(kind, value)
// with kinds 'done' (reply finished), 'usage' {usd?, audioIn, audioOut, tokens},
// 'error' (fixed message), 'closed' (fixed kind or null).
import {ProviderError, closeKind, socket} from './endpoints.mjs'

const b64 = int16 => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64')
export const pcmFrom64 = text => { const raw = Buffer.from(text, 'base64'); return new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1))) }

export async function openWithProbe(t, url, options, probe) {
  try { return await socket(t, url, options) } catch (error) {
    // A refused WebSocket upgrade has no readable status: one models request
    // with the same key tells a bad key or a quota from an outage.
    if (options.signal?.aborted || !(error instanceof ProviderError) || error.kind !== 'down' || !probe) throw error
    await probe().catch(probeError => { if (probeError instanceof ProviderError && probeError.kind !== 'bad') throw probeError })
    throw error
  }
}

export async function createRealtime({t, desc, signal, onAudio, onText, onEvent}) {
  const ws = await openWithProbe(t, desc.url, {headers: desc.headers, signal}, desc.probe)
  let closed = false, responding = false, itemId = null, inSamples = 0, outSamples = 0, transcript = ''
  const send = message => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(message)) }
  const close = (code = 1000) => {
    if (closed) return
    closed = true
    try { ws.close(code) } catch {}
  }
  signal?.addEventListener('abort', () => close(), {once: true})
  ws.addEventListener('close', event => { const kind = closeKind(event.code); closed = true; onEvent('closed', kind) })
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
      case 'response.created': responding = true; transcript = ''; break
      case 'response.output_item.added': if (typeof event.item?.id === 'string') itemId = event.item.id; break
      case 'response.output_audio.delta': case 'response.audio.delta':
        if (responding && typeof event.delta === 'string') { const pcm = pcmFrom64(event.delta); outSamples += pcm.length; onAudio(pcm, desc.rateOut) }
        break
      case 'response.output_audio_transcript.delta': case 'response.audio_transcript.delta': case 'response.output_text.delta':
        if (typeof event.delta === 'string') { transcript += event.delta; onText(event.delta, false) }
        break
      case 'response.done': {
        const wasResponding = responding
        responding = false
        const u = event.response?.usage
        onEvent('usage', {audioIn: inSamples / desc.rateIn, audioOut: outSamples / desc.rateOut, tokens: u ? {
          audioIn: u.input_token_details?.audio_tokens ?? 0, textIn: u.input_token_details?.text_tokens ?? 0,
          audioOut: u.output_token_details?.audio_tokens ?? 0, textOut: u.output_token_details?.text_tokens ?? 0} : null})
        inSamples = outSamples = 0
        if (transcript) onText(transcript, true)
        if (wasResponding) onEvent('done', {status: event.response?.status ?? 'completed'})
        break
      }
      case 'error': {
        const code = String(event.error?.code ?? event.error?.type ?? '')
        // Cancelling with nothing to cancel is harmless; anything else is reported.
        if (/no_active_response|response_cancel_not_active|cancel/i.test(code)) break
        onEvent('error', new ProviderError(t.provider, /rate|quota|insufficient/i.test(code) ? 'rate' : /auth|key|permission/i.test(code) ? 'auth' : 'request').message)
        if (responding) { responding = false; onEvent('done', {status: 'failed'}) }
        break
      }
    }
  })
  send(desc.session)
  return {
    rateIn: desc.rateIn, rateOut: desc.rateOut,
    get speaking() { return responding },
    append(int16) {
      if (!int16.length) return
      inSamples += int16.length
      send({type: 'input_audio_buffer.append', audio: b64(int16)})
    },
    // respond:false keeps the turn as context only (Local Assistant hearing the channel).
    commit({speaker, respond = true} = {}) {
      if (speaker) send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: `[Speaker: ${speaker}]`}]}})
      send({type: 'input_audio_buffer.commit'})
      if (respond) send({type: 'response.create'})
    },
    discard() { send({type: 'input_audio_buffer.clear'}) },
    ask(text, {speaker} = {}) {
      send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: speaker ? `${speaker}: ${text}` : text}]}})
      send({type: 'response.create'})
    },
    cancel({playedMs = 0} = {}) {
      const wasResponding = responding
      responding = false
      send({type: 'response.cancel'})
      if (itemId) send({type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.max(0, Math.round(playedMs))})
      return wasResponding
    },
    close,
    get closed() { return closed },
  }
}
