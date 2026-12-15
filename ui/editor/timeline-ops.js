// Timeline operations for the iMovie-model editor (Project v3, model.js).
// Pure: every operation takes a project-like state {clips, audio} and
// returns a NEW state (inputs are never mutated), so undo is a snapshot and
// the same code runs in the page and in Node checks.
//
// The primary track is magnetic: clips are a list in play order, so deleting
// or trimming a clip closes the gap (ripple) by construction. The connected
// audio lane follows these rules:
//   - an item anchored to a clip moves, splits and is deleted with that clip;
//   - an unanchored item stays put, except that a ripple delete of primary
//     time before it pulls it left by the removed length, and an insert pushes
//     it right (OpenReel ripple-delete planner semantics);
//   - dropping an item where it would overlap another fits it into the free
//     gap at the drop point, or pushes it forward to the next gap that fits
//     (Omniclip's effect placement proposal).
// Snapping: clip edges, audio edges and the playhead within 10 screen pixels
// (scaled by zoom), as in OpenCut classic's timeline snapping.
//
// Written for Soundstage (MIT). Algorithms follow OpenCut classic
// (github.com/OpenCut-app/opencut-classic, MIT, archived), Omniclip
// (github.com/omni-media/omniclip, MIT) and OpenReel Video
// (github.com/Augani/openreel-video, MIT); no code was copied.
import {clipLength,pieces,splitAt,sourceAt,withSpeed,withFreeze,fitFades,FREEZE_DEFAULT} from './retime.js'

const EPS=1e-6
const cloneState=s=>structuredClone(s)
const lenOfAudio=x=>Math.max(0,x.out-x.in)/(x.speed>0?x.speed:1)

// ---------- layout ----------
export function layout(clips){
  const starts=[], ends=[]
  let t=0
  for(const c of clips){ starts.push(t); t+=clipLength(c); ends.push(t) }
  return {starts,ends,total:t}
}
export function clipAtTime(clips,t){
  const {starts,ends}=layout(clips)
  for(let i=0;i<clips.length;i++) if(t<ends[i]-EPS || i===clips.length-1) return {index:i,id:clips[i].id,start:starts[i],local:Math.min(Math.max(t-starts[i],0),ends[i]-starts[i])}
  return null
}
// Audio items with their absolute timeline position (start, end).
export function resolveAudio(state){
  const {starts}=layout(state.clips), at=new Map(state.clips.map((c,i)=>[c.id,starts[i]]))
  return (state.audio??[]).map(x=>{
    const base=x.anchor!==null && at.has(x.anchor) ? at.get(x.anchor) : 0
    const start=base+x.at
    return {item:x,start,end:start+lenOfAudio(x)}
  })
}
const placeAbs=(state,x,start)=>{
  if(x.anchor===null) return {...x,at:Math.max(0,start)}
  const i=state.clips.findIndex(c=>c.id===x.anchor)
  if(i<0) return {...x,anchor:null,at:Math.max(0,start)}
  return {...x,at:start-layout(state.clips).starts[i]}
}

// ---------- snapping ----------
export const SNAP_PX=10
export function snapTargets(state,{playhead=null,exclude=new Set()}={}){
  const out=new Set([0])
  const {starts,ends}=layout(state.clips)
  state.clips.forEach((c,i)=>{ if(!exclude.has(c.id)){ out.add(starts[i]); out.add(ends[i]) } })
  for(const r of resolveAudio(state)) if(!exclude.has(r.item.id)){ out.add(r.start); out.add(r.end) }
  if(Number.isFinite(playhead)) out.add(playhead)
  return [...out].sort((a,b)=>a-b)
}
// Nearest target within thresholdPx screen pixels at pxPerSec zoom.
export function snapTime(t,targets,{pxPerSec=100,thresholdPx=SNAP_PX,enabled=true}={}){
  if(!enabled || !targets.length) return {t,target:null}
  const limit=thresholdPx/Math.max(pxPerSec,1e-6)
  let best=null, dist=Infinity
  for(const x of targets){ const d=Math.abs(x-t); if(d<dist){ dist=d; best=x } }
  return dist<=limit ? {t:best,target:best} : {t,target:null}
}
// Snap a span [t, t+len) by whichever edge is closer to a target.
export function snapSpan(t,len,targets,opts){
  const a=snapTime(t,targets,opts), b=snapTime(t+len,targets,opts)
  if(a.target===null && b.target===null) return {t,target:null}
  if(b.target===null || (a.target!==null && Math.abs(a.t-t)<=Math.abs(b.t-(t+len)))) return {t:a.t,target:a.target}
  return {t:b.t-len,target:b.target}
}

