// TeamSpeak links (ts3server:// and its alias tsserver://): strict parsing of
// incoming links, building outgoing ones, picking a link out of a second
// instance's argv, and the opt-in, user-level OS registration with backup
// and restore of whatever handled the scheme before.
//
// Nothing here runs at startup. Registration exists only after the user
// turns it on (protocol 'register'); a fresh profile registers nothing,
// spawns nothing and writes nothing.
//   Windows: app.setAsDefaultProtocolClient under HKCU\Software\Classes\<scheme>,
//     after saving the previous shell\open\command value (reg.exe query).
//   Linux:   ~/.local/share/applications/<APP_ID>-links.desktop (NoDisplay)
//     and xdg-mime default, after saving the previous default handler.
// The backup lives in <userData>/protocol-backup.json (0600) until unregister.
import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir, open, readFile, rename, unlink, writeFile} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {join} from 'node:path'
import {promisify} from 'node:util'

export const SCHEMES = Object.freeze(['ts3server', 'tsserver'])
export const DEFAULT_PORT = 9987
const APP_ID = 'io.github.soundstage_ts6.Soundstage'
export const LINK_DESKTOP = `${APP_ID}-links.desktop`
const MAX_URL = 2048
const KNOWN = ['port', 'cid', 'channel', 'password', 'channelpassword', 'token', 'nickname', 'addbookmark']
const run = promisify(execFile)

// ---------------------------------------------------------------- links
// A hostname or an IP literal as typed (mirrors ui/servers.js endpoint()):
// no userinfo, path, query, whitespace, controls or bidi characters.
const HOST = /^[\p{L}\p{N}](?:[\p{L}\p{N}.-]{0,251}[\p{L}\p{N}])?$/u
const BAD = /[\s\p{Cc}\p{Cf}\p{Bidi_Control}/?#@\\<>%"'`^{}|[\]]/u
function hostOk(host) {
  if (typeof host !== 'string' || !host || host.length > 253) return false
  if (host.includes(':')) { try { return !!new URL(`http://[${host}]/`).hostname } catch { return false } }
  return !BAD.test(host) && HOST.test(host)
}
// 'host', 'host:port', '[v6]', '[v6]:port' or a bare IPv6 literal -> {host, port}.
export function splitAddress(address) {
  const text = String(address ?? '').trim()
  let host = text, port = DEFAULT_PORT
  const bracket = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text)
  if (bracket) { host = bracket[1]; if (bracket[2]) port = +bracket[2] }
  else if ((text.match(/:/g) ?? []).length === 1) { const i = text.lastIndexOf(':'); host = text.slice(0, i); port = /^\d{1,5}$/.test(text.slice(i + 1)) ? +text.slice(i + 1) : NaN }
  if (host.includes(':')) { try { host = new URL(`http://[${host}]/`).hostname.slice(1, -1) } catch { return null } }
  if (!hostOk(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null
  return {host: host.toLowerCase(), port}
}
// What names a server in local, salted keys (icon cache folder, banner
// consent): its unique identifier when the server sends one (beta15 sends
// none to a voice client in initserver), else the address as typed,
// normalized to host:port. Callers HMAC it; it is never stored as is.
export function serverIdentity(client) {
  const uid = client?.serverCapabilities?.serverUID
  if (typeof uid === 'string' && uid) return `uid:${uid}`
  const a = splitAddress(client?.address)
  return a ? `addr:${a.host}:${a.port}` : null
}
export const joinAddress = ({host, port}) => (host.includes(':') ? `[${host}]` : host) + (port === DEFAULT_PORT ? '' : `:${port}`)

const clean = (value, max) => typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Bidi_Control}]/u.test(value) ? value : null

