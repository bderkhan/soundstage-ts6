// Named whisper sets ("Squad", "Leads"): the saved lists and what each one
// means on the server right now. No DOM here (ui/whisper-sets-ui.js draws
// it, ui/whisper.js sends), so the rules can be checked on their own.
//
// A set holds members by TeamSpeak UID and rooms by channel ID plus full
// path. Client IDs and roster refs are never saved: each roster resolves the
// UIDs to this connection's clients again. A wrong guess would put private
// words in the wrong ears, so anything unsure is left out until you decide:
//   same UID                          -> them, whatever their name or client ID
//   same name, other UID              -> not them (offered, never assumed)
//   room ID with its saved name       -> that room, also when moved
//   room ID under another name        -> left out until you keep it
//   room ID gone, same full path      -> the room there now (noted)
//   room ID and path on two rooms     -> left out until you pick one
//
// Stored per server and identity (soundstage.whisperSets.v1) under a salted
// SHA-256 of the server's endpoint and your UID, never the address itself.
// Each set owns a slot 1..8 for its hold key: the slot is the action id
// (ws1..ws8) the key engine and the Wayland desktop know, so renaming or
// reordering sets never moves a key to another set.
const STORE='soundstage.whisperSets.v1'
// One hold key each; a Wayland desktop confirms a fixed list of them once.
export const MAX_SETS=8
// The protocol's own limit for one whisper is 32 clients and 255 channels.
export const MAX_MEMBERS=32, MAX_ROOMS=255
export const NAME_MAX=24
export const setAction=slot=>'ws'+slot
export const slotOf=action=>+(/^ws([1-8])$/.exec(action)?.[1] ?? 0)

const text=(v,max)=>typeof v==='string' && v.trim() && v.length<=max && !/[\p{Cc}\p{Bidi_Control}]/u.test(v) ? v.trim() : ''
const label=(v,max)=>typeof v==='string' ? v.replace(/[\p{Cc}\p{Bidi_Control}]/gu,'').slice(0,max) : ''
const MODS=['ctrl','alt','shift','meta']
export function cleanBind(b){
  if(b?.type==='mouse') return [3,4,5].includes(b.button) ? {type:'mouse',button:b.button} : null
  if(b?.type!=='key' || typeof b.code!=='string' || !/^[A-Za-z0-9]{1,24}$/.test(b.code)) return null
  return {type:'key',code:b.code,mods:MODS.filter(m=>Array.isArray(b.mods) && b.mods.includes(m))}
}
export const physical=b=>b.type==='mouse' ? 'm'+b.button : 'k'+b.code
function cleanMembers(list){
  const out=new Map()
  for(const m of Array.isArray(list)?list:[]) if(text(m?.uid,64) && !out.has(m.uid)) out.set(m.uid,{uid:m.uid,name:label(m.name,64) || 'Unknown'})
  return [...out.values()].slice(0,MAX_MEMBERS)
}
function cleanRooms(list){
  const out=new Map()
  for(const r of Array.isArray(list)?list:[]){
    if(typeof r?.id!=='string' || !/^\d{1,20}$/.test(r.id) || out.has(r.id) || !Array.isArray(r.path) || !r.path.length || r.path.length>33 || !r.path.every(n=>typeof n==='string' && n.length<=256)) continue
    out.set(r.id,{id:r.id,path:[...r.path]})
  }
  return [...out.values()].slice(0,MAX_ROOMS)
}
// Radio is one rule, never a mixture of a rule and direct targets. Discard
// malformed rules rather than defaulting to a wider scope or an old list.
function recipients({group,members,rooms}){
  if(group==null) return {members:cleanMembers(members),rooms:cleanRooms(rooms)}
  const {type,scope,id,name}=group
  if(type==='server' && ['all','current'].includes(scope) && typeof id==='string' && /^[1-9]\d{0,19}$/.test(id)){
    return {members:[],rooms:[],group:{type,scope,id,name:label(name,64) || `Group ${id}`}}
  }
  if(type==='commander' && ['all','current','family'].includes(scope) || type==='everyone' && ['sub','parent','all'].includes(scope)){
    return {members:[],rooms:[],group:{type,scope}}
  }
  return null
}
function cleanSets(list){
  const out=[], slots=new Set(), ids=new Set()
  for(const s of Array.isArray(list)?list:[]){
    const name=text(s?.name,NAME_MAX)
    if(!name || typeof s.id!=='string' || !/^[0-9a-f]{16}$/.test(s.id) || ids.has(s.id) || !Number.isInteger(s.slot) || s.slot<1 || s.slot>MAX_SETS || slots.has(s.slot)) continue
    const to=recipients(s)
    if(!to) continue
    slots.add(s.slot); ids.add(s.id)
    out.push({id:s.id,slot:s.slot,name,...to,bind:cleanBind(s.bind)})
  }
  return out
}

