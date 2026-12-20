// One tooltip for the voice dock, voice panel, call bar, header rack and rail
// (wave030-expanded SPEC §1.5). A control carries
//   data-tip       name line: what a click does next (Mute / Unmute ...)
//   data-tip-what  what happens; **text** is bold (never markup)
//   data-tip-key   optional key chip
//   data-tip-tone  'rec': a red dot before the name
// and no title (two tooltips would show). Shown after 400 ms of hover, at
// once on keyboard focus and while warm (800 ms after the last one hid);
// hidden on pointerdown, Esc, blur, scroll and leave. role=tooltip, and the
// control's aria-describedby points at it while it shows. The accessible
// name stays in aria-label.
const HOVER_MS=400, WARM_MS=800, GAP=8, EDGE=8

// Give a control its tooltip text (and drop its native title).
export function tip(node,{name,what='',key='',tone=''}={}){
  if(!node) return
  const set=(k,v)=>{ if(v){ if(node.getAttribute(k)!==v) node.setAttribute(k,v) } else if(node.hasAttribute(k)) node.removeAttribute(k) }
  set('data-tip',name || node.getAttribute('aria-label') || '')
  set('data-tip-what',what)
  set('data-tip-key',key)
  set('data-tip-tone',tone)
  if(node.hasAttribute('title')) node.removeAttribute('title')
}

export function installTooltips({adopt=[]}={}){
  const box=document.createElement('div'), nameLine=document.createElement('div'), whatLine=document.createElement('div')
  box.id='oaTip'; box.className='oa-tip'; box.setAttribute('role','tooltip'); box.hidden=true
  nameLine.className='oa-tip__name'; whatLine.className='oa-tip__what'
  box.append(nameLine,whatLine)
  document.body.append(box)
  let cur=null, timer=0, warmUntil=0
  const watch=new MutationObserver(()=>{ if(cur) cur.isConnected && cur.dataset.tip ? render() : hide() })

  function render(){
    const name=cur.dataset.tip, key=cur.dataset.tipKey, what=cur.dataset.tipWhat || ''
    const keyChip=key ? Object.assign(document.createElement('span'),{className:'oa-kbd',textContent:key}) : null
    nameLine.replaceChildren(document.createTextNode(name),...(keyChip?[keyChip]:[]))
    // **bold** runs as <b> text nodes.
    whatLine.replaceChildren(...what.split(/\*\*/).map((part,i)=>i%2 ? Object.assign(document.createElement('b'),{textContent:part}) : document.createTextNode(part)))
    whatLine.hidden=!what
    box.classList.toggle('is-rec',cur.dataset.tipTone==='rec')
    place()
  }
  function place(){
    const r=cur.getBoundingClientRect()
    box.style.setProperty('left','0px'); box.style.setProperty('top','0px')
    const w=box.offsetWidth, h=box.offsetHeight
    let top=r.top-GAP-h
    if(top<EDGE) top=r.bottom+GAP
    top=Math.min(top,innerHeight-EDGE-h)
    const left=Math.max(EDGE,Math.min(r.left+r.width/2-w/2,innerWidth-EDGE-w))
    box.style.setProperty('left',Math.round(left)+'px'); box.style.setProperty('top',Math.round(Math.max(EDGE,top))+'px')
  }
  function show(node){
    clearTimeout(timer)
    if(cur && cur!==node) unlink()
    cur=node
    box.hidden=false
    render()
    const ids=(node.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
    if(!ids.includes(box.id)) node.setAttribute('aria-describedby',[...ids,box.id].join(' '))
    watch.disconnect()
    watch.observe(node,{attributes:true,attributeFilter:['data-tip','data-tip-what','data-tip-key','data-tip-tone','hidden']})
  }
  function unlink(){
    if(!cur) return
    const ids=(cur.getAttribute('aria-describedby') || '').split(/\s+/).filter(id=>id && id!==box.id)
    if(ids.length) cur.setAttribute('aria-describedby',ids.join(' ')); else cur.removeAttribute('aria-describedby')
  }
  function hide(){
    clearTimeout(timer)
    if(!cur) return
    if(!box.hidden) warmUntil=Date.now()+WARM_MS
    unlink(); watch.disconnect()
    cur=null; box.hidden=true
  }
  const target=e=>e.target instanceof Element ? e.target.closest('[data-tip]') : null
  document.addEventListener('pointerover',e=>{
    const t=target(e)
    if(!t || t===cur) return
    if(cur) hide()
    clearTimeout(timer)
    const wait=Date.now()<warmUntil ? 0 : HOVER_MS
    timer=setTimeout(()=>{ if(t.isConnected && t.matches(':hover')) show(t) },wait)
  },true)
  document.addEventListener('pointerout',e=>{
    const t=target(e)
    if(!t) return
    if(e.relatedTarget instanceof Node && t.contains(e.relatedTarget)) return
    if(t===cur) hide(); else clearTimeout(timer)
  },true)
  document.addEventListener('focusin',e=>{
    const t=target(e)
    if(t && e.target.matches(':focus-visible')) show(t)
  },true)
  document.addEventListener('focusout',e=>{ if(cur && target(e)===cur) hide() },true)
  document.addEventListener('pointerdown',hide,true)
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') hide() },true)
  document.addEventListener('scroll',hide,true)
  window.addEventListener('blur',hide)
  window.addEventListener('resize',hide)

  // Controls made by other modules that still set title (rack bugs, rail
  // update button): the title becomes the tooltip's name line.
  const adoptOne=node=>{
    const t=node.getAttribute('title')
    if(!t) return
    node.removeAttribute('title')
    if(node.getAttribute('data-tip')!==t) node.setAttribute('data-tip',t)
  }
  for(const root of adopt.filter(Boolean)){
    if(root.hasAttribute('title')) adoptOne(root)
    for(const n of root.querySelectorAll('[title]')) adoptOne(n)
    new MutationObserver(list=>{ for(const m of list){
      if(m.type==='attributes') adoptOne(m.target)
      else for(const n of m.addedNodes) if(n instanceof Element){ adoptOne(n); for(const k of n.querySelectorAll('[title]')) adoptOne(k) }
    } }).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['title']})
  }
  return {hide,shown:()=>cur}
}
