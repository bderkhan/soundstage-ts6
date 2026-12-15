// Automatic updates on the Home shell (wave028-ux §3.11, U3): the rail's
// update button once a verified update is ready, one "is ready" toast per
// version and run (Home or browsing only, never while in voice), and an
// "Updated to v…" toast after an update installed. The work itself is
// main's (updater.mjs); this file only shows ui/updater.js's view.
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const ic=name=>{ const s=icon(name); s.classList.add('ic'); return s }

// inVoice(): true while in a voice channel. notes(from): the Updates dialog.
export function mountUpdateHome({api,updater,inVoice,say,warn}){
  const button=$('updateReady'), toast=$('updateToast'), done=$('updatedToast')
  let toasted=null, updatedShown=false, doneTimer=0
  button.append(ic('arrow-down-to-line'))
  $('updateToastIcon').append(ic('arrow-down-to-line'))
  $('updatedToastIcon').append(ic('circle-check'))
  // What this build can do with a ready update.
  const kind=v=>v?.ready?.kind==='deb'?'deb':v?.ready?.kind==='portable'?'portable':'self'
  function ready(v){ return (v?.status==='ready' || v?.status==='installing') && v.ready ? v.ready : null }
  function paint(v=updater.view){
    const r=ready(v)
    button.hidden=!r
    if(!r){ if(!toast.hidden) toast.hidden=true; return }
    const k=kind(v)
    button.setAttribute('aria-label',k==='deb'?`v${r.version} is downloaded. Show how to install it`:k==='portable'?`Open v${r.version}`:`Restart to update to v${r.version}`)
    button.dataset.tipName=`Update ready: v${r.version}`
    button.dataset.tipLine=k==='deb'?'Downloaded and checked. Click for the install command.'
      :k==='portable'?'This portable copy can’t replace itself. Click to open the new one, saved next to it.'
      :'Click to restart now. Otherwise it installs next time Soundstage starts.'
    // One toast per version and run, never while in voice.
    if(toasted!==r.version && !inVoice()) showToast(v,r,k)
  }
  function showToast(v,r,k){
    toasted=r.version
    $('updateToastTitle').textContent=`Soundstage v${r.version} is ready`
    $('updateToastText').textContent=k==='deb'?'Debian packages install with your package manager. The file is downloaded and checked.'
      :k==='portable'?'This portable copy can’t replace itself. The new one is saved next to it, checked. Open it to switch.'
      :'Downloaded and checked. It installs the next time Soundstage starts, or now if you restart.'
    $('updateToastRestart').textContent=k==='deb'?'Copy install command':k==='portable'?'Open new version':'Restart now'
    $('updateToastNotes').textContent=k==='self'?'What’s new':'Show in folder'
    toast.dataset.kind=k
    toast.hidden=false
  }
  async function copyCommand(){
    const text=updater.view?.ready?.command ?? ''
    try { await navigator.clipboard.writeText(text); say('Install command copied.') } catch { warn('Could not copy the install command. It is in Updates.') }
  }
  $('updateToastRestart').onclick=()=>{
    toast.hidden=true
    if(toast.dataset.kind==='deb') return void copyCommand()
    updater.restartNow(button)
  }
  $('updateToastNotes').onclick=async()=>{
    toast.hidden=true
    if(toast.dataset.kind==='self') return void updater.open(button)
    const r=await api.updater('reveal').catch(()=>null)
    if(r?.error) warn(r.error)
  }
  toast.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.stopPropagation(); toast.hidden=true; button.focus() } })
  button.onclick=()=>{
    const v=updater.view
    if(kind(v)==='deb') return void updater.open(button)
    updater.restartNow(button)
  }
  // "Updated to v…" after an update: 8 s, or gone on any interaction.
  function updated(v){
    if(updatedShown || !v?.updatedFrom) return
    updatedShown=true
    $('updatedToastTitle').textContent=`Updated to v${v.version}`
    done.hidden=false
    const hide=e=>{
      if(e && done.contains(e.target)) return
      clearTimeout(doneTimer); done.hidden=true
      removeEventListener('pointerdown',hide,true); removeEventListener('keydown',hide,true)
    }
    doneTimer=setTimeout(hide,8000)
    setTimeout(()=>{ addEventListener('pointerdown',hide,true); addEventListener('keydown',hide,true) },0)
    $('updatedToastNotes').onclick=()=>{ hide(); void updater.open(button) }
  }
  updater.onView(v=>{ paint(v); updated(v) })
  // A toast held back while in voice shows once you leave voice.
  setInterval(()=>{ if(toasted!==ready(updater.view)?.version) paint() },5000)
  paint()
  return {paint}
}
