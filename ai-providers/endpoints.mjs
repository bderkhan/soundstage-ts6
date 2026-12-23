// BYOK AI providers: endpoint policy and transport (main process only).
// Every provider request goes through here: fixed hosts for the built-in
// providers, a strict policy for custom OpenAI-compatible base URLs, no
// redirects (a key is never re-sent to another host), bounded waits, and
// fixed error messages (provider bodies are never surfaced or logged).
// Uses Node's built-in fetch and WebSocket (Electron 45 main = Node 24): no
// npm dependency, no system proxy, no Origin header.
import {isIP} from 'node:net'

export const NAMES = Object.freeze({openai: 'OpenAI', xai: 'xAI', elevenlabs: 'ElevenLabs', anthropic: 'Anthropic', google: 'Google', cartesia: 'Cartesia', spicyapi: 'SpicyAPI', compat: 'The custom endpoint'})
const HOSTS = Object.freeze({
  openai: ['api.openai.com'],
  // SpicyAPI (api.spicyapi.com): REST + the live-call socket (ticket only).
  spicyapi: ['api.spicyapi.com'],
  xai: ['api.x.ai'],
  anthropic: ['api.anthropic.com'],
  // Google AI Studio keys (Gemini Live BidiGenerateContent, models, voices).
  google: ['generativelanguage.googleapis.com'],
  cartesia: ['api.cartesia.ai'],
  // Default, US and EU data residency hosts (chosen per credential).
  elevenlabs: ['api.elevenlabs.io', 'api.us.elevenlabs.io', 'api.eu.residency.elevenlabs.io'],
})
export const ELEVEN_REGIONS = Object.freeze({default: 'api.elevenlabs.io', us: 'api.us.elevenlabs.io', eu: 'api.eu.residency.elevenlabs.io'})
const CONNECT_MS = 15000
const IDLE_MS = 45000
const MAX_JSON = 4 * 1024 * 1024

// Development/lab only: SOUNDSTAGE_AI_ENDPOINT_OVERRIDE=http://127.0.0.1:PORT
// sends the built-in providers to a loopback mock as /<provider>/<path>.
// Ignored in a packaged app and for anything but a loopback http origin.
let override = null
export function configureEndpoints({packaged, override: value} = {}) {
  override = null
  if (packaged !== false || typeof value !== 'string' || !value) return false
  let url
  try { url = new URL(value) } catch { return false }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.username || url.password || (url.pathname !== '/' && url.pathname !== '')) return false
  override = {http: `http://${url.host}`, ws: `ws://${url.host}`}
  return true
}

// Fixed, user-facing messages only. `kind` stays machine-readable for tests.
export class ProviderError extends Error {
  constructor(provider, kind, status) {
    const name = NAMES[provider] ?? 'The AI provider'
    const text = {
      auth: `${name} rejected the API key.`,
      rate: `${name} rate limit or quota reached.`,
      down: `${name} is unavailable.`,
      refused: `${name} refused the session.`,
      redirect: `${name} tried to redirect the request. Soundstage refused it, so your key was not sent elsewhere.`,
      policy: 'That endpoint address is not allowed. Use https, or http only for this computer or your local network, without a user name or password in it.',
      bad: `${name} sent an answer Soundstage could not use.`,
      request: `${name} refused the request. Check the model name and settings.`,
      notFound: `${name} does not offer that model or endpoint.`,
      declined: `${name} declined to say part of that reply, so it was skipped.`,
      silent: `${name} heard a question but didn't answer. If that keeps happening, try another voice model.`,
      // A content filter refused it (SpicyAPI: 422 moderation_blocked at
      // session create, content_blocked during a call). Not transient: the
      // same request is refused again.
      screened: `${name}'s content filter refused it.`,
      balance: `${name} says the account balance is too low.`,
      voice: `${name} doesn't have that voice for this model. Choose another voice.`,
    }[kind] ?? `${name} is unavailable.`
    super(text)
    this.name = 'ProviderError'
    this.provider = provider
    this.kind = kind
    if (status) this.status = status
  }
}
// What a refusal body may tell us, reduced to fixed-shape safe fields: a
// lower-case code word and an opaque id. Provider text is never kept.
const CODE_WORD = /^[a-z][a-z0-9_]{0,47}$/
const MODERATION_ID = /^[A-Za-z0-9_.:-]{1,128}$/
export function refusalFacts(body) {
  const e = body?.error && typeof body.error === 'object' ? body.error : null
  if (!e) return null
  const word = v => typeof v === 'string' && CODE_WORD.test(v) ? v : null
  const id = e.moderation_id ?? body.moderation_id
  return {type: word(e.type), code: word(e.code), moderationId: typeof id === 'string' && MODERATION_ID.test(id) ? id : null,
    // SpicyAPI 400: "Unknown voice \"X\" for <model>. Available: ..." (it has no code).
    badVoice: /^unknown voice\b/i.test(typeof e.message === 'string' ? e.message : '')}
}
export const fail = (provider, kind, status) => { throw new ProviderError(provider, kind, status) }

