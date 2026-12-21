import { desktopCapturer, ipcMain, screen } from 'electron'
import { randomUUID } from 'node:crypto'

const systemAudio = process.platform === 'win32'
const portal = process.platform === 'linux' &&
  (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
const kinds = portal ? ['portal', 'camera'] : ['window', 'screen', 'camera']
const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed']

// Native screen IDs can be positional (Windows numbers monitors by adapter
// order), so any change to the set, geometry, scale, rotation or primary
// display may remap an ID to another monitor. Work area (taskbar) changes
// cannot, and are ignored.
function displays() {
  const primary = screen.getPrimaryDisplay()?.id
  return screen.getAllDisplays().map(display => ({ display, primary: display.id === primary }))
}
function layoutOf(list = displays()) {
  return JSON.stringify(list.map(({ display: d, primary }) =>
    [String(d.id), d.bounds, d.scaleFactor, d.rotation, primary]).sort((a, b) => a[0] < b[0] ? -1 : 1))
}

// Chromium keeps listing a screen for a short time after its display is gone
// (observed on X11). A display_id that names no current display is stale and
// is never offered. Platforms that report no display_id cannot be checked.
const mapped = (video, list) => !video.display_id || list.some(({ display }) => String(display.id) === video.display_id)

// Electron sizes are rounded DIPs, so DIP × scale can be off by one at
// fractional scales (2560 px at 150% is 1707 DIP → 2560.5). Windows converts
// exactly; elsewhere snap to the nearest even pixel count.
function devicePixels(d, scale) {
  if (process.platform === 'win32') {
    try {
      const rect = screen.dipToScreenRect(null, d.bounds)
      if (rect.width > 0 && rect.height > 0) return [rect.width, rect.height]
    } catch { /* fall through to the estimate */ }
  }
  const snap = value => Number.isInteger(scale) ? value * scale : Math.round(value * scale / 2) * 2
  return [snap(d.size.width), snap(d.size.height)]
}

// User-facing identification only. It stays in the trusted renderer and is
// never part of stream names or signalling. No guessing: a source without a
// matching display_id gets no details.
function describe(video, list) {
  const match = video.display_id && list.find(({ display }) => String(display.id) === video.display_id)
  if (!match) return {}
  const ordered = [...list].sort((a, b) =>
    a.display.bounds.x - b.display.bounds.x || a.display.bounds.y - b.display.bounds.y)
  const { display: d, primary } = match
  const union = ordered.reduce((box, { display: { bounds: b } }) => ({
    left: Math.min(box.left, b.x), top: Math.min(box.top, b.y),
    right: Math.max(box.right, b.x + b.width), bottom: Math.max(box.bottom, b.y + b.height)
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity })
  const width = union.right - union.left || 1, height = union.bottom - union.top || 1
  const round = value => Math.round(value * 1000) / 1000
  const scale = Number.isFinite(d.scaleFactor) && d.scaleFactor > 0 ? d.scaleFactor : undefined
  // Device pixels, as shown in OS display settings.
  const [pixelWidth, pixelHeight] = devicePixels(d, scale ?? 1)
  return {
    label: String(d.label ?? '').trim().slice(0, 80),
    number: ordered.indexOf(match) + 1,
    count: ordered.length,
    width: pixelWidth,
    height: pixelHeight,
    scale: scale && round(scale),
    primary,
    internal: d.internal === true,
    aspect: round(width / height),
    map: ordered.length > 1 ? ordered.map(({ display: { bounds: b } }) => [
      round((b.x - union.left) / width), round((b.y - union.top) / height), round(b.width / width), round(b.height / height)
    ]) : undefined
  }
}

// streamer: () => the Streamer-Safe Mode engine (streamer.mjs) or undefined.
// A whole-screen grant (and a Wayland portal grant, whose kind is unknown)
// arms it BEFORE the display-media reply, after its composition wait, so the
// first captured frame is already protected. Each picker owns one release(),
// called when its screen guard is released, the picker fails, is cancelled or
// expires, or on reset (channel change, disconnect, navigation, crash).
// Window and camera grants never arm.
export function installCapturePolicy({ win, page, trusted, isLive, streamer }) {
  const contents = win.webContents
  const session = contents.session
  let picker
  const shields = new Map()
  function unshield(id) {
    const release = shields.get(id)
    shields.delete(id)
    try { release?.() } catch { /* already released */ }
  }
  async function shield(owner) {
    const engine = typeof streamer === 'function' ? streamer() : streamer
    if (!engine?.armForCapture || shields.has(owner.id)) return
    let release
    try { release = await engine.armForCapture() } catch { return }
    if (typeof release !== 'function') return
    shields.get(owner.id)?.()
    shields.set(owner.id, release)
  }
  // Electron can coalesce overlapping getSources calls. A cancelled portal
  // request must drain before another picker can issue a new one.
  let portalPending = false

  // Per-app stream audio (stream-audio.mjs), attached by main after install.
  // Its grant belongs to this picker until 'finish' hands it to the stream.
  const policy = { reset, picker: id => !!picker && picker.id === id && live(), audio: null }
  // One pending picker, independent of any already published streams. A waiting
  // invoke lets reset dismiss the renderer UI without a second preload channel.
  // completed: true (confirmed), false (closed) or 'expired' (told to the user).
  function close(completed) {
    if (!picker) return
    clearTimeout(picker.timer)
    if (completed === true) policy.audio?.finish(picker.id)
    else { policy.audio?.release(picker.id); unshield(picker.id) }
    picker.notify?.(completed)
    picker.changed?.(false)
    picker = undefined
  }
  // 'none' | 'system' | 'apps'. A boolean is the older form (system or none).
  const audioMode = value => value === true ? 'system' : value === false || value === undefined ? 'none' :
    ['none', 'system', 'apps'].includes(value) ? value : null
  // Starts the chosen sound source for the current picker. Chromium captures
  // system audio itself only when stream-audio says so (via 'loopback').
  // keys, wants: the ticked apps (stream-audio.mjs checks each one).
  async function grantAudio(owner, mode, { keys, wants } = {}) {
    if (!policy.audio) return mode === 'none' ? { via: null } : mode === 'system' && systemAudio ? { via: 'loopback' } : { error: 'unavailable' }
    return policy.audio.grant(owner.id, { mode, keys, wants })
  }
  // An unconfirmed picker lapses on its own. Streams already shared, and
  // their display guards, belong to earlier pickers and are left alone.
  const expire = () => close('expired')
  // Electron 45 denies with null; reply({}) throws after denying.
  const deny = reply => { try { reply(null) } catch { /* already answered */ } }
  // A finished picker no longer owns the capture. Keep its layout guard
  // until the stream ends, including the gap before the renderer subscribes.
  const screens = new Map()
  function releaseScreen(id, changed) {
    const guard = screens.get(id)
    screens.delete(id)
    unshield(id)
    guard?.notify?.(changed)
  }
  // Also ends granted stream audio: channel change, disconnect, navigation
  // and renderer crashes all come through here.
  function reset() {
    close(false)
    for (const id of screens.keys()) releaseScreen(id, true)
    for (const id of [...shields.keys()]) unshield(id)
    policy.audio?.reset()
  }
  const current = () => !win.isDestroyed() && !contents.isDestroyed() && contents.getURL() === page
  const live = () => current() && isLive() === true
  const allowed = (wc, details) => wc === contents && current() &&
    details?.isMainFrame === true && details.requestingUrl === page

  // A display change revokes every screen list, choice and grant made against
  // the previous layout, including one already capturing but not yet finished.
  // The user must choose again; nothing is re-selected or substituted.
  function invalidate() {
    if (!screens.size && picker?.layout === undefined) return
    const layout = layoutOf()
    for (const [id, guard] of screens) {
      if (layout !== guard.layout) releaseScreen(id, true)
    }
    if (picker?.layout === undefined || picker.layout === layout) return
    picker.layout = undefined
    picker.revision++
    if (picker.state !== 'choosing' && picker.state !== 'failed') {
      clearTimeout(picker.timer)
      picker.timer = setTimeout(expire, 120000)
    }
    if (picker.state !== 'failed') picker.state = 'stale'
    picker.choices = picker.video = undefined
    const changed = picker.changed
    picker.changed = undefined
    changed?.(picker.revision)
  }
  // Re-enumerate without thumbnails. The same native ID must still name the
  // same display (screens) or still exist (windows). The portal cannot be
  // re-queried without asking the user again; its result is not positional.
  async function confirm(video, kind) {
    if (portal) return video
    const sources = await desktopCapturer.getSources({ types: [kind], thumbnailSize: { width: 0, height: 0 } })
    return sources.find(item => item.id === video.id && item.display_id === video.display_id &&
      (kind !== 'screen' || mapped(item, displays())))
  }

  for (const name of displayEvents) screen.on(name, invalidate)

  session.setPermissionCheckHandler((wc, permission, origin, details) => {
    // Copy buttons (navigator.clipboard.writeText) on the trusted page: write
    // only, sanitized text; reading the clipboard stays denied.
    if (permission === 'clipboard-sanitized-write') return allowed(wc, details)
    if (!allowed(wc, details) || permission !== 'media') return false
    // Chromium needs the video check for device names/IDs during enumeration.
    // Opening a camera still requires a separate one-use request below.
    return details.mediaType === 'audio' ||
      (details.mediaType === 'video' && picker?.source === 'camera' && live())
  })

  session.setPermissionRequestHandler((wc, permission, reply, details) => {
    if (permission === 'clipboard-sanitized-write') return reply(allowed(wc, details))
    if (!allowed(wc, details) || !Array.isArray(details.mediaTypes)) return reply(false)
    const types = details.mediaTypes
    if (permission === 'media' && types.length === 1 && types[0] === 'audio') return reply(true)
    invalidate()
    if (picker?.state !== 'armed' || !live()) return reply(false)
    if (picker.source === 'camera') {
      if (permission !== 'media' || types.length !== 1 || types[0] !== 'video') return reply(false)
      picker.state = 'used'
    } else {
      if (permission !== 'display-capture' || !types.includes('video') ||
          types.length !== (picker.audio ? 2 : 1) || types.includes('audio') !== picker.audio) return reply(false)
      picker.state = 'display'
    }
    reply(true)
  })

  // Wayland: the portal selection is consumed immediately by this one request,
  // so the captured node is the one the user just picked. A stored portal ID
  // used later can make Chromium open another system picker for a different
  // source. Nothing here publishes; the renderer previews the track and the
  // user confirms that same feed with 'finish'.
  async function acquirePortal(owner, reply) {
    owner.state = 'selecting'
    owner.outcome = 'cancelled'
    clearTimeout(owner.timer)
    owner.timer = setTimeout(expire, 120000)
    let sources = []
    if (portalPending) owner.outcome = 'busy'
    else {
      try {
        portalPending = true
        sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 } })
      } catch {
        sources = []
      } finally {
        portalPending = false
      }
    }
    if (picker !== owner || owner.state !== 'selecting' || !live() || sources.length !== 1) {
      if (picker === owner && owner.state === 'selecting') owner.state = 'choosing'
      return deny(reply)
    }
    // A source was picked. If capture still fails, it closed or ended after
    // the system picker; that is not a cancellation.
    owner.outcome = 'selected'
    owner.state = 'preview'
    // The preview gets its own budget, not what the system picker left.
    clearTimeout(owner.timer)
    owner.timer = setTimeout(expire, 120000)
    reply({ video: sources[0] })
  }

  session.setDisplayMediaRequestHandler((request, reply) => {
    invalidate()
    if (picker?.state !== 'display' || !live() || request.frame !== contents.mainFrame ||
        request.frame.url !== page || !request.userGesture || !request.videoRequested ||
        request.audioRequested !== picker.audio) return deny(reply)
    const owner = picker
    if (owner.source === 'portal') {
      return void shield(owner).then(() => {
        if (picker !== owner || owner.state !== 'display' || !live()) { unshield(owner.id); return deny(reply) }
        return acquirePortal(owner, reply)
      })
    }
    owner.state = 'used'
    const video = owner.video, answer = owner.audio ? { video, audio: 'loopback' } : { video }
    if (owner.source !== 'screen') return reply(answer)
    void shield(owner).then(() => {
      if (picker !== owner || owner.state !== 'used' || !live()) { unshield(owner.id); return deny(reply) }
      reply(answer)
    })
  })

  ipcMain.handle('capture', async (event, op, arg) => {
    if (!trusted(event)) return null
    if (op === 'release') {
      releaseScreen(arg?.id, false)
      return true
    }
    if (!live()) { reset(); return null }
    if (op === 'monitor') {
      invalidate()
      const guard = screens.get(arg?.id)
      if (!guard || guard.notify) return true
      return new Promise(resolve => { guard.notify = resolve })
    }
    if (op === 'open' && arg === undefined && !picker) {
      picker = { id: randomUUID(), state: 'choosing', revision: 0, timer: setTimeout(expire, 120000) }
      return { id: picker.id, systemAudio, portal }
    }
    if (!picker || arg?.id !== picker.id) return null
    const owner = picker
    if (op === 'watch' && !picker.notify) return new Promise(resolve => { picker.notify = resolve })
    // Resolves with a new revision after a display change, false on close.
    if (op === 'changes' && Number.isInteger(arg.seen)) {
      if (picker.revision > arg.seen) return picker.revision
      picker.changed?.(false)
      return new Promise(resolve => { picker.changed = resolve })
    }
    if (op === 'cancel') { close(false); return true }
    invalidate()
    // Try again after a failed start: back to choosing a source kind. Nothing
    // is granted here; the user lists and picks again from scratch.
    if (op === 'retry') {
      if (!['failed', 'choosing', 'stale'].includes(picker.state) || !live()) return null
      picker.state = 'choosing'
      picker.source = picker.video = picker.choices = picker.layout = picker.outcome = undefined
      picker.audio = false
      clearTimeout(picker.timer)
      picker.timer = setTimeout(expire, 120000)
      return true
    }
    if (picker.state === 'stale' && op !== 'list') return ['grant', 'finish', 'failed'].includes(op) ? 'changed' : null
    if (op === 'failed' && picker.state !== 'choosing') {
      // Device selection can fail before Chromium even asks for permission.
      // Keep the error dialog dismissible by reset, but revoke the grant now.
      picker.state = 'failed'
      picker.source = picker.video = picker.layout = undefined
      policy.audio?.release(picker.id)
      unshield(picker.id)
      // The failure sentence gets a normal picker budget, not what the
      // 10 s grant window left (it would close as "timed out" mid-read).
      clearTimeout(picker.timer)
      picker.timer = setTimeout(expire, 120000)
      return true
    }
    // Wayland: arm exactly one getDisplayMedia call from the user's click.
    // The portal picker opens inside that request (acquirePortal). Sound
    // (PipeWire, never the portal) is granted at Share ('sound').
    if (op === 'portal') {
      if (!portal || picker.state !== 'choosing' || portalPending) return null
      picker.choices = picker.video = picker.layout = picker.outcome = undefined
      picker.source = 'portal'
      picker.audio = false
      picker.state = 'armed'
      clearTimeout(picker.timer)
      picker.timer = setTimeout(expire, 10000)
      return true
    }
    // The previewed portal track ended, failed or was discarded before the
    // user confirmed it. Nothing was published; only a new click picks again.
    // Answers how the last system picker ended: 'selected' (picked, then
    // lost), 'cancelled', or 'busy' (an earlier system picker is still open).
    if (op === 'revoke') {
      if (picker.source !== 'portal' || picker.state === 'selecting') return null
      const outcome = picker.outcome ?? 'cancelled'
      void policy.audio?.grant(picker.id, { mode: 'none' })
      unshield(picker.id)
      picker.source = picker.audio = picker.outcome = undefined
      picker.state = 'choosing'
      clearTimeout(picker.timer)
      picker.timer = setTimeout(expire, 120000)
      return outcome
    }
    // Share was selected under the live preview: start the chosen sound, then
    // the renderer adds its track and finishes.
    if (op === 'sound') {
      const mode = audioMode(arg.audio)
      if (picker.source !== 'portal' || picker.state !== 'preview' || mode === null) return null
      const sound = await grantAudio(owner, mode, arg)
      if (picker !== owner || picker.state !== 'preview' || !live()) { policy.audio?.release(owner.id); return null }
      return sound.error ? sound.error === 'gone' ? 'audio-gone' : 'audio' : true
    }
    // The user confirmed the previewed live feed. Main never sees the track;
    // the renderer publishes that same track and nothing else.
    if (op === 'finish' && picker.source === 'portal') {
      if (picker.state !== 'preview' || !live()) return null
      close(true)
      return true
    }
    if (op === 'finish' && picker.state === 'used') {
      if (picker.source === 'screen' && picker.layout !== undefined) {
        const still = await confirm(picker.video, 'screen').catch(() => undefined)
        if (picker !== owner) return null
        invalidate()
        if (!still && picker.state === 'used') {
          picker.layout = ''
          invalidate()
        }
        if (picker.state === 'stale') return 'changed'
      }
      if (picker.state !== 'used' || !live()) return null
      if (picker.source === 'screen') screens.set(picker.id, { layout: picker.layout })
      close(true)
      return true
    }
    if (op === 'list' && picker.state === 'stale') picker.state = 'choosing'
    if (picker.state !== 'choosing') return null

    // Portal sources are never listed and granted later by stored ID ('portal').
    if (op === 'list' && kinds.includes(arg.source) && arg.source !== 'portal') {
      const { source } = arg
      const choices = new Map()
      picker.choices = choices
      picker.source = source
      picker.layout = undefined
      if (source === 'camera') return []
      // Keep native source IDs in main. A new list invalidates all old keys,
      // including a slow enumeration returning after a reset or tab switch.
      const types = [source]
      const revision = picker.revision
      if (source === 'screen') picker.layout = layoutOf()
      const sources = await desktopCapturer.getSources({ types, thumbnailSize: { width: 160, height: 90 } })
      if (picker !== owner || !trusted(event) || !live()) return null
      invalidate()
      // Displays changed while enumerating: these IDs may already be remapped.
      if (picker.revision !== revision) return picker.choices === undefined ? 'changed' : null
      if (picker.choices !== choices) return null
      const list = displays()
      const items = []
      for (const video of sources) {
        const kind = types.find(type => video.id.startsWith(`${type}:`))
        if (!kind || (kind === 'screen' && !mapped(video, list))) continue
        const key = randomUUID()
        choices.set(key, video)
        const item = { key, kind, label: video.name.slice(0, 200), preview: video.thumbnail.toDataURL() }
        if (kind === 'screen') item.display = describe(video, list)
        items.push(item)
      }
      if (picker.source !== 'screen') picker.layout = undefined
      return items
    }
    // The app a listed window belongs to (Windows), as a key of the app list
    // or null. The page never sees a window handle or process ID.
    if (op === 'owner') {
      const video = picker.source === 'window' && picker.choices?.get(arg.key)
      return video && policy.audio ? policy.audio.ownerOf(picker.id, video.id) : null
    }
    // audio: 'none' | 'system' | 'apps' (+ keys and wants from its app list).
    const mode = audioMode(arg.audio)
    if (op !== 'grant' || !picker.source || arg.source !== picker.source ||
        mode === null || typeof arg.key !== 'string') return null
    let sound = { via: null }
    if (picker.source === 'camera') {
      // Electron supplies media types, not device IDs, to the permission hook.
      // The trusted renderer requests this Chromium ID with an exact constraint.
      if (mode !== 'none' || !/^[0-9a-f]{64}$/.test(arg.key)) return null
      picker.choices = undefined
    } else {
      if (!picker.choices?.has(arg.key)) return null
      const chosen = picker.choices.get(arg.key)
      picker.choices = undefined
      picker.state = 'granting'
      const still = await confirm(chosen, picker.source).catch(() => undefined)
      if (picker !== owner || !trusted(event) || !live()) return null
      invalidate()
      if (picker.state === 'stale') return 'changed'
      if (picker.state !== 'granting') return null
      if (!still && picker.source === 'screen') {
        picker.layout = ''
        invalidate()
        return 'changed'
      }
      if (!still) {
        // The window closed. Its key is spent; the user picks from a fresh list.
        picker.state = 'choosing'
        return 'gone'
      }
      picker.video = still
      sound = await grantAudio(owner, mode, arg)
      const stale = picker !== owner || !trusted(event) || !live()
      if (!stale) invalidate()
      if (stale || picker.state !== 'granting') {
        policy.audio?.release(owner.id)
        return !stale && picker.state === 'stale' ? 'changed' : null
      }
      if (sound.error) {
        // The window's key is spent; the user picks again, or No sound.
        picker.state = 'choosing'
        return sound.error === 'gone' ? 'audio-gone' : 'audio'
      }
    }
    picker.audio = sound.via === 'loopback'
    picker.state = 'armed'
    clearTimeout(picker.timer)
    picker.timer = setTimeout(expire, 10000)
    return true
  })

  contents.on('did-start-navigation', reset)
  contents.on('render-process-gone', reset)
  contents.once('destroyed', () => {
    reset()
    for (const name of displayEvents) screen.removeListener(name, invalidate)
    ipcMain.removeHandler('capture')
  })
  return policy
}
