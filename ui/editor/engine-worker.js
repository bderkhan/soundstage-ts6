// Clip editor engine: a dedicated module worker, so reading, analysis and
// export never run on the UI thread. Mediabunny (vendored) demuxes, decodes
// through WebCodecs and encodes the montage; the GPU is used where the PC's
// WebCodecs encoder offers it. Bytes come from stage.media through the page
// (opaque handles, <= 4 MB per read) and the export streams back the same way
// (<= 4 MB per write, no holes, MP4 fast start = moov before mdat).
//
// Codec helpers live in the vendored folders and are wired to their own
// worker files, so the page's CSP (worker-src 'self') holds:
//   - @mediabunny/aac-encoder (FFmpeg AAC in WASM) only when this PC has no
//     native AAC encoder;
//   - @hevcjs (H.265 decoder in WASM) only when a source is H.265 and this
//     PC can't decode it natively;
//   - signalsmith-stretch (pitch-preserving speed change, WASM embedded) only
//     when a retimed clip keeps its pitch; it runs headless here, loaded
//     from the vendored file (no blob:, see stretch.js).
// Project v3 retiming (retime.js): speed, reverse and freeze frame. Plain
// speed-1 parts pass decoded frames through unchanged (frame exact, variable
// frame rate kept); retimed parts are sampled on the output frame grid:
// slow motion repeats frames, fast motion drops them, Reverse decodes short
// windows forward and emits them backwards, a freeze repeats one frame.
import {ALL_FORMATS,AudioSample,AudioSampleSink,AudioSampleSource,CanvasSink,CustomSource,Input,Mp4OutputFormat,Output,
  StreamTarget,VideoSample,VideoSampleSink,VideoSampleSource,WebMOutputFormat,canEncodeAudio} from '../vendor/mediabunny/mediabunny.min.mjs'
import {clampSpeed,clipLength,gridFrames,pieceSourceAt,pieces} from './retime.js'
import {RATE,mixTimeline,resample} from './audio-render.js'

const VENDOR=new URL('../vendor/',import.meta.url)
globalThis[Symbol.for('mediabunny:workerUrl')]=new URL('mediabunny/mediabunny.worker.js',VENDOR).href
globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')]=new URL('mediabunny/mediabunny-aac-encoder.worker.js',VENDOR).href

const CHUNK=4*1024*1024
// Reverse holds at most this many decoded pictures (at the output size).
const REVERSE_HOLD=16
class Cancelled extends Error {}
class Notice extends Error {}

// ---------- page relay (reads and export writes) ----------
let seq=0
const waiting=new Map()
function ask(message,transfer=[]){
  return new Promise((resolve,reject)=>{
    const rid=++seq
    waiting.set(rid,{resolve,reject})
    postMessage({...message,rid},transfer)
  })
}
async function read(handle,start,end){
  if(end-start<=CHUNK) return ask({type:'read',handle,start,end})
  const out=new Uint8Array(end-start)
  for(let at=start;at<end;at+=CHUNK) out.set(await ask({type:'read',handle,start:at,end:Math.min(end,at+CHUNK)}),at-start)
  return out
}

