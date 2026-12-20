// Server Media Viewer & Space Manager, main side (IPC 'media-library').
//
// What the page gets: opaque refs (random UUIDs) with a name, size, time,
// kind, channel and folder. The real {channel, path} stays here, in a map
// that belongs to one scan of one connection, and is dropped on leave.
//
// Network: scanning lists files (ftgetfilelist) and never opens a transfer.
// A download starts only when the user opens (preview) or saves an item.
//   - up to 64 MB: kept in memory (LRU, 96 MB in total) and read by the page
//     in copies of at most 4 MB (F15).
//   - larger audio/video: written to <userData>/media-cache/<session>/ with a
//     per-file AES-256-CTR key that only lives in this process, and played
//     through ssmedia://<128-bit token>/ with HTTP Range (reads wait for bytes
//     still arriving). Only audio/video containers are ever served there.
// The cache is removed on leave, page navigation or crash, quit, and swept
// at startup (a crash leaves ciphertext whose key died with the process).
import {dialog} from 'electron'
import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto'
import {existsSync, rmSync} from 'node:fs'
import {mkdir, open, rm} from 'node:fs/promises'
import {extname, join} from 'node:path'
import {ErrorCode} from '@honeybbq/teamspeak'
import {getServerVariables} from '@honeybbq/teamspeak/client'
import {incomplete, listTree, deletePaths, openDownloadStream, saveFile, message, fileError, removePartial, FileNotice, reserved, createFolder, movePaths, planClashes, serverPath, validName} from './channel-files.mjs'

export const MEDIA_SCHEME='ssmedia'
// Passed to protocol.registerSchemesAsPrivileged before app ready (main.mjs).
export const MEDIA_SCHEME_PRIVILEGES={scheme:MEDIA_SCHEME,privileges:{standard:true,secure:true,stream:true,supportFetchAPI:true,corsEnabled:false,bypassCSP:false}}
const CACHE_DIR='media-cache'
const MEMORY_MAX=64*1024*1024, MEMORY_TOTAL=96*1024*1024
const DISK_TOTAL=2*1024*1024*1024
const CHUNK_MAX=4*1024*1024
const LIMITS={channels:128,entries:5000,depth:16}
const PREVIEWS_AT_ONCE=2
const READ_WAIT=30000
const KINDS={video:['mp4','m4v','mov','webm','mkv','avi','ts','mts'],image:['png','jpg','jpeg','gif','webp','avif','bmp','heic','heif','svg','tif','tiff'],audio:['mp3','m4a','aac','ogg','oga','opus','wav','flac','weba']}
// Extension class for totals only; what a file IS comes from its bytes.
const kindOf=name=>{ const ext=extname(name).slice(1).toLowerCase(); return Object.keys(KINDS).find(k=>KINDS[k].includes(ext)) ?? 'other' }
// Audio/video containers by magic bytes: the only types ssmedia:// serves.
export function sniffMedia(b) {
  const at=(o,s)=>b.length>=o+s.length && s.every((x,i)=>b[o+i]===x)
  const text=(o,n)=>b.length>=o+n ? String.fromCharCode(...b.subarray(o,o+n)) : ''
  if (at(0,[0x1a,0x45,0xdf,0xa3])) return 'video/webm'
  if (text(4,4)==='ftyp') {
    const brand=text(8,4)
    if (/^(avif|avis|heic|heix|hevc|mif1|msf1|heim|heis)$/.test(brand)) return null
    return brand==='M4A ' || brand==='M4B ' ? 'audio/mp4' : 'video/mp4'
  }
  if (text(0,4)==='OggS') return 'audio/ogg'
  if (text(0,4)==='RIFF' && text(8,4)==='WAVE') return 'audio/wav'
  if (text(0,4)==='fLaC') return 'audio/flac'
  if (text(0,3)==='ID3' || (b[0]===0xff && (b[1]&0xe6)===0xe2)) return 'audio/mpeg'
  if (b[0]===0xff && (b[1]&0xf6)===0xf0) return 'audio/aac'
  return null
}
const activity={scans:0,previews:0,memory:0,disk:0,tokens:0,removes:0,saves:0}
export const mediaLibraryActivity=()=>({...activity})
const cidText=id=>typeof id==='string' && /^\d{1,20}$/.test(id)
const text=(value,max)=>typeof value==='string' ? value.slice(0,max) : ''

