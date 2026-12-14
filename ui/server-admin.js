// Server tools: ban list, server and channel groups, and privilege keys, in
// one dialog opened from the button beside the server name. Each list is
// asked for when its tab is first shown in an open dialog or on Refresh, never
// on roster updates. Every tab is always offered: the server decides what you
// may see or change, and its refusal is shown as it comes.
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
const BANS=[[60,'1 minute'],[600,'10 minutes'],[3600,'1 hour'],[86400,'1 day'],[604800,'1 week'],[0,'Permanent']]
const clock=t=>new Date(t).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})
function remaining(b,now=Date.now()){
  if(b.permanent) return 'Permanent'
  if(b.ends===null) return 'Unknown length'
  const s=Math.round((b.ends-now)/1000)
  if(s<=0) return 'Ending now'
  if(s<120) return `${s} s left`
  if(s<7200) return `${Math.round(s/60)} min left`
  if(s<172800) return `${Math.round(s/3600)} h left`
  return `${Math.round(s/86400)} days left`
}
// What a ban matches, as the server reported it. Fields the server leaves
// empty (or withholds) are not shown.
function targets(b){
  const out=[]
  if(b.uid) out.push(['Unique ID',b.uid])
  if(b.mytsid) out.push(['myTeamSpeak ID',b.mytsid])
  if(b.ip) out.push(['Address',b.ip])
  if(b.name) out.push(['Nickname',b.name])
  return out
}
const summary=b=>{const t=targets(b)[0];return t?`${t[0].toLowerCase()} ${t[1]}`:`ban ${b.id}`}

