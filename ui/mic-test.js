// Voice settings: microphone processing (noise suppression mode, echo
// cancellation, auto gain), its live status, and the microphone test with a
// level meter and optional "hear yourself" playback.
// The microphone opens only after an explicit Test microphone press (or an
// unmute in a call) and every test capture is released when the test stops,
// Voice settings close or you disconnect. The test never sends anything and
// never changes mute state: while unmuted in a call it listens to the live
// capture (what the channel hears); while muted it opens its own capture.
import {prefs,audioPro} from './prefs.js'
import {MODES,Filter,constraints,sameProcessing,unavailable} from './noise-filter.js'
import {input} from './voice.js'
import {output} from './output.js'
const $=id=>document.getElementById(id)
const IDLE='Speak, type or cough to compare noise suppression modes. The microphone opens only while testing and nothing is sent.'
// Meter scale: -60..0 dBFS. Voice activity compares 20 ms RMS with threshold/1000.
const position=rms=>Math.min(1,Math.max(0,(20*Math.log10(Math.max(rms,1e-6))+60)/60))

export function createMicTest({voice}){
  const button=$('micTest'), meter=$('micMeter'), note=$('micTestState'), hear=$('micMonitor')
  const ns=$('noiseSuppression'), ec=$('echoCancellation'), agc=$('autoGainControl')
  let wanted=false, test=null, turn=0, queued=false, frame=0, spoken=0
  ns.value=prefs.get('noiseSuppression'); ec.checked=prefs.get('echoCancellation'); agc.checked=prefs.get('autoGainControl')
  function processing(){
    prefs.set({noiseSuppression:ns.value,echoCancellation:ec.checked,autoGainControl:agc.checked})
    ns.value=prefs.get('noiseSuppression')
    void voice()?.reprocess()
    changed()
  }
  for(const node of [ns,ec,agc]) node.addEventListener('change',processing)
  // Threshold marker follows the voice activation slider.
  const mark=()=>meter.style.setProperty('--mark',position(Number($('threshold').value)/1000))
  $('threshold').addEventListener('input',mark); mark()

  // The filter whose output is being heard or sent right now, if any.
  const active=()=>test?.own ? test.filter : voice()?.filter
  function status(){
    const mode=prefs.get('noiseSuppression'), filter=active(), pill=$('nsStatus')
    $('nsHelp').textContent=MODES[mode].help
    const off=unavailable() && MODES[mode].model ? `AI noise suppression is unavailable (${unavailable()}). Using Standard.` : null
    pill.textContent=filter ? filter.describe() : off ?? 'Applies when your microphone is on or while testing.'
    pill.className=filter?.state==='ai' && !filter.bypassed ? 'live' : filter?.note || off ? 'warn' : filter ? 'on' : ''
  }
  function say(text){ note.textContent=text }
  function pressed(on){
    button.setAttribute('aria-pressed',String(on))
    button.textContent=on?'Stop test':'Test microphone'
    meter.classList.toggle('testing',on)
    if(!on){ meter.style.setProperty('--level',0); meter.classList.remove('open'); meter.setAttribute('aria-valuenow','-60'); meter.setAttribute('aria-valuetext','Not testing') }
  }
  // Tear down the current test graph and release its microphone.
  function teardown(){
    const t=test
    test=null
    cancelAnimationFrame(frame)
    if(!t) return
    for(const node of [t.analyser,t.monitor]) { try { t.from.disconnect(node) } catch { /* gone */ } }
    try { t.monitor.disconnect() } catch { /* closed context */ }
    if(t.own){
      t.stream.getTracks().forEach(track=>track.stop())
      try { t.src.disconnect() } catch { /* closed context */ }
      t.filter.close()
    }
    if(t.private) t.ctx.close().catch(()=>{})
  }
  function stop(text=IDLE){
    wanted=false; turn++
    teardown(); pressed(false); say(text); status()
  }
  function start(){
    if(wanted) return
    if(!input.ready) return say(`Choose a microphone first (lost: ${input.chosen.label}).`)
    wanted=true; pressed(true); say('Opening microphone…')
    void refresh()
  }
  button.onclick=()=>wanted?stop():start()
  hear.addEventListener('change',()=>{ if(test) say(describe(test)) })
  function describe(t){
    const playback=hear.checked ? ' Use headphones to avoid feedback.' : ''
    if(!t.own) return 'Testing your live microphone: you are unmuted, so your channel hears you as usual.'+playback
    return (voice() ? 'Testing locally. You stay muted; nothing is sent.' : 'Testing. Nothing is sent.')+playback
  }
  // Build the test graph the current state needs; reuse it when it fits.
  async function refresh(){
    queued=false
    const v=voice(), mine=++turn
    if(!wanted) return
    if(v?.closed) return stop()
    const tap=v?.tap, mode=prefs.get('noiseSuppression')
    if(!tap && !input.ready) return stop(`Microphone lost: ${input.chosen.label}. Choose a microphone, then test again.`)
    if(test && tap && test.from===tap) return
    if(test?.own && !tap && test.ctx===(v ? v.ctx : test.ctx) && sameProcessing(test.applied,constraints()) && test.device===input.chosen){
      void test.filter.set(mode); return
    }
    teardown()
    if(tap) return build({own:false,ctx:tap.context,from:tap})
    const ctx=v ? v.ctx : new AudioContext({sampleRate:48000,latencyHint:'interactive',sinkId:{type:'none'}})
    const audio=constraints(), applied={...audio}, device=input.chosen
    if(device.id) audio.deviceId={exact:device.id}
    let stream
    try {
      if(!v && output.ready) await ctx.setSinkId(output.chosen.id).catch(()=>{})
      stream=await navigator.mediaDevices.getUserMedia({audio})
    } catch (error) {
      if(!v) ctx.close().catch(()=>{})
      if(mine===turn){
        if(['NotAllowedError','SecurityError'].includes(error?.name) || device.id && ['NotFoundError','OverconstrainedError'].includes(error?.name)) input.fail()
        stop('Could not open the microphone. Check permissions and device settings.')
      }
      return
    }
    const track=stream.getAudioTracks()[0]
    if(mine!==turn || !wanted || voice()!==v || v?.closed || (v && v.ctx!==ctx) || track?.readyState!=='live' || device!==input.chosen){
      stream.getTracks().forEach(t=>t.stop())
      if(!v) ctx.close().catch(()=>{})
      if(mine===turn && wanted) queue()
      return
    }
    if(device.id && track.getSettings().deviceId!==device.id){ stream.getTracks().forEach(t=>t.stop()); if(!v) ctx.close().catch(()=>{}); input.fail(); return stop(`Microphone lost: ${device.label}. Choose a microphone, then test again.`) }
    track.onended=()=>{ if(test?.stream===stream) stop('The microphone stopped. Test again when it is available.') }
    const filter=new Filter(ctx,{onchange:()=>{ if(test?.filter===filter) status() },onfail:()=>{ if(test?.filter===filter) queue() }})
    const src=ctx.createMediaStreamSource(stream)
    // Same microphone input gain as the call capture (ui/voice.js wire()).
    filter.input.gain.value=audioPro.get('inputGain')/100
    src.connect(filter.input)
    void filter.set(mode)
    build({own:true,ctx,from:filter.output,stream,src,filter,applied,device,private:!v})
  }
  function build(t){
    if(t.ctx.state==='suspended') void t.ctx.resume().catch(()=>{})
    t.analyser=t.ctx.createAnalyser(); t.analyser.fftSize=1024
    t.monitor=t.ctx.createGain(); t.monitor.gain.value=0
    t.from.connect(t.analyser); t.from.connect(t.monitor); t.monitor.connect(t.ctx.destination)
    test=t
    say(describe(t)); status()
    const data=new Float32Array(t.analyser.fftSize)
    const draw=()=>{
      if(test!==t) return
      t.analyser.getFloatTimeDomainData(data)
      let sum=0
      for(const x of data) sum+=x*x
      const rms=Math.sqrt(sum/data.length), level=position(rms)
      meter.style.setProperty('--level',level)
      meter.classList.toggle('open',rms>Number($('threshold').value)/1000)
      // Deafened means silent: the meter keeps working.
      t.monitor.gain.value=hear.checked && !voice()?.deaf ? 1 : 0
      if(performance.now()-spoken>250){
        spoken=performance.now()
        const db=Math.round(level*60-60)
        meter.setAttribute('aria-valuenow',String(db)); meter.setAttribute('aria-valuetext',`${db} dB${meter.classList.contains('open')?', above voice activation threshold':''}`)
      }
      frame=requestAnimationFrame(draw)
    }
    draw()
  }
  function queue(){
    if(queued || !wanted) return
    queued=true
    queueMicrotask(()=>void refresh())
  }
  // The voice context, capture graph or processing changed.
  function changed(){ status(); queue() }
  $('input').addEventListener('change',()=>queue())
  output.watch(()=>{ if(test?.private) void test.ctx.setSinkId(output.ready?output.chosen.id:{type:'none'}).catch(()=>{}) })
  // A local test follows the input gain slider live (the call capture does so in voice.js).
  audioPro.watch(v=>{ if(test?.own) test.filter.input.gain.setTargetAtTime(v.inputGain/100,test.ctx.currentTime,0.02) })
  $('settings').addEventListener('close',()=>{ if(wanted || test) stop() })
  status()
  return {changed,stop:()=>{ if(wanted || test) stop() },get running(){return !!test},get state(){return test ? {own:test.own,private:!!test.private,tracks:test.stream?.getTracks().filter(t=>t.readyState==='live').length ?? 0} : null}}
}
