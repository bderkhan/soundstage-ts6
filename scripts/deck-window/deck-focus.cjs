// Deck window check: the real deck-window.mjs, deck-hub.mjs, preload and placement over a
// stand-in game in its own process, driven with real OS input. Linux (X11) and Windows.
//   electron deck-focus.cjs [case ...]
// env: TREE (the app's folder), GAME (Linux: game.cjs; Windows: deck-game.exe), OUT (json; the
// same lines as text go beside it, because a Windows GUI program has no console). Exit 1 on a FAIL.
const {app, BrowserWindow, screen} = require('electron')
const {execFile, spawn} = require('node:child_process')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const {pathToFileURL} = require('node:url')

const WIN = process.platform === 'win32', TREE = path.resolve(process.env.TREE || path.join(__dirname, '..'))
const temp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'deck-window-'))
const LOG = process.env.GAME_LOG || path.join(temp, 'game.log'), GAME = process.env.GAME
const DATA = process.env.DECK_DATA || path.join(temp, 'data')
app.setPath('userData', DATA)
app.on('window-all-closed', () => {})
const only = process.argv.slice(2).filter(a => /^[a-z]+$/.test(a))
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, ms = 3000) { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(15) } }

// ---------- real input ----------
let input = null, answers = []
function windowsInput(line) {
  if (!input) {
    input = spawn(GAME, ['input'], {stdio: ['pipe', 'pipe', 'inherit']})
    let text = ''
    input.stdout.on('data', d => { text += d; for (let i; (i = text.indexOf('\n')) >= 0; text = text.slice(i + 1)) answers.shift()?.(text.slice(0, i).trim()) })
  }
  return new Promise(resolve => { answers.push(resolve); input.stdin.write(line + '\n') })
}
const xdo = (...a) => new Promise(resolve => execFile('xdotool', a.map(String), {timeout: 8000}, (e, so) => resolve(e ? '' : so.trim())))
const KEYS = {w: [0x57, 'w'], Escape: [0x1b, 'Escape'], F8: [0x77, '74']} // Linux: the key code, because xdotool adds Alt to F8
const io = WIN ? {
  move: (x, y) => { const p = screen.dipToScreenPoint({x: Math.round(x), y: Math.round(y)}); return windowsInput(`move ${p.x} ${p.y}`) }, // answers once the pointer is there
  click: (n = 1, gap = 0, button = 1) => windowsInput(`click ${n} ${gap} ${button}`),
  button: (what, button = 1) => windowsInput(`${what} ${button}`),
  key: (what, key) => windowsInput(`key${what} ${KEYS[key][0]}`),
  active: () => windowsInput('active'),
} : {
  move: (x, y) => xdo('mousemove', Math.round(x), Math.round(y)),
  click: (n = 1, gap = 0, button = 1) => xdo('click', '--repeat', n, '--delay', gap || 1, button),
  button: (what, button = 1) => xdo('mouse' + what, button),
  key: (what, key) => xdo('key' + what, KEYS[key][1]),
  active: () => xdo('getactivewindow', 'getwindowname'),
}
const tapKey = async key => { await io.key('down', key); await sleep(40); await io.key('up', key) }

// ---------- the game ----------
const log = () => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const since = (t, ...kinds) => log().filter(x => x.t >= t && kinds.includes(x.k))
const opening = x => x.t <= openedAt && /key/.test(x.k) && ['F8', 0x77].includes(x.v)
const leaks = t => since(t, 'mousedown', 'keydown', 'rawclick', 'rawkey').filter(x => !opening(x)).map(x => `${x.k}:${x.v}${x.at ? ` at ${x.at} over ${x.under}` : ''}`)
let front = ''
const inGame = async () => (front = await io.active()) === 'FAKEGAME'
let game
async function startGame() {
  game = WIN ? spawn(GAME, ['game', LOG], {stdio: 'ignore'})
    : spawn(process.execPath, [GAME, '--ozone-platform=x11'], {env: {...process.env, GAME_LOG: LOG}, stdio: 'ignore'})
  if (!await until(() => log().some(x => x.k === 'ready'), 20000)) throw Error('the game did not start')
  await sleep(500)
  await io.move(40, 700); await io.click(); await sleep(300)
  if (!await until(inGame)) throw Error('the game is not in front: ' + (WIN ? await windowsInput('active 1') : await io.active()))
}

