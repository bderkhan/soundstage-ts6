// Local soundboard engine (no UI): the clip library (soundboard.mjs over the
// preload 'soundboard' namespace), decoding/caching, playback into the call
// and the local monitor, spam/panic controls and gating. The On Air Cart Wall
// UI mounts on this API; it renders nothing itself.
//
//   const board=createSoundboardEngine({api:window.stage, voice:()=>voice,
//     state:()=>state, whisper:()=>whisper})
//   board.on('clips'|'playing'|'progress'|'blockedReason'|'settings'|'error', fn) -> off()
//   board.refresh() · board.clips · board.categories · board.play(id[, {local}])
//   board.playSlot(n) · board.stop(playId|clipId) · board.stopAll()
//   board.settings · board.set({broadcast, monitor, cooldownMs, maxOverlap, autoLevel})
//   board.blockedReason · board.playing · board.stats
//   Library (call these synchronously from the click / drop handler, the
//   preload needs the live user gesture): import() · drop() · update(id, fields)
//   · reorder(ids) · setCategories(names) · remove(id) · export(id) · reveal(id)
//
// Audio graph, in the voice context (ui/voice.js Voice.board seam):
//   clip source -> clip gain (volume 0-200 % x auto-level) -> fade (Stop ramp)
//     -> broadcast bus (0-100 %, mono) = Voice.board.input -> frames worklet
//        input 1 -> Voice.frame mixes it after the noise filter (FastEnhancer
//        never sees clips) and soft-limits with limit(); whispers tap the
//        microphone only, so clips never go out as whispers.
//     -> monitor (0-100 %) -> soft limiter -> ctx.destination (the chosen
//        speakers via output.subscribe, inside Chromium's echo reference).
// Transmit opens in voice activity and push-to-talk alike while a clip plays
// (only the clip is sent, never the idle microphone) and closes with one
// end-of-speech packet when the last clip ends. Blocked (muted, away, no
// talk power, non-Opus channel, microphone starting): clips play locally
// only, nothing is sent. Deafened, whispering or disconnected: nothing plays.
import {limit, LIMIT_RANGE} from './noise-filter.js'
import {hotkeys} from './hotkeys.js'
import {LoudnessMeter, analyze, gainFor} from './loudness.js'

export const STORE='soundstage.soundboard.v1'
export const DEFAULTS=Object.freeze({broadcast:70, monitor:50, cooldownMs:1000, maxOverlap:2, autoLevel:true})
export const COOLDOWNS=Object.freeze([0,1000,3000,5000])
export const SHORT_MS=60000
export const CACHE_BYTES=96*1024*1024
export const RAMP_MS=15
export const SLOTS=24
export const REASONS=Object.freeze({
  disconnected:'Connect to a server to play clips.',
  deafened:'Undeafen to play clips.',
  whispering:'Clips stop while you whisper.',
  muted:'Unmute to play to the channel. Clips play only for you.',
  micOff:'Your microphone is starting. Clips play only for you.',
  away:'You are away, so the server does not relay your audio. Clips play only for you.',
  codec:'This channel does not use Opus voice. Clips play only for you.',
  talkPower:'This channel needs talk power. Others won’t hear clips; they play only for you.',
})
// Reasons that still allow a local preview (monitor only, 0 packets).
const PREVIEW=new Set(['muted','micOff','away','codec','talkPower'])
// Longest part of a long clip measured for auto-level (4x speed pass).
const LONG_MEASURE_MS=5*60000
const MONO={channelCount:1,channelCountMode:'explicit',channelInterpretation:'speakers'}

function readSettings(){
  let saved=null
  try { saved=JSON.parse(localStorage.getItem(STORE) ?? 'null') } catch { /* defaults */ }
  return cleanSettings(saved?.v===1 ? saved : {})
}
// Field by field: an invalid value keeps the base (the current setting, or the default).
function cleanSettings(v,base=DEFAULTS){
  const int=(x,min,max,d)=>Number.isInteger(x) && x>=min && x<=max ? x : d
  return {broadcast:int(v.broadcast,0,100,base.broadcast), monitor:int(v.monitor,0,100,base.monitor),
    cooldownMs:COOLDOWNS.includes(v.cooldownMs) ? v.cooldownMs : base.cooldownMs, maxOverlap:int(v.maxOverlap,1,4,base.maxOverlap),
    autoLevel:typeof v.autoLevel==='boolean' ? v.autoLevel : base.autoLevel}
}
let curve
function limiterCurve(){
  if(!curve){
    const n=16385
    curve=new Float32Array(n)
    for(let i=0;i<n;i++) curve[i]=limit((i/(n-1)*2-1)*LIMIT_RANGE)
  }
  return curve
}
const wait=ms=>new Promise(r=>setTimeout(r,ms))

