const $=id=>document.getElementById(id)
const storageKey='soundstage.servers.v1'

// Compare destinations, not server names. Keep the original spelling for the SDK
// (notably, an omitted port and a raw IPv6 literal). Never parse URL credentials.
function endpoint(address){
  if(!address || address.length>256 || /[\s\p{Cc}\p{Bidi_Control}/?#@\\<>]/u.test(address)) return
  const parts=address.match(/^(?:\[([^\[\]]+)\]|([^:\[\]]+))(?::(\d+))?$/)
  const port=Number(parts?.[3]??9987)
  if(port<1 || port>65535) return
  let host=parts?.[1]??parts?.[2]??address
  if(host.includes(':')){
    try {host=new URL(`http://[${host}]`).hostname} catch {return}
  }else if(!parts) return
  else host=host.toLowerCase().replace(/\.$/,'')
  if(host) return `${host}:${port}`
}

function store(list){
  if(list.length) localStorage.setItem(storageKey,JSON.stringify(list.map(({address,nickname})=>({address,nickname}))))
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
    if(key && nickname && nickname.length<=30 && !saved.has(key)) saved.set(key,{address,nickname,key})
  }
  const list=[...saved.values()]
  if(data || ['address','nickname','remember'].some(k=>localStorage.getItem(k)!==null)) store(list)
  return list
}

function mark(node,key){
  const host=key.slice(0,key.lastIndexOf(':')), port=key.slice(host.length+1)
  const numeric=host.startsWith('[') || /^[\d.]+$/.test(host)
  node.textContent=numeric?port:Array.from(host.toUpperCase()).slice(0,2).join('')
  node.className='serverMark tint'+(Array.from(key).reduce((n,c)=>n*31+c.codePointAt(0)>>>0,0)%5)
}

export function createServers({el,disconnect,warn}){
  const address=$('address'), nick=$('nick'), password=$('password'), remember=$('remember')
  const rail=$('serverRail'), nav=rail.closest('nav'), list=$('savedServers'), dialog=$('serverConfirm'), tip=$('serverTip')
  let saved=[], selected, current, unavailable=false
  try {saved=load()} catch {unavailable=true}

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
  function choose(record){
    selected=record
    password.value=''
    address.value=record?.address??''
    nick.value=record?.nickname??''
    remember.checked=!!record
    remember.disabled=unavailable
    $('loginError').textContent=unavailable?'Saved servers unavailable. You can still connect without saving.':''
    for(const row of list.children){
      row.firstChild.setAttribute('aria-pressed',String(row.record===record))
      if(row.record===record) row.scrollIntoView({block:'nearest'})
    }
    if(!$('welcome').inert) (record?password:address).focus()
  }
  function changeAddress(){
    password.value=''
    if(selected){
      if(nick.value===selected.nickname) nick.value=''
      selected=null
      list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false')
    }
    remember.checked=false
  }
  address.oninput=changeAddress
  address.onchange=()=>{password.value=''}
  $('newServer').onclick=()=>choose(null)
  $('login').oninput=()=>{if(!unavailable) $('loginError').textContent=''}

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
  function forget(record){
    confirm('Forget this server?',record.key,'Remove its address and nickname from this device.','Forget',()=>{
      if(!update(saved.filter(s=>s!==record))) return
      bookmarks()
      choose(record===selected?null:selected)
    })
  }
  remember.onchange=()=>{
    if(selected && !remember.checked){remember.checked=true;forget(selected)}
  }
  function bookmarks(){
    $('intro').hidden=!!saved.length
    $('bookmarks').hidden=!saved.length
    list.replaceChildren()
    for(const record of saved){
      const row=el('div','','savedRow'), pick=el('button'), badge=el('span'), label=el('span')
      row.record=record
      mark(badge,record.key);badge.setAttribute('aria-hidden','true')
      label.append(el('bdi',record.key),el('bdi',record.nickname))
      pick.append(badge,label)
      pick.onclick=()=>choose(record)
      const remove=el('button','Forget')
      remove.setAttribute('aria-label','Forget '+record.key)
      remove.setAttribute('aria-haspopup','dialog')
      remove.onclick=()=>forget(record)
      row.append(pick,remove);list.append(row)
    }
  }
  function switchTo(record){
    confirm('Leave this server?',`Disconnect from ${current.key}${record?' and open the form for '+record.key:' to choose another server'}?`,
      'This ends the call, stops sharing and transfers, and discards unsent drafts. Press Connect when you’re ready to join.',
      'Disconnect',()=>disconnect(record))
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
    if(save) update([record,...saved.filter(s=>s.key!==record.key)])
    mark($('badge'),record.key)
    tooltip($('badge'),`Connected to ${record.key} · Show channel chat`)
    rail.replaceChildren()
    for(const other of saved){
      if(other.key===record.key) continue
      const button=el('button')
      mark(button,other.key)
      tooltip(button,`Switch to ${other.key}`)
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
  }
  show()
  return {show,connected,read(){
    const key=endpoint(address.value.trim()), nickname=nick.value.trim()
    if(!key || nickname.length<3){
      $('loginError').textContent=!key?'Enter a host or IP with an optional port (1–65535).':'Use at least three characters for your nickname.'
      const field=!key?address:nick
      field.focus()
      return
    }
    return {address:address.value.trim(),nickname,key}
  }}
}
