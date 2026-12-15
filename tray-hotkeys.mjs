import {app, globalShortcut, ipcMain, Menu, nativeImage, Tray} from 'electron'
import {join} from 'node:path'

// System tray, minimize-to-tray, global Toggle Mute / Deafen / Away hotkeys
// and launch-on-login. Everything is off until the user turns it on in
// Settings → Account & App (soundstage.desktop.v1, written by the page only on
// a change): by default there is no Tray, no global shortcut, no login item
// change, and closing the window quits as before.
//
// The tray menu and the hotkeys never act on the session directly: they ask
// the page to press the same Mute, Deafen, Away and Disconnect controls a
// user would, so mute safety, lost-microphone and deafen guards and chimes
// all apply. Hotkeys are registered only while connected.
// The app icon: in app.asar (build.files) and, for Linux packages, also the
// resources/icon.png the window icon uses (the Linux build leaves it out of app.asar).
const ICONS = [join(import.meta.dirname, 'assets/icon.png'), ...(app.isPackaged ? [join(process.resourcesPath, 'icon.png')] : [])]
export const ACTIONS = ['mute', 'deafen', 'away']
const NAMES = {mute: 'Global Toggle Mute', deafen: 'Global Toggle Deafen', away: 'Global Toggle Away'}
const MODIFIERS = ['CommandOrControl', 'Control', 'Alt', 'Shift', 'Super']
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/
const FKEY = /^F(?:[1-9]|1\d|2[0-4])$/
// System-wide grabs of these would break copy/paste, undo, closing windows or
// locking the screen in every other app.
const RESERVED = new Set(['Control+A', 'Control+C', 'Control+V', 'Control+X', 'Control+Y', 'Control+Z', 'Alt+F4', 'Super+L'])
export const IN_USE = 'Shortcut already in use by another app.'
export const LOGIN_UNAVAILABLE = 'Available in installed Windows builds'
// Key autorepeat while a combination is held fires the shortcut again.
const REPEAT_MS = 350
// Totals for this process (read by scripts/smoke.cjs): trays created and
// shortcut registrations attempted, plus what exists right now.
const totals = {traysCreated: 0, registerCalls: 0, trays: 0, shortcuts: 0, loginChanges: 0}
export const activity = () => ({...totals})

// One spelling per combination: Control for CommandOrControl (Windows/Linux),
// modifiers in a fixed order. '' when not a usable accelerator.
export function canonical(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return ''
  const parts = value.split('+'), key = parts.pop()
  if (!KEY.test(key) || parts.length > 3 || new Set(parts).size !== parts.length || !parts.every(p => MODIFIERS.includes(p))) return ''
  const mods = new Set(parts.map(p => p === 'CommandOrControl' ? 'Control' : p))
  if (mods.size !== parts.length) return ''
  return [...['Control', 'Alt', 'Shift', 'Super'].filter(m => mods.has(m)), key].join('+')
}
// A global hotkey: '' (unset), Ctrl/Alt/Super (+ optional Shift) with a
// letter, digit or F-key, or an F-key alone or with Shift. Bare letters,
// Shift+letter and reserved system combinations are refused.
export function globalHotkey(value) {
  if (value === '') return ''
  const c = canonical(value)
  if (!c) return
  const parts = c.split('+'), key = parts.pop()
  if (!FKEY.test(key) && !parts.some(p => p !== 'Shift')) return
  if (RESERVED.has(c)) return
  return value
}
export function hotkeyLabel(value) {
  return canonical(value).replace('Control', 'Ctrl').replace('Super', process.platform === 'win32' ? 'Win' : 'Super')
}
const flag = v => v === true
// Same fields and defaults as ui/tray-hotkeys.js (soundstage.desktop.v1).
export function cleanConfig(value) {
  const v = value && typeof value === 'object' ? value : {}
  const keys = v.hotkeys && typeof v.hotkeys === 'object' ? v.hotkeys : {}
  return {
    tray: flag(v.tray), minimizeToTray: flag(v.minimizeToTray), launchOnLogin: flag(v.launchOnLogin),
    globalHotkeys: flag(v.globalHotkeys),
    hotkeys: Object.fromEntries(ACTIONS.map(a => [a, globalHotkey(keys[a]) ?? ''])),
  }
}
const cleanStatus = v => v && typeof v === 'object' && v.connected === true
  ? {connected: true, muted: v.muted === true, deaf: v.deaf === true, away: v.away === true, micLocked: v.micLocked === true, busy: v.busy === true}
  : {connected: false}

