// Which room a saved "Land in channel" / "When I leave voice, go to" means.
// Pure (no DOM): ui/app.js asks it, invites.mjs asks it in main, and the
// lane's logic check runs it in node.
//
// A saved room is {id, path} (TeamSpeak channel id + every name from the top
// level down) for one server, beside the text you typed. Two branches may
// each hold a "Raid", so a bare name is only a question: it is resolved once,
// when exactly one room answers to it, and then kept as id + path.
const ROOM_ID=/^\d{1,20}$/, NAME_MAX=64, DEPTH_MAX=33
export const ROOM_TEXT_MAX=200
// The same separator as the Ctrl+K finder; a typed path may use / as well.
const SEP=' › '

// {id, path} from storage or IPC, or null when anything about it is off.
export function cleanRoom(v){
  if(typeof v?.id!=='string' || !ROOM_ID.test(v.id) || v.id==='0' || !Array.isArray(v.path) || !v.path.length || v.path.length>DEPTH_MAX) return null
  const ok=v.path.every(n=>typeof n==='string' && n && n.length<=NAME_MAX && !/[\p{Cc}\p{Bidi_Control}]/u.test(n))
  return ok?{id:v.id,path:[...v.path]}:null
}
export const pathText=path=>(path ?? []).join(SEP)
// Session.snapshot's preorder walk ({id, name, depth, locked}) with full paths.
export function withPaths(channels){
  const stack=[]
  return (channels ?? []).map(c=>{
    stack.length=Math.min(stack.length,c.depth)
    stack.push(c.name)
    return {id:c.id,name:c.name,locked:!!c.locked,path:[...stack]}
  })
}
export function roomRef(channels,id){
  const r=withPaths(channels).find(c=>c.id===id)
  return r?cleanRoom({id:r.id,path:r.path}):null
}
const same=(a,b)=>a.length===b.length && a.every((n,i)=>n===b[i])
const fold=s=>s.toLocaleLowerCase()
// Rooms a typed name means: the exact name first, then the same name in
// another case, then a typed path ("Gaming / Raid", from any level).
function named(rooms,text){
  const exact=rooms.filter(r=>r.name===text)
  if(exact.length) return exact
  const loose=rooms.filter(r=>fold(r.name)===fold(text))
  if(loose.length) return loose
  const parts=text.split(/[/›]/).map(s=>s.trim()).filter(Boolean)
  if(parts.length<2) return []
  const tail=r=>r.path.slice(-parts.length)
  const full=rooms.filter(r=>same(tail(r),parts))
  return full.length?full:rooms.filter(r=>same(tail(r).map(fold),parts.map(fold)))
}

// saved: {ref:{id,path}|null, text}. Answers:
//   {status:'none'}                nothing saved
//   {status:'ok', room}            that room, where it was (or the only one by that name)
//   {status:'changed', room, how}  the same id, now 'renamed' or 'moved'
//   {status:'replaced', room}      the id is gone; another room sits at its exact path
//   {status:'ambiguous', rooms}    more than one room could be meant
//   {status:'missing'}
export function resolveRoom(channels,saved){
  const ref=cleanRoom(saved?.ref), text=typeof saved?.text==='string'?saved.text.trim():''
  if(!ref && !text) return {status:'none'}
  const rooms=withPaths(channels)
  if(ref){
    const byId=rooms.find(r=>r.id===ref.id), atPath=rooms.filter(r=>r.id!==ref.id && same(r.path,ref.path))
    if(byId && same(byId.path,ref.path)) return {status:'ok',room:byId}
    // The room you saved went elsewhere and another took its place.
    if(byId && atPath.length) return {status:'ambiguous',rooms:[byId,...atPath]}
    if(byId) return {status:'changed',room:byId,how:byId.name===ref.path.at(-1)?'moved':'renamed'}
    if(atPath.length===1) return {status:'replaced',room:atPath[0]}
    if(atPath.length) return {status:'ambiguous',rooms:atPath}
    return {status:'missing'}
  }
  const found=named(rooms,text)
  return found.length===1?{status:'ok',room:found[0]}:found.length?{status:'ambiguous',rooms:found}:{status:'missing'}
}
// What to do with the answer. voice: your microphone would open there.
//   'go' straight there | 'ask' first | 'missing' | 'none'
// A changed room is only a question when a saved password would be sent to
// it or voice would start in it; a plain move in Browse just goes.
export function roomStep(found,{voice=false}={}){
  if(found.status==='none' || found.status==='missing') return found.status
  if(found.status==='ok') return 'go'
  if(found.status==='ambiguous') return 'ask'
  return found.room.locked || voice ? 'ask' : 'go'
}
