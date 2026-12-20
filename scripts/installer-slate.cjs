// Draws assets/slate-{100,125,150,200}.bmp: the slate's static handover step (dark, no
// version) that installer.nsi shows while it updates a Soundstage that saved
// no picture of its own (0.1.2-alpha.8 and older). Run again after a change
// to ui/update-splash.*:  electron scripts/installer-slate.cjs
'use strict'
const {app, BrowserWindow} = require('electron')
const {spawnSync} = require('node:child_process'), fs = require('node:fs'), path = require('node:path')
const root = path.join(__dirname, '..'), scale = Number(process.env.SLATE_SCALE)
// BGRA to an 8-bit BMP with exactly the colours used (antialiased text on one
// background: well under 256; the nearest is used past that).
function bmp(px, w, h) {
  const count = new Map()
  for (let i = 0; i < px.length; i += 4) { const c = px.readUIntLE(i, 3); count.set(c, (count.get(c) ?? 0) + 1) }
  const palette = [...count].sort((a, b) => b[1] - a[1]).slice(0, 256).map(c => c[0]), index = new Map(palette.map((c, i) => [c, i]))
  const part = (c, s) => (c >> s) & 255, far = (a, b) => [0, 8, 16].reduce((n, s) => n + (part(a, s) - part(b, s)) ** 2, 0)
  const at = c => { if (!index.has(c)) index.set(c, palette.reduce((best, p, i) => far(p, c) < far(palette[best], c) ? i : best, 0)); return index.get(c) }
  const row = (w + 3) & ~3, start = 54 + 1024, out = Buffer.alloc(start + row * h)
  out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(start, 10); out.writeUInt32LE(40, 14)
  out.writeInt32LE(w, 18); out.writeInt32LE(h, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(8, 28); out.writeUInt32LE(256, 46)
  palette.forEach((c, i) => out.writeUInt32LE(c, 54 + i * 4))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[start + (h - 1 - y) * row + x] = at(px.readUIntLE((y * w + x) * 4, 3))
  return {out, colours: count.size}
}
if (!scale) {
  for (const s of [1, 1.25, 1.5, 2]) {
    const r = spawnSync(process.execPath, [...process.argv.slice(1), `--force-device-scale-factor=${s}`], {env: {...process.env, SLATE_SCALE: String(s)}, stdio: 'inherit'})
    if (r.status) process.exit(r.status)
  }
  process.exit(0)
}
app.commandLine.appendSwitch('disable-lcd-text')
app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'slate-')))
app.whenReady().then(async () => {
  const win = new BrowserWindow({width: 480, height: 270, frame: false, show: true, webPreferences: {sandbox: true, partition: 'slate'}})
  await win.loadFile(path.join(root, 'ui/update-splash.html'), {search: 'theme=dark'})
  await win.webContents.executeJavaScript(`showStage({stage:'handover'}); document.getElementById('us').style.height='270px'; document.fonts.ready.then(() => new Promise(r => setTimeout(() => r(1), 300)))`)
  // The first capture of a new window can fail.
  let image = null
  for (let i = 0; i < 5 && !image; i++) image = await win.webContents.capturePage({x: 0, y: 0, width: 480, height: 270}).catch(() => new Promise(r => setTimeout(() => r(null), 300)))
  const {width, height} = image.getSize()
  if (width !== 480 * scale || height !== Math.round(270 * scale)) throw Error(`${width}x${height} at ${scale}`)
  const {out, colours} = bmp(image.toBitmap(), width, height)
  fs.writeFileSync(path.join(root, `assets/slate-${scale * 100}.bmp`), out)
  console.log(`slate-${scale * 100}.bmp ${width}x${height} ${colours} colours`)
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
