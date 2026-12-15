// Vendor signalsmith-stretch (pitch-preserving time stretch, MIT) for the
// clip editor's slow motion / speed audio, from the exact npm tarball below
// (no npm install, no network: fetch it yourself with
// `npm pack signalsmith-stretch@1.3.2 --ignore-scripts`):
//   ui/vendor/signalsmith-stretch/SignalsmithStretch.mjs  byte for byte
//   ui/vendor/signalsmith-stretch/LICENSE                 upstream LICENSE.txt
// The npm tarball ships no licence file (package.json says "MIT"), so the
// upstream MIT text is vendored from the Git commit pinned below:
//   curl -o LICENSE.txt https://raw.githubusercontent.com/Signalsmith-Audio/signalsmith-stretch/88061fd4eda56a2353c5d65c74aa3f4ccf76f9da/LICENSE.txt
// The WASM is embedded (base64 data: URI, decoded without fetch), so it needs
// only 'wasm-unsafe-eval'. By default the library builds its AudioWorklet
// from a blob: URL, which the app CSP refuses: ui/editor/stretch.js sets
// SignalsmithStretch.moduleUrl to ui/editor/stretch-worklet.js (a 'self'
// module that imports this file and registers a corrected processor, see
// ui/editor/stretch-processor.js: upstream's buffer-mode copy breaks with
// more than one queued buffer), and the engine worker drives the same
// processor headless (no AudioContext).
//   node scripts/vendor-stretch.mjs --from <dir with the .tgz and LICENSE.txt>   write
//   node scripts/vendor-stretch.mjs --check                                      verify
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const dir = join(root, 'ui/vendor/signalsmith-stretch')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

const TARBALL = { file: 'signalsmith-stretch-1.3.2.tgz', version: '1.3.2', license: 'MIT', sha256: '345e774c8d5f680bc0156d788ff0f3f08d47bd307a8a262a7c0d5d887b230909' }
const LICENSE = { file: 'LICENSE.txt', commit: '88061fd4eda56a2353c5d65c74aa3f4ccf76f9da', sha256: 'ee2ef82481ffb445ecdd4b3a4c1f82c0cddb2da8fe39d8e8dc384fffb3e7f06f' }
// [vendored file, source, path]
const FILES = [
  ['SignalsmithStretch.mjs', 'tgz', 'package/SignalsmithStretch.mjs'],
  ['LICENSE', 'license', LICENSE.file],
]
const PINNED = {
  'SignalsmithStretch.mjs': '97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46',
  'LICENSE': 'ee2ef82481ffb445ecdd4b3a4c1f82c0cddb2da8fe39d8e8dc384fffb3e7f06f',
}

