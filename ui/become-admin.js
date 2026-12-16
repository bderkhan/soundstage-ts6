// Your role on this server, and the one place to fix it ("Become admin…").
//
// A TeamSpeak server gives rights to an identity (UID), not to a person: a
// new install connects with a new identity, which the server treats as a
// guest. The role line says what the server sees ("You: Guest"); the sheet
// offers the three real ways back:
//   1. a privilege key (now, or on Connect for the next connection),
//   2. your identity from the official TeamSpeak client on this PC (read-only
//      scan on a click; private keys stay in the main process) or a .ini file,
//   3. asking an admin (copies your UID with the steps).
// Built with DOM nodes and textContent only. The server decides everything;
// nothing here assumes or grants a right.
import {groupTable} from './ts-icons.js'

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
const ADMIN=/admin/i
// Copy through a copy event (works under the page's user activation), then
// the async clipboard. Only public text is ever copied here.
function copyText(value){
  let done=false
  const put=e=>{e.clipboardData.setData('text/plain',value);e.preventDefault();e.stopImmediatePropagation();done=true}
  document.addEventListener('copy',put,true)
  try { document.execCommand('copy') } catch { /* fall through */ }
  document.removeEventListener('copy',put,true)
  if(done) return Promise.resolve(true)
  return navigator.clipboard ? navigator.clipboard.writeText(value).then(()=>true,()=>false) : Promise.resolve(false)
}

// {names:['Server Admin'], admin:true, basis:'rights', text:'Server Admin'}
// for a roster person (yourself by default), from the announced groups and
// group table. Display only: the server still decides every action.
// For yourself, "admin" follows the rights the server pushed to this client
// (state.rights from moderation.mjs watchRights: may change this server's
// settings or groups), so a renamed admin group or a powerless group called
// "Admins" can't mislead the header. Group names are only the fallback while
// those rights are unknown (basis 'names'), and for other people.
export function roleOf(state,person){
  const p=person ?? state?.people.find(x=>x.id===state.self)
  if(!p) return null
  const table=groupTable()?.s ?? {}
  const groups=(Array.isArray(p.groups)?p.groups:[]).map(id=>({id,g:table[id]}))
    .sort((a,b)=>(a.g?.sort||0)-(b.g?.sort||0) || Number(a.id)-Number(b.id))
  const names=groups.map(({id,g})=>String(g?.name || `Group ${id}`))
  const rights=p.id===state?.self && state.rights?.known===true ? state.rights : null
  return {names,admin:rights?rights.admin===true:names.some(n=>ADMIN.test(n)),basis:rights?'rights':'names',text:names.length?names.join(', '):'No server group'}
}

