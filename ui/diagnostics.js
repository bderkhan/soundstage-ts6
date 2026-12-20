// Connection Info popover, presence (Away, priority speaker) badges and
// controls, configurable in-app push-to-talk key and the keyboard shortcuts
// sheet. Connection figures are fetched only while the popover is open.
import {icon} from './icons.js'
import {hotkeys} from './hotkeys.js'
const $=id=>document.getElementById(id)
const el=(tag,text='',cls='')=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n}
const NS='http://www.w3.org/2000/svg'
const shapes={
  moon:'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  priority:'M3 10v4h3l6 5V5L6 10zM16 8a5 5 0 0 1 0 8M19 11h3M19 7l2-2M19 17l2 2',
  commander:'M12 3l2.6 5.5 6 .8-4.4 4.2 1.1 6L12 16.6 6.7 19.5l1.1-6-4.4-4.2 6-.8z',
  record:'M12 7a5 5 0 1 1 0 10 5 5 0 1 1 0-10',
}
function shape(name){
  const svg=document.createElementNS(NS,'svg'), path=document.createElementNS(NS,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('class','ssGlyph')
  path.setAttribute('d',shapes[name]); svg.append(path)
  return svg
}
const editable=t=>t instanceof HTMLElement && (t.isContentEditable || t.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]),textarea,select'))

