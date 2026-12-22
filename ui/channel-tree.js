import {icon} from './icons.js'
// Channel facts for the voice row's hover/focus detail (topic, Limit, Talk power…).
import {detailOf as rowDetail,factsOf,roomCard} from './channel-facts.js'
import {denial,denialFrom} from './denial.js'
import {chimes} from './chimes.js'
import {streamer} from './streamer-mode.js'
import {tip} from './tooltip.js'
import {userNotes} from './user-notes.js'
// Channel icons (TeamSpeak built-in or the server's own; the lock wins).
import {channelGlyph} from './ts-icons.js'
// Ctrl+K: what a channel result does depends on Clicking a channel joins
// voice; @person results open the person-bound direct message.
import {prefs,roomPrefs} from './prefs.js'
import {messagePerson,openSectionMenu} from './moderation.js'

const el=(tag,cls,text='')=>{
  const node=document.createElement(tag)
  node.className=cls;node.textContent=text
  return node
}

// Session.snapshot supplies a preorder walk, not parent IDs. Keep IDs as strings.
function branches(state,unread,listed=()=>true){
  const roots=[], stack=[], byId=new Map()
  for(const channel of state.channels){
    stack.length=Math.min(stack.length,channel.depth)
    const parent=stack.at(-1)
    const branch={channel,children:[],people:[],parent,unread:unread.has(channel.id)}
    const siblings=parent?.children ?? roots
    siblings.push(branch)
    stack.push(branch)
    byId.set(channel.id,branch)
    for(let ancestor=parent;ancestor;ancestor=ancestor.parent){
      if(channel.id===state.channel) ancestor.inside=channel.name
      if(branch.unread) ancestor.childUnread=true
    }
  }
  for(const p of state.people) if(listed(p)) byId.get(p.channel)?.people.push(p)
  return {roots,byId}
}

// Collapsed channels per server (soundstage.tree.collapsed.v1). The server
// key is a salted SHA-256 of the address you connected to, never the address
// itself. Written only when you collapse or expand a channel; channels that
// no longer exist are dropped when it is restored and on the next write.
const COLLAPSE_STORE='soundstage.tree.collapsed.v1', MAX_SERVERS=50, MAX_IDS=500
const CHANNEL_ID=/^\d{1,20}$/
function readCollapsed(){
  try {
    const d=JSON.parse(localStorage.getItem(COLLAPSE_STORE) ?? 'null')
    if(d?.v===1 && typeof d.salt==='string' && /^[0-9a-f]{32}$/.test(d.salt) && d.servers && typeof d.servers==='object' && !Array.isArray(d.servers)) return d
  } catch { /* corrupt: starts again on the next write */ }
  return null
}
const idsOf=entry=>Array.isArray(entry?.ids) ? entry.ids.filter(id=>typeof id==='string' && CHANNEL_ID.test(id)).slice(0,MAX_IDS) : []
// One spelling per server: lower case, default voice port 9987 added. Kept
// as it was (not ui/endpoint.js): saved collapse keys are hashes of this
// exact spelling.
export function endpoint(address){
  let a=String(address ?? '').trim().toLowerCase()
  if(/:\d{1,5}$/.test(a) && (a.startsWith('[') || a.split(':').length===2)) return a
  if(!a.startsWith('[') && a.includes(':')) a=`[${a}]`
  return a+':9987'
}
async function serverKey(salt,address){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\n'+endpoint(address)))
  return [...new Uint8Array(digest)].slice(0,16).map(b=>b.toString(16).padStart(2,'0')).join('')
}
// A drag must travel this far (CSS px) before it starts; shorter is a click.
const DRAG_THRESHOLD=6

