// The deck window: the pop-up over a game, or the pop-out on another screen.
// One at a time, created on first use. The pop-up is kept ready, hidden, only
// while connected with an opening key set.
//
// The pop-up takes the keyboard and mouse from the game, because a game with
// mouse-look would get the click otherwise. Going away gives them back:
// take() and giveBack() are the only places that differ per system.
//
// The window's size always comes from the deck's grid (fit). Dragging an edge
// changes the grid, and letting go settles on whole squares.
import {app, BaseWindow, BrowserWindow, screen, systemPreferences} from 'electron'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {comeForward} from './hotkeys.mjs'
import {clamp, createPlacement, findDisplay, matching, writePlaces} from './popout-placement.mjs'

export const DECK_PAGE=pathToFileURL(join(import.meta.dirname,'ui/deck/deck.html')).href
// Design's contract, section 2, in CSS px (Electron's window px).
const BAR=44, PAD=12, SPARE=8, KEY=96, SMALL=72, FLOOR=56, MIN={cols:3,rows:2}
// QUIET: a normal double-click stays out of the game. HOLD: held longer, the
// opening key closes the pop-up when it is let go.
const QUIET=250, HOLD=350
// A press that turns out refused (too soon, missing) frees the pop-up again.
const PENDING=400
// A lost key-up never keeps the pop-up around longer than this.
const LET_GO=2000
// Resizing or moving by hand counts as over after this long without a change,
// where the system doesn't say.
const REST=350
// A size read back on a scaled Windows screen can be a few pixels off. Less
// than this isn't a resize by hand.
const SLACK=4
const GLIDE=120, SPOTS=16
const DISPLAY_EVENTS=['display-added','display-removed','display-metrics-changed']
// What shows before the page's first paint: --oa-s0 of each theme.
const SURFACE={onyx:'#000000',ash:'#d8dee8'}, DARK='#070e1c'

const extent=(cols,rows,k,g)=>({cols,rows,width:cols*k+(cols-1)*g+2*PAD,height:BAR+rows*k+(rows-1)*g+PAD})
// The largest squares at which the whole grid fits the work area; at the
// smallest size the window shows as many whole squares as fit and scrolls.
export function fit({cols,rows},area) {
  const wide=area.width-2*SPARE-2*PAD, tall=area.height-2*SPARE-BAR-PAD
  const largest=g=>Math.floor(Math.min((wide-(cols-1)*g)/cols,(tall-(rows-1)*g)/rows))
  let g=8, k=Math.min(KEY,largest(8))
  if (k<SMALL) { g=6; k=Math.max(FLOOR,Math.min(SMALL-1,largest(6))) }
  const shown=(n,room)=>Math.max(1,Math.min(n,Math.floor((room+g)/(k+g))))
  return {k,g,...extent(shown(cols,wide),shown(rows,tall),k,g)}
}
// Whole squares in a dragged length: one counts once half of it shows.
export const squares=(length,k,g,least)=>Math.max(least,Math.floor((length-k/2)/(k+g))+1)

const near=(a,b)=>['x','y','width','height'].every(n=>Math.abs(a[n]-b[n])<=2)
const unit=n=>Math.min(1,Math.max(0,n))
const share=(at,free)=>free>0 ? Math.round(unit(at/free)*1e4)/1e4 : 0.5

