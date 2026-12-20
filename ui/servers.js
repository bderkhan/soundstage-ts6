// Saved servers, the server rail and the Home shell (wave028-ux contract
// A + U3, dom-map.md). The rail is always there with your saved servers in
// your order; one click joins with what is saved (address, nickname,
// identity, landing channel and, in main, the encrypted password). Nothing
// joins by itself. main[data-sh] says what the window shows:
// home | connecting | ask | failed | dropped | connected.
// Compare destinations, not server names (shared with main, which keys saved
// passwords the same way and never takes a key from this page).
import {endpoint} from './endpoint.js'
import {cleanRoom,pathText,ROOM_TEXT_MAX} from './rooms.js'
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const ic=name=>{ const svg=icon(name); svg.classList.add('ic'); return svg }
const storageKey='soundstage.servers.v1'
// Optional per-server fields (never a password; that goes to main's
// encrypted server-passwords.bin): label, the name on the rail;
// defaultChannel, where you land (voice off); leaveChannel, where Leave voice
// takes you, both as typed, with homeRoom / leaveRoom {id, path} once it is
// known which room that is (ui/rooms.js); identityId, the saved identity this server joins with; lastAt
// and lastChannel, for Home's "Last joined" row; needsPw, the server asked
// for a password last time and none is saved (the tooltip says so); name, the
// server's own name (virtualserver_name) from the last successful join.
const LABEL_MAX=40, CHANNEL_MAX=ROOM_TEXT_MAX, NAME_MAX=80, IDENTITY=/^[0-9a-f]{16}$/
const STEPS=['find','reach','login','channels']
// Main still has the last session (its connect() answers Busy): never shown
// as a network error (wave028 F1). main.mjs sends the same words.
export const BUSY='Still closing the last connection. Try again in a moment.'
// An optional text field: trimmed, bounded, no control or direction characters.
// undefined = invalid; '' = not set.
function optional(value,max){
  if(value===undefined || value===null) return ''
  if(typeof value!=='string') return
  const text=value.trim()
  if(text.length>max || /[\p{Cc}\p{Bidi_Control}]/u.test(text)) return
  return text
}
// One display name on every surface (wave028 design M3): your alias, else
// the server's own name once a join succeeded, else host:port.
export const serverName=record=>record?.label || record?.name || record?.key || ''
const hostOf=key=>key.slice(0,key.lastIndexOf(':'))

function store(list){
  if(list.length) localStorage.setItem(storageKey,JSON.stringify(list.map(({address,nickname,label,name,defaultChannel,leaveChannel,homeRoom,leaveRoom,identityId,lastAt,lastChannel,needsPw})=>({address,nickname,
    ...(label?{label}:{}),...(name?{name}:{}),...(defaultChannel?{defaultChannel}:{}),...(leaveChannel?{leaveChannel}:{}),
    ...(defaultChannel && homeRoom?{homeRoom}:{}),...(leaveChannel && leaveRoom?{leaveRoom}:{}),...(identityId?{identityId}:{}),
    ...(lastAt?{lastAt}:{}),...(lastChannel?{lastChannel}:{}),...(needsPw?{needsPw:true}:{})}))))
  else localStorage.removeItem(storageKey)
  for(const key of ['address','nickname','remember']) localStorage.removeItem(key)
}
function load(){
  const data=localStorage.getItem(storageKey)
  const records=data?JSON.parse(data):[]
  if(!Array.isArray(records)) throw Error('Invalid bookmarks')
  if(localStorage.remember==='yes') records.push({address:localStorage.address,nickname:localStorage.nickname})
  const saved=new Map()
  for(const row of records){
    if(typeof row?.address!=='string' || typeof row.nickname!=='string') continue
    const address=row.address.trim(), nickname=row.nickname.trim(), key=endpoint(address)
    // Older bookmarks lack the newer fields; a damaged field is dropped, not the server.
    const label=optional(row.label,LABEL_MAX)??'', defaultChannel=optional(row.defaultChannel,CHANNEL_MAX)??''
    const leaveChannel=optional(row.leaveChannel,CHANNEL_MAX)??''
    const identityId=typeof row.identityId==='string' && IDENTITY.test(row.identityId)?row.identityId:''
    const lastAt=Number.isSafeInteger(row.lastAt) && row.lastAt>0 && row.lastAt<Date.now()+864e5?row.lastAt:0
    const lastChannel=optional(row.lastChannel,CHANNEL_MAX)??'', name=optional(row.name,NAME_MAX)??''
    if(key && nickname && nickname.length<=30 && !saved.has(key)) saved.set(key,{address,nickname,key,label,name,defaultChannel,leaveChannel,
      homeRoom:defaultChannel?cleanRoom(row.homeRoom):null,leaveRoom:leaveChannel?cleanRoom(row.leaveRoom):null,identityId,lastAt,lastChannel,needsPw:row.needsPw===true})
  }
  const list=[...saved.values()]
  if(data || ['address','nickname','remember'].some(k=>localStorage.getItem(k)!==null)) store(list)
  return list
}

// A disc's text: alias initials when one is set, otherwise the host's first
// letters (or the port of a numeric address). Tint: the same hash as before.
function initials(key,label=''){
  const host=hostOf(key), port=key.slice(host.length+1)
  const numeric=host.startsWith('[') || /^[\d.]+$/.test(host)
  const words=label.split(/\s+/).filter(Boolean)
  return label?(words.length>1?words.slice(0,2).map(w=>Array.from(w)[0]).join(''):Array.from(label).slice(0,2).join('')).toUpperCase()
    :numeric?port:Array.from(host.toUpperCase()).slice(0,2).join('')
}
const tintOf=key=>'tint'+(Array.from(key).reduce((n,c)=>n*31+c.codePointAt(0)>>>0,0)%5)
// Neighbours on the rail never share a tint (design L2): the hash tint, or
// the next one when the disc above already has it.
let tints=new Map()
function assignTints(list){
  tints=new Map()
  let above=''
  for(const record of list){
    let n=Number(tintOf(record.key).slice(4))
    if('tint'+n===above) n=(n+1)%5
    above='tint'+n
    tints.set(record.key,above)
  }
}
const tintFor=key=>tints.get(key) ?? tintOf(key)
function relative(at){
  const now=new Date(), then=new Date(at), days=Math.round((new Date(now.toDateString())-new Date(then.toDateString()))/864e5)
  // In a sentence a 12-hour time reads 4:34 PM, not 04:34 PM (design L3).
  const clock=window.soundstageAppearance?.time?.(at) ?? then.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
  const time=/[^\d:\s]/.test(clock)?clock.replace(/^0(?=\d)/,''):clock
  if(days<=0) return `today at ${time}`
  if(days===1) return `yesterday at ${time}`
  if(days<7) return `${then.toLocaleDateString([],{weekday:'long'})} at ${time}`
  return then.toLocaleDateString([],{month:'short',day:'numeric',...(then.getFullYear()!==now.getFullYear()?{year:'numeric'}:{})})
}

