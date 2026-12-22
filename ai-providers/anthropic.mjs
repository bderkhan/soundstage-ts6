// Anthropic Claude: Messages streaming (SSE), key test and model list.
// anthropic-version is required; 2023-06-01 by default. Under 2026-10-21
// temperature/top_p/top_k are refused (400), so they are never sent there.
// Claude has no native audio: voice agents use pipeline.mjs (STT -> Claude -> TTS).
import {fail, json, request, sse} from './endpoints.mjs'

export const VERSIONS = Object.freeze(['2023-06-01', '2026-10-21'])
const headers = (key, version) => ({'x-api-key': key, 'anthropic-version': VERSIONS.includes(version) ? version : VERSIONS[0]})

export async function models({t, key, signal, version}) {
  const body = await json(t, `${t.http}/v1/models?limit=100`, {headers: headers(key, version), signal})
  const list = Array.isArray(body?.data) ? body.data : fail(t.provider, 'bad')
  return list.map(m => typeof m?.id === 'string' ? m.id.slice(0, 128) : null).filter(Boolean)
}

// max_tokens is required here. Without a user-set cap the model's own
// maximum is used: GET /v1/models/{id} reports it (`max_tokens`, Models API
// since 2026-03-18). Cached per model for this run; 32000 only when the
// Models API does not say.
const MAX_FALLBACK = 32000
const maxOf = new Map()
async function modelMax({t, key, model, signal, version}) {
  if (maxOf.has(model)) return maxOf.get(model)
  let max = null
  try {
    const m = await json(t, `${t.http}/v1/models/${encodeURIComponent(model)}`, {headers: headers(key, version), signal})
    if (Number.isInteger(m?.max_tokens) && m.max_tokens > 0) max = m.max_tokens
  } catch (error) { if (signal?.aborted) throw error }
  if (max) maxOf.set(model, max)
  return max ?? MAX_FALLBACK
}

export async function text({t, key, model, system, messages, maxTokens, temperature, signal, onDelta, version}) {
  if (!(maxTokens > 0)) maxTokens = await modelMax({t, key, model, signal, version})
  // Messages must alternate and start with the user.
  const turns = []
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user'
    if (!turns.length && role === 'assistant') continue
    if (turns.at(-1)?.role === role) turns.at(-1).content += '\n' + m.content
    else turns.push({role, content: m.content})
  }
  const body = {model, max_tokens: maxTokens, system, messages: turns, stream: true}
  const v = VERSIONS.includes(version) ? version : VERSIONS[0]
  if (v === '2023-06-01' && Number.isFinite(temperature)) body.temperature = Math.min(1, temperature)
  const response = await request(t, `${t.http}/v1/messages`, {method: 'POST', headers: {...headers(key, v), 'Content-Type': 'application/json', Accept: 'text/event-stream'}, body: JSON.stringify(body), signal})
  let out = '', input = 0, output = 0
  for await (const {event, data} of sse(t, response, signal)) {
    if (event === 'message_start') input = data?.message?.usage?.input_tokens ?? 0
    else if (event === 'content_block_delta' && data?.delta?.type === 'text_delta' && typeof data.delta.text === 'string') { out += data.delta.text; onDelta?.(data.delta.text) }
    else if (event === 'message_delta') output = data?.usage?.output_tokens ?? output
    else if (event === 'message_stop') break
    else if (event === 'error') fail(t.provider, /overloaded|api_error/.test(data?.error?.type ?? '') ? 'down' : data?.error?.type === 'rate_limit_error' ? 'rate' : 'request')
    // ping and unknown event types are ignored (new ones may appear without a version bump).
  }
  return {text: out, usage: {input, output}}
}
