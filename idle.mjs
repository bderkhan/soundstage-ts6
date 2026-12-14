import {app, ipcMain, powerMonitor} from 'electron'

// Auto-Away support for one connected session. The renderer (ui/idle.js)
// owns the decision and the Away state; this only reports what the system
// knows: idle seconds (powerMonitor.getSystemIdleTime) and screen lock /
// unlock. Nothing runs unless a server is connected AND the user turned an
// Auto-Away option on; leave() and quitting stop it, and the renderer has to
// send its settings again after every connect.
//
// Screen lock: Electron emits lock-screen / unlock-screen on Windows and
// macOS. Linux has no such event, so while "Set Away when screen locks" is on
// the poll also asks getSystemIdleState(), which reports 'locked' where the
// desktop exposes it (best effort).
export const AWAY_AFTER = [0, 300, 600, 900, 1800]
const POLL_MS = 5000
const LINUX_LOCK = process.platform !== 'win32' && process.platform !== 'darwin'

export function installIdle({win, trusted, isLive}) {
  let config = null, timer = null, listening = false, seen = false, locked = false
  // Some Wayland compositors report 0 idle seconds forever. Until a nonzero
  // sample shows the value is real, the renderer falls back to in-app input
  // and voice activity there.
  const wayland = () => process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
  const send = value => { if (!win.isDestroyed() && isLive()) win.webContents.send('idle-event', value) }
  function sample() {
    if (!config || !isLive()) return stop()
    if (config.after > 0) {
      let seconds = 0
      try { seconds = Math.max(0, Math.floor(powerMonitor.getSystemIdleTime())) || 0 } catch { /* unknown: treated as active */ }
      if (seconds > 0) seen = true
      send({type: 'idle', seconds, reliable: seen || !wayland()})
    }
    if (config.lock && LINUX_LOCK) {
      let now = locked
      try { now = powerMonitor.getSystemIdleState(60) === 'locked' } catch { /* unsupported */ }
      if (now !== locked) { locked = now; send({type: now ? 'lock' : 'unlock'}) }
    }
  }
  const onLock = () => { if (config?.lock && isLive()) { locked = true; send({type: 'lock'}) } }
  const onUnlock = () => { if (config?.lock && isLive()) { locked = false; send({type: 'unlock'}) } }
  function apply() {
    const live = !!config && isLive() && !win.isDestroyed()
    const poll = live && (config.after > 0 || (config.lock && LINUX_LOCK)), lock = live && config.lock
    if (poll && !timer) { timer = setInterval(sample, POLL_MS); sample() }
    else if (!poll && timer) { clearInterval(timer); timer = null }
    if (lock && !listening) { powerMonitor.on('lock-screen', onLock); powerMonitor.on('unlock-screen', onUnlock); listening = true }
    else if (!lock && listening) { powerMonitor.off('lock-screen', onLock); powerMonitor.off('unlock-screen', onUnlock); listening = false }
  }
  // Disconnect, window gone or quit: no timer, no listeners, no settings.
  function stop() {
    config = null; seen = false; locked = false
    apply()
  }
  ipcMain.handle('idle', (e, op, arg) => {
    if (!trusted(e)) return {error: 'Unavailable'}
    if (op !== 'config') return {error: 'Invalid request.'}
    if (!isLive()) { stop(); return {error: 'Not connected.'} }
    const after = AWAY_AFTER.includes(arg?.after) ? arg.after : 0, lock = arg?.lock === true
    const changed = !config || config.after !== after || config.lock !== lock
    config = after || lock ? {after, lock} : null
    if (!config) { stop(); return {value: {polling: false, lock: false}} }
    if (changed && timer) { clearInterval(timer); timer = null }
    apply()
    return {value: {polling: !!timer, lock: listening}}
  })
  app.once('will-quit', stop)
  return {stop, get active() { return {polling: !!timer, lock: listening} }}
}
