import {Voice,input} from './voice.js'
import {output} from './output.js'
import {icon,glyph} from './icons.js'
import {createCall} from './call.js'
import './speaker-cue.js'
import {micCue} from './mic-cue.js'
import {createServers} from './servers.js'
import {createMediaLibrary} from './media-library.js'
import {createClipAsk} from './clip-access.js'
import {richMessage} from './rich-message.js'
import {createChannelTree,endpoint} from './channel-tree.js'
import {createIdentity} from './identity.js'
import {chimes} from './chimes.js'
import {createChatExtras} from './chat-extras.js'
import {prefs} from './prefs.js'
import {mountEmoji} from './emoji.js'
import {createDiagnostics,badges,ptt} from './diagnostics.js'
import {createModeration} from './moderation.js'
import {createWhisper} from './whisper.js'
import {createServerAdmin} from './server-admin.js'
import {createClipThat} from './clip-that.js'
import {hotkeys} from './hotkeys.js'
import {createMicTest} from './mic-test.js'
import {createUpdater} from './updater.js'
import {createOverlay} from './overlay-control.js'
import {createChatSearch} from './chat-search.js'
import {createUserPop} from './user-pop.js'
import {createAvatars} from './avatars.js'
import {createOfflineMessages} from './offline-messages.js'
import {createUserAudio} from './user-audio.js'
import {userNotes} from './user-notes.js'
import {createRecorder} from './recorder.js'
import {createDesktop} from './tray-hotkeys.js'
import {createIdle} from './idle.js'
import {mountHotkeys} from './hotkeys.js'
import {mountKeybinds} from './hotkeys-settings.js'
import './soundpack.js'
import {tally} from './tally.js'
import {createAiAgents} from './ai-agents.js'
import {createSoundboard} from './soundboard.js'
// Wave 026 native TS6 platform UI: badges/icons, invites, branding, profile, Streamer Mode.
import {decorate as tsBadges,serverHeader,mountIconCache} from './ts-icons.js'
import {mountInvites,mountProtocolSetting} from './invites.js'
import {mountBranding,mountBrandingSetting} from './server-branding.js'
import {phonetic,mountProfile} from './profile-depth.js'
import {mountStreamer} from './streamer-settings.js'
import {createEditor} from './editor/editor.js'
import {mountCallHeader,sideTabs} from './call-header.js'
const $=id=>document.getElementById(id), api=window.stage
// Theme, density, font scale, clock and channel list width (classic script in <head>).
const appearance=window.soundstageAppearance
const main=document.querySelector('main')
// Media A (ui/media-library.js): the Files column, the on-stage viewer,
// uploads and drops. Created below, once the view state exists.
let media=null
const overlay=createOverlay({api,$,warn})
// Tray menu and global hotkeys press the same controls a user would, so every
// mute, deafen and lost-microphone guard applies.
const desktop=createDesktop({api,$,warn,act:{
  mute:()=>{
    if(!voice) return
    if($('mic').disabled) return warn(voice.deaf?'Undeafen to use your microphone.':'Your microphone is still switching. Try again.')
    $('mic').click()
  },
  deafen:()=>{ if(voice && !$('ears').disabled) $('ears').click() },
  away:()=>{
    const me=state?.people.find(p=>p.id===state.self)
    if(!me) return
    // Auto-Away holds the Away (or just ended it): back to Online, once.
    if(idle.clearAutoAway()) return
    void api.request('away',{away:!me.isAway,message:''}).then(err=>{ if(err) warn(err) })
  },
  disconnect:()=>{ if(state) $('leave').click() },
}})
const identity=createIdentity({api,openers:[$('identityOpen'),$('identitySettings')]})
// The user menu (right-click / Shift+F10 on anyone) reaches back into the
// app for direct messages, Watch, avatars and the whisper list.
const moderation=createModeration({api,select:id=>select(id),onPoke:()=>chimes.play('poke'),user:{
  openDM:p=>{
    if(!state?.people.some(q=>q.id===p.id && q.ref===p.ref)) return warn(`${p.name} is no longer connected.`)
    const key='dm:'+p.id;threads.set(key,p.name);select(key)
    if(!$('text').disabled) $('text').focus()
  },
  streams:id=>call?.streamsOf(id) ?? [],
  whisper:()=>whisper,
  avatar:(name,p)=>avatar(name,p),
  invite:channel=>invites.open(channel),
}})
const admin=createServerAdmin({api})
// First-connect ask for admins (ui/clip-access.js, contract §7.3).
const clipAsk=createClipAsk({api,warn,openTools:()=>admin.openTab('clips'),server:()=>servers.current?.address || state?.server || '',serverName:()=>state?.server || ''})
const avatars=createAvatars({api})
createOfflineMessages({api})
// Invite people (beside the server name), Join from a ts3server:// link
// (joinInvite below), the server's banner/host button/host message, and the
// Settings > Account and app rows for profile, link handler, banners, icons.
const invites=mountInvites({join:arg=>joinInvite(arg),warn,serverName:()=>state?.server})
const branding=mountBranding({warn})
mountProfile($('settingsSlotProfile'))
mountProtocolSetting($('settingsSlotLinks'))
mountBrandingSetting($('settingsSlotLinks'))
mountIconCache($('settingsSlotLinks'))
const el=(tag,text='',cls='')=>{
  const node=document.createElement(tag)
  node.textContent=text; node.className=cls
  return node
}
// Initials, replaced by the person's TeamSpeak avatar when they have one.
const avatar=(name,person)=>{
  const node=el('span',Array.from(name).slice(0,2).join('').toUpperCase(),'avatar tint'+(Array.from(name).reduce((n,c)=>n+c.codePointAt(0),0)%5))
  node.setAttribute('aria-hidden','true')
  return avatars.decorate(node,person)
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
// The Voice of a connection that should go live once (see joinLive).
let joining=null
let sideChat=false, sideFiles=false, call
// Set once the soundboard exists (see panels(), D7).
let boardShown=()=>!$('soundboard').hidden, closeBoard=()=>{}
media=createMediaLibrary({api,warn,
  layout:{show:on=>showFiles(on),chat:()=>openSide('chat'),people:()=>openSide('people'),close:()=>closeSide(),
    // The theater's own gate puts each stream's sound back after a file played.
    regate:()=>call?.setDeaf(voice?.deaf ?? false)},
  server:()=>servers.current?.address || state?.server || '',
  people:()=>state?state.people.filter(p=>p.channel===state.channel).length:0,
  channels:()=>state?.channels ?? []})
// Files opens beside the call (the side slot), like the side chat.
function showFiles(on){
  if(!state) return
  if(!on){ sideFiles=false; return panels() }
  if(room!==state.channel) select(state.channel)
  sideFiles=true
  callView(true,false)
}
// Per-user volume by UID, input gain, PTT release delay, stream ducking,
// notification volume and quiet mode (ui/user-audio.js).
const pro=createUserAudio({$,voice:()=>voice,state:()=>state,call:()=>call,serverUnmute:p=>moderation.serverUnmute(p),serverMute:(p,m)=>moderation.serverMute(p,m),warn})
const drafts=new Map(), positions=new Map()
const extras=createChatExtras({api,$,warn,current:()=>({state,room,viewing:!$('conversation').hidden}),rerender:()=>{if(state && room) showMessages()}})
chimes.muted=()=>!voice || voice.deaf || !!safeMode?.mutesChimes()
const narrow=matchMedia('(max-width: 1020px)')
const singlePanel=matchMedia('(max-width: 1159px)')
let chatMembers=!narrow.matches && prefs.get('members'), callMembers=false, callChannels=!singlePanel.matches
glyph($('prefs'),'settings','Voice settings')
glyph($('togglePeople'),'people','Toggle member list')
glyph($('chatView'),'chat','Toggle channel chat')
glyph($('send'),'send','Send message')
glyph($('attach'),'plus','Channel files · upload or download')
glyph($('deniedDismiss'),'close','Dismiss')
mountEmoji($('composer'),$('text'),$('messages'))
// Discord order: Files, message, Emoji, Send. Send is addressed by its id.
$('composer').append($('send'))
$('attach').onclick=()=>$('files').click()
for (const id of ['leave','hangup']) glyph($(id),'phone','Disconnect from server')
for (const [id,target] of Object.entries({home:'prefs',callMic:'mic',callAudio:'ears',callWhisper:'whisper',hangup:'leave'})) $(id).onclick=()=>$(target).click()
$('toggleChannels').prepend(icon('down'))
// Updates: start screen and Settings open the dialog; while connected a newer
// release shows only as a dot on the rail, settings gear, and Account tab.
createUpdater({api,openers:[$('updatesOpen'),$('updatesSettings')],indicators:[$('home'),$('prefs'),$('settingsTabAccount')],connected:()=>!!state})
// The call view's side column (Chat, People or Files) as one tabbed surface
// (contract M1, §7.1); the Files head lives in ui/media-library.js.
function openSide(kind){
  const fromTab=document.activeElement?.classList.contains('ml-tab')
  if(kind==='chat'){ callView(true,true); if(!$('text').disabled) $('text').focus(); return }
  if(kind==='files') return showFiles(true)
  callMembers=true; sideFiles=false
  if(singlePanel.matches) callChannels=false
  if(sideChat) callView(true,false)
  else panels()
  if(fromTab) peopleHead.tab('people').focus()
}
function closeSide(){
  callMembers=false; sideFiles=false
  callView(true,false)
  $('chatView').focus()
}
const sideCount=()=>state?state.people.filter(p=>p.channel===state.channel).length:0
const chatHead=sideTabs({active:'chat',open:openSide,close:closeSide,count:sideCount,files:()=>!$('callFiles')?.hidden,closeLabel:'Close channel chat'})
const peopleHead=sideTabs({active:'people',open:openSide,close:closeSide,count:sideCount,files:()=>!$('callFiles')?.hidden,closeLabel:'Close member list'})
chatHead.close.id='closeChat'
$('sideHeading').append(chatHead.node)
$('online').append(peopleHead.node)
const sideHeads=[chatHead,peopleHead]
// Compact call (under 1160 px): the Soundboard and a side column never share
// the stage; opening one closes the other (D7). The board reports via #soundboard.
new MutationObserver(()=>{
  if(!boardShown() || !expanded || !singlePanel.matches || !(sideChat || sideFiles || callMembers)) return
  callMembers=false; sideFiles=false
  callView(true,false)
}).observe($('soundboard'),{attributes:true,attributeFilter:['hidden']})
function panels(){
  const people=expanded?callMembers && !sideChat && !sideFiles:chatMembers
  const sidebar=!expanded || callChannels
  if(expanded && singlePanel.matches && (sideChat || sideFiles || people) && boardShown()) closeBoard()
  main.classList.toggle('inCall',expanded)
  main.classList.toggle('withChat',sideChat)
  main.classList.toggle('withMembers',people)
  main.classList.toggle('withFiles',expanded && sideFiles)
  media?.column(expanded && sideFiles)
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
    if(callMembers) sideFiles=false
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
    callMembers=false; sideFiles=false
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
  if(!open || sideChat) sideFiles=false
  if(!open || sideChat || sideFiles) callMembers=false
  if(singlePanel.matches && (sideChat || sideFiles)) callChannels=false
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
  search.sync()
  syncNav()
  $('kind').replaceChildren(icon(open?'speaker':room===state.channel?'hash':room==='server'?'megaphone':'chat'))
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
// One header row with a ⋯ overflow and a fit ladder (ui/call-header.js, D1).
mountCallHeader({$,main})
$('connection').onclick=()=>{if(room!==state.channel) select(state.channel);callView(true)}
$('liveCount').onclick=()=>$('connection').click()
$('badge').onclick=()=>select(state.channel)
const history=new Map(), threads=new Map(), unread=new Set(), timers=new Map(), counts=new Map()
// Unread counts ride on the unread set: a count only means something while
// its room is still unread, so a cleared room starts again from one.
function markUnread(id){
  if(!unread.has(id)) counts.set(id,0)
  unread.add(id); counts.set(id,(counts.get(id)||0)+1)
}
const unreadCount=id=>unread.has(id)?counts.get(id)||1:0
// Local nicknames (ui/user-notes.js) are display only: threads, requests and
// copies keep the real server nickname.
const shown=p=>p.id===state?.self?p.name:userNotes.displayName(p)
const dmPerson=id=>state?.people.find(p=>'dm:'+p.id===id && p.name===threads.get(id))
const roomLabel=id=>id==='server'?'Server broadcast':dmPerson(id)?shown(dmPerson(id)):threads.get(id)
const channelName=()=>state?.channels.find(c=>c.id===state.channel)?.name || 'channel'
function warn(text,informational=false){
  // A background progress update must not replace an actionable error.
  if(informational && !$('notice').hidden) return
  $('notice').hidden=false; $('notice').textContent=text
  clearTimeout(alertTimeout); alertTimeout=setTimeout(()=>$('notice').hidden=true,5200)
}
function speaking(id){
  // Your own voice frames count as activity for Auto-Away.
  if (id==='self') idle.activity('voice')
  if (!state) return
  if (id==='self') tally.talking()
  const peer=id==='self'?state.self:id
  const nodes=[$('tile'+peer),$('participant'+peer),$('member'+peer),peer===state.self && $('me')].filter(Boolean)
  nodes.forEach(n=>n.classList.add('talking'))
  // The overlay hears only the edges: first frame and 260 ms of silence.
  if(!timers.has(id)) overlay.talk(peer,true)
  clearTimeout(timers.get(id)); timers.set(id,setTimeout(()=>{
    nodes.forEach(n=>n.classList.remove('talking'))
    timers.delete(id)
    overlay.talk(peer,false)
  },260))
}
function reset(){
  diag.reset()
  userPop.reset(); search.reset(); autoJoin=null
  whisper.reset()
  idle.reset()
  extras.reset(); chimes.detach(); pro.reset()
  media.reset(); clipAsk.reset()
  tree.reset()
  call?.destroy();call=null
  expanded=sideChat=sideFiles=false
  drafts.clear();positions.clear();callMembers=false;callChannels=!singlePanel.matches
  state=previous=room=null
  pendingJoin=null; selection++
  joining=null
  // Release a microphone test and a recording before their voice context goes.
  micTest.stop()
  recorder.reset()
  tally.reset()
  aiAgents.reset()
  board.reset()
  voice?.close(); voice=null
  busy=unmuting=false
  history.clear(); threads.clear(); unread.clear(); counts.clear(); hideDenied()
  for (const id of timers.values()) clearTimeout(id)
  timers.clear()
  overlay.reset()
  desktop.status(null)
  avatars.reset()
  // Clip That: the replay worker (and its RAM ring) ends here; no flag request.
  clipThat.reset()
  lockedChannel=null
  $('chatView').classList.remove('unread')
  $('notice').hidden=true
  for (const id of ['filter','text','key','password']) $(id).value=''
  for (const id of ['messages','channels','people','stage','dms']) $(id).replaceChildren()
  document.querySelectorAll('dialog[open]').forEach(d=>d.close('cancel'))
  main.hidden=true; $('welcome').hidden=false
}
const servers=createServers({el,disconnect,warn,identities:identity})
const tree=createChannelTree({choose,renderPeer,openChat:()=>openChannelChat(),drop:dropMember})
// Clip editor (ui/editor/): opens over the app from the start screen, the
// channel header or window.soundstageEditor.open({handleId, name}) (Clip That,
// Media). Created before the shortcuts sheet so its keys come first.
glyph($('editorTool'),'scissors','Clip editor')
$('editorOpen').prepend(icon('scissors'))
const editor=createEditor({api,openers:[$('editorOpen'),$('editorTool')],
  where:()=>state ? {channel:state.channels.find(c=>c.id===state.channel)?.name || 'your channel'} : null,
  // Share: the channel's Files panel, then its upload picker once the list has loaded.
  share:async()=>{
    if(!state) return
    showFiles(true)
    const up=$('mlUpload')
    for(let i=0;i<100 && up?.disabled;i++) await new Promise(r=>setTimeout(r,100))
    up?.focus(); if(up && !up.disabled) up.click()
  }})
window.soundstageEditor=Object.freeze({open:arg=>editor.open(arg)})
const diag=createDiagnostics({request:api.request,state:()=>state,whisperKey:()=>whisper.key,closeOthers:()=>userPop.close()})
// Bottom-left user card on #me; only one dock popover (it or Connection info) at a time.
const userPop=createUserPop({api,state:()=>state,avatar,server:()=>servers.current?.label,warn,
  closeOthers:()=>diag.closeInfo(),openSettings:()=>$('prefs').click(),openSheet:()=>diag.openSheet(),openIdentity:from=>identity.open(from)})
editor.shortcuts(document.querySelector('#shortcuts .ssKeys'))
// Ctrl+F in the visible conversation.
const search=createChatSearch({$,current:()=>({state,room}),visible:()=>!main.hidden && !$('conversation').hidden})
const whisper=createWhisper({api,warn,activity:speaking,voice:()=>voice,state:()=>state,pttCode:()=>ptt.code})
// Global hold keys: push to talk / whisper from other apps ('global' hold source).
mountHotkeys({api,voice:()=>voice,whisper})
mountKeybinds({whisperKey:()=>whisper.key})
const micTest=createMicTest({voice:()=>voice})
// Local recording (call bar and voice dock): opt-in, announced to the server.
const recorder=createRecorder({api,voice:()=>voice,warn,buttons:[$('record'),$('callRecord')]})
// Header tally rack (ui/tally.js): the Mic bug acts exactly like #mic; Rec
// mirrors the recorder and stops it.
tally.micActions({toggle:()=>$('mic').click(),undeafen:()=>$('ears').click()})
tally.followRecorder($('record'))
// BYOK AI agents (ui/ai-agents.js): Settings tab, channel Summon popover,
// [AI] bugs and owner controls, tally 'ai' slot, Local Assistant drawer.
const aiAgents=createAiAgents({api,warn,state:()=>state,voice:()=>voice,whisperKey:()=>whisper.key,
  openSettings:()=>{ if(!$('settings').open) $('prefs').click(); settingsTab($('settingsTabAgents')) }})
// Local soundboard (ui/soundboard.js): Cart Wall docked under the stage, the
// dock / call strip buttons, the rack's Board bug and Settings > Soundboard.
const board=createSoundboard({api,$,warn,state:()=>state,voice:()=>voice,whisper:()=>whisper,
  openCall:()=>{ if(state && !(expanded && room===state.channel)) $('connection').click() }})
closeBoard=()=>board.close()
// Streamer-Safe Mode: Settings tab, the rack's Safe bug, Ctrl Alt S, redaction tags.
const safeMode=mountStreamer({warn,context:()=>state?{server:state.server,channel:state.channels.find(c=>c.id===state.channel)?.name,address:servers.current?.address}:{}})
const idle=createIdle({api,$,warn,state:()=>state,voice:()=>voice,mute:()=>{ if(voice && !voice.muted) void audio(true,voice.deaf) }})
// Push-to-talk / whisper mic clicks (Voice & Audio), stored only when changed.
$('micClicks').checked=chimes.clicks
$('micClicks').onchange=()=>{ chimes.clicks=$('micClicks').checked }
$('micClickPreview').onclick=()=>{ $('micClickState').textContent=chimes.preview() }
// Clip That (ui/clip-that.js): memory-only replay buffer, Settings tab, tally
// 'clip' slot, call-strip Clip button, the 'clip' hotkey and clip chat cards.
const clipThat=createClipThat({api,voice:()=>voice,state:()=>state,call:()=>call,hotkeys,tally,warn,
  openSettings:()=>{ if(!$('settings').open) $('prefs').click(); settingsTab($('settingsTabClip')) },
  openKeybinds:()=>settingsTab($('settingsTabKeybinds'))})
// A member dropped on a channel in the tree: yourself switches channel
// (password prompt included); anyone else is a server move, which the
// server allows or refuses.
async function dropMember(p,c){
  if(!state) return
  if(p.id===state.self) return choose(c)
  let r
  try { r=await api.request('moderation',{op:'move',client:p.id,ref:p.ref,channel:c.id,password:''}) } catch { r={error:'Request failed.'} }
  const error=typeof r==='string' ? r : r?.error
  if(error) warn(`Could not move ${p.name}: ${error}`+(c.locked && /password/i.test(error)?' Right-click them and choose Move to channel… to enter the password.':''))
  else moderation.say(`Moved ${p.name} to ${c.name}.`)
}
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
  const {address,nickname,identityId}=record
  await start(record,save,()=>{
    const request=api.request('connect',{address,nickname,password:$('password').value,identityId:identityId||undefined})
    $('password').value=''
    return request
  })
}
// A ts3server:// invite (ui/invites.js). Join runs the same start-up as
// Connect, through invite('join') so the link's passwords stay in main.
// Another server is left first (the page's own disconnect); the same server
// only moves you to the invite's channel. inviteMove lets the channel change
// that follows open that channel's chat instead of pausing it.
let inviteMove=null
async function joinInvite(arg){
  clearTimeout(inviteMove); inviteMove=null
  if(arg.sameServer){
    if(!state) return {error:'Not connected.'}
    inviteMove=setTimeout(()=>{inviteMove=null},8000)
    const r=await api.invite('join',{id:arg.id})
    if(r?.error || r?.confirm){ clearTimeout(inviteMove); inviteMove=null }
    return r?.confirm ? {error:'Open the link again to join.'} : r
  }
  if(state || voice) await disconnect()
  if(state || voice || $('welcome').inert) return {error:'Disconnect from the current server first.'}
  const record={address:arg.address,nickname:arg.nickname,key:endpoint(arg.address),label:'',defaultChannel:'',identityId:''}
  inviteMove=setTimeout(()=>{inviteMove=null},20000)
  let reply
  await start(record,false,async()=>reply=await api.invite('join',{id:arg.id,nickname:arg.nickname,useSuggestedNickname:arg.useSuggestedNickname,redeemToken:arg.redeemToken,disconnect:true}))
  return reply ?? {error:'Joining failed.'}
}
// Connect (or an invite's Join): voice first, then send(), then go live.
// send() answers an error string or null (request('connect')), or
// {error}|{value} (invite('join')).
async function start(record,save,send){
  $('notice').hidden=true; $('loginError').textContent=''
  pending('Connecting…')
  let error, reply
  try {
    voice=new Voice(warn,speaking,dropMic)
    voice.onchain=()=>micTest.changed()
    chimes.attach()
    void output.check()
    // Collapsed channels saved for this server come back with its tree.
    void tree.server(record.address)
    autoJoin=record.defaultChannel?{name:record.defaultChannel,voice}:null
    reply=await send()
    error=typeof reply==='string' ? reply : reply?.error ?? (reply?.confirm ? 'Disconnect from the current server first.' : null)
  } catch {error='Unable to initialize the desktop client.'}
  pending()
  if(error){
    reset()
    // Host message mode 3: the server's message as a dialog, a short line here.
    $('loginError').textContent=branding.hostMessageQuit(error,record.label || record.address) ? 'The server closed the connection and showed a message.' : error
    $('password').focus()
  }else if(voice){
    servers.connected(record,save)
    main.focus()
    defaultChannel()
    // The handshake always joins muted; a lost microphone stays lost until
    // chosen again. Then go live on voice activity unless the user chose to
    // join servers muted.
    const v=voice
    if(input.ready) await input.check()
    if(v!==voice) return
    if(prefs.get('joinMuted')){ if(!input.ready) warn(micLost()) }
    else { joining=v; void joinLive() }
  }
}
// Unmute once per connection, after the first roster arrives. Never after a
// lost or refused microphone, never over a user's own mute or deafen in the
// meantime; any failure leaves you muted and connected with a notice.
const joinNotice='Microphone unavailable — joined muted. Check Voice settings.'
async function joinLive(){
  const v=voice
  if(!v || joining!==v || !state) return
  joining=null
  if(!v.muted || v.deaf || busy) return
  if(!input.ready) return warn(joinNotice)
  await audio(false,false,joinNotice)
  // Access refused (or the device vanished) while opening it: input is now lost.
  if(v===voice && v.muted && !input.ready) warn(joinNotice)
}
async function disconnect(next){
  if(!state || $('welcome').inert) return
  // A recording keeps its last chunk: save and close it, then leave.
  if(recorder.active){ await recorder.finish(); if(!state || $('welcome').inert) return }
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
  // After the draft and scroll position are kept: search belongs to one room.
  search.close()
  room=id; expanded=sideChat=false; unread.delete(room)
  hideDenied()
  $('text').blur(); $('text').value=drafts.get(id)??''
  // Only inactive conversations have a cached draft. The composer owns this one.
  drafts.delete(id)
  $('text').disabled=$('send').disabled=!id
  render(); showMessages(); restoreScroll()
}
// The # row, the chat button on your voice channel and the scope banner all
// open the text chat of the channel you are in, as a full chat view.
function openChannelChat(){
  if(!state) return
  if(room!==state.channel) select(state.channel)
  else if(expanded) callView(false)
  $('textChat').scrollIntoView({block:'nearest'})
  if(!$('text').disabled) $('text').focus()
}
// Server broadcast refused (TeamSpeak 2568, admin-only by default). Offer the
// channel chat instead; the unsent text moves along only on that click.
let denied=null
function hideDenied(){ denied=null; $('broadcastDenied').hidden=true }
function showDenied(text,restored){
  denied={text,restored}
  $('broadcastDenied').querySelector('span').textContent=restored?'Your message was not sent. It is still in the box below.':'Your message was not sent.'
  $('broadcastDenied').hidden=false
  syncNav()
}
function switchToChannel(){
  if(!state || room!=='server') return hideDenied()
  let moving=$('text').value
  if(denied && !denied.restored && denied.text) moving=[denied.text,moving].filter(Boolean).join('\n')
  // Cleared first so the server composer keeps no copy of the moved text.
  $('text').value=''
  select(state.channel)
  if(moving){
    const kept=$('text').value
    $('text').value=kept?kept+(kept.endsWith('\n')?'':'\n')+moving:moving
  }
  $('textChat').scrollIntoView({block:'nearest'})
  $('text').focus()
  $('text').setSelectionRange($('text').value.length,$('text').value.length)
}
$('deniedSwitch').onclick=switchToChannel
$('deniedDismiss').onclick=()=>{hideDenied();$('text').focus()}
$('scopeSwitch').onclick=openChannelChat
$('channelChatBtn').onclick=openChannelChat
$('serverBroadcastBtn').onclick=()=>select('server')
// Sidebar state that follows the view, updated in place (never rebuilt
// between a press and its release).
const chatRow={hash:icon('hash'),name:el('span','','channelName'),count:el('span','','count')}
$('channelChatBtn').append(chatRow.hash,chatRow.name,chatRow.count)
const broadcastRow={count:el('span','','count')}
$('serverBroadcastBtn').append(icon('megaphone'),el('span','Server broadcast','channelName'),broadcastRow.count)
$('serverBroadcastBtn').title='Server broadcast · reaches everyone on this server. Most servers only let admins send here.'
function syncNav(){
  if(!state) return
  // One highlighted row at a time: # while the chat is the main view, the
  // voice row while the call is (side chat included).
  const name=channelName(), viewing=room===state.channel && !expanded, n=unreadCount(state.channel)
  const btn=$('channelChatBtn')
  if(chatRow.name.textContent!==name) chatRow.name.textContent=name
  chatRow.count.textContent=n>99?'99+':n||''
  chatRow.count.hidden=!n
  btn.classList.toggle('active',viewing); btn.classList.toggle('unread',!!n)
  if(viewing) btn.setAttribute('aria-current','page'); else btn.removeAttribute('aria-current')
  btn.title=`#${name} · text chat for everyone in your voice channel`
  btn.setAttribute('aria-label',`#${name} channel chat`+(n?`, ${n} unread`:''))
  // Your voice channel row is the call; it is highlighted while the call shows.
  const voiceRow=document.querySelector('#channels .channelGroup>.item[aria-current=true]')
  for(const r of document.querySelectorAll('#channels .channelGroup>.item.active')) if(r!==voiceRow) r.classList.remove('active')
  voiceRow?.classList.toggle('active',room===state.channel && expanded)
  const s=unreadCount('server'), server=$('serverBroadcastBtn')
  broadcastRow.count.textContent=s>99?'99+':s||''
  broadcastRow.count.hidden=!s
  server.classList.toggle('active',room==='server')
  server.classList.toggle('unread',!!s)
  server.setAttribute('aria-label','Server broadcast'+(s?`, ${s} unread`:''))
  for(const id of ['scopeSwitch','deniedSwitch']){
    const label=id==='scopeSwitch'?`Open #${name} chat`:`Switch to #${name}`
    if($(id).textContent!==label) $(id).textContent=label
  }
  $('deniedSwitch').title=`Move your message to #${name} and send it there`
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
    // A recording covers one channel: save it before switching.
    if(recorder.active) await recorder.finish('Recording stopped: you switched channels.')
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
// A saved (or typed) default channel: joined once per connection through
// join(), only when it exists, is not password-locked and is not already
// your channel. Otherwise you stay where the server put you, with a note.
let autoJoin=null
function defaultChannel(){
  const want=autoJoin
  if(!want || !state || want.voice!==voice) return
  autoJoin=null
  const name=want.name, folded=name.toLocaleLowerCase()
  const exact=state.channels.find(c=>c.name===name), loose=state.channels.filter(c=>c.name.toLocaleLowerCase()===folded)
  const ch=exact || (loose.length===1?loose[0]:null)
  if(!ch) return warn(`Default channel “${name}” isn’t on this server. You stayed in ${channelName()}.`,true)
  if(ch.id===state.channel) return
  if(ch.locked) return warn(`Default channel “${ch.name}” needs a password. You stayed in ${channelName()}; select it to enter the password.`,true)
  void join(ch.id)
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
  const person=button(shown(p),()=>{
    if(p.id===state.self) return $('connection').click()
    const key='dm:'+p.id;threads.set(key,p.name);select(key)
  })
  person.id='participant'+p.id;person.classList.add('participant')
  person.title=p.id===state.self?`${p.name} (you) · Show call`:`Message ${shown(p)}`
  person.setAttribute('aria-label',person.title+(p.deaf?', deafened':p.muted?', muted':''))
  if(p.id!==state.self) userNotes.paint(person,p)
  person.prepend(avatar(p.name,p))
  if(p.muted || p.deaf) person.append(icon(p.deaf?'headphoneOff':'mute'))
  badges(person,p)
  tsBadges(person,p); phonetic(person,p)
  if(p.id!==state.self) pro.markLocal(person,p)
  const peer=el('div','','voicePeer')
  peer.append(person);group.append(peer)
  aiAgents.peer(person,p)
  if(c.id===state.channel) call?.shortcuts(person,p.id)
  const links=peer.querySelectorAll('.watchLink')
  if(links.length) person.after(el('span','Live','onAir'))
  if(links.length && c.id===state.channel) liveHere.add(p.id)
  for(const link of links) link.setAttribute('aria-label',link.title)
}
const liveHere=new Set()
// Direct messages only: the server-wide broadcast has its own row below.
function closeThread(id){
  if(room===id) select(state.channel)
  threads.delete(id); unread.delete(id)
  channels()
  $('channelChatBtn').focus()
}
function channels(){
  liveHere.clear()
  tree.render(state,room,unread)
  if(!$('stopShare').hidden) liveHere.add(state.self)
  overlay.update(state,liveHere)
  $('dms').replaceChildren()
  const dms=[...threads].filter(([id])=>id.startsWith('dm:'))
  if(dms.length) $('dms').append(el('h4','Direct messages'))
  for(const [id,real] of dms){
    const n=unreadCount(id), row=el('div','','dmRow'), name=roomLabel(id)
    const thread=button(name,()=>select(id),room===id)
    if(name!==real) thread.firstChild.title=userNotes.title(dmPerson(id))
    thread.classList.add('dm'); thread.prepend(avatar(real,state.people.find(p=>'dm:'+p.id===id)))
    thread.classList.toggle('unread',!!n)
    if(room===id) thread.setAttribute('aria-current','page')
    if(n) thread.append(el('span',n>99?'99+':String(n),'count'))
    thread.title=`Message ${name}`
    thread.setAttribute('aria-label',`${name}, direct message`+(n?`, ${n} unread`:''))
    const close=el('button','','dmClose')
    glyph(close,'close',`Close conversation with ${name}`)
    close.onclick=()=>closeThread(id)
    row.append(thread,close)
    $('dms').append(row)
  }
  syncNav()
}
function render(){
  $('welcome').hidden=true; main.hidden=false
  $('server').textContent=state.server; $('server').title=state.version
  serverHeader($('server'),state)
  const ch=state.channels.find(c=>c.id===state.channel)
  $('where').textContent=ch?.name || 'Voice'
  $('call').hidden=room!==state.channel
  media.update(state.fileScope,ch?.name,room===state.channel,state.server,state)
  $('attach').hidden=$('files').hidden
  $('attach').title=$('attach').ariaLabel=`Channel files · upload or download in #${ch?.name || 'channel'}`
  $('title').textContent=!room?'No conversation selected':roomLabel(room) || ch?.name || 'Channel'
  $('title').title=dmPerson(room)?userNotes.title(dmPerson(room)):$('title').textContent
  $('topic').classList.toggle('private',!!room?.startsWith('dm:'))
  $('topic').textContent=!room?'':room===state.channel?(ch?.topic==='Default Channel has no topic'?'':ch?.topic || ''):room==='server'?'Everyone on this server · usually admins only':'Private message'
  $('text').placeholder=room?'Message '+(room===state.channel?'#':'')+$('title').textContent:'Select a conversation to send'
  extras.scope()
  $('people').replaceChildren(); $('stage').replaceChildren()
  $('onlineText').textContent=`Online — ${state.people.length}`
  for(const t of sideHeads) t.update()
  for(const p of state.people){
    const me=p.id===state.self
    if(me){
      const name=el('span',p.name,'meName')
      name.append(el('small',p.deaf?'Deafened':p.muted?'Muted':'Mic on'))
      $('me').replaceChildren(avatar(p.name,p),name)
      userPop.me(p)
    }
    const item=button(shown(p)+(me?' (you)':''),()=>{
      if(me) return
      const id=`dm:${p.id}`; threads.set(id,p.name); select(id)
    })
    item.id='member'+p.id
    item.title=(me?`${p.name} (you) · Voice settings`:`Message ${shown(p)}`)+(p.deaf?' · Deafened':p.muted?' · Muted':'')
    item.setAttribute('aria-label',item.title)
    if(!me) userNotes.paint(item,p)
    if(p.deaf || p.muted) item.append(icon(p.deaf?'headphoneOff':'mute'))
    item.prepend(avatar(p.name,p)); badges(item,p); aiAgents.peer(item,p); $('people').append(item)
    if(me) item.onclick=()=>$('prefs').click()
    if(!me && p.channel===state.channel){
      // 0-200 % and Mute locally, saved by the member's UID.
      const {toggle,panel}=pro.member(p,item)
      const group=el('div','','memberRow');group.append(item,toggle);$('people').append(group,panel)
    }
    if(!me) pro.markLocal(item,p)
    if(p.channel===state.channel && room===state.channel){
      const tile=el('div','','tile'), label=el('b',shown(p))
      tile.id='tile'+p.id;tile.title=me?p.name:userNotes.title(p)
      // Focusable, so Shift+F10 opens the user menu from a call tile too.
      if(!me){ tile.tabIndex=0; tile.setAttribute('aria-label',tile.title+(p.deaf?', deafened':p.muted?', muted':'')) }
      if(p.deaf || p.muted) label.prepend(icon(p.deaf?'headphoneOff':'mute'))
      badges(label,p)
      tile.append(avatar(p.name,p),label);$('stage').append(tile)
      aiAgents.tile(tile,label,p)
      if(!me) pro.markLocal(tile,p,label)
    }
  }
  messageAvatars()
  channels(); controls(); callView(expanded)
}
function message(m){
  const node=el('div','','message'), body=el('div')
  const last=$('messages').lastElementChild
  if(last?.sender===m.author && m.at-last.at<300000) node.classList.add('follow')
  node.sender=m.author;node.at=m.at
  const text=richMessage(m.text,{...extras.rich(m),message:m})
  // Streamer Mode hides direct message text (category 'dm').
  if(String(m.room).startsWith('dm:')) text.setAttribute('data-sensitive','dm')
  node.classList.toggle('mentioned',!!text.mentioned)
  // Rendered in the chosen 12/24-hour clock; appearance.js retimes it on change.
  const time=el('time',appearance.time(m.at))
  time.dataset.at=m.at; time.dateTime=new Date(m.at).toISOString()
  node.author=el('b',m.author); node.uid=m.uid; authorName(node)
  body.append(node.author,time,text)
  // The author's avatar while that same roster entry is still here.
  node.from=m.from
  node.append(avatar(m.author,state?.people.find(p=>p.id===m.from && p.name===m.author)),body,extras.actions(m));$('messages').append(node)
}
// The author's local nickname (by the UID they wrote with), else theirs.
function authorName(node){
  const who={uid:node.uid,name:node.sender}, label=userNotes.displayName(who)
  if(node.author.textContent!==label) node.author.textContent=label
  if(label!==node.sender) node.author.title=userNotes.title(who); else node.author.removeAttribute('title')
}
// A local nickname or note set, changed or cleared: every view follows now.
userNotes.subscribe(()=>{
  if(!state || main.hidden) return
  render()
  for(const n of $('messages').querySelectorAll(':scope>.message')) if(n.author) authorName(n)
  search.refresh()
})
// An avatar added, replaced or removed also changes it on messages shown.
function messageAvatars(){
  for(const n of $('messages').querySelectorAll(':scope>.message')){
    const old=n.querySelector(':scope>.avatar'), fresh=old && avatar(n.sender,state.people.find(p=>p.id===n.from && p.name===n.sender))
    if(fresh && (fresh.dataset.avatarKey??'')!==(old.dataset.avatarKey??'')) old.replaceWith(fresh)
  }
}
function showMessages(){
  const log=$('messages'); log.replaceChildren()
  const intro=el('div','','threadIntro'),channel=room===state.channel,server=room==='server'
  const lead=channel?'This is the start of #'+$('title').textContent+' for this session. Everyone in your voice channel can read and send here.'
    :server?`Broadcasts reach everyone on ${state.server}. Most servers only let admins send them; to talk with your channel, use #${channelName()}.`
    :'Only messages received during this connection are shown.'
  intro.append(icon(channel?'hash':server?'megaphone':'chat'),el('h2',(channel?'Welcome to #':'')+$('title').textContent),el('p',lead))
  const date=el('div','','date')
  date.append(el('span',new Date().toLocaleDateString([],{month:'long',day:'numeric',year:'numeric'})))
  log.append(intro,date)
  for (const m of history.get(room)||[]) message(m)
  log.scrollTop=log.scrollHeight
  search.refresh()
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
    const here=turn===selection && target===room, restored=here && !$('text').value
    if(restored) $('text').value=text
    // 2568: broadcasting is admin-only on most servers; channel chat is not.
    if(target==='server' && error==='Permission denied.'){
      if(here) return showDenied(text,restored)
      return warn('Only server admins can broadcast to the whole server. Your message was not sent.')
    }
    warn(error)
  }else if(target==='server' && room==='server') hideDenied()
}
function controls(){
  const label=!voice.muted?'Mute':unmuting?'Cancel unmute':input.ready?'Unmute':'Microphone lost · choose one in Voice settings'
  for(const id of ['mic','callMic']){
    glyph($(id),voice.muted?'mute':'mic',label);$(id).disabled=(busy && !unmuting) || voice.deaf
    $(id).classList.toggle('off',voice.muted)
  }
  for(const id of ['ears','callAudio']){
    glyph($(id),voice.deaf?'headphoneOff':'headphones',voice.deaf?'Undeafen':'Deafen');$(id).disabled=busy
    $(id).classList.toggle('off',voice.deaf)
  }
  micCue(!input.ready,input.chosen.label)
  tally.mic({muted:voice.muted,deaf:voice.deaf,unmuting,lost:!input.ready,disabled:$('mic').disabled})
  desktop.status({connected:!!state,muted:voice.muted,deaf:voice.deaf,away:!!state?.people.find(p=>p.id===state.self)?.isAway,micLocked:$('mic').disabled,busy})
}
const micLost=()=>`Microphone lost: ${input.chosen.label}. You are muted. Choose a microphone in Voice settings, then unmute.`
// failure: notice for a microphone that cannot be opened (join uses its own).
// tone: a user's own mute/deafen press, answered with a feedback tone once applied.
async function audio(muted,deaf,failure='Microphone unavailable. Check permissions and device settings.',tone=false){
  const v=voice
  if(!v || busy) return
  const wasDeaf=v.deaf
  if(!muted && !input.ready) return warn(micLost())
  if(muted) whisper.end()
  if(deaf) whisper.deafened()
  busy=true; unmuting=!muted; controls()
  let resync=false
  try {
    if (muted) v.stop(); else await v.start()
    if (v!==voice) return
    // Cancelled before the server heard of it: nothing to undo.
    if (!muted && v.cancelled) { v.stop(); return }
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
    if(!muted && (v.cancelled || !v.live)) { v.stop(); resync=true }
    else v.muted=muted
    call?.setDeaf(deaf)
    // Deafen stops playback only; member gains (including 0) stay.
    if(deaf) v.releaseAll()
    if(tone && !resync) chimes.play(deaf!==wasDeaf ? (deaf?'deafen':'undeafen') : v.muted?'mute':'unmute')
  }catch{
    v.stop()
    // A lost input has already warned; a cancelled unmute needs no warning.
    if(v===voice && !v.cancelled && input.ready) warn(failure)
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
  v.cancelled=true; unmuting=false
  if(v.unmuteSent && !v.cancelling) v.cancelling=api.request('audio',{muted:true,deaf:v.deaf})
  controls()
  return true
}
// Capture ended without a user mute (input lost, access revoked, encoder
// failure): stop now, mute on the server too, never resume by itself.
function dropMic(reason){
  const v=voice
  if(!v) return
  v.stop(); cancelUnmute(); v.cancelled=true
  warn(reason)
  // Before the first roster the server already has us muted.
  if(busy || !state) controls()
  else void audio(true,v.deaf)
}
input.onlost=()=>{
  if($('settings').open) microphones()
  micTest.changed()
  dropMic(micLost())
}
$('mic').onclick=()=>{
  if(!voice) return
  // Muting while an unmute is pending cancels it.
  if(busy){ cancelUnmute(); return }
  void audio(!voice.muted,false,undefined,true)
}
// A mic press (pointer or Space) keeps the intent shown when it began. Mute
// and Cancel unmute act on press, so a press that lands just after the
// microphone went live mutes at once instead of transmitting until release,
// and holding Cancel unmute while the unmute completes can never leave the
// microphone live. Unmute still waits for the click (release). A press that
// began on Mute or Cancel unmute never unmutes on release.
let press=null
for(const id of ['mic','callMic','tallyMic']){
  const node=$(id)
  const down=()=>{
    press=voice && {node,mute:!voice.muted || unmuting}
    if(!voice || node.disabled) return
    if(busy){ if(cancelUnmute()) press.done=true }
    else if(!voice.muted && !voice.deaf){ press.done=true; void audio(true,false,undefined,true) }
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
$('ears').onclick=()=>audio(true,!voice.deaf,undefined,true)
// Settings: one dialog, a vertical tab list on the left. Every entry point
// opens on Voice & Audio; Identity switches to Account & App so the opener
// it returns focus to is visible.
const settingsTabs=[...document.querySelectorAll('#settingsTabs [role=tab]')]
// Grouped nav (On Air): Lucide icon + ellipsizing label per tab. Wave 026
// lanes un-hide their own tab; arrows and Home/End skip hidden ones.
for(const t of settingsTabs){
  const label=document.createElement('span')
  label.className='lbl'; label.append(...t.childNodes)
  t.replaceChildren(icon(t.dataset.icon || 'settings'),label)
}
function settingsTab(tab,focus=false){
  for(const t of settingsTabs){
    const on=t===tab
    t.setAttribute('aria-selected',String(on)); t.tabIndex=on?0:-1
    $(t.getAttribute('aria-controls')).hidden=!on
  }
  if(focus) tab.focus()
}
for(const t of settingsTabs){
  t.onclick=()=>settingsTab(t)
  t.onkeydown=e=>{
    const shown=settingsTabs.filter(x=>!x.hidden)
    const i=shown.indexOf(t), n=shown.length
    const next={ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:n-1}[e.key]
    if(next===undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault(); settingsTab(shown[(next+n)%n],true)
  }
}
$('identitySettings').addEventListener('click',()=>settingsTab($('settingsTabAccount')),true)
// The packaged app's user agent carries "Soundstage/<version>"; show nothing otherwise.
const appVersion=/\bSoundstage\/(\S+)/.exec(navigator.userAgent)?.[1]
if(appVersion){ $('appVersion').textContent='Version '+appVersion; $('settingsAbout').hidden=false }
$('prefs').onclick=()=>{
  settingsTab(settingsTabs[0])
  $('settings').showModal()
  void listDevices()
}
const deviceAttention=()=>$('settingsTabVoice').classList.toggle('attention',!$('inputState').hidden || !$('outputState').hidden)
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
  deviceAttention()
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
  deviceAttention()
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
  if(busy){ cancelUnmute(); voice.cancelled=true }
  else if(!voice.muted) void audio(true,voice.deaf)
  else controls()
}
$('output').onchange=()=>{
  const option=$('output').selectedOptions[0]
  if(!option || option.classList.contains('choose')) return
  void output.choose(option.value,option.text)
  prefs.set({output:option.value?{id:option.value,label:option.text}:null})
}
// Saved preferences. Transmit settings apply at once; joining muted applies
// from the next connection, and the start screen says which to expect.
$('mode').value=prefs.get('mode')
$('threshold').value=prefs.get('threshold')
$('mode').onchange=()=>prefs.set({mode:$('mode').value})
$('threshold').onchange=()=>prefs.set({threshold:$('threshold').value})
function joinHint(){
  $('joinHint').textContent=prefs.get('joinMuted')?"You'll join muted. Passwords are never saved.":'Voice active on join (change in Voice settings). Passwords are never saved.'
}
$('joinMuted').checked=prefs.get('joinMuted')
joinHint()
$('joinMuted').onchange=()=>{ prefs.set({joinMuted:$('joinMuted').checked}); joinHint() }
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
  // An Escape that closes a menu or popover (light dismiss) does only that.
  const popover=document.querySelector(':popover-open:not([popover=manual],[popover=hint])')
  if(e.code==='Escape' && !e.defaultPrevented && !popover && !document.querySelector('dialog[open]')){
    if(callMembers || (!expanded && narrow.matches && chatMembers)) $('togglePeople').click()
    else if(sideFiles){ if(!media.escape()) showFiles(false) }
    else if(sideChat) $('closeChat').click()
    else if(expanded && singlePanel.matches && callChannels) {$('toggleChannels').click();$('toggleChannels').focus()}
    else if(expanded && !call?.unpin()) callView(false)
  }
  if(ptt.matches(e)) voice.hold('app',true)
  if(e.ctrlKey && e.code==='KeyK' && !document.querySelector('dialog[open]')) {
    e.preventDefault()
    if(expanded && !callChannels) $('toggleChannels').click()
    tree.open()
  }
}
// Release (or focus lost while held): the push-to-talk release delay applies.
// The in-app key is the 'app' hold source; a global hold key ('global') can
// keep transmit open while the window is blurred or the in-app key released.
window.onkeyup=e=>{if(voice && ptt.matches(e)) voice.hold('app',false)}
window.onblur=()=>{if(voice) voice.hold('app',false)}
api.listen((kind,value)=>{
  if(!voice) return
  if(kind==='ended'){
    const sharing=!!document.querySelector('#share-picker')
    reset();servers.show()
    $('loginError').textContent='Disconnected from the server.'+(sharing?' Screen sharing was cancelled; nothing was shared.':'')
    return
  }
  if(kind==='connecting'){if(!state && $('connect').disabled) pending(`Waiting ${value.seconds} s for TeamSpeak…`);return}
  if(kind==='fileProgress'){media.progress(value);return}
  if(kind==='recording'){recorder.stopped(value);return}
  if(kind==='connectionInfo'){diag.receive(value);return}
  if(kind==='voice'){voice.receive(whisper.receive(value)); pro.heard(value); return}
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
    state=value
    aiAgents.update()
    board.update()
    avatars.update(state)
    // Saved per-user volume for everyone new to this connection (by UID).
    pro.roster(state)
    // Connected before the first roster: go live once it is shown.
    if(first && joining===voice) queueMicrotask(()=>void joinLive())
    userPop.update()
    whisper.update(state)
    idle.update()
    // Clip That: a channel change wipes the replay ring at once.
    clipThat.update()
    if(changed){
      call?.destroy()
      call=createCall(warn,channels)
      call.setDeaf(voice.deaf)
      pro.called(call)
    }
    const key=JSON.stringify([state.server,state.channel,state.channels,state.people,state.fileScope])
    $('ping').replaceChildren(icon('bars'),'Voice Connected')
    $('connection').title=state.ping!=null?Math.round(state.ping)+' ms · Show call':'Show call'
    if(previous===key) return
    previous=key
    if(lostRecipient) return pauseChat('The private recipient left or changed identity.')
    const requested=changed && ((pendingJoin?.id===state.channel && pendingJoin.selection===selection) || !!inviteMove)
    if(changed && !first && inviteMove){ clearTimeout(inviteMove); inviteMove=null }
    if(changed) pendingJoin=null
    if(first){ select(state.channel); clipAsk.connected(); return defaultChannel() }
    if(requested) return select(state.channel)
    if(changed && wasChannel) return pauseChat('Your voice channel changed.')
    render()
  }
  if(kind==='chat'){
    const id=value.room
    if(id.startsWith('dm:') && !value.own) threads.set(id,value.author)
    // Who wrote it (UID), for their local nickname; own messages keep yours.
    if(!value.own) value.uid=state?.people.find(p=>p.id===value.from && p.name===value.author)?.uid ?? ''
    extras.received(value)
    // Quiet mode holds back overlay chat toasts (chimes check it themselves).
    if(!chimes.quiet) overlay.chat(value,room===id && !$('conversation').hidden && document.hasFocus())
    const list=history.get(id)||[]
    value.at=Date.now()
    value.time=appearance.time(value.at)
    list.push(value); history.set(id,list.slice(-300))
    if(room===id){
      const log=$('messages'), nearEnd=log.scrollHeight-log.scrollTop-log.clientHeight<90
      message(value);if(log.childElementCount>302) log.children[2].remove()
      search.refresh()
      if($('conversation').hidden && !value.own){markUnread(id);$('chatView').classList.add('unread')}
      else if(nearEnd || value.own) log.scrollTop=log.scrollHeight
    }else if(!value.own) markUnread(id)
    if(state) channels()
  }
})