// API keys and bearer tokens never reach a log, an event or a chat message.
const KEYLIKE = [/\bsk-spicy-[A-Za-z0-9_-]{4,}/g, /\brts_[A-Za-z0-9_.~-]{4,}/g, /\bsession=[A-Za-z0-9_.~%-]{4,}/g, /\bsk-ant-[A-Za-z0-9_-]{8,}/g, /\bsk-[A-Za-z0-9_-]{16,}/g, /\bsk_car_[A-Za-z0-9_-]{8,}/g, /\bxai-[A-Za-z0-9_-]{16,}/g, /\bAIza[0-9A-Za-z_-]{20,}/g, /\bBearer\s+\S+/gi, /\b[0-9a-f]{32}\b/gi, /\bxi-api-key\S*/gi, /\b(?:x-goog-api-key|api-key)[:=]\s*\S+/gi]
export function redact(text) {
  let out = String(text ?? '')
  for (const pattern of KEYLIKE) out = out.replace(pattern, '[redacted]')
  return out
}

// Local and private-network hosts (http allowed there, with a warning in the UI).
export function isLocalHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const kind = isIP(host)
  if (kind === 4) {
    const [a, b] = host.split('.').map(Number)
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  if (kind === 6) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host)
  return false
}
function linkLocal(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(host) === 4) { const [a, b] = host.split('.').map(Number); return (a === 169 && b === 254) || a === 0 || a >= 224 }
  if (isIP(host) === 6) return /^fe[89ab][0-9a-f]:/.test(host) || host === '::' || host.startsWith('ff')
  return false
}

// A custom OpenAI-compatible base URL, normalized (no trailing slash), or a
// ProviderError('compat','policy'). https anywhere; http only for this
// computer and private networks; never credentials, fragments, odd schemes,
// link-local/metadata addresses, or more than 2048 characters.
export function customBase(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[\s\x00-\x1f\x7f]/.test(raw.trim())) fail('compat', 'policy')
  let url
  try { url = new URL(raw.trim()) } catch { fail('compat', 'policy') }
  if (url.username || url.password || url.hash || raw.includes('#') || url.search) fail('compat', 'policy')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) fail('compat', 'policy')
  if (!url.hostname || linkLocal(url.hostname)) fail('compat', 'policy')
  return url.href.replace(/\/+$/, '')
}

// A custom realtime WebSocket URL (OpenAI-Realtime or Gemini Live protocol:
// OpenRouter Realtime, Azure OpenAI, self-hosted), normalized, or a
// ProviderError('compat','policy'). wss anywhere; ws only for this computer
// and private networks; never credentials, fragments, link-local hosts or
// more than 2048 characters. A query (e.g. Azure's api-version) may stay;
// it must not carry a key (the key goes in the header or parameter the
// credential names, added at connect time only).
const KEY_PARAMS = /^(key|api[-_]?key|access[-_]?token|token|auth|authorization|secret|password)$/i
export function customRealtime(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[\s\x00-\x1f\x7f]/.test(raw.trim())) fail('compat', 'policy')
  let url
  try { url = new URL(raw.trim()) } catch { fail('compat', 'policy') }
  if (url.username || url.password || url.hash || raw.includes('#')) fail('compat', 'policy')
  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && isLocalHost(url.hostname))) fail('compat', 'policy')
  if (!url.hostname || linkLocal(url.hostname)) fail('compat', 'policy')
  for (const name of url.searchParams.keys()) if (KEY_PARAMS.test(name)) fail('compat', 'policy')
  return url.href
}

