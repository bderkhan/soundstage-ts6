// Compare destinations, not server names (shared with main, which keys saved
// passwords the same way and never takes a key from this page).
import {endpoint} from './endpoint.js'
const $=id=>document.getElementById(id)
const storageKey='soundstage.servers.v1'
// Optional per-server fields, saved only with "Remember" (never a password;
// the password goes to main's encrypted server-passwords.bin instead):
// label, a friendly alias shown instead of the address; defaultChannel, the
// channel you land in (sent at connect, voice off); leaveChannel, where Leave
// voice takes you (empty = stay in the channel); identityId, the saved
// identity this server connects with (none = Default).
const LABEL_MAX=40, CHANNEL_MAX=40, IDENTITY=/^[0-9a-f]{16}$/
const SAVED_PLACEHOLDER='Saved password · type to replace', EMPTY_PLACEHOLDER='If required'
// An optional text field: trimmed, bounded, no control or direction characters.
// undefined = invalid; '' = not set.
function optional(value,max){
  if(value===undefined || value===null) return ''
  if(typeof value!=='string') return
  const text=value.trim()
  if(text.length>max || /[\p{Cc}\p{Bidi_Control}]/u.test(text)) return
  return text
}
export const serverName=record=>record?.label || record?.key || ''

function store(list){
  if(list.length) localStorage.setItem(storageKey,JSON.stringify(list.map(({address,nickname,label,defaultChannel,leaveChannel,identityId})=>({address,nickname,
    ...(label?{label}:{}),...(defaultChannel?{defaultChannel}:{}),...(leaveChannel?{leaveChannel}:{}),...(identityId?{identityId}:{})}))))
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
    // Older bookmarks have neither field; a damaged field is dropped, not the server.
    const label=optional(row.label,LABEL_MAX)??'', defaultChannel=optional(row.defaultChannel,CHANNEL_MAX)??''
    const leaveChannel=optional(row.leaveChannel,CHANNEL_MAX)??''
    const identityId=typeof row.identityId==='string' && IDENTITY.test(row.identityId)?row.identityId:''
    if(key && nickname && nickname.length<=30 && !saved.has(key)) saved.set(key,{address,nickname,key,label,defaultChannel,leaveChannel,identityId})
  }
  const list=[...saved.values()]
  if(data || ['address','nickname','remember'].some(k=>localStorage.getItem(k)!==null)) store(list)
  return list
}

// A disc for a destination: alias initials when one is set, otherwise the
// host's first letters (or the port of a numeric address).
function mark(node,key,label=''){
  const host=key.slice(0,key.lastIndexOf(':')), port=key.slice(host.length+1)
  const numeric=host.startsWith('[') || /^[\d.]+$/.test(host)
  const words=label.split(/\s+/).filter(Boolean)
  node.textContent=label?(words.length>1?words.slice(0,2).map(w=>Array.from(w)[0]).join(''):Array.from(label).slice(0,2).join('')).toUpperCase()
    :numeric?port:Array.from(host.toUpperCase()).slice(0,2).join('')
  node.className='serverMark tint'+(Array.from(key).reduce((n,c)=>n*31+c.codePointAt(0)>>>0,0)%5)
}

