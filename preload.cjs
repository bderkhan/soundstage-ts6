const {contextBridge, ipcRenderer, webUtils} = require('electron')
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
// Link handoff: only the address shown in the open confirmation dialog when
// the user (a trusted click or key press) activated its Open button.
let confirmed
if (main) window.addEventListener('click',e=>{
  if (!e.isTrusted || e.target?.id!=='linkOpen' || !document.getElementById('linkConfirm')?.open) return
  confirmed={href:document.getElementById('linkHref')?.textContent,at:performance.now()}
},true)
// Updates: the page names an operation only, never an address or a path.
// Manual actions need a live user gesture; the quiet startup check runs only
// when this device opted in (soundstage.updater.v1, off by default).
function autoCheck() {
  try { return JSON.parse(localStorage.getItem('soundstage.updater.v1') ?? 'null')?.autoCheck===true } catch { return false }
}
function updater(op,disconnect) {
  if (['check','download','install','reveal'].includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
  if (op==='check-startup' && !autoCheck()) return Promise.resolve({error:'Startup checks are off.'})
  if (!['state','check','check-startup','download','cancel','install','reveal'].includes(op)) return Promise.resolve({error:'Unavailable'})
  return ipcRenderer.invoke('updater',op,op==='install' ? {disconnect:disconnect===true} : undefined)
}
// Local recording: the Save dialog opens only from a live user gesture; chunks
// and stop go to main, which writes only behind a confirmed recording flag.
function recording(op,arg) {
  if (op==='start' && !navigator.userActivation.isActive) return Promise.resolve({error:'Select Record again to continue.'})
  if (!['start','chunk','stop','discard'].includes(op)) return Promise.resolve({error:'Unavailable'})
  return ipcRenderer.invoke('recording',op,arg)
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
  files: (op,scope,ref,password) => {
    if (op==='drop') {
      const {path,error}=droppedPath()
      return error ? Promise.resolve({error}) : ipcRenderer.invoke('channel-files','drop',scope,path)
    }
    if ((op==='upload' || op==='download') && !navigator.userActivation.isActive) return Promise.resolve({error:'Select a file action to continue.'})
    return ipcRenderer.invoke('channel-files',op,scope,ref,password)
  },
  // Metadata only. File dialogs and identity replacement need a live user gesture.
  identity: (op,arg) => {
    if (['export','import','import-confirm','reset'].includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:'Select the button again to continue.'})
    return ipcRenderer.invoke('identity',op,arg)
  },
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
  updater: (op,disconnect) => updater(op,disconnect),
  updates: fn => { ipcRenderer.on('updater',(_,view) => fn(view)) },
  // Desktop overlay: settings, then roster/toast pushes that main forwards
  // (validated) to the overlay window while it is open.
  overlay: (op,arg) => ipcRenderer.invoke('overlay',op,arg),
  overlayFeed: (kind,value) => ipcRenderer.send('overlay-feed',kind,value),
  overlayEvents: fn => {ipcRenderer.on('overlay-event',(_,value) => fn(value))},
  // Tray, minimize to tray, global hotkeys and launch on login. Changing the
  // OS startup entry needs a live user gesture.
  desktop: (op,arg) => op==='login' && !navigator.userActivation.isActive ? Promise.resolve({error:'Select the setting again to continue.'}) : ipcRenderer.invoke('desktop',op,arg),
  desktopStatus: value => ipcRenderer.send('desktop-status',value),
  desktopEvents: fn => {ipcRenderer.on('desktop-event',(_,value) => fn(value))},
  // Auto-Away: settings for this connection, then idle seconds and screen
  // lock events, sent only while connected with an Auto-Away option on.
  idle: (op,arg) => ipcRenderer.invoke('idle',op,arg),
  idleEvents: fn => {ipcRenderer.on('idle-event',(_,value) => fn(value))},
  openExternal: href => confirmedLink(href) ? ipcRenderer.invoke('open-external',href) : Promise.resolve('Select Open in browser to open the link.'),
  subscribe: fn => {
    const listener=(_,kind,value)=>{if(kind==='stream') fn(value)}
    ipcRenderer.on('update',listener)
    return ()=>{ipcRenderer.removeListener('update',listener)}
  },
  listen: fn => {ipcRenderer.on('update',(_,kind,value) => {if(kind!=='stream') fn(kind,value)})}
})
