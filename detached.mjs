import { join } from 'node:path'
import { app, Menu, screen } from 'electron'
import { createPlacement } from './popout-placement.mjs'

// The main process owns pin and full screen. It reads which footer control a
// genuine click or key press landed on, and writes the resulting state back,
// from its own isolated world: page script cannot alter the built-ins used and
// the page gets no preload, IPC or other API from it.
const WORLD = 1415
// A Wayland compositor owns stacking. Never show a pin that did not take effect.
const backend = app.commandLine.getSwitchValue('ozone-platform')
const canPin = process.platform !== 'linux' || backend === 'x11' ||
  !(backend === 'wayland' || process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY)
// The same goes for positions: only the size of a pop-out is remembered there,
// and Gather cannot move windows.
const canPlace = canPin
export const gatherItem = { label: canPlace ? 'Gather Windows' : 'Gather Windows (use desktop menu)',
  enabled: canPlace, accelerator: 'CmdOrCtrl+Shift+G' }
// Where the pin cannot work the viewer URL says so, and detached-pin.js
// disables the button before the pop-out's first paint. Load events below
// still apply the full state. The main page learns which URL to open from
// an attribute written here (a different URL is denied).
const VIEWER = canPin ? './detached.html' : './detached.html?pin=off'
const PIN_STATE = `document.documentElement.toggleAttribute('data-popout-nopin', ${!canPin})`
const commandAt = (x, y) =>
  `document.elementFromPoint(${x}, ${y})?.closest('footer [data-command]')?.dataset.command ?? null`
const focusedCommand = `document.activeElement?.closest?.('footer [data-command]')?.dataset.command ?? null`
function stateScript(pinned, full) {
  const text = full ? 'Exit full screen' : 'Full screen'
  return `(() => {
    document.documentElement.toggleAttribute('data-pinned', ${pinned})
    document.documentElement.toggleAttribute('data-fullscreen', ${full})
    const pin = document.querySelector('footer [data-command=pin]')
    if (pin) {
      pin.setAttribute('aria-pressed', '${pinned}')
      pin.disabled = ${!canPin}
      pin.title = ${JSON.stringify(!canPin ? 'Use your desktop window menu to keep on top on Wayland' : pinned ? 'Stop keeping on top (Ctrl+Shift+T)' : 'Keep on top of other windows (Ctrl+Shift+T)')}
      if (pin.disabled) pin.removeAttribute('aria-keyshortcuts')
    }
    const screen = document.querySelector('footer [data-command=fullscreen]')
    if (screen) {
      screen.querySelector('span').textContent = ${JSON.stringify(text)}
      screen.title = ${JSON.stringify(full ? 'Exit full screen (Esc)' : 'Full screen (F11)')}
      screen.setAttribute('aria-keyshortcuts', ${JSON.stringify(full ? 'Escape F11' : 'F11')})
    }
  })()`
}
const plain = input => !input.control && !input.alt && !input.meta && !input.shift