// ---------- push-to-talk key ----------
const PTT_STORE='soundstage.ptt.v1', PTT_DEFAULT='ControlRight'
const names={ControlRight:'Right Ctrl',ControlLeft:'Left Ctrl',AltRight:'Right Alt',AltLeft:'Left Alt',ShiftRight:'Right Shift',ShiftLeft:'Left Shift',
  MetaLeft:'Left Super',MetaRight:'Right Super',Space:'Space',CapsLock:'Caps Lock',Backquote:'`',Minus:'-',Equal:'=',BracketLeft:'[',BracketRight:']',
  Backslash:'\\',Semicolon:';',Quote:"'",Comma:',',Period:'.',Slash:'/',Insert:'Insert',Delete:'Delete',Home:'Home',End:'End',PageUp:'Page Up',
  PageDown:'Page Down',Pause:'Pause',ScrollLock:'Scroll Lock',ContextMenu:'Menu',Backspace:'Backspace',Enter:'Enter',
  ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',NumpadEnter:'Numpad Enter'}
export function keyName(code){
  if(names[code]) return names[code]
  if(/^Key[A-Z]$/.test(code)) return code.slice(3)
  if(/^Digit\d$/.test(code)) return code.slice(5)
  if(/^Numpad/.test(code)) return 'Numpad '+code.slice(6)
  return code
}
const valid=code=>typeof code==='string' && /^[A-Za-z0-9]{1,24}$/.test(code) && !['Escape','Tab','Unidentified'].includes(code)
let pttCode=(()=>{try{const v=localStorage.getItem(PTT_STORE);return valid(v)?v:PTT_DEFAULT}catch{return PTT_DEFAULT}})()
// The live push-to-whisper key (wired by the app): one key never does both.
let whisperCode=()=>null
// Keys that type text don't transmit while you're typing in a text field.
const typing=e=>editable(e.target) && (e.key?.length===1 || ['Enter','Backspace','Delete','Space'].includes(e.code))
export const ptt={
  get code(){return pttCode},
  get label(){return keyName(pttCode)},
  matches(e){return e.code===pttCode && !rebinding && !(e.type==='keydown' && typing(e))},
  set(code){
    if(!valid(code) || code===whisperCode()) return false
    pttCode=code
    try{localStorage.setItem(PTT_STORE,code)}catch{}
    showPtt()
    return true
  },
}
let rebinding=null
// An unhandled Alt or F10 opens the hidden window menu (Windows, Linux), which
// then takes the keyboard. Consume them when they are the push-to-talk key.
const menuKey=e=>e.code===pttCode && /^(AltLeft|AltRight|F10)$/.test(e.code)
function showPtt(){
  const mode=$('mode')?.querySelector('option[value=ptt]')
  if(mode) mode.textContent=`Push to talk · hold ${ptt.label} (in app)`
  for(const b of document.querySelectorAll('.pttKey')){
    if(rebinding?.button===b) continue
    b.textContent=ptt.label; b.setAttribute('aria-label',`Push-to-talk key: ${ptt.label}. Change key`); b.classList.remove('listening')
  }
  for(const k of document.querySelectorAll('.pttName')) k.textContent=ptt.label
}
function rebind(button,status){
  if(rebinding) stopRebind(rebinding.button===button?'Kept '+ptt.label+'.':'')
  if(rebinding) return
  rebinding={button,status}
  button.classList.add('listening'); button.textContent='Press a key…'
  button.setAttribute('aria-label','Press the new push-to-talk key, or Escape to cancel')
  if(status) status.textContent='Press the new push-to-talk key. Escape cancels.'
}
function stopRebind(message){
  const r=rebinding
  rebinding=null
  if(!r) return
  if(r.status) r.status.textContent=message
  showPtt()
}

// ---------- presence ----------
const presenceText=p=>[p.isAway && ('Away'+(p.awayMessage?': '+p.awayMessage:'')),p.isPrioritySpeaker && 'Priority speaker',
  p.isChannelCommander && 'Channel commander',p.isRecording && 'Recording'].filter(Boolean)
// Add subtle Discord-style badges after the name in a member, participant or tile row.
export function badges(node,p){
  node.classList.toggle('isAway',!!p.isAway)
  const words=presenceText(p)
  if(!words.length) return
  const box=el('span','','presence')
  const add=(name,cls,title)=>{const b=el('span','','badge '+cls);b.title=title;b.append(shape(name));box.append(b)}
  if(p.isAway) add('moon','away',p.awayMessage?`Away: ${p.awayMessage}`:'Away')
  if(p.isPrioritySpeaker) add('priority','priority','Priority speaker')
  if(p.isChannelCommander) add('commander','commander','Channel commander')
  if(p.isRecording) add('record','recording','Recording')
  const name=[...node.children].find(c=>(c.tagName==='SPAN' || c.tagName==='B') && !c.classList.contains('avatar'))
  if(name) name.after(box); else node.append(box)
  if(node.title) node.title+=' · '+words.join(' · ')
  const label=node.getAttribute('aria-label')
  if(label) node.setAttribute('aria-label',label+', '+words.join(', '))
}

// ---------- popovers ----------
function popover(id,label){
  const node=el('section','','ssPopover'); node.id=id
  node.setAttribute('popover','manual'); node.setAttribute('role','dialog'); node.setAttribute('aria-label',label)
  document.body.append(node)
  return node
}
function place(pop,anchor){
  // Grow upward from just above the anchor, never over the voice dock.
  const r=anchor.getBoundingClientRect(), w=pop.offsetWidth
  pop.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px'
  if(r.top>=160){ pop.style.top='auto'; pop.style.bottom=(innerHeight-r.top+8)+'px'; pop.style.maxHeight=(r.top-16)+'px' }
  else { pop.style.bottom='auto'; pop.style.top=(r.bottom+8)+'px'; pop.style.maxHeight=(innerHeight-r.bottom-16)+'px' }
}
const codecs={0:'Speex Narrowband',1:'Speex Wideband',2:'Speex Ultra-Wideband',3:'CELT Mono',4:'Opus Voice',5:'Opus Music'}
const bytes=n=>n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KiB`:`${(n/1048576).toFixed(2)} MiB`
const rate=n=>n<1024?`${Math.round(n)} B/s`:`${(n/1024).toFixed(1)} KiB/s`
const pct=f=>Number.isFinite(f)?`${(f*100).toFixed(f>0 && f<0.001?2:1)}%`:'—'
const plural=(n,one,many=one+'s')=>`${n.toLocaleString()} ${n===1?one:many}`
// Late packets in a minute that call for attention (a talker sends 3,000).
const LATE_MANY=10
const since=ms=>ms===null?'':ms<1500?'just now':ms<60000?`${Math.round(ms/1000)} s ago`:`${span(ms).replace(/ \d+ s$/,'')} ago`
const span=ms=>{const s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor(s/60)%60;return (h?h+' h ':'')+(h||m?m+' min ':'')+(s%60)+' s'}

// closeOthers: closes the bottom-left user card (ui/user-pop.js), so only one
// dock popover is open at a time.
// playback(): this computer's own playback counters (ui/voice.js playback()),
// name(id): a speaker's shown name. They are kept apart from the server's
// figures: a gap heard here is not called packet loss.
export function createDiagnostics({request,state,whisperKey,closeOthers,playback=()=>null,name=()=>''}){
  if(typeof whisperKey==='function') whisperCode=whisperKey
  // ---------- Connection Info ----------
  const info=popover('connectionPanel','Connection info')
  const heading=el('header','','ssPopHead'); heading.append(el('h3','Connection info'))
  const close=el('button','×','ssClose'); close.setAttribute('aria-label','Close connection info'); close.type='button'
  heading.append(close)
  const fields={}, here={}
  const rows=(into,prefix,cls,list)=>{
    const dl=el('dl','',cls)
    for(const [key,label] of list){ const dd=el('dd','…'); dd.id=prefix+key; into[key]=dd; dl.append(el('dt',label),dd) }
    return dl
  }
  const part=(title,dl)=>{ const d=el('div'); d.append(el('h4',title),dl); return d }
  // Two sources side by side: what this computer played, and the server's word.
  // Round trip is timed here, so it lives in this PC's column (design §3 B.4).
  const heard=rows(here,'play-','',[['last','Last voice heard'],['late','Late packets dropped'],['restarts','Playback restarts'],['speakers','Speaker changes']])
  const mineDl=rows(fields,'conn-','',[['rtt','Round trip to server']])
  const heardRows=[...heard.childNodes]; mineDl.append(...heardRows)
  const two=el('div','','ssTwo'), mine=part('Measured on this PC',mineDl)
  two.append(mine,part('Reported by the server',rows(fields,'conn-','',[['loss','Your upload lost'],['connected','Connected']])))
  const note=el('p','Late packets are a delay on your network or PC, not lost upload. Updates every 2 s while open.','ssNote')
  const status=el('p','','ssStatus'); status.setAttribute('role','status')
  const more=el('details','','ssMore'), speakers=el('ul','','ssHeard')
  speakers.id='playSpeakers'; speakers.setAttribute('aria-label','Last voice heard by person')
  const played=rows(here,'play-','ssStats',[['missing','Missing in order'],['skipped','Skipped to catch up'],['routes','Microphone changes']])
  more.append(el('summary','More figures'),rows(fields,'conn-','ssStats',[['codec','Voice codec'],['speech','Speech loss, upload'],['keepalive','Keepalive loss, upload'],['control','Control loss, upload'],
    ['sent','Upload'],['received','Download'],['version','Server version']]),played,speakers,
    el('p','Playback is counted here since you connected. A gap can start at the speaker, on the way or on this PC.','ssNote'))
  function paintHere(){
    const p=playback()
    played.hidden=!p; for(const n of heardRows) n.hidden=!p
    if(!p){ speakers.hidden=true; return }
    const off=p.deaf?'Deafened':p.paused?'Speakers paused':''
    here.last.textContent=off || (p.ago===null?'Nothing yet':since(p.ago))
    here.last.title=[p.by===null?'':name(p.by),off && p.ago!==null?since(p.ago):''].filter(Boolean).join(' · ')
    here.late.textContent=p.lateMinute?`${p.lateMinute.toLocaleString()} in 1 min`:p.late?`0 in 1 min`:'0'
    here.late.title=p.late?`${p.late.toLocaleString()} since you connected`:''
    here.late.classList.toggle('is-attn',p.lateMinute>=LATE_MANY)
    here.restarts.textContent=(p.dry+p.renewed).toLocaleString()
    here.restarts.title=p.dry+p.renewed?`${p.dry} ran out mid-speech, ${p.renewed} audio restarts`:''
    here.speakers.textContent=p.outputs.toLocaleString()
    here.missing.textContent=plural(p.missing,'packet')
    here.skipped.textContent=plural(p.skipped,'frame')
    here.routes.textContent=p.inputs.toLocaleString()
    speakers.replaceChildren(...p.speakers.slice(0,5).map(s=>{
      const li=el('li'), who=document.createElement('bdi'); who.textContent=name(s.id)
      const bits=[s.ago===null?'nothing played yet':since(s.ago),s.late && `${s.late.toLocaleString()} late`,s.missing && `${s.missing.toLocaleString()} missing`,s.dry && plural(s.dry,'restart')]
      li.append(who,el('span',bits.filter(Boolean).join(' · '))); return li
    }))
    speakers.hidden=!p.speakers.length
  }
  info.append(heading,two,note,status,more)
  let timer=null, inflight=false, ticks=0
  const trigger=$('connectionInfo')
  if(trigger){
    trigger.replaceChildren(icon('bars'))
    trigger.title='Connection info'; trigger.setAttribute('aria-label','Connection info')
    trigger.setAttribute('aria-haspopup','dialog'); trigger.setAttribute('aria-expanded','false'); trigger.setAttribute('aria-controls','connectionPanel')
    trigger.onclick=()=>info.matches(':popover-open')?closeInfo(true):openInfo()
  }
  close.onclick=()=>closeInfo(true)
  async function poll(){
    if(!timer) return
    paintHere()
    if(inflight) return
    inflight=true; ticks++
    try{
      const error=await request('connectionInfo')
      if(error && timer) status.textContent='Connection info unavailable: '+error
    }catch{ if(timer) status.textContent='Connection info unavailable.' }
    finally{inflight=false}
  }
  function openInfo(){
    if(!state() || timer) return
    closeOthers?.()
    for(const dd of Object.values(fields)) dd.textContent='…'
    status.textContent='Measuring…'
    paintHere()
    info.showPopover(); place(info,$('connection')||trigger)
    trigger?.setAttribute('aria-expanded','true'); trigger?.classList.add('active')
    timer=setInterval(poll,2000); void poll()
    close.focus()
  }
  function closeInfo(focus=false){
    // Stop first: no request is issued after the popover closes.
    clearInterval(timer); timer=null
    if(info.matches(':popover-open')) info.hidePopover()
    trigger?.setAttribute('aria-expanded','false'); trigger?.classList.remove('active')
    if(focus) trigger?.focus()
  }
  function receive(v){
    if(!timer || !v) return
    const s=state()
    // Figures taken before a channel move are dropped; the next poll replaces them.
    if(!s || v.channel!==s.channel) return
    fields.rtt.textContent=v.rtt?`${Math.round(v.rtt.mean)} ms ± ${Math.round(v.rtt.deviation)} ms`:'Measuring…'
    const ch=s.channels.find(c=>c.id===v.channel)
    fields.codec.textContent=(codecs[v.codec]??'Unknown')+(Number.isFinite(v.quality)?` · quality ${v.quality}`:'')+(ch?` · ${ch.name}`:'')
    fields.loss.textContent=pct(v.loss?.total)
    for(const k of ['speech','keepalive','control']) fields[k].textContent=pct(v.loss?.[k])
    fields.sent.textContent=`${bytes(v.sent.bytes)} · ${v.sent.packets.toLocaleString()} packets · ${rate(v.sent.rate)}`
    fields.received.textContent=`${bytes(v.received.bytes)} · ${v.received.packets.toLocaleString()} packets · ${rate(v.received.rate)}`
    fields.connected.textContent=span(v.connectedMs)
    fields.version.textContent=v.version||'Unknown'
    status.textContent=''
    place(info,$('connection')||trigger)
  }

  // Your status (Online / Away) lives in the bottom-left user card,
  // ui/user-pop.js, which uses the same `away` action.

  // ---------- keyboard shortcuts sheet ----------
  const dialog=el('dialog','','ssShortcuts'); dialog.id='shortcuts'; dialog.setAttribute('aria-labelledby','shortcutsTitle')
  const title=el('h2','Keyboard shortcuts'); title.id='shortcutsTitle'
  const list=el('ul','','ssKeys'); list.setAttribute('aria-label','Shortcuts')
  const row=(keys,what,where)=>{
    const li=el('li'); li.tabIndex=-1
    const k=el('span','','ssCombo')
    for(const key of keys){ if(key==='|') k.append(el('i','or')); else if(key==='ptt'){const b=el('kbd','','pttName');k.append(b)} else k.append(el('kbd',key)) }
    li.append(k,el('span',what,'ssWhat'),el('small',where,'ssWhere'))
    list.append(li); return li
  }
  row(['ptt'],'Push to talk (hold) when Transmit is Push to talk','In app')
  row(['Ctrl','K'],'Find a channel; type @ and a name to message someone','In app')
  row(['Esc'],'Close the nearest menu, panel or dialog, one layer at a time. Never disconnects.','In app')
  row(['Ctrl','/','|','?'],'Show keyboard shortcuts','In app')
  row(['Ctrl',','],'Open Settings and search','In app')
  row(['Ctrl','F','|','/'],'Search settings','Settings')
  row(['Enter','|','Shift','Enter'],'Send message · new line','Chat')
  row(['Ctrl','F'],'Search this conversation; Enter / Shift+Enter for next / previous match, Esc to close','Chat')
  row(['↑','↓','|','Enter'],'Move through results; Enter does what the result says (Join voice, Switch, Show channel, Message). Esc goes back to where you were','Channel finder')
  row(['Shift','F10'],'Open the actions menu (volume, mute for me, message, info…) for the focused person, call tile or channel, same as right-click. → opens More actions, Moderate or Manage channel; ← or Esc goes back','Members and channels')
  row(['Enter'],'Open the server menu (Invite people, Server tools, Leave voice, Disconnect) on the focused server name','Server name')
  row(['F11','|','Esc'],'Enter or leave full screen','Pop-out window')
  row(['Ctrl','Shift','T'],'Keep pop-out on top (X11 and Windows; not on Wayland)','Pop-out window')
  row(['Ctrl','W'],'Reattach pop-out to Soundstage','Pop-out window')
  row(['Shift','F10','|','Menu'],'Open the pop-out window menu','Pop-out window')
  list.firstElementChild.tabIndex=0
  const pttLine=el('div','','ssRow ssPtt')
  const pttLabel=el('span','Push-to-talk key'), pttButton=el('button','','pttKey'); pttButton.type='button'; pttButton.id='shortcutsPtt'
  const pttStatus=el('p','','ssStatus'); pttStatus.setAttribute('role','status')
  pttLine.append(pttLabel,pttButton)
  // Global keys live in Settings → Keybinds (ui/hotkeys-settings.js).
  const scope=el('p','','ssNote')
  const keybinds=el('button','Settings → Keybinds','hk-inline'); keybinds.type='button'; keybinds.id='shortcutsKeybinds'
  // A button is laid out inline-block: keep its full stop on the same line.
  const link=el('span','','hk-nowrap'); link.append(keybinds,'.')
  scope.append('These shortcuts work while a Soundstage window is focused. Keys that also work in other apps and games (push to talk, push to whisper, mute, deafen, Away, Clip That, Stop all sounds) are in ',link)
  const done=el('button','Close','primary'); done.type='button'; done.id='shortcutsClose'
  dialog.append(title,list,pttLine,pttStatus,scope,done)
  document.body.append(dialog)
  keybinds.onclick=()=>{ dialog.close(); $('prefs')?.click(); $('settingsTabKeybinds')?.click(); $('settingsTabKeybinds')?.focus() }
  pttButton.onclick=()=>rebind(pttButton,pttStatus)
  done.onclick=()=>dialog.close()
  dialog.onclose=()=>{if(rebinding?.button===pttButton) stopRebind('');pttStatus.textContent=''}
  list.onkeydown=e=>{
    const items=[...list.children], at=items.indexOf(document.activeElement)
    if(at<0) return
    const next={ArrowDown:at+1,ArrowUp:at-1,Home:0,End:items.length-1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    const target=items[(next+items.length)%items.length]
    items.forEach(i=>i.tabIndex=-1); target.tabIndex=0; target.focus()
  }
  function openSheet(){
    if(dialog.open) return
    closeInfo(); closeOthers?.()
    dialog.showModal()
    const first=list.querySelector('li[tabindex="0"]')||list.firstElementChild
    first.focus()
  }

  // ---------- settings: PTT row ----------
  const settingsKey=$('pttKey'), settingsStatus=$('pttStatus')
  settingsKey?.classList.add('pttKey')
  if(settingsKey) settingsKey.onclick=()=>rebind(settingsKey,settingsStatus)
  $('settings')?.addEventListener('close',()=>{if(rebinding?.button===settingsKey) stopRebind('');if(settingsStatus) settingsStatus.textContent=''})
  showPtt()

  // ---------- keys & dismissal (capture phase, ahead of the app) ----------
  addEventListener('keydown',e=>{
    if(rebinding){
      if(e.isComposing) return
      e.preventDefault(); e.stopImmediatePropagation()
      if(e.repeat) return
      if(e.code==='Escape') return stopRebind('Cancelled. Still '+ptt.label+'.')
      if(!valid(e.code)) return void (rebinding.status && (rebinding.status.textContent=`${keyName(e.code)} can't be used. Press another key, or Escape to cancel.`))
      if(e.code===whisperCode()) return void (rebinding.status && (rebinding.status.textContent=`${keyName(e.code)} is push-to-whisper. Choose another key.`))
      const set=hotkeys.whisperSetOn(e.code)
      if(set) return void (rebinding.status && (rebinding.status.textContent=`${keyName(e.code)} is your whisper key for ${set}. Choose another key.`))
      const button=rebinding.button
      ptt.set(e.code); stopRebind(`Push to talk is now ${ptt.label}.`); button.focus()
      return
    }
    if(menuKey(e)) e.preventDefault()
    if(e.code==='Escape' && info.matches(':popover-open') && !document.querySelector('dialog[open]')){
      e.preventDefault(); e.stopImmediatePropagation()
      return closeInfo(true)
    }
    const dialogs=[...document.querySelectorAll('dialog[open]')]
    const wantSheet=(e.ctrlKey && !e.altKey && !e.metaKey && (e.code==='Slash' || e.key==='/')) || (e.key==='?' && !e.ctrlKey && !e.altKey && !e.metaKey && !editable(e.target))
    if(wantSheet && !e.repeat && (!dialogs.length || dialogs.every(d=>d===dialog))){
      e.preventDefault(); e.stopImmediatePropagation()
      if(dialog.open) dialog.close(); else openSheet()
    }
  },true)
  addEventListener('keyup',e=>{
    if(rebinding){e.preventDefault();e.stopImmediatePropagation()}
    else if(menuKey(e)) e.preventDefault()
  },true)
  document.addEventListener('pointerdown',e=>{
    if(info.matches(':popover-open') && !info.contains(e.target) && !trigger?.contains(e.target)) closeInfo()
  },true)
  addEventListener('resize',()=>{
    if(info.matches(':popover-open')) place(info,$('connection')||trigger)
  })

  return {
    receive,
    get polling(){return !!timer},
    get requests(){return ticks},
    closeInfo,
    reset(){ closeInfo(); if(rebinding) stopRebind(''); if(dialog.open) dialog.close() },
    openSheet,
  }
}
