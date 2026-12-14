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
  browserViewer: (op,id,slot,kind,data) => ipcRenderer.invoke('browser-viewer',op,id,slot,kind,data),
  stream: request => ipcRenderer.invoke('stream',request),
  openExternal: href => confirmedLink(href) ? ipcRenderer.invoke('open-external',href) : Promise.resolve('Select Open in browser to open the link.'),
  subscribe: fn => {
    const listener=(_,kind,value)=>{if(kind==='stream') fn(value)}
    ipcRenderer.on('update',listener)
    return ()=>{ipcRenderer.removeListener('update',listener)}
  },
  listen: fn => {ipcRenderer.on('update',(_,kind,value) => {if(kind!=='stream') fn(kind,value)})}
})