// Only the local theater viewer can be opened, and only by the main page.
export function installDetached({ win, page }) {
  const host = win.webContents
  const viewer = new URL(VIEWER, page).href
  const windows = new Set()
  const deny = () => ({ action: 'deny' })
  const prevent = event => event.preventDefault()
  let resetting = false
  // Remembered spots, moves off an unplugged monitor, and Gather. Nothing is
  // read, written or watched before the first pop-out.
  const placement = createPlacement({ win, screen, canPlace, file: join(app.getPath('userData'), 'popouts.json'),
    onOrphans: orphaned => { if (!host.isDestroyed() && host.getURL() === page) host.send('popouts-event', { orphaned }) } })
  const gather = () => placement.gather()
  host.on('dom-ready', () => {
    if (host.getURL() === page) host.executeJavaScriptInIsolatedWorld(WORLD, [{ code: PIN_STATE }]).catch(() => {})
  })

  host.setWindowOpenHandler(({ url, frameName, features, disposition, postBody }) => {
    if (!page.startsWith('file:///') || host.getURL() !== page || url !== viewer ||
        frameName || features || postBody || disposition !== 'foreground-tab') return deny()
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 960, height: 600, minWidth: 360, minHeight: 340, ...placement.options(),
        backgroundColor: '#14161c', autoHideMenuBar: true, fullscreenable: true,
        webPreferences: {
          sandbox: true, contextIsolation: true, webSecurity: true,
          nodeIntegration: false, webviewTag: false, devTools: false,
          preload: undefined, backgroundThrottling: false
        }
      }
    }
  })

  host.on('did-create-window', child => {
    const contents = child.webContents
    windows.add(child)
    child.once('closed', () => windows.delete(child))
    placement.adopt(child)
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(deny)
    // Electron emits this for window.open's initial load too.
    let initial = true
    contents.on('will-frame-navigate', event => {
      if (!initial || !event.isMainFrame || event.url !== viewer) event.preventDefault()
      initial = false
    })
    contents.on('will-redirect', prevent)
    // Fragment and history changes bypass will-frame-navigate.
    contents.on('did-navigate-in-page', () => {
      if (contents.getURL() !== viewer) child.close()
    })
    contents.once('render-process-gone', () => child.destroy())
    windowControls(child)
  })

  // Per-window pin, native full screen and reattach. The shared session denies
  // the DOM fullscreen permission to pop-outs, so full screen is a window state.
  function windowControls(child) {
    const contents = child.webContents
    const genuine = () => windows.has(child) && !child.isDestroyed() && !contents.isDestroyed() &&
      !contents.isCrashed() && contents.getURL() === viewer && contents.mainFrame?.url === viewer
    const read = code => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch(() => null)
    // Keep the user's choice: X11 window managers drop "above" while a window is
    // full screen, and Electron reports that transient state.
    let pinned = false
    const commands = {
      pin: () => {
        if (!canPin) return
        pinned = !pinned
        child.setAlwaysOnTop(pinned)
        sync()
      },
      fullscreen: () => child.setFullScreen(!child.isFullScreen())
    }
    function run(command) {
      if (Object.hasOwn(commands, command) && genuine()) commands[command]()
    }

    function items() {
      const full = child.isFullScreen()
      return [
        { label: canPin ? 'Keep on Top' : 'Keep on Top (use desktop menu)', type: 'checkbox', checked: pinned, enabled: canPin,
          accelerator: 'CmdOrCtrl+Shift+T', click: (_, target) => target === child && run('pin') },
        { label: full ? 'Exit Full Screen' : 'Full Screen', accelerator: full ? 'Esc' : 'F11',
          registerAccelerator: false, click: (_, target) => target === child && run('fullscreen') },
        { ...gatherItem, click: (_, target) => target === child && genuine() && gather() },
        { type: 'separator' },
        { label: 'Reattach to Soundstage', accelerator: 'CmdOrCtrl+W',
          click: (_, target) => target === child && genuine() && child.close() }
      ]
    }
    function popup(x, y) {
      Menu.buildFromTemplate(items()).popup({ window: child, x: Math.round(x), y: Math.round(y) })
    }
    // Per-window bar replacing the app menu, hidden until Alt or F10 on Windows and Linux.
    function menu() {
      if (child.isDestroyed()) return
      child.setMenu(Menu.buildFromTemplate([{ label: '&Window', submenu: items() }]))
      child.setMenuBarVisibility(false)
    }
    // Load events fire while isLoading() is still true. They apply the state
    // anyway, so the footer never starts with a pin that cannot take effect.
    function sync(loaded = false) {
      if (!genuine()) return
      const full = child.isFullScreen()
      menu()
      const base = contents.getTitle()
      child.setTitle(pinned ? `${base} · On top` : base)
      if (loaded === true || !contents.isLoading()) read(stateScript(pinned, full))
    }
    const synced = () => sync(true)

    child.on('enter-full-screen', sync)
    child.on('leave-full-screen', () => {
      // Restore the chosen layer once the window manager has left full screen.
      if (pinned && !child.isDestroyed()) child.setAlwaysOnTop(true)
      sync()
    })
    // Adopt changes made outside these controls, never transient full screen ones.
    child.on('always-on-top-changed', (_, value) => {
      if (canPin && !child.isFullScreen()) pinned = value
      sync()
    })
    contents.on('dom-ready', synced)
    contents.on('did-finish-load', synced)
    contents.on('did-stop-loading', synced)
    child.on('page-title-updated', event => {
      event.preventDefault()
      sync()
    })

    // Genuine left clicks only: press and release on the same footer control.
    let pressed = null
    contents.on('before-mouse-event', (_, mouse) => {
      if (mouse.button !== 'left' || (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') || !genuine()) return
      const x = Math.round(mouse.x), y = Math.round(mouse.y)
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return
      const hit = read(commandAt(x, y))
      if (mouse.type === 'mouseDown') return void (pressed = hit)
      const down = pressed
      pressed = null
      if (down) Promise.all([down, hit]).then(([a, b]) => a && a === b && run(a))
    })
    contents.on('before-input-event', (event, input) => {
      if (!genuine()) return
      if (input.type === 'keyUp') {
        // Space activates a focused button on release, like the platform does.
        if (input.key === ' ' && plain(input)) read(focusedCommand).then(run)
        return
      }
      if (input.type !== 'keyDown') return
      if (input.key === 'Escape' && child.isFullScreen()) {
        // Leave full screen before any page surface such as spotlight.
        event.preventDefault()
        child.setFullScreen(false)
      } else if (input.key === 'F11' && plain(input)) {
        event.preventDefault()
        if (!input.isAutoRepeat) run('fullscreen')
      } else if (input.key === 'ContextMenu' || (input.key === 'F10' && input.shift && !input.control && !input.alt && !input.meta)) {
        // Shift+F10 or the Menu key on every platform, opening above the window bar.
        event.preventDefault()
        const [, height] = child.getContentSize()
        popup(16, Math.max(16, height - 190))
      } else if (input.key === 'Enter' && plain(input) && !input.isAutoRepeat) {
        read(focusedCommand).then(run)
      }
    })
    contents.on('context-menu', (_, params) => {
      if (!genuine() || (params.frame && params.frame !== contents.mainFrame)) return
      popup(params.x, params.y)
    })
    // Reattaching from a focused pop-out returns focus to the call.
    child.on('close', () => {
      if (resetting || !child.isFocused() || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return
      win.focus()
    })
    menu()
  }

  function reset() {
    resetting = true
    placement.flush()
    try {
      for (const child of windows) if (!child.isDestroyed()) child.destroy()
    } finally { resetting = false }
  }
  host.on('did-start-navigation', reset)
  host.on('render-process-gone', reset)
  win.once('closed', reset)
  // [popouts] seam for the main page's Layout menu.
  function handle(_event, op) {
    if (op === 'state') return { open: windows.size, placement: canPlace }
    if (op !== 'gather') return { error: 'Unavailable' }
    if (!canPlace) return { error: 'On Wayland your desktop places windows. Move a pop-out with its window menu.' }
    return gather()
  }
  return { reset, gather, handle }
}
