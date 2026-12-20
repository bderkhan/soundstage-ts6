// Invites (plan-ts6-platform-026 §2.1, contract-026 §6). Three surfaces:
//  - Invite people (the server menu, or a channel’s menu):
//    a 1-click temporary invite as the hero action, the plain link (never a
//    password), the password alone, and link + password behind a one-time
//    confirmation that Streamer Mode blocks outright. Every copy runs in main
//    (stage.invite), which writes the clipboard and never sends the text
//    back; nothing here ever holds or shows a password or the link itself.
//  - Join from a link: a ts3server:// / tsserver:// link handed over by the OS
//    becomes a pending invite in main. This modal shows what it carries,
//    Cancel has focus, nothing connects until Join, the suggested nickname
//    and the privilege key are opt-in, and Join goes through invite('join')
//    with the same start-up as Connect (app.js joinInvite).
//  - Settings > Account and app: opt-in "Open TeamSpeak links with
//    Soundstage" (stage.protocol), with the current handler and a Re-link
//    for a moved AppImage. Checked only while that page is open.
import {uiIcon} from './ts-icons.js'
import {streamer} from './streamer-mode.js'
const api=window.stage
const $=id=>document.getElementById(id)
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
const HOURS=[[1,'1 hour'],[24,'24 hours'],[168,'7 days']]
const span=h=>HOURS.find(([v])=>v===h)?.[1] ?? `${h} hours`

