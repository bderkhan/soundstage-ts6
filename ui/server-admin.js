// Server tools: server info with the name, welcome message and server icon,
// server and channel groups (with group icons), the ban list (with
// complaints beside it), privilege keys (create, copy, delete), invite
// (temporary) passwords, redeeming a privilege key, and clips and files, in
// one dialog opened from the server menu (click the server name: Server
// tools…). A plain opening always starts on Server info, which shows what the
// server announced even when its details are refused; deep links
// (openServerTools(tab)) go straight to their tab. Each list is asked for
// when its tab is first shown in an open dialog or on Refresh, never on
// roster updates or in the background. Only admins see People.
import {directoryPage,personAvatar,lastSeen,leaveMessage,queuedRead} from './offline-messages.js'
import {denialFrom} from './denial.js'
import {icon} from './icons.js'
import {mountClipAccess} from './clip-access.js'
import {openIconPicker,openGroupIcons} from './ts-icons.js'
import {openComplaints} from './profile-depth.js'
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

// Server tools from anywhere (the server menu, a clip toast, a first-connect
// ask): no tab = Server info; a tab id goes straight there.
let instance=null
export const openServerTools=tab=>instance?.openTab(tab)

export function createServerAdmin({api}){
  const main=document.querySelector('main')
  let server='', serverIcon=0, tab='info', gen=0, timer=null, returnTo=null
  const data={bans:null,groups:null}
  let state=null, admin=false
  const refused=r=>denialFrom(r,{server})
  const refuse=(out,r)=>out.replaceChildren(refused(r))
  const request=arg=>api.request('serverAdmin',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))

  // ---- Dialog shell with tabs. No header button: the server menu opens it
  // (Wave 029, Discord audit §2), so the server name keeps the width.
  const dialog=el('dialog',{id:'adminDialog','aria-labelledby':'adminTitle'})
  const title=el('h2',{id:'adminTitle',text:'Server tools'}), where=el('bdi',{id:'adminServer'})
  const close=el('button',{type:'button',class:'adminClose','aria-label':'Close server tools',text:'×'})
  close.onclick=()=>dialog.close()
  const tabs={}, panels={}
  const tablist=el('div',{role:'tablist','aria-label':'Server tools'})
  for(const [id,label] of [['info','Server info'],['people','People'],['groups','Groups'],['bans','Bans'],['keys','Privilege keys'],['invites','Invite passwords'],['key','Redeem key'],['clips','Clips and files']]){
    tabs[id]=el('button',{type:'button',role:'tab',id:'adminTab-'+id,'aria-controls':'adminPanel-'+id,text:label})
    panels[id]=el('section',{role:'tabpanel',id:'adminPanel-'+id,'aria-labelledby':'adminTab-'+id,tabindex:'0',class:'adminPanel'})
    tabs[id].onclick=()=>select(id,true)
    if(id!=='people') tablist.append(tabs[id])
  }
  tablist.onkeydown=e=>{
    const order=Object.keys(tabs).filter(k=>tabs[k].isConnected), i=order.indexOf(tab)
    const next=e.key==='ArrowRight'?order[(i+1)%order.length]:e.key==='ArrowLeft'?order[(i-1+order.length)%order.length]:e.key==='Home'?order[0]:e.key==='End'?order.at(-1):null
    if(!next) return
    e.preventDefault();select(next,true)
  }
  dialog.append(el('div',{class:'adminHead'},el('div',{},title,where),close),tablist,...Object.values(panels))
  // "Clips and files" (ui/clip-access.js): read when the tab is shown.
  const clips=mountClipAccess(panels.clips,api)

  function select(id,focus){
    if(id==='people' && !admin) id='info'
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
    if(id==='people'){
      if(!directory) searchPeople()
      else if(person) showPerson(person)
    }
    if(id==='groups' && !data.groups && !groupRefresh.disabled) loadGroups()
    if(id==='keys' && !data.keys && !keys.refresh.disabled) loadKeys()
    if(id==='invites' && !data.invites && !invites.refresh.disabled) loadInvites()
    if(id==='info' && !data.info && !info.refresh.disabled) loadInfo()
    if(id==='clips') clips.show()
  }
  // Always a fresh start on Server info unless a tab is asked for (never a
  // sensitive tab left over from earlier or from another server).
  function show(want='info'){
    if(!main.dataset.live) return
    if(dialog.open){ if(tabs[want] && want!==tab) select(want,true); return }
    tab=tabs[want]?want:'info'
    // Focus goes back where it came from (the server name after its menu).
    const from=document.activeElement
    returnTo=from && from!==document.body && !dialog.contains(from) ? from : null
    gen++
    data.bans=null;data.groups=null;data.keys=null;data.invites=null;data.info=null
    // Answers to an earlier opening are dropped; start from a clean state.
    banRefresh.disabled=groupRefresh.disabled=addSend.disabled=false;addSend.textContent='Add ban'
    for(const p of Object.values(panels)) p.removeAttribute('aria-busy')
    addForm.hidden=true;addToggle.setAttribute('aria-expanded','false');addError.textContent=''
    where.textContent=server
    renderBans();renderGroups();resetKey();resetPro()
    dialog.showModal()
    select(tab,true)
    clearInterval(timer)
    // Local countdown only; nothing is asked of the server.
    timer=setInterval(()=>{for(const n of panels.bans.querySelectorAll('[data-ends]')) n.textContent=remaining({permanent:false,ends:Number(n.dataset.ends)})},15000)
  }
  dialog.onclose=()=>{
    gen++;clearInterval(timer)
    if(confirm.open) confirm.close()
    // Keys and passwords shown in this dialog are dropped with it.
    resetKey();resetPro();clips.reset();resetPeople()
    data.groups=null; renderGroups()
    const back=returnTo; returnTo=null
    if(!main.dataset.live || document.activeElement!==document.body) return
    if(back?.isConnected && back.checkVisibility?.()) back.focus()
    else $('server')?.focus()
  }

  // ---- People. Keep the result list (including scroll) when drilling in.
  const narrow=matchMedia('(max-width:1000px),(max-height:640px)')
  const query=el('input',{class:'oa-input',type:'search','data-sensitive':'uid',maxLength:64,autocomplete:'off',spellcheck:false,placeholder:'Name, unique ID or database ID','aria-label':'Search people'})
  const search=el('form',{class:'dir__q'},query,el('button',{text:'Search'}))
  const caption=el('span'), count=el('span',{role:'status'}), hint=el('div',{class:'dir__cap'})
  const results=el('div',{class:'dir__list'}), detail=el('div',{class:'pd'})
  const more=el('button',{type:'button',text:'Show more',hidden:true}), issue=el('div')
  const listing=el('div',{class:'dir'},search,el('div',{class:'dir__cap'},caption,count),results,hint,issue,more)
  panels.people.append(listing,detail)
  let directory=null, person=null, selectedRow=null, presence=null
  function resetPeople(){
    directory=person=selectedRow=presence=null
    results.replaceChildren(); detail.replaceChildren(); hint.replaceChildren(); issue.replaceChildren()
    query.value=''; count.textContent=''; more.hidden=true; panels.people.classList.remove('drilled')
  }
  function updatePresence(){
    if(!directory) return
    caption.textContent=`Everyone who has ever joined ${server} · name, unique ID or database ID`
    const rooms=new Map(state.channels.map(c=>[c.id,c.name])), here=new Map(state.people.map(p=>[p.uid,rooms.get(p.channel)]))
    const partial=state.channels.some(c=>c.roster==='unknown' || c.roster==='hidden')
    for(const {p,where} of directory.rows.values()){
      const live=here.has(p.uid), title=live?'Here now':partial?'Presence unknown':'Not here now'
      const note=live?here.get(p.uid) || '':`last seen ${lastSeen(p.lastSeen)}`
      const text=title+' · '+note
      if(where.title!==text){
        where.title=text; where.classList.toggle('is-here',live)
        where.replaceChildren(title,el('br'),el('bdi',{text:note}))
      }
      if(p===person && presence && presence.textContent!==text) presence.textContent=text
    }
  }
  async function searchPeople(append=false){
    if(!append){
      const q=query.value.trim()
      resetPeople(); query.value=q
      directory={query:q,start:0,rows:new Map(),names:new Map()}
    }
    const d=directory, current=()=>dialog.open && admin && d===directory
    more.disabled=true; issue.replaceChildren(); count.textContent='Searching…'; updatePresence()
    const page=await directoryPage(api,d.query,d.start,current)
    if(!page) return
    d.start=page.start; more.disabled=false; more.hidden=!page.more; more.textContent=page.error?'Try again':'Show more'
    if(page.error) refuse(issue,page.error)
    let firstNew
    for(const p of page.entries){
      if(d.rows.has(p.dbid)) continue
      const where=el('span',{class:'wh'})
      const row=el('button',{type:'button',class:'dir__r','aria-pressed':'false'},personAvatar(p),el('b',{},el('span',{text:p.name,dir:'auto'})),
        el('small',{'data-sensitive':'uid',text:`Unique ID …${p.uid.slice(-4)} · database ${p.dbid}`}),where)
      row.onclick=()=>showPerson(p,true)
      d.rows.set(p.dbid,{p,row,where}); results.append(row); firstNew??=row
      d.names.set(p.name,(d.names.get(p.name) ?? 0)+1)
    }
    count.textContent=page.error && !d.rows.size?'':`${d.rows.size} ${page.more?'shown':'found'}`
    const dup=[...d.names].find(([,n])=>n>1)
    if(dup) hint.replaceChildren(dup[1]===2?'Two':String(dup[1]),' people are called ',el('bdi',{text:dup[0]}),'. The unique ID is what tells them apart.')
    if(!person && firstNew && tab==='people' && !narrow.matches) showPerson(d.rows.values().next().value.p)
    else updatePresence()
    if(append && firstNew) firstNew.focus()
  }
  search.onsubmit=e=>{e.preventDefault(); searchPeople()}
  more.onclick=()=>searchPeople(true)
  const back=el('button',{type:'button',class:'pd__back'},icon('arrowLeft'),'People')
  back.onclick=()=>{ panels.people.classList.remove('drilled'); selectedRow?.focus() }
  panels.people.onkeydown=e=>{
    if(e.key==='Escape' && narrow.matches && panels.people.classList.contains('drilled')){
      e.preventDefault(); e.stopPropagation(); back.click()
    }
  }
  function showPerson(p,drill=false){
    person=p
    selectedRow?.setAttribute('aria-pressed','false')
    selectedRow=directory.rows.get(p.dbid).row; selectedRow.setAttribute('aria-pressed','true')
    presence=el('small')
    const groups=el('div',{class:'pd__grp',text:'Loading…'}), actions=el('div',{class:'pd__act'})
    const mail=el('button',{type:'button'},icon('mail'),'Leave a message'), ban=el('button',{type:'button'},icon('ban'),'Ban…')
    mail.onclick=()=>leaveMessage(p)
    ban.onclick=()=>{ select('bans',true); uid.value=p.uid; reason.value=''; length.value='3600'; toggleAdd(true) }
    if(!state.people.some(x=>x.id===state.self && x.uid===p.uid)) actions.append(mail,ban)
    const facts=[['Unique ID',el('code',{'data-sensitive':'uid',text:p.uid,dir:'ltr'}),copyButton(p.uid,'Copy unique ID')],['Database ID',p.dbid],
      ['First joined',p.created?new Date(p.created).toLocaleDateString([],{dateStyle:'medium'}):'Unknown'],['Visits',String(p.connections)]]
    detail.replaceChildren(back,el('div',{class:'pd__who'},personAvatar(p),el('b',{text:p.name,dir:'auto'}),presence),
      el('dl',{},...facts.flatMap(([k,...v])=>[el('dt',{text:k}),el('dd',{},...v)])),el('h5',{text:'Server groups'}),groups,actions)
    updatePresence(); detail.scrollTop=0
    if(drill && narrow.matches){ panels.people.classList.add('drilled'); back.focus() }
    personGroups(p,groups)
  }
  // The same membership change from a person's chips or a group's list.
  // Leaving your own group may also give up the right to rejoin it.
  async function membership({group,dbid,uid,member},from,box,error,reload){
    const run=()=>request({op:'groupMember',group:group.id,dbid,uid,member})
    const after=async()=>{
      data.groups=null
      if(admin && dialog.open && box.isConnected) await reload()
    }
    if(!member && state.people.some(p=>p.id===state.self && p.uid===uid)){
      askDelete({title:'Leave this group?',detail:[el('bdi',{text:group.name})],label:'Leave group',from,run,after,
        effect:'You lose its permissions. You may need another admin to add you back.'})
      return
    }
    box.inert=true; error.replaceChildren()
    const result=await run()
    if(result.error) refuse(error,result)
    else await after()
    box.inert=false
  }
  async function personGroups({dbid,uid},box){
    const current=()=>admin && dialog.open && box.isConnected
    const r=await queuedRead(api,{op:'personGroups',dbid,uid},current,'serverAdmin')
    if(!current()) return
    if(r.error) return refuse(box,r)
    const {groups,available}=r.value, error=el('div')
    const change=(group,member,from)=>membership({group,dbid,uid,member},from,box,error,()=>personGroups({dbid,uid},box))
    box.replaceChildren()
    for(const g of groups){
      const remove=el('button',{type:'button',class:'pd__remove','aria-label':`Remove from ${g.name}`},icon('close'))
      remove.onclick=()=>change(g,false,remove)
      box.append(el('span',{class:'chip'},el('bdi',{text:g.name}),remove))
    }
    if(!groups.length) box.append(el('span',{class:'adminMeta',text:'No server groups'}))
    const choices=available.filter(g=>!groups.some(x=>x.id===g.id))
    if(choices.length){
      const add=el('button',{type:'button',class:'add'},icon('plus'),'Add')
      const pick=el('select',{'aria-label':'Server group',hidden:true},...choices.map(g=>new Option(g.name,g.id)))
      add.onclick=()=>{
        if(!pick.hidden) return change(choices[pick.selectedIndex],true,add)
        pick.hidden=false; pick.focus()
      }
      box.append(pick,add)
    }
    box.append(error)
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
    if(r.error){refuse(addError,r);return}
    uid.value='';reason.value='';toggleAdd(false)
    await loadBans(`Banned ${r.value.uid}.`)
  }
  // Complaints sit beside the bans as their own action: the server answers
  // them separately, so a refused or unloaded ban list never hides them.
  const complaints=el('button',{type:'button',id:'adminComplaints',text:'Complaints…','aria-haspopup':'dialog'})
  complaints.onclick=()=>openComplaints()
  panels.bans.append(el('div',{class:'adminTools'},banRefresh,addToggle,complaints,banStatus),addForm,banError,banList)

  async function loadBans(done){
    const mine=gen
    banRefresh.disabled=true;banError.textContent='';banStatus.textContent='Loading bans…'
    panels.bans.setAttribute('aria-busy','true')
    const r=await request({op:'bans'})
    if(mine!==gen) return
    banRefresh.disabled=false;panels.bans.removeAttribute('aria-busy')
    data.bans=r.error?r:r.value
    renderBans(done)
  }
  function renderBans(done){
    const d=data.bans
    banList.replaceChildren()
    if(!d){banStatus.textContent='';banError.textContent='';return}
    if(d.error){banStatus.textContent='';refuse(banError,d);return}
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
  confirm.onclose=()=>{const p=pending;pending=null;confirm.replaceChildren();if(dialog.open) (p?.from?.isConnected && !p.from.closest('[hidden]')?p.from:tabs[tab]).focus()}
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
      if(r.error){go.disabled=false;go.textContent='Unban';refuse(error,r);return}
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
  const groupIcons=el('button',{type:'button',id:'adminGroupIcons',text:'Group icons…','aria-haspopup':'dialog'})
  groupIcons.onclick=()=>openGroupIcons()
  panels.groups.append(el('div',{class:'adminTools'},groupRefresh,groupIcons,groupStatus),groupBody)
  async function loadGroups(){
    const mine=gen
    groupRefresh.disabled=true;groupStatus.textContent='Loading groups…'
    panels.groups.setAttribute('aria-busy','true')
    const r=await request({op:'groups'})
    if(mine!==gen) return
    groupRefresh.disabled=false;panels.groups.removeAttribute('aria-busy')
    data.groups=r.error?r:r.value
    renderGroups()
  }
  function groupActions(g){
    const controls=el('div',{class:'adminGroupTools'}), body=el('div')
    const action=(text,run)=>{
      const button=el('button',{type:'button',text})
      button.onclick=()=>run(button); controls.append(button)
    }
    const refresh=async()=>{
      keyTargets=null
      if(!newKeyForm.hidden) keys.open(false,false)
      await loadGroups()
      groupRefresh.focus()
    }
    function edit(copy){
      const input=el('input',{required:true,maxLength:30,autocomplete:'off',value:copy?'':g.name})
      const error=el('div'), cancel=el('button',{type:'button',text:'Cancel'}), save=el('button',{class:'primary',text:copy?'Copy group':'Rename'})
      const form=el('form',{class:'adminForm'},el('label',{},copy?'New group name':'Group name',input),
        copy && el('p',{class:'adminHint',text:'Copies its permissions. Members aren’t copied: add them after.'}),error,el('div',{class:'adminButtons'},cancel,save))
      cancel.onclick=()=>body.replaceChildren()
      form.onkeydown=e=>{ if(e.key==='Escape'){e.preventDefault(); e.stopPropagation(); cancel.click()} }
      form.onsubmit=async e=>{
        e.preventDefault()
        if(save.disabled) return
        const mine=gen, name=input.value.trim()
        save.disabled=true; error.replaceChildren()
        const r=await request(copy?{op:'copyGroup',from:g.id,name}:{op:'renameGroup',group:g.id,name})
        if(mine!==gen || !dialog.open) return
        save.disabled=false
        if(r.error) return refuse(error,r)
        await refresh()
      }
      body.replaceChildren(form); input.select(); input.focus()
    }
    async function members(){
      const box=el('div',{text:'Loading members…'})
      body.replaceChildren(box)
      const current=()=>box.isConnected && admin && dialog.open
      const r=await queuedRead(api,{op:'groupMembers',group:g.id},current,'serverAdmin')
      if(!current()) return
      if(r.error) return refuse(box,r)
      const {members:list,total}=r.value
      const add=el('button',{type:'button',text:'Add via People…'})
      add.onclick=()=>{ select('people',true); back.click(); query.focus() }
      box.replaceChildren(el('div',{class:'adminMeta',text:`${total} member${total===1?'':'s'}`}),add)
      for(const {name,dbid,uid} of list){
        const remove=el('button',{type:'button',text:'Remove',disabled:!uid}), error=el('div')
        remove.onclick=()=>membership({group:g,dbid,uid,member:false},remove,box,error,members)
        box.append(el('div',{class:'adminGroupMember'},el('div',{},el('bdi',{text:name}),el('div',{class:'adminMeta','data-sensitive':'uid',text:`…${uid.slice(-4)} · database ${dbid}`})),remove),error)
      }
    }
    function remove(from){
      // Never force on the first confirmation. 2567 is the server's check,
      // not an assumption based on a potentially stale member list.
      let force=false
      askDelete({title:'Delete this group?',detail:[el('bdi',{text:g.name})],effect:'This can’t be undone.',label:'Delete',from,after:refresh,
        run:async()=>{
          const confirmed=force, mine=pending
          force=false // A failed force attempt needs a fresh warning on retry.
          const result=await request({op:'deleteGroup',group:g.id,name:g.name,force:confirmed})
          if(result.detail?.code!==2567 || confirmed) return result
          const current=()=>dialog.open && confirm.open && pending===mine
          const r=await queuedRead(api,{op:'groupMembers',group:g.id},current,'serverAdmin')
          if(!current()) return result
          if(r.error) return r
          force=true
          const n=r.value.total
          return {error:`${g.name} has ${n} member${n===1?'':'s'}. They lose its permissions.`,detail:result.detail,confirm:'Delete anyway'}
        }})
    }
    action('Members',members); action('Copy group…',()=>edit(true)); action('Rename',()=>edit(false)); action('Delete',remove)
    return el('div',{class:'adminGroupEdit'},controls,body)
  }
  const TYPE={regular:'',template:'Template',query:'ServerQuery',other:'Other'}
  function groupList(label,list,error){
    const head=el('h3',{text:label})
    if(error) return [head,refused({error})]
    if(!list?.length) return [head,el('p',{class:'adminEmpty',text:'None reported.'})]
    const regular=list.filter(g=>g.type==='regular'), other=list.filter(g=>g.type!=='regular')
    const row=g=>el('li',{},el('bdi',{class:'adminGroupName',text:g.name}),el('span',{class:'adminMeta',text:[TYPE[g.type],`ID ${g.id}`,g.saved?'':'membership not saved'].filter(Boolean).join(' · ')}),
      admin && label==='Server groups' && g.type==='regular' && groupActions(g))
    return [head,el('ul',{class:'adminGroupList','aria-label':label},...regular.map(row)),
      ...other.length?[el('details',{},el('summary',{text:`${other.length} template and ServerQuery group${other.length>1?'s':''}`}),el('ul',{class:'adminGroupList'},...other.map(row)))]:[]]
  }
  function renderGroups(){
    const d=data.groups
    groupBody.replaceChildren()
    if(!d){groupStatus.textContent='';return}
    if(d.error){groupStatus.textContent='';return refuse(groupBody,d)}
    groupStatus.textContent=`${d.members.length} ${d.members.length===1?'person':'people'} online · checked ${new Date(d.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`
    const people=el('ul',{class:'adminPeople','aria-label':'People online and their groups'},...d.members.map(m=>el('li',{},
      el('div',{class:'adminPerson'},el('bdi',{text:m.name}),m.self && el('span',{class:'adminYou',text:'You'})),
      el('div',{class:'adminChips'},...(m.groups.length?m.groups.map(g=>el('span',{class:'adminChip',text:g})):[el('span',{class:'adminMeta',text:'No server groups'})])),
      el('div',{class:'adminMeta'},m.channelGroup?`${m.channelGroup} in `:'In ',el('bdi',{text:m.channel||'an unknown channel'}),m.source==='announced'?' · as announced on join':''))))
    groupBody.append(
      el('div',{class:'adminColumns'},el('div',{},...groupList('Server groups',d.serverGroups,d.errors.serverGroups)),el('div',{},...groupList('Channel groups',d.channelGroups,d.errors.channelGroups))),
      el('h3',{text:'People online'}),...d.notes.map(n=>n.startsWith('Showing the first ')?el('p',{class:'adminHint',text:n}):refused({error:n})),people)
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
    if(r.error){refuse(keyError,r);key.focus();return}
    data.bans=null;data.groups=null
    keyDone.textContent='Key accepted.'+(r.value.groups?.length?` Your server groups: ${r.value.groups.join(', ')}.`:'')
  }

  // ---- Shared by the Server Tools Pro tabs
  const checked=at=>` · checked ${new Date(at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`
  const masked=secret=>secret.length>10?`${secret.slice(0,6)}…${secret.slice(-2)}`:'••••••'
  const copyLive=el('p',{class:'adminSrOnly',role:'status'})
  // One click copies the full secret; it is never shown in a notice.
  function copyButton(value,label){
    const b=el('button',{type:'button',class:'adminCopy',text:'Copy','aria-label':label})
    b.onclick=()=>{
      let done=false
      const put=e=>{e.clipboardData.setData('text/plain',value);e.preventDefault();e.stopImmediatePropagation();done=true}
      document.addEventListener('copy',put,true)
      try{document.execCommand('copy')}catch{/* fall through */}
      document.removeEventListener('copy',put,true)
      const show=ok=>{clearTimeout(b.reset);b.textContent=ok?'Copied':'Copy failed';b.dataset.state=ok?'copied':'failed';copyLive.textContent=ok?'Copied to the clipboard.':'Copy failed. Select the text and press Ctrl+C.'
        b.reset=setTimeout(()=>{b.textContent='Copy';delete b.dataset.state},1600)}
      if(done) return show(true)
      navigator.clipboard?.writeText(value).then(()=>show(true),()=>show(false)) ?? show(false)
    }
    return b
  }
  // A created secret, shown once with its Copy button until the tab reloads or the dialog closes.
  function secretBox(label,value,note){
    return el('div',{class:'adminSecret',role:'status'},el('span',{class:'adminKey',text:label}),el('code',{class:'adminSecretValue',text:value}),copyButton(value,`Copy ${label.toLowerCase()}`),note && el('span',{class:'adminMeta',text:note}))
  }
  // Delete confirmation for a key or password, in the same alert dialog as Unban.
  function askDelete({title,detail,effect,label,run,from,after}){
    const error=el('p',{class:'adminError',role:'alert'})
    const cancel=el('button',{type:'button',text:'Cancel'}), go=el('button',{type:'button',class:'danger',text:label})
    pending={from}
    cancel.onclick=()=>confirm.close()
    go.onclick=async()=>{
      if(go.disabled) return
      const mine=gen, mineAsk=pending
      go.disabled=true;go.textContent=label==='Leave group'?'Leaving…':'Deleting…';error.textContent=''
      const r=await run()
      if(mine!==gen || pending!==mineAsk || !confirm.open) return
      if(r.error){
        go.disabled=false; go.textContent=r.confirm || label; refuse(error,r)
        if(r.confirm) cancel.focus()
        return
      }
      pending={from:null};confirm.close()
      await after()
    }
    confirm.replaceChildren(el('h2',{id:'adminConfirmTitle',text:title}),el('div',{id:'adminConfirmBody'},el('p',{},...detail),el('p',{text:effect})),error,el('div',{class:'adminButtons'},cancel,go))
    confirm.showModal()
    cancel.focus()
  }
  function proTab(id,{refresh='Refresh',create,createLabel}={}){
    const t={status:el('p',{class:'adminStatus',role:'status'}),error:el('p',{class:'adminError',role:'alert'}),done:el('div',{class:'adminCreated'}),body:el('div',{class:'adminProBody'}),
      refresh:el('button',{type:'button',text:refresh})}
    if(create){
      t.toggle=el('button',{type:'button',text:createLabel,'aria-expanded':'false','aria-controls':create.id})
      t.form=create
      t.open=(open,focus=true)=>{create.hidden=!open;t.toggle.setAttribute('aria-expanded',String(open));if(!focus) return;if(open) create.querySelector('select,input')?.focus();else t.toggle.focus()}
      t.toggle.onclick=()=>t.open(create.hidden)
      create.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();t.open(false)}}
    }
    panels[id].append(...[el('div',{class:'adminTools'},t.refresh,t.toggle,t.status),t.form,t.error,t.done,t.body].filter(Boolean))
    return t
  }
  async function load(id,t,op,render,label){
    const mine=gen
    t.refresh.disabled=true;t.error.textContent='';t.status.textContent=label
    panels[id].setAttribute('aria-busy','true')
    const r=await request({op})
    if(mine!==gen) return
    t.refresh.disabled=false;panels[id].removeAttribute('aria-busy')
    data[id]=r.error?r:r.value
    if(r.error){t.status.textContent='';t.body.replaceChildren();refuse(t.error,r);return}
    render()
  }

  // ---- Privilege keys (admin): list, create for a server or channel group, copy, delete.
  const keyKind=el('select',{id:'adminNewKeyKind'},new Option('Server group','server'),new Option('Channel group in a channel','channel'))
  const keyGroup=el('select',{id:'adminNewKeyGroup',required:true})
  const keyChannel=el('select',{id:'adminNewKeyChannel'})
  const keyChannelRow=el('label',{hidden:true},'Channel',keyChannel)
  const keyDescription=el('input',{id:'adminNewKeyDescription',maxLength:200,autocomplete:'off'})
  const keyCreate=el('button',{class:'primary',id:'adminNewKeyCreate',text:'Create key'})
  const keyFormError=el('p',{class:'adminError',role:'alert'})
  const newKeyForm=el('form',{id:'adminNewKeyForm',class:'adminForm',hidden:true,autocomplete:'off'},
    el('div',{class:'adminRow'},el('label',{},'Grants',keyKind),el('label',{},'Group',keyGroup)),keyChannelRow,
    el('label',{},'Description (optional)',keyDescription),
    el('p',{class:'adminHint',text:'Whoever redeems the key joins this group. The key works once. Soundstage never saves keys; copy it now and share it privately.'}),
    keyFormError,el('div',{class:'adminButtons'},keyCreate))
  const keys=proTab('keys',{create:newKeyForm,createLabel:'Create key…'})
  let keyTargets=null
  function fillKeyGroups(){
    const list=keyTargets?.[keyKind.value==='server'?'serverGroups':'channelGroups'] ?? []
    keyGroup.replaceChildren(...list.map(g=>new Option(g.name,g.id)))
    keyChannelRow.hidden=keyKind.value!=='channel'
    keyGroup.disabled=!list.length
    const missing=keyTargets?.errors?.[keyKind.value==='server'?'serverGroups':'channelGroups']
    if(missing) refuse(keyFormError,{error:missing})
    else keyFormError.textContent=keyTargets && !list.length?'No regular groups of this kind are available.':''
  }
  keyKind.onchange=fillKeyGroups
  keys.toggle.addEventListener('click',async()=>{
    if(newKeyForm.hidden || keyTargets) return
    const mine=gen
    keyCreate.disabled=true;keyFormError.textContent='Loading groups…'
    const r=await request({op:'keyTargets'})
    if(mine!==gen) return
    keyCreate.disabled=false
    if(r.error){refuse(keyFormError,r);return}
    keyTargets=r.value
    keyChannel.replaceChildren(...r.value.channels.map(c=>new Option('\u2003'.repeat(Math.min(c.depth,6))+c.name,c.id)))
    fillKeyGroups()
  })
  newKeyForm.onsubmit=async e=>{
    e.preventDefault()
    if(keyCreate.disabled) return
    const arg={op:'addPrivilegeKey',kind:keyKind.value,group:keyGroup.value,description:keyDescription.value}
    if(arg.kind==='channel') arg.channel=keyChannel.value
    keyDescription.value=''
    const mine=gen
    keyFormError.textContent='';keyCreate.disabled=true;keyCreate.textContent='Creating…'
    const r=await request(arg)
    if(mine!==gen) return
    keyCreate.disabled=false;keyCreate.textContent='Create key'
    if(r.error){refuse(keyFormError,r);return}
    keys.open(false)
    keys.done.replaceChildren(secretBox('New privilege key',r.value.token,'Shown until you close Server tools.'))
    await loadKeys()
  }
  const loadKeys=()=>load('keys',keys,'privilegeKeys',renderKeys,'Loading privilege keys…')
  keys.refresh.onclick=()=>{keys.done.replaceChildren();void loadKeys()}
  function renderKeys(){
    const d=data.keys
    keys.body.replaceChildren()
    if(!d || d.error) return
    keys.status.textContent=(d.keys.length?`${d.keys.length} privilege key${d.keys.length>1?'s':''}`:'No privilege keys')+checked(d.at)
    if(!d.keys.length) return keys.body.append(el('p',{class:'adminEmpty',text:'There are no unused privilege keys on this server.'}))
    keys.body.append(el('ul',{class:'adminRows','aria-label':'Privilege keys'},...d.keys.map(k=>{
      const remove=el('button',{type:'button',class:'adminDelete',text:'Delete','aria-label':`Delete privilege key for ${k.group}`})
      remove.onclick=()=>askDelete({title:'Delete this privilege key?',detail:[`Grants ${k.group}`,k.channel?` in ${k.channel}`:'',`. Key ${masked(k.token)}.`],effect:'Nobody can redeem it afterwards. This cannot be undone.',label:'Delete key',from:remove,
        run:()=>request({op:'deletePrivilegeKey',token:k.token}),after:async()=>{keys.done.replaceChildren();await loadKeys();keys.status.textContent='Key deleted. '+keys.status.textContent;keys.refresh.focus()}})
      return el('li',{class:'adminRowItem'},
        el('div',{class:'adminRowMain'},el('div',{},el('span',{class:'adminChip',text:k.kind==='server'?'Server group':'Channel group'}),' ',el('bdi',{class:'adminGroupName',text:k.group}),k.channel && el('span',{class:'adminMeta'},' in ',el('bdi',{text:k.channel}))),
          el('div',{class:'adminMeta'},el('code',{class:'adminMasked',text:masked(k.token)}),k.description?' · ':'',k.description && el('bdi',{text:k.description}),k.created!==null?' · created '+clock(k.created):'')),
        el('div',{class:'adminRowActions'},copyButton(k.token,`Copy privilege key for ${k.group}`),remove))
    })))
  }

  // ---- Invite passwords: temporary server passwords with a lifetime.
  const TEMP=[[3600,'1 hour'],[86400,'24 hours'],[604800,'7 days']]
  const inviteLength=el('select',{id:'adminInviteLength'},...TEMP.map(([v,t])=>new Option(t,String(v))))
  inviteLength.value='86400'
  const inviteDescription=el('input',{id:'adminInviteDescription',maxLength:200,autocomplete:'off',required:true,placeholder:'Who it is for'})
  const inviteChannel=el('select',{id:'adminInviteChannel'})
  const invitePassword=el('input',{id:'adminInvitePassword',type:'password',maxLength:64,autocomplete:'new-password',spellcheck:false,placeholder:'Leave empty for a strong random one'})
  const inviteCreate=el('button',{class:'primary',id:'adminInviteCreate',text:'Create password'})
  const inviteFormError=el('p',{class:'adminError',role:'alert'})
  const inviteForm=el('form',{id:'adminInviteForm',class:'adminForm',hidden:true,autocomplete:'off'},
    el('div',{class:'adminRow'},el('label',{},'Works for',inviteLength),el('label',{},'Description',inviteDescription)),
    el('label',{},'Lands in',inviteChannel),el('label',{},'Password (optional)',invitePassword),
    el('p',{class:'adminHint',text:'Anyone with this password can join while it lasts, even if the server has its own password. Soundstage never saves it.'}),
    inviteFormError,el('div',{class:'adminButtons'},inviteCreate))
  const invites=proTab('invites',{create:inviteForm,createLabel:'Create password…'})
  function fillInviteChannels(){
    const keep=inviteChannel.value
    inviteChannel.replaceChildren(new Option('Default channel',''),...(data.invites?.channels ?? []).filter(c=>!c.locked).map(c=>new Option('\u2003'.repeat(Math.min(c.depth,6))+c.name,c.id)))
    inviteChannel.value=[...inviteChannel.options].some(o=>o.value===keep)?keep:''
  }
  inviteForm.onsubmit=async e=>{
    e.preventDefault()
    if(inviteCreate.disabled) return
    const arg={op:'addTempPassword',seconds:Number(inviteLength.value),description:inviteDescription.value,channel:inviteChannel.value,password:invitePassword.value}
    // Cleared as soon as the request is made, whatever the answer.
    invitePassword.value='';inviteDescription.value=''
    const mine=gen
    inviteFormError.textContent='';inviteCreate.disabled=true;inviteCreate.textContent='Creating…'
    const r=await request(arg)
    if(mine!==gen) return
    inviteCreate.disabled=false;inviteCreate.textContent='Create password'
    if(r.error){refuse(inviteFormError,r);return}
    invites.open(false)
    invites.done.replaceChildren(secretBox('New invite password',r.value.password,`Works until ${clock(r.value.ends)}. Shown until you close Server tools.`))
    await loadInvites()
  }
  const loadInvites=()=>load('invites',invites,'tempPasswords',renderInvites,'Loading invite passwords…')
  invites.refresh.onclick=()=>{invites.done.replaceChildren();void loadInvites()}
  function renderInvites(){
    const d=data.invites
    invites.body.replaceChildren()
    if(!d || d.error) return
    fillInviteChannels()
    invites.status.textContent=(d.passwords.length?`${d.passwords.length} active password${d.passwords.length>1?'s':''}`:'No invite passwords')+checked(d.at)
    if(!d.passwords.length) return invites.body.append(el('p',{class:'adminEmpty',text:'No temporary passwords are active on this server.'}))
    invites.body.append(el('ul',{class:'adminRows','aria-label':'Invite passwords'},...d.passwords.map(p=>{
      const name=p.description || 'Unnamed invite'
      const remove=el('button',{type:'button',class:'adminDelete',text:'Delete','aria-label':`Delete invite password ${name}`})
      remove.onclick=()=>askDelete({title:'Delete this invite password?',detail:[name,` · ${masked(p.password)}`],effect:'It stops working at once. People already connected stay connected.',label:'Delete password',from:remove,
        run:()=>request({op:'deleteTempPassword',password:p.password}),after:async()=>{invites.done.replaceChildren();await loadInvites();invites.status.textContent='Password deleted. '+invites.status.textContent;invites.refresh.focus()}})
      const left=p.ends!==null?remaining({permanent:false,ends:p.ends}):'No end reported'
      return el('li',{class:'adminRowItem'},
        el('div',{class:'adminRowMain'},el('bdi',{class:'adminGroupName',text:name}),
          el('div',{class:'adminMeta'},el('code',{class:'adminMasked',text:masked(p.password)}),` · ${left}`,p.channel?' · lands in ':'',p.channel && el('bdi',{text:p.channel}),p.creator?' · by ':'',p.creator && el('bdi',{text:p.creator}))),
        el('div',{class:'adminRowActions'},copyButton(p.password,`Copy invite password ${name}`),remove))
    })))
  }
  invites.toggle.addEventListener('click',fillInviteChannels)

  // ---- Server info (the first tab): what the server announced, its welcome
  // and host message; the server icon and, behind Edit, the name and welcome
  // message for those allowed to change them (the server decides).
  const infoName=el('input',{id:'adminServerName',maxLength:64,autocomplete:'off',required:true})
  const infoWelcome=el('textarea',{id:'adminServerWelcome',rows:4,maxLength:1024})
  const infoSave=el('button',{class:'primary',id:'adminServerSave',text:'Save changes'})
  const infoError=el('p',{class:'adminError',role:'alert'}), infoDone=el('p',{class:'adminDone',role:'status'})
  const infoForm=el('form',{id:'adminServerForm',class:'adminForm',hidden:true,autocomplete:'off'},el('h3',{text:'Edit server'}),
    el('label',{},'Server name',infoName),el('label',{},'Welcome message',infoWelcome),
    el('p',{class:'adminHint',text:'Needs server admin permissions; the server refuses anyone else.'}),infoError,infoDone,el('div',{class:'adminButtons'},infoSave))
  const info=proTab('info',{create:infoForm,createLabel:'Edit name and welcome…'})
  // The server icon picker (ui/ts-icons.js) asks the server when you pick.
  const iconButton=el('button',{type:'button',id:'adminServerIcon',text:'Server icon…','aria-haspopup':'dialog'})
  iconButton.onclick=()=>openIconPicker({kind:'server',name:server,icon:serverIcon})
  info.refresh.after(iconButton)
  const span=s=>{const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return d?`${d} d ${h} h`:h?`${h} h ${m} min`:`${m} min`}
  // Welcome and host messages use TeamSpeak BBCode ([URL]…[/URL], [B]…):
  // shown as plain text without the tags (still never markup or links).
  const plain=t=>String(t ?? '').replace(/\[\/?(?:url|b|i|u|s|color|size|center|left|right|img|hr)(?:=[^\]]*)?\]/gi,'').trim()
  function renderInfo(){
    const d=data.info
    info.body.replaceChildren()
    if(!d || d.error) return
    info.status.textContent=(d.source==='announced'?'As announced when you joined':'Server info')+checked(d.at)
    const facts=[['Name',d.name],['Version',d.version],['Platform',d.platform],['Uptime',d.uptime!=null?span(d.uptime):null],
      ['Slots',d.clients!=null && d.maxClients!=null?`${d.clients} of ${d.maxClients} used`+(d.reserved?` · ${d.reserved} reserved`:''):d.maxClients!=null?`${d.maxClients} slots`:null],
      ['Channels',d.channels!=null?String(d.channels):null],['Created',d.created?clock(d.created*1000):null]].filter(([,v])=>v!=null && v!=='')
    info.body.append(...[el('dl',{class:'adminFactsList'},...facts.flatMap(([k,v])=>[el('dt',{text:k}),el('dd',{},el('bdi',{text:v}))])),
      el('h3',{text:'Welcome message'}),el('p',{class:'adminWelcome',text:plain(d.welcome)||'No welcome message.'}),
      plain(d.hostMessage) && el('h3',{text:'Host message'}),plain(d.hostMessage) && el('p',{class:'adminWelcome',text:plain(d.hostMessage)}),
      // What the server refused, in its own words, after what it did say.
      ...d.notes.map(n=>refused({error:n}))].filter(Boolean))
    if(infoForm.hidden){ infoName.value=d.name ?? ''; infoWelcome.value=d.welcome ?? '' }
  }
  const loadInfo=()=>load('info',info,'serverInfo',renderInfo,'Loading server info…')
  info.refresh.onclick=()=>{infoDone.textContent='';infoError.textContent='';void loadInfo()}
  infoForm.onsubmit=async e=>{
    e.preventDefault()
    if(infoSave.disabled) return
    const d=data.info, arg={op:'editServer'}
    if(infoName.value!==(d?.name ?? '')) arg.name=infoName.value
    if(infoWelcome.value!==(d?.welcome ?? '')) arg.welcome=infoWelcome.value
    infoError.textContent='';infoDone.textContent=''
    if(arg.name===undefined && arg.welcome===undefined){infoError.textContent='Nothing changed.';return}
    const mine=gen
    infoSave.disabled=true;infoSave.textContent='Saving…'
    const r=await request(arg)
    if(mine!==gen) return
    infoSave.disabled=false;infoSave.textContent='Save changes'
    if(r.error){refuse(infoError,r);return}
    await loadInfo()
    infoDone.textContent=`Saved: ${r.value.changed.map(c=>c==='name'?'server name':'welcome message').join(' and ')}.`
  }

  function resetPro(){
    for(const t of [keys,invites,info]){t.status.textContent='';t.error.textContent='';t.done.replaceChildren();t.body.replaceChildren();t.refresh.disabled=false;t.open?.(false,false)}
    keyTargets=null;keyDescription.value='';keyFormError.textContent='';keyCreate.disabled=false;keyCreate.textContent='Create key'
    invitePassword.value='';inviteDescription.value='';inviteFormError.textContent='';inviteCreate.disabled=false;inviteCreate.textContent='Create password'
    infoName.value='';infoWelcome.value='';infoError.textContent='';infoDone.textContent='';infoSave.disabled=false;infoSave.textContent='Save changes'
  }

  // ---- Session
  document.body.append(dialog,confirm,copyLive)
  new MutationObserver(()=>{if(!main.dataset.live){if(confirm.open) confirm.close();if(dialog.open) dialog.close()}}).observe(main,{attributes:true,attributeFilter:['data-live']})
  api.listen((kind,value)=>{
    if(kind==='state'){
      state=value; server=value.server; serverIcon=value.serverIcon ?? 0
      if(dialog.open) where.textContent=server
      const allowed=value.rights?.admin===true
      if(admin!==allowed){
        admin=allowed
        if(admin) tabs.info.after(tabs.people)
        else {
          tabs.people.remove(); resetPeople()
          if(confirm.open && (tab==='groups' || tab==='people')) confirm.close()
          if(tab==='people') select('info',true)
        }
        if(dialog.open) renderGroups()
      }
      if(dialog.open && tab==='people') updatePresence()
    } else if(kind==='ended'){
      state=null; admin=false; tabs.people.remove(); resetPeople()
      if(confirm.open) confirm.close();if(dialog.open) dialog.close()
    }
  })
  select('info',false)
  // open(): Server info. openTab(id): that tab (deep links, e.g. 'clips').
  instance={open:()=>show(),openTab:id=>show(tabs[id]?id:'info')}
  return instance
}
