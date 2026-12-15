// Global hold keys in the page: the saved global binds (soundstage.keybinds.v1),
// the engine's status, and what a global key does here.
//   ptt  -> voice.hold('global', down)   (OR with the in-app key: transmit
//           stays open while either is held; release delay and mic clicks
//           as for the in-app key; a forced release cuts the delay)
//   ptw  -> whisper.hold('global', down)
//   clip, sbStop, sb1..sb24 -> the bus below: hotkeys.on('clip' | 'sbStop'
//           | 'sb:N', fn) for Clip That and the soundboard. In-app presses of
//           the same actions go through hotkeys.trigger(name), so a key seen
//           by both the window and the global hook fires once.
// Main (hotkeys.mjs) validates every bind again, runs the hook or the Wayland
// portal only while connected, and sends {action, down} for bound actions
// only; key codes never reach this page from main. Nothing is stored until
// the user changes a global bind.
const STORE='soundstage.keybinds.v1'
const SLOTS=Array.from({length:24},(_,i)=>'sb'+(i+1))
export const HOLD_ACTIONS=Object.freeze(['ptt','ptw'])
export const PRESS_ACTIONS=Object.freeze(['clip','sbStop','mute','deafen','away',...SLOTS])
const ACTIONS=[...HOLD_ACTIONS,...PRESS_ACTIONS]
const MODS=['ctrl','alt','shift','meta']
const flag=v=>v===true
// Same shape main accepts: {type:'key', code:<KeyboardEvent.code>, mods} | {type:'mouse', button:3|4|5}.
function cleanBind(v){
  if(!v || typeof v!=='object') return null
  if(v.type==='mouse') return [3,4,5].includes(v.button)?{type:'mouse',button:v.button}:null
  if(v.type!=='key' || typeof v.code!=='string' || !/^[A-Za-z0-9]{1,24}$/.test(v.code)) return null
  return {type:'key',code:v.code,mods:MODS.filter(m=>Array.isArray(v.mods) && v.mods.includes(m))}
}
function clean(value){
  const v=value && typeof value==='object'?value:{}, binds=v.binds && typeof v.binds==='object'?v.binds:{}
  return {v:1,global:flag(v.global),xwaylandMouse:flag(v.xwaylandMouse),portalSetup:flag(v.portalSetup),
    binds:Object.fromEntries(ACTIONS.map(a=>{
      const entry=Object.hasOwn(binds,a) && binds[a] && typeof binds[a]==='object'?binds[a]:{}
      // In-app keys still live in their own stores (soundstage.ptt.v1, .whisperKey.v1).
      return [a,{...(typeof entry.app==='string'?{app:entry.app}:{}),global:cleanBind(entry.global)}]
    }))}
}
let saved=(()=>{
  try { const data=JSON.parse(localStorage.getItem(STORE) ?? 'null'); return data?.v===1?clean(data):clean({}) }
  catch { return clean({}) }
})()
// What main gets: flags and one global bind per action.
const forMain=p=>({global:p.global,xwaylandMouse:p.xwaylandMouse,portalSetup:p.portalSetup,binds:Object.fromEntries(ACTIONS.map(a=>[a,p.binds[a].global]))})

// A recorder's DOM event -> global bind (keyboard code + held modifiers, or
// mouse middle/back/forward). null for anything else.
export function bindFromEvent(e){
  if(e?.type==='mousedown' || e?.type==='pointerdown') return cleanBind({type:'mouse',button:{1:3,3:4,4:5}[e.button]})
  if(e?.type!=='keydown' || !e.code) return null
  return cleanBind({type:'key',code:e.code,mods:[e.ctrlKey&&'ctrl',e.altKey&&'alt',e.shiftKey&&'shift',e.metaKey&&'meta'].filter(Boolean)})
}

