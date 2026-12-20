// In-app updates. Three modes, kept in main (<userData>/updates.json) so they
// work before the page loads:
//   auto    (default) nothing to click. Every normal start first shows the
//           slate (ui/update-splash.html): Check, Download, Install, Start.
//           While Soundstage runs, a newer release is also looked for every
//           6 hours and when the PC wakes up, downloaded and verified in the
//           background, and installed when you quit or at the next start.
//   ask     the same download and check in the background; the page asks
//           before anything installs.
//   manual  no request at all until you select Check for updates.
// What installing means depends on the build:
//   Windows Setup: the verified installer waits in <userData>/pending-update
//     and runs silently (/S; never its own window): with /LAUNCH it reopens
//     Soundstage, from the sign-in entry in the background (/BACKGROUND), at
//     quit (/S alone; never while Windows signs out or shuts down) not at all.
//   Linux AppImage: the verified file replaces the AppImage on disk and the
//     new one starts.
//   Windows portable, Debian package: never replaced by Soundstage and no
//     slate; the verified file is saved to Downloads for you. Source builds:
//     git pull.
// The slate stays on screen while files are replaced: Setup shows a picture
// of it (slate.bmp, /SLATE) and the new AppImage draws its own before this
// process goes (updater-relay.json).
// Never during a call: nothing installs or restarts while you are connected,
// and a TeamSpeak link opens at once. SOUNDSTAGE_UPDATES=off turns everything
// off for one run (automated offline tests) without changing the mode. The
// page never supplies a URL or a path: this module owns the release address,
// file names and locations, and touches nothing else in userData.
import {app, BrowserWindow, ipcMain, powerMonitor, screen, shell} from 'electron'
import https from 'node:https'
import http from 'node:http'
import {createHash, randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {closeSync, constants, createReadStream, existsSync, fsyncSync, lstatSync, openSync, promises as fsp, readFileSync, readSync, renameSync, rmSync, writeSync} from 'node:fs'
import {basename, dirname, extname, isAbsolute, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {requestInstanceLock} from './protocol-handler.mjs'

const RELEASES='https://api.github.com/repos/bderkhan/soundstage-ts6/releases?per_page=10'
const HOSTS=new Set(['api.github.com','github.com','objects.githubusercontent.com','release-assets.githubusercontent.com','uploads.github.com'])
const MAX_ASSET=512*1024*1024, MAX_JSON=4*1024*1024, MAX_SUMS=64*1024, MAX_REDIRECTS=5
const MODES={nsis:'Windows installer',portable:'Windows portable',appimage:'Linux AppImage',deb:'Linux Debian package',source:'Source build',unsupported:'Unsupported build'}
export const version=JSON.parse(readFileSync(join(import.meta.dirname,'package.json'),'utf8')).version

// Semantic versions without build metadata: numeric prerelease identifiers
// compare numerically, so 0.1.2-alpha.10 > 0.1.2-alpha.3 and 0.1.2 > 0.1.2-alpha.9.
const IDENT='(?:0|[1-9]\\d{0,8}|\\d*[A-Za-z-][0-9A-Za-z-]{0,30})'
const SEMVER=new RegExp(`^v?(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})(?:-(${IDENT}(?:\\.${IDENT}){0,7}))?$`)
export function parseVersion(text) {
  const m=typeof text==='string' && text.length<=64 ? SEMVER.exec(text) : null
  return m ? {text:text.replace(/^v/,''),core:[+m[1],+m[2],+m[3]],pre:m[4] ? m[4].split('.') : []} : null
}
export function compareVersions(a,b) {
  for (let i=0;i<3;i++) if (a.core[i]!==b.core[i]) return a.core[i]<b.core[i] ? -1 : 1
  if (!a.pre.length || !b.pre.length) return a.pre.length===b.pre.length ? 0 : a.pre.length ? -1 : 1
  for (let i=0;i<Math.max(a.pre.length,b.pre.length);i++) {
    const x=a.pre[i], y=b.pre[i]
    if (x===undefined || y===undefined) return x===undefined ? -1 : 1
    const nx=/^\d+$/.test(x), ny=/^\d+$/.test(y)
    if (nx && ny) { if (+x!==+y) return +x<+y ? -1 : 1 }
    else if (nx!==ny) return nx ? -1 : 1
    else if (x!==y) return x<y ? -1 : 1
  }
  return 0
}
const current=parseVersion(version)
// What's New: bundled, so it shows without any request (whats-new.json).
const HIGHLIGHTS=(()=>{ try { return JSON.parse(readFileSync(join(import.meta.dirname,'whats-new.json'),'utf8')).releases } catch { return [] } })()

// How this copy was installed decides which release file it can use.
export function installMode() {
  if (process.platform==='linux' && process.env.APPIMAGE) return 'appimage'
  if (!app.isPackaged) return 'source'
  if (process.platform==='win32') {
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'portable'
    if (existsSync(join(dirname(process.execPath),'Uninstall.exe'))) return 'nsis'
    return 'unsupported'
  }
  return process.platform==='linux' ? 'deb' : 'unsupported'
}
// Release file names for a mode. GitHub stores "~" in uploaded names as ".",
// so the Debian package may carry either form.
export function assetNames(mode,v) {
  if (process.arch!=='x64') return []
  if (mode==='nsis') return [`Soundstage-${v}-Setup-x64.exe`]
  if (mode==='portable') return [`Soundstage-${v}-Portable-x64.exe`]
  if (mode==='appimage') return [`Soundstage-${v}.AppImage`]
  if (mode==='deb') return [...new Set([`soundstage-ts6_${v.replace('-','~')}_amd64.deb`,`soundstage-ts6_${v.replace('-','.')}_amd64.deb`])]
  return []
}
// "<64 hex>  <name>" (text) or "<64 hex> *<name>" (binary) lines. Every listed
// spelling of the file must agree on one digest.
export function checksumFor(text,names) {
  const found=new Set()
  for (const line of text.split(/\r?\n/)) {
    const m=/^([0-9a-fA-F]{64}) [ *]?(?:\.\/)?([^\s/\\]+)\s*$/.exec(line)
    if (m && names.includes(m[2])) found.add(m[1].toLowerCase())
  }
  return found.size===1 ? [...found][0] : null
}

class UpdateError extends Error {}
const fail=text=>{ throw new UpdateError(text) }
// Main-process environment only. A loopback IPv4 HTTP address replaces GitHub
// for automated checks; then that origin is the only one allowed. Anything
// else in the variable refuses updates rather than reaching GitHub instead.
function source() {
  const hook=process.env.SOUNDSTAGE_UPDATE_URL
  if (hook===undefined || hook==='') return {url:RELEASES,allow:u=>u.protocol==='https:' && HOSTS.has(u.hostname) && !u.port && !u.username && !u.password}
  let u
  try { u=new URL(hook) } catch { /* refused below */ }
  if (!u || u.protocol!=='http:' || u.hostname!=='127.0.0.1' || !u.port || u.username || u.password || u.href!==hook) return {refused:true}
  return {url:u.href,test:true,allow:x=>x.protocol==='http:' && x.origin===u.origin && !x.username && !x.password}
}
const NETWORK={ENOTFOUND:1,EAI_AGAIN:1,ECONNREFUSED:1,ECONNRESET:1,ENETUNREACH:1,EHOSTUNREACH:1,ETIMEDOUT:1}
// The .deb install command works from any folder: the file's full path,
// single-quoted when it has anything a shell would split or expand.
const shellPath=file=>/^[\w./+-]+$/.test(file) ? file : `'${file.replace(/'/g,"'\\''")}'`
function friendly(err) {
  if (err instanceof UpdateError) return err.message
  if (err?.name==='AbortError') return 'Cancelled.'
  if (err?.name==='TimeoutError') return 'GitHub did not answer in time. Try again later.'
  if (err?.code && NETWORK[err.code]) return 'Could not reach GitHub. Check your connection and try again.'
  if (/CERT|SSL|TLS/i.test(err?.code ?? '') || /certificate/i.test(err?.message ?? '')) return 'The secure connection to GitHub could not be verified.'
  return 'The update request failed. Try again later.'
}

// One GET with redirects (each hop re-checked), a per-hop idle timeout and the
// caller's abort signal. Resolves with the final 200 response stream.
function request(rules,url,{signal,accept,idle=20000},hops=0) {
  return new Promise((resolve,reject)=>{
    let target
    try { target=new URL(url) } catch { return reject(new UpdateError('An update address was refused.')) }
    if (!rules.allow(target)) return reject(new UpdateError('An update address was refused.'))
    const lib=target.protocol==='https:' ? https : http
    const req=lib.get(target,{signal,headers:{'User-Agent':`Soundstage/${version}`,Accept:accept},...(lib===https ? {minVersion:'TLSv1.2'} : {})},res=>{
      const status=res.statusCode
      if ([301,302,303,307,308].includes(status) && res.headers.location) {
        res.resume()
        if (hops>=MAX_REDIRECTS) return reject(new UpdateError('GitHub redirected too many times.'))
        let next
        try { next=new URL(res.headers.location,target).href } catch { return reject(new UpdateError('An update address was refused.')) }
        return request(rules,next,{signal,accept,idle},hops+1).then(resolve,reject)
      }
      if (status!==200) {
        res.resume()
        return reject(new UpdateError(status===403 || status===429 ? 'GitHub is limiting update checks from your network. Try again later.'
          : status===404 ? 'The release information was not found.' : `GitHub answered with an error (${status}). Try again later.`))
      }
      resolve(res)
    })
    req.setTimeout(idle,()=>req.destroy(new UpdateError('GitHub did not answer in time. Try again later.')))
    req.on('error',reject)
  })
}
async function text(rules,url,{signal,accept,limit}) {
  const res=await request(rules,url,{signal,accept})
  const chunks=[]
  let size=0
  for await (const chunk of res) {
    size+=chunk.length
    if (size>limit) { res.destroy(); fail('GitHub sent more data than expected.') }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
const clean=(value,max)=>typeof value==='string' ? value.replace(/\r\n?/g,'\n').replace(/[^\P{Cc}\n\t]|[\p{Cf}]/gu,'').slice(0,max) : ''

async function sha256(path) {
  const hash=createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
// Private (0600) file, created fresh: never follows or reuses an existing name.
async function createTemp(dir,stem) {
  const path=join(dir,`.${stem}.${randomBytes(6).toString('hex')}.part`)
  const handle=await fsp.open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600)
  return {path,handle}
}
const removeQuietly=path=>path ? fsp.rm(path,{force:true}).catch(()=>{}) : Promise.resolve()

// ---- <userData>/updates.json, the staged update and the attempts cap.
const SETTINGS='updates.json', STAGE='pending-update', MANIFEST='manifest.json', SLATE='slate.bmp', RELAY='updater-relay.json'
const POLICIES=['auto','ask','manual']
// An update that didn't install this often is left to you for a day: a
// failing installer must never loop between closing and reopening Soundstage.
const MAX_TRIES=2, TRY_AGAIN=24*3600*1000
const userFile=name=>join(app.getPath('userData'),name)
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
// SOUNDSTAGE_UPDATES=off (main-process environment): no automatic check,
// download or install in this run. The saved choice is not changed.
export const offByEnv=()=>/^(?:off|0|false|no)$/i.test(process.env.SOUNDSTAGE_UPDATES ?? '')
// updates.json: {v:1, auto, mode, from?, seen?, updated?, tries?}.
//   mode  auto | ask | manual. Missing or damaged: auto, unless an older
//         build saved auto:false (then manual). auto mirrors it for those.
//   from  the version that was running when an update was staged or applied,
//         so the next start knows it was updated.
//   seen  the newest version whose What's New was shown, or the first
//         version this profile ran (a fresh install has nothing new).
//   updated {from,at}: the last update, for What's New.
//   tries {version,n,at}: installs started for a version and not yet proven.
function readSettings() {
  try {
    const file=userFile(SETTINGS), stat=lstatSync(file)
    if (!stat.isFile() || stat.size>4096) return {}
    const data=JSON.parse(readFileSync(file,'utf8'))
    return data?.v===1 ? data : {}
  } catch { return {} }
}
const policyOf=data=>POLICIES.includes(data.mode) ? data.mode : data.auto===false ? 'manual' : 'auto'
const triesOf=(data,v)=>{
  const t=data.tries
  return t?.version===v && Number.isInteger(t.n) && Math.abs(Date.now()-t.at)<TRY_AGAIN ? t.n : 0
}
function merged(changes) {
  const now=readSettings(), want={...now,...changes}, mode=policyOf({...now,...('mode' in changes ? {mode:changes.mode} : {})})
  const next={v:1,auto:mode!=='manual',mode}
  for (const name of ['from','seen']) if (parseVersion(want[name])) next[name]=want[name]
  if (parseVersion(want.updated?.from) && Number.isFinite(want.updated.at)) next.updated={from:want.updated.from,at:want.updated.at}
  if (parseVersion(want.tries?.version) && triesOf(want,want.tries.version)) next.tries=want.tries
  return next
}
// One write at a time: each reads what the one before it saved.
let writing=Promise.resolve()
function writeSettings(changes) {
  const run=writing.then(()=>writeJson(userFile(SETTINGS),merged(typeof changes==='function' ? changes(readSettings()) : changes)))
  writing=run.catch(()=>{})
  return run
}
// Small JSON files, 0600, written whole (temp + fsync + rename).
async function writeJson(file,value) {
  await fsp.mkdir(dirname(file),{recursive:true})
  const temp=await createTemp(dirname(file),basename(file))
  try { await temp.handle.writeFile(JSON.stringify(value)); await temp.handle.sync() }
  finally { await temp.handle.close() }
  try { await fsp.rename(temp.path,file) } catch (err) { await removeQuietly(temp.path); throw err }
}
const stageDir=()=>userFile(STAGE)
const dropStage=()=>fsp.rm(stageDir(),{recursive:true,force:true}).catch(()=>{})
function parseManifest(text) {
  const m=JSON.parse(text)
  const v=parseVersion(m?.version)
  if (!v || typeof m.name!=='string' || basename(m.name)!==m.name || !/^[0-9a-f]{64}$/.test(m.sha256 ?? '') || !Number.isSafeInteger(m.size) || m.size<=0) return {bad:true}
  return {...m,v,attempts:Number.isInteger(m.attempts) ? m.attempts : 0}
}
async function readManifest() {
  try {
    const file=join(stageDir(),MANIFEST), stat=await fsp.lstat(file)
    if (!stat.isFile() || stat.size>4096) return null
    return parseManifest(await fsp.readFile(file,'utf8'))
  } catch (err) { return err?.code==='ENOENT' ? null : {bad:true} }
}
// One more try counted before an installer runs: two that never finished
// (or failed) and the stage is dropped at the next start.
const counted=m=>({v:1,version:m.version,name:m.name,sha256:m.sha256,size:m.size,attempts:m.attempts+1})
// The update staged by an earlier run, for the builds that install it. One
// that is already installed, damaged, not this build's file or failed twice
// is removed here.
async function stagedUpdate(mode) {
  const m=await readManifest()
  if (!m) return null
  if (m.bad || compareVersions(m.v,current)<=0 || m.attempts>=MAX_TRIES || !assetNames(mode,m.version).includes(m.name)) { await dropStage(); return null }
  return {...m,file:join(stageDir(),m.name)}
}
// Checked before every use, not only after the download.
async function intact(m) {
  try {
    const stat=await fsp.lstat(m.file)
    return stat.isFile() && stat.size===m.size && await sha256(m.file)===m.sha256
  } catch { return false }
}
// ---- The slate (ui/update-splash.html): a local page, sandboxed, no
// preload, no navigation. Main sends it a stage and versions only; its one
// control (#open) says "open Soundstage now" as an in-page hash change.
// theme: only for the first moments of a restarted AppImage, which must not
// open this profile's page storage while the old process still has it.
const CHECK_MS=4000, STALL_MS=15000, SHOWN_MS=500, LAST_MS=350, FAILED_MS=2000, SWAP_MS=12000
const SLATE_W=480, SLATE_H=270
function updaterWindow(theme) {
  const icon=process.platform==='linux' ? {icon:app.isPackaged ? join(process.resourcesPath,'icon.png') : join(import.meta.dirname,'assets/icon.png')} : {}
  const area=screen.getPrimaryDisplay().workArea
  const w=new BrowserWindow({width:SLATE_W,height:SLATE_H,x:area.x+Math.round((area.width-SLATE_W)/2),y:area.y+Math.round((area.height-SLATE_H)/2),
    frame:false,resizable:false,maximizable:false,minimizable:false,fullscreenable:false,show:false,title:'Soundstage',backgroundColor:'#070e1c',...icon,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,...(theme ? {partition:'slate'} : {})}})
  w.removeMenu()
  w.webContents.on('will-navigate',e=>e.preventDefault())
  w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  const run=code=>w.webContents.executeJavaScript(code)
  let loaded=false, state=null, shownAt=0, stagedAt=0, ours=false, seen
  const onScreen=new Promise(resolve=>{ seen=resolve })
  const push=()=>{ if (loaded && state && !w.isDestroyed()) run(`showStage(${JSON.stringify(state)})`).catch(()=>{}) }
  const closed=new Promise(resolve=>w.on('closed',()=>{ seen(); if (!ours) resolve('closed') }))
  const openNow=new Promise(resolve=>w.webContents.on('did-navigate-in-page',(_,url)=>{ if (url.endsWith('#open')) resolve('open') }))
  w.webContents.once('did-finish-load',()=>{ loaded=true; push() })
  w.once('ready-to-show',()=>{ if (!w.isDestroyed()) { shownAt=Date.now(); w.show(); seen() } })
  const page=pathToFileURL(join(import.meta.dirname,'ui/update-splash.html'))
  if (theme) page.search=`theme=${theme}`
  void w.loadURL(page.href).catch(()=>{})
  return {closed,openNow,
    stage(next) { if (next.stage!==state?.stage) stagedAt=Date.now(); state={from:version,...next}; push() },
    shown:ms=>Promise.race([onScreen,wait(ms)]),
    // Once it shows, it neither flashes by nor skips its last words; a window
    // that isn't on screen yet is never waited for.
    async settle() { const left=Math.max(shownAt+SHOWN_MS,stagedAt+LAST_MS)-Date.now(); if (shownAt && left>0) await wait(left) },
    theme:()=>Promise.race([run('document.documentElement.dataset.theme'),wait(500)]).then(t=>THEMES.includes(t) ? t : 'dark',()=>'dark'),
    // What it shows right now as a bitmap file, and where (physical pixels):
    // the switch that lets Setup keep the same picture on the same spot.
    async picture(file) {
      // Design: the frozen frame is the static handover state, never a part-filled bar or a sliding block.
      state={from:version,...state,stage:'handover'}
      await Promise.race([run(`showStage(${JSON.stringify(state)});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))`),wait(400)])
      const take=()=>w.webContents.capturePage(), image=await take().catch(()=>wait(150).then(take)), {width,height}=image.getSize()
      await fsp.writeFile(file,bitmapFile(image.toBitmap(),width,height),{mode:0o600})
      const {x,y}=process.platform==='win32' ? screen.dipToScreenRect(w,w.getBounds()) : w.getBounds()
      return `/SLATE=${x},${y},${width},${height}`
    },
    close() { ours=true; if (!w.isDestroyed()) w.destroy() }}
}
const THEMES=['dark','onyx','ash']
// BGRA pixels, top row first, to a 24-bit BMP (what Setup can draw).
function bitmapFile(pixels,width,height) {
  if (!width || !height || pixels.length!==width*height*4) throw Error('No picture')
  const row=(width*3+3)&~3, out=Buffer.alloc(54+row*height)
  out.write('BM'); out.writeUInt32LE(out.length,2); out.writeUInt32LE(54,10); out.writeUInt32LE(40,14)
  out.writeInt32LE(width,18); out.writeInt32LE(height,22); out.writeUInt16LE(1,26); out.writeUInt16LE(24,28)
  for (let y=0;y<height;y++) for (let x=0, from=y*width*4, to=54+(height-1-y)*row;x<width;x++, from+=4, to+=3) pixels.copy(out,to,from,from+3)
  return out
}
// The process that takes over removes this file once its own slate is on
// screen; only then does ours go. Also when it ends early, or takes too long.
async function takenOver(child,file) {
  for (const end=Date.now()+SWAP_MS;Date.now()<end && child.exitCode===null && existsSync(file);) await wait(50)
  await removeQuietly(file)
}
const alive=pid=>{ try { process.kill(pid,0); return true } catch (err) { return err.code==='EPERM' } }
async function readRelay() {
  const file=userFile(RELAY)
  if (!existsSync(file)) return null
  try {
    const r=JSON.parse(await fsp.readFile(file,'utf8'))
    if (Number.isInteger(r.pid) && r.pid>1 && r.pid!==process.pid && Math.abs(Date.now()-r.at)<60000 && alive(r.pid)) return {pid:r.pid,theme:THEMES.includes(r.theme) ? r.theme : 'dark'}
  } catch { /* not ours */ }
  await removeQuietly(file)
  return null
}
// Publish under the release name without replacing anything already there.
async function publish(temp,dir,name) {
  const ext=extname(name), stem=name.slice(0,name.length-ext.length)
  for (let i=0;i<100;i++) {
    const file=join(dir,i ? `${stem}-${i}${ext}` : name)
    try { await fsp.link(temp,file) }
    catch (err) {
      if (err.code==='EEXIST') continue
      // File systems without hard links: copy without clobbering instead.
      try { await fsp.copyFile(temp,file,constants.COPYFILE_EXCL) } catch (e) { if (e.code==='EEXIST') continue; throw e }
    }
    await removeQuietly(temp)
    return file
  }
  fail('Too many earlier downloads with this name. Remove some and try again.')
}
// A verified copy from an earlier run (the names publish() gives, same size
// and SHA-256) is used again instead of downloading another one: a .deb that
// isn't installed yet would otherwise save a fresh copy on every launch and
// every 6 h (wave028 QA RC2 LOW). Read through one opened handle that must
// still be the named regular file (no symlink, no swap).
async function earlier(dir,name,size,expected) {
  const ext=extname(name), stem=name.slice(0,name.length-ext.length)
  for (let i=0;i<100;i++) {
    const file=join(dir,i ? `${stem}-${i}${ext}` : name)
    const stat=await fsp.lstat(file).catch(()=>null)
    if (!stat?.isFile() || stat.size!==size) continue
    let handle
    try {
      handle=await fsp.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0))
      const open=await handle.stat()
      if (open.ino!==stat.ino || open.dev!==stat.dev || open.size!==size) continue
      const hash=createHash('sha256')
      for await (const chunk of handle.createReadStream({autoClose:false})) hash.update(chunk)
      if (hash.digest('hex')===expected) return file
    } catch { /* unreadable: not ours to reuse */ } finally { await handle?.close().catch(()=>{}) }
  }
  return null
}
async function downloads() {
  const dir=app.getPath('downloads')
  await fsp.mkdir(dir,{recursive:true})
  return dir
}
// The running AppImage's file can be replaced: a regular file in a folder
// this user may write to.
async function replaceable() {
  const target=process.env.APPIMAGE
  if (!isAbsolute(target ?? '') || !(await fsp.lstat(target).catch(()=>null))?.isFile()) return false
  try {
    const temp=await createTemp(dirname(target),basename(target))
    await temp.handle.close()
    await removeQuietly(temp.path)
    return true
  } catch { return false }
}
// The verified AppImage takes the running one's place: an atomic rename (the
// running copy keeps working from its mount), or across file systems a
// checked copy beside it, then the rename.
async function replaceFile(file,target,digest) {
  if (!(await fsp.lstat(target).catch(()=>null))?.isFile()) fail('The AppImage was moved or replaced. The update was kept.')
  await fsp.chmod(file,0o755)
  try { await fsp.rename(file,target); return } catch (err) { if (err.code!=='EXDEV') throw err }
  const temp=await createTemp(dirname(target),basename(target))
  try {
    const hash=createHash('sha256')
    for await (const chunk of createReadStream(file)) { hash.update(chunk); await temp.handle.write(chunk) }
    if (hash.digest('hex')!==digest) fail('The downloaded update changed on disk.')
    await temp.handle.sync()
    await temp.handle.chmod(0o755)
    await temp.handle.close()
    await fsp.rename(temp.path,target)
  } catch (err) { await temp.handle.close().catch(()=>{}); await removeQuietly(temp.path); throw err }
}
// The launched process must not inherit the old AppImage mount or the test hook.
function launchEnv() {
  const env={...process.env}, mount=env.APPDIR
  for (const name of ['APPIMAGE','APPDIR','ARGV0','OWD','SOUNDSTAGE_UPDATE_URL','ELECTRON_RUN_AS_NODE']) delete env[name]
  if (mount) for (const name of ['LD_LIBRARY_PATH','XDG_DATA_DIRS','PATH','GSETTINGS_SCHEMA_DIR','QT_PLUGIN_PATH']) {
    if (env[name]===undefined) continue
    const kept=env[name].split(':').filter(part=>part && part!==mount && !part.startsWith(mount+'/'))
    if (kept.length) env[name]=kept.join(':'); else delete env[name]
  }
  return env
}
// Setup's "/S /LAUNCH" with the slate beside it (as slate.bmp).
async function setupArgs(card) {
  try { return ['/S','/LAUNCH',await card.picture(join(stageDir(),SLATE))] } catch { return ['/S','/LAUNCH'] }
}
// The new AppImage gets the switches you started this one with (a profile
// folder, for example), never a TeamSpeak link.
const relaunchArgs=background=>app.isPackaged ? process.argv.slice(1).filter(a=>!/^(?:ts3server|tsserver):/i.test(a) && (background || a!=='--background')) : []
function launch(file,args) {
  return new Promise((resolve,reject)=>{
    // The new AppImage (or portable build) shares this profile: it must not
    // find our single-instance lock and quit. Taken back if it never starts.
    app.releaseSingleInstanceLock()
    const child=spawn(file,args,{detached:true,stdio:'ignore',env:launchEnv(),cwd:dirname(file),windowsHide:false})
    child.once('error',()=>{ requestInstanceLock(app,{v:1}); reject(new UpdateError('Could not start the update. It was kept so you can open it yourself.')) })
    child.once('spawn',()=>{ child.unref(); resolve(child) })
  })
}
// Synchronous versions for quit time, when nothing asynchronous may still run.
function sha256Sync(path) {
  const hash=createHash('sha256'), buf=Buffer.allocUnsafe(1<<20), fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0))
  try { for (let n; (n=readSync(fd,buf,0,buf.length,null))>0;) hash.update(buf.subarray(0,n)) } finally { closeSync(fd) }
  return hash.digest('hex')
}
function writeJsonSync(file,value) {
  const temp=join(dirname(file),`.${basename(file)}.${randomBytes(6).toString('hex')}.part`)
  const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600)
  try { writeSync(fd,JSON.stringify(value)); fsyncSync(fd) } finally { closeSync(fd) }
  try { renameSync(temp,file) } catch (err) { rmSync(temp,{force:true}); throw err }
}
const oneMore=(data,v)=>({tries:{version:v,n:triesOf(data,v)+1,at:Date.now()}})
// Quit (Windows installer builds, automatic mode): the verified staged
// installer starts silently (/S: no window, no relaunch) and installs once
// this process has exited (it waits up to 15 s for the files). Answers
// whether it started. Every failure leaves the stage for the next start.
function installStagedAtQuit() {
  try {
    const dir=stageDir(), file=join(dir,MANIFEST), stat=lstatSync(file)
    if (!stat.isFile() || stat.size>4096) return false
    const m=parseManifest(readFileSync(file,'utf8')), saved=readSettings()
    // Already installed, damaged or failed twice: the next start removes it.
    if (m.bad || compareVersions(m.v,current)<=0 || m.attempts>=MAX_TRIES || triesOf(saved,m.version)>=MAX_TRIES) return false
    const exe=join(dir,m.name), st=lstatSync(exe)
    if (!st.isFile() || st.size!==m.size || sha256Sync(exe)!==m.sha256) return false
    writeJsonSync(file,counted(m))
    writeJsonSync(userFile(SETTINGS),merged(oneMore(saved,m.version)))
    const child=spawn(exe,['/S'],{detached:true,stdio:'ignore',env:launchEnv(),cwd:dir,windowsHide:true})
    child.once('error',()=>{})
    child.unref()
    return true
  } catch { return false }
}

