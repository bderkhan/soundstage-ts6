// Server tools, "Clips and files" (media-studio-contract-026 §7): who may
// share clips and delete channel files, read from and written to the
// server's own permissions through stage.serverClips (server-clips-admin.mjs).
// The switches show what the SERVER says now; nothing changes until an admin
// presses one, and every change is re-read from the server afterwards.
const SVG='http://www.w3.org/2000/svg'
const PATHS={
  refresh:'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5',
  arrow:'M5 12h14M12 5l7 7-7 7',
  check:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M16 9l-5.5 5.5L8 12',
  info:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 16v-4M12 8h.01',
  alert:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 8L12 12M12 16L12.01 16',
  clip:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2zM7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4',
}
function ic(name){
  const s=document.createElementNS(SVG,'svg'), p=document.createElementNS(SVG,'path')
  s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('aria-hidden','true'); s.setAttribute('class','ic ca-ic')
  p.setAttribute('d',PATHS[name]); s.append(p)
  return s
}
function el(tag,props={},...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v==null || v===false) continue
    if(k==='text') n.textContent=v
    else if(k==='class') n.className=v
    else if(k.startsWith('on') && typeof v==='function') n[k]=v
    else if(k in n && typeof v!=='string') n[k]=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  n.append(...kids.flat(Infinity).filter(k=>k!=null && k!==false && k!==''))
  return n
}
const clock=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
const GESTURE='Select the button again to continue.'
const POWER=25
const SHARE=[['Upload files','i_ft_file_upload_power','mkUpload'],['Create folders','i_ft_directory_create_power','mkdir']]
const DELETE=['Delete files','i_ft_file_delete_power']
const QUOTA='i_ft_quota_mb_upload_per_client'
const mbText=mb=>mb===-1?'No limit':mb==null?'Not set':mb>=1024 && mb%1024===0?`${mb/1024} GB`:`${mb} MB`
const call=(api,op,arg)=>api.serverClips(op,arg).then(r=>r && typeof r==='object'?r:{error:'Request failed.'},()=>({error:'Request failed.'}))

// A switch is a span[role=switch] (.oa-switch): Space/Enter and click.
function switchEl(id,label){
  const s=el('span',{class:'oa-switch',id,role:'switch','aria-checked':'false',tabIndex:0,'aria-label':label})
  s.onkeydown=e=>{ if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); s.click() } }
  return s
}
const setSwitch=(s,state,disabled)=>{
  s.setAttribute('aria-checked',state)
  s.setAttribute('aria-disabled',String(!!disabled))
  s.tabIndex=disabled?-1:0
}

