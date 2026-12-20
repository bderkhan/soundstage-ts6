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
// unaffected), and one strip above the composer says "N new ·
// M mentions · Mention · Next unread · Back to live". Voice and watching are never touched here.
//
// Catch-up (Wave 030): Next unread and Next mention go through every waiting
// conversation, land on the exact message and remember where you started:
// the conversation, the message at the top of the view, and the caret in your
// draft. Back returns there; with nowhere to return to, it goes to the newest
// message (Back to live). Opening a conversation this way only shows it: it
// never joins voice and never moves you to another channel.
import {icon} from './icons.js'

const FOLLOW=90   // px from the newest message that still counts as following (as before)
const TAIL=24     // px from the newest message that counts as read to the bottom
const LINE=32     // room the New messages line takes above its row
const CONTEXT=56  // earlier conversation kept in view above the line
const KEPT=300    // messages app.js keeps per conversation
const FLASH=2400  // ms a message you jumped to stays framed

// current(): {room}; searching(): Find is open with a query or filters;
// changed(): row badges changed (the app repaints the sidebar). Catch-up:
// order(): the conversations that can be shown, in sidebar order; go(id, chat):
// show one (chat: with its chat column open); label(id): its name; quiet(id):
// notifications off or snoozed, so it comes last; say(text): a short notice.
export function createUnread({$,current,searching,changed,order=()=>[],go=()=>{},label=id=>id,quiet=()=>false,say=()=>{}}){
  const log=$('messages')
  // A jump with nothing being typed puts the keyboard on the log.
  if(!log.hasAttribute('tabindex')) log.tabIndex=-1
  const rooms=new Map()      // id -> {count, first (seq), mentions [seq], total, follow, top, at}
  const ids=new Set()        // conversations with unseen messages (sidebar)
  let seq=0, shown=null, laid=null, attended=null, announced=0, announceTimer=0
  // The New messages line: one at a time, inside the first unseen row.
  let line=null, owner=null
  const rec=id=>{
    let r=rooms.get(id)
    if(!r) rooms.set(id,r={count:0,first:0,mentions:[],total:0,follow:true,top:0,at:null})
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
  // Each button has a long and a short label (narrow side chat); the long
  // one stays the accessible name.
  function control(id,title,keys,chip){
    const b=document.createElement('button'), l=document.createElement('span'), s=document.createElement('span')
    b.type='button'; b.id=id; l.className='urL'; s.className='urS'; s.setAttribute('aria-hidden','true')
    b.append(l,s)
    if(chip){ const k=document.createElement('kbd'); k.className='oa-kbd'; k.textContent=chip; k.setAttribute('aria-hidden','true'); b.append(k) }
    if(keys) b.setAttribute('aria-keyshortcuts',keys)
    b.say=(text,brief=text,tip=title)=>{
      if(l.textContent!==text) l.textContent=text
      if(s.textContent!==brief) s.textContent=brief
      if(b.title!==tip){ b.title=tip; b.setAttribute('aria-label',tip.replace(/ \(.*\)$/,'')) }
    }
    return b
  }
  const latest=control('unreadLatest','','End','End'), mentionBtn=control('unreadMention','','Alt+Shift+M')
  const nextBtn=control('unreadNext','','Alt+Shift+ArrowDown','Alt Shift ↓'), backBtn=control('unreadBack','','Alt+Shift+ArrowUp')
  nextBtn.say('Next unread','Next','Next unread conversation (Alt+Shift+Down)')
  mentionBtn.say('Mention','','Next mention (Alt+Shift+M)'); mentionBtn.prepend(icon('at-sign'))
  bar.append(count,mentionBtn,nextBtn,backBtn,latest)
  log.after(bar)
  const live=document.createElement('div')
  live.className='srOnly'; live.id='unreadLive'
  live.setAttribute('role','status'); live.setAttribute('aria-live','polite')
  bar.after(live)

  nextBtn.onclick=()=>next()
  mentionBtn.onclick=()=>nextMention()
  backBtn.onclick=()=>back()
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
    const words=lost?'New messages · Earlier messages aren’t on this device':'New messages'
    line.setAttribute('aria-label',words)
    const text=document.createElement('span')
    text.textContent=words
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
    else if(!toAnchor(r.at)) log.scrollTop=Math.min(r.top,log.scrollHeight)
  }
  function remember(id){
    if(!id || shown!==id || !laidOut()) return
    const r=rec(id)
    r.follow=gap()<FOLLOW; r.top=log.scrollTop
    r.at=null
  }
  // The message at the top of the view and how far it is scrolled: holds
  // while other rows arrive, roll off or change height, a pixel offset does not.
  function anchor(){
    const edge=log.getBoundingClientRect().top
    for(const n of log.children) if(n.seq!=null){
      const b=n.getBoundingClientRect()
      if(b.bottom>edge+1) return {seq:n.seq,dy:b.top-edge}
    }
    return null
  }
  function rowOf(seq){
    for(const n of log.children) if(n.seq!=null && n.seq>=seq) return n
    return null
  }
  function toAnchor(at){
    const node=at && rowOf(at.seq)
    if(!node) return false
    log.scrollTop+=node.getBoundingClientRect().top-log.getBoundingClientRect().top-(node.seq===at.seq?at.dy:0)
    return true
  }

  function read(id){
    const r=rooms.get(id)
    if(!r?.count) return
    r.count=0; r.mentions=[]; ids.delete(id)
    if(passed===id) passed=null
    changed()
    paint()
  }

  // ---- catch-up
  // origin: where you were before the first jump, until you go back or open
  // a conversation yourself. jumping: the app is showing one for us.
  // passed: a jump went past unread messages to one further down;
  // they stay unread until you see them, scroll yourself, answer or pick Latest.
  let passed=null
  let origin=null, jumping=false, away=false, flashed=null, flashTimer=0
  const waiting=()=>order().filter(id=>ids.has(id))
  const others=()=>waiting().filter(id=>id!==room())
  function keepPlace(){
    const id=room(), text=$('text')
    if(!id || origin) return
    const open=laidOut() && shown===id, r=rec(id)
    origin={room:id,open,follow:open?gap()<FOLLOW:r.follow,at:open?anchor():r.at,
      caret:document.activeElement===text?[text.selectionStart,text.selectionEnd]:null}
  }
  // Typing goes on where it was; otherwise the keyboard scrolls the log.
  function focusAfter(typing,caret){
    const text=$('text')
    if(typing && !text.disabled){
      text.focus({preventScroll:true})
      if(caret) text.setSelectionRange(...caret)
    }else log.focus({preventScroll:true})
  }
  function flash(node){
    clearTimeout(flashTimer)
    flashed?.classList.remove('urHit')
    flashed=node; node.classList.add('urHit')
    flashTimer=setTimeout(()=>{ node.classList.remove('urHit'); flashed=null },FLASH)
  }
  // Show a conversation at one message (seq), or at its first unread one.
  function visit(id,seq=0){
    if(!order().includes(id)) return false
    const typing=document.activeElement===$('text'), n=rec(id).count
    keepPlace()
    if(id!==room() || !laidOut()){
      jumping=true
      try { go(id,true) } finally { jumping=false }
    }
    if(room()!==id || shown!==id || !laidOut()){ if(origin?.room===room()) origin=null; check(); return false }
    // The message itself, or the oldest one still here when it rolled off.
    const node=seq ? rowOf(seq) : place(id)
    if(node){
      const top=node.getBoundingClientRect().top-log.getBoundingClientRect().top
      log.scrollTop+=top-Math.min(LINE+CONTEXT,Math.round(log.clientHeight/3))
      flash(node)
    }else tail(id)
    const r=rec(id)
    r.mentions=r.mentions.filter(s=>s!==node?.seq && s!==seq)
    remember(id)
    passed=r.count && node && r.first<node.seq && !inView(place(id)) ? id : null
    focusAfter(typing)
    live.textContent=label(id)+(n?`, ${n} unread`:'')
    check()
    return true
  }
  const inView=node=>{
    if(!node || !laidOut()) return false
    const a=node.getBoundingClientRect(), b=log.getBoundingClientRect()
    return a.top>=b.top-1 && a.top<b.bottom-20
  }
  // Next unread: this conversation's first unread message when it is out of
  // view, then the next ones down the sidebar, snoozed and off ones last.
  function next(){
    const here=room(), list=waiting()
    if(!list.length){ say('No unread messages.'); return false }
    if(list.includes(here) && !inView(place(here))) return visit(here)
    const all=order(), from=all.indexOf(here), turn=id=>(all.indexOf(id)-from+all.length)%all.length || all.length
    const [id]=list.filter(w=>w!==here).sort((a,b)=>quiet(a)-quiet(b) || turn(a)-turn(b))
    if(!id){ say('No other unread messages.'); return false }
    return visit(id)
  }
  // Next mention: the oldest one you have not been to, wherever it is.
  function nextMention(){
    let best=null
    for(const id of waiting()) for(const seq of rec(id).mentions) if(!best || seq<best.seq) best={id,seq}
    if(!best){ say('No unread mentions.'); return false }
    return visit(best.id,best.seq)
  }
  // Back to where you were before the first jump; with no jump, back to live.
  function back(){
    const to=origin, here=room(), typing=document.activeElement===$('text')
    origin=null
    if(to && order().includes(to.room)){
      if(to.room!==here){
        rec(to.room).follow=to.follow; rec(to.room).at=to.at
        jumping=true
        try { go(to.room,to.open) } finally { jumping=false }
      }else if(to.follow) tail(here)
      else if(toAnchor(to.at)) remember(here)
      focusAfter(typing || !!to.caret,to.caret)
      live.textContent=`Back in ${label(to.room)}`
    }else if(here && laidOut()){
      tail(here); read(here)
      focusAfter(typing)
    }
    check()
    return true
  }
  addEventListener('keydown',e=>{
    if(e.code==='End' && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !bar.hidden && !latest.hidden && laidOut()
      && !document.querySelector('dialog[open]') && !e.target.closest?.('input,textarea,select,[contenteditable],[role=menu],[role=tree],[role=tablist],#editor')){
      e.preventDefault(); latest.click(); return
    }
    if(!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat || e.isComposing) return
    const run={ArrowDown:next,ArrowUp:back,KeyM:nextMention}[e.code]
    if(!run || !room() || document.querySelector('dialog[open]') || e.target.closest?.('#editor,[role=menu]')) return
    e.preventDefault(); e.stopPropagation()
    run()
  },true)

  // Where this session's copy ends: the intro no longer marks the start of the
  // conversation, so it says that instead.
  function ends(id){
    const p=log.querySelector(':scope>.threadIntro p')
    if(p && !p.urEnd && rec(id).total>KEPT){ p.urEnd=true; p.textContent='Earlier messages aren’t on this device.' }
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
      if(r.count && gap()<TAIL && passed!==id) read(id)
    }
    attended=a?id:null
    paint()
  }

  function paint(){
    const id=room(), n=(id && rooms.get(id)?.count) || 0, here=!!id && shown===id
    // Scrolled back more than a screen, until you are near the newest again.
    if(!here || !laidOut() || searching() || gap()<FOLLOW) away=false
    else if(gap()>log.clientHeight) away=true
    const show=here && (!!n || !!origin || away)
    const was=!bar.hidden
    if(bar.hidden===show){
      // Opening the strip shrinks the log: a reader at the newest message stays there.
      const pin=!!id && laidOut() && gap()<FOLLOW && rec(id).follow
      bar.hidden=!show
      if(pin) log.scrollTop=log.scrollHeight
    }
    if(show){
      const more=others().length
      const named=rec(id).mentions.length
      const words=n ? named ? `${n} new · ${named} mention${named===1?'':'s'}` : `${n} new` : !origin || away ? 'Reading earlier messages' : more ? 'Caught up here' : 'All caught up'
      if(long.textContent!==words){ long.textContent=words; short.textContent=n ? `${n>99?'99+':n} new` : !origin ? 'Earlier' : 'Caught up' }
      bar.classList.toggle('catching',!!origin)
      // Next unread starts with this conversation's first one when it is out of view.
      nextBtn.hidden=!more && (!n || inView(place(id)))
      mentionBtn.hidden=!waiting().some(w=>rec(w).mentions.length)
      bar.classList.toggle('many',bar.querySelectorAll('button:not([hidden])').length>2)
      // Only after a jump from another conversation (design §3 B.6); within one, Back to live covers it.
      backBtn.hidden=!origin || origin.room===id
      if(origin){
        const same=origin.room===id, name=label(origin.room)
        if(!same) backBtn.say(`Back to ${name}`,'Back',`Back to ${name}, where you were (Alt+Shift+Up)`)
      }
      // At the newest message already (caught up): nothing to jump to.
      latest.hidden=!n && !away
      latest.say('Back to live','Live',n?'Back to the newest message and mark this conversation read (End)':'Back to the newest message (End)')
    }
    // Announce the count only (never message text), politely and not per message.
    if(n && show && n!==announced && laidOut()){
      clearTimeout(announceTimer)
      announceTimer=setTimeout(()=>{
        const now=(room() && rooms.get(room())?.count) || 0
        if(now && !bar.hidden){ announced=now; live.textContent=long.textContent }
      },was?1500:400)
    }
    if(!n || !show){ announced=0; clearTimeout(announceTimer) }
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
  // Scrolling yourself (not a resize or the strip opening) ends a jump's keep-unread.
  const moved=()=>{ passed=null }
  log.addEventListener('wheel',moved,{passive:true})
  log.addEventListener('pointerdown',e=>{ if(e.target===log) moved() })
  log.addEventListener('keydown',e=>{ if(/^(Arrow(Up|Down)|Page(Up|Down)|Home|End|Space)$/.test(e.code) && !e.altKey) moved() })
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
    // In front of you and following: an arriving message is being read.
    reading:id=>id===room() && attending() && gap()<FOLLOW,
    mentions:id=>rooms.get(id)?.mentions.length || 0,
    visit, next, nextMention, back,
    get caughtUp(){ return !waiting().length },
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
      r.total++
      if(shown===id) ends(id)
      if(m.own){
        if(id===passed) passed=null
        if(id===room() && shown===id && laidOut()) r.follow=gap()<FOLLOW
        return check()
      }
      if(id===room() && attending() && gap()<TAIL){ r.follow=true; return check() }
      if(!r.count) r.first=m.seq
      r.count++; ids.add(id)
      if(m.mention) r.mentions.push(m.seq)
      if(id===room()) place(id)
      paint()
    },
    // app.js showMessages(): the log now holds this room's messages.
    rendered(id){
      unplace()
      // You opened another conversation yourself: there is no way back to offer.
      if(!jumping && id!==shown) origin=null
      passed=null
      shown=id; laid=null; away=false
      if(id){ ends(id); place(id) }
    },
    save(id){
      if(!id || shown!==id || !laidOut()) return
      remember(id)
      rec(id).at=anchor()
    },
    restore(id){ restore(id); check() },
    check,
    // A DM whose person left or changed, a closed conversation.
    forget(id){
      rooms.delete(id); ids.delete(id)
      if(origin?.room===id) origin=null
      if(shown===id){ unplace(); shown=null }
      paint()
    },
    reset(){
      rooms.clear(); ids.clear(); unplace()
      shown=laid=attended=origin=passed=null; away=false; announced=0; clearTimeout(announceTimer); clearTimeout(flashTimer)
      bar.hidden=true; live.textContent=''
    },
  }
}
