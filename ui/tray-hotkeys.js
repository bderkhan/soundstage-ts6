import {overlayPrefs} from './prefs.js'
// Desktop & Hotkeys (Settings → Account & App): system tray, minimize to
// tray, global Toggle Mute / Deafen / Away hotkeys and launch on login.
// soundstage.desktop.v1 holds the choices; it is written only when the user
// changes one, so a fresh profile stores nothing and main (tray-hotkeys.mjs)
// creates no tray and registers no shortcut. Main re-validates everything.
// Hotkey and tray actions arrive as {action}; app.js presses the normal Mute,
// Deafen, Away and Disconnect controls for them.
const ENTRY='soundstage.desktop.v1'
const ACTIONS=['mute','deafen','away']
const NAMES={mute:'Global Toggle Mute',deafen:'Global Toggle Deafen',away:'Global Toggle Away'}
const ID={mute:'dkMute',deafen:'dkDeafen',away:'dkAway'}
export const desktopDefaults=Object.freeze({tray:false,minimizeToTray:false,launchOnLogin:false,globalHotkeys:false,hotkeys:Object.freeze({mute:'',deafen:'',away:''})})
const MODIFIERS=['CommandOrControl','Control','Alt','Shift','Super']
const FKEY=/^F(?:[1-9]|1\d|2[0-4])$/
const RESERVED=new Set(['Control+A','Control+C','Control+V','Control+X','Control+Y','Control+Z','Alt+F4','Super+L'])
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
const label=value=>canonical(value).replace('Control','Ctrl')
function clean(value){
  const v=value && typeof value==='object' ? value : {}, keys=v.hotkeys && typeof v.hotkeys==='object' ? v.hotkeys : {}
  return {tray:v.tray===true,minimizeToTray:v.minimizeToTray===true,launchOnLogin:v.launchOnLogin===true,globalHotkeys:v.globalHotkeys===true,
    hotkeys:Object.fromEntries(ACTIONS.map(a=>[a,globalHotkey(keys[a]) ?? '']))}
}
let current=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(ENTRY) ?? 'null')
    return data?.v===1 ? clean(data) : clean({})
  } catch { return clean({}) }
})()
export const desktopPrefs={
  get:()=>({...current,hotkeys:{...current.hotkeys}}),
  set(changes){
    current=clean({...current,...changes,hotkeys:{...current.hotkeys,...changes.hotkeys}})
    try { localStorage.setItem(ENTRY,JSON.stringify({v:1,...current})) } catch { /* memory only */ }
    return desktopPrefs.get()
  }
}

