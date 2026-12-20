import {app, clipboard, dialog, ipcMain, shell} from 'electron'
import {randomUUID} from 'node:crypto'
import {mkdir, open, readFile, rename, rmdir, statfs, unlink} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {checkPath, validName} from './channel-files.mjs'
import {shownFolder} from './clips.mjs'
import {fileStamp, safePart} from './snapshot.mjs'
import {OpusWebm} from './recording-webm.mjs'

// Local voice recording, opt-in per session. The page asks for a recording
// (a click, or the Record key: pressed() below), then sets the TeamSpeak
// recording flag (session.mjs, action 'recording') before it sends any audio.
// Audio arrives as Opus packets in batches of about half a second and is
// written at once, only while that same session is live and its flag is
// confirmed, so a crash loses at most the last batch.
//   One file:  <folder>/Soundstage_<channel>_<stamp>.webm
//   Tracks:    <folder>/Soundstage_<channel>_<stamp>/{Mix,You,<Name>...}.webm
// A batch says how many 20 ms frames it covers and main adds exactly that
// many to every track (silence where a track has none, and silence from 0:00
// for someone first heard later), so all files of a recording have the same
// length and line up from their start. Nothing is ever replaced: files are
// created exclusively (0600) in a folder the user chose; the page never names
// or sees a path.
export const MAX_TRACKS = 18          // mix, you and 16 people
const MAX_FRAMES = 500, MAX_PACKET = 1500, MAX_BATCH = 8 * 1024 * 1024
// Stop and save while there is still room to finish every file.
const MIN_FREE = 200 * 1024 * 1024, SPACE_MS = 10000
const PRESS_MS = 3000
const CONFIG = 'recording.json'
const notice = error => error?.message?.startsWith('Choose a local file') ? 'Recordings can’t be saved in that folder. Choose another in Settings, Recording.'
  : error?.code === 'ENOSPC' ? 'Not enough disk space for a recording.'
    : ['EACCES', 'EPERM', 'EROFS', 'EISDIR', 'ENOTDIR', 'ENOENT'].includes(error?.code) ? 'Cannot write to the recordings folder. Choose another in Settings, Recording.'
      : 'Could not create the recording.'

async function freeSpace(path) {
  for (let p = path; ; p = dirname(p)) {
    try { const s = await statfs(p); return Number(s.bavail) * Number(s.bsize) } catch { /* not there yet */ }
    if (dirname(p) === p) return null
  }
}
// name, name-1, name-2 ...: make(name) must create exclusively.
async function unused(make) {
  for (let i = 0; i < 1000; i++) {
    try { return await make(i ? `-${i}` : '') } catch (error) { if (error?.code !== 'EEXIST') throw error }
  }
  throw Object.assign(Error('No free file name'), {code: 'EEXIST'})
}
// A 20 ms Opus packet (RFC 6716 §3.1: one frame, 20 ms configuration).
const twentyMs = p => (p[0] & 3) === 0 && (p[0] >> 3 >= 16 ? (p[0] >> 3) % 4 === 3 : p[0] >> 3 >= 12 ? (p[0] >> 3) % 2 === 1 : (p[0] >> 3) % 4 === 1)

// A batch from the page -> {frames, tracks: Map(index -> {name, packets})} or null.
function readBatch(arg, rec) {
  const frames = arg?.frames, list = arg?.tracks
  if (!Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES || !Array.isArray(list) || list.length > MAX_TRACKS) return null
  const tracks = new Map()
  let bytes = 0
  for (const x of list) {
    if (!Number.isInteger(x?.track) || x.track < 0 || x.track >= (rec.dir ? MAX_TRACKS : 1) || tracks.has(x.track)) return null
    if (!(x.sizes instanceof Uint16Array) || x.sizes.length !== frames || !(x.data instanceof Uint8Array) || (bytes += x.data.length) > MAX_BATCH) return null
    const packets = []
    let at = 0
    for (const n of x.sizes) {
      const p = x.data.subarray(at, at += n)
      if (n > MAX_PACKET || p.length !== n || n && !twentyMs(p)) return null
      packets.push(p)
    }
    if (at !== x.data.length) return null
    tracks.set(x.track, {name: typeof x.name === 'string' ? x.name.slice(0, 200) : '', packets})
  }
  return {frames, tracks}
}

