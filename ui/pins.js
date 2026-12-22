// Pins above the chat (Wave 030, design wave030-pins SPEC: shared pin
// shortcuts in one compact dropdown). Owner: "I want the pins to be
// channel/server wide" and "a scrollable compact drop down. For the pins and
// pin menu", with buttons that can be "any selectable emoji ... with a search
// button, or any copy/pastable symbol/image/icon".
//
// At the top right of a channel (or the Server broadcast) conversation: up to
// five icon keys, then the pin. A key runs its pin: an https link opens in the
// browser (its full address is in the tooltip), any other link asks first
// (#linkConfirm); a message jumps to that message while this connection still
// has it, otherwise the dropdown shows the saved copy. The pin opens ONE
// anchored dropdown; the list, Add, forms, message picker, icon picker, row
// actions and the unpin question are states of that same element.
//
// Pins are shared (pins.mjs): channel pins live in that channel's Files,
// server pins in the default channel's Files; both are read by anyone who
// can read those files and changed only by people the server lets upload
// there. TeamSpeak never tells a client its upload rights ahead of time, so
// Add shows for server admins and for anyone whose save already worked;
// everyone else sees View only, which can still be pressed to try (the
// server's refusal is shown in place and the list stays view only).
// Everything from the server is re-validated before it is shown: text is
// text, links are http(s) without credentials, images are checked PNGs.
import {icon as svg} from './icons.js'
import {emojiCatalog,findEmoji} from './emoji.js'
import {tip} from './tooltip.js'

const MAX=25, LABEL=40, TEXT=500, URL_MAX=2048, KEYS=5, KEY_W=32, ICON_PX=40, ICON_BYTES=8192, SOURCE_BYTES=4*1024*1024, SOURCE_PX=2048
const STALE_MS=60000
// Reopening within this window reuses the list (quick toggles cost no read).
const REOPEN_MS=15000, FRESH_MS=3000

function el(tag,cls='',text=''){ const n=document.createElement(tag); if(cls) n.className=cls; if(text) n.textContent=text; return n }
// A box holding one element (el()'s text argument is text only).
function wrap(cls,child){ const n=el('div',cls); n.append(child); return n }
function button(cls,text='',label=''){ const b=el('button',cls,text); b.type='button'; if(label){ b.title=label; b.setAttribute('aria-label',label) } return b }
const chars=s=>[...s].length
const oneLine=s=>String(s ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu,' ').replace(/\s+/g,' ').trim()
const keepLines=s=>String(s ?? '').replace(/[\p{Bidi_Control}\u2028\u2029]/gu,' ').replace(/[^\S\n]*[\p{Cc}--\n][^\S\n]*/gv,' ').trim()
// Direction-isolated text for titles (a right-to-left host can't reorder the line).
const iso=s=>'\u2068'+s+'\u2069'
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'})
// The same rule as main.mjs open-external and pins.mjs.
export function safeUrl(href){
  if(typeof href!=='string' || !href || href.length>URL_MAX || /[\s\x00-\x1f\x7f]/.test(href)) return null
  let url
  try { url=new URL(href) } catch { return null }
  if((url.protocol!=='https:' && url.protocol!=='http:') || url.username || url.password || !url.hostname || url.href!==href) return null
  return url
}
// Opens straight in the browser (Bder). Unencrypted links and names written
// in international characters, which can imitate another site, still ask.
// preload.cjs checks the same on the pressed pin.
function direct(href){
  const url=safeUrl(href)
  return !!url && url.protocol==='https:' && !/(^|\.)xn--/i.test(url.hostname)
}
const linkHint=href=>direct(href) ? 'Opens in your browser' : 'Opens your browser after a check'
// What the user typed: a bare host gets https://; the reason when refused.
function typedUrl(text){
  const t=String(text ?? '').trim()
  if(!t) return {}
  if(t.length>URL_MAX) return {why:'Too long. Use an address of up to 2,048 characters.'}
  if(/[\s\x00-\x1f\x7f]/.test(t)) return {why:'Remove the spaces or line breaks from the address.'}
  const scheme=/^([a-z][a-z0-9+.-]*):/i.exec(t)?.[1]?.toLowerCase()
  if(scheme && scheme!=='http' && scheme!=='https' && !/^[^/]+:\d+/.test(t)) return {why:'Use a web address (http or https).'}
  let url
  try { url=new URL(scheme==='http' || scheme==='https' ? t : 'https://'+t) } catch { return {why:'That isn’t a web address.'} }
  if(url.username || url.password) return {why:'Remove the user name or password from the address.'}
  const ok=safeUrl(url.href)
  return ok ? {url:ok} : {why:'That isn’t a web address.'}
}
// One visible grapheme (pins.mjs glyph()).
export function glyph(value){
  if(typeof value!=='string' || !value || value.length>32) return null
  if([...graphemes.segment(value)].length!==1) return null
  if(/[\s\p{Cc}\p{Bidi_Control}\p{Cs}\p{Co}\p{Cn}]/u.test(value)) return null
  if(/\p{Cf}/u.test(value.replace(/[\u200d\ufe0e\ufe0f\u{e0020}-\u{e007f}]/gu,''))) return null
  return value
}
function cleanIcon(i){
  if(!i || typeof i!=='object') return null
  if((i.type==='emoji' || i.type==='symbol') && glyph(i.value)) return {type:i.type,value:i.value}
  if(i.type==='image' && typeof i.value==='string' && /^[0-9a-f]{32}$/.test(i.value)) return {type:'image',value:i.value}
  return null
}
function cleanPin(p){
  if(!p || typeof p!=='object' || typeof p.id!=='string' || !/^[0-9a-f]{16}$/.test(p.id)) return null
  const label=oneLine(p.label)
  if(chars(label)>LABEL) return null
  const base={id:p.id,label,icon:cleanIcon(p.icon),at:Number.isSafeInteger(p.at) ? p.at : 0,by:{name:oneLine(p.by?.name).slice(0,30)}}
  if(p.kind==='link'){ const url=safeUrl(p.url); return url ? {...base,kind:'link',url:url.href} : null }
  if(p.kind==='message'){
    const text=keepLines(p.msg?.text)
    if(!text || chars(text)>TEXT) return null
    return {...base,kind:'message',msg:{author:oneLine(p.msg?.author).slice(0,30),at:Number.isSafeInteger(p.msg?.at) ? p.msg.at : 0,text,excerpt:p.msg?.excerpt===true}}
  }
  return null
}
const hostOf=href=>{ try { return new URL(href).host } catch { return '' } }
const excerpt=(text,n=60)=>{ const t=oneLine(text); const g=[...graphemes.segment(t)].map(s=>s.segment); return g.length>n ? g.slice(0,n-1).join('')+'…' : t }
const nameOf=p=>p.label || (p.kind==='link' ? hostOf(p.url) : excerpt(p.msg.text,40))
const when=at=>at ? new Date(at).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : ''