export function installTrayHotkeys({win, trusted, isLive, overlayHotkey = () => '', quit}) {
  // suspended: a shortcut recorder is open in the page, so every key must
  // reach it instead of toggling mute or deafen.
  let config = cleanConfig({}), status = cleanStatus(null), tray = null, quitting = false, suspended = false
  const registered = new Map(), failed = new Map(), last = new Map()
  // Wayland: hotkeys.mjs carries these shortcuts on its GlobalShortcuts
  // portal session (Electron's globalShortcut does not reach a Wayland
  // compositor). It gets the same validated accelerators and reports each
  // one's state; presses come back through press().
  let delegate = null
  const delegated = () => !!delegate?.active()
  // Installed Windows builds only: not source runs, not the portable build
  // (it runs from a temporary folder), not Linux.
  const loginSupported = process.platform === 'win32' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE
  const loginEnabled = () => {
    if (!loginSupported) return false
    try { return app.getLoginItemSettings().openAtLogin === true } catch { return false }
  }
  const page = () => !win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents
  const connected = () => isLive() && status.connected
  const wantTray = () => config.tray || config.minimizeToTray

  function view() {
    const hotkeys = {}
    for (const action of ACTIONS) {
      const value = config.hotkeys[action]
      const portal = value && delegated() && !failed.has(action) && config.globalHotkeys && !(suspended && isLive()) ? delegate.state(action) : null
      hotkeys[action] = {
        value, label: value ? hotkeyLabel(value) : '',
        state: !value ? 'unset' : portal ? portal.state : registered.has(action) ? 'active' : failed.has(action) ? 'error' : !config.globalHotkeys ? 'off' : suspended && isLive() ? 'paused' : 'waiting',
        error: portal ? portal.error : failed.get(action) ?? '',
      }
    }
    return {platform: process.platform, tray: !!tray, minimizeToTray: config.minimizeToTray && !!tray, globalHotkeys: config.globalHotkeys, live: isLive(), hotkeys,
      login: {supported: loginSupported, enabled: loginEnabled(), note: loginSupported ? '' : LOGIN_UNAVAILABLE},
      shortcuts: delegated() ? ACTIONS.filter(a => hotkeys[a].state === 'active').length : registered.size}
  }
  // Pushes only a changed view: the page asks for it on every load.
  let pushed = ''
  function notify() {
    const contents = page(), next = view(), key = JSON.stringify(next)
    if (!contents || key === pushed) return
    pushed = key
    contents.send('desktop-event', {status: next})
  }
  const reply = () => { const next = view(); pushed = JSON.stringify(next); return next }
  // The page presses its own control; nothing happens unless it is loaded and live.
  function act(action) {
    const contents = page()
    if (!contents || !isLive()) return
    contents.send('desktop-event', {action})
  }

  // ---------- tray ----------
  function image() {
    const source = ICONS.map(file => nativeImage.createFromPath(file)).find(image => !image.isEmpty()) ?? nativeImage.createEmpty()
    if (source.isEmpty()) return source
    const base = process.platform === 'win32' ? 16 : 24, icon = nativeImage.createEmpty()
    for (const scaleFactor of [1, 1.25, 1.5, 2]) {
      const size = Math.round(base * scaleFactor)
      icon.addRepresentation({scaleFactor, buffer: source.resize({width: size, height: size, quality: 'best'}).toPNG()})
    }
    return icon
  }
  function tooltip() {
    if (!connected()) return 'Soundstage'
    const voice = status.deaf ? 'Soundstage · Deafened' : status.muted ? 'Soundstage · Muted' : 'Soundstage · Connected'
    return status.away ? `${voice} · Away` : voice
  }
  function menu() {
    const shown = !win.isDestroyed() && win.isVisible() && !win.isMinimized()
    const items = [{id: 'window', label: shown ? 'Hide Soundstage' : 'Open Soundstage', click: () => shown ? hide() : restore()}]
    if (connected()) {
      items.push({type: 'separator'},
        {id: 'mute', label: status.muted ? 'Unmute microphone' : 'Mute microphone', enabled: !status.deaf && !status.micLocked, click: () => act('mute')},
        {id: 'deafen', label: status.deaf ? 'Undeafen' : 'Deafen', enabled: !status.busy, click: () => act('deafen')},
        {id: 'away', label: status.away ? 'Toggle Away (now Away)' : 'Toggle Away', click: () => act('away')},
        {id: 'disconnect', label: 'Disconnect', click: () => act('disconnect')})
    }
    items.push({type: 'separator'}, {id: 'quit', label: 'Quit Soundstage', click: () => void exit()})
    return Menu.buildFromTemplate(items)
  }
  let menuKey = ''
  function refresh() {
    if (!tray) return
    const tip = tooltip(), shown = !win.isDestroyed() && win.isVisible() && !win.isMinimized()
    const key = JSON.stringify([tip, shown, connected() && status])
    if (key === menuKey) return
    menuKey = key
    tray.setToolTip(tip)
    tray.setContextMenu(menu())
  }
  function restore() {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    refresh()
  }
  function hide() {
    if (win.isDestroyed() || !tray) return
    win.hide()
    refresh()
  }
  function openTray() {
    if (tray || win.isDestroyed()) return
    tray = new Tray(image())
    totals.traysCreated++; totals.trays = 1
    menuKey = ''
    // Windows: left click; Linux StatusNotifier hosts: Activate.
    tray.on('click', restore)
    tray.on('double-click', restore)
    refresh()
  }
  function closeTray() {
    const t = tray
    tray = null
    totals.trays = 0
    menuKey = ''
    if (t && !t.isDestroyed()) t.destroy()
    // Never leave a hidden window without a way back.
    if (!quitting && !win.isDestroyed() && !win.isVisible()) restore()
  }

  // ---------- global hotkeys ----------
  function unregister(action) {
    const accelerator = registered.get(action)
    if (accelerator) globalShortcut.unregister(accelerator)
    registered.delete(action)
    totals.shortcuts = registered.size
  }
  function syncHotkeys() {
    const wanted = new Map()
    failed.clear()
    if (config.globalHotkeys && isLive() && !suspended) {
      const overlay = canonical(overlayHotkey() ?? ''), seen = new Map()
      for (const action of ACTIONS) {
        const value = config.hotkeys[action], key = canonical(value)
        if (!key) continue
        if (key === overlay) failed.set(action, 'Already used by the overlay lock hotkey.')
        else if (seen.has(key)) failed.set(action, `Already used by ${NAMES[seen.get(key)]}.`)
        else { seen.set(key, action); wanted.set(action, value) }
      }
    }
    // The hold-key engine always hears what is wanted (its own conflict
    // checks); on Wayland it also carries these shortcuts instead of us.
    delegate?.want(Object.fromEntries(wanted), {suspended})
    if (delegated()) {
      for (const action of ACTIONS) unregister(action)
      return
    }
    for (const action of ACTIONS) if (registered.has(action) && registered.get(action) !== wanted.get(action)) unregister(action)
    for (const [action, accelerator] of wanted) {
      if (registered.has(action)) continue
      totals.registerCalls++
      try {
        if (globalShortcut.register(accelerator, () => press(action))) registered.set(action, accelerator)
        else failed.set(action, IN_USE)
      } catch { failed.set(action, 'This shortcut cannot be used. Choose a different one.') }
    }
    totals.shortcuts = registered.size
  }
  function releaseAll() {
    for (const action of ACTIONS) unregister(action)
  }
  // One shortcut press (globalShortcut, or the portal / input hook via
  // hotkeys.mjs): repeats within REPEAT_MS are one press.
  function press(action) {
    if (!ACTIONS.includes(action)) return
    const now = Date.now()
    if (now - (last.get(action) ?? 0) < REPEAT_MS) return
    last.set(action, now)
    act(action)
  }

  function sync(push = true) {
    if (quitting) return
    if (wantTray()) openTray(); else closeTray()
    syncHotkeys()
    refresh()
    if (push) notify()
  }
  async function exit() {
    quitting = true
    releaseAll()
    await quit()
  }

  // Closing the window hides it to the tray while Minimize to tray is on
  // (and the tray exists). Returns true when the close was turned into a hide.
  function intercept(event) {
    if (quitting || !config.minimizeToTray || !tray || win.isDestroyed()) return false
    event.preventDefault()
    hide()
    return true
  }

  ipcMain.handle('desktop', (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    if (op === 'config') {
      config = cleanConfig(arg)
      sync(false)
      return reply()
    }
    if (op === 'login') {
      if (!loginSupported) return reply()
      const openAtLogin = arg === true
      try {
        if (loginEnabled() !== openAtLogin) { totals.loginChanges++; app.setLoginItemSettings({openAtLogin, path: process.execPath}) }
      } catch { return {...reply(), error: 'Windows did not accept the startup setting.'} }
      return reply()
    }
    if (op === 'suspend') {
      suspended = arg === true
      sync(false)
      return reply()
    }
    if (op === 'state') return reply()
    return {error: 'Invalid request'}
  })
  // Live voice state from the page, for the tray tooltip and menu labels.
  ipcMain.on('desktop-status', (e, value) => {
    if (!trusted(e)) return
    status = cleanStatus(value)
    refresh()
  })

  for (const name of ['show', 'hide', 'minimize', 'restore']) win.on(name, refresh)
  // A crash or hang prompt must be visible even when the window was hidden.
  // A reloaded or crashed page has no recorder open any more.
  win.webContents.on('render-process-gone', () => { status = cleanStatus(null); suspended = false; if (tray && !win.isDestroyed() && !win.isVisible()) restore() })
  win.on('unresponsive', () => { if (tray && !win.isVisible()) restore() })
  win.webContents.on('did-start-navigation', () => { status = cleanStatus(null); suspended = false; refresh() })
  // Windows log-off / shutdown must never be blocked by a hidden window.
  for (const name of ['query-session-end', 'session-end']) win.on(name, () => { quitting = true })
  app.on('before-quit', () => { quitting = true })
  app.once('will-quit', () => { quitting = true; releaseAll(); closeTray() })
  win.once('closed', () => { releaseAll(); closeTray() })

  // d: {active(), want(accelerators, {suspended}), state(action)}. Returns a
  // function the engine calls when a delegated shortcut's state changed.
  function setDelegate(d) {
    delegate = d && typeof d.active === 'function' && typeof d.want === 'function' && typeof d.state === 'function' ? d : null
    sync(false)
    return () => notify()
  }
  return {sync, intercept, delegate: setDelegate, press}
}
