// Export audio for Project v3 (engine worker; also runs in Node checks).
// Everything is 48 kHz stereo float, rendered in timeline order:
//   voice   one clip's own sound, or one connected-lane item: its pieces
//           (retime.js) in play order. A play piece reads source PCM forward
//           (or backward in 4 s windows for Reverse), then changes speed with
//           signalsmith-stretch when Preserve pitch is on, or by plain
//           resampling when it is off (the classic deep / chipmunk sound).
//           A freeze hold is silence. Volume x equal-power fades, plus the
//           5 ms de-click at each end. Exactly round(length * 48000) samples.
//   mix     voices summed at their timeline sample position, clamped to
//           [-1, 1], in blocks; a voice is created only when the mix reaches
//           it, so long timelines never hold more than the voices playing.
// The page/worker supplies `source.read(a, b)`: an async iterator of
// {t, planes:[L, R]} 48 kHz blocks covering source seconds [a, b).
import {createOfflineStretch,RATE} from './stretch.js'
import {pieces,clipLength,gainAt} from './retime.js'

export {RATE}
const DECLICK=240 // 5 ms
const REVERSE_WINDOW=4

// Contiguous PCM from source time a to b (gaps are silence, overlaps dropped).
async function* forward(source,a,b){
  let pos=Math.round(a*RATE)
  const end=Math.round(b*RATE)
  for await (const {t,planes} of source.read(a,b)){
    const at=Math.round(t*RATE), n=planes[0].length
    if(at>pos){ const gap=Math.min(at,end)-pos; if(gap>0){ yield [new Float32Array(gap),new Float32Array(gap)]; pos+=gap } }
    const from=Math.max(0,pos-at), to=Math.min(n,end-at)
    if(to>from){ yield [planes[0].subarray(from,to),(planes[1]??planes[0]).subarray(from,to)]; pos=at+to }
    if(pos>=end) return
  }
  if(pos<end) yield [new Float32Array(end-pos),new Float32Array(end-pos)]
}
// The same, played backwards: windows from the end, each reversed in memory.
async function* backward(source,a,b){
  for(let hi=b;hi>a+1e-9;){
    const lo=Math.max(a,hi-REVERSE_WINDOW), n=Math.round(hi*RATE)-Math.round(lo*RATE)
    const L=new Float32Array(n), R=new Float32Array(n)
    let at=0
    for await (const [l,r] of forward(source,lo,hi)){ const k=Math.min(l.length,n-at); L.set(l.subarray(0,k),at); R.set(r.subarray(0,k),at); at+=k }
    L.reverse(); R.reverse()
    yield [L,R]
    hi=lo
  }
}

// Pull exactly n samples from an iterator of [L,R] blocks (zeros after its end).
function reader(it){
  let buf=[new Float32Array(0),new Float32Array(0)], done=false
  return {
    get done(){ return done && !buf[0].length },
    async take(n){
      while(buf[0].length<n && !done){
        const r=await it.next()
        if(r.done){ done=true; break }
        const [l,rr]=r.value, m=buf[0].length
        const L=new Float32Array(m+l.length), R=new Float32Array(m+l.length)
        L.set(buf[0]); L.set(l,m); R.set(buf[1]); R.set(rr,m)
        buf=[L,R]
      }
      const k=Math.min(n,buf[0].length)
      const L=new Float32Array(n), R=new Float32Array(n)
      L.set(buf[0].subarray(0,k)); R.set(buf[1].subarray(0,k))
      buf=[buf[0].slice(k),buf[1].slice(k)]
      return [L,R]
    },
    close(){ void it.return?.() },
  }
}

// One play piece at its speed: exactly n output samples.
async function* playPiece(p,source,n,preservePitch,block,cancelled){
  const src=reader(p.reverse ? backward(source,p.a,p.b) : forward(source,p.a,p.b))
  try {
    if(Math.abs(p.speed-1)<1e-9){
      for(let made=0;made<n;){ if(cancelled()) return; const k=Math.min(block,n-made); yield await src.take(k); made+=k }
      return
    }
    if(preservePitch){
      const st=await createOfflineStretch({channels:2,rate:p.speed,start:0})
      let pushed=0
      for(let made=0;made<n;){
        if(cancelled()) return
        const k=Math.min(block,n-made)
        const need=Math.ceil(st.needInput(st.rendered+k+block)*RATE)
        while(pushed<need && !src.done){ const m=Math.min(RATE,need-pushed); st.push(await src.take(m)); pushed+=m }
        yield st.render(k)
        made+=k
        st.drop(Math.max(0,(st.rendered/RATE)*p.speed-2))
      }
      return
    }
    // Plain resampling: output sample j reads input j*speed (linear).
    let pos=0, base=0, cur=await src.take(Math.ceil(block*p.speed)+2)
    for(let made=0;made<n;){
      if(cancelled()) return
      const k=Math.min(block,n-made), L=new Float32Array(k), R=new Float32Array(k)
      for(let j=0;j<k;j++){
        const x=pos-base
        let i=Math.floor(x)
        while(i+1>=cur[0].length){
          const more=await src.take(Math.ceil(block*p.speed)+2)
          const keep=Math.max(0,cur[0].length-2)
          base+=keep
          const nl=new Float32Array(cur[0].length-keep+more[0].length), nr=new Float32Array(nl.length)
          nl.set(cur[0].subarray(keep)); nl.set(more[0],cur[0].length-keep); nr.set(cur[1].subarray(keep)); nr.set(more[1],cur[1].length-keep)
          cur=[nl,nr]; i=Math.floor(pos-base)
        }
        const f=pos-base-i
        L[j]=cur[0][i]*(1-f)+cur[0][i+1]*f; R[j]=cur[1][i]*(1-f)+cur[1][i+1]*f
        pos+=p.speed
      }
      yield [L,R]
      made+=k
    }
  } finally { src.close() }
}