// Where a credential's requests go: {provider, http, ws, origins:Set}.
// Built-in providers use their fixed host; a custom endpoint its own base
// (plus its own realtime URL's origin, when one is set).
export function target(provider, {baseURL, region, realtimeURL} = {}) {
  if (provider === 'compat') {
    const base = customBase(baseURL)
    const u = new URL(base)
    const origins = new Set([u.origin, u.origin.replace(/^http/, 'ws')])
    let realtime = null
    if (realtimeURL) { realtime = customRealtime(realtimeURL); origins.add(new URL(realtime).origin) }
    return {provider, http: base, ws: base.replace(/^http/, 'ws'), realtime, origins}
  }
  const hosts = HOSTS[provider] ?? fail(provider, 'policy')
  const host = provider === 'elevenlabs' ? (ELEVEN_REGIONS[region] ?? hosts[0]) : hosts[0]
  if (override) return {provider, http: `${override.http}/${provider}`, ws: `${override.ws}/${provider}`, origins: new Set([override.http, override.ws])}
  return {provider, http: `https://${host}`, ws: `wss://${host}`, origins: new Set([`https://${host}`, `wss://${host}`])}
}
// Audio clips a provider answers with as a URL (SpicyAPI speech without
// streaming): only its own CDN host over https, default port, no userinfo,
// no fragment. Fetched without the key. Returns a request target bound to
// that one origin, with the checked `url`; else ProviderError 'bad'.
const CLIP_HOSTS = Object.freeze({spicyapi: ['cdn.spicyapi.com']})
export function clipURL(provider, raw) {
  const hosts = CLIP_HOSTS[provider] ?? fail(provider, 'policy')
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\x00-\x1f\x7f]/.test(raw)) fail(provider, 'bad')
  let u
  try { u = new URL(raw) } catch { fail(provider, 'bad') }
  if (u.username || u.password || u.hash) fail(provider, 'bad')
  const lab = override && u.origin === override.http && u.pathname.startsWith(`/${provider}-cdn/`)
  if (!lab && (u.protocol !== 'https:' || u.port || !hosts.includes(u.hostname.toLowerCase()))) fail(provider, 'bad')
  return {provider, url: u.href, origins: new Set([u.origin])}
}
// The final check before any socket: the URL's origin must be the target's.
function guard(t, url) {
  let u
  try { u = new URL(url) } catch { fail(t.provider, 'policy') }
  if (!t.origins.has(u.origin) || u.username || u.password) fail(t.provider, 'policy')
  return u
}

function statusError(provider, status, facts = null) {
  if (status === 401 || status === 403) return new ProviderError(provider, 'auth', status)
  if (status === 402 || facts?.code === 'payment_required') return new ProviderError(provider, 'balance', status)
  if (status === 429) return new ProviderError(provider, 'rate', status)
  if (status === 404) return new ProviderError(provider, 'notFound', status)
  if (status >= 500) return new ProviderError(provider, 'down', status)
  // A content-screening refusal (SpicyAPI 422 {type: moderation_blocked,
  // code: <category>, moderation_id}).
  if (status === 422 && (facts?.type === 'moderation_blocked' || facts?.moderationId)) {
    return Object.assign(new ProviderError(provider, 'screened', status), {category: facts.type === 'moderation_blocked' ? facts.code : null, moderationId: facts.moderationId})
  }
  if (facts?.badVoice) return new ProviderError(provider, 'voice', status)
  return Object.assign(new ProviderError(provider, 'request', status), facts?.code ? {code: facts.code} : {})
}
// The JSON error body of a refused request (bounded; never logged or shown).
async function refusalBody(response) {
  if (!/json/i.test(response.headers.get('content-type') ?? '')) return null
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks = []
  let size = 0
  const timer = setTimeout(() => reader.cancel().catch(() => {}), 3000)
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.length
      if (size > 16384) return null
      chunks.push(value)
    }
    return refusalFacts(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } catch { return null } finally { clearTimeout(timer); reader.cancel().catch(() => {}) }
}
// Anything thrown by fetch/WebSocket becomes a fixed ProviderError; an abort stays an abort.
function wrap(provider, error, signal) {
  if (signal?.aborted) return signal.reason instanceof Error ? signal.reason : Object.assign(new Error('Aborted'), {name: 'AbortError'})
  if (error instanceof ProviderError) return error
  const cause = String(error?.cause?.message ?? error?.message ?? '')
  if (/redirect/i.test(cause)) return new ProviderError(provider, 'redirect')
  return new ProviderError(provider, 'down')
}

