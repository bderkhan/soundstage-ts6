import {chimes} from './chimes.js'
import {createRecPanel} from './rec-panel.js'
import {clock,recPrefs} from './rec-prefs.js'
import {hotkeys} from './hotkeys.js'
// Local voice recording, opt-in per session and never started by itself.
// Order: main creates the files, nothing written (recording.mjs) -> TeamSpeak
// recording flag (every client, official TeamSpeak included, shows it; a
// refusal records nothing) -> audio. One mixed file, or the mix plus a file
// for you and for each person heard.
// It listens passively: an AudioWorklet with no output (ui/rec-tap.js) copies
// the voice mix bus, your transmit tap and each member's own gain node, all
// in the same render quantum, and a worker (ui/rec-worker.js) encodes them,
// so nothing is added to the send or playback paths and the tracks line up
// to the sample. Member tracks are taken after your own volume for them,
// like the mix: someone you muted for yourself is in neither.
// Paused: nobody's audio is taken at all; the flag stays on, so the room
// still sees a recording in progress. Stopping (button, Record key, channel
// switch, disconnect, device change, full disk) finishes every file, then
// clears the flag.
export const MAX_PEOPLE=16
// Each person gets an input of their own for the whole recording: an input
// is never handed to someone else, so no track can carry two people.
const FIRST_PERSON=2, INPUTS=FIRST_PERSON+64
const MAX_PENDING=32*1048576
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const loaded=new WeakMap()
const loadTap=ctx=>{
  if(!loaded.has(ctx)){ const p=ctx.audioWorklet.addModule('./rec-tap.js'); loaded.set(ctx,p); p.catch(()=>loaded.delete(ctx)) }
  return loaded.get(ctx)
}
const bare=text=>String(text).replace(/\.$/,'')

