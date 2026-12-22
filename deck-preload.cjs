// Preload for the deck window (deck-window.mjs): deck calls and their events,
// nothing else. No server, chat, files, settings or identity.
const {contextBridge, ipcRenderer, webUtils} = require('electron')
const page=process.isMainFrame && location.protocol==='file:' && location.pathname.endsWith('/ui/deck/deck.html')
// The files of the trusted OS drop being dispatched right now. The page never
// sees or supplies a path.
let dropped, released=-Infinity
if (page) {
  window.addEventListener('drop',e=>{
    if (!e.isTrusted || !e.dataTransfer) return
    const files=dropped=[...e.dataTransfer.files]
    setTimeout(()=>{if (dropped===files) dropped=undefined})
  },true)
  // A long drag outlives navigator.userActivation, so a trusted release or
  // drop also counts, for one edit within the next second.
  for (const type of ['pointerup','drop']) window.addEventListener(type,e=>{ if (e.isTrusted) released=performance.now() },true)
}
function liveClick() {
  const ok=navigator.userActivation.isActive || performance.now()-released<1000
  released=-Infinity
  return ok
}
function droppedPaths() {
  const files=dropped ?? [], paths=[]
  dropped=undefined
  for (const file of files) { try { const p=webUtils.getPathForFile(file); if (p) paths.push(p) } catch { /* not a native file */ } }
  return paths
}
const FREE=['state','press','level','window','read','conflict','recording']
const CLICK=['do','preview','open','import','art','drop','locate']
function deck(op,arg) {
  if (!FREE.includes(op) && !CLICK.includes(op)) return Promise.resolve({error:'Unavailable'})
  if ((CLICK.includes(op) || (op==='press' && arg?.action)) && !liveClick()) return Promise.resolve({error:'Select the button again to continue.'})
  // Letting go leaves the click for the edit that ends a drag.
  if (op==='press' && arg?.pad) arg={pad:arg.pad,down:arg.down,cut:arg.cut===true,live:arg.down===true && liveClick()}
  if (op==='drop' || (op==='art' && arg?.from==='drop')) {
    const paths=droppedPaths()
    if (!paths.length) return Promise.resolve({error:'Drop files saved on this computer.'})
    arg=op==='drop' ? {...arg,paths} : {...arg,path:paths[0]}
  }
  return ipcRenderer.invoke('deck-window',op,arg)
}
if (page) contextBridge.exposeInMainWorld('stage',{
  deck:(op,arg)=>deck(op,arg),
  deckEvents:fn=>{ if (typeof fn==='function') ipcRenderer.on('deck-event',(_,value)=>fn(value)) },
})
