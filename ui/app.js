import {Voice,input} from './voice.js'
import {output} from './output.js'
import {icon,glyph} from './icons.js'
import {installTooltips,tip} from './tooltip.js'
import {createCall} from './call.js'
import './speaker-cue.js'
import {micCue} from './mic-cue.js'
import {createServers,BUSY} from './servers.js'
import {createRecover} from './recover.js' // [lane-join]
import {pathText,resolveRoom,roomRef,roomStep} from './rooms.js' // [lane-join]
import {createMediaLibrary} from './media-library.js'
import {createClipAsk} from './clip-access.js'
import {richMessage} from './rich-message.js'
import {createChannelTree} from './channel-tree.js'
import {fullRoom} from './channel-facts.js'
import {endpoint} from './endpoint.js'
import {createBecomeAdmin,roleOf} from './become-admin.js'
import {createIdentity} from './identity.js'
import {chimes} from './chimes.js'
import {createChatExtras} from './chat-extras.js'
import {prefs} from './prefs.js'
import {mountEmoji} from './emoji.js'
import {createDiagnostics,badges,ptt} from './diagnostics.js'
import {createModeration} from './moderation.js'
import {createWhisper} from './whisper.js'
import {mountWhisperSets} from './whisper-sets-ui.js' // [lane-whisper]
import {createTalkRequest} from './talk-request.js' // [lane-talk]
import {createServerAdmin} from './server-admin.js'
import {createClipThat} from './clip-that.js'
import {hotkeys} from './hotkeys.js'
import {createMicTest} from './mic-test.js'
import {createUpdater} from './updater.js'
import {mountUpdateHome} from './update-home.js'
import {mountWhatsNew} from './whats-new.js'
import {createOverlay} from './overlay-control.js'
import {createChatSearch} from './chat-search.js'
import {createUnread} from './unread.js'
import {createNotify} from './notify.js' // [lane-notify] one alert decision, per-conversation modes
import {createUserPop} from './user-pop.js'
import {createAvatars} from './avatars.js'
import {createOfflineMessages} from './offline-messages.js'
import {createUserAudio} from './user-audio.js'
import {userNotes} from './user-notes.js'
import {createRecorder} from './recorder.js'
import {mountRecSettings} from './rec-settings.js'
import {createDesktop,desktopPrefs} from './tray-hotkeys.js'
import {mountBehavior} from './behavior.js'
import {createIdle} from './idle.js'
import {mountHotkeys} from './hotkeys.js'
import {mountKeybinds} from './hotkeys-settings.js'
import './soundpack.js'
import {tally} from './tally.js'
import {createAiAgents} from './ai-agents.js'
import {createSoundboard} from './soundboard.js'
import {createPressHold} from './press-hold.js'
import {createPort} from './deck/port.js'
import {createDeckActions} from './deck/actions.js'
import {mountDeck} from './deck/index.js'
// Wave 026 native TS6 platform UI: badges/icons, invites, branding, profile, Streamer Mode.
import {decorate as tsBadges,serverHeader,mountIconCache} from './ts-icons.js'
import {mountInvites,mountProtocolSetting} from './invites.js'
import {mountBranding,mountBrandingSetting} from './server-branding.js'
import {phonetic,mountProfile} from './profile-depth.js'
import {mountStreamer} from './streamer-settings.js'
import {mountCallHeader} from './call-header.js'
import {mountSettingsSearch} from './settings-search.js' // [lane-settings-search]
import {createPins} from './pins.js' // [lane-pins] emoji pins above the chat (Wave 030)
import {createHeadset} from './headset.js' // [lane-audio] paired microphone and speakers
import {createComposer} from './composer.js' // [lane-chat] byte budget, unsent copies, @ names, pasted pictures (Wave 030)
const $=id=>document.getElementById(id), api=window.stage
// Theme, density, font scale, clock and channel list width (classic script in <head>).
const appearance=window.soundstageAppearance
const main=document.querySelector('main')
// Media A (ui/media-library.js): the Files column, the on-stage viewer,
// uploads and drops. Created below, once the view state exists.
let media=null
const overlay=createOverlay({api,$,warn})
// Tray menu and global hotkeys press the same controls a user would, so every
// mute, deafen and lost-microphone guard applies. A window close while live
// asks Settings › Behavior's quit confirmation (behavior, below).
let behavior=null
const desktop=createDesktop({api,$,onQuitAsk:ask=>behavior ? behavior.quitAsk(ask) : void desktop.quitAnswer(ask.id,0),act:{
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
  // The tray's Disconnect is an explicit choice: it disconnects (#leave is
  // Leave voice now, which keeps you on the server).
  disconnect:()=>{ if(state) void disconnect() },
}})
const identity=createIdentity({api,openers:[$('identitySettings')]})
// The user menu (right-click / Shift+F10 on anyone) reaches back into the
// app for direct messages, Watch, avatars and the whisper list.
const moderation=createModeration({api,select:id=>select(id),onPoke:v=>notify.poke(v),user:{
  openDM:p=>{
    if(!state?.people.some(q=>q.id===p.id && q.ref===p.ref)) return warn(`${p.name} is no longer connected.`)
    const key='dm:'+p.id;threads.set(key,p.name);select(key)
    if(!$('text').disabled) $('text').focus()
  },
  streams:id=>call?.streamsOf(id) ?? [],
  whisper:()=>whisper,
  avatar:(name,p)=>avatar(name,p),
  invite:channel=>invites.open(channel),
  // Voice and connection (Browse, Leave voice, Disconnect) and your own
  // admin tools: the menus act through the same paths as the buttons.
  inVoice:()=>inVoice,
  roomActions:c=>tree.roomActions(c),
  joinVoice:c=>joinVoiceAt(c),
  moveOnly:c=>void join(c.id,{saved:c.locked}),
  leaveVoice:()=>void leaveVoice(),
  disconnect:()=>askDisconnect(),
  becomeAdmin:from=>becomeAdmin.open(from),
  role:p=>roleOf(state,p),
  profile:()=>userPop.open(),
  nickname:()=>userPop.openNickname(),
  identity:from=>identity.open(from),
  serverTools:()=>admin.open(),
  mute:()=>$('mic').click(),
  deafen:()=>$('ears').click(),
  muted:()=>!!voice?.muted,
  deaf:()=>!!voice?.deaf,
  offline:p=>offlineTo(p),
  savedPassword:()=>servers.hasPassword(servers.current),
  forgetPassword:()=>servers.forgetPassword(servers.current).then(ok=>{ if(ok) moderation.say('Saved password removed for this server.') }),
}})
const admin=createServerAdmin({api})
// First-connect ask for admins (ui/clip-access.js, contract §7.3).
const clipAsk=createClipAsk({api,warn,openTools:()=>admin.openTab('clips'),server:()=>servers.current?.address || state?.server || '',serverName:()=>state?.server || ''})
const avatars=createAvatars({api})
const offline=createOfflineMessages({api})
// Bind the menu choice by roster ref, never by nickname.
function offlineTo(p){ offline.compose(p) }
// Your role (\"You: Guest\") and the one place to become admin: privilege
// key, your identity from the official TeamSpeak client, or ask an admin.
const becomeAdmin=createBecomeAdmin({api,hooks:{
  state:()=>state,
  identityInfo:()=>identity.info,
  refreshIdentity:()=>identity.refresh(),
  reconnectAs:(id,label)=>void reconnectAs(id,label),
  preconnect:key=>{ $('privilegeKey').value=key; $('moreOptions').open=true },
  say:text=>moderation.say(text),
}})
$('becomeAdminConnect').onclick=()=>becomeAdmin.open($('becomeAdminConnect'))
// Invite people (beside the server name), Join from a ts3server:// link
// (joinInvite below), the server's banner/host button/host message, the
// Settings › Account rows for profile, banners and icons, and the link
// handler row in Settings › Behavior.
const invites=mountInvites({identities:()=>identity.info,refreshIdentities:()=>identity.refresh(),bookmark:address=>servers.saved(address),join:arg=>joinInvite(arg),warn,serverName:()=>servers.current?servers.name(servers.current):state?.server,stops:()=>servers.stops()})
const branding=mountBranding({warn})
mountProfile($('settingsSlotProfile'))
mountProtocolSetting($('settingsSlotProtocol'))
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
let state, voice, room, alertTimeout, lockedChannel, previous, busy=false, unmuting=false
let pendingJoin=null, selection=0
// Where this connection goes once its first roster is in, and whether voice
// follows ("Join voice right away"); see land().
let landing=null
// What a dropped session leaves (keepDrop): server, identity, room and the
// unsent text, in memory only, until you are back or another one drops.
let kept=null, lateDrafts=[], connectedAt=0, connectedAs=''
// Browse (connected, sound off) vs in voice. Every connection starts in
// Browse; joinVoice()/leaveVoice() switch, the server enforces it.
let inVoice=false, voiceBusy=false
let call
// ---- One shell, one top bar (shell-nav-ux-027 Option A) ----
// view: the tab shown in the content area: 'place' (the channel you are in,
// a DM or Server broadcast) or 'editor' (the Clip editor tab, while open).
// panel: the one right column: null | 'chat' | 'people' | 'files' | 'sounds'.
// The content area follows from these: your voice channel while in voice is
// the stage + call bar, any other place is its chat page.
let view='place', panel=null, panelBefore=null
// Emoji pins (ui/pins.js); created below, painted by layout() and render().
let pins=null
// Under 1160 px the channel list and the right column share the room: one
// at a time (the Channels toggle in the bar shows the list).
let channelsOpen=true
media=createMediaLibrary({api,warn,
  layout:{show:on=>setPanel(on?'files':null),close:()=>setPanel(null),
    // A channel file opened from Files plays in the content area.
    viewer:on=>viewerChanged(on),
    // The theater's own gate puts each stream's sound back after a file played.
    regate:()=>call?.setDeaf(voice?.deaf ?? false)},
  server:()=>servers.current?.address || state?.server || '',
  people:()=>state?state.people.filter(p=>p.channel===state.channel).length:0,
  channels:()=>state?.channels ?? [],room:()=>room})
// Per-user volume by UID, input gain, PTT release delay, stream ducking,
// notification volume and quiet mode (ui/user-audio.js).
const pro=createUserAudio({$,voice:()=>voice,state:()=>state,call:()=>call,serverUnmute:p=>moderation.serverUnmute(p),serverMute:(p,m)=>moderation.serverMute(p,m),warn})
const drafts=new Map()
const extras=createChatExtras({api,$,warn,current:()=>({state,room,viewing:$('conversation').checkVisibility()}),rerender:()=>{if(state && room) showMessages()}})
chimes.muted=()=>!voice || voice.deaf || !!safeMode?.mutesChimes()
// [lane-chat] What you type and what became of it (ui/composer.js).
// Only the requested DM gets its out-of-view recipient, never the voice roster.
const composer=createComposer({api,$,warn,avatar,voiceOn,current:()=>({state:dmView(state,room),room}),pause:reason=>pauseChat(reason),denied:text=>showDenied(text,true),
  sent:id=>{ if(id==='server' && room==='server') hideDenied() },open:p=>{ threads.set('dm:'+p.id,p.name); select('dm:'+p.id) },media:()=>media})
const singlePanel=matchMedia('(max-width: 1159px)')
channelsOpen=!singlePanel.matches
// One tooltip for the dock, voice strip, call strip, header rack and rail
// (wave030-expanded SPEC §1.5): controls get data-tip, never a native title.
installTooltips({adopt:[$('tally'),$('updateReady')]})
tip($('prefs'),{name:'Voice settings',what:'Microphone, speakers and a private mic check.'})
glyph($('prefs'),'settings','Voice settings')
glyph($('send'),'send','Send message')
glyph($('attach'),'plus','Channel files · upload or download')
glyph($('deniedDismiss'),'close','Dismiss')
mountEmoji($('composer'),$('text'),$('messages'))
// Discord order: Files, message, Emoji, Send. Send is addressed by its id.
$('composer').append($('send'))
$('attach').onclick=()=>setPanel(shownPanel()==='files'?null:'files')
// Leave voice (dock and call bar) is labelled and keeps you on the server
// (controls()); Disconnect lives in the server-name menu and the rail's
// right-click.
for (const [id,target] of Object.entries({callMic:'mic',callAudio:'ears',callWhisper:'whisper',hangup:'leave'})) $(id).onclick=()=>$(target).click()
$('toggleChannels').prepend(icon('down'))
// Updates: Settings › Behavior has the mode, status and Check for
// updates; one that waits for you shows on the rail (#updateReady) and as one
// toast (ui/update-home.js); a newer release also dots the settings gear and the
// Behavior tab. Never a dot on the Home brand (wave028 design M1).
const updater=createUpdater({api,openers:[],indicators:[$('prefs'),$('settingsTabBehavior')],connected:()=>!!state,
  openBehavior:()=>{ if(!$('settings').open) $('prefs').click(); settingsTab($('settingsTabBehavior')); $('updateAuto').querySelector('[aria-checked=true]')?.focus() }})
