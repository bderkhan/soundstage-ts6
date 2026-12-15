// Pro voice & audio + unified per-UID user volume store.
//  - Per-user voice volume (0-200 %) and local mute, saved by the member's
//    public TeamSpeak UID (soundstage.userAudio.v1), never by the numeric
//    client id the server hands out again. Applied whenever that person is in
//    the roster: on join, on your reconnect, across new client ids.
//  - Shared by the right-click / Shift+F10 user menu (ui/moderation.js) and
//    the member-list volume panel, synced both ways via userAudio.watch().
//  - Voice settings: microphone input gain, push-to-talk release delay and
//    voice-over-stream ducking. Notifications & Chat: notification volume,
//    quiet mode (do not disturb) and mute & deafen sounds (soundstage.audioPro.v1).
// Only changed values are stored: 100 % deletes a user's entry, and nothing
// is written before the user changes something.
import {audioPro} from './prefs.js'
import {MAX_GAIN} from './voice.js'
import {chimes} from './chimes.js'
import {glyph,icon} from './icons.js'

export {MAX_GAIN}
const ENTRY='soundstage.userAudio.v1', LIMIT=500
// TeamSpeak UIDs are base64 hashes (28 or 44 characters); allow a little slack.
const UID=/^[A-Za-z0-9+/=._-]{1,64}$/
const validUid=uid=>typeof uid==='string' && UID.test(uid)
// Whole percent steps, so the stored value and every slider always agree.
export const clampGain=value=>Number.isFinite(value) ? Math.round(Math.min(MAX_GAIN,Math.max(0,value))*100)/100 : 1
const gainOf=value=>{
  const n=Math.round(Number(value)*100)
  return Number.isFinite(n) ? Math.min(MAX_GAIN*100,Math.max(0,n))/100 : null
}
const percent=gain=>`${Math.round(gain*100)}%`

function table(object,positive){
  const map=new Map()
  if(!object || typeof object!=='object') return map
  for(const [uid,raw] of Object.entries(object)){
    if(map.size>=LIMIT) break
    const g=typeof raw==='number' ? gainOf(raw) : null
    if(validUid(uid) && g!==null && (!positive || g>0) && (positive || g!==1)) map.set(uid,g)
  }
  return map
}
function load(){
  const empty=()=>({gains:new Map(),restore:new Map()})
  try {
    const raw=JSON.parse(localStorage.getItem(ENTRY) ?? 'null')
    if(raw?.v!==1) return empty()
    if(raw.gains && typeof raw.gains==='object'){
      return {gains:table(raw.gains,false),restore:table(raw.restore,true)}
    }
    // Compatibility with older {v:1, users:[[uid, gain], ...]} entries.
    if(Array.isArray(raw.users)){
      const gains=new Map()
      for(const entry of raw.users.slice(-LIMIT)){
        if(!Array.isArray(entry)) continue
        const [uid,v]=entry, g=typeof v==='number' ? gainOf(v) : null
        if(validUid(uid) && g!==null && g!==1){ gains.delete(uid); gains.set(uid,g) }
      }
      return {gains,restore:new Map()}
    }
  } catch { /* unreadable: defaults */ }
  return empty()
}
let data=load()
const listeners=new Set()
function store(){
  for(const map of [data.gains,data.restore]) while(map.size>LIMIT) map.delete(map.keys().next().value)
  try {
    if(data.gains.size || data.restore.size){
      localStorage.setItem(ENTRY,JSON.stringify({v:1,gains:Object.fromEntries(data.gains),restore:Object.fromEntries(data.restore)}))
    } else localStorage.removeItem(ENTRY)
  } catch { /* memory only */ }
}
function touch(uid){
  if(!data.gains.has(uid)) return
  const g=data.gains.get(uid)
  data.gains.delete(uid); data.gains.set(uid,g)
}

