// soundstage.desktop.v1: what Settings › Behavior and the Mute / Deafen /
// Away rows of Settings › Keybinds choose, and the bridge to main
// (tray-hotkeys.mjs). Written only when the user changes something, so a
// fresh profile stores nothing and main creates no tray, registers no
// shortcut, writes no startup entry and shows no notification. Main
// re-validates everything it receives.
//   startup        'off' | 'open' | 'background'  (what was last chosen; the
//                  page always shows what the OS reports)
//   closeTo        'quit' | 'tray'                 (was minimizeToTray)
//   tray           show the tray icon
//   askBeforeQuit  absent = true
//   connectOnOpen  a saved server's endpoint key, or ''
//   trayHintShown  the first close-to-tray notification was shown
//   globalHotkeys, hotkeys {mute, deafen, away}: Electron accelerators
// Hotkey and tray actions arrive as {action}; app.js presses the normal
// Mute, Deafen, Away and Disconnect controls for them.
const ENTRY='soundstage.desktop.v1'
export const DESKTOP_ACTIONS=Object.freeze(['mute','deafen','away'])
export const desktopDefaults=Object.freeze({startup:'off',closeTo:'quit',tray:false,askBeforeQuit:true,connectOnOpen:'',trayHintShown:false,
  globalHotkeys:false,hotkeys:Object.freeze({mute:'',deafen:'',away:''})})
const MODIFIERS=['CommandOrControl','Control','Alt','Shift','Super']
const FKEY=/^F(?:[1-9]|1\d|2[0-4])$/
const RESERVED=new Set(['Control+A','Control+C','Control+V','Control+X','Control+Y','Control+Z','Alt+F4','Super+L'])
const isWindows=/Windows/.test(navigator.userAgent)
// Same rules as tray-hotkeys.mjs: one spelling per combination ('' if unusable).
export function canonical(value){
  if(typeof value!=='string' || !value || value.length>64) return ''
  const parts=value.split('+'), key=parts.pop()
  if(!/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/.test(key) || parts.length>3 || new Set(parts).size!==parts.length || !parts.every(p=>MODIFIERS.includes(p))) return ''
  const mods=new Set(parts.map(p=>p==='CommandOrControl'?'Control':p))
  if(mods.size!==parts.length) return ''
  return [...['Control','Alt','Shift','Super'].filter(m=>mods.has(m)),key].join('+')
}
// '' (unset), Ctrl/Alt/Super (+Shift) with a letter, digit or F-key, or an
// F-key alone or with Shift. undefined when refused.
export function globalHotkey(value){
  if(value==='') return ''
  const c=canonical(value)
  if(!c) return
  const parts=c.split('+'), key=parts.pop()
  if(!FKEY.test(key) && !parts.some(p=>p!=='Shift')) return
  if(RESERVED.has(c)) return
  return value
}
// Ctrl+Shift+M style; Win on Windows, Super elsewhere.
export const accelLabel=value=>canonical(value).replace('Control','Ctrl').replace('Super',isWindows?'Win':'Super')
const KEY_TEXT=/^[^\p{Cc}\p{Bidi_Control}\u2028\u2029]{1,300}$/u
function clean(value){
  const v=value && typeof value==='object' ? value : {}, keys=v.hotkeys && typeof v.hotkeys==='object' ? v.hotkeys : {}
  return {
    startup:['off','open','background'].includes(v.startup) ? v.startup : v.launchOnLogin===true ? 'open' : 'off',
    closeTo:v.closeTo==='tray' || v.closeTo==='quit' ? v.closeTo : v.minimizeToTray===true ? 'tray' : 'quit',
    tray:v.tray===true, askBeforeQuit:v.askBeforeQuit!==false,
    connectOnOpen:typeof v.connectOnOpen==='string' && KEY_TEXT.test(v.connectOnOpen) ? v.connectOnOpen : '',
    trayHintShown:v.trayHintShown===true, globalHotkeys:v.globalHotkeys===true,
    hotkeys:Object.fromEntries(DESKTOP_ACTIONS.map(a=>[a,globalHotkey(keys[a]) ?? '']))}
}
let current=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(ENTRY) ?? 'null')
    return data?.v===1 ? clean(data) : clean({})
  } catch { return clean({}) }
})()
const watchers=new Set()
export const desktopPrefs={
  get:()=>({...current,hotkeys:{...current.hotkeys}}),
  set(changes){
    current=clean({...current,...changes,hotkeys:{...current.hotkeys,...changes.hotkeys}})
    try { localStorage.setItem(ENTRY,JSON.stringify({v:1,...current})) } catch { /* memory only */ }
    for(const fn of watchers){ try { fn(desktopPrefs.get()) } catch { /* watcher */ } }
    return desktopPrefs.get()
  },
  watch(fn){ watchers.add(fn); return ()=>watchers.delete(fn) },
  // Nothing stored yet (fresh profile): used by the smoke test and Keybinds.
  get stored(){ try { return localStorage.getItem(ENTRY)!==null } catch { return false } },
}

