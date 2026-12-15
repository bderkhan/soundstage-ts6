// Small DOM and text helpers for the iMovie-model editor (no markup strings:
// every node is built with the DOM; positions go through CSSOM custom
// properties so the page's strict CSP holds).
import {icon} from './icons.js'

const CONTROL=/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu
export const clean=(text,max)=>String(text??'').replace(CONTROL,'').trim().slice(0,max)
export function el(tag,cls,...kids){
  const n=document.createElement(tag)
  if(cls) n.className=cls
  for(const k of kids) if(k!==null && k!==undefined && k!==false && k!=='') n.append(k)
  return n
}
export function button(cls,label,...kids){
  const b=el('button',cls,...kids); b.type='button'
  if(label){ b.setAttribute('aria-label',label); b.title=label }
  return b
}
export function attrs(n,map){ for(const [k,v] of Object.entries(map)) if(v===null || v===undefined || v===false) n.removeAttribute(k); else n.setAttribute(k,v===true?'':String(v)); return n }
export const px=(n,name,v)=>n.style.setProperty(name,`${Math.round(v*100)/100}px`)
export const pct=(n,name,v)=>n.style.setProperty(name,`${Math.round(Math.min(Math.max(v,0),1)*10000)/100}%`)
export const editable=n=>!!n?.closest?.('input,textarea,select,[contenteditable=""],[contenteditable=true]')
export const plural=(n,one,many=one+'s')=>`${n} ${n===1?one:many}`
// A caret / tick wrapper (contract plates: <i class="ei-caret">icon</i>).
export const caret=(name,extra='')=>el('i',('ei-caret '+extra).trim(),icon(name))
export const lbl=text=>el('span','ei-lbltxt',text)
export const hide=(n,on)=>{ if(n && n.hidden!==!!on) n.hidden=!!on }
// Pointer capture that never throws (a pointer that already ended, a pen lifted).
export function grab(n,pointerId){ try { n.setPointerCapture(pointerId) } catch { /* not active any more */ } }
export function setText(n,text){ if(n.textContent!==text) n.textContent=text }

// ---- time text ----
// m:ss (rounded down), h:mm:ss past an hour.
export function mss(t){
  const s=Math.max(0,Math.floor(t+1e-6)), h=Math.floor(s/3600), m=Math.floor(s/60)%60, r=s%60
  return h ? `${h}:${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}` : `${Math.floor(s/60)}:${String(r).padStart(2,'0')}`
}
// m:ss.hh, the transport's timecode.
export function tc(t){
  const c=Math.max(0,Math.floor(t*100+1e-6)), m=Math.floor(c/6000), s=Math.floor(c/100)%60, h=c%100
  return `${m}:${String(s).padStart(2,'0')}.${String(h).padStart(2,'0')}`
}
// m:ss.d (trim readouts).
export function tc1(t){
  const c=Math.max(0,Math.floor(t*10+1e-6)), m=Math.floor(c/600), s=Math.floor(c/10)%60
  return `${m}:${String(s).padStart(2,'0')}.${c%10}`
}
export function spoken(t){
  const s=Math.max(0,Math.round(t)), m=Math.floor(s/60), r=s%60
  if(!m) return `${r} second${r===1?'':'s'}`
  return r ? `${m} minute${m===1?'':'s'} ${r}` : `${m} minute${m===1?'':'s'}`
}
export const mb=bytes=>bytes>=1e9 ? `${(bytes/1e9).toFixed(bytes<1e10?1:0)} GB` : bytes>=1e6 ? `${Math.round(bytes/1e6)} MB` : `${Math.max(1,Math.round(bytes/1e3))} KB`
// Speed as the contract writes it: 0.5×, 2×, 0.25×, 1.5×.
export function speedText(s){
  const v=Math.round(s*100)/100
  return `${String(v)}×`
}
export function speedWords(s){
  if(s===1) return 'normal speed'
  if(s===0.5) return 'half speed'
  if(s===0.25) return 'quarter speed'
  return `${String(Math.round(s*100)/100)} times speed`
}

