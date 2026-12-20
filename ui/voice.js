import {output} from './output.js'
import {Filter,constraints,sameProcessing,limit,limiterCurve,LIMIT_RANGE} from './noise-filter.js'
import {prefs,audioPro} from './prefs.js'
import {chimes} from './chimes.js'
import {tally} from './tally.js'
import {hideStreamSources} from './stream-audio.js'; hideStreamSources() // [lane-stream-audio] mic/speaker pickers never list the stream-audio virtual source/sink
const $ = id => document.getElementById(id)
// Voice settings microphone input gain as a linear factor (0..2).
const inputGain=()=>audioPro.get('inputGain')/100
// Voice activity sends this many 20 ms frames from before its gate opened (100 ms).
const PRE_ROLL=5
// Playback jitter cushion per speaker (seconds): start, and the most it grows to.
const CUSHION=0.06, CUSHION_MAX=0.2
// How long (ms) a packet that came before its predecessor waits for it.
const REORDER_MS=40
// Samples (60 ms at 48 kHz) eased in after a lost frame.
const SETTLE=2880
// Member gains: 0 = muted locally, 1 = as sent, up to 2 (200%).
export const MAX_GAIN=2
const clampGain=value=>Number.isFinite(value) ? Math.min(MAX_GAIN,Math.max(0,value)) : 1
// The user's explicit microphone choice for this app run, kept apart from the
// settings list ('' = follow the system default). Once the chosen input is
// lost (unplugged, access revoked, capture ended or a stale/foreign capture),
// nothing captures until the user chooses a microphone again and unmutes.
// The OS can briefly reroute an active capture before loss is detected.
let mic={id:'',label:'System default'}, micLost=false, polling=false, tick=0
export const input={
  onlost:()=>{},
  capturing:false,
  // A microphone test holds its own capture (ui/mic-test.js).
  testing:false,
  watchers:0,
  get chosen(){return mic},
  get ready(){return !micLost},
  // Explicit user choice only.
  choose(id,label){ mic={id,label:id?label:'System default'}; micLost=false },
  fail(){
    if(micLost) return
    micLost=true
    input.onlost()
  },
  // Re-validate the choice against the device list. A result that predates a
  // newer explicit choice is ignored. Without access, device IDs are hidden,
  // which also counts as lost.
  async check(devices){
    if(micLost || !mic.id) return
    const choice=mic
    try { devices??=await navigator.mediaDevices.enumerateDevices() } catch { devices=[] }
    if(micLost || choice!==mic) return
    if(!devices.some(d=>d.kind==='audioinput' && d.deviceId===choice.id)) input.fail()
  }
}
navigator.mediaDevices?.addEventListener('devicechange',()=>void input.check())
// Linux sound servers move a capture stream to the default source when its
// device vanishes, without ending the track or a devicechange. Poll every
// 100 ms while capturing (500 ms otherwise) to bound that.
setInterval(async()=>{
  tick++
  if(polling || micLost || !mic.id || !input.watchers || (!input.capturing && !input.testing && tick%5)) return
  polling=true
  try { await input.check() } finally { polling=false }
},100)
// Capture that is no longer wanted when getUserMedia settles.
class Stale extends Error {}
// Chromium keeps a released output stream open for 5 s and hands it to the
// next stream for the same device. Linux sound servers move the stream of a
// vanished device to the default one and make it follow the default, so that
// reused stream plays on the wrong speakers. A device released after a loss
// is reopened only once that stream is gone. {id, at} of the last such release.
const REUSE_MS=6000
let released=null
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
// While a microphone is live, Chromium's echo canceller keeps the output
// stream of the device a context last started on open, even after that
// device vanished and its stream was redirected; a new stream for the device
// joins it. A context started on the system default moves the echo
// reference there and releases that stream. It plays nothing and closes.
async function unpin() {
  const ctx=new AudioContext({sinkId:''})
  try {
    if (ctx.state!=='running') await Promise.race([new Promise(resolve=>{ ctx.onstatechange=()=>{ if(ctx.state==='running') resolve() } }),wait(1000)])
  } catch { /* no default device: nothing to move */ }
  finally { await ctx.close().catch(()=>{}) }
}
// Playback only. The server announces priority on people, not on packets.
// Keep the setting independent of per-person levels and watched streams.
const DUCK='soundstage.priority.v1', duck=$('priorityDuck'), db=$('priorityDb')
const levels=new EventTarget()
function priorityLevel(){ return duck?.ariaChecked==='true'?Number(db.value):0 }
function showLevel(){
  db.disabled=duck.ariaChecked!=='true'
  db.setAttribute('aria-valuetext',`${db.value} dB`)
  $('priorityDbValue').value=`${db.value} dB`
}
function saveLevel(){
  showLevel()
  try { localStorage.setItem(DUCK,JSON.stringify({on:!db.disabled,db:Number(db.value)})) } catch { /* this run only */ }
  levels.dispatchEvent(new Event('change'))
}
if(duck && db){
  try {
    const saved=JSON.parse(localStorage.getItem(DUCK))
    if(saved?.on===false) duck.ariaChecked='false'
    if(Number.isInteger(saved?.db) && saved.db>=0 && saved.db<=24) db.value=saved.db
  } catch { /* defaults */ }
  showLevel()
  duck.onclick=()=>{ duck.ariaChecked=String(duck.ariaChecked!=='true'); saveLevel() }
  db.oninput=saveLevel
}
function showPriority(names,amount){
  const name=names[0], text=`Priority · ${name}${names.length>1?` +${names.length-1}`:''}`
  const what=`${names.join(', ')} ${names.length>1?'are':'is'} talking, so other voices are ${amount} dB quieter for you. Doesn’t change who may talk. Click to change this in Voice settings.`
  tally.set('prio',amount?{tone:'off',icon:'audioLines',text,short:'Priority',title:'Priority speaker',label:what,data:{'data-tip-what':what},
    action:()=>{ $('prefs').click(); duck.focus(); duck.scrollIntoView({block:'center'}) }}:null)
}
export class Voice {
  muted = true
  deaf = false
  #pressed = false
  #keyed = false
  // Push-to-talk key state. A press that really opens the microphone (push
  // to talk, unmuted, not deafened) clicks; its release (or a mute or blur
  // while held) clicks again. Repeats and presses while muted stay silent.
  get pressed() { return this.#pressed }
  set pressed(on) {
    on=!!on
    if (on===this.#pressed) return
    this.#pressed=on
    if (on && $('mode').value==='ptt' && !this.muted && !this.deaf && !this.closed) { this.#keyed=true; chimes.cue('pttOn') }
    else if (!on && this.#keyed) { this.#keyed=false; chimes.cue('pttOff') }
  }
  peers = new Map()
  // Per-session member gains (0 = muted). Kept across deafen, decoder
  // restarts and context replacement; cleared only when the member departs or
  // is replaced.
  volumes = new Map()
  routed = false
  // Playback counters for this connection (Connection info). They only count
  // what happened on this computer; they change nothing and are not packet
  // loss: a gap can start at the speaker, the server, the network or here.
  //   late     packets discarded: older than one already played
  //   missing  sequence numbers skipped while someone was talking
  //   skipped  decoded 20 ms frames dropped because playback was far behind
  //   dry      playback ran out mid-speech and started again
  //   renewed  the audio context was replaced (lost or stalled device)
  //   outputs / inputs  changes of the applied speakers / opened microphone
  heard = new Map()
  // Learned jitter cushion per speaker: {target (s), dryAt (context time)}.
  cushion = new Map()
  counts = {late:0,missing:0,skipped:0,dry:0,renewed:0,outputs:0,inputs:0}
  #tally(id) {
    let h=this.heard.get(id)
    if (!h) this.heard.set(id,h={at:undefined,late:0,missing:0,skipped:0,dry:0})
    return h
  }
  #count(id,what,n=1) {
    this.#tally(id)[what]+=n; this.counts[what]+=n
    if (what==='late') { const now=performance.now(); this.#minute(now); this.lately.push(now) }
  }
  // When the late packets of the last minute came (kept to that minute).
  lately = []
  #minute(now) { while (this.lately.length && now-this.lately[0]>60000) this.lately.shift(); return this.lately.length }
  // kind: 'outputs' | 'inputs'. Also called when the system default this app
  // follows became another device (ui/headset.js).
  routeChanged(kind) { this.counts[kind]++; this.routeAt=performance.now() }
  #opened(track) {
    const s=track?.getSettings() ?? {}, key=JSON.stringify([s.deviceId,s.groupId,track?.label])
    if (this.sourceKey!==undefined && this.sourceKey!==key) this.routeChanged('inputs')
    this.sourceKey=key
  }
  // {paused, deaf, ago (ms since audio was last really scheduled to play, or
  // null), by, routeAgo, ...counts, speakers:[{id, ago, late, ...}]}
  playback() {
    const now=performance.now(), ago=at=>at===undefined ? null : Math.max(0,now-at)
    const speakers=[...this.heard].map(([id,h])=>({id,...h,ago:ago(h.at)})).sort((a,b)=>(a.ago??Infinity)-(b.ago??Infinity))
    return {paused:!this.routed,deaf:this.deaf,ago:ago(this.heardAt),by:this.heardFrom ?? null,lateMinute:this.#minute(now),routeAgo:ago(this.routeAt),...this.counts,speakers}
  }
  // Called after the context, the capture graph or its processing changed
  // (Voice settings status, microphone test).
  onchain = () => {}
  // Passive taps (local recording): told when the context, the peer mix or
  // the microphone tap changed, and on each transmit open/close edge.
  // Optional: peer(id, gain) when a member's gain node is built (a tap may
  // connect it onward; release() disconnects it) and forget(id) when that
  // numeric ID stops being that member.
  taps = new Set()
  sending = false
  changed() {
    this.onchain()
    for (const tap of this.taps) tap.changed()
  }
  constructor(warn,activity,dropped) {
    this.warn = warn
    this.activity = activity
    // Capture ended without a user mute: the owner stops, syncs and warns.
    this.dropped = dropped
    input.watchers++
    this.open()
    levels.addEventListener('change',this.#priorityChanged)
    this.unroute=output.subscribe(id=>this.route(id))
  }
  // A new context on no device: nothing plays until the chosen speakers are
  // applied.
  open() {
    const ctx=this.ctx=new AudioContext({sampleRate:48000,latencyHint:'interactive',sinkId:{type:'none'}})
    this.sink=null
    // Every member's gain feeds one unity sum, then the same soft limiter as
    // the microphone (identity up to -1.4 dBFS, never full scale): a decoder
    // overshoot after a gap or a restart, or two loud people at once, never
    // clips (QA alpha.10 L1b). `mix` is the limited bus: it plays, and a
    // recording or clip only listens to it.
    this.sum=ctx.createGain()
    this.mix=new WaveShaperNode(ctx,{curve:limiterCurve(),oversample:'none'})
    this.sum.connect(new GainNode(ctx,{gain:1/LIMIT_RANGE})).connect(this.mix)
    this.mix.connect(ctx.destination)
    ctx.resume().catch(()=>{ if(ctx===this.ctx) this.warn('Could not open audio device.') })
    ctx.onerror=()=>{ if(!this.closed && this.routed && ctx===this.ctx) output.fail() }
    this.changed()
  }
  // The capture worklet is loaded in the current context.
  get ready() { return !!this.loaded && this.loaded===this.ctx }
  // id: confirmed sink ('' = system default) or null = no device.
  route(id) {
    this.want=id; this.routed=false; this.retried=false
    // Discard already scheduled frames on the previous device, not the mix.
    this.releaseAll()
    if (!this.switching) void this.switchSink()
  }
  // One setSinkId at a time, latest choice wins: overlapping switches can
  // leave Chromium's context suspended, which also stops mic capture.
  async switchSink() {
    this.switching=true
    try {
      for (;;) {
        const id=this.want
        // Never reuse a context after a lost route: Chromium can reopen the
        // device with a frozen clock or on its old, redirected stream.
        if (id!==null && this.stale) { await this.renew(); if (this.closed) return; continue }
        const hold=id!==null && released?.id===id ? released.at+REUSE_MS-performance.now() : 0
        if (hold>0) { await wait(hold); if (this.closed) return; continue }
        let ok=true
        try { await this.ctx.setSinkId(id??{type:'none'}) } catch { ok=false }
        if (this.closed) return
        if (ok) {
          // Leaving a device for no device means it was lost.
          const lost=id===null ? this.sink : null
          this.sink=id
          if (this.sinkSeen!==undefined && this.sinkSeen!==id) this.routeChanged('outputs')
          this.sinkSeen=id
          if (id!==null) this.pinned=true
          else if (this.pinned!==false) {
            // Also when starting lost: an earlier connection may have left it.
            this.pinned=false
            await unpin()
            if (lost!==null) { this.stale=true; released={id:lost,at:performance.now()} }
            if (this.closed) return
          }
        } else if (id!==null) this.stale=true
        if (this.want!==id) continue
        if (!ok) {
          if (id!==null) output.fail()
          if (this.want!==id) continue
          return
        }
        if (this.ctx.state==='suspended') await this.ctx.resume().catch(()=>{})
        if (this.closed) return
        if (this.want!==id) continue
        this.routed=id!==null
        if (this.routed) this.watch(id)
        return
      }
    } finally { this.switching=false }
  }
  // Replace a stale context with a new one on no device. Member gains stay;
  // a live capture moves over before the old context closes.
  async renew() {
    const old=this.ctx
    this.stale=false
    this.counts.renewed++
    this.releaseAll()
    this.open()
    if (this.capture) {
      try { await this.wire() }
      catch { if (!this.closed && this.stream) this.dropped('Microphone stopped while switching speakers. You are muted.') }
    }
    old.close().catch(()=>{})
  }
  // Chromium can report a running context on the device while its clock
  // stands still, so nothing plays or captures. Check once after each switch;
  // replace a stalled context once, then pause the speakers until chosen again.
  watch(id) {
    const ctx=this.ctx, start=ctx.currentTime
    setTimeout(()=>{
      if (this.closed || ctx!==this.ctx || this.want!==id || !this.routed || this.switching || ctx.state!=='running' || ctx.currentTime-start>0.1) return
      if (this.retried) return output.fail()
      this.retried=true; this.stale=true; this.routed=false
      this.releaseAll()
      void this.switchSink()
    },1000)
  }
  // Open the chosen microphone only. Throws Stale when the result is no
  // longer wanted: closed, cancelled (hold), choice changed or lost meanwhile,
  // or the capture is not the chosen device.
  async start() {
    if (!input.ready) throw new Stale()
    this.cancelled=false
    const choice=input.chosen
    // Echo cancellation, gain control and WebRTC noise suppression as set in
    // Voice settings; the AI modes run in the capture graph (wire).
    const audio=constraints(), applied={...audio}
    if (choice.id) audio.deviceId={exact:choice.id}
    let stream
    try { stream=await navigator.mediaDevices.getUserMedia({audio}) }
    catch (error) {
      // Gone or access refused: require a new explicit choice.
      if (!this.closed && !this.cancelled && choice===input.chosen && (['NotAllowedError','SecurityError'].includes(error?.name) || choice.id && ['NotFoundError','OverconstrainedError'].includes(error?.name))) input.fail()
      throw error
    }
    const track=stream.getAudioTracks()[0]
    const foreign=track?.readyState!=='live' || !!choice.id && track.getSettings().deviceId!==choice.id
    if (this.closed || this.cancelled || choice!==input.chosen || !input.ready || foreign) {
      stream.getTracks().forEach(t=>t.stop())
      if (foreign && !this.closed && choice===input.chosen) input.fail()
      throw new Stale()
    }
    this.stream=stream; this.applied=applied; input.capturing=true
    this.#opened(track)
    try {
      this.tx={hang:0,talking:false,time:0,inFlight:0,eosPending:false}
      await this.wire(()=>{ if (this.closed || this.cancelled || choice!==input.chosen || !input.ready || !this.live) throw new Stale() })
      const encoder=this.encoder=new AudioEncoder({output:chunk=>{
        if (encoder!==this.encoder) return
        const tx=this.tx
        if (tx.inFlight>0) tx.inFlight--
        if (this.muted || this.deaf) { tx.eosPending=false; return }
        const data=new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        window.stage.transmit(data)
        this.activity('self')
        if (tx.eosPending && tx.inFlight===0) { tx.eosPending=false; window.stage.transmit(new Uint8Array()) }
      },error:()=>{ if (encoder===this.encoder) this.dropped('Microphone encoder stopped. You are muted.') }})
      encoder.configure({codec:'opus',sampleRate:48000,numberOfChannels:1,bitrate:32000,opus:{frameDuration:20000}})
      // Unplugged, access revoked or stopped by the system.
      track.onended=()=>{ if(this.stream===stream) input.fail() }
    } catch (error) { this.stop(); throw error }
    // Processing changed while the microphone was opening.
    if (!sameProcessing(constraints(),this.applied)) void this.reprocess()
  }
  // Apply the Voice settings processing to a live capture. A noise filter
  // mode switch happens in the graph; echo cancellation, gain control and
  // WebRTC noise suppression need the microphone reopened with the new
  // constraints, which replaces the stream under the same graph. Never
  // changes mute state; a failed reopen drops the microphone (muted).
  async reprocess() {
    const c=this.capture
    if (!this.stream || !c) return this.onchain()
    if (sameProcessing(constraints(),this.applied)) { void c.filter.set(prefs.get('noiseSuppression')); return }
    const old=this.stream, choice=input.chosen, turn=this.reopening=Symbol('reopen')
    const audio=constraints(), applied={...audio}
    if (choice.id) audio.deviceId={exact:choice.id}
    let stream
    try { stream=await navigator.mediaDevices.getUserMedia({audio}) }
    catch {
      if (!this.closed && this.stream===old && this.reopening===turn) this.dropped('Microphone could not restart with the new processing settings. You are muted.')
      return
    }
    const track=stream.getAudioTracks()[0]
    if (this.closed || this.stream!==old || this.reopening!==turn || choice!==input.chosen || !input.ready || track?.readyState!=='live' || !!choice.id && track.getSettings().deviceId!==choice.id) {
      stream.getTracks().forEach(t=>t.stop())
      return
    }
    this.stream=stream; this.applied=applied
    this.#opened(track)
    track.onended=()=>{ if(this.stream===stream) input.fail() }
    // The graph may have moved to a new context meanwhile (renew).
    const now=this.capture
    if (now) {
      const src=now.filter.ctx.createMediaStreamSource(stream)
      src.connect(now.filter.input); now.src.disconnect(); now.src=src
      void now.filter.set(prefs.get('noiseSuppression'))
    }
    old.getTracks().forEach(t=>t.stop())
    this.onchain()
    if (!sameProcessing(constraints(),this.applied)) void this.reprocess()
  }
  // The processed microphone signal of the live capture graph (what voice
  // activity sees and the encoder sends), or null.
  get tap() { return this.capture?.filter.output ?? null }
  // Soundboard seam: {active, allowed, input} where input is an AudioNode in
  // this.ctx (the board bus, mono). While set, input feeds the frames
  // worklet's second input and the transmit tap, and frame() mixes it after
  // the noise filter; it is sent only while active and allowed are both true.
  // Set it to null when the board is idle: the worklet then sees no second
  // input and every frame is exactly the microphone frame. After a context
  // change (taps changed()) the owner sets a bus built on the new context.
  #board = null
  #boardLink = null
  get board() { return this.#board }
  set board(board) {
    const next=board && typeof board==='object' && board.input instanceof AudioNode ? board : null
    if (next===this.#board) return
    this.#detachBoard()
    this.#board=next
    this.#attachBoard()
    this.#txWire()
  }
  #attachBoard() {
    const b=this.#board, node=this.capture?.node
    if (!b || !node || b.input.context!==this.ctx || this.#boardLink?.node===node) return
    b.input.connect(node,0,1)
    this.#boardLink={input:b.input,node}
  }
  #detachBoard() {
    const link=this.#boardLink
    this.#boardLink=null
    if (link) try { link.input.disconnect(link.node) } catch { /* graph already gone */ }
  }
  // Transmit tap (recorders, the replay buffer): what is actually sent, the
  // microphone while it transmits plus the board bus while it transmits,
  // summed. The gates follow frame()'s decisions. Built on first use, once
  // per context; never connected to the speakers, so unused it costs nothing.
  #tx = null
  get txTap() {
    if (this.#tx?.ctx!==this.ctx) {
      const ctx=this.ctx, tap=new GainNode(ctx), mic=new GainNode(ctx,{gain:0}), board=new GainNode(ctx,{gain:0})
      mic.connect(tap); board.connect(tap)
      this.#tx={ctx,tap,mic,board,micFrom:null,boardFrom:null,micOpen:false,boardOpen:false}
      this.#txWire()
    }
    return this.#tx.tap
  }
  #txWire() {
    const t=this.#tx
    if (!t || t.ctx!==this.ctx) return
    const micFrom=this.capture?.filter.output ?? null, boardFrom=this.#board?.input.context===this.ctx ? this.#board.input : null
    if (t.micFrom!==micFrom) {
      try { t.micFrom?.disconnect(t.mic) } catch { /* graph already gone */ }
      t.micFrom=micFrom; micFrom?.connect(t.mic)
    }
    if (t.boardFrom!==boardFrom) {
      try { t.boardFrom?.disconnect(t.board) } catch { /* graph already gone */ }
      t.boardFrom=boardFrom; boardFrom?.connect(t.board)
    }
  }
  #txGates(mic,board) {
    const t=this.#tx
    if (!t || t.ctx!==this.ctx) return
    for (const [key,open] of [['mic',mic],['board',board]]) {
      if (t[key+'Open']===open) continue
      t[key+'Open']=open
      t[key].gain.setTargetAtTime(open?1:0,t.ctx.currentTime,0.005)
    }
  }
  get filter() { return this.capture?.filter ?? null }
  // Capture graph on the current context, built again when the context is
  // replaced. check() throws when the capture is no longer wanted.
  async wire(check=()=>{}) {
    for (;;) {
      const ctx=this.ctx
      if (this.loaded!==ctx) {
        try { await ctx.audioWorklet.addModule('./capture.js') }
        catch (error) { if (ctx===this.ctx) throw error; continue }
        if (ctx!==this.ctx) continue
        this.loaded=ctx
      }
      check()
      if (!this.stream) throw new Stale()
      this.unwire()
      // Microphone -> noise filter (direct until its engine is ready) ->
      // 20 ms frames for voice activity and the Opus encoder.
      // Input 0: the microphone; input 1: the soundboard bus while one is set.
      const src=ctx.createMediaStreamSource(this.stream), node=new AudioWorkletNode(ctx,'frames',{numberOfInputs:2})
      const filter=new Filter(ctx,{onchange:()=>{ if(filter===this.capture?.filter) this.onchain() },onfail:()=>{ if(filter===this.capture?.filter) void this.reprocess() }})
      this.capture={src,node,filter}
      node.port.onmessage=({data})=>this.frame(data,node)
      // The filter's fixed input node carries the microphone input gain, so a
      // rebuilt graph (renew, new capture) starts at the chosen level.
      filter.input.gain.value=inputGain()
      src.connect(filter.input); filter.output.connect(node).connect(ctx.destination)
      void filter.set(prefs.get('noiseSuppression'))
      this.#attachBoard(); this.#txWire()
      this.changed()
      return
    }
  }
  unwire() {
    if (!this.capture) return
    this.#detachBoard()
    this.capture.src.disconnect(); this.capture.filter.close(); this.capture.node.disconnect(); this.capture.node.port.close(); this.capture=null
    this.send(false)
    this.#txGates(false,false); this.#txWire()
    this.changed()
  }
  // Transmit open/close edges of your microphone (voice activity or push to
  // talk, unmuted). The soundboard has its own gate in txTap.
  send(open) {
    if (open===this.sending) return
    this.sending=open
    for (const tap of this.taps) tap.sending(open)
  }
  // Microphone input gain changed in Voice settings: follow it smoothly on
  // the live capture graph (the next graph reads it in wire()).
  setInputGain() {
    const input=this.capture?.filter.input
    if (input) input.gain.setTargetAtTime(inputGain(),input.context.currentTime,0.02)
  }
  // Push-to-talk hold sources: 'app' (the in-app key) and 'global' (a global
  // hold key). Transmit stays open while either is held, so releasing one
  // never drops the other. Every press acts like the in-app key always did
  // (a repeat re-presses after a mute); the release (with its delay) comes
  // once the last source lets go.
  #holds = new Set()
  hold(source,down) {
    if (source!=='app' && source!=='global') return
    if (down) { this.#holds.add(source); this.pushToTalk(true); return }
    this.#holds.delete(source)
    if (!this.#holds.size) this.pushToTalk(false)
  }
  get holds() { return [...this.#holds] }
  // Push-to-talk key down/up. A release keeps the gate open for the release
  // delay so the end of a word is not cut; pressing again, mute, deafen and
  // disconnect (stop/close) cancel the tail at once.
  pushToTalk(down) {
    if (down) { this.pressed=true; this.pttUntil=0; return }
    if (this.pressed && !this.muted && !this.deaf && !this.closed) this.pttUntil=performance.now()+audioPro.get('pttReleaseMs')
    this.pressed=false
  }
  // Push to talk: held, or inside the release delay.
  get pttOpen() {
    if (this.pressed) return true
    if (this.pttUntil && performance.now()<this.pttUntil) return true
    this.pttUntil=0
    return false
  }
  // One 20 ms frame of the current capture graph: voice activity or push to
  // talk, then encode. The worklet posts the microphone frame alone, or
  // {mic, board} while the board bus carries audio. Voice activity reads the
  // microphone only. An open board frame is mixed here (same frame, no added
  // latency) and soft-limited with the noise filter's limit(); the
  // microphone counts only while it is itself open. Without an open board
  // the microphone frame is encoded exactly as it arrived.
  frame(data,node) {
    const encoder=this.encoder, tx=this.tx
    if (node!==this.capture?.node) return
    const mic=data instanceof Float32Array ? data : data?.mic, bus=data instanceof Float32Array ? null : data?.board
    if (!(mic instanceof Float32Array)) return
    // micLevel: this frame's RMS, also while muted (the mic-switch note shows
    // the new microphone's level before you unmute it). Read only by meters.
    const rms=this.micLevel=Math.sqrt(mic.reduce((total,x)=>total+x*x,0)/mic.length)
    if (this.muted || this.deaf || this.closed || !encoder) { tx.pre=null; this.#txGates(false,false); return this.send(false) }
    if (rms>Number($('threshold').value)/1000) tx.hang=14
    const vad=$('mode').value!=='ptt'
    const userOpen=!!(vad ? tx.hang>0 : this.pttOpen)
    if (tx.hang>0) tx.hang--
    const b=this.#board, boardOpen=bus instanceof Float32Array && bus.length===mic.length && b?.active===true && b?.allowed===true
    const open=userOpen || boardOpen
    this.send(userOpen)
    this.#txGates(userOpen,boardOpen)
    if (!open) {
      if (tx.talking) {
        if (tx.inFlight>0) tx.eosPending=true
        else window.stage.transmit(new Uint8Array())
      }
      tx.talking=false
      // Voice activity pre-roll: the last PRE_ROLL frames below the threshold,
      // sent first when the gate opens, so a soft first sound ("s" of "stop",
      // "N" of "Nova") is not cut off. Never with push to talk.
      if (vad) { (tx.pre??=[]).push(mic.slice()); if (tx.pre.length>PRE_ROLL) tx.pre.shift() } else tx.pre=null
      return
    }
    tx.eosPending=false
    if (encoder.encodeQueueSize>4) return
    if (!tx.talking && userOpen && vad && tx.pre?.length) for (const p of tx.pre) this.#encode(encoder,tx,p)
    tx.pre=null
    let pcm=mic
    if (boardOpen) {
      pcm=new Float32Array(mic.length)
      for (let i=0;i<mic.length;i++) pcm[i]=limit((userOpen?mic[i]:0)+bus[i])
    }
    this.#encode(encoder,tx,pcm)
  }
  #encode(encoder,tx,pcm) {
    const frame=new AudioData({format:'f32',sampleRate:48000,numberOfFrames:pcm.length,numberOfChannels:1,timestamp:tx.time,data:pcm})
    tx.time+=20000
    encoder.encode(frame); tx.inFlight++; frame.close(); tx.talking=true
  }
  get live() { return this.stream?.getAudioTracks()[0]?.readyState==='live' }
  stop() {
    this.muted=true
    this.pressed=false; this.pttUntil=0
    this.stream?.getTracks().forEach(t=>t.stop())
    if (this.stream) input.capturing=false
    this.stream=null
    this.unwire()
    if (this.encoder?.state==='configured') this.encoder.close()
    this.encoder=null
  }
  #priority=new Map()
  #quietBy=0
  #releaseTimer
  // Observe the existing talking edge, not the microphone or encoder. This
  // also respects listen-only rooms where our mic never lights the ring.
  #selfUntil=0
  #rosterObserver=new MutationObserver(records=>{
    if(records.some(r=>r.type==='childList')) this.#paintPriority()
    if(this.#priority.has(this.#self)) this.#selfTalking()
  })
  #selfTalking(){
    const on=$('me').classList.contains('talking') && !this.deaf && !this.muted
    if(on===(this.#selfUntil===Infinity)) return
    // The ring already holds for 260 ms after the final frame (app.js).
    this.#selfUntil=on?Infinity:performance.now()+140
    this.#priorityChanged()
  }
  // Decorate the rebuilt rows too (switching chat can replace the whole stage).
  #paintPriority(){
    for(const id of this.#priority.keys()){
      for(const row of [$('participant'+id),$('member'+id),$('tile'+id)]) row?.querySelector('.avatar')?.classList.add('is-prio')
    }
    for(const tile of $('stage').children){
      const id=Number(tile.id.slice(4)), prio=this.#priority.has(id)
      tile.classList.toggle('is-prio',prio)
      const lower=this.#quietBy && id!==this.#self && !prio && this.volumes.get(id)!==0
      const sub=prio?'Priority speaker · speaking':lower?`Speaking · ${this.#quietBy} dB quieter for you`:''
      if(tile.dataset.prioritySub!==sub){
        if(sub) tile.dataset.prioritySub=sub; else delete tile.dataset.prioritySub
      }
    }
  }
  #self
  priorityRoster(s){
    const next=new Map(s.people.filter(p=>p.isPrioritySpeaker).map(p=>[p.id,p.name]))
    if(next.size===this.#priority.size && [...next].every(([id,name])=>this.#priority.get(id)===name)) return
    for(const id of this.#priority.keys()) if(!next.has(id)){
      for(const row of [$('participant'+id),$('member'+id),$('tile'+id)]) row?.querySelector('.avatar')?.classList.remove('is-prio')
    }
    this.#self=s.self
    this.#priority=next
    this.#rosterObserver.disconnect()
    if(next.size){
      this.#rosterObserver.observe($('stage'),{childList:true})
      this.#rosterObserver.observe($('channels'),{childList:true})
    }
    if(next.has(s.self)){
      this.#rosterObserver.observe($('me'),{attributes:true,attributeFilter:['class']})
      this.#selfTalking()
    }else this.#selfUntil=0
    this.#priorityChanged()
    this.#paintPriority()
  }
  // Use the timestamp of the last accepted packet. One timer for all talkers;
  // no new audio node, no frame queue, no writes to the user's chosen gains.
  #priorityChanged=()=>{
    clearTimeout(this.#releaseTimer)
    const now=performance.now(), names=[]
    let wait=Infinity
    if(!this.deaf && !this.closed && this.routed) for(const [id,name] of this.#priority){
      const left=(id===this.#self?this.#selfUntil:this.peers.get(id)?.last+400)-now
      if(left>0 && this.volumes.get(id)!==0){ names.push(name); wait=Math.min(wait,left) }
    }
    if(wait<Infinity) this.#releaseTimer=setTimeout(this.#priorityChanged,Math.ceil(wait))
    const amount=names.length?priorityLevel():0
    if(!amount && !this.#quietBy) return
    this.#quietBy=amount
    for(const [id,p] of this.peers) this.#ramp(id,p)
    showPriority(names,amount)
    this.#paintPriority()
  }
  #gain(id){
    const base=this.volumes.get(id) ?? 1
    return this.#quietBy && !this.#priority.has(id)?base * 10**(-this.#quietBy/20):base
  }
  #ramp(id,p){
    // Three time constants ≈ 45 ms, as for a user volume change.
    p.gain.gain.setTargetAtTime(this.#gain(id),p.gain.context.currentTime,0.015)
  }
  // Member gain 0..2 (0 = muted locally). Ramped briefly so a slider drag or
  // a local mute never clicks.
  setGain(id,gain) {
    gain=clampGain(gain)
    this.volumes.set(id,gain)
    const p=this.peers.get(id)
    if (p) this.#ramp(id,p)
    if(this.#priority.has(id)) this.#priorityChanged()
    else if(this.#quietBy) this.#paintPriority()
  }
  setVolume(id,volume) { this.setGain(id,volume) }
  // Stop a member's playback but keep their gain (deafen, decoder error).
  release(id) {
    const p=this.peers.get(id)
    if (!p) return
    clearTimeout(p.holdTimer); p.hold.clear()
    p.gain.disconnect()
    if (p.decoder.state!=='closed') p.decoder.close()
    this.peers.delete(id)
    if(this.#priority.has(id)) this.#priorityChanged()
  }
  releaseAll() {
    this.#selfUntil=0
    for (const id of [...this.peers.keys()]) this.release(id)
    this.#priorityChanged()
  }
  // The member left or was replaced: never carry their gain to a reused ID.
  forget(id) {
    this.release(id)
    for (const tap of this.taps) tap.forget?.(id)
    this.volumes.delete(id)
    this.heard.delete(id)
    this.cushion.delete(id)
    if (this.heardFrom===id) this.heardFrom=null
  }
  // A speaker whose voice may wait (an AI agent's reply): its jitter cushion
  // never goes below `seconds` (still up to CUSHION_MAX + its own growth).
  cushionFloor(id,seconds) {
    const s=Math.min(CUSHION_MAX,Math.max(CUSHION,+seconds||0))
    let c=this.cushion.get(id)
    if (!c) this.cushion.set(id,c={target:s,dryAt:0,floor:s})
    else if (c.floor!==s) { c.floor=s; c.target=Math.max(c.target,s) }
  }
  // Packets are played in sequence order, not arrival order: UDP (and the
  // server) can swap two packets sent close together. One that comes early
  // waits up to REORDER_MS (inside the jitter cushion) for the one before
  // it; a packet that never comes leaves a 20 ms hole per lost frame (up to
  // 3, faded back in) so the voice keeps its timing.
  receive({clientID:id,data,seq}) {
    // End of speech: the next packet starts a new stretch, not a gap (in order).
    if (!data.length) { const p=this.peers.get(id); if (p) this.#order(p,id,seq,data); return }
    if (this.deaf || this.closed) return
    this.activity(id)
    if (!this.routed) return
    output.playing()
    if (!this.peers.has(id)) this.#peer(id)
    this.#order(this.peers.get(id),id,seq,data)
  }
  #order(p,id,seq,data) {
    const now=performance.now(), previous=p.last
    // A new stretch (nothing for 500 ms): whatever still waits goes first.
    if (p.expect===undefined || now-p.last>500) { this.#drain(p,id,true); p.expect=seq; p.open=false }
    p.last=now
    // A priority speaker starting again (≥ 400 ms quiet) ducks the others now;
    // while they keep talking the release timer reads p.last.
    if (data.length && this.#priority.has(id) && !(now-previous<400)) this.#priorityChanged()
    const d=(seq-p.expect)&65535
    if (d>32767) return data.length ? this.#count(id,'late') : undefined
    // A far jump is a restarted sender, not loss: start over from it.
    if (d>25) { this.#drain(p,id,true); p.expect=seq; p.open=false; return this.#order(p,id,seq,data) }
    if (d>0) {
      p.hold.set(seq,data)
      p.holdTimer||=setTimeout(()=>{ p.holdTimer=0; if (this.peers.get(id)===p) this.#drain(p,id,false) },REORDER_MS)
      return
    }
    this.#play(p,id,data)
    p.expect=(seq+1)&65535
    this.#drain(p,id,false,true)
  }
  // Plays what is next in order. all: also skip every hole (new stretch);
  // ready: only what is consecutive now (no skipping, keep waiting).
  #drain(p,id,all,ready=false) {
    for (;;) {
      while (p.hold.has(p.expect)) { const data=p.hold.get(p.expect); p.hold.delete(p.expect); this.#play(p,id,data); p.expect=(p.expect+1)&65535 }
      if (!p.hold.size || ready) break
      // The wait is over: count what never came and conceal it.
      let next=null, gap=Infinity
      for (const s of p.hold.keys()) { const g=(s-p.expect)&65535; if (g<gap) { gap=g; next=s } }
      if (p.open && !all) { this.#count(id,'missing',gap); p.holes.set(p.queued,Math.min(3,gap)) }
      p.expect=next
    }
    if (p.hold.size && !p.holdTimer) p.holdTimer=setTimeout(()=>{ p.holdTimer=0; if (this.peers.get(id)===p) this.#drain(p,id,false) },REORDER_MS)
    if (!p.hold.size && p.holdTimer) { clearTimeout(p.holdTimer); p.holdTimer=0 }
  }
  #play(p,id,data) {
    if (!data.length) { p.open=false; return }
    if (!p.open) p.fresh=true
    p.open=true
    if (p.decoder.state!=='configured') return
    p.queued++
    p.decoder.decode(new EncodedAudioChunk({type:'key',timestamp:(p.ts+=20000),data}))
  }
  #peer(id) {
    const ctx=this.ctx
    {
      const gain=ctx.createGain()
      gain.gain.value=this.#gain(id)
      gain.connect(this.sum)
      // queued/played: decodes asked/returned; holes: played index -> lost frames before it.
      const p={next:0,gain,hold:new Map(),holdTimer:0,holes:new Map(),queued:0,played:0,ts:0}
      p.decoder=new AudioDecoder({output:frame=>{
        try {
          const hole=p.holes.get(p.played)
          if (hole) p.holes.delete(p.played)
          p.played++
          if (this.closed || this.deaf || !this.routed || this.peers.get(id)!==p) return
          const buf=ctx.createBuffer(frame.numberOfChannels,frame.numberOfFrames,frame.sampleRate)
          // Opus predictor state can be wrong after a lost packet or a sender
          // restart (seen >6x full scale). The mix limiter alone would let a
          // quiet member blast through their volume setting. Use the already
          // decoded packet to find a linked ramp that reaches every overload
          // in time. Carry the release across packets, with no extra buffering.
          const previous=p.scale??1, release=1/192 // 4 ms at 48 kHz
          let start=previous, target=1, attack=0, last=-1
          for (let i=0;i<buf.numberOfChannels;i++) {
            const d=buf.getChannelData(i)
            frame.copyTo(d,{planeIndex:i,format:'f32-planar'})
            for (let k=0;k<d.length;k++) {
              if (!Number.isFinite(d[k])) d[k]=0
              const v=Math.abs(d[k])
              if (v<=1) continue
              const bound=1/v
              target=Math.min(target,bound)
              if (k===0) start=Math.min(start,bound)
              else attack=Math.max(attack,(previous-bound)/k)
              last=Math.max(last,k)
            }
          }
          if (target<1 || start<1) {
            for (let i=0;i<buf.numberOfChannels;i++) {
              const d=buf.getChannelData(i)
              let scale=start
              for (let k=0;k<d.length;k++) {
                if (k>last) scale=Math.min(1,scale+release)
                else if (start<=target) scale=Math.min(target,scale+release)
                else scale=Math.max(target,start-attack*k)
                d[k]*=scale
              }
              p.scale=scale
            }
          }
          const now=ctx.currentTime
          // A lost frame keeps its time: silence, then this frame fades in.
          if (hole && p.next>now) { p.next+=hole*0.02; p.settle=SETTLE; for (let i=0;i<buf.numberOfChannels;i++) { const d=buf.getChannelData(i); for (let k=0;k<192 && k<d.length;k++) d[k]*=k/192 } }
          // The decoder overshoots for a few frames after a gap in its input
          // (up to +2 dB, enough to clip a loud voice): ease them in from -3 dB.
          if (p.settle>0) { const n=buf.length, done=SETTLE-p.settle; for (let i=0;i<buf.numberOfChannels;i++) { const d=buf.getChannelData(i); for (let k=0;k<n;k++) d[k]*=0.7+0.3*(done+k)/SETTLE } p.settle=Math.max(0,p.settle-n) }
          // Adaptive jitter cushion per speaker: a talk spurt starts `target`
          // ahead of the clock; running dry mid-speech (late packets: Wi-Fi,
          // a coarse sender timer, an AI voice's bursty provider) widens it by
          // 30 ms up to 200 ms; a calm minute narrows it back toward 60 ms.
          let c=this.cushion.get(id)
          if (!c) this.cushion.set(id,c={target:CUSHION,dryAt:0})
          if (p.next-now>Math.max(0.22,c.target+0.16)) return this.#count(id,'skipped')
          const src=ctx.createBufferSource()
          src.buffer=buf; src.connect(gain)
          if (p.next<now+0.003) {
            // Ran dry mid-speech: the decoder resumes after a gap too, so ease in like after a loss.
            if (!p.fresh) { this.#count(id,'dry'); c.target=Math.min(CUSHION_MAX,c.target+0.03); c.dryAt=now; p.settle=SETTLE; for (let i=0;i<buf.numberOfChannels;i++) { const d=buf.getChannelData(i); for (let k=0;k<d.length;k++) d[k]*=0.7+0.3*k/SETTLE } p.settle=Math.max(0,SETTLE-buf.length) }
            else if (c.target>(c.floor??CUSHION) && now-c.dryAt>60) c.target=Math.max(c.floor??CUSHION,c.target-0.02)
            p.next=now+c.target
            // Fade in over 4 ms: a stream restarting mid-word never clicks.
            for (let i=0;i<buf.numberOfChannels;i++) { const d=buf.getChannelData(i); for (let k=0;k<192 && k<d.length;k++) d[k]*=k/192 }
          }
          p.fresh=false
          src.start(p.next); p.next+=buf.duration
          this.#tally(id).at=this.heardAt=performance.now(); this.heardFrom=id
        } finally { frame.close() }
      },error:()=>{ if (this.peers.get(id)===p) this.release(id) }})
      p.decoder.configure({codec:'opus',numberOfChannels:2,sampleRate:48000})
      this.peers.set(id,p)
      for (const tap of this.taps) tap.peer?.(id,gain)
    }
  }
  close() {
    this.closed=true; this.routed=false; this.unroute(); this.stop(); input.watchers--
    levels.removeEventListener('change',this.#priorityChanged)
    this.#rosterObserver.disconnect()
    this.releaseAll(); this.volumes.clear()
    this.ctx.close()
  }
}
