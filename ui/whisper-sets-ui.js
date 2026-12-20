// Named whisper sets on screen: the list in the Whisper panel (who is here
// before you press the key, and what to do about who isn't), the rows with
// their keys in Settings › Keybinds, and the editor. All rules live in
// ui/whisper-sets.js, sending in ui/whisper.js, key recording in
// ui/hotkeys-settings.js; this file only draws. Built from DOM nodes only.
import {hotkeys} from './hotkeys.js'
import {icon} from './icons.js'
import {MAX_MEMBERS,MAX_ROOMS,MAX_SETS,NAME_MAX,physical,resolveSet,roomPaths,setAction,summary} from './whisper-sets.js'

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
      c.text.textContent=problem?`${summary(r)} · ${problem}`:r.count || !set.bind?summary(r):`${summary(r)}. The key does nothing until someone in the set is here.`
      c.text.classList.toggle('warn',!r.count || !!problem)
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
    h('p',{class:'hk-sub',text:'Hold a set’s key to talk only to its people. Your room can’t hear you while the key is down.'}),rowNote,rowList))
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
  const form=h('form',{class:'ws-form',novalidate:true},
    h('div',{class:'oa-field'},h('label',{for:'wsName',text:'Name'}),h('div',{class:'oa-input'},nameInput)),
    h('div',{class:'oa-input ws-find'},find),
    h('div',{class:'ws-lists'},
      h('fieldset',{},h('legend',{text:'People'}),peopleList),
      h('fieldset',{},h('legend',{text:'Rooms'}),h('p',{class:'ws-hint',text:'Everyone in the room hears you, whoever that is.'}),roomList)),
    draftSum,h('section',{class:'ws-key','aria-label':'Key to hold'},keySlot),error,
    h('div',{class:'sh-actions'},del,h('button',{type:'button',class:'oa-btn',id:'wsCancel',text:'Cancel',onclick:()=>editor.close()}),save))
  const editor=h('dialog',{class:'sh-dlg ws-editor',id:'whisperSetEditor','aria-labelledby':'wsTitle'},h('div',{class:'sh-dlghd'},title),form)
  document.body.append(editor)
  // draft: {id, slot, bind, members: uid -> {uid,name}, rooms: id -> {id,path},
  //         old: saved rooms that need a decision, kept as they were}
  let draft=null, keyField=null
  function edit(id=null){
    const set=id && sets.get(id)
    if(!state() || !sets.ready || (!set && !sets.freeSlot)) return
    draft={id,slot:set?.slot ?? sets.freeSlot,bind:set?.bind ?? null,members:new Map(),rooms:new Map(),old:new Map()}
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
  function paintDraft(){
    const s=state()
    if(!draft || !s) return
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
    const patch={name:nameInput.value,members:[...draft.members.values()],rooms:list(),bind:draft.bind}
    const done=!patch.members.length && !patch.rooms.length ? {error:'Pick at least one person or room.'}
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
