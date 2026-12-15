// Menus (#edMenu, role=menu), popovers (.ei-pop, non-modal dialogs) and
// sheets (.ei-modal > .ei-sheet, modal) inside the editor (contract §4.5):
// positioned inside .ei-app with 8 px margins, open at the pointer or under
// an anchor, flip up or left to fit; submenus open right (left if no room).
// One menu at a time. Esc closes the topmost layer only (layers.escape()).
import {icon} from './icons.js'
import {attrs,button,caret,el} from './dom.js'

const MARGIN=8
export function createLayers(app){
  const stack=[]   // {kind, node, close(restore)}
  const top=()=>stack.at(-1) ?? null
  function remove(layer){ const i=stack.indexOf(layer); if(i>=0) stack.splice(i,1) }
  // Place `node` (already in app) at app-relative x,y; flip to fit.
  function place(node,x,y,{anchor=null,alignRight=false}={}){
    const box=app.getBoundingClientRect()
    // never taller than the editor less the margins; the rest scrolls inside (CSS overflow-y:auto)
    node.style.setProperty('max-height',`${Math.max(0,Math.floor(box.height-2*MARGIN))}px`)
    const w=node.offsetWidth, h=node.offsetHeight
    let left=x, top=y
    if(anchor){
      const a=anchor.getBoundingClientRect()
      left=(alignRight ? a.right-w : a.left)-box.left
      top=a.bottom+4-box.top
      // flip above when it doesn't fit below; if neither fits, take the roomier side (then clamp)
      const below=box.height-MARGIN-(a.bottom+4-box.top), above=a.top-box.top-4-MARGIN
      if(h>below && (h<=above || above>below)) top=a.top-box.top-4-h
    } else {
      if(left+w>box.width-MARGIN) left=Math.max(MARGIN,x-w)
      if(top+h>box.height-MARGIN) top=Math.max(MARGIN,y-h)
    }
    left=Math.min(Math.max(MARGIN,left),Math.max(MARGIN,box.width-w-MARGIN))
    top=Math.min(Math.max(MARGIN,top),Math.max(MARGIN,box.height-h-MARGIN))
    node.style.left=`${Math.round(left)}px`; node.style.top=`${Math.round(top)}px`
  }
  const appPoint=(cx,cy)=>{ const b=app.getBoundingClientRect(); return [cx-b.left,cy-b.top] }

  // ---------------- menus ----------------
  let menu=null   // {layer, root, subs:[], back}
  function closeMenu({restore=true}={}){
    if(!menu) return false
    const m=menu; menu=null
    for(const s of m.subs) s.remove()
    m.root.remove(); remove(m.layer)
    m.onClose?.()
    if(restore && m.back?.isConnected) m.back.focus({preventScroll:true})
    return true
  }
  function buildMenu(items,label,level){
    const node=el('div','ei-menu'); attrs(node,{role:'menu','aria-label':label})
    for(const it of items){
      if(it.sep){ node.append(el('hr','')); continue }
      const kids=[]
      if(it.checked!==undefined) kids.push(caret('check','ei-menu__tick'))
      else if(it.icon) kids.push(icon(it.icon))
      kids.push(el('span','',it.label))
      if(it.key) kids.push(el('span','ei-menu__k',it.key))
      if(it.sub) kids.push(caret('chevron-right','ei-menu__sub'))
      const b=button('',null,...kids)
      attrs(b,{role:it.checked!==undefined?'menuitemcheckbox':'menuitem',tabindex:'-1'})
      if(it.checked!==undefined) b.setAttribute('aria-checked',String(!!it.checked))
      if(it.disabled){ b.setAttribute('aria-disabled','true'); if(it.why) b.title=it.why }
      if(it.sub){ b.setAttribute('aria-haspopup','menu'); b.setAttribute('aria-expanded','false') }
      b._item=it
      node.append(b)
    }
    node.dataset.level=String(level)
    return node
  }
  const itemsOf=node=>[...node.querySelectorAll(':scope>[role^=menuitem]')]
  function openSub(parentBtn,level){
    const m=menu; if(!m) return null
    // close deeper subs
    while(m.subs.length>level){ const s=m.subs.pop(); s._from?.setAttribute('aria-expanded','false'); s.remove() }
    const it=parentBtn._item
    const sub=buildMenu(it.sub,it.label,level+1)
    sub._from=parentBtn
    app.append(sub)
    const b=parentBtn.getBoundingClientRect(), box=app.getBoundingClientRect(), w=sub.offsetWidth, h=sub.offsetHeight
    let left=b.right+2-box.left
    if(left+w>box.width-MARGIN) left=b.left-2-w-box.left
    let top=b.top-6-box.top
    if(top+h>box.height-MARGIN) top=box.height-MARGIN-h
    sub.style.left=`${Math.round(Math.max(MARGIN,left))}px`; sub.style.top=`${Math.round(Math.max(MARGIN,top))}px`
    parentBtn.setAttribute('aria-expanded','true')
    m.subs.push(sub)
    wireMenu(sub,level+1)
    return sub
  }
  function activate(b,level){
    const it=b._item
    if(!it || b.getAttribute('aria-disabled')==='true') return
    if(it.sub){ const s=openSub(b,level); itemsOf(s).find(x=>x.getAttribute('aria-disabled')!=='true')?.focus(); return }
    closeMenu({restore:!it.keepFocus})
    it.run?.()
  }
  function wireMenu(node,level){
    node.addEventListener('click',e=>{ const b=e.target.closest('[role^=menuitem]'); if(b) { e.stopPropagation(); activate(b,level) } })
    node.addEventListener('pointerover',e=>{
      const b=e.target.closest('[role^=menuitem]'); if(!b) return
      if(document.activeElement!==b) b.focus({preventScroll:true})
      const m=menu; if(!m) return
      if(b._item?.sub){ if(b.getAttribute('aria-expanded')!=='true') openSub(b,level) }
      else while(m.subs.length>level){ const s=m.subs.pop(); s._from?.setAttribute('aria-expanded','false'); s.remove() }
    })
    node.addEventListener('contextmenu',e=>e.preventDefault())
    node.addEventListener('keydown',e=>{
      const list=itemsOf(node), i=list.indexOf(document.activeElement)
      const d={ArrowDown:1,ArrowUp:-1}[e.key]
      e.stopPropagation()
      if(d){ e.preventDefault(); list[(i+d+list.length)%list.length]?.focus(); return }
      if(e.key==='Home'||e.key==='End'){ e.preventDefault(); (e.key==='Home'?list[0]:list.at(-1))?.focus(); return }
      if(e.key==='ArrowRight' && list[i]?._item?.sub){ e.preventDefault(); activate(list[i],level); return }
      if(e.key==='ArrowLeft' && level>0){ e.preventDefault(); const m=menu; const s=m.subs.pop(); const from=s._from; from.setAttribute('aria-expanded','false'); s.remove(); from.focus(); return }
      if(e.key==='Enter'||e.key===' '){ e.preventDefault(); if(list[i]) activate(list[i],level); return }
      if(e.key==='Escape'){ e.preventDefault(); escape(); return }
      if(e.key==='Tab'){ e.preventDefault(); closeMenu() }
    })
  }
  // at: {x,y} client point, or {anchor: element}
  function openMenu(items,label,at,{back=document.activeElement,id='edMenu',onClose=null}={}){
    closeMenu({restore:false})
    const root=buildMenu(items,label,0); root.id=id
    app.append(root)
    if(at.anchor) place(root,0,0,{anchor:at.anchor,alignRight:!!at.alignRight})
    else { const [x,y]=appPoint(at.x,at.y); place(root,x,y) }
    const layer={kind:'menu',close:()=>closeMenu()}
    menu={layer,root,subs:[],back,onClose}
    stack.push(layer)
    wireMenu(root,0)
    itemsOf(root).find(x=>x.getAttribute('aria-disabled')!=='true')?.focus({preventScroll:true})
    return root
  }

  // ---------------- popovers ----------------
  // build(close) -> node (.ei-pop). Anchored under `anchor`; one at a time.
  let pop=null
  function closePop({restore=true}={}){
    if(!pop) return false
    const p=pop; pop=null
    p.node.remove(); remove(p.layer)
    p.anchor?.setAttribute('aria-expanded','false')
    p.onClose?.()
    if(restore && p.back?.isConnected) p.back.focus({preventScroll:true})
    return true
  }
  function openPop(node,{anchor,key,onClose=null,back=anchor}){
    closeMenu({restore:false}); closePop({restore:false})
    app.append(node)
    place(node,0,0,{anchor})
    anchor?.setAttribute('aria-expanded','true')
    const layer={kind:'pop',close:()=>closePop()}
    pop={node,anchor,key,layer,onClose,back}
    stack.push(layer)
    node.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); escape() } })
    return node
  }
  const popKey=()=>pop?.key ?? null
  // Re-place under the anchor; with no visible anchor, keep the layer where it is but inside the editor.
  const reposition=()=>{
    if(pop) pop.anchor?.isConnected && pop.anchor.getClientRects().length ? place(pop.node,0,0,{anchor:pop.anchor}) : keepIn(pop.node)
    if(menu) for(const n of [menu.root,...menu.subs]) keepIn(n)
  }
  function keepIn(node){
    const box=app.getBoundingClientRect()
    node.style.setProperty('max-height',`${Math.max(0,Math.floor(box.height-2*MARGIN))}px`)
    const w=node.offsetWidth, h=node.offsetHeight
    const left=Math.min(Math.max(MARGIN,parseFloat(node.style.left)||0),Math.max(MARGIN,box.width-w-MARGIN))
    const top=Math.min(Math.max(MARGIN,parseFloat(node.style.top)||0),Math.max(MARGIN,box.height-h-MARGIN))
    node.style.left=`${Math.round(left)}px`; node.style.top=`${Math.round(top)}px`
  }
  // The editor changes size under an open layer (window resize, the side column, a splitter):
  // re-place it against #edApp so nothing ends up under .ei-app's overflow clip.
  new ResizeObserver(()=>reposition()).observe(app)

  // ---------------- sheets ----------------
  // Modal: dim + sheet; focus is trapped; Esc closes unless `sticky` returns true.
  function openSheet(sheet,{onEscape=null,back=document.activeElement}={}){
    closeMenu({restore:false}); closePop({restore:false})
    const dim=el('div','ei-dim')
    const modal=el('div','ei-modal',dim,sheet)
    app.append(modal)
    const layer={kind:'sheet',modal,close:null}
    const close=()=>{ if(!modal.isConnected) return; modal.remove(); remove(layer); if(back?.isConnected) back.focus({preventScroll:true}) }
    layer.close=()=>{ if(onEscape) return onEscape(); close() }
    dim.addEventListener('click',()=>layer.close())
    modal.addEventListener('keydown',e=>{
      if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); layer.close(); return }
      if(e.key!=='Tab') return
      const f=[...sheet.querySelectorAll('button:not(:disabled),[tabindex="0"],input,select')].filter(n=>n.checkVisibility?.() ?? true)
      if(!f.length) return
      const i=f.indexOf(document.activeElement)
      if(e.shiftKey && i<=0){ e.preventDefault(); f.at(-1).focus() }
      else if(!e.shiftKey && i===f.length-1){ e.preventDefault(); f[0].focus() }
    })
    stack.push(layer)
    return {close,modal}
  }
  // A small confirm sheet: title, text, [cancel, ok]. Resolves true / false.
  function confirm({title,text,ok,cancel='Cancel',danger=false}){
    return new Promise(resolve=>{
      const no=button('oa-btn','',cancel), yes=button('oa-btn oa-btn--primary','',ok)
      const h=el('h2','',title); h.id='edConfirmT'
      const sheet=el('div','ei-sheet ei-confirm',el('div','ei-sheet__hd',h),el('div','ei-sheet__bd',el('p','ei-confirm__p',text)),el('div','ei-sheet__ft',el('small',''),no,yes))
      attrs(sheet,{role:'alertdialog','aria-modal':'true','aria-labelledby':'edConfirmT'})
      if(danger) sheet.dataset.danger='1'
      let done=false
      const s=openSheet(sheet,{onEscape:()=>finish(false)})
      function finish(v){ if(done) return; done=true; s.close(); resolve(v) }
      no.onclick=()=>finish(false); yes.onclick=()=>finish(true)
      no.focus()
    })
  }

  // Esc: the topmost layer only. true when something closed.
  function escape(){
    const l=top()
    if(!l) return false
    l.close()
    return true
  }
  function closeAll(){ closeMenu({restore:false}); closePop({restore:false}); for(const l of [...stack].reverse()) if(l.kind==='sheet') l.modal.remove(); stack.length=0 }
  // A pointer press outside the open menu / popover closes it.
  app.addEventListener('pointerdown',e=>{
    if(menu && !menu.root.contains(e.target) && !menu.subs.some(s=>s.contains(e.target))) closeMenu({restore:false})
    if(pop && !pop.node.contains(e.target) && !pop.anchor?.contains(e.target) && !e.target.closest?.('.ei-speedbar')) closePop({restore:false})
  },true)
  return {openMenu,closeMenu,openPop,closePop,popKey,reposition,openSheet,confirm,escape,closeAll,
    get menuOpen(){ return !!menu },get popOpen(){ return !!pop },get sheetOpen(){ return stack.some(l=>l.kind==='sheet') },get any(){ return stack.length>0 }}
}
