import {app, globalShortcut, ipcMain, Menu, nativeImage, Notification, Tray} from 'electron'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import {homedir} from 'node:os'
import {dirname, isAbsolute, join} from 'node:path'
import {installMode} from './updater.mjs'

// Settings → Behavior and the global Toggle Mute / Deafen / Away keys:
// system tray, what closing the window does, the quit confirmation, the OS
// startup entry and the first-run launch facts. One default is on: an
// installed copy (Windows Setup, .deb, AppImage) opens with its window when
// you sign in, set once per profile (settleStartupDefault). Everything else
// is off until the user turns it on (soundstage.desktop.v1, written by the
// page only on a change): by default there is no Tray, no global shortcut,
// no notification, and closing the window quits.
//
// The tray menu and the hotkeys never act on the session directly: they ask
// the page to press the same Mute, Deafen, Away and Disconnect controls a
// user would, so mute safety, lost-microphone and deafen guards and chimes
// all apply. Hotkeys are registered only while connected.
// The app icon: in app.asar (build.files) and, for Linux packages, also the
// resources/icon.png the window icon uses (the Linux build leaves it out of app.asar).
const ICONS = [join(import.meta.dirname, 'assets/icon.png'), ...(app.isPackaged ? [join(process.resourcesPath, 'icon.png')] : [])]
export const ACTIONS = ['mute', 'deafen', 'away']
const NAMES = {mute: 'Toggle mute', deafen: 'Toggle deafen', away: 'Toggle Away'}
const MODIFIERS = ['CommandOrControl', 'Control', 'Alt', 'Shift', 'Super']
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/
const FKEY = /^F(?:[1-9]|1\d|2[0-4])$/
// System-wide grabs of these would break copy/paste, undo, closing windows or
// locking the screen in every other app.
const RESERVED = new Set(['Control+A', 'Control+C', 'Control+V', 'Control+X', 'Control+Y', 'Control+Z', 'Alt+F4', 'Super+L'])
export const IN_USE = 'Shortcut already in use by another app.'
// Key autorepeat while a combination is held fires the shortcut again.
const REPEAT_MS = 350
// A key Test listens this long (Settings → Keybinds).
const TEST_MS = 10000
// The page has this long to list what is live before a close quits anyway.
export const QUIT_ASK_MS = 1500
// A --background launch waits this long for the page's settings, then shows
// the window minimized rather than leaving it hidden without a tray.
const BACKGROUND_WAIT_MS = 10000
export const STARTUP = ['off', 'open', 'background']
// Totals for this process (read by scripts/smoke.cjs): trays created and
// shortcut registrations attempted, plus what exists right now; OS startup
// changes (Windows login item, Linux autostart file) and notifications shown.
const totals = {traysCreated: 0, registerCalls: 0, trays: 0, shortcuts: 0, loginChanges: 0, autostartWrites: 0, notifications: 0, startupDefaults: 0}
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
// Older profiles: minimizeToTray became closeTo 'tray'.
export function cleanConfig(value) {
  const v = value && typeof value === 'object' ? value : {}
  const keys = v.hotkeys && typeof v.hotkeys === 'object' ? v.hotkeys : {}
  return {
    tray: flag(v.tray), closeTo: v.closeTo === 'tray' || v.closeTo === 'quit' ? v.closeTo : v.minimizeToTray === true ? 'tray' : 'quit',
    askBeforeQuit: v.askBeforeQuit !== false, trayHintShown: flag(v.trayHintShown),
    globalHotkeys: flag(v.globalHotkeys),
    hotkeys: Object.fromEntries(ACTIONS.map(a => [a, globalHotkey(keys[a]) ?? ''])),
  }
}
const cleanStatus = v => v && typeof v === 'object' && v.connected === true
  ? {connected: true, muted: v.muted === true, deaf: v.deaf === true, away: v.away === true, micLocked: v.micLocked === true, busy: v.busy === true}
  : {connected: false}

