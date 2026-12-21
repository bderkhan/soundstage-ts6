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
  ['Feedback & Cues',[['mute','Mute'],['unmute','Unmute'],['deafen','Deafen'],['undeafen','Undeafen'],['pttOn','PTT press'],['pttOff','PTT release'],['recordStart','Record start'],['recordStop','Record stop'],['recordPause','Record pause'],['recordResume','Record resume']]]
]
const NAMES={...Object.fromEntries(GROUPS.flatMap(([,rows])=>rows)),announce:'Join announcement'}
const ANNOUNCE_TYPES='MP3, WAV, OGG or Opus'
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
  const custom=!!s, voice=event==='announce'
  row.source.textContent=custom ? s.label : voice ? 'Built-in voice' : 'Built-in'
  row.source.title=custom ? (s.broken ? `${s.label} could not be played; the built-in ${voice?'voice':'sound'} plays instead.` : `${s.label} · ${Math.max(1,Math.round(s.size/1024))} KB`) : voice ? '“Someone has joined the voice channel”' : 'Built-in sound of the current theme'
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

// The bundled announcement voice, loaded once when it is first needed.
let voiceJob=null
function loadVoice(){
  if(!api || chimes.hasBuiltIn('announce')) return Promise.resolve(true)
  voiceJob??=(async()=>{
    try {
      const r=await api('builtin','announce')
      if(!r?.value?.bytes) return false
      chimes.setBuiltIn('announce',await decodeSound(r.value.bytes,'announce'))
      return true
    } catch { return false } finally { voiceJob=null }
  })()
  return voiceJob
}
// A decoded file is handed to chimes.js; anything else falls back silently.
async function install(event,value){
  const buffer=await decodeSound(value.bytes,event)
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
      // Withdrawn: main puts back the sound it replaced (if any).
      const back=await api('clear',event,{rejected:true}).catch(()=>null)
      stored.delete(event); chimes.setCustom(event,null)
      if(back?.value?.restored){
        const again=await api('load',event).catch(()=>null)
        if(again?.value) await install(event,again.value).catch(()=>{})
      }
      const voice=event==='announce'
      const keep=stored.has(event) ? ` ${stored.get(event).label} is still used.` : ''
      return say((e?.message==='long' ? `${r.value.label} is longer than ${voice?10:5} seconds. Choose a shorter sound.` : `${r.value.label} could not be played. Choose ${voice?`an ${ANNOUNCE_TYPES}`:'a WAV, OGG or MP3'} sound.`)+keep,true)
    }
    const trimmed=(event==='pttOn' || event==='pttOff') && buffer.duration>CLICK_SECONDS+.001
    say(event==='announce' ? `Joins are now announced with ${r.value.label}${chimes.announce?'':' once you turn the announcement on'}.` :
      `${NAMES[event]} now plays ${r.value.label}.`+(trimmed?` Only its first ${CLICK_SECONDS} s plays, so push-to-talk stays crisp.`:''))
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
    say(event==='announce' ? 'Joins are announced with the built-in voice again.' : `${NAMES[event]} uses the built-in sound again.`)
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
  const voice=event==='announce'
  const source=el('span',{class:'spSource',id:`spSource-${event}`,text:voice?'Built-in voice':'Built-in'})
  const play=el('button',{type:'button',class:'spPlay',id:`spPlay-${event}`,text:'Play','aria-label':`Play ${name} sound`})
  const choose_=el('button',{type:'button',class:'spChoose',id:`spChoose-${event}`,text:voice?'Choose clip…':'Choose…','aria-label':voice?'Choose your own join announcement clip':`Choose a custom ${name} sound`})
  const reset_=el('button',{type:'button',class:'spReset spOff',id:`spReset-${event}`,text:'Reset','aria-label':voice?'Reset the join announcement to the built-in voice':`Reset ${name} to the built-in sound`,disabled:true})
  const node=el('li',{class:'spRow','data-event':event},el('span',{class:'spName',text:name}),source,play,choose_,reset_)
  play.addEventListener('click',async()=>{
    if(voice && !chimes.hasCustom(event) && !(await loadVoice())) return say('The built-in voice could not be loaded.',true)
    const why=chimes.sample(event); say(why,!!why)
  })
  choose_.addEventListener('click',()=>void choose(event))
  reset_.addEventListener('click',()=>void reset(event))
  rows.set(event,{node,source,play,choose:choose_,reset:reset_})
  return node
}
// While joins are announced the Channel join sound doesn't play: say so on
// its row, so a custom join sound doesn't look broken.
function joinNote(){
  const r=rows.get('join')
  if(!r) return
  r.off??=el('p',{class:'spRowNote',id:'spJoinNote',text:'Not played while joins are announced.'})
  if(!r.off.isConnected) r.node.append(r.off)
  r.off.hidden=!chimes.announce
}
// Join announcement (owner direction 2026-12-19, off by default): a spoken
// clip instead of the join chime when someone joins your channel.
function announceGroup(){
  const box=el('input',{type:'checkbox',id:'joinAnnounce',checked:chimes.announce})
  box.addEventListener('change',async()=>{
    chimes.announce=box.checked
    joinNote()
    if(!box.checked) return say('Joins play the join chime again.')
    const ready=chimes.hasCustom('announce') || await loadVoice()
    say(ready ? `Someone joining your channel is announced${chimes.hasCustom('announce')?` with ${stored.get('announce')?.label ?? 'your clip'}`:''}.` : 'The built-in voice could not be loaded; joins play the chime.',!ready)
  })
  return el('div',{class:'spGroup spAnnounce'},
    el('h4',{class:'spGroupTitle',text:'Join announcement'}),
    el('label',{class:'qolCheck spToggle'},box,'Announce people joining your channel',
      el('small',{text:`Plays “Someone has joined the voice channel” instead of the join chime. To use your own clip, choose one below: ${ANNOUNCE_TYPES}, up to 1 MB and 10 s.`})),
    el('ul',{class:'spList','aria-label':'Join announcement clip'},row('announce','Announcement')))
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
    announceGroup(),
    ...GROUPS.map(([title,list])=>el('div',{class:'spGroup'},el('h4',{class:'spGroupTitle',text:title}),el('ul',{class:'spList','aria-label':`${title} sounds`},...list.map(([event,name])=>row(event,name))))),
    el('div',{class:'spFoot'},note,resetAll))
  const after=document.getElementById('notifyLevel')
  if(after) after.after(card); else pane.append(card)
  renderAll()
  joinNote()
}
mount()
void restore()
if(chimes.announce) void loadVoice()
