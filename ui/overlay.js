import {icon} from './icons.js'
// Overlay page. Strictly event-driven: it changes the DOM only when the main
// process pushes a roster/view change or a toast, and never runs a frame
// loop, an interval or a transition. Every name and message is a text node.
const $=id=>document.getElementById(id), root=document.documentElement
const MAX=8, TOAST_MS=4000, TOASTS=3
const api=window.overlay
let view={mode:'speaking-only',compact:false,opacity:.85,toasts:true,self:false,editing:false,hotkey:'Ctrl+Shift+O',v:'top',h:'left'}
let roster={channel:'',members:[]}, shown=null, dragging=null
const pills=new Map()

const el=(tag,cls,text)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
function pill(m){
  const node=el('div','pill'), chars=Array.from(m.name)
  const avatar=el('span','avatar tint'+chars.reduce((n,c)=>n+c.codePointAt(0),0)%5,chars.slice(0,2).join('').toUpperCase())
  avatar.setAttribute('aria-hidden','true')
  node.append(avatar,el('span','name',m.name),el('span','state'))
  node.setAttribute('role','listitem')
  return node
}
// Touch only what changed, so an unchanged pill is never re-rasterized.
function update(node,m){
  const key=[m.name,m.speaking,m.muted,m.deaf,m.live,m.self].join('|')
  if(node.key===key) return
  if(node.querySelector('.name').textContent!==m.name) node.replaceChildren(...pill(m).childNodes)
  node.key=key
  node.classList.toggle('speaking',m.speaking)
  node.classList.toggle('self',m.self)
  const state=node.lastElementChild
  state.replaceChildren(...[m.deaf && icon('headphoneOff'),!m.deaf && m.muted && icon('mute'),m.live && el('span','live','LIVE')].filter(Boolean))
  set(node,'title',m.name+(m.deaf?' · deafened':m.muted?' · muted':'')+(m.speaking?' · speaking':''))
}
function members(){
  if(view.mode==='always') return roster.members
  return roster.members.filter(m=>m.speaking || (view.self && m.self && (m.muted || m.deaf)))
}
// Writes only differing values: an identical write can still invalidate style.
function set(node,key,value){ if(node[key]!==value) node[key]=value }
function render(){
  for(const k of ['v','h']) if(root.dataset[k]!==view[k]) root.dataset[k]=view[k]
  if(root.classList.contains('compact')!==view.compact) root.classList.toggle('compact',view.compact)
  if(root.style.getPropertyValue('--ov-alpha')!==String(view.opacity)) root.style.setProperty('--ov-alpha',String(view.opacity))
  if(root.hasAttribute('data-editing')!==view.editing) root.toggleAttribute('data-editing',view.editing)
  set($('bar'),'hidden',!view.editing)
  set($('barText'),'textContent',`Drag overlay · Press ${view.hotkey} to lock`)
  const list=members(), visible=list.slice(0,MAX), more=list.length-visible.length
  const ids=new Set(visible.map(m=>m.id))
  for(const [id,node] of pills) if(!ids.has(id)){ node.remove(); pills.delete(id) }
  const box=$('voice')
  visible.forEach((m,i)=>{
    let node=pills.get(m.id)
    if(!node){ node=pill(m); pills.set(m.id,node) }
    update(node,m)
    if(box.children[i]!==node) box.insertBefore(node,box.children[i] ?? null)
  })
  // Positioning a quiet overlay: show what will appear, where.
  const preview=box.querySelector('.preview')
  if(view.editing && !visible.length){
    if(!preview){
      const node=pill({name:'Overlay preview'})
      node.classList.add('preview')
      box.append(node)
    }
  } else preview?.remove()
  set($('more'),'hidden',more<=0)
  if(more>0) set($('more'),'textContent',`+${more} more`)
  const header=view.mode==='always' && !!roster.channel
  set($('channel'),'hidden',!header)
  if(header) set($('channel'),'textContent',roster.channel)
  report()
}
// Tell the main process whether there is anything to show (it hides the
// window when there is not). Sent only when the answer changes.
function report(){
  const now=view.editing || pills.size>0 || $('toasts').childElementCount>0 || ($('channel').hidden===false)
  if(now===shown) return
  shown=now
  api.content(now)
}
const KINDS={dm:'Direct message',channel:'Channel',server:'Server broadcast',poke:'Poke'}
const HIDDEN='Hidden while Streamer Mode is on. Open Soundstage to read it.'
const EMPTY={dm:'Sent you a message',poke:'Poked you',private:HIDDEN,privatePoke:HIDDEN,clip:'Clip saved'}
function clear(){
  for(const node of [...$('toasts').children]) if(node.kind!=='clip') node.remove()
  report()
}
function toast({kind,author,text}){
  if(!view.toasts) return
  const node=el('div','toast'), who=el('b','',kind==='private'?'New direct message':kind==='privatePoke'?'New poke':author || 'New message')
  node.kind=kind
  // A Clip That line is signed "Clip That" already; chat lines name their
  // kind. A private one (Streamer Mode) says only that something arrived.
  if(KINDS[kind]) who.append(el('small','',KINDS[kind]))
  node.append(who)
  node.append(el('span','',text || EMPTY[kind] || (author ? 'New message' : HIDDEN)))
  const box=$('toasts')
  box.append(node)
  while(box.childElementCount>TOASTS) box.firstElementChild.remove()
  setTimeout(()=>{ node.remove(); report() },TOAST_MS)
  report()
}

// Positioning: the main process follows the real cursor; the page only says
// when a drag starts, moves and ends.
addEventListener('pointerdown',e=>{
  if(!view.editing || e.button!==0 || e.target.closest('#lock')) return
  dragging=e.pointerId
  root.setPointerCapture(e.pointerId)
  api.drag('drag-start')
})
addEventListener('pointermove',e=>{ if(e.pointerId===dragging) api.drag('drag-move') })
for(const type of ['pointerup','pointercancel']) addEventListener(type,e=>{
  if(e.pointerId!==dragging) return
  dragging=null
  api.drag('drag-end')
})
$('lock').onclick=()=>api.lock()

api.listen((kind,value)=>{
  if(kind==='view') view={...view,...value}
  else if(kind==='roster') roster=value
  else if(kind==='toast') return toast(value)
  else if(kind==='clear') return clear()
  render()
})
render()
