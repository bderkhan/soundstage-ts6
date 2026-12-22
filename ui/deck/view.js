// The deck itself, drawn the same way in the deck window, Settings and the
// docked column. port: ui/deck/port.js. controls: actions.js list.
//   host: 'window' | 'setup' | 'column'
//   onselect: {pad:id, field?, by?:'click'} | {cell:{tab,col,row}} | null
//             (Settings only). by: a left click on the square itself, the one
//             way in where the details start listening for a key.
//   onnote:   {words, icon, tone:'attn'|'info', button?, run?, sticky?} | null.
//             Settings shows the view's messages in its own strip, so there the
//             view draws none. null: the last one no longer applies.
//
// Every position in view is one lasting button; what it shows is repainted
// when that position's own content changes. So a press or the keyboard focus
// never sits on an element that a redraw takes away, and one edit touches one
// or two squares, not a hundred.
//
// Main owns the deck. This file sends edits, and draws what main sends back.
import {beginDrag,cancelDrag,dragging,dropZone,retarget} from './drag.js'
import {PRESETS,waveform} from './art.js'
import {icon} from '../icons.js'
import {tip} from '../tooltip.js'
import {bindFromEvent,bindLabel,conflictText,typingNote} from '../hotkeys.js'

const BIG=96, FLOOR=56, FLOOR_SETUP=48, BAR=44, PAD=12
const NOTE_MS=6000, TAB_HOLD_MS=500, FLICK_MS=400, TAP_MS=300, MOVING_MAX=25
const gapOf=k=>k<72 ? 6 : 8

