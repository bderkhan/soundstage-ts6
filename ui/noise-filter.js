// Microphone processing: the browser's echo cancellation, gain control and
// WebRTC noise suppression, or FastEnhancer (fastenhancer-web 0.1.1, MIT,
// ICASSP 2026) neural noise suppression running in an AudioWorklet.
// Everything is bundled in ui/vendor/fastenhancer (worklet from this app's own
// URL, engine and weights as ES modules); nothing is fetched and no
// SharedArrayBuffer is used. If the engine cannot start (no WebAssembly SIMD,
// policy, worklet or model error), capture never breaks: audio passes through
// and the mode falls back to Standard for the rest of this app run.
import {prefs} from './prefs.js'

// The worklet collects one 512-sample hop from 128-sample render quanta and
// the model synthesises with a 1024-point overlap-add: output is 896 samples
// (18.7 ms at 48 kHz) behind its input. Measured, not configurable.
export const AI_DELAY_MS=896/48
export const MODES=Object.freeze({
  off:{label:'Off · 0 ms added (lowest latency)',short:'Off',help:'No noise suppression at all. Nothing is added to your voice delay.'},
  standard:{label:'Standard · WebRTC · 0 ms added',short:'Standard',help:'Chromium’s built-in noise suppression. Steady noise such as fans and hum; nothing is added to your voice delay.'},
  'ai-fast':{label:'AI Fast · FastEnhancer Tiny · +19 ms',short:'AI Fast',model:'tiny',name:'Tiny',size:0,help:'Neural noise removal for keyboards, fans, hum and coughs. Adds 18.7 ms of delay and about 0.5 ms of processing per 10.7 ms of audio.'},
  'ai-balanced':{label:'AI Clean · FastEnhancer Base · +19 ms',short:'AI Clean',model:'base',name:'Base',size:1,help:'Stronger neural removal of keyboards, coughs and background chatter. Adds 18.7 ms of delay and about 1.6–2 ms of processing per 10.7 ms of audio.'},
})
export const workletUrl=new URL('./vendor/fastenhancer/processor.js',import.meta.url).href
// Why AI noise suppression is unavailable in this app run, or null.
let broken=null
export const unavailable=()=>broken
// The chosen mode, or Standard once the AI engine failed (or cannot run here).
export function effective(mode=prefs.get('noiseSuppression')){
  if(MODES[mode]?.model && !broken && !simd()) broken='WebAssembly SIMD is not available'
  return MODES[mode]?.model && broken ? 'standard' : mode
}
// getUserMedia audio constraints for the current preferences.
export function constraints(){
  return {channelCount:1,echoCancellation:prefs.get('echoCancellation'),autoGainControl:prefs.get('autoGainControl'),noiseSuppression:effective()==='standard'}
}
export const sameProcessing=(a,b)=>!!a && !!b && ['echoCancellation','autoGainControl','noiseSuppression'].every(k=>a[k]===b[k])
// Minimal module with a v128 parameter: valid only with WebAssembly SIMD.
const SIMD=new Uint8Array([0,97,115,109,1,0,0,0,1,6,1,96,1,123,1,123,3,2,1,0,10,6,1,4,0,32,0,11])
let simdOk
function simd(){
  try { simdOk??=typeof WebAssembly==='object' && WebAssembly.validate(SIMD) } catch { simdOk=false }
  return simdOk
}
const engines=new Map()
function engine(model){
  if(!engines.has(model)){
    const load=(async()=>{
      if(!simd()) throw new Error('WebAssembly SIMD is not available')
      const [wasm,weights,exports]=await Promise.all(model==='tiny'
        ? [import('./vendor/fastenhancer/wasm-tiny-simd.js'),import('./vendor/fastenhancer/weights-tiny.js'),import('./vendor/fastenhancer/exports-tiny-simd.js')]
        : [import('./vendor/fastenhancer/wasm-base-simd.js'),import('./vendor/fastenhancer/weights-base.js'),import('./vendor/fastenhancer/exports-base-simd.js')])
      return {wasm:wasm.getWasmBytes(),weights:weights.getWeightData(),exportMap:exports.exportMap}
    })()
    engines.set(model,load)
    // A failed import is not cached (the failure itself is recorded in broken).
    load.catch(()=>engines.delete(model))
  }
  return engines.get(model)
}
// One module registration per context.
const registered=new WeakMap()
function register(ctx){
  if(!registered.has(ctx)) registered.set(ctx,ctx.audioWorklet.addModule(workletUrl))
  return registered.get(ctx)
}
const INIT_MS=3000
// Start one FastEnhancer node; resolves once the engine is ready.
async function start(ctx,mode){
  const {model,size}=MODES[mode], assets=await engine(model)
  await register(ctx)
  const node=new AudioWorkletNode(ctx,'fastenhancer-processor',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:'explicit',channelInterpretation:'speakers'})
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('The noise filter did not start in time')),INIT_MS)
    node.port.onmessage=({data})=>{
      if(data?.type==='ready'){ clearTimeout(timer); resolve() }
      else if(data?.type==='error'){ clearTimeout(timer); reject(new Error(String(data.message||'Engine error').slice(0,160))) }
    }
  })
  // The worklet takes ownership of copies; the cached originals stay intact.
  const wasm=assets.wasm.slice(0), weights=assets.weights.slice(0)
  node.port.postMessage({type:'init',wasmBytes:wasm,weightBytes:weights,exportMap:assets.exportMap,modelSize:size},[wasm,weights])
  try { await ready } catch (error) { release(node); throw error }
  return node
}
function release(node){
  if(!node) return
  try { node.disconnect() } catch { /* already */ }
  try { node.port.postMessage({type:'destroy'}) } catch { /* closed */ }
  node.port.onmessage=null
  setTimeout(()=>{ try { node.port.close() } catch { /* closed */ } },250)
}

