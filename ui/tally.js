// Tally rack (#tally in the channel header, On Air contract-026 §6.2): steady
// bugs that say what is live in this channel. Red = on air (recording,
// broadcasting, audio to a third party), green = voice open, amber = needs
// you, plate = armed/identity. Bugs are real buttons in tab order after the
// title; each keeps its full text as aria-label when the header compacts.
//
// Feature lanes push state with tally.set(slot, state):
//   slot  'mic' | 'board' | 'clip' | 'moments' | 'rec' | 'ai' | 'safe'
//   state null/false hides the slot (mic always shows), or
//     {tone:'off'|'live'|'rec'|'attn'|'plate', text, short?, label?, icon?,
//      title?, disabled?, action?(event), className?, aria?:{'aria-*': value|null},
//      data?:{'data-*': value|null}, menu?(event) (right-click / Shift+F10)}
//   'ai' takes an array of such states, one per agent present (any owner);
//   four or more collapse into one "AI n hear" bug with a menu.
// Buttons are built once per slot and updated in place (attributes, one text
// node, one <path d>), so a press that spans an update never loses its click.
import {icon,retarget} from './icons.js'
import {streamer} from './streamer-mode.js'

const ORDER=['mic','board','clip','moments','rec','ai','safe']
// recpause: a paused recording, outlined, never filled (ui/recorder.css). Not
// 'off': a narrow header hides those, and this one must stay in sight.
const TONES=['off','live','rec','recpause','attn','plate']
const root=document.getElementById('tally')
const slots=new Map()
let menu=null

