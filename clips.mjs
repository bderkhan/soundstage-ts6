// Clip That, main side (IPC 'clips'). The replay buffer itself never comes
// here: it lives in the page's worker, in memory only. Main writes a file
// only when the user saves a clip, and stores a preference file only when
// the user picks a folder or a per-server choice.
//
//   state   {set?}           folder name + free space, memory, GPU name, this
//                            server's clip preference; set changes that pref.
//   save    {op:'begin'}     a private .part next to the clip (O_EXCL, 0600);
//           {op:'write'}     ≤ 4 MB at a position (MP4 fast start patches its
//                            header); no holes;
//           {op:'commit'}    checks the container magic, fsyncs, publishes
//                            by hard link without replacing anything
//                            (name, name-1 … name-99), registers the clip
//                            with media-io (editor hand-off handle);
//           {op:'abort'}     removes the .part;
//           {op:'post'}      automatic posting, only under the auto rules.
//   play    {clipId,start,end}  ≤ 4 MB of a clip saved in this run, or
//           {remote:{name,size}} fetch a clip posted in the current channel
//                            (exact name and size match, ≤ 25 MB, kept in RAM
//                            for this connection), then {playId,start,end}.
//   open    {clipId,how}     Show in folder / play in the OS player;
//           {saveRemote}     save a posted clip to the clips folder (gesture).
//   share   {clipId}         post a saved clip to the channel (gesture).
//   folder                   choose the clips folder (gesture).
//
// Posting: upload to the channel's /clips/ (or its root when the folder
// can't be created) with channel-files.mjs uploadInternal (paced, never
// overwrites), then one plain chat line that official clients show as text:
//   [Soundstage Clip] clips/<name> · 3:00 · 2.2 MB
// A permission (2568/2049) or quota (2068/2069/2071) refusal pauses
// automatic posting on this connection until the next connect; the page
// shows one quiet notice per connection. The local file is always kept.
import {app, dialog, shell} from 'electron'
import {createHmac, randomBytes, randomUUID} from 'node:crypto'
import {constants, createReadStream} from 'node:fs'
import {chmod, link, lstat, mkdir, open, readdir, readFile, rename, statfs, unlink} from 'node:fs/promises'
import {basename, dirname, join, sep} from 'node:path'
import os from 'node:os'
import {ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {listFiles} from '@honeybbq/teamspeak/file/classic'
import {checkPath, openDownloadStream, uploadInternal, validName, FileNotice} from './channel-files.mjs'
import {fileStamp, safePart} from './snapshot.mjs'

const PART_MAX = 4 * 1024 * 1024
const CLIP_MAX = 8 * 1024 * 1024 * 1024
const REMOTE_MAX = 25 * 1024 * 1024
const REMOTE_TOTAL = 64 * 1024 * 1024
const SHARE_MAX = 25 * 1024 * 1024
const CONFIG = 'clips.json'
const SAVES_AT_ONCE = 2
const EXT = new Set(['webm', 'mp4'])
const activity = {saves: 0, committed: 0, aborted: 0, uploads: 0, announced: 0, fetched: 0, configWrites: 0}
export const clipsActivity = () => ({...activity})

// The clips folder for other main modules (media-io: the editor's media
// browser, Open and Save dialogs): the custom folder chosen in Settings,
// else Videos/Soundstage Clips. Read-only here: nothing is created or
// written (the caller creates the folder when it needs it). 'change' fires
// on clipsFolderEvents when the user picks another folder.
export const clipsFolderEvents = new EventTarget()
let installedFolder = null
export async function clipsFolder({userData} = {}) {
  if (installedFolder) return installedFolder()
  try {
    const raw = JSON.parse(await readFile(join(userData ?? app.getPath('userData'), CONFIG), 'utf8'))
    if (typeof raw?.folder === 'string' && raw.folder) return raw.folder
  } catch { /* no preference yet */ }
  return join(app.getPath('videos'), 'Soundstage Clips')
}
// "Videos\Soundstage Clips": the last two parts only (no user name, no drive layout).
export const shownFolder = path => path.split(/[\\/]+/).filter(Boolean).slice(-2).join(sep)

// Magic bytes: EBML (WebM) or an ISO BMFF ftyp box (MP4).
function magic(head, ext) {
  if (ext === 'webm') return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
  return head.length >= 8 && String.fromCharCode(...head.subarray(4, 8)) === 'ftyp'
}
const typeOf = head => head[0] === 0x1a && head[1] === 0x45 ? 'video/webm' : String.fromCharCode(...head.subarray(4, 8)) === 'ftyp' ? 'video/mp4' : null
const sizeText = bytes => bytes < 1000 * 1000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : bytes < 1000 ** 3 ? `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB` : `${(bytes / 1e9).toFixed(1)} GB`
const clock = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
const reasonOf = err => {
  switch (err?.code) {
    case ErrorCode.PermissionsClientInsufficient: case ErrorCode.FileInvalidPermissions: return 'permission'
    case ErrorCode.FileTransferServerQuotaExceeded: case ErrorCode.FileTransferClientQuotaExceeded: case ErrorCode.FileTransferLimitReached: return 'quota'
    case ErrorCode.ChannelNoFileTransferSupported: return 'disabled'
    case ErrorCode.ChannelInvalidPassword: return 'password'
    default: return 'failed'
  }
}

export function installClips({win, trusted, session, userData, mediaIO}) {
  const saves = new Map()    // id -> {file, part, dir, name, ext, high, session, cid, channelName, seconds, kind}
  const clips = new Map()    // clipId -> {path, name, bytes, ext, kind, seconds, session, cid, channelName, handle}
  let remote = new Map()     // playId -> {bytes, name, size, type, used}
  let paused = new WeakMap() // session -> {reason, noticed}
  let uploads = new Set()
  let config = null
  let gpuName

  // ---- preferences (written only when the user changes one)
  async function loadConfig() {
    if (config) return config
    try {
      const raw = JSON.parse(await readFile(join(userData, CONFIG), 'utf8'))
      config = {v: 1, folder: typeof raw.folder === 'string' ? raw.folder : null, salt: typeof raw.salt === 'string' && /^[0-9a-f]{32}$/.test(raw.salt) ? raw.salt : null,
        servers: raw.servers && typeof raw.servers === 'object' ? Object.fromEntries(Object.entries(raw.servers).filter(([k, v]) => /^[0-9a-f]{32}$/.test(k) && v && typeof v === 'object').slice(0, 500)
          .map(([k, v]) => [k, {...(v.share === 'never' ? {share: 'never'} : {}), ...(v.root === true ? {root: true} : {})}])) : {}}
    } catch { config = {v: 1, folder: null, salt: null, servers: {}} }
    return config
  }
  async function saveConfig() {
    const file = join(userData, CONFIG), temp = `${file}.${randomUUID()}.tmp`
    const h = await open(temp, 'wx', 0o600)
    try { await h.writeFile(JSON.stringify(config)); await h.sync() } finally { await h.close() }
    await rename(temp, file)
    activity.configWrites++
  }
  // A salted hash of the server address names a server; the address is never stored.
  function serverKey(s, create) {
    if (!config.salt) { if (!create) return null; config.salt = randomBytes(16).toString('hex') }
    return createHmac('sha256', config.salt).update(String(s.client.address ?? '')).digest('hex').slice(0, 32)
  }
  async function serverPref(s) {
    await loadConfig()
    const k = s ? serverKey(s, false) : null
    return (k && config.servers[k]) || {}
  }
  async function setServerPref(s, patch) {
    await loadConfig()
    const k = serverKey(s, true), next = {...config.servers[k], ...patch}
    for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === null || next[key] === false) delete next[key]
    if (Object.keys(next).length) config.servers[k] = next; else delete config.servers[k]
    await saveConfig()
  }
  const defaultFolder = () => join(app.getPath('videos'), 'Soundstage Clips')
  async function folderPath() { return (await loadConfig()).folder ?? defaultFolder() }
  installedFolder = folderPath
  const shown = shownFolder
  async function freeSpace(path) {
    for (let p = path; ; p = dirname(p)) {
      try { const s = await statfs(p); return Number(s.bavail) * Number(s.bsize) } catch { /* not there yet */ }
      if (dirname(p) === p) return null
    }
  }
  function gpu() {
    if (gpuName !== undefined) return Promise.resolve(gpuName)
    return app.getGPUInfo('basic').then(info => {
      const d = info?.gpuDevice?.find(x => x.active) ?? info?.gpuDevice?.[0]
      gpuName = typeof d?.deviceString === 'string' && d.deviceString ? d.deviceString.slice(0, 80) : null
      return gpuName
    }, () => (gpuName = null))
  }

  // ---- saving
  function live(s) { if (!s?.live) throw new FileNotice('Not connected.') }
  // A save cut off by a crash leaves its private .part: removed at the next
  // save into that folder (only our own names, only when an hour old).
  const swept = new Set()
  async function sweepParts(dir) {
    if (swept.has(dir)) return
    swept.add(dir)
    const mine = new Set([...saves.values()].map(x => x.part))
    for (const name of await readdir(dir).catch(() => [])) {
      if (!/^\.soundstage-[0-9a-f-]{36}\.part$/.test(name)) continue
      const p = join(dir, name)
      if (mine.has(p)) continue
      const st = await lstat(p).catch(() => null)
      if (st?.isFile() && Date.now() - st.mtimeMs > 3600e3) await unlink(p).catch(() => {})
    }
  }
  async function begin(arg) {
    const s = session()
    live(s)
    if (saves.size >= SAVES_AT_ONCE) throw new FileNotice('Another clip is still saving.')
    const ext = arg?.ext, kind = arg?.kind
    if (!EXT.has(ext) || !['voice', 'video'].includes(kind) || (kind === 'video') !== (ext === 'mp4')) throw new FileNotice('Invalid clip.')
    const cid = s.client.channelID, channelName = s.client.view.channel(cid)?.name ?? ''
    if (typeof arg.channel === 'string' && arg.channel !== String(cid)) throw new FileNotice('The channel changed, so the buffer was cleared.')
    const dir = await folderPath()
    checkPath(join(dir, 'x.' + ext))
    await mkdir(dir, {recursive: true, mode: 0o700})
    await sweepParts(dir)
    const name = `Soundstage_Clip_${safePart(channelName, 'channel')}_${fileStamp()}.${ext}`
    if (!validName(name)) throw new FileNotice('Invalid clip name.')
    const part = join(dir, `.soundstage-${randomUUID()}.part`)
    const file = await open(part, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    const id = randomUUID()
    saves.set(id, {file, part, dir, name, ext, kind, high: 0, session: s, cid, channelName, seconds: Number(arg.seconds) || 0})
    activity.saves++
    return {id}
  }
  async function write({id, position, bytes} = {}) {
    const x = saves.get(id)
    if (!x) throw new FileNotice('This clip is no longer being saved.')
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > PART_MAX) throw new FileNotice('Write at most 4 MB at a time.')
    if (!Number.isSafeInteger(position) || position < 0 || position > x.high || position + bytes.length > CLIP_MAX) throw new FileNotice('Invalid position.')
    let at = 0
    while (at < bytes.length) { const {bytesWritten} = await x.file.write(bytes, at, bytes.length - at, position + at); at += bytesWritten }
    x.high = Math.max(x.high, position + bytes.length)
    return {high: x.high}
  }
  async function abort(id) {
    const x = saves.get(id)
    if (!x) return {}
    saves.delete(id)
    await x.file.close().catch(() => {})
    await unlink(x.part).catch(() => {})
    activity.aborted++
    return {}
  }
  async function commit({id, duration} = {}) {
    const x = saves.get(id)
    if (!x) throw new FileNotice('This clip is no longer being saved.')
    try {
      const head = new Uint8Array(12)
      await x.file.read(head, 0, 12, 0)
      if (!x.high || !magic(head, x.ext)) throw new FileNotice('The clip file is incomplete.')
      await x.file.sync()
      await x.file.close()
      x.file = null
      let path
      for (let n = 0; n < 100 && !path; n++) {
        const candidate = join(x.dir, n ? x.name.replace(/\.(\w+)$/, `-${n}.$1`) : x.name)
        try { await link(x.part, candidate); path = candidate } catch (err) { if (err.code !== 'EEXIST') throw err }
      }
      if (!path) throw new FileNotice('Too many clips with this name. Choose another folder.')
      await chmod(path, 0o600).catch(() => {})
      const c = {path, name: basename(path), bytes: x.high, ext: x.ext, kind: x.kind, seconds: Number(duration) || x.seconds, session: x.session, cid: x.cid, channelName: x.channelName, handle: null}
      // Editor hand-off: an opaque media-io handle (the page never sees the path).
      try { c.handle = (await mediaIO?.register(path, {kind: 'clip'}))?.handle ?? null } catch { c.handle = null }
      const clipId = randomUUID()
      clips.set(clipId, c)
      activity.committed++
      return {clipId, name: c.name, bytes: c.bytes, handle: c.handle, folder: shown(x.dir), free: await freeSpace(x.dir)}
    } finally {
      saves.delete(id)
      if (x.file) await x.file.close().catch(() => {})
      await unlink(x.part).catch(() => {})
    }
  }

  // ---- posting
  function pausedFor(s) { return paused.get(s) ?? null }
  async function post(clipId, {auto, maxBytes}) {
    const c = clips.get(clipId)
    if (!c) throw new FileNotice('This clip is no longer available here.')
    const s = session()
    const channel = `#${c.channelName}`
    if (!s?.live || s !== c.session || s.client.channelID !== c.cid) return {posted: false, reason: 'left', channel}
    const locked = !!s.client.view.channel(c.cid)?.hasPassword
    const limit = Math.min(SHARE_MAX, Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 10e6)
    if (auto) {
      if ((await serverPref(s)).share === 'never') return {posted: false, reason: 'server-off', channel}
      if (locked) return {posted: false, reason: 'password', channel}
      if (c.bytes > limit) return {posted: false, reason: 'size', channel, limit}
      const p = pausedFor(s)
      if (p) return {posted: false, reason: p.reason, channel, paused: true}
    } else if (c.bytes > 2e9) return {posted: false, reason: 'size', channel, limit: 2e9}
    const password = locked ? s.secrets().channelPasswords.get(String(c.cid)) : undefined
    if (locked && !password) return {posted: false, reason: 'password', channel}
    const controller = new AbortController()
    uploads.add(controller)
    let remotePath
    try {
      const pref = await serverPref(s)
      const tryUpload = async (folder) => {
        for (let n = 0; n < 10; n++) {
          const leaf = n ? c.name.replace(/\.(\w+)$/, `-${n}.$1`) : c.name
          const p = folder ? `/clips/${leaf}` : `/${leaf}`
          const data = createReadStream(c.path, {start: 0, end: c.bytes - 1})
          try {
            activity.uploads++
            await uploadInternal(s, c.cid, p, data, {password, signal: controller.signal, size: c.bytes, mkdir: folder})
            return p
          } catch (err) {
            if (err?.code !== ErrorCode.FileAlreadyExists) throw err
          } finally { data.destroy() }
        }
        throw new FileNotice('Too many clips with this name in the channel.')
      }
      if (!pref.root) {
        try { remotePath = await tryUpload(true) } catch (err) {
          // The folder may be what was refused: try the channel's root once.
          if (reasonOf(err) !== 'permission') throw err
          remotePath = await tryUpload(false)
          await setServerPref(s, {root: true}).catch(() => {})
        }
      } else remotePath = await tryUpload(false)
    } catch (err) {
      const reason = controller.signal.aborted || !s.live ? 'left' : reasonOf(err)
      let first = false
      if (reason === 'permission' || reason === 'quota') {
        const p = pausedFor(s)
        first = !p?.noticed
        paused.set(s, {reason, noticed: true})
      }
      return {posted: false, reason, channel, first}
    } finally { uploads.delete(controller) }
    // Announce in the same channel only (still there), one plain line.
    const text = `[Soundstage Clip] ${remotePath.slice(1)} · ${clock(c.seconds)} · ${sizeText(c.bytes)}`
    let announced = false
    for (let attempt = 0; attempt < 2 && !announced; attempt++) {
      if (!s.live || s.client.channelID !== c.cid) break
      try { await s.action('chat', {text, room: String(c.cid)}); announced = true; activity.announced++ } catch (err) {
        const wait = floodWaitMs(err)
        if (wait === undefined || attempt) break
        await new Promise(r => setTimeout(r, wait + 600))
      }
    }
    return {posted: true, announced, channel, remote: remotePath.slice(1), bytes: c.bytes}
  }

  // ---- received clips (only after the user pressed Play)
  function evictRemote(need) {
    let used = [...remote.values()].reduce((n, r) => n + r.bytes.length, 0)
    for (const [k, r] of [...remote.entries()].sort((a, b) => a[1].used - b[1].used)) {
      if (used + need <= REMOTE_TOTAL) break
      remote.delete(k); used -= r.bytes.length
    }
  }
  // A chat notice names the file and its rounded size ("2.2 MB"): the file
  // must exist in this channel's /clips (or root) with exactly that name and
  // a size that prints the same. Anything else is "missing" (deleted or spoofed).
  async function locate(s, name, shownSize) {
    if (typeof name !== 'string' || !validName(name) || !/\.(webm|mp4)$/i.test(name) || typeof shownSize !== 'string' || shownSize.length > 16) throw new FileNotice('Invalid clip.')
    const cid = s.client.channelID, locked = !!s.client.view.channel(cid)?.hasPassword
    const password = locked ? s.secrets().channelPasswords.get(String(cid)) : undefined
    for (const folder of ['/clips', '/']) {
      let rows
      try { rows = await listFiles(s.client, cid, folder, {password, signal: s.abort.signal, timeoutMs: 15000}) } catch { continue }
      const hit = rows.find(r => !r.isDirectory && r.name === name && sizeText(Number(r.size)) === shownSize)
      if (hit) return {cid, password, size: Number(hit.size), path: folder === '/' ? `/${name}` : `${folder}/${name}`}
    }
    return null
  }
  async function fetchRemote({name, sizeText: shownSize} = {}) {
    const s = session()
    live(s)
    const found = [...remote.entries()].find(([, r]) => r.session === s && r.name === name && sizeText(r.size) === shownSize)
    if (found) { found[1].used = Date.now(); return {playId: found[0], size: found[1].size, type: found[1].type} }
    const where = await locate(s, name, shownSize)
    if (!where) return {missing: true}
    const size = where.size
    if (size > REMOTE_MAX) return {tooBig: true}
    evictRemote(size)
    const {stream, size: total, done} = await openDownloadStream(s, where.cid, where.path, {password: where.password})
    if (total !== size) { await stream.cancel().catch(() => {}); return {missing: true} }
    const bytes = new Uint8Array(size)
    let at = 0
    for await (const chunk of stream) { if (at + chunk.byteLength > size) throw new FileNotice('Incomplete download.'); bytes.set(chunk, at); at += chunk.byteLength }
    await done
    if (at !== size) throw new FileNotice('Incomplete download.')
    const type = typeOf(bytes.subarray(0, 12))
    if (!type) return {missing: true}
    const playId = randomUUID()
    remote.set(playId, {bytes, name, size, type, session: s, used: Date.now()})
    activity.fetched++
    return {playId, size, type}
  }
  async function saveRemote(arg) {
    const s = session()
    live(s)
    const name = arg?.name, shownSize = arg?.sizeText
    const cached = [...remote.values()].find(r => r.session === s && r.name === name && sizeText(r.size) === shownSize)
    const where = cached ? null : await locate(s, name, shownSize)
    if (!cached && !where) return {missing: true}
    const size = cached ? cached.size : where.size
    const dir = await folderPath()
    await mkdir(dir, {recursive: true, mode: 0o700})
    const part = join(dir, `.soundstage-${randomUUID()}.part`)
    const file = await open(part, 'wx', 0o600)
    let path
    try {
      try {
        if (cached) await file.writeFile(cached.bytes)
        else {
          const {stream, size: total, done} = await openDownloadStream(s, where.cid, where.path, {password: where.password})
          if (total !== size) { await stream.cancel().catch(() => {}); return {missing: true} }
          for await (const chunk of stream) await file.write(chunk)
          await done
        }
        if ((await file.stat()).size !== size) throw new FileNotice('Incomplete download.')
        await file.sync()
      } finally { await file.close() }
      const base = safePart(name.replace(/\.(webm|mp4)$/i, ''), 'Soundstage_Clip'), ext = /\.mp4$/i.test(name) ? 'mp4' : 'webm'
      for (let n = 0; n < 100 && !path; n++) {
        const candidate = join(dir, `${base}${n ? '-' + n : ''}.${ext}`)
        try { await link(part, candidate); path = candidate } catch (err) { if (err.code !== 'EEXIST') throw err }
      }
    } finally { await unlink(part).catch(() => {}) }
    if (!path) throw new FileNotice('Too many files with this name.')
    let handle = null
    try { handle = (await mediaIO?.register(path, {kind: 'clip'}))?.handle ?? null } catch { /* edit not offered */ }
    const clipId = randomUUID()
    clips.set(clipId, {path, name: basename(path), bytes: size, ext, kind: ext === 'mp4' ? 'video' : 'voice', seconds: 0, session: s, cid: s.client.channelID, channelName: '', handle})
    return {clipId, name: basename(path), handle, folder: shown(dir)}
  }

  // ---- per connection
  function reset() {
    for (const c of uploads) c.abort()
    uploads = new Set()
    remote = new Map()
    paused = new WeakMap()
  }
  async function abortAll() { await Promise.all([...saves.keys()].map(abort)) }
  for (const name of ['did-start-navigation', 'render-process-gone', 'destroyed']) win.webContents.on(name, () => { reset(); void abortAll() })
  app.on('will-quit', () => { for (const x of saves.values()) { try { x.file?.close() } catch { /* closing */ } } })

  async function handle(e, op, arg) {
    if (!trusted(e)) return {error: 'Unavailable'}
    try {
      switch (op) {
        case 'state': {
          const s = session()
          if (arg?.set && s?.live) {
            const share = arg.set.serverShare
            if (share === 'never' || share === null) await setServerPref(s, {share: share ?? undefined})
          }
          const dir = await folderPath(), pref = await serverPref(s?.live ? s : null)
          return {folder: {name: shown(dir), free: await freeSpace(dir), custom: !!config.folder}, memory: {total: os.totalmem(), free: os.freemem()},
            platform: process.platform, gpu: await gpu(), server: s?.live ? {share: pref.share ?? null, paused: pausedFor(s)?.reason ?? null} : null}
        }
        case 'save': {
          switch (arg?.op) {
            case 'begin': return await begin(arg)
            case 'write': return await write(arg)
            case 'commit': return await commit(arg)
            case 'abort': return await abort(arg.id)
            case 'post': return await post(arg.clipId, {auto: true, maxBytes: arg.maxBytes})
            default: return {error: 'Unavailable'}
          }
        }
        case 'play': {
          if (arg?.remote) return await fetchRemote(arg.remote)
          const src = arg?.playId ? remote.get(arg.playId) : null
          const start = arg?.start, end = arg?.end
          if (src) {
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > src.size || end - start > PART_MAX) throw new FileNotice('Invalid range.')
            src.used = Date.now()
            return {bytes: src.bytes.slice(start, end)}
          }
          const c = clips.get(arg?.clipId)
          if (!c) throw new FileNotice('This clip is no longer available here.')
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > c.bytes || end - start > PART_MAX) throw new FileNotice('Invalid range.')
          const h = await open(c.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
          try { const bytes = new Uint8Array(end - start); const {bytesRead} = await h.read(bytes, 0, bytes.length, start); return {bytes: bytes.subarray(0, bytesRead)} } finally { await h.close() }
        }
        case 'open': {
          if (arg?.saveRemote) return await saveRemote(arg.saveRemote)
          const c = clips.get(arg?.clipId)
          if (!c) throw new FileNotice('This clip is no longer available here.')
          if (arg.how === 'play') { const r = await shell.openPath(c.path); return r ? {error: 'No app on this PC opens this clip.'} : {} }
          shell.showItemInFolder(c.path)
          return {}
        }
        case 'share': return await post(arg?.clipId, {auto: false})
        case 'folder': {
          const result = await dialog.showOpenDialog(win, {title: 'Save clips to', defaultPath: await folderPath(), properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']})
          if (result.canceled || !result.filePaths?.[0]) return {cancelled: true}
          const dir = result.filePaths[0]
          checkPath(join(dir, 'x.webm'))
          await loadConfig()
          config.folder = dir
          await saveConfig()
          clipsFolderEvents.dispatchEvent(new Event('change'))
          return {folder: {name: shown(dir), free: await freeSpace(dir), custom: true}}
        }
        default: return {error: 'Unavailable'}
      }
    } catch (err) {
      return {error: err instanceof FileNotice ? err.message : err?.code === 'ENOSPC' ? 'Not enough disk space for the clip.' : ['EACCES', 'EPERM', 'EROFS'].includes(err?.code) ? 'Cannot write to the clips folder. Choose another in Settings, Clip That.' : 'Clip request failed.'}
    }
  }
  return {handle, reset, activity: () => ({...activity, saving: saves.size, clips: clips.size, remote: remote.size})}
}
