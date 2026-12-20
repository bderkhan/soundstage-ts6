// Local Soundboard: the On Air Cart Wall as the right column's Sounds panel
// (shell-nav-ux-027 §3.4: Sounds, #channel, Stop all, ×; search, category
// chips, two-column carts, the two faders at the bottom), its edit and
// category dialogs, Settings > Soundboard, and the rack's Board bug
// (contract-026 §6.2, §6.7, §7.2). All sound work is ui/soundboard-engine.js;
// this file only renders and forwards the user's actions.
//
//   const board=createSoundboard({api, $, warn, state, voice, whisper, layout})
//   layout.show(on)  asks the app to open / close the Sounds column (the app
//                    owns the one right column and calls board.column(on))
//   board.column(on) paints the column open or closed (from the app only)
//   board.update()   after every roster (notes, Board bug, #channel)
//   board.reset()    on disconnect (stops clips, closes the column)
//   board.toggle() · board.open() · board.close() · board.engine
//
// Gesture rule: import(), drop(), update(), reorder(), setCategories(),
// remove(), export() and reveal() are called synchronously inside the click,
// key or drop handler (preload checks navigator.userActivation, and stages a
// trusted OS drop for that one task only).
// Nothing here renders emoji (D7) or uses markup strings: DOM nodes only.
import {icon} from './icons.js'
import {tally} from './tally.js'
import {hotkeys,bindFromEvent} from './hotkeys.js'
import {createSoundboardEngine} from './soundboard-engine.js'

const COLOR_NAMES={id1:'Peach',id2:'Sky',id3:'Lilac',id4:'Aqua',id5:'Rose',id6:'Bone'}
const COLORS=Object.keys(COLOR_NAMES)
const SLOTS=24
const FORMATS='WAV, OGG, OPUS, MP3, FLAC or M4A, up to 24 MB each'
const SHORTCUT={label:'Ctrl+Shift+B',aria:'Control+Shift+B'}
// Lucide paths this lane needs that ui/icons.js does not carry (one path each).
const EXTRA={search:'M21 21l-4.34-4.34M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0',square:'M6 6h12v12H6z'}
// Keys the system or other apps own, and keys that would block typing (same
// rules as Keybinds, checked here before a slot key is saved).
const RESERVED=new Set(['ctrl+KeyA','ctrl+KeyC','ctrl+KeyV','ctrl+KeyX','ctrl+KeyY','ctrl+KeyZ','alt+F4','meta+KeyL','Escape'])
const MODIFIER=/^(Control|Alt|Shift|Meta)(Left|Right)$/
const typing=code=>/^(Key[A-Z]|Digit\d|Numpad\d)$/.test(code) || ['Space','Enter','Tab','Backspace','Semicolon','Equal','Comma','Minus','Period','Slash','Backquote','BracketLeft','Backslash','BracketRight','Quote'].includes(code)
const ACTION_NAMES={ptt:'Push to talk',ptw:'Push to whisper',clip:'Clip That',sbStop:'Stop all sounds',mute:'Toggle mute',deafen:'Toggle deafen',away:'Toggle away'}
const actionName=a=>ACTION_NAMES[a] ?? (/^sb\d+$/.test(a)?`Soundboard slot ${a.slice(2)}`:/^ws\d$/.test(a)?hotkeys.whisperSetName(a):a)

// ---------- tiny DOM helpers ----------
function h(tag,props,...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(props||{})){
    if(v===undefined || v===null || v===false) continue
    if(k==='class') n.className=v
    else if(k==='text') n.textContent=v
    else if(k==='on') for(const [ev,fn] of Object.entries(v)) n.addEventListener(ev,fn)
    else if(k==='value' || k==='checked' || k==='disabled' || k==='hidden' || k==='tabIndex') n[k]=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  for(const kid of kids.flat()) if(kid!==null && kid!==undefined && kid!==false && kid!=='') n.append(kid)
  return n
}
function svg(name,cls=''){
  if(!EXTRA[name]){ const s=icon(name); if(cls) s.setAttribute('class','icon '+cls); return s }
  const ns='http://www.w3.org/2000/svg', s=document.createElementNS(ns,'svg'), p=document.createElementNS(ns,'path')
  s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('aria-hidden','true'); s.setAttribute('class','icon'+(cls?' '+cls:''))
  p.setAttribute('d',EXTRA[name]); s.append(p)
  return s
}
const btn=(text,cls,onclick,extra={})=>{
  const {ic,...rest}=extra
  return h('button',{type:'button',class:'oa-btn'+(cls?' '+cls:''),on:{click:onclick},...rest},ic?svg(ic):null,text?h('span',{text}):null)
}
const setText=(node,text)=>{ if(node && node.textContent!==text) node.textContent=text }
const setAttr=(node,name,value)=>{ if(value===null || value===undefined){ if(node.hasAttribute(name)) node.removeAttribute(name) } else if(node.getAttribute(name)!==String(value)) node.setAttribute(name,String(value)) }
// Keep children in this order without moving nodes already in place (a
// press that spans a render never loses its click, focus stays put).
function place(parent,nodes){
  let at=parent.firstChild
  for(const node of nodes){
    if(node===at){ at=at.nextSibling; continue }
    parent.insertBefore(node,at)
  }
  while(at){ const next=at.nextSibling; at.remove(); at=next }
}
// m:ss, rounded up so a clip never shows 0:00 while it still plays.
function clock(ms){
  if(!Number.isFinite(ms)) return '–'
  const s=Math.max(0,Math.ceil(ms/1000-0.001)), m=Math.floor(s/60)
  return m>=60 ? `${Math.floor(m/60)}:${String(m%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}` : `${m}:${String(s%60).padStart(2,'0')}`
}
function size(bytes){
  const n=Number(bytes)||0
  if(n<1024) return `${n} B`
  if(n<1024*1024) return `${Math.round(n/1024)} KB`
  if(n<1024**3) return `${(n/1024/1024).toFixed(1)} MB`
  return `${(n/1024**3).toFixed(2)} GB`
}
const seconds=ms=>Number.isFinite(ms) ? String(Math.round(ms/100)/10) : ''
// One short reason on an error cart; the full sentence is its title.
function shortReason(message){
  const m=String(message||'')
  if(/larger than|too big/i.test(m)) return 'Too big'
  if(/empty or too short/i.test(m)) return 'Empty file'
  if(/Already in your soundboard/i.test(m)) return 'Already added'
  if(/not a playable|could not be played|stopped unexpectedly/i.test(m)) return 'Corrupt file'
  if(/not a (real|WAV)/i.test(m)) return 'Not supported'
  if(/missing or was changed/i.test(m)) return 'File changed'
  if(/holds up to|is full/i.test(m)) return 'Soundboard full'
  if(/folder|device|shortcut|link/i.test(m)) return 'Not a sound file'
  return 'Not added'
}
const lengthOf=clip=>{
  const total=clip.durationMs
  if(!Number.isFinite(total)) return null
  return Math.max(0,(clip.trim?.endMs ?? total)-(clip.trim?.startMs ?? 0))
}
const slotOf=clip=>clip?.hotkey ? Number(clip.hotkey.slice(3)) : 0
const sameBind=(a,b)=>!!a && !!b && a.type===b.type && (a.type==='mouse' ? a.button===b.button : a.code===b.code && [...a.mods].sort().join()===[...b.mods].sort().join())
const comboOf=b=>b.type==='mouse' ? 'm'+b.button : [...b.mods,b.code].join('+')

// Reasons from the engine, in On Air words (contract §7.2). preview = the
// clip still plays, only for you.
const NOTES={
  muted:{icon:'mute',text:"You're muted. Sounds play only to you."},
  talkPower:{icon:'triangle-alert',text:"This channel needs talk power, so others won't hear sounds."},
  away:{icon:'triangle-alert',text:"You're away, so the server doesn't pass on your audio. Sounds play only to you."},
  micOff:{icon:'triangle-alert',text:'Your microphone is still starting. Sounds play only to you.'},
  codec:{icon:'triangle-alert',text:"This channel doesn't use Opus voice, so others won't hear sounds."},
  deafened:{icon:'triangle-alert',text:"You're deafened. Undeafen to play sounds."},
  whispering:{icon:'triangle-alert',text:'Sounds stop while you whisper.'},
}

