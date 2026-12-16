import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {ErrorCode, floodWaitMs, sendPluginCommand} from '@honeybbq/teamspeak'
import {createDirectory, downloadFile, getFileInfo, renameFile, uploadFile, deleteFile} from '@honeybbq/teamspeak/file/classic'

// Shared pins (Wave 030): one small file in a channel's own Files area,
// /.soundstage/pins.json. TeamSpeak 6 has no pinned-message API and keeps no
// chat history, so this is the only server-side place every member can read
// (beta15: guests may list and download any unlocked channel's files, even
// from another room) while only people the server lets upload there can
// change it (guests get 2568 on every upload). Personal pins never come
// here: they stay in the page's storage on this device (ui/pins.js).
//
// A change is written as a temporary file renamed over the old one (rename
// onto an existing name replaces it on beta15), then announced with an
// invisible plugin command (the official client shows nothing) so open
// Soundstage clients reload it. Every write reads the current file first
// and applies one change to it; two people changing pins within the same
// second can still lose one of the changes (last writer wins).
//
// The file comes from other people: everything in it is re-validated here
// and again in the page before it is shown (text only, http(s) links only).
export const PINS_DIR = '/.soundstage'
export const PINS_FILE = PINS_DIR + '/pins.json'
export const PINS_NOTICE = 'soundstage-pins/1'
export const MAX_PINS = 25, MAX_BYTES = 16384, MAX_LABEL = 40, MAX_TEXT = 500, MAX_URL = 2048
const COMMAND_MS = 15000
const counters = {reads: 0, writes: 0, notices: 0}
export const pinsActivity = () => ({...counters})

