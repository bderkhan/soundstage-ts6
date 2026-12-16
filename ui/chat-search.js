import {icon} from './icons.js'
import {streamer} from './streamer-mode.js'
// In-chat search (Ctrl+F): an inline bar at the top of the conversation pane
// that finds text in the current room's messages (author and message body),
// case-insensitively. Matches are wrapped in <mark> nodes built with DOM
// calls only (no markup strings); closing unwraps them, so the message text,
// selection and copy stay exactly what was sent. Drafts and saved scroll
// positions belong to the app and are never touched here.
//
// Filter (Wave 029, Discord audit §4): one disclosure in the same bar, a
// second row only while choosing. From (anyone, you, or someone who wrote
// here, by the sender of each message, grouped follow-ups included), Links
// (parsed http(s) addresses, never fetched) and Mentions me (your server
// nickname when the message arrived, as highlighted). Filters combine with
// the text; with no text, Enter steps message by message. Nothing is hidden
// and nothing is kept after the bar closes. In a direct message while
// Streamer Mode hides DM text, only the senders are searched.
const NS='http://www.w3.org/2000/svg'
const shapes={
  search:'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 1 1 0-13M20 20l-4.8-4.8',
  up:'m6 15 6-6 6 6',
  down:'m6 9 6 6 6-6',
  close:'M6 6l12 12M18 6 6 18',
}
function shape(name){
  const svg=document.createElementNS(NS,'svg'), path=document.createElementNS(NS,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('class','icon')
  path.setAttribute('d',shapes[name]); svg.append(path)
  return svg
}
function iconButton(id,name,label){
  const b=document.createElement('button')
  b.type='button'; b.id=id; b.title=label
  b.setAttribute('aria-label',label)
  b.append(shape(name))
  return b
}
function textButton(id,text){
  const b=document.createElement('button')
  b.type='button'; b.id=id; b.textContent=text
  return b
}
// Lower-case one code point at a time and keep any whose case mapping changes
// length, so every index in the folded text is the same index in the original.
function fold(text){
  let out=''
  for(const ch of text){ const lower=ch.toLowerCase(); out+=lower.length===ch.length?lower:ch }
  return out
}
const MAX_QUERY=100
const SCOPE='This conversation · up to 300 recent messages this connection'
// The sender of a message row, grouped follow-ups included.
const senderOf=node=>node.own?'me':node.uid?'uid:'+node.uid:'name:'+node.sender

// current(): {state, room}; visible(): the conversation pane is shown;
// changed(): the bar opened, closed or its query/filters changed.
export function createChatSearch({$,current,visible,changed=()=>{}}){
  const log=$('messages')
  const bar=$('chatSearch'), input=$('chatSearchInput'), count=$('chatSearchCount')
  // Narrow field (compact width, or the Filter controls beside it): the
  // placeholder is just "Find" instead of a clipped "Sear…" (design RC1 #4).
  // The accessible name stays "Search this conversation".
  input.setAttribute('aria-label','Search this conversation')
  new ResizeObserver(()=>{
    const w=input.clientWidth
    if(w) input.placeholder=w<190?'Find':'Search this conversation'
  }).observe(input)
  const opener=$('chatSearchOpen')
  bar.setAttribute('role','search')
  bar.setAttribute('aria-label','Search this conversation')
  input.maxLength=MAX_QUERY
  input.setAttribute('aria-keyshortcuts','Enter Shift+Enter Escape')
  input.setAttribute('aria-describedby','chatSearchCount')
  count.setAttribute('role','status'); count.setAttribute('aria-live','polite')
  const prev=iconButton('chatSearchPrev','up','Previous match (Shift+Enter)')
  const next=iconButton('chatSearchNext','down','Next match (Enter)')
  const close=iconButton('chatSearchClose','close','Close search (Esc)')
  // The Filter disclosure and its row.
  const filterBtn=document.createElement('button'), filterN=document.createElement('span')
  filterBtn.type='button'; filterBtn.id='chatSearchFilter'
  filterN.className='csfN'
  filterBtn.append(icon('sliders-horizontal'),filterN)
  filterBtn.setAttribute('aria-controls','chatSearchFilters'); filterBtn.setAttribute('aria-expanded','false')
  const clearInline=textButton('chatSearchClear','Clear filters')
  clearInline.hidden=true
  bar.prepend(shape('search'))
  bar.append(clearInline,filterBtn,prev,next,close)
  const panel=document.createElement('div')
  panel.id='chatSearchFilters'; panel.hidden=true
  panel.setAttribute('role','group'); panel.setAttribute('aria-label','Filter messages')
  const fromLabel=document.createElement('label'), fromText=document.createElement('span'), from=document.createElement('select')
  fromLabel.className='csfFrom'; fromText.textContent='From'; from.id='chatSearchFrom'
  fromLabel.append(fromText,from)
  const links=textButton('chatSearchLinks','Links'), mentions=textButton('chatSearchMentions','Mentions me')
  links.title='Messages with a web address (nothing is opened or fetched)'
  mentions.title='Messages that mention your nickname'
  const reset=textButton('chatSearchReset','Clear filters')
  const scope=document.createElement('p'), note=document.createElement('p')
  scope.className='csfScope'; scope.textContent=SCOPE
  note.className='csfNote'; note.hidden=true; note.textContent='Message text is hidden by Streamer Mode: only senders are searched.'
  const row=document.createElement('div')
  row.className='csfRow'
  row.append(fromLabel,links,mentions,reset)
  panel.append(row,scope,note)
  bar.after(panel)
  opener.replaceChildren(shape('search'))
  opener.title='Search this conversation (Ctrl+F)'
  opener.setAttribute('aria-label','Search this conversation')
  opener.setAttribute('aria-keyshortcuts','Control+F')
  opener.setAttribute('aria-controls','chatSearch')
  opener.setAttribute('aria-expanded','false')

  let open=false, matches=[], active=-1, returnTo=null
  const filters={from:'',links:false,mentions:false}
  const filtering=()=>!!(filters.from || filters.links || filters.mentions)
  const available=()=>!!current().state && !!current().room && visible()
  // DM text is redacted on screen: its words are not searched, nor counted.
  const redacted=()=>String(current().room).startsWith('dm:') && streamer.hidden('dm')
  // Another layer owns Escape and Ctrl+F: a dialog, a popover, a menu, the
  // channel finder or the emoji picker.
  const layered=target=>!!document.querySelector('dialog[open],:popover-open') || ($('emojiPicker') && !$('emojiPicker').hidden)
    || !!target?.closest?.('[role=menu],#filter,#emojiPicker')
  const nearEnd=()=>log.scrollHeight-log.scrollTop-log.clientHeight<4
  const passes=node=>(!filters.from || senderOf(node)===filters.from)
    && (!filters.links || (!redacted() && node.links===true))
    && (!filters.mentions || (!redacted() && node.classList.contains('mentioned')))
  const pieceOn=(piece,on)=>piece.classList.toggle(piece.localName==='mark'?'active':'chatHitOn',on)

  function clear(){
    const parents=new Set()
    for(const mark of log.querySelectorAll('mark.chatHit')){
      parents.add(mark.parentNode)
      mark.replaceWith(...mark.childNodes)
    }
    for(const parent of parents) parent.normalize()
    for(const node of log.querySelectorAll('.message.chatHitMsg')) node.classList.remove('chatHitMsg','chatHitOn')
    matches=[]; active=-1
  }
  // Every match in document order, as the list of <mark> pieces it needed
  // (a match that crosses formatting is split at the element boundaries).
  // Filters only: one match per message row.
  function mark(query){
    const key=fold(query), found=[], hide=redacted()
    for(const node of log.querySelectorAll(':scope>.message')){
      if(!passes(node)) continue
      if(!key){ node.classList.add('chatHitMsg'); found.push([node]); continue }
      // Authors count where they are shown: grouped follow-ups hide the name.
      for(const field of node.querySelectorAll(hide?':scope:not(.follow)>div>b':':scope:not(.follow)>div>b,:scope>div>p.richMessage')){
        const walk=document.createTreeWalker(field,NodeFilter.SHOW_TEXT), nodes=[]
        let text=''
        while(walk.nextNode()){ nodes.push({node:walk.currentNode,start:text.length}); text+=walk.currentNode.data }
        const hay=fold(text), ranges=[]
        for(let i=hay.indexOf(key);i!==-1;i=hay.indexOf(key,i+key.length)) ranges.push([i,i+key.length])
        const here=[]
        // Last match first: splitting keeps each node's leading part in place.
        for(const [from,to] of ranges.reverse()){
          const pieces=[]
          for(const {node:part,start} of [...nodes].reverse()){
            const end=start+part.data.length
            if(end<=from || start>=to) continue
            const a=Math.max(from,start)-start, b=Math.min(to,end)-start
            let piece=part
            if(b<piece.data.length) piece.splitText(b)
            if(a>0) piece=piece.splitText(a)
            const hit=document.createElement('mark')
            hit.className='chatHit'
            piece.replaceWith(hit); hit.append(piece)
            pieces.unshift(hit)
          }
          if(pieces.length) here.unshift(pieces)
        }
        found.push(...here)
      }
    }
    return found
  }
  function show(){
    const n=matches.length, query=input.value.trim(), asked=!!query || filtering()
    count.textContent=!asked?'':n?`${active+1} / ${n}`:filtering()?'No matches here.':'No matches'
    bar.classList.toggle('none',asked && !n)
    prev.disabled=next.disabled=!n
    // "No matches here. Clear filters." in place of stepping.
    const stuck=!n && filtering()
    clearInline.hidden=!stuck || !panel.hidden
    prev.hidden=next.hidden=stuck
  }
  function focusMatch(i,scroll=true){
    for(const piece of matches[active]||[]) pieceOn(piece,false)
    active=matches.length?(i+matches.length)%matches.length:-1
    const pieces=matches[active]||[]
    for(const piece of pieces) pieceOn(piece,true)
    if(scroll && pieces[0]) pieces[0].scrollIntoView({block:'center',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
    show()
  }
  // A new query starts at the newest match, as chat search does.
  function run(){
    clear()
    const query=input.value.trim()
    if(open && (query || filtering())) matches=mark(query)
    if(matches.length) focusMatch(matches.length-1)
    else show()
    changed()
  }
  // Messages arrived or the room was redrawn: mark again, keep the same
  // active match where it still exists, and never move the view.
  function refresh(){
    if(!open) return
    if(!panel.hidden) senders()
    if(!input.value.trim() && !filtering()) return
    const owner=matches[active]?.[0]?.closest('.message')
    const ordinal=owner?matches.filter(m=>owner.contains(m[0])).indexOf(matches[active]):-1
    clear()
    matches=mark(input.value.trim())
    let index=matches.length-1
    if(owner?.isConnected){
      const own=matches.filter(m=>owner.contains(m[0]))
      const pick=own[Math.min(ordinal,own.length-1)]
      if(pick) index=matches.indexOf(pick)
    }
    if(matches.length) focusMatch(index,false)
    else show()
  }

  // ---- filters
  // From: anyone, you, then everyone who wrote in the rows shown here.
  function senders(){
    const keep=filters.from, seen=new Map()
    for(const node of log.querySelectorAll(':scope>.message')){
      if(node.own || node.sender==null) continue
      const key=senderOf(node)
      if(!seen.has(key)) seen.set(key,node.author?.textContent || node.sender)
    }
    const options=[['','Anyone'],['me','Me'],...[...seen].sort((a,b)=>a[1].localeCompare(b[1]))]
    if(keep && !options.some(([k])=>k===keep)) options.push([keep,from.selectedOptions[0]?.textContent || 'Earlier sender'])
    const same=from.options.length===options.length && options.every(([k,t],i)=>from.options[i].value===k && from.options[i].textContent===t)
    if(!same){
      from.replaceChildren(...options.map(([k,t])=>{ const o=document.createElement('option'); o.value=k; o.textContent=t; return o }))
    }
    from.value=keep
  }
  function paintFilters(){
    const hide=redacted()
    if(hide){ filters.links=filters.mentions=false }
    links.setAttribute('aria-pressed',String(filters.links)); mentions.setAttribute('aria-pressed',String(filters.mentions))
    links.disabled=mentions.disabled=hide
    note.hidden=!hide
    reset.hidden=!filtering()
    const n=(filters.from?1:0)+(filters.links?1:0)+(filters.mentions?1:0)
    filterN.textContent=n?String(n):''
    filterN.hidden=!n
    filterBtn.classList.toggle('on',!!n)
    const label=`Filter: From, Links, Mentions me${n?` (${n} on)`:''}`
    filterBtn.title=label; filterBtn.setAttribute('aria-label',label)
  }
  function choosing(on){
    panel.hidden=!on
    filterBtn.setAttribute('aria-expanded',String(on))
    if(on){ senders(); paintFilters() }
    if(open) show()
  }
  function clearFilters(focus){
    filters.from=''; filters.links=filters.mentions=false
    from.value=''
    paintFilters(); run()
    focus?.focus()
  }
  filterBtn.onclick=()=>{ choosing(panel.hidden); if(!panel.hidden) from.focus() }
  from.onchange=()=>{ filters.from=from.value; paintFilters(); run() }
  links.onclick=()=>{ filters.links=!filters.links; paintFilters(); run() }
  mentions.onclick=()=>{ filters.mentions=!filters.mentions; paintFilters(); run() }
  reset.onclick=()=>clearFilters(from)
  clearInline.onclick=()=>clearFilters(input)
  streamer.onchange(()=>{ if(open){ paintFilters(); run() } })
  paintFilters()

  function openBar(){
    if(!available()) return false
    if(!open){
      returnTo=document.activeElement!==document.body?document.activeElement:null
      const pinned=nearEnd()
      open=true; bar.hidden=false
      opener.setAttribute('aria-expanded','true')
      if(pinned) log.scrollTop=log.scrollHeight
      if(input.value.trim()) run()
      changed()
    }
    input.focus(); input.select()
    return true
  }
  // user: closed by Escape or the close button. Focus goes back to where it
  // was; a view pinned to the newest message stays pinned.
  function closeBar(user=false){
    if(!open) return
    const pinned=user && nearEnd()
    clear()
    open=false; bar.hidden=true; bar.classList.remove('none')
    input.value=''; count.textContent=''
    filters.from=''; filters.links=filters.mentions=false; from.value=''
    choosing(false); paintFilters(); clearInline.hidden=true; prev.hidden=next.hidden=false
    opener.setAttribute('aria-expanded','false')
    if(pinned) log.scrollTop=log.scrollHeight
    const target=returnTo
    returnTo=null
    changed()
    if(!user) return
    if(target?.isConnected && !target.closest('[hidden],[inert]') && !target.disabled) target.focus({preventScroll:true})
    else if(!$('text').disabled) $('text').focus({preventScroll:true})
    else opener.focus()
  }
  function sync(){
    opener.hidden=!available()
    if(open && !available()) closeBar()
  }

  opener.onclick=()=>open && document.activeElement===input?closeBar(true):openBar()
  input.addEventListener('input',run)
  input.addEventListener('keydown',e=>{
    if(e.key!=='Enter' || e.isComposing) return
    e.preventDefault()
    if(!matches.length) return
    focusMatch(active+(e.shiftKey?-1:1))
  })
  prev.onclick=()=>{ if(matches.length) focusMatch(active-1) }
  next.onclick=()=>{ if(matches.length) focusMatch(active+1) }
  close.onclick=()=>closeBar(true)
  // Capture phase, ahead of the app's own Escape handling (side chat, call
  // view, member drawer): the search bar is the nearest layer and closes first.
  addEventListener('keydown',e=>{
    if(e.isComposing) return
    if(e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.code==='KeyF'){
      if(layered(e.target) || !available()) return
      e.preventDefault(); e.stopImmediatePropagation()
      if(!e.repeat) openBar()
      return
    }
    if(!open) return
    const inside=bar.contains(e.target) || panel.contains(e.target)
    if(e.key==='Escape' && (inside || !layered(e.target))){
      e.preventDefault(); e.stopImmediatePropagation()
      if(e.repeat) return
      // The filter row is the nearer layer: Escape closes it first.
      if(!panel.hidden){ choosing(false); filterBtn.focus(); return }
      closeBar(true)
    }else if(e.key==='F3' && !layered(e.target) && matches.length){
      e.preventDefault()
      focusMatch(active+(e.shiftKey?-1:1))
    }
  },true)

  return {
    sync,
    refresh,
    open:openBar,
    close:closeBar,
    reset(){ closeBar(); opener.hidden=true },
    get isOpen(){return open},
    // Find is choosing what the view shows (ui/unread.js: not a read).
    get busy(){return open && (!!input.value.trim() || filtering())},
    get matches(){return matches.length},
    get active(){return active},
    get filters(){return {...filters}},
  }
}
