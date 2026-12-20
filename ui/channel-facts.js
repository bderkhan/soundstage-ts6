// Channel facts: what to know about a room before joining it, as short plain
// strings. One source for the voice row's hover/focus detail, Channel info
// and the Ctrl+K switcher results.
//
// Input: a channel from the session snapshot (session.mjs): maxClients,
// maxUnlimited (true / false / missing), neededTalkPower (missing = not
// reported), isDefault, lifetime ('temporary' | 'semi' | 'permanent').
// Rules (TS6 audit §1): a people limit is shown only when the server says the
// room is limited ("Limit 4"), never as "2 of 4": the visible in-voice count
// is not the server's count of who holds a slot (Browse clients and hidden
// people occupy one too). Missing data gives no fact: never "unlimited",
// "open", "empty" or "anyone can talk" by inference. The password lock is the
// row's own glyph, so it is not repeated here.

const n=v=>Number(v).toLocaleString('en-US')

// ['Limit 4','Talk power 50','Default','Temporary'] (only the ones that apply).
export function factsOf(channel){
  const c=channel ?? {}, out=[]
  if(c.maxUnlimited===false && Number.isInteger(c.maxClients) && c.maxClients>=0) out.push(`Limit ${n(c.maxClients)}`)
  if(Number.isFinite(c.neededTalkPower) && c.neededTalkPower>0) out.push(`Talk power ${n(c.neededTalkPower)}`)
  if(c.isDefault===true) out.push('Default')
  if(c.lifetime==='temporary') out.push('Temporary')
  return out
}

// The server's placeholder topic for the built-in default channel.
export const topicOf=channel=>{
  const t=typeof channel?.topic==='string' ? channel.topic.trim() : ''
  return t==='Default Channel has no topic' ? '' : t
}

// One line of detail for a row's tooltip / accessible description:
// "Ranked tonight · Limit 4 · Talk power 50". '' when there is nothing to add.
export const detailOf=channel=>[topicOf(channel),...factsOf(channel)].filter(Boolean).join(' · ')

// Only a known roster gives a count. Count all clients, including Browse,
// not just people listed under the voice row.
const limited=c=>c.maxUnlimited===false && Number.isInteger(c.maxClients) && c.maxClients>=0
const family=c=>c.familyUnlimited===false && c.familyInherited===false && Number.isInteger(c.familyMax) && c.familyMax>=0
const count=(state,c)=>state.people.filter(p=>p.channel===c.id).length
export function fullRoom(state,id,reply){
  const c=state?.channels.find(ch=>ch.id===id)
  if(!c) return reply.error
  if(reply.code===778) return `${c.name} and its subrooms are at their limit${family(c)?` (${n(c.familyMax)})`:''}.`
  return `${c.name} is full${limited(c) && c.roster==='known'?` (${n(count(state,c))} of ${n(c.maxClients)})`:''}.`
}

const codecs=['Speex Narrowband','Speex Wideband','Speex Ultra-Wideband','CELT Mono','Opus Voice','Opus Music']
function facts(state,c){
  const people=c.maxUnlimited===true?'No limit here':limited(c)?c.roster==='known'?`${n(count(state,c))} of ${n(c.maxClients)}`:`Limit ${n(c.maxClients)}`:null
  const sub=family(c)?`${c.name} and its subrooms: up to ${n(c.familyMax)}, checked when joining ${c.name}`:null
  const talk=c.silenced?'Silenced: only people allowed to talk are heard':c.silenced===false && Number.isFinite(c.neededTalkPower)?
    c.neededTalkPower>0?`Talk power ${n(c.neededTalkPower)} needed`:'Anyone can talk':null
  const codec=Number.isInteger(c.codec) && codecs[c.codec]
  const quality=Number.isInteger(c.quality) && c.quality>=0 && c.quality<=10
  const voice=codec || quality?`${codec || 'Not known'} · quality ${quality?`${c.quality} of 10`:'not known'}`:null
  const life=({temporary:'Temporary',semi:'Semi-permanent',permanent:'Permanent'})[c.lifetime]
  const delay=c.lifetime==='temporary' && c.deleteDelay>0?` · deleted ${n(c.deleteDelay)} s after it empties`:''
  return [['People',people,sub],['Talking',talk,null,c.silenced],['Voice',voice],
    ['Encryption',c.unencrypted?'Not encrypted':c.unencrypted===false?'Voice is encrypted':null,c.unencrypted?'The server admin turned it off for this room.':null],
    ['Room',life && life+delay]]
}

