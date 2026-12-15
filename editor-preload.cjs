// Preload for the standalone Soundstage Editor window (editor-window.mjs).
// Least privilege: the editor page gets local media (opaque handles, the
// clips folder listing, exports, projects), its window controls and their
// events. Nothing here reaches a server, the call, settings or identities.
const {contextBridge, ipcRenderer, webUtils} = require('electron')
const page=process.isMainFrame && location.protocol==='file:' && location.pathname.endsWith('/ui/editor/index.html')
// Native drop handoff: only the files of the trusted OS drop being
// dispatched right now (up to 32). The page never sees or supplies a path.
const DROP_MAX=32
let dropped
if (page) window.addEventListener('drop',e=>{
  if (!e.isTrusted || !e.dataTransfer) return
  const files=dropped=[...e.dataTransfer.files]
  setTimeout(()=>{if (dropped===files) dropped=undefined})
},true)
function droppedPaths() {
  const files=dropped
  dropped=undefined
  if (!files?.length) return {error:'Drop files onto the editor.'}
  if (files.length>DROP_MAX) return {error:`Drop at most ${DROP_MAX} files at a time.`}
  const paths=[]
  for (const file of files) { try { const p=webUtils.getPathForFile(file); if (p) paths.push(p) } catch { /* not a native file */ } }
  return paths.length ? {paths} : {error:'Drop files saved on this computer.'}
}
const GESTURE='Select the button again to continue.'
function gated(channel,ops,gesture) {
  return (op,arg)=>{
    if (typeof op!=='string' || !ops.includes(op)) return Promise.resolve({error:'Unavailable'})
    if (gesture.includes(op) && !navigator.userActivation.isActive) return Promise.resolve({error:GESTURE})
    return ipcRenderer.invoke(channel,op,arg)
  }
}
// Opening files, choosing where to export, deleting a project and showing a
// file in the OS file manager need a live user gesture.
const mediaOps=gated('editor-media',['open','stat','read','release','library.list','library.watch','library.unwatch','library.reveal',
  'export.begin','export.write','export.commit','export.abort','project.list','project.load','project.save','project.delete'],
  ['open','export.begin','project.delete','library.reveal'])
function media(op,arg) {
  if (op!=='drop') return mediaOps(op,arg)
  const {paths,error}=droppedPaths()
  return error ? Promise.resolve({error}) : ipcRenderer.invoke('editor-media','drop',paths)
}
const editor=gated('editor-window',['ready','state','focus-main','close'],[])
const events=(channel,fn)=>{ if (typeof fn==='function') ipcRenderer.on(channel,(_,...values)=>fn(...values)) }
if (page) contextBridge.exposeInMainWorld('stage',{
  media:(op,arg)=>media(op,arg),
  editor:(op,arg)=>editor(op,arg),
  // 'library-changed' when a file appears in, leaves or changes in the clips folder.
  mediaEvents:fn=>events('media:library-changed',()=>fn('library-changed')),
  // ('open', {handleId,name,size,kind} | {error,name}) and ('feed', {kind, value}).
  editorEvents:fn=>events('editor:event',fn),
})