// ---- The engine: one per run, made before any window, so a check or a
// download begun under the slate carries on once Soundstage is open.
function createEngine() {
  const mode=installMode()
  // Which builds install an update themselves; the rest keep the file for you.
  const self=mode==='nsis' || mode==='appimage'
  const saved=readSettings()
  let policy=policyOf(saved), tries=saved
  let status='idle', error=null, note=null, release=null, progress=null, ready=null
  let checking=null, downloading=null, installing=false, lastCheck=0, checkedAt=null, failed=false, pending=null, partial=null
  let quiet=false, starting=false, linked=false, installFailed=null, adopted=null, card=null, emitted=0, timer
  const watchers=new Set()
  const spent=v=>triesOf(tries,v)>=MAX_TRIES
  const was=parseVersion(saved.from)
  let updatedFrom=was && compareVersions(current,was)>0 ? was.text : null
  // Kept here too: the page may ask before settleFrom() has saved it.
  const updated=updatedFrom ? {from:updatedFrom,at:Date.now()} : saved.updated ?? null

  // Automatic needs a build that can install; these two download and tell you.
  const effective=()=>policy==='auto' && (mode==='portable' || mode==='deb') ? 'ask' : policy

  // ---- What's New: releases up to this one, and those new to this profile.
  // A profile with no record is fresh, unless an older build already kept
  // page storage here (updated by hand): then only this version is new.
  const releases=(Array.isArray(HIGHLIGHTS) ? HIGHLIGHTS : []).map(r=>({...r,v:parseVersion(r.version)})).filter(r=>r.v && compareVersions(r.v,current)<=0).sort((a,b)=>compareVersions(b.v,a.v))
  const seen=parseVersion(saved.seen), base=seen ?? (updatedFrom ? was : null)
  const usedBefore=!!was || existsSync(userFile('Local Storage'))
  let news=base ? releases.filter(r=>compareVersions(r.v,base)>0) : usedBefore ? releases.filter(r=>compareVersions(r.v,current)===0) : []
  if (!news.length && (!seen || compareVersions(seen,current)<0)) void writeSettings({seen:version}).catch(()=>{})
  function markSeen() {
    if (!news.length) return
    news=[]
    updatedFrom=null // told, with what changed
    void writeSettings({seen:version}).catch(()=>{})
    emit()
  }

  const view=()=>({version,mode,modeLabel:MODES[mode],status,error,note,test:!!source().test,
    policy:effective(),autoOffByEnv:offByEnv(),selfUpdating:self,updatedFrom,checkedAt,failedAt:failed ? lastCheck || null : null,
    // installFailed {version,code}: Setup (its exit code) or the AppImage swap
    // did not work at this start. whatsNewOpens: never over a link you opened.
    installFailed,whatsNew:news[0]?.version ?? null,whatsNewOpens:!linked,
    // gaveUp: it didn't install twice, so only you start it again today.
    release:release && {...release,gaveUp:self && release.newer && spent(release.version)},progress:progress && {...progress},
    ready:ready && {kind:ready.kind,name:ready.name,folder:ready.kind==='appimage' || ready.staged ? null : dirname(ready.file),
      command:ready.kind==='deb' ? `sudo apt install ${shellPath(ready.file)}` : null,sha256:ready.sha256,version:ready.version,
      // staged: verified and waiting in the profile; applied: the AppImage
      // on disk is already the new version (restart to use it).
      staged:!!ready.staged,applied:!!ready.applied}})
  function emit(force=true) {
    clearTimeout(timer)
    const now=Date.now()
    if (!force && now-emitted<120) { timer=setTimeout(emit,120-(now-emitted)); return }
    emitted=now
    for (const fn of watchers) fn()
  }
  const watch=fn=>{ watchers.add(fn); return ()=>watchers.delete(fn) }
  const set=changes=>{ status=changes.status ?? status; error=changes.error ?? null; note=changes.note ?? null; emit() }
  // Counted on disk before anything runs; if that can't be saved, nothing
  // runs (an uncounted installer could loop).
  async function countTry(v) {
    const m=await readManifest()
    if (m && !m.bad && m.version===v) await writeJson(join(stageDir(),MANIFEST),counted(m))
    await writeSettings(now=>oneMore(now,v))
    tries=readSettings()
  }
  const fromStage=m=>({kind:mode,file:m.file,name:m.name,sha256:m.sha256,size:m.size,version:m.version,staged:true,
    ...(mode==='appimage' ? {target:process.env.APPIMAGE} : {})})

  // A verified update staged by an earlier run that isn't installed yet (Ask
  // and Manual, a link launch, or a start that just failed to install it) is
  // this run's ready update: no second download. Checks wait for this.
  function adopt() {
    adopted=(async()=>{
      if (!self || offByEnv()) return
      const m=await stagedUpdate(mode)
      if (!m || !await intact(m)) return
      if (ready || downloading || checking || (release?.newer && compareVersions(parseVersion(release.version),m.v)>0)) return
      ready=fromStage(m)
      set({status:'ready'})
      if (policy==='auto') await replaceNow()
    })().catch(()=>{})
  }

  async function check() {
    await adopted
    if (checking) return checking
    if (downloading || installing || status==='ready') return view()
    if (Date.now()-lastCheck<3000) return view()
    const rules=source()
    if (rules.refused) { set({status:'error',error:'Updates are unavailable: SOUNDSTAGE_UPDATE_URL must be http://127.0.0.1:<port>/…'}); return view() }
    set({status:'checking'})
    checking=(async()=>{
      const signal=AbortSignal.timeout(45000)
      try {
        let list
        try { list=JSON.parse(await text(rules,rules.url,{signal,accept:'application/vnd.github+json',limit:MAX_JSON})) } catch (err) { if (err instanceof SyntaxError) fail('GitHub returned an unexpected answer.'); throw err }
        if (!Array.isArray(list)) fail('GitHub returned an unexpected answer.')
        failed=false
        checkedAt=Date.now()
        let best
        for (const r of list.slice(0,50)) {
          if (!r || typeof r!=='object' || r.draft===true) continue
          const v=parseVersion(r.tag_name)
          if (v && (!best || compareVersions(v,best.v)>0)) best={v,r}
        }
        if (!best) { release=null; pending=null; set({status:'current',note:'No published releases were found.'}); return view() }
        const {v,r}=best, newer=compareVersions(v,current)>0
        const assets=Array.isArray(r.assets) ? r.assets.filter(a=>a && typeof a.name==='string' && a.state!=='new') : []
        const names=assetNames(mode,v.text)
        const asset=assets.find(a=>names.includes(a.name))
        const sums=assets.find(a=>a.name==='SHA256SUMS.txt')
        let reason=null
        if (mode==='source') reason='This is a source build: update it from the repository, or install a package from GitHub Releases.'
        else if (!names.length) reason='Updates are not available for this kind of installation.'
        else if (!asset) reason=`This release has no ${MODES[mode]} file.`
        else if (!sums) reason='This release has no SHA256SUMS.txt, so it cannot be verified.'
        else if (!Number.isSafeInteger(asset.size) || asset.size<=0 || asset.size>MAX_ASSET) reason='The release file has an unexpected size.'
        const published=Date.parse(r.published_at)
        release={version:v.text,name:clean(r.name,120) || `Soundstage v${v.text}`,notes:clean(r.body,20000),published:Number.isFinite(published) ? published : null,
          newer,installable:newer && !reason,reason:newer ? reason : null,assetName:asset?.name ?? null,size:asset?.size ?? null}
        pending=newer && !reason ? {version:v.text,names,asset:{name:asset.name,url:asset.browser_download_url,size:asset.size,
          digest:typeof asset.digest==='string' ? asset.digest.toLowerCase() : null},sums:sums.browser_download_url} : null
        // Never a downgrade or a reinstall: an older or equal newest release is only shown.
        set(newer ? {status:'available'} : {status:'current',note:compareVersions(v,current)<0 ? `The newest published release, v${v.text}, is older than this build and is not offered.` : null})
      } catch (err) {
        failed=true
        set({status:'error',error:friendly(err)})
      } finally { lastCheck=Date.now(); checking=null }
      return view()
    })()
    return checking
  }

  async function fetchFile() {
    if (status!=='available' || !pending || downloading || installing) return view()
    const job=pending, rules=source(), controller=new AbortController(), signal=controller.signal
    downloading=controller
    installFailed=null
    progress={received:0,total:job.asset.size}
    set({status:'downloading'})
    let temp, reused=false
    try {
      if (rules.refused) fail('Updates are unavailable.')
      // The checksum list first: a release without a matching line never downloads.
      const sums=await text(rules,job.sums,{signal,accept:'text/plain, application/octet-stream',limit:MAX_SUMS})
      const expected=checksumFor(sums,job.names.includes(job.asset.name) ? job.names : [job.asset.name])
      if (!expected) fail(`SHA256SUMS.txt has no single checksum for ${job.asset.name}. Nothing was downloaded.`)
      if (job.asset.digest && job.asset.digest!==`sha256:${expected}`) fail('GitHub and SHA256SUMS.txt disagree about this file. Nothing was downloaded.')
      // Where the verified file goes: one staged update at a time, private to
      // this profile, for the builds that install it; Downloads for the rest.
      let dir, kind=mode
      if (mode==='appimage' && !await replaceable()) { kind='appimage-copy'; dir=await downloads() }
      else if (self) {
        await dropStage()
        await fsp.mkdir(stageDir(),{recursive:true,mode:0o700})
        dir=stageDir()
      } else dir=await downloads()
      const staged=self && kind!=='appimage-copy'
      const copied=kind==='appimage-copy' ? 'The AppImage folder is not writable, so the update was saved to Downloads instead.' : null
      if (!staged) {
        const kept=await earlier(dir,job.asset.name,job.asset.size,expected)
        if (kept) {
          ready={kind:kind==='appimage-copy' ? 'portable' : kind,file:kept,name:basename(kept),sha256:expected,size:job.asset.size,version:job.version,reused:true}
          progress=null
          set({status:'ready',note:copied})
          reused=true
        }
      }
      if (!reused) {
        temp=await createTemp(dir,job.asset.name)
        partial=temp.path
        const res=await request(rules,job.asset.url,{signal,accept:'application/octet-stream',idle:30000})
        const length=res.headers['content-length']===undefined ? null : Number(res.headers['content-length'])
        if (length!==null && length!==job.asset.size) { res.destroy(); fail('The download size does not match the release. Nothing was kept.') }
        const hash=createHash('sha256')
        let received=0
        try {
          for await (const chunk of res) {
            received+=chunk.length
            if (received>job.asset.size) fail('The download is larger than the release file. Nothing was kept.')
            hash.update(chunk)
            await temp.handle.write(chunk)
            progress={received,total:job.asset.size}
            emit(false)
          }
        } catch (err) {
          if (signal.aborted || err instanceof UpdateError) throw err
          fail('The download was interrupted. Nothing was kept.')
        }
        if (received!==job.asset.size) fail('The download was incomplete. Nothing was kept.')
        const digest=hash.digest('hex')
        if (digest!==expected) fail('The download did not match its published SHA-256 checksum and was deleted.')
        await temp.handle.sync()
        // The name must still be the file just written (no swap, no symlink).
        const [open,named]=await Promise.all([temp.handle.stat(),fsp.lstat(temp.path)])
        if (!named.isFile() || named.ino!==open.ino || named.dev!==open.dev || open.size!==job.asset.size) fail('The downloaded file changed while saving and was deleted.')
        await temp.handle.chmod(kind==='deb' ? 0o644 : kind==='nsis' ? 0o600 : 0o755)
        await temp.handle.close()
        temp.handle=null
        const file=await publish(temp.path,dir,job.asset.name)
        temp=undefined
        const found={file,name:basename(file),sha256:digest,size:job.asset.size,version:job.version}
        if (staged) {
          // The manifest goes last: a staged file without one is ignored.
          await writeJson(join(dir,MANIFEST),{v:1,version:job.version,name:found.name,sha256:digest,size:job.asset.size,attempts:0})
          await writeSettings({from:version}).catch(()=>{})
          ready=fromStage(found)
          // Automatic: the AppImage on disk becomes the new version now (the
          // slate does it as its own step).
          if (policy==='auto' && !offByEnv() && !starting) await replaceNow()
        } else ready={kind:kind==='appimage-copy' ? 'portable' : kind,...found}
        progress=null
        set({status:'ready',note:copied})
      }
    } catch (err) {
      progress=null
      const cancelled=signal.aborted
      if (!cancelled) failed=true
      set({status:'available',error:cancelled ? null : friendly(err),note:cancelled ? 'Download cancelled. Nothing was kept.' : null})
    } finally {
      if (temp) { await temp.handle?.close().catch(()=>{}); await removeQuietly(temp.path) }
      partial=null
      downloading=null
      emit()
    }
    return view()
  }

  // The verified, staged AppImage replaces the running one's file. This copy
  // keeps running; the next start, or a restart, is the new version.
  async function replaceAppImage(job) {
    if (await sha256(job.file).catch(()=>null)!==job.sha256) {
      await dropStage()
      ready=null
      fail('The downloaded update changed on disk and was deleted. Download it again.')
    }
    await countTry(job.version)
    await replaceFile(job.file,job.target,job.sha256)
    Object.assign(job,{file:job.target,applied:true,staged:false})
    await dropStage()
  }
  // The automatic one never reports: what it could not do stays staged for
  // Restart and update, which checks again and says why.
  async function replaceNow() {
    if (ready?.kind!=='appimage' || ready.applied || installing || spent(ready.version)) return
    try { await replaceAppImage(ready); emit() } catch { /* still staged */ }
  }

  // The automatic run (Automatic and Ask): never blocking anything. Windows
  // Setup and AppImage stage the verified file (Automatic replaces the
  // AppImage at once); portable and Debian keep it for you. Failures
  // (offline, GitHub limits) stay quiet and wait for the next try. Source
  // builds check only against the loopback test hook.
  async function autoRun() {
    if (policy==='manual' || offByEnv() || mode==='unsupported' || (mode==='source' && !source().test)) return
    if (downloading || installing || status==='ready') return
    quiet=true
    try {
      // Not again right after the slate's own check.
      if (status!=='available' || Date.now()-lastCheck>60000) await check()
      if (policy!=='manual' && status==='available' && pending && (self || mode==='portable' || mode==='deb') && !spent(pending.version)) await fetchFile()
    } finally { quiet=false; emit() }
  }

  // Before the main window (Windows Setup and AppImage): answers true when
  // this process should quit because the new version is starting. Automatic:
  // a staged update installs at once; otherwise the slate checks, downloads,
  // verifies and installs, and every problem (offline, no answer in 4 s, a
  // download that stands still) opens Soundstage instead; what was begun
  // carries on in the background. The first start of a new version, and one
  // after Setup failed, only say so. The sign-in entry (--background) shows
  // nothing and only installs what is already here. A TeamSpeak link opens at
  // once: the update installs when you quit or at the next start, so the link
  // never passes through an installer.
  async function start({background=false,invite=false,failed:code=null}={}) {
    linked=invite
    if (!self || offByEnv()) return false
    const done=async (stage,ms=0)=>{
      starting=false
      card??=updaterWindow()
      card.stage(stage)
      if (ms) { await card.shown(3000); await wait(ms) } else await card.settle()
      return false
    }
    const relay=mode==='appimage' ? await readRelay() : null
    if (relay) {
      card=updaterWindow(relay.theme)
      card.stage({stage:'starting',updated:!!updatedFrom})
      await card.shown(3000)
      await removeQuietly(userFile(RELAY))
      // The old process lets go of the profile before a page opens it here.
      for (const end=Date.now()+8000;Date.now()<end && alive(relay.pid);) await wait(50)
    }
    const had=await readManifest()
    let m=await stagedUpdate(mode)
    if (invite) return false
    if (code!==null && mode==='nsis' && had?.version && !had.bad && compareVersions(had.v,current)>0) {
      installFailed={version:had.version,code}
      return background ? false : done({stage:'failed'},FAILED_MS)
    }
    if (!m && updatedFrom && !background) return done({stage:'starting',updated:true})
    if (policy!=='auto') return false
    // Failed twice: kept, but only Restart and update runs it.
    if (m && spent(m.version)) return false
    if (m && !await intact(m)) { await dropStage(); m=null }
    if (background) {
      if (!m) return false
      try {
        if (mode==='nsis') { await countTry(m.version); await launch(m.file,['/S','/BACKGROUND']) }
        else { const job=fromStage(m); await replaceAppImage(job); await launch(job.target,relaunchArgs(true)) }
        return true
      } catch { return false }
    }
    // An AppImage that can't be replaced: open now, the background check follows.
    if (!m && (source().refused || (mode==='appimage' && !await replaceable()))) return false
    card=updaterWindow()
    starting=true
    try {
      if (!m) {
        card.stage({stage:'checking'})
        const first=await Promise.race([check(),card.closed,wait(CHECK_MS)])
        if (first==='closed') return true
        if (status!=='available' || !pending || spent(pending.version)) return await done({stage:'starting',current:status==='current'})
        const to=pending.version
        const show=()=>{ if (progress) card.stage({stage:progress.received<progress.total ? 'downloading' : 'verifying',to,...progress}) }
        const stop=watch(show)
        let moved=Date.now(), last=0, tick
        const stalled=new Promise(resolve=>{ tick=setInterval(()=>{
          if (progress && progress.received!==last) { last=progress.received; moved=Date.now() }
          else if (Date.now()-moved>=STALL_MS) resolve('stalled')
        },500) })
        const job=fetchFile()
        const how=await Promise.race([job,card.openNow,card.closed,stalled])
        clearInterval(tick); stop()
        if (how==='closed') { downloading?.abort(); await Promise.race([job,wait(1000)]); return true }
        // Still downloading: it carries on behind Soundstage. Failed: the
        // background check tries again; Settings says what happened.
        if (status!=='ready' || !(m=await stagedUpdate(mode))) return await done({stage:'starting',later:!!downloading})
      }
      card.stage({stage:'installing',to:m.version})
      if (!await intact(m)) { await dropStage(); ready=null; status='idle'; return await done({stage:'starting'}) }
      try { await swap(ready ?? fromStage(m)) }
      catch { installFailed={version:m.version,code:null}; return await done({stage:'failed'},FAILED_MS) }
      return true
    } catch { return await done({stage:'starting'}) }
  }
  // Installs the verified update under the slate and starts the new version.
  // Ends when the slate has passed on, so this process can go unnoticed.
  async function swap(job) {
    await card.shown(2000)
    await card.settle()
    if (job.kind==='nsis') {
      await countTry(job.version)
      await takenOver(await launch(job.file,await setupArgs(card)),join(stageDir(),SLATE))
      return
    }
    if (!job.applied) await replaceAppImage(job)
    ready=job
    status='ready'
    await writeJson(userFile(RELAY),{pid:process.pid,theme:await card.theme(),at:Date.now()})
    try { await takenOver(await launch(job.target,relaunchArgs(false)),userFile(RELAY)) }
    catch (err) { await removeQuietly(userFile(RELAY)); throw err }
  }

  async function install(confirmed,{connected,disconnect,win}) {
    if (status!=='ready' || !ready || installing) return {...view(),error:status==='ready' ? null : 'No verified update is ready.'}
    if (ready.kind==='deb') return {...view(),error:'Install the Debian package with the command shown.'}
    if (connected() && !confirmed) return {...view(),confirm:true}
    installing=true
    const job=ready
    set({status:'installing'})
    try {
      // Checked again right before use, while you are still connected.
      if (!job.applied && await sha256(job.file).catch(()=>null)!==job.sha256) {
        await removeQuietly(job.file)
        if (job.staged) await dropStage()
        ready=null
        fail('The downloaded update changed on disk and was deleted. Download it again.')
      }
      await disconnect()
      installFailed=null
      if (job.kind==='portable') {
        await launch(job.file,[])
        job.launched=true
        setTimeout(()=>app.quit(),150)
        return view()
      }
      // The slate takes the window's place until the new version's opens.
      card=updaterWindow()
      card.stage({stage:'installing',to:job.version})
      await card.shown(2000)
      if (!win.isDestroyed()) win.hide()
      await swap(job)
      job.launched=true
      setTimeout(()=>app.quit(),0)
      return view()
    } catch (err) {
      installing=false
      card?.close()
      if (!win.isDestroyed() && !win.isVisible()) win.show()
      set({status:ready ? 'ready' : pending ? 'available' : 'idle',error:friendly(err)})
      return view()
    }
  }

  async function choose(next) {
    if (!POLICIES.includes(next) || (next==='auto' && !self)) return
    const before=policy
    policy=next
    await writeSettings({mode:next})
    // Manual: nothing automatic goes on. A verified update that is already
    // here stays; it just never installs by itself.
    if (policy==='manual' && quiet) downloading?.abort()
    if (policy==='auto') await replaceNow()
    if (before==='manual' && policy!=='manual') void autoRun()
    emit()
  }

  // An unfinished download goes on quit; a verified one stays. Synchronous:
  // the process may exit before an asynchronous removal runs.
  app.on('before-quit',()=>{
    downloading?.abort()
    try { if (partial) rmSync(partial,{force:true}) } catch { /* left for the next download */ }
  })
  return {mode,self,view,watch,emit,check,fetchFile,autoRun,start,adopt,install,choose,markSeen,
    cancel() { downloading?.abort() },
    reveal() {
      if (status!=='ready' || !ready || ready.staged || ready.applied) return
      // Without a FileManager1 D-Bus service, Linux showItemInFolder falls
      // back to opening the parent of the folder; open the folder itself.
      if (process.platform==='linux') return shell.openPath(dirname(ready.file))
      shell.showItemInFolder(ready.file)
    },
    releases:()=>({version,fresh:news.map(r=>r.version),updated,releases:releases.map(({v,...r})=>structuredClone(r))}),
    get showing() { return !!card },
    closeCard() { card?.close(); card=null },
    // Setup may still have run from there when this version first started.
    async sweep() {
      const m=existsSync(stageDir()) ? await readManifest() : false
      if (m!==false && !downloading && !installing && !ready?.staged && (!m || m.bad || compareVersions(m.v,current)<=0)) await dropStage()
    },
    // Updated since the last run: told once, then cleared. Kept while a
    // staged update still waits, so the start after it installs still knows.
    // What's New keeps its own starting point until it has been shown.
    settleFrom() { if (was && (updatedFrom || !existsSync(stageDir()))) void writeSettings(now=>({from:null,...(updatedFrom ? {updated} : {}),...(news.length && !now.seen && updatedFrom ? {seen:updatedFrom} : {})})).catch(()=>{}) },
    get policy() { return policy }, get status() { return status }, get failed() { return failed }, get lastCheck() { return lastCheck },
    quitInstall() { if (mode==='nsis' && policy==='auto' && !offByEnv() && !installing && !ready?.launched && installStagedAtQuit() && ready) ready.launched=true }}
}
let engine
export function startUpdates(options) { engine=createEngine(); return engine.start(options) }
// The slate is on screen: the main window shows once it has something to show.
export const updaterShowing=()=>!!engine?.showing