// Soft limiter after the microphone input gain (0 ms added: a WaveShaper
// without oversampling works sample by sample, unlike a compressor with its
// look-ahead). Identity up to LIMIT_KNEE (-1.4 dBFS), above it a tanh knee
// with slope 1 at the knee that approaches LIMIT_CEILING (-0.18 dBFS) and
// never reaches full scale. A WaveShaper clamps its input to [-1, 1], so the
// gain stage is scaled by 1/LIMIT_RANGE first and the curve spans
// ±LIMIT_RANGE: up to +12 dB over full scale (200 % gain on a full-scale
// microphone is +6 dB) is shaped, not clipped.
export const LIMIT_KNEE=0.85, LIMIT_CEILING=0.98, LIMIT_RANGE=4
export function limit(x){
  const a=Math.abs(x)
  if(a<=LIMIT_KNEE) return x
  const room=LIMIT_CEILING-LIMIT_KNEE
  return Math.sign(x)*(LIMIT_KNEE+room*Math.tanh((a-LIMIT_KNEE)/room))
}
let curve
export function limiterCurve(){
  if(!curve){
    // Odd length, so 0 maps exactly to 0. Linear interpolation between points
    // keeps the identity part exact.
    const n=16385
    curve=new Float32Array(n)
    for(let i=0;i<n;i++) curve[i]=limit((i/(n-1)*2-1)*LIMIT_RANGE)
  }
  return curve
}

