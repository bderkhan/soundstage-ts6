import {app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, protocol, session, shell} from 'electron'
import {ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Session, HostMessageQuit, connectCause} from './session.mjs'
import {StreamRefusedError} from './streams.mjs'
import {installCapturePolicy} from './capture-policy.mjs'
import {installDetached, gatherItem} from './detached.mjs'
import {installBrowserViewer} from './browser-viewer.mjs'
import {installChannelFiles} from './channel-files.mjs'
import {createIdentityStore} from './identity-store.mjs'
import {moderate} from './moderation.mjs'
import {administer} from './server-admin.mjs'
import {installAvatars} from './avatars.mjs'
import {offlineMessages} from './offline-messages.mjs'
import {installUpdater, startUpdates, updaterShowing} from './updater.mjs'
import {installOverlay} from './overlay.mjs'
import {installTrayHotkeys} from './tray-hotkeys.mjs'
import {installIdle} from './idle.mjs'
import {installRecording} from './recording.mjs'
import {installSnapshot} from './snapshot.mjs'
import {installSounds} from './sounds.mjs'
// [lane-imports] Wave 026 lanes add their imports here, one line each:
// [lane-A] protocol.mjs  [lane-B] icons.mjs  [lane-C] server-branding.mjs
// [lane-E] streamer-mode.mjs  [lane-hotkeys] hotkeys.mjs
// [lane-stream-audio] stream-audio.mjs  [lane-soundboard] soundboard.mjs
// [lane-clips] clips.mjs  [lane-ai] ai-agents-store.mjs, ai-runtime.mjs
import {installSoundboard} from './soundboard.mjs' // [lane-soundboard]
import {installStreamAudio, stopStreamAudio} from './stream-audio.mjs' // [lane-stream-audio]
// [lane-hotkeys] Global hold keys: input hook worker (Windows/X11) or the
// Wayland GlobalShortcuts portal; started per connection by desktop.sync().
import {installHotkeys, waylandSession} from './hotkeys.mjs'
let hotkeys
import {createInvites} from './invites.mjs'
import {installProtocolHandler, requestInstanceLock} from './protocol-handler.mjs'
import {installIcons} from './icons.mjs'
import {installBranding} from './server-branding.mjs'
import {installStreamer} from './streamer.mjs'
import {installAiRuntime} from './ai-runtime.mjs'
let aiRuntime
// [lane-media] Media Studio: editor media I/O, server media + ssmedia://, admin clip sharing.
import {installMediaIO} from './media-io.mjs'
import {installMediaLibrary, MEDIA_SCHEME_PRIVILEGES} from './media-library.mjs'
import {installServerClipsAdmin} from './server-clips-admin.mjs'
let mediaIO, mediaLibrary
import {installClipEars} from './clip-ears.mjs' // [lane-clip-ears]
let clipEars // [lane-clip-ears]
import {installClips} from './clips.mjs' // [lane-clips]
import {installPins} from './pins.mjs' // [lane-pins] shared channel pins (Wave 030)
import {installPaste, sendChat} from './chat.mjs' // [lane-chat] send outcomes, pasted pictures (Wave 030)
let pins // [lane-pins]
let paste // [lane-chat]
let clips // [lane-clips]
import {installNotifications} from './notifications.mjs' // [lane-notify] optional desktop notifications
let notifications // [lane-notify]
// [lane-admin-auth] Saved server (and opt-in channel) passwords, encrypted,
// main process only; endpoints computed here, never taken from the page.
import {createServerPasswords} from './server-passwords.mjs'
import {endpoint} from './ui/endpoint.js'
const passwords=createServerPasswords()
let activeAddress=null
// [lane-join] A dropped session's accepted server password, so Browse /
// Rejoin muted works when it was typed or came with an invite. RAM only, for
// that same address, 15 minutes at most; gone on a connect, a close of the
// recovery card, or any other server. Never a privilege key or a room password.
let dropped=null, droppedTimer
function holdDropped(next=null) {
  clearTimeout(droppedTimer)
  dropped=next
  if (next) { droppedTimer=setTimeout(()=>{ dropped=null },15*60000); droppedTimer.unref?.() }
}
import {installEditorWindow} from './editor-window.mjs' // [lane-editor-window]
let editorWindow // [lane-editor-window]
// [lane-deck] Sound Deck: store, pictures, its window, and the hub between them.
import {installDeck} from './deck.mjs'
import {installDeckArt} from './deck-art.mjs'
import {installDeckWindow} from './deck-window.mjs'
import {installDeckHub} from './deck-hub.mjs'
let deckHub, deckWindow

