import {overlayPrefs,overlayHotkey} from './prefs.js'
import {hotkeys,bindFromEvent} from './hotkeys.js'
// Overlay section of Voice settings, and the overlay's feed. The main
// process opens the overlay window only while it is enabled and you are
// connected; this page sends it the voice roster (on speaking edges and
// roster changes only) and the toasts ui/notify.js decided on, and nothing
// while it is closed.
const keyLabel=accelerator=>accelerator.replace('CommandOrControl','Ctrl').replace('Control','Ctrl')
export function createOverlay({api,$,warn}){
  let status={open:false,editing:false,hotkey:'',hotkeyError:''}, displays=[], rebinding=false
  let state=null, sent=''
  const talking=new Set(), live=new Set()

  function feed(){
    if(!status.open || !state) return
    const members=state.people.filter(p=>p.channel===state.channel).map(p=>({id:p.id,name:p.name,speaking:talking.has(p.id),
      muted:!!p.muted,deaf:!!p.deaf,live:live.has(p.id),self:p.id===state.self}))
    const model={channel:state.channels.find(c=>c.id===state.channel)?.name || '',members}
    const key=JSON.stringify(model)
    if(key===sent) return
    sent=key
    api.overlayFeed('roster',model)
  }
  function receive(reply){
    if(!reply || typeof reply!=='object') return
    const opened=reply.open && !status.open
    for(const k of ['open','editing','hotkey','hotkeyError']) if(k in reply) status[k]=reply[k]
    if(Array.isArray(reply.displays)) displays=reply.displays
    if(reply.saved) overlayPrefs.set(reply.saved)
    if(reply.error) warn(reply.error)
    if(opened || !status.open) sent=''
    if(opened) feed()
    form()
  }
  async function request(op,arg){
    try { receive(await api.overlay(op,arg)) } catch { /* window going away */ }
  }
  // Save (only on a user change) and hand the whole validated config to main.
  function apply(changes){
    const prefs=changes ? overlayPrefs.set(changes) : overlayPrefs.get()
    form()
    return request('config',prefs)
  }

  function form(){
    const p=overlayPrefs.get(), on=p.enabled
    $('ovEnabled').checked=on
    $('ovMode').value=p.mode
    $('ovPosition').querySelector('[value=custom]').hidden=!p.custom
    $('ovPosition').value=p.position
    $('ovOpacity').value=p.opacity
    $('ovOpacityValue').textContent=p.opacity+'%'
    $('ovCompact').checked=p.compact
    $('ovToasts').checked=p.toasts
    $('ovHideText').checked=p.hideText
    $('ovHideText').disabled=!p.toasts
    $('ovSelf').checked=p.self
    const list=$('ovDisplay'), value=p.display===null ? '' : String(p.display)
    list.replaceChildren(new Option('Primary display',''),...displays.map(d=>new Option(d.label,String(d.id))))
    if(value && !displays.some(d=>String(d.id)===value)) list.add(new Option('Saved display (not connected) · using primary',value))
    list.value=value
    for(const id of ['ovMode','ovPosition','ovDisplay','ovOpacity','ovCompact','ovToasts','ovSelf']) $(id).disabled=!on
    if(!on) $('ovHideText').disabled=true
    const key=status.hotkey || keyLabel(p.hotkey)
    if(!rebinding) $('ovHotkey').textContent=key
    $('ovHotkey').setAttribute('aria-label',`Lock and unlock hotkey: ${key}. Change hotkey`)
    if(!rebinding){
      $('ovHotkeyState').textContent=on && status.hotkeyError || ''
      $('ovHotkeyState').classList.toggle('error',!!(on && status.hotkeyError))
    }
    const edit=$('ovEdit')
    edit.disabled=!status.open
    edit.textContent=status.editing ? 'Lock position' : 'Unlock & drag position'
    edit.setAttribute('aria-pressed',String(status.editing))
    $('ovState').textContent=!on ? '' : !status.open ? 'Shows while you are connected to a server.'
      : status.editing ? `Unlocked: drag the overlay and drop it, or press ${key} to lock.`
      : `Locked · clicks pass through it. Press ${key} to move it.`
  }

  $('ovEnabled').onchange=()=>apply({enabled:$('ovEnabled').checked})
  $('ovMode').onchange=()=>apply({mode:$('ovMode').value})
  $('ovPosition').onchange=()=>apply({position:$('ovPosition').value})
  $('ovDisplay').onchange=()=>apply({display:$('ovDisplay').value ? Number($('ovDisplay').value) : null})
  $('ovOpacity').oninput=()=>apply({opacity:Number($('ovOpacity').value)})
  for(const [id,name] of [['ovCompact','compact'],['ovToasts','toasts'],['ovHideText','hideText'],['ovSelf','self']]) $(id).onchange=()=>apply({[name]:$(id).checked})
  $('ovEdit').onclick=()=>request('edit',!status.editing)

  // Hotkey: the next key with Ctrl, Alt or Super (Shift optional). Esc cancels.
  function stopRebind(){
    rebinding=false
    $('ovHotkey').setAttribute('aria-pressed','false')
    form()
  }
  $('ovHotkey').onclick=()=>{
    if(rebinding) return stopRebind()
    rebinding=true
    $('ovHotkey').setAttribute('aria-pressed','true')
    $('ovHotkey').textContent='Press keys… (Esc cancels)'
    $('ovHotkeyState').textContent='Hold Ctrl, Alt or Super (and optionally Shift), then press a letter, digit or F-key.'
    $('ovHotkeyState').classList.remove('error')
  }
  $('settings').addEventListener('keydown',e=>{
    if(!rebinding) return
    e.preventDefault(); e.stopPropagation()
    if(e.key==='Escape') return void setTimeout(stopRebind)
    if(['Control','Shift','Alt','Meta','OS','AltGraph'].includes(e.key) || e.repeat) return
    const key=/^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (/^F(?:[1-9]|1\d|2[0-4])$/.test(e.code) ? e.code : null)
    const parts=[e.ctrlKey && 'CommandOrControl',e.altKey && 'Alt',e.shiftKey && 'Shift',e.metaKey && 'Super'].filter(Boolean)
    const accelerator=key && overlayHotkey([...parts,key].join('+'))
    if(!accelerator){
      $('ovHotkeyState').textContent='Use Ctrl, Alt or Super with a letter, digit or F-key. Esc cancels.'
      return
    }
    const bind=bindFromEvent(e)
    void hotkeys.conflict(bind,{action:'overlay'}).then(taken=>{
      if(!rebinding) return
      if(taken) return void ($('ovHotkeyState').textContent=`${hotkeys.conflictText(bind,taken)} Press other keys, or Esc to cancel.`)
      rebinding=false
      $('ovHotkey').setAttribute('aria-pressed','false')
      void apply({hotkey:accelerator})
    })
  },true)
  $('settings').addEventListener('cancel',e=>{ if(rebinding) e.preventDefault() })
  $('settings').addEventListener('close',()=>{ if(rebinding) stopRebind() })
  // Display list is read when Voice settings opens (the #prefs handler).
  $('prefs').addEventListener('click',()=>request('displays'))
  api.overlayEvents(receive)
  form()
  void request('config',overlayPrefs.get())

  return {
    // Voice activity edge for a member id (true on the first frame, false after silence).
    talk(id,on){
      if(on===talking.has(id)) return
      if(on) talking.add(id); else talking.delete(id)
      feed()
    },
    // Roster change: the session state and who is live in your channel.
    update(next,liveIds){
      state=next
      live.clear()
      for(const id of liveIds) live.add(id)
      feed()
    },
    // Chat toasts can show now, and whether they may carry the message text.
    get toasts(){ return status.open && !!state && overlayPrefs.get().toasts },
    get text(){ return !overlayPrefs.get().hideText },
    // One alert, already decided (ui/notify.js): {kind, author, text}. What
    // Streamer Mode hides is not in it: kind 'private' has neither.
    toast({kind,author='',text=''}){
      if(status.open && state) api.overlayFeed('toast',{kind,author,text})
    },
    reset(){
      state=null; sent=''
      talking.clear(); live.clear()
    }
  }
}
