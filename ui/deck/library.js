// The library beside the deck in Settings > Soundboard: sounds, controls and
// pictures, with search. Also the small DOM pieces setup.js and
// ui/soundboard.js share with it.
//
//   const library=createLibrary({port, controls, pictures, keyOf, addButton,
//     open({sound}|{control}, clicked), place(item), use(picture), play(sound)})
//   library.show('sounds'|'controls'|'pictures') · library.focus(id?)
//   library.hint(text|null)   the line above the list ("Pick a sound for…")
//
// Only the rows in view exist, so 1,000 sounds cost the same as 20. Names
// come from people and files: DOM text only, never markup.
import {icon} from '../icons.js'
import {bindLabel} from '../hotkeys.js'
import {beginDrag} from './drag.js'
import {PRESETS,waveform} from './art.js'

// ---------- DOM ----------
export function h(tag,props,...kids){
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
// Lucide paths ui/icons.js does not carry (one path each).
const EXTRA={
  image:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2zM7 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
  'picture-in-picture-2':'M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4M14 13h6a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2v-3a2 2 0 0 1 2 -2z',
  'undo-2':'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
}
export function svg(name,cls=''){
  const s=icon(EXTRA[name] ? 'info' : name)
  if(EXTRA[name]) s.firstElementChild.setAttribute('d',EXTRA[name])
  s.setAttribute('class','icon ic'+(cls?' '+cls:''))
  return s
}
export function btn(text,cls,onclick,{ic,...rest}={}){
  return h('button',{type:'button',class:'oa-btn'+(cls?' '+cls:''),on:onclick?{click:onclick}:null,...rest},ic?svg(ic):null,text?h('span',{text}):null)
}
export const setText=(node,text)=>{ if(node && node.textContent!==text) node.textContent=text }
export const setAttr=(node,name,value)=>{ if(value===null || value===undefined || value===false){ if(node.hasAttribute(name)) node.removeAttribute(name) } else if(node.getAttribute(name)!==String(value)) node.setAttribute(name,String(value)) }
// Keep children in this order without moving nodes already in place: a press
// that spans a repaint keeps its click, and focus stays put.
export function arrange(parent,nodes){
  let at=parent.firstChild
  const keep=new Set(nodes)
  while(at && !keep.has(at)){ const next=at.nextSibling; at.remove(); at=next }
  for(const node of nodes){
    if(node===at){ at=at.nextSibling; while(at && !keep.has(at)){ const next=at.nextSibling; at.remove(); at=next } continue }
    parent.insertBefore(node,at)
  }
}
// One choice of a few: arrows, Home and End move it.
export function seg(options,{value,pick,...props}){
  const items=options.map(([v,text])=>h('button',{type:'button',role:'radio','data-value':String(v),on:{click:()=>pick(v)}},h('span',{text})))
  const root=h('div',{class:'oa-seg sbSeg',role:'radiogroup',...props},items)
  const paint=now=>{ for(const b of items){ const on=b.dataset.value===String(now); setAttr(b,'aria-checked',String(on)); b.tabIndex=on?0:-1 } }
  root.addEventListener('keydown',e=>{
    const i=items.indexOf(document.activeElement), next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key]
    if(i<0 || next===undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault(); const t=items[(next+items.length)%items.length]; t.click(); t.focus()
  })
  paint(value)
  return {root,paint}
}

// ---------- words ----------
export function clock(ms){
  if(!Number.isFinite(ms)) return '–'
  const s=Math.max(0,Math.ceil(ms/1000-0.001)), m=Math.floor(s/60)
  return m>=60 ? `${Math.floor(m/60)}:${String(m%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}` : `${m}:${String(s%60).padStart(2,'0')}`
}
export function spoken(ms){
  if(!Number.isFinite(ms)) return ''
  const s=Math.max(1,Math.ceil(ms/1000-0.001)), m=Math.floor(s/60), n=(v,w)=>`${v} ${w}${v===1?'':'s'}`
  return [m && n(m,'minute'),(s%60 || !m) && n(s%60,'second')].filter(Boolean).join(' ')
}
export const count=(n,word)=>`${n} ${word}${n===1?'':'s'}`
// What an import or drop left out. here: sounds that already have a square on
// that tab. One of them alone gets its own sentence; otherwise they count as
// not added, like the refused ones.
export function leftOut({added=[],refused=[],here=[]},nameOf){
  if(here.length===1 && !added.length && !refused.length) return {here:here[0],list:[]}
  return {here:null,list:[...refused,...here.map(x=>({name:nameOf(x.sound),reason:'Already on this tab.'}))]}
}
// Search ignores capitals and accents.
export const fold=text=>String(text ?? '').normalize('NFD').replace(/\p{M}+/gu,'').toLowerCase().replace(/\s+/g,' ').trim()
export const keyLabel=bind=>bind ? bindLabel(bind) : ''

// ---------- pictures ----------
const presetOf=ref=>PRESETS.find(p=>p.id===ref)
// Fills a node with what a sound looks like: its picture or its waveform.
// Pictures are read when first shown, and the newest 200 are kept.
export function createPictures(port){
  const cache=new Map()
  function still(ref){
    const hit=cache.get(ref)
    if(hit){ cache.delete(ref); cache.set(ref,hit); return hit }
    const got=port.read(ref).then(r=>r?.value?.still ?? null,()=>null)
    void got.then(v=>{ if(!v && cache.get(ref)===got) cache.delete(ref) })
    cache.set(ref,got)
    if(cache.size>200) cache.delete(cache.keys().next().value)
    return got
  }
  function image(src,whole){ return h('img',{class:whole?'is-whole':'is-fill',alt:'',draggable:'false',src}) }
  return {
    fill(node,look,peaks){
      const art=look?.art, preset=art?.kind==='preset' ? presetOf(art.ref) : null
      const key=preset ? 'p'+art.ref : art?.kind==='file' ? `f${art.ref}|${art.fit}` : 'w'+(peaks ?? []).join()
      node.style.setProperty('--t',`var(--oa-${preset?.color ?? look?.color ?? 'id1'})`)
      if(node.sbArt===key) return
      node.sbArt=key
      if(preset) return node.replaceChildren(image(preset.src,true))
      if(art?.kind!=='file') return node.replaceChildren(waveform(peaks ?? []))
      node.replaceChildren()
      void still(art.ref).then(src=>{ if(node.sbArt===key) node.replaceChildren(src ? image(src,art.fit==='whole') : waveform(peaks ?? [])) })
    },
    thumb(look,peaks){ const n=h('span',{class:'sbTh'}); this.fill(n,look,peaks); return n },
  }
}
// A few across (soundboard.css), arrow keys inside. value: {kind,ref} of the one in use.
export function pictureGrid({label,pictures,pick,drag=false}){
  const root=h('div',{class:'sbPicGrid',role:'group','aria-label':label})
  let items=[]
  root.addEventListener('click',e=>{ const b=e.target.closest('button'); if(b) pick(items[+b.dataset.i],b) })
  if(drag) root.addEventListener('pointerdown',e=>{
    const b=e.target.closest('button'), p=b && items[+b.dataset.i]
    if(p) beginDrag(e,{kind:'picture',from:p.kind,ref:p.ref,name:p.name,thumb:()=>pictures.thumb({art:p})})
  })
  root.addEventListener('keydown',e=>{
    const list=[...root.children], i=list.indexOf(document.activeElement)
    const across=list.filter(b=>b.offsetTop===list[0]?.offsetTop).length
    const next={ArrowRight:i+1,ArrowLeft:i-1,ArrowDown:i+across,ArrowUp:i-across,Home:0,End:list.length-1}[e.key]
    if(i<0 || next===undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault(); const t=list[next]; if(!t) return
    for(const b of list) b.tabIndex=b===t?0:-1
    t.focus()
  })
  return {root,
    paint(list,value){
      items=list
      while(root.children.length>list.length) root.lastChild.remove()
      const have=root.contains(document.activeElement) ? [...root.children].indexOf(document.activeElement) : -1
      const on=list.findIndex(p=>value && p.kind===value.kind && p.ref===value.ref), stop=have>=0 && have<list.length ? have : Math.max(0,on)
      list.forEach((p,i)=>{
        const b=root.children[i] ?? root.appendChild(h('button',{type:'button',class:'sbPic','data-i':String(i)}))
        pictures.fill(b,{art:p})
        setAttr(b,'aria-label',p.name); setAttr(b,'title',p.kind==='preset'?p.name:null); setAttr(b,'aria-pressed',String(i===on))
        b.tabIndex=i===stop?0:-1
      })
    }}
}
export const builtIn=()=>PRESETS.map(p=>({kind:'preset',ref:p.id,name:p.name,fit:'whole'}))
// Your own pictures, each once, however many sounds use it.
export function ownPictures(deck,lib){
  const out=new Map()
  for(const [id,s] of Object.entries(deck?.sounds ?? {})) if(s.art?.kind==='file' && !out.has(s.art.ref)) out.set(s.art.ref,{...s.art,name:`Picture of ${lib[id]?.name ?? 'a sound'}`})
  return [...out.values()]
}

// ---------- a long list ----------
const ROW=48
function longList({label,make,paint,enter,move}){
  const sizer=h('div',{class:'sbRows',role:'presentation'}), root=h('div',{class:'sbList',role:'grid','aria-label':label},sizer)
  const nodes=new Map()
  let items=[], at=new Map(), active=null, drawn=''
  function draw(force){
    const top=root.scrollTop, height=root.clientHeight || 480
    const from=Math.max(0,Math.floor(top/ROW)-5), to=Math.min(items.length,Math.ceil((top+height)/ROW)+5)
    const held=root.contains(document.activeElement) ? at.get(active) : undefined
    if(!force && drawn===`${from}|${to}|${held}`) return
    drawn=`${from}|${to}|${held}`
    const show=[]
    for(let i=from;i<to;i++) show.push(i)
    // The focused row stays, or its focus would fall out of the page.
    if(held!==undefined && (held<from || held>=to)) held<from ? show.unshift(held) : show.push(held)
    const want=new Set(show.map(i=>items[i].id))
    for(const [id] of nodes) if(!want.has(id)) nodes.delete(id)
    arrange(sizer,show.map(i=>{
      const item=items[i]
      let node=nodes.get(item.id)
      if(!node){ node=make(item); node.dataset.id=item.id; nodes.set(item.id,node) }
      node.style.top=`${i*ROW}px`
      setAttr(node,'aria-rowindex',i+1)
      node.querySelector('.sbLiMain').tabIndex=item.id===active?0:-1
      paint(node,item)
      return node
    }))
  }
  root.addEventListener('scroll',()=>draw(false),{passive:true})
  new ResizeObserver(()=>draw(false)).observe(root)
  function go(i,part='.sbLiMain'){
    if(!items.length) return
    i=Math.max(0,Math.min(items.length-1,i))
    active=items[i].id
    const top=i*ROW, view=root.clientHeight
    if(top<root.scrollTop) root.scrollTop=top
    else if(top+ROW>root.scrollTop+view) root.scrollTop=top+ROW-view
    draw(true)
    nodes.get(active)?.querySelector(part)?.focus({preventScroll:true})
  }
  root.addEventListener('focusin',e=>{
    const id=e.target.closest('.sbLi')?.dataset.id
    if(!id || id===active) return
    const was=nodes.get(active); if(was) was.querySelector('.sbLiMain').tabIndex=-1
    active=id; nodes.get(id).querySelector('.sbLiMain').tabIndex=0
  })
  root.addEventListener('keydown',e=>{
    const row=e.target.closest('.sbLi')
    if(!row || e.altKey || e.ctrlKey || e.metaKey) return
    const i=at.get(row.dataset.id), page=Math.max(1,Math.floor(root.clientHeight/ROW)-1)
    if(e.key==='ArrowLeft' || e.key==='ArrowRight'){
      const parts=[...row.querySelectorAll('button')], next=parts[parts.indexOf(e.target)+(e.key==='ArrowRight'?1:-1)]
      e.preventDefault(); next?.focus({preventScroll:true}); return
    }
    const next={ArrowDown:i+1,ArrowUp:i-1,PageDown:i+page,PageUp:i-page,Home:0,End:items.length-1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    if(e.key==='ArrowUp' && i===0) return move?.()
    go(next)
  })
  root.addEventListener('click',e=>{ const row=e.target.closest('.sbLi'); if(row) enter(items[at.get(row.dataset.id)],e.target.closest('button'),e.detail>0) })
  return {root,go,
    itemAt:node=>items[at.get(node?.closest('.sbLi')?.dataset.id)],
    index:id=>at.get(id),
    get items(){ return items },
    set(next,{top=false}={}){
      items=next; at=new Map(next.map((x,i)=>[x.id,i]))
      if(!at.has(active)) active=next[0]?.id ?? null
      sizer.style.height=`${next.length*ROW}px`
      setAttr(root,'aria-rowcount',next.length)
      if(top) root.scrollTop=0
      draw(true)
    }}
}

// ---------- what a control does, in the small library ----------
// Settings this narrow shows a control's name only (same width as in
// soundboard.css). The rest is in this tooltip: after 400 ms of hover, at once
// with the keyboard. Its own, in the top layer: the app's shared one
// (ui/tooltip.js) opens behind the Settings dialog, and a title never shows
// for the keyboard. Screen readers have it all in the row's name.
const small=matchMedia('(max-width:1000px)')
function controlTip(list){
  const name=h('div',{class:'oa-tip__name'}), what=h('div',{class:'oa-tip__what'}), box=h('div',{class:'oa-tip sbTip',popover:'manual','aria-hidden':'true'},name,what)
  let row=null, timer=0
  function hide(){ clearTimeout(timer); row=null; if(box.matches(':popover-open')) box.hidePopover() }
  function show(next){
    const item=list.itemAt(next)
    if(!next.isConnected || !item?.control) return hide()
    clearTimeout(timer); row=next
    name.replaceChildren(item.name,item.key ? h('span',{class:'oa-kbd',text:item.key}) : ''); what.textContent=item.sub
    if(!box.matches(':popover-open')) box.showPopover()
    const r=next.getBoundingClientRect(), w=box.offsetWidth, tall=box.offsetHeight, above=r.top-8-tall
    box.style.left=`${Math.round(Math.max(8,Math.min(r.left+r.width/2-w/2,innerWidth-8-w)))}px`
    box.style.top=`${Math.round(above<8 ? r.bottom+8 : above)}px`
  }
  // The plus has a title of its own.
  const at=e=>small.matches && !e.target.closest('.sbLiAdd') ? e.target.closest('.sbLi') : null
  list.root.addEventListener('pointerover',e=>{ const next=at(e); if(next && next===row) return; hide(); if(next) timer=setTimeout(()=>show(next),400) })
  list.root.addEventListener('pointerleave',hide)
  list.root.addEventListener('focusin',e=>{ const next=at(e); if(next && e.target.matches(':focus-visible')) show(next); else hide() })
  for(const type of ['focusout','pointerdown']) list.root.addEventListener(type,hide)
  // The keyboard scrolls the list to its row; the tooltip goes along.
  list.root.addEventListener('scroll',()=>{ if(row?.querySelector(':focus-visible')) show(row); else hide() },{passive:true})
  addEventListener('blur',hide); addEventListener('resize',hide)
  list.root.addEventListener('keydown',e=>{ if(e.key==='Escape' || e.key==='Enter' || e.key===' ') hide() })
  return {box,hide}
}

// ---------- the library ----------
const byName=new Intl.Collator(undefined,{sensitivity:'base',numeric:true})
export function createLibrary({port,controls,argsOf=()=>undefined,pictures,keyOf,addButton,open,place,use,play}){
  let mode='sounds', query='', index=[], stale=true, frame=0, on=false
  const search=h('input',{type:'search',id:'sbLibSearch',autocomplete:'off',spellcheck:'false',maxlength:'60'})
  const tabs=seg([['sounds','Sounds'],['controls','Controls'],['pictures','Pictures']],{value:mode,pick:m=>show(m),'aria-label':'What to show'})
  const line=h('p',{class:'sbPick',role:'status',hidden:true})
  const none=h('div',{class:'sbNone',hidden:true})
  const sounds=longList({label:'Sounds',make,paint,move:()=>search.focus(),
    enter:(item,button,clicked)=>{
      if(!button) return
      if(button.classList.contains('sbLiPlay')) return item.sound ? play(item.sound) : open(item)
      if(button.classList.contains('sbLiAdd')) return place(item,{plus:true})
      open(item,clicked)
    }})
  const tooltip=controlTip(sounds)
  const own=h('p',{class:'sbOwn',text:'Yours'})
  const presetGrid=pictureGrid({label:'Built-in pictures',pictures,pick:use,drag:true}), ownGrid=pictureGrid({label:'Your pictures',pictures,pick:use,drag:true})
  const pics=h('div',{class:'sbPicList',hidden:true},presetGrid.root,own,ownGrid.root)
  const root=h('div',{class:'sbLib',role:'region','aria-label':'Library'},
    h('label',{class:'oa-input sbSearch'},svg('search'),search),tabs.root,line,none,sounds.root,pics,addButton,tooltip.box)

  sounds.root.addEventListener('pointerdown',e=>{
    const item=sounds.itemAt(e.target)
    if(!item) return
    beginDrag(e,item.sound ? {kind:'sound',sound:item.sound,name:item.name,thumb:()=>pictures.thumb(item.look,item.peaks)}
      : {kind:'control',action:item.control,args:item.args,name:item.name,thumb:()=>svg(item.icon)})
  })
  search.addEventListener('input',()=>{ query=search.value; paintList({top:true}) })
  search.addEventListener('keydown',e=>{
    if(e.key==='Escape' && search.value){ e.preventDefault(); e.stopPropagation(); clear() }
    if(e.key==='ArrowDown'){ e.preventDefault(); if(mode==='pictures') pics.querySelector('button[tabindex="0"]')?.focus(); else sounds.go(0) }
    // The first match, without leaving the field.
    if(e.key==='Enter'){ e.preventDefault(); if(query.trim() && mode!=='pictures' && sounds.items.length) open(sounds.items[0]) }
  })
  small.addEventListener('change',()=>paintList())
  function clear(){ search.value=query=''; paintList({top:true}); search.focus() }

  function make(item){
    const art=h('span',{class:'sbTh','aria-hidden':'true'})
    return h('div',{class:'sbLi',role:'row'},
      h('span',{role:'gridcell'},h('button',{type:'button',class:'sbLiPlay',tabindex:'-1'},art,item.sound?svg('play','sbPlayIc'):null)),
      h('span',{role:'gridcell',class:'sbLiCell'},h('button',{type:'button',class:'sbLiMain',tabindex:'-1'},h('b'),h('small'))),
      h('span',{role:'gridcell',class:'sbLiEnd'},h('span',{class:'sbKey','aria-hidden':'true'}),h('button',{type:'button',class:'sbLiAdd',tabindex:'-1'},svg('plus'))))
  }
  function paint(node,item){
    const [play,main,add]=node.querySelectorAll('button'), key=node.querySelector('.sbKey'), art=play.firstElementChild
    if(item.sound) pictures.fill(art,port.state.deck?.sounds[item.sound],port.state.lib[item.sound]?.peaks)
    else if(art.sbArt!==item.icon){ art.sbArt=item.icon; art.classList.add('is-control'); art.replaceChildren(svg(item.icon)) }
    setText(main.firstChild,item.name); setText(main.lastChild,item.sub)
    main.lastChild.classList.toggle('is-attn',!!item.missing)
    setText(key,item.key); key.hidden=!item.key
    setAttr(main,'aria-label',[item.name,item.said,item.key && `key ${item.key}`].filter(Boolean).join(', '))
    setAttr(main,'title',item.control && small.matches ? null : item.key ? `${item.name}, ${item.key}` : item.name)
    setAttr(play,'aria-label',item.sound ? `Play ${item.name} for me` : item.name)
    setAttr(add,'aria-label',`Add ${item.name} to the next empty square`); setAttr(add,'title','Add to the next empty square')
  }

  // Sounds that are on no tab first, by name; then the rest, in deck order.
  // Which tab is only worth a line when there are several.
  function build(){
    const {deck,lib}=port.state, on=new Map()
    deck?.tabs.forEach((t,ti)=>{ for(const p of t.pads) if(p.kind==='sound'){
      const w=on.get(p.sound) ?? {names:[],order:ti*1e8+p.row*1e4+p.col}
      if(!w.names.includes(t.name)) w.names.push(t.name)
      on.set(p.sound,w)
    } })
    index=Object.entries(lib).map(([sound,s])=>{
      const w=on.get(sound), key=keyLabel(deck?.sounds[sound]?.key), names=w?.names ?? []
      const where=!w || deck.tabs.length<2 ? '' : names.length<3 ? `On ${names.join(' and ')}` : `On ${names.length} tabs`
      return {id:sound,sound,name:s.name,key,missing:!!s.missing,sub:s.missing ? 'File missing' : where || clock(s.durationMs),said:[s.missing ? 'file missing' : spoken(s.durationMs),where && where.replace(/^On/,'on')].filter(Boolean).join(', '),
        order:w?.order ?? -1,find:fold(s.name),keyFind:fold(key),look:deck?.sounds[sound],peaks:s.peaks}
    })
    index.sort((a,b)=>a.order-b.order || byName.compare(a.name,b.name))
    stale=false
  }
  const keyHit=(key,q)=>!!key && (key===q || q.length>1 && (key.startsWith(q) || key.replace(/ /g,'')===q.replace(/ /g,'')))
  function matches(){
    const q=fold(query)
    if(mode==='sounds'){ if(stale) build(); return q ? index.filter(x=>x.find.includes(q) || keyHit(x.keyFind,q)) : index }
    return controls().map(c=>({id:c.id,control:c.id,args:argsOf(c),name:c.name,sub:c.line,said:c.line,key:keyLabel(keyOf(c.id)),icon:c.icon})).filter(c=>!q || fold(c.name).includes(q) || fold(c.sub).includes(q) || keyHit(fold(c.key),q))
  }
  function paintList({top=false}={}){
    if(!on) return
    const n=Object.keys(port.state.lib).length, q=query.trim()
    setAttr(search,'placeholder',mode==='sounds' ? n ? `Search ${count(n,'sound')}` : 'Search sounds' : `Search ${mode}`)
    setAttr(search,'aria-label',`Search ${mode}`)
    let found
    if(mode==='pictures'){
      const hit=list=>q ? list.filter(p=>fold(p.name).includes(fold(q))) : list
      const built=hit(builtIn()), mine=hit(ownPictures(port.state.deck,port.state.lib))
      presetGrid.paint(built); ownGrid.paint(mine); own.hidden=!mine.length
      found=built.length+mine.length
    }else{
      const list=matches()
      setAttr(sounds.root,'aria-label',mode==='sounds'?'Sounds':'Controls')
      sounds.set(list,{top}); found=list.length
    }
    const first=mode==='sounds' && !n
    pics.hidden=mode!=='pictures' || !found; sounds.root.hidden=mode==='pictures' || !found
    none.hidden=!!found
    // One Add button: in the empty library's text, else at the foot.
    addButton.classList.toggle('oa-btn--primary',first)
    if(!first && addButton.parentNode!==root) root.append(addButton)
    tooltip.hide()
    if(!found){
      const kind=first ? 'first' : `${mode}|${q}`
      if(none.dataset.kind!==kind){
        none.dataset.kind=kind
        none.replaceChildren(...first ? [h('b',{text:'No sounds yet'}),h('span',{text:'Drop sound files anywhere on this page, or pick some from your PC. WAV, MP3, OGG, Opus, FLAC or M4A.'}),addButton]
          : [h('span',{role:'status',text:`No ${mode} match “${q}”.`}),btn('Clear search','oa-btn--sm',clear)])
      }
    }else delete none.dataset.kind
  }
  function show(next){
    if(next===mode) return
    mode=next; tabs.paint(mode); paintList({top:true})
  }
  return {root,show,paintList,
    get mode(){ return mode },
    // Changes from the port, drawn once per frame however many arrive.
    changed(){ stale=true; if(on && !frame) frame=requestAnimationFrame(()=>{ frame=0; paintList() }) },
    visible(next){ on=next; if(on) paintList() },
    hint(text){ setText(line,text ?? ''); line.hidden=!text },
    // The row someone came from, or the search field.
    focus(id){
      const i=id===undefined ? undefined : sounds.index(id)
      if(i===undefined || sounds.root.hidden) search.focus(); else sounds.go(i)
    },
    search(text){ search.value=query=text; paintList({top:true}) }}
}