// ---------- sources ----------
const sources=new Map()   // handle -> {input, video, audio, info}
let hevcjs=null, aac=null
const aacNative=canEncodeAudio('aac')
async function decodable(track){
  if(!track) return false
  if(await track.canDecode()) return true
  if(track.codec!=='hevc') return false
  hevcjs??=import('../vendor/hevcjs/index.js').then(m=>m.registerHevcDecoder({workerUrl:new URL('hevcjs/decode-worker.js',VENDOR).href}))
  await hevcjs
  return track.canDecode()
}
async function open(handle,size){
  let s=sources.get(handle)
  if(s) return s
  const input=new Input({formats:ALL_FORMATS,source:new CustomSource({getSize:()=>size,read:(a,b)=>read(handle,a,b),maxCacheSize:32<<20,prefetchProfile:'fileSystem'})})
  s={input,video:null,audio:null,info:null}
  sources.set(handle,s)
  try {
    if(!(await input.canRead())) throw new Notice('This file isn’t a video or audio file Soundstage can read.')
    s.video=await input.getPrimaryVideoTrack()
    s.audio=await input.getPrimaryAudioTrack()
    if(!s.video && !s.audio) throw new Notice('This file has no video or audio.')
    const duration=await input.computeDuration()
    let video=null, audio=null
    if(s.video){
      const native=await s.video.canDecode()
      const ok=native || await decodable(s.video)
      let fps=30
      try { const st=await s.video.computePacketStats(120); if(st.averagePacketRate>1) fps=st.averagePacketRate } catch { /* keep 30 */ }
      fps=Math.round(fps*1000)/1000
      video={codec:s.video.codec||'unknown',string:await s.video.getCodecParameterString().catch(()=>null),w:s.video.displayWidth,h:s.video.displayHeight,fps,decodable:ok,wasm:ok && !native}
    }
    if(s.audio) audio={codec:s.audio.codec||'unknown',rate:s.audio.sampleRate,ch:s.audio.numberOfChannels,decodable:await s.audio.canDecode()}
    s.info={duration,video,audio}
    return s
  } catch(err) { sources.delete(handle); input.dispose?.(); throw err }
}
function close(handle){ const s=sources.get(handle); sources.delete(handle); s?.input.dispose?.() }

// Overview peaks: the loudest sample per bin, over the whole recording.
async function peaks(job,handle,size,bins){
  const s=await open(handle,size)
  const out=new Float32Array(bins)
  if(!s.audio || !s.info.audio.decodable) return out
  const dur=Math.max(s.info.duration,0.001)
  let tick=0
  for await (const a of new AudioSampleSink(s.audio).samples()){
    if(job.cancel){ a.close(); throw new Cancelled() }
    const n=a.numberOfFrames, rate=a.sampleRate, plane=new Float32Array(n)
    for(let c=0;c<Math.min(a.numberOfChannels,2);c++){
      a.copyTo(plane,{planeIndex:c,format:'f32-planar'})
      const t0=a.timestamp
      for(let i=0;i<n;i+=4){
        const b=Math.min(bins-1,Math.max(0,Math.floor((t0+i/rate)/dur*bins))), v=Math.abs(plane[i])
        if(v>out[b]) out[b]=v
      }
    }
    if(++tick%40===0) postMessage({type:'progress',id:job.id,done:Math.min(a.timestamp,dur),total:dur})
    a.close()
  }
  return out
}

// Small JPEG stills (data: URLs; the page's CSP allows data: images only).
async function thumbs(job,handle,size,times,w=160,h=90){
  const s=await open(handle,size)
  if(!s.video || !s.info.video.decodable) return times.map(()=>null)
  const sink=new CanvasSink(s.video,{width:w,height:h,fit:'cover',poolSize:1})
  const out=[]
  for await (const wc of sink.canvasesAtTimestamps(times)){
    if(job.cancel) throw new Cancelled()
    if(!wc){ out.push(null); continue }
    const blob=await wc.canvas.convertToBlob({type:'image/jpeg',quality:0.72})
    out.push(new FileReaderSync().readAsDataURL(blob))
  }
  return out
}

// ---------- what this PC's encoders can really do ----------
async function supported(config){
  try { return (await VideoEncoder.isConfigSupported(config)).supported===true } catch { return false }
}
async function probe({w,h,fps,codecs}){
  const base={width:w,height:h,framerate:fps,bitrate:6e6}
  const r={}
  r.hevcGpu=await supported({...base,codec:codecs.hevc,hardwareAcceleration:'prefer-hardware',hevc:{format:'hevc'}})
  // The exact H1 probe (1080p30 Main 4.1), reported as-is for the readout.
  r.hevcGpuL123=await supported({codec:'hvc1.1.6.L123.B0',width:1920,height:1080,framerate:30,bitrate:4e6,hardwareAcceleration:'prefer-hardware',hevc:{format:'hevc'}})
  r.av1Gpu=await supported({...base,codec:codecs.av1,hardwareAcceleration:'prefer-hardware'})
  r.av1Cpu=await supported({...base,codec:codecs.av1,hardwareAcceleration:'prefer-software'})
  r.vp9Cpu=await supported({...base,codec:codecs.vp9,hardwareAcceleration:'prefer-software'})
  r.avcGpu=await supported({...base,codec:codecs.avc,hardwareAcceleration:'prefer-hardware',avc:{format:'avc'}})
  r.avcCpu=await supported({...base,codec:codecs.avc,hardwareAcceleration:'prefer-software',avc:{format:'avc'}})
  r.aacNative=await aacNative
  r.gpu=null
  // The graphics card's name is only shown on a GPU encoder line.
  if(r.hevcGpu || r.av1Gpu || r.avcGpu) try {
    const adapter=await Promise.race([navigator.gpu?.requestAdapter({powerPreference:'high-performance'}),new Promise(ok=>setTimeout(ok,1500))])
    const i=adapter?.info
    if(i) r.gpu=String(i.description||[i.vendor,i.architecture,i.device].filter(Boolean).join(' ')).slice(0,80)||null
  } catch { /* no WebGPU: the name stays unknown */ }
  return r
}

