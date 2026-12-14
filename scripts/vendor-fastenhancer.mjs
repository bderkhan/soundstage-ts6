// Copy the parts of fastenhancer-web (devDependency, MIT) that Soundstage runs
// into ui/vendor/fastenhancer/, byte for byte: the AudioWorklet processor and
// the Tiny and Base SIMD engines with their embedded weights. Nothing else of
// the package is shipped, and nothing is fetched at run time.
//   node scripts/vendor-fastenhancer.mjs          copy and write MANIFEST
//   node scripts/vendor-fastenhancer.mjs --check  fail if the copy differs
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const from = join(root, 'node_modules/fastenhancer-web')
const to = join(root, 'ui/vendor/fastenhancer')
const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'))
if (version !== '0.1.1') throw Error(`Expected fastenhancer-web 0.1.1, found ${version}`)
const files = {
  'processor.js': 'dist/worklet/processor.js',
  'wasm-tiny-simd.js': 'dist/embedded/wasm-tiny-simd.js',
  'exports-tiny-simd.js': 'dist/embedded/exports-tiny-simd.js',
  'weights-tiny.js': 'dist/embedded/weights-tiny.js',
  'wasm-base-simd.js': 'dist/embedded/wasm-base-simd.js',
  'exports-base-simd.js': 'dist/embedded/exports-base-simd.js',
  'weights-base.js': 'dist/embedded/weights-base.js',
  'LICENSE': 'LICENSE',
}
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const lines = [`fastenhancer-web ${version} (MIT), copied unmodified by scripts/vendor-fastenhancer.mjs`]
const check = process.argv.includes('--check')
mkdirSync(to, { recursive: true })
for (const [name, source] of Object.entries(files)) {
  const a = join(from, source), b = join(to, name)
  if (check) { if (!existsSync(b) || sha(a) !== sha(b)) throw Error(`${name} differs from ${source}`) }
  else copyFileSync(a, b)
  lines.push(`${sha(b)}  ${name}  <- ${source}`)
}
const manifest = lines.join('\n') + '\n'
if (check) { if (readFileSync(join(to, 'MANIFEST.txt'), 'utf8') !== manifest) throw Error('MANIFEST.txt is stale') }
else writeFileSync(join(to, 'MANIFEST.txt'), manifest)
console.log(check ? 'ui/vendor/fastenhancer matches fastenhancer-web ' + version : manifest)
