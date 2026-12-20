import {createHash, randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {ErrorCode, floodWaitMs, sendPluginCommand} from '@honeybbq/teamspeak'
import {createDirectory, downloadFile, getFileInfo, renameFile, uploadFile, deleteFile} from '@honeybbq/teamspeak/file/classic'

// Shared pins (Wave 030). TeamSpeak 6 has no pinned-message API and keeps
// no chat history, so pins are small files in channel Files areas, the only
// server-side place everyone can read (beta15: guests may list and download
// any unlocked channel's files, even from another room) while only people
// the server lets upload there can change them (guests get 2568 on every
// upload).
//   channel pins  /.soundstage/pins.json in that channel's Files
//   server pins   /.soundstage/server-pins.json in the DEFAULT channel's
//                 Files: the one channel every client knows (channel 0, where
//                 icons and avatars live, refuses other files: 768/1538). If
//                 an admin makes another channel the default, server pins
//                 start empty there; the old file stays where it was.
//   image icons   /.soundstage/icons/<sha256/128 hex>.png beside the list
//                 that uses them: one 40x40 PNG, at most 8 KiB, written
//                 before the list that names it, never fetched from a URL.
// A change is written as a temporary file renamed over the old one (rename
// onto an existing name replaces it on beta15), then announced with an
// invisible plugin command (the official client shows nothing) so open
// Soundstage clients read the list again. Each write reads the current list
// and applies one change to it; an edit of a pin someone else changed in the
// meantime is refused so it can be reviewed.
//
// Everything read from the server comes from other people: it is
// re-validated here and again in the page (text only, http(s) links only,
// icons as checked PNG pixels). There are no this-device pins in channels
// (wave030-pins SPEC, owner direction: channel/server wide).
export const PINS_DIR = '/.soundstage'
export const FILES = {channel: PINS_DIR + '/pins.json', server: PINS_DIR + '/server-pins.json'}
export const ICONS_DIR = PINS_DIR + '/icons'
export const PINS_NOTICE = 'soundstage-pins/1'
export const MAX_PINS = 25, MAX_BYTES = 16384, MAX_LABEL = 40, MAX_TEXT = 500, MAX_URL = 2048, ICON_PX = 40, ICON_BYTES = 8192
const COMMAND_MS = 15000
const counters = {reads: 0, writes: 0, notices: 0, icons: 0, iconWrites: 0, conflicts: 0}
export const pinsActivity = () => ({...counters})

const chars = s => [...s].length
const clean = (v, n) => typeof v === 'string' ? v.replace(/[\p{Bidi_Control}\u2028\u2029]/gu, ' ').replace(/[^\S\n]*[\p{Cc}--\n][^\S\n]*/gv, ' ').trim().slice(0, n) : ''
const line = (v, n) => clean(v, n * 4).replace(/\s+/g, ' ').slice(0, n)
// The same rule as main.mjs open-external: canonical http(s), no
// credentials, no whitespace or control characters.
export function safeUrl(href) {
  if (typeof href !== 'string' || !href || href.length > MAX_URL || /[\s\x00-\x1f\x7f]/.test(href)) return null
  let url
  try { url = new URL(href) } catch { return null }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname || url.href !== href) return null
  return url.href
}
// One visible grapheme: no whitespace, controls, private-use or unassigned
// code points, bidi controls, or format characters other than the joiners
// and selectors emoji sequences use.
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'})
export function glyph(value) {
  if (typeof value !== 'string' || !value || value.length > 32) return null
  if ([...segmenter.segment(value)].length !== 1) return null
  if (/[\s\p{Cc}\p{Bidi_Control}\p{Cs}\p{Co}\p{Cn}]/u.test(value)) return null
  if (/\p{Cf}/u.test(value.replace(/[\u200d\ufe0e\ufe0f\u{e0020}-\u{e007f}]/gu, ''))) return null
  return value
}
export function cleanIcon(icon) {
  if (!icon || typeof icon !== 'object') return null
  if ((icon.type === 'emoji' || icon.type === 'symbol') && glyph(icon.value)) return {type: icon.type, value: icon.value}
  if (icon.type === 'image' && typeof icon.value === 'string' && /^[0-9a-f]{32}$/.test(icon.value)) return {type: 'image', value: icon.value}
  return null
}
// One pin as it may be stored and shown, or null.
export function cleanPin(p) {
  if (!p || typeof p !== 'object') return null
  const id = typeof p.id === 'string' && /^[0-9a-f]{16}$/.test(p.id) ? p.id : null
  const label = typeof p.label === 'string' ? clean(p.label, 400).replace(/\s+/g, ' ') : ''
  if (!id || chars(label) > MAX_LABEL) return null
  const base = {id, label, icon: cleanIcon(p.icon), at: Number.isSafeInteger(p.at) && p.at > 0 ? p.at : 0,
    by: {name: line(p.by?.name, 30), uid: typeof p.by?.uid === 'string' && /^[A-Za-z0-9+/=]{1,64}$/.test(p.by.uid) ? p.by.uid : ''}}
  if (p.kind === 'link') {
    const url = safeUrl(p.url)
    return url ? {...base, kind: 'link', url} : null
  }
  if (p.kind === 'message') {
    const m = p.msg && typeof p.msg === 'object' ? p.msg : {}
    const text = clean(m.text, MAX_TEXT * 4)
    if (!text || chars(text) > MAX_TEXT) return null
    return {...base, kind: 'message', msg: {author: line(m.author, 30), at: Number.isSafeInteger(m.at) && m.at > 0 ? m.at : 0, text, excerpt: m.excerpt === true}}
  }
  return null
}
export function parsePins(bytes) {
  if (!bytes || bytes.length > MAX_BYTES) return {error: 'file-too-large'}
  let data
  try { data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)) } catch { return {error: 'unreadable'} }
  if (!data || data.v !== 1 || !Array.isArray(data.pins)) return {error: 'unreadable'}
  const seen = new Set(), pins = []
  for (const raw of data.pins.slice(0, MAX_PINS)) {
    const p = cleanPin(raw)
    if (p && !seen.has(p.id)) { seen.add(p.id); pins.push(p) }
  }
  return {pins, skipped: Math.min(data.pins.length, MAX_PINS) - pins.length}
}
export const encodePins = pins => new TextEncoder().encode(JSON.stringify({v: 1, pins}))