// ---- images: sniff the real format and size, refuse animation, then
// decode (Chromium, sandboxed renderer) and re-encode one 40x40 PNG.
const be32=(b,i)=>((b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3])>>>0
function sniff(b){
  const ascii=(i,n)=>String.fromCharCode(...b.subarray(i,i+n))
  if(b.length>=24 && b[0]===0x89 && ascii(1,3)==='PNG'){
    let at=8, w=0, h=0, animated=false
    while(at+8<=b.length){
      const len=be32(b,at), type=ascii(at+4,4)
      if(type==='IHDR'){ w=be32(b,at+8); h=be32(b,at+12) }
      if(type==='acTL') animated=true
      if(type==='IDAT' || type==='IEND') break
      at+=len+12
    }
    return {mime:'image/png',w,h,animated}
  }
  if(b.length>=4 && b[0]===0xff && b[1]===0xd8 && b[2]===0xff){
    let at=2
    while(at+9<b.length){
      if(b[at]!==0xff){ at++; continue }
      const m=b[at+1]
      if(m===0xd8 || m===0x01 || (m>=0xd0 && m<=0xd7) || m===0xff){ at+=m===0xff ? 1 : 2; continue }
      const len=(b[at+2]<<8)|b[at+3]
      if(m>=0xc0 && m<=0xcf && m!==0xc4 && m!==0xc8 && m!==0xcc) return {mime:'image/jpeg',h:(b[at+5]<<8)|b[at+6],w:(b[at+7]<<8)|b[at+8],animated:false}
      if(m===0xda) break
      at+=2+len
    }
    return null
  }
  if(b.length>=30 && ascii(0,4)==='RIFF' && ascii(8,4)==='WEBP'){
    const kind=ascii(12,4)
    if(kind==='VP8X') return {mime:'image/webp',animated:!!(b[20]&0x02),w:1+(b[24]|(b[25]<<8)|(b[26]<<16)),h:1+(b[27]|(b[28]<<8)|(b[29]<<16))}
    if(kind==='VP8L') return {mime:'image/webp',animated:false,w:1+(b[21]|((b[22]&0x3f)<<8)),h:1+((b[22]>>6)|(b[23]<<2)|((b[24]&0x0f)<<10))}
    if(kind==='VP8 ') return {mime:'image/webp',animated:false,w:(b[26]|(b[27]<<8))&0x3fff,h:(b[28]|(b[29]<<8))&0x3fff}
    return null
  }
  if(b.length>=13 && (ascii(0,6)==='GIF87a' || ascii(0,6)==='GIF89a')){
    const w=b[6]|(b[7]<<8), h=b[8]|(b[9]<<8)
    let at=13+((b[10]&0x80) ? 3*(1<<((b[10]&7)+1)) : 0), frames=0
    while(at<b.length){
      const t=b[at]
      if(t===0x3b) break
      if(t===0x21){ at+=2; while(at<b.length && b[at]) at+=b[at]+1; at++; continue }
      if(t!==0x2c) return null
      frames++
      const flags=b[at+9]; at+=10
      if(flags&0x80) at+=3*(1<<((flags&7)+1))
      at++
      while(at<b.length && b[at]) at+=b[at]+1
      at++
    }
    return frames===1 ? {mime:'image/gif',w,h,animated:false} : frames>1 ? {mime:'image/gif',w,h,animated:true} : null
  }
  return null
}
export async function normalizeImage(bytes){
  if(!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>SOURCE_BYTES) return null
  const kind=sniff(bytes)
  if(!kind || kind.animated || !(kind.w>0 && kind.h>0) || kind.w>SOURCE_PX || kind.h>SOURCE_PX) return null
  let bmp
  try { bmp=await createImageBitmap(new Blob([bytes],{type:kind.mime}),{imageOrientation:'from-image'}) } catch { return null }
  try {
    if(!bmp.width || !bmp.height) return null
    const canvas=new OffscreenCanvas(ICON_PX,ICON_PX), ctx=canvas.getContext('2d')
    const s=Math.min(ICON_PX/bmp.width,ICON_PX/bmp.height), w=Math.max(1,Math.round(bmp.width*s)), h=Math.max(1,Math.round(bmp.height*s))
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(bmp,Math.floor((ICON_PX-w)/2),Math.floor((ICON_PX-h)/2),w,h)
    const out=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer())
    return out.length<=ICON_BYTES ? out : null
  } catch { return null } finally { bmp.close() }
}
const dataUrl=bytes=>{ let s=''; for(let i=0;i<bytes.length;i+=0x8000) s+=String.fromCharCode(...bytes.subarray(i,i+0x8000)); return 'data:image/png;base64,'+btoa(s) }

/**
 * @param {{api:any,$:(id:string)=>HTMLElement|null,warn:(t:string)=>void,
 *   current:()=>({state:any,room:string|null,endpoint:string|null}),
 *   history:(room:string)=>any[], select:(room:string)=>void, askLink:(href:string)=>void}} o
 */
