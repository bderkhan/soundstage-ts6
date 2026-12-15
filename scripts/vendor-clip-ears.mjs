// Vendor the offline "clip that" listener (Clip Ears, a utility process run
// by clip-ears.mjs) from exact upstream files: no npm install, no network at
// build or run time. Fetch the inputs yourself into one folder:
//   npm pack sherpa-onnx@2.0.4 opus-decoder@0.7.12 @wasm-audio-decoders/common@9.0.7
//   https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2
//     (extract it there: tar -xjf ...; Node has no bzip2, so the extracted
//     files are pinned one by one below)
//   licenses/sherpa-onnx-v2.0.4-LICENSE  https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/LICENSE
//   licenses/opus-v1.5.2-COPYING         https://raw.githubusercontent.com/xiph/opus/v1.5.2/COPYING
//   licenses/simple-yenc-LICENSE         https://raw.githubusercontent.com/eshaz/simple-yenc/master/LICENSE
// Result, vendor/clip-ears/ (main-process only; packaged unpacked, see
// clip-ears-worker.mjs):
//   sherpa-onnx/   sherpa-onnx 2.0.4 (Apache-2.0): the WASM Node build and
//                  its keyword-spotter wrapper, copied unmodified
//   kws-model/     sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01
//                  (Apache-2.0): the int8 transducer + tokens, unmodified
//   opus-decoder/  opus-decoder 0.7.12 (MIT; libopus BSD-3-Clause, simple-yenc
//                  MIT, puff zlib): the UMD bundle with ONE rewrite, its
//                  optional browser-worker dependency replaced by an empty
//                  class (Clip Ears decodes in its own process, never in a
//                  Web Worker):  require("@eshaz/web-worker") -> class{}
//   node scripts/vendor-clip-ears.mjs --from <dir>   write
//   node scripts/vendor-clip-ears.mjs --check        verify (CI)
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const vendor = join(root, 'vendor/clip-ears')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const MODEL = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'

