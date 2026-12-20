import {app, BrowserWindow, globalShortcut, ipcMain, screen} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

// Desktop / in-game overlay. Zero injection: an ordinary transparent,
// frameless, always-on-top window that never takes focus and lets every
// mouse event through, so it works over borderless (flip-model) games and
// desktop apps without hooking any graphics API. Exclusive full-screen games
// own the display and may hide it.
//
// Exists only while the overlay is enabled AND a server is connected: by
// default (off) there is no extra window, renderer process or shortcut.
// It hides itself whenever it has nothing to show, so a quiet channel costs
// no composition at all. The page gets a read-only roster push and can only
// report "I have content", drag phases and Lock (overlay-preload.cjs).
const PAGE = pathToFileURL(join(import.meta.dirname, 'ui/overlay.html')).href
const PRELOAD = join(import.meta.dirname, 'overlay-preload.cjs')
export const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
export const DEFAULT_HOTKEY = 'CommandOrControl+Shift+O'
const SIZE = {normal: {width: 280, height: 520}, compact: {width: 228, height: 430}}
const MARGIN = 16
// A quiet overlay stays mapped this long after its last pill or toast, so
// rapid turn-taking never maps/unmaps the window and no stale frame shows.
const HIDE_AFTER = 1500
const MODIFIERS = ['CommandOrControl', 'Control', 'Alt', 'Shift', 'Super']
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/

// Accelerators the settings UI can produce: 1-3 distinct modifiers, at least
// one of them not Shift, then a letter, digit or F-key.
export function hotkey(value) {
  if (typeof value !== 'string' || value.length > 64) return
  const parts = value.split('+'), key = parts.pop()
  if (!KEY.test(key) || !parts.length || parts.length > 3 || new Set(parts).size !== parts.length) return
  if (!parts.every(p => MODIFIERS.includes(p)) || parts.every(p => p === 'Shift')) return
  if (parts.includes('CommandOrControl') && parts.includes('Control')) return
  return value
}
export function hotkeyLabel(value) {
  return value.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl').replace('Control', 'Ctrl').replace('Super', process.platform === 'win32' ? 'Win' : 'Super')
}
const unit = v => typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined
const flag = (v, fallback) => typeof v === 'boolean' ? v : fallback
// Same fields and defaults as ui/prefs.js (soundstage.overlay.v1).
export function cleanConfig(value) {
  const v = value && typeof value === 'object' ? value : {}
  const x = unit(v.custom?.x), y = unit(v.custom?.y), custom = x === undefined || y === undefined ? null : {x, y}
  const position = CORNERS.includes(v.position) || (v.position === 'custom' && custom) ? v.position : 'top-left'
  const opacity = Math.round(Number(v.opacity))
  return {
    enabled: v.enabled === true,
    mode: v.mode === 'always' ? 'always' : 'speaking-only',
    position, custom,
    display: Number.isSafeInteger(v.display) ? v.display : null,
    opacity: Number.isFinite(opacity) ? Math.min(100, Math.max(40, opacity)) : 85,
    compact: flag(v.compact, false),
    toasts: flag(v.toasts, true),
    hideText: flag(v.hideText, false),
    self: flag(v.self, false),
    hotkey: hotkey(v.hotkey) ?? DEFAULT_HOTKEY,
  }
}
// Plain text, no controls or format characters, at most n code points.
const text = (v, n) => typeof v === 'string' ? Array.from(v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, n).join('') : ''
export function cleanRoster(value) {
  const list = Array.isArray(value?.members) ? value.members.slice(0, 64) : []
  return {
    channel: text(value?.channel, 40),
    members: list.filter(m => Number.isSafeInteger(m?.id)).map(m => ({
      id: m.id, name: text(m.name, 32) || 'Member', speaking: m.speaking === true, muted: m.muted === true,
      deaf: m.deaf === true, live: m.live === true, self: m.self === true,
    })),
  }
}
// Conversations and pokes; 'private' is one whose sender and words stay out
// of this window (Streamer Mode); 'clip' is a Clip That line (hands-free
// save, posting countdown, stopped).
const KINDS = ['dm', 'channel', 'server', 'poke', 'private', 'privatePoke', 'clip']
export function cleanToast(value, hideText, armed = false) {
  const kind = KINDS.includes(value?.kind) ? value.kind : 'channel'
  // While Streamer Mode is on a toast never has a name or words: ui/notify.js
  // already sends none, and none would pass here either (Linux has no other
  // protection; Windows window exclusion does not replace this).
  if (kind === 'private' || kind === 'privatePoke') return {kind, author: '', text: ''}
  if (armed && kind !== 'clip') return {kind: kind === 'dm' ? 'private' : kind === 'poke' ? 'privatePoke' : kind, author: '', text: ''}
  return {kind, author: text(value?.author, 32) || (kind === 'clip' ? 'Clip That' : 'Someone'), text: hideText ? '' : text(value?.text, 140)}
}

