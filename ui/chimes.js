import {output} from './output.js'
import {audioPro,qolPrefs} from './prefs.js'
// Short synthesized notification tones and mic clicks; no audio files. They
// play only on the speakers chosen for voice (output.subscribe), never while
// those are paused or lost, never while deafened (except mute/deafen feedback),
// and Notification volume (Notifications & Chat) scales notifications/feedback.
const STORAGE_ENTRY='soundstage.chimes.v1'
// [frequency Hz, start s, length s]
const tones={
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
  recordStop:[[1046.5,0,.06],[698.46,.06,.12]]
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
// Local feedback: confirms what you just did, so it also sounds when you
// deafen and never waits behind a notification chime.
const FEEDBACK=new Set(['mute','unmute','deafen','undeafen'])
// Master level at 100% notification volume (70%, the default, is the
// original 0.07); feedback tones sit a little below notifications.
const FULL=.1, FEEDBACK_LEVEL=.75
let enabled=true
try { enabled=localStorage.getItem(STORAGE_ENTRY)!=='0' } catch { /* memory only */ }
// Confirmed sink id ('' = system default) or null = stay silent.
let sink=null, ctx=null, device=null, idle, idleAt=0, last=-Infinity, lastFeedback=-Infinity, unsubscribe, cueEnd=0
function stop(){
  clearTimeout(idle); idleAt=0
  const c=ctx
  ctx=null; device=null; cueEnd=0
  c?.close().catch(()=>{})
}
// Master gain for a tone kind at the current notification volume.
const level=kind=>FULL*audioPro.get('notifyVolume')/100*(FEEDBACK.has(kind)?FEEDBACK_LEVEL:1)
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
// Schedule notes on a context for `target` (a sink id). Returns the time
// the last note ends, or false. The device is released `hold` ms after the
// last note (mic clicks keep it longer, so the next press is immediate).
function schedule(notes,target,{level:gain,lead,attack,tail,after=0,hold=2500}){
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
    master.gain.value=gain
    master.connect(ctx.destination)
    let end=t
    for(const [frequency,at,length] of notes){
      const tone=ctx.createOscillator(), envelope=ctx.createGain()
      tone.type='sine'; tone.frequency.value=frequency
      envelope.gain.setValueAtTime(0,t+at)
      envelope.gain.linearRampToValueAtTime(1,t+at+attack)
      envelope.gain.exponentialRampToValueAtTime(.0001,t+at+length)
      tone.connect(envelope).connect(master)
      tone.start(t+at); tone.stop(t+at+length+tail)
      end=Math.max(end,t+at+length)
    }
    if(ctx.state==='suspended') ctx.resume().catch(()=>{})
    const until=performance.now()+(end-ctx.currentTime)*1000+hold
    if(until>idleAt){ clearTimeout(idle); idleAt=until; idle=setTimeout(stop,until-performance.now()) }
    return end
  } catch { stop(); return false }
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
  // Quiet mode / do not disturb: notification chimes (and overlay chat
  // toasts, see app.js) are held back while it is on.
  get quiet(){return audioPro.get('quietMode')},
  level,
  stop,
  // Returns true when a tone was scheduled.
  play(kind){
    const notes=tones[kind], now=performance.now(), feedback=FEEDBACK.has(kind), gain=level(kind)
    if(!notes || !enabled || audioPro.get('quietMode') || !gain || !output.ready || sink===null) return false
    if(feedback){
      if(!audioPro.get('muteSounds') || now-lastFeedback<120) return false
      lastFeedback=now
    }else{
      if(chimes.muted() || now-last<350) return false
      last=now
    }
    return schedule(notes,sink,{level:gain,lead:.03,attack:.012,tail:.02})!==false
  },
  // A mic click (pttOn, pttOff, whisperOn, whisperOff): never debounced and
  // independent of notification sounds; same speakers and deafen rules.
  cue(kind){
    const notes=cues[kind]
    if(!notes || !chimes.clicks || chimes.muted() || !output.ready || sink===null) return false
    const end=schedule(notes,sink,{level:.06,lead:.008,attack:.002,tail:0,after:cueEnd,hold:15000})
    if(end===false) return false
    cueEnd=end
    return true
  },
  // Settings preview: push-to-talk press and release, then whisper press and
  // release. Plays whether or not clicks are on; while connected it follows
  // the voice speakers and deafen, before connecting the chosen speakers.
  // Returns '' when played, otherwise why not.
  preview(){
    const target=unsubscribe ? sink : output.ready ? output.chosen.id : null
    if(target===null) return 'Speakers unavailable. Choose speakers above to hear the clicks.'
    if(unsubscribe && chimes.muted()) return 'You are deafened. Undeafen to hear the clicks.'
    let at=0
    for(const [kind,gap] of [['pttOn',.16],['pttOff',.32],['whisperOn',.16],['whisperOff',0]]){
      const end=schedule(cues[kind],target,{level:.06,lead:.02,attack:.002,tail:0,after:at})
      if(end===false) return 'Could not play on these speakers.'
      at=end+gap
    }
    cueEnd=at
    return ''
  }
}
