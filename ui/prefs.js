// Non-secret user preferences on this device: transmit mode, voice activation
// threshold, whether to join voice muted, Browse or voice on connect, member list visibility, audio
// device hints and microphone processing (noise suppression mode, echo
// cancellation, auto gain). Never server addresses, nicknames, passwords, keys
// or session state. Every field is validated on read and write; storage that
// is unavailable, full or corrupt falls back to defaults and never throws.
const storageEntry='soundstage.prefs.v1'
// joinMuted false: joining voice goes live on voice activity (the default).
// connectMode 'browse' (default): connect with voice off (TeamSpeak lists you
// in a channel with sound off) and join by clicking a channel; 'voice' joins
// voice right away. clickJoins true: clicking a channel while browsing joins
// voice there; false moves you and stays in Browse.
// 'standard' adds no delay; the AI modes add 18.7 ms (see noise-filter.js).
const SUPPRESSION=['off','standard','ai-fast','ai-balanced']
const CONNECT_MODES=['browse','voice']
export const defaults=Object.freeze({mode:'vad',threshold:12,joinMuted:false,members:true,input:null,output:null,noiseSuppression:'standard',echoCancellation:true,autoGainControl:true,connectMode:'browse',clickJoins:true})
function device(value){
  if(!value || typeof value!=='object') return null
  const {id,label}=value
  // Chromium device IDs are opaque per-profile tokens; '' (system default) is not a hint.
  if(typeof id!=='string' || !/^[\w-]{1,128}$/.test(id)) return null
  const name=typeof label==='string' ? label.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,120) : ''
  return {id,label:name || 'Saved device'}
}
const flag=(value,fallback)=>typeof value==='boolean' ? value : fallback
function clean(value){
  const v=value && typeof value==='object' ? value : {}
  const level=Math.round(Number(v.threshold))
  return {
    mode:v.mode==='ptt' ? 'ptt' : 'vad',
    threshold:Number.isFinite(level) ? Math.min(100,Math.max(1,level)) : defaults.threshold,
    joinMuted:flag(v.joinMuted,defaults.joinMuted),
    members:flag(v.members,defaults.members),
    input:device(v.input),
    output:device(v.output),
    noiseSuppression:SUPPRESSION.includes(v.noiseSuppression) ? v.noiseSuppression : defaults.noiseSuppression,
    echoCancellation:flag(v.echoCancellation,defaults.echoCancellation),
    autoGainControl:flag(v.autoGainControl,defaults.autoGainControl),
    connectMode:CONNECT_MODES.includes(v.connectMode) ? v.connectMode : defaults.connectMode,
    clickJoins:flag(v.clickJoins,defaults.clickJoins)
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

// Local Follow list and visibility choice, keyed by a salted digest of
// server endpoint + active identity. No addresses, room names or people.
const followEntry='soundstage.tree.follow.v1'
export async function roomPrefs(endpoint,identity){
  const read=()=>{
    try {
      const data=JSON.parse(localStorage.getItem(followEntry))
      if(/^[0-9a-f]{32}$/.test(data?.salt) && data.rooms && typeof data.rooms==='object' && !Array.isArray(data.rooms)) return data
    } catch { /* unavailable or damaged */ }
  }
  const hex=b=>[...b].map(v=>v.toString(16).padStart(2,'0')).join('')
  const salt=read()?.salt ?? hex(crypto.getRandomValues(new Uint8Array(16)))
  const input=new TextEncoder().encode(JSON.stringify([salt,endpoint,identity]))
  const key=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',input)))
  const saved=read()?.rooms[key], valid=id=>typeof id==='string' && /^\d{1,20}$/.test(id)
  return {only:saved?.only===true,ids:new Set(Array.isArray(saved?.ids)?saved.ids.filter(valid):[]),
    save(ids,only){
      const data=read() ?? {salt,rooms:{}}
      if(data.salt!==salt) return
      if(ids.size || only) data.rooms[key]={ids:[...ids].filter(valid),only}
      else delete data.rooms[key]
      try { localStorage.setItem(followEntry,JSON.stringify(data)) } catch { /* this run only */ }
    }}
}

// Pro voice & audio (soundstage.audioPro.v1), kept apart from
// soundstage.prefs.v1 so that entry's field set never changes. Levels and
// timings only. Nothing is written until the user changes one of them.
//   inputGain     microphone input gain, % (0-200, 100 = unchanged)
//   pttReleaseMs  push to talk keeps sending this long after release (0-1000)
//   ducking       stream audio is lowered by this % while others talk (0-80, 0 = off)
//   notifyVolume  notification and feedback tone volume, % (0-100)
//   quietMode     do not disturb: no chimes, message alerts, overlay toasts or desktop notifications
//   muteSounds    short tones when you mute, unmute, deafen or undeafen
const audioProEntry='soundstage.audioPro.v1'
export const audioProDefaults=Object.freeze({inputGain:100,pttReleaseMs:200,ducking:0,notifyVolume:70,quietMode:false,muteSounds:true})
const AUDIO_PRO_RANGES={inputGain:[0,200],pttReleaseMs:[0,1000],ducking:[0,80],notifyVolume:[0,100]}
function cleanAudioPro(value){
  const v=value && typeof value==='object' ? value : {}, out={}
  for(const [name,[min,max]] of Object.entries(AUDIO_PRO_RANGES)){
    const raw=v[name], n=typeof raw==='number' || (typeof raw==='string' && raw.trim()) ? Math.round(Number(raw)) : NaN
    out[name]=Number.isFinite(n) ? Math.min(max,Math.max(min,n)) : audioProDefaults[name]
  }
  out.quietMode=flag(v.quietMode,audioProDefaults.quietMode)
  out.muteSounds=flag(v.muteSounds,audioProDefaults.muteSounds)
  return out
}
let audio=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(audioProEntry) ?? 'null')
    return data?.v===1 ? cleanAudioPro(data) : {...audioProDefaults}
  } catch { return {...audioProDefaults} }
})()
const audioListeners=new Set()
export const audioPro={
  get:name=>audio[name],
  // Merge validated fields only; unknown names are dropped.
  set(changes){
    const next=cleanAudioPro({...audio,...changes})
    if(Object.keys(next).every(k=>next[k]===audio[k])) return {...audio}
    audio=next
    try { localStorage.setItem(audioProEntry,JSON.stringify({v:1,...audio})) } catch { /* memory only */ }
    for(const fn of audioListeners) fn({...audio})
    return {...audio}
  },
  // fn(values) after every effective change; returns an unsubscribe.
  watch(fn){ audioListeners.add(fn); return ()=>audioListeners.delete(fn) }
}

