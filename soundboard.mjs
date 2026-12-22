import {dialog, shell} from 'electron'
import {constants} from 'node:fs'
import {chmod, lstat, mkdir, open, readFile, rename, unlink} from 'node:fs/promises'
import {createHash, randomBytes} from 'node:crypto'
import {basename, dirname, isAbsolute, join} from 'node:path'

// Local soundboard library (no server limits): audio clips the user imported,
// copied into <userData>/soundboard/clips/<id>.<ext> (0600) with
// <userData>/soundboard/manifest.json (0600, atomic temp + fsync + rename) in
// a 0700 folder. Nothing is created until the first import.
//
// The page names a clip by its random id and an operation; it never supplies
// a path except the one trusted OS drop staged by preload.cjs ('drop'), and it
// never receives one (only display names, sizes and metadata). Every file is
// opened without following a final symlink, must be a regular file of
// 64 B..24 MB, and its signature must match its extension (WAV, Ogg
// Vorbis/Opus/FLAC, Opus, MP3, FLAC, MP4/M4A audio). The page decodes each new
// clip once; one it cannot decode is withdrawn (op 'read' with reject, only
// within 60 s of the import), and the decode metadata (duration, loudness,
// auto-level gain) is written once through 'read' with report. Clip bytes are
// checked against their SHA-256 on every read.
//
// IPC 'soundboard' (preload: list, read, drop; gesture: import, update,
// delete, export, reveal). Replies are {value} or {error}.
export const LIMITS=Object.freeze({clips:256, minBytes:64, maxBytes:24*1024*1024, totalBytes:2*1024*1024*1024, pick:20,
  name:40, category:24, categories:32, manifestBytes:512*1024})
export const EXTENSIONS=Object.freeze(['wav','ogg','opus','mp3','flac','m4a'])
export const MIME=Object.freeze({wav:'audio/wav', ogg:'audio/ogg', opus:'audio/ogg; codecs=opus', mp3:'audio/mpeg', flac:'audio/flac', m4a:'audio/mp4'})
export const COLORS=Object.freeze(['id1','id2','id3','id4','id5','id6'])
export const SLOTS=24
const NOFOLLOW=constants.O_NOFOLLOW ?? 0
const NONBLOCK=constants.O_NONBLOCK ?? 0
// A clip the page could not decode may be withdrawn without a gesture this
// long after its import (this app run only).
const REJECT_MS=60000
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
function trimOf(t,durationMs) {
  const start=int(t?.startMs,0,24*3600000) ?? 0
  let end=t?.endMs===null || t?.endMs===undefined ? null : int(t.endMs,0,24*3600000)
  if (end!==null && durationMs && end>=durationMs) end=null
  const from=durationMs && start>=durationMs-50 ? 0 : start
  if (end!==null && end<from+50) end=null
  return {startMs:from, endMs:end}
}
// One manifest entry, rebuilt field by field from untrusted JSON; null if unusable.
function entry(e) {
  if (!e || typeof e!=='object' || !ID.test(e.id) || !EXTENSIONS.includes(e.ext) || !/^[0-9a-f]{64}$/.test(e.sha256)) return null
  const bytes=int(e.bytes,LIMITS.minBytes,LIMITS.maxBytes)
  if (bytes!==e.bytes) return null
  const durationMs=int(e.durationMs,1,24*3600000)
  return {id:e.id, ext:e.ext, bytes, sha256:e.sha256, name:clipName(e.name) || 'Sound', category:categoryName(e.category),
    color:COLORS.includes(e.color) ? e.color : null, volume:int(e.volume,0,200) ?? 100, trim:trimOf(e.trim,durationMs),
    hotkey:slot(e.hotkey), noOverlap:e.noOverlap===true, lufsGain:num(e.lufsGain,-24,12), loudness:num(e.loudness,-70,6),
    peak:num(e.peak,0,16), durationMs, analyzed:e.analyzed===true, added:int(e.added,0,8.64e15) ?? 0}
}
// What the page sees: no file names, no hashes, no paths.
const viewOf=c=>({id:c.id, name:c.name, category:c.category, color:c.color, volume:c.volume, trim:{...c.trim}, hotkey:c.hotkey,
  noOverlap:c.noOverlap, lufsGain:c.lufsGain, loudness:c.loudness, peak:c.peak, durationMs:c.durationMs, analyzed:c.analyzed,
  ext:c.ext, mime:MIME[c.ext], bytes:c.bytes, added:c.added})

