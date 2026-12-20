// Moderated voice (Wave 029, TS6 audit item 3): Listen only + Request to
// speak / Cancel request. Server truth only: whether you can speak is your
// talker flag or your talk power against the room's needed talk power, as
// the server last reported them, and a request is pending only while the
// server lists it (client_talk_request). No local queue: the server clears a
// request on grant, move, kick, departure or when the room stops needing
// talk power (beta15, lane talk probes). Mute, hardware and Browse are a
// separate question; the explanation shows while you are in voice. Hosts
// grant with the member menu's existing Give talk power (ui/moderation.js).
const $=id=>document.getElementById(id)
const MAX=50 // client_talk_request_msg: 50 characters on beta15 (51 → 1541)
function el(tag,cls='',text=''){ const n=document.createElement(tag); if(cls) n.className=cls; if(text) n.textContent=text; return n }
// Lucide icons (ISC) as ONE path each, like ui/icons.js.
const PATHS={
  hand:'M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15',
  ear:'M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4'}
function svg(name){
  const ns='http://www.w3.org/2000/svg', node=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  node.setAttribute('viewBox','0 0 24 24'); node.setAttribute('aria-hidden','true'); node.setAttribute('class','icon')
  path.setAttribute('d',PATHS[name]); node.append(path); return node
}
// 'open' (room needs no talk power) | 'talker' | 'enough' | 'unknown' | 'listen'
export function speakState(me,ch){
  const needed=Number(ch?.neededTalkPower) || 0
  if(!me || !ch || !(needed>0)) return 'open'
  if(me.isTalker) return 'talker'
  if(!Number.isFinite(me.talkPower)) return 'unknown'
  return me.talkPower>=needed ? 'enough' : 'listen'
}
export function createTalkRequest({api,warn,state,inVoice,avatar,grant}){
  const line=el('section','tq'); line.id='talkLine'; line.hidden=true
  line.setAttribute('role','group'); line.setAttribute('aria-live','polite')
  const head=el('div','tqHead'), mark=el('span','tqMark'), title=el('b','tqTitle')
  head.append(mark,title)
  const why=el('p','tqWhy')
  const form=el('form','tqAsk'); form.hidden=true; form.noValidate=true
  const reason=el('input','tqReason'); reason.id='talkReason'; reason.type='text'; reason.maxLength=MAX; reason.autocomplete='off'
  reason.placeholder='Reason (optional)'; reason.setAttribute('aria-label',`Reason for your request, optional, up to ${MAX} characters`)
  const send=el('button','oa-btn oa-btn--sm oa-btn--primary','Send request'); send.type='submit'; send.id='talkSend'
  const back=el('button','oa-btn oa-btn--sm oa-btn--quiet','Cancel'); back.type='button'; back.id='talkBack'
  const formActs=el('div','tqActs'); formActs.append(send,back)
  form.append(reason,formActs)
  const ask=el('button','oa-btn oa-btn--sm','Request to speak'); ask.type='button'; ask.id='talkAsk'
  const cancel=el('button','oa-btn oa-btn--sm','Cancel request'); cancel.type='button'; cancel.id='talkCancel'
  const acts=el('div','tqActs'); acts.append(ask,cancel)
  line.append(head,why,form,acts)
  $('voicePanel')?.after(line)
  // Compact window (channels folded into a drawer, design RC1 #3): the same
  // state as a header chip beside the tally; it opens the drawer on the
  // request control, so Listen only / Request sent is never out of sight.
  const chip=el('button','oa-btn oa-btn--sm tqChip'); chip.type='button'; chip.id='talkChip'; chip.hidden=true
  const chipText=el('span')
  chip.append(svg('ear'),chipText)
  $('tally')?.after(chip)
  chip.onclick=()=>{
    const toggle=$('toggleChannels')
    if(toggle && toggle.getAttribute('aria-expanded')!=='true') toggle.click()
    requestAnimationFrame(()=>(!ask.hidden?ask:!cancel.hidden?cancel:line).focus?.())
  }
  // listenNow: in voice where the server says you can't speak (no ring).
  let listenNow=false
  // composing: the room the reason form was opened for (closed on any move).
  let composing=null, sending=false, want=null, sentAt=0, autoKey='', prev=null
  const me=s=>s?.people.find(p=>p.id===s.self)
  const room=s=>s?.channels.find(c=>c.id===s.channel)
  function open(){
    const s=state(); if(!s) return
    composing=s.channel; update(); reason.value=''; reason.focus()
  }
  function close(focus){ composing=null; update(); if(focus) (ask.hidden?cancel:ask).focus() }
  async function request(on,message=''){
    const s=state(); if(!s || sending) return false
    sending=true; want=on; sentAt=Date.now(); update()
    const error=await api.request('talkRequest',on?{on,message,channel:s.channel}:{on})
    if(error){ sending=false; update(); warn(error); return false }
    // Pending until the next roster shows the server's answer (or 4 s).
    setTimeout(()=>{ if(sending && Date.now()-sentAt>=3900){ sending=false; update() } },4000)
    return true
  }
  ask.onclick=()=>open()
  back.onclick=()=>close(true)
  form.onsubmit=async e=>{
    e.preventDefault()
    const text=reason.value.trim()
    if([...text].length>MAX) return warn(`Keep the reason to ${MAX} characters.`)
    if(await request(true,text)){ composing=null; update(); cancel.focus() }
  }
  reason.onkeydown=e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); close(true) } }
  cancel.onclick=()=>void request(false).then(ok=>{ if(ok) ask.focus() })
  function micTitle(listen,pending,name){
    for(const id of ['mic','callMic']){
      const b=$(id); if(!b) continue
      const base=b.title.split(' · Listen only')[0]
      const want=listen?`${base} · Listen only: others in ${name} can’t hear you${pending?' (request sent)':''}`:base
      if(b.title!==want){ b.title=want; b.setAttribute('aria-label',want) }
    }
  }
  // After every roster and every voice/mute change (ui/app.js controls()).
  function update(){
    const s=state(), v=!!s && inVoice(), p=me(s), ch=room(s), st=speakState(p,ch), pending=!!p?.talkRequest
    // Grant / revoke in the same room: say it once, in words.
    if(prev && s && v && prev.channel===s.channel && prev.voice){
      if(prev.st==='listen' && (st==='talker' || st==='enough')) warn(`You can speak in ${ch?.name || 'this room'} now.`)
      else if((prev.st==='talker' || prev.st==='enough') && st==='listen') warn(`You’re listen only in ${ch?.name || 'this room'} again.`)
    }
    prev=s ? {channel:s.channel,st,voice:v} : null
    if(sending && (pending===want || Date.now()-sentAt>4000)) sending=false
    // A request that no longer means anything (you left voice, or can speak
    // already): withdraw it once. Move/kick/grant are cleared by the server.
    const stale=pending && (!v || st==='enough' || st==='open')
    const key=stale ? `${s.channel}:${p.id}` : ''
    if(stale && autoKey!==key && !sending){ autoKey=key; void api.request('talkRequest',{on:false}) }
    if(!pending) autoKey=''
    if(composing!==null && (!s || composing!==s.channel || !v || st!=='listen' || pending)) composing=null
    const show=v && (st==='listen' || pending)
    line.hidden=chip.hidden=!show
    listenNow=v && st==='listen'
    micTitle(listenNow,pending,ch?.name || 'this room')
    if(!show) return
    const name=ch?.name || 'this room'
    line.dataset.state=chip.dataset.state=pending?'pending':composing!==null?'ask':'listen'
    mark.replaceChildren(svg(pending?'hand':'ear'))
    title.textContent=pending?'Request sent':'Listen only'
    chip.firstChild.replaceWith(svg(pending?'hand':'ear'))
    chipText.textContent=title.textContent
    chip.title=pending?`Request sent. Waiting for a host in ${name}. Open to cancel.`:`Listen only: others in ${name} can’t hear you. Open to request to speak.`
    chip.setAttribute('aria-label',chip.title)
    const msg=p.talkRequestMsg
    why.textContent=pending ? `Waiting for a host in ${name} to let you speak.`+(msg?` Your reason: “${msg}”`:'')
      : `Only people with talk power can speak in ${name}. Others can’t hear you.`
    line.setAttribute('aria-label',title.textContent)
    form.hidden=composing===null
    ask.hidden=pending || composing!==null
    cancel.hidden=!pending
    ask.disabled=cancel.disabled=send.disabled=sending
    send.textContent=sending?'Sending…':'Send request'
  }
  // A requesting member's row (tree and People): a hand badge, the reason on hover.
  function markPerson(node,p){
    if(!p?.talkRequest) return
    const words='Asking to speak'+(p.talkRequestMsg?`: “${p.talkRequestMsg}”`:'')
    const b=el('span','badge tqBadge'); b.title=words; b.append(svg('hand'))
    const box=node.querySelector(':scope>.presence')
    if(box) box.append(b)
    else {
      const wrap=el('span','presence'); wrap.append(b)
      const name=[...node.children].find(c=>(c.tagName==='SPAN' || c.tagName==='B') && !c.classList.contains('avatar'))
      if(name) name.after(wrap); else node.append(wrap)
    }
    if(node.title) node.title+=' · '+words
    const label=node.getAttribute('aria-label')
    if(label) node.setAttribute('aria-label',label+', '+words)
  }
  // ---- People: Everyone | Requests (design wave030-expanded §3 B.13). The
  // server keeps no order of requests, so they are sorted by name and the list
  // says so. Offered while the room you are in needs talk power or someone is
  // asking. Grant is the member menu's Give talk power; the server decides.
  let only=false, painted=''
  const bar=el('div','tqFilter'), seg=el('div','oa-seg'), asks=el('div','tqList'), hint=el('p','oa-hint tqHint')
  bar.id='talkFilter'; bar.hidden=true; seg.setAttribute('role','radiogroup'); seg.setAttribute('aria-label','Show')
  asks.id='talkRequests'; asks.hidden=hint.hidden=true
  const tabs=[['talkEveryone',false],['talkOnly',true]].map(([id,on])=>{
    const b=el('button'); b.type='button'; b.id=id; b.setAttribute('role','radio')
    b.onclick=()=>{ only=on; people() }
    b.onkeydown=e=>{ if(!/^Arrow/.test(e.key)) return; e.preventDefault(); only=!only; people(); tabs[+only].focus() }
    return b
  })
  seg.append(...tabs); bar.append(seg); $('people')?.before(bar,asks,hint)
  // After #people was rebuilt (ui/app.js render()).
  function people(){
    const s=state(), list=$('people')
    const asking=s?s.people.filter(p=>p.talkRequest && !p.isTalker).sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id):[]
    if(!s || (!asking.length && !(Number(room(s)?.neededTalkPower)>0))) only=false
    bar.hidden=!s || (!asking.length && !(Number(room(s)?.neededTalkPower)>0))
    const words=[`Everyone ${s?.people.length ?? 0}`,`Requests ${asking.length}`]
    for(const [n,b] of tabs.entries()){
      if(b.textContent!==words[n]) b.textContent=words[n]
      b.setAttribute('aria-checked',String(only===!!n)); b.tabIndex=only===!!n?0:-1
    }
    list?.classList.toggle('tqOnly',only)
    asks.hidden=hint.hidden=!only
    if(!only){ asks.replaceChildren(); painted=''; return }
    const line=asking.length?'Sorted by name. TeamSpeak doesn’t say who asked first, so Soundstage doesn’t pretend to.':'No one is asking to speak.'
    if(hint.textContent!==line) hint.textContent=line
    const where=p=>p.channel===s.channel?'':s.channels.find(c=>c.id===p.channel)?.name ?? ''
    // Rebuilt only when it changed, so a Grant under the pointer stays put.
    const key=JSON.stringify(asking.map(p=>[p.id,p.ref,p.name,p.talkRequestMsg,where(p)]))
    if(key===painted) return
    painted=key
    asks.replaceChildren(...asking.map(p=>{
      const row=el('div','oa-peer tqRow'), lbl=el('span','lbl'), name=document.createElement('bdi'), tail=el('span','tail')
      name.textContent=p.name; lbl.append(name)
      if(p.talkRequestMsg) lbl.append(` · “${p.talkRequestMsg}”`)
      if(where(p)) lbl.append(el('small','',`#${where(p)}`))
      lbl.title=lbl.textContent
      if(avatar) row.append(avatar(p.name,p))
      row.append(lbl)
      if(p.id!==s.self && grant){
        const b=el('button','oa-btn oa-btn--sm','Grant'); b.type='button'; b.setAttribute('aria-label',`Grant: let ${p.name} speak`)
        b.onclick=async()=>{ b.disabled=true; try { await grant(p) } finally { b.disabled=false } }
        tail.append(b); row.append(tail)
      }
      return row
    }))
  }
  new MutationObserver(()=>{ if(!document.querySelector('main').dataset.live) people() }).observe(document.querySelector('main'),{attributes:true,attributeFilter:['data-live']})
  // listening(): the room can't hear you right now (server truth), so your
  // own speaking ring stays off; the MIC tally still shows real input.
  return {update,mark:markPerson,people,listening:()=>listenNow}
}
