// Deck window check: the real deck-window.mjs, deck-hub.mjs, preload and placement over a
// stand-in game in its own process, driven with real OS input. Linux (X11) and Windows. The
// opening key is pressed for real and reaches the deck through hotkeys.mjs and its worker.
// "In front" is always what the system says, never isFocused(): on Windows that is also true
// for a window that was refused. Every FAIL is followed by a line saying who was in front, where
// the pointer was and what the deck and the key engine thought.
//   electron deck-focus.cjs [case ...]
// env: TREE (the app's folder), GAME (Linux: game.cjs; Windows: deck-game.exe), OUT (json; the
// same lines as text go beside it, because a Windows GUI program has no console). Exit 1 on a FAIL.
const {app, BrowserWindow, globalShortcut, screen} = require('electron')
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
// Wine only (evidence/checks/wine.sh): input made on the X server behind it. What SendInput
// makes there is unknown to X, so Wine lets go of a held key whenever the active window changes.
const RELAY = process.env.INPUT_RELAY
async function relay(...a) {
  fs.writeFileSync(path.join(RELAY, 'next'), a.join(' ')); fs.renameSync(path.join(RELAY, 'next'), path.join(RELAY, 'do'))
  while (fs.existsSync(path.join(RELAY, 'do'))) await sleep(3)
  await sleep(15)
}
const xdo = (...a) => RELAY ? relay(...a) : new Promise(resolve => execFile('xdotool', a.map(String), {timeout: 8000}, (e, so) => resolve(e ? '' : so.trim())))
const KEYS = {w: [0x57, 'w'], Escape: [0x1b, 'Escape'], F8: [0x77, '74'], Control: [0x11, 'Control_L'], Shift: [0x10, 'Shift_L']} // Linux: the key code, because xdotool adds Alt to F8
const io = WIN && !RELAY ? {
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
  active: () => WIN ? windowsInput('active') : xdo('getactivewindow', 'getwindowname'),
}
const tapKey = async key => { await io.key('down', key); await sleep(40); await io.key('up', key) }

// ---------- the game ----------
const log = () => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const since = (t, ...kinds) => log().filter(x => x.t >= t && kinds.includes(x.k))
const opening = x => x.t <= openedAt && /key/.test(x.k) && ['F8', 0x77, 0x10, 0x11, 'ControlLeft', 'ShiftLeft'].includes(x.v)
// The key hotkeys.mjs borrows on Windows (F13 to F24): reported on its own.
const spare = x => /key/.test(x.k) && x.v >= 0x7c && x.v <= 0x87 && !deafAt(x.t)
const deafAt = t => log().filter(x => x.t <= t && /^(deaf|hears)$/.test(x.k)).at(-1)?.k === 'deaf'
const leaks = t => since(t, 'mousedown', 'keydown', 'rawclick', 'rawkey').filter(x => !opening(x) && !(/key/.test(x.k) && x.v >= 0x75 && x.v <= 0x87 && x.v !== 0x77)).map(x => `${x.k}:${x.v}${x.at ? ` at ${x.at} over ${x.under}` : ''}`)
let front = ''
const inGame = async () => (front = await io.active()) === 'FAKEGAME'
let game
async function startGame(top = false) {
  const t = Date.now()
  game = WIN ? spawn(GAME, ['game', LOG, ...(top ? ['top'] : [])], {stdio: 'ignore'})
    : spawn(process.execPath, [GAME, '--ozone-platform=x11'], {env: {...process.env, GAME_LOG: LOG}, stdio: 'ignore'})
  if (!await until(() => since(t, 'ready').length, 20000)) throw Error('the game did not start')
  await sleep(500)
  await io.move(40, 700); await io.click(); await sleep(300)
  if (!await until(inGame)) throw Error('the game is not in front: ' + (WIN ? await windowsInput('active 1') : await io.active()))
}

async function backToGame() { await io.move(40, 700); await io.click(); await until(inGame); await sleep(100) }
// Mouse-look stays on in the Windows game until it is turned off; a browser page ends it itself.
async function look(on) {
  const t = Date.now()
  await io.move(100, 100); await io.click(1, 0, on ? 3 : 2)
  if (on) await until(() => since(t, 'look').some(x => x.v === true), 1500)
  await sleep(60)
}

