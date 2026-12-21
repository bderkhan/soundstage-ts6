import {app, dialog, ipcMain} from 'electron'
import {constants} from 'node:fs'
import {chmod, lstat, mkdir, open, readFile, rename, unlink} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Custom notification sounds: one short local audio file per sound event,
// copied into <userData>/custom-sounds/<event>.<ext> with a manifest.json of
// {[event]: {file, label, size}}. The page names an event and an operation
// only; it never supplies a path and never receives one (just the file's
// display name, byte size and event key). Files are checked here (regular
// file, at most 512 KB (the announcement 1 MB), WAV/Ogg/MP3 signature); the page decodes them and
// rejects anything that does not decode or plays longer than 5 s (announcement 10 s).
// 'announce' is the spoken join announcement (off by default): a longer clip
// (1 MB, 10 s) and a bundled built-in voice (ui/sounds/join-announce.ogg).
export const SOUND_EVENTS=Object.freeze(['dm','mention','server','poke','join','leave','mute','unmute','deafen','undeafen','pttOn','pttOff','recordStart','recordStop','recordPause','recordResume','announce'])
export const MAX_BYTES=512*1024
const MIN_BYTES=32
const MAX_SECONDS=5
const LIMITS={announce:{bytes:1024*1024,seconds:10}}
const maxBytes=event=>LIMITS[event]?.bytes ?? MAX_BYTES
const maxSeconds=event=>LIMITS[event]?.seconds ?? MAX_SECONDS
const sizeText=n=>n>=1024*1024?`${n/1024/1024} MB`:`${n/1024} KB`
const BUILT_IN={announce:new URL('./ui/sounds/join-announce.ogg',import.meta.url)}
// A freshly picked file the page could not decode may be withdrawn without a
// new gesture, for this long after the pick (and only that event).
const REJECT_MS=60000
const EXTENSIONS=['wav','ogg','mp3']
// What a chosen file may be called: .opus is Ogg Opus (stored as .ogg).
const PICKABLE=[...EXTENSIONS,'opus']
const typeOfExt=ext=>ext==='opus'?'ogg':ext
const NOFOLLOW=constants.O_NOFOLLOW ?? 0

// Signature sniff: RIFF....WAVE, OggS, ID3 tag or an MPEG audio frame sync.
export function sniff(bytes) {
  if (bytes.length<12) return null
  const ascii=(at,n)=>String.fromCharCode(...bytes.subarray(at,at+n))
  if (ascii(0,4)==='RIFF' && ascii(8,4)==='WAVE') return 'wav'
  if (ascii(0,4)==='OggS') return 'ogg'
  if (ascii(0,3)==='ID3') return 'mp3'
  // Frame sync (11 bits), MPEG version not reserved, layer not reserved,
  // bitrate index neither free nor bad, sample rate not reserved.
  const b1=bytes[1], b2=bytes[2]
  if (bytes[0]===0xff && (b1&0xe0)===0xe0 && (b1&0x18)!==0x08 && (b1&0x06)!==0 && (b2&0xf0)!==0xf0 && (b2&0xf0)!==0 && (b2&0x0c)!==0x0c) return 'mp3'
  return null
}
// Duration of a PCM/float WAV from its fmt and data chunks; null if unknown.
export function wavSeconds(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let at=12, rate=0, block=0
  while (at+8<=bytes.length) {
    const id=String.fromCharCode(...bytes.subarray(at,at+4)), size=view.getUint32(at+4,true)
    if (id==='fmt ' && at+24<=bytes.length) { rate=view.getUint32(at+12,true); block=view.getUint16(at+20,true) }
    if (id==='data') return rate && block ? Math.min(size,bytes.length-at-8)/(rate*block) : null
    at+=8+size+(size&1)
  }
  return null
}
// Display name only: no folders, control/format/bidi characters, at most 64 chars.
export function label(file) {
  const name=basename(String(file).replace(/\\/g,'/')).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,'').trim()
  if (!name) return 'sound'
  if (name.length<=64) return name
  const dot=name.lastIndexOf('.'), ext=dot>0 && name.length-dot<=5 ? name.slice(dot) : ''
  return name.slice(0,64-ext.length-1)+'…'+ext
}
const known=event=>typeof event==='string' && SOUND_EVENTS.includes(event)