// [lane-A] One Soundstage per profile (userData; set --user-data-dir or
// app.setPath('userData') before this module loads to run another). A second
// launch hands its argv to this one and quits without opening a window: a
// single strict ts3server:// / tsserver:// argument becomes a pending invite
// (never a connection by itself), anything else only focuses the window.
const invites=createInvites()
const primary=requestInstanceLock(app,{v:1})
// Started by the OS login entry in "Open in the background" mode.
const background=process.argv.includes('--background')
if (!primary) app.quit()
else app.on('second-instance',(_e,argv)=>{ invites.secondInstance(argv) })
// [lane-B] [lane-C] [lane-E] per-window and per-connection engines (openWindow).
let icons, branding, streamer

const page = pathToFileURL(join(import.meta.dirname,'ui/index.html')).href
const identity=createIdentityStore()
let win, active, capture, detached, browserViewer, files, overlay, desktop, idle, avatars, recording, connecting=false, generation=0
function trusted(e) { return !!win && !win.isDestroyed() && e.sender===win.webContents && e.senderFrame===win.webContents.mainFrame && e.senderFrame?.url===page }

// Wave 026 seams: one IPC channel per feature (preload.cjs namespaces of the
// same name). Until a lane calls provide(channel, handler) from its tagged
// block, the trusted page gets the empty state below for read operations
// and {error:'Unavailable'} for everything else; nothing is started, stored
// or fetched. Handlers receive (event, op, arg) from the trusted page only.
const SEAMS={
  invite:{state:{pending:null}},
  protocol:{status:{registered:false}},
  icon:{},
  branding:{state:{banner:null,button:null}},
  streamer:{state:{armed:false}},
  hotkeys:{status:{backend:'none',live:false}},
  'stream-audio':{},
  soundboard:{list:{clips:[]}},
  deck:{}, // [lane-deck]
  clips:{state:{armed:false}},
  'clip-ears':{state:{state:'off',reason:'',running:false,testing:false}},
  ai:{state:{agents:[],credentials:[]}},
  'media-library':{state:{connected:false,scanning:false,previews:0,locked:[],deleteDenied:[]}},
  media:{},
  'server-clips':{},
  editor:{state:{open:false}},
  pins:{},
  notify:{state:{supported:false}},
  paste:{},
  popouts:{state:{open:0,placement:false}}, // [lane-streams] Gather windows (detached.mjs)
}
const provided=new Map()
function provide(channel,handler) {
  if (!Object.hasOwn(SEAMS,channel) || typeof handler!=='function' || provided.has(channel)) throw Error(`No free seam for ${channel}`)
  provided.set(channel,handler)
}
for (const channel of Object.keys(SEAMS)) ipcMain.handle(channel,async(e,op,arg)=>{
  if (!trusted(e)) return {error:'Unavailable'}
  const handler=provided.get(channel)
  if (handler) return handler(e,op,arg)
  return typeof op==='string' && Object.hasOwn(SEAMS[channel],op) ? structuredClone(SEAMS[channel][op]) : {error:'Unavailable'}
})
// Called for every new window, the main window included, before it shows
// anything ([lane-E] Streamer Mode content protection adds its hook here).
const windowHooks=new Set()
app.on('browser-window-created',(_,window)=>{
  for (const hook of windowHooks) { try { hook(window) } catch { /* a hook never blocks a window */ } }
})
// A server message for the start screen: plain text on one line, capped.
const plain=(text,max)=>String(text ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,max)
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
  activeAddress=null
  // The overlay window and its global shortcut exist only while connected.
  overlay?.close()
  // Global hotkeys are registered only while connected.
  desktop?.sync()
  // Auto-Away polling and lock events run only while connected.
  idle?.stop()
  // Avatar images are kept for the session only.
  avatars?.reset()
  // [lane-leave] Wave 026 lanes end their per-connection work here
  // (AI companions dismissAll, hotkey worker stop, pending invite kept).
  stopStreamAudio() // [lane-stream-audio] audio helper/worker end with the call
  // [lane-hotkeys] Release every held key, stop the input worker / portal session.
  hotkeys?.leave()
  deckWindow?.sync() // [lane-deck] the hidden pop-up is kept ready only while connected
  // [lane-clips] Clip That uploads stop, fetched clips are forgotten, the
  // per-connection "posting paused" state resets (the RAM ring is the page's).
  clips?.reset()
  // [lane-clip-ears] Nothing is listened to once you leave (a running Test keeps its own mic).
  clipEars?.reset()
  // [lane-B] [lane-C] icon transfers and banner fetches stop; images forgotten.
  icons?.reset()
  branding?.reset()
  // [lane-notify] Message notifications of this connection close with it.
  notifications?.clear()
  paste?.reset() // [lane-chat] the previewed picture is forgotten, its upload stops
  // [lane-ai] Companions leave first (bounded 2.5 s), provider sockets close.
  await aiRuntime?.dismissAll('left')
  resetMedia()
  // [lane-media] Previews stop, ssmedia:// tokens die, passwords and refs are
  // forgotten and this session's media-cache folder is removed.
  await Promise.all([files?.reset(),mediaLibrary?.reset(),previous?.close()])
}
async function connect(options) {
  if (connecting || active) throw Error('Busy')
  connecting=true
  try {
    // The named identity (refused when it was deleted), or the default.
    const attempt=generation, id=await identity.get(options?.identityId)
    if (generation!==attempt || win.isDestroyed()) throw Error('Cancelled')
    // [lane-admin-auth] The page sends {address, nickname, password,
    // identityId, remember, useSaved, room, recover, privilegeKey}. An empty
    // password with useSaved uses the one saved for this endpoint; a typed
    // one is saved only after the server accepted it and only with remember.
    // Invites never set useSaved. The privilege key is used once, RAM only.
    const address=typeof options?.address==='string' ? options.address : ''
    const typed=typeof options?.password==='string' ? options.password : ''
    const saved=options?.useSaved===true && !typed && endpoint(address) ? await passwords.lookup(address).catch(()=>null) : null
    // [lane-join] The room to land in, by channel id only (a name may belong
    // to two rooms). No room password goes with it: a protected room lands you
    // in the server's default one (beta15), and the page moves you once it
    // has checked the room is still the one you saved.
    const room=typeof options?.room==='string' && /^[1-9]\d{0,19}$/.test(options.room) ? `/${options.room}` : undefined
    const held=options?.recover===true && dropped && dropped.key===endpoint(address) ? dropped.password : ''
    if (options?.recover!==true) holdDropped()
    const settings={address,nickname:options?.nickname,password:typed || held || saved?.password || '',defaultChannel:room,
      privilegeKey:typeof options?.privilegeKey==='string' && options?.recover!==true ? options.privilegeKey : undefined}
    if (generation!==attempt || win.isDestroyed()) throw Error('Cancelled')
    let channel
    const s=new Session(id,settings,(kind,value)=>{
      if (s!==active || win.isDestroyed() || win.webContents.getURL()!==page) return
      // [lane-join] Not after a ban: nothing rejoins then.
      if (kind==='ended' && value?.cause!=='ban') holdDropped({key:endpoint(address),password:s.secrets().serverPassword})
      if (kind==='state') {
        if (channel && channel!==value.channel) resetMedia('channel')
        channel=value.channel
        value.fileScope=files.bind(s)
      }
      // Promoted or demoted: refusals cached for this session start over.
      if (kind==='selfGroups') { invites.groupsChanged(s); mediaLibrary?.groupsChanged(s) }
      win.webContents.send('update',kind,value)
      // [lane-clip-ears] A friend's packet, already received and forwarded above.
      if (kind==='voice') { try { clipEars?.peer(s,value) } catch { /* never blocks voice */ } }
      // [lane-ai] Your Browse/deafen/Away changes stop a voice Local Assistant at once.
      if (kind==='state') { try { aiRuntime?.ownerState(s) } catch { /* never blocks the roster */ } }
      if (kind==='ended') void leave()
    })
    active=s
    activeAddress=address
    // [lane-connect] Wave 026 per-session hooks before start(): e.g. [lane-ai]
    // s.isOwnCompanion=id=>ai.companionIds(s).has(id). Secrets stay in the
    // session (s.secrets(), main only); never copy them to the renderer.
    // [lane-clip-ears] Hands-free Clip That hears your packet only after it was sent.
    if (clipEars) {
      const sent=s.send.bind(s)
      s.send=bytes=>{ const result=sent(bytes); try { clipEars.own(s,bytes) } catch { /* never blocks voice */ } return result }
    }
    pins?.bindSession(s) // [lane-pins]
    if (aiRuntime) {
      s.isOwnCompanion=id=>aiRuntime.companionIds(s).has(id)
      aiRuntime.bindSession(s)
      // Local Assistant Push-to-Ask hears the owner's own frames (kept only while held).
      const send=s.send.bind(s)
      s.send=bytes=>{ try { if (!s.txHold) aiRuntime.ownVoice(s,bytes) } catch { /* never blocks voice */ } return send(bytes) }
    }
    try { await s.start() } catch(e) {
      if (active===s) await leave()
      // Which password the server refused: the saved one is kept (the next
      // success with a typed one replaces it), never deleted by itself.
      if (e && typeof e==='object') { e.savedPassword=!typed && !held && !!saved?.password }
      throw e
    }
    if (active===s) {
      holdDropped()
      overlay.sync(); desktop.sync()
      if (options?.remember===true && typed) await passwords.remember(address,typed).catch(()=>{})
    }
  } finally { connecting=false }
}
// [lane-admin-auth] Join a channel. With {saved:true} and no typed password,
// a channel password saved for this server is tried; none saved answers
// {needPassword:true} without asking the server. A typed password is saved
// after the server accepted it, only with {remember:true}.
async function joinChannel(arg) {
  const s=active, id=typeof arg?.id==='string' && /^\d{1,20}$/.test(arg.id) ? arg.id : null
  if (!s?.live || !id) throw Error('Invalid request')
  const typed=typeof arg.password==='string' ? arg.password.slice(0,512) : ''
  const locked=!!s.client.view.channel(BigInt(id))?.hasPassword
  let password=typed, usedSaved=false
  if (!typed && locked && arg.saved===true) {
    password=await passwords.channelPassword(activeAddress,id).catch(()=>'')
    usedSaved=!!password
    if (!password) return {needPassword:true}
  }
  try { await s.action('join',{id,password}) }
  catch (err) {
    if (err?.code===781 && usedSaved) return {needPassword:true,refused:true}
    // [w031] Full room (777) / full room + subrooms (778): said with the
    // counts the server sent; {code} lets the page keep its own wording.
    if (err?.code===777 || err?.code===778) return {error:fullRoom(s,id,err.code),code:err.code}
    throw err
  }
  if (typed && arg.remember===true && active===s) {
    const name=s.client.view.channel(BigInt(id))?.name ?? ''
    await passwords.rememberChannel(activeAddress,id,name,typed).catch(()=>{})
  }
  return null
}
// "Ranked is full (5 of 5)." / "The Ranked family is full (10 of 10)." (SPEC
// w031 §4.1). Counts only when the server sent them; never guessed.
function fullRoom(s,id,code) {
  const ch=s.client.view.channel(BigInt(id)), name=String(ch?.name ?? 'That room').slice(0,64)
  if (code===777) {
    const n=[...s.client.view.clients.values()].filter(p=>p.channelID===ch?.id).length, max=ch?.maxClients
    return Number.isInteger(max) && max>=0 ? `${name} is full (${n} of ${max}).` : `${name} is full.`
  }
  const max=ch?.maxFamilyClients, n=ch?.totalFamilyClients
  return Number.isInteger(max) && max>=0 && Number.isInteger(n) ? `The ${name} family is full (${n} of ${max}).` : `${name} and its subrooms are full.`
}
const IDENTITY_GONE='The identity saved for this server was deleted. Choose another one for it, then join.'
const BUSY='Still closing the last connection. Try again in a moment.'
// 521 "too many clones": this identity is still on the server, almost always
// your own last session after a crash, kill or sleep; beta15 drops it ~20 s
// after it stopped answering (wave028 QA MEDIUM-3).
const errors={513:'Nickname is taken.',519:'Identity not accepted.',521:'Your last session on this server is still closing. Try again in about 20 seconds.',781:'Incorrect channel password.',1028:'Incorrect server password.',2568:'Permission denied.'}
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
    // keep: only an automatic reconnect's attempt is stopped, not the recovery.
    else if (kind==='disconnect') { if (arg?.keep!==true) holdDropped(); await leave() }
    // The recovery card closed: nothing of that session is kept.
    else if (kind==='forgetDropped') holdDropped()
    // [lane-admin-auth] Join a channel (saved channel password on request),
    // or join/leave voice while staying connected. Leaving voice ends local
    // recording, shares and pop-outs at once, as a channel change does.
    else if (kind==='join' && active) return await joinChannel(arg)
    else if (kind==='voice' && active) {
      if (arg?.on===false) resetMedia('voice')
      await active.action('voice',arg)
    }
    else if (kind==='moderation') return await moderate(active,arg)
    else if (kind==='serverAdmin') return await administer(active,arg)
    // [lane-chat] null or {error, delivery, code, waitMs}: says whether it may have gone out.
    else if (kind==='chat') return await sendChat(active,arg)
    else if (kind==='inbox') return await offlineMessages(active,arg)
    else if (active) await active.action(kind,arg)
    else return 'Not connected.'
    return null
  } catch (err) {
    // [lane-join] A rejoin after a drop also gets the cause as one word and
    // any named wait: its retry table must not read sentences.
    if (kind==='connect' && arg?.recover===true) return {error:requestError(err,kind),...connectCause(err)}
    return requestError(err,kind)
  }
})
function requestError(err,kind) {
    if (err.name==='InvalidAddressError') return 'Enter a hostname or IP with an optional port (1–65535).'
    // Host message mode 3: the server's own message, then it closed the connection.
    if (err instanceof HostMessageQuit) return `The server closed the connection with this message: ${plain(err.text,300) || '(no text)'}`
    // Anti-flood (524) on any other request names the server's wait.
    if (kind!=='connect' && floodWaitMs(err)!==undefined) return `TeamSpeak is limiting requests from this client. Try again in ${Math.max(1,Math.ceil(floodWaitMs(err)/1000))} s.`
    // [lane-admin-auth] A saved password the server refused stays saved
    // until a typed one succeeds (or you remove it).
    if (kind==='connect' && err?.code===1028 && err.savedPassword) return 'The saved password was refused. Enter the new one.'
    if (err?.message==='Not in voice') return 'Join voice to use this.'
    // [lane-audio] Unmuting while the private mic check runs (session.mjs txHold).
    if (err?.message==='Mic check') return 'End the private mic check first, then unmute.'
    // Request to speak (session.mjs talkRequest): its own plain refusals.
    if (kind==='talkRequest' && typeof err?.talk==='string') return err.talk
    // [w031] Plain words for show/hide room people and Channel Commander.
    if (kind==='roster' && typeof err?.roster==='string') return err.roster
    if (kind==='commander' && typeof err?.commander==='string') return err.commander
    // A connect while the last session is still closing (wave028 F1): never
    // reported as a network error. ui/servers.js BUSY has the same words.
    if (kind==='connect' && err?.message==='Busy') return BUSY
    return errors[err.code] || (kind==='connect' && refusal(err)) || (err.message==='Identity locked' ? 'Your saved identity is locked. Open Identity to recover it.' : err.message==='Identity missing' ? IDENTITY_GONE : kind==='connect' ? 'Connection failed. Check server, password and nickname.' : 'Request failed. Check permissions and connection.')
}
ipcMain.on('opus',(e,bytes)=>{ if (trusted(e)) { try {active?.send(bytes)} catch { /* dropped while disconnecting */ } } })
// Push-to-whisper: frames carry their targets and are revalidated against the
// live roster each time; start/stop bracket the hold.
ipcMain.on('whisper',(e,bytes,targets)=>{ if (trusted(e)) { try {active?.sendWhisper(bytes,targets)} catch { /* dropped while disconnecting */ } } })
ipcMain.handle('whisper',(e,op,targets)=>{
  if (!trusted(e)) return {error:'Unavailable'}
  if (!active?.live) return {error:'Not connected.'}
  try { return {value:active.whisper(op,targets)} }
  catch (err) { return {error:err.message==='No whisper targets' ? 'Nobody on your whisper list is available.' : err.message==='Not in voice' ? 'Join voice to whisper.' : err.message==='Mic check' ? 'End the private mic check to whisper.' : 'Whisper failed. Check permissions and connection.'} }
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
// The quit confirmation answered Quit (or found nothing live); OS session end.
let quitConfirmed=false, sessionEnding=false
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
// [lane-media] Privileged schemes must be registered before ready, in ONE
// call (a later call replaces the list): add future schemes to this array.
// ssmedia:// serves large server-media previews (HTTP Range, media-src only).
protocol.registerSchemesAsPrivileged([MEDIA_SCHEME_PRIVILEGES])
// [lane-A] A second instance opens nothing (it is quitting).
export const windowReady=primary ? app.whenReady().then(openWindow) : Promise.resolve()
windowReady.catch(()=>app.exit(1))
async function openWindow() {
  // Automatic updates come first (updater.mjs): the slate checks, downloads,
  // verifies and installs, then the new version starts and this process
  // quits; up to date, offline or slow simply opens Soundstage, and the slate
  // stays until the window below is drawn (installUpdater). From the sign-in
  // entry a staged update installs with no window; a link launch opens its
  // link and that update installs when you quit. Setup adds
  // --update-failed=<its exit code> when it had to leave this version as it was.
  const failed=process.argv.map(a=>/^--update-failed=(\d{1,5})$/.exec(a)).find(Boolean)
  if (await startUpdates({background,invite:process.argv.some(a=>/^(?:ts3server|tsserver):/i.test(a)),failed:failed ? +failed[1] : null}).catch(()=>false)) {
    app.exit(0)
    return
  }
  session.defaultSession.setSpellCheckerLanguages([])
  if (process.platform==='linux') {
    const icon=app.isPackaged ? join(process.resourcesPath,'icon.png') : join(import.meta.dirname,'assets/icon.png')
    app.on('browser-window-created',(_,window)=>window.setIcon(icon))
  }
  // Behavior › "Open in the background": only the login entry adds
  // --background. The window starts hidden; tray-hotkeys.mjs keeps it hidden
  // with the tray on, or shows it minimized. A manual launch always shows it.
  win=new BrowserWindow({width:1210,height:780,minWidth:840,minHeight:570,show:!background && !updaterShowing(),autoHideMenuBar:true,backgroundColor:'#14161c',webPreferences:{preload:join(import.meta.dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  // One close listener per feature: more than the ten Node expects.
  win.setMaxListeners(30)
  // Ctrl+W belongs to the page: it closes the Clip editor tab, else nothing
  // (qa-wave027 MEDIUM-1). This window's menu is Electron's default without
  // Window > Close (the item behind Ctrl+W; setIgnoreMenuShortcuts did not
  // stop it on Linux). Alt+F4, the window's × and File > Quit still close.
  win.setMenu(Menu.buildFromTemplate([{role:'fileMenu'},{role:'editMenu'},{role:'viewMenu'},{label:'Window',submenu:[{role:'minimize'},{role:'zoom'},{type:'separator'},{...gatherItem,click:()=>detached?.gather()}]}]))
  // [lane-E] A whole-screen share arms Streamer Mode before Chromium captures.
  capture=installCapturePolicy({win,page,trusted,isLive:()=>!!active?.live,streamer:()=>streamer})
  detached=installDetached({win,page})
  provide('popouts',detached.handle) // [lane-streams]
  browserViewer=installBrowserViewer({win,trusted,isLive:()=>!!active?.live})
  files=installChannelFiles({win,trusted})
  // [lane-pins] Shared pins: channel and server lists in channel Files, read and
  // changed only on the page's request; notices from other clients reload it.
  pins=installPins({win,session:()=>active,clipboard,nativeImage})
  provide('pins',pins.handle)
  // [lane-chat] A picture pasted into the composer: read here on that paste only.
  paste=installPaste({session:()=>active,clipboard,nativeImage})
  provide('paste',paste.handle)
  identity.install({win,trusted,busy:()=>connecting || !!active})
  // [lane-admin-auth] The page asks booleans only ({saved:true} per address)
  // and removes entries on a gesture; nothing is read before it asks.
  passwords.install({trusted})
  overlay=installOverlay({win,trusted,isLive:()=>!!active?.live,hotkeyChanged:()=>desktop?.sync(),streaming:()=>!!streamer?.armed})
  // Tray, close to tray, global hotkeys, startup entry, quit confirmation:
  // all off by default (Settings › Behavior). Quit from the tray disconnects
  // first, then quits. launch: what this process was started with, for the
  // page's one-time "Connect to a server" (skipped for an invite link).
  desktop=installTrayHotkeys({win,trusted,isLive:()=>!!active?.live,overlayHotkey:()=>overlay.hotkey(),quit:async()=>{await settle();app.quit()},
    launch:{background,invite:process.argv.some(a=>/^(?:ts3server|tsserver):/i.test(a))}})
  idle=installIdle({win,trusted,isLive:()=>!!active?.live})
  avatars=installAvatars({win,trusted,session:()=>active})
  recording=installRecording({win,trusted,session:()=>active})
  installSnapshot({win,trusted})
  // Custom notification sounds (Settings > Notifications & Chat).
  installSounds({win,trusted})
  // [lane-install] Wave 026 lanes install here and answer their seam, one
  // block each, e.g. provide('invite',installProtocol({win,trusted,session:()=>active}).handle)
  // or windowHooks.add(window=>streamer.protect(window)). Off by default:
  // nothing may start a process, open a window, write a file or reach the
  // network on a fresh profile.
  // [lane-soundboard] Local clip library in <userData>/soundboard/ (created on the first import only).
  const soundboard=installSoundboard({win,userData:app.getPath('userData')})
  provide('soundboard',soundboard.handle) // [lane-soundboard]
  // [lane-stream-audio] Per-app stream audio: nothing starts until a share
  // picker asks for app sound; capture-policy owns each grant's lifetime.
  capture.audio=installStreamAudio({win,isLive:()=>!!active?.live,picker:id=>capture.picker(id)})
  provide('stream-audio',capture.audio.handle)
  // [lane-hotkeys] Off until the page enables global keys and you connect;
  // on Wayland it also carries the tray's Mute/Deafen/Away shortcuts.
  // [lane-deck] No deck file, window or key hook until the deck is used.
  const deckStore=installDeck({userData:app.getPath('userData'),soundboard})
  hotkeys=installHotkeys({win,onStatus:()=>deckHub?.keysChanged(),isLive:()=>!!active?.live,desktop,overlayHotkey:()=>overlay.hotkey(),
    deck:{keys:()=>deckStore.keys(),press:(id,down,forced)=>deckHub?.key(id,down,forced),find:id=>deckStore.find(id)},
    onPress:action=>{ if (action==='aiToggle') void aiRuntime?.toggleAll(); else if (action==='recToggle') recording?.pressed() }}) // [lane-ai] "Pause/Play my AI agents"
  provide('hotkeys',hotkeys.handle)
  const deckArt=installDeckArt({win,userData:app.getPath('userData'),remake:arg=>deckHub.ask('remake',arg,60000)})
  deckWindow=installDeckWindow({win,userData:app.getPath('userData'),deck:deckStore,isLive:()=>!!active?.live,onChange:()=>deckHub?.windowChanged(),onRelease:cut=>deckHub?.windowReleased(cut)})
  deckHub=installDeckHub({win,store:deckStore,soundboard,art:deckArt,deckWindow,hotkeys:()=>hotkeys,recordPressed:()=>recording?.pressed(),wayland:waylandSession()})
  provide('deck',deckHub.handle)
  win.on('closed',()=>deckWindow.close())
  const userData=app.getPath('userData')
  // [lane-E] Streamer-Safe Mode: content protection on every window (the
  // ones open now and each new one) while armed; streamer.json only once
  // a setting changes.
  streamer=installStreamer({win,userData})
  windowHooks.add(window=>streamer.protect(window))
  provide('streamer',streamer.handle)
  // [lane-notify] Desktop notifications (off until Settings turns them on).
  // Streamer Mode turning on, or hiding more, clears every message preview
  // already on screen: the overlay's and these (the page clears its own).
  notifications=installNotifications({win,isLive:()=>!!active?.live,streamer:()=>streamer})
  provide('notify',notifications.handle)
  streamer.onchange(v=>{ if(v.armed){ overlay.clearToasts(); notifications.clear() } })
  // [lane-A] Invites (copies run here, secrets never reach the page), the
  // pending invite from a link, and opt-in ts3server:// registration.
  invites.install({win,page,session:()=>active,streamer,leave,connect:options=>connect(options),
    describe:err=>err?.name==='InvalidAddressError' ? 'Enter a hostname or IP with an optional port (1–65535).'
      : err instanceof HostMessageQuit ? `The server closed the connection with this message: ${plain(err.text,300) || '(no text)'}`
      : err?.message==='Busy' ? BUSY
      : errors[err?.code] || refusal(err) || (err?.message==='Identity locked' ? 'Your saved identity is locked. Open Identity to recover it.' : err?.message==='Identity missing' ? IDENTITY_GONE : 'Connection failed. Check server, password and nickname.')})
  provide('invite',invites.handle)
  provide('protocol',installProtocolHandler({app,userData}).handle)
  // A link the app was started with, once the page can show it.
  win.webContents.once('did-finish-load',()=>invites.offerArgv(process.argv))
  app.on('before-quit',e=>invites.beforeQuit(e,app))
  // [lane-B] TeamSpeak icons over file transfer (view-referenced ids only).
  icons=installIcons({win,session:()=>active,userData})
  provide('icon',icons.handle)
  // [lane-C] Host banner / button images: Ask per server, SSRF-guarded.
  branding=installBranding({win,page,session:()=>active,userData,streamer})
  provide('branding',branding.handle)
  // [lane-ai] BYOK AI agents: store loads on the first 'ai' op, the audio
  // engine window opens only for a voice summon.
  aiRuntime=installAiRuntime({win,page,trusted,session:()=>active})
  provide('ai',aiRuntime.handle)
  // [lane-media] Media Studio seams. Nothing runs until the page asks: no
  // listing, download, file or dialog on a fresh profile. The media cache of
  // any earlier run is swept now and again at quit; leave() removes the
  // session's part.
  mediaIO=installMediaIO({win,trusted,userData})
  provide('media',mediaIO.handle)
  mediaLibrary=installMediaLibrary({win,trusted,session:()=>active,userData})
  provide('media-library',mediaLibrary.handle)
  app.on('will-quit',()=>mediaLibrary.sweep())
  provide('server-clips',installServerClipsAdmin({trusted,session:()=>active,userData}).handle)
  // [lane-clip-ears] Hands-free "clip that" and Mark big moments: the Clip Ears
  // utility process exists only while the page turns them on (or runs Test it).
  clipEars=installClipEars({win,trusted,session:()=>active})
  provide('clip-ears',clipEars.handle)
  // [lane-ai] AI group mode: "<name>, stop" (and hybrid "hey <name>") spotted locally.
  aiRuntime.useEars(clipEars.ai)
  // [lane-clips] Clip That: the replay buffer stays in the page's memory;
  // main writes only a saved clip (and clips.json once a choice is made).
  clips=installClips({win,trusted,session:()=>active,userData,mediaIO})
  provide('clips',clips.handle)
  // [lane-editor-window] The Clip Editor opens in its own window (its own
  // media-io instance); nothing is created until the page asks. Closing the
  // main window closes it too, so quitting still follows.
  editorWindow=installEditorWindow({main:()=>win,mainIO:()=>mediaIO,library:()=>mediaLibrary,userData})
  provide('editor',editorWindow.handle)
  win.on('closed',()=>editorWindow.close())
  // Updates are automatic unless changed (updater.mjs); this also closes the
  // update slate. Nothing restarts while connected. Installing while connected needs the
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
  // With close = tray, closing only hides the window and stays connected.
  // Otherwise, while connected and "Ask before quitting during a call" is on,
  // the page lists what is live (no answer within 1.5 s quits) and asks.
  // Never for the tray's Quit, the updater, the crash prompt or the OS
  // ending the session: those set quitting/sessionEnding first.
  for (const name of ['query-session-end','session-end']) win.on(name,()=>{sessionEnding=true})
  win.on('close',e=>{
    if (desktop.intercept(e)) return
    if (!quitConfirmed && !quitting && !sessionEnding && !prompt && (active || connecting) && desktop.askBeforeQuit()
      && !win.webContents.isCrashed() && win.webContents.getURL()===page) {
      e.preventDefault()
      void desktop.askQuit().then(ok=>{ if (ok && !win.isDestroyed()) { quitConfirmed=true; win.close() } })
      return
    }
    identity.abort();overlay.close();idle.stop();resetMedia('closed')
  })
  app.on('window-all-closed',()=>void leave().finally(()=>app.quit()))
  await win.loadURL(page)
}