// passwords: api.serverPasswords (main answers booleans only).
export function createServers({el,disconnect,warn,identities,passwords}){
  const address=$('address'), nick=$('nick'), password=$('password'), remember=$('remember')
  const alias=$('alias'), channel=$('defaultChannel'), leaveTo=$('leaveChannel'), more=$('moreOptions')
  const picker=$('serverIdentity'), pickerNote=$('serverIdentityNote')
  const rail=$('serverRail'), nav=rail.closest('nav'), list=$('savedServers'), dialog=$('serverConfirm'), tip=$('serverTip')
  let saved=[], selected, current, unavailable=false, editing=null, wanted=''
  try {saved=load()} catch {unavailable=true}

  // ---- Saved passwords: which saved servers have one (booleans from main),
  // and how they are protected (for the Remember copy). Never the password.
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
    rememberCopy()
    if(!editing && !$('welcome').hidden) bookmarks()
    placeholder()
  }
  const hasPassword=record=>!!record && withPassword.has(record.key)
  function placeholder(){
    const on=hasPassword(selected) && endpoint(address.value.trim())===selected.key
    password.placeholder=on?SAVED_PLACEHOLDER:EMPTY_PLACEHOLDER
    password.dataset.saved=on?'1':''
    const forgetPw=$('forgetPassword')
    if(forgetPw) forgetPw.hidden=!on
  }
  // Honest Remember copy: what is saved, and how it is protected here.
  function rememberCopy(){
    const note=$('rememberNote')
    if(!note) return
    const by=protection?.by
    note.textContent=protection?.locked ? protection.lockNote
      : by==='windows' ? 'The password is encrypted by Windows for your account on this PC.'
      : by==='keychain' ? 'The password is encrypted by your Keychain on this PC.'
      : by==='keyring' ? 'The password is encrypted by your system keyring on this PC.'
      : by==='session' ? (protection?.note || 'No system keyring: the password is kept for this session only.')
      : 'The password is saved encrypted on this PC, never in plain text.'
  }
  async function removePassword(record){
    if(!passwords || !record) return true
    let r
    try { r=await passwords('remove',{address:record.address}) } catch { r={error:'Saved passwords are unavailable right now.'} }
    if(r?.error){ warn(r.error); return false }
    withPassword.delete(record.key)
    placeholder()
    return true
  }

  // Identity picker: "Default (<name>)" plus every saved identity, safe
  // metadata only. A server bound to an identity that no longer exists
  // connects with the default and says so.
  const known=()=>{ const info=identities?.info; return info && !info.locked ? info.identities ?? [] : null }
  const identityName=id=>known()?.find(i=>i.id===id)?.label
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
    pickerNote.textContent=missing?`The identity saved for this server was deleted. It will connect with your default identity${fallback?` (${fallback.label})`:''}.`:''
    pickerNote.hidden=!missing
  }
  picker.onchange=()=>{ wanted=picker.value; pickerNote.hidden=true }
  identities?.onchange(()=>{
    showPicker()
    // Saved rows name their identity; keep an open editor as it is.
    if(!editing && !$('welcome').hidden) bookmarks()
  })

  function update(next){
    try {store(next)} catch {
      const text='Could not update saved servers. Check local storage and try again.'
      if($('welcome').hidden) warn(text)
      else $('loginError').textContent=text
      return false
    }
    saved=next
    return true
  }
  function fill(record){
    password.value=''
    address.value=record?.address??''
    nick.value=record?.nickname??''
    alias.value=record?.label??''
    channel.value=record?.defaultChannel??''
    if(leaveTo) leaveTo.value=record?.leaveChannel??''
    wanted=record?.identityId??''
    showPicker()
    // The extra fields stay folded away unless this server uses them.
    more.open=!!(record?.label || record?.defaultChannel || record?.leaveChannel)
  }
  function pressed(){
    for(const row of list.children) row.querySelector('.savedPick')?.setAttribute('aria-pressed',String(row.record===selected))
  }
  function choose(record){
    selected=record
    fill(record)
    // Saved by default, like Discord: the server, nickname and (encrypted)
    // password are kept once the server accepts them. Untick to connect once.
    remember.checked=!unavailable
    remember.disabled=unavailable
    $('loginError').textContent=unavailable?'Saved servers unavailable. You can still connect without saving.':''
    pressed()
    placeholder()
    for(const row of list.children) if(row.record===record) row.scrollIntoView({block:'nearest'})
    // A saved password means Connect is one press: focus it.
    if(!$('welcome').inert) (record?(hasPassword(record)?$('connect'):password):address).focus()
  }
  // The destination a typed password belongs to (normalized endpoint, or
  // undefined while no address was valid when it was typed). A password is
  // dropped only when the committed address names a different destination,
  // so re-typing the same address keeps it.
  let pwFor
  password.addEventListener('input',()=>{ pwFor=endpoint(address.value.trim()) })
  function commitAddress(){
    const key=endpoint(address.value.trim())
    if(!password.value) pwFor=key
    else if(pwFor===undefined) pwFor=key
    else if(key!==pwFor){ password.value=''; pwFor=key }
  }
  function changeAddress(){
    // Same destination (e.g. re-typed or re-pasted): nothing changes.
    if(selected && endpoint(address.value.trim())===selected.key) return
    if(selected){
      if(nick.value===selected.nickname) nick.value=''
      if(alias.value===selected.label) alias.value=''
      if(channel.value===selected.defaultChannel) channel.value=''
      if(leaveTo && leaveTo.value===selected.leaveChannel) leaveTo.value=''
      if(wanted===selected.identityId){ wanted=''; showPicker() }
      selected=null
      pressed()
      // A new destination is saved by default too (untick to connect once).
      remember.checked=!unavailable
    }
    placeholder()
  }
  address.oninput=changeAddress
  address.onchange=commitAddress
  $('newServer').onclick=()=>choose(null)
  $('login').oninput=()=>{if(!unavailable) $('loginError').textContent=''}
  // "Remove saved password" beside the password field (saved servers only).
  const forgetPw=$('forgetPassword')
  if(forgetPw) forgetPw.onclick=async()=>{
    if(!selected) return
    if(await removePassword(selected)){ $('loginError').textContent=''; password.focus(); refreshSaved() }
  }

  function confirm(title,detail,effect,action,accept){
    tip.hidden=true
    $('confirmTitle').textContent=title
    $('confirmDetail').textContent=detail
    $('confirmEffect').textContent=effect
    $('confirmServer').textContent=action
    $('confirmServer').onclick=()=>{
      if(!dialog.open) return
      dialog.close()
      accept()
    }
    dialog.showModal()
  }
  $('cancelServer').onclick=()=>dialog.close()
  const described=record=>record.label?`${record.label} (${record.key})`:record.key
  function forget(record){
    confirm('Forget this server?',described(record),`Remove its address, nickname, alias and default channel${hasPassword(record)?', and its saved password,':''} from this device.`,'Forget',()=>{
      if(!update(saved.filter(s=>s!==record))) return
      // The saved password (and any channel passwords) go with it.
      void removePassword(record)
      bookmarks()
      choose(record===selected?null:selected)
    })
  }
  remember.onchange=()=>{
    if(selected && !remember.checked){remember.checked=true;forget(selected)}
  }

  // Inline editor in the saved list: alias, address, nickname and default
  // channel, changed on this device without connecting.
  function field(labelText,value,attrs){
    const label=el('label',labelText,'savedEditField'), input=el('input')
    Object.assign(input,{value,autocomplete:'off',spellcheck:false,...attrs})
    label.append(input)
    return [label,input]
  }
  function edit(record){
    if(editing) bookmarks()
    const row=[...list.children].find(r=>r.record===record)
    if(!row) return
    editing=record
    const form=el('form','','savedEdit'); form.noValidate=true
    form.setAttribute('aria-label',`Edit ${serverName(record)}`)
    const [aliasLabel,aliasInput]=field('Server alias',record.label,{maxLength:LABEL_MAX,placeholder:'Optional, e.g. Squad TS',id:'editAlias'})
    const [addressLabel,addressInput]=field('Server address',record.address,{maxLength:256,required:true,id:'editAddress'})
    const [nickLabel,nickInput]=field('Nickname',record.nickname,{maxLength:30,minLength:3,required:true,id:'editNick'})
    const [channelLabel,channelInput]=field('Default channel',record.defaultChannel,{maxLength:CHANNEL_MAX,placeholder:'Optional, you land there with voice off',id:'editChannel'})
    const [leaveLabel,leaveInput]=field('When I leave voice, go to',record.leaveChannel ?? '',{maxLength:CHANNEL_MAX,placeholder:'Optional, e.g. AFK (empty = stay)',id:'editLeave'})
    const identityLabel=el('label','Identity','savedEditField'), identitySelect=el('select')
    identitySelect.id='editIdentity'
    const gone=options(identitySelect,record.identityId)
    identityLabel.append(identitySelect)
    if(gone) identityLabel.append(el('small','Its identity was deleted: Default is used.','savedEditNote'))
    const error=el('p','','savedEditError'); error.setAttribute('role','alert')
    const actions=el('div','','savedEditActions'), cancel=el('button','Cancel'), save=el('button','Save','primary')
    cancel.type='button'; save.type='submit'; save.id='editSave'
    actions.append(cancel,save)
    // The saved password: shown as saved, removable here.
    const pwRow=el('div','','savedEditPassword')
    if(hasPassword(record)){
      const drop=el('button','Remove saved password','savedEditDrop'); drop.type='button'; drop.id='editDropPassword'
      pwRow.append(el('span','Password saved, encrypted on this PC.'),drop)
      drop.onclick=async()=>{ if(await removePassword(record)){ pwRow.replaceChildren(el('span','No saved password.')); refreshSaved() } }
    }else pwRow.append(el('span','No saved password. Connect with Remember ticked to save one.'))
    form.append(aliasLabel,addressLabel,nickLabel,channelLabel,leaveLabel,identityLabel,pwRow,error,actions)
    row.replaceChildren(form)
    row.classList.add('editing')
    const close=focusRecord=>{
      editing=null
      bookmarks()
      const target=[...list.children].find(r=>r.record===focusRecord)
      target?.querySelector('.savedEditButton')?.focus()
    }
    cancel.onclick=()=>close(record)
    form.onkeydown=e=>{ if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); close(record) } }
    form.oninput=()=>{ error.textContent='' }
    form.onsubmit=e=>{
      e.preventDefault()
      const nextAddress=addressInput.value.trim(), key=endpoint(nextAddress), nickname=nickInput.value.trim()
      const label=optional(aliasInput.value,LABEL_MAX), defaultChannel=optional(channelInput.value,CHANNEL_MAX)
      const leaveChannel=optional(leaveInput.value,CHANNEL_MAX)
      const problem=!key?[addressInput,'Enter a host or IP with an optional port (1–65535).']
        :nickname.length<3 || nickname.length>30?[nickInput,'Use 3 to 30 characters for your nickname.']
        :label===undefined?[aliasInput,'Use up to 40 plain characters for the alias.']
        :defaultChannel===undefined?[channelInput,'Use up to 40 plain characters for the channel name.']
        :leaveChannel===undefined?[leaveInput,'Use up to 40 plain characters for the channel name.']
        :saved.some(s=>s!==record && s.key===key)?[addressInput,'Another saved server already uses this address.']:null
      if(problem){ error.textContent=problem[1]; problem[0].focus(); return }
      // Identities not loaded yet: keep the saved choice as it was.
      const identityId=known()?identitySelect.value:record.identityId
      const next={address:nextAddress,nickname,key,label,defaultChannel,leaveChannel,identityId}
      // A different address is a different destination: its password is
      // never sent there, so the old one is removed (this Save is the gesture).
      if(key!==record.key && hasPassword(record)) void removePassword(record)
      if(!update(saved.map(s=>s===record?next:s))){ error.textContent='Could not save. Check local storage and try again.'; return }
      if(selected===record){
        selected=next
        // Keep a password being typed for this same destination.
        const keep=record.key===key?password.value:''
        fill(next); password.value=keep
      }
      close(next)
    }
    aliasInput.focus()
  }
  function bookmarks(){
    editing=null
    $('intro').hidden=!!saved.length
    $('bookmarks').hidden=!saved.length
    list.replaceChildren()
    for(const record of saved){
      const row=el('div','','savedRow'), pick=el('button','','savedPick'), badge=el('span'), label=el('span')
      row.record=record
      mark(badge,record.key,record.label);badge.setAttribute('aria-hidden','true')
      // Alias first when set; the address always stays visible beneath it.
      // A bound identity is named; one deleted since says Default is used.
      const bound=record.identityId?identityName(record.identityId) ?? (known()?'Default identity':''):''
      const detail=[record.label?record.key:'',record.nickname,record.defaultChannel?'#'+record.defaultChannel:'',bound?'as '+bound:''].filter(Boolean).join(' · ')
      label.append(el('bdi',serverName(record)),el('bdi',detail))
      pick.append(badge,label)
      // A small "password saved" mark: one press connects.
      if(hasPassword(record)){
        const mark=el('span','Password saved','savedMark')
        mark.title='Password saved, encrypted on this PC'
        pick.append(mark)
      }
      pick.title='Click to join · '+described(record)+(record.defaultChannel?` · lands in #${record.defaultChannel} with voice off`:'')+(bound?` · connects as ${bound}`:'')+(hasPassword(record)?' · password saved':'')
      pick.setAttribute('aria-pressed',String(record===selected))
      // One click joins with what is saved (Bder: "click on those and join");
      // a server that wants a password it doesn't have asks in the form.
      pick.onclick=()=>join(record)
      const change=el('button','Edit','savedEditButton')
      change.type='button'
      change.setAttribute('aria-label','Edit '+serverName(record))
      change.onclick=()=>edit(record)
      const remove=el('button','Forget','savedForget')
      remove.type='button'
      remove.setAttribute('aria-label','Forget '+serverName(record))
      remove.setAttribute('aria-haspopup','dialog')
      remove.onclick=()=>forget(record)
      row.append(pick,change,remove);list.append(row)
    }
  }
  // Connect to a saved server now: its address, nickname, identity and
  // saved password (main fills that in; nothing secret on this page).
  function join(record){
    choose(record)
    if(!$('welcome').hidden && !$('welcome').inert && !$('connect').disabled) $('login').requestSubmit()
  }
  function switchTo(record){
    confirm('Leave this server?',`Disconnect from ${serverName(current)}${record?' and join '+serverName(record):' to add another server'}?`,
      'This ends the call, stops sharing and transfers, and discards unsent drafts.',
      record?'Switch':'Disconnect',async()=>{ await disconnect(record); if(record && !current) join(record) })
  }
  function tooltip(button,label){
    button.setAttribute('aria-label',label)
    button.onmouseenter=button.onfocus=()=>{
      if(dialog.open) return
      tip.textContent=label
      tip.hidden=false
      const rect=button.getBoundingClientRect()
      tip.style.top=Math.max(8,Math.min(innerHeight-tip.offsetHeight-8,rect.top+(rect.height-tip.offsetHeight)/2))+'px'
    }
    button.onmouseleave=button.onblur=()=>{tip.hidden=true}
  }
  rail.onscroll=()=>{
    const button=document.activeElement
    if(button.parentElement===rail && button.matches(':focus-visible')){
      const r=button.getBoundingClientRect(), box=rail.getBoundingClientRect()
      if(r.top>=box.top && r.bottom<=box.bottom) return button.onfocus()
    }
    tip.hidden=true
  }
  nav.onkeydown=e=>{
    if(e.key==='Escape' && !tip.hidden){tip.hidden=true;e.stopPropagation()}
    if(!['Home','End','ArrowUp','ArrowDown'].includes(e.key)) return
    const buttons=[...nav.querySelectorAll('button')], index=buttons.indexOf(e.target)
    const next={Home:0,End:buttons.length-1,ArrowUp:index-1,ArrowDown:index+1}
    e.preventDefault()
    buttons[next[e.key]]?.focus()
  }
  tooltip($('addServer'),'Join another server')
  $('addServer').onclick=()=>switchTo(null)
  function connected(record,save){
    current=record
    nav.inert=false
    if(save){ update([record,...saved.filter(s=>s.key!==record.key)]); void refreshSaved() }
    mark($('badge'),record.key,record.label)
    tooltip($('badge'),`Connected to ${described(record)} · Show channel chat`)
    rail.replaceChildren()
    for(const other of saved){
      if(other.key===record.key) continue
      const button=el('button')
      mark(button,other.key,other.label)
      tooltip(button,`Join ${described(other)}`)
      button.setAttribute('aria-haspopup','dialog')
      button.onclick=()=>switchTo(other)
      rail.append(button)
    }
    rail.scrollTop=0
  }
  function show(record=saved[0]){
    current=null
    nav.inert=true
    tip.hidden=true
    rail.replaceChildren()
    bookmarks()
    choose(record)
    void refreshSaved()
  }
  show()
  // Disconnect, asked first only while it would cut something off (voice,
  // a recording, a share): Cancel is focused.
  function confirmDisconnect(name,accept){
    confirm(`Disconnect from ${name}?`,'Voice, chat and any recording stop.','You can reconnect from the start screen.'+(hasPassword(current)?' Your password is saved, so it takes one click.':''),'Disconnect',accept)
  }
  return {show,connected,confirmDisconnect,refreshSaved,get current(){return current},
    // Booleans only: whether this record has a saved password.
    hasPassword:record=>hasPassword(record),
    isSaved:record=>!!record && saved.some(s=>s.key===record.key),
    forgetPassword:record=>removePassword(record).then(ok=>{ if(ok) void refreshSaved(); return ok }),
    // Use another identity for this server (Become admin, Reconnect as …):
    // a saved server keeps the choice; the form shows it either way.
    setIdentity(record,identityId){
      // Not connected: the Connect form's identity picker takes it (and a
      // saved server keeps it once you connect with Remember).
      if(!current){ wanted=identityId; showPicker(); if(selected?.key===record?.key) selected={...selected,identityId} }
      if(!record) return record
      const next={...record,identityId}
      if(saved.some(s=>s.key===record.key)) update(saved.map(s=>s.key===record.key?next:s))
      if(current?.key===record.key) current=next
      return next
    },
    read(){
    // A password typed for another destination never goes to this one,
    // even when Enter submits before the address field's change fires.
    commitAddress()
    const key=endpoint(address.value.trim()), nickname=nick.value.trim()
    const label=optional(alias.value,LABEL_MAX), defaultChannel=optional(channel.value,CHANNEL_MAX)
    const leaveChannel=leaveTo ? optional(leaveTo.value,CHANNEL_MAX) : ''
    const problem=!key?[address,'Enter a host or IP with an optional port (1–65535).']
      :nickname.length<3?[nick,'Use at least three characters for your nickname.']
      :label===undefined?[alias,'Use up to 40 plain characters for the server alias.']
      :defaultChannel===undefined?[channel,'Use up to 40 plain characters for the default channel.']
      :leaveChannel===undefined?[leaveTo,'Use up to 40 plain characters for the channel name.']:null
    if(problem){
      $('loginError').textContent=problem[1]
      if(problem[0]===alias || problem[0]===channel || problem[0]===leaveTo) more.open=true
      problem[0].focus()
      return
    }
    // '' = Default. A deleted identity already shows (and connects as) Default.
    const identityId=known()?picker.value:wanted
    return {address:address.value.trim(),nickname,key,label,defaultChannel,leaveChannel,identityId}
  }}
}