// Settings › Behavior (ui/behavior.js) and, for the quit confirmation, what
// is live right now: voice, your screen share, Clip That, a recording, an upload.
behavior=mountBehavior({desktop,updater,live:()=>quitLive(),inVoice:()=>!!state && inVoice})
// What's new buttons: a Settings tab by its id ('behavior'). Features add
// their own target here; a target this build doesn't know shows no button.
const whatsNew=mountWhatsNew({api,updater,inVoice:()=>!!state && inVoice,askLink:href=>extras.askLink(href),action:target=>{
  const tab=document.getElementById('settingsTab'+target[0].toUpperCase()+target.slice(1))
  return tab && (()=>{ if(!$('settings').open) $('prefs').click(); settingsTab(tab) })
}})
mountUpdateHome({updater,whatsNew,inVoice:()=>!!state && inVoice,warn})

// ---- Right column heads: name, context, × (the bar is the only switcher)
function colHead(node,title,close){
  const h=el('h2',title), small=el('small','','snCtx'), x=el('button','','oa-icbtn sideClose')
  x.type='button'; glyph(x,'close',`Close ${title.toLowerCase()} (Esc)`)
  x.onclick=()=>{ setPanel(null); focusPanelButton(close) }
  node.replaceChildren(h,small,x)
  return {small,x}
}
const chatHead=colHead($('sideHeading'),'Chat','chat')
chatHead.x.id='closeChat'
const peopleHead={small:$('onlineCount'),x:el('button','','oa-icbtn sideClose')}
peopleHead.x.type='button'; peopleHead.x.id='closePeople'
glyph(peopleHead.x,'close','Close people (Esc)')
peopleHead.x.onclick=()=>{ setPanel(null); focusPanelButton('people') }
$('online').append(peopleHead.x)
function focusPanelButton(kind){
  const b=$(PANEL_BUTTONS[kind])
  if(b?.checkVisibility?.()) b.focus()
}

// ---- The panel switch and the Clip editor button in the bar
const PANEL_BUTTONS={chat:'snChat',people:'snPeople',files:'snFiles',sounds:'snSounds'}
const PANEL_ICONS={chat:'chat',people:'people',files:'folder',sounds:'audio-lines'}
const PANEL_NAMES={chat:'Chat',people:'People',files:'Files',sounds:'Sounds'}
for(const [kind,id] of Object.entries(PANEL_BUTTONS)){
  glyph($(id),PANEL_ICONS[kind],PANEL_NAMES[kind])
  $(id).onclick=()=>setPanel(shownPanel()===kind?null:kind)
}
glyph($('snEditor'),'clapperboard','Clip editor')
$('snEditor').onclick=()=>{ if(editorTab && view==='editor') return; void openEditor() }
// The stage (stream wall + call bar) shows for your voice channel while in
// voice, and for a channel file opened from Files.
const onStage=()=>!!state && view==='place' && ((inVoice && room===state.channel) || !!media?.viewing)
// Why a panel can't open here ('' = it can), said in its tooltip.
function panelBlocked(kind){
  if(!state) return 'Connect to a server first'
  if(kind==='chat' && view==='place' && !onStage()) return 'This chat is already on the page'
  if(kind==='chat' && !room) return 'Pick a channel or person first'
  if(kind==='files' && !media?.available) return 'Channel files aren’t available here'
  if(kind==='sounds' && !inVoice) return 'Join voice to play sounds'
  return ''
}
// The panel on screen: the chosen one when it can show here.
const shownPanel=()=>panel && !panelBlocked(panel) ? panel : null
function setPanel(kind,{focus=true}={}){
  if(kind && panelBlocked(kind)){
    if(kind==='sounds' && state) warn('Join voice to play sounds. Pick a voice channel, then Join.')
    return
  }
  // A chat page remembers People open or closed (as Members did).
  if(state && view==='place' && !onStage() && !singlePanel.matches && (kind==='people' || panel==='people')) prefs.set({members:kind==='people'})
  panel=kind
  if(kind && singlePanel.matches) channelsOpen=false
  layout()
  if(focus && kind==='chat' && !$('text').disabled) $('text').focus()
  if(focus && kind==='people') $('closePeople').focus()
}

// One function lays the shell out from view, panel, room and voice.
let laidOut=''
function layout(){
  const stage=onStage(), pane=$('conversation')
  const kind=view==='editor'?'editor':stage?'stage':'page', before=layout.kind
  // Defaults on entering a view (not on returning from the editor tab):
  // your voice channel opens Chat beside the stage at >= 1160 px; a chat
  // page shows People when you last left it open (prefs.members).
  if(kind!==before && before!=='editor' && state){
    if(kind==='stage' && !panel && !singlePanel.matches) panel='chat'
    if(kind==='page' && (!panel || panel==='chat')) panel=!singlePanel.matches && prefs.get('members') ? 'people' : null
  }
  const shown=shownPanel()
  const chatShown=shown==='chat' || (!!state && view==='place' && !stage)
  // Scroll and draft belong to the room; keep the place when the pane moves
  // (the DOM still shows the previous layout here).
  const key=[room,chatShown,shown==='chat'].join('|')
  if(!pane.hidden && key!==laidOut) saveScroll()
  // Under 1160 px a stage or editor folds the channel list once on entry.
  if(singlePanel.matches && kind!==before){ if(kind!=='page' || shown) channelsOpen=false; else channelsOpen=true }
  layout.kind=kind
  const sidebar=!singlePanel.matches || channelsOpen
  main.classList.toggle('inCall',stage)
  main.classList.toggle('snInVoice',!!state && inVoice)
  main.classList.toggle('snViewerOnly',stage && !(inVoice && room===state?.channel))
  main.classList.toggle('snEditor',view==='editor')
  main.classList.toggle('withChat',shown==='chat')
  main.classList.toggle('withMembers',shown==='people')
  main.classList.toggle('withFiles',shown==='files')
  main.classList.toggle('withSounds',shown==='sounds')
  main.classList.toggle('wideCall',!sidebar)
  media?.column(shown==='files')
  board?.column(shown==='sounds')
  $('members').hidden=shown!=='people'
  $('sideHeading').hidden=shown!=='chat'
  $('callBody').hidden=!stage
  $('callBar').hidden=!stage || !(inVoice && room===state?.channel)
  pane.hidden=!chatShown
  $('editor').hidden=view!=='editor'
  $('toggleChannels').setAttribute('aria-expanded',String(sidebar))
  $('toggleChannels').title=sidebar?'Hide channels':'Show channels'
  for(const [k,id] of Object.entries(PANEL_BUTTONS)){
    // Disabled with the reason, still focusable so the reason can be read.
    const b=$(id), why=panelBlocked(k), on=shown===k
    b.setAttribute('aria-disabled',String(!!why))
    b.setAttribute('aria-pressed',String(on))
    const label=why ? `${PANEL_NAMES[k]}: ${why}` : on ? `Close ${PANEL_NAMES[k].toLowerCase()}` : PANEL_NAMES[k]+(k==='sounds'?' (Ctrl+Shift+B)':'')
    if(b.title!==label){ b.title=label; b.setAttribute('aria-label',label) }
  }
  $('snEditor').setAttribute('aria-pressed',String(editorTab))
  // Showing a conversation is not reading it (ui/unread.js decides that).
  if(!pane.hidden && key!==laidOut) restoreScroll()
  laidOut=key
  reader.check()
  paintTabs()
  browseLine()
  extras.scope()
  search.sync()
  syncNav()
  if(state) $('kind').replaceChildren(icon(stage && inVoice?'speaker':room===state.channel?'hash':room==='server'?'megaphone':'chat'))
  pins?.paint()
}
singlePanel.onchange=()=>{
  channelsOpen=!singlePanel.matches
  if(singlePanel.matches && shownPanel()) channelsOpen=false
  layout()
}
$('toggleChannels').onclick=()=>{
  channelsOpen=!channelsOpen
  // Under 1160 px the list and the right column take turns.
  if(channelsOpen && singlePanel.matches) panel=null
  layout()
}
// Where you were reading each room (following the newest message or a spot
// scrolled back) lives in ui/unread.js, with its unseen messages.
function saveScroll(){ reader.save(room) }
function restoreScroll(){ reader.restore(room) }
// A channel file opened from Files (Media A): it plays in the content area,
// for the channel you are in.
function viewerChanged(on){
  if(on && state){
    if(view==='editor') leaveEditorTab()
    if(room!==state.channel) return select(state.channel)
  }
  layout()
}

