import {powerMonitor, utilityProcess} from 'electron'
import {join} from 'node:path'
import {createPortalShortcuts, portalTrigger} from './portal-shortcuts.mjs'

// Global hold keys: push to talk / whisper while another app has focus,
// keyboard keys and Mouse 3/4/5, plus press actions for Clip That and the
// soundboard (and Mute/Deafen/Away on Wayland, for tray-hotkeys.mjs).
//
//   Windows, Linux X11: input-hook-worker.mjs in a utility process
//     ("Soundstage Input", uiohook). It runs only while connected, with
//     global keys on, at least one bind, no shortcut recorder open and the
//     screen unlocked; it is killed as soon as any of that ends.
//   Linux Wayland: the GlobalShortcuts portal (portal-shortcuts.mjs). The
//     compositor confirms triggers in its own dialog and sends press and
//     release. Keyboard only; mouse buttons need the optional XWayland hook
//     (X11/Proton games in focus only).
//
// The page gets {action, down} for bound actions only (plus forced:true on
// a release the engine made itself: worker gone, lock, suspend, recorder,
// disconnect), and status views without key codes. Every hold that was
// delivered down gets its release. Nothing runs on a fresh profile.
// ws1..ws8: named whisper sets (ui/whisper-sets.js). The page says which set
// a slot is on this server; the desktop and the hook only know the slot.
export const SETS = Array.from({length: 8}, (_, i) => 'ws' + (i + 1))
export const HOLDS = ['ptt', 'ptw', ...SETS]
export const SLOTS = Array.from({length: 24}, (_, i) => 'sb' + (i + 1))
export const PRESSES = ['clip', 'clipKeep', 'sbStop', 'mute', 'deafen', 'away', 'aiToggle', 'recToggle', 'recPause', ...SLOTS]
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
const NAMES = {ptt: 'Push to talk', ptw: 'Push to whisper', clip: 'Clip That', clipKeep: 'Keep the last clip off chat', sbStop: 'Stop all sounds', mute: 'Toggle mute', deafen: 'Toggle deafen', away: 'Toggle away', aiToggle: 'Pause/Play my AI agents', recToggle: 'Start or stop recording', recPause: 'Pause or resume recording'}
const nameOf = action => NAMES[action] ?? (SETS.includes(action) ? 'Whisper set ' : 'Soundboard slot ') + action.slice(2)
// Stable portal ids: binding never changes the set (sb1..sb12 only, to keep
// the desktop's dialog short).
const PORTAL_IDS = ['ptt', 'ptw', 'clip', 'clipKeep', 'sbStop', 'mute', 'deafen', 'away', 'aiToggle', 'recToggle', 'recPause', ...SLOTS.slice(0, 12), ...SETS]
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
  NumLock: 0x45, ScrollLock: 0x46, PrintScreen: 0xe37,
})
const MODS = ['ctrl', 'alt', 'shift', 'meta']
const FAMILY = {ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt', ShiftLeft: 'shift', ShiftRight: 'shift', MetaLeft: 'meta', MetaRight: 'meta'}
// Keys that type text (or move focus) in every app.
const typing = code => /^(Key[A-Z]|Digit\d|Numpad\d)$/.test(code) || ['Space', 'Enter', 'Tab', 'Backspace', 'Semicolon', 'Equal', 'Comma', 'Minus', 'Period', 'Slash', 'Backquote', 'BracketLeft', 'Backslash', 'BracketRight', 'Quote'].includes(code)
// Same reserved system combinations as tray-hotkeys.mjs (as code + mods).
const RESERVED = new Set(['ctrl+KeyA', 'ctrl+KeyC', 'ctrl+KeyV', 'ctrl+KeyX', 'ctrl+KeyY', 'ctrl+KeyZ', 'alt+F4', 'meta+KeyL', 'Escape'])
const SIDE = {Left: 'Left ', Right: 'Right '}
function keyLabel(code) {
  const m = /^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(code)
  if (m) return SIDE[m[2]] + {Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: process.platform === 'win32' ? 'Win' : 'Super'}[m[1]]
  return code.replace(/^(Key|Digit)/, '').replace(/^Arrow(.+)/, '$1 Arrow').replace(/^Numpad(.+)/, 'Numpad $1')
}
export function bindLabel(bind) {
  if (!bind) return ''
  if (bind.type === 'mouse') return {3: 'Middle mouse button', 4: 'Mouse 4 (back)', 5: 'Mouse 5 (forward)'}[bind.button]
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
export function cleanConfig(value) {
  const v = value && typeof value === 'object' ? value : {}, binds = v.binds && typeof v.binds === 'object' ? v.binds : {}
  return {global: flag(v.global), xwaylandMouse: flag(v.xwaylandMouse), portalSetup: flag(v.portalSetup),
    binds: Object.fromEntries(ACTIONS.map(a => [a, cleanBind(Object.hasOwn(binds, a) ? binds[a] : null)]))}
}
const physical = bind => bind.type === 'mouse' ? 'm' + bind.button : 'k' + bind.code
const combo = bind => bind.type === 'mouse' ? 'm' + bind.button : [...bind.mods, bind.code].join('+')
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

// deck: {keys():{on, open, keys}, press(id, down, forced)} for the Sound Deck
// (deck-hub.mjs): keys on sounds and squares, and the key that opens the deck.
export function installHotkeys({win, isLive, desktop = null, overlayHotkey = () => '', onPress = null, deck = null}) {
  const wayland = waylandSession()
  const supported = process.platform === 'win32' || process.platform === 'linux'
  let config = cleanConfig({}), pageSuspended = false, desktopSuspended = false, desktopChanged = () => {}, locked = false, stopping = false
  let worker = null, workerReady = false, workerKey = '', workerIds = new Set(), workerError = '', failures = 0, restartTimer = null
  let portal = null, portalState = 'closed', portalError = '', triggers = {}, needsSetup = false, bound = false, toggleHolds = false
  let desktopWanted = {}
  // Holds delivered down: action -> 'hook' | 'portal'.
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
  // Status pushes only on a change after install (the page asks on load).
  let pushed = null
  function notify() {
    if (pushed === null) return
    const next = view(), key = JSON.stringify(next)
    if (key === pushed) return
    pushed = key
    send({status: next})
    desktopChanged()
  }
  // A shortcut recorder is open (reported by the page, or by tray-hotkeys
  // for its own recorders): every key must reach it, and nothing stays held.
  const recorderOpen = () => pageSuspended || desktopSuspended
  function edge(action, down, source, forced = false) {
    const test = tests.get(action)
    // A press action's test ends at the press; a hold's at its release.
    if (test && !forced) { if (down) { test.down ??= Date.now(); if (!HOLDS.includes(action)) test.finish(true) } else if (test.down) test.finish(true) }
    if (HOLDS.includes(action)) {
      if (down) {
        if (held.has(action) || recorderOpen() || locked || !isLive()) return
        held.set(action, source)
        lockWatch()
        send({action, down: true})
      } else {
        if (held.get(action) !== source && !(forced && held.has(action))) return
        held.delete(action)
        send(forced ? {action, down: false, forced: true} : {action, down: false})
      }
      return
    }
    if (!down || recorderOpen() || locked || !isLive()) return
    if (DESKTOP.includes(action)) desktop?.press(action)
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
  // Validated binds per backend, plus per-action errors.
  function plan() {
    const errors = {}, hook = [], keys = {}
    if (!config.global) return {errors, hook, keys}
    const seen = new Map(), overlay = acceleratorBind(String(overlayHotkey() ?? '').replace('CommandOrControl', 'Control'))
    const taken = new Map(Object.entries(desktopWanted).map(([a, acc]) => [acceleratorBind(acc), a]).filter(([b]) => b).map(([b, a]) => [combo(b), a]))
    for (const action of ACTIONS) {
      const bind = config.binds[action]
      if (!bind) continue
      const hold = HOLDS.includes(action)
      if (bind.type === 'key') {
        const c = combo(bind), hasMod = bind.mods.some(m => m !== 'shift')
        if (RESERVED.has(c)) { errors[action] = 'Reserved by your system or other apps. Choose another key.'; continue }
        if (!hold && typing(bind.code) && !hasMod) { errors[action] = 'Would block typing in other apps. Add Ctrl, Alt or Super, or use an F-key or mouse button.'; continue }
        if (overlay && combo(overlay) === c) { errors[action] = 'Already used by the overlay lock hotkey.'; continue }
        if (taken.has(c) && taken.get(c) !== action) { errors[action] = `Already used by ${nameOf(taken.get(c))} (Desktop & Hotkeys).`; continue }
      }
      // One action per physical key or button: a hold matches with extra modifiers.
      const p = physical(bind)
      if (seen.has(p)) { errors[action] = `Already used by ${nameOf(seen.get(p))}.`; continue }
      seen.set(p, action)
      if (wayland && bind.type === 'key') keys[action] = bind
      else if (wayland && !config.xwaylandMouse) errors[action] = 'Mouse buttons need “Also listen in X11/Proton games” on Wayland.'
      else hook.push({id: action, kind: bind.type, ...(bind.type === 'key' ? {code: KEYCODES[bind.code], mods: bind.mods} : {button: bind.button}), hold})
    }
    return {errors, hook, keys}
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
      // Only a bound action's edge, as the worker was told.
      if (typeof m?.id !== 'string' || typeof m.down !== 'boolean' || !workerIds.has(m.id)) return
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

  // ---------- Wayland portal ----------
  function portalShortcuts(keys) {
    return PORTAL_IDS.map(id => {
      const bind = keys[id] ?? (DESKTOP.includes(id) ? acceleratorBind(desktopWanted[id]) : null)
      return {id, description: `Soundstage: ${nameOf(id)}`, trigger: bind ? portalTrigger(bind.code, bind.mods) : ''}
    })
  }
  async function openPortal() {
    const p = portal = createPortalShortcuts({appId: APP_ID,
      onEdge: (id, down, {forced}) => {
        if (p !== portal) return
        // The session may stay open for the tray's Mute/Deafen/Away while
        // global hold keys are off: then only those act (releases always pass).
        if (down && !forced && !config.global && !DESKTOP.includes(id)) return
        // A desktop that never sends Deactivated: holds toggle (after a test).
        if (toggleHolds && HOLDS.includes(id) && !forced) { if (down) edge(id, !held.has(id), 'portal'); return }
        edge(id, down, 'portal', !!forced)
      },
      onChanged: list => { if (p === portal) { triggers = list; notify() } },
      onClosed: reason => {
        totals.portalOpen = Math.max(0, totals.portalOpen - 1)
        if (p !== portal) return
        portal = null; bound = false
        releaseHolds('portal')
        if (reason !== 'closed') { portalState = 'error'; portalError = reason === 'bus' ? 'The desktop session bus went away.' : 'The desktop portal stopped.' }
        else portalState = 'closed'
        notify()
      }})
    portalState = 'opening'; portalError = ''
    totals.portalSessions++; totals.portalOpen++
    try {
      await p.open()
      if (p !== portal) return
      portalState = 'open'
      // Confirmed once before: bind again quietly (the desktop keeps the triggers).
      // Keys as they are now: a whisper set's arrive just after connecting.
      if (config.portalSetup) await bindPortal(plan().keys)
      else needsSetup = true
    } catch (e) {
      if (p !== portal) return
      portalState = 'error'
      portalError = e?.code === 'NoBus' || e?.code === 'NoPortal' || e?.code === 'Unsupported' ? 'Global shortcuts aren’t offered by this desktop. In-app keys keep working.' : 'The desktop portal did not accept Soundstage’s shortcuts.'
      p.close()
    }
    notify()
  }
  // One BindShortcuts per session (a portal rule); callers share it. The
  // stable id set never changes, so a settings change never rebinds: the
  // desktop keeps the triggers, and config only decides which ids act.
  let binding = null
  function bindPortal(keys) {
    const p = portal
    if (!p || portalState !== 'open') return Promise.resolve({error: portalError || 'Global shortcuts aren’t available right now.'})
    if (binding?.portal === p) return binding.result
    const result = (async () => {
      try {
        const r = await p.bind(portalShortcuts(keys))
        if (p !== portal) return {error: 'Cancelled'}
        triggers = r.triggers; bound = true; needsSetup = false; portalError = ''
        notify()
        return {value: {triggers: {...triggers}}}
      } catch (e) {
        if (p !== portal) return {error: 'Cancelled'}
        needsSetup = true
        portalError = e?.code === 'Cancelled' ? 'Shortcut setup was cancelled.' : 'The desktop did not confirm the shortcuts.'
        notify()
        return {error: portalError}
      }
    })()
    binding = {portal: p, result}
    return result
  }
  function closePortal() {
    const p = portal
    portal = null; portalState = 'closed'; needsSetup = false; bound = false; triggers = {}
    releaseHolds('portal')
    p?.close()
  }

  // ---------- lifecycle ----------
  function sync() {
    if (stopping) return
    const {hook, keys} = plan(), live = isLive() && supported
    // Hook: Windows, X11, or XWayland mouse buttons on Wayland.
    const wantHook = live && hook.length > 0 && !recorderOpen() && !locked && failures < 3
    const key = JSON.stringify(hook)
    if (!wantHook) stopWorker()
    else if (!worker && !restartTimer) { workerKey = key; workerIds = new Set(hook.map(b => b.id)); startWorker(hook) }
    else if (worker && key !== workerKey) {
      // Actions no longer bound release first.
      for (const [action, from] of [...held]) if (from === 'hook' && !hook.some(b => b.id === action)) edge(action, false, from, true)
      workerKey = key; workerIds = new Set(hook.map(b => b.id))
      worker.postMessage({op: 'bind', binds: hook})
    }
    // Portal: Wayland, while connected and something wants it.
    const wantPortal = live && wayland && (Object.keys(keys).length > 0 || DESKTOP.some(a => desktopWanted[a]))
    if (!wantPortal) { if (portal) closePortal() }
    else if (!portal && portalState !== 'error') void openPortal()
    // Suspended or locked: no new presses, and nothing stays held.
    if (recorderOpen() || locked) releaseHolds()
    notify()
  }

  function view() {
    const {errors, keys} = plan(), live = isLive()
    const binds = {}
    for (const action of ACTIONS) {
      const bind = config.binds[action]
      if (!bind && !(wayland && DESKTOP.includes(action) && desktopWanted[action])) continue
      const portalBound = wayland && (keys[action] || (DESKTOP.includes(action) && desktopWanted[action]))
      let state
      if (!supported) state = 'unsupported'
      else if (!config.global && !(portalBound && DESKTOP.includes(action))) state = 'off'
      else if (errors[action]) state = 'error'
      else if (!live) state = 'waiting'
      else if (recorderOpen() || locked) state = 'paused'
      else if (portalBound) state = portalState === 'open' && bound ? 'active' : portalState === 'error' ? 'error' : 'waiting'
      else state = workerError ? 'error' : workerReady ? 'active' : 'waiting'
      const error = errors[action] ?? (state === 'error' ? (portalBound ? portalError : workerError) : '')
      binds[action] = {state, label: bind ? bindLabel(bind) : desktopWanted[action] ?? '', error,
        ...(portalBound && triggers[action] ? {trigger: triggers[action]} : {}),
        ...(bind?.type === 'key' && HOLDS.includes(action) && typing(bind.code) && !bind.mods.some(m => m !== 'shift') ? {note: 'This key also types in other apps while you hold it.'} : {})}
    }
    const notes = []
    if (wayland) notes.push('On Wayland your desktop confirms keyboard shortcuts in its own dialog. Mouse buttons work only in X11/Proton games, with “Also listen in X11/Proton games” on.')
    if (process.platform === 'win32') notes.push('Games running as administrator hide their input from Soundstage unless Soundstage runs as administrator too.')
    return {backend: !supported ? 'none' : wayland ? 'portal' : 'hook', live: !!worker && workerReady || portalState === 'open' && bound, wayland,
      binds, portal: wayland ? {state: portalState, needsSetup, error: portalError, triggers: {...triggers}, toggle: toggleHolds} : null, notes}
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
      if (portalState === 'open' && bound) return {state: 'active', error: ''}
      if (portalState === 'error') return {state: 'error', error: portalError}
      if (portalState === 'open' && needsSetup) return {state: 'error', error: 'Confirm Soundstage’s shortcuts in your desktop’s dialog: turn Global hotkeys off and on again to show it.'}
      return {state: 'waiting', error: ''}
    },
  }
  desktopChanged = desktop?.delegate(delegate) ?? (() => {})
  pushed = JSON.stringify(view())

  // ---------- page requests ----------
  async function handle(_e, op, arg) {
    if (op === 'status') return view()
    if (op === 'config') { config = cleanConfig(arg); failures = 0; workerError = ''; if (portalState === 'error') portalState = 'closed'; sync(); return view() }
    if (op === 'suspend') { pageSuspended = arg === true; sync(); return view() }
    if (op === 'portal-setup') {
      if (!wayland) return {error: 'System shortcut setup is only needed on Wayland.'}
      if (!isLive()) return {error: 'Connect to a server first.'}
      // A retry after a cancelled dialog needs a new session (one bind each).
      if (portal?.attempted && needsSetup) closePortal()
      // The session may still be opening (Global hotkeys was just turned on).
      if (!portal) sync()
      for (let i = 0; i < 50 && portal && portalState === 'opening'; i++) await new Promise(r => setTimeout(r, 100))
      if (!portal || portalState !== 'open') return {error: portalError || 'Global shortcuts aren’t offered by this desktop. In-app keys keep working.'}
      // Shares a bind already running or done in this session.
      return bindPortal(plan().keys)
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
  // A reloaded or crashed page has no recorder and no binds until it says so.
  const reset = () => { pageSuspended = false; config = cleanConfig({}); for (const t of tests.values()) t.finish(false); sync() }
  win.webContents.on('did-start-navigation', reset)
  win.webContents.on('render-process-gone', reset)
  win.once('closed', () => { stopping = true; releaseHolds(); stopWorker(); closePortal() })

  return {
    handle,
    // Who holds this key: null | {kind, id?, name?}. except: {sound} | {pad} | {open} | {action}.
    conflictOf() { return null },
    // A key recorder opened or closed in a deck view (source names it).
    recorder() {},
    // Called on disconnect (main.mjs leave): release first, then stop.
    leave() {
      releaseHolds()
      // The next connection tries the portal and the helper afresh.
      if (portalState === 'error') { portalState = 'closed'; portalError = '' }
      failures = 0; workerError = ''
      sync()
    },
    sync,
  }
}
