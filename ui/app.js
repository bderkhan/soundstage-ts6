import {Voice,input} from './voice.js'
import {output} from './output.js'
import {icon,glyph} from './icons.js'
import {createCall} from './call.js'
import './speaker-cue.js'
import {micCue} from './mic-cue.js'
import {createServers} from './servers.js'
import {createFilesPanel} from './files.js'
import {richMessage} from './rich-message.js'
import {createChannelTree} from './channel-tree.js'
import {createIdentity} from './identity.js'
import {chimes} from './chimes.js'
import {createChatExtras} from './chat-extras.js'
import {prefs} from './prefs.js'
import {mountEmoji} from './emoji.js'
import {createDiagnostics,badges,ptt} from './diagnostics.js'
import {createModeration} from './moderation.js'
import {createWhisper} from './whisper.js'
import {createServerAdmin} from './server-admin.js'
const $=id=>document.getElementById(id), api=window.stage
const main=document.querySelector('main')
const files=createFilesPanel(api,warn)
createIdentity({api,openers:[$('identityOpen'),$('identitySettings')]})
createModeration({api,select:id=>select(id),onPoke:()=>chimes.play('poke')})
createServerAdmin({api})
const el=(tag,text='',cls='')=>{
  const node=document.createElement(tag)
  node.textContent=text; node.className=cls
  return node
}
const avatar=name=>{
  const node=el('span',Array.from(name).slice(0,2).join('').toUpperCase(),'avatar tint'+(Array.from(name).reduce((n,c)=>n+c.codePointAt(0),0)%5))
  node.setAttribute('aria-hidden','true')
  return node
}
const button=(label,fn,active=false)=>{
  const node=el('button','','item'+(active?' active':''))
  node.append(el('span',label)); node.onclick=fn; node.title=label
  return node
}
for(let i=0;i<72;i++) {
  const bar=document.createElementNS('http://www.w3.org/2000/svg','rect')
  const height=6+Math.pow(Math.sin(i*Math.PI/72),1.4)*(40+85*Math.cos(i*.16)**2+38*Math.sin(i*1.7)**2)
  for (const [k,v] of Object.entries({x:i*6+4,y:100-height/2,width:3,rx:2,height,fill:i<40?'#8b91ff':'#6edfc2'})) bar.setAttribute(k,v)
  $('wave').append(bar)
}
let state, voice, room, alertTimeout, lockedChannel, previous, busy=false, unmuting=false
let expanded=false, pendingJoin=null, selection=0
let sideChat=false, call
const drafts=new Map(), positions=new Map()
const extras=createChatExtras({api,$,warn,current:()=>({state,room,viewing:!$('conversation').hidden}),rerender:()=>{if(state && room) showMessages()}})
chimes.muted=()=>!voice || voice.deaf
const narrow=matchMedia('(max-width: 1020px)')
const singlePanel=matchMedia('(max-width: 1159px)')
let chatMembers=!narrow.matches && prefs.get('members'), callMembers=false, callChannels=!singlePanel.matches
glyph($('prefs'),'settings','Voice settings')
glyph($('togglePeople'),'people','Toggle member list')
glyph($('chatView'),'chat','Toggle channel chat')
glyph(document.querySelector('#composer button'),'send','Send message')
mountEmoji($('composer'),$('text'),$('messages'))
for (const id of ['leave','hangup']) glyph($(id),'phone','Disconnect from server')
for (const [id,target] of Object.entries({home:'prefs',callMic:'mic',callAudio:'ears',callWhisper:'whisper',hangup:'leave'})) $(id).onclick=()=>$(target).click()
$('toggleChannels').prepend(icon('down'))
function panels(){
  const people=expanded?callMembers && !sideChat:chatMembers
  const sidebar=!expanded || callChannels
  main.classList.toggle('inCall',expanded)
  main.classList.toggle('withChat',sideChat)
  main.classList.toggle('withMembers',people)
  main.classList.toggle('wideCall',!sidebar)
  $('members').hidden=!people
  $('togglePeople').setAttribute('aria-pressed',String(people))
  $('toggleChannels').hidden=!expanded
  $('toggleChannels').setAttribute('aria-expanded',String(sidebar))
  $('toggleChannels').title=sidebar?'Hide channels':'Show channels'
}
narrow.onchange=()=>{
  chatMembers=!narrow.matches && prefs.get('members')
  panels()
}
singlePanel.onchange=()=>{
  callChannels=!singlePanel.matches
  panels()
}
$('togglePeople').onclick=()=>{
  if(expanded){
    callMembers=!callMembers
    if(singlePanel.matches && callMembers) callChannels=false
    if(sideChat) return callView(true,false)
  }else{
    chatMembers=!chatMembers
    // Compact widths open the list as a drawer; only the wide layout is a preference.
    if(!narrow.matches) prefs.set({members:chatMembers})
  }
  panels()
}
$('toggleChannels').onclick=()=>{
  callChannels=!callChannels
  if(singlePanel.matches && callChannels){
    callMembers=false
    if(sideChat) return callView(true,false)
  }
  panels()
}
function saveScroll(){
  const log=$('messages')
  if(room && !$('conversation').hidden) positions.set(room,log.scrollHeight-log.scrollTop-log.clientHeight<90?Infinity:log.scrollTop)
}
function restoreScroll(){
  const log=$('messages')
  log.scrollTop=Math.min(positions.get(room)??Infinity,log.scrollHeight)
}
function callView(open,chat=sideChat){
  const pane=$('conversation'), wasHidden=pane.hidden
  const nextSide=open && chat, changing=sideChat!==nextSide || expanded!==open
  if(!wasHidden && changing) saveScroll()
  expanded=open
  sideChat=nextSide
  if(!open || sideChat) callMembers=false
  if(singlePanel.matches && sideChat) callChannels=false
  panels()
  $('sideHeading').hidden=!sideChat
  $('chatView').setAttribute('aria-pressed',String(sideChat))
  $('callBody').hidden=$('callBar').hidden=!open
  pane.hidden=open && !sideChat
  if(!pane.hidden){
    if(unread.delete(room)) channels()
    $('chatView').classList.remove('unread')
    if(wasHidden || changing) restoreScroll()
  }
  extras.scope()
  $('kind').replaceChildren(icon(open?'speaker':room===state.channel?'hash':'chat'))
  glyph($('call'),open?'chat':'grid',open?'Show full chat':'Show voice call')
  $('call').append(el('span',open?'Full chat':'Call'))
}
$('call').onclick=()=>callView(!expanded)
$('chatView').onclick=()=>{
  callView(true,!sideChat)
  if(sideChat) $('text').focus()
  else $('chatView').focus()
}
$('closeChat').onclick=()=>$('chatView').click()
$('connection').onclick=()=>{if(room!==state.channel) select(state.channel);callView(true)}
$('liveCount').onclick=()=>$('connection').click()
$('badge').onclick=()=>select(state.channel)
const history=new Map(), threads=new Map(), unread=new Set(), timers=new Map()
function warn(text,informational=false){
  // A background progress update must not replace an actionable error.
  if(informational && !$('notice').hidden) return
  $('notice').hidden=false; $('notice').textContent=text
  clearTimeout(alertTimeout); alertTimeout=setTimeout(()=>$('notice').hidden=true,5200)
}
function speaking(id){
  if (!state) return
  const peer=id==='self'?state.self:id
  const nodes=[$('tile'+peer),$('participant'+peer),$('member'+peer),peer===state.self && $('me')].filter(Boolean)
  nodes.forEach(n=>n.classList.add('talking'))
  clearTimeout(timers.get(id)); timers.set(id,setTimeout(()=>nodes.forEach(n=>n.classList.remove('talking')),260))
}
function reset(){
  diag.reset()
  whisper.reset()
  extras.reset(); chimes.detach()
  files.reset()
  tree.reset()
  call?.destroy();call=null
  expanded=sideChat=false
  drafts.clear();positions.clear();callMembers=false;callChannels=!singlePanel.matches
  state=previous=room=null
  pendingJoin=null; selection++
  voice?.close(); voice=null
  busy=unmuting=false
  history.clear(); threads.clear(); unread.clear()
  for (const id of timers.values()) clearTimeout(id)
  timers.clear()
  lockedChannel=null
  $('chatView').classList.remove('unread')
  $('notice').hidden=true
  for (const id of ['filter','text','key','password']) $(id).value=''
  for (const id of ['messages','channels','people','stage','dms']) $(id).replaceChildren()
  document.querySelectorAll('dialog[open]').forEach(d=>d.close('cancel'))
  main.hidden=true; $('welcome').hidden=false
}
const servers=createServers({el,disconnect,warn})
const tree=createChannelTree({choose,renderPeer})
const diag=createDiagnostics({request:api.request,warn,state:()=>state,openSettings:()=>$('prefs').click(),whisperKey:()=>whisper.key})
const whisper=createWhisper({api,warn,activity:speaking,voice:()=>voice,state:()=>state,pttCode:()=>ptt.code})
function pending(label){
  $('welcome').inert=$('connect').disabled=!!label
  $('connect').textContent=label || 'Connect'
}
$('login').onkeydown=e=>{if(e.key==='Enter' && e.repeat) e.preventDefault()}
$('login').onsubmit=async e=>{
  e.preventDefault()
  if(voice || $('connect').disabled || $('welcome').hidden) return
  const record=servers.read(), save=$('remember').checked
  if(!record) return
  $('notice').hidden=true; $('loginError').textContent=''
  pending('Connecting…')
  let error
  try {
    voice=new Voice(warn,speaking,dropMic)
    chimes.attach()
    void output.check()
    const {address,nickname}=record
    const request=api.request('connect',{address,nickname,password:$('password').value})
    $('password').value=''
    error=await request
  } catch {error='Unable to initialize the desktop client.'}
  pending()
  if(error){
    reset(); $('loginError').textContent=error; $('password').focus()
  }else if(voice){
    servers.connected(record,save)
    main.focus()
    // Connections start muted; a lost microphone stays lost until chosen again.
    if(input.ready) void input.check(); else warn(micLost())
  }
}
async function disconnect(next){
  if(!state || $('welcome').inert) return
  pending('Disconnecting…')
  reset()
  let error
  try {error=await api.request('disconnect')} catch {error=true}
  pending()
  servers.show(error?null:next)
  if(error){
    $('loginError').textContent='Could not disconnect. Restart Soundstage before reconnecting.'
    $('connect').disabled=true
    $('connect').textContent='Restart required'
  }
}
$('leave').onclick=()=>disconnect()
function select(id){
  selection++
  // Preserve the outgoing channel on a forced move, never an invalidated DM.
  if(room && (id || state.channels.some(c=>c.id===room))){
    if($('text').value) drafts.set(room,$('text').value)
    else drafts.delete(room)
    saveScroll()
  }
  room=id; expanded=sideChat=false; unread.delete(room)
  $('text').blur(); $('text').value=drafts.get(id)??''
  // Only inactive conversations have a cached draft. The composer owns this one.
  drafts.delete(id)
  $('text').disabled=document.querySelector('#composer button').disabled=!id
  render(); showMessages(); restoreScroll()
}
function pauseChat(reason){
  select(null)
  $('messages').replaceChildren(el('h2','Sending paused'),el('p',reason+' Select a channel or member to start a new message.'))
  warn(reason)
}
async function join(id,password=''){
  if(pendingJoin) return
  const request=pendingJoin={id,selection}
  try {
    const error=await api.request('join',{id,password})
    if(error) warn(error)
    else if(pendingJoin===request && selection===request.selection){
      // The move acknowledgement can arrive before the roster notification.
      if(state?.channel===id) select(id)
      else {
        request.waiting=true
        setTimeout(()=>{if(pendingJoin===request) pendingJoin=null},4000)
      }
    }
  } finally { if(pendingJoin===request && !request.waiting) pendingJoin=null }
}
$('locked').onclose=()=>{
  if(lockedChannel && $('locked').returnValue==='join') void join(lockedChannel,$('key').value)
  $('key').value=''; $('locked').returnValue='cancel'
}
// Not a submit button, so Enter in the password field submits Join.
$('keyCancel').onclick=()=>$('locked').close('cancel')
function choose(c){
  if(c.id===state.channel) select(c.id)
  else if(c.locked) {lockedChannel=c.id;$('locked').showModal()}
  else void join(c.id)
}
function renderPeer(group,p,c){
  const person=button(p.name,()=>{
    if(p.id===state.self) return $('connection').click()
    const key='dm:'+p.id;threads.set(key,p.name);select(key)
  })
  person.id='participant'+p.id;person.classList.add('participant')
  person.title=p.id===state.self?`${p.name} (you) · Show call`:`Message ${p.name}`
  person.setAttribute('aria-label',person.title+(p.deaf?', deafened':p.muted?', muted':''))
  person.prepend(avatar(p.name))
  if(p.muted || p.deaf) person.append(icon(p.deaf?'headphones':'mute'))
  badges(person,p)
  const peer=el('div','','voicePeer')
  peer.append(person);group.append(peer)
  if(c.id===state.channel) call?.shortcuts(person,p.id)
  const links=peer.querySelectorAll('.watchLink')
  if(links.length) person.after(el('span','Live','onAir'))
  for(const link of links) link.setAttribute('aria-label',link.title)
}
function channels(){
  tree.render(state,room,unread)
  $('dms').replaceChildren()
  if(threads.size) $('dms').append(el('h4','Conversations'))
  for(const [id,name] of threads){
    const thread=button((unread.has(id)?'• ':'')+name,()=>select(id),room===id)
    thread.classList.toggle('unread',unread.has(id))
    $('dms').append(thread)
  }
}
function render(){
  $('welcome').hidden=true; main.hidden=false
  $('server').textContent=state.server; $('server').title=state.version
  const ch=state.channels.find(c=>c.id===state.channel)
  $('where').textContent=ch?.name || 'Voice'
  $('call').hidden=room!==state.channel
  files.update(state.fileScope,ch?.name,room===state.channel,state.server)
  $('title').textContent=!room?'No conversation selected':threads.get(room) || ch?.name || 'Channel'
  $('title').title=$('title').textContent
  $('topic').classList.toggle('private',!!room?.startsWith('dm:'))
  $('topic').textContent=!room?'':room===state.channel?(ch?.topic==='Default Channel has no topic'?'':ch?.topic || ''):room==='server'?'Everyone on this server':'Private message'
  $('text').placeholder=room?'Message '+$('title').textContent:'Select a conversation to send'
  extras.scope()
  $('people').replaceChildren(); $('stage').replaceChildren()
  $('online').textContent=`Online — ${state.people.length}`
  for(const p of state.people){
    const me=p.id===state.self
    if(me){
      const name=el('div',p.name)
      name.append(el('small',p.deaf?'Deafened':p.muted?'Muted':'Mic on'))
      $('me').title=p.name;$('me').replaceChildren(avatar(p.name),name)
      diag.me(p)
    }
    const item=button(p.name+(me?' (you)':''),()=>{
      if(me) return
      const id=`dm:${p.id}`; threads.set(id,p.name); select(id)
    })
    item.id='member'+p.id
    item.title=(me?`${p.name} (you) · Voice settings`:`Message ${p.name}`)+(p.deaf?' · Deafened':p.muted?' · Muted':'')
    item.setAttribute('aria-label',item.title)
    if(p.deaf || p.muted) item.append(icon(p.deaf?'headphones':'mute'))
    item.prepend(avatar(p.name)); badges(item,p); $('people').append(item)
    if(me) item.onclick=()=>$('prefs').click()
    if(!me && p.channel===state.channel){
      const level=el('input'); level.type='range'; level.max=150; level.value=(voice.volumes.get(p.id)??1)*100
      level.setAttribute('aria-label',p.name+' volume'); level.oninput=()=>voice.setVolume(p.id,level.value/100)
      const volume=el('label','Voice volume','volume');volume.append(level);volume.hidden=true
      const toggle=el('button','','volumeToggle');glyph(toggle,'speaker','Adjust '+p.name+' volume')
      toggle.onclick=()=>{volume.hidden=!volume.hidden;if(!volume.hidden)level.focus()}
      item.oncontextmenu=e=>{e.preventDefault();toggle.click()}
      const group=el('div','','memberRow');group.append(item,toggle);$('people').append(group,volume)
    }
    if(p.channel===state.channel && room===state.channel){
      const tile=el('div','','tile'), label=el('b',p.name)
      tile.id='tile'+p.id;tile.title=p.name
      if(p.deaf || p.muted) label.prepend(icon(p.deaf?'headphones':'mute'))
      badges(label,p)
      tile.append(avatar(p.name),label);$('stage').append(tile)
    }
  }
  channels(); controls(); callView(expanded)
}
function message(m){
  const node=el('div','','message'), body=el('div')
  const last=$('messages').lastElementChild
  if(last?.sender===m.author && m.at-last.at<300000) node.classList.add('follow')
  node.sender=m.author;node.at=m.at
  const text=richMessage(m.text,extras.rich(m))
  node.classList.toggle('mentioned',!!text.mentioned)
  body.append(el('b',m.author),el('time',m.time),text)
  node.append(avatar(m.author),body);$('messages').append(node)
}
function showMessages(){
  const log=$('messages'); log.replaceChildren()
  const intro=el('div','','threadIntro'),channel=room===state.channel
  intro.append(icon(channel?'hash':'chat'),el('h2',(channel?'Welcome to #':'')+$('title').textContent),el('p',channel?'This is the start of your channel history for this session.':'Only messages received during this connection are shown.'))
  log.append(intro,el('div',new Date().toLocaleDateString([],{month:'long',day:'numeric',year:'numeric'}),'date'))
  for (const m of history.get(room)||[]) message(m)
  log.scrollTop=log.scrollHeight
}
$('text').onkeydown=e=>{
  if(e.key!=='Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  if(!e.repeat) $('composer').requestSubmit()
}
$('composer').onsubmit=async e=>{
  e.preventDefault()
  const text=$('text').value, target=room, turn=selection
  if(!text.trim() || !target || !state || $('text').disabled) return
  const ref=target.startsWith('dm:') ? state.people.find(p=>'dm:'+p.id===target)?.ref : undefined
  if(target!==state.channel && target!=='server' && !ref) return pauseChat('Recipient unavailable.')
  if(new TextEncoder().encode(text).length>1024) return warn('Message exceeds 1,024 bytes.')
  $('text').value=''
  const error=await api.request('chat',{text,room:target,ref})
  if(error){
    if(turn===selection && target===room && !$('text').value) $('text').value=text
    warn(target==='server' && error==='Permission denied.'?'This server does not allow you to send server messages. Your message was not sent.':error)
  }
}
function controls(){
  const label=!voice.muted?'Mute':unmuting?'Cancel unmute':input.ready?'Unmute':'Microphone lost · choose one in Voice settings'
  for(const id of ['mic','callMic']){
    glyph($(id),voice.muted?'mute':'mic',label);$(id).disabled=(busy && !unmuting) || voice.deaf
    $(id).classList.toggle('off',voice.muted)
  }
  for(const id of ['ears','callAudio']){
    glyph($(id),'headphones',voice.deaf?'Undeafen':'Deafen');$(id).disabled=busy
    $(id).classList.toggle('off',voice.deaf)
  }
  micCue(!input.ready,input.chosen.label)
}
const micLost=()=>`Microphone lost: ${input.chosen.label}. You are muted. Choose a microphone in Voice settings, then unmute.`
async function audio(muted,deaf){
  const v=voice
  if(!v || busy) return
  if(!muted && !input.ready) return warn(micLost())
  if(muted) whisper.end()
  if(deaf) whisper.deafened()
  busy=true; unmuting=!muted; controls()
  let resync=false
  try {
    if (muted) v.stop(); else await v.start()
    if (v!==voice) return
    // Cancelled before the server heard of it: nothing to undo.
    if (!muted && v.hold) { v.stop(); return }
    v.unmuteSent=!muted
    const error=await api.request('audio',{muted,deaf})
    v.unmuteSent=false
    if (v!==voice) return
    // Cancel unmute already sent its own mute to the server (see cancelUnmute):
    // settle on that answer instead of muting a second time.
    const cancel=v.cancelling
    v.cancelling=null
    if(cancel){ v.stop(); if(await cancel) resync=true; return }
    if(error) { v.stop(); warn(error);return }
    v.deaf=deaf
    if(deaf) chimes.stop()
    // Cancelled, switched or lost while the server confirmed: mute it again.
    if(!muted && (v.hold || !v.live)) { v.stop(); resync=true }
    else v.muted=muted
    call?.setDeaf(deaf)
    // Deafen stops playback only; member gains (including 0) stay.
    if(deaf) v.releaseAll()
  }catch{
    v.stop()
    // A lost input has already warned; a cancelled unmute needs no warning.
    if(v===voice && !v.hold && input.ready) warn('Microphone unavailable. Check permissions and device settings.')
  }
  finally{
    v.unmuteSent=false
    if(v===voice){
      busy=unmuting=false
      controls()
      if(resync) void audio(true,v.deaf)
    }
  }
}
// Cancel a pending unmute. If the request already left for the server, send
// the mute now rather than after its answer, so the server (and everyone in
// the channel) sees the microphone live for as short a time as possible.
function cancelUnmute(){
  const v=voice
  if(!v || !busy || !unmuting) return false
  v.hold=true; unmuting=false
  if(v.unmuteSent && !v.cancelling) v.cancelling=api.request('audio',{muted:true,deaf:v.deaf})
  controls()
  return true
}
// Capture ended without a user mute (input lost, access revoked, encoder
// failure): stop now, mute on the server too, never resume by itself.
function dropMic(reason){
  const v=voice
  if(!v) return
  v.stop(); cancelUnmute(); v.hold=true
  warn(reason)
  // Before the first roster the server already has us muted.
  if(busy || !state) controls()
  else void audio(true,v.deaf)
}
input.onlost=()=>{
  if($('settings').open) microphones()
  dropMic(micLost())
}
$('mic').onclick=()=>{
  if(!voice) return
  // Muting while an unmute is pending cancels it.
  if(busy){ cancelUnmute(); return }
  void audio(!voice.muted,false)
}
// A mic press (pointer or Space) keeps the intent shown when it began. Mute
// and Cancel unmute act on press, so a press that lands just after the
// microphone went live mutes at once instead of transmitting until release,
// and holding Cancel unmute while the unmute completes can never leave the
// microphone live. Unmute still waits for the click (release). A press that
// began on Mute or Cancel unmute never unmutes on release.
let press=null
for(const id of ['mic','callMic']){
  const node=$(id)
  const down=()=>{
    press=voice && {node,mute:!voice.muted || unmuting}
    if(!voice || node.disabled) return
    if(busy){ if(cancelUnmute()) press.done=true }
    else if(!voice.muted && !voice.deaf){ press.done=true; void audio(true,false) }
  }
  node.addEventListener('pointerdown',e=>{ if(e.button===0) down() })
  node.addEventListener('keydown',e=>{ if(e.key===' ' && !e.repeat) down() })
  node.addEventListener('click',e=>{
    const p=press; press=null
    if(p?.node===node && (p.done || p.mute && voice?.muted && !unmuting)) e.stopImmediatePropagation()
  },true)
}
addEventListener('pointerdown',()=>{press=null},true)
addEventListener('keydown',e=>{ if(!e.repeat) press=null },true)
// After the release (and its click, if any), forget only that same press: a
// late timer must not erase a newer press.
for(const type of ['pointerup','pointercancel','keyup']) addEventListener(type,()=>{
  const p=press
  setTimeout(()=>{ if(press===p) press=null })
},true)
$('ears').onclick=()=>audio(true,!voice.deaf)
$('prefs').onclick=()=>{
  $('settings').showModal()
  void listDevices()
}
// Start screen entry beside Identity: the same #prefs handler (lists devices,
// never opens the microphone). Closing returns focus to this button.
let settingsFrom=null
$('voiceSettingsOpen').prepend(icon('settings'))
$('voiceSettingsOpen').onclick=()=>{
  $('prefs').click()
  if($('settings').open) settingsFrom=$('voiceSettingsOpen')
}
$('settings').addEventListener('close',()=>{
  const from=settingsFrom
  settingsFrom=null
  if(from?.isConnected && !from.closest('[hidden],[inert]')) from.focus()
})
// Keep an open settings dialog in step with plugged/unplugged devices.
navigator.mediaDevices.addEventListener('devicechange',()=>{ if($('settings').open) void listDevices() })
let listing=0
async function listDevices(){
  const turn=++listing
  let devices
  try { devices=await navigator.mediaDevices.enumerateDevices() }
  catch {
    if(turn===listing && $('settings').open) warn('Cannot list audio devices. Check device permissions and reopen Voice settings.')
    return
  }
  if(turn!==listing || !$('settings').open) return
  for (const id of ['input','output']) {
    const list=$(id), current=list.value
    list.replaceChildren(new Option('System default',''))
    for(const d of devices.filter(d=>d.kind==='audio'+id && d.deviceId && d.deviceId!=='default')) list.add(new Option(d.label||'Device '+list.length,d.deviceId))
    // Before connecting there is no voice context yet; the speaker choice is
    // kept for this run (output.js), so allow it wherever sinks can be chosen.
    list.value=current; list.disabled=id==='output' && !(voice?.ctx ?? AudioContext.prototype).setSinkId
  }
  await Promise.all([output.check(devices),input.check(devices)])
  speakers(); microphones()
}
// Show the chosen microphone, or require an explicit new choice. The list
// never stands in for the choice: a missing device is not replaced.
function microphones(){
  const list=$('input'), {id,label}=input.chosen, note=$('inputState')
  list.querySelector('.choose')?.remove()
  if(input.ready && [...list.options].some(o=>o.value===id)) list.value=id
  else {
    const choose=new Option(`Choose a microphone (lost: ${label})`)
    choose.className='choose'; choose.disabled=true; list.prepend(choose); choose.selected=true
  }
  note.hidden=input.ready
  note.textContent=input.ready?'':`${label} was disconnected or blocked. You stay muted until you choose a microphone and unmute.`
  micCue(!!voice && !input.ready,label)
}
// Show the speakers actually in use, or require an explicit new choice.
function speakers(){
  const list=$('output'), {id,label}=output.chosen, note=$('outputState')
  list.querySelector('.choose')?.remove()
  if(output.ready && [...list.options].some(o=>o.value===id)) list.value=id
  else if(!output.ready){
    const choose=new Option(`Choose speakers (${label} unavailable)`)
    choose.className='choose'; choose.disabled=true; list.prepend(choose); choose.selected=true
  }
  note.hidden=output.ready
  note.textContent=output.ready?'':`${label} is unavailable. Voice and stream audio are paused until you choose speakers.`
}
output.warn=warn
output.onchange=()=>{ if($('settings').open) speakers() }
$('input').onchange=()=>{
  const option=$('input').selectedOptions[0]
  if(!option || option.classList.contains('choose')) return
  input.choose(option.value,option.text); microphones()
  prefs.set({input:option.value?{id:option.value,label:option.text}:null})
  // Switching microphones mutes you and cancels a pending unmute.
  if(!voice) return
  if(busy){ cancelUnmute(); voice.hold=true }
  else if(!voice.muted) void audio(true,voice.deaf)
  else controls()
}
$('output').onchange=()=>{
  const option=$('output').selectedOptions[0]
  if(!option || option.classList.contains('choose')) return
  void output.choose(option.value,option.text)
  prefs.set({output:option.value?{id:option.value,label:option.text}:null})
}
// Saved preferences. Transmit settings apply at once; you still join muted.
$('mode').value=prefs.get('mode')
$('threshold').value=prefs.get('threshold')
$('mode').onchange=()=>prefs.set({mode:$('mode').value})
$('threshold').onchange=()=>prefs.set({threshold:$('threshold').value})
// A saved device is only a hint: it applies at startup when present and before
// any choice or loss in this run. A missing device leaves System default and
// keeps the hint; a device lost later stays lost until chosen again.
void (async()=>{
  const mic=input.chosen, speaker=output.chosen
  let devices
  try { devices=await navigator.mediaDevices.enumerateDevices() } catch { return }
  if(voice) return
  const present=(kind,hint)=>hint && devices.find(d=>d.kind===kind && d.deviceId===hint.id)
  const a=prefs.get('input'), b=prefs.get('output'), mine=present('audioinput',a), theirs=present('audiooutput',b)
  if(mine && input.chosen===mic && !mic.id && input.ready) input.choose(a.id,mine.label || a.label)
  if(theirs && output.chosen===speaker && !speaker.id && output.ready) void output.choose(b.id,theirs.label || b.label)
})()
window.onkeydown=e=>{
  if(!state) return
  if(e.code==='Escape' && !document.querySelector('dialog[open]')){
    if(callMembers || (!expanded && narrow.matches && chatMembers)) $('togglePeople').click()
    else if(sideChat) $('closeChat').click()
    else if(expanded && singlePanel.matches && callChannels) {$('toggleChannels').click();$('toggleChannels').focus()}
    else if(expanded && !call?.unpin()) callView(false)
  }
  if(ptt.matches(e)) voice.pressed=true
  if(e.ctrlKey && e.code==='KeyK' && !document.querySelector('dialog[open]')) {
    e.preventDefault()
    if(expanded && !callChannels) $('toggleChannels').click()
    tree.open()
  }
}
window.onkeyup=e=>{if(voice && ptt.matches(e)) voice.pressed=false}
window.onblur=()=>{if(voice) voice.pressed=false}
api.listen((kind,value)=>{
  if(!voice) return
  if(kind==='ended'){
    const sharing=!!document.querySelector('#share-picker')
    reset();servers.show()
    $('loginError').textContent='Disconnected from the server.'+(sharing?' Screen sharing was cancelled; nothing was shared.':'')
    return
  }
  if(kind==='connecting'){if(!state && $('connect').disabled) pending(`Waiting ${value.seconds} s for TeamSpeak…`);return}
  if(kind==='fileProgress'){files.progress(value);return}
  if(kind==='connectionInfo'){diag.receive(value);return}
  if(kind==='voice'){voice.receive(whisper.receive(value)); return}
  if(kind==='composing'){extras.composing(value); return}
  if(kind==='state'){
    const first=!state, changed=state?.channel!==value.channel, wasChannel=room===state?.channel
    let lostRecipient=false
    for(const p of state?.people||[]) if(!value.people.some(q=>q.id===p.id && q.ref===p.ref)) {
      const key='dm:'+p.id
      history.delete(key);threads.delete(key);unread.delete(key);drafts.delete(key);positions.delete(key);voice.forget(p.id)
      if(room===key) lostRecipient=true
    }
    extras.roster(state,value)
    if(first) threads.set('server','Server chat')
    state=value
    diag.update()
    whisper.update(state)
    if(changed){
      call?.destroy()
      call=createCall(warn,channels)
      call.setDeaf(voice.deaf)
    }
    const key=JSON.stringify([state.server,state.channel,state.channels,state.people,state.fileScope])
    $('ping').replaceChildren(icon('bars'),'Voice Connected')
    $('connection').title=state.ping!=null?Math.round(state.ping)+' ms · Show call':'Show call'
    if(previous===key) return
    previous=key
    if(lostRecipient) return pauseChat('The private recipient left or changed identity.')
    const requested=changed && pendingJoin?.id===state.channel && pendingJoin.selection===selection
    if(changed) pendingJoin=null
    if(first || requested) return select(state.channel)
    if(changed && wasChannel) return pauseChat('Your voice channel changed.')
    render()
  }
  if(kind==='chat'){
    const id=value.room
    if(id==='server') threads.set(id,'Server chat')
    else if(id.startsWith('dm:') && !value.own) threads.set(id,value.author)
    extras.received(value)
    const list=history.get(id)||[]
    value.at=Date.now()
    value.time=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
    list.push(value); history.set(id,list.slice(-300))
    if(room===id){
      const log=$('messages'), nearEnd=log.scrollHeight-log.scrollTop-log.clientHeight<90
      message(value);if(log.childElementCount>302) log.children[2].remove()
      if($('conversation').hidden && !value.own){unread.add(id);$('chatView').classList.add('unread')}
      else if(nearEnd || value.own) log.scrollTop=log.scrollHeight
    }else unread.add(id)
    if(state) channels()
  }
})