// ---------- the bus (soundboard, Clip That) ----------
const listeners=new Map(), last=new Map()
const DEDUPE_MS=250
const eventName=action=>/^sb\d+$/.test(action)?'sb:'+action.slice(2):action
function emit(name){
  for(const fn of [...(listeners.get(name) ?? [])]) { try { fn(name) } catch { /* one listener never blocks the rest */ } }
}
let api=null, status=null
const statusWatchers=new Set()
export const hotkeys={
  // name: 'clip' | 'sbStop' | 'sb:1'..'sb:24'. Returns an unsubscribe function.
  on(name,fn){
    if(typeof fn!=='function') return ()=>{}
    if(!listeners.has(name)) listeners.set(name,new Set())
    listeners.get(name).add(fn)
    return ()=>listeners.get(name)?.delete(fn)
  },
  // A press from any source; the same action within 250 ms fires once.
  trigger(name){
    const now=performance.now()
    if(now-(last.get(name) ?? -Infinity)<DEDUPE_MS) return false
    last.set(name,now)
    emit(name)
    return true
  },
  get prefs(){ return structuredClone(saved) },
  // changes: {global?, xwaylandMouse?, binds?: {action: bind|null}} (global binds).
  async set(changes={}){
    const binds=Object.fromEntries(ACTIONS.map(a=>[a,{...saved.binds[a]}]))
    for(const [a,bind] of Object.entries(changes.binds ?? {})) if(Object.hasOwn(binds,a)) binds[a].global=cleanBind(bind)
    saved=clean({...saved,...changes,binds})
    try { localStorage.setItem(STORE,JSON.stringify(saved)) } catch { /* this run only */ }
    return configure()
  },
  get status(){ return status },
  onStatus(fn){ if(typeof fn==='function'){ statusWatchers.add(fn); return ()=>statusWatchers.delete(fn) } return ()=>{} },
  // Wayland: shows the desktop's shortcut dialog (needs a user gesture).
  async setupPortal(){
    const r=await api?.hotkeys('portal-setup').catch(()=>null)
    if(r?.value && !saved.portalSetup) await hotkeys.set({portalSetup:true})
    return r ?? {error:'Unavailable'}
  },
  // "Press and release your key" check, 10 s (needs a user gesture).
  test:action=>api?.hotkeys('test',action) ?? Promise.resolve({error:'Unavailable'}),
  // A recorder of a new kind is open: pause global keys meanwhile.
  recording(on){ ownRecorder=!!on; pause() },
  label:bindLabel,
}
function receiveStatus(next){
  if(!next || typeof next!=='object' || next.error) return
  status=next
  for(const fn of statusWatchers) { try { fn(status) } catch { /* watcher */ } }
}
async function configure(){
  try { receiveStatus(await api.hotkeys('config',forMain(saved))) } catch { /* window going away */ }
  return status
}
const SIDE={Left:'Left ',Right:'Right '}
export function bindLabel(bind){
  bind=cleanBind(bind)
  if(!bind) return 'Not set'
  if(bind.type==='mouse') return {3:'Middle mouse button',4:'Mouse 4 (back)',5:'Mouse 5 (forward)'}[bind.button]
  const side=/^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(bind.code)
  const key=side?SIDE[side[2]]+{Control:'Ctrl',Alt:'Alt',Shift:'Shift',Meta:'Super'}[side[1]]:bind.code.replace(/^(Key|Digit)/,'').replace(/^Arrow(.+)/,'$1 Arrow').replace(/^Numpad(.+)/,'Numpad $1')
  return [...MODS.filter(m=>bind.mods.includes(m)).map(m=>({ctrl:'Ctrl',alt:'Alt',shift:'Shift',meta:'Super'})[m]),key].join('+')
}

// ---------- recorders pause global keys ----------
// Any shortcut recorder open (push to talk, whisper, overlay, Desktop &
// Hotkeys, or a new one via hotkeys.recording()) stops the hook worker, so
// the pressed keys reach the recorder and nothing stays held.
let ownRecorder=false, paused=false
const RECORDERS=['pttKey','shortcutsPtt','whisperRebind','ovHotkey','dkMuteKey','dkDeafenKey','dkAwayKey']
function recorderOpen(){
  return ownRecorder || RECORDERS.some(id=>{ const n=document.getElementById(id); return n && (n.getAttribute('aria-pressed')==='true' || n.classList.contains('listening')) })
}
function pause(){
  const want=recorderOpen()
  if(want===paused || !api) return
  paused=want
  void api.hotkeys('suspend',want).then(receiveStatus,()=>{})
}

// Mounted once by app.js after the voice and whisper controls exist.
export function mountHotkeys({api:stage,voice,whisper}){
  api=stage
  api.hotkeyEvents(value=>{
    if(!value || typeof value!=='object') return
    if(value.status) return receiveStatus(value.status)
    const {action,down}=value
    if(typeof action!=='string' || typeof down!=='boolean') return
    if(action==='ptt'){
      const v=voice()
      if(!v) return
      v.hold('global',down)
      // Released by the engine (lock, sleep, recorder, helper gone): no tail.
      if(!down && value.forced===true && !v.holds.length) v.pttUntil=0
      return
    }
    if(action==='ptw') return whisper.hold('global',down)
    if(down && PRESS_ACTIONS.includes(action)) hotkeys.trigger(eventName(action))
  })
  const watch=new MutationObserver(pause)
  for(const id of RECORDERS){ const n=document.getElementById(id); if(n) watch.observe(n,{attributes:true,attributeFilter:['aria-pressed','class']}) }
  // Wayland, first time: turning Global hotkeys on (a click) shows the
  // desktop's confirmation dialog for the shortcuts it now carries.
  document.getElementById('dkHotkeys')?.addEventListener('change',e=>{
    if(e.target.checked && navigator.userActivation.isActive && status?.wayland && !saved.portalSetup) void hotkeys.setupPortal()
  })
  void configure()
  return hotkeys
}
