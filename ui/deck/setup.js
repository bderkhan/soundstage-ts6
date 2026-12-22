// Settings > Soundboard: the deck itself on the left, and one side panel on
// the right that is the library, or the details of what you clicked. The
// key recorder and the one-time note after updating live here too, because
// ui/soundboard.js uses both.
//
//   const setup=createSetup({slot, head, api, port, engine, controls,
//     addButton, options, more, openKeybinds})
//   setup.visible(on)   the page shows or goes; the deck is only built while it shows
//   setup.open({sound?, pad?, cell?, field?})   what the deck window asks for
//
// Gestures: preload.cjs takes an edit only right after a real click, key or
// drop, so every port.do / port.art / engine.update below is called in the
// handler itself, before any await.
import {hotkeys,bindFromEvent} from '../hotkeys.js'
import {desktopPrefs} from '../tray-hotkeys.js'
import {createDeckView} from './view.js'
import {h,svg,btn,seg,setText,setAttr,arrange,clock,leftOut,keyLabel,createPictures,pictureGrid,builtIn,createLibrary} from './library.js'

const COLORS={id1:'Peach',id2:'Sky',id3:'Lilac',id4:'Aqua',id5:'Rose',id6:'Bone'}
const FIVE=['airhorn','party','skull','crown','bolt']
const reducedTo=(text,max)=>[...text].slice(0,max).join('')

