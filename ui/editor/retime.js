// Clip retiming (Project v3): speed, reverse and freeze frame as one time map
// shared by the preview, the export engine and the timeline UI. Pure: no DOM,
// no Mediabunny, runs in the page, the engine worker and Node.
//
// A clip plays source [in, out] at `speed` (0.1–20; 0.5 = half speed), from
// out back to in when `reverse`, and may hold one source frame (`freeze.at`)
// for `freeze.dur` seconds at the moment playback reaches that frame (iMovie's
// Add Freeze Frame; the hold is silent). Timeline length:
//   (out - in) / speed + freeze.dur
// Local time t (0 = the clip's first timeline instant) maps to source time
//   forward:  in  + p * speed
//   reverse:  out - p * speed      where p = t, or t - freeze.dur after the hold.
//
// Written for Soundstage (MIT). The split rule (both halves keep the speed and
// direction; the cut lands on the source time under the playhead) follows
// OpenCut classic's retime split (github.com/OpenCut-app/opencut-classic, MIT);
// no code was copied.

export const SPEED_MIN=0.1
export const SPEED_MAX=20
// iMovie's presets: Slow 50/25/10 %, Fast 2/4/8/20x.
export const SLOW=Object.freeze([0.5,0.25,0.1])
export const FAST=Object.freeze([2,4,8,20])
// Above this, clip sound is muted when the speed is chosen (stretching or
// resampling 8x/20x audio is noise; the Speed menu says so).
export const AUDIO_SPEED_MAX=4
export const FREEZE_DEFAULT=3
export const FREEZE_MIN=0.04
export const FREEZE_MAX=600
const EPS=1e-9

const clamp=(v,a,b)=>Math.min(Math.max(v,a),b)
export const clampSpeed=s=>Number.isFinite(s) && s>0 ? clamp(s,SPEED_MIN,SPEED_MAX) : 1
const sp=c=>c.speed>0 ? c.speed : 1

// Seconds of moving picture, the hold, and the whole clip on the timeline.
export const playLength=c=>Math.max(0,c.out-c.in)/sp(c)
export const holdLength=c=>c.freeze ? c.freeze.dur : 0
export const clipLength=c=>playLength(c)+holdLength(c)
export const isRetimed=c=>sp(c)!==1 || !!c.reverse || !!c.freeze

// Local time at which the hold starts (Infinity without a freeze).
export function holdStart(c){
  if(!c.freeze) return Infinity
  return clamp((c.reverse ? c.out-c.freeze.at : c.freeze.at-c.in)/sp(c),0,playLength(c))
}

// Local timeline time -> {t: source time, hold: inside the freeze}.
export function sourceAt(c,local){
  const L=clipLength(c), f=holdStart(c), d=holdLength(c)
  local=clamp(local,0,L)
  if(d>0 && local>=f && local<f+d) return {t:c.freeze.at,hold:true}
  const p=d>0 && local>=f+d ? local-d : local
  const t=c.reverse ? c.out-p*sp(c) : c.in+p*sp(c)
  return {t:clamp(t,Math.min(c.in,c.out),c.out),hold:false}
}
// Source time -> the first local time that shows it (after the hold when the
// frame comes later in playback order than the freeze point).
export function localAt(c,srcT){
  const p=clamp((c.reverse ? c.out-srcT : srcT-c.in)/sp(c),0,playLength(c))
  return p>holdStart(c)+EPS ? p+holdLength(c) : p
}

// The clip as timeline pieces, in local time:
//   {kind:'play', a, b, t0, t1, speed, reverse}  source [a,b] over [t0,t1)
//   {kind:'hold', at, t0, t1}                    one frame, silent
export function pieces(c){
  const out=[], s=sp(c), L=playLength(c), d=holdLength(c), f=Math.min(holdStart(c),L)
  const play=(p0,p1,t0)=>{
    if(p1-p0<=EPS) return
    const a=c.reverse ? c.out-p1*s : c.in+p0*s, b=c.reverse ? c.out-p0*s : c.in+p1*s
    out.push({kind:'play',a,b,t0,t1:t0+(p1-p0),speed:s,reverse:!!c.reverse})
  }
  play(0,f,0)
  if(d>0) out.push({kind:'hold',at:c.freeze.at,t0:f,t1:f+d})
  play(f,L,f+d)
  return out
}

