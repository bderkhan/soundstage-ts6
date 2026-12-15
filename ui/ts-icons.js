// TeamSpeak icons: server group / channel group badges, channel icons and the
// server icon (contract-026 §4, plan-ts6-platform-026 §2.2).
//
// Built-in ids below 1000 are TeamSpeak's default group icons. They are
// drawn here as original monochrome vector glyphs (one <path d> each, stroke
// 2, currentColor), never TeamSpeak's own images, and never requested from the
// server (it does not serve them). Custom ids (1000 and up) come from the
// server only when shown: stage.icon('get',{id}) answers a checked data: URL
// (main validates the bytes and keeps a per-server cache), remembered here for
// this connection only. A missing or refused custom icon falls back to a
// neutral dot so the group still shows.
//
// Admin changes (upload, built-in choice, none) go through stage.icon('pick')
// and stage.icon('set'); the server decides permission and its refusal is
// shown as it comes.
import {icon} from './icons.js'
const api=window.stage
const NS='http://www.w3.org/2000/svg'
// Lucide (ISC) single-path glyphs this file needs beyond ui/icons.js.
const PATHS={
  'user-plus':'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M19 8L19 14M22 11L16 11',
  link:'M11 6l1.5 -1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13M13 18l-1.5 1.5a5 5 0 0 1 -8.415 -3.51A5 5 0 0 1 4.5 12.5L6 11M9 15l6 -6',
  check:'M20 6 9 17l-5-5',
  copy:'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  'key-round':'M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4zM16 7.5a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0',
  timer:'M10 2L14 2M12 14L15 11M4 14a8 8 0 1 0 16 0a8 8 0 1 0 -16 0',
  pencil:'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4',
  trash:'M10 11v6M14 11v6M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  info:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 16v-4M12 8h.01',
  globe:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20',
  image:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2zM7 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
  'circle-alert':'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 8L12 12M12 16L12.01 16',
  speaker:'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728',
  lock:'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-7a2 2 0 0 1 2 -2zM7 11V7a5 5 0 0 1 10 0v4',
  dot:'M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0',
}
// Built-in TeamSpeak group icon ids: our own drawings (Lucide crown, wrench
// and mic; shield outlines with an inner mark; a rosette).
const SHIELD='M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'
export const BUILTIN=Object.freeze({
  100:{label:'Channel Admin',d:'M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294zM5 21h14'},
  200:{label:'Operator',d:'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z'},
  300:{label:'Server Admin',d:SHIELD+'M12 7.5l1.2 2.5 2.7.4-2 1.9.5 2.7-2.4-1.3-2.4 1.3.5-2.7-2-1.9 2.7-.4z'},
  400:{label:'Badge',d:'M12 2.5l2.3 1.6 2.8-.1.9 2.7 2.2 1.7-.9 2.6.9 2.6-2.2 1.7-.9 2.7-2.8-.1-2.3 1.6-2.3-1.6-2.8.1-.9-2.7-2.2-1.7.9-2.6-.9-2.6 2.2-1.7.9-2.7 2.8.1zM9 12l2 2 4-4'},
  500:{label:'Server Query Admin',d:SHIELD+'M9 9.5l2.5 2.5L9 14.5M13 15h3'},
  600:{label:'Voice',d:'M12 19v3M19 10v2a7 7 0 0 1-14 0v-2M12 2h0a3 3 0 0 1 3 3v7a3 3 0 0 1 -3 3h0a3 3 0 0 1 -3 -3v-7a3 3 0 0 1 3 -3z'},
})
const MAX_BADGES=3