// =======================================================================
// Setting a key
// =======================================================================
// One recorder at a time for the whole page. Registered at import, ahead of
// app.js: while it listens, no other shortcut sees the key.
let rec=null, swallow='', buttonAt=-Infinity
const MODIFIER=/^(Control|Alt|Shift|Meta)(Left|Right)$/
addEventListener('keydown',e=>{
  // A key that was just taken and is still held does nothing more.
  if(!rec && e.repeat && e.code===swallow){ e.preventDefault(); e.stopImmediatePropagation() }
  if(!rec) return
  // Tab still moves on, so nobody gets stuck in the field.
  if(e.code==='Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) return rec.stop()
  e.preventDefault(); e.stopImmediatePropagation()
  if(e.repeat || e.isComposing) return
  if(e.code==='Escape'){ swallow=e.code; return rec.stop() }
  if(MODIFIER.test(e.code)) return
  const bind=bindFromEvent(e)
  if(bind){ swallow=e.code; rec.take(bind) }
},true)
addEventListener('keyup',e=>{
  if(!rec && e.code!==swallow) return
  if(e.code===swallow) swallow=''
  e.preventDefault(); e.stopImmediatePropagation()
},true)
addEventListener('mousedown',e=>{
  if(!rec || rec.root.contains(e.target) && e.button===0) return
  const bind=e.button===0 || e.button===2 ? null : bindFromEvent(e)
  if(!bind) return rec.stop()
  e.preventDefault(); e.stopImmediatePropagation()
  buttonAt=performance.now(); rec.take(bind)
},true)
// The back and forward buttons must not also go back or forward.
for(const type of ['mouseup','auxclick']) addEventListener(type,e=>{ if(e.button>=1 && e.button!==2 && performance.now()-buttonAt<1500){ e.preventDefault(); e.stopImmediatePropagation() } },true)
addEventListener('blur',()=>rec?.stop())

// Safe to take from someone who may not know the field is listening.
const PLAIN=/^(F\d+|Numpad\w+)$/
const isPlain=bind=>bind.type==='mouse' || PLAIN.test(bind.code)

// The Key field (contract §9). save(bind,move) answers {error, conflict?} or
// a value; line(bind) says what to know about a key that is set; who is what
// the key is for, as port.conflict takes it.
export function keyField({api,port,name,compact=false,movable=false,hint='',who,current,save,clear,line=()=>null,openKeybinds,id,label}){
  const main=h('b'), side=h('small'), field=h('button',{type:'button',class:compact?'sbSet':'sbRec',id},main,compact?null:side)
  const wipe=compact ? btn('Clear','oa-btn--sm oa-btn--quiet',()=>void done(clear())) : null
  const note=h('div',{class:'sbKeyNote',role:'status'}), acts=h('div',{class:'sbKeyActs'})
  const root=h('div',{class:'sbKeyField'+(compact?' is-compact':''),tabindex:'-1'},compact?h('span',{class:'sbKeyRow'},wipe,field):field,note,acts)
  let refused=null, saving=null, drawn='', turn=0
  const listening=()=>rec?.root===root
  // refused: {bind, conflict?, error?} not saved and why, or ask:true, or
  // neither yet (checking).
  function refusal({bind,conflict,error,ask,checking}){
    if(checking) return {}
    const again=['Try another key',()=>start()], kind=conflict?.kind, key=keyLabel(bind)
    if(ask) return {...(hotkeys.typingNote(bind) ? {text:`${key} would also play this while you type.`} : {tone:'hint',text:`Use ${key} for this sound?`}),acts:[[`Use ${key}`,()=>void take(bind)],again]}
    return {text:hotkeys.conflictText(bind,conflict) || error || 'Couldn’t save that key. Try again.',
      acts:[...(kind==='sound' && movable ? [['Move it here',()=>void take(bind,true)]] : []),again,...(kind==='action' ? [['Open Keybinds',openKeybinds]] : [])]}
  }
  function paint(){
    const bind=saving ?? current(), on=listening(), key=keyLabel(bind)
    const wayland=port.state.window?.wayland
    const say=on ? {tone:'hint',text:wayland?'':'Mouse buttons 3, 4 and 5 work too.'}
      : refused ? {tone:'attn',...refusal(refused)}
      : bind ? line(bind) ?? {} : {tone:'hint',text:compact?'':hint}
    const text=on ? 'Press any key' : refused ? keyLabel(refused.bind) : key || 'Set key'
    setText(main,text); setText(side,on ? 'Esc to cancel' : refused ? 'Not saved' : key ? 'Change' : '')
    field.classList.toggle('is-on',on); field.classList.toggle('is-set',!!key && !on)
    setAttr(field,'aria-label',on ? 'Press any key. Esc to cancel' : refused ? `${text}, not saved. Try another key` : key ? `${label ?? `Key for ${name()}`}: ${key}. Change` : `${label ?? `Key for ${name()}`}: not set. Set key`)
    if(wipe) wipe.hidden=on || !bind || !!refused
    if(wipe) setAttr(wipe,'aria-label',`Clear the key: ${label}`)
    const sign=JSON.stringify([say.tone,say.text,say.acts?.map(a=>a[0])])
    if(sign===drawn) return
    drawn=sign
    note.className=`sbKeyNote is-${say.tone ?? 'hint'}`
    note.replaceChildren(...(say.text ? [say.tone==='ok' ? svg('check') : say.tone==='attn' ? svg('triangle-alert') : null,h('span',{text:say.text})].filter(Boolean) : []))
    const had=acts.contains(document.activeElement)
    acts.replaceChildren(...(say.acts ?? []).map(([text,run],i)=>btn(text,'oa-btn--sm'+(i?' oa-btn--quiet':''),run)))
    if(had) field.focus()
    // What it says about the key must be in view, also at the foot of a list.
    if(say.text && root.contains(document.activeElement)) root.scrollIntoView({block:'nearest'})
  }
  async function done(request){
    const my=++turn, r=await request
    saving=null
    if(my!==turn) return r
    paint()
    return r
  }
  async function take(bind,move=false){
    stop(); refused=null; saving=bind
    const request=save(bind,move)      // in this key press or click
    paint()
    const my=turn+1, r=await done(request)
    if(r?.error && my===turn){ refused={bind,conflict:r.conflict,error:r.error}; paint() }
  }
  // It listened by itself, so this key may have been meant for something else.
  async function offer(bind){
    if(isPlain(bind)) return take(bind)
    stop()
    const mine=refused={bind,checking:true}
    paint()
    // Off the button, or the next Space or Enter typed would press it.
    root.focus({preventScroll:true})
    const conflict=await Promise.resolve(port.conflict(bind,who)).catch(()=>null)
    if(refused!==mine) return
    refused=conflict ? {bind,conflict} : {bind,ask:true}
    paint()
  }
  root.addEventListener('keydown',e=>{ if(e.target===root && e.key!=='Tab' && e.key!=='Escape') e.preventDefault() })
  // unasked: opened by a click on a sound without a key.
  function start({unasked=false}={}){
    if(listening()) return stop()
    rec?.stop()
    refused=null
    rec={root,take:bind=>void (unasked ? offer(bind) : take(bind)),stop}
    port.recording(true); void api?.desktop?.('suspend',true)
    paint(); field.focus({preventScroll:true})
  }
  function stop(){
    if(!listening()) return
    rec=null
    port.recording(false); void api?.desktop?.('suspend',false)
    paint()
  }
  field.addEventListener('click',()=>start())
  field.addEventListener('keydown',e=>{ if((e.key==='Delete' || e.key==='Backspace') && current() && !listening()){ e.preventDefault(); void done(clear()) } })
  paint()
  return {root,field,paint,start,stop,
    destroy(){ stop(); turn++ },
    get listening(){ return listening() }}
}

// ---------- keys that live in Keybinds ----------
// A control edits the key it already has there (Mute, Deafen and Away are
// desktop shortcuts, the rest belong to the global key engine). The deck uses
// the same ids; one that isn't here has no key of its own.
const IN_KEYBINDS=new Set(['mute','deafen','away','sbStop','clip','clipKeep','aiToggle','recToggle','recPause','ptw'])
const keybindOf=id=>IN_KEYBINDS.has(id) ? id : null
const DESKTOP=new Set(['mute','deafen','away'])
const MODS={Control:'ctrl',CommandOrControl:'ctrl',Alt:'alt',Shift:'shift',Super:'meta'}
function fromAccelerator(text){
  if(!text) return null
  const parts=text.split('+'), key=parts.pop()
  return {type:'key',code:/^[A-Z]$/.test(key) ? 'Key'+key : /^\d$/.test(key) ? 'Digit'+key : key,mods:parts.map(p=>MODS[p]).filter(Boolean)}
}
const toAccelerator=b=>b ? [...['ctrl','alt','shift','meta'].filter(m=>b.mods.includes(m)).map(m=>({ctrl:'CommandOrControl',alt:'Alt',shift:'Shift',meta:'Super'})[m]),b.code.replace(/^(Key|Digit)/,'')].join('+') : ''
export function keybindKey(action){ return DESKTOP.has(action) ? fromAccelerator(desktopPrefs.get().hotkeys[action]) : hotkeys.prefs.binds[action]?.global ?? null }
// Why such a key is asleep, with the way to wake it, or null. The key that
// stops all sounds works while either kind of key is on.
export function asleep({port,openKeybinds,wake},action){
  if(DESKTOP.has(action) ? desktopPrefs.get().globalHotkeys : hotkeys.prefs.global) return null
  if(action!=='sbStop') return {tone:'attn',text:'Global keys are off.',acts:[['Open Keybinds',openKeybinds]]}
  return port.state.deck?.soundKeys ? null : soundKeysOff(wake)
}
const soundKeysOff=(wake,...more)=>({tone:'attn',text:'Sound keys are off.',acts:[['Turn on',wake],...more]})
export async function setKeybindKey({api,port},action,bind){
  if(bind){
    const conflict=await port.conflict(bind,{action})
    if(conflict) return {error:'That key is taken.',conflict}
  }
  if(DESKTOP.has(action)) await api.desktop('config',desktopPrefs.set({hotkeys:{[action]:toAccelerator(bind)}}))
  else await hotkeys.set({binds:{[action]:bind}})
  return {value:true}
}

// =======================================================================
// "Your sounds moved to the deck", once
// =======================================================================
const WORDS=['No','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten']
export function movedNote(port){
  const text=h('span'), left=h('span'), title=h('b')
  const root=h('div',{class:'sbMoved',role:'region','aria-label':'Your sounds moved to the deck',hidden:true},title,text,left,
    btn('Got it','oa-btn--sm oa-btn--primary',()=>{ root.hidden=true; void port.do('seen') }))
  const list=new Intl.ListFormat('en',{type:'conjunction'})
  return {root,paint(){
    const m=port.state.deck?.migrated, lost=m?.orphanKeys ?? []
    const show=!!m && !m.seen && (m.sounds>0 || lost.length>0)
    if(!show){ root.hidden=true; return }
    if(root.hidden===false) return
    setText(title,m.sounds ? 'Your sounds moved to the deck' : 'Slots are gone')
    const here=m.sounds===0 ? '' : m.sounds===1 ? 'Your sound is here. ' : `All ${m.sounds} are here${m.keys===1 ? ', and the one that had a key kept it' : m.keys ? `, and the ${m.keys} that had keys kept them` : ''}. `
    setText(text,here+(m.sounds ? 'Slots are gone: a key now belongs to its sound.' : 'A key now belongs to its sound.'))
    setText(left,lost.length===1 ? `One key had no sound on its slot, so it was left behind: ${lost[0]}.` : `${WORDS[lost.length] ?? lost.length} keys had no sound on their slot, so they were left behind: ${list.format(lost)}.`)
    left.hidden=!lost.length
    root.hidden=false
  }}
}

// =======================================================================
// Menu and question
// =======================================================================
function openMenu(anchor,items,label){
  const m=h('div',{class:'sbMenu',role:'menu','aria-label':label,popover:'auto'})
  const close=restore=>{ if(!m.isConnected) return; m.remove(); setAttr(anchor,'aria-expanded','false'); if(restore && anchor.isConnected) anchor.focus() }
  const buttons=[]
  for(const item of items){
    if(item==='-'){ m.append(h('hr')); continue }
    const b=h('button',{type:'button',role:item.checked===undefined?'menuitem':'menuitemcheckbox',class:'sbMenuItem',on:{click:()=>{ close(true); item.run() }}},h('span',{text:item.label}),item.checked?svg('check'):null)
    if(item.checked!==undefined) b.setAttribute('aria-checked',String(!!item.checked))
    buttons.push(b); m.append(b)
  }
  m.addEventListener('keydown',e=>{
    if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); return close(true) }
    if(e.key==='Tab') return close(true)
    const i=buttons.indexOf(document.activeElement), next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:buttons.length-1}[e.key]
    if(next===undefined) return
    e.preventDefault(); buttons[(next+buttons.length)%buttons.length].focus()
  })
  m.addEventListener('toggle',e=>{ if(e.newState==='closed') close(false) })
  // Inside the Settings dialog, which makes everything outside it inert.
  ;(anchor.closest('dialog') ?? document.body).append(m)
  setAttr(anchor,'aria-expanded','true')
  m.showPopover()
  const box=m.getBoundingClientRect(), r=anchor.getBoundingClientRect()
  let y=r.bottom+4
  if(y+box.height>innerHeight-8) y=Math.max(8,r.top-box.height-4)
  const edge=anchor.closest('dialog')?.getBoundingClientRect().right ?? innerWidth
  m.style.left=`${Math.max(8,Math.round(Math.min(r.left,edge-box.width-8)))}px`; m.style.top=`${Math.round(y)}px`
  buttons[0]?.focus()
}
function ask({title,text,no,yes,run}){
  const d=h('dialog',{class:'sbAsk',role:'alertdialog','aria-labelledby':'sbAskTitle','aria-describedby':'sbAskText'},
    h('h2',{id:'sbAskTitle',text:title}),h('p',{id:'sbAskText',text}),
    h('div',{class:'sbAskActs'},btn(no,'',()=>d.close(),{autofocus:true}),btn(yes,'oa-btn--outline',()=>{ run(); d.close() },{ic:'trash-2',id:'sbDeleteYes'})))
  const from=document.activeElement
  d.addEventListener('close',()=>{ d.remove(); if(from?.isConnected) from.focus() })
  d.addEventListener('keydown',e=>{ if(e.key==='Escape') e.stopPropagation() })
  document.body.append(d)
  d.showModal()
}