// ---- V1 Quiet browse: one line above the chat of the channel you're listed in
const browse={text:el('p'),join:el('button','','oa-btn oa-btn--primary oa-btn--sm')}
browse.join.type='button'; browse.join.id='browseJoin'
browse.join.onclick=()=>void joinVoice()
$('browseLine').append(icon('speakerOff'),browse.text,browse.join)
// A <textarea> placeholder never draws text-overflow's ellipsis: cut it to the
// composer's width with "…" here (VIS L9). Whoever sets the placeholder
// (render, chat-extras' broadcast scope) sets the full text; the full text
// stays in aria-placeholder.
function fitPlaceholder(){
  const t=$('text')
  if(t.placeholder!==fitPlaceholder.shown) fitPlaceholder.full=t.placeholder
  const full=fitPlaceholder.full ?? t.placeholder, cs=getComputedStyle(t)
  const space=t.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)
  let text=full
  if(space>0){
    const c=fitPlaceholder.c ??= document.createElement('canvas').getContext('2d')
    c.font=`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    if(c.measureText(full).width>space){
      let lo=0, hi=full.length
      while(lo<hi){ const mid=(lo+hi+1)>>1; if(c.measureText(full.slice(0,mid).trimEnd()+'…').width<=space) lo=mid; else hi=mid-1 }
      text=full.slice(0,lo).trimEnd()+'…'
    }
  }
  fitPlaceholder.shown=text
  if(t.placeholder!==text) t.placeholder=text
  if(t.getAttribute('aria-placeholder')!==full) t.setAttribute('aria-placeholder',full)
}
new ResizeObserver(()=>fitPlaceholder()).observe($('text'))
// Toasts (#modStatus) sit below the browse line while it shows, never over it (VIS M5).
new ResizeObserver(()=>{
  const r=$('browseLine').getBoundingClientRect()
  if($('browseLine').hidden || !r.height) document.documentElement.style.removeProperty('--sn-toast-top')
  else document.documentElement.style.setProperty('--sn-toast-top',`${Math.round(r.bottom+8)}px`)
}).observe($('browseLine'))
// Wave 029 (design SPEC 1.6): the dock strip says it, so the page banner is
// gone. Where the channel list (and its dock) is folded away, a small Join
// voice sits in the top bar's tally slot instead.
function browseLine(){
  $('browseLine').hidden=true
  const b=$('snJoinVoice'), dock=!singlePanel.matches || channelsOpen
  const show=!!state && !inVoice && !dock && view==='place' && !editorHome
  if(b.hidden===show) b.hidden=!show
  if(!show) return
  const name=channelName(), label=voiceBusy ? 'Joining…' : 'Join voice'
  if(b.dataset.label!==label){ b.dataset.label=label; b.replaceChildren(icon('speaker'),el('span',label,'lbl')) }
  b.title=`Join voice in ${name}`; b.setAttribute('aria-label',b.title)
  b.disabled=voiceBusy
}
$('snJoinVoice').onclick=()=>void joinVoice()
// One header row with a ⋯ overflow and a fit ladder (ui/call-header.js).
mountCallHeader({$,main,connected:()=>!!state})
// In voice: show the call. In Browse: the chat of the channel you are listed in.
$('connection').onclick=()=>{ if(!state) return; if(view==='editor') leaveEditorTab(); if(room!==state.channel) select(state.channel); else layout() }
$('liveCount').onclick=()=>$('connection').click()
// The server name opens its menu (Server tools, Leave voice, Disconnect).
$('server').tabIndex=0
$('server').setAttribute('role','button')
$('server').setAttribute('aria-haspopup','menu')
$('server').onclick=e=>{ if(!e.target.closest('button')) moderation.serverMenu($('server')) }
$('server').onkeydown=e=>{ if((e.key==='Enter' || e.key===' ') && e.target===$('server')){ e.preventDefault(); moderation.serverMenu($('server')) } }
const history=new Map(), threads=new Map(), timers=new Map()
// Unseen received messages per room (ui/unread.js): the rows' counts.
const unreadCount=id=>reader.count(id)
// Local nicknames (ui/user-notes.js) are display only: threads, requests and
// copies keep the real server nickname.
const shown=p=>p.id===state?.self?p.name:userNotes.displayName(p)
const peers=s=>s?.dmPeers?.length?s.people.concat(s.dmPeers):s?.people ?? []
const dmPerson=id=>peers(state).find(p=>'dm:'+p.id===id && p.name===threads.get(id))
function dmView(s,id){
  const p=id?.startsWith('dm:') && dmPerson(id)
  return p?.hidden?{...s,people:[...s.people,p]}:s
}
// [lane-notify] A channel you were in earlier: what you received there can be
// read again without going back; writing needs the channel itself.
const pastChannel=id=>!!state && /^\d+$/.test(id ?? '') && id!==state.channel
const roomLabel=id=>id==='server'?'Server broadcast':dmPerson(id)?shown(dmPerson(id)):threads.get(id) ?? (pastChannel(id)?state.channels.find(c=>c.id===id)?.name:undefined)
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
  // Listen only: the server drops your voice in this room, so no speaking
  // ring says it hears you (the MIC tally above still shows real input).
  if (id==='self' && talk.listening()) return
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
// keepForms: a try to get back that failed behind the recovery card leaves
// open dialogs and half-filled forms alone.
function reset({keepForms=false}={}){
  diag.reset()
  userPop.reset(); search.reset()
  whisper.reset()
  idle.reset()
  extras.reset(); composer.reset(); chimes.detach(); pro.reset(); pins?.reset(); notify.reset()
  media.reset(); clipAsk.reset()
  listPress.clear(); peoplePress.clear()
  tree.reset()
  call?.destroy();call=null
  // The Clip editor tab (and its unsaved edit) outlives the connection; the
  // place and its right column do not.
  // On Home it stays on screen (a disconnect from the tray or the server).
  view=editorHome?'editor':'place'; panel=null; panelBefore=null; laidOut=''; layout.kind=''
  drafts.clear();reader.reset();channelsOpen=!singlePanel.matches
  state=previous=room=null
  pendingJoin=null; selection++
  landing=null; lateDrafts=[]
  inVoice=voiceBusy=false; lockedThen=null
  becomeAdmin.close()
  // Release a microphone test and a recording before their voice context goes.
  micTest.stop()
  recorder.reset()
  tally.reset()
  aiAgents.reset()
  board.reset()
  voice?.close(); voice=null
  busy=unmuting=false
  history.clear(); threads.clear(); hideDenied()
  for (const id of timers.values()) clearTimeout(id)
  timers.clear()
  overlay.reset()
  desktop.status(null)
  avatars.reset()
  // Clip That: the replay worker (and its RAM ring) ends here; no flag request.
  clipThat.reset()
  deck.update()
  lockedChannel=null
  reader.check()
  $('notice').hidden=true
  for (const id of ['filter','text','key',...(keepForms?[]:['password','privilegeKey'])]) $(id).value=''
  for (const id of ['messages','channels','people','stage','dms']) $(id).replaceChildren()
  if(!keepForms) document.querySelectorAll('dialog[open]').forEach(d=>d.close('cancel'))
  $('browseLine').hidden=true
  main.classList.remove('inCall','snInVoice','snViewerOnly','snEditor','withChat','withMembers','withFiles','withSounds','wideCall','snSolo')
  showEditorAlone()
  if(editorHome) paintTabs()
  // Nothing about the old session survives onto Home (a toast saying
  // "Still connected", a move notice): the session toast clears.
  const toast=$('modStatus'); if(toast){ toast.hidden=true; toast.textContent='' }
  // No live session: modules that watch main[data-live] reset (they watched
  // main[hidden] before the Home shell kept main on screen).
  delete main.dataset.live
  servers.left()
}
// The rail, Home, Add/Edit/Forget, joining, password ask and failure cards
// (ui/servers.js, wave028-ux A). It runs the connect through start() below.
const servers=createServers({el,warn,say:text=>moderation.say(text),identities:identity,passwords:api.serverPasswords,
  // An invite's or a recovered server keeps to Browse when its password had
  // to be asked for or the join was tried again, and is not saved by that.
  connect:(record,{password,remember,privilegeKey,save})=>start(record,save && !record.arrive,()=>{
    // Main uses the saved password for this address when none is typed, and
    // saves a typed one (encrypted) only after the server accepted it and only
    // with Save password ticked. The privilege key is used once at join.
    const {address,nickname,identityId}=record
    return api.request('connect',{address,nickname,password:password ?? '',identityId:identityId||undefined,
      remember:remember===true,useSaved:record.arrive!=='invite',room:landsIn(record),privilegeKey:privilegeKey||undefined})
  },{browse:!!record.arrive}),
  // Cancel a join in progress: main's leave() aborts the session it started.
  cancel:opts=>api.request('disconnect',opts).catch(()=>null),
  rejoin:()=>recover.pick(false),
  disconnect:()=>disconnect(),
  askDisconnect:()=>askDisconnect(),
  live:()=>quitLive(),
  place:()=>$('connection').click(),
  editor:()=>void openEditor(),
  where:()=>state?{channel:state.channels.find(c=>c.id===state.channel)?.name ?? '',voice:inVoice,muted:!!voice?.muted,deaf:!!voice?.deaf}:{},
  joinsVoice:()=>prefs.get('connectMode')==='voice',
  openIdentity:from=>identity.open(from)})
identity.bookmarks={using:(id,isDefault)=>servers.using(id,isDefault),reassign:(keys,id)=>servers.reassign(keys,id)}
// The card after a dropped session, its bounded tries and both ways back.
const recover=createRecover({attempt:voice=>rejoin(voice),stop:()=>servers.stopTry(),
  // Main forgets the dropped session's password (nothing is connected here).
  forget:()=>void api.request('forgetDropped').catch(()=>null),
  show:(record,at)=>servers.dropped(record,at),leave:()=>servers.dismiss(),ask:record=>servers.ask(record,false),say:text=>warn(text,true)})
const tree=createChannelTree({api,choose,renderPeer,openChat:()=>openChannelChat(),drop:dropMember,say:moderation.say,quiet:id=>notify.quiet(id),
  // V1 Quiet browse: Join on a voice row's hover / focus (move there, then join).
  join:c=>{ if(view==='editor'){ leaveEditorTab(); layout() } void joinVoiceAt(c) },browsing:()=>!!state && !inVoice,
  listed:p=>inTree(p),press:{hold:()=>listPress.hold(),end:()=>listPress.end()}})
// Wave 029 (design SPEC 1.3): the voice list shows people in voice. You
// while browsing, and anyone with input and output hardware off
// (TeamSpeak's sound-off, how Browse looks on the wire), are not under a
// channel; AI companions and anyone streaming here stay. People lists
// everyone, in two groups.
function voiceOn(p){ return p.id===state?.self ? inVoice : !(p.inputHardware===false && p.outputHardware===false) }
function inTree(p){ return voiceOn(p) || !!p.ai || (p.id!==state?.self && !!call?.streamsOf?.(p.id)?.length) }
// ---- Clip editor as a top-bar tab (shell-nav-ux-027 Option A) ----
// section#editor sits in the content area (article): the rail, channel
// list, dock and this bar stay; nothing is inert, nothing covers the body.
// The editor (ui/editor/, editor-imovie-ui-027) mounts there with
// createEditor({root, api, notify, mode:'tab', onStateChange}). Opened from
// the bar's Clip editor button, the start screen, and
// window.soundstageEditor.open(arg): Clip That "Edit" / chat clip card
// ({handleId, name}) and Media A "Edit a copy" ({ref, name, size, read, getSize}).
// The tab's × (or Ctrl+W while it shows) runs the editor's close(); Esc never
// closes it. Pop out (later) is api.editor('open', handoff) (editor-window.mjs).
// The module loads on first open (it brings the media engine), not at start.
let clipEditor=null, editorTab=false, editorTitle='', editorSaving=null, editorHome=false
async function mountEditor(){
  if(clipEditor) return clipEditor
  try {
    const {createEditor}=await import('./editor/editor.js')
    if(clipEditor) return clipEditor
    const made=createEditor({root:$('editor'),api,mode:'tab',
      notify:n=>moderation.say(String(n?.text ?? n ?? '')),
      onStateChange:s=>editorState(s)})
    // Before editor-imovie-ui-027 lands, ui/editor/editor.js is the overlay
    // editor (no handleEscape, no tab mode): keep its own window instead.
    clipEditor=typeof made?.handleEscape==='function' ? made : {legacy:true}
  } catch { clipEditor={legacy:true} }
  return clipEditor
}
function editorState(s){
  editorTitle=String(s?.title ?? '')
  editorSaving=s?.saving ? (Number.isFinite(s.progress) ? Math.round(s.progress*(s.progress<=1?100:1)) : -1) : null
  if(s && s.open===false && editorTab) dropEditorTab()
  else paintTabs()
}
async function openEditor(arg){
  const ed=await mountEditor()
  if(ed.legacy){
    const name=String(arg?.name ?? '').slice(0,255)
    const handoff=typeof arg?.handleId==='string' ? {handleId:arg.handleId,name} : typeof arg?.ref==='string' ? {channelFile:{ref:arg.ref,name}} : undefined
    return api.editor('open',handoff)
  }
  // The right column closes while the editor shows and comes back after
  // (shell-nav-ux-027 §3.3); leaveEditorTab() restores panelBefore.
  // Clips are this PC's (Videos/Soundstage Clips), not a server's: opened
  // from Home (connected or not, in voice or not) the editor shows inside
  // Home and never moves you into a server or touches voice (Wave 029).
  // From a server it is the tab beside the place, as before.
  editorHome=!state || servers.shell==='home'
  // Back to an editor that is already open: no reload, same edit.
  const reopen=editorTab && !arg
  if(view!=='editor'){ panelBefore=panel; panel=null }
  editorTab=true; view='editor'
  // Under 1160 px the channel list folds for the editor (Channels shows it).
  if(singlePanel.matches && !editorHome) channelsOpen=false
  if(state) layout()
  showEditorAlone()
  paintTabs()
  if(reopen){ ed.focus?.(); return }
  // A file viewer handing off ("Edit a copy") stops covering the stage.
  if(media?.viewing && arg && typeof arg.ref==='string') media.closeViewer?.()
  await ed.open(arg)
  ed.focus?.()
}
// The editor on Home: beside the rail and the Home sidebar (Home › Clip
// editor); its × goes back to Home.
function showEditorAlone(){
  if(!editorHome) return
  main.classList.add('snSolo','snEditor')
  $('editor').hidden=false
  editorPlace(true)
  homeTally()
}
// Home sidebar: which place shows (Home or the Clip editor).
function editorPlace(on){
  if(on) $('editorPlace').setAttribute('aria-current','page'); else $('editorPlace').removeAttribute('aria-current')
  if(on) $('homePlace').removeAttribute('aria-current'); else $('homePlace').setAttribute('aria-current','page')
}
// The editor leaves Home: the Home pane shows again (Home › Home), or the
// shell moved on (joining, a server, a password ask). The editor keeps its
// state; Home › Clip editor (or the server's tab) comes back to it.
function leaveEditorHome(){
  if(!editorHome) return
  editorHome=false
  main.classList.toggle('snSolo',editorHome)
  editorPlace(false)
  if(view==='editor'){
    leaveEditorTab()
    main.classList.remove('snEditor')
    $('editor').hidden=true
  }
  if(state) layout()
  paintTabs()
  homeTally()
}
document.addEventListener('soundstage:home',()=>leaveEditorHome())
document.addEventListener('soundstage:shell',e=>{ if(e.detail!=='home') leaveEditorHome() })
// Switch to the place tab; the editor keeps its state.
function leaveEditorTab(){
  if(view!=='editor') return
  view='place'
  panel=panelBefore; panelBefore=null
  paintTabs()
}
async function closeEditorTab(){
  if(!clipEditor || clipEditor.legacy) return
  const ok=await clipEditor.close()
  if(ok===false) return
  if(editorTab) dropEditorTab()
}
function dropEditorTab(){
  const was=view==='editor'
  editorTab=false; editorTitle=''; editorSaving=null
  if(was) leaveEditorTab()
  $('editor').hidden=true
  if(editorHome || !state){
    editorHome=false
    main.classList.remove('snSolo','snEditor')
    editorPlace(false)
    servers.paint()
    if(state) layout()
    homeTally()
    // The Home sidebar's Clip editor row (SPEC 2.3); under 900 px, Home's link.
    ;($('editorPlace').checkVisibility?.() ? $('editorPlace') : $('editorOpen')).focus()
    return
  }
  layout()
  if(was) $('snEditor').focus()
}
// The bar's Where slot: the place alone, or the place tab | Clip editor ×.
const tabs={place:el('button','','sn-wtab'),editor:el('button','','sn-wtab'),x:el('span','','x')}
tabs.place.type=tabs.editor.type='button'
tabs.place.id='snTabPlace'; tabs.editor.id='snTabEditor'
tabs.place.setAttribute('role','tab'); tabs.editor.setAttribute('role','tab')
tabs.place.setAttribute('aria-controls','conversation'); tabs.editor.setAttribute('aria-controls','editor')
tabs.x.setAttribute('role','button'); tabs.x.setAttribute('aria-hidden','true')
tabs.x.append(icon('close'))
$('snTabs').append(tabs.place,tabs.editor)
tabs.place.onclick=()=>{ if(view!=='editor') return; leaveEditorTab(); layout() }
tabs.editor.onclick=e=>{
  if(e.target.closest('.x')) return void closeEditorTab()
  if(view==='editor') return
  void openEditor()
}
// Arrow keys move between the two tabs; Delete closes the editor tab.
$('snTabs').onkeydown=e=>{
  if(e.key==='ArrowLeft' || e.key==='ArrowRight' || e.key==='Home' || e.key==='End'){
    e.preventDefault()
    const to=(e.key==='ArrowLeft' || e.key==='Home') ? tabs.place : tabs.editor
    to.focus(); to.click()
  } else if(e.key==='Delete' && document.activeElement===tabs.editor){ e.preventDefault(); void closeEditorTab() }
}
let tabsKey=''
function paintTabs(){
  const on=editorTab, place=$('snPlace')
  $('snTabs').hidden=!on
  place.hidden=on
  if(!on){ tabsKey=''; return }
  const label=!state ? '' : $('title').textContent || 'Channel'
  const kind=!state ? '' : onStageFor('place') ? 'speaker' : room===state.channel ? 'hash' : room==='server' ? 'megaphone' : 'chat'
  const ed=editorSaving===null ? 'Clip editor' : editorSaving<0 ? 'Saving…' : `Saving ${editorSaving}%`
  const key=[label,kind,ed,editorTitle,view,!!state,editorHome].join('|')
  if(key===tabsKey) return
  tabsKey=key
  tabs.place.hidden=!state || editorHome
  tabs.place.replaceChildren(icon(kind || 'hash'),el('span',label,'lbl'))
  // Named even when a tight bar shows it icon-only (fit ladder, desktop.css).
  tabs.place.title=label; tabs.place.setAttribute('aria-label',label)
  tabs.place.classList.toggle('is-voice',kind==='speaker')
  tabs.editor.replaceChildren(icon('clapperboard'),el('span',ed,'lbl'),tabs.x)
  tabs.editor.title=editorTitle ? `Clip editor: ${editorTitle}` : 'Clip editor'
  tabs.x.title='Close the clip editor (Ctrl+W)'
  for(const [k,t] of [['place',tabs.place],['editor',tabs.editor]]){
    const sel=view===k
    t.setAttribute('aria-selected',String(sel))
    t.tabIndex=sel?0:-1
  }
  tabs.editor.setAttribute('aria-label',`${ed}${editorTitle?`, ${editorTitle}`:''}. Press Delete or Ctrl+W to close`)
}
// Would `which` tab show the stage (your voice channel, in voice)?
function onStageFor(which){ return which==='place' && !!state && ((inVoice && room===state.channel) || !!media?.viewing) }
$('editorOpen').prepend(icon('clapperboard'))
$('editorOpen').addEventListener('click',()=>void openEditor())
window.soundstageEditor=Object.freeze({open:arg=>openEditor(arg)})
const diag=createDiagnostics({request:api.request,state:()=>state,whisperKey:()=>whisper.key,closeOthers:()=>userPop.close(),
  playback:()=>voice?.playback(),name:id=>{ const p=state?.people.find(p=>p.id===id); return p ? shown(p) : 'Someone who left' }})
// Bottom-left user card on #me; only one dock popover (it or Connection info) at a time.
const userPop=createUserPop({api,state:()=>state,avatar,server:()=>servers.current?.label,warn,
  closeOthers:()=>diag.closeInfo(),openSettings:()=>$('prefs').click(),openSheet:()=>diag.openSheet(),openIdentity:from=>identity.open(from),
  role:p=>roleOf(state,p),becomeAdmin:from=>becomeAdmin.open(from)})
// Ctrl+F in the visible conversation.
const search=createChatSearch({$,current:()=>({state,room}),visible:()=>main.dataset.sh==='connected' && !$('conversation').hidden,changed:()=>reader.check()})
// The strip above the composer and the New messages line (Wave 029, 030).
const reader=createUnread({$,current:()=>({room}),searching:()=>search.busy,changed:()=>{ if(state) channels() },
  // [lane-notify] Catch-up: showing a conversation never joins or moves you.
  order:()=>!state?[]:[state.channel,...[...history.keys()].filter(id=>pastChannel(id) && state.channels.some(c=>c.id===id)),...[...threads.keys()].filter(id=>id.startsWith('dm:')),'server'],
  go:(id,chat)=>{ if(chat && id===state.channel) openChannelChat(); else select(id) },
  label:id=>/^\d+$/.test(id)?'#'+(state?.channels.find(c=>c.id===id)?.name || 'channel'):roomLabel(id) || 'this conversation',
  quiet:id=>notify.quiet(id),say:text=>moderation.say(text)})
// [lane-notify] Sounds, alerts here, overlay toasts and desktop notifications.
const notify=createNotify({$,api,reader,overlay,current:()=>({state:state?.dmPeers?.length?{...state,people:peers(state)}:state,room,visible:$('conversation').checkVisibility()}),
  label:id=>/^\d+$/.test(id)?'#'+(state?.channels.find(c=>c.id===id)?.name || 'channel'):roomLabel(id) || 'Direct message',
  say:text=>moderation.say(text),sharing:()=>!$('stopShare').hidden})
const whisper=createWhisper({api,warn,activity:speaking,voice:()=>voice,state:()=>state,pttCode:()=>ptt.code,
  server:()=>servers.current?.key ?? null,changed:()=>{ if(state) voicePanel() }})
// [lane-talk] Moderated voice: Listen only + Request to speak (ui/talk-request.js).
const talk=createTalkRequest({api,warn,state:()=>state,inVoice:()=>inVoice && !voiceBusy,avatar:(name,p)=>avatar(name,p),grant:p=>moderation.grantTalk(p)})
// [lane-pins] Pins for this conversation: My pins on this device, Shared
// pins in the channel's Files. A link key asks first, like a chat link.
pins=createPins({api,$,warn,current:()=>({state,room,endpoint:servers.current?.key ?? null}),history:id=>history.get(id),select:id=>select(id),askLink:href=>extras.askLink(href)})
extras.onPin({can:()=>pins.canPin(),pin:m=>pins.pinMessage(m)})
// Global hold keys: push to talk / whisper from other apps ('global' hold source).
mountHotkeys({api,voice:()=>voice,whisper})
const keybinds=mountKeybinds({whisperKey:()=>whisper.key,desktop})
// [lane-whisper] Named whisper sets: Whisper panel, Settings > Keybinds, editor.
mountWhisperSets({whisper,keybinds,state:()=>state})
// [lane-audio] Private mic test: main stops every send path and mutes you at
// the server (session.mjs micCheck). Ending it only lifts that; you unmute.
async function holdMic(on){
  const v=voice
  if(!v) return null
  if(on){ cancelUnmute(); whisper.end(); v.stop(); controls() }
  try { return await api.request('micCheck',{on}) } catch { return 'Request failed.' }
}
const micTest=createMicTest({voice:()=>voice,hold:holdMic,context:()=>({connected:!!state,inVoice:!!state && inVoice,muted:voice?.muted ?? true,deaf:!!voice?.deaf,
  ptt:$('mode').value==='ptt',listen:talk.listening(),room:state ? channelName() : ''})})
// Local recording (call bar and voice dock): opt-in, announced to the server.
const recorder=createRecorder({api,voice:()=>voice,warn,buttons:[$('record'),$('callRecord')],channel:()=>channelName(),tip,server:()=>state?.server || 'the server',
  person:id=>{ const p=state?.people.find(p=>p.id===id); return p ? {uid:p.uid,name:p.name,here:p.channel===state.channel} : null },
  present:()=>(state?.people ?? []).filter(p=>p.id!==state.self && p.channel===state.channel && voiceOn(p)),
  me:()=>state?.people.find(p=>p.id===state.self) ?? {name:'You'},
  avatar:(name,uid)=>avatar(name,uid ? state?.people.find(p=>p.uid===uid) : undefined)})
mountRecSettings({api,openKeybinds:()=>settingsTab($('settingsTabKeybinds'))})
// Header tally rack (ui/tally.js): the Mic bug acts exactly like #mic; Rec
// mirrors the recorder and opens its controls.
tally.micActions({toggle:()=>$('mic').click(),undeafen:()=>$('ears').click()})
tally.followRecorder($('record'),node=>recorder.open(node))
// BYOK AI agents (ui/ai-agents.js): Settings tab, channel Summon popover,
// [AI] bugs and owner controls, tally 'ai' slot, Local Assistant drawer.
const aiAgents=createAiAgents({api,warn,state:()=>state,voice:()=>voice,whisperKey:()=>whisper.key,askLink:href=>extras.askLink(href),
  openSettings:()=>{ if(!$('settings').open) $('prefs').click(); settingsTab($('settingsTabAgents')) }})
// Local soundboard (ui/soundboard.js): the Sounds right column, the rack's
// Board bug, Ctrl+Shift+B and Settings > Soundboard. It asks for the column
// through setPanel, so Sounds is one of the four panels like the others.
const deckPort=createPort({call:(op,arg)=>api.deck(op,arg),listen:fn=>api.deckEvents(fn)})
const board=createSoundboard({api,$,warn,state:()=>state,voice:()=>voice,whisper:()=>whisper,port:deckPort,controls:()=>deckActions.list,
  layout:{show:on=>{
    if(!on){ if(panel==='sounds') setPanel(null); return }
    if(view==='editor'){ leaveEditorTab() }
    setPanel('sounds',{focus:false})
  }}})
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
  openKeybinds:()=>settingsTab($('settingsTabKeybinds')),soundboard:()=>board.engine})
// Sound Deck (ui/deck/): its controls press this page's own, and its sounds
// play here, whichever view or key asked.
const deckActions=createDeckActions({engine:board.engine,app:{$,api,state:()=>state,voice:()=>voice,inVoice:()=>inVoice,whisper,clipThat,recorder,userPop,aiAgents,
  server:()=>servers.current,choose:c=>choose(c),joinVoice:()=>joinVoice()}})
const deck=mountDeck({api,actions:deckActions,open:arg=>{
  if(!$('settings').open) $('prefs').click()
  settingsTab($(arg.to==='keybinds'?'settingsTabKeybinds':'settingsTabSoundboard'))
  if(arg.to==='setup') board.setup?.(arg)
}})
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
// A join (or a disconnect) in flight: one at a time.
let connecting=false
function pending(label){
  connecting=!!label
  $('connect').disabled=!!label
}
// Reconnect to the current server as another saved identity (Become admin).
async function reconnectAs(id,label){
  const record=servers.current
  if(!state || !record){
    // Not connected: the Add form's identity picker takes it.
    servers.setIdentity(null,id)
    servers.note(`Joining uses ${label} now.`)
    $('connect').focus()
    return
  }
  const next=servers.setIdentity(record,id)
  await disconnect()
  if(state || voice) return
  await servers.attempt(next,()=>start(next,servers.isSaved(next),()=>api.request('connect',{address:next.address,nickname:next.nickname,password:'',identityId:id,useSaved:next.arrive!=='invite',room:landsIn(next)}),{browse:!!next.arrive}))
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
    // The privilege-key choice counts here too (unticked = never used).
    const r=await api.invite('join',{id:arg.id,redeemToken:arg.redeemToken===true})
    if(r?.error || r?.confirm){ clearTimeout(inviteMove); inviteMove=null }
    return r?.confirm ? {error:'Open the link again to join.'} : r
  }
  // A link's server joins as an unsaved disc ("Save to the rail" in its menu).
  // Through the same gate as every other join: the invite card was the
  // confirmation (it names the server you leave and what stops), so the
  // gate leaves the current server, then joins.
  // arrive 'invite': always Browse, never this address's saved password, and
  // the identity the card showed. A bookmark lends its own name and places
  // only when you picked it on the card.
  const own=arg.bookmark?servers.saved(arg.address):null
  const record={label:'',leaveChannel:'',leaveRoom:null,...own,address:arg.address,nickname:arg.nickname,key:endpoint(arg.address),
    defaultChannel:'',homeRoom:null,identityId:arg.identityId || '',arrive:'invite'}
  inviteMove=setTimeout(()=>{inviteMove=null},20000)
  let reply
  const error=await servers.gate(record,{from:'invite',confirmed:true,run:()=>start(record,false,async()=>reply=await api.invite('join',{id:arg.id,nickname:arg.nickname,identityId:record.identityId,redeemToken:arg.redeemToken,disconnect:true}),{browse:true})})
  if(error===BUSY) return {error:BUSY}
  return reply ?? {error:'Joining failed.'}
}
// Connect (or an invite's Join): voice first, then send(), then go live.
// send() answers an error string or null (request('connect')), or
// {error}|{value} (invite('join')). muted: stay muted whatever "Join servers
// muted" says (Behavior's Connect to a server). browse: voice stays off
// whatever "Join voice right away" says (invites, recovery); rejoin() true
// then means back into voice, muted. Returns the error, if any.
async function start(record,save,send,{muted=false,browse=false,rejoin=null}={}){
  // Never over a live session (wave028 F1): its voice, roster and shell
  // stay as they are; the caller (servers.gate) leaves first.
  if(state || connecting) return BUSY
  $('notice').hidden=true
  pending('Connecting…')
  let error, reply
  try {
    voice=new Voice(warn,speaking,dropMic)
    voice.onchain=()=>micTest.changed()
    chimes.attach()
    void output.check()
    // Collapsed channels saved for this server come back with its tree.
    void tree.server(record.address,record.identityId || identity.info?.defaultId || '')
    notify.connect(record.address)
    // The saved room's id goes with the connect request (you land there,
    // voice off); land() checks it is still that room, and that you did.
    landing={voice,key:record.key,ready:false,browse,rejoin,muted,invite:record.arrive==='invite',
      which:record.goTo?'':'home',room:record.goTo?{ref:record.goTo,text:''}:{ref:record.homeRoom,text:record.defaultChannel}}
    inVoice=false
    // The identity this really is, also when the record only says "default".
    connectedAs=record.identityId || identity.info?.defaultId || ''
    reply=await send()
    error=typeof reply==='string' ? reply : reply?.error ?? (reply?.confirm ? BUSY : null)
  } catch {error='Unable to initialize the desktop client.'}
  pending()
  if(error){
    reset({keepForms:!!rejoin})
    // Host message mode 3: the server's message as a dialog, a short line on
    // the failure card (ui/servers.js decides: ask, form or failure card).
    if(branding.hostMessageQuit(error,record.label || record.address)) error='The server closed the connection and showed a message.'
    // A typed password that failed is not saved; the rail still says what is.
    void servers.refreshSaved()
  }else if(voice){
    connectedAt=Date.now()
    servers.connected(record,save)
    // The first roster may have rendered before the shell knew the server.
    if(state){ servers.where(state.channels.find(c=>c.id===state.channel)?.name ?? '',state.server); whisper.update(state) } // [lane-whisper] its sets are saved per server
    if(!document.querySelector('dialog[open]')) main.focus()
    const v=voice
    if(input.ready) await input.check()
    if(v!==voice) return error
    if(landing?.voice===v){ landing.ready=true; void land() }
  }
  return error
}
// What a window close would end right now (Settings › Behavior's quit
// confirmation): voice, your screen share, Clip That's replay, a local
// recording and a channel upload.
let upload=null
let joinMutedOnce=false
function quitLive(){
  const items=[]
  if(state && inVoice){
    const channel=state.channels.find(c=>c.id===state.channel)?.name || 'your channel'
    items.push({kind:'voice',channel,server:servers.current?.label || state.server || ''})
  }
  if(!$('stopShare').hidden){
    const n=/(\d+) watching/.exec($('stopShare').textContent)?.[1]
    items.push({kind:'live',viewers:n===undefined ? null : Number(n)})
  }
  if(clipThat.armed){
    // What the replay holds now, as Clip That's own settings show it.
    const held=/Ready to clip: (\d+:\d\d)/.exec($('settingsSlotClip')?.textContent ?? '')?.[1]
    items.push({kind:'clip',held:held && held!=='0:00' ? held : null})
  }
  if(recorder.active) items.push({kind:'rec'})
  // The Files column's footer names a running upload (even while the column is closed).
  const foot=[...document.querySelectorAll('.ml-foot__msg')].find(n=>/^(Uploading|Finishing) /.test(n.textContent) && !n.parentElement?.hidden)
  if(foot){
    const name=foot.textContent.replace(/^(Uploading|Finishing) /,'')
    const percent=upload?.name===name && upload.total ? Math.floor(upload.bytes*100/upload.total) : null
    items.push({kind:'file',name,percent})
  }
  return items
}
// The room id sent with the connect request, when one is known for certain.
const landsIn=record=>(record.goTo ?? record.homeRoom)?.id
// The first roster is in and the connection is set up: go to the saved room
// when it is still that room, then voice if "Join voice right away" (or
// Rejoin muted) asked for it. Voice never starts anywhere else.
async function land(){
  const want=landing, v=voice
  if(!want?.ready || want.voice!==v || !state) return
  landing=null
  const rejoining=want.rejoin?.()===true
  const talk=want.browse ? rejoining : prefs.get('connectMode')==='voice'
  const there=await toRoom(want.room,{which:want.which,voice:talk})
  if(v!==voice || !state) return
  if(talk){
    if(!there) return
    joinMutedOnce=rejoining || !!want.muted
    await joinVoice()
    if(rejoining && v===voice && inVoice) moderation.say(`Back in voice in ${there.name || channelName()}, muted.`)
  }
  else if(want.rejoin){ if(there) moderation.say('Reconnected with voice off.') }
  else if(want.invite && prefs.get('connectMode')==='voice') moderation.say('An invite always starts with voice off. Select Join voice when you’re ready.')
  // The browse line already says it on the channel page (VIS M5); only the
  // Clip editor tab, which hides that page, needs the toast.
  else if(view==='editor' && !editorHome) moderation.say('Connected with voice off. Pick a channel to join voice.')
}
// Go to a saved room {ref:{id,path}|null, text}. which 'home' | 'leave' keeps
// the answer with the bookmark. Asks when the name or id no longer says which
// room it is (ui/rooms.js). Resolves to the room you are in or were moved to
// ({name, moved}), or null when you stay where you are (it says why).
async function toRoom(saved,{which='',voice:talk=false}={}){
  const v=voice, found=resolveRoom(state.channels,saved), step=roomStep(found,{voice:talk})
  if(step==='none') return {name:'',moved:false}
  const name=saved.text || saved.ref.path.at(-1), off=talk?' Voice stays off.':''
  if(step==='missing'){ warn(`“${name}” isn’t on this server. You’re in ${channelName()}.${off}`); return null }
  let id=found.room?.id
  if(step==='ask'){
    id=await servers.askRoom(found,{name,was:saved.ref?pathText(saved.ref.path):name,here:channelName(),voice:talk,count:r=>state.people.filter(p=>p.channel===r).length})
    if(v!==voice || !state) return null
  }
  const ch=state.channels.find(c=>c.id===id)
  if(!ch) return null
  if(which) servers.keepRoom(which,roomRef(state.channels,ch.id),ch.name)
  if(ch.id===state.channel) return {name:ch.name,moved:false}
  if(!await join(ch.id,{saved:ch.locked,quiet:`“${ch.name}” needs a password. You’re in ${channelName()}; select it to enter the password.${off}`})) return null
  return {name:ch.name,moved:true}
}
// The session ended by itself: what coming back needs, before reset().
function keepDrop(cause){
  const record=servers.current
  if(!record || !state) return null
  if(room && $('text').value.trim()) drafts.set(room,$('text').value)
  // A private draft belongs to a person (UID); client ids are new next time.
  const unsent=[...lateDrafts]
  for(const [key,text] of drafts){
    if(!text.trim()) continue
    if(!key.startsWith('dm:')) unsent.push({room:key,text,name:key==='server'?'Server broadcast':`#${state.channels.find(c=>c.id===key)?.name ?? 'channel'}`})
    else { const p=state.people.find(q=>'dm:'+q.id===key); unsent.push({uid:p?.uid ?? '',text,name:p?.name ?? threads.get(key) ?? 'a person'}) }
  }
  kept={key:record.key,record:{...record,identityId:connectedAs},room:roomRef(state.channels,state.channel),unsent}
  return {record:kept.record,cause,name:servers.name(record),room:kept.room?pathText(kept.room.path):'',
    unsent:unsent.map(d=>({text:d.text,name:d.name,dm:'uid' in d})),connectedAt}
}
// One try to get back, from the recovery card. A fresh connection: new
// client ids and refs, nothing replayed, always Browse until land().
async function rejoin(wantsVoice){
  const k=kept
  if(!k) return {error:'Connection failed.',cause:'unknown'}
  const record={...k.record,goTo:k.room,arrive:k.record.arrive==='invite'?'invite':'recover'}
  let reply=null
  const {address,nickname,identityId}=record
  const error=await servers.attempt(record,()=>start(record,false,async()=>reply=await api.request('connect',{address,nickname,password:'',
    identityId:identityId||undefined,useSaved:record.arrive!=='invite',recover:true,room:landsIn(record)}),{browse:true,rejoin:wantsVoice}),{from:'recover'})
  if(!error) return null
  return {error,cause:reply?.cause ?? (error===BUSY?'busy':'unknown'),wait:reply?.wait ?? 0}
}
// Unsent text back where it was, on the first roster of that same server.
// Private ones wait for exactly that person (UID); text for a room that is
// gone is shown, never put in another room's box.
function restoreUnsent(){
  const k=kept
  if(!k || landing?.key!==k.key) return
  kept=null
  const lost=[]
  for(const d of k.unsent){
    if(d.uid) lateDrafts.push(d)
    else if(d.room==='server' || (d.room && state.channels.some(c=>c.id===d.room))) drafts.set(d.room,d.text)
    else lost.push(d)
  }
  if(lost.length) recover.unsent(lost)
}
function claimDrafts(){
  for(const d of [...lateDrafts]){
    const same=state.people.filter(p=>p.uid===d.uid && p.id!==state.self)
    if(same.length!==1) continue
    const key='dm:'+same[0].id
    if(drafts.has(key) || room===key) continue
    drafts.set(key,d.text); threads.set(key,same[0].name)
    lateDrafts=lateDrafts.filter(x=>x!==d)
  }
}
// Join voice where you are: hardware on (the server starts sending voice),
// then go live on voice activity unless "Join voice muted". A lost or
// refused microphone leaves you in voice, muted, with a notice.
const joinNotice='Microphone unavailable — joined muted. Check Voice settings.'
async function joinVoice(){
  const v=voice
  if(!v || !state || inVoice || voiceBusy) return
  voiceBusy=true; controls()
  let error
  try { error=await api.request('voice',{on:true,deaf:false}) } catch { error='Could not join voice.' }
  finally { voiceBusy=false }
  if(v!==voice) return
  if(error){ controls(); return warn(error) }
  inVoice=true; v.muted=true; v.deaf=false
  call?.setDeaf(false)
  controls(); render()
  const forceMuted=joinMutedOnce; joinMutedOnce=false
  if(forceMuted || prefs.get('joinMuted')){ if(!input.ready) warn(micLost()); return }
  if(!input.ready) return warn(joinNotice)
  await audio(false,false,joinNotice)
  // Access refused (or the device vanished) while opening it: input is now lost.
  if(v===voice && v.muted && !input.ready) warn(joinNotice)
}
// A channel row, menu or Join voice button: move there if needed, then join voice.
async function joinVoiceAt(c){
  if(!state) return
  if(c && c.id!==state.channel){
    // A password prompt (when needed) joins voice after its own join.
    const moved=await join(c.id,{saved:c.locked,then:()=>joinVoice()})
    if(!moved) return
  }
  await joinVoice()
}
// Leave voice: microphone off, the server stops sending voice, you stay on
// the server and in the channel (or move to this server's "When I leave
// voice, go to" channel). Recording, whisper and shares end first.
async function leaveVoice(){
  const v=voice
  if(!v || !state || !inVoice || voiceBusy) return
  if(recorder.active){ await recorder.finish('Recording stopped: you left voice.'); if(v!==voice) return }
  voiceBusy=true
  cancelUnmute()
  whisper.end()
  v.stop(); v.muted=true; v.releaseAll()
  chimes.stop()
  controls()
  let error
  try { error=await api.request('voice',{on:false}) } catch { error='Could not leave voice.' }
  finally { voiceBusy=false }
  if(v!==voice) return
  if(error){ controls(); return warn(error) }
  inVoice=false; v.deaf=false
  // The page becomes the chat of the channel you are listed in (V1).
  if(view==='place' && room===state.channel && panel==='chat') panel=null
  controls(); render()
  // No toast: the dock strip already says "Not in voice" (Wave 029 SPEC 1.7).
  // Only a move to the "When I leave voice, go to" channel is announced.
  const went=await toRoom({ref:servers.current?.leaveRoom ?? null,text:servers.current?.leaveChannel ?? ''},{which:'leave'})
  if(went?.moved && v===voice) moderation.say(`Left voice. You’re in ${went.name} now.`,6000)
}
// Disconnect, asked first while it would cut something off (voice, a
// recording, your screen share); otherwise at once. Never the default of
// Leave voice.
function askDisconnect(){
  if(!state) return
  if(inVoice || recorder.active || !$('stopShare').hidden) servers.confirmDisconnect(state.server,()=>void disconnect())
  else void disconnect()
}
async function disconnect(){
  if(!state || connecting) return
  // A recording keeps its last chunk: save and close it, then leave.
  if(recorder.active){ await recorder.finish(); if(!state || connecting) return }
  pending('Disconnecting…')
  const key=servers.current?.key
  reset()
  let error
  try {error=await api.request('disconnect')} catch {error=true}
  pending()
  if(error){
    servers.fatal('Could not disconnect. Restart Soundstage before joining a server again.')
    $('connect').disabled=true
    return
  }
  // Home, with focus on that server's rail button (Wave 029 SPEC 1.7), unless
  // something else took focus meanwhile.
  if(!state && key && !document.activeElement?.closest?.('dialog[open],input,textarea,select,[contenteditable]'))
    [...document.querySelectorAll('#serverRail .sh-srv')].find(b=>b.dataset.key===key)?.focus()
}
// #leave (dock) and #hangup (call bar): Join voice while browsing, Leave voice while in it.
$('leave').onclick=()=>{ if(inVoice) void leaveVoice(); else void joinVoice() }
// keepView: a change the server made (first roster, a forced move) keeps
// the Clip editor tab current; a user's pick switches to the place.
function select(id,{keepView=false}={}){
  selection++
  // Preserve the outgoing channel on a forced move, never an invalidated DM.
  if(room && (id || state.channels.some(c=>c.id===room))){
    if($('text').value) drafts.set(room,$('text').value)
    else drafts.delete(room)
    saveScroll()
  }
  // After the draft and scroll position are kept: search belongs to one room.
  search.close()
  // Picking any channel or DM shows that place; an open Clip editor tab
  // stays open with its state (shell-nav-ux-027 §3.3).
  if(view==='editor' && !keepView) leaveEditorTab()
  room=id
  hideDenied()
  $('text').blur(); $('text').value=drafts.get(id)??''
  // Only inactive conversations have a cached draft. The composer owns this one.
  drafts.delete(id)
  $('text').disabled=$('send').disabled=!id
  composer.update()
  render(); showMessages(); restoreScroll()
  reader.check()
}
// The # row, the chat button on your voice channel and the scope banner all
// open the text chat of the channel you are in: the page while browsing,
// the Chat column beside the stage while in voice.
function openChannelChat(){
  if(!state) return
  if(room!==state.channel || view==='editor') select(state.channel)
  if(onStage()) setPanel('chat',{focus:false})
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
    composer.update()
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
  const stage=onStage(), place=view==='place'
  const name=channelName(), viewing=place && room===state.channel && !stage, n=unreadCount(state.channel)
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
  voiceRow?.classList.toggle('active',place && room===state.channel && stage)
  const s=unreadCount('server'), server=$('serverBroadcastBtn')
  broadcastRow.count.textContent=s>99?'99+':s||''
  broadcastRow.count.hidden=!s
  server.classList.toggle('active',place && room==='server')
  server.classList.toggle('unread',!!s)
  server.setAttribute('aria-label','Server broadcast'+(s?`, ${s} unread`:''))
  for(const id of ['scopeSwitch','deniedSwitch']){
    const label=id==='scopeSwitch'?`Open #${name} chat`:`Switch to #${name}`
    if($(id).textContent!==label) $(id).textContent=label
  }
  $('deniedSwitch').title=`Move your message to #${name} and send it there`
  notify.paint()
}
function pauseChat(reason){
  select(null,{keepView:true})
  $('messages').replaceChildren(el('h2','Sending paused'),el('p',reason+' Select a channel or member to start a new message.'))
  warn(reason)
}
// Move to a channel (voice stays as it is). {password, remember} from the
// password prompt; {saved:true} tries this server's saved channel password
// first and opens the prompt when none is saved (or it was refused).
// Resolves true once the server accepted the move.
async function join(id,{password='',remember=false,saved=false,then=null,quiet=''}={}){
  if(pendingJoin) return false
  const request=pendingJoin={id,selection}
  try {
    // A recording covers one channel: save it before switching.
    if(recorder.active) await recorder.finish('Recording stopped: you switched channels.')
    const reply=await api.request('join',{id,password,remember:!!password && remember,saved:!password && saved})
    if(reply?.code===777 || reply?.code===778){ warn(fullRoom(state,id,reply)); return false }
    if(reply?.needPassword){
      if(pendingJoin===request) pendingJoin=null
      // quiet: not your click, so the password is asked for in words only.
      if(quiet) warn(quiet); else askChannelPassword(id,reply.refused,then)
      return false
    }
    if(reply){ warn(typeof reply==='string'?reply:typeof reply.error==='string'?reply.error:'Could not join that channel.'); return false }
    if(pendingJoin===request && selection===request.selection){
      // The move acknowledgement can arrive before the roster notification.
      if(state?.channel===id) select(id)
      else {
        request.waiting=true
        setTimeout(()=>{if(pendingJoin===request) pendingJoin=null},4000)
      }
    }
    return true
  } finally { if(pendingJoin===request && !request.waiting) pendingJoin=null }
}
// The channel password prompt, with an opt-in "Remember this channel's
// password" (saved encrypted, only after the server accepted it). `then`
// runs after a successful join (join voice there).
let lockedThen=null
function askChannelPassword(id,refused,then){
  lockedChannel=id; lockedThen=then
  const note=$('keyNote')
  note.hidden=!refused
  note.textContent=refused?'The saved password for this channel was refused. Enter the new one.':''
  // Remember is offered for a saved server (its passwords live with it).
  $('keyRememberRow').hidden=!servers.isSaved(servers.current)
  $('keyRemember').checked=false
  $('locked').showModal()
}
$('locked').onclose=()=>{
  const id=lockedChannel, then=lockedThen
  lockedChannel=null; lockedThen=null
  if(id && $('locked').returnValue==='join'){
    const password=$('key').value, remember=$('keyRemember').checked
    void join(id,{password,remember}).then(ok=>{ if(ok && then) void then() })
  }
  $('key').value=''; $('keyRemember').checked=false; $('locked').returnValue='cancel'
}
// Not a submit button, so Enter in the password field submits Join.
$('keyCancel').onclick=()=>$('locked').close('cancel')
// A channel row: in voice, switch channel; in Browse, join voice there
// (or only move, when "Clicking a channel joins voice" is off). Your own
// channel opens its chat in voice, joins voice in Browse.
function choose(c){
  if(view==='editor'){ leaveEditorTab(); layout() }
  const voiceThere=!inVoice && prefs.get('clickJoins')
  if(c.id===state.channel){
    if(voiceThere) void joinVoice()
    else select(c.id)
    return
  }
  const then=voiceThere?()=>joinVoice():null
  void join(c.id,{saved:c.locked,then}).then(ok=>{ if(ok && then) void then() })
}
function renderPeer(group,p,c){
  const person=button(shown(p),()=>{
    if(p.id===state.self) return $('connection').click()
    const key='dm:'+p.id;threads.set(key,p.name);select(key)
  })
  // Sound off (TeamSpeak's own Browse: no input and no output hardware):
  // listed in the channel, hears and says nothing.
  const away=p.id===state.self ? !inVoice : p.inputHardware===false && p.outputHardware===false
  person.id='participant'+p.id;person.classList.add('participant')
  person.classList.toggle('notInVoice',away)
  person.title=p.id===state.self?`${p.name} (you) · ${inVoice?'Show call':'Not in voice'}`:`Message ${shown(p)}`+(away?' · Not in voice':'')
  person.setAttribute('aria-label',person.title+(away?'':p.deaf?', deafened':p.muted?', muted':''))
  if(p.id!==state.self) userNotes.paint(person,p)
  person.prepend(avatar(p.name,p))
  if(away) person.append(icon('speakerOff'))
  else if(p.muted || p.deaf) person.append(icon(p.deaf?'headphoneOff':'mute'))
  badges(person,p); talk.mark(person,p)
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
// The side lists are rebuilt on every roster push, so a push during a press
// waits for that click (rooms, people, direct messages, Ctrl+K results).
const listPress=createPressHold([$('channels'),$('dms'),$('filter').parentElement],()=>{ if(state) channels() })
// The People list, with its volume sliders, is rebuilt by render().
const peoplePress=createPressHold([$('people')],()=>{ if(state) render() })
// Direct messages only: the server-wide broadcast has its own row below.
function closeThread(id){
  if(room===id) select(state.channel)
  threads.delete(id); reader.forget(id)
  channels()
  $('channelChatBtn').focus()
}
function channels(){
  if(listPress.hold()) return
  liveHere.clear()
  tree.render(state,room,reader.unread)
  if(!$('stopShare').hidden) liveHere.add(state.self)
  overlay.update(state,liveHere)
  $('dms').replaceChildren()
  const dms=[...threads].filter(([id])=>id.startsWith('dm:'))
  if(dms.length) $('dms').append(el('h4','Direct messages'))
  for(const [id,real] of dms){
    const n=unreadCount(id), row=el('div','','dmRow'), name=roomLabel(id)
    const thread=button(name,()=>select(id),room===id)
    if(name!==real) thread.firstChild.title=userNotes.title(dmPerson(id))
    thread.classList.add('dm'); thread.dataset.room=id; thread.prepend(avatar(real,state.people.find(p=>'dm:'+p.id===id)))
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
  main.dataset.live='1'
  pins?.paint()
  main.classList.toggle('snSolo',editorHome)
  // Home's "Last joined" row and the rail tooltip follow your channel; the
  // server's own name is the display name when there is no alias.
  servers.where(state.channels.find(c=>c.id===state.channel)?.name ?? '',state.server)
  // Row 1: [server icon] name… ⌄ (one line, the name ellipsizes); row 2: the role chip (VIS M1).
  const chev=icon('down'); chev.classList.add('snChev')
  const serverLine=el('span','','snLine'); serverLine.append(el('span',state.server,'snName'),chev)
  $('server').replaceChildren(serverLine); $('server').title=`${state.server} · ${state.version}. Server menu: Invite people, Server tools, Disconnect`
  serverHeader($('server'),state)
  const serverIcon=$('server').querySelector(':scope>.tsServerIcon')
  if(serverIcon) serverLine.prepend(serverIcon)
  // "Admin" when this server makes you one, nothing otherwise (Wave 029:
  // Bder; design SPEC 1.2): a small bug on a second line under the name,
  // inside the same 52 px header, part of #server (it opens the server
  // menu). Become admin… stays in the server menu and the profile card.
  const role=roleOf(state)
  if(role?.admin){
    const bug=el('span','Admin','snAdmin'); bug.id='roleChip'
    serverLine.append(el('span','','snBrk'),bug)
    $('server').title+=` · You’re an admin here (${role.names.join(', ')})`
  }
  const ch=state.channels.find(c=>c.id===state.channel)
  voicePanel(ch)
  // Files is about the channel you are in, from any place (the bar's Files).
  media.update(state.fileScope,ch?.name,true,state.server,state)
  $('attach').hidden=!media.available || room!==state.channel
  $('attach').title=$('attach').ariaLabel=`Channel files · upload or download in #${ch?.name || 'channel'}`
  $('title').textContent=!room?'No conversation selected':roomLabel(room) || ch?.name || 'Channel'
  $('title').title=dmPerson(room)?userNotes.title(dmPerson(room)):$('title').textContent
  $('topic').classList.toggle('private',!!room?.startsWith('dm:'))
  $('topic').textContent=!room?'':room===state.channel?(ch?.topic==='Default Channel has no topic'?'':ch?.topic || ''):room==='server'?'Everyone on this server · usually admins only':pastChannel(room)?'You’re not in this channel now':!dmPerson(room) || dmPerson(room).hidden?'Not in your view':'Private message'
  $('text').placeholder=pastChannel(room)?`Join #${$('title').textContent} to write here`:room?'Message '+(room===state.channel?'#':'')+$('title').textContent:'Select a conversation to send'
  $('text').disabled=$('send').disabled=!room || pastChannel(room)
  extras.scope()
  fitPlaceholder()
  composer.refresh()
  const keepPeople=peoplePress.hold()
  if(!keepPeople) $('people').replaceChildren()
  $('stage').replaceChildren()
  // Some rooms' people are hidden (by you or the server): count only who is in view.
  peopleHead.small.textContent=`${state.people.length} ${state.channels.some(c=>c.roster==='unknown' || c.roster==='hidden')?'in view':'online'}`
  chatHead.small.textContent=room===state.channel?`#${ch?.name || 'channel'}`:roomLabel(room) || ''
  // People: IN VOICE then NOT IN VOICE (design SPEC 1.4); empty groups omitted.
  const groups={on:[],off:[]}, count={on:0,off:0}
  for(const p of state.people){
    const me=p.id===state.self, live=voiceOn(p)
    if(me){
      const name=el('span',p.name,'meName')
      // In voice: your mic; browsing: your presence (never Muted out of voice).
      name.append(el('small',inVoice?(p.deaf?'Deafened':p.muted?'Muted':'Mic on'):p.isAway?(p.awayMessage?`Away: ${p.awayMessage}`:'Away'):'Online'))
      $('me').replaceChildren(avatar(p.name,p),name)
      userPop.me(p)
    }
    const item=button(shown(p)+(me?' (you)':''),()=>{
      if(me) return
      const id=`dm:${p.id}`; threads.set(id,p.name); select(id)
    })
    item.id='member'+p.id
    item.title=(me?`${p.name} (you) · Voice settings`:`Message ${shown(p)}`)+(!live?' · Not in voice':p.deaf?' · Deafened':p.muted?' · Muted':'')
    item.setAttribute('aria-label',item.title)
    item.classList.toggle('notInVoice',!live)
    if(!me) userNotes.paint(item,p)
    if(live && (p.deaf || p.muted)) item.append(icon(p.deaf?'headphoneOff':'mute'))
    item.prepend(avatar(p.name,p)); badges(item,p); talk.mark(item,p); aiAgents.peer(item,p)
    const list=live?groups.on:groups.off; count[live?'on':'off']++
    if(me) item.onclick=()=>$('prefs').click()
    if(!me && live && p.channel===state.channel){
      // 0-200 % and Mute locally, saved by the member's UID.
      const {toggle,panel}=pro.member(p,item)
      const group=el('div','','memberRow');group.append(item,toggle);list.push(group,panel)
    }else list.push(item)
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
  const head=(text,n)=>{ const h=el('h3',`${text} — ${n}`,'peopleGroup'); h.setAttribute('role','presentation'); return h }
  if(!keepPeople){
    if(count.on) $('people').append(head('In voice',count.on),...groups.on)
    if(count.off) $('people').append(head('Not in voice',count.off),...groups.off)
    talk.people() // [lane-talk] Everyone | Requests
  }
  messageAvatars()
  channels(); controls(); layout()
}
// The dock's voice strip says where you are (Wave 029 design SPEC 1.5):
// In voice · <channel> [Leave voice] / Joining voice… / Not in voice ·
// Chatting in #<channel> [Join voice].
function voicePanel(ch=state?.channels.find(c=>c.id===state.channel)){
  const name=ch?.name || 'Voice', vp=$('voicePanel')
  const s=voiceBusy && !inVoice ? 'joining' : inVoice ? 'live' : 'browse'
  vp.dataset.state=s
  // [lane-whisper] While a whisper key is down this says who hears you instead.
  const to=s==='live' ? whisper.destination : null
  vp.dataset.whisper=to?.phase ?? ''
  const head=to?.head ?? {live:'In voice',joining:'Joining voice…',browse:'Not in voice'}[s]
  if($('ping').textContent!==head) $('ping').replaceChildren(icon(s==='live'?'bars':'speakerOff'),head)
  const sub=to ? to.where : s==='browse' ? `Chatting in #${ch?.name || 'channel'}` : name
  if($('where').textContent!==sub) $('where').textContent=sub
  connectionTitle()
  if(to) $('connection').title=to.title
}
// Browsing, the strip's tooltip is the honesty note: other TeamSpeak apps
// draw you in the channel with sound off.
function connectionTitle(){
  if(!state) return
  const ch=state.channels.find(c=>c.id===state.channel)?.name || 'your channel', ms=state.ping!=null?Math.round(state.ping)+' ms':''
  tip($('connection'),!inVoice ? {name:`Not in voice · #${ch}`,what:`Connected to ${servers.name(servers.current) || state.server} with voice off. Other TeamSpeak apps may still show you in ${ch} with sound off.`}
    : {name:`In voice · ${ch}`,what:'Click to show the call.'})
  tip($('connectionInfo'),{name:ms?`Connection · ${ms}`:'Connection',what:'Click for connection details.'})
}
$('ping').setAttribute('aria-live','polite'); $('where').setAttribute('aria-live','polite')
// Disconnect, right of your name (SPEC 1.5): asks first only when voice, a
// recording or your share would stop; then Home.
const meLeave=el('button','','meLeave'); meLeave.id='meLeave'; meLeave.type='button'
$('me').after(meLeave)
meLeave.onclick=()=>askDisconnect()
function message(m){
  const node=el('div','','message'), body=el('div')
  const last=$('messages').lastElementChild
  if(last?.sender===m.author && m.at-last.at<300000) node.classList.add('follow')
  node.sender=m.author;node.at=m.at
  // Arrival order and what Find filters on (ui/unread.js, ui/chat-search.js).
  node.seq=m.seq; node.own=!!m.own; node.links=!!m.links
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
  if(!state) return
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
  const lead=channel?'This is the start of #'+$('title').textContent+' for this session. Everyone in '+$('title').textContent+' can read and send here, in voice or not.'
    :server?`Broadcasts reach everyone on ${state.server}. Most servers only let admins send them; to talk with your channel, use #${channelName()}.`
    :'Only messages received during this connection are shown.'
  intro.append(icon(channel?'hash':server?'megaphone':'chat'),el('h2',(channel?'Welcome to #':'')+$('title').textContent),el('p',lead))
  const date=el('div','','date')
  date.append(el('span',new Date().toLocaleDateString([],{month:'long',day:'numeric',year:'numeric'})))
  log.append(intro,date)
  for (const m of history.get(room)||[]) message(m)
  reader.rendered(room)
  log.scrollTop=log.scrollHeight
  search.refresh()
}
$('text').onkeydown=e=>{
  if(e.key!=='Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  if(!e.repeat) $('composer').requestSubmit()
}
$('composer').onsubmit=e=>{ e.preventDefault(); void composer.send() }
// Home's Clip editor in voice keeps the on-air rack in its bar (Wave 029
// SPEC 2.3): Home's voice dock moves #tally into #homeBar, which the editor
// covers, so it rides in the top bar while the editor shows, then goes back.
function homeTally(){
  const t=$('tally'), home=$('homeBar'), docked=$('homeSide').hasAttribute('data-voice')
  const want=docked && editorHome && view==='editor'
  if(want && t.parentElement===home){ homeTally.next=t.nextSibling; $('snTabs').after(t); t.dataset.ride='1' }
  else if(!want && t.dataset.ride){
    delete t.dataset.ride
    if(docked) home.insertBefore(t,homeTally.next?.parentNode===home?homeTally.next:null)
  }
}
new MutationObserver(()=>homeTally()).observe($('homeSide'),{attributes:true,attributeFilter:['data-voice']})
function controls(){
  homeTally()
  // Browse: microphone and sound are off at the server; these wait for Join
  // voice, disabled and neutral (never amber: SPEC 1.5).
  const gate=!inVoice
  const label=gate?'Join voice to use your microphone':!voice.muted?'Mute':unmuting?'Cancel unmute':input.ready?'Unmute':'Microphone lost · choose one in Voice settings'
  // Tooltips (wave030-expanded SPEC §1.6): the name says what a click does next.
  const where=channelName(), serverName=state ? servers.name(servers.current) || state.server : ''
  const micTip=gate ? {name:'Microphone',what:'Join voice to use your microphone.'}
    : !voice.muted ? {name:'Mute',what:`${where} stops hearing you.`}
    : unmuting ? {name:'Cancel unmute',what:`${where} won’t hear you.`}
    : input.ready ? {name:'Unmute',what:`${where} hears you again.`}
    : {name:'Microphone lost',what:`${input.chosen.label || 'Your microphone'} was unplugged. You’re muted. Click to choose a microphone.`}
  for(const id of ['mic','callMic']){
    tip($(id),micTip)
    glyph($(id),voice.muted?'mute':'mic',label);$(id).disabled=gate || (busy && !unmuting) || voice.deaf
    $(id).classList.toggle('off',voice.muted && !gate)
  }
  for(const id of ['ears','callAudio']){
    tip($(id),gate ? {name:'Sound',what:'Join voice to hear the channel.'} : voice.deaf ? {name:'Undeafen',what:'You hear everyone again, and they can hear you.'} : {name:'Deafen',what:'You stop hearing everyone, and they stop hearing you.'})
    glyph($(id),voice.deaf?'headphoneOff':'headphones',gate?'Join voice to use sound':voice.deaf?'Undeafen':'Deafen');$(id).disabled=gate || busy
    $(id).classList.toggle('off',voice.deaf && !gate)
  }
  // Disconnect beside your name, whenever connected.
  const out=$('meLeave')
  if(out){ out.hidden=!state; if(state){ tip(out,{name:'Disconnect',what:`Leave ${serverName} and go Home.`}); glyph(out,'log-out',`Disconnect from ${serverName}`) } }
  // One labelled voice button: Join voice while browsing, Leave voice while
  // in it (it never disconnects; Disconnect is beside your name). The call
  // strip shortens it to Leave when narrow (voice-keys.css).
  const vlabel=gate?(voiceBusy?'Joining…':'Join voice'):'Leave voice'
  for(const id of ['leave','hangup']){
    const b=$(id)
    if(b.dataset.label!==vlabel){ b.dataset.label=vlabel; b.replaceChildren(icon(gate?'speaker':'phone'),el('span',vlabel,'lbl'),el('span',gate?vlabel:'Leave','lblShort')) }
    tip(b,gate ? {name:'Join voice',what:`Join voice in ${where}.`} : {name:'Leave voice',what:`You stay on ${serverName} and can keep chatting.`})
    b.setAttribute('aria-label',gate?`Join voice in ${where}`:'Leave voice. You stay on the server.')
    b.disabled=voiceBusy
    b.classList.toggle('joinVoice',gate)
  }
  if(state) voicePanel()
  $('hangup').hidden=gate
  browseLine()
  // Browsing: REC is unavailable but still explains itself (aria-disabled).
  recorder.gate(gate && !recorder.active); recorder.refresh()
  talk.update() // [lane-talk]
  if($('settings').open){ micTest.update(); headset.paint() } // [lane-audio]
  micCue(!input.ready,input.chosen.label,headset.remedy('input'))
  tally.mic({muted:voice.muted,deaf:voice.deaf,unmuting,lost:!input.ready,disabled:$('mic').disabled,listen:talk.listening()})
  desktop.status({connected:!!state,muted:voice.muted,deaf:voice.deaf,away:!!state?.people.find(p=>p.id===state.self)?.isAway,micLocked:$('mic').disabled,busy})
  // Home while in voice follows mute, deafen and voice (ui/servers.js).
  document.dispatchEvent(new CustomEvent('soundstage:voice'))
}
const micLost=()=>`Microphone lost: ${input.chosen.label}. You are muted. ${headset.remedy('input')}`
// failure: notice for a microphone that cannot be opened (join uses its own).
// tone: a user's own mute/deafen press, answered with a feedback tone once applied.
async function audio(muted,deaf,failure='Microphone unavailable. Check permissions and device settings.',tone=false){
  const v=voice
  if(!v || busy) return
  const wasDeaf=v.deaf
  if(!muted && micTest.holding) return warn('Stop the private mic check first, then unmute.')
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
    if(deaf) { v.releaseAll(); aiAgents.silence() }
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
  // Before the first roster (and in Browse) the server already has us muted.
  if(busy || !state || !inVoice) controls()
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
// No modal may stay open inside a closed dialog (it would leave the page inert
// with nothing visible): whenever a dialog closes, so do the dialogs and
// popovers inside it. Chromium may refuse to let a `cancel` be prevented (no
// user activation since the last prevented one), so a nested question opened
// on that assumption must never outlive its parent.
document.addEventListener('close',e=>{
  const d=e.target
  if(!(d instanceof HTMLDialogElement) || d.open) return
  for(const inner of d.querySelectorAll('dialog[open]')) inner.close('parent-closed')
  for(const p of d.querySelectorAll(':popover-open')) p.hidePopover()
},true)
// false: an edited AI agent asks first (Wave 029 SPEC 3.3); the change (and
// then()) runs after Save or Discard, never after Keep editing.
function settingsTab(tab,focus=false,then=null){
  if(tab!==$('settingsTabAgents') && !aiAgents.leave(()=>settingsTab(tab,focus,then))) return false
  for(const t of settingsTabs){
    const on=t===tab
    t.setAttribute('aria-selected',String(on)); t.tabIndex=on?0:-1
    $(t.getAttribute('aria-controls')).hidden=!on
  }
  if(focus) tab.focus()
  then?.()
  return true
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
// The version is shown in Settings › Behavior (#bhVersion, from the updater).
$('prefs').onclick=()=>{
  settingsTab(settingsTabs[0])
  $('settings').showModal()
  micTest.update(); headset.paint()
  void listDevices()
}
// [lane-settings-search] Settings search (ui/settings-search.js): the field
// at the top of the nav, Ctrl+, from anywhere, Ctrl+F or / inside Settings,
// Esc clears a search before it closes. It calls settingsTab() to land on a
// result; a tab the user picks clears the search. Mounted after #prefs's
// handler so opening Settings lands focus in the field.
mountSettingsSearch({settingsTab,connected:()=>!!state})
const deviceAttention=()=>$('settingsTabVoice').classList.toggle('attention',!$('inputState').hidden || !$('outputState').hidden)
// The Home dock: Voice settings (the same #prefs handler: lists devices,
// never opens the microphone) and Settings (Account, where Identity lives);
// at <= 900 px the Home bar's gear. Closing returns focus to the button.
let settingsFrom=null
glyph($('voiceSettingsOpen'),'sliders-horizontal','Voice settings')
$('voiceSettingsOpen').onclick=()=>{
  $('prefs').click()
  if($('settings').open) settingsFrom=$('voiceSettingsOpen')
}
for(const id of ['homeSettings','homeGear']){
  glyph($(id),'settings','Settings')
  $(id).onclick=()=>{
    $('prefs').click()
    if(!$('settings').open) return
    settingsTab($('settingsTabAccount'))
    settingsFrom=$(id)
  }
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
  void headset.refresh(devices)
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
  note.textContent=input.ready?'':`${label} was disconnected or blocked. You are muted. ${headset.remedy('input')}`
  deviceAttention()
  micCue(!!voice && !input.ready,label,headset.remedy('input'))
  headset.paint()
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
  note.textContent=output.ready?'':`${label} is unavailable. ${headset.remedy('output')}`
  deviceAttention()
}
output.warn=()=>warn(`Speakers unavailable: ${output.chosen.label}. ${headset.remedy('output')}`)
output.onchange=()=>{ if($('settings').open) speakers() }
$('input').onchange=()=>{
  const option=$('input').selectedOptions[0]
  if(!option || option.classList.contains('choose')) return
  pickInput(option.value,option.text); headset.manual('input')
}
// Explicit choices only: the lists, or the headset choice (ui/headset.js).
// The note under Microphone after a pick while in voice (SPEC w031 §6):
// .ms.is-live "Still using …" (2 s) or .ms.is-held "Switched … muted" with
// the new mic's level and Unmute, until you unmute, leave or pick again.
let micNote
function showMicNote(kind,name){
  micNote?.stop()
  const where=$('title')?.textContent?.trim() || 'your channel'
  // Settings closed (headset choice, tray): the same sentence as a notice;
  // #notice sits under the Settings backdrop, so with Settings open it goes
  // inline under Microphone (design verdict SPEC §6.1).
  if(!$('settings').open){
    if(kind==='held') warn(`Switched to ${name}. You’re muted for now, so nothing from it reaches ${where} before you’ve checked it.`)
    return
  }
  const note=document.createElement('div'), text=document.createElement('span'), b=document.createElement('b')
  note.className=`ms is-${kind}`; note.setAttribute('role','status')
  if(kind==='live'){
    b.textContent=`Still using ${name}.`
    text.append(b,` You stay as you were (${voice && !voice.muted ? 'live' : 'muted'}).`)
    note.append(icon('mic'),text)
  }else{
    b.textContent=`Switched to ${name}. You’re muted for now`
    text.append(b,`, so nothing from it reaches ${where} before you’ve checked it.`)
    const unmute=document.createElement('button'), meter=document.createElement('div'), fill=document.createElement('i')
    unmute.type='button'; unmute.className='oa-btn oa-btn--primary'; unmute.append(icon('mic'),'Unmute')
    unmute.onclick=()=>{ if(voice?.muted && !busy) void audio(false,voice.deaf,undefined,true) }
    meter.className='oa-meter'; meter.setAttribute('aria-hidden','true'); meter.append(fill)
    note.append(icon('mute'),text,unmute,meter)
    // The mute lands asynchronously: the note goes once you are seen muted
    // and then live again (you unmuted), or when voice ends.
    let seenMuted=false
    let frame=requestAnimationFrame(function tick(){
      // Same -60..0 dBFS scale as the private check (ui/mic-test.js).
      const rms=voice?.micLevel ?? 0
      fill.style.width=`${Math.round(Math.min(1,Math.max(0,(20*Math.log10(Math.max(rms,1e-6))+60)/60))*100)}%`
      if(voice?.muted) seenMuted=true
      if(!voice || (seenMuted && !voice.muted)) return stop()
      frame=requestAnimationFrame(tick)
    })
    note.stopMeter=()=>cancelAnimationFrame(frame)
  }
  const timer=kind==='live' ? setTimeout(()=>stop(),2000) : 0
  function stop(){ clearTimeout(timer); note.stopMeter?.(); note.remove(); if(micNote===handle) micNote=undefined }
  const handle={stop}
  micNote=handle
  $('inputState').after(note)
}
function pickInput(id,label){
  // The same ready microphone again changes nothing: no mute, no prefs write.
  if(id===input.chosen.id && input.ready){ if(voice) showMicNote('live',label || 'System default'); return }
  input.choose(id,label); microphones()
  prefs.set({input:id?{id,label}:null})
  micTest.changed()
  // A different microphone while live mutes you and cancels a pending
  // unmute: a new device is an unknown open mic. Said where you picked it,
  // with its level and Unmute (QA O1, alpha.9: silence must not look broken).
  if(!voice) return
  if(busy){ cancelUnmute(); voice.cancelled=true; showMicNote('held',label || 'System default') }
  else if(!voice.muted){ void audio(true,voice.deaf); showMicNote('held',label || 'System default') }
  else { micNote?.stop(); controls() }
}
$('output').onchange=()=>{
  const option=$('output').selectedOptions[0]
  if(!option || option.classList.contains('choose')) return
  pickOutput(option.value,option.text); headset.manual('output')
}
function pickOutput(id,label){
  void output.choose(id,label)
  prefs.set({output:id?{id,label}:null})
  if($('settings').open) speakers()
}
const headset=createHeadset({voice:()=>voice,warn,pickInput,pickOutput})
// Saved preferences. Transmit settings apply at once; joining muted applies
// from the next connection, and the start screen says which to expect.
$('mode').value=prefs.get('mode')
$('threshold').value=prefs.get('threshold')
$('mode').onchange=()=>prefs.set({mode:$('mode').value})
$('threshold').onchange=()=>prefs.set({threshold:$('threshold').value})
$('joinMuted').checked=prefs.get('joinMuted')
$('connectMode').value=prefs.get('connectMode')
$('clickJoins').checked=prefs.get('clickJoins')
// Where you land is said on the Joining pane (ui/servers.js).
$('joinMuted').onchange=()=>prefs.set({joinMuted:$('joinMuted').checked})
$('connectMode').onchange=()=>prefs.set({connectMode:$('connectMode').value})
$('clickJoins').onchange=()=>prefs.set({clickJoins:$('clickJoins').checked})
// A saved device is only a hint: it applies at startup when present and before
// any choice or loss in this run. A missing device leaves System default and
// keeps the hint; a device lost later stays lost until chosen again.
// "Only this headset" has already applied its own pair, present or not.
void (async()=>{
  if(headset.strict) return
  const mic=input.chosen, speaker=output.chosen
  let devices
  try { devices=await navigator.mediaDevices.enumerateDevices() } catch { return }
  if(voice) return
  const present=(kind,hint)=>hint && devices.find(d=>d.kind===kind && d.deviceId===hint.id)
  const a=prefs.get('input'), b=prefs.get('output'), mine=present('audioinput',a), theirs=present('audiooutput',b)
  if(mine && input.chosen===mic && !mic.id && input.ready) input.choose(a.id,mine.label || a.label)
  if(theirs && output.chosen===speaker && !speaker.id && output.ready) void output.choose(b.id,theirs.label || b.label)
})()
// Escape ladder (shell-nav-ux-027 §6): an open popover or menu, then the
// editor's own inner layers, then the right column, then nothing. Escape
// never leaves voice and never closes the Clip editor tab.
// Ctrl+W closes the editor tab while it shows; Ctrl+Tab switches tabs.
window.onkeydown=e=>{
  const dialog=document.querySelector('dialog[open]')
  if(editorTab && !dialog && !e.altKey && !e.metaKey && e.ctrlKey && !e.repeat){
    if(e.code==='KeyW' && !e.shiftKey && view==='editor'){ e.preventDefault(); void closeEditorTab(); return }
    if(e.key==='Tab' && state && !editorHome){
      e.preventDefault()
      if(view==='editor'){ leaveEditorTab(); layout(); tabs.place.focus() } else void openEditor().then(()=>tabs.editor.focus())
      return
    }
  }
  // An Escape that closes a menu or popover (light dismiss) does only that.
  const popover=document.querySelector(':popover-open:not([popover=manual],[popover=hint])')
  if(e.code==='Escape' && !e.defaultPrevented && !popover && !dialog){
    if(view==='editor' && clipEditor?.handleEscape?.()) e.preventDefault()
    else if(state && shownPanel()){
      const was=shownPanel()
      if(was!=='files' || !media.escape()){ setPanel(null); focusPanelButton(was) }
    }
    else if(state && onStage()) call?.unpin()
  }
  if(!state) return
  if(ptt.matches(e)) voice.hold('app',true)
  if(e.ctrlKey && e.code==='KeyK' && !dialog) {
    e.preventDefault()
    // Escape in the finder puts the panels back (the side chat at compact widths).
    const was={channelsOpen,panel}
    if(!channelsOpen){ channelsOpen=true; if(singlePanel.matches) panel=null; layout() }
    tree.open({restore:()=>{ if(!state || (channelsOpen===was.channelsOpen && panel===was.panel)) return; channelsOpen=was.channelsOpen; panel=was.panel; layout() }})
  }
}
// Release (or focus lost while held): the push-to-talk release delay applies.
// The in-app key is the 'app' hold source; a global hold key ('global') can
// keep transmit open while the window is blurred or the in-app key released.
window.onkeyup=e=>{if(voice && ptt.matches(e)) voice.hold('app',false)}
window.onblur=()=>{if(voice) voice.hold('app',false)}
api.listen((kind,value)=>{
  // Also after the connection ended: what was saved.
  if(kind==='recording'){recorder.stopped(value);return}
  if(!voice) return
  if(kind==='ended'){
    const sharing=!!document.querySelector('#share-picker')
    // It ended by itself (link lost, kicked, banned, server stopped): the
    // recovery card (ui/recover.js). Without a cause it was you (an update
    // installing): plain Home.
    const drop=value?.cause && value.cause!=='left' ? keepDrop(value.cause) : null
    reset()
    if(drop) recover.open({...drop,note:sharing?'Screen sharing was cancelled; nothing was shared.':''})
    return
  }
  // Joining steps (SDK trace milestones) and TeamSpeak's anti-flood wait.
  if(kind==='connecting'){ if(!state){ if(value?.stage) servers.stage(value.stage); else if(value?.seconds) servers.wait(value.seconds) } return }
  if(kind==='fileProgress'){upload=value?.total && value.bytes<value.total ? value : null;media.progress(value);return}
  if(kind==='connectionInfo'){diag.receive(value);return}
  if(kind==='voice'){voice.receive(whisper.receive(value)); pro.heard(value); return}
  if(kind==='composing'){extras.composing(value); return}
  // Your own server groups changed (privilege key, an admin): the role line,
  // Become admin and the clip-access ask follow; the roster carries the rest.
  if(kind==='selfGroups'){
    if(value.added) moderation.say('Your server groups changed. Your new rights apply now.')
    userPop.update(); becomeAdmin.refresh(); clipAsk.connected(); render()
    return
  }
  if(kind==='state'){
    const first=!state, changed=state?.channel!==value.channel, wasChannel=room===state?.channel
    let lostRecipient=false
    const refs=new Map(peers(value).map(p=>[p.id,p.ref]))
    for(const p of peers(state)) if(refs.get(p.id)!==p.ref) {
      const key='dm:'+p.id
      history.delete(key);threads.delete(key);reader.forget(key);drafts.delete(key);voice.forget(p.id)
      if(room===key){ composer.left(p); lostRecipient=true }
    }
    extras.roster(state,value)
    state=value
    aiAgents.update()
    board.update()
    avatars.update(state)
    // Saved per-user volume for everyone new to this connection (by UID).
    pro.roster(state)
    // Main's word on Browse vs voice wins (a failed switch, a reconnect).
    if(!voiceBusy && inVoice!==!value.browsing){ inVoice=!value.browsing; controls(); if(!first) layout() }
    userPop.update()
    whisper.update(state)
    idle.update()
    // Clip That: a channel change wipes the replay ring at once.
    clipThat.update()
    deck.update()
    if(changed){
      micTest.moved() // [lane-audio]
      call?.destroy()
      call=createCall(warn,channels)
      call.setDeaf(voice.deaf)
      pro.called(call)
    }
    const key=JSON.stringify([state.server,state.channel,state.channels,state.people,state.dmPeers,state.fileScope])
    // The dock's voice strip (and its tooltip) follow every roster.
    voicePanel()
    if(previous===key) return
    previous=key
    if(lostRecipient) return pauseChat('The private recipient left or changed identity.')
    const requested=changed && ((pendingJoin?.id===state.channel && pendingJoin.selection===selection) || !!inviteMove)
    if(changed && !first && inviteMove){ clearTimeout(inviteMove); inviteMove=null }
    if(changed) pendingJoin=null
    if(first) restoreUnsent()
    if(lateDrafts.length) claimDrafts()
    if(first){ select(state.channel,{keepView:true}); clipAsk.connected(); return void land() }
    if(requested) return select(state.channel)
    // Moved by someone else while reading your channel's chat: the page
    // follows to the new channel's chat (Wave 029 SPEC 1.7), unless you were
    // typing, so a draft never goes to a room you didn't pick.
    if(changed && wasChannel) return $('text').value.trim() ? pauseChat('Your channel changed.') : select(state.channel)
    render()
  }
  if(kind==='chat'){
    const id=value.room
    if(id.startsWith('dm:') && !value.own) threads.set(id,value.author)
    // Who wrote it (UID), for their local nickname; own messages keep yours.
    if(!value.own) value.uid=state?.people.find(p=>p.id===value.from && p.name===value.author)?.uid ?? ''
    if(value.own) composer.echoed(value)
    extras.received(value)
    // [lane-notify] One decision: sound, alert, overlay toast, desktop notification.
    notify.message(value)
    const list=history.get(id)||[]
    value.at=Date.now()
    value.time=appearance.time(value.at)
    reader.stamp(value)
    list.push(value); history.set(id,list.slice(-300))
    if(room===id){
      // Following is decided before the row is appended.
      const log=$('messages'), follow=reader.following()
      message(value);if(log.childElementCount>302) log.children[2].remove()
      search.refresh()
      if(follow || value.own) log.scrollTop=log.scrollHeight
    }
    reader.arrived(value,id)
    if(state) channels()
  }
})