// deps from app.js:
//   connect(record,{password,remember,privilegeKey,save}) -> error|null (runs start())
//   cancel() stops a connection in progress; disconnect() leaves the server
//   askDisconnect() leaves, asking first while live; live() what a switch ends
//   place() shows the connected server; editor() opens the Clip editor
//   where() {channel, voice} of the live session; joinsVoice() "Join voice right away"
//   openIdentity(from), say(text), warn(text)
//   rejoin() a click on the disc of the server the recovery card is about
export function createServers({el,warn,say,identities,passwords,connect,cancel,disconnect,askDisconnect,live,place,editor,where,joinsVoice,openIdentity,rejoin}){
  const main=document.querySelector('main')
  const address=$('address'), nick=$('nick'), password=$('password'), savePw=$('savePassword')
  const alias=$('alias'), channel=$('defaultChannel'), leaveTo=$('leaveChannel'), more=$('moreOptions')
  const picker=$('serverIdentity'), pickerNote=$('serverIdentityNote'), form=$('login'), formError=$('loginError')
  const rail=$('serverRail'), nav=rail.closest('nav'), addBtn=$('addServer'), tip=$('serverTip')
  const dialog=$('serverConfirm'), addDialog=$('addServerDialog'), editDialog=$('editServerDialog')
  const menu=$('serverMenu'), pop=$('switchPop')
  let saved=[], current=null, unavailable=false, wanted=''
  // Shell: phase while not connected; target = the server being joined,
  // asked about or failed; homeView = Home shown while connected.
  let phase='home', target=null, homeView=false, from='rail', broken=false
  let stage='find', waitEnd=0, waitTimer=0, startedAt=0, usedSaved=false, sentPassword=false
  let droppedAt='', running=null, cancelled=false, retryEnd=0, retryTimer=0, failAction='retry'
  try {saved=load()} catch {unavailable=true}
  addBtn.append(ic('plus'))
  for(const n of document.querySelectorAll('.sh-save .oa-check')) n.replaceChildren(ic('check'))
  for(const n of document.querySelectorAll('summary.sh-more')) n.prepend(ic('chevron-right'))

  // ---- Saved passwords: which saved servers have one (booleans from main)
  // and how they are protected (for the honest storage copy).
  const withPassword=new Set()
  let protection=null, turn=0
  async function refreshSaved(){
    if(!passwords) return
    const mine=++turn, rows=saved.slice()
    let r
    try { r=await passwords('state',{addresses:rows.map(s=>s.address)}) } catch { r=null }
    if(mine!==turn || !r?.value) return
    withPassword.clear()
    rows.forEach((s,i)=>{ if(r.value.saved[i]) withPassword.add(s.key) })
    protection=r.value
    storageCopy()
    paint()
  }
  const hasPassword=record=>!!record && withPassword.has(record.key)
  // §3.9: one source for the note under every "Save password on this PC".
  function storageNote(short){
    const by=protection?.by, tail=short?'':' Change it any time from the server’s menu.'
    if(protection?.locked) return {text:protection.lockNote,session:true}
    if(by==='windows') return {text:'Encrypted by Windows for your account.'+tail}
    if(by==='keychain') return {text:'Encrypted by your Keychain.'+tail}
    if(by==='keyring') return {text:'Encrypted by your system keyring.'+tail}
    if(by==='session') return {text:'No system keyring is running, so it’s kept until you quit. Soundstage never stores passwords in plain text.',session:true}
    return {text:'Encrypted on this PC, never in plain text.'}
  }
  function storageCopy(){
    const n=storageNote(form.parentElement===$('homeFirst'))
    $('savePasswordNote').textContent=n.text
    $('savePasswordRow').classList.toggle('is-session',!!n.session)
    // The ask card only needs the note when it says something unusual.
    const a=storageNote(true)
    $('askSaveNote').textContent=a.session?a.text:''
    $('askSaveNote').hidden=!a.session
    $('askSaveRow').classList.toggle('is-session',!!a.session)
  }
  // asked: you removed it (menu, Edit); the server still wants one, so the
  // tooltip says the next click asks for it (QA LOW-2).
  async function removePassword(record,{asked=false}={}){
    if(!passwords || !record) return true
    let r
    try { r=await passwords('remove',{address:record.address}) } catch { r={error:'Saved passwords are unavailable right now.'} }
    if(r?.error){ warn(r.error); return false }
    withPassword.delete(record.key)
    if(asked && isSaved(record)) update(saved.map(s=>s.key===record.key?{...s,needsPw:true}:s))
    paint()
    return true
  }
  async function savePassword(record,text){
    if(!passwords || !record || !text) return true
    let r
    try { r=await passwords('save',{address:record.address,password:text}) } catch { r={error:'Saved passwords are unavailable right now.'} }
    if(r?.error){ warn(`The password wasn’t saved: ${r.error}`); return false }
    withPassword.add(record.key)
    paint()
    return true
  }

  // ---- Identity picker: "Default (<name>)" plus every saved identity, safe
  // metadata only. A server bound to an identity that no longer exists
  // joins with the default and says so.
  const known=()=>{ const info=identities?.info; return info && !info.locked ? info.identities ?? [] : null }
  function options(select,want){
    const all=known(), fallback=all?.find(i=>i.isDefault)
    const rows=[el('option',fallback?`Default (${fallback.label})`:'Default')]
    rows[0].value=''
    for(const i of all ?? []){ const row=el('option',`${i.label} · Lv ${i.level}`); row.value=i.id; rows.push(row) }
    select.replaceChildren(...rows)
    const missing=!!want && !!all && !all.some(i=>i.id===want)
    select.value=all?.some(i=>i.id===want)?want:''
    return missing
  }
  function showPicker(){
    const missing=options(picker,wanted), fallback=known()?.find(i=>i.isDefault)
    pickerNote.textContent=missing?`The identity saved for this server was deleted. Now it uses your default${fallback?` (${fallback.label})`:''} once you save or join.`:''
    pickerNote.hidden=!missing
  }
  picker.onchange=()=>{ wanted=picker.value; pickerNote.hidden=true }

  function update(next){
    // How one connection arrived (invite, recovery) is never part of a saved server.
    next=next.map(({arrive,goTo,...record})=>record)
    try {store(next)} catch {
      warn('Could not update saved servers. Check local storage and try again.')
      return false
    }
    saved=next
    // Written to disk now, not in Chromium's next batch (QA LOW-1).
    void passwords?.('flush')?.catch?.(()=>{})
    return true
  }
  const savedFor=record=>record ? saved.find(s=>s.key===record.key) : undefined
  const isSaved=record=>!!savedFor(record)
  // The server you joined last (Home's row; Add prefills its nickname).
  const lastUsed=()=>saved.reduce((a,s)=>s.lastAt>(a?.lastAt??0)?s:a,null)
  const lastNick=()=>current?.nickname || lastUsed()?.nickname || saved.at(-1)?.nickname || ''

  // ---- The Add form (#login): inline on first run, otherwise in a dialog.
  // Errors sit under the field they concern (design M2), linked with
  // aria-describedby and scrolled into view (clear of the sticky buttons);
  // the form's own line (#loginError) is for errors about no one field.
  function clearErrors(scope=form){
    if(scope===form) formError.replaceChildren()
    for(const n of scope.querySelectorAll('.oa-input[aria-invalid]')) n.removeAttribute('aria-invalid')
    for(const p of scope.querySelectorAll('.sh-fielderr')){
      for(const input of scope.querySelectorAll(`[aria-describedby~="${p.id}"]`)){
        const rest=input.getAttribute('aria-describedby').split(/\s+/).filter(id=>id && id!==p.id)
        if(rest.length) input.setAttribute('aria-describedby',rest.join(' ')); else input.removeAttribute('aria-describedby')
      }
      p.remove()
    }
  }
  function showError(input,content,fallback=formError){
    const field=input?.closest('.oa-field')
    input?.closest('.oa-input')?.setAttribute('aria-invalid','true')
    let p=fallback
    if(field){
      p=field.querySelector(':scope>.sh-fielderr')
      if(!p){
        p=el('p','','sh-err sh-fielderr'); p.id=`${input.id}Error`; p.setAttribute('role','alert')
        field.append(p)
        input.setAttribute('aria-describedby',[...(input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean),p.id].join(' '))
      }
    }
    p.replaceChildren(...[content].flat())
    requestAnimationFrame(()=>p.scrollIntoView({block:'nearest'}))
    return p
  }
  function fill(record){
    password.value=''; $('privilegeKey').value=''
    address.value=record?.address??''
    nick.value=record?.nickname??lastNick()
    alias.value=record?.label??''
    channel.value=record?.defaultChannel??''
    leaveTo.value=record?.leaveChannel??''
    wanted=record?.identityId??''
    showPicker()
    savePw.checked=true
    more.open=!!(record?.label || record?.defaultChannel || record?.leaveChannel)
    clearErrors()
    hideBand(false)
    paintLeaves()
    if(unavailable) formError.textContent='Saved servers are unavailable on this PC right now. You can still join.'
  }
  form.oninput=()=>{ if(!unavailable) clearErrors() }
  function placeForm(){
    // First run (nothing saved, not connected): the form is Home itself.
    const first=!saved.length && !current
    const slot=first?$('homeFirst'):$('addSlot')
    if(form.parentElement!==slot){ slot.append(form); storageCopy() }
    $('addSaveOnly').hidden=first
    $('addCancel').hidden=first
    if(first && addDialog.open) addDialog.close()
  }
  function openAdd(record=null){
    tipHide(); closeMenus()
    placeForm()
    if(form.parentElement===$('homeFirst')){ goHome(); address.focus(); return }
    fill(record)
    if(!addDialog.open) addDialog.showModal()
    address.focus()
  }
  $('addClose').append(ic('close'))
  $('addClose').onclick=$('addCancel').onclick=()=>addDialog.close()
  addDialog.addEventListener('close',()=>{ password.value=''; $('privilegeKey').value='' })
  function fieldError(input,text){
    clearErrors()
    if(more.contains(input)) more.open=true
    showError(input,text)
    input.focus({preventScroll:true})
  }
  function read(){
    const key=endpoint(address.value.trim()), nickname=nick.value.trim()
    const label=optional(alias.value,LABEL_MAX), defaultChannel=optional(channel.value,CHANNEL_MAX)
    const leaveChannel=optional(leaveTo.value,CHANNEL_MAX)
    const problem=!key?[address,'Enter a host or IP with an optional port (1–65535).']
      :nickname.length<3 || nickname.length>30?[nick,'Use 3 to 30 characters for your nickname.']
      :label===undefined?[alias,'Use up to 40 plain characters for the name on the rail.']
      :defaultChannel===undefined?[channel,'Enter a channel name, or a path like Gaming / Raid.']
      :leaveChannel===undefined?[leaveTo,'Enter a channel name, or a path like Gaming / Raid.']:null
    if(problem){ fieldError(problem[0],problem[1]); return }
    // '' = Default. A deleted identity already shows (and joins as) Default.
    const identityId=known()?picker.value:wanted
    return {address:address.value.trim(),nickname,key,label,defaultChannel,leaveChannel,homeRoom:null,leaveRoom:null,identityId,lastAt:0,lastChannel:'',needsPw:false}
  }
  // Same address already on the rail: say so, offer to join it instead.
  function duplicate(record){
    const dup=savedFor(record)
    if(!dup) return false
    const link=el('button','Join it','oa-btn oa-btn--sm oa-btn--quiet')
    link.type='button'
    link.onclick=()=>{ addDialog.close(); void click(dup) }
    clearErrors()
    showError(address,[el('span',`${serverName(dup)} is already on the left.`),link])
    return true
  }
  form.onkeydown=e=>{ if(e.key==='Enter' && e.repeat) e.preventDefault() }
  form.onsubmit=e=>{
    e.preventDefault()
    if(running || broken || $('connect').disabled) return
    const confirmed=bandConfirmed
    bandConfirmed=false
    const record=read()
    if(!record || duplicate(record)) return
    const inline=form.parentElement===$('homeFirst'), origin=inline?'first':'add'
    // Connected and something would stop: ask in the form first (the fields
    // stay as typed until Switch).
    if(current && !confirmed && stops().length) return showBand(stops())
    const typed=password.value, privilegeKey=$('privilegeKey').value.trim(), remember=savePw.checked
    password.value=''; $('privilegeKey').value=''
    if(addDialog.open) addDialog.close()
    void gate(record,{password:typed,remember,privilegeKey,from:origin,confirmed:true})
  }
  $('addSaveOnly').onclick=async()=>{
    const record=read()
    if(!record || duplicate(record)) return
    const typed=password.value
    if(!update([...saved,record])) return
    if(typed && savePw.checked) await savePassword(record,typed)
    password.value=''
    addDialog.close()
    void refreshSaved()
    paint()
    railButton(record)?.focus()
  }

  // ---- Forget (reuses #serverConfirm) and other confirmations.
  function confirm(title,detail,effect,action,accept){
    tipHide()
    $('confirmTitle').textContent=title
    $('confirmDetail').textContent=detail
    $('confirmEffect').textContent=effect
    $('confirmDetail').hidden=!detail; $('confirmEffect').hidden=!effect
    $('confirmServer').textContent=action
    $('confirmServer').onclick=()=>{
      if(!dialog.open) return
      dialog.close()
      accept()
    }
    dialog.showModal()
    $('cancelServer').focus()
  }
  $('cancelServer').onclick=()=>dialog.close()
  function forget(record){
    record=savedFor(record)
    if(!record) return
    confirm(`Forget ${serverName(record)}?`,'','Removes it from the left, with its saved password and settings on this PC. Your identity and the server itself are not affected.','Forget',()=>{
      if(!update(saved.filter(s=>s!==record))) return
      // The saved password (and any channel passwords) go with it.
      void removePassword(record)
      if(editDialog.open) editDialog.close()
      if(target?.key===record.key && phase!=='connecting'){ phase='home'; target=null }
      paint()
      ;(railButton(saved[0]) ?? addBtn).focus()
    })
  }

  // ---- Edit (§3.7)
  let editing=null, editPwMode='line'
  $('editClose').append(ic('close'))
  function pwLine(){
    const line=$('editPassword')
    if(editPwMode==='input'){
      const box=el('div','','oa-input'), input=el('input')
      Object.assign(input,{id:'editPwInput',type:'password',maxLength:256,autocomplete:'off',placeholder:'New server password'})
      input.dataset.sensitive='password'
      input.setAttribute('aria-labelledby','editPwLabel')
      box.append(input)
      line.replaceChildren(box)
      line.classList.add('is-input')
      return input
    }
    line.classList.remove('is-input')
    const b=(id,text)=>{ const n=el('button',text,'oa-btn oa-btn--sm oa-btn--quiet'); n.type='button'; n.id=id; return n }
    if(hasPassword(editing)){
      const change=b('editPwChange','Change'), remove=b('editPwRemove','Remove')
      change.onclick=()=>{ editPwMode='input'; pwLine().focus() }
      remove.onclick=async()=>{ if(await removePassword(editing,{asked:true})){ editing=savedFor(editing) ?? editing; pwLine(); line.querySelector('span').textContent='Password removed.'; $('editPwAdd')?.focus() } }
      line.replaceChildren(ic('lock-keyhole'),el('span','Saved, encrypted on this PC'),change,remove)
    }else{
      const add=b('editPwAdd','Add')
      add.onclick=()=>{ editPwMode='input'; pwLine().focus() }
      line.replaceChildren(el('span','Not saved'),add)
    }
  }
  function edit(record){
    record=savedFor(record)
    if(!record) return
    closeMenus()
    editing=record; editPwMode='line'
    $('editTitle').textContent=`Edit ${serverName(record)}`
    $('editAlias').value=record.label; $('editNick').value=record.nickname; $('editAddress').value=record.address
    $('editChannel').value=record.defaultChannel; $('editLeave').value=record.leaveChannel ?? ''
    $('editMore').open=!!record.leaveChannel
    roomNotes()
    options($('editIdentity'),record.identityId)
    $('editAddressNote').hidden=true
    clearErrors($('editForm')); $('editError').replaceChildren()
    pwLine()
    if(!editDialog.open) editDialog.showModal()
    $('editAlias').focus()
  }
  // The exact room a saved name stands for, under its field, while the name
  // is as saved; a new name is looked up at the next join.
  const roomNote=(input,id)=>{ const n=el('small','','oa-hint'); n.id=id; n.hidden=true; input.closest('.oa-input').after(n); input.setAttribute('aria-describedby',id); return n }
  const homeNote=roomNote($('editChannel'),'editChannelNote'), leaveNote=roomNote($('editLeave'),'editLeaveNote')
  function roomNotes(){
    for(const [note,input,text,ref] of [[homeNote,$('editChannel'),editing?.defaultChannel,editing?.homeRoom],[leaveNote,$('editLeave'),editing?.leaveChannel,editing?.leaveRoom]]){
      const on=!!ref && ref.path.length>1 && input.value.trim()===text
      note.hidden=!on; note.textContent=on?pathText(ref.path):''
    }
  }
  $('editChannel').oninput=$('editLeave').oninput=roomNotes
  for(const input of [channel,leaveTo,$('editChannel'),$('editLeave')]) input.maxLength=ROOM_TEXT_MAX
  identities?.onchange(()=>{ showPicker(); if(editDialog.open && editing) options($('editIdentity'),$('editIdentity').value || editing.identityId) })
  $('editAddress').oninput=()=>{ $('editAddressNote').hidden=!(hasPassword(editing) && endpoint($('editAddress').value.trim())!==editing?.key) }
  $('editClose').onclick=$('editCancel').onclick=()=>editDialog.close()
  // Edit's errors follow the Add form's rule: under the field (design M2).
  function editErr(input,text){
    clearErrors($('editForm')); $('editError').replaceChildren()
    if(input && $('editMore').contains(input)) $('editMore').open=true
    showError(input,text,$('editError'))
    input?.focus({preventScroll:true})
  }
  $('editForm').addEventListener('input',e=>{ if(e.target.id!=='editPwInput') clearErrors($('editForm')) })
  editDialog.addEventListener('close',()=>{ const was=editing; editing=null; $('editPassword').replaceChildren(); if(was && !dialog.open && phase==='home') railButton(was)?.focus() })
  $('editForget').onclick=()=>forget(editing)
  $('editForm').onsubmit=async e=>{
    e.preventDefault()
    const record=editing
    if(!record) return
    const nextAddress=$('editAddress').value.trim(), key=endpoint(nextAddress), nickname=$('editNick').value.trim()
    const label=optional($('editAlias').value,LABEL_MAX), defaultChannel=optional($('editChannel').value,CHANNEL_MAX)
    const leaveChannel=optional($('editLeave').value,CHANNEL_MAX)
    const problem=!key?[$('editAddress'),'Enter a host or IP with an optional port (1–65535).']
      :nickname.length<3 || nickname.length>30?[$('editNick'),'Use 3 to 30 characters for your nickname.']
      :label===undefined?[$('editAlias'),'Use up to 40 plain characters for the name on the rail.']
      :defaultChannel===undefined?[$('editChannel'),'Enter a channel name, or a path like Gaming / Raid.']
      :leaveChannel===undefined?[$('editLeave'),'Enter a channel name, or a path like Gaming / Raid.']
      :saved.some(s=>s!==record && s.key===key)?[$('editAddress'),'Another saved server already uses this address.']:null
    if(problem) return editErr(problem[0],problem[1])
    // Identities not loaded yet: keep the saved choice as it was.
    const identityId=known()?$('editIdentity').value:record.identityId
    // A new address is another server: its own name comes with its next join.
    // A known room stays with its name; a new name or server is looked up again.
    const next={...record,address:nextAddress,nickname,key,label,defaultChannel,leaveChannel,identityId,
      homeRoom:key===record.key && defaultChannel===record.defaultChannel?record.homeRoom:null,leaveRoom:key===record.key && leaveChannel===record.leaveChannel?record.leaveRoom:null,...(key!==record.key?{name:'',needsPw:false}:{})}
    const typed=$('editPwInput')?.value ?? ''
    // A different address is a different destination: its password is never
    // sent there, so the old one is removed (this Save is the gesture).
    if(key!==record.key && hasPassword(record)) await removePassword(record)
    if(!update(saved.map(s=>s.key===record.key?next:s))){ editErr(null,'Could not save. Check local storage and try again.'); return }
    if(typed) await savePassword(next,typed)
    if(current?.key===record.key) current={...current,...next}
    if(target?.key===record.key) target=next
    editing=next
    editDialog.close()
    void refreshSaved()
    paint()
  }

  // ---- Server menu (§3.7): right-click, Shift+F10 or the Menu key on a disc.
  let menuFor=null
  function menuItem(act,text,name,run){
    const b=el('button','','')
    b.type='button'
    b.setAttribute('role','menuitem'); b.dataset.act=act
    b.append(ic(name),el('span',text))
    b.onclick=()=>{ closeMenus(); run() }
    return b
  }
  function openMenu(record,anchor){
    tipHide()
    closeMenus()
    menuFor=record
    const live=current?.key===record.key, keep=isSaved(record)
    $('serverMenuName').textContent=serverName(record)
    // The address only when the title isn't already the address (design M3).
    const title=serverName(record)
    $('serverMenuSub').textContent=title===record.address || title===record.key?record.nickname:`${record.address} · ${record.nickname}`
    const items=[]
    if(!keep) items.push(menuItem('save','Save to the rail','plus',()=>{ if(update([...saved,{...record}])){ void refreshSaved(); paint() } }))
    items.push(live?menuItem('disconnect','Disconnect','log-out',()=>askDisconnect()):menuItem('join','Join','log-in',()=>void click(record)))
    if(keep) items.push(menuItem('edit','Edit server…','pencil',()=>edit(record)))
    items.push(menuItem('copy','Copy address','copy',async()=>{
      try { await navigator.clipboard.writeText(record.address); say('Address copied.') } catch { warn('Could not copy the address.') }
    }))
    if(hasPassword(record)) items.push(menuItem('forgetPassword','Forget saved password','key-round',async()=>{ if(await removePassword(record,{asked:true})){ say('Password removed.'); void refreshSaved() } }))
    if(keep){ const hr=el('div','','sh-menusep'); hr.setAttribute('role','separator'); items.push(hr,menuItem('forget','Forget server…','trash-2',()=>forget(record))) }
    $('serverMenuItems').replaceChildren(...items)
    anchor.setAttribute('aria-expanded','true')
    menu.showPopover()
    const r=anchor.getBoundingClientRect(), m=menu.getBoundingClientRect()
    menu.style.left=Math.round(Math.min(r.right+8,innerWidth-m.width-4))+'px'
    menu.style.top=Math.round(Math.max(4,Math.min(r.top,innerHeight-m.height-4)))+'px'
    menu.querySelector('[role=menuitem]')?.focus()
  }
  menu.addEventListener('toggle',e=>{
    if(e.newState!=='closed') return
    const b=menuFor && railButton(menuFor)
    b?.setAttribute('aria-expanded','false')
    if(menu.contains(document.activeElement) || document.activeElement===document.body) b?.focus()
    menuFor=null
  })
  menu.onkeydown=e=>{
    const items=[...menu.querySelectorAll('[role=menuitem]')], i=items.indexOf(document.activeElement)
    const go={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key]
    if(go===undefined) return
    e.preventDefault()
    items[(go+items.length)%items.length]?.focus()
  }
  function closeMenus(){
    if(menu.matches(':popover-open')) menu.hidePopover()
    if(pop.matches(':popover-open')) pop.hidePopover()
  }

  // ---- Switch popover (§3.4): only when switching would stop something.
  const STOPS={voice:['speaker','live'],rec:['circle-dot','rec'],live:['monitor-up',''],file:['upload','']}
  function stops(){
    const out=[]
    for(const item of live?.() ?? []){
      if(!STOPS[item.kind]) continue
      const text=item.kind==='voice'?`Voice in ${item.channel}`:item.kind==='rec'?'Your recording (saved so far)':item.kind==='live'?'Your screen share':'An upload in progress'
      out.push({kind:item.kind,text})
    }
    return out
  }
  // One stop list, the same markup in #switchPop and the Add form's band.
  const stopRows=items=>items.map(i=>{
    const li=el('li'), svg=ic(STOPS[i.kind][0])
    if(STOPS[i.kind][1]) svg.classList.add(STOPS[i.kind][1])
    li.append(svg,el('span',i.text))
    return li
  })
  let popFor=null, popAnchor=null
  function switchPop(record,anchor,items){
    tipHide()
    closeMenus()
    popFor=record; popAnchor=anchor
    $('switchTitle').textContent=`Switch to ${serverName(record)}?`
    $('switchLead').textContent=`This leaves ${serverName(current)} and stops:`
    $('switchList').replaceChildren(...stopRows(items))
    anchor.setAttribute('aria-expanded','true')
    pop.showPopover()
    const r=anchor.getBoundingClientRect(), m=pop.getBoundingClientRect()
    pop.style.left=Math.round(Math.min(r.right+8,innerWidth-m.width-4))+'px'
    pop.style.top=Math.round(Math.max(4,Math.min(r.top,innerHeight-m.height-4)))+'px'
    $('switchStay').focus()
  }
  pop.addEventListener('toggle',e=>{
    if(e.newState!=='closed') return
    popAnchor?.setAttribute('aria-expanded','false')
    if(pop.contains(document.activeElement) || document.activeElement===document.body) popAnchor?.focus()
    popFor=popAnchor=null
  })
  $('switchStay').onclick=()=>pop.hidePopover()
  $('switchGo').onclick=()=>{ const record=popFor; pop.hidePopover(); if(record) void gate(record,{from:'rail',confirmed:true}) }

  // ---- Clicks (§3.4) and the one gate every join goes through (wave028 F1).
  // Rail, Add dialog, first-run form, ask card, Try again and invites all
  // call gate(). It decides: show the current server (same one), ask first
  // (something would stop: the rail's #switchPop, the form's confirm band;
  // invites confirm in their own card), leave then join, or join. Main is
  // never live while this page thinks it isn't: a join while connected
  // always leaves first, and a refused one says Busy, never "no answer".
  let leftFrom=null
  async function gate(record,{from:origin='rail',confirmed=false,anchor=null,run=null,...opts}={}){
    if(broken) return
    leftFrom=null
    // The recovery card's own server: its disc means Browse there.
    if(phase==='dropped' && target?.key===record.key && origin==='rail') return rejoin?.()
    if((phase==='connecting' || phase==='dropped') && running){
      if(target?.key===record.key && origin!=='invite') return
      cancelled=true
      await cancel()
      await running
    }else if(running) return busyNote(origin)
    if(current){
      if(current.key===record.key){ if(origin==='rail'){ homeView=false; paint(); place() } return }
      const items=stops()
      if(items.length && !confirmed){
        const at=anchor ?? railButton(record)
        if(origin==='rail' && at) return switchPop(record,at,items)
        if(origin==='add' || origin==='first') return showBand(items)
      }
      const old=current
      await disconnect()
      // Main still holds the session (disconnect failed or is still running).
      if(current) return busyNote(origin)
      leftFrom=old
    }
    return run ? attempt(record,run,{from:origin}) : join(record,{...opts,from:origin})
  }
  const click=record=>gate(record,{from:'rail'})
  // Busy: the last connection is still closing. Never a network error.
  function busyNote(origin){
    if(origin==='add' || origin==='first'){
      if(form.parentElement===$('addSlot') && !addDialog.open) addDialog.showModal()
      formError.textContent=BUSY
      $('connect').focus({preventScroll:true})
    }else warn(BUSY)
    return BUSY
  }
  // What a failure after a switch adds: you are no longer on the old server.
  const leftNote=()=>leftFrom?` You’ve left ${serverName(leftFrom)}${isSaved(leftFrom)?'; it’s still on the left':''}.`:''

  // ---- The Add form's own switch question (design F1 contract): the
  // footer becomes a band with #switchPop's lead and stop list; Stay
  // (focused) or Escape brings the footer back, Switch joins.
  const band=$('addSwitch'), footer=form.querySelector(':scope>.sh-actions')
  let bandConfirmed=false
  function showBand(items){
    if(form.parentElement===$('addSlot') && !addDialog.open) addDialog.showModal()
    $('addSwitchLead').textContent=`This leaves ${serverName(current)} and stops:`
    $('addSwitchList').replaceChildren(...stopRows(items))
    band.hidden=false; footer.hidden=true; $('addLeaves').hidden=true
    requestAnimationFrame(()=>band.scrollIntoView({block:'nearest'}))
    $('addSwitchStay').focus({preventScroll:true})
  }
  function hideBand(focus=true){
    if(band.hidden) return
    band.hidden=true; footer.hidden=false
    paintLeaves()
    if(focus) $('connect').focus({preventScroll:true})
  }
  $('addSwitchStay').onclick=()=>hideBand()
  $('addSwitchGo').onclick=()=>{ bandConfirmed=true; hideBand(false); form.requestSubmit() }
  addDialog.addEventListener('cancel',e=>{ if(!band.hidden){ e.preventDefault(); hideBand() } })
  form.addEventListener('keydown',e=>{ if(e.key==='Escape' && !band.hidden){ e.preventDefault(); e.stopPropagation(); hideBand() } })
  addDialog.addEventListener('close',()=>hideBand(false))
  // "Joining leaves <name>." under the form while you're connected.
  function paintLeaves(){
    const n=$('addLeaves')
    n.textContent=current?`Joining leaves ${serverName(current)}.`:''
    n.hidden=!current || !band.hidden
  }
  // Join: the saved password unless one is typed (main never hands it here).
  function join(record,{password:typed='',remember=true,privilegeKey='',from:origin='rail'}={}){
    usedSaved=!typed && record.arrive!=='invite' && hasPassword(record)
    // This join sends a password: the server wants one (the tooltip keeps
    // saying the next click asks when none ends up saved; QA LOW-2).
    sentPassword=!!typed || usedSaved
    return attempt(record,()=>connect(record,{password:typed,remember,privilegeKey,save:true}),{from:origin})
  }
  // One attempt at a time: the Joining pane, then the result decides the shell.
  async function attempt(record,run,{from:origin='rail'}={}){
    if(running || broken) return BUSY
    closeMenus(); tipHide()
    // A try to get back (ui/recover.js) runs behind its own card: no pane
    // change, no focus taken, and its failures are the card's to word.
    const quiet=origin==='recover'
    cancelled=false; from=origin; phase=quiet?'dropped':'connecting'; target=record; homeView=false
    stage='find'; waitEnd=0; clearInterval(waitTimer); clearInterval(retryTimer); startedAt=Date.now()
    if(origin==='invite') usedSaved=sentPassword=false
    if(!quiet){ paint(); $('joinCancel').focus({preventScroll:true}) }
    const job=(async()=>{ try { return await run() } catch { return 'Connection failed. Check server, password and nickname.' } })()
    running=job
    const error=await job
    running=null
    clearInterval(waitTimer); waitEnd=0
    if(cancelled){
      cancelled=false
      // Cancelled just as it got in: main already left, so this page does too.
      if(current) await disconnect()
      else if(!quiet){ phase='home'; target=null; paint() }
      return error ?? 'Cancelled.'
    }
    if(error && !quiet) fail(record,error,origin)
    return error
  }
  function stageAt(name){
    if(phase!=='connecting' || !STEPS.includes(name) || STEPS.indexOf(name)<STEPS.indexOf(stage)) return
    stage=name; paintJoin()
  }
  // TeamSpeak's anti-flood wait, counted down on the current step.
  function waitFor(seconds){
    if(phase!=='connecting' || !(seconds>0)) return
    waitEnd=Date.now()+seconds*1000
    clearInterval(waitTimer)
    waitTimer=setInterval(()=>{ if(Date.now()>=waitEnd){ clearInterval(waitTimer); waitEnd=0 } paintJoin() },500)
    paintJoin()
  }
  $('joinCancel').onclick=async()=>{ if(!running || cancelled) return; cancelled=true; $('joinCancel').disabled=true; try { await cancel() } finally { $('joinCancel').disabled=false } }

  // ---- After a failed attempt: ask, the Add form again, or a failure card.
  const PASSWORD=/^(Incorrect server password\.|The saved password was refused)/
  function fail(record,error,origin){
    const form_=origin==='add' || origin==='first'
    // Busy (main is still closing the last session): a form-level line or a
    // note; the shell keeps showing whatever is really connected.
    if(error===BUSY){
      if(form_) return backToForm(BUSY,null)
      if(!current){ phase='home'; target=null; paint() }
      warn(BUSY)
      return
    }
    if(PASSWORD.test(error)){
      const refused=error.startsWith('The saved')
      if(form_) return backToForm('That password was refused. Check it with the server owner.'+leftNote(),password)
      if(origin==='ask'){
        phase='ask'; target=record; paint()
        $('askError').textContent='That password was refused. Check it with the server owner.'
        $('askPassword').closest('.oa-input').setAttribute('aria-invalid','true')
        $('askPassword').focus()
        return
      }
      // Remembered for the tooltip: this server asks for a password.
      if(!refused && isSaved(record)) update(saved.map(s=>s.key===record.key?{...s,needsPw:true}:s))
      return ask(record,refused)
    }
    // An address that doesn't work or doesn't answer is about the address field.
    if(form_){ const f=failure(record,error); return backToForm(f.line+leftNote(),error.startsWith('Enter a host') || f.host?address:error==='Nickname is taken.'?nick:null) }
    showFailure(record,error)
  }
  function backToForm(text,field){
    phase='home'; target=null
    paint()
    if(form.parentElement===$('addSlot') && !addDialog.open) addDialog.showModal()
    clearErrors()
    showError(field,text)
    if(field) field.focus({preventScroll:true}); else $('connect').focus({preventScroll:true})
  }
  function ask(record,refused){
    phase='ask'; target=record
    const name=serverName(record)
    $('askTitle').textContent=refused?`${name} has a new password`:`${name} needs a password`
    $('askLead').textContent=protection?.locked?protection.lockNote
      :refused?'The saved one was refused. The owner may have changed it. Enter the new one and it replaces the old.':'Enter the server password to join.'
    $('askPassword').value=''
    $('askPassword').closest('.oa-input').removeAttribute('aria-invalid')
    $('askSave').checked=true
    $('askError').textContent=''
    $('askEdit').hidden=!isSaved(record)
    // Only a server on the left keeps a password.
    $('askSaveRow').hidden=!!record.arrive && !isSaved(record)
    paint()
    $('askPassword').focus()
  }
  $('askForm').oninput=()=>{ $('askError').textContent=''; $('askPassword').closest('.oa-input').removeAttribute('aria-invalid') }
  $('askForm').onsubmit=e=>{
    e.preventDefault()
    if(running || !target) return
    const typed=$('askPassword').value
    if(!typed){ $('askError').textContent='Enter the server password.'; $('askPassword').focus(); return }
    $('askPassword').value=''
    void gate(target,{password:typed,remember:!$('askSaveRow').hidden && $('askSave').checked,from:'ask'})
  }
  // Cancel keeps the old saved password (never deleted silently).
  $('askCancel').onclick=()=>{ const was=target; phase='home'; target=null; paint(); (railButton(was) ?? $('home')).focus() }
  $('askEdit').onclick=()=>edit(target)
  // What happened, in a sentence; the main.mjs message stays the detail.
  function failure(record,error){
    const name=serverName(record), host=hostOf(record.key)
    const seconds=Math.max(1,Math.round((Date.now()-startedAt)/1000))
    if(/limiting (requests|connections)/.test(error)){
      const wait=Number(/in (\d+) s\b/.exec(error)?.[1] ?? (/30 seconds/.test(error)?30:0))
      return {title:`${name} is limiting new connections`,text:'Try again in a moment.',wait,line:error}
    }
    // TeamSpeak 521: your previous session (crash, kill, sleep) is still on
    // the server until it times out (QA MEDIUM-3). Try again unlocks then.
    if(/last session on this server is still closing/.test(error)) return {title:`Your last session on ${name} is still closing`,
      text:'The server still sees this identity connected, usually because Soundstage didn’t close cleanly. That session times out within about 20 seconds. If it’s open in another app, disconnect there.',wait:20,line:error}
    if(/banned you/.test(error)) return {title:`You’re banned from ${name}`,text:error,retry:false,line:error}
    if(error==='Nickname is taken.') return {title:`Your nickname is taken on ${name}`,text:'Someone there is using it. Change your nickname for this server, or try again later.',line:'That nickname is taken on this server. Pick another.'}
    if(error==='Identity not accepted.') return {title:`${name} didn’t accept your identity`,text:'The server may want a higher identity security level. Open Identity to raise it, then try again.',identity:true,line:error}
    if(/^The identity saved for this server was deleted/.test(error)) return {title:`Choose an identity for ${name}`,text:'The one you saved for this server was deleted. Soundstage never joins as someone else instead.',edit:isSaved(record),retry:isSaved(record),line:error}
    if(/identity is locked/i.test(error)) return {title:'Your identity is locked',text:error,identity:true,line:error}
    if(/closed the connection/.test(error)) return {title:`${name} closed the connection`,text:error,line:error}
    if(error.startsWith('Enter a host')) return {title:'That address doesn’t work',text:error,line:error}
    if(error.startsWith('Connection failed') && (stage==='find' || stage==='reach')){
      const after=`after ${seconds} second${seconds===1?'':'s'}. Check your internet, or ask the owner if the server is up.`
      return {title:`Couldn’t reach ${name}`,host,text:after,line:`No answer from ${host} ${after}`}
    }
    return {title:`Couldn’t join ${name}`,text:error,line:error}
  }
  function showFailure(record,error){
    const f=failure(record,error)
    phase='failed'; target=record
    $('failTitle').textContent=f.title
    $('failText').replaceChildren(...(f.host?['No answer from ',el('b',f.host),' '+f.text]:[f.text]))
    $('failStatus').replaceChildren(ic(f.host?'wifi-off':'circle-alert'),$('failText'))
    $('failEdit').hidden=!isSaved(record) || !!f.edit
    $('failRetry').hidden=f.retry===false
    failAction=f.identity?'identity':f.edit?'edit':'retry'
    retryEnd=f.wait?Date.now()+f.wait*1000:0
    clearInterval(retryTimer)
    if(retryEnd) retryTimer=setInterval(paintRetry,500)
    paintRetry()
    paint()
    ;($('failRetry').disabled || $('failRetry').hidden?$('failClose'):$('failRetry')).focus()
  }
  function paintRetry(){
    const left=retryEnd?Math.ceil((retryEnd-Date.now())/1000):0
    if(retryEnd && left<=0){ retryEnd=0; clearInterval(retryTimer) }
    $('failRetry').disabled=left>0
    $('failRetry').textContent=failAction==='identity'?'Open Identity':failAction==='edit'?'Edit server…':left>0?`Try again in ${left} s`:'Try again'
  }
  $('failRetry').onclick=()=>{
    if(failAction==='identity'){ openIdentity?.($('failRetry')); return }
    if(failAction==='edit') return edit(target)
    if(target && !broken) void gate(target,{from:'retry'})
  }
  $('failClose').onclick=()=>{ const was=target; phase='home'; target=null; clearInterval(retryTimer); paint(); (railButton(was) ?? $('home')).focus() }
  $('failEdit').onclick=()=>edit(target)

  // ---- Rail (§3.3)
  const railButtons=()=>[...rail.querySelectorAll('.sh-srv')]
  const railButton=record=>record ? railButtons().find(b=>b.dataset.key===record.key) : undefined
  let focusKey=null, drag=null, dragged=false
  function discState(record){
    const key=record.key
    if(phase==='connecting' && target?.key===key) return 'connecting'
    if(phase==='ask' && target?.key===key) return 'ask'
    if(current?.key===key) return 'current'
    if(!isSaved(record)) return 'unsaved'
    return ''
  }
  const STATE_TEXT={current:', connected',connecting:', connecting',ask:', needs password',unsaved:', not saved'}
  function renderRail(){
    const list=[...saved]
    if(current && !isSaved(current)) list.push(current)
    // A new server being joined (or asking for its password) shows at the end
    // until it is saved, so the rail always says what is happening.
    if(target && ['connecting','ask','dropped'].includes(phase) && !isSaved(target) && target.key!==current?.key) list.push(target)
    const had=rail.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
    assignTints(list)
    const buttons=list.map(record=>{
      const b=el('button',initials(record.key,record.label),'sh-srv '+tintFor(record.key))
      b.type='button'; b.dataset.key=record.key; b.record=record
      const s=discState(record)
      if(s) b.dataset.state=s
      if(s==='current') b.setAttribute('aria-current','true')
      b.setAttribute('aria-label',serverName(record)+(STATE_TEXT[s]??''))
      b.setAttribute('aria-haspopup','menu')
      b.setAttribute('aria-expanded','false')
      return b
    })
    if(drag?.on) return
    rail.replaceChildren(...buttons,addBtn)
    roving()
    if(had) railButtons().find(b=>b.dataset.key===had)?.focus({preventScroll:true})
  }
  // One tab stop for the whole rail (roving tabindex).
  const navItems=()=>[$('home'),...railButtons(),addBtn,...($('updateReady').hidden?[]:[$('updateReady')])]
  function roving(){
    const items=navItems()
    const pick=(focusKey && items.find(b=>b.dataset.key===focusKey)) || items.find(b=>b.dataset.state==='current') || $('home')
    for(const b of items) b.tabIndex=b===pick?0:-1
  }
  nav.addEventListener('focusin',e=>{
    const b=e.target.closest('button')
    if(!b || !navItems().includes(b)) return
    focusKey=b.dataset.key ?? null
    for(const n of navItems()) n.tabIndex=n===b?0:-1
    if(b.matches(':focus-visible')) tipShow(b)
  })
  nav.addEventListener('focusout',()=>tipHide())
  nav.addEventListener('pointerover',e=>{ const b=e.target.closest('button'); if(b && navItems().includes(b) && !drag?.on) tipShow(b) })
  nav.addEventListener('pointerout',e=>{ const b=e.target.closest('button'); if(b && !b.contains(e.relatedTarget)) tipHide() })
  nav.addEventListener('keydown',e=>{
    if(e.key==='Escape' && drag?.on){ endDrag(false); e.preventDefault(); e.stopPropagation(); return }
    if(e.key==='Escape' && !tip.hidden){ tipHide(); e.stopPropagation(); return }
    const items=navItems(), i=items.indexOf(e.target)
    if(i<0) return
    const record=e.target.record
    if(record && e.altKey && (e.key==='ArrowUp' || e.key==='ArrowDown')){ e.preventDefault(); move(record,e.key==='ArrowUp'?-1:1); return }
    if(record && ((e.shiftKey && e.key==='F10') || e.key==='ContextMenu')){ e.preventDefault(); openMenu(record,e.target); return }
    if(record && e.key==='Delete' && isSaved(record)){ e.preventDefault(); forget(record); return }
    if(e.altKey || e.ctrlKey || e.metaKey) return
    const next={Home:0,End:items.length-1,ArrowUp:i-1,ArrowDown:i+1}[e.key]
    if(next===undefined) return
    e.preventDefault()
    items[Math.max(0,Math.min(items.length-1,next))]?.focus()
  })
  rail.addEventListener('click',e=>{
    const b=e.target.closest('.sh-srv')
    if(!b?.record) return
    if(dragged){ dragged=false; return }
    void click(b.record)
  })
  rail.addEventListener('contextmenu',e=>{
    const b=e.target.closest('.sh-srv')
    if(!b?.record) return
    e.preventDefault(); e.stopPropagation()
    openMenu(b.record,b)
  })
  addBtn.onclick=()=>openAdd()
  $('home').onclick=()=>goHome()
  function move(record,by){
    const i=saved.findIndex(s=>s.key===record.key), j=i+by
    if(i<0 || j<0 || j>=saved.length) return
    const next=saved.slice(); next.splice(j,0,next.splice(i,1)[0])
    if(update(next)){ focusKey=record.key; paint(); railButton(record)?.focus() }
  }
  // Drag to reorder: past 6 px a hairline slot shows where it lands.
  rail.addEventListener('pointerdown',e=>{
    const b=e.target.closest('.sh-srv')
    if(e.button!==0 || !b?.record || !isSaved(b.record)) return
    drag={b,record:b.record,y:e.clientY,on:false,id:e.pointerId,slot:null,to:-1}
  })
  rail.addEventListener('pointermove',e=>{
    if(!drag || e.pointerId!==drag.id) return
    if(!drag.on){
      if(Math.abs(e.clientY-drag.y)<=6) return
      drag.on=true; tipHide()
      try { rail.setPointerCapture(e.pointerId) } catch { /* released */ }
      drag.b.classList.add('is-drag')
      drag.slot=el('div','','sh-slot'); drag.slot.setAttribute('aria-hidden','true')
    }
    // Measure without the slot (it shifts the discs below it), then place it.
    drag.slot.remove()
    const discs=railButtons().filter(b=>b.record && isSaved(b.record))
    let to=discs.length
    for(const [n,d] of discs.entries()){ const r=d.getBoundingClientRect(); if(e.clientY<r.top+r.height/2){ to=n; break } }
    drag.to=to
    // Never on an edge of the dragged disc itself (dropping there moves nothing).
    const at=discs.indexOf(drag.b)
    if(to!==at && to!==at+1) rail.insertBefore(drag.slot,discs[to] ?? addBtn)
  })
  function endDrag(apply){
    const d=drag
    drag=null
    if(!d?.on) return
    dragged=true
    setTimeout(()=>{ dragged=false },0)
    d.slot?.remove(); d.b.classList.remove('is-drag')
    if(!apply) return paint()
    const at=saved.findIndex(s=>s.key===d.record.key)
    let to=d.to
    if(at<0 || to<0) return paint()
    if(to>at) to--
    if(to===at) return paint()
    const next=saved.slice(); next.splice(to,0,next.splice(at,1)[0])
    if(update(next)) focusKey=d.record.key
    paint()
  }
  rail.addEventListener('pointerup',e=>{ if(drag && e.pointerId===drag.id){ if(drag.on) endDrag(true); else drag=null } })
  rail.addEventListener('pointercancel',()=>endDrag(false))
  // Tooltip: the name, then what a click does (§3.3).
  function tipFor(b){
    if(b===$('home')) return ['Home',current?`Connected to ${serverName(current)}`:'Your servers and the Clip editor']
    if(b===addBtn) return ['Add a server','It’s saved on the left. Join now or later.']
    if(b===$('updateReady')) return [b.dataset.tipName ?? '',b.dataset.tipLine ?? '']
    const record=b.record
    if(!record) return null
    const s=discState(record), w=where?.() ?? {}
    if(s==='current') return [serverName(record),w.voice?`In voice · ${w.channel}`:`Connected${w.channel?` · ${w.channel}`:''}`]
    if(s==='connecting') return [serverName(record),'Joining…']
    if(s==='ask') return [serverName(record),'Needs its password']
    if(current && w.voice) return [serverName(record),`Click to switch · leaves voice in ${w.channel}`]
    if(current) return [serverName(record),'Click to switch']
    if(record.needsPw && !hasPassword(record)) return [serverName(record),'Click to join · you’ll be asked for its password']
    return [serverName(record),'Click to join']
  }
  function tipShow(b){
    const t=tipFor(b)
    if(!t || menu.matches(':popover-open') || pop.matches(':popover-open') || document.querySelector('dialog[open]')) return
    $('serverTipName').textContent=t[0]; $('serverTipLine').textContent=t[1]
    $('serverTipLine').hidden=!t[1]
    tip.hidden=false
    const r=b.getBoundingClientRect()
    tip.style.left=Math.round(r.right+10)+'px'
    tip.style.top=Math.round(Math.max(8,Math.min(innerHeight-tip.offsetHeight-8,r.top+(r.height-tip.offsetHeight)/2)))+'px'
  }
  function tipHide(){ tip.hidden=true }
  rail.addEventListener('scroll',tipHide)

  // ---- Shell (§3.2, §3.5)
  const shell=()=>current?(homeView?'home':'connected'):phase
  function goHome(){
    closeMenus()
    if(current){ document.dispatchEvent(new CustomEvent('soundstage:home')); homeView=true; paint(); $('homeBack').focus(); return }
    if(phase==='connecting') return
    if(phase==='ask' || phase==='failed' || phase==='dropped'){ phase='home'; target=null; clearInterval(retryTimer) }
    document.dispatchEvent(new CustomEvent('soundstage:home'))
    paint()
  }
  function paintJoin(){
    if(!target) return
    const host=hostOf(target.key), now=STEPS.indexOf(stage)
    const wait=waitEnd?Math.max(0,Math.ceil((waitEnd-Date.now())/1000)):0
    $('joinTitle').textContent=`Joining ${serverName(target)}`
    const text={find:now>0?`Found ${host}`:`Finding ${host}`,reach:'Reaching the server',
      login:`Logging in as ${target.nickname}${usedSaved?' with your saved password':''}`,channels:'Loading channels'}
    $('joinSteps').replaceChildren(...STEPS.map((s,n)=>{
      const li=el('li'); li.dataset.step=s
      if(n<now) li.classList.add('done'); else if(n===now) li.classList.add('now')
      li.append(ic(n<now?'circle-check':n===now && s==='login'?'log-in':'circle-dot'),el('span',text[s]))
      if(n===now && wait) li.append(el('span',`Waiting ${wait} s`,'tag'))
      return li
    }))
    const land=target.defaultChannel || 'the server’s default channel'
    $('joinLand').textContent=from==='invite'?'You land where the invite points, with voice off':`You land in ${land} ${joinsVoice?.()?'and join voice':'with voice off'}`
  }
  // ---- Home while connected (design H2): in voice, the server shell's own
  // voice footer (In voice · channel, Leave voice, you, mic, deafen,
  // settings) moves into the Home sidebar and the tally rack (MIC/REC/SAFE)
  // into the Home top bar; both go back when you leave Home or voice. The
  // lead says where you are live, and when you're muted.
  const voiceFoot=$('sidebar')?.querySelector(':scope>footer'), tally=$('tally'), homeRack=$('homeBar').querySelector('.oa-rack')
  const footSpot=document.createComment('voice footer'), tallySpot=document.createComment('tally')
  function voiceDock(on){
    if(!voiceFoot || !tally) return
    if(on && !footSpot.isConnected){
      voiceFoot.replaceWith(footSpot); $('homeSide').append(voiceFoot)
      tally.replaceWith(tallySpot); homeRack.before(tally)
    }else if(!on && footSpot.isConnected){
      footSpot.replaceWith(voiceFoot)
      tallySpot.replaceWith(tally)
    }
    $('homeSide').toggleAttribute('data-voice',on)
    homeRack.hidden=on
  }
  function paintLive(){
    const w=current?where?.() ?? {}:{}
    voiceDock(shell()==='home' && !!current && !!w.voice)
    if(!current) return
    const state=w.deaf?', deafened':w.muted?', muted':''
    $('homeLead').replaceChildren(...(w.voice?['You’re in voice in ',el('b',w.channel || 'your channel'),`${state}.`]
      :['Connected with voice off, chatting in ',el('b','#'+(w.channel || 'a channel')),'. Pick another server on the left to switch.']))
  }
  // Mute, deafen and voice changes (app.js controls()) while Home shows.
  document.addEventListener('soundstage:voice',()=>{ if(current && shell()==='home') paintLive() })
  function paint(){
    const sh=shell()
    main.dataset.sh=sh
    placeForm()
    paintLeaves()
    renderRail()
    const home=$('home')
    if(sh==='home' || sh==='failed') home.setAttribute('aria-current','page'); else home.removeAttribute('aria-current')
    // Panes.
    $('homePane').hidden=sh!=='home'
    $('joinPane').hidden=sh!=='connecting'
    $('askPane').hidden=sh!=='ask'
    $('failPane').hidden=sh!=='failed'
    const back=$('recoverPane'); if(back) back.hidden=sh!=='dropped'
    // Top bar and Home sidebar.
    const gone=sh==='dropped' && !!target, named=(sh==='connecting' || sh==='ask' || gone) && target
    $('homeKind').replaceChildren(ic(named?'server':'house'))
    $('homeTitle').textContent=named?serverName(target):'Home'
    // The address beside the name only when they differ (design M3).
    $('homeTopic').textContent=gone?'Disconnected':named?(serverName(target)===target.key?'':target.key):current?`Connected to ${serverName(current)}`:'Not connected'
    $('homeSideHead').textContent=named?serverName(target):'Soundstage'
    $('homeSideNote').hidden=!named || gone
    for(const id of ['homePlace','editorPlace']) $(id).hidden=!!named && !gone
    if(gone) $('homePlace').removeAttribute('aria-current'); else if(!$('editorPlace').hasAttribute('aria-current')) $('homePlace').setAttribute('aria-current','page')
    const me=named?target.nickname:lastNick()
    $('homeMe').textContent=gone?'Disconnected':me || 'You'
    $('homeAv').textContent=me?Array.from(me)[0].toUpperCase():'?'
    $('homeMeState').textContent=gone?`${serverName(target)} · ${droppedAt}`:sh==='connecting'?'Connecting…':current?`Connected to ${serverName(current)}`:'Not connected'
    if(sh==='connecting') paintJoin()
    // Home pane: first run, not connected, or connected (Home view).
    const first=!saved.length && !current, last=!current && !first ? lastUsed() : null
    $('homeFirst').hidden=!first
    $('homeLinks').hidden=first || !!current
    $('homeConn').hidden=!current
    $('homeLast').hidden=!last
    paintLive()
    if(current){
      $('homeH').textContent=`Connected to ${serverName(current)}`
      $('homeBack').textContent=`Back to ${serverName(current)}`
    }else if(first){
      $('homeH').textContent='Add your first server'
      $('homeLead').textContent='Ask the server owner for its address, and its password if it has one. It goes on the left so next time it’s one click.'
    }else{
      $('homeH').textContent='Not connected'
      $('homeLead').textContent='Your servers are on the left. Click one to join it. Soundstage never joins a server by itself.'
    }
    if(last){
      const disc=$('homeLastDisc')
      disc.textContent=initials(last.key,last.label); disc.className='sh-srv '+tintFor(last.key)
      $('homeLastName').textContent=serverName(last)
      $('homeLastWhen').textContent=`Last joined ${relative(last.lastAt)}${last.lastChannel?` · ${last.lastChannel}`:''}`
      $('homeJoin').onclick=()=>void click(last)
    }
    document.dispatchEvent(new CustomEvent('soundstage:shell',{detail:sh}))
  }
  $('homeAdd').prepend(ic('plus'))
  $('homeAdd').onclick=()=>openAdd()
  $('homeBack').onclick=()=>{ homeView=false; paint(); place() }
  $('homeDisconnect').onclick=()=>askDisconnect()
  $('homePlace').prepend(ic('house'))
  $('editorPlace').prepend(ic('clapperboard'))
  $('homePlace').onclick=()=>goHome()
  $('editorPlace').onclick=()=>editor()
  // Enter on Home joins the last server (when nothing else has focus).
  document.addEventListener('keydown',e=>{
    if(e.key!=='Enter' || e.repeat || e.defaultPrevented || shell()!=='home' || current || running) return
    const a=document.activeElement
    if(a && a!==document.body && a!==main) return
    if(document.querySelector('dialog[open],:popover-open')) return
    const last=lastUsed()
    if(last){ e.preventDefault(); void click(last) }
  })

  // ---- From app.js
  function connected(record,save){
    const patch={lastAt:Date.now(),needsPw:sentPassword}
    const {goTo,...kept}=record
    current={...kept,...patch}
    phase='home'; target=null; homeView=false
    clearInterval(retryTimer)
    if(save){
      const known=savedFor(record)
      // Saved order never changes on join; a new server goes at the end.
      update(known?saved.map(s=>s===known?{...s,...record,...patch,lastChannel:s.lastChannel}:s):[...saved,{...record,...patch}])
      void refreshSaved()
    }
    paint()
  }
  // The live channel, kept for Home's "Last joined" row and the tooltip, and
  // the server's own name (virtualserver_name), shown when no alias is set.
  function at(channelName,serverTitle){
    if(!current) return
    const name=optional(channelName,CHANNEL_MAX) ?? ''
    const title=optional(serverTitle,NAME_MAX) ?? ''
    const changes={...(name && current.lastChannel!==name?{lastChannel:name}:{}),...(title && current.name!==title?{name:title}:{})}
    if(Object.keys(changes).length){
      current={...current,...changes}
      const known=savedFor(current)
      if(known) update(saved.map(s=>s===known?{...s,...changes}:s))
      if(changes.name) return paint()
    }
    if(shell()==='home') paint()
  }
  function left(){
    const had=!!current
    current=null; homeView=false
    // A failed try behind the recovery card changes nothing on screen.
    if(had || phase!=='dropped') paint()
  }
  // The session ended without you leaving: the recovery card (ui/recover.js).
  function dropped(record,at){ phase='dropped'; target=record; droppedAt=at; homeView=false; paint() }
  function dismiss(){ const was=target; phase='home'; target=null; paint(); (railButton(was) ?? $('home')).focus() }
  // Ends the try in flight without losing what the card needs for the next.
  async function stopTry(){ if(running && !cancelled){ cancelled=true; await cancel({keep:true}) } }

  // ---- Saved rooms (ui/rooms.js): which room a name stood for, kept with
  // the bookmark once it is certain. A renamed room brings its new name.
  function keepRoom(which,ref,name){
    const text=which==='home'?'defaultChannel':'leaveChannel', key=which==='home'?'homeRoom':'leaveRoom'
    const known=current && savedFor(current)
    if(!ref || !known?.[text]) return
    const old=known[key], path=old?.path.at(-1), changes={[key]:ref,...(old && known[text]===path && path!==name?{[text]:name}:{})}
    if(JSON.stringify(old)===JSON.stringify(ref)) return
    current={...current,...changes}
    update(saved.map(s=>s===known?{...s,...changes}:s))
  }
  // Which room? Asked when a saved name or id no longer says it for certain.
  // Resolves to a room id, or null to stay where you are.
  const roomDialog=document.createElement('dialog')
  roomDialog.id='roomAsk'; roomDialog.className='oa sh-dlg'
  roomDialog.setAttribute('aria-labelledby','roomAskTitle'); roomDialog.setAttribute('aria-describedby','roomAskLead')
  document.body.append(roomDialog)
  // here: the room you are in; count(id): people in a room now.
  async function askRoom(found,{name,was,here,voice,count}){
    const rooms=found.rooms ?? [found.room], many=rooms.length>1
    // Which of them have a saved password (booleans from main).
    const kept=current && passwords && rooms.some(r=>r.locked)
      ?(await Promise.resolve(passwords('state',{address:current.address,rooms:rooms.map(r=>r.id)})).catch(()=>null))?.value?.rooms ?? [] : []
    const title=el('h2',many?`Which “${name}”?`:`“${name}” changed`), lead=el('p','','sh-cardlead')
    title.id='roomAskTitle'; lead.id='roomAskLead'
    lead.textContent=(many?'':found.status==='replaced'?'The room you saved is gone. Another one now has its name and place. '
      :`You saved it as ${was}. It is the same room, ${found.how} since then. `)+`You’re in ${here} until you choose${voice?', with voice off':''}.`
    const list=el('div','','ol')
    if(many){ list.setAttribute('role','radiogroup'); list.setAttribute('aria-labelledby',title.id) }
    for(const [n,r] of rooms.entries()){
      const row=el(many?'label':'div','','ol__o'+(many?'':' nr')), side=el('span','','r'), now=count?.(r.id) ?? 0
      if(many){ const box=document.createElement('input'); box.type='radio'; box.name='roomAsk'; box.value=r.id; box.checked=n===0; box.onchange=()=>named(); row.append(box) }
      const path=el('span','','path')
      r.path.forEach((p,i)=>{ if(i) path.append(el('i','›')); path.append(el('bdi',p)) })
      if(now) side.append(`${now} here`)
      if(r.locked) side.append(ic('lock'))
      row.append(path,side,el('small',!r.locked?'Joining uses no saved password.':kept[n]?'You saved a password for this one.':'Needs a password. None is saved.'))
      list.append(row)
    }
    const stay=el('button','Cancel','oa-btn'), go=el('button','','oa-btn oa-btn--primary'), acts=el('div','','sh-actions')
    const pick=()=>many?rooms.find(r=>r.id===roomDialog.querySelector('input:checked')?.value):rooms[0]
    const named=()=>{ go.textContent=`Join ${pathText((pick() ?? rooms[0]).path)}` }
    stay.type=go.type='button'; stay.id='roomAskStay'; go.id='roomAskGo'
    acts.append(stay,go)
    roomDialog.replaceChildren(title,lead,list,acts)
    named()
    return new Promise(done=>{
      let picked=null
      stay.onclick=()=>roomDialog.close()
      go.onclick=()=>{ picked=pick()?.id ?? null; roomDialog.close() }
      roomDialog.onclose=()=>{ roomDialog.replaceChildren(); done(picked) }
      tipHide()
      roomDialog.showModal(); stay.focus()
    })
  }
  function fatal(text){
    broken=true
    phase='failed'; target=null
    $('failTitle').textContent='Restart Soundstage'
    $('failStatus').replaceChildren(ic('circle-alert'),$('failText'))
    $('failText').textContent=text
    $('failEdit').hidden=true; $('failRetry').hidden=true
    paint()
  }
  placeForm()
  storageCopy()
  fill(null)
  paint()
  void refreshSaved()
  // Disconnect, asked first only while it would cut something off (voice,
  // a recording, a share): Cancel is focused.
  function confirmDisconnect(name,accept){
    // The same name as the rail and the top bar (design M3).
    if(current) name=serverName(current)
    confirm(`Disconnect from ${name}?`,'','Voice, chat and any recording stop.'+(hasPassword(current)?' Your password is saved, so joining again takes one click.':''),'Disconnect',accept)
  }
  return {connected,left,dropped,dismiss,stopTry,ask,askRoom,keepRoom,fatal,confirmDisconnect,refreshSaved,attempt,join,click,gate,stops,name:serverName,paint,openAdd,
    stage:stageAt,wait:waitFor,where:at,
    get current(){return current},
    get busy(){return !!running || broken},
    get shell(){return shell()},
    home(on){ if(current){ homeView=!!on; paint() } },
    // Booleans only: whether this record has a saved password.
    hasPassword:record=>hasPassword(record),
    isSaved,
    // A saved server at this address (invites offer it; nothing is taken over).
    saved:address=>{ const record=saved.find(s=>s.key===endpoint(address)); return record?{...record}:null },
    // Saved servers that join as this identity; '' follows the default one.
    using:(identityId,isDefault)=>saved.filter(s=>s.identityId===identityId || (isDefault && !s.identityId)).map(s=>({key:s.key,name:serverName(s)})),
    reassign(keys,identityId){
      const set=new Set(keys)
      if(!update(saved.map(s=>set.has(s.key)?{...s,identityId}:s))) return false
      if(target && set.has(target.key)) target={...target,identityId}
      paint(); return true
    },
    forgetPassword:record=>removePassword(record,{asked:true}).then(ok=>{ if(ok) void refreshSaved(); return ok }),
    // Use another identity for this server (Become admin, Reconnect as …):
    // a saved server keeps the choice; the Add form shows it either way.
    setIdentity(record,identityId){
      if(!current){ wanted=identityId; showPicker() }
      if(!record) return record
      const next={...record,identityId}
      if(isSaved(record)) update(saved.map(s=>s.key===record.key?{...s,identityId}:s))
      if(current?.key===record.key) current={...current,identityId}
      return next
    },
    note(text){ formError.textContent=text },
  }
}
