import {chimes} from './chimes.js'
// Local voice recording, opt-in per session and never started by itself.
// Order: Save dialog (main creates the file, nothing written) -> TeamSpeak
// recording flag (every client, official TeamSpeak included, shows it; a
// refusal records nothing) -> MediaRecorder. It listens passively to the
// voice mix bus and to the processed microphone while it transmits, so
// nothing is added to the send or playback paths. 1.5 s chunks go straight
// to disk. Stopping (button, channel switch, disconnect, device change)
// writes the last chunk, closes the file, then clears the flag.
const MIME='audio/webm;codecs=opus', SLICE=1500
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const clock=ms=>{
  const s=Math.max(0,Math.floor(ms/1000)), h=Math.floor(s/3600), m=Math.floor(s/60)%60, two=n=>String(n).padStart(2,'0')
  return (h?`${h}:${two(m)}`:two(m))+':'+two(s%60)
}
const size=bytes=>bytes<1048576?`${Math.max(1,Math.round(bytes/1024))} KB`:`${(bytes/1048576).toFixed(1)} MB`

// The button is the word REC (wave030-expanded SPEC §1): outlined when idle,
// red with the time while recording (REC 03:12), unavailable (aria-disabled,
// never disabled, so it still explains itself) while browsing.
// channel(): the current channel's name for the tooltip.
export function createRecorder({api,voice,warn,buttons,channel=()=>'this channel',tip=()=>{}}){
  let rec=null, busy=false, gated=false
  // Built once: a press is never interrupted by replacing the button's nodes.
  const parts=buttons.map(button=>{
    const word=document.createElement('span'), count=document.createElement('span')
    word.className='recWord'; count.className='recClock t'
    word.textContent='REC'
    button.classList.add('recordButton','oa-key')
    button.replaceChildren(word,count)
    button.removeAttribute('title')
    button.onclick=()=>void toggle()
    return {button,count}
  })
  function render(){
    const live=!!rec, text=live?clock(performance.now()-rec.started):''
    const off=!live && (gated || busy) || rec?.state==='stopping'
    for(const {button,count} of parts){
      button.classList.toggle('recording',live)
      button.classList.toggle('is-rec',live)
      button.classList.toggle('stopping',rec?.state==='stopping')
      if(button.disabled) button.disabled=false
      button.setAttribute('aria-disabled',String(off))
      if(count.textContent!==text) count.textContent=text
      const label=live?'Stop recording':gated?'Record this call. Join voice to record':'Record this call'
      if(button.getAttribute('aria-label')!==label) button.setAttribute('aria-label',label)
      tip(button,live
        ? {name:'Stop recording',what:`Recording for ${text} to Downloads. Stopping saves the file and clears the recording sign everyone sees.`,tone:'rec'}
        : gated ? {name:'Record this call',what:'Join voice to record.'}
        : {name:'Record this call',what:`Saves ${channel()}’s voice to a file on this PC. **Everyone on the server sees that you’re recording.**`})
      button.setAttribute('aria-pressed',String(live))
    }
  }
  render()
  async function toggle(){
    if(rec) return rec.state==='stopping' ? undefined : stop(rec)
    const v=voice()
    if(!v || busy || gated) return
    if(typeof MediaRecorder==='undefined' || !MediaRecorder.isTypeSupported(MIME)) return warn('Recording is not available on this device.')
    busy=true; render()
    try {
      const file=await api.recording('start')
      if(file?.cancelled) return
      if(!file || file.error) return warn(file?.error || 'Could not start recording.')
      // The flag first: without it, nothing is recorded.
      const refused=v===voice() ? await api.request('recording',{active:true}) : 'Disconnected.'
      if(refused || v!==voice()){
        await api.recording('discard')
        if(v===voice()) warn(`Recording not started: the server refused the recording indicator (${String(refused).replace(/\.$/,'')}). Nothing was recorded.`)
        return
      }
      try { begin(v,file.name) }
      catch {
        await api.recording('discard')
        await api.request('recording',{active:false})
        warn('Could not start recording on this device. Nothing was recorded.')
      }
    } finally { busy=false; render() }
  }
  function begin(v,name){
    const ctx=v.ctx, dest=ctx.createMediaStreamDestination(), gate=ctx.createGain()
    gate.gain.value=v.sending?1:0
    gate.connect(dest)
    v.mix.connect(dest)
    const r={v,ctx,dest,gate,name,mic:null,bytes:0,queue:Promise.resolve(),state:'live',started:performance.now()}
    // Your own voice only while it is actually sent (unmuted, voice
    // activity or push to talk open): the transmit edges drive this gate.
    const mic=()=>{
      const tap=v.ctx===ctx?v.tap:null
      if(tap===r.mic) return
      try { r.mic?.disconnect(gate) } catch { /* graph already gone */ }
      r.mic=tap
      tap?.connect(gate)
    }
    r.tap={
      changed(){ if(v.ctx!==ctx) void stop(r,'Recording stopped: the audio device changed.'); else mic() },
      sending(open){ gate.gain.setTargetAtTime(open?1:0,ctx.currentTime,0.005) }
    }
    v.taps.add(r.tap)
    mic()
    r.detach=()=>{
      v.taps.delete(r.tap)
      try { r.mic?.disconnect(gate) } catch { /* graph already gone */ }
      try { v.mix.disconnect(dest) } catch { /* graph already gone */ }
      gate.disconnect()
      dest.stream.getTracks().forEach(t=>t.stop())
    }
    let media
    try {
      media=r.media=new MediaRecorder(dest.stream,{mimeType:MIME,audioBitsPerSecond:96000})
      media.ondataavailable=({data})=>{
        if(!data.size) return
        r.queue=r.queue.then(async()=>{
          if(r.dropped) return
          const result=await api.recording('chunk',new Uint8Array(await data.arrayBuffer()))
          if(result?.error){ r.dropped=true; if(rec===r && r.state==='live') void stop(r,result.error,true) }
          else r.bytes=result.bytes
        }).catch(()=>{})
      }
      media.onerror=()=>void stop(r,'Recording stopped: the recorder failed.')
      media.start(SLICE)
    } catch (error) { r.detach(); throw error }
    rec=r
    r.timer=setInterval(render,1000)
    chimes.play('recordStart')
  }
  // Last chunk, close the file, then clear the flag. `forced`: main already
  // closed the file (channel change, write failure) and cleared the flag.
  function stop(r,message,forced=false){
    if(r.done) return r.done
    r.state='stopping'; render()
    r.done=(async()=>{
      const stopped=new Promise(resolve=>r.media.addEventListener('stop',resolve,{once:true}))
      try { if(r.media.state!=='inactive') r.media.stop() } catch { /* already stopped */ }
      await Promise.race([stopped,wait(3000)])
      if(forced) r.dropped=true
      await r.queue
      r.detach()
      let saved=r.forced, still=null
      if(!forced){
        saved=await api.recording('stop')
        // Never leave the indicator on silently: retry once (anti-flood), then say so.
        still=await api.request('recording',{active:false})
        if(still && rec===r){ await wait(1500); still=await api.request('recording',{active:false}) }
      }
      clearInterval(r.timer)
      if(rec===r) rec=null
      render()
      chimes.play('recordStop')
      const file=saved?.name ? `${saved.name} (${size(saved.bytes||0)})` : 'the file'
      const flag=still && still!=='Not connected.' ? ` The server may still show you as recording (${String(still).replace(/\.$/,'')}).` : ''
      warn((message ? `${message} Saved ${file}.` : `Recording saved: ${file}.`)+flag,!message && !flag)
    })()
    return r.done
  }
  return {
    get active(){ return !!rec },
    // Browsing (not in voice): unavailable, with the reason in its tooltip.
    gate(off){ off=!!off; if(off!==gated){ gated=off; render() } },
    // Channel name changed (tooltip text).
    refresh(){ render() },
    // Stop and save before leaving: disconnect, server or channel switch.
    finish(message){ return rec ? stop(rec,message) : Promise.resolve() },
    // Main stopped it (it closed the file and cleared the flag).
    stopped(value){
      if(!rec || !value?.stopped) return
      rec.forced=value
      const why={channel:'Recording stopped: you left the channel.',write:'Recording stopped: the file could not be written.'}[value.reason]
      void stop(rec,why || 'Recording stopped.',true)
    },
    // Connection gone: main has closed the file; tear down locally.
    reset(){
      const r=rec
      rec=null; busy=false
      if(r){
        r.dropped=true
        clearInterval(r.timer)
        try { if(r.media.state!=='inactive') r.media.stop() } catch { /* already stopped */ }
        r.detach()
      }
      render()
    }
  }
}