// ---- The Server tools tab panel.
export function mountClipAccess(panel,api,{serverName=()=>''}={}){
  let view=null, at=0, gen=0, working=false, last=null, before=null
  const sw=switchEl('caSwitch','Allow members to share clips')
  sw.setAttribute('aria-describedby','caState')
  const stateLine=el('p',{class:'ca-state',id:'caState',role:'status'})
  const refresh=el('button',{type:'button',class:'oa-icbtn',id:'caRefresh','aria-label':'Read again from the server',title:'Read again from the server'},ic('refresh'))
  const head=el('div',{class:'ca-head'},sw,el('h3',{text:'Let members share & manage clips'}),stateLine,refresh)
  const lead=el('p',{class:'ca-lead',text:'Members can post clips to channel files, and, if you allow it, delete files there. TeamSpeak’s server permissions decide this, not Soundstage. Each switch changes only the permissions listed under it, and only when you press it.'})
  const group=el('select',{id:'caGroup','aria-describedby':'caGroupHint'})
  const groupField=el('div',{class:'oa-field'},el('label',{for:'caGroup',text:'Members'}),group,el('span',{class:'oa-hint',id:'caGroupHint',text:'Guest is everyone without another group.'}))
  const quota=el('input',{type:'number',id:'caQuota',min:'1',max:'1048576',step:'1',inputMode:'numeric',placeholder:'MB','aria-describedby':'caQuotaNow'})
  const quotaSet=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'caQuotaSet'},'Set limit')
  const quotaNone=el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',id:'caQuotaNone'},'No limit')
  const quotaNow=el('span',{class:'oa-hint',id:'caQuotaNow'})
  const quotaField=el('div',{class:'oa-field'},el('label',{for:'caQuota',text:'Upload limit per member'}),el('div',{class:'ca-quota'},el('span',{class:'oa-input'},quota,el('span',{class:'ca-unit',text:'MB'})),quotaSet,quotaNone),quotaNow)
  const scope=el('div',{class:'ca-scope'},groupField,quotaField)
  const table=el('table',{class:'ca-tbl',id:'caTable'})
  const del=switchEl('caDelete','Allow members to delete files')
  del.setAttribute('aria-describedby','caDeleteState')
  const delState=el('p',{class:'ca-state',id:'caDeleteState'})
  const delRow=el('div',{class:'ca-head ca-del'},del,el('h3',{text:'Allow members to delete files'}),delState)
  const delNote=el('p',{class:'ca-lead',text:'Off by default. TeamSpeak doesn’t record who uploaded a file, so anyone in this group could delete anyone’s files, in every channel they can see.'})
  const progress=el('div',{class:'ca-progress',hidden:true,role:'status'})
  const error=el('p',{class:'oa-err',role:'alert',hidden:true})
  const foot=el('div',{class:'ca-foot',hidden:true})
  const notAdmin=el('div',{class:'oa-note',hidden:true},ic('info'),el('span',{text:'Only server admins can see and change this. If uploads or deletes are refused, ask one.'}))
  const root=el('div',{class:'ca',id:'caPanel'},head,lead,notAdmin,scope,table,delRow,delNote,progress,error,foot)
  panel.append(root)

  const fail=text=>{ error.replaceChildren(ic('alert'),el('span',{text:text===GESTURE?'Press the switch again to continue.':text})); error.hidden=false }
  function busy(label){
    working=!!label
    progress.hidden=!label
    progress.replaceChildren(...(label?[el('span',{text:label}),el('div',{class:'oa-load'},el('i'))]:[]))
    for(const n of [group,quota,quotaSet,quotaNone,refresh]) n.disabled=!!label || !view?.admin || (n!==refresh && n!==group && !view?.canChange)
    if(label){ sw.setAttribute('aria-disabled','true'); del.setAttribute('aria-disabled','true') }
  }
  async function load(sgid){
    const mine=++gen
    error.hidden=true
    stateLine.textContent='Reading from the server…'
    busy('Reading permissions from the server')
    const r=await call(api,'state',sgid?{sgid}:undefined)
    if(mine!==gen) return
    busy(null)
    if(r.error){ view=null; render(); fail(r.error); return }
    view=r.value; at=Date.now()
    render()
  }
  function rowsFor(v){
    const name=v.group?.name ?? 'this group'
    const on=v.share.state==='on'
    const cells=(label,perm,now,after)=>el('tr',{},el('td',{},label,el('code',{text:perm})),el('td',{},el('span',{class:'n',text:now==null?'Not set':String(now)})),el('td',{},after))
    const to=value=>el('span',{class:'to'},ic('arrow'),el('span',{class:'n',text:value}))
    const restore=()=>v.saved.share?el('span',{class:'same',text:'Back to how it was'}):null
    const head=el('thead',{},el('tr',{},el('th',{text:`Permission for ${name}`}),el('th',{text:'On the server now'}),el('th',{text:on?'If you turn it off':'If you turn it on'})))
    const body=el('tbody',{},
      cells('Upload files',SHARE[0][1],v.share.upload,on?restore() ?? (v.share.upload===POWER?to('removed'):el('span',{class:'same',text:'Not changed'})):v.share.upload>=POWER?el('span',{class:'same',text:'Not changed'}):to(String(POWER))),
      cells('Create folders',SHARE[1][1],v.share.mkdir,on?restore() ?? (v.share.mkdir===POWER?to('removed'):el('span',{class:'same',text:'Not changed'})):v.share.mkdir>=POWER?el('span',{class:'same',text:'Not changed'}):to(String(POWER))),
      cells('Delete files',DELETE[1],v.delete.value,el('span',{class:'same',text:'Its own switch, below'})),
      cells('Upload limit per member',QUOTA,v.quota.mb==null?null:mbText(v.quota.mb),el('span',{class:'same',text:'Not changed'})))
    return [head,body]
  }
  function render(){
    const v=view
    notAdmin.hidden=!v || v.admin
    for(const n of [scope,table,delRow,delNote]) n.hidden=!v?.admin
    if(!v){ setSwitch(sw,'false',true); setSwitch(del,'false',true); return }
    if(!v.admin){
      setSwitch(sw,'false',true); setSwitch(del,'false',true)
      stateLine.textContent='Only server admins can change who shares clips.'
      return
    }
    const name=v.group.name
    group.replaceChildren(...v.groups.map(g=>new Option(g.guest?`${g.name}, everyone without a group`:g.name,g.id)))
    group.value=v.group.id
    const s=v.share.state
    setSwitch(sw,s==='on'?'true':s==='custom'?'mixed':'false',!v.canChange)
    const read=`Read from the server at ${clock(at)}.`
    stateLine.replaceChildren(...(s==='on'?[el('b',{text:'On'}),` for ${name}, in every channel. ${read}`]
      :s==='custom'?[el('b',{text:'Partly on'}),` for ${name}: ${v.share.of}. Pressing turns it fully on. ${read}`]
      :[el('b',{text:'Off'}),` for ${name}. Members can’t upload clips. ${read}`]))
    if(!v.canChange) stateLine.append(' Your server role can’t change this group.')
    table.replaceChildren(...rowsFor(v))
    setSwitch(del,v.delete.state==='on'?'true':'false',!v.canChange)
    delState.replaceChildren(...(v.delete.state==='on'?[el('b',{text:'On'}),`: ${name} can delete files (power ${v.delete.value}).`]:[el('b',{text:'Off'}),`: ${name} can’t delete files${v.delete.value!=null?` (power ${v.delete.value})`:''}.`]))
    quotaNow.textContent=`Now: ${mbText(v.quota.mb)}${v.quota.mb>0?' per member':''}.${v.quota.previous!=null?` Before Soundstage: ${mbText(v.quota.previous)}.`:''}`
    for(const n of [quota,quotaSet,quotaNone]) n.disabled=!v.canChange
    renderFoot()
  }
  function renderFoot(){
    foot.hidden=!last
    if(!last) return
    const undo=last.undo && el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',id:'caUndo',onclick:()=>last.undo()},'Undo')
    foot.replaceChildren(...[el('span',{class:'ca-done'},ic('check'),last.text),undo].filter(Boolean))
  }
  const describe=c=>c.length===1?'1 permission':`${c.length} permissions`
  async function change(op,arg,label,done){
    if(working) return
    const mine=++gen
    error.hidden=true
    busy(label)
    const r=await call(api,op,arg)
    if(mine!==gen) return
    busy(null)
    if(r.error){ fail(r.error); render(); return }
    view={...view,...r.value.state}
    at=Date.now()
    last=done(r.value)
    render()
  }
  sw.onclick=()=>{
    const v=view
    if(!v?.admin || !v.canChange || working) return
    const sgid=v.group.id, name=v.group.name
    if(v.share.state==='on') void change('disable',{sgid},`Turning off clip sharing for ${name}`,r=>({text:`Turned off at ${clock(Date.now())}. ${r.restored?`${name}’s permissions are back to how they were.`:`Changed ${describe(r.changed)} on ${name}.`}`,undo:()=>enable()}))
    else void enable()
    function enable(){ return change('enable',{sgid},`Changing ${SHARE.length} permissions on ${name}`,r=>({text:`Turned on at ${clock(Date.now())}. Changed ${describe(r.changed)} on ${name}.`,undo:r.changed.length?()=>void change('disable',{sgid},`Undoing the change on ${name}`,x=>({text:`Undone. ${x.restored?`${name}’s permissions are back to how they were.`:`Changed ${describe(x.changed)} on ${name}.`}`})):null})) }
  }
  del.onclick=()=>{
    const v=view
    if(!v?.admin || !v.canChange || working) return
    const sgid=v.group.id, name=v.group.name, on=v.delete.state!=='on'
    void change('setDelete',{sgid,on},on?`Letting ${name} delete files`:`Turning off deleting for ${name}`,r=>({text:on?`${name} can delete files now. Changed ${describe(r.changed)}.`:`${name} can’t delete files now.${r.restored?' Back to how it was.':''}`,
      undo:()=>void change('setDelete',{sgid,on:!on},'Undoing',()=>({text:'Undone.'}))}))
  }
  function setQuota(mb){
    const v=view
    if(!v?.admin || !v.canChange || working) return
    if(!(mb===-1 || (Number.isInteger(mb) && mb>=1 && mb<=1048576))){ fail('Enter a limit from 1 to 1048576 MB.'); quota.focus(); return }
    // A missing row counts as "no limit" (-1); the row is set, never deleted.
    const sgid=v.group.id, name=v.group.name, was=v.quota.mb ?? -1
    void change('setQuota',{sgid,mb},`Setting the upload limit for ${name}`,()=>({text:`Upload limit for ${name}: ${mbText(mb)}.`,
      undo:was!==mb?()=>void change('setQuota',{sgid,mb:was},'Undoing',()=>({text:`Upload limit back to ${mbText(was)}.`})):null}))
  }
  quotaSet.onclick=()=>setQuota(Number(quota.value))
  quota.onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); setQuota(Number(quota.value)) } }
  quotaNone.onclick=()=>setQuota(-1)
  group.onchange=()=>{ last=null; void load(group.value) }
  refresh.onclick=()=>load(view?.group?.id)
  render()
  return {
    // Asked only when the tab is shown (never on roster updates).
    show(){ if(!working) void load(view?.group?.id) },
    reset(){ gen++; view=null; last=null; before=null; working=false; busy(null); error.hidden=true; stateLine.textContent=''; table.replaceChildren(); quota.value=''; render() },
  }
}