// ---- clip file names ----
// Clip That names files Soundstage_Clip_<channel>_<YYYYMMDD-HHMMSS>[-n].<ext>.
const CLIP_RE=/^Soundstage_Clip_(.+?)_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?$/i
export const stripExt=name=>String(name||'').replace(/\.[A-Za-z0-9]{1,5}$/,'')
export function clipName(fileName){
  const base=stripExt(fileName)
  const m=CLIP_RE.exec(base)
  if(m) return clean(`${m[1].replace(/_+/g,' ')} ${m[5]}:${m[6]}`,80)
  return clean(base,80) || 'Recording'
}
// Middle ellipsis for other names (the tail keeps the distinguishing part).
export function midCut(text,max=30){
  const s=String(text)
  if(s.length<=max) return s
  const tail=Math.min(10,Math.floor(max/3))
  return `${s.slice(0,max-tail-1)}…${s.slice(-tail)}`
}
export function isClipThat(fileName){ return CLIP_RE.test(stripExt(fileName)) }
// Browser tile label. Every Clip That file starts "Soundstage_Clip_", so a plain
// end-ellipsis hides the part that tells tiles apart. Clip That stamps
// (<channel>_YYYYMMDD-HHMMSS[-n], also YYYY-MM-DD_HH-MM[-SS]; local time) read
// "Dec 14 · 22:13"; any other name is cut in the middle by CSS: head
// ellipsises, tail (the last 8 characters) stays. Returns {head, tail, words}.
const STAMP_RE=/^Soundstage_Clip_(?:(.+?)_)?(\d{4})-?(\d{2})-?(\d{2})[-_](\d{2})-?(\d{2})(?:-?\d{2})?(?:-(\d+))?$/i
export function tileName(fileName,now=new Date()){
  const base=clean(stripExt(fileName),200) || 'Recording'
  const m=STAMP_RE.exec(base)
  if(m){
    const [y,mo,d,h,mi]=m.slice(2,7).map(Number)
    const at=new Date(y,mo-1,d,h,mi)
    if(at.getMonth()===mo-1 && at.getDate()===d && h<24 && mi<60){
      const opt={month:'short',day:'numeric',...(y!==now.getFullYear()?{year:'numeric'}:{})}
      // a second clip in the same second gets "-2": keep them apart as "(2)"
      const hm=`${m[5]}:${m[6]}${m[7] ? ` (${m[7]})` : ''}`, day=at.toLocaleDateString(undefined,opt)
      const ch=m[1] ? clean(m[1].replace(/_+/g,' '),48) : ''
      return {head:`${day} · ${hm}`,tail:'',words:`${ch ? `${ch}, ` : ''}${at.toLocaleDateString(undefined,{...opt,month:'long'})}, ${hm}`}
    }
  }
  const cs=Array.from(base), cut=cs.length>12 ? cs.length-8 : cs.length
  return {head:cs.slice(0,cut).join(''),tail:cs.slice(cut).join(''),words:base}
}

// ---- day groups ----
export function dayOf(ms,now=new Date()){
  const d=new Date(ms), a=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime()
  const day=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime()
  const diff=Math.round((a-day)/86400000)
  if(diff<=0) return {key:'today',label:'Today'}
  if(diff===1) return {key:'yesterday',label:'Yesterday'}
  return {key:`d${day}`,label:d.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric',...(d.getFullYear()!==now.getFullYear()?{year:'numeric'}:{})})}
}

// ---- slider (role=slider span; the CSS draws .ei-slider > i at --v) ----
// value 0..1 in, onInput(v, {done}) out. Arrow keys step, Home/End ends.
export function slider({label,value=0,step=0.05,text=v=>`${Math.round(v*100)}%`,onInput,cls=''}){
  const fill=el('i','')
  const s=el('span',('ei-slider '+cls).trim(),fill)
  attrs(s,{role:'slider',tabindex:'0','aria-label':label,'aria-valuemin':'0','aria-valuemax':'100'})
  let v=value
  const paint=()=>{ pct(s,'--v',v); s.setAttribute('aria-valuenow',String(Math.round(v*100))); s.setAttribute('aria-valuetext',text(v)) }
  const set=(nv,done=false)=>{ nv=Math.min(Math.max(nv,0),1); if(nv===v && !done) return; v=nv; paint(); onInput?.(v,{done}) }
  s.addEventListener('pointerdown',e=>{
    if(e.button!==0) return
    e.preventDefault(); e.stopPropagation()
    grab(s,e.pointerId); s.focus()
    const at=ev=>{ const b=s.getBoundingClientRect(); return (ev.clientX-b.left)/Math.max(1,b.width) }
    set(at(e))
    const move=ev=>set(at(ev))
    const up=ev=>{ s.removeEventListener('pointermove',move); s.removeEventListener('pointerup',up); s.removeEventListener('pointercancel',up); set(at(ev),true) }
    s.addEventListener('pointermove',move); s.addEventListener('pointerup',up); s.addEventListener('pointercancel',up)
  })
  s.addEventListener('keydown',e=>{
    const d={ArrowRight:step,ArrowUp:step,ArrowLeft:-step,ArrowDown:-step,PageUp:step*4,PageDown:-step*4}[e.key]
    if(d!==undefined){ e.preventDefault(); e.stopPropagation(); set(v+d,true); return }
    if(e.key==='Home'||e.key==='End'){ e.preventDefault(); e.stopPropagation(); set(e.key==='Home'?0:1,true) }
  })
  paint()
  return {el:s,get value(){ return v },set(nv){ v=Math.min(Math.max(nv,0),1); paint() }}
}

// A check box row (.ei-opt[role=checkbox]) with .oa-check.
export function option({title,hint,checked,onChange}){
  const box=el('span','oa-check'+(checked?'':' is-off'),checked?icon('check'):null)
  const o=el('div','ei-opt',box,el('b','',title),hint?el('small','',hint):null)
  attrs(o,{role:'checkbox',tabindex:'0','aria-checked':String(!!checked)})
  let on=!!checked, disabled=false
  const paint=()=>{
    o.setAttribute('aria-checked',String(on))
    box.className='oa-check'+(on?'':' is-off')
    box.replaceChildren(...(on?[icon('check')]:[]))
  }
  const flip=()=>{ if(disabled) return; on=!on; paint(); onChange?.(on) }
  o.addEventListener('click',flip)
  o.addEventListener('keydown',e=>{ if(e.key===' '||e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); flip() } })
  return {el:o,get checked(){ return on },set(v){ on=!!v; paint() },disable(v,why=''){ disabled=!!v; attrs(o,{'aria-disabled':v?'true':null,title:v?why:null}) }}
}

