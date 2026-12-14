// Auto-Away: set TeamSpeak Away ("Idle") after a chosen idle time or when
// the screen locks, and clear it again on return, but only an Away that
// Auto-Away set itself. A manual Away (set before, or changed while
// auto-away was on) is never touched. Optional: also mute the microphone;
// it stays muted on return, so it never goes live without your action.
//
// Activity is the system idle time from the main process (idle.mjs, polled
// every 5 s while connected and enabled), your own voice transmission and,
// where the system idle time is not reliable (some Wayland compositors keep
// reporting 0), pointer and key input inside Soundstage.
import {qolPrefs} from './prefs.js'

export const AWAY_MESSAGE='Idle'
// An Away request whose roster echo has not arrived yet.
const CONFIRM_MS=8000

export function createIdle({api,$,warn,state,voice,mute}){
  let owned=null, pending=false, armed=true, locked=false, configured=null
  // performance.now() of the last in-app input and of the last voice frame sent.
  let input=performance.now(), spoke=-Infinity
  const self=()=>{ const s=state(); return s?.people.find(p=>p.id===s.self) }
  const settings=()=>qolPrefs.get()

  // ---- Settings (Notifications & Chat)
  const after=$('awayAfter'), onLock=$('awayOnLock'), muteBox=$('awayMute'), note=$('awayState')
  function show(){
    const q=settings()
    after.value=String(q.awayAfter); onLock.checked=q.awayOnLock; muteBox.checked=q.awayMute
    muteBox.disabled=!q.awayAfter && !q.awayOnLock
    note.textContent=owned ? 'You are Away (Auto-Away). Move the mouse or press a key to return.' : ''
  }
  after.onchange=()=>change({awayAfter:Number(after.value)})
  onLock.onchange=()=>change({awayOnLock:onLock.checked})
  muteBox.onchange=()=>change({awayMute:muteBox.checked})
  function change(values){
    qolPrefs.set(values)
    const q=settings()
    // Turning off the option that set Away ends it.
    if(owned && ((owned.reason==='idle' && !q.awayAfter) || (owned.reason==='lock' && !q.awayOnLock))) void back()
    show()
    void configure()
  }
  show()

  // ---- Main process: idle seconds and lock events, only while connected.
  async function configure(){
    if(!state()) return
    const q=settings(), want=JSON.stringify([q.awayAfter,q.awayOnLock])
    if(configured===want) return
    configured=want
    let r
    try { r=await api.idle('config',{after:q.awayAfter,lock:q.awayOnLock}) } catch { r={error:'Unavailable'} }
    if(r?.error && configured===want) configured=null
  }
  api.idleEvents(value=>{
    if(!state() || !value || typeof value!=='object') return
    if(value.type==='idle' && Number.isFinite(value.seconds)) idleFor(value.seconds,value.reliable!==false)
    else if(value.type==='lock'){ locked=true; if(settings().awayOnLock) void away('lock') }
    else if(value.type==='unlock'){ locked=false; if(owned) void back() }
  })
  // System idle seconds when they are reliable, otherwise in-app input; own
  // voice counts either way.
  function idleFor(system,reliable){
    const limit=settings().awayAfter
    if(!limit) return
    const now=performance.now(), voiceIdle=(now-spoke)/1000
    const seconds=Math.min(reliable ? system : (now-input)/1000,voiceIdle)
    if(seconds>=limit){ if(armed) void away('idle') }
    else {
      armed=true
      if(owned && !locked) void back()
    }
  }

  // ---- Activity inside Soundstage and own voice
  function activity(kind){
    const now=performance.now()
    if(kind==='voice') spoke=now
    else input=now
    if(owned && !locked && !pending) void back()
  }
  for(const type of ['pointerdown','keydown','wheel']) addEventListener(type,e=>{ if(e.isTrusted) activity('input') },{capture:true,passive:true})
  // Pointer movement: at most once a second.
  let moved=0
  addEventListener('pointermove',e=>{ if(e.isTrusted && e.timeStamp-moved>1000){ moved=e.timeStamp; activity('input') } },{capture:true,passive:true})

  // ---- Away transitions
  async function away(reason){
    const me=self()
    // Never over an Away you set yourself (or one already in place).
    if(!me || me.isAway || owned || pending) return
    pending=true; armed=false
    let error
    try { error=await api.request('away',{away:true,message:AWAY_MESSAGE}) } catch { error='Request failed.' }
    pending=false
    if(!state()) return
    if(error){ warn(`Auto-Away could not set Away: ${error}`,true); return }
    owned={reason,at:performance.now(),confirmed:false,muted:false}
    if(settings().awayMute){
      const v=voice()
      if(v && !v.muted){ owned.muted=true; mute() }
    }
    show()
  }
  async function back(){
    const mine=owned
    if(!mine || pending) return
    owned=null
    const me=self()
    // Only an Away that is still ours: shown Away with our message.
    if(me?.isAway && me.awayMessage===AWAY_MESSAGE){
      pending=true
      let error
      try { error=await api.request('away',{away:false}) } catch { error='Request failed.' }
      pending=false
      if(error && state()) warn(`Auto-Away could not clear Away: ${error}`,true)
    }
    if(mine.muted && state() && voice()?.muted) warn('Welcome back. Auto-Away muted your microphone; unmute when you are ready.',true)
    show()
  }
  // Roster updates: an Away changed by you (or cleared elsewhere) is no
  // longer Auto-Away's; it is left exactly as it is.
  function update(){
    void configure()
    if(!owned) return
    const me=self()
    if(!me) return
    if(me.isAway && me.awayMessage===AWAY_MESSAGE) owned.confirmed=true
    else if(owned.confirmed || performance.now()-owned.at>CONFIRM_MS){ owned=null; armed=false; show() }
  }
  function reset(){
    owned=null; pending=false; armed=true; locked=false; configured=null
    input=performance.now(); spoke=-Infinity
    show()
  }
  return {update,reset,activity,get owned(){return owned && {...owned}}}
}
