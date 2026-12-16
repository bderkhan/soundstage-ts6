// Saved server passwords (and opt-in channel passwords), main process only.
//
// <userData>/server-passwords.bin: one safeStorage ciphertext (Windows data
// protection, macOS Keychain, Linux Secret Service/KWallet) of
//   {v:1, entries:{[endpoint]:{password, savedAt, channels?:{[cid]:{password, name, savedAt}}}}}
// written 0600 by temp + fsync + rename after a decrypt-and-compare check,
// created on the first save only and removed when the last entry goes.
// Never plain text: without a system keyring (Linux basic_text) entries live
// in memory for this run only.
//
// The key is the endpoint main computes from the address (ui/endpoint.js),
// never one the page names: a password is only ever sent to the destination
// it was accepted by. Only passwords a server accepted are saved (main.mjs
// calls remember() after a successful handshake / join). The page learns
// booleans only ({saved:true} per address); passwords never leave this
// process except into the TeamSpeak handshake.
import {app, ipcMain, safeStorage} from 'electron'
import {constants, promises as fs} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {basename, dirname, join} from 'node:path'
import {endpoint} from './ui/endpoint.js'

const FILE = 'server-passwords.bin'
const MAX_ENTRIES = 256
const MAX_CHANNELS = 64
const MAX_PASSWORD = 512
const MAX_STORE = 65536
const MAX_ADDRESSES = 256
const CHANNEL_ID = /^\d{1,20}$/

const reasons = {
  basic: 'Saved for this session only: no system keyring (such as GNOME Keyring or KWallet) is available, and Soundstage never stores passwords in plain text.',
  keychain: 'Saved for this session only: this system has no secure storage available.',
  refused: 'Saved for this session only: the system keyring refused to save it.',
}
const locks = {
  keyring: 'Saved passwords exist, but the system keyring they need is unavailable right now. Enter the password to connect; the saved ones are kept.',
  restart: 'Saved passwords exist, but Soundstage started without access to a system keyring, so it cannot read them. Enter the password to connect; the saved ones are kept for when your keyring is back.',
  unreadable: 'Saved passwords could not be decrypted (they were saved by another user account, PC or keyring). They are kept aside; new passwords you save start a fresh list.',
}

const cleanPassword = value => typeof value === 'string' && value.length > 0 && value.length <= MAX_PASSWORD && !value.includes('\0') ? value : null
const cleanName = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim().slice(0, 40) : ''

function decode(text) {
  const data = JSON.parse(text)
  if (data?.v !== 1 || !data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) throw Error('format')
  const entries = new Map()
  for (const [key, row] of Object.entries(data.entries).slice(0, MAX_ENTRIES)) {
    if (endpoint(key) !== key || !row || typeof row !== 'object') continue
    const channels = new Map()
    for (const [cid, c] of Object.entries(row.channels ?? {}).slice(0, MAX_CHANNELS)) {
      const password = cleanPassword(c?.password)
      if (CHANNEL_ID.test(cid) && password) channels.set(cid, {password, name: cleanName(c.name), savedAt: Number(c.savedAt) || 0})
    }
    const password = row.password === '' ? '' : cleanPassword(row.password)
    if (password === null || (!password && !channels.size)) continue
    entries.set(key, {password, savedAt: Number(row.savedAt) || 0, channels})
  }
  return entries
}
function encode(entries) {
  const out = {}
  for (const [key, e] of entries) {
    out[key] = {password: e.password, savedAt: e.savedAt}
    if (e.channels.size) out[key].channels = Object.fromEntries([...e.channels].map(([cid, c]) => [cid, {password: c.password, name: c.name, savedAt: c.savedAt}]))
  }
  return JSON.stringify({v: 1, entries: out})
}
const same = (a, b) => encode(a) === encode(b)
function copy(entries) {
  return new Map([...entries].map(([k, e]) => [k, {...e, channels: new Map([...e.channels].map(([c, v]) => [c, {...v}]))}]))
}

