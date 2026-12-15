// Server branding (plan-ts6-platform-026 §2.3): the host banner, the host
// button and the host message.
//
// Banner and button images come from addresses the server chose, so loading
// one shows your IP address to that site. Default is Ask: nothing is fetched
// until you select "Load once" or "Always for this server" (main keeps only a
// salted hash of servers you allowed; stage.branding). Main fetches, checks
// and hands back data: URLs; this page never loads a remote address itself.
// Streamer Mode hides banners: the strip goes away at once and main refuses
// to fetch. Clicking the banner or the host button opens its link only
// through the same "Open external link?" confirmation as chat links.
//
// Host message: mode 1 shows it once as a note under the server name, mode 2
// as a dialog after joining, mode 3 (the server closes the connection) as a
// dialog on the start screen (hostMessageQuit).
import {uiIcon} from './ts-icons.js'
import {streamer} from './streamer-mode.js'
const api=window.stage
const $=id=>document.getElementById(id)
function el(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v===undefined || v===null || v===false) continue
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && typeof v!=='string') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...kids.filter(k=>k!=null && k!==false && k!==0 && k!==''))
  return node
}
// Server text for one line: controls and direction overrides removed, capped.
const line=(text,max)=>String(text ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,max)
const block=(text,max)=>String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\p{Bidi_Control}]+/gu,'').trim().slice(0,max)
// The prefix main.mjs gives a HostMessageQuit refusal.
const QUIT='The server closed the connection with this message: '

// A web address the main process will open: http(s), no credentials, canonical.
function webLink(raw){
  try {
    const url=new URL(String(raw))
    if((url.protocol!=='https:' && url.protocol!=='http:') || url.username || url.password || !url.hostname || url.href.length>2048) return null
    return url
  } catch { return null }
}
// The chat links' confirmation dialog (#linkConfirm), reused as it is. Its
// Open button closes with 'open'; the preload's confirmedLink gate checks
// that trusted click against the address shown in #linkHref.
let pendingLink=null
function confirmLink(raw,warn){
  const url=webLink(raw)
  if(!url) return warn?.('This server link is not a web address, so Soundstage won’t open it.')
  pendingLink=url.href
  $('linkHref').textContent=url.href
  $('linkHost').textContent=url.host
  const notes=['Set by the server.']
  if(/(^|\.)xn--/i.test(url.hostname)) notes.push('This host uses international characters, shown here in punycode (xn--). Check it is the site you expect.')
  if(url.protocol==='http:') notes.push('This link is not encrypted (http).')
  $('linkNote').textContent=notes.join(' ')
  $('linkNote').hidden=false
  $('linkConfirm').showModal()
}

