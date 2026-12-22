import {ipcMain} from 'electron'
import {release} from 'node:os'
import {extname} from 'node:path'

// Sound Deck hub: the one place where the deck's views, its store and the
// page that plays sound meet. It decides nothing about looks or storage.
//
//   app page  --'deck' (main.mjs seam)-->      ops below, plus APP_ONLY
//   deck window  --'deck-window'-->            ops below
//   hub --'deck-event'--> both                 {deck} {lib} {live} {window} {keys}
//   hub --'deck-event'--> app page             {ask:{req,kind,arg}}, answered with op 'answer'
//
// Presses always run in the app page, because the voice connection lives
// there. Gestures are checked in the preloads; everything else is checked here.
const APP_ONLY=new Set(['answer','live','migrate','delete'])
// Controls that are held down (ui/deck/controls.js).
// How long the page may take to report a release of its own.
const PAGE_MS=150
const HOLDS=new Set(['ptw','whisperSet'])
const STRIP=new Set(['stopAll','unmute','undeafen','back','joinVoice'])
const PICTURES=new Set(['.png','.jpg','.jpeg','.jfif','.webp','.gif','.svg'])
const SOUND=/^[0-9a-f]{16}$/, PAD=/^p[0-9a-f]{12}$/
const no={error:'Unavailable'}

