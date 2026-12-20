// After a live session drops: one card (design wave030-expanded §3 B.2) with
// the reason, the room and your unsent text, and two ways back: Rejoin muted
// (the default) or Browse only. A link that went quiet is retried by itself, a few times,
// back in voice, muted, unless you pick Browse only; everything else waits for
// you. Nothing is replayed: no key, no send, no mic, share, recording or AI.
//
// The tables are pure (the lane's logic check runs them in node). Causes come
// from main as one word (session.mjs dropCause / connectCause); a word that is
// not listed here stops. Why not the SDK's own reconnect: it keeps the same
// Client, and Session, its streams, refs and setup belong to one connection.
import {icon} from './icons.js'

export const MAX_TRIES=5
// beta15 blocks an address that connects too quickly (3329), and a try during
// the block extends it: tries start at least this far apart (seconds).
export const PACE=13
const BACKOFF=[15,20,30,45]
// {auto: try again by itself, wait: seconds before a try may start,
//  rejoin: the two buttons, ask: 'password'}; null = you left, no card.
export function afterDrop(cause){
  if(cause==='left') return null
  if(cause==='timeout') return {auto:true,wait:3,rejoin:true}
  // Ended by this side without a goodbye: the server holds the old session
  // for about 20 s and would answer 521.
  if(cause==='stalled') return {auto:true,wait:20,rejoin:true}
  return {auto:false,wait:0,rejoin:cause!=='ban'}
}
export function afterFailure({cause,wait=0},{auto,tries}){
  const stop=(seconds=PACE)=>({auto:false,wait:seconds,rejoin:true})
  if(cause==='banned') return {auto:false,wait:0,rejoin:false}
  if(cause==='password') return {auto:false,wait:0,rejoin:true,ask:'password'}
  if(cause==='flood') return stop(60)
  const named=cause==='closing'?20:cause==='limited'?Math.max(PACE,wait+1):0
  const again=cause==='network'?BACKOFF[Math.min(tries,BACKOFF.length)-1] ?? PACE:cause==='busy'?PACE:named
  // A long named wait is said, not sat out.
  if(!again || !auto || tries>=MAX_TRIES || again>60) return stop(again || PACE)
  return {auto:true,wait:again,rejoin:true}
}
const DROPPED={timeout:'The server stopped answering at',stalled:'Part of the connection never arrived, so it was closed at',
  stopped:'The server shut down or is restarting. Disconnected at',
  kick:'You were kicked from the server at',ban:'You were banned from this server at',
  unknown:'The connection ended without a reason at'}

const $=id=>document.getElementById(id)
function el(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && typeof v!=='string') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...kids.filter(k=>k!=null && k!==false))
  return node
}
const ic=name=>{ const svg=icon(name); svg.classList.add('ic'); return svg }
// [{text, name, dm}] -> the one line about unsent text. One message is
// quoted; a private one is hidden by Streamer Mode like any DM text.
function keptLine(unsent){
  const [d]=unsent
  if(unsent.length>1) return el('span',{},`Kept ${unsent.length} unsent messages: `,el('bdi',{text:unsent.map(u=>u.name).join(', ')}))
  const quote=el('bdi',{text:`“${d.text.trim().replace(/\s+/g,' ')}”`})
  if(d.dm) quote.setAttribute('data-sensitive','dm')
  return el('span',{},'Kept your unsent message',d.dm?[' to ',d.name].join(''):'',': ',quote)
}

