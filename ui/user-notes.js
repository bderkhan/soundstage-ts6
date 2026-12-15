// Local nicknames (aliases) and private notes, kept by the member's public
// TeamSpeak UID (the same key as ui/user-audio.js), never by the numeric client
// id the server hands out again. Only you see them: nothing is sent to the
// server or to the person. Stored in soundstage.userNotes.v1, written only
// once you set an alias or a note; clearing both removes the entry (and the
// key when it is the last one).
//
// The real server nickname stays the person's identity everywhere it matters
// (Copy Nickname, moderation dialogs, mentions, DM binding); the alias is a
// display label with a "(server name: …)" tooltip wherever it is shown.
const ENTRY='soundstage.userNotes.v1', LIMIT=500
export const ALIAS_MAX=40, NOTE_MAX=280
// TeamSpeak UIDs are base64 hashes (28 or 44 characters); allow a little slack.
const UID=/^[A-Za-z0-9+/=._-]{1,64}$/
const validUid=uid=>typeof uid==='string' && UID.test(uid)
// Control characters (a note keeps its line breaks) and bidi controls, which
// could reorder the name shown next to it.
const STRIP_LINE=/[\p{Cc}\p{Bidi_Control}]/gu
const STRIP_NOTE=/(?!\n)[\p{Cc}\p{Bidi_Control}]/gu
// Whole code points up to max UTF-16 units (the input's maxLength measure).
function clamp(text,max){
  if(text.length<=max) return text
  let out=''
  for(const ch of text){ if(out.length+ch.length>max) break; out+=ch }
  return out
}
function clean(value,max,lines){
  let s=typeof value==='string' ? value : value==null ? '' : String(value)
  if(lines) s=s.replace(/\r\n?/g,'\n')
  s=s.replace(lines?STRIP_NOTE:STRIP_LINE,'').trim()
  return clamp(s,max).trim()
}
export const cleanAlias=value=>clean(value,ALIAS_MAX,false)
export const cleanNote=value=>clean(value,NOTE_MAX,true)

// uid -> {alias, note}; insertion order is least recently edited first.
function load(){
  const map=new Map()
  try {
    const raw=JSON.parse(localStorage.getItem(ENTRY) ?? 'null')
    if(raw?.v!==1 || !Array.isArray(raw.users)) return map
    for(const entry of raw.users.slice(-LIMIT)){
      if(!Array.isArray(entry) || !validUid(entry[0]) || !entry[1] || typeof entry[1]!=='object') continue
      const alias=cleanAlias(entry[1].alias), note=cleanNote(entry[1].note)
      map.delete(entry[0])
      if(alias || note) map.set(entry[0],{alias,note})
    }
  } catch { /* unreadable: starts empty, rewritten on the next change */ }
  return map
}
let data=load()
const listeners=new Set()
function store(){
  while(data.size>LIMIT) data.delete(data.keys().next().value)
  try {
    if(data.size) localStorage.setItem(ENTRY,JSON.stringify({v:1,users:[...data].map(([uid,e])=>[uid,{...(e.alias?{alias:e.alias}:{}),...(e.note?{note:e.note}:{})}])}))
    else localStorage.removeItem(ENTRY)
  } catch { /* storage unavailable: this run only */ }
}
function emit(uid){
  const value=get(uid)
  for(const fn of listeners){ try { fn(uid,value) } catch { /* one view must not stop the others */ } }
}

// {alias, note} for a UID, or null when neither is set.
export function get(uid){
  const e=validUid(uid) ? data.get(uid) : null
  return e ? {alias:e.alias,note:e.note} : null
}
// Set either field (a missing field keeps its value). Both empty clears.
// Returns what is stored now ({alias, note} or null).
export function set(uid,{alias,note}={}){
  if(!validUid(uid)) return null
  const old=data.get(uid) ?? {alias:'',note:''}
  const next={alias:alias===undefined?old.alias:cleanAlias(alias),note:note===undefined?old.note:cleanNote(note)}
  if(next.alias===old.alias && next.note===old.note) return get(uid)
  data.delete(uid)
  if(next.alias || next.note) data.set(uid,next)
  store(); emit(uid)
  return get(uid)
}
export function clear(uid){
  if(!validUid(uid) || !data.has(uid)) return
  data.delete(uid)
  store(); emit(uid)
}
export const hasCustom=uid=>validUid(uid) && data.has(uid)
// The name to show for a roster entry ({uid, name}): your alias, else theirs.
export const displayName=user=>get(user?.uid)?.alias || user?.name || ''
// Tooltip: "<Alias> (server name: <real name>)", or the real name alone.
export function title(user){
  const alias=get(user?.uid)?.alias
  return alias ? `${alias} (server name: ${user?.name ?? ''})` : user?.name ?? ''
}
// fn(uid, {alias, note} | null) after every change, here or in another window.
export function subscribe(fn){ listeners.add(fn); return ()=>listeners.delete(fn) }
addEventListener('storage',e=>{
  if(e.key!==ENTRY && e.key!==null) return
  const before=data
  data=load()
  for(const uid of new Set([...before.keys(),...data.keys()])){
    const a=before.get(uid), b=data.get(uid)
    if(a?.alias!==b?.alias || a?.note!==b?.note) emit(uid)
  }
})

// ---- Roster rows (channel tree, member list)
const SVG='http://www.w3.org/2000/svg'
function noteIcon(){
  const svg=document.createElementNS(SVG,'svg'), path=document.createElementNS(SVG,'path')
  svg.setAttribute('viewBox','0 0 16 16'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('class','unNoteIcon')
  path.setAttribute('d','M3 2.5h7l3 3v8H3zM10 2.5v3h3M5.5 8h5M5.5 10.5h3.5')
  svg.append(path)
  return svg
}
const preview=note=>{ const one=note.replace(/\s+/g,' '); return one.length>140 ? clamp(one,139).trimEnd()+'…' : one }
// Marks a row whose label (first non-avatar span or b) shows displayName(p):
// the "(server name: …)" tooltip on the label and a small note badge after
// it. The row's accessible name gains the same facts.
export function paint(row,p){
  const e=get(p?.uid)
  if(!row || !e) return
  const name=[...row.children].find(c=>(c.tagName==='SPAN' || c.tagName==='B') && !c.classList.contains('avatar'))
  const said=[]
  if(e.alias && name){
    name.title=title(p); name.classList.add('unAliased')
    said.push(`server name ${p.name}`)
  }
  if(e.note){
    const mark=document.createElement('i')
    mark.className='unNoteMark'; mark.title=`Private note: ${preview(e.note)}`
    mark.append(noteIcon())
    if(name) name.after(mark); else row.append(mark)
    said.push('has a private note')
  }
  const label=row.getAttribute('aria-label')
  if(label && said.length) row.setAttribute('aria-label',`${label}, ${said.join(', ')}`)
}

export const userNotes={get,set,clear,hasCustom,displayName,title,subscribe,paint,cleanAlias,cleanNote,validUid,ALIAS_MAX,NOTE_MAX}