// One live card. Refresh its facts in place, keeping the action under focus.
export function roomCard({lookup,join,follow}){
  const make=(tag,text='')=>{const node=document.createElement(tag);node.textContent=text;return node}
  const box=make('section'), title=make('header'), name=make('b'), sub=make('small'), list=make('dl'), actions=make('div')
  const go=make('button','Join voice'), toggle=make('button')
  box.className='cf';box.popover='auto';box.setAttribute('role','dialog');box.setAttribute('aria-label','Room info')
  actions.className='act';go.className='oa-btn oa-btn--primary';toggle.className='oa-btn'
  title.append(name,sub);actions.append(go,toggle)
  box.append(title,list,actions,make('p','Following shows who’s here and tells you when people join. Its chat is only visible from inside.'))
  document.body.append(box)
  let id=null, preview=false, timer
  function close(){ clearTimeout(timer); if(id) box.hidePopover() }
  box.onbeforetoggle=e=>{ if(e.newState==='closed'){id=null;clearTimeout(timer)} }
  go.onclick=()=>{ const c=lookup(id)?.channel; close(); if(c) join(c) }
  toggle.onclick=()=>{ const c=lookup(id)?.channel; close(); if(c) follow(c) }
  function refresh(){
    if(!id) return
    const item=lookup(id)
    if(!item?.row?.getClientRects().length) return close()
    const {channel:c,row,state,followed}=item, path=[c.name]
    for(let b=item.parent;b;b=b.parent) path.unshift(b.channel.name)
    name.textContent=c.name
    sub.textContent=[c.phonetic && `Said “${c.phonetic}”`,'Voice channels › '+path.join(' › '),followed && 'you follow it'].filter(Boolean).join(' · ')
    list.replaceChildren()
    for(const [k,v,note,attn] of facts(state,c)){
      const dd=make('dd',v || 'Not known')
      if(note) dd.append(make('small',note))
      if(!v || attn) dd.className=attn?'is-attn':'is-unknown'
      list.append(make('dt',k),dd)
    }
    go.hidden=c.id===state.channel && !state.browsing
    toggle.textContent=followed?'Unfollow':'Follow'
    const r=row.getBoundingClientRect(), w=box.offsetWidth, h=box.offsetHeight
    box.style.left=Math.max(8,r.right+8+w<=innerWidth-8?r.right+8:r.left-w-8)+'px'
    box.style.top=Math.max(8,Math.min(innerHeight-h-8,r.top+(r.height-h)/2))+'px'
  }
  function open(key,hover=false){
    close();id=key;preview=hover;box.showPopover();refresh()
    if(!hover && id) (go.hidden?toggle:go).focus({preventScroll:true})
  }
  function leave(){ clearTimeout(timer); if(preview) timer=setTimeout(()=>{ if(!box.matches(':hover,:focus-within')) close() },200) }
  box.onpointerenter=()=>clearTimeout(timer); box.onpointerleave=leave
  box.onfocusin=()=>{preview=false}
  addEventListener('resize',refresh)
  addEventListener('scroll',e=>{if(!box.contains(e.target)) close()},true)
  return {open,close,refresh,watch(row,key){
    row.onpointerenter=e=>{
      if(e.buttons || id && !preview) return
      close();timer=setTimeout(()=>{
        if(row.matches(':hover') && !document.querySelector('#modMenu,dialog[open],:popover-open')) open(key,true)
      },500)
    }
    row.onpointerleave=leave
    row.onpointerdown=close
  }}
}

// Channel info rows (label, value) from an inspect answer (moderation.mjs):
// people limit, who may speak, lifetime. Unknown says so.
export function infoRows(d){
  const limit=d.maxUnlimited===true ? 'No limit'
    : d.maxUnlimited===false && Number.isInteger(d.maxClients) && d.maxClients>=0 ? `${n(d.maxClients)} ${d.maxClients===1?'person':'people'}`
    : 'Not reported'
  const talk=!Number.isFinite(d.neededTalkPower) ? 'Not reported'
    : d.neededTalkPower>0 ? `Talk power ${n(d.neededTalkPower)} or more · others can listen`
    : 'Anyone who can join'
  const life=({temporary:'Temporary · removed after it empties',semi:'Semi-permanent · kept until the server restarts',permanent:'Permanent'})[d.lifetime] ?? 'Not reported'
  return [['People limit',limit],['Who can talk',talk],['Lifetime',life+(d.isDefault===true?' · default channel (new people land here)':'')]]
}