const chars = (s, n) => [...s].length <= n
const clean = (v, n) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, c => c === '\n' ? '\n' : ' ').trim() : ''
// The same rule as main.mjs open-external: canonical http(s), no
// credentials, no whitespace or control characters.
export function safeUrl(href) {
  if (typeof href !== 'string' || !href || href.length > MAX_URL || /[\s\x00-\x1f\x7f]/.test(href)) return null
  let url
  try { url = new URL(href) } catch { return null }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname || url.href !== href) return null
  return url.href
}
// One pin as it may be stored and shown, or null. Emoji: one short string
// (the page checks it against its emoji table and falls back to a pin).
export function cleanPin(p) {
  if (!p || typeof p !== 'object') return null
  const id = typeof p.id === 'string' && /^[0-9a-f]{16}$/.test(p.id) ? p.id : null
  const emoji = typeof p.emoji === 'string' && p.emoji.length <= 16 && !/[\s\p{Cc}]/u.test(p.emoji) ? p.emoji : ''
  const label = clean(p.label, 200).replace(/\s+/g, ' ')
  if (!id || !chars(label, MAX_LABEL)) return null
  const at = Number.isSafeInteger(p.at) && p.at > 0 ? p.at : 0
  const by = p.by && typeof p.by === 'object' ? {name: clean(p.by.name, 60).replace(/\s+/g, ' ').slice(0, 30), uid: typeof p.by.uid === 'string' && /^[A-Za-z0-9+/=]{1,64}$/.test(p.by.uid) ? p.by.uid : ''} : {name: '', uid: ''}
  if (p.kind === 'link') {
    const url = safeUrl(p.url)
    return url ? {id, kind: 'link', emoji, label, url, by, at} : null
  }
  if (p.kind === 'message') {
    const m = p.msg && typeof p.msg === 'object' ? p.msg : {}
    const text = clean(m.text, MAX_TEXT * 4)
    const author = clean(m.author, 60).replace(/\s+/g, ' ').slice(0, 30)
    if (!text || !chars(text, MAX_TEXT)) return null
    return {id, kind: 'message', emoji, label, msg: {author, at: Number.isSafeInteger(m.at) && m.at > 0 ? m.at : 0, text}, by, at}
  }
  return null
}
export function parsePins(bytes) {
  if (!bytes || bytes.length > MAX_BYTES) return {error: 'too-large'}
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

// One change applied to the current list: add (to the end), edit (emoji,
// label, link), remove, move up/down. Returns the new list or a refusal.
export function applyChange(pins, change, me) {
  const list = pins.map(p => ({...p}))
  const at = list.findIndex(p => p.id === change?.id)
  if (change?.type === 'add') {
    if (list.length >= MAX_PINS) return {error: 'full'}
    const pin = cleanPin({...change.pin, id: randomBytes(8).toString('hex'), by: me, at: Date.now()})
    if (!pin) return {error: 'invalid'}
    list.push(pin)
    return {pins: list, id: pin.id}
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
    const pin = cleanPin({...old, emoji: next.emoji ?? old.emoji, label: next.label ?? old.label, ...(old.kind === 'link' ? {url: next.url ?? old.url} : {})})
    if (!pin) return {error: 'invalid'}
    list[at] = pin
    return {pins: list}
  }
  return {error: 'invalid'}
}

function words(err, room) {
  if (err?.message === 'too-large') return 'Too large. Shorten the URL or use My pins.'
  if (err?.message === 'full') return `Shared pins in ${room} are full (${MAX_PINS}). Unpin one first, or use My pins.`
  if (err?.message === 'gone') return 'That pin was changed or removed by someone else. The list is up to date now.'
  if (err?.message === 'invalid') return 'That pin can’t be saved. Check the address and label.'
  if (err?.message === 'file-too-large') return `The shared pins file in ${room} is too large to read. Someone with file access can fix or remove it.`
  if (err?.message === 'unreadable') return `The shared pins file in ${room} can’t be read. Someone with file access can fix or remove it.`
  if (err?.message === 'locked') return `Join ${room} with its password first.`
  if (err?.code === ErrorCode.PermissionsClientInsufficient) return `This server doesn’t let you add files in ${room}, so you can’t change shared pins there. Use My pins instead.`
  if (err?.code === ErrorCode.ChannelInvalidPassword) return `Join ${room} with its password first.`
  if (err?.code === ErrorCode.ChannelNoFileTransferSupported) return `File transfers are turned off in ${room}, so it has no shared pins.`
  if (floodWaitMs(err) !== undefined) return 'TeamSpeak is limiting requests. Try again in a moment.'
  return 'Shared pins couldn’t be reached. Check the connection and try again.'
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

export function installPins({win, session}) {
  // One write at a time per connection; reads may run beside it.
  const queues = new WeakMap()
  function context(cid) {
    const s = session()
    if (!s?.live) throw fail('offline')
    const id = typeof cid === 'string' && /^\d{1,20}$/.test(cid) ? BigInt(cid) : null
    const ch = id === null ? null : s.client.view.channel(id)
    if (!ch) throw fail('invalid')
    const password = s.secrets().channelPasswords.get(cid) ?? ''
    if (ch.hasPassword && !password && s.client.channelID !== id) throw fail('locked')
    return {s, c: s.client, cid: id, room: '#' + ch.name, options: {password, signal: s.abort.signal, timeoutMs: COMMAND_MS}}
  }
  async function load({c, cid, options}) {
    counters.reads++
    let info
    try { info = await paced(() => getFileInfo(c, cid, PINS_FILE, options), options.signal) } catch (err) { if (missing(err)) return {pins: [], at: 0}; throw err }
    if (Number(info.size) > MAX_BYTES) throw fail('file-too-large')
    if (!Number(info.size)) return {pins: [], at: info.modifiedAt?.getTime() ?? 0}
    const bytes = await paced(() => downloadFile(c, cid, PINS_FILE, {...options, idleTimeoutMs: COMMAND_MS}), options.signal)
    const parsed = parsePins(bytes)
    if (parsed.error) throw fail(parsed.error === 'too-large' ? 'file-too-large' : 'unreadable')
    return {pins: parsed.pins, at: info.modifiedAt?.getTime() ?? 0, skipped: parsed.skipped}
  }
  async function write(ctx, change) {
    const {s, c, cid, options} = ctx
    const previous = queues.get(s) ?? Promise.resolve()
    let release
    const mine = new Promise(r => { release = r })
    queues.set(s, previous.then(() => mine))
    await previous
    try {
      // An unreadable file is never overwritten by itself (someone with file
      // access fixes or removes it).
      const current = await load(ctx)
      const me = c.view.client(c.clientID)
      const next = applyChange(current.pins, change, {name: me?.nickname ?? '', uid: typeof me?.uid === 'string' ? me.uid : ''})
      if (next.error) throw fail(next.error)
      const bytes = encodePins(next.pins)
      if (bytes.length > MAX_BYTES) throw fail('too-large')
      counters.writes++
      try { await paced(() => createDirectory(c, cid, PINS_DIR, options), options.signal) } catch (err) { if (err.code !== ErrorCode.FileAlreadyExists) throw err }
      const temp = `${PINS_DIR}/pins.${randomBytes(6).toString('hex')}.tmp`
      await paced(() => uploadFile(c, cid, temp, bytes, {...options, size: bytes.length, overwrite: false, resume: false, idleTimeoutMs: COMMAND_MS}), options.signal)
      try { await paced(() => renameFile(c, cid, temp, PINS_FILE, options), options.signal) } catch (err) {
        await deleteFile(c, cid, temp, options).catch(() => {})
        throw err
      }
      // Tell open Soundstage clients (whole server: people reading this
      // channel's chat from elsewhere too). Best effort: they also reload
      // whenever they open the channel.
      counters.notices++
      void sendPluginCommand(c, PINS_NOTICE, JSON.stringify({cid: String(cid)}), 'server').catch(() => {})
      return {pins: next.pins, id: next.id}
    } finally { setTimeout(release, 300) }
  }
  // Notices from other Soundstage clients: reload that channel's pins if
  // the page shows it (the page decides). Never trusted beyond the id.
  function bindSession(s) {
    s.client.on('pluginCommand', ({name, data, invokerID}) => {
      if (name !== PINS_NOTICE || s !== session() || !s.live || win.isDestroyed()) return
      let cid
      try { cid = JSON.parse(String(data).slice(0, 200))?.cid } catch { return }
      if (typeof cid !== 'string' || !/^\d{1,20}$/.test(cid)) return
      win.webContents.send('pins-event', {cid, self: invokerID === s.client.clientID})
    })
  }
  async function handle(e, op, arg) {
    const cid = typeof arg?.cid === 'string' ? arg.cid : ''
    let ctx
    try {
      ctx = context(cid)
      if (op === 'read') return await load(ctx)
      if (op === 'write') {
        const change = arg?.change
        if (!change || typeof change !== 'object' || !['add', 'edit', 'remove', 'move'].includes(change.type)) return {error: 'Invalid request'}
        return await write(ctx, change)
      }
      return {error: 'Invalid request'}
    } catch (err) {
      if (err?.message === 'offline') return {error: 'Not connected.'}
      if (err?.message === 'invalid' && !ctx) return {error: 'That channel is gone.'}
      return {error: words(err, ctx?.room ?? 'this channel'), code: typeof err?.code === 'number' ? err.code : err?.message ?? null}
    }
  }
  return {handle, bindSession}
}