// ---------- the app around the deck window ----------
const pad = n => 'p' + String(n).padStart(12, '0'), snd = n => String(n).padStart(16, '0')
let deckWindow, hub, win, deck, played = [], refuse = null, delay = 8, live = true, opened = []
function makeDeck() {
  const listeners = new Set(), pads = Array.from({length: 15}, (_, i) => i < 10
    ? {id: pad(i), col: i % 5, row: i / 5 | 0, kind: 'sound', sound: snd(i)} : {id: pad(i), col: i % 5, row: i / 5 | 0, kind: 'action', action: 'mute'})
  const data = {v: 2, rev: 1, grid: {cols: 5, rows: 3}, popup: {closeAfterPlay: true, key: null}, soundKeys: true, tabs: [{id: 't000000000000', name: 'T', pads}], sounds: {}}
  return {
    data, edits: [], fail: false,
    async state() { return structuredClone(data) },
    async edit(a) {
      this.edits.push(structuredClone(a))
      if (this.fail) return {error: 'disk'}
      if (a.op === 'grid') data.grid = {cols: a.cols, rows: a.rows}
      if (a.op === 'popup') Object.assign(data.popup, 'closeAfterPlay' in a ? {closeAfterPlay: a.closeAfterPlay} : {}, 'key' in a ? {key: a.key} : {})
      data.rev++
      for (const fn of listeners) fn(structuredClone(data))
      return {value: {rev: data.rev}}
    },
    keys: () => ({on: true, open: data.popup.key, keys: []}),
    find: id => { const p = pads.find(p => p.id === id); return p ? p.sound ? {sound: p.sound} : {pad: {id, action: p.action}} : null },
    refs: () => [], place: async () => ({error: 'x'}), on(fn) { listeners.add(fn) },
  }
}
const KEY = {type: 'key', code: 'F8', mods: []}
let modules
async function install() {
  if (!modules) {
    // A copy of the app's deck files, with a test page in place of the real view.
    for (const f of ['deck-window.mjs', 'deck-hub.mjs', 'deck-preload.cjs', 'popout-placement.mjs']) fs.copyFileSync(path.join(TREE, f), path.join(temp, f))
    fs.mkdirSync(path.join(temp, 'ui'), {recursive: true})
    fs.cpSync(path.join(TREE, 'ui/deck'), path.join(temp, 'ui/deck'), {recursive: true})
    fs.cpSync(path.join(TREE, 'ui/fonts'), path.join(temp, 'ui/fonts'), {recursive: true})
    fs.copyFileSync(path.join(TREE, 'ui/onair-tokens.css'), path.join(temp, 'ui/onair-tokens.css'))
    fs.copyFileSync(path.join(__dirname, 'page.js'), path.join(temp, 'ui/deck/window.js'))
    modules = [await import(pathToFileURL(path.join(temp, 'deck-window.mjs'))), await import(pathToFileURL(path.join(temp, 'deck-hub.mjs')))]
  }
  deck ??= makeDeck()
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({x: 60, y: 60, width: 840, height: 570, title: 'APP', show: false})
    await win.loadURL('data:text/html,<title>APP</title>app')
    win.webContents.send = (_channel, value) => {
      if (!value?.ask) return
      const {req, kind, arg} = value.ask
      let reply = {value: true}
      if (kind === 'press' && arg.down && arg.sound) { if (refuse) reply = {refused: refuse}; else played.push(arg.pad) }
      if (kind === 'open') opened.push(arg)
      setTimeout(() => hub.handle(null, 'answer', {req, value: reply}), delay)
    }
  }
  const first = !hub
  deckWindow = modules[0].installDeckWindow({win, userData: DATA, deck, isLive: () => live, onChange: () => hub?.windowChanged()})
  if (first) hub = modules[1].installDeckHub({win, store: deck, soundboard: {onchange() {}, lib: async () => ({})}, art: {sweep() {}},
    deckWindow: new Proxy({}, {get: (_, k) => deckWindow[k]}), hotkeys: () => null})
}
const deckBW = () => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Sound Deck')
const page = code => deckBW().webContents.executeJavaScript(code)
const focused = () => until(() => deckBW()?.isVisible() && deckBW().isFocused())
// The opening key is pressed for real, in whatever window has the keyboard, and reported the
// way hotkeys.mjs does. The hook only listens, so the game sees the press that opens the deck.
let openedAt = 0
async function press(down) {
  await io.key(down ? 'down' : 'up', 'F8'); deckWindow.key(down)
  if (down) { await focused(); openedAt = Date.now() }
}
const tap = async () => { await io.key('down', 'F8'); deckWindow.key(true); await sleep(60); await io.key('up', 'F8'); deckWindow.key(false) }
const gone = () => until(() => !deckBW()?.isVisible())
async function centre(i) {
  const b = deckBW().getBounds(), r = await page(`(()=>{const r=document.getElementById('b${i}').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
  return [b.x + r[0], b.y + r[1]]
}
const over = async i => io.move(...await centre(i))
async function openByKey() { await tap(); if (!await focused()) throw Error('the pop-up did not take focus'); openedAt = Date.now(); await sleep(120) }
const calm = async () => { await gone(); await sleep(350) }

// ---------- checks ----------
const rows = []
let bad = 0
// Also to a file as it goes: a Windows GUI program has no console, and a crash leaves the trail.
const say = (...a) => { const line = a.filter(x => x !== '').join(' '); console.log(line); if (process.env.OUT) fs.appendFileSync(process.env.OUT.replace(/json$/, 'txt'), line + '\n') }
function ok(name, pass, detail) { rows.push({name, pass: !!pass, ...(detail === undefined ? {} : {detail})}); if (!pass) bad++; say(pass ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail)) }
const note = (name, detail) => { rows.push({name, detail}); say('note', name, JSON.stringify(detail)) }
const wayland = process.env.FAKE_WAYLAND === '1'
if (wayland) process.env.XDG_SESSION_TYPE = 'wayland'
const cases = {
  async fresh() {
    deckWindow.sync()
    await deckWindow.to('closed'); await deckWindow.to('busy', {on: true}); await deckWindow.to('strip', {on: true, height: 40}); await deckWindow.to('strip', {on: false}); await deckWindow.to('busy', {on: false})
    live = false; deckWindow.sync(); live = true; deckWindow.sync(); await sleep(300)
    ok('fresh profile, connected, no opening key: no deck window, no files', !deckBW() && !fs.readdirSync(DATA).some(f => /deck/.test(f)), {windows: BrowserWindow.getAllWindows().map(w => w.getTitle())})
    await deck.edit({op: 'popup', key: KEY})
    ok('opening key set while connected: kept ready, hidden', await until(() => deckBW() && !deckBW().isVisible()) && deckWindow.state().mode === 'closed')
    live = false; deckWindow.sync(); await sleep(100)
    ok('disconnected: gone again', !deckBW())
    live = true; deckWindow.sync(); await sleep(600)
  },
  async rounds() {
    for (const look of [false, true]) {
      let one = 0, back = 0, leaked = [], took = [], returned = [], instead = new Set()
      for (let i = 0; i < 20; i++) {
        await io.move(100, 100)
        if (look) { const c = Date.now(); await io.click(1, 0, 3); await until(() => since(c, 'look').some(x => x.v === true), 1500); await sleep(60) }
        const n = played.length, t = Date.now()
        await tap()
        if (!await focused()) { leaked.push('no focus'); continue }
        took.push(Date.now() - t); openedAt = Date.now()
        await sleep(100); await over(i % 10); await sleep(40); await io.click()
        await gone(); const hidden = Date.now()
        if (await until(inGame, 1000)) { back++; returned.push(Date.now() - hidden) } else instead.add(WIN ? await windowsInput('active 1') : front)
        await sleep(300)
        one += played.length - n === 1 ? 1 : 0
        leaked.push(...leaks(t).map(x => `round ${i + 1} ${x}`))
      }
      took.sort((a, b) => a - b); returned.sort((a, b) => a - b)
      ok(`20 rounds, ${look ? 'mouse-look' : 'visible cursor'}: one sound, game active again, nothing in the game`, one === 20 && back === 20 && !leaked.length,
        {oneSound: one, gameActive: back, ...(instead.size ? {activeInstead: [...instead]} : {}), leaked, openMs: {median: took[10], worst: took.at(-1)}, backMs: {median: returned[10], worst: returned.at(-1)}})
    }
    const t = Date.now(); await tapKey('w'); await sleep(150)
    ok('typing works in the game afterwards', leaks(t).some(x => /keydown/.test(x)), leaks(t))
    ok('the game was never minimised', !since(0, 'minimize').length)
  },
  async clicks() {
    for (const gap of [90, 130, 200, 300]) {
      let sounds = 0, back = 0, leaked = 0
      for (let i = 0; i < 5; i++) {
        const n = played.length
        await io.move(100, 100); await openByKey(); await over(2); await sleep(40)
        const t = Date.now()
        await io.click(4, gap); await calm()
        sounds += played.length - n; back += await inGame() ? 1 : 0; leaked += leaks(t).length
      }
      const detail = {sounds, clicksInGame: leaked, gameActive: back}
      if (gap === 300) note('5 rounds of 4 clicks, 300 ms apart (known limit)', detail)
      else ok(`5 rounds of 4 clicks, ${gap} ms apart: one sound each, none in the game`, sounds === 5 && !leaked && back === 5, detail)
    }
    delay = 180
    const n = played.length
    await openByKey(); await over(1); const t = Date.now(); await io.click(3, 90); await calm()
    ok('slow answer from the app page: still one sound, none in the game', played.length - n === 1 && !leaks(t).length, {sounds: played.length - n, leaked: leaks(t)})
    delay = 8
    refuse = 'cooldown'; await openByKey(); await over(1); await io.click(); await sleep(700)
    const stays = deckBW().isVisible(); refuse = null
    const m = played.length; await io.click(); await calm()
    ok('a refused press keeps the pop-up, the next one plays and closes', stays && played.length - m === 1)
  },
  async keys() {
    let t = Date.now()
    await openByKey(); await tapKey('w'); await sleep(100)
    ok('typing while open goes to the deck', (await page('window.seen')).includes('KeyW') && !leaks(t).length, leaks(t))
    await tapKey('Escape'); await gone()
    ok('Esc closes, game active', await until(inGame) && !leaks(t).length, leaks(t))
    await openByKey(); t = Date.now(); await io.key('down', 'Escape'); await sleep(1100); await io.key('up', 'Escape'); await calm()
    ok('Esc held for a second: closed, no repeat in the game', !leaks(t).length && await inGame(), leaks(t))
    await openByKey(); await over(3); t = Date.now(); let n = played.length
    await io.button('down'); await sleep(700); await io.button('up'); await calm()
    ok('a long click: one sound, closes when let go, nothing in the game', played.length - n === 1 && !since(t, 'mousedown', 'mouseup').length && await inGame(), since(t, 'mousedown', 'mouseup'))
    await openByKey(); await tap(); await gone()
    ok('a second tap closes', await until(inGame))
    await io.move(100, 100); t = Date.now(); await press(true); await sleep(450); n = played.length
    await over(1); await io.click(); await sleep(150); await over(2); await io.click(); await sleep(500)
    const open = deckBW().isVisible(); await press(false); await gone(); await sleep(200)
    ok('held: shows until let go, every press plays, no repeat in the game', open && played.length - n === 2 && await until(inGame) && !leaks(t).length, {open, played: played.length - n, leaked: leaks(t)})
    await press(true); await over(1); await io.click(); await press(false); await calm()
    ok('a sound within a short tap still closes it', !deckBW().isVisible() && await inGame())
    // The app is busy while the pop-up opens: the release arrives late, all at once.
    await io.key('down', 'F8'); deckWindow.key(true); await io.key('up', 'F8')
    const show = deckBW().show; deckBW().show = function () { const end = Date.now() + 450; while (Date.now() < end); return show.call(this) }
    await focused(); deckWindow.key(false); delete deckBW().show; await sleep(500)
    ok('a tap while opening is slow stays a tap', deckBW().isVisible()); openedAt = Date.now(); await tap(); await gone(); await until(inGame)
  },
  async stays() {
    await openByKey(); let n = played.length
    await over(11); await io.click(); await sleep(500)
    ok('a control square does not close it', deckBW().isVisible())
    await deckWindow.to('busy', {on: true}); await over(1); await io.click(); await sleep(600)
    ok('stays while a menu is open', deckBW().isVisible()); await deckWindow.to('busy', {on: false})
    await page('port.window("pin")'); await over(1); await io.click(); await sleep(100); await io.click(); await sleep(600)
    ok('kept open: every press plays', deckBW().isVisible() && deckWindow.state().pinned && played.length - n === 3 && deck.data.popup.closeAfterPlay === false, played.length - n)
    await io.move(40, 700); await io.click(); await until(inGame)
    const visible = deckBW().isVisible(); await tap()
    ok('kept open while you play, the key brings the mouse back to it', visible && await focused())
    await tap(); await gone(); ok('and the next tap closes it', await until(inGame))
    await page('port.window("pin")')
  },
  async app() {
    await openByKey(); await over(0); await io.move(...await centre(14))
    const b = deckBW()
    await hub.handle(null, 'open', {to: 'setup'}).catch(() => {}); await sleep(400)
    ok('Set up: the app is in front, not the game', !b.isVisible() && await io.active() === 'APP' && opened.length > 0, await io.active())
    win.hide(); await sleep(300); await io.move(40, 700); await io.click(); await until(inGame)
    const n = played.length
    await openByKey(); await over(4); await io.click(); await calm()
    ok('works with the app in the tray', played.length - n === 1 && !win.isVisible() && await inGame())
  },
  async crash() {
    await openByKey()
    deckBW().webContents.forcefullyCrashRenderer(); await until(() => deckWindow.state().mode === 'closed')
    ok('page crash: pop-up gone, game active', await until(inGame) && await gone())
    await sleep(600); const n = played.length
    await openByKey(); await over(4); await io.click(); await calm()
    ok('and it opens and plays again', played.length - n === 1)
  },
  async size() {
    await openByKey()
    const w = deckBW(), inner = () => page('[innerWidth,innerHeight]'), base = w.getBounds()
    ok('5 x 3 at 96 px is 536 x 360, as in the contract', (await inner()).join() === '536,360' && base.width === 536 && base.height === 360, {inner: await inner(), base})
    await deckWindow.to('strip', {on: true, height: 40}); await sleep(250)
    const grown = w.getBounds()
    ok('the strip grows the window down by 52', grown.height === 412 && grown.y === base.y && grown.x === base.x, grown)
    for (const height of [63, 40, 63, 40]) await deckWindow.to('strip', {on: true, height})
    await deckWindow.to('strip', {on: true, height: 63}); await sleep(250)
    ok('three lines: 75, from the same base however often it is sent', w.getBounds().height === 435 && w.getBounds().y === base.y, w.getBounds())
    ok('a nonsense height is refused', (await deckWindow.to('strip', {on: true, height: 4000})).error && (await deckWindow.to('strip', {on: true, height: '9'})).error && (await deckWindow.to('strip', {on: true})).error && w.getBounds().height === 435)
    await deckWindow.to('strip', {on: false}); await sleep(250)
    ok('and back', JSON.stringify(w.getBounds()) === JSON.stringify(base), w.getBounds())
    const area = screen.getPrimaryDisplay().workArea
    w.setBounds({...base, y: area.y + area.height - 380}); await sleep(1500)
    const low = w.getBounds(); await deckWindow.to('strip', {on: true, height: 40}); await sleep(250)
    ok('no room below: same size, the squares scroll', w.getBounds().height === 360 && w.getBounds().y === low.y, w.getBounds())
    await deckWindow.to('strip', {on: false})
    for (const [grid, name] of [[{cols: 10, rows: 10}, '10 x 10'], [{cols: 20, rows: 30}, '20 x 30'], [{cols: 5, rows: 3}, '5 x 3']]) {
      await deck.edit({op: 'grid', ...grid}); await sleep(600)
      const b = w.getBounds(), {k} = deckWindow.state()
      ok(`${name} fits the screen`, b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height && k >= 56 && k <= 96, {k, b})
    }
    await deckWindow.to('closed'); await calm()
  },
  async drag() {
    await openByKey(); await page('port.window("pin")')
    const w = deckBW(), pull = async (from, by) => {
      const b = w.getBounds(), o = edge, at = {right: [b.x + b.width + o, b.y + b.height / 2], left: [b.x - 1 - o, b.y + b.height / 2], corner: [b.x + b.width + o, b.y + b.height + o]}[from]
      await io.move(...at); await sleep(120); await io.button('down'); await sleep(80)
      for (let i = 1; i <= 8; i++) { await io.move(at[0] + by[0] * i / 8, at[1] + by[1] * i / 8); await sleep(25) }
      const during = {...deckWindow.state(), w: w.getBounds().width}
      await sleep(80); await io.button('up'); await sleep(40); await io.move(at[0] + by[0] - 20, at[1] + by[1] - 20)
      const t = Date.now(); await until(() => !deckWindow.state().sizing); const wait = Date.now() - t
      await sleep(500)
      return {during, wait, b: w.getBounds(), grid: deck.data.grid}
    }
    const start = w.getBounds()
    // Linux: the grab border is just outside the window. Windows: outside or just inside, whichever answers.
    let edge = 3
    if (WIN) { const {b} = await pull('right', [110, 0]); if (b.width === start.width) edge = -3; else { await deck.edit({op: 'grid', cols: 5, rows: 3}); await sleep(400) } note('edge border', edge) }
    let r = await pull('right', [170, 0])
    ok('right edge +170 px: two more columns, whole squares', r.grid.cols === 7 && r.grid.rows === 3 && r.b.width === 744 && r.b.x === start.x && r.during.sizing && r.during.k === 96, r)
    r = await pull('left', [60, 0])
    ok('left edge -60 px: one column less, right edge stays', r.grid.cols === 6 && r.b.width === 640 && Math.abs(r.b.x + r.b.width - start.x - 744) <= 1, r)
    r = await pull('corner', [30, 130])
    ok('corner: one row more, the column comes back', r.grid.cols === 6 && r.grid.rows === 4 && r.b.width === 640 && r.b.height === 464, r)
    r = await pull('corner', [-900, -900])
    ok('never smaller than 3 x 2', r.grid.cols === 3 && r.grid.rows === 2 && r.b.width === 328 && r.b.height === 256, r)
    // An edge taken right after the deck changed its own size.
    await deck.edit({op: 'grid', cols: 4, rows: 2}); await sleep(230)
    const b4 = w.getBounds(); w.setBounds({...b4, width: b4.width + 70}); await sleep(1500)
    ok('a resize right after our own still settles on whole squares', w.getBounds().width === 536 && deck.data.grid.cols === 5, {b: w.getBounds(), grid: deck.data.grid})
    await deck.edit({op: 'grid', cols: 3, rows: 2}); await sleep(600)
    deck.fail = true; r = await pull('right', [110, 0]); deck.fail = false
    ok('not saved: back to the saved size', r.grid.cols === 3 && r.b.width === 328, r)
    await deck.edit({op: 'grid', cols: 5, rows: 3}); await sleep(400)
    // The bar moves the window; it opens there again, also after a restart.
    const b = w.getBounds()
    await io.move(b.x + 200, b.y + 20); await sleep(80); await io.button('down'); await sleep(80)
    for (let i = 1; i <= 8; i++) { await io.move(b.x + 200 - i * 20, b.y + 20 - i * 15); await sleep(25) }
    await io.button('up'); await sleep(60); await io.move(b.x + 100, b.y + 60); await sleep(1300)
    const moved = w.getBounds()
    ok('the bar moves it', Math.abs(moved.x - b.x + 160) <= 25 && Math.abs(moved.y - b.y + 120) <= 25 && moved.width === 536, {b, moved})
    await page('port.window("pin")'); await deckWindow.to('closed'); await calm()
    deckWindow.close(); await sleep(200); await install(); deckWindow.sync(); await sleep(500)
    await openByKey(); const again = deckBW().getBounds()
    ok('and it opens there after a restart', Math.abs(again.x - moved.x) <= 1 && Math.abs(again.y - moved.y) <= 1, {again, moved})
    if (!WIN) ok('places file is private and holds places only', (fs.statSync(path.join(DATA, 'deck-popup.json')).mode & 0o777) === 0o600, fs.readFileSync(path.join(DATA, 'deck-popup.json'), 'utf8').trim())
    await deckWindow.to('closed'); await calm()
  },
  async popout() {
    await openByKey(); await deckWindow.to('popout'); await until(() => deckWindow.state().mode === 'popout' && deckBW()?.isVisible()); await sleep(400)
    const w = deckBW(), n = played.length
    ok('one window: the pop-up became the pop-out', BrowserWindow.getAllWindows().filter(x => x.getTitle() === 'Sound Deck').length === 1 && !w.isAlwaysOnTop())
    if (!WIN) { const id = w.getNativeWindowHandle().readUInt32LE(0), p = await new Promise(r => execFile('xprop', ['-id', id, '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE'], (_e, so) => r(so))); ok('it has a taskbar entry', p && !/SKIP_TASKBAR/.test(p), p) }
    await over(1); await io.click(); await sleep(200); await io.click(); await sleep(500)
    ok('every press plays and it stays', w.isVisible() && played.length - n === 2)
    await tapKey('Escape')
    await io.move(40, 700); await io.click(); await until(inGame); await tap()
    ok('the key brings the mouse to the pop-out', await focused())
    const t = Date.now(); await tap()
    ok('and the next tap hands it back to the game', await until(inGame, 1500) && w.isVisible(), {active: await io.active(), leaked: leaks(t)})
    w.webContents.forcefullyCrashRenderer(); await sleep(1500)
    const m = played.length; await io.move(100, 100); deckBW()?.focus(); await over(2); await io.click(); await sleep(300)
    ok('page crash: the pop-out loads again', deckBW() === w && played.length - m === 1 && deckWindow.state().mode === 'popout')
    w.webContents.forcefullyCrashRenderer(); await sleep(1000)
    ok('a second crash closes it', deckWindow.state().mode === 'closed' && w.isDestroyed())
  },
  async safe() {
    await openByKey()
    const r = await page(`(async()=>{
      const out={api:Object.keys(window.stage).sort(),node:typeof require+typeof process}
      const tryAll=async(ops,arg)=>Object.fromEntries(await Promise.all(ops.map(async op=>[op,(await stage.deck(op,arg))?.error ?? 'allowed'])))
      out.app=await tryAll(['delete','answer','live','migrate','nonsense'],{})
      out.cold=await tryAll(['do','preview','open','import','art','drop','locate'],{op:'grid',cols:4,rows:4})
      out.coldStrip=(await stage.deck('press',{action:'stopAll'})).error
      out.free=(await stage.deck('state')).value?.window.mode
      out.opened=window.open('https://example.com')===null
      try{ location.href='https://example.com/' }catch{}
      await new Promise(r=>setTimeout(r,300)); out.at=location.protocol
      return out})()`)
    ok('the page gets the deck calls only', r.api.join() === 'deck,deckEvents' && r.node === 'undefinedundefined' && Object.values(r.app).every(v => v === 'Unavailable') && r.free === 'popup', r)
    ok('no edit without a click', Object.values(r.cold).concat(r.coldStrip).every(v => /Select the button again/.test(v)) && deck.data.grid.cols === 5, r.cold)
    ok('it can neither navigate nor open windows', r.opened && r.at === 'file:' && BrowserWindow.getAllWindows().length <= 3)
    await page(`window.done=[];document.getElementById('b14').addEventListener('pointerup',async()=>{ for(let i=0;i<1;i++) done.push(await stage.deck('do',{op:'grid',cols:5,rows:3})) });0`)
    await over(14); await io.button('down'); await sleep(6500); await io.button('up'); await sleep(200)
    ok('an edit at the end of a 6.5 s drag lands', (await page('window.done'))[0]?.value, await page('window.done'))
    await deckWindow.to('closed'); await calm()
  },
  async unplug() {
    // Two displays side by side on one X screen; the driver takes one away.
    const real = screen.getAllDisplays(), [{bounds: B}] = real, getAll = screen.getAllDisplays, nearest = screen.getDisplayNearestPoint
    const D = (id, x, width) => ({id, scaleFactor: 1, bounds: {x, y: 0, width, height: B.height}, workArea: {x, y: 0, width, height: B.height - 40}})
    const L = D(11, 0, B.width / 2), R = D(12, B.width / 2, B.width / 2)
    let list = [L, R]
    screen.getAllDisplays = () => list
    screen.getDisplayNearestPoint = p => list.find(d => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width) ?? list[0]
    const change = async next => { list = next; screen.emit(next.length > 1 ? 'display-added' : 'display-removed', {}, R); await sleep(2200) }
    const on = (d, b) => b.x >= d.workArea.x && b.x + b.width <= d.workArea.x + d.workArea.width && b.y >= 0 && b.y + b.height <= d.workArea.height
    try {
      await io.move(R.bounds.x + 300, 500); await sleep(100); await openByKey()
      const at = deckBW().getBounds()
      ok('the pop-up opens on the display with the pointer', on(R, at), at)
      await change([L])
      ok('its monitor unplugged: the pop-up is on the other one', deckBW().isVisible() && on(L, deckBW().getBounds()), deckBW().getBounds())
      list = [L, R]; await deckWindow.to('closed'); await calm()
      await deck.edit({op: 'grid', cols: 3, rows: 3}) // fits half of a small CI screen
      await deckWindow.to('popout'); await until(() => deckBW()?.isVisible()); await sleep(900)
      const w = deckBW(), b = w.getBounds()
      await io.move(b.x + 200, b.y + 20); await sleep(80); await io.button('down'); await sleep(80)
      for (let i = 1; i <= 10; i++) { await io.move(b.x + 200 + (R.bounds.x + 120 - b.x) * i / 10, b.y + 20 + 6 * i); await sleep(25) }
      await io.button('up'); await sleep(60); await io.move(R.bounds.x + 300, 600); await sleep(1800)
      const home = w.getBounds()
      ok('the pop-out was dragged to the second screen', on(R, home), home)
      await change([L])
      ok('unplugged: the pop-out moved to the display that is left, same size', w.isVisible() && on(L, w.getBounds()) && w.getBounds().width === home.width, w.getBounds())
      await change([L, R])
      ok('plugged in again: it returns to its place', Math.abs(w.getBounds().x - home.x) <= 2 && Math.abs(w.getBounds().y - home.y) <= 2, {now: w.getBounds(), home})
      await deckWindow.to('closed'); await sleep(400)
      await deckWindow.to('popout'); await until(() => deckBW()?.isVisible()); await sleep(900)
      ok('opened again: the same place', Math.abs(deckBW().getBounds().x - home.x) <= 2, deckBW().getBounds())
      await deckWindow.to('closed'); await sleep(300)
    } finally { await deck.edit({op: 'grid', cols: 5, rows: 3}); screen.getAllDisplays = getAll; screen.getDisplayNearestPoint = nearest }
  },
  // Only with FAKE_WAYLAND=1: the code path where the desktop places and stacks windows.
  async wayland() {
    if (!wayland) return
    await openByKey(); const w = deckBW(), n = played.length
    ok('Wayland path: opens at its size, not always on top', !w.isAlwaysOnTop() && w.getBounds().width === 536 && w.getBounds().height === 360, w.getBounds())
    await over(1); await io.click(); await calm()
    ok('Wayland path: plays and closes', played.length - n === 1 && !deckBW().isVisible())
    await openByKey(); await deck.edit({op: 'grid', cols: 7, rows: 4}); await sleep(500)
    ok('Wayland path: follows the grid', deckBW().getBounds().width === 744 && deckBW().getBounds().height === 464, deckBW().getBounds())
    await deckWindow.to('popout'); await until(() => deckBW()?.isVisible() && deckWindow.state().mode === 'popout'); await sleep(900)
    ok('Wayland path: pop-out', deckBW().getBounds().width === 744 && !deckBW().isAlwaysOnTop())
    await deckWindow.to('closed'); ok('Wayland path: no pop-up places kept', !fs.existsSync(path.join(DATA, 'deck-popup.json')))
  },
  async end() {
    await openByKey(); deckWindow.close(); await sleep(300)
    ok('closing the app closes the deck, and nothing makes it again', !deckBW() && (deckWindow.sync(), deckWindow.key(true), await sleep(300), !deckBW()))
  },
}

if (process.env.OUT) for (const f of [process.env.OUT, process.env.OUT.replace(/json$/, 'txt')]) fs.rmSync(f, {force: true})
process.on('uncaughtException', e => say('uncaught', String(e?.stack ?? e)))
app.on('child-process-gone', (_e, d) => say('child gone', JSON.stringify(d)))
app.whenReady().then(async () => {
  if (wayland) app.commandLine.appendSwitch('ozone-platform', 'wayland')
  say('start')
  const guard = setTimeout(() => { say('TIMEOUT'); game?.kill(); app.exit(3) }, 400000)
  try {
    await install()
    if (only.length && !only.includes('fresh')) { await deck.edit({op: 'popup', key: KEY}); await sleep(600) }
    await startGame()
    // Like the app's own overlay: always on top, never takes focus. It must not get the focus back.
    const overlay = new BrowserWindow({x: 10, y: 10, width: 200, height: 60, show: false, frame: false, focusable: false, alwaysOnTop: true, skipTaskbar: true, title: 'OVL'})
    overlay.setIgnoreMouseEvents(true); overlay.showInactive(); overlay.setAlwaysOnTop(true, 'screen-saver'); await sleep(200)
    for (const [name, run] of Object.entries(cases)) {
      if (only.length && !only.includes(name)) continue
      say('--', name)
      try { await run() } catch (e) { ok(`${name} ran to the end`, false, String(e?.stack ?? e)) }
      if (!await inGame()) { await io.move(40, 700); await io.click(); await sleep(300) }
    }
    note('system', {platform: process.platform, release: os.release(), electron: process.versions.electron, scale: screen.getPrimaryDisplay().scaleFactor, size: screen.getPrimaryDisplay().size})
  } catch (e) { ok('driver', false, String(e?.stack ?? e)) } finally {
    clearTimeout(guard)
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 1))
    say(bad ? `${bad} FAILED` : `all ${rows.filter(r => 'pass' in r).length} passed`)
    input?.kill(); game?.kill(); app.exit(bad ? 1 : 0)
  }
})
