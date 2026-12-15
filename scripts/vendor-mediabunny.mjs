// Vendor the media libraries the Media Studio runs in the renderer, from the
// exact npm tarballs below (no npm install, no network: fetch them yourself
// with `npm pack mediabunny@1.66.7 @mediabunny/aac-encoder@1.66.7
// @hevcjs/core@1.9.3 @hevcjs/mediabunny-plugin@0.2.0`):
//   ui/vendor/mediabunny/  mediabunny 1.66.7 (MPL-2.0) and its AAC encoder
//                          (MPL-2.0 wrapper + FFmpeg AAC in WASM, LGPL-2.1)
//   ui/vendor/hevcjs/      @hevcjs/core 1.9.3 + @hevcjs/mediabunny-plugin 0.2.0
//                          (MIT): H.265 decoding where the platform has none
// Files are copied byte for byte, except two import specifiers rewritten to
// relative paths (a sandboxed page has no bare-module resolution):
//   mediabunny-aac-encoder.min.mjs  "mediabunny"           -> "./mediabunny.min.mjs"
//   hevcjs/index.js                 "mediabunny"           -> "../mediabunny/mediabunny.min.mjs"
//                                   "@hevcjs/core/decoder" -> "./core/decoder-entry.js"
// Workers load from these files ('self'), never blob:, when the page sets
// globalThis[Symbol.for('mediabunny:workerUrl')],
// globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')] and passes
// registerHevcDecoder({workerUrl}) (see the README in the MANIFEST header).
//   node scripts/vendor-mediabunny.mjs --from <dir with the 4 .tgz>   write
//   node scripts/vendor-mediabunny.mjs --check                        verify
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const vendor = join(root, 'ui/vendor')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// The tarballs as published on npm (sha256 of the .tgz file).
const PACKAGES = {
  mediabunny: { file: 'mediabunny-1.66.7.tgz', version: '1.66.7', license: 'MPL-2.0', sha256: '4183287ab2c9b12bea6a90bc73f5aadf1602b09a19c558ae42df03c93cab14e2' },
  aac: { file: 'mediabunny-aac-encoder-1.66.7.tgz', name: '@mediabunny/aac-encoder', version: '1.66.7', license: 'MPL-2.0 (wrapper), LGPL-2.1-or-later (FFmpeg AAC encoder in WASM)', sha256: 'e88685b53c2fac7be570e6db5b873d2592738fb9e2de5c856c74911144041dc5' },
  core: { file: 'hevcjs-core-1.9.3.tgz', name: '@hevcjs/core', version: '1.9.3', license: 'MIT', sha256: 'e18ca5adfb37b0c75b7b1845c20f6fae2a91cfb0c47255c78ca6a16879419e4d' },
  plugin: { file: 'hevcjs-mediabunny-plugin-0.2.0.tgz', name: '@hevcjs/mediabunny-plugin', version: '0.2.0', license: 'MIT', sha256: '97c7006156174a6fa983ddd86fa04a20297ae900ab9ceb7919f9a560574ff90f' },
}
// [vendored file, package, path in the tarball, import rewrites [from, to, count]]
const FILES = {
  mediabunny: [
    ['mediabunny.min.mjs', 'mediabunny', 'package/dist/bundles/mediabunny.min.mjs', []],
    ['mediabunny.worker.js', 'mediabunny', 'package/dist/bundles/mediabunny.worker.js', []],
    ['LICENSE', 'mediabunny', 'package/LICENSE', []],
    ['mediabunny-aac-encoder.min.mjs', 'aac', 'package/dist/bundles/mediabunny-aac-encoder.min.mjs', [['from"mediabunny"', 'from"./mediabunny.min.mjs"', 2]]],
    ['mediabunny-aac-encoder.worker.js', 'aac', 'package/dist/bundles/mediabunny-aac-encoder.worker.js', []],
    ['licenses/ffmpeg/COPYING.LGPLv2.1', 'aac', 'package/licenses/ffmpeg/COPYING.LGPLv2.1', []],
    // Renamed from LICENSE.md: the app package drops every *.md file.
    ['licenses/ffmpeg/LICENSE.txt', 'aac', 'package/licenses/ffmpeg/LICENSE.md', []],
  ],
  hevcjs: [
    ['index.js', 'plugin', 'package/dist/index.js', [['from "mediabunny"', 'from "../mediabunny/mediabunny.min.mjs"', 1], ['from "@hevcjs/core/decoder"', 'from "./core/decoder-entry.js"', 1]]],
    ['decode-worker.js', 'plugin', 'package/dist/decode-worker.js', []],
    ['LICENSE', 'plugin', 'package/LICENSE', []],
    ['core/decoder-entry.js', 'core', 'package/dist/decoder-entry.js', []],
    ['core/chunk-M6WO4WIK.js', 'core', 'package/dist/chunk-M6WO4WIK.js', []],
    ['core/LICENSE', 'core', 'package/LICENSE', []],
    ['hevc-decode.js', 'core', 'package/dist/wasm/hevc-decode.js', []],
    ['hevc-decode.wasm', 'core', 'package/dist/wasm/hevc-decode.wasm', []],
  ],
}
// sha256 of every vendored file (after the rewrites), pinned here so --check
// also catches a MANIFEST edited together with the files. The first four
// match the files the plan-media-studio-026 probes ran (F10, F13, B1.1).
const PINNED = {
  'mediabunny/mediabunny.min.mjs': 'd531d133181dd8e93b36dff812f6a308a543b2833f1cd3a820b9e4015fe2f1ab',
  'mediabunny/mediabunny.worker.js': '13909378822229ded043761e5a16159c2ce8c431c176f3370d87f7f9e8221732',
  'mediabunny/LICENSE': '3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04',
  'mediabunny/mediabunny-aac-encoder.min.mjs': 'fe3cadb6f06db90aac7aabc3a89d14a5473f71ff8a29556cf381b2988476e037',
  'mediabunny/mediabunny-aac-encoder.worker.js': 'd4e60010ff12b0ebc1c06e6866b1183542b36498396e6a1a1f94d992b5c0d968',
  'mediabunny/licenses/ffmpeg/COPYING.LGPLv2.1': '246041b6ecf9bc32d718a62c57877c78b5eb397b6467e74ed7ae2626ab189c30',
  'mediabunny/licenses/ffmpeg/LICENSE.txt': 'e6dc72d5665a1ebd6dcc841de59278dad4ca77ecc47b03f1064a55c3e9ea8bb8',
  'hevcjs/index.js': '13032f77625abb4ded88d0ed568d33082dbe2d150a0224d17f1e83de6fd3065d',
  'hevcjs/decode-worker.js': '6c258b94d60fdea9726a0a3829bfc644323046d4a4c32c40a8d8de650fb532e3',
  'hevcjs/LICENSE': '1ff077415cb184d945fe9533f3e49423b6fb40f3f855631b5f8e3eeeaa6554a0',
  'hevcjs/core/decoder-entry.js': '52bc46311a54b7dd3228f1fc1a68257bc9c818ee194c5a7bb5b085ebb5c656e8',
  'hevcjs/core/chunk-M6WO4WIK.js': 'bb1684339a4bac970b81ea141a0e8af8eeb2ab9431506c51f2a2db881d7b6c9a',
  'hevcjs/core/LICENSE': '1ff077415cb184d945fe9533f3e49423b6fb40f3f855631b5f8e3eeeaa6554a0',
  'hevcjs/hevc-decode.js': '12401d76a5063082b9fd1e87ce1069c3ac73d45c2d4e434e32499755b19a99eb',
  'hevcjs/hevc-decode.wasm': '450601a71473125e772f01437877eb97abcb3a55332553e205f352f500208a1d',
}

