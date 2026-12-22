// Settings → Keybinds (On Air): every key that works while another app or
// game has focus, in one place under one "Global keys" switch.
//   - Talking (push to talk, push to whisper) and Clips and sounds (Clip
//     That, Stop all sounds): the hold-key engine, ui/hotkeys.js +
//     hotkeys.mjs (soundstage.keybinds.v1). Keys or Mouse 3/4/5.
//   - Your voice state (Toggle mute / deafen / Away): Electron global
//     shortcuts in tray-hotkeys.mjs (soundstage.desktop.v1, ui/tray-hotkeys.js).
//     Ctrl/Alt/Win with a key, or an F-key; no mouse buttons.
//   - Whisper sets: a hold key per named set of the server you are on. The
//     rows are drawn by ui/whisper-sets-ui.js with keyRow() below, so they
//     record, refuse and test like every other row; the key itself is saved
//     with its set (ui/whisper-sets.js).
//   - Sound keys: the keys on sounds and deck squares, with their own switch.
//     They are saved in the deck (deck.mjs), so the same key shows here and
//     in Soundboard. Neither switch wakes the other's keys.
//   - Wayland: the desktop's own shortcut dialog, its trigger names, the
//     keyboard-only note and the XWayland mouse option.
// The master writes both stores' flags. Older profiles where only one was on
// show the switch on; rows of the store that was off keep their keys and say
// so until that store is turned on (Change on the row, or the master).
// While a row records, the hook worker and the global shortcuts are paused,
// so the pressed key reaches this page and nothing stays held. Main says who
// already has a key (hotkeys.mjs conflictOf). Nothing is stored until the
// user changes something. Built from DOM nodes only.
import {hotkeys,bindFromEvent,recordingAction} from './hotkeys.js'
import {ptt,keyName} from './diagnostics.js'
import {desktopPrefs,accelLabel,acceleratorFromEvent,canonical,globalHotkey} from './tray-hotkeys.js'
import {icon} from './icons.js'
import {createPort} from './deck/port.js'

const $=id=>document.getElementById(id)
function h(tag,attrs={},...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(attrs)){
    if(v===null || v===undefined || v===false) continue
    if(k==='class') n.className=v
    else if(k==='text') n.textContent=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  n.append(...kids.filter(k=>k!==null && k!==undefined && k!==false))
  return n
}
const svg=(name,cls='ic')=>{ const s=icon(name); s.setAttribute('class','icon '+cls); return s }

// kind 'hold' / 'press': the hold-key engine; 'acc': a desktop accelerator.
const GROUPS=[
  {id:'talk',name:'Talking',rows:[
    {action:'ptt',name:'Push to talk',kind:'hold',detail:'Hold to talk.'},
    {action:'ptw',name:'Push to whisper',kind:'hold',detail:'Hold to whisper to your list.'}]},
  {id:'voice',name:'Your voice state',rows:[
    {action:'mute',name:'Toggle mute',kind:'acc',detail:'Mutes or unmutes your microphone.'},
    {action:'deafen',name:'Toggle deafen',kind:'acc',detail:'Stops all sound coming in and mutes you.'},
    {action:'away',name:'Toggle Away',kind:'acc',detail:'Sets or clears Away. Auto-Away is in Behavior.'}]},
  {id:'clips',name:'Clips and sounds',rows:[
    {action:'clip',name:'Clip That',kind:'press',detail:'Saves a clip while Clip That is on.'},
    {action:'sbStop',name:'Stop all sounds',kind:'press',detail:'Stops every soundboard sound.'}]},
  {id:'rec',name:'Recording',rows:[
    {action:'recToggle',name:'Start or stop recording',kind:'press',detail:'Starts right away with your choices in Recording, or stops and saves.'},
    {action:'recPause',name:'Pause or resume recording',kind:'press',detail:'Nothing is saved while paused.'}]},
]
const ROWS=GROUPS.flatMap(g=>g.rows)
const NAMES={ptt:'Push to talk',ptw:'Push to whisper',clip:'Clip That',sbStop:'Stop all sounds',mute:'Toggle mute',deafen:'Toggle deafen',away:'Toggle Away',recToggle:'Start or stop recording',recPause:'Pause or resume recording'}
const nameOf=a=>NAMES[a] ?? (/^ws\d$/.test(a)?hotkeys.whisperSetName(a):a)
const ACC_ACTIONS=['mute','deafen','away']
const FAMILY={ControlLeft:'ctrl',ControlRight:'ctrl',AltLeft:'alt',AltRight:'alt',ShiftLeft:'shift',ShiftRight:'shift',MetaLeft:'meta',MetaRight:'meta'}
const combo=b=>!b?'':b.type==='mouse'?'m'+b.button:[...b.mods,b.code].join('+')
const isWindows=/Windows/.test(navigator.userAgent)
const MODIFIER_CODES=new Set(Object.keys(FAMILY))