export function installDeckHub({win,store,soundboard,art,deckWindow,hotkeys,recordPressed=()=>{},wayland=false}) {
  let live=null, seq=0, holding=false, holds=0
  const asks=new Map()
  const page=()=>!win.isDestroyed() && !win.webContents.isDestroyed() ? win.webContents : null
  // systemEdge: Windows 11 rounds and outlines the window itself.
  const systemEdge=process.platform==='win32' && Number(release().split('.')[2])>=22000
  const windowView=()=>({...deckWindow.state(),wayland,systemEdge})
  function broadcast(value) {
    page()?.send('deck-event',value)
    deckWindow.send(value)
  }
  // A question to the app page; it settles even if the page goes away.
  function ask(kind,arg,ms=15000) {
    const contents=page()
    if (!contents) return Promise.resolve(no)
    const req=++seq
    return new Promise(resolve=>{
      const timer=setTimeout(()=>answer(req,{error:'That took too long. Try again.'}),ms)
      asks.set(req,value=>{ clearTimeout(timer); resolve(value && typeof value==='object' ? value : no) })
      contents.send('deck-event',{ask:{req,kind,arg}})
    })
  }
  function answer(req,value) { const done=asks.get(req); asks.delete(req); done?.(value) }
  win.webContents.on('did-start-navigation',()=>{ live=null; for (const req of [...asks.keys()]) answer(req,no) })

  store.on(deck=>{ broadcast({deck}); hotkeys()?.sync(); deckWindow.sync() })
  soundboard.onchange(lib=>broadcast({lib}))

  async function press(arg,fromWindow) {
    if (typeof arg?.action==='string') return STRIP.has(arg.action) ? ask('strip',{action:arg.action}) : no
    if (!PAD.test(arg?.pad ?? '') || typeof arg.down!=='boolean') return no
    const target=store.find(arg.pad)
    if (!target) return {refused:'gone'}
    const popup=fromWindow && deckWindow.state().mode==='popup'
    if (popup && arg.down && target.sound && !deckWindow.pressing()) return {refused:'closing'}
    // The app page has no click of its own to start a recording with. live is
    // set by the deck window's preload, on a trusted press only.
    if (fromWindow && arg.down && arg.live===true && target.pad?.action==='recToggle') recordPressed()
    if (fromWindow && HOLDS.has(target.pad?.action ?? '')) { holding=arg.down; if (arg.down) holds++ }
    const {forward:needed,...result}=await ask('press',{pad:arg.pad,...target,down:arg.down,forced:arg.cut===true})
    // A picker or a password: that needs the app itself.
    if (needed) {
      if (fromWindow && deckWindow.state().mode==='popup') await deckWindow.to('closed',{giveBack:false})
      forward()
    }
    if (popup && arg.down && target.sound && result.value) deckWindow.played()
    return result
  }
  // Nothing is pressed in the deck window any more, whatever its page says.
  // Only the page knows which press ended, so it gets a moment to say that you
  // let go. Without its word the end counts as a cut: the room stays closed
  // until a pause (whisper.js). cut: another window took the focus.
  function windowReleased(cut=false) {
    if (!holding) return
    const mine=holds, end=()=>{ if (!holding || mine!==holds) return; holding=false; void ask('release',{forced:true}) }
    if (cut) end(); else setTimeout(end,PAGE_MS)
  }
  // hotkeys.mjs: a bound sound or square, or 'open' for the opening key.
  // A square removed while its key is held still gets its release.
  const held=new Map()
  function key(id,down,forced=false) {
    if (id==='open') return deckWindow.key(down,forced)
    const target=store.find(id) ?? (down ? null : held.get(id))
    if (down && target?.pad) held.set(id,target); else held.delete(id)
    if (target) void ask('press',{...target,down,forced,key:true})
  }
  // New files are decoded by the page first; one it can't play is withdrawn.
  async function added(cell,got) {
    if (got.error) return got
    const checked=got.value.added.length ? await ask('analyse',{sounds:got.value.added},30*60000) : {value:{ok:[],refused:[]}}
    if (checked.error) return checked
    const refused=[...got.value.refused,...checked.value.refused]
    // Files the library already has go on the deck too, in the order they came.
    const usable=new Set([...checked.value.ok,...(got.value.known ?? []).map(k=>k.id)]), sounds=(got.value.order ?? got.value.added).filter(id=>usable.has(id))
    if (!sounds.length) return {value:{added:[],refused,outOfSight:0}}
    const placed=await store.place(cell,sounds)
    return placed.error ? placed : {value:{...placed.value,refused}}
  }
  const cellOf=arg=>({tab:typeof arg?.tab==='string' ? arg.tab : null,
    ...(Number.isInteger(arg?.col) && Number.isInteger(arg?.row) && arg.col>=0 && arg.row>=0 ? {col:arg.col,row:arg.row} : {})})
  async function setArt(arg) {
    if (!SOUND.test(arg?.sound ?? '')) return no
    if (arg.from==='wave') return store.setArt(arg.sound,null)
    if (arg.from==='preset') return typeof arg.ref==='string' && /^[a-z]{1,24}$/.test(arg.ref) ? store.setArt(arg.sound,{kind:'preset',ref:arg.ref,fit:'whole'}) : no
    const got=await art.add(arg.from==='drop' ? {from:'drop',path:arg.path} : {from:'pick'})
    if (got.error || !got.value) return got
    const {ref,fit,animated,shortened}=got.value
    const saved=await store.setArt(arg.sound,{kind:'file',ref,fit,animated,shortened})
    void art.sweep(store.refs())
    return saved.error ? saved : {value:{shortened}}
  }
  async function edit(arg) {
    if (!arg || typeof arg!=='object' || typeof arg.op!=='string') return no
    const bind=arg.op==='key' ? arg.bind : arg.op==='popup' ? arg.key : null
    if (bind) {
      const taken=hotkeys()?.conflictOf(bind,arg.sound ? {sound:arg.sound} : arg.pad ? {pad:arg.pad} : {open:true})
      if (taken && !(taken.kind==='sound' && arg.take===true)) return {error:'That key is taken.',conflict:taken}
    }
    return store.edit(arg)
  }
  function forward() {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show(); win.focus()
  }
  async function run(op,arg,fromWindow) {
    switch (op) {
      case 'state': return {value:{deck:await store.state(),lib:await soundboard.lib(),live,window:windowView(),keys:hotkeys()?.keyStates() ?? null}}
      case 'do': return edit(arg)
      case 'press': return press(arg,fromWindow)
      case 'preview': return SOUND.test(arg?.sound ?? '') ? ask('preview',{sound:arg.sound}) : no
      case 'level': return ask('level',{channel:arg?.channel,mine:arg?.mine})
      case 'window': return deckWindow.to(arg?.to,arg)
      case 'open': {
        if (arg?.to!=='setup' && arg?.to!=='keybinds') return no
        if (deckWindow.state().mode==='popup') await deckWindow.to('closed',{giveBack:false})
        forward()
        return ask('open',{to:arg.to,sound:arg.sound,pad:arg.pad,cell:arg.cell,field:arg.field})
      }
      case 'import': return added(cellOf(arg),await soundboard.pick())
      case 'drop': {
        const paths=Array.isArray(arg?.paths) ? arg.paths.filter(p=>typeof p==='string') : []
        const pictures=paths.filter(p=>PICTURES.has(extname(p).toLowerCase())), sounds=paths.filter(p=>!pictures.includes(p))
        const out=sounds.length ? await added({...cellOf(arg),one:sounds.length===1},await soundboard.addPaths(sounds)) : {value:{added:[],refused:[],outOfSight:0}}
        return out.value ? {value:{...out.value,pictures:pictures.length}} : out
      }
      case 'art': return setArt(arg)
      case 'read': return typeof arg?.ref==='string' && /^[0-9a-f]{64}$/.test(arg.ref) ? art.read(arg.ref) : no
      case 'locate': {
        if (!SOUND.test(arg?.sound ?? '')) return no
        const got=await soundboard.locate(arg.sound)
        if (got.error || !got.value) return got
        // Another recording: one the page can't play leaves the sound missing.
        const checked=await ask('analyse',{sounds:[arg.sound]},30*60000), bad=checked.value?.refused[0]
        return checked.error ? checked : bad ? {error:bad.reason} : got
      }
      case 'conflict': return {value:hotkeys()?.conflictOf(arg?.bind,arg?.except) ?? null}
      case 'recording': hotkeys()?.recorder(fromWindow ? 'deck-window' : 'deck',arg?.on===true); return {value:true}
      case 'answer': answer(arg?.req,arg?.value); return {value:true}
      case 'live': live=arg && typeof arg==='object' ? arg : null; broadcast({live}); return {value:true}
      case 'migrate': return store.migrate({global:arg?.global===true,binds:arg?.binds && typeof arg.binds==='object' ? arg.binds : {}})
      case 'delete': {
        if (!SOUND.test(arg?.sound ?? '')) return no
        const r=await soundboard.remove(arg.sound)
        if (r.error) return r
        await store.forget(arg.sound)
        void art.sweep(store.refs())
        return {value:true}
      }
      default: return no
    }
  }
  const safely=async(op,arg,fromWindow)=>{
    try { return await run(op,arg,fromWindow) } catch (err) { console.error('Deck',op,err?.message); return {error:'Something went wrong. Try again.'} }
  }
  ipcMain.handle('deck-window',(e,op,arg)=>deckWindow.trusted(e) && !APP_ONLY.has(op) ? safely(op,arg,true) : no)
  return {
    handle:(_e,op,arg)=>safely(op,arg,false),
    ask, key,
    // hotkeys.mjs: a key was accepted, refused or stopped working.
    keysChanged:()=>broadcast({keys:hotkeys()?.keyStates() ?? null}),
    windowReleased,
    // deck-window.mjs reports a new mode, pin, theme or motion setting.
    // A recorder that was open in it is gone when it closes.
    windowChanged:()=>{ if (deckWindow.state().mode==='closed') hotkeys()?.recorder('deck-window',false); broadcast({window:windowView()}) },
  }
}
