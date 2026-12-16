// Emoji pins above a conversation (Wave 030, design wave030-pins SPEC A /
// Quick strip). At the top right of the chat: the chosen emoji as one-click
// keys, then the pin button that opens the drawer (see, add, edit, order and
// remove pins). A key runs its pin: a link key goes straight to the usual
// link confirmation (#linkConfirm, the only way to the browser); a message
// key jumps to that message while this connection still has it, otherwise it
// shows the saved copy (never a text match).
//
// Two lists, always named:
//   My pins      on this device only (localStorage soundstage.pins.v1, keyed
//                by server address + your identity + channel, or the other
//                person's identity for a DM). Everyone can use them.
//   Shared pins  channels only: the channel's own Files (pins.mjs), readable
//                by anyone who can read that channel's files; only people the
//                server lets upload there can change them. Author names in it
//                are reported by whoever wrote it, not proven.
// Everything from storage or the server is re-validated before it is shown;
// text is text (no markup), links are http(s) without credentials.
import {icon} from './icons.js'
import {knownEmoji,findEmoji,recentEmoji} from './emoji.js'

const STORE='soundstage.pins.v1', MAX=25, LABEL=40, TEXT=500, URL_MAX=2048, KEYS=5, SCOPES_MAX=400, KEY_W=32
const DEFAULT='\u{1F4CC}'
const QUICK=['\u{1F4CC}','\u{1F517}','\u{1F4C5}','\u{1F3C6}','\u{1F3A7}','\u{1F3AC}','\u{1F3AE}','\u2B50']
const STALE_MS=60000

function el(tag,cls='',text=''){ const n=document.createElement(tag); if(cls) n.className=cls; if(text) n.textContent=text; return n }
function button(cls,text='',label=''){ const b=el('button',cls,text); b.type='button'; if(label){ b.title=label; b.setAttribute('aria-label',label) } return b }
const chars=s=>[...s].length
const oneLine=s=>String(s ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu,' ').replace(/\s+/g,' ').trim()
const keepLines=s=>String(s ?? '').replace(/[\p{Bidi_Control}\u2028\u2029]/gu,' ').replace(/[^\S\n]*[\p{Cc}--\n][^\S\n]*/gv,' ').trim()
// The same rule as main.mjs open-external and pins.mjs.
export function safeUrl(href){
  if(typeof href!=='string' || !href || href.length>URL_MAX || /[\s\x00-\x1f\x7f]/.test(href)) return null
  let url
  try { url=new URL(href) } catch { return null }
  if((url.protocol!=='https:' && url.protocol!=='http:') || url.username || url.password || !url.hostname || url.href!==href) return null
  return url
}
// What the user typed in the address field: a bare host gets https://.
function typedUrl(text){
  const t=String(text ?? '').trim()
  if(!t) return null
  const withScheme=/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : 'https://'+t
  let url
  try { url=new URL(withScheme) } catch { return null }
  return safeUrl(url.href)
}
const glyphOf=e=>knownEmoji(e) ? e : DEFAULT
const id16=()=>[...crypto.getRandomValues(new Uint8Array(8))].map(b=>b.toString(16).padStart(2,'0')).join('')
function cleanPin(p){
  if(!p || typeof p!=='object' || typeof p.id!=='string' || !/^[0-9a-f]{16}$/.test(p.id)) return null
  const label=oneLine(p.label)
  if(chars(label)>LABEL) return null
  const base={id:p.id,emoji:typeof p.emoji==='string' && p.emoji.length<=16 ? p.emoji : '',label,at:Number.isSafeInteger(p.at) ? p.at : 0,
    by:{name:oneLine(p.by?.name).slice(0,30),uid:typeof p.by?.uid==='string' ? p.by.uid.slice(0,64) : ''}}
  if(p.kind==='link'){ const url=safeUrl(p.url); return url ? {...base,kind:'link',url:url.href} : null }
  if(p.kind==='message'){
    const text=keepLines(p.msg?.text)
    if(!text || chars(text)>TEXT) return null
    const ref=p.ref && typeof p.ref==='object' && typeof p.ref.conn==='string' && typeof p.ref.room==='string' && Number.isSafeInteger(p.ref.seq) ? {conn:p.ref.conn,room:p.ref.room,seq:p.ref.seq} : undefined
    return {...base,kind:'message',msg:{author:oneLine(p.msg?.author).slice(0,30),at:Number.isSafeInteger(p.msg?.at) ? p.msg.at : 0,text},...(ref?{ref}:{})}
  }
  return null
}