// ---------- small helpers ----------
const NS='http://www.w3.org/2000/svg'
// Lucide (ISC) glyphs ui/icons.js doesn't have, one path each like the rest.
const PATHS={
  'undo-2':'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11',
  replace:'M14 4a1 1 0 0 1 1-1M15 10a1 1 0 0 1-1-1M21 4a1 1 0 0 0-1-1M21 9a1 1 0 0 1-1 1M3 7l3 3 3-3M6 10V5a2 2 0 0 1 2-2h2M4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z',
  move:'M12 2v20M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M5 9l-3 3 3 3M9 5l3-3 3 3',
  image:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
  'file-audio':'M4 6.835V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-.343M14 2v5a1 1 0 0 0 1 1h5M2 19a2 2 0 0 1 4 0v1a2 2 0 0 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 0 1-4 0v-1a2 2 0 0 1 4 0',
  'file-x':'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5M14.5 12.5l-5 5M9.5 12.5l5 5',
}
// Lucide's names for glyphs ui/icons.js keeps under another one.
const ALIAS={x:'close','layout-grid':'grid','volume-2':'speaker','mic-off':'mute','headphone-off':'headphoneOff'}
const SOLID=new Set(['square','play','pause'])
function glyph(name){
  let svg
  if(PATHS[name]){
    svg=document.createElementNS(NS,'svg')
    const path=document.createElementNS(NS,'path')
    svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true')
    path.setAttribute('d',PATHS[name]); svg.append(path)
  }else svg=icon(ALIAS[name] ?? name)
  svg.setAttribute('class','sd-ic'+(SOLID.has(name) ? ' solid' : ''))
  return svg
}
function h(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v===undefined || v===null || v===false) continue
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k.startsWith('on')) node[k]=v
    else node.setAttribute(k,v===true ? '' : v)
  }
  if(tag==='button') node.type='button'
  node.append(...kids.filter(Boolean))
  return node
}
const attr=(node,name,value)=>{
  if(value===null || value===undefined || value===false){ if(node.hasAttribute(name)) node.removeAttribute(name) }
  else if(node.getAttribute(name)!==String(value)) node.setAttribute(name,value)
}
const text=(node,value)=>{ if(node.textContent!==value) node.textContent=value }
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n))
const plural=(n,one,many)=>n===1 ? one : many
const clock=ms=>{ const s=Math.max(0,Math.ceil(ms/1000)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}` }
function spoken(ms){
  const s=Math.max(1,Math.round((ms ?? 0)/1000)), m=Math.floor(s/60), r=s%60
  return [m && `${m} ${plural(m,'minute','minutes')}`,(r || !m) && `${r} ${plural(r,'second','seconds')}`].filter(Boolean).join(' ')
}

// ---------- keys ----------
const keyName=bind=>bind ? bindLabel(bind) : ''
// On a square. A long one is narrow; if it still doesn't fit it loses its front
// (deck.css), so the key itself stays. bdi keeps its own order.
const keyChip=name=>name ? h('span',{class:name.length>8 ? 'kc long' : 'kc'},h('bdi',{text:name})) : null

// ---------- sizes ----------
// The largest square at which n of them, with their gaps, fit in `room`.
function fit(n,room){
  const wide=Math.floor((room-(n-1)*8)/n)
  return wide>=72 ? wide : Math.min(71,Math.floor((room-(n-1)*6)/n))
}
// One size for the whole deck window: every column and row fits the screen's
// work area with 8 px to spare on each side (contract, section 2).
export const squareSize=({cols,rows},width,height)=>clamp(Math.min(fit(cols,width-16-2*PAD),fit(rows,height-16-BAR-PAD)),FLOOR,BIG)

// ---------- pictures (shared by the views of one page) ----------
const pictures=new Map()   // ref -> {anim?,still} | null (can't be read) | Promise
function picture(port,ref){
  if(pictures.has(ref)) return pictures.get(ref)
  const job=port.read(ref).then(r=>r?.value?.still ? r.value : null,()=>null).then(value=>{
    pictures.set(ref,value)
    // A failed read is tried again when a square next asks, but not at once.
    if(!value) setTimeout(()=>{ if(pictures.get(ref)===null) pictures.delete(ref) },5000)
  })
  pictures.set(ref,job)
  return job
}

// ---------- controls ----------
const TONES={live:'live',attn:'attn',rec:'recs'}

// ---------- the strip ----------
const REASONS={
  deafened:['headphone-off','Deafened. Sounds are paused.','Undeafen','undeafen'],
  whispering:['ear','Whispering. Sounds are paused.'],
  disconnected:['wifi-off','Not connected. Only you hear sounds.'],
  lost:['wifi-off','Lost the connection. Only you hear sounds.'],
  novoice:['log-in','Not in voice. Only you hear sounds.','Join voice','joinVoice'],
  muted:['mic-off','Muted. Only you hear sounds.','Unmute','unmute'],
  away:['clock','Away. Only you hear sounds.','I’m back','back'],
  talkpower:['hand','You can’t talk in this channel. Only you hear sounds.'],
  starting:['mic','Your mic is starting. Only you hear sounds.'],
  codec:['circle-alert','This channel can’t carry sounds. Only you hear them.'],
}
const PAUSED=new Set(['deafened','whispering'])
const PICTURES_ONE='Drop pictures one at a time, on a sound.'
const REBUILT={deck:'Your deck couldn’t be read, so it was rebuilt from your sounds. The old file is kept.',
  library:'Your sound list couldn’t be read, so it was rebuilt from your files. Some names may be missing.'}

export function createDeckView({root,host,port,controls=[],onselect=()=>{},onnote=()=>{}}){
  const windowed=host==='window', setup=host==='setup', column=host==='column'
  const off=[]
  const listen=(node,type,fn,options)=>{ node.addEventListener(type,fn,options); off.push(()=>node.removeEventListener(type,fn,options)) }
  const later=new Set()
  const after=(ms,fn)=>{ const t=setTimeout(()=>{ later.delete(t); fn() },ms); later.add(t); return t }
  const stop=t=>{ clearTimeout(t); later.delete(t) }

  let deck=null, lib={}, live=null, win={}
  let openTab=null                                 // the open tab's id
  let pads=[], byCell=new Map(), byId=new Map()    // its squares
  const offsets=new Map()                          // tab id -> {x,y}, how far it is scrolled
  let at={col:0,row:0}                             // the square Tab goes to
  let selected=null                                // {pad} | {cell} (Settings)
  let size={k:BIG,cols:5,rows:3,see:{cols:5,rows:3}}
  let stretch=null                                 // an edge is being dragged: {cols,rows,w,h}
  let destroyed=false

  // ---------- the page ----------
  const status=h('p',{class:'sd-say',role:'status','aria-live':'polite'})
  const tabList=h('div',{class:'sd-tabs',role:'tablist','aria-label':'Deck tabs'})
  const tabOne=h('button',{class:'sd-tab one','aria-haspopup':'menu','aria-selected':'true',hidden:true},h('span'),glyph('chevron-down'))
  const tabMore=h('button',{class:'sd-tool','aria-haspopup':'menu','aria-label':'More tabs',hidden:true},glyph('chevron-down'))
  const tabAdd=h('button',{class:'sd-tab add','aria-label':'New tab',hidden:true},glyph('plus'))
  const tabArea=h('div',{class:'sd-tabarea'},tabList,tabOne,tabMore,tabAdd)
  const tool=(name,label,props={},words='')=>h('button',{class:'sd-tool','aria-label':label,hidden:true,...props},glyph(name),h('span',{text:words,hidden:!words}))
  const tools={
    more:tool('chevron-down','',{class:'sd-tool more'},' '),
    stop:tool('square','Stop all sounds',{class:'sd-tool air'},'Stop'),
    size:tool('layout-grid','Deck size',{'aria-haspopup':'dialog'},' '),
    volume:tool('volume-2','Volume',{'aria-haspopup':'dialog'}),
    setup:tool('pencil','Set up'),
    rest:tool('ellipsis','More',{'aria-haspopup':'menu'}),
    pin:tool('pin','Keep open',{'aria-pressed':'false'}),
    close:tool('x','Close'),
  }
  const toolbar=h('div',{class:'sd-tools',role:'toolbar','aria-label':'Deck'},...Object.values(tools))
  const bar=h('div',{class:'sd-bar'},tabArea,h('span',{class:'sp'}),toolbar)
  const grid=h('div',{class:'sd-grid',role:'grid'})
  const view=h('div',{class:'sd-view'},grid)
  const strip=h('div',{class:'sd-nbar',hidden:true})
  const readout=h('div',{class:'sd-size','aria-hidden':'true',hidden:true})
  const frame=h('section',{class:column ? 'sd-col' : 'sd-win'+(setup ? ' sd-in' : ''),'aria-label':'Sound Deck'},bar,view,strip,readout)
  root.classList.add('sd-root','sd-'+host)
  root.replaceChildren(frame,status)

  const say=words=>{ status.textContent=''; status.append(words) }
  // In Settings the shared tooltip would open behind the dialog.
  function hint(node,name,{what='',key=''}={}){
    if(setup) attr(node,'title',[name,key && `(${key})`,what].filter(Boolean).join(' ') || null)
    else if(name) tip(node,{name,what,key})
    else for(const a of ['data-tip','data-tip-what','data-tip-key']) attr(node,a,null)
  }
  for(const [name,node] of Object.entries(tools)) if(!['more','size'].includes(name)) hint(node,node.getAttribute('aria-label'))
  hint(tabAdd,'New tab'); hint(tabMore,'More tabs')

  // ---------- reading the deck ----------
  const tabs=()=>deck?.tabs ?? []
  const tab=()=>tabs().find(t=>t.id===openTab) ?? tabs()[0] ?? null
  const offset=()=>{ const id=tab()?.id ?? ''; if(!offsets.has(id)) offsets.set(id,{x:0,y:0}); return offsets.get(id) }
  const cellKey=(col,row)=>col+','+row
  const anyPad=id=>byId.get(id) ?? tabs().flatMap(t=>t.pads).find(p=>p.id===id) ?? null
  const soundName=id=>lib[id]?.name ?? 'Sound'
  const listed=()=>(typeof controls==='function' ? controls() : controls) ?? []
  const actionOf=pad=>listed().find(c=>c.id===pad.action) ?? {}
  const stateOf=pad=>live?.actions?.[pad.id] ?? live?.actions?.[pad.action] ?? null
  const holds=pad=>pad.kind==='action' && !!actionOf(pad).hold
  const nameOf=pad=>pad.kind==='sound' ? soundName(pad.sound) : stateOf(pad)?.text || pad.args?.name || actionOf(pad).text || actionOf(pad).name || 'Control'
  const keyOf=pad=>pad.kind==='sound' ? deck.sounds?.[pad.sound]?.key : pad.key ?? stateOf(pad)?.key
  const playingOn=pad=>pad.kind!=='sound' ? null : (live?.playing ?? []).find(p=>p.pad && byId.has(p.pad) ? p.pad===pad.id : p.sound===pad.sound) ?? null
  const calm=()=>!!win.reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches
  const popup=()=>windowed && win.mode==='popup'
  function reach(){
    let {cols,rows}=deck.grid
    for(const p of pads){ cols=Math.max(cols,p.col+1); rows=Math.max(rows,p.row+1) }
    return {cols,rows}
  }
  // The first free square of a tab in reading order, then a new row below.
  function firstEmpty(t){
    const taken=new Set((t?.pads ?? []).map(p=>cellKey(p.col,p.row)))
    for(let row=0;;row++) for(let col=0;col<deck.grid.cols;col++) if(!taken.has(cellKey(col,row))) return {col,row}
  }
  function index(){
    pads=[...(tab()?.pads ?? [])].sort((a,b)=>a.row-b.row || a.col-b.col)
    byCell=new Map(pads.map(p=>[cellKey(p.col,p.row),p])); byId=new Map(pads.map(p=>[p.id,p]))
  }

  // ---------- sizes and scrolling ----------
  // The deck scrolls by whole squares, whatever the cause: squares placed
  // outside its size, a screen too small for it, or no room for the strip.
  const rowsOfCells=[]   // [{row, cells:[cell]}]
  const cells=()=>rowsOfCells.flatMap(r=>r.cells)
  function measure(){
    const own=deck.grid
    if(column){
      const width=root.clientWidth || 332, rows=Math.max(3,Math.ceil(pads.length/3)), k=clamp(Math.floor((width-42)/3),FLOOR_SETUP,BIG)
      return {k,cols:3,rows,see:{cols:3,rows}}
    }
    if(setup){
      const width=root.clientWidth || BIG*own.cols+(own.cols-1)*8+2*PAD
      const k=stretch ? size.k : clamp(fit(own.cols,width-2*PAD),FLOOR_SETUP,BIG), g=gapOf(k)
      return {k,...own,see:{cols:clamp(Math.floor((width-2*PAD+g)/(k+g)),1,own.cols),rows:own.rows}}
    }
    const k=win.k || squareSize(own,screen.availWidth,screen.availHeight), g=gapOf(k)
    // .06: at 125 and 150 % a window can come out a fraction of a pixel short.
    const cols=Math.floor((root.clientWidth-2*PAD+g)/(k+g)+.06), rows=Math.floor((root.clientHeight-BAR-PAD-stripRoom+g)/(k+g)+.06)
    return {k,...own,see:{cols:clamp(cols,1,own.cols),rows:clamp(rows,1,own.rows)}}
  }
  function limits(){
    const all=reach()
    return {x:Math.max(0,all.cols-size.see.cols),y:Math.max(0,all.rows-size.see.rows)}
  }
  function scrollTo(x,y){
    const o=offset(), max=limits(), nx=clamp(x,0,max.x), ny=clamp(y,0,max.y)
    if(nx===o.x && ny===o.y) return
    o.x=nx; o.y=ny
    draw(); retarget()
  }
  function reveal(col,row){
    if(column) return
    const o=offset(), s=size.see
    scrollTo(clamp(o.x,col-s.cols+1,col),clamp(o.y,row-s.rows+1,row))
  }
  const hidden=()=>{
    if(column) return []
    const o=offset(), s=size.see
    return pads.filter(p=>p.col<o.x || p.col>=o.x+s.cols || p.row<o.y || p.row>=o.y+s.rows)
  }
  // What the button in the bar says is out of sight: squares with something on
  // them, or else the empty rest of a deck that is larger than what shows.
  function unseen(){
    const n=stretch ? 0 : hidden().length, cols=deck.grid.cols-size.see.cols, rows=deck.grid.rows-size.see.rows
    if(n) return {n,short:`${n} more`,words:`${n} more ${plural(n,'square','squares')}`}
    if(stretch || column || (cols<=0 && rows<=0)) return {n:0}
    const words=cols>0 ? `${cols} more ${plural(cols,'column','columns')}` : `${rows} more ${plural(rows,'row','rows')}`
    return {n:cols>0 ? cols : rows,short:words,words,empty:true}
  }
  // Page by page through what is out of sight, then back to the start.
  function nextHidden(){
    const s=size.see, max=limits(), o=offset()
    const pages=new Map([['0,0',{x:0,y:0}]])
    for(const p of pads){
      const page={x:Math.min(Math.floor(p.col/s.cols)*s.cols,max.x),y:Math.min(Math.floor(p.row/s.rows)*s.rows,max.y)}
      pages.set(page.x+','+page.y,page)
    }
    // Nothing on the hidden squares: go through the places themselves.
    if(unseen().empty) for(let y=0;y<deck.grid.rows;y+=s.rows) for(let x=0;x<deck.grid.cols;x+=s.cols){
      const page={x:Math.min(x,max.x),y:Math.min(y,max.y)}
      pages.set(page.x+','+page.y,page)
    }
    const order=[...pages.values()].sort((a,b)=>a.y-b.y || a.x-b.x)
    const next=order.find(p=>p.y>o.y || (p.y===o.y && p.x>o.x)) ?? order[0]
    scrollTo(next.x,next.y)
  }

  // ---------- squares ----------
  function makeCell(){
    const btn=h('button',{class:'sd-k',tabindex:'-1'}), box=h('div',{role:'gridcell',class:'sd-cell'},btn)
    const cell={btn,box,col:0,row:0,pad:null,sig:'',msgSig:'',nm:null,chip:null,tip:{name:'',more:{}},play:null,img:null,art:null}
    btn.sdCell=cell
    return cell
  }
  function resizeGrid(cols,rows){
    while(rowsOfCells.length>rows) rowsOfCells.pop().row.remove()
    while(rowsOfCells.length<rows){ const row=h('div',{role:'row',class:'sd-rowbox'}); rowsOfCells.push({row,cells:[]}); grid.append(row) }
    for(const r of rowsOfCells){
      while(r.cells.length>cols) r.cells.pop().box.remove()
      while(r.cells.length<cols){ const cell=makeCell(); r.cells.push(cell); r.row.append(cell.box) }
    }
  }
  const cellFor=(col,row)=>cells().find(c=>c.col===col && c.row===row) ?? null
  const cellOfPad=id=>cells().find(c=>c.pad?.id===id) ?? null
  const cellOf=node=>node instanceof Element ? node.closest('.sd-k')?.sdCell ?? null : null

  function layout(){
    size=measure()
    const k=size.k, g=gapOf(k), o=offset(), max=limits()
    o.x=clamp(o.x,0,max.x); o.y=clamp(o.y,0,max.y)
    const cols=stretch ? Math.max(size.cols,stretch.cols) : size.see.cols, rows=stretch ? Math.max(size.rows,stretch.rows) : size.see.rows
    root.classList.toggle('sd-md',k>=72 && k<89); root.classList.toggle('sd-sm',k<72); root.classList.toggle('sd-calm',calm())
    // Windows 11 draws an edge of its own, and would cut ours at the corners.
    root.classList.toggle('sd-edged',windowed && !!win.systemEdge)
    root.style.setProperty('--k',k+'px'); root.style.setProperty('--g',g+'px'); grid.style.setProperty('--c',cols)
    resizeGrid(cols,rows)
    rowsOfCells.forEach((r,y)=>{
      attr(r.row,'aria-rowindex',y+1+(column ? 0 : o.y))
      r.cells.forEach((cell,x)=>{
        cell.col=column ? x : x+o.x; cell.row=column ? y : y+o.y
        cell.pad=(column ? pads[y*3+x] : byCell.get(cellKey(cell.col,cell.row))) ?? null
        attr(cell.box,'aria-colindex',cell.col+1)
      })
    })
    const all=column ? size : reach()
    attr(grid,'aria-rowcount',all.rows); attr(grid,'aria-colcount',all.cols)
    attr(grid,'aria-label',`${tab()?.name ?? 'My sounds'}, ${size.cols} columns, ${size.rows} rows`)
    if(setup){
      frame.style.setProperty('width',(stretch ? stretch.w : size.see.cols*(k+g)-g+2*PAD)+'px')
      view.style.setProperty('height',(stretch ? stretch.h : size.rows*(k+g)-g)+PAD+6+'px')
    }
    readout.hidden=!stretch
    if(stretch) text(readout,`${stretch.cols} × ${stretch.rows}`)
  }

  // What a square can say instead of showing its picture.
  let target=null       // a drop is over it: {cell, words, glyph, refused}
  let lifted=null       // it is being dragged: {pad, at}
  let landing=null      // a drop main hasn't answered yet
  let recorder=null     // it is getting a key: {pad, phase:'listen'|'saving'|'taken'|'confirm', words, pending}
  let pressed=null      // {pad, cell, pointer?, key?, hold} | {empty:cell, pointer}
  let expected=null     // a press sent and not answered yet: its pad id
  let closing=false     // the pop-up played its one sound
  let brief=null        // a whisper square let go at once: its pad id
  const waits=new Map() // pad id -> when it can play again
  function message(cell){
    const pad=cell.pad
    if(target?.cell===cell) return {cls:target.refused ? 'refuse' : 'drop',icon:target.glyph,words:target.words}
    if(pad && lifted?.pad===pad.id) return {cls:'fresh'}
    if(pad && recorder?.pad===pad.id){ const taken=recorder.phase==='taken'; return {cls:taken ? 'err' : 'listen',icon:taken ? 'triangle-alert' : 'keyboard',words:recorder.words} }
    if(pad?.kind==='sound' && lib[pad.sound]?.missing) return {cls:'err',icon:'file-x',words:'File missing'}
    if(pad && brief===pad.id) return {cls:'listen',icon:'ear',words:'Hold it down'}
    const wait=pad && size.k<72 ? waitWords(pad) : ''
    return wait ? {cls:'err',words:wait} : null
  }
  function waitWords(pad){
    const left=(waits.get(pad.id) ?? 0)-Date.now()
    return left>0 ? `Wait ${Math.ceil(left/1000)} s` : ''
  }
  const awaited=new Set()
  // {still, anim?, whole, color, moving} | {wait:true} | null (its waveform)
  function artOf(pad){
    const look=deck.sounds?.[pad.sound] ?? {}, art=look.art, color=look.color ?? 'id1'
    if(!art) return null
    if(art.kind==='preset'){
      const p=PRESETS.find(p=>p.id===art.ref)
      return p ? {still:p.src,whole:true,color:p.color ?? color} : null
    }
    const got=picture(port,art.ref)
    if(got instanceof Promise){
      // One repaint per picture, however often its square is painted meanwhile.
      if(!awaited.has(art.ref)){ awaited.add(art.ref); void got.then(()=>{ awaited.delete(art.ref); paintAll() }) }
      return {wait:true,color}
    }
    return got ? {...got,whole:art.fit==='whole',color,moving:!!(art.animated && got.anim)} : null
  }
  const showKeys=()=>size.k>=72 && (setup || (column && !!deck.migrated && !deck.migrated.seen))

  function paint(cell){
    const {btn,pad}=cell, msg=message(cell), x=cell.col-offset().x, y=cell.row-offset().y
    const cls=['sd-k']
    let label, sig, build, color='', plate='', isOn=null, disabled=false, tipText='', tipMore={}, tipReason=false, play=null
    if(!pad){
      cls.push('empty')
      if(stretch && (x>=size.cols || y>=size.rows)) cls.push('fresh')
      sig='empty'; build=()=>[h('span',{class:'art'},glyph('plus'))]
      label=column ? 'Empty' : `Empty, row ${cell.row+1}, column ${cell.col+1}`
      const c=selected?.cell
      if(c && c.tab===(tab()?.id ?? null) && c.col===cell.col && c.row===cell.row) cls.push('sel')
    }else{
      const name=nameOf(pad), key=keyName(keyOf(pad)), chip=showKeys() ? key : ''
      if(pad.kind==='sound'){
        const info=lib[pad.sound], art=artOf(pad)
        play=playingOn(pad)
        color=art?.color ?? deck.sounds?.[pad.sound]?.color ?? 'id1'
        const gif=!!art?.moving && setup && size.k>=89 && chip.length<8
        if(!art) cls.push('tint')
        sig=JSON.stringify([art ? [deck.sounds[pad.sound].art.ref,art.whole,art.wait] : info?.peaks ?? [],name,chip,gif])
        build=()=>{
          const img=art && !art.wait ? h('img',{class:art.whole ? 'pre' : 'ph',alt:'',draggable:'false'}) : null
          cell.img=img; cell.art=img ? art : null
          if(img) img.src=art.still
          return [img ?? h('span',{class:'art'},art?.wait ? null : waveform(info?.peaks ?? [])),
            h('span',{class:'tx',text:art ? '' : name}), cell.nm=h('span',{class:'nm'},h('span')),
            cell.chip=keyChip(chip), gif && h('span',{class:'gif',text:'GIF'})]
        }
        plate=waitWords(pad) || name
        disabled=!setup && !play && PAUSED.has(live?.reason)
        if(disabled) cls.push('off')
        const lit=play || (!setup && !disabled && !closing && (expected===pad.id || pressed?.pad===pad.id))
        if(lit) cls.push((play ? play.tx : !live?.reason) ? 'air' : 'local')
        label=[name,info?.missing ? 'file missing' : info?.durationMs && spoken(info.durationMs),key && `key ${key}`,play && (play.tx ? 'on air' : 'only you hear it')].filter(Boolean).join(', ')
        tipText=name; tipMore={key,what:info?.missing ? 'File missing' : ''}
      }else{
        const base=actionOf(pad), now=stateOf(pad), mark=now?.icon || base.icon || 'square', value=String(now?.value ?? '')
        cls.push('util')
        if(TONES[now?.tone]) cls.push(TONES[now.tone])
        sig=JSON.stringify(['control',mark,value,name,chip])
        build=()=>[h('span',{class:'art'},value ? h('b',{text:value}) : glyph(mark)),cell.nm=h('span',{class:'nm'},h('span')),keyChip(chip)]
        plate=name
        // In Settings a control is set up, not used, so it never looks switched off.
        disabled=!setup && !!now?.disabled
        if(disabled) cls.push('off')
        if(typeof now?.on==='boolean') isOn=now.on
        label=[name,value,key && `key ${key}`].filter(Boolean).join(', ')
        tipText=base.hold && !pad.args ? base.name : name; tipMore={key,what:now?.why || (base.hold ? 'Hold it down to whisper.' : '')}; tipReason=!!now?.why || disabled
      }
      if(pressed?.pad===pad.id) cls.push('press')
      if(selected?.pad===pad.id) cls.push('sel')
    }
    if(stretch && (x>=stretch.cols || y>=stretch.rows)) cls.push('going')
    if(cell.sig!==sig){
      cell.sig=sig; cell.nm=cell.img=cell.art=cell.play=cell.chip=null; cell.msgSig=''
      btn.replaceChildren(...build().filter(Boolean))
    }
    if(cell.nm) text(cell.nm.firstChild,plate)
    const tint=color && `var(--oa-${color})`
    if(btn.style.getPropertyValue('--t')!==tint){ if(tint) btn.style.setProperty('--t',tint); else btn.style.removeProperty('--t') }
    paintPlay(cell,play)
    // A message covers the picture instead of replacing it, so nothing reloads.
    const msgSig=msg ? JSON.stringify([msg.icon,msg.words]) : ''
    if(cell.msgSig!==msgSig){
      cell.msgSig=msgSig
      btn.querySelector(':scope>.msg')?.remove()
      if(msg) btn.append(h('span',{class:'msg'},msg.icon && glyph(msg.icon),msg.words && h('span',{text:msg.words})))
    }
    const name=msg ? ['sd-k','says',msg.cls,...cls.filter(c=>c==='sel')].join(' ') : cls.join(' ')
    if(btn.className!==name) btn.className=name
    attr(btn,'aria-label',pad && msg?.words && recorder?.pad===pad.id ? `${label}. ${msg.words}` : label)
    attr(btn,'aria-pressed',isOn===null ? null : String(isOn)); attr(btn,'aria-disabled',disabled ? 'true' : null)
    attr(btn,'aria-current',cls.includes('sel') ? 'true' : null)
    attr(btn,'aria-haspopup',!pad && !setup ? 'menu' : null)
    // Always there for screen readers, which can read a square without going to
    // it. The tooltip, when it shows, takes its place (aria-describedby).
    attr(btn,'aria-description',pad?.kind==='action' && tipMore.what || null)
    cell.tip={name:tipText,more:tipMore,reason:tipReason}
    showTip(cell)
  }

  // The tooltip shows on hover. With the keyboard only when the square doesn't
  // say it all: no nameplate, a name that is cut, or a control's reason. The
  // attributes are set just before ui/tooltip.js looks (window capture).
  let hovered=null, focused=null
  const saysLess=cell=>size.k<72 || cell.tip.reason || cell.btn.classList.contains('says') || (!!cell.nm && cell.nm.firstChild.scrollWidth>cell.nm.firstChild.clientWidth)
  function showTip(cell){
    const {name,more}=cell.tip, asking=cell.pad && recorder?.pad===cell.pad.id
    // While it asks for a key, a tooltip would only cover its neighbours.
    const on=!asking && (setup || cell===hovered || (cell===focused && saysLess(cell)))
    hint(cell.btn,on ? name : '',more)
  }
  function tipOn(hover,focus){
    const old=[hovered,focused]
    hovered=hover; focused=focus
    for(const cell of new Set([...old,hover,focus])) if(cell) showTip(cell)
  }
  const myCell=e=>{ const cell=cellOf(e.target); return cell && view.contains(cell.btn) ? cell : null }
  listen(window,'pointerover',e=>{ const cell=myCell(e); if(cell!==hovered) tipOn(cell,focused) },true)
  listen(view,'pointerleave',()=>tipOn(null,focused))
  listen(window,'focusin',e=>{ const cell=myCell(e); tipOn(hovered,cell?.btn.matches(':focus-visible') ? cell : null) },true)
  listen(window,'focusout',()=>{ if(focused) tipOn(hovered,null) })

  // On air: one linear animation for the bar, and one shared clock for the times.
  let ticking=0
  function paintPlay(cell,play){
    const key=play ? `${play.sound}:${play.startedAt}:${play.durationMs}` : ''
    if((cell.play?.key ?? '')===key) return
    cell.play?.bar.remove(); cell.play?.time.remove(); cell.play=null
    // The time left takes the key label's place, so it never cuts the name.
    if(cell.chip) cell.chip.hidden=!!play
    if(!play) return
    const bar=h('i',{class:'pg'}), time=h('time',{class:'kc','aria-hidden':'true'}), ends=play.startedAt+play.durationMs
    cell.btn.append(time,bar)
    cell.play={key,bar,time,ends}
    const run=bar.animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],{duration:Math.max(1,play.durationMs),fill:'both'})
    run.currentTime=clamp(Date.now()-play.startedAt,0,play.durationMs)
    text(time,clock(ends-Date.now()))
    stop(ticking); ticking=after(0,tick)
  }
  function tick(){
    let next=Infinity
    for(const cell of cells()) if(cell.play){
      const left=cell.play.ends-Date.now()
      text(cell.play.time,clock(left))
      if(left>0) next=Math.min(next,left%1000 || 1000)
    }
    stop(ticking); ticking=next<Infinity ? after(next+5,tick) : 0
  }

  // Pictures move while the deck is in use, and hold still otherwise. With
  // more than 25 moving ones in view only the one pointed at and the ones
  // playing move. Reduced motion keeps all of them still.
  let over=false, pointed=null
  function moves(){
    const moving=cells().filter(c=>c.img && c.art?.moving)
    if(!moving.length) return
    const used=!calm() && !document.hidden && (over || popup() || !!live?.playing?.length)
    for(const cell of moving){
      const on=used && (moving.length<=MOVING_MAX || cell===pointed || !!cell.play), src=on ? cell.art.anim : cell.art.still
      if(cell.img.getAttribute('src')!==src) cell.img.src=src
    }
  }

  function paintAll(){
    if(!deck || destroyed) return
    for(const cell of cells()) paint(cell)
    rove(); moves()
  }
  const repaint=id=>{ const cell=id && !destroyed && cellOfPad(id); if(cell){ paint(cell); moves() } }
  // One square is a Tab stop; the arrows go to the others.
  const home=()=>cellFor(at.col,at.row) ?? cells()[0] ?? null
  function rove(){
    const one=home()
    for(const cell of cells()) attr(cell.btn,'tabindex',cell===one ? '0' : '-1')
  }
  function focusCell(col,row){
    reveal(col,row)
    at={col,row}; rove()
    const cell=home()
    cell?.btn.focus()
    if(column) cell?.btn.scrollIntoView({block:'nearest'})
  }

  // ---------- the bar ----------
  const tabNodes=new Map()   // tab id -> its button
  const tabRow=()=>[...tabList.children].filter(n=>n.sdTab!==undefined)
  let barSig=''
  function paintBar(){
    const list=tabs().length ? tabs() : [{id:'',name:'My sounds'}], open=tab()?.id ?? ''
    const focused=document.activeElement
    for(const [id,node] of tabNodes) if(!list.some(t=>t.id===id)){ node.remove(); tabNodes.delete(id) }
    list.forEach((t,i)=>{
      let node=tabNodes.get(t.id)
      if(!node){ node=h('button',{class:'sd-tab',role:'tab'},h('span')); node.sdTab=t.id; tabNodes.set(t.id,node) }
      text(node.firstChild,t.name)
      attr(node,'aria-selected',String(t.id===open))
      if(!tabDrag){ const there=tabRow()[i]; if(there!==node) tabList.insertBefore(node,there ?? null) }
    })
    // Moving a tab in the page takes the focus off it.
    if(focused!==document.activeElement && tabList.contains(focused)) focused.focus()
    const name=tab()?.name ?? 'My sounds', more=unseen(), now=stretch ?? deck.grid, dims=`${now.cols} × ${now.rows}`
    text(tabOne.firstChild,name); attr(tabOne,'aria-label',`Deck tabs, ${name} open`)
    attr(tools.more,'aria-label',`${more.words} out of sight. Show next`); hint(tools.more,`${more.words} out of sight`)
    attr(tools.size,'aria-label',`Deck size, ${dims}`); hint(tools.size,'Deck size')
    attr(tools.pin,'aria-pressed',String(!!win.pinned)); tools.pin.classList.toggle('on',!!win.pinned)
    const out=windowed && !popup()
    const show={more:more.n>0,stop:windowed && !!live?.playing?.length,size:setup || out,volume:out,setup:out,pin:popup(),close:windowed}
    const sig=JSON.stringify([list.map(t=>[t.id,t.name]),open,more,show,dims,root.clientWidth,size.see.cols,size.k,editing ? editing.id ?? '+' : null])
    if(sig!==barSig){ barSig=sig; fitBar({show,list,open,more,dims}) }
    roveIn(tabButtons()); roveIn(toolButtons())
  }
  // Everything that fits is shown. What doesn't goes into menus, the least
  // needed first: tabs, then New tab and the panels, then words.
  function fitBar({show,list,open,more,dims}){
    const cols=size.see.cols, out=windowed && !popup()
    const word=(name,value)=>{ const node=tools[name].lastChild; node.hidden=!value; text(node,value) }
    const fold=on=>{
      for(const name of Object.keys(show)) tools[name].hidden=!show[name] || (on && (name==='volume' || name==='setup'))
      tools.rest.hidden=!on
      tabAdd.hidden=on || !(setup || out)
      word('stop',on ? '' : 'Stop'); word('size',on ? '' : dims); word('more',more.short ?? '')
    }
    const one=on=>{ tabOne.hidden=!on; tabList.classList.toggle('none',on && !editing); if(on) tabMore.hidden=true }
    const full=()=>bar.scrollWidth>bar.clientWidth+1
    for(const node of tabNodes.values()) node.hidden=false
    tabMore.hidden=true
    fold(out && cols<5); one(!column && cols<4)
    if(!bar.clientWidth) return
    if(tabOne.hidden && full()){
      // The last ones go into the list; the open one always stays.
      tabMore.hidden=false
      for(const t of [...list].reverse()){ if(!full()) break; if(t.id!==open) tabNodes.get(t.id).hidden=true }
    }
    if(full() && out) fold(true)
    if(full() && !column) one(true)
    if(full()){ word('stop',''); word('size','') }
    if(full()) word('more',`${more.n} more`)
    if(full()) word('more',String(more.n))
  }
  const seen=node=>!node.hidden && !node.closest('.none') && !node.classList.contains('gone')
  const tabButtons=()=>[...tabRow(),tabOne,tabMore,tabAdd].filter(seen)
  const toolButtons=()=>[...toolbar.children].filter(seen)
  // One Tab stop per group; Left and Right move inside it.
  function roveIn(buttons){
    const one=buttons.find(b=>b===document.activeElement) ?? buttons.find(b=>b.getAttribute('aria-selected')==='true') ?? buttons.find(b=>b.getAttribute('tabindex')==='0') ?? buttons[0]
    for(const b of buttons) attr(b,'tabindex',b===one ? '0' : '-1')
  }
  function stepIn(buttons,key){
    const i=buttons.indexOf(document.activeElement), next=buttons[{ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:buttons.length-1}[key]]
    if(i<0 || !next) return
    next.focus()
    roveIn(buttons)
    if(next.sdTab) show(next.sdTab)
  }

  // ---------- tabs ----------
  let editing=null, tabDrag=null
  function show(id,focus=false){
    if(tabs().some(t=>t.id===id) && id!==tab()?.id){
      openTab=id; at={col:offset().x,row:offset().y}
      if(selected) choose(null)
      index(); draw(); retarget()
      say(tab().name)
    }
    if(focus) focusTab()
  }
  function focusTab(){ const node=tabNodes.get(tab()?.id); (node && seen(node) ? node : tabOne).focus() }
  function nextTab(by){
    const list=tabs(), i=list.findIndex(t=>t.id===tab()?.id), next=list[(i+by+list.length)%list.length]
    if(next) show(next.id,tabArea.contains(document.activeElement))
  }
  // The name is typed in place, for a new tab or an old one.
  function editTab(id){
    moveOn()
    closeLayers(false)
    editing?.done(true)
    const adding=id===null, old=adding ? 'New tab' : tabs().find(t=>t.id===id)?.name ?? '', node=adding ? null : tabNodes.get(id)
    const input=h('input',{class:'sd-tab name',maxlength:'24','aria-label':adding ? 'Name of the new tab' : 'Tab name',spellcheck:'false'})
    input.value=old
    const mine=editing={id,done}
    let typed=false
    function done(save,back=false){
      if(editing!==mine) return
      editing=null
      const name=input.value.trim()
      input.remove(); node?.classList.remove('gone')
      busy(); paintBar()
      const then=r=>{ if(r?.value?.tab) show(r.value.tab); if(back) focusTab() }
      if(save && adding) void edit('tab-add',{name:name || old}).then(then)
      else if(save && name && name!==old) void edit('tab-rename',{tab:id,name}).then(then)
      else then()
    }
    input.oninput=()=>{ typed=true }
    input.onkeydown=e=>{
      e.stopPropagation()
      if(e.isComposing) return
      if(e.key==='Enter'){ e.preventDefault(); done(true,true) }
      if(e.key==='Escape'){
        e.preventDefault()
        // Esc before typing drops the new tab. After typing it drops the words.
        if(adding && typed){ typed=false; input.value=old; input.select() } else done(false,true)
      }
    }
    input.onblur=()=>done(true)
    if(node){ node.classList.add('gone'); node.after(input) } else tabList.append(input)
    busy(); barSig=''; paintBar()
    input.focus(); input.select()
  }
  function moveTab(id,by){
    const to=tabs().findIndex(t=>t.id===id)+by
    if(to<0 || to>=tabs().length) return
    void edit('tab-move',{tab:id,to}).then(r=>{ if(!r?.error) say(`${tabs().find(t=>t.id===id)?.name}, tab ${to+1} of ${tabs().length}`) })
  }
  function deleteTab(id){
    const t=tabs().find(t=>t.id===id)
    if(t && tabs().length>1) void edit('tab-remove',{tab:id},{words:`Deleted ${t.name}. Its sounds are still in your library.`})
  }
  function tabMenu(id,where){
    const list=tabs(), i=list.findIndex(t=>t.id===id)
    if(i<0) return
    menu([
      {words:'Rename',keys:'F2',leaves:true,run:()=>editTab(id)},
      {words:'Move left',keys:'Alt+Left',off:i===0,run:()=>moveTab(id,-1)},
      {words:'Move right',keys:'Alt+Right',off:i===list.length-1,run:()=>moveTab(id,1)},
      null,
      {words:'Delete tab',off:list.length<2,why:list.length<2 ? 'The deck needs one tab.' : '',run:()=>deleteTab(id)},
    ],where,`${list[i].name} tab`)
  }
  const tabListMenu=(where,all)=>menu(
    tabs().filter(t=>all || tabNodes.get(t.id)?.hidden).map(t=>({words:t.name,on:t.id===tab()?.id,run:()=>show(t.id,true)})),where,all ? 'Deck tabs' : 'More tabs')

  // ---------- menus and panels ----------
  // They sit in the top layer, stay 8 px inside the window, and scroll when
  // the window is short. The pop-up stays open while one shows.
  const layers=[]
  let told=false
  function busy(){
    const on=!!(layers.length || recorder || lifted || editing)
    if(!windowed || on===told) return
    told=on
    void port.window('busy',{on})
  }
  function place(node,where){
    const edge=8, r=where instanceof Element ? where.getBoundingClientRect() : null, w=node.offsetWidth, tall=node.offsetHeight
    let left, top
    if(!r){ left=where.x; top=where.y+tall>innerHeight-edge ? where.y-tall : where.y }
    else if(where.closest('.sd-menu')){ left=r.right-4; top=r.top-5; if(left+w>innerWidth-edge) left=r.left-w+4 }
    else { left=r.left; top=r.bottom+6; if(top+tall>innerHeight-edge && r.top-6-tall>=edge) top=r.top-6-tall }
    node.style.setProperty('left',Math.round(clamp(left,edge,Math.max(edge,innerWidth-w-edge)))+'px')
    node.style.setProperty('top',Math.round(clamp(top,edge,Math.max(edge,innerHeight-tall-edge)))+'px')
  }
  function openLayer(node,where,sub=false){
    moveOn()
    const back=document.activeElement
    if(!sub) closeLayers(false)
    node.popover='manual'; root.append(node); node.showPopover()
    layers.push({node,where,back:back?.closest?.('.sd-menu') && !sub ? null : back})
    place(node,where)
    if(where instanceof Element && where!==strip) where.setAttribute('aria-expanded','true')
    busy()
  }
  function closeLayer(focus=true){
    const layer=layers.pop()
    if(!layer) return
    layer.node.remove()
    if(layer.where instanceof Element) layer.where.removeAttribute('aria-expanded')
    if(focus) (layer.back?.isConnected ? layer.back : home()?.btn)?.focus()
    layer.onclose?.()
    busy()
  }
  const closeLayers=(focus=true)=>{ while(layers.length) closeLayer(focus && layers.length===1) }
  // items: {words, keys?, run, leaves?, sub?:()=>items, off?, why?, on?} or null
  // for a line. leaves: the choice puts the focus somewhere itself.
  function menu(items,where,label,sub=false){
    const node=h('div',{class:'sd-menu sd-mlist',role:'menu','aria-label':label})
    for(const item of items){
      if(!item){ node.append(h('hr')); continue }
      const radio=item.on!==undefined
      const row=h('button',{class:'sd-mi',role:radio ? 'menuitemradio' : 'menuitem',tabindex:'-1','aria-disabled':item.off ? 'true' : null,'aria-checked':radio ? String(item.on) : null,'aria-haspopup':item.sub ? 'menu' : null,title:item.why || null},
        h('span',{text:item.words}),item.sub ? glyph('chevron-right') : item.on ? glyph('check') : item.keys && h('small',{text:item.keys}))
      row.sdItem=item
      row.onclick=()=>pick(row)
      row.onpointerenter=()=>{
        if(!node.isConnected || layers.at(-1)?.where===row) return
        while(layers.length && layers.at(-1).node!==node) closeLayer(false)
        row.focus()
        if(item.sub && !item.off) menu(item.sub(),row,item.words,true)
      }
      node.append(row)
    }
    function pick(row){
      const item=row.sdItem
      if(item.off) return
      if(item.sub){ if(layers.at(-1)?.where!==row) menu(item.sub(),row,item.words,true); layers.at(-1).node.querySelector('button')?.focus(); return }
      closeLayers(!item.leaves)
      item.run()
    }
    node.sdPick=pick
    openLayer(node,where,sub)
    if(!sub) node.querySelector('button:not([aria-disabled])')?.focus()
  }
  function menuKey(e,layer){
    const rows=[...layer.node.querySelectorAll('.sd-mi')], i=rows.indexOf(document.activeElement)
    const go=n=>rows[(n+rows.length)%rows.length]?.focus()
    if(e.key==='ArrowDown') go(i+1)
    else if(e.key==='ArrowUp') go(i<0 ? rows.length-1 : i-1)
    else if(e.key==='Home') go(0)
    else if(e.key==='End') go(rows.length-1)
    else if(e.key==='ArrowRight'){ if(rows[i]?.sdItem.sub) layer.node.sdPick(rows[i]) }
    else if(e.key==='ArrowLeft'){ if(layers.length>1) closeLayer() }
    else if(e.key==='Enter' || e.key===' '){ if(!e.repeat && rows[i]) layer.node.sdPick(rows[i]) }
    else if(e.key==='Tab') closeLayers()
    else if(e.key.length===1 && !e.ctrlKey && !e.altKey && !e.metaKey){
      const first=e.key.toLocaleLowerCase()
      rows.slice(i+1).concat(rows.slice(0,i+1)).find(r=>r.textContent.toLocaleLowerCase().startsWith(first))?.focus()
    }else return
    e.preventDefault(); e.stopPropagation()
  }

  function sizePanel(){
    const now=deck.grid
    const draw=n=>{ const i=h('i',{'aria-hidden':'true'},...Array.from({length:n*n},()=>h('u'))); i.style.setProperty('--n',n); return i }
    const radios=[3,4,5,10].map(n=>h('button',{role:'radio','aria-checked':String(now.cols===n && now.rows===n),tabindex:'-1',onclick:()=>{ closeLayers(); void resizeTo(n,n) }},draw(n),h('span',{text:`${n} × ${n}`})))
    const start=radios.find(r=>r.getAttribute('aria-checked')==='true') ?? radios[0]
    start.setAttribute('tabindex','0')
    const group=h('div',{class:'sd-sizes',role:'radiogroup','aria-label':'Deck size'},...radios)
    group.onkeydown=e=>{
      const i=radios.indexOf(document.activeElement), next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1}[e.key]
      if(next===undefined) return
      e.preventDefault()
      const to=radios[(next+radios.length)%radios.length]
      for(const r of radios) r.setAttribute('tabindex',r===to ? '0' : '-1')
      to.focus()
    }
    openLayer(h('div',{class:'sd-menu',role:'dialog','aria-label':'Deck size'},group,h('p',{text:'Or drag any edge. Going smaller hides squares. It never deletes them.'})),tools.size)
    start.focus()
  }
  function resizeTo(cols,rows){
    cols=clamp(cols,3,200); rows=clamp(rows,2,200)
    if(cols===deck.grid.cols && rows===deck.grid.rows) return Promise.resolve()
    return edit('grid',{cols,rows}).then(r=>{ if(!r?.error) say(`${cols} columns, ${rows} rows`) })
  }
  function volumePanel(){
    const slider=(words,name)=>{
      const input=h('input',{type:'range',min:'0',max:'100',class:'sd-fader','aria-label':words}), out=h('output')
      const fill=()=>{ input.style.setProperty('--v',input.value+'%'); text(out,input.value+'%') }
      input.value=String(Math.round(live?.levels?.[name] ?? 0)); fill()
      let sent=0
      input.oninput=()=>{ fill(); if(!sent) sent=requestAnimationFrame(()=>{ sent=0; void port.level({[name]:Number(input.value)}) }) }
      return h('label',{class:'sd-row'},h('span',{text:words}),input,out)
    }
    const node=h('div',{class:'sd-menu sd-volume',role:'dialog','aria-label':'Volume'},slider('Channel hears','channel'),slider('I hear','mine'))
    openLayer(node,tools.volume.hidden ? tools.rest : tools.volume)
    node.querySelector('input').focus()
  }
  function refusedPanel(refused){
    const box=frame.getBoundingClientRect()
    const node=h('div',{class:'sd-menu sd-refused',role:'dialog','aria-label':'Sounds that weren’t added',tabindex:'-1'},
      h('ul',{},...refused.map(r=>h('li',{},h('b',{text:r.name}),h('span',{text:r.reason})))))
    openLayer(node,setup ? {x:box.left+PAD,y:Math.min(box.bottom,innerHeight)-PAD} : strip)
    node.focus()
  }

  // ---------- what a square offers ----------
  const details=(pad,field)=>{
    if(setup) return choose({pad:pad.id},field ? {field} : {})
    void port.open('setup',{...(pad.kind==='sound' ? {sound:pad.sound} : {}),pad:pad.id,...(field ? {field} : {})}).then(trouble)
  }
  const cellArg=cell=>({tab:tab()?.id ?? null,...(column || !cell ? {} : {col:cell.col,row:cell.row})})
  function padMenu(pad,where){
    const others=tabs().filter(t=>t.id!==tab()?.id), sound=pad.kind==='sound'
    const toTab=!column && {words:'Move to tab',off:!others.length,sub:()=>others.map(t=>({words:t.name,run:()=>void moveToTab(pad,t)}))}
    menu([
      sound && {words:'Play for me',run:()=>void port.preview(pad.sound).then(trouble)},
      {words:'Set key',leaves:true,run:()=>record(pad)},
      sound && {words:'Change picture',leaves:setup,run:()=>details(pad,'picture')},
      sound && toTab,
      {words:'Details',leaves:setup,run:()=>details(pad)},
      !sound && toTab,
      null,
      {words:'Remove from deck',keys:'Del',run:()=>void remove(pad)},
    ].filter(i=>i!==false),where,nameOf(pad))
  }
  const emptyMenu=(cell,where)=>menu([
    {words:'Add sound files…',run:()=>addFiles(cell)},
    {words:'Choose from library',leaves:setup,run:()=>setup ? choose({cell:cellArg(cell)}) : void port.open('setup',{cell:cellArg(cell)}).then(trouble)},
  ],where,'Empty square')
  const missingMenu=(pad,where)=>menu([
    {words:'Find it',run:()=>void port.locate(pad.sound).then(trouble)},
    {words:'Remove',run:()=>void remove(pad)},
  ],where,`${nameOf(pad)}, file missing`)
  const addFiles=cell=>void port.import(cellArg(cell)).then(added)
  function choose(next,more={}){
    selected=next
    paintAll()
    onselect(next && {...next,...more})
  }

  // ---------- edits ----------
  // words: what the strip says afterwards, with Undo. spoke: for screen readers.
  async function edit(op,arg,{words='',spoke=''}={}){
    moveOn()
    const r=await port.do(op,arg).catch(()=>({error:'Something went wrong. Try again.'}))
    if(destroyed) return r
    if(r?.value?.here?.length) alreadyHere(r.value.here[0])
    else if(r?.error) note({icon:'circle-alert',words:r.error,...(r.unsaved ? {button:'Try again',run:()=>{ clearNote(); void edit(op,arg,{words,spoke}) }} : {})})
    else if(words) undoable(words,r)
    else if(spoke) say(spoke)
    return r
  }
  // A tab holds each sound once: nothing changed, and this is where it is.
  const alreadyHere=({sound,pad},more='')=>note({icon:'info',info:true,words:`${soundName(sound)} is already on this tab.${more}`,button:'Show',run:()=>{
    const t=tabs().find(t=>t.pads.some(p=>p.id===pad))
    if(!t) return
    show(t.id)
    const p=byId.get(pad), i=pads.indexOf(p)
    if(column) focusCell(i%3,Math.floor(i/3)); else focusCell(p.col,p.row)
  }})
  const undoable=(words,r)=>note({icon:'undo-2',info:true,words,rev:r?.value?.rev ?? deck.rev,button:'Undo',run:()=>void undo(r?.value?.rev)})
  const trouble=r=>{ if(r?.error && !destroyed) note({icon:'circle-alert',words:r.error}); return r }
  // Only the last change, from whichever view made it. When something else has
  // changed since, main refuses and nothing happens.
  async function undo(rev){
    const r=await port.do('undo',rev===undefined ? {} : {rev})
    if(destroyed) return
    // rev: from the message's own button, which has nothing left to offer.
    if(!r?.error || rev!==undefined) clearNote()
    if(!r?.error) say('Undone')
  }
  const remove=pad=>edit('remove',{pad:pad.id},{words:`Removed ${nameOf(pad)}.`})
  const moveToTab=(pad,t)=>edit('move',{pad:pad.id,tab:t.id,...firstEmpty(t)},{spoke:`Moved to ${t.name}`})
  function movePad(pad,col,row){
    const other=byCell.get(cellKey(col,row))
    return edit('move',{pad:pad.id,tab:tab().id,col,row},{spoke:other ? `Swapped with ${nameOf(other)}` : `Moved to row ${row+1}, column ${col+1}`})
  }
  // A sound or a control from the library, onto a square of tab t.
  function put(item,cell,t=tab()){
    const name=item.kind==='sound' ? soundName(item.sound) : item.name, old=t?.pads.find(p=>p.col===cell.col && p.row===cell.row)
    const what=item.kind==='sound' ? {sound:item.sound} : {action:item.action,...(item.args ? {args:item.args} : {})}
    if(old) return edit('replace',{pad:old.id,...what},{words:`Replaced ${nameOf(old)} with ${name}.`})
    return edit('put',{tab:t?.id ?? null,col:cell.col,row:cell.row,...what},{words:`Added ${name}.`})
  }
  // The answer of an import or a drop of files.
  function added(r){
    if(destroyed || !r) return
    if(r.error) return void trouble(r)
    const got=r.value
    if(!got?.added) return
    // here: sounds that already have a square on that tab. One of them alone
    // gets its own sentence; otherwise they count as not added.
    const here=got.here ?? [], alone=here.length===1 && !got.added.length && !got.refused?.length
    if(alone) return alreadyHere(here[0],got.pictures ? ' '+PICTURES_ONE : '')
    const refused=[...(got.refused ?? []),...here.map(x=>({name:soundName(x.sound),reason:'Already on this tab.'}))]
    const n=got.added.length, no=refused.length, below=got.outOfSight ?? 0, one=got.added[0], extra=got.pictures ? ' '+PICTURES_ONE : ''
    if(!n && !no){ if(extra) note({icon:'image',words:PICTURES_ONE}); return }
    const start=!n ? '' : n>1 ? `Added ${n} sounds.` : got.replaced ? `Replaced ${got.replaced.sound ? soundName(got.replaced.sound) : listed().find(c=>c.id===got.replaced.action)?.name ?? 'a control'} with ${soundName(one.sound)}.` : `Added ${soundName(one.sound)}.`
    if(no){
      const only=!n && no===1
      note({icon:'circle-alert',words:only ? refused[0].reason : `${start} ${no===1 ? '1 wasn’t added.' : `${no} weren’t added.`}`.trim()+extra,...(only ? {} : {button:'Show',run:()=>refusedPanel(refused)})})
    }else if(below) note({icon:'circle-alert',info:true,words:`${start} ${below===1 ? '1 is' : `${below} are`} further down.${extra}`,button:'Show',run:()=>{
      const p=hidden().find(p=>got.added.some(a=>a.pad===p.id))
      if(p) focusCell(p.col,p.row)
    }})
    else undoable(start+extra,r)
    const p=n===1 && anyPad(one.pad)
    // Settings reads its strip out itself.
    if(p && !column && !setup && !no) say(`${soundName(one.sound)} added, row ${p.row+1}, column ${p.col+1}`)
  }

  // ---------- the strip ----------
  let shown=null, noteTimer=0, stripSig='', stripRun=null, kept=''
  let stripTall=0, stripRoom=0, roomTimer=0        // its height as main has it, and the room it takes here
  function note(next){
    shown=next
    stop(noteTimer)
    if(setup){
      // The page takes it down after the same time. From then on it is not
      // ours to take back: a late null would remove the sticky one behind it.
      noteTimer=after(NOTE_MS,()=>{ shown=null })
      return onnote({words:next.words,icon:next.icon,tone:next.info ? 'info' : 'attn',
        // Pressed: the page still had it up.
        ...(next.button ? {button:next.button,run(){ shown=next; next.run() }} : {})})
    }
    // Nothing disappears from under the keyboard, or while its list is open.
    const end=()=>{ if(strip.contains(document.activeElement) || layers[0]?.where===strip) noteTimer=after(1000,end); else clearNote() }
    noteTimer=after(NOTE_MS,end)
    say(next.words)
    paintStrip()
  }
  function clearNote(){
    stop(noteTimer)
    if(!shown) return
    shown=null
    if(setup) onnote(null); else paintStrip()
  }
  const rebuilt=()=>deck.rebuilt && !deck.rebuilt.seen ? {icon:'circle-alert',words:REBUILT[deck.rebuilt.kind] ?? REBUILT.deck,button:'OK',run:()=>void port.do('seen').then(trouble)} : null
  function stripNow(){
    if(shown) return shown
    const old=rebuilt()
    if(old) return old
    if(windowed && win.mode==='popout' && !Object.keys(lib).length) return {first:true}
    const why=REASONS[live?.reason]
    if(why) return {icon:why[0],words:why[1],button:why[2],run:()=>void port.strip(why[3]).then(trouble)}
    if(!pads.length) return {icon:'info',info:true,words:'Drop sounds here, or add them from the library.'}
    return null
  }
  function paintStrip(){
    if(!deck || destroyed) return
    if(setup){
      // Two files can have been unreadable: the second notice follows the first.
      const old=rebuilt(), words=old?.words ?? ''
      if(words!==kept){ kept=words; if(!old) clearNote(); onnote(old && {...old,tone:'attn',sticky:true}) }
      return
    }
    const now=stripNow(), sig=now ? JSON.stringify([now.first,now.icon,now.words,now.button,now.info]) : ''
    stripRun=now?.run ?? null
    if(sig!==stripSig){
      const focused=strip.contains(document.activeElement)
      stripSig=sig
      strip.hidden=!now
      strip.className='sd-nbar'+(now?.info ? ' info' : '')+(now?.first ? ' first' : '')
      if(!now) strip.replaceChildren()
      else if(now.first) strip.replaceChildren(h('span',{},'Drop sound files on any square.',h('br'),'Drop a picture or GIF on a sound to dress it up.'),h('button',{class:'oa-btn oa-btn--primary',onclick:()=>addFiles(null)},glyph('plus'),h('span',{text:'Add sounds'})))
      else strip.replaceChildren(glyph(now.icon),h('span',{text:now.words}),...(now.button ? [h('button',{class:'oa-btn oa-btn--sm oa-btn--outline',text:now.button,onclick:()=>stripRun?.()})] : []))
      if(focused) (strip.querySelector('button') ?? home()?.btn)?.focus()
    }
    if(windowed && !stretch) makeRoom()
  }
  // The window grows down for the strip, whose text wraps. Until it has,
  // nothing moves; if there was no room below, the squares scroll instead.
  function makeRoom(){
    const tall=Math.ceil(strip.getBoundingClientRect().height)
    if(tall===stripTall) return
    stripTall=tall
    void port.window('strip',tall ? {on:true,height:tall} : {on:false})
    stop(roomTimer)
    const room=tall && tall+PAD
    if(room>stripRoom) roomTimer=after(200,()=>{ stripRoom=room; draw() }); else { stripRoom=room; draw() }
  }

  // ---------- pressing ----------
  const sent=(id,down,cut)=>port.press(id,down,cut).catch(()=>({error:'Something went wrong. Try again.'}))
  function pressSound(pad){
    expected=pad.id; repaint(pad.id)
    void sent(pad.id,true).then(r=>{
      if(destroyed) return
      if(r?.value && popup() && !win.pinned && deck.popup?.closeAfterPlay!==false) closing=true
      // Live state normally has it by now; if not, the ring doesn't linger.
      const clear=()=>{ if(expected===pad.id){ expected=null; repaint(pad.id) } }
      if(r?.value) after(150,clear); else clear()
      answered(pad,r)
    })
    void sent(pad.id,false)
  }
  function answered(pad,r){
    if(destroyed || !r) return
    if(r.error) return refusal(pad,r.error)
    if(r.refused==='cooldown'){
      waits.set(pad.id,Date.now()+(r.retryInMs || 1000))
      const count=()=>{
        const left=(waits.get(pad.id) ?? 0)-Date.now()
        if(left>0) after(left%1000 || 1000,count); else waits.delete(pad.id)
        repaint(pad.id)
      }
      count(); say(waitWords(pad))
    }
    if(r.refused==='missing'){ const cell=cellOfPad(pad.id); if(cell) missingMenu(pad,cell.btn) }
    if(r.why || r.refused==='disabled') refusal(pad,r.why)
  }
  // Pressed and then refused: say why. Once the pop-up has closed, the app does.
  function refusal(pad,words=stateOf(pad)?.why){
    if(brief===pad.id){ brief=null; repaint(pad.id) }
    if(!words || (windowed && win.mode==='closed')) return
    note({icon:'circle-alert',words})
  }
  // A click, Enter or Space on a square, or on an empty one.
  function use(pad,cell,clicked=false){
    if(!pad) return setup ? choose({cell:cellArg(cell)}) : emptyMenu(cell,cell.btn)
    if(pad.kind==='sound' && lib[pad.sound]?.missing) return missingMenu(pad,cell.btn)
    if(setup) return choose({pad:pad.id},clicked ? {by:'click'} : {})
    if(pad.kind==='sound') return pressSound(pad)
    if(stateOf(pad)?.disabled) return refusal(pad)
    void sent(pad.id,true).then(r=>answered(pad,r))
    void sent(pad.id,false)
  }
  // Push-to-whisper squares are down for exactly as long as the press lasts.
  function begin(cell,how){
    const pad=cell.pad
    moveOn(); release()
    brief=null
    pressed={pad:pad.id,cell,since:performance.now(),hold:!setup && holds(pad) && !stateOf(pad)?.disabled,...how}
    if(pressed.hold) void sent(pad.id,true).then(r=>answered(pad,r))
    repaint(pad.id)
  }
  // own: the press itself was let go. Any other end (a menu, a second press,
  // another window) is a cut: what is still being said must not reach the room.
  function release(own=false){
    const was=pressed
    pressed=null
    if(was?.hold) void sent(was.pad,false,!own)
    if(was?.pad) repaint(was.pad)
    return was
  }

  // A whisper square that was only tapped says what it wants instead.
  function tooShort(was){
    if(performance.now()-was.since>=TAP_MS || !anyPad(was.pad) || stateOf(anyPad(was.pad))?.disabled) return
    const id=brief=was.pad
    repaint(id); say('Hold it down')
    stop(briefTimer); briefTimer=after(1500,()=>{ if(brief===id){ brief=null; repaint(id) } })
  }
  let briefTimer=0

  let dismissed=null, skip=null
  listen(view,'pointerdown',e=>{
    const cell=cellOf(e.target)
    // The click that closes a menu does only that: it must not play a sound.
    if(!cell || e.button!==0 || recorder || e===dismissed) return
    at={col:cell.col,row:cell.row}; rove()
    const pad=cell.pad
    if(!pad){ release(); pressed={empty:cell,pointer:e.pointerId}; return }
    begin(cell,{pointer:e.pointerId})
    // The column keeps reading order, so nothing moves there. A held whisper
    // square must not let go because the hand moved.
    if(column || pressed.hold) return
    beginDrag(e,{kind:'square',pad:pad.id,name:nameOf(pad),thumb:()=>thumb(pad)},{
      start(){ release(); lifted={pad:pad.id,at:performance.now()}; busy(); paintAll() },
      end(live){ if(live) landed(()=>{ lifted=null; busy() }) },
    })
  })
  // After a drop, keep showing it until main has answered: no flash of the
  // old order.
  function landed(done){
    const finish=()=>{ landing=null; done(); if(!dragging()) target=null; paintAll() }
    if(landing) void landing.then(finish,finish); else finish()
  }
  // On the window: the release counts wherever the pointer or the square is.
  listen(window,'pointerup',e=>{
    if(!pressed || pressed.pointer!==e.pointerId) return
    const was=release(true), cell=was.cell ?? was.empty
    if(was.hold) return tooShort(was)
    const onIt=cell.btn.contains(document.elementFromPoint(e.clientX,e.clientY))
    if(was.empty){ if(onIt) use(null,cell); return }
    // Another view may have moved the square meanwhile. The press is for the
    // one that was under the pointer when it went down.
    const pad=anyPad(was.pad)
    if(pad && (onIt || !column)) use(pad,cellOfPad(pad.id) ?? cell,true)
  },true)
  listen(window,'pointercancel',e=>{ if(pressed?.pointer===e.pointerId) release() },true)
  listen(window,'blur',e=>{ if(e.target!==window) return; release(); if(recorder?.phase==='listen') stopRecording(); closeLayers(false) })
  listen(document,'visibilitychange',()=>{ if(document.hidden) release(); moves() })
  // Screen readers click without a pointer or a key.
  listen(view,'click',e=>{ const cell=cellOf(e.target); if(cell && e.detail===0){ moveOn(); if(!recorder) use(cell.pad,cell) } })
  listen(view,'dragstart',e=>e.preventDefault())
  listen(root,'contextmenu',e=>{
    const node=e.target.closest?.('.sd-tab'), cell=cellOf(e.target), menuOpen=e.target.closest?.('.sd-menu')
    if(node?.matches('input')) return
    if(windowed || cell || node || menuOpen) e.preventDefault()
    // Shift+F10 and the Menu key are handled as keys, below.
    if(recorder || dragging() || menuOpen || e.button!==2) return
    const where={x:e.clientX,y:e.clientY}
    if(cell){
      release(); at={col:cell.col,row:cell.row}; rove(); cell.btn.focus({preventScroll:true})
      if(cell.pad) padMenu(cell.pad,where); else emptyMenu(cell,where)
    }else if(node && node!==tabAdd) tabMenu(node===tabOne ? tab()?.id : node.sdTab,where)
  })
  function thumb(pad){
    if(pad.kind!=='sound') return h('span',{class:'th util'},glyph(stateOf(pad)?.icon || actionOf(pad).icon || 'square'))
    const art=artOf(pad), node=art?.still ? h('img',{class:art.whole ? 'pre' : 'ph',alt:'',src:art.still}) : h('span',{class:'th'},waveform(lib[pad.sound]?.peaks ?? []))
    node.style.setProperty('--t',`var(--oa-${art?.color ?? deck.sounds?.[pad.sound]?.color ?? 'id1'})`)
    return node
  }

  // ---------- setting a key, on the square ----------
  function record(pad){
    moveOn()
    // Controls that already have a key in Keybinds keep it there.
    if(pad.kind==='action' && !pad.args) return void port.open('keybinds',{pad:pad.id}).then(trouble)
    stopRecording()
    recorder={pad:pad.id,phase:'listen',words:'Press any key',pending:null}
    void port.recording(true); busy()
    repaint(pad.id)
    cellOfPad(pad.id)?.btn.focus()
    say('Listening for a key')
  }
  function stopRecording(){
    const was=recorder
    if(!was) return
    recorder=null
    if(was.phase!=='confirm') void port.recording(false)
    busy()
    repaint(was.pad)
  }
  async function take(bind,move=false){
    const now=recorder, pad=anyPad(now?.pad)
    if(!pad) return stopRecording()
    const who=pad.kind==='sound' ? {sound:pad.sound} : {pad:pad.id}, key=keyName(bind), name=nameOf(pad)
    now.phase='saving'; now.words=key; repaint(pad.id)
    const held=move ? null : await port.conflict(bind,who).catch(()=>null)
    if(recorder!==now) return
    if(held) return taken(now,pad,bind,held)
    const r=await port.do('key',{...who,bind,...(move ? {take:true} : {})}).catch(()=>({error:'Something went wrong. Try again.'}))
    if(recorder!==now) return
    if(r?.conflict) return taken(now,pad,bind,r.conflict)
    if(r?.error){ stopRecording(); return void trouble(r) }
    const id=pad.sound ?? pad.id, got={pad:pad.id,bind,key,name,typed:!move && typingNote(bind),first:!!r?.value?.first,r}
    if(!deck.soundKeys || !win.wayland){ stopRecording(); return keySet(id,got,deck.soundKeys ? 'active' : 'off') }
    // Wayland: the desktop asks the person, and it can take its time.
    now.phase='confirm'; now.words='Confirm on your desktop'
    void port.recording(false); repaint(now.pad)
    asked.set(id,got)
    keyAnswers()
  }
  // Keys the desktop hasn't answered about: sound or square id -> what was set.
  // The square stops saying so when the person moves on; the answer still shows.
  const asked=new Map()
  const moveOn=()=>{ if(recorder?.phase==='confirm') stopRecording() }
  function keyAnswers(){
    for(const [id,got] of asked){
      const pad=anyPad(got.pad), changed=!pad || JSON.stringify(keyOf(pad))!==JSON.stringify(got.bind)
      const {state,error}=port.keyState(id)
      // Paused: a recorder is open. Waiting while connected: about to be bound.
      if(!changed && (state==='confirm' || state==='paused' || (state==='waiting' && live?.connected))) continue
      asked.delete(id)
      if(recorder?.pad===got.pad) moveOn()
      if(!changed) keySet(id,got,state,error)
    }
  }
  function keySet(id,{key,name,typed,first,r,...got},state,error){
    // Undo only while setting the key is still the last change.
    const offer=words=>{ if(r?.value?.rev===deck.rev && !r.value.same) undoable(words,r); else note({icon:'info',info:true,words}) }
    if(state==='active'){ if(typed) note({icon:'triangle-alert',words:typed}); else offer(`${key} now plays ${name}.${first ? ' Sound keys are now on.' : ''}`) }
    else if(state==='waiting') offer(`${key} is saved for ${name}. It works once you’re in a server.`)
    else if(state==='off') note({icon:'triangle-alert',words:`${key} is saved. Sound keys are off.`,button:'Turn on',run:()=>void port.do('soundKeys',{on:true}).then(on=>{
      if(trouble(on)?.error || destroyed) return
      if(!win.wayland) return keySet(id,{key,name,typed,first},'active')
      clearNote(); asked.set(id,{key,name,typed,first,...got}); keyAnswers()
    })})
    else if(state==='refused') note({icon:'triangle-alert',words:`Your desktop didn’t accept ${key}.`,button:'Try again',run(){ const pad=anyPad(got.pad); if(pad){ clearNote(); record(pad); void take(got.bind) } }})
    else note({icon:'circle-alert',words:error || port.state.keys?.error || `${key} doesn’t work right now.`})
  }
  // The key belongs to something else: say who has it, then offer a way on.
  function taken(now,pad,bind,held){
    const key=keyName(bind), sound=held.kind==='sound', full=conflictText(bind,held) || `${key} is taken.`
    now.phase='taken'; now.words=sound ? full.replace(/\.$/,'') : `${key}: Not saved`
    repaint(pad.id)
    if(sound) say(full); else note({icon:'triangle-alert',words:full})
    const cell=cellOfPad(pad.id)
    if(!cell) return stopRecording()
    let chosen=false
    const pick=fn=>()=>{ chosen=true; fn() }
    menu([
      sound && {words:'Move it here',run:pick(()=>void take(bind,true))},
      {words:'Try another key',leaves:true,run:pick(()=>record(pad))},
      held.kind==='action' && {words:'Open Keybinds',run:pick(()=>{ stopRecording(); void port.open('keybinds').then(trouble) })},
    ].filter(Boolean),cell.btn,full)
    layers[0].onclose=()=>queueMicrotask(()=>{ if(!chosen && recorder===now) stopRecording() })
  }
  const MODIFIERS=/^(Control|Alt|Shift|Meta)(Left|Right)$/
  function recordKey(e){
    if(recorder?.phase!=='listen') return
    e.preventDefault(); e.stopImmediatePropagation()
    // A modifier pressed and let go alone is a key too.
    if(e.type==='keyup'){ if(recorder.pending===e.code) void take({type:'key',code:e.code,mods:[]}); return }
    if(e.repeat) return
    if(e.code==='Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return stopRecording()
    if(MODIFIERS.test(e.code)){ recorder.pending??=e.code; return }
    const bind=bindFromEvent(e)
    if(bind) void take(bind)
  }
  listen(window,'keydown',recordKey,true); listen(window,'keyup',recordKey,true)
  listen(window,'mousedown',e=>{
    if(recorder?.phase!=='listen') return
    const bind=bindFromEvent(e)
    e.preventDefault(); e.stopImmediatePropagation()
    if(bind) void take(bind); else stopRecording()
  },true)
  // Mouse 4 and 5 would also go back and forward.
  listen(window,'mouseup',e=>{ if(e.button>2 && root.contains(e.target)) e.preventDefault() },true)

  // ---------- keyboard ----------
  listen(window,'pointerdown',e=>{
    dismissed=skip=null
    if(root.contains(e.target)) moveOn()
    if(!layers.length || layers.some(l=>l.node.contains(e.target))) return
    // A press on the button that opened it only closes it.
    const opener=layers[0].where
    if(opener instanceof Element && opener.contains(e.target)) skip=opener
    dismissed=e
    closeLayers(false)
  },true)
  listen(window,'keydown',e=>{
    const layer=layers.at(-1)
    if(!layer){
      // The wait for the desktop's answer ends; the key stays set.
      if(e.key==='Escape' && recorder?.phase==='confirm' && root.contains(document.activeElement)){ e.preventDefault(); e.stopImmediatePropagation(); moveOn() }
      return
    }
    if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); closeLayer() }
    else if(layer.node.getAttribute('role')==='menu') menuKey(e,layer)
    else if(e.key==='Tab'){
      const stops=[...layer.node.querySelectorAll('button:not([tabindex="-1"]),input')], i=stops.indexOf(document.activeElement)
      e.preventDefault(); (stops[(i+(e.shiftKey ? -1 : 1)+stops.length)%stops.length] ?? layer.node).focus()
    }
  },true)
  const STEPS={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}
  const menuKeys=e=>e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey)
  let moving=false
  // True: the key was for the deck. Letters do nothing here.
  function gridKey(e,cell){
    const pad=cell.pad, step=STEPS[e.key], plain=!e.ctrlKey && !e.metaKey
    if(step && plain){
      const all=reach(), col=cell.col+step[0], row=cell.row+step[1], inside=col>=0 && row>=0 && col<all.cols && row<all.rows
      if(e.altKey){
        if(!pad || column || moving || !inside) return true
        moving=true
        void movePad(pad,col,row).then(r=>{ moving=false; if(!r?.error && !r?.value?.here && !destroyed && view.contains(document.activeElement)) focusCell(col,row) })
      }else if(column){ const i=clamp(cell.row*3+cell.col+step[0]+3*step[1],0,size.rows*3-1); focusCell(i%3,Math.floor(i/3)) }
      else if(inside) focusCell(col,row)
      return true
    }
    if(e.altKey || !plain) return false
    if(menuKeys(e)){ if(pad) padMenu(pad,cell.btn); else emptyMenu(cell,cell.btn); return true }
    switch(e.key){
      case 'Home': focusCell(column ? 0 : offset().x,cell.row); return true
      case 'End': focusCell(column ? 2 : offset().x+size.see.cols-1,cell.row); return true
      case 'F2': if(pad) details(pad); return true
      case 'Delete': if(pad) void remove(pad); return true
      case 'Enter': case ' ':
        if(e.repeat || pressed) return true
        if(pad) begin(cell,{key:e.key})
        if(!pressed?.hold) use(pad,cell)
        return true
    }
    return false
  }
  listen(root,'keydown',e=>{
    if(!deck || e.defaultPrevented || layers.length || (recorder && recorder.phase!=='confirm')) return
    const focused=document.activeElement, cell=cellOf(focused), node=focused?.closest?.('.sd-tab'), step=STEPS[e.key]
    const sideways=['ArrowLeft','ArrowRight','Home','End'].includes(e.key)
    let done=true
    if(e.key==='Tab' && e.ctrlKey && !e.altKey) nextTab(e.shiftKey ? -1 : 1)
    else if(e.code==='KeyZ' && e.ctrlKey && !e.shiftKey && !e.altKey) void undo()
    else if(e.key==='Escape' && popup() && !dragging()) void port.window('closed')
    else if(cell) done=gridKey(e,cell)
    else if(tabArea.contains(focused)){
      const id=node===tabOne ? tab()?.id : node?.sdTab
      if(e.altKey && step?.[0]){ if(id) moveTab(id,step[0]) }
      else if(e.key==='F2'){ if(id) editTab(id) }
      else if(menuKeys(e)){ if(id) tabMenu(id,node) }
      else if(sideways) stepIn(tabButtons(),e.key)
      else done=false
    }else if(toolbar.contains(focused)){
      // The keyboard's way to any size, not only the four in the panel.
      if(step && e.altKey && focused===tools.size) void resizeTo(deck.grid.cols+step[0],deck.grid.rows+step[1])
      else if(sideways) stepIn(toolButtons(),e.key)
      else done=false
    }else done=false
    if(done){ e.preventDefault(); e.stopPropagation() }
  })
  listen(window,'keyup',e=>{ if(pressed?.key && pressed.key===e.key){ e.preventDefault(); const was=release(true); if(was.hold) tooShort(was) } },true)
  listen(root,'focusin',e=>{ const cell=cellOf(e.target); if(cell && !pressed){ at={col:cell.col,row:cell.row}; rove() } })
  // Opening the deck window puts the keyboard on the last square used.
  const takeFocus=()=>{ if(deck && (!document.activeElement || document.activeElement===document.body)) home()?.btn.focus({focusVisible:false}) }
  if(windowed) listen(window,'focus',e=>{ if(e.target!==window) return; closing=false; takeFocus() })

  // ---------- the bar's buttons ----------
  const once=(node,fn)=>{ node.onclick=()=>{ if(skip!==node) fn(); skip=null } }
  const goSetup=()=>void port.open('setup').then(trouble)
  once(tools.more,nextHidden)
  once(tools.stop,()=>void port.strip('stopAll').then(trouble))
  once(tools.size,sizePanel)
  once(tools.volume,volumePanel)
  once(tools.setup,goSetup)
  once(tools.rest,()=>menu([{words:'New tab',leaves:true,run:()=>editTab(null)},{words:'Volume',run:volumePanel},{words:'Set up',run:goSetup}],tools.rest,'More'))
  once(tools.pin,()=>void port.window('pin',{on:!win.pinned}))
  once(tools.close,()=>void port.window('closed'))
  once(tabAdd,()=>editTab(null))
  once(tabMore,()=>tabListMenu(tabMore,false))
  once(tabOne,()=>tabListMenu(tabOne,true))
  const tabAt=e=>e.target.closest('[role=tab]')
  listen(tabList,'click',e=>{ const id=tabAt(e)?.sdTab; if(id) show(id) })
  listen(tabList,'dblclick',e=>{ const id=tabAt(e)?.sdTab; if(id) editTab(id) })
  listen(tabList,'pointerdown',e=>{
    const node=tabAt(e)
    if(!node?.sdTab || tabs().length<2) return
    beginDrag(e,{kind:'tab',tab:node.sdTab,name:node.textContent},{
      start(){ tabDrag=node; node.classList.add('lift') },
      end(){ landed(()=>{ tabDrag=null; node.classList.remove('lift'); paintBar() }) },
    })
  })

  // ---------- the wheel: whole rows, with Shift whole columns ----------
  let rolled=0, rolledAt=0
  listen(view,'wheel',e=>{
    if(column || !deck || e.ctrlKey) return
    const sideways=e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY), delta=sideways ? e.deltaX || e.deltaY : e.deltaY
    const o=offset(), max=limits(), here=sideways ? o.x : o.y, end=sideways ? max.x : max.y
    if(!delta || (delta<0 ? here<=0 : here>=end)) return   // nothing that way: the page may scroll
    e.preventDefault()
    if(performance.now()-rolledAt>300 || Math.sign(rolled)!==Math.sign(delta)) rolled=0
    rolledAt=performance.now()
    rolled+=e.deltaMode===1 ? delta*40 : delta
    // A mouse notch is one row; a touchpad's small steps add up to one.
    if(Math.abs(rolled)<50) return
    const by=Math.sign(rolled); rolled=0
    scrollTo(o.x+(sideways ? by : 0),o.y+(sideways ? 0 : by))
  },{passive:false})

  // ---------- what a drop will do, said before it happens ----------
  function nearest(x,y){
    let best=null, far=Infinity
    for(const cell of cells()){
      const r=cell.btn.getBoundingClientRect(), d=Math.hypot(Math.max(r.left-x,0,x-r.right),Math.max(r.top-y,0,y-r.bottom))
      if(d<far){ far=d; best=cell }
    }
    return far<=PAD ? best : null
  }
  function plan(item,x,y){
    let cell=nearest(x,y)
    if(!cell) return null
    const files=item.kind==='files', add=item.kind==='sound' || item.kind==='control' || (files && item.sounds>0)
    // The docked column has no places of its own: what is added goes to the
    // next empty square.
    if(column && add) cell=cells().find(c=>!c.pad) ?? cell
    const pad=cell.pad, will=(words,glyph,refused=false)=>({cell,words,glyph,refused})
    if(files && item.sounds>1) return will(`Add ${item.sounds} sounds`,'files')
    if(add) return pad && !column ? will('Replace','replace') : will('Add here',item.kind==='control' ? 'plus' : 'file-audio')
    if(item.kind==='picture' || files) return pad?.kind==='sound' && !(item.pictures>1) ? will('Use as picture','image') : will('Drop on a sound',null,true)
    if(item.kind==='square' && !column) return pad?.id===item.pad ? null : pad ? will('Swap places','replace') : will('Move here','move')
    return null
  }
  let overTab=null, tabTimer=0
  function setTarget(next){
    if(target?.cell===next?.cell && target?.words===next?.words) return
    const old=target
    target=next
    if(old && cells().includes(old.cell)) paint(old.cell)
    if(next) paint(next.cell)
    moves()
  }
  function setTab(node){
    if(overTab===node) return
    overTab?.classList.remove('drop'); stop(tabTimer)
    overTab=node
    node?.classList.add('drop')
    // Held over a tab, it opens.
    if(node && node.sdTab!==tab()?.id) tabTimer=after(TAB_HOLD_MS,()=>show(node.sdTab))
  }
  const tabUnder=(x,y)=>{ const node=document.elementFromPoint(x,y)?.closest?.('[role=tab]'); return node?.sdTab && tabNodes.get(node.sdTab)===node ? node : null }
  function hover(item,x,y){
    if(item.kind==='tab'){
      if(!tabDrag) return
      const before=tabRow().filter(n=>n!==tabDrag && !n.hidden).find(n=>{ const r=n.getBoundingClientRect(); return x<r.left+r.width/2 }) ?? null
      if(before ? tabDrag.nextSibling!==before : tabList.lastChild!==tabDrag) tabList.insertBefore(tabDrag,before)
      return
    }
    const node=tabUnder(x,y)
    setTab(node); setTarget(node ? null : plan(item,x,y))
  }
  function leave(){ setTab(null); if(!landing) setTarget(null) }
  function drop(item,x,y){
    if(item.kind==='tab'){
      const to=tabRow().indexOf(tabDrag), from=tabs().findIndex(t=>t.id===item.tab)
      if(to>=0 && to!==from) landing=edit('tab-move',{tab:item.tab,to})
      return
    }
    const node=tabUnder(x,y), t=node && tabs().find(t=>t.id===node.sdTab), from=item.kind==='square' ? anyPad(item.pad) : null
    if(t){
      if(column) return
      if(from && !t.pads.includes(from)) landing=moveToTab(from,t)
      else if(item.kind==='sound' || item.kind==='control') void put(item,firstEmpty(t),t)
      return
    }
    const to=plan(item,x,y)
    if(item.kind==='square'){
      if(from && to){ at={col:to.cell.col,row:to.cell.row}; landing=movePad(from,to.cell.col,to.cell.row) }
      // A quick flick that ends on its own square was meant as a press.
      else if(from && lifted && performance.now()-lifted.at<FLICK_MS && nearest(x,y)?.pad===from){ lifted=null; use(from,nearest(x,y),true) }
      return
    }
    if(!to) return
    if(to.refused) return note({icon:'image',words:PICTURES_ONE})
    if(item.kind==='picture') return void port.art(to.cell.pad.sound,item.from ?? 'preset',item.ref).then(pictured)
    landing=put(item,column ? firstEmpty(tab()) : to.cell)
    landed(()=>{})
  }
  const pictured=r=>{ if(trouble(r)?.value?.shortened) note({icon:'info',info:true,words:'Only the first 10 seconds are kept.'}) }
  off.push(dropZone({root:frame,over:hover,leave,drop}))

  // Files from the desktop. Their names can't be read before the drop, but
  // how many there are and which are pictures can.
  function filesIn(e){
    if(!deck || !e.dataTransfer?.types.includes('Files')) return null
    const files=[...e.dataTransfer.items].filter(i=>i.kind==='file'), pictures=files.filter(i=>i.type.startsWith('image/')).length
    return {kind:'files',sounds:files.length-pictures,pictures}
  }
  listen(frame,'dragover',e=>{
    const item=filesIn(e)
    if(!item) return
    e.preventDefault(); e.stopPropagation()
    hover(item,e.clientX,e.clientY)
    e.dataTransfer.dropEffect=target ? 'copy' : 'none'
  })
  listen(frame,'dragleave',e=>{ if(!frame.contains(e.relatedTarget)) leave() })
  listen(frame,'drop',e=>{
    const item=filesIn(e)
    if(!item) return
    e.preventDefault(); e.stopPropagation()
    const to=plan(item,e.clientX,e.clientY)
    leave()
    if(!to || tabUnder(e.clientX,e.clientY)) return
    if(to.refused) return note({icon:'image',words:PICTURES_ONE})
    // Called while the drop is being handled: the preload reads the files now.
    if(!item.sounds) void port.art(to.cell.pad.sound,'drop').then(pictured)
    else void port.drop(cellArg(to.cell)).then(added)
  })

  // ---------- resizing ----------
  // A new row or column counts once half of it shows, one that goes once half
  // of it is covered.
  const countIn=(w,tall)=>{
    // The same sum as squares() in deck-window.mjs, or the two would disagree.
    const {k}=size, squares=(room,least)=>Math.max(least,Math.floor((room-k/2)/(k+gapOf(k)))+1)
    return {cols:squares(w-2*PAD,3),rows:squares(tall,2)}
  }
  const span=n=>n*(size.k+gapOf(size.k))-gapOf(size.k)
  const endStretch=()=>{ stretch=null; draw() }
  // The system resizes the deck window and main says while it does. Here the
  // new size is only shown; main settles it on whole squares.
  function windowResized(){
    if(!win.sizing) return endStretch()
    const w=root.clientWidth, room=root.clientHeight-BAR-PAD-stripRoom
    stretch={...countIn(w,room),w,h:room}
    draw()
  }
  let lastWidth=0, lastHeight=0
  function sized(){
    if(destroyed) return
    const w=root.clientWidth, tall=windowed ? root.clientHeight : 0
    if(w===lastWidth && tall===lastHeight) return
    lastWidth=w; lastHeight=tall
    if(!w || !deck) return
    if(windowed) windowResized(); else draw()
    for(const l of layers) place(l.node,l.where)
  }
  // In a frame of its own: what it draws may change the size again.
  const watcher=new ResizeObserver(()=>requestAnimationFrame(sized))
  watcher.observe(root)
  off.push(()=>watcher.disconnect())
  // In Settings the deck has edges of its own.
  if(setup) for(const edge of ['e','s','se']){
    const handle=h('span',{class:'sd-edge '+edge,'aria-hidden':'true'})
    frame.append(handle)
    handle.onpointerdown=e=>{
      if(e.button!==0 || !deck) return
      e.preventDefault()
      const x0=e.clientX, y0=e.clientY, w0=frame.offsetWidth, h0=span(size.rows)
      handle.setPointerCapture(e.pointerId)
      handle.onpointermove=ev=>{
        const w=edge==='s' ? w0 : clamp(w0+ev.clientX-x0,span(2.6)+2*PAD,2000), tall=edge==='e' ? h0 : clamp(h0+ev.clientY-y0,span(1.6),4000), next=countIn(w,tall)
        stretch={cols:edge==='s' ? size.cols : next.cols,rows:edge==='e' ? size.rows : next.rows,w,h:tall}
        draw()
      }
      const end=save=>{
        handle.onpointermove=handle.onpointerup=handle.onpointercancel=null
        window.removeEventListener('keydown',esc,true)
        if(!stretch) return
        if(save) settle(stretch); else endStretch()
      }
      const esc=ev=>{ if(ev.key==='Escape'){ ev.preventDefault(); ev.stopImmediatePropagation(); end(false) } }
      window.addEventListener('keydown',esc,true)
      handle.onpointerup=()=>end(true)
      handle.onpointercancel=()=>end(false)
    }
  }
  function settle(to){
    const wait=calm() ? 0 : 120
    if(wait){ frame.classList.add('settle'); after(wait+20,()=>frame.classList.remove('settle')) }
    stretch={...to,w:span(to.cols)+2*PAD,h:span(to.rows)}
    draw()
    void Promise.all([resizeTo(to.cols,to.rows),new Promise(done=>after(wait,done))]).then(endStretch)
  }

  // ---------- keeping up with main ----------
  function draw(){
    if(!deck || destroyed) return
    layout(); paintBar(); paintAll(); paintStrip()
  }
  const wasPlaying=new Set()
  function hear(){
    const keys=new Set((live?.playing ?? []).map(p=>p.sound+':'+p.startedAt))
    for(const p of live?.playing ?? []) if(p.tx && !wasPlaying.has(p.sound+':'+p.startedAt)) say(`${soundName(p.sound)} on air`)
    wasPlaying.clear(); for(const k of keys) wasPlaying.add(k)
  }
  function takeState(state,changed){
    if(destroyed) return
    const order=tabs().map(t=>t.id), was=tab()?.id
    deck=state.deck ?? deck; lib=state.lib ?? {}; live=state.live; win=state.window ?? {}
    if(!deck) return
    if(changed.deck){
      // The open tab is gone: open the one that took its place, or the last.
      if(!deck.tabs.some(t=>t.id===openTab)) openTab=deck.tabs[clamp(order.indexOf(openTab),0,Math.max(0,deck.tabs.length-1))]?.id ?? null
      if(was && tab()?.id!==was) at={col:0,row:0}
      index()
      if(shown?.rev!==undefined && deck.rev>shown.rev){ if(setup) clearNote(); else shown={...shown,button:'',run:null} }
      if(selected?.pad && !byId.has(selected.pad)){ const gone=!anyPad(selected.pad); selected=null; if(gone) onselect(null) }
      if(selected?.cell && byCell.has(cellKey(selected.cell.col,selected.cell.row))) selected=null
      if(recorder && !anyPad(recorder.pad)) stopRecording()
      if(pressed?.hold && !anyPad(pressed.pad)) release()
    }
    if(changed.live) hear()
    if(asked.size && (changed.keys || changed.live || changed.deck)) keyAnswers()
    if(changed.window){
      closing=false
      if(windowed && win.mode==='closed'){ closeLayers(false); release(); stopRecording(); asked.clear() }
    }
    if(windowed && changed.window && !!win.sizing!==!!stretch) windowResized(); else draw()
    if(changed.deck) retarget()
  }
  listen(view,'pointerenter',()=>{ over=true; moves() })
  listen(view,'pointerleave',()=>{ over=false; pointed=null; moves() })
  listen(view,'pointerover',e=>{ const cell=cellOf(e.target); if(cell!==pointed){ pointed=cell; moves() } })
  listen(matchMedia('(prefers-reduced-motion: reduce)'),'change',()=>draw())
  off.push(port.on(takeState))
  if(port.state.deck) takeState(port.state,{deck:true,lib:true,live:true,window:true})
  // The first focus event can come before the deck does.
  if(windowed && document.hasFocus()) takeFocus()

  return {
    // Shows a square as selected (Settings): a square's id, {cell:{tab,col,row}}, or null.
    select(next){
      selected=!next ? null : typeof next==='string' ? {pad:next} : next
      if(!deck) return
      const there=tabs().find(t=>t.pads.some(p=>p.id===selected?.pad)) ?? tabs().find(t=>t.id===selected?.cell?.tab)
      if(there && there.id!==tab()?.id){ openTab=there.id; index() }
      draw()
      const spot=byId.get(selected?.pad) ?? selected?.cell
      if(spot) reveal(spot.col,spot.row)
    },
    // The open tab's id.
    get tab(){ return tab()?.id ?? null },
    destroy(){
      if(destroyed) return
      cancelDrag(); closeLayers(false); release(); stopRecording(); editing=null; busy()
      destroyed=true
      for(const fn of off) fn()
      for(const t of later) clearTimeout(t)
      root.classList.remove('sd-root','sd-'+host,'sd-md','sd-sm','sd-calm','sd-edged')
      root.replaceChildren()
    },
  }
}
