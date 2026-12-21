import {output} from './output.js'
import {audioPro,qolPrefs,soundThemes} from './prefs.js'
// Short synthesized notification tones and mic clicks; no bundled audio files.
// They play only on the speakers chosen for voice (output.subscribe), never
// while those are paused or lost, never while deafened (except mute/deafen
// feedback), and Notification volume (Notifications & Chat) scales
// notifications/feedback. Three built-in themes (soundstage.qol.v1
// soundTheme); any sound event may instead use a custom local file the user
// chose (decoded once by ui/soundpack.js, see sounds.mjs), which follows the
// same speakers, deafen, Quiet mode and volume rules and falls back to the
// theme's tone whenever it cannot play.
const STORAGE_ENTRY='soundstage.chimes.v1'
// Spoken join announcement (off by default): '1' on, else off.
const ANNOUNCE_ENTRY='soundstage.joinAnnounce.v1'
// [frequency Hz, start s, length s]
const soundstageTones={
  dm:[[659.25,0,.11],[880,.09,.18]],
  mention:[[783.99,0,.08],[987.77,.07,.08],[1318.51,.14,.22]],
  server:[[523.25,0,.1],[659.25,.09,.1],[783.99,.18,.2]],
  poke:[[880,0,.06],[880,.11,.06],[1046.5,.22,.1]],
  join:[[587.33,0,.09],[880,.08,.15]],
  leave:[[880,0,.09],[587.33,.08,.15]],
  // Feedback for your own microphone and speakers: two soft notes down for
  // mute, up for unmute; a lower, wider three-note fall/rise for deafen.
  mute:[[783.99,0,.06],[523.25,.065,.1]],
  unmute:[[523.25,0,.06],[783.99,.065,.1]],
  deafen:[[659.25,0,.06],[493.88,.06,.06],[329.63,.12,.12]],
  undeafen:[[329.63,0,.06],[493.88,.06,.06],[659.25,.12,.12]],
  // Local recording started / stopped (played on this device only, never recorded).
  recordStart:[[698.46,0,.06],[1046.5,.06,.12]],
  recordStop:[[1046.5,0,.06],[698.46,.06,.12]],
  // Paused / resumed: the same two notes as ticks, over in 120 ms.
  recordPause:[[1046.5,0,.04],[698.46,.06,.06]],
  recordResume:[[698.46,0,.04],[1046.5,.06,.06]]
}
// Mic clicks: push-to-talk and push-to-whisper key edges. Each cue is over
// in under 60 ms (short enough for echo cancellation on speakers), they are
// never debounced, and a cue starts no earlier than the previous one ended,
// so a rapid tap still gives a clean press click and then a release click.
export const cues={
  pttOn:[[1567.98,0,.022],[2093,.018,.03]],
  pttOff:[[1046.5,0,.022],[698.46,.018,.034]],
  whisperOn:[[1318.51,0,.018],[1760,.02,.018],[2349.32,.04,.016]],
  whisperOff:[[1760,0,.018],[1318.51,.02,.018],[880,.04,.016]]
}
// Built-in themes. wave/attack/tail shape every note; scale and clickScale
// multiply the notification and click levels.
//  soundstage  warm sine chimes and soft clicks (the original sounds)
//  classic     short percussive triangle blips and snappy square clicks
//  minimal     one soft, low-level sine tick per event
const THEMES={
  soundstage:{wave:'sine',attack:.012,tail:.02,scale:1,clickWave:'sine',clickScale:1,tones:soundstageTones,cues},
  classic:{wave:'triangle',attack:.002,tail:.01,scale:1,clickWave:'square',clickScale:.45,
    tones:{
      dm:[[1318.51,0,.05],[1760,.055,.08]],
      mention:[[1567.98,0,.04],[1567.98,.05,.04],[2093,.1,.09]],
      server:[[1046.5,0,.05],[1318.51,.05,.05],[1567.98,.1,.08]],
      poke:[[1760,0,.035],[1760,.06,.035],[1760,.12,.035],[2349.32,.18,.06]],
      join:[[1174.66,0,.045],[1567.98,.05,.07]],
      leave:[[1567.98,0,.045],[1174.66,.05,.07]],
      mute:[[1046.5,0,.035],[698.46,.04,.05]],
      unmute:[[698.46,0,.035],[1046.5,.04,.05]],
      deafen:[[880,0,.035],[659.25,.04,.035],[440,.08,.06]],
      undeafen:[[440,0,.035],[659.25,.04,.035],[880,.08,.06]],
      recordStart:[[1396.91,0,.035],[2093,.04,.06]],
      recordStop:[[2093,0,.035],[1396.91,.04,.06]],
      recordPause:[[2093,0,.02],[1396.91,.03,.03]],
      recordResume:[[1396.91,0,.02],[2093,.03,.03]]
    },
    cues:{
      pttOn:[[2637.02,0,.012],[3135.96,.014,.016]],
      pttOff:[[1975.53,0,.012],[1318.51,.014,.016]],
      whisperOn:[[2793.83,0,.01],[3520,.013,.01],[4186.01,.026,.012]],
      whisperOff:[[3520,0,.01],[2793.83,.013,.01],[1760,.026,.012]]
    }},
  minimal:{wave:'sine',attack:.004,tail:.01,scale:.5,clickWave:'sine',clickScale:.6,
    tones:{
      dm:[[1174.66,0,.05]], mention:[[1318.51,0,.06]], server:[[987.77,0,.05]], poke:[[1567.98,0,.05]],
      join:[[880,0,.045]], leave:[[659.25,0,.045]],
      mute:[[523.25,0,.04]], unmute:[[783.99,0,.04]], deafen:[[392,0,.05]], undeafen:[[587.33,0,.05]],
      recordStart:[[1046.5,0,.04]], recordStop:[[698.46,0,.04]], recordPause:[[1046.5,0,.03],[698.46,.05,.03]], recordResume:[[698.46,0,.03],[1046.5,.05,.03]]
    },
    cues:{pttOn:[[1760,0,.016]], pttOff:[[1318.51,0,.016]], whisperOn:[[2093,0,.014]], whisperOff:[[1567.98,0,.014]]}}
}
export const themeNames=soundThemes
const theme=()=>THEMES[qolPrefs.get().soundTheme] ?? THEMES.soundstage
// Events a custom file can replace (the same list main accepts, sounds.mjs).
export const customEvents=Object.freeze(['dm','mention','server','poke','join','leave','mute','unmute','deafen','undeafen','pttOn','pttOff','recordStart','recordStop','recordPause','recordResume','announce'])
// A custom sound plays at most 5 s; push-to-talk clicks only their first 0.5 s.
export const MAX_SECONDS=5, CLICK_SECONDS=.5
// The join announcement may speak for up to 10 s.
export const ANNOUNCE_SECONDS=10
const limitOf=kind=>kind==='announce'?ANNOUNCE_SECONDS:MAX_SECONDS
const CLICKS=new Set(['pttOn','pttOff'])
const custom=new Map()
// Built-in sounds that are files (the announcement voice), decoded once.
const builtIn=new Map()
let announceOn=false, announceEnd=0
try { announceOn=localStorage.getItem(ANNOUNCE_ENTRY)==='1' } catch { /* memory only */ }
// Local feedback: confirms what you just did, so it also sounds when you
// deafen and never waits behind a notification chime.
const FEEDBACK=new Set(['mute','unmute','deafen','undeafen'])
// Master level at 100% notification volume (70%, the default, is the
// original 0.07); feedback tones sit a little below notifications.
const FULL=.1, FEEDBACK_LEVEL=.75, CLICK=.06
let enabled=true
try { enabled=localStorage.getItem(STORAGE_ENTRY)!=='0' } catch { /* memory only */ }
// Confirmed sink id ('' = system default) or null = stay silent.
let sink=null, ctx=null, device=null, idle, idleAt=0, last=-Infinity, lastFeedback=-Infinity, unsubscribe, cueEnd=0, lastCue=null
function stop(){
  clearTimeout(idle); idleAt=0
  const c=ctx
  ctx=null; device=null; cueEnd=0; lastCue=null
  c?.close().catch(()=>{})
}
// Master gain for a tone kind at the current notification volume (custom
// sounds use the same level; theme scaling applies to built-in tones only).
// The spoken announcement sits about 14 dB above the tones (a recorded
// voice at the tones' gain measured -44 LUFS, under voice chat at about
// -20): the built-in clip lands near -30 LUFS at the default 70%.
const ANNOUNCE_BOOST=5
const level=kind=>FULL*audioPro.get('notifyVolume')/100*(FEEDBACK.has(kind)?FEEDBACK_LEVEL:kind==='announce'?ANNOUNCE_BOOST:1)
audioPro.watch(v=>{ if(v.quietMode || !v.notifyVolume) stop() })
// The page's view of the context clock lags the render position by up to
// about one callback buffer (baseLatency) plus scheduling jitter: notes get
// twice that as headroom, else their attack would be scheduled in the past
// and cut. A new context's clock can jump further while it starts.
const FRESH_LEAD=.05
const headroom=(c,lead,fresh)=>{
  const base=Number(c.baseLatency) || 0
  return Math.max(lead,2*base+.004,fresh?Math.max(FRESH_LEAD,3*base):0)
}
// Schedule a sound on a context for `target` (a sink id): {notes, wave} or a
// decoded {buffer, limit}. Returns {start, end} or false. The device is
// released `hold` ms after the sound (mic clicks keep it longer, so the next
// press is immediate). `cut` fades out a still-playing custom click first.
function schedule(sound,target,{level:gain,lead,attack,tail,after=0,hold=2500,cut=false}){
  try {
    if(ctx && device!==target) stop()
    let fresh=false
    if(!ctx){
      ctx=new AudioContext({latencyHint:'interactive',...(target?{sinkId:target}:{})})
      device=target; fresh=true
      const own=ctx
      // Never redirect: an unusable device just ends the tones.
      own.onerror=()=>{ if(ctx===own) stop() }
    }
    const t=Math.max(ctx.currentTime+headroom(ctx,lead,fresh),after), master=ctx.createGain()
    if(cut && lastCue && lastCue.ctx===ctx && lastCue.end>t){
      const {envelope,source}=lastCue
      envelope.gain.setValueAtTime(1,t); envelope.gain.linearRampToValueAtTime(0,t+.004)
      try { source.stop(t+.005) } catch { /* already stopped */ }
    }
    master.gain.value=gain
    master.connect(ctx.destination)
    let end=t
    if(sound.buffer){
      const source=ctx.createBufferSource(), envelope=ctx.createGain(), length=Math.min(sound.buffer.duration,sound.limit)
      source.buffer=sound.buffer
      envelope.gain.setValueAtTime(1,t)
      // A trimmed sound ends with a 5 ms fade instead of a click.
      if(sound.buffer.duration>length+.001){ envelope.gain.setValueAtTime(1,Math.max(t,t+length-.005)); envelope.gain.linearRampToValueAtTime(0,t+length) }
      source.connect(envelope).connect(master)
      source.start(t); source.stop(t+length)
      end=t+length
      if(cut) lastCue={ctx,envelope,source,end}
    }else{
      for(const [frequency,at,length] of sound.notes){
        const tone=ctx.createOscillator(), envelope=ctx.createGain()
        tone.type=sound.wave; tone.frequency.value=frequency
        envelope.gain.setValueAtTime(0,t+at)
        envelope.gain.linearRampToValueAtTime(1,t+at+attack)
        envelope.gain.exponentialRampToValueAtTime(.0001,t+at+length)
        tone.connect(envelope).connect(master)
        tone.start(t+at); tone.stop(t+at+length+tail)
        end=Math.max(end,t+at+length)
      }
    }
    if(ctx.state==='suspended') ctx.resume().catch(()=>{})
    const until=performance.now()+(end-ctx.currentTime)*1000+hold
    if(until>idleAt){ clearTimeout(idle); idleAt=until; idle=setTimeout(stop,until-performance.now()) }
    return {start:t,end}
  } catch { stop(); return false }
}
// A notification or feedback sound: the custom file when one is loaded and
// plays, otherwise the theme's tones.
function playKind(kind,target,gain,lead,after=0,hold){
  const own=custom.get(kind) ?? builtIn.get(kind), th=theme()
  if(own){
    const r=schedule({buffer:own.buffer,limit:limitOf(kind)},target,{level:gain,lead,attack:0,tail:0,after,hold})
    if(r) return r
  }
  // A file-only sound (the announcement) has no tones to fall back to.
  if(!th.tones[kind]) return false
  return schedule({notes:th.tones[kind],wave:th.wave},target,{level:gain*th.scale,lead,attack:th.attack,tail:th.tail,after,hold})
}
// A mic click: custom (first 0.5 s, cut by the next click) or the theme's.
function playCue(kind,target,lead,after,hold){
  const own=CLICKS.has(kind) && custom.get(kind), th=theme()
  if(own){
    const r=schedule({buffer:own.buffer,limit:CLICK_SECONDS},target,{level:CLICK,lead,attack:0,tail:0,after,hold,cut:true})
    // Only the first 60 ms hold back the next click; it cuts the rest.
    if(r) return {start:r.start,end:Math.min(r.end,r.start+.06)}
  }
  return schedule({notes:th.cues[kind],wave:th.clickWave},target,{level:CLICK*th.clickScale,lead,attack:.002,tail:0,after,hold,cut:true})
}
// Decodes a custom file without opening any audio device. Rejects files
// that do not decode, are silent-length or play longer than 5 s (10 s for
// the join announcement).
export async function decodeSound(bytes,kind){
  const data=bytes instanceof Uint8Array ? bytes.slice().buffer : bytes
  const buffer=await new OfflineAudioContext(1,1,48000).decodeAudioData(data)
  if(!buffer || !(buffer.duration>0)) throw Error('empty')
  if(buffer.duration>limitOf(kind)+.005) throw Error('long')
  return buffer
}
export const chimes={
  // Set by the owner: true while deafened.
  muted:()=>true,
  // Follow the speaker choice only while connected (like voice playback).
  attach(){
    unsubscribe??=output.subscribe(id=>{
      // A route change or a lost device cuts a tone already playing.
      if(id!==sink) stop()
      sink=id
    })
  },
  detach(){
    unsubscribe?.(); unsubscribe=undefined
    sink=null; stop()
  },
  get enabled(){return enabled},
  set enabled(on){
    enabled=!!on
    try { localStorage.setItem(STORAGE_ENTRY,enabled?'1':'0') } catch { /* memory only */ }
    if(!enabled) stop()
  },
  // Push-to-talk / whisper mic clicks: their own setting (soundstage.qol.v1).
  get clicks(){return qolPrefs.get().micClicks},
  set clicks(on){ qolPrefs.set({micClicks:!!on}) },
  // Built-in sound theme (soundstage.qol.v1 soundTheme).
  get theme(){return qolPrefs.get().soundTheme},
  set theme(name){ if(soundThemes.includes(name) && name!==chimes.theme) qolPrefs.set({soundTheme:name}) },
  // Custom sounds decoded by ui/soundpack.js: {buffer, label} or nothing.
  setCustom(kind,buffer,label){
    if(!customEvents.includes(kind)) return
    if(buffer) custom.set(kind,{buffer,label:String(label ?? '')})
    else custom.delete(kind)
  },
  hasCustom:kind=>custom.has(kind),
  // The bundled announcement voice, decoded by ui/soundpack.js.
  setBuiltIn(kind,buffer){ if(buffer) builtIn.set(kind,{buffer,label:'Built-in voice'}); else builtIn.delete(kind) },
  hasBuiltIn:kind=>builtIn.has(kind),
  // Spoken join announcement (off by default): when on, someone joining
  // your channel is announced (your clip, else the built-in voice) instead
  // of the join chime.
  get announce(){return announceOn},
  set announce(on){
    announceOn=!!on
    try { localStorage.setItem(ANNOUNCE_ENTRY,announceOn?'1':'0') } catch { /* memory only */ }
  },
  // Quiet mode / do not disturb: notification chimes and every message alert
  // (ui/notify.js) are held back while it is on.
  get quiet(){return audioPro.get('quietMode')},
  // A notification sound could play now (ui/notify.js decides which).
  get audible(){return enabled && !chimes.muted() && !audioPro.get('quietMode') && !!level('dm') && output.ready && sink!==null},
  level,
  stop,
  // Returns true when a tone was scheduled.
  play(kind){
    const notes=soundstageTones[kind], now=performance.now(), feedback=FEEDBACK.has(kind), gain=level(kind)
    if(!notes || !enabled || audioPro.get('quietMode') || !gain || !output.ready || sink===null) return false
    if(feedback){
      if(!audioPro.get('muteSounds') || now-lastFeedback<120) return false
      lastFeedback=now
    }else{
      if(chimes.muted() || now-last<350) return false
      last=now
    }
    if(kind==='join' && announceOn && (custom.has('announce') || builtIn.has('announce'))){
      // One announcement at a time: joins while it speaks are not stacked.
      if(now<announceEnd) return false
      const r=playKind('announce',sink,level('announce'),.03)
      if(r!==false){ announceEnd=now+(r.end-r.start)*1000+250; return true }
    }
    return playKind(kind,sink,gain,.03)!==false
  },
  // A mic click (pttOn, pttOff, whisperOn, whisperOff): never debounced and
  // independent of notification sounds; same speakers and deafen rules.
  cue(kind){
    if(!cues[kind] || !chimes.clicks || chimes.muted() || !output.ready || sink===null) return false
    const r=playCue(kind,sink,.008,cueEnd,15000)
    if(r===false) return false
    cueEnd=r.end
    return true
  },
  // Settings preview: push-to-talk press and release, then whisper press and
  // release. Plays whether or not clicks are on; while connected it follows
  // the voice speakers and deafen, before connecting the chosen speakers.
  // Returns '' when played, otherwise why not.
  preview(){
    const target=previewTarget()
    if(target===null) return 'Speakers unavailable. Choose speakers above to hear the clicks.'
    if(unsubscribe && chimes.muted()) return 'You are deafened. Undeafen to hear the clicks.'
    let at=0
    for(const [kind,gap] of [['pttOn',.16],['pttOff',.32],['whisperOn',.16],['whisperOff',0]]){
      const r=playCue(kind,target,.02,at)
      if(r===false) return 'Could not play on these speakers.'
      at=r.end+gap
    }
    cueEnd=at
    return ''
  },
  // Sound Pack preview of one event (or a theme sample: 'theme'). Plays even
  // with notification sounds off or in Quiet mode, because you asked for it;
  // follows the same speakers, deafen and Notification volume.
  // source: 'auto' (custom when set) or 'theme' (built-in only).
  sample(kind,source='auto'){
    const target=previewTarget()
    if(target===null) return 'Speakers unavailable. Choose speakers in Voice & Audio to hear sounds.'
    if(unsubscribe && chimes.muted()) return 'You are deafened. Undeafen to hear sounds.'
    if(!audioPro.get('notifyVolume')) return 'Notification volume is 0%. Raise it to hear sounds.'
    const saved=source==='theme' ? new Map(custom) : null
    if(saved) custom.clear()
    try {
      if(kind==='theme'){
        const first=playKind('dm',target,level('dm'),.02)
        if(first===false) return 'Could not play on these speakers.'
        const press=playCue('pttOn',target,.02,first.end+.25)
        if(press) playCue('pttOff',target,.02,press.end+.16)
        return ''
      }
      if(CLICKS.has(kind)) return playCue(kind,target,.02,0)===false ? 'Could not play on these speakers.' : ''
      if(kind==='announce' && !custom.has(kind) && !builtIn.has(kind)) return 'The announcement voice is still loading. Try again in a moment.'
      if(!soundstageTones[kind] && kind!=='announce') return 'Unavailable'
      return playKind(kind,target,level(kind),.02)===false ? 'Could not play on these speakers.' : ''
    } finally { if(saved) for(const [k,v] of saved) custom.set(k,v) }
  }
}
// While connected: the voice speakers (null while paused or lost); before
// connecting: the speakers chosen in Voice & Audio.
function previewTarget(){ return unsubscribe ? sink : output.ready ? output.chosen.id : null }
