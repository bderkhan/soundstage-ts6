// Clip editor preview: one monitor canvas and an AudioContext clock (the
// master clock). The same player shows the Source (one segment: the whole
// recording) and the Program (the rundown, row after row). While playing the
// program it decodes the current row and has the next row's first frame
// decoded already, so the cut between rows has no gap; audio is scheduled
// about a second ahead on the audio clock. Only one of Source and Program
// plays at a time, which caps the decoders at about three.
// Decoding happens in WebCodecs (GPU where the platform offers it); H.265 on a
// PC without an H.265 decoder goes through the vendored @hevcjs WASM decoder,
// which runs in its own worker.
import {ALL_FORMATS,AudioBufferSink,CanvasSink,Input} from '../vendor/mediabunny/mediabunny.min.mjs'
import {pageSource} from './media.js'
import {output} from '../output.js'

const VENDOR=new URL('../vendor/',import.meta.url)
globalThis[Symbol.for('mediabunny:workerUrl')]??=new URL('mediabunny/mediabunny.worker.js',VENDOR).href
let hevcjs=null
async function decodable(track){
  if(!track) return false
  if(await track.canDecode()) return true
  if(track.codec!=='hevc') return false
  hevcjs??=import('../vendor/hevcjs/index.js').then(m=>m.registerHevcDecoder({workerUrl:new URL('hevcjs/decode-worker.js',VENDOR).href}))
  await hevcjs
  return track.canDecode()
}

// Decoders for this page, one Input per open recording.
export function createMediaSet(api){
  const open=new Map()
  return {
    async get(handle,size){
      let m=open.get(handle)
      if(m) return m
      m=(async()=>{
        const input=new Input({formats:ALL_FORMATS,source:pageSource(api,handle,size)})
        const video=await input.getPrimaryVideoTrack(), audio=await input.getPrimaryAudioTrack()
        const videoOk=await decodable(video), audioOk=!!audio && await audio.canDecode()
        return {handle,input,video,audio,videoOk,audioOk,
          still:videoOk ? new CanvasSink(video,{poolSize:1}) : null,
          thumb:videoOk ? new CanvasSink(video,{width:160,height:90,fit:'cover',poolSize:1}) : null,
          sound:audioOk ? new AudioBufferSink(audio) : null}
      })()
      open.set(handle,m)
      try { return await m } catch(err) { open.delete(handle); throw err }
    },
    async close(handle){ const m=open.get(handle); open.delete(handle); try { (await m)?.input.dispose?.() } catch { /* never opened */ } },
    async closeAll(){ for(const h of [...open.keys()]) await this.close(h) },
  }
}

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const nextFrame=()=>new Promise(r=>document.hidden ? setTimeout(r,8) : requestAnimationFrame(()=>r()))