// One HTTP request. `signal` aborts it at any time (the socket closes);
// the connect/headers phase is bounded by CONNECT_MS.
export async function request(t, url, {method = 'GET', headers = {}, body, signal, timeoutMs = CONNECT_MS} = {}) {
  guard(t, url)
  const local = new AbortController()
  const stop = () => local.abort(signal?.reason)
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, {once: true})
  const timer = setTimeout(() => local.abort(new ProviderError(t.provider, 'down')), timeoutMs)
  let response
  try {
    response = await fetch(url, {method, headers, body, signal: local.signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'})
  } catch (error) {
    signal?.removeEventListener('abort', stop)
    throw wrap(t.provider, error, signal)
  } finally { clearTimeout(timer) }
  if (!response.ok) {
    signal?.removeEventListener('abort', stop)
    const facts = [400, 402, 409, 422].includes(response.status) ? await refusalBody(response) : null
    await response.body?.cancel().catch(() => {})
    throw statusError(t.provider, response.status, facts)
  }
  // The caller reads the body; the abort hook stays until it is done.
  response.release = () => signal?.removeEventListener('abort', stop)
  response.controller = local
  return response
}

export async function json(t, url, options) {
  const response = await request(t, url, options)
  try {
    const text = await readAll(t, response, MAX_JSON, options?.signal)
    try { return JSON.parse(new TextDecoder().decode(text)) } catch { fail(t.provider, 'bad') }
  } finally { response.release() }
}

// Reads a body completely, bounded in size and idle time.
export async function readAll(t, response, max = MAX_JSON, signal) {
  const chunks = []
  let size = 0
  for await (const chunk of bodyChunks(t, response, signal)) {
    size += chunk.length
    if (size > max) { response.controller.abort(); fail(t.provider, 'bad') }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Body chunks with an idle timeout; abort closes the socket.
export async function* bodyChunks(t, response, signal) {
  const reader = response.body.getReader()
  let timer, finished = false
  const idle = () => { clearTimeout(timer); timer = setTimeout(() => response.controller.abort(new ProviderError(t.provider, 'down')), IDLE_MS) }
  try {
    for (;;) {
      idle()
      let step
      try { step = await reader.read() } catch (error) { throw wrap(t.provider, error, signal) }
      if (step.done) { finished = true; return }
      yield step.value
    }
  } finally {
    clearTimeout(timer)
    // Stopped early (abort, error, consumer gave up): close the socket now.
    if (!finished) { response.controller.abort(); reader.cancel().catch(() => {}) }
  }
}

// Server-sent events: yields {event, data} with data parsed as JSON when it
// is JSON ('[DONE]' stays a string). Unknown events are the caller's to skip.
export async function* sse(t, response, signal) {
  const decoder = new TextDecoder()
  let buffer = '', event = '', data = []
  try {
    for await (const chunk of bodyChunks(t, response, signal)) {
      buffer += decoder.decode(chunk, {stream: true})
      if (buffer.length > MAX_JSON) fail(t.provider, 'bad')
      let at
      while ((at = buffer.search(/\r?\n/)) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + (buffer[at] === '\r' ? 2 : 1))
        if (line === '') {
          if (data.length) {
            const text = data.join('\n')
            let value = text
            if (text !== '[DONE]') { try { value = JSON.parse(text) } catch { fail(t.provider, 'bad') } }
            yield {event: event || value?.type || 'message', data: value}
          }
          event = ''; data = []
        } else if (line.startsWith(':')) continue
        else if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
    }
  } finally { response.release() }
}

// A WebSocket with custom headers (Node's built-in client sends no Origin).
// Resolves once open; rejects with a fixed ProviderError otherwise.
export function socket(t, url, {headers = {}, signal, binary = false} = {}) {
  guard(t, url)
  return new Promise((resolve, reject) => {
    let ws
    try { ws = new WebSocket(url, {headers}) } catch (error) { return reject(wrap(t.provider, error, signal)) }
    ws.binaryType = 'arraybuffer'
    const timer = setTimeout(() => { done(new ProviderError(t.provider, 'down')); try { ws.close() } catch {} }, CONNECT_MS)
    const onAbort = () => { done(wrap(t.provider, null, signal)); try { ws.close(1000) } catch {} }
    let settled = false
    function done(error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error); else resolve(ws)
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, {once: true})
    ws.addEventListener('open', () => done())
    ws.addEventListener('error', () => done(new ProviderError(t.provider, 'down')))
    ws.addEventListener('close', event => done(event.code === 1008 ? new ProviderError(t.provider, 'refused') : new ProviderError(t.provider, 'down')))
    void binary
  })
}
// Close code → fixed error kind for an established session.
export function closeKind(code) {
  if (code === 1000 || code === 1005) return null
  if (code === 1008 || code === 4001 || code === 4003) return 'refused'
  if (code === 4029 || code === 1013) return 'rate'
  return 'down'
}
