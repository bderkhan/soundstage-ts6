// Automatic updates on the Home shell (wave028-ux §3.11, U3): the rail's
// update button once a verified update is ready, one "is ready" toast per
// version and run, and an "Updated to v…" toast after an update installed.
// The work itself is main's (updater.mjs); this file only shows
// ui/updater.js's view.
//
// The ready toast (QA MEDIUM-2) shows only on plain Home: not on the
// first-run form (it would cover Join), not in the connected shell (it would
// cover the composer), never while in voice and never over a dialog. It has a
// close button, hides by itself after 20 s (longer while you point at or
// focus it) and goes as soon as you leave Home or join voice. The rail button
// stays until the update is installed.
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const ic=name=>{ const s=icon(name); s.classList.add('ic'); return s }
const SHOW_MS=20000, AFTER_MS=6000

// inVoice(): true while in a voice channel. notes(from): the Updates dialog.
export function mountUpdateHome({api,updater,inVoice,say,warn}){
  const button=$('updateReady'), toast=$('updateToast'), done=$('updatedToast')
  let toasted=null, updatedShown=false, doneTimer=0, hideTimer=0, held=false
  button.append(ic('arrow-down-to-line'))
  $('updateToastIcon').append(ic('arrow-down-to-line'))
  $('updateToastClose').append(ic('close'))
  $('updatedToastIcon').append(ic('circle-check'))
  // What this build can do with a ready update.
  const kind=v=>v?.ready?.kind==='deb'?'deb':v?.ready?.kind==='portable'?'portable':'self'
  function ready(v){ return (v?.status==='ready' || v?.status==='installing') && v.ready ? v.ready : null }
  // Plain Home, nothing in the way, not in voice.
  const roomy=()=>document.querySelector('main')?.dataset.sh==='home' && $('homeFirst').hidden && !inVoice() && !document.querySelector('dialog[open]')
  function hide(){
    clearTimeout(hideTimer)
    if(toast.hidden) return
    const had=toast.contains(document.activeElement)
    toast.hidden=true
    if(had) button.focus()
  }
  function paint(v=updater.view){
    const r=ready(v)
    button.hidden=!r
    if(!r){ hide(); return }
    const k=kind(v)
    button.setAttribute('aria-label',k==='deb'?`v${r.version} is downloaded. Show how to install it`:k==='portable'?`Open v${r.version}`:`Restart to update to v${r.version}`)
    button.dataset.tipName=`Update ready: v${r.version}`
    button.dataset.tipLine=k==='deb'?'Downloaded and checked. Click for the install command.'
      :k==='portable'?'This portable copy can’t replace itself. Click to open the new one, saved next to it.'
      :r.applied?'Installed. Restart Soundstage to use the new version.'
      :'Click to restart now. Otherwise it installs when you quit Soundstage.'
    // One toast per version and run, only where it covers nothing.
    if(toasted!==r.version && roomy()) showToast(r,k)
    else if(!toast.hidden && !roomy()) hide()
  }
  function showToast(r,k){
    toasted=r.version
    $('updateToastTitle').textContent=`Soundstage v${r.version} is ready`
    $('updateToastText').textContent=k==='deb'?'Debian packages install with your package manager. The file is downloaded and checked.'
      :k==='portable'?'This portable copy can’t replace itself. The new one is saved next to it, checked. Open it to switch.'
      :r.applied?'Installed. Restart Soundstage to use the new version.'
      :'Downloaded and checked. It installs when you quit Soundstage, or now if you restart.'
    $('updateToastRestart').textContent=k==='deb'?'Copy install command':k==='portable'?'Open new version':'Restart now'
    $('updateToastNotes').textContent=k==='self'?'What’s new':'Show in folder'
    toast.dataset.kind=k
    toast.hidden=false
    held=false
    clearTimeout(hideTimer)
    hideTimer=setTimeout(hide,SHOW_MS)
  }
  // Pointing at or focusing the toast keeps it; leaving gives a few seconds.
  const hold=()=>{ held=true; clearTimeout(hideTimer) }
  const release=()=>{ if(!held) return; held=false; clearTimeout(hideTimer); if(!toast.hidden) hideTimer=setTimeout(hide,AFTER_MS) }
  toast.addEventListener('pointerenter',hold)
  toast.addEventListener('pointerleave',()=>{ if(!toast.contains(document.activeElement)) release() })
  toast.addEventListener('focusin',hold)
  toast.addEventListener('focusout',e=>{ if(!toast.contains(e.relatedTarget) && !toast.matches(':hover')) release() })
  async function copyCommand(){
    const text=updater.view?.ready?.command ?? ''
    try { await navigator.clipboard.writeText(text); say('Install command copied.') } catch { warn('Could not copy the install command. It is in Updates.') }
  }
  $('updateToastClose').onclick=()=>{ hide(); button.focus() }
  $('updateToastRestart').onclick=()=>{
    hide()
    if(toast.dataset.kind==='deb') return void copyCommand()
    updater.restartNow(button)
  }
  $('updateToastNotes').onclick=async()=>{
    hide()
    if(toast.dataset.kind==='self') return void updater.open(button)
    const r=await api.updater('reveal').catch(()=>null)
    if(r?.error) warn(r.error)
  }
  toast.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.stopPropagation(); hide(); button.focus() } })
  button.onclick=()=>{
    const v=updater.view
    if(kind(v)==='deb') return void updater.open(button)
    updater.restartNow(button)
  }
  // "Updated to v…" after an update: 8 s, or gone on any interaction. Same
  // placement rule as the ready toast (design N1): only on plain Home, never
  // over the first-run form; held back until then.
  let updatedFor=null, hideDone=()=>{}
  function updated(v){
    if(updatedShown || !(v?.updatedFrom || updatedFor)) return
    if(v?.updatedFrom) updatedFor=v
    if(!roomy()) return
    v=updatedFor
    updatedShown=true
    $('updatedToastTitle').textContent=`Updated to v${v.version}`
    done.hidden=false
    const gone=e=>{
      if(e && done.contains(e.target)) return
      clearTimeout(doneTimer); done.hidden=true
      removeEventListener('pointerdown',gone,true); removeEventListener('keydown',gone,true)
    }
    hideDone=()=>gone()
    doneTimer=setTimeout(gone,8000)
    setTimeout(()=>{ addEventListener('pointerdown',gone,true); addEventListener('keydown',gone,true) },0)
    $('updatedToastNotes').onclick=()=>{ gone(); void updater.open(button) }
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
