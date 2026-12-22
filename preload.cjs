const {contextBridge, ipcRenderer, webUtils} = require('electron')
// Many page modules subscribe to the shared 'update' channel (11+ at connect);
// that is by design, not a leak (qa-wave026: MaxListenersExceededWarning).
ipcRenderer.setMaxListeners(32)
const main=process.isMainFrame && location.pathname.endsWith('/ui/index.html')
// Native drop handoff: the page can stage only the file of the trusted OS
// drop being dispatched right now. It never sees or supplies a path.
let dropped
if (main) window.addEventListener('drop',e=>{
  if (!e.isTrusted || !e.dataTransfer) return
  const files=dropped=[...e.dataTransfer.files]
  setTimeout(()=>{if (dropped===files) dropped=undefined})
},true)
function droppedPath() {
  const files=dropped
  dropped=undefined
  if (!files) return {error:'Drop a file onto the channel chat or Files.'}
  if (files.length!==1) return {error:'Drop one file at a time.'}
  let path
  try {path=webUtils.getPathForFile(files[0])} catch { /* not a native file */ }
  return path ? {path} : {error:'Drop a file saved on this computer.'}
}
// The editor takes every file of one drop (up to 32), not just the first.
function droppedPaths(max) {
  const files=dropped
  dropped=undefined
  if (!files?.length) return {error:'Drop a file onto the channel chat or Files.'}
  if (files.length>max) return {error:`Drop at most ${max} files at a time.`}
  const paths=[]
  for (const file of files) { try { const p=webUtils.getPathForFile(file); if (p) paths.push(p) } catch { /* not a native file */ } }
  return paths.length ? {paths} : {error:'Drop files saved on this computer.'}
}
// Link handoff: only the address shown in the open confirmation dialog when
// the user (a trusted click or key press) activated its Open button, or the
// address of the https pin they pressed (its tooltip shows it in full).
let confirmed
if (main) window.addEventListener('click',e=>{
  const pin=e.isTrusted && e.target?.closest?.('#pinBar .pn-key[data-href], #pinDrawer .pn-item[data-href]')
  if (pin) {
    const href=pin.dataset.href
    let url
    try { url=new URL(href) } catch { return }
    if (url.protocol==='https:' && url.href===href && !/(^|\.)xn--/i.test(url.hostname)) confirmed={href,at:performance.now()}
    return
  }
  if (!e.isTrusted || e.target?.id!=='linkOpen' || !document.getElementById('linkConfirm')?.open) return
  confirmed={href:document.getElementById('linkHref')?.textContent,at:performance.now()}
},true)
// Updates: the page names an operation only, never an address or a path.
// Automatic work runs in main (updater.mjs); manual actions and the choice
// of mode need a live gesture. What's New: the bundled notes, and "shown".
function updater(op,flag) {
  if (['check','download','install','reveal','set-mode'].includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
  if (!['state','check','download','cancel','install','reveal','set-mode','whats-new','whats-new-seen'].includes(op)) return Promise.resolve({error:'Unavailable'})
  return ipcRenderer.invoke('updater',op,op==='install' ? {disconnect:flag===true} : op==='download' ? {install:flag===true} : op==='set-mode' ? {mode:String(flag)} : undefined)
}
// Local recording: starting needs a live user gesture here or a Record key
// press that main itself just saw; so do the folder picker and Show in
// folder. Chunks and stop go to main, which writes only behind a confirmed
// recording flag.
function recording(op,arg) {
  if (!['start','chunk','stop','discard','info','folder','reveal','copy-path'].includes(op)) return Promise.resolve({error:'Unavailable'})
  return ipcRenderer.invoke('recording',op,arg,navigator.userActivation.isActive)
}
// Stream snapshots: 'arm' runs synchronously in the click handler and notes a
// live user gesture; the save/copy that follows (after the off-thread PNG
// encode) carries it. A pop-out's own press is checked in main instead.
let snapshotArmed=-Infinity
function snapshot(op,png,streamer) {
  if (op==='arm') { if (navigator.userActivation.isActive) snapshotArmed=performance.now(); return }
  if (op!=='save' && op!=='copy') return Promise.resolve({error:'Unavailable'})
  const gesture=navigator.userActivation.isActive || performance.now()-snapshotArmed<10000
  snapshotArmed=-Infinity
  return ipcRenderer.invoke('snapshot',op,png,typeof streamer==='string' ? streamer : '',gesture)
}
// Custom sounds: the page names a sound event and an operation, never a path.
// Choosing, resetting and resetting all need a live user gesture; a file the
// page could not decode right after it was chosen may be withdrawn without one.
function sounds(op,event,options) {
  if (!['list','pick','load','clear','clear-all','builtin'].includes(op)) return Promise.resolve({error:'Unavailable'})
  const rejected=op==='clear' && options?.rejected===true
  if ((op==='pick' || op==='clear-all' || (op==='clear' && !rejected)) && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
  return ipcRenderer.invoke('sounds',op,typeof event==='string' ? event : undefined,rejected ? {rejected:true} : undefined)
}
// Wave 026 feature namespaces. The page names an operation from a fixed list
// (anything else is refused here, without IPC). Operations that change
// state, open a dialog or a shell/OS integration, or may reach the network
// need a live user gesture; reads and stop/release/dismiss do not.
const GESTURE = 'Select the button again to continue.'
const unavailable = () => Promise.resolve({error:'Unavailable'})
function gated(channel, ops, gesture) {
  return (op,arg) => {
    if (typeof op!=='string' || !ops.includes(op)) return unavailable()
    if (gesture.includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:GESTURE})
    return ipcRenderer.invoke(channel,op,arg)
  }
}
// Sound Deck (deck-hub.mjs). A long drag outlives navigator.userActivation, so
// a trusted release or drop also counts, for one edit within the next second.
let released=-Infinity
if (main) for (const type of ['pointerup','drop']) window.addEventListener(type,e=>{ if (e.isTrusted) released=performance.now() },true)
function liveClick() {
  const ok=navigator.userActivation.isActive || performance.now()-released<1000
  released=-Infinity
  return ok
}
const DECK_FREE=['state','press','level','window','read','conflict','recording','answer','live','migrate']
const DECK_CLICK=['do','preview','open','import','art','drop','locate','delete']
function deck(op,arg) {
  if (!DECK_FREE.includes(op) && !DECK_CLICK.includes(op)) return unavailable()
  if ((DECK_CLICK.includes(op) || (op==='press' && arg?.action)) && !liveClick()) return Promise.resolve({error:GESTURE})
  if (op==='drop' || (op==='art' && arg?.from==='drop')) {
    const {paths,error}=droppedPaths(Infinity)
    if (error) return Promise.resolve({error})
    arg=op==='drop' ? {...arg,paths} : {...arg,path:paths[0]}
  }
  return ipcRenderer.invoke('deck',op,arg)
}
const desktop = gated('desktop', ['config','state','suspend','launch','startup','startup-set','quit-answer','quit','quit-stay','test'], ['startup-set','quit','test'])
// Invites: copy actions run in main (clipboard), never echo secrets.
const invite = gated('invite', ['state','copy','copyPassword','copyWithPassword','createTemp','join','dismiss'], ['copy','copyPassword','copyWithPassword','createTemp','join'])
// ts3server:// link handler registration (opt-in, user level only).
const protocol = gated('protocol', ['status','register','unregister'], ['register','unregister'])
// Server/channel/group icons: data: URLs; the picker and changes need a gesture.
const icon = gated('icon', ['get','pick','set','clearCache'], ['pick','set','clearCache'])
// Host banner/button: addresses only until the user loads or allows them.
const branding = gated('branding', ['state','load','allow','forget'], ['load','allow','forget'])
// Streamer-Safe Mode: arming never needs a gesture; disarming and settings do.
const streamer = gated('streamer', ['state','arm','disarm','set'], ['disarm','set'])
// Global hold keys: bound actions only. The compositor dialog and the key
// test need a gesture; config restores the saved bindings.
const hotkeys = gated('hotkeys', ['status','config','portal-setup','test','suspend'], ['portal-setup','test'])
// Per-app stream audio for a picker/stream id main issued: the app list while
// it is shown, and releases. Changing a live stream's apps needs the gesture.
const streamAudio = gated('stream-audio', ['watch','unwatch','pick','release','state'], ['pick'])
// Soundboard: clips are read by id; the page never names a path.
const soundboardOps = gated('soundboard', ['list','read','import','update','delete','export','reveal'], ['import','update','delete','export','reveal'])
function soundboard(op,arg) {
  if (op!=='drop') return soundboardOps(op,arg)
  const {path,error}=droppedPath()
  return error ? Promise.resolve({error}) : ipcRenderer.invoke('soundboard','drop',path)
}
// Clip That: save comes from the replay buffer (also from a hotkey); opening
// the folder, sharing (upload) and choosing the folder need a gesture.
const clips = gated('clips', ['state','save','play','open','share','folder'], ['open','share','folder'])
// Clip That hands-free (Clip Ears): settings and state only. Turning it on
// follows the Clip That switches; a test starts from the Test it press, and
// its frames are Opus the page encoded locally (never sent to the server).
const clipEarsOps = gated('clip-ears', ['state','config','metrics','test','restart'], ['restart'])
function clipEars(op,arg) {
  if (op==='frame') { if (arg===null || arg instanceof Uint8Array) ipcRenderer.send('clip-ears-frame',arg); return }
  if (op==='test' && arg?.on===true && !navigator.userActivation.isActive) return Promise.resolve({error:GESTURE})
  return clipEarsOps(op,arg)
}
// Media Studio. Server media (Space Manager): listing never downloads;
// opening a preview, saving, deleting, scanning and a channel password
// need a gesture. Refs are opaque; the page never names a server path.
const mediaLibrary = gated('media-library', ['state','channels','scan','cancel','info','preview','read','close','password','forget','remove','save','mkdir','move'], ['scan','preview','password','remove','save','mkdir','move'])
// Local media for the editor: opaque handles, ≤ 4 MB reads and export
// writes, the clips folder listing (library.*). Opening files, choosing
// where to export, deleting a project and showing a file in the OS file
// manager need a gesture; a drop hands over only the trusted OS drop's
// files, up to 32 (the drop itself is the user's act, as for channel files
// and the soundboard).
const mediaOps = gated('media', ['open','stat','read','release','library.list','library.watch','library.unwatch','library.reveal','export.begin','export.write','export.commit','export.abort','project.list','project.load','project.save','project.delete'], ['open','export.begin','project.delete','library.reveal'])
function media(op,arg) {
  if (op!=='drop') return mediaOps(op,arg)
  const {paths,error}=droppedPaths(32)
  return error ? Promise.resolve({error}) : ipcRenderer.invoke('media','drop',paths)
}
// The Clip Editor's own window (editor-window.mjs): open it (raised if open)
// with an optional hand-off {handleId,name} or {channelFile:{ref,name}};
// feed it small live state (channel bug, rack mirror, speaker choice).
const editorWindow = gated('editor', ['state','open','feed'], [])
// Admin clip sharing: reading is free, every change is one admin click.
const serverClips = gated('server-clips', ['state','enable','disable','setDelete','setQuota','dismiss'], ['enable','disable','setDelete','setQuota','dismiss'])
// BYOK AI agents (pattern of updater/sounds). Only summon/test/models/voices/
// catalog/syncEleven reach the network, all behind a gesture.
const AI_GESTURE = ['save','delete','setKey','pasteKey','removeKey','test','models','voices','catalog','summon','syncEleven','resetUsage','identityUpgrade']
const aiGated = gated('ai', [...AI_GESTURE,'state','dismiss','control','ask','limits'], AI_GESTURE)
// Live control: pause/play/toggle/stop/return/post work without a gesture
// (global keys, the tally); a control that SAVES a setting needs one.
const AI_SAVING = ['model','voice','credential','triggers','audience','mode','channelSwitch','followUpSec','groupGate','groupMode','reset','treatAsBot','answers','quietHangup','report']
const ai = (op,arg) => op==='control' && AI_SAVING.includes(arg?.action) && !navigator.userActivation.isActive ? Promise.resolve({error:GESTURE}) : aiGated(op,arg)
// Saved server passwords (server-passwords.mjs): state is free, saving and removal need a gesture.
const serverPasswords = gated('server-passwords', ['state','flush','save','remove','forget-all'], ['save','remove','forget-all'])
// Native pop-outs (detached.mjs): bring them onto the main window's display.
const popouts = gated('popouts', ['state','gather'], ['gather'])
// Shared pins (pins.mjs): reading lists and icons is free; a change and Paste
// image (reads the clipboard's picture in main) need a live gesture.
const pins = gated('pins', ['read','write','icon','clipboard-image','copy-server'], ['write','clipboard-image','copy-server'])
// Desktop notifications (notifications.mjs): the page names a conversation by
// an opaque token; showing needs no gesture (a message arrived), the sample does.
const notify = gated('notify', ['state','show','clear','test'], ['test'])
// A pasted picture (chat.mjs): main reads the clipboard's picture only for the
// paste the user just made in the message box (Ctrl+V is that gesture);
// posting it to the channel needs its own live one.
let pasted=-Infinity
if (main) window.addEventListener('paste',e=>{ if (e.isTrusted && e.target?.id==='text') pasted=performance.now() },true)
const pasteOps = gated('paste', ['post','cancel','discard'], ['post'])
function paste(op,arg) {
  if (op!=='read') return pasteOps(op,arg)
  const fresh=performance.now()-pasted<1000
  pasted=-Infinity
  return fresh ? ipcRenderer.invoke('paste','read') : Promise.resolve({error:'Paste the picture into the message box.'})
}
// Main -> page events for these namespaces (trusted page only, sent by main).
const events = (channel, fn) => { if (typeof fn==='function') ipcRenderer.on(channel,(_,...values) => fn(...values)) }
function confirmedLink(href) {
  const link=confirmed
  confirmed=undefined
  return !!link && link.href===href && performance.now()-link.at<2000 && navigator.userActivation.isActive
}
if (main) contextBridge.exposeInMainWorld('stage', {
  request: (action,arg) => ipcRenderer.invoke('action',action,arg),
  transmit: bytes => ipcRenderer.send('opus',bytes),
  whisper: (op,targets,bytes) => op==='frame' ? ipcRenderer.send('whisper',bytes,targets) : ipcRenderer.invoke('whisper',op,targets),
  capture: (op,arg) => ipcRenderer.invoke('capture',op,arg),
  // to: an upload's {channel, folder}, as named on its button (checked in main).
  files: (op,scope,ref,password,to) => {
    if (op==='drop') {
      const {path,error}=droppedPath()
      return error ? Promise.resolve({error}) : ipcRenderer.invoke('channel-files','drop',scope,path,undefined,to)
    }
    if ((op==='upload' || op==='download' || op==='resume' || op==='restart') && !navigator.userActivation.isActive) return Promise.resolve({error:'Select a file action to continue.'})
    return ipcRenderer.invoke('channel-files',op,scope,ref,password,to)
  },
  // Metadata only. File dialogs and every identity change need a live user gesture.
  // Reading the official TeamSpeak client's identities (read-only) and the
  // TeamSpeak .ini export happen only on a click, like every other change.
  identity: (op,arg) => {
    if (['export','import','import-confirm','reset','create','rename','set-default','delete','upgrade','scan-teamspeak','import-teamspeak','export-ini'].includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
    return ipcRenderer.invoke('identity',op,arg)
  },
  // Saved server passwords: booleans only ever come back. Removing needs a
  // live gesture (Forget, untick Remember, Remove saved password, address
  // change); saving happens in main after a successful connect or join.
  serverPasswords: (op,arg) => serverPasswords(op,arg),
  // Avatars: images arrive as checked data: URLs. Upload (native picker in the
  // main process) and Remove need a live user gesture; the page never names a path.
  avatar: (op,arg) => {
    if (!['get','upload','remove'].includes(op)) return Promise.resolve({error:'Unavailable'})
    if (op!=='get' && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
    return ipcRenderer.invoke('avatar',op,op==='get' ? arg : undefined)
  },
  browserViewer: (op,id,slot,kind,data) => ipcRenderer.invoke('browser-viewer',op,id,slot,kind,data),
  stream: request => ipcRenderer.invoke('stream',request),
  recording: (op,arg) => recording(op,arg),
  snapshot: (op,png,streamer) => snapshot(op,png,streamer),
  sounds: (op,event,options) => sounds(op,event,options),
  updater: (op,disconnect) => updater(op,disconnect),
  updates: fn => { ipcRenderer.on('updater',(_,view) => fn(view)) },
  // Desktop overlay: settings, then roster/toast pushes that main forwards
  // (validated) to the overlay window while it is open.
  overlay: (op,arg) => ipcRenderer.invoke('overlay',op,arg),
  overlayFeed: (kind,value) => ipcRenderer.send('overlay-feed',kind,value),
  overlayEvents: fn => {ipcRenderer.on('overlay-event',(_,value) => fn(value))},
  // Settings › Behavior and the Mute/Deafen/Away keys: tray, close to tray,
  // the OS startup entry, the quit confirmation and key tests. Changing the
  // startup entry, quitting from the confirmation and a key test need a live
  // user gesture; reading the startup entry does not write anything.
  desktop: (op,arg) => desktop(op,arg),
  desktopStatus: value => ipcRenderer.send('desktop-status',value),
  desktopEvents: fn => {ipcRenderer.on('desktop-event',(_,value) => fn(value))},
  // Auto-Away: settings for this connection, then idle seconds and screen
  // lock events, sent only while connected with an Auto-Away option on.
  idle: (op,arg) => ipcRenderer.invoke('idle',op,arg),
  idleEvents: fn => {ipcRenderer.on('idle-event',(_,value) => fn(value))},
  openExternal: href => confirmedLink(href) ? ipcRenderer.invoke('open-external',href) : Promise.resolve('Select Open in browser to open the link.'),
  // Wave 026 seams (main answers {error:'Unavailable'} or an empty state
  // until each feature lands).
  invite: (op,arg) => invite(op,arg),
  protocol: (op,arg) => protocol(op,arg),
  icon: (op,arg) => icon(op,arg),
  branding: (op,arg) => branding(op,arg),
  streamer: (op,arg) => streamer(op,arg),
  streamerEvents: fn => events('streamer-event',fn),
  hotkeys: (op,arg) => hotkeys(op,arg),
  hotkeyEvents: fn => events('hotkey',fn),
  streamAudio: (op,arg) => streamAudio(op,arg),
  streamAudioEvents: fn => { if (typeof fn==='function') { events('stream-audio-state',value => fn('state',value)); events('stream-pcm',value => fn('pcm',value)); events('stream-audio-apps',value => fn('apps',value)); events('stream-audio-levels',value => fn('levels',value)) } },
  soundboard: (op,arg) => soundboard(op,arg),
  deck: (op,arg) => deck(op,arg),
  deckEvents: fn => events('deck-event',fn),
  clips: (op,arg) => clips(op,arg),
  clipEars: (op,arg) => clipEars(op,arg),
  clipEarsEvents: fn => events('clip-ears-event',fn),
  mediaLibrary: (op,arg) => mediaLibrary(op,arg),
  media: (op,arg) => media(op,arg),
  mediaEvents: fn => events('media:library-changed',() => fn('library-changed')),
  editor: (op,arg) => editorWindow(op,arg),
  serverClips: (op,arg) => serverClips(op,arg),
  ai: (op,arg) => ai(op,arg),
  pins: (op,arg) => pins(op,arg),
  paste: (op,arg) => paste(op,arg),
  popouts: (op,arg) => popouts(op,arg),
  popoutsEvents: fn => events('popouts-event',fn),
  pinsEvents: fn => events('pins-event',fn),
  notify: (op,arg) => notify(op,arg),
  notifyEvents: fn => events('notify-event',fn),
  aiEvents: fn => events('ai-event',fn),
  subscribe: fn => {
    const listener=(_,kind,value)=>{if(kind==='stream') fn(value)}
    ipcRenderer.on('update',listener)
    return ()=>{ipcRenderer.removeListener('update',listener)}
  },
  listen: fn => {ipcRenderer.on('update',(_,kind,value) => {if(kind!=='stream') fn(kind,value)})}
})