export function installUpdater({win,page,trusted,connected,disconnect}) {
  engine??=createEngine()
  const e=engine, view=e.view
  // The main window takes the slate's place once it is drawn (or after 8 s).
  if (e.showing) {
    let over=false
    const open=()=>{
      if (over) return
      over=true
      if (!win.isDestroyed()) win.show()
      setTimeout(()=>e.closeCard(),120)
    }
    win.once('ready-to-show',open)
    setTimeout(open,8000)
  }
  setTimeout(()=>void e.sweep(),30000).unref?.()
  e.adopt()
  e.settleFrom()
  e.watch(()=>{ if (!win.isDestroyed() && win.webContents.getURL()===page) win.webContents.send('updater',view()) })
  const installable=()=>e.status==='available' && (e.self || e.mode==='portable' || e.mode==='deb')
  // A few seconds after the page first loads, unless the slate just
  // checked; then once 6 hours have passed since the last check (automatic
  // or Check for updates) by the wall clock, since timers stand still while the PC
  // sleeps. A failed one is tried again after a minute (the network is often
  // late after sign-in), then hourly. Looked at every 15 minutes and 20 s
  // after the PC wakes up (time for the network to come back), so waking
  // often never checks more often than that.
  const EVERY=6*3600*1000, RETRY=3600*1000, WAKE_MS=20000
  let used=false, wake=null
  const due=()=>{
    const age=Date.now()-e.lastCheck
    if (!e.lastCheck || age>=(e.failed ? RETRY : EVERY) || age<0) void e.autoRun()
  }
  win.webContents.once('did-finish-load',()=>{
    if (used) return
    used=true
    setTimeout(async()=>{
      if (!e.lastCheck || e.failed || (installable() && !view().release.gaveUp)) await e.autoRun()
      if (e.failed) setTimeout(()=>{ if (e.failed) void e.autoRun() },60000).unref?.()
    },3000)
    setInterval(due,15*60*1000).unref?.()
    powerMonitor.on('resume',()=>{ clearTimeout(wake); wake=setTimeout(due,WAKE_MS) })
  })
  ipcMain.handle('updater',async(event,op,arg)=>{
    if (!trusted(event)) return {error:'Unavailable'}
    try {
      if (op==='state') return view()
      // Check for updates in Automatic and Ask does what the automatic run does: a
      // newer installable release downloads and verifies at once (wave028
      // design L5). In Manual it only checks; Download is its own press.
      if (op==='check') {
        const checked=await e.check()
        return e.policy!=='manual' && !offByEnv() && installable() ? await e.fetchFile() : checked
      }
      if (op==='set-mode') { await e.choose(arg?.mode); return view() }
      // install: "Download and install" is one press (Manual). Connected, the
      // page asks first.
      if (op==='download') {
        const got=await e.fetchFile()
        return arg?.install===true && e.self && e.status==='ready' ? await e.install(false,{connected,disconnect,win}) : got
      }
      if (op==='cancel') { e.cancel(); return view() }
      if (op==='install') return await e.install(arg?.disconnect===true,{connected,disconnect,win})
      if (op==='reveal') { await e.reveal(); return view() }
      if (op==='whats-new') return e.releases()
      if (op==='whats-new-seen') { e.markSeen(); return view() }
    } catch { return {...view(),error:'The update request failed.'} }
    return {error:'Unavailable'}
  })
  // Windows signing out or shutting down (and Linux/macOS shutdown) is never
  // a quit that installs: nothing may hold it up or be cut off half-way.
  // The next start installs instead. A sign-out another app cancelled
  // (query-session-end with no session-end) counts for a minute.
  let ended=false, endingAt=0
  win.on('query-session-end',()=>{ endingAt=Date.now() })
  win.on('session-end',()=>{ ended=true })
  powerMonitor.on('shutdown',()=>{ ended=true })
  const ending=()=>ended || (endingAt>0 && Date.now()-endingAt<60000)
  // Automatic: a normal quit (the window closed with "Close: Quit", the
  // tray's Quit, Quit in the crash prompt...; never closing to the tray)
  // installs the staged Windows update silently, so the next launch is
  // already new. 'quit' is the last, uncancellable step: by then every window
  // is closed and the server connection is gone. Restart and update ran its own.
  app.once('quit',()=>{ if (!ending()) e.quitInstall() })
  return {view}
}
