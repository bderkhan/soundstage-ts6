import {output} from './output.js'
// Short synthesized notification tones; no audio files. They play only on the
// speakers chosen for voice (output.subscribe), never while those are paused
// or lost, never while deafened and never when the user turned them off.
const STORAGE_ENTRY='soundstage.chimes.v1'
// [frequency Hz, start s, length s]
const tones={
  dm:[[659.25,0,.11],[880,.09,.18]],
  mention:[[783.99,0,.08],[987.77,.07,.08],[1318.51,.14,.22]],
  server:[[523.25,0,.1],[659.25,.09,.1],[783.99,.18,.2]],
  poke:[[880,0,.06],[880,.11,.06],[1046.5,.22,.1]],
  join:[[587.33,0,.09],[880,.08,.15]],
  leave:[[880,0,.09],[587.33,.08,.15]]
}
let enabled=true
try { enabled=localStorage.getItem(STORAGE_ENTRY)!=='0' } catch { /* memory only */ }
// Confirmed sink id ('' = system default) or null = stay silent.
let sink=null, ctx=null, idle, last=-Infinity, unsubscribe
function stop(){
  clearTimeout(idle)
  const c=ctx
  ctx=null
  c?.close().catch(()=>{})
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
  stop,
  // Returns true when a tone was scheduled.
  play(kind){
    const notes=tones[kind], now=performance.now()
    if(!notes || !enabled || chimes.muted() || !output.ready || sink===null || now-last<350) return false
    last=now
    try {
      if(!ctx){
        ctx=new AudioContext({latencyHint:'interactive',...(sink?{sinkId:sink}:{})})
        const own=ctx
        // Never redirect: an unusable device just ends the tones.
        own.onerror=()=>{ if(ctx===own) stop() }
      }
      const t=ctx.currentTime+.03, master=ctx.createGain()
      master.gain.value=.07
      master.connect(ctx.destination)
      for(const [frequency,at,length] of notes){
        const tone=ctx.createOscillator(), envelope=ctx.createGain()
        tone.type='sine'; tone.frequency.value=frequency
        envelope.gain.setValueAtTime(0,t+at)
        envelope.gain.linearRampToValueAtTime(1,t+at+.012)
        envelope.gain.exponentialRampToValueAtTime(.0001,t+at+length)
        tone.connect(envelope).connect(master)
        tone.start(t+at); tone.stop(t+at+length+.02)
      }
      if(ctx.state==='suspended') ctx.resume().catch(()=>{})
      // Release the device shortly after the last tone.
      clearTimeout(idle); idle=setTimeout(stop,2500)
      return true
    } catch { stop(); return false }
  }
}