// Bytes arriving from one download: in memory, or encrypted on disk.
class Download {
  constructor({size,disk,path}) {
    this.size=size; this.written=0; this.done=false; this.error=null; this.waiters=new Set()
    this.controller=new AbortController(); this.used=Date.now()
    if (disk) {
      this.path=path; this.key=randomBytes(32); this.nonce=randomBytes(8)
      this.cipher=createCipheriv('aes-256-ctr',this.key,this.iv(0))
    } else this.memory=Buffer.alloc(size)
  }
  iv(block) { const iv=Buffer.alloc(16); this.nonce.copy(iv,0); iv.writeBigUInt64BE(BigInt(block),8); return iv }
  async append(chunk) {
    if (this.written+chunk.byteLength>this.size) throw new FileNotice('The server sent more than the file size.')
    if (this.memory) this.memory.set(chunk,this.written)
    else {
      const sealed=this.cipher.update(chunk)
      await this.file.write(sealed,0,sealed.length,this.written)
    }
    this.written+=chunk.byteLength
    this.wake()
  }
  finish(error) { this.done=true; this.error=error ?? null; this.wake() }
  wake() { for (const w of this.waiters) w() }
  // Wait until [start, end) has arrived (or the download ended). Gives up
  // after 30 s without any new byte.
  async ready(end,signal) {
    let seen=this.written, deadline=Date.now()+READ_WAIT
    while (this.written<end && !this.done) {
      if (signal?.aborted) throw new FileNotice('Closed.')
      if (this.written!==seen) { seen=this.written; deadline=Date.now()+READ_WAIT }
      const left=deadline-Date.now()
      if (left<=0) throw new FileNotice('The download is taking too long.')
      await new Promise(resolve=>{
        const go=()=>{ clearTimeout(timer); this.waiters.delete(go); resolve() }
        const timer=setTimeout(go,Math.min(left,1000))
        this.waiters.add(go)
      })
    }
    if (this.written<end) throw this.error ?? new FileNotice('The download stopped before this part arrived.')
  }
  async read(start,end,signal) {
    await this.ready(end,signal)
    if (this.closed) throw new FileNotice('Closed.')
    this.used=Date.now()
    if (this.memory) return Buffer.from(this.memory.subarray(start,end))
    const sealed=Buffer.alloc(end-start)
    await this.file.read(sealed,0,sealed.length,start)
    const skip=start%16, decipher=createDecipheriv('aes-256-ctr',this.key,this.iv(Math.floor(start/16)))
    return decipher.update(Buffer.concat([Buffer.alloc(skip),sealed])).subarray(skip)
  }
  async close() {
    if (this.closed) return
    this.closed=true
    this.controller.abort()
    this.finish(this.error ?? new FileNotice('Closed.'))
    this.memory=null
    if (this.key) this.key.fill(0)
    await this.file?.close().catch(()=>{})
    if (this.path) await rm(this.path,{force:true}).catch(()=>{})
  }
}

