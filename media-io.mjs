// Local media I/O for the clip editor (IPC 'media'). The page works with
// opaque handles and never sees or names a path:
//   - files the user picked (Open dialog) or dropped (the preload hands over
//     the trusted OS drop), and files other main modules register (Clip That
//     clips, finished exports): read(handle, start, end) gives copies of at
//     most 4 MB (F15), checked against the file the handle was made for.
//   - exports: export.begin opens the Save dialog and a private .part next to
//     the destination (O_EXCL, 0600); write takes ≤ 4 MB at a position (MP4
//     fast start patches its reserved header); commit publishes by hard link
//     without replacing anything; abort (and any navigation, crash or quit)
//     removes the .part.
//   - projects: <userData>/edits/<id>.json (0600, ≤ 256 KB, atomic), the
//     strict Project v2 schema (Editor B rundown, no music track in v1).
import {app, dialog} from 'electron'
import {randomBytes, randomUUID} from 'node:crypto'
import {constants, existsSync, unlinkSync} from 'node:fs'
import {link, mkdir, open, readFile, readdir, rename, unlink} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {checkPath, regular, validName, FileNotice} from './channel-files.mjs'

const CHUNK_MAX=4*1024*1024
const EXPORT_MAX=64*1024*1024*1024
const HANDLES_MAX=512
const PROJECT_MAX=256*1024
const EDITS='edits'
const EXPORT_KINDS={
  mp4:{ext:'mp4',filter:{name:'MP4 video',extensions:['mp4']}},
  webm:{ext:'webm',filter:{name:'WebM video',extensions:['webm']}},
  m4a:{ext:'m4a',filter:{name:'M4A audio',extensions:['m4a']}},
  ogg:{ext:'ogg',filter:{name:'Ogg audio',extensions:['ogg']}},
}
const OPEN_FILTERS=[{name:'Video and audio',extensions:['mp4','m4v','mov','webm','mkv','m4a','mp3','ogg','opus','oga','wav','flac','aac']},{name:'All files',extensions:['*']}]
const activity={opened:0,reads:0,exports:0,committed:0,aborted:0,saved:0,rejected:0}
export const mediaIOActivity=()=>({...activity})