// Split at local time `local`. Both halves keep speed, direction, pitch and
// volume; the left half keeps the fade-in, the right half the fade-out; the
// freeze goes with the half that plays it (a cut inside the hold divides it).
// Returns [left, right] or null when the cut is at an edge.
export function splitAt(c,local,newId){
  const L=clipLength(c), min=1e-3
  if(!(local>min && local<L-min)) return null
  const s=sp(c), f=holdStart(c), d=holdLength(c)
  const left={...c,fadeOut:0}, right={...c,id:newId(),fadeIn:0}
  if(d>0 && local>f && local<f+d){
    const at=c.freeze.at
    if(c.reverse){ left.in=at; right.out=at } else { left.out=at; right.in=at }
    left.freeze={at,dur:local-f}; right.freeze={at,dur:f+d-local}
  } else {
    const p=d>0 && local>=f+d ? local-d : local
    const cut=c.reverse ? c.out-p*s : c.in+p*s
    if(c.reverse){ left.in=cut; right.out=cut } else { left.out=cut; right.in=cut }
    if(c.freeze){ if(local>=f+d) right.freeze=null; else left.freeze=null }
  }
  left.fadeIn=Math.min(c.fadeIn||0,clipLength(left))
  right.fadeOut=Math.min(c.fadeOut||0,clipLength(right))
  return [left,right]
}

// Speed change keeps the source range; sound is muted above AUDIO_SPEED_MAX
// and fades are kept inside the new length.
export function withSpeed(c,speed){
  const next={...c,speed:clampSpeed(speed)}
  if(next.speed>AUDIO_SPEED_MAX) next.mute=true
  return fitFades(next)
}
export function fitFades(c){
  const L=clipLength(c)
  let fadeIn=clamp(c.fadeIn||0,0,L), fadeOut=clamp(c.fadeOut||0,0,L)
  if(fadeIn+fadeOut>L){ const k=L/(fadeIn+fadeOut); fadeIn*=k; fadeOut*=k }
  return {...c,fadeIn,fadeOut}
}
// Freeze the frame under local time `local` for `dur` seconds (replaces an
// existing freeze on this clip; to keep both, split first).
export function withFreeze(c,local,dur=FREEZE_DEFAULT){
  const {t}=sourceAt({...c,freeze:null},Math.min(local,playLength(c)))
  return fitFades({...c,freeze:{at:t,dur:clamp(dur,FREEZE_MIN,FREEZE_MAX)}})
}

// Gain envelope (volume x fades) at local time t, 0..4. Fades are equal-power.
export function gainAt(c,t){
  if(c.mute) return 0
  const L=clipLength(c)
  let g=c.volume ?? 1
  if(c.fadeIn>0 && t<c.fadeIn) g*=Math.sin(Math.PI/2*clamp(t/c.fadeIn,0,1))
  if(c.fadeOut>0 && t>L-c.fadeOut) g*=Math.sin(Math.PI/2*clamp((L-t)/c.fadeOut,0,1))
  return g
}

// Output frame grid: frame k of the project shows timeline time k/fps. For a
// retimed play piece, the source frame shown is the newest one whose
// timestamp is <= the mapped source time (iMovie's frame hold / drop rule):
// 60 fps at 50 % in a 30 fps project shows every source frame exactly once,
// 30 fps at 25 % shows each source frame 4 times.
export function gridFrames(t0,t1,fps){
  const k0=Math.ceil(t0*fps-1e-6), k1=Math.ceil(t1*fps-1e-6), out=[]
  for(let k=k0;k<k1;k++) out.push(k)
  return out
}
// Source time shown by a play piece at timeline time T (piece starts at T0).
export function pieceSourceAt(piece,T0,T){
  const u=Math.max(0,T-T0)*piece.speed
  return piece.reverse ? Math.max(piece.a,piece.b-u) : Math.min(piece.b,piece.a+u)
}
