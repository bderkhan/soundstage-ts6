// Local TeamSpeak identity: one key pair per profile, encrypted with the OS
// keychain (DPAPI on Windows, Secret Service/KWallet on Linux) or kept in
// memory only when no keychain is available. Never written in plain text.
// The renderer sees safe metadata only: UIDs, level, storage mode and lock
// state. The private key and `export()` never cross IPC or reach a log; the
// export file is written here from a native Save dialog the user chose.
import {app, dialog, ipcMain, safeStorage} from 'electron'
import {generateIdentity, parseIdentity, MAX_SECURITY_LEVEL} from '@honeybbq/teamspeak/client'
import {UIDAlgorithm} from '@honeybbq/teamspeak'
import {constants, promises as fs} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {basename, dirname, join, resolve} from 'node:path'

const START_LEVEL = 10
// Each level doubles the expected work; 32 is hours at most on a desktop CPU.
const UPGRADE_CAP = Math.min(32, MAX_SECURITY_LEVEL)
// An exported identity is about 70 bytes; a ciphertext a little more.
const MAX_FILE = 4096
const IMPORT_WINDOW = 120000
const DISCONNECT = 'Disconnect before exporting, importing or replacing your identity.'
const reasons = {
  keychain: 'This system has no secure storage available (keychain or Windows data protection). Your identity is kept in memory only and is lost when Soundstage quits. Export it to keep it.',
  basic: 'No system keyring (such as GNOME Keyring or KWallet) is available. Soundstage never stores your identity in plain text, so it is kept in memory only and lost when Soundstage quits. Export it to keep it.',
  refused: 'The system keyring refused to save your identity. It is kept in memory only and lost when Soundstage quits. Export it to keep it.',
}
const locks = {
  unreadable: 'Soundstage found a saved identity but could not decrypt it. The file may be damaged, or it was saved by another user account or keyring.',
  keyring: 'A saved identity exists, but the system keyring it needs is unavailable right now. Unlock or start your keyring and select Try again, or use a temporary identity.',
  // Linux picks basic_text once at startup: no retry can reach a keyring in this run.
  restart: 'A saved identity exists, but Soundstage started without access to a system keyring (such as GNOME Keyring or KWallet), so it cannot unlock it. Make sure your keyring is running and unlocked, then quit and reopen Soundstage. Until then you can import a backup or use a temporary identity; the saved identity is kept.',
  unsafe: 'The saved identity is not a regular file, so Soundstage will not read it.',
}

class Refusal extends Error {}
const refuse = message => { throw new Refusal(message) }
const uid = id => id.uid(UIDAlgorithm.SHA256)

// Reads one regular file, never through a link, never more than MAX_FILE.
async function readBounded(file) {
  const stat = await fs.lstat(file)
  if (stat.isSymbolicLink()) refuse('Choose the identity file itself, not a link or shortcut to it.')
  if (!stat.isFile()) refuse('Choose a single identity file, not a folder or device.')
  if (stat.size > MAX_FILE) refuse('That file is too large to be a TeamSpeak identity.')
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.ino !== stat.ino || opened.size > MAX_FILE) refuse('The file changed while it was being read. Try again.')
    const data = Buffer.alloc(MAX_FILE + 1)
    const {bytesRead} = await handle.read(data, 0, data.length, 0)
    if (bytesRead > MAX_FILE) refuse('That file is too large to be a TeamSpeak identity.')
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