export function installRecording({win, trusted, session}) {
  let current, starting = false, config, saved, press = -Infinity
  const userData = app.getPath('userData')
  async function folder() {
    if (config === undefined) {
      try { const raw = JSON.parse(await readFile(join(userData, CONFIG), 'utf8')); config = typeof raw?.folder === 'string' ? raw.folder : '' } catch { config = '' }
    }
    return config || join(app.getPath('downloads'), 'Soundstage Recordings')
  }
  async function info() {
    const dir = await folder()
    return {folder: shownFolder(dir), free: await freeSpace(dir)}
  }
  async function create(rec, index, name) {
    const file = await unused(suffix => open(join(rec.dir, `${name}${suffix}.webm`), 'wx', 0o600).then(handle => ({handle, name: `${name}${suffix}.webm`})))
    return add(rec, index, file)
  }
  async function add(rec, index, {handle, name}) {
    const track = {file: handle, name, path: join(rec.dir ?? rec.folder, name), webm: new OpusWebm(handle)}
    rec.tracks.set(index, track)
    await track.webm.open()
    return track
  }
  // Portable file name for a speaker; never Mix or You, which are ours.
  function speakerName(name) {
    const part = safePart(name, 'Speaker')
    return !validName(part + '.webm') || /^(mix|you)$/i.test(part) ? `Speaker_${part}` : part
  }
  async function finish(rec, {discard = false} = {}) {
    if (current === rec) current = undefined
    rec.done ??= (async () => {
      rec.closed = true
      await rec.queue.catch(() => {})
      const empty = discard || !rec.frames
      const files = []
      for (const t of rec.tracks.values()) {
        if (!empty) await t.webm.finish().catch(() => {})
        if (!empty) await t.file.sync().catch(() => {})
        await t.file.close().catch(() => {})
        if (empty) await unlink(t.path).catch(() => {})
        else files.push({name: t.name, bytes: t.webm.bytes})
      }
      if (empty) { if (rec.dir) await rmdir(rec.dir).catch(() => {}); return {files: [], ms: 0, empty: true} }
      saved = {path: rec.dir ?? rec.tracks.get(0).path, dir: !!rec.dir}
      return {name: basename(saved.path), dir: !!rec.dir, files, ms: rec.frames * 20, bytes: files.reduce((n, f) => n + f.bytes, 0)}
    })()
    return rec.done
  }
  // Stopped from here: channel change, write failure, full disk, disconnect
  // or window close. Every file is finished now. While the session stays live
  // its flag is cleared too; a disconnect clears it in Session.close().
  async function stop(reason) {
    const rec = current
    if (!rec) return
    const done = finish(rec)
    if (['channel', 'write', 'space'].includes(reason) && rec.session.live) rec.session.action('recording', {active: false}).catch(() => {})
    else rec.session.recording = false
    const result = await done
    if (!win.isDestroyed()) win.webContents.send('update', 'recording', {stopped: true, reason, ...result})
  }
  async function start(arg) {
    const s = session()
    if (current || starting) return {error: 'Already recording.'}
    if (!s?.live) return {error: 'Not connected.'}
    const channel = s.client.channelID, tracks = arg?.tracks === true
    starting = true
    const rec = {tracks: new Map(), session: s, frames: 0, queue: Promise.resolve(), checked: 0}
    try {
      rec.folder = await folder()
      checkPath(join(rec.folder, 'x.webm'))
      await mkdir(rec.folder, {recursive: true, mode: 0o700})
      rec.free = await freeSpace(rec.folder)
      if (rec.free !== null && rec.free < MIN_FREE) throw Object.assign(Error('Full'), {code: 'ENOSPC'})
      const base = `Soundstage_${safePart(s.client.view.channel(channel)?.name, 'channel')}_${fileStamp()}`
      if (tracks) {
        rec.dir = await unused(async suffix => { const dir = join(rec.folder, base + suffix); await mkdir(dir, {mode: 0o700}); return dir })
        await create(rec, 0, 'Mix')
        await create(rec, 1, 'You')
      } else await add(rec, 0, await unused(suffix => open(join(rec.folder, `${base}${suffix}.webm`), 'wx', 0o600).then(handle => ({handle, name: `${base}${suffix}.webm`}))))
    } catch (error) {
      starting = false
      await finish(rec, {discard: true})
      return {error: notice(error)}
    }
    starting = false
    if (session() !== s || !s.live || s.client.channelID !== channel || current) {
      await finish(rec, {discard: true})
      return {error: 'Connection changed. Nothing was recorded.'}
    }
    current = rec
    return {name: basename(rec.dir ?? rec.tracks.get(0).path), folder: shownFolder(rec.folder), free: rec.free}
  }
  async function append(rec, batch) {
    if (rec.closed) return
    for (const index of rec.tracks.keys()) if (!batch.tracks.has(index)) batch.tracks.set(index, {packets: null})
    for (const [index, {name, packets}] of batch.tracks) {
      const track = rec.tracks.get(index) ?? await create(rec, index, speakerName(name))
      // Someone first heard now: silence from 0:00 up to here.
      if (track.webm.frames < rec.frames) await track.webm.silence(rec.frames - track.webm.frames)
      if (packets) await track.webm.append(packets); else await track.webm.silence(batch.frames)
    }
    rec.frames += batch.frames
    if (Date.now() - rec.checked > SPACE_MS) { rec.checked = Date.now(); rec.free = await freeSpace(rec.folder) }
  }
  ipcMain.handle('recording', async (e, op, arg, gesture) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    const s = session(), rec = current
    if (op === 'start') {
      // A live click or key press in the page, or a Record key press that
      // main itself saw a moment ago (one start per press).
      const key = performance.now() - press < PRESS_MS
      press = -Infinity
      if (gesture !== true && !key) return {error: 'Select Record again to continue.'}
      return start(arg)
    }
    if (op === 'chunk') {
      // Only behind a confirmed recording flag on the session that owns the files.
      if (!rec || rec.session !== s || !s?.live || s.recording !== true) return {error: 'Not recording.'}
      const batch = readBatch(arg, rec)
      if (!batch) return {error: 'Invalid audio chunk.'}
      const write = rec.queue.then(() => append(rec, batch))
      rec.queue = write
      try { await write } catch (error) {
        void stop('write')
        return {error: error?.code === 'ENOSPC' ? 'Disk full. The recording was stopped and saved.' : 'Could not write the recording. It was stopped and saved.'}
      }
      if (rec.free !== null && rec.free < MIN_FREE) { void stop('space'); return {error: 'Almost out of disk space. The recording was stopped and saved.'} }
      let bytes = 0
      for (const t of rec.tracks.values()) bytes += t.webm.bytes
      return {bytes, free: rec.free}
    }
    if (op === 'stop') return rec ? finish(rec) : {error: 'Not recording.'}
    // The flag was refused: remove the still-empty files this created.
    if (op === 'discard') { if (rec) await finish(rec, {discard: !rec.frames}); return {} }
    if (op === 'info') return info()
    if (gesture !== true) return {error: 'Select the button again to continue.'}
    if (op === 'folder') {
      const result = await dialog.showOpenDialog(win, {title: 'Save Recordings To', defaultPath: await folder(), properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']})
      const dir = result.canceled ? '' : result.filePaths[0]
      if (!dir) return {cancelled: true}
      try { checkPath(join(dir, 'x.webm')) } catch { return {error: 'Choose a folder on this PC, outside an app archive.'} }
      const file = join(userData, CONFIG), temp = `${file}.${randomUUID()}.tmp`
      try {
        const h = await open(temp, 'wx', 0o600)
        try { await h.writeFile(JSON.stringify({v: 1, folder: dir})) } finally { await h.close() }
        await rename(temp, file)
      } catch { await unlink(temp).catch(() => {}); return {error: 'Could not save your choice.'} }
      config = dir
      return info()
    }
    // The last recording saved in this run.
    if (op === 'reveal') { if (!saved) return {error: 'Nothing recorded yet.'}; shell.showItemInFolder(saved.dir ? join(saved.path, 'Mix.webm') : saved.path); return {} }
    if (op === 'copy-path') { if (!saved) return {error: 'Nothing recorded yet.'}; await clipboard.writeText(saved.dir ? saved.path : dirname(saved.path)); return {} }
    return {error: 'Unavailable'}
  })
  // pressed(): the global Record key went down (hotkeys.mjs onPress).
  return {stop, pressed() { press = performance.now() }}
}
