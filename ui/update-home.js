// Updates on the Home shell (wave030-expanded 2.1): the rail's update button
// and a toast, only when a verified update waits for you, and an "Updated
// to…" toast after an update installed (What's new, when this version has
// notes, says it instead). The work itself is main's (updater.mjs); this file
// only shows ui/updater.js's view.
//
// Who is asked (one toast per version and run):
//   Automatic            nobody, and no rail button: it installs itself.
//   Download, then ask   "Restart and update" or "Later". It stays until you
//                        choose, and asks again the next time it opens.
//   Manual               the rail button, once you downloaded it.
//   Portable, Debian     the new file is in Downloads: Show in folder.
// The toast shows on plain Home: not on the first-run form (it would cover
// Join), never while in voice and never over a dialog (QA MEDIUM-2). Leaving
// Home puts it away; it comes back until you have answered. The rail button
// stays until the update is installed.
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const ic=name=>{ const s=icon(name); s.classList.add('ic'); return s }
const SHOW_MS=20000, AFTER_MS=6000

// inVoice(): true while in a voice channel.
export function mountUpdateHome({updater,whatsNew,inVoice,warn}){
  const button=$('updateReady'), toast=$('updateToast'), done=$('updatedToast')
  let toasted=null, updatedShown=false, doneTimer=0, hideTimer=0, held=false
  const later=$('updateToastLater')
  button.append(ic('download'))
  $('updateToastIcon').append(ic('download'))
  $('updateToastClose').append(ic('close'))
  $('updatedToastIcon').append(ic('circle-check'))
  // What this build can do with a ready update, and whether it waits for you.
  const kind=v=>v?.ready?.kind==='deb'?'deb':v?.ready?.kind==='portable'?'portable':'self'
  const waits=v=>kind(v)!=='self' || v.policy!=='auto' || !!v.release?.gaveUp || !!v.installFailed
  const asks=v=>v.policy==='ask'
  function ready(v){ return (v?.status==='ready' || v?.status==='installing') && v.ready ? v.ready : null }
  // Plain Home, nothing in the way, not in voice.
  const roomy=()=>document.querySelector('main')?.dataset.sh==='home' && !$('homePane').hidden && $('homeFirst').hidden && !inVoice() && !document.querySelector('dialog[open]')
  function hide(){
    clearTimeout(hideTimer)
    if(toast.hidden) return
    const had=toast.contains(document.activeElement)
    toast.hidden=true
    if(had) button.focus()
  }
  const saved=(k,r)=>k==='deb' ? `${r.version} .deb is saved to Downloads. Open it to install with your software installer.` : `${r.version} is saved to Downloads. Open it to switch to it.`
  function paint(v=updater.view){
    const r=ready(v)
    button.hidden=!r || !waits(v)
    if(button.hidden){ hide(); return }
    const k=kind(v), line=k!=='self'?saved(k,r):`${r.version} is downloaded. Click to restart and update.`
    button.setAttribute('aria-label',`Update ready. ${line}`)
    button.dataset.tipName='Update ready'
    button.dataset.tipLine=line
    if(!asks(v)){ hide(); return }
    // One toast per version and run, only where it covers nothing.
    if(!toast.hidden && !roomy()){ hide(); if(k==='self') toasted=null }
    else if(toasted!==r.version && roomy()) showToast(r,k)
  }
  function showToast(r,k){
    toasted=r.version
    $('updateToastText').textContent=k!=='self'?`Soundstage ${saved(k,r)}`
      :`Soundstage ${r.version} is downloaded. Restart to install it. Takes about 10 seconds.`
    $('updateToastRestart').textContent=k!=='self'?'Show in folder':'Restart and update'
    toast.dataset.kind=k
    toast.hidden=false
    held=false
    clearTimeout(hideTimer)
    if(k!=='self') hideTimer=setTimeout(hide,SHOW_MS)
  }
  // Pointing at or focusing the toast keeps it; leaving gives a few seconds.
  const hold=()=>{ held=true; clearTimeout(hideTimer) }
  const release=()=>{ if(!held || toast.dataset.kind==='self') return; held=false; clearTimeout(hideTimer); if(!toast.hidden) hideTimer=setTimeout(hide,AFTER_MS) }
  toast.addEventListener('pointerenter',hold)
  toast.addEventListener('pointerleave',()=>{ if(!toast.contains(document.activeElement)) release() })
  toast.addEventListener('focusin',hold)
  toast.addEventListener('focusout',e=>{ if(!toast.contains(e.relatedTarget) && !toast.matches(':hover')) release() })
  async function act(){
    if(kind(updater.view)==='self') return void updater.restartNow(button)
    const r=await updater.reveal()
    if(r?.error) warn(r.error)
  }
  later.onclick=$('updateToastClose').onclick=()=>{ hide(); button.focus() }
  $('updateToastRestart').onclick=()=>{ hide(); void act() }
  toast.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.stopPropagation(); hide(); button.focus() } })
  button.onclick=()=>void act()
  // "Updated to…" after an update: 8 s, or gone on any interaction. Same
  // placement rule as the ready toast (design N1): only on plain Home, never
  // over the first-run form; held back until then.
  let updatedFor=null, hideDone=()=>{}
  function updated(v){
    // What's New says it, with what changed.
    if(v?.whatsNew) updatedShown=true
    if(updatedShown || !(v?.updatedFrom || updatedFor)) return
    if(v?.updatedFrom) updatedFor=v
    if(!roomy()) return
    v=updatedFor
    updatedShown=true
    $('updatedToastTitle').textContent=`Updated to ${v.version}`
    done.hidden=false
    const gone=e=>{
      if(e && done.contains(e.target)) return
      clearTimeout(doneTimer); done.hidden=true
      removeEventListener('pointerdown',gone,true); removeEventListener('keydown',gone,true)
    }
    hideDone=()=>gone()
    doneTimer=setTimeout(gone,8000)
    setTimeout(()=>{ addEventListener('pointerdown',gone,true); addEventListener('keydown',gone,true) },0)
    $('updatedToastNotes').onclick=()=>{ gone(); void whatsNew.open() }
  }
  updater.onView(v=>{ paint(v); updated(v) })
  // Leaving Home, joining voice, or a dialog: the toast goes at once; a toast
  // held back shows when you are back on plain Home.
  const again=()=>{ paint(); updated(null); if(!done.hidden && !roomy()) hideDone() }
  document.addEventListener('soundstage:shell',again)
  document.addEventListener('soundstage:voice',again)
  setInterval(()=>{ if(toasted!==ready(updater.view)?.version || !toast.hidden || (updatedFor && !updatedShown)) again() },2000)
  paint()
  return {paint}
}
