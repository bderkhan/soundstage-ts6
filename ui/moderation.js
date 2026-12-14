// Channel and member actions: a right-click / Shift+F10 menu on channels and
// people, dialogs for each action, channel details, and incoming pokes, kicks
// and moves. The server decides every permission; this never hides or grants
// an action locally and shows the server's refusal as it comes.
const $=id=>document.getElementById(id)
function el(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && typeof v!=='string') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...kids.filter(k=>k!=null && k!==false))
  return node
}
const field=(label,input,hint)=>el('label',{},label,input,hint && el('small',{class:'modHint',text:hint}))
const bytes=text=>new TextEncoder().encode(text).length
const LIFETIMES=[['temporary','Temporary · removed when the last person leaves'],['semi','Semi-permanent · kept until the server restarts'],['permanent','Permanent']]
const BANS=[[60,'1 minute'],[600,'10 minutes'],[3600,'1 hour'],[86400,'1 day'],[604800,'1 week'],[0,'Permanent']]
const span=s=>s<120?`${s} s`:s<7200?`${Math.round(s/60)} min`:s<172800?`${Math.round(s/3600)} h`:`${Math.round(s/86400)} days`

export function createModeration({api,select,onPoke}){
  const main=document.querySelector('main')
  let state=null, menu=null, invoker=null, active=null, turn=0, expectJoin=null, removal=null
  const request=arg=>api.request('moderation',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))

  // ---- Status toast (neutral; #notice stays for errors)
  const status=el('div',{id:'modStatus',role:'status',hidden:true})
  let statusTimer
  function say(text){
    status.textContent=text;status.hidden=false
    clearTimeout(statusTimer);statusTimer=setTimeout(()=>status.hidden=true,5200)
  }

  // ---- Channel helpers from the preorder snapshot
  function parents(){
    const map=new Map(), stack=[]
    for(const c of state.channels){
      stack.length=Math.min(stack.length,c.depth)
      map.set(c.id,stack.at(-1)?.id ?? '0')
      stack.push(c)
    }
    return map
  }
  function descendants(id){
    const list=state.channels, i=list.findIndex(c=>c.id===id), out=new Set([id])
    for(let j=i+1;j<list.length && list[j].depth>list[i].depth;j++) out.add(list[j].id)
    return out
  }
  const channelLive=c=>!!state?.channels.some(x=>x.id===c.id && x.name===c.name)
  const personLive=p=>!!state?.people.some(x=>x.id===p.id && x.ref===p.ref)
  function channelSelect(id,{top=false,exclude=new Set(),value}={}){
    const list=el('select',{id})
    if(top) list.add(new Option('Top level (no parent)','0'))
    for(const c of state.channels) if(!exclude.has(c.id)) list.add(new Option('\u2003'.repeat(c.depth)+c.name+(c.locked?' · protected':''),c.id))
    if(value!==undefined) list.value=value
    return list
  }

  // ---- What a right-click or Shift+F10 targets
  function targetOf(node){
    if(!state || !(node instanceof Element)) return null
    const person=node.closest('#channels .participant, #people .item')
    if(person){
      const id=Number(person.id.replace(/^(participant|member)/,''))
      const p=state.people.find(p=>p.id===id)
      if(!p) return null
      return p.id===state.self ? {self:true} : {person:{id:p.id,ref:p.ref,name:p.name,channel:p.channel},row:person}
    }
    const row=node.closest('#channels .channelGroup > button.item')
    if(row){
      const groups=[...document.querySelectorAll('#channels .channelGroup')], c=state.channels[groups.indexOf(row.parentElement)]
      // The tree renders the same preorder; refuse if it is out of step.
      if(!c || groups.length!==state.channels.length || row.querySelector('.channelName')?.textContent!==c.name) return null
      return {channel:{id:c.id,name:c.name},row}
    }
    if(node.closest('#server')) return {server:true,row:$('server')}
    return null
  }
  function items(t){
    if(t.channel){
      const c=t.channel, parent=parents().get(c.id)
      return [
        ['Channel info',()=>info(c)],null,
        ['Create channel…',()=>create(parent)],
        ['Create sub-channel…',()=>create(c.id)],
        ['Edit channel…',()=>edit(c)],
        ['Move channel…',()=>relocate(c)],null,
        ['Delete channel…',()=>remove(c),'danger'],
      ]
    }
    if(t.person){
      const p=t.person, toggle=t.row.closest('.memberRow')?.querySelector('.volumeToggle')
      return [
        toggle && ['Adjust volume',()=>toggle.click()],
        ['Poke…',()=>poke(p)],
        ['Move to channel…',()=>move(p)],null,
        ['Kick from channel…',()=>kick(p,'channel'),'danger'],
        ['Kick from server…',()=>kick(p,'server'),'danger'],
        ['Ban…',()=>ban(p),'danger'],
      ].filter(i=>i!==undefined && i!==false)
    }
    if(t.server) return [['Create channel…',()=>create('0')]]
    return []
  }

  // ---- Menu
  // Roster updates can re-render the row that opened a menu or dialog; return
  // focus to the same channel or person rather than dropping it on the page.
  let origin=null
  function rowFor(t){
    if(t?.person) return $('participant'+t.person.id) ?? $('member'+t.person.id)
    if(t?.channel) return [...document.querySelectorAll('#channels .channelGroup > button.item')].find(r=>r.title===t.channel.name)
    if(t?.server) return null
  }
  function refocus(){
    const a=document.activeElement
    if((!a || a===document.body) && !main.hidden && !document.querySelector('dialog[open]')) rowFor(origin)?.focus()
  }
  function closeMenu(restore=false){
    if(!menu) return
    const t=menu.target
    menu.remove();menu=null
    if(restore) (invoker?.isConnected ? invoker : rowFor(t))?.focus()
    invoker=null
  }
  function openMenu(t,x,y){
    closeMenu()
    const label=t.channel?t.channel.name:t.person?t.person.name:state.server
    menu=el('div',{id:'modMenu',role:'menu','aria-label':`Actions for ${label}`})
    menu.target=t
    invoker=t.row
    for(const item of items(t)){
      if(!item){menu.append(el('div',{role:'separator'}));continue}
      const [text,run,tone]=item
      const b=el('button',{role:'menuitem',tabindex:'-1',type:'button',text,class:tone||''})
      // Back on the row first, so a dialog returns focus there when it closes.
      b.onclick=()=>{origin=t;closeMenu(true);run()}
      menu.append(b)
    }
    document.body.append(menu)
    const r=menu.getBoundingClientRect()
    menu.style.left=Math.max(4,Math.min(x,innerWidth-r.width-4))+'px'
    menu.style.top=Math.max(4,Math.min(y,innerHeight-r.height-4))+'px'
    menu.querySelector('[role=menuitem]')?.focus()
    menu.onkeydown=e=>{
      const list=[...menu.querySelectorAll('[role=menuitem]')], i=list.indexOf(document.activeElement)
      let next
      if(e.key==='ArrowDown') next=list[(i+1)%list.length]
      else if(e.key==='ArrowUp') next=list[(i-1+list.length)%list.length]
      else if(e.key==='Home') next=list[0]
      else if(e.key==='End') next=list.at(-1)
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();return closeMenu(true)}
      else if(e.key==='Tab'){e.preventDefault();return closeMenu(true)}
      else return
      e.preventDefault();e.stopPropagation();next?.focus()
    }
  }
  document.addEventListener('contextmenu',e=>{
    if(main.hidden || document.querySelector('dialog[open]')) return
    const t=targetOf(e.target)
    if(!t) return
    e.preventDefault();e.stopPropagation()
    if(t.self) return
    const r=t.row.getBoundingClientRect()
    const pointer=e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom
    openMenu(t,pointer?e.clientX:r.left+12,pointer?e.clientY:r.bottom+2)
  },true)
  document.addEventListener('pointerdown',e=>{if(menu && !menu.contains(e.target)) closeMenu()},true)
  addEventListener('blur',()=>closeMenu())
  addEventListener('resize',()=>closeMenu())

  // ---- Action dialog
  const dialog=el('dialog',{id:'modDialog','aria-labelledby':'modTitle','aria-describedby':'modLead'})
  dialog.onclose=()=>{turn++;active=null;dialog.replaceChildren();refocus()}
  function open({title,lead,fields=[],submit,tone='primary',target,run,note}){
    if(main.hidden || !state) return
    turn++
    const mine=turn
    const error=el('p',{class:'modError',role:'alert'})
    const send=el('button',{class:tone,text:submit,value:'submit'})
    const cancel=el('button',{type:'button',text:'Cancel'})
    const form=el('form',{method:'dialog',noValidate:false},
      el('h2',{id:'modTitle',text:title}),el('p',{id:'modLead',text:lead}),...fields,note && el('p',{class:'modNote',text:note}),error,
      el('div',{class:'modButtons'},cancel,send))
    cancel.onclick=()=>dialog.close('cancel')
    active={target,error,send,mine,submit}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(send.disabled || !stillLive()) return
      error.textContent='';send.disabled=true;send.textContent='Working…';dialog.setAttribute('aria-busy','true')
      // Our own rename, kick or ban changes the target while in flight.
      active.busy=true
      let result
      try { result=await run() } catch(err) { result={error:err.message||'Request failed.'} }
      if(mine!==turn || !dialog.open) return
      active.busy=false
      dialog.removeAttribute('aria-busy');send.textContent=submit
      if(result?.error){error.textContent=result.error;send.disabled=false;stillLive();return}
      dialog.close('done')
      if(result?.done) say(result.done)
    }
    dialog.replaceChildren(form)
    if(!dialog.open) dialog.showModal()
    ;(form.querySelector('input,textarea,select') ?? send).focus()
    stillLive()
  }
  // Disable a dialog whose channel or person changed underneath it.
  function stillLive(){
    if(!active?.target || active.busy || !dialog.open) return true
    const t=active.target, live=t.person?personLive(t.person):channelLive(t.channel)
    if(!live){
      active.error.textContent=t.person?`${t.person.name} left or changed identity. Nothing will be sent.`:`${t.channel.name} was renamed or removed. Close and try again.`
      active.send.disabled=true
    }
    return live
  }
  const check=(cond,message)=>{if(!cond) throw Error(message)}

  function create(parent){
    const name=el('input',{id:'modName',required:true,maxLength:40,autocomplete:'off',spellcheck:'false'})
    const topic=el('input',{id:'modTopic',maxLength:255,autocomplete:'off'})
    const description=el('textarea',{id:'modDescription',rows:4,maxLength:8192})
    const password=el('input',{id:'modPassword',type:'password',maxLength:128,autocomplete:'off'})
    const where=channelSelect('modParent',{top:true,value:parent})
    const life=el('select',{id:'modLifetime'},...LIFETIMES.map(([v,t])=>new Option(t,v)))
    open({title:'Create channel',lead:'The server checks your permissions for the channel type and place you choose.',submit:'Create channel',
      fields:[field('Channel name',name),field('Topic',topic),field('Description',description),field('Password',password,'Optional. Never saved by Soundstage.'),field('Inside',where),field('Lifetime',life)],
      run:async()=>{
        check(bytes(topic.value)<=255,'The topic is longer than 255 bytes.')
        check(bytes(description.value)<=8192,'The description is longer than 8,192 bytes.')
        const r=await request({op:'create',name:name.value,topic:topic.value,description:description.value,password:password.value,parent:where.value,lifetime:life.value})
        password.value=''
        if(r.error) return r
        expectJoin={id:r.value.id,until:Date.now()+4000};joinIfArrived()
        return {done:`Created ${r.value.name}.`}
      }})
  }
  async function edit(c){
    const target={channel:c}
    open({title:`Edit ${c.name}`,lead:'Loading channel…',submit:'Save changes',fields:[],target,run:async()=>({error:'Still loading.'})})
    const mine=turn, r=await request({op:'inspect',channel:c.id})
    if(mine!==turn || !dialog.open) return
    if(r.error){active.error.textContent=r.error;active.send.disabled=true;return}
    const d=r.value
    const name=el('input',{id:'modName',required:true,maxLength:40,value:d.name,autocomplete:'off',spellcheck:'false'})
    const topic=el('input',{id:'modTopic',maxLength:255,value:d.topic,autocomplete:'off'})
    const description=el('textarea',{id:'modDescription',rows:4,maxLength:8192})
    description.value=d.description ?? ''
    if(d.description===null) description.disabled=true
    const mode=el('select',{id:'modPasswordMode'},...(d.locked?[['keep','Keep current password'],['set','Change password'],['clear','Remove password']]:[['keep','No password'],['set','Set a password']]).map(([v,t])=>new Option(t,v)))
    const password=el('input',{id:'modPassword',type:'password',maxLength:128,autocomplete:'off',disabled:true})
    mode.onchange=()=>{password.disabled=mode.value!=='set';if(!password.disabled) password.focus()}
    const life=el('select',{id:'modLifetime'},...LIFETIMES.map(([v,t])=>new Option(t,v)))
    life.value=d.lifetime
    open({title:`Edit ${d.name}`,lead:'Only the settings you change are sent.',submit:'Save changes',target:{channel:{id:c.id,name:d.name}},
      fields:[field('Channel name',name),field('Topic',topic),field('Description',description,d.descriptionError?`Description unavailable: ${d.descriptionError}`:undefined),field('Password',mode),field('New password',password),field('Lifetime',life)],
      run:async()=>{
        const changes={}
        if(name.value.trim()!==d.name) changes.name=name.value
        if(topic.value!==d.topic) changes.topic=topic.value
        if(d.description!==null && description.value!==d.description) changes.description=description.value
        if(mode.value==='set'){check(password.value,'Enter the new password.');changes.password=password.value}
        if(mode.value==='clear') changes.password=''
        if(life.value!==d.lifetime) changes.lifetime=life.value
        check(Object.keys(changes).length,'Nothing changed.')
        check(changes.topic===undefined || bytes(changes.topic)<=255,'The topic is longer than 255 bytes.')
        check(changes.description===undefined || bytes(changes.description)<=8192,'The description is longer than 8,192 bytes.')
        const r=await request({op:'edit',channel:c.id,name:d.name,changes})
        password.value=''
        return r.error?r:{done:`Saved ${r.value.name}.`}
      }})
  }
  function remove(c){
    const inside=state.people.filter(p=>descendants(c.id).has(p.channel)).length
    const subs=descendants(c.id).size-1
    const force=el('input',{type:'checkbox',id:'modForce'})
    open({title:`Delete ${c.name}?`,lead:subs?`This also deletes ${subs} sub-channel${subs>1?'s':''}. This cannot be undone.`:'This cannot be undone.',submit:'Delete channel',tone:'danger',target:{channel:c},
      fields:inside?[el('label',{class:'modCheck'},force,`Move the ${inside} ${inside>1?'people':'person'} inside out of it and delete it`)]:[],
      run:async()=>{
        const r=await request({op:'remove',channel:c.id,name:c.name,force:force.checked})
        return r.error?r:{done:`Deleted ${c.name}.`}
      }})
    // Destructive: start on Cancel.
    dialog.querySelector('.modButtons button:not(.danger)')?.focus()
  }
  function relocate(c){
    const where=channelSelect('modParent',{top:true,exclude:descendants(c.id),value:parents().get(c.id)})
    open({title:`Move ${c.name}`,lead:'Choose a new parent. Its sub-channels move with it.',submit:'Move channel',target:{channel:c},
      fields:[field('Inside',where)],
      run:async()=>{
        const r=await request({op:'relocate',channel:c.id,name:c.name,parent:where.value})
        return r.error?r:{done:`Moved ${c.name}.`}
      }})
  }
  function poke(p){
    const message=el('input',{id:'modMessage',required:true,maxLength:100,autocomplete:'off'})
    open({title:`Poke ${p.name}`,lead:'They see your name and this message in a pop-up.',submit:'Poke',target:{person:p},
      fields:[field('Message',message,'Up to 100 characters.')],
      run:async()=>{
        const r=await request({op:'poke',client:p.id,ref:p.ref,message:message.value})
        return r.error?r:{done:`Poked ${p.name}.`}
      }})
  }
  function move(p){
    const where=channelSelect('modChannel',{exclude:new Set([p.channel])})
    const password=el('input',{id:'modPassword',type:'password',maxLength:128,autocomplete:'off'})
    const passwordField=field('Channel password',password,'Only needed for a protected channel unless you may ignore passwords.')
    const sync=()=>{passwordField.hidden=!state.channels.find(c=>c.id===where.value)?.locked}
    where.onchange=sync
    open({title:`Move ${p.name}`,lead:'They are moved right away and told who moved them.',submit:'Move',target:{person:p},
      fields:[field('To channel',where),passwordField],
      run:async()=>{
        check(where.value,'Choose a channel.')
        const r=await request({op:'move',client:p.id,ref:p.ref,channel:where.value,password:passwordField.hidden?'':password.value})
        password.value=''
        return r.error?r:{done:`Moved ${p.name}.`}
      }})
    sync()
  }
  function kick(p,scope){
    const reason=el('input',{id:'modReason',maxLength:80,autocomplete:'off'})
    const radio=(value,text)=>el('label',{class:'modCheck'},el('input',{type:'radio',name:'modScope',value,checked:scope===value}),text)
    open({title:`Kick ${p.name}`,lead:'They see your name and the reason.',submit:'Kick',tone:'danger',target:{person:p},
      fields:[el('fieldset',{class:'modScope'},el('legend',{text:'Kick from'}),radio('channel','Channel · moved to the default channel'),radio('server','Server · disconnected; they can reconnect')),field('Reason',reason,'Optional. Up to 80 characters.')],
      run:async()=>{
        const chosen=dialog.querySelector('[name=modScope]:checked').value
        const r=await request({op:'kick',client:p.id,ref:p.ref,scope:chosen,reason:reason.value})
        return r.error?r:{done:`Kicked ${p.name} from the ${chosen}.`}
      }})
  }
  function ban(p){
    const length=el('select',{id:'modBanLength'},...BANS.map(([v,t])=>new Option(t,String(v))))
    length.value='600'
    const reason=el('input',{id:'modReason',maxLength:80,autocomplete:'off'})
    open({title:`Ban ${p.name}`,lead:'Disconnects them and refuses reconnection until the ban ends.',submit:'Ban',tone:'danger',target:{person:p},
      fields:[field('Length',length),field('Reason',reason,'Optional. Shown to them. Up to 80 characters.')],
      note:'TeamSpeak bans their identity and their current network address: others connecting from that address are refused too, unless the server lets them ignore bans. Bans are listed and lifted by server administrators.',
      run:async()=>{
        const r=await request({op:'ban',client:p.id,ref:p.ref,seconds:Number(length.value),reason:reason.value})
        return r.error?r:{done:`Banned ${p.name}${length.value==='0'?'':` for ${length.selectedOptions[0].text}`}.`}
      }})
  }

  // ---- Channel details
  const infoDialog=el('dialog',{id:'modInfo','aria-labelledby':'modInfoTitle'})
  let shown=null
  infoDialog.onclose=()=>{shown=null;infoDialog.replaceChildren();refocus()}
  async function info(c,refresh=false){
    if(main.hidden || !state) return
    const mine=shown={id:c.id}
    const body=el('div',{class:'modInfoBody',role:'document','aria-busy':'true'},el('p',{text:'Loading…'}))
    const close=el('button',{type:'button',text:'Close'}), change=el('button',{type:'button',text:'Edit…'})
    close.onclick=()=>infoDialog.close()
    change.onclick=()=>{
      const live=state?.channels.find(x=>x.id===c.id)
      infoDialog.close()
      if(live) edit({id:live.id,name:live.name})
    }
    if(!refresh){
      infoDialog.replaceChildren(el('h2',{id:'modInfoTitle',text:c.name}),body,el('div',{class:'modButtons'},change,close))
      if(!infoDialog.open) infoDialog.showModal()
      close.focus()
    }
    const r=await request({op:'inspect',channel:c.id})
    if(shown!==mine || !infoDialog.open) return
    const target=refresh?infoDialog.querySelector('.modInfoBody'):body
    target.removeAttribute('aria-busy')
    if(r.error) return target.replaceChildren(el('p',{class:'modError',role:'alert',text:r.error}))
    const d=r.value, life=LIFETIMES.find(([v])=>v===d.lifetime)[1].split(' · ')[0]
    infoDialog.querySelector('#modInfoTitle').textContent=d.name
    const facts=el('dl',{},
      el('dt',{text:'Topic'}),el('dd',{text:d.topic||'None'}),
      el('dt',{text:'Access'}),el('dd',{text:d.locked?'Password protected':'Open'}),
      el('dt',{text:'Lifetime'}),el('dd',{text:life+(d.isDefault?' · default channel':'')}),
      el('dt',{text:'People'}),el('dd',{text:String(d.occupants)+(d.maxClients>=0?` of ${d.maxClients}`:'')}))
    const text=d.description===null?el('p',{class:'modError',text:`Description unavailable: ${d.descriptionError}`}):el('div',{class:'modDescription',tabindex:'0','aria-label':'Channel description',text:d.description||'No description.'})
    target.replaceChildren(facts,el('h3',{text:'Description'}),text)
  }
  const infoButton=el('button',{id:'channelInfo',type:'button',title:'Channel info','aria-label':'Channel info','aria-haspopup':'dialog'})
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'), path=document.createElementNS('http://www.w3.org/2000/svg','path')
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','icon')
  path.setAttribute('d','M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7v1');svg.append(path);infoButton.append(svg)
  infoButton.onclick=()=>{origin=null;const c=state?.channels.find(c=>c.id===state.channel);if(c) info(c)}
  document.querySelector('.viewTools')?.prepend(infoButton)
  // Shown only beside the current channel's own chat or call (as Call is).
  const syncInfo=()=>{infoButton.hidden=$('call').hidden}
  new MutationObserver(syncInfo).observe($('call'),{attributes:true,attributeFilter:['hidden']})
  syncInfo()

  // ---- Incoming notices
  const alert=el('dialog',{id:'modAlert',role:'alertdialog','aria-labelledby':'modAlertTitle','aria-describedby':'modAlertBody'})
  let pokes=[]
  alert.onclose=()=>{pokes=[];alert.replaceChildren()}
  function notice(title,lines){
    const ok=el('button',{class:'primary',text:'OK'})
    ok.onclick=()=>alert.close()
    alert.replaceChildren(el('h2',{id:'modAlertTitle',text:title}),el('div',{id:'modAlertBody'},...lines),el('div',{class:'modButtons'},ok))
    if(!alert.open) alert.showModal()
    ok.focus()
  }
  function poked(v){
    pokes.unshift({...v,time:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})})
    pokes=pokes.slice(0,5)
    onPoke?.()
    notice(`${pokes[0].from} poked you`,pokes.map((p,i)=>el('p',{class:i?'modOlder':'modPoke'},el('b',{text:i?p.from+': ':''}),el('bdi',{text:p.text||'(no message)'}),el('time',{text:' · '+p.time}))))
  }
  const because=reason=>reason?` Reason: ${reason}`:''

  // ---- Session updates
  // Some servers move the creator into a new channel (beta15 did not in the
  // lab). If that happens, open the new channel's chat instead of leaving the
  // composer paused as for an involuntary move.
  function joinIfArrived(){
    if(expectJoin && state?.channel===expectJoin.id){
      const id=expectJoin.id;expectJoin=null
      // After the app has handled this roster, open the channel the user made.
      setTimeout(()=>{if(state?.channel===id && !main.hidden) select(id)})
    }else if(expectJoin && Date.now()>expectJoin.until) expectJoin=null
  }
  new MutationObserver(()=>{if(main.hidden){closeMenu();state=null;expectJoin=null}}).observe(main,{attributes:true,attributeFilter:['hidden']})
  document.body.append(dialog,infoDialog,alert,status)
  api.listen((kind,value)=>{
    if(kind==='state'){
      state=value
      if(menu){const t=menu.target;if(t.person?!personLive(t.person):t.channel && !channelLive(t.channel)) closeMenu(true)}
      stillLive();joinIfArrived()
      return
    }
    if(kind==='ended'){
      closeMenu();state=null
      const text=removal;removal=null
      if(text) setTimeout(()=>{$('loginError').textContent=text})
      return
    }
    if(kind!=='moderation' || !value) return
    if(value.type==='poke') poked(value)
    else if(value.type==='kickChannel') notice('Kicked from channel',[el('p',{text:`${value.by||'Someone'} removed you from the channel.${because(value.reason)}`})])
    else if(value.type==='kickServer' || value.type==='ban'){
      const text=value.type==='ban'
        ? `${value.by||'The server'} banned you from this server${value.seconds?` for about ${span(value.seconds)}`:value.seconds===0?' permanently':''}.${because(value.reason)}`
        : `${value.by||'The server'} kicked you from the server.${because(value.reason)} You can connect again.`
      removal=text
      if(main.hidden) $('loginError').textContent=text
    }
    else if(value.type==='moved') say(`${value.by||'Someone'} moved you to ${value.channel}.`)
    else if(value.type==='description' && shown?.id===value.channel && infoDialog.open) info({id:value.channel},true)
  })
  return {closeMenu}
}