// ---- Project v2 (plan-media-studio-026 addendum 026b B2) ----
// Every object is closed: an unknown key anywhere (music, tracks, …) is refused.
const ID=/^[A-Za-z0-9_-]{1,64}$/
const CONTROL=/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u
class Invalid extends Error {}
const plain=v=>!!v && typeof v==='object' && !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype
function closed(obj,keys,where) {
  if (!plain(obj)) throw new Invalid(`${where} must be an object.`)
  for (const k of Object.keys(obj)) if (!keys.includes(k)) throw new Invalid(k==='music' || k==='tracks' ? `${where}.${k} is not allowed: projects have one audio/video lane and no music track.` : `${where}.${k} is not allowed.`)
  for (const k of keys) if (!Object.hasOwn(obj,k)) throw new Invalid(`${where}.${k} is missing.`)
}
const num=(v,where,min,max)=>{ if (typeof v!=='number' || !Number.isFinite(v) || v<min || v>max) throw new Invalid(`${where} must be a number from ${min} to ${max}.`); return v }
const int=(v,where,min,max)=>{ num(v,where,min,max); if (!Number.isInteger(v)) throw new Invalid(`${where} must be a whole number.`); return v }
const str=(v,where,max,{empty=false}={})=>{ if (typeof v!=='string' || v.length>max || (!empty && !v.trim()) || CONTROL.test(v)) throw new Invalid(`${where} must be text of at most ${max} characters.`); return v }
const id=(v,where)=>{ if (typeof v!=='string' || !ID.test(v)) throw new Invalid(`${where} must be an id (letters, digits, _ or -).`); return v }
const oneOf=(v,where,list)=>{ if (!list.includes(v)) throw new Invalid(`${where} must be one of ${list.join(', ')}.`); return v }
const HOUR=3600, EPS=0.001
export function validateProject(p) {
  closed(p,['v','id','title','createdAt','updatedAt','sources','rundown','activeSource','output'],'project')
  if (p.v!==2) throw new Invalid('project.v must be 2.')
  id(p.id,'project.id'); str(p.title,'project.title',120)
  int(p.createdAt,'project.createdAt',1,8.64e15); int(p.updatedAt,'project.updatedAt',p.createdAt,8.64e15)
  if (!Array.isArray(p.sources) || p.sources.length>64) throw new Invalid('project.sources must be a list of at most 64 sources.')
  const sources=new Map()
  p.sources.forEach((s,i)=>{
    const at=`project.sources[${i}]`
    closed(s,['id','handle','label','kind','duration','video','audio','marks','pending'],at)
    id(s.id,`${at}.id`)
    if (sources.has(s.id)) throw new Invalid(`${at}.id is used twice.`)
    if (s.handle!==null && (typeof s.handle!=='string' || !/^[0-9a-f-]{36}$/.test(s.handle))) throw new Invalid(`${at}.handle must be a media handle or null.`)
    str(s.label,`${at}.label`,80); oneOf(s.kind,`${at}.kind`,['clip','file'])
    num(s.duration,`${at}.duration`,0.001,4*HOUR)
    if (s.video!==null) { closed(s.video,['codec','w','h','fps'],`${at}.video`); str(s.video.codec,`${at}.video.codec`,64); int(s.video.w,`${at}.video.w`,1,16384); int(s.video.h,`${at}.video.h`,1,16384); num(s.video.fps,`${at}.video.fps`,0.001,480) }
    if (s.audio!==null) { closed(s.audio,['codec','rate','ch'],`${at}.audio`); str(s.audio.codec,`${at}.audio.codec`,64); int(s.audio.rate,`${at}.audio.rate`,8000,384000); int(s.audio.ch,`${at}.audio.ch`,1,32) }
    if (s.video===null && s.audio===null) throw new Invalid(`${at} needs video or audio.`)
    if (!Array.isArray(s.marks) || s.marks.length>2048) throw new Invalid(`${at}.marks must be a list of at most 2048 marks.`)
    s.marks.forEach((m,k)=>{ closed(m,['t','kind'],`${at}.marks[${k}]`); num(m.t,`${at}.marks[${k}].t`,0,s.duration+EPS); oneOf(m.kind,`${at}.marks[${k}].kind`,['mark','clip']) })
    closed(s.pending,['in','out'],`${at}.pending`)
    for (const k of ['in','out']) if (s.pending[k]!==null) num(s.pending[k],`${at}.pending.${k}`,0,s.duration+EPS)
    if (s.pending.in!==null && s.pending.out!==null && s.pending.out<=s.pending.in) throw new Invalid(`${at}.pending.out must be after in.`)
    sources.set(s.id,s)
  })
  if (!Array.isArray(p.rundown) || p.rundown.length>512) throw new Invalid('project.rundown must be a list of at most 512 rows.')
  const rows=new Set()
  p.rundown.forEach((r,i)=>{
    const at=`project.rundown[${i}]`
    closed(r,['id','src','in','out','title','mute','gain'],at)
    id(r.id,`${at}.id`)
    if (rows.has(r.id)) throw new Invalid(`${at}.id is used twice.`)
    rows.add(r.id)
    const s=sources.get(r.src)
    if (!s) throw new Invalid(`${at}.src names no source.`)
    num(r.in,`${at}.in`,0,s.duration); num(r.out,`${at}.out`,0,s.duration+EPS)
    if (r.out<=r.in) throw new Invalid(`${at}.out must be after in.`)
    str(r.title,`${at}.title`,120,{empty:true})
    if (typeof r.mute!=='boolean') throw new Invalid(`${at}.mute must be true or false.`)
    num(r.gain,`${at}.gain`,0,4)
  })
  if (p.activeSource!==null && !sources.has(p.activeSource)) throw new Invalid('project.activeSource names no source.')
  closed(p.output,['preset','res','fps'],'project.output')
  oneOf(p.output.preset,'project.output.preset',['small','compatible','lossless','audio'])
  oneOf(p.output.res,'project.output.res',['source','2160p','1440p','1080p','720p','480p'])
  oneOf(p.output.fps,'project.output.fps',['source',24,25,30,50,60])
  return p
}