export function installDeckWindow({win,userData,deck,isLive,onChange,onRelease=()=>{}}) {
  // A Wayland compositor places and stacks windows itself.
  const backend=app.commandLine.getSwitchValue('ozone-platform')
  const canPlace=process.platform!=='linux' || backend==='x11' ||
    !(backend==='wayland' || process.env.XDG_SESSION_TYPE==='wayland' || process.env.WAYLAND_DISPLAY)
  const windows=process.platform==='win32'

  let w=null, kind=null, mode='closed', pinned=false, busy=false, strip=0, theme='', over=false
  let grid={cols:5,rows:3}, size=null, grown=0
  let painted=null, loaded=false, turn=0, crashes=[]
  // Closing after a sound.
  let closing=false, closeTimer, pressedAt=-Infinity, pendingUntil=0
  // The opening key: when it went down, when the pop-up was up, and what
  // letting go does.
  let keyAt=0, shownAt=0, keyOpened=false, keyCloses=false, playedInHold=false
  // Keys and buttons pressed in this window and not let go yet.
  const down=new Set()
  let leaving=null, leaveTimer
  // Windows: isFocused() also says true when the system kept the game in front.
  // Ours for certain after a hotkey, a click in it or a focus we didn't ask for.
  let front=false, doubtUntil=0
  // Where we put the window, and a move or resize by hand.
  let target=null, ownUntil=0, glide=null, drag=null, gripped=false, restTimer, displayTimer

  const reducedMotion=()=>{ try { return systemPreferences.getAnimationSettings().prefersReducedMotion } catch { return false } }
  // k: the square size, the same while an edge is dragged. sizing: one is.
  const state=()=>({mode,pinned,theme,reducedMotion:reducedMotion(),k:size?.k ?? null,sizing:!!drag?.sized})
  const alive=()=>!!w && !w.isDestroyed()
  const showing=()=>alive() && mode!=='closed' && w.isVisible()
  const changed=()=>{ if (!over) onChange?.() }
  const inFront=()=>alive() && (windows ? front : w.isFocused())
  const keep=()=>isLive() && !!deck.keys().open

  // ---------- remembered places ----------
  const popouts=createPlacement({win,screen,canPlace,file:join(userData,'deck-popout.json'),
    min:extent(MIN.cols,MIN.rows,FLOOR,6),size:display=>{ const f=fit(grid,display.workArea); return {width:f.width,height:f.height} }})
  // The pop-up: one spot per display, as shares of the free room there, so a
  // corner stays a corner at any deck size.
  const spotsFile=join(userData,'deck-popup.json')
  let spots=null, saving=Promise.resolve()
  function loadSpots() {
    if (spots) return spots
    let list=[]
    try { const v=JSON.parse(readFileSync(spotsFile,'utf8')); if (v?.v===1 && Array.isArray(v.spots)) list=v.spots } catch { /* first use */ }
    return spots=list.filter(s=>Number.isFinite(s?.x) && Number.isFinite(s.y) && ['id','x','y','width','height'].every(n=>Number.isSafeInteger(s.display?.[n])))
      .slice(0,SPOTS).map(({display:{id,x,y,width,height},...s})=>({display:{id,x,y,width,height},x:unit(s.x),y:unit(s.y)}))
  }
  const spotOn=display=>loadSpots().find(s=>findDisplay(s.display,[display]))
  function rememberSpot() {
    const display=displayOf()
    if (!canPlace || !display || !size) return
    const b=w.getBounds(), {id,bounds:{x,y,width,height},workArea:area}=display, was=spotOn(display)
    spots=[{display:{id,x,y,width,height},x:share(b.x-area.x,area.width-size.width),y:share(b.y-area.y,area.height-size.height)},
      ...spots.filter(s=>s!==was)].slice(0,SPOTS)
    const data={v:1,spots}
    saving=saving.then(()=>writePlaces(spotsFile,data)).catch(()=>{ /* not saved: this run still remembers */ })
  }

  // ---------- size and position ----------
  const displayOf=(b=w.getBounds())=>matching(b,screen.getAllDisplays()) ?? screen.getPrimaryDisplay()
  const stripRoom=(b,area)=>b.y+b.height+strip<=area.y+area.height ? strip : 0
  function put(b) {
    target=b; ownUntil=Date.now()+400
    if (!canPlace) return w.setSize(b.width,b.height)
    w.setBounds(b)
    // Windows scales the size for the old display when a window crosses to
    // one with another scale: the second call is measured on the new one.
    if (windows) w.setBounds(b)
  }
  function stopGlide() {
    clearInterval(glide?.timer)
    glide=null
  }
  // The window at its grid's size on a display. at: its top left corner.
  function lay(display,at,smooth=false) {
    const area=display.workArea
    size=fit(grid,area)
    const least=extent(MIN.cols,MIN.rows,size.k,size.g)
    const b=clamp({x:at.x,y:at.y,width:size.width,height:size.height},area,least)
    grown=stripRoom(b,area); b.height+=grown
    stopGlide()
    // Windows can report a move as the window appears: not one by hand.
    clearTimeout(restTimer); drag=null
    w.setMinimumSize(least.width,least.height)
    const from=w.getBounds()
    if (near(from,b)) { target=b; return }
    if (!smooth || !canPlace || reducedMotion()) return put(b)
    const start=performance.now()
    glide={goal:b,timer:setInterval(()=>{
      if (!alive()) return stopGlide()
      const t=Math.min(1,(performance.now()-start)/GLIDE), e=1-(1-t)**3
      if (t===1) stopGlide()
      put(Object.fromEntries(['x','y','width','height'].map(n=>[n,Math.round(from[n]+(b[n]-from[n])*e)])))
    },16)}
  }
  function relay(smooth) {
    if (showing() && !drag) { const b=glide?.goal ?? w.getBounds(); lay(displayOf(b),b,smooth) }
  }
  function popupPlace() {
    const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), area=display.workArea
    const spot=spotOn(display) ?? {x:0.5,y:0.5}, f=fit(grid,area)
    lay(display,{x:area.x+spot.x*(area.width-f.width),y:area.y+spot.y*(area.height-f.height)})
  }
  // Where the window stands, at the size we gave it. Setting a size that was
  // read back adds a pixel or two each time on a scaled Windows screen
  // (electron#55245), and X11 reports a new size late.
  function standing() {
    if (glide) return glide.goal
    const b=w.getBounds()
    if (target && (Date.now()<ownUntil || near(b,target))) return target
    return {x:b.x,y:b.y,width:size.width,height:size.height+grown}
  }
  // The line under the squares, with its measured height: the window grows down
  // for it, and only down, so no square moves under the pointer. No room below:
  // the squares scroll.
  function setStrip(tall) {
    if (tall===strip) return
    strip=tall
    // Dragged by hand: settle() makes the room.
    if (showing() && !drag && size) makeRoom()
  }
  function makeRoom() {
    const b=standing(), base={...b,height:b.height-grown}
    grown=stripRoom(base,displayOf(b).workArea)
    stopGlide()
    const next={...base,height:base.height+grown}
    if (next.height!==b.height || !near(next,w.getBounds())) put(next); else target=next
  }
  // A move or resize by hand. Windows says when it starts and ends (gripped).
  // Elsewhere the window manager holds the pointer, so it is over once the page sees the pointer
  // again with no button down, or once nothing has changed for a moment.
  function handled(sized) {
    if (!showing()) return
    // Reported again without a change.
    if (!drag && !gripped && target && near(w.getBounds(),target)) return
    clearTimeout(restTimer)
    const own=ownUntil-Date.now()
    if (own>0 && !gripped && !drag) {
      // Most likely our own change arriving. If the size is another one by
      // then, someone took the edge right after it.
      restTimer=setTimeout(()=>{
        const b=alive() && w.getBounds()
        if (b && target && (Math.abs(b.width-target.width)>SLACK || Math.abs(b.height-target.height)>SLACK)) handled(true)
      },own+50)
      return
    }
    drag??={from:target ?? w.getBounds(),sized:false}
    if (sized && !drag.sized) { drag.sized=true; changed() }
    if (!gripped) restTimer=setTimeout(settle,REST)
  }
  function settle() {
    clearTimeout(restTimer)
    if (!drag || !showing() || !size) { drag=null; return }
    const {from,sized}=drag, b=w.getBounds(), display=displayOf(b), was=grid
    const wide=sized && Math.abs(b.width-from.width)>SLACK, tall=sized && Math.abs(b.height-from.height)>SLACK
    drag=null
    if (wide || tall) {
      grid={cols:wide ? squares(b.width-2*PAD,size.k,size.g,MIN.cols) : was.cols,
        rows:tall ? squares(b.height-grown-BAR-PAD,size.k,size.g,MIN.rows) : was.rows}
      // The edge that wasn't dragged stays where it is.
      const f=fit(grid,display.workArea), at={x:b.x,y:b.y}
      if (Math.abs(b.x-from.x)>2) at.x=from.x+from.width-f.width
      if (Math.abs(b.y-from.y)>2) at.y=from.y+from.height-grown-f.height
      lay(display,at,true)
      // Not saved: back to the size the deck still has.
      if (grid.cols!==was.cols || grid.rows!==was.rows) void deck.edit({op:'grid',...grid}).catch(()=>null).then(r=>{
        if (!r?.value) { grid=was; relay(true); changed() }
      })
    } else if (fit(grid,display.workArea).k!==size.k) lay(display,b,true) // another display, other squares
    else { target=null; makeRoom() }
    if (kind==='popup') rememberSpot()
    changed()
  }
  // Displays report several changes per unplug: act once it is quiet, and for
  // the pop-out after its own placement has moved it (popout-placement.mjs).
  function displaysChanged() {
    clearTimeout(displayTimer); clearTimeout(restTimer)
    drag=null
    ownUntil=Date.now()+1600
    displayTimer=setTimeout(()=>{
      if (!showing() || !screen.getAllDisplays().length) return
      if (kind==='popup' && canPlace) popupPlace(); else relay()
      changed()
    },kind==='popup' ? 500 : 1100)
  }

  // ---------- focus, per system ----------
  // Runs show() where it may put a window in front of another app's. On
  // Windows that takes a moment, and show() may run twice: once without being
  // sure, and again when it is. byKey: nobody clicked in the app for this.
  function arrive(show,byKey) {
    return new Promise(resolve=>{
      const go=sure=>{
        if (!sure) { front=!byKey; doubtUntil=byKey ? Date.now()+300 : 0 }
        show()
        if (sure) { front=alive() && w.isVisible(); doubtUntil=0 }
        resolve()
      }
      if (inFront()) go(true); else comeForward(go)
    })
  }
  // The pop-up comes up in front of the game with the keyboard and mouse.
  function take() {
    if (w.isVisible() && !w.isMinimized()) return w.focus()
    if (windows) {
      // giveBack() leaves it unseen.
      w.setOpacity(0)
      if (w.isMinimized()) w.restore()
      popupPlace()
      w.show()
      w.setOpacity(1)
    } else {
      popupPlace()
      w.show()
    }
    if (canPlace) w.setAlwaysOnTop(true,'screen-saver')
    w.focus()
  }
  // The pop-up goes, and the window behind it (the game) is active again.
  function giveBack() {
    if (windows) {
      // Hiding or minimising the active window can leave it active, unseen
      // (electron#10023), or activate a window below a game that is always on
      // top. Destroying it activates the next one down, whatever its layer. So
      // an empty window takes over from this one, which keeps its page, and
      // is destroyed, below the app's own overlay.
      w.setOpacity(0)
      if (w.isFocused()) {
        const {x,y}=w.getBounds()
        const last=new BaseWindow({x,y,width:1,height:1,show:false,frame:false,resizable:false,skipTaskbar:true,alwaysOnTop:true,opacity:0})
        last.setAlwaysOnTop(true,'screen-saver')
        last.show(); last.focus()
        for (const other of BrowserWindow.getAllWindows()) if (other!==w && other.isVisible() && other.isAlwaysOnTop()) other.moveTop()
        w.hide()
        last.destroy()
      } else w.hide()
      front=false
    } else {
      // X11 window managers and Wayland compositors activate the last one.
      w.hide()
    }
  }

  // ---------- the window ----------
  function create(next) {
    const popup=next==='popup', {width,height}=extent(grid.cols,grid.rows,KEY,8)
    const x=new BrowserWindow({title:'Sound Deck',width,height,...(popup ? {} : popouts.options()),
      show:false,frame:false,resizable:true,maximizable:false,fullscreenable:false,
      alwaysOnTop:popup && canPlace,skipTaskbar:popup,backgroundColor:SURFACE[theme] ?? DARK,
      webPreferences:{preload:join(import.meta.dirname,'deck-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,
        webSecurity:true,webviewTag:false,spellcheck:false,devTools:false}})
    w=x; kind=next; loaded=front=false; target=size=drag=null; grown=strip=0
    const contents=x.webContents
    x.setMenu(null)
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(()=>({action:'deny'}))
    for (const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) contents.on(name,e=>e.preventDefault())
    contents.on('did-start-navigation',()=>{ loaded=false })
    contents.on('did-finish-load',()=>{ loaded=true })
    painted=new Promise(resolve=>{ x.once('ready-to-show',resolve); x.once('closed',resolve); setTimeout(resolve,1500) })
    contents.on('render-process-gone',(_e,{reason})=>setImmediate(()=>stopped(x,reason)))
    // A hung deck must not stay in front of a game.
    x.on('unresponsive',()=>contents.forcefullyCrashRenderer())
    x.once('closed',()=>{
      for (const name of DISPLAY_EVENTS) screen.off(name,displaysChanged)
      if (w!==x) return
      w=null; reset()
      if (mode!=='closed') { mode='closed'; changed() }
    })
    for (const name of DISPLAY_EVENTS) screen.on(name,displaysChanged)
    x.on('move',()=>handled(false))
    x.on('resize',()=>handled(true))
    if (windows) {
      for (const name of ['will-resize','will-move']) x.on(name,()=>{ gripped=true })
      for (const name of ['resized','moved']) x.on(name,()=>{ gripped=false; if (drag) settle() })
    }
    // Main tells the hub itself, so a hung page can't keep a whisper open.
    // cut: another window took over, which isn't letting go.
    const up=(cut=false)=>{ if (!down.size) onRelease(cut); left() }
    x.on('focus',()=>{ if (Date.now()>=doubtUntil) front=true })
    x.on('blur',()=>{ front=false; down.clear(); up(true) })
    contents.on('before-input-event',(_e,input)=>{
      if (input.type==='keyDown') down.add(input.code)
      else if (input.type==='keyUp') { down.delete(input.code); up() }
    })
    contents.on('before-mouse-event',(_e,mouse)=>{
      if (mouse.type==='mouseDown') { front=true; down.add('mouse-'+mouse.button); pressedAt=Date.now() }
      else if (mouse.type==='mouseUp') { down.delete('mouse-'+mouse.button); up() }
      else if (drag && !gripped && /^mouse(Move|Enter)$/.test(mouse.type) && !mouse.modifiers?.some(m=>/button/i.test(m))) {
        clearTimeout(restTimer)
        restTimer=setTimeout(settle,60)
      }
    })
    if (!popup) popouts.adopt(x)
    contents.loadURL(DECK_PAGE).catch(()=>{})
  }
  // The page stopped. A pop-up goes and gives the game back; a pop-out loads
  // again once. Closed in between, so that nothing stays pressed.
  function stopped(x,reason) {
    if (w!==x || x.isDestroyed() || reason==='clean-exit') return
    const now=Date.now(), was=mode
    crashes=[...crashes.filter(t=>now-t<60000),now]
    if (was!=='closed') { mode='closed'; changed() }
    reset()
    if (was==='popout' && crashes.length<2) {
      mode='popout'
      x.webContents.loadURL(DECK_PAGE).then(changed,()=>{})
      return
    }
    if (was==='popup' && x.isVisible()) giveBack()
    drop()
    // One that keeps stopping is made again only when it is asked for.
    if (crashes.length<3) sync()
  }
  function reset() {
    for (const timer of [closeTimer,restTimer,leaveTimer,displayTimer]) clearTimeout(timer)
    stopGlide()
    closing=busy=playedInHold=gripped=false; drag=leaving=null; pendingUntil=0
    down.clear()
  }
  function drop() {
    const x=w
    w=size=null
    reset()
    if (!x || x.isDestroyed()) return
    // close() lets the pop-out's placement note a move that just ended.
    if (kind==='popout' && !x.webContents.isCrashed()) x.close(); else x.destroy()
  }

  // ---------- opening and closing ----------
  async function refresh() {
    const d=await deck.state()
    if (!d?.grid || over) return
    pinned=d.popup?.closeAfterPlay===false
    if (d.grid.cols===grid.cols && d.grid.rows===grid.rows) return
    grid={cols:d.grid.cols,rows:d.grid.rows}
    relay(true)
    changed()
  }
  async function open(next,byKey=false) {
    if (over || win.isDestroyed()) return
    left(true)
    if (mode===next && showing()) return bring(byKey)
    const mine=++turn
    if (alive() && kind!==next) drop()
    mode=next
    await refresh().catch(()=>{})
    if (mine!==turn) return
    if (!alive()) create(next)
    changed()
    const x=w
    await painted
    if (mine!==turn || w!==x || !alive()) return
    let shown=false
    await arrive(()=>{
      if (mine!==turn || w!==x || !alive()) return
      if (shown) return x.focus()
      shown=true
      if (next==='popup') { take(); shownAt=Date.now() }
      else {
        const at=x.getBounds()
        x.show()
        lay(displayOf(at),at)
        x.focus()
      }
      changed()
    },byKey)
  }
  // In front with the keyboard, wherever it already is.
  function bring(byKey=false) {
    const x=w, mine=turn
    return arrive(()=>{
      if (mine!==turn || w!==x || !alive()) return
      if (w.isMinimized()) w.restore()
      w.show(); w.focus()
    },byKey)
  }
  // A key or button still down (Esc, a click, the opening key) is waited for:
  // its repeats would land in the game.
  function shut(give=true) {
    if (mode==='closed') return
    turn++
    if (kind==='popup' && drag && showing()) rememberSpot()
    mode='closed'
    const held=[...down]
    reset()
    changed()
    if (!alive()) return
    if (kind==='popout') { drop(); return sync() }
    leaving=()=>{
      if (!alive()) return
      if (!give) {
        // The app comes forward first: hiding the active window before that
        // could make the game active, and the app would open behind it.
        const x=w, mine=turn
        return arrive(()=>{
          if (mine!==turn) return
          if (!win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
          if (w!==x || !alive()) return
          w.hide()
          if (!keep()) drop()
        })
      }
      if (w.isVisible()) giveBack()
      if (!keep()) drop()
    }
    if (!give || !inFront() || !held.length) return left(true)
    for (const key of held) down.add(key)
    if (windows) w.setOpacity(0)
    leaveTimer=setTimeout(()=>left(true),LET_GO)
  }
  function left(now=false) {
    if (!leaving || (!now && down.size)) return
    const go=leaving
    leaving=null
    clearTimeout(leaveTimer)
    return go()
  }
  // 250 ms after the last press, wherever in the window it was.
  function closeSoon() {
    closing=true
    clearTimeout(closeTimer)
    closeTimer=setTimeout(()=>{
      if (!closing) return
      if (Date.now()<pressedAt+QUIET) closeSoon(); else shut()
    },Math.max(0,pressedAt+QUIET-Date.now()))
  }
  function setPin(on) {
    if (on===pinned) return
    pinned=on
    if (on) closing=false
    changed()
    // The same setting as "Close after each sound".
    void Promise.resolve(deck.edit({op:'popup',closeAfterPlay:!on})).catch(()=>{})
  }

  function sync() {
    if (over || win.isDestroyed()) return
    if (mode==='closed' && !leaving) {
      if (!keep()) return drop()
      if (!alive()) create('popup')
    }
    if (alive()) void refresh().catch(()=>{})
  }
  return {
    // 'popup' | 'popout' | 'closed' | 'toggle' | 'pin' | 'grid' | 'busy' | 'strip';
    // giveBack:false when the app comes forward.
    async to(where,arg) {
      switch (where) {
        // One window: with the pop-out open, asking for the deck shows that.
        case 'popup': if (mode==='popout') await bring(); else await open('popup'); break
        case 'popout': await open('popout'); break
        case 'closed': await shut(arg?.giveBack!==false); break
        case 'toggle': if (mode==='popup') shut(); else if (mode==='popout') await bring(); else await open('popup'); break
        case 'pin': setPin(typeof arg?.on==='boolean' ? arg.on : !pinned); break
        // A size to show without changing the deck; without one, the deck's own.
        case 'grid':
          if (Number.isInteger(arg?.cols) && Number.isInteger(arg?.rows)) {
            grid={cols:Math.max(MIN.cols,arg.cols),rows:Math.max(MIN.rows,arg.rows)}
            relay(true); changed()
          } else await refresh()
          break
        // A menu is open or a key is being set: a sound doesn't close it.
        case 'busy': busy=arg?.on===true; if (busy) closing=false; break
        // The line under the squares came or went.
        case 'strip':
          if (arg?.on===true && !(arg.height>=24 && arg.height<=400)) return {error:'Unavailable'}
          setStrip(arg?.on===true ? Math.round(arg.height)+PAD : 0)
          break
        default: return {error:'Unavailable'}
      }
      return {value:state()}
    },
    // The opening key went down or up. A tap opens, a second tap closes. Held,
    // the deck shows until it is let go, and every press plays.
    key(isDown,forced=false) {
      if (isDown) {
        keyAt=Date.now(); keyOpened=keyCloses=false
        // On screen while the game has the mouse (a pinned pop-up, a pop-out):
        // the key hands it to the deck.
        if (mode==='closed') { keyOpened=true; void open('popup',true) }
        else if (mode==='popup' && (!showing() || inFront())) keyCloses=true
        else if (mode==='popout' && showing() && inFront()) w.blur()
        else void bring(true)
        return
      }
      if (!keyAt) return
      // Counted from when it was up: opening can take a while, and a tap that
      // was waited out must not close the pop-up under the pointer.
      const held=shownAt>=keyAt && Date.now()-shownAt>HOLD, played=playedInHold
      keyAt=0; playedInHold=false
      if (mode!=='popup') return
      if (keyCloses || (keyOpened && (held || forced))) { if (Date.now()<pressedAt+QUIET) closeSoon(); else shut() }
      else if (played && !pinned) closeSoon()
    },
    // A sound square was pressed in the window: false while the pop-up is closing.
    pressing() {
      const now=Date.now()
      pressedAt=now
      if (pinned || busy || keyAt) return true
      if (closing || now<pendingUntil) return false
      pendingUntil=now+PENDING
      return true
    },
    // The sound started: the pop-up closes unless it is pinned.
    played() {
      pendingUntil=0
      if (mode!=='popup' || busy) return
      if (keyAt) playedInHold=true
      else if (!pinned) closeSoon()
    },
    state,
    send(value) {
      if (typeof value?.live?.theme==='string' && value.live.theme!==theme) {
        theme=value.live.theme
        if (alive()) w.setBackgroundColor(SURFACE[theme] ?? DARK)
      }
      if (alive() && loaded && !w.webContents.isCrashed()) w.webContents.send('deck-event',value)
    },
    trusted:e=>alive() && e.sender===w.webContents && e.senderFrame===w.webContents.mainFrame && e.senderFrame?.url===DECK_PAGE,
    // Connection, opening key or grid changed.
    sync,
    close() { over=true; turn++; mode='closed'; drop() },
  }
}