// ---------- export ----------
// job.plan (Project v3): {
//   clips:[{handle,size,in,out,speed,reverse,preservePitch,volume,fadeIn,fadeOut,mute,audioDetached,freeze}]
//          the primary track in play order (no gaps),
//   lane: [{handle,size,in,out,start,speed,reverse,preservePitch,volume,fadeIn,fadeOut,mute}]
//          connected audio, start = absolute timeline seconds (the page resolves anchors),
//   container:'mp4'|'webm', video:{codec,string,hw,bitrate,w,h,fps}, audio:{codec,bitrate}}
// Editor B's plan {sections:[{handle,size,in,out,mute,gain}]} still works.
const CLIP_DEFAULTS={speed:1,reverse:false,preservePitch:true,volume:1,fadeIn:0,fadeOut:0,mute:false,audioDetached:false,freeze:null}
const num=(v,d)=>Number.isFinite(v) ? v : d
function normalize(plan){
  const fix=(c,lane)=>{
    const x={...CLIP_DEFAULTS,...c,speed:clampSpeed(c.speed),volume:Math.min(4,Math.max(0,num(c.volume,1))),fadeIn:Math.max(0,num(c.fadeIn,0)),fadeOut:Math.max(0,num(c.fadeOut,0))}
    if(!(x.out>=x.in) || !Number.isFinite(x.in)) throw new Notice('This edit has a part with no length.')
    if(lane){ x.freeze=null; x.audioDetached=false; x.start=num(c.start,0) }
    else if(x.freeze && !(Number.isFinite(x.freeze.at) && x.freeze.dur>0)) x.freeze=null
    if(!lane && x.out===x.in && !x.freeze) throw new Notice('This edit has a part with no length.')
    return x
  }
  const clips=(plan.clips ?? (plan.sections ?? []).map(s=>({handle:s.handle,size:s.size,in:s.in,out:s.out,mute:!!s.mute,volume:s.gain ?? 1}))).map(c=>fix(c,false))
  return {clips,lane:(plan.lane ?? []).map(x=>fix(x,true))}
}
async function exportMontage(job,plan,exportId){
  const {container,video,audio}=plan
  const {clips,lane}=normalize(plan)
  if(!clips.length) throw new Notice('Nothing to save yet.')
  if(audio.codec==='aac' && !(await aacNative)){
    aac??=import('../vendor/mediabunny/mediabunny-aac-encoder.min.mjs').then(m=>m.registerAacEncoder())
    await aac
  }
  const opened=new Map()
  for(const s of [...clips,...lane]) if(!opened.has(s.handle)) opened.set(s.handle,await open(s.handle,s.size))
  const total=clips.reduce((t,c)=>t+clipLength(c),0)
  let maxFps=video.fps
  for(const s of opened.values()) if(s.info.video?.fps>maxFps) maxFps=s.info.video.fps
  let high=0, written=0
  const write=async(position,data)=>{ await ask({type:'write',exportId,position,data},[data.buffer]); written+=data.byteLength }
  const writable=new WritableStream({async write(chunk){
    if(job.cancel) throw new Cancelled()
    const {data,position}=chunk
    // A reserved region (MP4 fast start) is skipped over by the muxer: fill
    // it with zeros so the file never has a hole, then the moov lands there.
    for(let at=high;at<position;){ const n=Math.min(CHUNK,position-at); await write(at,new Uint8Array(n)); at+=n }
    for(let at=0;at<data.byteLength;at+=CHUNK) await write(position+at,data.slice(at,Math.min(data.byteLength,at+CHUNK)))
    high=Math.max(high,position+data.byteLength)
  }})
  const format=container==='mp4' ? new Mp4OutputFormat({fastStart:'reserve'}) : new WebMOutputFormat()
  const output=new Output({format,target:new StreamTarget(writable,{chunked:true,chunkSize:CHUNK})})
  const vsrc=new VideoSampleSource({codec:video.codec,bitrate:video.bitrate,keyFrameInterval:2,fullCodecString:video.string,hardwareAcceleration:video.hw,latencyMode:'quality',
    transform:{width:video.w,height:video.h,fit:'contain'},sizeChangeBehavior:'contain'})
  const asrc=new AudioSampleSource({codec:audio.codec,bitrate:audio.bitrate})
  output.addVideoTrack(vsrc,{frameRate:video.fps,maximumPacketCount:Math.ceil(total*maxFps*1.1)+clips.length*8+32})
  output.addAudioTrack(asrc,{maximumPacketCount:Math.ceil(total*RATE/960)+clips.length*4+64})
  let encoderError=null
  const started=performance.now()
  let lastPost=0, done=0
  const progress=at=>{
    done=Math.max(done,at)
    const now=performance.now()
    if(now-lastPost<200) return
    lastPost=now
    postMessage({type:'progress',id:job.id,done,total,elapsed:(now-started)/1000,bytes:written})
  }
  try {
    await output.start()
    await Promise.all([videoTimeline(job,opened,clips,vsrc,video,progress),audioTimeline(job,opened,clips,lane,total,asrc)])
    await output.finalize()
  } catch(err) {
    encoderError=err
    await output.cancel().catch(()=>{})
    if(err instanceof Cancelled || job.cancel) throw new Cancelled()
    if(err instanceof Notice) throw err
    const e=new Error(String(err?.message||err).slice(0,300))
    e.gpu=video.hw==='prefer-hardware'
    throw e
  } finally {
    if(encoderError===null) postMessage({type:'progress',id:job.id,done:total,total,elapsed:(performance.now()-started)/1000,bytes:written})
  }
  return {bytes:high,seconds:(performance.now()-started)/1000,runtime:total}
}

