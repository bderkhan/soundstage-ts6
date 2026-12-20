// Voice settings: microphone processing (noise suppression mode, echo
// cancellation, auto gain), its live status, and the mic check with a level
// meter and playback to yourself.
// The microphone opens only after an explicit press (or an unmute in a call)
// and every test capture is released when the check stops, Voice settings
// close, you change channel or you disconnect. Two choices, explained before
// the press (ui/mic-test-copy.js):
//   private  its own capture. While connected, hold(true) first stops every
//            send path in the main process (session.mjs micCheck) and mutes
//            you at the server; the microphone opens only once that is
//            confirmed. Ending it lifts the block and never unmutes. You
//            hear yourself a second later, so it isn't masked by your voice.
//   live     only while you are unmuted in voice: listens to the live capture
//            and changes nothing about what you send.
import {prefs,audioPro} from './prefs.js'
import {MODES,Filter,constraints,sameProcessing,unavailable} from './noise-filter.js'
import {input} from './voice.js'
import {output} from './output.js'
import {privateChoice,liveChoice,duringPrivate,duringLive,isLive} from './mic-test-copy.js'
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
// Meter scale: -60..0 dBFS. Voice activity compares 20 ms RMS with threshold/1000.
const position=rms=>Math.min(1,Math.max(0,(20*Math.log10(Math.max(rms,1e-6))+60)/60))