// A button image: exactly what the page makes (one 40x40 PNG, <= 8 KiB),
// checked by structure: signature, IHDR first with 40x40 and a valid colour
// type, every chunk inside the file, IDAT present, IEND last, and no chunk
// that could animate it or carry text or another resource.
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_OK = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'sBIT', 'bKGD'])
export function checkIcon(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
  if (!b || b.length < 57 || b.length > ICON_BYTES || !b.subarray(0, 8).equals(PNG_SIG)) return null
  let at = 8, first = true, idat = false
  while (at + 12 <= b.length) {
    const len = b.readUInt32BE(at), type = b.toString('latin1', at + 4, at + 8)
    if (len > b.length - at - 12 || !PNG_OK.has(type)) return null
    if (first) {
      if (type !== 'IHDR' || len !== 13 || b.readUInt32BE(at + 8) !== ICON_PX || b.readUInt32BE(at + 12) !== ICON_PX) return null
      const depth = b[at + 16], color = b[at + 17]
      if (![1, 2, 4, 8, 16].includes(depth) || ![0, 2, 3, 4, 6].includes(color) || b[at + 18] !== 0 || b[at + 19] !== 0 || b[at + 20] > 1) return null
      first = false
    } else if (type === 'IHDR') return null
    if (type === 'IDAT') idat = true
    at += len + 12
    if (type === 'IEND') return at === b.length && idat ? Buffer.from(b) : null
  }
  return null
}
export const iconId = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 32)