export function installSounds({win,trusted}) {
  const dir=()=>join(app.getPath('userData'),'custom-sounds')
  const fresh=new Map()
  // event -> {entry, kept, timer}: the sound a fresh pick replaced, kept for
  // REJECT_MS so a withdrawn (undecodable or too long) pick restores it.
  const keptOf=new Map()
  async function dropKept(event) {
    const k=keptOf.get(event)
    if (!k) return
    clearTimeout(k.timer); keptOf.delete(event)
    await unlink(join(dir(),k.kept)).catch(()=>{})
  }
  let queue=Promise.resolve(), picking=false
  // One file operation at a time (picks, loads and clears never interleave).
  const serial=job=>{ const next=queue.then(job,job); queue=next.catch(()=>{}); return next }

  async function folder() {
    await mkdir(dir(),{recursive:true,mode:0o700})
    if (process.platform!=='win32') await chmod(dir(),0o700).catch(()=>{})
    return dir()
  }
  async function manifest() {
    try {
      const data=JSON.parse(await readFile(join(dir(),'manifest.json'),'utf8'))
      const out={}
      for (const event of SOUND_EVENTS) {
        const e=data?.[event]
        if (!e || typeof e!=='object') continue
        const ext=EXTENSIONS.find(x=>e.file===`${event}.${x}`)
        if (ext && typeof e.label==='string' && Number.isSafeInteger(e.size) && e.size>=MIN_BYTES && e.size<=maxBytes(event)) out[event]={file:e.file,label:label(e.label),size:e.size}
      }
      return out
    } catch { return {} }
  }
  // Atomic 0600 write: exclusive temp file, fsync, rename over the target.
  async function write(name,bytes) {
    const d=await folder(), temp=join(d,`.${name}.${randomBytes(6).toString('hex')}.tmp`)
    const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW,0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    try { await rename(temp,join(d,name)) } catch (err) { await unlink(temp).catch(()=>{}); throw err }
  }
  const saveManifest=entries=>write('manifest.json',Buffer.from(JSON.stringify(entries,null,1)))
  // Removes every stored file of an event, except `keep`.
  async function remove(event,keep) {
    for (const x of EXTENSIONS) if (`${event}.${x}`!==keep) await unlink(join(dir(),`${event}.${x}`)).catch(()=>{})
  }
  // Reads a regular file without following a final symlink; null if it is
  // not a regular file or is larger than allowed.
  async function readChecked(file,limit) {
    let handle
    try { handle=await open(file,constants.O_RDONLY|NOFOLLOW) } catch { return {error:'That file could not be opened.'} }
    try {
      const stat=await handle.stat()
      if (!stat.isFile()) return {error:'Choose a sound file, not a folder or device.'}
      const big=`That file is larger than ${sizeText(limit)}. Choose a shorter sound.`
      if (stat.size>limit) return {error:big}
      const bytes=Buffer.alloc(Math.min(stat.size,limit)+1)
      let n=0
      for (;;) { const {bytesRead}=await handle.read(bytes,n,bytes.length-n,n); if (!bytesRead) break; n+=bytesRead; if (n>=bytes.length) break }
      if (n>limit) return {error:big}
      return {bytes:bytes.subarray(0,n)}
    } finally { await handle.close() }
  }
  function check(bytes,name,event) {
    if (bytes.length<MIN_BYTES) return {error:'That file is empty or too short to be a sound.'}
    const type=sniff(bytes), ext=/\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase()
    const announce=event==='announce'
    // The name's extension must match what the bytes are (magic bytes).
    if (!type || !(announce?PICKABLE:EXTENSIONS).includes(ext) || typeOfExt(ext)!==type) return {error:announce?'That is not an MP3, WAV, OGG or Opus sound file.':'That is not a WAV, OGG or MP3 sound file.'}
    if (type==='wav') {
      const seconds=wavSeconds(bytes)
      if (seconds===null) return {error:'That WAV file could not be read.'}
      if (seconds>maxSeconds(event)) return {error:`That sound is longer than ${maxSeconds(event)} seconds. Choose a shorter one.`}
    }
    return {type}
  }

  async function list() {
    const entries=await manifest(), out=[]
    for (const [event,e] of Object.entries(entries)) out.push({event,label:e.label,size:e.size})
    return {value:out}
  }
  async function pick(event) {
    if (picking) return {error:'A file chooser is already open.'}
    picking=true
    let result
    try {
      const announce=event==='announce'
      result=await dialog.showOpenDialog(win,{title:announce?'Choose a join announcement':'Choose a sound',properties:['openFile','dontAddToRecent'],
        filters:[announce?{name:'Sounds (MP3, WAV, OGG, Opus)',extensions:PICKABLE}:{name:'Sounds (WAV, OGG, MP3)',extensions:EXTENSIONS}]})
    } finally { picking=false }
    if (result.canceled || !result.filePaths?.[0]) return {value:null}
    const file=result.filePaths[0]
    if (process.platform==='win32' && /^(?:\\\\|\/\/)/.test(file)) return {error:'Choose a file saved on this computer.'}
    const read=await readChecked(file,maxBytes(event))
    if (read.error) return read
    const name=label(file), {type,error}=check(read.bytes,name,event)
    if (error) return {error}
    return serial(async()=>{
      const stored=`${event}.${type}`, entries=await manifest()
      // The sound it replaces is kept aside until the page has decoded the
      // new one: withdrawing a file the page cannot play puts it back.
      await dropKept(event)
      const before=entries[event]
      if (before) {
        const kept=`.${event}.kept.${before.file.split('.').pop()}`
        try { await rename(join(dir(),before.file),join(dir(),kept)); keptOf.set(event,{entry:before,kept,timer:setTimeout(()=>void serial(()=>dropKept(event)),REJECT_MS)}) } catch { /* nothing to keep */ }
      }
      await write(stored,read.bytes)
      await remove(event,stored)
      entries[event]={file:stored,label:name,size:read.bytes.length}
      await saveManifest(entries)
      fresh.set(event,Date.now())
      return {value:{event,label:name,size:read.bytes.length,bytes:new Uint8Array(read.bytes)}}
    })
  }
  async function load(event) {
    const entries=await manifest(), e=entries[event]
    if (!e) return {value:null}
    const read=await readChecked(join(dir(),e.file),maxBytes(event))
    // Missing, replaced or no longer a sound: forget it (the page plays the built-in sound).
    if (read.error || check(read.bytes,e.file,event).error) {
      await remove(event)
      delete entries[event]
      await saveManifest(entries)
      return {value:null}
    }
    return {value:{event,label:e.label,size:read.bytes.length,bytes:new Uint8Array(read.bytes)}}
  }
  async function clear(event,rejected) {
    const entries=await manifest()
    if (rejected && !(Date.now()-(fresh.get(event) ?? -Infinity)<REJECT_MS)) return {error:'Unavailable'}
    fresh.delete(event)
    await remove(event)
    const back=rejected && keptOf.get(event)
    if (back) {
      // The page could not play the new file: the previous sound comes back.
      clearTimeout(back.timer); keptOf.delete(event)
      try {
        await rename(join(dir(),back.kept),join(dir(),back.entry.file))
        entries[event]=back.entry; await saveManifest(entries)
        return {value:{restored:true,label:back.entry.label}}
      } catch { /* gone: fall through to built-in */ }
    }
    await dropKept(event)
    if (entries[event]) { delete entries[event]; await saveManifest(entries) }
    return {value:null}
  }
  async function clearAll() {
    for (const event of [...keptOf.keys()]) await dropKept(event)
    fresh.clear()
    for (const event of SOUND_EVENTS) await remove(event)
    await saveManifest({})
    return {value:null}
  }

  // The bundled sound of an event that has one (the join announcement voice).
  async function builtIn(event) {
    const url=BUILT_IN[event]
    if (!url) return {value:null}
    const bytes=await readFile(fileURLToPath(url))
    if (bytes.length<MIN_BYTES || bytes.length>maxBytes(event) || !sniff(bytes)) return {value:null}
    return {value:{event,label:'Built-in voice',size:bytes.length,bytes:new Uint8Array(bytes)}}
  }

  ipcMain.handle('sounds',async(e,op,event,options)=>{
    if (!trusted(e)) return {error:'Unavailable'}
    if (!['list','pick','load','clear','clear-all','builtin'].includes(op)) return {error:'Unavailable'}
    if (op!=='list' && op!=='clear-all' && !known(event)) return {error:'Unavailable'}
    try {
      if (op==='list') return await serial(list)
      if (op==='builtin') return await builtIn(event)
      if (op==='pick') return await pick(event)
      if (op==='load') return await serial(()=>load(event))
      if (op==='clear') return await serial(()=>clear(event,options?.rejected===true))
      return await serial(clearAll)
    } catch { return {error:'Could not update custom sounds.'} }
  })
}
