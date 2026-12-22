import {dialog} from 'electron'
import {constants} from 'node:fs'
import {chmod, mkdir, open, readdir, rename, stat, unlink} from 'node:fs/promises'
import {createHash, randomBytes} from 'node:crypto'
import {isAbsolute, join} from 'node:path'
import {sniffImage} from './avatars.mjs'

// Sound Deck pictures: re-made copies in <userData>/soundboard/art/ (0600, in
// a 0700 folder that appears with the first picture). The chosen file is only
// read. Its real type and pixel size are checked here, by its bytes; decoding
// happens in the page's sandboxed worker (ui/deck/art-worker.js), and what
// comes back is checked again before it is saved.
//
// A picture is <ref>.webp, plus <ref>.anim.webp if it moves. The ref is the
// SHA-256 of both, so the same picture is stored once, and a file changed
// outside the app is not shown.
const MAX_BYTES=64*1024*1024, PART=1024*1024, MAX_SIDE=256, MAX_OUT=16*1024*1024
// A JPEG is decoded at a fraction of its size (200 megapixel phone photos);
// the others need 4 bytes a pixel, twice.
const MAX_PIXELS={'image/jpeg':210_000_000}, MAX_PIXELS_OTHER=40_000_000
const REF=/^[0-9a-f]{64}$/, OURS=/^([0-9a-f]{64})(?:\.anim)?\.webp$/, TEMP=/^\.[0-9a-f]{16}\.tmp$/
const SAY={
  type:'That isn’t a picture Soundstage can use. Try PNG, JPG, WebP or GIF.',
  damaged:'That picture is damaged. Try another one.',
  big:'That picture is too big to open. Try a smaller one.',
  slow:'That picture took too long to open. Try a smaller one.',
  full:'There’s no room left on your disk.',
  closed:'That file could not be opened.',
  save:'That picture could not be saved.',
  gone:'That picture is missing or was changed outside Soundstage.',
}
const stop=reason=>Object.assign(new Error(reason),{say:SAY[reason]})
// Starts like a picture we take, though its header can't be read.
const signed=b=>['89504e47','ffd8ff','47494638'].some(s=>Buffer.from(b.subarray(0,4)).toString('hex').startsWith(s))
  || (Buffer.from(b.subarray(0,4)).toString('latin1')==='RIFF' && Buffer.from(b.subarray(8,12)).toString('latin1')==='WEBP')

// One regular file, up to max bytes, into memory of its own.
async function readFile(path,max) {
  if (!(await stat(path)).isFile()) throw stop('type')
  const handle=await open(path,constants.O_RDONLY|(constants.O_NONBLOCK ?? 0))
  try {
    const info=await handle.stat()
    if (!info.isFile()) throw stop('type')
    if (info.size>max) throw stop('big')
    const bytes=new Uint8Array(info.size)
    let n=0
    while (n<bytes.length) { const {bytesRead}=await handle.read(bytes,n,bytes.length-n,n); if (!bytesRead) break; n+=bytesRead }
    return n===bytes.length ? bytes : bytes.slice(0,n)
  } finally { await handle.close() }
}
// The worker's answer: a WebP of our size holding pictures and nothing else.
const PARTS=new Set(['VP8X','ALPH','VP8 ','VP8L','ANIM','ANMF'])
function ours(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length>MAX_OUT) return false
  const kind=sniffImage(bytes)
  if (kind?.mime!=='image/webp' || !(Math.max(kind.width,kind.height)<=MAX_SIDE)) return false
  const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.length)
  let at=12
  while (at+8<=b.length && PARTS.has(b.toString('latin1',at,at+4))) { const size=b.readUInt32LE(at+4); at+=8+size+(size&1) }
  return at===b.length
}
const refOf=(still,anim)=>{ const hash=createHash('sha256').update(still); if (anim) hash.update(anim); return hash.digest('hex') }

