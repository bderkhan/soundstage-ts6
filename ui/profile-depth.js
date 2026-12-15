// Profile depth and complaints (plan-ts6-platform-026 §2.4).
//  - Your phonetic nickname (how to say your name; at most 30 characters,
//    everyone on the server sees it at once) and your description, edited in
//    Settings > Account and app while connected.
//  - Everyone else's: "Pronounced …" on rows (tooltip and aria-description,
//    straight from the roster, no request) and in User Info, with their
//    description; admins may edit it there.
//  - Report to server admins (addComplaint) and the complaint list with
//    Dismiss / Dismiss all (admins).
// The server decides every permission. Beta15 guests may set a phonetic name
// and file reports, but get 2568 for their own description and for the
// complaint list; those refusals are explained, never pre-checked
// (guests can't read their own permissions either).
import {uiIcon} from './ts-icons.js'
const api=window.stage
function el(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v===undefined || v===null || v===false) continue
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && typeof v!=='string') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...kids.filter(k=>k!=null && k!==false && k!==0 && k!==''))
  return node
}
export const PHONETIC_MAX=30, DESCRIPTION_MAX=200, REPORT_MAX=200
const request=arg=>api.request('moderation',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))
const chars=text=>[...text].length
const bad=text=>/[\p{Cc}\p{Bidi_Control}]/u.test(text)
const clock=t=>new Date(t).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})
function errorLine(node,text){ node.hidden=!text; node.replaceChildren(...(text?[uiIcon('circle-alert'),text]:[])) }
function okLine(node,text){ node.hidden=!text; node.replaceChildren(...(text?[uiIcon('check'),text]:[])) }

// ---- Rows: the phonetic name as tooltip and accessible description.
export function phonetic(node,p){
  const say=String(p?.phonetic ?? '').trim()
  if(!node || !say) return
  node.title=(node.title?node.title+' · ':'')+`Pronounced “${say}”`
  node.setAttribute('aria-description',`Pronounced ${say}`)
}