let black=null
function blackFrame(w,h,timestamp,duration){
  if(!black || black.width!==w || black.height!==h){ black=new OffscreenCanvas(w,h); const c=black.getContext('2d'); c.fillStyle='black'; c.fillRect(0,0,w,h) }
  return new VideoSample(black,{timestamp,duration})
}
async function videoTimeline(job,opened,clips,vsrc,video,progress){
  let T0=0
  for(const c of clips){
    if(job.cancel) throw new Cancelled()
    await videoClip(job,opened.get(c.handle),c,T0,vsrc,video,progress)
    T0+=clipLength(c)
  }
}
async function videoClip(job,src,c,T0,vsrc,video,progress){
  const fps=video.fps, dur=1/fps
  const addBlack=async T=>{ const s=blackFrame(video.w,video.h,T,dur); await vsrc.add(s); s.close() }
  const addAs=async(sample,T)=>{ const s=sample.clone(); s.setTimestamp(T); s.setDuration(dur); await vsrc.add(s); s.close() }
  if(!src.video || !src.info.video.decodable){
    // An audio-only (or undecodable) source still holds its place: black frames.
    for(const k of gridFrames(T0,T0+clipLength(c),fps)){ if(job.cancel) throw new Cancelled(); await addBlack(k/fps); progress(k/fps) }
    return
  }
  for(const p of pieces(c)){
    if(job.cancel) throw new Cancelled()
    const P0=T0+p.t0, P1=T0+p.t1
    if(p.kind==='hold') await holdPiece(job,src,p,P0,P1,fps,addAs,addBlack,progress)
    else if(p.speed===1 && !p.reverse) await passPiece(job,src,p,P0,P1,vsrc,progress)
    else if(!p.reverse) await forwardGrid(job,src,p,P0,P1,fps,addAs,addBlack,progress)
    else await reverseGrid(job,src,p,P0,P1,video,vsrc,addBlack,progress)
  }
}
// Speed 1, forward: decoded frames pass through with shifted timestamps.
async function passPiece(job,src,p,P0,P1,vsrc,progress){
  const len=P1-P0
  let last=-1
  for await (const s of new VideoSampleSink(src.video).samples(p.a,p.b)){
    if(job.cancel){ s.close(); throw new Cancelled() }
    const t=Math.max(s.timestamp,p.a)-p.a
    if(t>=len-1e-6){ s.close(); break }
    if(t<=last+1e-6){ s.close(); continue }
    const end=Math.min(s.timestamp+s.duration,p.b)-p.a
    s.setTimestamp(P0+t)
    s.setDuration(Math.max(Math.min(end,len)-t,0.001))
    await vsrc.add(s)
    s.close()
    last=t
    progress(P0+t)
  }
}
// Slow / fast forward: output frame k shows the newest source frame whose
// timestamp is <= its mapped source time (repeat when slow, drop when fast).
async function forwardGrid(job,src,p,P0,P1,fps,addAs,addBlack,progress){
  const ks=gridFrames(P0,P1,fps)
  if(!ks.length) return
  const it=new VideoSampleSink(src.video).samples(p.a,p.b)[Symbol.asyncIterator]()
  let held=null, next=await it.next()
  try {
    for(const k of ks){
      if(job.cancel) throw new Cancelled()
      const T=k/fps, want=pieceSourceAt(p,P0,T)
      while(!next.done && (held===null || next.value.timestamp<=want+1e-6)){ held?.close(); held=next.value; next=await it.next() }
      if(held) await addAs(held,T); else await addBlack(T)
      progress(T)
    }
  } finally { held?.close(); if(!next.done) next.value?.close(); await it.return?.() }
}
// Reverse: decode a short window forward (<= REVERSE_HOLD pictures at the
// output size), emit it backwards, step the window back; each window decodes
// from its key frame, so Reverse costs more decoding than forward play.
async function reverseGrid(job,src,p,P0,P1,video,vsrc,addBlack,progress){
  const fps=video.fps, ks=gridFrames(P0,P1,fps)
  if(!ks.length) return
  const W=Math.max(0.05,(REVERSE_HOLD-1)/Math.max(1,src.info.video.fps||30))
  const sink=new CanvasSink(src.video,{width:video.w,height:video.h,fit:'contain',poolSize:0})
  let i=0, hi=p.b, previous=null
  while(i<ks.length){
    if(job.cancel) throw new Cancelled()
    const lo=Math.max(p.a,hi-W), last=lo<=p.a+1e-9
    const frames=[]
    for await (const wc of sink.canvases(lo,Math.min(p.b,hi+1e-4))){ if(job.cancel) throw new Cancelled(); frames.push(wc) }
    while(i<ks.length){
      const T=ks[i]/fps, want=pieceSourceAt(p,P0,T)
      if(!last && want<=lo+1e-9) break
      let pick=null
      for(const f of frames) if(f.timestamp<=want+1e-6) pick=f
      pick??=frames[0] ?? previous
      if(pick){ const s=new VideoSample(pick.canvas,{timestamp:T,duration:1/fps}); await vsrc.add(s); s.close() } else await addBlack(T)
      progress(T)
      i++
    }
    previous=frames[0] ?? previous
    if(last) break
    hi=lo
  }
}
// Freeze frame: one source frame for the whole hold.
async function holdPiece(job,src,p,P0,P1,fps,addAs,addBlack,progress){
  const sink=new VideoSampleSink(src.video)
  const s=await sink.getSample(p.at) ?? await sink.getSample(Math.max(0,p.at-0.05))
  try {
    for(const k of gridFrames(P0,P1,fps)){
      if(job.cancel) throw new Cancelled()
      if(s) await addAs(s,k/fps); else await addBlack(k/fps)
      progress(k/fps)
    }
  } finally { s?.close() }
}

