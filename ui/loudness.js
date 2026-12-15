// Loudness of a soundboard clip (pure JS, no network, no dependencies):
// ITU-R BS.1770-4 integrated loudness of the mono signal the soundboard sends
// (K-weighting pre-filter + RLB high-pass, mean square per 100 ms, 400 ms
// blocks with 75 % overlap, absolute gate -70 LUFS, relative gate -10 LU).
// gainFor() turns it into the auto-level gain towards TARGET_LUFS (-16 LUFS),
// at most +12 dB louder and at most 24 dB quieter. Peaks above full scale
// after the gain are the soft limiter's job (ui/noise-filter.js limit(), in
// Voice.frame for transmit and in the soundboard's local monitor).
//
// The same file is an AudioWorklet module ('soundboard-loudness'): long clips
// stream through an <audio> element, so their loudness is measured from the
// element's output instead of a full decode. The worklet posts the 100 ms
// mean squares; LoudnessMeter.integrate() gates them like the offline path.
export const TARGET_LUFS=-16, MAX_BOOST_DB=12, MAX_CUT_DB=-24
export const SUB_MS=100, BLOCK_SUBS=4
const ABS_GATE=-70, REL_GATE=-10

// K-weighting biquads for a sample rate (BS.1770 stage 1 shelf, stage 2 RLB
// high-pass), from the analog prototypes, so any rate gives the standard
// 48 kHz response.
export function kFilter(rate){
  let f0=1681.974450955533, G=3.999843853973347, Q=0.7071752369554196
  let K=Math.tan(Math.PI*f0/rate)
  const Vh=10**(G/20), Vb=Vh**0.4996667741545416, a0=1+K/Q+K*K
  const pre={b:[(Vh+Vb*K/Q+K*K)/a0,2*(K*K-Vh)/a0,(Vh-Vb*K/Q+K*K)/a0],a:[2*(K*K-1)/a0,(1-K/Q+K*K)/a0]}
  f0=38.13547087602444; Q=0.5003270373238773; K=Math.tan(Math.PI*f0/rate)
  const d=1+K/Q+K*K
  const rlb={b:[1,-2,1],a:[2*(K*K-1)/d,(1-K/Q+K*K)/d]}
  return {pre,rlb}
}
const lufsOf=power=>-0.691+10*Math.log10(power)

// Streaming meter for one mono signal: push() any number of samples.
export class LoudnessMeter {
  constructor(rate=48000){
    const {pre,rlb}=kFilter(rate)
    this.pre=pre; this.rlb=rlb
    this.s=new Float64Array(4)
    this.hop=Math.max(1,Math.round(rate*SUB_MS/1000))
    this.acc=0; this.n=0; this.subs=[]; this.peak=0; this.samples=0
  }
  push(x){
    const {pre,rlb,s,hop}=this
    const [b0,b1,b2]=pre.b, [a1,a2]=pre.a, [c0,c1,c2]=rlb.b, [d1,d2]=rlb.a
    let s0=s[0], s1=s[1], s2=s[2], s3=s[3], acc=this.acc, n=this.n, peak=this.peak
    for(let i=0;i<x.length;i++){
      const v=x[i], a=v<0?-v:v
      if(a>peak) peak=a
      // Transposed direct form II, two stages.
      const y=b0*v+s0; s0=b1*v-a1*y+s1; s1=b2*v-a2*y
      const z=c0*y+s2; s2=c1*y-d1*z+s3; s3=c2*y-d2*z
      acc+=z*z
      if(++n===hop){ this.subs.push(acc/hop); acc=0; n=0 }
    }
    s[0]=s0; s[1]=s1; s[2]=s2; s[3]=s3
    this.acc=acc; this.n=n; this.peak=peak; this.samples+=x.length
  }
  // Integrated loudness (LUFS) of the 100 ms mean squares, or null for
  // silence. A clip shorter than one 400 ms block counts as one block.
  static integrate(subs,tail=null){
    const blocks=[]
    for(let i=0;i+BLOCK_SUBS<=subs.length;i++){ let p=0; for(let k=0;k<BLOCK_SUBS;k++) p+=subs[i+k]; blocks.push(p/BLOCK_SUBS) }
    if(!blocks.length){
      const all=tail ? [...subs,tail] : subs
      if(all.length) blocks.push(all.reduce((t,p)=>t+p,0)/all.length)
    }
    const loud=blocks.filter(p=>p>0 && lufsOf(p)>ABS_GATE)
    if(!loud.length) return null
    const rel=lufsOf(loud.reduce((t,p)=>t+p,0)/loud.length)+REL_GATE
    const gated=loud.filter(p=>lufsOf(p)>rel)
    return lufsOf(gated.reduce((t,p)=>t+p,0)/gated.length)
  }
  result(){
    const tail=this.n ? this.acc/this.n : null
    const lufs=LoudnessMeter.integrate(this.subs,tail)
    return {lufs:lufs===null ? null : Math.round(lufs*100)/100, peak:this.peak, durationMs:Math.round(this.samples/this.hop*SUB_MS)}
  }
}

// Auto-level gain in dB towards the target, clamped to [-24, +12]; 0 for
// silence or an unknown loudness.
export function gainFor(lufs,target=TARGET_LUFS){
  if(!Number.isFinite(lufs)) return 0
  return Math.round(Math.min(MAX_BOOST_DB,Math.max(MAX_CUT_DB,target-lufs))*100)/100
}

// One decoded clip: an AudioBuffer (mixed to mono like the soundboard sends
// it) or a mono Float32Array with its sample rate.
export function analyze(input,rate=input?.sampleRate ?? 48000){
  const meter=new LoudnessMeter(rate)
  if(input instanceof Float32Array) meter.push(input)
  else if(input && typeof input.getChannelData==='function'){
    const n=input.numberOfChannels
    if(n===1) meter.push(input.getChannelData(0))
    else {
      const mono=new Float32Array(input.length)
      for(let c=0;c<n;c++){ const d=input.getChannelData(c); for(let i=0;i<d.length;i++) mono[i]+=d[i]/n }
      meter.push(mono)
    }
  } else throw new TypeError('analyze() needs an AudioBuffer or a Float32Array')
  const r=meter.result()
  return {...r, durationMs:Math.round((input.length ?? 0)/rate*1000), gainDb:gainFor(r.lufs)}
}

// ---------- AudioWorklet side ----------
if(typeof registerProcessor==='function' && typeof AudioWorkletProcessor==='function'){
  registerProcessor('soundboard-loudness',class extends AudioWorkletProcessor{
    constructor(){
      super()
      // global sampleRate of the AudioWorkletGlobalScope
      this.meter=new LoudnessMeter(globalThis.sampleRate)
      this.mono=new Float32Array(128)
      this.port.onmessage=({data})=>{
        if(data==='flush'){ this.port.postMessage({subs:this.meter.subs.splice(0),peak:this.meter.peak,samples:this.meter.samples,done:true}) }
      }
    }
    process([input]){
      const n=input?.length ?? 0
      if(n){
        const len=input[0].length
        if(this.mono.length!==len) this.mono=new Float32Array(len)
        const m=this.mono
        if(n===1) m.set(input[0])
        else { m.fill(0); for(let c=0;c<n;c++){ const d=input[c]; for(let i=0;i<len;i++) m[i]+=d[i]/n } }
        this.meter.push(m)
        if(this.meter.subs.length>=10) this.port.postMessage({subs:this.meter.subs.splice(0),peak:this.meter.peak,samples:this.meter.samples})
      }
      return true
    }
  })
}
