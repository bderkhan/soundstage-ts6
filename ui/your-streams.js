// Your streams (Wave 031 SPEC §3, plate cam-dual): what you're streaming
// right now, each with its own Stop, plus adding the second one. beta15 lets
// one person publish several streams that are watched and stopped on their
// own (measured on beta15). Our cap is 2 (a screen or window plus a camera, or
// two screens/windows) to keep upload sane, and it is said when hit.
// Built from DOM nodes only; styles: .ys in ui/call.css.
import {icon} from './icons.js'

export const CAP=2
const KIND={camera:'Camera',window:'Window',screen:'Screen',portal:'Screen'}
const display=source=>source==='window' || source==='screen' || source==='portal'

// What may be added next to `live` sources: kinds for chooseSource({only}).
export function addable(live){
  if(live.length>=CAP) return []
  if(!live.length) return undefined
  return live.some(s=>s==='camera') ? ['window','screen'] : ['window','screen','camera']
}

// open({anchor, streams:[{id, source, name, quality, watching, preview}], onStop(id),
//   onStopAll(), onAdd(kinds), onSound?()}) -> close(). One menu at a time.
let current=null
export function openYourStreams({anchor,streams,onStop,onStopAll,onAdd,onSound}){
  current?.close()
  const menu=document.createElement('div'), head=document.createElement('h5')
  menu.className='ys'; menu.setAttribute('role','menu'); menu.setAttribute('aria-label','Your streams')
  head.textContent=streams.length>1 ? `You’re streaming ${streams.length} things` : 'You’re streaming'
  menu.append(head)
  const item=(content,run,{disabled=false}={})=>{
    const b=document.createElement('button')
    b.type='button'; b.className='ys__add'; b.setAttribute('role','menuitem')
    b.append(...content)
    if(disabled) b.setAttribute('aria-disabled','true')
    else b.onclick=()=>{ close(); run() }
    return b
  }
  for(const s of streams){
    const row=document.createElement('div'), thumb=document.createElement('i'), title=document.createElement('b'), sub=document.createElement('small'), stop=document.createElement('button')
    row.className='ys__s'
    // A live thumbnail of your own preview (video only, muted, never audio).
    if(s.preview){ const v=document.createElement('video'); v.muted=true; v.autoplay=true; v.playsInline=true; v.srcObject=new MediaStream(s.preview.getVideoTracks()); thumb.append(v) }
    title.textContent=KIND[s.source] ?? 'Stream'
    sub.textContent=[s.name,s.quality,`${s.watching} watching`].filter(Boolean).join(' · ')
    stop.type='button'; stop.className='oa-btn oa-btn--sm'; stop.textContent='Stop'
    stop.setAttribute('aria-label',`Stop ${title.textContent.toLowerCase()}`)
    stop.onclick=()=>{ close(); onStop(s.id) }
    row.append(thumb,title,sub,stop)
    menu.append(row)
  }
  menu.append(document.createElement('hr'))
  const kinds=addable(streams.map(s=>s.source))
  if(!kinds?.length){
    const note=document.createElement('p')
    note.textContent=`You’re already streaming ${CAP} things. Stop one to add another.`
    menu.append(note)
  }else{
    const shows=kinds.some(display), cam=kinds.includes('camera')
    if(shows) menu.append(item([icon('plus'),'Add a window or screen'],()=>onAdd(kinds.filter(display))))
    if(cam) menu.append(item([icon('plus'),'Add camera'],()=>onAdd(['camera'])))
  }
  if(onSound) menu.append(item([icon('audioLines'),'Stream sound…'],onSound))
  if(streams.length>1){
    menu.append(document.createElement('hr'))
    menu.append(item([icon('square'),'Stop both'],onStopAll))
  }
  const foot=document.createElement('p')
  foot.textContent='Each is its own stream. People pick which to watch, and stopping one leaves the other running.'
  if(streams.length>1 || kinds?.length) menu.append(foot)
  document.body.append(menu)
  // Placed 8 px above its button, centred, kept 8 px inside the window;
  // below the button when there's no room above.
  const place=()=>{
    const a=anchor.getBoundingClientRect(), m=menu.getBoundingClientRect()
    const left=Math.min(Math.max(8,a.left+a.width/2-m.width/2),innerWidth-m.width-8)
    const top=a.top-m.height-8>=8 ? a.top-m.height-8 : Math.min(a.bottom+8,innerHeight-m.height-8)
    menu.style.left=`${Math.round(left)}px`; menu.style.top=`${Math.round(Math.max(8,top))}px`
  }
  place()
  anchor.setAttribute('aria-expanded','true')
  const outside=e=>{ if(!menu.contains(e.target) && !anchor.contains(e.target)) close() }
  const key=e=>{
    if(e.key==='Escape'){ e.preventDefault(); close(); anchor.focus() }
    else if(e.key==='ArrowDown' || e.key==='ArrowUp'){
      const all=[...menu.querySelectorAll('button:not([aria-disabled="true"])')], at=all.indexOf(document.activeElement)
      if(!all.length) return
      e.preventDefault(); all[(at+(e.key==='ArrowDown'?1:-1)+all.length)%all.length].focus()
    }
  }
  addEventListener('pointerdown',outside,true); addEventListener('keydown',key,true); addEventListener('resize',place)
  menu.querySelector('button')?.focus()
  function close(){
    if(current!==handle) return
    current=null
    removeEventListener('pointerdown',outside,true); removeEventListener('keydown',key,true); removeEventListener('resize',place)
    for(const v of menu.querySelectorAll('video')) v.srcObject=null
    menu.remove(); anchor.setAttribute('aria-expanded','false')
  }
  const handle={close}
  current=handle
  return close
}
export const closeYourStreams=()=>current?.close()
