// Editor B project model: Project v2 (plan-media-studio-026 addendum B2).
// One audio/video lane: every rundown row plays its own source's video and
// audio. There is no music track and no "tracks" list in v1, and the object
// built here never carries either key (media-io.mjs refuses unknown keys on
// save and on load). Rundown order is program order; In/Out snap to frames.

const ID_CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
export function newId(n=12){
  const bytes=crypto.getRandomValues(new Uint8Array(n))
  return [...bytes].map(b=>ID_CHARS[b&63]).join('')
}
export const MIN_FRAMES=2
export const clone=v=>structuredClone(v)

export function newProject(title){
  const now=Date.now()
  return {v:2,id:newId(16),title,createdAt:now,updatedAt:now,sources:[],rundown:[],activeSource:null,output:{preset:'small',res:'source',fps:'source'}}
}
// Exactly the closed Project v2 shape (key order kept stable for byte-equal round trips).
export function toStored(p){
  return {v:2,id:p.id,title:p.title,createdAt:p.createdAt,updatedAt:Math.max(p.updatedAt,p.createdAt),
    sources:p.sources.map(s=>({id:s.id,handle:s.handle??null,label:s.label,kind:s.kind,duration:s.duration,
      video:s.video?{codec:s.video.codec,w:s.video.w,h:s.video.h,fps:s.video.fps}:null,
      audio:s.audio?{codec:s.audio.codec,rate:s.audio.rate,ch:s.audio.ch}:null,
      marks:s.marks.map(m=>({t:m.t,kind:m.kind})),pending:{in:s.pending.in,out:s.pending.out}})),
    rundown:p.rundown.map(r=>({id:r.id,src:r.src,in:r.in,out:r.out,title:r.title,mute:r.mute,gain:r.gain})),
    activeSource:p.activeSource,output:{preset:p.output.preset,res:p.output.res,fps:p.output.fps}}
}

export const length=r=>r.out-r.in
export const runtime=rows=>rows.reduce((t,r)=>t+length(r),0)
// Program start of every row (prefix sums).
export function starts(rows){ let t=0; return rows.map(r=>{ const s=t; t+=length(r); return s }) }
export function rowAt(rows,t){
  const s=starts(rows)
  for(let i=0;i<rows.length;i++) if(t<s[i]+length(rows[i]) || i===rows.length-1) return {index:i,start:s[i],local:Math.min(Math.max(t-s[i],0),length(rows[i]))}
  return null
}
// Nearest source frame (frame grid from the first timestamp at 0).
export function snap(t,fps,duration){
  const f=fps>0?fps:30
  return Math.min(Math.max(Math.round(t*f)/f,0),duration)
}
export const frame=fps=>1/(fps>0?fps:30)

// ---- time text ----
// m:ss.hh (hundredths), the editor's working format (contract E3).
export function tc(t){
  const c=Math.max(0,Math.floor(t*100+1e-6)), m=Math.floor(c/6000), s=Math.floor(c/100)%60, h=c%100
  return `${m}:${String(s).padStart(2,'0')}.${String(h).padStart(2,'0')}`
}
// m:ss, rounded down (row durations, runtime, ruler).
export function mss(t){
  const s=Math.max(0,Math.floor(t+1e-6))
  return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`
}
// "2 minutes 46", "21 seconds", "1 minute" (screen readers).
export function spoken(t){
  const s=Math.max(0,Math.floor(t+1e-6)), m=Math.floor(s/60), r=s%60
  if(!m) return `${r} second${r===1?'':'s'}`
  return r?`${m} minute${m===1?'':'s'} ${r}`:`${m} minute${m===1?'':'s'}`
}

// Unlimited undo/redo for the session: snapshots of the rundown and the
// selection, taken around every command.
export function createHistory(){
  const done=[], undone=[]
  return {
    push(entry){ done.push(entry); undone.length=0 },
    undo(){ const e=done.pop(); if(e) undone.push(e); return e },
    redo(){ const e=undone.pop(); if(e) done.push(e); return e },
    clear(){ done.length=0; undone.length=0 },
    get canUndo(){ return done.length>0 },
    get canRedo(){ return undone.length>0 },
  }
}
