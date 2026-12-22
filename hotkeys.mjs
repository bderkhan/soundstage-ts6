import {globalShortcut, powerMonitor, utilityProcess} from 'electron'
import {join} from 'node:path'
import {loadNative} from './native.mjs'
import {createPortalShortcuts, portalTrigger} from './portal-shortcuts.mjs'

// Global keys: push to talk / whisper while another app has focus, keyboard
// keys and Mouse 3/4/5, press actions such as Clip That (and
// Mute/Deafen/Away on Wayland, for tray-hotkeys.mjs), and the Sound Deck's
// keys: one per sound, one per square that has its own, and the one that
// opens the deck.
//
//   Windows, Linux X11: input-hook-worker.mjs in a utility process
//     ("Soundstage Input", uiohook). It runs only while connected, with at
//     least one key in use, no shortcut recorder open and the screen
//     unlocked; it is killed as soon as any of that ends.
//   Linux Wayland: the GlobalShortcuts portal (portal-shortcuts.mjs). The
//     compositor confirms triggers in its own dialog and sends press and
//     release. Keyboard only; mouse buttons need the optional XWayland hook
//     (X11/Proton games in focus only).
//
// Two switches: "Global keys" (the page's config) for the actions here, and
// "Sound keys" (deck.keys().on) for sounds and squares. Neither wakes the
// other's keys, except Stop all sounds, which works with either: whoever can
// start a sound with a key can stop it with one. The opening key works
// whenever it is set.
//
// The page gets {action, down} for bound actions only (plus forced:true on
// a release the engine made itself: worker gone, lock, suspend, recorder,
// disconnect), and status views without key codes. Deck keys go to
// deck.press(id, down, forced). Every hold that was delivered down gets its
// release. Nothing runs on a fresh profile.
// ws1..ws8: named whisper sets (ui/whisper-sets.js). The page says which set
// a slot is on this server; the desktop and the hook only know the slot.
export const SETS = Array.from({length: 8}, (_, i) => 'ws' + (i + 1))
export const HOLDS = ['ptt', 'ptw', ...SETS]
export const PRESSES = ['clip', 'clipKeep', 'sbStop', 'mute', 'deafen', 'away', 'aiToggle', 'recToggle', 'recPause']
// Sets last: on a clash the key you set for an action everywhere wins.
export const ACTIONS = ['ptt', 'ptw', ...PRESSES, ...SETS]
const DESKTOP = ['mute', 'deafen', 'away']
// Presses main handles itself (onPress); the page gets no hotkey event for them.
const MAIN = ['aiToggle']
// The page starts the recording, but main hears the press first: it is the
// user's permission to start one without a click (recording.mjs pressed()).
const ALSO_MAIN = ['recToggle']
// A key Test must never start or pause a recording.
const TEST_ONLY = ['recToggle', 'recPause']
const NAMES = {ptt: 'Push to talk', ptw: 'Push to whisper', clip: 'Clip That', clipKeep: 'Keep the last clip off chat', sbStop: 'Stop all sounds', mute: 'Toggle mute', deafen: 'Toggle deafen', away: 'Toggle Away', aiToggle: 'Pause/Play my AI agents', recToggle: 'Start or stop recording', recPause: 'Pause or resume recording'}
const nameOf = action => NAMES[action] ?? 'Whisper set ' + action.slice(2)
// The deck's opening key. Sounds and squares bring their own ids.
const OPEN = 'open', OPEN_NAME = 'Open the deck over games'
const DECK_ID = /^[a-z][a-zA-Z0-9]{0,15}$/
// Actions offered to the desktop's portal together, with or without a key:
// people also set triggers for them in the desktop's own settings.
const PORTAL_IDS = ['ptt', 'ptw', ...PRESSES, ...SETS]
// New Wayland keys wait this long after the last change, so that several
// become one question from the desktop.
const BATCH_MS = 2000, SWAP_MS = 100, QUIET_MS = 5000
// A key just recorded may still be down when the hook starts again: its
// autorepeat is not a press.
const RECORDED_MS = 1000
export const APP_ID = 'io.github.soundstage_ts6.Soundstage'