// ---------- what a set means on this roster ----------
// The snapshot lists channels parent first with a depth: rebuild full paths.
export function roomPaths(channels){
  const stack=[]
  return channels.map(c=>{
    stack.length=Math.min(stack.length,c.depth ?? 0)
    const path=[...stack,c.name]
    stack.push(c.name)
    return {id:c.id,name:c.name,path}
  })
}
const samePath=(a,b)=>a.length===b.length && a.every((n,i)=>n===b[i])
// Hears a whisper: in voice and not deafened (the server sends them nothing
// otherwise, whisper-018).
export const hears=p=>!p.deaf && p.outputHardware!==false

// The server sends a frame once per target: someone named who also sits in a
// chosen room would hear everything twice (beta15: 100 frames for 50).
export const once=(people,rooms)=>people.filter(p=>!rooms.includes(p.channel)).map(p=>({id:p.id,ref:p.ref}))

function resolveRoom(room,rooms){
  const now=rooms.find(r=>r.id===room.id), there=rooms.filter(r=>r.id!==room.id && samePath(r.path,room.path))
  if(now && samePath(now.path,room.path)) return {status:'here',room:now}
  if(now && now.name===room.path.at(-1) && !there.length) return {status:'moved',room:now}
  if(now) return {status:there.length?'unsure':'renamed',options:[now,...there]}
  if(there.length===1) return {status:'recreated',room:there[0]}
  return there.length ? {status:'unsure',options:there} : {status:'missing'}
}
// A radio routes by rule, not by expanding the visible roster into a list.
// Count matching people in voice (including away and deafened). Even zero
// visible matches isn't proof of an empty route if a room is hidden.
export function resolveRadio({type,scope,id,name},s){
  const here=s.channels.find(c=>c.id===s.channel), room=here?.name || 'your room'
  const rooms=new Set()
  if(scope==='parent' && here?.parent!=='0') rooms.add(here?.parent)
  if(scope==='current' || scope==='family') rooms.add(s.channel)
  if(scope==='family' || scope==='sub'){
    // Snapshot is parent first, even for rooms whose people are hidden.
    for(const c of s.channels) if(c.parent===s.channel || rooms.has(c.parent)) rooms.add(c.id)
  }
  const within=channel=>scope==='all' || rooms.has(channel)
  const partial=s.channels.some(c=>within(c.id) && (c.roster==='unknown' || c.roster==='hidden'))
  const matches=p=>type==='everyone' || (type==='commander'?p.isChannelCommander:p.groups?.includes(id))
  const count=s.people.filter(p=>p.id!==s.self && p.outputHardware!==false && within(p.channel) && matches(p)).length
  const place={all:`on ${s.server}`,current:`in ${room}`,family:`in ${room} and the rooms under it`,sub:`in the rooms under ${room}`,parent:`in the room above ${room}`}[scope]
  const group=type==='server'?{type,scope,id}:{type,scope}
  const target=type==='commander'?'every commander':type==='server'?`members of ${name}`:'everyone'
  const why=type==='commander'?'No commanders in voice':type==='server'?`Nobody in ${name} is in voice`:'Nobody in voice there'
  return {radio:true,route:`${target} ${place}`,why,inVoice:`${count} in voice${partial?' in view':''}`,partial,
    people:[],rooms:[],count,targets:{group},review:false}
}
// set + snapshot -> {people, rooms, targets, count, review}
//   people[]: {uid, name, status: 'here'|'deaf'|'browse'|'offline', namesake?}
//   rooms[]:  {id, name, status: 'here'|'moved'|'recreated'|'renamed'|'unsure'|'missing', room?, options?, people}
//   targets:  what a whisper is sent to; count: different people who hear it
//   review:   something is left out until you decide
export function resolveSet(set,state){
  if(set.group) return resolveRadio(set.group,state)
  const here=state.people.filter(p=>p.id!==state.self), clients=new Map(), channels=new Map(), ears=new Set()
  const ear=p=>{ if(hears(p)) ears.add(p.uid || 'id:'+p.id) }
  const people=set.members.map(m=>{
    const live=here.filter(p=>p.uid===m.uid)
    for(const p of live){ clients.set(p.id,p); ear(p) }
    if(!live.length){
      // Reinstalled, or somebody else using their name: never assumed.
      const namesake=here.find(p=>p.name===m.name && p.uid && !set.members.some(x=>x.uid===p.uid))
      return {uid:m.uid,name:m.name,status:'offline',...(namesake?{namesake}:{})}
    }
    return {uid:m.uid,name:live[0].name,status:live.some(hears)?'here':live.some(p=>p.outputHardware!==false)?'deaf':'browse'}
  })
  const now=roomPaths(state.channels)
  const rooms=set.rooms.map(r=>{
    const out={id:r.id,name:r.path.at(-1),...resolveRoom(r,now)}
    if(!out.room) return {...out,people:0}
    channels.set(out.room.id,out.room.id)
    const inside=here.filter(p=>p.channel===out.room.id)
    inside.forEach(ear)
    return {...out,people:inside.filter(hears).length}
  })
  const to=[...channels.values()].slice(0,MAX_ROOMS)
  return {people,rooms,count:ears.size,
    targets:{clients:once([...clients.values()],to).slice(0,MAX_MEMBERS),channels:to},
    review:rooms.some(r=>r.status==='renamed' || r.status==='unsure' || r.status==='missing')}
}
export function listNames(names){
  if(names.length<3) return names.join(' and ')
  return names.length===3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length-2} more`
}
const people=n=>n===1?'1 person':`${n} people`
// Who or what is not reached, in words ('' when everyone is).
export function missing(r){
  const of=s=>r.people.filter(p=>p.status===s).map(p=>p.name), out=[]
  for(const [status,word] of [['offline','offline'],['deaf','deafened'],['browse','not in voice']]){
    const names=of(status)
    if(names.length) out.push(`${listNames(names)} ${names.length===1?'is':'are'} ${word}`)
  }
  const gone=r.rooms.filter(x=>x.status==='missing').map(x=>'#'+x.name), check=r.rooms.filter(x=>x.options).map(x=>'#'+x.name)
  if(gone.length) out.push(`${listNames(gone)} ${gone.length===1?'is':'are'} gone`)
  if(check.length) out.push(`${listNames(check)} ${check.length===1?'needs':'need'} a check`)
  return out.join(', ')
}
// "2 of 3 here · Mara is offline", "Mara, Dev and Sam · all 3 here"
export function summary(r){
  if(r.radio) return `Radio · Routes to ${r.route} · ${r.inVoice}`
  const out=[], n=r.people.length, ok=r.people.filter(p=>p.status==='here').length, rooms=r.rooms.filter(x=>x.room)
  if(n) out.push(ok<n ? `${ok} of ${n} here` : n===1 ? `${r.people[0].name} is here` : `${listNames(r.people.map(p=>p.name))} · ${n===2?'both':'all '+n} here`)
  if(rooms.length===1) out.push(`#${rooms[0].room.name}, ${rooms[0].people ? people(rooms[0].people) : 'empty'}`)
  else if(rooms.length) out.push(`${rooms.length} rooms, ${people(rooms.reduce((sum,x)=>sum+x.people,0))}`)
  const gone=missing(r)
  if(gone) out.push(gone)
  return out.join(' · ') || 'Nobody in it yet'
}

