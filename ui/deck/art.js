// Pictures for squares: re-made in a worker (art-worker.js), the waveform, and
// the built-in ones.
const LIMIT_MS=20000
let job
// One picture, sent by deck-art.mjs in parts so that this page, which also
// carries voice, never stops for a large file:
//   remake({part,more,type,width,height,size}) -> {value:true} until the last part, then
//   {value:{anim?,still,animated,shortened,fit}} | {error:'damaged'|'big'|'slow'}
// The worker ends with its picture, so its memory goes too.
export function remake({part,more,...about}){
  if(about.type){ job?.end({error:'slow'}); job=start() }
  if(!job) return {error:'slow'}
  job.worker.postMessage({part,more,...about},[part.buffer])
  return more ? {value:true} : job.done
}
function start(){
  const worker=new Worker(new URL('./art-worker.js',import.meta.url),{type:'module',name:'Sound Deck picture'})
  const {promise,resolve}=Promise.withResolvers()
  const end=answer=>{ clearTimeout(timer); worker.terminate(); if(job===mine) job=null; resolve(answer) }
  const timer=setTimeout(()=>end({error:'slow'}),LIMIT_MS)
  worker.onmessage=e=>end(e.data)
  worker.onerror=e=>{ console.error('Sound Deck picture',e.message); end({error:'damaged'}) }
  const mine={worker,end,done:promise}
  return mine
}

// 22 bars from a sound's stored peaks (0 to 100), in the colour of the text
// around them. The square's own colour and the size come from deck.css.
const SVG='http://www.w3.org/2000/svg', BARS=22, STEP=4, BAR=2.4, HIGH=40
export function waveform(peaks){
  const svg=document.createElementNS(SVG,'svg')
  const set=(n,values)=>{ for(const [k,v] of Object.entries(values)) n.setAttribute(k,v) }
  set(svg,{class:'sd-wave',viewBox:`0 0 ${BARS*STEP-STEP+BAR} ${HIGH}`,preserveAspectRatio:'none',fill:'currentColor','aria-hidden':'true'})
  for(let i=0;i<BARS;i++){
    const height=Math.max(HIGH/10,Math.min(100,Number(peaks?.[i]) || 0)*HIGH/100), bar=document.createElementNS(SVG,'rect')
    set(bar,{x:i*STEP,y:(HIGH-height)/2,width:BAR,height,rx:BAR/2})
    svg.append(bar)
  }
  return svg
}

// Design's pictures: see-through, always shown whole on `color`. `id` is the
// art's ref.
export const PRESETS=[
  ['airhorn','Airhorn','id1'], ['drum','Drum','id2'], ['clap','Clapping hands','id3'], ['trombone','Trombone','id4'],
  ['trophy','Trophy','id5'], ['bomb','Bomb','id1'], ['crown','Crown','id2'], ['ghost','Ghost','id3'],
  ['duck','Duck','id2'], ['party','Party popper','id4'], ['clock','Alarm clock','id5'], ['cricket','Cricket','id6'],
  ['wand','Magic wand','id3'], ['bolt','Lightning bolt','id1'], ['skull','Skull','id4'], ['rocket','Rocket','id5'],
].map(([id,name,color])=>Object.freeze({id,name,color,src:new URL(`./presets/${id}.png`,import.meta.url).href}))