// ---------- OS startup entry ----------
// Linux (.deb and AppImage): one XDG autostart file, ours only.
export const AUTOSTART_NAME = 'soundstage-ts6.desktop'
export function autostartPath(env = process.env) {
  const base = typeof env.XDG_CONFIG_HOME === 'string' && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(env.HOME || homedir(), '.config')
  return join(base, 'autostart', AUTOSTART_NAME)
}
// One Exec argument, quoted per the Desktop Entry spec: inside quotes
// `"`, `` ` ``, `$` and `\` take a backslash, then the string-value escape
// doubles every backslash, and a literal `%` is `%%`. null when the path
// cannot be written into a desktop file at all (control characters).
export function execArgument(path) {
  if (typeof path !== 'string' || !path || /[\p{Cc}\u2028\u2029]/u.test(path)) return null
  return ('"' + path.replace(/["`$\\]/g, c => '\\' + c) + '"').replace(/\\/g, '\\\\').replace(/%/g, '%%')
}
export function autostartEntry(exec, background) {
  return ['[Desktop Entry]', 'Type=Application', 'Name=Soundstage', `Exec=${exec}${background ? ' --background' : ''}`,
    'Icon=soundstage-ts6', 'X-GNOME-Autostart-enabled=true', 'NoDisplay=false', 'Comment=Start Soundstage when you log in', ''].join('\n')
}
// Keys of the [Desktop Entry] group (first value wins, comments skipped).
function desktopKeys(text) {
  const keys = {}
  let group = ''
  for (const line of text.split(/\r?\n/)) {
    const g = /^\[(.+)\]\s*$/.exec(line)
    if (g) { group = g[1]; continue }
    const kv = group === 'Desktop Entry' && /^([A-Za-z0-9-]+)\s*=\s*(.*)$/.exec(line)
    if (kv && !(kv[1] in keys)) keys[kv[1]] = kv[2]
  }
  return keys
}
// What the autostart file says now: off, open or background, and whether
// the desktop's own startup settings turned it off (Hidden=true or
// X-GNOME-Autostart-enabled=false).
export function readAutostart(file = autostartPath()) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { return e?.code === 'ENOENT' ? {value: 'off'} : {value: 'off', unreadable: true} }
  const k = desktopKeys(text.slice(0, 65536))
  const value = /(?:^|\s)--background(?:\s|$)/.test(k.Exec ?? '') ? 'background' : 'open'
  const external = /^true$/i.test(k.Hidden ?? '') || /^false$/i.test(k['X-GNOME-Autostart-enabled'] ?? '')
  return external ? {value: 'off', external: true, was: value, exec: k.Exec ?? ''} : {value, exec: k.Exec ?? ''}
}
// Atomic 0644 write (temp file beside it, then rename) or delete. Never
// touches any other file in the folder.
export function writeAutostart(value, exec, file = autostartPath()) {
  if (value === 'off') {
    try { fs.unlinkSync(file); totals.autostartWrites++ } catch (e) { if (e?.code !== 'ENOENT') throw e }
    return
  }
  const dir = dirname(file)
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const tmp = join(dir, `.${AUTOSTART_NAME}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  const fd = fs.openSync(tmp, 'wx', 0o644)
  try {
    fs.fchmodSync(fd, 0o644)
    fs.writeSync(fd, autostartEntry(exec, value === 'background'))
    fs.fsyncSync(fd)
  } catch (e) { fs.closeSync(fd); try { fs.unlinkSync(tmp) } catch { /* gone */ } throw e }
  fs.closeSync(fd)
  try { fs.renameSync(tmp, file) } catch (e) { try { fs.unlinkSync(tmp) } catch { /* gone */ } throw e }
  totals.autostartWrites++
}

// Windows (installed build): the HKCU Run value named Soundstage. Windows
// matches entries by path AND arguments, so every one of ours (including an
// older unnamed one) is removed before the new one is written.
const RUN_NAME = 'Soundstage'
export function windowsStartup(login = app, exe = process.execPath) {
  const ours = () => {
    const settings = login.getLoginItemSettings({path: exe, args: []}) ?? {}
    const items = Array.isArray(settings.launchItems) ? settings.launchItems.filter(i => i && i.scope !== 'machine' && typeof i.path === 'string' && i.path.toLowerCase() === exe.toLowerCase()) : []
    // No launch item list: an entry for this executable without arguments.
    if (!Array.isArray(settings.launchItems) && settings.openAtLogin) items.push({name: undefined, path: exe, args: [], enabled: settings.executableWillLaunchAtLogin !== false})
    return {settings, items}
  }
  function read() {
    const {settings, items} = ours()
    const item = items.find(i => i.name === RUN_NAME) ?? items[0]
    if (!item) return {value: 'off'}
    const value = (item.args ?? []).includes('--background') ? 'background' : 'open'
    return item.enabled === false || settings.executableWillLaunchAtLogin === false ? {value: 'off', external: true, was: value} : {value}
  }
  function write(value) {
    const before = ours().items
    const add = v => login.setLoginItemSettings({openAtLogin: true, path: exe, args: v === 'background' ? ['--background'] : [], name: RUN_NAME, enabled: true})
    try {
      for (const i of before) { totals.loginChanges++; login.setLoginItemSettings({openAtLogin: false, path: exe, args: i.args ?? [], ...(i.name ? {name: i.name} : {})}) }
      if (value !== 'off') { totals.loginChanges++; add(value) }
      const now = read()
      if (now.value !== value || now.external) throw Error('not applied')
    } catch (e) {
      // Put back what was there: "Nothing changed."
      try {
        for (const i of ours().items) login.setLoginItemSettings({openAtLogin: false, path: exe, args: i.args ?? [], ...(i.name ? {name: i.name} : {})})
        for (const i of before) login.setLoginItemSettings({openAtLogin: true, path: exe, args: i.args ?? [], ...(i.name ? {name: i.name} : {}), enabled: i.enabled !== false})
      } catch { /* best effort */ }
      throw e
    }
  }
  return {read, write}
}

// What this copy can do: nsis (Windows installed), deb, appimage; portable,
// unsupported and source builds get an honest note instead. "deb" is only
// the installed package (/usr/bin/soundstage-ts6 runs this executable): an
// unpacked or extracted build has nothing a login could start.
export const DEB_LAUNCHER = '/usr/bin/soundstage-ts6'
function debInstalled(exe = process.execPath) {
  try { return fs.realpathSync(DEB_LAUNCHER) === fs.realpathSync(exe) } catch { return false }
}
function startupSupport(mode = installMode()) {
  if (mode === 'nsis') return {supported: true, os: 'windows'}
  if (mode === 'deb') return {supported: debInstalled(), os: 'linux'}
  if (mode === 'appimage') return {supported: !!linuxLauncher(mode), os: 'linux'}
  return {supported: false, os: process.platform === 'win32' ? 'windows' : 'linux'}
}

// Default ON (owner direction 2026-12-16): the first run of an installed
// copy adds an Open startup entry, once per profile. <userData>/startup.json
// records that the default is settled; from then on only the user's choice
// in Settings › Behavior changes the entry, so Stay closed or Open in the
// background survives restarts and upgrades. An entry that already exists,
// or one the desktop or Windows Startup apps turned off, is kept as it is.
// Nothing is written when the OS entry cannot be read (tried again next run).
export const STARTUP_DEFAULT = 'open'
export const STARTUP_MARKER = 'startup.json'
function readMarker(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && v.v === 1 ? v : null } catch { return null }
}
function writeMarker(file, settled) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({v: 1, settled}) + '\n', {mode: 0o600, flag: 'wx'})
    fs.renameSync(tmp, file)
  } catch { try { fs.unlinkSync(tmp) } catch { /* gone */ } }
}
export function settleStartupDefault({file, read, write}) {
  if (readMarker(file)) return 'settled'
  let now
  try { now = read() } catch { return 'unreadable' }
  if (!now || now.unreadable) return 'unreadable'
  if (now.value !== 'off' || now.external) { writeMarker(file, 'existing'); return 'existing' }
  try { write(STARTUP_DEFAULT) } catch { return 'refused' }
  totals.startupDefaults++
  writeMarker(file, 'default')
  return 'default'
}
function linuxLauncher(mode) {
  if (mode === 'deb') return '/usr/bin/soundstage-ts6'
  const image = process.env.APPIMAGE
  return mode === 'appimage' && typeof image === 'string' && isAbsolute(image) ? execArgument(image) : null
}

export function installTrayHotkeys({win, trusted, isLive, overlayHotkey = () => '', quit, launch = {}}) {
  // suspended: a shortcut recorder is open in the page, so every key must
  // reach it instead of toggling mute or deafen.
  let config = cleanConfig({}), configured = false, status = cleanStatus(null), tray = null, quitting = false, suspended = false
  const registered = new Map(), failed = new Map(), last = new Map()
  // Wayland: hotkeys.mjs carries these shortcuts on its GlobalShortcuts
  // portal session (Electron's globalShortcut does not reach a Wayland
  // compositor). It gets the same validated accelerators and reports each
  // one's state; presses come back through press().
  let delegate = null
  const delegated = () => !!delegate?.active()
  const page = () => !win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents
  const connected = () => isLive() && status.connected
  const wantTray = () => config.tray || config.closeTo === 'tray'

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
    return {platform: process.platform, tray: !!tray, closeTo: config.closeTo, closeToTray: config.closeTo === 'tray' && !!tray, globalHotkeys: config.globalHotkeys, live: isLive(), hotkeys,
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
    if (!quitting && !background && !win.isDestroyed() && !win.isVisible()) restore()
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
  // Keybinds › Test: a press of the action under test is reported to the
  // page instead of toggling anything.
  let testing = null
  function endTest(result) {
    const t = testing
    if (!t) return
    testing = null
    clearTimeout(t.timer)
    t.resolve(result)
  }
  // One shortcut press (globalShortcut, or the portal / input hook via
  // hotkeys.mjs): repeats within REPEAT_MS are one press.
  function press(action) {
    if (!ACTIONS.includes(action)) return
    const now = Date.now()
    if (now - (last.get(action) ?? 0) < REPEAT_MS) return
    last.set(action, now)
    if (testing?.action === action) return endTest({value: {action, pressed: true, label: hotkeyLabel(config.hotkeys[action]), ms: now - testing.at}})
    act(action)
  }

  // ---------- --background launch ----------
  // Created hidden (main.mjs). Once the page has sent its settings: with the
  // tray on it stays hidden; without one it shows minimized and inactive.
  let background = launch.background === true, backgroundTimer = null
  function settleBackground() {
    if (!background) return
    background = false
    clearTimeout(backgroundTimer)
    if (win.isDestroyed() || win.isVisible() || tray) { refresh(); return }
    win.showInactive()
    win.minimize()
  }
  if (background) backgroundTimer = setTimeout(settleBackground, BACKGROUND_WAIT_MS)
  // A launch the user can see (second instance, tray, crash prompt) ends it.
  win.on('show', () => { background = false; clearTimeout(backgroundTimer) })

  function sync(push = true) {
    if (quitting) return
    if (wantTray()) openTray(); else closeTray()
    syncHotkeys()
    refresh()
    if (push) notify()
  }
  async function exit() {
    quitting = true
    endTest({error: 'Soundstage is quitting.'})
    releaseAll()
    await quit()
  }

  // Closing the window keeps Soundstage running in the tray while that is
  // chosen (and the tray exists). The first time, a notification says where
  // it went (once per profile; the page stores that it was shown).
  function intercept(event) {
    if (quitting || config.closeTo !== 'tray' || !tray || win.isDestroyed()) return false
    event.preventDefault()
    hide()
    if (!config.trayHintShown) {
      let shown = false
      try {
        if (Notification.isSupported()) {
          new Notification({title: 'Soundstage is still running', silent: true,
            body: process.platform === 'win32' ? 'It’s in the tray by the clock. Right-click the icon to quit.' : 'Open it from the tray icon or your app menu. Quit from the tray menu.'}).show()
          shown = true
          totals.notifications++
        }
      } catch { /* unavailable: skip silently */ }
      if (shown) {
        config.trayHintShown = true
        page()?.send('desktop-event', {trayHintShown: true})
      }
    }
    return true
  }

  // ---------- quit confirmation (main.mjs win 'close') ----------
  // The page lists what is live; empty, or no answer within QUIT_ASK_MS,
  // quits. Otherwise the page's dialog answers Quit or Stay.
  let asking = null, askSeq = 0
  function askQuit() {
    // Closed again while the page's dialog should be open: show it again.
    if (asking?.answered) page()?.send('desktop-event', {quitAsk: {id: asking.id, again: true}})
    if (asking) return asking.promise
    const contents = page()
    if (!contents || contents.isCrashed()) return Promise.resolve(true)
    const id = ++askSeq
    let resolve
    const promise = new Promise(r => { resolve = r })
    const done = ok => { if (asking?.id !== id) return; clearTimeout(asking.timer); asking = null; resolve(ok) }
    asking = {id, promise, done, answered: false, timer: setTimeout(() => done(true), QUIT_ASK_MS)}
    contents.send('desktop-event', {quitAsk: {id}})
    return promise
  }
  const askBeforeQuit = () => config.askBeforeQuit

  // ---------- OS startup entry ----------
  const mode = installMode(), support = startupSupport(mode)
  const windows = support.os === 'windows' && support.supported ? windowsStartup() : null
  function startupView(extra = {}) {
    const base = {mode, supported: support.supported, os: support.os, appimage: mode === 'appimage', value: 'off', external: false}
    if (!support.supported) return {...base, ...extra}
    try {
      const now = windows ? windows.read() : readAutostart()
      return {...base, value: now.value, external: !!now.external, ...(now.unreadable ? {unreadable: true} : {}), ...extra}
    } catch { return {...base, unreadable: true, ...extra} }
  }
  function writeStartup(value) {
    if (windows) return windows.write(value)
    const exec = linuxLauncher(mode)
    if (value !== 'off' && !exec) throw Error('no launcher')
    writeAutostart(value, exec)
  }
  const marker = join(app.getPath('userData'), STARTUP_MARKER)
  function setStartup(value) {
    if (!support.supported) return startupView({error: 'unsupported'})
    if (!STARTUP.includes(value)) return startupView({error: 'invalid'})
    try { writeStartup(value) } catch { return startupView({error: 'refused'}) }
    // The user chose: the first-run default never applies after this.
    writeMarker(marker, 'user')
    return startupView()
  }
  // On by default for installed copies (see settleStartupDefault).
  if (support.supported) settleStartupDefault({file: marker, read: () => windows ? windows.read() : readAutostart(), write: writeStartup})

  // Launch facts for the page, true only on the first page load of this
  // process (never after a reload or crash recovery). Soundstage never
  // connects to a server on launch.
  let launched = false
  ipcMain.handle('desktop', (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    if (op === 'config') {
      config = cleanConfig(arg)
      sync(false)
      if (!configured) { configured = true; settleBackground() }
      return reply()
    }
    if (op === 'suspend') {
      suspended = arg === true
      sync(false)
      return reply()
    }
    if (op === 'state') return reply()
    if (op === 'launch') {
      const first = !launched
      launched = true
      return {first, invite: first && launch.invite === true, background: first && launch.background === true}
    }
    if (op === 'startup') return startupView()
    if (op === 'startup-set') return setStartup(arg)
    if (op === 'quit-answer' || op === 'quit' || op === 'quit-stay') {
      if (!asking || arg?.id !== asking.id) return {error: 'No quit is waiting.'}
      if (op === 'quit-answer') {
        if (!(Number.isInteger(arg.live) && arg.live > 0)) { asking.done(true); return {value: 'quit'} }
        // The user decides now; the 1.5 s guard covered only the answer.
        // A minimized window (closed from the taskbar) comes up to ask.
        clearTimeout(asking.timer); asking.answered = true
        if (!win.isDestroyed()) { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); win.focus() }
        return {value: 'ask'}
      }
      asking.done(op === 'quit')
      return {value: op}
    }
    if (op === 'test') {
      if (!ACTIONS.includes(arg)) return {error: 'Invalid request'}
      if (!config.hotkeys[arg]) return {error: 'Set a key for this action first.'}
      if (!config.globalHotkeys) return {error: 'Turn on Global keys first.'}
      if (!isLive()) return {error: 'Connect to a server to test global keys.'}
      const h = view().hotkeys[arg]
      if (h.state === 'error') return {error: h.error}
      endTest({error: 'Another test started.'})
      return new Promise(resolve => {
        testing = {action: arg, resolve, at: Date.now(), timer: setTimeout(() => endTest({value: {action: arg, pressed: false, label: hotkeyLabel(config.hotkeys[arg])}}), TEST_MS)}
      })
    }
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
  // A reloaded or crashed page has no recorder open any more, and cannot
  // answer a quit question.
  const gone = () => { status = cleanStatus(null); suspended = false; endTest({error: 'The page reloaded.'}); asking?.done(false) }
  win.webContents.on('render-process-gone', () => { gone(); if (tray && !win.isDestroyed() && !win.isVisible()) restore() })
  win.on('unresponsive', () => { if (tray && !win.isVisible()) restore() })
  win.webContents.on('did-start-navigation', () => { gone(); refresh() })
  // Windows log-off / shutdown must never be blocked by a hidden window.
  for (const name of ['query-session-end', 'session-end']) win.on(name, () => { quitting = true; asking?.done(true) })
  app.on('before-quit', () => { quitting = true; asking?.done(true) })
  app.once('will-quit', () => { quitting = true; endTest({error: 'Soundstage is quitting.'}); releaseAll(); closeTray() })
  win.once('closed', () => { releaseAll(); closeTray() })

  // d: {active(), want(accelerators, {suspended}), state(action)}. Returns a
  // function the engine calls when a delegated shortcut's state changed.
  function setDelegate(d) {
    delegate = d && typeof d.active === 'function' && typeof d.want === 'function' && typeof d.state === 'function' ? d : null
    sync(false)
    return () => notify()
  }
  // A key recorder in a deck view (hotkeys.mjs): same as the page's 'suspend'.
  function suspend(on) { suspended = on === true; sync() }
  return {sync, suspend, intercept, delegate: setDelegate, press, askQuit, askBeforeQuit, get asking() { return !!asking }}
}