// DOM KeyboardEvent.code -> libuiohook key code (from uiohook-napi's
// UiohookKey table, MIT, Alexander Drozdov).
const LETTERS = {A: 0x1e, B: 0x30, C: 0x2e, D: 0x20, E: 0x12, F: 0x21, G: 0x22, H: 0x23, I: 0x17, J: 0x24, K: 0x25, L: 0x26, M: 0x32, N: 0x31, O: 0x18, P: 0x19, Q: 0x10, R: 0x13, S: 0x1f, T: 0x14, U: 0x16, V: 0x2f, W: 0x11, X: 0x2d, Y: 0x15, Z: 0x2c}
const FKEYS = [0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x57, 0x58, 0x5b, 0x5c, 0x5d, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b]
export const KEYCODES = Object.freeze({
  ...Object.fromEntries(Object.entries(LETTERS).map(([k, v]) => ['Key' + k, v])),
  Digit0: 0x0b, ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => ['Digit' + d, d + 1])),
  ...Object.fromEntries(FKEYS.map((v, i) => ['F' + (i + 1), v])),
  Numpad0: 0x52, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49,
  NumpadMultiply: 0x37, NumpadAdd: 0x4e, NumpadSubtract: 0x4a, NumpadDecimal: 0x53, NumpadDivide: 0xe35, NumpadEnter: 0xe1c,
  Backspace: 0x0e, Tab: 0x0f, Enter: 0x1c, CapsLock: 0x3a, Escape: 0x01, Space: 0x39,
  PageUp: 0xe49, PageDown: 0xe51, End: 0xe4f, Home: 0xe47, ArrowLeft: 0xe04b, ArrowUp: 0xe048, ArrowRight: 0xe04d, ArrowDown: 0xe050, Insert: 0xe52, Delete: 0xe53,
  Semicolon: 0x27, Equal: 0x0d, Comma: 0x33, Minus: 0x0c, Period: 0x34, Slash: 0x35, Backquote: 0x29, BracketLeft: 0x1a, Backslash: 0x2b, BracketRight: 0x1b, Quote: 0x28,
  ControlLeft: 0x1d, ControlRight: 0xe1d, AltLeft: 0x38, AltRight: 0xe38, ShiftLeft: 0x2a, ShiftRight: 0x36, MetaLeft: 0xe5b, MetaRight: 0xe5c,
  NumLock: 0x45, ScrollLock: 0x46, PrintScreen: 0xe37, Pause: 0xe45,
})
const MODS = ['ctrl', 'alt', 'shift', 'meta']
const FAMILY = {ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt', ShiftLeft: 'shift', ShiftRight: 'shift', MetaLeft: 'meta', MetaRight: 'meta'}
// Keys that type text (or move focus) in every app. The hook only listens, so
// they keep typing; a Wayland desktop takes them away from every app. The
// numpad is a fine choice for a sound either way.
const typing = code => /^(Key[A-Z]|Digit\d)$/.test(code) || ['Space', 'Enter', 'Tab', 'Backspace', 'Semicolon', 'Equal', 'Comma', 'Minus', 'Period', 'Slash', 'Backquote', 'BracketLeft', 'Backslash', 'BracketRight', 'Quote'].includes(code)
// Same reserved system combinations as tray-hotkeys.mjs (as code + mods).
const RESERVED = new Set(['ctrl+KeyA', 'ctrl+KeyC', 'ctrl+KeyV', 'ctrl+KeyX', 'ctrl+KeyY', 'ctrl+KeyZ', 'alt+F4', 'meta+KeyL', 'Escape'])
const plainTyping = bind => bind.type === 'key' && typing(bind.code) && !bind.mods.some(m => m !== 'shift')
// Refused for new keys only: a key that already works keeps working.
const SYSTEM = new Set([...RESERVED, 'alt+Tab', 'ctrl+alt+Delete', 'MetaLeft', 'MetaRight'])
// Shortcuts of the app window, and keys that work its buttons and lists.
const IN_APP = {'ctrl+KeyF': 'Search', 'ctrl+KeyW': 'Close or reattach', 'ctrl+Slash': 'Show keyboard shortcuts', 'ctrl+shift+KeyB': 'Show or hide Sounds', 'ctrl+alt+KeyS': 'Streamer Mode'}
const CONTROLS = ['Tab', 'Enter', 'NumpadEnter', 'Space', 'MetaLeft', 'MetaRight']
// These also act in the app window, where Global keys is not needed.
const LOCAL = ['recToggle', 'recPause', ...SETS]
const SIDE = {Left: 'Left ', Right: 'Right '}
// Words, not signs: labels are split at '+'. Same as ui/hotkeys.js.
const NUMPAD = {Add: 'Plus', Subtract: 'Minus', Multiply: 'Times', Divide: 'Slash', Decimal: 'Dot'}
function keyLabel(code) {
  const m = /^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(code)
  if (m) return SIDE[m[2]] + {Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: process.platform === 'win32' ? 'Win' : 'Super'}[m[1]]
  return code.replace(/^(Key|Digit)/, '').replace(/^Arrow(.+)/, '$1 Arrow').replace(/^Numpad(.+)/, (_, k) => 'Num ' + (NUMPAD[k] ?? k))
}
export function bindLabel(bind) {
  if (!bind) return ''
  if (bind.type === 'mouse') return `Mouse ${bind.button}`
  const mods = {ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: process.platform === 'win32' ? 'Win' : 'Super'}
  return [...MODS.filter(m => bind.mods.includes(m)).map(m => mods[m]), keyLabel(bind.code)].join('+')
}
// A page-supplied global bind -> {type:'key', code, mods} | {type:'mouse', button} | null.
export function cleanBind(v) {
  if (!v || typeof v !== 'object') return null
  if (v.type === 'mouse') return [3, 4, 5].includes(v.button) ? {type: 'mouse', button: v.button} : null
  if (v.type !== 'key' || typeof v.code !== 'string' || !Object.hasOwn(KEYCODES, v.code)) return null
  const own = FAMILY[v.code]
  const mods = MODS.filter(m => m !== own && Array.isArray(v.mods) && v.mods.includes(m))
  return {type: 'key', code: v.code, mods}
}
const flag = v => v === true
const record = v => v && typeof v === 'object' ? v : {}
const plain = (v, max = 80) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').slice(0, max) : ''
// Beside its own binds the page reports keys kept elsewhere, for conflictOf:
// desktop (Mute/Deafen/Away accelerators), app (the in-window talk and whisper
// keys) and names of whisper sets. portalKeys: ids the desktop knows, and with
// a '-' in front the ones it was told not to bind.
export function cleanConfig(value) {
  const v = record(value), binds = record(v.binds), desktop = record(v.desktop), inApp = record(v.app), names = record(v.names)
  const code = c => typeof c === 'string' && Object.hasOwn(KEYCODES, c) ? c : ''
  return {global: flag(v.global), xwaylandMouse: flag(v.xwaylandMouse), portalSetup: flag(v.portalSetup),
    binds: Object.fromEntries(ACTIONS.map(a => [a, cleanBind(Object.hasOwn(binds, a) ? binds[a] : null)])),
    desktop: Object.fromEntries(DESKTOP.map(a => [a, typeof desktop[a] === 'string' ? desktop[a].slice(0, 64) : ''])),
    app: {ptt: code(inApp.ptt), ptw: code(inApp.ptw)},
    names: Object.fromEntries(SETS.map(a => [a, plain(names[a])]).filter(([, n]) => n)),
    portalKeys: Array.isArray(v.portalKeys) ? v.portalKeys.filter(k => typeof k === 'string' && /^-?[a-z][\w-]{0,63}$/.test(k)) : []}
}
const physical = bind => bind.type === 'mouse' ? 'm' + bind.button : 'k' + bind.code
const combo = bind => bind.type === 'mouse' ? 'm' + bind.button : [...bind.mods, bind.code].join('+')
// Two presses may share a key with other modifiers (Ctrl+1 and Alt+1). A hold
// also matches with extra modifiers, so it has its key to itself.
const clash = (a, b) => physical(a.bind) === physical(b.bind) && (a.hold || b.hold || combo(a.bind) === combo(b.bind))
// Electron accelerator (tray-hotkeys.mjs canonical form) -> key bind.
function acceleratorBind(accelerator) {
  if (typeof accelerator !== 'string' || !accelerator) return null
  const parts = accelerator.split('+'), key = parts.pop()
  const code = /^[A-Z]$/.test(key) ? 'Key' + key : /^\d$/.test(key) ? 'Digit' + key : /^F\d{1,2}$/.test(key) ? key : null
  if (!code || !Object.hasOwn(KEYCODES, code)) return null
  const map = {Control: 'ctrl', CommandOrControl: 'ctrl', Alt: 'alt', Shift: 'shift', Super: 'meta'}
  return {type: 'key', code, mods: MODS.filter(m => parts.some(p => map[p] === m))}
}
export const waylandSession = (env = process.env, platform = process.platform) => platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'x11'))

// Totals for this process (smoke test and lab): workers started and alive,
// messages received from workers, portal sessions opened and open now.
const totals = {workersStarted: 0, workers: 0, workerMessages: 0, workerErrors: 0, portalSessions: 0, portalOpen: 0, delivered: 0}
export const activity = () => ({...totals})

// Windows lets only the app in use put a window in front of another app's.
// The hook just listens, so the deck's opening key doesn't count as use; a
// registered hotkey does. comeForward(fn) registers a spare F-key for a moment
// and has the worker press it. fn(true) then runs inside the hotkey's handler,
// where showing and focusing a window works. fn(false): not possible, or not
// yet; fn(true) may still follow. Elsewhere fn(true) runs at once.
// F22 first: Chromium borrows the same one for this. Last the ones most likely
// in use: F24 (touchpad switch), F23 (Copilot key), F13 (first on macro keys).
const SPARE = [22, 21, 20, 19, 18, 17, 16, 15, 14, 24, 23, 13].map(n => 'F' + n)
const SPARE_MS = 150, SPARE_LATE_MS = 1000
// A hotkey needs the exact modifiers, and those of the opening key may still be down.
const ANY_MODS = Array.from({length: 16}, (_, i) => ['Control', 'Alt', 'Shift', 'Super'].filter((_, bit) => i & 1 << bit))
let bySpareKey = null
export function comeForward(fn) {
  if (process.platform !== 'win32') fn(true)
  else if (bySpareKey) bySpareKey(fn)
  else fn(false)
}

