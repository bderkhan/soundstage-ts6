import electron, {app, clipboard, ipcMain, nativeImage} from 'electron'
import {mkdir, open, unlink} from 'node:fs/promises'
import {join} from 'node:path'

// Stream snapshots: the renderer encodes one PNG of a watched stream at its
// native resolution; this saves it to Downloads (never replacing a file) or
// copies it to the clipboard. Viewer-local only: nothing is sent anywhere.
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_BYTES = 192 * 1024 * 1024
const MAX_SIDE = 8192
// A press on a pop-out's Snapshot button stays valid this long while the
// pop-out encodes the frame (pop-outs have no preload of their own).
const POPOUT_GESTURE_MS = 8000
const WORLD = 1416

// Local time, yyyyMMdd-HHmmss.
export function fileStamp(date = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}
// One portable file-name part: letters, digits, '-' and '_' only, at most 48
// characters, never empty.
export function safePart(text, fallback) {
  const clean = String(text ?? '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/_+/g, '_').replace(/^[_-]+|[_-]+$/g, '')
  return Array.from(clean).slice(0, 48).join('').replace(/[_-]+$/, '') || fallback
}
// Width and height of a complete PNG (signature, IHDR first, IEND last), or null.
export function pngSize(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 57 || bytes.length > MAX_BYTES) return null
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!b.subarray(0, 8).equals(SIGNATURE) || b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') return null
  if (b.toString('latin1', b.length - 8, b.length - 4) !== 'IEND') return null
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20)
  return width && height && width <= MAX_SIDE && height <= MAX_SIDE ? {width, height} : null
}
// Exclusive create in Downloads: name.png, then name-1.png, name-2.png ...
async function saveToDownloads(bytes, streamer) {
  const dir = app.getPath('downloads')
  await mkdir(dir, {recursive: true})
  const base = `Soundstage_${safePart(streamer, 'stream')}_${fileStamp()}`
  for (let i = 0; i < 1000; i++) {
    const name = i ? `${base}-${i}.png` : `${base}.png`, path = join(dir, name)
    let file
    try { file = await open(path, 'wx', 0o600) } catch (error) { if (error.code === 'EEXIST') continue; throw error }
    try { await file.writeFile(bytes) } catch (error) {
      await file.close().catch(() => {})
      await unlink(path).catch(() => {})
      throw error
    }
    await file.close()
    return name
  }
  throw Object.assign(Error('No free file name'), {code: 'EEXIST'})
}

// Remember genuine presses (mouse or Enter/Space) on a pop-out's Snapshot
// button, read from an isolated world the pop-out's script cannot alter.
function watchPopouts(win) {
  let mark
  win.webContents.on('did-create-window', child => {
    const contents = child.webContents
    const viewer = () => !contents.isDestroyed() && /\/ui\/detached\.html(\?pin=off)?$/.test(contents.getURL())
    const read = code => viewer() ? contents.executeJavaScriptInIsolatedWorld(WORLD, [{code}]).then(v => v === true, () => false) : Promise.resolve(false)
    let down
    contents.on('before-mouse-event', (_, mouse) => {
      if (mouse.button !== 'left' || (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp')) return
      const x = Math.round(mouse.x), y = Math.round(mouse.y)
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return
      const hit = read(`!!document.elementFromPoint(${x}, ${y})?.closest('.ss-snapshot')`)
      if (mouse.type === 'mouseDown') return void (down = hit)
      const first = down
      down = undefined
      if (first) mark = {at: Date.now(), done: Promise.all([first, hit]).then(([a, b]) => a && b)}
    })
    contents.on('before-input-event', (_, input) => {
      if ((input.type === 'keyDown' && input.key === 'Enter' && !input.isAutoRepeat) || (input.type === 'keyUp' && input.key === ' ')) {
        mark = {at: Date.now(), done: read(`!!document.activeElement?.closest?.('.ss-snapshot')`)}
      }
    })
  })
  return async () => {
    const m = mark
    mark = undefined
    return !!m && Date.now() - m.at < POPOUT_GESTURE_MS && await m.done
  }
}

export function installSnapshot({win, trusted}) {
  const popoutPress = watchPopouts(win)
  let busy = false
  // gesture: the preload saw a live user activation in the main window for
  // this request. Otherwise only a fresh pop-out Snapshot press counts.
  ipcMain.handle('snapshot', async (e, op, bytes, streamer, gesture) => {
    if (!trusted(e) || (op !== 'save' && op !== 'copy')) return {error: 'Unavailable'}
    if (gesture !== true && !await popoutPress()) return {error: 'Select Snapshot again to continue.'}
    if (busy) return {error: 'Still saving the previous snapshot.'}
    const size = pngSize(bytes)
    if (!size) return {error: 'That frame could not be captured. Try again.'}
    busy = true
    try {
      if (op === 'copy') {
        const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const image = nativeImage.createFromBuffer(png)
        const got = image.getSize()
        if (image.isEmpty() || got.width !== size.width || got.height !== size.height) return {error: 'That frame could not be copied. Try again.'}
        // Electron 45 replaced writeImage with the async ClipboardItem API.
        if (typeof clipboard.writeImage === 'function') clipboard.writeImage(image)
        else await clipboard.write([new electron.ClipboardItem({'image/png': new Blob([png], {type: 'image/png'})})])
        return size
      }
      return {...size, name: await saveToDownloads(bytes, typeof streamer === 'string' ? streamer.slice(0, 200) : '')}
    } catch (error) {
      if (op === 'copy') return {error: 'Could not copy the frame to the clipboard.'}
      return {error: error.code === 'ENOSPC' ? 'Not enough disk space to save the snapshot.' : 'Could not save the snapshot to Downloads.'}
    } finally { busy = false }
  })
}
