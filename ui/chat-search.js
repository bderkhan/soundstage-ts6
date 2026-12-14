// In-chat search (Ctrl+F): an inline bar at the top of the conversation pane
// that finds text in the current room's messages (author and message body),
// case-insensitively. Matches are wrapped in <mark> nodes built with DOM
// calls only (no markup strings); closing unwraps them, so the message text,
// selection and copy stay exactly what was sent. Drafts and saved scroll
// positions belong to the app and are never touched here.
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
// Lower-case one code point at a time and keep any whose case mapping changes
// length, so every index in the folded text is the same index in the original.
function fold(text){
  let out=''
  for(const ch of text){ const lower=ch.toLowerCase(); out+=lower.length===ch.length?lower:ch }
  return out
}
const MAX_QUERY=100

// current(): {state, room}; visible(): the conversation pane is shown.
export function createChatSearch({$,current,visible}){
  const log=$('messages')
  const bar=$('chatSearch'), input=$('chatSearchInput'), count=$('chatSearchCount')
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
  bar.prepend(shape('search'))
  bar.append(prev,next,close)
  opener.replaceChildren(shape('search'))
  opener.title='Search this conversation (Ctrl+F)'
  opener.setAttribute('aria-label','Search this conversation')
  opener.setAttribute('aria-keyshortcuts','Control+F')
  opener.setAttribute('aria-controls','chatSearch')
  opener.setAttribute('aria-expanded','false')

  let open=false, matches=[], active=-1, returnTo=null
  const available=()=>!!current().state && !!current().room && visible()
  // Another layer owns Escape and Ctrl+F: a dialog, a popover, a menu, the
  // channel finder or the emoji picker.
  const layered=target=>!!document.querySelector('dialog[open],:popover-open') || ($('emojiPicker') && !$('emojiPicker').hidden)
    || !!target?.closest?.('[role=menu],#filter,#emojiPicker')
  const nearEnd=()=>log.scrollHeight-log.scrollTop-log.clientHeight<4

  function clear(){
    const parents=new Set()
    for(const mark of log.querySelectorAll('mark.chatHit')){
      parents.add(mark.parentNode)
      mark.replaceWith(...mark.childNodes)
    }
    for(const parent of parents) parent.normalize()
    matches=[]; active=-1
  }
  // Every match in document order, as the list of <mark> pieces it needed
  // (a match that crosses formatting is split at the element boundaries).
  function mark(query){
    const key=fold(query), found=[]
    // Authors count where they are shown: grouped follow-ups hide the name.
    for(const field of log.querySelectorAll('.message:not(.follow)>div>b,.message>div>p.richMessage')){
      const walk=document.createTreeWalker(field,NodeFilter.SHOW_TEXT), nodes=[]
      let text=''
      while(walk.nextNode()){ nodes.push({node:walk.currentNode,start:text.length}); text+=walk.currentNode.data }
      const hay=fold(text), ranges=[]
      for(let i=hay.indexOf(key);i!==-1;i=hay.indexOf(key,i+key.length)) ranges.push([i,i+key.length])
      const here=[]
      // Last match first: splitting keeps each node's leading part in place.
      for(const [from,to] of ranges.reverse()){
        const pieces=[]
        for(const {node,start} of [...nodes].reverse()){
          const end=start+node.data.length
          if(end<=from || start>=to) continue
          const a=Math.max(from,start)-start, b=Math.min(to,end)-start
          let piece=node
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
    return found
  }
  function show(){
    const n=matches.length, query=input.value.trim()
    count.textContent=!query?'':n?`${active+1} / ${n}`:'No matches'
    bar.classList.toggle('none',!!query && !n)
    prev.disabled=next.disabled=!n
  }
  function focusMatch(i,scroll=true){
    for(const piece of matches[active]||[]) piece.classList.remove('active')
    active=matches.length?(i+matches.length)%matches.length:-1
    const pieces=matches[active]||[]
    for(const piece of pieces) piece.classList.add('active')
    if(scroll && pieces[0]) pieces[0].scrollIntoView({block:'center',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
    show()
  }
  // A new query starts at the newest match, as chat search does.
  function run(){
    clear()
    const query=input.value.trim()
    if(open && query) matches=mark(query)
    if(matches.length) focusMatch(matches.length-1)
    else show()
  }
  // Messages arrived or the room was redrawn: mark again, keep the same
  // active match where it still exists, and never move the view.
  function refresh(){
    if(!open || !input.value.trim()) return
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
  function openBar(){
    if(!available()) return false
    if(!open){
      returnTo=document.activeElement!==document.body?document.activeElement:null
      const pinned=nearEnd()
      open=true; bar.hidden=false
      opener.setAttribute('aria-expanded','true')
      if(pinned) log.scrollTop=log.scrollHeight
      if(input.value.trim()) run()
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
    opener.setAttribute('aria-expanded','false')
    if(pinned) log.scrollTop=log.scrollHeight
    const target=returnTo
    returnTo=null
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
    if(e.key==='Escape' && (bar.contains(e.target) || !layered(e.target))){
      e.preventDefault(); e.stopImmediatePropagation()
      if(!e.repeat) closeBar(true)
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
    get matches(){return matches.length},
    get active(){return active},
  }
}