export function mountBranding({warn}){
  const main=document.querySelector('main')
  let view=null, meta=null, timer=null, connected=false, said=false, shownMessage=''
  $('linkConfirm').addEventListener('close',()=>{
    const href=pendingLink
    pendingLink=null
    if(href && $('linkConfirm').returnValue==='open') void api.openExternal(href).then(err=>{ if(err) warn(err) })
  })

  // ---- The strip under header#server (top of the channel list)
  const strip=el('section',{id:'serverBrand',class:'oa brandStrip','aria-label':'Server banner',hidden:true})
  const ask=el('div',{class:'brandAsk',id:'brandAsk',hidden:true,'data-sensitive':'banner'})
  const bannerBox=el('button',{type:'button',class:'brandBanner',id:'serverBanner',hidden:true,'data-sensitive':'banner'})
  const bannerImg=el('img',{alt:'',draggable:false,'data-sensitive':'banner'})
  bannerBox.append(bannerImg)
  const blocked=el('p',{class:'oa-hint brandBlocked',id:'brandBlocked',hidden:true})
  const hostButton=el('button',{type:'button',id:'hostButton',class:'brandHostButton',hidden:true,'data-sensitive':'banner'})
  const hostImg=el('img',{alt:'',draggable:false,width:20,height:20,'data-sensitive':'banner',hidden:true})
  const hostLabel=el('span',{class:'brandHostLabel'})
  hostButton.append(hostImg,uiIcon('link'),hostLabel)
  const message=el('div',{class:'oa-note brandMessage',id:'hostMessageNote',role:'note',hidden:true})
  strip.append(ask,bannerBox,el('div',{class:'brandRow'},hostButton,blocked),message)
  const stack=document.querySelector('#sidebar .stack')
  stack?.prepend(strip)

  bannerBox.onclick=()=>{ if(view?.bannerLink) confirmLink(view.bannerLink,warn) }
  hostButton.onclick=()=>{ if(view?.buttonLink) confirmLink(view.buttonLink,warn) }

  async function act(op){
    for(const b of ask.querySelectorAll('button')) b.disabled=true
    const r=await api.branding(op).catch(()=>({error:'Could not load the server images.'}))
    if(r?.error) warn(r.error)
    if(r?.value) apply(r.value)
    for(const b of ask.querySelectorAll('button')) b.disabled=false
  }
  function apply(v){
    view=v
    paint()
    schedule()
  }
  function hostOf(){ return view?.banner?.host || view?.button?.host || '' }
  function paint(){
    const hide=!view || view.hidden || streamer.hidden('banner') || !connected
    const banner=view?.banner, button=view?.button
    const images=!!(banner || button)
    const needsAsk=!hide && images && view.consent==='ask' && !(banner?.image || button?.image) && !(banner?.blocked && (!button || button.blocked))
    ask.hidden=!needsAsk
    if(needsAsk){
      const host=hostOf()
      const once=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'brandLoadOnce',text:'Load once'})
      const always=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',id:'brandAlways',text:'Always for this server'})
      once.onclick=()=>act('load'); always.onclick=()=>act('allow')
      ask.replaceChildren(uiIcon('image'),el('div',{class:'brandAskText'},
        el('span',{},'This server shows a banner from ',el('b',{},el('bdi',{text:host||'another site'})),'.'),
        el('small',{text:'Loading it shows your IP address to that site.'})),el('div',{class:'brandAskActions'},once,always))
    }
    bannerBox.hidden=hide || !banner?.image
    if(!bannerBox.hidden){
      if(bannerImg.src!==banner.image) bannerImg.src=banner.image
      bannerBox.dataset.mode=String(view.bannerMode ?? 0)
      bannerBox.disabled=!view.bannerLink
      bannerBox.title=view.bannerLink?'Open the server’s banner link':''
      bannerBox.setAttribute('aria-label',view.bannerLink?'Server banner. Open its link':'Server banner')
    }else bannerImg.removeAttribute('src')
    const reason=!hide && [banner?.blocked && `Banner: ${banner.blocked}`,button?.blocked && `Button image: ${button.blocked}`].filter(Boolean).join(' · ')
    blocked.hidden=!reason
    blocked.textContent=reason||''
    // The host button shows whenever the server set a link; its picture only once loaded.
    hostButton.hidden=hide || !view.buttonLink
    if(!hostButton.hidden){
      const tip=line(view.buttonTooltip,128) || 'Server link'
      hostLabel.textContent=tip
      hostButton.title=`${tip} · opens a web link`
      hostButton.setAttribute('aria-label',`${tip}, opens a web link`)
      hostImg.hidden=!button?.image
      if(button?.image){ if(hostImg.src!==button.image) hostImg.src=button.image } else hostImg.removeAttribute('src')
      hostButton.classList.toggle('hasImage',!!button?.image)
    }
    const text=meta?.hostMessageMode===1 ? block(meta.hostMessage,1024) : ''
    message.hidden=!connected || !text || said
    if(!message.hidden && shownMessage!==text){
      shownMessage=text
      const dismiss=el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',text:'Dismiss'})
      dismiss.onclick=()=>{ said=true; paint() }
      message.replaceChildren(uiIcon('info'),el('div',{},el('b',{text:'Server message'}),el('p',{class:'brandMessageText',text})),dismiss)
    }
    strip.hidden=ask.hidden && bannerBox.hidden && hostButton.hidden && blocked.hidden && message.hidden
  }
  // Refresh only for servers you allowed, at the server's interval (at least
  // 60 s; main enforces it), only while the window is visible.
  function schedule(){
    clearTimeout(timer)
    if(!connected || !view || view.consent!=='always' || !view.refreshMs || streamer.hidden('banner')) return
    timer=setTimeout(async()=>{
      if(!connected) return
      if(document.visibilityState!=='visible') return schedule()
      const r=await api.branding('state').catch(()=>null)
      if(r?.value) apply(r.value); else schedule()
    },view.refreshMs)
  }
  async function refresh(){
    const r=await api.branding('state').catch(()=>null)
    if(r?.value && connected) apply(r.value)
  }

  // ---- Host message dialog (mode 2 after joining, mode 3 on the start screen)
  const dialog=el('dialog',{id:'hostMessage',class:'oa brandDialog','aria-labelledby':'hostMessageTitle','aria-describedby':'hostMessageBody'})
  document.body.append(dialog)
  function showMessage(server,text,quit){
    const ok=el('button',{type:'button',class:'oa-btn oa-btn--primary',text:'OK'})
    ok.onclick=()=>dialog.close()
    dialog.replaceChildren(el('h2',{id:'hostMessageTitle'},el('bdi',{text:server||'The server'}),' says'),
      el('p',{id:'hostMessageBody',class:'brandMessageText',text:text||'(no text)'}),
      quit && el('p',{class:'oa-hint',text:'You were disconnected by this server’s settings. Nothing was sent, and you were never unmuted.'}),
      el('div',{class:'brandButtons'},ok))
    if(!dialog.open) dialog.showModal()
    ok.focus()
  }

  // ---- Session feed
  let lastKey='', modal=false
  api.listen((kind,value)=>{
    if(kind==='state' && value){
      const first=!connected
      connected=true
      meta=value.branding ?? null
      const key=JSON.stringify([value.branding?.bannerImageURL,value.branding?.hostButtonImageURL,value.branding?.bannerURL,value.branding?.hostButtonURL,value.branding?.hostButtonTooltip])
      if(first || key!==lastKey){ lastKey=key; void refresh() }
      if(first && meta?.hostMessageMode===2 && block(meta.hostMessage,1024) && !modal){ modal=true; setTimeout(()=>showMessage(value.server,block(meta.hostMessage,1024),false),300) }
      paint()
    }
    if(kind==='branding' && value && connected) apply(value)
    if(kind==='ended') end()
  })
  function end(){
    connected=false; view=null; meta=null; lastKey=''; said=false; shownMessage=''; modal=false
    clearTimeout(timer); paint()
  }
  new MutationObserver(()=>{ if(!main.dataset.live) end() }).observe(main,{attributes:true,attributeFilter:['data-live']})
  // Streamer Mode: hide at once on arming; ask again for the state on disarming.
  streamer.onchange(()=>{ paint(); if(!streamer.hidden('banner') && connected) void refresh(); else clearTimeout(timer) })
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible' && connected) schedule() })

  return {
    // A connect refusal from main: show mode 3's message as a dialog.
    // Returns true when the error was a host message (the caller keeps its
    // own error line short).
    hostMessageQuit(error,server){
      if(typeof error!=='string' || !error.startsWith(QUIT)) return false
      showMessage(server,error.slice(QUIT.length),true)
      return true
    },
  }
}

// ---- Settings > Account and app: forget the servers you allowed
export function mountBrandingSetting(slot){
  if(!slot) return
  const button=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'brandForget',text:'Forget allowed banners'})
  const said=el('span',{class:'oa-hint',role:'status',id:'brandForgetState'})
  button.onclick=async()=>{
    button.disabled=true
    const r=await api.branding('forget',{all:true}).catch(()=>({error:'Could not change this setting.'}))
    button.disabled=false
    said.textContent=r?.error==='Not connected.' ? 'Connect to a server first, then select this again.' : r?.error ? r.error : 'Done. Every server asks again before its banner loads.'
  }
  slot.append(el('div',{class:'linkRow'},el('div',{class:'linkText'},el('b',{text:'Server banners'}),
    el('span',{class:'oa-hint',text:'Banners load only after you choose Load once or Always for a server. Forgetting makes every server ask again.'})),
    el('div',{class:'linkActions'},button),said))
}
