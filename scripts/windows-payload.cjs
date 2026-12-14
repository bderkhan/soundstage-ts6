// Keep ownership in the compiled installer, never in an editable list on the user's PC.
const {readdirSync, readFileSync, writeFileSync} = require('node:fs')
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

module.exports = ({electronPlatformName, appOutDir, outDir}) => {
  if (electronPlatformName !== 'win32') return
  const files = []
  const stage = ['!macro StagePayload']
  for (const dir of ['', 'locales', 'resources']) {
    stage.push(`  SetOutPath "$work\\new${dir ? '\\' + dir : ''}"`)
    for (const entry of readdirSync(join(appOutDir, dir), {withFileTypes:true})) {
      const name = entry.name
      if (!dir && entry.isDirectory() && ['locales', 'resources'].includes(name)) continue
      if (!entry.isFile() || !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) {
        throw Error(`Review Windows installer ownership for ${dir}/${name}`)
      }
      const file = dir ? `${dir}\\${name}` : name
      if (['uninstall.exe', 'resources\\app-update.yml'].includes(file.toLowerCase())) {
        throw Error(`Unexpected installer-managed file: ${file}`)
      }
      // Every executable image must be x64: a wrong-architecture DLL fails only at run time.
      const type = machine(readFileSync(join(appOutDir, dir, name)))
      if (type !== null && type !== 0x8664) throw Error(`Not an AMD64 image: ${file}`)
      files.push(file)
      stage.push(`  File "\${PAYLOAD_DIR}\\${file}"`)
    }
  }
  for (const required of ['Soundstage.exe', 'resources\\app.asar', 'locales\\en-US.pak']) {
    if (!files.includes(required)) throw Error(`Incomplete Windows payload: ${required}`)
  }
  // Use the same snapshot for staging and removal, not a recursive glob that
  // could pick up another target's late additions (e.g. portable's elevate.exe).
  // The launcher changes after this hook (resource editing), so only the archive has a digest.
  const asar = sha256(readFileSync(join(appOutDir, 'resources', 'app.asar')))
  const body = files.sort().filter(f => f !== 'Soundstage.exe').map(f => `  !insertmacro \${action} "${f}"`)
  writeFileSync(join(outDir, 'soundstage-files.nsh'), [
    `!define ASAR_SHA256 "${asar}"`, ...stage, '!macroend', '!macro Payload action', ...body, '!macroend', ''
  ].join('\n'))
}
