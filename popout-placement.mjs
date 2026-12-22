import { readFileSync } from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'

// Where the native pop-out windows sit. A spot is remembered as a display plus
// a rect in fractions of that display's work area, so it survives resolution,
// scale and taskbar changes. Pop-outs have no identity worth storing: the
// first one opened takes slot 1, the next slot 2, and so on; the file holds
// geometry only. Moving windows is all this does: never media, focus or audio.
const MIN = { width: 360, height: 340 }
const SLOTS = 8, CASCADE = 32
// Displays report several changes per unplug, and the OS moves windows itself
// around the same time: act once after it is quiet, and never take those
// moves for the user's.
const TOPOLOGY = 400, SETTLE = 600, COMMIT = 700
const EVENTS = ['display-added', 'display-removed', 'display-metrics-changed']

const round = n => Math.round(n * 1e6) / 1e6
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const near = (a, b, by = 2) => ['x', 'y', 'width', 'height'].every(k => Math.abs(a[k] - b[k]) <= by)
export const inside = (b, area) => b.x >= area.x && b.y >= area.y &&
  b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height

export function clamp(b, area, min = MIN) {
  const width = Math.round(Math.min(Math.max(b.width, min.width), area.width))
  const height = Math.round(Math.min(Math.max(b.height, min.height), area.height))
  return { width, height,
    x: Math.round(Math.min(Math.max(b.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(b.y, area.y), area.y + area.height - height)) }
}
// The display showing most of a window, else the closest one to its center.
export function matching(b, displays) {
  const best = displays.reduce((top, d) => overlap(b, d.bounds) > overlap(b, top.bounds) ? d : top, displays[0])
  if (!best || overlap(b, best.bounds)) return best
  const x = b.x + b.width / 2, y = b.y + b.height / 2
  const away = ({ bounds: d }) => Math.hypot(Math.max(d.x - x, 0, x - d.x - d.width), Math.max(d.y - y, 0, y - d.y - d.height))
  return displays.reduce((top, d) => away(d) < away(top) ? d : top, best)
}
export function normalize(b, display, maximized = false) {
  const area = display.workArea, { x, y, width, height } = display.bounds
  return { display: { id: display.id, x, y, width, height }, maximized, size: { width: b.width, height: b.height },
    rect: { x: round((b.x - area.x) / area.width), y: round((b.y - area.y) / area.height),
      w: round(b.width / area.width), h: round(b.height / area.height) } }
}
// The same display by id; ids can change across restarts, so else the one
// with the same place and size. Undefined when it is not connected.
export const findDisplay = (ref, displays) => displays.find(d => d.id === ref.id) ??
  displays.find(d => near(d.bounds, ref, 0))
export function denormalize({ rect }, display, min) {
  const area = display.workArea
  return clamp({ x: area.x + rect.x * area.width, y: area.y + rect.y * area.height,
    width: rect.w * area.width, height: rect.h * area.height }, area, min)
}
// On another display than its own: the size is kept, and the spot is the same
// share of the free room there (a right edge stays a right edge).
export function transfer({ rect, size }, display, min) {
  const area = display.workArea, width = Math.min(size.width, area.width), height = Math.min(size.height, area.height)
  const share = (at, part) => part < 1 ? Math.min(1, Math.max(0, at / (1 - part))) : 0
  return clamp({ width, height, x: area.x + share(rect.x, rect.w) * (area.width - width),
    y: area.y + share(rect.y, rect.h) * (area.height - height) }, area, min)
}
// Never exactly on top of another pop-out: step down and right, wrapping to
// the display's top left when there is no room left.
export function cascade(b, taken, area) {
  let spot = b
  for (let i = 0; i <= taken.length && taken.some(t => Math.abs(t.x - spot.x) < 24 && Math.abs(t.y - spot.y) < 24); i++) {
    const next = { ...spot, x: spot.x + CASCADE, y: spot.y + CASCADE }
    spot = inside(next, area) ? next : clamp({ ...spot, x: area.x + CASCADE * i, y: area.y + CASCADE * i }, area)
  }
  return spot
}
export function cleanSlots(value) {
  const list = value?.v === 1 && Array.isArray(value.slots) ? value.slots.slice(0, SLOTS) : []
  const fraction = (n, low, high) => Number.isFinite(n) && n >= low && n <= high
  return Array.from(list, s => {
    const d = s?.display, r = s?.rect, z = s?.size
    if (!d || !r || !z || ![d.id, d.x, d.y, d.width, d.height, z.width, z.height].every(Number.isSafeInteger) ||
        z.width < 1 || z.height < 1 ||
        !fraction(r.x, -1, 1) || !fraction(r.y, -1, 1) || !fraction(r.w, 0.01, 2) || !fraction(r.h, 0.01, 2)) return null
    return { display: { id: d.id, x: d.x, y: d.y, width: d.width, height: d.height },
      rect: { x: r.x, y: r.y, w: r.w, h: r.h }, size: { width: z.width, height: z.height }, maximized: s.maximized === true }
  })
}

export async function writePlaces(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(value) + '\n') } finally { await handle.close() }
  await rename(temp, file).catch(async err => { await unlink(temp).catch(() => {}); throw err })
}