async function replaceFile(target, data) {
  await fs.mkdir(dirname(target), {recursive: true})
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  const handle = await fs.open(temp, 'wx', 0o600)
  try { await handle.writeFile(data); await handle.sync() }
  catch (error) { await handle.close(); await fs.rm(temp, {force: true}); throw error }
  await handle.close()
  try { await fs.rename(temp, target) } catch (error) { await fs.rm(temp, {force: true}); throw error }
  await fs.chmod(target, 0o600).catch(() => {})
}
async function readBounded(file) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_STORE) throw Error('unsafe')
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const data = Buffer.alloc(MAX_STORE + 1)
    const {bytesRead} = await handle.read(data, 0, data.length, 0)
    if (bytesRead > MAX_STORE) throw Error('size')
    return data.subarray(0, bytesRead)
  } finally { await handle.close() }
}

export function createServerPasswords({userData} = {}) {
  // entries: endpoint -> {password, savedAt, channels:Map(cid -> {password, name, savedAt})}
  let entries = new Map(), mode, reason, locked, loading, queue = Promise.resolve()
  const file = () => join(userData ?? app.getPath('userData'), FILE)

  function storage() {
    const available = safeStorage.isEncryptionAvailable()
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return ['memory-only', 'basic']
    return available ? ['encrypted'] : ['memory-only', 'keychain']
  }
  async function exists(path) {
    try { await fs.lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }
  async function load() {
    entries = new Map(); locked = undefined
    ;[mode, reason] = storage()
    const present = await exists(file())
    if (!present) return
    // Saved passwords need the keyring they were saved with: never touch the file.
    if (mode === 'memory-only') { locked = reason === 'basic' ? 'restart' : 'keyring'; return }
    try { entries = decode(safeStorage.decryptString(await readBounded(file()))) }
    catch { locked = 'unreadable' }
  }
  const ready = () => loading ??= load().catch(error => { loading = undefined; throw error })

  // One change at a time, in order.
  function serial(run) {
    const next = queue.then(run, run)
    queue = next.catch(() => {})
    return next
  }
  // Encrypts, proves the ciphertext decrypts to the same list, then replaces
  // the file atomically (or removes it when the list is empty).
  async function persist(next) {
    if (mode !== 'encrypted' || locked === 'keyring' || locked === 'restart') return
    if (locked === 'unreadable') {
      // Kept aside for a later recovery, never deleted.
      await fs.rename(file(), join(dirname(file()), `server-passwords-unreadable-${Date.now()}.bin`)).catch(error => { if (error.code !== 'ENOENT') throw error })
      locked = undefined
    }
    if (!next.size) { await fs.rm(file(), {force: true}); return }
    const blob = safeStorage.encryptString(encode(next))
    if (blob.length > MAX_STORE || !same(decode(safeStorage.decryptString(blob)), next)) throw Error('Verification failed')
    await replaceFile(file(), blob)
  }
  async function commit(next) {
    try { await persist(next) }
    catch {
      // The keyring refused: keep it for this run only, say so.
      if (mode === 'encrypted') { mode = 'memory-only'; reason = 'refused' }
    }
    entries = next
  }

  // ---- Main-process API (passwords never leave this process).
  async function lookup(address) {
    await ready()
    const key = endpoint(address)
    const e = key && entries.get(key)
    return e ? {password: e.password, channels: new Map([...e.channels].map(([c, v]) => [c, {password: v.password, name: v.name}]))} : null
  }
  async function channelPassword(address, cid) {
    if (typeof cid !== 'string' || !CHANNEL_ID.test(cid)) return ''
    return (await lookup(address))?.channels.get(cid)?.password ?? ''
  }
  // A saved channel password for a bookmark's default channel, by name.
  async function defaultChannelPassword(address, name) {
    const wanted = cleanName(name).toLocaleLowerCase()
    if (!wanted) return ''
    for (const c of (await lookup(address))?.channels.values() ?? []) if (c.name.toLocaleLowerCase() === wanted) return c.password
    return ''
  }
  function remember(address, password) {
    return serial(async () => {
      await ready()
      const key = endpoint(address), clean = cleanPassword(password)
      if (!key || !clean) return false
      const next = copy(entries), old = next.get(key)
      if (old?.password === clean) return true
      if (!old && next.size >= MAX_ENTRIES) next.delete([...next].sort((a, b) => a[1].savedAt - b[1].savedAt)[0][0])
      next.set(key, {password: clean, savedAt: Date.now(), channels: old?.channels ?? new Map()})
      await commit(next)
      return true
    })
  }
  function rememberChannel(address, cid, name, password) {
    return serial(async () => {
      await ready()
      const key = endpoint(address), clean = cleanPassword(password)
      if (!key || !clean || typeof cid !== 'string' || !CHANNEL_ID.test(cid)) return false
      const next = copy(entries), e = next.get(key) ?? {password: '', savedAt: Date.now(), channels: new Map()}
      if (e.channels.get(cid)?.password === clean && e.channels.get(cid).name === cleanName(name)) return true
      e.channels.delete(cid)
      if (e.channels.size >= MAX_CHANNELS) e.channels.delete(e.channels.keys().next().value)
      e.channels.set(cid, {password: clean, name: cleanName(name), savedAt: Date.now()})
      if (!next.has(key) && next.size >= MAX_ENTRIES) return false
      next.set(key, e)
      await commit(next)
      return true
    })
  }
  function forgetChannel(address, cid) {
    return serial(async () => {
      await ready()
      const key = endpoint(address), e = key && entries.get(key)
      if (!e?.channels.has(cid)) return false
      const next = copy(entries), n = next.get(key)
      n.channels.delete(cid)
      if (!n.password && !n.channels.size) next.delete(key)
      await commit(next)
      return true
    })
  }
  function remove(address) {
    return serial(async () => {
      await ready()
      const key = endpoint(address)
      if (!key || !entries.has(key)) return false
      const next = copy(entries)
      next.delete(key)
      await commit(next)
      return true
    })
  }
  // "Forget saved passwords": everything, including an unreadable file
  // (moved aside, never deleted).
  function forgetAll() {
    return serial(async () => {
      await ready()
      if (locked === 'keyring' || locked === 'restart') return false
      await commit(new Map())
      return true
    })
  }
  async function state(arg) {
    await ready()
    const list = Array.isArray(arg?.addresses) ? arg.addresses.slice(0, MAX_ADDRESSES) : []
    return {
      storage: mode, note: reason && mode === 'memory-only' ? reasons[reason] : null,
      locked: !!locked, lockNote: locked ? locks[locked] : null,
      // One boolean per address asked about, in order: a saved server password.
      saved: list.map(a => { const e = typeof a === 'string' && entries.get(endpoint(a)); return !!e?.password }),
      // Encrypted by Windows / your system keyring, for the Remember copy.
      by: mode === 'encrypted' ? (process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'keychain' : 'keyring') : 'session',
    }
  }

  function install({trusted}) {
    ipcMain.handle('server-passwords', async (e, op, arg) => {
      if (!trusted(e)) return {error: 'Unavailable'}
      try {
        if (op === 'state') return {value: await state(arg)}
        // The saved server list lives in the page's localStorage, which
        // Chromium writes in rate-limited batches; write it now so a crash
        // right after Add/Edit/Forget/reorder keeps the change (QA LOW-1).
        if (op === 'flush') { e.sender.session.flushStorageData(); return {value: true} }
        if (op === 'remove') {
          if (typeof arg?.address !== 'string') return {error: 'Invalid request.'}
          const removed = await remove(arg.address)
          return {value: {removed, ...(await state({addresses: [arg.address]}))}}
        }
        if (op === 'forget-all') return {value: {forgotten: await forgetAll(), ...(await state())}}
        // Save without joining / Edit › Change (wave028-ux §3.6, §3.7): a
        // typed password, encrypted like an accepted one. The server checks it
        // at the next join; a refused one is asked for again, never dropped.
        if (op === 'save') {
          if (typeof arg?.address !== 'string' || typeof arg?.password !== 'string' || arg.password.length > 512) return {error: 'Invalid request.'}
          if (locked) return {error: locks[locked]}
          const saved = await remember(arg.address, arg.password)
          return saved ? {value: {saved, ...(await state({addresses: [arg.address]}))}} : {error: 'Enter a password to save.'}
        }
        return {error: 'Unavailable'}
      } catch {
        // Fixed wording: nothing about the file or its contents.
        return {error: 'Saved passwords are unavailable right now.'}
      }
    })
  }
  return {install, lookup, channelPassword, defaultChannelPassword, remember, rememberChannel, forgetChannel, remove, forgetAll, state}
}