export function createDesktop({api,$,warn,act}){
  let view=null, recording=null, recorded=0, sent=''
  const stateText=h=>!h ? '' : h.state==='unset' ? 'Not set.' : h.state==='off' ? 'Turn on Global hotkeys to use it.'
    : h.state==='waiting' ? 'Active while you are connected.' : h.state==='active' ? 'Active system-wide.'
    : h.state==='paused' ? 'Paused while you record a shortcut.' : h.error
  function receive(reply){
    if(!reply || typeof reply!=='object') return
    if(reply.error) warn(reply.error)
    if('tray' in reply) view=reply
    form()
  }
  async function request(op,arg){
    try { receive(await api.desktop(op,arg)) } catch { /* window going away */ }
  }
  // Save only on a user change, then hand the whole config to main.
  function apply(changes){
    const prefs=changes ? desktopPrefs.set(changes) : desktopPrefs.get()
    form()
    return request('config',prefs)
  }

  function form(){
    const p=desktopPrefs.get()
    $('dkTray').checked=p.tray || p.minimizeToTray
    $('dkTray').disabled=p.minimizeToTray
    $('dkMinimize').checked=p.minimizeToTray
    $('dkTrayLinux').hidden=view?.platform!=='linux'
    const login=view?.login
    $('dkLogin').disabled=!login?.supported
    $('dkLogin').checked=!!login?.supported && !!login.enabled
    $('dkLoginNote').textContent=!login ? '' : login.supported ? 'Opens Soundstage when you sign in to Windows.' : login.note
    $('dkHotkeys').checked=p.globalHotkeys
    for(const action of ACTIONS){
      const key=$(ID[action]+'Key'), clear=$(ID[action]+'Clear'), state=$(ID[action]+'State'), value=p.hotkeys[action]
      const busy=recording?.action===action
      key.disabled=clear.disabled=!p.globalHotkeys
      if(!value) clear.disabled=true
      key.setAttribute('aria-pressed',String(busy))
      key.setAttribute('aria-label',`${NAMES[action]}: ${value?label(value):'not set'}. ${busy?'Recording, press keys':'Select to record a shortcut'}`)
      if(busy) continue
      key.textContent=value ? label(value) : 'Not set'
      key.classList.toggle('unset',!value)
      const h=view?.hotkeys?.[action]
      state.textContent=p.globalHotkeys ? stateText(h) : ''
      state.classList.toggle('error',h?.state==='error' && p.globalHotkeys)
    }
    const n=view?.shortcuts ?? 0
    $('dkStatus').textContent=!view ? '' : `${view.tray?'Tray icon shown':'No tray icon'} · ${n?`${n} global hotkey${n>1?'s':''} active`:'no global hotkeys active'}`
  }

  $('dkTray').onchange=()=>apply({tray:$('dkTray').checked})
  $('dkMinimize').onchange=()=>apply({minimizeToTray:$('dkMinimize').checked})
  $('dkHotkeys').onchange=()=>{ stop(); apply({globalHotkeys:$('dkHotkeys').checked}) }
  $('dkLogin').onchange=async()=>{
    const on=$('dkLogin').checked
    desktopPrefs.set({launchOnLogin:on})
    await request('login',on)
  }

  // While any shortcut recorder is open (these, the overlay lock key, push to
  // talk or whisper), main releases the global hotkeys so the pressed keys
  // reach the recorder instead of toggling mute or deafen.
  let paused=false
  const recorders=()=>!!recording || ['ovHotkey','whisperRebind'].some(id=>$(id)?.getAttribute('aria-pressed')==='true') || !!document.querySelector('.pttKey.listening')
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
  // Recording: the next key combination while the button is pressed. Esc cancels.
  function stop(){
    if(!recording) return
    recording=null
    pause()
    form()
  }
  function start(action){
    if($('ovHotkey')?.getAttribute('aria-pressed')==='true') $('ovHotkey').click()
    recording={action}
    pause()
    const key=$(ID[action]+'Key'), state=$(ID[action]+'State')
    key.textContent='Press keys… (Esc cancels)'
    state.textContent='Hold Ctrl, Alt or Super (Shift optional) and press a letter, digit or F-key, or press an F-key (F1–F24).'
    state.classList.remove('error')
    form()
  }
  function refuse(text){
    const state=$(ID[recording.action]+'State')
    state.textContent=text
    state.classList.add('error')
  }
  for(const action of ACTIONS){
    $(ID[action]+'Key').onclick=()=>recording?.action===action ? stop() : start(action)
    $(ID[action]+'Clear').onclick=()=>{
      if(recording?.action===action) recording=null
      void apply({hotkeys:{[action]:''}})
      pause()
      $(ID[action]+'Key').focus()
    }
  }
  // Another recorder (overlay lock key, push to talk) takes over.
  for(const id of ['ovHotkey','pttKey']) $(id)?.addEventListener('click',()=>stop(),true)
  $('settings').addEventListener('keydown',e=>{
    if(!recording) return
    e.preventDefault(); e.stopPropagation()
    if(e.key==='Escape') return void setTimeout(stop)
    if(['Control','Shift','Alt','Meta','OS','AltGraph'].includes(e.key) || e.repeat) return
    const key=/^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (FKEY.test(e.code) ? e.code : null)
    const parts=[e.ctrlKey && 'CommandOrControl',e.altKey && 'Alt',e.shiftKey && 'Shift',e.metaKey && 'Super'].filter(Boolean)
    if(!key) return refuse('Use Ctrl, Alt or Super with a letter, digit or F-key, or an F-key alone. Esc cancels.')
    const accelerator=[...parts,key].join('+'), name=label(accelerator) || accelerator
    if(RESERVED.has(canonical(accelerator))) return refuse(`${name} is reserved by your system or other apps. Choose another.`)
    if(globalHotkey(accelerator)===undefined) return refuse(`${name} would block typing in other apps. Add Ctrl, Alt or Super, or use an F-key.`)
    const c=canonical(accelerator), p=desktopPrefs.get()
    const other=ACTIONS.find(a=>a!==recording.action && canonical(p.hotkeys[a])===c)
    if(other) return refuse(`${name} is already ${NAMES[other]}. Choose another or clear that one first.`)
    if(c===canonical(overlayPrefs.get().hotkey)) return refuse(`${name} is the overlay lock hotkey. Choose another.`)
    const action=recording.action
    recording=null; recorded=performance.now()
    // Save first (main handles requests in order), then resume the hotkeys.
    void apply({hotkeys:{[action]:accelerator}})
    pause()
  },true)
  // A released Alt must not open the window menu right after recording.
  $('settings').addEventListener('keyup',e=>{ if(recording || performance.now()-recorded<1500) { e.preventDefault(); e.stopPropagation() } },true)
  $('settings').addEventListener('cancel',e=>{ if(recording) e.preventDefault() })
  $('settings').addEventListener('close',()=>stop())

  api.desktopEvents(value=>{
    if(value?.status) receive(value.status)
    else if(typeof value?.action==='string' && Object.hasOwn(act,value.action)) act[value.action]()
  })
  form()
  void request('config',desktopPrefs.get())

  return {
    // Live voice state for the tray tooltip and menu; null when disconnected.
    status(value){
      const key=JSON.stringify(value)
      if(key===sent) return
      sent=key
      api.desktopStatus(value)
    },
  }
}
