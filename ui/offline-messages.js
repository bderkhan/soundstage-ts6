// Offline messages: the TeamSpeak inbox the server keeps for your identity.
// The envelope beside the server name shows how many are unread; it is there
// only while connected. The inbox is asked for once after connecting, then
// only when you open it or select Refresh (never on a timer). Opening a
// message reads its text from the server and marks it read. Everything is
// written as plain text.
import {denial,denialFrom} from './denial.js'
import {icon} from './icons.js'
import {messagePerson} from './moderation.js'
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
function svg(d){
  const s=document.createElementNS('http://www.w3.org/2000/svg','svg'), p=document.createElementNS('http://www.w3.org/2000/svg','path')
  s.setAttribute('viewBox','0 0 24 24');s.setAttribute('aria-hidden','true');s.setAttribute('class','icon')
  p.setAttribute('d',d);s.append(p)
  return s
}
const when=t=>t==null?'':new Date(t).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})
const FIRST_FETCH_MS=1500
const UID=/^(?:[A-Za-z0-9+/]{27}|[A-Za-z0-9+/]{43})=$/
let inbox=null
export const leaveMessage=p=>inbox?.compose(p)

// Shared with People. Main accepts only one read of each kind at a time.
// Skip superseded queries, including queued pages after a dialog closes.
const reads=new Map()
export async function queuedRead(api,arg,current,kind='inbox'){
  const task=Promise.resolve(reads.get(arg.op)).then(async()=>{
    if(!current()) return null
    try {
      const r=await api.request(kind,arg)
      return r && typeof r==='object'?r:{error:r || 'Request failed.'}
    } catch { return {error:'Request failed.'} }
  })
  reads.set(arg.op,task)
  try { return await task } finally { if(reads.get(arg.op)===task) reads.delete(arg.op) }
}
export async function directoryPage(api,query,start,current){
  const entries=[]
  // Two 25-record pages. Offset counts raw records, including filtered logins.
  for(let i=0;i<2;i++){
    const r=await queuedRead(api,{op:'directory',query,start},current)
    if(!current()) return null
    if(r.error) return {entries,start,more:true,error:r}
    entries.push(...r.value.entries)
    start+=25
    if(!r.value.more) return {entries,start,more:false}
  }
  return {entries,start,more:true}
}
export function personAvatar(p){
  let tone=0
  for(const c of p.uid) tone=(tone*31+c.charCodeAt(0))%6
  return el('span',{class:`oa-av t${tone+1}`,'aria-hidden':'true',text:Array.from(p.name).slice(0,2).join('').toUpperCase()})
}
export function lastSeen(time){
  if(!time) return 'unknown'
  const minutes=Math.floor((Date.now()-time)/60000), hours=Math.floor(minutes/60), days=Math.floor(hours/24)
  if(days>=7) return new Date(time).toLocaleDateString([],{day:'numeric',month:'short',...(days>=365 && {year:'numeric'})})
  if(days) return days===1?'yesterday':`${days} days ago`
  if(hours) return `${hours} h ago`
  return minutes>0?`${minutes} min ago`:'just now'
}