// ---- Settings > Account and app: your profile on this server
export function mountProfile(slot){
  if(!slot) return
  const main=document.querySelector('main')
  const lead=el('p',{class:'oa-hint',id:'profileLead'})
  const phon=el('input',{id:'profilePhonetic',maxLength:PHONETIC_MAX,autocomplete:'off',spellcheck:false,placeholder:'e.g. AL-iss LIND-kvist','aria-describedby':'profilePhoneticHint profilePhoneticCount'})
  const phonCount=el('span',{class:'profileCount',id:'profilePhoneticCount'})
  const phonSave=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'profilePhoneticSave',text:'Save'})
  const phonSaid=el('p',{class:'oa-ok',role:'status',id:'profilePhoneticState',hidden:true})
  const phonErr=el('p',{class:'oa-err',role:'alert',id:'profilePhoneticError',hidden:true})
  const desc=el('textarea',{id:'profileDescription',rows:3,maxLength:DESCRIPTION_MAX,placeholder:'A few words about you','aria-describedby':'profileDescriptionCount'})
  const descCount=el('span',{class:'profileCount',id:'profileDescriptionCount'})
  const descSave=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'profileDescriptionSave',text:'Save'})
  const descSaid=el('p',{class:'oa-ok',role:'status',id:'profileDescriptionState',hidden:true})
  const descErr=el('p',{class:'oa-err',role:'alert',id:'profileDescriptionError',hidden:true})
  slot.append(el('div',{class:'settingsGroup profileGroup'},
    el('h4',{class:'profileHead',text:'Your profile on this server'}),lead,
    el('div',{class:'profileField'},el('div',{class:'profileLabel'},el('label',{for:'profilePhonetic',text:'How to say your name'}),phonCount),
      el('div',{class:'profileRow'},phon,phonSave),
      el('small',{class:'oa-hint',id:'profilePhoneticHint',text:'Phonetic nickname. Everyone on the server sees it next to your name. Up to 30 characters.'}),phonSaid,phonErr),
    el('div',{class:'profileField'},el('div',{class:'profileLabel'},el('label',{for:'profileDescription',text:'Description'}),descCount),
      desc,el('div',{class:'profileRow profileRowEnd'},descSave),descSaid,descErr)))
  let connected=false, saved={phonetic:'',description:''}, refusedDesc=false, loaded=false, busy=false
  function counts(){
    phonCount.textContent=`${chars(phon.value)}/${PHONETIC_MAX}`
    descCount.textContent=`${chars(desc.value)}/${DESCRIPTION_MAX}`
    phon.setAttribute('aria-invalid',String(chars(phon.value)>PHONETIC_MAX || bad(phon.value)))
  }
  function paint(){
    lead.textContent=connected?'Changes go to the server you’re connected to now. Other servers keep their own.':'Connect to a server to edit how you appear on it.'
    phon.disabled=desc.disabled=!connected
    phonSave.disabled=busy || !connected || phon.value.trim()===saved.phonetic
    descSave.disabled=busy || !connected || refusedDesc || desc.value===saved.description
    counts()
  }
  async function load(){
    if(!connected || loaded) return
    loaded=true
    const r=await request({op:'myProfile'})
    if(r.value){ saved=r.value; if(document.activeElement!==phon) phon.value=r.value.phonetic; if(document.activeElement!==desc) desc.value=r.value.description.slice(0,DESCRIPTION_MAX) }
    paint()
  }
  phon.oninput=desc.oninput=()=>{ okLine(phonSaid,''); okLine(descSaid,''); paint() }
  phon.onkeydown=e=>{ if(e.key==='Enter' && !e.isComposing){ e.preventDefault(); if(!phonSave.disabled) phonSave.click() } }
  phonSave.onclick=async()=>{
    const value=phon.value.trim()
    if(chars(value)>PHONETIC_MAX) return errorLine(phonErr,`Up to ${PHONETIC_MAX} characters.`)
    if(bad(value)) return errorLine(phonErr,'Use letters, numbers and spaces only.')
    busy=true; paint(); errorLine(phonErr,'')
    const r=await request({op:'setPhonetic',phonetic:value})
    busy=false
    if(r.error) errorLine(phonErr,r.error)
    else { saved.phonetic=r.value.phonetic; phon.value=r.value.phonetic; okLine(phonSaid,value?'Saved. People see it now.':'Removed.') }
    paint()
  }
  descSave.onclick=async()=>{
    busy=true; paint(); errorLine(descErr,'')
    const r=await request({op:'setDescription',self:true,description:desc.value})
    busy=false
    if(r.error){ errorLine(descErr,r.error); if(/b_client_modify_own_description/.test(r.error)) refusedDesc=true }
    else { saved.description=r.value.description; okLine(descSaid,'Saved.') }
    paint()
  }
  api.listen((kind,value)=>{
    if(kind==='state' && value){ if(!connected){ connected=true; loaded=false; refusedDesc=false; paint() } }
    if(kind==='ended') reset()
  })
  function reset(){ connected=false; loaded=false; refusedDesc=false; saved={phonetic:'',description:''}; phon.value=desc.value=''; okLine(phonSaid,''); okLine(descSaid,''); errorLine(phonErr,''); errorLine(descErr,''); paint() }
  new MutationObserver(()=>{ if(!main.dataset.live) reset() }).observe(main,{attributes:true,attributeFilter:['data-live']})
  // Asked for only when this page is showing.
  const pane=document.getElementById('settingsAccount'), dialog=document.getElementById('settings')
  const watch=()=>{ if(dialog.open && !pane.hidden) void load() }
  new MutationObserver(watch).observe(pane,{attributes:true,attributeFilter:['hidden']})
  new MutationObserver(watch).observe(dialog,{attributes:true,attributeFilter:['open']})
  paint()
}

