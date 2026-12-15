// Call header and side column heads (contract on-air §6.2, §7.1, M1).
// - One header row: in the call view Info, Editor, Files, AI and Search move
//   into a ⋯ menu; its items press the real buttons, so every feature keeps
//   its own opener logic.
// - Fit ladder: .fit1..fit5 classes step the header down (topic, labels,
//   compact rack, gaps, tight rack) until nothing overflows; #title keeps 96 px.
// - sideTabs(): the same Chat | People N | Files tab row and × for each side
//   column head in the call view.
import {glyph, icon} from './icons.js'

const LEVELS=['fit1','fit2','fit3','fit4','fit5']

/** @param {{$:(id:string)=>HTMLElement|null, main:HTMLElement}} o */
export function mountCallHeader({$,main}){
  const header=/** @type {HTMLElement} */(document.querySelector('article > header'))
  const tools=/** @type {HTMLElement} */(header.querySelector('.viewTools'))
  const more=/** @type {HTMLButtonElement} */($('viewMore'))
  glyph(more,'more','More channel tools')
  const menu=document.createElement('div')
  menu.id='viewMoreMenu'; menu.className='viewMenu'; menu.popover='auto'
  menu.setAttribute('role','menu'); menu.setAttribute('aria-label','More channel tools')
  document.body.append(menu)
  more.popoverTargetElement=menu
  more.setAttribute('aria-controls',menu.id)
  // [header button, preferred opener in the call view (anchored popovers sit
  // under a visible button), menu label]
  const ITEMS=[['channelInfo',null,'Channel info'],['editorTool',null,'Clip editor'],['files','callFiles','Channel files'],
    ['aiBtn','callAiBtn','AI agents'],['chatSearchOpen',null,'Search this conversation']]
  const shown=n=>!!n && !n.hidden
  const available=()=>ITEMS.filter(([id])=>shown($(id)))

  function build(){
    const rows=available().map(([id,alt,label])=>{
      const source=$(id)
      const b=document.createElement('button')
      b.type='button'; b.setAttribute('role','menuitem'); b.tabIndex=-1; b.dataset.for=id
      const svg=source.querySelector('svg')
      b.append(svg?svg.cloneNode(true):icon('more'),document.createTextNode(label))
      const pressed=source.getAttribute('aria-pressed')
      if(pressed) b.setAttribute('aria-pressed',pressed)
      b.onclick=()=>{
        menu.hidePopover()
        const target=alt && $(alt)?.checkVisibility?.() ? $(alt) : source
        target.click()
      }
      return b
    })
    menu.replaceChildren(...rows)
  }
  function sync(){ more.hidden=!available().length }
  menu.addEventListener('beforetoggle',e=>{ if(e.newState==='open') build() })
  menu.addEventListener('toggle',e=>{
    const open=e.newState==='open'
    more.setAttribute('aria-expanded',String(open))
    if(open) menu.querySelector('button')?.focus()
    else if(menu.contains(document.activeElement)) more.focus()
  })
  menu.addEventListener('keydown',e=>{
    const items=[...menu.querySelectorAll('button')], i=items.indexOf(document.activeElement)
    const n={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key]
    if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); menu.hidePopover(); more.focus(); return }
    if(n===undefined || !items.length) return
    e.preventDefault()
    items[(n+items.length)%items.length].focus()
  })

  // ---- fit ladder
  function overflowing(){
    const title=$('title')
    return header.scrollWidth>header.clientWidth+1 || (!!title && title.scrollWidth>title.clientWidth+1 && title.clientWidth<96)
  }
  let fitting=false
  function fit(){
    if(fitting) return
    fitting=true
    header.classList.remove(...LEVELS)
    if(!main.hidden) for(const c of LEVELS){ if(!overflowing()) break; header.classList.add(c) }
    fitting=false
  }
  new ResizeObserver(fit).observe(header)
  new MutationObserver(records=>{
    if(records.some(r=>r.target!==header)) { sync(); fit() }
  }).observe(header,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','class','aria-pressed']})
  new MutationObserver(fit).observe(main,{attributes:true,attributeFilter:['class','hidden']})
  sync(); fit()
  return {fit,close(){ if(menu.matches(':popover-open')) menu.hidePopover() }}
}

/**
 * A side column head for the call view: Chat | People N | Files, then ×.
 * @param {{active:'chat'|'people'|'files', open:(kind:string)=>void, close:()=>void,
 *   count:()=>number, files:()=>boolean, closeLabel?:string}} o
 */
export function sideTabs({active,open,close,count,files,closeLabel='Close side panel'}){
  const tabs=document.createElement('div')
  tabs.className='ml-tabs'; tabs.setAttribute('role','tablist'); tabs.setAttribute('aria-label','Side panel')
  const make=(kind,label)=>{
    const b=document.createElement('button')
    b.type='button'; b.className='ml-tab'; b.setAttribute('role','tab'); b.dataset.side=kind
    b.setAttribute('aria-selected',String(kind===active)); b.tabIndex=kind===active?0:-1
    b.textContent=label
    b.onclick=()=>{ if(kind!==active) open(kind) }
    return b
  }
  const chat=make('chat','Chat'), people=make('people','People'), filesTab=make('files','Files')
  const n=document.createElement('span'); n.className='n'
  people.append(n)
  tabs.append(chat,people,filesTab)
  tabs.onkeydown=e=>{
    const order=[...tabs.querySelectorAll('.ml-tab')].filter(b=>!b.hidden), i=order.indexOf(document.activeElement)
    const k={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:order.length-1}[e.key]
    if(i<0 || k===undefined) return
    e.preventDefault(); order[(k+order.length)%order.length].focus()
  }
  const x=document.createElement('button')
  x.type='button'; x.className='sideClose'
  glyph(x,'close',closeLabel)
  x.onclick=()=>close()
  const node=document.createElement('div')
  node.className='sideTabs'
  node.append(tabs,x)
  function update(){
    const c=count()
    if(n.textContent!==String(c)) n.textContent=String(c)
    people.setAttribute('aria-label',`People, ${c}`)
    filesTab.hidden=!files()
  }
  update()
  return {node,update,close:x,tab:kind=>({chat,people,files:filesTab})[kind]}
}