// ---------- primary track edits ----------
// Index of the clip boundary nearest timeline time t (drop position).
export function dropIndex(clips,t){
  const {starts,total}=layout(clips)
  const bounds=[...starts,total]
  let best=0
  for(let i=1;i<bounds.length;i++) if(Math.abs(bounds[i]-t)<Math.abs(bounds[best]-t)) best=i
  return best
}
function shiftUnanchored(audio,from,delta){
  return audio.map(x=>x.anchor===null && x.at>=from-EPS ? {...x,at:Math.max(0,x.at+delta)} : x)
}
// Insert clips at a boundary index; unanchored audio after it moves right.
export function insertClips(state,newClips,index){
  const s=cloneState(state)
  index=Math.max(0,Math.min(index,s.clips.length))
  const at=layout(s.clips).starts[index] ?? layout(s.clips).total
  const added=newClips.reduce((t,c)=>t+clipLength(c),0)
  s.audio=shiftUnanchored(s.audio??[],at,added)
  s.clips.splice(index,0,...structuredClone(newClips))
  return s
}
export const appendClips=(state,newClips)=>insertClips(state,newClips,state.clips.length)
// W (insert at playhead): splits the clip under t and inserts between.
export function insertAtTime(state,newClips,t,newId){
  const hit=clipAtTime(state.clips,t)
  if(!hit) return insertClips(state,newClips,0)
  const len=clipLength(state.clips[hit.index])
  if(hit.local<=1e-3) return insertClips(state,newClips,hit.index)
  if(hit.local>=len-1e-3) return insertClips(state,newClips,hit.index+1)
  const split=splitClip(state,hit.id,hit.local,newId)
  return insertClips(split,newClips,hit.index+1)
}
// Split a clip at local time; audio anchored after the cut moves to the right half.
export function splitClip(state,id,local,newId){
  const i=state.clips.findIndex(c=>c.id===id)
  if(i<0) return state
  const halves=splitAt(state.clips[i],local,newId)
  if(!halves) return state
  const s=cloneState(state)
  s.clips.splice(i,1,...halves)
  const leftLen=clipLength(halves[0])
  s.audio=(s.audio??[]).map(x=>x.anchor===id && x.at>=leftLen-EPS ? {...x,anchor:halves[1].id,at:x.at-leftLen} : x)
  return s
}
// Ripple delete: clips go, the track closes up; their anchored audio goes too;
// unanchored audio after a removed span is pulled left by its length.
export function rippleDelete(state,ids){
  const kill=new Set(ids)
  const {starts,ends}=layout(state.clips)
  const spans=state.clips.map((c,i)=>kill.has(c.id) ? [starts[i],ends[i]] : null).filter(Boolean)
  const s=cloneState(state)
  s.clips=s.clips.filter(c=>!kill.has(c.id))
  s.audio=(s.audio??[]).filter(x=>!(x.anchor!==null && kill.has(x.anchor))).map(x=>{
    if(x.anchor!==null) return x
    let at=x.at
    for(const [a,b] of spans){
      if(x.at>=b-EPS) at-=b-a
      else if(x.at>a) at-=x.at-a
    }
    return {...x,at:Math.max(0,at)}
  })
  return s
}
// Delete the timeline range [t0, t1): split at both ends, ripple-delete between.
export function rippleDeleteRange(state,t0,t1,newId){
  if(!(t1-t0>1e-3)) return state
  let s=state
  for(const t of [t1,t0]){ const h=clipAtTime(s.clips,t); if(h) s=splitClip(s,h.id,h.local,newId) }
  const {starts,ends}=layout(s.clips)
  const ids=s.clips.filter((c,i)=>starts[i]>=t0-1e-3 && ends[i]<=t1+1e-3).map(c=>c.id)
  return rippleDelete(s,ids)
}
export function moveClip(state,id,toIndex){
  const from=state.clips.findIndex(c=>c.id===id)
  if(from<0) return state
  const s=cloneState(state)
  const [c]=s.clips.splice(from,1)
  s.clips.splice(Math.max(0,Math.min(toIndex,s.clips.length)),0,c)
  return s
}
export function duplicateClip(state,id,newId){
  const i=state.clips.findIndex(c=>c.id===id)
  if(i<0) return state
  return insertClips(state,[{...state.clips[i],id:newId()}],i+1)
}
// Drag an edge by delta timeline seconds ('start' or 'end'). Source limits:
// [0, duration]; minimum length minLen seconds of source. Ripple by
// construction; a freeze that falls outside the new range is dropped.
export function trimClip(state,id,edge,delta,{duration,minLen=1/30}={}){
  const i=state.clips.findIndex(c=>c.id===id)
  if(i<0) return state
  const c={...state.clips[i]}, sp=c.speed>0?c.speed:1, d=delta*sp
  const head=(edge==='start')!==!!c.reverse   // which source end moves: in (true) or out
  if(head){
    const lo=0, hi=c.out-minLen
    c.in=Math.min(Math.max(edge==='start' ? c.in+d : c.in-d,lo),Math.max(lo,hi))
  } else {
    const lo=c.in+minLen, hi=Number.isFinite(duration) ? duration : Infinity
    c.out=Math.max(Math.min(edge==='end' ? c.out+d : c.out-d,hi),Math.min(lo,hi))
  }
  if(c.freeze && (c.freeze.at<c.in-EPS || c.freeze.at>c.out+EPS)) c.freeze=null
  const s=cloneState(state)
  s.clips[i]=fitFades(c)
  return s
}
// Trim start or end of the clip under the playhead to the playhead (iMovie
// "Trim to Playhead").
export function trimToTime(state,t,{duration,minLen}={}){
  const hit=clipAtTime(state.clips,t)
  if(!hit) return state
  const len=clipLength(state.clips[hit.index])
  return hit.local<len/2 ? trimClip(state,hit.id,'start',hit.local,{duration,minLen}) : trimClip(state,hit.id,'end',hit.local-len,{duration,minLen})
}
export function updateClip(state,id,patch){
  const i=state.clips.findIndex(c=>c.id===id)
  if(i<0) return state
  const s=cloneState(state)
  s.clips[i]=fitFades({...s.clips[i],...patch})
  return s
}
export const setSpeed=(state,id,speed)=>{ const i=state.clips.findIndex(c=>c.id===id); if(i<0) return state; const s=cloneState(state); s.clips[i]=withSpeed(s.clips[i],speed); return s }
export const setFreeze=(state,id,local,dur=FREEZE_DEFAULT)=>{ const i=state.clips.findIndex(c=>c.id===id); if(i<0) return state; const s=cloneState(state); s.clips[i]=withFreeze(s.clips[i],local,dur); return s }
// iMovie Instant Replay: the range [local0, local1) of a clip plays again
// right after itself at `speed` (100/50/25/10 %).
export function instantReplay(state,id,local0,local1,speed,newId){
  let s=state, i=s.clips.findIndex(c=>c.id===id)
  if(i<0 || !(local1-local0>1e-3)) return state
  s=splitClip(s,id,local1,newId)
  s=splitClip(s,id,local0,newId)
  const mid=s.clips.findIndex(c=>c.id===id)
  const middle=local0>1e-3 ? s.clips[mid+1] : s.clips[mid]
  const at=s.clips.indexOf(middle)
  return insertClips(s,[withSpeed({...middle,id:newId(),fadeIn:0,fadeOut:0},speed)],at+1)
}

