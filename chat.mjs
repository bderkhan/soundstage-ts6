import {randomUUID} from 'node:crypto'
import {ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {chatOver} from './session.mjs'
import {FileNotice, uploadInternal} from './channel-files.mjs'

// Composer, main side (Wave 030): what became of a message, and a pasted
// picture posted to your channel's Files.
//
// A send ends one of three ways, and the page may only offer Retry when the
// text certainly did not go out:
//   refused  the server answered with an error, or the recipient or room is
//            gone (checked here before anything is written)
//   unsent   there was no connection to write it to
//   unknown  it was written and no answer came back: it may be delivered
// {error, delivery, code, waitMs?} (error reads on after "Not sent · ") or null once the server accepted it.
export async function sendChat(session, arg) {
  if (!session?.live) return {error: 'you’re not connected.', delivery: 'unsent', code: 'offline'}
  const {text, room, ref} = arg ?? {}
  if (typeof text !== 'string' || !text.trim() || typeof room !== 'string') return {error: 'there is nothing to send.', delivery: 'refused', code: 'empty'}
  const over = chatOver(text)
  if (over > 0) return {error: `it’s ${over.toLocaleString('en-US')} byte${over === 1 ? '' : 's'} too long. Shorten it to send.`, delivery: 'refused', code: ErrorCode.ParameterInvalidSize}
  if (room.startsWith('dm:') ? session.bound({room, ref}) === undefined : room !== 'server' && room !== String(session.client.channelID))
    return room.startsWith('dm:') ? {error: GONE, delivery: 'refused', code: 'gone'} : {error: MOVED, delivery: 'refused', code: 'moved'}
  let written = false
  try {
    await session.action('chat', {text, room, ref, onSent: () => { written = true }})
    return null
  } catch (err) {
    if (typeof err?.code === 'number') {
      const waitMs = floodWaitMs(err)
      return {error: refusal(err, room), delivery: 'refused', code: err.code, ...(waitMs === undefined ? {} : {waitMs})}
    }
    if (!written) return {error: 'the connection dropped before it was sent.', delivery: 'unsent', code: 'offline'}
    return {error: err?.name === 'CommandTimeoutError' ? 'the server didn’t answer.' : 'connection dropped while sending.', delivery: 'unknown', code: 'timeout'}
  }
}
const GONE = 'they left the server or changed identity.'
const MOVED = 'you’re in another channel now.'
function refusal(err, room) {
  const wait = floodWaitMs(err)
  if (wait !== undefined) return 'the server says you’re sending too fast.'
  switch (err.code) {
    case ErrorCode.PermissionsClientInsufficient: return room === 'server' ? 'only server admins can broadcast to the whole server.' : room.startsWith('dm:') ? 'the server doesn’t let you message them.' : 'the server doesn’t let you write in this channel.'
    case ErrorCode.ClientInvalidID: return GONE
    case ErrorCode.ParameterInvalidSize: return 'the server says it’s too long.'
    default: return 'the server refused it.'
  }
}

// ---- Pasted picture
//
// Ctrl+V in the composer (a trusted paste event, checked in the preload) is
// the only thing that reads the clipboard, its picture only, here in main.
// The page gets a small preview and a ref; it can post that picture or drop
// it, never hand over other bytes. Posting uploads one new PNG to the top of
// the channel's Files (never replacing a file), then writes a separate line
// in the same channel. Nothing is tried before the user presses Upload, so a
// missing upload right is the server's own refusal at that moment.
const SIDE_MAX = 16384, PIXELS_MAX = 40e6, BYTES_MAX = 20e6, RAW_MAX = 200e6, PREVIEW = {width: 640, height: 400}
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// What the bytes say they are: the PNG signature, then IHDR's size.
export function pngSize(b) {
  if (!(b?.length > 57) || PNG.some((x, i) => b[i] !== x) || b.toString('latin1', 12, 16) !== 'IHDR') return null
  return {width: b.readUInt32BE(16), height: b.readUInt32BE(20)}
}
const two = n => String(n).padStart(2, '0')
export function pictureName(d) {
  return `Screenshot_${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`
}
export const sizeText = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`
// The line other clients show as plain text; ui/composer.js adds Show in Files.
export const pictureLine = p => `[Soundstage Picture] ${p.name} · ${p.width}×${p.height} · ${sizeText(p.bytes)} · in this channel’s Files`

// clipboard and nativeImage: Electron's (main.mjs passes them). Electron 45's
// clipboard is asynchronous and has no readImage.
export function installPaste({session, clipboard, nativeImage}) {
  let staged = null   // the one picture being previewed
  let turn = 0        // a later paste, discard or disconnect beats a slow read
  function drop(ref) {
    if (ref === undefined) turn++
    if (!staged || (ref !== undefined && staged.ref !== ref)) return
    staged.controller?.abort()
    staged = null
  }
  // The clipboard's PNG bytes (Chromium offers any copied bitmap as PNG), or
  // null. No other type is ever asked for.
  async function clipboardPng() {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('image/png')) continue
      const blob = await item.getType('image/png')
      return blob.size > RAW_MAX ? {large: true} : Buffer.from(await blob.arrayBuffer())
    }
    return null
  }
  async function read() {
    const s = session()
    if (!s?.live) return {error: 'Not connected.'}
    if (staged?.controller) return {error: 'Finish the upload in progress first.'}
    drop()
    const mine = turn, cid = s.client.channelID
    let raw
    try { raw = await clipboardPng() } catch { return {error: 'The clipboard can’t be read. Copy the picture again.'} }
    if (mine !== turn || session() !== s || !s.live || s.client.channelID !== cid) return {error: 'Paste the picture again.', gone: true}
    if (!raw) return {error: 'No picture on the clipboard. To share a file, drop it on the chat.'}
    // The header says how big it decodes: checked before anything is decoded.
    const claim = raw.large ? null : pngSize(raw)
    if (raw.large || (claim && (claim.width > SIDE_MAX || claim.height > SIDE_MAX || claim.width * claim.height > PIXELS_MAX))) return {error: 'This picture is too large to paste. Save it and upload the file instead.'}
    const image = claim && nativeImage.createFromBuffer(raw)
    if (!image || image.isEmpty()) return {error: 'This picture can’t be read.'}
    // Always a fresh PNG: nothing else the clipboard held (metadata) is kept.
    const png = image.toPNG(), seen = pngSize(png)
    if (!seen) return {error: 'This picture can’t be read.'}
    if (png.length > BYTES_MAX) return {error: `This picture is ${sizeText(png.length)}. Pasted pictures can be up to ${sizeText(BYTES_MAX)}.`}
    const scale = Math.min(1, PREVIEW.width / seen.width, PREVIEW.height / seen.height)
    const small = scale < 1 ? image.resize({width: Math.max(1, Math.round(seen.width * scale)), height: Math.max(1, Math.round(seen.height * scale)), quality: 'good'}) : image
    const ch = s.client.view.channel(cid)
    staged = {ref: randomUUID(), session: s, cid, png, ...seen, bytes: png.length, base: pictureName(new Date()), preview: small.toDataURL()}
    return {ref: staged.ref, channel: String(cid), channelName: String(ch?.name ?? 'channel').slice(0, 64), locked: !!ch?.hasPassword,
      name: staged.base + '.png', width: seen.width, height: seen.height, bytes: png.length, preview: staged.preview}
  }
  // {error, ...}: not posted, the picture stays for another try.
  // {name, text, chat}: it is in Files; chat is null once the line was sent,
  // else sendChat's answer, and the page keeps `text` to copy or retry.
  async function post(ref) {
    const p = staged, s = session()
    if (!p || p.ref !== ref) return {error: 'Paste the picture again.', gone: true}
    if (p.controller) return {error: 'Already uploading.'}
    if (!s?.live || s !== p.session) { drop(); return {error: 'Not connected.', gone: true} }
    if (s.client.channelID !== p.cid) return {error: 'You’re in another channel now. Paste the picture again.', gone: true}
    const room = `#${s.client.view.channel(p.cid)?.name ?? 'channel'}`
    const controller = p.controller = new AbortController()
    // The password a successful join used, as clips.mjs does (RAM only).
    const password = s.secrets().channelPasswords.get(String(p.cid))
    let name
    try {
      for (let n = 1; !name; n++) {
        const leaf = n > 1 ? `${p.base}-${n}.png` : `${p.base}.png`
        try {
          await uploadInternal(s, p.cid, '/' + leaf, p.png, {password, signal: controller.signal, size: p.bytes})
          name = leaf
        } catch (err) { if (err?.code !== ErrorCode.FileAlreadyExists || n >= 10) throw err }
      }
    } catch (err) {
      if (controller.signal.aborted) return {cancelled: true, error: `Upload stopped. Part of it may be in ${room}’s Files.`}
      return {error: uploadWords(err, room)}
    } finally { p.controller = undefined }
    if (staged === p) staged = null
    const text = pictureLine({...p, name})
    return {name, text, channel: String(p.cid), chat: await sendChat(session() === s ? s : null, {text, room: String(p.cid)})}
  }
  function handle(_e, op, arg) {
    if (op === 'read') return read()
    if (op === 'post') return post(arg)
    if (op === 'cancel') { if (staged?.ref === arg) staged.controller?.abort(); return {} }
    if (op === 'discard') { if (typeof arg === 'string') drop(arg); return {} }
    return {error: 'Unavailable'}
  }
  return {handle, reset: () => drop()}
}
function uploadWords(err, room) {
  if (err instanceof FileNotice) return err.message
  if (floodWaitMs(err) !== undefined) return 'The server asked you to slow down. Try again in a moment.'
  switch (err?.code) {
    case ErrorCode.PermissionsClientInsufficient:
    case ErrorCode.FileInvalidPermissions: return `The server doesn’t let you upload files in ${room}. Ask a server admin for file access.`
    case ErrorCode.ChannelInvalidPassword: return `${room}’s files need the channel password. Upload it from Files, which asks for it.`
    case ErrorCode.ChannelNoFileTransferSupported: return `File transfers are turned off in ${room}.`
    case ErrorCode.FileTransferServerQuotaExceeded:
    case ErrorCode.FileTransferClientQuotaExceeded:
    case ErrorCode.FileTransferLimitReached: return 'The server’s file storage limit is reached.'
    default: return `The upload failed. Check ${room}’s Files before you try again.`
  }
}
