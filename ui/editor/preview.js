// Clip editor preview: one viewer canvas and an AudioContext clock (the
// master clock). The player shows a list of segments back to back: a whole
// recording (the media browser's unedited clip) or the movie (the timeline's
// clips). While playing it decodes the current clip and has the next plain
// clip's first frame decoded already, so the cut has no gap; audio is
// scheduled about a second ahead on the audio clock.
// Project v3 retiming uses the same time map as the export (retime.js):
//   - slow / fast: frames are shown at their mapped time (held when slow,
//     skipped when late when fast); sound keeps its pitch through the
//     vendored signalsmith-stretch AudioWorklet (stretch.js, loaded from the
//     vendored file, no blob:) or is resampled when Preserve pitch is off;
//   - reverse: short windows decode forward (downscaled) and show backwards,
//     the next window decoding while the current one plays; sound reversed
//     in windows;
//   - freeze: one frame held, silent.
// Detached sound (the connected audio lane) plays as extra voices.
// Decoding happens in WebCodecs (GPU where the platform offers it); H.265 on a
// PC without an H.265 decoder goes through the vendored @hevcjs WASM decoder,
// which runs in its own worker.
import {ALL_FORMATS,AudioBufferSink,CanvasSink,Input} from '../vendor/mediabunny/mediabunny.min.mjs'
import {pageSource} from './media.js'
import {output} from '../output.js'
import {clipLength,gainAt,isRetimed,pieces,sourceAt} from './retime.js'
import {stretchNode} from './stretch.js'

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
          // Reverse windows keep their pictures (no pool), small to bound memory.
          rev:videoOk ? new CanvasSink(video,{width:Math.min(960,video.displayWidth||960),height:Math.round(Math.min(960,video.displayWidth||960)*(video.displayHeight||540)/(video.displayWidth||960)),fit:'fill',poolSize:0}) : null,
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
const REVERSE_FRAMES=24, REVERSE_AUDIO=3
// Clip fields with defaults (Editor B segments carry only mute/gain).
const spec=s=>({speed:1,reverse:false,preservePitch:true,fadeIn:0,fadeOut:0,mute:false,audioDetached:false,freeze:null,...s,volume:s.volume ?? s.gain ?? 1})