// ---- User Info additions. d is the userInfo reply; p the person.
// Returns [dt, dd, …] for "Pronounced" and "Description" (with Edit).
export function aboutRows(p,d){
  const out=[]
  if(d.phonetic) out.push(el('dt',{text:'Pronounced'}),el('dd',{},el('bdi',{text:d.phonetic})))
  const text=el('p',{class:'pdDescription',text:d.description||'No description.'})
  text.classList.toggle('is-empty',!d.description)
  const edit=el('button',{type:'button',class:'oa-btn oa-btn--quiet oa-btn--sm pdEdit',text:'Edit…',title:'Change this person’s description (needs permission on the server)'})
  const box=el('div',{class:'pdDescBox'},text,edit)
  edit.onclick=()=>{
    const area=el('textarea',{rows:3,maxLength:DESCRIPTION_MAX,class:'pdArea','aria-label':`Description for ${p.name}`})
    area.value=(d.description||'').slice(0,DESCRIPTION_MAX)
    const count=el('span',{class:'profileCount'})
    const err=el('p',{class:'oa-err',role:'alert',hidden:true})
    const cancel=el('button',{type:'button',class:'oa-btn oa-btn--sm',text:'Cancel'})
    const save=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--primary',text:'Save'})
    const sync=()=>{ count.textContent=`${chars(area.value)}/${DESCRIPTION_MAX}` }
    area.oninput=sync; sync()
    cancel.onclick=()=>{ box.replaceChildren(text,edit); edit.focus() }
    save.onclick=async()=>{
      save.disabled=true; errorLine(err,'')
      const r=await request({op:'setDescription',client:p.id,ref:p.ref,description:area.value})
      save.disabled=false
      if(r.error) return errorLine(err,r.error)
      d.description=r.value.description
      text.textContent=d.description||'No description.'; text.classList.toggle('is-empty',!d.description)
      box.replaceChildren(text,edit); edit.focus()
    }
    box.replaceChildren(area,el('div',{class:'pdEditRow'},count,cancel,save),err)
    area.focus()
  }
  out.push(el('dt',{text:'Description'}),el('dd',{},box))
  return out
}
// Report + complaints about this person, under the User Info facts.
export function userInfoActions(p){
  const report=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'pdReport'},uiIcon('circle-alert'),el('span',{text:'Report to server admins…'}))
  report.onclick=()=>openReport(p)
  const list=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',id:'pdComplaints',text:'Complaints about them'})
  list.onclick=()=>openComplaints(p)
  return el('div',{class:'pdActions'},report,list)
}

// ---- Report dialog
const reportDialog=el('dialog',{id:'pdReportDialog',class:'oa pdDialog','aria-labelledby':'pdReportTitle','aria-describedby':'pdReportLead'})
const listDialog=el('dialog',{id:'pdComplaintsDialog',class:'oa pdDialog pdWide','aria-labelledby':'pdListTitle'})
document.body.append(reportDialog,listDialog)
reportDialog.addEventListener('close',()=>reportDialog.replaceChildren())
listDialog.addEventListener('close',()=>listDialog.replaceChildren())
export function openReport(p){
  if(!p) return
  const reason=el('textarea',{id:'pdReason',rows:3,maxLength:REPORT_MAX,required:true,placeholder:'What happened?','aria-describedby':'pdReasonCount'})
  const count=el('span',{class:'profileCount',id:'pdReasonCount'})
  const err=el('p',{class:'oa-err',role:'alert',hidden:true,id:'pdReportError'})
  const ok=el('p',{class:'oa-ok',role:'status',hidden:true,id:'pdReportDone'})
  const cancel=el('button',{type:'button',class:'oa-btn',text:'Cancel'})
  const send=el('button',{type:'submit',class:'oa-btn oa-btn--primary',id:'pdReportSend',text:'Send report'})
  const sync=()=>{ count.textContent=`${chars(reason.value)}/${REPORT_MAX}`; send.disabled=!reason.value.trim() }
  reason.oninput=sync; sync()
  cancel.onclick=()=>reportDialog.close()
  const form=el('form',{method:'dialog',class:'pdForm'},
    el('h2',{id:'pdReportTitle'},'Report ',el('bdi',{text:p.name})),
    el('p',{id:'pdReportLead',class:'pdLead',text:'Server admins who can read complaints see your name, theirs and this reason. They aren’t told who else saw it.'}),
    el('div',{class:'profileLabel'},el('label',{for:'pdReason',text:'Reason'}),count),reason,err,ok,
    el('div',{class:'pdButtons'},cancel,send))
  form.onsubmit=async e=>{
    e.preventDefault()
    if(send.disabled) return
    send.disabled=true; send.textContent='Sending…'; errorLine(err,'')
    const r=await request({op:'complain',client:p.id,ref:p.ref,message:reason.value})
    send.textContent='Send report'
    if(r.error){ send.disabled=false; return errorLine(err,r.error) }
    okLine(ok,'Reported. Server admins with complaint access can see it.')
    reason.disabled=true; cancel.textContent='Close'; cancel.focus()
  }
  reportDialog.replaceChildren(form)
  if(!reportDialog.open) reportDialog.showModal()
  reason.focus()
}

