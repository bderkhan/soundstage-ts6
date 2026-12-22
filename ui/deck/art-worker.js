// Re-makes one picture for the Sound Deck; art.js starts it and ends it.
//   in:  the file in parts, {part, more}; the first also has {type, width,
//        height, size}, already checked by deck-art.mjs
//   out: {value:{still, anim?, animated, shortened, fit}} | {error:'damaged'|'big'}
// Only decoded pixels are written out, so nothing hidden in the file (place,
// camera, comments) survives. The result keeps the picture's own shape.
const SIDE=256          // longest side; smaller pictures keep their size
const LOOP_MS=10000     // a longer animation keeps its first 10 seconds
const GAP_MS=50         // at most 20 pictures a second
const MAX_FRAMES=10000  // the decoder lists every frame, though few are read
const QUALITY=.8

const id4=(b,at)=>String.fromCharCode(b[at],b[at+1],b[at+2],b[at+3])
const u32=(b,at)=>(b[at]|b[at+1]<<8|b[at+2]<<16|b[at+3]<<24)>>>0

// ---------- reading ----------
// A GIF's frames counted by its blocks, 0 when it is cut off. The decoder
// only notices a cut when it gets there, and a long GIF is not read that far.
function gifFrames(b){
  const table=flags=>flags&0x80 ? 3<<((flags&7)+1) : 0
  let at=13+table(b[10]), frames=0
  const blocks=()=>{ while(b[at]) at+=b[at]+1; return at++<b.length }
  while(at<b.length){
    const kind=b[at++]
    if(kind===0x21) at++
    else if(kind===0x2c){ at+=10+table(b[at+8]); frames++ }
    else if(kind===0) continue
    else break // the end mark, or junk where every viewer stops
    if(!blocks()) return 0
  }
  return frames
}
function *webpChunks(b,at=12){
  while(at+8<=b.length){
    const size=u32(b,at+4), end=at+8+size+(size&1)
    yield {id:id4(b,at),at,data:at+8,end}
    at=end
  }
}
// The decoder turns JPEG and PNG upright by itself, but not WebP: the EXIF
// orientation, 1 to 8.
function webpTurn(b){
  for(const c of webpChunks(b)){
    if(c.id!=='EXIF') continue
    const start=id4(b,c.data)==='Exif' ? c.data+6 : c.data, view=new DataView(b.buffer,b.byteOffset,b.byteLength)
    const little=b[start]===0x49
    try {
      const ifd=start+view.getUint32(start+4,little), n=view.getUint16(ifd,little)
      for(let i=0;i<n;i++) if(view.getUint16(ifd+2+i*12,little)===0x0112){
        const turn=view.getUint16(ifd+10+i*12,little)
        return turn>=1 && turn<=8 ? turn : 1
      }
    } catch { /* a broken tag turns nothing */ }
  }
  return 1
}
// Canvas transforms for turns 2 to 8, for a picture drawn w by h before turning.
const TURN={2:(w)=>[-1,0,0,1,w,0], 3:(w,h)=>[-1,0,0,-1,w,h], 4:(w,h)=>[1,0,0,-1,0,h], 5:()=>[0,1,1,0,0,0],
  6:(w,h)=>[0,1,-1,0,h,0], 7:(w,h)=>[0,-1,-1,0,h,w], 8:(w)=>[0,-1,1,0,0,w]}

// ---------- writing ----------
const join=parts=>{
  const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0))
  let at=0
  for(const p of parts){ out.set(p,at); at+=p.length }
  return out
}
function chunk(id,...parts){
  const data=join(parts), out=new Uint8Array(8+data.length+(data.length&1))
  for(let i=0;i<4;i++) out[i]=id.charCodeAt(i)
  new DataView(out.buffer).setUint32(4,data.length,true)
  out.set(data,8)
  return out
}
const u24=(...values)=>Uint8Array.from(values.flatMap(v=>[v&255,v>>8&255,v>>16&255]))
// One frame is a still, more are an animation that repeats forever. Every
// frame is a whole picture, so a square never decodes more than it shows.
function webp(width,height,frames){
  const alpha=frames.some(f=>f.alpha) ? 0x10 : 0, many=frames.length>1
  const head=chunk('VP8X',Uint8Array.of(alpha|(many ? 2 : 0),0,0,0),u24(width-1,height-1))
  const body=many ? [chunk('ANIM',new Uint8Array(6)),
    ...frames.map(f=>chunk('ANMF',u24(0,0,width-1,height-1,f.ms),Uint8Array.of(2),f.data))] : [frames[0].data]
  return chunk('RIFF',Uint8Array.from('WEBP',c=>c.charCodeAt(0)),...(many || alpha ? [head] : []),...body)
}