// ---------- recorder input (registered at import, ahead of app.js) ----------
// While a row records, every key and Mouse 3/4/5 goes to it: the window's
// own push-to-talk, menus and Escape-to-close never see them.
let rec=null, recordedAt=-Infinity, onKey=null, onButton=null, onCancel=null
addEventListener('keydown',e=>{
  if(!rec) return
  e.preventDefault(); e.stopImmediatePropagation()
  if(e.repeat || e.isComposing) return
  onKey?.(e)
},true)
addEventListener('keyup',e=>{
  if(rec){ e.preventDefault(); e.stopImmediatePropagation(); onKey?.(e); return }
  // A released Alt must not open the window menu right after recording.
  if(performance.now()-recordedAt<1500){ e.preventDefault(); e.stopImmediatePropagation() }
},true)
addEventListener('mousedown',e=>{ if(rec) onButton?.(e) },true)
// Back/forward buttons: no history navigation while or right after recording.
for(const type of ['mouseup','auxclick']) addEventListener(type,e=>{
  if((rec || performance.now()-recordedAt<1500) && e.button>=1){ e.preventDefault(); e.stopImmediatePropagation() }
},true)
addEventListener('contextmenu',e=>{ if(rec){ e.preventDefault(); e.stopImmediatePropagation() } },true)
addEventListener('blur',()=>{ if(rec) onCancel?.('Stopped listening: Soundstage lost focus.') })

