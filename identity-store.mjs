// Local TeamSpeak identities: several named key pairs per profile, encrypted
// together with the OS keychain (DPAPI on Windows, Secret Service/KWallet on
// Linux) in identities.bin, or kept in memory only when no keychain is
// available. Never written in plain text. A profile from before multiple
// identities (one key pair in identity.bin) is migrated once, losslessly, as
// "Default"; the old file is removed only after the new store is written and
// read back.
// The renderer sees safe metadata only: ids, labels, UIDs, levels, storage
// mode and lock state. Private keys and `export()` never cross IPC or reach a
// log; an export file is written here from a native Save dialog the user chose.
import {app, dialog, ipcMain, safeStorage} from 'electron'
import {generateIdentity, parseIdentity, MAX_SECURITY_LEVEL} from '@honeybbq/teamspeak/client'
import {UIDAlgorithm} from '@honeybbq/teamspeak'
import {constants, promises as fs} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {basename, dirname, join, resolve} from 'node:path'
// TeamSpeak 3/6 .ini files and the official TeamSpeak 6 client's settings.db
// (read-only, on a user click): private keys stay in this process.
import {readTeamSpeakIdentity, scanTeamSpeak, teamSpeakIni, ImportRefused} from './identity-import-ts.mjs'

const START_LEVEL = 10
// Each level doubles the expected work; 32 is hours at most on a desktop CPU.
const UPGRADE_CAP = Math.min(32, MAX_SECURITY_LEVEL)
// An exported identity is about 70 bytes; a ciphertext a little more.
const MAX_FILE = 4096
// The whole encrypted store: MAX_IDENTITIES entries of about 150 bytes each.
const MAX_STORE = 65536
const MAX_IDENTITIES = 16
const LABEL_MAX = 40
const ID = /^[0-9a-f]{16}$/
const IMPORT_WINDOW = 120000
const reasons = {
  keychain: 'This system has no secure storage available (keychain or Windows data protection). Your identities are kept in memory only and are lost when Soundstage quits. Export them to keep them.',
  basic: 'No system keyring (such as GNOME Keyring or KWallet) is available. Soundstage never stores identities in plain text, so they are kept in memory only and lost when Soundstage quits. Export them to keep them.',
  refused: 'The system keyring refused to save your identities. They are kept in memory only and lost when Soundstage quits. Export them to keep them.',
}
const locks = {
  unreadable: 'Soundstage found saved identities but could not decrypt them. The file may be damaged, or it was saved by another user account or keyring.',
  keyring: 'Saved identities exist, but the system keyring they need is unavailable right now. Unlock or start your keyring and select Try again, or use a temporary identity.',
  // Linux picks basic_text once at startup: no retry can reach a keyring in this run.
  restart: 'Saved identities exist, but Soundstage started without access to a system keyring (such as GNOME Keyring or KWallet), so it cannot unlock them. Make sure your keyring is running and unlocked, then quit and reopen Soundstage. Until then you can import a backup or use a temporary identity; the saved identities are kept.',
  unsafe: 'The saved identity file is not a regular file, so Soundstage will not read it.',
}
const LOCKED = 'Your saved identities are locked. Try again, import a backup or use a new identity.'

class Refusal extends Error {}
const refuse = message => { throw new Refusal(message) }
const uid = id => id.uid(UIDAlgorithm.SHA256)

// A name: trimmed, 1 to 40 characters, no control or text-direction characters.
function cleanLabel(value) {
  if (typeof value !== 'string') return
  const text = value.trim().normalize('NFC'), length = [...text].length
  if (!length || length > LABEL_MAX || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text)) return
  return text
}

