// Local Soundboard: the docked Sounds column, Settings > Soundboard, and the
// buttons that open them (the bar's Sounds button, the rack's Board bug,
// Ctrl+Shift+B). The squares are the shared deck view (ui/deck/view.js), the
// Settings page is ui/deck/setup.js, the sound itself ui/soundboard-engine.js.
//
//   const board=createSoundboard({api, $, warn, state, voice, whisper, port, controls, layout})
//   layout.show(on)  asks the app to open / close the Sounds column (the app
//                    owns the one right column and calls board.column(on))
//   board.column(on) paints the column open or closed (from the app only)
//   board.setup(arg) shows a sound, square or empty square in Settings, once
//                    the app has opened that page: {sound?, pad?, cell?, field?}
//   board.update()   after every roster (Board bug)
//   board.reset()    on disconnect (stops sounds, closes the column)
//   board.toggle() · board.open() · board.close() · board.engine
//
// While the deck is popped out there is no second copy: every opener brings
// that window forward instead.
import {tally} from './tally.js'
import {hotkeys} from './hotkeys.js'
import {desktopPrefs} from './tray-hotkeys.js'
import {createSoundboardEngine} from './soundboard-engine.js'
import {createDeckView} from './deck/view.js'
import {createSetup,keyField,keybindKey,keybindsOn,setKeybindKey,movedNote} from './deck/setup.js'
import {h,svg,btn,seg,setText,setAttr,count,leftOut} from './deck/library.js'

const SHORTCUT='Ctrl+Shift+B'
function size(bytes){
  const n=Number(bytes)||0, mb=n/1024/1024
  if(n<1024) return `${n} B`
  if(mb<1) return `${Math.round(n/1024)} KB`
  if(mb<1024) return `${mb<10 ? mb.toFixed(1) : Math.round(mb)} MB`
  return `${(mb/1024).toFixed(2)} GB`
}

