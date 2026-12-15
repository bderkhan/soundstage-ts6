// Local media I/O for the clip editor (IPC 'media' from the main window,
// 'editor-media' from the standalone Editor window: one instance per window,
// so handles die with the window that made them). The page works with
// opaque handles and never sees or names a path:
//   - files the user picked (Open dialog) or dropped (the preload hands over
//     the trusted OS drop, up to 32 files), files other main modules register
//     (Clip That clips, finished exports, hand-offs from the main window):
//     read(handle, start, end) gives copies of at most 4 MB (F15), checked
//     against the file the handle was made for.
//   - the media browser: library.list names the regular files in the clips
//     folder (custom folder from Settings honoured, created when missing),
//     newest first, at most 1000, as lightweight handles (no file is opened
//     until the page reads it); library.watch pushes 'media:library-changed'
//     (debounced 300 ms) so a Clip That save shows up at once; library.reveal
//     shows a file in the OS file manager.
//   - exports: export.begin opens the Save dialog in the clips folder and a
//     private .part next to the destination (O_EXCL, 0600); write takes
//     ≤ 4 MB at a position (MP4 fast start patches its reserved header);
//     commit publishes by hard link without replacing anything; abort (and
//     any navigation, crash, window close or quit) removes the .part.
//   - projects: <userData>/edits/<id>.json (0600, ≤ 256 KB, atomic), the
//     strict Project v3 schema (iMovie model: clips with speed / reverse /
//     freeze, connected audio lane, no music lane). A Project v2 (Editor B
//     rundown) loads upgraded to v3 and is saved as v3 from then on.
import {app, dialog, shell} from 'electron'
import {randomBytes, randomUUID} from 'node:crypto'
import {constants, existsSync, unlinkSync, watch} from 'node:fs'
import {link, lstat, mkdir, open, readdir, rename, unlink} from 'node:fs/promises'
import {basename, dirname, extname, join} from 'node:path'
import {checkPath, regular, validName, FileNotice} from './channel-files.mjs'
import {clipsFolder, clipsFolderEvents, shownFolder} from './clips.mjs'

const CHUNK_MAX=4*1024*1024
const EXPORT_MAX=64*1024*1024*1024
const HANDLES_MAX=512
const LIBRARY_MAX=1000
const FILES_OPEN_MAX=48
const DROP_MAX=32
const MEMORY_MAX=256*1024*1024
const PROJECT_MAX=256*1024
const EDITS='edits'
const EXPORT_KINDS={
  mp4:{ext:'mp4',filter:{name:'MP4 video',extensions:['mp4']}},
  webm:{ext:'webm',filter:{name:'WebM video',extensions:['webm']}},
  m4a:{ext:'m4a',filter:{name:'M4A audio',extensions:['m4a']}},
  ogg:{ext:'ogg',filter:{name:'Ogg audio',extensions:['ogg']}},
}
const VIDEO_EXT=['mp4','m4v','mov','webm','mkv'], AUDIO_EXT=['m4a','mp3','ogg','opus','oga','wav','flac','aac']
const OPEN_FILTERS=[{name:'Video and audio',extensions:[...VIDEO_EXT,...AUDIO_EXT]},{name:'All files',extensions:['*']}]
const LIBRARY_EXT=new Set(OPEN_FILTERS[0].extensions)
const activity={opened:0,reads:0,exports:0,committed:0,aborted:0,saved:0,rejected:0}
export const mediaIOActivity=()=>({...activity})
// The media browser and Project v3 upgrade (separate: smoke.cjs pins the set above).
const library={listed:0,watchEvents:0,upgraded:0}
export const mediaIOLibraryActivity=()=>({...library})