export function createIdentityStore() {
  let current, mode, reason, locked, loading, upgrade, pending, task
  const file = () => join(app.getPath('userData'), 'identity.bin')

  function storage() {
    // Electron 45 reports no encryption for Linux basic_text; name that cause first.
    const available = safeStorage.isEncryptionAvailable()
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return ['memory-only', 'basic']
    return available ? ['encrypted'] : ['memory-only', 'keychain']
  }
  async function exists(path) {
    try { await fs.lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }
  // Encrypts, proves the ciphertext decrypts to the same identity, then
  // atomically replaces identity.bin.
  async function persist(id) {
    const blob = safeStorage.encryptString(id.export())
    if (uid(parseIdentity(safeStorage.decryptString(blob))) !== uid(id)) throw Error('Verification failed')
    await replaceFile(file(), blob)
  }
  async function load() {
    current = locked = undefined
    ;[mode, reason] = storage()
    if (mode === 'memory-only') {
      // A saved identity needs the keyring it was saved with: never replace it silently.
      if (await exists(file())) locked = reason === 'basic' ? 'restart' : 'keyring'
      else current = await generateIdentity(START_LEVEL)
      return
    }
    let data
    try { data = await readBounded(file()) }
    catch (error) {
      if (error.code !== 'ENOENT') { locked = error instanceof Refusal ? 'unsafe' : 'unreadable'; return }
      current = await generateIdentity(START_LEVEL)
      try { await persist(current) } catch { mode = 'memory-only'; reason = 'refused' }
      return
    }
    try { current = parseIdentity(safeStorage.decryptString(data)) } catch { locked = 'unreadable' }
  }
  const ready = () => loading ??= load().catch(error => { loading = undefined; throw error })

  // Install a new identity. An unreadable saved file is kept aside for a later
  // recovery attempt rather than deleted.
  async function commit(id) {
    if (mode === 'encrypted') {
      const aside = join(dirname(file()), `identity-unreadable-${Date.now()}.bin`)
      // Not a regular file: move the entry itself (never follow it) out of the way.
      if (locked === 'unsafe') await fs.rename(file(), aside)
      else if (locked) await fs.copyFile(file(), aside, constants.COPYFILE_EXCL)
      try { await persist(id) }
      catch {
        if (locked === 'unsafe') await fs.rename(aside, file()).catch(() => {})
        refuse('Could not save the new identity to secure storage. Your previous identity file is unchanged.')
      }
    }
    current = id
    locked = undefined
  }

  function info(busy) {
    return {
      storage: mode,
      reason: reason ? reasons[reason] : null,
      locked: !!locked,
      lockReason: locked ? locks[locked] : null,
      retryable: !!locked && locked !== 'restart',
      uid: current && !locked ? uid(current) : null,
      uid3: current && !locked ? current.uid(UIDAlgorithm.SHA1) : null,
      level: current && !locked ? current.securityLevel() : null,
      cap: UPGRADE_CAP,
      upgrading: upgrade ? {target: upgrade.target, elapsed: Math.round(performance.now() - upgrade.started)} : null,
      connected: busy,
    }
  }

  // One identity change at a time; connecting or connected blocks changes.
  async function exclusive(busy, run, {connected = false} = {}) {
    if (!connected && busy()) refuse(DISCONNECT)
    if (task) refuse(upgrade ? 'Finish or cancel the security level upgrade first.' : 'Another identity action is in progress.')
    task = true
    try { return await run() } finally { task = false }
  }

  async function exportTo(win, busy) {
    if (locked || !current) refuse('There is no usable identity to export.')
    const id = current
    const {canceled, filePath} = await dialog.showSaveDialog(win, {
      title: 'Export identity — contains your private key',
      defaultPath: join(app.getPath('documents'), 'soundstage-identity.key'),
      buttonLabel: 'Export',
      message: 'Anyone with this file can use your identity. Keep it private.',
      filters: [{name: 'Soundstage identity', extensions: ['key']}, {name: 'All files', extensions: ['*']}],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (canceled || !filePath) return {cancelled: true}
    if (busy()) refuse(DISCONNECT)
    // Plain text never goes into the profile folder, where identity.bin lives.
    if (dirname(resolve(filePath)) === resolve(dirname(file()))) refuse('Choose a location outside the Soundstage profile folder.')
    if (await exists(filePath) && (await fs.lstat(filePath)).isDirectory()) refuse('Choose a file name, not a folder.')
    try { await replaceFile(filePath, id.export() + '\n') }
    catch { refuse('Could not write the identity file there. Choose another location.') }
    // Read it back: the file the user keeps must load again.
    try { if (uid(parseIdentity((await readBounded(filePath)).toString('utf8').trim())) !== uid(id)) throw Error('mismatch') }
    catch { await fs.rm(filePath, {force: true}); refuse('The exported file could not be verified and was removed. Try another location.') }
    return {exported: basename(filePath)}
  }

  async function importFrom(win, busy) {
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title: 'Import identity',
      buttonLabel: 'Import',
      filters: [{name: 'Soundstage identity', extensions: ['key', 'txt']}, {name: 'All files', extensions: ['*']}],
      properties: ['openFile', 'dontAddToRecent'],
    })
    if (canceled || filePaths?.length !== 1) return {cancelled: true}
    if (busy()) refuse(DISCONNECT)
    let id
    try { id = parseIdentity((await readBounded(filePaths[0])).toString('utf8').trim()) }
    catch (error) { refuse(error instanceof Refusal ? error.message : 'That file is not a valid TeamSpeak identity.') }
    if (current && !locked && uid(id) === uid(current)) refuse('That identity is already in use.')
    pending = {id, expires: performance.now() + IMPORT_WINDOW}
    return {confirm: {uid: uid(id), uid3: id.uid(UIDAlgorithm.SHA1), level: id.securityLevel(), replaces: current && !locked ? uid(current) : null, saved: mode === 'encrypted'}}
  }

  async function raise(target) {
    if (locked || !current) refuse('There is no usable identity to upgrade.')
    const from = current, level = from.securityLevel()
    if (!Number.isInteger(target) || target <= level || target > UPGRADE_CAP) refuse(`Choose a level from ${level + 1} to ${UPGRADE_CAP}.`)
    const controller = new AbortController()
    upgrade = {controller, target, started: performance.now()}
    try {
      let next
      try { next = await from.upgradeToLevel(target, {signal: controller.signal}) }
      catch (error) { if (controller.signal.aborted) return {cancelled: true}; throw error }
      if (controller.signal.aborted) return {cancelled: true}
      if (uid(next) !== uid(from) || next.securityLevel() < target) refuse('The upgrade did not verify. Your identity is unchanged.')
      if (mode === 'encrypted') {
        try { await persist(next) } catch { refuse('Could not save the upgraded identity. Your saved identity is unchanged.') }
      }
      current = next
      return {upgraded: next.securityLevel()}
    } finally { upgrade = undefined }
  }

  return {
    // The identity a new connection uses.
    async get() {
      await ready()
      if (locked || !current) throw Error('Identity locked')
      return current
    },
    // Stops an upgrade and forgets an unconfirmed import (navigation, close).
    abort() {
      upgrade?.controller.abort()
      pending = undefined
    },
    install({win, trusted, busy}) {
      ipcMain.handle('identity', async (e, op, arg) => {
        if (!trusted(e)) return {error: 'Unavailable'}
        try {
          await ready()
          let result = {}
          if (op === 'info') { /* metadata only */ }
          else if (op === 'cancel-upgrade') upgrade?.controller.abort()
          else if (op === 'import-cancel') pending = undefined
          else if (op === 'upgrade') result = await exclusive(busy, () => raise(arg?.target), {connected: true})
          else if (op === 'export') result = await exclusive(busy, () => exportTo(win, busy))
          else if (op === 'import') result = await exclusive(busy, () => importFrom(win, busy))
          else if (op === 'import-confirm') {
            result = await exclusive(busy, async () => {
              const next = pending
              pending = undefined
              if (!next || performance.now() > next.expires) refuse('The import expired. Choose the file again.')
              await commit(next.id)
              return {imported: true}
            })
          } else if (op === 'reset') {
            if (arg?.confirm !== true) refuse('Confirm before replacing your identity.')
            result = await exclusive(busy, async () => {
              await commit(await generateIdentity(START_LEVEL))
              return {reset: true}
            })
          } else if (op === 'retry') {
            result = await exclusive(busy, async () => { if (locked) { loading = undefined; await ready() } return {} })
          } else return {error: 'Unavailable'}
          return {...result, info: info(busy())}
        } catch (error) {
          // Fixed wording only: SDK and file errors can quote their input.
          return {error: error instanceof Refusal ? error.message : 'Identity action failed. Nothing was changed.', info: loading ? info(busy()) : null}
        }
      })
    },
  }
}
