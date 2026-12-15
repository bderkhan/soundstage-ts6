// Server branding images: the host banner and the host button image a
// TeamSpeak server announces (virtualserver_hostbanner_gfx_url,
// virtualserver_hostbutton_gfx_url). Loading one reveals your IP address to
// that web host, so the default per server is Ask: connecting fetches
// nothing. The page offers "Load once" (load) or "Always for this server"
// (allow, stored as a salted HMAC of the server UID in
// <userData>/branding.json, written only then). forget takes it back.
// Hidden and never fetched while Streamer Mode hides banners.
//
// Fetch policy (main process only, every hop):
//   https: only, port 443 only, no userinfo, at most 2048 characters;
//   one DNS answer, checked and pinned for the connection: loopback,
//   private (RFC 1918), CGNAT 100.64/10, link-local (169.254/16, fe80::/10),
//   unique-local, multicast, reserved, documentation ranges and IPv4-mapped /
//   compatible / NAT64 / 6to4 / Teredo IPv6 forms are refused before any
//   socket is opened (IP literals likewise); a mixed answer is refused whole;
//   redirects (at most 3) are not followed automatically: each Location is
//   checked again from the start;
//   no cookies, Referer or Authorization; TLS 1.2+ with the default CAs;
//   Content-Length precheck and a streaming byte cap (banner 2 MB, button
//   256 KB), 8 s total and 5 s idle;
//   the bytes must be PNG, JPEG, WebP or GIF by magic (never SVG/HTML,
//   whatever the Content-Type), banner <= 4096 px, button <= 256 px a side;
//   the page gets a data:image/*;base64 URL, kept in memory for the session.
import {lookup as dnsLookup} from 'node:dns/promises'
import {createHmac, randomBytes} from 'node:crypto'
import {request as httpsRequest} from 'node:https'
import {BlockList, isIP} from 'node:net'
import {mkdir, open, readFile, rename, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {sniffImage} from './avatars.mjs'
import {serverIdentity} from './protocol-handler.mjs'

export const LIMITS = Object.freeze({banner: {maxBytes: 2 * 1024 * 1024, maxSide: 4096}, button: {maxBytes: 256 * 1024, maxSide: 256}})
const MAX_URL = 2048
const MAX_REDIRECTS = 3
const TOTAL_MS = 8000
const IDLE_MS = 5000
const MIN_REFRESH_MS = 60000
const FILE = 'branding.json'

export class BrandingRefused extends Error {
  constructor(reason) { super(reason); this.name = 'BrandingRefused'; this.reason = reason }
}

// Ranges no server banner may point at (checked on every DNS answer). Two
// lists: Node's BlockList matches an IPv4 address against IPv6 rules too
// (as ::ffff:a.b.c.d), so the IPv4-mapped rule would otherwise block every
// IPv4 address. IPv6 forms that embed IPv4 are refused as a whole.
export function strictBlockList() {
  const v4 = new BlockList(), v6 = new BlockList()
  for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4]]) v4.addSubnet(net, bits, 'ipv4')
  for (const [net, bits] of [['::', 128], ['::1', 128], ['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
    ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) v6.addSubnet(net, bits, 'ipv6')
  return {check: (address, family) => family === 'ipv4' ? v4.check(address, 'ipv4') : v6.check(address, 'ipv6')}
}
export const STRICT = Object.freeze({blockList: strictBlockList(), ports: Object.freeze([443]), ca: undefined, resolve: undefined})

// The IPv4 address embedded in an IPv4-mapped/compatible IPv6 address, if any.
function embeddedV4(address) {
  const m = /^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (m) return m[1]
  const hex = /^(?:::ffff:|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address)
  if (hex) { const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16); return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}` }
}
export function blocked(address, policy = STRICT) {
  const family = isIP(address)
  if (!family) return true
  if (family === 4) return policy.blockList.check(address, 'ipv4')
  const v4 = embeddedV4(address)
  if (v4 && policy.blockList.check(v4, 'ipv4')) return true
  return policy.blockList.check(address, 'ipv6')
}

// The address checks that need no network: scheme, credentials, port, length, IP literal.
export function checkURL(raw, policy = STRICT) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_URL || /[\s\p{Cc}]/u.test(raw)) throw new BrandingRefused('invalid')
  let url
  try { url = new URL(raw) } catch { throw new BrandingRefused('invalid') }
  if (url.protocol === 'http:') throw new BrandingRefused('insecure')
  if (url.protocol !== 'https:') throw new BrandingRefused('scheme')
  if (url.username || url.password) throw new BrandingRefused('credentials')
  const port = url.port ? +url.port : 443
  if (!policy.ports.includes(port)) throw new BrandingRefused('port')
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
  if (!host) throw new BrandingRefused('invalid')
  if (isIP(host) && blocked(host, policy)) throw new BrandingRefused('private-address')
  return {url, host, port}
}

// fetchImage(url, kind) with one policy. createGuard(STRICT) is the app's;
// any other policy exists for loopback test harnesses only.
export function createGuard(policy = STRICT) {
  const stats = {lookups: 0, refusedAnswers: 0, connects: 0, requests: 0}
  const resolve = policy.resolve ?? (host => dnsLookup(host, {all: true, verbatim: true}))
  // One answer, all of it checked, the first address pinned.
  function pinned(hostname, options, callback, refusal) {
    stats.lookups++
    Promise.resolve().then(() => resolve(hostname)).then(list => {
      const answers = (Array.isArray(list) ? list : [list]).map(a => typeof a === 'string' ? {address: a, family: isIP(a)} : a)
      if (!answers.length) throw Object.assign(new Error('no address'), {code: 'ENOTFOUND'})
      if (answers.some(a => blocked(a.address, policy))) { stats.refusedAnswers++; refusal.reason = 'private-address'; throw new BrandingRefused('private-address') }
      const first = answers[0]
      if (options?.all) callback(null, [{address: first.address, family: first.family}])
      else callback(null, first.address, first.family)
    }).catch(err => callback(err))
  }
  function once({url, host, port}, limit, signal) {
    return new Promise((resolve, reject) => {
      stats.requests++
      const refusal = {}
      const req = httpsRequest({protocol: 'https:', hostname: host, port, path: url.pathname + url.search, method: 'GET', agent: false,
        lookup: (h, o, cb) => pinned(h, o, cb, refusal), servername: isIP(host) ? undefined : host, minVersion: 'TLSv1.2', ca: policy.ca, signal,
        headers: {'User-Agent': 'Soundstage', Accept: 'image/png,image/jpeg,image/gif,image/webp', 'Accept-Encoding': 'identity'}})
      req.on('socket', socket => socket.once('connect', () => { stats.connects++ }))
      req.setTimeout(IDLE_MS, () => req.destroy(new BrandingRefused('timeout')))
      req.on('error', err => reject(refusal.reason ? new BrandingRefused(refusal.reason) : err))
      req.on('response', res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          const location = res.headers.location
          res.destroy()
          return resolve({redirect: typeof location === 'string' ? location : null})
        }
        if (res.statusCode !== 200) { res.destroy(); return reject(new BrandingRefused('status')) }
        const declared = Number(res.headers['content-length'])
        if (Number.isFinite(declared) && declared > limit.maxBytes) { res.destroy(); return reject(new BrandingRefused('too-large')) }
        const chunks = []
        let size = 0
        res.setTimeout?.(IDLE_MS, () => res.destroy(new BrandingRefused('timeout')))
        res.on('data', chunk => {
          size += chunk.length
          if (size > limit.maxBytes) { res.destroy(new BrandingRefused('too-large')); return }
          chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => resolve({bytes: new Uint8Array(Buffer.concat(chunks, size))}))
      })
      req.end()
    })
  }
  async function fetchImage(raw, kind, outer) {
    const limit = LIMITS[kind]
    if (!limit) throw new BrandingRefused('invalid')
    const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(TOTAL_MS)]) : AbortSignal.timeout(TOTAL_MS)
    let target = checkURL(raw, policy)
    for (let hop = 0; ; hop++) {
      let answer
      try { answer = await once(target, limit, signal) } catch (err) {
        if (err instanceof BrandingRefused) throw err
        if (signal.aborted) throw new BrandingRefused('timeout')
        throw new BrandingRefused('network')
      }
      if (answer.bytes) {
        const image = sniffImage(answer.bytes)
        if (!image) throw new BrandingRefused('not-an-image')
        if (!image.width || !image.height || image.width > limit.maxSide || image.height > limit.maxSide) throw new BrandingRefused('dimensions')
        return {url: `data:${image.mime};base64,${Buffer.from(answer.bytes).toString('base64')}`, mime: image.mime, width: image.width, height: image.height, size: answer.bytes.length}
      }
      if (!answer.redirect || hop >= MAX_REDIRECTS) throw new BrandingRefused('redirect')
      let next
      try { next = new URL(answer.redirect, target.url).href } catch { throw new BrandingRefused('redirect') }
      target = checkURL(next, policy)
    }
  }
  return {fetchImage, stats}
}

const REASONS = {insecure: 'Insecure banner blocked (http).', port: 'Blocked: only standard HTTPS (port 443) is loaded.', credentials: 'Blocked: the address carries credentials.',
  'private-address': 'Blocked: the address points into a private or local network.', redirect: 'Blocked: too many or unsafe redirects.', 'too-large': 'Blocked: the image is too large.',
  'not-an-image': 'Blocked: not a PNG, JPEG, WebP or GIF image.', dimensions: 'Blocked: the image is too large in pixels.', timeout: 'The image did not load in time.',
  status: 'The image could not be loaded.', network: 'The image could not be loaded.', scheme: 'Blocked: not a web address.', invalid: 'Blocked: not a valid address.'}

export function installBranding({win, page, session, userData, streamer}) {
  const file = join(userData, FILE)
  const guard = createGuard(STRICT)
  let scope, store
  async function readStore() {
    if (store) return store
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      if (raw?.v === 1 && /^[0-9a-f]{64}$/.test(raw.salt) && Array.isArray(raw.allow)) store = {salt: raw.salt, allow: raw.allow.filter(x => /^[0-9a-f]{64}$/.test(x)).slice(0, 1000)}
    } catch { /* none yet */ }
    return store ?? null
  }
  async function writeStore(next) {
    await mkdir(userData, {recursive: true, mode: 0o700})
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
    const handle = await open(temp, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify({v: 1, salt: next.salt, allow: next.allow}) + '\n'); await handle.sync() } finally { await handle.close() }
    await rename(temp, file).catch(async err => { await unlink(temp).catch(() => {}); throw err })
    store = next
  }
  const serverKey = (salt, s) => {
    const id = serverIdentity(s.client)
    return id ? createHmac('sha256', Buffer.from(salt, 'hex')).update(id).digest('hex') : null
  }
  async function allowed(s) {
    const st = await readStore()
    const key = st && serverKey(st.salt, s)
    return !!key && st.allow.includes(key)
  }
  const current = () => {
    const s = session()
    if (!s?.live) return
    if (scope?.session !== s) {
      scope?.abort.abort()
      scope = {session: s, once: false, images: {banner: null, button: null}, errors: {banner: null, button: null}, flight: null, abort: new AbortController()}
    }
    return scope
  }
  const hidden = () => !!streamer?.hidden('banner')
  function sources(sc) {
    const b = sc.session.branding()
    return {banner: b.bannerImageURL || '', button: b.hostButtonImageURL || '', meta: b}
  }
  // Where an image would come from, without any network: host and a
  // refusal that needs no DNS (http, port, private IP literal).
  function describe(raw) {
    if (!raw) return null
    let host = null
    try { host = new URL(raw).hostname.replace(/^\[|\]$/g, '').slice(0, 253) } catch { /* invalid */ }
    try { checkURL(raw); return {host, blocked: null} } catch (err) { return {host, blocked: REASONS[err.reason] ?? REASONS.invalid} }
  }
  async function view(sc) {
    const src = sources(sc), b = src.meta
    const consent = (await allowed(sc.session)) ? 'always' : sc.once ? 'once' : 'ask'
    const item = kind => {
      const d = describe(src[kind])
      if (!d) return null
      const img = sc.images[kind]
      return {host: d.host, blocked: sc.errors[kind] ?? d.blocked, image: hidden() || img?.source !== src[kind] ? null : img.url, loading: !!sc.flight}
    }
    return {consent, hidden: hidden(), banner: item('banner'), button: item('button'),
      bannerMode: b.bannerMode, refreshMs: b.bannerIntervalMs > 0 ? Math.max(MIN_REFRESH_MS, b.bannerIntervalMs) : 0,
      bannerLink: b.bannerURL || null, buttonLink: b.hostButtonURL || null, buttonTooltip: b.hostButtonTooltip || null}
  }
  const push = async sc => {
    if (scope !== sc || win.isDestroyed() || win.webContents.getURL() !== page) return
    win.webContents.send('update', 'branding', await view(sc))
  }
  // Both images, one request at a time per session. A loaded image is
  // fetched again only after the server's interval (at least 60 s).
  function load(sc) {
    if (hidden()) return Promise.resolve()
    if (sc.flight) return sc.flight
    sc.flight = (async () => {
      const src = sources(sc)
      for (const kind of ['banner', 'button']) {
        const raw = src[kind], had = sc.images[kind]
        if (!raw) { sc.images[kind] = null; sc.errors[kind] = null; continue }
        const fresh = had?.source === raw && (src.meta.bannerIntervalMs <= 0 || Date.now() - had.at < Math.max(MIN_REFRESH_MS, src.meta.bannerIntervalMs))
        if (fresh || (sc.errors[kind] && sc.errorSource?.[kind] === raw)) continue
        try {
          const image = await guard.fetchImage(raw, kind, sc.abort.signal)
          sc.images[kind] = {source: raw, url: image.url, at: Date.now()}
          sc.errors[kind] = null
        } catch (err) {
          sc.images[kind] = null
          sc.errors[kind] = REASONS[err?.reason] ?? REASONS.network
          ;(sc.errorSource ??= {})[kind] = raw
        }
        if (sc.abort.signal.aborted) return
      }
    })().finally(() => { sc.flight = null; void push(sc) })
    return sc.flight
  }
  return {
    guardStats: guard.stats,
    async handle(_e, op, arg) {
      if (!['state', 'load', 'allow', 'forget'].includes(op)) return {error: 'Unavailable'}
      const sc = current()
      if (!sc) return op === 'state' ? {value: {banner: null, button: null}} : {error: 'Not connected.'}
      if (op === 'state') {
        // Only a server you allowed is loaded without asking.
        if (!hidden() && (await allowed(sc.session)) && !sc.flight) void load(sc)
        return {value: await view(sc)}
      }
      if (op === 'forget') {
        const st = await readStore()
        if (arg?.all === true) { await unlink(file).catch(() => {}); store = undefined }
        else if (st) { const key = serverKey(st.salt, sc.session); if (key && st.allow.includes(key)) await writeStore({salt: st.salt, allow: st.allow.filter(x => x !== key)}) }
        sc.once = false
        sc.images = {banner: null, button: null}
        return {value: await view(sc)}
      }
      if (hidden()) return {error: 'Streamer Mode hides server banners.'}
      if (op === 'allow') {
        const st = await readStore() ?? {salt: randomBytes(32).toString('hex'), allow: []}
        const key = serverKey(st.salt, sc.session)
        if (!key) return {error: 'This server cannot be remembered.'}
        if (!st.allow.includes(key)) await writeStore({salt: st.salt, allow: [...st.allow, key].slice(-1000)})
      }
      sc.once = true
      await load(sc)
      return {value: await view(sc)}
    },
    // Disconnect: stop a fetch in flight and forget the images.
    reset() { scope?.abort.abort(); scope = undefined },
  }
}