// Inputs as published (sha256 of each file as downloaded).
const INPUTS = {
  sherpa: { file: 'sherpa-onnx-2.0.4.tgz', what: 'sherpa-onnx 2.0.4 (Apache-2.0)', sha256: '93ce683c7464732dc245a7a75574d4195da429b5229015364b91b34da8fcc879' },
  opus: { file: 'opus-decoder-0.7.12.tgz', what: 'opus-decoder 0.7.12 (MIT)', sha256: 'da533b53ee80a0c98c58f2ea9e37221c21025145f0b0037def38ae1a31c3d5dc' },
  common: { file: 'common-9.0.7.tgz', what: '@wasm-audio-decoders/common 9.0.7 (MIT; puff zlib)', sha256: '052220a48a739f2de5419d35dd393ebd89b06ffa2b69f4e9cd6742bfd7c37070' },
  model: { file: `${MODEL}.tar.bz2`, what: `${MODEL} (Apache-2.0)`, sha256: 'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a', optional: true },
  sherpaLicense: { file: 'licenses/sherpa-onnx-v2.0.4-LICENSE', what: 'k2-fsa/sherpa-onnx v2.0.4 LICENSE', sha256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' },
  opusCopying: { file: 'licenses/opus-v1.5.2-COPYING', what: 'xiph/opus v1.5.2 COPYING', sha256: '01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551' },
  yencLicense: { file: 'licenses/simple-yenc-LICENSE', what: 'eshaz/simple-yenc LICENSE', sha256: 'ce44a03cf2ded9cf1d326c5ffb20a29245375dd1b9f1e95e59cd275c24c00533' },
}
// [vendored file, input, path inside it (tarball member, model file, or ''), rewrites [from, to, count]]
const FILES = [
  ['sherpa-onnx/sherpa-onnx-wasm-nodejs.js', 'sherpa', 'package/sherpa-onnx-wasm-nodejs.js', []],
  ['sherpa-onnx/sherpa-onnx-wasm-nodejs.wasm', 'sherpa', 'package/sherpa-onnx-wasm-nodejs.wasm', []],
  ['sherpa-onnx/sherpa-onnx-kws.js', 'sherpa', 'package/sherpa-onnx-kws.js', []],
  ['sherpa-onnx/LICENSE', 'sherpaLicense', '', []],
  ['kws-model/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx', 'model', 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx', []],
  ['kws-model/decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx', 'model', 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx', []],
  ['kws-model/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx', 'model', 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx', []],
  ['kws-model/tokens.txt', 'model', 'tokens.txt', []],
  // The model card says "license: Apache License 2.0"; the archive ships no
  // licence text, so the Apache-2.0 text of the same project goes with it.
  ['kws-model/LICENSE', 'sherpaLicense', '', []],
  ['opus-decoder/opus-decoder.min.js', 'opus', 'package/dist/opus-decoder.min.js', [['require("@eshaz/web-worker")', 'class{}', 1]]],
  ['opus-decoder/COPYING.libopus', 'opusCopying', '', []],
  ['opus-decoder/LICENSE.simple-yenc', 'yencLicense', '', []],
  ['opus-decoder/NOTICE.puff', 'common', 'package/src/puff/puff.h', 'puff'],
  ['opus-decoder/LICENSE', 'opus', 'package/package.json', 'mit'],
]
// sha256 of every vendored file (after the rewrite), pinned so --check also
// catches a MANIFEST edited together with the files. The WASM, the model and
// tokens match the files the voice-clip-trigger-026 probes measured.
const PINNED = {
  'sherpa-onnx/sherpa-onnx-wasm-nodejs.js': '677afa67e4d3e7ef32bf11af62b62a73fd966b977bf0a25bf52106f87e1a1d3f',
  'sherpa-onnx/sherpa-onnx-wasm-nodejs.wasm': '9c3a0caf3091c02b0027c5dfae4253bf9acecee3cd239008a46c0d6afe700b6a',
  'sherpa-onnx/sherpa-onnx-kws.js': '1f136505992ae7b2ae758866869a740670eb0b15fe68ad98e880d24ea6c9f857',
  'sherpa-onnx/LICENSE': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
  'kws-model/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': '1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678',
  'kws-model/decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a',
  'kws-model/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c',
  'kws-model/tokens.txt': 'fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53', // gitleaks:allow (sha256 of the model's word-piece list)
  'kws-model/LICENSE': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
  'opus-decoder/opus-decoder.min.js': '5860f0288afb06105c7685d88e464b822db07dfc4fa0456973452829bcc47692',
  'opus-decoder/COPYING.libopus': '01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551',
  'opus-decoder/LICENSE.simple-yenc': 'ce44a03cf2ded9cf1d326c5ffb20a29245375dd1b9f1e95e59cd275c24c00533',
  'opus-decoder/NOTICE.puff': 'b63a82ec6a1be554ab3c286f6c62a40ffb0194a478ebe117f27274b0246d4d59',
  'opus-decoder/LICENSE': 'ad872fe36ef05f3e8d1e910b08ce724792ed730912ed74b4bb59a2d5a553b930',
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
// puff.h's licence block (zlib licence), byte for byte up to its closing */.
function puffNotice(header) {
  const text = header.toString('utf8'), end = text.indexOf('*/')
  if (!text.startsWith('/* puff.h') || end < 0 || !/Mark Adler/.test(text.slice(0, end))) throw Error('puff.h: licence block not found')
  return Buffer.from(text.slice(0, end + 2) + '\n', 'utf8')
}
// opus-decoder declares "license": "MIT" in package.json, and its upstream
// repository (eshaz/wasm-audio-decoders) ships no licence file. The bundle's
// own header names the copyright holder; the MIT terms are the author's own
// wording from simple-yenc's LICENSE (same author, same licence).
function mitNotice(pkgJson, bundle, yenc) {
  const pkg = JSON.parse(pkgJson.toString('utf8'))
  if (pkg.license !== 'MIT' || pkg.version !== '0.7.12') throw Error('opus-decoder: expected MIT 0.7.12')
  const holder = /^\/\* (Copyright \d{4}-\d{4} Ethan Halsall)\./.exec(bundle.toString('utf8'))?.[1]
  const terms = yenc.toString('utf8').split('\n').slice(1).join('\n').replace(/^\n+/, '')
  if (!holder || !/Permission is hereby granted/.test(terms)) throw Error('opus-decoder: licence parts not found')
  return Buffer.from(`opus-decoder 0.7.12 (package.json: "license": "MIT"; upstream https://github.com/eshaz/wasm-audio-decoders ships no LICENSE file)\n\n${holder}\n\n${terms}`, 'utf8')
}
// Code the utility process runs may not compile strings or name an address
// other than the documentation links already in these files.
const DOC_HOSTS = new Set(['github.com', 'emscripten.org'])
function audit(name, bytes) {
  if (!/\.js$/.test(name)) return
  const text = bytes.toString('utf8')
  for (const bad of [/\beval\s*\(/, /\bnew\s+Function\s*\(/, /require\(["'](?:node:)?(?:net|tls|http|https|http2|dgram|dns|child_process)["']\)/]) if (bad.test(text)) throw Error(`${name}: refused (${bad})`)
  const hosts = [...text.matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()).filter(h => !DOC_HOSTS.has(h))
  if (hosts.length) throw Error(`${name}: names a host (${[...new Set(hosts)].join(', ')})`)
}
function listDir() {
  const out = []
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : out.push(relative(vendor, p).split('\\').join('/')) } }
  if (existsSync(vendor)) walk(vendor)
  return out.sort()
}
const HEADER = ['vendor/clip-ears: vendored by scripts/vendor-clip-ears.mjs from (sha256 of each input as downloaded):',
  ...Object.values(INPUTS).map(p => `  ${p.what}  ${p.file}  ${p.sha256}`),
  `  (model files are pinned one by one; the .tar.bz2 is checked when present)`,
  'Unmodified except: opus-decoder.min.js require("@eshaz/web-worker") -> class{} (x1);',
  'NOTICE.puff = puff.h licence block; opus-decoder/LICENSE = MIT declaration + holder + terms (see the script).',
  'sha256  file  <- source']

const check = process.argv.includes('--check')
const fromIndex = process.argv.indexOf('--from')
if (!check && fromIndex < 0) throw Error('Usage: vendor-clip-ears.mjs --from <dir with the inputs> | --check')
const inputs = {}
if (!check) {
  const from = process.argv[fromIndex + 1]
  for (const [key, p] of Object.entries(INPUTS)) {
    const path = join(from, p.file)
    if (!existsSync(path)) { if (p.optional) continue; throw Error(`${p.file}: missing in ${from}`) }
    const bytes = readFileSync(path)
    if (sha(bytes) !== p.sha256) throw Error(`${p.file}: sha256 ${sha(bytes)} is not the pinned ${p.sha256}`)
    inputs[key] = p.file.endsWith('.tgz') ? untar(bytes) : bytes
  }
  inputs.modelDir = join(from, MODEL)
}
function source(input, member) {
  if (input === 'model') return readFileSync(join(inputs.modelDir, member))
  const got = inputs[input]
  if (Buffer.isBuffer(got)) return got
  const bytes = got?.get(member)
  if (!bytes) throw Error(`${member}: not in ${INPUTS[input].file}`)
  return bytes
}
// The app's package.json says "type": "module"; these files are CommonJS.
const TYPE = '{"private": true, "type": "commonjs"}\n'
const problems = [], lines = [...HEADER], seen = new Set(['package.json'])
if (check) { if (!existsSync(join(vendor, 'package.json')) || readFileSync(join(vendor, 'package.json'), 'utf8') !== TYPE) problems.push('package.json: must be exactly ' + TYPE.trim()) }
else { mkdirSync(vendor, { recursive: true }); writeFileSync(join(vendor, 'package.json'), TYPE) }
for (const [name, input, member, rules] of FILES) {
  const target = join(vendor, name)
  seen.add(name)
  let bytes
  if (check) {
    if (!existsSync(target)) { problems.push(`${name} missing`); continue }
    bytes = readFileSync(target)
  } else {
    bytes = source(input, member)
    if (rules === 'puff') bytes = puffNotice(bytes)
    else if (rules === 'mit') bytes = mitNotice(bytes, source('opus', 'package/dist/opus-decoder.min.js'), source('yencLicense', ''))
    else if (rules.length) bytes = rewrite(bytes, rules, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  try { audit(name, bytes) } catch (e) { problems.push(e.message) }
  const digest = sha(bytes)
  if (PINNED[name] && PINNED[name] !== digest) problems.push(`${name}: sha256 ${digest} is not the pinned ${PINNED[name]}`)
  lines.push(`${digest}  ${name}  <- ${INPUTS[input].file}${member ? ':' + member : ''}`)
}
const manifest = lines.join('\n') + '\n'
if (check) {
  const have = existsSync(join(vendor, 'MANIFEST.txt')) ? readFileSync(join(vendor, 'MANIFEST.txt'), 'utf8') : ''
  if (have !== manifest) problems.push('MANIFEST.txt differs from the vendored files')
  for (const f of listDir()) if (f !== 'MANIFEST.txt' && !seen.has(f)) problems.push(`${f}: not listed`)
} else writeFileSync(join(vendor, 'MANIFEST.txt'), manifest)
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
console.log(`vendor/clip-ears: ${FILES.length} files ${check ? 'verified' : 'written'}`)
