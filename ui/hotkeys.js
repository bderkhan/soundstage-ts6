// Global keys in the page: the saved global binds (soundstage.keybinds.v1),
// the engine's status, and what a global key does here.
//   ptt  -> voice.hold('global', down)   (OR with the in-app key: transmit
//           stays open while either is held; release delay and mic clicks
//           as for the in-app key; a forced release cuts the delay)
//   ptw, ws1..ws8 -> whisper.hold('global', down, 'list' | 'ws1'..): the
//           whisper list, and a named whisper set's own key. Set keys belong
//           to the sets of the server you are on (ui/whisper-sets.js), never
//           to this store: whisper.js hands them over with setWhisperKeys().
//   clip, clipKeep, sbStop -> the bus below: hotkeys.on('clip' | 'clipKeep'
//           | 'sbStop', fn) for Clip That and the sounds. In-app presses of
//           the same actions go through hotkeys.trigger(name), so a key seen
//           by both the window and the global hook fires once.
// Sounds and deck squares keep their keys in the deck file (deck.mjs) and
// their presses go through deck-hub.mjs, never through here. The slot keys of
// older versions (sb1..sb24) are left in the store as they were found, for
// ui/deck/index.js to move and for going back to an older version.
// Main (hotkeys.mjs) validates every bind again, runs the hook or the Wayland
// portal only while connected, and sends {action, down} for bound actions
// only; key codes never reach this page from main. Nothing is stored until
// the user changes a global bind.
const STORE='soundstage.keybinds.v1'
export const HOLD_ACTIONS=Object.freeze(['ptt','ptw'])
// aiToggle: Pause/Play your AI agents in this channel (ai-agents.js listens).
// recToggle, recPause: start or stop, and pause or resume, a recording (recorder.js).
export const PRESS_ACTIONS=Object.freeze(['clip','clipKeep','sbStop','mute','deafen','away','aiToggle','recToggle','recPause'])
const ACTIONS=[...HOLD_ACTIONS,...PRESS_ACTIONS]
const SET_ACTIONS=Array.from({length:8},(_,i)=>'ws'+(i+1))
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
    // Wayland: deck keys the desktop has confirmed, as main names them.
    ...(Array.isArray(v.portalKeys) && v.portalKeys.length?{portalKeys:v.portalKeys.filter(k=>typeof k==='string' && k.length<=64)}:{}),
    binds:Object.fromEntries(ACTIONS.map(a=>{
      const entry=Object.hasOwn(binds,a) && binds[a] && typeof binds[a]==='object'?binds[a]:{}
      // In-app keys still live in their own stores (soundstage.ptt.v1, .whisperKey.v1).
      return [a,{...(typeof entry.app==='string'?{app:entry.app}:{}),global:cleanBind(entry.global)}]
    }))}
}
// Old slot keys, untouched.
let slots={}
let saved=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(STORE) ?? 'null')
    if(data?.v!==1) return clean({})
    slots=Object.fromEntries(Object.entries(data.binds ?? {}).filter(([a])=>/^sb\d+$/.test(a)))
    return clean(data)
  } catch { return clean({}) }
})()
function save(){
  try { localStorage.setItem(STORE,JSON.stringify({...saved,binds:{...saved.binds,...slots}})) } catch { /* this run only */ }
}
// Whisper set keys of this connection: action -> {name, bind}.
let setKeys=new Map()
export const recordingAction=a=>a==='recToggle' || a==='recPause'
// An old recording key that clashes stays editable, but does nothing. Main
// decides that, with the one conflict check it has for every key.
const usable=action=>!!status && !status.binds?.[action]?.conflict
// Keys kept elsewhere in this page: {desktop:{mute,deafen,away}, app:{ptt,ptw}}.
let elsewhere=()=>({})
// What main gets: flags, one global bind per action, and for its conflict
// check the keys kept elsewhere and the names of the whisper sets.
const forMain=p=>({global:p.global,xwaylandMouse:p.xwaylandMouse,portalSetup:p.portalSetup,portalKeys:p.portalKeys ?? [],...elsewhere(),
  names:Object.fromEntries([...setKeys.keys()].map(a=>[a,hotkeys.whisperSetName(a)])),
  binds:{...Object.fromEntries(ACTIONS.map(a=>[a,p.binds[a].global])),...Object.fromEntries([...setKeys].map(([a,k])=>[a,k.bind]))}})

// A recorder's DOM event -> global bind (keyboard code + held modifiers, or
// mouse middle/back/forward). null for anything else.
export function bindFromEvent(e){
  if(e?.type==='mousedown' || e?.type==='pointerdown') return cleanBind({type:'mouse',button:{1:3,3:4,4:5}[e.button]})
  if(e?.type!=='keydown' || !e.code) return null
  return cleanBind({type:'key',code:e.code,mods:[e.ctrlKey&&'ctrl',e.altKey&&'alt',e.shiftKey&&'shift',e.metaKey&&'meta'].filter(Boolean)})
}