// ---------- saved sets ----------
const hex=bytes=>[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('')
export function createWhisperSets({storage=globalThis.localStorage}={}){
  // who: this connection's {server, uid}; null while disconnected.
  let who=null, ready=false, sets=[], writes=Promise.resolve()
  const watchers=new Set()
  const tell=()=>{ for(const fn of watchers) fn() }
  function read(){
    try {
      const d=JSON.parse(storage.getItem(STORE) ?? 'null')
      if(d?.v===1 && /^[0-9a-f]{32}$/.test(d.salt) && d.servers && typeof d.servers==='object' && !Array.isArray(d.servers)) return d
    } catch { /* corrupt: starts again on the next save */ }
    return null
  }
  async function keyOf(salt,w){
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode([salt,w.server,w.uid].join('\n')))
    return hex(new Uint8Array(digest).slice(0,16))
  }
  function save(){
    const mine=who, list=structuredClone(sets)
    writes=writes.then(async()=>{
      if(!mine) return
      const data=read() ?? {v:1,salt:hex(crypto.getRandomValues(new Uint8Array(16))),servers:{}}
      const key=await keyOf(data.salt,mine)
      if(list.length) data.servers[key]=list; else delete data.servers[key]
      if(Object.keys(data.servers).length) storage.setItem(STORE,JSON.stringify(data)); else storage.removeItem(STORE)
      api.unsaved=false
    }).catch(()=>{ api.unsaved=true; tell() })
    tell()
  }
  function nameError(name,except=null){
    if(!text(name,NAME_MAX)) return name?.trim() ? `Use up to ${NAME_MAX} characters.` : 'Name the set.'
    const folded=name.trim().toLocaleLowerCase()
    return sets.some(s=>s.id!==except && s.name.toLocaleLowerCase()===folded) ? 'You already have a set with that name.' : ''
  }
  const api={
    // True when the last save failed (storage full or blocked): the sets
    // still work until Soundstage closes.
    unsaved:false,
    get ready(){ return ready },
    get list(){ return sets },
    get freeSlot(){ return Array.from({length:MAX_SETS},(_,i)=>i+1).find(n=>!sets.some(s=>s.slot===n)) ?? 0 },
    watch(fn){ watchers.add(fn); return ()=>watchers.delete(fn) },
    nameError,
    get:id=>sets.find(s=>s.id===id),
    bySlot:slot=>sets.find(s=>s.slot===slot),
    // This connection's server and identity; null on disconnect.
    async attach(next){
      const mine=who=next?.server && next?.uid ? {server:next.server,uid:next.uid} : null
      sets=[]; ready=false
      tell()
      if(!mine) return
      await writes
      const data=read(), key=data && await keyOf(data.salt,mine)
      if(who!==mine) return
      sets=cleanSets(data?.servers[key]); ready=true
      tell()
    },
    create({name,members=[],rooms=[],group=null,bind=null}){
      const slot=api.freeSlot, error=!ready ? 'Connect to a server first.' : !slot ? `You can have ${MAX_SETS} sets on a server.` : nameError(name)
      if(error) return {error}
      const to=recipients({members,rooms,group})
      if(!to) return {error:'Choose a radio target.'}
      const set={id:hex(crypto.getRandomValues(new Uint8Array(8))),slot,name:name.trim(),...to,bind:cleanBind(bind)}
      sets=[...sets,set]; save()
      return {set}
    },
    update(id,patch){
      const old=api.get(id), error=!old ? 'This set was deleted.' : 'name' in patch ? nameError(patch.name,id) : ''
      if(error) return {error}
      const to=recipients({...old,...patch})
      if(!to) return {error:'Choose a radio target.'}
      const set={id,slot:old.slot,name:patch.name?.trim() ?? old.name,...to,bind:'bind' in patch?cleanBind(patch.bind):old.bind}
      sets=sets.map(s=>s.id===id?set:s); save()
      return {set}
    },
    remove(id){ if(api.get(id)){ sets=sets.filter(s=>s.id!==id); save() } },
    move(id,by){
      const from=sets.findIndex(s=>s.id===id), to=from+by
      if(from<0 || to<0 || to>=sets.length) return
      const next=[...sets]; next.splice(to,0,...next.splice(from,1)); sets=next; save()
    },
    // Remember the name each member uses now: it is how an offline one is listed.
    learn(state){
      const names=new Map(state.people.map(p=>[p.uid,p.name]))
      let changed=false
      const next=sets.map(s=>({...s,members:s.members.map(m=>{
        const name=names.get(m.uid)
        if(!name || name===m.name) return m
        changed=true; return {uid:m.uid,name}
      })}))
      if(changed){ sets=next; save() }
    },
  }
  return api
}
