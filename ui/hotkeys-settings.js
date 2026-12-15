// Settings → Keybinds (On Air): global hold keys that work while another app
// or game has focus. The engine is ui/hotkeys.js + hotkeys.mjs; this page
// only edits soundstage.keybinds.v1 through hotkeys.set() and shows the
// engine's status. Nothing is stored until the user changes something.
//   - Global hold keys master switch and a live backend readout
//   - Wayland: the desktop's own shortcut dialog, its trigger names, the
//     keyboard-only note and the XWayland mouse option
//   - one row per action: record a key or Mouse 3/4/5, clear, test
//   - a summary of the tray Mute / Deafen / Away hotkeys (Account and app)
// While a row records, hotkeys.recording(true) stops the input hook, so the
// pressed key reaches this page and nothing stays held. Built from DOM nodes
// only (no markup parsing).
import {hotkeys,bindFromEvent} from './hotkeys.js'
import {ptt,keyName} from './diagnostics.js'
import {desktopPrefs} from './tray-hotkeys.js'
import {overlayPrefs} from './prefs.js'
import {icon} from './icons.js'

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

// Actions this page binds (the engine also knows mute/deafen/away and the
// soundboard slots; their binds are read only for conflicts).
const ROWS=[
  {action:'ptt',name:'Push to talk',hold:true},
  {action:'ptw',name:'Push to whisper',hold:true},
  {action:'clip',name:'Clip That'},
  {action:'sbStop',name:'Stop all sounds'},
]
const NAMES={ptt:'Push to talk',ptw:'Push to whisper',clip:'Clip That',sbStop:'Stop all sounds',mute:'Toggle mute',deafen:'Toggle deafen',away:'Toggle away'}
const nameOf=a=>NAMES[a] ?? (/^sb\d+$/.test(a)?`Soundboard slot ${a.slice(2)}`:a)
const TRAY={mute:'Toggle mute',deafen:'Toggle deafen',away:'Toggle away'}
const MODS=['ctrl','alt','shift','meta']
const FAMILY={ControlLeft:'ctrl',ControlRight:'ctrl',AltLeft:'alt',AltRight:'alt',ShiftLeft:'shift',ShiftRight:'shift',MetaLeft:'meta',MetaRight:'meta'}
// Same rules as hotkeys.mjs plan(): checked here first so a refusal shows
// at once, in the row, before anything is saved.
const RESERVED=new Set(['ctrl+KeyA','ctrl+KeyC','ctrl+KeyV','ctrl+KeyX','ctrl+KeyY','ctrl+KeyZ','alt+F4','meta+KeyL','Escape'])
const typing=code=>/^(Key[A-Z]|Digit\d|Numpad\d)$/.test(code) || ['Space','Enter','Tab','Backspace','Semicolon','Equal','Comma','Minus','Period','Slash','Backquote','BracketLeft','Backslash','BracketRight','Quote'].includes(code)
const physical=b=>b.type==='mouse'?'m'+b.button:'k'+b.code
const combo=b=>b.type==='mouse'?'m'+b.button:[...b.mods,b.code].join('+')
// Electron accelerator (tray / overlay) -> {code, mods}, as hotkeys.mjs reads it.
function accelerator(acc){
  if(typeof acc!=='string' || !acc) return null
  const parts=acc.split('+'), key=parts.pop()
  const code=/^[A-Z]$/.test(key)?'Key'+key:/^\d$/.test(key)?'Digit'+key:/^F\d{1,2}$/.test(key)?key:null
  if(!code) return null
  const map={Control:'ctrl',CommandOrControl:'ctrl',Alt:'alt',Shift:'shift',Super:'meta'}
  return {type:'key',code,mods:MODS.filter(m=>parts.some(p=>map[p]===m))}
}
const accLabel=acc=>{ const b=accelerator(acc); return b?hotkeys.label(b):'' }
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

