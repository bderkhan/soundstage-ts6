import {icon,glyph} from './icons.js'
import {registerDecorator} from './rich-message.js'
import {displayName} from './user-notes.js'
// The message box (Wave 030): what a message may weigh, what became of it,
// @ name completion, and a pasted picture on its way to the channel's Files.
// Everything here lives in memory and is gone on disconnect.

const NEAR=800, MAX_KEPT=50, ROWS=50
const encoder=new TextEncoder()
// How many bytes over the limit a message is (0 or less: it fits), the same
// for a channel, a private message and a server broadcast. 8192 UTF-8 bytes,
// and 9100 as sent, where these characters take two: beta15 never answers a
// longer line. session.mjs chatOver has the same numbers and checks again.
export function overBy(text){
  const bytes=encoder.encode(text).length, twice=text.match(/[\\/ |\x07\b\f\n\r\t\v]/g)?.length ?? 0
  return Math.max(bytes-8192,bytes+twice-9100)
}
const count=n=>n.toLocaleString('en-US')
const plural=(n,one)=>`${count(n)} ${one}${n===1?'':'s'}`
function el(tag,cls='',text=''){ const n=document.createElement(tag); if(cls) n.className=cls; if(text) n.textContent=text; return n }
function button(cls,text,run){ const b=el('button',cls,text); b.type='button'; b.onclick=run; return b }
// One line for a label: no controls, no bidi overrides from a nickname.
const oneLine=s=>String(s ?? '').replace(/[\p{Cc}\p{Bidi_Control}]+/gu,' ').trim()
const sizeText=n=>n>=1e6?`${(n/1e6).toFixed(1)} MB`:`${Math.max(1,Math.round(n/1e3))} KB`
const fold=s=>String(s).normalize('NFKC').toLocaleLowerCase()

// ---- @ completion, pure parts
// The @ being typed at the caret: {at, query}, or null. The @ starts a word
// (so mail addresses are left alone) and stays on one line; a nickname has at
// most 30 characters and may hold spaces.
export function atQuery(value,caret){
  const from=Math.max(0,caret-61), at=value.lastIndexOf('@',caret-1)
  if(at<from || at<0) return null
  if(at>0 && /[\p{L}\p{N}_@./]/u.test(value[at-1])) return null
  const query=value.slice(at+1,caret)
  return /^\s|[\n\r@]/.test(query) || [...query].length>30 ? null : {at,query}
}
// People for a query: names that start with it, then a later word that does,
// each with your own channel first. Local nicknames match too. After a space
// only a name that really continues that way still counts.
export function atMatches(people,query,{self,channel,alias=p=>p.name}={}){
  const q=fold(query), out=[]
  // A whole name and a space: that name is finished, even if a longer one exists.
  if(/\s$/.test(q) && people.some(p=>fold(p.name)===q.trimEnd())) return out
  for(const p of people){
    if(p.id===self || !p.name) continue
    const names=[...new Set([p.name,alias(p)])].map(fold)
    const rank=!q ? 0 : names.some(n=>n.startsWith(q)) ? 0 : !/\s/.test(q) && names.some(n=>n.split(/[\s_.\-|()[\]]+/u).some(w=>w.startsWith(q))) ? 1 : -1
    if(rank>=0) out.push({p,rank:rank*2+(p.channel===channel?0:1)})
  }
  return out.sort((a,b)=>a.rank-b.rank || a.p.name.localeCompare(b.p.name,undefined,{sensitivity:'base'})).slice(0,ROWS).map(x=>x.p)
}