// join(c): join voice in that channel (moving there first when needed);
// browsing(): connected with voice off, so voice rows offer Join on hover
// and focus (shell-nav-ux-027 V1). press: ui/press-hold.js. A redraw during
// a press waits for its click; the owner draws everything again afterwards.
export function createChannelTree({api,choose,renderPeer,openChat,drop,say,quiet,join=null,browsing=()=>false,listed=()=>true,press=null}){
  const category=document.getElementById('category'), channels=document.getElementById('channels')
  const filter=document.getElementById('filter'), collapsed=new Set()
  let current, byId=new Map(), people=new Map(), last=null

  // ---- Persistent collapse
  // address: this connection's server; restore: ids read for it (once).
  let address=null, restore=null, writes=Promise.resolve()
  async function server(value,identity){
    address=typeof value==='string' && value.trim() ? value : null
    restore=null
    const data=address && readCollapsed(), mine=++connection
    if(!address) return
    const [key,settings]=await Promise.all([data && serverKey(data.salt,address).catch(()=>null),roomPrefs(endpoint(address),identity).catch(()=>null)])
    if(mine!==connection) return
    if(key) restore=new Set(idsOf(data.servers[key]))
    if(settings){ store=settings; followed=settings.ids; only=settings.only }
    if(last){ render(...last); if(only) applyMode() }
  }
  function persist(){
    const mine=address
    if(!mine) return
    writes=writes.then(async()=>{
      const data=readCollapsed() ?? {v:1,salt:[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join(''),servers:{}}
      const key=await serverKey(data.salt,mine)
      if(address!==mine) return
      const ids=[...collapsed].filter(id=>CHANNEL_ID.test(id) && byId.has(id)).slice(0,MAX_IDS)
      if(ids.length) data.servers[key]={ids,at:Date.now()}
      else delete data.servers[key]
      const keys=Object.keys(data.servers).sort((a,b)=>(Number(data.servers[a]?.at) || 0)-(Number(data.servers[b]?.at) || 0))
      for(const k of keys.slice(0,Math.max(0,keys.length-MAX_SERVERS))) delete data.servers[k]
      if(Object.keys(data.servers).length) localStorage.setItem(COLLAPSE_STORE,JSON.stringify(data))
      else localStorage.removeItem(COLLAPSE_STORE)
    }).catch(()=>{ /* storage unavailable: this run only */ })
  }

  // ---- Who’s shown. Connect already subscribed every room it could. Never
  // probe those skipped by the server except on an explicit click.
  let connection=0, store, only=false, followed=new Set(), previousPeople=new Map()
  const head=el('div','treeHead'), more=el('button','oa-icbtn'), progress=el('div','treeProgress')
  const status=el('span',''), cancel=el('button','','Cancel')
  category.before(head,progress);head.append(category,more);more.append(icon('more'))
  more.type=cancel.type='button'; more.setAttribute('aria-label','Who’s shown');more.setAttribute('aria-haspopup','menu')
  tip(more,{name:'Who’s shown'});progress.hidden=true;status.setAttribute('role','status');progress.append(status,cancel)
  const pending=new Map(), denied=new Set()
  let active=null, timer, completed=0
  function save(){ store?.save(followed,only) }
  function stop(){
    clearTimeout(timer);timer=null;pending.clear();progress.hidden=true;completed=0
  }
  cancel.onclick=()=>{ stop();only=false;save();more.focus();say(active?'Stopping after this room.':'Stopped. Rooms already changed stay that way.') }
  function showProgress(wait=0){
    const n=pending.size
    progress.hidden=!n
    if(!n){completed=0;return}
    status.textContent=wait?`Waiting ${wait} s · ${n} left`:`Rooms: ${completed} of ${completed+n}`
  }
  // One request at a time, including manual changes during a bulk update.
  // A second choice for the same room supersedes any outstanding choice.
  function enqueue(c,show,follow=false){
    pending.set(c.id,{show,follow});showProgress()
    if(!active && !timer) timer=setTimeout(next,0)
  }
  async function next(){
    timer=null
    if(!pending.size) return
    const [id,task]=pending.entries().next().value, c=byId.get(id)?.channel
    const {show,follow}=task
    active=task
    let error=null, wait=0
    if(c && id!==current && (show?c.roster!=='known':c.roster==='known' && !followed.has(id))){
      error=await api.request('roster',{channel:id,show}).catch(()=> 'Could not update this room.')
      if(active!==task) return
      wait=Number(/Try again in (\d+) s\.$/.exec(error)?.[1] || 0)
    }
    active=null
    // A gate check is one attempt. Still respect a flood wait for queued rooms.
    if(pending.get(id)===task && (!wait || c.roster==='unknown')){
      pending.delete(id);completed++
      if(error){
        if(show && c.roster==='unknown' && error==='This server doesn’t show you who is in that room.') denied.add(id)
        say(error)
      }else{
        denied.delete(id)
        if(follow && byId.has(id)){followed.add(id);save()}
      }
      if(last && (follow || error)) render(...last)
    }
    showProgress(wait)
    if(pending.size) timer=setTimeout(next,wait?wait*1000+250:800)
  }
  function applyMode(){
    for(const {channel:c} of byId.values()){
      if(c.id===current || c.roster==='unknown') continue
      const show=!only || followed.has(c.id)
      if(show!==(c.roster==='known') || pending.has(c.id)) enqueue(c,show)
    }
  }
  more.onclick=()=>{
    const opt=(mode,label,sub)=>({kind:'opt',label,sub,checked:only===mode,run:()=>{only=mode;save();applyMode()}})
    openSectionMenu({label:'Who’s shown',className:'treeOptions',head:el('b','nt-head','Who’s shown'),items:[null,
      opt(false,'Every room','Rooms the server hides say “Hidden by server”.'),
      opt(true,'Only my room and rooms I follow','Other rooms hide who’s in them. Joining a room shows it.'),
    ]},{anchor:more})
  }
  function follow({id}){
    const c=byId.get(id)?.channel
    if(!c) return
    if(!followed.has(c.id) && (c.roster!=='known' || pending.has(c.id))) return enqueue(c,true,true)
    if(followed.delete(c.id)){
      if(only && c.id!==current) enqueue(c,false)
    }else followed.add(c.id)
    save();render(...last)
  }
  const card=roomCard({lookup:id=>byId.has(id)?{...byId.get(id),state:last[0],followed:followed.has(id)}:null,join,follow})
  function changes(state,old){
    // Compare only continuously visible rooms. Initial rosters and subscribe
    // replays aren't arrivals, and an unsubscribe isn't a mass departure.
    const now=new Map(), notices=[]
    for(const p of state.people) if(p.id!==state.self && followed.has(p.channel)) now.set(p.id,p)
    function note(p,kind){
      const id=p.channel, c=byId.get(id)?.channel
      if(!followed.has(id) || old.get(id)?.channel.roster!=='known' || c?.roster!=='known' || quiet(id) || pending.has(id)) return
      if(id!==current) chimes.play(kind) // chat-extras owns our room's sound
      notices.push(`${userNotes.displayName(p)} ${kind==='join'?'joined':'left'} ${c.name}`)
    }
    if(last && state!==last[0] && !chimes.quiet){
      for(const [id,p] of now) if(previousPeople.get(id)?.channel!==p.channel) note(p,'join')
      for(const [id,p] of previousPeople) if(now.get(id)?.channel!==p.channel) note(p,'leave')
      if(notices.length && document.getElementById('ntToasts').checked && !document.querySelector('dialog:modal'))
        say(streamer.armed?'Someone joined or left a room you follow.':notices.join(' · '))
    }
    previousPeople=now
  }
  function roomActions({id}){
    const c=byId.get(id)?.channel
    if(!c) return []
    const follows=followed.has(id), hidden=c.roster==='hidden'
    const step=(delta,label,key)=>({label,className:'tgRow treeStep',value:'Alt Shift '+key,disabled:!stepTo(c,delta),run:()=>shiftRoom(c,delta)})
    return [
      ['Room info',()=>card.open(id)],
      [follows?'Unfollow':'Follow',()=>follow(c),'',follows?'Stop join and leave alerts for this room.':'Keep its people shown and tell me when someone joins.','bookmark'],
      c.roster!=='known'?[hidden?'Show who’s here':'Check again',()=>enqueue(c,true)]:
        !follows && id!==current && ['Hide who’s here',()=>enqueue(c,false),'','Stops this room’s updates. Less traffic on big servers.','eyeOff'],
      null,step(-1,'Move up','↑'),step(1,'Move down','↓'),null,
    ]
  }

  // ---- Sibling order is a linked list, not an index. Always take the
  // predecessor from the latest preorder, never guess from the channel id.
  const siblings=c=>last[0].channels.filter(ch=>ch.parent===c.parent)
  function stepTo(c,delta){
    const list=siblings(c), i=list.findIndex(ch=>ch.id===c.id)
    if(i<0 || !list[i+delta]) return null
    return delta>0?list[i+1].id:list[i-2]?.id ?? '0'
  }
  function shiftRoom(c,delta){
    const after=stepTo(c,delta)
    if(after) void place(c,{op:'reorder',after})
  }
  // Capture before unread.js: these keys still mean Next/Previous unread
  // everywhere except on a focused room.
  addEventListener('keydown',e=>{
    if(!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey || e.isComposing || !['ArrowUp','ArrowDown'].includes(e.code)) return
    const row=e.target.closest?.('#channels .channelGroup>button.item')
    if(!row) return
    e.preventDefault();e.stopImmediatePropagation()
    const c=byId.get(row.parentElement.dataset.channel)?.channel
    if(c && !e.repeat) shiftRoom(c,e.code==='ArrowUp'?-1:1)
  },true)
  const refused=el('div','treeDenied'), dismiss=el('button','oa-btn','Close')
  refused.popover='auto';document.body.append(refused);dismiss.onclick=()=>refused.hidePopover()
  let moving=false
  async function place(c,action){
    if(moving || byId.get(c.id)?.channel.name!==c.name) return
    const mine=connection, server=last[0].server
    moving=true
    const r=await api.request('moderation',{...action,channel:c.id,name:c.name}).catch(()=>null)
    if(mine!==connection) return
    moving=false
    if(!r || typeof r==='string') return say(r || 'Could not move this room.')
    if(!r.error) return
    const detail=r.detail, order=action.op==='reorder'
    const reason=detail?.code===779?denial({title:'That isn’t possible',text:'A room can’t be placed after itself or after a room in another folder.',detail}):
      order && detail?.code===2568?denial({title:'You can’t reorder rooms here',detail,text:detail.permission==='b_channel_create_child'?
        `${server} only lets people who can create subrooms change the order. Ask an admin.`:`${server} decides who may do this. Ask an admin.`}):denialFrom(r,{server})
    refused.replaceChildren(reason,dismiss);refused.showPopover();dismiss.focus()
  }
  function roomHover(d,x,y){
    const row=document.elementFromPoint(x,y)?.closest('#channels .channelGroup>button.item')
    const b=row && byId.get(row.parentElement.dataset.channel), c=b?.channel, source=d.room
    d.action=null;d.line.remove()
    if(!c || c.id===source.id) return
    const r=row.getBoundingClientRect(), part=(y-r.top)/r.height, below=part>.7
    let label
    if(part>=.3 && !below){
      for(let a=b;a;a=a.parent) if(a.channel.id===source.id) return
      if(c.id===source.parent) return
      d.action={op:'relocate',parent:c.id};label=`Into ${c.name}`
    }else{
      if(c.parent!==source.parent) return
      const list=siblings(c), i=list.indexOf(c), after=below?c.id:list[i-1]?.id ?? '0'
      if(after===source.id || after===(list[list.indexOf(source)-1]?.id ?? '0')) return
      d.action={op:'reorder',after};label=`${below?'Below':'Above'} ${c.name}`
    }
    d.line.firstChild.textContent=label
    d.line.style.top=(below?row.offsetHeight:0)+'px';row.parentElement.append(d.line)
    d.ghost.style.transform=`translate(${Math.round(r.left+18)}px,${Math.round((below?r.bottom:r.top)+4)}px)`
  }

  // ---- Drag a member onto a channel: yourself switches channel, anyone
  // else is a server move (the server decides permission). Esc, a drop
  // outside a channel, or onto their own channel cancels.
  let drag=null, suppress=false
  const rowOf=id=>byId.get(id)?.row
  function mark(){
    if(!drag?.active) return
    if(drag.room) return rowOf(drag.room.id)?.classList.add('treeDragSource')
    document.getElementById('participant'+drag.person.id)?.classList.add('treeDragSource')
    rowOf(drag.person.channel)?.classList.add('treeDragHome')
  }
  function hover(x,y){
    const d=drag
    if(!d?.active) return
    d.x=x; d.y=y
    if(d.room){
      d.ghost.style.transform=`translate(${Math.round(x+14)}px,${Math.round(y+10)}px)`
      return roomHover(d,x,y)
    }
    const id=document.elementFromPoint(x,y)?.closest?.('#channels .channelGroup')?.dataset.channel
    const target=id && byId.has(id) && id!==d.person.channel ? id : null
    for(const n of channels.querySelectorAll('.treeDropTarget')) if(n!==rowOf(target)) n.classList.remove('treeDropTarget')
    rowOf(target)?.classList.add('treeDropTarget')
    d.target=target
    const name=target && byId.get(target).channel.name
    // Your local nickname for them, as on their row (ui/user-notes.js).
    const who=userNotes.displayName(d.person)
    d.ghost.textContent=name ? `Move ${who} to ${name}` : who
    d.ghost.classList.toggle('invalid',!target)
    d.ghost.style.transform=`translate(${Math.round(x+14)}px,${Math.round(y+10)}px)`
  }
  function finish(){
    const d=drag
    if(!d) return
    drag=null
    removeEventListener('pointermove',move,true); removeEventListener('pointerup',up,true)
    removeEventListener('pointercancel',finish,true); removeEventListener('keydown',key,true); removeEventListener('blur',finish)
    d.ghost?.remove();d.line?.remove()
    channels.classList.remove('treeDropping'); document.body.classList.remove('treeDragging')
    for(const n of channels.querySelectorAll('.treeDropTarget,.treeDragSource,.treeDragHome')) n.classList.remove('treeDropTarget','treeDragSource','treeDragHome')
  }
  function move(e){
    const d=drag
    if(!d || e.pointerId!==d.pointer) return
    if(!d.active){
      if(Math.hypot(e.clientX-d.startX,e.clientY-d.startY)<DRAG_THRESHOLD) return
      // A drag, not a click: the list may change under it again.
      press?.end()
      if(drag!==d) return
      d.active=true
      d.ghost=el('div','treeDragGhost'); d.ghost.setAttribute('aria-hidden','true')
      document.body.append(d.ghost)
      if(d.room){
        d.ghost.classList.add('is-lift');d.ghost.append(icon('grip'),d.room.name)
        d.line=el('div','ins');d.line.append(el('span',''));d.line.setAttribute('aria-hidden','true')
      }else channels.classList.add('treeDropping')
      document.body.classList.add('treeDragging')
      mark()
    }
    e.preventDefault()
    hover(e.clientX,e.clientY)
  }
  function up(e){
    const d=drag
    if(!d || e.pointerId!==d.pointer) return
    if(!d.active) return finish()
    // The click that follows this release is not a click on the row.
    suppress=true; setTimeout(()=>{suppress=false})
    hover(e.clientX,e.clientY)
    if(d.room){ finish();if(d.action) void place(d.room,d.action);return }
    const target=d.target && byId.get(d.target)?.channel, p=people.get(d.person.id)
    finish()
    if(target && p && p.ref===d.person.ref && p.channel!==target.id) drop?.(p,target)
  }
  function key(e){
    if(e.key!=='Escape' || !drag) return
    if(drag.active){ e.preventDefault(); e.stopImmediatePropagation() }
    finish()
  }
  channels.addEventListener('pointerdown',e=>{
    if(e.button!==0 || !e.isPrimary || drag) return
    const row=e.target.closest?.('#channels .participant'), p=row && people.get(Number(row.id.replace(/^participant/,'')))
    const id=e.target.closest?.('#channels .channelGroup>button.item')?.parentElement.dataset.channel
    const room=byId.get(id)?.channel
    if(!room && (!p || !drop)) return
    drag={room,person:p && {...p},pointer:e.pointerId,startX:e.clientX,startY:e.clientY,active:false,target:null}
    addEventListener('pointermove',move,true); addEventListener('pointerup',up,true)
    addEventListener('pointercancel',finish,true); addEventListener('keydown',key,true); addEventListener('blur',finish)
  })
  addEventListener('click',e=>{ if(suppress){ suppress=false; e.preventDefault(); e.stopImmediatePropagation() } },true)

  function summary(toggle,name,closed,inside,unread){
    toggle.setAttribute('aria-expanded',String(!closed))
    toggle.classList.toggle('hasUnread',!!(closed && unread))
    toggle.classList.toggle('hasCurrent',!!(closed && inside))
    toggle.title=`${closed?'Expand':'Collapse'} ${name}`+(closed && inside?` · In ${inside}`:'')+(closed && unread?' · Unread':'')
    toggle.setAttribute('aria-label',toggle.title)
  }
  function updateCategory(){
    summary(category,'Voice Channels',channels.hidden,byId.get(current)?.channel.name,channels.querySelector('.item.unread'))
  }
  category.prepend(icon('down'))
  category.onclick=()=>{
    channels.hidden=!channels.hidden
    updateCategory()
  }

  // ---- Ctrl+K finder. The switcher is separate from the tree: searching
  // never changes a disclosure, joins a channel, or temporarily removes a
  // peer shortcut. Channel results say what Enter does there (the same as a
  // click on the row: app.js choose()). "@" scopes it to the people on the
  // server now: Enter messages that person through the direct-message path
  // bound to them (id + ref), never a voice change; someone who left stays
  // listed as unavailable, never replaced by the next person.
  const results=el('div','channelResults')
  results.id='channelResults';results.hidden=true
  results.setAttribute('role','listbox');results.setAttribute('aria-label','Switch channel')
  filter.parentElement.append(results)
  filter.setAttribute('role','combobox')
  filter.setAttribute('aria-autocomplete','list')
  filter.setAttribute('aria-controls',results.id)
  filter.setAttribute('aria-expanded','false')
  filter.placeholder='Channel or @person'
  filter.setAttribute('aria-label','Find a channel, or type @ to find a person')
  // Shown under channel results; read to screen readers as the input's description.
  const hint=el('p','channelHint')
  hint.id='channelHint'; hint.setAttribute('aria-hidden','true')
  hint.append('Type ',el('kbd','','@'),' and a name to message someone')
  filter.setAttribute('aria-describedby',hint.id)
  const stack=filter.closest('.stack')
  let selected, origin, scrollTop, unwind, shownPeople=new Map()

  // One short detail line under a channel result (the same facts as the voice
  // row's tooltip: Limit N, Talk power N, Default, Temporary), or null.
  const detailOf=c=>factsOf(c).join(' · ') || null
  // What Enter (or a click) does with this channel, as app.js choose() does it.
  function verbOf(c){
    if(!browsing()) return c.id===current?'Show channel':'Switch'
    if(prefs.get('clickJoins')) return 'Join voice'
    return c.id===current?'Show channel':'Move here'
  }
  const options=()=>[...results.querySelectorAll('[role=option]')]
  function highlight(option){
    results.querySelector('[aria-selected=true]')?.setAttribute('aria-selected','false')
    selected=option?.id
    if(!option) return filter.removeAttribute('aria-activedescendant')
    option.setAttribute('aria-selected','true')
    filter.setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
  }
  function marked(text,query){
    const index=query?text.toLowerCase().indexOf(query):-1
    if(index<0) return [text]
    return [text.slice(0,index),el('mark','',text.slice(index,index+query.length)),text.slice(index+query.length)]
  }
  function channelOptions(query){
    const out=[]
    for(const {channel:c,parent,unread} of byId.values()){
      if(c.name.toLowerCase().indexOf(query)<0) continue
      const option=el('div','channelResult'), label=el('span','channelName')
      option.id='channelOption'+c.id;option.dataset.channel=c.id
      option.setAttribute('role','option');option.setAttribute('aria-selected','false')
      const path=[]
      for(let b=parent;b;b=b.parent) path.unshift(b.channel.name)
      const verb=verbOf(c)
      option.title=`${verb}: `+[...path,c.name].join(' › ')+(c.locked?' · Protected':'')+(unread?' · Unread':'')
      option.setAttribute('aria-label',option.title)
      label.append(...marked(c.name,query))
      if(path.length) label.append(el('small','',path.join(' › ')))
      const detail=detailOf(c)
      if(detail) label.append(el('span','channelDetail',detail))
      option.append(channelGlyph(c),label,el('span','crVerb',verb))
      if(c.id===current) option.setAttribute('aria-current','true')
      if(unread) option.classList.add('unread')
      option.onclick=()=>pick(option)
      out.push(option)
    }
    return out
  }
  // People on the server now (not you), by your local nickname or their
  // server nickname; both shown when they differ. No notes, no messages.
  function personOption(p,query,gone=false){
    const shown=userNotes.displayName(p), real=p.name
    const option=el('div','channelResult crPerson'), label=el('span','channelName')
    // The ref is in the id: a reconnect under the same client id is a new row.
    option.id='personOption-'+p.ref;option.dataset.person=String(p.id);option.dataset.ref=p.ref
    option.setAttribute('role','option');option.setAttribute('aria-selected','false')
    label.append(...marked(shown,query))
    if(shown!==real){ const small=el('small',''); small.append(...marked(real,query)); label.append(small) }
    const verb=gone?'Not in view':'Message'
    if(gone) option.setAttribute('aria-disabled','true')
    option.title=gone?`${shown} is no longer in your view`:`Message ${shown}`+(shown!==real?` (server nickname ${real})`:'')
    option.setAttribute('aria-label',option.title)
    option.append(icon('message-square'),label,el('span','crVerb',verb))
    option.onclick=()=>pick(option)
    return option
  }
  function personOptions(query,keep){
    const live=[]
    for(const p of people.values()){
      if(p.id===last?.[0]?.self) continue
      const shown=userNotes.displayName(p).toLowerCase(), real=p.name.toLowerCase()
      const at=Math.min(...[shown.indexOf(query),real.indexOf(query)].filter(i=>i>=0))
      if(at===Infinity) continue
      live.push({p,at,shown})
    }
    live.sort((a,b)=>(a.at>0)-(b.at>0) || a.shown.localeCompare(b.shown))
    // By ref: one connection of one person.
    const next=new Map(live.map(({p})=>[p.ref,{p,gone:false}]))
    // Someone listed a moment ago who left (or reconnected as someone new):
    // kept as unavailable while the query is unchanged.
    if(keep) for(const [ref,was] of shownPeople) if(!next.has(ref) && people.get(was.p.id)?.ref!==ref) next.set(ref,{p:was.p,gone:true})
    shownPeople=next
    return [...next.values()].map(({p,gone})=>personOption(p,query,gone))
  }
  // Ctrl+K also goes to What's new (ui/whats-new.js), after the channels.
  function newsOptions(query){
    if(query.length<3 || !'whats new'.startsWith(query.replace(/['’]/g,''))) return []
    const option=el('div','channelResult'), label=el('span','channelName','What’s new')
    option.id='placeOption-whats-new'; option.dataset.place='whats-new'; option.title='Open What’s new'
    option.setAttribute('role','option'); option.setAttribute('aria-selected','false'); option.setAttribute('aria-label',option.title)
    option.append(icon('list'),label,el('span','crVerb','Open'))
    option.onclick=()=>pick(option)
    return [option]
  }
  function search(keep=false){
    const raw=filter.value.trim(), personal=raw.startsWith('@')
    const query=(personal?raw.slice(1).trim():raw).toLowerCase()
    if(!personal) shownPeople=new Map()
    const list=personal?personOptions(query,keep):[...channelOptions(query),...newsOptions(query)]
    results.setAttribute('aria-label',personal?'Message a person':'Switch channel')
    results.replaceChildren(...list)
    results.hidden=false;filter.setAttribute('aria-expanded','true')
    highlight((keep && list.find(o=>o.id===selected)) || (keep && selected ? null : list[0]) || null)
    if(!list.length) results.append(el('div','noChannels',personal?(people.size>1?'No one by that name in your view':'No one else in your view'):'No matching channels'))
    hint.hidden=personal
    results.append(hint)
  }
  // open({restore}): restore() puts the side panels back as they were when
  // Escape leaves the finder (app.js; it may have opened the channel list).
  function open({restore:back}={}){
    if(document.activeElement!==filter){
      origin=document.activeElement
      scrollTop=stack?.scrollTop
      unwind=back
    }
    if(stack) stack.scrollTop=0
    filter.focus({preventScroll:true});filter.select()
    if(results.hidden) search()
  }
  function close(){
    results.hidden=true;results.replaceChildren()
    filter.setAttribute('aria-expanded','false');filter.removeAttribute('aria-activedescendant')
    filter.value='';selected=origin=scrollTop=unwind=undefined;shownPeople=new Map()
  }
  function pick(option){
    if(!option || option.getAttribute('aria-disabled')==='true') return
    if(option.dataset.channel) return accept(option.dataset.channel)
    if(option.dataset.place){ filter.blur(); return document.dispatchEvent(new Event('soundstage:'+option.dataset.place)) }
    // Only the very person listed (same id and ref); if they left since,
    // the row turns unavailable instead.
    const id=Number(option.dataset.person), p=people.get(id)
    if(!p || p.ref!==option.dataset.ref){ return search(true) }
    filter.blur()
    messagePerson({id:p.id,ref:p.ref,name:p.name,uid:p.uid ?? ''})
  }
  function accept(id){
    const branch=byId.get(id)
    if(!branch) return
    filter.blur()
    if(id===current){
      if(channels.hidden) category.click()
      for(let b=branch.parent;b;b=b.parent) if(collapsed.has(b.channel.id)) b.toggle.click()
      branch.row.scrollIntoView({block:'nearest'})
    }
    choose(branch.channel)
  }
  results.onmousedown=e=>e.preventDefault() // Keep focus on the input until click.
  filter.onfocus=()=>search()
  filter.oninput=()=>search()
  filter.onblur=close
  filter.onkeydown=e=>{
    if(e.isComposing || !['Escape','Enter','ArrowUp','ArrowDown'].includes(e.key)) return
    e.preventDefault();e.stopPropagation()
    if(e.key==='Escape'){
      const previous=origin, offset=scrollTop, back=unwind
      filter.blur()
      // Panels first (the side chat at compact widths), then focus.
      try { back?.() } catch(err){ console.error('Finder restore failed',err) }
      previous?.isConnected && previous.focus()
      if(stack && offset!=null) stack.scrollTop=offset
    }else if(e.key==='Enter'){
      if(!e.repeat) pick(selected && document.getElementById(selected))
    }else{
      const list=options(), i=list.findIndex(o=>o.id===selected)
      if(!list.length) return
      highlight(e.key==='ArrowDown' ? list[(i+1)%list.length] : list[i<=0?list.length-1:i-1])
    }
  }

  function render(state,room,unread){
    if(press?.hold()) return
    const tree=branches(state,unread,listed), moved=current!==state.channel
    const checking=document.activeElement.matches('#channels .channelGroup>button.st')
    const focused=document.activeElement.closest?.('#channels .channelGroup>button:is(.item,.st)')?.parentElement.dataset.channel
    const old=byId, was=current
    byId=tree.byId
    current=state.channel
    changes(state,old)
    last=[state,room,unread]
    people=new Map(state.people.map(p=>[p.id,p]))
    const before=followed.size
    for(const id of followed) if(!byId.has(id)) followed.delete(id)
    if(before!==followed.size) save()
    // Newly created rooms and the one we just left follow the same policy.
    // Don’t undo an explicit Show on the next push.
    if(only) for(const {channel:c} of byId.values()) if(c.id!==current && !followed.has(c.id) && c.roster==='known' &&
      (was===c.id || !old.has(c.id)) && !pending.has(c.id)) enqueue(c,false)
    // Collapsed channels saved for this server, once per connection; the
    // ones that no longer exist are left out.
    if(restore){
      for(const id of restore) if(byId.get(id)?.children.length) collapsed.add(id)
      restore=null
    }
    if(moved){
      channels.hidden=false
      for(let b=byId.get(current)?.parent;b;b=b.parent) collapsed.delete(b.channel.id)
    }
    for(const id of collapsed) if(!byId.has(id)) collapsed.delete(id)
    const voiceOff=!!browsing()
    channels.classList.toggle('sn-browsing',voiceOff)

    function groupFor(branch){
      const {channel:c,people,children,inside,childUnread}=branch
      const group=el('div','channelGroup depth'+Math.min(3,c.depth))
      group.dataset.channel=c.id
      const row=el('button','item')
      branch.row=row
      // Hover/focus detail: topic and channel facts (Limit, Talk power,
      // Default, Temporary). The row itself stays about voice: no badges.
      const detail=rowDetail(c)
      row.title=c.name+(detail?'\n'+detail:'')
      if(detail) row.setAttribute('aria-description',detail)
      row.append(channelGlyph(c),el('span','channelName',c.name))
      const follows=followed.has(c.id), hidden=c.roster==='hidden', unknown=c.roster==='unknown'
      if(follows){
        const mark=icon('bookmark');mark.classList.add('fl');row.append(mark)
        card.watch(row,c.id)
      }
      group.append(row)
      const label=hidden?'Hidden by you':unknown?'Hidden by server':''
      if(hidden){
        // Icon only (design acceptance): the words cut the room name short.
        const tail=el('span','st')
        tail.append(icon('eyeOff'));tail.setAttribute('role','img');tail.setAttribute('aria-label',label);row.append(tail)
        tip(row,{name:'Hidden by you',what:'You hid this room’s people. Click to show them.'})
      }else if(unknown){
        // Subscribe power isn’t join power. Keep the room button for joining
        // and make the words a separate keyboard-accessible action.
        const check=el('button','st',label), why=`${state.server} doesn’t show you who’s in ${c.name}`
        check.type='button';check.setAttribute('aria-label',`${label}: Check again for ${c.name}`)
        tip(check,{name:'Check again',what:denied.has(c.id)?`Still hidden. ${why}.`:`${why}, so it may not be empty. Click to check again.`})
        check.onclick=()=>enqueue(c,true)
        group.append(check)
      }else if(people.length) row.append(el('span','occupancy',people.length))
      // Your voice channel, while you are in voice there. Browsing, the
      // channel you are listed in is not "yours" (Wave 029 SPEC 1.3): its
      // text is the # row under Text chat.
      const mine=c.id===current && !voiceOff
      if(mine) row.setAttribute('aria-current','true')
      if(unread.has(c.id)) row.classList.add('unread')
      // Hidden by you: the name is the label ('Quiet Room, hidden by you'); the row shows only the eye-off icon.
      row.setAttribute('aria-label',c.name+(c.locked?', protected':'')+(unread.has(c.id)?', unread':'')+(follows?', following':'')+(hidden?', hidden by you':label?`, people: ${label}`:people.length?`, ${people.length} in voice`:''))
      row.setAttribute('aria-keyshortcuts','Alt+Shift+ArrowUp Alt+Shift+ArrowDown') // gitleaks:allow (key shortcut names, not a secret)
      row.onclick=()=>hidden?enqueue(c,true):choose(c)
      // Your voice channel also carries its text chat, one click away.
      if(mine){
        const chat=el('button','rowChat')
        chat.type='button'
        chat.title=`Open #${c.name} chat`
        chat.setAttribute('aria-label',chat.title)
        chat.append(icon('chat'))
        chat.onclick=()=>openChat()
        row.classList.add('hasChat')
        group.append(chat)
      }
      // Browsing: Join on hover or focus, the one place you join from.
      if(join && voiceOff){
        const go=el('button','rowJoin')
        go.type='button'
        go.title=`Join ${c.name}`+(c.locked?' (needs its password)':'')
        go.setAttribute('aria-label',go.title)
        go.append(icon('speaker'),el('span','','Join'))
        go.onclick=e=>{ e.stopPropagation(); join(c) }
        group.append(go)
      }
      for(const p of people) renderPeer(group,p,c)
      if(children.length){
        const toggle=el('button','branchToggle'), list=el('div','channelChildren')
        branch.toggle=toggle
        list.id='channelChildren'+c.id
        list.setAttribute('role','group');list.setAttribute('aria-label',c.name)
        toggle.setAttribute('aria-controls',list.id)
        toggle.append(icon('down'))
        const sync=()=>{
          list.hidden=collapsed.has(c.id)
          summary(toggle,c.name,list.hidden,inside,childUnread)
        }
        toggle.onclick=()=>{
          if(list.hidden) collapsed.delete(c.id)
          else collapsed.add(c.id)
          sync()
          persist()
        }
        sync()
        group.prepend(toggle)
        list.append(...children.map(groupFor))
        group.append(list)
      }
      return group
    }
    channels.replaceChildren(...tree.roots.map(groupFor))
    updateCategory()
    if(!results.hidden) search(true)
    else if(moved) byId.get(current)?.row.scrollIntoView({block:'nearest'})
    if(focused){
      const row=rowOf(focused), check=checking && row?.parentElement.querySelector(':scope>button.st')
      ;(check || row)?.focus({preventScroll:true})
    }
    card.refresh()
    // A drag survives a roster update unless its source left or changed.
    if(drag?.room){
      const c=byId.get(drag.room.id)?.channel
      if(!c || c.name!==drag.room.name || c.parent!==drag.room.parent) finish()
      else {drag.room=c;mark();if(drag.active) hover(drag.x,drag.y)}
    }else if(drag){
      const p=people.get(drag.person.id)
      if(!p || p.ref!==drag.person.ref) finish()
      else { drag.person.channel=p.channel; mark(); if(drag.active) hover(drag.x,drag.y) }
    }
  }
  function reset(){
    finish()
    close();collapsed.clear();byId.clear();people.clear();current=null;last=null
    address=null;restore=null
    connection++;stop();active=null;moving=false;only=false;store=null;followed.clear();previousPeople.clear();denied.clear()
    card.close();refused.hidePopover()
    channels.replaceChildren();channels.hidden=false
    channels.classList.remove('sn-browsing')
    updateCategory()
  }
  return {render,reset,open,server,roomActions}
}
