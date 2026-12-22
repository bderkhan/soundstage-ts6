import {BrowserWindow, dialog, shell} from 'electron'
import {constants} from 'node:fs'
import {chmod, copyFile, lstat, mkdir, open, readdir, readFile, rename, statfs, unlink} from 'node:fs/promises'
import {randomBytes, webcrypto} from 'node:crypto'
import {basename, dirname, isAbsolute, join} from 'node:path'

// Local soundboard library (no server limits): sounds the user imported,
// copied into <userData>/soundboard/clips/<id>.<ext> (0600) with
// <userData>/soundboard/library.json (0600, atomic temp + fsync + rename) in
// a 0700 folder. Nothing is created until the first import.
//
// Up to v0.1.2-alpha.12 the list was manifest.json, limited to 256 sounds and
// 512 KB; past that size the old version starts empty and saves over it. So
// manifest.json is only read, never written: going back to the old version
// finds it as it was. library.backup.json is library.json as the last run
// left it. A list that can't be read is moved aside, and the library is put
// together again from the backup, the old manifest and the sound files.
//
// The page names a sound by its random id and an operation; it never supplies
// a path except trusted OS drops staged by the preloads, and it never
// receives one (only display names, sizes and metadata). Every file is opened
// without following a final symlink, must be a regular file of 64 B..24 MB,
// and its signature must match its extension (WAV, Ogg Vorbis/Opus/FLAC,
// Opus, MP3, FLAC, MP4/M4A audio). The page decodes each new sound once; one
// it cannot decode is withdrawn (op 'read' with reject), and what it measured
// (duration, loudness, auto-level gain, waveform) is written once through
// 'read' with report. Bytes are checked against their SHA-256 on every read.
//
// IPC 'soundboard' (preload: list, read, drop; gesture: import, update,
// delete, export, reveal). Replies are {value} or {error}. deck-hub.mjs and
// deck.mjs use the functions beside handle.
//
// jsonBytes holds about 13,000 sounds; reading or writing more in one piece
// would hold up voice, which runs in the same process. spareBytes is left
// free on the disk.
export const LIMITS=Object.freeze({minBytes:64, maxBytes:24*1024*1024, name:40, category:24, categories:32, jsonBytes:8*1024*1024, spareBytes:32*1024*1024})
export const EXTENSIONS=Object.freeze(['wav','ogg','opus','mp3','flac','m4a'])
export const MIME=Object.freeze({wav:'audio/wav', ogg:'audio/ogg', opus:'audio/ogg; codecs=opus', mp3:'audio/mpeg', flac:'audio/flac', m4a:'audio/mp4'})
export const COLORS=Object.freeze(['id1','id2','id3','id4','id5','id6'])
export const PEAKS=22
const NOFOLLOW=constants.O_NOFOLLOW ?? 0
const NONBLOCK=constants.O_NONBLOCK ?? 0
// A sound the page could not decode may be withdrawn without a gesture this
// long after its import (this app run only): as long as deck-hub.mjs waits
// for a batch to be checked.
const REJECT_MS=30*60000
const ID=/^[0-9a-f]{16}$/
const ascii=(bytes,at,n)=>at+n<=bytes.length ? String.fromCharCode(...bytes.subarray(at,at+n)) : ''

