#!/usr/bin/env node
// Builds Soundstage's own native helpers outside app.asar.
//   node scripts/build-native.mjs --win [--cc <mingw gcc>]   build + verify
//   node scripts/build-native.mjs --check [file]             verify only
//   node scripts/build-native.mjs --venmic [--from <tgz>]    fetch + verify
// --venmic takes the one prebuilt venmic addon Soundstage loads (Linux x64)
// from the exact @vencord/venmic 7.2.5 npm tarball (pinned SHA-512 and
// SHA-256), without installing the package and its 85 build-time
// dependencies, into build/native/linux-x64/venmic.node (pinned SHA-256).
// --win compiles native/win-loopback/soundstage-loopback.c with MinGW-w64
// (Linux: apt install gcc-mingw-w64-x86-64; Windows: MSYS2 MINGW64 gcc) into
// build/native/win32-x64/soundstage-loopback.exe, the path native.mjs and
// electron-builder's win.extraResources use. The compiler comes from --cc,
// $SOUNDSTAGE_MINGW_GCC or PATH, never a download. The result must be an
// AMD64 console PE that imports only the system DLLs listed below; anything
// else fails the build (npm run windows must never package without it).
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, statSync} from 'node:fs'
import {delimiter, dirname, join, relative} from 'node:path'

const root = join(import.meta.dirname, '..')
const SOURCE = join(root, 'native/win-loopback/soundstage-loopback.c')
const OUTPUT = join(root, 'build/native/win32-x64/soundstage-loopback.exe')
// Static CRT: only Windows system DLLs, no MinGW runtime DLLs to ship.
const IMPORTS = new Set(['kernel32.dll', 'user32.dll', 'ole32.dll', 'avrt.dll', 'msvcrt.dll', 'advapi32.dll'])
const FLAGS = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-municode', '-static', '-s',
  '-fno-ident', '-Wl,--no-insert-timestamp', '-Wl,--nxcompat', '-Wl,--dynamicbase', '-Wl,--high-entropy-va']
const LIBS = ['-lole32', '-luuid', '-lavrt']
const NAMES = ['x86_64-w64-mingw32-gcc', 'x86_64-w64-mingw32-gcc-win32', 'x86_64-w64-mingw32-gcc-posix', ...(process.platform === 'win32' ? ['gcc.exe'] : [])]

const fail = message => { console.error(`build-native: ${message}`); process.exit(1) }

function findCompiler(explicit) {
  if (explicit) return existsSync(explicit) ? explicit : fail(`compiler not found: ${explicit}`)
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of NAMES) {
      const path = join(dir, name)
      if (existsSync(path) && statSync(path).isFile()) return path
    }
  }
  return null
}

// PE checks: MZ/PE signatures, AMD64 machine, console subsystem, ASLR/NX,
// and the import DLL allowlist (read from the import directory).
function inspectPE(data) {
  const at = offset => { if (offset < 0 || offset + 4 > data.length) throw Error('truncated'); return offset }
  if (data.length < 64 || data.readUInt16LE(0) !== 0x5a4d) throw Error('not an MZ image')
  const pe = data.readUInt32LE(60)
  if (data.readUInt32LE(at(pe)) !== 0x4550) throw Error('no PE signature')
  const machine = data.readUInt16LE(pe + 4)
  const sections = data.readUInt16LE(pe + 6)
  const optionalSize = data.readUInt16LE(pe + 20)
  const optional = pe + 24
  const magic = data.readUInt16LE(at(optional))
  if (magic !== 0x20b) throw Error('not PE32+')
  const subsystem = data.readUInt16LE(optional + 68)
  const dllCharacteristics = data.readUInt16LE(optional + 70)
  const directories = optional + 112
  const importRva = data.readUInt32LE(at(directories + 8))
  const table = optional + optionalSize
  const sectionList = []
  for (let i = 0; i < sections; i++) {
    const s = table + i * 40
    sectionList.push({va: data.readUInt32LE(at(s + 12)), size: Math.max(data.readUInt32LE(s + 8), data.readUInt32LE(s + 16)), raw: data.readUInt32LE(s + 20)})
  }
  const file = rva => {
    const section = sectionList.find(s => rva >= s.va && rva < s.va + s.size)
    if (!section) throw Error('RVA outside sections')
    return rva - section.va + section.raw
  }
  const imports = []
  if (importRva) {
    for (let d = file(importRva); ; d += 20) {
      const nameRva = data.readUInt32LE(at(d + 12))
      if (!nameRva) break
      const start = file(nameRva)
      const end = data.indexOf(0, start)
      imports.push(data.toString('ascii', start, end).toLowerCase())
      if (imports.length > 64) throw Error('import table too long')
    }
  }
  return {machine, amd64: machine === 0x8664, pe32plus: true, console: subsystem === 3, aslr: !!(dllCharacteristics & 0x40),
    highEntropyVa: !!(dllCharacteristics & 0x20), nx: !!(dllCharacteristics & 0x100), imports}
}

