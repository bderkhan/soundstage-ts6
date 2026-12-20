// OpenAI: Responses (default) or Chat Completions text streaming, key test,
// model list + classified catalog, batch transcription (WAV), the Realtime
// (GA) voice session description used by realtime.mjs, and "Realtime-mini
// speak": pipeline text-to-speech through a Realtime session, which replaces
// /v1/audio/speech's gpt-4o-mini-tts / tts-1* (shut down 2027-01-06).
// Bodies never carry `user`, `metadata` or `safety_identifier` fields.
import {bodyChunks, closeKind, fail, json, request, sse} from './endpoints.mjs'
import {openWithProbe, pcmFrom64} from './realtime.mjs'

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
  const body = {model, instructions: system, input: messages.map(m => ({role: roleOf(m.role), content: m.content})), stream: true, store: false, max_output_tokens: maxTokens}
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
  const body = {model, stream: true, ...(usageOption ? {stream_options: {include_usage: true}} : {}), max_tokens: maxTokens,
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
// POST /v1/audio/speech response_format pcm → 24 kHz s16le mono chunks
// (OpenAI-compatible servers, and OpenAI's legacy TTS models until retired).
export async function speech({t, key, model, voice, input, signal, onPcm, path = '/v1/audio/speech', headers = key ? auth(key) : {}}) {
  const response = await request(t, `${t.http}${path}`, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify({model, voice, input, response_format: 'pcm'}), signal})
  let odd = null
  try {
    for await (let chunk of bodyChunks(t, response, signal)) {
      if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null }
      if (chunk.length & 1) { odd = Buffer.from(chunk.subarray(chunk.length - 1)); chunk = chunk.subarray(0, chunk.length - 1) }
      if (chunk.length) onPcm(new Int16Array(Uint8Array.from(chunk).buffer), 24000)
    }
  } finally { response.release() }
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
// nothing accumulates in a server-side conversation. Billed per response.
export async function realtimeSpeaker({t, key, model, voice, signal, onEvent, url, headers}) {
  const ws = await openWithProbe(t, url ?? `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}`, {headers: headers ?? auth(key), signal}, () => models({t, key}), model)
  let closed = false, current = null, chars = 0
  const send = m => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(m)) }
  const close = () => { if (closed) return; closed = true; try { ws.close(1000) } catch {} }
  signal?.addEventListener('abort', close, {once: true})
  ws.addEventListener('close', event => { closed = true; current?.done(); onEvent?.('closed', closeKind(event.code)) })
  ws.addEventListener('message', ({data}) => {
    let e
    try { e = JSON.parse(String(data)) } catch { return }
    if (!current) return
    if ((e.type === 'response.output_audio.delta' || e.type === 'response.audio.delta') && typeof e.delta === 'string') current.onPcm(pcmFrom64(e.delta), 24000)
    else if (e.type === 'response.done' || (e.type === 'error' && !/cancel/i.test(String(e.error?.code ?? '')))) current.done()
  })
  send({type: 'session.update', session: {type: 'realtime', instructions: 'You are a text-to-speech voice. Read the user text aloud exactly as written, with natural prosody. Never add, answer or comment.', output_modalities: ['audio'],
    audio: {output: {format: {type: 'audio/pcm', rate: 24000}, ...(voice ? {voice} : {})}}}})
  // Pieces are spoken one at a time, in order.
  let chain = Promise.resolve()
  return {
    rate: 24000,
    get chars() { return chars },
    speak(text, onPcm, pieceSignal) {
      const run = () => new Promise(resolve => {
        if (closed || pieceSignal?.aborted) return resolve()
        chars += text.length
        const piece = {onPcm, done: () => { if (current === piece) current = null; pieceSignal?.removeEventListener('abort', stop); resolve() }}
        const stop = () => { if (current === piece) send({type: 'response.cancel'}); piece.done() }
        current = piece
        pieceSignal?.addEventListener('abort', stop, {once: true})
        send({type: 'response.create', response: {conversation: 'none', output_modalities: ['audio'], input: [{type: 'message', role: 'user', content: [{type: 'input_text', text}]}]}})
      })
      chain = chain.then(run)
      return chain
    },
    cancel() { if (current) { send({type: 'response.cancel'}); current.done() } },
    close,
    get closed() { return closed },
  }
}