// =======================================================================
// Trim
// =======================================================================
const STEP=100, SHORTEST=100
function trimField(save){
  const bars=h('span',{class:'sbTrimBars','aria-hidden':'true'}), box=h('i',{'aria-hidden':'true'}), out=h('span',{class:'sbTrimLen'})
  const handle=(side,label)=>h('span',{class:`sbTrimEnd is-${side}`,role:'slider',tabindex:'0','aria-label':label,'data-side':side})
  const a=handle('start','Start'), b=handle('end','End')
  const track=h('div',{class:'sbTrim'},bars,box,a,b)
  const root=h('div',{class:'sbF'},h('span',{class:'sbL'},h('span',{text:'Trim'}),out),track)
  let total=null, start=0, end=0, drag=null, timer=0, held=false, art=''
  const sec=ms=>`${Math.round(ms/100)/10} s`
  function paint(){
    const p=ms=>total ? ms/total*100 : 0
    a.style.left=box.style.left=`${p(start)}%`; b.style.left=`${p(end)}%`; box.style.right=`${100-p(end)}%`
    track.style.setProperty('--from',`${p(start)}%`); track.style.setProperty('--to',`${p(end)}%`)
    for(const [n,v,min,max] of [[a,start,0,end-SHORTEST],[b,end,start+SHORTEST,total]]){
      setAttr(n,'aria-valuemin',Math.max(0,min ?? 0)); setAttr(n,'aria-valuemax',max ?? 0); setAttr(n,'aria-valuenow',Math.round(v)); setAttr(n,'aria-valuetext',sec(v))
      setAttr(n,'aria-disabled',total ? null : 'true')
    }
    const active=held || track.contains(document.activeElement) && document.activeElement.matches(':focus-visible')
    setText(out,!total ? '–' : active ? `${sec(start)} to ${sec(end)}` : clock(end-start))
  }
  function commit(){ clearTimeout(timer); timer=0; if(total) save({startMs:Math.round(start),endMs:end>=total ? null : Math.round(end)}) }
  function set(side,ms){
    if(!total) return
    if(side==='start') start=Math.max(0,Math.min(end-SHORTEST,ms)); else end=Math.min(total,Math.max(start+SHORTEST,ms))
    paint()
  }
  track.addEventListener('pointerdown',e=>{
    if(e.button || !total) return
    const r=track.getBoundingClientRect(), at=(e.clientX-r.left)/r.width*total
    const side=e.target.dataset?.side ?? (Math.abs(at-start)<=Math.abs(at-end) ? 'start' : 'end')
    drag={side,r}; held=true
    track.setPointerCapture(e.pointerId)
    ;(side==='start'?a:b).focus({preventScroll:true}); e.preventDefault()
    set(side,at)
  })
  track.addEventListener('pointermove',e=>{ if(drag) set(drag.side,(e.clientX-drag.r.left)/drag.r.width*total) })
  track.addEventListener('pointerup',()=>{ if(drag){ drag=null; held=false; paint(); commit() } })
  track.addEventListener('pointercancel',()=>{ if(drag){ drag=null; held=false; paint(); commit() } })
  track.addEventListener('keydown',e=>{
    const side=e.target.dataset?.side
    if(!side || !total || e.altKey || e.ctrlKey || e.metaKey) return
    const now=side==='start'?start:end, step=e.shiftKey?STEP*10:STEP
    const next={ArrowRight:now+step,ArrowUp:now+step,ArrowLeft:now-step,ArrowDown:now-step,PageUp:now+STEP*10,PageDown:now-STEP*10,Home:0,End:total}[e.key]
    if(next===undefined) return
    e.preventDefault(); set(side,next)
    clearTimeout(timer); timer=setTimeout(commit,400)
  })
  track.addEventListener('focusin',paint); track.addEventListener('focusout',()=>{ if(timer) commit(); paint() })
  return {root,
    show(clip,peaks){
      const sign=(peaks ?? []).join()
      if(sign!==art){ art=sign; bars.replaceChildren(...(peaks ?? []).map(p=>{ const n=h('u'); n.style.height=`${Math.max(8,p)}%`; return n })) }
      if(drag || timer) return
      total=Number.isFinite(clip?.durationMs) ? clip.durationMs : null
      start=clip?.trim?.startMs ?? 0; end=clip?.trim?.endMs ?? total ?? 0
      paint()
    },
    flush(){ if(timer) commit() }}
}