// hooks: {state(), identityInfo(), refreshIdentity(), reconnectAs(id,label),
//         preconnect(key) (Connect form: use this key at the next connect),
//         openIdentity(from), say(text)}
export function createBecomeAdmin({api,hooks}){
  const dialog=el('dialog',{id:'becomeAdmin',class:'baSheet','aria-labelledby':'baTitle','aria-describedby':'baLead'})
  const close=el('button',{type:'button',class:'baClose','aria-label':'Close',text:'×'})
  const title=el('h2',{id:'baTitle',text:'Become admin'})
  const lead=el('p',{id:'baLead',class:'baLead'})
  const status=el('p',{class:'baStatus',role:'status'})

  // 1. Privilege key
  const key=el('input',{id:'baKey',type:'password',autocomplete:'off',spellcheck:false,maxLength:256,placeholder:'Paste a privilege key','aria-describedby':'baKeyHint'})
  const redeem=el('button',{type:'button',id:'baRedeem',class:'primary',text:'Use key'})
  const keyHint=el('small',{id:'baKeyHint',class:'baHint'})
  const keyNote=el('p',{class:'baNote',role:'status'})
  const keyBox=el('section',{class:'baWay','aria-labelledby':'baKeyTitle'},
    el('h3',{id:'baKeyTitle',text:'Use a privilege key'}),
    el('p',{class:'baHint',text:'An admin creates one in TeamSpeak (Permissions, Privilege Keys) and sends it to you. It works once.'}),
    el('div',{class:'baRow'},key,redeem),keyHint,keyNote)

  // 2. Your TeamSpeak identity
  const scan=el('button',{type:'button',id:'baScan',text:'Look for TeamSpeak on this PC'})
  const fromFile=el('button',{type:'button',id:'baIni',text:'Import a .ini file…'})
  const found=el('div',{id:'baFound',class:'baFound',role:'list'})
  const idNote=el('p',{class:'baNote',role:'status'})
  const idBox=el('section',{class:'baWay','aria-labelledby':'baIdTitle'},
    el('h3',{id:'baIdTitle',text:'Use my TeamSpeak identity'}),
    el('p',{class:'baHint',text:'If you are admin in the official TeamSpeak client, bring that identity here. Soundstage reads TeamSpeak’s settings only when you click, never changes them, and keeps the key encrypted on this PC.'}),
    el('div',{class:'baRow'},scan,fromFile),found,idNote)

  // 3. Ask an admin
  const copy=el('button',{type:'button',id:'baCopyUid',text:'Copy my UID and the steps'})
  const askNote=el('p',{class:'baNote',role:'status'})
  const askBox=el('section',{class:'baWay','aria-labelledby':'baAskTitle'},
    el('h3',{id:'baAskTitle',text:'Ask an admin'}),
    el('p',{class:'baHint',text:'An admin right-clicks you in TeamSpeak, then Server Groups, then ticks Server Admin. Or they send you a privilege key.'}),
    el('div',{class:'baRow'},copy),askNote)

  dialog.append(el('div',{class:'baHead'},title,close),lead,keyBox,idBox,askBox,status)
  document.body.append(dialog)
  close.onclick=()=>dialog.close()
  let gen=0, from=null
  dialog.addEventListener('close',()=>{
    gen++; key.value=''; found.replaceChildren(); idNote.textContent=keyNote.textContent=askNote.textContent=status.textContent=''
    const target=from; from=null
    if(target?.isConnected && !target.closest('[hidden],[inert]')) target.focus()
  })
  const connected=()=>!!hooks.state()

  function paint(){
    const s=hooks.state(), info=hooks.identityInfo()
    const shown=info?.identities?.find(i=>i.inUse) ?? info?.identities?.find(i=>i.isDefault)
    const who=shown?`“${shown.label}” (${shown.uid.slice(0,6)}…)`:'your identity'
    if(s){
      const role=roleOf(s)
      lead.textContent=`Servers give admin rights to an identity, not to a person. You are connected as ${who}, which ${s.server} treats as: ${role?.text ?? 'unknown'}.`
      keyHint.textContent='Works right away, no reconnect.'
      redeem.textContent='Use key'
    }else{
      lead.textContent=`Servers give admin rights to an identity, not to a person. Soundstage will connect as ${who}.`
      keyHint.textContent='Used once when you press Connect. Never saved.'
      redeem.textContent='Use when I connect'
    }
  }

  // ---- 1. key
  redeem.onclick=async()=>{
    const token=key.value.trim()
    if(!token){ keyNote.textContent='Paste a privilege key first.'; key.focus(); return }
    if(!connected()){
      hooks.preconnect(token); key.value=''
      keyNote.textContent='The key will be used when you press Connect. It is not saved.'
      return
    }
    const mine=gen
    redeem.disabled=true; keyNote.textContent='Using the key…'
    let r
    try { r=await api.request('serverAdmin',{op:'redeem',token}) } catch { r={error:'Request failed.'} }
    key.value=''
    if(mine!==gen) return
    redeem.disabled=false
    if(typeof r==='string') r={error:r}
    if(r?.error){ keyNote.textContent=r.error; return }
    const groups=r?.value?.groups
    keyNote.textContent=groups?.length?`Accepted. Your groups now: ${groups.join(', ')}.`:'Accepted. Your new group applies right away.'
    paint()
  }
  key.onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); redeem.click() } }

  // ---- 2. identity
  function offer(confirm,row){
    // A second click adds it (the import keeps the key in main until then).
    const add=el('button',{type:'button',class:'primary',text:'Add identity'})
    const name=el('input',{type:'text',maxLength:40,value:confirm.label,'aria-label':'Name for this identity',autocomplete:'off',spellcheck:false})
    const box=el('div',{class:'baConfirm'},el('p',{class:'baHint',text:`TeamSpeak 6 ID ${confirm.uid.slice(0,10)}… · level ${confirm.level}`}),el('div',{class:'baRow'},name,add))
    ;(row ?? idNote).after(box)
    name.focus(); name.select()
    add.onclick=async()=>{
      const mine=gen
      add.disabled=true
      let r
      try { r=await api.identity('import-confirm',{label:name.value.trim(),mode:'new'}) } catch { r={error:'Identity action failed. Nothing was changed.'} }
      if(mine!==gen) return
      add.disabled=false
      if(r?.error){ idNote.textContent=r.error; return }
      box.remove()
      await hooks.refreshIdentity()
      const label=r.info?.identities?.find(i=>i.id===r.imported)?.label ?? name.value.trim()
      done(r.imported,label)
    }
  }
  function done(id,label){
    const use=el('button',{type:'button',class:'primary',text:connected()?`Reconnect as ${label}`:`Use ${label} for this server`})
    idNote.replaceChildren(el('span',{text:`Imported “${label}”. `}))
    idNote.append(use)
    use.onclick=()=>{ dialog.close(); hooks.reconnectAs(id,label) }
    use.focus()
  }
  scan.onclick=async()=>{
    const mine=++gen
    scan.disabled=true; found.replaceChildren(); idNote.textContent='Looking…'
    let r
    try { r=await api.identity('scan-teamspeak') } catch { r={error:'Identity action failed. Nothing was changed.'} }
    if(mine!==gen) return
    scan.disabled=false
    if(r?.error){ idNote.textContent=r.error; return }
    const t=r.teamspeak
    if(!t?.installed){ idNote.textContent='TeamSpeak isn’t set up for this user on this PC. Export your identity there as a .ini file, or use a privilege key.'; return }
    if(!t.found.length){ idNote.textContent=[...(t.notes ?? []),'No identities found in TeamSpeak on this PC.'].join(' '); return }
    idNote.textContent=[`Found ${t.found.length} ${t.found.length===1?'identity':'identities'} in TeamSpeak on this PC.`,...(t.notes ?? [])].join(' ')
    for(const f of t.found){
      const pick=el('button',{type:'button',text:f.savedAs?'Already here':'Import'})
      pick.disabled=!!f.savedAs
      const row=el('div',{class:'baItem',role:'listitem'},
        el('span',{class:'baItemText'},el('b',{text:f.label}),el('small',{text:[f.nickname && `as ${f.nickname}`,`${f.uid.slice(0,10)}…`,`level ${f.level}`,f.savedAs && `saved here as “${f.savedAs}”`].filter(Boolean).join(' · ')})),pick)
      pick.onclick=async()=>{
        const mine=gen
        pick.disabled=true
        let q
        try { q=await api.identity('import-teamspeak',{pick:f.pick}) } catch { q={error:'Identity action failed. Nothing was changed.'} }
        if(mine!==gen) return
        if(q?.error){ pick.disabled=false; idNote.textContent=q.error; return }
        if(q?.confirm) offer(q.confirm,row)
      }
      found.append(row)
    }
    found.querySelector('button:not(:disabled)')?.focus()
  }
  fromFile.onclick=async()=>{
    const mine=++gen
    fromFile.disabled=true
    let r
    try { r=await api.identity('import') } catch { r={error:'Identity action failed. Nothing was changed.'} }
    if(mine!==gen) return
    fromFile.disabled=false
    if(r?.error){ idNote.textContent=r.error; return }
    if(r?.confirm) offer(r.confirm)
  }

  // ---- 3. ask
  copy.onclick=async()=>{
    const info=hooks.identityInfo()
    const shown=info?.identities?.find(i=>i.inUse) ?? info?.identities?.find(i=>i.isDefault)
    if(!shown?.uid){ askNote.textContent='Your identity isn’t loaded yet. Open Identity & Security.'; return }
    const s=hooks.state(), name=s?.people.find(p=>p.id===s.self)?.name
    const text=`Please make me Server Admin${s?` on ${s.server}`:''}${name?` (I'm “${name}”)`:''}. My TeamSpeak unique ID: ${shown.uid}\nIn TeamSpeak: right-click me, Server Groups, tick Server Admin. Or send me a privilege key for Server Admin.`
    askNote.textContent=await copyText(text)?'Copied your UID and the steps. Send them to an admin.':'Could not copy. Open Identity & Security to copy your UID.'
  }

  return {
    open(opener){
      from=opener ?? document.activeElement
      paint()
      if(!dialog.open) dialog.showModal()
      ;(connected()?key:scan).focus()
    },
    close(){ if(dialog.open) dialog.close() },
    get isOpen(){ return dialog.open },
    refresh(){ if(dialog.open) paint() },
  }
}
