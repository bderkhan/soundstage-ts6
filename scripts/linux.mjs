// Build both Linux formats from one Electron bundle, without root or FPM.
import { Arch, Platform, build } from 'electron-builder'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import checksums from 'electron/checksums.json' with { type: 'json' }
import privacyGuard from './privacy-guard.cjs'

if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Use a Linux x64 build host with dpkg-deb')
// Paths as dpkg-deb lists them: "./dir/" for directories, "./file" otherwise.
const walk = (top, dir = top) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name), shown = `./${relative(top, path)}`
  return entry.isDirectory() ? [`${shown}/`, ...walk(top, path)] : [shown]
})
const args = process.argv.slice(2)
const outputFlag = '--config.directories.output='
if (args.length && (args.length !== 1 || !args[0].startsWith(outputFlag) || !args[0].slice(outputFlag.length))) {
  throw Error(`Usage: npm run linux -- ${outputFlag}<directory>`)
}
const output = resolve(args[0]?.slice(outputFlag.length) ?? pkg.build.directories.output)
const { name, version, desktopName } = pkg
process.umask(0o022)
execFileSync('dpkg-deb', ['--version'])
// Desktop entries are validated, not just pattern-matched (Debian: desktop-file-utils).
execFileSync('desktop-file-validate', ['--help'], { stdio: 'ignore' })
const validate = file => execFileSync('desktop-file-validate', [file], { stdio: 'inherit' })
// The launcher must fail closed: never add a switch that turns the sandbox off.
if (/--no-sandbox|--disable-[a-z-]*sandbox/.test(readFileSync('scripts/AppRun', 'utf8'))) throw Error('AppRun must not disable the sandbox')
// The Debian package installs the icon as hicolor 512x512.
const png = readFileSync('assets/icon.png')
if (png.readUInt32BE(16) !== 512 || png.readUInt32BE(20) !== 512) throw Error('assets/icon.png must be 512x512')
// npm's offline flag alone does not stop electron-builder downloading tools.
// Use explicit local inputs rather than relying on a cache hit in offline CI.
const offline = process.env.npm_config_offline === 'true' || process.env.ELECTRON_BUILDER_OFFLINE === 'true'
let electronDist
if (offline) {
  const { ELECTRON_DIST_ZIP, APPIMAGE_TOOLS_PATH, ELECTRON_BUILDER_7ZIP_PATH } = process.env
  if (!ELECTRON_DIST_ZIP?.endsWith('.zip') || !APPIMAGE_TOOLS_PATH?.trim() || !ELECTRON_BUILDER_7ZIP_PATH?.trim()) {
    throw Error('Offline build requires ELECTRON_DIST_ZIP, APPIMAGE_TOOLS_PATH and ELECTRON_BUILDER_7ZIP_PATH')
  }
  electronDist = resolve(ELECTRON_DIST_ZIP)
  const expected = checksums[`electron-v${pkg.devDependencies.electron}-linux-x64.zip`]
  if (createHash('sha256').update(readFileSync(electronDist)).digest('hex') !== expected) throw Error('Unexpected Electron ZIP')
}
let sandboxHelper
const artifacts = await build({
  targets: Platform.LINUX.createTarget('AppImage', Arch.x64), publish: 'never',
  config: {
    directories: { output }, electronDist,
    afterPack({ appOutDir }) {
      if (offline) {
        // Builder leaves the sample app in custom distributions.
        rmSync(join(appOutDir, 'resources/default_app.asar'), { force: true })
        rmSync(join(appOutDir, 'version'), { force: true })
      }
      // A FUSE mount cannot provide a working setuid helper. A non-setuid
      // local copy also masks the system helper on restricted desktops.
      // AppImage needs user namespaces or an existing Chromium sandbox.
      const helper = join(appOutDir, 'chrome-sandbox')
      if (!lstatSync(helper).isFile()) throw Error('Expected the Electron sandbox helper')
      sandboxHelper = readFileSync(helper)
      rmSync(helper)
    }
  }
})
// No agent docs, keys or private markers ship (throws on any finding).
privacyGuard.checkAsar(join(output, 'linux-unpacked/resources/app.asar'))
const image = artifacts.find(file => file.endsWith('.AppImage'))
const temp = mkdtempSync(join(output, '.linux-'))
try {
  // The stock builder launcher can silently turn off Chromium's sandbox.
  // Verify the override in the finished image, not just linux-unpacked.
  const app = join(temp, 'squashfs-root')
  for (const path of ['AppRun', desktopName, 'resources/app.asar']) {
    execFileSync(image, ['--appimage-extract', path], { cwd: temp })
  }
  privacyGuard.checkAsar(join(app, 'resources/app.asar'))
  const launcher = join(app, 'AppRun')
  const desktop = readFileSync(join(app, desktopName), 'utf8')
  if (!(lstatSync(launcher).mode & 0o111) || !readFileSync(launcher).equals(readFileSync('scripts/AppRun')) ||
      !/^Exec=AppRun %U$/m.test(desktop) || !desktop.includes(`Icon=${name}\n`)) throw Error('Unexpected AppImage launcher')
  validate(join(app, desktopName))

  const root = join(temp, 'deb')
  const lib = join(root, 'usr/lib', name)
  const share = join(root, 'usr/share')
  const bin = join(root, 'usr/bin')
  for (const dir of [bin, join(share, 'applications'), join(share, 'doc', name), join(root, 'DEBIAN')]) mkdirSync(dir, { recursive: true })
  cpSync(join(output, 'linux-unpacked'), lib, { recursive: true })
  rmSync(join(lib, 'AppRun'))
  // dpkg-deb writes root ownership into the archive. No privileged postinst.
  writeFileSync(join(lib, 'chrome-sandbox'), sandboxHelper, { flag: 'wx' })
  chmodSync(join(lib, 'chrome-sandbox'), 0o4755)
  symlinkSync(`../lib/${name}/${name}`, join(bin, name))
  const icons = join(share, 'icons/hicolor/512x512/apps')
  mkdirSync(icons, { recursive: true })
  const icon = join(lib, 'resources/icon.png')
  chmodSync(icon, 0o644)
  // Strip group/world write bits from extraResources regardless of build host umask.
  for (const rel of walk(join(lib, 'resources'))) {
    const p = join(lib, 'resources', rel), st = lstatSync(p)
    if (!st.isSymbolicLink() && (st.mode & 0o022)) chmodSync(p, st.mode & 0o755)
  }
  copyFileSync(icon, join(icons, `${name}.png`))
  writeFileSync(join(share, 'doc', name, 'copyright'), readFileSync('LICENSE'))
  writeFileSync(join(share, 'applications', desktopName), desktop
    .replace(/^Exec=.*$/m, `Exec=/usr/bin/${name}`).replace(/^X-AppImage-Version=.*\n/m, ''))
  validate(join(share, 'applications', desktopName))
  const installed = execFileSync('du', ['-sk', join(root, 'usr')], { encoding: 'utf8' }).split(/\s/)[0]
  writeFileSync(join(root, 'DEBIAN/control'), `Package: ${name}
Version: ${version.replace('-', '~')}
Architecture: amd64
Section: net
Priority: optional
Maintainer: ${pkg.author} <packaging@example.invalid>
Installed-Size: ${installed}
Depends: libc6, libasound2, libatk-bridge2.0-0, libatk1.0-0, libatspi2.0-0, libcairo2, libcups2, libdbus-1-3, libexpat1, libgbm1, libglib2.0-0, libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libpulse0, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2, libxtst6, libxt6t64 | libxt6, xdg-utils
Recommends: libpipewire-0.3-0, xdg-desktop-portal, xdg-desktop-portal-backend
Description: ${pkg.description}
 Voice, chat and multi-stream viewing on a server you choose.
`)
  privacyGuard.checkDir(root)
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-z2', '--build', root, output], { stdio: 'inherit' })

  // Check the finished package, not the staging tree: root-owned, no writable
  // or stray entries, setuid only on the sandbox helper, no maintainer scripts.
  const deb = join(output, `${name}_${version.replace('-', '~')}_amd64.deb`)
  const expected = new Set(['./', ...walk(root).filter(path => !path.startsWith('./DEBIAN'))])
  for (const line of execFileSync('dpkg-deb', ['--contents', deb], { encoding: 'utf8' }).trim().split('\n')) {
    const [mode, owner] = line.split(/\s+/), path = line.slice(line.indexOf(' ./') + 1).replace(/ -> .*$/, '')
    if (!expected.delete(path)) throw Error(`Unexpected .deb entry ${path}`)
    if (owner !== 'root/root') throw Error(`${path} is not owned by root`)
    if (mode[0] !== 'l' && (mode[5] === 'w' || mode[8] === 'w')) throw Error(`${path} is group or world writable`)
    const helper = path === `./usr/lib/${name}/chrome-sandbox`
    if (helper ? mode !== '-rwsr-xr-x' : /[sSt]/.test(mode)) throw Error(`Unexpected mode ${mode} on ${path}`)
  }
  if (expected.size) throw Error(`Missing .deb entries: ${[...expected].join(', ')}`)
  const control = execFileSync('tar', ['-t'], { input: execFileSync('dpkg-deb', ['--ctrl-tarfile', deb]), encoding: 'utf8' })
  if (control.trim().split('\n').sort().join(' ') !== './ ./control') throw Error('Unexpected Debian control members')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