// ---------- signatures ----------
// WAV: RIFF/WAVE with a sane fmt chunk (PCM, float or extensible; 1-8
// channels, 8-192 kHz, 8-32 bit) and a data chunk.
function wav(bytes) {
  if (ascii(bytes,0,4)!=='RIFF' || ascii(bytes,8,4)!=='WAVE') return false
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let at=12, fmt=false
  for (let chunks=0; at+8<=bytes.length && chunks<64; chunks++) {
    const id=ascii(bytes,at,4), size=view.getUint32(at+4,true)
    if (id==='fmt ') {
      if (size<16 || at+24>bytes.length) return false
      const format=view.getUint16(at+8,true), channels=view.getUint16(at+10,true), rate=view.getUint32(at+12,true), bits=view.getUint16(at+22,true)
      fmt=[1,3,0xfffe].includes(format) && channels>=1 && channels<=8 && rate>=8000 && rate<=192000 && [8,16,24,32].includes(bits)
      if (!fmt) return false
    }
    if (id==='data') return fmt && size>0
    at+=8+size+(size&1)
  }
  return false
}
// Ogg: the first page's first packet names the codec.
function ogg(bytes) {
  if (ascii(bytes,0,4)!=='OggS' || bytes.length<28) return null
  const segments=bytes[26], start=27+segments
  if (ascii(bytes,start,8)==='OpusHead') return 'opus'
  if (bytes[start]===1 && ascii(bytes,start+1,6)==='vorbis') return 'vorbis'
  if (bytes[start]===0x7f && ascii(bytes,start+1,4)==='FLAC') return 'flac'
  return null
}
// MPEG audio frame header (layers I-III, not reserved/free/bad values).
function mpegFrame(bytes,at) {
  const b1=bytes[at+1], b2=bytes[at+2]
  return bytes[at]===0xff && (b1&0xe0)===0xe0 && (b1&0x18)!==0x08 && (b1&0x06)!==0 && (b2&0xf0)!==0xf0 && (b2&0xf0)!==0 && (b2&0x0c)!==0x0c
}
function mp3(bytes) {
  let at=0
  if (ascii(bytes,0,3)==='ID3') {
    if (bytes.length<10 || [6,7,8,9].some(i=>bytes[i]&0x80)) return false
    at=10+((bytes[6]<<21)|(bytes[7]<<14)|(bytes[8]<<7)|bytes[9])+(bytes[5]&0x10 ? 10 : 0)
    // Padding after the tag: the first frame follows within 4 KB.
    const end=Math.min(bytes.length-4,at+4096)
    while (at<end && bytes[at]===0) at++
  }
  return at+4<=bytes.length && mpegFrame(bytes,at)
}
// MP4/M4A: an ftyp box first with an audio-capable brand (no M4P/M4V/QuickTime).
const BRANDS=new Set(['M4A ','M4B ','mp41','mp42','isom','iso2','iso4','iso5','iso6','dash','F4A '])
function mp4(bytes) {
  if (ascii(bytes,4,4)!=='ftyp') return false
  const size=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0)
  return size>=16 && size<=256 && BRANDS.has(ascii(bytes,8,4))
}
// The container/codec a file's bytes really are, matched to its extension.
export function sniff(bytes,ext) {
  if (!(bytes instanceof Uint8Array) || bytes.length<LIMITS.minBytes) return false
  switch (ext) {
    case 'wav': return wav(bytes)
    case 'ogg': return ['vorbis','opus','flac'].includes(ogg(bytes))
    case 'opus': return ogg(bytes)==='opus'
    case 'mp3': return mp3(bytes)
    case 'flac': return ascii(bytes,0,4)==='fLaC'
    case 'm4a': return mp4(bytes)
    default: return false
  }
}

// ---------- names and metadata ----------
const strip=text=>String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu,' ').replace(/\s+/g,' ').trim()
const cut=(text,max)=>[...text].slice(0,max).join('').trim()
export function clipName(text) { return cut(strip(text),LIMITS.name) }
export function categoryName(text) { return cut(strip(text),LIMITS.category) }
function fileParts(file) {
  const name=basename(String(file).replace(/\\/g,'/')), dot=name.lastIndexOf('.')
  const ext=dot>0 ? name.slice(dot+1).toLowerCase() : ''
  return {ext, label:clipName(dot>0 ? name.slice(0,dot) : name) || 'Sound', display:cut(strip(name),64) || 'file'}
}
const int=(v,min,max)=>Number.isFinite(v) ? Math.min(max,Math.max(min,Math.round(v))) : null
const num=(v,min,max)=>Number.isFinite(v) ? Math.min(max,Math.max(min,Math.round(v*100)/100)) : null
const slot=v=>typeof v==='string' && /^sb:([1-9]|1\d|2[0-4])$/.test(v) ? v : null
// The waveform: 22 bars, 0 to 100, measured by the page.
const peaksOf=v=>Array.isArray(v) && v.length===PEAKS && v.every(Number.isFinite) ? v.map(n=>int(n,0,100)) : null
function trimOf(t,durationMs) {
  const start=int(t?.startMs,0,24*3600000) ?? 0
  let end=t?.endMs===null || t?.endMs===undefined ? null : int(t.endMs,0,24*3600000)
  if (end!==null && durationMs && end>=durationMs) end=null
  const from=durationMs && start>=durationMs-50 ? 0 : start
  if (end!==null && end<from+50) end=null
  return {startMs:from, endMs:end}
}
// One library entry, rebuilt field by field from untrusted JSON; null if unusable.
function entry(e) {
  if (!e || typeof e!=='object' || !ID.test(e.id) || !EXTENSIONS.includes(e.ext) || !/^[0-9a-f]{64}$/.test(e.sha256)) return null
  const bytes=int(e.bytes,LIMITS.minBytes,LIMITS.maxBytes)
  if (bytes!==e.bytes) return null
  const durationMs=int(e.durationMs,1,24*3600000)
  return {id:e.id, ext:e.ext, bytes, sha256:e.sha256, name:clipName(e.name) || 'Sound', category:categoryName(e.category),
    color:COLORS.includes(e.color) ? e.color : null, volume:int(e.volume,0,200) ?? 100, trim:trimOf(e.trim,durationMs),
    hotkey:slot(e.hotkey), noOverlap:e.noOverlap===true, lufsGain:num(e.lufsGain,-24,12), loudness:num(e.loudness,-70,6),
    peak:num(e.peak,0,16), durationMs, analyzed:e.analyzed===true, added:int(e.added,0,8.64e15) ?? 0, peaks:peaksOf(e.peaks),
    ...(e.found===true ? {found:true} : {})}
}
// A whole library file; lost counts entries that could not be used.
function parse(data) {
  const clips=[], ids=new Set(), slots=new Set(), list=Array.isArray(data?.clips) ? data.clips : []
  for (const raw of list) {
    const c=entry(raw)
    if (!c || ids.has(c.id)) continue
    if (c.hotkey && slots.has(c.hotkey)) c.hotkey=null
    ids.add(c.id); if (c.hotkey) slots.add(c.hotkey)
    clips.push(c)
  }
  const categories=[]
  for (const name of [...(Array.isArray(data?.categories) ? data.categories : []), ...clips.map(c=>c.category)]) {
    const n=categoryName(name)
    if (n && !categories.includes(n) && categories.length<LIMITS.categories) categories.push(n)
  }
  for (const c of clips) if (c.category && !categories.includes(c.category)) c.category=''
  return {categories, clips, lost:list.length-clips.length}
}
// What the page sees: no file names, no hashes, no paths.
const viewOf=c=>({id:c.id, name:c.name, category:c.category, color:c.color, volume:c.volume, trim:{...c.trim}, hotkey:c.hotkey,
  noOverlap:c.noOverlap, lufsGain:c.lufsGain, loudness:c.loudness, peak:c.peak, durationMs:c.durationMs, analyzed:c.analyzed,
  ext:c.ext, mime:MIME[c.ext], bytes:c.bytes, added:c.added, peaks:c.peaks})

