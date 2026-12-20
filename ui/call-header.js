// The top bar's ⋯ menu and fit ladder (shell-nav-ux-027 Option A).
// - One bar, the same slots in every view; ⋯ always holds the same five
//   items: Channel info, AI agents, Search this conversation, Notifications,
//   Invite. Each
//   item presses the feature's own (visually hidden) button, so every
//   feature keeps its own opener logic. An item that can't be used here is
//   disabled with the reason, never left out.
// - Fit ladder: .fit1..fit9 classes step the bar down (topic, compact rack,
//   labels, gaps, tight rack, tab/title width, icon-only other tab, tab
//   icon, last tab/title width) until nothing
//   overflows (desktop.css). The place and the tabs never shrink by flex, so
//   a bar that does not fit overflows and is seen here; #title keeps 96 px.
import {glyph, icon} from './icons.js'
import {invitePeople} from './moderation.js'

const LEVELS=['fit1','fit2','fit3','fit4','fit5','fit6','fit7','fit8','fit9']

/** @param {{$:(id:string)=>HTMLElement|null, main:HTMLElement, connected?:()=>boolean}} o */
export function mountCallHeader({$,main,connected=()=>true}){
  const header=/** @type {HTMLElement} */(document.querySelector('article > header'))
  const more=/** @type {HTMLButtonElement} */($('viewMore'))
  glyph(more,'more','More: channel info, AI agents, search, notifications, invite')
  const menu=document.createElement('div')
  menu.id='viewMoreMenu'; menu.className='viewMenu'; menu.popover='auto'
  menu.setAttribute('role','menu'); menu.setAttribute('aria-label','More')
  document.body.append(menu)
  more.popoverTargetElement=menu
  more.setAttribute('aria-controls',menu.id)
  // [feature button, preferred opener while it is on screen (anchored
  // popovers sit under a visible button), label, icon, why it is off]
  const ITEMS=[['channelInfo',null,'Channel info','info','Connect to a server to see channel info'],
    ['aiBtn','callAiBtn','AI agents','bot','Connect to a server to summon an agent'],
    ['chatSearchOpen',null,'Search this conversation','search','Open a conversation to search it'],
    // All messages, Mentions only, Nothing and Snooze for it (ui/notify.js).
    ['notifyOpen',null,'Notifications','bell','Open a conversation to set its notifications'],
    // Invite has no button of its own any more (it moved into the server
    // menu, Wave 029): this row opens the same Invite people dialog.
    ['invite',null,'Invite people','user-plus','Connect to a server to invite people']]
  const usable=n=>!!n && !n.hidden && !n.disabled
  const direct={invite:()=>invitePeople()}

  function build(){
    const rows=ITEMS.map(([id,alt,label,ic,why])=>{
      const source=direct[id]?null:$(id), on=connected() && (direct[id] ? true : usable(source))
      const b=document.createElement('button')
      b.type='button'; b.setAttribute('role','menuitem'); b.tabIndex=-1; b.dataset.for=id
      const svg=source?.querySelector('svg')
      b.append(svg?svg.cloneNode(true):icon(ic),document.createTextNode(label))
      b.disabled=!on
      if(!on) b.title=why
      const pressed=source?.getAttribute('aria-pressed')
      if(pressed) b.setAttribute('aria-pressed',pressed)
      b.onclick=()=>{
        menu.hidePopover()
        if(direct[id]) return void direct[id]()
        const target=alt && $(alt)?.checkVisibility?.() ? $(alt) : source
        target?.click()
      }
      return b
    })
    menu.replaceChildren(...rows)
  }
  menu.addEventListener('beforetoggle',e=>{ if(e.newState==='open') build() })
  menu.addEventListener('toggle',e=>{
    const open=e.newState==='open'
    more.setAttribute('aria-expanded',String(open))
    if(open) menu.querySelector('button:not(:disabled)')?.focus()
    else if(menu.contains(document.activeElement)) more.focus()
  })
  menu.addEventListener('keydown',e=>{
    const items=[...menu.querySelectorAll('button:not(:disabled)')], i=items.indexOf(document.activeElement)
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
    if(main.dataset.live) for(const c of LEVELS){ if(!overflowing()) break; header.classList.add(c) }
    fitting=false
  }
  new ResizeObserver(fit).observe(header)
  new MutationObserver(records=>{
    if(records.some(r=>r.target!==header)) fit()
  }).observe(header,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','class','aria-pressed']})
  new MutationObserver(fit).observe(main,{attributes:true,attributeFilter:['class','data-sh']})
  fit()
  return {fit,close(){ if(menu.matches(':popover-open')) menu.hidePopover() }}
}
