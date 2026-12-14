// Non-secret user preferences on this device: transmit mode, voice activation
// threshold, member list visibility and audio device hints. Never server
// addresses, nicknames, passwords, keys or session state. Every field is
// validated on read and write; storage that is unavailable, full or corrupt
// falls back to defaults and never throws.
const storageEntry='soundstage.prefs.v1'
export const defaults=Object.freeze({mode:'vad',threshold:12,members:true,input:null,output:null})
function device(value){
  if(!value || typeof value!=='object') return null
  const {id,label}=value
  // Chromium device IDs are opaque per-profile tokens; '' (system default) is not a hint.
  if(typeof id!=='string' || !/^[\w-]{1,128}$/.test(id)) return null
  const name=typeof label==='string' ? label.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,120) : ''
  return {id,label:name || 'Saved device'}
}
function clean(value){
  const v=value && typeof value==='object' ? value : {}
  const level=Math.round(Number(v.threshold))
  return {
    mode:v.mode==='ptt' ? 'ptt' : 'vad',
    threshold:Number.isFinite(level) ? Math.min(100,Math.max(1,level)) : defaults.threshold,
    members:typeof v.members==='boolean' ? v.members : defaults.members,
    input:device(v.input),
    output:device(v.output)
  }
}
function read(){
  try {
    const data=JSON.parse(localStorage.getItem(storageEntry) ?? 'null')
    return data?.v===1 ? clean(data) : {...defaults}
  } catch { return {...defaults} }
}
let current=read()
export const prefs={
  get:name=>current[name],
  // Merge validated fields only; unknown names are dropped.
  set(changes){
    current=clean({...current,...changes})
    try { localStorage.setItem(storageEntry,JSON.stringify({v:1,...current})) } catch { /* memory only */ }
    return current
  }
}