async function remake({bytes,type,width:fileWidth,height:fileHeight}){
  if(type==='image/gif'){
    const frames=gifFrames(bytes)
    if(!frames) return {error:'damaged'}
    if(frames>MAX_FRAMES) return {error:'big'}
  }
  const turn=type==='image/webp' ? webpTurn(bytes) : 1
  // A JPEG can be read at 1/8 to 7/8 of its size: a 200 megapixel photo then
  // takes 50 MB instead of 1.3 GB. The decoder stays at or under the size
  // asked for, so ask for the first step that is still large enough.
  const scale=type==='image/jpeg' ? Math.min(8,Math.ceil(SIDE*8/Math.max(fileWidth,fileHeight)))/8 : 1
  const decoder=new ImageDecoder({data:bytes,type,preferAnimation:true,
    ...(scale<1 ? {desiredWidth:Math.ceil(fileWidth*scale),desiredHeight:Math.ceil(fileHeight*scale)} : {})})
  await decoder.tracks.ready
  const count=decoder.tracks.selectedTrack.frameCount
  if(count>MAX_FRAMES) return {error:'big'}
  let canvas, draw, size, before, time=0, shortened=false, seeThrough=false
  const kept=[]
  for(let i=0;i<count;i++){
    if(time>=LOOP_MS){ shortened=true; break }
    const {image}=await decoder.decode({frameIndex:i})
    // Browsers play delays of 10 ms and less at 100 ms; so do we.
    const own=(image.duration ?? 0)/1000, ms=own>10 ? own : 100
    // Too soon after the last kept frame: skipped, unless it stays on screen.
    if(!kept.length || time-kept.at(-1).at>=GAP_MS || ms>=GAP_MS){
      if(!canvas){
        const w=image.displayWidth, h=image.displayHeight, by=Math.min(1,SIDE/Math.max(w,h))
        const wide=Math.max(1,Math.round(w*by)), high=Math.max(1,Math.round(h*by))
        canvas=turn>4 ? new OffscreenCanvas(high,wide) : new OffscreenCanvas(wide,high)
        draw=canvas.getContext('2d',{willReadFrequently:true})
        draw.globalCompositeOperation='copy'
        if(turn>1) draw.setTransform(...TURN[turn](wide,high))
        size=[wide,high]
      }
      // Shrunk before drawing: drawing a decoded frame keeps it in Chromium's
      // image cache, up to 500 MB of them.
      const small=await createImageBitmap(image,{resizeWidth:size[0],resizeHeight:size[1],resizeQuality:'high'})
      draw.drawImage(small,0,0)
      small.close()
      const pixels=new Uint32Array(draw.getImageData(0,0,canvas.width,canvas.height).data.buffer)
      // A frame that looks like the one before it only makes that one longer.
      if(!before || pixels.some((p,n)=>p!==before[n])){
        let clear=0, empty=true
        for(const p of pixels){ const a=p>>>24; if(a<250) clear++; if(a) empty=false }
        // Rounded corners and stray edge pixels don't count as see-through.
        if(clear>pixels.length*.005) seeThrough=true
        const file=new Uint8Array(await (await canvas.convertToBlob({type:'image/webp',quality:QUALITY})).arrayBuffer())
        const parts=[...webpChunks(file)].filter(c=>['ALPH','VP8 ','VP8L'].includes(c.id))
        kept.push({at:time,empty,alpha:parts.some(c=>c.id!=='VP8 '),data:join(parts.map(c=>file.subarray(c.at,c.end)))})
        before=pixels
      }
    }
    image.close()
    time+=ms
  }
  decoder.close()
  if(!kept.length) return {error:'damaged'}
  const {width,height}=canvas, end=Math.min(time,LOOP_MS), animated=kept.length>1
  kept.forEach((f,i)=>{ f.ms=Math.max(1,Math.round((kept[i+1]?.at ?? end)-f.at)) })
  return {value:{
    // The first frame that shows anything: some GIFs start with an empty one.
    still:webp(width,height,[kept.find(f=>!f.empty) ?? kept[0]]),
    ...(animated ? {anim:webp(width,height,kept)} : {}),
    animated, shortened:animated && shortened,
    fit:seeThrough || width>height*2 || height>width*2 ? 'whole' : 'fill',
  }}
}

let file, filled=0
self.onmessage=async({data:{part,more,...about}})=>{
  let answer
  try {
    file??={...about,bytes:new Uint8Array(about.size)}
    file.bytes.set(part,filled)
    filled+=part.length
    if(more) return
    answer=await remake(file)
  } catch { answer={error:'damaged'} }
  const {still,anim}=answer.value ?? {}
  self.postMessage(answer,[still,anim].flatMap(b=>b ? [b.buffer] : []))
}