// ---- "Default on" (§7.3): a one-time ask for admins, per server.
const ASKED='soundstage.clipAccess.v1'
const hex=u=>[...u].map(b=>b.toString(16).padStart(2,'0')).join('')
function readAsked(){
  try { const v=JSON.parse(localStorage.getItem(ASKED)); if(v?.v===1 && /^[0-9a-f]{32}$/.test(v.salt) && Array.isArray(v.asked)) return v } catch { /* none yet */ }
  return {v:1,salt:hex(crypto.getRandomValues(new Uint8Array(16))),asked:[]}
}
async function serverKey(store,server){
  const d=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(store.salt+'\n'+server))
  return hex(new Uint8Array(d)).slice(0,32)
}
export function createClipAsk({api,openTools,server,serverName,warn}){
  let card=null, gen=0, timer=0
  function close(){ card?.remove(); card=null }
  async function remember(){
    const store=readAsked(), key=await serverKey(store,server())
    if(!store.asked.includes(key)){ store.asked=[...store.asked.slice(-499),key]; localStorage.setItem(ASKED,JSON.stringify(store)) }
  }
  async function check(mine){
    const srv=server()
    if(!srv) return
    const store=readAsked()
    if(store.asked.includes(await serverKey(store,srv))) return
    const r=await call(api,'state')
    if(mine!==gen || r.error || !r.value?.admin) return
    const v=r.value
    // Already on, or turned down on this PC before: never ask.
    if(v.share.state==='on' || v.dismissed){ await remember(); return }
    if(!v.setup) return
    show(v,mine)
  }
  function show(v,mine){
    close()
    const name=serverName() || 'this server', group=v.group.name
    const title=el('div',{class:'oa-toast__hd',id:'caAskTitle'},ic('clip'),el('span',{text:'Let members share & manage clips?'}))
    const body=el('p',{id:'caAskBody',text:`On ${name}, members can’t post clips right now. Turning this on gives ${group} upload and create-folder power ${POWER} in every channel. Deleting files stays off. You can turn it off in Server tools.`})
    const on=el('button',{type:'button',class:'oa-btn oa-btn--primary oa-btn--sm',id:'caAskOn'},'Turn on')
    const what=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'caAskShow'},'Show what changes')
    const later=el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm',id:'caAskLater'},'Not now')
    const status=el('p',{class:'ca-ask__status',role:'status'})
    card=el('div',{class:'oa-toast is-ask oa-enter ca-ask',id:'caAsk',role:'dialog','aria-labelledby':'caAskTitle','aria-describedby':'caAskBody'},title,body,status,el('div',{class:'act'},on,what,later))
    card.onkeydown=e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); later.click() } }
    on.onclick=async()=>{
      if(on.disabled) return
      on.disabled=what.disabled=later.disabled=true
      status.textContent=`Changing permissions on ${group}…`
      const r=await call(api,'enable',{sgid:v.group.id})
      if(mine!==gen) return
      if(r.error){ on.disabled=what.disabled=later.disabled=false; status.textContent=r.error===GESTURE?'Press Turn on again to continue.':r.error; return }
      await remember()
      const changed=r.value.changed?.length ?? 0
      card.replaceChildren(el('div',{class:'oa-toast__hd',id:'caAskTitle'},ic('check'),el('span',{text:'Members can share clips now'})),
        el('p',{text:`Changed ${changed===1?'1 permission':`${changed} permissions`} on ${group}. Turn it off any time in Server tools, Clips and files.`}),
        el('div',{class:'act'},el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'caAskDone',onclick:close},'Done')))
      card.querySelector('#caAskDone').focus()
    }
    // The question stays open behind Server tools until it is answered.
    what.onclick=()=>openTools()
    later.onclick=async()=>{
      close()
      // Remembered on this PC (and by the server-clips record); never asked again.
      await remember()
      const r=await call(api,'dismiss')
      if(r.error && r.error!==GESTURE) warn?.(r.error)
    }
    document.body.append(card)
    on.focus()
  }
  return {
    // After connecting: a few seconds later, so the join's own commands go first.
    connected(){ const mine=++gen; clearTimeout(timer); timer=setTimeout(()=>void check(mine),4000) },
    reset(){ gen++; clearTimeout(timer); close() },
  }
}
