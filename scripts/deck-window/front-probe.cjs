// Windows: which ways of putting a window in front of a game work on this machine? Each way gets
// a fresh always-on-top window while the game is in front. The answer comes from
// GetForegroundWindow in another process. "ours" is what the app uses; the rest are for the log.
const path = require('node:path')
const F20 = {vk: 0x83, uio: 0x67}, F9 = 0x78
module.exports = async ({TREE, BrowserWindow, globalShortcut, comeForward, send, sleep, until, ok, note, look, backToGame, inGame}) => {
  let uio = null
  try { uio = require(path.join(TREE, 'node_modules/uiohook-napi/prebuilds/win32-x64/uiohook-napi.node')) } catch (e) { note('uiohook in this process', String(e.message)) }
  const id = w => w.getNativeWindowHandle().readBigUInt64LE(0), show = w => { w.show(); w.setAlwaysOnTop(true, 'screen-saver'); w.focus() }
  // A hotkey of ours, pressed by press(); show runs in its handler.
  const hotkey = (key, press) => w => new Promise(resolve => {
    const end = v => { clearTimeout(timer); globalShortcut.unregister(key); resolve(v) }, timer = setTimeout(() => end('no callback'), 1000)
    if (!globalShortcut.register(key, () => { show(w); setImmediate(end) })) return end('not registered')
    void press()
  })
  const tap = async vk => { await send(`keydown ${vk}`); await send(`keyup ${vk}`) }
  const ours = w => new Promise(resolve => { const t = Date.now(); comeForward(sure => { show(w); resolve(`${sure ? 'sure' : 'not sure'} after ${Date.now() - t} ms`) }) })
  const ways = {
    'ours: spare hotkey pressed by the input worker': ours,
    'ours, with Ctrl and Shift held': async w => { await send('keydown 17'); await send('keydown 16'); const r = await ours(w); await send('keyup 16'); await send('keyup 17'); return r },
    'spare hotkey pressed by another program': hotkey('F20', () => tap(F20.vk)),
    'spare hotkey pressed by this process': hotkey('F20', () => uio?.keyTap(F20.uio, 0)),
    'the opening key as a real hotkey (F9)': hotkey('F9', () => tap(F9)),
    'show and focus': w => show(w),
    'minimise, restore, focus': w => { w.minimize(); w.restore(); show(w) },
    'this process presses a key, no hotkey': async w => { uio?.keyTap(F20.uio, 0); await sleep(20); show(w) },
    'Alt held down': async w => { await send('keydown 18'); show(w); await sleep(30); await send('keyup 18') },
    'another program: SetForegroundWindow': async w => { w.showInactive(); return send(`raise ${id(w)} plain`) },
    'another program: empty mouse input first': async w => { w.showInactive(); return send(`raise ${id(w)} mouse`) },
    'another program: AttachThreadInput': async w => { w.showInactive(); return send(`raise ${id(w)} attach`) },
  }
  // deaf: the game has switched other programs' hotkeys off (RIDEV_NOHOTKEYS). Notes only.
  for (const mode of ['visible cursor', 'mouse-look', 'deaf']) {
    const looking = mode === 'mouse-look', deaf = mode === 'deaf'
    if (deaf) await tap(0x75)
    for (const [name, way] of Object.entries(ways)) {
      const tries = mode === 'visible cursor' ? 3 : 2, got = []
      let won = 0, lied = 0
      for (let i = 0; i < tries; i++) {
        if (!await inGame()) await backToGame()
        if (looking) await look(true)
        const w = new BrowserWindow({x: 300, y: 200, width: 400, height: 300, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, title: 'PROBE'})
        await w.loadURL('data:text/html,<title>PROBE</title>')
        const t = Date.now()
        let said
        try { said = await way(w) } catch (e) { said = String(e.message) }
        const front = await until(async () => await send('active') === 'PROBE', 400)
        if (front) won++; else if (w.isFocused()) lied++
        got.push([front ? `${Date.now() - t} ms` : 'front: ' + await send('active'), said].filter(Boolean).join(', '))
        w.destroy(); await sleep(80)
      }
      const line = `${mode} | ${name}`, detail = {inFront: `${won}/${tries}`, ...(lied ? {isFocusedLied: lied} : {}), got}
      if (name.startsWith('ours') && !deaf) ok('to the front, ' + line, won === tries, detail); else note('to the front, ' + line, detail)
    }
  }
  if (!await inGame()) await backToGame()
  await look(false)
  await tap(0x76)
}