// The button is the word REC (wave030-expanded SPEC §1): outlined when idle,
// red with the time while recording (REC 03:12), red outline with a pause
// mark and a still time while paused, unavailable (aria-disabled, never
// disabled, so it still explains itself) while browsing. While recording, a
// press opens the panel: stopping is never one stray click away.
// channel(), server(): names for the copy. person(id): {uid, name, here} of
// a roster entry, or null. avatar(name, uid): a small avatar node.
export function createRecorder({api,voice,warn,buttons,channel=()=>'this channel',server=()=>'the server',person=()=>null,avatar,openSettings=()=>{},tip=()=>{}}){
  let rec=null, busy=false, gated=false, lost=null
  const key=action=>{ const p=hotkeys.prefs, b=p.global && p.binds[action]?.global; return b ? hotkeys.label(b) : '' }
  const live=document.createElement('div')
  live.className='srOnly'; live.setAttribute('role','status')
  document.body.append(live)
  const say=text=>{ live.textContent=text }
  const panel=createRecPanel({api,warn,avatar,channel,server,key,openSettings,view,
    start:tracks=>start(tracks),pause:()=>togglePause(),stop:()=>rec && stop(rec),
    onopen:open=>{ rec?.worker.postMessage({watch:!!open}); for(const {button} of parts) button.setAttribute('aria-expanded','false'); if(open?.matches?.('.recordButton')) open.setAttribute('aria-expanded','true') }})
  // Built once: a press is never interrupted by replacing the button's nodes.
  const parts=buttons.map(button=>{
    const mark=document.createElement('span'), word=document.createElement('span'), count=document.createElement('span')
    mark.className='pz'; mark.hidden=true; mark.setAttribute('aria-hidden','true')
    word.className='recWord'; count.className='recClock t'
    word.textContent='REC'
    button.classList.add('recordButton','oa-key')
    button.replaceChildren(mark,word,count)
    button.removeAttribute('title')
    button.setAttribute('aria-haspopup','dialog'); button.setAttribute('aria-expanded','false')
    button.onclick=()=>press(button)
    return {button,mark,count}
  })
  // The REC key and the rack's Rec bug.
  function press(anchor){
    if(rec) return rec.state==='stopping' ? undefined : panel.deck(anchor)
    if(!voice() || busy || gated) return
    if(recPrefs.get().ask) panel.ask(anchor); else void start(recPrefs.get().tracks)
  }
  // What is recorded, by the audio itself: stands still while paused and if
  // the audio device ever stalls.
  const elapsed=r=>r.frames*20
  function render(){
    const on=!!rec, paused=on && rec.paused, text=on?clock(elapsed(rec)):''
    const off=!on && (gated || busy) || rec?.state==='stopping', prefs=recPrefs.get()
    for(const {button,mark,count} of parts){
      button.classList.toggle('recording',on)
      button.classList.toggle('is-rec',on && !paused)
      button.classList.toggle('is-paused',paused)
      button.classList.toggle('stopping',rec?.state==='stopping')
      if(mark.hidden===paused) mark.hidden=!paused
      if(button.disabled) button.disabled=false
      button.setAttribute('aria-disabled',String(off))
      if(count.textContent!==text) count.textContent=text
      const label=paused?'Recording paused. Open recording controls':on?'Recording this call. Open recording controls':gated?'Record this call. Join voice to record':'Record this call'
      if(button.getAttribute('aria-label')!==label) button.setAttribute('aria-label',label)
      const k=key('rec'), pk=key('recPause')
      tip(button,paused
        ? {name:`Paused · ${text}`,what:`Nothing is being saved. Others still see you as recording until you stop.${pk?` ${pk} resumes.`:''}`}
        : on ? {name:`Recording · ${text}`,what:`Click to pause, see what is recorded or stop.${k?` ${k} stops and saves.`:''}`,tone:'rec'}
        : gated ? {name:'Record this call',what:'Join voice to record.'}
        : {name:'Record this call',key:k,what:`${prefs.ask?'Choose one file or a track per person.':`Starts right away: ${prefs.tracks?'the mix and a track per person':'one file'}.`} **Everyone on the server sees that you’re recording.**`})
      button.setAttribute('aria-pressed',String(on))
    }
    panel.update()
  }
  // For the panel: what is being recorded right now.
  function view(){
    const r=rec
    if(!r) return null
    return {state:r.state,paused:r.paused,pausedFor:r.paused?performance.now()-r.pausedAt:0,ms:elapsed(r),tracks:r.tracks,bytes:r.bytes,free:r.free,full:r.full,
      mix:r.levels.get(0) ?? 0,
      people:r.tracks ? [{input:1,name:'You',self:true,level:r.levels.get(1) ?? 0,here:true},
        ...[...r.people.values()].filter(p=>p.heard!==null).map(p=>({input:p.input,name:p.name,uid:p.uid,level:r.levels.get(p.input) ?? 0,heard:p.heard,here:p.left===null,left:p.left,dropped:p.dropped}))] : []}
  }
  async function start(tracks){
    const v=voice()
    if(rec || busy) return
    if(!v || gated) return warn('Join voice to record.')
    if(typeof AudioEncoder==='undefined' || typeof AudioWorkletNode==='undefined') return warn('Recording is not available on this device.')
    busy=true; render()
    try {
      const made=await api.recording('start',{tracks})
      if(!made || made.error) return warn(made?.error || 'Could not start recording.')
      const failed=async()=>{ await api.recording('discard'); warn('Could not start recording on this device. Nothing was recorded.') }
      const ctx=v.ctx
      try { await loadTap(ctx) } catch { return void await failed() }
      // The flag first: without it, nothing is recorded.
      const refused=v===voice() ? await api.request('recording',{active:true}) : 'Disconnected.'
      if(refused || v!==voice()){
        await api.recording('discard')
        if(v===voice()) warn(`Recording not started: the server refused the recording indicator (${bare(refused)}). Nothing was recorded.`)
        return
      }
      try { if(v.ctx!==ctx) throw Error('moved'); begin(v,tracks,made) }
      catch { await failed(); await api.request('recording',{active:false}) }
    } finally { busy=false; render() }
  }
  function begin(v,tracks,made){
    const ctx=v.ctx
    const node=new AudioWorkletNode(ctx,'rec-tap',{numberOfInputs:tracks?INPUTS:1,numberOfOutputs:0,channelCount:2,channelCountMode:'explicit',channelInterpretation:'speakers'})
    const worker=new Worker(new URL('./rec-worker.js',import.meta.url),{type:'module',name:'Recorder'})
    const r={v,ctx,node,worker,tracks,name:made.name,state:'live',frames:0,bytes:0,free:made.free ?? null,queue:Promise.resolve(),pending:0,
      paused:false,pausedAt:0,pauses:0,pausedMs:0,people:new Map(),next:FIRST_PERSON,connected:new Map(),levels:new Map(),full:false}
    r.ended=new Promise(resolve=>{ r.end=resolve })
    const wires=new MessageChannel()
    worker.onmessage=({data})=>message(r,data)
    worker.onerror=e=>{ e.preventDefault?.(); if(rec===r) void stop(r,'Recording stopped: the recorder failed.') }
    worker.postMessage({start:true,tracks,max:FIRST_PERSON+MAX_PEOPLE,port:wires.port1},[wires.port1])
    node.port.postMessage({port:wires.port2},[wires.port2])
    const tx=v.txTap
    v.mix.connect(node,0,0)
    // Your own voice (and soundboard) only as it is actually sent.
    tx.connect(node,0,0)
    if(tracks) tx.connect(node,0,1)
    r.tap={
      changed(){ if(v.ctx!==ctx) void stop(r,'Recording stopped: the audio device changed.') },
      sending(){},
      peer(id,gain){ if(tracks) follow(r,id,gain) },
      forget(id){ for(const p of r.people.values()) if(p.id===id) leave(r,p) }
    }
    r.detach=()=>{
      v.taps.delete(r.tap)
      for(const [from,...to] of [[v.mix,node],[tx,node],...[...r.connected.values()].map(g=>[g,node])]) { try { from.disconnect(...to) } catch { /* graph already gone */ } }
      r.connected.clear()
      node.port.close()
    }
    v.taps.add(r.tap)
    if(tracks) for(const [id,p] of v.peers) follow(r,id,p.gain)
    rec=r
    chimes.play('recordStart'); say('Recording started.')
  }
  // A member's gain node was built (first words, or again after a deafen):
  // connect it to that person's own input. People are told apart by their
  // TeamSpeak identity; numeric client IDs are reused.
  function follow(r,id,gain){
    const who=person(id), uid=who?.uid || ''
    let p=uid && [...r.people.values()].find(x=>x.uid===uid && (x.id===null || x.id===id))
    if(!p){
      for(const x of r.people.values()) if(x.id===id && (!uid || x.uid!==uid)) leave(r,x)
      if(r.next>=INPUTS){ r.full=true; return }
      p={input:r.next++,id,uid,name:who?.name || '',heard:null,left:null,dropped:false}
      r.people.set(p.input,p)
    }
    p.id=id; p.left=null
    gain.connect(r.node,0,p.input)
    r.connected.set(id,gain)
  }
  function leave(r,p){
    r.connected.delete(p.id)
    p.id=null
    p.left??=elapsed(r)
  }
  // Roster facts for the panel, and the name of someone heard before the
  // roster had them.
  function people(r){
    for(const p of r.people.values()){
      if(p.id===null) continue
      const who=person(p.id)
      if(who && !p.uid){ p.uid=who.uid; p.name ||= who.name }
      if(who && (!p.uid || p.uid===who.uid)) p.left=who.here ? null : p.left ?? elapsed(r)
    }
  }
  function message(r,data){
    if(data.batch) return save(r,data.batch)
    if(data.error) return void (rec===r && stop(r,'Recording stopped: the recorder failed.'))
    if(data.end){ r.frames=data.frames; return r.end() }
    if(data.full!==undefined){ const p=r.people.get(data.full); if(p){ p.heard=elapsed(r); p.dropped=true } r.full=true; return panel.update() }
    if(data.frames!==undefined && rec===r){
      r.frames=data.frames; r.levels=new Map(data.levels ?? [])
      people(r); render()
    }
  }
  function save(r,batch){
    people(r)
    let size=0
    const tracks=batch.tracks.map(t=>{
      const p=r.people.get(t.input)
      if(p) p.heard??=elapsed(r)
      size+=t.data.length
      return {track:t.track,name:p?.name || 'Speaker',sizes:t.sizes,data:t.data}
    })
    r.pending+=size
    if(r.pending>MAX_PENDING && rec===r) return void stop(r,'Recording stopped: the disk is too slow.')
    r.queue=r.queue.then(async()=>{
      try {
        if(r.dropped) return
        const result=await api.recording('chunk',{frames:batch.frames,tracks})
        if(!result || result.error){
          r.dropped=true
          // Main stopped it and says what was saved right after (stopped()).
          await wait(1500)
          if(rec===r && r.state==='live') void stop(r,result?.error || 'Recording stopped.',true)
        }else{ r.bytes=result.bytes; r.free=result.free }
      } finally { r.pending-=size }
    }).catch(()=>{})
  }
  function togglePause(){
    const r=rec
    if(!r || r.state!=='live') return
    r.paused=!r.paused
    r.node.port.postMessage({pause:r.paused})
    if(r.paused){ r.pausedAt=performance.now(); r.pauses++; r.levels=new Map() } else r.pausedMs+=performance.now()-r.pausedAt
    chimes.play(r.paused?'recordPause':'recordResume')
    say(r.paused?'Recording paused. Nothing is being saved.':'Recording resumed.')
    render()
  }
  function close(r){
    if(r.paused) r.pausedMs+=performance.now()-r.pausedAt
    r.paused=false
    r.detach()
  }
  // Last audio, finish the files, then clear the flag. `forced`: main already
  // finished them (channel change, write failure, full disk) and cleared the flag.
  function stop(r,message,forced=false){
    if(r.done) return r.done
    r.state='stopping'; render()
    r.done=(async()=>{
      if(forced) r.dropped=true
      else{
        r.node.port.postMessage({stop:true})
        if(await Promise.race([r.ended.then(()=>false),wait(800).then(()=>true)])){
          // The tap never answered (its audio device is gone).
          r.worker.postMessage({finish:true})
          await Promise.race([r.ended,wait(2500)])
        }
      }
      const was=r.paused
      close(r)
      r.worker.terminate()
      if(!forced) await r.queue
      let saved=r.forced, still=null
      if(!forced){
        saved=await api.recording('stop')
        if(r.forced) saved=r.forced
        // Never leave the indicator on silently: retry once (anti-flood), then say so.
        still=await api.request('recording',{active:false})
        if(still && rec===r){ await wait(1500); still=await api.request('recording',{active:false}) }
      }
      if(rec===r) rec=null
      r.paused=was
      render()
      chimes.play('recordStop')
      const flag=still && still!=='Not connected.' ? `The server may still show you as recording (${bare(still)}).` : ''
      finished(r,saved,message,flag)
    })()
    return r.done
  }
  function finished(r,saved,message,flag=''){
    if(!saved || saved.error || saved.empty || !saved.files?.length){
      warn([message || 'Recording stopped.',saved?.empty?'Nothing was recorded.':'',flag].filter(Boolean).join(' '))
      return say('Recording stopped.')
    }
    panel.saved({...saved,pauses:r?.pauses ?? 0,pausedMs:r?.pausedMs ?? 0,why:[message,flag].filter(Boolean).join(' ')})
    say(`${message ? message+' ' : ''}Recording saved.`)
  }
  // The Record and Pause keys (Settings > Keybinds), from any app. With
  // another app in front, Record starts at once with the saved choices: a
  // question in a window behind a game would look like a recording that never
  // began. In front, it asks if REC does (and REC is there to ask at).
  hotkeys.on('rec',()=>{
    if(rec) return void stop(rec)
    if(busy) return
    const at=recPrefs.get().ask && !gated && document.hasFocus() && !document.querySelector('dialog:modal') && buttons.find(b=>b.checkVisibility())
    if(at) panel.ask(at); else void start(recPrefs.get().tracks)
  })
  hotkeys.on('recPause',()=>togglePause())
  hotkeys.onStatus(()=>render())
  recPrefs.watch(()=>render())
  render()
  return {
    get active(){ return !!rec },
    // Opens the controls at another node (the rack's Rec bug).
    open:anchor=>press(anchor),
    // Browsing (not in voice): unavailable, with the reason in its tooltip.
    gate(off){ off=!!off; if(off!==gated){ gated=off; if(off) panel.close(); render() } },
    // Channel name changed (tooltip text).
    refresh(){ render() },
    // Stop and save before leaving: disconnect, server or channel switch.
    finish(message){ return rec ? stop(rec,message) : Promise.resolve() },
    // Main stopped it (it finished the files and cleared the flag).
    stopped(value){
      if(!value?.stopped) return
      if(!rec){ const r=lost; lost=null; if(r) finished(r,value,'The connection ended, so the recording stopped.'); return }
      rec.forced=value
      const why={channel:'You left the channel, so the recording stopped.',write:'The recording could not be written any further.',space:'Your disk is almost full, so the recording stopped.'}[value.reason]
      void stop(rec,why || 'Recording stopped.',true)
    },
    // Connection gone: main finishes the files; tear down locally.
    reset(){
      const r=rec
      rec=null; busy=false
      if(r){
        r.dropped=true
        if(!r.done){ lost=r; close(r); r.worker.terminate() }
      }
      panel.close()
      render()
    }
  }
}