export function mountKeybinds({whisperKey=()=>null}={}){
  const tab=$('settingsTabKeybinds'), pane=$('settingsKeybinds'), slot=$('settingsSlotKeybinds')
  if(!tab || !pane || !slot || slot.dataset.mounted) return null
  slot.dataset.mounted='1'
  tab.hidden=false
  pane.querySelector('.settingsPageHead')?.append(h('p',{text:'Keys that work while another app or game has focus. Your in-app keys stay in Voice and audio.'}))
  // The Voice and audio pane still said system-wide push to talk was missing.
  const scope=$('pttScope')
  if(scope){
    const go=h('button',{type:'button',class:'hk-inline',id:'pttScopeKeybinds',text:'Keybinds'})
    go.onclick=()=>tab.click()
    scope.replaceChildren('Works while Soundstage is focused. To talk from other apps and games, set a global key in ',h('span',{class:'hk-nowrap'},go,'.'))
  }

  // ---------- master ----------
  const masterSwitch=h('button',{type:'button',role:'switch',class:'oa-switch',id:'hkGlobal','aria-checked':'false','aria-labelledby':'hkGlobalName','aria-describedby':'hkReadout'})
  const readout=h('p',{class:'hk-readout',id:'hkReadout',role:'status'})
  const master=h('div',{class:'hk-master'},
    svg('keyboard'),
    h('div',{class:'hk-mtext'},h('b',{id:'hkGlobalName',text:'Global hold keys'}),
      h('span',{class:'hk-sub',text:'Push to talk, whisper, Clip That and Stop all sounds while another app or game has focus. Off until you turn it on.'}),readout),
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

  // ---------- action rows ----------
  const rows={}
  const table=h('div',{class:'hk-table',role:'list','aria-label':'Global keys'})
  for(const r of ROWS){
    const id='hkRow-'+r.action
    const record=h('button',{type:'button',class:'oa-btn oa-btn--sm hk-record','aria-pressed':'false','aria-describedby':id+'-msg',text:'Record'})
    const clear=h('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',text:'Clear'})
    const test=h('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',text:'Test'})
    const key=h('span',{class:'hk-key',id:id+'-key'})
    const detail=h('span',{class:'hk-sub'})
    const msg=h('p',{class:'hk-msg',id:id+'-msg',role:'status'})
    const row=h('div',{class:'hk-row',role:'listitem',id,'data-action':r.action},
      h('div',{class:'hk-what'},h('b',{id:id+'-name',text:r.name}),detail),
      key,h('div',{class:'hk-acts',role:'group','aria-labelledby':id+'-name'},record,clear,test),msg)
    record.setAttribute('aria-label',`Record a global key for ${r.name}`)
    clear.setAttribute('aria-label',`Clear the global key for ${r.name}`)
    test.setAttribute('aria-label',`Test the global key for ${r.name}`)
    rows[r.action]={...r,row,record,clear,test,key,detail,msg,note:null,testing:false}
    table.append(row)
  }
  const notes=h('div',{class:'hk-notes',id:'hkNotes'})

  // ---------- tray Mute / Deafen / Away (owned by Account and app) ----------
  const trayList=h('dl',{class:'hk-tray',id:'hkTray'})
  const trayState=h('p',{class:'hk-sub',id:'hkTrayState'})
  const trayGo=h('button',{type:'button',class:'oa-btn oa-btn--sm',id:'hkTrayGo',text:'Change in Account and app'})
  const tray=h('section',{class:'hk-section',id:'hkTraySection','aria-labelledby':'hkTrayHead'},
    h('div',{class:'hk-shead'},h('h4',{class:'hk-h',id:'hkTrayHead',text:'Mute, deafen and away'}),trayGo),
    trayState,trayList)

  slot.replaceChildren(master,wayland,
    h('section',{class:'hk-section','aria-labelledby':'hkActHead'},h('h4',{class:'hk-h',id:'hkActHead',text:'Actions'}),table,notes),
    tray)

  // ---------- rendering ----------
  const prefs=()=>hotkeys.prefs
  const status=()=>hotkeys.status
  function chips(node,label){
    if(!label){ node.replaceChildren(h('span',{class:'hk-unset',text:'Not set'})); return }
    node.replaceChildren(...label.split('+').map(part=>h('kbd',{class:'oa-kbd',text:part})))
  }
  function line(node,kind,text){
    // kind: 'ok' | 'err' | 'hint' | ''
    node.className='hk-msg'+(kind?' '+({ok:'oa-ok',err:'oa-err',hint:'oa-hint'}[kind]):'')
    if(!text){ node.replaceChildren(); return }
    node.replaceChildren(...(kind==='ok'?[svg('circle-check')]:kind==='err'?[svg('circle-alert')]:[]),h('span',{text}))
  }
  function readoutText(p,s){
    if(!s) return ['hint','Checking…']
    if(s.backend==='none') return ['err','Not available on this system. In-app keys keep working.']
    if(!p.global) return ['hint','Off. Only in-app keys work.']
    const binds=Object.values(s.binds ?? {})
    if(s.wayland){
      const pt=s.portal ?? {}
      if(pt.state==='error') return ['err',pt.error || 'Your desktop’s shortcut portal stopped.']
      if(pt.state==='open' && !pt.needsSetup && s.live) return ['ok','Active: your desktop confirmed the shortcuts (Wayland portal).']
      if(binds.some(b=>b.state==='paused')) return ['hint','Paused while you record a key.']
      if(pt.state==='open' && pt.needsSetup) return ['err','Waiting for you: select “Set up desktop shortcuts…” below.']
      if(binds.some(b=>b.state==='active')) return ['ok','Active: XWayland input hook (mouse buttons in X11 apps).']
      if(!binds.length) return ['hint','On. Set a key below.']
      return ['hint','Ready. Your desktop’s shortcut session starts when you connect to a server.']
    }
    const failed=binds.find(b=>b.state==='error' && /^Global keys/.test(b.error ?? ''))
    if(failed) return ['err',failed.error]
    if(s.live) return ['ok',isWindows?'Active: Windows keyboard and mouse hook running.':'Active: X11 keyboard and mouse hook running.']
    if(binds.some(b=>b.state==='paused')) return ['hint','Paused while you record a key. The input hook is stopped.']
    if(!binds.length) return ['hint','On. Set a key below.']
    if(binds.every(b=>b.state==='error')) return ['err','None of your keys can be used yet. See the rows below.']
    return ['hint','Ready. The input hook starts when you connect to a server.']
  }
  const STATE_TEXT={off:'Turn on Global hold keys to use it.',waiting:'Works once you are connected to a server.',paused:'Paused while you record a key.',unsupported:'Not available on this system.'}
  function renderRow(r,p,s){
    const bind=p.binds[r.action]?.global ?? null, view=s?.binds?.[r.action]
    const recording=rec?.action===r.action
    r.record.setAttribute('aria-pressed',String(recording))
    r.record.classList.toggle('oa-btn--primary',recording)
    r.record.textContent=recording?'Listening…':bind?'Change':'Record'
    r.clear.disabled=!bind || recording
    r.test.disabled=!bind || !p.global || recording || r.testing
    r.test.title=!bind?'Set a key first.':!p.global?'Turn on Global hold keys first.':''
    if(recording) r.key.replaceChildren(h('span',{class:'hk-listen',text:rec.pending?hotkeys.label({type:'key',code:rec.pending,mods:[]})+'…':'Press a key or Mouse 3, 4, 5'}))
    else chips(r.key,bind?hotkeys.label(bind):'')
    const inApp=r.action==='ptt'?ptt.label:r.action==='ptw'&&whisperKey()?keyName(whisperKey()):''
    r.detail.textContent=(r.action==='ptt'?'Hold to talk.':r.action==='ptw'?'Hold to whisper to your list.':r.action==='clip'?'Saves a clip while Clip That is on.':'Stops every soundboard sound.')+
      (inApp?` In app: ${inApp}.`:'')+(view?.trigger?` Desktop: ${view.trigger}.`:'')
    if(recording || r.testing || r.note) return
    if(!bind) return line(r.msg,'','')
    if(!p.global) return line(r.msg,'hint',STATE_TEXT.off)
    if(!view) return line(r.msg,'hint','')
    // The engine names the XWayland option by its older label.
    if(view.state==='error') return line(r.msg,'err',/^Mouse buttons need/.test(view.error ?? '')?'On Wayland, mouse buttons need “Allow XWayland mouse buttons” above.':view.error)
    if(view.state==='active') return line(r.msg,'ok','Active'+(view.note?'. '+view.note:'.'))
    line(r.msg,'hint',(STATE_TEXT[view.state] ?? '')+(view.note?' '+view.note:''))
  }
  function render(){
    const p=prefs(), s=status()
    masterSwitch.setAttribute('aria-checked',String(p.global))
    line(readout,...readoutText(p,s))
    readout.classList.add('hk-readout')
    const wl=!!s?.wayland
    wayland.hidden=!wl
    if(wl){
      const pt=s.portal ?? {}
      xwSwitch.setAttribute('aria-checked',String(p.xwaylandMouse))
      setupBtn.disabled=!p.global
      setupBtn.title=p.global?'':'Turn on Global hold keys first.'
      if(!setupState.dataset.sticky){
        if(!p.global) line(setupState,'hint','Turn on Global hold keys first.')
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
    for(const r of Object.values(rows)) renderRow(r,p,s)
    const extra=(s?.notes ?? []).filter(n=>!/^On Wayland/.test(n))
    notes.replaceChildren(...extra.map(n=>h('div',{class:'oa-note'},svg('circle-alert'),h('span',{text:n}))))
    // Tray hotkeys: read from their own store (Account and app owns them).
    const d=desktopPrefs.get()
    const set=Object.keys(TRAY).filter(a=>d.hotkeys[a])
    trayState.textContent=!d.globalHotkeys?'Global hotkeys are off in Account and app.':!set.length?'On, but no key is set.':
      s?.wayland?'On. On Wayland they go through your desktop’s shortcuts too.':'On. They work while you are connected.'
    trayList.replaceChildren(...Object.entries(TRAY).flatMap(([a,name])=>{
      const dd=h('dd',{}); chips(dd,d.hotkeys[a]?accLabel(d.hotkeys[a]):'')
      return [h('dt',{text:name}),dd]
    }))
  }

  // ---------- validation ----------
  function conflict(action,bind){
    const p=prefs()
    if(bind.type==='key'){
      const c=combo(bind), hold=ROWS.find(r=>r.action===action)?.hold, hasMod=bind.mods.some(m=>m!=='shift')
      if(RESERVED.has(c)) return `${hotkeys.label(bind)} is reserved by your system or other apps. Press another key, or Esc to cancel.`
      if(!hold && typing(bind.code) && !hasMod) return `${hotkeys.label(bind)} would block typing in other apps. Add Ctrl, Alt or Super, or use an F-key or a mouse button.`
      const ov=overlayPrefs.get()
      if(ov.enabled && combo(accelerator(ov.hotkey.replace('CommandOrControl','Control')) ?? {type:'mouse',button:0})===c) return `${hotkeys.label(bind)} is the overlay lock hotkey. Press another key, or Esc to cancel.`
      const d=desktopPrefs.get()
      if(d.globalHotkeys) for(const [a,name] of Object.entries(TRAY)){
        const t=accelerator(d.hotkeys[a])
        if(t && combo(t)===c) return `${hotkeys.label(bind)} is already ${name} (Account and app). Press another key, or Esc to cancel.`
      }
      // The window's own hold keys: a global key that is another action's
      // in-app key would fire both while Soundstage has focus.
      if(!bind.mods.length){
        if(action!=='ptt' && bind.code===ptt.code) return `${hotkeys.label(bind)} is your in-app push-to-talk key. Press another key, or Esc to cancel.`
        if(action!=='ptw' && bind.code===whisperKey()) return `${hotkeys.label(bind)} is your in-app push-to-whisper key. Press another key, or Esc to cancel.`
      }
    }
    if(bind.type==='mouse' && status()?.wayland && !p.xwaylandMouse) return 'On Wayland, mouse buttons need “Allow XWayland mouse buttons” below. Press a key instead, or Esc to cancel.'
    // One action per physical key or button (a hold matches with extra modifiers).
    for(const [a,entry] of Object.entries(p.binds)){
      const other=entry?.global
      if(a===action || !other) continue
      if(physical(other)===physical(bind)) return `${hotkeys.label(other)} is already ${nameOf(a)}. Clear it there first, or press another key.`
    }
    return ''
  }

  // ---------- recording ----------
  function stopRec(text='',kind='hint'){
    const r=rec && rows[rec.action]
    rec=null; onKey=onButton=onCancel=null
    hotkeys.recording(false)
    if(r){ r.note=null; render(); line(r.msg,kind,text); if(text){ r.note=text; setTimeout(()=>{ if(r.note===text){ r.note=null; render() } },6000) } }
  }
  function startRec(action){
    if(rec) stopRec()
    const r=rows[action]
    for(const t of Object.values(rows)) t.note=null
    rec={action,pending:null}
    hotkeys.recording(true)
    onCancel=text=>stopRec(text)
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
        if(!r.record.contains(e.target)) stopRec('Cancelled. Nothing changed.')
        return
      }
      e.preventDefault(); e.stopImmediatePropagation()
      if(e.button===2) return refuse('Left and right mouse buttons can’t be used. Press a key or Mouse 3, 4 or 5, or Esc to cancel.')
      const bind=bindFromEvent(e)
      if(bind) commit(bind)
    }
    render()
    line(r.msg,'hint','Press a key, a key with Ctrl, Alt, Shift or Super, or Mouse 3, 4 or 5. Esc cancels.')
  }
  function refuse(text){
    const r=rows[rec.action]
    rec.pending=null
    render()
    line(r.msg,'err',text)
  }
  async function commit(raw){
    const action=rec.action
    // A modifier key carries its own flag in the event: not a combination.
    const bind=raw.type==='key'?{type:'key',code:raw.code,mods:raw.mods.filter(m=>m!==FAMILY[raw.code])}:raw
    const problem=conflict(action,bind)
    if(problem) return refuse(problem)
    recordedAt=performance.now()
    const same=physical(bind)===physical(prefs().binds[action]?.global ?? {type:'none'}) && combo(bind)===combo(prefs().binds[action].global)
    // Save first (main handles requests in order), then resume the hook.
    const saved=same?null:hotkeys.set({binds:{[action]:bind}})
    stopRec(same?`Still ${hotkeys.label(bind)}.`:`${nameOf(action)} is now ${hotkeys.label(bind)}.`,'ok')
    rows[action].record.focus()
    await saved
    render()
  }

  // ---------- wiring ----------
  // Older row notes (a test result, "Cleared.") no longer describe the new state.
  masterSwitch.onclick=async()=>{ if(rec) stopRec(); for(const r of Object.values(rows)) r.note=null; await hotkeys.set({global:!prefs().global}); render() }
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
  for(const r of Object.values(rows)){
    r.record.onclick=()=>rec?.action===r.action?stopRec('Cancelled. Nothing changed.'):startRec(r.action)
    r.clear.onclick=async()=>{
      await hotkeys.set({binds:{[r.action]:null}})
      r.note=null; render()
      r.note='Cleared.'; line(r.msg,'hint','Cleared.'); setTimeout(()=>{ if(r.note==='Cleared.'){ r.note=null; render() } },4000)
      r.record.focus()
    }
    r.test.onclick=async()=>{
      const label=hotkeys.label(prefs().binds[r.action]?.global)
      r.testing=true; render()
      line(r.msg,'hint',`Press and release ${label} now. Waiting 10 s…`)
      const out=await hotkeys.test(r.action)
      r.testing=false
      const v=out?.value
      const text=out?.error ? out.error
        : !v?.pressed ? `No press of ${label} arrived in 10 s.`
        : r.hold && !v.released ? `${label} was pressed, but no release arrived.`
        : `Works: Soundstage saw ${label}${r.hold?' pressed and released':''}.`
      r.note=text; render(); line(r.msg,out?.error || !v?.pressed || (r.hold && !v.released)?'err':'ok',text)
      setTimeout(()=>{ if(r.note===text){ r.note=null; render() } },8000)
    }
  }
  trayGo.onclick=()=>{
    $('settingsTabAccount')?.click()
    const target=$('dkHotkeys')
    target?.scrollIntoView({block:'center'}); target?.focus()
  }
  // Leaving the page, the dialog or the window ends a recording.
  new MutationObserver(()=>{ if(pane.hidden){ if(rec) stopRec() } else render() }).observe(pane,{attributes:true,attributeFilter:['hidden']})
  $('settings')?.addEventListener('close',()=>{ if(rec) stopRec() })
  $('settings')?.addEventListener('cancel',e=>{ if(rec) e.preventDefault() })
  hotkeys.onStatus(render)
  render()
  return {render,get recording(){ return rec?.action ?? null }}
}
