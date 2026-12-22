// Discord-style user card for the bottom-left dock. #me opens it right above
// the voice dock: your avatar, nickname, status, server and channel; Online /
// Away (with a message, through the same `away` action the roster shows);
// a live nickname change; Copy TS6 UID (public metadata from
// api.identity('info'), never key material); Identity & Security, keyboard
// shortcuts and Voice settings. Escape or a click elsewhere closes it and
// focus returns to #me.
import {tip} from './tooltip.js'
import {denial} from './denial.js'
const el=(tag,text='',cls='')=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n}
const NS='http://www.w3.org/2000/svg'
const shapes={
  copy:'M9 9h11v11H9zM5 15H4V4h11v1',
  shield:'M12 3 4 6v6c0 4.5 3.4 8.2 8 9 4.6-.8 8-4.5 8-9V6zM9 12l2 2 4-4',
  pencil:'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  keys:'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  settings:'M10 2h4l1 3 3 1 3-1 2 4-3 2v3l2 2-2 3-3-1-2 1-1 3h-4l-1-3-3-1-2 1-2-3 2-2v-3L1 9l2-4 3 1 3-1zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  moon:'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
}
function shape(name){
  const svg=document.createElementNS(NS,'svg'), path=document.createElementNS(NS,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('class','upIcon')
  path.setAttribute('d',shapes[name]); svg.append(path)
  return svg
}
const button=(id,text,icon,cls='')=>{
  const b=el('button','',cls); b.type='button'; b.id=id
  if(icon) b.append(shape(icon))
  b.append(el('span',text))
  return b
}
const UID=/^[A-Za-z0-9+/]{43}=$/
// Server answers (main.mjs) turned into inline guidance for the rename form.
function nicknameError(error,name){
  if(error==='Nickname is taken.') return `“${name}” is already taken on this server. Try another nickname.`
  if(error==='Permission denied.') return 'This server does not allow you to change your nickname.'
  return error
}

// role(person): {text, admin} from your announced server groups (ui/become-admin.js).
// becomeAdmin(from): the Become admin sheet.
export function createUserPop({api,state,avatar,server,closeOthers,openSettings,openSheet,openIdentity,warn,role,becomeAdmin}){
  const me=document.getElementById('me')
  const pop=el('section','','upPop'); pop.id='userPop'
  pop.setAttribute('popover','manual'); pop.setAttribute('role','dialog'); pop.setAttribute('aria-labelledby','upName')
  const banner=el('div','','upBanner'), face=el('div','','upFace'), dot=el('span','','upDot')
  const close=el('button','×','upClose'); close.type='button'; close.setAttribute('aria-label','Close your profile')
  banner.append(close)
  const name=el('h3','','upName'); name.id='upName'
  const presence=el('p','','upPresence'); presence.id='upPresence'
  const facts=el('dl','','upFacts'), fact={}
  for(const [key,label] of [['connection','Connection'],['server','Server'],['role','Your role'],['channel','Channel'],['uid','TS6 UID']]){
    const dd=el('dd','—'); dd.id='upFact-'+key; fact[key]=dd
    facts.append(el('dt',label),dd)
  }
  const card=el('div','','upCard')
  // Status: Online / Away, with an optional away message.
  const statusBox=el('div','','upSection')
  const statusHead=el('h4','Status')
  const seg=el('div','','upSeg'); seg.setAttribute('role','group'); seg.setAttribute('aria-label','Status')
  const online=button('upOnline','Online'), away=button('upAway','Away','moon')
  online.prepend(el('span','','upSegDot'))
  seg.append(online,away)
  const awayForm=el('form','','upAwayForm'); awayForm.autocomplete='off'
  const awayMsg=el('input'); awayMsg.id='upAwayMessage'; awayMsg.maxLength=80; awayMsg.placeholder='Away message'
  awayMsg.setAttribute('aria-label','Away message (optional)')
  const awaySave=el('button','Set Away','primary'); awaySave.id='upAwaySave'
  awayForm.append(awayMsg,awaySave)
  statusBox.append(statusHead,seg,awayForm)
  // Nickname: inline form, live on the server.
  const nickBox=el('div','','upSection')
  const nickEdit=button('upNickEdit','Change nickname','pencil','upAction')
  const nickForm=el('form','','upNickForm'); nickForm.autocomplete='off'; nickForm.hidden=true; nickForm.noValidate=true
  const nickLabel=el('label','New nickname'), nick=el('input')
  nick.id='upNick'; nick.minLength=3; nick.maxLength=30; nick.spellcheck=false; nick.setAttribute('aria-describedby','upNickError')
  nickLabel.append(nick)
  const nickRow=el('div','','upRow'), nickSave=el('button','Save','primary'), nickCancel=el('button','Cancel')
  nickSave.id='upNickSave'; nickCancel.id='upNickCancel'; nickCancel.type='button'
  nickRow.append(nickCancel,nickSave)
  const nickError=el('p','','upError'); nickError.id='upNickError'; nickError.setAttribute('role','alert')
  nickForm.append(nickLabel,nickError,nickRow)
  nickBox.append(nickEdit,nickForm)
  // Identity and app shortcuts.
  const tools=el('div','','upSection upTools')
  const copy=button('upCopyUid','Copy TS6 UID','copy','upAction')
  const identity=button('upIdentity','Identity & Security','shield','upAction')
  const sheet=button('upShortcuts','Shortcuts','keys','upAction'); sheet.setAttribute('aria-label','Keyboard shortcuts')
  const voice=button('upVoice','Voice settings','settings','upAction')
  // Not an admin here: the one place to fix it (privilege key, your TeamSpeak identity, ask an admin).
  const admin=button('upBecomeAdmin','Become admin…','shield','upAction'); admin.setAttribute('aria-haspopup','dialog'); admin.hidden=true
  tools.append(admin,copy,identity,sheet,voice)
  const status=el('p','','upStatus'); status.id='upStatus'; status.setAttribute('role','status')
  const commanderBox=el('div','','upSection sw-row'), commander=el('button','','oa-switch'), hint=el('small')
  commander.type='button'; commander.id='upCommander'; hint.id='upCommanderHint'
  commander.setAttribute('role','switch'); commander.setAttribute('aria-label','Channel commander'); commander.setAttribute('aria-describedby',hint.id)
  commanderBox.append(el('b','Channel commander'),hint,commander)
  let changing=null
  async function toggleCommander(){
    if(changing || state()?.rights?.commander!==true || !self()) return
    const mine=changing={on:!self().isChannelCommander}
    refused.replaceChildren(); render()
    const error=await api.request('commander',mine).catch(()=> 'Couldn’t reach the server.')
    if(changing!==mine) return
    changing=null; render()
    if(error && isOpen()) refused.replaceChildren(denial({title:'Channel commander didn’t change.',text:error}))
    else if(error) warn?.(error)
    return error
  }
  commander.onclick=toggleCommander
  const refused=el('div')
  card.append(name,presence,facts,statusBox,commanderBox,refused,nickBox,tools,status)
  pop.append(banner,face,card)
  document.body.append(pop)

  me.setAttribute('aria-haspopup','dialog'); me.setAttribute('aria-expanded','false'); me.setAttribute('aria-controls','userPop')
  let pendingAway=false, pendingNick=false, uid='', infoTurn=0, statusTimer, refocus=false
  const isOpen=()=>pop.matches(':popover-open')
  const self=()=>{const s=state();return s?.people.find(p=>p.id===s.self)}

  function place(){
    // Right above the whole voice dock (Voice Connected row included, so
    // Connection info and Disconnect stay reachable), left-aligned with it.
    const dock=me.closest('footer')||me.closest('.controls')||me, r=dock.getBoundingClientRect(), w=pop.offsetWidth
    pop.style.left=Math.max(8,Math.min(r.left+8,innerWidth-w-8))+'px'
    pop.style.top='auto'
    pop.style.bottom=Math.max(8,innerHeight-r.top+8)+'px'
    pop.style.maxHeight=Math.max(160,r.top-16)+'px'
  }
  function say(text){
    clearTimeout(statusTimer)
    status.textContent=text
    if(text) statusTimer=setTimeout(()=>{status.textContent=''},4000)
  }
  function render(){
    const s=state(), p=self()
    if(!s || !p) return
    name.textContent=p.name; name.title=p.name
    // Your roster entry, so your uploaded TeamSpeak avatar shows (and follows a change).
    face.replaceChildren(avatar(p.name,p),dot)
    dot.className='upDot'+(p.isAway?' away':'')
    dot.title=p.isAway?'Away':'Online'
    presence.textContent=p.isAway?('Away'+(p.awayMessage?` — ${p.awayMessage}`:'')):'Online'
    presence.classList.toggle('away',!!p.isAway)
    const ch=s.channels.find(c=>c.id===s.channel)
    fact.connection.textContent=(s.browsing?'Connected · voice off':'Voice connected')+(s.ping!=null?` · ${Math.round(s.ping)} ms`:'')+(s.browsing?'':p.deaf?' · Deafened':p.muted?' · Muted':'')
    fact.server.textContent=server() || s.server
    fact.server.title=s.server
    // What the server sees: your server groups, by name.
    const r=role?.(p)
    fact.role.textContent=r?.text ?? '—'
    fact.role.title=r?`${s.server} gives this identity: ${r.text}`:''
    admin.hidden=!becomeAdmin || !!r?.admin
    fact.channel.textContent=ch?.name || '—'
    fact.uid.textContent=uid?uid.slice(0,10)+'…':'—'
    fact.uid.title=uid
    online.setAttribute('aria-pressed',String(!p.isAway)); away.setAttribute('aria-pressed',String(!!p.isAway))
    const allowed=s.rights?.commander, on=!!p.isChannelCommander
    commander.setAttribute('aria-checked',String(on))
    commander.disabled=!!changing || allowed!==true
    commanderBox.classList.toggle('is-na',allowed!==true)
    hint.textContent=allowed===true?'Shows CMDR by your name. Commander radio reaches you.'
      : allowed===undefined?'This server hasn’t confirmed your commander rights.'
      : on?`${s.server} took the right away, so it can’t be switched off now. It clears when you leave the server.`
      : `${s.server} hasn’t given you this. An admin can.`
    online.disabled=away.disabled=awaySave.disabled=pendingAway
    awaySave.textContent=p.isAway?'Update':'Set Away'
    nickSave.disabled=nickCancel.disabled=nick.disabled=pendingNick
    if(!nickForm.hidden && !pendingNick) nickSave.textContent='Save'
  }
  function loadUid(){
    const turn=++infoTurn
    api.identity('info').then(r=>{
      if(turn!==infoTurn) return
      const value=r?.info?.uid
      uid=typeof value==='string' && UID.test(value)?value:''
      copy.disabled=!uid
      render()
    },()=>{ if(turn===infoTurn){ uid=''; copy.disabled=true; render() } })
  }
  function open(){
    if(!state() || isOpen()) return
    closeOthers?.()
    const p=self()
    awayMsg.value=p?.isAway?p.awayMessage:''
    hideNick(); say(''); refused.replaceChildren()
    copy.disabled=!uid
    render()
    pop.showPopover(); place()
    me.setAttribute('aria-expanded','true')
    ;(p?.isAway?away:online).focus()
    loadUid()
  }
  function hide(focus=false){
    if(isOpen()) pop.hidePopover()
    me.setAttribute('aria-expanded','false')
    hideNick()
    if(focus) me.focus()
  }
  function showNick(){
    const p=self()
    nickForm.hidden=false; nickEdit.hidden=true
    nick.value=p?.name??''; nickError.textContent=''; nick.removeAttribute('aria-invalid')
    render()
    nick.focus(); nick.select()
  }
  function hideNick(focus=false){
    if(nickForm.hidden) return
    nickForm.hidden=true; nickEdit.hidden=false; nickError.textContent=''
    if(focus) nickEdit.focus()
  }

  async function setAway(on,message=awayMsg.value){
    if(pendingAway || !state()) return
    pendingAway=true; render()
    let error
    try{ error=await api.request('away',{away:on,message:on?message:''}) }
    catch{ error='Could not change your status.' }
    pendingAway=false; render()
    if(error){ say(error); warn?.(error); return error }
    if(!on) awayMsg.value=''
    say(on?'Status set to Away.':'Status set to Online.')
  }
  async function rename(){
    if(pendingNick) return
    const value=nick.value.trim(), p=self()
    const fail=text=>{ nickError.textContent=text; nick.setAttribute('aria-invalid','true'); nick.focus() }
    if(value.length<3 || value.length>30) return fail('Use 3 to 30 characters.')
    if(/[\p{Cc}\p{Bidi_Control}]/u.test(value)) return fail('Nicknames cannot contain control characters.')
    if(p && value===p.name){ hideNick(true); return }
    nickError.textContent=''; nick.removeAttribute('aria-invalid')
    pendingNick=true; nickSave.textContent='Saving…'; render()
    let error
    try{ error=await api.request('nickname',{nickname:value}) }
    catch{ error='Could not change your nickname.' }
    pendingNick=false; render()
    if(error) return fail(nicknameError(error,value))
    hideNick(true)
    say(`Nickname changed to ${value}.`)
  }
  // Copy through a copy event (works under the page's user activation), with
  // the async clipboard as a fallback. Only the public UID is ever copied.
  function copyUid(){
    if(!uid) return say('Identity unavailable. Open Identity & Security.')
    const value=uid
    let done=false
    const put=e=>{ e.clipboardData.setData('text/plain',value); e.preventDefault(); e.stopImmediatePropagation(); done=true }
    document.addEventListener('copy',put,true)
    try{ document.execCommand('copy') }catch{ /* fall through */ }
    document.removeEventListener('copy',put,true)
    const shown=ok=>{
      copy.lastChild.textContent=ok?'Copied!':'Copy TS6 UID'
      copy.classList.toggle('copied',ok)
      say(ok?'TS6 UID copied.':'Could not copy. Open Identity & Security to copy it from there.')
      if(ok) setTimeout(()=>{ copy.lastChild.textContent='Copy TS6 UID'; copy.classList.remove('copied') },1600)
    }
    if(done) return shown(true)
    if(!navigator.clipboard) return shown(false)
    navigator.clipboard.writeText(value).then(()=>shown(true),()=>shown(false))
  }

  me.onclick=()=>isOpen()?hide(true):open()
  close.onclick=()=>hide(true)
  online.onclick=()=>{ if(self()?.isAway) void setAway(false) }
  away.onclick=()=>{ if(!self()?.isAway) void setAway(true); else awayMsg.focus() }
  awayForm.onsubmit=e=>{ e.preventDefault(); void setAway(true) }
  nickEdit.onclick=showNick
  nickCancel.onclick=()=>hideNick(true)
  nickForm.onsubmit=e=>{ e.preventDefault(); void rename() }
  nick.oninput=()=>{ nickError.textContent=''; nick.removeAttribute('aria-invalid') }
  copy.onclick=copyUid
  identity.onclick=()=>{ hide(); openIdentity(me) }
  sheet.onclick=()=>{ hide(); openSheet() }
  voice.onclick=()=>{ hide(); openSettings() }
  // Escape: the rename form first, then the card. Capture phase, ahead of the
  // app's panel and call-view handling; a modal dialog keeps its own Escape.
  addEventListener('keydown',e=>{
    if(e.key!=='Escape' || !isOpen() || document.querySelector('dialog[open]')) return
    e.preventDefault(); e.stopImmediatePropagation()
    if(e.repeat) return
    if(!nickForm.hidden && pop.contains(document.activeElement)) hideNick(true)
    else hide(true)
  },true)
  // A click elsewhere closes the card; focus returns to #me unless the click
  // landed on a control that took focus itself (a button, field or link).
  const control='button,input,textarea,select,a[href],[contenteditable=""],[contenteditable="true"],[tabindex]:not([tabindex="-1"])'
  document.addEventListener('pointerdown',e=>{
    if(!isOpen() || pop.contains(e.target) || me.contains(e.target)) return
    hide(); refocus=true
  },true)
  document.addEventListener('pointerup',()=>{
    if(!refocus) return
    refocus=false
    setTimeout(()=>{
      const a=document.activeElement
      if((!a?.matches?.(control) || pop.contains(a)) && me.isConnected && !me.closest('[hidden],[inert]')) me.focus({preventScroll:true})
    })
  },true)
  addEventListener('resize',()=>{ if(isOpen()) place() })

  admin.onclick=()=>{ hide(); becomeAdmin?.(me) }
  return {
    open, close:hide,
    // Right-click yourself > Change nickname…: the card, straight to the form.
    openNickname(){ if(!state()) return; if(!isOpen()) open(); showNick() },
    get isOpen(){return isOpen()},
    update(){ if(isOpen()) render() },
    // For the Sound Deck's squares: the same switches as on the card. Each
    // resolves to the sentence shown when the server refused, else nothing.
    toggleCommander, setAway,
    // The dock button itself: name and status for pointer and screen reader.
    me(p){
      me.classList.toggle('isAway',!!p.isAway)
      const small=me.querySelector('small')
      if(small && p.isAway) small.textContent='Away'+(p.awayMessage?` · ${p.awayMessage}`:'')
      const now=p.isAway?'Away'+(p.awayMessage?': '+p.awayMessage:''):'Online'
      tip(me,{name:`${p.name} · ${p.isAway?'Away':'Online'}`,what:'Status, nickname and identity.'})
      me.setAttribute('aria-label',`${p.name}, ${now}. Open your profile`)
    },
    reset(){ hide(); changing=null; pendingAway=pendingNick=false; uid=''; infoTurn++; say('') },
  }
}