// Reads one regular file, never through a link, never more than `max` bytes.
async function readBounded(file, max = MAX_FILE) {
  const stat = await fs.lstat(file)
  if (stat.isSymbolicLink()) refuse('Choose the identity file itself, not a link or shortcut to it.')
  if (!stat.isFile()) refuse('Choose a single identity file, not a folder or device.')
  if (stat.size > max) refuse('That file is too large to be a TeamSpeak identity.')
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.ino !== stat.ino || opened.size > max) refuse('The file changed while it was being read. Try again.')
    const data = Buffer.alloc(max + 1)
    const {bytesRead} = await handle.read(data, 0, data.length, 0)
    if (bytesRead > max) refuse('That file is too large to be a TeamSpeak identity.')
    return data.subarray(0, bytesRead)
  } finally { await handle.close() }
}

// Private (0600) temporary file beside the target, synced, then renamed over
// it, so a crash leaves either the old or the new file, never a partial one.
async function replaceFile(target, data) {
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  const handle = await fs.open(temp, 'wx', 0o600)
  try { await handle.writeFile(data); await handle.sync() }
  catch (error) { await handle.close(); await fs.rm(temp, {force: true}); throw error }
  await handle.close()
  try { await fs.rename(temp, target) } catch (error) { await fs.rm(temp, {force: true}); throw error }
  await fs.chmod(target, 0o600).catch(() => {})
}

// Store format (inside the ciphertext only):
// {v:1, defaultId, identities:[{id, label, key: Identity.export()}]}
function encode({entries, defaultId}) {
  return JSON.stringify({v: 1, defaultId, identities: entries.map(e => ({id: e.id, label: e.label, key: e.key.export()}))})
}
function decode(text) {
  const data = JSON.parse(text)
  if (data?.v !== 1 || !Array.isArray(data.identities) || !data.identities.length || data.identities.length > MAX_IDENTITIES) throw Error('format')
  const entries = [], ids = new Set(), uids = new Set()
  for (const row of data.identities) {
    const label = cleanLabel(row?.label)
    if (typeof row?.id !== 'string' || !ID.test(row.id) || ids.has(row.id) || !label || typeof row.key !== 'string') throw Error('entry')
    const key = parseIdentity(row.key)
    if (uids.has(uid(key))) throw Error('duplicate')
    ids.add(row.id); uids.add(uid(key))
    entries.push({id: row.id, label, key})
  }
  return {entries, defaultId: ids.has(data.defaultId) ? data.defaultId : entries[0].id}
}
const same = (a, b) => a.entries.length === b.entries.length && a.defaultId === b.defaultId &&
  a.entries.every((e, i) => e.id === b.entries[i].id && e.label === b.entries[i].label && uid(e.key) === uid(b.entries[i].key) && e.key.securityLevel() === b.entries[i].key.securityLevel())
const newId = () => randomBytes(8).toString('hex')
// A file name for an export: the label's plain letters and digits only.
const slug = label => label.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase()

