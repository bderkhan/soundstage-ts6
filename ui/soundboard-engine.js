// Local soundboard engine (no UI): the sound library (soundboard.mjs over the
// preload 'soundboard' namespace), decoding/caching, playback into the call
// and the local monitor, spam/panic controls and gating. The Sound Deck
// (ui/deck/actions.js) and ui/soundboard.js mount on this API; it renders
// nothing itself.
//
//   const board=createSoundboardEngine({api:window.stage, voice:()=>voice,
//     state:()=>state, whisper:()=>whisper})
//   board.on('clips'|'playing'|'progress'|'reason'|'blockedReason'|'settings'|'error', fn) -> off()
//     'reason' tells the same as 'blockedReason' without its 250 ms check.
//   board.refresh() · board.clips · board.categories
//   board.play(id[, {pad}])      to the channel, or only here when it can't
//   board.play(id, {local:true}) Play for me: never sent, one at a time
//   board.stop(playId|clipId) · board.stopAll()
//   board.settings · board.set({broadcast, monitor, cooldownMs, maxOverlap, autoLevel})
//   board.blockedReason · board.playing · board.cooldownUntil · board.stats
//   board.analyse(ids) · board.measure(id) · board.warm(ids)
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
// only, nothing is sent. Deafened or whispering: nothing plays. Without a
// connection there is no voice context: a small context of our own on the
// chosen speakers plays the sound here, and closes when it has been quiet.
import {limit, LIMIT_RANGE} from './noise-filter.js'
import {hotkeys} from './hotkeys.js'
import {output} from './output.js'
import {LoudnessMeter, gainFor} from './loudness.js'