export function createSoundboard({api=window.stage,$=id=>document.getElementById(id),warn=()=>{},state=()=>null,voice=()=>null,whisper=()=>null,layout={show:()=>{}}}={}){
  const engine=createSoundboardEngine({api,voice,state,whisper})
  const wall=$('soundboard')
  let lib=engine.library, playing=[], reason=null, offReason=null, open=false, tab='all', query=''
  let errors=[], errorSeq=0, adding=0, checking=null, tallyKey='', statusTimer=0, menu=null
  const failed=new Map()       // clip id -> playback error message
  const carts=new Map()        // clip id -> cart node (reused across renders)
  const fills=new Map()        // clip id -> {playId, node, anim}
  const progressAt=new Map()   // playId -> last position (ms) from 'progress'
  const settingsViews=new Set()// settings-bound controls that follow engine.settings
  const GESTURE_MSG='Select the button again to continue.'
  const lib$={}                // Settings > Soundboard nodes (mountSettings)
  const invalid=(node,bad)=>{ if(bad) node.setAttribute('aria-invalid','true'); else node.removeAttribute('aria-invalid') }

  // =====================================================================
  // Cart wall
  // =====================================================================
  const title=h('h2',{class:'sbTitle',id:'sbTitle',text:'Sounds'})
  const context=h('small',{class:'sbContext',id:'sbContext'})
  const closeBtn=h('button',{type:'button',class:'oa-icbtn sbClose',id:'sbClose','aria-label':`Close sounds (${SHORTCUT.label})`,title:`Close sounds (${SHORTCUT.label})`},svg('close'))
  const tabs=h('div',{class:'sbTabs',role:'tablist','aria-label':'Sound categories'})
  const more=h('button',{type:'button',class:'sbTab sbMore','aria-haspopup':'menu','aria-expanded':'false',hidden:true},h('span',{text:'More'}),svg('down'))
  const search=h('input',{type:'search',id:'sbSearch',placeholder:'Search sounds','aria-label':'Search sounds',autocomplete:'off',spellcheck:'false',maxlength:'40'})
  const searchBox=h('label',{class:'oa-input sbSearch'},svg('search'),search)
  // Quiet (is-idle, aria-disabled) until a sound plays; red while on air.
  const stopAll=h('button',{type:'button',class:'oa-stopall sbStopAll is-idle',id:'sbStopAll','aria-keyshortcuts':'Escape','aria-disabled':'true',title:'Stop all sounds (Esc)'},svg('square'),h('span',{text:'Stop all'}))
  const head=h('header',{class:'sn-colhd sbHead'},title,context,stopAll,closeBtn)
  const grid=h('div',{class:'sbGrid sn-carts',id:'sbGrid',role:'group','aria-label':'Sounds'})
  const addCart=h('button',{type:'button',class:'oa-cart is-add sbAdd',id:'sbAdd','aria-label':'Add sounds from your PC'},svg('plus'),h('span',{class:'sbAddText',text:'Add sounds'}))
  const emptyAdd=btn('Add sounds','oa-btn--primary',()=>importSounds(emptyAdd),{ic:'plus',id:'sbEmptyAdd'})
  const empty=h('div',{class:'oa-empty sbEmpty',id:'sbEmpty',hidden:true},
    h('h3',{text:'No sounds yet'}),
    h('p',{class:'sbEmptyText',text:'Add audio files from your PC, or drop them here. They stay on this PC, up to 256 sounds.'}),
    h('p',{class:'sbFormats',text:FORMATS}),
    emptyAdd)
  const noMatch=h('p',{class:'sbNoMatch',hidden:true})
  const note=h('div',{class:'oa-note sbNote',id:'sbNote',role:'status',hidden:true})
  const status=h('p',{class:'sbStatus',id:'sbStatus',role:'status','aria-live':'polite'})
  const faders={broadcast:fader('broadcast','Channel','How loud sounds are for everyone in the channel'),monitor:fader('monitor','Just me','How loud you hear sounds yourself')}
  const usageLine=h('span',{class:'sbUsage',text:'Up to 256 sounds, on this PC.'})
  // The status line sits at the end of the mix row in place of the storage
  // line while it has something to say (no layout shift under the grid).
  const mix=h('div',{class:'sbMix sn-mix'},faders.broadcast.root,faders.monitor.root,h('div',{class:'sbMixLine'},status,usageLine))
  const body=h('div',{class:'sn-sounds sbBody'},searchBox,h('div',{class:'sbTabRow'},tabs,more),note,grid,empty,noMatch,mix)
  wall?.replaceChildren(head,body)
  wall?.setAttribute('aria-labelledby','sbTitle')
  closeBtn.addEventListener('click',()=>{ restoreTo=opener ?? $('snSounds'); layout.show(false) })

  function fader(key,label,hint){
    const input=h('input',{type:'range',class:'sbRange',min:'0',max:'100',step:'5',id:'sbFader-'+key,'aria-label':`${label} volume`,title:hint})
    const out=h('output',{for:input.id,class:'sbOut'})
    input.addEventListener('input',()=>{ engine.set({[key]:Number(input.value)}) })
    const root=h('label',{class:'sbFader'},h('span',{text:label}),input,out)
    const view={root,input,out,key}
    settingsViews.add(view)
    return view
  }
  function paintSettings(){
    const s=engine.settings
    for(const v of settingsViews){
      if(v.key==='broadcast' || v.key==='monitor'){
        if(document.activeElement!==v.input && v.input.value!==String(s[v.key])) v.input.value=String(s[v.key])
        setText(v.out,`${s[v.key]}%`)
        v.input.setAttribute('aria-valuetext',`${s[v.key]}%`)
      } else v.paint?.(s)
    }
  }

  // ---------- library state ----------
  const visible=()=>lib.clips.filter(c=>(tab==='all' || c.category===tab) && (!query || c.name.toLocaleLowerCase().includes(query)))
  const colorOf=clip=>{
    if(clip.color) return clip.color
    const i=lib.categories.indexOf(clip.category)
    return i>=0 ? COLORS[i%COLORS.length] : null
  }
  const prefs=()=>hotkeys.prefs
  function keyLabel(clip,p=prefs()){
    const n=slotOf(clip)
    if(!n) return ''
    const bind=p.binds?.['sb'+n]?.global
    return bind ? hotkeys.label(bind) : `Slot ${n}`
  }
  const playsOf=id=>playing.filter(p=>p.id===id && !p.stopping)
  const onAir=()=>playing.some(p=>p.tx && !p.stopping)

  // ---------- render ----------
  function cartFor(clip){
    let node=carts.get(clip.id)
    if(!node){
      node=h('button',{type:'button',class:'oa-cart sbCart','data-id':clip.id},
        h('b',{class:'sbName'}),
        h('span',{class:'t'},h('span',{class:'sbTime'}),h('small',{class:'sbKey'})))
      carts.set(clip.id,node)
    }
    return node
  }
  function paintCart(node,clip,p){
    const [name,line]=node.children, [time,key]=line.children
    const live=playsOf(clip.id), last=live.at(-1), err=failed.get(clip.id)
    const isChecking=!!checking?.ids.has(clip.id)
    const tx=!!last?.tx, local=!!last && !tx
    node.classList.toggle('is-onair',tx)
    node.classList.toggle('is-local',local)
    node.classList.toggle('is-err',!last && !!err)
    node.classList.toggle('is-checking',!!isChecking)
    const color=colorOf(clip)
    if(color) node.style.setProperty('--cat',`var(--oa-${color})`); else node.style.removeProperty('--cat')
    setText(name,clip.name)
    const len=lengthOf(clip), label=keyLabel(clip,p)
    if(last){
      const pos=progressAt.get(last.playId) ?? 0
      setText(time,'-'+clock((last.durationMs ?? len ?? 0)-pos))
      setText(key,tx?label:'Only you')
    }else if(isChecking){
      setText(time,'Checking'); setText(key,'')
    }else if(err){
      setText(time,shortReason(err)); setText(key,'')
    }else{
      setText(time,clock(len)); setText(key,label)
    }
    let rule=node.querySelector(':scope>.oa-load')
    if(isChecking){
      if(!rule){ rule=h('span',{class:'oa-load sbRule','aria-hidden':'true'},h('i')); node.append(rule) }
      rule.firstChild.style.width=`${Math.round(checking.fraction()*100)}%`
    }else rule?.remove()
    const what=last ? (tx?'on air, playing to the channel':'playing only for you') : isChecking ? 'checking the file' : err ? `can't play: ${err}` : clock(len)
    setAttr(node,'aria-label',[clip.name,what,label && !local ? `key ${label}` : ''].filter(Boolean).join(', '))
    setAttr(node,'title',err && !last ? err : `${clip.name}. Click to play${tx?' again':''}. Right-click for options.`)
    paintFill(node,clip,last)
  }
  // On air / only you: a 4 px bar driven by one WAAPI scaleX animation
  // (duration = what is left), compositor only, no per-frame JS (§8).
  function paintFill(node,clip,last){
    const have=fills.get(clip.id)
    if(!last || !Number.isFinite(last.durationMs ?? lengthOf(clip))){
      if(have){ have.anim?.cancel(); have.node.remove(); fills.delete(clip.id) }
      return
    }
    if(have?.playId===last.playId && have.node.isConnected) return
    if(have){ have.anim?.cancel(); have.node.remove() }
    const total=last.durationMs ?? lengthOf(clip), pos=Math.min(total,progressAt.get(last.playId) ?? Math.max(0,Date.now()-last.startedAt))
    const bar=h('i',{class:'fill','aria-hidden':'true'})
    node.append(bar)
    const from=total ? pos/total : 1
    bar.style.transform=`scaleX(${from})`
    const anim=total-pos>0 ? bar.animate([{transform:`scaleX(${from})`},{transform:'scaleX(1)'}],{duration:total-pos,easing:'linear',fill:'forwards'}) : null
    fills.set(clip.id,{playId:last.playId,node:bar,anim})
  }
  function errorCart(e){
    if(!e.node){
      e.node=h('button',{type:'button',class:'oa-cart is-err sbCart sbErr','data-err':String(e.key)},
        h('b',{class:'sbName',text:e.name}),h('span',{class:'t'},h('span',{class:'sbTime sbReason',text:shortReason(e.error)}),h('small',{class:'sbKey',text:''})))
      e.node.title=`${e.error} Select to dismiss.`
      e.node.setAttribute('aria-label',`${e.name} was not added: ${e.error} Select to dismiss.`)
    }
    return e.node
  }
  function renderGrid(){
    if(!wall) return
    const p=prefs(), list=visible()
    for(const id of [...carts.keys()]) if(!lib.clips.some(c=>c.id===id)){ carts.get(id).remove(); carts.delete(id); fills.get(id)?.anim?.cancel(); fills.delete(id); failed.delete(id) }
    const nodes=list.map(c=>{ const n=cartFor(c); paintCart(n,c,p); return n })
    const isEmpty=!lib.clips.length && !errors.length && !adding
    empty.hidden=!isEmpty
    grid.hidden=isEmpty
    noMatch.hidden=isEmpty || !!list.length || !lib.clips.length || (!query && tab==='all')
    setText(noMatch,query ? `No sounds match “${search.value.trim()}”.` : 'No sounds in this category yet. Right-click a sound and choose Edit to add it.')
    setText(addCart.lastChild,adding ? 'Adding…' : 'Add sounds')
    addCart.setAttribute('aria-busy',String(!!adding))
    if(!isEmpty) place(grid,[...nodes,...errors.map(errorCart),addCart])
    roving()
  }
  function renderTabs(){
    const want=[['all',`All ${lib.clips.length}`],...lib.categories.map(c=>[c,c])]
    if(tab!=='all' && !lib.categories.includes(tab)) tab='all'
    const have=new Map([...tabs.children].map(n=>[n.dataset.tab,n]))
    const nodes=want.map(([key,label])=>{
      let n=have.get(key)
      if(!n){ n=h('button',{type:'button',class:'sbTab',role:'tab','data-tab':key}); n.addEventListener('click',()=>chooseTab(key)) }
      setText(n,label)
      setAttr(n,'aria-selected',String(key===tab))
      n.tabIndex=key===tab?0:-1
      return n
    })
    place(tabs,nodes)
    overflow()
  }
  // Tabs that wrap out of the one visible row go into the More menu (§7.2).
  function overflow(){
    if(!wall || wall.hidden) return
    const list=[...tabs.children], top=list[0]?.offsetTop ?? 0
    let any=false, chosenHidden=false
    for(const t of list){
      const out=t.offsetTop>top+2
      t.inert=out
      if(out){ any=true; if(t.dataset.tab===tab) chosenHidden=true }
    }
    more.hidden=!any
    more.classList.toggle('is-sel',chosenHidden)
    setAttr(more,'aria-label',chosenHidden ? `More categories, ${tab} selected` : 'More categories')
  }
  new ResizeObserver(()=>overflow()).observe(tabs)
  function chooseTab(key){
    tab=key
    renderTabs(); renderGrid()
  }
  more.addEventListener('click',()=>{
    const hidden=[...tabs.children].filter(t=>t.inert)
    openMenu(more,hidden.map(t=>({label:t.textContent,checked:t.dataset.tab===tab,run:()=>{ chooseTab(t.dataset.tab); more.focus() }})),'More categories')
  })
  tabs.addEventListener('keydown',e=>{
    const list=[...tabs.children].filter(t=>!t.inert), i=list.indexOf(document.activeElement)
    const next={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:list.length-1}[e.key]
    if(i<0 || next===undefined) return
    e.preventDefault()
    const t=list[(next+list.length)%list.length]
    chooseTab(t.dataset.tab); t.focus()
  })
  search.addEventListener('input',()=>{ query=search.value.trim().toLocaleLowerCase(); renderGrid() })
  search.addEventListener('keydown',e=>{ if(e.key==='Escape' && search.value){ e.preventDefault(); e.stopPropagation(); search.value=''; query=''; renderGrid() } })

  function paintPlaying(){
    const busy=playing.some(p=>!p.stopping)
    stopAll.classList.toggle('is-onair',onAir())
    stopAll.classList.toggle('is-idle',!busy)
    setAttr(stopAll,'aria-disabled',busy?null:'true')
    setAttr(stopAll,'aria-label',onAir()?'Stop all sounds, on air now':busy?'Stop all sounds':'Stop all sounds (nothing is playing)')
    const p=prefs()
    for(const c of lib.clips){ const n=carts.get(c.id); if(n?.isConnected) paintCart(n,c,p) }
    paintButtons(); paintTally()
  }
  function paintNote(){
    const n=reason && NOTES[reason]
    note.hidden=!n
    if(!n) return
    if(note.dataset.reason!==reason){
      note.dataset.reason=reason
      note.replaceChildren(svg(n.icon),h('span',{text:n.text}))
    }
  }
  // One status line in the wall and one in Settings > Soundboard.
  function say(text,ms=6000){
    clearTimeout(statusTimer)
    setText(status,text); setText(lib$.status,text)
    if(text && ms) statusTimer=setTimeout(()=>{ setText(status,''); setText(lib$.status,'') },ms)
  }

  // ---------- engine events ----------
  engine.on('clips',value=>{
    lib=value
    if(checking) checking.seen(value)
    renderTabs(); renderGrid(); paintTally(); paintLibrary()
  })
  engine.on('playing',list=>{
    playing=list
    for(const id of [...progressAt.keys()]) if(!list.some(p=>p.playId===id)) progressAt.delete(id)
    for(const p of list) if(!p.stopping) failed.delete(p.id)
    paintPlaying()
  })
  engine.on('progress',list=>{
    for(const p of list){
      progressAt.set(p.playId,p.positionMs)
      const node=carts.get(p.id), last=playsOf(p.id).at(-1)
      if(node?.isConnected && last?.playId===p.playId) setText(node.querySelector('.sbTime'),'-'+clock((p.durationMs ?? 0)-p.positionMs))
    }
  })
  engine.on('error',({id,message})=>{
    if(id && lib.clips.some(c=>c.id===id)){ failed.set(id,message); renderGrid() }
    say(message)
  })
  engine.on('settings',paintSettings)
  const onReason=r=>{ reason=r?.reason ?? null; paintNote() }

  // ---------- play / stop ----------
  let suppressClick=false
  function play(id,opts){
    void engine.play(id,opts).then(r=>{
      if(r?.error){
        if(r.reason==='cooldown') say(`Wait a moment before the next sound${r.retryInMs?` (${Math.ceil(r.retryInMs/100)/10} s)`:''}.`,2500)
        else if(!NOTES[r.reason]) say(r.error)
        else{ reason=r.reason; paintNote() }
      }
    })
  }
  grid.addEventListener('click',e=>{
    if(suppressClick){ suppressClick=false; return }
    const err=e.target.closest('.sbErr')
    if(err){ errors=errors.filter(x=>String(x.key)!==err.dataset.err); renderGrid(); return }
    if(e.target.closest('.sbAdd')) return importSounds(addCart)
    const cart=e.target.closest('.sbCart[data-id]')
    if(cart) play(cart.dataset.id)
  })
  stopAll.addEventListener('click',()=>{ void engine.stopAll() })
  wall?.addEventListener('keydown',e=>{
    if(e.key!=='Escape' || e.defaultPrevented || menu) return
    e.preventDefault(); e.stopPropagation()
    if(playing.some(p=>!p.stopping)){ void engine.stopAll(); say('Stopped all sounds.',2000) }
    else { restoreTo=opener; layout.show(false) }
  })

  // ---------- keyboard: roving focus, reorder, menu ----------
  function roving(){
    const list=[...grid.children].filter(n=>n.matches('button'))
    if(!list.length) return
    const current=list.find(n=>n.tabIndex===0 && n.isConnected) ?? list[0]
    for(const n of list) n.tabIndex=n===current?0:-1
  }
  function columns(list){
    const top=list[0]?.offsetTop
    const n=list.findIndex(x=>x.offsetTop!==top)
    return n<0 ? list.length : n
  }
  grid.addEventListener('focusin',e=>{
    const t=e.target.closest('button')
    if(!t) return
    for(const n of grid.children) if(n.matches('button')) n.tabIndex=n===t?0:-1
  })
  grid.addEventListener('keydown',e=>{
    const cart=e.target.closest('button')
    if(!cart) return
    const list=[...grid.children].filter(n=>n.matches('button')), i=list.indexOf(cart)
    if(e.altKey && cart.dataset.id && (e.key==='ArrowLeft' || e.key==='ArrowRight')){
      e.preventDefault()
      return moveBy(cart.dataset.id,e.key==='ArrowLeft'?-1:1)
    }
    if((e.key==='F10' && e.shiftKey) || e.key==='ContextMenu'){
      e.preventDefault()
      const r=cart.getBoundingClientRect()
      return cart.dataset.id ? cartMenu(cart.dataset.id,{x:r.left+8,y:r.bottom-4},cart) : wallMenu({x:r.left+8,y:r.bottom-4},cart)
    }
    if(e.key==='F2' && cart.dataset.id){ e.preventDefault(); return editClip(cart.dataset.id,cart) }
    if(e.altKey || e.ctrlKey || e.metaKey) return
    const cols=columns(list)
    const next={ArrowRight:i+1,ArrowLeft:i-1,ArrowDown:i+cols,ArrowUp:i-cols,Home:0,End:list.length-1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    list[Math.max(0,Math.min(list.length-1,next))]?.focus()
  })
  // Move one clip among the visible ones: the new full order goes to main
  // in this keydown (it carries the user activation).
  function moveBy(id,delta){
    const shown=visible().map(c=>c.id), i=shown.indexOf(id), j=i+delta
    if(i<0 || j<0 || j>=shown.length) return
    reorder(id,shown[j],delta<0?'before':'after')
  }
  function reorder(id,target,where){
    if(id===target) return
    const ids=lib.clips.map(c=>c.id).filter(x=>x!==id), at=ids.indexOf(target)
    if(at<0) return
    ids.splice(where==='before'?at:at+1,0,id)
    const request=engine.reorder(ids)
    void request.then(r=>{
      if(r?.error) say(r.error)
      else{ const node=carts.get(id); node?.focus(); const clip=lib.clips.find(c=>c.id===id); say(`Moved ${clip?.name ?? 'the sound'} to position ${lib.clips.findIndex(c=>c.id===id)+1}.`,2500) }
    })
  }
  // Pointer drag to reorder (6 px threshold, so a click still plays). Where
  // the sound will land is a dashed slot in the grid and the carts reflow
  // around it (S1: never a bar on one edge).
  let drag=null
  const slot=h('div',{class:'oa-cart is-slot sbSlot','aria-hidden':'true'})
  grid.addEventListener('pointerdown',e=>{
    const cart=e.button===0 && e.target.closest('.sbCart[data-id]')
    drag=cart ? {id:cart.dataset.id,node:cart,x:e.clientX,y:e.clientY,pointer:e.pointerId,active:false,target:null} : null
  })
  grid.addEventListener('pointermove',e=>{
    if(!drag || e.pointerId!==drag.pointer) return
    if(!drag.active){
      if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6) return
      drag.active=true
      try { drag.node.setPointerCapture(e.pointerId) } catch { /* released */ }
      drag.node.classList.add('is-drag')
    }
    const hit=document.elementFromPoint(e.clientX,e.clientY)
    // Over the slot itself: keep it where it is (no jitter while it reflows).
    if(hit?.closest('.sbSlot')) return
    const over=hit?.closest('.sbCart[data-id]')
    if(!over || over===drag.node){ drag.target=null; slot.remove(); return }
    const r=over.getBoundingClientRect(), where=e.clientX<r.left+r.width/2 ? 'before' : 'after'
    if(drag.target?.node===over && drag.target.where===where) return
    if(where==='before') over.before(slot); else over.after(slot)
    drag.target={node:over,where}
  })
  const endDrag=commit=>e=>{
    if(!drag || e.pointerId!==drag.pointer) return
    const d=drag
    drag=null
    if(!d.active) return
    d.node.classList.remove('is-drag')
    slot.remove()
    suppressClick=true
    setTimeout(()=>{ suppressClick=false },0)
    if(commit && d.target) reorder(d.id,d.target.node.dataset.id,d.target.where)
  }
  grid.addEventListener('pointerup',endDrag(true))
  grid.addEventListener('pointercancel',endDrag(false))
  grid.addEventListener('contextmenu',e=>{
    e.preventDefault()
    const cart=e.target.closest('.sbCart[data-id]')
    if(cart) cartMenu(cart.dataset.id,{x:e.clientX,y:e.clientY},cart)
    else wallMenu({x:e.clientX,y:e.clientY},e.target.closest('button') || grid)
  })

  // ---------- menus (popover, role=menu) ----------
  function openMenu(anchor,items,label,at=null){
    closeMenu()
    const list=items.filter(Boolean)
    if(!list.length) return
    const m=h('div',{class:'sbMenu',role:'menu','aria-label':label,popover:'auto'})
    const buttons=list.map(item=>{
      const b=h('button',{type:'button',role:item.checked===undefined?'menuitem':'menuitemradio',class:'sbMenuItem'+(item.quiet?' is-quiet':''),disabled:item.disabled,title:item.title},h('span',{text:item.label}),item.hint?h('small',{text:item.hint}):null)
      if(item.checked!==undefined) b.setAttribute('aria-checked',String(!!item.checked))
      b.addEventListener('click',()=>{ const fn=item.run; closeMenu(false); fn?.() })
      return b
    })
    m.append(...buttons)
    m.addEventListener('keydown',e=>{
      // Esc closes only the menu (app.js would otherwise leave the call view).
      if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); closeMenu(true); return }
      if(e.key==='Tab'){ closeMenu(false); return }
      const live=buttons.filter(b=>!b.disabled), i=live.indexOf(document.activeElement)
      const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:live.length-1}[e.key]
      if(next===undefined) return
      e.preventDefault(); live[(next+live.length)%live.length]?.focus()
    })
    // Light dismiss (Esc, a click elsewhere) closes it like closeMenu().
    m.addEventListener('toggle',e=>{ if(e.newState==='closed' && menu?.node===m) closeMenu(true) })
    document.body.append(m)
    menu={node:m,anchor}
    if(anchor===more) more.setAttribute('aria-expanded','true')
    m.showPopover()
    const box=m.getBoundingClientRect(), r=at ? {left:at.x,bottom:at.y,top:at.y} : anchor.getBoundingClientRect()
    let x=Math.min(r.left,innerWidth-box.width-8), y=r.bottom+4
    if(y+box.height>innerHeight-8) y=Math.max(8,(r.top ?? y)-box.height-4)
    m.style.left=`${Math.max(8,Math.round(x))}px`; m.style.top=`${Math.round(y)}px`
    buttons.find(b=>!b.disabled)?.focus()
  }
  function closeMenu(restore=true){
    if(!menu) return
    const {node,anchor}=menu
    menu=null
    if(anchor===more) more.setAttribute('aria-expanded','false')
    if(node.matches(':popover-open')) node.hidePopover()
    node.remove()
    if(restore && anchor?.isConnected && !anchor.closest('[hidden],[inert]')) anchor.focus()
  }
  function cartMenu(id,at,anchor){
    const clip=lib.clips.find(c=>c.id===id)
    if(!clip) return
    const shown=visible().map(c=>c.id), i=shown.indexOf(id)
    openMenu(anchor,[
      {label:'Play',run:()=>play(id)},
      {label:'Play only for me',run:()=>play(id,{local:true})},
      {label:'Edit…',hint:'F2',run:()=>editClip(id,anchor)},
      {label:'Move left',hint:'Alt+Left',disabled:i<=0,run:()=>moveBy(id,-1)},
      {label:'Move right',hint:'Alt+Right',disabled:i<0 || i>=shown.length-1,run:()=>moveBy(id,1)},
      {label:'Export…',run:()=>exportClip(id)},
      {label:'Show in folder',run:()=>reveal(id)},
      {label:'Delete…',run:()=>editClip(id,anchor,{confirmDelete:true})},
    ],`${clip.name} options`,at)
  }
  function wallMenu(at,anchor){
    openMenu(anchor,[
      {label:'Add sounds…',run:()=>importSounds(addCart)},
      {label:'Manage categories…',run:()=>manageCategories(anchor)},
      {label:'Soundboard settings',run:()=>openSettings()},
    ],'Soundboard options',at)
  }

  // ---------- import / drop ----------
  // Importing: clips that arrive during an import or drop show "Checking"
  // until the engine's decode check of the whole batch is done (it checks
  // them in order; each one it finishes is re-emitted, which moves the rule).
  function trackChecking(){
    const known=new Set(lib.clips.map(c=>c.id)), ids=new Set(), done=new Set(), last=new Map()
    checking={ids,
      seen(v){
        for(const c of v.clips){
          if(known.has(c.id)) continue
          const sig=`${c.analyzed}|${c.durationMs}|${c.loudness}|${c.lufsGain}|${c.peak}`
          if(!ids.has(c.id)) ids.add(c.id)
          else if(last.get(c.id)!==sig) done.add(c.id)   // its check wrote a report
          last.set(c.id,sig)
        }
      },
      fraction(){ return ids.size ? Math.max(0.08,done.size/ids.size) : 0 }}
  }
  function finished(r,label){
    adding=Math.max(0,adding-1)
    if(!adding){
      const was=checking?.ids
      checking=null
      for(const id of was ?? []){ const n=carts.get(id), c=lib.clips.find(x=>x.id===id); if(n && c) paintCart(n,c,prefs()) }
    }
    if(r?.error){ say(r.error===GESTURE_MSG ? 'Select Add sounds again to continue.' : /one file at a time/i.test(r.error) ? 'Drop one file at a time, or use Add sounds to pick several.' : r.error); renderGrid(); return }
    const added=r?.value?.added ?? [], refused=r?.value?.refused ?? []
    for(const x of refused) errors.push({key:++errorSeq,name:x.name,error:x.error})
    if(errors.length>12) errors=errors.slice(-12)
    renderTabs(); renderGrid()
    if(added.length || refused.length) say([added.length ? `Added ${added.length===1 ? `“${added[0].name}”` : `${added.length} sounds`}.` : '',refused.length ? `${refused.length} ${refused.length===1?'file was':'files were'} not added.` : ''].filter(Boolean).join(' '),8000)
    else if(label==='import') say('No sounds added.',3000)
    const first=added[0] && carts.get(added[0].id)
    if(first?.isConnected && wall.contains(document.activeElement)) first.focus()
  }
  // Click handler: engine.import() runs synchronously here (the Open dialog
  // needs this click's user activation).
  function importSounds(){
    if(adding) return say('Still adding the last sounds…',3000)
    const request=engine.import()
    adding++; trackChecking()
    say('Choose sounds to add…',0)
    renderGrid()
    void request.then(r=>finished(r,'import'),()=>finished({error:'Could not add sounds.'}))
  }
  // Drop zone: the whole wall. dragover must be cancelled for files so the
  // drop happens here; the drop stays here (the channel Files upload never
  // sees it) and engine.drop() runs synchronously inside this handler.
  const hasFiles=e=>[...(e.dataTransfer?.types ?? [])].includes('Files')
  let dragDepth=0
  wall?.addEventListener('dragenter',e=>{ if(!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); dragDepth++; wall.classList.add('is-dropping') })
  wall?.addEventListener('dragover',e=>{ if(!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect='copy' })
  wall?.addEventListener('dragleave',e=>{ if(!hasFiles(e)) return; e.stopPropagation(); if(--dragDepth<=0){ dragDepth=0; wall.classList.remove('is-dropping') } })
  wall?.addEventListener('drop',e=>{
    if(!hasFiles(e)) return
    e.preventDefault(); e.stopPropagation()
    dragDepth=0; wall.classList.remove('is-dropping')
    const count=e.dataTransfer.files.length
    const request=engine.drop()
    adding++; trackChecking()
    say(count>1 ? 'Checking…' : 'Checking the dropped file…',0)
    renderGrid()
    void request.then(r=>finished(r,'drop'),()=>finished({error:'Could not add that file.'}))
  })

  function exportClip(id){
    const request=engine.export(id)
    void request.then(r=>{
      if(r?.error) say(r.error===GESTURE_MSG ? 'Select Export again to continue.' : r.error)
      else if(r?.value) say(`Exported ${r.value.name}, ${size(r.value.bytes)}.`)
    })
    return request
  }
  function reveal(id){
    const request=engine.reveal(id)
    void request.then(r=>{ if(r?.error) say(r.error===GESTURE_MSG ? 'Select Show in folder again to continue.' : r.error) })
    return request
  }

  // =====================================================================
  // Edit dialog (name, category, colour, volume, trim, slot + key,
  // no-overlap, export, show in folder, two-step delete)
  // =====================================================================
  let edit=null
  function editDialog(){
    if(edit) return edit
    const d=h('dialog',{class:'sbDialog',id:'sbEdit','aria-labelledby':'sbEditTitle'})
    const f={}
    f.title=h('h2',{id:'sbEditTitle',text:'Edit sound'})
    f.meta=h('p',{class:'sbMeta'})
    f.name=h('input',{id:'sbEditName',maxlength:'40',autocomplete:'off',spellcheck:'false'})
    f.nameErr=h('p',{class:'oa-err',hidden:true,id:'sbEditNameErr'})
    f.category=h('select',{id:'sbEditCategory'})
    f.newCategory=h('input',{id:'sbEditNewCategory',maxlength:'24',placeholder:'New category name',autocomplete:'off','aria-label':'New category name',hidden:true})
    f.swatches=h('div',{class:'sbSwatches',role:'radiogroup','aria-labelledby':'sbEditColorLabel'})
    for(const c of ['',...COLORS]){
      const s=h('button',{type:'button',role:'radio',class:'sbSwatch'+(c?'':' is-auto'),'data-color':c,'aria-label':c?COLOR_NAMES[c]:'Automatic, from the category',title:c?COLOR_NAMES[c]:'Automatic'},c?null:h('span',{text:'Auto'}))
      if(c) s.style.setProperty('--sw',`var(--oa-${c})`)
      s.addEventListener('click',()=>pickColor(c))
      f.swatches.append(s)
    }
    f.swatches.addEventListener('keydown',e=>{
      const list=[...f.swatches.children], i=list.indexOf(document.activeElement)
      const next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:list.length-1}[e.key]
      if(i<0 || next===undefined) return
      e.preventDefault(); const t=list[(next+list.length)%list.length]; pickColor(t.dataset.color); t.focus()
    })
    f.volume=h('input',{type:'range',class:'sbRange',id:'sbEditVolume',min:'0',max:'200',step:'5'})
    f.volumeOut=h('output',{for:'sbEditVolume',class:'sbOut'})
    f.volume.addEventListener('input',()=>{ setText(f.volumeOut,`${f.volume.value}%`); f.volume.setAttribute('aria-valuetext',`${f.volume.value}%`) })
    f.start=h('input',{type:'number',id:'sbEditStart',min:'0',step:'0.1',inputmode:'decimal'})
    f.end=h('input',{type:'number',id:'sbEditEnd',min:'0',step:'0.1',inputmode:'decimal',placeholder:'End'})
    f.trimErr=h('p',{class:'oa-err',hidden:true,id:'sbEditTrimErr'})
    f.slot=h('select',{id:'sbEditSlot'})
    f.keyRow=h('div',{class:'sbKeyRow'})
    f.noOverlap=h('input',{type:'checkbox',id:'sbEditNoOverlap'})
    f.status=h('p',{class:'sbDialogStatus',role:'status'})
    f.confirm=h('div',{class:'sbConfirm',hidden:true,role:'group','aria-labelledby':'sbConfirmText'})
    f.confirmText=h('p',{id:'sbConfirmText'})
    f.keep=btn('Keep it','',()=>{ f.confirm.hidden=true; f.del.hidden=false; f.del.focus() },{id:'sbEditKeep'})
    f.reallyDelete=btn('Delete','oa-btn--outline',()=>deleteNow(),{id:'sbEditDeleteConfirm',ic:'close'})
    f.confirm.append(f.confirmText,h('div',{class:'sbRowBtns'},f.keep,f.reallyDelete))
    f.export=btn('Export…','oa-btn--sm',()=>exportClip(edit.id),{id:'sbEditExport',ic:'download'})
    f.reveal=btn('Show in folder','oa-btn--sm',()=>reveal(edit.id),{id:'sbEditReveal',ic:'folder'})
    f.del=btn('Delete…','oa-btn--sm oa-btn--quiet',()=>askDelete(),{id:'sbEditDelete'})
    f.preview=btn('Preview','oa-btn--sm',()=>save({preview:true}),{id:'sbEditPreview',title:'Saves your changes and plays the sound only for you'})
    f.cancel=btn('Cancel','',()=>d.close('cancel'),{id:'sbEditCancel'})
    f.save=btn('Save','oa-btn--primary',()=>save(),{id:'sbEditSave'})
    f.category.addEventListener('change',()=>{ f.newCategory.hidden=f.category.value!=='\u0000new'; if(!f.newCategory.hidden) f.newCategory.focus(); paintSwatches() })
    f.slot.addEventListener('change',()=>paintKey())
    d.append(
      h('div',{class:'sbDialogHead'},f.title,h('button',{type:'button',class:'oa-icbtn sbX','aria-label':'Close',on:{click:()=>d.close('cancel')}},svg('close'))),
      f.meta,
      h('div',{class:'sbForm'},
        h('label',{class:'sbField sbWide'},h('span',{text:'Name'}),f.name),f.nameErr,
        h('div',{class:'sbField'},h('label',{for:'sbEditCategory',text:'Category'}),f.category,f.newCategory),
        h('div',{class:'sbField'},h('span',{class:'sbLabel',id:'sbEditColorLabel',text:'Colour'}),f.swatches),
        h('label',{class:'sbField sbWide sbVol'},h('span',{text:'Volume'}),h('span',{class:'sbInline'},f.volume,f.volumeOut)),
        h('div',{class:'sbField sbWide'},h('span',{class:'sbLabel',text:'Trim'}),
          h('div',{class:'sbTrim'},h('label',{class:'sbMini'},h('span',{text:'Start, s'}),f.start),h('label',{class:'sbMini'},h('span',{text:'End, s'}),f.end),f.preview),
          f.trimErr),
        h('div',{class:'sbField sbWide'},h('label',{for:'sbEditSlot',text:'Hotkey slot'}),h('div',{class:'sbSlotRow'},f.slot,f.keyRow)),
        h('label',{class:'sbCheck sbWide'},f.noOverlap,h('span',{},h('span',{text:"Restart instead of overlapping"}),h('small',{text:'Pressing it again while it plays starts it over.'})))),
      f.status,
      f.confirm,
      h('div',{class:'sbDialogFoot'},h('div',{class:'sbRowBtns'},f.export,f.reveal,f.del),h('div',{class:'sbRowBtns'},f.cancel,f.save)))
    d.addEventListener('keydown',e=>{
      if(e.key==='Enter' && e.target.matches('input:not([type=checkbox]):not([type=range])')){ e.preventDefault(); save() }
    })
    d.addEventListener('close',()=>{ recorder?.stop(); const from=edit?.from; edit.id=null; if(from?.isConnected && !from.closest('[hidden],[inert]')) from.focus() })
    document.body.append(d)
    edit={d,f,id:null,color:null,from:null}
    function pickColor(c){ edit.color=c||null; paintSwatches() }
    function paintSwatches(){
      const autoCat=f.category.value && f.category.value!=='\u0000new' ? f.category.value : ''
      const i=lib.categories.indexOf(autoCat), auto=i>=0 ? COLORS[i%COLORS.length] : null
      for(const s of f.swatches.children){
        const on=(s.dataset.color||null)===edit.color
        s.setAttribute('aria-checked',String(on)); s.tabIndex=on?0:-1
        if(!s.dataset.color){ if(auto) s.style.setProperty('--sw',`var(--oa-${auto})`); else s.style.removeProperty('--sw') }
      }
    }
    edit.paintSwatches=paintSwatches
    return edit
  }
  let recorder=null
  function paintKey(){
    const {f}=edit, n=Number(f.slot.value)||0
    recorder?.stop()
    if(!n){ f.keyRow.replaceChildren(h('span',{class:'sbHint',text:'No hotkey slot.'})); return }
    recorder=slotKey(n,()=>{ renderGrid(); paintLibrary() })
    f.keyRow.replaceChildren(...recorder.nodes)
  }
  function editClip(id,from,{confirmDelete=false}={}){
    const clip=lib.clips.find(c=>c.id===id)
    if(!clip) return
    closeMenu(false)
    const e=editDialog(), {f}=e
    e.id=id; e.from=from ?? carts.get(id); e.color=clip.color
    setText(f.title,`Edit ${clip.name}`)
    setText(f.meta,[clock(clip.durationMs),clip.ext?.toUpperCase(),size(clip.bytes),Number.isFinite(clip.loudness)?`${clip.loudness} LUFS`:''].filter(Boolean).join(', '))
    f.name.value=clip.name; f.name.removeAttribute('aria-invalid'); f.nameErr.hidden=true
    f.category.replaceChildren(new Option('No category',''),...lib.categories.map(c=>new Option(c,c)),new Option('New category…','\u0000new'))
    f.category.value=clip.category || ''
    f.newCategory.value=''; f.newCategory.hidden=true
    f.volume.value=String(clip.volume ?? 100); f.volume.dispatchEvent(new Event('input'))
    f.start.value=clip.trim?.startMs ? seconds(clip.trim.startMs) : '0'
    f.end.value=clip.trim?.endMs!=null ? seconds(clip.trim.endMs) : ''
    f.end.placeholder=Number.isFinite(clip.durationMs) ? seconds(clip.durationMs) : 'End'
    for(const x of [f.start,f.end]){ x.max=Number.isFinite(clip.durationMs) ? seconds(clip.durationMs) : ''; x.removeAttribute('aria-invalid') }
    f.trimErr.hidden=true
    const used=new Map(lib.clips.filter(c=>c.hotkey && c.id!==id).map(c=>[slotOf(c),c.name]))
    f.slot.replaceChildren(new Option('No slot',''),...Array.from({length:SLOTS},(_,i)=>new Option(used.has(i+1)?`Slot ${i+1}, now ${used.get(i+1)}`:`Slot ${i+1}`,String(i+1))))
    f.slot.value=String(slotOf(clip) || '')
    f.noOverlap.checked=!!clip.noOverlap
    setText(f.status,'')
    f.confirm.hidden=true; f.del.hidden=false
    e.paintSwatches(); paintKey()
    if(!e.d.open) e.d.showModal()
    if(confirmDelete) askDelete(); else f.name.focus()
  }
  function fields(){
    const {f}=edit, clip=lib.clips.find(c=>c.id===edit.id)
    const out={}, problems=[]
    const name=f.name.value.trim()
    invalid(f.name,!name); f.nameErr.hidden=!!name
    if(!name){ f.nameErr.replaceChildren(svg('circle-alert'),h('span',{text:'Give the sound a name.'})); problems.push(f.name) }
    out.name=name
    out.category=f.category.value==='\u0000new' ? f.newCategory.value.trim() : f.category.value
    out.color=edit.color
    out.volume=Number(f.volume.value)
    const dur=clip?.durationMs, s=Number(f.start.value||0)*1000, eRaw=f.end.value.trim(), e=eRaw===''?null:Number(eRaw)*1000
    let trimProblem=''
    if(!Number.isFinite(s) || s<0) trimProblem='Start must be 0 or more seconds.'
    else if(e!==null && (!Number.isFinite(e) || e<=s)) trimProblem='End must be after the start.'
    else if(Number.isFinite(dur) && s>=dur) trimProblem=`Start must be before the end of the sound (${seconds(dur)} s).`
    f.trimErr.hidden=!trimProblem
    invalid(f.start,!!trimProblem && !/End/.test(trimProblem)); invalid(f.end,/End/.test(trimProblem))
    if(trimProblem){ f.trimErr.replaceChildren(svg('circle-alert'),h('span',{text:trimProblem})); problems.push(/End/.test(trimProblem)?f.end:f.start) }
    out.trim={startMs:Math.round(s),endMs:e===null || (Number.isFinite(dur) && e>=dur) ? null : Math.round(e)}
    out.hotkey=f.slot.value ? `sb:${f.slot.value}` : null
    out.noOverlap=f.noOverlap.checked
    return {out,problems}
  }
  // Save (and Preview): engine.update runs synchronously in this click.
  function save({preview=false}={}){
    if(!edit?.id) return
    const {out,problems}=fields()
    if(problems.length){ problems[0].focus(); return }
    const id=edit.id, request=engine.update(id,out)
    setText(edit.f.status,preview?'Saving, then playing it only for you…':'Saving…')
    void request.then(r=>{
      if(!edit.d.open || edit.id!==id) return
      if(r?.error){ setText(edit.f.status,r.error===GESTURE_MSG?'Select Save again to continue.':r.error); return }
      failed.delete(id)
      if(preview){ setText(edit.f.status,'Saved. Playing it only for you.'); play(id,{local:true}) }
      else edit.d.close('saved')
    })
  }
  function askDelete(){
    const clip=lib.clips.find(c=>c.id===edit.id)
    if(!clip) return
    setText(edit.f.confirmText,`Delete “${clip.name}”? Its file is removed from this PC. This can’t be undone.`)
    edit.f.confirm.hidden=false; edit.f.del.hidden=true
    edit.f.keep.focus()
  }
  function deleteNow(){
    const id=edit.id, clip=lib.clips.find(c=>c.id===id)
    if(!clip) return
    const request=engine.remove(id)
    void request.then(r=>{
      if(r?.error){ setText(edit.f.status,r.error===GESTURE_MSG?'Select Delete again to continue.':r.error); return }
      edit.from=grid.querySelector('.sbCart[data-id]') ?? addCart
      if(edit.d.open) edit.d.close('deleted')
      say(`Deleted “${clip.name}”.`,4000)
    })
  }

  // ---------- slot keys (global binds sb1..sb24) ----------
  // Records one key or mouse button for a slot and stores it as that slot's
  // global bind (hotkeys.set). Global keys need Global hold keys on in Keybinds.
  function slotKey(n,changed){
    const action='sb'+n
    const label=h('span',{class:'oa-kbd sbKbd'})
    const set=btn('Set key','oa-btn--sm',()=>start(),{'aria-pressed':'false','aria-label':`Set the key for soundboard slot ${n}`})
    const clear=btn('Clear','oa-btn--sm oa-btn--quiet',()=>void apply(null),{'aria-label':`Clear the key for soundboard slot ${n}`})
    const msg=h('span',{class:'sbHint',role:'status'})
    let listening=false
    function paint(){
      const p=prefs(), bind=p.binds?.[action]?.global
      setText(label,bind ? hotkeys.label(bind) : 'No key')
      label.classList.toggle('is-none',!bind)
      clear.hidden=!bind || listening
      setText(set.lastChild,listening ? 'Press a key…' : bind ? 'Change' : 'Set key')
      set.setAttribute('aria-pressed',String(listening))
      if(!listening && !msg.dataset.keep) setText(msg,bind && !p.global ? 'Global keys are off in Keybinds.' : '')
    }
    function conflict(bind){
      const lbl=hotkeys.label(bind)
      if(bind.type==='key'){
        if(RESERVED.has(comboOf(bind)) || RESERVED.has(bind.code)) return `${lbl} is reserved by your system or other apps.`
        if(typing(bind.code) && !bind.mods.some(m=>m!=='shift')) return `${lbl} would block typing in other apps. Add Ctrl, Alt or Super, or use an F-key or a mouse button.`
      }
      for(const [a,entry] of Object.entries(prefs().binds ?? {})) if(a!==action && sameBind(entry?.global,bind)) return `${lbl} is already used by ${actionName(a)}.`
      return ''
    }
    async function apply(bind){
      if(bind){ const problem=conflict(bind); if(problem){ msg.dataset.keep='1'; setText(msg,problem); return paint() } }
      delete msg.dataset.keep
      await hotkeys.set({binds:{[action]:bind}})
      paint(); changed?.()
      setText(msg,bind ? (prefs().global ? `Slot ${n} plays with ${hotkeys.label(bind)}.` : 'Saved. Turn on Global hold keys in Keybinds to use it.') : '')
    }
    const onKey=e=>{
      if(!listening) return
      e.preventDefault(); e.stopImmediatePropagation()
      if(e.type==='keydown' && e.code==='Escape'){ stop(); setText(msg,''); return }
      if(e.type==='keydown' && (MODIFIER.test(e.code) || e.repeat)) return
      if(e.type==='mousedown' && ![1,3,4].includes(e.button)) return
      const bind=bindFromEvent(e)
      if(!bind) return
      stop()
      void apply(bind)
    }
    function start(){
      if(listening){ stop(); return }
      listening=true
      delete msg.dataset.keep
      hotkeys.recording(true)
      addEventListener('keydown',onKey,true); addEventListener('keyup',swallow,true); addEventListener('mousedown',onKey,true)
      setText(msg,'Press a key or mouse button 3, 4 or 5. Esc cancels.')
      paint()
    }
    const swallow=e=>{ if(listening){ e.preventDefault(); e.stopImmediatePropagation() } }
    function stop(){
      if(!listening) return
      listening=false
      hotkeys.recording(false)
      removeEventListener('keydown',onKey,true); removeEventListener('keyup',swallow,true); removeEventListener('mousedown',onKey,true)
      paint()
    }
    set.addEventListener('blur',()=>{ if(listening) setTimeout(()=>{ if(document.activeElement!==set) stop() },0) })
    paint()
    return {nodes:[label,set,clear,msg],stop,paint,get listening(){ return listening }}
  }

  // =====================================================================
  // Manage categories (add, rename, reorder, remove)
  // =====================================================================
  let cats=null
  function manageCategories(from){
    closeMenu(false)
    if(!cats){
      const d=h('dialog',{class:'sbDialog sbCats',id:'sbCats','aria-labelledby':'sbCatsTitle'})
      const list=h('ol',{class:'sbCatList',id:'sbCatList'})
      const add=h('input',{id:'sbCatNew',maxlength:'24',placeholder:'New category','aria-label':'New category name',autocomplete:'off'})
      const addBtn=btn('Add','',()=>addRow(),{id:'sbCatAdd',ic:'plus'})
      const err=h('p',{class:'oa-err',hidden:true})
      const st=h('p',{class:'sbDialogStatus',role:'status'})
      const saveBtn=btn('Save','oa-btn--primary',()=>saveCats(),{id:'sbCatSave'})
      d.append(h('div',{class:'sbDialogHead'},h('h2',{id:'sbCatsTitle',text:'Categories'}),h('button',{type:'button',class:'oa-icbtn sbX','aria-label':'Close',on:{click:()=>d.close('cancel')}},svg('close'))),
        h('p',{class:'sbMeta',text:'Tabs on the soundboard, in this order. Removing a category keeps its sounds; they move to All only.'}),
        list,h('div',{class:'sbCatAddRow'},add,addBtn),err,st,
        h('div',{class:'sbDialogFoot'},h('span'),h('div',{class:'sbRowBtns'},btn('Cancel','',()=>d.close('cancel')),saveBtn)))
      add.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); addRow() } })
      d.addEventListener('close',()=>{ const f=cats.from; if(f?.isConnected && !f.closest('[hidden],[inert]')) f.focus() })
      document.body.append(d)
      cats={d,list,add,err,st,from:null}
      function addRow(){
        const name=add.value.trim()
        if(!name) return add.focus()
        if(rows().some(r=>r.input.value.trim()===name)){ err.hidden=false; err.replaceChildren(svg('circle-alert'),h('span',{text:`“${name}” is already a category.`})); return }
        err.hidden=true
        list.append(row('',name)); add.value=''; add.focus()
      }
    }
    cats.from=from
    cats.err.hidden=true; setText(cats.st,'')
    cats.list.replaceChildren(...lib.categories.map(c=>row(c,c)))
    cats.d.showModal()
    ;(cats.list.querySelector('input') ?? cats.add).focus()
  }
  const rows=()=>[...cats.list.children].map(li=>({li,old:li.dataset.old,input:li.querySelector('input')}))
  function row(old,name){
    const input=h('input',{maxlength:'24',value:name,'aria-label':`Category name${old?`, was ${old}`:''}`,autocomplete:'off'})
    const up=h('button',{type:'button',class:'oa-icbtn','aria-label':`Move ${name} up`},svg('down','sbUp'))
    const down=h('button',{type:'button',class:'oa-icbtn','aria-label':`Move ${name} down`},svg('down'))
    const remove=btn('Remove','oa-btn--sm oa-btn--quiet',()=>{ li.remove() })
    const li=h('li',{'data-old':old},input,up,down,remove)
    up.addEventListener('click',()=>{ if(li.previousElementSibling){ li.previousElementSibling.before(li); up.focus() } })
    down.addEventListener('click',()=>{ if(li.nextElementSibling){ li.nextElementSibling.after(li); down.focus() } })
    return li
  }
  // Rename keeps the clips: add the new names, move each clip, then set the
  // final list. The first call is in this click; the rest follow while its
  // user activation lasts.
  async function saveCats(){
    const r=rows(), names=r.map(x=>x.input.value.trim()).filter(Boolean)
    if(new Set(names).size!==names.length){ cats.err.hidden=false; cats.err.replaceChildren(svg('circle-alert'),h('span',{text:'Two categories have the same name.'})); return }
    cats.err.hidden=true
    const renames=r.filter(x=>x.old && x.input.value.trim() && x.input.value.trim()!==x.old).map(x=>[x.old,x.input.value.trim()])
    const keep=[...names,...renames.map(([o])=>o).filter(o=>!names.includes(o))]
    setText(cats.st,'Saving…')
    const fail=res=>{ if(res?.error){ setText(cats.st,res.error===GESTURE_MSG?'Select Save again to continue.':res.error); return true } return false }
    if(fail(await engine.setCategories(keep))) return
    for(const [o,n] of renames) for(const c of lib.clips.filter(x=>x.category===o)) if(fail(await engine.update(c.id,{category:n}))) return
    if(renames.length && fail(await engine.setCategories(names))) return
    for(const [o,n] of renames) if(tab===o) tab=n
    cats.d.close('saved')
    say('Categories saved.',3000)
  }

  // =====================================================================
  // Settings > Soundboard
  // =====================================================================
  function mountSettings(){
    const tabBtn=$('settingsTabSoundboard'), pane=$('settingsSoundboard'), slot=$('settingsSlotSoundboard')
    if(!tabBtn || !pane || !slot) return
    tabBtn.hidden=false
    pane.querySelector('.settingsPageHead')?.append(h('p',{text:'Short sounds you play into your channel, or just for yourself. They stay on this PC.'}))
    const addTop=btn('Add sounds…','oa-btn--sm',()=>importSounds(),{ic:'plus',id:'sbSetAdd'})
    // Levels: the same values as the wall's faders.
    const lv=(key,label,hint)=>{
      const input=h('input',{type:'range',class:'sbRange',min:'0',max:'100',step:'5',id:'sbSet-'+key})
      const out=h('output',{for:input.id,class:'sbOut'})
      input.addEventListener('input',()=>{ engine.set({[key]:Number(input.value)}) })
      settingsViews.add({key,input,out})
      return h('div',{class:'sbSetRow'},h('label',{for:input.id,class:'sbSetLabel'},h('span',{text:label}),h('small',{text:hint})),h('span',{class:'sbInline'},input,out))
    }
    // Auto-level switch.
    const auto=h('button',{type:'button',class:'oa-switch',role:'switch',id:'sbSetAuto','aria-labelledby':'sbSetAutoLabel'})
    auto.addEventListener('click',()=>{ engine.set({autoLevel:!engine.settings.autoLevel}) })
    settingsViews.add({key:'autoLevel',paint:s=>auto.setAttribute('aria-checked',String(s.autoLevel))})
    // Segmented controls (role=radiogroup, arrows + Home/End).
    const seg=(id,key,options,labelId)=>{
      const g=h('div',{class:'oa-seg sbSeg',role:'radiogroup',id,'aria-labelledby':labelId})
      const items=options.map(([value,text])=>{ const b=h('button',{type:'button',role:'radio','data-value':String(value)},h('span',{text})); b.addEventListener('click',()=>engine.set({[key]:value})); return b })
      g.append(...items)
      g.addEventListener('keydown',e=>{
        const i=items.indexOf(document.activeElement), next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key]
        if(i<0 || next===undefined) return
        e.preventDefault(); const t=items[(next+items.length)%items.length]; t.click(); t.focus()
      })
      settingsViews.add({key,paint:s=>{ for(const b of items){ const on=b.dataset.value===String(s[key]); b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1 } }})
      return g
    }
    lib$.usage=h('p',{class:'sbSetUsage',id:'sbSetUsage'})
    lib$.status=h('p',{class:'sbHint',id:'sbSetStatus',role:'status'})
    lib$.reveal=btn('Show folder','oa-btn--sm',()=>{ const r=reveal(); void r.then(x=>{ if(x?.error) setText(lib$.usage,x.error) }) },{ic:'folder',id:'sbSetReveal'})
    lib$.cats=btn('Manage categories…','oa-btn--sm',()=>manageCategories(lib$.cats),{id:'sbSetCats'})
    lib$.keys=h('div',{class:'sbSetKeys',id:'sbSetKeys'})
    lib$.stopKey=h('span',{class:'oa-kbd sbKbd',id:'sbSetStopKey'})
    lib$.global=h('p',{class:'sbHint',id:'sbSetGlobal'})
    const keybinds=btn('Open Keybinds','oa-btn--sm',()=>openKeybinds(),{ic:'keyboard',id:'sbSetKeybinds'})
    slot.replaceChildren(h('div',{class:'sbSet',id:'sbSettings'},
      h('div',{class:'settingsGroup'},h('h4',{text:'Levels'}),
        lv('broadcast','Channel','How loud sounds are for everyone in the channel. Default 70%.'),
        lv('monitor','Just me','How loud you hear them yourself. Default 50%.')),
      h('div',{class:'settingsGroup'},
        h('div',{class:'sbSetRow'},h('div',{class:'sbSetLabel',id:'sbSetAutoLabel'},h('span',{text:'Even out loudness'}),h('small',{text:'Brings every sound toward −16 LUFS: quiet ones up to 12 dB louder, loud ones quieter. Each sound’s own volume still applies.'})),auto),
        h('div',{class:'sbSetRow'},h('div',{class:'sbSetLabel',id:'sbSetCooldownLabel'},h('span',{text:'Spam cooldown'}),h('small',{text:'The shortest gap between two sounds you start.'})),seg('sbSetCooldown','cooldownMs',[[0,'Off'],[1000,'1 s'],[3000,'3 s'],[5000,'5 s']],'sbSetCooldownLabel')),
        h('div',{class:'sbSetRow'},h('div',{class:'sbSetLabel',id:'sbSetOverlapLabel'},h('span',{text:'Sounds at once'}),h('small',{text:'A new sound past this number stops the oldest one.'})),seg('sbSetOverlap','maxOverlap',[[1,'1'],[2,'2'],[3,'3'],[4,'4']],'sbSetOverlapLabel'))),
      h('div',{class:'settingsGroup'},h('h4',{text:'Library'}),
        h('div',{class:'sbSetRow'},h('div',{class:'sbSetLabel'},lib$.usage,h('small',{text:`${FORMATS}. Up to 256 sounds and 2 GB in total. Nothing is uploaded.`})),h('span',{class:'sbRowBtns'},addTop,lib$.cats,lib$.reveal)),
        lib$.status),
      h('div',{class:'settingsGroup'},h('h4',{text:'Hotkeys'}),
        h('div',{class:'sbSetRow'},h('div',{class:'sbSetLabel'},h('span',{text:'Stop all sounds'}),h('small',{text:'Esc also stops them while the soundboard has focus.'})),h('span',{class:'sbRowBtns'},lib$.stopKey,keybinds)),
        lib$.global,
        lib$.keys)))
    slot.addEventListener('keydown',e=>{ if(e.key==='Enter' && e.target.matches('input')) e.preventDefault() })
    tabBtn.addEventListener('click',()=>paintLibrary())
    paintSettings(); paintLibrary()
  }
  // Slot key rows in Settings, reused per slot (a key change re-renders while
  // its recorder is still reporting).
  const slotRows=new Map()
  function paintLibrary(){
    if(!lib$.usage) return
    const u=lib.usage ?? {clips:lib.clips.length,bytes:0}
    setText(lib$.usage,`${u.clips} ${u.clips===1?'sound':'sounds'}, ${size(u.bytes)}`)
    lib$.reveal.disabled=!lib.clips.length
    lib$.reveal.title=lib.clips.length?'':'Add a sound first.'
    const p=prefs()
    setText(lib$.stopKey,p.binds?.sbStop?.global ? hotkeys.label(p.binds.sbStop.global) : 'No key')
    setText(lib$.global,p.global ? 'Global hold keys are on: slot keys work while you play or use other apps.' : 'Global hold keys are off, so slot keys do nothing yet. Turn them on in Keybinds.')
    lib$.global.classList.toggle('is-attn',!p.global)
    const assigned=lib.clips.filter(c=>c.hotkey).sort((a,b)=>slotOf(a)-slotOf(b))
    const want=new Set(assigned.map(slotOf))
    for(const [n,r] of slotRows) if(!want.has(n)){ r.rec.stop(); slotRows.delete(n) }
    const nodes=assigned.map(c=>{
      const n=slotOf(c)
      let r=slotRows.get(n)
      if(!r){
        const rec=slotKey(n,()=>renderGrid()), name=h('small',{})
        r={rec,name,row:h('div',{class:'sbSetRow sbSlotKey','data-slot':String(n)},h('div',{class:'sbSetLabel'},h('span',{text:`Slot ${n}`}),name),h('span',{class:'sbRowBtns'},...rec.nodes))}
        slotRows.set(n,r)
      }
      setText(r.name,c.name)
      if(!r.rec.listening) r.rec.paint()
      return r.row
    })
    if(!nodes.length) nodes.push(lib$.noKeys ??= h('p',{class:'sbHint',text:'Give a sound a hotkey slot (right-click it, then Edit) to set its key here.'}))
    place(lib$.keys,nodes)
  }
  function openKeybinds(){
    if(!$('settings')?.open) $('prefs')?.click()
    $('settingsTabKeybinds')?.click()
  }
  function openSettings(){
    if(!$('settings')?.open) $('prefs')?.click()
    $('settingsTabSoundboard')?.click()
  }

  // =====================================================================
  // Openers: the top bar's Sounds button, the rack's Board bug and
  // Ctrl+Shift+B. The app owns the one right column: every opener asks it
  // (layout.show), and it paints this panel through column(on).
  // =====================================================================
  const barBtn=$('snSounds')
  // The bar button keeps the app's label and pressed state; this only adds
  // the red on-air look while a sound plays to the channel.
  function paintButtons(){
    barBtn?.classList.toggle('is-onair',onAir() && !open)
  }
  function paintTally(){
    if(!state()) return
    const air=onAir(), show=lib.clips.length>0 || open
    const key=show ? `${air}|${open}` : 'none'
    if(key===tallyKey) return
    tallyKey=key
    tally.set('board',show ? {tone:air?'rec':'off',icon:'audio-lines',text:'Board',
      label:air?'Sounds on air to the channel. Open Sounds':open?'Sounds open. Close it':'Open Sounds',
      action:()=>boardBug()} : null)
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
  function focusWall(){
    const target=grid.querySelector('button[tabindex="0"]') ?? (empty.hidden ? addCart : emptyAdd)
    target?.focus()
  }
  // opener: where focus goes back when the column closes from inside it.
  let opener=null, restoreTo=null, focusOnOpen=false
  function request(on,{focus=false,from=null}={}){
    if(!wall || !state()) return
    if(on){
      opener=from ?? (document.activeElement instanceof HTMLElement && !wall.contains(document.activeElement) ? document.activeElement : null)
      focusOnOpen=focus
    }
    layout.show(on)
  }
  // Painted by the app (its panels()): the column shows or goes.
  function column(on){
    if(!wall) return
    if(on && !open){
      open=true
      wall.hidden=false
      offReason?.(); offReason=engine.on('blockedReason',onReason)
      reason=engine.blockedReason
      paintContext(); paintNote(); paintSettings(); renderTabs(); renderGrid(); paintButtons(); paintTally()
      requestAnimationFrame(()=>overflow())
      if(focusOnOpen) focusWall()
      focusOnOpen=false
    }else if(!on && open){
      open=false
      wall.hidden=true; wall.classList.remove('is-dropping')
      offReason?.(); offReason=null
      closeMenu(false)
      paintButtons(); paintTally()
      const back=restoreTo
      restoreTo=null
      if(back?.isConnected && !back.closest('[hidden],[inert]')) back.focus()
      opener=null
    }
  }
  function paintContext(){
    const s=state(), name=s?.channels?.find(c=>c.id===s.channel)?.name
    setText(context,name ? `#${name}` : '')
  }
  // Open and on screen: close. Otherwise open it and focus the carts.
  function toggle(from){
    if(open && wall.checkVisibility()) return request(false)
    request(true,{focus:true,from})
  }
  addEventListener('keydown',e=>{
    if(!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || e.code!=='KeyB' || e.repeat) return
    if(!state() || document.querySelector('dialog[open]')) return
    e.preventDefault()
    toggle(null)
  })
  // Hotkey labels on carts follow Keybinds changes.
  hotkeys.onStatus(()=>{ if(open) renderGrid(); paintLibrary() })

  mountSettings()
  void engine.refresh()

  return {
    engine,
    get shown(){ return open },
    toggle:()=>toggle(null),
    open:()=>request(true,{focus:true}),
    close:()=>request(false),
    column,
    // After every roster: Board bug, #channel, gating note while it shows.
    update(){
      if(!state()) return
      if(open){ const r=engine.blockedReason; if(r!==reason){ reason=r; paintNote() } paintContext() }
      paintTally(); paintButtons()
    },
    // Disconnect: stop everything, close the column and its dialogs.
    reset(){
      void engine.stopAll()
      column(false)
      tallyKey=''
      errors=[]; failed.clear(); progressAt.clear()
      for(const f of fills.values()){ f.anim?.cancel(); f.node.remove() }
      fills.clear()
      playing=[]; reason=null; query=''; search.value=''; tab='all'
      for(const d of [edit?.d,cats?.d]) if(d?.open) d.close('cancel')
      say('',0)
      setText(context,'')
      paintButtons()
    },
  }
}