// Decode to one 48 kHz channel (what the soundboard sends).
export async function decodeMono(bytes){
  const ctx=new OfflineAudioContext({numberOfChannels:1,length:1,sampleRate:48000})
  const copy=bytes.slice().buffer
  const decoded=await ctx.decodeAudioData(copy)
  if(!decoded.length) throw new Error('empty')
  if(decoded.numberOfChannels===1) return decoded
  const out=new AudioBuffer({numberOfChannels:1,length:decoded.length,sampleRate:48000}), mono=out.getChannelData(0), n=decoded.numberOfChannels
  for(let c=0;c<n;c++){ const d=decoded.getChannelData(c); for(let i=0;i<d.length;i++) mono[i]+=d[i]/n }
  return out
}
// Duration from the media element's metadata: seconds, null (unknown /
// infinite) or false (cannot be played at all).
function probeDuration(url){
  return new Promise(resolve=>{
    const el=new Audio()
    const done=v=>{ clearTimeout(timer); el.onloadedmetadata=el.onerror=null; el.removeAttribute('src'); el.load(); resolve(v) }
    const timer=setTimeout(()=>done(null),10000)
    el.preload='metadata'
    el.onloadedmetadata=()=>done(Number.isFinite(el.duration) && el.duration>0 ? el.duration : null)
    el.onerror=()=>done(false)
    el.src=url
  })
}
// Loudness of a long clip without a full decode: the element plays at 4x
// (pitch kept) into a silent context (no output device) through the
// 'soundboard-loudness' worklet, up to LONG_MEASURE_MS of content.
async function measureLong(url){
  const ctx=new AudioContext({sampleRate:48000,latencyHint:'playback',sinkId:{type:'none'}})
  const el=new Audio()
  try {
    await ctx.audioWorklet.addModule(new URL('./loudness.js',import.meta.url).href)
    const node=new AudioWorkletNode(ctx,'soundboard-loudness',{numberOfInputs:1,numberOfOutputs:1,...MONO})
    const subs=[]; let peak=0
    node.port.onmessage=({data})=>{ subs.push(...data.subs); peak=Math.max(peak,data.peak) }
    el.src=url; el.preservesPitch=true; el.playbackRate=4
    const src=new MediaElementAudioSourceNode(ctx,{mediaElement:el})
    src.connect(node).connect(ctx.destination)
    await ctx.resume().catch(()=>{})
    await el.play()
    const until=performance.now()+LONG_MEASURE_MS/4+5000
    await new Promise(resolve=>{
      const check=setInterval(()=>{ if(el.ended || el.currentTime*1000>=LONG_MEASURE_MS || performance.now()>until){ clearInterval(check); resolve() } },100)
      el.onended=()=>{ clearInterval(check); resolve() }
    })
    el.pause()
    node.port.postMessage('flush')
    await wait(150)
    const lufs=LoudnessMeter.integrate(subs)
    return {lufs:lufs===null ? null : Math.round(lufs*100)/100, peak}
  } finally {
    el.pause(); el.removeAttribute('src'); el.load()
    await ctx.close().catch(()=>{})
  }
}