export function createOfflineMessages({api}){
  const main=document.querySelector('main')
  let state=null, live=false, gen=0, first=null, messages=null, unread=0, selected=null, confirmTimer=null
  const refuse=(out,r)=>out.replaceChildren(denialFrom(r,{server:state?.server}))
  const request=arg=>api.request('inbox',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))

  // ---- Opener beside the server name, with the unread count.
  const dot=el('span',{class:'inboxDot','aria-hidden':'true',hidden:true})
  const opener=el('button',{id:'inboxBtn',type:'button',title:'Offline messages','aria-label':'Offline messages','aria-haspopup':'dialog',hidden:true},
    svg('M4 6h16v12H4zM4 7l8 6 8-6'),dot)
  $('server').after(opener)
  opener.onclick=()=>show()
  function badge(){
    dot.hidden=!unread
    dot.textContent=unread>99?'99+':String(unread)
    const label=unread?`Offline messages, ${unread} unread`:'Offline messages'
    opener.setAttribute('aria-label',label); opener.title=label
    // Not "hasUnread": the channel tree styles that class with its own dot.
    opener.classList.toggle('inboxUnread',!!unread)
  }

  // ---- Dialog
  const dialog=el('dialog',{id:'inboxDialog','aria-labelledby':'inboxTitle'})
  const where=el('bdi',{id:'inboxServer'})
  const close=el('button',{type:'button',class:'inboxClose','aria-label':'Close offline messages',text:'×'})
  close.onclick=()=>dialog.close()
  const refresh=el('button',{type:'button',id:'inboxRefresh',text:'Refresh'})
  const compose=el('button',{type:'button',id:'inboxCompose',class:'primary',text:'New message','aria-expanded':'false','aria-controls':'inboxForm'})
  const status=el('p',{id:'inboxStatus',class:'inboxStatus',role:'status'})
  const error=el('p',{id:'inboxError',class:'inboxError',role:'alert'})
  const list=el('ul',{id:'inboxList',class:'inboxList','aria-label':'Inbox'})
  // A div, not an <article>: the app layout styles every article as the main pane.
  const reader=el('div',{id:'inboxReader',class:'inboxReader',role:'region','aria-label':'Message','aria-live':'polite'})

  // New message form: someone on this server, or a unique ID.
  const to=el('input',{id:'inboxTo','data-sensitive':'uid',role:'combobox','aria-autocomplete':'list','aria-controls':'inboxOptions','aria-expanded':'false',maxLength:64,autocomplete:'off',spellcheck:false})
  const chip=el('div',{class:'to__chip',hidden:true})
  const options=el('div',{id:'inboxOptions',class:'to__list',role:'listbox','aria-label':'Recipients',hidden:true})
  const verified=el('div',{class:'inboxHint',role:'status'})
  const picker=el('div',{class:'to'},el('label',{for:'inboxTo',text:'To'}),to,chip,options,verified)
  const subject=el('input',{id:'inboxSubject','data-sensitive':'dm',maxLength:200,autocomplete:'off',required:true})
  const body=el('textarea',{id:'inboxBody',rows:5,maxLength:4096,required:true})
  const formError=el('p',{class:'inboxError',role:'alert'})
  const send=el('button',{id:'inboxSend',class:'primary',text:'Send'})
  const cancel=el('button',{type:'button',text:'Cancel'})
  const hint=el('p',{class:'inboxHint'})
  const form=el('form',{id:'inboxForm',class:'inboxForm',hidden:true,autocomplete:'off'},
    el('h3',{text:'New message'}),picker,el('label',{},'Subject',subject),el('label',{},'Message',body),
    hint,formError,el('div',{class:'inboxButtons'},cancel,send))
  const draft=el('li',{class:'inboxDraft'},el('b',{text:'New message'}),el('span',{text:'Draft'}))
  dialog.append(el('div',{class:'inboxHead'},el('div',{},el('h2',{id:'inboxTitle',text:'Offline messages'}),where),close),
    el('div',{class:'inboxTools'},refresh,compose,status),error,el('div',{class:'inboxBody'},list,reader,form))
  document.body.append(dialog)

  function show(){
    if(!main.dataset.live || !live || dialog.open) return
    where.textContent=state?.server ?? ''
    error.textContent=''
    dialog.showModal()
    renderList(); renderReader(null)
    void load()
  }
  dialog.onclose=()=>{
    toggleForm(false,false)
    selected=null; clearTimeout(confirmTimer)
    if(main.dataset.live && opener.isConnected && !opener.hidden && document.activeElement===document.body) opener.focus()
  }

  // One inbox request at a time: opening during the first check waits for it.
  let loading=null
  function load(done){
    loading??=fetchList(done).finally(()=>{ loading=null })
    return loading
  }
  async function fetchList(done){
    const mine=gen
    refresh.disabled=true; status.textContent='Loading…'; dialog.setAttribute('aria-busy','true')
    const r=await request({op:'list'})
    if(mine!==gen) return
    refresh.disabled=false; dialog.removeAttribute('aria-busy')
    if(r.error){ status.textContent=''; if(dialog.open) refuse(error,r); return }
    error.textContent=''
    messages=r.value.messages
    unread=r.value.unread
    badge()
    status.textContent=(done?done+' ':'')+(r.value.total?`${r.value.total} message${r.value.total>1?'s':''}, ${unread} unread`:'No messages')+` · checked ${new Date(r.value.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`
    if(selected && !messages.some(m=>m.id===selected.id)) selected=null
    renderList()
    if(!selected) renderReader(null)
  }
  refresh.onclick=()=>void load()

  function renderList(){
    list.replaceChildren()
    if(!form.hidden) list.append(draft)
    if(!messages) return
    if(!messages.length) return list.append(el('li',{class:'inboxEmpty',text:'Your inbox on this server is empty.'}))
    for(const m of messages){
      const item=el('button',{type:'button',class:'inboxItem'+(m.read?'':' unread')+(selected?.id===m.id?' active':''),'aria-current':selected?.id===m.id?'true':'false',
        'aria-label':`${m.read?'':'Unread, '}${m.subject||'(no subject)'}, from ${m.from||'unknown sender'}${m.sent?', '+when(m.sent):''}`},
        el('span',{class:'inboxFrom'},el('bdi',{text:m.from||'Unknown sender'})),el('time',{text:when(m.sent)}),
        el('bdi',{class:'inboxSubject',text:m.subject||'(no subject)'}))
      item.onclick=()=>void open(m)
      list.append(el('li',{},item))
    }
  }
  function renderReader(m,note){
    clearTimeout(confirmTimer)
    reader.replaceChildren()
    if(!m){ reader.append(el('p',{class:'inboxEmpty',text:messages?.length?'Select a message to read it.':note??''})); return }
    const remove=el('button',{type:'button',id:'inboxDelete',class:'danger',text:'Delete'})
    const unreadBtn=el('button',{type:'button',id:'inboxUnread',text:'Mark unread'})
    const readerError=el('p',{class:'inboxError',role:'alert'})
    remove.onclick=()=>{
      if(remove.dataset.confirm!=='1'){
        remove.dataset.confirm='1'; remove.textContent='Confirm delete'
        clearTimeout(confirmTimer); confirmTimer=setTimeout(()=>{ delete remove.dataset.confirm; remove.textContent='Delete' },4000)
        return
      }
      void act(m,{op:'remove',id:m.id},remove,readerError)
    }
    unreadBtn.onclick=()=>void act(m,{op:'flag',id:m.id,read:false},unreadBtn,readerError)
    reader.append(el('h3',{class:'inboxReadSubject'},el('bdi',{text:m.subject||'(no subject)'})),
      el('p',{class:'inboxMeta'},'From ',el('bdi',{class:'inboxReadFrom',text:m.from||'Unknown sender'}),m.uid?el('span',{class:'inboxUid',text:' · '+m.uid}):null,m.sent?' · '+when(m.sent):''),
      el('div',{class:'inboxText',text:m.body ?? ''}),readerError,el('div',{class:'inboxButtons'},unreadBtn,remove))
  }
  async function open(m){
    const mine=gen
    selected={id:m.id}
    renderList()
    reader.replaceChildren(el('p',{class:'inboxEmpty',text:'Loading message…'}))
    const r=await request({op:'open',id:m.id})
    if(mine!==gen || selected?.id!==m.id) return
    if(r.error){ renderReader(null); refuse(error,r); return }
    error.textContent=''
    const wasUnread=!m.read
    Object.assign(m,{read:r.value.read})
    if(wasUnread && m.read){ unread=Math.max(0,unread-1); badge() }
    renderList()
    renderReader({...m,...r.value})
  }
  async function act(m,arg,button,out){
    const mine=gen
    button.disabled=true
    const r=await request(arg)
    if(mine!==gen) return
    button.disabled=false
    if(r.error){ refuse(out,r); return }
    if(arg.op==='remove'){
      messages=messages.filter(x=>x.id!==m.id)
      if(!m.read){ unread=Math.max(0,unread-1); badge() }
      selected=null
      renderList(); renderReader(null)
      status.textContent='Message deleted.'
      refresh.focus()
    } else {
      m.read=false; unread++; badge()
      selected=null
      renderList(); renderReader(null)
      status.textContent='Marked unread.'
    }
  }

  // ---- Compose
  let choice=null, chosen=null, timer, turn=0, draftId=0, active=-1, rows=[], roster='', records=[], loadingTo=false
  const canSearch=()=>state?.rights?.admin===true
  const stamp=()=>JSON.stringify([canSearch(),state.people.map(p=>[p.id,p.ref,p.channel]),state.channels.map(c=>[c.id,c.name,c.roster])])
  function collapse(){
    options.hidden=true; to.setAttribute('aria-expanded','false'); to.removeAttribute('aria-activedescendant')
    active=-1
  }
  function resetTo(){
    clearTimeout(timer); turn++; choice=null; chosen=null; records=[]; rows=[]; loadingTo=false
    collapse(); options.replaceChildren(); verified.replaceChildren(); chip.replaceChildren(); chip.hidden=true
    to.hidden=false; to.value=''; formError.replaceChildren()
  }
  function pick(p,lookup=false){
    resetTo()
    // Only a row from the live roster carries a ref. Never retarget by name
    // or by a reused client ID. Records and verified pastes bind to the UID.
    choice=p.ref?{client:p.id,ref:p.ref}:p.uid
    // What the confirmation names: the chip's name and tail, never a full ID.
    chosen={name:String(p.name ?? '').trim(),tail:String(p.uid ?? '').slice(-4)}
    const clear=el('button',{type:'button',class:'to__clear','aria-label':'Change recipient'},icon('close'))
    clear.onclick=()=>{ resetTo(); to.focus() }
    chip.append(personAvatar(p),el('bdi',{text:p.name}),el('small',{'data-sensitive':'uid',text:`…${p.uid.slice(-4)}`}),icon('check'),clear)
    chip.hidden=false; to.hidden=true
    if(lookup) verified.append(el('bdi',{text:p.name}),` · Unique ID found on ${state.server}`)
    subject.focus()
  }
  function highlight(index){
    active=index
    rows.forEach((row,i)=>row.setAttribute('aria-selected',String(i===index)))
    if(rows[index]){ to.setAttribute('aria-activedescendant',rows[index].id); rows[index].scrollIntoView({block:'nearest'}) }
    else to.removeAttribute('aria-activedescendant')
  }
  function suggestions(){
    if(choice || form.hidden || !picker.contains(document.activeElement)) return
    const q=to.value.trim().toLowerCase(), here=state.people.filter(p=>p.id!==state.self && p.name.toLowerCase().includes(q))
    const online=new Set(state.people.map(p=>p.uid)), away=records.filter(p=>!online.has(p.uid))
    const partial=state.channels.some(c=>c.roster==='hidden' || c.roster==='unknown')
    const keep=rows[active]?.dataset.uid
    options.replaceChildren(); rows=[]; options.hidden=false; to.setAttribute('aria-expanded','true')
    function section(title,list,live){
      if(!list.length) return
      options.append(el('h5',{},title,el('span',{text:String(list.length)})))
      for(const p of list){
        const room=live && state.channels.find(c=>c.id===p.channel)?.name
        const name=el('bdi',{text:p.name}), at=p.name.toLowerCase().indexOf(q)
        if(q && at>=0) name.replaceChildren(p.name.slice(0,at),el('mark',{text:p.name.slice(at,at+q.length)}),p.name.slice(at+q.length))
        const right=live?el('button',{type:'button',class:'to__dm r',text:'Message now instead'}):el('span',{class:'r',text:partial?'Leave a message':'Waits for them'})
        const row=el('div',{role:'option',class:'to__o',id:'inboxOption'+rows.length,'data-uid':p.uid},personAvatar(p),el('b',{},name),
          el('small',{},live?(room?'In '+room:'Here now'):'Last seen '+lastSeen(p.lastSeen),el('span',{'data-sensitive':'uid',text:` · …${p.uid.slice(-4)}`})),right)
        if(live) right.onclick=e=>{
          e.stopPropagation()
          if(!state.people.some(x=>x.id===p.id && x.ref===p.ref)) return search()
          dialog.close(); $('adminDialog')?.close(); messagePerson(p)
        }
        row.onmousedown=e=>e.preventDefault()
        row.onclick=()=>pick(p)
        rows.push(row); options.append(row)
      }
    }
    section('Here now',here,true)
    section(partial?'From the server’s records':'Not here · from the server’s records',away,false)
    if(loadingTo) options.append(el('p',{text:'Searching…'}))
    else if(!rows.length) options.append(el('p',{text:canSearch()?'No matches. Try another name or paste a unique ID.':'Paste a TeamSpeak unique ID (28 or 44 characters ending in =).'}))
    options.append(el('p',{text:hint.textContent}))
    highlight(keep?rows.findIndex(row=>row.dataset.uid===keep):-1)
  }
  function search(){
    if(choice || form.hidden) return
    clearTimeout(timer); const mine=++turn, q=to.value.trim(), lookup=UID.test(q)
    const current=()=>turn===mine && dialog.open && !form.hidden && (lookup || canSearch())
    roster=stamp(); records=[]; verified.replaceChildren(); formError.replaceChildren()
    to.placeholder=canSearch()?'Name or unique ID':'Someone here or paste a unique ID'
    loadingTo=lookup || (!!q && canSearch())
    collapse(); rows=[]
    if(!lookup) suggestions()
    if(!loadingTo) return
    timer=setTimeout(async()=>{
      if(lookup){
        verified.textContent='Checking unique ID…'
        const r=await queuedRead(api,{op:'lookup',uid:q},current)
        if(!current()) return
        loadingTo=false; verified.replaceChildren()
        if(r.error) return refuse(verified,r)
        if(!r.value.known || !r.value.name || r.value.uid!==q) return verified.append(denial({title:`No one with that unique ID has joined ${state.server}.`}))
        pick(r.value,true)
      } else {
        const page=await directoryPage(api,q,0,current)
        if(!page) return
        records=page.entries; loadingTo=false
        if(page.error) refuse(verified,page.error)
        suggestions()
      }
    },lookup?0:280)
  }
  to.oninput=search
  to.onfocus=search
  to.onclick=()=>{ if(options.hidden && !loadingTo) search() }
  picker.onfocusout=e=>{ if(!picker.contains(e.relatedTarget)) collapse() }
  to.onkeydown=e=>{
    if(e.isComposing) return
    if(e.key==='Enter'){
      e.preventDefault()
      if(!options.hidden && rows[active]) rows[active].click()
      else if(!loadingTo) search()
    } else if(e.key==='ArrowDown' || e.key==='ArrowUp'){
      e.preventDefault()
      if(options.hidden) search()
      if(rows.length) highlight(e.key==='ArrowDown'?(active+1)%rows.length:active<=0?rows.length-1:active-1)
    }
  }
  function toggleForm(open,focus=true){
    draftId++; resetTo(); form.hidden=!open; compose.setAttribute('aria-expanded',String(open))
    send.disabled=cancel.disabled=subject.disabled=body.disabled=chip.inert=false; send.textContent='Send'
    subject.value=''; body.value=''; list.inert=open
    if(open){
      hint.textContent=`The message waits on ${state.server} until they join again.`
      list.prepend(draft); list.scrollTop=0; form.scrollTop=0
      if(focus) to.focus()
    } else { draft.remove(); if(focus) compose.focus() }
  }
  compose.onclick=()=>toggleForm(form.hidden)
  cancel.onclick=()=>toggleForm(false)
  form.onkeydown=e=>{
    if(e.key!=='Escape') return
    e.preventDefault(); e.stopPropagation()
    if(!options.hidden){ to.focus(); collapse() }
    else if(!send.disabled) toggleForm(false)
  }
  form.onsubmit=async e=>{
    e.preventDefault()
    if(send.disabled) return
    if(!choice){ to.focus(); return }
    const mine=draftId, who=chosen
    formError.replaceChildren(); send.disabled=cancel.disabled=subject.disabled=body.disabled=chip.inert=true; send.textContent='Sending…'
    const r=await request({op:'send',to:choice,subject:subject.value,body:body.value})
    if(mine!==draftId || !dialog.open) return
    send.disabled=cancel.disabled=subject.disabled=body.disabled=chip.inert=false; send.textContent='Send'
    if(r.error){ refuse(formError,r); formError.scrollIntoView({block:'nearest'}); return }
    toggleForm(false)
    // "Sent to Sam (…ZwM=)." from the picked chip; the tail hides in
    // Streamer Mode like the chip's. Never the full unique ID.
    const tail=el('span',{'data-sensitive':'uid',text:`…${who?.tail ?? ''}`})
    if(who?.name) status.replaceChildren('Sent to ',el('bdi',{text:who.name}),' (',tail,').')
    else status.replaceChildren('Sent to unique ID ',tail,'.')
  }

  // ---- Connection life: shown while connected, one inbox check after joining.
  function reset(){
    gen++; live=false; state=null; messages=null; unread=0; selected=null; loading=null
    clearTimeout(first); clearTimeout(confirmTimer)
    refresh.disabled=false; dialog.removeAttribute('aria-busy')
    opener.hidden=true; badge()
    if(dialog.open) dialog.close()
    list.replaceChildren(); reader.replaceChildren(); status.textContent=''; error.textContent=''
  }
  api.listen((kind,value)=>{
    if(kind==='ended') return reset()
    if(kind!=='state') return
    state=value
    if(!live){
      live=true; opener.hidden=false
      const mine=gen
      first=setTimeout(()=>{ if(mine===gen && live && !dialog.open) void load() },FIRST_FETCH_MS)
    }
    // The recipient list follows the roster only when it really changed.
    if(dialog.open){
      where.textContent=state.server
      if(!form.hidden && !choice && stamp()!==roster){
        roster=stamp()
        if(!canSearch() && !UID.test(to.value.trim())){
          clearTimeout(timer); turn++; records=[]; loadingTo=false
          options.replaceChildren(); rows=[]
        }
        if(!options.hidden) suggestions()
      }
    }
  })
  new MutationObserver(()=>{ if(!main.dataset.live && live) reset() }).observe(main,{attributes:true,attributeFilter:['data-live']})
  badge()
  inbox={open:show,compose:p=>{
    show()
    if(!dialog.open || !form.hidden) return
    toggleForm(true,false); pick(p)
  }}
  return inbox
}