// Audio: every clip's own sound (unless muted or detached) and every lane
// item, retimed and mixed in timeline order (audio-render.js).
function pcmSource(src){
  return {async *read(a,b){
    for await (const x of new AudioSampleSink(src.audio).samples(a,b)){
      try {
        const n=x.numberOfFrames, rate=x.sampleRate, t=x.timestamp
        let l=new Float32Array(n), r=l
        x.copyTo(l,{planeIndex:0,format:'f32-planar'})
        if(x.numberOfChannels>1){ r=new Float32Array(n); x.copyTo(r,{planeIndex:1,format:'f32-planar'}) }
        const mono=r===l
        if(rate!==RATE){ l=resample(l,rate); r=mono ? l : resample(r,rate) }
        yield {t,planes:[l,r]}
      } finally { x.close() }
    }
  }}
}
async function audioTimeline(job,opened,clips,lane,total,asrc){
  const voices=[]
  const playable=s=>s?.audio && s.info.audio?.decodable
  let T0=0
  for(const c of clips){
    const s=opened.get(c.handle)
    if(!c.audioDetached && !c.mute && playable(s)) voices.push({start:T0,spec:c,source:pcmSource(s)})
    T0+=clipLength(c)
  }
  for(const x of lane){ const s=opened.get(x.handle); if(!x.mute && playable(s)) voices.push({start:x.start,spec:x,source:pcmSource(s)}) }
  for await (const {at,L,R} of mixTimeline(voices,total,{cancelled:()=>job.cancel})){
    if(job.cancel) throw new Cancelled()
    const n=L.length, data=new Float32Array(n*2)
    data.set(L); data.set(R,n)
    const s=new AudioSample({data,format:'f32-planar',numberOfChannels:2,sampleRate:RATE,timestamp:at/RATE})
    await asrc.add(s)
    s.close()
  }
  if(job.cancel) throw new Cancelled()
}