// ---- Project schema ----
// Every object is closed: an unknown key anywhere (music, tracks, titles, …) is refused.
const ID=/^[A-Za-z0-9_-]{1,64}$/
const CONTROL=/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u
class Invalid extends Error {}
const plain=v=>!!v && typeof v==='object' && !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype
const LANES='projects have one primary track and one connected audio lane, and no music track'
function closed(obj,keys,where) {
  if (!plain(obj)) throw new Invalid(`${where} must be an object.`)
  for (const k of Object.keys(obj)) if (!keys.includes(k)) throw new Invalid(['music','tracks','titles'].includes(k) ? `${where}.${k} is not allowed: ${LANES}.` : `${where}.${k} is not allowed.`)
  for (const k of keys) if (!Object.hasOwn(obj,k)) throw new Invalid(`${where}.${k} is missing.`)
}
const num=(v,where,min,max)=>{ if (typeof v!=='number' || !Number.isFinite(v) || v<min || v>max) throw new Invalid(`${where} must be a number from ${min} to ${max}.`); return v }
const int=(v,where,min,max)=>{ num(v,where,min,max); if (!Number.isInteger(v)) throw new Invalid(`${where} must be a whole number.`); return v }
const str=(v,where,max,{empty=false}={})=>{ if (typeof v!=='string' || v.length>max || (!empty && !v.trim()) || CONTROL.test(v)) throw new Invalid(`${where} must be text of at most ${max} characters.`); return v }
const id=(v,where)=>{ if (typeof v!=='string' || !ID.test(v)) throw new Invalid(`${where} must be an id (letters, digits, _ or -).`); return v }
const oneOf=(v,where,list)=>{ if (!list.includes(v)) throw new Invalid(`${where} must be one of ${list.join(', ')}.`); return v }
const bool=(v,where)=>{ if (typeof v!=='boolean') throw new Invalid(`${where} must be true or false.`); return v }
const HOUR=3600, EPS=0.001
// Retiming bounds (ui/editor/retime.js).
const SPEED_MIN=0.1, SPEED_MAX=20, FREEZE_MIN=0.04, FREEZE_MAX=600
const HEAD=['v','id','title','createdAt','updatedAt','sources']
const TAIL=['activeSource','output']
function checkHead(p,v) {
  if (p.v!==v) throw new Invalid(`project.v must be ${v}.`)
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
  return sources
}
function checkTail(p,sources) {
  if (p.activeSource!==null && !sources.has(p.activeSource)) throw new Invalid('project.activeSource names no source.')
  closed(p.output,['preset','res','fps'],'project.output')
  oneOf(p.output.preset,'project.output.preset',['small','compatible','lossless','audio'])
  oneOf(p.output.res,'project.output.res',['source','2160p','1440p','1080p','720p','480p'])
  oneOf(p.output.fps,'project.output.fps',['source',24,25,30,50,60])
}
// Project v2 (Editor B rundown, plan-media-studio-026 addendum B2): read only.
function validateProjectV2(p) {
  closed(p,[...HEAD,'rundown',...TAIL],'project')
  const sources=checkHead(p,2)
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
    bool(r.mute,`${at}.mute`)
    num(r.gain,`${at}.gain`,0,4)
  })
  checkTail(p,sources)
  return p
}
const lengthOf=x=>(x.out-x.in)/x.speed+(x.freeze ? x.freeze.dur : 0)
function checkRetime(x,at,s,{audio=false}={}) {
  num(x.in,`${at}.in`,0,s.duration); num(x.out,`${at}.out`,0,s.duration+EPS)
  num(x.speed,`${at}.speed`,SPEED_MIN,SPEED_MAX)
  bool(x.reverse,`${at}.reverse`); bool(x.preservePitch,`${at}.preservePitch`)
  num(x.volume,`${at}.volume`,0,4)
  num(x.fadeIn,`${at}.fadeIn`,0,4*HOUR); num(x.fadeOut,`${at}.fadeOut`,0,4*HOUR)
  bool(x.mute,`${at}.mute`)
  if (!audio && x.freeze!==null) {
    closed(x.freeze,['at','dur'],`${at}.freeze`)
    num(x.freeze.at,`${at}.freeze.at`,x.in,x.out); num(x.freeze.dur,`${at}.freeze.dur`,FREEZE_MIN,FREEZE_MAX)
  }
  // A clip plays a source range; only a freeze-only clip (one held frame) has in = out.
  if (!(x.out>x.in) && !(!audio && x.freeze!==null && x.out===x.in)) throw new Invalid(`${at}.out must be after in.`)
  if (x.fadeIn+x.fadeOut>lengthOf(x)+EPS) throw new Invalid(`${at} fades are longer than the ${audio ? 'item' : 'clip'}.`)
}
// Project v3 (editor-imovie-027): primary track `clips` + connected `audio` lane.
export function validateProject(p) {
  closed(p,[...HEAD,'clips','audio',...TAIL],'project')
  const sources=checkHead(p,3)
  if (!Array.isArray(p.clips) || p.clips.length>512) throw new Invalid('project.clips must be a list of at most 512 clips.')
  const ids=new Set(), clipIds=new Set()
  p.clips.forEach((c,i)=>{
    const at=`project.clips[${i}]`
    closed(c,['id','src','in','out','title','speed','reverse','preservePitch','volume','fadeIn','fadeOut','mute','audioDetached','freeze'],at)
    id(c.id,`${at}.id`)
    if (ids.has(c.id)) throw new Invalid(`${at}.id is used twice.`)
    ids.add(c.id); clipIds.add(c.id)
    const s=sources.get(c.src)
    if (!s) throw new Invalid(`${at}.src names no source.`)
    str(c.title,`${at}.title`,120,{empty:true})
    bool(c.audioDetached,`${at}.audioDetached`)
    checkRetime(c,at,s)
  })
  if (!Array.isArray(p.audio) || p.audio.length>256) throw new Invalid('project.audio must be a list of at most 256 items.')
  p.audio.forEach((x,i)=>{
    const at=`project.audio[${i}]`
    closed(x,['id','src','in','out','anchor','at','speed','reverse','preservePitch','volume','fadeIn','fadeOut','mute'],at)
    id(x.id,`${at}.id`)
    if (ids.has(x.id)) throw new Invalid(`${at}.id is used twice.`)
    ids.add(x.id)
    const s=sources.get(x.src)
    if (!s) throw new Invalid(`${at}.src names no source.`)
    if (s.audio===null) throw new Invalid(`${at}.src has no sound.`)
    if (x.anchor!==null && !clipIds.has(x.anchor)) throw new Invalid(`${at}.anchor names no clip.`)
    num(x.at,`${at}.at`,x.anchor===null ? 0 : -4*HOUR,24*HOUR)
    checkRetime(x,at,s,{audio:true})
  })
  checkTail(p,sources)
  return p
}
// v2 -> v3: every rundown row becomes a clip at speed 1 (gain -> volume,
// title kept); everything else is unchanged.
export function upgradeProject(p) {
  if (plain(p) && p.v===2) {
    validateProjectV2(p)
    const {rundown,activeSource,output,...head}=p
    const v3={...head,v:3,clips:rundown.map(r=>({id:r.id,src:r.src,in:r.in,out:r.out,title:r.title,speed:1,reverse:false,preservePitch:true,volume:r.gain,fadeIn:0,fadeOut:0,mute:r.mute,audioDetached:false,freeze:null})),
      audio:[],activeSource,output}
    library.upgraded++
    return validateProject(v3)
  }
  return validateProject(p)
}

