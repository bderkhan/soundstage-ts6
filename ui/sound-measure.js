// Loudness, peak and waveform of a sound: plain arithmetic for
// sound-measure-worker.js, and the bars for soundboard-engine.js.
import {LoudnessMeter} from './loudness.js'

// Bars in a sound's stored waveform.
export const PEAKS=22
// Mean squares in time order -> 22 bars, the loudest one 100.
export function barsOf(energy){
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
// Pieces of one mono sound in, {lufs, peak, peaks} out. hop: samples per mean square.
function measuring(rate,hop){
  const meter=new LoudnessMeter(rate), energy=[]
  let acc=0, n=0
  hop??=meter.hop
  return {
    push(mono){
      meter.push(mono)
      for(let i=0;i<mono.length;i++){ acc+=mono[i]*mono[i]; if(++n===hop){ energy.push(acc/hop); acc=0; n=0 } }
    },
    result(){
      if(n) energy.push(acc/n)
      const {lufs,peak}=meter.result()
      return {lufs, peak, peaks:barsOf(energy)}
    },
  }
}
export function measureSamples(mono,rate){
  const m=measuring(rate,Math.max(1,Math.ceil(mono.length/(PEAKS*8))))
  m.push(mono)
  return m.result()
}
// A long sound, decoded piece by piece and never held whole. null when this
// decoder can't read it.
export async function measureStream(blob){
  const MB=await import('./vendor/mediabunny/mediabunny.min.mjs')
  const input=new MB.Input({source:new MB.BlobSource(blob),formats:MB.ALL_FORMATS})
  try {
    const track=await input.getPrimaryAudioTrack()
    if(!track || !await track.canDecode()) return null
    let m=null
    for await (const piece of new MB.AudioSampleSink(track).samples()){
      const mono=new Float32Array(piece.numberOfFrames), plane=new Float32Array(piece.numberOfFrames), channels=piece.numberOfChannels
      for(let c=0;c<channels;c++){ piece.copyTo(plane,{planeIndex:c,format:'f32-planar'}); for(let i=0;i<mono.length;i++) mono[i]+=plane[i]/channels }
      m??=measuring(piece.sampleRate)
      piece.close()
      m.push(mono)
    }
    return m?.result() ?? null
  } finally { input.dispose?.() }
}