// A whole voice (clip sound or lane item): exactly round(length*48000) samples,
// with volume, fades and the end de-click applied.
export async function* voicePCM(v,source,{block=4800,cancelled=()=>false}={}){
  const total=Math.round(clipLength(v)*RATE)
  if(!total) return
  let made=0
  const envelope=(L,R)=>{
    const n=L.length
    for(let j=0;j<n;j+=64){
      const g0=gainAt(v,(made+j)/RATE), g1=gainAt(v,Math.min(made+j+64,total)/RATE), m=Math.min(64,n-j)
      for(let q=0;q<m;q++){
        const k=made+j+q, d=Math.min(1,k/DECLICK,(total-1-k)/DECLICK)
        const g=(g0+(g1-g0)*q/64)*Math.max(0,d)
        L[j+q]*=g; R[j+q]*=g
      }
    }
    made+=n
    return [L,R]
  }
  if(v.mute || !(v.volume>0)){
    for(;made<total;){ const k=Math.min(block,total-made); made+=k; yield [new Float32Array(k),new Float32Array(k)] }
    return
  }
  for(const p of pieces(v)){
    const n=Math.round(p.t1*RATE)-Math.round(p.t0*RATE)
    if(n<=0) continue
    if(p.kind==='hold'){ for(let z=0;z<n;){ const k=Math.min(block,n-z); z+=k; made+=k; yield [new Float32Array(k),new Float32Array(k)] } continue }
    let got=0
    for await (const [L,R] of playPiece(p,source,n,v.preservePitch!==false,block,cancelled)){ got+=L.length; yield envelope(L,R) }
    if(got<n){ const k=n-got; yield envelope(new Float32Array(k),new Float32Array(k)) }
  }
  while(made<total){ const k=Math.min(block,total-made); yield envelope(new Float32Array(k),new Float32Array(k)) }
}

// Mix voices [{start (timeline s), spec, source}] over [0, total) seconds.
// Yields {at (sample index), L, R} blocks in order; exactly round(total*48000) samples.
export async function* mixTimeline(voices,total,{block=4800,cancelled=()=>false}={}){
  const N=Math.round(total*RATE)
  const pending=voices.map(v=>({...v,s0:Math.round(v.start*RATE),n:Math.round(clipLength(v.spec)*RATE)})).filter(v=>v.n>0 && v.s0<N && v.s0+v.n>0).sort((a,b)=>a.s0-b.s0)
  const live=[]
  for(let at=0;at<N;at+=block){
    if(cancelled()) return
    const k=Math.min(block,N-at), L=new Float32Array(k), R=new Float32Array(k)
    while(pending.length && pending[0].s0<at+k){
      const v=pending.shift()
      v.read=reader(voicePCM(v.spec,v.source,{block,cancelled}))
      // A voice that starts before 0 (anchored before the first clip) skips ahead.
      v.pos=v.s0
      if(v.pos<0){ let skip=-v.pos; while(skip>0){ const m=Math.min(skip,RATE); await v.read.take(m); skip-=m } v.pos=0 }
      live.push(v)
    }
    for(const v of live){
      const from=Math.max(0,v.pos-at)
      const want=Math.min(k-from,v.s0+v.n-v.pos)
      if(want<=0) continue
      const [l,r]=await v.read.take(want)
      for(let j=0;j<want;j++){ L[from+j]+=l[j]; R[from+j]+=r[j] }
      v.pos+=want
    }
    for(let i=live.length-1;i>=0;i--) if(live[i].pos>=live[i].s0+live[i].n){ live[i].read.close(); live.splice(i,1) }
    for(let j=0;j<k;j++){ L[j]=Math.max(-1,Math.min(1,L[j])); R[j]=Math.max(-1,Math.min(1,R[j])) }
    yield {at,L,R}
  }
  for(const v of live) v.read.close()
}

// Source rate -> 48 kHz, linear (per decoded block, as Editor B did).
export function resample(x,rate){
  if(rate===RATE) return x
  const n=Math.round(x.length*RATE/rate), out=new Float32Array(n), step=rate/RATE
  for(let i=0;i<n;i++){ const p=i*step, k=Math.floor(p), f=p-k; out[i]=(x[k]??0)*(1-f)+(x[k+1]??x[k]??0)*f }
  return out
}
