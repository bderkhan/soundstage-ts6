// OpenAI: Responses (default) or Chat Completions text streaming, key test,
// model list + classified catalog, batch transcription (WAV), the Realtime
// (GA) voice session description used by realtime.mjs, and "Realtime-mini
// speak": pipeline text-to-speech through a Realtime session, which replaces
// /v1/audio/speech's gpt-4o-mini-tts / tts-1* (shut down 2027-01-06).
// Bodies never carry `user`, `metadata` or `safety_identifier` fields.
import {ProviderError, closeKind, fail, json, request, sse} from './endpoints.mjs'
import {frames, pcmBody} from './pcm.mjs'
import {errorKind, openWithProbe, sessionRate} from './realtime.mjs'

export const auth = key => ({Authorization: `Bearer ${key}`})

export async function models({t, key, signal, path = '/v1/models', headers = auth(key)}) {
  return (await listed({t, key, signal, path, headers})).map(m => m.id)
}
// The raw list, ids plus shutdown_date where the provider reports one.
export async function listed({t, key, signal, path = '/v1/models', headers = auth(key)}) {
  const body = await json(t, `${t.http}${path}`, {headers, signal})
  const list = Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.filter(m => typeof m?.id === 'string').slice(0, 500).map(m => ({id: m.id.slice(0, 128), shutdown: shutdownDate(m.shutdown_date), raw: m}))
}
function shutdownDate(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return new Date(value * (value < 1e12 ? 1000 : 1)).toISOString().slice(0, 10)
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10)
  return undefined
}

// Retirements announced on OpenAI's deprecations page (checked 2026-12-14),
// shown even when /v1/models omits shutdown_date.
export const RETIRING = Object.freeze({
  'gpt-4o-mini-tts': '2027-01-06', 'tts-1': '2027-01-06', 'tts-1-hd': '2027-01-06',
  'gpt-4o': '2027-01-14', 'gpt-4o-mini': '2027-01-14',
  'gpt-realtime': '2027-01-20', 'gpt-realtime-mini': '2027-01-20', 'gpt-4o-realtime-preview': '2027-01-20', 'gpt-4o-mini-realtime-preview': '2027-01-20',
  'whisper-1': '2027-02-26', 'gpt-4o-transcribe': '2027-02-26', 'gpt-4o-mini-transcribe': '2027-02-26',
  'gpt-realtime-2': '2027-06-01', 'gpt-live-1': '2027-06-01',
})
const retiring = id => RETIRING[id] ?? Object.entries(RETIRING).find(([k]) => id.startsWith(`${k}-20`))?.[1]
// OpenAI's list has no capability field: classify by id. Anything that is
// not voice, speech or a chat model (embeddings, images, moderation, video,
// search) is left out; "Custom model ID…" covers misses.
export function classify(id) {
  if (/embed|moderation|dall-e|image|sora|video|search|computer-use|davinci|babbage|codex/i.test(id)) return null
  if (/^gpt-live/i.test(id)) return {kind: 'live', protocol: 'gpt-live', supported: false}
  if (/realtime/i.test(id)) return {kind: 'realtime', protocol: 'openai-realtime'}
  if (/transcribe|whisper/i.test(id)) return {kind: 'stt'}
  if (/tts/i.test(id)) return {kind: 'tts'}
  if (/audio/i.test(id)) return null
  if (/^(gpt-|o\d|chatgpt-)/i.test(id)) return {kind: 'text'}
  return null
}
export async function catalog({t, key, signal}) {
  const out = []
  for (const m of await listed({t, key, signal})) {
    const c = classify(m.id)
    if (!c) continue
    const shutdown = m.shutdown ?? retiring(m.id)
    out.push({id: m.id, ...c, ...(shutdown ? {shutdown} : {})})
  }
  return out
}

const roleOf = role => role === 'assistant' ? 'assistant' : 'user'