export const STORE='soundstage.soundboard.v1'
export const DEFAULTS=Object.freeze({broadcast:70, monitor:50, cooldownMs:1000, maxOverlap:2, autoLevel:true})
export const COOLDOWNS=Object.freeze([0,1000,3000,5000])
export const SHORT_MS=60000
export const CACHE_BYTES=96*1024*1024
export const RAMP_MS=15
// Bars in a sound's stored waveform.
export const PEAKS=22
// In the order they are shown when several apply (Design's words).
export const REASONS=Object.freeze({
  deafened:'Deafened. Sounds are paused.',
  whispering:'Whispering. Sounds are paused.',
  disconnected:'Not connected. Only you hear sounds.',
  lost:'Lost the connection. Only you hear sounds.',
  novoice:'Not in voice. Only you hear sounds.',
  muted:'Muted. Only you hear sounds.',
  away:'Away. Only you hear sounds.',
  talkPower:'You can’t talk in this channel. Only you hear sounds.',
  micOff:'Your mic is starting. Only you hear sounds.',
  codec:'This channel can’t carry sounds. Only you hear them.',
})
// These two stop every sound; with any other reason it plays only here.
const PAUSED=new Set(['deafened','whispering'])
// How long our own context (no connection) waits for the next sound.
const OWN_IDLE_MS=3000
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
// Between slices of measuring: voice frames and everything else go first.
const rest=()=>globalThis.scheduler?.postTask ? scheduler.postTask(()=>{},{priority:'background'}) : wait(0)
const SLICE=24000
// Mean squares in time order -> 22 bars, the loudest one 100.
function barsOf(energy){
  const n=energy.length, bars=[]
  for(let b=0;b<PEAKS;b++){
    const from=Math.min(Math.floor(b*n/PEAKS),Math.max(0,n-1)), to=Math.max(from+1,Math.floor((b+1)*n/PEAKS))
    let sum=0, count=0
    for(let i=from;i<to && i<n;i++){ sum+=energy[i]; count++ }
    bars.push(count ? Math.sqrt(sum/count) : 0)
  }
  const top=Math.max(...bars)
  return bars.map(v=>top>0 ? Math.round(v/top*100) : 0)
}
// Loudness, peak and waveform of a decoded mono sound, in short slices.
async function measure(buffer){
  const data=buffer.getChannelData(0), meter=new LoudnessMeter(buffer.sampleRate), hop=Math.max(1,Math.ceil(data.length/(PEAKS*8))), energy=[]
  let acc=0, n=0
  for(let at=0;at<data.length;at+=SLICE){
    const part=data.subarray(at,at+SLICE)
    meter.push(part)
    for(let i=0;i<part.length;i++){ acc+=part[i]*part[i]; if(++n===hop){ energy.push(acc/hop); acc=0; n=0 } }
    if(at%(SLICE*8)===0) await rest()
  }
  if(n) energy.push(acc/n)
  const {lufs,peak}=meter.result()
  return {lufs, peak, peaks:barsOf(energy)}
}
// The same for a long sound, decoded piece by piece and never held whole.
// null when this decoder can't read it (measureLong then listens to it).
async function measureStream(blob){
  const MB=await import('./vendor/mediabunny/mediabunny.min.mjs')
  const input=new MB.Input({source:new MB.BlobSource(blob),formats:MB.ALL_FORMATS})
  try {
    const track=await input.getPrimaryAudioTrack()
    if(!track || !await track.canDecode()) return null
    let meter=null, energy=[], acc=0, n=0, hop=0, worked=performance.now()
    for await (const piece of new MB.AudioSampleSink(track).samples()){
      const mono=new Float32Array(piece.numberOfFrames), plane=new Float32Array(piece.numberOfFrames), channels=piece.numberOfChannels
      for(let c=0;c<channels;c++){ piece.copyTo(plane,{planeIndex:c,format:'f32-planar'}); for(let i=0;i<mono.length;i++) mono[i]+=plane[i]/channels }
      if(!meter){ meter=new LoudnessMeter(piece.sampleRate); hop=meter.hop }
      piece.close()
      meter.push(mono)
      for(let i=0;i<mono.length;i++){ acc+=mono[i]*mono[i]; if(++n===hop){ energy.push(acc/hop); acc=0; n=0 } }
      if(performance.now()-worked>4){ await rest(); worked=performance.now() }
    }
    if(!meter) return null
    if(n) energy.push(acc/n)
    const {lufs,peak}=meter.result()
    return {lufs, peak, peaks:barsOf(energy)}
  } finally { input.dispose?.() }
}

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
    return {lufs:lufs===null ? null : Math.round(lufs*100)/100, peak, peaks:barsOf(subs)}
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
  let seq=0, lastStart=-Infinity, startedAt=0, graph=null, board=null, snap=null, timer=null, period=0, ticks=0, reason, destroyed=false
  let liveState=null, ended=true, lost=false
  // Our own context while there is no connection: {ctx, sink}.
  let own=null, ownIdle=0, refreshing=null, again=false, warming=0
  const stats={plays:0, sent:0, local:0, refused:0, cooldown:0, replaced:0, stopped:0, autoStops:{}}
  const unsubs=[]

  // ---------- state ----------
  api?.listen?.((kind,value)=>{
    if(destroyed) return
    if(kind==='state'){ liveState=value; ended=lost=false; queueMicrotask(watch) }
    // A cause other than 'left' means it dropped by itself.
    else if(kind==='ended'){ liveState=null; ended=true; lost=!!value?.cause && value.cause!=='left'; queueMicrotask(watch) }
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
    if(!v || v.closed || !s || ended && !state) return lost ? 'lost' : 'disconnected'
    if(v.deaf) return 'deafened'
    if(isWhispering()) return 'whispering'
    if(v.muted) return s.browsing ? 'novoice' : 'muted'
    const ch=s.channels?.find(c=>c.id===s.channel), me=s.people?.find(p=>p.id===s.self)
    if(me?.isAway) return 'away'
    if(needsTalkPower(s,ch,me)) return 'talkPower'
    if(!v.capture || !v.encoder || !v.live) return 'micOff'
    if(!ch || (ch.codec!==4 && ch.codec!==5)) return 'codec'
    return null
  }
  function needsTalkPower(s,ch,me){
    const needed=Number(ch?.neededTalkPower) || 0
    if(!(needed>0) || me?.isTalker) return false
    if(typeof canTalk==='function') { try { return canTalk(s)!==true } catch { return true } }
    return !(Number.isFinite(me?.talkPower) && me.talkPower>=needed)
  }
  function setReason(next){
    if(next===reason) return
    reason=next
    const value={reason:next ?? null, message:next ? REASONS[next] : '', preview:!!next && !PAUSED.has(next)}
    emit('blockedReason',value); emit('reason',value)
    // Away, say, holds a sound back without stopping it: it isn't on air then.
    if(plays.size) emit('playing',playingView())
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
    const ctx=v ? v.ctx : ownContext()
    if(graph?.voice===v && graph.ctx===ctx && ctx.state!=='closed') return graph
    dropGraph()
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
  // Not connected: the chosen speakers, opened for the sound and let go after.
  function ownContext(){
    clearTimeout(ownIdle)
    const sink=output.chosen.id
    if(own && (own.sink!==sink || own.ctx.state==='closed')) closeOwn()
    if(!own){
      const ctx=new AudioContext({sampleRate:48000,latencyHint:'interactive',...(sink ? {sinkId:sink} : {})})
      own={ctx,sink}
      // Never moved to other speakers: an unusable device ends the sound.
      ctx.onerror=()=>{ if(own?.ctx===ctx) closeOwn() }
    }
    if(own.ctx.state==='suspended') own.ctx.resume().catch(()=>{})
    return own.ctx
  }
  function closeOwn(){
    clearTimeout(ownIdle)
    const o=own
    own=null
    if(!o) return
    for(const p of [...plays.values()]) if(p.ctx===o.ctx) finish(p,'device')
    if(graph?.ctx===o.ctx) dropGraph()
    o.ctx.close().catch(()=>{})
  }
  unsubs.push(output.watch(()=>{ if(own && (output.paused || output.chosen.id!==own.sink)) closeOwn() }))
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
    if(r?.error || !(r?.value?.bytes instanceof Uint8Array)) throw Object.assign(new Error(r?.error || 'That sound could not be read.'),{missing:true})
    return r.value
  }
  // What one sound is: {buffer?, report}. Throws when it does not decode.
  async function inspect({bytes,mime}){
    const blob=new Blob([bytes],{type:mime}), url=URL.createObjectURL(blob)
    try {
      const seconds=await probeDuration(url)
      if(seconds===false) throw new Error('undecodable')
      let buffer=null, m
      if(seconds===null ? bytes.length<=8*1024*1024 : seconds*1000<=SHORT_MS+250){ buffer=await decodeMono(bytes); m=await measure(buffer) }
      else if(seconds===null) throw new Error('unknown length')
      else m=await measureStream(blob).catch(()=>null) ?? await measureLong(url).catch(()=>({lufs:null,peak:null}))
      return {buffer, report:{durationMs:Math.max(1,Math.round((buffer ? buffer.duration : seconds)*1000)), loudness:m.lufs,
        peak:m.peak===null ? null : Math.round(m.peak*1000)/1000, lufsGain:gainFor(m.lufs), ...(m.peaks ? {peaks:m.peaks} : {})}}
    } finally { URL.revokeObjectURL(url) }
  }
  function setClip(view){
    const i=lib.clips.findIndex(c=>c.id===view.id)
    if(i>=0){ lib.clips[i]=view; emit('clips',library()) }
  }
  // Measures a sound main has no figures for yet; a new one that does not
  // decode is withdrawn.
  async function analyseNew(clip,{reject=false}={}){
    let got
    try { got=await readBytes(clip.id) } catch (e) { return {error:e.message, missing:true} }
    let result
    try { result=await inspect(got) }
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
  // New files the deck just stored: {ok:[id], refused:[{name,reason}]}.
  async function analyse(ids){
    await refresh()
    const ok=[], refused=[]
    for(const id of ids){
      const clip=find(id)
      if(!clip){ refused.push({name:'Sound',reason:'That sound could not be read.'}); continue }
      const a=clip.analyzed ? {clip} : await analyseNew(clip,{reject:true})
      if(a.error) refused.push({name:clip.name,reason:a.error}); else ok.push(id)
    }
    return {ok,refused}
  }
  // A sound from before waveforms were kept, or one whose file was replaced.
  async function measureOld(id){
    const clip=find(id)
    if(!clip || clip.analyzed && clip.peaks?.length===PEAKS) return true
    const a=await analyseNew(clip)
    return !a.error && find(id)?.peaks?.length===PEAKS
  }
  // Decodes short sounds before they are pressed, most wanted first, one at a
  // time, and leaves a quarter of the cache for the ones that are played.
  async function warm(ids){
    const turn=++warming
    for(const id of ids){
      const clip=find(id)
      if(!clip?.analyzed || clip.durationMs>SHORT_MS || cache.has(id)) continue
      if(cacheBytes+clip.durationMs*192>CACHE_BYTES*0.75) continue
      await rest()
      if(destroyed || turn!==warming) return
      await mediaFor(clip).catch(()=>{})
    }
    if(turn!==warming) return
    // The most wanted are the last to make room.
    for(const id of [...ids].reverse()){ const m=cache.get(id); if(m){ cache.delete(id); cache.set(id,m) } }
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
  const playingView=()=>[...plays.values()].map(p=>({playId:p.playId, id:p.id, pad:p.pad, name:p.name, tx:p.tx && reason===null, local:p.local, startedAt:p.startedAt, durationMs:p.lengthMs, stopping:p.stopping}))
  function position(p){
    const ms=p.el ? p.el.currentTime*1000-p.offsetMs : (p.ctx.currentTime-p.startCtx)*1000
    return Math.max(0,Math.min(p.lengthMs ?? Infinity,ms))
  }
  const find=id=>lib.clips.find(c=>c.id===id)
  async function play(id,{local=false,pad=null}={}){
    if(destroyed) return {error:'Unavailable'}
    // The deck may name a sound that arrived a moment ago.
    if(!find(id)) await refresh()
    const clip=find(id)
    if(!clip) return {error:'That sound is no longer in your soundboard.', missing:true}
    let {v,s}=now(), why=reasonOf(v,s)
    setReason(why)
    if(PAUSED.has(why)){ stats.refused++; return {error:REASONS[why], reason:why} }
    // The wait between sounds is for the channel; Play for me has none.
    const t=performance.now(), before=lastStart
    if(!local){
      if(settings.cooldownMs && t-lastStart<settings.cooldownMs){ stats.cooldown++; return {error:'Wait a moment before the next sound.', reason:'cooldown', retryInMs:Math.ceil(settings.cooldownMs-(t-lastStart))} }
      lastStart=t; startedAt=Date.now()
    }
    let media
    try {
      if(!v || v.closed){ await output.check(); if(output.paused) throw new Error('Your speakers are not available. Choose speakers in Voice settings.') }
      media=await mediaFor(clip)
    } catch (e) {
      if(!local && lastStart===t) lastStart=before
      emit('error',{id, message:e.message})
      return {error:e.message, missing:!!e.missing}
    }
    // Decoding may take a moment: decide with the state as it is now.
    ;({v,s}=now()); why=reasonOf(v,s)
    setReason(why)
    if(destroyed || PAUSED.has(why)){ stats.refused++; return {error:REASONS[why] ?? 'Unavailable', reason:why} }
    if(v?.closed) v=null
    const latest=find(id) ?? clip
    const tx=!local && why===null
    const running=[...plays.values()].filter(p=>!p.stopping && p.local===local)
    // Play for me: one at a time, and never in the way of what others hear.
    if(local) for(const p of running) stop(p,'replaced')
    else {
      // Start over when pressed again: the new one replaces the running one.
      if(latest.noOverlap) for(const p of running) if(p.id===id) stop(p,'retrigger')
      // Overlap cap: the oldest running sounds make room.
      const left=running.filter(p=>!p.stopping)
      for(let i=0;i<=left.length-settings.maxOverlap;i++){ stats.replaced++; stop(left[i],'replaced') }
    }
    const g=graphFor(v), ctx=g.ctx
    if(!snap) snap=keyOf(v,s)
    const gain=new GainNode(ctx,{...MONO,gain:levelOf(latest)}), fade=new GainNode(ctx,{...MONO,gain:1})
    gain.connect(fade); fade.connect(g.monitor)
    if(tx) fade.connect(g.bus)
    const startMs=latest.trim?.startMs ?? 0, endMs=latest.trim?.endMs ?? null
    const total=latest.durationMs ?? (media.buffer ? media.buffer.duration*1000 : null)
    const lengthMs=total===null ? null : Math.max(0,(endMs ?? total)-startMs)
    const p={playId:++seq, id, pad, name:latest.name, tx, local, media, gain, fade, ctx, offsetMs:startMs, lengthMs, startedAt:Date.now(), stopping:false, done:false}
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
      emit('error',{id, message:'That sound could not be played.'})
      return {error:'That sound could not be played.', missing:true}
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
    if(!plays.size){ snap=null; if(own){ clearTimeout(ownIdle); ownIdle=setTimeout(closeOwn,OWN_IDLE_MS) } }
    emit('playing',playingView())
    if(why==='error') emit('error',{id:p.id, message:'That sound stopped unexpectedly.'})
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
    if(a.v!==b.v || b.closed && !a.closed) return 'disconnect'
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
    // Connected again: the voice context takes over from our own.
    if(own && v && !v.closed && !plays.size) closeOwn()
    if(graph?.voice && (graph.voice!==v || graph.ctx!==v?.ctx || graph.ctx.state==='closed') && !plays.size) dropGraph()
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
    // Gone, or its file was replaced (Find it) and not measured yet.
    const known=new Set(lib.clips.filter(c=>c.analyzed).map(c=>c.id))
    for(const id of [...cache.keys()]) if(!known.has(id)) cacheDrop(id)
    emit('clips',library())
  }
  // One at a time; asked again meanwhile, it reads once more and both get that.
  function refresh(){
    if(refreshing){ again=true; return refreshing }
    return refreshing=(async()=>{
      try {
        for(;;){
          again=false
          const r=await api.soundboard('list')
          if(again) continue
          const value=r?.value ?? (Array.isArray(r?.clips) ? r : null)
          if(value) setLib(value)
          return r?.error ? r : {value:library()}
        }
      } finally { refreshing=null }
    })()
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
    analyse, warm, measure:measureOld,
    stop(ref){
      for(const p of [...plays.values()]) if(p.playId===ref || p.id===ref) stop(p,'user')
      return wait(RAMP_MS+5)
    },
    stopAll:()=>stopAll('user'),
    get playing(){ return playingView() },
    get blockedReason(){ const {v,s}=now(), why=reasonOf(v,s); setReason(why); return why ?? null },
    // Date.now() when the next sound may start, 0 when it may start now.
    get cooldownUntil(){ return performance.now()-lastStart<settings.cooldownMs ? startedAt+settings.cooldownMs : 0 },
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
      setTimeout(()=>{ closeOwn(); dropGraph(); if(tapped) tapped.taps?.delete(tap); tapped=null; for(const id of [...cache.keys()]) cacheDrop(id) },RAMP_MS+10)
      listeners.clear()
    },
  }
  return engine
}
