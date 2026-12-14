import {icon} from './icons.js'

const el=(tag,cls,text='')=>{
  const node=document.createElement(tag)
  node.className=cls;node.textContent=text
  return node
}

// Session.snapshot supplies a preorder walk, not parent IDs. Keep IDs as strings.
function branches(state,unread){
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
  for(const p of state.people) byId.get(p.channel)?.people.push(p)
  return {roots,byId}
}

export function createChannelTree({choose,renderPeer}){
  const category=document.getElementById('category'), channels=document.getElementById('channels')
  const filter=document.getElementById('filter'), collapsed=new Set()
  let current, byId=new Map()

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

  // The switcher is separate from the tree: searching never changes a
  // disclosure, joins a channel, or temporarily removes a peer shortcut.
  const results=el('div','channelResults')
  results.id='channelResults';results.hidden=true
  results.setAttribute('role','listbox');results.setAttribute('aria-label','Switch channel')
  filter.parentElement.append(results)
  filter.setAttribute('role','combobox')
  filter.setAttribute('aria-autocomplete','list')
  filter.setAttribute('aria-controls',results.id)
  filter.setAttribute('aria-expanded','false')
  const stack=filter.closest('.stack')
  let selected, origin, scrollTop

  function highlight(option){
    results.querySelector('[aria-selected=true]')?.setAttribute('aria-selected','false')
    selected=option?.dataset.channel
    if(!option) return filter.removeAttribute('aria-activedescendant')
    option.setAttribute('aria-selected','true')
    filter.setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
  }
  function search(keep=false){
    const query=filter.value.trim().toLowerCase()
    results.replaceChildren()
    results.hidden=false;filter.setAttribute('aria-expanded','true')
    let active
    for(const {channel:c,parent,unread} of byId.values()){
      const index=c.name.toLowerCase().indexOf(query)
      if(index<0) continue
      const option=el('div','channelResult'), label=el('span','channelName')
      option.id='channelOption'+c.id;option.dataset.channel=c.id
      option.setAttribute('role','option');option.setAttribute('aria-selected','false')
      const path=[]
      for(let b=parent;b;b=b.parent) path.unshift(b.channel.name)
      option.title=[...path,c.name].join(' › ')+(c.locked?' · Protected':'')+(unread?' · Unread':'')
      option.setAttribute('aria-label',option.title)
      if(query) label.append(c.name.slice(0,index),el('mark','',c.name.slice(index,index+query.length)),c.name.slice(index+query.length))
      else label.textContent=c.name
      if(path.length) label.append(el('small','',path.join(' › ')))
      option.append(icon(c.locked?'lock':'speaker'),label)
      if(c.id===current) option.setAttribute('aria-current','true')
      if(unread) option.classList.add('unread')
      if(c.id===selected) active=option
      option.onclick=()=>accept(c.id)
      results.append(option)
    }
    highlight(keep?active:results.firstElementChild)
    if(!results.childElementCount) results.append(el('div','noChannels','No matching channels'))
  }
  function open(){
    if(document.activeElement!==filter){
      origin=document.activeElement
      scrollTop=stack?.scrollTop
    }
    if(stack) stack.scrollTop=0
    filter.focus({preventScroll:true});filter.select()
    if(results.hidden) search()
  }
  function close(){
    results.hidden=true;results.replaceChildren()
    filter.setAttribute('aria-expanded','false');filter.removeAttribute('aria-activedescendant')
    filter.value='';selected=origin=scrollTop=undefined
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
      const previous=origin, offset=scrollTop
      filter.blur();previous?.focus()
      if(stack && offset!=null) stack.scrollTop=offset
    }else if(e.key==='Enter'){
      if(!e.repeat) accept(selected)
    }else{
      const active=results.querySelector('[aria-selected=true]')
      const next=e.key==='ArrowDown' ? active?.nextElementSibling ?? results.firstElementChild : active?.previousElementSibling ?? results.lastElementChild
      if(next?.dataset.channel) highlight(next)
    }
  }

  function render(state,room,unread){
    const tree=branches(state,unread), moved=current!==state.channel
    byId=tree.byId
    current=state.channel
    if(moved){
      channels.hidden=false
      for(let b=byId.get(current)?.parent;b;b=b.parent) collapsed.delete(b.channel.id)
    }
    for(const id of collapsed) if(!byId.has(id)) collapsed.delete(id)

    function groupFor(branch){
      const {channel:c,people,children,inside,childUnread}=branch
      const group=el('div','channelGroup depth'+Math.min(3,c.depth))
      const row=el('button','item')
      branch.row=row
      row.title=c.name
      row.append(icon(c.locked?'lock':'speaker'),el('span','channelName',c.name))
      if(people.length) row.append(el('span','occupancy',people.length))
      row.classList.toggle('active',room===c.id)
      if(c.id===current) row.setAttribute('aria-current','true')
      if(unread.has(c.id)) row.classList.add('unread')
      row.setAttribute('aria-label',c.name+(c.locked?', protected':'')+(unread.has(c.id)?', unread':'')+(people.length?`, ${people.length} connected`:''))
      row.onclick=()=>choose(c)
      group.append(row)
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
  }
  function reset(){
    close();collapsed.clear();byId.clear();current=null
    channels.replaceChildren();channels.hidden=false
    updateCategory()
  }
  return {render,reset,open}
}
