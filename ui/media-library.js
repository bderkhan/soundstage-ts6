// Media A, "In the channel" (media-studio-contract-026 §3, §4): the Files
// column beside the call, the on-stage viewer, and the channel's uploads and
// drops (the retired Files dialog's behaviour, unchanged).
//
// Network: a listing is mediaLibrary('scan') (file lists only, never a
// transfer). A file is downloaded only when the user opens it on the stage
// or saves it. Uploads go through stage.files('upload') into the folder that
// is open here, the one its button names; a file dropped on the chat goes to
// the top of that channel's Files. Names and every server string are rendered as text nodes.
import {output} from './output.js'
import {icon} from './icons.js'
import {denial} from './denial.js'

const GESTURE='Select the button again to continue.'
const MEMORY_MAX=64*1024*1024, CHUNK=4*1024*1024
const SVG='http://www.w3.org/2000/svg'
// Lucide 1.x (ISC), stroke 2, one path each.
const PATHS={
  upload:'M12 3v12M17 8l-5 -5 -5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4',
  download:'M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5 -5',
  refresh:'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5',
  trash:'M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2M10 11v6M14 11v6',
  'arrow-left':'M12 19l-7 -7 7 -7M19 12H5',
  play:'M6 3.8v16.4a.8.8 0 0 0 1.2.7l13.3-8.2a.8.8 0 0 0 0-1.4L7.2 3.1A.8.8 0 0 0 6 3.8z',
  pause:'M6 4h4v16H6zM14 4h4v16h-4z',
  volume:'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728',
  'volume-x':'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM22 9l-6 6M16 9l6 6',
  maximize:'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3',
  'monitor-play':'M10 7.75a.75.75 0 0 1 1.142-.638l3.664 2.249a.75.75 0 0 1 0 1.278l-3.664 2.25a.75.75 0 0 1-1.142-.64zM12 17v4M8 21h8M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2H4a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2z',
  'hard-drive-download':'M12 2v8M16 6l-4 4-4-4M6 14h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2zM6 18h.01M10 18h.01',
  check:'M20 6L9 17l-5 -5',
  minus:'M5 12h14',
  down:'M6 9l6 6 6 -6',
  sort:'M3 16l4 4 4 -4M7 20V4M11 4h10M11 8h7M11 12h4',
  folder:'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
  file:'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5',
  film:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2zM7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4',
  music:'M9 18V5l12-2v13M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M15 16a3 3 0 1 0 6 0a3 3 0 1 0 -6 0',
  scissors:'M3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M8.12 8.12 12 12M20 4 8.12 15.88M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M14.8 14.8 20 20',
  'circle-alert':'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 8L12 12M12 16L12.01 16',
  info:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 16v-4M12 8h.01',
  lock:'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-7a2 2 0 0 1 2 -2zM7 11V7a5 5 0 0 1 10 0v4',
  x:'M18 6 6 18M6 6l12 12',
  search:'M21 21l-4.34-4.34M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0',
  'chevron-right':'M9 18l6-6-6-6',
}
const SOLID=new Set(['play','pause'])
function ic(name,cls=''){
  const s=document.createElementNS(SVG,'svg'), p=document.createElementNS(SVG,'path')
  s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('aria-hidden','true')
  s.setAttribute('class',`ic ml-ic${SOLID.has(name)?' is-solid':''}${cls?' '+cls:''}`)
  p.setAttribute('d',PATHS[name]); s.append(p)
  return s
}
function el(tag,props={},...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v==null || v===false) continue
    if(k==='text') n.textContent=v
    else if(k==='class') n.className=v
    else if(k.startsWith('on') && typeof v==='function') n[k]=v
    else if(k in n && typeof v!=='string') n[k]=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  n.append(...kids.flat(Infinity).filter(k=>k!=null && k!==false && k!==''))
  return n
}
// 1000-based units, one decimal under 10 (contract §3.1).
export function bytes(n){
  if(!Number.isFinite(n) || n<1000) return `${Math.max(0,Math.round(n||0))} B`
  const units=['KB','MB','GB','TB','PB']
  let v=n/1000, i=0
  while((v>=999.5) && i<units.length-1){ v/=1000; i++ }
  return `${v<9.95?v.toFixed(1):Math.round(v)} ${units[i]}`
}
const clock=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
const day=t=>t?new Date(t).toLocaleDateString([],{month:'short',day:'numeric'}):''
function tc(s){
  s=Number.isFinite(s)?Math.max(0,Math.floor(s)):0
  const h=Math.floor(s/3600), m=Math.floor(s%3600/60), x=String(s%60).padStart(2,'0')
  return h?`${h}:${String(m).padStart(2,'0')}:${x}`:`${m}:${x}`
}
// Control and format characters are shown escaped, never interpreted.
const safe=name=>String(name).replace(/[\p{Cc}\p{Cf}]/gu,c=>`\\u{${c.codePointAt(0).toString(16)}}`)
// Middle cut (M7): the tail (_v2.mp4) always shows.
export function cut(name){
  const m=/[_.\-][^_.\-]*\.[^._\-]{1,8}$/u.exec(name)
  const tail=m && m[0].length<=12 && m.index>0 ? m[0] : name.slice(-9)
  if(name.length<=tail.length+2) return [name,'']
  return [name.slice(0,name.length-tail.length),tail]
}
const extOf=name=>{ const i=name.lastIndexOf('.'); return i>0?name.slice(i+1).toLowerCase():'' }
const slateText=name=>{ const e=extOf(name).toUpperCase(); return e && e.length<=4 ? e : 'FILE' }
const pathOf=e=>(e.folder==='/'?'':e.folder)+'/'+e.name
const isClip=e=>/^Soundstage_Clip_/i.test(e.name) || /(^|\/)clips(\/|$)/i.test(e.folder)
function cat(e){
  if(e.kind==='folder') return 'folder'
  if((e.kind==='video' || e.kind==='audio') && isClip(e)) return 'clips'
  if(e.kind==='video') return 'video'
  if(e.kind==='image') return 'images'
  return 'other'
}
const KINDS=[['all','All'],['video','Video'],['clips','Clips'],['images','Images'],['other','Other']]
const SORTS=[['size','Largest first'],['new','Newest first'],['name','Name']]
const KIND_WORD={video:'Video',clips:'Clip',images:'Image',other:'File',folder:'Folder'}
// What the stage may open, by name; the bytes decide in the end.
const VIEW={video:['mp4','m4v','mov','webm','mkv'],image:['png','jpg','jpeg','gif','webp','avif','bmp'],audio:['mp3','m4a','aac','ogg','oga','opus','wav','flac','weba']}
const viewKind=name=>{ const x=extOf(name); return Object.keys(VIEW).find(k=>VIEW[k].includes(x)) ?? null }
// Raster images, audio and video containers by magic bytes. SVG, HTML, PDF,
// programs and anything unknown never render (no markup, no script).
function sniff(b){
  const at=(o,s)=>b.length>=o+s.length && s.every((x,i)=>b[o+i]===x)
  const text=(o,n)=>b.length>=o+n?String.fromCharCode(...b.subarray(o,o+n)):''
  if(at(0,[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) return {kind:'image',type:'image/png'}
  if(at(0,[0xff,0xd8,0xff])) return {kind:'image',type:'image/jpeg'}
  if(text(0,6)==='GIF87a' || text(0,6)==='GIF89a') return {kind:'image',type:'image/gif'}
  if(text(0,4)==='RIFF' && text(8,4)==='WEBP') return {kind:'image',type:'image/webp'}
  if(text(0,2)==='BM' && b.length>=26) return {kind:'image',type:'image/bmp'}
  if(at(0,[0x1a,0x45,0xdf,0xa3])) return {kind:'video',type:'video/webm',container:'webm'}
  if(text(4,4)==='ftyp'){
    const brand=text(8,4)
    if(/^(avif|avis)$/.test(brand)) return {kind:'image',type:'image/avif'}
    if(/^(heic|heix|hevc|mif1|msf1|heim|heis)$/.test(brand)) return null
    return brand==='M4A ' || brand==='M4B ' ? {kind:'audio',type:'audio/mp4'} : {kind:'video',type:'video/mp4',container:'mp4'}
  }
  if(text(0,4)==='OggS') return {kind:'audio',type:'audio/ogg'}
  if(text(0,4)==='RIFF' && text(8,4)==='WAVE') return {kind:'audio',type:'audio/wav'}
  if(text(0,4)==='fLaC') return {kind:'audio',type:'audio/flac'}
  if(text(0,3)==='ID3' || (b[0]===0xff && (b[1]&0xe6)===0xe2)) return {kind:'audio',type:'audio/mpeg'}
  return null
}

// ---- Local facts (contract §3.1): remembered by this PC only, keyed by a
// salted hash. Nothing is written until there is a fact to keep.
const LOCAL='soundstage.media.local.v1'
const hex=u=>[...u].map(b=>b.toString(16).padStart(2,'0')).join('')
function readLocal(){
  try { const v=JSON.parse(localStorage.getItem(LOCAL)); if(v?.v===1 && /^[0-9a-f]{32}$/.test(v.salt) && v.items && typeof v.items==='object') return v } catch { /* start empty */ }
  return {v:1,salt:hex(crypto.getRandomValues(new Uint8Array(16))),items:{}}
}
let local=null
async function factKey(server,e){
  local??=readLocal()
  const data=new TextEncoder().encode([local.salt,server,e.channel,pathOf(e),e.size,e.modified ?? ''].join('\n'))
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',data))).slice(0,32)
}
function remember(key,patch){
  if(!key) return
  local??=readLocal()
  local.items[key]={...local.items[key],...patch,t:Date.now()}
  const keys=Object.keys(local.items).sort((a,b)=>local.items[b].t-local.items[a].t)
  for(const k of keys.slice(2000)) delete local.items[k]
  for(const k of keys.slice(200)) if(local.items[k]) delete local.items[k].thumb
  for(let tries=0;tries<3;tries++){
    try { localStorage.setItem(LOCAL,JSON.stringify(local)); return } catch { for(const k of keys.slice(50*(2-tries))) if(local.items[k]) delete local.items[k].thumb }
  }
}

// ---- Lazy media engine (vendored mediabunny + @hevcjs), loaded on first use.
let engine=null
function media(){
  return engine??=(async()=>{
    // Workers come from the app's own files so worker-src 'self' holds.
    globalThis[Symbol.for('mediabunny:workerUrl')]=new URL('./vendor/mediabunny/mediabunny.worker.js',import.meta.url).href
    return await import('./vendor/mediabunny/mediabunny.min.mjs')
  })()
}
let hevc=null
// Registered only when this PC cannot decode the HEVC track natively.
async function hevcDecoder(){
  return hevc??=(async()=>{
    const {registerHevcDecoder}=await import('./vendor/hevcjs/index.js')
    await registerHevcDecoder({workerUrl:new URL('./vendor/hevcjs/decode-worker.js',import.meta.url).href})
    return true
  })().catch(err=>{ hevc=null; throw err })
}

// A canvas + Web Audio player over a mediabunny input (used where the
// <video> element cannot decode, e.g. H.265 on Linux through @hevcjs).
// Track facts through the async getters (sync ones throw while unknown).
const fact=async(o,prop,fn)=>typeof o?.[fn]==='function'?await o[fn]():o?.[prop]
async function canvasPlayer(MB,input,vt,at,canvas){
  const duration=await input.computeDuration()
  const width=await fact(vt,'displayWidth','getDisplayWidth'), height=await fact(vt,'displayHeight','getDisplayHeight')
  canvas.width=width; canvas.height=height
  const g=canvas.getContext('2d')
  const sink=new MB.CanvasSink(vt,{poolSize:2})
  const audio=at && await at.canDecode().catch(()=>false) ? new MB.AudioBufferSink(at) : null
  const ctx=new AudioContext(), gain=ctx.createGain()
  gain.connect(ctx.destination)
  if(output.chosen?.id && ctx.setSinkId) ctx.setSinkId(output.chosen.id).catch(()=>{})
  let playing=false, ctxStart=0, mediaStart=0, pausedAt=0, gen=0, next=null, frames=null, raf=0, drawn=0, destroyed=false
  const nodes=new Set(), listeners={}
  const emit=(type)=>listeners[type]?.forEach(fn=>fn())
  const now=()=>playing?Math.min(duration,ctx.currentTime-ctxStart+mediaStart):pausedAt
  const draw=f=>{ g.drawImage(f.canvas,0,0); drawn++; if(drawn===1) emit('loadeddata') }
  // After destroy() the input is disposed: pending reads end quietly.
  const quiet=p=>Promise.resolve(p).catch(()=>{})
  async function startVideo(t,my){
    await quiet(frames?.return?.())
    if(destroyed) return
    frames=sink.canvases(t)
    const first=(await frames.next()).value
    if(my!==gen) return
    if(first) draw(first)
    const second=(await frames.next()).value
    if(my!==gen) return
    next=second ?? null
  }
  async function advance(my){
    for(;;){
      const f=(await frames.next()).value
      if(my!==gen) return
      if(!f){ next=null; return }
      if(f.timestamp<=now()){ draw(f); continue }
      next=f; return
    }
  }
  async function runAudio(t,my){
    if(!audio) return
    for await (const {buffer,timestamp} of audio.buffers(t)){
      if(my!==gen || !playing) break
      const node=ctx.createBufferSource()
      node.buffer=buffer; node.connect(gain)
      const when=ctxStart+timestamp-mediaStart
      if(when>=ctx.currentTime) node.start(when); else node.start(ctx.currentTime,ctx.currentTime-when)
      nodes.add(node); node.onended=()=>nodes.delete(node)
      while(timestamp-now()>=1 && my===gen && playing) await new Promise(r=>setTimeout(r,100))
    }
  }
  function tick(){
    raf=0
    if(!playing) return
    if(next && next.timestamp<=now()){ draw(next); next=null; void quiet(advance(gen)) }
    emit('timeupdate')
    if(now()>=duration){ stop(); pausedAt=duration; emit('pause'); emit('ended'); return }
    raf=requestAnimationFrame(tick)
  }
  function stop(){
    if(!playing) return
    pausedAt=now(); playing=false; gen++
    for(const n of nodes) { try { n.stop() } catch { /* ended */ } }
    nodes.clear(); cancelAnimationFrame(raf); raf=0
  }
  const player={
    element:canvas, width, height, duration, hasAudio:!!audio,
    get currentTime(){ return now() },
    get paused(){ return !playing },
    buffered:()=>duration,
    on(type,fn){ (listeners[type]??=new Set()).add(fn) },
    async play(){
      if(playing || destroyed) return
      if(pausedAt>=duration-0.01) pausedAt=0
      await ctx.resume()
      const my=++gen
      mediaStart=pausedAt; ctxStart=ctx.currentTime; playing=true
      emit('play')
      await quiet(startVideo(mediaStart,my))
      void quiet(runAudio(mediaStart,my))
      if(my===gen && !raf) raf=requestAnimationFrame(tick)
    },
    pause(){ if(!playing) return; stop(); emit('pause'); emit('timeupdate') },
    async seek(t){
      const was=playing
      stop()
      pausedAt=Math.max(0,Math.min(duration,t))
      const my=++gen
      await quiet(startVideo(pausedAt,my))
      emit('timeupdate')
      if(was && my===gen) await player.play()
    },
    set volume(v){ gain.gain.value=v },
    destroy(){ destroyed=true; stop(); gen++; void quiet(frames?.return?.()); void ctx.close().catch(()=>{}); input.dispose?.() },
  }
  await startVideo(0,++gen)
  return player
}
// The same surface over a native <video>/<audio>.
function nativePlayer(node){
  const listeners={}
  const player={
    element:node,
    get width(){ return node.videoWidth }, get height(){ return node.videoHeight },
    get duration(){ return Number.isFinite(node.duration)?node.duration:0 },
    get currentTime(){ return node.currentTime },
    get paused(){ return node.paused },
    buffered(){ const b=node.buffered; return b.length?b.end(b.length-1):0 },
    on(type,fn){ node.addEventListener(type,fn); (listeners[type]??=new Set()).add(fn) },
    play(){ return node.play().catch(()=>{}) },
    pause(){ node.pause() },
    seek(t){ node.currentTime=Math.max(0,Math.min(player.duration||0,t)) },
    set volume(v){ node.volume=v },
    destroy(){ node.pause(); for(const [t,set] of Object.entries(listeners)) for(const fn of set) node.removeEventListener(t,fn); node.removeAttribute('src'); node.load() },
  }
  if(output.chosen?.id && node.setSinkId) node.setSinkId(output.chosen.id).catch(()=>{})
  return player
}

export function createMediaLibrary({api,warn,layout,server,people,channels,room=()=>here?.id}){
  const $=id=>document.getElementById(id)
  const column=$('sideFiles'), stage=$('mlStage'), chat=$('conversation'), hint=$('fileDropHint')
  const ask=(op,arg)=>api.mediaLibrary(op,arg).then(r=>r && typeof r==='object'?r:{error:'File request failed. Try again.'},()=>({error:'File request failed. Try again.'}))
  // ---- state
  let scope=null, here=null, serverName='', visible=false, shown=false, gen=0
  let viewing=null, list=null, status='idle', scanError='', wrong=false, stale=false, relisted=false, scanGen=0
  let kind='all', sort='size'
  // Folder navigation over the loaded listing (no extra requests): at is the
  // opened folder {channel, path} ('/' = a channel's top in Every channel),
  // null = everything listed. query filters names/paths under it.
  let at=null, query=''
  let selected=new Set(), anchor=null, focusKey=null
  let busy=null, result=null, refused=new Map(), noted=new Set(), deleting=new Set()
  let drop=null, pending=null, transfer=null, uploading=false, footMsg=null
  let facts=new Map()     // entry key -> {local fact}
  let keys=new Map()      // ref -> fact key
  const say=el('div',{class:'ml-sr',role:'status','aria-live':'polite'})

  // ---- column skeleton: the right column's head (shell-nav-ux-027 §3.4):
  // Files, the channel it lists, Upload, ×. The top bar's panel switch is
  // the only switcher between Chat, People, Files and Sounds.
  const titleEl=el('h2',{id:'mlTitle',text:'Files'}), ctxEl=el('small',{id:'mlContext'})
  const uploadBtn=el('button',{type:'button',class:'oa-icbtn',id:'mlUpload','aria-label':'Upload a file',title:'Upload a file'},ic('upload'))
  uploadBtn.onclick=()=>upload()
  // The button says where the file goes; who can read it stands under it.
  const upLabel=el('span',{class:'ml-updest__lbl'}), upWho=el('span',{class:'oa-hint ml-updest__who'})
  uploadBtn.className='oa-btn oa-btn--sm'; uploadBtn.removeAttribute('title'); uploadBtn.append(upLabel)
  const newBtn=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'mlNew',onclick:()=>newFolder(dest())},icon('folderPlus'),'New folder')
  const upRow=el('div',{class:'ml-updest'},el('div',{class:'fx-actions'},uploadBtn,newBtn),upWho)
  column.setAttribute('aria-labelledby','mlTitle')
  column.classList.add('chat','ml')
  const closeBtn=el('button',{type:'button',class:'oa-icbtn sideClose',id:'mlClose','aria-label':'Close files',title:'Close files (Esc)'},ic('x','icon'))
  closeBtn.onclick=()=>layout.close?.()
  const head=el('div',{class:'hd sn-colhd'},titleEl,ctxEl,closeBtn)
  const dropCard=el('form',{class:'ml-drop',hidden:true,'aria-labelledby':'mlDropTitle'})
  const askCard=el('form',{class:'ml-drop ml-pw-ask',hidden:true,autocomplete:'off'})
  // Space block
  const total=el('span',{class:'ml-total',id:'mlTotal'})
  const whereBtn=el('button',{type:'button',class:'ml-wherebtn','aria-haspopup':'menu'},el('span'),ic('down'))
  const whereCount=el('span',{class:'ml-wcount'})
  const where=el('span',{class:'ml-space__where'},el('span',{text:'in'}),whereBtn,whereCount)
  const refresh=el('button',{type:'button',class:'oa-icbtn',id:'mlRefresh','aria-label':'List again',title:'List again'},ic('refresh'))
  refresh.onclick=()=>scan()
  const meter=el('div',{class:'ml-meter',id:'mlMeter',role:'img'})
  const legend=el('div',{class:'ml-legend'})
  const asof=el('div',{class:'ml-asof',id:'mlAsOf'})
  const space=el('div',{class:'ml-space'},el('div',{class:'ml-space__top'},total,where,el('div',{class:'ml-tools'},refresh)),meter,legend,asof)
  const note=el('div',{class:'oa-note',hidden:true,role:'note'})
  // Filter + select row
  const seg=el('span',{class:'oa-seg',id:'mlKind',role:'radiogroup','aria-label':'Kind of file'})
  const segs=KINDS.map(([k,label])=>{
    const b=el('span',{role:'radio',tabIndex:k===kind?0:-1,'aria-checked':String(k===kind),text:label,'data-kind':k})
    b.onclick=()=>{ setKind(k); b.focus() }
    seg.append(b)
    return b
  })
  seg.onkeydown=e=>{
    const i=KINDS.findIndex(([k])=>k===kind), n={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:KINDS.length-1}[e.key]
    if(n===undefined) return
    e.preventDefault(); const k=KINDS[(n+KINDS.length)%KINDS.length][0]; setKind(k); segs.find(s=>s.dataset.kind===k).focus()
  }
  const selAll=el('span',{class:'oa-check is-off',id:'mlSelectAll',role:'checkbox','aria-checked':'false',tabIndex:0,'aria-label':'Select all shown'})
  selAll.onclick=()=>toggleAll()
  selAll.onkeydown=e=>{ if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); toggleAll() } }
  const count=el('span',{id:'mlCount'})
  const sortBtn=el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',id:'mlSort','aria-haspopup':'menu'})
  // Where you are (an opened folder) and a filter over what was listed.
  const upBtn=el('button',{type:'button',class:'oa-icbtn ml-up',id:'mlUp'},ic('arrow-left'))
  upBtn.onclick=()=>up()
  const trail=el('ol',{class:'ml-trail'})
  // A div, not <nav>: the app styles every nav as its rail (style.css, desktop.css).
  const crumbs=el('div',{class:'ml-crumbs',id:'mlCrumbs',role:'navigation','aria-label':'Folder',hidden:true},upBtn,trail)
  const findInput=el('input',{type:'text',id:'mlFind',maxLength:120,autocomplete:'off',spellcheck:false,placeholder:'Filter by name or folder','aria-label':'Filter listed files by name or folder','aria-controls':'mlList'})
  const findClear=el('button',{type:'button',class:'oa-icbtn',id:'mlFindClear','aria-label':'Clear filter',title:'Clear filter',hidden:true},ic('x'))
  const find=el('span',{class:'oa-input ml-find'},ic('search'),findInput,findClear)
  findInput.oninput=()=>setQuery(findInput.value)
  findClear.onclick=()=>{ setQuery(''); findInput.focus() }
  findInput.onkeydown=e=>{
    if(e.key==='Escape' && findInput.value){ e.preventDefault(); e.stopPropagation(); setQuery('') }
    else if(e.key==='ArrowDown' || e.key==='Enter'){ const first=visibleEntries()[0]; if(first){ e.preventDefault(); focusRow(first.ref) } }
  }
  const filter=el('div',{class:'ml-filter'},crumbs,find,seg,el('div',{class:'ml-selrow'},selAll,count,sortBtn))
  const listEl=el('div',{class:'ml-list',id:'mlList',role:'listbox','aria-multiselectable':'true',tabIndex:0})
  const stateEl=el('div',{class:'ml-state',hidden:true})
  const foot=el('div',{class:'ml-foot',id:'mlFoot',hidden:true})
  const resultEl=el('div',{class:'ml-result',id:'mlResult',hidden:true})
  const stopped=new Map(), cards=el('div',{class:'fx-transfers',hidden:true,'aria-label':'Transfers'})
  let saving=null, interrupted=null
  const tools=el('div',{class:'ml-browse-tools'},dropCard,askCard,upRow,space,note,filter)
  column.replaceChildren(head,tools,listEl,stateEl,foot,resultEl,cards,say)


  // ---- menus (popover, positioned under their button)
  let menuEl=null
  function menu(from,items,choose){
    menuEl?.hidePopover?.(); menuEl?.remove()
    const m=menuEl=el('div',{class:'ml-menu',popover:'auto',role:'menu'})
    for(const it of items){
      if(it==='-'){ m.append(el('hr')); continue }
      const b=el('button',{type:'button',role:'menuitemradio','aria-checked':String(!!it.on)},ic('check'),el('span',{text:it.label}),it.icon?ic(it.icon):null)
      b.onclick=()=>{ m.hidePopover(); choose(it.value); from.focus() }
      m.append(b)
    }
    m.onkeydown=e=>{
      const all=[...m.querySelectorAll('button')], i=all.indexOf(document.activeElement)
      const n={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:all.length-1}[e.key]
      if(n===undefined) return
      e.preventDefault(); all[(n+all.length)%all.length]?.focus()
    }
    m.ontoggle=e=>{ if(e.newState==='closed'){ m.remove(); if(menuEl===m) menuEl=null } }
    document.body.append(m)
    m.showPopover()
    const r=from.getBoundingClientRect(), w=m.offsetWidth, h=m.offsetHeight
    m.style.left=`${Math.max(8,Math.min(innerWidth-w-8,r.right-w))}px`
    m.style.top=`${r.bottom+4+h>innerHeight-8?Math.max(8,r.top-4-h):r.bottom+4}px`
    ;(m.querySelector('[aria-checked=true]') ?? m.querySelector('button'))?.focus()
  }
  sortBtn.onclick=()=>menu(sortBtn,SORTS.map(([v,label])=>({value:v,label,on:v===sort})),v=>{ sort=v; render() })
  whereBtn.onclick=()=>{
    const chs=channels()
    menu(whereBtn,[...chs.map(c=>({value:c.id,label:'\u2003'.repeat(Math.min(c.depth||0,6))+c.name+(c.id===here?.id?' (you are here)':''),on:viewing===c.id,icon:c.locked?'lock':null})),'-',{value:'all',label:'Every channel',on:viewing==='all'}],v=>{ if(v!==viewing){ viewing=v; at=null; list=null; selected.clear(); result=null; status='idle'; void scan() } })
  }

  // ---- derived views
  const entries=()=>list?.entries ?? []
  const fileEntries=()=>entries().filter(e=>e.kind!=='folder')
  const matches=e=>kind==='all' || (kind==='other' ? ['other','folder'].includes(cat(e)) : cat(e)===kind)
  // ---- folders: everything listed under the opened folder, by path
  const under=e=>!at || (e.channel===at.channel && (at.path==='/' || pathOf(e).startsWith(at.path+'/')))
  // A row's folder relative to the opened one ('' = right here).
  function relFolder(e){
    const base=at && at.channel===e.channel ? at.path : '/'
    if(e.folder===base) return ''
    return base==='/' ? e.folder.slice(1) : e.folder.slice(base.length+1)
  }
  const fold=s=>String(s).normalize('NFKC').toLocaleLowerCase()
  const named=e=>{ const q=fold(query.trim()); if(!q) return true; const r=relFolder(e); return fold(r?`${r}/${e.name}`:e.name).includes(q) }
  // A folder holding a folder the listing stopped at (depth limit): its
  // counts are a floor, not a total.
  const deeper=f=>entries().some(x=>x.kind==='folder' && x.partial && x.channel===f.channel && pathOf(x).startsWith(pathOf(f)+'/'))
  const folderAt=()=>at && at.path!=='/' ? entries().find(e=>e.kind==='folder' && e.channel===at.channel && pathOf(e)===at.path) : null
  const atName=()=>!at ? placeName() : at.path==='/' ? channelLabel(at.channel) : safe(at.path.slice(at.path.lastIndexOf('/')+1))
  const channelLabel=id=>list?.channels?.find(c=>c.id===id)?.name || channels().find(c=>c.id===id)?.name || 'channel'
  // Channels this listing could not include, in words (never "no files").
  function notListed(){
    const out=[]
    for(const c of list?.channels ?? []){
      if(c.status==='locked') out.push(`${c.name} needs a password`)
      else if(c.status==='hidden') out.push(`you can’t see files in ${c.name}`)
      else if(c.status==='error') out.push(`${c.name} didn’t load`)
      else if(c.status==='skipped') out.push(`${c.name} wasn’t listed (too many files)`)
    }
    return out
  }
  // The opened folder may be gone after a re-list or a delete: climb to what
  // still exists (the folder's own row is the proof it was listed).
  function settleAt(){
    if(!at) return
    if(!list || (viewing!=='all' && at.channel!==viewing) || !list.channels?.some(c=>c.id===at.channel)){ at=null; return }
    while(at.path!=='/' && !folderAt()){ const p=at.path.slice(0,at.path.lastIndexOf('/')) || '/'; at={channel:at.channel,path:p} }
    if(at.path==='/' && viewing!=='all') at=null
  }
  function openFolder(e){
    if(e?.kind!=='folder') return
    at={channel:e.channel,path:pathOf(e)}
    focusKey=null
    render()
    const first=visibleEntries()[0]
    if(first) focusRow(first.ref); else listEl.focus({preventScroll:true})
    say.textContent=`Opened ${safe(e.name)}. ${visibleEntries().length} ${visibleEntries().length===1?'item':'items'}.`
  }
  // To a crumb: null (everything), a channel's top, or a parent folder.
  function goTo(target){
    const from=at
    at=target
    render()
    // Focus the folder you came out of, as a file manager does.
    const back=from && entries().find(e=>e.kind==='folder' && e.channel===from.channel && (pathOf(e)===from.path || from.path.startsWith(pathOf(e)+'/')) && under(e) && relFolder(e)==='')
    if(back && visibleEntries().includes(back)) focusRow(back.ref); else listEl.focus({preventScroll:true})
    say.textContent=`Showing ${atName()}.`
  }
  function up(){
    if(!at) return false
    const p=at.path==='/' ? null : at.path.slice(0,at.path.lastIndexOf('/')) || '/'
    goTo(p===null || (p==='/' && viewing!=='all') ? null : {channel:at.channel,path:p})
    return true
  }
  function setQuery(q){
    query=q
    if(findInput.value!==q) findInput.value=q
    focusKey=null
    render()
  }
  function visibleEntries(){
    const out=entries().filter(e=>under(e) && matches(e) && named(e))
    const by={size:(a,b)=>b.size-a.size || a.name.localeCompare(b.name),new:(a,b)=>(b.modified||0)-(a.modified||0) || a.name.localeCompare(b.name),name:(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}) || a.channel.localeCompare(b.channel)}[sort]
    // Soundstage pins (/.soundstage) always last, whatever the sort.
    return out.sort((a,b)=>(!!a.reserved-!!b.reserved) || by(a,b))
  }
  const idOf=e=>`${e.channel}|${pathOf(e)}|${e.size}|${e.modified ?? ''}`
  const byRef=ref=>entries().find(e=>e.ref===ref)
  const placeName=()=>viewing==='all' ? 'every channel' : channels().find(c=>c.id===viewing)?.name || list?.channels?.[0]?.name || here?.name || 'this channel'
  // A folder takes its contents with it: never send (or count) both.
  function deletion(refs){
    // Soundstage pins (/.soundstage, marked reserved by main) never go with other files.
    const chosen=refs.map(byRef).filter(e=>e && !e.reserved)
    const folders=chosen.filter(e=>e.kind==='folder')
    return chosen.filter(e=>!folders.some(f=>f!==e && f.channel===e.channel && pathOf(e).startsWith(pathOf(f)+'/')))
  }
  const sizeOf=items=>items.reduce((n,e)=>n+e.size,0)
  const childrenOf=f=>entries().filter(e=>e.channel===f.channel && e.kind!=='folder' && pathOf(e).startsWith(pathOf(f)+'/'))

  // ---- render
  function render(){
    if(!column) return
    settleAt()
    renderSpace(); renderFilter(); renderList(); renderFoot()
  }
  // Breadcrumb: Channel (or Every channel › Channel) › folder › … ; the last
  // one is where you are, the others go back there.
  function renderCrumbs(){
    crumbs.hidden=!at
    if(!at){ trail.replaceChildren(); return }
    const steps=[[viewing==='all'?'Every channel':placeName(),null]]
    if(viewing==='all') steps.push([channelLabel(at.channel),{channel:at.channel,path:'/'}])
    if(at.path!=='/'){
      const parts=at.path.slice(1).split('/')
      parts.forEach((p,i)=>steps.push([safe(p),{channel:at.channel,path:'/'+parts.slice(0,i+1).join('/')}]))
    }
    const last=steps.length-1
    trail.replaceChildren(...steps.map(([label,target],i)=>el('li',{},
      i===last ? el('span',{class:'ml-crumb','aria-current':'location',title:label,text:label})
        : el('button',{type:'button',class:'ml-crumb',title:`Back to ${label}`,text:label,onclick:()=>goTo(target)}))))
    const parent=steps[last-1]?.[0] ?? ''
    upBtn.title=upBtn.ariaLabel=`Back to ${parent}`
  }
  function renderSpace(){
    const files=fileEntries(), sum=sizeOf(files), name=placeName()
    whereBtn.firstChild.textContent=viewing==='all'?'every channel':name
    whereBtn.setAttribute('aria-label',`Channel: ${viewing==='all'?'every channel':name}. Choose another channel`)
    // A channel that could not be listed has no total: never claim "0 B".
    const listing=status==='listing', unknown=['locked','hidden','error'].includes(status) && viewing!=='all'
    total.textContent=listing||!list?'0 B':unknown?'–':bytes(sum)
    total.classList.toggle('is-pending',listing||!list||unknown)
    whereCount.textContent=list && !listing && !unknown ? `, ${files.length} file${files.length===1?'':'s'}` : ''
    const parts={video:0,clips:0,images:0,other:0}
    for(const e of files) parts[cat(e)]+=e.size
    const labels=[['video','Video','ml-k1'],['clips','Clips','ml-k2'],['images','Images','ml-k3'],['other','Other','ml-k4']]
    meter.replaceChildren(...labels.filter(([k])=>parts[k]>0).map(([k,,c])=>{ const i=el('i',{class:c}); i.style.flex=String(parts[k]/Math.max(1,sum)); return i }))
    meter.setAttribute('aria-label',labels.map(([k,l])=>`${l} ${bytes(parts[k])}`).join(', '))
    meter.hidden=!list || listing || !sum
    legend.replaceChildren(...labels.map(([k,l,c])=>el('span',{},el('i',{class:c}),l+' ',el('b',{text:bytes(parts[k])}))))
    legend.hidden=!list || listing || unknown
    const quota=list?.quota?.mb>0 ? ` The server’s storage limit is ${bytes(list.quota.mb*1e6)}.` : ''
    if(listing) asof.replaceChildren(el('span',{class:'ml-listing'},`Listing files in ${name}. Nothing is downloaded.`))
    else if(unknown) asof.textContent=''
    else if(list) asof.textContent=`${relisted?`As of ${clock(list.at)}, listed again after your delete.`:`As of ${clock(list.at)}.`}${stale?' Press List again to check the server.':''} Counts files you can see; TeamSpeak doesn’t report disk use.${quota}`
    else asof.textContent=''
    refresh.title=refresh.ariaLabel=list?`Listed at ${clock(list.at)}. List again`:'List files'
    refresh.disabled=!!busy
    whereBtn.disabled=busy==='delete' || busy==='move'
    paintUpload()
  }
  // ---- where an upload goes: the folder open here, or the top of the
  // channel shown ("Every channel": the one you are in). One rule for the
  // button, the picker, the empty list and a drop on this column.
  const RESERVED='/.soundstage'
  function dest(){
    const channel=at?.channel ?? (viewing==='all' ? here?.id : viewing ?? here?.id)
    return channel ? {channel,folder:at?.path ?? '/'} : null
  }
  const top=()=>here ? {channel:here.id,folder:'/'} : null
  const roomName=to=>channels().find(c=>c.id===to?.channel)?.name || (to?.channel===here?.id && here?.name) || 'channel'
  const destText=to=>to ? `#${roomName(to)}${to.folder==='/'?'':' / '+to.folder.slice(1).split('/').map(safe).join(' / ')}` : 'a channel'
  const audience=to=>`Anyone who can read #${roomName(to)}’s files`
  const reserved=to=>to?.folder===RESERVED || !!to?.folder.startsWith(RESERVED+'/')
  const leaf=to=>to?.folder && to.folder!=='/' ? safe(to.folder.split('/').pop()) : roomName(to)
  function paintUpload(){
    const to=dest(), own=reserved(to), text=own?'Can’t upload here':`Upload to ${leaf(to)}`
    newBtn.disabled=!scope || !to || own || !!busy || status==='locked'
    newBtn.title=`New folder in ${destText(to)}`
    if(upLabel.textContent!==text) upLabel.textContent=text
    uploadBtn.title=own?text:`Upload to ${destText(to)}`; uploadBtn.setAttribute('aria-label',uploadBtn.title)
    upWho.textContent=own?'Soundstage keeps its shared lists in this folder.':to?`Visible to anyone who can read #${roomName(to)}’s files.`:''
    uploadBtn.disabled=!scope || !to || own || !!transfer || !!drop || uploading
  }
  function renderFilter(){
    for(const s of segs){ const on=s.dataset.kind===kind; s.setAttribute('aria-checked',String(on)); s.tabIndex=on?0:-1 }
    const shownList=visibleEntries(), n=shownList.filter(e=>selected.has(e.ref)).length
    const all=shownList.length>0 && n===shownList.length
    selAll.setAttribute('aria-checked',all?'true':n?'mixed':'false')
    selAll.className='oa-check'+(n?'':' is-off')
    selAll.replaceChildren(...(n?[ic(all?'check':'minus')]:[]))
    const q=query.trim()
    count.textContent=selected.size?`${selected.size} of ${entries().length} selected`:q?`${shownList.length} ${shownList.length===1?'match':'matches'}`:`${shownList.length} ${shownList.length===1?'item':'items'}`
    findClear.hidden=!query
    find.classList.toggle('is-on',!!q)
    renderCrumbs()
    sortBtn.replaceChildren(ic('sort'),SORTS.find(([v])=>v===sort)[1],ic('down'))
    sortBtn.setAttribute('aria-label',`Sort: ${SORTS.find(([v])=>v===sort)[1]}`)
    filter.hidden=!list || ['locked','hidden','error','idle'].includes(status) || (status==='empty' && !entries().length)
  }
  function metaFor(e){
    if(deleting.has(e.ref)) return [null,'Deleting',false]
    const bad=refused.get(idOf(e))
    if(bad) return ['circle-alert',bad,false]
    const fact=facts.get(e.ref)
    if(viewer.id===idOf(e) && viewer.open) return ['monitor-play',`Playing on the stage${viewer.duration?`, ${tc(viewer.duration)}`:''}`,true]
    if(fact?.on==='uploaded') return ['upload',`Uploaded from this PC${fact.dur?`, ${tc(fact.dur)}`:''}`,true]
    if(fact?.on==='saved' || fact?.on==='played') return ['hard-drive-download',`${fact.on==='saved'?'Saved on this PC':'Played on this PC'}${fact.w?`, ${fact.dur?tc(fact.dur):`${fact.w}×${fact.h}`}`:''}`,true]
    const where_=viewing==='all'?`, in ${e.channelName}`:''
    const rel=relFolder(e), folder=rel?`, in ${safe(rel)}`:''
    if(e.kind==='folder') return [null,`Folder, ${e.partial?'contents not listed':`${e.files} file${e.files===1?'':'s'}${deeper(e)?' or more':''}`}${folder}${where_}`,false]
    return [null,`${KIND_WORD[cat(e)]}${e.modified?`, ${day(e.modified)}`:''}${folder}${where_}`,false]
  }
  // Only a main-owned ticket for this exact server leaf gives a total.
  function ownPartial(e){
    if(e.incomplete) return [...stopped.values()].find(p=>!p.mismatch && !p.unverified && p.have===e.size && p.channel===e.channel && p.folder===e.folder && p.leaf===e.name)
  }
  function row(e){
    const on=selected.has(e.ref), [h,t]=cut(safe(e.incomplete || e.name)), fact=facts.get(e.ref)
    const check=e.reserved ? el('span',{class:'ml-held','aria-hidden':'true'},ic('lock')) : el('span',{class:'oa-check'+(on?'':' is-off'),'aria-hidden':'true'},on?ic('check'):null)
    const incomplete=e.incomplete || fact?.stoppedAt>e.size
    const slate=incomplete ? el('span',{class:'ml-slate is-part'},icon('fileWarning')) : fact?.thumb ? el('span',{class:'ml-thumb'},el('img',{src:fact.thumb,alt:''})) : e.kind==='folder' ? el('span',{class:'ml-slate is-dir'},ic('folder')) : el('span',{class:'ml-slate',text:slateText(e.name)})
    const own=incomplete && ownPartial(e), total=e.incomplete ? own?.size : fact?.stoppedAt
    const [mi,mt,isLocal]=incomplete ? [null,`Incomplete · ${bytes(own?.have ?? e.size)} ${total?`of ${bytes(total)}`:'so far'}`,false] : e.reserved ? [null,'Soundstage pins · change them in the pins menu',false] : metaFor(e)
    const meta=el('span',{class:'ml-meta'},mi?ic(mi):null,el('span',{class:isLocal?'ml-local':null,text:mt}))
    if(isLocal) meta.title='Remembered by this PC only. The server doesn’t record who uploaded a file, so other PCs won’t show this.'
    const n=el('div',{class:'ml-row',role:'option',id:'mlRow-'+e.ref,'data-ref':e.ref,'aria-selected':String(on),tabIndex:-1,
      'aria-label':incomplete?`${safe(e.incomplete || e.name)}, ${mt}`:`${safe(e.name)}, ${e.partial && !e.size?'size not listed':bytes(e.size)}, ${mt}`},
      check,slate,el('span',{class:'ml-name'},el('b',{title:safe(e.name)},el('span',{class:'ml-fn-h',text:h}),t?el('span',{class:'ml-fn-t',text:t}):null),meta),
      // A folder the listing never opened has no known size (never "0 B").
      incomplete ? null : e.partial && !e.size ? el('span',{class:'ml-size is-unknown',text:'–',title:'Not listed'}) : el('span',{class:'ml-size',text:bytes(e.size)}))
    if(viewer.open && viewer.id===idOf(e)) n.setAttribute('aria-current','true')
    if(deleting.has(e.ref)){ n.setAttribute('aria-busy','true'); n.append(el('div',{class:'oa-load'},el('i'))) }
    if(refused.has(idOf(e))) n.setAttribute('aria-invalid','true')
    return n
  }
  function emptyState(){
    const name=placeName()
    if(status==='idle') return el('div',{class:'oa-empty'},el('h3',{text:`List the files in ${name}`}),el('p',{text:'Listing shows names and sizes only. Nothing is downloaded until you open or save a file.'}),
      el('button',{type:'button',class:'oa-btn oa-btn--primary',onclick:()=>scan()},ic('refresh'),'List files'))
    if(status==='listing') return null
    if(status==='locked'){
      const input=el('input',{type:'password',maxLength:256,autocomplete:'off',spellcheck:false,'aria-label':`Password for ${name}`,placeholder:'Channel password'})
      const form=el('form',{class:'ml-pw',autocomplete:'off'},el('span',{class:'oa-input'},input),el('button',{class:'oa-btn oa-btn--primary',type:'submit'},'List files'))
      const err=wrong && failure({error:'That password didn’t work. Try again.',detail:scanError?.detail})
      form.onsubmit=e=>{ e.preventDefault(); const pw=input.value; input.value=''; if(pw) void unlock(viewing,pw) }
      queueMicrotask(()=>{ if(shown && input.isConnected) input.focus() })
      return el('div',{class:'oa-empty'},el('h3',{text:`${name}’s files need the channel password`}),form,err,el('p',{class:'oa-hint',text:'Kept in memory until you leave the server and used only for files. Soundstage never saves it.'}))
    }
    if(status==='hidden') return failure({error:`You can’t see files in ${name}.`,detail:scanError?.detail})
    if(status==='error') return el('div',{class:'oa-empty'},el('h3',{text:'The list didn’t load'}),failure(scanError),el('button',{type:'button',class:'oa-btn',onclick:()=>scan()},ic('refresh'),'List again'))
    if(status==='empty'){
      const others=viewing==='all' ? notListed() : []
      return el('div',{class:'oa-empty'},el('h3',{text:viewing==='all'?(others.length?'No files in the channels you can list':'No files on this server yet'):`No files in ${name} yet`}),
        el('p',{text:'Files shared in this channel show up here. Drop a file here, or upload one.'}),
        others.length>0 && el('p',{class:'oa-hint',id:'mlNotListed',text:`Not listed: ${others.join('; ')}.`}),
        dest() && el('button',{type:'button',class:'oa-btn oa-btn--primary ml-upempty',title:`Upload to ${destText(dest())}`,onclick:()=>upload()},ic('upload'),el('span',{text:`Upload to ${destText(dest())}`})),
        el('p',{class:'oa-hint',text:'Uploading needs permission on this server.'}))
    }
    return null
  }
  function renderList(){
    const empty=emptyState()
    const lockedOthers=viewing==='all' && list?.channels?.filter(c=>c.status==='locked') || []
    stateEl.hidden=!empty
    stateEl.replaceChildren(...(empty?[empty]:[]))
    listEl.hidden=!!empty || status==='listing' && !list
    const items=visibleEntries()
    listEl.setAttribute('aria-label',`Files in ${at?atName():placeName()}${query.trim()?', filtered':''}, ${SORTS.find(([v])=>v===sort)[1].toLowerCase()}`)
    const keep=document.activeElement?.closest?.('.ml-row')?.dataset.ref
    listEl.replaceChildren(...items.map(row))
    if(lockedOthers.length && !at) listEl.prepend(el('div',{class:'oa-hint ml-locked',role:'note',text:`${lockedOthers.map(c=>c.name).join(', ')} need${lockedOthers.length===1?'s':''} a password. Choose ${lockedOthers.length===1?'it':'one'} in the channel menu to list it.`}))
    if(viewing==='all' && !at && list) for(const ch of list.channels){
      if(ch.status==='hidden' || ch.status==='error') (empty || listEl).prepend(failure({error:ch.error || 'You can’t see files in this room.',detail:ch.detail},ch.name))
    }
    if(!items.find(e=>e.ref===focusKey)) focusKey=items[0]?.ref ?? null
    const f=focusKey && $('mlRow-'+focusKey)
    if(f){ f.tabIndex=0; listEl.tabIndex=-1 } else listEl.tabIndex=0
    if(keep && keep===focusKey) f?.focus({preventScroll:true})
    if(!items.length && list && status==='ok') listEl.replaceChildren(el('div',{class:'ml-state',id:'mlNone'},...nothingHere()))
  }
  // An empty list inside a loaded listing says which of these it is: no
  // name matches, nothing of this kind, an empty folder, or a folder the
  // listing never opened. Search covers only what was listed.
  function nothingHere(){
    const q=query.trim(), kindWord=KINDS.find(([k])=>k===kind)[1], where_=at?atName():placeName()
    const f=folderAt()
    const limits=[]
    if(f?.partial) limits.push(`${safe(f.name)} is deeper than Soundstage lists (${list.limits?.maxDepth ?? 4} folder levels), so its contents weren’t listed.`)
    else if(at ? entries().some(x=>x.kind==='folder' && x.partial && under(x)) : entries().some(x=>x.kind==='folder' && x.partial)) limits.push(`Folders deeper than ${list.limits?.maxDepth ?? 4} levels weren’t listed.`)
    if(list.truncated) limits.push(`The listing stopped at ${(list.limits?.entries ?? 5000).toLocaleString()} entries.`)
    const others=!at && viewing==='all' ? notListed() : []
    if(others.length) limits.push(`Not listed: ${others.join('; ')}.`)
    const clearBtn=q && el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'mlFindReset',onclick:()=>{ setQuery(''); findInput.focus() }},'Clear filter')
    const upTo=at && el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',onclick:()=>up()},ic('arrow-left'),`Back to ${upBtn.title.replace(/^Back to /,'')}`)
    let head
    if(q) head=`No names match “${q}”${kind!=='all'?` under ${kindWord}`:''} in ${where_}.`
    else if(kind!=='all') head=`Nothing under ${kindWord}${at?` in ${where_}`:''}.`
    else if(f?.partial) head=`${safe(f.name)} wasn’t listed.`
    else if(at) head=list.truncated?`Nothing listed in ${where_}.`:`${where_} is empty.`
    else head=`Nothing listed in ${where_}.`
    return [el('p',{class:'ml-none__head',text:head}),
      limits.length>0 && el('p',{class:'oa-hint',text:(q?'Only what was listed is searched. ':'')+limits.join(' ')}),
      (clearBtn || upTo) && el('div',{class:'ml-none__acts'},clearBtn,upTo)]
  }
  async function refreshPartials(){
    if(!scope || uploading) return
    const id=scope, state=await api.files('partials',scope).catch(()=>null)
    if(scope!==id || uploading || !state?.partials) return
    stopped.clear()
    for(const p of state.partials) stopped.set(p.ref,{...p,to:{channel:p.channel,folder:p.folder}})
    renderTransfers()
  }
  window.addEventListener('focus',()=>{ if(shown) void refreshPartials() })
  function checkDelete(p,name,place){
    const s=sheet(`Delete incomplete ${name}?`), id=scope
    const meter=el('i'), bar=el('div',{class:'oa-load'},meter), count=el('span',{class:'fx-check-size'})
    const label=el('span',{},'Checking that this is still your upload… ',count)
    const paint=(done,total)=>{
      count.textContent=`${bytes(done)} of ${bytes(total)}`
      meter.style.width=`${total?Math.floor(100*done/total):0}%`
    }
    s.body.append(`This removes the incomplete copy from ${place} for everyone. This can’t be undone.`)
    let checking=false
    const cancel=()=>{
      if(checking) void ask('cancel',{partial:p.ref})
      else s.dlg.close()
    }
    s.cancel.onclick=cancel
    s.dlg.oncancel=e=>{ e.preventDefault(); cancel() }
    s.dlg.onclose=()=>{ if(checking) cancel() }
    s.go.textContent='Delete'
    s.go.onclick=async()=>{
      footMsg=null; result=null; renderFoot()
      checking=s.go.disabled=true; s.go.textContent='Checking…'
      s.err.replaceChildren(); paint(0,p.have ?? p.size); s.body.append(label,bar)
      const timer=setInterval(async()=>{
        const {checkingDelete:d}=await ask('state')
        if(checking && d?.ref===p.ref) paint(d.bytes,d.total)
      },100)
      const r=await ask('remove',{partial:p.ref,channel:p.to.channel})
      checking=false; clearInterval(timer)
      if(!s.dlg.open) return
      if(id!==scope){ s.dlg.close(); return }
      if(r.cancelled){
        s.dlg.close(); result=null; footMsg={text:'Nothing was deleted.',receipt:true}; renderFoot(); return
      }
      if(r.error){
        label.remove(); bar.remove(); s.go.textContent='Delete'
        await refreshPartials(); render()
        const current=stopped.get(p.ref)
        if(current?.unreadable){ s.dlg.close(); return }
        s.err.replaceChildren(failure(r)); s.go.disabled=!current?.canResume
        return
      }
      s.dlg.close(); stopped.delete(p.ref)
      footMsg={text:`Deleted the incomplete ${safe(p.leaf.slice(0,-5))}.`,receipt:true}
      renderFoot(); await scan()
    }
    s.dlg.showModal()
  }
  function renderTransfers(){
    const button=(text,onclick,primary=false,disabled=false)=>el('button',{type:'button',class:'oa-btn oa-btn--sm'+(primary?' oa-btn--primary':''),disabled,onclick},text)
    const card=(p,cause,help,...actions)=>{
      const fill=el('i'), percent=Math.floor(100*(p.have ?? 0)/p.size)
      fill.style.width=`${percent}%`
      return el('div',{class:'xfer is-stop','data-ticket':p.ref},icon('alertCircle'),el('b',{text:safe(p.name),title:p.label || safe(p.name)}),
        el('em',{text:p.have==null?`Total ${bytes(p.size)}`:`${percent} % · ${bytes(p.have)} of ${bytes(p.size)}`}),el('div',{class:'bar'},fill),
        el('div',{class:'xfer-detail'},cause && el('p',{class:'is-attn',text:cause}),el('p',{text:help})),
        el('div',{class:'act'},actions))
    }
    const rows=[]
    if(saving) rows.push(el('div',{class:'xfer'},ic('download'),el('b',{text:`Saving ${safe(saving.name)}`}),button('Cancel',()=>ask('cancel',{download:true}))))
    if(interrupted && !saving){
      const p=interrupted
      rows.push(card(p,null,'Nothing was saved to your Downloads yet.',button('Continue download',()=>save(p),true),button('Dismiss',async()=>{
        const r=await ask('save',{dismiss:p.ref})
        if(r.dismissed && interrupted===p){ interrupted=null; renderFoot() }
      })))
    }
    if(!uploading) for(const p of [...stopped.values()].reverse()){
      const name=safe(p.name), place=destText(p.to), complete=p.have===p.size && p.canResume
      const cause=p.changed?`${name} changed on this PC.`:p.mismatch?'Another file now has this upload’s name.':
        p.denied?'Upload not finished: you need permission to rename files here.':complete?'Upload not finished.':
        p.reconnected?'Upload stopped before you reconnected.':'Upload stopped: the file transfer was interrupted.'
      const until=`Until then others see an incomplete ${name}.`
      const help=p.changed?'It can’t carry on from where it stopped. Choose it again to send it from the start; you’ll see any name clashes first. The incomplete copy stays on the server.':
        p.mismatch?'Upload again to send yours as a separate copy. That file stays as it is.':
        p.unverified && p.reconnected?`An incomplete ${safe(p.leaf.slice(0,-5))} is still on the server. It can only be sent again from the start.`:
        p.unverified?'It can only be sent again from the start.':
        p.denied?`All of ${name} is on the server. Ask a server admin, then choose Finish upload. ${until}`:
        complete?`All of ${name} is on the server. Choose Finish upload; Soundstage checks the server copy first. ${until}`:
        p.pick?`To carry on, choose ${name} on this PC again. Soundstage checks it against the server copy first. ${until}`:
        `Soundstage checks the server copy first. ${until}`
      const here=dest()?.channel===p.to.channel && dest()?.folder===p.to.folder
      const dismiss=button('Dismiss',async()=>{
        await api.files('discard',scope,p.ref); stopped.delete(p.ref); render()
      })
      if(p.unreadable && p.canResume){
        const remove=button('Delete file…',async()=>{
          if(viewing!==p.channel && viewing!=='all'){ viewing=p.channel; at=null; list=null; selected.clear() }
          if(!await scan()) return
          const entry=entries().find(e=>e.incomplete && e.channel===p.channel && e.folder===p.folder && e.name===p.leaf)
          if(entry) confirmDelete([entry])
        })
        rows.push(card(p,'Upload not finished: Soundstage can’t read the server copy to check it.',
          `You need permission to download files in ${place}. Ask a server admin, then choose Finish upload. ${until}`,
          button('Finish upload',()=>upload(p.ref,undefined,p.to,'resume'),true),p.canDelete?remove:dismiss))
        continue
      }
      rows.push(card(p,cause,here?help:`${place} · ${help}`,
        ...(p.canResume?[button(complete?'Finish upload':'Resume upload',()=>upload(p.ref,undefined,p.to,'resume'),true)]:[]),
        ...(!complete?[button('Upload again',()=>p.changed?upload(undefined,undefined,p.to):upload(p.ref,undefined,p.to,'restart'),!p.canResume)]:[]),
        !p.canResume ? dismiss : button('Delete incomplete file',()=>checkDelete(p,name,place))))
    }
    if(!uploading && shown) for(const e of entries()){
      const total=facts.get(e.ref)?.stoppedAt
      if(!(total>e.size) || e.reserved || e.incomplete) continue
      const to={channel:e.channel,folder:e.folder}
      rows.push(card({ref:e.ref,name:e.name,have:e.size,size:total},'Upload stopped before you reconnected.',
        `An incomplete ${safe(e.name)} in ${destText(to)} can only be sent again from the start. Choose the file again.`,
        button('Upload again',()=>upload(undefined,undefined,to),true),button('Delete incomplete file',()=>confirmDelete([e])),
        button('Dismiss',()=>{ const key=keys.get(e.ref); remember(key,{stoppedAt:null}); facts.set(e.ref,local.items[key]); renderTransfers() })))
      if(rows.length>=16) break
    }
    // A relist can fill in the byte count while the user presses Resume.
    // Update the meter without taking the buttons out of the document.
    const stable=cards.children.length===rows.length && rows.every((row,i)=>{
      const old=cards.children[i]
      if(row.dataset.ticket && row.dataset.ticket===old.dataset.ticket){
        old.querySelector('em').textContent=row.querySelector('em').textContent
        old.querySelector('.bar i').style.width=row.querySelector('.bar i').style.width
      }
      return row.isEqualNode(old)
    })
    cards.hidden=!rows.length
    if(!stable) cards.replaceChildren(...rows)
  }
  const progressLabel=el('span',{class:'ml-foot__msg'}), progressBar=el('div',{class:'oa-load'},el('i')), progressBytes=el('span',{class:'ml-foot__sz'})
  const cancelUpload=el('button',{type:'button',class:'oa-btn oa-btn--sm ml-upload-cancel',onclick:()=>{
    if(!transfer || transfer.finishing || transfer.stopping) return
    stopping(transfer.name)
    void api.files('cancel',scope)
  }},'Cancel')
  // Count from the press, including any time spent closing the socket
  // before the bounded server check begins. Ignore queued progress ticks.
  function stopping(name){
    if(transfer?.stopping) return
    const stop=transfer={name,stopping:true}
    renderFoot()
    setTimeout(()=>{
      if(transfer!==stop) return
      stop.slow=true; paintProgress()
    },10000)
  }
  function paintProgress(){
    const t=transfer
    progressBytes.hidden=progressBar.hidden=!!t.stopping
    if(t.stopping){
      progressLabel.textContent=`Stopping the upload of ${safe(t.name)}…`
      if(t.slow) progressLabel.append(el('br'),'The server is still finishing up. This can take a moment on big files.')
      cancelUpload.disabled=true
      return
    }
    progressLabel.textContent=t.checking?`Checking ${safe(t.name)} on the server`:`${t.finishing?'Finishing':'Uploading'} ${safe(t.name)}`
    progressBar.firstChild.style.width=t.total?`${Math.floor(t.bytes/t.total*100)}%`:'0%'
    progressBytes.textContent=t.checking?`${bytes(t.bytes)} of ${bytes(t.total)}`:bytes(t.bytes)
    cancelUpload.disabled=!!t.finishing
  }
  function renderFoot(){
    renderTransfers()
    resultEl.hidden=!result
    if(result){ foot.hidden=true; return }
    if(transfer){
      if(!foot.contains(cancelUpload)){
        cancelUpload.disabled=false
        foot.replaceChildren(progressLabel,progressBar,progressBytes,cancelUpload)
      }
      paintProgress()
      foot.hidden=false; return
    }
    if(busy==='delete'){
      foot.replaceChildren(el('span',{class:'ml-foot__msg',text:`Deleting ${deleting.size} ${deleting.size===1?'item':'items'}`}),el('div',{class:'oa-load is-busy'},el('i')))
      foot.hidden=false; return
    }
    if(footMsg && busy!=='move' && selected.size && !footMsg.relist && !footMsg.errors?.length && !footMsg.receipt) footMsg=null
    if(footMsg){
      foot.replaceChildren(...(footMsg.errors ?? []).map(r=>failure(r)),el('span',{class:'ml-foot__msg',text:footMsg.text,title:footMsg.text}),el('div',{class:'ml-foot__acts'},
        footMsg.relist && el('button',{type:'button',class:'oa-btn oa-btn--sm',onclick:()=>{ if(!footMsg.restart) footMsg=null; void scan() }},ic('refresh'),'List again'),
        el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',onclick:()=>{ footMsg=null; renderFoot() }},'Dismiss')))
      foot.hidden=false; return
    }
    const items=deletion([...selected])
    if(!selected.size){ foot.hidden=true; return }
    const blocked=items.some(e=>e.incomplete)
    const move=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'mlMove',disabled:blocked,title:blocked?'Finish or delete the upload first.':null,onclick:()=>moveItems(items)},icon('folderOpen'),'Move…')
    const del=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'mlDelete',onclick:()=>confirmDelete(items)},ic('trash'),blocked && items.length===1?'Delete file…':`Delete ${items.length}…`)
    foot.replaceChildren(el('span',{class:'ml-foot__n',text:`${selected.size} selected`}),el('span',{class:'ml-foot__sz',text:bytes(sizeOf(items))}),
      el('div',{class:'ml-foot__acts'},el('button',{type:'button',class:'oa-btn oa-btn--quiet ml-clear',onclick:()=>clear()},'Clear'),move,del))
    foot.hidden=false
  }

  // ---- selection and keyboard (listbox)
  function setKind(k){ kind=k; render() }
  function clear(){ selected.clear(); anchor=null; render() }
  function toggle1(ref){ if(byRef(ref)?.reserved) return; if(selected.has(ref)) selected.delete(ref); else selected.add(ref); anchor=ref; result=null; render() }
  function toggleAll(){
    const items=visibleEntries().filter(e=>!e.reserved), all=items.length && items.every(e=>selected.has(e.ref))
    for(const e of items) all?selected.delete(e.ref):selected.add(e.ref)
    result=null; render()
  }
  function focusRow(ref,extend){
    const items=visibleEntries()
    if(!ref) return
    if(extend){
      const a=items.findIndex(e=>e.ref===(anchor ?? focusKey)), b=items.findIndex(e=>e.ref===ref)
      if(a>=0 && b>=0) for(let i=Math.min(a,b);i<=Math.max(a,b);i++) if(!items[i].reserved) selected.add(items[i].ref)
      result=null
    }
    focusKey=ref
    render()
    const n=$('mlRow-'+ref)
    n?.focus(); n?.scrollIntoView({block:'nearest'})
  }
  listEl.addEventListener('click',e=>{
    const r=e.target.closest('.ml-row')
    if(!r) return
    focusKey=r.dataset.ref
    const entry=byRef(r.dataset.ref)
    // The check box (or Shift/Ctrl) selects; the row opens: a file on the
    // stage, a folder in this list.
    if(e.target.closest('.oa-check') || e.shiftKey || e.ctrlKey){
      if(e.shiftKey) focusRow(r.dataset.ref,true); else toggle1(r.dataset.ref)
      $('mlRow-'+r.dataset.ref)?.focus()
      return
    }
    if(entry?.kind==='folder') openFolder(entry)
    else if(entry) void openFile(entry)
  })
  listEl.addEventListener('keydown',e=>{
    // Back out of a folder: Backspace or Alt+Up (Escape does it too, app-wide).
    if(at && (e.key==='Backspace' || (e.key==='ArrowUp' && e.altKey))){ e.preventDefault(); up(); return }
    const items=visibleEntries()
    if(!items.length) return
    // Keys act on the row that has focus (assistive tech can move it).
    const on=e.target.closest?.('.ml-row')?.dataset.ref
    if(on && items.some(x=>x.ref===on)) focusKey=on
    const i=Math.max(0,items.findIndex(x=>x.ref===focusKey))
    if(e.key==='ArrowDown' || e.key==='ArrowUp'){
      e.preventDefault()
      const j=Math.max(0,Math.min(items.length-1,i+(e.key==='ArrowDown'?1:-1)))
      if(e.shiftKey && !anchor) anchor=items[i].ref
      focusRow(items[j].ref,e.shiftKey)
    }else if(e.key==='Home' || e.key==='End'){ e.preventDefault(); focusRow(items[e.key==='Home'?0:items.length-1].ref,e.shiftKey) }
    else if(e.key===' '){ e.preventDefault(); toggle1(items[i].ref); $('mlRow-'+items[i].ref)?.focus() }
    else if(e.key==='a' && (e.ctrlKey || e.metaKey)){ e.preventDefault(); for(const x of items) if(!x.reserved) selected.add(x.ref); result=null; render(); $('mlRow-'+items[i].ref)?.focus() }
    else if(e.key==='Escape' && selected.size){ e.preventDefault(); e.stopPropagation(); clear(); $('mlRow-'+items[i].ref)?.focus() }
    else if(e.key==='Enter'){ e.preventDefault(); const x=items[i]; if(x.kind==='folder') openFolder(x); else void openFile(x) }
    else if(e.key==='Delete'){ e.preventDefault(); const sel=deletion(selected.size?[...selected]:[items[i].ref]); if(sel.length) confirmDelete(sel) }
  })

  // ---- scanning (listing only)
  async function scan({keep=false}={}){
    if(!scope || !viewing || busy==='delete' || busy==='move') return false
    const my=++scanGen, mine=gen
    busy='scan'; status='listing'; stale=false
    if(!keep){ result=null; refused.clear() }
    renderSpace(); renderFilter(); renderList()
    const r=await ask('scan',viewing==='all'?{channels:'all'}:{channels:[viewing]})
    if(my!==scanGen || mine!==gen) return false
    busy=null; relisted=false
    if(r.error){
      if(r.error===GESTURE){ stale=!!list; status=list?(list.entries.length?'ok':'empty'):'idle' }
      else { status='error'; scanError=r }
      render(); return false
    }
    if(r.cancelled){ status=list?'ok':'idle'; render(); return false }
    const prevSel=new Set([...selected].map(byRef).filter(Boolean).map(idOf))
    list=r; facts.clear(); keys.clear()
    const ch=r.channels[0]
    if(viewing!=='all' && ch){
      status=ch.status==='locked'?'locked':ch.status==='hidden'?'hidden':ch.status==='error'?'error':r.entries.length?'ok':'empty'
      wrong=!!ch.wrongPassword; scanError=ch
    }else status=r.entries.length?'ok':'empty'
    selected=new Set(r.entries.filter(e=>prevSel.has(idOf(e))).map(e=>e.ref))
    await Promise.all([decorate(),refreshPartials()])
    if(my!==scanGen || mine!==gen) return false
    markUploaded()
    if(footMsg?.restart) footMsg=restartResult(footMsg.restart)
    if(viewer.open) viewer.relist()
    render()
    say.textContent=status==='ok'?`${fileEntries().length} files, ${bytes(sizeOf(fileEntries()))} in ${placeName()}.`:''
    return true
  }
  async function decorate(){
    local??=readLocal()
    const srv=server()
    await Promise.all(entries().map(async e=>{
      if(e.kind==='folder') return
      const k=await factKey(srv,e)
      keys.set(e.ref,k)
      if(local.items[k]) facts.set(e.ref,local.items[k])
    }))
  }
  async function unlock(cid,password){
    const r=await ask('password',{channel:cid,password})
    if(r.error){ status='error'; scanError=r; render(); return }
    await scan()
  }

  // ---- folder and clash sheets. Native dialogs own tab containment and Esc.
  const failure=(r,what)=>denial({title:what?`${what}: ${r.error}`:r.error,detail:r.detail,
    text:[2568,2570].includes(r.detail?.code)?`${serverName || 'This server'} decides who may do this. Ask an admin.`:undefined})
  function sheet(title,wide=false){
    const heading=el('h2',{text:title}), body=el('div',{class:'fx-body'}), err=el('div',{class:'fx-error'})
    const cancel=el('button',{type:'button',class:'oa-btn',onclick:()=>dlg.close()},'Cancel')
    const go=el('button',{type:'button',class:'oa-btn oa-btn--primary'})
    const dlg=el('dialog',{class:`ml-dlg fx-sheet${wide?' fx-wide':''}`,'aria-label':title},heading,body,err,el('div',{class:'ml-dlg__acts'},cancel,go))
    dlg.addEventListener('close',()=>dlg.remove())
    document.body.append(dlg)
    return {heading,body,err,cancel,go,dlg}
  }
  function newFolder(to){
    const {body,go,dlg,err}=sheet('New folder')
    const input=el('input',{type:'text',autocomplete:'off',spellcheck:false,required:true}), hint=el('p',{class:'oa-hint'})
    const path=el('div',{class:'fx-path'},'In ',roomName(to))
    for(const p of to.folder.split('/').filter(Boolean)) path.append(icon('chevronRight'),el('span',{text:safe(p)}))
    const form=el('form',{},el('label',{class:'oa-field'},'Name',el('span',{class:'oa-input'},input)))
    body.append(path,form,hint)
    go.textContent='Create'; go.onclick=()=>form.requestSubmit()
    input.oninput=()=>{
      const parts=input.value.trim().split('/')
      hint.textContent=parts.length>1 && parts.every(Boolean)?`Makes ${parts.join(', then ')} inside it.`:'Use / between names to make folders inside folders.'
      go.disabled=!input.value.trim()
    }
    form.onsubmit=async ev=>{
      ev.preventDefault(); if(go.disabled) return
      go.disabled=input.disabled=true
      const r=await ask('mkdir',{...to,name:input.value})
      if(!dlg.open) return
      if(r.error){ err.replaceChildren(failure(r)); go.disabled=input.disabled=false; input.focus(); return }
      footMsg=null; dlg.close(); await scan()
    }
    input.oninput(); dlg.showModal(); input.focus()
  }
  function clashesIn(s,host,to,clashes,label,submit){
    const choices={}, uploading=host===s.body
    function show(i){
      const c=clashes[i], rest=clashes.slice(i+1), where=leaf(to)
      if(!c){ s.go.textContent=label; s.go.onclick=()=>submit(choices); return }
      const title=`“${safe(c.name)}” is already in ${where}`
      if(uploading) s.heading.textContent=title
      const box=el('div',{class:'fx-options',role:'radiogroup','aria-label':title})
      const all=el('input',{type:'checkbox'}), group=crypto.randomUUID()
      let chosen='keep'
      function update(){
        all.disabled=chosen==='replace' && rest.some(x=>!x.replace || x.folder!==c.folder)
        if(all.disabled) all.checked=false
        s.go.textContent=rest.length && !all.checked?'Next':label
      }
      function option(key,text,sub){
        const r=el('input',{type:'radio',name:group,value:key,checked:key===chosen})
        r.onchange=()=>{ chosen=key; update() }
        box.append(el('label',{},r,el('span',{},el('b',{text}),sub && el('small',{text:sub}))))
      }
      option('keep','Keep both',`${uploading?'Uploads':'Moves'} as “${safe(c.alt)}”.`)
      if(c.replace) option('replace',`Replace the one in ${where}`,c.folder?'That folder and everything in it will be deleted. This can’t be undone.':'Its old copy is deleted. This can’t be undone.')
      option('leave',uploading?'Leave it on this PC':'Leave it where it is',uploading?'Skip this file.':null)
      host.replaceChildren()
      if(!uploading) host.append(denial({title,text:'Moving it there would replace that copy on the server for everyone.'}))
      else if(c.folder) host.append(denial({title:'That’s a folder, so it can’t be replaced.'}))
      host.append(box)
      if(rest.length) host.append(el('label',{class:'fx-all'},all,`Do this for the other ${rest.length} ${rest.length===1?'clash':'clashes'}`))
      all.onchange=update; update()
      s.go.onclick=()=>{
        choices[c.ref]=chosen
        if(all.checked) for(const x of rest) choices[x.ref]=chosen
        if(rest.length && !all.checked) show(i+1)
        else submit(choices)
      }
      if(i) box.querySelector('input').focus()
    }
    show(0)
  }
  function moveItems(items){
    if(!items.length || busy) return
    const source=items[0].channel, refs=items.map(i=>i.ref)
    if(items.some(i=>i.channel!==source)) return notify('Move items from one room at a time.')
    const s=sheet(`Move ${noun(items)}`,true), {body,go,dlg,err}=s
    const tree=el('div',{class:'fx-tree',role:'listbox','aria-label':'Move to'}), review=el('div',{class:'fx-review'})
    body.append(tree,review); go.textContent='Move'; go.disabled=true
    const folders=new Map(), rooms=[source,...channels().map(c=>c.id).filter(id=>id!==source)]
    for(const e of entries()) if(e.kind==='folder' && !e.reserved){
      if(!folders.has(e.channel)) folders.set(e.channel,[])
      folders.get(e.channel).push(pathOf(e))
    }
    let chosen, checking=0
    function draw(){
      const prev=tree.scrollTop
      tree.replaceChildren()
      for(const channel of rooms){
        const paths=folders.get(channel) ?? []
        for(const folder of ['/',...paths.sort()]){
          const to={channel,folder}, current=channel===source
          const same=current && items.every(i=>i.folder===folder)
          const self=current && items.some(i=>i.kind==='folder' && (folder===pathOf(i) || folder.startsWith(pathOf(i)+'/')))
          const note=same?'these files are here':self?'inside itself':folder==='/'?(current?'this room':'another room'):''
          const active=chosen?.channel===channel && chosen.folder===folder
          const b=el('button',{type:'button',role:'option',disabled:same||self,'aria-selected':String(active),title:destText(to),'data-folder':folder,
            onclick:()=>choose(to)},icon(folder==='/' && paths.length?'folderOpen':'folder'),el('span',{text:leaf(to)}),note && el('small',{text:note}))
          b.style.paddingInlineStart=`${8+Math.min(6,folder==='/'?0:folder.split('/').length-1)*20}px`
          tree.append(b)
        }
      }
      tree.scrollTop=prev
      const active=tree.querySelector('[aria-selected=true]')
      active?.focus({preventScroll:true}); active?.scrollIntoView({block:'nearest'})
    }
    tree.onkeydown=e=>{
      const rows=[...tree.querySelectorAll('button:enabled')], i=rows.indexOf(e.target)
      const n={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:rows.length-1}[e.key]
      if(n!==undefined){ e.preventDefault(); rows[n]?.focus() }
    }
    async function choose(to){
      chosen=to; const turn=++checking
      review.replaceChildren(); err.replaceChildren(); go.disabled=true; go.textContent='Checking…'; draw()
      if(!folders.has(to.channel)){
        const r=await ask('scan',{foldersFor:to.channel})
        if(!dlg.open || turn!==checking) return
        if(r.error){
          go.textContent='Move'; err.append(failure(r))
          if(r.detail?.code===781){
            const pw=el('input',{type:'password',autocomplete:'off',placeholder:'Channel password','aria-label':'Channel password'})
            const form=el('form',{class:'ml-pw'},el('span',{class:'oa-input'},pw),el('button',{type:'submit',class:'oa-btn'},'List files'))
            form.onsubmit=async ev=>{ ev.preventDefault();const result=await ask('password',{channel:to.channel,password:pw.value});pw.value='';if(turn!==checking || !dlg.open) return;if(result.error) err.prepend(failure(result));else void choose(to) }
            err.append(form);pw.focus()
          }
          return
        }
        folders.set(to.channel,r.folders); draw()
      }
      const plan=await ask('move',{refs,to,check:true})
      if(!dlg.open || turn!==checking) return
      if(plan.error){ go.textContent='Move';err.append(failure(plan));return }
      go.disabled=false
      clashesIn(s,review,to,plan.clashes,`Move to ${leaf(to)}`,async choices=>{
        dlg.close(); const mine=gen
        busy='move'; footMsg={text:'Moving…'}; render()
        const r=await ask('move',{refs,to,plan:plan.plan,choices})
        if(mine!==gen) return
        busy=null; selected.clear(); const refreshed=await scan()
        if(mine!==gen) return
        const failed=r.skipped?.filter(x=>!x.left) ?? []
        // "Leave it where it is" is a choice, not a failure: say what stayed.
        const left=r.skipped?.filter(x=>x.left).length ?? 0, where=n=>`${n===1?'it was':'they were'}`
        const text=r.error?'':!r.moved && left===items.length?`Nothing moved. Left where ${where(left)}.`
          :`Moved ${r.moved} of ${items.length} to ${destText(to)}.${left?` ${left} left where ${where(left)}.`:''}`
        footMsg={text,relist:!refreshed,errors:r.error?[r]:failed.map(x=>({error:`${safe(x.name)}: ${x.reason}`,detail:x.detail}))}
        render(); say.textContent=text
      })
    }
    draw(); dlg.showModal()
  }
  // ---- delete: confirm, send, reconcile, re-list
  const confirmDlg=el('dialog',{class:'ml-dlg',id:'mlConfirm',role:'alertdialog','aria-labelledby':'mlConfirmTitle','aria-describedby':'mlConfirmBody'})
  document.body.append(confirmDlg)
  let confirmFrom=null
  confirmDlg.onclose=()=>{ confirmDlg.replaceChildren(); const f=confirmFrom; confirmFrom=null; if(f?.isConnected && !f.closest('[hidden]')) f.focus() }
  const noun=items=>{
    const folders=items.filter(e=>e.kind==='folder').length, files=items.length-folders
    if(!folders) return `${files} file${files===1?'':'s'}`
    if(!files) return `${folders} folder${folders===1?'':'s'}`
    return `${items.length} items`
  }
  function confirmDelete(items,{onDone}={}){
    if(!items.length || busy) return
    confirmFrom=document.activeElement
    const chans=[...new Set(items.map(e=>e.channelName))]
    const place=chans.length===1?chans[0]:`${chans.length} channels`
    const size=sizeOf(items)
    const sorted=[...items].sort((a,b)=>b.size-a.size)
    const shownItems=sorted.length<=6?sorted:sorted.slice(0,5)
    const rest=sorted.slice(shownItems.length)
    const lines=[]
    for(const e of shownItems){
      lines.push(el('li',{},e.kind==='folder'?ic('folder'):null,el('span',{text:safe(e.name),title:safe(e.name)}),el('b',{text:bytes(e.size)})))
      if(e.kind==='folder'){
        const kids=childrenOf(e).sort((a,b)=>b.size-a.size)
        if(!kids.length) lines.push(el('li',{class:'is-sub'},el('span',{text:'Empty folder'})))
        for(const k of kids.slice(0,5)) lines.push(el('li',{class:'is-sub'},el('span',{text:safe(pathOf(k).slice(pathOf(e).length+1))}),el('b',{text:bytes(k.size)})))
        if(kids.length>5) lines.push(el('li',{class:'is-sub'},el('span',{text:`and ${kids.length-5} more in this folder, ${bytes(sizeOf(kids.slice(5)))}`})))
        if(e.partial) lines.push(el('li',{class:'is-sub'},el('span',{text:'It has deeper folders too; they go with it.'})))
      }
    }
    if(rest.length) lines.push(el('li',{},el('span',{text:`and ${rest.length} more`}),el('b',{text:bytes(sizeOf(rest))})))
    const cancel=el('button',{type:'button',class:'oa-btn',autofocus:true,onclick:()=>confirmDlg.close('cancel')},'Cancel')
    const go=el('button',{type:'button',class:'oa-btn oa-btn--primary',id:'mlConfirmDelete'},ic('trash'),`Delete ${noun(items)}`)
    go.onclick=()=>{ confirmDlg.close('delete'); void remove(items,onDone) }
    const folders=items.filter(e=>e.kind==='folder')
    confirmDlg.replaceChildren(...[
      el('h2',{id:'mlConfirmTitle',text:`Delete ${noun(items)} from ${place}?`}),
      el('p',{id:'mlConfirmBody'},'This frees up to ',el('b',{text:bytes(size)}),' on the server. TeamSpeak has no bin, so ',el('b',{text:'this can’t be undone'}),'.'),
      items.some(e=>e.incomplete) ? el('p',{text:'Soundstage can’t check that this is still your upload. It deletes whatever file has this name now.'}):null,
      folders.length?el('p',{text:`A folder is deleted with everything in it (${childrenOf(folders[0]).length+folders.slice(1).reduce((n,f)=>n+childrenOf(f).length,0)} files listed below).`}):null,
      el('ul',{class:'ml-dlg__files'},lines),
      el('p',{class:'oa-hint',text:'The server checks your permission when you delete. Anything it refuses stays, and you’ll see why.'}),
      el('div',{class:'ml-dlg__acts'},cancel,go)].filter(Boolean))
    confirmDlg.showModal()
    cancel.focus()
  }
  async function remove(items,onDone){
    if(busy) return
    const mine=gen, refs=items.map(e=>e.ref), before=new Map(items.map(e=>[e.ref,e]))
    busy='delete'; result=null; footMsg=null; refused.clear()
    for(const r of refs) deleting.add(r)
    render()
    const r=await ask('remove',refs)
    if(mine!==gen) return
    deleting.clear(); busy=null
    if(r.error){
      result={error:r.error,detail:r.detail,retry:items.map(idOf),place:items[0]?.channelName}
      render(); renderResult(); return
    }
    const gone=[], failed=[]
    for(const c of r.channels){
      for(const ref of c.gone) gone.push(before.get(ref))
      for(const f of c.failed) failed.push({e:before.get(f.ref),error:f.error,detail:f.detail})
    }
    const deletedRefs=new Set(r.channels.flatMap(c=>c.deleted))
    for(const f of failed) if(f.e) refused.set(idOf(f.e),/permission/i.test(f.error)?'Not deleted: no permission here':`Not deleted: ${f.error}`)
    result={deleted:r.deleted,gone,failed,freed:r.freed,asked:items.length,
      retry:failed.filter(f=>!/permission/i.test(f.error)).map(f=>idOf(f.e)),
      flood:failed.some(f=>/limiting requests/i.test(f.error))}
    // The re-list is what the server holds now; without a fresh gesture the
    // rows the server confirmed gone are dropped from this list instead.
    selected=new Set([...selected].filter(ref=>!deletedRefs.has(ref) && !gone.some(g=>g?.ref===ref)))
    const relist=await scan({keep:true})
    if(mine!==gen) return
    if(relist) relisted=true
    else if(list){
      const drop=new Set([...deletedRefs,...gone.map(g=>g?.ref)])
      list={...list,entries:list.entries.filter(e=>!drop.has(e.ref))}
      stale=true
    }
    if(result.denied && !noted.has(result.denied)){ noted.add(result.denied); showNote() }
    render(); renderResult()
    say.textContent=r.deleted?`Deleted ${r.deleted} of ${items.length}. Freed ${bytes(r.freed)}.`:'Nothing deleted.'
    onDone?.(deletedRefs,items)
  }
  function showNote(){
    note.replaceChildren(ic('info'),el('div',{},el('b',{text:'Only people with file permissions can delete here.'}),el('span',{text:'Ask a server admin. Admins can turn on “Let members share & manage clips” in Server tools.'})))
    note.hidden=false
  }
  function renderResult(){
    if(!result){ resultEl.hidden=true; return }
    const r=result, kids=[]
    const done=el('button',{type:'button',class:'oa-btn oa-btn--sm',onclick:()=>{ result=null; refused.clear(); render(); listEl.focus() }},'Done')
    const acts=el('div',{class:'ml-result__acts'})
    const retry=(label,ids,wait=0)=>{
      const b=el('button',{type:'button',class:'oa-btn oa-btn--sm'},label)
      b.onclick=()=>{
        const items=ids.map(id=>entries().find(e=>idOf(e)===id)).filter(Boolean)
        if(items.length) void remove(items); else { result=null; render() }
      }
      if(wait){
        let left=Math.ceil(wait/1000); b.disabled=true; b.textContent=`Try again in ${left} s`
        const t=setInterval(()=>{ left--; if(left<=0 || !b.isConnected){ clearInterval(t); b.disabled=false; b.textContent='Try again' } else b.textContent=`Try again in ${left} s` },1000)
      }
      return b
    }
    if(r.error){
      kids.push(el('div',{class:'ml-result__big'},el('b',{text:'Nothing deleted'})),failure(r))
      if(r.retry?.length) acts.append(retry(`Retry ${r.retry.length}`,r.retry))
    }else{
      const big=r.deleted?el('div',{class:'ml-result__big'},el('b',{text:`Freed ${bytes(r.freed)}`}),el('span',{text:`Deleted ${r.deleted} of ${r.asked} ${r.asked===1?'item':'items'}`}))
        :el('div',{class:'ml-result__big'},el('b',{text:'Nothing deleted'}),el('span',{text:r.gone.length?`${r.gone.length} already gone`:''}))
      kids.push(big)
      for(const g of r.gone) if(g) kids.push(el('p',{},el('b',{text:safe(g.name)}),' was already gone. Someone else deleted or renamed it before your delete reached the server.'))
      const seen=new Set()
      for(const f of r.failed){
        const key=JSON.stringify([f.error,f.detail])
        if(!seen.has(key)) kids.push(failure(f))
        seen.add(key)
      }
      if(r.retry.length){
        acts.append(r.flood?retry('Try again',r.retry,2600):retry(`Retry ${r.retry.length}`,r.retry))
      }
    }
    acts.append(done)
    resultEl.replaceChildren(...kids,acts)
    resultEl.setAttribute('role',r.error || r.failed?.length?'alert':'status')
    resultEl.hidden=false
  }

  // ---- uploads and drops (the retired Files dialog's behaviour, unchanged)
  function discard(ref){ if(scope && ref) api.files('discard',scope,ref).catch(()=>{}) }
  function clearDrop(){ if(drop?.ref) discard(drop.ref); drop=null; dropCard.hidden=true; renderSpace() }
  function clearAsk(){ if(pending?.op==='upload' && pending.ref) discard(pending.ref); pending=null; askCard.hidden=true }
  function notify(text,relist=false){ if(!shown) return warn(text); footMsg={text,relist}; renderFoot() }
  function promptPassword(ref,failed,to,op){
    clearAsk()
    pending={op,ref,to}
    const input=el('input',{type:'password',maxLength:256,autocomplete:'off',required:true,'aria-label':'Channel password'})
    askCard.replaceChildren(el('h3',{text:`Uploading to ${destText(to)} needs the channel password`}),
      el('div',{class:'ml-pw'},el('span',{class:'oa-input'},input),el('button',{class:'oa-btn oa-btn--primary',type:'submit'},ref?'Upload':'Choose file…')),
      failed?failure({error:'Incorrect channel password. Try again.',detail:failed}):'',
      el('p',{text:'Used for this upload only. Soundstage doesn’t save it.'}),
      el('div',{class:'acts'},el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',onclick:()=>{ clearAsk(); notify('Cancelled. Nothing was sent.') }},'Cancel')))
    askCard.onsubmit=e=>{ e.preventDefault(); const p=pending, pw=input.value; input.value=''; if(!p) return; pending=null; askCard.hidden=true; void upload(p.ref,pw,p.to,p.op) }
    askCard.hidden=false
    input.focus()
  }
  let lateUpload=null   // a name uploaded while the list could not be re-read
  async function upload(ref,password,to=dest(),op='upload'){
    if(!scope || uploading || transfer || !to || reserved(to)) return
    // The picker opens first, in this press; the column follows.
    const id=scope, mine=gen
    uploading=true; footMsg=null; result=null
    const answer=api.files(op,id,ref,password,to), place=destText(to)
    if(!shown) layout.show(true)
    renderSpace(); renderFoot()
    let r
    try { r=await answer } catch { r={error:'File request failed. Try again.'} }
    if(scope!==id || mine!==gen) return
    uploading=false; transfer=null
    if(r.needsRename || r.needsDownload) r.error=`You can’t upload to ${place}. ${r.error}`
    if(r.needsPassword){ render(); return promptPassword(ref,password!==undefined && (r.detail || true),to,op) }
    if(r.clashes){
      const s=sheet('Upload files')
      s.cancel.textContent='Cancel upload'
      s.dlg.onclose=()=>{ if(s.dlg.returnValue!=='send') discard(r.ref) }
      clashesIn(s,s.body,to,r.clashes,'Continue',choices=>{ s.dlg.close('send'); void upload(r.ref,password,{...to,choices}) })
      render(); s.dlg.showModal(); return
    }
    if(ref && !r.partial && stopped.size){
      await refreshPartials()
      if(scope!==id || mine!==gen) return
    }
    if(r.partial){
      stopped.set(r.partial.ref,{...r.partial,to:{channel:to.channel,folder:to.folder}})
      if(r.error && (r.needsDownload || (!r.partial.denied && !r.partial.changed && !r.partial.mismatch && !r.partial.unreadable))) footMsg={errors:[r],text:'',relist:true}
      if(!shown) warn('Upload stopped. Open Files to finish it or remove the incomplete copy.')
      render()
      if(scope===id && mine===gen && !confirmDlg.open && !uploading) await scan()
    }else if(r.error){
      footMsg={errors:[r],text:r.sent?`Uploaded ${r.sent} before stopping.`:'',relist:true}
      if(!shown) warn(r.error)
    }else if(r.left) notify('Nothing was sent. The file stays on this PC.')
    else if(r.cancelled) notify(r.picker?'Cancelled. Nothing was sent.':'Upload stopped. List again to check for a partial file.',!r.picker)
    else {
      const name=r.name, text=`Uploaded ${r.count?`${r.count} files`:safe(name)} to ${place}.`+
        (r.leftCount?` ${r.leftCount} left on this PC.`:'')+
        (r.late?` Someone added ${safe(r.late)} while yours was uploading.`:'')
      // Show it where it went (a drop on the chat may be another channel's).
      if(viewing!==to.channel && viewing!=='all'){ viewing=to.channel; at=null; list=null }
      // Don’t leave the earlier, unverified row selected for deletion or
      // let its selection controls hide the result.
      if(r.earlier){ selected.clear(); anchor=null }
      lateUpload={name,...to}
      const refreshed=await scan()
      if(scope!==id || mine!==gen) return
      if(r.earlier){
        const restart={text,leaf:r.earlier,channel:to.channel,folder:to.folder}
        const msg=restartResult(restart,!refreshed,r.retained)
        if(shown) footMsg=msg
        else warn(msg.text)
      }else notify(refreshed?text:text+' List again to see it.',!refreshed)
    }
    render()
  }
  // The earlier leaf can be numbered, trimmed or gone by the time we list.
  // Only name a copy the user can actually find in that folder.
  function restartResult(restart,relist=false,retained){
    const {text,leaf,channel,folder}=restart
    const old=entries().find(e=>e.channel===channel && e.folder===folder && e.name===leaf && e.incomplete)
    // The upload’s own destination listing survives an expired scan gesture.
    // A subsequent library refresh supersedes it, never a stale cached row.
    if(relist && retained===undefined) return {text:text+' List again to see it.',relist,restart}
    if(relist && !retained && old) list={...list,entries:list.entries.filter(e=>e!==old)}
    if(!(relist?retained:old)) return {text}
    return {text:`${text} The incomplete ${safe(leaf.slice(0,-5))} from before is still there. Delete it when you’re sure it’s yours.`,restart}
  }
  // After a re-list: the file this PC uploaded gets its local fact.
  function markUploaded(){
    const u=lateUpload
    if(!u) return
    const e=entries().filter(x=>x.channel===u.channel && x.folder===u.folder && x.name===u.name).sort((a,b)=>(b.modified||0)-(a.modified||0))[0]
    if(!e) return
    lateUpload=null
    const k=keys.get(e.ref)
    if(k){ remember(k,{on:'uploaded'}); facts.set(e.ref,local.items[k]) }
  }
  function verdict(e){
    const data=e.dataTransfer, types=[...data.types], files=types.includes('Files')
    const editable=!!e.target.closest?.('textarea,input,[contenteditable]')
    const blocked=!scope || document.querySelector('dialog[open]')
    const zone=blocked ? null : shown ? column : !chat.hidden && chat.contains(e.target) ? chat : null
    if(!files) return {zone,editable,text:zone && !editable && types.includes('text/uri-list') ? 'Only files from your computer can be uploaded. Links aren’t shared.' : ''}
    if(blocked) return {files,text:''}
    const channel=visible ? `#${here?.name ?? 'channel'}` : '', to=zone===column ? dest() : top()
    if(!zone) return {files,text:channel ? `Drop on the ${channel} chat or Files to upload.` : 'Open your voice channel chat to share a file.'}
    if(!channel || !to) return {zone,files,text:'Open a channel chat to share a file.'}
    // A channel file is never a private attachment: refuse on a DM or the
    // broadcast, and say where it could go instead.
    if(zone===chat && room()!==here?.id) return {zone,files,text:`${String(room()).startsWith('dm:')?'Direct messages':'Server broadcasts'} can’t carry files on TeamSpeak.\nOpen ${channel} to upload it to that channel’s Files instead.`}
    if(zone===column && reserved(to)) return {zone,files,text:'Soundstage keeps its shared lists in this folder.\nOpen another folder to upload.'}
    if([...data.items].filter(i=>i.kind==='file').length>1) return {zone,files,text:'Drop one file at a time.'}
    if(uploading || transfer || drop || pending) return {zone,files,text:'Finish the current file request first.'}
    return {zone,files,to,ok:true,text:`Drop to upload to ${destText(to)}\nYou’ll confirm the file before it’s sent.`}
  }
  function mark(v={}){
    const zone=v.text && v.zone
    for(const node of [chat,column]) if(node!==zone) node.classList.remove('dropTarget','dropReject')
    if(zone){ v.zone.dataset.drop=v.text; v.zone.classList.add('dropTarget'); v.zone.classList.toggle('dropReject',!v.ok) }
    hint.textContent=v.zone?'':v.text || ''
    hint.hidden=!hint.textContent
  }
  let depth=0
  function dragging(e){
    if(!e.dataTransfer) return
    const v=verdict(e)
    if(!v.files && v.editable) return
    e.preventDefault()
    e.dataTransfer.dropEffect=v.ok?'copy':'none'
    mark(v)
    return v
  }
  document.addEventListener('dragenter',e=>{ depth++; dragging(e) })
  document.addEventListener('dragover',dragging)
  document.addEventListener('dragleave',()=>{ if(--depth<=0){ depth=0; mark() } })
  document.addEventListener('dragend',()=>{ depth=0; mark() })
  document.addEventListener('drop',e=>{
    depth=0
    const v=dragging(e)
    mark()
    if(!v || (!v.files && v.editable)) return
    if(!v.ok){ if(v.text) notify(v.text.replace('\n',' ')); return }
    const data=e.dataTransfer
    if([...data.items].some(i=>i.webkitGetAsEntry?.()?.isDirectory)) return notify('Folders can’t be uploaded. Drop one file.')
    if(data.files.length!==1) return notify('Drop one file at a time.')
    // The preload hands over only this event's native file; call it now.
    const id=scope, ticket=drop={id,to:v.to}, response=api.files('drop',id,undefined,undefined,v.to)
    if(!shown) layout.show(true)
    const name=el('bdi',{text:'…'}), size=el('dd',{text:'…'}), to=el('bdi',{text:'…'}), dnote=el('p'), send=el('button',{class:'oa-btn oa-btn--primary oa-btn--sm',type:'submit',disabled:true},'Upload')
    const cancel=el('button',{type:'button',class:'oa-btn oa-btn--sm'},'Cancel')
    dropCard.replaceChildren(el('h3',{id:'mlDropTitle',text:'Upload this file?'}),el('dl',{},el('dt',{text:'File'}),el('dd',{},name),el('dt',{text:'Size'}),size,el('dt',{text:'To'}),el('dd',{},to)),dnote,el('div',{class:'acts'},cancel,send))
    dropCard.hidden=false
    footMsg=null; renderSpace(); renderFoot()
    cancel.onclick=()=>{ clearDrop(); notify('Upload cancelled. Nothing was sent.') }
    dropCard.onsubmit=ev=>{
      ev.preventDefault()
      const t=drop
      if(!t?.ref || t.id!==scope || transfer) return
      drop=null; dropCard.hidden=true
      void upload(t.ref,undefined,t.to)
    }
    response.then(result=>{
      if(drop!==ticket || scope!==id) return
      if(result.error){ clearDrop(); notify(result.error); return }
      ticket.ref=result.ref
      name.textContent=safe(result.name)
      size.textContent=`${bytes(result.size)} (${result.size.toLocaleString()} bytes)`
      to.textContent=`${safe(result.label)} · Files${serverName?' on '+serverName:''}`
      dnote.textContent=`${audience(v.to)} can open it.${result.locked?' You’ll be asked for the channel password for this upload.':''}`
      send.disabled=false
      cancel.focus()
    },()=>{ if(drop===ticket){ clearDrop(); notify('File request failed. Try again.') } })
  })

  // ==================================================================
  // Viewer: a channel file on the stage (contract §4)
  // ==================================================================
  const viewer={open:false,seq:0}
  const prog=el('div',{class:'ml-prog'})
  const metaBug=el('span',{class:'oa-bug is-meta'})
  const ltName=el('span',{class:'oa-lt__name'}), ltSub=el('span',{class:'oa-lt__sub'})
  const backBtn=el('button',{type:'button',class:'oa-btn',id:'mlBackBtn'})
  const backLive=el('span',{class:'oa-bug is-live',text:'Live'}), backTxt=el('span',{class:'ml-back__txt'})
  const back=el('div',{class:'ml-back',id:'mlBack'},backLive,backTxt,backBtn)
  const msg=el('div',{class:'ml-stagemsg',hidden:true})
  // The stage message sits under the bug, the lower third and Back (DOM order).
  prog.append(msg,el('div',{class:'tl'},metaBug),el('div',{class:'oa-lt'},ltName,ltSub),back)
  const playBtn=el('button',{type:'button',class:'ml-play','aria-label':'Play',title:'Play (Space)'},ic('play'))
  const tcNow=el('span',{class:'ml-tc'})
  const buf=el('i',{class:'buf'}), pos=el('i',{class:'pos'}), knob=el('i',{class:'knob'})
  const scrub=el('div',{class:'ml-scrub',role:'slider',tabIndex:0,'aria-label':'Position','aria-valuemin':'0'},buf,pos,knob)
  const volBtn=el('button',{type:'button',class:'oa-icbtn','aria-label':'Mute',title:'Mute'},ic('volume'))
  const vol=el('input',{type:'range',class:'ml-vol',min:'0',max:'100',step:'5',value:'100','aria-label':'File volume'})
  const fullBtn=el('button',{type:'button',class:'oa-icbtn','aria-label':'Full screen',title:'Full screen'},ic('maximize'))
  const trans=el('div',{class:'ml-trans'},playBtn,tcNow,scrub,volBtn,vol,fullBtn)
  const editBtn=el('button',{type:'button',class:'oa-btn oa-btn--primary',id:'mlEdit'},ic('scissors'),'Edit a copy')
  const saveBtn=el('button',{type:'button',class:'oa-btn',id:'mlSave'},ic('download'),el('span',{},'Save',el('span',{class:'ml-lbl-long',text:' to this PC'})))
  const delBtn=el('button',{type:'button',class:'oa-btn',id:'mlViewDelete'},ic('trash'),el('span',{},'Delete',el('span',{class:'ml-lbl-long',text:' from server'}),'…'))
  const vhint=el('span',{class:'oa-hint'})
  const vbar=el('div',{class:'ml-vbar',id:'mlViewBar'},trans,el('div',{class:'ml-acts'},editBtn,saveBtn,delBtn,vhint))
  stage.classList.add('ml-stage','oa-wallzone')
  stage.setAttribute('aria-label','Channel file on the stage')
  stage.append(prog,vbar)

  // Live streams keep playing underneath, silent while the file plays; the
  // theater's own gate restores each one's sound on Back. Voice is never touched.
  let liveWatch=null
  const liveVideos=()=>[...document.querySelectorAll('#theater video')].filter(v=>v.srcObject)
  function muteLive(){
    const hold=v=>{ if(v.__mlHeld) return; v.__mlHeld=()=>{ if(!v.muted) v.muted=true }; v.addEventListener('volumechange',v.__mlHeld); v.muted=true }
    for(const v of liveVideos()) hold(v)
    liveWatch=new MutationObserver(()=>{ for(const v of document.querySelectorAll('#theater video')) hold(v) })
    const t=$('theater'); if(t) liveWatch.observe(t,{childList:true,subtree:true})
  }
  function unmuteLive(){
    liveWatch?.disconnect(); liveWatch=null
    for(const v of document.querySelectorAll('#theater video')) if(v.__mlHeld){ v.removeEventListener('volumechange',v.__mlHeld); delete v.__mlHeld }
    layout.regate()
  }
  // Feed captions read "Maya · Window" or "You · Screen".
  function liveName(){
    const v=liveVideos()[0]
    if(!v) return ''
    const who=(v.closest('.ss-tile')?.querySelector('.ss-name')?.textContent || '').split(' · ')[0].trim()
    return who || 'The live stream'
  }
  function stageMessage({icon:name,plain=true,title,text,detail,acts=[],load}){
    const box=el('div',{class:'oa-tilemsg'+(plain?' ml-plain':'')},name?ic(name):null,el('b',{text:title}),detail?failure({error:text,detail}):text?el('p',{text}):null,load??null,acts.length?el('div',{class:'acts'},acts):null)
    msg.replaceChildren(box)
    msg.hidden=false
    return box
  }
  const wallBtn=(label,fn,primary=true)=>el('button',{type:'button',class:'oa-btn'+(primary?'':' is-quietwall'),onclick:fn},label)
  function setMedia(node){
    prog.querySelector('.ml-media')?.remove()
    if(node){ node.classList.add('ml-media'); prog.prepend(node) }
  }
  function syncBack(){
    const name=viewer.live
    backLive.hidden=backTxt.hidden=!name
    backTxt.textContent=!name?'':name==='You'?'Your stream continues':name==='The live stream'?'The live stream continues':`${name}’s stream continues`
    backBtn.replaceChildren(ic('arrow-left'),name?'Back to live stream':'Close file')
    backBtn.title=(name?'Back to live stream':'Close file')+' (Esc)'
  }
  backBtn.onclick=()=>closeViewer()
  function paint(){
    const p=viewer.player
    if(!p){ trans.hidden=true; return }
    const d=p.duration||0, t=Math.min(d,p.currentTime||0)
    tcNow.replaceChildren(tc(t),el('small',{text:`of ${tc(d)}`}))
    const pct=d?t/d*100:0
    pos.style.width=`${pct}%`; knob.style.left=`${pct}%`; buf.style.width=`${d?Math.min(100,p.buffered()/d*100):0}%`
    scrub.setAttribute('aria-valuemax',String(Math.round(d))); scrub.setAttribute('aria-valuenow',String(Math.round(t)))
    scrub.setAttribute('aria-valuetext',`${tc(t)} of ${tc(d)}`)
    playBtn.replaceChildren(ic(p.paused?'play':'pause'))
    playBtn.ariaLabel=p.paused?'Play':'Pause'
    playBtn.title=(p.paused?'Play':'Pause')+' (Space)'
  }
  playBtn.onclick=()=>{ const p=viewer.player; if(!p) return; if(p.paused) void p.play(); else p.pause() }
  function seekTo(t){ const p=viewer.player; if(p) void p.seek(t); paint() }
  scrub.onpointerdown=e=>{
    const p=viewer.player; if(!p?.duration) return
    scrub.setPointerCapture(e.pointerId)
    const at=ev=>{ const r=scrub.getBoundingClientRect(); seekTo(Math.max(0,Math.min(1,(ev.clientX-r.left)/r.width))*p.duration) }
    at(e)
    scrub.onpointermove=ev=>{ if(ev.buttons) at(ev) }
    scrub.onpointerup=()=>{ scrub.onpointermove=scrub.onpointerup=null }
  }
  scrub.onkeydown=e=>{
    const p=viewer.player; if(!p) return
    const step=e.shiftKey?1:5
    const t={ArrowRight:p.currentTime+step,ArrowUp:p.currentTime+step,ArrowLeft:p.currentTime-step,ArrowDown:p.currentTime-step,Home:0,End:p.duration}[e.key]
    if(t===undefined) return
    e.preventDefault(); seekTo(t)
  }
  let muted=false, level=1
  function applyVolume(){ if(viewer.player) viewer.player.volume=muted?0:level; volBtn.replaceChildren(ic(muted||!level?'volume-x':'volume')); volBtn.ariaLabel=volBtn.title=muted?'Unmute':'Mute' }
  volBtn.onclick=()=>{ muted=!muted; applyVolume() }
  vol.oninput=()=>{ level=Number(vol.value)/100; muted=false; applyVolume() }
  fullBtn.onclick=()=>{ if(document.fullscreenElement) void document.exitFullscreen(); else void prog.requestFullscreen?.().catch(()=>{}) }
  stage.addEventListener('keydown',e=>{
    if(e.key===' ' && !e.target.closest('button,input,[role=slider]') && viewer.player){ e.preventDefault(); playBtn.click() }
  })
  // Esc returns to live (never while a dialog or menu is open).
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape' || !viewer.open || document.querySelector('dialog[open]') || document.querySelector('.ml-menu:popover-open') || document.fullscreenElement) return
    e.preventDefault(); e.stopPropagation(); closeViewer()
  },true)

  // Reads of an opened preview, ≤ 4 MB per request (main's limit).
  async function readRange(ref,start,end){
    const out=new Uint8Array(end-start)
    for(let at=start;at<end;){
      const stop=Math.min(end,at+CHUNK)
      const r=await ask('read',{ref,start:at,end:stop})
      if(r.error) throw Object.assign(new Error(r.error),{detail:r.detail})
      out.set(r.bytes,at-start); at=stop
    }
    return out
  }
  function thumbFrom(source,w,h){
    try {
      const c=document.createElement('canvas'); c.width=128; c.height=72
      const g=c.getContext('2d'); g.fillStyle='#000'; g.fillRect(0,0,128,72)
      const s=Math.min(128/w,72/h); g.drawImage(source,(128-w*s)/2,(72-h*s)/2,w*s,h*s)
      return c.toDataURL('image/jpeg',0.7)
    } catch { return null }
  }
  function noteLocal(e,patch){
    const k=keys.get(e.ref) ?? viewer.key
    if(!k) return
    remember(k,patch)
    const cur=entries().find(x=>idOf(x)===idOf(e))
    if(cur) facts.set(cur.ref,local.items[k])
  }

  async function openFile(e){
    if(e.kind==='folder') return
    if(e.incomplete){
      footMsg=null
      toggle1(e.ref)
      const p=ownPartial(e)
      $('mlRow-'+e.ref)?.scrollIntoView({block:'nearest'})
      if(p) cards.querySelector(`[data-ticket="${p.ref}"]`)?.scrollIntoView({block:'nearest'})
      return
    }
    if(facts.get(e.ref)?.stoppedAt>e.size) return notify('This upload isn’t finished. List again later.',true)
    const mine=++viewer.seq
    teardownPlayer()
    if(!viewer.open){ viewer.live=liveName(); if(viewer.live || liveVideos().length) muteLive() }
    Object.assign(viewer,{open:true,entry:e,id:idOf(e),key:keys.get(e.ref),preview:null,duration:0,kind:viewKind(e.name),editable:false})
    stage.hidden=false
    main().classList.add('mlPlaying')
    // The content area shows the viewer (also while browsing, voice off).
    layout.viewer?.(true)
    msg.hidden=true; setMedia(null)
    ltName.textContent=safe(e.name)
    ltSub.textContent=`Channel file${e.modified?`, ${day(e.modified)}`:''}`
    metaBug.textContent='Channel file'
    syncBack(); trans.hidden=true
    actions()
    render()
    if(!viewer.kind) return refuse()
    const info=await ask('info',e.ref)
    if(mine!==viewer.seq) return
    if(e.size>MEMORY_MAX && !info.preview){
      vhint.textContent=`${bytes(e.size)}, loads when you press play`
      return stageMessage({icon:'download',title:`Play downloads the whole ${bytes(e.size)} file first`,
        text:'It’s kept in a private, encrypted cache while you watch and removed when you leave the server.',
        acts:[wallBtn('Load and play',()=>void load(e,mine)),wallBtn('Cancel',()=>closeViewer(),false)]})
    }
    await load(e,mine)
  }
  function refuse(){
    stageMessage({icon:'file',title:'No preview for this kind of file',text:'Soundstage doesn’t open SVG, HTML, PDF or programs inside the app. Save it to look at it.',
      acts:[wallBtn('Save to this PC',()=>save())]})
    vhint.textContent=bytes(viewer.entry.size)
  }
  async function load(e,mine){
    const loading=el('div',{class:'oa-load'},el('i'))
    const sub=el('span')
    const box=stageMessage({title:`Loading ${safe(e.name)}`,load:loading,acts:[wallBtn('Cancel',()=>closeViewer(),false)]})
    box.insertBefore(el('p',{},sub),loading)
    const progress=(n)=>{ sub.textContent=`${bytes(n)} of ${bytes(e.size)}`; loading.firstChild.style.width=`${Math.floor(n/Math.max(1,e.size)*100)}%` }
    progress(0)
    const p=await ask('preview',e.ref)
    if(mine!==viewer.seq) return
    if(p.error){ return stageMessage({icon:'circle-alert',plain:false,title:'This file didn’t open',text:p.error,detail:p.detail,acts:[wallBtn(viewer.live?'Back to live stream':'Close file',()=>closeViewer())]}) }
    if(p.mode==='none'){ return stageMessage({icon:'file',title:'This file can’t be shown here',text:p.reason,acts:[wallBtn('Save to this PC',()=>save())]}) }
    viewer.preview=p
    try {
      const head=await readRange(e.ref,0,Math.min(e.size,4096))
      if(mine!==viewer.seq) return
      const type=sniff(head)
      if(!type) return refuse()
      viewer.type=type
      if(p.mode==='memory'){
        // ≤ 64 MB: in memory, read in 4 MB parts as they arrive.
        const parts=[head], got=()=>parts.reduce((n,x)=>n+x.length,0)
        progress(head.length)
        for(let at=head.length;at<e.size;){
          const stop=Math.min(e.size,at+CHUNK)
          parts.push(await readRange(e.ref,at,stop)); at=stop
          if(mine!==viewer.seq) return
          progress(got())
        }
        const blob=new Blob(parts,{type:type.type})
        if(type.kind==='image') return await showImage(blob,mine)
        return await showMedia({blob,type,mine,e})
      }
      // Larger: streamed from the encrypted cache over ssmedia:// (Range).
      const poll=setInterval(async()=>{ const i=await ask('info',e.ref); if(mine===viewer.seq && i.preview) progress(i.preview.received); else clearInterval(poll) },500)
      viewer.poll=poll
      return await showMedia({url:p.url,type,mine,e})
    } catch (err) {
      if(mine!==viewer.seq) return
      stageMessage({icon:'circle-alert',plain:false,title:'This file didn’t open',text:String(err?.message || err).slice(0,200),detail:err?.detail,acts:[wallBtn('Save to this PC',()=>save()),wallBtn(viewer.live?'Back to live stream':'Close file',()=>closeViewer(),false)]})
    }
  }
  async function showImage(blob,mine){
    // img-src allows data: only (no blob:): a raster image, checked above.
    const url=await new Promise((resolve,reject)=>{ const r=new FileReader(); r.onload=()=>resolve(r.result); r.onerror=()=>reject(r.error); r.readAsDataURL(blob) })
    if(mine!==viewer.seq) return
    const img=el('img',{alt:safe(viewer.entry.name),decoding:'async'})
    img.onload=()=>{
      if(mine!==viewer.seq) return
      msg.hidden=true
      metaBug.textContent=`Channel image, ${img.naturalWidth}×${img.naturalHeight}`
      const thumb=thumbFrom(img,img.naturalWidth,img.naturalHeight)
      const prev=facts.get(currentRef())?.on
      noteLocal(viewer.entry,{on:prev==='saved'||prev==='uploaded'?prev:'played',w:img.naturalWidth,h:img.naturalHeight,...(thumb?{thumb}:{})})
      renderList()
    }
    img.onerror=()=>{ if(mine===viewer.seq) refuse() }
    img.src=url
    setMedia(img)
    viewer.kindShown='image'
    actions()
  }
  async function nativeDecodes(vt){
    try {
      const config=await vt.getDecoderConfig()
      return !!config && !!(await VideoDecoder.isConfigSupported(config)).supported
    } catch { return false }
  }
  async function probe(MB,source){
    const input=new MB.Input({source,formats:MB.ALL_FORMATS})
    const vt=await input.getPrimaryVideoTrack(), at=await input.getPrimaryAudioTrack()
    return {input,vt,at}
  }
  async function showMedia({blob,url,type,mine,e}){
    let mb=null, decodeNote=''
    // MP4/MOV: look at the video codec first. H.265 that this PC can't decode
    // in <video> plays through @hevcjs on a canvas instead.
    if(type.kind==='video' && type.container==='mp4'){
      const MB=await media()
      const source=blob?new MB.BlobSource(blob):new (MB.CustomSource ?? MB.StreamSource)({getSize:()=>e.size,read:(s,x)=>readRange(e.ref,s,x)})
      const pr=await probe(MB,source)
      if(mine!==viewer.seq) return pr.input.dispose?.()
      if(pr.vt?.codec==='hevc'){
        // Asked of the platform decoder itself: once @hevcjs is registered,
        // track.canDecode() is true either way.
        if(!await nativeDecodes(pr.vt)){
          try { await hevcDecoder() } catch { /* reported below */ }
          if(!(await pr.vt.canDecode().catch(()=>false))) {
            pr.input.dispose?.()
            return cantDecode()
          }
          mb={MB,...pr}; decodeNote='H.265, decoded by Soundstage'
        } else pr.input.dispose?.()
      } else pr.input.dispose?.()
    }
    let player
    if(mb){
      const canvas=el('canvas',{'aria-label':safe(e.name)})
      player=await canvasPlayer(mb.MB,mb.input,mb.vt,mb.at,canvas)
      if(mine!==viewer.seq) return player.destroy()
      setMedia(canvas)
      viewer.engine='hevcjs'
    }else{
      const node=el(type.kind==='audio'?'audio':'video',{playsInline:true,preload:'auto'})
      const src=blob?URL.createObjectURL(blob):url
      if(blob) viewer.url=src
      player=nativePlayer(node)
      const ready=new Promise((resolve,reject)=>{ node.addEventListener('loadedmetadata',resolve,{once:true}); node.addEventListener('error',()=>reject(node.error),{once:true}) })
      node.src=src
      setMedia(node)
      // A video whose picture <video> can't decode loads as sound only.
      try { await ready; if(type.kind==='video' && !node.videoWidth) throw new Error('no picture') } catch {
        if(mine!==viewer.seq) return
        player.destroy()
        // <video> refused it (codec or container): try the decoder path.
        if(type.kind==='video'){
          try {
            const MB=await media()
            const source=blob?new MB.BlobSource(blob):new (MB.CustomSource ?? MB.StreamSource)({getSize:()=>e.size,read:(s,x)=>readRange(e.ref,s,x)})
            const pr=await probe(MB,source)
            if(pr.vt?.codec==='hevc') await hevcDecoder().catch(()=>{})
            if(pr.vt && await pr.vt.canDecode().catch(()=>false)){
              const canvas=el('canvas',{'aria-label':safe(e.name)})
              player=await canvasPlayer(MB,pr.input,pr.vt,pr.at,canvas)
              if(mine!==viewer.seq) return player.destroy()
              setMedia(canvas); viewer.engine='mediabunny'
              if(pr.vt.codec==='hevc'){ viewer.engine='hevcjs'; decodeNote='H.265, decoded by Soundstage' }
            } else { pr.input.dispose?.(); return cantDecode() }
          } catch { return cantDecode() }
        } else return cantDecode()
      }
      viewer.engine??='native'
      if(type.kind==='audio'){
        stageMessage({icon:'music',title:safe(e.name),text:'Audio file'})
        msg.querySelector('.acts')?.remove()
      }
    }
    if(mine!==viewer.seq) return player.destroy()
    viewer.player=player
    viewer.kindShown=type.kind
    if(type.kind!=='audio') msg.hidden=true
    clearInterval(viewer.poll)
    const p=player
    viewer.duration=p.duration
    const h=p.height
    metaBug.textContent=type.kind==='audio'?'Channel audio file':`Channel file${h?`, ${h>=2160?'4K':h+'p'}`:''}${decodeNote?`, ${decodeNote}`:''}`
    for(const t of ['timeupdate','play','pause','progress','durationchange']) p.on(t,()=>{ if(viewer.player===p){ viewer.duration=p.duration; paint() } })
    p.on('ended',()=>{ if(viewer.player===p){ paint(); backBtn.focus() } })
    let thumbed=false
    const grab=()=>{
      if(thumbed || viewer.player!==p || type.kind==='audio') return
      thumbed=true
      const t=p.width && p.height ? thumbFrom(p.element,p.width,p.height) : null
      const prev=facts.get(currentRef())?.on
      noteLocal(viewer.entry,{on:prev==='saved'||prev==='uploaded'?prev:'played',dur:Math.round(p.duration),w:p.width,h:p.height,...(t?{thumb:t}:{})})
      renderList()
    }
    p.on('loadeddata',grab)
    if(p.element.tagName==='CANVAS' || p.element.readyState>=2) grab()
    trans.hidden=false
    applyVolume()
    actions()
    paint()
    renderList()
    await p.play()
    paint()
  }
  function cantDecode(){
    const linux=/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)
    viewer.editable=false; actions()
    stageMessage({icon:'film',plain:false,title:'This PC can’t play this video here',
      text:linux?'Soundstage on Linux can’t play this video’s format. Save it and open it in your video player.':'Your graphics card doesn’t decode this video’s format in Soundstage. Save it and open it in your video player.',
      acts:[wallBtn('Save to this PC',()=>save()),wallBtn(viewer.live?'Back to live stream':'Close file',()=>closeViewer(),false)]})
  }
  function actions(){
    const e=viewer.entry
    if(!e) return
    const editor=window.soundstageEditor
    editBtn.hidden=!(editor && typeof editor.open==='function' && viewer.player && viewer.kindShown==='video')
    const fact=facts.get(e.ref)
    vhint.textContent=fact?.on==='saved'?`Saved on this PC, ${bytes(e.size)}`:bytes(e.size)
    delBtn.disabled=busy==='delete'
  }
  editBtn.onclick=()=>{
    const e=viewer.entry, ref=viewer.preview?.ref ?? e?.ref, editor=window.soundstageEditor
    if(!e || !ref || typeof editor?.open!=='function') return
    viewer.player?.pause()
    viewer.handedOff=true
    // Hand-off: a copy is edited; the channel file stays as it is.
    editor.open({source:'channel-file',ref,name:e.name,size:e.size,type:viewer.type?.type ?? '',channel:e.channelName,modified:e.modified ?? null,
      read:(start,end)=>{ if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end>e.size || end<=start) return Promise.reject(new Error('Invalid range.')); return readRange(ref,start,end) },
      getSize:()=>e.size})
  }
  function currentRef(){ return entries().find(x=>idOf(x)===viewer.id)?.ref ?? null }
  async function save(part){
    if(saving) return
    const entry=part?.entry ?? viewer.entry, ref=part?{resume:part.ref}:currentRef()
    if(!ref){ vhint.textContent='List again, then save.'; return }
    if(interrupted && !part){ layout.show(true); cards.querySelector('button')?.focus();return }
    saving=entry; footMsg=null; result=null; renderFoot()
    const mine=gen, r=await ask('save',ref)
    if(mine!==gen) return
    saving=null; interrupted=r.partial?{...r.partial,entry}:null
    if(r.error || interrupted){
      if(!shown) layout.show(true)
      if(r.error && (!interrupted || r.detail)) footMsg={text:'',errors:[r]}
      if(viewer.entry===entry) vhint.textContent=r.error || 'Download stopped.'
    }else if(!r.cancelled){
      const current=entries().find(e=>idOf(e)===idOf(entry))
      if(current && keys.has(current.ref)) noteLocal(current,{on:'saved'})
      const text=`Saved ${safe(r.name)} on this PC, ${bytes(r.size)}`
      if(viewer.entry===entry) vhint.textContent=text
      else notify(text)
      renderList()
    }
    renderFoot()
  }
  saveBtn.onclick=()=>save()
  delBtn.onclick=()=>{
    const ref=currentRef(), e=ref && byRef(ref)
    if(!e){ vhint.textContent='List again, then delete.'; return }
    confirmDelete([e],{onDone:deleted=>{ if(deleted.has(ref)) closeViewer() }})
  }
  viewer.relist=()=>{ actions() }
  // Each preview is closed with its viewer (main frees the RAM copy or the
  // encrypted cache file); one handed to the editor stays until leave.
  function teardownPlayer(){
    clearInterval(viewer.poll)
    if(viewer.preview?.ref && !viewer.handedOff) void ask('close',viewer.preview.ref)
    viewer.handedOff=false
    viewer.player?.destroy(); viewer.player=null
    if(viewer.url){ URL.revokeObjectURL(viewer.url); viewer.url=null }
    viewer.engine=null; viewer.kindShown=null; viewer.type=null
    if(document.fullscreenElement===prog) void document.exitFullscreen().catch(()=>{})
  }
  function closeViewer(){
    if(!viewer.open) return
    viewer.seq++
    teardownPlayer()
    setMedia(null); msg.hidden=true
    const id=viewer.id
    Object.assign(viewer,{open:false,entry:null,id:null,preview:null,live:''})
    stage.hidden=true
    main().classList.remove('mlPlaying')
    layout.viewer?.(false)
    unmuteLive()
    renderList()
    const r=entries().find(e=>idOf(e)===id)
    const n=r && $('mlRow-'+r.ref)
    if(n && shown){ focusKey=r.ref; n.tabIndex=0; n.focus() } else if(!main().hidden) $('snFiles')?.focus()
  }
  const main=()=>document.querySelector('main')
  // Leaving the call view ends the file (it has no other place to play).
  new MutationObserver(()=>{ if(viewer.open && !main().classList.contains('inCall')) closeViewer() }).observe(main(),{attributes:true,attributeFilter:['class']})

  // ---- column visibility, app hooks
  function toggle(){ layout.show(!shown) }
  function column_(on){
    const was=shown
    shown=!!on
    column.hidden=!shown
    if(shown && !was){
      if(!viewing) viewing=here?.id ?? null
      // Opening Files is the user's press: list now (listing only).
      if(!list && busy!=='scan' && viewing) void scan()
      else { render(); void refreshPartials() }
      if(!column.contains(document.activeElement)) listEl.focus({preventScroll:true})
    }
    if(!shown && was){ menuEl?.hidePopover?.() }
  }
  function update(id,name,isShown,srv,state){
    const cid=state?.channel ?? null
    if(id!==scope){
      clearDrop(); clearAsk(); transfer=null; uploading=false
      if(id) void api.files('partials',id).then(r=>{
        if(id!==scope || uploading || (!r.partials?.length && !r.reminder)) return
        if(!shown) warn('An upload stopped. Open Files to check for an incomplete copy.')
        else void refreshPartials()
      }).catch(()=>{})
    }
    const moved=here && cid && here.id!==cid
    scope=id; serverName=srv || ''
    visible=!!id && isShown
    if(moved){
      if(viewer.open) closeViewer()
      if(viewing===here.id){ viewing=cid; at=null; list=null; selected.clear(); result=null; refused.clear(); status='idle'; note.hidden=true; scanGen++; busy=busy==='scan'?null:busy }
    }
    // The voice channel you are in (the viewed chat may be another one).
    here=cid?{id:cid,name:state.channels?.find(c=>c.id===cid)?.name || name || 'channel'}:null
    if(!viewing) viewing=here?.id ?? null
    const ctx=here ? `#${here.name}` : ''
    if(ctxEl.textContent!==ctx) ctxEl.textContent=ctx
    if(shown && !moved) renderSpace()
    else if(shown) render()
  }
  function progress({id,name,bytes:b,total:t,checking,finishing,stopping:stop}){
    if(id!==scope || !uploading || transfer?.stopping) return
    if(stop) return stopping(name)
    // Don't unmount a pressed button (including a neighbouring download
    // card) between pointerdown and click, or steal keyboard focus.
    const first=!transfer
    transfer={name,bytes:b,total:t,checking,finishing}
    if(first) renderFoot()
    else paintProgress()
  }
  function reset(){
    gen++; scanGen++
    closeViewer()
    clearDrop(); clearAsk(); mark()
    menuEl?.hidePopover?.()
    if(confirmDlg.open) confirmDlg.close()
    for(const dlg of document.querySelectorAll('dialog.fx-sheet[open]')) dlg.close()
    stopped.clear(); interrupted=saving=null; scanError=null
    scope=null; here=null; viewing=null; list=null; status='idle'; selected.clear(); result=null; refused.clear(); noted.clear(); deleting.clear()
    busy=null; transfer=null; uploading=false; footMsg=null; lateUpload=null; facts.clear(); keys.clear(); note.hidden=true; kind='all'; sort='size'
    at=null; query=''; findInput.value=''
    ctxEl.textContent=''
    if(shown) layout.show(false)
    column_(false)
    // Nothing of the old server's listing stays in the page.
    render()
  }
  column.hidden=true
  stage.hidden=true
  render()
  // A picture posted to chat names its file: show it in Files (listing only).
  function reveal(name){
    if(!here) return
    const away=viewing!==here.id
    if(away){ viewing=here.id; list=null; selected.clear(); result=null }
    at=null; kind='all'
    if(!shown) layout.show(true)
    setQuery(String(name))
    if(away || !list || !entries().some(e=>e.name===name)) void scan()
  }
  // A picture posted from chat is in this channel's Files now: list again if
  // that is on screen (without a live press the list says it is out of date).
  function posted(name){
    if(!here || !shown || (viewing!==here.id && viewing!=='all')) return
    lateUpload={name,channel:here.id,folder:'/'}
    void scan({keep:true})
  }
  return {update,reset,progress,toggle,reveal,posted,column:column_,get shown(){ return shown },get viewing(){ return viewer.open },get available(){ return !!scope },closeViewer,
    escape(){ if(menuEl){ menuEl.hidePopover(); return true } if(selected.size){ clear(); return true } if(shown && at){ up(); return true } return false }}
}
