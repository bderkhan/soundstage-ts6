// One speaker choice for voice and stream playback during this app run. It
// survives reconnects and server switches; it is a device, not a server
// preference. The app never selects a fallback, but the OS may redirect
// audio before we can detect a lost device.
// Once the chosen device is lost, only an explicit choice resumes playback.
const listeners=new Set(), watchers=new Set()
let chosen={id:'',label:'System default'}, lost=false
// A reselection made while lost that has not been confirmed yet: playback
// is paused (or about to be) until the device list shows the choice.
let confirming=null
function changed(){
  output.onchange()
  for(const fn of watchers) fn()
}
function notify(){
  for(const fn of listeners) fn(output.ready?chosen.id:null)
  changed()
}
export const output={
  warn:()=>{},
  onchange:()=>{},
  get chosen(){return chosen},
  get ready(){return !lost && !confirming},
  // Playback is paused for lost speakers, including while a reselection is
  // being confirmed. Only a confirmed explicit choice clears it.
  get paused(){return lost || !!confirming},
  // Playback consumers: fn(id) with a confirmed sink ('' = system default)
  // or null = stay silent.
  subscribe(fn){
    listeners.add(fn)
    fn(output.ready?chosen.id:null)
    return ()=>listeners.delete(fn)
  },
  // UI state observers: fn() after any change of chosen, ready or paused.
  watch(fn){
    watchers.add(fn)
    return ()=>watchers.delete(fn)
  },
  // Re-validate the choice against the current device list. A result that
  // predates a newer explicit choice is ignored.
  async check(devices){
    if(lost || !chosen.id) return
    const choice=chosen
    try { devices??=await navigator.mediaDevices.enumerateDevices() } catch { devices=[] }
    if(lost || choice!==chosen) return
    if(!devices.some(d=>d.kind==='audiooutput' && d.deviceId===choice.id)) output.fail()
  },
  // The chosen device is missing or a consumer could not open it.
  fail(){
    if(lost) return
    lost=true; confirming=null
    notify()
    output.warn(`Speakers unavailable: ${chosen.label}. Voice and stream audio are paused until you choose speakers in Voice settings.`)
  },
  // Explicit user choice only.
  async choose(id,label){
    const recovering=output.paused
    chosen={id,label:id?label:'System default'}; lost=false
    const choice=chosen
    confirming=recovering?choice:null
    notify()
    try { await output.check() }
    finally {
      if(confirming===choice){ confirming=null; if(!lost) notify() }
    }
  }
}
navigator.mediaDevices?.addEventListener('devicechange',()=>void output.check())
// Linux sound servers move a stream to the default sink when its device
// vanishes, without a devicechange (virtual or Bluetooth sinks need not be
// udev sound cards) or an AudioContext error; nothing cheaper reports the
// move. Re-check a chosen device every 250 ms while connected, and every
// 100 ms while voice is actually being played, which is when a redirect leaks.
let heard=-Infinity, timer, polling=false
function poll(delay){
  clearTimeout(timer)
  timer=setTimeout(async()=>{
    polling=true
    try { if(!lost && chosen.id && listeners.size) await output.check() }
    finally { polling=false; poll(performance.now()-heard<400?100:250) }
  },delay)
}
// Voice calls this for each packet it plays. Speech after a pause checks at
// once, in case the device vanished while nothing was playing.
output.playing=()=>{
  const idle=performance.now()-heard>=400
  heard=performance.now()
  if(idle && !polling) poll(0)
}
poll(250)
