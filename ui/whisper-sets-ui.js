// Named whisper sets on screen: the list in the Whisper panel (who is here
// before you press the key, and what to do about who isn't), the rows with
// their keys in Settings › Keybinds, and the editor. All rules live in
// ui/whisper-sets.js, sending in ui/whisper.js, key recording in
// ui/hotkeys-settings.js; this file only draws. Built from DOM nodes only.
import {hotkeys} from './hotkeys.js'
import {icon} from './icons.js'
import {MAX_MEMBERS,MAX_ROOMS,MAX_SETS,NAME_MAX,physical,resolveRadio,resolveSet,roomPaths,setAction,summary} from './whisper-sets.js'
import {denial} from './denial.js'

const $=id=>document.getElementById(id)
function h(tag,attrs={},...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(attrs)){
    if(v===null || v===undefined || v===false) continue
    if(k==='class') n.className=v
    else if(k==='text') n.textContent=v
    else if(k==='onclick') n.onclick=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  n.append(...kids.filter(Boolean))
  return n
}
const btn=(text,onclick,cls='')=>h('button',{type:'button',class:'oa-btn oa-btn--sm '+cls,text,onclick})
const pathText=path=>path.join(' / ')
const room=r=>({id:r.id,path:r.path})

export function mountWhisperSets({whisper,keybinds,state}){
  const sets=whisper.sets
  const resolved=set=>resolveSet(set,state())

  // ---------- who is missing, and what you can do about it ----------
  // Rows that need a decision come first; they stay out of the whisper until
  // you make it.
  function issues(set,r){
    const members=list=>sets.update(set.id,{members:list}), rooms=list=>sets.update(set.id,{rooms:list})
    const dropPerson=uid=>()=>members(set.members.filter(m=>m.uid!==uid)), dropRoom=id=>()=>rooms(set.rooms.filter(x=>x.id!==id))
    const useRoom=(id,to)=>()=>rooms(set.rooms.map(x=>x.id===id?room(to):x))
    const out=[]
    for(const x of r.rooms){
      const old=set.rooms.find(y=>y.id===x.id)
      if(x.status==='renamed') out.push({decide:true,text:`#${x.name} is now called #${x.options[0].name}. It is left out until you choose.`,acts:[[`Use #${x.options[0].name}`,useRoom(x.id,x.options[0])],['Remove',dropRoom(x.id)]]})
      if(x.status==='unsure') out.push({decide:true,text:`#${x.name} could be one of these rooms now. It is left out until you choose.`,acts:[...x.options.map(o=>[`Use ${pathText(o.path)}`,useRoom(x.id,o)]),['Remove',dropRoom(x.id)]]})
      if(x.status==='missing') out.push({decide:true,text:`#${x.name} is gone.`,acts:[['Remove',dropRoom(x.id)]]})
      if(x.status==='moved') out.push({text:`#${x.name} moved from ${pathText(old.path)}.`,acts:[['OK',useRoom(x.id,x.room)]]})
      if(x.status==='recreated') out.push({text:`#${x.name} was deleted and made again.`,acts:[['OK',useRoom(x.id,x.room)]]})
    }
    for(const p of r.people) if(p.status==='offline') out.push(p.namesake
      ? {text:`${p.name} is offline. Someone with another identity is using that name.`,acts:[['Use them instead',()=>members(set.members.map(m=>m.uid===p.uid?{uid:p.namesake.uid,name:p.namesake.name}:m))],['Remove',dropPerson(p.uid)]]}
      : {text:`${p.name} is offline.`,acts:[['Remove',dropPerson(p.uid)]]})
    return out.sort((a,b)=>!!b.decide-!!a.decide)
  }
  // A disclosure under a set: open by itself while something needs a decision.
  const opened=new Map()
  function paintReview(node,set,r){
    const list=issues(set,r), decide=list.some(i=>i.decide), open=opened.get(set.id) ?? decide
    // Rebuilt only on a change, so a press on a button is never lost.
    const key=JSON.stringify([list.map(i=>[i.text,i.acts.map(a=>a[0])]),open])
    if(node.dataset.key===key) return
    node.dataset.key=key
    node.hidden=!list.length
    if(!list.length){ opened.delete(set.id); return node.replaceChildren() }
    const focus=node.contains(document.activeElement)
    const toggle=btn(open?'Hide':`Review ${list.length}`,()=>{ opened.set(set.id,!open); update() },'oa-btn--quiet ws-toggle')
    toggle.setAttribute('aria-expanded',String(open))
    toggle.setAttribute('aria-label',`${open?'Hide':'Review'} who is missing from ${set.name}`)
    node.replaceChildren(toggle,open && h('ul',{class:'ws-issues'},...list.map(i=>h('li',{class:i.decide?'decide':''},
      i.decide && icon('circle-alert'),h('span',{text:i.text}),h('span',{class:'ws-acts'},...i.acts.map(([text,run])=>btn(text,run)))))) || '')
    if(focus) toggle.focus()
  }

  // ---------- Whisper panel ----------
  const panelList=h('div',{class:'ws-cards',role:'list'}), panelNote=h('p',{class:'ws-note'})
  const panelNew=btn('New set',()=>edit())
  $('whisperSets').replaceChildren(h('div',{class:'ws-head'},h('h3',{id:'whisperSetsTitle',text:'Your sets'}),panelNew),panelNote,panelList)
  const cards=new Map()
  // The voice strip's "Squad · 1 missing": shown while whisper.destination
  // says so (CSS, data-whisper=review).
  const look=btn('Review',()=>{ if(whisper.flagged) opened.set(whisper.flagged,true); whisper.open() })
  look.id='whisperReview'
  $('connection').after(look)
  function paintPanel(){
    for(const [id,c] of cards) if(!sets.get(id)){ c.node.remove(); cards.delete(id) }
    for(const set of sets.list){
      let c=cards.get(set.id)
      if(!c){
        c={name:h('bdi',{class:'ws-name'}),key:h('kbd',{class:'oa-kbd'}),text:h('p',{class:'ws-sum'}),review:h('div',{class:'ws-review',hidden:true})}
        c.edit=btn('Edit',()=>edit(set.id),'oa-btn--quiet')
        c.node=h('div',{class:'ws-card',role:'listitem'},h('div',{class:'ws-top'},c.name,c.key,c.edit),c.text,c.review)
        cards.set(set.id,c)
      }
      const r=resolved(set), problem=whisper.keyProblem(set)
      c.name.textContent=set.name; c.edit.setAttribute('aria-label',`Edit ${set.name}`)
      c.key.textContent=set.bind?hotkeys.label(set.bind):'No key'
      c.key.classList.toggle('none',!set.bind)
      const empty=!r.count && !r.partial
      c.text.textContent=problem?`${summary(r)} · ${problem}`:!empty || !set.bind?summary(r):`${summary(r)}. The key does nothing until someone in the set is here.`
      c.text.classList.toggle('warn',empty || !!problem)
      paintReview(c.review,set,r)
    }
    order(panelList,sets.list.map(s=>cards.get(s.id).node))
    panelNote.textContent=noteText()
    panelNote.hidden=!panelNote.textContent
    panelNew.disabled=!sets.ready || !sets.freeSlot
  }
  function noteText(){
    if(!sets.ready) return state() ? 'Sets aren’t available on this server.' : 'Sets belong to a server. Connect to one to see or make them.'
    if(sets.unsaved) return 'Your last change could not be saved. It lasts until you close Soundstage.'
    if(!sets.list.length) return 'Save the people you whisper to as a set, like Squad, with its own key to hold.'
    return sets.freeSlot ? '' : `You have ${MAX_SETS} sets here, one for each whisper key.`
  }
  // Put nodes in order without moving the ones already in place (keeps focus).
  function order(host,nodes){
    const focus=document.activeElement
    nodes.forEach((n,i)=>{ if(host.children[i]!==n) host.insertBefore(n,host.children[i] ?? null) })
    if(focus!==document.activeElement && host.contains(focus)) focus.focus()
  }

  // ---------- Settings › Keybinds ----------
  const rowList=h('div',{class:'hk-table',role:'list','aria-labelledby':'wsSetsHead'}), rowNote=h('p',{class:'hk-sub'})
  const rowNew=h('button',{type:'button',class:'oa-btn',id:'wsNew',text:'New set',onclick:()=>edit()})
  keybinds?.addSection(h('section',{class:'hk-section ws-section',id:'wsSets','aria-labelledby':'wsSetsHead'},
    h('div',{class:'hk-shead'},h('h4',{class:'hk-h',id:'wsSetsHead',text:'Whisper sets'}),rowNew),
    h('p',{class:'hk-sub',text:'Hold a set’s key to route your voice to its people, rooms or radio instead of talking to your room.'}),rowNote,rowList))
  const rows=new Map()
  function keyRow(id){
    const set=()=>sets.get(id)
    const r=keybinds.keyRow({action:setAction(set().slot),name:set().name,text:()=>set() && state() ? summary(resolved(set())) : '',
      bind:()=>set()?.bind ?? null,save:bind=>{ sets.update(id,{bind}); return hotkeys.status },saved:()=>true,
      problem:()=>set()?whisper.keyProblem(set()):'',
      tryKey:engine=>whisper.test(setAction(set().slot),engine?()=>hotkeys.test(setAction(set().slot)):null)},'hkRow-'+id)
    const step=(by,name,text)=>{
      const b=h('button',{type:'button',class:'oa-icbtn ws-step','aria-label':`${text} ${set().name}`,title:text,onclick:()=>sets.move(id,by)},icon(name))
      return b
    }
    const up=step(-1,'chevron-up','Move up'), down=step(1,'chevron-down','Move down')
    r.row.querySelector('.hk-acts').append(btn('Edit',()=>edit(id),'oa-btn--quiet'),up,down)
    const review=h('div',{class:'ws-review',hidden:true})
    r.row.append(review)
    return {...r,made:r,name:set().name,up,down,review}
  }
  function paintRows(){
    if(!keybinds) return
    for(const [id,r] of rows) if(sets.get(id)?.name!==r.name){ r.made.drop(); r.row.remove(); rows.delete(id) }
    sets.list.forEach((set,i)=>{
      if(!rows.has(set.id)) rows.set(set.id,keyRow(set.id))
      const r=rows.get(set.id)
      r.up.disabled=!i; r.down.disabled=i===sets.list.length-1
      if(state()) paintReview(r.review,set,resolved(set))
    })
    order(rowList,sets.list.map(s=>rows.get(s.id).row))
    rowNote.textContent=noteText(); rowNote.hidden=!rowNote.textContent
    rowNew.disabled=!sets.ready || !sets.freeSlot
    keybinds.render()
  }

  // ---------- editor ----------
  const nameInput=h('input',{id:'wsName',maxlength:NAME_MAX,autocomplete:'off',spellcheck:'false',placeholder:'Squad','aria-describedby':'wsError'})
  const find=h('input',{type:'search',id:'wsFind',autocomplete:'off',spellcheck:'false',placeholder:'Find a person or room','aria-label':'Find a person or room'})
  const peopleList=h('div',{class:'ws-picks'}), roomList=h('div',{class:'ws-picks'}), draftSum=h('p',{class:'ws-sum',role:'status'})
  const keySlot=h('div',{class:'ws-keyslot'}), error=h('p',{class:'oa-err',id:'wsError',role:'alert'})
  const title=h('h2',{id:'wsTitle'}), save=h('button',{type:'submit',class:'oa-btn oa-btn--primary',id:'wsSave'})
  const del=h('button',{type:'button',class:'oa-btn oa-btn--quiet sh-left',id:'wsDelete',text:'Delete set'})
  // People and Rooms share a direct list; Radio replaces it only on save.
  const kinds=h('div',{class:'oa-seg',role:'radiogroup','aria-label':'Whisper targets'})
  kinds.onkeydown=e=>{
    const step={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[e.key]
    if(!step) return
    e.preventDefault()
    const buttons=[...kinds.children], next=buttons[(buttons.indexOf(e.target)+buttons.length+step)%buttons.length]
    next.click(); next.focus()
  }
  for(const kind of ['People','Rooms','Radio']){
    const b=h('button',{type:'button',role:'radio',text:kind,onclick:()=>{ draft.tab=kind; error.textContent=''; paintDraft() }})
    kinds.append(b)
  }
  const radio=h('fieldset',{class:'ws-radio'},h('legend',{text:'Talk to'}))
  const choices=[['commander','Commanders'],['server','A server group'],['sub','Everyone in the rooms under mine'],['parent','Everyone in the room above mine'],['all','Everyone on the server']]
  const places={all:'Anywhere on the server',current:'In my room',family:'My room and the rooms under it'}
  const groups=h('select',{class:'rsel','aria-label':'Server group'})
  const options=choices.map(([key,text])=>{
    const pick=h('input',{type:'radio',name:'wsRadio',value:key}), count=h('span',{class:'ws-count'})
    const row=h('div',{class:'ws-target'},h('label',{},pick,h('bdi',{text}),count))
    pick.onchange=()=>{ draft.choice=key; error.textContent=''; paintDraft() }
    const where=h('select',{class:'rsel','aria-label':text+' where'})
    if(key==='server') row.append(groups)
    if(key==='server' || key==='commander'){
      for(const scope of Object.keys(places)) if(key==='commander' || scope!=='family') where.add(new Option(places[scope],scope))
      where.onchange=()=>{ draft[key]=where.value; paintDraft() }
      row.append(where)
    }
    radio.append(row)
    return {key,pick,count,where}
  })
  groups.onchange=()=>{ draft.group=draft.groups.find(g=>g.id===groups.value); error.textContent=''; paintDraft() }
  const warning=h('div',{class:'ws-warning'})
  const help=h('p',{class:'ws-hint',text:'Only people in voice get it, not people just browsing. Away people still get it. Deafened people, and anyone who needs more whisper power than you, don’t — and the server won’t say.'})
  const form=h('form',{class:'ws-form',novalidate:true},
    h('div',{class:'oa-field'},h('label',{for:'wsName',text:'Name'}),h('div',{class:'oa-input'},nameInput)),
    kinds,radio,h('div',{class:'oa-input ws-find'},find),
    h('div',{class:'ws-lists'},
      h('fieldset',{},h('legend',{text:'People'}),peopleList),
      h('fieldset',{},h('legend',{text:'Rooms'}),h('p',{class:'ws-hint',text:'Everyone in the room hears you, whoever that is.'}),roomList)),
    draftSum,help,warning,h('section',{class:'ws-key','aria-label':'Key to hold'},keySlot),error,
    h('div',{class:'sh-actions'},del,h('button',{type:'button',class:'oa-btn',id:'wsCancel',text:'Cancel',onclick:()=>editor.close()}),save))
  const editor=h('dialog',{class:'sh-dlg ws-editor',id:'whisperSetEditor','aria-labelledby':'wsTitle'},h('div',{class:'sh-dlghd'},title),form)
  document.body.append(editor)
  // draft: {id, slot, bind, members: uid -> {uid,name}, rooms: id -> {id,path},
  //         old: saved rooms that need a decision, kept as they were}
  let draft=null, keyField=null
  function edit(id=null){
    const set=id && sets.get(id)
    if(!state() || !sets.ready || (!set && !sets.freeSlot)) return
    const g=set?.group
    draft={id,slot:set?.slot ?? sets.freeSlot,bind:set?.bind ?? null,members:new Map(),rooms:new Map(),old:new Map(),
      tab:g?'Radio':set?.rooms.length && !set.members.length?'Rooms':'People',choice:g?.type==='everyone'?g.scope:g?.type ?? 'commander',
      commander:g?.type==='commander'?g.scope:'all',server:g?.type==='server'?g.scope:'all',group:g?.type==='server'?g:null}
    if(set){
      for(const m of set.members) draft.members.set(m.uid,m)
      for(const x of resolved(set).rooms){
        if(x.room) draft.rooms.set(x.room.id,room(x.room)); else draft.old.set(x.id,set.rooms.find(r=>r.id===x.id))
      }
    }
    title.textContent=set?`Edit ${set.name}`:'New whisper set'
    save.textContent=set?'Save':'Create set'
    nameInput.value=set?.name ?? ''; find.value=''; error.textContent=''
    del.hidden=!set; confirmDelete(false)
    keyField?.drop(); keyField=null; keySlot.replaceChildren()
    if(keybinds){
      const mine=draft, action=setAction(draft.slot), was=()=>mine.id && sets.get(mine.id)?.bind
      const same=()=>{ const a=was(), b=mine.bind; return !!a && !!b && physical(a)===physical(b) && String(a.mods)===String(b.mods) }
      keyField=keybinds.keyRow({action,name:'Key to hold',text:()=>'Press it to whisper, let go to stop.',bind:()=>mine.bind,save:bind=>{ mine.bind=bind },
        saved:same,problem:()=>mine.bind && !same()?'':mine.id?whisper.keyProblem(sets.get(mine.id) ?? {}):'',
        tryKey:engine=>whisper.test(action,engine?()=>hotkeys.test(action):null)},'wsKey')
      keySlot.append(keyField.row)
    }
    paintDraft()
    editor.showModal()
    nameInput.focus()
  }
  function pick(text,detail,checked,disabled,key,toggle){
    const box=h('input',{type:'checkbox'}), node=h('label',{class:'ws-pick','data-key':key},box,h('bdi',{text}),detail && h('small',{text:detail}))
    box.checked=checked; box.disabled=disabled && !checked
    box.onchange=()=>{ toggle(box.checked); paintDraft() }
    return node
  }
  async function loadGroups(mine){
    mine.groups=[]
    groups.replaceChildren(new Option('Loading groups…','')); groups.disabled=true
    const result=await whisper.radioGroups().catch(()=>null)
    if(draft!==mine) return
    const list=result?.value?.serverGroups
    mine.groups=list ?? []
    const selected=mine.group?.id
    mine.group=mine.groups.find(g=>g.id===selected)
    const prompt=!list?'Groups unavailable':!list.length?'No regular groups':selected?'Choose another group':'Choose a group'
    groups.replaceChildren(new Option(prompt,''),...mine.groups.map(g=>new Option(g.name,g.id)))
    groups.value=mine.group?.id ?? ''; groups.disabled=!list?.length
    if(!list) mine.denied=denial({title:'Couldn’t list server groups.',text:'Try reopening this set or ask an admin.',detail:result?.detail})
    paintDraft()
  }
  function rule(key){
    if(key==='server') return {type:key,scope:draft.server,id:draft.group?.id,name:draft.group?.name}
    return key==='commander'?{type:key,scope:draft.commander}:{type:'everyone',scope:key}
  }
  function paintRadio(s){
    if(draft.choice==='server' && !draft.groups) void loadGroups(draft)
    let selected
    for(const {key,pick,count,where} of options){
      const g=rule(key), ready=key!=='server' || !!g.id
      const r=ready && resolveRadio(g,s)
      pick.checked=key===draft.choice
      if(pick.checked) selected=r
      count.textContent=r?r.inVoice:'Choose a group'
      for(const option of where.options){
        const n=ready && resolveRadio({...g,scope:option.value},s)
        const text=places[option.value]+(n?` · ${n.inVoice}`:'')
        if(option.text!==text) option.text=text
      }
      where.value=g.scope
    }
    warning.replaceChildren()
    if(!selected){
      draftSum.textContent='Choose a server group to see who’s in voice.'
      if(draft.denied) warning.append(draft.denied)
      return
    }
    const {route,count,partial,why}=selected
    draftSum.textContent=`Routes to ${route}. Numbers are who’s in voice there now${partial?' in the rooms you can see; others may match too':''}. TeamSpeak doesn’t confirm who heard you.`
    if(!count && !partial) warning.append(denial({title:why,text:'Nobody will hear this radio right now.'}))
  }
  function paintDraft(){
    const s=state()
    if(!draft || !s) return
    const radioOn=draft.tab==='Radio'
    for(const b of kinds.children){
      b.setAttribute('aria-checked',String(draft.tab===b.textContent))
      b.tabIndex=draft.tab===b.textContent?0:-1
    }
    radio.hidden=help.hidden=warning.hidden=!radioOn
    find.parentNode.hidden=roomList.parentNode.parentNode.hidden=radioOn
    peopleList.parentNode.hidden=draft.tab!=='People'; roomList.parentNode.hidden=draft.tab!=='Rooms'
    if(radioOn) return paintRadio(s)
    const focused=document.activeElement?.closest?.('.ws-editor label.ws-pick')?.dataset.key
    const wanted=find.value.trim().toLocaleLowerCase(), hit=(...t)=>!wanted || t.some(x=>x.toLocaleLowerCase().includes(wanted))
    const where=new Map(s.channels.map(c=>[c.id,c.name])), people=new Map()
    for(const p of s.people) if(p.id!==s.self && p.uid && !people.has(p.uid)) people.set(p.uid,p)
    const fullP=draft.members.size>=MAX_MEMBERS, fullR=draft.rooms.size+draft.old.size>=MAX_ROOMS
    const out=[]
    for(const m of draft.members.values()) if(!people.has(m.uid) && hit(m.name)) out.push(pick(m.name,'offline',true,false,'u:'+m.uid,()=>draft.members.delete(m.uid)))
    for(const p of people.values()) if(hit(p.name)) out.push(pick(p.name,where.has(p.channel)?'in '+where.get(p.channel):'',draft.members.has(p.uid),fullP,'u:'+p.uid,on=>{
      if(on) draft.members.set(p.uid,{uid:p.uid,name:p.name}); else draft.members.delete(p.uid)
    }))
    peopleList.replaceChildren(...(out.length?out:[h('p',{class:'ws-hint',text:wanted?'No person matches.':'Nobody else is online. People can only be added while they are here.'})]))
    if(fullP) peopleList.append(h('p',{class:'ws-hint',text:`A whisper reaches up to ${MAX_MEMBERS} people by name. Add a room for more.`}))
    const rooms=[]
    for(const x of draft.old.values()) if(hit(x.path.at(-1))) rooms.push(pick(x.path.at(-1),'needs a check',true,false,'o:'+x.id,()=>draft.old.delete(x.id)))
    roomPaths(s.channels).forEach((r,i)=>{
      if(!hit(r.name)) return
      const node=pick(r.name,r.id===s.channel?'your room':'',draft.rooms.has(r.id),fullR,'r:'+r.id,on=>{
        if(on){ draft.rooms.set(r.id,room(r)); draft.old.delete(r.id) } else draft.rooms.delete(r.id)
      })
      if(!wanted) node.style.setProperty('--depth',Math.min(s.channels[i].depth ?? 0,6))
      rooms.push(node)
    })
    roomList.replaceChildren(...(rooms.length?rooms:[h('p',{class:'ws-hint',text:'No room matches.'})]))
    draftSum.textContent=summary(resolveSet({members:[...draft.members.values()],rooms:list()},s))
    if(focused) editor.querySelector(`label[data-key="${CSS.escape(focused)}"] input`)?.focus()
  }
  const list=()=>[...draft.rooms.values(),...draft.old.values()]
  find.oninput=paintDraft
  nameInput.oninput=()=>{ error.textContent='' }
  form.onsubmit=e=>{
    e.preventDefault()
    if(!draft) return
    const group=draft.tab==='Radio'?rule(draft.choice):null
    if(group?.type==='server' && (!group.id || groups.disabled)){
      error.textContent='Choose a server group.'; groups.focus(); error.scrollIntoView({block:'center'}); return
    }
    const patch={name:nameInput.value,members:[...draft.members.values()],rooms:list(),group,bind:draft.bind}
    const done=!group && !patch.members.length && !patch.rooms.length ? {error:'Pick at least one person or room.'}
      : draft.id ? sets.update(draft.id,patch) : sets.create(patch)
    if(done.error){ error.textContent=done.error; if(sets.nameError(nameInput.value,draft.id)) nameInput.focus(); return }
    editor.close()
  }
  // Two presses: the first asks.
  let asking=false
  function confirmDelete(on){ asking=on; del.textContent=on?'Delete it? Press again':'Delete set'; del.classList.toggle('oa-btn--quiet',!on) }
  del.onclick=()=>{ if(!asking) return confirmDelete(true); sets.remove(draft.id); editor.close() }
  del.onblur=()=>confirmDelete(false)
  editor.addEventListener('cancel',e=>{ if(keybinds?.recording) e.preventDefault() })
  editor.addEventListener('close',()=>{ keyField?.drop(); keyField=null; keySlot.replaceChildren(); draft=null })

  // ---------- updates ----------
  // Every roster and every change of a set; only what is on screen is drawn,
  // and each surface is drawn again as it opens.
  function update(){
    if(editor.open && (!state() || !sets.ready || draft?.id && !sets.get(draft.id))) editor.close()
    if($('whisperPanel').open) paintPanel()
    if(!$('settingsKeybinds')?.hidden || !sets.ready) paintRows()
    if(editor.open){ paintDraft(); keybinds?.render() }
  }
  const pane=$('settingsKeybinds')
  if(pane) new MutationObserver(()=>{ if(!pane.hidden) paintRows() }).observe(pane,{attributes:true,attributeFilter:['hidden']})
  new MutationObserver(()=>{ if($('whisperPanel').open) paintPanel() }).observe($('whisperPanel'),{attributes:true,attributeFilter:['open']})
  whisper.watch(update)
  update()
  return {edit,update}
}
