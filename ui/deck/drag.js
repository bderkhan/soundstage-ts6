// Dragging for the Sound Deck: squares, tabs, and anything the library lets go
// over a deck. Pointer events, not HTML drag and drop, so the chip, Esc and the
// "what will happen" text are ours. Files from the desktop arrive as native
// drops and are handled in view.js.
//
//   // in the library, on pointerdown of a row:
//   beginDrag(e,{kind:'sound',sound,name,thumb})
//   beginDrag(e,{kind:'control',action,args,name,thumb})
//   beginDrag(e,{kind:'picture',from:'preset',ref,name,thumb})
//
// thumb is an element for the chip, or a function that makes one. Before the
// pointer has moved 6 px it is still a click, and the row's own click handler
// runs. After that the click is swallowed.
const START=6
const zones=new Set()
let current=null

// zone: {root, over(item,x,y), leave(), drop(item,x,y)}. Returns a remover.
export function dropZone(zone){
  zones.add(zone)
  return ()=>{ zones.delete(zone); if(current?.zone===zone) current.zone=null }
}
export const dragging=()=>!!current?.live
export const cancelDrag=()=>current?.finish(false)
// Squares moved under a pointer that stands still (a tab opened, the wheel).
export const retarget=()=>current?.live && current.move()

export function beginDrag(e,item,{start,end}={}){
  if(e.button!==0 || e.isPrimary===false || current) return
  const x0=e.clientX, y0=e.clientY, id=e.pointerId
  const drag=current={live:false,zone:null,x:x0,y:y0,move,finish}
  let chip=null
  const on=[['pointermove',moved],['pointerup',up],['pointercancel',stop],['keydown',key],['blur',lost]]
  for(const [type,fn] of on) window.addEventListener(type,fn,true)

  function moved(ev){
    if(ev.pointerId!==id) return
    drag.x=ev.clientX; drag.y=ev.clientY
    if(!drag.live){
      if(Math.hypot(drag.x-x0,drag.y-y0)<START) return
      drag.live=true
      document.documentElement.classList.add('sd-dragging')
      getSelection()?.removeAllRanges()
      chip=makeChip(item)
      start?.()
    }
    move()
  }
  function move(){
    // 18 px right of the pointer and 20 px below, kept inside the window.
    if(chip){
      const left=Math.max(4,Math.min(drag.x+18,innerWidth-chip.offsetWidth-4)), top=Math.max(4,Math.min(drag.y+20,innerHeight-chip.offsetHeight-4))
      chip.style.setProperty('translate',`${Math.round(left)}px ${Math.round(top)}px`)
    }
    const under=document.elementFromPoint(drag.x,drag.y)
    const next=under ? [...zones].find(z=>z.root.contains(under)) ?? null : null
    if(drag.zone && drag.zone!==next) drag.zone.leave()
    drag.zone=next
    next?.over(item,drag.x,drag.y)
  }
  function up(ev){
    if(ev.pointerId!==id) return
    drag.x=ev.clientX; drag.y=ev.clientY
    if(drag.live) move()
    finish(true)
  }
  function stop(ev){ if(ev.pointerId===id) finish(false) }
  function lost(ev){ if(ev.target===window) finish(false) }
  function key(ev){
    if(ev.key!=='Escape' || !drag.live) return
    ev.preventDefault(); ev.stopImmediatePropagation()
    finish(false)
  }
  function finish(dropped){
    if(current!==drag) return
    current=null
    for(const [type,fn] of on) window.removeEventListener(type,fn,true)
    if(!drag.live){ end?.(false,false); return }
    document.documentElement.classList.remove('sd-dragging')
    chip?.remove()
    // The release would also click whatever is under the pointer.
    const eat=ev=>{ ev.preventDefault(); ev.stopImmediatePropagation() }
    window.addEventListener('click',eat,true)
    setTimeout(()=>window.removeEventListener('click',eat,true))
    const zone=drag.zone
    if(dropped && zone) zone.drop(item,drag.x,drag.y)
    zone?.leave()
    end?.(true,dropped && !!zone)
  }
}

function makeChip(item){
  const chip=document.createElement('div'), name=document.createElement('span')
  chip.className='sd-chip'; chip.setAttribute('aria-hidden','true')
  name.textContent=item.name ?? ''
  const thumb=typeof item.thumb==='function' ? item.thumb() : item.thumb
  if(thumb) chip.append(thumb)
  chip.append(name)
  // The top layer, so it also shows over the Settings dialog.
  chip.popover='manual'
  document.body.append(chip)
  chip.showPopover()
  return chip
}