// Strict parse of an incoming link. Returns the invite or throws TypeError.
// Secrets are returned separately so callers can keep them out of views.
export function parseInvite(text) {
  if (typeof text !== 'string' || text.length > MAX_URL || /[\s\p{Cc}\p{Bidi_Control}]/u.test(text)) throw new TypeError('Not a TeamSpeak link')
  const scheme = /^(ts3server|tsserver):/i.exec(text)?.[1]?.toLowerCase()
  if (!scheme) throw new TypeError('Not a TeamSpeak link')
  // Parse as an http URL so the host gets WHATWG host parsing (IDNA, IPv6).
  let url
  const rest = text.slice(scheme.length + 1)
  try { url = new URL('http:' + rest) } catch { throw new TypeError('Not a TeamSpeak link') }
  if (!rest.startsWith('//') || url.username || url.password || url.hash || /[#@]/.test(rest.split('?')[0]) || rest.includes('#')) throw new TypeError('Not a TeamSpeak link')
  // The port as written (an http URL would drop an explicit :80).
  const written = /^\/\/(?:\[[^\]]*\]|[^/?:]*)(?::(\d{1,5}))?(?:[/?]|$)/.exec(rest)
  if (!written) throw new TypeError('Not a TeamSpeak link')
  if (url.pathname !== '/' && url.pathname !== '') throw new TypeError('Not a TeamSpeak link')
  let host = url.hostname
  if (host.startsWith('[')) host = host.slice(1, -1)
  if (!hostOk(host)) throw new TypeError('Not a TeamSpeak link')
  const params = url.searchParams, seen = new Set(), ignored = []
  for (const key of params.keys()) {
    const k = key.toLowerCase()
    if (!KNOWN.includes(k)) { if (ignored.length < 8 && !ignored.includes(k)) ignored.push(clean(k, 32) ?? '?'); continue }
    if (seen.has(k)) throw new TypeError('Repeated link parameter')
    seen.add(k)
  }
  const get = name => { for (const [k, v] of params) if (k.toLowerCase() === name) return v; return null }
  let port = written[1] ? +written[1] : DEFAULT_PORT
  if (get('port') !== null) { if (!/^\d{1,5}$/.test(get('port'))) throw new TypeError('Invalid port'); port = +get('port') }
  if (port < 1 || port > 65535) throw new TypeError('Invalid port')
  const cid = get('cid')
  if (cid !== null && !/^\d{1,20}$/.test(cid)) throw new TypeError('Invalid channel id')
  let channelPath = []
  if (get('channel') !== null) {
    channelPath = get('channel').split('/').filter(Boolean)
    if (channelPath.length > 8 || channelPath.some(part => clean(part, 40) === null)) throw new TypeError('Invalid channel')
  }
  const secret = (name, max) => {
    const v = get(name)
    if (v === null || v === '') return ''
    if (clean(v, max) === null) throw new TypeError('Invalid ' + name)
    return v
  }
  const password = secret('password', 128), channelPassword = secret('channelpassword', 128), token = secret('token', 256)
  if (/\s/.test(token)) throw new TypeError('Invalid token')
  const nickname = get('nickname') === null ? '' : clean(get('nickname').trim(), 30) ?? ''
  return {scheme, host: host.toLowerCase(), port, cid: cid === null || cid === '0' ? '' : cid, channelPath, nickname,
    addBookmark: get('addbookmark') !== null && get('addbookmark') !== '0', ignored, secrets: {password, channelPassword, token}}
}

// ts3server://<host>[?port=<p>]&cid=<id>&channel=<path>[&password=…][&channelpassword=…]
// (the TeamSpeak-documented ?port= form; port omitted when 9987).
export function buildInvite({host, port = DEFAULT_PORT, cid, channelPath, password, channelPassword}) {
  const params = []
  const enc = value => encodeURIComponent(value)
  if (port !== DEFAULT_PORT) params.push(`port=${port}`)
  if (cid) params.push(`cid=${enc(cid)}`)
  if (channelPath?.length) params.push(`channel=${channelPath.map(enc).join('/')}`)
  if (password) params.push(`password=${enc(password)}`)
  if (channelPassword) params.push(`channelpassword=${enc(channelPassword)}`)
  return `ts3server://${host.includes(':') ? `[${host}]` : host}${params.length ? '?' + params.join('&') : ''}`
}

// The single-instance lock. On Linux Chromium puts its socket at
// $TMPDIR/scoped_dirXXXXXX/SingletonSocket and aborts the whole process
// (FATAL "Socket path too long") when that exceeds a socket address (107
// bytes). With such a TMPDIR the lock alone is taken under /tmp; TMPDIR is
// put back right after (the call is synchronous).
export function requestInstanceLock(app, data = {v: 1}) {
  const before = process.env.TMPDIR
  const long = process.platform === 'linux' && Buffer.byteLength(join(tmpdir(), 'scoped_dirXXXXXX', 'SingletonSocket')) > 107
  if (long) process.env.TMPDIR = '/tmp'
  try { return app.requestSingleInstanceLock(data) }
  finally { if (long) { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before } }
}

// Exactly one argv element that is a TeamSpeak link, else undefined.
export function pickUrl(argv) {
  if (!Array.isArray(argv)) return
  const links = argv.filter(a => typeof a === 'string' && /^(ts3server|tsserver):/i.test(a))
  return links.length === 1 ? links[0] : undefined
}

// Addresses that usually work only on the inviter's own network.
export function localOnly(host) {
  if (/^(localhost|.*\.local|.*\.lan|.*\.internal)$/i.test(host)) return true
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)?.slice(1).map(Number)
  if (v4) return v4[0] === 10 || v4[0] === 127 || (v4[0] === 172 && v4[1] >= 16 && v4[1] < 32) || (v4[0] === 192 && v4[1] === 168) ||
    (v4[0] === 100 && v4[1] >= 64 && v4[1] < 128) || (v4[0] === 169 && v4[1] === 254)
  return /^(::1|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(host)
}

// ---------------------------------------------------------------- registration
// The program a link should start: the portable launcher, an AppImage, the
// installed binary, or (development) electron plus the app folder.
export function linkTarget(app, env = process.env) {
  if (process.platform === 'win32' && env.PORTABLE_EXECUTABLE_FILE) return {exe: env.PORTABLE_EXECUTABLE_FILE, args: []}
  if (process.platform === 'linux' && env.APPIMAGE) return {exe: env.APPIMAGE, args: []}
  if (app.isPackaged) return {exe: process.execPath, args: []}
  return {exe: process.execPath, args: [app.getAppPath()]}
}
// Desktop Entry Exec: % doubled; an argument is double-quoted only when it
// contains a character the spec reserves (space, ' > < ~ | & ; * ? # ( )).
// Unquoted when possible because xdg-utils' generic xdg-mime/xdg-open
// (first_word: "handles backslashes but not quote marks") cannot resolve a
// quoted program and silently skips the handler. Paths with characters that
// need Exec escaping (\ " ` $) or line breaks are refused, not escaped.
export function desktopExec({exe, args}) {
  const quote = arg => {
    if (typeof arg !== 'string' || !arg.startsWith('/') || /[\n\r\0\\"`$]/.test(arg)) throw new TypeError('Unsafe path')
    const text = arg.replace(/%/g, '%%')
    return /[\s'><~|&;*?#()]/.test(arg) ? `"${text}"` : text
  }
  return [exe, ...args].map(quote).join(' ') + ' %u'
}
export function desktopEntry(target) {
  return ['[Desktop Entry]', 'Type=Application', 'Name=Soundstage (TeamSpeak links)', 'NoDisplay=true', 'Terminal=false',
    `Exec=${desktopExec(target)}`, `MimeType=${SCHEMES.map(s => `x-scheme-handler/${s}`).join(';')};`, ''].join('\n')
}

async function writePrivate(file, text) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(text); await handle.sync() } finally { await handle.close() }
  await rename(temp, file).catch(async err => { await unlink(temp).catch(() => {}); throw err })
}
async function readJSON(file) { try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null } }

function linuxPlatform(env) {
  const dataHome = env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local/share')
  const configHome = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
  const dir = join(dataHome, 'applications'), file = join(dir, LINK_DESKTOP)
  const opts = {env, timeout: 5000, windowsHide: true}
  const query = async scheme => { try { return (await run('xdg-mime', ['query', 'default', `x-scheme-handler/${scheme}`], opts)).stdout.trim() } catch { return '' } }
  return {
    file,
    async current() { return Object.fromEntries(await Promise.all(SCHEMES.map(async s => [s, await query(s)]))) },
    async status(target) {
      const handlers = await this.current()
      let exec = null
      try { exec = /^Exec=(.*)$/m.exec(await readFile(file, 'utf8'))?.[1] ?? null } catch { /* absent */ }
      const ours = SCHEMES.every(s => handlers[s] === LINK_DESKTOP)
      return {registered: ours && exec !== null, stale: exec !== null && exec !== desktopExec(target), handlers}
    },
    async register(target) {
      await mkdir(dir, {recursive: true, mode: 0o700})
      await writePrivate(file, desktopEntry(target))
      await run('xdg-mime', ['default', LINK_DESKTOP, ...SCHEMES.map(s => `x-scheme-handler/${s}`)], opts)
    },
    async restore(previous) {
      for (const s of SCHEMES) {
        const prev = previous?.[s]
        if (prev && prev !== LINK_DESKTOP && /^[\w.+-]{1,200}\.desktop$/.test(prev)) await run('xdg-mime', ['default', prev, `x-scheme-handler/${s}`], opts)
      }
      // Nothing to put back: remove our own association lines only.
      const list = join(configHome, 'mimeapps.list')
      let text
      try { text = await readFile(list, 'utf8') } catch { text = null }
      if (text !== null) {
        const pattern = new RegExp(`^x-scheme-handler/(${SCHEMES.join('|')})=${LINK_DESKTOP.replace(/\./g, '\\.')};?$`)
        const kept = text.split('\n').filter(line => !pattern.test(line.trim()))
        if (kept.length !== text.split('\n').length) await writeFile(list, kept.join('\n'))
      }
      await unlink(file).catch(() => {})
    },
  }
}

function windowsPlatform(app, env) {
  const reg = join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  const key = s => `HKCU\\Software\\Classes\\${s}\\shell\\open\\command`
  const opts = {timeout: 5000, windowsHide: true}
  const query = async s => {
    try {
      const out = (await run(reg, ['query', key(s), '/ve'], opts)).stdout
      return /REG_(?:EXPAND_)?SZ\s+(.*)$/m.exec(out)?.[1]?.trim() ?? ''
    } catch { return '' }
  }
  return {
    async current() { return Object.fromEntries(await Promise.all(SCHEMES.map(async s => [s, await query(s)]))) },
    async status(target) {
      const registered = SCHEMES.every(s => app.isDefaultProtocolClient(s, target.exe, target.args))
      return {registered, stale: false, handlers: Object.fromEntries(SCHEMES.map(s => [s, app.getApplicationNameForProtocol(`${s}://`) || '']))}
    },
    async register(target) {
      for (const s of SCHEMES) if (!app.setAsDefaultProtocolClient(s, target.exe, target.args)) throw Error('Registration refused')
    },
    async restore(previous, target) {
      for (const s of SCHEMES) {
        app.removeAsDefaultProtocolClient(s, target.exe, target.args)
        const prev = previous?.[s]
        if (typeof prev === 'string' && prev && prev.length < 2048) {
          await run(reg, ['add', `HKCU\\Software\\Classes\\${s}`, '/ve', '/d', `URL:${s}`, '/f'], opts)
          await run(reg, ['add', `HKCU\\Software\\Classes\\${s}`, '/v', 'URL Protocol', '/d', '', '/f'], opts)
          await run(reg, ['add', key(s), '/ve', '/d', prev, '/f'], opts)
        }
      }
    },
  }
}

export function installProtocolHandler({app, userData, env = process.env}) {
  const backupFile = join(userData, 'protocol-backup.json')
  const os = process.platform === 'linux' ? linuxPlatform(env) : process.platform === 'win32' ? windowsPlatform(app, env) : null
  let busy = false
  async function status() {
    if (!os) return {supported: false, registered: false}
    const target = linkTarget(app, env)
    const s = await os.status(target)
    // Only the handler's name: never a path or the full command line.
    const name = h => String(h || '').replace(/^.*[\\/]/, '').replace(/"/g, '').slice(0, 80)
    return {supported: true, registered: s.registered, stale: s.stale, platform: process.platform,
      currentHandler: s.registered ? 'Soundstage' : name(s.handlers.ts3server) || null, backup: !!await readJSON(backupFile)}
  }
  async function register() {
    const target = linkTarget(app, env)
    // Keep the oldest backup (the handler before Soundstage ever took over).
    if (!await readJSON(backupFile)) {
      await mkdir(userData, {recursive: true, mode: 0o700})
      const previous = await os.current()
      for (const s of SCHEMES) if (previous[s] === LINK_DESKTOP || /soundstage/i.test(previous[s])) previous[s] = ''
      await writePrivate(backupFile, JSON.stringify({v: 1, platform: process.platform, previous}) + '\n')
    }
    await os.register(target)
  }
  async function unregister() {
    const target = linkTarget(app, env)
    const backup = await readJSON(backupFile)
    await os.restore(backup?.v === 1 ? backup.previous : null, target)
    await unlink(backupFile).catch(() => {})
  }
  return {
    status,
    async handle(_e, op) {
      if (!['status', 'register', 'unregister'].includes(op)) return {error: 'Unavailable'}
      if (!os) return op === 'status' ? {value: {supported: false, registered: false}} : {error: 'Link handling is available on Windows and Linux only.'}
      if (busy) return {error: 'Still working on the previous change.'}
      busy = true
      try {
        if (op === 'register') await register()
        if (op === 'unregister') await unregister()
        return {value: await status()}
      } catch { return {error: op === 'status' ? 'Could not read the link handler setting.' : 'Could not change the link handler setting.'} }
      finally { busy = false }
    },
  }
}