// One change applied to the current list: add (to the end), edit (label,
// icon, link; refused if someone else changed that pin since the page saw
// it), remove, move up/down. Returns the new list or a refusal.
const same = (pin, was) => !was || (pin.label === (was.label ?? '') && (pin.url ?? '') === (was.url ?? '') &&
  (pin.icon?.type ?? '') === (was.icon?.type ?? '') && (pin.icon?.value ?? '') === (was.icon?.value ?? ''))
export function applyChange(pins, change, me) {
  const list = pins.map(p => ({...p}))
  const at = list.findIndex(p => p.id === change?.id)
  if (change?.type === 'add') {
    if (list.length >= MAX_PINS) return {error: 'full'}
    const pin = cleanPin({...change.pin, id: randomBytes(8).toString('hex'), by: me, at: Date.now()})
    if (!pin || (change.pin?.icon && !pin.icon)) return {error: 'invalid'}
    list.push(pin)
    return {pins: list, id: pin.id}
  }
  // Copying another room's server pins in: only into an empty list.
  if (change?.type === 'import') {
    if (list.length) return {error: 'not-empty'}
    const seen = new Set(), pins = []
    for (const p of (Array.isArray(change.pins) ? change.pins : []).slice(0, MAX_PINS)) { const c = cleanPin(p); if (c && !seen.has(c.id)) { seen.add(c.id); pins.push(c) } }
    return {pins}
  }
  if (at < 0) return {error: 'gone'}
  if (change.type === 'remove') { list.splice(at, 1); return {pins: list} }
  if (change.type === 'move') {
    const to = at + (change.by === -1 ? -1 : 1)
    if (to < 0 || to >= list.length) return {pins: list}
    ;[list[at], list[to]] = [list[to], list[at]]
    return {pins: list}
  }
  if (change.type === 'edit') {
    const old = list[at], next = change.pin ?? {}
    if (!same(old, change.was)) return {error: 'changed'}
    const pin = cleanPin({...old, label: next.label ?? old.label, icon: 'icon' in next ? next.icon : old.icon, ...(old.kind === 'link' ? {url: next.url ?? old.url} : {})})
    if (!pin || (next.icon && !pin.icon)) return {error: 'invalid'}
    list[at] = pin
    return {pins: list}
  }
  return {error: 'invalid'}
}

// Is this write's change in the list as read back after the rename? (Another
// writer's rename may have replaced it with a list made before it.)
export function landed(pins, change, next) {
  const has = id => pins.some(p => p.id === id)
  if (change.type === 'add') return has(next.id)
  if (change.type === 'import') return next.pins.every(p => has(p.id))
  if (change.type === 'remove') return !has(change.id)
  if (change.type === 'edit') {
    const want = next.pins.find(p => p.id === change.id), got = pins.find(p => p.id === change.id)
    return !got || JSON.stringify(got) === JSON.stringify(want)
  }
  if (change.type === 'move') {
    // The moved pin and the one it swapped with, in the new order.
    const at = next.pins.findIndex(p => p.id === change.id), other = next.pins[at + (change.by === -1 ? 1 : -1)]
    const a = pins.findIndex(p => p.id === change.id), b = other ? pins.findIndex(p => p.id === other.id) : -1
    return a < 0 || b < 0 || (change.by === -1 ? a < b : a > b)
  }
  return true
}