export function createServerAdmin({api}){
  const main=document.querySelector('main')
  let server='', tab='bans', gen=0, timer=null
  const data={bans:null,groups:null}
  const request=arg=>api.request('serverAdmin',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))

  // ---- Opener beside the server name
  const opener=el('button',{id:'serverTools',type:'button',title:'Server tools · bans, groups and privilege keys','aria-label':'Server tools','aria-haspopup':'dialog'},
    svg('M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3zM9 12l2 2 4-4'))
  $('server').after(opener)
  opener.onclick=()=>show()

  // ---- Dialog shell with tabs
  const dialog=el('dialog',{id:'adminDialog','aria-labelledby':'adminTitle'})
  const title=el('h2',{id:'adminTitle',text:'Server tools'}), where=el('bdi',{id:'adminServer'})
  const close=el('button',{type:'button',class:'adminClose','aria-label':'Close server tools',text:'×'})
  close.onclick=()=>dialog.close()
  const tabs={}, panels={}
  const tablist=el('div',{role:'tablist','aria-label':'Server tools'})
  for(const [id,label] of [['bans','Bans'],['groups','Server & channel groups'],['key','Use privilege key']]){
    tabs[id]=el('button',{type:'button',role:'tab',id:'adminTab-'+id,'aria-controls':'adminPanel-'+id,text:label})
    panels[id]=el('section',{role:'tabpanel',id:'adminPanel-'+id,'aria-labelledby':'adminTab-'+id,tabindex:'0',class:'adminPanel'})
    tabs[id].onclick=()=>select(id,true)
    tablist.append(tabs[id])
  }
  tablist.onkeydown=e=>{
    const order=Object.keys(tabs), i=order.indexOf(tab)
    const next=e.key==='ArrowRight'?order[(i+1)%order.length]:e.key==='ArrowLeft'?order[(i-1+order.length)%order.length]:e.key==='Home'?order[0]:e.key==='End'?order.at(-1):null
    if(!next) return
    e.preventDefault();select(next,true)
  }
  dialog.append(el('div',{class:'adminHead'},el('div',{},title,where),close),tablist,...Object.values(panels))

  function select(id,focus){
    tab=id
    for(const [k,t] of Object.entries(tabs)){
      const on=k===id
      t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1
      panels[k].hidden=!on
    }
    if(focus) tabs[id].focus()
    if(!dialog.open) return
    // Refresh stays disabled while a list is loading: never ask twice.
    if(id==='bans' && !data.bans && !banRefresh.disabled) loadBans()
    if(id==='groups' && !data.groups && !groupRefresh.disabled) loadGroups()
  }
  function show(){
    if(main.hidden || dialog.open) return
    gen++
    data.bans=null;data.groups=null
    // Answers to an earlier opening are dropped; start from a clean state.
    banRefresh.disabled=groupRefresh.disabled=addSend.disabled=false;addSend.textContent='Add ban'
    panels.bans.removeAttribute('aria-busy');panels.groups.removeAttribute('aria-busy')
    addForm.hidden=true;addToggle.setAttribute('aria-expanded','false');addError.textContent=''
    where.textContent=server
    renderBans();renderGroups();resetKey()
    dialog.showModal()
    select(tab,true)
    clearInterval(timer)
    // Local countdown only; nothing is asked of the server.
    timer=setInterval(()=>{for(const n of panels.bans.querySelectorAll('[data-ends]')) n.textContent=remaining({permanent:false,ends:Number(n.dataset.ends)})},15000)
  }
  dialog.onclose=()=>{
    gen++;clearInterval(timer)
    if(confirm.open) confirm.close()
    resetKey()
    if(!main.hidden && opener.isConnected) opener.focus()
  }

  // ---- Bans
  const banStatus=el('p',{class:'adminStatus',role:'status'})
  const banError=el('p',{class:'adminError',role:'alert'})
  const banList=el('ul',{class:'adminBans','aria-label':'Active bans'})
  const banRefresh=el('button',{type:'button',text:'Refresh'})
  banRefresh.onclick=()=>loadBans()
  const addToggle=el('button',{type:'button',text:'Ban a unique ID…','aria-expanded':'false','aria-controls':'adminBanForm'})
  const uid=el('input',{id:'adminBanUID',required:true,maxLength:44,autocomplete:'off',spellcheck:false,placeholder:'e.g. 28 or 44 characters ending in ='})
  const length=el('select',{id:'adminBanLength'},...BANS.map(([v,t])=>new Option(t,String(v))))
  length.value='3600'
  const reason=el('input',{id:'adminBanReason',maxLength:80,autocomplete:'off'})
  const addError=el('p',{class:'adminError',role:'alert'})
  const addSend=el('button',{class:'danger',text:'Add ban'})
  const addCancel=el('button',{type:'button',text:'Cancel'})
  const addForm=el('form',{id:'adminBanForm',class:'adminForm',hidden:true,autocomplete:'off'},
    el('label',{},'Unique ID',uid),el('div',{class:'adminRow'},el('label',{},'Length',length),el('label',{},'Reason',reason)),
    el('p',{class:'adminHint',text:'Bans only this identity. No address or nickname pattern is added, so others on the same network are not affected.'}),
    addError,el('div',{class:'adminButtons'},addCancel,addSend))
  const toggleAdd=open=>{addForm.hidden=!open;addToggle.setAttribute('aria-expanded',String(open));addError.textContent='';if(open) uid.focus();else addToggle.focus()}
  addToggle.onclick=()=>toggleAdd(addForm.hidden)
  addCancel.onclick=()=>toggleAdd(false)
  addForm.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();toggleAdd(false)}}
  addForm.onsubmit=async e=>{
    e.preventDefault()
    if(addSend.disabled) return
    const mine=gen
    addError.textContent='';addSend.disabled=true;addSend.textContent='Adding…'
    const r=await request({op:'banUID',uid:uid.value,seconds:Number(length.value),reason:reason.value})
    if(mine!==gen) return
    addSend.disabled=false;addSend.textContent='Add ban'
    if(r.error){addError.textContent=r.error;return}
    uid.value='';reason.value='';toggleAdd(false)
    await loadBans(`Banned ${r.value.uid}.`)
  }
  panels.bans.append(el('div',{class:'adminTools'},banRefresh,addToggle,banStatus),addForm,banError,banList)

  async function loadBans(done){
    const mine=gen
    banRefresh.disabled=true;banError.textContent='';banStatus.textContent='Loading bans…'
    panels.bans.setAttribute('aria-busy','true')
    const r=await request({op:'bans'})
    if(mine!==gen) return
    banRefresh.disabled=false;panels.bans.removeAttribute('aria-busy')
    data.bans=r.error?{error:r.error}:r.value
    renderBans(done)
  }
  function renderBans(done){
    const d=data.bans
    banList.replaceChildren()
    if(!d){banStatus.textContent='';banError.textContent='';return}
    if(d.error){banStatus.textContent='';banError.textContent=d.error;return}
    banError.textContent=''
    banStatus.textContent=(done?done+' ':'')+(d.bans.length?`${d.bans.length} active ban${d.bans.length>1?'s':''}`:'No active bans')+` · checked ${new Date(d.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`
    if(!d.bans.length) return banList.append(el('li',{class:'adminEmpty',text:'Nobody is banned on this server.'}))
    for(const b of d.bans){
      const t=targets(b)
      const left=el('span',{class:'adminLeft',text:remaining(b)})
      if(!b.permanent && b.ends!==null) left.dataset.ends=String(b.ends)
      const unban=el('button',{type:'button',class:'adminUnban',text:'Unban','aria-label':`Unban ${summary(b)}`})
      unban.onclick=()=>ask(b,unban)
      banList.append(el('li',{class:'adminBan'},
        el('div',{class:'adminTarget'},...(t.length?t.map(([k,v])=>el('div',{},el('span',{class:'adminKey',text:k}),el('bdi',{class:'adminValue',text:v}))):[el('div',{class:'adminKey',text:'Target hidden by the server'})]),
          b.lastNickname && el('div',{class:'adminMeta'},'Last seen as ',el('bdi',{text:b.lastNickname}))),
        el('div',{class:'adminFacts'},
          el('div',{},el('span',{class:'adminKey',text:'Reason'}),el('bdi',{text:b.reason||'None given'})),
          el('div',{},el('span',{class:'adminKey',text:'Length'}),left),
          el('div',{},el('span',{class:'adminKey',text:'Banned by'}),el('bdi',{text:b.invoker||'Unknown'}),b.created!==null && el('span',{class:'adminMeta',text:' · '+clock(b.created)}))),
        unban))
    }
  }

  // ---- Unban confirmation
  const confirm=el('dialog',{id:'adminConfirm',role:'alertdialog','aria-labelledby':'adminConfirmTitle','aria-describedby':'adminConfirmBody'})
  let pending=null
  confirm.onclose=()=>{const p=pending;pending=null;confirm.replaceChildren();if(dialog.open) (p?.from?.isConnected?p.from:banRefresh).focus()}
  function ask(b,from){
    const error=el('p',{class:'adminError',role:'alert'})
    const cancel=el('button',{type:'button',text:'Cancel'}), go=el('button',{type:'button',class:'danger',text:'Unban'})
    pending={b,from}
    cancel.onclick=()=>confirm.close()
    go.onclick=async()=>{
      if(go.disabled) return
      const mine=gen, mineAsk=pending
      go.disabled=true;go.textContent='Removing…';error.textContent=''
      const r=await request({op:'unban',id:b.id,uid:b.uid,ip:b.ip,name:b.name})
      if(mine!==gen || pending!==mineAsk || !confirm.open) return
      if(r.error){go.disabled=false;go.textContent='Unban';error.textContent=r.error;return}
      pending={from:null};confirm.close()
      await loadBans('Ban removed.')
      banRefresh.focus()
    }
    confirm.replaceChildren(el('h2',{id:'adminConfirmTitle',text:'Remove this ban?'}),
      el('div',{id:'adminConfirmBody'},el('p',{},...targets(b).flatMap(([k,v],i)=>[i?el('br'):null,`${k}: `,el('bdi',{text:v})]).filter(Boolean)),
        el('p',{text:'They can connect again right away. This cannot be undone; ban them again if needed.'})),
      error,el('div',{class:'adminButtons'},cancel,go))
    confirm.showModal()
    cancel.focus()
  }

  // ---- Groups
  const groupStatus=el('p',{class:'adminStatus',role:'status'})
  const groupRefresh=el('button',{type:'button',text:'Refresh'})
  groupRefresh.onclick=()=>loadGroups()
  const groupBody=el('div',{class:'adminGroups'})
  panels.groups.append(el('div',{class:'adminTools'},groupRefresh,groupStatus),groupBody)
  async function loadGroups(){
    const mine=gen
    groupRefresh.disabled=true;groupStatus.textContent='Loading groups…'
    panels.groups.setAttribute('aria-busy','true')
    const r=await request({op:'groups'})
    if(mine!==gen) return
    groupRefresh.disabled=false;panels.groups.removeAttribute('aria-busy')
    data.groups=r.error?{error:r.error}:r.value
    renderGroups()
  }
  const TYPE={regular:'',template:'Template',query:'ServerQuery',other:'Other'}
  function groupList(label,list,error){
    const head=el('h3',{text:label})
    if(error) return [head,el('p',{class:'adminError',role:'alert',text:error})]
    if(!list?.length) return [head,el('p',{class:'adminEmpty',text:'None reported.'})]
    const regular=list.filter(g=>g.type==='regular'), other=list.filter(g=>g.type!=='regular')
    const row=g=>el('li',{},el('bdi',{class:'adminGroupName',text:g.name}),el('span',{class:'adminMeta',text:[TYPE[g.type],`ID ${g.id}`,g.saved?'':'membership not saved'].filter(Boolean).join(' · ')}))
    return [head,el('ul',{class:'adminGroupList','aria-label':label},...regular.map(row)),
      other.length && el('details',{},el('summary',{text:`${other.length} template and ServerQuery group${other.length>1?'s':''}`}),el('ul',{class:'adminGroupList'},...other.map(row)))]
  }
  function renderGroups(){
    const d=data.groups
    groupBody.replaceChildren()
    if(!d){groupStatus.textContent='';return}
    if(d.error){groupStatus.textContent='';return groupBody.append(el('p',{class:'adminError',role:'alert',text:d.error}))}
    groupStatus.textContent=`${d.members.length} ${d.members.length===1?'person':'people'} online · checked ${new Date(d.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`
    const people=el('ul',{class:'adminPeople','aria-label':'People online and their groups'},...d.members.map(m=>el('li',{},
      el('div',{class:'adminPerson'},el('bdi',{text:m.name}),m.self && el('span',{class:'adminYou',text:'You'})),
      el('div',{class:'adminChips'},...(m.groups.length?m.groups.map(g=>el('span',{class:'adminChip',text:g})):[el('span',{class:'adminMeta',text:'No server groups'})])),
      el('div',{class:'adminMeta'},m.channelGroup?`${m.channelGroup} in `:'In ',el('bdi',{text:m.channel||'an unknown channel'}),m.source==='announced'?' · as announced on join':''))))
    groupBody.append(
      el('div',{class:'adminColumns'},el('div',{},...groupList('Server groups',d.serverGroups,d.errors.serverGroups)),el('div',{},...groupList('Channel groups',d.channelGroups,d.errors.channelGroups))),
      el('h3',{text:'People online'}),...d.notes.map(n=>el('p',{class:'adminHint',text:n})),people)
  }

  // ---- Privilege key: typed, used once, never stored. The field is emptied
  // as soon as the request is made, whatever the answer.
  const key=el('input',{id:'adminKey',type:'password',required:true,maxLength:256,autocomplete:'off',spellcheck:false,autocapitalize:'off','aria-describedby':'adminKeyHelp'})
  const keySend=el('button',{class:'primary',text:'Use key'})
  const keyError=el('p',{class:'adminError',role:'alert'}), keyDone=el('p',{class:'adminDone',role:'status'})
  const keyForm=el('form',{id:'adminKeyForm',class:'adminForm',autocomplete:'off'},
    el('label',{},'Privilege key',key),
    el('p',{id:'adminKeyHelp',class:'adminHint',text:'A one-time key from a server administrator adds you to a server or channel group. Soundstage sends it once and never saves it.'}),
    keyError,keyDone,el('div',{class:'adminButtons'},keySend))
  panels.key.append(keyForm)
  function resetKey(){key.value='';keyError.textContent='';keyDone.textContent='';keySend.disabled=false;keySend.textContent='Use key'}
  keyForm.onsubmit=async e=>{
    e.preventDefault()
    if(keySend.disabled) return
    const token=key.value
    key.value=''
    keyError.textContent='';keyDone.textContent=''
    if(!token.trim()){keyError.textContent='Paste a privilege key.';key.focus();return}
    const mine=gen
    keySend.disabled=true;keySend.textContent='Checking…'
    const r=await request({op:'redeem',token})
    if(mine!==gen) return
    keySend.disabled=false;keySend.textContent='Use key'
    if(r.error){keyError.textContent=r.error;key.focus();return}
    data.bans=null;data.groups=null
    keyDone.textContent='Key accepted.'+(r.value.groups?.length?` Your server groups: ${r.value.groups.join(', ')}.`:'')
  }

  // ---- Session
  document.body.append(dialog,confirm)
  new MutationObserver(()=>{if(main.hidden){if(confirm.open) confirm.close();if(dialog.open) dialog.close()}}).observe(main,{attributes:true,attributeFilter:['hidden']})
  api.listen((kind,value)=>{
    if(kind==='state'){server=value.server;if(dialog.open) where.textContent=server}
    else if(kind==='ended'){if(confirm.open) confirm.close();if(dialog.open) dialog.close()}
  })
  select('bans',false)
  return {open:show}
}