export function mountKeybinds({whisperKey=()=>null,desktop=null,port=createPort({call:(op,arg)=>window.stage.deck(op,arg),listen:fn=>window.stage.deckEvents(fn)})}={}){
  const tab=$('settingsTabKeybinds'), pane=$('settingsKeybinds'), slot=$('settingsSlotKeybinds')
  if(!tab || !pane || !slot || slot.dataset.mounted) return null
  slot.dataset.mounted='1'
  tab.hidden=false
  pane.querySelector('.settingsPageHead')?.append(h('p',{text:'Keys that work while another app or game has focus. Your in-app push-to-talk key stays in Voice and audio.'}))
  // The Voice and audio pane still said system-wide push to talk was missing.
  const scope=$('pttScope')
  if(scope){
    const go=h('button',{type:'button',class:'hk-inline',id:'pttScopeKeybinds',text:'Keybinds'})
    go.onclick=()=>tab.click()
    scope.replaceChildren('Works while Soundstage is focused. To talk from other apps and games, set a global key in ',h('span',{class:'hk-nowrap'},go,'.'))
  }

  // ---------- master ----------
  const masterSwitch=h('button',{type:'button',role:'switch',class:'oa-switch',id:'hkGlobal','aria-checked':'false','aria-labelledby':'hkGlobalName','aria-describedby':'hkGlobalHint hkReadout'})
  const readout=h('p',{class:'hk-readout',id:'hkReadout',role:'status'})
  const master=h('div',{class:'hk-master'},
    svg('keyboard'),
    h('div',{class:'hk-mtext'},h('b',{id:'hkGlobalName',text:'Global keys'}),
      h('span',{class:'hk-sub',id:'hkGlobalHint',text:'Push to talk, whisper, mute, deafen, Away, Clip That, Stop all sounds and recording while another app or game has focus. Off until you turn it on.'}),readout),
    masterSwitch)

  // ---------- Wayland ----------
  const setupBtn=h('button',{type:'button',class:'oa-btn',id:'hkPortalSetup',text:'Set up desktop shortcuts…'})
  const setupState=h('p',{class:'hk-msg',id:'hkPortalState',role:'status'})
  const triggerHead=h('p',{class:'hk-sub hk-thead',id:'hkTriggersHead',text:'Shortcuts your desktop confirmed'})
  const triggerList=h('ul',{class:'hk-triggers',id:'hkTriggers','aria-labelledby':'hkTriggersHead'})
  const toggleNote=h('div',{class:'oa-note',id:'hkToggleNote',hidden:true},svg('circle-alert'),h('span',{text:'Your desktop sends no key release, so push to talk and whisper switch on with one press and off with the next.'}))
  const xwSwitch=h('button',{type:'button',role:'switch',class:'oa-switch',id:'hkXwayland','aria-checked':'false','aria-labelledby':'hkXwName','aria-describedby':'hkXwHint'})
  const wayland=h('section',{class:'hk-section hk-wayland',id:'hkWayland','aria-labelledby':'hkWlHead',hidden:true},
    h('h4',{class:'hk-h',id:'hkWlHead',text:'Wayland desktop shortcuts'}),
    h('div',{class:'oa-note'},svg('circle-alert'),h('span',{text:'Wayland shortcuts are keyboard only. Mouse buttons need XWayland and work only while an X11 app has focus.'})),
    h('div',{class:'hk-setup'},setupBtn,setupState),
    h('div',{class:'hk-tlist'},triggerHead,triggerList),toggleNote,
    h('div',{class:'hk-toggle'},xwSwitch,h('div',{class:'hk-mtext'},h('span',{id:'hkXwName',class:'hk-tname',text:'Allow XWayland mouse buttons'}),
      h('span',{id:'hkXwHint',class:'hk-sub',text:'Also listen in X11 and Proton games, so Mouse 3, 4 and 5 work while one of them has focus.'}))))

  // ---------- action rows, in three groups ----------
  const rows={}
  // Rows of ui/whisper-sets-ui.js (keyRow below).
  const setRows=new Set()
  function build(r,id='hkRow-'+r.action){
    const record=h('button',{type:'button',class:'oa-btn oa-btn--sm hk-record','aria-pressed':'false','aria-describedby':id+'-msg',text:'Record'})
    const clear=h('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',text:'Clear'})
    const test=h('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',text:'Test'})
    const key=h('span',{class:'hk-key',id:id+'-key'})
    const detail=h('span',{class:'hk-sub'})
    const msg=h('p',{class:'hk-msg',id:id+'-msg',role:'status'}), title=h('b',{id:id+'-name',text:r.name})
    const row=h('div',{class:'hk-row',role:'listitem',id,'data-action':r.action},
      h('div',{class:'hk-what'},title,detail),
      key,h('div',{class:'hk-acts',role:'group','aria-labelledby':id+'-name'},record,clear,test),msg)
    record.setAttribute('aria-label',`Record a ${r.kind==='set'?'key':'global key'} for ${r.name}`)
    clear.setAttribute('aria-label',`Clear the ${r.kind==='set'?'key':'global key'} for ${r.name}`)
    test.setAttribute('aria-label',`Test the ${r.kind==='set'?'key':'global key'} for ${r.name}`)
    return {...r,row,title,record,clear,test,key,detail,msg,note:null,testing:false}
  }
  const sections=GROUPS.map(g=>{
    const table=h('div',{class:'hk-table',role:'list','aria-labelledby':'hkGroup-'+g.id})
    for(const r of g.rows){
      rows[r.action]=build(r)
      table.append(rows[r.action].row)
    }
    return h('section',{class:'hk-section hk-group',id:'hkGroup-'+g.id+'-sect','aria-labelledby':'hkGroup-'+g.id},h('h4',{class:'hk-h',id:'hkGroup-'+g.id,text:g.name}),table)
  })
  // ---------- sound keys ----------
  const soundSwitch=h('button',{type:'button',role:'switch',class:'oa-switch',id:'hkSoundKeys','aria-checked':'false','aria-labelledby':'hkGroup-sounds','aria-describedby':'hkSoundHint hkSoundState'})
  const soundState=h('p',{class:'hk-msg',id:'hkSoundState',role:'status'})
  const soundTable=h('div',{class:'hk-table',id:'hkSoundRows',role:'list','aria-labelledby':'hkGroup-sounds'})
  // Rows by id: 'open', a sound's id or a square's id.
  const soundRows=new Map()
  sections.splice(GROUPS.findIndex(g=>g.id==='clips')+1,0,h('section',{class:'hk-section hk-group',id:'hkGroup-sounds-sect','aria-labelledby':'hkGroup-sounds'},
    h('div',{class:'hk-shead'},h('h4',{class:'hk-h',id:'hkGroup-sounds',text:'Sound keys'}),soundSwitch),
    h('div',{class:'hk-sub',id:'hkSoundHint',text:'Keys you gave to sounds. They work in other apps and games.'}),soundState,soundTable))
  const notes=h('div',{class:'hk-notes',id:'hkNotes'})
  slot.replaceChildren(master,wayland,...sections,notes)

  // ---------- rendering ----------
  const prefs=()=>hotkeys.prefs
  const status=()=>hotkeys.status
  const dprefs=()=>desktopPrefs.get()
  // One switch over both stores: on when either is on.
  const masterOn=()=>prefs().global || dprefs().globalHotkeys
  const all=()=>[...Object.values(rows),...setRows,...soundRows.values()]
  const storeOn=r=>r.kind==='acc' ? dprefs().globalHotkeys : prefs().global
  const bindOf=r=>r.kind==='set' ? r.bind() : r.kind==='acc' ? dprefs().hotkeys[r.action] || '' : prefs().binds[r.action]?.global ?? null
  const labelOf=r=>{ const b=bindOf(r); return !b ? '' : r.kind==='acc' ? accelLabel(b) : hotkeys.label(b) }
  function chips(node,label){
    if(!label){ node.replaceChildren(h('span',{class:'hk-unset',text:'Not set'})); return }
    node.replaceChildren(...label.split('+').map(part=>h('kbd',{class:'oa-kbd',text:part})))
  }
  function line(node,kind,text,acts=[]){
    // kind: 'ok' | 'err' | 'hint' | ''; acts: [[label, fn]]
    node.style.alignItems=acts.length?'center':''
    node.className='hk-msg'+(kind?' '+({ok:'oa-ok',err:'oa-err',hint:'oa-hint'}[kind]):'')
    if(!text){ node.replaceChildren(); return }
    node.replaceChildren(...(kind==='ok'?[svg('circle-check')]:kind==='err'?[svg('circle-alert')]:[]),h('span',{text}),...acts.map(([label,fn])=>{
      const b=h('button',{type:'button',class:'oa-btn oa-btn--sm',text:label}); b.onclick=fn; return b }))
  }
  // Only voice-state keys (desktop store) are in use: say what they do.
  function voiceOnly(){
    const n=dprefs().globalHotkeys ? desktop?.view?.shortcuts ?? 0 : 0
    if(n) return ['ok',`Active: ${n} voice-state key${n===1?'':'s'} system-wide.`]
    return ACC_ACTIONS.some(a=>dprefs().hotkeys[a]) ? ['hint','Ready. Your voice-state keys work while you are connected.'] : ['hint','On. Set a key below.']
  }
  function readoutText(p,s){
    if(!s) return ['hint','Checking…']
    if(!masterOn()) return s.backend==='none' ? ['err','Not available on this system. In-app keys keep working.'] : ['hint','Off. Only in-app keys work.']
    if(!p.global) return voiceOnly()
    if(s.backend==='none') return ['err','Not available on this system. In-app keys keep working.']
    const binds=Object.values(s.binds ?? {})
    if(s.wayland){
      const pt=s.portal ?? {}
      if(pt.state==='error') return ['err',pt.error || 'Your desktop’s shortcut portal stopped.']
      if(pt.state==='open' && !pt.needsSetup && s.live) return ['ok','Active: your desktop confirmed the shortcuts (Wayland portal).']
      if(binds.some(b=>b.state==='paused')) return ['hint','Paused while you record a key.']
      if(pt.state==='open' && pt.needsSetup) return ['err','Waiting for you: select “Set up desktop shortcuts…” below.']
      if(binds.some(b=>b.state==='active')) return ['ok','Active: XWayland input hook (mouse buttons in X11 apps).']
      if(!binds.length) return voiceOnly()
      return ['hint','Ready. Your desktop’s shortcut session starts when you connect to a server.']
    }
    const failed=binds.find(b=>b.state==='error' && /^Global keys/.test(b.error ?? ''))
    if(failed) return ['err',failed.error]
    if(s.live) return ['ok',isWindows?'Active: Windows keyboard and mouse hook running.':'Active: X11 keyboard and mouse hook running.']
    if(binds.some(b=>b.state==='paused')) return ['hint','Paused while you record a key. The input hook is stopped.']
    if(!binds.length) return voiceOnly()
    if(binds.every(b=>b.state==='error')) return ['err','None of your keys can be used yet. See the rows below.']
    return ['hint','Ready. The input hook starts when you connect to a server.']
  }
  const STATE_TEXT={off:'Turn on Global keys to use it.',waiting:'Works once you are connected to a server.',paused:'Paused while you record a key.',unsupported:'Not available on this system.'}
  const STORE_OFF='Off. Select Change to use this key again.'
  function renderRow(r,p,s){
    const bind=bindOf(r)
    const view=r.kind==='acc' ? desktop?.view?.hotkeys?.[r.action] : s?.binds?.[r.action]
    const recording=rec?.row===r
    // Stop all sounds also works with Sound keys.
    const stop=r.action==='sbStop', on=masterOn() || (stop && !!s?.deck?.on), live=on && (storeOn(r) || (stop && !!s?.deck?.on))
    r.record.setAttribute('aria-pressed',String(recording))
    r.record.classList.toggle('oa-btn--primary',recording)
    r.record.textContent=recording?'Listening…':bind?'Change':'Record'
    r.clear.disabled=!bind || recording
    // A set's key always works in this window, so it can always be tested.
    r.test.disabled=!bind || (r.kind==='set' ? !r.saved() : !live) || recording || r.testing
    r.test.title=!bind?'Set a key first.':r.kind==='set'?'':!on?'Turn on Global keys first.':!live?'Select Change to use this key again.':''
    if(recording) r.key.replaceChildren(h('span',{class:'hk-listen',text:rec.pending?hotkeys.label({type:'key',code:rec.pending,mods:[]})+'…':r.kind==='acc'?'Press a key combination':'Press a key or Mouse 3, 4, 5'}))
    else chips(r.key,labelOf(r))
    const inApp=r.action==='ptt'?ptt.label:r.action==='ptw'&&whisperKey()?keyName(whisperKey()):''
    if(r.kind==='set') r.detail.textContent=r.text()+(view?.trigger?` Desktop: ${view.trigger}.`:'')
    else r.detail.textContent=r.detail0+(inApp?` In app: ${inApp}.`:'')+(r.kind!=='acc' && view?.trigger?` Desktop: ${view.trigger}.`:'')
    if(recording || r.testing) return
    if(bind && recordingAction(r.action) && view?.conflict){
      r.test.disabled=true
      r.test.title='Change this key first.'
      return line(r.msg,'err',`${hotkeys.label(bind)} conflicts with another shortcut. Choose a different key.`)
    }
    if(r.note) return
    if(r.kind==='set') return line(r.msg,...setState(r,bind,view,on))
    if(!bind) return line(r.msg,'','')
    if(!live && recordingAction(r.action)) return line(r.msg,'hint','Works while Soundstage has focus. Turn on Global keys to use it in games.')
    if(stop && !live) return line(r.msg,'hint','Turn on Sound keys or Global keys to use it.')
    if(!on) return line(r.msg,'hint',STATE_TEXT.off)
    if(!live) return line(r.msg,'hint',STORE_OFF)
    if(!view) return line(r.msg,'hint','')
    if(r.kind==='acc'){
      if(view.state==='active') return line(r.msg,'ok','Active system-wide.')
      if(view.state==='error') return line(r.msg,'err',view.error)
      return line(r.msg,'hint',STATE_TEXT[view.state] ?? '')
    }
    // One left out: asking again would ask about every key, push to talk too.
    if(view.state==='refused' && masterOn() && !s.portal?.needsSetup) return line(r.msg,'err','Your desktop has no key for this. Set one in its shortcut settings.')
    if(view.state==='refused') return line(r.msg,'err',`Your desktop didn’t accept ${labelOf(r)}.`,[['Try again',()=>void hotkeys.retry()]])
    if(view.state==='error') return line(r.msg,'err',errorText(view))
    if(view.state==='active') return line(r.msg,'ok','Active'+(view.note?'. '+view.note:'.'))
    line(r.msg,'hint',(STATE_TEXT[view.state] ?? '')+(view.note?' '+view.note:''))
  }
  // The engine names the XWayland option by its older label, and a set by its slot.
  const errorText=view=>/^Mouse buttons need/.test(view.error ?? '') ? 'On Wayland, mouse buttons need “Allow XWayland mouse buttons” above.' : (view.error ?? '').replace(/Whisper set (\d)/,(_,n)=>hotkeys.whisperSetName('ws'+n))
  // A whisper set's key: in this window always, elsewhere through the engine.
  function setState(r,bind,view,on){
    if(!bind) return ['hint','No key yet. Record the key you hold to whisper to this set.']
    const problem=r.problem()
    if(problem) return ['err',problem]
    if(!r.saved()) return ['','']
    if(!on || !prefs().global) return ['hint','Works while Soundstage has focus. Turn on Global keys to use it in games.']
    if(!view) return ['hint','']
    // Wayland: the desktop asked for its keys before this set existed.
    if(status()?.wayland && bind.type==='key' && (view.state==='refused' || view.state==='active' && !view.trigger)) return ['hint',`Works while Soundstage has focus. For other apps, give “Whisper set ${r.action.slice(2)}” a key in your desktop’s shortcut settings.`]
    if(view.state==='error') return ['err',`Works only while Soundstage has focus. ${errorText(view)}`]
    if(view.state==='active') return ['ok','Active'+(view.note?'. '+view.note:'.')]
    return ['hint',STATE_TEXT[view.state] ?? '']
  }
  for(const r of Object.values(rows)) r.detail0=r.detail0 ?? ROWS.find(x=>x.action===r.action).detail
  function render(){
    const p=prefs(), s=status()
    masterSwitch.setAttribute('aria-checked',String(masterOn()))
    line(readout,...readoutText(p,s))
    readout.classList.add('hk-readout')
    const wl=!!s?.wayland
    wayland.hidden=!wl
    if(wl){
      const pt=s.portal ?? {}
      xwSwitch.setAttribute('aria-checked',String(p.xwaylandMouse))
      setupBtn.disabled=!masterOn()
      setupBtn.title=masterOn()?'':'Turn on Global keys first.'
      if(!setupState.dataset.sticky){
        if(!masterOn()) line(setupState,'hint','Turn on Global keys first.')
        else if(pt.state==='open' && !pt.needsSetup) line(setupState,'ok','Confirmed by your desktop.')
        else if(pt.state==='error') line(setupState,'err',pt.error)
        else if(pt.needsSetup) line(setupState,'hint','Your desktop shows its own dialog once. Soundstage remembers your answer.')
        else line(setupState,'hint',p.portalSetup?'Set up before. Your desktop binds them again when you connect.':'Connect to a server, then set them up once.')
      }
      const triggers=Object.entries(pt.triggers ?? {}).filter(([,t])=>t)
      triggerList.parentElement.hidden=!triggers.length
      triggerList.replaceChildren(...triggers.map(([id,t])=>h('li',{},h('span',{text:nameOf(id)}),h('kbd',{class:'oa-kbd',text:t}))))
      toggleNote.hidden=!pt.toggle
    }
    for(const r of [...Object.values(rows),...setRows]) renderRow(r,p,s)
    renderSounds()
    const extra=(s?.notes ?? []).filter(n=>!/^On Wayland/.test(n))
    notes.replaceChildren(...extra.map(n=>h('div',{class:'oa-note'},svg('circle-alert'),h('span',{text:n}))))
  }

  // What has a key in the deck: the opening key, sounds by name, then squares
  // with a key of their own (main knows what those are called).
  function deckKeys(){
    const {deck,lib}=port.state, names=status()?.deck?.squares ?? {}
    if(!deck) return []
    const byName=(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true})
    return [...(deck.popup?.key?[{id:'open',who:{open:true},name:'Open the deck over games',bind:deck.popup.key}]:[]),
      ...Object.entries(deck.sounds ?? {}).filter(([,v])=>v.key).map(([id,v])=>({id,who:{sound:id},name:lib?.[id]?.name ?? 'Sound',bind:v.key})).sort(byName),
      ...(deck.tabs ?? []).flatMap(t=>t.pads).filter(p=>p.key).map(p=>({id:p.id,who:{pad:p.id},name:names[p.id] ?? 'Control',bind:p.key})).sort(byName)]
  }
  const saveDeckKey=(r,bind,take=false)=>r.who.open ? port.do('popup',{key:bind}) : port.do('key',{...r.who,bind,...(take?{take:true}:{})})
  function renderSounds(){
    if(pane.hidden) return
    const list=deckKeys(), on=port.state.deck?.soundKeys===true, state=status()?.deck
    soundSwitch.setAttribute('aria-checked',String(on))
    soundSwitch.disabled=!port.state.deck
    if(!soundState.dataset.sticky) line(soundState,...(!on ? ['','']
      : list.every(k=>k.id==='open') ? ['hint','No sound has a key yet. Click a sound in Soundboard, then press a key.']
        : state?.state==='active' ? ['ok','Active in other apps and games.'] : state?.state==='error' ? ['err',state.error]
          : state?.state==='unsupported' ? ['err',STATE_TEXT.unsupported] : state?.state==='paused' ? ['hint',STATE_TEXT.paused] : ['hint','Works once you’re in a server.']))
    const focus=document.activeElement, gone=[...soundRows].filter(([id])=>!list.some(k=>k.id===id))
    for(const [id,r] of gone){ if(rec?.row===r) stopRec(); if(r.row.contains(focus)) soundSwitch.focus(); r.row.remove(); soundRows.delete(id) }
    list.forEach((k,i)=>{
      let r=soundRows.get(k.id)
      if(!r){
        r=build({action:k.id,name:k.name,kind:'sound'},'hkRow-'+k.id)
        // No Test for a sound: its place stays, so the keys line up with the other groups.
        r.test.disabled=true; r.test.style.visibility='hidden'
        r.detail.remove(); wire(r); soundRows.set(k.id,r)
      }
      Object.assign(r,k)
      if(r.title.textContent!==k.name) r.title.textContent=k.name
      if(soundTable.children[i]!==r.row) soundTable.insertBefore(r.row,soundTable.children[i] ?? null)
      renderSound(r)
    })
    if(focus!==document.activeElement && soundTable.contains(focus)) focus.focus()
  }
  function renderSound(r){
    const recording=rec?.row===r, label=hotkeys.label(r.bind)
    r.record.setAttribute('aria-pressed',String(recording))
    r.record.classList.toggle('oa-btn--primary',recording)
    r.record.textContent=recording?'Listening…':'Change'
    r.record.setAttribute('aria-label',`Change the key for ${r.name}`)
    r.clear.setAttribute('aria-label',`Clear the key for ${r.name}`)
    r.clear.disabled=recording
    if(recording) r.key.replaceChildren(h('span',{class:'hk-listen',text:rec.pending?hotkeys.label({type:'key',code:rec.pending,mods:[]})+'…':status()?.wayland?'Press any key':'Press any key or Mouse 3, 4, 5'}))
    else if(r.shown!==label || !r.key.querySelector('kbd')) chips(r.key,label)
    r.shown=recording?'':label
    if(recording || r.note) return
    // One line for the whole group says that the keys work; a row speaks up
    // only when its own key differs.
    const own=hotkeys.deckState(r.id), on=r.who.open || port.state.deck.soundKeys
    if(on && own.state==='refused') return line(r.msg,'err',`Your desktop didn’t accept ${label}.`,[['Try again',()=>void hotkeys.retry()]])
    if(on && own.state==='confirm') return line(r.msg,'hint','Waiting for you to confirm it on your desktop.')
    if(on && own.state==='error' && own.error && own.error!==status()?.deck?.error) return line(r.msg,'err',own.error)
    line(r.msg,'hint',hotkeys.typingNote(r.bind,r.who.sound?'plays this':'does this'))
  }

  // ---------- recording ----------
  // A sentence that stays for a few seconds, then the row's own state again.
  function say(r,kind,text,ms=6000){
    r.note=null; render()
    if(!text) return
    r.note=text; line(r.msg,kind,text)
    setTimeout(()=>{ if(r.note===text){ r.note=null; render() } },ms)
  }
  function stopRec(text='',kind='hint'){
    const r=rec?.row
    rec=null; onKey=onButton=onCancel=null
    hotkeys.recording(false)
    desktop?.recording(false)
    if(r) say(r,kind,text)
  }
  function startRec(r){
    if(rec) stopRec()
    const action=r.action
    for(const t of all()) t.note=null
    rec={row:r,action,pending:null}
    hotkeys.recording(true)
    desktop?.recording(true)
    onCancel=text=>stopRec(text)
    if(r.kind==='acc'){
      onKey=e=>{
        if(e.type==='keyup') return
        if(e.code==='Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return stopRec('Cancelled. Nothing changed.')
        if(['Control','Shift','Alt','Meta','OS','AltGraph'].includes(e.key)) return
        void commitAcc(bindFromEvent(e),acceleratorFromEvent(e).accelerator)
      }
      onButton=e=>{
        if(e.button===0){ if(!r.record.contains(e.target)) stopRec('Cancelled. Nothing changed.'); return }
        e.preventDefault(); e.stopImmediatePropagation()
        refuse('Mouse buttons can’t be used for this key. Press a key combination, or Esc to cancel.')
      }
      render()
      line(r.msg,'hint',`Hold Ctrl, Alt or ${isWindows?'Win':'Super'} (Shift optional) and press a letter, digit or F-key, or press an F-key (F1–F24).`)
      return
    }
    onKey=e=>{
      if(e.type==='keyup'){
        // A modifier pressed and released alone is the bind (e.g. Right Ctrl).
        if(rec.pending && e.code===rec.pending) commit({type:'key',code:e.code,mods:[]})
        return
      }
      if(e.code==='Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return stopRec('Cancelled. Nothing changed.')
      if(MODIFIER_CODES.has(e.code)){ if(!rec.pending){ rec.pending=e.code; render() } return }
      const bind=bindFromEvent(e)
      if(!bind) return refuse('That key can’t be used. Press another key, or Esc to cancel.')
      commit(bind)
    }
    onButton=e=>{
      if(e.button===0){
        // A click elsewhere ends recording; on Record itself, its click handler does.
        // The refusal's own buttons, such as Move it here, still work.
        if(!r.record.contains(e.target) && !e.target.closest?.('button')?.closest('.hk-msg')) stopRec('Cancelled. Nothing changed.')
        return
      }
      e.preventDefault(); e.stopImmediatePropagation()
      if(e.button===2) return refuse('Left and right mouse buttons can’t be used. Press a key or Mouse 3, 4 or 5, or Esc to cancel.')
      const bind=bindFromEvent(e)
      if(bind) commit(bind)
    }
    render()
    line(r.msg,'hint',r.kind==='sound' && status()?.wayland ? 'Esc cancels.' : 'Press a key, a key with Ctrl, Alt, Shift or Super, or Mouse 3, 4 or 5. Esc cancels.')
  }
  function refuse(text,acts=[]){
    const r=rec.row
    rec.pending=null
    render()
    line(r.msg,'err',text,acts)
  }
  // Main's answer about this key, while this same recorder is still open.
  // undefined: another key or Esc came first.
  async function ask(bind,who){
    const mine=rec, turn=mine.turn=(mine.turn ?? 0)+1
    const taken=await hotkeys.conflict(bind,who)
    if(rec!==mine || mine.turn!==turn) return
    const why=taken?.kind==='waylandMouse' && who.action ? 'On Wayland, mouse buttons need “Allow XWayland mouse buttons” above.' : hotkeys.conflictText(bind,taken)
    if(taken) refuse(`${why} Press another key, or Esc to cancel.`,
      taken.kind==='sound' && mine.row.who?.sound ? [['Move it here',()=>{ if(rec===mine) void keepDeckKey(mine.row,bind,true) }]] : [])
    return taken
  }
  async function keepDeckKey(row,bind,take=false){
    recordedAt=performance.now()
    stopRec()
    const out=await saveDeckKey(row,bind,take)
    // A key that also types: the row itself says so.
    const typed=!out?.error && hotkeys.typingNote(bind)
    // Someone else took it in between: say who.
    if(typed) say(row,'','')
    else say(row,out?.error?'err':'ok',out?.error ? hotkeys.conflictText(bind,out.conflict) || out.error
      : row.who.sound ? `${hotkeys.label(bind)} now plays ${row.name}.` : `${row.name} is now ${hotkeys.label(bind)}.`)
    row.record.focus()
  }
  async function commit(raw){
    const {action,row}=rec
    // A modifier key carries its own flag in the event: not a combination.
    const bind=raw.type==='key'?{type:'key',code:raw.code,mods:raw.mods.filter(m=>m!==FAMILY[raw.code])}:raw
    if(await ask(bind,row.who ?? {action})!==null) return
    if(row.kind==='sound') return combo(bind)===combo(row.bind) ? stopRec(`Still ${hotkeys.label(bind)}.`,'ok') : keepDeckKey(row,bind)
    recordedAt=performance.now()
    if(row.kind==='set'){
      stopRec(); row.record.focus()
      await row.save(bind)
      return render()
    }
    const same=combo(bind)===combo(prefs().binds[action]?.global)
    // Save first (main handles requests in order), then resume the hook.
    // With Global keys on, a Change also turns this store on (migration).
    const saved=same && (prefs().global || !masterOn())?null:hotkeys.set({binds:{[action]:bind},...(masterOn()?{global:true}:{})})
    stopRec(same?`Still ${hotkeys.label(bind)}.`:`${nameOf(action)} is now ${hotkeys.label(bind)}.`,'ok')
    row.record.focus()
    await saved
    render()
  }
  async function commitAcc(bind,acc){
    const {action}=rec
    if(!bind) return refuse('That key can’t be used. Press another key, or Esc to cancel.')
    if(await ask(bind,{action})!==null) return
    if(!globalHotkey(acc)) return refuse('Use an F-key, or add Ctrl or Alt. Press another key, or Esc to cancel.')
    recordedAt=performance.now()
    const same=canonical(dprefs().hotkeys[action])===canonical(acc)
    const saved=desktop?.apply({hotkeys:{[action]:acc},...(masterOn()?{globalHotkeys:true}:{})})
    stopRec(same?`Still ${accelLabel(acc)}.`:`${nameOf(action)} is now ${accelLabel(acc)}.`,'ok')
    rows[action].record.focus()
    await saved
    render()
  }

  // ---------- wiring ----------
  // Older row notes (a test result, "Cleared.") no longer describe the new state.
  masterSwitch.onclick=async()=>{
    if(rec) stopRec()
    for(const r of all()) r.note=null
    const next=!masterOn()
    await Promise.all([hotkeys.set({global:next}),desktop?.apply({globalHotkeys:next})])
    render()
    // Wayland, first time: the desktop's own dialog for the shortcuts.
    if(next && hotkeys.status?.wayland && !prefs().portalSetup && navigator.userActivation.isActive) void hotkeys.setupPortal()
  }
  soundSwitch.onclick=async()=>{
    if(rec) stopRec()
    const out=await port.do('soundKeys',{on:port.state.deck?.soundKeys!==true})
    if(!out?.error) return
    soundState.dataset.sticky='1'; line(soundState,'err',out.error)
    setTimeout(()=>{ delete soundState.dataset.sticky; render() },6000)
  }
  xwSwitch.onclick=async()=>{ await hotkeys.set({xwaylandMouse:!prefs().xwaylandMouse}); render() }
  setupBtn.onclick=async()=>{
    setupBtn.disabled=true
    setupState.dataset.sticky='1'
    line(setupState,'hint','Confirm the shortcuts in your desktop’s dialog…')
    const r=await hotkeys.setupPortal()
    delete setupState.dataset.sticky
    render()
    if(r?.error){ setupState.dataset.sticky='1'; line(setupState,'err',r.error); setTimeout(()=>{ delete setupState.dataset.sticky; render() },8000) }
  }
  function wire(r){
    r.record.onclick=()=>rec?.row===r?stopRec('Cancelled. Nothing changed.'):startRec(r)
    r.clear.onclick=async()=>{
      if(r.kind==='sound'){
        // Its row goes with the key; focus moves on to the next one.
        const next=(r.row.nextElementSibling ?? r.row.previousElementSibling)?.querySelector('.hk-record')
        const out=await saveDeckKey(r,null)
        if(out?.error) return say(r,'err',out.error)
        return (next?.isConnected ? next : soundSwitch).focus()
      }
      if(r.kind==='set') await r.save(null)
      else if(r.kind==='acc') await desktop?.apply({hotkeys:{[r.action]:''}})
      else await hotkeys.set({binds:{[r.action]:null}})
      r.note=null; render()
      r.note='Cleared.'; line(r.msg,'hint','Cleared.'); setTimeout(()=>{ if(r.note==='Cleared.'){ r.note=null; render() } },4000)
      r.record.focus()
    }
    r.test.onclick=async()=>{
      const label=labelOf(r)
      r.testing=true; render()
      line(r.msg,'hint',`Press and release ${label} now. Waiting 10 s…`)
      let text, ok
      if(r.kind==='acc'){
        // Main reports the press instead of toggling anything.
        const out=await (desktop?.test(r.action) ?? Promise.resolve({error:'Unavailable'}))
        ok=!out?.error && !!out?.value?.pressed
        text=out?.error ? out.error : ok ? `Works: Soundstage saw ${label}.` : `No press of ${label} arrived in 10 s.`
      } else {
        const out=await (r.kind==='set' ? r.tryKey(masterOn() && status()?.binds?.[r.action]?.state==='active') : hotkeys.test(r.action))
        const v=out?.value, hold=r.kind!=='press'
        ok=!out?.error && !!v?.pressed && (!hold || v.released)
        text=out?.error ? out.error
          : !v?.pressed ? `No press of ${label} arrived in 10 s.`
          : hold && !v.released ? `${label} was pressed, but no release arrived.`
          : `Works: Soundstage saw ${label}${hold?' pressed and released':''}.`
      }
      r.testing=false
      r.note=text; render(); line(r.msg,ok?'ok':'err',text)
      setTimeout(()=>{ if(r.note===text){ r.note=null; render() } },8000)
    }
  }
  for(const r of Object.values(rows)) wire(r)
  // Leaving the page, the dialog or the window ends a recording.
  new MutationObserver(()=>{ if(pane.hidden){ if(rec) stopRec() } else render() }).observe(pane,{attributes:true,attributeFilter:['hidden']})
  $('settings')?.addEventListener('close',()=>{ if(rec) stopRec() })
  $('settings')?.addEventListener('cancel',e=>{ if(rec) e.preventDefault() })
  // Main's conflict check also covers the keys this page keeps elsewhere.
  hotkeys.others(()=>({desktop:dprefs().hotkeys,app:{ptt:ptt.code,ptw:whisperKey()}}))
  hotkeys.onStatus(render)
  desktop?.onView(render)
  desktopPrefs.watch(()=>{ hotkeys.refresh(); render() })
  port.on((_,changed)=>{ if(changed.deck || changed.lib) render() })
  render()
  return {render,get recording(){ return rec?.action ?? null },
    // A whisper set's key row. r: {action:'ws1'.., name, text(), bind(),
    // save(bind|null), saved() (false while a new set is being written),
    // problem(), test(engine)}. Returns the row's nodes plus drop().
    keyRow(r,id){
      const made=build({...r,kind:'set'},id)
      setRows.add(made); wire(made)
      made.drop=()=>{ setRows.delete(made); if(rec?.row===made) stopRec() }
      renderRow(made,prefs(),status())
      return made
    },
    // Right under Talking.
    addSection:node=>sections[0].after(node)}
}

// [lane-clip-ears] P1 (design-voice-trigger-027): "Keep the last clip off
// chat", a press key (not set by default) listed right after Clip That. Added
// here rather than in the literals above so it merges cleanly with other edits
// to them; a GROUPS layout (rows with kind/detail) gets the row too.
{
  const row={action:'clipKeep',name:'Keep the last clip off chat',kind:'press',detail:'During the 5 s wait, keeps a hands-free clip on your PC instead of posting it.'}
  NAMES.clipKeep=row.name
  for(const list of [ROWS,...(typeof GROUPS==='undefined'?[]:GROUPS.map(g=>g.rows))]){
    const at=list.findIndex(r=>r.action==='clip')
    if(at>=0 && !list.some(r=>r.action===row.action)) list.splice(at+1,0,row)
  }
}

// [lane-ai-v2] design-ai-v2-027 §4.1: "Pause/Play my AI agents", a press key
// (not set by default) in its own group after Clips and sounds. Any of your
// agents here that hears pauses them all; otherwise they all play.
{
  const row={action:'aiToggle',name:'Pause/Play my AI agents',kind:'press',detail:'Pauses your AI agents in this channel, or plays them again. Paused agents send nothing.'}
  NAMES.aiToggle=row.name
  if(typeof GROUPS!=='undefined' && !GROUPS.some(g=>g.id==='ai')) GROUPS.push({id:'ai',name:'AI agents',rows:[row]})
  if(!ROWS.some(r=>r.action===row.action)) ROWS.push(row)
}
