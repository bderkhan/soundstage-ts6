// Settings › Behavior (design-behavior-027): the day in order.
//   When you sign in      #bhStartup  off | open | background, read back from
//                         the OS (tray-hotkeys.mjs) each time the pane opens
//   Updates               #updateAuto auto | ask | manual, #bhUpdateRow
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
  const off=r=>disabled() || r.getAttribute('aria-disabled')==='true'
  const choose=r=>{ if(!off(r) && r.getAttribute('aria-checked')!=='true'){ set(r.dataset.value); pick(r.dataset.value) } }
  for(const r of radios) r.addEventListener('click',()=>{ choose(r); r.focus() })
  group.addEventListener('keydown',e=>{
    const i=radios.indexOf(document.activeElement)
    if(i<0 || e.altKey || e.ctrlKey || e.metaKey) return
    if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); choose(radios[i]); return }
    const n=radios.length, next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:n-1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    if(disabled()) return
    // Past an answer this copy can't give (aria-disabled).
    const step=e.key==='ArrowLeft' || e.key==='ArrowUp' || e.key==='End' ? -1 : 1
    let k=(next+n)%n
    for(let i=0;i<n && off(radios[k]);i++) k=(k+step+n)%n
    choose(radios[k]); radios[k].focus()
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

export function mountBehavior({desktop,updater,live=()=>[],inVoice=()=>false}){
  const pane=$('settingsBehavior'), dialog=$('settings')
  if(!pane) return null
  // ---------- copy that differs on Linux ----------
  if(!WINDOWS){
    $('bhSignH').textContent='When you log in'
    $('bhLead').textContent='What Soundstage does when you log in, when it opens, how it updates, when you close it and when you step away.'
    $('bhAskH').textContent='Only while you’re in voice, sharing, recording or Clip That is holding a replay. Logging out or shutting down never waits.'
    $('bhLockH').textContent='Works where your desktop reports a locked session.'
  }
  $('bhStartupNote').prepend(svg('info'))
  $('bhUpdNote').prepend(svg('info'))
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

  // ---------- Updates (wave030-expanded 2.1) ----------
  const updates=radiogroup($('updateAuto'),mode=>{ void updater.setPolicy(mode); paintVersion() })
  const version=$('bhVersion'), statusRow=$('bhUpdateRow'), go=$('bhUpdGo'), check=$('bhCheckNow'), seeNew=$('bhSeeNew'), meter=$('bhUpdMeter')
  const clock=at=>{
    const t=window.soundstageAppearance?.time?.(at) ?? new Date(at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
    return /[^\d:\s]/.test(t) ? t.replace(/^0(?=\d)/,'') : t
  }
  const when=at=>new Date(at).toDateString()===new Date().toDateString() ? `today at ${clock(at)}` : `on ${new Date(at).toLocaleDateString()}`
  const mb=(bytes,total=bytes)=>(bytes/1048576).toFixed(total<10485760 ? 1 : 0)
  const INSTALLED={nsis:'Windows installer',portable:'Windows portable app',appimage:'Linux AppImage',deb:'Debian package',source:'running from source'}
  // What this copy can do, said where you choose (SPEC 2.1 table).
  const NOTE={
    portable:['The portable app can’t update itself.','It runs from a temporary copy that Windows rebuilds each time, so nothing can be replaced while it runs. Install Soundstage with the Setup file for automatic updates.'],
    deb:['Installed with your package manager.','Soundstage can download the new .deb and open it in your software installer, but it can’t install it for you.'],
    source:['Running from source.','Update with git pull. Automatic and Download, then ask need the AppImage, the .deb or the Windows installer.'],
    unsupported:['This copy of Soundstage can’t update itself.','Install it with the Setup file, the AppImage or the .deb.'],
  }
  function paintModes(v){
    updates.set(updater.policy)
    const keeps=v?.mode==='portable' || v?.mode==='deb', none=!!v && !v.selfUpdating && !keeps, auto=$('updateAuto-auto')
    if(none) $('updateAuto').setAttribute('aria-disabled','true'); else $('updateAuto').removeAttribute('aria-disabled')
    auto.classList.toggle('is-na',keeps)
    if(keeps) auto.setAttribute('aria-disabled','true'); else auto.removeAttribute('aria-disabled')
    $('bhUpdAuto').textContent=v?.mode==='portable' ? 'Needs the installed app. See below.' : v?.mode==='deb' ? 'Installed by your package manager.'
      : 'Downloads in the background and installs when Soundstage starts. Nothing to click. Never during a call.'
    $('bhUpdAsk').textContent=v?.mode==='portable' ? 'Saves the new portable file to Downloads and tells you. You open it.' : v?.mode==='deb' ? 'Saves the new .deb to Downloads and tells you. You open it.'
      : 'Downloads in the background. You choose when to restart and install.'
    const [lead,text]=NOTE[v?.mode] ?? ['','']
    $('bhUpdNote').hidden=!lead
    $('bhUpdNoteLead').textContent=lead; $('bhUpdNoteText').textContent=text
  }
  // One sentence with real numbers, and what you can do about it. '*' marks
  // the numbers: say('ready','download',['*0.1.2',' is here.'],'restart').
  let acts=null
  function say(kind,mark,parts,act=null,{checks=false,notes=null}={}){
    statusRow.className='up-status'+(kind ? ' is-'+kind : '')
    const text=el('span',{},...parts.map(t=>t.startsWith('*') ? el('span',{class:'num',text:t.slice(1)}) : t))
    // Same words: the node stays, so a screen reader hears a change only.
    if(version.dataset.said!==kind+mark+text.textContent){ version.dataset.said=kind+mark+text.textContent; version.replaceChildren(svg(mark),text) }
    acts=act
    const ACTS={restart:['Restart and update',1],now:['Restart now',0],get:['Download and install',1],save:['Download',1],folder:['Show in folder',0],again:['Try again',0]}
    go.hidden=!act
    if(act && go.dataset.act!==act){
      const [label,primary]=ACTS[act]
      go.dataset.act=act
      go.className='oa-btn oa-btn--sm oa-btn--'+(primary ? 'primary' : 'outline')
      go.replaceChildren(...(act==='folder' ? [svg('folder-open')] : []),label)
    }
    check.hidden=!checks
    seeNew.hidden=!notes
    if(notes) seeNew.textContent=`What’s new in ${notes.replace(/^[\d.]+-/,'')}`
    $('bhWhatsNew').hidden=!!notes
    meter.hidden=mark!=='download' || !updater.view?.progress
  }
  function paintVersion(){
    const v=updater.view
    paintModes(v)
    if(!v) return say('','info',['…'])
    const r=v.release, ready=v.status==='ready' || v.status==='installing' ? v.ready : null, manual=updater.policy==='manual', me=`*${v.version}`
    const auto=updater.policy==='auto' && !r?.gaveUp && !v.installFailed
    if(v.mode==='source' && !v.test) return say('','info',['Soundstage ',me,', running from source.'])
    if(v.status==='checking') return say('','refresh',['Checking for updates…'])
    if(v.status==='downloading'){
      const p=v.progress ?? {received:0,total:0}
      say('','download',['Downloading ',`*${r?.version ?? ''}`,' · ',`*${mb(p.received,p.total)}`,' of ',`*${mb(p.total)} MB`])
      meter.firstElementChild.style.width=(p.total ? Math.floor(p.received*100/p.total) : 0)+'%'
      return
    }
    // It didn't install: at this start (Setup's exit code), or twice.
    if(v.installFailed || (v.status==='available' && r?.gaveUp)){
      const f=v.installFailed, again=ready ? 'again' : r?.installable ? 'again' : null
      return say('attn','circle-alert',[`${f?.version ?? r.version} didn’t install${f?.code ? ` (the installer stopped with code ${f.code})` : ''}. Your current version is untouched.`],again,{checks:!again})
    }
    if(ready){
      const it=`*${ready.version}`, notes=r?.newer ? ready.version : null
      if(ready.kind==='deb') return say('','download',[it,' .deb saved to Downloads. Open it to install with your software installer.'],'folder',{notes})
      if(ready.kind==='portable') return say('','download',['Soundstage ',it,' saved to Downloads.'],'folder',{notes})
      if(ready.applied) return say('ok','circle-check',['Installed ',it,' into this AppImage. Restart Soundstage to use it.'],inVoice() ? null : 'now',{notes})
      if(!auto) return say('ready','download',['Soundstage ',it,' is downloaded and ready to install.'],'restart',{notes})
      return inVoice() ? say('ready','circle-check',[it,' installs when you leave voice and quit, or the next time Soundstage starts.'],null,{notes})
        : say('ready','circle-check',[it,' installs the next time Soundstage starts.'],'now',{notes})
    }
    if(v.error){
      const at=v.failedAt ? ` at ${clock(v.failedAt)}` : '', offline=/reach GitHub|did not answer/.test(v.error), limited=/limiting update checks/.test(v.error)
      const next=manual || v.autoOffByEnv ? 'Press Check for updates to try again.' : 'Soundstage tries again within the hour, or press Check for updates.'
      return say('attn','circle-alert',[offline ? `Couldn’t reach GitHub${at}. ${next}` : limited ? `GitHub is limiting update checks from your network. ${next}`
        : /checksum|did not match|changed (on disk|while saving)/i.test(v.error) ? `The download didn’t match its checksum and was deleted. ${next}` : `Couldn’t update: ${v.error}`],null,{checks:true})
    }
    if(v.status==='available' && r?.newer){
      return r.installable ? say('ready','download',['Soundstage ',`*${r.version}`,' is available.'],v.selfUpdating ? 'get' : 'save',{notes:r.version})
        : say('','info',['Soundstage ',`*${r.version}`,` is available. ${r.reason ?? ''}`],null,{checks:true,notes:r.version})
    }
    const how=INSTALLED[v.mode] ?? v.modeLabel ?? '', at=updater.checkedAt
    if(v.status==='current' && at) return say('ok','circle-check',['Up to date. Soundstage ',me,`, ${how}. Checked ${when(at)}.`],null,{checks:true})
    say('','info',['Soundstage ',me,`, ${how}. ${v.autoOffByEnv ? 'Automatic updates are off for this run (SOUNDSTAGE_UPDATES=off).' : at ? `Last checked ${when(at)}.` : 'Not checked yet.'}`],null,{checks:true})
  }
  // "today" and voice stay true while Behavior is open.
  const repaint=()=>{ if(!pane.hidden && dialog.open) paintVersion() }
  setInterval(repaint,30000)
  document.addEventListener('soundstage:voice',repaint)
  check.onclick=()=>{ void updater.check() }
  go.onclick=()=>{
    if(acts==='folder') return void updater.reveal()
    if(acts==='get' || acts==='save') return void updater.download(acts==='get',go)
    if(acts==='again' && !updater.view?.ready) return void updater.download(true,go)
    void updater.restartNow(go)
  }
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
