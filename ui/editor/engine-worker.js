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
//     PC can't decode it natively.
import {ALL_FORMATS,AudioSample,AudioSampleSink,AudioSampleSource,CanvasSink,CustomSource,Input,Mp4OutputFormat,Output,
  StreamTarget,VideoSample,VideoSampleSink,VideoSampleSource,WebMOutputFormat,canEncodeAudio} from '../vendor/mediabunny/mediabunny.min.mjs'

const VENDOR=new URL('../vendor/',import.meta.url)
globalThis[Symbol.for('mediabunny:workerUrl')]=new URL('mediabunny/mediabunny.worker.js',VENDOR).href
globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')]=new URL('mediabunny/mediabunny-aac-encoder.worker.js',VENDOR).href

const CHUNK=4*1024*1024
const RATE=48000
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
// job.plan: {sections:[{handle,size,in,out,mute,gain}], container:'mp4'|'webm',
//   video:{codec,string,hw,bitrate,w,h,fps}, audio:{codec,bitrate}}
async function exportMontage(job,plan,exportId){
  const {sections,container,video,audio}=plan
  if(audio.codec==='aac' && !(await aacNative)){
    aac??=import('../vendor/mediabunny/mediabunny-aac-encoder.min.mjs').then(m=>m.registerAacEncoder())
    await aac
  }
  const opened=new Map()
  for(const s of sections) if(!opened.has(s.handle)) opened.set(s.handle,await open(s.handle,s.size))
  // Program positions: exact sample counts per section, so audio never drifts.
  let t=0
  const plan2=sections.map(s=>{ const start=t; t+=s.out-s.in; return {...s,start,len:s.out-s.in,a0:Math.round(start*RATE),a1:Math.round(t*RATE)} })
  const total=t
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
  output.addVideoTrack(vsrc,{frameRate:video.fps,maximumPacketCount:Math.ceil(total*maxFps*1.1)+sections.length*4+32})
  output.addAudioTrack(asrc,{maximumPacketCount:Math.ceil(total*RATE/960)+sections.length*4+64})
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
    for(const sec of plan2){
      if(job.cancel) throw new Cancelled()
      await Promise.all([videoSection(job,opened.get(sec.handle),sec,vsrc,video,progress),audioSection(job,opened.get(sec.handle),sec,asrc)])
    }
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
async function videoSection(job,src,sec,vsrc,video,progress){
  const fpsOut=video.fps
  if(!src.video || !src.info.video.decodable){
    // An audio-only (or undecodable) source still holds its place: black frames.
    for(let k=0;k/fpsOut<sec.len-1e-6;k++){
      if(job.cancel) throw new Cancelled()
      const s=blackFrame(video.w,video.h,sec.start+k/fpsOut,1/fpsOut)
      await vsrc.add(s); s.close(); progress(sec.start+k/fpsOut)
    }
    return
  }
  let last=-1
  for await (const s of new VideoSampleSink(src.video).samples(sec.in,sec.out)){
    if(job.cancel){ s.close(); throw new Cancelled() }
    const t=Math.max(s.timestamp,sec.in)-sec.in
    if(t>=sec.len-1e-6){ s.close(); break }
    if(t<=last+1e-6){ s.close(); continue }
    const end=Math.min(s.timestamp+s.duration,sec.out)-sec.in
    s.setTimestamp(sec.start+t)
    s.setDuration(Math.max(end-t,0.001))
    await vsrc.add(s)
    s.close()
    last=t
    progress(sec.start+t)
  }
}
async function audioSection(job,src,sec,asrc){
  const need=sec.a1-sec.a0, fade=Math.min(240,Math.floor(need/2)) // 5 ms declick at each join
  const gain=sec.mute ? 0 : sec.gain
  let filled=0
  const emit=(l,r,n)=>{
    const data=new Float32Array(n*2)
    for(let i=0;i<n;i++){
      const k=filled+i, f=fade ? Math.min(1,k/fade,(need-1-k)/fade) : 1, g=gain*Math.max(0,f)
      data[i]=(l?l[i]:0)*g; data[n+i]=(r?r[i]:0)*g
    }
    const s=new AudioSample({data,format:'f32-planar',numberOfChannels:2,sampleRate:RATE,timestamp:(sec.a0+filled)/RATE})
    filled+=n
    return s
  }
  const silence=async n=>{ while(n>0){ const k=Math.min(n,4800); const s=emit(null,null,k); await asrc.add(s); s.close(); n-=k } }
  if(gain>0 && src.audio && src.info.audio.decodable){
    for await (const a of new AudioSampleSink(src.audio).samples(sec.in,sec.out)){
      if(job.cancel){ a.close(); throw new Cancelled() }
      const n=a.numberOfFrames, rate=a.sampleRate
      let l=new Float32Array(n), r=l
      a.copyTo(l,{planeIndex:0,format:'f32-planar'})
      if(a.numberOfChannels>1){ r=new Float32Array(n); a.copyTo(r,{planeIndex:1,format:'f32-planar'}) }
      const at=Math.round((a.timestamp-sec.in)*RATE)
      a.close()
      if(rate!==RATE){ l=resample(l,rate); r=r===l ? l : resample(r,rate) }
      let from=0
      if(at>filled) await silence(Math.min(at-filled,need-filled))
      else from=filled-at
      const n2=Math.min(l.length-from,need-filled)
      if(n2>0){ const s=emit(l.subarray(from,from+n2),r.subarray(from,from+n2),n2); await asrc.add(s); s.close() }
      if(filled>=need) break
    }
  }
  if(filled<need) await silence(need-filled)
}
function resample(x,rate){
  const n=Math.round(x.length*RATE/rate), out=new Float32Array(n), step=rate/RATE
  for(let i=0;i<n;i++){ const p=i*step, k=Math.floor(p), f=p-k; out[i]=(x[k]??0)*(1-f)+(x[k+1]??x[k]??0)*f }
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
      default: throw new Notice('Unknown request.')
    }
    postMessage({type:'done',id:data.id,result})
  } catch(err) {
    postMessage({type:'done',id:data.id,error:err instanceof Cancelled ? 'cancelled' : String(err?.message||err).slice(0,300),cancelled:err instanceof Cancelled,gpu:!!err?.gpu,notice:err instanceof Notice})
  } finally { jobs.delete(data.id) }
}