export function installMediaIO({win,trusted,userData}) {
  const handles=new Map()   // handle -> {path, name, size, dev, ino, mtimeNs, kind, file}
  const exports=new Map()   // id -> {dest, part, file, high, kind}
  const edits=join(userData,EDITS)

  // ---- handles
  async function register(path,{kind='file'}={}) {
    const {file,stat,size}=await regular(path)
    await file.close()
    if (handles.size>=HANDLES_MAX) throw new FileNotice('Too many files open. Close some first.')
    const handle=randomUUID()
    handles.set(handle,{path,name:basename(path),size,dev:stat.dev,ino:stat.ino,mtimeNs:stat.mtimeNs,kind,file:null})
    activity.opened++
    return {handle,name:basename(path),size,kind}
  }
  async function fileOf(h) {
    if (h.file) return h.file
    const file=await open(h.path,constants.O_RDONLY | constants.O_NOFOLLOW)
    const s=await file.stat({bigint:true})
    if (!s.isFile() || s.dev!==h.dev || s.ino!==h.ino || Number(s.size)!==h.size || s.mtimeNs!==h.mtimeNs) { await file.close(); throw new FileNotice('This file changed on disk. Open it again.') }
    return h.file=file
  }
  async function read({handle,start,end}={}) {
    const h=typeof handle==='string' && handles.get(handle)
    if (!h) throw new FileNotice('Open the file again.')
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>h.size) throw new FileNotice('Invalid range.')
    if (end-start>CHUNK_MAX) throw new FileNotice('Read at most 4 MB at a time.')
    const file=await fileOf(h), bytes=new Uint8Array(end-start)
    let at=0
    while (at<bytes.length) {
      const {bytesRead}=await file.read(bytes,at,bytes.length-at,start+at)
      if (!bytesRead) throw new FileNotice('This file changed on disk. Open it again.')
      at+=bytesRead
    }
    activity.reads++
    return {bytes}
  }
  async function release(handle) {
    const h=handles.get(handle)
    handles.delete(handle)
    await h?.file?.close().catch(()=>{})
  }
  async function pick() {
    const result=await dialog.showOpenDialog(win,{title:'Add to the editor',buttonLabel:'Add',filters:OPEN_FILTERS,properties:['openFile','multiSelections','dontAddToRecent']})
    if (result.canceled || !result.filePaths.length) return {cancelled:true}
    const files=[], errors=[]
    for (const path of result.filePaths.slice(0,32)) {
      try { files.push(await register(path)) } catch (err) { errors.push({name:basename(path).slice(0,255),error:err instanceof FileNotice ? err.message : 'Cannot open this file.'}) }
    }
    return {files,errors,skipped:Math.max(0,result.filePaths.length-32)}
  }

  // ---- exports
  async function begin({suggestedName,kind}={}) {
    const k=EXPORT_KINDS[kind]
    if (!k) throw new FileNotice('Choose an export format.')
    let name=typeof suggestedName==='string' ? suggestedName.trim().slice(0,200) : ''
    name=name.replace(/\.[A-Za-z0-9]{1,5}$/,'')
    if (!validName(`${name}.${k.ext}`)) name='Soundstage export'
    const result=await dialog.showSaveDialog(win,{title:'Export',defaultPath:join(app.getPath('videos'),`${name}.${k.ext}`),filters:[k.filter],properties:['dontAddToRecent','showOverwriteConfirmation','createDirectory']})
    if (result.canceled || !result.filePath) return {cancelled:true}
    let dest=result.filePath
    if (!dest.toLowerCase().endsWith(`.${k.ext}`)) dest+=`.${k.ext}`
    checkPath(dest)
    if (existsSync(dest)) throw new FileNotice('Choose a new file name. Existing files are never replaced.')
    const part=join(dirname(dest),`.soundstage-${randomUUID()}.part`)
    const file=await open(part,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,0o600)
    const exportId=randomUUID()
    exports.set(exportId,{dest,part,file,high:0,kind})
    activity.exports++
    return {id:exportId,name:basename(dest)}
  }
  function exportOf(exportId) {
    const x=typeof exportId==='string' && exports.get(exportId)
    if (!x) throw new FileNotice('This export has ended.')
    return x
  }
  async function write({id:exportId,position,data}={}) {
    const x=exportOf(exportId)
    if (!(data instanceof Uint8Array) || !data.byteLength) throw new FileNotice('Nothing to write.')
    if (data.byteLength>CHUNK_MAX) throw new FileNotice('Write at most 4 MB at a time.')
    const at=position===undefined ? x.high : position
    // No holes: a write starts inside what is written, or right after it.
    if (!Number.isSafeInteger(at) || at<0 || at>x.high || at+data.byteLength>EXPORT_MAX) throw new FileNotice('Invalid write position.')
    let done=0
    while (done<data.byteLength) done+=(await x.file.write(data,done,data.byteLength-done,at+done)).bytesWritten
    x.high=Math.max(x.high,at+data.byteLength)
    return {written:x.high}
  }
  async function commit(exportId) {
    const x=exportOf(exportId)
    exports.delete(exportId)
    try {
      if (!x.high) throw new FileNotice('The export is empty.')
      await x.file.sync()
      await x.file.close()
      await link(x.part,x.dest)
    } catch (err) {
      await x.file.close().catch(()=>{})
      await unlink(x.part).catch(()=>{})
      activity.aborted++
      throw err.code==='EEXIST' ? new FileNotice('Choose a new file name. Existing files are never replaced.') : err
    }
    await unlink(x.part).catch(()=>{})
    activity.committed++
    const out=await register(x.dest,{kind:'export'}).catch(()=>null)
    return {name:basename(x.dest),size:x.high,handle:out?.handle ?? null}
  }
  async function abort(exportId) {
    const x=typeof exportId==='string' && exports.get(exportId)
    if (!x) return {}
    exports.delete(exportId)
    await x.file.close().catch(()=>{})
    await unlink(x.part).catch(()=>{})
    activity.aborted++
    return {}
  }

  // ---- projects
  const projectFile=pid=>join(edits,`${id(pid,'project id')}.json`)
  async function readProject(pid) {
    const file=await open(projectFile(pid),constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const s=await file.stat()
      if (!s.isFile() || s.size>PROJECT_MAX*2) throw new Invalid('Project file too large.')
      return JSON.parse(await file.readFile('utf8'))
    } finally { await file.close() }
  }
  async function save(project) {
    validateProject(project)
    const stored={format:'soundstage-edit',project:structuredClone(project),local:{}}
    // Where each source lives stays in main: the page's handle becomes a
    // local reference here, and a fresh handle when the project loads.
    let previous=null
    try { previous=(await readProject(project.id))?.local ?? null } catch { /* new */ }
    for (const s of stored.project.sources) {
      const h=s.handle && handles.get(s.handle)
      if (h) stored.local[s.id]={path:h.path,size:h.size,mtimeNs:String(h.mtimeNs),kind:h.kind}
      else if (previous?.[s.id]) stored.local[s.id]=previous[s.id]
      s.handle=null
    }
    const text=JSON.stringify(stored)
    if (Buffer.byteLength(text)>PROJECT_MAX) throw new Invalid('This project is larger than 256 KB.')
    await mkdir(edits,{recursive:true,mode:0o700})
    const temp=join(edits,`.${project.id}.${randomBytes(6).toString('hex')}.tmp`)
    const file=await open(temp,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,0o600)
    try { await file.writeFile(text); await file.sync() } finally { await file.close() }
    try { await rename(temp,projectFile(project.id)) } catch (err) { await unlink(temp).catch(()=>{}); throw err }
    activity.saved++
    return {id:project.id,updatedAt:project.updatedAt,bytes:Buffer.byteLength(text)}
  }
  async function load(pid) {
    let stored
    try { stored=await readProject(pid) } catch (err) { if (err.code==='ENOENT') throw new FileNotice('This project no longer exists.'); throw err }
    if (!plain(stored) || stored.format!=='soundstage-edit' || !plain(stored.local)) throw new Invalid('This is not a Soundstage project.')
    const project=validateProject(stored.project)
    const missing=[]
    for (const s of project.sources) {
      const where=stored.local[s.id]
      s.handle=null
      if (!plain(where) || typeof where.path!=='string') { missing.push(s.id); continue }
      try {
        const h=await register(where.path,{kind:where.kind==='clip' ? 'clip' : 'file'})
        const now=handles.get(h.handle)
        if (now.size!==where.size || String(now.mtimeNs)!==where.mtimeNs) { await release(h.handle); missing.push(s.id); continue }
        s.handle=h.handle
      } catch { missing.push(s.id) }
    }
    return {project,missing}
  }
  async function list() {
    let names
    try { names=await readdir(edits) } catch { return {projects:[],invalid:0} }
    const projects=[]
    let invalid=0
    for (const n of names.filter(n=>/^[A-Za-z0-9_-]{1,64}\.json$/.test(n)).slice(0,500)) {
      try {
        const stored=await readProject(n.slice(0,-5))
        const p=validateProject(stored.project)
        projects.push({id:p.id,title:p.title,updatedAt:p.updatedAt,sources:p.sources.length,rows:p.rundown.length,runtime:p.rundown.reduce((t,r)=>t+r.out-r.in,0)})
      } catch { invalid++ }
    }
    projects.sort((a,b)=>b.updatedAt-a.updatedAt)
    return {projects,invalid}
  }

  // Exports and open files belong to the page that made them.
  async function reset() {
    await Promise.all([...exports.keys()].map(abort))
    await Promise.all([...handles.keys()].map(release))
  }
  for (const name of ['did-start-navigation','render-process-gone','destroyed']) win.webContents.on(name,()=>{ void reset() })
  // Quit: no .part survives (synchronous, the process is ending).
  app.on('will-quit',()=>{ for (const x of exports.values()) { try { unlinkSync(x.part) } catch { /* gone */ } } exports.clear() })

  async function handle(e,op,arg) {
    if (!trusted(e)) return {error:'Unavailable'}
    try {
      switch (op) {
        case 'open': return await pick()
        case 'drop': {
          if (typeof arg!=='string' || !arg || arg.length>32767) throw new FileNotice('Drop a file saved on this computer.')
          return {files:[await register(arg)],errors:[]}
        }
        case 'stat': { const h=typeof arg==='string' && handles.get(arg); if (!h) throw new FileNotice('Open the file again.'); return {name:h.name,size:h.size,kind:h.kind} }
        case 'read': return await read(arg)
        case 'release': await release(arg); return {}
        case 'export.begin': return await begin(arg)
        case 'export.write': return await write(arg)
        case 'export.commit': return await commit(arg)
        case 'export.abort': return await abort(arg)
        case 'project.list': return await list()
        case 'project.load': return await load(arg)
        case 'project.save': return await save(arg)
        case 'project.delete': await unlink(projectFile(arg)).catch(err=>{ if (err.code!=='ENOENT') throw err }); return {}
        default: return {error:'Unavailable'}
      }
    } catch (err) {
      if (err instanceof Invalid) { activity.rejected++; return {error:err.message,invalid:true} }
      return {error:err instanceof FileNotice ? err.message : err.code==='ENOSPC' ? 'Not enough disk space.' : err.code==='EACCES' || err.code==='EPERM' || err.code==='EROFS' ? 'Cannot write there. Choose another folder.' : 'Media request failed.'}
    }
  }
  // For other main modules (Clip That): register a saved clip as a handle.
  return {handle,reset,register:(path,options)=>register(path,options),activity:()=>({...activity,handles:handles.size,exports:exports.size})}
}