// deps from app.js:
//   attempt(voice) -> null (connected) | {error, cause, wait}; voice() tells
//     whether Rejoin muted was picked, read again once connected
//   stop() ends the try in flight; forget() drops what main kept for this
//   show(record,at) / leave() the shell pane (ui/servers.js); ask(record) the
//     password card; say(text) a notice
export function createRecover({attempt,stop,forget,show,leave,ask,say}){
  const button=(id,text,cls='',name='')=>el('button',{type:'button',id,class:`oa-btn ${cls}`.trim()},name && ic(name),text)
  const title=el('h2',{id:'recoverTitle'}), mark=el('span',{class:'rc__ic'})
  const why=el('p',{id:'recoverWhy'}), next=el('p',{id:'recoverNext',role:'status'})
  const keptText=el('div',{class:'rc__kept',id:'recoverKept'})
  const fill=el('i'), bar=el('span',{class:'oa-load',id:'recoverBar','aria-hidden':'true'},fill)
  const muted=button('recoverMuted','Rejoin muted','oa-btn--primary','mute'), browse=button('recoverBrowse','Browse only')
  const close=button('recoverClose','Go Home','oa-btn--quiet'), halt=button('recoverStop','Stop trying','oa-btn--sm')
  // While tries run: they end in voice, muted (the default), or in Browse.
  // One button switches between the two and names the other choice.
  const also=button('recoverVoice','Browse only','oa-btn--sm')
  const idleActs=el('div',{class:'rc__act'},muted,browse,close), goingActs=el('div',{class:'rc__act'},halt,also)
  const card=el('div',{class:'rc',role:'group','aria-labelledby':'recoverTitle'},
    el('div',{class:'rc__hd'},mark,title),why,next,keptText,bar,idleActs,goingActs)
  const pane=el('div',{class:'sh-pane',id:'recoverPane',hidden:true},el('div',{class:'sh-col'},card))
  $('homeView').append(pane)

  // mode: 'idle' (waiting for you) | 'waiting' (a try is due) | 'trying'
  let drop=null, plan=null, mode='idle', tries=0, dueAt=0, waitFrom=0, timer=0, wantVoice=false, removed='', error='', lastTry=0, inflight=null, shownAt=0
  const left=()=>Math.max(0,Math.ceil((dueAt-Date.now())/1000))
  const room=()=>drop.room?el('b',{},el('bdi',{text:drop.room})):'the default channel'
  function paint(){
    if(!drop) return
    const name=drop.name, going=mode!=='idle', lost=drop.cause==='timeout' || drop.cause==='stalled'
    mark.replaceChildren(ic(going?'refresh-cw':'wifi-off'))
    const n=mode==='trying'?tries:tries+1
    const head=going?`Reconnecting to ${name}${plan.auto?` · try ${Math.min(n,MAX_TRIES)} of ${MAX_TRIES}`:''}`:`${lost?'Lost connection to':'Disconnected from'} ${name}`
    if(title.textContent!==head) title.textContent=head
    why.hidden=going
    if(!going){
      const said=error || (plan.gaveUp?`No answer after ${MAX_TRIES} tries.`:'') || removed
      why.replaceChildren(said || `${DROPPED[drop.cause] || DROPPED.unknown} ${drop.at}.`,...(drop.room?[' You were in ',room(),'.']:[]))
    }
    // Announced when it changes, never on every second of the wait.
    const key=going?`${mode==='trying'?tries:tries+1} ${wantVoice} ${plan.auto}`:''
    next.hidden=!going
    if(next.dataset.key!==key){
      next.dataset.key=key
      next.replaceChildren(...(going?['You’ll come back to ',room(),' ',el('b',{text:wantVoice?'in voice, muted':'with voice off'}),
        '. Streams, recording and AI agents stay off until you start them.']:[]))
    }
    keptText.hidden=!drop.unsent.length
    bar.hidden=goingActs.hidden=!going
    idleActs.hidden=going
    muted.hidden=browse.hidden=!plan.rejoin
    const other=wantVoice?'Browse only':'Rejoin muted'
    if(also.dataset.label!==other){ also.dataset.label=other; also.replaceChildren(...(wantVoice?[]:[ic('mute')]),other)
      also.title=wantVoice?'Come back with voice off instead':'Come back in voice, with your microphone muted' }
    progress()
  }
  // The wait before the next try; full while it runs.
  function progress(){
    const span=dueAt-waitFrom
    fill.style.width=`${mode==='trying' || span<=0?100:Math.round(Math.min(1,Math.max(0,(Date.now()-waitFrom)/span))*100)}%`
  }
  function tick(){
    if(mode!=='waiting') return
    if(left()<=0) return void run()
    progress()
  }
  function wait(){
    mode='waiting'; waitFrom=Date.now()
    clearInterval(timer); timer=setInterval(tick,500)
    paint()
  }
  function idle(){ mode='idle'; clearInterval(timer); timer=0; paint() }
  const focusIdle=()=>{ shownAt=Date.now(); (plan?.rejoin?muted:close).focus({preventScroll:true}) }
  async function run(){
    const mine=drop
    if(!mine || mode==='trying') return
    clearInterval(timer); mode='trying'; tries++; lastTry=Date.now(); error=''
    paint()
    // A stopped try may still be closing: one at a time.
    if(inflight) await inflight
    if(drop!==mine || mode!=='trying') return
    inflight=attempt(()=>wantVoice)
    const failed=await inflight
    inflight=null
    if(drop!==mine) return
    if(!failed) return end()
    // Stop trying while it ran: the card stays, nothing is due.
    if(mode!=='trying'){ dueAt=Math.max(dueAt,lastTry+PACE*1000); return paint() }
    const was=plan
    plan=afterFailure(failed,{auto:was.auto,tries})
    plan.gaveUp=was.auto && !plan.auto && tries>=MAX_TRIES
    dueAt=Math.max(Date.now()+plan.wait*1000,lastTry+PACE*1000)
    if(plan.ask){ const record=mine.record; end({kept:true}); return ask(record) }
    if(!plan.gaveUp && (failed.cause!=='network' || !plan.auto)) error=failed.error
    if(plan.auto) wait()
    else { idle(); focusIdle() }
  }
  // Your pick: the card's two ways back.
  function pick(voice){
    if(!drop || !plan.rejoin) return
    wantVoice=voice
    if(mode!=='idle') return paint()
    // A quiet link gets a new, equally short series; anything else one try.
    tries=0; plan={...plan,auto:!!afterDrop(drop.cause)?.auto,gaveUp:false}
    if(left()<=0) return void run()
    wait()
    halt.focus({preventScroll:true})
  }
  // The card takes focus when the link drops: an Enter or Space meant for the
  // message you were typing is not an answer.
  const stray=e=>e.detail===0 && Date.now()-shownAt<700
  browse.onclick=e=>{ if(!stray(e)) pick(false) }
  muted.onclick=e=>{ if(!stray(e)) pick(true) }
  also.onclick=()=>{ wantVoice=!wantVoice; paint() }
  halt.onclick=e=>{ if(stray(e)) return; const trying=mode==='trying'; idle(); if(trying) void stop(); focusIdle() }
  function end({kept=false}={}){
    const was=drop
    drop=plan=null; removed=error=''; wantVoice=false; mode='idle'
    clearInterval(timer); timer=0
    if(was && !kept) forget()
  }
  close.onclick=e=>{ if(stray(e)) return; const trying=mode==='trying'; end(); if(trying) void stop(); leave() }
  // Home, another server, an invite or the password card: the card is done.
  document.addEventListener('soundstage:shell',e=>{
    if(!drop || e.detail==='dropped' || e.detail==='connected') return
    const trying=mode==='trying'; end(); if(trying) void stop()
  })
  // A kick or ban in the server's words, sent just before the session ends.
  document.addEventListener('soundstage:removed',e=>{ removed=String(e.detail ?? ''); if(drop) paint() })

  return {
    // info: {record, name, cause, room, unsent: [{text,name,dm}], note, connectedAt}
    open(info){
      const first=afterDrop(info.cause), said=removed
      if(!first) return
      end({kept:true})
      removed=said
      const at=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
      drop={...info,at}; plan=first; tries=0; lastTry=info.connectedAt || 0
      // Back in voice, muted, by default (design §3 B.2): muted sends nothing,
      // and Browse would cut off what the squad says. land() falls back to
      // Browse, and says why, when the room can't be entered again.
      wantVoice=!!first.rejoin
      dueAt=Math.max(Date.now()+first.wait*1000,lastTry+PACE*1000)
      delete next.dataset.key
      if(info.unsent.length) keptText.replaceChildren(ic('message-square'),keptLine(info.unsent))
      show(info.record,at)
      shownAt=Date.now()
      if(first.auto){ wait(); halt.focus({preventScroll:true}) } else { idle(); focusIdle() }
      if(info.note) say(info.note)
    },
    // A click on that server's disc while the card shows is Browse.
    pick, get active(){return !!drop},
    // Unsent text whose room (or person) is gone: shown until you close it,
    // to copy; never put in another room's box.
    unsent(items){
      const box=el('dialog',{class:'oa sh-dlg',id:'recoverUnsent','aria-labelledby':'recoverUnsentTitle'})
      const done=button('recoverUnsentClose','Close','oa-btn--primary')
      done.onclick=()=>box.close()
      box.onclose=()=>box.remove()
      box.append(el('h2',{id:'recoverUnsentTitle',text:'Your unsent text'}),el('p',{class:'sh-cardlead',text:'Where it was going is not on this server any more. Copy what you still need.'}),
        ...items.map(d=>{
          const text=el('textarea',{readOnly:true,rows:3,'aria-label':`Unsent for ${d.name}`}); text.value=d.text
          return el('div',{class:'rcUnsent'},el('b',{},el('bdi',{text:d.name})),text)
        }),el('div',{class:'sh-actions'},done))
      document.body.append(box); box.showModal()
    },
  }
}
