// Message alerts (Wave 030). ui/notify-core.js decides once per incoming
// message or poke; this gathers what the decision needs, runs it (a sound, and
// one of: an alert in this window, an overlay toast, a desktop notification)
// and owns the settings:
//
//  - per conversation: All messages, Mentions only or Nothing, and Snooze for
//    1 h, 8 h, until 8:00 tomorrow or until you turn it back on (right-click a conversation, or ⋯ Notifications);
//  - in Settings › Notifications and chat: alerts in this window, desktop
//    notifications (off by default) and whether those hide names and text.
//
// Selecting an alert only shows that conversation: never a channel move,
// never voice. While Streamer Mode hides direct message text, names and words
// of private messages stay in this page: the overlay and the system's
// notifications are never sent them. Turning it on clears what is showing.
import {decide,roomMode,snoozeUntil,MODES,OPEN_ENDED} from './notify-core.js'
import {streamer} from './streamer-mode.js'
import {chimes} from './chimes.js'
import {audioPro} from './prefs.js'
import {userNotes} from './user-notes.js'
import {endpoint} from './endpoint.js'
import {icon,glyph} from './icons.js'
import {openSectionMenu} from './moderation.js'
import {toastStack} from './toast-stack.js'

// ---- Stores. Alert settings, and conversations per server: the server and
// the person of a direct message are salted SHA-256 hashes (as the channel
// tree's collapsed entry), never an address, a TeamSpeak ID or a name.
// Nothing is written until something changes; All messages is not stored.
const ALERTS='soundstage.alerts.v1', ROOMS='soundstage.notify.v1'
const MAX_SERVERS=50, MAX_ROOMS=300, KEY=/^(?:s|c\d{1,20}|p[0-9a-f]{32})$/
const TOAST_MS=7000, NATIVE_GAP=1500
const defaults=Object.freeze({toasts:true,native:false,hideText:false})
function readJson(entry){ try { return JSON.parse(localStorage.getItem(entry) ?? 'null') } catch { return null } }
let alerts=(()=>{
  const v=readJson(ALERTS), out={...defaults}
  if(v?.v===1) for(const k of Object.keys(defaults)) if(typeof v[k]==='boolean') out[k]=v[k]
  return out
})()
function setAlerts(changes){
  alerts={...alerts,...changes}
  try { localStorage.setItem(ALERTS,JSON.stringify({v:1,...alerts})) } catch { /* this run only */ }
}
const hex=bytes=>[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('')
function readRooms(){
  const d=readJson(ROOMS)
  return d?.v===1 && /^[0-9a-f]{32}$/.test(d.salt) && d.servers && typeof d.servers==='object' && !Array.isArray(d.servers) ? d : null
}
async function hash(salt,value){
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\n'+value))).slice(0,16))
}
function cleanRooms(value,now=Date.now()){
  const out=new Map()
  for(const [k,v] of Object.entries(value && typeof value==='object' ? value : {}).slice(0,MAX_ROOMS)){
    const mode=MODES.includes(v?.m) ? v.m : 'all', until=Number.isFinite(v?.u) && v.u>now ? v.u : 0
    if(KEY.test(k) && (mode!=='all' || until)) out.set(k,{mode,until})
  }
  return out
}

// current(): {state, room, visible} (visible: the conversation pane shows);
// reader: ui/unread.js; overlay: ui/overlay-control.js; label(id): a
// conversation's name; say(text): a short notice; sharing(): you share your screen.
export function createNotify({$,api,current,reader,overlay,label,say,sharing}){
  let rooms=new Map()              // key -> {mode, until} for this server
  let salt='', server='', loaded=Promise.resolve(), ready=true, turn=0, expiry=0
  let supported=null, refused=false
  const uids=new Map()             // uid -> its hashed key
  const seen=new WeakSet()         // one event, one alert

  // ---- which stored conversation a room is
  const person=id=>current().state?.people.find(p=>'dm:'+p.id===id)
  // Its key, a promise of it, or null: a person without a TeamSpeak ID is
  // remembered for this connection only.
  function keyOf(id){
    if(id==='server') return 's'
    if(/^\d{1,20}$/.test(id)) return 'c'+id
    const uid=person(id)?.uid
    if(!uid) return 'x:'+id
    const k=uids.get(uid)
    if(typeof k==='string') return k
    if(k) return k
    const mine=turn, p=hash(salt,uid).then(h=>{ if(mine===turn) uids.set(uid,'p'+h); return 'p'+h })
    uids.set(uid,p)
    return p
  }
  const pref=id=>{ const k=keyOf(id); return typeof k==='string' ? rooms.get(k) : undefined }
  const modeOf=id=>roomMode(pref(id))

  // ---- this connection
  function connect(address){
    const mine=++turn, data=readRooms()
    rooms=new Map(); uids.clear()
    salt=data?.salt ?? hex(crypto.getRandomValues(new Uint8Array(16)))
    server=''; ready=false
    loaded=hash(salt,endpoint(address) ?? String(address ?? '')).then(h=>{
      if(mine!==turn) return
      server=h; rooms=cleanRooms(data?.servers[h]?.rooms); ready=true
      arm(); paint()
    }).catch(()=>{ if(mine===turn) ready=true })
  }
  function persist(){
    if(!server) return
    try {
      const data=readRooms() ?? {v:1,salt,servers:{}}
      if(data.salt!==salt) return
      const keep=[...rooms].filter(([k])=>KEY.test(k)).slice(-MAX_ROOMS)
      if(keep.length) data.servers[server]={rooms:Object.fromEntries(keep.map(([k,v])=>[k,{...(v.mode!=='all' && {m:v.mode}),...(v.until && {u:v.until})}])),at:Date.now()}
      else delete data.servers[server]
      const ids=Object.keys(data.servers).sort((a,b)=>(Number(data.servers[a]?.at) || 0)-(Number(data.servers[b]?.at) || 0))
      for(const id of ids.slice(0,Math.max(0,ids.length-MAX_SERVERS))) delete data.servers[id]
      if(Object.keys(data.servers).length) localStorage.setItem(ROOMS,JSON.stringify(data))
      else localStorage.removeItem(ROOMS)
    } catch { /* storage unavailable: this run only */ }
  }
  async function set(id,change){
    const mine=turn
    await loaded
    const k=await keyOf(id)
    if(mine!==turn) return
    const next={mode:'all',until:0,...rooms.get(k),...change}
    rooms.delete(k)
    if(next.mode!=='all' || next.until>Date.now()) rooms.set(k,next)
    persist(); arm(); paint()
  }
  // A snooze ending only brings the row's mark back: what arrived meanwhile
  // is unread and stays quiet.
  function arm(){
    clearTimeout(expiry)
    const now=Date.now(), ends=[...rooms.values()].map(v=>v.until).filter(t=>t>now && t<OPEN_ENDED)
    if(!ends.length) return
    expiry=setTimeout(()=>{
      const t=Date.now()
      for(const [k,v] of rooms) if(v.until && v.until<=t){ if(v.mode==='all') rooms.delete(k); else v.until=0 }
      persist(); arm(); paint()
    },Math.min(Math.min(...ends)-now+50,3600000))
  }

  // ---- one event in, at most one sound and one alert out
  const streaming=()=>streamer.armed || sharing()
  function situation(id){
    const {room,visible}=current(), focused=document.hasFocus() && document.visibilityState==='visible'
    return {quiet:chimes.quiet,sounds:chimes.audible,focused,
      reading:!!id && reader.reading(id),onScreen:!!id && room===id && visible && focused,
      modal:!!document.querySelector('dialog:modal'),toasts:alerts.toasts,native:alerts.native && supported!==false,
      overlay:overlay.toasts,overlayText:overlay.text,armed:streamer.armed,hideDM:streamer.hidden('dm'),streaming:streaming(),hideText:alerts.hideText}
  }
  // A chat message, before it is added to its conversation (app.js).
  function message(m){
    if(m.own || seen.has(m)) return
    seen.add(m)
    const id=m.room, kind=id.startsWith('dm:')?'dm':id==='server'?'server':'channel'
    // Where you were looking when it arrived, not when its setting was read.
    const at=situation(id), key=keyOf(id), mine=turn
    const go=k=>{ if(mine===turn) deliver({kind,mention:!!m.mention,room:id,seq:()=>m.seq,author:m.author,uid:m.uid,text:m.text},roomMode(rooms.get(k)),at) }
    if(ready && typeof key==='string') go(key)
    else void loaded.then(()=>key).then(go)
  }
  function poke(v){
    deliver({kind:'poke',author:String(v?.from || 'Someone'),text:String(v?.text || '')},'all',situation(null))
  }
  const last={sound:null,visual:null,show:'none',why:''}
  function deliver(event,mode,at){
    const d=Object.assign(last,decide(event,mode,at))
    if(d.sound) chimes.play(d.sound)
    // Streamer Mode may have come on while a setting was being read.
    const secret=event.kind==='dm' || event.kind==='poke'
    const show=(d.visual==='overlay' ? streamer.armed : secret && streamer.hidden('dm')) ? 'none' : d.show
    const named={...event,who:event.uid!==undefined ? userNotes.displayName({uid:event.uid,name:event.author}) : event.author}
    if(d.visual==='overlay') overlay.toast(show==='none' ? {kind:event.kind==='dm'?'private':event.kind==='poke'?'privatePoke':event.kind} : {kind:event.kind,author:event.author,text:show==='full'?event.text:''})
    else if(d.visual==='toast') toast(named,show)
    else if(d.visual==='native') native(named,show)
  }
  const KIND={dm:'Direct message',server:'Server broadcast',poke:'Poke'}
  const place=e=>KIND[e.kind] ?? (e.mention ? `Mentioned you in ${label(e.room)}` : label(e.room))

  // ---- in this window: one alert at a time, the newest
  const box=document.createElement('div'), open=document.createElement('button'), shut=document.createElement('button')
  const who=document.createElement('b'), where=document.createElement('small'), text=document.createElement('span')
  const live=document.createElement('div')
  box.id='notifyToast'; box.className='oa-toast'; box.hidden=true
  box.setAttribute('role','group'); box.setAttribute('aria-label','New message')
  open.type=shut.type='button'; open.className='nt-open'; shut.className='oa-icbtn nt-shut'
  glyph(shut,'close','Dismiss')
  open.append(who,where,text); box.append(open,shut)
  // Who wrote, never what (as ui/unread.js announces counts only).
  live.className='srOnly'; live.setAttribute('role','status')
  // The alert lives in the shared stack with pokes (ui/toast-stack.js).
  const stack=toastStack()
  stack.park(box)
  document.body.append(live)
  let showing=null, hideTimer=0
  function dismiss(){
    clearTimeout(hideTimer); showing=null
    const had=box.contains(document.activeElement)
    stack.park(box)
    who.textContent=where.textContent=text.textContent=''
    if(had && !$('text').disabled) $('text').focus({preventScroll:true})
  }
  function linger(){ clearTimeout(hideTimer); hideTimer=setTimeout(()=>{ if(!box.matches(':hover,:focus-within')) dismiss(); else linger() },TOAST_MS) }
  function toast(e,show){
    showing={room:e.room,seq:e.seq}
    who.textContent=show==='none'?'New direct message':e.who
    where.textContent=show==='none'?'':place(e)
    text.textContent=show==='full'?e.text.replace(/\s+/g,' ').trim().slice(0,280):show==='none'?'Hidden while Streamer Mode is on.':''
    text.hidden=!text.textContent
    box.hidden=false
    stack.add(box)
    live.textContent=show==='none'?'New direct message':`New message from ${e.who}, ${place(e)}`
    linger()
  }
  open.onclick=()=>{ const to=showing; dismiss(); if(to) visit(to) }
  shut.onclick=dismiss
  box.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); dismiss() } })
  // Shows that conversation at that message, with a way back (ui/unread.js).
  function visit({room,seq,ref}){
    if(ref && person(room)?.ref!==ref) return say('They are no longer connected.')
    if(!reader.visit(room,seq?.() ?? 0)) say('That conversation is no longer here.')
  }

  // ---- the operating system's notifications
  const tokens=new Map(), groups=new Map(), shownAt=new Map()
  let count=0
  function native(e,show){
    const id=e.room ?? 'poke', now=Date.now()
    if(!groups.has(id)) groups.set(id,'g'+groups.size)
    // One per conversation; a burst does not flash a new one every message.
    if(now-(shownAt.get(id) ?? 0)<NATIVE_GAP) return
    shownAt.set(id,now)
    const token='n'+(++count)
    tokens.set(token,{room:e.room ?? null,seq:e.seq,ref:e.room?.startsWith('dm:') ? person(e.room)?.ref : undefined})
    if(tokens.size>40) tokens.delete(tokens.keys().next().value)
    const hidden=show!=='full'
    const title=hidden ? '' : e.kind==='poke' ? `${e.who} poked you` : e.kind==='dm' ? e.who : `${e.who} · ${label(e.room)}`
    void api.notify('show',{token,group:groups.get(id),hidden,title,body:hidden?'':e.text || 'New message'}).catch(()=>{})
  }
  function clear(){ dismiss(); if(groups.size) void api.notify('clear').catch(()=>{}) }
  api.notifyEvents(v=>{
    if(v?.type==='failed'){ refused=true; form(); return }
    if(v?.type!=='open') return
    const to=tokens.get(v.token)
    tokens.delete(v.token)
    if(to?.room && current().state) visit(to)
  })
  // Streamer Mode on, or hiding more: every preview goes now (the overlay's
  // and the system's are cleared by the main process too).
  streamer.onchange(v=>{ if(v.armed) clear(); form() })
  audioPro.watch(v=>{ if(v.quietMode) clear() })

  // ---- conversation menu
  const clock=at=>window.soundstageAppearance?.time(at) ?? new Date(at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
  function when(at){
    const day=new Date(at).toDateString()===new Date().toDateString() ? '' : new Date(at).toLocaleDateString([],{weekday:'short'})+' '
    return day+clock(at)
  }
  const until=at=>at>=OPEN_ENDED ? 'Snoozed until you turn it back on' : `Snoozed until ${when(at)}`
  const heading=words=>{ const h=document.createElement('div'); h.className='nt-h'; h.setAttribute('role','presentation'); h.textContent=words; return {node:h} }
  function menu(id,at){
    if(!id || !current().state) return false
    const p=pref(id), mode=MODES.includes(p?.mode) ? p.mode : 'all', snoozed=modeOf(id)==='snoozed', dm=id.startsWith('dm:')
    const opt=(value,words,sub)=>({kind:'opt',role:'menuitemradio',label:words,sub,checked:mode===value,run:()=>void set(id,{mode:value})})
    const snooze=(kind,words,end)=>({label:words,className:'nt-row',value:end?when(snoozeUntil(kind)):undefined,run:()=>void set(id,{until:snoozeUntil(kind)})})
    const head=document.createElement('div'), name=document.createElement('b'), line=document.createElement('small')
    head.className='nt-head'
    name.textContent=`${label(id)} notifications`
    line.textContent=snoozed ? until(p.until) : chimes.quiet ? 'Quiet mode is on: nothing alerts you now' : mode==='off' ? 'Messages still count as unread.' : ''
    line.hidden=!line.textContent
    head.append(name,line)
    return openSectionMenu({className:'nt-menu',label:`Notifications for ${label(id)}`,backLabel:label(id),head,items:[null,
      opt('all','All messages',dm||id==='server'?undefined:'Sound only when you’re mentioned'),
      opt('mentions','Mentions only'),
      opt('off','Nothing'),null,
      heading('Snooze'),
      ...(snoozed?[{label:'End snooze',className:'nt-row',run:()=>void set(id,{until:0})}]:[]),
      snooze('1h','For 1 hour',true),snooze('8h','For 8 hours',true),
      snooze('tomorrow',`Until ${clock(snoozeUntil('tomorrow'))} tomorrow`),snooze('open','Until I turn it back on'),null,
      heading('Catch up'),
      {label:'Next unread',className:'nt-row',value:'Alt Shift ↓',disabled:reader.caughtUp,run:()=>reader.next()},
      {label:'Next mention',className:'nt-row',value:'Alt Shift M',disabled:!anyMention(),run:()=>reader.nextMention()},
    ]},at)
  }
  const anyMention=()=>[...reader.unread].some(id=>reader.mentions(id))
  // Rows of the sidebar that are a conversation.
  const ROWS='#channelChatBtn,#serverBroadcastBtn,#dms .dm'
  const roomOf=row=>row.id==='channelChatBtn' ? current().state?.channel : row.id==='serverBroadcastBtn' ? 'server' : row.dataset.room
  document.addEventListener('contextmenu',e=>{
    const row=e.target.closest?.(ROWS), id=row && roomOf(row)
    if(!id || document.querySelector('dialog[open]')) return
    e.preventDefault(); e.stopPropagation()
    const r=row.getBoundingClientRect(), pointer=e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom
    menu(id,{anchor:row,...(pointer && {x:e.clientX,y:e.clientY})})
  },true)
  // ⋯ Notifications presses this button (as the bar's other items).
  const opener=document.createElement('button')
  opener.type='button'; opener.id='notifyOpen'; opener.hidden=true
  glyph(opener,'bell','Notifications')
  opener.onclick=()=>{
    const r=$('viewMore').getBoundingClientRect()
    menu(current().room,{anchor:$('viewMore'),x:r.right-248,y:r.bottom+4})
  }
  document.querySelector('.viewTools')?.append(opener)

  // ---- sidebar marks: a crossed bell when off or snoozed, the needs-you
  // count when a mention waits.
  function paint(){
    const {state,room}=current()
    opener.hidden=!state || !room
    // You went there, or read it: the alert has done its job.
    if(showing && ((showing.room && room===showing.room && current().visible && document.hasFocus()) || (!reader.count(showing.room) && showing.painted))) dismiss()
    else if(showing) showing.painted=true
    if(!state) return
    for(const row of document.querySelectorAll(ROWS)){
      const id=roomOf(row), mode=id ? modeOf(id) : 'all', quiet=mode==='off' || mode==='snoozed'
      let mark=row.querySelector('.nt-mark')
      if(quiet && !mark){
        mark=document.createElement('span'); mark.className='nt-mark'; mark.setAttribute('aria-hidden','true')
        mark.append(icon('bell-off'))
        const n=row.querySelector('.count')
        if(n) n.before(mark); else row.append(mark)
      }else if(!quiet) mark?.remove()
      row.classList.toggle('nt-quiet',quiet)
      const n=id ? reader.mentions(id) : 0
      row.querySelector('.count')?.classList.toggle('mention',n>0)
      const words=quiet ? mode==='off' ? 'Notifications off' : until(pref(id).until) : ''
      const said=[n && `${n} mention${n===1?'':'s'}`,words].filter(Boolean).join(', ')
      if(said) row.setAttribute('aria-description',said); else row.removeAttribute('aria-description')
      if(mark) mark.title=words
    }
    // Read: its notification is done with.
    for(const [id,g] of groups) if(shownAt.get(id) && id!=='poke' && !reader.count(id) && Date.now()-shownAt.get(id)>NATIVE_GAP){ shownAt.delete(id); void api.notify('clear',g).catch(()=>{}) }
  }

  // ---- Settings › Notifications and chat › Message alerts
  const LINUX=/Linux/.test(navigator.userAgent)
  function form(){
    $('ntToasts').checked=alerts.toasts
    $('ntNative').checked=alerts.native && supported!==false
    $('ntNative').disabled=supported===false
    $('ntHide').checked=alerts.hideText || streaming()
    $('ntHide').disabled=!alerts.native || supported===false || streaming()
    $('ntState').textContent=supported===false ? 'This desktop has no notification service, so Soundstage can’t show any.'
      : alerts.native && refused ? 'Your system refused the last notification. Check its notification settings for Soundstage.'
      : alerts.native && streaming() ? 'Names and text are hidden now because you’re streaming.'
      : alerts.native && LINUX ? 'Some Linux desktops don’t report a locked screen. Hide names and text if others can see yours.' : ''
  }
  async function probe(){
    const r=await api.notify('state').catch(()=>null)
    supported=r?.value ? !!r.value.supported : null
    form()
  }
  $('ntToasts').onchange=()=>{ setAlerts({toasts:$('ntToasts').checked}); if(!alerts.toasts) dismiss(); form() }
  $('ntNative').onchange=()=>{
    setAlerts({native:$('ntNative').checked}); refused=false
    if(alerts.native) void api.notify('test',{token:'test'}).then(r=>{ if(r?.error){ refused=true; form() } },()=>{})
    else void api.notify('clear').catch(()=>{})
    form()
  }
  $('ntHide').onchange=()=>{ setAlerts({hideText:$('ntHide').checked}); form() }
  $('prefs').addEventListener('click',()=>void probe())
  form()
  if(alerts.native) void probe()

  return {
    connect, message, poke, paint, menu,
    // Off or snoozed: Next unread leaves it for last.
    quiet:id=>['off','snoozed'].includes(modeOf(id)),
    get last(){ return {...last} },
    reset(){
      turn++; ready=true; loaded=Promise.resolve(); rooms=new Map(); uids.clear(); server=''
      clearTimeout(expiry); clear()
      tokens.clear(); groups.clear(); shownAt.clear()
      opener.hidden=true
    },
  }
}