// A ustar/pax reader for npm tarballs: regular files only, by full path.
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
function rewrite(bytes, rules, label) {
  let text = bytes.toString('utf8')
  for (const [from, to, count] of rules) {
    const found = text.split(from).length - 1
    if (found !== count) throw Error(`${label}: expected ${count} × ${from}, found ${found}`)
    text = text.split(from).join(to)
  }
  return Buffer.from(text, 'utf8')
}
// Code the renderer runs may not compile strings, and may name a web address
// only in licence headers and error-message links to specifications/docs.
const DOC_HOSTS = new Set(['mozilla.org', 'www.w3.org', 'aomediacodec.github.io', 'www.webmproject.org', 'emscripten.org'])
function audit(name, bytes) {
  if (!/\.(m?js)$/.test(name)) return
  const text = bytes.toString('utf8')
  for (const bad of [/\beval\s*\(/, /\bnew\s+Function\s*\(/]) if (bad.test(text)) throw Error(`${name}: refused (${bad})`)
  const hosts = [...text.matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()).filter(h => !DOC_HOSTS.has(h))
  if (hosts.length) throw Error(`${name}: names a host (${[...new Set(hosts)].join(', ')})`)
}
const header = dir => {
  const used = [...new Set(FILES[dir].map(f => f[1]))]
  return [`${dir}: vendored by scripts/vendor-mediabunny.mjs from these npm tarballs (sha256 of the .tgz):`,
    ...used.map(k => `  ${PACKAGES[k].name ?? 'mediabunny'} ${PACKAGES[k].version} (${PACKAGES[k].license})  ${PACKAGES[k].file}  ${PACKAGES[k].sha256}`),
    'Copied unmodified except the import rewrites listed in the script. sha256  file  <- source']
}
function listDir(dir) {
  const out = []
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : out.push(relative(join(vendor, dir), p).split('\\').join('/')) } }
  if (existsSync(join(vendor, dir))) walk(join(vendor, dir))
  return out.sort()
}