// join(arg): app.js start-up through invite('join'); leave(): app.js disconnect.
// stops(): what leaving the current server would stop (servers.js), as text.
export function mountInvites({identities,refreshIdentities,bookmark,join,leave,warn,serverName,stops=()=>[]}){
  const stopped=()=>{ try { return stops().map(s=>s.text) } catch { return [] } }
  const main=document.querySelector('main')
  let state=null, channel=null, hours=24, busy=false, confirming=false

  // ---- Invite people dialog
  const dialog=el('dialog',{id:'inviteDialog',class:'oa invDialog','aria-labelledby':'inviteTitle','aria-describedby':'inviteLead'})
  const close=el('button',{type:'button',class:'oa-icbtn invClose','aria-label':'Close',title:'Close (Esc)'},closeGlyph())
  close.onclick=()=>dialog.close()
  const lead=el('p',{id:'inviteLead',class:'invLead'})
  // Hero: a temporary password that expires by itself.
  const seg=el('div',{class:'oa-seg',role:'radiogroup','aria-label':'Invite lasts'})
  const segs=HOURS.map(([value,label])=>{
    const b=el('button',{type:'button',role:'radio','aria-checked':String(value===hours),tabindex:value===hours?'0':'-1',text:label})
    b.onclick=()=>{ hours=value; paintSeg() }
    b.onkeydown=e=>{
      const i=segs.indexOf(b), next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:segs.length-1}[e.key]
      if(next===undefined) return
      e.preventDefault(); const t=segs[(next+segs.length)%segs.length]; t.click(); t.focus()
    }
    seg.append(b); return b
  })
  function paintSeg(){ segs.forEach((b,i)=>{ const on=HOURS[i][0]===hours; b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1 }) }
  const temp=el('button',{type:'button',id:'inviteTemp',class:'oa-btn oa-btn--primary'},uiIcon('timer'),el('span',{text:'Create and copy invite'}))
  const tempHint=el('p',{class:'oa-hint',id:'inviteTempHint'})
  const hero=el('section',{class:'invHero','aria-labelledby':'inviteHeroTitle'},
    el('div',{class:'invHeroText'},el('b',{id:'inviteHeroTitle',text:'1-click invite'}),
      el('span',{text:'A temporary server password in the link. It stops working on its own, and you can revoke it in Server tools.'})),
    el('div',{class:'invHeroRow'},seg,temp),tempHint)
  // Rows: link, password, link + password.
  function row(id,iconName,title,sub,action){
    const b=el('button',{type:'button',id,class:'oa-btn oa-btn--sm',text:action})
    const subNode=el('span',{class:'invSub',text:sub})
    const node=el('div',{class:'invRow'},uiIcon(iconName),el('div',{class:'invRowText'},el('b',{text:title}),subNode),b)
    return {node,button:b,sub:subNode}
  }
  const link=row('inviteCopy','link','Copy invite link','No password included. People enter it themselves if the server needs one.','Copy')
  const pass=row('invitePassword','key-round','Copy password','Just the server password. Cleared from your clipboard after 60 s.','Copy')
  const both=row('inviteWithPassword','copy','Copy invite + password','Includes server password','Copy')
  both.sub.classList.add('invWarn')
  const channelBox=el('input',{type:'checkbox',id:'inviteChannelPw'})
  const channelRow=el('label',{class:'invCheck',for:'inviteChannelPw'},channelBox,el('span',{text:'Include channel password'}),
    el('small',{text:'The password you joined this channel with.'}))
  // One-time confirmation for a link that carries the permanent password.
  const confirmNote=el('div',{class:'oa-note invConfirm',role:'alertdialog','aria-labelledby':'inviteConfirmText',hidden:true},
    uiIcon('circle-alert'),el('div',{},el('span',{id:'inviteConfirmText',text:'Anyone with this link can join until the password changes.'}),
      el('div',{class:'invActions'},el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'inviteConfirmCancel',text:'Cancel'}),
        el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--primary',id:'inviteConfirmCopy',text:'Copy with password'}))))
  // Streamer Mode: the permanent password never goes into an invite.
  const streamNote=el('div',{class:'oa-note invStreamer',id:'inviteStreamerNote',role:'note',hidden:true},uiIcon('circle-alert'),
    el('div',{},el('span',{},el('b',{text:'Streamer Mode is on. '}),'The server password can’t be copied into an invite while you stream. Create a temporary invite instead.'),
      el('div',{class:'invActions'},el('button',{type:'button',class:'oa-btn oa-btn--sm oa-btn--primary',id:'inviteOfferTemp',text:'Create temporary invite'}))))
  const said=el('p',{id:'inviteStatus',class:'invStatus',role:'status'})
  dialog.append(el('div',{class:'invHead'},el('h2',{id:'inviteTitle',text:'Invite people'}),close),lead,hero,
    el('div',{class:'invRows'},link.node,pass.node,both.node,channelRow),confirmNote,streamNote,said)
  document.body.append(dialog)
  dialog.addEventListener('close',()=>{ confirming=false; confirmNote.hidden=true; said.textContent='' })

  let info=null
  async function refresh(){
    const r=await api.invite('state').catch(()=>null)
    info=r?.value ?? null
    paint()
  }
  function target(){ return state?.channels.find(c=>c.id===(channel ?? state.channel)) }
  function paint(){
    const ch=target(), armed=streamer.armed || !!info?.streamerBlocked
    lead.replaceChildren('To ',el('bdi',{text:state?.server||'this server'}),ch?' · #':'',ch?el('bdi',{text:ch.name}):null)
    const denied=!!info?.tempDenied
    temp.disabled=busy || denied || !info?.connected
    tempHint.textContent=denied?'Your groups can’t create temporary invites on this server. Ask an admin, or copy the invite link.'
      :ch?.locked?`#${ch.name} has a password, so a temporary invite lands people in the default channel.`
      :'Most servers let only admins create these. If yours doesn’t, you’ll see why here.'
    const has=!!info?.hasPassword
    pass.node.hidden=both.node.hidden=!has
    link.button.disabled=pass.button.disabled=busy || !info?.connected
    both.button.disabled=busy || !has || armed
    both.button.title=armed?'Blocked while Streamer Mode is on':''
    streamNote.hidden=!(has && armed)
    const known=!!ch && (info?.channelPasswords ?? []).includes(ch.id)
    channelRow.hidden=!has || !known
    if(!known) channelBox.checked=false
    if(armed && confirming){ confirming=false; confirmNote.hidden=true }
  }
  function report(r,what){
    if(r?.error){ said.replaceChildren(uiIcon('circle-alert'),r.error); said.className='invStatus oa-err'; return false }
    const v=r?.value ?? {}
    const extra=[v.clearsIn?`Clears from your clipboard in ${v.clearsIn} s.`:'',v.localOnly?'This address may only work on your network.':'',
      v.channelOmitted?'It lands in the default channel (this one has a password).':''].filter(Boolean).join(' ')
    said.replaceChildren(uiIcon('check'),`${what} ${extra}`.trim())
    said.className='invStatus oa-ok'
    return true
  }
  async function run(button,fn){
    if(busy) return
    busy=true; paint(); said.textContent=''
    try { await fn() } finally { busy=false; if(dialog.open){ await refresh(); button?.isConnected && !button.disabled && button.focus() } }
  }
  const channelArg=()=>channel ?? undefined
  link.button.onclick=()=>run(link.button,async()=>report(await api.invite('copy',{channel:channelArg()}),'Copied the invite link.'))
  pass.button.onclick=()=>run(pass.button,async()=>report(await api.invite('copyPassword'),'Copied the server password.'))
  temp.onclick=()=>run(temp,async()=>{
    const r=await api.invite('createTemp',{channel:channelArg(),hours})
    if(r?.denied) info={...info,tempDenied:true}
    report(r,`Created a ${span(hours)} invite and copied it.`)
  })
  // First press asks (main answers {confirm}); the confirmation sends confirmed:true.
  async function withPassword(confirmed){
    const r=await api.invite('copyWithPassword',{channel:channelArg(),includeChannelPassword:channelBox.checked,confirmed})
    if(r?.blocked==='streamer'){ info={...info,streamerBlocked:true}; paint(); $('inviteOfferTemp').focus(); return }
    if(r?.confirm){ confirming=true; confirmNote.hidden=false; $('inviteConfirmCopy').focus(); return }
    confirming=false; confirmNote.hidden=true
    report(r,channelBox.checked?'Copied the invite with the server and channel passwords.':'Copied the invite with the server password.')
  }
  both.button.onclick=()=>run(null,()=>withPassword(false))
  confirmNote.querySelector('#inviteConfirmCopy').onclick=()=>run(both.button,()=>withPassword(true))
  confirmNote.querySelector('#inviteConfirmCancel').onclick=()=>{ confirming=false; confirmNote.hidden=true; both.button.focus() }
  streamNote.querySelector('#inviteOfferTemp').onclick=()=>{ if(!temp.disabled) temp.click(); else temp.focus() }
  streamer.onchange(()=>{ if(dialog.open) paint() })

  // Main's state (password held, temp invites refused) first, so the dialog
  // opens with the right rows and focus on the hero, or on Copy invite link
  // when the server refused temporary invites.
  let opening=false
  async function openInvite(ch){
    if(!main.dataset.live || !state || opening) return
    channel=typeof ch==='string' && state.channels.some(c=>c.id===ch) ? ch : null
    confirming=false; confirmNote.hidden=true; said.textContent=''; channelBox.checked=false
    opening=true
    try { await refresh() } finally { opening=false }
    if(!main.dataset.live || !state) return
    if(!dialog.open) dialog.showModal()
    ;(temp.disabled?link.button:temp).focus()
  }

  // ---- Join from a link (incoming)
  const joinDialog=el('dialog',{id:'inviteJoin',class:'oa invDialog','aria-labelledby':'inviteJoinTitle','aria-describedby':'inviteJoinWhere'})
  document.body.append(joinDialog)
  let pending=null, joining=false
  joinDialog.addEventListener('cancel',e=>{ if(joining) e.preventDefault() })
  joinDialog.addEventListener('close',()=>{ if(!joining && pending && joinDialog.returnValue!=='joined') void api.invite('dismiss',{id:pending.id}) })
  function showJoin(p){
    pending=p
    const nick=el('input',{id:'inviteNick',maxLength:30,minLength:3,required:true,autocomplete:'off',spellcheck:false})
    nick.value=($('nick')?.value || '').trim()
    const suggested=p.suggestedNickname && el('input',{type:'checkbox',id:'inviteUseNick'})
    // Who you join as: the real identity, shown and sent by id. A server you
    // already saved at this address can lend its nickname and identity, only
    // when you tick it; its saved password is never used for a link.
    const ids=p.sameServer?null:identities?.() ?? null, list=ids && !ids.locked?ids.identities ?? [] : []
    const standard=ids?.defaultId ?? list[0]?.id ?? '', host=p.address || `${p.host}:${p.port}`
    const book=p.sameServer?null:bookmark?.(p.address) ?? null
    const bookName=book && (book.label || book.name || p.address), bookId=book && (book.identityId || standard)
    const bookWho=book && list.find(i=>i.id===bookId)
    // What the card calls the server: your name for it, else its address.
    const target=()=>el('bdi',book && bookName!==p.address?{text:bookName}:{'data-sensitive':'address',text:host})
    const who=list.length>0 && el('div',{class:'ol',id:'inviteIdentity',role:'radiogroup','aria-label':'Join as'},...list.map(i=>{
      const box=el('input',{type:'radio',name:'inviteIdentity',value:i.id}); box.onchange=()=>describe()
      return el('label',{class:'ol__o',title:`TeamSpeak 6 ID ${i.uid.slice(0,8)}…`},box,el('b',{},el('bdi',{text:i.label})),el('span',{class:'r',text:i.isDefault?'Default identity':''}),el('small'))
    }))
    const boxes=who?[...who.querySelectorAll('input')]:[], chosen=()=>boxes.find(b=>b.checked)?.value ?? ''
    function describe(){ for(const b of boxes) b.parentNode.lastChild.replaceChildren(...(b.checked?['How ',target(),' will know you.']:['A separate identity.'])) }
    const choose=id=>{ for(const b of boxes) b.checked=b.value===id; describe() }
    choose(standard)
    const useBook=book && el('input',{type:'checkbox',id:'inviteUseBookmark'})
    if(useBook) useBook.onchange=()=>{
      if(useBook.checked){ nick.value=book.nickname; if(suggested){ suggested.checked=false; suggested.onchange() } if(bookWho) choose(bookId) }
      else choose(standard)
    }
    // Using the link's nickname: your own field may stay empty (a fresh
    // install has none yet), so it is no longer required.
    if(suggested) suggested.onchange=()=>{ nick.required=!suggested.checked; nick.minLength=suggested.checked?0:3 }
    const redeem=p.hasToken && el('input',{type:'checkbox',id:'inviteRedeem'})
    const error=el('p',{class:'oa-err',role:'alert',id:'inviteJoinError',hidden:true})
    const cancel=el('button',{type:'button',class:'oa-btn',id:'inviteJoinCancel',text:'Cancel'})
    const flags=[p.hasPassword && ['key-round','Server password included'],p.hasChannelPassword && ['lock','Channel password included'],
      p.hasToken && ['circle-alert','Includes a privilege key (not used unless you choose)']].filter(Boolean)
    // A bare channel id names a channel only on the server you're on: look it
    // up in the local view (guests can't search channels on the server).
    const byId=/^Channel (\d+)$/.exec(p.channelLabel||'')
    const known=p.sameServer && byId ? state?.channels.find(c=>c.id===byId[1])?.name : undefined
    const channelText=known || p.channelLabel
    // Same server: the invite can move you, redeem its key (only if ticked),
    // or both. Without a channel, Go is only the key, so it waits for the tick.
    const label=p.connected && !p.sameServer?'Disconnect and join':!p.sameServer?'Join':channelText?'Move to channel':'Redeem key'
    const go=el('button',{type:'submit',class:'oa-btn oa-btn--primary',id:'inviteJoinGo',text:label})
    const idle=()=>p.sameServer ? !channelText && !redeem?.checked : !who
    if(redeem) redeem.onchange=()=>{ if(!joining) go.disabled=idle() }
    go.disabled=idle()
    const where=el('dl',{class:'invFacts',id:'inviteJoinWhere'},
      el('dt',{text:'Server'}),el('dd',{},el('bdi',{'data-sensitive':'address',text:host})),
      channelText && el('dt',{text:'Channel'}),channelText && el('dd',{},el('bdi',{text:channelText})))
    const form=el('form',{method:'dialog',class:'invJoinForm'},
      el('h2',{id:'inviteJoinTitle'},...(p.sameServer?['Open this invite?']:['Join ',target()])),
      p.replaced && el('p',{class:'oa-hint',text:'A newer link replaced the one you opened before.'}),
      where,
      flags.length>0 && el('ul',{class:'invFlags'},...flags.map(([i,t])=>el('li',{},uiIcon(i),el('span',{text:t})))),
      p.localOnly && el('p',{class:'oa-hint',text:'This address may only work on its owner’s network.'}),
      // What leaving stops, as the rail's switch question lists it (wave028 F1).
      p.connected && !p.sameServer && el('div',{class:'oa-note'},uiIcon('circle-alert'),el('span',{},'Joining disconnects you from ',el('bdi',{text:serverName()||'the server you’re on'}),
        ...(stopped().length?[' and stops: ',stopped().join(', ')]:[]),'.')),
      p.sameServer && el('p',{class:'oa-hint',text:channelText?'You’re already on this server. Move to channel moves you there without reconnecting.':'You’re already on this server.'}),
      useBook && el('label',{class:'invCheck',for:'inviteUseBookmark'},useBook,el('span',{},'Join as you do on “',el('bdi',{text:bookName}),'”'),
        el('small',{text:`You saved this address: ${book.nickname}, identity ${bookWho?.label ?? 'deleted'}. The password saved with it is not used.`})),
      who,
      !p.sameServer && !who && el('p',{class:'oa-hint',id:'inviteNoIdentity',text:ids?.locked?'Your saved identity is locked. Open Identities in Settings first.':'Your identity is still loading.'}),
      !p.sameServer && el('label',{class:'invField',for:'inviteNick'},el('span',{text:'Your nickname'}),nick),
      suggested && el('label',{class:'invCheck',for:'inviteUseNick'},suggested,el('span',{},'Use the link’s nickname “',el('bdi',{text:p.suggestedNickname}),'”')),
      redeem && el('label',{class:'invCheck',for:'inviteRedeem'},redeem,el('span',{text:p.sameServer?(channelText?'Also redeem the privilege key':'Redeem the privilege key'):'Redeem the privilege key after joining'}),
        el('small',{text:'It can give you extra permissions on this server. Only tick this if you trust who sent the link.'})),
      p.ignoredParams?.length>0 && el('p',{class:'oa-hint'},'Ignored in this link: ',el('bdi',{text:p.ignoredParams.slice(0,8).join(', ')})),
      !p.sameServer && el('p',{class:'invLand',id:'inviteBrowse'},'You’ll land in ',channelText?el('b',{},el('bdi',{text:channelText})):'the server’s default channel',' with voice off. Join voice when you’re ready.'),
      error,el('div',{class:'invButtons'},cancel,go))
    cancel.onclick=()=>joinDialog.close('cancel')
    form.onsubmit=async e=>{
      e.preventDefault()
      if(joining) return
      const nickname=nick.value.trim()
      if(!p.sameServer && !(suggested?.checked) && (nickname.length<3 || nickname.length>30)){ error.hidden=false; error.replaceChildren(uiIcon('circle-alert'),'Use 3 to 30 characters for your nickname.'); nick.focus(); return }
      joining=true; go.disabled=cancel.disabled=true; go.textContent='Joining…'; error.hidden=true
      let r
      try { r=await join({id:p.id,address:p.address,nickname:suggested?.checked?p.suggestedNickname:nickname,identityId:chosen(),bookmark:!!useBook?.checked,redeemToken:!!redeem?.checked,sameServer:!!p.sameServer,connected:!!p.connected}) }
      catch { r={error:'Joining failed.'} }
      joining=false
      if(r?.error){
        if(!joinDialog.open) return warn(r.error)
        go.disabled=cancel.disabled=false; go.textContent=label
        error.hidden=false; error.replaceChildren(uiIcon('circle-alert'),r.error)
        if(/expired/i.test(r.error)) go.disabled=true
        return
      }
      pending=null
      if(joinDialog.open) joinDialog.close('joined')
      // One notice with both outcomes (a second, informational notice would
      // be dropped while the first shows): the move, then the key.
      const said=outcome(r?.value,p.sameServer)
      if(said) warn(said)
    }
    joinDialog.replaceChildren(form)
    if(!joinDialog.open) joinDialog.showModal()
    cancel.focus()
  }
  function offered(p){
    if(joining) return
    if(!p){ pending=null; if(joinDialog.open) joinDialog.close('expired'); return }
    // A modal on top of whatever is open; nothing else is closed. The card
    // names the identity, so it waits for the list when it is not in yet.
    if(p.sameServer || identities?.()) return showJoin(p)
    void Promise.resolve(refreshIdentities?.()).catch(()=>null).then(()=>{ if(!joining && (!pending || pending.id!==p.id)) showJoin(p) })
  }

  // ---- Session feed
  api.listen((kind,value)=>{
    if(kind==='state') { state=value; if(dialog.open) paint() }
    if(kind==='ended') { state=null; if(dialog.open) dialog.close() }
    if(kind==='invite') offered(value?.pending ?? null)
  })
  new MutationObserver(()=>{ if(!main.dataset.live){ state=null; if(dialog.open) dialog.close() } }).observe(main,{attributes:true,attributeFilter:['data-live']})
  // A link the app was started with (or one that arrived before this page).
  void api.invite('state').then(r=>{ if(r?.value?.pending) offered(r.value.pending) },()=>{})

  return {open:openInvite,refresh:()=>dialog.open && paint()}
}
// What an invite's Join did, in one line: the channel move first (same
// server: moved / already there / not moved and why; new server: only a
// failed channel), then the privilege key (redeemed and the groups you're in
// now / refused and why / not used). Never any key material: main sends only
// outcomes and group names.
export function outcome(v,sameServer){
  if(!v) return ''
  const parts=[], ch=v.channel, name=ch?.name?`#${ch.name}`:'the invite’s channel'
  if(ch?.joined===false) parts.push(sameServer?`Not moved to ${name}: ${ch.reason || 'it could not be joined.'}`:missed(ch,v.landed))
  else if(sameServer && ch?.already) parts.push(`You’re already in ${name}.`)
  // A plain move speaks for itself (the channel's chat opens); it is named
  // only beside a key outcome.
  else if(sameServer && ch?.joined && (v.redeemed || v.keyUnused)) parts.push(`Moved to ${name}.`)
  if(v.redeemed?.ok) parts.push(`Privilege key redeemed${v.redeemed.groups?.length?`. Your groups: ${v.redeemed.groups.join(', ')}.`:'.'}`)
  else if(v.redeemed) parts.push(`Privilege key not redeemed: ${v.redeemed.reason || 'the server refused it.'}`)
  else if(v.keyUnused && sameServer) parts.push('The privilege key was not used.')
  return parts.map(s=>/[.!?]$/.test(s)?s:s+'.').join(' ')
}
// Which room you are really in after a link's room didn't open.
function missed(ch,landed){
  const locked=/password/i.test(ch.reason ?? '')
  return `Couldn’t enter ${ch.name || 'the invite’s channel'}${locked?' (locked)':''}. You’re in ${landed || 'the server’s default channel'} with voice off.${locked || !ch.reason?'':` ${ch.reason}`}`
}
function closeGlyph(){
  const svg=uiIcon('dot')
  svg.firstElementChild.setAttribute('d','M18 6 6 18M6 6l12 12')
  return svg
}

