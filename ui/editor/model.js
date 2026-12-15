// Clip editor project model: Project v3 (editor-imovie-027, iMovie model).
//   sources  recordings in this edit (opaque media handles, never paths)
//   clips    the primary track, in play order (magnetic: no gaps). Each clip
//            plays source [in,out] with speed / reverse / freeze frame
//            (retime.js), volume and fades, and its own sound unless muted or
//            detached.
//   audio    the connected audio lane: detached sound. An item anchored to a
//            clip (anchor = clip id) sits `at` seconds after that clip's
//            start and moves with it; an unanchored item sits at timeline
//            time `at`. There is NO music lane (owner, 2026-12-14) and no
//            titles lane yet: media-io.mjs refuses unknown keys on save/load.
// A Project v2 (Editor B rundown) upgrades 1:1: every rundown row becomes a
// clip at speed 1, gain -> volume, row title kept; nothing else changes.
import {clipLength,FREEZE_MIN} from './retime.js'

export const SCHEMA=3
const ID_CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
export function newId(n=12){
  const bytes=crypto.getRandomValues(new Uint8Array(n))
  return [...bytes].map(b=>ID_CHARS[b&63]).join('')
}
export const MIN_FRAMES=2
export const clone=v=>structuredClone(v)

export function newProject(title){
  const now=Date.now()
  return {v:SCHEMA,id:newId(16),title,createdAt:now,updatedAt:now,sources:[],clips:[],audio:[],activeSource:null,output:{preset:'small',res:'source',fps:'source'}}
}
const CLIP_DEFAULTS={title:'',speed:1,reverse:false,preservePitch:true,volume:1,fadeIn:0,fadeOut:0,mute:false,audioDetached:false,freeze:null}
export function newClip({src,in:a,out:b,...rest}){
  const c={id:newId(10),src,in:a,out:b,...CLIP_DEFAULTS}
  for(const k of Object.keys(CLIP_DEFAULTS)) if(rest[k]!==undefined) c[k]=rest[k]
  if(rest.id) c.id=rest.id
  return c
}
const AUDIO_DEFAULTS={anchor:null,at:0,speed:1,reverse:false,preservePitch:true,volume:1,fadeIn:0,fadeOut:0,mute:false}
export function newAudio({src,in:a,out:b,...rest}){
  const x={id:newId(10),src,in:a,out:b,...AUDIO_DEFAULTS}
  for(const k of Object.keys(AUDIO_DEFAULTS)) if(rest[k]!==undefined) x[k]=rest[k]
  if(rest.id) x.id=rest.id
  return x
}

// Exactly the closed Project v3 shape (key order stable for byte-equal round trips).
const clipOut=c=>({id:c.id,src:c.src,in:c.in,out:c.out,title:c.title??'',speed:c.speed??1,reverse:!!c.reverse,preservePitch:c.preservePitch!==false,
  volume:c.volume??1,fadeIn:c.fadeIn??0,fadeOut:c.fadeOut??0,mute:!!c.mute,audioDetached:!!c.audioDetached,freeze:c.freeze ? {at:c.freeze.at,dur:c.freeze.dur} : null})
const audioOut=x=>({id:x.id,src:x.src,in:x.in,out:x.out,anchor:x.anchor??null,at:x.at??0,speed:x.speed??1,reverse:!!x.reverse,preservePitch:x.preservePitch!==false,
  volume:x.volume??1,fadeIn:x.fadeIn??0,fadeOut:x.fadeOut??0,mute:!!x.mute})
export function toStored(p){
  return {v:SCHEMA,id:p.id,title:p.title,createdAt:p.createdAt,updatedAt:Math.max(p.updatedAt,p.createdAt),
    sources:p.sources.map(s=>({id:s.id,handle:s.handle??null,label:s.label,kind:s.kind,duration:s.duration,
      video:s.video?{codec:s.video.codec,w:s.video.w,h:s.video.h,fps:s.video.fps}:null,
      audio:s.audio?{codec:s.audio.codec,rate:s.audio.rate,ch:s.audio.ch}:null,
      marks:s.marks.map(m=>({t:m.t,kind:m.kind})),pending:{in:s.pending.in,out:s.pending.out}})),
    clips:p.clips.map(clipOut),
    audio:(p.audio??[]).map(audioOut),
    activeSource:p.activeSource,output:{preset:p.output.preset,res:p.output.res,fps:p.output.fps}}
}
// v2 -> v3 (pure; main's media-io.mjs validates both sides, this keeps the
// page able to upgrade anything it already holds in memory).
export function upgrade(p){
  if(!p || typeof p!=='object') return p
  if(p.v===SCHEMA) return {...p,audio:p.audio??[]}
  if(p.v!==2) return p
  const {rundown,...rest}=p
  return {...rest,v:SCHEMA,clips:(rundown??[]).map(r=>newClip({id:r.id,src:r.src,in:r.in,out:r.out,title:r.title??'',mute:!!r.mute,volume:r.gain??1})),audio:[]}
}

// Timeline arithmetic (retime-aware; the names Editor B used are kept).
export const length=clipLength
export const runtime=clips=>clips.reduce((t,c)=>t+clipLength(c),0)
// Timeline start of every clip (prefix sums).
export function starts(clips){ let t=0; return clips.map(c=>{ const s=t; t+=clipLength(c); return s }) }
export function rowAt(clips,t){
  const s=starts(clips)
  for(let i=0;i<clips.length;i++) if(t<s[i]+clipLength(clips[i]) || i===clips.length-1) return {index:i,start:s[i],local:Math.min(Math.max(t-s[i],0),clipLength(clips[i]))}
  return null
}
export const clipAt=rowAt
// Nearest source frame (frame grid from the first timestamp at 0).
export function snap(t,fps,duration){
  const f=fps>0?fps:30
  return Math.min(Math.max(Math.round(t*f)/f,0),duration)
}
export const frame=fps=>1/(fps>0?fps:30)
export const minClip=fps=>Math.max(MIN_FRAMES*frame(fps),FREEZE_MIN)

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

// Unlimited undo/redo of snapshots (Editor B). New code uses
// timeline-ops.js createCommands (batches, live drags).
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
