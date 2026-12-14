import {app, BrowserWindow, dialog, ipcMain, session, shell} from 'electron'
import {ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Session} from './session.mjs'
import {StreamRefusedError} from './streams.mjs'
import {installCapturePolicy} from './capture-policy.mjs'
import {installDetached} from './detached.mjs'
import {installBrowserViewer} from './browser-viewer.mjs'
import {installChannelFiles} from './channel-files.mjs'
import {createIdentityStore} from './identity-store.mjs'
import {moderate} from './moderation.mjs'
import {administer} from './server-admin.mjs'
import {installAvatars} from './avatars.mjs'
import {offlineMessages} from './offline-messages.mjs'
import {installUpdater} from './updater.mjs'
import {installOverlay} from './overlay.mjs'
import {installTrayHotkeys} from './tray-hotkeys.mjs'
import {installIdle} from './idle.mjs'
import {installRecording} from './recording.mjs'
import {installSnapshot} from './snapshot.mjs'

const page = pathToFileURL(join(import.meta.dirname,'ui/index.html')).href
const identity=createIdentityStore()
let win, active, capture, detached, browserViewer, files, overlay, desktop, idle, avatars, recording, connecting=false, generation=0
function trusted(e) { return !!win && !win.isDestroyed() && e.sender===win.webContents && e.senderFrame===win.webContents.mainFrame && e.senderFrame?.url===page }
// A local recording ends with the call: channel change, disconnect or window close.
function resetMedia(reason='disconnect') {
  void recording?.stop(reason)
  capture?.reset()
  detached?.reset()
  browserViewer?.reset()
}
async function leave() {
  generation++
  const previous=active
  active=undefined
  // The overlay window and its global shortcut exist only while connected.
  overlay?.close()
  // Global hotkeys are registered only while connected.
  desktop?.sync()
  // Auto-Away polling and lock events run only while connected.
  idle?.stop()
  // Avatar images are kept for the session only.
  avatars?.reset()
  resetMedia()
  await Promise.all([files?.reset(),previous?.close()])
}
async function connect(options) {
  if (connecting || active) throw Error('Busy')
  connecting=true
  try {
    const attempt=generation, id=await identity.get()
    if (generation!==attempt || win.isDestroyed()) throw Error('Cancelled')
    let channel
    const s=new Session(id,options,(kind,value)=>{
      if (s!==active || win.isDestroyed() || win.webContents.getURL()!==page) return
      if (kind==='state') {
        if (channel && channel!==value.channel) resetMedia('channel')
        channel=value.channel
        value.fileScope=files.bind(s)
      }
      win.webContents.send('update',kind,value)
      if (kind==='ended') void leave()
    })
    active=s
    try { await s.start() } catch(e) { if (active===s) await leave(); throw e }
    if (active===s) { overlay.sync(); desktop.sync() }
  } finally { connecting=false }
}
const errors={513:'Nickname is taken.',519:'Identity not accepted.',781:'Incorrect channel password.',1028:'Incorrect server password.',2568:'Permission denied.'}
// A refused connection names its cause and wait; never retried automatically.
// Beta15 answers 3329 "flood prevention" without a wait after several quick
// connections from one address, and a refused attempt extends the block.
function refusal(err) {
  const wait=floodWaitMs(err)
  if (wait!==undefined) return `TeamSpeak is limiting requests from this client. Select Connect again in ${Math.max(1,Math.ceil(wait/1000))} s.`
  if (err?.code!==ErrorCode.ConnectFailedBanned) return
  const extra=String(err.extraMessage ?? '')
  if (/flood/i.test(extra)) return 'TeamSpeak is temporarily limiting connections from your network. Wait at least 30 seconds before selecting Connect again. Trying sooner can extend the wait.'
  // Beta15 temporary ban: "... Try again in 00:01:00" (hours:minutes:seconds).
  const clock=/try again in (\d{1,6}):(\d\d):(\d\d)/i.exec(extra)
  const seconds=clock ? (+clock[1]*60+ +clock[2])*60+ +clock[3] : Number(/retry in (\d{1,9}) seconds?/i.exec(extra)?.[1])
  if (!seconds) return 'This server has banned you. Ask its administrator for access.'
  const span=seconds<120 ? `${seconds} s` : seconds<7200 ? `${Math.ceil(seconds/60)} min` : `${Math.ceil(seconds/3600)} h`
  return `This server has banned you. The ban ends in about ${span}.`
}
ipcMain.handle('action',async(e,kind,arg)=>{
  if (!trusted(e)) return 'Unavailable'
  try {
    if (kind==='connect') await connect(arg)
    else if (kind==='disconnect') await leave()
    else if (kind==='moderation') return await moderate(active,arg)
    else if (kind==='serverAdmin') return await administer(active,arg)
    else if (kind==='inbox') return await offlineMessages(active,arg)
    else if (active) await active.action(kind,arg)
    else return 'Not connected.'
    return null
  } catch (err) {
    if (err.name==='InvalidAddressError') return 'Enter a hostname or IP with an optional port (1–65535).'
    // Anti-flood (524) on any other request names the server's wait.
    if (kind!=='connect' && floodWaitMs(err)!==undefined) return `TeamSpeak is limiting requests from this client. Try again in ${Math.max(1,Math.ceil(floodWaitMs(err)/1000))} s.`
    return errors[err.code] || (kind==='connect' && refusal(err)) || (err.message==='Identity locked' ? 'Your saved identity is locked. Open Identity to recover it.' : kind==='connect' ? 'Connection failed. Check server, password and nickname.' : 'Request failed. Check permissions and connection.')
  }
})
ipcMain.on('opus',(e,bytes)=>{ if (trusted(e)) { try {active?.send(bytes)} catch { /* dropped while disconnecting */ } } })
// Push-to-whisper: frames carry their targets and are revalidated against the
// live roster each time; start/stop bracket the hold.
ipcMain.on('whisper',(e,bytes,targets)=>{ if (trusted(e)) { try {active?.sendWhisper(bytes,targets)} catch { /* dropped while disconnecting */ } } })
ipcMain.handle('whisper',(e,op,targets)=>{
  if (!trusted(e)) return {error:'Unavailable'}
  if (!active?.live) return {error:'Not connected.'}
  try { return {value:active.whisper(op,targets)} }
  catch (err) { return {error:err.message==='No whisper targets' ? 'Nobody on your whisper list is available.' : 'Whisper failed. Check permissions and connection.'} }
})
// Chat links: only a canonical http(s) address without credentials, after the
// renderer's confirmation dialog. Handed to the OS browser; never loaded here.
let opened=0
ipcMain.handle('open-external',async(e,href)=>{
  if (!trusted(e)) return 'Unavailable'
  let url
  try { url=typeof href==='string' && href.length<=2048 && !/[\s\x00-\x1f\x7f]/.test(href) && new URL(href) } catch { /* refused below */ }
  if (!url || (url.protocol!=='https:' && url.protocol!=='http:') || url.username || url.password || !url.hostname || url.href!==href) return 'Only web links (http or https) can be opened.'
  if (Date.now()-opened<1000) return 'Opening the previous link. Try again in a moment.'
  opened=Date.now()
  try { await shell.openExternal(url.href) } catch { return 'Could not open your browser.' }
  return null
})
ipcMain.handle('stream',async(e,request)=>{
  if (!trusted(e) || !active?.live) return {error:'Stream session unavailable.'}
  try { return {value:await active.streams.invoke(request)} }
  catch (err) {
    const safe=['Viewer request declined','Offer exceeds TeamSpeak SDP limit','Stream peer left','Stream is not in your current channel']
    return {error:safe.includes(err.message) || err instanceof StreamRefusedError ? err.message : 'Stream request failed. Check channel permissions or try again.'}
  }
})
// A stopped window disconnects at once, then asks Reload or Quit. A hung window
// asks Wait, Reload or Quit and stays connected while you wait. Reload opens the
// start screen and never reconnects by itself. Repeated crashes offer Quit only.
let prompt, crashed=false, quitting=false
const failures=[]
app.on('before-quit',()=>{quitting=true})
const settle=()=>Promise.race([leave().catch(()=>{}),new Promise(r=>setTimeout(r,3000))])
async function recover(hung) {
  if (quitting || win.isDestroyed()) return
  if (prompt) {
    // A crash replaces an open hang prompt or follows the reload in progress;
    // the renderer we stopped for a hang Reload needs no prompt.
    if (!hung && !prompt.restarting) { crashed=true; if (prompt.hung) prompt.abort() }
    return
  }
  const current=prompt=new AbortController()
  current.hung=hung
  const stop=()=>current.abort()
  try {
    if (!hung) {
      await settle()
      const now=Date.now()
      while (failures.length && now-failures[0]>120000) failures.shift()
      failures.push(now)
    } else win.once('responsive',stop)
    if (win.isDestroyed() || quitting || current.signal.aborted) return
    const looping=!hung && failures.length>=3
    const buttons=hung ? ['Wait','Reload','Quit'] : looping ? ['Quit'] : ['Reload','Quit']
    const {response}=await dialog.showMessageBox(win,{type:hung?'warning':'error',title:'Soundstage',noLink:true,defaultId:0,cancelId:hung?0:buttons.length-1,signal:current.signal,buttons,
      message:hung ? 'Soundstage’s window is not responding.' : looping ? 'Soundstage’s window keeps stopping.' : 'Soundstage’s window stopped unexpectedly. Reload or Quit?',
      detail:hung ? 'Wait to give it more time. Reload or Quit disconnects you; after a reload nothing reconnects until you select Connect.'
        : looping ? 'It stopped 3 times in two minutes, so reloading is unavailable. You have been disconnected. Quit, then open Soundstage again when ready.'
        : 'You have been disconnected. After a reload nothing reconnects until you select Connect.'})
    if (win.isDestroyed() || quitting || current.signal.aborted) return
    const choice=buttons[response]
    if (choice==='Wait') return
    await settle()
    if (choice==='Quit') return app.quit()
    if (hung) {
      // Stopping the hung renderer is asynchronous: load only once it is gone.
      current.restarting=true
      let done
      const gone=new Promise(r=>{done=r;win.webContents.once('render-process-gone',r);setTimeout(r,3000)})
      win.webContents.forcefullyCrashRenderer()
      await gone
      win.webContents.off('render-process-gone',done)
    }
    await win.loadURL(page).catch(()=>{})
    current.restarting=false
  } finally {
    win.off('responsive',stop)
    prompt=undefined
    if (crashed) { crashed=false; if (!win.isDestroyed() && win.webContents.isCrashed()) void recover(false) }
  }
}
// Electron waits for entry-module evaluation before it emits ready.
app.commandLine.appendSwitch('no-proxy-server')
app.on('session-created', created => created.setSpellCheckerLanguages([]))
export const windowReady=app.whenReady().then(openWindow)
windowReady.catch(()=>app.exit(1))
async function openWindow() {
  session.defaultSession.setSpellCheckerLanguages([])
  if (process.platform==='linux') {
    const icon=app.isPackaged ? join(process.resourcesPath,'icon.png') : join(import.meta.dirname,'assets/icon.png')
    app.on('browser-window-created',(_,window)=>window.setIcon(icon))
  }
  win=new BrowserWindow({width:1210,height:780,minWidth:840,minHeight:570,autoHideMenuBar:true,backgroundColor:'#14161c',webPreferences:{preload:join(import.meta.dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  capture=installCapturePolicy({win,page,trusted,isLive:()=>!!active?.live})
  detached=installDetached({win,page})
  browserViewer=installBrowserViewer({win,trusted,isLive:()=>!!active?.live})
  files=installChannelFiles({win,trusted})
  identity.install({win,trusted,busy:()=>connecting || !!active})
  overlay=installOverlay({win,trusted,isLive:()=>!!active?.live,hotkeyChanged:()=>desktop?.sync()})
  // Tray, minimize to tray, global hotkeys, launch on login: all off by default.
  // Quit from the tray disconnects first, then quits.
  desktop=installTrayHotkeys({win,trusted,isLive:()=>!!active?.live,overlayHotkey:()=>overlay.hotkey(),quit:async()=>{await settle();app.quit()}})
  idle=installIdle({win,trusted,isLive:()=>!!active?.live})
  avatars=installAvatars({win,trusted,session:()=>active})
  recording=installRecording({win,trusted,session:()=>active})
  installSnapshot({win,trusted})
  // Updates never start by themselves. Installing while connected needs the
  // page's explicit "disconnect and install" choice; then this disconnects
  // cleanly (the page returns to the start screen) before the update starts.
  installUpdater({win,page,trusted,connected:()=>connecting || !!active,disconnect:async()=>{
    const was=connecting || !!active
    await settle()
    if (was && !win.isDestroyed() && win.webContents.getURL()===page) win.webContents.send('update','ended')
  }})
  for (const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) win.webContents.on(name,e=>e.preventDefault())
  win.webContents.on('did-start-navigation',()=>{identity.abort();void leave()})
  win.webContents.on('render-process-gone',(_,{reason})=>{
    identity.abort()
    void leave()
    if (reason!=='clean-exit') void recover(false)
  })
  win.on('unresponsive',()=>void recover(true))
  // Closing the main window removes the overlay first, so quitting still follows.
  // With Minimize to tray on, closing only hides the window and stays connected.
  win.on('close',e=>{if (desktop.intercept(e)) return;identity.abort();overlay.close();idle.stop();resetMedia('closed')})
  app.on('window-all-closed',()=>void leave().finally(()=>app.quit()))
  await win.loadURL(page)
}