// One <svg class="icon …"> with a single path (same shape as ui/icons.js).
export function uiIcon(name,extra=''){
  const svg=document.createElementNS(NS,'svg'), path=document.createElementNS(NS,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('class',('icon '+extra).trim())
  path.setAttribute('d',PATHS[name] ?? BUILTIN[name]?.d ?? PATHS.dot); svg.append(path)
  return svg
}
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

// ---- Custom icon images (this connection only)
const images=new Map()   // id -> data: URL | null (refused, missing) | Promise
let table={s:{},c:{}}, serverIcon=0, connected=false
function load(id){
  if(images.has(id)) return images.get(id)
  const job=api.icon('get',{id}).then(r=>r?.value && /^data:image\/(png|jpeg|gif|webp);base64,/.test(r.value) ? r.value : null,()=>null).then(url=>{
    if(images.get(id)!==job) return url
    images.set(id,url)
    for(const img of document.querySelectorAll(`img.tsIconImg[data-ts-icon="${id}"]`)){
      if(url){ img.src=url; img.hidden=false; img.nextElementSibling?.remove() }
      else img.hidden=true
    }
    return url
  })
  images.set(id,job)
  return job
}
// A node for one icon id: built-in glyph, custom image (with a dot until it
// arrives, or for good when it cannot be loaded), or null for none.
export function iconNode(id,label=''){
  id=Number(id)
  if(!Number.isInteger(id) || id<=0) return null
  const box=el('span',{class:'tsIcon','data-ts-id':String(id)})
  if(id<1000){
    box.append(uiIcon(BUILTIN[id]?id:'dot','tsGlyph'))
    box.classList.add(BUILTIN[id]?'is-builtin':'is-dot')
  }else{
    const known=images.get(id)
    const img=el('img',{class:'tsIconImg',alt:'',draggable:false,'data-ts-icon':String(id),width:16,height:16})
    box.classList.add('is-custom')
    if(typeof known==='string'){ img.src=known; box.append(img) }
    else{
      img.hidden=true
      box.append(img,uiIcon('dot','tsGlyph'))
      if(known===undefined && connected) void load(id)
    }
  }
  if(label){ box.title=label; box.setAttribute('role','img'); box.setAttribute('aria-label',label) }
  else box.setAttribute('aria-hidden','true')
  return box
}

// Groups with an icon for one person: channel group first, then server
// groups by sort order and id, one badge per icon id, at most `max`.
export function groupsOf(p,max=MAX_BADGES){
  const out=[], seen=new Set()
  const add=(g,kind,id)=>{
    if(!g?.icon || seen.has(g.icon)) return
    seen.add(g.icon); out.push({kind,id,name:String(g.name||'Group '+id),icon:g.icon})
  }
  if(p?.cgroup) add(table.c[p.cgroup],'channel',p.cgroup)
  const server=(Array.isArray(p?.groups)?p.groups:[]).map(id=>({id,g:table.s[id]})).filter(x=>x.g)
    .sort((a,b)=>(a.g.sort||0)-(b.g.sort||0) || Number(a.id)-Number(b.id))
  for(const {id,g} of server) add(g,'server',id)
  return out.slice(0,max)
}
// Badges after the name in a member row / tree participant row.
export function decorate(node,p){
  if(!node || !p) return
  node.querySelector(':scope>.tsBadges')?.remove()
  const list=groupsOf(p)
  const own=p.icon && !list.some(g=>g.icon===p.icon) ? p.icon : 0
  if(!list.length && !own) return
  const box=el('span',{class:'tsBadges'})
  for(const g of list) box.append(iconNode(g.icon,g.name))
  if(own && list.length<MAX_BADGES) box.append(iconNode(own,'Client icon'))
  const name=[...node.children].find(c=>(c.tagName==='SPAN' || c.tagName==='B') && !c.classList.contains('avatar'))
  if(name) name.after(box); else node.append(box)
  const words=list.map(g=>g.name)
  if(words.length){
    if(node.title) node.title+=' · '+words.join(', ')
    const label=node.getAttribute('aria-label')
    if(label) node.setAttribute('aria-label',label+', '+words.join(', '))
  }
}
// Every group with an icon (User Info): [{kind,name,node}].
export function allBadges(p){
  return groupsOf(p,64).map(g=>({...g,node:iconNode(g.icon,g.name)}))
}
// The glyph at the start of a channel row: the lock always wins (custom icon
// as a small inset), a custom or built-in icon replaces the speaker.
export function channelGlyph(c){
  const id=Number(c?.icon)||0
  if(c?.locked){
    if(!id) return icon('lock')
    const box=el('span',{class:'tsChannelGlyph is-locked'},icon('lock'))
    const inset=iconNode(id); inset.classList.add('tsInset'); box.append(inset)
    return box
  }
  if(!id) return icon('speaker')
  const node=iconNode(id)
  node.classList.add('tsChannelIcon')
  return node
}
// The server icon before the name in header#server.
export function serverHeader(header,state){
  header.querySelector(':scope>.tsServerIcon')?.remove()
  const id=Number(state?.serverIcon)||0
  if(!id) return
  const node=iconNode(id,'Server icon')
  node.classList.add('tsServerIcon')
  header.prepend(node)
}
export function groupTable(){ return table }

// ---- Session feed (registered before app.js's own listener)
api.listen((kind,value)=>{
  if(kind==='state' && value){
    if(!connected){ connected=true; images.clear() }
    if(value.groupTable && typeof value.groupTable==='object') table={s:value.groupTable.s||{},c:value.groupTable.c||{}}
    serverIcon=value.serverIcon||0
    if(open.refresh) open.refresh()
  }
  if(kind==='ended') forget()
})
function forget(){ connected=false; images.clear(); table={s:{},c:{}}; serverIcon=0; for(const d of [picker,groupsDialog]) if(d.open) d.close() }
// The page also returns to the start screen without an 'ended' push (Disconnect).
new MutationObserver(()=>{ if(!document.querySelector('main')?.dataset.live) forget() }).observe(document.querySelector('main'),{attributes:true,attributeFilter:['data-live']})

// ---- Admin: choose an icon for a channel, the server or a group
const KINDS={channel:'Channel icon',server:'Server icon',serverGroup:'Server group icon',channelGroup:'Channel group icon'}
const picker=el('dialog',{id:'tsIconPicker',class:'oa tsDialog','aria-labelledby':'tsIconTitle'})
const groupsDialog=el('dialog',{id:'tsGroupIcons',class:'oa tsDialog','aria-labelledby':'tsGroupTitle'})
document.body.append(picker,groupsDialog)
const open={refresh:null}
picker.addEventListener('close',()=>{ picker.replaceChildren(); open.refresh=groupsDialog.open?open.groups:null })
// target: {kind, id?, name, icon?}
export function openIconPicker(target){
  if(!KINDS[target?.kind] || document.querySelector('main')?.hidden) return
  let choice=null, picked=null, busy=false
  const title=el('h2',{id:'tsIconTitle',text:KINDS[target.kind]})
  const sub=el('p',{class:'tsLead'},target.name?el('bdi',{text:target.name}):null)
  const status=el('p',{class:'oa-err',role:'alert',hidden:true})
  const ok=el('p',{class:'oa-ok',role:'status',hidden:true})
  const grid=el('div',{class:'tsChoices',role:'radiogroup','aria-label':'Icon'})
  const choices=[]
  function option(value,label,node){
    const b=el('button',{type:'button',role:'radio','aria-checked':'false',class:'tsChoice',tabindex:'-1'},node,el('span',{text:label}))
    b.onclick=()=>select(value,b)
    b.onkeydown=e=>{
      const i=choices.indexOf(b), n=choices.length
      const next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:n-1}[e.key]
      if(next===undefined) return
      e.preventDefault(); const t=choices[(next+n)%n]; t.focus(); t.click()
    }
    choices.push(b); grid.append(b)
    return b
  }
  function select(value,b){
    choice=value
    for(const c of choices){ const on=c===b; c.setAttribute('aria-checked',String(on)); c.tabIndex=on?0:-1 }
    apply.disabled=busy || choice===null
  }
  const none=option({none:true},'No icon',el('span',{class:'tsIcon is-none','aria-hidden':'true'},uiIcon('dot','tsGlyph')))
  const builtins=new Map(Object.keys(BUILTIN).map(id=>[Number(id),option({builtin:Number(id)},BUILTIN[id].label,iconNode(Number(id)))]))
  const preview=el('span',{class:'tsIcon is-custom','aria-hidden':'true'},uiIcon('image','tsGlyph'))
  const upload=option(null,'Your image…',preview)
  upload.onclick=async()=>{
    status.hidden=true
    const r=await api.icon('pick')
    if(!picker.open) return
    if(r?.error){ status.hidden=false; status.replaceChildren(uiIcon('circle-alert'),r.error); return }
    if(!r?.value || r.value.cancelled) return
    picked=r.value
    preview.replaceChildren(el('img',{class:'tsIconImg',alt:'',src:picked.url,width:16,height:16}))
    upload.querySelector('span:last-child').textContent=`${picked.width}×${picked.height}, ${Math.max(1,Math.round(picked.size/1024))} KB`
    select({token:picked.token},upload)
  }
  const current=Number(target.icon)||0
  const hint=el('p',{class:'oa-hint',text:'Your image: PNG, JPEG, WebP or GIF, up to 64×64 px. The server checks your permission (b_icon_manage) and its size limit.'})
  const cancel=el('button',{type:'button',class:'oa-btn',text:'Cancel'})
  const apply=el('button',{type:'button',class:'oa-btn oa-btn--primary',text:'Apply',disabled:true})
  cancel.onclick=()=>picker.close()
  apply.onclick=async()=>{
    if(busy || choice===null) return
    busy=true; apply.disabled=true; apply.textContent='Applying…'; status.hidden=true
    const r=await api.icon('set',{target:{kind:target.kind,id:target.id},icon:choice})
    busy=false; apply.textContent='Apply'
    if(!picker.open) return
    if(r?.error){ apply.disabled=false; status.hidden=false; status.replaceChildren(uiIcon('circle-alert'),r.error); return }
    if(target.kind==='serverGroup' || target.kind==='channelGroup') void api.request('moderation',{op:'refreshGroups'})
    ok.hidden=false; ok.replaceChildren(uiIcon('check'),'Icon changed.')
    setTimeout(()=>{ if(picker.open) picker.close() },900)
  }
  picker.replaceChildren(el('form',{method:'dialog',class:'tsForm'},title,sub,
    el('p',{class:'tsCurrent'},'Now: ',current?iconNode(current,current<1000?BUILTIN[current]?.label??'Icon':'Custom icon'):'No icon'),
    grid,hint,status,ok,el('div',{class:'tsButtons'},cancel,apply)))
  picker.querySelector('form').onsubmit=e=>e.preventDefault()
  picker.showModal()
  // The current choice is shown, not pre-selected: Apply stays off until you pick.
  const start=current ? builtins.get(current) : none
  ;(start || none).tabIndex=0
  ;(start || none).focus()
}
// Every group (from the server's group list) with its icon and a Change button.
export function openGroupIcons(){
  if(document.querySelector('main')?.hidden) return
  const list=el('div',{class:'tsGroupList'})
  const status=el('p',{class:'oa-hint',role:'status'})
  const refresh=el('button',{type:'button',class:'oa-btn',text:'Refresh'})
  const close=el('button',{type:'button',class:'oa-btn',text:'Close'})
  close.onclick=()=>groupsDialog.close()
  refresh.onclick=async()=>{
    refresh.disabled=true; status.textContent='Asking the server…'
    const r=await api.request('moderation',{op:'refreshGroups'}).catch(()=>({error:'Request failed.'}))
    refresh.disabled=false
    status.textContent=typeof r==='string'?r:r?.error||'Up to date.'
  }
  function paint(){
    const rows=[]
    for(const [kind,key,label] of [['serverGroup','s','Server groups'],['channelGroup','c','Channel groups']]){
      const groups=Object.entries(table[key]||{}).sort((a,b)=>(a[1].sort||0)-(b[1].sort||0) || Number(a[0])-Number(b[0]))
      rows.push(el('h3',{class:'tsGroupHead',text:label}))
      if(!groups.length) rows.push(el('p',{class:'oa-hint',text:'Not listed by the server yet.'}))
      for(const [id,g] of groups){
        const change=el('button',{type:'button',class:'oa-btn oa-btn--sm',text:'Change…'})
        change.onclick=()=>openIconPicker({kind,id,name:g.name,icon:g.icon})
        rows.push(el('div',{class:'tsGroupRow'},el('span',{class:'tsGroupIcon'},iconNode(g.icon,g.name) ?? el('span',{class:'tsIcon is-none','aria-hidden':'true'})),
          el('bdi',{class:'tsGroupName',text:g.name||'Group '+id}),change))
      }
    }
    list.replaceChildren(...rows)
  }
  open.groups=paint
  open.refresh=paint
  groupsDialog.onclose=()=>{ groupsDialog.replaceChildren(); open.refresh=null; open.groups=null }
  paint()
  groupsDialog.replaceChildren(el('div',{class:'tsForm'},el('h2',{id:'tsGroupTitle',text:'Group icons'}),
    el('p',{class:'tsLead',text:'Badges shown next to names. Template and ServerQuery groups can’t be changed here.'}),list,status,
    el('div',{class:'tsButtons'},refresh,close)))
  groupsDialog.showModal()
  close.focus()
}

// ---- Settings > Account and app: Clear icon cache
export function mountIconCache(slot){
  if(!slot) return
  const button=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'iconCacheClear',text:'Clear icon cache'})
  const said=el('span',{class:'oa-hint',role:'status',id:'iconCacheState'})
  button.onclick=async()=>{
    button.disabled=true
    const r=await api.icon('clearCache').catch(()=>({error:'Could not clear the cache.'}))
    button.disabled=false
    said.textContent=r?.error ? r.error : `Cleared${r?.value?.files?`, ${r.value.files} icon${r.value.files===1?'':'s'} removed`:''}. Icons load again when shown.`
    images.clear()
  }
  slot.append(el('div',{class:'linkRow'},el('div',{class:'linkText'},el('b',{text:'Server icons'}),
    el('span',{class:'oa-hint',text:'Custom icons are kept per server on this PC, under a salted name with no address.'})),
    el('div',{class:'linkActions'},button),said))
}