// Desktop overlay (soundstage.overlay.v1), off by default. Layout and display
// choices only; never names, messages or server details. overlay.mjs
// validates the same fields again. Nothing is written until the user changes
// a setting or drops the overlay somewhere.
const overlayEntry='soundstage.overlay.v1'
export const overlayCorners=['top-left','top-right','bottom-left','bottom-right']
export const overlayDefaults=Object.freeze({enabled:false,mode:'speaking-only',position:'top-left',custom:null,display:null,
  opacity:85,compact:false,toasts:true,hideText:false,self:false,hotkey:'CommandOrControl+Shift+O'})
const MODIFIERS=['CommandOrControl','Control','Alt','Shift','Super']
// 1-3 distinct modifiers (not only Shift), then a letter, digit or F1-F24.
export function overlayHotkey(value){
  if(typeof value!=='string' || value.length>64) return null
  const parts=value.split('+'), key=parts.pop()
  if(!/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/.test(key) || !parts.length || parts.length>3 || new Set(parts).size!==parts.length) return null
  if(!parts.every(p=>MODIFIERS.includes(p)) || parts.every(p=>p==='Shift') || (parts.includes('CommandOrControl') && parts.includes('Control'))) return null
  return value
}
function cleanOverlay(value){
  const v=value && typeof value==='object' ? value : {}
  const unit=n=>typeof n==='number' && Number.isFinite(n) ? Math.min(1,Math.max(0,n)) : null
  const x=unit(v.custom?.x), y=unit(v.custom?.y), custom=x===null || y===null ? null : {x,y}
  const opacity=Math.round(Number(v.opacity))
  const flag=(name)=>typeof v[name]==='boolean' ? v[name] : overlayDefaults[name]
  return {
    enabled:flag('enabled'),
    mode:v.mode==='always' ? 'always' : 'speaking-only',
    position:overlayCorners.includes(v.position) || (v.position==='custom' && custom) ? v.position : overlayDefaults.position,
    custom,
    display:Number.isSafeInteger(v.display) ? v.display : null,
    opacity:Number.isFinite(opacity) ? Math.min(100,Math.max(40,opacity)) : overlayDefaults.opacity,
    compact:flag('compact'), toasts:flag('toasts'), hideText:flag('hideText'), self:flag('self'),
    hotkey:overlayHotkey(v.hotkey) ?? overlayDefaults.hotkey
  }
}
// Quality-of-life settings (soundstage.qol.v1): Auto-Away (off by default),
// push-to-talk / whisper mic clicks (on by default; they only ever play
// in push to talk or while whispering) and the built-in sound theme
// ('soundstage' by default; see chimes.js). Nothing is written until changed.
const qolEntry='soundstage.qol.v1'
export const awayChoices=[0,300,600,900,1800]
export const soundThemes=Object.freeze(['soundstage','classic','minimal'])
export const qolDefaults=Object.freeze({awayAfter:0,awayOnLock:false,awayMute:false,micClicks:true,soundTheme:'soundstage'})
function cleanQol(value){
  const v=value && typeof value==='object' ? value : {}
  const after=Number(v.awayAfter)
  return {
    awayAfter:awayChoices.includes(after) ? after : qolDefaults.awayAfter,
    awayOnLock:flag(v.awayOnLock,qolDefaults.awayOnLock),
    awayMute:flag(v.awayMute,qolDefaults.awayMute),
    micClicks:flag(v.micClicks,qolDefaults.micClicks),
    soundTheme:soundThemes.includes(v.soundTheme) ? v.soundTheme : qolDefaults.soundTheme
  }
}
let qol=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(qolEntry) ?? 'null')
    return data?.v===1 ? cleanQol(data) : {...qolDefaults}
  } catch { return {...qolDefaults} }
})()
export const qolPrefs={
  get:()=>({...qol}),
  set(changes){
    qol=cleanQol({...qol,...changes})
    try { localStorage.setItem(qolEntry,JSON.stringify({v:1,...qol})) } catch { /* memory only */ }
    return {...qol}
  }
}

let overlay=(()=>{
  try {
    const data=JSON.parse(localStorage.getItem(overlayEntry) ?? 'null')
    return data?.v===1 ? cleanOverlay(data) : {...overlayDefaults}
  } catch { return {...overlayDefaults} }
})()
export const overlayPrefs={
  get:()=>({...overlay}),
  set(changes){
    overlay=cleanOverlay({...overlay,...changes})
    try { localStorage.setItem(overlayEntry,JSON.stringify({v:1,...overlay})) } catch { /* memory only */ }
    return {...overlay}
  }
}