// segments: [{media, in, out, start, mute, gain}] (start = program time of `in`).
export function createPlayer({canvas,onTime,onSegment,onEnd,onError}){
  const g2d=canvas.getContext('2d',{alpha:false})
  let ac=null, segs=[], total=0, token=null, playing=false, t=0, clock=null, nodes=new Set(), bus=null
  let stillBusy=false, stillWant=null
  function audio(){
    if(ac) return ac
    ac=new AudioContext({latencyHint:'playback',sampleRate:48000})
    const id=output.ready ? output.chosen.id : ''
    if(id && ac.setSinkId) ac.setSinkId(id).catch(()=>{})
    return ac
  }
  function draw(src,w,h){
    if(canvas.width!==w || canvas.height!==h){ canvas.width=w; canvas.height=h }
    g2d.drawImage(src,0,0,w,h)
  }
  function blank(){ g2d.fillStyle='black'; g2d.fillRect(0,0,canvas.width,canvas.height) }
  const indexAt=at=>{ for(let i=0;i<segs.length;i++) if(at<segs[i].start+(segs[i].out-segs[i].in)-1e-6) return i; return segs.length-1 }

  async function still(at){
    stillWant=at
    if(stillBusy) return
    stillBusy=true
    try {
      while(stillWant!==null){
        const want=stillWant; stillWant=null
        if(!segs.length) { blank(); continue }
        const i=indexAt(want), s=segs[i], src=s.in+Math.max(0,want-s.start)
        if(!s.media.videoOk){ blank(); continue }
        const wc=await s.media.still.getCanvas(Math.min(src,s.out-0.0005))
        if(stillWant===null && !playing && wc) draw(wc.canvas,wc.canvas.width,wc.canvas.height)
        onSegment?.(i)
      }
    } catch(err) { onError?.(err) } finally { stillBusy=false }
  }
  function stopNodes(){ for(const n of nodes){ try { n.stop() } catch { /* not started */ } n.disconnect() } nodes.clear(); bus?.disconnect(); bus=null }

  async function audioLoop(tk,from,c0){
    const ctx=ac
    for(let i=indexAt(from);i<segs.length;i++){
      const s=segs[i]
      if(s.mute || !s.media.audioOk) continue
      const sIn=s.in+Math.max(0,from-s.start)
      if(sIn>=s.out) continue
      const gain=ctx.createGain(); gain.gain.value=s.gain; gain.connect(bus)
      for await (const {buffer,timestamp} of s.media.sound.buffers(sIn,s.out)){
        if(tk!==token) return
        let offset=0, bt=timestamp
        if(bt<sIn){ offset=sIn-bt; bt=sIn }
        let dur=Math.min(buffer.duration-offset,s.out-bt)
        if(dur<=0) continue
        let when=c0+(s.start+(bt-s.in)-from)
        if(when<ctx.currentTime){ const late=ctx.currentTime-when; offset+=late; dur-=late; when=ctx.currentTime; if(dur<=0) continue }
        const node=ctx.createBufferSource()
        node.buffer=buffer; node.connect(gain); node.start(when,offset,dur)
        nodes.add(node); node.onended=()=>{ nodes.delete(node); node.disconnect() }
        while(when-ctx.currentTime>1){ await sleep(100); if(tk!==token) return }
      }
    }
  }
  const sinkFor=s=>new CanvasSink(s.media.video,{poolSize:2})
  async function videoLoop(tk,from){
    let next=null
    for(let i=indexAt(from);i<segs.length;i++){
      const s=segs[i], end=s.start+(s.out-s.in)
      const sIn=s.in+Math.max(0,from-s.start)
      if(!s.media.videoOk){
        blank(); onSegment?.(i)
        while(clock()<end){ await nextFrame(); if(tk!==token) return }
        continue
      }
      let it, first
      if(next?.i===i && sIn===s.in){ ({it,first}=next) } else { it=sinkFor(s).canvases(sIn,s.out); first=it.next() }
      next?.i===i || next?.it.return?.()
      next=null
      // The next row's first frame decodes now, before this row ends.
      const n=segs[i+1]
      if(n?.media.videoOk){ const it2=sinkFor(n).canvases(n.in,n.out); next={i:i+1,it:it2,first:it2.next()} }
      let shown=false
      try {
        for(let r=await first;!r.done;r=await it.next()){
          if(tk!==token) return
          const wc=r.value, pt=s.start+Math.max(wc.timestamp,sIn)-s.in
          if(pt>=end-1e-6) break
          while(clock()<pt-0.004){ await nextFrame(); if(tk!==token) return }
          // Late by more than a frame: skip it (never on a row's first frame).
          if(shown && clock()>pt+Math.max(wc.duration,0.017)) continue
          draw(wc.canvas,wc.canvas.width,wc.canvas.height)
          if(!shown){ shown=true; onSegment?.(i) }
        }
      } finally { await it.return?.() }
      while(clock()<end-0.002){ await nextFrame(); if(tk!==token) return }
    }
  }
  async function play(from){
    if(!segs.length) return
    stop()
    const tk=token={}
    const ctx=audio()
    if(ctx.state!=='running') await ctx.resume()
    if(tk!==token) return
    bus=ctx.createGain(); bus.connect(ctx.destination)
    from=Math.min(Math.max(from,0),Math.max(0,total-0.001))
    const c0=ctx.currentTime+0.12
    clock=()=>from+(ctx.currentTime-c0)
    playing=true
    const fail=err=>{ if(tk===token){ stop(); onError?.(err) } }
    audioLoop(tk,from,c0).catch(fail)
    videoLoop(tk,from).catch(fail)
    ;(async()=>{
      while(tk===token){
        t=Math.max(from,Math.min(clock(),total))
        onTime?.(t)
        if(clock()>=total){ stop(); t=total; onTime?.(t); onEnd?.(); return }
        await nextFrame()
      }
    })()
  }
  function stop(){
    token=null
    if(playing && clock) t=Math.max(0,Math.min(clock(),total))
    playing=false
    stopNodes()
  }
  return {
    load(list){ stop(); segs=list; total=list.reduce((a,s)=>a+(s.out-s.in),0) },
    get total(){ return total },
    get time(){ return playing && clock ? Math.max(0,Math.min(clock(),total)) : t },
    get playing(){ return playing },
    show(at){ stop(); t=Math.min(Math.max(at,0),total); void still(t) },
    play(at=t){ return play(at) },
    pause(){ stop(); void still(t); return t },
    blank,
    destroy(){ stop(); ac?.close().catch(()=>{}); ac=null },
  }
}