// The voice-state key recorder: one keydown -> {accelerator} or {error}
// with the refusal copy. Mouse buttons are not accepted here.
export function acceleratorFromEvent(e,{others={},overlay=''}={}){
  const key=/^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (FKEY.test(e.code) ? e.code : null)
  const parts=[e.ctrlKey && 'CommandOrControl',e.altKey && 'Alt',e.shiftKey && 'Shift',e.metaKey && 'Super'].filter(Boolean)
  const win=isWindows?'Win':'Super'
  if(!key) return {error:`Use Ctrl, Alt or ${win} with a letter, digit or F-key, or an F-key alone. Esc cancels.`}
  const accelerator=[...parts,key].join('+'), name=accelLabel(accelerator) || accelerator, c=canonical(accelerator)
  if(RESERVED.has(c)) return {error:`${name} is reserved by your system or other apps. Choose another.`}
  if(globalHotkey(accelerator)===undefined) return {error:`${name} would block typing in other apps. Add Ctrl, Alt or ${win}, or use an F-key.`}
  for(const [label,value] of Object.entries(others)) if(value && canonical(value)===c) return {error:`${name} is already ${label}. Choose another or clear that one first.`}
  if(overlay && c===canonical(overlay)) return {error:`${name} is the overlay lock hotkey. Choose another.`}
  return {accelerator}
}

export function createDesktop({api,$,act,onQuitAsk=()=>{}}){
  let view=null, sent='', recordingOn=false
  const viewWatchers=new Set()
  function receive(reply){
    if(!reply || typeof reply!=='object' || !('tray' in reply)) return
    view=reply
    for(const fn of viewWatchers){ try { fn(view) } catch { /* watcher */ } }
  }
  async function request(op,arg){
    try { const r=await api.desktop(op,arg); receive(r); return r } catch { return {error:'Unavailable'} }
  }
  // Save only on a user change, then hand the whole config to main.
  function apply(changes){
    const prefs=changes ? desktopPrefs.set(changes) : desktopPrefs.get()
    return request('config',prefs)
  }

  // While any shortcut recorder is open (Keybinds rows, the overlay lock
  // key, push to talk or whisper), main releases the global hotkeys so the
  // pressed keys reach the recorder instead of toggling mute or deafen.
  let paused=false
  const recorders=()=>recordingOn || ['ovHotkey','whisperRebind'].some(id=>$(id)?.getAttribute('aria-pressed')==='true') || !!document.querySelector('.pttKey.listening')
  function pause(){
    const want=recorders()
    if(want===paused) return
    paused=want
    void request('suspend',want)
  }
  setTimeout(()=>{
    const watch=new MutationObserver(pause)
    for(const id of ['ovHotkey','whisperRebind','pttKey','shortcutsPtt']) if($(id)) watch.observe($(id),{attributes:true,attributeFilter:['aria-pressed','class']})
  })

  api.desktopEvents(value=>{
    if(value?.status) receive(value.status)
    else if(value?.trayHintShown===true){ if(!desktopPrefs.get().trayHintShown) desktopPrefs.set({trayHintShown:true}) }
    else if(value?.quitAsk && Number.isInteger(value.quitAsk.id)) onQuitAsk(value.quitAsk)
    else if(typeof value?.action==='string' && Object.hasOwn(act,value.action)) act[value.action]()
  })
  void request('config',desktopPrefs.get())

  return {
    apply,
    get view(){ return view },
    onView(fn){ viewWatchers.add(fn); return ()=>viewWatchers.delete(fn) },
    // A Keybinds row is recording: pause the global shortcuts meanwhile.
    recording(on){ recordingOn=!!on; pause() },
    // Keybinds › Test for Mute / Deafen / Away: main reports the press for
    // up to 10 s instead of toggling anything.
    test:action=>api.desktop('test',action).catch(()=>({error:'Unavailable'})),
    // Behavior: the OS startup entry (read; set needs the user's click or key).
    startup:()=>api.desktop('startup').catch(()=>null),
    setStartup:value=>api.desktop('startup-set',value).catch(()=>({error:'refused'})),
    // This process's launch facts, true only on the first page load.
    launch:()=>api.desktop('launch').catch(()=>({first:false})),
    // Quit confirmation replies (see ui/behavior.js).
    quitAnswer:(id,live)=>api.desktop('quit-answer',{id,live}).catch(()=>null),
    quit:id=>api.desktop('quit',{id}).catch(()=>null),
    stay:id=>api.desktop('quit-stay',{id}).catch(()=>null),
    // Live voice state for the tray tooltip and menu; null when disconnected.
    status(value){
      const key=JSON.stringify(value)
      if(key===sent) return
      sent=key
      api.desktopStatus(value)
    },
  }
}