// ---------- connected audio lane ----------
// Detach Audio: the clip goes silent; its sound becomes an anchored item.
export function detachAudio(state,id,newId){
  const i=state.clips.findIndex(c=>c.id===id)
  if(i<0 || state.clips[i].audioDetached) return state
  const c=state.clips[i]
  const s=cloneState(state)
  s.clips[i]={...c,audioDetached:true}
  // One item per moving part: a freeze hold is silent, so a clip with a
  // freeze detaches as two items with the hold as the gap between them.
  const parts=pieces(c).filter(p=>p.kind==='play')
  const items=parts.map((p,k)=>({id:newId(),src:c.src,in:Math.min(p.a,p.b),out:Math.max(p.a,p.b),anchor:c.id,at:p.t0,speed:c.speed,reverse:!!c.reverse,
    preservePitch:c.preservePitch!==false,volume:c.volume??1,fadeIn:k===0 ? Math.min(c.fadeIn||0,p.t1-p.t0) : 0,fadeOut:k===parts.length-1 ? Math.min(c.fadeOut||0,p.t1-p.t0) : 0,mute:!!c.mute}))
  s.audio=[...(s.audio??[]),...items]
  return s
}
// Gap-fit placement of an audio item at absolute time t (lane has no overlaps).
export function placeAudio(state,item,t){
  const len=lenOfAudio(item)
  const others=resolveAudio(state).filter(r=>r.item.id!==item.id).sort((a,b)=>a.start-b.start)
  let start=Math.max(0,t), prevEnd=0
  for(const r of others){
    if(r.end<=start+EPS){ prevEnd=Math.max(prevEnd,r.end); continue }
    if(start+len<=r.start+EPS) break                                        // fits where dropped
    if(start<r.start && r.start-prevEnd>=len-EPS){ start=r.start-len; break } // fits in this gap, shifted left
    start=Math.max(start,r.end); prevEnd=Math.max(prevEnd,r.end)               // push forward past r
  }
  const s=cloneState(state)
  const placed=placeAbs(s,{...item},start)
  const k=s.audio.findIndex(x=>x.id===item.id)
  if(k<0) s.audio.push(placed); else s.audio[k]=placed
  return s
}
export function deleteAudio(state,ids){
  const kill=new Set(ids), s=cloneState(state)
  // Deleting detached sound leaves the clip silent (iMovie); re-attaching is undo.
  s.audio=s.audio.filter(x=>!kill.has(x.id))
  return s
}
export function updateAudio(state,id,patch){
  const k=(state.audio??[]).findIndex(x=>x.id===id)
  if(k<0) return state
  const s=cloneState(state)
  s.audio[k]={...s.audio[k],...patch}
  return s
}

