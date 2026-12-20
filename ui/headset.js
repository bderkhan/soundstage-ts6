// Voice settings: one answer for the microphone and speakers together.
//   Only this headset   one paired microphone and speakers, never anything
//                       else: kept over restarts, and a headset that is
//                       missing (also at startup) counts as lost.
//   Follow system       whatever the computer has set as default.
// Choosing in the two lists below instead is neither, and the page says so.
// A lost route only pauses: the microphone mutes with the Microphone lost cue
// (ui/voice.js input, ui/mic-cue.js), the speakers pause (ui/output.js). "Only
// this headset" is a standing choice of those two exact devices, so when they
// are listed again they are chosen again, through the same explicit-choice
// path (which mutes you). Nothing here ever unmutes. Any other lost device,
// or the same headset under new ids, is only offered. Also here: a test sound
// on the chosen speakers and the names of the devices used. Pairing rules:
// ui/headset-core.js.
import {input} from './voice.js'
import {output} from './output.js'
import {prefs} from './prefs.js'
import {icon} from './icons.js'
import {pairs,systemDefault,routeOf,returned,deviceName} from './headset-core.js'
const $=id=>document.getElementById(id)
const STORE='soundstage.headset.v1'
function device(v){
  return v && typeof v.id==='string' && /^[\w-]{1,128}$/.test(v.id) && typeof v.label==='string' ? {id:v.id,label:v.label.replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,120) || 'Saved device'} : null
}
function load(){
  try {
    const v=JSON.parse(localStorage.getItem(STORE) ?? 'null'), mic=device(v?.input), speakers=device(v?.output)
    return v?.v===1 && mic && speakers ? {name:String(v.name || deviceName(mic.label)).slice(0,120),sure:v.sure===true,input:mic,output:speakers} : null
  } catch { return null }
}
function save(pair){
  try { if(pair) localStorage.setItem(STORE,JSON.stringify({v:1,...pair})); else localStorage.removeItem(STORE) } catch { /* this run only */ }
}
// pickInput / pickOutput(id, label): the app's own device changes, which
// remember the choice and mute you when the microphone changes.
export function createHeadset({voice,warn,pickInput,pickOutput}){
  let strict=load(), devices=null, turn=0, tone=null, defaults=null
  const route=$('headsetRoute'), list=$('headset'), note=$('headsetNote'), back=$('headsetBack')
  const os=/Windows/.test(navigator.userAgent)?'Windows':'your desktop'
  $('headsetSystem').textContent=`Uses whatever ${os} picks as default, like before.`
  $('headsetLostHead').prepend(icon('headphones')); $('outputTest').prepend(icon('speaker'))
  const answers=[...route.querySelectorAll('[role=radio]')]
  const inputState=()=>({id:input.chosen.id,ready:input.ready}), outputState=()=>({id:output.chosen.id,ready:output.ready})
  // A saved headset applies before anything can open a device, present or
  // not: missing means lost, never the system default.
  if(strict){
    input.choose(strict.input.id,strict.input.label)
    void output.choose(strict.output.id,strict.output.label)
  }
  async function refresh(found){
    const mine=++turn
    if(!found) try { found=await navigator.mediaDevices.enumerateDevices() } catch { found=[] }
    if(mine!==turn) return
    devices=found
    const now={inputs:systemDefault(devices,'audioinput'),outputs:systemDefault(devices,'audiooutput')}
    // The default this app follows became another device (learning its name
    // for the first time is not a change).
    const other=kind=>defaults?.[kind] && now[kind] && now[kind]!==defaults[kind]
    if(voice()){
      if(other('outputs') && !output.chosen.id && output.ready) voice().routeChanged('outputs')
      if(other('inputs') && !input.chosen.id && input.ready && voice().stream) voice().routeChanged('inputs')
    }
    defaults=now
    restore()
    paint()
  }
  // Seen unplugged since it was lost: a device that is listed but will not
  // open is not tried again by itself.
  const gone={input:false,output:false}
  function restore(){
    if(!strict) return
    let mic=false
    for(const [kind,route,pick] of [['input',input,pickInput],['output',output,pickOutput]]){
      const own=strict[kind], there=devices.some(d=>d.kind==='audio'+kind && d.deviceId===own.id)
      if(route.ready || route.chosen.id!==own.id) gone[kind]=false
      else if(!there) gone[kind]=true
      else if(gone[kind]){ gone[kind]=false; mic||=kind==='input'; pick(own.id,own.label) }
    }
    if(mic && voice()) warn(`${strict.name} is back. You stay muted until you unmute.`)
  }
  // Linux virtual and Bluetooth devices can go and return without a
  // devicechange (ui/output.js), so look while a headset is lost.
  setInterval(()=>{ if(strict && (!input.ready || !output.ready)) void refresh() },500)
  async function start(){
    const saved=strict
    await refresh()
    if(!saved || strict!==saved) return
    await Promise.all([input.check(devices),output.check(devices)])
    if(!input.ready || !output.ready) warn(`${saved.name} isn’t connected. Soundstage won’t use another device. Plug it in, or choose another in Voice settings.`)
    paint()
  }
  function options(found){
    const all=strict && !found.some(p=>p.input.id===strict.input.id && p.output.id===strict.output.id) ? [...found,{...strict,key:'saved',option:`${strict.name} (not connected)`}] : found
    const key=JSON.stringify(all.map(p=>[p.key,p.option ?? p.name]))
    if(list.dataset.key===key) return all
    list.dataset.key=key
    const none=new Option(all.length?'Choose a headset':'No headset found','')
    none.disabled=none.hidden=true
    list.replaceChildren(none,...all.map(p=>new Option(p.option ?? `${p.name} · microphone and speakers`,p.key)))
    return all
  }
  let shown=[]
  function paint(){
    const now=routeOf({strict,input:inputState(),output:outputState()})
    for(const a of answers){ const on=a.dataset.value===now; a.setAttribute('aria-checked',String(on)); a.tabIndex=on || now==='separate' && a===answers[0]?0:-1 }
    const found=devices ? pairs(devices) : []
    shown=options(found)
    list.disabled=!shown.length
    list.value=strict ? shown.find(p=>p.input.id===strict.input.id && p.output.id===strict.output.id)?.key ?? '' : ''
    const missing=['input','output'].map(k=>!(k==='input'?input:output).chosen.id && prefs.get(k)).filter(d=>d?.id).map(d=>d.label)
    const text=strict && !strict.sure ? 'Soundstage isn’t sure this microphone and these speakers are the same headset. Try both below.'
      : now==='separate' ? 'You chose the microphone and speakers separately, below.'
      : missing.length ? `${missing.join(' and ')} ${missing.length>1?'aren’t':'isn’t'} connected, so the system default is used.` : ''
    tell(text)
    const offer=devices && returned(devices,{input:inputState(),output:outputState(),strict})
    back.hidden=!offer
    if(offer) $('headsetBackText').textContent=offer.input ? `${offer.name} is available again. You stay muted until you unmute.` : `${offer.name} is available again. Sound stays paused until you use it.`
    unplugged(!!strict && !offer)
    // The card or the offer already says what happened to a saved headset.
    $('inputState').hidden=input.ready || !!strict; $('outputState').hidden=output.ready || !!strict
    $('headsetUsing').textContent=`Using: ${input.ready?used('input'):'no microphone'} · ${output.ready?used('output'):'no speakers'}`
    $('outputTest').disabled=!output.ready || !!tone
  }
  function tell(text){ note.hidden=!text; if(note.textContent!==text) note.textContent=text }
  function unplugged(on){
    const mic=!input.ready, sound=!output.ready
    $('headsetLost').hidden=!on || !mic && !sound
    if($('headsetLost').hidden) return
    $('headsetLostName').textContent=mic && sound ? `${strict.name} unplugged` : `${strict.name} ${mic?'microphone':'speakers'} unavailable`
    const now=mic && sound ? 'You’re muted and sound is paused.' : mic ? 'You’re muted.' : 'Sound is paused.'
    const next=mic ? 'Plug it back in, then unmute yourself.' : 'Sound returns when it’s back.'
    const at=$('headsetLostText'), text=`${now} ${next}`
    if(at.textContent!==text) at.textContent=text
  }
  $('headsetOther').onclick=()=>(input.ready?$('output'):$('input')).focus()
  // The device really used, as far as the system says.
  function used(kind){
    const {chosen}=kind==='input'?input:output
    const track=kind==='input' && voice()?.stream?.getAudioTracks()[0], open=track?.readyState==='live' && !/^default$/i.test(track.label) ? track.label.replace(/^default\s+-\s+/i,'') : ''
    if(chosen.id) return open || chosen.label
    const name=devices && systemDefault(devices,'audio'+kind) || open
    return name ? `${name} (system default)` : `system default ${kind==='input'?'microphone':'speakers'}`
  }
  const same=(route,d)=>route.ready && route.chosen.id===d.id
  function use(pair){
    strict={name:pair.name,sure:!!pair.sure,input:pair.input,output:pair.output}
    save(strict)
    if(!same(input,pair.input)) pickInput(pair.input.id,pair.input.label)
    if(!same(output,pair.output)) pickOutput(pair.output.id,pair.output.label)
    void refresh()
  }
  function choose(value){
    if(value==='headset'){
      if(strict) return
      const found=devices ? pairs(devices) : []
      const best=found.find(p=>p.input.id===input.chosen.id && p.output.id===output.chosen.id) ?? found.find(p=>p.input.id===input.chosen.id) ?? found.find(p=>p.output.id===output.chosen.id) ?? found.find(p=>p.sure) ?? found[0]
      if(!best) return tell('No headset with both a microphone and speakers was found. Plug one in, or choose the two below.')
      return use(best)
    }
    strict=null; save(null)
    // Also drops a remembered device, so the next start follows the system too.
    if(input.chosen.id || !input.ready || prefs.get('input')) pickInput('','System default')
    if(output.chosen.id || !output.ready || prefs.get('output')) pickOutput('','System default')
    void refresh()
  }
  for(const a of answers){
    a.addEventListener('click',()=>choose(a.dataset.value))
    a.addEventListener('keydown',e=>{
      const at=answers.indexOf(a), to={ArrowRight:at+1,ArrowDown:at+1,ArrowLeft:at-1,ArrowUp:at-1}[e.key]
      if(to!==undefined){ e.preventDefault(); answers[(to+answers.length)%answers.length].focus() }
      else if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); choose(a.dataset.value) }
    })
  }
  list.addEventListener('change',()=>{ const p=shown.find(p=>p.key===list.value); if(p) use(p) })
  $('headsetUse').onclick=()=>{
    const offer=devices && returned(devices,{input:inputState(),output:outputState(),strict})
    if(!offer) return paint()
    if(strict && offer.input && offer.output) return use({...strict,input:offer.input,output:offer.output})
    if(offer.input) pickInput(offer.input.id,offer.input.label)
    if(offer.output) pickOutput(offer.output.id,offer.output.label)
    void refresh()
  }
  // Two soft notes, left then right, on the chosen speakers only. The context
  // starts on no device: building one on a device ID can fall back silently.
  async function play(){
    if(tone || !output.ready) return
    const {id}=output.chosen, say=text=>{ $('outputTestState').textContent=text }
    const name=id ? output.chosen.label : devices && systemDefault(devices,'audiooutput') || 'the system default'
    const ctx=tone=new AudioContext({sampleRate:48000,sinkId:{type:'none'}})
    paint(); say(`Playing left, then right, on ${name}…`)
    let result
    try {
      await ctx.setSinkId(id)
      await ctx.resume()
      const from=ctx.currentTime
      for(const [i,pan,hz] of [[0,-1,523.25],[1,1,659.25]]){
        const at=from+0.08+i*0.55, osc=new OscillatorNode(ctx,{frequency:hz}), gain=new GainNode(ctx,{gain:0}), side=new StereoPannerNode(ctx,{pan})
        gain.gain.setValueAtTime(0,at); gain.gain.linearRampToValueAtTime(0.16,at+0.02); gain.gain.setValueAtTime(0.16,at+0.3); gain.gain.linearRampToValueAtTime(0,at+0.45)
        osc.connect(gain).connect(side).connect(ctx.destination); osc.start(at); osc.stop(at+0.46)
      }
      await new Promise(resolve=>setTimeout(resolve,1300))
      await output.check()
      if(!output.ready || output.chosen.id!==id) result='The speakers changed during the test. Play it again.'
      else if(ctx.state!=='running' || ctx.currentTime-from<0.9) result=`${name} did not play. Choose other speakers.`
      else result=`Sent left, then right, to ${name}. Nothing heard? Check its volume and that you are wearing this one.`
    } catch { result=`${name} could not be opened. Choose other speakers.` }
    tone=null
    void ctx.close().catch(()=>{})
    say(result); paint()
  }
  $('outputTest').onclick=()=>void play()
  output.watch(()=>{ if(tone && !output.ready) void tone.suspend().catch(()=>{}); paint() })
  navigator.mediaDevices?.addEventListener('devicechange',()=>void refresh())
  $('settings').addEventListener('close',()=>{ $('outputTestState').textContent='' })
  paint()
  void start()
  return {
    // A saved headset decides the devices at startup (ui/app.js restore).
    get strict(){return !!strict},
    get route(){return routeOf({strict,input:inputState(),output:outputState()})},
    // What a lost device needs: a saved headset comes back by itself.
    remedy(kind){
      const name=strict?.[kind].id===(kind==='input'?input:output).chosen.id && strict.name
      if(kind==='input') return name?`Plug ${name} back in or choose another microphone in Voice settings, then unmute.`:'Choose a microphone in Voice settings, then unmute.'
      return name?`Voice and stream audio are paused until ${name} is back or you choose other speakers.`:'Voice and stream audio are paused until you choose speakers.'
    },
    refresh, paint,
    // One of the two lists was used directly: no longer "only this headset",
    // unless it is the headset's own device again.
    manual(kind){
      const id=(kind==='input'?input:output).chosen.id
      if(strict && strict[kind].id!==id){ strict=null; save(null) }
      paint()
    }
  }
}