export function createIdentityStore() {
  // entries: [{id, label, key}] in list order; defaultId: one of their ids.
  // claimed: the id the latest connection uses (meaningful while busy()).
  let entries = [], defaultId, mode, reason, locked, lockedFile, loading, upgrade, pending, task, claimed, legacyLeft = false
  const storeFile = () => join(app.getPath('userData'), 'identities.bin')
  const legacyFile = () => join(app.getPath('userData'), 'identity.bin')
  const find = id => typeof id === 'string' ? entries.find(e => e.id === id) : undefined

  function storage() {
    // Electron 45 reports no encryption for Linux basic_text; name that cause first.
    const available = safeStorage.isEncryptionAvailable()
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return ['memory-only', 'basic']
    return available ? ['encrypted'] : ['memory-only', 'keychain']
  }
  async function exists(path) {
    try { await fs.lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }
  // Encrypts, proves the ciphertext decrypts to the same identities, then
  // atomically replaces identities.bin. A migrated identity.bin goes only after.
  async function persist(next) {
    const blob = safeStorage.encryptString(encode(next))
    if (blob.length > MAX_STORE || !same(decode(safeStorage.decryptString(blob)), next)) throw Error('Verification failed')
    await replaceFile(storeFile(), blob)
    if (legacyLeft) { await fs.rm(legacyFile(), {force: true}).catch(() => {}); legacyLeft = false }
  }
  function apply(next) { entries = next.entries; defaultId = next.defaultId }
  // Saves a changed list (encrypted mode) and only then uses it.
  async function save(next, failure = 'Could not save to secure storage. Nothing was changed.') {
    if (mode === 'encrypted') { try { await persist(next) } catch { refuse(failure) } }
    apply(next)
  }
  async function fresh() {
    const id = newId()
    return {entries: [{id, label: 'Default', key: await generateIdentity(START_LEVEL)}], defaultId: id}
  }
  async function load() {
    entries = []; defaultId = locked = lockedFile = undefined; legacyLeft = false
    ;[mode, reason] = storage()
    const store = await exists(storeFile()), legacy = !store && await exists(legacyFile())
    if (mode === 'memory-only') {
      // Saved identities need the keyring they were saved with: never replace them silently.
      if (store || legacy) { locked = reason === 'basic' ? 'restart' : 'keyring'; lockedFile = store ? storeFile() : legacyFile() }
      else apply(await fresh())
      return
    }
    const file = store ? storeFile() : legacyFile()
    if (!store && !legacy) {
      const next = await fresh()
      try { await persist(next) } catch { mode = 'memory-only'; reason = 'refused' }
      return apply(next)
    }
    let data
    try { data = await readBounded(file, store ? MAX_STORE : MAX_FILE) }
    catch (error) { locked = error instanceof Refusal ? 'unsafe' : 'unreadable'; lockedFile = file; return }
    if (store) {
      try { apply(decode(safeStorage.decryptString(data))) } catch { locked = 'unreadable'; lockedFile = file }
      return
    }
    // Migration: the single saved identity becomes "Default", byte for byte
    // the same key pair and security level. If the new store cannot be
    // written, identity.bin stays and the next save (or launch) tries again.
    let key
    try { key = parseIdentity(safeStorage.decryptString(data)) } catch { locked = 'unreadable'; lockedFile = file; return }
    const id = newId(), next = {entries: [{id, label: 'Default', key}], defaultId: id}
    legacyLeft = true
    try { await persist(next) } catch { /* retried by the next save */ }
    apply(next)
  }
  const ready = () => loading ??= load().catch(error => { loading = undefined; throw error })

  // Recovery from a lock: a new list replaces the unreadable one, which is
  // kept aside for a later recovery attempt rather than deleted.
  async function recover(next) {
    if (mode === 'encrypted' && locked) {
      const source = lockedFile ?? storeFile()
      const aside = join(dirname(source), `identity-unreadable-${Date.now()}.bin`)
      // Not a regular file: move the entry itself (never follow it) out of the way.
      if (locked === 'unsafe') await fs.rename(source, aside)
      else await fs.copyFile(source, aside, constants.COPYFILE_EXCL)
      legacyLeft = source === legacyFile()
      try { await persist(next) }
      catch {
        if (locked === 'unsafe') await fs.rename(aside, source).catch(() => {})
        legacyLeft = false
        refuse('Could not save the new identity to secure storage. Your previous identity file is unchanged.')
      }
    }
    apply(next)
    locked = lockedFile = undefined
  }

  const active = busy => busy() && find(claimed) ? claimed : null
  function info(busy) {
    const activeId = locked ? null : active(busy)
    const shown = locked ? undefined : find(activeId) ?? find(defaultId)
    return {
      storage: mode,
      reason: reason ? reasons[reason] : null,
      locked: !!locked,
      lockReason: locked ? locks[locked] : null,
      retryable: !!locked && locked !== 'restart',
      // The identity in use while connected, otherwise the default.
      uid: shown ? uid(shown.key) : null,
      uid3: shown ? shown.key.uid(UIDAlgorithm.SHA1) : null,
      level: shown ? shown.key.securityLevel() : null,
      cap: UPGRADE_CAP,
      upgrading: upgrade ? {id: upgrade.id, target: upgrade.target, elapsed: Math.round(performance.now() - upgrade.started)} : null,
      connected: busy(),
      identities: locked ? [] : entries.map(e => ({id: e.id, label: e.label, uid: uid(e.key), uid3: e.key.uid(UIDAlgorithm.SHA1),
        level: e.key.securityLevel(), isDefault: e.id === defaultId, inUse: e.id === activeId})),
      defaultId: locked ? null : defaultId ?? null,
      activeId,
      max: MAX_IDENTITIES,
    }
  }

  // One identity change at a time.
  async function exclusive(run) {
    if (task) refuse(upgrade ? 'Finish or cancel the security level upgrade first.' : 'Another identity action is in progress.')
    task = true
    try { return await run() } finally { task = false }
  }
  function entry(id) {
    if (locked) refuse(LOCKED)
    return find(id) ?? refuse('That identity no longer exists. Choose another one.')
  }
  function label(value, except) {
    const text = cleanLabel(value) ?? refuse(`Use 1 to ${LABEL_MAX} plain characters for the name.`)
    if (entries.some(e => e !== except && e.label.toLocaleLowerCase() === text.toLocaleLowerCase())) refuse('Another identity already has that name.')
    return text
  }
  const room = () => { if (entries.length >= MAX_IDENTITIES) refuse(`Soundstage keeps up to ${MAX_IDENTITIES} identities. Delete one first.`) }
  const unique = base => { for (let n = 1; ; n++) { const name = n === 1 ? base : `${base} ${n}`; if (!entries.some(e => e.label.toLocaleLowerCase() === name.toLocaleLowerCase())) return name } }
  // The identity the current connection uses cannot be deleted or replaced.
  const guard = (busy, e, what) => { if (active(busy) === e.id) refuse(`Disconnect before you ${what} the identity this connection uses.`) }

  async function create(arg) {
    if (locked) refuse(LOCKED)
    room()
    const name = label(arg?.label)
    const id = newId(), next = {entries: [...entries, {id, label: name, key: await generateIdentity(START_LEVEL)}], defaultId}
    await save(next, 'Could not save the new identity to secure storage. Nothing was changed.')
    return {created: id}
  }
  async function rename(arg) {
    const e = entry(arg?.id), name = label(arg?.label, e)
    if (name !== e.label) await save({entries: entries.map(x => x === e ? {...x, label: name} : x), defaultId})
    return {renamed: e.id}
  }
  async function setDefault(arg) {
    const e = entry(arg?.id)
    if (e.id !== defaultId) await save({entries, defaultId: e.id})
    return {defaultId: e.id}
  }
  // Deleting the default promotes the first remaining identity in the list.
  async function remove(arg, busy) {
    if (arg?.confirm !== true) refuse('Confirm before deleting an identity.')
    const e = entry(arg?.id)
    if (entries.length < 2) refuse('This is your only identity. Create or import another one before deleting it.')
    guard(busy, e, 'delete')
    const rest = entries.filter(x => x !== e), promoted = e.id === defaultId ? rest[0].id : null
    await save({entries: rest, defaultId: promoted ?? defaultId})
    return {deleted: e.id, promoted}
  }

  async function exportTo(win, arg) {
    const e = entry(arg?.id), key = e.key
    const {canceled, filePath} = await dialog.showSaveDialog(win, {
      title: `Export “${e.label}” — contains its private key`,
      defaultPath: join(app.getPath('documents'), `soundstage-identity${slug(e.label) ? '-' + slug(e.label) : ''}.key`),
      buttonLabel: 'Export',
      message: 'Anyone with this file can use this identity. Keep it private.',
      filters: [{name: 'Soundstage identity', extensions: ['key']}, {name: 'All files', extensions: ['*']}],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (canceled || !filePath) return {cancelled: true}
    // Plain text never goes into the profile folder, where identities.bin lives.
    if (dirname(resolve(filePath)) === resolve(dirname(storeFile()))) refuse('Choose a location outside the Soundstage profile folder.')
    if (await exists(filePath) && (await fs.lstat(filePath)).isDirectory()) refuse('Choose a file name, not a folder.')
    try { await replaceFile(filePath, key.export() + '\n') }
    catch { refuse('Could not write the identity file there. Choose another location.') }
    // Read it back: the file the user keeps must load again.
    try { if (uid(parseIdentity((await readBounded(filePath)).toString('utf8').trim())) !== uid(key)) throw Error('mismatch') }
    catch { await fs.rm(filePath, {force: true}); refuse('The exported file could not be verified and was removed. Try another location.') }
    return {exported: basename(filePath), id: e.id}
  }

  // Holds one chosen key until import-confirm (or expiry), then the same
  // confirmation as a file import: safe metadata only.
  function offer(key, suggested) {
    const twin = entries.find(e => uid(e.key) === uid(key))
    if (twin) refuse(`That identity is already saved here as “${twin.label}”.`)
    pending = {key, expires: performance.now() + IMPORT_WINDOW}
    // Room for unique()'s " 2" suffix within LABEL_MAX.
    const name = cleanLabel([...String(suggested ?? '').trim()].slice(0, LABEL_MAX - 4).join(''))
    return {confirm: {uid: uid(key), uid3: key.uid(UIDAlgorithm.SHA1), level: key.securityLevel(), saved: mode === 'encrypted',
      locked: !!locked, label: locked ? (name ?? 'Default') : unique(name ?? 'Imported')}}
  }
  async function importFrom(win) {
    if (!locked) room()
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title: 'Import identity',
      buttonLabel: 'Import',
      filters: [{name: 'Identity (Soundstage .key, TeamSpeak .ini)', extensions: ['key', 'ini', 'txt']}, {name: 'All files', extensions: ['*']}],
      properties: ['openFile', 'dontAddToRecent'],
    })
    if (canceled || filePaths?.length !== 1) return {cancelled: true}
    let text
    try { text = (await readBounded(filePaths[0])).toString('utf8') }
    catch (error) { refuse(error instanceof Refusal ? error.message : 'That file is not a valid TeamSpeak identity.') }
    // Soundstage's own export first, then a TeamSpeak 3/6 .ini (or its value).
    let key, suggested
    try { key = parseIdentity(text.trim()) } catch {
      try { const ts = readTeamSpeakIdentity(text); key = ts.key; suggested = ts.label && ts.label !== 'Default' ? ts.label : ts.nickname || 'TeamSpeak' }
      catch (error) { refuse(error instanceof ImportRefused ? error.message : 'That file is not a valid TeamSpeak identity.') }
    }
    return offer(key, suggested)
  }

  // The official TeamSpeak 6 client on this PC, read on the user's click.
  // Keys stay in `scanned` (main only, 2 min); the page gets picks.
  let scanned = null
  async function scan() {
    const {found, notes, installed} = await scanTeamSpeak(app.getPath('appData'))
    scanned = {list: found.map((f, i) => ({...f, pick: `${i}-${randomBytes(6).toString('hex')}`})), expires: performance.now() + IMPORT_WINDOW}
    const dupes = id => entries.find(e => uid(e.key) === id)
    return {teamspeak: {installed, notes: notes.slice(0, 4), found: scanned.list.map(f => {
      const id = uid(f.key), twin = locked ? undefined : dupes(id)
      return {pick: f.pick, label: f.label || 'Identity', nickname: f.nickname, profile: f.profile, uid: id, uid3: f.key.uid(UIDAlgorithm.SHA1),
        level: f.key.securityLevel(), savedAs: twin?.label ?? null}
    })}}
  }
  function importScanned(arg) {
    if (!locked) room()
    const list = scanned && performance.now() <= scanned.expires ? scanned.list : null
    const f = list && typeof arg?.pick === 'string' ? list.find(x => x.pick === arg.pick) : undefined
    if (!f) { scanned = null; refuse('That list expired. Look for TeamSpeak identities again.') }
    const named = f.label && f.label !== 'Default' ? f.label : f.nickname ? `${f.nickname} (TeamSpeak)` : 'TeamSpeak'
    return offer(f.key, named)
  }

  // A .ini the official TeamSpeak 6 (or 3) client imports. Contains the
  // private key: written 0600 from a native Save dialog, read back.
  async function exportIni(win, arg) {
    const e = entry(arg?.id), key = e.key
    const {canceled, filePath} = await dialog.showSaveDialog(win, {
      title: `Export “${e.label}” for TeamSpeak — contains its private key`,
      defaultPath: join(app.getPath('documents'), `teamspeak-identity${slug(e.label) ? '-' + slug(e.label) : ''}.ini`),
      buttonLabel: 'Export',
      message: 'Import this file in TeamSpeak (Identities, Import). Anyone with it can use this identity.',
      filters: [{name: 'TeamSpeak identity', extensions: ['ini']}, {name: 'All files', extensions: ['*']}],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (canceled || !filePath) return {cancelled: true}
    if (dirname(resolve(filePath)) === resolve(dirname(storeFile()))) refuse('Choose a location outside the Soundstage profile folder.')
    if (await exists(filePath) && (await fs.lstat(filePath)).isDirectory()) refuse('Choose a file name, not a folder.')
    let text
    try { text = teamSpeakIni(key, {label: e.label, nickname: typeof arg?.nickname === 'string' ? arg.nickname.slice(0, 30) : ''}) } catch { refuse('This identity could not be written in TeamSpeak’s format.') }
    try { await replaceFile(filePath, text) } catch { refuse('Could not write the identity file there. Choose another location.') }
    try { if (uid(readTeamSpeakIdentity((await readBounded(filePath)).toString('utf8')).key) !== uid(key)) throw Error('mismatch') }
    catch { await fs.rm(filePath, {force: true}); refuse('The exported file could not be verified and was removed. Try another location.') }
    return {exported: basename(filePath), id: e.id}
  }
  // mode 'new' (default) adds it under its own name; 'replace' swaps the key of
  // the chosen identity, keeping its name unless a new one is given. While
  // locked, the import becomes the only (default) identity.
  // A refused name keeps the chosen file for another try; anything else ends it.
  async function importConfirm(arg, busy) {
    const next = pending
    if (!next || performance.now() > next.expires) { pending = undefined; refuse('The import expired. Choose the file again.') }
    if (locked) {
      pending = undefined
      const id = newId(), name = cleanLabel(arg?.label) ?? 'Default'
      await recover({entries: [{id, label: name, key: next.key}], defaultId: id})
      return {imported: id}
    }
    if (entries.some(e => uid(e.key) === uid(next.key))) { pending = undefined; refuse('That identity is already saved here.') }
    if (arg?.mode === 'replace') {
      let e
      try { e = entry(arg?.id); guard(busy, e, 'replace') } catch (error) { pending = undefined; throw error }
      const name = arg?.label === undefined || arg?.label === '' ? e.label : label(arg.label, e)
      pending = undefined
      await save({entries: entries.map(x => x === e ? {id: e.id, label: name, key: next.key} : x), defaultId})
      return {imported: e.id, replaced: true}
    }
    try { room() } catch (error) { pending = undefined; throw error }
    const id = newId(), name = label(arg?.label)
    pending = undefined
    await save({entries: [...entries, {id, label: name, key: next.key}], defaultId})
    return {imported: id}
  }

  async function raise(arg) {
    const e = entry(arg?.id), from = e.key, level = from.securityLevel(), target = arg?.target
    if (!Number.isInteger(target) || target <= level || target > UPGRADE_CAP) refuse(`Choose a level from ${level + 1} to ${UPGRADE_CAP}.`)
    const controller = new AbortController()
    upgrade = {controller, id: e.id, target, started: performance.now()}
    try {
      let key
      try { key = await from.upgradeToLevel(target, {signal: controller.signal}) }
      catch (error) { if (controller.signal.aborted) return {cancelled: true, id: e.id}; throw error }
      if (controller.signal.aborted) return {cancelled: true, id: e.id}
      if (uid(key) !== uid(from) || key.securityLevel() < target) refuse('The upgrade did not verify. Your identity is unchanged.')
      // The list cannot change meanwhile (one identity action at a time).
      await save({entries: entries.map(x => x === e ? {...x, key} : x), defaultId}, 'Could not save the upgraded identity. Your saved identity is unchanged.')
      return {upgraded: key.securityLevel(), id: e.id}
    } finally { upgrade = undefined }
  }

  return {
    // The identity a new connection uses: the requested one, or the default
    // when none is named. A named one that was deleted is refused: joining as
    // somebody else is never a fallback.
    async get(requestedId) {
      await ready()
      if (locked || !entries.length) throw Error('Identity locked')
      const named = typeof requestedId === 'string' && requestedId !== ''
      const e = named ? find(requestedId) : find(defaultId) ?? entries[0]
      if (!e) throw Error('Identity missing')
      claimed = e.id
      return e.key
    },
    // Stops an upgrade and forgets an unconfirmed import (navigation, close).
    abort() {
      upgrade?.controller.abort()
      pending = undefined
      scanned = null
    },
    install({win, trusted, busy}) {
      ipcMain.handle('identity', async (e, op, arg) => {
        if (!trusted(e)) return {error: 'Unavailable'}
        try {
          await ready()
          let result = {}
          if (op === 'info' || op === 'list') { /* metadata only */ }
          else if (op === 'cancel-upgrade') upgrade?.controller.abort()
          else if (op === 'import-cancel') pending = undefined
          else if (op === 'create') result = await exclusive(() => create(arg))
          else if (op === 'rename') result = await exclusive(() => rename(arg))
          else if (op === 'set-default') result = await exclusive(() => setDefault(arg))
          else if (op === 'delete') result = await exclusive(() => remove(arg, busy))
          else if (op === 'upgrade') result = await exclusive(() => raise(arg))
          else if (op === 'export') result = await exclusive(() => exportTo(win, arg))
          else if (op === 'import') result = await exclusive(() => importFrom(win))
          else if (op === 'import-confirm') result = await exclusive(() => importConfirm(arg, busy))
          // The official TeamSpeak client on this PC (read-only, on a click),
          // then one of the identities it holds; and a TeamSpeak .ini export.
          else if (op === 'scan-teamspeak') result = await exclusive(() => scan())
          else if (op === 'import-teamspeak') result = await exclusive(async () => importScanned(arg))
          else if (op === 'export-ini') result = await exclusive(() => exportIni(win, arg))
          else if (op === 'reset') {
            // "Use a new identity…" from a lock: a fresh default replaces the locked list.
            if (arg?.confirm !== true) refuse('Confirm before replacing your identity.')
            if (!locked) refuse('Use New identity… to add another identity.')
            result = await exclusive(async () => { await recover(await fresh()); return {reset: true} })
          } else if (op === 'retry') {
            result = await exclusive(async () => { if (locked) { loading = undefined; await ready() } return {} })
          } else return {error: 'Unavailable'}
          return {...result, info: info(busy)}
        } catch (error) {
          // Fixed wording only: SDK and file errors can quote their input.
          return {error: error instanceof Refusal ? error.message : 'Identity action failed. Nothing was changed.', info: loading ? info(busy) : null}
        }
      })
    },
  }
}