export function installMediaLibrary({win,trusted,session,userData}) {
  const root=join(userData,CACHE_DIR)
  // Startup: nothing from an earlier run survives (rmSync: before any page).
  const sweep=()=>{ if (existsSync(root)) rmSync(root,{recursive:true,force:true,maxRetries:3}) }
  sweep()
  let scope            // {session, refs:Map, passwords:Map, denied:Set, scan, previews:Map, dir}
  const tokens=new Map() // token -> preview (main window only)
  let running=0
  const queue=[]
  const slot=async()=>{ if (running<PREVIEWS_AT_ONCE) { running++; return } await new Promise(r=>queue.push(r)); running++ }
  const free=()=>{ running--; queue.shift()?.() }

  function current() {
    const s=session()
    if (!s?.live) throw new FileNotice('Not connected.')
    if (scope?.session!==s) { void reset(); scope={session:s,refs:new Map(),passwords:new Map(),denied:new Set(),previews:new Map(),dir:null} }
    return scope
  }
  function channel(sc,id) {
    const ch=cidText(id) && sc.session.client.view.channel(BigInt(id))
    if (!ch) throw new FileNotice('That channel no longer exists.')
    return ch
  }
  const channelName=(sc,cid)=>text(sc.session.client.view.channel(cid)?.name ?? 'channel',64)
  function allChannels(sc) {
    const v=sc.session.client.view, out=[]
    const visit=(list,depth)=>{ for (const ch of list) { if (out.length>=LIMITS.channels) return; out.push(ch); if (depth<16) visit(v.children(ch.id),depth+1) } }
    visit(v.children(),0)
    return out
  }

  // ---- scan: listing only, one channel at a time, cancellable.
  async function scan(sc,arg) {
    sc.scan?.abort()
    const controller=sc.scan=new AbortController(), {signal}=controller
    activity.scans++
    const depth=Number.isInteger(arg?.maxDepth) ? Math.min(Math.max(arg.maxDepth,1),LIMITS.depth) : LIMITS.depth
    let list
    if (arg?.channels===undefined || arg.channels==='all') list=allChannels(sc)
    else if (Array.isArray(arg.channels) && arg.channels.length<=LIMITS.channels) list=arg.channels.map(id=>channel(sc,id))
    else throw new FileNotice('Choose channels to scan.')
    const refs=new Map(), entries=[], channels=[]
    let budget=LIMITS.entries, truncated=false
    for (const [i,ch] of list.entries()) {
      if (signal.aborted) break
      if (i) await new Promise(r=>setTimeout(r,20))
      const id=String(ch.id), row={id,name:text(ch.name,64),status:'ok',files:0,bytes:0,locked:!!ch.hasPassword,deleteDenied:sc.denied.has(id)}
      channels.push(row)
      const password=sc.passwords.get(id)
      if (ch.hasPassword && password===undefined) { row.status='locked'; continue }
      if (budget<=0) { row.status='skipped'; truncated=true; continue }
      let tree
      try { tree=await listTree(sc.session,ch.id,password,{maxDepth:depth,max:budget,signal}) }
      catch (err) {
        if (signal.aborted) break
        row.detail=fileError(sc.session,err).detail
        if (err.code===ErrorCode.ChannelInvalidPassword) { sc.passwords.delete(id); row.status='locked'; row.wrongPassword=password!==undefined; continue }
        if (err.code===ErrorCode.PermissionsClientInsufficient || err.code===ErrorCode.FileInvalidPermissions) { row.status='hidden'; continue }
        row.status='error'; row.error=message(err); continue
      }
      budget-=tree.entries.length
      if (tree.truncated) truncated=true
      row.skipped=tree.skipped
      // Folder totals from what this listing saw (a folder at the depth limit is partial).
      const folders=new Map()
      for (const e of tree.entries) if (e.isDirectory) folders.set(e.path,{files:0,bytes:0,partial:e.depth>=depth})
      for (const e of tree.entries) {
        if (e.isDirectory) continue
        row.files++; row.bytes+=e.size
        for (const [p,f] of folders) if (e.path.startsWith(p+'/')) { f.files++; f.bytes+=e.size }
      }
      for (const e of tree.entries) {
        const ref=randomUUID(), folder=e.path.slice(0,e.path.lastIndexOf('/')) || '/'
        const f=folders.get(e.path)
        // A folder's size is what it holds (what deleting it frees, F6).
        refs.set(ref,{cid:ch.id,path:e.path,size:e.isDirectory?f.bytes:e.size,name:e.name,isFolder:e.isDirectory,modified:e.modified})
        entries.push({ref,name:e.name,size:e.isDirectory?f.bytes:e.size,modified:e.modified,channel:id,channelName:row.name,folder,
          incomplete:!e.isDirectory && incomplete(e.name),kind:e.isDirectory?'folder':kindOf(e.name),...(e.isDirectory?{files:f.files,partial:f.partial}:{}),...(reserved(e.path)?{reserved:true}:{})})
      }
    }
    if (sc.scan!==controller) throw new FileNotice('Scan replaced by a newer one.')
    sc.scan=null
    if (signal.aborted) return {cancelled:true}
    sc.refs=refs
    let quota=null
    try {
      const vars=await getServerVariables(sc.session.client,{signal:sc.session.abort.signal,timeoutMs:8000})
      const q=Number(vars?.virtualserver_storage_quota)
      if (Number.isFinite(q) && q>=0 && q<4294967295) quota={mb:q}
    } catch { /* optional */ }
    const files=channels.reduce((n,c)=>n+c.files,0), bytes=channels.reduce((n,c)=>n+c.bytes,0)
    return {entries,channels,total:{files,bytes},quota,truncated,at:Date.now(),limits:{...LIMITS,maxDepth:depth}}
  }
  function entryOf(sc,ref) {
    const e=typeof ref==='string' && sc.refs.get(ref)
    if (!e) throw new FileNotice('Refresh the list and select the file again.')
    return e
  }

  // ---- previews: memory up to 64 MB, encrypted disk cache above.
  function evict(sc,mode,need) {
    const budget=mode==='memory' ? MEMORY_TOTAL : DISK_TOTAL
    const used=()=>[...sc.previews.values()].filter(p=>p.mode===mode).reduce((n,p)=>n+p.size,0)
    const old=[...sc.previews.values()].filter(p=>p.mode===mode && p.download.done).sort((a,b)=>a.download.used-b.download.used)
    while (used()+need>budget && old.length) closePreview(sc,old.shift())
    return used()+need<=budget
  }
  async function cacheDir(sc) {
    if (sc.dir) return sc.dir
    await mkdir(root,{recursive:true,mode:0o700})
    const dir=join(root,randomBytes(16).toString('hex'))
    await mkdir(dir,{mode:0o700})
    return sc.dir=dir
  }
  async function preview(sc,ref) {
    const e=entryOf(sc,ref)
    if (e.isFolder) throw new FileNotice('Folders have no preview.')
    if (incomplete(e.name)) throw new FileNotice('This upload isn’t finished.')
    if (!e.size) throw new FileNotice('This file is empty.')
    const open_=sc.previews.get(ref)
    if (open_) return describe(open_)
    const mode=e.size<=MEMORY_MAX ? 'memory' : 'disk'
    if (mode==='disk' && e.size>DISK_TOTAL) return {ref,mode:'none',size:e.size,reason:'This file is too large to preview. Save it to your computer to watch.'}
    if (!evict(sc,mode,e.size)) return {ref,mode:'none',size:e.size,reason:'Close other previews first.'}
    activity.previews++
    const path=mode==='disk' ? join(await cacheDir(sc),`${randomUUID()}.part`) : null
    const download=new Download({size:e.size,disk:mode==='disk',path})
    const p={ref,mode,size:e.size,download,token:null,type:null,entry:e}
    sc.previews.set(ref,p)
    // Exclusive create, read + write (the stream reads back what arrived).
    if (path) { download.file=await open(path,'wx+',0o600); activity.disk++ } else activity.memory++
    void fetchInto(sc,p)
    if (mode==='disk') {
      // Serve only audio/video: decide from the first bytes.
      try { await download.ready(Math.min(e.size,4096)) } catch (err) { closePreview(sc,p); throw err }
      const head=await download.read(0,Math.min(e.size,4096))
      p.type=sniffMedia(head)
      if (!p.type) { closePreview(sc,p); return {ref,mode:'none',size:e.size,reason:'This file can’t be previewed here. Save it to your computer to open it.'} }
      p.token=randomBytes(16).toString('hex')
      tokens.set(p.token,p)
      activity.tokens++
    }
    return describe(p)
  }
  const describe=p=>({ref:p.ref,mode:p.mode,size:p.size,received:p.download.written,done:p.download.done,
    ...(p.token?{url:`${MEDIA_SCHEME}://${p.token}/media`,type:p.type}:{})})
  async function fetchInto(sc,p) {
    const d=p.download, password=sc.passwords.get(String(p.entry.cid))
    await slot()
    try {
      if (d.controller.signal.aborted) return
      const {stream,size,done}=await openDownloadStream(sc.session,p.entry.cid,p.entry.path,{password,signal:d.controller.signal})
      if (size!==d.size) { await stream.cancel().catch(()=>{}); throw new FileNotice('File size changed. Refresh the list.') }
      for await (const chunk of stream) await d.append(chunk)
      await done
      d.finish(d.written===d.size ? null : new FileNotice('Incomplete download. Try again.'))
    } catch (err) {
      d.finish(Object.assign(new FileNotice(fileError(sc.session,err).error),{cause:err}))
    } finally { free() }
  }
  function closePreview(sc,p) {
    if (sc.previews.get(p.ref)===p) sc.previews.delete(p.ref)
    if (p.token) tokens.delete(p.token)
    void p.download.close()
  }
  async function read(sc,{ref,start,end}={}) {
    const p=typeof ref==='string' && sc.previews.get(ref)
    if (!p) throw new FileNotice('Open the preview first.')
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>p.size) throw new FileNotice('Invalid range.')
    if (end-start>CHUNK_MAX) throw new FileNotice('Read at most 4 MB at a time.')
    const bytes=await p.download.read(start,end)
    return {bytes:new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength),size:p.size}
  }

  // ---- ssmedia://<token>/media with HTTP Range, on the main window's session only.
  function serve(request) {
    let url
    try { url=new URL(request.url) } catch { return new Response(null,{status:400}) }
    const p=tokens.get(url.hostname)
    if (!p || request.method!=='GET' || url.pathname!=='/media') return new Response(null,{status:404})
    const size=p.size, range=/^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
    let start=0, end=size
    if (range) {
      if (range[1]==='') { start=Math.max(0,size-Number(range[2])) }
      else { start=Number(range[1]); end=range[2]==='' ? size : Math.min(size,Number(range[2])+1) }
      if (!(start<end) || start>=size) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}})
    }
    let at=start
    const stop=new AbortController()
    const body=new ReadableStream({
      async pull(controller) {
        if (at>=end) return controller.close()
        const next=Math.min(end,at+1024*1024)
        try { const bytes=await p.download.read(at,next,stop.signal); at=next; controller.enqueue(new Uint8Array(bytes)) }
        catch (err) { controller.error(err) }
      },
      cancel() { stop.abort() },
    },{highWaterMark:2})
    const headers={'Content-Type':p.type,'Content-Length':String(end-start),'Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
    if (range) headers['Content-Range']=`bytes ${start}-${end-1}/${size}`
    return new Response(body,{status:range?206:200,headers})
  }
  win.webContents.session.protocol.handle(MEDIA_SCHEME,serve)

  // ---- delete and save (gesture-gated in the preload).
  async function remove(sc,refs) {
    if (!Array.isArray(refs) || !refs.length || refs.length>5000) throw new FileNotice('Choose files to delete.')
    const byChannel=new Map()
    for (const ref of new Set(refs)) {
      const e=entryOf(sc,ref)
      const list=byChannel.get(String(e.cid)) ?? []
      list.push({ref,...e})
      byChannel.set(String(e.cid),list)
    }
    activity.removes++
    const out={channels:[],deleted:0,gone:0,failed:0,freed:0}
    for (const [id,items] of byChannel) {
      const cid=BigInt(id), row={channel:id,channelName:channelName(sc,cid),deleted:[],gone:[],failed:[],freed:0}
      out.channels.push(row)
      // Soundstage pins never go with other files (the page doesn't offer them either).
      for (const i of items.filter(i=>reserved(i.path))) row.failed.push({ref:i.ref,error:'Soundstage pins aren’t deleted with other files. Change them in the pins menu.'})
      const rest=items.filter(i=>!reserved(i.path))
      const byPath=new Map(rest.map(i=>[i.path,i]))
      let result
      if (!rest.length) { out.failed+=row.failed.length; continue }
      try { result=await deletePaths(sc.session,cid,rest.map(i=>i.path),sc.passwords.get(id)) }
      catch (err) { for (const i of rest) row.failed.push({ref:i.ref,...fileError(sc.session,err)}); out.failed+=row.failed.length; continue }
      for (const p of result.deleted) { const i=byPath.get(p); row.deleted.push(i.ref); row.freed+=i.size }
      for (const p of result.gone) row.gone.push(byPath.get(p).ref)
      for (const f of result.failed) row.failed.push({ref:byPath.get(f.path).ref,detail:f.detail,error:f.code===ErrorCode.PermissionsClientInsufficient || f.code===ErrorCode.FileInvalidPermissions ? `You can’t delete files in #${row.channelName}. Server permissions.` : f.error})
      if (result.failed.some(f=>f.code===ErrorCode.PermissionsClientInsufficient || f.code===ErrorCode.FileInvalidPermissions)) sc.denied.add(id)
      for (const ref of [...row.deleted,...row.gone]) { const p=sc.previews.get(ref); if (p) closePreview(sc,p); sc.refs.delete(ref) }
      out.deleted+=row.deleted.length; out.gone+=row.gone.length; out.failed+=row.failed.length; out.freed+=row.freed
    }
    return out
  }
  async function save(sc,arg) {
    if (sc.saving) throw new FileNotice('Finish the current download first.')
    const prev=sc.held
    if (arg?.dismiss && arg.dismiss===prev?.ref) {
      sc.held=null; await prev.discard(); return {dismissed:true}
    }
    if (prev && arg?.resume!==prev.ref) throw new FileNotice('Continue or dismiss the interrupted download first.')
    const e=prev?.entry ?? entryOf(sc,arg)
    if (e.isFolder) throw new FileNotice('Save files one at a time.')
    if (incomplete(e.name)) throw new FileNotice('This upload isn’t finished.')
    const ctrl=sc.saving=new AbortController()
    try {
      let destination=prev?.destination
      if (!prev) {
        const result=await dialog.showSaveDialog(win,{title:`Save from ${channelName(sc,e.cid)}`,defaultPath:e.name,properties:['dontAddToRecent','showOverwriteConfirmation']})
        if (result.canceled || !result.filePath || sc!==scope) return {cancelled:true}
        destination=result.filePath
      }
      activity.saves++
      sc.held=null
      return await saveFile(sc.session,e.cid,e.path,destination,{password:sc.passwords.get(String(e.cid)),size:e.size,modified:e.modified,
        signal:ctrl.signal,previous:prev,hold:part=>{
          if (sc!==scope) return false
          sc.held={...part,entry:e,destination,ref:randomUUID()}
          return true
        }})
    } catch (err) {
      const held=sc.held
      if (!held) throw err
      return {...(ctrl.signal.aborted ? {cancelled:true} : fileError(sc.session,err)),partial:{ref:held.ref,name:e.name,have:held.have,size:e.size}}
    } finally { sc.saving=null }
  }

  // Everything per connection ends here (leave), and the session's cache folder goes.
  async function reset() {
    const sc=scope
    scope=undefined
    for (const t of [...tokens.keys()]) tokens.delete(t)
    if (!sc) return
    sc.scan?.abort()
    sc.saving?.abort()
    sc.removing?.controller.abort()
    await sc.held?.discard()
    sc.passwords.clear()
    sc.refs.clear()
    await Promise.all([...sc.previews.values()].map(p=>p.download.close()))
    sc.previews.clear()
    if (sc.dir) await rm(sc.dir,{recursive:true,force:true}).catch(()=>{})
  }
  // The page's tokens die with the page.
  for (const name of ['did-start-navigation','render-process-gone','destroyed']) win.webContents.on(name,()=>{ void reset() })

  async function handle(e,op,arg) {
    if (!trusted(e)) return {error:'Unavailable'}
    try {
      if (op==='state') {
        const sc=scope && scope.session===session() && session()?.live ? scope : null
        const state={connected:!!session()?.live,scanning:!!sc?.scan,previews:sc?.previews.size ?? 0,locked:sc ? [...sc.passwords.keys()] : [],deleteDenied:sc ? [...sc.denied] : []}
        if (sc?.removing?.progress) state.checkingDelete=sc.removing.progress
        return state
      }
      const sc=current()
      switch (op) {
        case 'channels': return {channels:allChannels(sc).map(ch=>({id:String(ch.id),name:text(ch.name,64),locked:!!ch.hasPassword,unlocked:sc.passwords.has(String(ch.id)),parent:ch.parentID?String(ch.parentID):null}))}
        case 'scan': {
          // A destination picker must not invalidate the selected source refs.
          if (arg?.foldersFor!==undefined) {
            const ch=channel(sc,arg.foldersFor)
            const tree=await listTree(sc.session,ch.id,sc.passwords.get(String(ch.id)),{maxDepth:LIMITS.depth,max:LIMITS.entries})
            return {folders:tree.entries.filter(e=>e.isDirectory && !reserved(e.path)).map(e=>e.path),truncated:tree.truncated}
          }
          return await scan(sc,arg)
        }
        case 'cancel':
          if (arg?.partial) {
            const job=sc.removing
            if (job?.ref===arg.partial && !job.committing) job.controller.abort()
          } else if (arg?.download) sc.saving?.abort()
          else sc.scan?.abort()
          return {}
        case 'info': { const x=entryOf(sc,arg); const p=sc.previews.get(arg); return {name:x.name,size:x.size,isFolder:x.isFolder,channelName:channelName(sc,x.cid),preview:p?describe(p):null} }
        case 'preview': return await preview(sc,arg)
        case 'read': return await read(sc,arg)
        case 'close': { const p=typeof arg==='string' && sc.previews.get(arg); if (p) closePreview(sc,p); return {} }
        case 'password': {
          const ch=channel(sc,arg?.channel)
          if (!ch.hasPassword) throw new FileNotice('This channel has no password.')
          if (typeof arg.password!=='string' || !arg.password || arg.password.length>256) throw new FileNotice('Enter the channel password.')
          sc.passwords.set(String(ch.id),arg.password)
          return {}
        }
        case 'forget': sc.passwords.clear(); return {}
        case 'remove': {
          if (!arg?.partial) return await remove(sc,arg)
          if (sc.removing) throw new FileNotice('Finish the current file check first.')
          const job=sc.removing={ref:arg.partial,controller:new AbortController()}
          try {
            return await removePartial(sc.session,job.ref,sc.passwords,win,{
              signal:job.controller.signal,
              progress:(bytes,total)=>{ job.progress={ref:job.ref,bytes,total} },
              commit:()=>{ job.committing=true }
            })
          } catch (err) {
            if (job.controller.signal.aborted && !job.committing) return {cancelled:true}
            throw err
          } finally { sc.removing=null }
        }
        case 'save': return await save(sc,arg)
        // [w031] New folder (parents made one level at a time) and Move to
        // a folder of this or another channel. Only a reviewed clash can
        // authorize deleting the old destination before the move.
        case 'mkdir': {
          const ch=channel(sc,arg?.channel), parent=arg?.folder==='/' || arg?.folder===undefined ? '' : serverPath(arg.folder)
          if (typeof arg?.name!=='string') throw new FileNotice('Enter a folder name.')
          const parts=arg.name.trim().split('/')
          for (const [i,part] of parts.entries()) if (!validName(part)) throw new FileNotice(`Check the name at level ${i+1}. Use / between folder names.`)
          return await createFolder(sc.session,ch.id,`${parent}/${parts.join('/')}`,{password:sc.passwords.get(String(ch.id))})
        }
        case 'move': {
          if (!Array.isArray(arg?.refs) || !arg.refs.length || arg.refs.length>200) throw new FileNotice('Choose what to move.')
          const items=arg.refs.map(ref=>entryOf(sc,ref)), cid=items[0].cid
          if (items.some(e=>!e.isFolder && incomplete(e.name))) throw new FileNotice('An unfinished upload can’t be moved.')
          if (items.some(i=>i.cid!==cid)) throw new FileNotice('Move files from one channel at a time.')
          const target=channel(sc,arg.to?.channel ?? String(cid))
          const folder=arg.to?.folder ?? '/', targetPassword=sc.passwords.get(String(target.id))
          const key=JSON.stringify([String(target.id),folder,arg.refs])
          if (arg.check===true) {
            const pending=sc.move={}
            const clashes=await planClashes(sc.session,target.id,folder,items.map((item,i)=>({...item,ref:arg.refs[i]})),targetPassword)
            if (pending!==sc.move) throw new FileNotice('Choose a destination again.')
            sc.move={key,clashes,ref:randomUUID()}
            return {plan:sc.move.ref,clashes}
          }
          const choices=new Map()
          if (arg.plan) {
            const plan=sc.move
            if (!plan || plan.key!==key || plan.ref!==arg.plan) throw new FileNotice('Choose a destination again.')
            sc.move=null
            for (const clash of plan.clashes) choices.set(entryOf(sc,clash.ref).path,{clash,choice:arg.choices?.[clash.ref]})
          }
          const result=await movePaths(sc.session,cid,items.map(i=>i.path),{channel:target.id,folder},{password:sc.passwords.get(String(cid)),targetPassword,choices})
          const byPath=new Map(arg.refs.map((ref,k)=>[items[k].path,ref]))
          for (const m of result.moved) { const ref=byPath.get(m.path); const p=sc.previews.get(ref); if (p) closePreview(sc,p); sc.refs.delete(ref) }
          return {moved:result.moved.length,skipped:result.skipped.map(s=>({ref:byPath.get(s.path) ?? null,name:s.path.slice(s.path.lastIndexOf('/')+1),reason:s.reason,detail:s.detail,left:s.left}))}
        }
        default: return {error:'Unavailable'}
      }
    } catch (err) { return fileError(scope?.session,err) }
  }
  // Your own server groups changed: delete refusals remembered per channel
  // no longer hold; the next attempt asks the server again.
  function groupsChanged(s){ if (scope?.session===s) scope.denied.clear() }
  // The Clip Editor's "Edit a copy": the whole preview, once it has
  // fully arrived, as bytes main hands to the editor's media-io (≤ 256 MB).
  async function copy(ref) {
    const sc=scope && scope.session===session() && session()?.live ? scope : null
    const p=sc && typeof ref==='string' && sc.previews.get(ref)
    if (!p) throw new FileNotice('Open the preview first.')
    if (p.size>256*1024*1024) throw new FileNotice('This file is too large to edit from the channel. Save it to this PC first.')
    // In 16 MB parts (each waits for its bytes; disk-cached previews decrypt per part).
    const bytes=new Uint8Array(p.size)
    for (let at=0;at<p.size;at+=16*1024*1024) { const end=Math.min(p.size,at+16*1024*1024); bytes.set(await p.download.read(at,end),at) }
    return bytes
  }
  return {handle,reset,sweep,groupsChanged,copy,activity:()=>({...activity,tokens:tokens.size,previews:scope?.previews.size ?? 0})}
}
