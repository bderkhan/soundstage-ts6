// One stack, top right under the 52 px header, for pokes (ui/moderation.js)
// and in-app message alerts (ui/notify.js): design wave030-expanded §3 B.6 /
// B.12. Newest on top. At most 3 show when the window is 700 px tall or more
// (2 below that), then a "+N more" row that opens the rest. Each owner keeps
// its own timing: alerts leave after 7 s, pokes stay until answered.
// A manual popover, so it stays above a dialog that opens after it.
let shared=null
export function toastStack(){
  if(shared) return shared
  const box=document.createElement('div'), list=document.createElement('div'), more=document.createElement('button')
  box.id='oaToasts'; box.className='oa-toasts'; box.setAttribute('popover','manual')
  box.setAttribute('role','region'); box.setAttribute('aria-label','Notifications')
  list.className='oa-toasts__list'
  more.type='button'; more.className='oa-btn oa-btn--sm oa-btn--quiet oa-toasts__more'; more.hidden=true
  box.append(list,more)
  document.body.append(box)
  let open=false
  const room=()=>innerHeight>=700 ? 3 : 2
  function layout(){
    // A parked toast (hidden, waiting for its next message) doesn't count.
    const items=[...list.children].filter(n=>!n.hidden)
    if(!items.length){ open=false; if(box.matches(':popover-open')) box.hidePopover(); more.hidden=true; return }
    const keep=open ? items.length : room(), extra=items.length-keep
    items.forEach((n,i)=>{ n.classList.toggle('oa-toasts__off',i>=keep) })
    more.hidden=extra<=0 && !open
    more.textContent=open ? 'Show fewer' : `+${extra} more`
    more.setAttribute('aria-expanded',String(open))
    box.classList.toggle('is-open',open)
    if(!box.matches(':popover-open')) box.showPopover()
  }
  // A toast arriving while a dialog is open goes above that dialog; otherwise
  // the stack is left alone, so focus on one of its buttons is kept.
  function raise(){ if(box.matches(':popover-open') && document.querySelector('dialog[open]') && !box.contains(document.activeElement)){ box.hidePopover(); box.showPopover() } }
  more.onclick=()=>{ open=!open; layout() }
  addEventListener('resize',layout)
  shared={
    // Put a toast on top (moves it there if already shown).
    add(node){ list.prepend(node); layout(); raise() },
    remove(node){ if(node.parentNode===list){ node.remove(); layout() } },
    // Keep a hidden toast in the stack, last, for an owner that reuses one node.
    park(node){ node.hidden=true; list.append(node); layout() },
    has:node=>node.parentNode===list,
    layout,
    box,
  }
  return shared
}
