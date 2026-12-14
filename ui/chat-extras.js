import {chimes} from './chimes.js'
import {mentions,webAddress} from './rich-message.js'
// Server chat scope, private typing indicator, link confirmation, mention
// highlight and notification tones. current() returns the app's live
// {state, room, viewing}; viewing = the conversation pane is visible.
const TYPING_MS=6000, COMPOSE_EVERY=4000, LINKS='soundstage.links.v1'
export function createChatExtras({api,$,warn,current,rerender}){
  const typing=new Map(), composed=new Map()
  let links=localStorage.getItem(LINKS)!=='0', pendingLink=null
  const self=state=>state?.people.find(p=>p.id===state.self)

  // Server chat is a broadcast: label it on the composer itself.
  function scope(){
    const {state,room}=current(), server=room==='server'
    $('composeScope').hidden=!server
    $('composer').classList.toggle('serverWide',server)
    if(server && state) $('text').placeholder=`Message everyone on ${state.server}`
    showTyping()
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

  function received(m){
    const {state,room,viewing}=current()
    if(m.own){ composed.delete(m.room); return }
    if(m.room.startsWith('dm:')) clearTyping(m.room)
    const watching=viewing && room===m.room && document.hasFocus()
    if(m.room.startsWith('dm:')){ if(!watching) chimes.play('dm') }
    else if(mentions(m.text,self(state)?.name).length) chimes.play('mention')
    else if(m.room==='server' && !watching) chimes.play('server')
  }

  // Options for richMessage: highlight our own name in others' messages.
  const rich=m=>({links,mention:m.own?undefined:self(current().state)?.name})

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
  return {scope,composing,roster,received,rich,reset}
}