function words(err, where) {
  if (err?.stage === 'rename' && (err.code === ErrorCode.PermissionsClientInsufficient || err.code === ErrorCode.FileInvalidPermissions))
    return `You can upload files ${where.server ? 'in the default channel ' + where.room : 'in ' + where.room} but not rename them, and ${where.server ? 'server' : 'channel'} pins need both. Ask a server admin.`
  switch (err?.message) {
    case 'not-empty': return `${where.room} already has its own server pins, so nothing was copied.`
    case 'conflict': return 'Someone else changed these pins at the same moment, so your change wasn’t saved. Try again.'
    case 'too-large': return 'Too large. Shorten this entry.'
    case 'icon': return 'Can’t use this image. Choose a PNG or JPEG, not a URL or SVG.'
    case 'full': return `${MAX_PINS} pins · Unpin one to add another.`
    case 'gone': return 'That pin was removed by someone else. The list is up to date now.'
    case 'changed': return 'Someone else changed this pin. Review it and save again.'
    case 'invalid': return 'That pin can’t be saved. Check the address and label.'
    case 'unreadable': return `${where.title} can’t be read. Someone with file upload permission can fix or remove the file.`
    case 'file-too-large': return `${where.title} file is too large to read. Someone with file upload permission can fix or remove it.`
    case 'locked': return `${where.title} need ${where.room}’s password. Join it once to load them.`
    case 'no-default': return 'This server has no default channel, so it has no server pins.'
  }
  if (err?.code === ErrorCode.PermissionsClientInsufficient) return `You need file upload permission ${where.server ? 'in the default channel ' + where.room : 'in ' + where.room} to change ${where.server ? 'server' : 'channel'} pins.`
  if (err?.code === ErrorCode.ChannelInvalidPassword) return `${where.title} need ${where.room}’s password. Join it once to load them.`
  if (err?.code === ErrorCode.ChannelNoFileTransferSupported) return `File transfers are turned off in ${where.room}, so there are no ${where.server ? 'server' : 'channel'} pins.`
  if (floodWaitMs(err) !== undefined) return 'TeamSpeak is limiting requests. Try again in a moment.'
  return `${where.server ? 'Server' : 'Channel'} pins unavailable. Check your connection and try again.`
}
const fail = message => Object.assign(Error(message), {code: message})
// One 524 is waited out and the command sent again (as channel-files.mjs).
async function paced(task, signal) {
  try { return await task() } catch (err) {
    const wait = floodWaitMs(err)
    if (wait === undefined) throw err
    await delay(wait + 600, undefined, {signal})
    return task()
  }
}
const missing = err => err?.code === ErrorCode.FileNotFound || err?.code === ErrorCode.FileInvalidPath