export const userAudio={
  gain:uid=>validUid(uid) && data.gains.has(uid) ? data.gains.get(uid) : 1,
  get:uid=>userAudio.gain(uid),
  muted:uid=>userAudio.gain(uid)===0,
  restoreGain:uid=>(validUid(uid) && data.restore.get(uid)) || 1,
  // Set one person's volume; returns the stored value. Muting (any path to 0)
  // remembers the volume it came from (`from` when a slider drag began, else
  // the volume just before).
  set(uid,value,{from}={}){
    const gain=gainOf(value)
    if(!validUid(uid) || gain===null) return 1
    const old=userAudio.gain(uid)
    if(gain===old){ touch(uid); return gain }
    if(gain===0 && old>0) data.restore.set(uid,from>0 ? clampGain(from) : old)
    if(gain>0) data.restore.delete(uid)
    data.gains.delete(uid)
    if(gain!==1) data.gains.set(uid,gain)
    store()
    for(const fn of listeners) fn(uid,gain)
    return gain
  },
  watch(fn){ listeners.add(fn); return ()=>listeners.delete(fn) },
  snapshot:()=>({v:1,gains:Object.fromEntries(data.gains),restore:Object.fromEntries(data.restore)}),
  get size(){ return data.gains.size },
  reload(){ data=load() },
}