function make(slot){
  const button=document.createElement('button')
  button.type='button'
  button.className='oa-bug is-off'
  button.dataset.slot=slot
  // The mic bug shares #mic's press handling in app.js (mute-018 rules).
  if(slot==='mic') button.id='tallyMic'
  const label=document.createElement('span'), long=document.createElement('span'), short=document.createElement('span')
  label.className='lbl'; long.className='long'; short.className='short'
  label.append(long,short)
  button.append(icon('mic'),label)
  button.addEventListener('click',e=>{
    const entry=slots.get(slot)?.find(x=>x.button===button)
    entry?.state?.action?.(e)
  })
  // Optional right-click / Shift+F10 / Menu key (the AI slot's own menu).
  button.addEventListener('contextmenu',e=>{
    const entry=slots.get(slot)?.find(x=>x.button===button)
    if(typeof entry?.state?.menu!=='function') return
    e.preventDefault(); e.stopPropagation()
    entry.state.menu(e)
  })
  return {button,long,short,state:null}
}
function paint(entry,state){
  const {button,long,short}=entry
  entry.state=state
  const tone=TONES.includes(state.tone)?state.tone:'off'
  for(const t of TONES) button.classList.toggle('is-'+t,t===tone)
  retarget(button.firstElementChild,state.icon||'mic')
  const text=String(state.text??''), brief=String(state.short??text)
  if(long.textContent!==text) long.textContent=text
  if(short.textContent!==brief) short.textContent=brief
  const label=String(state.label||text)
  if(button.getAttribute('aria-label')!==label) button.setAttribute('aria-label',label)
  const title=String(state.title||label)
  if(button.title!==title) button.title=title
  const disabled=!!state.disabled
  if(button.disabled!==disabled) button.disabled=disabled
  // A slot's own look (e.g. the outlined Moments slot) and popup state.
  const extra=typeof state.className==='string'?state.className.trim():''
  if(entry.extra!==extra){
    if(entry.extra) button.classList.remove(...entry.extra.split(/\s+/))
    if(extra) button.classList.add(...extra.split(/\s+/))
    entry.extra=extra
  }
  for(const [k,v] of Object.entries(state.aria??{})){
    if(!/^aria-[a-z]+$/.test(k)) continue
    if(v===null || v===undefined) button.removeAttribute(k)
    else if(button.getAttribute(k)!==String(v)) button.setAttribute(k,String(v))
  }
  // State hooks for the slot's CSS (e.g. data-ai / data-ai-state); names
  // that were set before and are missing now are removed.
  const data=Object.fromEntries(Object.entries(state.data??{}).filter(([k,v])=>/^data-[a-z-]+$/.test(k) && v!==null && v!==undefined).map(([k,v])=>[k,String(v)]))
  for(const k of entry.data??[]) if(!(k in data)) button.removeAttribute(k)
  for(const [k,v] of Object.entries(data)) if(button.getAttribute(k)!==v) button.setAttribute(k,v)
  entry.data=Object.keys(data)
}
// Keep DOM order fixed (ORDER, then agents in the order given) without
// moving nodes that are already in place.
function place(){
  if(!root) return
  let at=root.firstElementChild
  for(const slot of ORDER) for(const {button} of slots.get(slot)||[]){
    if(button===at){ at=at.nextElementSibling; continue }
    root.insertBefore(button,at)
  }
  while(at){ const next=at.nextElementSibling; if(!at.matches('.oa-menu')) at.remove(); at=next }
}
function aiMenu(list){
  if(!root) return
  if(!menu){
    menu=document.createElement('div')
    menu.className='oa-menu'; menu.id='tallyAiMenu'; menu.popover='auto'; menu.setAttribute('role','menu')
    root.append(menu)
  }
  menu.replaceChildren(...list.map(state=>{
    const item=document.createElement('button')
    item.type='button'; item.setAttribute('role','menuitem')
    item.textContent=String(state.label||state.text||'')
    item.onclick=e=>{ menu.hidePopover(); state.action?.(e) }
    return item
  }))
}
function set(slot,state){
  if(!ORDER.includes(slot)) throw new TypeError('Unknown tally slot: '+slot)
  let list=slot==='ai' ? (Array.isArray(state)?state.filter(Boolean):state?[state]:[]) : state?[state]:[]
  if(slot==='ai' && list.length>3){
    const all=list
    aiMenu(all)
    // Paused agents keep their slot (design-ai-v2-027 §3), so count who hears.
    const hear=all.filter(s=>s.tone==='rec').length
    list=[{tone:hear?'rec':'off',icon:'bot',text:hear===all.length?`AI ${all.length} hear`:`AI ${all.length}`,short:`AI ${all.length}`,
      label:`${all.length} AI agents in this channel, ${hear} hear it: ${all.map(s=>s.text).join(', ')}`,
      action:e=>{ menu.showPopover?.({source:e.currentTarget}) }}]
  }else if(slot==='ai' && menu){ menu.remove(); menu=null }
  const have=slots.get(slot)||[]
  while(have.length<list.length) have.push(make(slot))
  have.length=list.length
  list.forEach((s,i)=>paint(have[i],s))
  if(have.length) slots.set(slot,have); else slots.delete(slot)
  place()
}

// Mic: always shown. Reflects mute/deafen/lost/transmitting from app.js.
let mic={muted:true,deaf:false,unmuting:false,lost:false,disabled:true}, talking=false, hang=0
let micActions={toggle:()=>{},undeafen:()=>{}}
function renderMic(){
  const m=mic
  const state=m.deaf?{tone:'attn',icon:'headphoneOff',text:'Deafened',label:'Deafened. Undeafen to hear and talk.',action:()=>micActions.undeafen()}
    :m.lost && m.muted?{tone:'attn',icon:'mute',text:'No mic',label:'Microphone lost. Choose one in Voice settings, then unmute.',action:()=>micActions.toggle()}
    :m.unmuting?{tone:'attn',icon:'mute',text:'Muted',label:'Cancel unmute',action:()=>micActions.toggle()}
    :m.muted?{tone:'attn',icon:'mute',text:'Muted',label:'Muted. Unmute',action:()=>micActions.toggle()}
    // Listen only (server truth, ui/talk-request.js): the tally still shows
    // real input, but never says the room hears it.
    :talking?{tone:'live',icon:'mic',text:'Mic',label:m.listen?'Microphone picking up your voice. Listen only: the room can’t hear you. Mute':'Microphone on, transmitting. Mute',action:()=>micActions.toggle()}
    :{tone:'off',icon:'mic',text:'Mic',label:m.listen?'Microphone on. Listen only: the room can’t hear you. Mute':'Microphone on. Mute',action:()=>micActions.toggle()}
  state.disabled=!!m.disabled && !m.deaf
  set('mic',state)
}