export function createSoundboard({api=window.stage,$=id=>document.getElementById(id),warn=()=>{},state=()=>null,voice=()=>null,whisper=()=>null,port,controls=()=>[],layout={show:()=>{}}}={}){
  const engine=createSoundboardEngine({api,voice,state,whisper})
  const wall=$('soundboard'), dialog=$('settings'), barBtn=$('snSounds')
  let open=false, tallyKey='', playing=[], sounds=0

  // =====================================================================
  // Rows both places share
  // =====================================================================
  // Controls that follow engine.settings, wherever they were changed.
  const followers=new Set()
  const paintSettings=()=>{ const s=engine.settings; for(const fn of followers) fn(s) }
  engine.on('settings',paintSettings)
  function level(key,label,id,hint){
    const input=h('input',{type:'range',class:'sbRange',min:'0',max:'100',step:'5',id,title:hint})
    // Not shown, but Settings search shows it beside its result.
    const out=h('output',{class:'sbSr',for:id})
    input.addEventListener('input',()=>{ engine.set({[key]:Number(input.value)}) })
    followers.add(s=>{
      if(input.value!==String(s[key])) input.value=String(s[key])
      setText(out,`${s[key]}%`); setAttr(input,'aria-valuetext',`${s[key]}%`)
    })
    return h('div',{class:'sbSetRow'},h('label',{for:id,text:label}),input,out)
  }

  // =====================================================================
  // Settings > Soundboard
  // =====================================================================
  // The rows and buttons Settings search lands on are built in this file, with
  // their ids: scripts/test-settings-search.cjs reads ui/*.js.
  function mountSettings(){
    const tabBtn=$('settingsTabSoundboard'), pane=$('settingsSoundboard'), slot=$('settingsSlotSoundboard')
    if(!tabBtn || !pane || !slot || !port) return null
    tabBtn.hidden=false
    const openKeybinds=()=>$('settingsTabKeybinds')?.click()
    const deck=()=>port.state.deck
    const told=request=>void request.then(r=>{ if(r?.error) setup.say({text:r.error,tone:'attn'}) })
    const toggle=(id,read,write)=>{
      const b=h('button',{type:'button',class:'oa-switch',role:'switch',id,'aria-checked':'false','aria-labelledby':id+'Name',on:{click:()=>write(!read())}})
      return {b,paint:()=>setAttr(b,'aria-checked',String(!!read()))}
    }
    // The key that opens the deck, and the one that stops every sound.
    const openKey=keyField({api,port,compact:true,label:'Key that opens the deck over games',id:'sbSetOpenKey',openKeybinds,
      current:()=>deck()?.popup.key ?? null,clear:()=>port.do('popup',{key:null}),save:bind=>port.do('popup',{key:bind}),
      line:bind=>{ const text=hotkeys.typingNote(bind,'opens the deck'); return text ? {tone:'attn',text} : null }})
    const stopKey=keyField({api,port,compact:true,label:'Key that stops all sounds',id:'sbSetStopKey',openKeybinds,
      current:()=>keybindKey('sbStop'),clear:()=>setKeybindKey({api,port},'sbStop',null),save:bind=>setKeybindKey({api,port},'sbStop',bind),
      line:()=>keybindsOn('sbStop') ? null : {tone:'attn',text:'Global keys are off.',acts:[['Open Keybinds',openKeybinds]]}})
    const closeAfter=toggle('sbSetClose',()=>deck()?.popup.closeAfterPlay,on=>told(port.do('popup',{closeAfterPlay:on})))
    const soundKeys=toggle('sbSetKeys',()=>deck()?.soundKeys,on=>told(port.do('soundKeys',{on})))
    const auto=toggle('sbSetAuto',()=>engine.settings.autoLevel,on=>engine.set({autoLevel:on}))
    const options=h('div',{class:'sbOpts'},
      h('div',{},
        h('div',{class:'sbSetRow'},h('span',{class:'sbName',text:'Open the deck over games'}),openKey.root),
        h('div',{class:'sbSetRow'},h('span',{class:'sbName',id:'sbSetCloseName',text:'Close after each sound'}),closeAfter.b),
        h('div',{class:'sbSetRow'},h('span',{class:'sbName',id:'sbSetKeysName',text:'Sound keys'}),soundKeys.b)),
      h('div',{},
        level('broadcast','Channel hears','sbSet-broadcast','How loud sounds are for everyone in the channel'),
        level('monitor','I hear','sbSet-monitor','How loud you hear sounds yourself')))
    const row=(name,small,control,id)=>h('div',{class:'sbSetRow'},h('div',{class:'sbName'},typeof name==='string' ? h('span',{id,text:name}) : name,h('small',{text:small})),control)
    const wait=seg([[0,'Off'],[1000,'1 s'],[3000,'3 s'],[5000,'5 s']],{id:'sbSetCooldown','aria-labelledby':'sbSetCooldownName',pick:v=>engine.set({cooldownMs:v})})
    const many=seg([[1,'1'],[2,'2'],[3,'3'],[4,'4']],{id:'sbSetOverlap','aria-labelledby':'sbSetOverlapName',pick:v=>engine.set({maxOverlap:v})})
    followers.add(s=>{ wait.paint(s.cooldownMs); many.paint(s.maxOverlap); auto.paint() })
    const usage=h('span',{id:'sbSetUsage'})
    const reveal=btn('Show folder','oa-btn--sm',()=>told(engine.reveal()),{id:'sbSetReveal'})
    const more=h('details',{class:'sbMore',id:'sbSetMore'},h('summary',{},svg('chevron-right'),h('span',{text:'More sound settings'})),
      row('Even out loudness','Quiet sounds get louder, loud ones quieter.',auto.b,'sbSetAutoName'),
      row('Wait between sounds','The shortest gap between two sounds you start.',wait.root,'sbSetCooldownName'),
      row('Sounds at once','One more than this stops the oldest.',many.root,'sbSetOverlapName'),
      row('Stop all sounds','Works in other apps and games.',stopKey.root),
      row(usage,'Kept on this PC. Nothing is uploaded.',reveal))
    // Opened by hand, its last rows would stay below the fold.
    more.addEventListener('toggle',()=>{ if(more.open && more.contains(document.activeElement)) more.scrollIntoView({block:'end'}) })
    const addButton=btn('Add sounds','sbAdd',null,{ic:'plus',id:'sbSetAdd'})
    const setup=createSetup({slot,head:pane.querySelector('.settingsPageHead'),api,port,engine,controls,addButton,options,more,openKeybinds})
    // Enter in a field must not submit the Settings form, which closes it.
    pane.addEventListener('keydown',e=>{ if(e.key==='Enter' && e.target.matches('input')) e.preventDefault() })

    const paint=()=>{ openKey.paint(); stopKey.paint(); closeAfter.paint(); soundKeys.paint() }
    port.on((_,changed)=>{ if(changed.deck || changed.window) paint() })
    hotkeys.onStatus(paint)
    desktopPrefs.watch(paint)
    engine.on('clips',({usage:u})=>{
      setText(usage,`${count(u.clips,'sound')}, ${size(u.bytes)}`)
      reveal.disabled=!u.clips; setAttr(reveal,'title',u.clips ? null : 'Add a sound first.')
    })
    // The deck is built while this page is on screen, and only then.
    const look=()=>setup.visible(dialog.open && !pane.hidden)
    const watch=new MutationObserver(look)
    watch.observe(dialog,{attributes:true,attributeFilter:['open']}); watch.observe(pane,{attributes:true,attributeFilter:['hidden']})
    paint()
    return {open(arg){ look(); setup.open(arg) }}
  }

  // =====================================================================
  // The docked column
  // =====================================================================
  const stop=h('button',{type:'button',class:'sbTool is-air',id:'sbStopAll',hidden:true,title:'Stop all sounds (Esc)','aria-label':'Stop all sounds',on:{click:()=>void engine.stopAll()}},svg('square'),h('span',{text:'Stop'}))
  const tool=(ic,label,run,id)=>h('button',{type:'button',class:'sbTool',id,title:label,'aria-label':label,on:{click:run}},svg(ic))
  const note=port && movedNote(port)
  const host=h('div',{class:'sbDockDeck'})
  let view=null
  wall?.replaceChildren(
    h('header',{class:'sn-colhd sbHead'},h('h2',{id:'sbTitle',text:'Sounds'}),stop,
      tool('pencil','Set up',()=>void port.open('setup'),'sbSetUp'),
      tool('picture-in-picture-2','Pop out',()=>void port.window('popout'),'sbPopOut'),
      tool('close',`Close sounds (${SHORTCUT})`,()=>{ restoreTo=opener ?? barBtn; layout.show(false) },'sbClose')),
    h('div',{class:'sbDock'},note?.root,host),
    h('footer',{class:'sbDockFoot'},level('broadcast','Channel hears','sbFader-broadcast','How loud sounds are for everyone in the channel'),level('monitor','I hear','sbFader-monitor','How loud you hear sounds yourself')))
  wall?.setAttribute('aria-labelledby','sbTitle')
  wall?.addEventListener('keydown',e=>{
    if(e.key!=='Escape' || e.defaultPrevented || e.target.closest(':popover-open')) return
    e.preventDefault(); e.stopPropagation()
    if(playing.some(p=>!p.stopping)) void engine.stopAll()
    else { restoreTo=opener; layout.show(false) }
  })
  // Files dropped beside the squares go to the open tab too.
  const files=e=>[...(e.dataTransfer?.types ?? [])].includes('Files')
  // (media-library.js takes files for the channel on the document.)
  for(const type of ['dragenter','dragover','dragleave']) wall?.addEventListener(type,e=>{ if(files(e)) e.stopPropagation() })
  wall?.addEventListener('dragover',e=>{ if(files(e) && !e.defaultPrevented){ e.preventDefault(); e.dataTransfer.dropEffect='copy' } })
  wall?.addEventListener('drop',e=>{
    if(!files(e) || e.defaultPrevented) return
    e.preventDefault(); e.stopPropagation()
    void port.drop({tab:view?.tab ?? null}).then(r=>{
      const nameOf=id=>port.state.lib[id]?.name ?? 'Sound', {here,list:bad}=leftOut(r?.value ?? {},nameOf)
      if(r?.error) warn(r.error)
      else if(here) warn(`${nameOf(here.sound)} is already on this tab.`)
      else if(bad.length) warn(`${bad.length===1 ? `${bad[0].name} wasn’t added.` : `${bad.length} sounds weren’t added. ${bad[0].name}:`} ${bad[0].reason}`)
      else if(r?.value?.pictures) warn('Drop pictures one at a time, on a sound.')
    })
  })

  // =====================================================================
  // Openers
  // =====================================================================
  // The app owns the one right column: every opener asks it (layout.show),
  // and it paints this panel through column(on).
  const poppedOut=()=>port?.state.window?.mode==='popout'
  const forward=()=>void port.window('popout').then(r=>{ if(r?.error) warn(r.error) })
  barBtn?.addEventListener('click',e=>{ if(poppedOut()){ e.stopImmediatePropagation(); forward() } },true)
  const onAir=()=>playing.some(p=>p.tx && !p.stopping)
  function paintAir(){
    stop.hidden=!playing.some(p=>!p.stopping)
    // The bar button keeps the app's label and pressed state; this only adds
    // the red on-air look while a sound plays to the channel.
    barBtn?.classList.toggle('is-onair',onAir() && !open)
    if(!state()) return
    const air=onAir(), key=sounds || open ? `${air}|${open}` : 'none'
    if(key===tallyKey) return
    tallyKey=key
    tally.set('board',key==='none' ? null : {tone:air?'rec':'off',icon:'audio-lines',text:'Board',
      label:air?'Sounds on air to the channel. Open Sounds':open?'Sounds open. Close it':'Open Sounds',action:()=>boardBug()})
  }
  // Closed: open and focus. Open but focus elsewhere: focus it. Open and
  // focused (the press on the bug itself took focus a moment ago): close.
  let leftWallAt=-Infinity
  wall?.addEventListener('focusout',e=>{ if(!wall.contains(e.relatedTarget)) leftWallAt=performance.now() })
  function boardBug(){
    if(!open || !wall.checkVisibility()) return request(true,{focus:true})
    if(!wall.contains(document.activeElement) && performance.now()-leftWallAt>600) return focusWall()
    layout.show(false)
  }
  const focusWall=()=>(host.querySelector('[role=grid] [tabindex="0"]') ?? wall.querySelector('button:not([hidden])'))?.focus()
  // opener: where focus goes back when the column closes from inside it.
  let opener=null, restoreTo=null, focusOnOpen=false
  function request(on,{focus=false}={}){
    if(on && poppedOut()) return forward()
    if(!wall || !state()) return
    if(on){
      opener=document.activeElement instanceof HTMLElement && !wall.contains(document.activeElement) ? document.activeElement : null
      focusOnOpen=focus
    }
    layout.show(on)
  }
  // Painted by the app (its layout()): the column shows or goes.
  function column(on){
    if(!wall || on===open) return
    open=on
    wall.hidden=!on
    if(on){
      note?.paint()
      view=port ? createDeckView({root:host,host:'column',port,controls:controls()}) : null
      paintSettings(); paintAir()
      if(focusOnOpen) focusWall()
      focusOnOpen=false
    }else{
      view?.destroy(); view=null
      paintAir()
      const back=restoreTo
      restoreTo=opener=null
      if(back?.isConnected && !back.closest('[hidden],[inert]')) back.focus()
    }
  }
  function toggle(){
    if(open && wall.checkVisibility()) return request(false)
    request(true,{focus:true})
  }
  addEventListener('keydown',e=>{
    if(!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || e.code!=='KeyB' || e.repeat) return
    if(document.querySelector('dialog[open]') || (!state() && !poppedOut())) return
    e.preventDefault()
    toggle()
  })

  engine.on('playing',list=>{ playing=list; paintAir() })
  engine.on('clips',value=>{ sounds=value.clips.length; paintAir() })
  // New, renamed and deleted sounds reach the engine through the deck's own
  // broadcast, whichever view changed them. One list per burst.
  let again=0
  port?.on((_,changed)=>{
    note?.paint()
    if(changed.lib && !again) again=setTimeout(()=>{ again=0; void engine.refresh() },150)
    if(changed.window && open && poppedOut()) layout.show(false)
  })

  const settings=mountSettings()
  paintSettings(); note?.paint()
  void engine.refresh()

  return {
    engine,
    get shown(){ return open },
    toggle,
    open:()=>request(true,{focus:true}),
    close:()=>request(false),
    column,
    setup:arg=>settings?.open(arg),
    // After every roster: the Board bug.
    update(){ if(state()) paintAir() },
    // Disconnect: stop everything and close the column.
    reset(){
      void engine.stopAll()
      column(false)
      tallyKey=''; playing=[]
      paintAir()
    },
  }
}