// POST /v1/responses with stream:true. onDelta(text) per output_text delta.
export async function responses({t, key, model, system, messages, maxTokens, temperature, signal, onDelta, headers = auth(key)}) {
  // No maxTokens (the default): the field is left out, so the model's own
  // maximum output applies (no Soundstage cap).
  const body = {model, instructions: system, input: messages.map(m => ({role: roleOf(m.role), content: m.content})), stream: true, store: false, ...(maxTokens > 0 ? {max_output_tokens: maxTokens} : {})}
  if (Number.isFinite(temperature)) body.temperature = temperature
  const response = await request(t, `${t.http}/v1/responses`, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream'}, body: JSON.stringify(body), signal})
  let text = '', usage = null
  for await (const {event, data} of sse(t, response, signal)) {
    if (event === 'response.output_text.delta' && typeof data?.delta === 'string') { text += data.delta; onDelta?.(data.delta) }
    else if (event === 'response.completed') { usage = data?.response?.usage ?? null; break }
    else if (event === 'response.failed' || event === 'error' || event === 'response.incomplete') {
      if (event === 'response.incomplete' && text) break
      fail(t.provider, data?.error?.code === 'rate_limit_exceeded' ? 'rate' : 'request')
    }
  }
  return {text, usage: {input: usage?.input_tokens ?? 0, output: usage?.output_tokens ?? 0}}
}

// POST {base}/v1/chat/completions (OpenAI, xAI legacy, OpenAI-compatible).
// usageOption:false leaves stream_options out (providers that always send
// usage in the final chunk, e.g. SpicyAPI, and may refuse unknown fields).
export async function chat({t, key, model, system, messages, maxTokens, temperature, signal, onDelta, path = '/v1/chat/completions', headers = key ? auth(key) : {}, usageOption = true}) {
  const body = {model, stream: true, ...(usageOption ? {stream_options: {include_usage: true}} : {}), ...(maxTokens > 0 ? {max_tokens: maxTokens} : {}),
    messages: [...(system ? [{role: 'system', content: system}] : []), ...messages.map(m => ({role: roleOf(m.role), content: m.content}))]}
  if (Number.isFinite(temperature)) body.temperature = temperature
  const response = await request(t, `${t.http}${path}`, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream'}, body: JSON.stringify(body), signal})
  let text = '', usage = null
  for await (const {data} of sse(t, response, signal)) {
    if (data === '[DONE]') break
    if (data?.error) fail(t.provider, 'request')
    const delta = data?.choices?.[0]?.delta?.content
    if (typeof delta === 'string' && delta) { text += delta; onDelta?.(delta) }
    if (data?.usage) usage = data.usage
  }
  return {text, usage: {input: usage?.prompt_tokens ?? 0, output: usage?.completion_tokens ?? 0}}
}

export const text = opts => opts.api === 'chat' ? chat(opts) : responses(opts)

// 16-bit mono PCM in a WAV header (for batch transcription endpoints).
export function wav(int16, rate) {
  const data = Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength), head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}
// POST /v1/audio/transcriptions (multipart WAV) → text.
export async function transcribe({t, key, model, pcm, rate, signal, path = '/v1/audio/transcriptions', headers = key ? auth(key) : {}}) {
  const form = new FormData()
  form.append('model', model)
  form.append('response_format', 'json')
  form.append('file', new Blob([wav(pcm, rate)], {type: 'audio/wav'}), 'speech.wav')
  const body = await json(t, `${t.http}${path}`, {method: 'POST', headers, body: form, signal, timeoutMs: 30000})
  return typeof body?.text === 'string' ? body.text.slice(0, 4000) : fail(t.provider, 'bad')
}
// POST /v1/audio/speech response_format pcm → s16le mono chunks, 24 kHz
// unless the server says otherwise or answers with a WAV (OpenAI-compatible
// servers, and OpenAI's legacy TTS models until retired).
export async function speech({t, key, model, voice, input, signal, onPcm, path = '/v1/audio/speech', headers = key ? auth(key) : {}}) {
  const response = await request(t, `${t.http}${path}`, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify({model, voice, input, response_format: 'pcm'}), signal})
  await pcmBody(t, response, {signal, onPcm})
}

// Realtime GA: 24 kHz PCM both ways, manual turns (turn_detection null),
// the provider's own transcription of each committed turn (group gating and
// transcript lines), instructions replaceable mid-session.
export function gaSession({instructions, voice, transcribeModel, model, rate = 24000}) {
  const input = {format: {type: 'audio/pcm', rate}, turn_detection: null}
  if (transcribeModel) input.transcription = {model: transcribeModel}
  return {type: 'session.update', session: {type: 'realtime', ...(model ? {model} : {}), instructions, output_modalities: ['audio'],
    audio: {input, output: {format: {type: 'audio/pcm', rate}, ...(voice ? {voice} : {})}}}}
}
export const gaUpdate = instructions => ({type: 'session.update', session: {type: 'realtime', instructions}})
export function realtime({t, key, model, voice, instructions, transcribeModel = 'gpt-transcribe'}) {
  return {
    url: `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}`,
    headers: auth(key), model,
    rateIn: 24000, rateOut: 24000,
    session: gaSession({instructions, voice, transcribeModel}),
    update: gaUpdate, transcribe: true, maxOutput: true,
    probe: () => models({t, key}),
  }
}

