// Appearance & personalization: theme, density, chat font scale, 12/24-hour
// timestamps and the channel list width. A classic script in <head>, so the
// saved look is on <html> before the first paint (no flash of the default
// theme). Stored in soundstage.appearance.v1 only after the user changes
// something; unreadable, partial or wrong-typed storage falls back to the
// defaults field by field and never throws. app.js reads message times
// through window.soundstageAppearance.time().
'use strict'
;(()=>{
const storageEntry='soundstage.appearance.v1'
const THEMES=['dark','onyx','ash'], DENSITIES=['compact','default','spacious'], SCALES=[90,100,110,120]
const MIN=196, MAX=340
const defaults=Object.freeze({theme:'dark',density:'default',fontScale:100,clock24:false,sidebarWidth:240})
function clean(value){
  const v=value && typeof value==='object' ? value : {}
  const width=Math.round(Number(v.sidebarWidth))
  return {
    theme:THEMES.includes(v.theme) ? v.theme : defaults.theme,
    density:DENSITIES.includes(v.density) ? v.density : defaults.density,
    fontScale:SCALES.includes(v.fontScale) ? v.fontScale : defaults.fontScale,
    clock24:typeof v.clock24==='boolean' ? v.clock24 : defaults.clock24,
    sidebarWidth:typeof v.sidebarWidth==='number' && Number.isFinite(width) ? Math.min(MAX,Math.max(MIN,width)) : defaults.sidebarWidth
  }
}
let current
try {
  const data=JSON.parse(localStorage.getItem(storageEntry) ?? 'null')
  current=data?.v===1 ? clean(data) : {...defaults}
} catch { current={...defaults} }

const root=document.documentElement, listeners=new Set()
const clocks={
  12:new Intl.DateTimeFormat([],{hour:'2-digit',minute:'2-digit',hour12:true}),
  24:new Intl.DateTimeFormat([],{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
}
const time=at=>clocks[current.clock24?24:12].format(at)
function apply(){
  root.dataset.theme=current.theme
  root.dataset.density=current.density
  root.dataset.fontScale=String(current.fontScale)
  root.dataset.clock=current.clock24?'24':'12'
  root.style.setProperty('--ap-sidebar-w',current.sidebarWidth+'px')
}
apply()
// Every <time data-at> (message times, the settings preview) follows the clock.
function retime(){
  for(const node of document.querySelectorAll('time[data-at]')) node.textContent=time(Number(node.dataset.at))
}
function set(changes,persist=true){
  const before=current
  current=clean({...current,...changes})
  // A chat read to the end stays at the end when spacing or text size changes.
  const log=document.getElementById('messages')
  const pinned=log && log.clientHeight>0 && log.scrollHeight-log.scrollTop-log.clientHeight<90
  if(before.theme!==current.theme){
    // One frame without colour transitions, so a switch never cross-fades.
    root.classList.add('apSwitching')
    requestAnimationFrame(()=>requestAnimationFrame(()=>root.classList.remove('apSwitching')))
  }
  apply()
  if(pinned && (before.density!==current.density || before.fontScale!==current.fontScale)) log.scrollTop=log.scrollHeight
  if(before.clock24!==current.clock24) retime()
  if(persist) try { localStorage.setItem(storageEntry,JSON.stringify({v:1,...current})) } catch { /* memory only */ }
  for(const fn of listeners) fn(current)
  return {...current}
}
Object.defineProperty(window,'soundstageAppearance',{value:Object.freeze({
  defaults,get:()=>({...current}),set:changes=>set(changes),time,
  onchange:fn=>{listeners.add(fn);return ()=>listeners.delete(fn)}
})})

const el=(tag,props={},...children)=>{
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && !k.startsWith('aria') && k!=='role') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...children)
  return node
}
const describe={
  dark:['Dark','Broadcast navy'],
  onyx:['Onyx','True black for OLED'],
  ash:['Ash','Light, for bright rooms']
}
// Settings › Appearance. Native radio groups: Arrow keys move and apply.
function mountSettings(pane){
  const controls={}
  // Ids apTheme, apDensity, apFont, apTime anchor Settings search (ui/settings-index.js).
  const group=(legend,name,options,hint,id)=>{
    const box=el('fieldset',{class:'apSection',...(id?{id}:{})},el('legend',{text:legend}))
    const row=el('div',{class:'apSeg'})
    controls[name]=options.map(([value,label])=>{
      const input=el('input',{type:'radio',name:'ap'+name,value:String(value)})
      row.append(el('label',{},input,el('span',{text:label})))
      return input
    })
    box.append(row)
    if(hint) box.append(el('p',{class:'apHint',text:hint}))
    return box
  }
  const themes=el('fieldset',{class:'apSection',id:'apTheme'},el('legend',{text:'Theme'}))
  const cards=el('div',{class:'apThemes'})
  controls.theme=THEMES.map(theme=>{
    const [name,note]=describe[theme]
    const input=el('input',{type:'radio',name:'aptheme',value:theme,id:'apTheme-'+theme,'aria-describedby':'apThemeNote-'+theme})
    const preview=el('span',{class:'apPreview','data-preview':theme,'aria-hidden':'true'},
      el('i',{class:'r'}),el('i',{class:'s'},el('i'),el('i'),el('i')),el('i',{class:'m'},el('i'),el('i'),el('i',{class:'c'})))
    cards.append(el('label',{class:'apTheme'},input,preview,el('b',{text:name}),el('small',{id:'apThemeNote-'+theme,text:note})))
    return input
  })
  themes.append(cards)
  const example=new Date(2026,0,1,14,5)
  const clockHint=group('Timestamps','clock24',[[false,'12-hour'],[true,'24-hour']],' ','apTime')
  const grid=el('div',{class:'apGrid'},
    group('Density','density',[['compact','Compact'],['default','Default'],['spacious','Spacious']],'Message and channel list spacing.','apDensity'),
    group('Chat font size','fontScale',SCALES.map(s=>[s,s+'%']),'Messages, message box, channel names.','apFont'),
    clockHint)
  const width=el('input',{type:'range',id:'apWidth',min:String(MIN),max:String(MAX),step:'2'})
  const widthOut=el('output',{for:'apWidth',id:'apWidthValue'})
  const reset=el('button',{type:'button',id:'apWidthReset',text:'Reset'})
  grid.append(el('div',{class:'apSection'},
    el('label',{class:'apLabel',for:'apWidth',text:'Channel list width'},widthOut),
    el('div',{class:'apWidth'},width,reset),
    el('p',{class:'apHint',text:'Or drag its edge · double-click resets.'})))
  const now=Date.now()
  const sample=el('div',{class:'apSample','aria-label':'Preview',role:'img'},
    el('div',{class:'message'},el('span',{class:'avatar tint2','aria-hidden':'true',text:'RI'}),
      el('div',{},el('b',{text:'Riley'}),el('time',{'data-at':String(now),text:time(now)}),
        el('p',{text:'Design crit at 8? I’ll share the new mockups.'}))))
  pane.append(themes,grid,el('div',{class:'apSection'},el('span',{class:'apLabel',text:'Preview'}),sample))
  for(const [name,inputs] of Object.entries(controls)) for(const input of inputs) input.addEventListener('change',()=>{
    if(!input.checked) return
    const raw=input.value
    set({[name]:name==='fontScale'?Number(raw):name==='clock24'?raw==='true':raw})
  })
  width.addEventListener('input',()=>set({sidebarWidth:Number(width.value)},false))
  width.addEventListener('change',()=>set({sidebarWidth:Number(width.value)}))
  reset.addEventListener('click',()=>set({sidebarWidth:defaults.sidebarWidth}))
  const sync=v=>{
    for(const [name,inputs] of Object.entries(controls)) for(const input of inputs) input.checked=input.value===String(v[name])
    clockHint.querySelector('.apHint').textContent=`Messages show ${time(example)}. Updates right away.`
    width.value=String(v.sidebarWidth); widthOut.textContent=v.sidebarWidth+' px'
    reset.disabled=v.sidebarWidth===defaults.sidebarWidth
  }
  listeners.add(sync); sync(current)
}
// A 4 px splitter on the channel list's right edge: drag, Arrow keys, or
// double-click for the default. CSS clamps the width so chat keeps 480 px;
// what is stored is the width actually shown.
function mountResizer(main,sidebar){
  const grip=el('div',{id:'sidebarResizer',role:'separator',tabIndex:0,'aria-orientation':'vertical','aria-controls':'sidebar',
    'aria-label':'Channel list width','aria-valuemin':String(MIN),'aria-valuemax':String(MAX),
    title:'Drag to resize the channel list · double-click to reset'})
  sidebar.after(grip)
  const shown=()=>Math.round(sidebar.getBoundingClientRect().width)
  const show=()=>{
    const w=shown() || current.sidebarWidth
    // Below the seed's narrowest list (222 px) the voice panel tightens so your name stays readable.
    sidebar.classList.toggle('apNarrow',w<222)
    grip.setAttribute('aria-valuenow',String(w)); grip.setAttribute('aria-valuetext',w+' pixels')
  }
  // Apply live (memory only), then settle on what the layout allowed.
  const resize=(width,persist)=>{
    set({sidebarWidth:width},false)
    const w=shown()
    if(w && w!==current.sidebarWidth) set({sidebarWidth:w},false)
    if(persist) set({})
    show()
  }
  let drag=null
  grip.addEventListener('pointerdown',e=>{
    if(e.button!==0) return
    e.preventDefault()
    grip.setPointerCapture(e.pointerId)
    drag={x:e.clientX,width:shown(),start:current.sidebarWidth,id:e.pointerId}
    grip.classList.add('dragging'); root.classList.add('apResizing')
  })
  grip.addEventListener('pointermove',e=>{
    if(drag?.id===e.pointerId) resize(Math.min(MAX,Math.max(MIN,Math.round(drag.width+e.clientX-drag.x))),false)
  })
  const end=e=>{
    if(drag?.id!==e.pointerId) return
    const moved=current.sidebarWidth!==drag.start
    drag=null
    grip.classList.remove('dragging'); root.classList.remove('apResizing')
    // A plain click changes nothing and writes nothing.
    if(moved) set({})
  }
  grip.addEventListener('pointerup',end)
  grip.addEventListener('pointercancel',end)
  grip.addEventListener('lostpointercapture',end)
  grip.addEventListener('dblclick',()=>{ if(current.sidebarWidth!==defaults.sidebarWidth) resize(defaults.sidebarWidth,true) })
  grip.addEventListener('keydown',e=>{
    const step=e.shiftKey?32:8, w=shown()
    const next={ArrowLeft:w-step,ArrowRight:w+step,Home:MIN,End:MAX}[e.key]
    if(next===undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    if(Math.min(MAX,Math.max(MIN,next))!==current.sidebarWidth) resize(Math.min(MAX,Math.max(MIN,next)),true)
  })
  listeners.add(()=>{ if(!drag) show() })
  new ResizeObserver(show).observe(sidebar)
}
document.addEventListener('DOMContentLoaded',()=>{
  const pane=document.getElementById('settingsAppearance'), main=document.querySelector('main'), sidebar=document.getElementById('sidebar')
  if(pane) mountSettings(pane)
  if(main && sidebar) mountResizer(main,sidebar)
},{once:true})
})()