// segments: [{media, in, out, start, fps, speed, reverse, preservePitch, volume,
//   fadeIn, fadeOut, mute, audioDetached, freeze}] (start = timeline time of
//   the clip's first instant); lane: [{media, in, out, start, speed, reverse,
//   preservePitch, volume, fadeIn, fadeOut, mute}] detached sound.
export function createPlayer({canvas,onTime,onSegment,onEnd,onError}){
  const g2d=canvas.getContext('2d',{alpha:false})
  let ac=null, segs=[], lane=[], total=0, token=null, playing=false, t=0, clock=null, nodes=new Set(), bus=null
  let stillBusy=false, stillWant=null, vol=1   // vol: preview loudness only, never saved into the movie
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
  const lenOf=s=>clipLength(s)
  const endOf=s=>s.start+lenOf(s)
  const indexAt=at=>{ for(let i=0;i<segs.length;i++) if(at<endOf(segs[i])-1e-6) return i; return segs.length-1 }

  async function still(at){
    stillWant=at
    if(stillBusy) return
    stillBusy=true
    try {
      while(stillWant!==null){
        const want=stillWant; stillWant=null
        if(!segs.length) { blank(); continue }
        const i=indexAt(want), s=segs[i]
        if(!s.media.videoOk){ blank(); continue }
        const {t:src}=sourceAt(s,Math.max(0,want-s.start))
        const wc=await s.media.still.getCanvas(Math.min(src,Math.max(s.in,s.out-0.0005)))
        if(stillWant===null && !playing && wc) draw(wc.canvas,wc.canvas.width,wc.canvas.height)
        onSegment?.(i)
      }
    } catch(err) { onError?.(err) } finally { stillBusy=false }
  }
  function stopNodes(){ for(const n of nodes){ try { n.stop() } catch { /* not started */ } try { n.disconnect() } catch { /* gone */ } } nodes.clear(); bus?.disconnect(); bus=null }

  // ---------- audio ----------
  // Volume x fades on a voice's gain node, from timeline time `from`.
  function envelope(node,v,from,c0){
    const g=node.gain, L=lenOf(v), at=x=>c0+(v.start+x-from)
    const t0=Math.max(0,from-v.start)
    g.setValueAtTime(gainAt(v,t0),Math.max(ac.currentTime,at(t0)))
    const ramp=(a,b)=>{ for(let x=Math.max(a,t0);x<=b+1e-9;x+=0.02) g.linearRampToValueAtTime(gainAt(v,Math.min(x,L)),at(x)) }
    if(v.fadeIn>0) ramp(0,v.fadeIn)
    if(v.fadeOut>0){ const a=Math.max(t0,L-v.fadeOut); g.setValueAtTime(gainAt(v,a),at(a)); ramp(a,L) }
  }
  // PCM of one play piece in play order, from play offset u0 (source seconds
  // after the piece's first instant): {u, rate, data:[Float32Array...]}.
  async function* piecePCM(media,p,u0){
    if(!p.reverse){
      for await (const {buffer,timestamp} of media.sound.buffers(p.a+u0,p.b)){
        const rate=buffer.sampleRate, u=timestamp-p.a
        const skip=Math.max(0,Math.round((u0-u)*rate)), end=Math.min(buffer.length,Math.round((p.b-timestamp)*rate))
        if(end<=skip) continue
        yield {u:u+skip/rate,rate,data:Array.from({length:buffer.numberOfChannels},(_,c)=>buffer.getChannelData(c).slice(skip,end))}
      }
      return
    }
    for(let hi=p.b-u0;hi>p.a+1e-6;){
      const lo=Math.max(p.a,hi-REVERSE_AUDIO), parts=[]
      let rate=48000, ch=1
      for await (const {buffer,timestamp} of media.sound.buffers(lo,hi)){
        rate=buffer.sampleRate; ch=Math.max(ch,buffer.numberOfChannels)
        const skip=Math.max(0,Math.round((lo-timestamp)*rate)), end=Math.min(buffer.length,Math.round((hi-timestamp)*rate))
        if(end>skip) parts.push(Array.from({length:buffer.numberOfChannels},(_,c)=>buffer.getChannelData(c).slice(skip,end)))
      }
      const n=parts.reduce((k,x)=>k+x[0].length,0)
      if(n){
        const data=Array.from({length:ch},()=>new Float32Array(n))
        let at=0
        for(const x of parts){ for(let c=0;c<ch;c++) data[c].set(x[c%x.length],at); at+=x[0].length }
        for(const d of data) d.reverse()
        yield {u:p.b-hi,rate,data}
      }
      hi=lo
    }
  }
  const to48k=(x,rate)=>{
    if(rate===48000) return x
    const n=Math.round(x.length*48000/rate), out=new Float32Array(n), step=rate/48000
    for(let i=0;i<n;i++){ const q=i*step, k=Math.floor(q), f=q-k; out[i]=(x[k]??0)*(1-f)+(x[k+1]??x[k]??0)*f }
    return out
  }
  async function voiceLoop(tk,v,from,c0){
    const ctx=ac, L=lenOf(v)
    if(v.start+L<=from || v.mute || !v.media?.audioOk) return
    // Nothing decodes until the voice is about 1.5 s away.
    while(c0+(v.start-from)-ctx.currentTime>1.5){ await sleep(100); if(tk!==token) return }
    const gain=ctx.createGain(); gain.connect(bus); nodes.add(gain)
    envelope(gain,v,from,c0)
    for(const p of pieces(v)){
      if(tk!==token) return
      const P0=v.start+p.t0, P1=v.start+p.t1
      if(p.kind==='hold' || P1<=from) continue
      const start=Math.max(P0,from), u0=(start-P0)*p.speed
      const when=x=>c0+(x-from)
      while(when(P0)-ctx.currentTime>1.5){ await sleep(100); if(tk!==token) return }
      if(p.speed!==1 && v.preservePitch!==false){
        // Pitch kept: one stretch node per piece, fed as it decodes.
        const node=await stretchNode(ctx)
        if(tk!==token){ node.disconnect(); return }
        node.connect(gain); nodes.add({stop(){ node.stop?.() }, disconnect(){ node.disconnect() }})
        let first=null
        for await (const {u,rate,data} of piecePCM(v.media,p,u0)){
          if(tk!==token) return
          if(first===null){
            first=u
            await node.addBuffers(data.map(d=>to48k(d,rate)))
            node.schedule({active:true,input:Math.max(0,u0-u),output:Math.max(ctx.currentTime,when(start)),rate:p.speed})
            node.schedule({active:false,output:when(P1)})
          } else await node.addBuffers(data.map(d=>to48k(d,rate)))
          while(when(P0+(u-first)/p.speed)-ctx.currentTime>2){ await sleep(100); if(tk!==token) return }
        }
        continue
      }
      // Speed 1, or pitch follows speed: buffer sources at playbackRate.
      for await (const {u,rate,data} of piecePCM(v.media,p,u0)){
        if(tk!==token) return
        const buf=ctx.createBuffer(data.length,data[0].length,rate)
        data.forEach((d,c)=>buf.copyToChannel(d,c))
        let at=when(P0+u/p.speed), offset=0, dur=buf.duration
        const cut=when(P1)
        if(at<ctx.currentTime){ const late=ctx.currentTime-at; offset=late*p.speed; dur-=offset; at=ctx.currentTime }
        dur=Math.min(dur,(cut-at)*p.speed)
        if(dur<=0) continue
        const node=ctx.createBufferSource()
        node.buffer=buf; node.playbackRate.value=p.speed; node.connect(gain); node.start(at,offset,dur)
        nodes.add(node); node.onended=()=>{ nodes.delete(node); node.disconnect() }
        while(at-ctx.currentTime>1){ await sleep(100); if(tk!==token) return }
      }
    }
  }

  // ---------- video ----------
  const sinkFor=s=>new CanvasSink(s.media.video,{poolSize:2})
  const waitUntil=async(tk,T)=>{ while(clock()<T-0.004){ await nextFrame(); if(tk!==token) return false } return true }
  async function plainClip(tk,s,i,from,next){
    const end=endOf(s), sIn=s.in+Math.max(0,from-s.start)
    let it, first
    if(next?.i===i && sIn===s.in){ ({it,first}=next) } else { next?.it.return?.(); it=sinkFor(s).canvases(sIn,s.out); first=it.next() }
    let shown=false
    try {
      for(let r=await first;!r.done;r=await it.next()){
        if(tk!==token) return
        const wc=r.value, pt=s.start+Math.max(wc.timestamp,sIn)-s.in
        if(pt>=end-1e-6) break
        if(!(await waitUntil(tk,pt))) return
        // Late by more than a frame: skip it (never on a clip's first frame).
        if(shown && clock()>pt+Math.max(wc.duration,0.017)) continue
        draw(wc.canvas,wc.canvas.width,wc.canvas.height)
        if(!shown){ shown=true; onSegment?.(i) }
      }
    } finally { await it.return?.() }
  }
  async function retimedClip(tk,s,i,from){
    let shown=false
    const mark=()=>{ if(!shown){ shown=true; onSegment?.(i) } }
    for(const p of pieces(s)){
      if(tk!==token) return
      const P0=s.start+p.t0, P1=s.start+p.t1
      if(P1<=from) continue
      const start=Math.max(P0,from)
      if(p.kind==='hold'){
        const wc=await s.media.still.getCanvas(Math.min(p.at,Math.max(s.in,s.out-0.0005)))
        if(!(await waitUntil(tk,start))) return
        if(wc) draw(wc.canvas,wc.canvas.width,wc.canvas.height)
        mark()
        if(!(await waitUntil(tk,P1))) return
        continue
      }
      const u0=(start-P0)*p.speed
      if(!p.reverse){
        const it=sinkFor(s).canvases(p.a+u0,p.b)
        try {
          for await (const wc of it){
            if(tk!==token) return
            const pt=P0+(Math.max(wc.timestamp,p.a+u0)-p.a)/p.speed
            if(pt>=P1-1e-6) break
            if(!(await waitUntil(tk,pt))) return
            if(shown && clock()>pt+Math.max(wc.duration/p.speed,0.017)) continue
            draw(wc.canvas,wc.canvas.width,wc.canvas.height); mark()
          }
        } finally { await it.return?.() }
      } else {
        // Backwards: window [lo, hi] decodes forward while the previous one shows.
        const W=(REVERSE_FRAMES-1)/Math.max(1,s.fps||30)
        const load=async hi=>{ const lo=Math.max(p.a,hi-W), frames=[]; for await (const wc of s.media.rev.canvases(lo,hi)) frames.push(wc); return {lo,hi,frames} }
        let win=load(p.b-u0), lastTs=Infinity
        for(;;){
          const w=await win
          if(tk!==token) return
          const more=w.lo>p.a+1e-6
          if(more) win=load(w.lo)
          for(let k=w.frames.length-1;k>=0;k--){
            const wc=w.frames[k], hiT=Math.min(wc.timestamp+wc.duration,w.hi)
            const pt=P0+(p.b-hiT)/p.speed
            // Each picture once (the one straddling a window edge comes twice).
            if(wc.timestamp>=lastTs-1e-6) continue
            if(pt>=P1-1e-6 || wc.timestamp+wc.duration<=w.lo+1e-6 && more) continue
            lastTs=wc.timestamp
            if(!(await waitUntil(tk,pt))) return
            if(shown && k>0 && clock()>pt+Math.max(wc.duration/p.speed,0.017)) continue
            draw(wc.canvas,wc.canvas.width,wc.canvas.height); mark()
          }
          if(!more) break
        }
      }
      if(!(await waitUntil(tk,P1))) return
    }
  }
  async function videoLoop(tk,from){
    let next=null
    for(let i=indexAt(from);i<segs.length;i++){
      const s=segs[i], end=endOf(s)
      if(!s.media.videoOk){
        blank(); onSegment?.(i)
        if(!(await waitUntil(tk,end))) return
        continue
      }
      const prefetched=next; next=null
      // The next plain clip's first frame decodes now, before this one ends.
      const n=segs[i+1]
      if(n?.media.videoOk && !isRetimed(n)){ const it2=sinkFor(n).canvases(n.in,n.out); next={i:i+1,it:it2,first:it2.next()} }
      if(isRetimed(s)){ prefetched?.it.return?.(); await retimedClip(tk,s,i,from) }
      else await plainClip(tk,s,i,from,prefetched)
      if(tk!==token){ next?.it.return?.(); return }
      if(!(await waitUntil(tk,end-0.002))){ next?.it.return?.(); return }
    }
  }

  async function play(from){
    if(!segs.length) return
    stop()
    const tk=token={}
    const ctx=audio()
    if(ctx.state!=='running') await ctx.resume()
    if(tk!==token) return
    bus=ctx.createGain(); bus.gain.value=vol; bus.connect(ctx.destination)
    from=Math.min(Math.max(from,0),Math.max(0,total-0.001))
    const c0=ctx.currentTime+0.12
    clock=()=>from+(ctx.currentTime-c0)
    playing=true
    const fail=err=>{ if(tk===token){ stop(); onError?.(err) } }
    for(const s of segs) if(!s.audioDetached && endOf(s)>from) voiceLoop(tk,s,from,c0).catch(fail)
    for(const v of lane) if(v.start<total && endOf(v)>from) voiceLoop(tk,v,from,c0).catch(fail)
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
    load(list,{lane:extra=[]}={}){ stop(); segs=list.map(spec); lane=extra.map(v=>spec({...v,freeze:null,audioDetached:false})); total=segs.reduce((a,s)=>a+lenOf(s),0) },
    get total(){ return total },
    get time(){ return playing && clock ? Math.max(0,Math.min(clock(),total)) : t },
    get playing(){ return playing },
    show(at){ stop(); t=Math.min(Math.max(at,0),total); void still(t) },
    play(at=t){ return play(at) },
    pause(){ stop(); void still(t); return t },
    blank,
    setVolume(v){ vol=Math.min(Math.max(Number(v)||0,0),1); if(bus) bus.gain.value=vol },
    destroy(){ stop(); ac?.close().catch(()=>{}); ac=null },
  }
}