// =======================================================================
// The page
// =======================================================================
export function createSetup({slot,head,api,port,engine,controls=()=>[],addButton,options,more,openKeybinds}){
  const pictures=createPictures(port)
  const note=movedNote(port)
  const deckHost=h('div',{class:'sbDeck','data-ss-skip':true})
  const left=h('div',{class:'sbLeft'},deckHost,options,more)
  const side=h('aside',{class:'sbSide','data-ss-skip':true})
  const strip=h('div',{class:'sbStrip',hidden:true})
  slot.replaceChildren(note.root,h('div',{class:'sbSplit'},h('div',{class:'sbMain'},left,h('div',{role:'status'},strip)),side))
  head?.append(h('p',{text:'Drop sounds and pictures straight onto the squares.'}),btn('Pop out','oa-btn--sm sbPopOut',()=>void port.window('popout').then(r=>{ if(r?.error) say({text:r.error,tone:'attn'}) }),{ic:'picture-in-picture-2',id:'sbSetPopOut'}))

  let on=false, view=null, clips=new Map(), panel=null, target=null, picked=null, quiet=false, adding=0
  const deck=()=>port.state.deck, lib=()=>port.state.lib
  const nameOf=id=>lib()[id]?.name ?? clips.get(id)?.name ?? 'Sound'
  const pads=()=>deck()?.tabs.flatMap(t=>t.pads.map(p=>({...p,tab:t.id}))) ?? []
  const padOf=id=>pads().find(p=>p.id===id)
  const tabId=()=>view?.tab ?? deck()?.tabs[0]?.id ?? null
  // The square of a sound or control: on the open tab if it is there.
  const squareOf=test=>{ const all=pads().filter(test); return all.find(p=>p.tab===tabId()) ?? all[0] }
  const mark=id=>{ quiet=true; try { view?.select(id) } finally { quiet=false } }

  // ---------- the strip ----------
  // Every message of this page and of the deck view, one at a time, under the
  // part that scrolls: an icon, words and at most one button. A flash goes
  // after 6 seconds; a sticky one stays and comes back after it.
  // {words, icon, tone, button, run, sticky, mine, undo, read, ms}
  let flash=null, sticky=null, seen=null, flashTimer=0
  function say({text,tone='info',act,run,undo=null,read='',ms=6000}){
    put(undo!==null ? {words:text,tone,icon:'undo-2',button:'Undo',run:()=>quietly(port.do('undo')),undo,read,ms,mine:true} : {words:text,tone,button:act,run,read,ms,mine:true})
  }
  function put(next){
    clearTimeout(flashTimer)
    flash=next
    // Nothing disappears from under the keyboard.
    const end=()=>{ if(strip.contains(document.activeElement)) flashTimer=setTimeout(end,1000); else hush() }
    flashTimer=setTimeout(end,next.ms ?? 6000)
    paintStrip()
  }
  function hush(){
    clearTimeout(flashTimer)
    if(!flash) return
    if(seen===flash) seen=sticky
    flash=null; paintStrip()
  }
  // The deck view's messages. null takes back its latest one (seen), never one
  // of this page's.
  function onnote(next){
    if(next){
      seen=next
      if(!next.sticky) return put(next)
      sticky=next; clearTimeout(flashTimer); flash=null
    }else{
      const last=seen
      seen=last===sticky ? null : sticky
      if(last && last===flash) return hush()
      if(!last || last!==sticky) return
      sticky=null
    }
    paintStrip()
  }
  function paintStrip(){
    const now=flash ?? sticky, focused=strip.contains(document.activeElement), top=left.scrollTop
    strip.hidden=!now
    strip.className=`sbStrip is-${now?.tone ?? 'info'}`
    strip.replaceChildren(...(now ? [svg(now.icon ?? (now.tone==='attn' ? 'circle-alert' : 'info')),h('span',{text:now.words}),now.read ? h('span',{class:'sbSr',text:now.read}) : '',
      // The view takes its own messages back.
      now.button ? btn(now.button,'oa-btn--sm oa-btn--outline',()=>{ if(now.mine) hush(); else if(now===sticky) seen=now; now.run?.() }) : ''] : []))
    if(focused) (strip.querySelector('button') ?? deckHost.querySelector('[role=grid] [tabindex="0"]'))?.focus({preventScroll:true})
    // Scrolled to the end while it showed: the room it gives back stays empty
    // until the next scroll up, or the rows would jump down.
    if(left.scrollTop<top || spare) keepAt(top)
  }
  let spare=0
  function keepAt(top){
    spare=top && Math.max(0,top+left.clientHeight-(left.scrollHeight-spare))
    left.style.paddingBottom=spare ? `${4+spare}px` : ''
    if(left.scrollTop!==top) left.scrollTop=top
  }
  left.addEventListener('scroll',()=>{ if(spare) keepAt(left.scrollTop) },{passive:true})
  const wake=()=>void quietly(port.do('soundKeys',{on:true}))
  const quietly=request=>request.then(r=>{ if(r?.error) say({text:r.error,tone:'attn'}); return r })

  // ---------- library ----------
  const library=createLibrary({port,controls,argsOf:c=>firstArgs(c),pictures,addButton,
    keyOf:id=>controlKey(id),
    open:(item,clicked)=>{
      if(picked && item.sound) return give(item.sound,picked)
      if(target) return void place(item)
      if(item.sound) openSound(item.sound,{listen:clicked}); else openControl(item.control)
    },
    place:(item)=>void place(item,{plus:true}),
    play:sound=>void preview(sound),
    use:picture=>{ dropTarget(); picked=picture; library.hint('Click a sound to give it this picture') }})
  function controlKey(id,pad){
    const action=keybindOf(id)
    return action ? keybindKey(action) : (pad ? padOf(pad) : pads().find(p=>p.action===id && !p.args))?.key ?? null
  }
  function dropTarget(){ if(!target) return; target=null; library.hint(null); mark(null) }

  // ---------- squares ----------
  async function place(item,{plus=false,args}={}){
    const control=item.control && controls().find(c=>c.id===item.control)
    args ??= control && firstArgs(control)
    if(control?.choice && !args) return openControl(control.id)
    // Without a cell the store takes the tab's next empty square.
    const request=port.do('put',{...(!plus && target ? target : {tab:tabId()}),...(item.sound ? {sound:item.sound} : {action:item.control,...(args ? {args} : {})})})
    if(!plus) dropTarget()
    const r=await request
    if(r?.error) return say({text:r.error,tone:'attn'})
    if(r.value.here?.length) return already(r.value.here[0])
    const name=item.name ?? (item.sound ? nameOf(item.sound) : control?.name), p=padOf(r.value.pad), {cols,rows}=deck().grid
    if(p && (p.row>=rows || p.col>=cols)) say({text:`Added ${name}. It’s further down.`,act:'Show',run:()=>show(x=>x.id===p.id)})
    else say({text:`Added ${name}.`,undo:r.value.rev,read:p ? `row ${p.row+1}, column ${p.col+1}` : ''})
    return r
  }
  // A tab holds each sound once.
  const already=(here,more='')=>say({text:`${nameOf(here.sound)} is already on this tab.${more}`,act:'Show',run:()=>show(p=>p.id===here.pad)})
  const choices=control=>control?.choice ? control.choices?.() ?? [] : []
  const firstArgs=control=>choices(control)[0]?.args
  // Selects a square, scrolls to it and focuses it. Details of another sound
  // would no longer match the selection.
  function show(test){
    const p=squareOf(test)
    if(!p) return
    if(panel) back({focus:false})
    dropTarget(); mark(p.id)
    deckHost.querySelector('[aria-current=true]')?.focus()
  }

  // ---------- sounds from the PC ----------
  async function bring(request){
    adding++; paintAdd()
    const r=await request.catch(()=>({error:'Couldn’t add those sounds. Try again.'}))
    adding--; paintAdd()
    if(r?.error) return say({text:r.error,tone:'attn'})
    const {added=[],outOfSight=0,pictures:pics=0}=r?.value ?? {}, {here,list:refused}=leftOut(r?.value ?? {},nameOf)
    const text=added.length===1 ? `Added ${nameOf(added[0].sound)}.` : added.length ? `Added ${added.length} sounds.` : ''
    if(refused.length) return say({text:[text,`${refused.length===1 ? added.length ? '1 wasn’t' : `${refused[0].name} wasn’t` : `${refused.length} weren’t`} added.`].filter(Boolean).join(' '),tone:'attn',act:'Show',run:()=>openRefused(refused),ms:12000})
    if(here) return already(here,pics ? ' Drop pictures one at a time, on a sound.' : '')
    if(pics) return say({text:[text,'Drop pictures one at a time, on a sound.'].filter(Boolean).join(' '),tone:'attn'})
    if(outOfSight){ const last=added.at(-1); return say({text:`${text} ${outOfSight===1 ? added.length===1 ? 'It’s' : '1 is' : `${outOfSight} are`} further down.`,act:'Show',run:()=>show(p=>p.id===last.pad)}) }
    if(added.length) say({text,undo:deck()?.rev ?? null})
  }
  function paintAdd(){
    setText(addButton.querySelector('span'),adding ? 'Adding…' : 'Add sounds')
    for(const name of ['aria-busy','aria-disabled']) setAttr(addButton,name,adding ? 'true' : null)
  }
  function add(){
    if(adding) return
    const cell=target ?? {tab:tabId()}
    void bring(port.import(cell))
    dropTarget()
  }
  addButton.addEventListener('click',add)
  // Files dropped beside the squares. The deck handles its own squares and
  // cancels the event; a picture dropped on open details dresses that sound.
  const files=e=>[...(e.dataTransfer?.types ?? [])].includes('Files')
  const page=slot.closest('.settingsPane') ?? slot
  // The whole gesture stays here: media-library.js takes files for the
  // channel on the document, and would refuse these.
  for(const type of ['dragenter','dragover','dragleave']) page.addEventListener(type,e=>{ if(files(e)) e.stopPropagation() })
  let over=0
  const dropping=yes=>{ if(!yes) over=0; side.classList.toggle('is-drop',yes) }
  page.addEventListener('dragenter',e=>{ if(files(e) && !deckHost.contains(e.target)){ e.preventDefault(); over++; dropping(true) } })
  page.addEventListener('dragleave',e=>{ if(files(e) && !deckHost.contains(e.target) && --over<=0) dropping(false) })
  page.addEventListener('dragover',e=>{ if(files(e) && !e.defaultPrevented){ e.preventDefault(); e.dataTransfer.dropEffect='copy' } })
  page.addEventListener('drop',e=>{
    dropping(false)
    if(!files(e) || e.defaultPrevented) return
    e.preventDefault(); e.stopPropagation()
    const list=[...e.dataTransfer.files], one=list.length===1 && /^image\//.test(list[0].type)
    if(one && panel?.sound && side.contains(e.target)) return void dress(panel.sound,'drop')
    void bring(port.drop({tab:tabId()}))
  })

  // ---------- pictures ----------
  let artError=null
  // from: 'pick' | 'drop' | 'preset' | 'file' | 'wave'
  async function dress(sound,from,ref){
    artError=null
    const r=await port.art(sound,from,ref)
    if(r?.error || r?.value?.shortened) artError={sound,tone:r.error?'attn':'hint',text:r.error ?? `Only the first ${r.value.shortened===true ? 10 : r.value.shortened} seconds are kept.`}
    if(panel?.sound===sound) panel.paint()
    else if(artError) say({text:artError.text,tone:artError.tone==='attn'?'attn':'info'})
    return r
  }
  function give(sound,picture){
    picked=null; library.hint(null)
    void dress(sound,picture.kind,picture.ref).then(r=>{ if(!r?.error) say({text:`${nameOf(sound)} has its picture.`}) })
  }

  // ---------- the side panel ----------
  let origin=null
  function open(next,{keep=false}={}){
    if(!panel && !keep) origin=side.contains(document.activeElement) ? {row:next.sound ?? next.control} : {node:document.activeElement}
    leave()
    artError=null
    panel=next
    arrange(side,[panel.root])
    panel.paint()
  }
  function leave(){ panel?.leave?.(); panel=null }
  function back({focus=true}={}){
    if(!panel) return
    const from=origin
    leave(); origin=null; mark(null)
    arrange(side,[library.root])
    library.visible(on)
    if(!focus) return
    if(from?.node?.isConnected && !side.contains(from.node) && from.node!==document.body) from.node.focus(); else library.focus(from?.row)
  }
  const backButton=(text,run)=>btn(text,'oa-btn--sm oa-btn--quiet sbBack',run,{ic:'chevron-left','aria-label':`Back to ${text==='Library' ? 'the library' : text}`})
  const field=(label,...kids)=>h('div',{class:'sbF',role:'group','aria-label':label},h('span',{class:'sbL',text:label}),...kids)

  async function preview(sound){
    if(playing(sound)) return void engine.stop(sound)
    const r=await port.preview(sound)
    if(r?.error) say({text:r.error,tone:'attn'})
  }
  const playing=sound=>port.state.live?.playing?.some(p=>p.sound===sound && !p.tx)

  // Everything about one sound (contract §5, Sound details).
  function openSound(sound,{pad=null,listen=false,keep=false}={}){
    if(!lib()[sound]) return
    pad ??= squareOf(p=>p.sound===sound)?.id ?? null
    let first=false
    const clip=()=>clips.get(sound), look=()=>deck()?.sounds[sound]
    const saveClip=fields=>quietly(engine.update(sound,fields))
    const art=h('span',{class:'sbSqArt'}), plate=h('span',{class:'sbSqName'})
    const name=h('input',{type:'text',maxlength:'40',autocomplete:'off',spellcheck:'false',id:'sbName'})
    let nameTimer=0
    const saveName=()=>{ clearTimeout(nameTimer); nameTimer=0; const v=reducedTo(name.value.trim(),40); if(v && v!==nameOf(sound)) void saveClip({name:v}) }
    name.addEventListener('input',()=>{ setText(plate,name.value.trim() || nameOf(sound)); clearTimeout(nameTimer); nameTimer=setTimeout(saveName,500) })
    name.addEventListener('blur',()=>{ saveName(); if(!name.value.trim()){ name.value=nameOf(sound); setText(plate,name.value) } })
    name.addEventListener('keydown',e=>{
      if(e.key==='Enter'){ e.preventDefault(); saveName(); name.select() }
      if(e.key==='Escape' && name.value!==nameOf(sound)){ e.preventDefault(); e.stopPropagation(); clearTimeout(nameTimer); nameTimer=0; name.value=nameOf(sound); setText(plate,name.value) }
    })
    const key=keyField({api,port,name:()=>nameOf(sound),hint:'One key, this sound.',who:{sound},movable:true,openKeybinds,
      current:()=>look()?.key ?? null,
      clear:()=>quietly(port.do('key',{sound,bind:null})),
      save:async(bind,move)=>{
        const r=await port.do('key',{sound,bind,...(move ? {take:true} : {})})
        if(r?.error) return r
        first=r?.value?.first===true      // it turned Sound keys on
        if(move) say({text:`${keyLabel(bind)} now plays ${nameOf(sound)}.`,undo:r?.value?.rev ?? null})
        return r
      },
      line:bind=>{
        const wipe=['Clear',()=>{ first=false; void quietly(port.do('key',{sound,bind:null})) }], again=['Try another key',()=>key.start()]
        if(!deck().soundKeys) return soundKeysOff(wake,wipe)
        const desk=onDesktop(sound,bind,again,wipe)
        if(desk) return desk
        const typed=hotkeys.typingNote(bind)
        if(typed) return {tone:'attn',text:typed,acts:[again,wipe]}
        if(first) return {tone:'ok',text:'Sound keys are now on.',acts:[wipe]}
        if(!port.state.live?.connected) return {tone:'hint',text:'Works once you’re in a server.',acts:[wipe]}
        return {tone:'ok',text:'Works in other apps and games.',acts:[wipe]}
      }})
    const grid=pictureGrid({label:'Pictures',pictures,pick:p=>p && void dress(sound,p.kind,p.ref)})
    grid.root.classList.add('is-row')
    const all=h('button',{type:'button',class:'sbPic is-more','aria-label':'All pictures and colours',title:'All pictures and colours',on:{click:()=>openPictures(sound,pad)}},svg('image'))
    const fit=seg([['fill','Fill'],['whole','Whole']],{value:'fill',pick:v=>{ fit.paint(v); void quietly(port.do('look',{sound,fit:v})) },'aria-label':'How the picture sits'})
    const artLine=h('p',{class:'sbLine',role:'status'})
    const trim=trimField(t=>void saveClip({trim:t}))
    const range=h('input',{type:'range',class:'sbRange',min:'0',max:'200',step:'5',id:'sbVolume','aria-label':'Volume',title:'Double-click for 100%'}), out=h('output',{for:'sbVolume'})
    let volTimer=0
    const paintVol=()=>{ setText(out,`${range.value}%`); setAttr(range,'aria-valuetext',`${range.value}%`) }
    const saveVol=()=>{ clearTimeout(volTimer); volTimer=0; void saveClip({volume:Number(range.value)}) }
    range.addEventListener('input',()=>{ paintVol(); volTimer ||= setTimeout(saveVol,300) })
    range.addEventListener('change',saveVol)
    range.addEventListener('dblclick',()=>{ range.value='100'; paintVol(); saveVol() })
    const lost=h('div',{class:'sbLost',hidden:true},h('p',{class:'sbLine is-attn'},svg('triangle-alert'),h('span',{text:'File missing'})),btn('Find it','oa-btn--sm',()=>void quietly(port.locate(sound))))
    const play=btn('Play for me','oa-btn--sm',()=>void preview(sound),{ic:'play',class:'oa-btn oa-btn--sm sbPlay'})
    const dots=btn('','oa-btn--sm oa-btn--quiet',()=>openMenu(dots,[
      {label:'Export…',run:()=>void engine.export(sound).then(r=>r?.error ? say({text:r.error,tone:'attn'}) : r?.value && say({text:`Saved ${r.value.name}.`}))},
      {label:'Show in folder',run:()=>void quietly(engine.reveal(sound))},
      {label:'Start over when pressed again',checked:!!clip()?.noOverlap,run:()=>void saveClip({noOverlap:!clip()?.noOverlap})},
      '-',{label:'Delete from this PC…',run:()=>askDelete(sound)}],`More for ${nameOf(sound)}`),{ic:'ellipsis','aria-label':'More',title:'More','aria-haspopup':'menu','aria-expanded':'false'})
    const off=btn('Remove','oa-btn--sm oa-btn--quiet',()=>void removePad(pad,nameOf(sound)),{title:'Takes it off the deck. The sound stays in your library.'})
    const putOn=btn('Add to deck','oa-btn--sm oa-btn--quiet',()=>void place({sound},{plus:true}))
    const root=h('section',{class:'sbIns','aria-label':nameOf(sound)},backButton('Library',()=>back()),
      h('div',{class:'sbInsBody'},
        h('div',{class:'sbTop'},h('div',{class:'sbSq','aria-hidden':'true'},art,plate),h('div',{class:'sbF'},h('label',{class:'sbL',for:'sbName',text:'Name'}),name)),
        lost,field('Key',key.root),field('Picture',h('div',{class:'sbPicRow'},grid.root,all),fit.root,artLine),trim.root,
        h('div',{class:'sbVolRow'},h('span',{class:'sbL'},h('span',{text:'Volume'}),out),range)),
      h('div',{class:'sbFoot'},play,h('span',{},dots,off,putOn)))
    const leaveSound=()=>{ if(nameTimer) saveName(); if(volTimer) saveVol(); trim.flush(); key.destroy() }
    open({root,sound,leave:leaveSound,
      paint(){
        if(!lib()[sound]) return back()
        if(!pad || !padOf(pad)) pad=squareOf(p=>p.sound===sound)?.id ?? null
        const c=clip(), l=look(), peaks=lib()[sound].peaks
        setAttr(root,'aria-label',nameOf(sound))
        pictures.fill(art,l,peaks)
        if(document.activeElement!==name){ if(name.value!==nameOf(sound) && !nameTimer) name.value=nameOf(sound); setText(plate,name.value || nameOf(sound)) }
        key.paint()
        // The picture in use comes first when it is not one of the five.
        const five=builtIn().filter(p=>FIVE.includes(p.ref)).sort((x,y)=>FIVE.indexOf(x.ref)-FIVE.indexOf(y.ref)), a=l?.art
        const mine=a && !five.some(p=>p.kind===a.kind && p.ref===a.ref) ? a.kind==='preset' ? builtIn().find(p=>p.ref===a.ref) : {...a,name:'Your picture'} : null
        grid.paint(mine ? [mine,...five.slice(0,4)] : five,a)
        fit.root.hidden=a?.kind!=='file'; fit.paint(a?.fit)
        const e=artError?.sound===sound ? artError : null
        artLine.className=`sbLine is-${e?.tone ?? 'hint'}`; setText(artLine,e?.text ?? '')
        trim.show(c,peaks)
        if(!volTimer && document.activeElement!==range || !range.dataset.set){ range.value=String(c?.volume ?? 100); range.dataset.set='1' }
        paintVol()
        lost.hidden=!lib()[sound].missing
        const busy=playing(sound)
        setText(play.lastChild,busy ? 'Stop' : 'Play for me'); play.disabled=!!lib()[sound].missing
        off.hidden=!pad; putOn.hidden=!!pad
      }},{keep})
    mark(pad)
    // "Click the sound, press the key": a click on a sound without one.
    if(listen && !look()?.key && !lib()[sound].missing) key.start({unasked:true}); else key.field.focus({preventScroll:true})
  }
  // What the key engine says about a saved key: a Wayland desktop still asks,
  // or something stopped it. null when there is nothing to add.
  function onDesktop(id,bind,again,wipe){
    const s=hotkeys.deckState(id)
    if(s.state==='confirm') return {tone:'hint',text:'Waiting for you to confirm it on your desktop.',acts:[wipe]}
    if(s.state==='refused') return {tone:'attn',text:`Your desktop didn’t accept ${keyLabel(bind)}.`,acts:[['Try again',()=>void quietly(hotkeys.retry())],wipe]}
    if(s.state==='error' && s.error) return {tone:'attn',text:s.error,acts:[again,wipe]}
    return null
  }
  async function removePad(pad,name){
    if(!pad) return
    const request=port.do('remove',{pad})
    back()
    const r=await request
    if(r?.error) return say({text:r.error,tone:'attn'})
    say({text:`Removed ${name}.`,undo:r?.value?.rev ?? null})
  }
  function askDelete(sound){
    const name=nameOf(sound)
    ask({title:`Delete ${name}?`,text:'This removes the file from your PC. You can’t undo it.',no:'Keep it',yes:'Delete',run:()=>{
      void engine.stop(sound)
      const request=port.delete(sound)
      void request.then(r=>{ if(r?.error) return say({text:r.error,tone:'attn'}); if(panel?.sound===sound) back(); say({text:`Deleted ${name}.`}) })
    }})
  }

  // All 16, your own, and the six colours.
  function openPictures(sound,pad=null,{keep=true}={}){
    if(!lib()[sound]) return
    const goBack=()=>{ openSound(sound,{pad,keep:true}); side.querySelector('.sbPic.is-more')?.focus() }
    const grid=pictureGrid({label:'Built-in pictures',pictures,pick:p=>p && void dress(sound,p.kind,p.ref)})
    const line=h('p',{class:'sbLine',role:'status'})
    const colors=h('div',{class:'sbColors',role:'radiogroup','aria-label':'Colour'},Object.entries(COLORS).map(([id,name])=>{
      const b=h('button',{type:'button',role:'radio','aria-label':name,title:name,'data-color':id,on:{click:()=>{
        // Both in this click: the waveform comes back in the colour you chose.
        if(deck()?.sounds[sound]?.art) void dress(sound,'wave')
        void quietly(port.do('look',{sound,color:id}))
      }}})
      b.style.setProperty('--t',`var(--oa-${id})`)
      return b
    }))
    colors.addEventListener('keydown',e=>{
      const list=[...colors.children], i=list.indexOf(document.activeElement), next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:5}[e.key]
      if(i<0 || next===undefined) return
      e.preventDefault(); const t=list[(next+6)%6]; t.focus(); t.click()
    })
    const pick=btn('Use my own picture','',()=>void dress(sound,'pick'),{ic:'image'})
    const title=btn(nameOf(sound),'oa-btn--sm oa-btn--quiet sbBack',goBack,{ic:'chevron-left','aria-label':`Back to ${nameOf(sound)}`})
    const root=h('section',{class:'sbIns','aria-label':`Picture for ${nameOf(sound)}`},title,
      h('div',{class:'sbInsBody'},grid.root,pick,line,field('Or a colour with its waveform',colors)))
    open({root,sound,esc:goBack,paint(){
      if(!lib()[sound]) return back()
      setText(title.lastChild,nameOf(sound))
      const l=deck()?.sounds[sound]
      grid.paint(builtIn(),l?.art)
      const e=artError?.sound===sound ? artError : null
      line.className=`sbLine is-${e?.tone ?? 'hint'}`; setText(line,e?.text ?? 'PNG, JPG, WebP or GIF. You can also drop one on the square.')
      const now=l?.art ? null : l?.color
      ;[...colors.children].forEach((b,i)=>{ const yes=b.dataset.color===now; setAttr(b,'aria-checked',String(yes)); b.tabIndex=yes || !now && !i ? 0 : -1 })
    }},{keep})
    mark(pad ?? squareOf(p=>p.sound===sound)?.id ?? null)
    ;(grid.root.querySelector('[aria-pressed="true"]') ?? grid.root.querySelector('button') ?? pick).focus({preventScroll:true})
  }

  // Control details (contract §5).
  function openControl(id,{pad=null}={}){
    const control=controls().find(c=>c.id===id)
    if(!control) return
    if(!control.choice) pad ??= squareOf(p=>p.action===id)?.id ?? null
    const action=keybindOf(id)
    let args=null, mine=null
    const list=()=>choices(control)
    const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y)
    const now=()=>pad ? padOf(pad)?.args : args ?? list()[0]?.args
    const choice=control.choice ? h('select',{id:'sbChoice'}) : null
    const what={channel:'Channel',set:'Whisper set'}[control.choice]
    choice?.addEventListener('change',()=>{
      args=list()[Number(choice.value)]?.args ?? null
      if(pad && args) void quietly(port.do('replace',{pad,action:id,args})).then(r=>{ if(r?.value?.pad && panel===mine){ pad=r.value.pad; mark(pad); panel.paint() } })
      else panel?.paint()
    })
    const face=h('span',{class:'sbSqArt'},svg(control.icon)), plate=h('span',{class:'sbSqName'})
    const key=keyField({api,port,name:()=>control.name,hint:`One key, this ${control.choice==='channel' ? 'channel' : control.choice==='set' ? 'set' : 'control'}.`,openKeybinds,
      current:()=>controlKey(id,pad),
      clear:()=>action ? setKeybindKey({api,port},action,null) : quietly(port.do('key',{pad,bind:null})),
      save:bind=>action ? setKeybindKey({api,port},action,bind) : port.do('key',{pad,bind}),
      line:bind=>{
        const wipe=['Clear',()=>{ void (action ? setKeybindKey({api,port},action,null) : quietly(port.do('key',{pad,bind:null}))).then(()=>key.paint()) }]
        const off=action && asleep({port,openKeybinds,wake},action)
        if(off) return {...off,acts:[...off.acts,wipe]}
        if(!action && !deck().soundKeys) return soundKeysOff(wake,wipe)
        const desk=!action && onDesktop(pad,bind,['Try another key',()=>key.start()],wipe)
        if(desk) return desk
        if(!port.state.live?.connected) return {tone:'hint',text:'Works once you’re in a server.',acts:[wipe]}
        return {tone:'ok',text:'Works in other apps and games.',acts:[wipe]}
      }})
    const off=btn('Remove','oa-btn--sm oa-btn--quiet',()=>void removePad(pad,control.name),{title:'Takes it off the deck.'})
    const putOn=btn('Add to deck','oa-btn--sm',()=>void place({control:id,name:control.name},{plus:true,args:now()}).then(r=>{ if(r?.value && panel?.control===id) back() }),{ic:'plus'})
    const empty=h('p',{class:'sbLine is-hint',text:control.choice==='channel' ? 'Connect to a server first.' : 'Make a whisper set first, in Keybinds.'})
    const root=h('section',{class:'sbIns','aria-label':control.name},backButton('Library',()=>back()),
      h('div',{class:'sbInsBody'},
        h('div',{class:'sbTop'},h('div',{class:'sbSq is-control','aria-hidden':'true'},face,plate),h('div',{class:'sbWhat'},h('b',{text:control.name}),h('span',{text:control.line}))),
        choice ? h('div',{class:'sbF'},h('label',{class:'sbL',for:'sbChoice',text:what}),choice,empty) : null,
        field('Key',key.root,action ? h('p',{class:'sbLine is-hint',text:'Same key as in Keybinds.'}) : null)),
      h('div',{class:'sbFoot'},h('span'),h('span',{},off,putOn)))
    open(mine={root,control:id,leave:()=>key.destroy(),paint(){
      if(pad && !padOf(pad)) return back()
      const all=list(), held=now()
      if(choice){
        // What the square already holds stays listed, also from another server.
        const options=[...all,...(held && !all.some(o=>same(o.args,held)) ? [{name:held.name ?? held.path?.at(-1) ?? 'On another server',args:held}] : [])]
        const sign=options.map(o=>o.name).join('\n')
        if(choice.dataset.sign!==sign){ choice.dataset.sign=sign; choice.replaceChildren(...options.map((o,i)=>new Option(o.detail ? `${o.name} (${o.detail})` : o.name,String(i)))) }
        const i=options.findIndex(o=>same(o.args,held)); if(i>=0) choice.value=String(i)
        choice.hidden=!options.length; empty.hidden=!!options.length
      }
      const live=port.state.live?.actions?.[pad] ?? port.state.live?.actions?.[id]
      setText(plate,live?.text ?? held?.name ?? held?.path?.at(-1) ?? control.text ?? control.name)
      // Only a square that holds a choice has a key of its own.
      key.root.parentElement.hidden=!action && !(pad && control.choice)
      key.paint()
      off.hidden=!pad; putOn.hidden=!!pad; putOn.disabled=!!control.choice && !held
    }})
    mark(pad)
    ;(key.root.parentElement.hidden ? root.querySelector('select,.sbBack') : key.field).focus({preventScroll:true})
  }

  function openRefused(list){
    const root=h('section',{class:'sbIns','aria-label':'Files that weren’t added'},backButton('Library',()=>back()),
      h('ul',{class:'sbInsBody sbRefused'},list.map(x=>h('li',{},h('b',{text:x.name}),h('span',{text:x.reason ?? x.error ?? ''})))))
    open({root,paint(){}})
    root.querySelector('button').focus()
  }

  // ---------- the deck's own clicks ----------
  function selected(what){
    if(quiet) return
    const id=what?.pad?.id ?? what?.pad
    if(id){
      const p=padOf(id)
      if(!p) return
      if(target){ target=null; library.hint(null) }
      if(p.kind==='sound') return picked ? give(p.sound,picked) : what.field==='picture' ? openPictures(p.sound,id,{keep:false}) : openSound(p.sound,{pad:id,listen:what.by==='click'})
      return openControl(p.action,{pad:id})
    }
    if(what?.cell) return aim(what.cell)
    target=null; library.hint(picked ? 'Click a sound to give it this picture' : null)
    if(panel) back({focus:false})
  }
  function aim(cell){
    if(panel) back({focus:false})
    picked=null; target={tab:cell.tab ?? tabId(),col:cell.col,row:cell.row}
    if(library.mode==='pictures') library.show('sounds')
    library.hint('Pick a sound for this square')
    mark({cell:target})
  }

  // Esc closes the nearest thing: a picked square or picture, then details.
  // Only then does it reach Settings.
  const dialog=slot.closest('dialog')
  const nearest=()=>{
    if(panel) return panel.esc ?? back
    if(target) return dropTarget
    if(picked) return ()=>{ picked=null; library.hint(null) }
    return null
  }
  ;(dialog ?? slot).addEventListener('keydown',e=>{
    if(!on || e.key!=='Escape' || e.defaultPrevented || e.isComposing || e.target.closest?.(':popover-open')) return
    const close=nearest()
    if(!close) return
    e.preventDefault(); e.stopImmediatePropagation(); close()
  })
  dialog?.addEventListener('cancel',e=>{ if(e.target===dialog && on && (rec || nearest())) e.preventDefault() })

  // Settings search lands on things in the library: have it there.
  document.getElementById('ssInput')?.addEventListener('input',()=>{ if(on && panel) back({focus:false}) })

  // ---------- painting ----------
  engine.on('clips',value=>{ clips=new Map(value.clips.map(c=>[c.id,c])); if(on) panel?.paint() })
  port.on((s,changed)=>{
    note.paint()
    if(changed.deck || changed.lib) library.changed()
    if(changed.deck){
      // Undo covers the last change only.
      if(s.deck.rev>(flash?.undo ?? Infinity)) hush()
      if(target && deck().tabs.find(t=>t.id===target.tab)?.pads.some(p=>p.col===target.col && p.row===target.row)){ target=null; library.hint(null) }
    }
    if(on) panel?.paint()
  })
  hotkeys.onStatus(()=>{ if(on){ panel?.paint(); library.changed() } })
  arrange(side,[library.root])
  paintAdd(); note.paint()

  return {
    say,
    visible(next){
      if(next===on) return
      on=next
      if(on){
        clips=new Map(engine.library.clips.map(c=>[c.id,c]))
        view=createDeckView({root:deckHost,host:'setup',port,controls:controls(),onselect:selected,onnote})
        library.visible(true); note.paint()
      }else{
        rec?.stop()
        if(panel) back({focus:false})
        target=picked=null; library.hint(null); library.visible(false)
        view?.destroy(); view=null
        sticky=seen=null; hush(); paintStrip()
      }
    },
    open({sound,pad,cell,field:part}={}){
      const p=pad && padOf(pad)
      if(p?.kind==='action') return openControl(p.action,{pad})
      if(p) sound=p.sound
      if(sound){
        if(panel) back({focus:false})
        return part==='picture' ? openPictures(sound,pad,{keep:false}) : openSound(sound,{pad})
      }
      if(panel) back({focus:false})
      if(cell) aim(cell)
      library.focus()
    },
  }
}