// canPlace: false on Wayland, where only the compositor positions windows; the
// size is still remembered and nothing is ever moved.
// size(display): for a window whose size follows its content (the Sound Deck);
// only its spot is taken from the file then.
export function createPlacement({ win, screen, file, canPlace = true, onOrphans = () => {}, platform = process.platform, min = MIN, size = null }) {
  /** @type {Map<any, {slot: number, home?: any, displaced: boolean, expected?: any, busy: number, timer?: any, after?: any}>} */
  const windows = new Map()
  let slots, pending = null, topology, listening = false, writing = Promise.resolve()

  function load() {
    if (slots) return
    try { slots = cleanSlots(JSON.parse(readFileSync(file, 'utf8'))) } catch { slots = [] }
  }
  function save() {
    const data = { v: 1, slots: Array.from(slots, s => s ?? null) }
    writing = writing.then(() => writePlaces(file, data)).catch(() => { /* not saved: this run still remembers */ })
  }
  const bounds = child => child.getNormalBounds()
  const restored = (home, display) => {
    const b = denormalize(home, display, min)
    return size ? clamp({ ...b, ...size(display) }, display.workArea, min) : b
  }
  const rehomed = (home, display) => transfer(size ? { ...home, size: size(display) } : home, display, min)
  const mainDisplay = displays => matching(win.getNormalBounds(), displays)
  const others = entry => [...windows].filter(([child, e]) => e !== entry && !child.isDestroyed() && !child.isMinimized()).map(([child]) => bounds(child))

  // Options for the next pop-out, called right before Electron creates it.
  function options() {
    load()
    const used = new Set([...windows.values()].map(e => e.slot))
    let slot = 0
    while (used.has(slot)) slot++
    const home = slots[slot] ?? undefined
    pending = { slot, home, displaced: false }
    const displays = screen.getAllDisplays()
    if (!home || !displays.length) return {}
    const own = findDisplay(home.display, displays), display = own ?? mainDisplay(displays)
    const target = own ? restored(home, own) : cascade(rehomed(home, display), others(), display.workArea)
    pending.displaced = !own
    pending.target = target
    return canPlace ? target : { width: target.width, height: target.height }
  }

  // Moves made here are expected: the window manager may adjust them slightly
  // (title bars on X11), and the result is never saved as the user's choice.
  function place(child, entry, target) {
    entry.busy = Date.now() + SETTLE
    clearTimeout(entry.timer)
    clearTimeout(entry.after)
    if (child.isMaximized()) child.unmaximize()
    child.setBounds(target)
    // Windows scales the size for the old display when a window crosses to one
    // with another scale: the second call is measured on the new display.
    if (platform === 'win32') child.setBounds(target)
    settled(child, entry, target)
  }
  function settled(child, entry, target) {
    entry.expected = target
    entry.after = setTimeout(() => {
      if (child.isDestroyed()) return
      const b = entry.expected = bounds(child), display = matching(b, screen.getAllDisplays())
      // Never moved by the user: known in memory only, so that an unplugged
      // monitor is recognised for this window too.
      if (!entry.home && display) entry.home = normalize(b, display)
    }, SETTLE - 50)
  }
  function remember(child, entry, b, displays = screen.getAllDisplays()) {
    const display = matching(b, displays)
    if (!display) return
    entry.home = normalize(b, display, child.isMaximized())
    entry.displaced = false
    while (slots.length < entry.slot) slots.push(null)
    if (entry.slot < SLOTS) {
      slots[entry.slot] = entry.home
      save()
    }
  }
  // A move or resize that came to rest: the user's, unless we or a display
  // change just caused it.
  function commit(child, entry) {
    clearTimeout(entry.timer)
    entry.timer = undefined
    if (child.isDestroyed() || topology || Date.now() < entry.busy || child.isMinimized() || child.isFullScreen()) return
    const b = bounds(child)
    if (entry.expected && near(b, entry.expected) && child.isMaximized() === !!entry.home?.maximized) return
    remember(child, entry, b)
    entry.expected = b
  }

  function adopt(child) {
    load()
    const { slot = windows.size, home, displaced = false, target } = pending ?? {}
    pending = null
    const entry = { slot, home, displaced, busy: Date.now() + SETTLE }
    windows.set(child, entry)
    if (!listening) {
      listening = true
      for (const name of EVENTS) screen.on(name, changed)
    }
    if (target && canPlace && !near(bounds(child), target)) place(child, entry, target)
    else settled(child, entry, target)
    // A pop-out you had maximized on another monitor fills it again.
    if (home?.maximized && !displaced) child.maximize()
    const note = () => {
      if (Date.now() < entry.busy || topology) return
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => commit(child, entry), COMMIT)
    }
    for (const name of ['move', 'resize', 'maximize', 'unmaximize']) child.on(name, note)
    // Skipped while minimized: check again once it is back.
    child.on('restore', () => { if (canPlace) check(child, entry, screen.getAllDisplays()) })
    child.on('close', () => { if (entry.timer) commit(child, entry) })
    child.once('closed', () => {
      clearTimeout(entry.timer)
      clearTimeout(entry.after)
      windows.delete(child)
      if (windows.size || !listening) return
      listening = false
      clearTimeout(topology)
      topology = undefined
      for (const name of EVENTS) screen.off(name, changed)
    })
  }

  // Full screen must end before the window can move; its place follows.
  function settleAt(child, entry, target, then = () => {}) {
    const go = () => { if (!child.isDestroyed()) { place(child, entry, target); then() } }
    if (!child.isFullScreen()) return go()
    entry.busy = Date.now() + SETTLE
    child.once('leave-full-screen', () => setImmediate(go))
    child.setFullScreen(false)
  }
  // 'orphaned' when it was just moved off a display that is gone, 'home' when
  // it went back to one.
  function check(child, entry, displays) {
    if (child.isDestroyed() || child.isMinimized() || !displays.length) return
    const { home } = entry
    const own = home && findDisplay(home.display, displays)
    if (own && entry.displaced) {
      // Its monitor is back (replugged or awake): return it there.
      entry.displaced = false
      settleAt(child, entry, restored(home, own), () => { if (home.maximized) child.maximize() })
      return 'home'
    }
    if (own || !home) {
      if (child.isFullScreen() || child.isMaximized()) return
      const b = bounds(child), { workArea } = matching(b, displays)
      if (!inside(b, workArea)) place(child, entry, clamp(b, workArea, min))
      return
    }
    if (entry.displaced) {
      const b = bounds(child), { workArea } = matching(b, displays)
      if (!child.isFullScreen() && !inside(b, workArea)) place(child, entry, clamp(b, workArea, min))
      return
    }
    // Orphaned: same relative spot on the main window's display. The place on
    // the missing monitor stays remembered.
    entry.displaced = true
    const display = mainDisplay(displays)
    settleAt(child, entry, cascade(rehomed(home, display), others(entry), display.workArea))
    return 'orphaned'
  }
  function changed() {
    for (const entry of windows.values()) {
      clearTimeout(entry.timer)
      entry.timer = undefined
      entry.busy = Date.now() + TOPOLOGY + SETTLE
    }
    clearTimeout(topology)
    topology = setTimeout(() => {
      topology = undefined
      if (!canPlace) return
      const displays = screen.getAllDisplays()
      const moved = [...windows].map(([child, entry]) => check(child, entry, displays))
      const orphaned = moved.filter(what => what === 'orphaned').length
      // 0: the screen is back, so a notice about it is out of date.
      if (orphaned || moved.includes('home')) onOrphans(orphaned)
    }, TOPOLOGY)
  }
  // Every pop-out onto the main window's display. Ones already fully there
  // stay put and are only raised. This is the user's choice: it is remembered.
  function gather() {
    const displays = screen.getAllDisplays()
    if (!canPlace || !displays.length) return { open: windows.size, moved: 0 }
    const display = mainDisplay(displays), area = display.workArea, taken = []
    let moved = 0
    const away = []
    for (const [child, entry] of windows) {
      if (child.isDestroyed()) continue
      if (child.isMinimized()) child.restore()
      const b = bounds(child)
      if (matching(b, displays).id === display.id && (inside(b, area) || child.isFullScreen() || child.isMaximized())) {
        taken.push(b)
        child.moveTop()
      } else away.push([child, entry, b])
    }
    for (const [child, entry, b] of away) {
      const target = cascade(transfer(normalize(b, matching(b, displays)), display), taken, area)
      taken.push(target)
      settleAt(child, entry, target, () => {
        remember(child, entry, target, displays)
        child.moveTop()
      })
      moved++
    }
    return { open: windows.size, moved }
  }
  function flush() {
    for (const [child, entry] of windows) if (entry.timer) commit(child, entry)
  }
  return { options, adopt, gather, flush, get size() { return windows.size }, saved: () => writing }
}
