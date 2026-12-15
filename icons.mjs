// TeamSpeak icons (server, channel, group and client icons) over the live
// session's classic file transfer (channel 0, TCP 30033 by default).
//
// get   Custom icon ids (>= 1000) only, and only ids the current session's
//       view references (server, channels, server/channel groups, clients).
//       Ids below 1000 are TeamSpeak's built-ins: never requested, the page
//       draws its own art for them. Bytes must be PNG, JPEG, WebP or GIF by
//       magic (never SVG/HTML), at most 64 KB and 128 px a side; they are
//       never decoded here and reach the page as a data: URL.
//       Disk cache per server: <userData>/icon-cache/<HMAC-SHA256(salt,
//       server UID, else host:port)>/<id>.img + <id>.sha256 (dirs 0700, files 0600, atomic
//       writes; no address or name on disk). Every read checks the SHA-256
//       and the magic again. LRU by mtime: at most 500 files / 4 MB.
//       The first refused, timed out or failed transfer marks file transfer
//       down for the session: no more attempts, built-ins still render.
// pick  Native picker (user gesture), same checks, at most 64 x 64 px; the
//       bytes stay here behind a one-time token.
// set   Upload a picked icon (uploadIcon) or choose a built-in / none, and
//       assign it to a channel, a regular server or channel group, or the
//       server. The server decides (b_icon_manage, i_icon_id powers).
// clearCache  Removes the whole disk cache and the memory caches.
import {dialog} from 'electron'
import {constants} from 'node:fs'
import {createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {lstat, mkdir, open, readdir, readFile, rename, rm, stat, unlink, utimes} from 'node:fs/promises'
import {join} from 'node:path'
import {ErrorCode, floodWaitMs, GroupType, setChannelGroupIcon, setChannelIcon, setServerGroupIcon, setServerIcon} from '@honeybbq/teamspeak'
import {downloadIcon, uploadIcon} from '@honeybbq/teamspeak/file/classic'
import {sniffImage} from './avatars.mjs'
import {serverIdentity} from './protocol-handler.mjs'

export const ICON_MAX_BYTES = 64 * 1024
export const ICON_MAX_SIDE = 128
export const UPLOAD_MAX_SIDE = 64
export const BUILTIN_ICONS = Object.freeze([100, 200, 300, 400, 500, 600])
const CACHE_FILES = 500
const CACHE_BYTES = 4 * 1024 * 1024
const MEMORY_ENTRIES = 256
const PARALLEL = 2
const QUEUE = 64
const DIR = 'icon-cache'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// Icon ids are unsigned 32-bit; the protocol may carry them signed. 0 = none.
export function iconId(value) {
  let n = typeof value === 'bigint' ? Number(value) : Number(value)
  if (!Number.isInteger(n) || n === 0 || n < -0x80000000 || n > 0xffffffff) return 0
  if (n < 0) n += 0x100000000
  return n
}
class IconNotice extends Error {}

// The checked bytes as a data: URL, or an IconNotice.
export function iconDataURL(bytes, maxSide = ICON_MAX_SIDE) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new IconNotice('The icon file is empty.')
  if (bytes.length > ICON_MAX_BYTES) throw new IconNotice('Icons must be 64 KB or smaller.')
  const kind = sniffImage(bytes)
  if (!kind) throw new IconNotice('Choose a PNG, JPEG, WebP or GIF image. Other files (including SVG) are not accepted.')
  if (!kind.width || !kind.height || kind.width > maxSide || kind.height > maxSide) throw new IconNotice(`Icons must be at most ${maxSide} × ${maxSide} pixels.`)
  return {url: `data:${kind.mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`, ...kind}
}

async function writePrivate(file, data) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
  await rename(temp, file).catch(async err => { await unlink(temp).catch(() => {}); throw err })
}
// One regular file, no links, at most `max` bytes.
async function readBounded(path, max) {
  const kind = await lstat(path)
  if (!kind.isFile()) throw new IconNotice('Choose an image file, not a folder or shortcut.')
  if (kind.size > max) throw new IconNotice('Icons must be 64 KB or smaller.')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size > max) throw new IconNotice('Icons must be 64 KB or smaller.')
    const buffer = Buffer.alloc(max + 1)
    let length = 0
    for (;;) {
      const {bytesRead} = await file.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
      if (length > max) throw new IconNotice('Icons must be 64 KB or smaller.')
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, length)
  } finally { await file.close() }
}