// hold(on): stop / allow sending (null, or an error string); context(): the
// state ui/mic-test-copy.js describes.
export function createMicTest({voice,hold=async()=>null,context=()=>({connected:false})}){
  const button=$('micTest'), label=button.querySelector('span'), card=$('micCard'), head=$('micCardHead'), title=$('micCardTitle'), meter=$('micMeter'), note=$('micTestState'), done=$('micTestDone'), hear=$('micMonitor')
  const choices=[$('micPrivate'),$('micLive')], [only,talking]=choices
  button.prepend(icon('mic')); head.prepend(icon('ear')); done.prepend(icon('mute'))
  const ns=$('noiseSuppression'), ec=$('echoCancellation'), agc=$('autoGainControl')
  // wanted: null | 'private' | 'live'. held: sending is stopped for a private
  // test (asked for); holding: that has not been confirmed yet.
  // chosen: the marked choice; a press on the button starts it.
  let chosen='private', wanted=null, test=null, turn=0, run=0, queued=false, frame=0, spoken=0, held=false, holding=false, after='', afterAt=''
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
  function say(text,name=title.textContent){
    if(note.textContent!==text) note.textContent=text
    if(title.textContent!==name) title.textContent=name
  }
  // One button, so focus stays on it when a check starts and ends.
  function pressed(kind){
    const on=!!kind
    button.setAttribute('aria-pressed',String(on))
    label.textContent=kind==='private'?'Stop check':kind==='live'?'Stop':chosen==='live'?'Start hearing yourself':'Start private check'
    button.classList.toggle('oa-btn--primary',!on); button.classList.toggle('oa-btn--sm',on)
    card.classList.toggle('hs-card',on); head.hidden=note.hidden=!on
    meter.classList.toggle('testing',on)
    if(!on){ meter.style.setProperty('--level',0); meter.classList.remove('open','sending'); meter.setAttribute('aria-valuenow','-60'); meter.setAttribute('aria-valuetext','Not testing') }
  }
  function explain(node,[before,strong,tail]){
    const words=before+strong+tail
    if(node.dataset.said===words) return
    node.dataset.said=words
    node.querySelector('small').replaceChildren(before,Object.assign(document.createElement('strong'),{textContent:strong}),tail)
  }
  function choose(kind){
    if(wanted || kind==='live' && !isLive(context())) return
    chosen=kind; update()
  }
  // Tear down the current test graph and release its microphone.
  function teardown(){
    const t=test
    test=null
    cancelAnimationFrame(frame)
    if(!t) return
    if(t.own && input.testing){ input.testing=false; input.watchers-- }
    for(const node of [t.analyser,t.late ?? t.monitor]) { try { t.from.disconnect(node) } catch { /* gone */ } }
    try { t.late?.disconnect(); t.monitor.disconnect() } catch { /* closed context */ }
    if(t.own){
      t.stream.getTracks().forEach(track=>track.stop())
      try { t.src.disconnect() } catch { /* closed context */ }
      t.filter.close()
    }
    if(t.private) t.ctx.close().catch(()=>{})
  }
  // How the last check ended, until you unmute or change channel.
  const moment=()=>{ const s=context(); return isLive(s)+'|'+(s.room ?? '') }
  function idle(){
    if(after && afterAt!==moment()) after=''
    done.hidden=!after
    if(done.lastChild.textContent!==after) done.lastChild.textContent=after
  }
  function stop(text){
    const kind=wanted, s=context(), muted=kind==='private' && held && s.connected && s.inVoice
    wanted=null; turn++; run++; holding=false; afterAt=moment()
    // Amber only when something needs you: you are muted, or it failed.
    done.classList.toggle('is-attn',muted || kind==='private' && text!==undefined)
    done.firstChild.style.display=muted?'':'none'
    after=kind==='private' ? `${text ?? 'Check done.'} ${muted?'You’re muted. Unmute when you’re ready.':'The microphone is closed.'}` : text ?? ''
    teardown(); pressed(null); status()
    // The capture is closed first; sending stays off until you unmute.
    if(held){ held=false; void hold(false) }
    update()
  }
  async function start(kind){
    if(wanted===kind) return
    if(wanted) stop()
    after=''
    if(!input.ready){ after=`Choose a microphone first (lost: ${input.chosen.label}).`; afterAt=moment(); return idle() }
    wanted=kind; pressed(kind); update()
    const mine=++run
    if(kind==='private' && voice()){
      held=holding=true
      say('The microphone opens once sending has stopped.','Muting you first…')
      const error=await hold(true)
      if(mine!==run) return
      holding=false
      if(error) return stop(`The private check did not start: ${error}`)
    }
    say('Opening microphone…',describe().title)
    void refresh()
  }
  button.onclick=()=>wanted?stop():void start(chosen)
  for(const node of choices){
    node.addEventListener('click',()=>choose(node.dataset.value))
    node.addEventListener('keydown',e=>{
      if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(e.key)){ e.preventDefault(); (node===only?talking:only).focus() }
      else if(e.key===' ' || e.key==='Enter'){ e.preventDefault(); choose(node.dataset.value) }
    })
  }
  hear.addEventListener('change',()=>update())
  const describe=()=>(wanted==='live'?duringLive:duringPrivate)({...context(),paused:output.paused},hear.checked)
  // Mute, deafen, transmit mode, channel or talk power changed (ui/app.js
  // controls()): the words and the choices follow.
  function update(){
    const now=context(), live=isLive(now)
    if(chosen==='live' && !live && !wanted) chosen='private'
    for(const node of choices){
      const on=node.dataset.value===(wanted ?? chosen)
      node.setAttribute('aria-checked',String(on)); node.tabIndex=on?0:-1
      node.setAttribute('aria-disabled',String(!!wanted && !on || node===talking && !live))
    }
    explain(only,privateChoice(now)); explain(talking,liveChoice(now))
    // Push to talk has no threshold: the mark would promise a gate that isn't there.
    meter.classList.toggle('noGate',$('mode').value==='ptt')
    if(!wanted) pressed(null)
    idle()
    if(test){ const d=describe(); say(d.text,d.title) }
  }
  $('mode').addEventListener('change',()=>update())
  // Build the test graph the current state needs; reuse it when it fits.
  async function refresh(){
    queued=false
    const v=voice(), mine=++turn
    if(!wanted) return
    if(v?.closed) return stop()
    const mode=prefs.get('noiseSuppression')
    if(!input.ready) return stop(`Microphone lost: ${input.chosen.label}. Choose a microphone, then check again.`)
    if(wanted==='live'){
      const tap=v?.tap
      if(tap && !v.muted){
        if(test?.from===tap) return
        teardown()
        return build({own:false,ctx:tap.context,from:tap})
      }
      // The live graph is being rebuilt (new speakers or processing): changed() follows.
      if(v && !v.muted && v.stream) return teardown()
      return stop('Stopped: you muted.')
    }
    // A connection started meanwhile: this test asked nobody to stop sending.
    if(v && !held) return stop('The check ended because you are connecting.')
    if(holding) return
    if(test?.own && test.ctx===(v ? v.ctx : test.ctx) && sameProcessing(test.applied,constraints()) && test.device===input.chosen){
      void test.filter.set(mode); return
    }
    teardown()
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
    if(device.id && track.getSettings().deviceId!==device.id){ stream.getTracks().forEach(t=>t.stop()); if(!v) ctx.close().catch(()=>{}); input.fail(); return stop(`Microphone lost: ${device.label}. Choose a microphone, then check again.`) }
    track.onended=()=>{ if(test?.stream===stream) stop('The microphone stopped. Check again when it is available.') }
    // Poll for a vanished device while this capture is open (ui/voice.js).
    if(!input.testing){ input.testing=true; input.watchers++ }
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
    t.from.connect(t.analyser); t.monitor.connect(t.ctx.destination)
    // Private: a second later. Live: as you talk.
    if(t.own){ t.late=new DelayNode(t.ctx,{maxDelayTime:1,delayTime:1}); t.from.connect(t.late).connect(t.monitor) } else t.from.connect(t.monitor)
    test=t
    const d=describe(); say(d.text,d.title); status()
    const data=new Float32Array(t.analyser.fftSize)
    const draw=()=>{
      if(test!==t) return
      t.analyser.getFloatTimeDomainData(data)
      let sum=0
      for(const x of data) sum+=x*x
      const rms=Math.sqrt(sum/data.length), level=position(rms)
      meter.style.setProperty('--level',level)
      // Live: what the microphone really does right now. Private: what voice
      // activation would do (push to talk has no level gate to show).
      const ptt=$('mode').value==='ptt'
      const open=t.own ? !ptt && rms>Number($('threshold').value)/1000 : !!voice()?.sending && !context().listen
      meter.classList.toggle('open',open); meter.classList.toggle('sending',open && !t.own)
      // Deafened means silent: the meter keeps working.
      t.monitor.gain.value=hear.checked && !voice()?.deaf ? 1 : 0
      if(performance.now()-spoken>250){
        spoken=performance.now()
        const db=Math.round(level*60-60)
        meter.setAttribute('aria-valuenow',String(db)); meter.setAttribute('aria-valuetext',`${db} dB${!open?'':t.own?', above voice activation threshold':', sending'}`)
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
  output.watch(()=>{ update(); if(test?.private) void test.ctx.setSinkId(output.ready?output.chosen.id:{type:'none'}).catch(()=>{}) })
  // A local test follows the input gain slider live (the call capture does so in voice.js).
  audioPro.watch(v=>{ if(test?.own) test.filter.input.gain.setTargetAtTime(v.inputGain/100,test.ctx.currentTime,0.02) })
  $('settings').addEventListener('close',()=>{ if(wanted || test) stop(); after='' })
  pressed(null); status(); update()
  return {changed,update,stop:()=>{ if(wanted || test) stop() },
    // Another channel: a different audience. Both tests end.
    moved:()=>{ if(wanted) stop(wanted==='live'?'Stopped: you changed channel.':held?'The check ended: you changed channel.':'The check ended because you are connecting.') },
    // Sending is stopped for a private test: an unmute has to wait (ui/app.js audio()).
    get holding(){return held},get running(){return !!test},get kind(){return wanted},get state(){return test ? {own:test.own,private:!!test.private,tracks:test.stream?.getTracks().filter(t=>t.readyState==='live').length ?? 0} : null}}
}