export function installSoundboard({win,userData}) {
  const root=join(userData,'soundboard'), clipsDir=join(root,'clips'), manifestFile=join(root,'manifest.json')
  const fileOf=c=>join(clipsDir,`${c.id}.${c.ext}`)
  const fresh=new Map()
  let queue=Promise.resolve(), dialogOpen=false
  // One library change at a time (imports, edits, deletes never interleave).
  const serial=job=>{ const next=queue.then(job,job); queue=next.catch(()=>{}); return next }

  async function folder(dir) {
    await mkdir(dir,{recursive:true,mode:0o700})
    if (process.platform!=='win32') await chmod(dir,0o700).catch(()=>{})
  }
  async function load() {
    let data
    try {
      const raw=await readFile(manifestFile)
      if (raw.length>LIMITS.manifestBytes) return {categories:[], clips:[]}
      data=JSON.parse(raw.toString('utf8'))
    } catch { return {categories:[], clips:[]} }
    const clips=[], ids=new Set(), slots=new Set()
    for (const raw of Array.isArray(data?.clips) ? data.clips.slice(0,LIMITS.clips) : []) {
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
    return {categories, clips}
  }
  // Atomic 0600 write: exclusive temp file, fsync, rename over the target.
  async function write(dir,name,bytes) {
    await folder(root)
    if (dir!==root) await folder(dir)
    const temp=join(dir,`.${name}.${randomBytes(6).toString('hex')}.tmp`)
    const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW,0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    try { await rename(temp,join(dir,name)) } catch (err) { await unlink(temp).catch(()=>{}); throw err }
  }
  const save=lib=>write(root,'manifest.json',Buffer.from(JSON.stringify({v:1, categories:lib.categories, clips:lib.clips})))
  const view=lib=>({clips:lib.clips.map(viewOf), categories:[...lib.categories],
    usage:{clips:lib.clips.length, bytes:lib.clips.reduce((n,c)=>n+c.bytes,0)}, limits:{clips:LIMITS.clips, bytes:LIMITS.maxBytes, totalBytes:LIMITS.totalBytes}})

  // Reads a regular file without following a final symlink (checked twice:
  // lstat, then O_NOFOLLOW + fstat of the same inode); never blocks on FIFOs.
  async function readChecked(file) {
    let before
    try { before=await lstat(file) } catch { return {error:'That file could not be opened.'} }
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
  // One user-chosen file into the library (already serialized).
  async function add(lib,file) {
    const {ext,label,display}=fileParts(file)
    if (process.platform==='win32' && /^(?:\\\\|\/\/)/.test(file)) return {refused:{name:display, error:'Choose a file saved on this computer.'}}
    if (!EXTENSIONS.includes(ext)) return {refused:{name:display, error:'That is not a WAV, OGG, OPUS, MP3, FLAC or M4A sound file.'}}
    if (lib.clips.length>=LIMITS.clips) return {refused:{name:display, error:`The soundboard holds up to ${LIMITS.clips} clips.`}}
    const read=await readChecked(file)
    if (read.error) return {refused:{name:display, error:read.error}}
    if (!sniff(read.bytes,ext)) return {refused:{name:display, error:`That file is not a real ${ext.toUpperCase()} sound.`}}
    const total=lib.clips.reduce((n,c)=>n+c.bytes,0)
    if (total+read.bytes.length>LIMITS.totalBytes) return {refused:{name:display, error:'The soundboard is full (2 GB). Delete some clips first.'}}
    const sha256=createHash('sha256').update(read.bytes).digest('hex'), same=lib.clips.find(c=>c.sha256===sha256)
    if (same) return {refused:{name:display, error:`Already in your soundboard as “${same.name}”.`}}
    let id
    do id=randomBytes(8).toString('hex'); while (lib.clips.some(c=>c.id===id))
    const clip=entry({id, ext, bytes:read.bytes.length, sha256, name:label, volume:100, added:Date.now()})
    await write(clipsDir,`${id}.${ext}`,read.bytes)
    lib.clips.push(clip)
    fresh.set(id,Date.now())
    return {added:clip}
  }
  async function addFiles(files) {
    return serial(async()=>{
      const lib=await load(), added=[], refused=[]
      for (const file of files) {
        let r
        try { r=await add(lib,file) } catch { r={refused:{name:fileParts(file).display, error:'That file could not be saved.'}} }
        if (r.added) added.push(r.added)
        else refused.push(r.refused)
      }
      if (added.length) await save(lib)
      return {value:{added:added.map(viewOf), refused, ...view(lib)}}
    })
  }
  async function importPick() {
    if (dialogOpen) return {error:'A file chooser is already open.'}
    dialogOpen=true
    let result
    try {
      result=await dialog.showOpenDialog(win,{title:'Add sounds to the soundboard',properties:['openFile','multiSelections','dontAddToRecent'],
        filters:[{name:'Sounds (WAV, OGG, OPUS, MP3, FLAC, M4A)',extensions:[...EXTENSIONS]}]})
    } finally { dialogOpen=false }
    const files=result.canceled ? [] : (result.filePaths ?? []).filter(f=>typeof f==='string')
    if (!files.length) return {value:{added:[], refused:[], ...view(await load())}}
    const extra=files.slice(LIMITS.pick).map(f=>({name:fileParts(f).display, error:`Add up to ${LIMITS.pick} files at a time.`}))
    const out=await addFiles(files.slice(0,LIMITS.pick))
    if (out.value) out.value.refused.push(...extra)
    return out
  }
  function drop(path) {
    if (typeof path!=='string' || !path || path.length>4096 || path.includes('\0') || !isAbsolute(path)) return {error:'Drop a sound file saved on this computer.'}
    return addFiles([path])
  }
  // Bytes for the page to decode, after re-checking size, signature and hash.
  // {id, report} stores the page's decode metadata once; {id, reject:true}
  // withdraws a clip the page could not decode, within 60 s of its import.
  async function read(arg) {
    const id=typeof arg==='string' ? arg : arg?.id
    if (!ID.test(id ?? '')) return {error:'Unavailable'}
    if (arg?.reject===true) return serial(async()=>{
      const lib=await load(), c=lib.clips.find(x=>x.id===id)
      if (!c || c.analyzed || !(Date.now()-(fresh.get(id) ?? -Infinity)<REJECT_MS)) return {error:'Unavailable'}
      fresh.delete(id)
      lib.clips=lib.clips.filter(x=>x!==c)
      await save(lib)
      await unlink(fileOf(c)).catch(()=>{})
      return {value:view(lib)}
    })
    if (arg?.report && typeof arg.report==='object') return serial(async()=>{
      const lib=await load(), c=lib.clips.find(x=>x.id===id), r=arg.report
      if (!c || c.analyzed) return {error:'Unavailable'}
      c.durationMs=int(r.durationMs,1,24*3600000); c.loudness=num(r.loudness,-70,6); c.peak=num(r.peak,0,16)
      c.lufsGain=num(r.lufsGain,-24,12); c.analyzed=!!c.durationMs; c.trim=trimOf(c.trim,c.durationMs)
      fresh.delete(id)
      await save(lib)
      return {value:viewOf(c)}
    })
    const c=(await load()).clips.find(x=>x.id===id)
    if (!c) return {error:'That clip is no longer in your soundboard.'}
    const got=await readChecked(fileOf(c))
    if (got.error || got.bytes.length!==c.bytes || !sniff(got.bytes,c.ext) || createHash('sha256').update(got.bytes).digest('hex')!==c.sha256)
      return {error:'That clip’s file is missing or was changed outside Soundstage.'}
    return {value:{id, ext:c.ext, mime:MIME[c.ext], bytes:new Uint8Array(got.bytes.buffer,got.bytes.byteOffset,got.bytes.length)}}
  }
  // Metadata, trim, order and categories. {id, ...fields} | {order:[ids]} | {categories:[names]}.
  function update(arg) {
    if (!arg || typeof arg!=='object') return {error:'Unavailable'}
    return serial(async()=>{
      const lib=await load()
      if (Array.isArray(arg.order)) {
        const ids=arg.order.filter(id=>typeof id==='string'), byId=new Map(lib.clips.map(c=>[c.id,c]))
        if (ids.length!==lib.clips.length || new Set(ids).size!==ids.length || !ids.every(id=>byId.has(id))) return {error:'The clip order changed. Try again.'}
        lib.clips=ids.map(id=>byId.get(id))
      } else if (Array.isArray(arg.categories)) {
        const names=[]
        for (const n of arg.categories.map(categoryName)) if (n && !names.includes(n) && names.length<LIMITS.categories) names.push(n)
        lib.categories=names
        for (const c of lib.clips) if (!names.includes(c.category)) c.category=''
      } else {
        const c=lib.clips.find(x=>x.id===arg.id)
        if (!c) return {error:'That clip is no longer in your soundboard.'}
        if ('name' in arg) { const n=clipName(arg.name); if (!n) return {error:'Give the clip a name.'}; c.name=n }
        if ('category' in arg) {
          const n=categoryName(arg.category)
          if (n && !lib.categories.includes(n)) { if (lib.categories.length>=LIMITS.categories) return {error:`Up to ${LIMITS.categories} categories.`}; lib.categories.push(n) }
          c.category=n
        }
        if ('color' in arg) c.color=COLORS.includes(arg.color) ? arg.color : null
        if ('volume' in arg) { const v=int(arg.volume,0,200); if (v===null) return {error:'Volume is 0–200%.'}; c.volume=v }
        if ('trim' in arg) c.trim=trimOf(arg.trim,c.durationMs)
        if ('hotkey' in arg) {
          const s=slot(arg.hotkey)
          if (arg.hotkey!==null && !s) return {error:'Choose a soundboard slot from 1 to 24.'}
          if (s) for (const o of lib.clips) if (o.hotkey===s) o.hotkey=null
          c.hotkey=s
        }
        if ('noOverlap' in arg) c.noOverlap=arg.noOverlap===true
        if ('lufsGain' in arg) c.lufsGain=arg.lufsGain===null ? null : num(arg.lufsGain,-24,12)
        if (Number.isInteger(arg.index)) {
          const to=Math.min(lib.clips.length-1,Math.max(0,arg.index))
          lib.clips.splice(lib.clips.indexOf(c),1); lib.clips.splice(to,0,c)
        }
      }
      await save(lib)
      return {value:view(lib)}
    })
  }
  function remove(id) {
    if (!ID.test(id ?? '')) return {error:'Unavailable'}
    return serial(async()=>{
      const lib=await load(), c=lib.clips.find(x=>x.id===id)
      if (!c) return {error:'That clip is no longer in your soundboard.'}
      lib.clips=lib.clips.filter(x=>x!==c)
      fresh.delete(id)
      await save(lib)
      await unlink(fileOf(c)).catch(()=>{})
      return {value:view(lib)}
    })
  }
  // Save a copy where the user chooses (native Save dialog).
  async function exportClip(id) {
    if (!ID.test(id ?? '')) return {error:'Unavailable'}
    const got=await read(id)
    if (got.error) return got
    const c=(await load()).clips.find(x=>x.id===id)
    if (dialogOpen) return {error:'A file chooser is already open.'}
    dialogOpen=true
    let result
    try {
      const safe=(c.name.replace(/[<>:"/\\|?*]+/g,' ').replace(/^[. ]+|[. ]+$/g,'') || 'Sound').slice(0,60)
      result=await dialog.showSaveDialog(win,{title:'Export clip',defaultPath:`${safe}.${c.ext}`,properties:['showOverwriteConfirmation','dontAddToRecent'],
        filters:[{name:c.ext.toUpperCase(),extensions:[c.ext]}]})
    } finally { dialogOpen=false }
    if (result.canceled || typeof result.filePath!=='string' || !result.filePath) return {value:null}
    const target=result.filePath, dir=dirname(target), temp=join(dir,`.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW,0o644)
      try { await handle.writeFile(got.value.bytes); await handle.sync() } finally { await handle.close() }
      try { await rename(temp,target) } catch (err) { await unlink(temp).catch(()=>{}); throw err }
    } catch { return {error:'Could not save the clip there.'} }
    return {value:{name:basename(target), bytes:got.value.bytes.length}}
  }
  // Show a clip (or the library folder) in the file manager.
  async function reveal(id) {
    const lib=await load()
    if (id===undefined || id===null) {
      if (!lib.clips.length) return {error:'Your soundboard has no clips yet.'}
      shell.showItemInFolder(fileOf(lib.clips[0]))
      return {value:true}
    }
    const c=ID.test(id) ? lib.clips.find(x=>x.id===id) : null
    if (!c) return {error:'That clip is no longer in your soundboard.'}
    shell.showItemInFolder(fileOf(c))
    return {value:true}
  }

  return {
    root,
    // For deck-hub.mjs. lib: {<id>:{name,durationMs,missing?,peaks}}.
    async lib() { return {} },
    onchange() { return ()=>{} },
    // New files, not yet decoded: {value:{added:[id], refused:[{name,reason}]}}.
    async pick() { return {error:'Unavailable'} },
    async addPaths() { return {error:'Unavailable'} },
    // Point a sound whose file is missing at the file the person chooses.
    async locate() { return {error:'Unavailable'} },
    async remove() { return {error:'Unavailable'} },
    async handle(_e,op,arg) {
      try {
        if (op==='list') return {value:view(await load())}
        if (op==='read') return await read(arg)
        if (op==='import') return await importPick()
        if (op==='drop') return await drop(arg)
        if (op==='update') return await update(arg)
        if (op==='delete') return await remove(typeof arg==='string' ? arg : arg?.id)
        if (op==='export') return await exportClip(typeof arg==='string' ? arg : arg?.id)
        if (op==='reveal') return await reveal(typeof arg==='string' ? arg : arg?.id)
      } catch { return {error:'Could not update the soundboard.'} }
      return {error:'Unavailable'}
    },
  }
}