// A self-check the page (or a QA run) can ask for: pitch-preserved stretch
// of a 440 Hz tone inside this worker, under the app's CSP.
async function selftestStretch(){
  const {createOfflineStretch}=await import('./stretch.js')
  const out={}
  for(const rate of [0.5,0.25]){
    const x=new Float32Array(RATE)
    for(let i=0;i<x.length;i++) x[i]=0.5*Math.sin(2*Math.PI*440*i/RATE)
    const t0=performance.now(), st=await createOfflineStretch({channels:2,rate})
    st.push([x,x])
    const n=Math.round(RATE/rate), [L]=st.render(n), ms=performance.now()-t0
    const seg=L.subarray(Math.round(0.3*n),Math.round(0.7*n))
    let zc=0
    for(let i=1;i<seg.length;i++) if((seg[i-1]<0)!==(seg[i]<0)) zc++
    out[rate]={seconds:n/RATE,hz:Math.round(zc/2/(seg.length/RATE)*10)/10,realtime:Math.round(n/RATE*1000/ms)}
  }
  return out
}

// ---------- messages ----------
const jobs=new Map()
onmessage=async({data})=>{
  if(data.type==='read-reply' || data.type==='write-reply'){
    const w=waiting.get(data.rid)
    waiting.delete(data.rid)
    if(!w) return
    return data.error ? w.reject(new Notice(data.error)) : w.resolve(data.bytes)
  }
  if(data.type==='cancel'){ const j=jobs.get(data.id); if(j) j.cancel=true; return }
  const job={id:data.id,cancel:false}
  jobs.set(data.id,job)
  try {
    let result
    switch(data.type){
      case 'info': result=(await open(data.handle,data.size)).info; break
      case 'close': close(data.handle); result={}; break
      case 'peaks': result=await peaks(job,data.handle,data.size,data.bins); break
      case 'thumbs': result=await thumbs(job,data.handle,data.size,data.times,data.w,data.h); break
      case 'probe': result=await probe(data); break
      case 'export': result=await exportMontage(job,data.plan,data.exportId); break
      case 'selftest-stretch': result=await selftestStretch(); break
      default: throw new Notice('Unknown request.')
    }
    postMessage({type:'done',id:data.id,result})
  } catch(err) {
    postMessage({type:'done',id:data.id,error:err instanceof Cancelled ? 'cancelled' : String(err?.message||err).slice(0,300),cancelled:err instanceof Cancelled,gpu:!!err?.gpu,notice:err instanceof Notice})
  } finally { jobs.delete(data.id) }
}
