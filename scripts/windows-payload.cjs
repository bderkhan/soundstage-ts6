// Keep ownership in the compiled installer, never in an editable list on the user's PC.
const {existsSync, readdirSync, readFileSync, writeFileSync} = require('node:fs')
const {join} = require('node:path')
const {createHash} = require('node:crypto')

// Machine field of a PE image (0x8664 = AMD64), or null for other files.
function machine(data) {
  if (data.length < 64 || data.readUInt16LE(0) !== 0x5a4d) return null
  const header = data.readUInt32LE(60)
  if (header + 6 > data.length || data.readUInt32LE(header) !== 0x4550) return null
  return data.readUInt16LE(header + 4)
}
const sha256 = data => createHash('sha256').update(data).digest('hex')
// Installer-relative directory (backslashes) -> path on the build machine.
const local = (root, dir) => join(root, ...dir.split('\\').filter(Boolean))
// Directories that may hold files, flat: native helpers and their licence
// texts (resources\native, resources\native\LICENSES) only when present.
// Any other directory anywhere is refused.
const NESTED = {'': ['locales', 'resources'], resources: ['native'], 'resources\\native': ['LICENSES']}

// Optional privacy guard (scripts/privacy-guard.cjs): when present, the
// packaged archive must pass it on every platform before anything ships.
async function guard(appOutDir) {
  const file = join(__dirname, 'privacy-guard.cjs')
  if (!existsSync(file)) return
  const {checkAsar} = require(file)
  if (typeof checkAsar !== 'function') throw Error('scripts/privacy-guard.cjs has no checkAsar()')
  const asar = join(appOutDir, 'resources', 'app.asar')
  const result = await checkAsar(asar)
  if (result === false || result?.ok === false) throw Error(`Privacy guard refused ${asar}`)
}

module.exports = async ({electronPlatformName, appOutDir, outDir}) => {
  await guard(appOutDir)
  if (electronPlatformName !== 'win32') return
  const files = [], dirs = []
  const stage = ['!macro StagePayload']
  const walk = dir => {
    dirs.push(dir)
    stage.push(`  SetOutPath "$work\\new${dir ? '\\' + dir : ''}"`)
    const nested = []
    for (const entry of readdirSync(local(appOutDir, dir), {withFileTypes:true})) {
      const name = entry.name
      if (entry.isDirectory() && (NESTED[dir] ?? []).includes(name)) { nested.push(dir ? `${dir}\\${name}` : name); continue }
      if (!entry.isFile() || !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) {
        throw Error(`Review Windows installer ownership for ${dir}/${name}`)
      }
      const file = dir ? `${dir}\\${name}` : name
      if (['uninstall.exe', 'resources\\app-update.yml'].includes(file.toLowerCase())) {
        throw Error(`Unexpected installer-managed file: ${file}`)
      }
      // Every executable image must be x64: a wrong-architecture DLL fails only at run time.
      const type = machine(readFileSync(local(appOutDir, file)))
      if (type !== null && type !== 0x8664) throw Error(`Not an AMD64 image: ${file}`)
      files.push(file)
      stage.push(`  File "\${PAYLOAD_DIR}\\${file}"`)
    }
    for (const sub of nested.sort()) walk(sub)
  }
  walk('')
  for (const required of ['Soundstage.exe', 'resources\\app.asar', 'locales\\en-US.pak']) {
    if (!files.includes(required)) throw Error(`Incomplete Windows payload: ${required}`)
  }
  // Use the same snapshot for staging and removal, not a recursive glob that
  // could pick up another target's late additions (e.g. portable's elevate.exe).
  // The launcher changes after this hook (resource editing), so only the archive has a digest.
  const asar = sha256(readFileSync(join(appOutDir, 'resources', 'app.asar')))
  const body = files.sort().filter(f => f !== 'Soundstage.exe').map(f => `  !insertmacro \${action} "${f}"`)
  // installer.nsi creates (and removes, when empty) these directories.
  const defines = [`!define ASAR_SHA256 "${asar}"`]
  if (dirs.includes('resources\\native')) defines.push('!define SOUNDSTAGE_NATIVE')
  if (dirs.includes('resources\\native\\LICENSES')) defines.push('!define SOUNDSTAGE_NATIVE_LICENSES')
  writeFileSync(join(outDir, 'soundstage-files.nsh'), [
    ...defines, ...stage, '!macroend', '!macro Payload action', ...body, '!macroend', ''
  ].join('\n'))
}
