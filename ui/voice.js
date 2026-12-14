import {output} from './output.js'
const $ = id => document.getElementById(id)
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
  peers = new Map()
  // Per-session member gains (0 = muted). Kept across deafen, decoder
  // restarts and context replacement; cleared only when the member departs or
  // is replaced.
  volumes = new Map()
  routed = false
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
    ctx.resume().catch(()=>{ if(ctx===this.ctx) this.warn('Could not open audio device.') })
    ctx.onerror=()=>{ if(!this.closed && this.routed && ctx===this.ctx) output.fail() }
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
    const audio={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}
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
    this.stream=stream; input.capturing=true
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
  }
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
      const src=ctx.createMediaStreamSource(this.stream), node=new AudioWorkletNode(ctx,'frames')
      this.capture={src,node}
      node.port.onmessage=({data})=>this.frame(data,node)
      src.connect(node).connect(ctx.destination)
      return
    }
  }
  unwire() {
    if (!this.capture) return
    this.capture.src.disconnect(); this.capture.node.disconnect(); this.capture.node.port.close(); this.capture=null
  }
  // One 20 ms frame of the current capture graph: voice activity or push to
  // talk, then encode.
  frame(data,node) {
    const encoder=this.encoder, tx=this.tx
    if (this.muted || this.deaf || this.closed || !encoder || node!==this.capture?.node) return
    const rms=Math.sqrt(data.reduce((total,x)=>total+x*x,0)/data.length)
    if (rms>Number($('threshold').value)/1000) tx.hang=14
    const open=$('mode').value==='ptt' ? this.pressed : tx.hang>0
    if (tx.hang>0) tx.hang--
    if (!open) { if(tx.talking) window.stage.transmit(new Uint8Array()); tx.talking=false; return }
    if (encoder.encodeQueueSize>4) return
    const frame=new AudioData({format:'f32',sampleRate:48000,numberOfFrames:data.length,numberOfChannels:1,timestamp:tx.time,data})
    tx.time+=20000
    encoder.encode(frame); frame.close(); tx.talking=true
  }
  get live() { return this.stream?.getAudioTracks()[0]?.readyState==='live' }
  stop() {
    this.muted=true
    this.pressed=false
    this.stream?.getTracks().forEach(t=>t.stop())
    if (this.stream) input.capturing=false
    this.stream=null
    this.unwire()
    if (this.encoder?.state==='configured') this.encoder.close()
    this.encoder=null
  }
  setVolume(id,volume) {
    this.volumes.set(id,volume)
    const p=this.peers.get(id)
    if (p) p.gain.gain.value=volume
  }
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
      gain.connect(ctx.destination)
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