// current(): {state, room, selection}. Hooks into the app: pause(reason),
// denied(text) (the broadcast notice with its way out), sent(room),
// open(person) (that person's conversation), media() (the Files column).
export function createComposer({api,$,warn,current,pause,denied,sent,open,media}){
  const box=$('text'), form=$('composer')
  let gen=0
  const say=el('div','srOnly'); say.setAttribute('role','status'); document.body.append(say)
  const person=room=>room?.startsWith('dm:') ? current().state?.people.find(p=>'dm:'+p.id===room) : undefined
  const channelName=id=>current().state?.channels.find(c=>c.id===id)?.name || 'channel'

  // ---- byte budget: shown from 800 bytes before the limit
  const meter=el('div','cmpMeter'); meter.id='composeMeter'; meter.hidden=true
  const meterText=el('span'); meter.append(icon('circle-alert'),meterText)
  $('typing').after(meter)
  let over=false
  function update(){
    const left=0-overBy(box.value), was=over
    over=left<0
    meter.hidden=left>NEAR
    meter.classList.toggle('over',over)
    if(!meter.hidden){
      meterText.textContent=over?`${plural(-left,'byte')} too long. Shorten it to send.`:`${plural(left,'byte')} left`
      meter.title='TeamSpeak counts bytes: emoji, accents and non-Latin letters take 2 to 4 each. In a long message, spaces, slashes and line breaks take 2.'
    }
    if(over) $('send').setAttribute('aria-disabled','true'); else $('send').removeAttribute('aria-disabled')
    if(over) box.setAttribute('aria-invalid','true'); else box.removeAttribute('aria-invalid')
    if(over && !was) say.textContent=meterText.textContent
  }
  box.addEventListener('input',()=>{ update(); at.look() })

  // ---- sending
  // Where a message goes, kept with a failed copy: the person by UID, so a
  // retry can find them again on a new roster entry.
  function destination(){
    const {state,room}=current()
    if(room===state.channel) return {key:room,kind:'channel',name:channelName(room)}
    if(room==='server') return {key:room,kind:'server',name:state.server}
    const p=person(room)
    return p?.ref ? {key:room,kind:'dm',name:p.name,uid:p.uid,ref:p.ref} : null
  }
  const label=to=>to.kind==='channel'?'#'+oneLine(to.name):to.kind==='server'?'everyone on the server':oneLine(displayName({uid:to.uid,name:to.name}))
  const deliver=async(to,text)=>{
    const mine=gen
    let r
    try { r=await api.request('chat',{text,room:to.key,ref:to.ref}) } catch { r={error:'Soundstage lost track of this message.',delivery:'unknown',code:'ipc'} }
    if(mine!==gen) return {stale:true}
    if(typeof r==='string') r={error:r,delivery:'unsent'}
    // No answer, yet the server already showed it to us: it arrived.
    if(r?.delivery==='unknown' && echoes.some(e=>e.room===to.key && e.text===text && e.at>performance.now()-60000)) return {}
    return r ?? {}
  }
  async function send(){
    const {state,room}=current(), text=box.value
    if(!text.trim() || !room || !state || box.disabled) return
    if(overBy(text)>0){ update(); warn(`This message is ${plural(overBy(text),'byte')} too long. Shorten it to send.`); return }
    const to=destination()
    if(!to) return pause('Recipient unavailable.')
    box.value=''; at.close(); update()
    const r=await deliver(to,text)
    if(r.stale) return
    if(!r.error) return sent(to.key)
    // A refused broadcast keeps its own notice (Switch to #channel) while the
    // text can go back where it was; anything typed since is never touched.
    if(to.kind==='server' && r.code===2568 && current().room==='server' && !box.value){ box.value=text; update(); return denied(text) }
    keep(to,text,r)
    if(current().room!==to.key) warn(`Your message to ${label(to)} ${r.delivery==='unknown'?'may not have been delivered':'was not sent'}. ${r.error}`)
  }

  // ---- messages that were not (or may not have been) delivered
  const kept=[]          // {to, text, error, unknown, until, busy, node}
  const echoes=[]        // your own recent messages as the server showed them
  const tray=el('section','cmpTray'); tray.id='notSent'; tray.hidden=true
  tray.setAttribute('aria-label','Messages not sent')
  $('broadcastDenied').before(tray)
  function keep(to,text,r){
    const item={to,text,error:r.error,unknown:r.delivery==='unknown',draft:!!r.draft,offline:r.delivery==='unsent',until:r.waitMs?performance.now()+r.waitMs+250:0,busy:false}
    kept.push(item)
    if(kept.length>MAX_KEPT) kept.shift()
    say.textContent=`${title(item)}. ${item.error}`
    paint()
    return item
  }
  function forget(item,{focus=false}={}){
    const i=kept.indexOf(item)
    if(i<0) return
    kept.splice(i,1); clearTimeout(item.timer); paint()
    if(focus && !box.disabled) box.focus()
  }
  // The live destination, or null: the same roster entry, else the one person
  // now here with that identity. Never by number or nickname alone.
  function live(to){
    const {state}=current()
    if(!state) return null
    if(to.kind==='server') return to
    if(to.kind==='channel') return to.key===state.channel ? to : null
    const people=state.people.filter(p=>p.uid && p.uid===to.uid && p.id!==state.self)
    const p=people.find(q=>q.ref===to.ref) ?? (people.length===1 ? people[0] : null)
    return p?.ref ? {key:'dm:'+p.id,kind:'dm',name:p.name,uid:p.uid,ref:p.ref,person:p} : null
  }
  // Shown in its own conversation; everywhere once that one can't be opened
  // (you moved, they left or came back as a new entry) or none is open, so
  // the text is never out of reach.
  const here=item=>{ const to=live(item.to), {room}=current(); return !room || !to || to.key===room || to.ref!==item.to.ref }
  const title=item=>item.unknown?`May not have reached ${label(item.to)}`:item.draft?`Unsent draft to ${label(item.to)}`:`Not sent to ${label(item.to)}`
  async function retry(item){
    const to=live(item.to)
    if(!to || item.busy || item.unknown || performance.now()<item.until) return
    item.busy=true; paint()
    const r=await deliver(to,item.text)
    if(r.stale) return
    item.busy=false
    if(!r.error){
      say.textContent=`Sent to ${label(to)}`
      const moved=to.person && to.key!==item.to.key
      forget(item,{focus:true})
      if(moved) open(to.person)
      return sent(to.key)
    }
    Object.assign(item,{to:{...to,person:undefined},error:r.error,unknown:r.delivery==='unknown',draft:false,offline:r.delivery==='unsent',until:r.waitMs?performance.now()+r.waitMs+250:0})
    say.textContent=`${title(item)}. ${item.error}`
    paint()
  }
  function copy(text,b,back){
    let done=false
    const put=e=>{ e.clipboardData.setData('text/plain',text); e.preventDefault(); e.stopImmediatePropagation(); done=true }
    document.addEventListener('copy',put,true)
    try { document.execCommand('copy') } catch { /* told below */ }
    document.removeEventListener('copy',put,true)
    b.textContent=done?'Copied':'Copy failed'; say.textContent=done?'Message copied':'Copy failed. Select the text and press Ctrl+C.'
    clearTimeout(b.timer); b.timer=setTimeout(()=>{ b.textContent=back },1600)
  }
  // Rows are made once and changed in place: a press is never dropped by a
  // roster update that lands between mouse down and up.
  function row(item){
    const n=item.node=el('div','cmpKept'), head=el('div','cmpKept__hd'), words=el('div','cmpKept__words')
    item.ui={title:el('b'),why:el('span','cmpWhy'),text:el('p','cmpKept__text',item.text),
      retry:button('oa-btn oa-btn--sm','Retry',()=>void retry(item)),
      copy:button('oa-btn oa-btn--sm','Copy',()=>copy(item.text,item.ui.copy,'Copy')),
      drop:button('oa-icbtn cmpX','',()=>forget(item,{focus:true}))}
    if(item.to.kind==='dm') item.ui.text.setAttribute('data-sensitive','dm')
    glyph(item.ui.drop,'close','Discard this copy')
    words.append(item.ui.title,item.ui.why)
    head.append(icon('circle-alert'),words,item.ui.drop)
    const acts=el('div','cmpActs'); acts.append(item.ui.retry,item.ui.copy)
    n.setAttribute('role','group')
    n.append(head,item.ui.text,acts)
    return n
  }
  const put=(node,text)=>{ if(node.textContent!==text) node.textContent=text }
  function paint(){
    const show=kept.filter(here)
    for(const item of show){
      if(!item.node) row(item)
      const to=live(item.to), wait=Math.ceil((item.until-performance.now())/1000), name=title(item)
      put(item.ui.title,name); item.node.setAttribute('aria-label',name)
      const back=to && to.ref!==item.to.ref && item.to.kind==='dm'
      put(item.ui.why,item.unknown?`${item.error} Check before you send it again: they may already have it.`
        :back?`${oneLine(to.name)} is here again with the same identity.`
        :!to && item.to.kind==='channel'?`You’re in another channel now. Go back to ${label(item.to)} to retry.`
        :item.error)
      item.ui.retry.hidden=item.unknown || !to
      item.ui.retry.disabled=item.busy || wait>0
      put(item.ui.retry,item.busy?'Sending':wait>0?`Retry in ${wait} s`:back?`Send to ${oneLine(to.name)}`:'Retry')
      clearTimeout(item.timer)
      if(wait>0) item.timer=setTimeout(paint,250)
    }
    const nodes=show.map(i=>i.node)
    if(nodes.length!==tray.children.length || nodes.some((n,i)=>tray.children[i]!==n)){
      tray.replaceChildren(...nodes)
      tray.scrollTop=tray.scrollHeight
    }
    tray.hidden=!nodes.length
  }
  // The server showed us our own message: a copy still marked unknown did arrive.
  function echoed(m){
    echoes.push({room:m.room,text:m.text,at:performance.now()})
    if(echoes.length>20) echoes.shift()
    const item=kept.find(i=>i.unknown && i.to.key===m.room && i.text===m.text)
    if(item) forget(item)
  }
  // The person in the open conversation left (or changed identity): what was
  // typed to them is kept to copy, never left for whoever comes next.
  function left(p){
    if(!box.value.trim()) return
    keep({key:'dm:'+p.id,kind:'dm',name:p.name,uid:p.uid,ref:p.ref},box.value,{error:'They left the server or changed identity.',delivery:'refused',draft:true})
  }

  // ---- @ completion: people on this server, shown with your local nickname
  // and their real one; TeamSpeak has no mention entity, so what goes in is
  // the plain nickname (other Soundstage clients highlight @name).
  const at=(()=>{
    const list=el('div','cmpAt'); list.id='atList'; list.popover='manual'
    list.setAttribute('role','listbox'); list.setAttribute('aria-label','People')
    document.body.append(list)
    box.setAttribute('aria-autocomplete','list')
    let found=null, people=[], active=0, dismissed=-1
    const isOpen=()=>list.matches(':popover-open')
    function close(){
      found=null; people=[]
      if(isOpen()) list.hidePopover()
      box.removeAttribute('aria-activedescendant'); box.removeAttribute('aria-controls')
    }
    function place(){
      const r=form.getBoundingClientRect(), width=Math.min(320,r.width)
      list.style.width=`${width}px`
      list.style.left=`${Math.max(8,Math.min(r.left,innerWidth-width-8))}px`
      list.style.bottom=`${innerHeight-r.top+4}px`
      list.style.maxHeight=`${Math.max(96,Math.min(280,r.top-60))}px`
    }
    function mark(i){
      active=(i+people.length)%people.length
      for(const [k,n] of [...list.children].entries()) n.setAttribute('aria-selected',String(k===active))
      const n=list.children[active]
      n.scrollIntoView({block:'nearest'})
      box.setAttribute('aria-activedescendant',n.id)
    }
    function look(){
      const {state,room}=current()
      const hit=state && room && !box.disabled && box.selectionStart===box.selectionEnd && document.activeElement===box ? atQuery(box.value,box.selectionStart) : null
      if(!hit){ dismissed=-1; return close() }
      if(hit.at===dismissed) return close()
      dismissed=-1
      const next=atMatches(state.people,hit.query,{self:state.self,channel:state.channel,alias:displayName})
      if(!next.length) return close()
      const was=people[active]?.ref, same=found?.at===hit.at && found.query===hit.query
      found=hit; people=next
      list.replaceChildren(...next.map((p,i)=>{
        const n=el('div','cmpAt__row'), shown=oneLine(displayName(p)), real=oneLine(p.name)
        n.id='atRow'+i; n.setAttribute('role','option')
        n.append(el('bdi','cmpAt__name',shown))
        if(shown!==real) n.append(el('bdi','cmpAt__real',real))
        // On the press: the box keeps the caret, and a roster update can't swallow it.
        n.onpointerdown=e=>{ e.preventDefault(); if(e.button===0) pick(p) }
        n.onpointermove=()=>{ if(active!==i) mark(i) }
        return n
      }))
      box.setAttribute('aria-controls',list.id)
      if(!isOpen()){ list.showPopover(); say.textContent=`${next.length===1?'1 person':`${next.length} people`}. Up and Down to choose, Enter to insert.` }
      place()
      // A roster change keeps the same person chosen; typing starts at the top.
      mark(same ? Math.max(0,people.findIndex(p=>p.ref===was)) : 0)
    }
    function pick(p){
      const hit=found, caret=box.selectionStart
      close()
      if(!hit) return
      dismissed=hit.at
      const glue=/^\s/.test(box.value.slice(caret)) ? '' : ' ', text='@'+p.name+glue
      const next=box.value.slice(0,hit.at)+text+box.value.slice(caret)
      box.setSelectionRange(hit.at,caret)
      let done=false
      // insertText keeps native undo.
      try { done=document.execCommand('insertText',false,text) } catch { /* below */ }
      if(!done || box.value!==next){
        box.value=next
        box.setSelectionRange(hit.at+text.length,hit.at+text.length)
        box.dispatchEvent(new Event('input',{bubbles:true}))
      }
      say.textContent=`Inserted ${oneLine(p.name)}`
    }
    // Before the app's own Enter (send) and the Escape ladder. While an input
    // method is composing, every key belongs to it.
    box.addEventListener('keydown',e=>{
      if(!found || !isOpen() || e.isComposing || e.keyCode===229 || e.ctrlKey || e.altKey || e.metaKey) return
      if(e.shiftKey && e.key!=='@') { if(e.key==='Enter') close(); return }
      const act={ArrowDown:()=>mark(active+1),ArrowUp:()=>mark(active-1),Enter:()=>pick(people[active]),Tab:()=>pick(people[active]),Escape:()=>{ dismissed=found.at; close() }}[e.key]
      if(!act) return
      e.preventDefault(); e.stopImmediatePropagation()
      act()
    },true)
    box.addEventListener('blur',close)
    document.addEventListener('selectionchange',()=>{ if(document.activeElement===box && (found || box.value.includes('@'))) look() })
    addEventListener('resize',()=>{ if(isOpen()) place() })
    new ResizeObserver(()=>{ if(isOpen()) place() }).observe(form)
    return {look,close,refresh:()=>{ if(isOpen()) look() },reset:()=>{ dismissed=-1; close() }}
  })()

  // ---- a pasted picture: preview, then Files and a separate chat line
  const card=el('section','cmpPic'); card.id='pasteCard'; card.hidden=true
  card.setAttribute('role','group'); card.setAttribute('aria-labelledby','pasteTitle')
  tray.before(card)
  let pic=null           // {ref, channel, …, busy, error}
  let pasting=0
  function closePic({discard=true,focus=false}={}){
    if(pic && discard) void api.paste('discard',pic.ref)
    pic=null; card.replaceChildren(); card.hidden=true
    if(focus && !box.disabled) box.focus()
  }
  function paintPic(){
    card.hidden=!pic || current().room!==pic.channel
    if(!pic || !pic.ui) return
    const u=pic.ui
    u.send.disabled=pic.busy; put(u.sendText,pic.busy?'Uploading':'Upload & post')
    u.load.hidden=!pic.busy
    u.err.hidden=!pic.error; put(u.errText,pic.error || '')
    card.setAttribute('aria-busy',String(pic.busy))
  }
  function showPic(r){
    pic={...r,busy:false,error:''}
    const img=el('img'); img.alt='The picture you pasted'; img.src=r.preview
    const frame=el('div','cmpPic__img'); frame.append(img)
    const h=el('h3','','Upload this picture?'); h.id='pasteTitle'
    const facts=el('dl'), fact=(k,v)=>facts.append(el('dt','',k),el('dd','',v))
    fact('To',`#${oneLine(r.channelName)} · Files`)
    fact('Size',`${r.width} × ${r.height}, ${sizeText(r.bytes)}`)
    fact('Name',r.name)
    const who=el('p','',`Anyone who can read #${oneLine(r.channelName)}’s files can open it. A line in chat says it’s there.`)
    const err=el('p','oa-err'), errText=el('span'); err.append(icon('circle-alert'),errText); err.setAttribute('role','alert')
    const load=el('div','oa-load is-busy'); load.append(el('i'))
    const go=button('oa-btn oa-btn--sm oa-btn--primary','',()=>void postPic()), sendText=el('span'); go.append(sendText)
    const stop=button('oa-btn oa-btn--sm','Cancel',()=>{ if(pic?.busy) void api.paste('cancel',pic.ref); else closePic({focus:true}) })
    const acts=el('div','cmpActs'); acts.append(stop,go)
    const side=el('div','cmpPic__side'); side.append(h,facts,who,err,load,acts)
    card.replaceChildren(frame,side)
    pic.ui={send:go,sendText,load,err,errText}
    paintPic()
    // As the drop card: Cancel has focus, so a stray Enter shares nothing.
    if(!card.hidden) stop.focus()
  }
  card.addEventListener('keydown',e=>{ if(e.key==='Escape' && pic && !pic.busy){ e.preventDefault(); e.stopPropagation(); closePic({focus:true}) } })
  async function postPic(){
    const p=pic, mine=gen
    if(!p || p.busy) return
    p.busy=true; p.error=''; paintPic()
    let r
    try { r=await api.paste('post',p.ref) } catch { r={error:'The upload failed. Check Files before you try again.'} }
    if(mine!==gen) return
    if(r.error){
      if(pic!==p){ return warn(r.error) }
      p.busy=false
      if(r.gone || r.cancelled){ closePic({focus:true}); return warn(r.error) }
      p.error=r.error
      return paintPic()
    }
    if(pic===p) closePic({discard:false,focus:true})
    media()?.posted?.(r.name)
    if(!r.chat) return void (say.textContent='Picture uploaded and posted.')
    // In Files but not in chat: the line is kept like any other message.
    const item=keep({key:r.channel,kind:'channel',name:p.channelName},r.text,{...r.chat,error:`The picture is in Files. The chat line wasn’t confirmed: ${r.chat.error}`})
    if(!here(item)) warn(item.error)
  }
  box.addEventListener('paste',e=>{
    // Text wins: a spreadsheet or a web page offers a picture of itself too.
    const data=e.clipboardData
    if(!e.isTrusted || !data || data.getData('text/plain') || ![...data.items].some(i=>i.kind==='file' && i.type.startsWith('image/'))) return
    e.preventDefault()
    const {state,room}=current()
    if(!state) return
    if(room!==state.channel) return warn(`${room==='server'?'Server broadcasts':'Private messages'} can’t carry pictures. Open #${oneLine(channelName(state.channel))} to share it with that channel.`)
    if(pic?.busy) return warn('Finish the upload in progress first.')
    const mine=gen, turn=++pasting
    void api.paste('read').catch(()=>({error:'This picture can’t be read.'})).then(r=>{
      if(mine!==gen || turn!==pasting) return
      if(r.error){ if(pic) closePic({discard:false}); return warn(r.error) }
      if(r.channel!==current().state?.channel) return void api.paste('discard',r.ref)
      showPic(r)
    })
  })

  // The line that names a posted picture gets one action: list it in Files.
  // Nothing is fetched, and only its own channel's chat offers it.
  const LINE=/^\[Soundstage Picture\] ([\p{L}\p{N}_ .()\-]{1,160}\.png) · \d{1,5}×\d{1,5} · \d{1,4}(?:\.\d)? [KM]B · in this channel’s Files$/u
  registerDecorator((body,{text,message})=>{
    const name=message && message.room===current().state?.channel && LINE.exec(text)?.[1]
    if(!name) return
    const b=button('oa-btn oa-btn--sm cmpShow','',()=>{
      if(current().state?.channel!==message.room) return warn('You’re in another channel now. Go back to see its files.')
      media()?.reveal?.(name)
    })
    b.append(icon('folder'),el('span','','Show in Files'))
    body.append(b)
  })

  update()
  return {send,update,echoed,left,
    // After every roster and every change of conversation.
    refresh(){
      const {state}=current()
      // A picture belongs to the channel it was pasted in.
      if(pic && !pic.busy && state && state.channel!==pic.channel) closePic()
      at.refresh(); paint(); paintPic()
    },
    reset(){
      gen++; pasting++
      for(const i of kept) clearTimeout(i.timer)
      kept.length=echoes.length=0
      at.reset(); closePic({discard:false}); tray.replaceChildren(); tray.hidden=true
      update()
    }}
}