// ---------- the bus (Stop all sounds, Clip That) ----------
const listeners=new Map(), last=new Map()
const DEDUPE_MS=250
function emit(name){
  for(const fn of [...(listeners.get(name) ?? [])]) { try { fn(name) } catch { /* one listener never blocks the rest */ } }
}
let api=null, status=null
const statusWatchers=new Set()
export const hotkeys={
  // name: 'clip' | 'clipKeep' | 'sbStop' and so on. Returns an unsubscribe function.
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
  // binds includes the whisper set keys in use, so every recorder's
  // "already used" check sees them; they are never written here.
  get prefs(){ const p=structuredClone(saved); for(const [a,k] of setKeys) p.binds[a]={global:{...k.bind}}; return p },
  // changes: {global?, xwaylandMouse?, binds?: {action: bind|null}} (global binds).
  async set(changes={}){
    const binds=Object.fromEntries(ACTIONS.map(a=>[a,{...saved.binds[a]}]))
    for(const [a,bind] of Object.entries(changes.binds ?? {})) if(Object.hasOwn(binds,a)) binds[a].global=cleanBind(bind)
    saved=clean({...saved,...changes,binds})
    save()
    return configure()
  },
  // [{action:'ws1'.., name, bind}] for the sets of the connected server.
  setWhisperKeys(list){
    const next=new Map(list.filter(k=>SET_ACTIONS.includes(k.action) && cleanBind(k.bind)).map(k=>[k.action,{name:k.name,bind:cleanBind(k.bind)}]))
    const binds=m=>JSON.stringify([...m].map(([a,k])=>[a,k.bind]).sort())
    const same=binds(next)===binds(setKeys)
    setKeys=next
    return same || !api ? Promise.resolve(status) : configure()
  },
  // The whisper set a key belongs to ('' for none), for the in-app recorders.
  whisperSetOn:code=>[...setKeys.values()].find(k=>k.bind.type==='key' && k.bind.code===code)?.name ?? '',
  whisperSetName:action=>setKeys.has(action) ? `Whisper set “${setKeys.get(action).name}”` : `Whisper set ${action.slice(2)}`,
  // Keybinds says where the page's other keys are, and when one changed.
  others(fn){ elsewhere=fn },
  refresh(){ if(api && JSON.stringify(forMain(saved))!==sent) void configure() },
  // Who holds a key: null | {kind,id?,name?}, from main's one check, and the
  // sentence for it. who: {sound} | {pad} | {open:true} | {action}.
  conflict:(bind,who)=>api?.deck('conflict',{bind,except:who}).then(r=>r?.value ?? null,()=>null) ?? Promise.resolve(null),
  // The same for a key of this window only (in-app talk and whisper keys): the
  // sentence, or ''. What a desktop thinks of the key doesn't matter there.
  taken:(code,action)=>hotkeys.conflict({type:'key',code,mods:[]},{action}).then(t=>t?.kind==='sound' || t?.kind==='action' ? conflictText({type:'key',code},t) : ''),
  conflictText,
  typingNote,
  // A sound's or square's key now: {state, error?, trigger?}; states in
  // hotkeys.mjs deckView(). id: the sound's or square's id, or 'open'.
  deckState(id){
    const d=status?.deck, key=/^[0-9a-f]{16}$/.test(id)?'s'+id.slice(0,14):id
    return d ? {state:id==='open'?d.ready:d.state,...(d.error?{error:d.error}:{}),...d.keys[key]} : {state:'waiting'}
  },
  // Wayland: ask the desktop again about deck keys it turned down (needs a gesture).
  retry:()=>api?.hotkeys('portal-setup',{retry:true}).catch(()=>({error:'Unavailable'})) ?? Promise.resolve({error:'Unavailable'}),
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
  const known=next.portal?.known
  if(known && JSON.stringify(known)!==JSON.stringify(saved.portalKeys ?? [])){ saved=clean({...saved,portalKeys:known}); save() }
  for(const fn of statusWatchers) { try { fn(status) } catch { /* watcher */ } }
}
let sent=''
async function configure(){
  const config=forMain(saved)
  sent=JSON.stringify(config)
  try { receiveStatus(await api.hotkeys('config',config)) } catch { /* window going away */ }
  return status
}
const SIDE={Left:'Left ',Right:'Right '}
// Words, not signs: labels are split at '+'. Same as hotkeys.mjs.
const NUMPAD={Add:'Plus',Subtract:'Minus',Multiply:'Times',Divide:'Slash',Decimal:'Dot'}
export function bindLabel(bind){
  bind=cleanBind(bind)
  if(!bind) return 'Not set'
  if(bind.type==='mouse') return `Mouse ${bind.button}`
  const side=/^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(bind.code)
  const key=side?SIDE[side[2]]+{Control:'Ctrl',Alt:'Alt',Shift:'Shift',Meta:'Super'}[side[1]]:bind.code.replace(/^(Key|Digit)/,'').replace(/^Arrow(.+)/,'$1 Arrow').replace(/^Numpad(.+)/,(_,k)=>'Num '+(NUMPAD[k] ?? k))
  return [...MODS.filter(m=>bind.mods.includes(m)).map(m=>({ctrl:'Ctrl',alt:'Alt',shift:'Shift',meta:'Super'})[m]),key].join('+')
}