export function installDeckArt({win,userData,remake}) {
  const root=join(userData,'soundboard'), dir=join(root,'art')
  const names=ref=>({still:join(dir,`${ref}.webp`),anim:join(dir,`${ref}.anim.webp`)})
  // Saved but not yet on a square: ref -> time. A sweep for another sound
  // must not take it; one nobody used goes after a minute.
  const fresh=new Map()
  let importing=Promise.resolve(), disk=Promise.resolve(), choosing=false
  // One picture in memory at a time, and never a save during a sweep.
  const oneImport=job=>{ const next=importing.then(job); importing=next.catch(()=>{}); return next }
  const onDisk=job=>{ const next=disk.then(job); disk=next.catch(()=>{}); return next }

  // {value:{anim?,still}} as data: URLs.
  async function read(ref) {
    if (!REF.test(ref ?? '')) return {error:SAY.gone}
    const file=names(ref)
    try {
      const still=await readFile(file.still,MAX_OUT)
      const anim=await readFile(file.anim,MAX_OUT).catch(err=>{ if (err.code==='ENOENT') return null; throw err })
      if (refOf(still,anim)!==ref) return {error:SAY.gone}
      const url=b=>`data:image/webp;base64,${Buffer.from(b.buffer).toString('base64')}`
      return {value:{still:url(still),...(anim ? {anim:url(anim)} : {})}}
    } catch { return {error:SAY.gone} }
  }
  async function save(ref,still,anim) {
    // Already here: Windows can't replace a file that a view is reading.
    if ((await read(ref)).value) { fresh.set(ref,Date.now()); return }
    for (const d of [root,dir]) {
      await mkdir(d,{recursive:true,mode:0o700})
      if (process.platform!=='win32') await chmod(d,0o700).catch(()=>{})
    }
    const to=names(ref), temps=[]
    try {
      for (const [bytes,target] of [[anim,to.anim],[still,to.still]]) {
        if (!bytes) continue
        const temp=join(dir,`.${randomBytes(8).toString('hex')}.tmp`), handle=await open(temp,'wx',0o600)
        temps.push([temp,target])
        try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      }
      for (const [temp,target] of temps) await rename(temp,target)
    } catch (err) {
      for (const [temp] of temps) await unlink(temp).catch(()=>{})
      throw ['ENOSPC','EDQUOT'].includes(err?.code) ? stop('full') : stop('save')
    }
    fresh.set(ref,Date.now())
  }
  async function take(path) {
    const bytes=await readFile(path,MAX_BYTES).catch(err=>{ throw err.say ? err : stop('closed') })
    const kind=sniffImage(bytes)
    if (!kind) throw stop(signed(bytes) ? 'damaged' : 'type')
    if (!kind.width || !kind.height) throw stop('damaged')
    if (kind.width*kind.height>(MAX_PIXELS[kind.mime] ?? MAX_PIXELS_OTHER)) throw stop('big')
    let got
    for (let at=0; at<bytes.length && !got?.error; at+=PART)
      got=await remake({part:bytes.slice(at,at+PART),more:at+PART<bytes.length,...(at ? {} : {type:kind.mime,width:kind.width,height:kind.height,size:bytes.length})})
    if (got.error) throw SAY[got.error] ? stop(got.error) : Object.assign(new Error('remake'),{say:got.error})
    const {still,anim,shortened,fit}=got.value ?? {}
    if (!ours(still) || (anim && !ours(anim))) throw stop('damaged')
    const ref=refOf(still,anim)
    await onDisk(()=>save(ref,still,anim))
    return {value:{ref,animated:!!anim,shortened:!!anim && shortened===true,fit:fit==='whole' ? 'whole' : 'fill'}}
  }
  async function pick() {
    if (choosing) return {error:'A file chooser is already open.'}
    choosing=true
    try {
      const r=await dialog.showOpenDialog(win,{title:'Choose a picture',properties:['openFile','dontAddToRecent'],
        filters:[{name:'Pictures (PNG, JPG, WebP, GIF)',extensions:['png','jpg','jpeg','jfif','webp','gif']}]})
      return {path:r.canceled ? null : r.filePaths?.[0] ?? null}
    } finally { choosing=false }
  }

  return {
    // {from:'pick'} | {from:'drop',path}: {value:{ref,animated,shortened,fit}} | {value:null} (cancelled) | {error}
    async add({from,path}={}) {
      if (from==='pick') {
        const chosen=await pick()
        if (chosen.error) return chosen
        if (!chosen.path) return {value:null}
        path=chosen.path
      }
      if (typeof path!=='string' || !isAbsolute(path) || path.includes('\0')) return {error:SAY.closed}
      if (process.platform==='win32' && /^(?:\\\\|\/\/)/.test(path)) return {error:'Choose a file saved on this computer.'}
      try { return await oneImport(()=>take(path)) }
      catch (err) { if (!err?.say) console.error('Deck picture',err?.message); return {error:err?.say ?? SAY.save} }
    },
    read,
    // Removes every picture that isn't in refs, and what a crash left behind.
    sweep(refs) {
      if (!Array.isArray(refs)) return Promise.resolve()
      return onDisk(async()=>{
        for (const ref of refs) fresh.delete(ref)
        for (const [ref,at] of fresh) if (Date.now()-at>60000) fresh.delete(ref)
        for (const name of await readdir(dir).catch(()=>[])) {
          const ref=OURS.exec(name)?.[1]
          if (ref ? !refs.includes(ref) && !fresh.has(ref) : TEMP.test(name)) await unlink(join(dir,name)).catch(()=>{})
        }
      })
    },
  }
}
