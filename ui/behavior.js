// Settings › Behavior (design-behavior-027): the day in order.
//   When you sign in      #bhStartup  off | open | background, read back from
//                         the OS (tray-hotkeys.mjs) each time the pane opens
//   When Soundstage opens #updateAuto, #bhVersion (Soundstage never connects
//                         to a server by itself: you click one on the rail)
//   When you close        #bhClose quit | tray, #dkTray, #bhAskQuit, and the
//                         quit confirmation <dialog id="quitConfirm">
//   When you step away    Auto-Away (ui/idle.js owns those controls)
//   TeamSpeak links       #settingsSlotProtocol (ui/invites.js)
// Nothing is stored or sent to the OS until the user changes something;
// opening the pane only reads. Built from the static markup in index.html
// plus DOM nodes (no markup parsing).
import {icon} from './icons.js'
import {desktopPrefs} from './tray-hotkeys.js'

const $=id=>document.getElementById(id)
const WINDOWS=/Windows/.test(navigator.userAgent)
const svg=name=>{ const s=icon(name); s.setAttribute('class','icon ic'); return s }
const el=(tag,attrs={},...kids)=>{
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(attrs)){ if(k==='class') n.className=v; else if(k==='text') n.textContent=v; else n.setAttribute(k,v) }
  n.append(...kids.filter(k=>k!==null && k!==undefined && k!==false))
  return n
}

// role=radio cards or segments with a roving tabindex: arrows move and
// select, Home/End, Space/Enter select. aria-disabled groups keep the
// checked radio focusable but never change.
function radiogroup(group,pick){
  const radios=[...group.querySelectorAll('[role=radio]')]
  const disabled=()=>group.getAttribute('aria-disabled')==='true'
  function set(value){
    for(const r of radios){ const on=r.dataset.value===value; r.setAttribute('aria-checked',String(on)); r.tabIndex=on?0:-1 }
  }
  const choose=r=>{ if(!disabled() && r.getAttribute('aria-checked')!=='true'){ set(r.dataset.value); pick(r.dataset.value) } }
  for(const r of radios) r.addEventListener('click',()=>{ choose(r); r.focus() })
  group.addEventListener('keydown',e=>{
    const i=radios.indexOf(document.activeElement)
    if(i<0 || e.altKey || e.ctrlKey || e.metaKey) return
    if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); choose(radios[i]); return }
    const n=radios.length, next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:n-1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    if(disabled()) return
    const r=radios[(next+n)%n]
    choose(r); r.focus()
  })
  return {set,radios,get value(){ return radios.find(r=>r.getAttribute('aria-checked')==='true')?.dataset.value }}
}
const switchOn=n=>n.getAttribute('aria-checked')==='true'
function setSwitch(n,on){ n.setAttribute('aria-checked',String(!!on)); n.closest('.bh-row')?.classList.toggle('is-off',!on) }
function stateLine(node,kind,text,alert=false){
  node.hidden=!text
  node.className='bh-state'+(kind?' is-'+kind:'')
  node.setAttribute('role',alert?'alert':'status')
  node.replaceChildren(...(text?[svg(kind==='ok'?'circle-check':kind==='attn'?'circle-alert':'info'),el('span',{text})]:[]))
}

