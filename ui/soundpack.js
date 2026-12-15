// Sound Pack & Custom Sounds (Settings > Notifications & Chat): the built-in
// sound theme (soundstage.qol.v1 soundTheme) and one optional custom local
// file per sound event. The main process (sounds.mjs) opens the file chooser,
// checks and stores the file; this page only ever names an event and sees the
// file's display name and size, never a path. Each custom file is decoded
// once here (no audio device is opened for that) and handed to chimes.js,
// which falls back to the theme's sound whenever a custom one cannot play.
// Built with DOM nodes and textContent only.
import {chimes,decodeSound,themeNames,customEvents,CLICK_SECONDS} from './chimes.js'

const THEMES={soundstage:['Soundstage','Warm chimes'],classic:['Classic','Crisp retro blips'],minimal:['Minimal','One quiet tick']}
const GROUPS=[
  ['Notifications',[['dm','DM'],['mention','Mention'],['server','Server'],['poke','Poke'],['join','Channel join'],['leave','Channel leave']]],
  ['Feedback & Cues',[['mute','Mute'],['unmute','Unmute'],['deafen','Deafen'],['undeafen','Undeafen'],['pttOn','PTT press'],['pttOff','PTT release'],['recordStart','Record start'],['recordStop','Record stop']]]
]
const NAMES=Object.fromEntries(GROUPS.flatMap(([,rows])=>rows))
const api=window.stage?.sounds
// event -> {label, size, broken}: what is stored (and decoded) for it.
const stored=new Map()
const rows=new Map()
let note, resetAll, busy=false

function el(tag,props={},...children){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(k==='class') node.className=v
    else if(k==='text') node.textContent=v
    else if(k in node) node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...children)
  return node
}
const say=(text,bad=false)=>{ if(!note) return; note.textContent=text; note.classList.toggle('spBad',bad) }

function render(event){
  const row=rows.get(event), s=stored.get(event)
  if(!row) return
  const custom=!!s
  row.source.textContent=custom ? s.label : 'Built-in'
  row.source.title=custom ? (s.broken ? `${s.label} could not be played; the built-in sound plays instead.` : `${s.label} · ${Math.max(1,Math.round(s.size/1024))} KB`) : 'Built-in sound of the current theme'
  row.source.classList.toggle('spCustom',custom && !s.broken)
  row.source.classList.toggle('spBroken',custom && !!s.broken)
  row.reset.disabled=!custom || busy
  row.reset.classList.toggle('spOff',!custom)
  row.choose.disabled=busy
  row.node.classList.toggle('isCustom',custom)
  const any=stored.size>0
  resetAll.disabled=!any || busy
  resetAll.hidden=!any
}
const renderAll=()=>{ for(const event of rows.keys()) render(event) }
function setBusy(on){ busy=on; renderAll() }

// A decoded file is handed to chimes.js; anything else falls back silently.
async function install(event,value){
  const buffer=await decodeSound(value.bytes)
  chimes.setCustom(event,buffer,value.label)
  stored.set(event,{label:value.label,size:value.size,broken:false,seconds:buffer.duration})
  return buffer
}
async function restore(){
  if(!api) return
  let list
  try { list=await api('list') } catch { return }
  for(const {event,label,size} of list?.value ?? []){
    if(!customEvents.includes(event)) continue
    let r
    try { r=await api('load',event) } catch { r=null }
    if(!r?.value){ stored.delete(event); chimes.setCustom(event,null); render(event); continue }
    try { await install(event,r.value) }
    catch {
      // Stored but unusable now (for example damaged): the theme's sound plays.
      chimes.setCustom(event,null)
      stored.set(event,{label:r.value.label ?? label,size:r.value.size ?? size,broken:true})
    }
    render(event)
  }
}

