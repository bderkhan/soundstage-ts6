// OpenAI: Responses (default) or Chat Completions text streaming, key test,
// model list, batch transcription (WAV) and speech (24 kHz PCM), and the
// Realtime (GA) voice session description used by realtime.mjs.
// Bodies never carry `user`, `metadata` or `safety_identifier` fields.
import {bodyChunks, fail, json, request, sse} from './endpoints.mjs'

export const auth = key => ({Authorization: `Bearer ${key}`})

export async function models({t, key, signal, path = '/v1/models', headers = auth(key)}) {
  const body = await json(t, `${t.http}${path}`, {headers, signal})
  const list = Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.map(m => typeof m?.id === 'string' ? m.id.slice(0, 128) : null).filter(Boolean).slice(0, 500)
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
export async function chat({t, key, model, system, messages, maxTokens, temperature, signal, onDelta, path = '/v1/chat/completions', headers = key ? auth(key) : {}}) {
  const body = {model, stream: true, stream_options: {include_usage: true}, max_tokens: maxTokens,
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
// POST /v1/audio/speech response_format pcm → 24 kHz s16le mono chunks.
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

// Realtime GA: 24 kHz PCM both ways, manual turns (turn_detection null).
export function realtime({t, key, model, voice, instructions}) {
  return {
    url: `${t.ws}/v1/realtime?model=${encodeURIComponent(model)}`,
    headers: auth(key),
    rateIn: 24000, rateOut: 24000,
    session: {type: 'session.update', session: {type: 'realtime', instructions, output_modalities: ['audio'],
      audio: {input: {format: {type: 'audio/pcm', rate: 24000}, turn_detection: null}, output: {format: {type: 'audio/pcm', rate: 24000}, voice}}}},
    probe: () => models({t, key}),
  }
}