// .oa-seg radiogroup of [value, text]; arrows move.
export function segmented(name,items,value,onPick){
  const g=el('span','oa-seg'); attrs(g,{role:'radiogroup','aria-label':name})
  const set=v=>{ for(const r of g.children){ const on=r.dataset.v===String(v); r.setAttribute('aria-checked',String(on)); r.tabIndex=on?0:-1 } }
  for(const [v,text] of items){
    const r=el('span','',text); attrs(r,{role:'radio'}); r.dataset.v=String(v)
    r.addEventListener('click',()=>{ set(v); onPick(v) })
    r.addEventListener('keydown',e=>{ if(e.key===' '||e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); r.click() } })
    g.append(r)
  }
  g.addEventListener('keydown',e=>{
    const list=[...g.children], at=list.indexOf(document.activeElement)
    const d={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key]
    if(at<0 || !d) return
    e.preventDefault(); e.stopPropagation()
    const n=list[(at+d+list.length)%list.length]; n.click(); n.focus()
  })
  set(value)
  return {el:g,set}
}

// One SVG waveform path from peaks over [a,b] of `duration` (reverse flips).
export function wavePath(peaks,duration,a,b,{reverse=false,bins=120}={}){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  svg.setAttribute('class','ei-wave'); svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox',`0 0 ${bins} 100`); svg.setAttribute('preserveAspectRatio','none')
  if(peaks?.length && duration>0 && b>a){
    let max=0.02; for(const v of peaks) if(v>max) max=v
    const top=[], bottom=[]
    for(let k=0;k<bins;k++){
      const f0=(reverse ? bins-k-1 : k)/bins, f1=(reverse ? bins-k : k+1)/bins
      const t0=a+(b-a)*f0, t1=a+(b-a)*f1
      const i0=Math.floor(t0/duration*peaks.length), i1=Math.max(i0+1,Math.ceil(t1/duration*peaks.length))
      let v=0; for(let j=Math.max(0,i0);j<Math.min(peaks.length,i1);j++) if(peaks[j]>v) v=peaks[j]
      const h=Math.max(1,Math.sqrt(v/max)*48)
      top.push(`${k} ${50-h}`,`${k+1} ${50-h}`); bottom.push(`${k+1} ${50+h}`,`${k} ${50+h}`)
    }
    path.setAttribute('d',`M${top.join('L')}L${bottom.join('L')}Z`)
  }
  svg.append(path)
  return svg
}
// A fade triangle (fill only, inside the audio strip).
export function fadeShape(side){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'), p=document.createElementNS(ns,'polygon')
  svg.setAttribute('class',`ei-fade ${side==='in'?'is-in':'is-out'}`); svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox','0 0 10 10'); svg.setAttribute('preserveAspectRatio','none')
  p.setAttribute('points',side==='in' ? '0,0 10,0 0,10' : '0,0 10,0 10,10')
  svg.append(p)
  return svg
}