export function createPins({api,$,warn,current,history,select,askLink}){
  let conn=Math.random().toString(36).slice(2)
  // scope key ('c:<cid>' or 's') -> {pins, at, loaded, loading, error, refused, proven}
  const lists=new Map()
  const localRefs=new Map() // pin id -> {conn, room, seq}: messages you pinned this connection
  const icons=new Map() // '<scope>|<id>' -> data URL | 'loading' | 'bad'

  // ---- where we are: a channel conversation (its pins + server pins) or
  // the Server broadcast (server pins). Direct messages have no pins.
  function where(){
    const {state,room,endpoint}=current()
    if(!state || !room || !endpoint || room.startsWith('dm:')) return null
    const def=state.channels.find(c=>c.isDefault)
    if(room==='server') return def ? {room,key:`${endpoint}|server`,scopes:[{kind:'server',key:'s',title:'Server pins',place:state.server || 'this server'}],name:'Server broadcast',server:true} : null
    const ch=state.channels.find(c=>c.id===room)
    if(!ch) return null
    const scopes=[{kind:'channel',cid:room,key:'c:'+room,title:'Channel pins',place:'#'+ch.name}]
    if(def) scopes.push({kind:'server',key:'s',title:'Server pins',place:state.server || 'this server'})
    return {room,key:`${endpoint}|c:${room}`,scopes,name:'#'+ch.name,server:false}
  }
  const wire=s=>s.kind==='server' ? {kind:'server'} : {kind:'channel',cid:s.cid}
  const listOf=s=>lists.get(s.key)
  const admin=()=>{ const r=current().state?.rights; return r?.known===true && r.admin===true }
  const editor=s=>{ const l=listOf(s); return !l?.refused && (admin() || !!l?.proven) }
  const canTry=s=>!listOf(s)?.refused
  // Keys and rows in order: channel pins, then server pins.
  function all(w){
    const out=[]
    for(const s of w?.scopes ?? []) for(const p of listOf(s)?.pins ?? []) out.push({...p,scope:s})
    return out
  }

  async function load(s,force=false){
    const have=lists.get(s.key)
    if(have?.loading || (!force && have?.loaded && Date.now()-have.loaded<STALE_MS)) return
    const entry={pins:[],...have,loading:true}
    lists.set(s.key,entry)
    const r=await api.pins('read',{scope:wire(s)}).catch(()=>({error:`${s.title} unavailable. Check your connection and try again.`}))
    if(lists.get(s.key)!==entry) return
    // A failed read never empties what was shown; it says why.
    lists.set(s.key,r?.error ? {...entry,loading:false,loaded:Date.now(),error:r.error,blind:r.refused==='read',again:false,stale:false} : {...entry,pins:(r.pins ?? []).map(cleanPin).filter(Boolean),at:r.at,loading:false,loaded:Date.now(),error:'',blind:false,again:false,stale:false})
    // Rights changed while this read was out: its answer may be stale.
    // (The grant already cleared the old refusal on this entry; a refusal
    // set since then is newer than the grant and stays.)
    if(entry.again){ const l=lists.get(s.key); if(l.error) lists.set(s.key,{...l,loaded:0}); if(where()?.scopes.some(x=>x.key===s.key)) return void load(s,true) }
    paint()
  }
  api.pinsEvents?.(value=>{
    const key=value?.scope==='server' ? 's' : typeof value?.cid==='string' ? 'c:'+value.cid : null
    if(!key || !lists.has(key)) return
    const w=where(), s=w?.scopes.find(x=>x.key===key)
    if(s) void load(s,true); else lists.get(key).loaded=0
  })

  // ---- icons
  function iconNode(i,s){
    const box=el('span','pn-ic')
    if(i?.type==='emoji'){ box.classList.add('pn-emo'); box.textContent=i.value; return box }
    if(i?.type==='symbol'){ box.classList.add('pn-sym'); box.textContent=i.value; return box }
    if(i?.type==='image'){
      const k=`${s.key}|${i.value}`, got=icons.get(k)
      if(got && got!=='loading' && got!=='bad'){ const img=el('img'); img.alt=''; img.src=got; img.width=18; img.height=18; box.append(img); return box }
      if(!got) void fetchIcon(s,i.value)
    }
    box.append(svg('pin')); box.classList.add('pn-app')
    return box
  }
  let iconLoads=0
  const iconQueue=[]
  async function fetchIcon(s,id){
    const k=`${s.key}|${id}`
    if(icons.has(k)) return
    icons.set(k,'loading')
    // At most three at a time, visible keys first (they ask first).
    if(iconLoads>=3) await new Promise(r=>iconQueue.push(r))
    iconLoads++
    try {
      const r=await api.pins('icon',{scope:wire(s),id}).catch(()=>null)
      icons.set(k,typeof r?.url==='string' && r.url.startsWith('data:image/png;base64,') ? r.url : 'bad')
    } finally { iconLoads--; iconQueue.shift()?.() }
    keySig=''; paint(); if(dropdown.matches(':popover-open') && view.name==='list') render()
  }

  // ---- the bar: key strip + pin
  const bar=el('div','pn-bar'); bar.id='pinBar'; bar.hidden=true
  bar.setAttribute('role','toolbar'); bar.setAttribute('aria-label','Pins')
  const strip=el('div','pn-keys')
  const handle=button('pn-handle oa-icbtn','','Pins')
  handle.id='pinHandle'; handle.append(svg('pin'))
  handle.setAttribute('aria-haspopup','dialog'); handle.setAttribute('aria-expanded','false'); handle.setAttribute('aria-controls','pinDrawer')
  bar.append(strip,handle)
  // Roving focus across keys and the pin: one Tab stop.
  bar.addEventListener('keydown',e=>{
    const items=[...bar.querySelectorAll('button')].filter(b=>!b.hidden && b.getClientRects().length), i=items.indexOf(document.activeElement)
    const n={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:items.length-1}[e.key]
    if(i<0 || n===undefined) return
    e.preventDefault()
    const to=items[(n+items.length)%items.length]
    for(const b of items) b.tabIndex=b===to?0:-1
    to.focus()
  })
  function keyButton(p){
    const b=button('pn-key'+(p.kind==='link'?' pn-go':''))
    b.tabIndex=-1
    b.append(iconNode(p.icon,p.scope))
    if(p.kind==='link') b.append(svg('arrow-up-right'))
    const scope=`${p.scope.title} · ${p.scope.place}`
    // The shared tooltip (hover and keyboard focus): name, then host, full address and what a click does.
    tip(b,{name:nameOf(p),what:p.kind==='link' ? `${iso(hostOf(p.url))}\n${iso(p.url)}\n${scope} · ${linkHint(p.url)}` : `${p.msg.author ? p.msg.author+': ' : ''}${excerpt(p.msg.text,120)}\n${scope} · Show message`})
    b.setAttribute('aria-label',p.kind==='link' ? `${nameOf(p)}, link to ${hostOf(p.url)}, ${p.scope.title}` : `${nameOf(p)}, pinned message, ${p.scope.title}`)
    b.dataset.pin=p.id; b.dataset.scope=p.scope.kind
    if(p.kind==='link') b.dataset.href=p.url
    b.onclick=()=>run(p)
    return b
  }
  let shownKeys=-1, keyList=[], keySig=''
  function paintKeys(w){
    keyList=all(w)
    const n=Math.min(keyList.length,KEYS)
    strip.replaceChildren(...keyList.slice(0,KEYS).map(keyButton))
    strip.style.setProperty('--pn-full',((n+(keyList.length>n?1:0))*KEY_W)+'px')
    shownKeys=-1
    fit()
  }
  // The largest k <= 5 with 32 x (k + (n > k ? 1 : 0)) <= the strip's room;
  // none fits: the pin alone (no orphan +N).
  function fit(){
    const keys=[...strip.querySelectorAll(':scope>.pn-key:not(.pn-more)')], total=keyList.length
    // Measure with the strip in the row (a hidden strip has no width).
    strip.classList.remove('pn-none')
    const room=total ? Math.floor((strip.getBoundingClientRect().width+0.5)/KEY_W) : 0
    if(!total) shownKeys=-1
    let show=0
    for(let k=Math.min(keys.length,KEYS);k>0;k--) if(k+(total>k?1:0)<=room){ show=k; break }
    if(!total) show=0
    if(show===shownKeys){ strip.classList.toggle('pn-none',!show); return }
    shownKeys=show
    keys.forEach((k,i)=>{ k.hidden=i>=show })
    strip.querySelector('.pn-more')?.remove()
    if(show && total>show){
      const more=button('pn-key pn-more','+'+(total-show),`${total-show} more pin${total-show===1?'':'s'}`)
      more.tabIndex=-1
      more.onclick=()=>openAt({name:'list',reveal:show})
      strip.append(more)
    }
    strip.classList.toggle('pn-none',!show)
    const first=[...bar.querySelectorAll('button')].find(b=>!b.hidden && b.getClientRects().length)
    for(const b of bar.querySelectorAll('button')) b.tabIndex=b===first?0:-1
  }
  new ResizeObserver(()=>fit()).observe(strip)

  // ---- placing the bar: side Chat head (before x) or the top bar's end
  function place(w){
    const side=$('sideHeading'), pane=$('conversation')
    const visible=!!w && !!pane && !pane.hidden
    bar.hidden=!visible
    if(!visible){ if(dropdown.matches(':popover-open')) dropdown.hidePopover(); return false }
    const host=side && !side.hidden ? side : $('snBar')
    if(host===side){ const x=$('closeChat'); if(x && bar.nextElementSibling!==x) x.before(bar) }
    else if(bar.parentElement!==host || host.lastElementChild!==bar) host.append(bar)
    side?.classList.toggle('pn-head',host===side)
    for(const s of w.scopes) void load(s)
    return true
  }
  let lastKey='', rightsSig=''
  // A refusal is remembered only until your rights or groups change (the
  // server pushes both): then every list may be tried again and is re-read.
  function rightsChanged(){
    const {state}=current()
    const me=state?.people?.find(p=>p.id===state.self)
    const sig=JSON.stringify([state?.rights ?? null,me?.groups ?? null,me?.cgroup ?? null])
    if(sig===rightsSig) return
    const first=!rightsSig
    rightsSig=sig
    if(first) return
    // A refused write and a failed read (e.g. "You need file upload
    // permission…") both may be stale now: read the shown lists again.
    const again=new Set()
    // A read still in flight was asked with the old rights: let it finish
    // (two reads at once trip the server's flood limit), then read once more.
    for(const [key,l] of lists){
      // The old refusal is cleared on the entry itself (both reads spread it);
      // a refusal that lands after this point still marks it again.
      if(l.loading){ l.again=true; l.refused=false; continue }
      if(l.refused || l.error){ lists.set(key,{...l,refused:false,loaded:0}); again.add(key) }
      // A list that loaded may no longer be readable: it is read when the
      // drawer next opens (not now, so a burst of rights pushes costs no reads).
      else l.stale=true
    }
    for(const s of where()?.scopes ?? []) if(again.has(s.key)) void load(s,true)
  }
  function paint(){
    rightsChanged()
    const w=where()
    if(!place(w)) return
    // Rebuild the keys only when what they show changes.
    const sig=w.key+'|'+all(w).map(p=>[p.scope.key,p.id,p.icon?.type,p.icon?.value,icons.get(`${p.scope.key}|${p.icon?.value}`) ?? '',p.label,p.url ?? ''].join(',')).join(';')
    if(sig!==keySig){ keySig=sig; paintKeys(w) }
    const count=all(w).length
    const label=count ? `Pins in ${w.name} (${count})` : `Pins in ${w.name}`
    if(handle.title!==label){ handle.title=label; handle.setAttribute('aria-label',label) }
    if(lastKey && lastKey!==w.key){ stack=[]; view={name:'list'}; if(dropdown.matches(':popover-open')) dropdown.hidePopover() }
    else if(dropdown.matches(':popover-open') && view.name==='list') render({keep:true})
    lastKey=w.key
  }

  // ---- the dropdown: one anchored auto popover, its body swapped per step
  const dropdown=el('div','pn-box'); dropdown.id='pinDrawer'; dropdown.popover='auto'
  dropdown.setAttribute('role','dialog')
  document.body.append(dropdown)
  handle.popoverTargetElement=dropdown
  // view: the step shown; stack: steps Back returns to (with their scroll).
  let view={name:'list'}, stack=[], draftKey=''
  dropdown.addEventListener('beforetoggle',e=>{
    if(e.newState!=='open') return
    const w=where()
    // A draft for this exact conversation survives a light dismiss.
    if(draftKey!==w?.key || pendingOpen){ if(!pendingOpen){ view={name:'list'}; stack=[] } }
    pendingOpen=null
    draftKey=w?.key ?? ''
    render()
    // Opening is a fresh look: a list that failed, or one older than a short
    // window, is read again. The server pushes nothing when only a room's
    // file powers change, so a cached list could outlive the right to see it.
    // (A stale list read in the last few seconds is current enough.)
    if(w) for(const s of w.scopes){ const l=listOf(s), age=Date.now()-(l?.loaded || 0); void load(s,!!l?.error || (!!l?.stale && age>FRESH_MS) || age>REOPEN_MS) }
  })
  dropdown.addEventListener('toggle',e=>{
    const open=e.newState==='open'
    handle.setAttribute('aria-expanded',String(open)); handle.classList.toggle('pn-on',open)
    if(open){ position(); focusFirst() }
    else if(dropdown.contains(document.activeElement) || document.activeElement===document.body) handle.focus()
  })
  // Escape steps back, then closes (the popover's own Escape).
  dropdown.addEventListener('keydown',e=>{
    if(e.key==='Escape' && stack.length){ e.preventDefault(); e.stopPropagation(); back() }
  })
  let pendingOpen=null
  function openAt(next){
    pendingOpen=next; view=next; stack=[]
    if(dropdown.matches(':popover-open')){ pendingOpen=null; render(); focusFirst() }
    else dropdown.showPopover()
  }
  function go(next){ stack.push({view,scroll:dropdown.querySelector('.pn-body')?.scrollTop ?? 0,focus:document.activeElement?.dataset?.row}); view=next; render(); focusFirst() }
  function back(){
    const prev=stack.pop()
    if(!prev){ view={name:'list'}; render(); return focusFirst() }
    view=prev.view; render()
    const body=dropdown.querySelector('.pn-body')
    if(body) body.scrollTop=prev.scroll
    const row=prev.focus && dropdown.querySelector(`[data-row="${CSS.escape(prev.focus)}"]`)
    if(row) row.focus(); else focusFirst()
  }
  function home(){ stack=[]; view={name:'list'}; render(); focusFirst() }
  // Under the pin, trailing edge at the pin, inside the chat column with
  // 8 px margins, never sideways and never over the stage; capped above
  // the composer.
  function position(){
    if(!dropdown.matches(':popover-open')) return
    const pin=handle.getBoundingClientRect(), chat=$('conversation')?.getBoundingClientRect()
    const left0=chat?.width ? chat.left : 0, right0=chat?.width ? chat.right : innerWidth
    const width=Math.max(200,Math.min(304,right0-left0-16))
    let right=Math.min(pin.right,right0-8), left=right-width
    if(left<left0+8){ left=left0+8 }
    const top=pin.bottom+8
    const limit=($('composer')?.getBoundingClientRect().top || innerHeight)-8
    dropdown.style.setProperty('left',Math.round(left)+'px')
    dropdown.style.setProperty('top',Math.round(top)+'px')
    dropdown.style.setProperty('width',Math.round(width)+'px')
    dropdown.style.setProperty('max-height',Math.round(Math.max(160,Math.min(316,limit-top)))+'px')
  }
  addEventListener('resize',()=>position())
  function focusFirst(){ requestAnimationFrame(()=>(dropdown.querySelector('[data-autofocus]') ?? dropdown.querySelector('.pn-body button:enabled') ?? dropdown.querySelector('.pn-edit input,.pn-edit button,.pn-dh button'))?.focus()) }

  // ---- running a pin
  function run(p){
    if(p.kind==='link'){
      if(dropdown.matches(':popover-open')) dropdown.hidePopover()
      if(!direct(p.url)) return askLink(p.url)
      return void api.openExternal(p.url).then(error=>{ if(error) warn(error) },()=>warn('Could not open your browser.'))
    }
    const ref=localRefs.get(p.id)
    if(ref && ref.conn===conn && jump(ref)){ if(dropdown.matches(':popover-open')) dropdown.hidePopover(); return }
    if(dropdown.matches(':popover-open')) go({name:'saved',pin:p})
    else openAt({name:'saved',pin:p})
  }
  // Exact local match only (this connection, this room, this message number).
  const backTo=button('pn-return oa-btn oa-btn--sm oa-btn--primary','Back to chat position'); backTo.hidden=true
  let returnTop=null
  backTo.onclick=()=>{ const log=$('messages'); if(log && returnTop!==null) log.scrollTop=returnTop; backTo.hidden=true; returnTop=null }
  function jump(ref){
    if(!(history(ref.room) ?? []).some(m=>m.seq===ref.seq)) return false
    if(current().room!==ref.room) select(ref.room)
    const log=$('messages'), node=[...(log?.children ?? [])].find(n=>n.seq===ref.seq)
    if(!node) return false
    returnTop=log.scrollTop
    node.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
    node.classList.add('pn-target')
    setTimeout(()=>node.classList.remove('pn-target'),2400)
    if(!backTo.isConnected) $('conversation')?.append(backTo)
    backTo.hidden=false
    setTimeout(()=>{ backTo.hidden=true },12000)
    return true
  }

  // ---- changes
  async function commit(s,change,image){
    const r=await api.pins('write',{scope:wire(s),change,...(image?{image}:{})}).catch(()=>({error:`${s.title} unavailable. Check your connection and try again.`}))
    const entry=lists.get(s.key) ?? {pins:[]}
    if(r?.error){
      // A read in flight keeps its entry (replacing it would drop that read
      // and leave loading:true for good): mark the refusal on it instead.
      if(r.code===2568){ if(entry.loading) entry.refused=true; else lists.set(s.key,{...entry,refused:true}) }
      if(r.code==='gone' || r.code==='changed') void load(s,true)
      return r
    }
    lists.set(s.key,{...entry,pins:(r.pins ?? []).map(cleanPin).filter(Boolean),at:r.at,loaded:Date.now(),loading:false,error:'',proven:true,refused:false})
    keySig=''; paint()
    return r
  }

  // ---- rendering
  function head(title,{root=false,after=null}={}){
    const h=el('div','pn-dh')
    if(!root){ const b=button('pn-back oa-icbtn','','Back (Esc)'); b.append(svg('down')); b.onclick=()=>back(); h.append(b) }
    const t=el('strong','',title); t.title=title
    h.append(t)
    if(after) h.append(after)
    dropdown.setAttribute('aria-label',title)
    return h
  }
  function foot(...buttons){ const f=el('div','pn-save'); f.append(...buttons.filter(Boolean)); return f }
  const note=(text,cls='')=>el('small','pn-note'+(cls?' '+cls:''),text)
  function command(text,ic,fn,{autofocus=false,cls=''}={}){
    const b=button('pn-cmd'+(cls?' '+cls:''))
    if(ic) b.append(svg(ic))
    b.append(el('span','',text))
    if(autofocus) b.dataset.autofocus=''
    b.onclick=fn
    return b
  }
  function render({keep=false}={}){
    const body=dropdown.querySelector('.pn-body'), scroll=body?.scrollTop ?? 0
    const focusRow=keep ? document.activeElement?.dataset?.row : null
    const w=where()
    if(!w){ dropdown.replaceChildren(head('Pins',{root:true}),wrap('pn-edit',note('Open a channel to see its pins.'))); return }
    const fn={list:renderList,add:renderAdd,link:renderForm,message:renderForm,choose:renderChoose,icon:renderIcon,menu:renderMenu,unpin:renderUnpin,saved:renderSaved}[view.name] ?? renderList
    fn(w)
    if(keep){
      const b=dropdown.querySelector('.pn-body'); if(b) b.scrollTop=scroll
      const row=focusRow && dropdown.querySelector(`[data-row="${CSS.escape(focusRow)}"]`); if(row) row.focus()
    }
    position()
  }
  function addButton(w){
    const any=w.scopes.find(editor), tryable=w.scopes.find(canTry)
    if(any){ const b=button('pn-add','',`Add to ${w.name}`); b.append(svg('plus'),el('span','','Add')); b.onclick=()=>go({name:'add'}); return b }
    // Rights unknown or refused: say View only; while a save could still
    // work, pressing it lets you try (the server decides).
    const v=button('pn-view','View only')
    if(tryable){ v.title=`Pins can be changed by people with file upload permission in ${w.name}. Select to try adding one.`; v.onclick=()=>go({name:'add',trying:true}) }
    else { v.disabled=true; v.title='You need file upload permission to change pins here.' }
    return v
  }
  function renderList(w){
    const title=w.server ? 'Server pins' : `Pins in ${w.name}`
    const body=el('div','pn-body'); body.setAttribute('role','list')
    const groups=w.scopes.map(s=>({s,l:listOf(s)}))
    const total=all(w).length
    const both=groups.filter(g=>g.l?.pins?.length || g.l?.error).length>1 || (!w.server && groups[1]?.l?.pins?.length)
    for(const {s,l} of groups){
      const pins=l?.pins ?? []
      if(!w.server && s.kind==='server' && !pins.length && !l?.error) continue
      if(both || (s.kind==='server' && !w.server)){ const g=el('div','pn-group'); g.append(el('span','',s.kind==='server' ? 'Server pins' : 'Channel pins'),el('small','',s.kind==='server' ? s.place : '')); body.append(g) }
      // Not allowed to see them: no Retry (it re-reads by itself when your
      // groups change and on reopening; retrying can't help).
      if(l?.blind && !pins.length){
        const box=el('div','pn-state')
        box.append(el('strong','',s.kind==='server' ? 'Can’t see server pins' : 'Can’t see channel pins'),note(l.error))
        body.append(box)
        continue
      }
      if(l?.error && !pins.length){
        const box=el('div','pn-state')
        const rest=l.error.startsWith(`${s.title} unavailable. `) ? l.error.slice(`${s.title} unavailable. `.length) : l.error
        box.append(el('strong','',`${s.title} unavailable`),note(rest))
        body.append(box,command('Retry',null,()=>{ void load(s,true); render() }))
        continue
      }
      for(const p of pins) body.append(row({...p,scope:s}))
      if(l?.error) body.append(note(l.error,'warn'))
    }
    const loading=groups.some(g=>!g.l?.loaded)
    if(!total && !groups.some(g=>g.l?.error)){
      if(loading){ body.append(wrap('pn-state',note('Loading pins…'))) }
      else if(w.scopes.some(editor)){
        const box=el('div','pn-state'); box.append(el('strong','','No pins yet'),note(w.server ? 'Pin a message or link for this server.' : 'Pin a message or link for this channel.'))
        body.append(box,...addCommands(w))
      } else body.append(wrap('pn-state',note('No pins yet. People with file upload permission can add pins.')))
    }
    // Nothing could be read: no Add (Retry is the action).
    // Not allowed to see any shown list: no "View only" either (nothing is viewable).
    const down=groups.every(g=>g.l?.error && !g.l.pins?.length) || (!total && groups.some(g=>g.l?.blind))
    const parts=[head(title,{root:true,after:down ? null : addButton(w)}),body]
    const scope=w.server ? 'server pins' : 'pins'
    if(total>=MAX && w.scopes.some(editor)) parts.push(el('div','pn-grip',`${total} ${scope} · Unpin one to add another.`))
    else if(total>5){ const g=el('div','pn-grip'); g.dataset.total=total; parts.push(g) }
    dropdown.replaceChildren(...parts)
    const grip=dropdown.querySelector('.pn-grip[data-total]')
    if(grip){
      const rows=()=>[...body.querySelectorAll('.pn-row')]
      const upd=()=>{ const r=rows(), top=body.getBoundingClientRect(), vis=r.map((x,i)=>[x.getBoundingClientRect(),i]).filter(([b])=>b.bottom>top.top+4 && b.top<top.bottom-4).map(([,i])=>i)
        grip.textContent=vis.length ? `${vis[0]+1}–${vis.at(-1)+1} of ${total} ${scope}` : `${total} ${scope}` }
      body.addEventListener('scroll',upd,{passive:true}); requestAnimationFrame(upd)
    }
    if(view.reveal!==undefined){
      const r=body.querySelectorAll('.pn-row')[view.reveal]
      requestAnimationFrame(()=>{ r?.scrollIntoView({block:'start'}); r?.querySelector('.pn-item')?.focus() })
      delete view.reveal
    }
  }
  function row(p){
    const r=el('div','pn-row'); r.setAttribute('role','listitem')
    const main=button('pn-item'); main.dataset.row=p.id
    if(p.kind==='link') main.dataset.href=p.url
    const text=el('span','pn-txt')
    const sub=p.kind==='link' ? hostOf(p.url) : `${p.msg.author ? p.msg.author+' · ' : ''}${oneLine(p.msg.text)}`
    text.append(el('b','',nameOf(p)),el('small','',sub))
    main.append(iconNode(p.icon,p.scope),text)
    if(p.kind==='link') main.append(svg('square-arrow-out-up-right'))
    main.title=p.kind==='link' ? `${nameOf(p)}\n${iso(p.url)}\n${p.scope.title} · ${linkHint(p.url)}` : `${nameOf(p)} · ${p.scope.title}\n${excerpt(p.msg.text,160)}`
    main.onclick=()=>run(p)
    main.onkeydown=e=>{ if(e.altKey && (e.key==='ArrowUp' || e.key==='ArrowDown') && editor(p.scope)){ e.preventDefault(); void move(p,e.key==='ArrowUp'?-1:1) } }
    r.append(main)
    if(editor(p.scope)){
      const more=button('pn-dots oa-icbtn','',`Actions for ${nameOf(p)}`); more.append(svg('more'))
      more.onclick=()=>go({name:'menu',pin:p})
      r.append(more)
    }
    return r
  }
  async function move(p,by){
    const r=await commit(p.scope,{type:'move',id:p.id,by})
    if(r?.error) return warn(r.error)
    render({keep:true})
    dropdown.querySelector(`[data-row="${CSS.escape(p.id)}"]`)?.focus()
  }
  function addCommands(w){
    return [command('Pin a link…','square-arrow-out-up-right',()=>go({name:'link',...defaults(w)})),
      command('Pin a message…','chat',()=>go({name:'choose'}))]
  }
  // Fresh form state; the audience starts at what this conversation shows.
  function defaults(w){ return {fields:{address:'',label:'',icon:null,image:null},scope:w.scopes[0].key} }
  function renderAdd(w){
    const body=el('div','pn-body')
    const cmds=addCommands(w); cmds[0].dataset.autofocus=''
    body.append(...cmds)
    dropdown.replaceChildren(head(w.server ? 'Add to server pins' : `Add to ${w.name}`),body)
  }
  function renderChoose(w){
    const list=(history(w.room) ?? []).filter(m=>typeof m.text==='string' && m.text.trim()).slice(-60).reverse()
    const body=el('div','pn-body')
    if(!list.length) body.append(wrap('pn-state',note('No messages in this session yet. Only messages received while connected can be pinned.')))
    for(const m of list){
      const b=button('pn-item pn-msg'); b.dataset.row='m'+m.seq
      const t=el('span','pn-txt'); t.append(el('b','',`${oneLine(m.author)} · ${when(m.at)}`),el('small','',oneLine(m.text)))
      b.append(t); b.onclick=()=>go({name:'message',msg:m,...defaults(w)})
      const r=el('div','pn-row'); r.append(b); body.append(r)
    }
    dropdown.replaceChildren(head('Choose a message'),body)
  }
  function renderMenu(w){
    const p=view.pin, list=listOf(p.scope)?.pins ?? [], i=list.findIndex(q=>q.id===p.id)
    const edit=el('div','pn-edit'); edit.append(note(`${p.scope.kind==='server' ? 'Server pins' : 'Shared in '+p.scope.place} · ${p.kind==='link' ? hostOf(p.url) : (p.msg.author || 'message')}`))
    const body=el('div','pn-body')
    const up=command('Move up','down',()=>void move(p,-1).then(()=>back()),{cls:'pn-up'}), down=command('Move down','down',()=>void move(p,1).then(()=>back()))
    up.disabled=i<=0; down.disabled=i<0 || i>=list.length-1
    body.append(command('Edit pin…','pencil',()=>go({name:p.kind==='link'?'link':'message',edit:p,scope:p.scope.key,fields:{address:p.url ?? '',label:p.label,icon:p.icon,image:null},msg:p.msg}),{autofocus:true}),up,down,
      command('Unpin…','close',()=>go({name:'unpin',pin:p})))
    dropdown.replaceChildren(head(nameOf(p)),edit,body)
  }
  function renderUnpin(w){
    const p=view.pin, name=nameOf(p)
    const edit=el('div','pn-edit',p.scope.kind==='server' ? `Remove “${name}” from server pins? Everyone loses this button. The original message won’t change.` : `Remove “${name}” from ${p.scope.place}? Everyone loses this button. The original message won’t change.`)
    const err=note('','warn'); err.hidden=true; err.setAttribute('role','alert'); edit.append(err)
    const no=button('oa-btn oa-btn--sm','Cancel'), yes=button('oa-btn oa-btn--sm oa-btn--primary','Unpin')
    no.dataset.autofocus=''; no.onclick=()=>back()
    yes.onclick=async()=>{
      yes.disabled=true
      const r=await commit(p.scope,{type:'remove',id:p.id})
      if(r?.error){ err.textContent=r.error; err.hidden=false; yes.disabled=false; return }
      home()
    }
    dropdown.replaceChildren(head('Unpin for everyone?'),edit,foot(no,yes))
  }
  function renderSaved(w){
    const p=view.pin, edit=el('div','pn-edit')
    const name=el('div','pn-named'); name.append(iconNode(p.icon,p.scope),el('strong','',nameOf(p)))
    const quote=el('p','pn-quote',p.msg.text)
    edit.append(name,note(`${p.msg.author || 'Someone'}${p.msg.at ? ' · '+when(p.msg.at) : ''}`),quote,
      ...(p.msg.excerpt ? [note(`Excerpt · first ${chars(p.msg.text)} characters`)] : []),
      note('Shared copy · author not verified.'),note('The original isn’t in this session.'))
    const all=button('oa-btn oa-btn--sm','All pins'), copy=button('oa-btn oa-btn--sm oa-btn--primary','Copy text')
    all.onclick=()=>home()
    copy.onclick=()=>{
      let done=false
      const put=e=>{ e.clipboardData.setData('text/plain',p.msg.text); e.preventDefault(); e.stopImmediatePropagation(); done=true }
      document.addEventListener('copy',put,true)
      try { document.execCommand('copy') } catch { /* fall through */ }
      document.removeEventListener('copy',put,true)
      copy.textContent=done ? 'Copied' : 'Select the text and press Ctrl+C'
      setTimeout(()=>{ copy.textContent='Copy text' },1600)
    }
    dropdown.replaceChildren(head('Saved message'),edit,foot(all,copy))
  }

  // Pin a link / Pin message / Edit: one form. Fields live in `view`, so
  // Back from the icon picker and a light dismiss keep what was typed.
  function renderForm(w){
    const v=view, isLink=v.name==='link', edit=v.edit, f=v.fields
    const scopes=w.scopes.filter(s=>!edit || s.key===v.scope)
    let s=w.scopes.find(x=>x.key===v.scope) ?? w.scopes[0]
    const box=el('div','pn-edit'), form=el('form','pn-form'); form.noValidate=true; form.id='pinForm'
    let url=null
    const hint=note('','pn-host')
    if(isLink){
      const lab=el('label','','Web address'), address=el('input')
      address.type='url'; address.maxLength=URL_MAX+64; address.spellcheck=false; address.autocomplete='off'; address.placeholder='https://'
      address.value=f.address; address.dataset.autofocus=''
      lab.append(address); form.append(lab,hint)
      const check=()=>{ f.address=address.value; const r=typedUrl(address.value); url=r.url ?? null
        hint.classList.toggle('warn',!!r.why); hint.replaceChildren(...(url ? ['Opens ',el('b','',iso(url.host)),url.protocol==='http:' ? ' · not encrypted (http)' : ''] : r.why ? [r.why] : [])); hint.hidden=!url && !r.why; sync() }
      address.oninput=check
      queueMicrotask(check)
    } else {
      const m=v.msg, text=keepLines(m?.text ?? ''), g=[...graphemes.segment(text)].map(x=>x.segment)
      const cut=g.length>TEXT, kept=cut ? g.slice(0,TEXT).join('') : text
      v.kept={text:kept,cut}
      const q=el('div','pn-quote'); q.append(note(`${oneLine(m?.author) || 'Someone'}${m?.at ? ' · '+when(m.at) : ''}`),el('p','',kept))
      form.append(q)
      if(cut) form.append(note(`Excerpt · first ${TEXT} characters`))
    }
    const lab2=el('label','','Label (optional)'), label=el('input'); label.maxLength=LABEL*2; label.autocomplete='off'
    label.value=f.label; label.placeholder=isLink ? 'Defaults to the site name' : 'Defaults to the message'
    if(!isLink) label.dataset.autofocus=''
    label.oninput=()=>{ f.label=label.value; sync() }
    lab2.append(label); form.append(lab2)
    // Button icon: current miniature + search affordance -> icon picker.
    const iconRow=button('pn-iconline','',`Button icon: ${f.image ? 'image' : f.icon ? f.icon.value : 'pin'}. Search or choose another`)
    const mini=f.image ? (()=>{ const b=el('span','pn-ic'); const i=el('img'); i.alt=''; i.src=f.image.url; b.append(i); return b })() : iconNode(f.icon,s)
    iconRow.append(mini,el('span','','Button icon'),svg('search'))
    iconRow.onclick=()=>go({name:'icon',tab:f.image ? 'image' : f.icon?.type==='symbol' ? 'symbol' : 'emoji',fields:f})
    form.append(iconRow)
    // Audience: this conversation's list; Entire server only when offered.
    const aud=el('div','pn-aud')
    if(!edit && scopes.length>1 && scopes[1] && (editor(scopes[1]) || admin())){
      const seg=el('div','pn-seg'); seg.setAttribute('role','radiogroup'); seg.setAttribute('aria-label','Who sees it')
      for(const x of scopes){
        const b=button('',x.kind==='server' ? 'Entire server' : 'This channel'); b.setAttribute('role','radio'); b.setAttribute('aria-checked',String(x.key===s.key))
        b.onclick=()=>{ v.scope=x.key; render() }
        seg.append(b)
      }
      aud.append(seg)
    }
    if(aud.childElementCount) form.append(aud)
    // Who can see it: always in the pinned footer, one line (full text on hover).
    const what=isLink ? 'link' : 'copy'
    const disclose=note(s.kind==='server' ? `Anyone with file access on the server can see this ${what}.` : `Anyone with file access can see this ${what}.`,'pn-who')
    disclose.title=s.kind==='server' ? `Shown across ${s.place}’s channels. Anyone who can read the default channel’s files can see this ${what}.` : `Anyone who can read ${s.place}’s files can see this ${what}, including people outside the channel.`
    const err=note(v.error ?? '','warn'); err.hidden=!v.error; err.setAttribute('role','alert')
    form.append(err)
    box.append(form)
    const cancel=button('oa-btn oa-btn--sm','Cancel'), save=button('oa-btn oa-btn--sm oa-btn--primary','')
    save.type='submit'; save.setAttribute('form','pinForm')
    cancel.onclick=()=>{ v.error=''; home() }
    const target=s.kind==='server' ? 'Pin to server' : chars(s.place)>18 ? 'Pin to channel' : `Pin to ${s.place}`
    function sync(){
      save.textContent=v.busy ? 'Saving…' : edit ? 'Save changes' : target
      save.disabled=!!v.busy || !!listOf(s)?.refused || (isLink && !url) || chars(oneLine(label.value))>LABEL
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      if(save.disabled) return
      const lbl=oneLine(label.value)
      const iconPart=f.image ? {} : f.icon ? {icon:f.icon} : edit ? {icon:null} : {}
      let pin
      if(isLink) pin={kind:'link',label:lbl,url:url.href,...iconPart}
      else pin={kind:'message',label:lbl,msg:{author:oneLine(v.msg.author),at:v.msg.at ?? 0,text:v.kept.text,excerpt:v.kept.cut},...iconPart}
      const change=edit ? {type:'edit',id:edit.id,was:{label:edit.label,url:edit.url ?? '',icon:edit.icon},pin:isLink ? {label:lbl,url:url.href,...iconPart} : {label:lbl,...iconPart}} : {type:'add',pin}
      v.busy=true; sync(); err.hidden=true
      const r=await commit(s,change,f.image?.bytes)
      v.busy=false
      if(r?.error){
        // Refused by the server: Back shows the list (View only), never the add steps again.
        if(listOf(s)?.refused) stack=[]
        v.error=r.error; err.textContent=r.error; err.hidden=false; sync(); err.scrollIntoView({block:'nearest'}); return
      }
      if(!isLink && !edit && r.id && v.msg?.seq!==undefined) localRefs.set(r.id,{conn,room:w.room,seq:v.msg.seq})
      v.error=''; stack=[]; view={name:'list'}; render()
      const id=r.id ?? edit?.id
      requestAnimationFrame(()=>{ const n=id && dropdown.querySelector(`[data-row="${CSS.escape(id)}"]`); n?.scrollIntoView({block:'nearest'}); (n ?? dropdown.querySelector('.pn-body button'))?.focus() })
    }
    sync()
    const footer=foot(cancel,save); footer.prepend(disclose)
    dropdown.replaceChildren(head(edit ? (isLink ? 'Edit link' : 'Edit pin') : isLink ? 'Pin a link' : 'Pin message'),box,footer)
  }

  // ---- Button icon: Emoji / Symbol / Image in the same dropdown.
  let catalog=null
  function renderIcon(w){
    const v=view, f=v.fields
    const tabs=el('div','pn-tabs'); tabs.setAttribute('role','tablist')
    for(const [id,name] of [['emoji','Emoji'],['symbol','Symbol'],['image','Image']]){
      const t=button('',name); t.setAttribute('role','tab'); t.setAttribute('aria-selected',String(v.tab===id))
      t.onclick=()=>{ v.tab=id; render(); focusFirst() }
      tabs.append(t)
    }
    const parts=[head('Button icon'),tabs]
    const done=icon=>{ f.icon=icon; f.image=null; back() }
    if(v.tab==='emoji'){
      catalog??=emojiCatalog()
      const query=el('div','pn-query'), q=el('input')
      q.type='search'; q.placeholder='Search emoji'; q.setAttribute('aria-label','Search emoji'); q.autocomplete='off'; q.dataset.autofocus=''; q.value=v.q ?? ''
      query.append(svg('search'),q)
      const sub=el('div','pn-sub'); sub.setAttribute('role','status')
      const grid=el('div','pn-grid'); grid.setAttribute('role','listbox'); grid.setAttribute('aria-label','Emoji')
      const fill=()=>{
        v.q=q.value
        const hits=q.value.trim() ? findEmoji(q.value,400) : catalog
        sub.textContent=q.value.trim() ? (hits.length ? `${hits.length} match${hits.length===1?'':'es'}` : 'No matches. Try another name.') : 'All emoji'
        let section=''
        const cells=[]
        for(const e of hits){
          if(!q.value.trim() && e.section!==section){ section=e.section; cells.push(el('div','pn-gsec',section)) }
          const b=button('pn-cell','',e.name); b.setAttribute('role','option'); b.tabIndex=-1
          b.append(el('span','pn-emo',e.glyph)); b.onclick=()=>done({type:'emoji',value:e.glyph})
          if(f.icon?.value===e.glyph) b.setAttribute('aria-selected','true')
          cells.push(b)
        }
        grid.replaceChildren(...cells)
        const first=grid.querySelector('.pn-cell'); if(first) first.tabIndex=0
      }
      q.oninput=fill
      q.onkeydown=e=>{ if(e.key==='ArrowDown' || e.key==='Enter'){ const c=grid.querySelector('.pn-cell'); if(c){ e.preventDefault(); if(e.key==='Enter') c.click(); else c.focus() } } }
      grid.onkeydown=e=>{
        const cells=[...grid.querySelectorAll('.pn-cell')], i=cells.indexOf(document.activeElement)
        if(i<0) return
        const cols=Math.max(1,Math.round(grid.clientWidth/(cells[0].offsetWidth || 32)))
        const n={ArrowRight:i+1,ArrowLeft:i-1,ArrowDown:i+cols,ArrowUp:i-cols,Home:0,End:cells.length-1}[e.key]
        if(n===undefined) return
        e.preventDefault()
        if(n<0){ q.focus(); return }
        const to=cells[Math.min(n,cells.length-1)]; cells[i].tabIndex=-1; to.tabIndex=0; to.focus(); to.scrollIntoView({block:'nearest'})
      }
      fill()
      parts.push(query,sub,grid)
    } else if(v.tab==='symbol'){
      const edit=el('div','pn-edit'), lab=el('label','','Type or paste one character'), input=el('input')
      input.autocomplete='off'; input.spellcheck=false; input.dataset.autofocus=''; input.value=v.sym ?? (f.icon?.type==='symbol' ? f.icon.value : '')
      lab.append(input)
      const preview=el('div','pn-preview'), why=note('Use a single visible letter or symbol.')
      edit.append(lab,preview,why)
      const use=button('oa-btn oa-btn--sm oa-btn--primary','Use symbol'), backB=button('oa-btn oa-btn--sm','Back')
      backB.onclick=()=>back()
      const check=()=>{
        v.sym=input.value
        const t=input.value.trim()===input.value ? input.value : ''
        const ok=glyph(t)
        preview.replaceChildren(...(ok ? [iconNode({type:'symbol',value:ok},w.scopes[0]),el('strong','',f.label || 'Button preview')] : []))
        const n=[...graphemes.segment(input.value)].length
        why.textContent=!input.value ? 'Use a single visible letter or symbol.' : ok ? 'Shown as text on every Soundstage. If a font lacks it, use Image.' : /\n/.test(input.value) ? 'Use one line with one character.' : n>1 ? `That’s ${n} characters. Use just one.` : 'That character is invisible or a control character. Use a visible one.'
        why.classList.toggle('warn',!!input.value && !ok)
        use.disabled=!ok
      }
      input.oninput=check
      input.onkeydown=e=>{ if(e.key==='Enter' && !use.disabled){ e.preventDefault(); use.click() } }
      use.onclick=()=>done({type:'symbol',value:glyph(input.value)})
      check()
      parts.push(edit,foot(backB,use))
    } else {
      const edit=el('div','pn-edit'), row=el('div','pn-pick')
      const paste=button('oa-btn oa-btn--sm','Paste image'), choose=button('oa-btn oa-btn--sm','Choose file…')
      paste.dataset.autofocus=''
      row.append(paste,choose)
      const file=el('input'); file.type='file'; file.accept='image/png,image/jpeg,image/webp,image/gif'; file.hidden=true
      const msg=note('Paste with Ctrl+V or choose a still image.'), preview=el('div','pn-preview pn-media')
      edit.append(row,file,msg,preview)
      const use=button('oa-btn oa-btn--sm oa-btn--primary','Use image'), backB=button('oa-btn oa-btn--sm','Back')
      backB.onclick=()=>back()
      use.disabled=!v.picked
      const show=()=>{
        if(!v.picked){ preview.replaceChildren(); return }
        const big=el('img'); big.alt='Button image, 40 by 40'; big.src=v.picked.url; big.width=40; big.height=40
        const key=el('span','pn-key pn-go pn-demo'); const ic=el('span','pn-ic'); const small=el('img'); small.alt=''; small.src=v.picked.url; ic.append(small); key.append(ic,svg('arrow-up-right'))
        const t=el('div'); t.append(el('strong','','Button preview'),note('Shared with this pin.'))
        preview.replaceChildren(big,t,key)
      }
      const take=async bytes=>{
        const out=await normalizeImage(bytes)
        if(!out){ msg.textContent='Can’t use this image. Choose a PNG or JPEG, not a URL or SVG.'; msg.classList.add('warn'); return }
        v.picked={bytes:out,url:dataUrl(out)}; msg.textContent='Ready. It is shrunk to 40 × 40 and shared with this pin.'; msg.classList.remove('warn'); use.disabled=false; show()
      }
      paste.onclick=async()=>{
        const r=await api.pins('clipboard-image').catch(()=>null)
        if(r?.png instanceof Uint8Array) return take(r.png)
        msg.textContent=r?.error==='large' ? 'Can’t use this image. Choose a PNG or JPEG, not a URL or SVG.' : 'Paste with Ctrl+V or choose a file.'
        msg.classList.toggle('warn',r?.error==='large')
      }
      choose.onclick=()=>file.click()
      file.onchange=async()=>{ const fl=file.files?.[0]; file.value=''; if(fl) await take(new Uint8Array(await fl.slice(0,SOURCE_BYTES+1).arrayBuffer())) }
      // Ctrl+V while this picker shows (dropdown listener below); text is never read.
      v.paste=async e=>{
        const item=[...(e.clipboardData?.items ?? [])].find(i=>i.kind==='file' && /^image\//.test(i.type))
        if(!item){ msg.textContent='Paste an image, not text or a link. Or choose a file.'; msg.classList.add('warn'); return }
        const fl=item.getAsFile(); if(fl) await take(new Uint8Array(await fl.slice(0,SOURCE_BYTES+1).arrayBuffer()))
      }
      use.onclick=()=>{ f.image=v.picked; f.icon=null; back() }
      show()
      parts.push(edit,foot(backB,use))
    }
    dropdown.replaceChildren(...parts)
  }
  // Ctrl+V anywhere in the dropdown while the Image tab shows.
  dropdown.addEventListener('paste',e=>{
    if(view.name!=='icon' || view.tab!=='image' || typeof view.paste!=='function') return
    e.preventDefault()
    void view.paste(e)
  })

  return {
    paint,
    // Chat rows: Pin message… where you can change pins of this conversation.
    canPin(){ const w=where(); return !!w && w.scopes.some(canTry) },
    pinMessage(m){ const w=where(); if(w) openAt({name:'message',msg:m,...defaults(w)}) },
    // New connection: lists, icons and jump references start over.
    reset(){ lists.clear(); icons.clear(); localRefs.clear(); conn=Math.random().toString(36).slice(2); keySig=''; lastKey=''; rightsSig=''; stack=[]; view={name:'list'}; draftKey=''
      if(dropdown.matches(':popover-open')) dropdown.hidePopover(); bar.hidden=true; backTo.hidden=true },
    get open(){ return dropdown.matches(':popover-open') },
  }
}
