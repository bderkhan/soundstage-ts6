// Offline messages: the TeamSpeak inbox the server keeps for your identity.
// The envelope beside the server name shows how many are unread; it is there
// only while connected. The inbox is asked for once after connecting, then
// only when you open it or select Refresh (never on a timer). Opening a
// message reads its text from the server and marks it read. Everything is
// written as plain text.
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
const OTHER='uid'

export function createOfflineMessages({api}){
  const main=document.querySelector('main')
  let state=null, live=false, gen=0, first=null, messages=null, unread=0, selected=null, confirmTimer=null
  const recipients=new Map()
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
  const to=el('select',{id:'inboxTo',required:true})
  const uid=el('input',{id:'inboxUid',maxLength:44,autocomplete:'off',spellcheck:false,placeholder:'28 or 44 characters ending in ='})
  const uidRow=el('label',{hidden:true},'Unique ID',uid)
  const subject=el('input',{id:'inboxSubject',maxLength:200,autocomplete:'off',required:true})
  const body=el('textarea',{id:'inboxBody',rows:5,maxLength:4096,required:true})
  const formError=el('p',{class:'inboxError',role:'alert'})
  const send=el('button',{id:'inboxSend',class:'primary',text:'Send'})
  const cancel=el('button',{type:'button',text:'Cancel'})
  const form=el('form',{id:'inboxForm',class:'inboxForm',hidden:true,autocomplete:'off'},
    el('h3',{text:'New offline message'}),
    el('label',{},'To',to),uidRow,el('label',{},'Subject',subject),el('label',{},'Message',body),
    el('p',{class:'inboxHint',text:'Delivered to their inbox on this server, even while they are offline. They need to have connected here before.'}),
    formError,el('div',{class:'inboxButtons'},cancel,send))
  dialog.append(el('div',{class:'inboxHead'},el('div',{},el('h2',{id:'inboxTitle',text:'Offline messages'}),where),close),
    el('div',{class:'inboxTools'},refresh,compose,status),error,form,el('div',{class:'inboxBody'},list,reader))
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
    if(main.dataset.live && opener.isConnected && !opener.hidden) opener.focus()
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
    if(r.error){ status.textContent=''; if(dialog.open) error.textContent=r.error; return }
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
    if(r.error){ renderReader(null); error.textContent=r.error; return }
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
    if(r.error){ out.textContent=r.error; return }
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
  let roster=''
  function people(){
    roster=JSON.stringify(state?.people.map(p=>[p.id,p.ref,p.name]))
    const keep=to.value
    to.replaceChildren(new Option('Choose who gets it',''))
    to.options[0].disabled=true
    recipients.clear()
    for(const p of state?.people ?? []){
      if(p.id===state.self) continue
      const value='p'+p.id
      recipients.set(value,{client:p.id,ref:p.ref,name:p.name})
      to.add(new Option(p.name,value))
    }
    to.add(new Option('Someone else (unique ID)…',OTHER))
    to.value=[...to.options].some(o=>o.value===keep)?keep:''
    uidRow.hidden=to.value!==OTHER
  }
  to.onchange=()=>{ uidRow.hidden=to.value!==OTHER; if(!uidRow.hidden) uid.focus() }
  function toggleForm(open,focus=true){
    form.hidden=!open; compose.setAttribute('aria-expanded',String(open)); formError.textContent=''
    if(open){ people(); if(focus) to.focus() }
    else { subject.value=''; body.value=''; uid.value=''; to.value=''; uidRow.hidden=true; if(focus) compose.focus() }
  }
  compose.onclick=()=>toggleForm(form.hidden)
  cancel.onclick=()=>toggleForm(false)
  form.onkeydown=e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); toggleForm(false) } }
  form.onsubmit=async e=>{
    e.preventDefault()
    if(send.disabled) return
    const choice=to.value==='' ? null : to.value===OTHER ? uid.value.trim() : recipients.get(to.value)
    if(!choice){ formError.textContent='Choose who gets it.'; to.focus(); return }
    const mine=gen
    formError.textContent=''; send.disabled=true; send.textContent='Sending…'
    const r=await request({op:'send',to:typeof choice==='string'?choice:{client:choice.client,ref:choice.ref},subject:subject.value,body:body.value})
    if(mine!==gen) return
    send.disabled=false; send.textContent='Send'
    if(r.error){ formError.textContent=r.error; return }
    toggleForm(false)
    status.textContent=`Sent to ${r.value.to}.`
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
    if(dialog.open){ where.textContent=state.server; if(!form.hidden && JSON.stringify(state.people.map(p=>[p.id,p.ref,p.name]))!==roster) people() }
  })
  new MutationObserver(()=>{ if(!main.dataset.live && live) reset() }).observe(main,{attributes:true,attributeFilter:['data-live']})
  badge()
  return {open:show}
}
