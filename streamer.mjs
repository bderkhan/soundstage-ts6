// Streamer-Safe Mode (main process). One armed/disarmed state for the whole
// app: every window (main, overlay, pop-outs: main.mjs windowHooks plus the
// windows open when this installs) gets BrowserWindow.setContentProtection
// while armed, and the page redacts tagged nodes (ui/streamer-mode.js, via
// the 'streamer-event' push). OS capture exclusion exists on Windows and
// macOS only; Linux gets redaction only and the state says so.
//
// Settings (not secret) live in <userData>/streamer.json, written only when
// they change: a fresh profile reads nothing, writes nothing and is disarmed.
// An automatic arm (screen share) is never saved; a manual arm is, so a
// restart is protected before the first paint.
import {BrowserWindow} from 'electron'
import {readFileSync} from 'node:fs'
import {mkdir, open, rename, unlink} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

export const CATEGORIES = Object.freeze(['address', 'uid', 'ip', 'invite', 'password', 'dm', 'ai-key', 'banner'])
// Electron applies content protection "with the next desktop composition":
// a capture must not start before about two compositor frames have passed.
export const COMPOSITION_WAIT_MS = 120
export const OS_PROTECTION = process.platform === 'win32' || process.platform === 'darwin'
const FILE = 'streamer.json'
const DEFAULTS = Object.freeze({armed: false, autoScreen: true, muteChimes: true,
  protect: Object.freeze({main: true, windows: true}),
  hide: Object.freeze(Object.fromEntries(CATEGORIES.map(c => [c, true])))})

export function compositionWait(ms = COMPOSITION_WAIT_MS) { return delay(Math.max(COMPOSITION_WAIT_MS, Number(ms) || 0)) }

// Only known keys with the right types survive; anything else is the default.
function sanitize(raw) {
  const out = structuredClone({...DEFAULTS, protect: {...DEFAULTS.protect}, hide: {...DEFAULTS.hide}})
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return out
  for (const k of ['armed', 'autoScreen', 'muteChimes']) if (typeof raw[k] === 'boolean') out[k] = raw[k]
  for (const k of Object.keys(out.protect)) if (typeof raw.protect?.[k] === 'boolean') out.protect[k] = raw.protect[k]
  for (const k of CATEGORIES) if (typeof raw.hide?.[k] === 'boolean') out.hide[k] = raw.hide[k]
  out.hide.password = true
  return out
}

export function installStreamer({win, userData}) {
  const file = join(userData, FILE)
  let config
  try { config = sanitize(JSON.parse(readFileSync(file, 'utf8'))) } catch { config = sanitize(null) }
  // reason: 'manual' | 'screen-share' | null. A manual arm during an
  // automatic one takes it over (the share ending then keeps it armed).
  let reason = config.armed ? 'manual' : null
  const listeners = new Set()
  const armed = () => reason !== null
  const view = () => ({armed: armed(), reason, osProtection: OS_PROTECTION, platform: process.platform,
    autoScreen: config.autoScreen, muteChimes: config.muteChimes, protect: {...config.protect},
    hide: CATEGORIES.filter(c => config.hide[c])})

  // Protection for one window from the current state.
  function protect(window) {
    if (!window || window.isDestroyed()) return
    const kind = window === win ? 'main' : 'windows'
    window.setContentProtection(armed() && config.protect[kind])
  }
  const protectAll = () => { for (const w of BrowserWindow.getAllWindows()) { try { protect(w) } catch { /* closing */ } } }
  function emit() {
    protectAll()
    const v = view()
    if (!win.isDestroyed()) win.webContents.send('streamer-event', v)
    for (const fn of [...listeners]) { try { fn(v) } catch { /* a listener never blocks protection */ } }
  }
  let writing = Promise.resolve()
  function save() {
    const data = JSON.stringify({v: 1, armed: reason === 'manual',
      autoScreen: config.autoScreen, muteChimes: config.muteChimes, protect: config.protect, hide: config.hide}) + '\n'
    writing = writing.then(async () => {
      await mkdir(userData, {recursive: true, mode: 0o700})
      const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
      const handle = await open(temp, 'wx', 0o600)
      try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
      await rename(temp, file).catch(async err => { await unlink(temp).catch(() => {}); throw err })
    }).catch(() => { /* not saved: the running state still applies */ })
    return writing
  }
  function arm(why = 'manual') {
    if (reason === 'manual' || reason === why) return view()
    if (why === 'manual') { reason = 'manual'; save() }
    else if (!armed()) reason = why
    emit()
    return view()
  }
  function disarm() {
    if (!armed()) return view()
    const wasManual = reason === 'manual'
    reason = null
    if (wasManual) save()
    emit()
    return view()
  }
  // Settings: the same allowlist as the file.
  function set(arg) {
    if (!arg || typeof arg !== 'object') throw new TypeError('Invalid settings')
    const before = JSON.stringify(config)
    const next = sanitize({v: 1, ...config, ...pick(arg, ['autoScreen', 'muteChimes']),
      protect: {...config.protect, ...pick(arg.protect, Object.keys(config.protect))},
      hide: {...config.hide, ...pick(arg.hide, CATEGORIES)}})
    next.armed = config.armed
    if (JSON.stringify(next) === before) return view()
    config = next
    save()
    emit()
    return view()
  }
  // Saved as armed: the windows already open (the main window, before its
  // page loads) are protected now. Disarmed: no call at all.
  if (armed()) protectAll()
  return {
    get armed() { return armed() },
    hidden: cat => armed() && (cat === 'password' || config.hide[cat] === true),
    view, protect, protectAll, arm, disarm, set,
    onchange(fn) { if (typeof fn === 'function') listeners.add(fn); return () => listeners.delete(fn) },
    // Screen share auto-arm (capture-policy hook): arms when the setting is
    // on, then waits for the next composition so the first captured frame
    // is already protected. Returns a release() that restores the earlier
    // state only if this call armed it.
    async armForCapture(ms = COMPOSITION_WAIT_MS) {
      if (!config.autoScreen) return () => {}
      const mine = !armed()
      arm('screen-share')
      await compositionWait(ms)
      let released = false
      return () => { if (released) return; released = true; if (mine && reason === 'screen-share') disarm() }
    },
    flush: () => writing,
    async handle(_e, op, arg) {
      try {
        if (op === 'state') return {value: view()}
        if (op === 'arm') return {value: arm('manual')}
        if (op === 'disarm') return {value: disarm()}
        if (op === 'set') return {value: set(arg)}
      } catch { return {error: 'Invalid Streamer Mode settings.'} }
      return {error: 'Unavailable'}
    },
  }
}

function pick(source, keys) {
  const out = {}
  if (!source || typeof source !== 'object') return out
  for (const k of keys) if (typeof source[k] === 'boolean') out[k] = source[k]
  return out
}