// ---------- the app around the deck window ----------
const pad = n => 'p' + String(n).padStart(12, '0'), snd = n => String(n).padStart(16, '0')
let deckWindow, hub, win, deck, engine, played = [], refuse = null, delay = 8, live = true, opened = [], hotkeyEvents = [], openKey = []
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
    for (const f of ['deck-window.mjs', 'deck-hub.mjs', 'deck-preload.cjs', 'popout-placement.mjs', 'hotkeys.mjs', 'input-hook-worker.mjs', 'native.mjs', 'portal-shortcuts.mjs', 'dbus-lite.mjs']) fs.copyFileSync(path.join(TREE, f), path.join(temp, f))
    fs.mkdirSync(path.join(temp, 'ui'), {recursive: true})
    fs.cpSync(path.join(TREE, 'ui/deck'), path.join(temp, 'ui/deck'), {recursive: true})
    fs.cpSync(path.join(TREE, 'ui/fonts'), path.join(temp, 'ui/fonts'), {recursive: true})
    fs.copyFileSync(path.join(TREE, 'ui/onair-tokens.css'), path.join(temp, 'ui/onair-tokens.css'))
    fs.copyFileSync(path.join(__dirname, 'page.js'), path.join(temp, 'ui/deck/window.js'))
    // The hook's native file, where a source run looks for it.
    const hook = `node_modules/uiohook-napi/prebuilds/${process.platform}-x64/uiohook-napi.node`
    fs.mkdirSync(path.dirname(path.join(temp, hook)), {recursive: true}); fs.copyFileSync(path.join(TREE, hook), path.join(temp, hook))
    modules = await Promise.all(['deck-window.mjs', 'deck-hub.mjs', 'hotkeys.mjs'].map(f => import(pathToFileURL(path.join(temp, f)))))
  }
  deck ??= makeDeck()
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({x: 60, y: 60, width: 840, height: 570, title: 'APP', show: false})
    await win.loadURL('data:text/html,<title>APP</title>app')
    win.webContents.send = (channel, value) => {
      if (channel === 'hotkey' && value?.action) hotkeyEvents.push(value)
      if (!value?.ask) return
      const {req, kind, arg} = value.ask
      let reply = {value: true}
      if (kind === 'press' && arg.down && arg.sound) { if (refuse) reply = {refused: refuse}; else played.push(arg.pad) }
      if (kind === 'open') opened.push(arg)
      setTimeout(() => hub.handle(null, 'answer', {req, value: reply}), delay)
    }
  }
  const first = !hub
  // Push to talk sits on the first key the engine would borrow (F22): it must take another one.
  if (first) {
    engine = modules[2].installHotkeys({win, isLive: () => live, deck: {keys: () => deck.keys(), find: id => deck.find(id), press: (id, down, forced) => { if (id === 'open') openKey.push([down ? 'down' : forced ? 'up (forced)' : 'up', Date.now()]); return hub.key(id, down, forced) }}})
    await engine.handle(null, 'config', {global: true, binds: {ptt: {type: 'key', code: 'F22', mods: []}}})
  }
  deckWindow = modules[0].installDeckWindow({win, userData: DATA, deck, isLive: () => live, onChange: () => hub?.windowChanged()})
  if (first) hub = modules[1].installDeckHub({win, store: deck, soundboard: {onchange() {}, lib: async () => ({})}, art: {sweep() {}},
    deckWindow: new Proxy({}, {get: (_, k) => deckWindow[k]}), hotkeys: () => engine})
}
const deckBW = () => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Sound Deck')
const page = code => deckBW().webContents.executeJavaScript(code)
const inDeck = async () => !!deckBW()?.isVisible() && await io.active() === 'Sound Deck'
const focused = () => until(inDeck)
let openedAt = 0, crashedAt = 0
const wayland = process.env.FAKE_WAYLAND === '1'
if (wayland) process.env.XDG_SESSION_TYPE = 'wayland'
// The hook only listens, so the game sees the press that opens the deck.
async function press(down) {
  await io.key(down ? 'down' : 'up', 'F8'); if (wayland) deckWindow.key(down)
  if (down) { await focused(); openedAt = Date.now() }
}
const tap = async () => { await io.key('down', 'F8'); if (wayland) deckWindow.key(true); await sleep(60); await io.key('up', 'F8'); if (wayland) deckWindow.key(false) }
const gone = () => until(() => !deckBW()?.isVisible())
async function centre(i) {
  const b = deckBW().getBounds(), r = await page(`(()=>{const r=document.getElementById('b${i}').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
  return [b.x + r[0], b.y + r[1]]
}
const over = async i => io.move(...await centre(i))
async function openByKey() { await tap(); if (!await focused()) throw Error('the pop-up is not in front: ' + await io.active()); openedAt = Date.now(); await sleep(120) }
const calm = async () => { await gone(); await sleep(350) }

// ---------- checks ----------
const rows = []
let bad = 0
// Also to a file as it goes: a Windows GUI program has no console, and a crash leaves the trail.
const say = (...a) => { const line = a.filter(x => x !== '').join(' '); console.log(line); if (process.env.OUT) fs.appendFileSync(process.env.OUT.replace(/json$/, 'txt'), line + '\n') }
const whys = []
async function why(name) {
  const w = deckBW(), t0 = Date.now()
  const state = {deck: {...deckWindow?.state(), visible: w?.isVisible(), isFocused: w?.isFocused(), bounds: w?.getBounds()}, keys: engine?.keyStates()?.ready}
  say('  why', name.slice(0, 60), '|', WIN ? await windowsInput('where') : `front=${await io.active()} pointer=${await xdo('getmouselocation')}`, '|', JSON.stringify(state),
    '| opening key:', openKey.slice(-4).map(([k, t]) => `${k}@${t - t0}`).join(' '), '| game:', log().slice(-6).map(x => `${x.k}:${x.v}@${x.t - t0}`).join(' '))
}
const ok = (...a) => check(...a)
function check(name, pass, detail) { rows.push({name, pass: !!pass, ...(detail === undefined ? {} : {detail})}); if (!pass) bad++; say(pass ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); if (!pass) whys.push(why(name).catch(e => say('  why', String(e)))) }
const note = (name, detail) => { rows.push({name, detail}); say('note', name, JSON.stringify(detail)) }
const cases = {
  async fresh() {
    deckWindow.sync()
    await deckWindow.to('closed'); await deckWindow.to('busy', {on: true}); await deckWindow.to('strip', {on: true, height: 40}); await deckWindow.to('strip', {on: false}); await deckWindow.to('busy', {on: false})
    live = false; deckWindow.sync(); live = true; deckWindow.sync(); await sleep(300)
    ok('fresh profile, connected, no opening key: no deck window, no files', !deckBW() && !fs.readdirSync(DATA).some(f => /deck/.test(f)), {windows: BrowserWindow.getAllWindows().map(w => w.getTitle())})
    await deck.edit({op: 'popup', key: KEY})
    ok('opening key set while connected: kept ready, hidden', await until(() => deckBW() && !deckBW().isVisible()) && deckWindow.state().mode === 'closed')
    live = false; engine.sync(); deckWindow.sync(); await sleep(100)
    ok('disconnected: gone again', !deckBW())
    live = true; deckWindow.sync(); engine.sync()
    if (!wayland) ok('the key engine is listening', await until(() => engine.keyStates().ready === 'active', 8000), engine.keyStates())
    await sleep(500)
  },
  // Windows: which ways of coming to the front work here? Only our own way is a check.
  async front() {
    if (WIN) await require('./front-probe.cjs')({GAME, TREE, BrowserWindow, globalShortcut, comeForward: modules[2].comeForward, send: windowsInput, sleep, until, ok, note, look, backToGame, inGame})
  },
  async rounds() {
    for (const looking of [false, true]) {
      let one = 0, back = 0, leaked = [], took = [], returned = [], instead = new Set()
      for (let i = 0; i < 20; i++) {
        await io.move(100, 100)
        if (looking) await look(true)
        const n = played.length, t = Date.now()
        await tap()
        if (!await focused()) { leaked.push(`round ${i + 1} not in front`); instead.add(await io.active()); await deckWindow.to('closed'); await backToGame(); continue }
        took.push(Date.now() - t); openedAt = Date.now()
        await sleep(100); await over(i % 10); await sleep(40); await io.click()
        await gone(); const hidden = Date.now()
        if (await until(inGame, 1000)) { back++; returned.push(Date.now() - hidden) } else instead.add(WIN ? await windowsInput('active 1') : front)
        await sleep(300)
        one += played.length - n === 1 ? 1 : 0
        leaked.push(...leaks(t).map(x => `round ${i + 1} ${x}`))
      }
      took.sort((a, b) => a - b); returned.sort((a, b) => a - b)
      ok(`20 rounds, ${looking ? 'mouse-look' : 'visible cursor'}: one sound, game active again, nothing in the game`, one === 20 && back === 20 && !leaked.length,
        {oneSound: one, gameActive: back, ...(instead.size ? {activeInstead: [...instead]} : {}), leaked, openMs: {median: took[10], worst: took.at(-1)}, backMs: {median: returned[10], worst: returned.at(-1)}})
    }
    await look(false)
    const t = Date.now(); await tapKey('w'); await sleep(150)
    ok('typing works in the game afterwards', leaks(t).some(x => /keydown/.test(x)), leaks(t))
    ok('the game was never minimised', !since(0, 'minimize').length)
  },
  // Windows: what happens where the borrowed hotkey can't work.
  async odd() {
    if (!WIN) return
    const F = Array.from({length: 12}, (_, i) => 'F' + (i + 13)).filter(k => k !== 'F22')
    for (const k of F) globalShortcut.register(k, () => {})
    const t = Date.now(); await tap(); const shown = await until(() => deckBW()?.isVisible(), 1500), ms = Date.now() - t
    ok('every spare key taken by someone else: the pop-up still opens', shown && ms < 700, {ms, front: await io.active()})
    for (const k of F) globalShortcut.unregister(k)
    await deckWindow.to('closed'); await gone(); await backToGame()
    await openByKey(); await tapKey('Escape'); await gone(); ok('and once they are free it is in front again', await until(inGame))
    await windowsInput('keydown 117'); await windowsInput('keyup 117'); await sleep(100)
    const out = {inFront: 0, sounds: 0, gameActive: 0, leaked: []}
    for (let i = 0; i < 5; i++) {
      await io.move(100, 100); const t = Date.now(), n = played.length
      await tap(); if (await focused()) out.inFront++; else { await deckWindow.to('closed'); await gone(); await backToGame(); continue }
      openedAt = Date.now(); await over(1); await io.click(); await calm()
      out.sounds += played.length - n; if (await until(inGame, 1000)) out.gameActive++; out.leaked.push(...leaks(t))
    }
    note('5 rounds over a game that switches hotkeys off', {...out, asked: since(0, 'deaf').at(-1)?.v === 1})
    if (!await inGame()) await backToGame()
    await windowsInput('keydown 118'); await windowsInput('keyup 118')
  },
  // Some borderless games are always on top themselves.
  async ontop() {
    if (!WIN) return
    // The app is visible below, and its overlay is above the game.
    game.kill(); await sleep(500); win.showInactive(); await startGame(true)
    const overlay = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'OVL'); overlay.moveTop()
    const out = {inFront: 0, above: 0, sounds: 0, gameActive: 0, instead: [], leaked: []}
    for (let i = 0; i < 5; i++) {
      await io.move(100, 100); const t = Date.now(), n = played.length
      await tap(); if (await focused()) out.inFront++
      openedAt = Date.now(); await over(1); if (/over=Sound Deck/.test(await windowsInput('where'))) out.above++
      await io.click(); await calm()
      out.sounds += played.length - n; if (await until(inGame, 1000)) out.gameActive++; else { out.instead.push(front); await backToGame() }
      out.leaked.push(...leaks(t))
    }
    ok('5 rounds over a game that is always on top itself', out.sounds === 5 && out.gameActive === 5 && !out.leaked.length, out)
    game.kill(); await sleep(500); win.hide(); await startGame()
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
  async keys() { await cases.keyboard('visible cursor: ') },
  // The same with the pointer trapped in the game, and holding it there again each time.
  async looking() { await look(true); await cases.keyboard('mouse-look: '); if (!await inGame()) await backToGame(); await look(false) },
  async keyboard(as) {
    const ok = (name, ...rest) => check(as + name, ...rest)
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
    // The opening key has Ctrl and Shift in it, and they are still down while the deck opens.
    await deck.edit({op: 'popup', key: {type: 'key', code: 'F8', mods: ['ctrl', 'shift']}}); await sleep(300)
    await io.key('down', 'Control'); await io.key('down', 'Shift'); await io.key('down', 'F8'); await sleep(50); await io.key('up', 'F8')
    const withMods = await focused(); await io.key('up', 'Shift'); await io.key('up', 'Control')
    ok('Ctrl+Shift+F8 with Ctrl and Shift still down', withMods, await io.active())
    await deck.edit({op: 'popup', key: KEY}); await deckWindow.to('closed'); await gone(); await sleep(300)
    // The app is busy while the pop-up opens: the release arrives late, all at once.
    const show = deckBW().show; deckBW().show = function () { const end = Date.now() + 450; while (Date.now() < end); return show.call(this) }
    await io.key('down', 'F8'); if (wayland) deckWindow.key(true); await io.key('up', 'F8')
    await focused(); if (wayland) deckWindow.key(false); delete deckBW().show; await sleep(500)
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
    await openByKey(); crashedAt = Date.now()
    deckBW().webContents.forcefullyCrashRenderer(); await until(() => deckWindow.state().mode === 'closed')
    ok('page crash: pop-up gone, game active', await until(inGame) && await gone())
    await sleep(600); const n = played.length
    await openByKey(); await over(4); await io.click(); await calm()
    ok('and it opens and plays again', played.length - n === 1)
  },
  async size() {
    await openByKey()
    // At 125 or 150 % Windows can't give every size exactly.
    const scale = screen.getPrimaryDisplay().scaleFactor, off = scale % 1 ? 2 : 0, is = (a, b) => Math.abs(a - b) <= off
    const w = deckBW(), inner = () => page('[innerWidth,innerHeight]'), base = w.getBounds(), [iw, ih] = await inner()
    ok('5 x 3 at 96 px is 536 x 360, as in the contract', is(iw, 536) && is(ih, 360) && is(base.width, 536) && is(base.height, 360), {inner: [iw, ih], base})
    await deckWindow.to('strip', {on: true, height: 40}); await sleep(250)
    const grown = w.getBounds()
    ok('the strip grows the window down by 52', is(grown.height, 412) && is(grown.y, base.y) && is(grown.x, base.x), grown)
    for (const height of [63, 40, 63, 40]) await deckWindow.to('strip', {on: true, height})
    await deckWindow.to('strip', {on: true, height: 63}); await sleep(250)
    ok('three lines: 75, from the same base however often it is sent', is(w.getBounds().height, 435) && is(w.getBounds().y, base.y), w.getBounds())
    ok('a nonsense height is refused', (await deckWindow.to('strip', {on: true, height: 4000})).error && (await deckWindow.to('strip', {on: true, height: '9'})).error && (await deckWindow.to('strip', {on: true})).error && is(w.getBounds().height, 435))
    await deckWindow.to('strip', {on: false}); await sleep(250)
    const same = b => ['x', 'y', 'width', 'height'].every(n => is(b[n], base[n]))
    ok('and back', same(w.getBounds()), w.getBounds())
    for (let i = 0; i < 20; i++) { await deckWindow.to('strip', {on: i % 2 === 0, height: 40}); await sleep(i % 4 ? 30 : 450) }
    await sleep(500); ok('ten more messages: still the same size and place', same(w.getBounds()), w.getBounds())
    const area = screen.getPrimaryDisplay().workArea
    w.setBounds({x: base.x, y: area.y + area.height - 380, width: 536, height: 360}); await sleep(1500)
    const low = w.getBounds(); await deckWindow.to('strip', {on: true, height: 40}); await sleep(250)
    ok('no room below: same size, the squares scroll', is(w.getBounds().height, 360) && is(w.getBounds().y, low.y), w.getBounds())
    await deckWindow.to('strip', {on: false})
    for (const [grid, name] of [[{cols: 10, rows: 10}, '10 x 10'], [{cols: 20, rows: 30}, '20 x 30'], [{cols: 5, rows: 3}, '5 x 3']]) {
      await deck.edit({op: 'grid', ...grid}); await sleep(600)
      const b = w.getBounds(), {k} = deckWindow.state()
      ok(`${name} fits the screen`, b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width + off && b.y + b.height <= area.y + area.height + off && k >= 56 && k <= 96, {k, b})
    }
    w.setBounds({x: base.x, y: base.y, width: 536, height: 360}); await sleep(1200) // the next case opens here
    await deckWindow.to('closed'); await calm()
    // Windows can report a move as the window appears, before the deck has set its size.
    const {show} = BrowserWindow.prototype
    BrowserWindow.prototype.show = function () { show.call(this); if (this === deckBW()) this.emit('move') }
    try {
      const opening = deckWindow.to('popout'); await sleep(30); await deckWindow.to('strip', {on: true, height: 40}); await opening; await sleep(700)
      const p = deckBW(), tall = p.getBounds()
      await deckWindow.to('strip', {on: false}); await sleep(700)
      const low = p.getBounds()
      await deck.edit({op: 'grid', cols: 4, rows: 3}); await sleep(700)
      ok('a move reported while it opens: still follows the message and the grid', is(tall.height, 412) && is(low.height, 360) && is(p.getBounds().width, 432), {tall, low, now: p.getBounds()})
    } finally { BrowserWindow.prototype.show = show }
    await deck.edit({op: 'grid', cols: 5, rows: 3}); await deckWindow.to('closed'); await calm()
  },
  async drag() {
    // Off, Windows draws only an outline until the edge is let go: no change to see on the way.
    const was = WIN ? await windowsInput('content 1') : ''
    if (WIN) note('show window contents while dragging: before, for this check', was)
    try { await cases.edges() } finally { if (was[0] === '0') await windowsInput('content 0') }
  },
  async edges() {
    await openByKey(); await page('port.window("pin")')
    const w = deckBW(), pull = async (from, by) => {
      if (!await inDeck()) { await tap(); await focused() } // one drag that misses must not spoil the next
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
    if (WIN) {
      const at = {}, y = Math.round(start.y + start.height / 2)
      for (const o of [-8, -5, -3, -1, 0, 1, 2, 3, 5, 8]) at[o] = await windowsInput(`hit ${start.x + start.width + o} ${y}`)
      note('what Windows says at the right edge (11 = right border, 1 = page)', at)
      edge = [2, 1, 3, 0, 5, -1, -3, -5, -8, 8].find(o => at[o] === 'Sound Deck:11') ?? 3
      note('edge border', edge)
    }
    let r = await pull('right', [170, 0])
    ok('right edge +170 px: two more columns, whole squares', r.grid.cols === 7 && r.grid.rows === 3 && r.b.width === 744 && r.b.x === start.x && r.during.sizing && r.during.w > start.width && r.during.k === 96, r)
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
    if (!await inDeck()) { await tap(); await focused() }
    await io.move(b.x + 200, b.y + 20); await sleep(80); await io.button('down'); await sleep(80)
    for (let i = 1; i <= 8; i++) { await io.move(b.x + 200 - i * 20, b.y + 20 - i * 15); await sleep(25) }
    await io.button('up'); await sleep(60); await io.move(b.x + 100, b.y + 60); await sleep(1300)
    const moved = w.getBounds()
    ok('the bar moves it', Math.abs(moved.x - b.x + 160) <= 25 && Math.abs(moved.y - b.y + 120) <= 25 && moved.width === 536, {b, moved})
    // A message that goes while the window is being moved takes its room with it.
    await deckWindow.to('strip', {on: true, height: 40}); await sleep(600)
    const s = w.getBounds()
    if (!await inDeck()) { await tap(); await focused() }
    await io.move(s.x + 200, s.y + 20); await sleep(80); await io.button('down'); await sleep(80)
    for (let i = 1; i <= 8; i++) { await io.move(s.x + 200 + i * 5, s.y + 20 + i * 5); if (i === 5) await deckWindow.to('strip', {on: false}); await sleep(25) }
    await io.button('up'); await sleep(60); await io.move(s.x + 140, s.y + 100); await sleep(1300)
    const e = w.getBounds()
    ok('a message that ends during a move leaves no gap', s.height === 412 && e.height === 360 && e.x - s.x > 15, {s, e})
    await io.move(e.x + 200, e.y + 20); await sleep(80); await io.button('down'); await sleep(80)
    for (let i = 1; i <= 8; i++) { await io.move(e.x + 200 - i * 5, e.y + 20 - i * 5); await sleep(25) }
    await io.button('up'); await sleep(60); await io.move(e.x + 100, e.y + 60); await sleep(1300)
    Object.assign(moved, w.getBounds())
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
    // Two within a minute would close it: the pop-up's crash above doesn't count here.
    await sleep(Math.max(0, crashedAt + 61000 - Date.now()))
    w.webContents.forcefullyCrashRenderer(); await sleep(1500)
    const m = played.length; if (!await inDeck()) await tap(); await focused(); await over(2); await io.click(); await sleep(300)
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
    // F21: F22 is push to talk here. The others in the log are the probe's own.
    const keysSeen = [...new Set(log().filter(x => spare(x) && x.v === 0x84).map(x => `${x.k}:${x.v}`))]
    note('the borrowed key as the game saw it', keysSeen)
    ok('the borrowed key never reached the game as a press, and never set off a key of ours', !keysSeen.some(x => /^keydown/.test(x)) && !hotkeyEvents.length, {keysSeen, hotkeyEvents})
    ok('closing the app closes the deck, and nothing makes it again', !deckBW() && (deckWindow.sync(), deckWindow.key(true), await sleep(300), !deckBW()))
  },
}

if (process.env.OUT) for (const f of [process.env.OUT, process.env.OUT.replace(/json$/, 'txt')]) fs.rmSync(f, {force: true})
process.on('uncaughtException', e => say('uncaught', String(e?.stack ?? e)))
app.on('child-process-gone', (_e, d) => say('child gone', JSON.stringify(d)))
app.whenReady().then(async () => {
  if (wayland) app.commandLine.appendSwitch('ozone-platform', 'wayland')
  say('start')
  const guard = setTimeout(() => { say('TIMEOUT'); game?.kill(); app.exit(3) }, 520000)
  try {
    await install()
    if (only.length && !only.includes('fresh')) { await deck.edit({op: 'popup', key: KEY}); await until(() => wayland || engine.keyStates().ready === 'active', 8000); await sleep(600) }
    await startGame()
    // Like the app's own overlay: always on top, never takes focus. It must not get the focus back.
    const overlay = new BrowserWindow({x: 10, y: 10, width: 200, height: 60, show: false, frame: false, focusable: false, alwaysOnTop: true, skipTaskbar: true, title: 'OVL'})
    overlay.setIgnoreMouseEvents(true); overlay.showInactive(); overlay.setAlwaysOnTop(true, 'screen-saver'); await sleep(200)
    for (const [name, run] of Object.entries(cases)) {
      if (only.length ? !only.includes(name) : /^(keyboard|edges)$/.test(name)) continue
      say('--', name)
      try { await run() } catch (e) { ok(`${name} ran to the end`, false, String(e?.stack ?? e)) }
      await Promise.all(whys.splice(0))
      if (deckWindow.state().mode !== 'closed') { await deckWindow.to('closed'); await gone() }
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