// "Realtime-mini speak": one Realtime session per pipeline, text in, audio
// out. Each piece is an out-of-band response (conversation "none"), so
// nothing accumulates in a server-side conversation and several may be made at
// once (response.create docs); the pipeline puts them in order. A server that
// refuses a second running response gets them one by one. Billed per response.
const SPEAK_PARALLEL = 3
// A piece without a single event for this long will not come.
const SPEAK_STALL_MS = 20000
export async function realtimeSpeaker({t, key, model, voice, signal, onEvent, url, headers}) {
  const ws = await openWithProbe(t, url ?? `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}`, {headers: headers ?? auth(key), signal}, () => models({t, key}), model)
  let closed = false, closedByUs = false, chars = 0, parallel = SPEAK_PARALLEL, rate = 24000, ids = 0
  // Pieces: waiting to be sent, sent (response.created comes back in order),
  // and running by response id.
  const queue = [], sent = [], running = new Map()
  const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
  const every = () => [...queue, ...sent, ...running.values()]
  const drop = error => { const list = every(); queue.length = sent.length = 0; running.clear(); for (const p of list) p.done(error) }
  const close = () => { if (closed) return; closed = closedByUs = true; try { ws.close(1000) } catch {} drop() }
  signal?.addEventListener('abort', close, {once: true})
  const pump = () => {
    while (!closed && queue.length && sent.length + running.size < parallel) {
      const p = queue.shift()
      sent.push(p)
      p.alive()
      send({type: 'response.create', event_id: p.id, response: {conversation: 'none', output_modalities: ['audio'], input: [{type: 'message', role: 'user', content: [{type: 'input_text', text: p.text}]}]}})
    }
  }
  const only = () => running.size === 1 ? running.values().next().value : null
  ws.addEventListener('close', event => { closed = true; if (!closedByUs) drop(new ProviderError(t.provider, 'down')); onEvent?.('closed', closeKind(event.code)) })
  ws.addEventListener('message', ({data}) => {
    let e
    try { e = JSON.parse(String(data)) } catch { return }
    switch (e?.type) {
      case 'session.updated': rate = sessionRate(e.session) ?? rate; break
      case 'response.created': {
        const p = sent.shift()
        if (!p) break
        p.response = e.response?.id; p.alive()
        running.set(p.response, p)
        if (p.over) send({type: 'response.cancel', response_id: p.response})
        break
      }
      case 'response.output_audio.delta': case 'response.audio.delta': {
        const p = running.get(e.response_id) ?? only()
        if (!p || p.over || typeof e.delta !== 'string') break
        p.alive()
        const pcm = p.carry.base64(e.delta)
        if (pcm.length) p.onPcm(pcm, rate)
        break
      }
      case 'response.done': {
        const p = running.get(e.response?.id) ?? only()
        if (!p) break
        running.delete(p.response)
        const why = e.response?.status_details?.error
        p.done(e.response?.status === 'failed' ? new ProviderError(t.provider, errorKind(String(why?.code ?? why?.type ?? ''))) : null)
        pump()
        break
      }
      case 'error': {
        const code = String(e.error?.code ?? e.error?.type ?? '')
        if (/cancel/i.test(code)) break
        // A refused response.create names our event; without a name it is the oldest one.
        const at = e.error?.event_id ? sent.findIndex(p => p.id === e.error.event_id) : 0
        const p = sent[at]
        if (!p) break
        sent.splice(at, 1)
        if (/already_has_active_response/i.test(code) && running.size + sent.length) { parallel = 1; queue.unshift(p); break }
        p.done(new ProviderError(t.provider, errorKind(code)))
        pump()
      }
    }
  })
  send({type: 'session.update', session: {type: 'realtime', instructions: 'You are a text-to-speech voice. Read the user text aloud exactly as written, with natural prosody. Never add, answer or comment.', output_modalities: ['audio'],
    audio: {output: {format: {type: 'audio/pcm', rate: 24000}, ...(voice ? {voice} : {})}}}})
  return {
    get rate() { return rate },
    get chars() { return chars },
    // Resolves when the piece is complete (or aborted); pieces may overlap.
    speak(text, onPcm, pieceSignal) {
      return new Promise((resolve, reject) => {
        if (pieceSignal?.aborted || closedByUs) return resolve()
        if (closed) return reject(new ProviderError(t.provider, 'down'))
        chars += text.length
        const stop = error => {
          const at = queue.indexOf(p)
          if (at >= 0) queue.splice(at, 1)
          else if (running.has(p.response)) send({type: 'response.cancel', response_id: p.response})
          p.done(error instanceof ProviderError ? error : null)
        }
        const p = {id: `say_${++ids}`, text, onPcm, carry: frames(), over: false, timer: null,
          alive() { clearTimeout(p.timer); if (!p.over) p.timer = setTimeout(() => stop(new ProviderError(t.provider, 'down')), SPEAK_STALL_MS) },
          done(error) { if (p.over) return; p.over = true; clearTimeout(p.timer); pieceSignal?.removeEventListener('abort', stop); if (error) reject(error); else resolve() }}
        pieceSignal?.addEventListener('abort', stop, {once: true})
        queue.push(p)
        pump()
      })
    },
    close,
    get closed() { return closed },
  }
}