// Design's sentences for a refused key (Sound Deck contract, section 9).
export function conflictText(bind,taken){
  const key=bindLabel(bind)
  switch(taken?.kind){
    case 'sound': return `${key} plays ${taken.name}.`
    case 'action': return `${key} is ${taken.name}.`
    case 'system': return `${key} belongs to your system.`
    case 'needsMods': return 'Use an F-key, or add Ctrl or Alt.'
    case 'waylandLetter': return `On Wayland, ${key} would stop typing everywhere. Use an F-key or numpad key, or add Ctrl or Alt.`
    case 'waylandMouse': return 'Mouse buttons don’t work on Wayland. Use a key.'
    default: return ''
  }
}
// Keys that also type something. The numpad is left out on purpose.
const TYPES=/^(Key[A-Z]|Digit\d|Space|Enter|Tab|Backspace|Semicolon|Equal|Comma|Minus|Period|Slash|Backquote|BracketLeft|Backslash|BracketRight|Quote)$/
const types=bind=>bind?.type==='key' && TYPES.test(bind.code) && !bind.mods?.some(m=>m!=='shift')
// Such a key is allowed, and the person is told. '' for every other key.
export function typingNote(bind,does='plays this'){ return types(bind) ? `${bindLabel(bind)} also ${does} while you type.` : '' }

// ---------- recorders pause global keys ----------
// Any shortcut recorder open (push to talk, whisper, overlay, or a
// Keybinds row via hotkeys.recording()) stops the hook worker, so the
// pressed keys reach the recorder and nothing stays held.
let ownRecorder=false, paused=false
const RECORDERS=['pttKey','shortcutsPtt','whisperRebind','ovHotkey']
function recorderOpen(){
  return ownRecorder || RECORDERS.some(id=>{ const n=document.getElementById(id); return n && (n.getAttribute('aria-pressed')==='true' || n.classList.contains('listening')) })
}
function pause(){
  const want=recorderOpen()
  if(want===paused || !api) return
  paused=want
  void api.hotkeys('suspend',want).then(receiveStatus,()=>{})
  // The talk or whisper key of this window may be another one now.
  if(!want) hotkeys.refresh()
}

// Mounted once by app.js after the voice and whisper controls exist.
export function mountHotkeys({api:stage,voice,whisper}){
  api=stage
  // With Global keys on the hook owns the press (including Test). Otherwise
  // use the same saved recording keys here, with the page's real gesture.
  const field=t=>t?.isContentEditable || t?.matches?.('textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit])')
  function recordingKey(e){
    if(saved.global || !e.isTrusted || e.defaultPrevented || e.repeat || e.isComposing || !voice() || !document.hasFocus()) return
    for(const action of ['recToggle','recPause']){
      const b=saved.binds[action].global
      if(!b) continue
      if(b.type==='mouse' ? e.type!=='mousedown' || bindFromEvent(e)?.button!==b.button : e.code!==b.code) continue
      // A modifier bound by itself carries its own flag on keydown.
      const own=e.code?.replace(/(Left|Right)$/,'').replace('Control','Ctrl').toLowerCase()
      if(MODS.some(m=>m!==own && e[m+'Key']!==(b.mods?.includes(m) ?? false))) continue
      // A plain letter is typed in a text field, not taken from it.
      if(recorderOpen() || !usable(action) || types(b) && field(e.target)) return
      e.preventDefault()
      hotkeys.trigger(action)
      return
    }
  }
  addEventListener('keydown',recordingKey)
  addEventListener('mousedown',recordingKey)
  api.hotkeyEvents(value=>{
    if(!value || typeof value!=='object') return
    if(value.status) return receiveStatus(value.status)
    // Screen locked or going to sleep: the key-up may never arrive.
    if(value.release===true) return whisper.releaseAll()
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
    if(action==='ptw' || SET_ACTIONS.includes(action)) return whisper.hold('global',down,action==='ptw'?'list':action,value.forced===true)
    if(recordingAction(action) && (!saved.global || !usable(action))) return
    if(down && PRESS_ACTIONS.includes(action)) hotkeys.trigger(action)
  })
  const watch=new MutationObserver(pause)
  for(const id of RECORDERS){ const n=document.getElementById(id); if(n) watch.observe(n,{attributes:true,attributeFilter:['aria-pressed','class']}) }
  // Keybinds installs the conflict check in the same mount pass, before
  // the first registration (including the Wayland portal).
  queueMicrotask(configure)
  return hotkeys
}
