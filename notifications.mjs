import {app, Notification, powerMonitor} from 'electron'

// Desktop notifications for messages and pokes (off by default; ui/notify.js
// decides when one is due). Local only: the operating system's own
// notification service, no push service and no network.
//
// The page sends who and what, and whether they must stay hidden (you share
// your screen, or chose to hide them); this decides once more. While that is
// so, Streamer Mode is on or the screen is locked, a notification says "New
// message" and nothing else. Turning
// Streamer Mode on or locking the screen also closes the ones still showing.
// Selecting one brings the window forward and hands the page its token back;
// the page opens that conversation (never a channel move, never voice).
const MAX_LIVE = 5, KEEP_MS = 60000
const GENERIC = {title: 'Soundstage', body: 'New message'}
const line = (v, n) => typeof v === 'string' ? Array.from(v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, n).join('') : ''
// Linux notification servers may read the body as markup (links, images):
// angle brackets from a message never reach them.
const plain = v => process.platform === 'linux' ? v.replace(/</g, '‹').replace(/>/g, '›') : v
const TOKEN = /^[a-z0-9-]{1,40}$/

export function content(arg, hidden) {
  const title = plain(line(arg?.title, 64)), body = plain(line(arg?.body, 180))
  return hidden || arg?.hidden !== false || !title ? GENERIC : {title, body}
}

export function installNotifications({win, isLive, streamer}) {
  const live = new Map()   // conversation group -> {token, note, timer}
  let watching = false
  const supported = () => { try { return Notification.isSupported() } catch { return false } }
  // Reported on Windows and macOS, and on Linux desktops that expose it.
  const locked = () => { try { return powerMonitor.getSystemIdleState(60) === 'locked' } catch { return false } }
  function drop(group) {
    const entry = live.get(group)
    if (!entry) return
    live.delete(group)
    clearTimeout(entry.timer)
    try { entry.note.close() } catch { /* already gone */ }
  }
  const clear = () => { for (const group of [...live.keys()]) drop(group) }
  function focus() {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  function show(arg, sample = false) {
    if (!sample && !isLive()) return {error: 'Not connected.'}
    if (!supported()) return {error: 'This desktop has no notification service.'}
    const {token, group} = arg ?? {}
    if (!TOKEN.test(token) || !TOKEN.test(group)) return {error: 'Invalid request'}
    if (!watching) { watching = true; powerMonitor.on('lock-screen', clear) }
    const words = content(arg, !sample && (!!streamer()?.armed || locked()))
    // One per conversation: a newer message replaces the one before it.
    drop(group)
    while (live.size >= MAX_LIVE) drop(live.keys().next().value)
    let note
    // Silent: the page already chose and played the sound, if any.
    try { note = new Notification({...words, silent: true}) } catch { return {error: 'Notifications are unavailable.'} }
    const entry = {token, note, timer: setTimeout(() => { if (live.get(group) === entry) drop(group) }, KEEP_MS)}
    note.on('click', () => {
      if (live.get(group) === entry) drop(group)
      focus()
      if (!win.isDestroyed()) win.webContents.send('notify-event', {type: 'open', token})
    })
    const gone = () => { if (live.get(group) === entry) { live.delete(group); clearTimeout(entry.timer) } }
    note.on('close', gone)
    // Windows can refuse a notification after the fact; Settings says so.
    note.on('failed', () => { gone(); if (!win.isDestroyed()) win.webContents.send('notify-event', {type: 'failed'}) })
    live.set(group, entry)
    note.show()
    return {value: {shown: true, hidden: words === GENERIC}}
  }
  app.once('will-quit', clear)
  win.once('closed', clear)
  return {
    clear,
    get count() { return live.size },
    handle(_e, op, arg) {
      if (op === 'state') return {value: {supported: supported()}}
      if (op === 'show') return show(arg)
      // Turning the setting on shows what one looks like (a click; preload.cjs).
      if (op === 'test') return show({...arg, group: 'test', title: 'Soundstage', body: 'Desktop notifications are on.', hidden: false}, true)
      if (op === 'clear') { if (typeof arg === 'string') drop(arg); else clear(); return {value: true} }
      return {error: 'Unavailable'}
    },
  }
}