export function installMediaIO({win,trusted,userData}) {
  const handles=new Map()   // handle -> {path, name, size, dev, ino, mtimeNs, kind, file, lib?, used?, memory?}
  const exports=new Map()   // id -> {dest, part, file, high, kind}
  const openFiles=new Set() // handles with an open descriptor, least recently used first
  const edits=join(userData,EDITS)
  let lastExportDir=null

  // ---- handles
  const ordinary=()=>{ let n=0; for (const h of handles.values()) if (!h.lib) n++; return n }
  async function register(path,{kind='file'}={}) {
    const {file,stat,size}=await regular(path)
    await file.close()
    if (ordinary()>=HANDLES_MAX) throw new FileNotice('Too many files open. Close some first.')
    const handle=randomUUID()
    handles.set(handle,{path,name:basename(path),size,dev:stat.dev,ino:stat.ino,mtimeNs:stat.mtimeNs,kind,file:null,busy:0})
    activity.opened++
    return {handle,name:basename(path),size,kind}
  }
  // A copy held in memory (a channel file handed over from the main window).
  function registerMemory(bytes,{name,kind='channel-file'}={}) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength>MEMORY_MAX) throw new FileNotice('This file is too large to edit from the channel. Save it to this PC first.')
    if (ordinary()>=HANDLES_MAX) throw new FileNotice('Too many files open. Close some first.')
    const handle=randomUUID(), clean=basename(String(name ?? 'Channel file')).replace(CONTROL,'').slice(0,255) || 'Channel file'
    handles.set(handle,{path:null,name:clean,size:bytes.byteLength,kind,memory:bytes,file:null,busy:0})
    activity.opened++
    return {handle,name:clean,size:bytes.byteLength,kind}
  }
  async function closeFile(h) { openFiles.delete(h); const f=h.file; h.file=null; await f?.close().catch(()=>{}) }
  async function fileOf(h) {
    if (h.file) { openFiles.delete(h); openFiles.add(h); return h.file }
    // Many library tiles read at once: keep at most FILES_OPEN_MAX descriptors.
    for (const old of openFiles) { if (openFiles.size<FILES_OPEN_MAX) break; if (!old.busy) await closeFile(old) }
    const file=await open(h.path,constants.O_RDONLY | constants.O_NOFOLLOW)
    const s=await file.stat({bigint:true})
    if (!s.isFile() || s.dev!==h.dev || s.ino!==h.ino || Number(s.size)!==h.size || s.mtimeNs!==h.mtimeNs) { await file.close(); throw new FileNotice('This file changed on disk. Open it again.') }
    if (h.file) { await file.close(); return h.file }
    h.file=file
    openFiles.add(h)
    return file
  }
  async function read({handle,start,end}={}) {
    const h=typeof handle==='string' && handles.get(handle)
    if (!h) throw new FileNotice('Open the file again.')
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>h.size) throw new FileNotice('Invalid range.')
    if (end-start>CHUNK_MAX) throw new FileNotice('Read at most 4 MB at a time.')
    h.used=true
    if (h.memory) { activity.reads++; return {bytes:h.memory.slice(start,end)} }
    h.busy++
    try {
      const file=await fileOf(h), bytes=new Uint8Array(end-start)
      let at=0
      while (at<bytes.length) {
        const {bytesRead}=await file.read(bytes,at,bytes.length-at,start+at)
        if (!bytesRead) throw new FileNotice('This file changed on disk. Open it again.')
        at+=bytesRead
      }
      activity.reads++
      return {bytes}
    } finally { h.busy-- }
  }
  async function release(handle) {
    const h=handles.get(handle)
    handles.delete(handle)
    if (h) { h.memory=null; await closeFile(h) }
  }
  async function folderReady() {
    const dir=await clipsFolder({userData})
    checkPath(join(dir,'x.mp4'))
    await mkdir(dir,{recursive:true,mode:0o700})
    return dir
  }
  // The dialog opens in the clips folder; if it can't be created, the OS default.
  const dialogFolder=()=>folderReady().catch(()=>undefined)
  async function pick() {
    const dir=await dialogFolder()
    const result=await dialog.showOpenDialog(win,{title:'Add to the editor',buttonLabel:'Add',filters:OPEN_FILTERS,properties:['openFile','multiSelections','dontAddToRecent'],...(dir ? {defaultPath:dir} : {})})
    if (result.canceled || !result.filePaths.length) return {cancelled:true}
    return registerMany(result.filePaths)
  }
  async function registerMany(paths) {
    const files=[], errors=[]
    for (const path of paths.slice(0,DROP_MAX)) {
      try { files.push(await register(path)) } catch (err) { errors.push({name:basename(path).slice(0,255),error:err instanceof FileNotice ? err.message : 'Cannot open this file.'}) }
    }
    return {files,errors,skipped:Math.max(0,paths.length-DROP_MAX)}
  }

  // ---- media browser: the clips folder
  const typeOf=name=>VIDEO_EXT.includes(extname(name).slice(1).toLowerCase()) ? 'video' : 'audio'
  async function libraryList() {
    const dir=await folderReady()
    let names
    try { names=await readdir(dir) } catch (err) { if (err.code==='ENOENT') names=[]; else throw err }
    const rows=[]
    for (const name of names) {
      // Hidden files include Clip That's private .part files while saving.
      if (name.startsWith('.') || !LIBRARY_EXT.has(extname(name).slice(1).toLowerCase())) continue
      const path=join(dir,name)
      let st
      try { st=await lstat(path,{bigint:true}) } catch { continue }
      if (!st.isFile() || !st.size) continue  // regular files only: no links, folders or devices
      rows.push({name,path,st})
    }
    rows.sort((a,b)=>a.st.mtimeNs===b.st.mtimeNs ? a.name.localeCompare(b.name) : a.st.mtimeNs<b.st.mtimeNs ? 1 : -1)
    // The same file keeps its handle across lists (the page's thumbnails stay valid).
    const known=new Map()
    for (const [hid,h] of handles) if (h.lib) known.set(`${h.path}\0${h.ino}\0${h.size}\0${h.mtimeNs}`,hid)
    const keep=new Set(), files=[]
    for (const {name,path,st} of rows.slice(0,LIBRARY_MAX)) {
      const size=Number(st.size), key=`${path}\0${st.ino}\0${size}\0${st.mtimeNs}`
      let hid=known.get(key)
      if (!hid) { hid=randomUUID(); handles.set(hid,{path,name,size,dev:st.dev,ino:st.ino,mtimeNs:st.mtimeNs,kind:'clip',file:null,busy:0,lib:true}) }
      keep.add(hid)
      files.push({handle:hid,name,size,mtime:Number(st.mtimeMs),kind:typeOf(name)})
    }
    // Handles that left the list go, unless this window already reads them.
    for (const [hid,h] of handles) if (h.lib && !keep.has(hid) && !h.used) await release(hid)
    library.listed++
    return {folder:{name:shownFolder(dir)},files,total:rows.length,truncated:rows.length>LIBRARY_MAX}
  }
  let watcher=null, watchDir=null, debounce=null
  function changed() {
    clearTimeout(debounce)
    debounce=setTimeout(()=>{ debounce=null; library.watchEvents++; if (!win.isDestroyed()) win.webContents.send('media:library-changed') },300)
  }
  function unwatch() { clearTimeout(debounce); debounce=null; try { watcher?.close() } catch { /* closed */ } watcher=null; watchDir=null }
  async function libraryWatch() {
    const dir=await folderReady()
    if (watcher && watchDir===dir) return {watching:true}
    unwatch()
    try {
      watcher=watch(dir,{persistent:false},(_type,name)=>{ if (typeof name==='string' && name.startsWith('.')) return; changed() })
      watcher.on('error',()=>unwatch())
      watchDir=dir
    } catch { return {watching:false} }
    return {watching:true}
  }
  // Another clips folder chosen in Settings: watch it instead and relist.
  const onFolder=()=>{ if (watcher) { unwatch(); void libraryWatch().then(changed,()=>{}) } }
  clipsFolderEvents.addEventListener('change',onFolder)
  function reveal(handle) {
    const h=typeof handle==='string' && handles.get(handle)
    if (!h || !h.path) throw new FileNotice('This file isn’t on this PC.')
    shell.showItemInFolder(h.path)
    return {}
  }

  // ---- exports
  async function begin({suggestedName,kind}={}) {
    const k=EXPORT_KINDS[kind]
    if (!k) throw new FileNotice('Choose an export format.')
    let name=typeof suggestedName==='string' ? suggestedName.trim().slice(0,200) : ''
    name=name.replace(/\.[A-Za-z0-9]{1,5}$/,'')
    if (!validName(`${name}.${k.ext}`)) name='Soundstage export'
    if (!/\(edit\)$/i.test(name)) name=`${name} (edit)`
    if (!validName(`${name}.${k.ext}`)) name='Soundstage export (edit)'
    // The clips folder, or the folder chosen for the last export in this window.
    const dir=lastExportDir ?? await dialogFolder()
    const result=await dialog.showSaveDialog(win,{title:'Export',defaultPath:dir ? join(dir,`${name}.${k.ext}`) : `${name}.${k.ext}`,filters:[k.filter],properties:['dontAddToRecent','showOverwriteConfirmation','createDirectory']})
    if (result.canceled || !result.filePath) return {cancelled:true}
    let dest=result.filePath
    if (!dest.toLowerCase().endsWith(`.${k.ext}`)) dest+=`.${k.ext}`
    checkPath(dest)
    if (existsSync(dest)) throw new FileNotice('Choose a new file name. Existing files are never replaced.')
    const part=join(dirname(dest),`.soundstage-${randomUUID()}.part`)
    const file=await open(part,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,0o600)
    lastExportDir=dirname(dest)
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
    // local reference here, and a fresh handle when the project loads. A copy
    // held only in memory has no place on disk: it reopens as missing.
    let previous=null
    try { previous=(await readProject(project.id))?.local ?? null } catch { /* new */ }
    for (const s of stored.project.sources) {
      const h=s.handle && handles.get(s.handle)
      if (h?.path) stored.local[s.id]={path:h.path,size:h.size,mtimeNs:String(h.mtimeNs),kind:h.kind==='clip' ? 'clip' : 'file'}
      else if (!h && previous?.[s.id]) stored.local[s.id]=previous[s.id]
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
    const upgraded=stored.project?.v===2
    const project=upgradeProject(stored.project)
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
    return {project,missing,upgraded}
  }
  async function list() {
    let names
    try { names=await readdir(edits) } catch { return {projects:[],invalid:0} }
    const projects=[]
    let invalid=0
    for (const n of names.filter(n=>/^[A-Za-z0-9_-]{1,64}\.json$/.test(n)).slice(0,500)) {
      try {
        const stored=await readProject(n.slice(0,-5))
        const p=upgradeProject(stored.project)
        projects.push({id:p.id,title:p.title,updatedAt:p.updatedAt,sources:p.sources.length,clips:p.clips.length,rows:p.clips.length,runtime:p.clips.reduce((t,c)=>t+lengthOf(c),0)})
      } catch { invalid++ }
    }
    projects.sort((a,b)=>b.updatedAt-a.updatedAt)
    return {projects,invalid}
  }

  // Exports, open files and the folder watch belong to the page that made them.
  async function reset() {
    unwatch()
    await Promise.all([...exports.keys()].map(abort))
    await Promise.all([...handles.keys()].map(release))
  }
  for (const name of ['did-start-navigation','render-process-gone','destroyed']) win.webContents.on(name,()=>{ void reset() })
  // Quit: no .part survives (synchronous, the process is ending).
  const onQuit=()=>{ unwatch(); for (const x of exports.values()) { try { unlinkSync(x.part) } catch { /* gone */ } } exports.clear() }
  app.on('will-quit',onQuit)
  win.once('closed',()=>{ app.off('will-quit',onQuit); clipsFolderEvents.removeEventListener('change',onFolder); unwatch() })

  async function handle(e,op,arg) {
    if (!trusted(e)) return {error:'Unavailable'}
    try {
      switch (op) {
        case 'open': return await pick()
        case 'drop': {
          // One path (Editor B) or the trusted OS drop's files (up to 32).
          const paths=typeof arg==='string' ? [arg] : arg
          if (!Array.isArray(paths) || !paths.length || paths.length>DROP_MAX || paths.some(p=>typeof p!=='string' || !p || p.length>32767)) throw new FileNotice('Drop files saved on this computer.')
          return await registerMany(paths)
        }
        case 'stat': { const h=typeof arg==='string' && handles.get(arg); if (!h) throw new FileNotice('Open the file again.'); return {name:h.name,size:h.size,kind:h.kind==='channel-file' ? 'clip' : h.kind,...(h.memory ? {memory:true} : {})} }
        case 'read': return await read(arg)
        case 'release': await release(arg); return {}
        case 'library.list': return await libraryList()
        case 'library.watch': return await libraryWatch()
        case 'library.unwatch': unwatch(); return {}
        case 'library.reveal': return reveal(arg)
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
  // For other main modules: Clip That registers a saved clip; the Editor
  // window adopts a handle made in the main window (describe -> register)
  // and holds channel-file copies in memory (registerMemory). Paths stay here.
  function describe(handle) {
    const h=typeof handle==='string' && handles.get(handle)
    return h ? {path:h.path,name:h.name,size:h.size,kind:h.kind,memory:h.memory ?? null} : null
  }
  return {handle,reset,register:(path,options)=>register(path,options),registerMemory,describe,
    activity:()=>({...activity,handles:handles.size,library:[...handles.values()].filter(h=>h.lib).length,files:openFiles.size,exports:exports.size,watching:!!watcher})}
}
