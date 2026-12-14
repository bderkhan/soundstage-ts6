// TeamSpeak user avatars over the live session's classic file transfer
// (channel 0, TCP 30033 by default). Downloads happen only when the page asks
// for a roster entry that announces an avatar (client_flag_avatar). Every
// image is bounded (512 KB, at most 4096 px a side), identified by its magic
// bytes (PNG, JPEG, WebP or GIF only; never SVG, HTML or anything else) and
// handed to the page as a data: URL, which the page CSP already allows
// (img-src 'self' data:). Images are kept in memory only, per session, uid and
// avatar hash, at most 100 of them, and forgotten on disconnect.
// Your own avatar is uploaded from a file chosen in the native picker, with
// the same checks, or removed.
import {dialog, ipcMain} from 'electron'
import {constants} from 'node:fs'
import {lstat, open} from 'node:fs/promises'
import {ErrorCode, floodWaitMs, updateClient} from '@honeybbq/teamspeak'
import {downloadAvatar, removeAvatar, uploadAvatar} from '@honeybbq/teamspeak/file/classic'

export const AVATAR_MAX_BYTES = 512 * 1024
const MAX_SIDE = 4096
const CACHE_ENTRIES = 100
const PARALLEL = 2
const QUEUE = 64
// What the server announces in client_flag_avatar: an MD5 hex digest from
// TeamSpeak clients; anything else is ignored rather than requested.
const HASH = /^[A-Za-z0-9_-]{1,64}$/

class AvatarNotice extends Error {}

// Image type by content, never by file name. Returns {mime,width,height} or
// undefined for anything that is not a well-formed header of the four types.
export function sniffImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return
  const b = bytes, ascii = (at, text) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0))
  const u16be = at => b[at] << 8 | b[at + 1], u16le = at => b[at] | b[at + 1] << 8
  const u24le = at => b[at] | b[at + 1] << 8 | b[at + 2] << 16
  const u32be = at => (b[at] << 24 >>> 0) + (b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3])
  // PNG: signature, then IHDR first with width and height.
  if (b.length >= 24 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v) && ascii(12, 'IHDR'))
    return {mime: 'image/png', width: u32be(16), height: u32be(20)}
  // GIF: GIF87a/GIF89a and the logical screen size.
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return {mime: 'image/gif', width: u16le(6), height: u16le(8)}
  // WebP: RIFF....WEBP and one of its three first chunks.
  if (b.length >= 30 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8 ') && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return {mime: 'image/webp', width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff}
    if (ascii(12, 'VP8L') && b[20] === 0x2f) {
      const bits = b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24
      return {mime: 'image/webp', width: (bits & 0x3fff) + 1, height: (bits >>> 14 & 0x3fff) + 1}
    }
    if (ascii(12, 'VP8X')) return {mime: 'image/webp', width: u24le(24) + 1, height: u24le(27) + 1}
    return
  }
  // JPEG: SOI, then walk the segments to the first frame header (SOFn).
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let at = 2
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return
      const marker = b[at + 1]
      if (marker === 0xff) { at++; continue }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue }
      if (marker === 0xd9 || marker === 0xda) return
      const length = u16be(at + 2)
      if (length < 2) return
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return {mime: 'image/jpeg', width: u16be(at + 7), height: u16be(at + 5)}
      at += 2 + length
    }
  }
}

