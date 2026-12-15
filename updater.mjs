// In-app updates, TeamSpeak style. Nothing runs until you ask (or opt in to a
// quiet check a few seconds after startup), nothing downloads or installs
// without your click, and every file is checked against the release's
// SHA-256 checksums before it can be used. The page never supplies a URL or a
// path: this module owns the release address, file names and locations.
import {app, ipcMain, shell} from 'electron'
import https from 'node:https'
import http from 'node:http'
import {createHash, randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {constants, createReadStream, existsSync, promises as fsp, readFileSync, rmSync, rmdirSync} from 'node:fs'
import {basename, dirname, extname, isAbsolute, join} from 'node:path'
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
async function downloads() {
  const dir=app.getPath('downloads')
  await fsp.mkdir(dir,{recursive:true})
  return dir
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
function launch(file,args) {
  return new Promise((resolve,reject)=>{
    // The new AppImage (or portable build) shares this profile: it must not
    // find our single-instance lock and quit. Taken back if it never starts.
    app.releaseSingleInstanceLock()
    const child=spawn(file,args,{detached:true,stdio:'ignore',env:launchEnv(),cwd:dirname(file),windowsHide:false})
    child.once('error',()=>{ requestInstanceLock(app,{v:1}); reject(new UpdateError('Could not start the update. It was kept so you can open it yourself.')) })
    child.once('spawn',()=>{ child.unref(); resolve() })
  })
}

export function installUpdater({win,page,trusted,connected,disconnect}) {
  const mode=installMode()
  let status='idle', error=null, note=null, release=null, progress=null, ready=null
  let checking=null, downloading=null, installing=false, startupUsed=false, lastCheck=0, pending=null, emitted=0, timer, partial=null
  const view=()=>({version,mode,modeLabel:MODES[mode],status,error,note,test:!!source().test,
    release:release && {...release},progress:progress && {...progress},
    ready:ready && {kind:ready.kind,name:ready.name,folder:ready.kind==='appimage' ? null : dirname(ready.file),
      command:ready.kind==='deb' ? `sudo apt install ./${basename(ready.file)}` : null,sha256:ready.sha256,version:ready.version}})
  const emit=(force=true)=>{
    clearTimeout(timer)
    const now=Date.now()
    if (!force && now-emitted<120) { timer=setTimeout(emit,120-(now-emitted)); return }
    emitted=now
    if (!win.isDestroyed() && win.webContents.getURL()===page) win.webContents.send('updater',view())
  }
  const set=changes=>{ status=changes.status ?? status; error=changes.error ?? null; note=changes.note ?? null; emit() }

  async function check() {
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
    progress={received:0,total:job.asset.size}
    set({status:'downloading'})
    let temp, privateDir
    try {
      if (rules.refused) fail('Updates are unavailable.')
      // The checksum list first: a release without a matching line never downloads.
      const sums=await text(rules,job.sums,{signal,accept:'text/plain, application/octet-stream',limit:MAX_SUMS})
      const expected=checksumFor(sums,job.names.includes(job.asset.name) ? job.names : [job.asset.name])
      if (!expected) fail(`SHA256SUMS.txt has no single checksum for ${job.asset.name}. Nothing was downloaded.`)
      if (job.asset.digest && job.asset.digest!==`sha256:${expected}`) fail('GitHub and SHA256SUMS.txt disagree about this file. Nothing was downloaded.')
      // Where the verified file goes. An AppImage is replaced in place, so it
      // downloads beside itself (same file system, atomic rename).
      let dir, kind=mode
      if (mode==='appimage') {
        const target=process.env.APPIMAGE
        const stat=isAbsolute(target) ? await fsp.lstat(target).catch(()=>null) : null
        if (stat?.isFile()) {
          try { temp=await createTemp(dirname(target),basename(target)); dir=dirname(target) } catch { temp=undefined }
        }
        if (!temp) { kind='appimage-copy'; dir=await downloads() }
      } else if (mode==='portable') {
        const exe=process.env.PORTABLE_EXECUTABLE_FILE
        dir=isAbsolute(exe) ? dirname(exe) : await downloads()
        try { temp=await createTemp(dir,job.asset.name) } catch { dir=await downloads() }
      } else if (mode==='nsis') {
        dir=privateDir=await fsp.mkdtemp(join(app.getPath('temp'),'soundstage-update-'))
      } else dir=await downloads()
      temp??=await createTemp(dir,job.asset.name)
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
      let file=temp.path
      if (kind==='appimage') ready={kind,file,target:process.env.APPIMAGE}
      else {
        file=await publish(temp.path,dir,job.asset.name)
        ready={kind:kind==='appimage-copy' ? 'portable' : kind,file,privateDir}
        privateDir=undefined
      }
      temp=undefined
      // Shown name: the release file (an AppImage waits under a private temp name).
      Object.assign(ready,{name:kind==='appimage' ? job.asset.name : basename(file),sha256:digest,size:job.asset.size,version:job.version})
      progress=null
      set({status:'ready',note:kind==='appimage-copy' ? 'The AppImage folder is not writable, so the update was saved to Downloads instead.' : null})
    } catch (err) {
      progress=null
      const cancelled=signal.aborted
      set({status:'available',error:cancelled ? null : friendly(err),note:cancelled ? 'Download cancelled. Nothing was kept.' : null})
    } finally {
      if (temp) { await temp.handle?.close().catch(()=>{}); await removeQuietly(temp.path) }
      if (privateDir) await fsp.rmdir(privateDir).catch(()=>{})
      partial=null
      downloading=null
      emit()
    }
    return view()
  }

  async function install(arg) {
    if (status!=='ready' || !ready || installing) return {...view(),error:status==='ready' ? null : 'No verified update is ready.'}
    if (ready.kind==='deb') return {...view(),error:'Install the Debian package with the command shown.'}
    if (connected() && arg?.disconnect!==true) return {...view(),confirm:true}
    installing=true
    const job=ready
    set({status:'installing'})
    try {
      // Checked again right before use, while you are still connected.
      if (await sha256(job.file)!==job.sha256) {
        await removeQuietly(job.file)
        ready=null
        fail('The downloaded update changed on disk and was deleted. Download it again.')
      }
      await disconnect()
      if (job.kind==='appimage') {
        const stat=await fsp.lstat(job.target)
        if (!stat.isFile()) fail('The AppImage was moved or replaced. The update was kept so you can use it yourself.')
        await fsp.chmod(job.file,0o755)
        await fsp.rename(job.file,job.target)
        job.file=job.target
        await launch(job.target,[])
      } else if (job.kind==='nsis') await launch(job.file,['/LAUNCH'])
      else await launch(job.file,[])
      job.launched=true
      setTimeout(()=>app.quit(),150)
      return view()
    } catch (err) {
      installing=false
      set({status:ready ? 'ready' : pending ? 'available' : 'idle',error:friendly(err)})
      return view()
    }
  }

  ipcMain.handle('updater',async(e,op,arg)=>{
    if (!trusted(e)) return {error:'Unavailable'}
    try {
      if (op==='state') return view()
      if (op==='check') return await check()
      // The page asks only when you turned on startup checks; once per run.
      if (op==='check-startup') {
        if (startupUsed) return {...view(),refused:true}
        startupUsed=true
        return await check()
      }
      if (op==='download') return await fetchFile()
      if (op==='cancel') { downloading?.abort(); return view() }
      if (op==='install') return await install(arg)
      if (op==='reveal') {
        if (status==='ready' && ready && ready.kind!=='appimage') {
          // Without a FileManager1 D-Bus service, Linux showItemInFolder falls
          // back to opening the parent of the folder; open the folder itself.
          if (process.platform==='linux') await shell.openPath(dirname(ready.file))
          else shell.showItemInFolder(ready.file)
        }
        return view()
      }
    } catch { return {...view(),error:'The update request failed.'} }
    return {error:'Unavailable'}
  })
  // Unused downloads beside an AppImage or in a private temp folder go away on
  // quit; files saved for you (Downloads, portable folder) stay.
  // Synchronous: the process may exit before an asynchronous removal runs.
  app.on('before-quit',()=>{
    downloading?.abort()
    const drop=path=>{ try { if (path) rmSync(path,{force:true}) } catch { /* left for the OS temp cleaner */ } }
    drop(partial)
    if (ready && !ready.launched) {
      if (ready.kind==='appimage') drop(ready.file)
      if (ready.kind==='nsis') { drop(ready.file); try { rmdirSync(ready.privateDir) } catch { /* not empty or gone */ } }
    }
  })
  return {view}
}