const check = process.argv.includes('--check')
const fromIndex = process.argv.indexOf('--from')
if (!check && fromIndex < 0) throw Error('Usage: vendor-mediabunny.mjs --from <dir with the npm tarballs> | --check')
const tarballs = {}
if (!check) {
  const from = process.argv[fromIndex + 1]
  for (const [key, p] of Object.entries(PACKAGES)) {
    const gz = readFileSync(join(from, p.file))
    if (sha(gz) !== p.sha256) throw Error(`${p.file}: sha256 ${sha(gz)} is not the pinned ${p.sha256}`)
    tarballs[key] = untar(gz)
  }
}
const problems = []
for (const dir of Object.keys(FILES)) {
  const lines = header(dir)
  for (const [name, pkg, source, rules] of FILES[dir]) {
    const target = join(vendor, dir, name), id = `${dir}/${name}`
    let bytes
    if (check) {
      if (!existsSync(target)) { problems.push(`${id} missing`); continue }
      bytes = readFileSync(target)
    } else {
      const raw = tarballs[pkg].get(source)
      if (!raw) throw Error(`${PACKAGES[pkg].file} has no ${source}`)
      bytes = rules.length ? rewrite(raw, rules, id) : raw
      if (sha(bytes) !== PINNED[id]) throw Error(`${id}: sha256 ${sha(bytes)} is not the pinned ${PINNED[id]}`)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, bytes)
    }
    try { audit(id, bytes) } catch (err) { problems.push(err.message) }
    const digest = sha(bytes)
    if (check && PINNED[id] !== digest) problems.push(`${id}: sha256 ${digest} is not the pinned ${PINNED[id] || '(unpinned)'}`)
    lines.push(`${digest}  ${name}  <- ${PACKAGES[pkg].file}:${source}${rules.length ? ' (imports rewritten)' : ''}`)
  }
  const manifest = lines.join('\n') + '\n', file = join(vendor, dir, 'MANIFEST.txt')
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== manifest) problems.push(`${dir}/MANIFEST.txt is stale or edited`)
    const extra = listDir(dir).filter(n => n !== 'MANIFEST.txt' && !FILES[dir].some(f => f[0] === n))
    if (extra.length) problems.push(`${dir}: unexpected files ${extra.join(', ')}`)
  } else writeFileSync(file, manifest)
  if (!check) console.log(manifest)
}
if (problems.length) { console.error(problems.map(p => `- ${p}`).join('\n')); process.exit(1) }
if (check) console.log(`ui/vendor/mediabunny and ui/vendor/hevcjs match MANIFEST.txt and the pinned digests (${Object.keys(PINNED).length} files)`)
