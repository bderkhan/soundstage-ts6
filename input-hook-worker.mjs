// "Soundstage Input": the global key hook, alone in an Electron utility
// process (hotkeys.mjs starts it only while connected with a key to listen
// for, and kills it when that ends). It loads uiohook-napi's prebuilt addon
// (libuiohook: Windows low-level hooks, X11 XRecord) through native.mjs.
//
// Privacy: the hook sees every key and mouse event of the session. This
// process keeps an allowlist of bound key codes and mouse buttons; every
// other event (all typing, moves, wheel) returns at the first line, before
// anything is stored or sent. It never logs, keeps no history, and posts
// only {id, down} for a bound action. Messages in: {op:'bind', binds},
// {op:'spare', code, down} and {op:'stop'}; out: {ready} | {error} | {id, down}.
// spare (Windows): presses one of F13 to F24, which main has registered as a
// hotkey for that moment (hotkeys.mjs comeForward). No other key can be sent.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {sep} from 'node:path'
import {resolveNative, loadNative} from './native.mjs'

// uiohook-napi@1.5.5 prebuilds (npm tarball sha512-oSlTdnEC…), exact bytes.
const PINS = {
  linux: {bytes: 69984, sha256: '8725ed2668b6f48e711ed8bb861106bc3b77eebddd76d02226f2c6e8704b687c'},
  win32: {bytes: 173056, sha256: 'ee68f046628d2e4406d8aa85c6489ad06578b64a0e19ed64822bd22e7c473b85'},
}
// libuiohook event types (uiohook-napi EventType).
const KEY_DOWN = 4, KEY_UP = 5, MOUSE_DOWN = 7, MOUSE_UP = 8
// Modifier families, by uiohook key code, so a bound modifier key does not
// count as its own extra modifier.
const FAMILY = {0x1d: 'ctrl', 0xe1d: 'ctrl', 0x38: 'alt', 0xe38: 'alt', 0x2a: 'shift', 0x36: 'shift', 0xe5b: 'meta', 0xe5c: 'meta'}
const MODS = ['ctrl', 'shift', 'alt', 'meta']
// F13 to F24.
const SPARE = new Set([0x5b, 0x5c, 0x5d, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b])

// One code per numpad key, NumLock on or off. Off, libuiohook adds 0xee00;
// only 5 on Windows arrives as Clear (0xe04c).
const numpad = code => (code & 0xff00) === 0xee00 ? code & 0xff : code === 0xe04c ? 0x4c : code

const port = process.parentPort
let lib = null, started = false
// 'k<code>' | 'm<button>' -> [{id, mods:Set, hold, exact}]
let binds = new Map()
// Ids sent down, and the bound keys that are down (autorepeat).
const down = new Set(), keysDown = new Set()

function load() {
  const pin = PINS[process.platform]
  const found = pin && resolveNative('uiohook')
  if (!found || found.error) return false
  // Source runs load straight from node_modules: only the exact pinned npm
  // prebuild. Packaged builds load resources/native/uiohook.node, which the
  // user may replace with a rebuilt libuiohook (LGPL-3.0); CI pins that copy.
  if (found.path.includes(`${sep}node_modules${sep}`)) {
    try {
      const bytes = readFileSync(found.path)
      if (bytes.length !== pin.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) return false
    } catch { return false }
  }
  const loaded = loadNative('uiohook')
  if (loaded.error) return false
  lib = loaded.module
  return typeof lib.start === 'function' && typeof lib.stop === 'function'
}

function modsMatch(bind, e, code) {
  const own = FAMILY[code]
  for (const m of MODS) {
    const pressed = m !== own && e[m + 'Key'] === true
    // Holds tolerate extra modifiers (Shift to run while talking); presses
    // and the deck's opening key are exact.
    if (bind.mods.has(m) ? !pressed : pressed && bind.exact) return false
  }
  return true
}

function onEvent(e) {
  const type = e?.type
  let key, code
  if (type === KEY_DOWN || type === KEY_UP) { code = numpad(e.keycode); key = 'k' + code }
  else if (type === MOUSE_DOWN || type === MOUSE_UP) key = 'm' + e.button
  else return
  const list = binds.get(key)
  if (!list) return
  const pressed = type === KEY_DOWN || type === MOUSE_DOWN, repeat = keysDown.has(key)
  if (pressed) keysDown.add(key); else keysDown.delete(key)
  for (const bind of list) {
    if (pressed) {
      // Key autorepeat: one edge per physical press. Adding Ctrl to a key that
      // is already down is not a press of Ctrl with that key.
      if (down.has(bind.id) || (repeat && bind.exact) || !modsMatch(bind, e, code)) continue
      down.add(bind.id)
      port.postMessage({id: bind.id, down: true})
    } else if (down.delete(bind.id) && bind.hold) port.postMessage({id: bind.id, down: false})
  }
}

function setBinds(list) {
  const next = new Map()
  for (const b of Array.isArray(list) ? list : []) {
    if (typeof b?.id !== 'string' || !/^[a-z][a-zA-Z0-9]{0,15}$/.test(b.id)) continue
    let key
    if (b.kind === 'key' && Number.isInteger(b.code) && b.code > 0 && b.code <= 0xffff) key = 'k' + b.code
    else if (b.kind === 'mouse' && [3, 4, 5].includes(b.button)) key = 'm' + b.button
    else continue
    const mods = new Set(Array.isArray(b.mods) ? b.mods.filter(m => MODS.includes(m)) : [])
    if (!next.has(key)) next.set(key, [])
    next.get(key).push({id: b.id, mods, hold: b.hold === true, exact: b.exact === true || b.hold !== true})
  }
  const ids = new Set([...next.values()].flat().map(b => b.id))
  // An action no longer bound is released by main; just forget its state.
  for (const id of [...down]) if (!ids.has(id)) down.delete(id)
  for (const key of [...keysDown]) if (!next.has(key)) keysDown.delete(key)
  binds = next
}

port.on('message', ({data}) => {
  if (data?.op === 'stop') {
    try { if (started) lib.stop() } catch { /* exiting anyway */ }
    process.exit(0)
  }
  if (data?.op === 'spare') {
    // libuiohook: 1 presses, 2 lets go.
    if (started && process.platform === 'win32' && SPARE.has(data.code)) { try { lib.keyTap(data.code, data.down === true ? 1 : 2) } catch { /* main goes on without it */ } }
    return
  }
  if (data?.op !== 'bind') return
  setBinds(data.binds)
  if (started) return
  if (!lib && !load()) { port.postMessage({error: 'load'}); return void setTimeout(() => process.exit(1), 50) }
  try { lib.start(onEvent); started = true }
  catch { port.postMessage({error: 'start'}); return void setTimeout(() => process.exit(1), 50) }
  port.postMessage({ready: true})
})