async function choose(event){
  if(!api || busy) return
  // The request leaves synchronously inside the click (live user gesture).
  const request=api('pick',event)
  setBusy(true); say('')
  try {
    const r=await request
    if(r?.error) return say(r.error,true)
    if(!r?.value) return say('')
    let buffer
    try { buffer=await install(event,r.value) }
    catch(e) {
      await api('clear',event,{rejected:true}).catch(()=>{})
      stored.delete(event); chimes.setCustom(event,null)
      return say(e?.message==='long' ? `${r.value.label} is longer than 5 seconds. Choose a shorter sound.` : `${r.value.label} could not be played. Choose a WAV, OGG or MP3 sound.`,true)
    }
    const trimmed=(event==='pttOn' || event==='pttOff') && buffer.duration>CLICK_SECONDS+.001
    say(`${NAMES[event]} now plays ${r.value.label}.`+(trimmed?` Only its first ${CLICK_SECONDS} s plays, so push-to-talk stays crisp.`:''))
  } finally { setBusy(false) }
}
async function reset(event){
  if(!api || busy || !stored.has(event)) return
  const request=api('clear',event)
  setBusy(true)
  try {
    const r=await request
    if(r?.error) return say(r.error,true)
    stored.delete(event); chimes.setCustom(event,null)
    say(`${NAMES[event]} uses the built-in sound again.`)
  } finally { setBusy(false) }
}
async function resetEverything(){
  if(!api || busy || !stored.size) return
  const request=api('clear-all')
  setBusy(true)
  try {
    const r=await request
    if(r?.error) return say(r.error,true)
    for(const event of [...stored.keys()]){ stored.delete(event); chimes.setCustom(event,null) }
    say('All sounds use the built-in theme again.')
  } finally { setBusy(false) }
}

function themePicker(){
  const group=el('div',{class:'spThemes',role:'radiogroup','aria-labelledby':'soundThemeLabel'})
  for(const name of themeNames){
    const [title,hint]=THEMES[name]
    const input=el('input',{type:'radio',name:'soundTheme',id:`soundTheme-${name}`,value:name,class:'spRadio',checked:chimes.theme===name})
    input.addEventListener('change',()=>{
      if(!input.checked) return
      chimes.theme=name
      const why=chimes.sample('theme','theme')
      say(why || `${title} theme. Custom sounds you chose still play.`,!!why)
    })
    group.append(input,el('label',{htmlFor:`soundTheme-${name}`,class:'spSeg'},el('span',{class:'spSegName',text:title}),el('span',{class:'spSegHint',text:hint})))
  }
  return group
}
function row(event,name){
  const source=el('span',{class:'spSource',id:`spSource-${event}`,text:'Built-in'})
  const play=el('button',{type:'button',class:'spPlay',id:`spPlay-${event}`,text:'Play','aria-label':`Play ${name} sound`})
  const choose_=el('button',{type:'button',class:'spChoose',id:`spChoose-${event}`,text:'Choose…','aria-label':`Choose a custom ${name} sound`})
  const reset_=el('button',{type:'button',class:'spReset spOff',id:`spReset-${event}`,text:'Reset','aria-label':`Reset ${name} to the built-in sound`,disabled:true})
  const node=el('li',{class:'spRow','data-event':event},el('span',{class:'spName',text:name}),source,play,choose_,reset_)
  play.addEventListener('click',()=>{ const why=chimes.sample(event); say(why,!!why) })
  choose_.addEventListener('click',()=>void choose(event))
  reset_.addEventListener('click',()=>void reset(event))
  rows.set(event,{node,source,play,choose:choose_,reset:reset_})
  return node
}
function mount(){
  const pane=document.getElementById('settingsChat')
  if(!pane || document.getElementById('soundPack')) return
  note=el('p',{id:'soundPackState',role:'status'})
  resetAll=el('button',{type:'button',id:'soundPackResetAll',text:'Reset all custom sounds',hidden:true,disabled:true})
  resetAll.addEventListener('click',()=>void resetEverything())
  const card=el('section',{id:'soundPack',class:'settingsCard soundPack','aria-labelledby':'soundPackTitle'},
    el('b',{id:'soundPackTitle',text:'Sound Pack & Custom Sounds'}),
    el('p',{class:'settingsHint',text:'Choose a built-in theme, or a short WAV, OGG or MP3 (up to 512 KB and 5 s) for any sound. Sounds play on your voice speakers and follow deafen, Quiet mode and Notification volume.'}),
    el('div',{class:'spThemeRow'},el('span',{id:'soundThemeLabel',class:'spLabel',text:'Sound theme'}),themePicker()),
    ...GROUPS.map(([title,list])=>el('div',{class:'spGroup'},el('h4',{class:'spGroupTitle',text:title}),el('ul',{class:'spList','aria-label':`${title} sounds`},...list.map(([event,name])=>row(event,name))))),
    el('div',{class:'spFoot'},note,resetAll))
  const after=document.getElementById('notifyLevel')
  if(after) after.after(card); else pane.append(card)
  renderAll()
}
mount()
void restore()
