import {chimes} from './chimes.js'
import {icon} from './icons.js'
import {analyze,webAddress} from './rich-message.js'
import {CHAT_BYTES,byteLength} from './composer.js'
// Server chat scope, private typing indicator, link confirmation, mention
// highlight and notification tones. current() returns the app's live
// {state, room, viewing}; viewing = the conversation pane is visible.
const TYPING_MS=6000, COMPOSE_EVERY=4000, LINKS='soundstage.links.v1'
export function createChatExtras({api,$,warn,current,rerender}){
  const typing=new Map(), composed=new Map()
  let links=localStorage.getItem(LINKS)!=='0', pendingLink=null
  const self=state=>state?.people.find(p=>p.id===state.self)

  // The server broadcast is not a chat room: label it on the composer itself,
  // with a way back to the channel chat (the button's handler is the app's).
  function scope(){
    const {state,room}=current(), server=room==='server'
    $('composeScope').hidden=!server
    $('composer').classList.toggle('serverWide',server)
    if(server && state) $('text').placeholder=`Broadcast to everyone on ${state.server}`
    showTyping()
  }

  // Hover / focus actions on a message. Icon-only buttons with no text node,
  // so selecting and copying messages still yields exactly what was sent.
  const live=document.createElement('div')
  live.className='srOnly'; live.setAttribute('role','status')
  document.body.append(live)
  function actionButton(name,label){
    const b=document.createElement('button')
    b.type='button'; b.className='msgAction '+name
    b.title=label; b.setAttribute('aria-label',label)
    b.append(icon(name))
    return b
  }
  function copyText(value,button){
    let done=false
    const put=e=>{ e.clipboardData.setData('text/plain',value); e.preventDefault(); e.stopImmediatePropagation(); done=true }
    document.addEventListener('copy',put,true)
    try { document.execCommand('copy') } catch { /* fall through */ }
    document.removeEventListener('copy',put,true)
    const show=ok=>{
      clearTimeout(button.reset)
      button.dataset.state=ok?'copied':'failed'
      const label=ok?'Copied':'Copy failed. Select the text and press Ctrl+C.'
      button.title=label; button.setAttribute('aria-label',label); live.textContent=ok?'Message copied':label
      button.reset=setTimeout(()=>{ delete button.dataset.state; button.title='Copy text'; button.setAttribute('aria-label','Copy text') },1600)
    }
    if(done) return show(true)
    if(!navigator.clipboard) return show(false)
    navigator.clipboard.writeText(value).then(()=>show(true),()=>show(false))
  }
  // Quote reply: "> " before every line, then a fresh line for the reply,
  // appended at the end of the current draft. Never sends anything.
  function quote(m){
    const text=$('text')
    if(text.disabled) return
    // Quote the author's own words; lines they quoted themselves stay out.
    const all=m.text.replace(/\n+$/,'').split('\n'), own=all.filter(l=>!/^>\s/.test(l))
    const lines=(own.some(l=>l.trim())?own:all).map(l=>'> '+l).join('\n')+'\n'
    const value=text.value, glue=value && !value.endsWith('\n') ? '\n' : ''
    const next=value+glue+lines
    if(byteLength(next)>CHAT_BYTES)
      return warn(`No room to quote: messages can be up to ${CHAT_BYTES.toLocaleString('en-US')} bytes.`)
    text.focus({preventScroll:true})
    text.setSelectionRange(value.length,value.length)
    let inserted=false
    // insertText keeps native undo; fall back if the editor refused it.
    try { inserted=document.execCommand('insertText',false,glue+lines) } catch { /* unsupported */ }
    if(!inserted || text.value!==next){
      text.value=value
      text.setRangeText(glue+lines,value.length,value.length,'end')
      text.dispatchEvent(new Event('input',{bubbles:true}))
    }
    live.textContent=`Quoting ${m.author}`
  }
  // Pin message… (ui/pins.js): set by the app once pins exist.
  let pinMessage=null
  function actions(m){
    const bar=document.createElement('div')
    bar.className='msgActions'
    bar.setAttribute('role','toolbar'); bar.setAttribute('aria-label',`Message from ${m.author}`)
    const copy=actionButton('copy','Copy text'), reply=actionButton('quote','Quote reply')
    copy.onclick=()=>copyText(m.text,copy)
    reply.onclick=()=>quote(m)
    bar.append(copy,reply)
    if(pinMessage?.can()){
      const pin=actionButton('pin','Pin message…')
      pin.setAttribute('aria-haspopup','dialog')
      pin.onclick=()=>pinMessage.pin(m)
      bar.append(pin)
    }
    return bar
  }

  function showTyping(){
    const {room}=current(), entry=room && typing.get(room)
    $('typing').textContent=entry?`${entry.name} is typing…`:''
  }
  function clearTyping(key){
    const entry=typing.get(key)
    if(!entry) return
    clearTimeout(entry.timer); typing.delete(key)
    showTyping()
  }
  // The peer's client is typing to us. Only for a live roster entry with the
  // same session reference; anything stale or unknown is dropped.
  function composing({room,ref,closed}){
    const {state}=current()
    const p=state?.people.find(q=>'dm:'+q.id===room && q.ref===ref)
    if(!p || p.id===state.self || closed) return clearTyping(room)
    clearTimeout(typing.get(room)?.timer)
    typing.set(room,{ref,name:p.name,timer:setTimeout(()=>clearTyping(room),TYPING_MS)})
    showTyping()
  }
  // Tell the recipient we are typing, at most every 4 s, only to the live
  // recipient this DM is bound to.
  $('text').addEventListener('input',()=>{
    const {state,room}=current()
    if(!state || !room?.startsWith('dm:') || $('text').disabled || !$('text').value.trim()) return
    const p=state.people.find(q=>'dm:'+q.id===room)
    if(!p?.ref || p.id===state.self) return
    const last=composed.get(room)
    if(last?.ref===p.ref && performance.now()-last.at<COMPOSE_EVERY) return
    composed.set(room,{ref:p.ref,at:performance.now()})
    api.request('composing',{room,ref:p.ref}).catch(()=>{})
  })

  // Roster update: drop indicators of departed or replaced people; tones for
  // people joining or leaving our own channel (not for our own moves).
  function roster(before,after){
    for(const [key,entry] of typing) if(!after.people.some(p=>'dm:'+p.id===key && p.ref===entry.ref)) clearTyping(key)
    for(const key of composed.keys()) if(!after.people.some(p=>'dm:'+p.id===key)) composed.delete(key)
    if(!before || before.channel!==after.channel) return
    const here=s=>new Map(s.people.filter(p=>p.channel===s.channel && p.id!==s.self).map(p=>[p.id+'/'+p.ref,p]))
    const was=here(before), now=here(after)
    if([...now.keys()].some(k=>!was.has(k))) chimes.play('join')
    else if([...was.keys()].some(k=>!now.has(k))) chimes.play('leave')
  }

  // Stamps the message once, at arrival (Wave 029): m.links (parsed http(s)
  // addresses), m.mention + m.nick (your server nickname right now, outside
  // code, markup and addresses; never your own messages or a verified AI
  // notice). The highlight, the Mentions me filter and the mention sound all
  // read these, so they agree, and a later rename changes none of them.
  function received(m){
    const {state,room,viewing}=current()
    if(m.own){ composed.delete(m.room); m.links=analyze(m.text).links; m.mention=false; return }
    if(m.room.startsWith('dm:')) clearTyping(m.room)
    const watching=viewing && room===m.room && document.hasFocus()
    // A verified AI join/leave notice names its owner but needs nobody: no
    // mention chime (showcase-026 D5; the chyron has no mention marks either).
    const aiNotice=!!state?.people.some(p=>p.id===m.from && p.ai) && /^.{1,40}? (?:joined (?:for |\(owner: )|left\. It no longer hears )/u.test(m.text)
    const nick=aiNotice?undefined:self(state)?.name, seen=analyze(m.text,nick)
    m.links=seen.links; m.mention=seen.mention; m.nick=seen.mention?nick:undefined
    if(m.room.startsWith('dm:')){ if(!watching) chimes.play('dm') }
    else if(m.mention) chimes.play('mention')
    else if(m.room==='server' && !watching) chimes.play('server')
  }

  // Options for richMessage: highlight your name where it was found at arrival.
  const rich=m=>({links,mention:m.mention?m.nick:undefined})

  // Links: never fetched or previewed; opening always asks first.
  function ask(text){
    const url=webAddress(text)
    if(!url) return
    pendingLink=url.href
    $('linkHref').textContent=url.href
    $('linkHost').textContent=url.host
    const notes=[]
    if(/(^|\.)xn--/i.test(url.hostname)) notes.push('This host uses international characters, shown here in punycode (xn--). Check it is the site you expect.')
    if(url.protocol==='http:') notes.push('This link is not encrypted (http).')
    if(text!==url.href) notes.push(`Written in the message as: ${text}`)
    $('linkNote').textContent=notes.join(' ')
    $('linkNote').hidden=!notes.length
    $('linkConfirm').showModal()
  }
  function activate(e){
    const node=e.target.closest?.('.richLink')
    if(!node || !$('messages').contains(node)) return
    // Selecting part of a link to copy it is not a request to open it.
    if(e.type==='click' && !getSelection().isCollapsed && node.contains(getSelection().anchorNode)) return
    if(e.type==='keydown' && e.key!=='Enter' && e.key!==' ') return
    e.preventDefault()
    ask(node.textContent)
  }
  $('messages').addEventListener('click',activate)
  $('messages').addEventListener('keydown',activate)
  $('linkCancel').onclick=()=>$('linkConfirm').close('cancel')
  $('linkConfirm').onclose=()=>{pendingLink=null}
  $('linkOpen').onclick=async()=>{
    const href=pendingLink
    $('linkConfirm').close('open')
    if(!href) return
    const error=await api.openExternal(href)
    if(error) warn(error)
  }

  // Settings toggles, stored on this device.
  $('chimes').checked=chimes.enabled
  $('chimes').onchange=()=>{
    chimes.enabled=$('chimes').checked
    if(chimes.enabled) chimes.play('dm')
  }
  $('links').checked=links
  $('links').onchange=()=>{
    links=$('links').checked
    localStorage.setItem(LINKS,links?'1':'0')
    rerender()
  }

  function reset(){
    for(const entry of typing.values()) clearTimeout(entry.timer)
    typing.clear(); composed.clear()
    $('typing').textContent=''
    $('composeScope').hidden=true
    $('composer').classList.remove('serverWide')
  }
  return {scope,composing,roster,received,rich,actions,reset,
    // Pins: a link key goes through the same confirmation as a chat link.
    askLink:href=>ask(href), onPin(o){ pinMessage=typeof o?.pin==='function' && typeof o.can==='function' ? o : null }}
}