// voice(): current Voice or null; state(): current roster or null;
// call(): current call (stream theater) or null.
export function createUserAudio({$,voice,state,call,serverUnmute,serverMute,warn}){
  // Rendered member-list controls, refreshed after any change: {uid, id, alive(), sync()}.
  const views=new Set()
  // Member list volume panel left open across roster re-renders (by UID).
  let open=null
  // Member list row markers by client id: fn(gain).
  const marks=new Map()

  const person=id=>state()?.people.find(p=>p.id===id)
  // The gain that applies to a roster entry right now.
  function gainFor(p){
    if(validUid(p.uid)) return userAudio.gain(p.uid)
    const v=voice()
    return v?.volumes.has(p.id) ? v.volumes.get(p.id) : 1
  }
  function markLocal(node,p,host=node){
    if(!node || !p) return
    const muted=gainFor(p)===0, mark=host?.querySelector(':scope>.localMute')
    node.classList.toggle('localMuted',muted)
    if(muted && host && !mark){
      const i=document.createElement('i')
      i.className='localMute'; i.title='Muted for you'; i.append(icon('speakerOff'))
      host.append(i)
    }else if(!muted) mark?.remove()
  }
  function syncPeer(p){
    const v=voice(), gain=gainFor(p)
    if(v && (v.volumes.get(p.id)??1)!==gain) v.setGain(p.id,gain)
    for(const view of views){
      if(!view.alive()) views.delete(view)
      else if(view.id===p.id || (validUid(p.uid) && view.uid===p.uid)) view.sync()
    }
    for(const node of [$('member'+p.id),$('participant'+p.id),$('tile'+p.id)]){
      if(node) markLocal(node,p,node.classList.contains('tile')?node.querySelector(':scope>b'):node)
    }
  }
  userAudio.watch(uid=>{
    const s=state()
    if(!s) return
    for(const p of s.people) if(p.id!==s.self && p.uid===uid) syncPeer(p)
  })

  // Set a member's gain: every connection of the same UID follows, and the
  // value is saved by UID (by id for this session only if no UID is known).
  function set(p,value,from){
    if(validUid(p.uid)) return userAudio.set(p.uid,value,{from})
    const gain=gainOf(value) ?? 1
    voice()?.setGain(p.id,gain)
    syncPeer(p)
    return gain
  }
  async function toggleMute(p){
    const gain=gainFor(p), muting=gain>0
    const next=muting ? 0 : (validUid(p.uid) ? userAudio.restoreGain(p.uid) : 1)
    set(p,next)
    if(serverMute){
      const error=await serverMute(p,muting)
      if(error) warn?.(muting?`Muted on this device only. ${error}`:error)
    }
  }

  // Mute for me at the server follows the person, not the client id: the
  // server forgets a clientmute when they reconnect (new id) or when you do.
  // Each roster entry ({id, ref}) seen for the first time while its UID is
  // saved as muted gets one clientmute, sent one at a time. A 524 anti-flood
  // refusal is retried once its named wait has passed (at most RETRIES
  // times); any other refusal stays silent, since the volume is 0 anyway.
  // A gain changed later on a person already here is left to the menu and
  // the member list, so a slider at 0 stays local as before.
  const RETRIES=3
  const enforced=new Map() // `${id}:${ref}` -> {tries, timer}
  let queue=Promise.resolve()
  const entryKey=p=>`${p.id}:${p.ref}`
  const sameEntry=p=>{ const s=state(); return s?.people.find(x=>x.id===p.id && x.ref===p.ref && x.uid===p.uid) }
  function enforce(p){
    const k=entryKey(p), job=enforced.get(k)
    if(!job || !serverMute) return
    queue=queue.then(async()=>{
      if(enforced.get(k)!==job) return
      const now=sameEntry(p)
      // Gone, already muted at the server, or no longer muted for you.
      if(!now || now.localMuted || !userAudio.muted(now.uid)) return
      job.tries++
      let error
      try { error=await serverMute(now,true) } catch { error='Request failed.' }
      const wait=Number(/limiting requests\. Try again in (\d+) s/.exec(error ?? '')?.[1])
      if(error && wait && job.tries<RETRIES && enforced.get(k)===job){
        job.timer=setTimeout(()=>enforce(p),wait*1000+300)
      }
    })
  }

  // Roster arrived: give everyone their saved UID gain (including across
  // reconnects and newly assigned numeric client IDs).
  function roster(next){
    const v=voice()
    if(!v || !next) return
    const here=new Set()
    for(const p of next.people){
      if(p.id===next.self) continue
      if(validUid(p.uid)){
        touch(p.uid)
        const gain=userAudio.gain(p.uid)
        if((v.volumes.get(p.id)??1)!==gain) v.setGain(p.id,gain)
        const k=entryKey(p)
        here.add(k)
        if(!enforced.has(k)){
          enforced.set(k,{tries:0,timer:0})
          if(gain===0 && !p.localMuted) enforce(p)
        }
      }else if(!v.volumes.has(p.id)) v.setGain(p.id,1)
    }
    // Entries that left: forget them (a returning id gets a new ref).
    for(const [k,job] of enforced) if(!here.has(k)){ clearTimeout(job.timer); enforced.delete(k) }
  }

  // One slider (0-200 %, 1 % step, double-click resets to 100 %) with a live
  // readout and a Mute locally toggle.
  function controls(p,{menu=false}={}){
    const wrap=document.createElement('div')
    wrap.className='userVolume'
    const label=document.createElement('label'), caption=document.createElement('span'), readout=document.createElement('output')
    caption.textContent='Voice volume'
    const level=document.createElement('input')
    level.type='range'; level.min='0'; level.max=String(MAX_GAIN*100); level.step='1'
    if(!menu) level.id='memberVolume'+p.id
    level.setAttribute('aria-label',`${p.name} volume`)
    label.append(caption,readout,level)
    const mute=document.createElement('button')
    mute.type='button'; mute.className='localMute'
    if(menu){ mute.setAttribute('role','menuitemcheckbox'); mute.tabIndex=-1 }
    wrap.append(label,mute)
    const view={uid:p.uid,id:p.id,alive:()=>wrap.isConnected,sync(){
      const gain=gainFor(p), off=gain===0
      level.value=String(Math.round(gain*100))
      readout.textContent=off?'Muted':percent(gain)
      level.setAttribute('aria-valuetext',off?'0%, muted locally':percent(gain))
      level.title='Double-click to reset to 100%'
      mute.textContent=off?'Unmute locally':'Mute locally'
      mute.title=off?`Hear ${p.name} again`:`Silence ${p.name} for you only. Saved for this person on this device.`
      if(menu) mute.setAttribute('aria-checked',String(off))
      else mute.setAttribute('aria-pressed',String(off))
      wrap.classList.toggle('muted',off)
      for(const fn of marks.get(p.id) ?? []) fn(gain)
    }}
    let start=null
    const raised=()=>void serverUnmute?.(p).then(error=>{ if(error) warn?.(error) })
    level.addEventListener('pointerdown',()=>{ start=gainFor(p) })
    level.addEventListener('focus',()=>{ start=gainFor(p) })
    // Live while dragging; saved (by UID) on every step that changes the gain.
    level.addEventListener('input',()=>set(p,level.valueAsNumber/100,start))
    level.addEventListener('change',raised)
    level.addEventListener('dblclick',()=>{ set(p,1); raised() })
    mute.addEventListener('click',e=>{ e.stopPropagation(); void toggleMute(p) })
    views.add(view); view.sync()
    return wrap
  }

  // Member list row extras: a toggle opening the volume panel and a local
  // mute / non-default volume marker on the row itself.
  function member(p,item){
    const panel=controls(p)
    panel.classList.add('volume'); panel.hidden=open!==(p.uid || p.id)
    const toggle=document.createElement('button')
    toggle.className='volumeToggle'
    const mark=gain=>{
      toggle.classList.toggle('localMuted',gain===0)
      toggle.classList.toggle('adjusted',gain!==1)
      item.classList.toggle('localMuted',gain===0)
      glyph(toggle,'speaker',gain===0?`${p.name} is muted for you · adjust volume`:`Adjust ${p.name} volume (${percent(gain)})`)
      toggle.setAttribute('aria-expanded',String(!panel.hidden))
    }
    marks.set(p.id,[mark])
    mark(gainFor(p))
    toggle.onclick=()=>{
      panel.hidden=!panel.hidden
      open=panel.hidden?null:(p.uid || p.id)
      mark(gainFor(p))
      if(!panel.hidden) panel.querySelector('input').focus()
    }
    return {toggle,panel}
  }
  function menu(target){
    const p=person(target.id)
    if(!p || p.ref!==target.ref || p.id===state()?.self) return null
    const group=controls(p,{menu:true})
    group.setAttribute('role','group')
    group.setAttribute('aria-label',`Volume for ${p.name}`)
    return group
  }

  // Voice-over-stream ducking: while someone you can hear is speaking, the
  // watched streams play quieter; 400 ms after the last frame they return.
  let ducked=0, quiet
  function heard({clientID,data}){
    const v=voice(), amount=audioPro.get('ducking')/100
    if(!data?.length || !v || v.deaf || (v.volumes.get(clientID) ?? 1)===0) return
    if(!amount) return restore()
    clearTimeout(quiet); quiet=setTimeout(restore,400)
    if(ducked!==amount){ ducked=amount; call()?.duck(amount) }
  }
  function restore(){
    clearTimeout(quiet)
    if(!ducked) return
    ducked=0; call()?.duck(0)
  }
  // A new call (channel change) starts at the current level.
  const called=c=>c?.duck(ducked)

  // Settings controls.
  const pttText=ms=>ms ? `${ms} ms` : 'Off · stops at once'
  const duckText=n=>n ? `${n}% quieter` : 'Off'
  const sliders=[['inputGain','inputGain',n=>`${n}%`],['pttDelay','pttReleaseMs',pttText],['streamDucking','ducking',duckText],['notifyVolume','notifyVolume',n=>`${n}%`]]
  function show(){
    for(const [id,name,text] of sliders){
      const n=audioPro.get(name)
      if($(id).value!==String(n)) $(id).value=String(n)
      $(id+'Value').textContent=text(n)
      $(id).setAttribute('aria-valuetext',text(n))
    }
    $('quietMode').checked=audioPro.get('quietMode')
    $('muteSounds').checked=audioPro.get('muteSounds')
    $('notifyPrefs').classList.toggle('quiet',audioPro.get('quietMode'))
  }
  for(const [id,name] of sliders) $(id).addEventListener('input',()=>audioPro.set({[name]:$(id).valueAsNumber}))
  // A short preview of the new notification level (only while connected).
  $('notifyVolume').addEventListener('change',()=>chimes.play('dm'))
  $('quietMode').addEventListener('change',()=>audioPro.set({quietMode:$('quietMode').checked}))
  $('muteSounds').addEventListener('change',()=>{
    audioPro.set({muteSounds:$('muteSounds').checked})
    if($('muteSounds').checked) chimes.play('unmute')
  })
  let last=audioPro.get('inputGain')
  audioPro.watch(values=>{
    show()
    if(values.inputGain!==last){ last=values.inputGain; voice()?.setInputGain() }
    if(!values.ducking) restore()
    else if(ducked) { ducked=values.ducking/100; call()?.duck(ducked) }
  })
  show()

  function reset(){
    restore(); open=null
    views.clear(); marks.clear()
    for(const job of enforced.values()) clearTimeout(job.timer)
    enforced.clear()
  }
  return {roster,member,menu,heard,restore,called,reset,toggleMute,set,gainFor,markLocal}
}