export function mountBehavior({desktop,updater,live=()=>[]}){
  const pane=$('settingsBehavior'), dialog=$('settings')
  if(!pane) return null
  // ---------- copy that differs on Linux ----------
  if(!WINDOWS){
    $('bhSignH').textContent='When you log in'
    $('bhLead').textContent='What Soundstage does when you log in, when it opens, when you close it and when you step away. Nothing runs in the background until you choose it here.'
    $('bhAskH').textContent='Only while you’re in voice, sharing, recording or Clip That is holding a replay. Logging out or shutting down never waits.'
    $('bhLockH').textContent='Works where your desktop reports a locked session.'
  }
  $('bhStartupNote').prepend(svg('info'))
  $('bhTrayNote').prepend(svg('triangle-alert'))
  $('bhTrayWhy').prepend(svg('lock'))
  $('bhCheckNow').prepend(svg('refresh'))
  const prefs=()=>desktopPrefs.get()
  const trayOn=p=>p.tray || p.closeTo==='tray'

  // ---------- When you sign in ----------
  const startupGroup=$('bhStartup'), startupState=$('bhStartupState'), note=$('bhStartupNote'), noteText=$('bhStartupNoteText')
  let os=null, timer=null, wanted=null, refusal=''
  const startup=radiogroup(startupGroup,value=>{
    // Arrowing across cards makes one write: commit 400 ms after the last change.
    wanted=value; refusal=''
    clearTimeout(timer)
    timer=setTimeout(commitStartup,400)
  })
  function noteFor(v){
    if(v.mode==='portable') return ['Not available in the portable app.',' It unpacks to a new temporary folder every time it runs, so Windows has nothing it can start at sign-in. Install Soundstage with the Setup file to use this.']
    if(v.mode==='source') return ['Not available when running from source.',v.os==='windows' ? ' Install Soundstage with the Setup file to use this.' : ' Install the .deb package or use the AppImage to start Soundstage when you log in.']
    return ['Not available in this copy of Soundstage.',v.os==='windows' ? ' It unpacks to a new temporary folder every time it runs, so Windows has nothing it can start at sign-in. Install Soundstage with the Setup file to use this.' : ' Install the .deb package or use the AppImage to start Soundstage when you log in.']
  }
  function paintStartup(){
    const p=prefs(), v=os
    $('bhBgOutcome').textContent=trayOn(p) ? 'No window. Waits in the tray, ready for calls.' : 'Starts minimized, out of your way.'
    const unsupported=!!v && !v.supported
    if(unsupported){
      startupGroup.setAttribute('aria-disabled','true'); startupGroup.setAttribute('aria-describedby','bhStartupNote')
      for(const r of startup.radios) r.setAttribute('aria-disabled','true')
      const [lead,rest]=noteFor(v)
      noteText.replaceChildren(el('b',{text:lead}),rest)
    } else {
      startupGroup.removeAttribute('aria-disabled'); startupGroup.removeAttribute('aria-describedby')
      for(const r of startup.radios) r.removeAttribute('aria-disabled')
    }
    note.hidden=!unsupported
    if(timer) return
    startup.set(v?.value ?? 'off')
    if(!v || unsupported) return stateLine(startupState,'','')
    const win=v.os==='windows'
    if(refusal) return stateLine(startupState,'attn',refusal,true)
    if(v.external) return stateLine(startupState,'attn',win ? 'Windows Startup apps has Soundstage turned off. Choose Open to turn it back on.' : 'Your desktop’s startup settings have Soundstage turned off. Choose Open to turn it back on.')
    if(v.value==='off') return stateLine(startupState,'','')
    stateLine(startupState,'ok',win ? 'On. Soundstage is in Windows Startup apps.' : 'On. Added to your desktop’s startup apps.'+(v.appimage ? ' Starts this AppImage from its current folder. If you move the file, choose an option again.' : ''))
  }
  async function readStartup(){
    const v=await desktop.startup()
    if(v && typeof v==='object' && 'supported' in v) os=v
    paintStartup()
  }
  async function commitStartup(){
    timer=null
    const value=wanted
    startupGroup.setAttribute('aria-busy','true')
    const r=await desktop.setStartup(value)
    startupGroup.removeAttribute('aria-busy')
    if(timer) return
    if(r && typeof r==='object' && 'supported' in r) os=r
    if(r?.error || os?.value!==value){
      // Selection goes back to what the OS really has: "Nothing changed."
      refusal=os?.os==='linux' || (!os && !WINDOWS) ? 'Couldn’t write ~/.config/autostart/soundstage-ts6.desktop. Nothing changed.' : 'Windows did not accept the startup setting. Nothing changed.'
      if(!('supported' in (r ?? {}))) await readStartup()
    } else desktopPrefs.set({startup:value})
    paintStartup()
  }

  // ---------- When Soundstage opens ----------
  const auto=$('updateAuto'), version=$('bhVersion'), seeNew=$('bhSeeNew'), updateError=$('bhUpdateError')
  // A status separator that a wrap puts at the start of a line is hidden
  // (all shown, measured, then hidden; width changes re-run it).
  function seps(){
    const t=version.querySelector('.bhVt')
    if(!t || !t.isConnected || !t.getClientRects().length) return
    const all=[...t.querySelectorAll('.bhSep')]
    for(const s of all) s.style.visibility='', s.style.display=''
    const box=t.getBoundingClientRect()
    const lead=all.filter(s=>{ const r=s.getClientRects(); const q=[...r].find(x=>x.width>1) ?? r[0]; return q && q.top>box.top+2 && q.left<=box.left+2 })
    for(const s of lead) s.style.display='none'
  }
  new ResizeObserver(seps).observe(version.parentElement ?? version)
  // wave028-ux §3.11 status line: "Up to date · v… · checked 2 minutes ago",
  // or what is happening, or (amber) why it could not check or update.
  const ago=at=>{
    const s=Math.max(0,Math.round((Date.now()-at)/1000))
    if(s<45) return 'just now'
    if(s<5400) return `${Math.max(1,Math.round(s/60))} minute${Math.round(s/60)===1?'':'s'} ago`
    if(new Date(at).toDateString()===new Date().toDateString()){
      const clock=window.soundstageAppearance?.time?.(at) ?? new Date(at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
      return `today at ${/[^\d:\s]/.test(clock)?clock.replace(/^0(?=\d)/,''):clock}`
    }
    return `on ${new Date(at).toLocaleDateString()}`
  }
  function paintVersion(){
    setSwitch(auto,updater.autoCheck)
    const v=updater.view
    if(!v){ version.replaceChildren(); seeNew.hidden=true; updateError.hidden=true; return }
    // Portable and Debian copies download and check, but can't install themselves.
    $('bhUpdL').textContent=v.selfUpdating===false?'Check and download updates automatically':'Update automatically'
    $('bhUpdH').textContent=v.selfUpdating===false
      ?'Downloads new versions in the background and checks each file against the release’s SHA-256 list. This copy can’t install them by itself, so Soundstage tells you when one is ready.'
      // An AppImage replaces itself as soon as the download is checked (it
      // isn't waiting for a quit); Windows Setup installs at quit or next start.
      :v.mode==='appimage'
      ?'Downloads new versions in the background, checks each file against the release’s SHA-256 list, and installs them in place. The new version runs the next time Soundstage starts.'
      :'Downloads new versions in the background, checks each file against the release’s SHA-256 list, and installs them when you quit Soundstage or the next time it starts. Never during a call.'
    const num=el('span',{class:'num',text:`v${v.version}`})
    const r=v.release, ready=v.status==='ready' || v.status==='installing' ? v.ready : null
    seeNew.hidden=!r
    // Failures: no connection (silent at launch, said here) or a bad file.
    const failed=v.status==='error' || (v.error && v.status!=='checking')
    const offline=failed && /reach GitHub|did not answer|limiting update checks/.test(v.error ?? '')
    const text=!failed ? '' : /checksum|did not match|changed (on disk|while saving)/i.test(v.error ?? '') ? 'The download didn’t match its checksum and was deleted. Soundstage will try again.'
      : offline ? `Couldn’t check: no connection.${updater.autoCheck && !v.autoOffByEnv?' Tries again in 6 hours.':''}`
      : `Couldn’t update: ${v.error ?? 'the last check did not finish.'}`
    updateError.hidden=!text
    if(text) updateError.replaceChildren(svg('circle-alert'),el('span',{text}))
    const ok=()=>{ const s=svg('circle-check'); s.classList.add('ok'); return s }
    // One row: the check (if any) beside the first text line; the text wraps
    // as a sentence, and a " · " that would start a wrapped line is dropped
    // (design RC1 #4; seps() measures after layout and on resize).
    const vset=(...kids)=>{
      const mark=kids[0] instanceof SVGElement ? kids.shift() : null
      const parts=[]
      for(const k of kids){
        if(typeof k!=='string'){ parts.push(k); continue }
        k.split(' · ').forEach((s,i)=>{ if(i) parts.push(el('span',{class:'bhSep',text:' · '})); if(s) parts.push(s) })
      }
      version.replaceChildren(...(mark?[mark]:[]),el('span',{class:'bhVt'},...parts))
      seps()
    }
    if(v.status==='checking') return vset(num,' · checking…')
    if(v.status==='downloading') return vset(el('b',{text:`Downloading v${r?.version ?? ''}…`}))
    // Applied (the AppImage on disk is already the new version): installed, not pending.
    if(ready?.applied) return vset(ok(),el('b',{text:`v${ready.version} is installed`}),' · Restart Soundstage to use the new version.')
    if(ready) return vset(ok(),el('b',{text:`v${ready.version} is downloaded and checked`}),ready.kind==='deb'||ready.kind==='portable'?'':' · installs when you quit Soundstage')
    if(v.status==='available' && r?.newer) return vset(el('b',{text:`v${r.version} is available`}),r.installable?'':` · ${r.reason ?? ''}`)
    const at=updater.checkedAt
    if(v.status==='current' && at) return vset(ok(),'Up to date · ',num,` · checked ${ago(at)}`)
    // A failed check keeps the last good one beside it (design L4); a failed
    // first check or updates off for this run never say "not checked yet"
    // (QA LOW-3).
    if(at) return vset(num,` · ${v.modeLabel ?? ''} · last checked ${ago(at)}`)
    if(v.autoOffByEnv) return vset(num,` · ${v.modeLabel ?? ''} · automatic updates are off for this run (SOUNDSTAGE_UPDATES=off)`)
    if(failed) return vset(num,` · ${v.modeLabel ?? ''}`)
    vset(num,` · ${v.modeLabel ?? ''} · not checked yet`)
  }
  // "checked 2 minutes ago" stays true while Behavior is open.
  setInterval(()=>{ if(!pane.hidden && dialog.open) paintVersion() },30000)
  auto.onclick=()=>{ updater.setAutoCheck(!updater.autoCheck); paintVersion() }
  $('bhCheckNow').onclick=e=>{ void updater.checkNow(e.currentTarget) }
  seeNew.onclick=e=>{ void updater.open(e.currentTarget) }
  updater.onView(()=>paintVersion())

  // ---------- When you close the window ----------
  const tray=$('dkTray'), ask=$('bhAskQuit')
  const close=radiogroup($('bhClose'),value=>{ void desktop.apply({closeTo:value}); paintClose(); paintStartup() })
  function paintClose(){
    const p=prefs(), locked=p.closeTo==='tray'
    close.set(p.closeTo)
    setSwitch(tray,trayOn(p))
    if(locked){ tray.setAttribute('aria-disabled','true'); tray.setAttribute('aria-describedby','bhTrayH bhTrayWhy') }
    else { tray.removeAttribute('aria-disabled'); tray.setAttribute('aria-describedby','bhTrayH') }
    $('bhTrayWhy').hidden=!locked
    $('bhTrayNote').hidden=WINDOWS || !locked
    $('bhTrayH').textContent=WINDOWS ? 'Mute, deafen, set Away or quit from the icon by the clock.'
      : 'Mute, deafen, set Away or quit from the tray icon in your panel.'+(trayOn(p) ? '' : ' GNOME needs the AppIndicator extension.')
    setSwitch(ask,p.askBeforeQuit)
  }
  tray.onclick=()=>{
    if(tray.getAttribute('aria-disabled')==='true') return
    void desktop.apply({tray:!prefs().tray}); paintClose(); paintStartup()
  }
  ask.onclick=()=>{ void desktop.apply({askBeforeQuit:!prefs().askBeforeQuit}); paintClose() }

  // ---------- pane ----------
  // Reads only while the pane is showing (the OS startup entry may run a
  // registry read); a change elsewhere (Keybinds, the quit dialog) repaints.
  const visible=()=>dialog?.open && !pane.hidden
  let seen=false
  const watch=()=>{
    if(!visible()){ seen=false; return }
    if(seen) return
    seen=true
    refusal=''
    paintVersion(); paintClose(); paintStartup()
    void readStartup()
  }
  new MutationObserver(watch).observe(pane,{attributes:true,attributeFilter:['hidden']})
  if(dialog) new MutationObserver(watch).observe(dialog,{attributes:true,attributeFilter:['open']})
  desktopPrefs.watch(()=>{ paintClose(); if(!timer) paintStartup() })
  paintVersion(); paintClose(); paintStartup()

  // ---------- Quit confirmation ----------
  // Main asks (window X / Alt+F4 while live, close = Quit, switch on). We
  // answer with how many things are live at once (main quits on 0 or after
  // 1.5 s without an answer), then show the list. Esc is Stay. "Don't ask
  // again" is saved only by Quit or Stay.
  const quitDialog=$('quitConfirm'), quitList=$('quitList'), noAsk=$('quitNoAsk'), noAskBox=noAsk.nextElementSibling
  $('quitGo').prepend(svg('log-out'))
  const paintNoAsk=()=>{ noAskBox.classList.toggle('is-off',!noAsk.checked); noAskBox.replaceChildren(...(noAsk.checked?[svg('check')]:[])) }
  noAsk.addEventListener('change',paintNoAsk)
  let pending=null, returnTo=null
  function item(kind,bug,...text){ return el('li',{},el('span',{class:'oa-bug is-'+kind,text:bug}),el('span',{},...text)) }
  function rows(items){
    return items.map(i=>{
      if(i.kind==='voice') return item('live','Voice','You leave ',el('b',{text:i.channel}),i.server ? ` on ${i.server}.` : '.')
      if(i.kind==='live') return item('rec','Live',Number.isInteger(i.viewers) && i.viewers>0 ? `Your screen share stops for ${i.viewers} viewer${i.viewers===1?'':'s'}.` : 'Your screen share stops.')
      if(i.kind==='clip') return i.held ? item('rec','Clip','Clip That’s replay is cleared. ',el('span',{class:'num',text:i.held}),' isn’t saved.') : item('rec','Clip','Clip That’s replay is cleared. Nothing in it is saved.')
      if(i.kind==='rec') return item('rec','Rec','Your recording stops and is saved so far.')
      if(i.kind==='file') return item('plate','File',el('b',{text:i.name}),Number.isInteger(i.percent) ? ` stops uploading at ${i.percent}%.` : ' stops uploading.')
      return null
    }).filter(Boolean)
  }
  function quitAsk({id}){
    if(quitDialog.open){ if(pending) pending.id=id; return }
    let items=[]
    try { items=live() ?? [] } catch { items=[] }
    void desktop.quitAnswer(id,items.length)
    if(!items.length) return
    pending={id,decided:false}
    quitList.replaceChildren(...rows(items))
    noAsk.checked=false
    paintNoAsk()
    returnTo=document.activeElement
    quitDialog.showModal()
    // Stay is the safe default: focused, with its ring shown.
    $('quitStay').focus({focusVisible:true})
  }
  function decide(kind){
    const p=pending
    if(!p || p.decided) return
    p.decided=true
    if(noAsk.checked) void desktop.apply({askBeforeQuit:false})
    if(kind==='quit') void desktop.quit(p.id)
    else void desktop.stay(p.id)
    quitDialog.close()
  }
  $('quitGo').onclick=()=>decide('quit')
  $('quitStay').onclick=()=>decide('stay')
  // Esc = Stay; the checkbox is not saved.
  quitDialog.addEventListener('cancel',()=>{ const p=pending; if(p && !p.decided){ p.decided=true; void desktop.stay(p.id) } })
  quitDialog.addEventListener('close',()=>{
    const p=pending
    pending=null
    // Closed some other way (a disconnect closes every dialog): Stay.
    if(p && !p.decided) void desktop.stay(p.id)
    const to=returnTo; returnTo=null
    if(to?.isConnected && !to.closest('[hidden],[inert]')) to.focus()
  })

  return {quitAsk,refresh(){ paintVersion(); paintClose(); paintStartup() }}
}
