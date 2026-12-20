// Channel and member actions: a right-click / Shift+F10 menu on channels and
// people, dialogs for each action, channel details, and incoming pokes, kicks
// and moves. The server decides every permission; this never hides or grants
// an action locally and shows the server's refusal as it comes.
//
// The user menu (tree participants, member list, call tiles) also carries the
// person's own volume (0-200 %, kept by UID in ui/user-audio.js), Mute for me,
// direct message, Watch, whisper list, User Info, Manage Groups and copy.
// Local nicknames and private notes (ui/user-notes.js) are edited in the User
// Info card; everything sent to the server and Copy Nickname keep the real
// server nickname.
import {userAudio} from './user-audio.js'
import {denialFrom} from './denial.js'
import {userNotes} from './user-notes.js'
// Wave 026: group badges / icon admin, profile depth and complaints.
import {allBadges,openIconPicker,openGroupIcons} from './ts-icons.js'
import {aboutRows,userInfoActions,openReport,openComplaints} from './profile-depth.js'
import {icon} from './icons.js'
import {toastStack} from './toast-stack.js'
import {infoRows,topicOf} from './channel-facts.js'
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
// Elapsed time from milliseconds, two units at most.
function duration(ms){
  if(ms==null) return 'Unknown'
  const s=Math.floor(ms/1000), d=Math.floor(s/86400), h=Math.floor(s%86400/3600), m=Math.floor(s%3600/60)
  return d?`${d} d ${h} h`:h?`${h} h ${m} min`:m?`${m} min ${s%60} s`:`${s} s`
}
// Same initials and tint as the member list (ui/app.js avatar).
function avatar(name,cls=''){
  const node=el('span',{class:`avatar tint${Array.from(name).reduce((n,c)=>n+c.codePointAt(0),0)%5} ${cls}`.trim(),text:Array.from(name).slice(0,2).join('').toUpperCase()})
  node.setAttribute('aria-hidden','true')
  return node
}
// Clipboard write from a user action: the copy event first (works without
// the async clipboard permission), then navigator.clipboard.
function copyText(value){
  let done=false
  const put=e=>{e.clipboardData.setData('text/plain',value);e.preventDefault();e.stopImmediatePropagation();done=true}
  document.addEventListener('copy',put,true)
  try { document.execCommand('copy') } catch { /* fall through */ }
  document.removeEventListener('copy',put,true)
  if(done) return Promise.resolve(true)
  return navigator.clipboard ? navigator.clipboard.writeText(value).then(()=>true,()=>false) : Promise.resolve(false)
}

// ---- Menu sections from other modules (cascading menus)
// registerMenuSection(fn): fn(person, {self, row}) returns null or a section
// for that person's menu. This file does not know what a section is for.
//   {replace:true, className, label, backLabel, head:Node, items:[Item],
//    update(), close()}   the section is the whole menu; its items may name
//                         built-ins: {builtin:'volume'|'mute'|'sendMessage'|
//                         'userInfo', set:'main'|<name>, className, icon}
//   {head:Node, afterMute:[Item], update(), close()}
//                         the normal user menu, with this header (instead of
//                         the name and pills) and these rows after Mute for me
// Item: null (separator) | {separator:true, className} | {node:Node} |
//   {label, sub, value, icon, primary, kind:'item'|'opt', role, checked, box,
//    disabled, className, id, title, end, keep, run(checked), submenu(ctx)}
//   submenu(ctx) -> {label, className, width, back, items}; ctx.rebuild(spec)
//   repaints the open panel (lists that load later), ctx.close() closes all.
// Submenus open beside the menu, flip left at the window edge, and drill in
// (replace the menu, with a back row) when neither side has room
// (design-ai-v2-027 §4.4). Keys: ArrowRight/Enter opens, ArrowLeft/Escape
// goes back, Escape on the menu closes it; 150 ms hover to open, 300 ms to
// travel to an open submenu before another row takes over.
const sections=[]
let instance=null
export function registerMenuSection(fn){
  if(typeof fn==='function' && !sections.includes(fn)) sections.push(fn)
  return ()=>{ const i=sections.indexOf(fn); if(i>=0) sections.splice(i,1) }
}
// A person's menu from elsewhere (a tally bug): at {x, y}; focus returns to
// `anchor` when it closes. false when there is no such person.
export const openPersonMenu=(id,at={})=>instance?.openPerson(id,at) ?? false
// A menu that is not about a TeamSpeak client (spec as a replace section).
export const openSectionMenu=(spec,at={})=>instance?.openCustom(spec,at) ?? false
export const closeMenus=(restore=false)=>instance?.close(restore)
export const menuOpen=()=>!!instance?.open()
// A one-field dialog in the moderation dialog's style: {title, lead, label,
// value, placeholder, maxLength, submit, run(text) -> {error}|{done}}.
export const promptText=opts=>instance?.promptText(opts)
// Message a live person {id, ref} through the app's direct-message path
// (the same as Send Message): false when they left or changed identity;
// never a voice change. Used by the Ctrl+K finder's @person results.
export const messagePerson=p=>instance?.message(p) ?? false
// Invite people (the server menu's Invite people…, or for one channel).
export const invitePeople=channel=>instance?.invite(channel) ?? false

