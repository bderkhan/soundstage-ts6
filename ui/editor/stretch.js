// Pitch-preserving time stretch for slow motion / speed, from the vendored
// signalsmith-stretch 1.3.2 (MIT, ui/vendor/signalsmith-stretch/).
//   - stretchNode(ctx): the page's preview. An AudioWorkletNode whose module
//     is stretch-worklet.js (moduleUrl), never the library's default blob:
//     worklet, so the strict CSP (script-src 'self' 'wasm-unsafe-eval', no
//     blob:) holds.
//   - createOfflineStretch(): the engine worker's export (and Node checks).
//     The same AudioWorkletProcessor runs headless: a minimal stand-in for
//     AudioWorkletProcessor/registerProcessor/sampleRate/currentTime, then
//     process() is pulled block by block, ~40-50x realtime per channel.
//     Several instances can run in one worker: each sets currentTime to its
//     own clock before every call (process() is synchronous).
// Both use the corrected buffer-mode process() (stretch-processor.js): the
// upstream one breaks as soon as more than one input buffer is queued.
import {fixProcessor} from './stretch-processor.js'
const MODULE=new URL('../vendor/signalsmith-stretch/SignalsmithStretch.mjs',import.meta.url).href
const WORKLET=new URL('./stretch-worklet.js',import.meta.url).href
export const STRETCH_MODULE_URL=WORKLET
export const RATE=48000
const BLOCK=512

// ---------- page: AudioWorklet node ----------
let factory=null
export async function stretchNode(ctx,options={numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]}){
  factory??=import(MODULE).then(m=>m.default)
  const create=await factory
  create.moduleUrl=WORKLET
  return create(ctx,options)
}

// ---------- worker / Node: headless processor ----------
let Processor=null, loading=null
function processorClass(){
  if(Processor) return Promise.resolve(Processor)
  loading??=(async()=>{
    const g=globalThis
    if(typeof g.AudioWorkletProcessor==='function' || typeof g.registerProcessor==='function') throw new Error('Offline stretch needs its own global scope (a worker).')
    g.sampleRate=RATE
    g.currentTime=0
    g.AudioWorkletProcessor=class { constructor(){ const out=[]; this.port={onmessage:null,postMessage:m=>out.push(m),out} } }
    let Base=null
    g.registerProcessor=(name,cls)=>{ if(name==='signalsmith-stretch') Base=cls }
    try { await import(MODULE) } finally { delete g.AudioWorkletProcessor; delete g.registerProcessor }
    if(!Base) throw new Error('The stretch library did not load.')
    return Processor=fixProcessor(Base)
  })()
  return loading
}
// Alignment: output time T plays input time X + T*rate (X = scheduled input
// start). Measured with an impulse train at 0.25x-2x: within about +-10 ms
// (block granularity, under one video frame), so no extra offset is applied.

// A stretcher for one voice: push() source blocks in order (48 kHz planar),
// render(n) returns n output samples per channel at `rate` (0.1-20), starting
// at input time `start` seconds of what was pushed.
export async function createOfflineStretch({channels=2,rate=1,start=0}={}){
  const P=await processorClass()
  const node=new P({numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[channels]})
  for(let i=0;i<2000 && !node.port.out.some(m=>m[0]==='ready');i++) await new Promise(r=>setTimeout(r,1))
  if(!node.port.out.some(m=>m[0]==='ready')) throw new Error('The stretch library did not start.')
  node.port.out.length=0
  let clock=0, seq=0, pushed=0, dropped=0
  const call=(method,...args)=>{
    globalThis.currentTime=clock
    const id=++seq
    node.port.onmessage({data:[id,method,...args]})
    const reply=node.port.out.find(m=>m[0]===id)
    node.port.out.length=0
    return reply?.[1]
  }
  call('schedule',{active:true,input:start,output:0,rate})
  const latency={input:node.inputLatencySeconds,output:node.outputLatencySeconds}
  // Output time T needs input up to X + (T + outLat)*rate + inLat.
  const needInput=T=>start+(T+latency.output+BLOCK/RATE)*rate+latency.input
  const blocks=Array.from({length:channels},()=>new Float32Array(BLOCK))
  // Whole blocks only (the processor's clock moves in blocks); a FIFO hands
  // out exactly what each caller asks for.
  let fifo=Array.from({length:channels},()=>new Float32Array(0))
  return {
    latency,
    get pushedSeconds(){ return pushed/RATE },
    needInput:(samples)=>needInput((samples)/RATE),
    push(planes){
      const n=planes[0].length
      if(!n) return
      // The processor keeps references: hand it copies it owns.
      call('addBuffers',Array.from({length:channels},(_,c)=>Float32Array.from(planes[c%planes.length])))
      pushed+=n
    },
    // Release input older than `seconds` (keeps memory flat on long clips).
    drop(seconds){ if(seconds>dropped+5){ call('dropBuffers',seconds); dropped=seconds } },
    // Output samples rendered so far (whole blocks), for needInput().
    get rendered(){ return Math.round(clock*RATE) },
    render(n){
      const have=fifo[0].length
      if(have<n){
        const more=Math.ceil((n-have)/BLOCK)*BLOCK
        const grown=fifo.map(f=>{ const g=new Float32Array(have+more); g.set(f); return g })
        for(let at=have;at<have+more;at+=BLOCK){
          globalThis.currentTime=clock
          node.process([[]],[blocks],{})
          for(let c=0;c<channels;c++) grown[c].set(blocks[c],at)
          clock+=BLOCK/RATE
        }
        fifo=grown
      }
      const out=fifo.map(f=>f.slice(0,n))
      fifo=fifo.map(f=>f.slice(n))
      return out
    },
  }
}