// ---- Complaint list (all, or about one person)
export function openComplaints(p){
  const title=el('h2',{id:'pdListTitle'},p?el('span',{},'Complaints about ',el('bdi',{text:p.name})):'Complaints')
  const body=el('div',{class:'pdList',role:'list','aria-busy':'true'})
  const status=el('p',{class:'oa-hint',role:'status'})
  const err=el('p',{class:'oa-err',role:'alert',hidden:true})
  const refresh=el('button',{type:'button',class:'oa-btn',text:'Refresh'})
  const close=el('button',{type:'button',class:'oa-btn',text:'Close'})
  close.onclick=()=>listDialog.close()
  let turn=0
  async function load(){
    const mine=++turn
    body.setAttribute('aria-busy','true'); refresh.disabled=true; errorLine(err,''); status.textContent='Loading…'
    const r=await request(p?{op:'complaints',client:p.id,ref:p.ref}:{op:'complaints'})
    if(mine!==turn || !listDialog.open) return
    body.removeAttribute('aria-busy'); refresh.disabled=false; status.textContent=''
    if(r.error){ body.replaceChildren(); return errorLine(err,r.error) }
    const rows=r.value.rows
    if(!rows.length){ body.replaceChildren(el('div',{class:'oa-empty'},el('h3',{text:'No complaints'}),el('span',{text:p?'Nobody has reported them on this server.':'Nobody has filed a complaint on this server.'}))); return }
    body.replaceChildren(...rows.map(row=>{
      const one=el('button',{type:'button',class:'oa-btn oa-btn--sm',text:'Dismiss'})
      const all=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet'},'Dismiss all about',el('bdi',{text:row.target}))
      const line=el('div',{class:'pdRow',role:'listitem'},
        el('div',{class:'pdRowText'},el('b',{},el('bdi',{text:row.target})),
          el('p',{class:'pdMessage',text:row.message||'(no reason given)'}),
          el('small',{class:'oa-hint'},'From ',el('bdi',{text:row.from}),row.at?` · ${clock(row.at)}`:'',row.online?' · online now':'')),
        el('div',{class:'pdRowActions'},one,all))
      one.onclick=()=>dismiss(row,false,line)
      all.onclick=()=>dismiss(row,true,line)
      return line
    }))
  }
  // Removing every complaint about someone asks first (it can't be undone).
  async function dismiss(row,all,line){
    if(all){
      const sure=line.querySelector('.pdSure')
      if(!sure){
        const yes=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--outline',text:'Yes, dismiss all'})
        const no=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--quiet',text:'Keep'})
        const box=el('div',{class:'oa-note pdSure',role:'alertdialog'},uiIcon('circle-alert'),el('span',{},'Dismiss every complaint about ',el('bdi',{text:row.target}),'? This can’t be undone.'),yes,no)
        no.onclick=()=>box.remove()
        yes.onclick=()=>{ box.remove(); void run() }
        line.append(box); no.focus(); return
      }
    }
    await run()
    async function run(){
      for(const b of line.querySelectorAll('button')) b.disabled=true
      const r=await request({op:'dismissComplaint',key:row.key,all})
      if(r.error){ for(const b of line.querySelectorAll('button')) b.disabled=false; return errorLine(err,r.error) }
      status.textContent=all?`Dismissed every complaint about ${r.value.name}.`:'Complaint dismissed.'
      void load()
    }
  }
  refresh.onclick=()=>void load()
  listDialog.replaceChildren(el('div',{class:'pdForm'},title,
    el('p',{class:'pdLead',text:'Reports people filed with this server. Only admins with complaint access can see or dismiss them.'}),
    body,err,status,el('div',{class:'pdButtons'},refresh,close)))
  if(!listDialog.open) listDialog.showModal()
  close.focus()
  void load()
}
