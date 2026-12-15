// Native helpers (global hold keys, per-app stream audio) are separate,
// replaceable files outside app.asar, never npm runtime dependencies:
//   packaged: <resources>/native/<file> (electron-builder extraResources)
//   source:   node_modules/<package>/prebuilds/<os>-x64/<file> (devDependencies)
// Only names in NATIVE resolve, only on x64 Linux/Windows, from those fixed
// directories: never PATH, the working directory or a page-supplied path.
// Symbolic links are refused at the file and every directory below the base
// (the base itself, resources/ or node_modules/, may be a link in a dev
// checkout). Optional pins (bytes, sha256) are checked when a lane sets them.
// Nothing is resolved or loaded at startup; workers call loadNative() when a
// feature is switched on, and activity() counts it for the smoke test.
import {lstatSync, readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {join, sep} from 'node:path'

export const NATIVE = Object.freeze({
  // libuiohook (LGPL-3.0-or-later) inside uiohook-napi (MIT): global hold keys.
  uiohook: Object.freeze({file: 'uiohook.node', package: 'uiohook-napi',
    source: Object.freeze({linux: 'prebuilds/linux-x64/uiohook-napi.node', win32: 'prebuilds/win32-x64/uiohook-napi.node'}), bytes: null, sha256: null}),
  // @vencord/venmic 7.2.5 (MPL-2.0): PipeWire per-app stream audio (Linux only),
  // extracted from the pinned npm tarball by `node scripts/build-native.mjs --venmic`.
  venmic: Object.freeze({file: 'venmic.node', package: null,
    source: Object.freeze({linux: 'build/native/linux-x64/venmic.node'}),
    bytes: 1339448, sha256: 'b9645bfb48380b2012e1ae7d074c05bf06df4bea87b1d9f8f596207a97e32eb1'}),
  // Our own process-loopback helper (Windows only), built by scripts/build-native.mjs.
  loopback: Object.freeze({file: 'soundstage-loopback.exe', package: null,
    source: Object.freeze({win32: 'build/native/win32-x64/soundstage-loopback.exe'}), bytes: null, sha256: null}),
})

const counts = {resolved: 0, loaded: 0}
// Smoke/diagnostics: a fresh start resolves and loads nothing.
export const activity = () => ({...counts})

// The app root: where main.mjs lives (inside app.asar when packaged).
const ROOT = import.meta.dirname
const packagedRoot = root => root.split(sep).some(part => part.endsWith('.asar'))

// {path} or {error, reason}; never throws. options are for tests only.
export function resolveNative(name, {platform = process.platform, arch = process.arch, root = ROOT,
  packaged = packagedRoot(root), resourcesPath = process.resourcesPath} = {}) {
  const entry = Object.hasOwn(NATIVE, name) ? NATIVE[name] : null
  if (!entry) return {error: 'Unavailable', reason: 'unknown'}
  if (arch !== 'x64' || !Object.hasOwn(entry.source, platform)) return {error: 'Unavailable', reason: 'platform'}
  let base, parts
  if (packaged) {
    if (typeof resourcesPath !== 'string' || !resourcesPath) return {error: 'Unavailable', reason: 'resources'}
    base = resourcesPath; parts = ['native', entry.file]
  } else if (entry.package) {
    base = join(root, 'node_modules'); parts = [...entry.package.split('/'), ...entry.source[platform].split('/')]
  } else {
    // Our own helper builds into the app root, not node_modules.
    base = root; parts = entry.source[platform].split('/')
  }
  if (parts.some(part => !part || part === '.' || part === '..')) return {error: 'Unavailable', reason: 'path'}
  let path = base
  try {
    for (let i = 0; i < parts.length; i++) {
      path = join(path, parts[i])
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) return {error: 'Unavailable', reason: 'symlink'}
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) return {error: 'Unavailable', reason: 'type'}
      if (i === parts.length - 1 && entry.bytes !== null && stat.size !== entry.bytes) return {error: 'Unavailable', reason: 'size'}
    }
  } catch { return {error: 'Unavailable', reason: 'missing'} }
  if (entry.sha256 !== null) {
    let digest
    try { digest = createHash('sha256').update(readFileSync(path)).digest('hex') } catch { return {error: 'Unavailable', reason: 'missing'} }
    if (digest !== entry.sha256) return {error: 'Unavailable', reason: 'digest'}
  }
  counts.resolved++
  return {path}
}

// Loads a resolved .node addon (in the process that will use it: a worker,
// never main for untrusted work). {module} or {error, reason}.
export function loadNative(name, options) {
  if (!NATIVE[name]?.file?.endsWith('.node')) return {error: 'Unavailable', reason: 'not-addon'}
  const found = resolveNative(name, options)
  if (found.error) return found
  try {
    const module = createRequire(import.meta.url)(found.path)
    counts.loaded++
    return {module}
  } catch { return {error: 'Unavailable', reason: 'load'} }
}