// clipboard: Electron's (main.mjs passes it), for Paste image only.
export function installPins({win, session, clipboard, nativeImage}) {
  // One write at a time per connection; reads may run beside it.
  const queues = new WeakMap()
  // Icons already checked this connection: channel/id -> data URL (bounded).
  let iconCache = new Map(), iconSession = null
  function context(scope) {
    const s = session()
    if (!s?.live) throw fail('offline')
    const server = scope?.kind === 'server'
    let ch
    if (server && scope.cid !== undefined) {
      // Another room's server-pins file (read only: the default-channel
      // change dialog counts them, and Copy reads them).
      const id = typeof scope.cid === 'string' && /^\d{1,20}$/.test(scope.cid) ? BigInt(scope.cid) : null
      ch = id === null ? null : s.client.view.channel(id)
      if (!ch) throw fail('no-channel')
    } else if (server) {
      ch = [...s.client.view.channels.values()].find(c => c.isDefault)
      if (!ch) throw fail('no-default')
    } else {
      const id = typeof scope?.cid === 'string' && /^\d{1,20}$/.test(scope.cid) ? BigInt(scope.cid) : null
      ch = id === null ? null : s.client.view.channel(id)
      if (!ch) throw fail('no-channel')
    }
    const password = s.secrets().channelPasswords.get(String(ch.id)) ?? ''
    const where = {server, room: '#' + ch.name, title: server ? 'Server pins' : 'Channel pins'}
    if (ch.hasPassword && !password && s.client.channelID !== ch.id) throw Object.assign(fail('locked'), {where})
    return {s, c: s.client, cid: ch.id, file: server ? FILES.server : FILES.channel, where, options: {password, signal: s.abort.signal, timeoutMs: COMMAND_MS}}
  }
  // The list's bytes as the server has them now: 'missing', 'empty', 'big' or
  // their SHA-256 (what a write compares against its base).
  async function raw({c, cid, file, options}) {
    counters.reads++
    let info
    try { info = await paced(() => getFileInfo(c, cid, file, options), options.signal) } catch (err) { if (missing(err)) return {mark: 'missing', at: 0}; throw err }
    const at = info.modifiedAt?.getTime() ?? 0
    if (Number(info.size) > MAX_BYTES) return {mark: 'big', at}
    if (!Number(info.size)) return {mark: 'empty', at}
    const bytes = await paced(() => downloadFile(c, cid, file, {...options, idleTimeoutMs: COMMAND_MS}), options.signal)
    return {mark: createHash('sha256').update(bytes).digest('hex'), at, bytes}
  }
  async function load(ctx) {
    const r = await raw(ctx)
    if (r.mark === 'big') throw fail('file-too-large')
    if (!r.bytes) return {pins: [], at: r.at, mark: r.mark}
    const parsed = parsePins(r.bytes)
    if (parsed.error) throw fail(parsed.error)
    return {pins: parsed.pins, at: r.at, skipped: parsed.skipped, mark: r.mark}
  }
  async function mkdirs(c, cid, options) {
    for (const dir of [PINS_DIR, ICONS_DIR]) {
      try { await paced(() => createDirectory(c, cid, dir, options), options.signal) } catch (err) { if (err.code !== ErrorCode.FileAlreadyExists) throw err }
    }
  }
  // Upload a checked icon unless the same bytes are already there.
  async function putIcon({c, cid, options}, bytes) {
    const id = iconId(bytes), path = `${ICONS_DIR}/${id}.png`
    try {
      const info = await paced(() => getFileInfo(c, cid, path, options), options.signal)
      if (Number(info.size) === bytes.length) return id
    } catch (err) { if (!missing(err)) throw err }
    counters.iconWrites++
    const temp = `${ICONS_DIR}/${id}.${randomBytes(4).toString('hex')}.tmp`
    await paced(() => uploadFile(c, cid, temp, bytes, {...options, size: bytes.length, overwrite: false, resume: false, idleTimeoutMs: COMMAND_MS}), options.signal)
    try { await paced(() => renameFile(c, cid, temp, path, options), options.signal) } catch (err) {
      await deleteFile(c, cid, temp, options).catch(() => {})
      throw Object.assign(err, {stage: 'rename'})
    }
    return id
  }
  async function write(ctx, change, image) {
    const {s, c, cid, file, options, where} = ctx
    const previous = queues.get(s) ?? Promise.resolve()
    let release
    const mine = new Promise(r => { release = r })
    queues.set(s, previous.then(() => mine))
    await previous
    try {
      // The icon goes up first, so a list never names a missing image.
      if (image) {
        const bytes = checkIcon(image)
        if (!bytes) throw fail('icon')
        await mkdirs(c, cid, options)
        const id = await putIcon(ctx, bytes)
        change = {...change, pin: {...change.pin, icon: {type: 'image', value: id}}}
      }
      const me = c.view.client(c.clientID), who = {name: me?.nickname ?? '', uid: typeof me?.uid === 'string' ? me.uid : ''}
      // TS6 has no compare-and-swap for files, and another Soundstage (any
      // PC with upload rights) may write the same list at the same moment.
      // So: read, apply, upload a temp file; right before the rename, check
      // the list is still the one this change was applied to; after it, read
      // it back and check the change is there. Either check failing starts
      // again from the fresh list (3 tries), so a lost update needs two
      // writers inside one round trip twice in a row (DOCS: pins two-writer).
      for (let attempt = 1; ; attempt++) {
        // An unreadable list is never overwritten by itself (someone with file
        // upload permission fixes or removes it).
        const current = await load(ctx)
        if (change.type === 'add' && current.pins.length >= MAX_PINS) throw fail('full')
        if ((change.type === 'add' || change.type === 'import') && !image && attempt === 1) await mkdirs(c, cid, options)
        const next = applyChange(current.pins, change, who)
        if (next.error) throw fail(next.error)
        const bytes = encodePins(next.pins)
        if (bytes.length > MAX_BYTES) throw fail('too-large')
        counters.writes++
        const temp = `${PINS_DIR}/list.${randomBytes(6).toString('hex')}.tmp`
        await paced(() => uploadFile(c, cid, temp, bytes, {...options, size: bytes.length, overwrite: false, resume: false, idleTimeoutMs: COMMAND_MS}), options.signal)
        const drop = () => paced(() => deleteFile(c, cid, temp, options), options.signal).catch(() => {})
        let base
        try { base = await raw(ctx) } catch (err) { await drop(); throw err }
        if (base.mark !== current.mark) {
          counters.conflicts++
          await drop()
          if (attempt < 3) continue
          throw fail('conflict')
        }
        try { await paced(() => renameFile(c, cid, temp, file, options), options.signal) } catch (err) {
          await drop()
          throw Object.assign(err, {stage: 'rename'})
        }
        const after = await load(ctx)
        if (!landed(after.pins, change, next)) {
          counters.conflicts++
          if (attempt < 3) continue
          throw fail('conflict')
        }
        // Tell open Soundstage clients (whole server). Best effort: they also
        // read the list again whenever they open it.
        counters.notices++
        void sendPluginCommand(c, PINS_NOTICE, JSON.stringify({scope: where.server ? 'server' : 'channel', cid: String(cid)}), 'server').catch(() => {})
        return {pins: after.pins, id: next.id, at: Date.now(), tries: attempt}
      }
    } finally { setTimeout(release, 300) }
  }
  async function icon(ctx, id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return {error: 'invalid'}
    if (iconSession !== ctx.s) { iconSession = ctx.s; iconCache = new Map() }
    const key = `${ctx.cid}/${id}`
    if (iconCache.has(key)) return {url: iconCache.get(key)}
    counters.icons++
    const {c, cid, options} = ctx, path = `${ICONS_DIR}/${id}.png`
    const info = await paced(() => getFileInfo(c, cid, path, options), options.signal)
    if (Number(info.size) > ICON_BYTES) return {error: 'invalid'}
    const bytes = checkIcon(await paced(() => downloadFile(c, cid, path, {...options, idleTimeoutMs: COMMAND_MS}), options.signal))
    // The name is the content's hash: other bytes under it are refused.
    if (!bytes || iconId(bytes) !== id) return {error: 'invalid'}
    const url = 'data:image/png;base64,' + bytes.toString('base64')
    if (iconCache.size >= 200) iconCache.delete(iconCache.keys().next().value)
    iconCache.set(key, url)
    return {url}
  }
  // Notices from other Soundstage clients: the page reads that list again
  // if it shows it. Never trusted beyond scope + channel id.
  function bindSession(s) {
    s.client.on('pluginCommand', ({name, data, invokerID}) => {
      if (name !== PINS_NOTICE || s !== session() || !s.live || win.isDestroyed()) return
      let notice
      try { notice = JSON.parse(String(data).slice(0, 200)) } catch { return }
      const cid = notice?.cid, scope = notice?.scope === 'server' ? 'server' : 'channel'
      if (typeof cid !== 'string' || !/^\d{1,20}$/.test(cid)) return
      win.webContents.send('pins-event', {scope, cid, self: invokerID === s.client.clientID})
    })
  }
  async function handle(e, op, arg) {
    // Paste image: the clipboard's picture only (never its text), on a click.
    // Electron 45: the clipboard is async (read() → ClipboardItem); readImage is gone.
    if (op === 'clipboard-image') {
      let raw = null
      try {
        for (const item of await clipboard?.read?.() ?? []) {
          if (!item.types.includes('image/png')) continue
          const blob = await item.getType('image/png')
          if (blob.size > 32 * 1024 * 1024) return {error: 'large'}
          raw = Buffer.from(await blob.arrayBuffer())
          break
        }
      } catch { return {error: 'empty'} }
      const image = raw && nativeImage?.createFromBuffer(raw)
      if (!image || image.isEmpty()) return {error: 'empty'}
      const size = image.getSize()
      if (size.width > 2048 || size.height > 2048) return {error: 'large'}
      return {png: new Uint8Array(image.toPNG())}
    }
    let ctx
    try {
      ctx = context(arg?.scope)
      if (op === 'read') return await load(ctx)
      if (op === 'icon') return await icon(ctx, arg?.id)
      // After Make default: copy the old default room's server pins (and
      // their images) into the new default room, only if it has none yet.
      if (op === 'copy-server') {
        const to = typeof arg?.to === 'string' && /^\d{1,20}$/.test(arg.to) ? arg.to : null
        if (!to || arg?.scope?.kind !== 'server' || arg.scope.cid !== undefined) return {error: 'Invalid request'}
        // The server's channel edit reaches the view a moment later.
        for (let i = 0; i < 30 && String([...ctx.c.view.channels.values()].find(c => c.isDefault)?.id) !== to; i++) await delay(100)
        ctx = context({kind: 'server'})
        if (String(ctx.cid) !== to) return {error: 'The default channel changed again, so nothing was copied.'}
        const from = context({kind: 'server', cid: arg?.from})
        const old = await load(from)
        if (!old.pins.length) return {pins: [], copied: 0}
        let pins = old.pins
        for (const id of new Set(pins.filter(p => p.icon?.type === 'image').map(p => p.icon.value))) {
          let bytes = null
          try { bytes = checkIcon(await paced(() => downloadFile(from.c, from.cid, `${ICONS_DIR}/${id}.png`, {...from.options, idleTimeoutMs: COMMAND_MS}), from.options.signal)) } catch { /* copied without it */ }
          if (bytes && iconId(bytes) === id) { await mkdirs(ctx.c, ctx.cid, ctx.options); await putIcon(ctx, bytes) }
          else pins = pins.map(p => p.icon?.type === 'image' && p.icon.value === id ? {...p, icon: null} : p)
        }
        const r = await write(ctx, {type: 'import', pins})
        return {...r, copied: pins.length}
      }
      if (op === 'write') {
        const change = arg?.change
        if (!change || typeof change !== 'object' || !['add', 'edit', 'remove', 'move'].includes(change.type)) return {error: 'Invalid request'}
        // Another room's server pins are read only (they are not the server's list).
        if (arg.scope?.kind === 'server' && arg.scope.cid !== undefined) return {error: 'Invalid request'}
        const image = arg.image instanceof Uint8Array ? arg.image : undefined
        if (image && !['add', 'edit'].includes(change.type)) return {error: 'Invalid request'}
        return await write(ctx, change, image)
      }
      return {error: 'Invalid request'}
    } catch (err) {
      if (err?.message === 'offline') return {error: 'Not connected.'}
      if (err?.message === 'no-channel') return {error: 'That channel is gone.'}
      const where = ctx?.where ?? err?.where ?? {server: arg?.scope?.kind === 'server', room: 'this channel', title: arg?.scope?.kind === 'server' ? 'Server pins' : 'Channel pins'}
      const code = typeof err?.code === 'number' ? err.code : err?.message ?? null
      // Not allowed to READ: the person can't see the pins at all, so the
      // write sentence ("…to change channel pins") points at the wrong thing.
      if (op === 'read' && (err?.code === ErrorCode.PermissionsClientInsufficient || err?.code === ErrorCode.FileInvalidPermissions))
        return {error: where.server
          ? `Only people allowed to see the files in ${where.room}, the default channel, can see server pins. Ask an admin.`
          : `Only people allowed to see ${where.room}’s files can see its pins. Ask an admin.`, code, refused: 'read'}
      return {error: words(err, where), code}
    }
  }
  return {handle, bindSession}
}
