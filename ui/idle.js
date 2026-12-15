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
// A Toggle Away this soon after activity ended Auto-Away belongs to the same
// return (the hotkey's own key presses, or a move to the tray, ended it).
const RETURN_MS=1500
// Pressing only a modifier is not activity: it is the start of a global
// hotkey (Ctrl+Shift+Y) whose own action must not race Auto-Away's return.
const MODIFIERS=new Set(['Control','Shift','Alt','AltGraph','Meta','OS'])

export function createIdle({api,$,warn,state,voice,mute}){
  let owned=null, pending=false, armed=true, locked=false, configured=null
  // returned: performance.now() when activity last ended Auto-Away.
  // cancel: Toggle Away came while Auto-Away was still being set, so it
  // returns to Online as soon as that Away is in place.
  let returned=-Infinity, cancel=false
  // performance.now() of the last in-app input and of the last voice frame sent.
  let input=performance.now(), spoke=-Infinity
  const self=()=>{ const s=state(); return s?.people.find(p=>p.id===s.self) }
  const settings=()=>qolPrefs.get()

  // ---- Settings › Behavior › When you step away. #awayAfter is a segmented
  // radiogroup (the checked radio's data-value), the other two are switches.
  const after=$('awayAfter'), onLock=$('awayOnLock'), muteBox=$('awayMute'), note=$('awayState')
  const radios=[...after.querySelectorAll('[role=radio]')]
  const muteHint=$('bhMuteH'), MUTE_HINT=muteHint?.textContent ?? ''
  const row=n=>n.closest('.bh-row')
  function show(){
    const q=settings()
    for(const r of radios){ const on=Number(r.dataset.value)===q.awayAfter; r.setAttribute('aria-checked',String(on)); r.tabIndex=on?0:-1 }
    onLock.setAttribute('aria-checked',String(q.awayOnLock))
    const locked=!q.awayAfter && !q.awayOnLock
    muteBox.setAttribute('aria-checked',String(q.awayMute && !locked))
    if(locked) muteBox.setAttribute('aria-disabled','true'); else muteBox.removeAttribute('aria-disabled')
    if(muteHint) muteHint.textContent=locked ? 'Turn on one of the options above first.' : MUTE_HINT
    row(after)?.classList.toggle('is-off',!q.awayAfter)
    row(onLock)?.classList.toggle('is-off',!q.awayOnLock)
    row(muteBox)?.classList.toggle('is-off',locked || !q.awayMute)
    note.textContent=owned ? 'You are Away (Auto-Away). Move the mouse or press a key to return.' : ''
  }
  const choose=r=>{ if(r && Number(r.dataset.value)!==settings().awayAfter) change({awayAfter:Number(r.dataset.value)}) }
  for(const r of radios) r.onclick=()=>{ choose(r); r.focus() }
  // Radio semantics: arrows move and select, Home/End, Space selects.
  after.onkeydown=e=>{
    const i=radios.indexOf(document.activeElement)
    if(i<0) return
    const n=radios.length, next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:n-1}[e.key]
    if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); return choose(radios[i]) }
    if(next===undefined) return
    e.preventDefault()
    const r=radios[(next+n)%n]
    choose(r); r.focus()
  }
  onLock.onclick=()=>change({awayOnLock:onLock.getAttribute('aria-checked')!=='true'})
  muteBox.onclick=()=>{ if(muteBox.getAttribute('aria-disabled')!=='true') change({awayMute:muteBox.getAttribute('aria-checked')!=='true'}) }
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
  for(const type of ['pointerdown','keydown','wheel']) addEventListener(type,e=>{
    if(e.isTrusted && !(type==='keydown' && MODIFIERS.has(e.key))) activity('input')
  },{capture:true,passive:true})
  // Pointer movement: at most once a second.
  let moved=0
  addEventListener('pointermove',e=>{ if(e.isTrusted && e.timeStamp-moved>1000){ moved=e.timeStamp; activity('input') } },{capture:true,passive:true})

  // ---- Away transitions
  async function away(reason){
    const me=self()
    // Never over an Away you set yourself (or one already in place).
    if(!me || me.isAway || owned || pending) return
    pending='away'; armed=false; cancel=false
    let error
    try { error=await api.request('away',{away:true,message:AWAY_MESSAGE}) } catch { error='Request failed.' }
    pending=false
    if(!state()){ cancel=false; return }
    if(error){ cancel=false; warn(`Auto-Away could not set Away: ${error}`,true); return }
    owned={reason,at:performance.now(),confirmed:false,muted:false}
    // Toggle Away pressed while this was being set: straight back to Online.
    if(cancel){ cancel=false; return void back(true) }
    if(settings().awayMute){
      const v=voice()
      if(v && !v.muted){ owned.muted=true; mute() }
    }
    show()
  }
  // toggled: ended by Toggle Away itself, not by activity.
  async function back(toggled=false){
    const mine=owned
    if(!mine || pending) return
    owned=null
    if(!toggled) returned=performance.now()
    const me=self()
    // Only an Away that is still ours: shown Away with our message, or set
    // by us a moment ago with its roster echo still on the way.
    if((me?.isAway && me.awayMessage===AWAY_MESSAGE) || (!mine.confirmed && !me?.isAway)){
      pending='back'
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
    returned=-Infinity; cancel=false
    input=performance.now(); spoke=-Infinity
    show()
  }
  // Auto-Away holds your Away now (set, or being set).
  const isAutoAway=()=>!!owned || pending==='away'
  // Toggle Away (tray or global hotkey): while Auto-Away holds the Away, or
  // activity has just ended it, the toggle means "I am back": end Auto-Away
  // to Online once instead of setting a manual Away. True when handled here;
  // false leaves the toggle to the caller (a manual Away or Online).
  function clearAutoAway(){
    if(owned){ void back(true); return true }
    if(pending==='away'){ cancel=true; return true }
    if(pending==='back') return true
    return performance.now()-returned<RETURN_MS
  }
  return {update,reset,activity,isAutoAway,clearAutoAway,get owned(){return owned && {...owned}}}
}