// ---- My pins: one localStorage entry, written only on a change.
function readStore(){
  try {
    const data=JSON.parse(localStorage.getItem(STORE) ?? 'null')
    if(data?.v!==1 || !data.scopes || typeof data.scopes!=='object') return new Map()
    const out=new Map()
    for(const [k,list] of Object.entries(data.scopes).slice(0,SCOPES_MAX)){
      if(typeof k!=='string' || k.length>400 || !Array.isArray(list)) continue
      const pins=list.slice(0,MAX).map(cleanPin).filter(Boolean)
      if(pins.length) out.set(k,pins)
    }
    return out
  } catch { return new Map() }
}
function writeStore(map){
  try {
    if(!map.size) localStorage.removeItem(STORE)
    else localStorage.setItem(STORE,JSON.stringify({v:1,scopes:Object.fromEntries(map)}))
    return true
  } catch { return false }
}

/**
 * @param {{api:any,$:(id:string)=>HTMLElement|null,warn:(t:string)=>void,
 *   current:()=>({state:any,room:string|null,endpoint:string|null}),
 *   history:(room:string)=>any[], select:(room:string)=>void, askLink:(href:string)=>void}} o
 */
export function createPins({api,$,warn,current,history,select,askLink}){
  let mine=readStore(), conn=id16()
  const shared=new Map() // cid -> {pins, at, loaded, loading, error, readonly}
  const localRefs=new Map() // shared pin id -> {conn, room, seq} for pins you made this connection
  window.addEventListener('storage',e=>{ if(e.key===STORE || e.key===null){ mine=readStore(); paint() } })

  // ---- where we are
  const self=s=>s?.people.find(p=>p.id===s.self)
  function where(){
    const {state,room,endpoint}=current()
    if(!state || !room || room==='server' || !endpoint) return null
    const me=self(state)
    if(!me?.uid) return null
    if(room.startsWith('dm:')){
      const peer=state.people.find(p=>'dm:'+p.id===room)
      if(!peer?.uid) return null
      return {room,key:`${endpoint}|${me.uid}|u:${peer.uid}`,cid:null,name:peer.name,dm:true}
    }
    const ch=state.channels.find(c=>c.id===room)
    return {room,key:`${endpoint}|${me.uid}|c:${room}`,cid:room,name:'#'+(ch?.name ?? 'channel'),dm:false}
  }
  const myPins=w=>w ? mine.get(w.key) ?? [] : []
  const sharedOf=w=>w?.cid ? shared.get(w.cid) : null
  function all(w){
    const s=sharedOf(w)
    return [...myPins(w).map(p=>({...p,scope:'me'})),...(s?.pins ?? []).map(p=>({...p,scope:'shared'}))]
  }

  // ---- shared: read on demand, reload on a notice
  async function loadShared(cid,force=false){
    const have=shared.get(cid)
    if(have?.loading || (!force && have?.loaded && Date.now()-have.loaded<STALE_MS)) return
    const entry={...(have ?? {pins:[]}),loading:true}
    shared.set(cid,entry)
    const r=await api.pins('read',{cid}).catch(()=>({error:'Shared pins couldn’t be reached.'}))
    if(shared.get(cid)!==entry) return
    shared.set(cid,r?.error ? {...entry,loading:false,loaded:Date.now(),error:r.error} : {pins:(r.pins ?? []).map(cleanPin).filter(Boolean),at:r.at,loading:false,loaded:Date.now(),readonly:entry.readonly})
    paint()
  }
  api.pinsEvents?.(value=>{
    const cid=value?.cid
    if(typeof cid!=='string' || !shared.has(cid)) return
    const w=where()
    if(w?.cid===cid) void loadShared(cid,true)
    else shared.get(cid).loaded=0
  })

  // ---- the bar: keys strip + pin button
  const bar=el('div','pn-bar'); bar.id='pinBar'; bar.hidden=true
  bar.setAttribute('role','group'); bar.setAttribute('aria-label','Pins')
  const strip=el('div','pn-keys')
  const handle=button('pn-handle oa-icbtn','', 'Pins')
  handle.id='pinHandle'; handle.append(icon('pin'))
  handle.setAttribute('aria-haspopup','dialog'); handle.setAttribute('aria-expanded','false'); handle.setAttribute('aria-controls','pinDrawer')
  bar.append(strip,handle)
  const drawer=el('div','pn-box'); drawer.id='pinDrawer'; drawer.popover='auto'
  drawer.setAttribute('role','dialog')
  document.body.append(drawer)
  handle.popoverTargetElement=drawer
  drawer.addEventListener('beforetoggle',e=>{ if(e.newState==='open'){ if(!opening) view={name:'list'}; opening=false; render(); const w=where(); if(w?.cid) void loadShared(w.cid) } })
  drawer.addEventListener('toggle',e=>{
    const open=e.newState==='open'
    handle.setAttribute('aria-expanded',String(open)); handle.classList.toggle('pn-on',open)
    if(open) focusFirst()
    else { menu.hidePopover?.(); if(drawer.contains(document.activeElement) || document.activeElement===document.body) handle.focus() }
  })
  let opening=false
  function openView(next){
    view=next
    if(drawer.matches(':popover-open')){ render(); focusFirst() }
    else { opening=true; drawer.showPopover() }
  }
  function focusFirst(){ requestAnimationFrame(()=>(drawer.querySelector('[data-autofocus]') ?? drawer.querySelector('input,button:not(.pn-x)'))?.focus()) }

  function hostOf(href){ try { return new URL(href).host } catch { return '' } }
  function describe(p,w){
    const scope=p.scope==='shared' ? 'Shared pins' : 'My pins'
    if(p.kind==='link') return `${p.label || hostOf(p.url)} · ${scope}\n${p.url}\nAsks before opening your browser.`
    return `${p.label || p.msg.author || 'Message'} · ${scope}\n${p.msg.author ? p.msg.author+': ' : ''}${p.msg.text.slice(0,120)}${w?.name ? '' : ''}`
  }
  function keyButton(p,w){
    const b=button('pn-key'+(p.kind==='link'?' pn-go':''))
    b.append(el('span','pn-emo',glyphOf(p.emoji)))
    if(p.kind==='link') b.append(icon('arrow-up-right'))
    const words=describe(p,w)
    b.title=words; b.setAttribute('aria-label',words.split('\n')[0]+(p.kind==='link' ? ', link to '+hostOf(p.url) : ', pinned message'))
    b.dataset.pin=p.id; b.dataset.scope=p.scope
    b.onclick=()=>run(p)
    return b
  }
  let shownKeys=0, allKeys=[]
  function paintKeys(w){
    const list=all(w)
    allKeys=list
    const n=Math.min(list.length,KEYS), more=list.length>KEYS
    strip.replaceChildren(...list.slice(0,KEYS).map(p=>keyButton(p,w)))
    // The strip asks for room for every key it may show (+N when more than five);
    // flex shrinks it first, then fit() hides what does not fit.
    strip.style.setProperty('--pn-full',((n+(more?1:0))*KEY_W)+'px')
    strip.hidden=!list.length
    shownKeys=-1
    fit()
  }
  function fit(){
    const keys=[...strip.querySelectorAll(':scope>.pn-key')]
    const total=allKeys.length
    if(!keys.length) { strip.querySelector('.pn-more')?.remove(); return }
    const room=Math.floor((strip.clientWidth+0.5)/KEY_W)
    let show=Math.min(keys.length,room)
    if(total>show) show=Math.max(0,Math.min(show,room-1))
    if(show===shownKeys) return
    shownKeys=show
    keys.forEach((k,i)=>{ k.hidden=i>=show })
    strip.querySelector('.pn-more')?.remove()
    if(total>show && room>=1){
      const more=button('pn-key pn-more','+'+(total-show),`${total-show} more pin${total-show===1?'':'s'}. Open pins`)
      more.onclick=()=>openView({name:'list'})
      strip.append(more)
    }
    strip.classList.toggle('pn-none',!show && total>0 && room<1)
  }
  new ResizeObserver(()=>fit()).observe(strip)

  // ---- placing the bar: side chat head (before ×) or the page's top bar
  function place(){
    const w=where(), side=$('sideHeading'), pane=$('conversation')
    const visible=!!w && !!pane && !pane.hidden
    bar.hidden=!visible
    if(!visible){ if(drawer.matches(':popover-open')) drawer.hidePopover(); return }
    const host=side && !side.hidden ? side : $('snBar')
    if(host===side){ const x=$('closeChat'); if(bar.nextElementSibling!==x) x.before(bar) }
    else if(bar.parentElement!==host) host.append(bar)
    side?.classList.toggle('pn-head',host===side)
    if(w.cid) void loadShared(w.cid)
  }
  let lastKey='', keySig=''
  function paint(){
    const w=where()
    place()
    if(bar.hidden) return
    // Roster updates repaint often: rebuild the keys only when they change.
    const sig=w.key+'|'+all(w).map(p=>[p.scope,p.id,p.emoji,p.label,p.url ?? ''].join(',')).join(';')
    if(sig!==keySig){ keySig=sig; paintKeys(w) }
    const count=all(w).length
    const label=count ? `Pins (${count}) in ${w.name}` : `Pins in ${w.name}: none yet`
    if(handle.title!==label){ handle.title=label; handle.setAttribute('aria-label',label) }
    if(drawer.matches(':popover-open') && (view.name==='list' || lastKey!==w.key)){
      if(lastKey!==w.key) view={name:'list'}
      const had=drawer.contains(document.activeElement)
      render()
      if(had) focusFirst()
    }
    lastKey=w.key
  }

  // ---- running a pin
  function run(p){
    if(p.kind==='link'){ if(drawer.matches(':popover-open')) drawer.hidePopover(); return askLink(p.url) }
    const ref=p.ref ?? localRefs.get(p.id)
    if(ref && ref.conn===conn && jump(ref)){ if(drawer.matches(':popover-open')) drawer.hidePopover(); return }
    openView({name:'saved',pin:p})
  }
  function jump(ref){
    if(!(history(ref.room) ?? []).some(m=>m.seq===ref.seq)) return false
    if(current().room!==ref.room) select(ref.room)
    const node=[...($('messages')?.children ?? [])].find(n=>n.seq===ref.seq)
    if(!node) return false
    node.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
    node.classList.add('pn-target')
    setTimeout(()=>node.classList.remove('pn-target'),2400)
    return true
  }

  // ---- changes
  function saveMine(w,list){
    if(list.length) mine.set(w.key,list); else mine.delete(w.key)
    if(!writeStore(mine)){ mine=readStore(); warn('Couldn’t save My pins on this device.'); return false }
    return true
  }
  // Never re-renders by itself: a form keeps what was typed while it saves.
  async function changeShared(w,change){
    const r=await api.pins('write',{cid:w.cid,change}).catch(()=>({error:'Shared pins couldn’t be reached.'}))
    const entry=shared.get(w.cid) ?? {pins:[]}
    if(r?.error){
      if(r.code===2568) shared.set(w.cid,{...entry,readonly:true})
      if(r.code==='gone') void loadShared(w.cid,true)
      return r.error
    }
    shared.set(w.cid,{pins:(r.pins ?? []).map(cleanPin).filter(Boolean),loaded:Date.now(),loading:false})
    return {id:r.id}
  }
  async function commit(w,scope,change){
    if(scope==='shared') return changeShared(w,change)
    const list=myPins(w).map(p=>({...p})), at=list.findIndex(p=>p.id===change.id)
    if(change.type==='add'){
      if(list.length>=MAX) return `My pins here are full (${MAX}). Unpin one first.`
      const pin=cleanPin({...change.pin,id:id16(),at:Date.now(),by:{name:'',uid:''}})
      if(!pin) return 'That pin can’t be saved. Check the address and label.'
      list.push(pin)
      return saveMine(w,list) ? {id:pin.id} : 'Couldn’t save My pins on this device.'
    }
    if(at<0) return 'That pin is gone.'
    if(change.type==='remove') list.splice(at,1)
    else if(change.type==='move'){ const to=at+change.by; if(to>=0 && to<list.length) [list[at],list[to]]=[list[to],list[at]] }
    else if(change.type==='edit'){
      const pin=cleanPin({...list[at],...change.pin})
      if(!pin) return 'That pin can’t be saved. Check the address and label.'
      list[at]=pin
    }
    return saveMine(w,list) ? {} : 'Couldn’t save My pins on this device.'
  }

  // ---- the drawer
  let view={name:'list'}, busy=false
  const menu=el('div','pn-pop'); menu.popover='auto'; menu.id='pinMenu'; menu.setAttribute('role','menu')
  document.body.append(menu)
  menu.addEventListener('keydown',e=>{
    const items=[...menu.querySelectorAll('button:not(:disabled)')], i=items.indexOf(document.activeElement)
    const n={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key]
    if(n===undefined || !items.length) return
    e.preventDefault(); items[(n+items.length)%items.length].focus()
  })
  function rowMenu(anchor,p,w,list){
    const i=list.findIndex(q=>q.id===p.id)
    const item=(text,fn,disabled=false)=>{ const b=button('',text); b.setAttribute('role','menuitem'); b.disabled=disabled; b.onclick=()=>{ menu.hidePopover(); fn() }; return b }
    menu.replaceChildren(
      item('Edit pin…',()=>openView({name:p.kind==='link'?'link':'message',edit:p,scope:p.scope})),
      item('Move up',()=>void act(w,p.scope,{type:'move',id:p.id,by:-1}),i<=0),
      item('Move down',()=>void act(w,p.scope,{type:'move',id:p.id,by:1}),i>=list.length-1),
      item('Unpin…',()=>openView({name:'unpin',pin:p})))
    menu.showPopover({source:anchor})
    const r=anchor.getBoundingClientRect(), m=menu.getBoundingClientRect()
    menu.style.setProperty('top',Math.min(innerHeight-m.height-8,r.bottom+4)+'px')
    menu.style.setProperty('left',Math.max(8,r.right-m.width)+'px')
    menu.querySelector('button:not(:disabled)')?.focus()
  }
  async function act(w,scope,change){
    const r=await commit(w,scope,change)
    if(typeof r==='string'){ error=r; render(); return }
    error=''; paint(); render()
  }
  let error=''
  function head(title,{back=false}={}){
    const h=el('div','pn-hd')
    if(back){ const b=button('pn-back oa-icbtn','','All pins'); b.append(icon('down')); b.onclick=()=>{ error=''; view={name:'list'}; render(); focusFirst() }; h.append(b) }
    h.append(el('strong','',title))
    const x=button('pn-x oa-icbtn','','Close pins (Esc)'); x.append(icon('close')); x.onclick=()=>drawer.hidePopover()
    h.append(x)
    drawer.setAttribute('aria-label',title)
    return h
  }
  function foot(...buttons){ const f=el('div','pn-ft'); f.append(...buttons); return f }
  function errorLine(){ const e=el('p','pn-warn',error); e.setAttribute('role','alert'); e.hidden=!error; return e }
  function render(){
    const w=where()
    if(!w){ drawer.replaceChildren(head('Pins'),el('div','pn-pad',el('p','','Open a channel or direct message to use pins.'))); return }
    const v=view.name
    if(v==='link' || v==='message') return renderForm(w)
    if(v==='choose') return renderChoose(w)
    if(v==='saved') return renderSaved(w)
    if(v==='unpin') return renderUnpin(w)
    renderList(w)
  }
  function renderList(w){
    const mineList=myPins(w).map(p=>({...p,scope:'me'})), s=sharedOf(w)
    const sharedList=(s?.pins ?? []).map(p=>({...p,scope:'shared'}))
    const parts=[head(`Pins in ${w.name}`)]
    const addMessage=button('oa-btn oa-btn--sm','Pin a message'), addLink=button('oa-btn oa-btn--sm oa-btn--primary','Pin a link')
    addMessage.onclick=()=>openView({name:'choose'})
    addLink.onclick=()=>openView({name:'link',scope:'me'})
    if(!mineList.length && !sharedList.length && (!w.cid || (s?.loaded && !s.error && !s.loading))){
      const pad=el('div','pn-pad pn-empty')
      pad.append(el('b','','No pins yet'),el('p','','Choose a message or add a link. Pick an emoji to put it above chat.'),el('small','','My pins stay on this device.'))
      drawer.replaceChildren(...parts,pad,errorLine(),foot(addMessage,addLink)); return
    }
    const body=el('div','pn-body')
    const section=(name,note,list,readonly)=>{
      const hd=el('div','pn-scope'); hd.append(el('span','',name),el('small','',note))
      body.append(hd)
      for(const p of list) body.append(row(p,w,list,readonly))
    }
    section('My pins','On this device',mineList,false)
    if(!mineList.length) body.append(el('p','pn-none','None yet. Pin a message or a link: only you see them, on this device.'))
    if(w.cid){
      const note=s?.error ? 'Not available' : s?.readonly ? 'View only' : s?.loading && !s.loaded ? 'Loading…' : 'Channel files'
      section('Shared pins',note,sharedList,!!s?.readonly)
      if(s?.error){ const e=el('p','pn-none',s.error); body.append(e) }
      else if(!sharedList.length && s?.loaded) body.append(el('p','pn-none','No shared pins. Anyone who can read this channel’s files would see them.'))
    }
    drawer.replaceChildren(...parts,body,errorLine(),foot(addMessage,addLink))
  }
  function row(p,w,list,readonly){
    const r=el('div','pn-row')
    const main=button('pn-item')
    const text=el('span','pn-txt')
    const sub=p.kind==='link' ? hostOf(p.url) : `${p.msg.author ? p.msg.author+' · ' : ''}${p.msg.text.replace(/\s+/g,' ')}`
    text.append(el('b','',p.label || (p.kind==='link' ? hostOf(p.url) : p.msg.author || 'Message')),el('small','',sub))
    main.append(el('span','pn-emo',glyphOf(p.emoji)),text)
    if(p.kind==='link') main.append(icon('square-arrow-out-up-right'))
    main.title=describe(p,w)
    main.onclick=()=>run(p)
    r.append(main)
    if(!readonly){
      const more=button('pn-dots oa-icbtn','',`More for ${p.label || 'this pin'}`); more.append(icon('more'))
      more.setAttribute('aria-haspopup','menu')
      more.onclick=()=>rowMenu(more,p,w,list)
      r.append(more)
    }
    return r
  }
  function renderChoose(w){
    const list=(history(w.room) ?? []).filter(m=>typeof m.text==='string' && m.text.trim()).slice(-40).reverse()
    const body=el('div','pn-body')
    body.append(el('div','pn-scope',el('span','','This session')))
    if(!list.length) body.append(el('p','pn-none','No messages here in this session yet. Only messages received while connected can be pinned.'))
    for(const m of list){
      const b=button('pn-item pn-msg')
      const t=el('span','pn-txt'); t.append(el('b','',m.author),el('small','',m.text.replace(/\s+/g,' ')))
      b.append(t); b.onclick=()=>openView({name:'message',msg:m,scope:'me'})
      const r=el('div','pn-row'); r.append(b); body.append(r)
    }
    drawer.replaceChildren(head('Choose a message',{back:true}),body)
  }
  function renderSaved(w){
    const p=view.pin, pad=el('div','pn-pad')
    const name=el('div','pn-inline-name'); name.append(el('span','pn-emo',glyphOf(p.emoji)),el('b','',p.label || 'Pinned message'))
    const when=p.msg.at ? new Date(p.msg.at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}) : ''
    const quote=el('div','pn-quote'); quote.append(el('b','',p.msg.author || 'Someone'),el('small','',when),el('p','',p.msg.text))
    pad.append(name,el('small','',p.scope==='shared' ? `Shared pins · ${w.name}${p.by?.name ? ' · pinned by '+p.by.name+' (as reported)' : ''}` : 'My pins · On this device'),quote,
      el('small','','The original isn’t in this session.'))
    const back=button('oa-btn oa-btn--sm','All pins'), copy=button('oa-btn oa-btn--sm oa-btn--primary','Copy text')
    back.onclick=()=>{ view={name:'list'}; render(); focusFirst() }
    copy.onclick=async()=>{ try { await navigator.clipboard.writeText(p.msg.text); copy.textContent='Copied' } catch { copy.textContent='Copy failed' } setTimeout(()=>{ copy.textContent='Copy text' },1600) }
    drawer.replaceChildren(head('Saved message'),pad,foot(back,copy))
  }
  function renderUnpin(w){
    const p=view.pin, shared=p.scope==='shared', name=p.label || (p.kind==='link' ? hostOf(p.url) : 'this message')
    const pad=el('div','pn-pad',shared ? `Remove “${name}” from shared pins in ${w.name}? Everyone loses this button. The chat message won’t change.` : `Remove “${name}” from My pins? The chat message won’t change.`)
    const no=button('oa-btn oa-btn--sm','Cancel'), yes=button('oa-btn oa-btn--sm oa-btn--primary','Unpin')
    no.onclick=()=>{ view={name:'list'}; render(); focusFirst() }
    yes.onclick=async()=>{ yes.disabled=true; const r=await commit(w,p.scope,{type:'remove',id:p.id}); if(typeof r==='string'){ error=r; yes.disabled=false; render(); return } error=''; view={name:'list'}; paint(); render(); focusFirst() }
    yes.dataset.autofocus=''
    drawer.replaceChildren(head(shared ? 'Unpin for everyone?' : 'Unpin?'),pad,errorLine(),foot(no,yes))
  }
  // Pin a link / Pin message / Edit: one form.
  function renderForm(w){
    const edit=view.edit, isLink=view.name==='link', p=edit ?? null
    let scope=edit ? edit.scope : (view.scope==='shared' && w.cid ? 'shared' : 'me')
    let chosen=p ? glyphOf(p.emoji) : isLink ? '\u{1F517}' : DEFAULT
    const pad=el('div','pn-pad pn-form'), form=el('form'); form.noValidate=true
    let url=null, address
    const dest=el('small','pn-dest')
    if(isLink){
      const lab=el('label','','Web address')
      address=el('input'); address.type='url'; address.maxLength=URL_MAX; address.spellcheck=false; address.autocomplete='off'
      address.placeholder='https://'; address.value=p?.url ?? ''; address.dataset.autofocus=''
      lab.append(address); form.append(lab,dest)
      const check=()=>{ url=typedUrl(address.value); dest.replaceChildren(...(url ? ['Opens ',el('b','',url.host),url.protocol==='http:' ? ' (not encrypted)' : ''] : address.value.trim() ? ['Use a web address (http or https).'] : [''])); dest.classList.toggle('bad',!url && !!address.value.trim()) }
      address.oninput=()=>{ check(); sync() }
      check()
    } else {
      const m=view.msg ?? p?.msg, text=keepLines(m?.text ?? '')
      const quote=el('div','pn-quote'); quote.append(el('b','',oneLine(m?.author) || 'Someone'),el('small','',m?.at ? new Date(m.at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}) : ''),el('p','',[...text].slice(0,TEXT).join('')))
      form.append(quote)
      if(chars(text)>TEXT) form.append(el('small','pn-dest',`Only the first ${TEXT} characters are kept.`))
    }
    const lab2=el('label','','Label (optional)'), label=el('input'); label.maxLength=LABEL; label.autocomplete='off'
    label.value=p?.label ?? ''
    if(!isLink && !p) label.dataset.autofocus=''
    lab2.append(label); form.append(lab2)
    // Button emoji: a few at hand, Recent first, the full offline list one click away.
    form.append(el('span','pn-label','Button emoji'))
    const choose=el('div','pn-choose'); choose.setAttribute('role','radiogroup'); choose.setAttribute('aria-label','Button emoji')
    const quick=[...new Set([chosen,...recentEmoji(),...QUICK])].filter(knownEmoji).slice(0,6)
    const paintChoose=()=>{
      choose.replaceChildren(...quick.map(g=>{ const b=button('pn-emoji'+(g===chosen?' chosen':''),'',g); b.append(el('span','pn-emo',g)); b.setAttribute('role','radio'); b.setAttribute('aria-checked',String(g===chosen)); b.onclick=()=>{ chosen=g; paintChoose() }; return b }),moreBtn)
    }
    const moreBtn=button('pn-emoji oa-icbtn','','More emoji'); moreBtn.append(icon('more'))
    const finder=el('div','pn-find'); finder.hidden=true
    const q=el('input'); q.type='search'; q.placeholder='Search emoji'; q.setAttribute('aria-label','Search emoji'); q.autocomplete='off'
    const grid=el('div','pn-grid')
    finder.append(q,grid)
    const showFound=()=>grid.replaceChildren(...(q.value.trim() ? findEmoji(q.value,40) : [...recentEmoji(),...QUICK].filter(knownEmoji).map(glyph=>({glyph,name:''}))).slice(0,40).map(e=>{
      const b=button('pn-emoji','',e.name || e.glyph); b.append(el('span','pn-emo',e.glyph))
      b.onclick=()=>{ chosen=e.glyph; if(!quick.includes(e.glyph)) quick.splice(5,1),quick.unshift(e.glyph); finder.hidden=true; paintChoose(); choose.querySelector('.chosen')?.focus() }
      return b }))
    q.oninput=showFound
    q.onkeydown=e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); finder.hidden=true; moreBtn.focus() } }
    moreBtn.onclick=()=>{ finder.hidden=!finder.hidden; if(!finder.hidden){ showFound(); q.focus() } }
    paintChoose()
    form.append(choose,finder)
    // Who sees it.
    const scopeBox=el('div','pn-scopepick')
    const scopeNote=el('small','')
    const scopeBtn=button('pn-inline-name')
    const paintScope=()=>{
      scopeBtn.replaceChildren(el('b','',scope==='shared' ? 'Shared pins' : 'My pins'),...(w.cid && !edit ? [icon('down')] : []))
      scopeNote.textContent=scope==='shared' ? `Anyone who can read ${w.name}’s files can see this copy, including people using the official TeamSpeak app (as a .soundstage folder in Files).` : 'Only on this device.'
      sync()
    }
    scopeBtn.disabled=!w.cid || !!edit
    scopeBtn.title=w.dm ? 'Direct messages have My pins only.' : edit ? 'A pin stays in its list.' : 'Switch between My pins and Shared pins'
    scopeBtn.onclick=()=>{ scope=scope==='shared' ? 'me' : 'shared'; paintScope() }
    scopeBox.append(scopeBtn,scopeNote)
    form.append(scopeBox)
    const err=errorLine()
    const cancel=button('oa-btn oa-btn--sm','Cancel'), save=button('oa-btn oa-btn--sm oa-btn--primary','')
    save.type='submit'
    cancel.onclick=()=>{ error=''; view={name:'list'}; render(); focusFirst() }
    function sync(){
      save.textContent=busy ? 'Saving…' : edit ? 'Save changes' : scope==='shared' ? 'Pin for everyone' : 'Pin for me'
      save.disabled=busy || (isLink && !url) || chars(label.value.trim())>LABEL
    }
    label.oninput=sync
    form.onsubmit=async e=>{
      e.preventDefault()
      if(save.disabled) return
      const lbl=oneLine(label.value)
      let pin
      if(isLink) pin={kind:'link',emoji:chosen,label:lbl,url:url.href}
      else {
        const m=view.msg ?? p.msg, text=[...keepLines(m.text)].slice(0,TEXT).join('')
        pin={kind:'message',emoji:chosen,label:lbl,msg:{author:oneLine(m.author),at:m.at ?? 0,text}}
        if(view.msg && scope==='me') pin.ref={conn,room:w.room,seq:view.msg.seq}
      }
      const change=edit ? {type:'edit',id:edit.id,pin:isLink ? {emoji:pin.emoji,label:pin.label,url:pin.url} : {emoji:pin.emoji,label:pin.label}} : {type:'add',pin}
      busy=true; sync()
      const r=await commit(w,scope,change)
      busy=false
      if(typeof r==='string'){ error=r; err.textContent=r; err.hidden=false; sync(); return }
      if(scope==='shared' && view.msg && r.id) localRefs.set(r.id,{conn,room:w.room,seq:view.msg.seq})
      error=''; view={name:'list'}; paint(); render(); focusFirst()
    }
    paintScope()
    form.append(err,foot(cancel,save))
    pad.append(form)
    drawer.replaceChildren(head(edit ? (isLink ? 'Edit link' : 'Edit pin') : isLink ? 'Pin a link' : 'Pin message',{back:true}),pad)
  }

  return {
    paint,
    // A chat row's Pin button / context menu: straight to the form.
    pinMessage(m){ if(where()) openView({name:'message',msg:m,scope:'me'}) },
    // New connection: shared pins and jump references start over.
    reset(){ shared.clear(); localRefs.clear(); conn=id16(); keySig=''; if(drawer.matches(':popover-open')) drawer.hidePopover(); bar.hidden=true },
    get open(){ return drawer.matches(':popover-open') },
  }
}