// ---------- files (also used by deck.mjs) ----------
// Windows: a virus scanner may hold a file open for a moment.
async function patient(job) {
  for (let i=1;;i++) {
    try { return await job() } catch (err) {
      if (i>8 || !['EBUSY','EPERM','EACCES'].includes(err?.code)) throw err
      await new Promise(r=>setTimeout(r,50*i))
    }
  }
}
// {data} | {missing} | {unreadable, locked?}. Never treats an unreadable file
// as empty. locked: it is there but can't be opened now, so perhaps later.
export async function readJson(file) {
  let raw
  try { raw=await patient(()=>readFile(file)) } catch (err) { return err?.code==='ENOENT' ? {missing:true} : {unreadable:true,locked:true} }
  if (raw.length>LIMITS.jsonBytes) return {unreadable:true}
  try { const data=JSON.parse(raw.toString('utf8')); return data && typeof data==='object' ? {data} : {unreadable:true} } catch { return {unreadable:true} }
}
// Out of the way of the next save, under a name nothing writes to. A copy
// (keep) when the file itself stays in use.
export async function setAside(file,{keep=false}={}) {
  const aside=file.replace(/\.json$/,`.unreadable-${Date.now()}.json`)
  await patient(()=>keep ? copyFile(file,aside,constants.COPYFILE_EXCL) : rename(file,aside))
}
async function folder(dir) {
  await mkdir(dir,{recursive:true,mode:0o700})
  if (process.platform!=='win32') await chmod(dir,0o700).catch(()=>{})
}
// Atomic 0600 write: exclusive temp file, fsync, rename over the target. A
// kill at any point leaves the old file or the new one, whole.
export async function writeSafe(dir,name,bytes) {
  await folder(dir)
  const temp=join(dir,`.${name}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW,0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    await patient(()=>rename(temp,join(dir,name)))
  } catch (err) { await unlink(temp).catch(()=>{}); throw err }
}
// The library or the deck as JSON, inside the size one start can still read.
export function jsonBytes(value) {
  const bytes=Buffer.from(JSON.stringify(value))
  if (bytes.length>LIMITS.jsonBytes) throw Object.assign(Error('Too large'),{code:'TOO_LARGE'})
  return bytes
}
const DISK_FULL='There’s no room left on your disk.'
const sentence=(err,other)=>['ENOSPC','EDQUOT'].includes(err?.code) ? DISK_FULL
  : err?.code==='TOO_LARGE' ? 'Your soundboard is full. Delete some sounds first.' : other
async function freeSpace(path) {
  for (let p=path;;p=dirname(p)) {
    try { const s=await statfs(p); return Number(s.bavail)*Number(s.bsize) } catch { /* not there yet */ }
    if (dirname(p)===p) return Infinity
  }
}
// Off the main thread: a 24 MB hash there would hold up voice.
const hashOf=async bytes=>Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex')

// Reads a regular file without following a final symlink (checked twice:
// lstat, then O_NOFOLLOW + fstat of the same inode); never blocks on FIFOs.
async function readChecked(file) {
  let before
  try { before=await lstat(file) } catch (err) { return {error:'That file could not be opened.', gone:err?.code==='ENOENT'} }
  if (before.isSymbolicLink()) return {error:'Choose the sound file itself, not a shortcut or link.'}
  if (!before.isFile()) return {error:'Choose a sound file, not a folder or device.'}
  let handle
  try { handle=await open(file,constants.O_RDONLY|NOFOLLOW|NONBLOCK) } catch { return {error:'That file could not be opened.'} }
  try {
    const stat=await handle.stat()
    if (!stat.isFile() || stat.ino!==before.ino || stat.dev!==before.dev) return {error:'That file changed while it was being read. Try again.'}
    if (stat.size<LIMITS.minBytes) return {error:'That file is empty or too short to be a sound.'}
    if (stat.size>LIMITS.maxBytes) return {error:'That file is larger than 24 MB.'}
    const bytes=Buffer.alloc(stat.size+1)
    let n=0
    for (;;) { const {bytesRead}=await handle.read(bytes,n,bytes.length-n,n); if (!bytesRead) break; n+=bytesRead; if (n>=bytes.length) break }
    if (n>LIMITS.maxBytes) return {error:'That file is larger than 24 MB.'}
    if (n<LIMITS.minBytes) return {error:'That file is empty or too short to be a sound.'}
    return {bytes:bytes.subarray(0,n)}
  } finally { await handle.close() }
}
// A file the person chose: {ext,label,display,bytes,sha256} or {display,error}.
async function readChosen(file) {
  const {ext,label,display}=fileParts(file)
  if (process.platform==='win32' && /^(?:\\\\|\/\/)/.test(file)) return {display, error:'Choose a file saved on this computer.'}
  if (!isAbsolute(file)) return {display, error:'That file could not be opened.'}
  const info=await lstat(file).catch(()=>null)
  if (info?.isDirectory()) return {display, error:'Choose a sound file, not a folder or device.'}
  if (!EXTENSIONS.includes(ext)) return {display, error:'That is not a WAV, OGG, OPUS, MP3, FLAC or M4A sound file.'}
  const read=await readChecked(file)
  if (read.error) return {display, error:read.error}
  if (!sniff(read.bytes,ext)) return {display, error:`That file is not a real ${ext.toUpperCase()} sound.`}
  return {ext, label, display, bytes:read.bytes, sha256:await hashOf(read.bytes)}
}

export function installSoundboard({win,userData}) {
  const root=join(userData,'soundboard'), clipsDir=join(root,'clips')
  const libraryFile=join(root,'library.json'), backupFile=join(root,'library.backup.json'), oldFile=join(root,'manifest.json')
  const nameOf=c=>`${c.id}.${c.ext}`, fileOf=c=>join(clipsDir,nameOf(c))
  const listeners=new Set()
  // New files the page has not decoded yet: id -> {at, before?}. before is the
  // entry to go back to when a file chosen with Find it can't be played.
  const fresh=new Map()
  // Files that are there but no longer hold the sound we stored.
  const broken=new Set()
  // lib is replaced as a whole after each save and never changed in place.
  let lib=null, opening=null, files=new Set(), touched=0, oldIds=[], oldLocked=false, recovered=false, backupDue=false
  let queue=Promise.resolve(), dialogOpen=false
  // One library change at a time (imports, edits, deletes never interleave).
  const serial=job=>{ const next=queue.then(job,job); queue=next.catch(()=>{}); return next }

  // ---------- load and save ----------
  const listed=dir=>readdir(dir).catch(err=>{ if (err?.code==='ENOENT') return []; throw err })
  const there=(c,yes=true)=>{ touched++; if (yes) files.add(nameOf(c)); else files.delete(nameOf(c)) }
  // Which sound files exist now; read again when one came or went meanwhile.
  async function scan() {
    for (let at=-1;at!==touched;) { at=touched; const names=await listed(clipsDir); if (at===touched) files=new Set(names) }
  }
  // Half-written files from a run that was killed during a save.
  async function tidy() {
    for (const dir of [root,clipsDir]) for (const name of await listed(dir))
      if (/^\..+\.[0-9a-f]{12}\.tmp$/.test(name)) await unlink(join(dir,name)).catch(()=>{})
  }
  // Sound files no list names any more, found again after a list was lost.
  async function orphans(known) {
    const found=[]
    for (const name of [...files].sort()) {
      const m=/^([0-9a-f]{16})\.([a-z0-9]{3,4})$/.exec(name)
      if (!m || known.has(m[1])) continue
      const got=await readChecked(join(clipsDir,name))
      if (!got.bytes || !sniff(got.bytes,m[2])) continue
      const clip=entry({id:m[1], ext:m[2], bytes:got.bytes.length, sha256:await hashOf(got.bytes), name:`Sound ${found.length+1}`, added:Date.now(), found:true})
      if (clip) { found.push(clip); known.add(clip.id) }
    }
    return found
  }
  async function openLibrary() {
    await tidy(); await scan()
    const old=await readJson(oldFile)
    let own=await readJson(libraryFile), lostList=false
    if (own.data && !Array.isArray(own.data.clips)) own={unreadable:true}
    if (own.unreadable) {
      await setAside(libraryFile)
      own=await readJson(backupFile); lostList=true
    } else backupDue=!!own.data
    const before=parse(old.data), next=parse(own.data ?? old.data)
    if (own.data && !lostList && next.lost) await setAside(libraryFile,{keep:true})
    // From the old manifest: sounds the previous version added after someone
    // went back to it, and what a sound found without its entry was called.
    const byId=new Map(next.clips.map((c,i)=>[c.id,i]))
    if (own.data) for (const c of before.clips) {
      const at=byId.get(c.id)
      if (at===undefined ? files.has(nameOf(c)) : next.clips[at].found) next.clips[at ?? next.clips.length]=c
    }
    for (const c of next.clips) if (c.category && !next.categories.includes(c.category)) {
      if (next.categories.length<LIMITS.categories) next.categories.push(c.category); else c.category=''
    }
    if (lostList) next.clips=next.clips.filter(c=>files.has(nameOf(c)))
    if (lostList || (old.unreadable && own.missing)) {
      const found=await orphans(new Set(next.clips.map(c=>c.id)))
      next.clips.push(...found)
      recovered=lostList || found.length>0
    }
    const ids=new Set(next.clips.map(c=>c.id))
    oldLocked=!!old.locked
    oldIds=old.unreadable && recovered ? [...ids] : before.clips.map(c=>c.id).filter(id=>ids.has(id))
    const opened={categories:next.categories, clips:next.clips}
    if (recovered) await writeSafe(root,'library.json',jsonBytes({v:2,...opened})).catch(()=>{})
    lib=opened
    return lib
  }
  const load=()=>lib ? Promise.resolve(lib) : opening ??= openLibrary().finally(()=>{ opening=null })
  const missing=c=>!files.has(nameOf(c)) || broken.has(c.id)
  // The whole library as the deck's views see it.
  const deckView=()=>Object.fromEntries(lib.clips.map(c=>[c.id,{name:c.name, durationMs:c.durationMs, ...(missing(c) ? {missing:true} : {}), peaks:c.peaks ?? []}]))
  function emit(removed=[]) {
    const value=deckView()
    for (const fn of [...listeners]) { try { fn(value,{removed}) } catch (err) { console.error('Soundboard',err?.message) } }
  }
  // One change: job edits a copy and answers {value} or {error}. It counts,
  // and is announced, only once it is saved.
  const change=job=>serial(async()=>{
    const now=await load(), draft={categories:[...now.categories], clips:now.clips.map(c=>({...c, trim:{...c.trim}}))}
    const result=await job(draft)
    if (result.error || result.unchanged) return result
    const bytes=jsonBytes({v:2, categories:draft.categories, clips:draft.clips})
    // The list as the last run left it, in case this one is ever unreadable.
    if (backupDue) { backupDue=false; await copyFile(libraryFile,backupFile).catch(()=>{}) }
    await writeSafe(root,'library.json',bytes)
    const kept=new Set(draft.clips.map(c=>c.id)), removed=now.clips.filter(c=>!kept.has(c.id)).map(c=>c.id)
    lib=draft
    for (const id of removed) { fresh.delete(id); broken.delete(id) }
    emit(removed)
    return result
  })
  const view=()=>({clips:lib.clips.map(viewOf), categories:[...lib.categories],
    usage:{clips:lib.clips.length, bytes:lib.clips.reduce((n,c)=>n+c.bytes,0)}, limits:{bytes:LIMITS.maxBytes}})
  // After a change: the library as it is now.
  const viewed=async done=>{ const r=await done; return r.error ? r : {value:view()} }
  const find=(l,id)=>ID.test(id ?? '') ? l.clips.find(c=>c.id===id) : undefined
  const GONE={error:'That sound is no longer in your soundboard.'}

  // ---------- new files ----------
  // {added:[id], known:[{id,file}], refused:[{name,reason}], order:[id]}
  // known: files the library already has; order: all of them as they came.
  async function addFiles(paths) {
    const added=[], known=[], refused=[], stored=[], order=[]
    let back=false
    try {
      await change(async draft=>{
        const bySha=new Map(draft.clips.map(c=>[c.sha256,c])), short=new Set(draft.clips.map(c=>c.id.slice(0,14)))
        let free=await freeSpace(clipsDir)
        for (const path of paths) {
          const got=await readChosen(path)
          const had=got.error ? null : bySha.get(got.sha256)
          if (had) {
            // Its own file was gone: this is the same one, so it is whole again.
            if (missing(had) && got.bytes.length+LIMITS.spareBytes<=free) {
              try { await folder(root); await writeSafe(clipsDir,nameOf(had),got.bytes); there(had); broken.delete(had.id); free-=got.bytes.length; back=true }
              catch (err) { console.error('Soundboard',err?.code ?? err?.message) }
            }
            if (!order.includes(had.id)) { known.push({id:had.id, file:got.display}); order.push(had.id) }
            continue
          }
          if (!got.error && got.bytes.length+LIMITS.spareBytes>free) got.error=DISK_FULL
          if (got.error) { refused.push({name:got.display, reason:got.error}); continue }
          // The first 14 digits name the sound's key (deck.mjs), so they differ too.
          let id
          do id=randomBytes(8).toString('hex'); while (short.has(id.slice(0,14)))
          const clip=entry({id, ext:got.ext, bytes:got.bytes.length, sha256:got.sha256, name:got.label, volume:100, added:Date.now()})
          try { await folder(root); await writeSafe(clipsDir,nameOf(clip),got.bytes) }
          catch (err) { refused.push({name:got.display, reason:sentence(err,'That file could not be saved.')}); continue }
          free-=got.bytes.length
          stored.push(clip); there(clip); fresh.set(id,{at:Date.now()})
          bySha.set(got.sha256,clip); short.add(id.slice(0,14))
          draft.clips.push(clip); added.push(id); order.push(id)
        }
        return added.length ? {value:true} : {unchanged:true}
      })
    } catch (err) {
      // The list could not be saved: leave no files behind that it doesn't name.
      for (const c of stored) { there(c,false); fresh.delete(c.id); await unlink(fileOf(c)).catch(()=>{}) }
      throw err
    }
    if (back && !added.length) emit()
    return {added,known,refused,order}
  }
  async function choose(options) {
    if (dialogOpen) return {error:'A file chooser is already open.'}
    dialogOpen=true
    try {
      // Over the window that asked: the deck may be on another screen.
      const r=await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() ?? win,{...options,
        filters:[{name:'Sounds (WAV, OGG, OPUS, MP3, FLAC, M4A)',extensions:[...EXTENSIONS]}]})
      return {paths:r.canceled ? [] : (r.filePaths ?? []).filter(f=>typeof f==='string')}
    } finally { dialogOpen=false }
  }
  async function pick() {
    const chosen=await choose({title:'Add sounds to the soundboard',properties:['openFile','multiSelections','dontAddToRecent']})
    return chosen.error ? chosen : {value:await addFiles(chosen.paths)}
  }
  // The page's own import and drop: the same files, with the whole library back.
  async function importView(got) {
    if (got.error) return got
    const {added,known,refused}=got.value
    await load()
    return {value:{added:added.map(id=>find(lib,id)).filter(Boolean).map(viewOf),
      refused:[...refused.map(r=>({name:r.name, error:r.reason})), ...known.map(k=>({name:k.file, error:`Already in your soundboard as “${find(lib,k.id)?.name ?? 'Sound'}”.`}))], ...view()}}
  }
  async function drop(path) {
    if (typeof path!=='string' || !path || path.length>4096 || path.includes('\0') || !isAbsolute(path)) return {error:'Drop a sound file saved on this computer.'}
    return importView({value:await addFiles([path])})
  }

  // ---------- reading and checking ----------
  // Bytes for the page to decode, after re-checking size, signature and hash.
  // {id, report} stores what the page measured, once ({peaks} alone later, for
  // sounds from before the deck); {id, reject:true} withdraws a new file the
  // page could not decode.
  async function read(arg) {
    const id=typeof arg==='string' ? arg : arg?.id
    if (!ID.test(id ?? '')) return {error:'Unavailable'}
    if (arg?.reject===true) return viewed(reject(id))
    if (arg?.report && typeof arg.report==='object') return report(id,arg.report)
    const c=find(await load(),id)
    if (!c) return GONE
    const got=await readChecked(fileOf(c))
    const good=!!got.bytes && got.bytes.length===c.bytes && sniff(got.bytes,c.ext) && await hashOf(got.bytes)===c.sha256
    // The squares say so too: gone, changed, or back again.
    const was=missing(c)
    there(c,!got.gone)
    if (good) broken.delete(id); else if (got.bytes) broken.add(id)
    if (was!==missing(c)) emit()
    if (!good) return {error:'That sound’s file is missing or was changed outside Soundstage.'}
    return {value:{id, ext:c.ext, mime:MIME[c.ext], bytes:new Uint8Array(got.bytes.buffer,got.bytes.byteOffset,got.bytes.length)}}
  }
  const reject=id=>change(async draft=>{
    const c=find(draft,id), mark=fresh.get(id)
    if (!c || c.analyzed || !mark || Date.now()-mark.at>REJECT_MS) return {error:'Unavailable'}
    if (mark.before) draft.clips[draft.clips.indexOf(c)]=mark.before
    else draft.clips=draft.clips.filter(x=>x!==c)
    fresh.delete(id); there(c,false)
    await unlink(fileOf(c)).catch(()=>{})
    return {value:true}
  })
  const report=(id,r)=>change(draft=>{
    const c=find(draft,id), peaks=peaksOf(r.peaks)
    if (!c || (c.analyzed && (c.peaks || !peaks))) return {error:'Unavailable'}
    if (!c.analyzed) {
      c.durationMs=int(r.durationMs,1,24*3600000); c.loudness=num(r.loudness,-70,6); c.peak=num(r.peak,0,16)
      c.lufsGain=num(r.lufsGain,-24,12); c.analyzed=!!c.durationMs; c.trim=trimOf(c.trim,c.durationMs)
      fresh.delete(id)
    }
    c.peaks=peaks ?? c.peaks
    return {value:viewOf(c)}
  })

  // ---------- edits ----------
  // Name, volume, trim, order and categories. {id, ...fields} | {order:[ids]} |
  // {categories:[names]}. Key and colour belong to the deck (deck.mjs).
  function update(arg) {
    if (!arg || typeof arg!=='object') return {error:'Unavailable'}
    return viewed(change(draft=>{
      if (Array.isArray(arg.order)) {
        const ids=arg.order.filter(id=>typeof id==='string'), byId=new Map(draft.clips.map(c=>[c.id,c]))
        if (ids.length!==draft.clips.length || new Set(ids).size!==ids.length || !ids.every(id=>byId.has(id))) return {error:'The sound order changed. Try again.'}
        draft.clips=ids.map(id=>byId.get(id))
      } else if (Array.isArray(arg.categories)) {
        const names=[]
        for (const n of arg.categories.map(categoryName)) if (n && !names.includes(n) && names.length<LIMITS.categories) names.push(n)
        draft.categories=names
        for (const c of draft.clips) if (!names.includes(c.category)) c.category=''
      } else {
        const c=find(draft,arg.id)
        if (!c) return GONE
        delete c.found
        if ('name' in arg) { const n=clipName(arg.name); if (!n) return {error:'Give the sound a name.'}; c.name=n }
        if ('category' in arg) {
          const n=categoryName(arg.category)
          if (n && !draft.categories.includes(n)) { if (draft.categories.length>=LIMITS.categories) return {error:`Up to ${LIMITS.categories} categories.`}; draft.categories.push(n) }
          c.category=n
        }
        if ('volume' in arg) { const v=int(arg.volume,0,200); if (v===null) return {error:'Volume is 0–200%.'}; c.volume=v }
        if ('trim' in arg) c.trim=trimOf(arg.trim,c.durationMs)
        if ('noOverlap' in arg) c.noOverlap=arg.noOverlap===true
        if ('lufsGain' in arg) c.lufsGain=arg.lufsGain===null ? null : num(arg.lufsGain,-24,12)
        if (Number.isInteger(arg.index)) {
          const to=Math.min(draft.clips.length-1,Math.max(0,arg.index))
          draft.clips.splice(draft.clips.indexOf(c),1); draft.clips.splice(to,0,c)
        }
      }
      return {value:true}
    }))
  }
  // The file goes first: a sound whose file is still there would come back.
  const remove=id=>change(async draft=>{
    const c=find(draft,id)
    if (!c) return GONE
    try { await patient(()=>unlink(fileOf(c))) }
    catch (err) { if (err?.code!=='ENOENT') return {error:'That sound could not be deleted. Another app may be using its file.'} }
    there(c,false)
    draft.clips=draft.clips.filter(x=>x!==c)
    return {value:true}
  })
  // Points a sound whose file is missing at the file the person chooses.
  async function locate(id) {
    const c=find(await load(),id)
    if (!c) return GONE
    await scan()
    if (!missing(c)) { emit(); return {value:true} }
    const chosen=await choose({title:`Find ${c.name}`,properties:['openFile','dontAddToRecent']})
    if (chosen.error) return chosen
    if (!chosen.paths.length) return {value:null}
    return change(async draft=>{
      const now=find(draft,id), got=await readChosen(chosen.paths[0])
      if (!now) return GONE
      if (got.error) return {error:got.error}
      const same=draft.clips.find(x=>x!==now && x.sha256===got.sha256)
      if (same) return {error:`Already in your soundboard as “${same.name}”.`}
      if (got.bytes.length+LIMITS.spareBytes>await freeSpace(clipsDir)) return {error:DISK_FULL}
      const before={...now}, kept=now.sha256===got.sha256
      if (nameOf(now)!==`${id}.${got.ext}`) { there(now,false); await unlink(fileOf(now)).catch(()=>{}) }
      Object.assign(now,{ext:got.ext, bytes:got.bytes.length, sha256:got.sha256})
      // Another recording: the page measures it again.
      if (!kept) Object.assign(now,{analyzed:false, durationMs:null, loudness:null, peak:null, lufsGain:null, peaks:null})
      await folder(root); await writeSafe(clipsDir,nameOf(now),got.bytes)
      there(now); broken.delete(id)
      if (!kept) fresh.set(id,{at:Date.now(),before})
      return {value:true}
    })
  }
  // Save a copy where the user chooses (native Save dialog).
  async function exportClip(id) {
    if (!ID.test(id ?? '')) return {error:'Unavailable'}
    const got=await read(id)
    if (got.error) return got
    const c=find(await load(),id)
    if (dialogOpen) return {error:'A file chooser is already open.'}
    dialogOpen=true
    let result
    try {
      const safe=(c.name.replace(/[<>:"/\\|?*]+/g,' ').replace(/^[. ]+|[. ]+$/g,'') || 'Sound').slice(0,60)
      result=await dialog.showSaveDialog(win,{title:'Export sound',defaultPath:`${safe}.${c.ext}`,properties:['showOverwriteConfirmation','dontAddToRecent'],
        filters:[{name:c.ext.toUpperCase(),extensions:[c.ext]}]})
    } finally { dialogOpen=false }
    if (result.canceled || typeof result.filePath!=='string' || !result.filePath) return {value:null}
    const target=result.filePath, dir=dirname(target), temp=join(dir,`.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW,0o644)
      try { await handle.writeFile(got.value.bytes); await handle.sync() } finally { await handle.close() }
      try { await rename(temp,target) } catch (err) { await unlink(temp).catch(()=>{}); throw err }
    } catch { return {error:'Could not save the sound there.'} }
    return {value:{name:basename(target), bytes:got.value.bytes.length}}
  }
  // Show a sound (or the library folder) in the file manager.
  async function reveal(id) {
    const now=await load()
    if (id===undefined || id===null) {
      if (!now.clips.length) return {error:'Your soundboard has no sounds yet.'}
      await scan()
      const c=now.clips.find(x=>files.has(nameOf(x)))
      shell.showItemInFolder(c ? fileOf(c) : clipsDir)
      return {value:true}
    }
    const c=find(now,id)
    if (!c) return GONE
    shell.showItemInFolder(fileOf(c))
    return {value:true}
  }
  const safely=async job=>{
    try { return await job() } catch (err) { console.error('Soundboard',err?.code ?? err?.message); return {error:sentence(err,'Could not update the soundboard.')} }
  }

  return {
    root,
    // For deck-hub.mjs. lib: {<id>:{name,durationMs,missing?,peaks}}; peaks is
    // [] until the page has measured them.
    async lib() { await load(); await scan(); return deckView() },
    // fn(lib, {removed:[id]}) after every saved change.
    onchange(fn) { listeners.add(fn); return ()=>listeners.delete(fn) },
    // New files, not yet decoded: {value:{added:[id], refused:[{name,reason}]}}.
    pick:()=>safely(pick),
    addPaths:paths=>safely(async()=>({value:await addFiles((Array.isArray(paths) ? paths : []).filter(p=>typeof p==='string' && p && !p.includes('\0')))})),
    locate:id=>safely(()=>locate(id)),
    remove:id=>safely(()=>remove(id)),
    // For deck.mjs: every sound (checked: the page could play it), which ones the previous version left (in
    // order), and whether the list itself had to be put together again.
    async sounds() {
      const {clips,categories}=await load()
      return {clips:clips.map(({id,name,category,color,hotkey,analyzed})=>({id,name,category,color,hotkey,checked:analyzed})), categories:[...categories], old:[...oldIds], oldLocked, recovered}
    },
    handle:(_e,op,arg)=>safely(async()=>{
      if (op==='list') { await load(); return {value:view()} }
      if (op==='read') return read(arg)
      if (op==='import') return importView(await pick())
      if (op==='drop') return drop(arg)
      if (op==='update') return update(arg)
      if (op==='delete') return viewed(remove(typeof arg==='string' ? arg : arg?.id))
      if (op==='export') return exportClip(typeof arg==='string' ? arg : arg?.id)
      if (op==='reveal') return reveal(typeof arg==='string' ? arg : arg?.id)
      return {error:'Unavailable'}
    }),
  }
}