// Local recorder (ui/recorder.js owns its buttons): mirror its live state.
// open(node): its controls, at the bug.
function followRecorder(button,open){
  if(!button) return
  const clock=()=>button.querySelector('.recClock')?.textContent || ''
  const sync=()=>{
    if(!button.classList.contains('recording')){ tally.navBug('settingsTabRecording',null); return set('rec',null) }
    const time=clock(), paused=button.classList.contains('is-paused')
    tally.navBug('settingsTabRecording',paused?'Paused':'Rec',paused?'recpause':'rec')
    set('rec',{tone:paused?'recpause':'rec',icon:paused?'pause':'disc-3',text:`${paused?'Paused':'Rec'} ${time}`.trim(),short:paused?'Paused':time||'Rec',
      label:`${paused?'Recording paused':'Recording this call'}${time?(paused?' at ':', ')+time:''}. Open recording controls`,disabled:button.disabled || button.getAttribute('aria-disabled')==='true',
      aria:{'aria-haspopup':'dialog'},action:e=>open?open(e.currentTarget):button.click()})
  }
  new MutationObserver(sync).observe(button,{attributes:true,attributeFilter:['class','disabled','aria-disabled'],subtree:true,childList:true,characterData:true})
  sync()
}

// Safe: Streamer Mode. Lit (plate) whenever it is armed; while disarmed it
// shows only once the Streamer Mode lane gives it an action (tally.safe()).
let safeAction=null
function renderSafe(){
  if(streamer.armed) set('safe',{tone:'plate',icon:'shield-check',text:'Safe',label:'Streamer Mode on',action:safeAction||undefined})
  else if(safeAction) set('safe',{tone:'off',icon:'shield',text:'Safe',label:'Streamer Mode off',action:safeAction})
  else set('safe',null)
}
streamer.onchange(renderSafe)

export const tally=Object.freeze({
  set(slot,state){
    if(slot==='mic' && !state) return renderMic()
    set(slot,state)
  },
  // app.js: current voice controls ({muted, deaf, unmuting, lost, disabled, listen}).
  mic(next){ mic={...mic,...next}; renderMic() },
  // app.js: one call per transmitted voice frame; clears 260 ms after the last.
  talking(){
    clearTimeout(hang)
    hang=setTimeout(()=>{ talking=false; renderMic() },260)
    if(!talking){ talking=true; renderMic() }
  },
  micActions(actions){ micActions={...micActions,...actions} },
  followRecorder,
  // Streamer Mode lane: the Safe bug's click (toggle), or null.
  safe(action){ safeAction=typeof action==='function'?action:null; renderSafe() },
  // A live bug on a Settings nav item (Rec on Clip That, Hears on AI agents).
  // tone: 'rec' (default, others are told) or 'plate' (armed, only you).
  navBug(tabId,text,tone='rec'){
    const tab=document.getElementById(tabId)
    if(!tab) return
    let bug=tab.querySelector(':scope>.oa-bug')
    if(!text){ bug?.remove(); return }
    if(!bug){ bug=document.createElement('span'); tab.append(bug) }
    const cls='oa-bug is-'+(TONES.includes(tone)?tone:'rec')
    if(bug.className!==cls) bug.className=cls
    if(bug.textContent!==text) bug.textContent=text
  },
  get node(){ return root },
  slot(slot){ return slots.get(slot)?.[0]?.button || null },
  reset(){
    clearTimeout(hang); talking=false
    for(const slot of ['board','clip','moments','ai']) set(slot,null)
    mic={muted:true,deaf:false,unmuting:false,lost:false,disabled:true}
    renderMic()
  }
})
renderMic()
renderSafe()
