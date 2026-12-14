import {output} from './output.js'
import {Filter,constraints,sameProcessing} from './noise-filter.js'
import {prefs,audioPro} from './prefs.js'
import {chimes} from './chimes.js'
const $ = id => document.getElementById(id)
// Voice settings microphone input gain as a linear factor (0..2).
const inputGain=()=>audioPro.get('inputGain')/100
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
  if(polling || micLost || !mic.id || !input.watchers || (!input.capturing && tick%5)) return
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
  // Called after the context, the capture graph or its processing changed
  // (Voice settings status, microphone test).
  onchain = () => {}
  // Passive taps (local recording): told when the context, the peer mix or
  // the microphone tap changed, and on each transmit open/close edge.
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
    this.unroute=output.subscribe(id=>this.route(id))
  }
  // A new context on no device: nothing plays until the chosen speakers are
  // applied.
  open() {
    const ctx=this.ctx=new AudioContext({sampleRate:48000,latencyHint:'interactive',sinkId:{type:'none'}})
    this.sink=null
    // Every member's gain feeds one unity mix bus, which plays as before; a
    // recording only listens to this bus.
    this.mix=ctx.createGain()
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
    this.hold=false
    const choice=input.chosen
    // Echo cancellation, gain control and WebRTC noise suppression as set in
    // Voice settings; the AI modes run in the capture graph (wire).
    const audio=constraints(), applied={...audio}
    if (choice.id) audio.deviceId={exact:choice.id}
    let stream
    try { stream=await navigator.mediaDevices.getUserMedia({audio}) }
    catch (error) {
      // Gone or access refused: require a new explicit choice.
      if (!this.closed && !this.hold && choice===input.chosen && (['NotAllowedError','SecurityError'].includes(error?.name) || choice.id && ['NotFoundError','OverconstrainedError'].includes(error?.name))) input.fail()
      throw error
    }
    const track=stream.getAudioTracks()[0]
    const foreign=track?.readyState!=='live' || !!choice.id && track.getSettings().deviceId!==choice.id
    if (this.closed || this.hold || choice!==input.chosen || !input.ready || foreign) {
      stream.getTracks().forEach(t=>t.stop())
      if (foreign && !this.closed && choice===input.chosen) input.fail()
      throw new Stale()
    }
    this.stream=stream; this.applied=applied; input.capturing=true
    try {
      this.tx={hang:0,talking:false,time:0}
      await this.wire(()=>{ if (this.closed || this.hold || choice!==input.chosen || !input.ready || !this.live) throw new Stale() })
      const encoder=this.encoder=new AudioEncoder({output:chunk=>{
        if (this.muted || encoder!==this.encoder || this.deaf) return
        const data=new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        window.stage.transmit(data)
        this.activity('self')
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
      const src=ctx.createMediaStreamSource(this.stream), node=new AudioWorkletNode(ctx,'frames')
      const filter=new Filter(ctx,{onchange:()=>{ if(filter===this.capture?.filter) this.onchain() },onfail:()=>{ if(filter===this.capture?.filter) void this.reprocess() }})
      this.capture={src,node,filter}
      node.port.onmessage=({data})=>this.frame(data,node)
      // The filter's fixed input node carries the microphone input gain, so a
      // rebuilt graph (renew, new capture) starts at the chosen level.
      filter.input.gain.value=inputGain()
      src.connect(filter.input); filter.output.connect(node).connect(ctx.destination)
      void filter.set(prefs.get('noiseSuppression'))
      this.changed()
      return
    }
  }
  unwire() {
    if (!this.capture) return
    this.capture.src.disconnect(); this.capture.filter.close(); this.capture.node.disconnect(); this.capture.node.port.close(); this.capture=null
    this.send(false)
    this.changed()
  }
  // Transmit open/close edges (voice activity or push to talk, unmuted).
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
  // talk, then encode.
  frame(data,node) {
    const encoder=this.encoder, tx=this.tx
    if (node!==this.capture?.node) return
    if (this.muted || this.deaf || this.closed || !encoder) return this.send(false)
    const rms=Math.sqrt(data.reduce((total,x)=>total+x*x,0)/data.length)
    if (rms>Number($('threshold').value)/1000) tx.hang=14
    const open=$('mode').value==='ptt' ? this.pttOpen : tx.hang>0
    if (tx.hang>0) tx.hang--
    this.send(!!open)
    if (!open) { if(tx.talking) window.stage.transmit(new Uint8Array()); tx.talking=false; return }
    if (encoder.encodeQueueSize>4) return
    const frame=new AudioData({format:'f32',sampleRate:48000,numberOfFrames:data.length,numberOfChannels:1,timestamp:tx.time,data})
    tx.time+=20000
    encoder.encode(frame); frame.close(); tx.talking=true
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
  // Member gain 0..2 (0 = muted locally). Ramped briefly so a slider drag or
  // a local mute never clicks.
  setGain(id,gain) {
    gain=clampGain(gain)
    this.volumes.set(id,gain)
    const p=this.peers.get(id)
    if (p) p.gain.gain.setTargetAtTime(gain,p.gain.context.currentTime,0.015)
  }
  setVolume(id,volume) { this.setGain(id,volume) }
  // Stop a member's playback but keep their gain (deafen, decoder error).
  release(id) {
    const p=this.peers.get(id)
    if (!p) return
    p.gain.disconnect()
    if (p.decoder.state!=='closed') p.decoder.close()
    this.peers.delete(id)
  }
  releaseAll() { for (const id of [...this.peers.keys()]) this.release(id) }
  // The member left or was replaced: never carry their gain to a reused ID.
  forget(id) {
    this.release(id)
    this.volumes.delete(id)
  }
  receive({clientID:id,data,seq}) {
    if (!data.length || this.deaf || this.closed) return
    this.activity(id)
    if (!this.routed) return
    output.playing()
    const ctx=this.ctx
    if (!this.peers.has(id)) {
      const gain=ctx.createGain()
      gain.gain.value=this.volumes.get(id)??1
      gain.connect(this.mix)
      const p={next:0,gain}
      p.decoder=new AudioDecoder({output:frame=>{
        try {
          if (this.closed || this.deaf || !this.routed || this.peers.get(id)!==p) return
          const buf=ctx.createBuffer(frame.numberOfChannels,frame.numberOfFrames,frame.sampleRate)
          for (let i=0;i<buf.numberOfChannels;i++) frame.copyTo(buf.getChannelData(i),{planeIndex:i,format:'f32-planar'})
          if (p.next-ctx.currentTime>0.22) return
          const src=ctx.createBufferSource()
          src.buffer=buf; src.connect(gain)
          if (p.next<ctx.currentTime) p.next=ctx.currentTime+0.055
          src.start(p.next); p.next+=buf.duration
        } finally { frame.close() }
      },error:()=>{ if (this.peers.get(id)===p) this.release(id) }})
      p.decoder.configure({codec:'opus',numberOfChannels:2,sampleRate:48000})
      this.peers.set(id,p)
    }
    const p=this.peers.get(id)
    if (p.seq!==undefined && performance.now()-p.last<500 && ((seq-p.seq-1)&65535)>32767) return
    p.seq=seq; p.last=performance.now()
    p.decoder.decode(new EncodedAudioChunk({type:'key',timestamp:Math.round(p.last*1000),data}))
  }
  close() {
    this.closed=true; this.routed=false; this.unroute(); this.stop(); input.watchers--
    this.releaseAll(); this.volumes.clear()
    this.ctx.close()
  }
}