// Fixed in/out points of the microphone chain: input (gain) -> soft limiter
// -> engine or direct -> output. Without an engine the limiter feeds the
// output directly (0 ms); an engine is swapped in only once ready, so
// switching modes never interrupts capture.
export class Filter {
  constructor(ctx,{onchange=()=>{},onfail=()=>{}}={}){
    this.ctx=ctx; this.onchange=onchange; this.onfail=onfail
    this.input=new GainNode(ctx); this.output=new GainNode(ctx)
    this.range=new GainNode(ctx,{gain:1/LIMIT_RANGE})
    this.limiter=new WaveShaperNode(ctx,{curve:limiterCurve(),oversample:'none'})
    this.input.connect(this.range).connect(this.limiter)
    this.limiter.connect(this.output)
    this.mode='off'; this.active=null; this.turn=0; this.closed=false
    this.stats=null; this.bypassed=false; this.errors=0; this.bypasses=0
    this.note=''
  }
  // 'pending' while an engine starts, 'ai' when running, 'direct' otherwise.
  get state(){ return this.active ? 'ai' : this.pending ? 'pending' : 'direct' }
  async set(mode){
    if(this.closed) return
    const want=effective(mode), turn=++this.turn
    this.mode=want; this.note=MODES[mode]?.model && want!==mode ? fallbackNote() : ''
    if(!MODES[want]?.model){ this.pending=false; this.swap(null); return this.onchange() }
    if(this.active?.mode===want){ this.pending=false; return this.onchange() }
    this.pending=true; this.onchange()
    let node
    try { node=await start(this.ctx,want) }
    catch (error) {
      if(this.closed || turn!==this.turn) return
      // A closed or replaced context is not an engine failure.
      if(this.ctx.state==='closed') return
      broken=error?.message || 'Engine error'
      this.pending=false; this.swap(null)
      this.mode='standard'; this.note=fallbackNote()
      this.onchange(); this.onfail(broken)
      return
    }
    if(this.closed || turn!==this.turn){ release(node); return }
    this.pending=false
    this.stats=null; this.bypassed=false
    node.port.onmessage=({data})=>this.message(node,data)
    // About one report per second (94 hops of 10.7 ms).
    node.port.postMessage({type:'start_stats',intervalFrames:94})
    this.swap({node,mode:want})
    this.onchange()
  }
  message(node,data){
    if(node!==this.active?.node) return
    // The worklet has no high-resolution clock (Date.now, 1 ms steps), so
    // only the average over many frames is meaningful.
    if(data?.type==='stats') this.stats={avg:data.avgMs,max:data.maxMs,frames:data.frameCount,over:data.droppedFrames}
    else if(data?.type==='auto_bypass'){ this.bypassed=!!data.enabled; if(this.bypassed) this.bypasses++ }
    else if(data?.type==='process_error') this.errors++
    else return
    this.onchange()
  }
  // Disconnect the old path, then connect the new one.
  swap(next){
    const old=this.active
    if(old===next) return
    if(old){ this.limiter.disconnect(old.node); release(old.node) }
    else this.limiter.disconnect(this.output)
    this.active=next
    if(next){ this.limiter.connect(next.node); next.node.connect(this.output) }
    else this.limiter.connect(this.output)
  }
  close(){
    if(this.closed) return
    this.closed=true; this.turn++
    if(this.active) release(this.active.node)
    this.active=null; this.pending=false
    try { this.input.disconnect(); this.range.disconnect(); this.limiter.disconnect(); this.output.disconnect() } catch { /* closed context */ }
  }
  // One line for the processing pill.
  describe(){
    if(this.note && !this.active) return this.note
    if(this.state==='pending') return `Starting FastEnhancer ${MODES[this.mode].name}…`
    if(this.active){
      const m=MODES[this.active.mode], rate=Math.round(this.ctx.sampleRate/1000)
      if(this.bypassed) return `FastEnhancer ${m.name} · paused (processing too slow) · audio passes through`
      const cpu=this.stats ? `${this.stats.avg.toFixed(1)} ms/frame` : 'measuring'
      return `FastEnhancer ${m.name} · ${rate} kHz · +${AI_DELAY_MS.toFixed(1)} ms · ${cpu}`
    }
    return this.mode==='standard' ? 'WebRTC noise suppression · 0 ms added' : 'No noise suppression · 0 ms added'
  }
}
const fallbackNote=()=>`AI noise suppression is unavailable (${broken}). Using Standard.`