export function installOverlay({win, trusted, isLive, hotkeyChanged, streaming = () => true}) {
  let config = cleanConfig({}), roster = cleanRoster({}), overlay = null, editing = false
  let shortcut = null, hotkeyError = '', wanted = false, hideTimer, drag = null
  const genuine = e => !!overlay && !overlay.isDestroyed() && e.sender === overlay.webContents &&
    e.senderFrame === overlay.webContents.mainFrame && e.senderFrame?.url === PAGE
  const status = () => ({open: !!overlay, editing, hotkey: hotkeyLabel(config.hotkey), hotkeyError})
  function notify(extra) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('overlay-event', {...status(), ...extra})
  }
  // Load events fire while isLoading() is still true: track readiness instead.
  let ready = false
  function push(kind, value) {
    if (overlay && ready) overlay.webContents.send('overlay', kind, value)
  }
  function anchor() {
    if (config.position !== 'custom') {
      const [v, h] = config.position.split('-')
      return {v, h}
    }
    return {v: config.custom.y > 0.5 ? 'bottom' : 'top', h: config.custom.x > 0.5 ? 'right' : 'left'}
  }
  const view = () => ({mode: config.mode, compact: config.compact, opacity: config.opacity / 100, toasts: config.toasts,
    self: config.self, editing, hotkey: hotkeyLabel(config.hotkey), ...anchor()})

  function display() {
    return screen.getAllDisplays().find(d => d.id === config.display) ?? screen.getPrimaryDisplay()
  }
  function clamp(b, area) {
    const width = Math.min(b.width, area.width), height = Math.min(b.height, area.height)
    return {width, height,
      x: Math.round(Math.min(Math.max(b.x, area.x), area.x + area.width - width)),
      y: Math.round(Math.min(Math.max(b.y, area.y), area.y + area.height - height))}
  }
  // Bounds inside the chosen display's work area (never under a taskbar or off screen).
  function bounds() {
    const area = display().workArea, size = SIZE[config.compact ? 'compact' : 'normal']
    const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height)
    if (config.position === 'custom') {
      return clamp({width, height, x: area.x + config.custom.x * (area.width - width), y: area.y + config.custom.y * (area.height - height)}, area)
    }
    const {v, h} = anchor()
    return clamp({width, height, x: h === 'right' ? area.x + area.width - width - MARGIN : area.x + MARGIN,
      y: v === 'bottom' ? area.y + area.height - height - MARGIN : area.y + MARGIN}, area)
  }
  function place() {
    if (overlay && !drag) overlay.setBounds(bounds())
  }
  // Map only while there is something to show (or while positioning).
  function apply() {
    if (!overlay) return
    const show = editing || wanted
    if (show) {
      clearTimeout(hideTimer); hideTimer = undefined
      if (!overlay.isVisible()) {
        place()
        overlay.showInactive()
        overlay.setAlwaysOnTop(true, 'screen-saver')
      }
    } else if (overlay.isVisible() && !hideTimer) {
      hideTimer = setTimeout(() => {
        hideTimer = undefined
        if (overlay && !editing && !wanted) overlay.hide()
      }, HIDE_AFTER)
    }
  }
  function setEditing(on) {
    on = !!on && !!overlay
    if (on === editing) return
    editing = on
    drag = null
    if (overlay) {
      // Locked: ignore the mouse entirely (no forwarding), so pointer motion
      // over a game never wakes this window or sends IPC.
      overlay.setIgnoreMouseEvents(!on)
      push('view', view())
      apply()
    }
    notify()
  }
  function bind() {
    unbind()
    if (!overlay) return
    const accelerator = config.hotkey
    try {
      if (globalShortcut.register(accelerator, () => setEditing(!editing))) { shortcut = accelerator; hotkeyError = '' }
      else hotkeyError = `${hotkeyLabel(accelerator)} is in use by another app. Choose a different shortcut.`
    } catch { hotkeyError = 'This shortcut cannot be used. Choose a different one.' }
  }
  function unbind() {
    if (shortcut) globalShortcut.unregister(shortcut)
    shortcut = null
  }
  const reflow = () => place()
  function open() {
    if (overlay || !config.enabled || !isLive() || win.isDestroyed()) return
    const w = overlay = new BrowserWindow({
      ...bounds(), show: false, transparent: true, frame: false, alwaysOnTop: true, focusable: false, skipTaskbar: true,
      hasShadow: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      backgroundColor: '#00000000', title: 'Soundstage overlay',
      webPreferences: {preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
        webviewTag: false, devTools: false, spellcheck: false, webSecurity: true},
    })
    const contents = w.webContents
    w.setIgnoreMouseEvents(true)
    w.setAlwaysOnTop(true, 'screen-saver')
    w.setMenu(null)
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({action: 'deny'}))
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) contents.on(name, e => e.preventDefault())
    contents.on('did-finish-load', () => {
      if (overlay !== w) return
      ready = true
      push('view', view())
      push('roster', roster)
    })
    // A stopped or hung overlay is removed, never left on top of a game.
    contents.on('render-process-gone', () => {
      if (overlay !== w) return
      close()
      notify({error: 'The overlay stopped. Turn it off and on again to restart it.'})
    })
    w.on('unresponsive', () => { if (overlay === w) close() })
    w.once('closed', () => { if (overlay === w) close() })
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(name, reflow)
    bind()
    contents.loadURL(PAGE).catch(() => {})
    notify()
  }
  function close() {
    const w = overlay
    clearTimeout(hideTimer); hideTimer = undefined
    unbind()
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.off(name, reflow)
    overlay = null; ready = false; wanted = false; drag = null
    // Never show a previous session's roster in the next overlay.
    roster = cleanRoster({})
    const was = editing
    editing = false
    if (w && !w.isDestroyed()) w.destroy()
    if (w || was) notify()
  }
  function sync() {
    if (!config.enabled || !isLive()) return close()
    open()
    place()
    push('view', view())
    apply()
  }
  function displays() {
    const primary = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((d, i) => ({id: d.id, label: `Display ${i + 1} · ${d.size.width}×${d.size.height}${d.id === primary ? ' · primary' : ''}`}))
  }
  // Drop: remember the spot as a fraction of the display's work area. Uses the
  // bounds just set: on X11 getBounds() lags until the window manager confirms.
  function save(b) {
    const d = screen.getDisplayMatching(b), area = d.workArea
    const fraction = (offset, free) => free > 0 ? Math.round(Math.min(1, Math.max(0, offset / free)) * 10000) / 10000 : 0
    config = {...config, position: 'custom', display: d.id,
      custom: {x: fraction(b.x - area.x, area.width - b.width), y: fraction(b.y - area.y, area.height - b.height)}}
    place()
    notify({saved: {position: 'custom', custom: config.custom, display: d.id}})
  }

  ipcMain.handle('overlay', (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    if (op === 'config') {
      const before = config.hotkey
      config = cleanConfig(arg)
      // Other global hotkeys yield this accelerator before it is bound.
      if (before !== config.hotkey) hotkeyChanged?.()
      if (overlay && before !== config.hotkey) bind()
      sync()
      return {...status(), displays: displays()}
    }
    if (op === 'edit') {
      if (!overlay) return {...status(), error: 'Turn on the overlay while connected to move it.'}
      setEditing(typeof arg === 'boolean' ? arg : !editing)
      return status()
    }
    if (op === 'displays') return {...status(), displays: displays()}
    return {error: 'Invalid request'}
  })
  // Roster and toasts from the main page; ignored unless the overlay is shown.
  ipcMain.on('overlay-feed', (e, kind, value) => {
    if (!trusted(e)) return
    if (kind === 'roster') {
      roster = cleanRoster(value)
      push('roster', roster)
    } else if (kind === 'toast' && overlay && config.toasts) push('toast', cleanToast(value, config.hideText, streaming()))
  })
  ipcMain.on('overlay-ui', (e, op, value) => {
    if (!genuine(e)) return
    if (op === 'content') { wanted = value === true; apply(); return }
    if (!editing) return
    if (op === 'lock') return setEditing(false)
    // The real cursor, not page coordinates: a moving window cannot feed back.
    const cursor = screen.getCursorScreenPoint()
    if (op === 'drag-start') {
      const b = overlay.getBounds()
      drag = {dx: cursor.x - b.x, dy: cursor.y - b.y, width: b.width, height: b.height}
    } else if ((op === 'drag-move' || op === 'drag-end') && drag) {
      const target = clamp({x: cursor.x - drag.dx, y: cursor.y - drag.dy, width: drag.width, height: drag.height}, screen.getDisplayNearestPoint(cursor).workArea)
      overlay.setBounds(target)
      if (op === 'drag-end') {
        drag = null
        save(target)
        setEditing(false)
      }
    }
  })
  win.once('closed', close)
  app.once('will-quit', close)
  return {sync, close, hotkey: () => config.hotkey,
    // Streamer Mode came on: message previews already showing go at once.
    clearToasts: () => push('clear')}
}
