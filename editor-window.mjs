// The Clip Editor in its own window ("Soundstage Editor"), the way iMovie is
// its own app: the main window's voice, chat, streams and top bar are never
// covered, made inert or navigated. Created on the first open, focused and
// raised on every later open; one at a time.
//
//   main window page  --'editor' (main.mjs seam)-->  open / state / feed
//   editor page       --'editor-window'-->           ready / state / focus-main / close
//   editor page       --'editor-media'-->            its own media-io instance
//   main -> editor    'editor:event' ('open', {handleId,name,size,kind})
//                                    ('feed', {kind:'live'|'tally'|'output', value})
//
// The page is sandboxed with context isolation and its own minimal preload
// (editor-preload.cjs: media, editor and their events only) and the same
// strict CSP as the app (ui/editor/index.html). Hand-offs never carry a path
// to a page: main resolves the main window's handle (Clip That, chat card,
// Open) or copies a channel file's preview (Media A "Edit a copy") and
// registers it in the editor's own media-io, whose handles, exports and
// folder watch end with this window. Closing it never touches the call.
import {BrowserWindow, ipcMain} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {installMediaIO} from './media-io.mjs'
import {FileNotice} from './channel-files.mjs'

export const EDITOR_PAGE=pathToFileURL(join(import.meta.dirname,'ui/editor/index.html')).href
const FEED_KINDS=new Set(['live','tally','output'])
const FEED_MAX=4096
const CONTROL=/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu
const cleanName=v=>typeof v==='string' ? v.replace(CONTROL,'').trim().slice(0,255) : ''

export function installEditorWindow({main,mainIO,library,userData}) {
  let ed=null, io=null, ready=false, queue=[], lastFeed=new Map(), crashes=0
  const alive=()=>!!ed && !ed.isDestroyed()
  const trusted=e=>alive() && e.sender===ed.webContents && e.senderFrame===ed.webContents.mainFrame && e.senderFrame?.url===EDITOR_PAGE
  const activity={opened:0,handoffs:0,closed:0}

  function send(kind,value) {
    if (!alive()) return
    if (!ready) { queue.push([kind,value]); return }
    ed.webContents.send('editor:event',kind,value)
  }
  function create() {
    ed=new BrowserWindow({title:'Soundstage Editor',width:1280,height:800,minWidth:960,minHeight:600,show:false,autoHideMenuBar:true,backgroundColor:'#14161c',
      webPreferences:{preload:join(import.meta.dirname,'editor-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,spellcheck:false,backgroundThrottling:false}})
    const win=ed
    io=installMediaIO({win,trusted,userData})
    activity.opened++
    for (const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) win.webContents.on(name,e=>e.preventDefault())
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    win.webContents.on('did-start-navigation',()=>{ ready=false })
    // A crashed editor page reloads once (the edit is autosaved); twice closes it.
    win.webContents.on('render-process-gone',(_e,{reason})=>{
      if (reason==='clean-exit' || win.isDestroyed()) return
      if (++crashes>1) win.destroy(); else void win.loadURL(EDITOR_PAGE).catch(()=>{})
    })
    win.once('ready-to-show',()=>{ if (!win.isDestroyed()) win.show() })
    win.on('closed',()=>{ if (ed===win) { ed=null; io=null; ready=false; queue=[]; crashes=0; activity.closed++ } })
    void win.loadURL(EDITOR_PAGE).catch(()=>{})
    // Live state the main window last sent (rack mirror, channel bug).
    for (const [kind,value] of lastFeed) send('feed',{kind,value})
  }
  function raise() {
    if (!alive()) return create()
    if (ed.isMinimized()) ed.restore()
    ed.show()
    ed.focus()
  }
  // A handle made in the main window's media-io, re-registered here.
  async function adopt(arg) {
    const from=mainIO()?.describe(arg.handleId)
    if (!from) return {error:'Open the file again.'}
    const h=from.memory ? io.registerMemory(from.memory,{name:from.name,kind:from.kind}) : await io.register(from.path,{kind:from.kind==='clip' ? 'clip' : 'file'})
    return {handleId:h.handle,name:cleanName(arg.name) || h.name,size:h.size,kind:h.kind==='file' ? 'file' : 'clip'}
  }
  // Media A "Edit a copy": the channel file's preview, copied into memory.
  async function copyChannelFile(arg) {
    if (typeof arg.ref!=='string') return {error:'Open the file again.'}
    const bytes=await library()?.copy(arg.ref)
    if (!bytes) return {error:'Open the file again.'}
    const h=io.registerMemory(bytes,{name:cleanName(arg.name) || 'Channel file'})
    return {handleId:h.handle,name:h.name,size:h.size,kind:'clip'}
  }
  async function open(arg) {
    raise()
    let handoff=null
    try {
      if (arg && typeof arg==='object' && typeof arg.handleId==='string') handoff=await adopt(arg)
      else if (arg && typeof arg==='object' && arg.channelFile && typeof arg.channelFile==='object') handoff=await copyChannelFile(arg.channelFile)
    } catch (err) { handoff={error:err instanceof FileNotice ? err.message : 'Couldn’t open that file in the editor.'} }
    if (handoff?.error) { send('open',{error:handoff.error,name:cleanName(arg?.name ?? arg?.channelFile?.name)}); return {opened:true,error:handoff.error} }
    if (handoff) { activity.handoffs++; send('open',handoff) }
    return {opened:true}
  }
  // Small, plain, JSON-only values (no functions, no paths are ever asked for).
  function feed(arg) {
    if (!arg || typeof arg!=='object' || !FEED_KINDS.has(arg.kind)) return {error:'Unavailable'}
    let text
    try { text=JSON.stringify(arg.value ?? null) } catch { return {error:'Unavailable'} }
    if (text.length>FEED_MAX) return {error:'Unavailable'}
    const value=JSON.parse(text)
    lastFeed.set(arg.kind,value)
    send('feed',{kind:arg.kind,value})
    return {}
  }

  // From the editor page.
  ipcMain.handle('editor-media',async(e,op,arg)=>io && trusted(e) ? io.handle(e,op,arg) : {error:'Unavailable'})
  ipcMain.handle('editor-window',async(e,op)=>{
    if (!trusted(e)) return {error:'Unavailable'}
    switch (op) {
      case 'ready': {
        ready=true
        const pending=queue; queue=[]
        for (const [kind,value] of pending) ed.webContents.send('editor:event',kind,value)
        return {}
      }
      case 'state': return {feed:Object.fromEntries(lastFeed)}
      case 'focus-main': { const w=main(); if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus() } return {} }
      case 'close': ed.close(); return {}
      default: return {error:'Unavailable'}
    }
  })
  // From the main window page (main.mjs checks it is the trusted app page).
  async function handle(_e,op,arg) {
    switch (op) {
      case 'state': return {open:alive()}
      case 'open': return await open(arg)
      case 'feed': return feed(arg)
      default: return {error:'Unavailable'}
    }
  }
  // The main window is going away: the editor goes with it (its .part files
  // and handles are cleaned up by its media-io), so the app can quit.
  function close() { if (alive()) ed.close() }
  return {handle,close,get window(){ return alive() ? ed : null },activity:()=>({...activity,open:alive(),io:io?.activity() ?? null})}
}