function verify(path) {
  if (!existsSync(path)) fail(`missing ${relative(root, path)} (run: node scripts/build-native.mjs --win)`)
  const data = readFileSync(path)
  let pe
  try { pe = inspectPE(data) } catch (error) { fail(`${relative(root, path)}: ${error.message}`) }
  const unexpected = pe.imports.filter(name => !IMPORTS.has(name) && !/^api-ms-win-crt-[a-z-]+-l1-1-0\.dll$/.test(name))
  const problems = [!pe.amd64 && `machine 0x${pe.machine.toString(16)} (want AMD64 0x8664)`, !pe.console && 'not a console program',
    !pe.aslr && 'no ASLR', !pe.nx && 'no NX', unexpected.length && `unexpected imports: ${unexpected.join(', ')}`].filter(Boolean)
  if (problems.length) fail(`${relative(root, path)}: ${problems.join('; ')}`)
  const sha256 = createHash('sha256').update(data).digest('hex')
  console.log(JSON.stringify({file: relative(root, path), bytes: data.length, sha256, machine: 'AMD64 (0x8664)', pe32plus: true, subsystem: 'console', aslr: pe.aslr, highEntropyVa: pe.highEntropyVa, nx: pe.nx, imports: pe.imports}))
  return sha256
}

const VENMIC = {
  url: 'https://registry.npmjs.org/@vencord/venmic/-/venmic-7.2.5.tgz',
  sha512: 'sha512-8KjxnpF+wVo36eO12XzCoS6T1IduqYFFSf4gtpORVl1+dPuX4b7rfumMSDOVbNpG5iHJSo1wvsr1ZCvZxNH/+g==',
  tarballSha256: 'c3b145b2b020a1d4b22a76bb735a9125f83482583e10d77576c6feefc39595a1',
  member: 'package/prebuilds/venmic-addon-linux-x64/node-napi-v7.node',
  bytes: 1339448, sha256: 'b9645bfb48380b2012e1ae7d074c05bf06df4bea87b1d9f8f596207a97e32eb1',
  output: join(root, 'build/native/linux-x64/venmic.node'),
}
// One regular file out of a ustar tarball (npm tarballs are plain ustar).
function untarOne(tar, wanted) {
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512)
    if (header.every(byte => byte === 0)) break
    const field = (start, length) => header.toString('utf8', start, start + length).replace(/\0.*$/s, '')
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join('/')
    const size = parseInt(field(124, 12).trim() || '0', 8)
    const type = field(156, 1) || '0'
    if (name === wanted && type === '0') return tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
  }
  return null
}
async function venmic(from) {
  const {gunzipSync} = await import('node:zlib')
  const {writeFileSync} = await import('node:fs')
  let tgz
  if (from) tgz = readFileSync(from)
  else {
    const response = await fetch(VENMIC.url, {redirect: 'error'})
    if (!response.ok) fail(`download failed: HTTP ${response.status}`)
    tgz = Buffer.from(await response.arrayBuffer())
  }
  if (`sha512-${createHash('sha512').update(tgz).digest('base64')}` !== VENMIC.sha512 ||
      createHash('sha256').update(tgz).digest('hex') !== VENMIC.tarballSha256) fail('venmic tarball does not match the pinned 7.2.5 digests')
  const addon = untarOne(gunzipSync(tgz), VENMIC.member)
  if (!addon || addon.length !== VENMIC.bytes || createHash('sha256').update(addon).digest('hex') !== VENMIC.sha256) fail('venmic addon does not match its pin')
  // ELF64, little endian, x86-64 (e_machine 62).
  if (addon.readUInt32BE(0) !== 0x7f454c46 || addon[4] !== 2 || addon[5] !== 1 || addon.readUInt16LE(18) !== 62) fail('venmic addon is not an x86-64 ELF')
  mkdirSync(dirname(VENMIC.output), {recursive: true})
  writeFileSync(VENMIC.output, addon, {mode: 0o644})
  console.log(JSON.stringify({file: relative(root, VENMIC.output), from: from ? 'local tarball' : VENMIC.url, bytes: addon.length, sha256: VENMIC.sha256, elf: 'x86-64', tarballSha256: VENMIC.tarballSha256}))
}

const args = process.argv.slice(2)
if (args[0] === '--check') verify(args[1] ? join(process.cwd(), args[1]) : OUTPUT)
else if (args[0] === '--venmic') await venmic(args[1] === '--from' ? args[2] : undefined)
else if (args[0] === '--win') {
  const ccIndex = args.indexOf('--cc')
  const cc = findCompiler(ccIndex >= 0 ? args[ccIndex + 1] : process.env.SOUNDSTAGE_MINGW_GCC)
  if (!cc) fail('x86_64-w64-mingw32-gcc not found. Linux: sudo apt install gcc-mingw-w64-x86-64; Windows: MSYS2 MINGW64 (pacman -S mingw-w64-x86_64-gcc). Or pass --cc <path>.')
  const version = spawnSync(cc, ['-dumpfullversion'], {encoding: 'utf8'})
  mkdirSync(dirname(OUTPUT), {recursive: true})
  const result = spawnSync(cc, [...FLAGS, '-o', OUTPUT, SOURCE, ...LIBS], {stdio: 'inherit', cwd: root})
  if (result.status !== 0) fail(`compiler exited with ${result.status ?? result.signal}`)
  console.log(`build-native: ${relative(root, OUTPUT)} built with ${cc.split(/[\\/]/).pop()} ${String(version.stdout).trim()}`)
  verify(OUTPUT)
} else fail('usage: node scripts/build-native.mjs --win [--cc <path>] | --check [file] | --venmic [--from <tgz>]')