// The checked image as a data: URL, or an AvatarNotice saying why not.
export function imageDataURL(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new AvatarNotice('The avatar file is empty.')
  if (bytes.length > AVATAR_MAX_BYTES) throw new AvatarNotice('Avatar images must be 512 KB or smaller.')
  const kind = sniffImage(bytes)
  if (!kind) throw new AvatarNotice('Choose a PNG, JPEG, WebP or GIF image. Other files (including SVG) are not accepted.')
  if (!kind.width || !kind.height || kind.width > MAX_SIDE || kind.height > MAX_SIDE) throw new AvatarNotice(`Avatar images must be at most ${MAX_SIDE} × ${MAX_SIDE} pixels.`)
  return `data:${kind.mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
}

function refusal(err, what) {
  if (err instanceof AvatarNotice) return err.message
  const wait = floodWaitMs(err)
  if (wait !== undefined) return `TeamSpeak is limiting requests. Try again in ${Math.max(1, Math.ceil(wait / 1000))} s.`
  switch (err?.code) {
    case ErrorCode.PermissionsClientInsufficient:
    case ErrorCode.FileInvalidPermissions: return `Permission denied by the server. ${what} is not allowed for your groups here.`
    case ErrorCode.FileInvalidSize:
    case ErrorCode.FileTransferClientQuotaExceeded:
    case ErrorCode.FileTransferServerQuotaExceeded: return 'The server refused this avatar size.'
    case ErrorCode.FileTransferLimitReached: return 'TeamSpeak file transfer limit reached. Try again later.'
  }
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'Not connected.'
  return `${what} failed. Check the connection and that the server allows file transfers.`
}

// Read one regular local file, without following links, up to the limit.
async function readImage(path) {
  if (typeof path !== 'string' || !path) throw new AvatarNotice('Choose an image file.')
  const kind = await lstat(path)
  if (!kind.isFile()) throw new AvatarNotice('Choose an image file, not a folder or shortcut.')
  if (kind.size > AVATAR_MAX_BYTES) throw new AvatarNotice('Avatar images must be 512 KB or smaller.')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new AvatarNotice('Choose an image file.')
    if (stat.size > AVATAR_MAX_BYTES) throw new AvatarNotice('Avatar images must be 512 KB or smaller.')
    // One byte more than allowed tells a file that grew after the check.
    const buffer = Buffer.alloc(AVATAR_MAX_BYTES + 1)
    let length = 0
    for (;;) {
      const {bytesRead} = await file.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
      if (length === buffer.length) throw new AvatarNotice('Avatar images must be 512 KB or smaller.')
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, length)
  } finally { await file.close() }
}

export function installAvatars({win, trusted, session}) {
  // One cache for the current session: key `${uid}\n${hash}` -> data URL or
  // null (no avatar file, refused, or not an accepted image). Insertion order
  // is recency; the oldest entry goes first.
  let scope
  const current = () => {
    const s = session()
    if (!s?.live) return
    if (scope?.session !== s) {
      scope?.abort.abort()
      scope = {session: s, cache: new Map(), pending: new Map(), queue: [], running: 0, abort: new AbortController()}
    }
    return scope
  }
  function remember(sc, key, value) {
    sc.cache.delete(key)
    sc.cache.set(key, value)
    while (sc.cache.size > CACHE_ENTRIES) sc.cache.delete(sc.cache.keys().next().value)
  }
  const options = sc => ({signal: AbortSignal.any([sc.abort.signal, sc.session.abort.signal]), timeoutMs: 8000, idleTimeoutMs: 8000, maxSize: AVATAR_MAX_BYTES})
  function pump(sc) {
    while (sc.running < PARALLEL && sc.queue.length) {
      const job = sc.queue.shift()
      sc.running++
      job().finally(() => { sc.running--; if (scope === sc) pump(sc) })
    }
  }
  // Downloads one avatar; concurrent asks for the same key share the answer.
  function fetch(sc, uid, hash) {
    const key = `${uid}\n${hash}`
    if (sc.cache.has(key)) { const value = sc.cache.get(key); remember(sc, key, value); return Promise.resolve({value}) }
    if (sc.pending.has(key)) return sc.pending.get(key)
    if (sc.queue.length >= QUEUE) return Promise.resolve({value: null, retry: true})
    const answer = new Promise(resolve => {
      sc.queue.push(async () => {
        let result
        try {
          const bytes = await downloadAvatar(sc.session.client, uid, options(sc))
          result = {value: bytes ? imageDataURL(bytes) : null}
        } catch (err) {
          // Refusals and unaccepted images are remembered for this hash; a
          // flood wait or an interrupted transfer may be asked again later.
          const settled = err instanceof AvatarNotice || /maxSize/.test(String(err?.message)) || (typeof err?.code === 'number' && floodWaitMs(err) === undefined)
          result = {value: null, retry: !settled}
        }
        if (scope === sc) {
          sc.pending.delete(key)
          if (!result.retry) remember(sc, key, result.value)
        }
        resolve(result)
      })
    })
    sc.pending.set(key, answer)
    pump(sc)
    return answer
  }
  // A roster entry the page named by id and its session ref, still the same person.
  function person(sc, {id, ref, hash}) {
    const c = sc.session.client
    if (!Number.isSafeInteger(id) || typeof ref !== 'string' || typeof hash !== 'string') return
    const p = c.view.client(id), known = sc.session.recipients.get(id)
    if (!p || !known || known.ref !== ref || known.uid !== p.uid || known.name !== p.nickname) return
    if (typeof p.avatar !== 'string' || p.avatar !== hash || !HASH.test(hash) || typeof p.uid !== 'string') return
    return p
  }
  let changing = false
  async function upload(sc) {
    const result = await dialog.showOpenDialog(win, {title: 'Choose your avatar', buttonLabel: 'Use as avatar',
      properties: ['openFile', 'dontAddToRecent'], filters: [{name: 'Images (PNG, JPEG, WebP, GIF)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif']}]})
    if (result.canceled || result.filePaths.length !== 1) return {cancelled: true}
    if (scope !== sc || !sc.session.live) return {error: 'Not connected.'}
    let bytes, url
    try {
      bytes = await readImage(result.filePaths[0])
      url = imageDataURL(bytes)
    } catch (err) { return {error: err instanceof AvatarNotice ? err.message : 'Could not read this file. Choose a local image.'} }
    if (scope !== sc || !sc.session.live) return {error: 'Not connected.'}
    try {
      const {signal, timeoutMs, idleTimeoutMs} = options(sc)
      const hash = await uploadAvatar(sc.session.client, bytes, {signal, timeoutMs, idleTimeoutMs})
      remember(sc, `${sc.session.client.uid}\n${hash}`, url)
      return {value: {hash, size: bytes.length, type: url.slice(5, url.indexOf(';'))}}
    } catch (err) { return {error: refusal(err, 'Uploading an avatar')} }
  }
  async function remove(sc) {
    const c = sc.session.client, opts = {signal: sc.session.abort.signal, timeoutMs: 8000}
    try {
      const removed = await removeAvatar(c, opts)
      // The delete empties client_flag_avatar; make sure nobody keeps asking for it.
      if (c.view.self?.avatar) await updateClient(c, {avatar: ''}, opts)
      return {value: {removed}}
    } catch (err) { return {error: refusal(err, 'Removing your avatar')} }
  }
  ipcMain.handle('avatar', async (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    const sc = current()
    if (!sc) return {error: 'Not connected.'}
    if (op === 'get') {
      const p = arg && typeof arg === 'object' ? person(sc, arg) : undefined
      if (!p) return {value: null}
      return fetch(sc, p.uid, p.avatar)
    }
    if (op !== 'upload' && op !== 'remove') return {error: 'Unavailable'}
    if (changing) return {error: 'Still working on your previous avatar change.'}
    changing = true
    try { return op === 'upload' ? await upload(sc) : await remove(sc) }
    finally { changing = false }
  })
  return {
    // Disconnect: forget every image and stop transfers in flight.
    reset() {
      scope?.abort.abort()
      scope = undefined
    },
    size: () => scope?.cache.size ?? 0,
  }
}