// deck: {keys():{on, open, keys}, press(id, down, forced), find?(id)} for the
// Sound Deck (deck-hub.mjs): keys on sounds and squares, and the key that
// opens the deck.
export function installHotkeys({win, isLive, desktop = null, overlayHotkey = () => '', onPress = null, deck = null, onStatus = null}) {
  const wayland = waylandSession()
  const supported = process.platform === 'win32' || process.platform === 'linux'
  let config = cleanConfig({}), pageSuspended = false, desktopSuspended = false, desktopChanged = () => {}, locked = false, stopping = false
  let worker = null, workerReady = false, workerKey = '', workerIds = new Set(), workerError = '', failures = 0, restartTimer = null
  let portal = null, portalState = 'closed', portalError = '', triggers = {}, needsSetup = false, bound = false, toggleHolds = false
  let desktopWanted = {}
  // Deck views with a key recorder open, and the key asked about last.
  const recorders = new Set()
  let recorded = null
  // Deck keys that also report their release.
  let deckHolds = new Set([OPEN])
  // Holds delivered down: action or deck key -> 'hook' | 'portal'.
  const held = new Map()
  const tests = new Map()
  const page = () => !win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents

  // ---------- delivery ----------
  function send(value) {
    const contents = page()
    if (!contents) return
    if (!value.status) totals.delivered++
    contents.send('hotkey', value)
  }
  function deckPress(id, down, forced = false) {
    totals.delivered++
    try { deck?.press(id, down, forced) } catch { /* a press never throws into the hook */ }
  }
  // Status pushes only on a change after install (the page asks on load).
  let pushed = null
  function notify() {
    if (pushed === null) return
    const next = view(), key = JSON.stringify(next)
    if (key === pushed) return
    pushed = key
    send({status: next})
    desktopChanged()
    onStatus?.()
  }
  // A shortcut recorder is open (reported by the page, a deck view, or
  // tray-hotkeys for its own recorders): every key must reach it, and nothing
  // stays held.
  const recorderOpen = () => pageSuspended || desktopSuspended || recorders.size > 0
  const isHold = id => ACTIONS.includes(id) ? HOLDS.includes(id) : deckHolds.has(id) || held.has(id)
  function edge(action, down, source, forced = false) {
    const own = ACTIONS.includes(action), test = tests.get(action)
    // A press action's test ends at the press; a hold's at its release.
    if (test && !forced) { if (down) { test.down ??= Date.now(); if (!HOLDS.includes(action)) test.finish(true) } else if (test.down) test.finish(true) }
    if (isHold(action)) {
      if (down) {
        if (held.has(action) || recorderOpen() || locked || !isLive()) return
        held.set(action, source)
        lockWatch()
        if (own) send({action, down: true}); else deckPress(action, true)
      } else {
        if (held.get(action) !== source && !(forced && held.has(action))) return
        held.delete(action)
        if (own) send(forced ? {action, down: false, forced: true} : {action, down: false}); else deckPress(action, false, forced)
      }
      return
    }
    if (!down || recorderOpen() || locked || !isLive()) return
    if (!own) deckPress(action, true)
    else if (DESKTOP.includes(action)) desktop?.press(action)
    else if (test && TEST_ONLY.includes(action)) return
    else if (MAIN.includes(action)) { totals.delivered++; try { onPress?.(action) } catch { /* a press never throws into the hook */ } }
    else {
      if (ALSO_MAIN.includes(action)) try { onPress?.(action) } catch { /* a press never throws into the hook */ }
      send({action, down: true})
    }
  }
  // Every hold the engine delivered gets its release now (source: one or all).
  function releaseHolds(source = null) {
    for (const [action, from] of [...held]) if (!source || from === source) edge(action, false, from, true)
  }
  // A key-up can be lost to a lock screen without any lock event (Linux):
  // while something is held, look once a second.
  let lockTimer = null
  function lockWatch() {
    if (lockTimer || !held.size) return
    lockTimer = setInterval(() => {
      if (!held.size) { clearInterval(lockTimer); lockTimer = null; return }
      try { if (powerMonitor.getSystemIdleState(1) === 'locked') releaseHolds() } catch { /* unsupported */ }
    }, 1000)
  }

  // ---------- binds ----------
  const actionName = action => SETS.includes(action) && config.names[action] ? config.names[action] : nameOf(action)
  function deckKeys() {
    let v = null
    try { v = deck?.keys() } catch { /* not loaded yet */ }
    const list = [], seen = new Set([...ACTIONS, OPEN])
    for (const k of Array.isArray(v?.keys) ? v.keys : []) {
      const bind = cleanBind(k?.bind)
      if (!bind || typeof k.id !== 'string' || !DECK_ID.test(k.id) || seen.has(k.id)) continue
      seen.add(k.id)
      list.push({id: k.id, bind, name: plain(k.name), hold: k.hold === true})
    }
    return {on: v?.on === true, open: cleanBind(v?.open), list}
  }
  const overlayBind = () => acceleratorBind(String(overlayHotkey() ?? '').replace('CommandOrControl', 'Control'))
  const desktopBind = action => acceleratorBind(config.desktop[action] || desktopWanted[action])
  // Mute, Deafen and Away are Electron accelerators: an F-key, or Ctrl, Alt or
  // Super with a letter, digit or F-key.
  const fitsDesktop = bind => bind.type === 'key' && bind.mods.length <= 3
    && (/^F\d{1,2}$/.test(bind.code) || /^(Key[A-Z]|Digit\d)$/.test(bind.code) && bind.mods.some(m => m !== 'shift'))

  // k is the deck key that except is about.
  const mine = (k, except) => typeof except?.pad === 'string' ? k.id === except.pad
    : typeof except?.sound === 'string' && (deck?.find ? deck.find(k.id)?.sound === except.sound : k.id.slice(1) === except.sound.slice(0, 14))
  // Who holds this key: null | {kind, id?, name?}. except: {sound} | {pad} |
  // {open:true} | {action}, whoever wants it. Every recorder asks here.
  // saved: a key that is already in use, so only real clashes count.
  function holder(value, except, saved = false) {
    const bind = cleanBind(value)
    if (!bind) return value ? {kind: 'system'} : null
    const {action} = record(except), d = deckKeys()
    const forDeck = !action, square = typeof except?.pad === 'string' ? deck?.find?.(except.pad)?.pad?.action : ''
    const want = {bind, hold: action ? HOLDS.includes(action) : /whisper|^ws/i.test(square ?? '')}
    const c = combo(bind)
    if (saved ? RESERVED.has(c) : SYSTEM.has(c) && !(want.hold && !RESERVED.has(c))) return {kind: 'system'}
    if (!saved) {
      if (DESKTOP.includes(action) && !fitsDesktop(bind)) return {kind: 'needsMods'}
      if (wayland && bind.type === 'mouse' && (forDeck || !config.xwaylandMouse)) return {kind: 'waylandMouse'}
      // Held keys such as push to talk may take a letter: people choose that.
      if (wayland && plainTyping(bind) && !HOLDS.includes(action)) return {kind: 'waylandLetter'}
      // The desktop has no name for this key (Right Ctrl alone, Caps Lock).
      if (wayland && forDeck && !portalTrigger(bind.code, bind.mods)) return {kind: 'system'}
    }
    const taken = (id, name) => ({kind: 'action', id, name})
    // The channel finder takes Ctrl+K with any other modifier too.
    if (!saved || LOCAL.includes(action)) {
      if (bind.code === 'KeyK' && bind.mods.includes('ctrl')) return taken('app', 'Find a channel')
      if (Object.hasOwn(IN_APP, c)) return taken('app', IN_APP[c])
    }
    if (LOCAL.includes(action) && CONTROLS.includes(c)) return taken('app', 'used by Soundstage itself')
    for (const [id, name] of [['ptt', 'Push to talk in Soundstage'], ['ptw', 'Push to whisper in Soundstage']])
      if (action !== id && config.app[id] && bind.code === config.app[id]) return taken('app', name)
    for (const a of ACTIONS) {
      const other = DESKTOP.includes(a) ? desktopBind(a) : config.binds[a]
      if (a !== action && other && clash(want, {bind: other, hold: HOLDS.includes(a)})) return taken(a, actionName(a))
    }
    const overlay = overlayBind()
    if (action !== 'overlay' && overlay && clash(want, {bind: overlay})) return taken('overlay', 'Lock or unlock the overlay')
    if (!except?.open && d.open && clash(want, {bind: d.open})) return taken(OPEN, OPEN_NAME)
    const other = d.list.find(k => !mine(k, except) && clash(want, k))
    if (!other) return null
    return other.id[0] === 'p' ? taken(other.id, other.name) : {kind: 'sound', id: deck?.find?.(other.id)?.sound ?? other.id, name: other.name}
  }
  // A saved Record key that clashes is off until it is changed, in the app
  // window too (old profiles could hold one).
  const recordClash = action => LOCAL.includes(action) && !SETS.includes(action) && !!config.binds[action] && !!holder(config.binds[action], {action}, true)

  // Validated binds per backend, plus per-key errors.
  function plan() {
    const errors = {}, hook = [], keys = {}, used = new Map()
    const overlay = overlayBind(), d = deckKeys()
    const taken = new Map(Object.entries(desktopWanted).map(([a, acc]) => [acceleratorBind(acc), a]).filter(([b]) => b).map(([b, a]) => [combo(b), a]))
    function use(id, bind, {name, hold = false, exact = false, own = false}) {
      const label = bindLabel(bind)
      if (bind.type === 'key') {
        const c = combo(bind)
        if (RESERVED.has(c)) { errors[id] = own ? 'Reserved by your system or other apps. Choose another key.' : `${label} belongs to your system.`; return }
        if (overlay && combo(overlay) === c) { errors[id] = own ? 'Already used by the overlay lock hotkey.' : `${label} is Lock or unlock the overlay.`; return }
        if (taken.has(c) && taken.get(c) !== id) { errors[id] = own ? `Already used by ${nameOf(taken.get(c))}.` : `${label} is ${nameOf(taken.get(c))}.`; return }
        if (wayland && plainTyping(bind) && !(own && hold)) { errors[id] = `On Wayland, ${label} would stop typing everywhere. Use an F-key or numpad key, or add Ctrl or Alt.`; return }
      }
      const p = physical(bind), me = {bind, hold: hold && !exact}, other = used.get(p)?.find(u => clash(u, me))
      if (other) { errors[id] = own ? `Already used by ${other.name}.` : `${label} ${other.sound ? 'plays' : 'is'} ${other.name}.`; return }
      if (!used.has(p)) used.set(p, [])
      used.get(p).push({...me, name, sound: !ACTIONS.includes(id) && id !== OPEN && id[0] !== 'p'})
      if (wayland && bind.type === 'key') keys[id] = {bind, name, own}
      else if (wayland && !own) errors[id] = 'Mouse buttons don’t work on Wayland. Use a key.'
      else if (wayland && !config.xwaylandMouse) errors[id] = 'Mouse buttons need “Also listen in X11/Proton games” on Wayland.'
      else hook.push({id, kind: bind.type, ...(bind.type === 'key' ? {code: KEYCODES[bind.code], mods: bind.mods} : {button: bind.button}), hold, ...(exact ? {exact} : {})})
    }
    if (config.global) for (const action of ACTIONS) {
      const bind = config.binds[action]
      if (!bind) continue
      if (recordClash(action)) errors[action] = `${bindLabel(bind)} conflicts with another shortcut. Choose a different key.`
      else use(action, bind, {name: actionName(action), hold: HOLDS.includes(action), own: true})
    }
    // Asked for on Wayland the way deck keys are (own: false), not with the actions.
    else if (d.on && config.binds.sbStop) use('sbStop', config.binds.sbStop, {name: NAMES.sbStop})
    if (d.open) use(OPEN, d.open, {name: OPEN_NAME, hold: true, exact: true})
    if (d.on) for (const k of d.list) use(k.id, k.bind, k)
    return {errors, hook, keys, d}
  }

  // ---------- hook worker ----------
  function startWorker(binds) {
    workerReady = false; workerError = ''
    let proc
    try { proc = utilityProcess.fork(join(import.meta.dirname, 'input-hook-worker.mjs'), [], {serviceName: 'Soundstage Input', stdio: 'ignore'}) }
    catch { failures = 99; workerError = 'Global keys are unavailable: the input helper could not start.'; return }
    worker = proc
    totals.workersStarted++; totals.workers++
    proc.on('message', m => {
      totals.workerMessages++
      if (proc !== worker) return
      if (m?.ready === true) { workerReady = true; failures = 0; return notify() }
      if (m?.error === 'load' || m?.error === 'start') {
        totals.workerErrors++
        workerError = m.error === 'load' ? (process.platform === 'linux' ? 'Global keys are unavailable: the input helper could not load (it needs libXtst and libXt).' : 'Global keys are unavailable: the input helper could not load.')
          : 'Global keys are unavailable: this desktop refused the input hook.'
        failures = 99
        return notify()
      }
      // Only a bound key's edge, as the worker was told.
      if (typeof m?.id !== 'string' || typeof m.down !== 'boolean' || !workerIds.has(m.id)) return
      if (m.down && recorded && Date.now() < recorded.until && workerIds.get(m.id) === recorded.key) { recorded = null; return }
      edge(m.id, m.down, 'hook')
    })
    proc.once('exit', () => {
      totals.workers--
      if (proc !== worker) return
      worker = null; workerReady = false
      releaseHolds('hook')
      if (stopping) return
      // Died on its own: try again twice, then show the error.
      if (++failures <= 2) { restartTimer = setTimeout(() => { restartTimer = null; sync() }, 1000) }
      else workerError ||= 'Global keys stopped: the input helper keeps exiting.'
      notify()
    })
    proc.postMessage({op: 'bind', binds})
  }
  function stopWorker() {
    clearTimeout(restartTimer); restartTimer = null
    const proc = worker
    if (!proc) return
    worker = null; workerReady = false; workerKey = ''
    releaseHolds('hook')
    try { proc.postMessage({op: 'stop'}) } catch { /* already gone */ }
    proc.kill()
  }

  // ---------- coming forward on Windows (comeForward) ----------
  let coming = null
  const usedCodes = () => {
    const d = deckKeys()
    return new Set([...Object.values(config.binds), d.open, ...d.list.map(k => k.bind)].map(b => b?.code).concat(config.app.ptt, config.app.ptw))
  }
  function spareKey(fn) {
    if (coming) { coming.fns.push(fn); if (coming.late) { pressHere(coming.code); fn(false) } return }
    const proc = worker
    if (!proc || !workerReady) return fn(false)
    // Never a key someone set here, so our own hook drops it like any other
    // unbound key; one that another app holds can't be registered.
    const used = usedCodes(), me = {fns: [fn], late: false}
    let accelerators = []
    const release = () => { for (const a of accelerators) globalShortcut.unregister(a); accelerators = [] }
    const run = ok => { for (const f of [...me.fns]) { try { f(ok) } catch (err) { console.error('Coming forward', err?.message) } } }
    const post = down => { try { proc.postMessage({op: 'spare', code: KEYCODES[key], down}) } catch { /* the worker ended */ } }
    const end = () => { clearTimeout(me.timer); if (coming === me) coming = null; post(false); setImmediate(release) }
    const pressed = () => { if (coming !== me) return; coming = null; run(true); end() }
    const key = SPARE.find(k => {
      if (used.has(k)) return false
      const all = ANY_MODS.every(mods => {
        const a = [...mods, k].join('+')
        try { return globalShortcut.register(a, pressed) && accelerators.push(a) } catch { return false }
      })
      if (!all) release()
      return all
    })
    if (!key) return fn(false)
    coming = me; me.code = KEYCODES[key]
    me.timer = setTimeout(() => { me.late = true; pressHere(me.code); run(false); if (coming === me) me.timer = setTimeout(end, SPARE_LATE_MS) }, SPARE_MS)
    // Let go only after the window is in front, so the release doesn't reach the game.
    post(true)
  }
  // Some games switch registered hotkeys off while they are in front
  // (RIDEV_NOHOTKEYS). The app then sends the key itself: Windows also lets the
  // process that made the last input come forward.
  function pressHere(code) {
    const {module} = loadNative('uiohook')
    try { module?.keyTap(code, 0) } catch { /* stays behind */ }
  }
  bySpareKey = spareKey

  // ---------- Wayland portal ----------
  // One session binds once, so a new set of keys needs a new session, and the
  // desktop asks about the keys it hasn't seen. A deck key's desktop id
  // carries its key (s0123456789abcd-ctrl-F6), because the desktop keeps the
  // old key of an id it knows. New ones are bound together, BATCH_MS after the
  // last change; removed ones go the same way, without a question.
  // The actions keep their fixed ids: the desktop's own settings change those.
  // The keys it has seen keep working meanwhile: they have the session, and a
  // second one asks (askNew). After the answer both close and a new session
  // takes over, never while a key is held.
  //   wanted   what should be bound now: [{pid, id, own, description, trigger}]
  //   session  what this session bound, or is binding: Map pid -> id, else null
  //   asking   the second session's question, until the new session has taken over
  //   known    ids the desktop has accepted (kept by the page)
  //   refused  deck ids it did not, until asked again (kept by the page)
  //   later    those of them nobody said no to: asked again on the next connection
  //   actionsRefused  the same for the actions: 'no' (kept by the page), 'failed' or ''
  //   question the desktop may be showing one; forget: it was closed unanswered
  //   swapping what worked until now, while the new session takes over
  //   before   set up before alpha.13, which didn't keep the actions' ids
  let wanted = [], session = null, binding = null, opening = null, batch = null, cleanup = false, asking = null, asker = null, closing = 0, swapping = null
  let known = new Set(), refused = new Set(), before = false, configured = false, setupAsked = false, actionsRefused = '', leaveOut = false
  let question = false, forget = false
  const later = new Set()
  const isNew = w => !known.has(w.pid) && !(w.own && before)
  const settled = async () => { while (binding || asking) await (binding ?? asking) }
  // Bound without a key. KDE always names them; elsewhere an answer without
  // any names (wlroots) tells us nothing.
  const names = answer => Object.values(answer).some(Boolean) || /(?:^|:)KDE(?::|$)/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')
  const keyless = pid => bound && !!session?.has(pid) && !triggers[pid] && names(triggers)
  const lacksKey = w => w.own && !!w.trigger && keyless(w.pid)
  const actionsWanted = keys => Object.values(keys).some(k => k.own) || DESKTOP.some(a => desktopWanted[a])
  const pidOf = (id, bind) => [id, ...bind.mods, bind.code].join('-')
  const signature = list => list.map(w => w.pid).sort().join(' ')
  function portalList(keys) {
    const list = []
    if (actionsWanted(keys) && (config.portalSetup || setupAsked) && !actionsRefused && !leaveOut) {
      for (const id of config.global ? PORTAL_IDS : DESKTOP.filter(a => desktopWanted[a])) {
        const bind = keys[id]?.bind ?? (DESKTOP.includes(id) ? acceleratorBind(desktopWanted[id]) : null)
        list.push({pid: id, id, own: true, description: `Soundstage: ${nameOf(id)}`, trigger: bind ? portalTrigger(bind.code, bind.mods) : ''})
      }
    }
    for (const [id, k] of Object.entries(keys)) {
      const pid = pidOf(id, k.bind)
      if (!k.own && !refused.has(pid)) list.push({pid, id, own: false, description: `Soundstage: ${k.name || 'Sound'}`, trigger: portalTrigger(k.bind.code, k.bind.mods)})
    }
    return list
  }
  function syncPortal(live, keys) {
    wanted = live && wayland ? portalList(keys) : []
    const setup = live && wayland && actionsWanted(keys)
    needsSetup = setup && (!!actionsRefused || !(config.portalSetup || setupAsked))
    if (!wanted.length && !setup && !cleanup || !live || !wayland) {
      clearTimeout(batch?.timer); batch = null; cleanup = false
      // KDE takes a closed question for a no: it has to forget those keys first.
      if (question) forget = true
      question = false
      asker?.close(); asker = null; asking = null
      if (portal) void closePortal().then(sync)
      return
    }
    if (portalState === 'error' || asking || closing) return
    if (forget && !portal) { forget = false; cleanup = true; clearTimeout(batch?.timer); batch = null; void openPortal(); return }
    const sig = signature(wanted)
    // Bound (or being bound) as wanted, or open and waiting for the setup button.
    if (portal && (session ? signature([...session.keys()].map(pid => ({pid}))) === sig : portalState === 'opening' || !sig)) { clearTimeout(batch?.timer); batch = null; return }
    if (!portal && !batch && (!wanted.length || wanted.some(w => !isNew(w)))) { void openPortal(); return }
    if (batch?.sig === sig) return
    clearTimeout(batch?.timer)
    batch = {sig, timer: setTimeout(applyBatch, BATCH_MS)}
  }
  function applyBatch() {
    // Still setting keys, or the desktop's last question is still open.
    if (recorderOpen() || binding) { batch.timer = setTimeout(applyBatch, BATCH_MS); return }
    if (portal && session && wanted.some(isNew)) { batch = null; void askNew(); return }
    if (heldHere()) { batch.timer = setTimeout(applyBatch, SWAP_MS); return }
    batch = null
    void closePortal().then(() => { if (!portal && (wanted.length || cleanup)) void openPortal() })
  }
  const heldHere = () => [...held.values()].includes('portal')
  // Asks about the new keys in a session of its own.
  function askNew() {
    const list = wanted
    let p
    const mine = () => asker === p
    p = asker = createPortalShortcuts({appId: APP_ID, onClosed: () => { totals.portalOpen = Math.max(0, totals.portalOpen - 1) }})
    totals.portalSessions++; totals.portalOpen++
    const run = (async () => {
      let answer
      try {
        await p.open()
        if (!mine()) return {error: 'Cancelled'}
        question = true
        answer = accepted(list, (await p.bind(asShortcuts(list))).triggers)
        question = false
      } catch (e) {
        if (!mine()) return {error: 'Cancelled'}
        // Only the bind itself asks.
        if (!question) e.asked = false
        question = false
        // The portal went away: nobody turned anything down.
        if (['Closed', 'NoBus', 'NoPortal'].includes(e?.code)) return {error: portalError || 'The desktop portal stopped.'}
        answer = turnedDown(list, e)
      }
      notify()
      while (mine() && heldHere()) await new Promise(r => setTimeout(r, SWAP_MS))
      if (!mine()) return {error: 'Cancelled'}
      // The portal may have gone away meanwhile; its error stays.
      if (portalState === 'error') return {error: portalError}
      swapping = new Set([...session?.keys() ?? []].filter(pid => bound && !keyless(pid)))
      try {
        await Promise.all([p.close(), closePortal()])
        if (!mine()) return {error: 'Cancelled'}
        const now = wanted.length || cleanup ? await openPortal() : null
        return now && (now.error || answer.value) ? now : answer
      } finally { swapping = null }
    })()
    asking = run
    void run.catch(() => {}).then(() => { void p.close(); if (asking === run) { asking = null; asker = null } sync() })
    return run
  }
  function openPortal() {
    const p = portal = createPortalShortcuts({appId: APP_ID,
      onEdge: (pid, down, {forced}) => {
        if (p !== portal) return
        const id = session?.get(pid)
        // A key that was changed or removed since is dead at once; releases always pass.
        if (!id || (down && !wanted.some(w => w.pid === pid))) return
        // A desktop that never sends Deactivated: holds toggle (after a test).
        if (toggleHolds && isHold(id) && !forced) {
          if (id === OPEN) { if (down) { edge(id, true, 'portal'); edge(id, false, 'portal') } }
          else if (down) edge(id, !held.has(id), 'portal')
          return
        }
        edge(id, down, 'portal', !!forced)
      },
      onChanged: list => { if (p === portal) { triggers = list; notify() } },
      onClosed: reason => {
        totals.portalOpen = Math.max(0, totals.portalOpen - 1)
        if (p !== portal) return
        portal = null; session = null; binding = null; bound = false
        releaseHolds('portal')
        if (reason !== 'closed') { portalState = 'error'; portalError = reason === 'bus' ? 'The desktop session bus went away.' : 'The desktop portal stopped.' }
        else portalState = 'closed'
        notify()
      }})
    portalState = 'opening'; portalError = ''
    totals.portalSessions++; totals.portalOpen++
    opening = (async () => {
      try {
        await p.open()
        if (p !== portal) return {error: 'Cancelled'}
        portalState = 'open'
        // Keys as they are now: a whisper set's arrive just after connecting.
        // Confirmed before: bind again quietly (the desktop keeps the triggers).
        if (wanted.length || cleanup) return await bindPortal()
      } catch (e) {
        if (p !== portal) return {error: 'Cancelled'}
        portalState = 'error'
        portalError = e?.code === 'NoBus' || e?.code === 'NoPortal' || e?.code === 'Unsupported' ? 'Global shortcuts aren’t offered by this desktop. In-app keys keep working.' : 'The desktop portal did not accept Soundstage’s shortcuts.'
        p.close()
      }
      notify()
      return portalError ? {error: portalError} : {value: {triggers: {}}}
    })()
    return opening
  }
  const asShortcuts = list => list.map(w => ({id: w.pid, description: w.description, trigger: w.trigger}))
  // What the desktop answered. KDE accepts the rest and leaves the refused
  // ones without a key.
  function accepted(list, answer) {
    const lost = list.filter(w => !answer[w.pid] && names(answer)), actions = list.filter(w => w.own)
    for (const w of lost) if (!w.own) refused.add(w.pid)
    // None of the actions has a key, though some were set: that was a no.
    const none = actions.some(w => w.trigger) && actions.every(w => lost.includes(w))
    if (none) { actionsRefused = 'no'; setupAsked = false; cleanup = true }
    known = new Set(list.filter(w => w.own ? !none : !refused.has(w.pid)).map(w => w.pid))
    before = false
    return none ? {error: 'Shortcut setup was cancelled.'} : {value: {triggers: own(answer)}}
  }
  // Leave out what the question was about, and bind the rest again without
  // one. That also makes KDE forget the refused keys, so that it can ask again.
  function turnedDown(list, e) {
    const error = e?.code === 'Cancelled' ? 'Shortcut setup was cancelled.' : 'The desktop did not confirm the shortcuts.'
    // Only an answer is remembered, not a desktop that didn't ask or a
    // question nobody answered.
    const answered = ['Cancelled', 'Refused'].includes(e?.code) && e.asked !== false, ownNew = list.some(w => w.own && isNew(w))
    // Nothing new, and still a no: the desktop had forgotten some. Rather the
    // sounds than push to talk.
    let deck = list.filter(w => !w.own && isNew(w))
    if (!deck.length && !ownNew) deck = list.filter(w => !w.own)
    for (const w of deck) { refused.add(w.pid); known.delete(w.pid); if (!answered) later.add(w.pid) }
    const actions = ownNew || !deck.length && list.some(w => w.own)
    if (actions) { actionsRefused = answered && ownNew ? 'no' : 'failed'; setupAsked = false }
    cleanup = list.length > 0
    portalError = actions ? error : ''
    return {error}
  }
  // One BindShortcuts per session (a portal rule): the keys the desktop knows,
  // and the new ones only when there are no others that would have to wait.
  function bindPortal() {
    const p = portal, ready = wanted.filter(w => !isNew(w)), list = ready.length ? ready : cleanup ? [] : wanted
    const asks = list.some(isNew), mixed = !asks && list.some(w => w.own) && list.some(w => !w.own)
    session = new Map(list.map(w => [w.pid, w.id]))
    // No answer: the desktop has forgotten some and asks. Then the actions go
    // first, without the sounds, and only those are asked about.
    const quiet = mixed && setTimeout(() => {
      if (p !== portal || bound) return
      for (const w of list) if (!w.own) known.delete(w.pid)
      void closePortal().then(sync)
    }, QUIET_MS)
    question = asks
    const asked = (async () => {
      try {
        const r = await p.bind(asShortcuts(list)).finally(() => clearTimeout(quiet))
        if (p !== portal) return {error: 'Cancelled'}
        question = false
        triggers = r.triggers; bound = true; portalError = ''; cleanup = false
        return accepted(list, triggers)
      } catch (e) {
        if (p !== portal) return {error: 'Cancelled'}
        question = false
        // Nothing in this session works now.
        await closePortal()
        return turnedDown(list, e)
      }
    })()
    binding = asked
    void asked.then(() => { if (binding === asked) binding = null; sync() })
    return asked
  }
  function closePortal() {
    const p = portal
    portal = null; session = null; binding = null; portalState = 'closed'; bound = false; triggers = {}
    releaseHolds('portal')
    if (!p) return Promise.resolve()
    closing++
    return p.close().finally(() => { closing-- })
  }
  const own = list => Object.fromEntries(Object.entries(list).filter(([id]) => ACTIONS.includes(id)))
  const ownTriggers = () => own(triggers)

  // With a key's id only that one is asked about again.
  async function retry(pid) {
    await settled()
    // KDE asks about a refused key again only after a session without it. If
    // the one that asked is still open, that session has to come first.
    // The actions too, when one with a key set was left without.
    const actions = !pid && wanted.some(lacksKey)
    if (session && (actions || [...refused].some(r => session.has(r)))) {
      clearTimeout(batch?.timer); batch = null
      cleanup = true; leaveOut = actions
      await closePortal()
      sync()
      if (!portal) void openPortal()
      await opening
      leaveOut = false
    }
    if (pid) { refused.delete(pid); later.delete(pid) }
    else { refused.clear(); later.clear() }
    if (portalState === 'error') portalState = 'closed'
    sync()
  }

  // ---------- lifecycle ----------
  function sync() {
    if (stopping) return
    const {hook, keys, d} = plan(), live = isLive() && supported
    // Hook: Windows, X11, or XWayland mouse buttons on Wayland.
    const wantHook = live && hook.length > 0 && !recorderOpen() && !locked && failures < 3
    const key = JSON.stringify(hook), ids = () => new Map(hook.map(b => [b.id, b.kind === 'key' ? 'k' + b.code : 'm' + b.button]))
    if (!wantHook) stopWorker()
    else if (!worker && !restartTimer) { workerKey = key; workerIds = ids(); startWorker(hook) }
    else if (worker && key !== workerKey) {
      // Keys no longer bound release first.
      for (const [action, from] of [...held]) if (from === 'hook' && !hook.some(b => b.id === action)) edge(action, false, from, true)
      workerKey = key; workerIds = ids()
      worker.postMessage({op: 'bind', binds: hook})
    }
    deckHolds = new Set([OPEN, ...d.list.filter(k => k.hold).map(k => k.id)])
    // Portal: Wayland, while connected and something wants it.
    syncPortal(live, keys)
    for (const [action, from] of [...held]) if (from === 'portal' && !wanted.some(w => w.id === action)) edge(action, false, from, true)
    // Suspended or locked: no new presses, and nothing stays held.
    if (recorderOpen() || locked) releaseHolds()
    notify()
  }

  // The deck's keys, for Keybinds and the deck's own pages: one state for all
  // of them, and those that differ by id.
  //   off, unsupported, waiting (for a server), paused, active, error
  //   Wayland also: confirm (the desktop asks, or is about to), refused
  function deckView({errors, d}) {
    const state = !supported ? 'unsupported' : !isLive() ? 'waiting' : recorderOpen() || locked ? 'paused'
      : wayland ? portalState === 'error' ? 'error' : bound || swapping ? 'active' : 'waiting' : workerError ? 'error' : workerReady ? 'active' : 'waiting'
    const keys = {}
    for (const {id, bind} of [...(d.open ? [{id: OPEN, bind: d.open}] : []), ...(d.on ? d.list : [])]) {
      const pid = bind.type === 'key' ? pidOf(id, bind) : '', now = !wayland || !isLive() ? state
        : refused.has(pid) || keyless(pid) ? 'refused'
          : state !== 'active' && state !== 'waiting' ? state : bound && session?.has(pid) || swapping?.has(pid) ? 'active' : known.has(pid) && !asking ? 'waiting' : 'confirm'
      if (errors[id]) keys[id] = {state: 'error', error: errors[id]}
      else if (now !== state) keys[id] = {state: now}
      if (wayland && triggers[pid]) (keys[id] ??= {state: now}).trigger = triggers[pid]
    }
    return {on: d.on, state: d.on ? state : 'off', ready: state, error: state === 'error' ? (wayland ? portalError : workerError) : '', keys,
      squares: Object.fromEntries(d.list.filter(k => k.id[0] === 'p').map(k => [k.id, k.name]))}
  }

  function view() {
    const planned = plan(), {errors, keys} = planned, live = isLive()
    const binds = {}
    for (const action of ACTIONS) {
      const bind = config.binds[action]
      if (!bind && !(wayland && DESKTOP.includes(action) && desktopWanted[action])) continue
      // Stop all sounds with only Sound keys on: a deck key to the desktop.
      const withDeck = !config.global && action === 'sbStop' && planned.d.on, pid = withDeck && bind.type === 'key' ? pidOf(action, bind) : action
      const portalBound = wayland && (keys[action] || (DESKTOP.includes(action) && desktopWanted[action]))
      let state
      if (!supported) state = 'unsupported'
      else if (!config.global && !withDeck && !(portalBound && DESKTOP.includes(action))) state = 'off'
      else if (errors[action]) state = 'error'
      else if (!live) state = 'waiting'
      else if (recorderOpen() || locked) state = 'paused'
      else if (withDeck && wayland && (refused.has(pid) || keyless(pid))) state = 'refused'
      else if (portalBound && bind?.type === 'key' && (actionsRefused === 'no' || keyless(pid))) state = 'refused'
      else if (portalBound) state = portalState === 'open' && bound && session?.has(pid) ? 'active' : portalState === 'error' ? 'error' : 'waiting'
      else state = workerError ? 'error' : workerReady ? 'active' : 'waiting'
      const error = errors[action] ?? (state === 'error' ? (portalBound ? portalError : workerError) : '')
      binds[action] = {state, label: bind ? bindLabel(bind) : desktopWanted[action] ?? '', error,
        ...(portalBound && triggers[pid] ? {trigger: triggers[pid]} : {}),
        ...(recordClash(action) ? {conflict: true} : {}),
        ...(bind && plainTyping(bind) ? {note: HOLDS.includes(action) ? 'This key also types in other apps while you hold it.' : `${bindLabel(bind)} also does this while you type.`} : {})}
    }
    const notes = []
    if (wayland) notes.push('On Wayland your desktop confirms keyboard shortcuts in its own dialog. Mouse buttons work only in X11/Proton games, with “Also listen in X11/Proton games” on.')
    if (process.platform === 'win32') notes.push('Games running as administrator hide their input from Soundstage unless Soundstage runs as administrator too.')
    return {backend: !supported ? 'none' : wayland ? 'portal' : 'hook', live: !!worker && workerReady || portalState === 'open' && bound, wayland,
      binds, deck: deckView(planned),
      portal: wayland ? {state: portalState, needsSetup, error: portalError, triggers: ownTriggers(), toggle: toggleHolds,
        known: configured ? [...known, ...[...refused].filter(pid => !later.has(pid)).map(pid => '-' + pid), ...(actionsRefused === 'no' ? ['-actions'] : [])] : null} : null, notes}
  }

  // ---------- tray-hotkeys delegation (Wayland Mute/Deafen/Away) ----------
  // tray-hotkeys.mjs hands its wanted accelerators here instead of
  // globalShortcut on Wayland, and reads each one's state back.
  // Its want() runs on every desktop sync (connect, leave, settings, any
  // shortcut recorder opening or closing), which also drives this engine.
  const delegate = {
    active: () => wayland && supported,
    want(wanted, {suspended: recorder = false} = {}) {
      desktopWanted = Object.fromEntries(DESKTOP.filter(a => typeof wanted?.[a] === 'string' && wanted[a]).map(a => [a, wanted[a]]))
      desktopSuspended = recorder === true
      sync()
    },
    state(action) {
      if (!desktopWanted[action]) return null
      if (keyless(action)) return {state: 'error', error: 'Your desktop has no key for this. Try again under Keybinds.'}
      if (portalState === 'open' && bound && session?.has(action)) return {state: 'active', error: ''}
      if (portalState === 'error') return {state: 'error', error: portalError}
      if (needsSetup) return {state: 'error', error: 'Confirm Soundstage’s shortcuts in your desktop’s dialog: turn Global hotkeys off and on again to show it.'}
      return {state: 'waiting', error: ''}
    },
  }
  desktopChanged = desktop?.delegate(delegate) ?? (() => {})
  pushed = JSON.stringify(view())

  // ---------- page requests ----------
  async function handle(_e, op, arg) {
    if (op === 'status') return view()
    if (op === 'config') {
      const wasOn = config.global
      config = cleanConfig(arg); failures = 0; workerError = ''
      if (portalState === 'error') portalState = 'closed'
      if (!configured) {
        configured = true
        if (config.portalKeys.includes('-actions')) actionsRefused = 'no'
        for (const k of config.portalKeys) if (k !== '-actions') k[0] === '-' ? refused.add(k.slice(1)) : known.add(k)
        before = config.portalSetup && !config.portalKeys.length
      } else if (config.global && !wasOn) actionsRefused = '' // turned on by hand: the desktop asks again
      sync()
      return view()
    }
    if (op === 'suspend') { pageSuspended = arg === true; sync(); return view() }
    if (op === 'portal-setup') {
      if (!wayland) return {error: 'System shortcut setup is only needed on Wayland.'}
      if (!isLive()) return {error: 'Connect to a server first.'}
      // Only the deck keys the desktop turned down: ask again.
      if (arg?.retry === true && !actionsRefused) { await retry(); return {value: true} }
      // The desktop's current question comes first.
      await retry()
      setupAsked = true
      actionsRefused = ''
      sync()
      // Bind now, in the open session if it has bound nothing yet.
      clearTimeout(batch?.timer); batch = null
      if (!wanted.length) return {error: 'Set a global key first.'}
      const all = () => session && signature(wanted) === signature([...session.keys()].map(pid => ({pid})))
      let r = portal && portalState === 'opening' ? await opening : portal && !session ? await bindPortal() : portal ? null : await openPortal()
      await settled()
      if (portal && session && !all()) { clearTimeout(batch?.timer); batch = null; r = await askNew() }
      return actionsRefused ? {error: 'Shortcut setup was cancelled.'} : r ?? {value: {triggers: ownTriggers()}}
    }
    if (op === 'test') {
      if (typeof arg !== 'string' || !ACTIONS.includes(arg) || !config.binds[arg]) return {error: 'Set a global key for this action first.'}
      if (!isLive()) return {error: 'Connect to a server to test global keys.'}
      tests.get(arg)?.finish(false)
      return new Promise(resolve => {
        const t0 = Date.now(), test = {down: null}
        test.finish = up => {
          if (tests.get(arg) !== test) return
          tests.delete(arg); clearTimeout(test.timer)
          const result = {action: arg, pressed: !!test.down, released: up, ms: test.down ? test.down - t0 : null}
          // Wayland: a press without a release means this desktop sends none.
          if (test.down && !up && HOLDS.includes(arg) && config.binds[arg]?.type === 'key' && wayland) { toggleHolds = true; releaseHolds('portal'); notify() }
          resolve({value: result})
        }
        test.timer = setTimeout(() => test.finish(false), 10000)
        tests.set(arg, test)
      })
    }
    return {error: 'Invalid request'}
  }

  // Lock, sleep and app teardown release everything and pause the hook.
  // release: keys held in our own window (the page lets go of a whisper).
  const pause = () => { if (!locked) { locked = true; sync(); send({release: true}) } }
  const resume = () => { if (locked) { locked = false; sync() } }
  for (const name of ['lock-screen', 'suspend']) powerMonitor.on(name, pause)
  for (const name of ['unlock-screen', 'resume']) powerMonitor.on(name, resume)
  powerMonitor.on('shutdown', () => { releaseHolds(); stopWorker() })
  // A key recorder opened or closed in a deck view (source names it). The
  // tray's own shortcuts pause too, or the key would toggle Mute instead.
  function recorder(source, on) {
    const was = recorders.size > 0
    if (on) recorders.add(source); else recorders.delete(source)
    if (was !== recorders.size > 0) desktop?.suspend?.(recorders.size > 0)
    sync()
  }
  // A reloaded or crashed page has no recorder and no binds until it says so.
  const reset = () => { pageSuspended = false; config = cleanConfig({}); for (const t of tests.values()) t.finish(false); recorder('deck', false) }
  win.webContents.on('did-start-navigation', reset)
  win.webContents.on('render-process-gone', reset)
  win.once('closed', () => { stopping = true; bySpareKey = null; clearTimeout(batch?.timer); releaseHolds(); stopWorker(); asker?.close(); asker = null; closePortal() })

  return {
    handle, recorder,
    // The deck's keys as they work now (deckView), for the deck window.
    keyStates: () => view().deck,
    // Every view asks this when a key is set.
    conflictOf(value, except) {
      const taken = holder(value, except), bind = cleanBind(value)
      if (!bind) return taken
      recorded = {key: bind.type === 'mouse' ? 'm' + bind.button : 'k' + KEYCODES[bind.code], until: Date.now() + RECORDED_MS}
      // Set again after the desktop turned it down: it is asked again.
      const again = deckKeys().list.find(k => mine(k, except))?.id ?? (except?.open ? OPEN : null)
      const pid = !taken && again && bind.type === 'key' ? pidOf(again, bind) : ''
      // In the session that asked, it needs one without it first (retry).
      if (refused.has(pid) && (session?.has(pid) || asking)) queueMicrotask(() => retry(pid))
      else if (refused.delete(pid)) queueMicrotask(sync)
      return taken
    },
    // Called on disconnect (main.mjs leave): release first, then stop.
    leave() {
      releaseHolds()
      // The next connection tries the portal and the helper afresh.
      if (portalState === 'error') { portalState = 'closed'; portalError = '' }
      failures = 0; workerError = ''
      for (const pid of later) refused.delete(pid)
      later.clear()
      if (actionsRefused === 'failed') actionsRefused = ''
      setupAsked = false; cleanup = false
      sync()
    },
    sync,
  }
}
