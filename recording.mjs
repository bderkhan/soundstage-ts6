import {app, dialog, ipcMain} from 'electron'
import {mkdir, open, unlink} from 'node:fs/promises'
import {basename, extname, join, normalize} from 'node:path'
import {checkPath} from './channel-files.mjs'
import {fileStamp, safePart} from './snapshot.mjs'

// Local voice recording, opt-in per session. The page asks for a file (native
// Save dialog), then sets the TeamSpeak recording flag (session.mjs, action
// 'recording') before it sends any audio. Chunks are appended as they arrive,
// only while that same session is live and its flag is confirmed, so a crash
// loses at most the last chunk. Nothing is ever replaced: the file is created
// exclusively (0600) and a name that exists is refused.
const MAX_CHUNK = 8 * 1024 * 1024
const notice = error => error?.message?.startsWith('Choose a local file') ? error.message
  : error?.code === 'EEXIST' ? 'A file with that name already exists. Recordings never replace files; choose a new name.'
    : error?.code === 'ENOSPC' ? 'Not enough disk space for the recording.'
      : ['EACCES', 'EPERM', 'EROFS', 'EISDIR', 'ENOENT'].includes(error?.code) ? 'Cannot write there. Choose another folder.'
        : 'Could not open the recording file.'

export function installRecording({win, trusted, session}) {
  let current, choosing = false
  async function finish(rec) {
    if (current === rec) current = undefined
    if (rec.closed) return rec.closed
    rec.closed = (async () => {
      await rec.queue.catch(() => {})
      await rec.file.sync().catch(() => {})
      await rec.file.close().catch(() => {})
      if (!rec.bytes && rec.discard) await unlink(rec.path).catch(() => {})
      return {name: rec.name, bytes: rec.bytes}
    })()
    return rec.closed
  }
  // Stopped from here: channel change, write failure, disconnect or window
  // close. The file is closed now. While the session stays live its flag is
  // cleared too; a disconnect clears it in Session.close().
  async function stop(reason) {
    const rec = current
    if (!rec) return
    rec.session.recording = false
    const done = await finish(rec)
    if ((reason === 'channel' || reason === 'write') && rec.session.live) rec.session.action('recording', {active: false}).catch(() => {})
    if (!win.isDestroyed()) win.webContents.send('update', 'recording', {stopped: true, reason, ...done})
  }
  ipcMain.handle('recording', async (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    const s = session(), rec = current
    if (op === 'start') {
      if (rec || choosing) return {error: 'Already recording.'}
      if (!s?.live) return {error: 'Not connected.'}
      const channel = s.client.channelID, name = s.client.view.channel(channel)?.name
      choosing = true
      let result
      try {
        await mkdir(app.getPath('downloads'), {recursive: true}).catch(() => {})
        result = await dialog.showSaveDialog(win, {title: 'Save Recording',
          defaultPath: join(app.getPath('downloads'), `Soundstage_${safePart(name, 'channel')}_${fileStamp()}.webm`),
          filters: [{name: 'WebM audio (Opus)', extensions: ['webm']}], properties: ['dontAddToRecent', 'showOverwriteConfirmation', 'createDirectory']})
      } finally { choosing = false }
      if (result.canceled || !result.filePath) return {cancelled: true}
      if (session() !== s || !s.live || s.client.channelID !== channel || current) return {error: 'Connection changed. Nothing was recorded.'}
      let path = normalize(result.filePath)
      if (extname(path).toLowerCase() !== '.webm') path += '.webm'
      let file
      try {
        checkPath(path)
        file = await open(path, 'wx', 0o600)
      } catch (error) { return {error: notice(error)} }
      if (session() !== s || !s.live || s.client.channelID !== channel || current) {
        await file.close().catch(() => {})
        await unlink(path).catch(() => {})
        return {error: 'Connection changed. Nothing was recorded.'}
      }
      current = {file, path, name: basename(path), bytes: 0, session: s, queue: Promise.resolve()}
      return {name: current.name}
    }
    if (op === 'chunk') {
      // Only behind a confirmed recording flag on the session that owns the file.
      if (!rec || rec.session !== s || !s?.live || s.recording !== true) return {error: 'Not recording.'}
      if (!(arg instanceof Uint8Array) || !arg.length || arg.length > MAX_CHUNK) return {error: 'Invalid audio chunk.'}
      const write = rec.queue.then(() => rec.file.write(arg))
      rec.queue = write
      try { await write } catch (error) {
        void stop('write')
        return {error: error?.code === 'ENOSPC' ? 'Disk full. The recording was stopped and saved.' : 'Could not write the recording. It was stopped and saved.'}
      }
      rec.bytes += arg.length
      return {bytes: rec.bytes}
    }
    if (op === 'stop') return rec ? await finish(rec) : {error: 'Not recording.'}
    // The flag was refused: remove the still-empty file this created.
    if (op === 'discard') {
      if (rec) { rec.discard = true; await finish(rec) }
      return {}
    }
    return {error: 'Unavailable'}
  })
  return {stop}
}