export function createSoundboardEngine({api=globalThis.stage, voice=()=>null, state=null, whisper=null, whispering=null, canTalk=null}={}){
  let lib={clips:[], categories:[], usage:{clips:0,bytes:0}, limits:null}
  let settings=readSettings()
  const listeners=new Map()
  const emit=(name,value)=>{ for(const fn of [...(listeners.get(name) ?? [])]) { try { fn(value) } catch { /* one listener never blocks the rest */ } } }
  // Decoded clips (AudioBuffer) and long clips (blob: URL), LRU by bytes.
  const cache=new Map()
  let cacheBytes=0
  const plays=new Map()
  let seq=0, lastStart=-Infinity, graph=null, board=null, snap=null, timer=null, period=0, ticks=0, reason, destroyed=false
  let liveState=null, ended=true
  const stats={plays:0, sent:0, local:0, refused:0, cooldown:0, replaced:0, stopped:0, autoStops:{}}
  const unsubs=[]

  // ---------- state ----------
  api?.listen?.((kind,value)=>{
    if(destroyed) return
    if(kind==='state'){ liveState=value; ended=false; queueMicrotask(watch) }
    else if(kind==='ended'){ liveState=null; ended=true; queueMicrotask(watch) }
  })
  const now=()=>{
    let v=null, s=null
    try { v=voice?.() ?? null } catch { v=null }
    try { s=state ? state() : liveState } catch { s=null }
    return {v,s}
  }
  function isWhispering(){
    try {
      if(typeof whispering==='function') return !!whispering()
      if((whisper?.()?.holds?.length ?? 0)>0) return true
    } catch { /* fall back to the page's whisper banner state */ }
    return !!globalThis.document?.body?.classList.contains('whispering')
  }
  function reasonOf(v,s){
    if(!v || v.closed || !s || ended && !state) return 'disconnected'
    if(v.deaf) return 'deafened'
    if(isWhispering()) return 'whispering'
    if(v.muted) return 'muted'
    if(!v.capture || !v.encoder || !v.live) return 'micOff'
    const ch=s.channels?.find(c=>c.id===s.channel), me=s.people?.find(p=>p.id===s.self)
    if(me?.isAway) return 'away'
    if(!ch || (ch.codec!==4 && ch.codec!==5)) return 'codec'
    const needed=Number(ch.neededTalkPower) || 0
    if(needed>0 && !me?.isTalker){
      let ok=Number.isFinite(me?.talkPower) && me.talkPower>=needed
      if(typeof canTalk==='function') { try { ok=canTalk(s)===true } catch { ok=false } }
      if(!ok) return 'talkPower'
    }
    return null
  }
  function setReason(next){
    if(next===reason) return
    reason=next
    emit('blockedReason',{reason:next ?? null, message:next ? REASONS[next] : '', preview:!!next && PREVIEW.has(next)})
  }

  // ---------- graph ----------
  const tap={changed:()=>{ if(!destroyed) queueMicrotask(watch) }, sending:()=>{}}
  let tapped=null
  function attachTap(v){
    if(tapped===v) return
    if(tapped) tapped.taps?.delete(tap)
    tapped=v
    v?.taps?.add(tap)
  }
  function graphFor(v){
    if(graph?.voice===v && graph.ctx===v.ctx && v.ctx.state!=='closed') return graph
    dropGraph()
    const ctx=v.ctx
    const bus=new GainNode(ctx,{...MONO,gain:settings.broadcast/100})
    const monitor=new GainNode(ctx,{...MONO,gain:settings.monitor/100})
    const range=new GainNode(ctx,{...MONO,gain:1/LIMIT_RANGE})
    const shaper=new WaveShaperNode(ctx,{curve:limiterCurve(),oversample:'none'})
    monitor.connect(range).connect(shaper).connect(ctx.destination)
    graph={voice:v,ctx,bus,monitor,range,shaper}
    attachTap(v)
    return graph
  }
  function dropGraph(){
    const g=graph
    graph=null
    boardOff()
    if(!g) return
    for(const n of [g.bus,g.monitor,g.range,g.shaper]) { try { n.disconnect() } catch { /* closed context */ } }
  }
  // The Voice.board seam: set while a transmitted clip plays, null when idle.
  // Voice.frame reads `active` once per 20 ms frame. It follows the audio
  // render clock, not a timer: a stopping clip stops counting as soon as the
  // context has rendered its 15 ms fade, so the next frame closes transmit
  // with one end-of-speech packet even when the device renders in 40 ms bursts.
  const txActive=()=>{
    for(const p of plays.values()) if(p.tx && !p.done && !(p.stopping && p.ctx.currentTime>=p.rampEnd)) return true
    return false
  }
  function boardOn(v,g){
    if(!board || board.input!==g.bus) board={get active(){ return txActive() }, allowed:false, input:g.bus}
    board.allowed=reasonOf(v,now().s)===null
    if(v.board!==board) v.board=board
  }
  function boardOff(){
    const b=board
    if(!b) return
    b.allowed=false
    board=null
    const v=graph?.voice ?? tapped
    if(v && v.board===b) v.board=null
  }

  // ---------- media ----------
  function cachePut(id,media){
    cacheDrop(id)
    cache.set(id,media); cacheBytes+=media.size
    for(const [key,m] of cache){
      if(cacheBytes<=CACHE_BYTES || cache.size<=1) break
      if(key===id || m.uses>0) continue
      cacheDrop(key)
    }
  }
  function cacheDrop(id){
    const m=cache.get(id)
    if(!m) return
    cache.delete(id); cacheBytes-=m.size
    if(m.url && !m.uses) URL.revokeObjectURL(m.url)
    else if(m.url) m.revoke=true
  }
  function release(m){
    if(!m) return
    m.uses=Math.max(0,m.uses-1)
    if(!m.uses && m.revoke) URL.revokeObjectURL(m.url)
  }
  async function readBytes(id){
    const r=await api.soundboard('read',id)
    if(r?.error || !(r?.value?.bytes instanceof Uint8Array)) throw new Error(r?.error || 'That clip could not be read.')
    return r.value
  }
  // Decode metadata of one clip: {buffer?, report}. Throws when it does not decode.
  async function inspect(clip,{bytes,mime}){
    const url=URL.createObjectURL(new Blob([bytes],{type:mime}))
    try {
      const seconds=await probeDuration(url)
      if(seconds===false) throw new Error('undecodable')
      if(seconds===null ? bytes.length<=8*1024*1024 : seconds*1000<=SHORT_MS+250){
        const buffer=await decodeMono(bytes)
        const a=analyze(buffer)
        return {buffer, report:{durationMs:a.durationMs, loudness:a.lufs, peak:Math.round(a.peak*1000)/1000, lufsGain:a.gainDb}}
      }
      if(seconds===null) throw new Error('unknown length')
      const m=await measureLong(url).catch(()=>({lufs:null,peak:null}))
      return {report:{durationMs:Math.round(seconds*1000), loudness:m.lufs, peak:m.peak===null ? null : Math.round(m.peak*1000)/1000, lufsGain:gainFor(m.lufs)}}
    } finally { URL.revokeObjectURL(url) }
  }
  function setClip(view){
    const i=lib.clips.findIndex(c=>c.id===view.id)
    if(i>=0){ lib.clips[i]=view; emit('clips',library()) }
  }
  // Analyse a clip main has not analysed yet; reject it (withdrawn) if fresh and undecodable.
  async function analyseNew(clip,{reject=false}={}){
    let got
    try { got=await readBytes(clip.id) } catch (e) { return {error:e.message} }
    let result
    try { result=await inspect(clip,got) }
    catch {
      if(reject){ const r=await api.soundboard('read',{id:clip.id,reject:true}); if(r?.value) setLib(r.value) }
      return {error:'That file is not a playable sound.'}
    }
    const r=await api.soundboard('read',{id:clip.id,report:result.report})
    const view=r?.value ?? {...clip,...result.report,analyzed:true}
    setClip(view)
    if(result.buffer && view.durationMs<=SHORT_MS) cachePut(clip.id,{kind:'buffer',buffer:result.buffer,size:result.buffer.length*4,uses:0})
    return {clip:view}
  }
  async function mediaFor(clip){
    const hit=cache.get(clip.id)
    if(hit){ cache.delete(clip.id); cache.set(clip.id,hit); return hit }
    if(!clip.analyzed){
      const a=await analyseNew(clip)
      if(a.error) throw new Error(a.error)
      clip=a.clip
      const again=cache.get(clip.id)
      if(again) return again
    }
    const got=await readBytes(clip.id)
    let media
    if(clip.durationMs<=SHORT_MS){ const buffer=await decodeMono(got.bytes); media={kind:'buffer',buffer,size:buffer.length*4,uses:0} }
    else media={kind:'element',url:URL.createObjectURL(new Blob([got.bytes],{type:got.mime})),size:got.bytes.length,uses:0}
    cachePut(clip.id,media)
    return media
  }

  // ---------- playback ----------
  const levelOf=clip=>(clip.volume ?? 100)/100*(settings.autoLevel && Number.isFinite(clip.lufsGain) ? 10**(clip.lufsGain/20) : 1)
  const playingView=()=>[...plays.values()].map(p=>({playId:p.playId, id:p.id, name:p.name, tx:p.tx, startedAt:p.startedAt, durationMs:p.lengthMs, stopping:p.stopping}))
  function position(p){
    const ms=p.el ? p.el.currentTime*1000-p.offsetMs : (p.ctx.currentTime-p.startCtx)*1000
    return Math.max(0,Math.min(p.lengthMs ?? Infinity,ms))
  }
  async function play(id,{local=false}={}){
    if(destroyed) return {error:'Unavailable'}
    const clip=lib.clips.find(c=>c.id===id)
    if(!clip) return {error:'That clip is no longer in your soundboard.'}
    let {v,s}=now(), why=reasonOf(v,s)
    setReason(why)
    if(why && !PREVIEW.has(why)){ stats.refused++; return {error:REASONS[why], reason:why} }
    const t=performance.now()
    if(settings.cooldownMs && t-lastStart<settings.cooldownMs){ stats.cooldown++; return {error:'Wait a moment before the next clip.', reason:'cooldown', retryInMs:Math.ceil(settings.cooldownMs-(t-lastStart))} }
    lastStart=t
    let media
    try { media=await mediaFor(clip) }
    catch (e) { emit('error',{id, message:e.message}); return {error:e.message} }
    // Decoding may take a moment: decide with the state as it is now.
    ;({v,s}=now()); why=reasonOf(v,s)
    setReason(why)
    if(destroyed || why && !PREVIEW.has(why)){ stats.refused++; return {error:REASONS[why] ?? 'Unavailable', reason:why} }
    const latest=lib.clips.find(c=>c.id===id) ?? clip
    const tx=!local && why===null
    // Don't overlap itself: a retrigger replaces the running instance.
    if(latest.noOverlap) for(const p of plays.values()) if(p.id===id && !p.stopping) stop(p,'retrigger')
    // Overlap cap: the oldest running clips make room.
    const running=[...plays.values()].filter(p=>!p.stopping)
    for(let i=0;i<=running.length-settings.maxOverlap;i++){ stats.replaced++; stop(running[i],'replaced') }
    const g=graphFor(v), ctx=g.ctx
    if(!snap) snap=keyOf(v,s)
    const gain=new GainNode(ctx,{...MONO,gain:levelOf(latest)}), fade=new GainNode(ctx,{...MONO,gain:1})
    gain.connect(fade); fade.connect(g.monitor)
    if(tx) fade.connect(g.bus)
    const startMs=latest.trim?.startMs ?? 0, endMs=latest.trim?.endMs ?? null
    const total=latest.durationMs ?? (media.buffer ? media.buffer.duration*1000 : null)
    const lengthMs=total===null ? null : Math.max(0,(endMs ?? total)-startMs)
    const p={playId:++seq, id, name:latest.name, tx, media, gain, fade, ctx, offsetMs:startMs, lengthMs, startedAt:Date.now(), stopping:false, done:false}
    media.uses++
    plays.set(p.playId,p)
    try {
      if(media.kind==='buffer'){
        const node=p.node=new AudioBufferSourceNode(ctx,{buffer:media.buffer})
        node.connect(gain)
        node.onended=()=>finish(p,'ended')
        p.startCtx=ctx.currentTime
        node.start(p.startCtx,Math.min(startMs/1000,media.buffer.duration),lengthMs===null ? undefined : lengthMs/1000)
      } else {
        const el=p.el=new Audio()
        el.preload='auto'; el.src=media.url
        el.currentTime=startMs/1000
        p.node=new MediaElementAudioSourceNode(ctx,{mediaElement:el})
        p.node.connect(gain)
        el.onended=()=>finish(p,'ended')
        el.onerror=()=>finish(p,'error')
        await el.play()
        if(p.done) return {playId:p.playId, tx, ended:true}
        if(lengthMs!==null && endMs!==null) p.endTimer=setInterval(()=>{ if(el.currentTime*1000>=endMs) stop(p,'ended') },20)
      }
    } catch {
      finish(p,'error')
      emit('error',{id, message:'That clip could not be played.'})
      return {error:'That clip could not be played.'}
    }
    stats.plays++; if(tx) stats.sent++; else stats.local++
    if(tx) boardOn(v,g)
    emit('playing',playingView())
    schedule()
    return {playId:p.playId, tx, reason:why ?? null}
  }
  // Fade out over RAMP_MS, then stop and release.
  function stop(p,why='stopped'){
    if(!p || p.stopping || p.done) return
    p.stopping=true
    const t=p.ctx.currentTime, end=p.rampEnd=t+RAMP_MS/1000
    try {
      p.fade.gain.cancelScheduledValues(t)
      p.fade.gain.setValueAtTime(p.fade.gain.value,t)
      p.fade.gain.linearRampToValueAtTime(0,end)
      if(p.node instanceof AudioBufferSourceNode) p.node.stop(end+0.005)
    } catch { /* closed context */ }
    stats.stopped++
    setTimeout(()=>finish(p,why),RAMP_MS)
    emit('playing',playingView())
  }
  function finish(p,why){
    if(p.done) return
    p.done=true
    clearInterval(p.endTimer)
    plays.delete(p.playId)
    try { p.node?.disconnect(); p.gain.disconnect(); p.fade.disconnect() } catch { /* closed context */ }
    if(p.node instanceof AudioBufferSourceNode) { p.node.onended=null; try { p.node.stop() } catch { /* not started or already stopped */ } }
    if(p.el){ p.el.onended=p.el.onerror=null; p.el.pause(); p.el.removeAttribute('src'); p.el.load() }
    release(p.media)
    if(![...plays.values()].some(x=>x.tx && !x.done)) boardOff()
    if(!plays.size) snap=null
    emit('playing',playingView())
    if(why==='error') emit('error',{id:p.id, message:'That clip stopped unexpectedly.'})
    schedule()
  }
  function stopAll(why='user'){
    const list=[...plays.values()]
    if(why!=='user') stats.autoStops[why]=(stats.autoStops[why] ?? 0)+list.length
    for(const p of list) stop(p,why)
    return wait(list.length ? RAMP_MS+5 : 0)
  }

  // ---------- watch: gating, auto-stop, progress ----------
  const keyOf=(v,s)=>({v, ctx:v?.ctx, muted:!!v?.muted, deaf:!!v?.deaf, channel:s?.channel ?? null, whisper:isWhispering(), closed:!v || !!v.closed || (ended && !state)})
  function causeOf(a,b){
    if(a.v!==b.v || b.closed) return 'disconnect'
    if(b.deaf && !a.deaf) return 'deafen'
    if(b.whisper && !a.whisper) return 'whisper'
    if(a.muted!==b.muted) return b.muted ? 'mute' : 'unmute'
    if(a.channel!==b.channel) return 'channel'
    if(a.ctx!==b.ctx) return 'device'
    return null
  }
  function watch(){
    if(destroyed) return
    const {v,s}=now(), why=reasonOf(v,s)
    setReason(why)
    if(plays.size && snap){
      const cause=causeOf(snap,keyOf(v,s))
      if(cause){ snap=null; void stopAll(cause) }
    }
    if(board) board.allowed=why===null
    if(graph && (graph.voice!==v || graph.ctx!==v?.ctx || graph.ctx.state==='closed') && !plays.size) dropGraph()
    if(tapped && tapped!==v && !plays.size){ tapped.taps?.delete(tap); tapped=null }
  }
  function schedule(){
    const want=plays.size || board ? 50 : (listeners.get('blockedReason')?.size ? 250 : 0)
    if(want===period) return
    clearInterval(timer); timer=null; period=want
    if(want) timer=setInterval(()=>{
      watch()
      if(plays.size && ++ticks%2===0) emit('progress',[...plays.values()].map(p=>({playId:p.playId, id:p.id, positionMs:Math.round(position(p)), durationMs:p.lengthMs})))
    },want)
  }

  // ---------- library ----------
  function library(){ return {clips:lib.clips.map(c=>({...c, trim:{...c.trim}})), categories:[...lib.categories], usage:{...lib.usage}, limits:lib.limits && {...lib.limits}} }
  function setLib(value){
    if(!value || !Array.isArray(value.clips)) return
    lib={clips:value.clips, categories:value.categories ?? [], usage:value.usage ?? {clips:value.clips.length,bytes:0}, limits:value.limits ?? null}
    const ids=new Set(lib.clips.map(c=>c.id))
    for(const id of [...cache.keys()]) if(!ids.has(id)) cacheDrop(id)
    emit('clips',library())
  }
  async function refresh(){
    const r=await api.soundboard('list')
    const value=r?.value ?? (Array.isArray(r?.clips) ? r : null)
    if(value) setLib(value)
    return r?.error ? r : {value:library()}
  }
  // After import/drop: decode-check every new clip (withdrawn if it fails).
  async function added(request){
    const r=await request
    if(r?.error || !r?.value) return r ?? {error:'Unavailable'}
    setLib(r.value)
    const ok=[], refused=[...(r.value.refused ?? [])]
    for(const c of r.value.added ?? []){
      const a=await analyseNew(c,{reject:true})
      if(a.error) refused.push({name:c.name, error:a.error})
      else ok.push(a.clip)
    }
    await refresh()
    return {value:{added:ok, refused}}
  }
  const libraryOp=(op,arg)=>api.soundboard(op,arg).then(r=>{ if(r?.value?.clips) setLib(r.value); return r })

  for(let n=1;n<=SLOTS;n++) unsubs.push(hotkeys.on(`sb:${n}`,()=>void engine.playSlot(n)))
  unsubs.push(hotkeys.on('sbStop',()=>void stopAll('user')))

  const engine={
    on(name,fn){
      if(typeof fn!=='function') return ()=>{}
      if(!listeners.has(name)) listeners.set(name,new Set())
      listeners.get(name).add(fn)
      if(name==='blockedReason'){ schedule(); queueMicrotask(watch) }
      return ()=>{ listeners.get(name)?.delete(fn); schedule() }
    },
    refresh,
    get clips(){ return library().clips },
    get categories(){ return [...lib.categories] },
    get library(){ return library() },
    play,
    playSlot(n){
      const clip=lib.clips.find(c=>c.hotkey===`sb:${n}`)
      return clip ? play(clip.id) : Promise.resolve({error:`Soundboard slot ${n} is empty.`})
    },
    stop(ref){
      for(const p of [...plays.values()]) if(p.playId===ref || p.id===ref) stop(p,'user')
      return wait(RAMP_MS+5)
    },
    stopAll:()=>stopAll('user'),
    get playing(){ return playingView() },
    get blockedReason(){ const {v,s}=now(), why=reasonOf(v,s); setReason(why); return why ?? null },
    get settings(){ return {...settings} },
    set(changes={}){
      const next=cleanSettings({...settings,...changes},settings)
      if(JSON.stringify(next)===JSON.stringify(settings)) return {...settings}
      const level=next.autoLevel!==settings.autoLevel
      settings=next
      try { localStorage.setItem(STORE,JSON.stringify({v:1,...settings})) } catch { /* this run only */ }
      if(graph){
        // Smooth while clips play; exact at once when idle.
        const t=graph.ctx.currentTime
        for(const [param,value] of [[graph.bus.gain,settings.broadcast/100],[graph.monitor.gain,settings.monitor/100]]){
          param.cancelScheduledValues(t)
          if(plays.size) param.setTargetAtTime(value,t,0.015)
          else param.value=value
        }
      }
      if(level) for(const p of plays.values()){ const c=lib.clips.find(x=>x.id===p.id); if(c && !p.stopping) p.gain.gain.setTargetAtTime(levelOf(c),p.ctx.currentTime,0.015) }
      emit('settings',{...settings})
      return {...settings}
    },
    get stats(){ return structuredClone({...stats, cachedClips:cache.size, cacheBytes, playing:plays.size, boardActive:!!board && txActive()}) },
    // Library operations (the gesture-gated ones call the preload synchronously).
    import(){ return added(api.soundboard('import')) },
    drop(){ return added(api.soundboard('drop')) },
    update(id,fields={}){ return libraryOp('update',{...fields,id}) },
    reorder(ids){ return libraryOp('update',{order:[...ids]}) },
    setCategories(names){ return libraryOp('update',{categories:[...names]}) },
    remove(id){
      for(const p of [...plays.values()]) if(p.id===id) stop(p,'deleted')
      return libraryOp('delete',id)
    },
    export(id){ return api.soundboard('export',id) },
    reveal(id){ return api.soundboard('reveal',id) },
    destroy(){
      if(destroyed) return
      void stopAll('user')
      destroyed=true
      for(const off of unsubs) off()
      clearInterval(timer); timer=null; period=0
      setTimeout(()=>{ dropGraph(); if(tapped) tapped.taps?.delete(tap); tapped=null; for(const id of [...cache.keys()]) cacheDrop(id) },RAMP_MS+10)
      listeners.clear()
    },
  }
  return engine
}