// user: hooks into the app for the user menu (all optional). Volumes go
// through userAudio; the app applies them to playback and its own sliders.
//   openDM(p)                  open the direct message thread
//   streams(id)                [{name,action,run}] live streams in your channel
//   whisper()                  the whisper list ({has(p),toggle(p)})
export function createModeration({api,select,onPoke,user={}}){
  const main=document.querySelector('main')
  let state=null, menu=null, invoker=null, active=null, turn=0, expectJoin=null, removal=null
  const request=arg=>api.request('moderation',arg).then(r=>r && typeof r==='object' ? r : {error:typeof r==='string'?r:'Request failed.'},()=>({error:'Request failed.'}))

  // ---- Status toast (neutral; #notice stays for errors)
  const status=el('div',{id:'modStatus',role:'status',hidden:true})
  let statusTimer
  function say(text,ms=5200){
    status.textContent=text;status.hidden=false
    clearTimeout(statusTimer);statusTimer=setTimeout(()=>status.hidden=true,ms)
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
    const person=node.closest('#channels .participant, #people .item, #stage .tile')
    if(person){
      const id=Number(person.id.replace(/^(participant|member|tile)/,''))
      const p=state.people.find(p=>p.id===id)
      if(!p) return null
      // Yourself: your own menu (nickname, voice, groups, Become admin, Disconnect).
      return {person:{id:p.id,ref:p.ref,name:p.name,channel:p.channel,uid:p.uid ?? ''},row:person,self:p.id===state.self}
    }
    const row=node.closest('#channels .channelGroup > button.item')
    if(row){
      const groups=[...document.querySelectorAll('#channels .channelGroup')], c=state.channels[groups.indexOf(row.parentElement)]
      // The tree renders the same preorder; refuse if it is out of step.
      if(!c || groups.length!==state.channels.length || row.querySelector('.channelName')?.textContent!==c.name) return null
      return {channel:{id:c.id,name:c.name,locked:!!c.locked},row}
    }
    // The server name and, in the rail, the current server's squircle.
    const srv=node.closest('#server')
    if(srv) return {server:true,row:srv}
    // Empty space in the channel tree.
    const tree=node.closest('#channels')
    if(tree && !node.closest('button,a,input,[role=treeitem]')) return {empty:true,row:tree}
    return null
  }
  // Items that apply (null = separator), without doubled or edge separators.
  const keep=list=>list.filter(x=>x===null || !!x).filter((x,i,a)=>x!==null || (i>0 && a[i-1]!==null && i<a.length-1))
  const inVoice=()=>user.inVoice?.() ?? true
  const myRole=()=>user.role?.() ?? null
  // Menus are grouped by what an action affects (Wave 029, Discord audit §2):
  // the everyday actions sit directly in the menu; changing a channel, the
  // rarer per-person actions and moderation open as a flyout (the submenu
  // engine below: beside the menu, flipped, or drilled in; Escape goes back
  // one layer). A flyout row is a section Item with submenu().
  const flyRow=(label,run,cls='')=>({label,run,className:('tgRow '+cls).trim()})
  const flyout=(label,title,back,list)=>({label,className:'tgRow',submenu:()=>({label:title,className:'tgSub',back,items:keep(list())})})
  function items(t){
    if(t.channel){
      const c=t.channel, parent=parents().get(c.id), mine=c.id===state.channel, voice=inVoice()
      return keep([
        // The one move that applies here, named by its effect: switch while
        // in voice; join voice (or only move) while browsing.
        !mine && voice && ['Switch to this channel',()=>user.moveOnly?.(c)],
        !voice && ['Join voice here',()=>user.joinVoice?.(c)],
        !mine && !voice && ['Move here without voice',()=>user.moveOnly?.(c)],
        ...(user.roomActions?.(c) ?? []),
        ['Channel description…',()=>info(c)],
        user.invite && ['Invite to this channel…',()=>user.invite(c.id)],null,
        flyout('Manage channel',`Manage ${c.name}`,c.name,()=>{
          // Read when the flyout opens: the roster may have changed since.
          const live=state?.channels.find(x=>x.id===c.id), here=state?.channel===c.id
          const others=state?state.people.filter(p=>p.channel===state.channel && p.id!==state.self).length:0
          return [
            flyRow('Create channel…',()=>create(parent)),
            flyRow('Create sub-channel…',()=>create(c.id)),
            flyRow('Edit channel…',()=>edit(c)),
            flyRow('Channel icon…',()=>openIconPicker({kind:'channel',id:c.id,name:c.name,icon:live?.icon ?? c.icon})),null,
            !live?.isDefault && flyRow('Make default channel',()=>makeDefault(c)),
            flyRow('Max clients…',()=>maxClients(c)),
            flyRow('Needed talk power…',()=>talkPower(c)),
            flyRow('Move channel…',()=>relocate(c)),
            // Everyone else in your channel, never you (confirmed with the count).
            !here && others>0 && flyRow('Move everyone from my channel here…',()=>moveAll(c)),null,
            flyRow('Delete channel…',()=>remove(c),'danger'),
          ]
        }),
      ])
    }
    if(t.server){
      const role=myRole()
      return keep([
        user.invite && ['Invite people…',()=>user.invite()],
        ['Create channel…',()=>create('0')],null,
        // Server icon, group icons and complaints live in Server tools now.
        user.serverTools && ['Server tools…',()=>user.serverTools(),'','Server info, groups, bans and access'],
        role && !role.admin && user.becomeAdmin && ['Become admin…',()=>user.becomeAdmin($('server'))],null,
        inVoice() && user.leaveVoice && ['Leave voice',()=>user.leaveVoice(),'',`You stay on ${state.server}.`,'phone'],
        // Disconnect is always the last item, with what it does (shell-nav V1).
        user.disconnect && ['Disconnect',()=>user.disconnect(),'danger',`Leave ${state.server}. Voice and chat stop.`,'log-out'],
      ])
    }
    if(t.empty) return keep([
      ['Create channel…',()=>create('0')],
      user.invite && ['Invite people…',()=>user.invite()],
    ])
    return []
  }
  // ---- Quick group lists inside a menu ("Server Groups ▸"): expand in
  // place, one tick per group, each tick one server-checked change.
  // Removing one of your own admin groups asks first.
  function groupBranch(menu,p,kind){ menu.append(...groupNodes(p,kind)) }
  // The same expanding list as two nodes (row + list), for a flyout's items.
  function groupNodes(p,kind){
    const head=el('button',{type:'button',role:'menuitem',tabindex:'-1',class:'umBranch','aria-expanded':'false',
      text:kind==='server'?'Server Groups':'Channel Group'})
    const box=el('div',{class:'umSub',role:'group','aria-label':kind==='server'?'Server groups':'Channel group',hidden:true})
    let loaded=false, loading=false
    async function load(){
      if(loading) return
      loading=true
      box.replaceChildren(el('p',{class:'umNote',text:'Loading groups…'}))
      const r=await request({op:'groupChoices',client:p.id,ref:p.ref})
      loading=false
      if(!head.isConnected) return
      if(r.error){ box.replaceChildren(el('p',{class:'umNote',text:r.error})); return }
      loaded=true
      const d=r.value, list=kind==='server'?d.server:d.channel
      if(!list.length){ box.replaceChildren(el('p',{class:'umNote',text:'No groups are listed.'})); return }
      box.replaceChildren(...list.map(g=>{
        const on=kind==='server'?g.member:g.current
        const b=el('button',{type:'button',role:kind==='server'?'menuitemcheckbox':'menuitemradio',tabindex:'-1',class:'umCheck','aria-checked':String(on)},
          el('bdi',{text:g.name}),el('span',{class:'umBox','aria-hidden':'true'}))
        b.onclick=()=>{
          if(kind==='channel' && on) return
          const act=()=>{ closeMenu(true); void quickGroup(p,kind,g,!on,d) }
          // Your own admin group: you may not be able to get it back.
          if(kind==='server' && on && d.self && /admin/i.test(g.name)) { closeMenu(true); confirmSelfRemoval(p,g,()=>void quickGroup(p,kind,g,false,d)) }
          else act()
        }
        return b
      }))
    }
    // Inside a flyout the panel grows or shrinks: keep it inside the window.
    const refit=()=>{ const panel=head.closest('.av-sub'); if(panel?.isConnected) place(panel) }
    head.onclick=()=>{
      const open=box.hidden
      box.hidden=!open; head.setAttribute('aria-expanded',String(open))
      if(open && !loaded) void load().then(refit)
      refit()
      if(open) box.querySelector('button')?.focus()
    }
    head.onkeydown=e=>{
      if(e.key==='ArrowRight' && box.hidden){ e.preventDefault(); e.stopPropagation(); head.click() }
      else if(e.key==='ArrowLeft' && !box.hidden){ e.preventDefault(); e.stopPropagation(); head.click(); head.focus() }
    }
    return [head,box]
  }
  async function quickGroup(p,kind,g,on,d){
    const r=kind==='server'
      ? await request({op:'setServerGroup',client:p.id,ref:p.ref,group:g.id,member:on})
      : await request({op:'setChannelGroup',client:p.id,ref:p.ref,group:g.id,channel:d.channelID})
    if(r.error) return alertBox('Group not changed',r.error)
    say(kind==='server' ? `${on?'Added':'Removed'} ${d.self?'you':p.name} ${on?'to':'from'} ${g.name}.` : `${d.self?'Your':p.name+'’s'} channel group: ${g.name}.`)
  }
  function confirmSelfRemoval(p,g,run){
    open({title:`Remove yourself from ${g.name}?`,lead:'You may lose the rights you need to add it back. Another admin or a privilege key can restore it.',
      submit:`Remove me from ${g.name}`,tone:'danger',target:{person:p},
      run:async()=>{ await run(); return {} }})
  }
  function alertBox(title,text){ notice(title,[el('p',{text})]) }

  // ---- User menu: header, volume, Mute for me, then actions
  const livePerson=p=>state?.people.find(x=>x.id===p.id && x.ref===p.ref)
  const streamLabel=(s,many)=>({Leave:'Stop Watching',Cancel:'Cancel Watch Request'}[s.action] ?? 'Watch Stream')+(many?` · ${s.name}`:'')
  // Volume (0-200 %, kept per UID, live while dragging) and Mute for me for
  // one person: the user menu's controls, also offered to menu sections as
  // built-ins. `first` gets the ids (a second copy, e.g. in a submenu, none).
  function volumeControls(p,{first=true,muteIcon=null}={}){
    const slider=el('input',{type:'range',min:'0',max:'200',step:'1',class:'umSlider'})
    if(first) slider.id='umVolume'
    slider.setAttribute('aria-label',`User volume for ${p.name}`)
    const readout=el('output',{class:'umPercent'})
    if(first) readout.setAttribute('for','umVolume')
    const reset=el('button',{type:'button',class:'umReset',tabindex:'-1',title:'Reset to 100%','aria-label':'Reset volume to 100%',text:'Reset'})
    const mute=muteIcon
      ? el('button',{type:'button',role:'menuitemcheckbox',tabindex:'-1',class:'umCheck av-item'},icon(muteIcon),el('span',{class:'lbl',text:'Mute for me'}),el('span',{class:'umBox','aria-hidden':'true'}))
      : el('button',{type:'button',role:'menuitemcheckbox',tabindex:'-1',class:'umCheck'},el('span',{text:'Mute for me'}),el('span',{class:'umBox','aria-hidden':'true'}))
    const note=el('p',{class:'umNote',role:'status'})
    const group=el('div',{class:'umVolume',role:'group','aria-label':'User volume'},
      el('div',{class:'umVolumeHead'},el('span',{class:'umLabel',text:'User Volume'}),readout,reset),slider)
    const setGain=(gain,from)=>{ if(p.uid) userAudio.set(p.uid,gain,{from}) }
    function tell(text){ if(note.isConnected){ note.textContent=text } else say(text) }
    const raised=()=>void serverUnmute(p).then(error=>{ if(error) tell(error) })
    // The volume when this drag or key adjustment began: what Unmute returns to.
    let start=null
    slider.onpointerdown=slider.onfocus=()=>{ start=p.uid ? userAudio.gain(p.uid) : null }
    slider.oninput=()=>setGain(Number(slider.value)/100,start)
    slider.onchange=raised
    slider.ondblclick=()=>{setGain(1);raised()}
    reset.onclick=()=>{setGain(1);raised();slider.focus()}
    mute.onclick=async()=>{
      const muting=!userAudio.muted(p.uid)
      setGain(muting?0:userAudio.restoreGain(p.uid))
      if(!muting && !livePerson(p)?.localMuted) return
      const r=await request({op:'localMute',client:p.id,ref:p.ref,muted:muting})
      // The volume is 0 either way; the server mute only saves bandwidth.
      if(r.error) tell(muting?`Muted on this device only. ${r.error}`:r.error)
    }
    function refresh(){
      const gain=p.uid ? userAudio.gain(p.uid) : 1, pct=Math.round(gain*100)
      if(Number(slider.value)!==pct) slider.value=String(pct)
      slider.setAttribute('aria-valuetext',`${pct}%`)
      slider.style.setProperty('--fill',`${pct/2}%`)
      readout.textContent=`${pct}%`
      reset.hidden=pct===100
      mute.setAttribute('aria-checked',String(gain===0))
    }
    if(!p.uid){ slider.disabled=mute.disabled=true; note.textContent='Volume unavailable: no TeamSpeak identity reported.' }
    refresh()
    return {group,mute,note,refresh,tell}
  }
  function sectionsFor(t){
    const out=[]
    for(const fn of sections){
      try { const s=fn(t.person,{self:!!t.self,row:t.row}); if(s && typeof s==='object') out.push(s) }
      catch(err){ console.error('Menu section failed',err) }
    }
    return out
  }
  function userMenu(menu,t,extra=[]){
    const p=t.person, add=item=>addItem(menu,item,t)
    const pills=el('span',{class:'umPills'})
    const headAvatar=user.avatar?.(p.name,livePerson(p) ?? p) ?? avatar(p.name,'umAvatar')
    headAvatar.classList.add('umAvatar')
    // Your local nickname for them (if any), with their real one under it.
    const headName=el('bdi',{class:'umName'}), headReal=el('bdi',{class:'umReal'})
    // A section may bring its own header (e.g. an AI agent's read-only one).
    const ownHead=extra.find(s=>s.head instanceof Node)?.head
    menu.append(ownHead ?? el('div',{class:'umHead'},headAvatar,el('div',{class:'umWho'},headName,headReal,pills)),sep())
    const vol=volumeControls(p)
    menu.append(vol.group,vol.mute,vol.note)
    // Section rows that belong with the person's audio (after Mute for me).
    for(const s of extra) for(const item of s.afterMute ?? []){ const n=menuRow(item,t); if(n) menu.append(n) }
    menu.append(sep())
    add(['Send Message',()=>user.openDM?.(p)])
    const streams=user.streams?.(p.id) ?? []
    for(const s of streams) add([streamLabel(s,streams.length>1),s.run])
    const whisper=user.whisper?.()
    const whisperItem=whisper && el('button',{type:'button',role:'menuitemcheckbox',tabindex:'-1',class:'umCheck'},el('span',{class:'umWhisperText'}),el('span',{class:'umBox','aria-hidden':'true'}))
    if(whisperItem){ whisperItem.onclick=()=>{whisper.toggle(p);refresh()}; menu.append(whisperItem) }
    add(['Poke…',()=>poke(p)])
    add(['User Info…',()=>userInfo(p)])
    // They asked to speak (hand badge): answering is one click, not a trip
    // into Moderate. The server decides whether you may grant it.
    const asking=livePerson(p)
    if(asking?.talkRequest && !asking.isTalker) add(['Give talk power',()=>void setTalker(p,true)])
    menu.append(sep())
    // Rarer per-person actions: a message for later, local alias and note
    // (also in User Info), copies, and Report (for everyone).
    add(flyout('More actions',`More actions for ${p.name}`,p.name,()=>[
      user.offline && flyRow('Send offline message…',()=>user.offline(p)),
      validUid(p.uid) && flyRow('Edit Alias & Note…',()=>userInfo(p,{edit:true})),null,
      // Always the real server nickname, never a local alias.
      flyRow('Copy Nickname',()=>copied(p.name,'nickname')),
      p.uid && flyRow('Copy TS6 UID',()=>copied(p.uid,'TS6 UID')),null,
      flyRow('Report to server admins…',()=>openReport(p)),
    ]))
    // Moderation: where they are, talk power, groups (expanding in place,
    // no third flyout), kick and ban. The server decides each one.
    add(flyout('Moderate',`Moderate ${p.name}`,p.name,()=>{
      const here=livePerson(p)
      // Talk power only means something where the channel needs it (beta15
      // refuses Give with 1538 where Needed talk power is 0); Revoke stays.
      const needs=Number(state?.channels.find(c=>c.id===here?.channel)?.neededTalkPower) > 0
      return [
        here && here.channel!==state?.channel && flyRow('Move to my channel',()=>void moveHere(p)),
        flyRow('Move to channel…',()=>move(p)),
        here?.isTalker ? flyRow('Revoke talk power',()=>void setTalker(p,false)) : needs && flyRow('Give talk power',()=>void setTalker(p,true)),null,
        ...priorityRows(here),null,
        ...groupNodes(p,'server').map(node=>({node})),
        ...groupNodes(p,'channel').map(node=>({node})),
        flyRow('Manage Groups…',()=>manageGroups(p)),null,
        flyRow('Kick from channel…',()=>kick(p,'channel'),'danger'),
        flyRow('Kick from server…',()=>kick(p,'server'),'danger'),
        flyRow('Ban…',()=>ban(p),'danger'),
      ]
    }))
    function refresh(){
      const live=livePerson(p) ?? {}, gain=p.uid ? userAudio.gain(p.uid) : 1
      const shown=userNotes.displayName(p)
      headName.textContent=shown; headName.title=userNotes.title(p)
      headReal.textContent=shown!==p.name?`Server nickname: ${p.name}`:''
      headReal.hidden=shown===p.name
      menu.setAttribute('aria-label',`Actions for ${shown}`)
      vol.refresh()
      for(const s of extra) s.update?.()
      if(whisperItem){
        const on=whisper.has(p)
        whisperItem.setAttribute('aria-checked',String(on))
        whisperItem.querySelector('.umWhisperText').textContent=on?'Remove from Whisper List':'Add to Whisper List'
      }
      const list=[]
      if((user.streams?.(p.id) ?? []).length) list.push(['Live','live'])
      if(live.deaf) list.push(['Deafened','deaf']); else if(live.muted) list.push(['Muted','muted'])
      if(live.isAway) list.push(['Away','away'])
      if(gain===0) list.push(['Muted for you','local'])
      if(!list.length) list.push(['Online','online'])
      pills.replaceChildren(...list.map(([text,cls])=>el('span',{class:'umPill '+cls,text})))
    }
    refresh()
    menu.refresh=refresh
    menu.sections=extra
  }
  // ---- A section that is the whole menu (an AI agent you own, the Local
  // Assistant): its header and rows; built-ins bring this person's volume,
  // Mute for me, Send Message and User Info.
  function sectionMenu(menu,t,section){
    const p=t.person, vols=new Map()
    menu.section=section
    menu.backLabel=section.backLabel
    if(section.className) menu.classList.add(...section.className.split(/\s+/).filter(Boolean))
    if(section.label) menu.setAttribute('aria-label',section.label)
    const builtin=spec=>{
      if(!p) return null
      if(spec.builtin==='volume' || spec.builtin==='mute'){
        const key=spec.set ?? 'main'
        if(!vols.has(key)) vols.set(key,volumeControls(p,{first:!vols.size,muteIcon:'volume-x'}))
        const c=vols.get(key), cls=(spec.className ?? '').split(/\s+/).filter(Boolean)
        if(spec.builtin==='volume'){ c.group.classList.add(...cls); return c.group }
        c.mute.classList.add(...cls); c.note.classList.add(...cls)
        const frag=document.createDocumentFragment(); frag.append(c.mute,c.note); return frag
      }
      if(spec.builtin==='sendMessage') return menuRow({label:'Send message',icon:'message-square',className:spec.className,run:()=>user.openDM?.(p)},t)
      if(spec.builtin==='userInfo') return menuRow({label:'User info…',icon:'info',className:spec.className,run:()=>userInfo(p)},t)
      return null
    }
    menu.builtin=builtin
    if(section.head instanceof Node) menu.append(section.head)
    for(const item of section.items ?? []) { const n=menuRow(item,t); if(n) menu.append(n) }
    menu.refresh=()=>{ for(const c of vols.values()) c.refresh(); section.update?.() }
    section.update?.()
  }
  // One row from a section Item (see registerMenuSection above).
  function menuRow(spec,t){
    if(spec===null || spec===undefined || spec===false) return el('div',{role:'separator'})
    if(spec.separator) return el('div',{role:'separator',class:spec.className ?? ''})
    if(spec.node instanceof Node) return spec.node
    if(spec.builtin) return (menu?.builtin ?? (()=>null))(spec)
    const opt=spec.kind==='opt'
    const role=spec.role ?? (opt?'menuitemradio':'menuitem')
    const b=el('button',{type:'button',role,tabindex:'-1',class:[opt?'av-opt':'av-item',spec.submenu?'has-sub':'',spec.primary?'is-primary':'',spec.className ?? ''].filter(Boolean).join(' ')})
    if(spec.id) b.id=spec.id
    if(spec.title) b.title=spec.title
    if(role!=='menuitem') b.setAttribute('aria-checked',String(!!spec.checked))
    if(spec.disabled) b.setAttribute('aria-disabled','true')
    if(opt){
      const text=el('span',{class:'av-opt-t'},el('b',{text:spec.label}))
      if(spec.sub) text.append(el('small',{class:spec.subClass ?? ''},spec.subIcon?icon(spec.subIcon):null,spec.sub))
      b.append(el('span',{class:'av-mark'+(spec.box?' is-box':''),'aria-hidden':'true'},icon('check')),text)
      if(spec.end) b.append(el('span',{class:'av-opt-end',text:spec.end}))
    }else{
      b.append(spec.icon?icon(spec.icon):el('span',{'aria-hidden':'true'}))
      // The sub-line is kept even when empty: sections fill it in update().
      if(spec.primary) b.append(el('span',{},el('b',{text:spec.label}),spec.sub!==undefined?el('small',{text:spec.sub}):null))
      else b.append(el('span',{class:'lbl',text:spec.label}))
      if(spec.value!==undefined || spec.submenu) b.append(el('span',{class:'av-val',text:spec.value ?? ''}))
      if(spec.submenu){
        b.setAttribute('aria-haspopup','menu'); b.setAttribute('aria-expanded','false')
        b.append(el('span',{class:'av-chev','aria-hidden':'true'},icon('chevron-right')))
      }
      if(spec.box) b.append(el('span',{class:'umBox','aria-hidden':'true'}))
    }
    b.spec=spec
    b.onclick=e=>activate(b,e.detail===0)
    return b
  }
  function activate(b,keyboard){
    const spec=b.spec
    if(!spec || b.getAttribute('aria-disabled')==='true') return
    if(spec.submenu) return openSub(b,{focus:keyboard,toggle:!keyboard})
    if(spec.keep){
      let checked
      if(b.getAttribute('role')==='menuitemcheckbox'){ checked=b.getAttribute('aria-checked')!=='true'; b.setAttribute('aria-checked',String(checked)) }
      spec.run?.(checked)
      return
    }
    origin=menu?.target ?? null
    closeMenu(true)
    spec.run?.()
  }
  // ---- Your own menu: who the server sees, voice, groups, Become admin,
  // Disconnect. Group changes on yourself go to the server like anyone's;
  // removing your own admin group asks first.
  function selfMenu(menu,t){
    const p=t.person, add=item=>addItem(menu,item,t), role=myRole()
    const headAvatar=user.avatar?.(p.name,livePerson(p) ?? p) ?? avatar(p.name,'umAvatar')
    headAvatar.classList.add('umAvatar')
    const pill=el('span',{class:'umPill '+(role?.admin?'online':'local'),text:role?`You: ${role.text}`:'You'})
    menu.append(el('div',{class:'umHead'},headAvatar,el('div',{class:'umWho'},el('bdi',{class:'umName',text:p.name}),el('span',{class:'umPills'},pill))),sep())
    menu.setAttribute('aria-label',`Your actions, ${p.name}`)
    if(role && !role.admin && user.becomeAdmin) add(['Become admin…',()=>user.becomeAdmin(t.row)])
    user.nickname && add(['Change nickname…',()=>user.nickname()])
    user.profile && add(['Your profile',()=>user.profile()])
    menu.append(sep())
    if(inVoice()){
      user.mute && add([user.muted?.()?'Unmute microphone':'Mute microphone',()=>user.mute()])
      user.deafen && add([user.deaf?.()?'Undeafen':'Deafen',()=>user.deafen()])
      user.leaveVoice && add(['Leave voice',()=>user.leaveVoice()])
    }else user.joinVoice && add(['Join voice here',()=>user.joinVoice(null)])
    menu.append(sep())
    groupBranch(menu,p,'server')
    groupBranch(menu,p,'channel')
    add(['User Info…',()=>userInfo(p)])
    if(p.uid) add(['Copy TS6 UID',()=>copied(p.uid,'TS6 UID')])
    user.identity && add(['Identity & Security…',()=>user.identity(t.row)])
    menu.append(sep())
    user.disconnect && add(['Disconnect',()=>user.disconnect(),'danger'])
  }
  async function moveHere(p){
    const r=await request({op:'moveHere',client:p.id,ref:p.ref})
    if(r.error) alertBox(`Could not move ${p.name}`,r.error)
    else say(`Moved ${r.value.name} to ${r.value.channel}.`)
  }
  // The roster shows effective priority, not its source. Only check grants
  // we made this session. For an existing flag let the admin choose explicitly
  // rather than guessing which permission to remove (it may be inherited).
  const granted=new Set()
  function priorityRows(p){
    if(!p || !state.rights?.admin) return []
    const room=state.channels.find(c=>c.id===p.channel)
    const key=c=>`${p.uid || p.ref}:${c?.id ?? 'server'}`
    const unknown=p.isPrioritySpeaker && !granted.has(key(room)) && !granted.has(key())
    function row(c){
      const scope=c?'channel':'server', where=c?`in ${c.name}`:'everywhere'
      const label=`Priority speaker ${where}`, checked=granted.has(key(c))
      const sub=`Others get quieter when ${p.name} talks. Doesn’t let anyone talk who couldn’t before.`
      async function change(on){
        if(!livePerson(p) || c && (!channelLive(c) || livePerson(p).channel!==c.id)) return alertBox('Priority not changed','The person or room changed. Open the menu again.')
        const r=await request({op:'priority',client:p.id,ref:p.ref,on,scope,...(c?{channel:c.id}:{})})
        if(!livePerson(p)) return
        if(r.error) return notice('Priority not changed',[denialFrom(r,{server:state.server})])
        if(on) granted.add(key(c)); else granted.delete(key(c))
        say(`${r.value.name}: priority grant ${on?'set':'removed'} ${where}.`)
      }
      if(unknown) return {primary:true,label:label+'…',sub,title:label,run:()=>{
        const choice=el('select',{},el('option',{value:'on',text:'Grant priority'}),el('option',{value:'off',text:'Remove the individual grant'}))
        open({title:label,lead:`${p.name} has priority now. The server doesn’t say where it comes from. Group priority may still apply.`,
          fields:[field('Individual grant',choice)],target:{person:p},submit:'Apply',run:()=>change(choice.value==='on')})
      }}
      return {kind:'opt',box:true,role:'menuitemcheckbox',className:'umPriority',label,title:label,checked,sub,run:()=>void change(!checked)}
    }
    return [room && row(room),row()]
  }
  async function setTalker(p,talker){
    const r=await request({op:'setTalker',client:p.id,ref:p.ref,talker})
    if(r.error) alertBox('Talk power not changed',/\b1538\b/.test(r.error)?'Only in channels that need talk power.':r.error)
    else say(talker?`${r.value.name} can talk in ${r.value.channel||'their channel'} now, until they leave it.`:`${r.value.name}’s talk power override was removed.`)
  }
  // ---- Channel quick settings
  // Server-wide pins live in the default channel's Files (pins.mjs), so a new
  // default changes which pins everyone sees: say so with both names first.
  async function makeDefault(c){
    const oldCh=state?.channels.find(x=>x.isDefault), old=oldCh?.name
    // How many server pins each room's file holds (null: couldn't read it).
    const count=async cid=>{ const r=await api.pins?.('read',{scope:{kind:'server',cid:String(cid)}}).catch(()=>null); return r && !r.error ? r.pins.length : null }
    const [had,has]=oldCh ? await Promise.all([count(oldCh.id),count(c.id)]) : [null,null]
    const n=k=>`${k} server ${k===1?'pin':'pins'}`
    const facts=had===null || has===null ? `The server pins people see will come from ${c.name}’s files instead of ${old}’s.`
      : had && !has ? `${old} has ${n(had)}. ${c.name} has none. After this change everyone sees ${c.name}’s list, which is empty.`
      : `${old} has ${had?n(had):'no server pins'}. ${c.name} has ${has?n(has):'none'}. After this change everyone sees ${c.name}’s list.`
    const copy=el('input',{type:'checkbox',id:'modCopyPins'})
    open({title:`Make ${c.name} the default channel?`,
      lead:old?`New people will join ${c.name} instead of ${old}.`:`New people will join ${c.name}.`,
      submit:'Make default',target:{channel:c},
      fields:[old && el('p',{class:'modPinsNote',text:`Server-wide pins are stored in the default channel’s files. ${facts}`}),
        had>0 && !has && el('label',{class:'modCheck'},copy,el('span',{text:`Copy the ${n(had)} to ${c.name}. Anyone who can open ${c.name}’s files can see them.`}))].filter(Boolean),
      run:async()=>{
        const r=await request({op:'makeDefault',channel:c.id,name:c.name})
        if(r.error) return r
        if(!copy.checked) return {done:`${r.value.name} is now the default channel.`}
        const p=await api.pins('copy-server',{scope:{kind:'server'},from:String(oldCh.id),to:String(c.id)}).catch(()=>({error:'Server pins unavailable.'}))
        return {done:p.error?`${r.value.name} is now the default channel. Server pins weren’t copied: ${p.error}`:`${r.value.name} is now the default channel. Copied ${n(p.copied)}.`}
      }})
  }
  async function talkPower(c){
    const live=await request({op:'inspect',channel:c.id})
    const value=el('input',{id:'modTalkPower',type:'number',min:'0',max:'1000000',step:'1',required:true,value:String(live.value?.neededTalkPower ?? 0)})
    open({title:`Needed talk power · ${c.name}`,lead:'People need at least this talk power to speak here. 0 lets everyone talk.',submit:'Save',target:{channel:c},
      fields:[field('Needed talk power',value)],
      run:async()=>{
        const r=await request({op:'neededTalkPower',channel:c.id,name:c.name,value:Number(value.value)})
        return r.error?r:{done:`${r.value.name}: needed talk power ${r.value.value}.`}
      }})
  }
  async function maxClients(c){
    const live=await request({op:'inspect',channel:c.id})
    const unlimited=el('input',{type:'checkbox',id:'modUnlimited',checked:live.value?.maxUnlimited ?? true})
    const value=el('input',{id:'modMaxClients',type:'number',min:'0',max:'10000',step:'1',value:String(live.value?.maxUnlimited===false ? live.value.maxClients : 10)})
    const sync=()=>{ value.disabled=unlimited.checked }
    unlimited.onchange=sync; sync()
    open({title:`Max clients · ${c.name}`,lead:'How many people may be in this channel at once.',submit:'Save',target:{channel:c},
      fields:[el('label',{class:'modCheck'},unlimited,el('span',{text:'Unlimited'})),field('Max clients',value)],
      run:async()=>{
        const n=unlimited.checked?-1:Number(value.value)
        const r=await request({op:'maxClients',channel:c.id,name:c.name,value:n})
        return r.error?r:{done:`${r.value.name}: ${n===-1?'no limit':`up to ${n}`}.`}
      }})
  }
  function moveAll(c){
    const here=state.channels.find(x=>x.id===state.channel)
    const count=state.people.filter(p=>p.channel===state.channel && p.id!==state.self).length
    open({title:`Move everyone to ${c.name}?`,lead:`${count} ${count===1?'person':'people'} in ${here?.name ?? 'your channel'} move to ${c.name}. You stay where you are.`,
      submit:'Move everyone',target:{channel:c},
      run:async()=>{
        const r=await request({op:'moveAll',channel:c.id,name:c.name})
        if(r.error) return r
        const {moved,failed,stopped}=r.value
        if(!moved.length && failed.length) return {error:failed[0].error}
        return {done:`Moved ${moved.length} to ${r.value.name}.`+(failed.length?` ${failed.length} not moved${stopped?' (the server refused)':''}.`:'')}
      }})
  }
  // A server-side mute (Mute for me) ends once the volume is raised above 0
  // again, from the menu or the member list. Answers the refusal, if any.
  async function serverUnmute(p){
    if(!livePerson(p)?.localMuted || userAudio.muted(p.uid)) return null
    const r=await request({op:'localMute',client:p.id,ref:p.ref,muted:false})
    return r.error ?? null
  }
  async function serverMute(p,muted){
    if(!muted && !livePerson(p)?.localMuted) return null
    const r=await request({op:'localMute',client:p.id,ref:p.ref,muted:!!muted})
    return r.error ?? null
  }
  const sep=()=>el('div',{role:'separator'})
  async function copied(value,what){
    say(await copyText(value)?`Copied ${what}.`:`Could not copy the ${what}.`)
  }
  function addItem(menu,item,t){
    if(!item){menu.append(sep());return}
    // A section Item (a flyout row): the shared row builder and submenu engine.
    if(!Array.isArray(item)){ const n=menuRow(item,t); if(n) menu.append(n); return }
    const [text,run,tone,sub,ic]=item
    // Optional second line and leading icon (Leave voice, Disconnect).
    const b=sub
      ? el('button',{role:'menuitem',tabindex:'-1',type:'button',class:((tone||'')+' is-two').trim(),'aria-label':`${text}. ${sub}`},ic?icon(ic):null,el('span',{},el('b',{text}),el('small',{text:sub})))
      : el('button',{role:'menuitem',tabindex:'-1',type:'button',text,class:tone||''})
    // Back on the row first, so a dialog returns focus there when it closes.
    b.onclick=()=>{origin=t;closeMenu(true);run()}
    menu.append(b)
  }
  userAudio.watch(uid=>{ if(menu?.target.person?.uid===uid) menu.refresh?.() })
  userNotes.subscribe(uid=>{
    if(menu?.target.person?.uid===uid) menu.refresh?.()
    if(shownUser?.person.uid===uid) shownUser.head?.()
  })
  const validUid=userNotes.validUid

  // ---- Menu
  // Roster updates can re-render the row that opened a menu or dialog; return
  // focus to the same channel or person rather than dropping it on the page.
  let origin=null
  function rowFor(t){
    if(t?.person) return $('participant'+t.person.id) ?? $('member'+t.person.id) ?? $('tile'+t.person.id)
    if(t?.channel) return [...document.querySelectorAll('#channels .channelGroup > button.item')].find(r=>r.parentElement.dataset.channel===t.channel.id)
    if(t?.server) return null
  }
  function refocus(){
    const a=document.activeElement
    if((!a || a===document.body) && main.dataset.live && !document.querySelector('dialog[open]')) rowFor(origin)?.focus()
  }
  // The open menu and its open submenus, root first (panels[0]===menu).
  let panels=[], hoverTimer=0
  function closeMenu(restore=false){
    if(!menu) return
    const t=menu.target, closing=menu
    clearTimeout(hoverTimer)
    for(const p of panels.slice(1)) p.remove()
    panels=[]
    menu.remove();menu=null
    for(const s of [closing.section,...(closing.sections ?? [])]) try { s?.close?.() } catch { /* a section's own cleanup */ }
    if(restore) (invoker?.isConnected ? invoker : rowFor(t))?.focus()
    invoker=null
  }
  // Rows keyboard focus can reach in one panel, in order: the volume slider
  // and its Reset, then the items. Rows hidden by CSS (.av-wide-only /
  // .av-short-only) have no client rects and are skipped.
  const focusables=panel=>[...panel.querySelectorAll('.umSlider,.umReset,.av-back,[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio]')]
    .filter(n=>!n.disabled && n.closest('[role=menu]')===panel && !n.closest('[hidden]') && n.getClientRects().length>0)
  function panelKeys(e){
    const panel=e.currentTarget, depth=panels.indexOf(panel)
    if(depth<0) return
    const cur=document.activeElement, list=focusables(panel), i=list.indexOf(cur)
    const range=cur?.type==='range'
    let next
    if(e.key==='ArrowDown') next=list[(i+1)%list.length]
    else if(e.key==='ArrowUp') next=list[(i-1+list.length)%list.length]
    else if(e.key==='Home' && !range) next=list[0]
    else if(e.key==='End' && !range) next=list.at(-1)
    else if(['ArrowRight','Enter',' '].includes(e.key) && cur?.spec?.submenu && panel.contains(cur)){
      e.preventDefault();e.stopPropagation()
      if(cur.getAttribute('aria-disabled')!=='true') openSub(cur,{focus:true})
      return
    }
    else if(e.key==='ArrowLeft' && depth>0 && !range){e.preventDefault();e.stopPropagation();return back(depth)}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();return depth>0?back(depth):closeMenu(true)}
    else if(e.key==='Tab'){e.preventDefault();return closeMenu(true)}
    else return
    e.preventDefault();e.stopPropagation();next?.focus()
  }
  // Pointer: a submenu row opens after 150 ms; with a submenu open, another
  // row waits 300 ms (time to travel to the submenu), and entering the open
  // submenu cancels the switch.
  function wire(panel){
    panel.addEventListener('keydown',panelKeys)
    panel.addEventListener('pointerover',e=>{
      const row=e.target.closest?.('[role^=menuitem]')
      if(!row || row.closest('[role=menu]')!==panel) return
      hover(panel,row)
    })
    panel.addEventListener('pointerenter',()=>{ if(panels.indexOf(panel)>0) clearTimeout(hoverTimer) })
  }
  function hover(panel,row){
    const depth=panels.indexOf(panel), child=panels[depth+1]
    clearTimeout(hoverTimer)
    if(depth<0 || child?.opener===row) return
    const sub=!!row.spec?.submenu && row.getAttribute('aria-disabled')!=='true'
    if(!child && !sub) return
    hoverTimer=setTimeout(()=>{
      if(!panel.isConnected || panels.indexOf(panel)!==depth) return
      if(sub) openSub(row); else closeFrom(depth+1)
    },child?300:150)
  }
  function closeFrom(depth){
    for(const p of panels.splice(depth)){
      p.opener?.setAttribute('aria-expanded','false')
      p.opener?.closest('[role=menu]')?.classList.remove('is-covered')
      p.remove()
    }
  }
  // ArrowLeft / Escape / the back row in a submenu: close it, focus its row.
  function back(depth){
    const row=panels[depth]?.opener
    closeFrom(depth)
    row?.focus()
  }
  function openSub(row,{focus=false,toggle=false}={}){
    const parent=row.closest('[role=menu]'), depth=panels.indexOf(parent)
    if(depth<0 || !row.spec?.submenu) return
    clearTimeout(hoverTimer)
    const open=panels[depth+1]
    if(open?.opener===row){
      if(toggle && !focus) return back(depth+1)
      if(focus) focusables(open)[0]?.focus()
      return
    }
    closeFrom(depth+1)
    const panel=el('div',{class:'av-sub',role:'menu',tabindex:'-1'})
    panel.opener=row
    panels.push(panel)
    wire(panel)
    document.body.append(panel)
    row.setAttribute('aria-expanded','true')
    const ctx={panel,close:()=>closeMenu(true),rebuild:spec=>{ if(panel.isConnected) fill(spec,true) }}
    function fill(spec,again){
      const list=again?focusables(panel):[], at=list.indexOf(document.activeElement)
      panel.className='av-sub'+(spec?.className?' '+spec.className:'')
      panel.setAttribute('aria-label',spec?.label || row.querySelector('.lbl')?.textContent || '')
      if(spec?.width) panel.style.width=`${spec.width}px`
      const backRow=el('button',{type:'button',class:'av-back',tabindex:'-1'},icon('chevron-left'),el('span',{text:spec?.back || panels[0]?.backLabel || 'Back'}))
      backRow.onclick=()=>back(panels.indexOf(panel))
      panel.replaceChildren(el('div',{class:'av-backwrap'},backRow,el('div',{role:'separator'})),
        ...(spec?.items ?? []).map(item=>menuRow(item,menu?.target)).filter(Boolean))
      place(panel)
      if(at>=0) (focusables(panel)[at] ?? focusables(panel)[0])?.focus()
    }
    let spec
    try { spec=row.spec.submenu(ctx) } catch(err){ console.error('Submenu failed',err); spec={items:[]} }
    fill(spec,false)
    if(focus || panel.classList.contains('is-drill')) focusables(panel)[0]?.focus()
  }
  // Beside the menu (2 px overlap, top at the row - 6), flipped left at the
  // window edge, or drilled in over the menu when neither side fits; always
  // inside the window, and a submenu taller than the window scrolls.
  function place(panel){
    const row=panel.opener, parent=row?.closest('[role=menu]')
    if(!parent) return
    panel.classList.remove('is-drill'); parent.classList.remove('is-covered')
    panel.style.left='0px'; panel.style.top='0px'
    const W=innerWidth, H=innerHeight, m=parent.getBoundingClientRect(), r=row.getBoundingClientRect(), w=panel.getBoundingClientRect().width
    let left=m.right-2, drill=false
    if(left+w>W-4){ left=m.left-w+2; if(left<4) drill=true }
    if(drill){ panel.classList.add('is-drill'); parent.classList.add('is-covered'); left=Math.max(4,Math.min(m.left,W-w-4)) }
    const h=panel.getBoundingClientRect().height
    let top=drill?m.top:r.top-6
    if(top+h>H-4) top=H-4-h
    if(top<4) top=4
    panel.style.left=`${Math.round(left)}px`; panel.style.top=`${Math.round(top)}px`
  }
  function openMenu(t,x,y){
    closeMenu()
    const label=t.channel?t.channel.name:t.person?t.person.name:t.custom?t.custom.label:state.server
    menu=el('div',{id:'modMenu',role:'menu','aria-label':`Actions for ${label}`})
    menu.target=t
    menu.backLabel=t.person?.name ?? label
    invoker=t.row
    if(t.custom){ menu.classList.add('userMenu'); sectionMenu(menu,t,t.custom) }
    else if(t.self){ menu.classList.add('userMenu'); selfMenu(menu,t) }
    else if(t.person){
      menu.classList.add('userMenu')
      const found=sectionsFor(t), whole=found.find(s=>s.replace)
      if(whole) sectionMenu(menu,t,whole); else userMenu(menu,t,found)
    }
    else for(const item of items(t)) addItem(menu,item,t)
    document.body.append(menu)
    panels=[menu]
    wire(menu)
    // Inside the window at any size; a menu taller than the window scrolls.
    const r=menu.getBoundingClientRect()
    menu.style.left=Math.max(4,Math.min(x,innerWidth-r.width-4))+'px'
    menu.style.top=Math.max(4,Math.min(y,innerHeight-r.height-4))+'px'
    focusables(menu).find(n=>n.matches('[role^=menuitem]'))?.focus({preventScroll:true})
  }
  // From elsewhere: a person's menu (registered sections apply), or a menu
  // that is only a section (no TeamSpeak client behind it).
  function openPerson(id,{x,y,anchor}={}){
    if(!main.dataset.live || !state) return false
    const p=state.people.find(q=>q.id===id)
    if(!p) return false
    const t={person:{id:p.id,ref:p.ref,name:p.name,channel:p.channel,uid:p.uid ?? ''},self:p.id===state.self}
    t.row=anchor ?? rowFor(t)
    const r=t.row?.getBoundingClientRect?.()
    openMenu(t,x ?? (r?r.left+12:8),y ?? (r?r.bottom+2:8))
    return true
  }
  function openCustom(spec,{x,y,anchor}={}){
    if(!spec || typeof spec!=='object') return false
    const r=anchor?.getBoundingClientRect?.()
    openMenu({custom:spec,row:anchor ?? null},x ?? (r?r.left+12:8),y ?? (r?r.bottom+2:8))
    return true
  }
  document.addEventListener('contextmenu',e=>{
    if(!main.dataset.live || document.querySelector('dialog[open]')) return
    const t=targetOf(e.target)
    if(!t) return
    e.preventDefault();e.stopPropagation()
    const r=t.row.getBoundingClientRect()
    const pointer=e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom
    openMenu(t,pointer?e.clientX:r.left+12,pointer?e.clientY:r.bottom+2)
  },true)
  // The server-name menu from a plain click or Enter (same items as its
  // right-click): Invite people, Create channel, Server tools, Become admin,
  // Leave voice (in voice), and Disconnect last.
  function serverMenu(anchor){
    if(!main.dataset.live || !state || !anchor) return
    if(menu?.target.server){ closeMenu(true); return }
    const r=anchor.getBoundingClientRect()
    openMenu({server:true,row:anchor},r.left+8,r.bottom+2)
  }
  document.addEventListener('pointerdown',e=>{if(menu && !panels.some(p=>p.contains(e.target)) && !(menu.target.server && menu.target.row?.contains(e.target))) closeMenu()},true)
  addEventListener('blur',()=>closeMenu())
  addEventListener('resize',()=>closeMenu())

  // ---- Action dialog
  const dialog=el('dialog',{id:'modDialog','aria-labelledby':'modTitle','aria-describedby':'modLead'})
  dialog.onclose=()=>{turn++;active=null;dialog.replaceChildren();refocus()}
  function open({title,lead,fields=[],submit,tone='primary',target,run,note}){
    if(!main.dataset.live || !state) return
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
    // Optional squad settings (TS6 audit §2). Empty = not sent: no limit,
    // everyone can talk. Typed numbers go to the server as they are.
    const limit=el('input',{id:'modLimit',type:'number',inputMode:'numeric',min:'1',max:'10000',step:'1',placeholder:'No limit',autocomplete:'off'})
    const talk=el('input',{id:'modNeedTalk',type:'number',inputMode:'numeric',min:'0',max:'1000000',step:'1',placeholder:'Everyone can talk',autocomplete:'off'})
    // A temporary channel moves you in and is removed once the last person leaves.
    const moveNote=el('small',{class:'modHint',id:'modMoveNote'})
    const syncLife=()=>{ moveNote.textContent=life.value==='temporary'?'You move into a temporary channel as soon as it is made (TeamSpeak keeps it only while someone is inside). Voice stays as it is: on or off.':'' }
    life.onchange=syncLife; syncLife()
    const whole=(input,label,min,max)=>{
      const raw=input.value.trim()
      if(!raw) return undefined
      const n=Number(raw)
      check(input.validity.valid && Number.isInteger(n) && n>=min && n<=max,`Enter a ${label} from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}, or leave it empty.`)
      return n
    }
    open({title:'Create channel',lead:'The server checks your permissions for the channel type and place you choose.',submit:'Create channel',
      fields:[field('Channel name',name),field('Topic',topic),field('Description',description),field('Password',password,'Optional. Never saved by Soundstage.'),field('Inside',where),field('Lifetime',life),moveNote,
        field('People limit',limit,'Optional. The most people who can be in it at once, e.g. 4 for a squad. Empty: no limit.'),
        field('Required talk power',talk,'Optional. Only people with at least this talk power can speak; everyone else can still join and listen. Empty or 0: everyone can talk.')],
      run:async()=>{
        check(bytes(topic.value)<=255,'The topic is longer than 255 bytes.')
        check(bytes(description.value)<=8192,'The description is longer than 8,192 bytes.')
        const maxClients=whole(limit,'people limit',1,10000), neededTalkPower=whole(talk,'required talk power',0,1000000)
        const r=await request({op:'create',name:name.value,topic:topic.value,description:description.value,password:password.value,parent:where.value,lifetime:life.value,
          ...(maxClients!==undefined && {maxClients}),...(neededTalkPower!==undefined && {neededTalkPower})})
        password.value=''
        if(r.error) return r
        expectJoin={id:r.value.id,until:Date.now()+4000};joinIfArrived()
        return {done:createdText(r.value)}
      }})
  }
  // "Created Squad: limit 4, talk power 50." from the server's readback; says
  // so when the server kept something else than what was asked.
  function createdText(v){
    const kept=v.kept, asked=v.asked ?? {}, parts=[], off=[]
    if(asked.maxClients!=null){
      if(kept?.maxClients===asked.maxClients) parts.push(`limit ${asked.maxClients}`)
      else off.push(kept?.maxClients==null?'the people limit was not reported back':kept.maxClients===-1?'it has no people limit':`its limit is ${kept.maxClients}`)
    }
    if(asked.neededTalkPower!=null){
      if(kept?.neededTalkPower===asked.neededTalkPower) parts.push(`talk power ${asked.neededTalkPower}`)
      else off.push(kept?.neededTalkPower==null?'the required talk power was not reported back':`it needs talk power ${kept.neededTalkPower}`)
    }
    return `Created ${v.name}${parts.length?`: ${parts.join(', ')}`:''}.`+(off.length?` The server says ${off.join(' and ')}.`:'')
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
  // Server groups (checkboxes) and the channel group in their current channel.
  // Each change is its own request, so the server checks each one; a refusal
  // stops there and says which changes were already made.
  async function manageGroups(p){
    const target={person:p}
    open({title:`Manage groups · ${p.name}`,lead:'Loading groups…',submit:'Save changes',fields:[],target,run:async()=>({error:'Still loading.'})})
    const mine=turn, r=await request({op:'userInfo',client:p.id,ref:p.ref})
    if(mine!==turn || !dialog.open) return
    if(r.error){active.error.textContent=r.error;active.send.disabled=true;return}
    const d=r.value, have=new Set(d.serverGroups.map(g=>g.id))
    let channelGroup=d.channelGroup?.id ?? '', confirmed=''
    const boxes=d.allServerGroups.map(g=>{
      const box=el('input',{type:'checkbox',value:g.id,checked:have.has(g.id)})
      return {g,box,label:el('label',{class:'modCheck'},box,el('bdi',{text:g.name}))}
    })
    const cg=el('select',{id:'modChannelGroup'},...d.allChannelGroups.map(g=>new Option(g.name,g.id)))
    cg.value=channelGroup
    open({title:`Manage groups · ${p.name}`,lead:'Changes are sent one by one. The server checks your permission for each group.',submit:'Save changes',target,
      fields:[
        el('fieldset',{class:'modGroups'},el('legend',{text:'Server groups'}),...boxes.map(b=>b.label),
          !boxes.length && el('p',{class:'modHint',text:'No server groups are listed.'}),d.groupsError && el('p',{class:'modHint',text:`Current groups unavailable: ${d.groupsError}`})),
        field(`Channel group${d.channel.name?` in ${d.channel.name}`:''}`,cg)],
      run:async()=>{
        const changes=boxes.filter(b=>b.box.checked!==have.has(b.g.id)), moveGroup=cg.value && cg.value!==channelGroup
        check(changes.length || moveGroup,'Nothing changed.')
        // Removing your own admin group: you may not get it back. Ask once.
        const risky=p.id===state?.self && changes.filter(b=>!b.box.checked && /admin/i.test(b.g.name)).map(b=>b.g.name)
        if(risky?.length && confirmed!==risky.join('\n')){
          confirmed=risky.join('\n')
          return {error:`This removes you from ${risky.join(', ')}. You may lose the rights to add it back. Press Save changes again to confirm.`}
        }
        const done=[], fail=error=>({error:done.length?`${done.join(' ')} Then: ${error}`:error})
        for(const {g,box} of changes){
          const r=await request({op:'setServerGroup',client:p.id,ref:p.ref,group:g.id,member:box.checked})
          if(r.error) return fail(r.error)
          if(box.checked) have.add(g.id); else have.delete(g.id)
          done.push(`${box.checked?'Added to':'Removed from'} ${g.name}.`)
        }
        if(moveGroup){
          const r=await request({op:'setChannelGroup',client:p.id,ref:p.ref,group:cg.value,channel:d.channel.id})
          if(r.error) return fail(r.error)
          channelGroup=cg.value
          done.push(`Channel group: ${cg.selectedOptions[0].text}.`)
        }
        return {done:`${p.name}: ${done.join(' ')}`}
      }})
  }

  // ---- User info card: live clientinfo and groups, refreshable.
  const userDialog=el('dialog',{id:'modUser','aria-labelledby':'modUserTitle'})
  let shownUser=null
  // Closing (Close, Esc) keeps an alias or note typed but not yet saved.
  userDialog.onclose=()=>{shownUser?.flush?.();shownUser=null;userDialog.replaceChildren();refocus()}
  // Local nickname + private note for one UID: saved on blur (change), Enter
  // in the nickname, Ctrl+Enter in the note, Save, or closing the card.
  function notesEditor(p){
    const uid=p.uid, stored=()=>userNotes.get(uid) ?? {alias:'',note:''}
    const alias=el('input',{id:'unAlias',type:'text',maxLength:userNotes.ALIAS_MAX,autocomplete:'off',spellcheck:'false',placeholder:'Add a local nickname (only you see this)'})
    const note=el('textarea',{id:'unNote',rows:3,maxLength:userNotes.NOTE_MAX,placeholder:'Click to add a private note…','aria-describedby':'unNoteCount unHint'})
    const count=el('span',{class:'unCount',id:'unNoteCount'})
    const said=el('span',{class:'unStatus',id:'unStatus',role:'status'})
    const save=el('button',{type:'button',class:'unSave',id:'unSave',text:'Save'})
    const clear=el('button',{type:'button',class:'unClear',id:'unClear',text:'Clear'})
    alias.value=stored().alias; note.value=stored().note
    let timer
    function tell(text){ said.textContent=text; clearTimeout(timer); if(text) timer=setTimeout(()=>{said.textContent=''},4000) }
    function sync(){
      count.textContent=`${note.value.length}/${userNotes.NOTE_MAX}`
      count.classList.toggle('full',note.value.length>=userNotes.NOTE_MAX)
      const any=userNotes.hasCustom(uid) || !!alias.value || !!note.value
      if(!any && clear===document.activeElement) alias.focus()
      clear.hidden=!any
    }
    // Saves what the fields hold now; true when something changed.
    function commit(){
      const now=stored(), next={alias:userNotes.cleanAlias(alias.value),note:userNotes.cleanNote(note.value)}
      if(next.alias===now.alias && next.note===now.note){
        // Spaces or stripped characters only: show what is kept.
        if(alias.value!==now.alias) alias.value=now.alias
        if(note.value!==now.note) note.value=now.note
        sync(); return false
      }
      const r=userNotes.set(uid,next)
      alias.value=r?.alias ?? ''; note.value=r?.note ?? ''
      tell(r?'Saved':'Cleared'); sync()
      return true
    }
    alias.addEventListener('change',commit)
    note.addEventListener('change',commit)
    alias.addEventListener('keydown',e=>{ if(e.key==='Enter' && !e.isComposing){ e.preventDefault(); commit() } })
    note.addEventListener('keydown',e=>{ if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing){ e.preventDefault(); commit() } })
    for(const field of [alias,note]) field.addEventListener('input',()=>{ tell(''); sync() })
    save.onclick=()=>{ if(!commit()) tell(userNotes.hasCustom(uid)?'Saved':'Nothing to save') }
    clear.onclick=()=>{
      const had=userNotes.hasCustom(uid)
      alias.value=''; note.value=''
      alias.focus()
      userNotes.clear(uid)
      tell(had?'Cleared':''); sync()
    }
    sync()
    const node=el('section',{class:'unEditor','aria-label':'Local nickname and private note'},
      el('label',{class:'unLabel',for:'unAlias',text:'Local nickname'}),alias,
      el('div',{class:'unNoteHead'},el('label',{class:'unLabel',for:'unNote',text:'Private note'}),count),note,
      el('div',{class:'unActions'},el('small',{class:'unHint',id:'unHint',text:'Only on this device. Never sent to the server.'}),said,clear,save))
    // Another view changed them (or cleared them): show it unless typing here.
    function external(){
      const e=stored()
      if(document.activeElement!==alias) alias.value=e.alias
      if(document.activeElement!==note) note.value=e.note
      sync()
    }
    return {node,flush:()=>{ if(alias.isConnected) commit() },focus:()=>alias.focus(),external}
  }
  function userInfo(p,{edit=false}={}){
    if(!main.dataset.live || !state) return
    shownUser?.flush?.()
    const mine=shownUser={person:p}
    const body=el('div',{class:'modInfoBody',role:'document','aria-busy':'true'},el('p',{text:'Loading…'}))
    const close=el('button',{type:'button',text:'Close'}), again=el('button',{type:'button',text:'Refresh'})
    const status=el('p',{class:'modError',role:'alert'})
    close.onclick=()=>userDialog.close()
    // The person's TeamSpeak avatar (as in the menu header), else initials.
    const cardAvatar=user.avatar?.(p.name,livePerson(p) ?? p) ?? avatar(p.name,'umCardAvatar')
    cardAvatar.classList.add('umCardAvatar')
    // Title: your local nickname if set, with the real server nickname under it.
    const titleName=el('bdi'), real=el('p',{class:'umCardReal',id:'unServerName'})
    const notes=validUid(p.uid) ? notesEditor(p) : null
    mine.head=()=>{
      const shown=userNotes.displayName(p)
      titleName.textContent=shown; titleName.title=userNotes.title(p)
      real.hidden=shown===p.name
      real.replaceChildren('Server nickname: ',el('bdi',{text:p.name}))
      notes?.external()
    }
    mine.flush=notes?.flush
    mine.head()
    userDialog.replaceChildren(
      el('div',{class:'umCard'},cardAvatar,el('div',{class:'umCardWho'},el('h2',{id:'modUserTitle'},titleName),real,el('p',{class:'umCardSub',text:'User info · live from the server'}))),
      ...(notes?[notes.node]:[]),body,status,el('div',{class:'modButtons'},again,close))
    if(!userDialog.open) userDialog.showModal()
    if(edit && notes) notes.focus(); else close.focus()
    async function load(){
      body.setAttribute('aria-busy','true'); again.disabled=true; status.textContent=''
      const r=await request({op:'userInfo',client:p.id,ref:p.ref})
      if(shownUser!==mine || !userDialog.open) return
      again.disabled=false; body.removeAttribute('aria-busy')
      if(r.error){ status.textContent=r.error; if(body.querySelector('p')) body.replaceChildren(); return }
      const d=r.value, copy=el('button',{type:'button',class:'umCopy',text:'Copy'})
      copy.onclick=async()=>{copy.textContent=await copyText(d.uid)?'Copied':'Copy failed';setTimeout(()=>{copy.textContent='Copy'},1600)}
      const row=(term,...value)=>[el('dt',{text:term}),el('dd',{},...value)]
      const groups=d.serverGroups.map(g=>el('span',{class:'umGroup',text:g.name}))
      // Group badges with their icons (from the roster's group table).
      const badges=allBadges(livePerson(p) ?? p).map(b=>el('span',{class:'tsGroupLine'},b.node,el('span',{text:b.name})))
      body.replaceChildren(el('dl',{},
        ...row('Nickname',el('bdi',{text:d.name})),
        ...aboutRows(p,d),
        ...(badges.length?row('Badges',...badges):[]),
        ...row('TS6 UID',el('code',{class:'umUid','data-sensitive':'uid',text:d.uid||'Unknown'}),d.uid && copy),
        ...row('Client',`${d.version||'Unknown version'}${d.platform?` · ${d.platform}`:''}`),
        ...row('Connected',duration(d.connectedMs)),
        ...row('Idle',duration(d.idleMs)),
        ...row('Away',d.away?(d.awayMessage?`Yes · ${d.awayMessage}`:'Yes'):'No'),
        ...row('Server groups',...(groups.length?groups:['None']),d.groupsError && el('small',{class:'modHint',text:` (live list unavailable: ${d.groupsError})`})),
        ...row('Channel group',d.channelGroup?`${d.channelGroup.name}${d.channel.name?` · in ${d.channel.name}`:''}`:'Unknown')),
        userInfoActions(p))
    }
    again.onclick=()=>void load()
    void load()
  }

  // ---- Channel details
  const infoDialog=el('dialog',{id:'modInfo','aria-labelledby':'modInfoTitle'})
  let shown=null
  infoDialog.onclose=()=>{shown=null;infoDialog.replaceChildren();refocus()}
  async function info(c,refresh=false){
    if(!main.dataset.live || !state) return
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
    const d=r.value
    infoDialog.querySelector('#modInfoTitle').textContent=d.name
    // People here = who this app can see in it (voice or not), never "n of
    // limit": hidden people and Browse clients make the server's count differ.
    const here=state?.people.filter(p=>p.channel===d.id) ?? []
    const voiced=here.filter(p=>p.id===state.self ? inVoice() : (p.inputHardware || p.outputHardware)).length
    const facts=el('dl',{},
      el('dt',{text:'Topic'}),el('dd',{text:topicOf(d)||'None'}),
      el('dt',{text:'Access'}),el('dd',{text:d.locked?'Password protected':'No password'}),
      ...infoRows(d).flatMap(([k,v])=>[el('dt',{text:k}),el('dd',{text:v})]),
      el('dt',{text:'People here'}),el('dd',{text:`${here.length} you can see`+(here.length?` · ${voiced} in voice`:'')}))
    const text=d.description===null?el('p',{class:'modError',text:`Description unavailable: ${d.descriptionError}`}):el('div',{class:'modDescription',tabindex:'0','aria-label':'Channel description',text:d.description||'No description.'})
    target.replaceChildren(facts,el('h3',{text:'Description'}),text)
  }
  const infoButton=el('button',{id:'channelInfo',type:'button',title:'Channel info','aria-label':'Channel info','aria-haspopup':'dialog'})
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'), path=document.createElementNS('http://www.w3.org/2000/svg','path')
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','icon')
  path.setAttribute('d','M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7v1');svg.append(path);infoButton.append(svg)
  infoButton.onclick=()=>{origin=null;const c=state?.channels.find(c=>c.id===state.channel);if(c) info(c)}
  // Pressed from the top bar's ⋯ menu (Channel info: the channel you are in).
  document.querySelector('.viewTools')?.prepend(infoButton)

  // ---- Incoming notices
  const alert=el('dialog',{id:'modAlert',role:'alertdialog','aria-labelledby':'modAlertTitle','aria-describedby':'modAlertBody'})
  alert.onclose=()=>alert.replaceChildren()
  function notice(title,lines){
    const ok=el('button',{class:'primary',text:'OK'})
    ok.onclick=()=>alert.close()
    alert.replaceChildren(el('h2',{id:'modAlertTitle',text:title}),el('div',{id:'modAlertBody'},...lines),el('div',{class:'modButtons'},ok))
    if(!alert.open) alert.showModal()
    ok.focus()
  }
  // Pokes: a toast each (design wave030-expanded §3 B.12), until you answer,
  // dismiss or disconnect. Reply goes to exactly who poked: the same client
  // id and UID, still here (a ref decides when the server gave no UID).
  // They share one stack with message alerts (ui/toast-stack.js).
  const stack=toastStack(), pokes=new Set()
  const poker=p=>p.id ? state?.people.find(q=>q.id===p.id && q.id!==state.self && (p.uid?q.uid===p.uid:!!p.ref && q.ref===p.ref)) : undefined
  function paintPokes(){
    for(const n of pokes) n.paint()
  }
  function clearPokes(){ for(const n of pokes) stack.remove(n); pokes.clear() }
  function poked(p){
    // One alert decision (ui/notify.js): sound, overlay or desktop notification; this toast is the in-app alert.
    onPoke?.(p)
    const reply=el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--primary modReply'},icon('reply'),'Reply')
    const gone=el('p',{class:'modGone',text:`${p.from} left the server. Your reply can’t be delivered.`,hidden:true})
    const away=()=>{ pokes.delete(node); stack.remove(node) }
    const shut=(cls,...kids)=>{ const b=el('button',{type:'button',class:cls},...kids); b.onclick=away; return b }
    const x=shut('oa-icbtn x',icon('close')); x.title='Dismiss'; x.setAttribute('aria-label','Dismiss')
    const node=el('div',{class:'oa-toast modPoke modPokes',role:'alert'},
      el('div',{class:'oa-toast__hd'},icon('hand'),el('span',{},el('bdi',{text:p.from}),' poked you'),el('time',{text:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}),x),
      p.text?el('p',{class:'quote','data-sensitive':'dm'},el('bdi',{text:p.text})):null,gone,
      el('div',{class:'act'},reply,shut('oa-btn oa-btn--sm oa-btn--quiet','Dismiss')))
    const known=!!p.id && !!(p.uid || p.ref) && !!user.openDM
    node.paint=()=>{ const live=known && !!poker(p); reply.hidden=!live; gone.hidden=live || !known }
    reply.onclick=()=>{ const live=poker(p); if(!live) return node.paint(); away(); user.openDM(live) }
    node.paint()
    pokes.add(node)
    // Older pokes beyond 20 go (the stack shows 2-3 and "+N more").
    for(const old of pokes){ if(pokes.size<=20) break; pokes.delete(old); stack.remove(old) }
    stack.add(node)
  }
  const because=reason=>reason?` Reason: ${reason}${/[.!?]$/.test(reason)?'':'.'}`:''

  // ---- Session updates
  // Some servers move the creator into a new channel (beta15 did not in the
  // lab). If that happens, open the new channel's chat instead of leaving the
  // composer paused as for an involuntary move.
  function joinIfArrived(){
    if(expectJoin && state?.channel===expectJoin.id){
      const id=expectJoin.id;expectJoin=null
      // After the app has handled this roster, open the channel the user made.
      setTimeout(()=>{if(state?.channel===id && main.dataset.live) select(id)})
    }else if(expectJoin && Date.now()>expectJoin.until) expectJoin=null
  }
  new MutationObserver(()=>{if(!main.dataset.live){closeMenu();state=null;expectJoin=null;granted.clear();clearPokes()}}).observe(main,{attributes:true,attributeFilter:['data-live']})
  document.body.append(dialog,infoDialog,userDialog,alert,status)
  api.listen((kind,value)=>{
    if(kind==='state'){
      state=value
      if(menu){const t=menu.target;if(t.person?!personLive(t.person):t.channel && !channelLive(t.channel)) closeMenu(true);else menu.refresh?.()}
      if(shownUser && userDialog.open && !personLive(shownUser.person)){
        const status=userDialog.querySelector('.modError')
        if(status) status.textContent=`${shownUser.person.name} left or changed identity.`
        for(const b of userDialog.querySelectorAll('.modButtons button')) if(b.textContent==='Refresh') b.disabled=true
      }
      stillLive();joinIfArrived();paintPokes()
      return
    }
    if(kind==='ended'){
      closeMenu();state=null;granted.clear()
      const text=removal;removal=null
      // The failure card (ui/servers.js) names the kick or ban.
      if(text) setTimeout(()=>document.dispatchEvent(new CustomEvent('soundstage:removed',{detail:text})))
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
      document.dispatchEvent(new CustomEvent('soundstage:removed',{detail:text}))
    }
    else if(value.type==='moved') say(`${value.by||'Someone'} moved you to ${value.channel}.`)
    else if(value.type==='description' && shown?.id===value.channel && infoDialog.open) info({id:value.channel},true)
  })
  // A one-field dialog for menu sections (e.g. "Custom model ID…"): run(text)
  // answers {error} (shown in the dialog) or {done} (status line).
  function promptText({title,lead='',label,value='',placeholder='',maxLength=128,submit='Use',run}){
    const input=el('input',{id:'modPrompt',type:'text',maxLength,autocomplete:'off',spellcheck:'false'})
    input.value=value; input.placeholder=placeholder
    open({title,lead,submit,fields:[field(label,input)],run:async()=>(await run?.(input.value.trim())) ?? {}})
  }
  instance={openPerson,openCustom,close:closeMenu,open:()=>menu,promptText,
    message:p=>{
      if(!main.dataset.live || !state || !p || !personLive(p) || p.id===state.self || !user.openDM) return false
      user.openDM(p); return true
    },
    invite:channel=>{
      if(!main.dataset.live || !state || !user.invite) return false
      user.invite(channel); return true
    }}
  return {closeMenu,serverUnmute,serverMute,say,serverMenu,grantTalk:p=>setTalker(p,true)}
}