export function installIcons({win, session, userData}) {
  const root = join(userData, DIR)
  let scope, salt, picked = null, changing = false

  // ---- disk cache
  async function serverDir(sc) {
    const uid = serverIdentity(sc.session.client)
    if (!uid) return null
    if (!salt) {
      await mkdir(root, {recursive: true, mode: 0o700})
      try { salt = await readFile(join(root, '.salt')); if (salt.length !== 32) throw Error('bad salt') }
      catch { salt = randomBytes(32); await writePrivate(join(root, '.salt'), salt) }
    }
    return join(root, createHmac('sha256', salt).update(uid).digest('hex').slice(0, 32))
  }
  async function saltIfPresent() {
    if (salt) return salt
    try { const s = await readFile(join(root, '.salt')); if (s.length === 32) salt = s } catch { /* none yet */ }
    return salt
  }
  async function fromDisk(sc, id) {
    if (!await saltIfPresent()) return
    const dir = await serverDir(sc)
    if (!dir) return
    try {
      const bytes = await readBounded(join(dir, `${id}.img`), ICON_MAX_BYTES)
      const expected = (await readFile(join(dir, `${id}.sha256`), 'utf8')).trim()
      if (sha256(bytes) !== expected) { await dropEntry(dir, id); return }
      const ok = iconDataURL(bytes).url
      const now = new Date()
      await utimes(join(dir, `${id}.img`), now, now).catch(() => {})
      return ok
    } catch (err) { if (err instanceof IconNotice) await dropEntry(dir, id) }
  }
  async function dropEntry(dir, id) {
    await unlink(join(dir, `${id}.img`)).catch(() => {})
    await unlink(join(dir, `${id}.sha256`)).catch(() => {})
  }
  async function toDisk(sc, id, bytes) {
    try {
      const dir = await serverDir(sc)
      if (!dir) return
      await mkdir(dir, {recursive: true, mode: 0o700})
      await writePrivate(join(dir, `${id}.sha256`), sha256(bytes) + '\n')
      await writePrivate(join(dir, `${id}.img`), bytes)
      await prune()
    } catch { /* memory only */ }
  }
  let pruning = Promise.resolve()
  function prune() {
    pruning = pruning.then(async () => {
      const files = []
      for (const d of await readdir(root, {withFileTypes: true})) {
        if (!d.isDirectory() || !/^[0-9a-f]{32}$/.test(d.name)) continue
        for (const f of await readdir(join(root, d.name))) {
          if (!/^\d+\.img$/.test(f)) continue
          try { const st = await stat(join(root, d.name, f)); files.push({dir: join(root, d.name), id: f.slice(0, -4), size: st.size, at: st.mtimeMs}) } catch { /* gone */ }
        }
      }
      files.sort((a, b) => a.at - b.at)
      let total = files.reduce((n, f) => n + f.size, 0)
      while (files.length > CACHE_FILES || total > CACHE_BYTES) { const f = files.shift(); total -= f.size; await dropEntry(f.dir, f.id) }
    }).catch(() => {})
    return pruning
  }

  // ---- session scope
  const current = () => {
    const s = session()
    if (!s?.live) return
    if (scope?.session !== s) {
      scope?.abort.abort()
      scope = {session: s, memory: new Map(), pending: new Map(), queue: [], running: 0, ftDown: false, abort: new AbortController()}
    }
    return scope
  }
  function remember(sc, id, value) {
    sc.memory.delete(id)
    sc.memory.set(id, value)
    while (sc.memory.size > MEMORY_ENTRIES) sc.memory.delete(sc.memory.keys().next().value)
  }
  // Every custom icon id the server announced to this session.
  function referenced(sc) {
    const v = sc.session.client.view, ids = new Set()
    const add = x => { const n = iconId(x); if (n >= 1000) ids.add(n) }
    add(v.server?.iconID)
    for (const c of v.channels.values()) add(c.iconID)
    for (const c of v.clients.values()) add(c.iconID)
    for (const g of v.serverGroups?.values?.() ?? []) add(g.iconID)
    for (const g of v.channelGroups?.values?.() ?? []) add(g.iconID)
    return ids
  }
  const transferOptions = sc => ({signal: AbortSignal.any([sc.abort.signal, sc.session.abort.signal]), timeoutMs: 8000, idleTimeoutMs: 8000, maxSize: ICON_MAX_BYTES})
  function pump(sc) {
    while (sc.running < PARALLEL && sc.queue.length) {
      const job = sc.queue.shift()
      sc.running++
      job().finally(() => { sc.running--; if (scope === sc) pump(sc) })
    }
  }
  function fetchIcon(sc, id) {
    if (sc.memory.has(id)) { const value = sc.memory.get(id); remember(sc, id, value); return Promise.resolve({value}) }
    if (sc.pending.has(id)) return sc.pending.get(id)
    if (sc.queue.length >= QUEUE) return Promise.resolve({value: null, retry: true})
    const answer = new Promise(resolve => {
      sc.queue.push(async () => {
        let result
        try {
          const cached = await fromDisk(sc, id)
          if (cached) result = {value: cached, cached: true}
          else if (sc.ftDown) result = {value: null, unavailable: true}
          else {
            const bytes = await downloadIcon(sc.session.client, id, transferOptions(sc))
            if (!bytes) result = {value: null}
            else {
              const checked = iconDataURL(bytes)
              await toDisk(sc, id, bytes)
              result = {value: checked.url}
            }
          }
        } catch (err) {
          // Not an accepted image, missing or refused: remembered as none.
          // A flood wait may be asked again; anything else (refused
          // connection, timeout, transfer error) means 30033 is unusable.
          if (err instanceof IconNotice || /maxSize/i.test(String(err?.message))) result = {value: null, rejected: true}
          else if (floodWaitMs(err) !== undefined) result = {value: null, retry: true}
          else if (typeof err?.code === 'number') result = {value: null}
          else { if (!sc.abort.signal.aborted) sc.ftDown = true; result = {value: null, unavailable: true} }
        }
        if (scope === sc) {
          sc.pending.delete(id)
          if (!result.retry && !result.unavailable) remember(sc, id, result.value)
        }
        resolve(result)
      })
    })
    sc.pending.set(id, answer)
    pump(sc)
    return answer
  }

  // ---- changes
  function denied(err, what) {
    if (err instanceof IconNotice) return err.message
    const wait = floodWaitMs(err)
    if (wait !== undefined) return `TeamSpeak is limiting requests. Try again in ${Math.max(1, Math.ceil(wait / 1000))} s.`
    switch (err?.code) {
      case ErrorCode.PermissionsClientInsufficient:
      case ErrorCode.FileInvalidPermissions: return `Permission denied by the server. ${what} needs b_icon_manage and enough i_icon_id power for your groups.`
      case ErrorCode.FileInvalidSize:
      case ErrorCode.FileTransferClientQuotaExceeded:
      case ErrorCode.FileTransferServerQuotaExceeded: return 'The server refused this icon size (i_max_icon_filesize).'
    }
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'Not connected.'
    return `${what} failed. Check the connection and that the server allows file transfers.`
  }
  async function pick() {
    const result = await dialog.showOpenDialog(win, {title: 'Choose an icon', buttonLabel: 'Use as icon',
      properties: ['openFile', 'dontAddToRecent'], filters: [{name: 'Images (PNG, JPEG, WebP, GIF)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif']}]})
    if (result.canceled || result.filePaths.length !== 1) return {value: {cancelled: true}}
    let bytes, checked
    try {
      bytes = await readBounded(result.filePaths[0], ICON_MAX_BYTES)
      checked = iconDataURL(bytes, UPLOAD_MAX_SIDE)
    } catch (err) { return {error: err instanceof IconNotice ? err.message : 'Could not read this file. Choose a local image.'} }
    picked = {token: randomUUID(), bytes, url: checked.url}
    return {value: {token: picked.token, url: checked.url, type: checked.mime, width: checked.width, height: checked.height, size: bytes.length}}
  }
  async function set(sc, arg) {
    const c = sc.session.client, v = c.view, target = arg?.target, icon = arg?.icon
    if (!target || typeof target !== 'object' || !icon || typeof icon !== 'object') return {error: 'Invalid request.'}
    const idText = x => typeof x === 'string' && /^\d{1,20}$/.test(x)
    let apply
    if (target.kind === 'server') apply = id => setServerIcon(c, id, opts())
    else if (target.kind === 'channel' && idText(target.id) && v.channel(BigInt(target.id))) apply = id => setChannelIcon(c, BigInt(target.id), id, opts())
    else if ((target.kind === 'serverGroup' || target.kind === 'channelGroup') && idText(target.id)) {
      const groups = target.kind === 'serverGroup' ? v.serverGroups : v.channelGroups
      const g = [...(groups?.values?.() ?? [])].find(x => String(x.id) === target.id)
      if (!g) return {error: 'That group no longer exists.'}
      if (g.type !== GroupType.Regular) return {error: 'Template and ServerQuery groups cannot be given an icon here.'}
      apply = target.kind === 'serverGroup' ? id => setServerGroupIcon(c, g.id, id, opts()) : id => setChannelGroupIcon(c, g.id, id, opts())
    } else return {error: 'That item no longer exists.'}
    let id
    if (icon.none === true) id = undefined
    else if (BUILTIN_ICONS.includes(icon.builtin)) id = icon.builtin
    else if (typeof icon.token === 'string' && picked?.token === icon.token) {
      const {bytes, url} = picked
      try { id = iconId(await uploadIcon(c, bytes, transferOptions(sc))) }
      catch (err) { return {error: denied(err, 'Uploading an icon')} }
      picked = null
      remember(sc, id, url)
      await toDisk(sc, id, bytes)
    } else return {error: 'Choose the icon again.'}
    try { await apply(id) } catch (err) { return {error: denied(err, 'Changing the icon')} }
    return {value: {id: id ?? 0}}
  }
  const opts = () => ({signal: scope?.session.abort.signal, timeoutMs: 8000})
  async function clearCache() {
    for (const sc of [scope].filter(Boolean)) { sc.memory.clear() }
    let files = 0
    try {
      const kind = await lstat(root)
      if (kind.isDirectory()) {
        for (const d of await readdir(root, {withFileTypes: true})) if (d.isDirectory()) files += (await readdir(join(root, d.name))).filter(f => f.endsWith('.img')).length
        await rm(root, {recursive: true, force: true})
      }
    } catch { /* nothing cached */ }
    salt = undefined
    return {value: {cleared: true, files}}
  }

  return {
    async handle(_e, op, arg) {
      if (op === 'clearCache') return clearCache()
      if (op === 'pick') {
        if (!session()?.live) return {error: 'Not connected.'}
        return pick()
      }
      const sc = current()
      if (!sc) return op === 'get' ? {value: null} : {error: 'Not connected.'}
      if (op === 'get') {
        const id = iconId(arg?.id)
        if (!id) return {value: null}
        if (id < 1000) return {value: null, builtin: true}
        if (!referenced(sc).has(id)) return {value: null}
        const {value} = await fetchIcon(sc, id)
        return {value: value ?? null}
      }
      if (op === 'set') {
        if (changing) return {error: 'Still working on the previous icon change.'}
        changing = true
        try { return await set(sc, arg) } finally { changing = false }
      }
      return {error: 'Unavailable'}
    },
    // Disconnect: stop transfers, forget the memory cache and a picked file.
    reset() { scope?.abort.abort(); scope = undefined; picked = null },
    status: () => ({memory: scope?.memory.size ?? 0, ftDown: !!scope?.ftDown}),
  }
}