// ---- Settings › Behavior › When you open a TeamSpeak link: ts3server://
// handler (opt-in), one .bh-row.
export function mountProtocolSetting(slot){
  if(!slot) return
  const sw=el('button',{type:'button',role:'switch',class:'oa-switch',id:'protocolSwitch','aria-checked':'false','aria-labelledby':'protocolTitle','aria-describedby':'protocolState'})
  const stateText=el('span',{class:'oa-hint',id:'protocolState',text:'Not checked yet.'})
  const relink=el('button',{type:'button',class:'oa-btn oa-btn--sm',id:'protocolRelink',text:'Re-link',hidden:true})
  const said=el('p',{class:'oa-err',role:'alert',id:'protocolError',hidden:true})
  const row=el('div',{class:'bh-row is-first'},el('div',{},el('b',{id:'protocolTitle',text:'Open ts3server:// links with Soundstage'}),stateText),
    el('div',{class:'bh-ctl'},relink,sw),said)
  slot.append(row)
  let status=null, busy=false
  function paint(){
    const on=!!status?.registered
    sw.setAttribute('aria-checked',String(on))
    row.classList.toggle('is-off',!on)
    sw.disabled=busy || !status?.supported
    relink.hidden=!status?.stale
    const current=status?.currentHandler
    stateText.textContent=!status?'Not checked yet.'
      :!status.supported?'Not available on this system.'
      :status.stale?'The link handler points to an old location of Soundstage (it was moved). Re-link to fix it.'
      :on?'Links from browsers and chats open here. Soundstage always asks before joining.'
      :current?`Off. Links open with ${current} now. Turning this on asks the OS to use Soundstage; turning it off restores ${current}.`
      :'Off. No app opens these links now.'
  }
  async function check(op){
    busy=true; paint(); said.hidden=true
    const r=await api.protocol(op).catch(()=>({error:'Could not reach the link handler setting.'}))
    busy=false
    if(r?.error){ said.hidden=false; said.replaceChildren(uiIcon('circle-alert'),r.error) }
    else if(r?.value) status=r.value
    paint()
  }
  sw.onclick=()=>check(status?.registered?'unregister':'register')
  relink.onclick=()=>check('register')
  // Only while Behavior is showing: reading the OS setting starts a local
  // helper (xdg-mime / reg.exe), never on start-up.
  const pane=$('settingsBehavior'), dialog=$('settings')
  const visible=()=>dialog?.open && pane && !pane.hidden
  let seen=false
  const watch=()=>{ if(visible()){ if(!seen){ seen=true; void check('status') } } else seen=false }
  new MutationObserver(watch).observe(pane,{attributes:true,attributeFilter:['hidden']})
  new MutationObserver(watch).observe(dialog,{attributes:true,attributeFilter:['open']})
  paint()
}
