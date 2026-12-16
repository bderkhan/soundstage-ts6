// Keep the reader's place (Wave 029, Discord audit §1, design Option B).
//
// Per conversation, in RAM only: how many received messages you have not
// seen yet and which one came first (by local arrival order), plus where you
// were reading (following the newest message, or scrolled back to a spot).
// Nothing goes to disk or the server; there are no read receipts.
//
// A conversation is read only while its chat is really in front of you: on
// screen (not Home, not folded away, not a minimised window), the window has
// focus, no modal covers it, Find is not driving the view, and the log is at
// its newest message. Picking a room, a layout pass or a search hit is not a
// read. Coming back to a room with unseen messages lands on the first unseen
// one (with a little context above it) if you were following, or keeps your
// spot if you were scrolled back. A quiet "New messages" line sits above that
// row (attached to the message, so the 300-row positional trim in app.js is
// unaffected), and one strip above the composer says "N new messages ·
// First unread · Latest". Voice and watching are never touched here.
const FOLLOW=90   // px from the newest message that still counts as following (as before)
const TAIL=24     // px from the newest message that counts as read to the bottom
const LINE=32     // room the New messages line takes above its row
const CONTEXT=56  // earlier conversation kept in view above the line

// current(): {room}; searching(): Find is open with a query or filters;
// changed(): row badges changed (the app repaints the sidebar).
export function createUnread({$,current,searching,changed}){
  const log=$('messages')
  const rooms=new Map()      // id -> {count, first (seq), follow, top}
  const ids=new Set()        // conversations with unseen messages (sidebar)
  let seq=0, shown=null, laid=null, attended=null, announced=0, announceTimer=0
  // The New messages line: one at a time, inside the first unseen row.
  let line=null, owner=null
  const rec=id=>{
    let r=rooms.get(id)
    if(!r) rooms.set(id,r={count:0,first:0,follow:true,top:0})
    return r
  }
  const gap=()=>log.scrollHeight-log.scrollTop-log.clientHeight
  const laidOut=()=>log.clientHeight>0 && log.checkVisibility()
  const room=()=>current().room ?? null
  // In front of you (the tail is checked separately).
  const attending=()=>!!room() && shown===room() && laidOut() && document.hasFocus() && document.visibilityState==='visible'
    && !document.querySelector('dialog:modal') && !searching()

  // ---- the strip above the composer
  const bar=document.createElement('div')
  bar.id='unreadBar'; bar.hidden=true
  bar.setAttribute('role','group'); bar.setAttribute('aria-label','New messages')
  const count=document.createElement('span'), long=document.createElement('span'), short=document.createElement('span')
  count.className='urCount'; long.className='urLong'; short.className='urShort'
  short.setAttribute('aria-hidden','true')
  count.append(long,short)
  const first=document.createElement('button'), latest=document.createElement('button')
  first.type=latest.type='button'
  first.id='unreadFirst'; latest.id='unreadLatest'
  first.textContent='First unread'; latest.textContent='Latest'
  first.title='Jump to the first unread message'; latest.title='Jump to the newest message'
  first.setAttribute('aria-label',first.title); latest.setAttribute('aria-label',latest.title+' and mark this conversation read')
  bar.append(count,first,latest)
  log.after(bar)
  const live=document.createElement('div')
  live.className='srOnly'; live.id='unreadLive'
  live.setAttribute('role','status'); live.setAttribute('aria-live','polite')
  bar.after(live)

  first.onclick=()=>{ const id=room(); if(id) land(id,true) }
  latest.onclick=()=>{
    const id=room()
    if(!id) return
    tail(id); read(id)
    const text=$('text')
    if(!text.disabled) text.focus({preventScroll:true}); else log.focus({preventScroll:true})
  }

  // ---- the New messages line
  function unplace(){
    if(line){ line.remove(); line=null }
    if(owner){
      owner.classList.remove('urStart')
      if(owner.urFollow) owner.classList.add('follow')
      owner.urFollow=false
      owner=null
    }
  }
  // The first unseen row of this room that is still in the log (its oldest
  // retained unseen row when earlier ones rolled off the 300 limit).
  function place(id){
    const r=rooms.get(id)
    if(!r?.count || shown!==id) return owner?.isConnected ? owner : null
    let node=null, lost=false
    for(const n of log.children){
      if(n.seq==null || n.own) continue
      if(n.seq===r.first){ node=n; break }
      if(n.seq>r.first){ node=n; lost=true; break }
    }
    if(!node) return null
    if(node===owner && line?.isConnected && line.lost===lost) return node
    unplace()
    owner=node
    // A grouped follow-up shows its author and time again under the line.
    owner.urFollow=node.classList.contains('follow')
    node.classList.remove('follow')
    node.classList.add('urStart')
    line=document.createElement('span')
    line.className='urLine'; line.lost=lost
    line.setAttribute('role','separator')
    const label=lost?'New messages · Earlier messages are no longer available':'New messages'
    line.setAttribute('aria-label',label)
    const text=document.createElement('span')
    text.textContent=label
    line.append(text)
    node.prepend(line)
    return node
  }

  // ---- scrolling
  function tail(id){
    log.scrollTop=log.scrollHeight
    rec(id).follow=true
  }
  // Land on the first unseen row with a little context above it. Without
  // force a row already in view is left where it is (no jump).
  function land(id,force=false){
    const node=place(id)
    if(!node || !laidOut()) return false
    const top=node.getBoundingClientRect().top-log.getBoundingClientRect().top
    if(force || top<LINE || top>log.clientHeight-40) log.scrollTop+=top-Math.min(LINE+CONTEXT,Math.round(log.clientHeight/3))
    const r=rec(id)
    r.follow=gap()<FOLLOW; r.top=log.scrollTop
    return true
  }
  // Put the reader back where they were in this room.
  function restore(id){
    if(!id || shown!==id || !laidOut()) return
    laid=id
    const r=rec(id)
    if(r.count && r.follow && land(id)) return
    if(r.follow) tail(id)
    else log.scrollTop=Math.min(r.top,log.scrollHeight)
  }
  function remember(id){
    if(!id || shown!==id || !laidOut()) return
    const r=rec(id)
    r.follow=gap()<FOLLOW; r.top=log.scrollTop
  }

  function read(id){
    const r=rooms.get(id)
    if(!r?.count) return
    r.count=0; ids.delete(id)
    changed()
    paint()
  }

  // Re-evaluate after anything that can change whether you are reading.
  function check(){
    const id=room()
    if(!id){ laid=attended=null; return paint() }
    const lo=laidOut() && shown===id
    if(lo && laid!==id) restore(id)
    if(!lo) laid=null
    const a=attending()
    if(a){
      const r=rec(id)
      // Back in front of a room you were following: its first unseen row.
      if(attended!==id && r.count && r.follow) land(id)
      if(r.count && gap()<TAIL) read(id)
    }
    attended=a?id:null
    paint()
  }

  function paint(){
    const id=room(), n=(id && rooms.get(id)?.count) || 0
    const show=!!n && shown===id
    const was=!bar.hidden
    if(bar.hidden===show){
      // Opening the strip shrinks the log: a reader at the newest message stays there.
      const pin=!!id && laidOut() && gap()<FOLLOW && rec(id).follow
      bar.hidden=!show
      if(pin) log.scrollTop=log.scrollHeight
    }
    if(show){
      const words=`${n} new message${n===1?'':'s'}`
      if(long.textContent!==words){ long.textContent=words; short.textContent=`${n>99?'99+':n} new` }
    }
    // Announce the count only (never message text), politely and not per message.
    if(show && n!==announced && laidOut()){
      clearTimeout(announceTimer)
      announceTimer=setTimeout(()=>{
        const now=(room() && rooms.get(room())?.count) || 0
        if(now && !bar.hidden){ announced=now; live.textContent=long.textContent }
      },was?1500:400)
    }
    if(!show){ announced=0; clearTimeout(announceTimer) }
    // The side chat folded away while in voice: the Chat button carries it.
    const chat=$('snChat')
    chat.classList.toggle('unread',!!n && !$('conversation').checkVisibility())
    // Channels folded (narrow windows): its button says something is waiting.
    const toggle=$('toggleChannels')
    if(ids.size) toggle.setAttribute('aria-description','Unread messages'); else toggle.removeAttribute('aria-description')
  }

  // ---- events
  log.addEventListener('scroll',()=>{
    const id=room()
    if(!id || shown!==id || !laidOut()) return
    remember(id)
    check()
  },{passive:true})
  new ResizeObserver(()=>{
    const id=room()
    if(!id || shown!==id || !laidOut()) return
    // A reader at the newest message stays there when the log changes size.
    if(laid===id && rooms.get(id)?.follow!==false) log.scrollTop=log.scrollHeight
    check()
  }).observe(log)
  addEventListener('focus',check)
  addEventListener('blur',check)
  document.addEventListener('visibilitychange',check)
  // Home vs the server view, panels, folded columns, a modal opening or closing.
  const mo=new MutationObserver(()=>check())
  mo.observe(document.querySelector('main'),{attributes:true,attributeFilter:['data-sh','class']})
  mo.observe($('conversation'),{attributes:true,attributeFilter:['hidden']})
  mo.observe(document.body,{attributes:true,attributeFilter:['open'],subtree:true})

  return {
    get unread(){ return ids },
    count:id=>rooms.get(id)?.count || 0,
    // Arrival order beats timestamps, text and DOM position.
    stamp(m){ m.seq=++seq },
    // Following before a new row is appended to the open room.
    following(){
      const id=room()
      if(id && shown===id && laidOut()) return gap()<FOLLOW
      return id ? rec(id).follow : true
    },
    // A message was stored (and, for the open room, appended and scrolled).
    arrived(m,id){
      const r=rec(id)
      if(m.own){
        if(id===room() && shown===id && laidOut()) r.follow=gap()<FOLLOW
        return check()
      }
      if(id===room() && attending() && gap()<TAIL){ r.follow=true; return check() }
      if(!r.count) r.first=m.seq
      r.count++; ids.add(id)
      if(id===room()) place(id)
      paint()
    },
    // app.js showMessages(): the log now holds this room's messages.
    rendered(id){
      unplace()
      shown=id; laid=null
      place(id)
    },
    save:remember,
    restore(id){ restore(id); check() },
    check,
    // A DM whose person left or changed, a closed conversation.
    forget(id){
      rooms.delete(id); ids.delete(id)
      if(shown===id){ unplace(); shown=null }
      paint()
    },
    reset(){
      rooms.clear(); ids.clear(); unplace()
      shown=laid=attended=null; announced=0; clearTimeout(announceTimer)
      bar.hidden=true; live.textContent=''
    },
  }
}