function untar(gz) {
  const tar = gunzipSync(gz), files = new Map()
  const field = (block, at, len) => block.subarray(at, at + len).toString('utf8').replace(/\0.*$/s, '')
  let pax = null
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512)
    if (header.every(b => b === 0)) break
    const size = parseInt(field(header, 124, 12).trim() || '0', 8), type = String.fromCharCode(header[156] || 48)
    const body = tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') { pax = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? null; continue }
    if (type === 'g') continue
    const prefix = field(header, 345, 155), name = pax ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100))
    pax = null
    if (type === '0' || type === '\0') files.set(name, Buffer.from(body))
  }
  return files
}
// Code the renderer runs may not compile strings, and may name a web address
// only in documentation links. The one blob: worklet path is dead code once
// moduleUrl is set (asserted below so an update can't hide a second one).
const DOC_HOSTS = new Set(['developer.mozilla.org'])
function audit(name, bytes) {
  if (!/\.m?js$/.test(name)) return
  const text = bytes.toString('utf8')
  for (const bad of [/\beval\s*\(/, /\bnew\s+Function\s*\(/, /\bimportScripts\s*\(/]) if (bad.test(text)) throw Error(`${name}: refused (${bad})`)
  const hosts = [...text.matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()).filter(h => !DOC_HOSTS.has(h))
  if (hosts.length) throw Error(`${name}: names a host (${[...new Set(hosts)].join(', ')})`)
  const blobs = text.split('URL.createObjectURL(').length - 1
  if (blobs !== 1 || !text.includes('let moduleUrl = createNode.moduleUrl;')) throw Error(`${name}: the worklet loader changed (moduleUrl override no longer provable)`)
  if (!text.includes('data:application/octet-stream;base64,')) throw Error(`${name}: the WASM is no longer embedded`)
}
const header = [
  'signalsmith-stretch: vendored by scripts/vendor-stretch.mjs',
  `  signalsmith-stretch ${TARBALL.version} (${TARBALL.license})  ${TARBALL.file}  ${TARBALL.sha256}`,
  `  LICENSE from github.com/Signalsmith-Audio/signalsmith-stretch@${LICENSE.commit}:LICENSE.txt  ${LICENSE.sha256}`,
  'Copied unmodified. Loaded through ui/editor/stretch-worklet.js / stretch.js (moduleUrl, no blob: worklet). sha256  file  <- source',
]

const check = process.argv.includes('--check')
const fromIndex = process.argv.indexOf('--from')
if (!check && fromIndex < 0) throw Error('Usage: vendor-stretch.mjs --from <dir with the npm tarball and LICENSE.txt> | --check')
const sources = {}
if (!check) {
  const from = process.argv[fromIndex + 1]
  const gz = readFileSync(join(from, TARBALL.file))
  if (sha(gz) !== TARBALL.sha256) throw Error(`${TARBALL.file}: sha256 ${sha(gz)} is not the pinned ${TARBALL.sha256}`)
  sources.tgz = untar(gz)
  const lic = readFileSync(join(from, LICENSE.file))
  if (sha(lic) !== LICENSE.sha256) throw Error(`${LICENSE.file}: sha256 ${sha(lic)} is not the pinned ${LICENSE.sha256}`)
  sources.license = new Map([[LICENSE.file, lic]])
}
const problems = [], lines = [...header]
for (const [name, from, source] of FILES) {
  const target = join(dir, name)
  let bytes
  if (check) {
    if (!existsSync(target)) { problems.push(`${name} missing`); continue }
    bytes = readFileSync(target)
  } else {
    bytes = sources[from].get(source)
    if (!bytes) throw Error(`${from} has no ${source}`)
    if (sha(bytes) !== PINNED[name]) throw Error(`${name}: sha256 ${sha(bytes)} is not the pinned ${PINNED[name]}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(target, bytes)
  }
  try { audit(name, bytes) } catch (err) { problems.push(err.message) }
  const digest = sha(bytes)
  if (check && PINNED[name] !== digest) problems.push(`${name}: sha256 ${digest} is not the pinned ${PINNED[name] || '(unpinned)'}`)
  lines.push(`${digest}  ${name}  <- ${from === 'tgz' ? TARBALL.file : `upstream@${LICENSE.commit.slice(0, 12)}`}:${source}`)
}
const manifest = lines.join('\n') + '\n', file = join(dir, 'MANIFEST.txt')
if (check) {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== manifest) problems.push('signalsmith-stretch/MANIFEST.txt is stale or edited')
  const extra = existsSync(dir) ? readdirSync(dir).filter(n => n !== 'MANIFEST.txt' && !FILES.some(f => f[0] === n)) : []
  if (extra.length) problems.push(`signalsmith-stretch: unexpected files ${extra.join(', ')}`)
} else { writeFileSync(file, manifest); console.log(manifest) }
if (problems.length) { console.error(problems.map(p => `- ${p}`).join('\n')); process.exit(1) }
if (check) console.log(`ui/vendor/signalsmith-stretch matches MANIFEST.txt and the pinned digests (${Object.keys(PINNED).length} files)`)