// ---------- commands (undo / redo) ----------
// Snapshot commands with batches and live gestures, ported in spirit from
// OpenCut classic's Command / BatchCommand pattern (MIT):
//   run(label, op)            op(state) -> new state, one undo step
//   batch(label, [op, ...])   several ops, one undo step
//   begin(label) / live(op) / commit() / cancel()
//                             a drag: live() repaints, one undo step on commit
// get()/set(state) connect it to the editor; selection rides in the state.
export function createCommands({get,set,onChange=()=>{}}){
  const done=[], undone=[]
  let gesture=null
  const snap=()=>cloneState(get())
  function apply(label,next,before){
    if(next===before) return false
    set(next)
    done.push({label,before,after:cloneState(next)})
    undone.length=0
    onChange({label,kind:'do'})
    return true
  }
  return {
    run(label,op){ if(gesture) this.commit(); const before=snap(); return apply(label,op(cloneState(before)) ?? before,before) },
    batch(label,ops){ if(gesture) this.commit(); const before=snap(); let s=cloneState(before); for(const op of ops) s=op(s) ?? s; return apply(label,s,before) },
    begin(label){ if(gesture) this.commit(); gesture={label,before:snap()} },
    live(op){ if(!gesture) return false; set(op(cloneState(gesture.before)) ?? gesture.before); return true },
    commit(){ if(!gesture) return false; const g=gesture; gesture=null; const now=snap(); if(JSON.stringify(now)===JSON.stringify(g.before)) return false; done.push({label:g.label,before:g.before,after:now}); undone.length=0; onChange({label:g.label,kind:'do'}); return true },
    cancel(){ if(!gesture) return; set(gesture.before); gesture=null },
    undo(){ if(gesture) this.cancel(); const e=done.pop(); if(!e) return null; undone.push(e); set(cloneState(e.before)); onChange({label:e.label,kind:'undo'}); return e.label },
    redo(){ if(gesture) this.cancel(); const e=undone.pop(); if(!e) return null; done.push(e); set(cloneState(e.after)); onChange({label:e.label,kind:'redo'}); return e.label },
    clear(){ done.length=0; undone.length=0; gesture=null },
    get canUndo(){ return done.length>0 },
    get canRedo(){ return undone.length>0 },
    get size(){ return done.length },
  }
}
export {sourceAt}
