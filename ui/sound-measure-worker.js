// Measures new sounds away from the page, where voice frames are encoded and sent.
//   {id, samples, rate} | {id, blob} -> {id, value:{lufs, peak, peaks} | null}
import {measureSamples,measureStream} from './sound-measure.js'
onmessage=async({data:{id,samples,rate,blob}})=>{
  let value=null
  try { value=blob ? await measureStream(blob) : measureSamples(samples,rate) } catch { /* null: not readable here */ }
  postMessage({id,value})
}
