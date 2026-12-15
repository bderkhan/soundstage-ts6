// The movie timeline (contract §4.4, §5.3–§5.7): one magnetic primary track
// (filmstrip over its own waveform) and the connected detached-audio lane.
// Every time position is a CSSOM custom property (--x / --w in px); clips are
// keyed DOM nodes reused across renders so focus and pictures survive edits.
// Gestures (trim, reorder, speed bar, volume line, fades, audio moves) run as
// one live undo step each through ctx.begin / live / commit.
import {icon} from './icons.js'
import {attrs,button,el,fadeShape,grab,hide,mss,pct,px,setText,slider,speedText,speedWords,spoken,tc1,wavePath} from './dom.js'
import * as T from './timeline-ops.js'
import {clipLength,holdLength,playLength,sourceAt,SPEED_MIN,SPEED_MAX,FREEZE_MIN,FREEZE_MAX} from './retime.js'

const STOPS=[0.1,0.25,0.5,1,2,4,8,20]
const RULER_STEPS=[1,2,5,10,15,30,60,120,300,600,900,1800,3600]
const P_MIN=0.25, P_MAX=320
export const isFreezeClip=c=>!!c.freeze && playLength(c)<=0.1
export function tagsOf(c){
  const out=[]
  if(isFreezeClip(c)) out.push(['snowflake',`${c.freeze.dur.toFixed(1)} s`])
  else {
    if(c.speed<1) out.push(['turtle',speedText(c.speed)])
    else if(c.speed>1) out.push(['rabbit',speedText(c.speed)])
    if(c.reverse) out.push(['rewind','Rev'])
    if(c.freeze) out.push(['snowflake',`${c.freeze.dur.toFixed(1)} s`])
  }
  return out
}
const lenOfAudio=x=>Math.max(0,x.out-x.in)/(x.speed>0?x.speed:1)

export function createTimeline(ctx){
  // ---------------- view state ----------------
  let pps=40, zoomV=0.5, fitted=true
  const nodes=new Map()     // clip id -> {n, key...}
  const anodes=new Map()    // audio id -> node
  let gesture=null          // active pointer gesture (see below)
  let preview=null          // {dx: Map id->px, slot:{x,w,label}|null} during drags
  let ghostN=null, slotN=null, speedN=null
  let trackV=72
  const zFromP=p=>Math.log(p/P_MIN)/Math.log(P_MAX/P_MIN)
  const pFromZ=z=>P_MIN*Math.pow(P_MAX/P_MIN,Math.min(Math.max(z,0),1))

  // ---------------- DOM ----------------
  const sec=el('section','ei-tl'); sec.id='edTimeline'; sec.setAttribute('aria-label','Movie timeline')
  const hsplit=el('div','ei-hsplit'); attrs(hsplit,{role:'separator','aria-orientation':'horizontal','aria-label':'Resize timeline',tabindex:'0'})
  const rt=el('span','ei-tl__rt')
  const mag=button('oa-icbtn ei-mag','',icon('magnet')); mag.id='edMagnet'
  const zOut=button('oa-icbtn','Zoom out (Ctrl+minus)',icon('zoom-out'))
  const zIn=button('oa-icbtn','Zoom in (Ctrl+plus)',icon('zoom-in'))
  const zoom=slider({label:'Zoom',value:0.5,step:0.05,text:()=>`${Math.round(pps)} pixels per second`,onInput:v=>setZoom(v,{anchor:'playhead'})})
  const fit=button('oa-btn oa-btn--sm','',el('span','','Fit')); fit.id='edFit'; fit.title='Zoom to fit (Shift+Z)'
  const bar=el('div','ei-tl__bar',el('h2','','Movie'),rt,el('span','ei-tl__sp'),mag,el('span','ei-vline'),el('span','ei-zoom',zOut,zoom.el,zIn),fit)
  const ruler=el('div','ei-ruler'); ruler.setAttribute('aria-hidden','true')
  const track=el('div','ei-track'); track.id='edTrack'; attrs(track,{role:'listbox','aria-orientation':'horizontal','aria-label':'Movie'})
  const lane=el('div','ei-lane'); lane.id='edAudioLane'; attrs(lane,{role:'listbox','aria-orientation':'horizontal','aria-label':'Detached audio'})
  const ph=el('div','ei-ph'); ph.id='edPlayhead'; ph.setAttribute('aria-hidden','true')
  const skim=el('div','ei-skimln'); skim.setAttribute('aria-hidden','true'); skim.hidden=true
  const snapln=el('div','ei-snapln'); snapln.setAttribute('aria-hidden','true'); snapln.hidden=true
  const snaplbl=el('span','ei-snaplbl'); snaplbl.hidden=true
  const empty=el('div','ei-tl__empty',el('b','','Drag clips here to start your movie'),el('span','','Or point at a clip and press ',el('span','oa-kbd','E'),'. Right-click a clip for more.'))
  const lanes=el('div','ei-tl__lanes',ruler,track,lane,ph,skim,snapln,snaplbl,empty)
  const sc=el('div','ei-tl__sc',lanes)
  sec.append(hsplit,bar,sc)

  const lanesLeft=()=>lanes.getBoundingClientRect().left
  const timeAt=clientX=>Math.max(0,(clientX-lanesLeft())/pps)
  const total=()=>T.layout(ctx.project?.clips ?? []).total

  function fitPps(){ const w=Math.max(200,sc.clientWidth-24); return Math.min(P_MAX,Math.max(P_MIN,w/Math.max(1,total()+6))) }
  function setZoom(v,{anchor='playhead',clientX=null}={}){
    const before=pps
    zoomV=Math.min(Math.max(v,0),1); pps=pFromZ(zoomV); fitted=false
    zoom.set(zoomV)
    // keep the anchor (playhead or pointer) where it was on screen
    const t=clientX!==null ? timeAt(clientX) : ctx.playhead
    const screenX=t*before-sc.scrollLeft
    render()
    sc.scrollLeft=Math.max(0,t*pps-screenX)
  }
  function zoomBy(f,opts){ setZoom(zFromP(Math.min(P_MAX,Math.max(P_MIN,pps*f))),opts) }
  function zoomFit(){ pps=fitPps(); zoomV=zFromP(pps); zoom.set(zoomV); fitted=true; render(); sc.scrollLeft=0 }

  // ---------------- render ----------------
  function render(){
    const p=ctx.project
    if(!p) return
    // Fit follows the movie length, but never mid-gesture: a trim/speed drag changes the length,
    // and re-fitting under the pointer would slide the edge away and break snapping.
    // The gesture's up/cancel render() re-fits once.
    if(fitted && !gesture) { pps=fitPps(); zoomV=zFromP(pps); zoom.set(zoomV) }
    trackV=parseFloat(getComputedStyle(ctx.app).getPropertyValue('--ei-tr-v'))||72
    const {starts,ends,total:tot}=T.layout(p.clips)
    const n=p.clips.length
    rt.replaceChildren(...(n ? [el('b','',mss(tot)),` · ${n===1?'1 clip':`${n} clips`}`] : ['Empty']))
    mag.setAttribute('aria-pressed',String(ctx.snapping))
    const ml=ctx.snapping ? 'Snapping on (Shift+M)' : 'Snapping off (Shift+M)'
    mag.setAttribute('aria-label',ml); mag.title=ml
    for(const b of [zOut,zIn,fit]) b.disabled=!n
    const width=Math.max(sc.clientWidth-24,(tot+6)*pps)
    lanes.style.width=`${Math.round(width)}px`
    renderRuler(width)
    hide(empty,n>0)
    // clips
    const seen=new Set()
    p.clips.forEach((c,i)=>{ seen.add(c.id); renderClip(c,i,starts[i],ends[i]-starts[i]) })
    for(const [id,r] of nodes) if(!seen.has(id)){ r.n.remove(); nodes.delete(id) }
    // order in DOM = play order (screen readers read the listbox in order)
    const want=p.clips.map(c=>nodes.get(c.id).n)
    if(want.some((x,k)=>track.children[k]!==x)) track.prepend(...want)
    // roving tab stop
    const selId=ctx.sel?.kind==='clip' ? ctx.sel.id : null
    want.forEach((x,k)=>{ x.tabIndex=(selId ? x.dataset.id===selId : k===0) ? 0 : -1 })
    track.setAttribute('aria-label',n ? `Movie, ${n===1?'1 clip':`${n} clips`}, ${spoken(tot)}` : 'Movie, empty')
    // audio lane
    const aseen=new Set()
    for(const r of T.resolveAudio(p)){ aseen.add(r.item.id); renderAudio(r) }
    for(const [id,a] of anodes) if(!aseen.has(id)){ a.n.remove(); anodes.delete(id) }
    renderOverlays()
    paintPlayhead()
  }
  function renderRuler(width){
    const step=RULER_STEPS.find(s=>s*pps>=56) ?? 3600
    const kids=[]
    for(let t=0;t*pps<width;t+=step){ const s=el('span','',mss(t)); px(s,'--x',t*pps); kids.push(s) }
    if(ruler.children.length!==kids.length || [...ruler.children].some((s,k)=>s.textContent!==kids[k].textContent || s.style.getPropertyValue('--x')!==kids[k].style.getPropertyValue('--x'))) ruler.replaceChildren(...kids)
  }
  function nameOf(c){ const s=ctx.sourceOf(c); return c.title || s?.label || 'Clip' }
  function clipLabel(c,len){
    if(isFreezeClip(c)) return `Freeze frame, ${spoken(c.freeze.dur)}`
    const bits=[nameOf(c)]
    if(c.speed!==1) bits.push(speedWords(c.speed))
    if(c.reverse) bits.push('reversed')
    if(c.freeze) bits.push(`freezes for ${spoken(c.freeze.dur)}`)
    if(c.mute) bits.push('muted')
    if(c.audioDetached) bits.push('audio detached')
    if(ctx.isMissing(c)) bits.push('file missing')
    bits.push(mss(len))
    return bits.join(', ')
  }
  function renderClip(c,i,start,len){
    let r=nodes.get(c.id)
    if(!r){
      const v=el('div','ei-clip__v'), top=el('div','ei-clip__top'), a=el('div','ei-clip__a')
      const tin=el('span','ei-trim is-in'), tout=el('span','ei-trim is-out')
      for(const t of [tin,tout]) attrs(t,{role:'slider',tabindex:'-1'})
      const n=el('div','ei-clip',v,a,tin,tout); n.dataset.id=c.id
      attrs(n,{role:'option','aria-selected':'false'})
      v.append(top)
      r={n,v,top,a,tin,tout,film:'',wave:'',imgs:[]}
      nodes.set(c.id,r)
    }
    const {n,top,a}=r
    const x=start*pps, w=Math.max(4,len*pps-2)
    px(n,'--x',x); px(n,'--w',w)
    const dx=preview?.dx?.get(c.id) ?? 0
    if(dx) px(n,'--dx',dx); else n.style.removeProperty('--dx')
    const sel=ctx.sel?.kind==='clip' && ctx.sel.id===c.id
    n.setAttribute('aria-selected',String(sel))
    n.classList.toggle('is-freeze',isFreezeClip(c))
    n.classList.toggle('is-muted',!!c.mute)
    n.classList.toggle('is-trimming',gesture?.kind==='trim' && gesture.id===c.id)
    n.classList.toggle('is-lifted',gesture?.kind==='move' && gesture.id===c.id && gesture.moved)
    n.setAttribute('aria-label',clipLabel(c,len))
    // name chip (or the live length while trimming) + tags
    const trimming=gesture?.kind==='trim' && gesture.id===c.id
    const kids=[]
    if(trimming){
      const d=len-gesture.len0
      kids.push(el('span','ei-clip__len',mss(len),' ',el('span','',`${d<0?'−':'+'}${mss(Math.abs(d))}`)))
    } else if(!isFreezeClip(c)) kids.push(el('span','ei-clip__name',nameOf(c)))
    else kids.push(el('span',''))
    const tags=tagsOf(c)
    if(tags.length && w>=48) kids.push(el('span','ei-tags',...tags.map(([ic,t])=>el('span','ei-tag',icon(ic),t))))
    top.replaceChildren(...kids)
    // pictures
    const missing=ctx.isMissing(c)
    if(missing){
      if(r.film!=='missing'){ r.film='missing'; r.v.replaceChildren(el('div','ei-tile__slate',icon('circle-alert'),el('span','','File missing')),top) }
    } else if(!(trimming || gesture?.kind==='speed' && gesture.id===c.id)) paintFilm(r,c,w)
    // sound
    const s=ctx.sourceOf(c), rec=s && ctx.recOfSource(s)
    a.classList.toggle('is-detached',!!c.audioDetached)
    const wkey=[c.audioDetached,c.mute,isFreezeClip(c),c.in,c.out,c.reverse,Math.round(w/6),!!rec?.peaks].join('|')
    if(r.wave!==wkey){
      r.wave=wkey
      const ak=[]
      if(c.audioDetached) ak.push(el('span','ei-clip__mute',icon('unlink'),el('span','','Audio below')))
      else if(isFreezeClip(c) || !s?.audio) {}
      else {
        if(rec?.peaks) ak.push(wavePath(rec.peaks,s.duration,c.in,c.out,{reverse:c.reverse,bins:Math.max(8,Math.min(600,Math.round(w/3)))}))
        else if(rec) ctx.wantPeaks(rec)
        if(c.mute) ak.push(el('span','ei-clip__mute',icon('volume-x')))
      }
      a.replaceChildren(...ak)
      r.vline=null; r.fades=null
    }
    // selected clip: volume line + fade corners
    a.querySelectorAll(':scope>.ei-vline-db,:scope>.ei-fade,:scope>.ei-fadeh').forEach(x=>x.remove())
    if(sel && !c.audioDetached && !isFreezeClip(c) && s?.audio){
      const vl=el('span','ei-vline-db'); attrs(vl,{role:'slider',tabindex:'-1','aria-label':`Volume of ${nameOf(c)}`,'aria-valuetext':`${Math.round(c.volume*100)}%`})
      vl.style.setProperty('--y',`${Math.round((1-Math.sqrt(Math.min(c.volume,4)/4))*1000)/10}%`)
      a.append(vl)
      for(const side of ['in','out']){
        const f=side==='in'?c.fadeIn:c.fadeOut
        if(f>0){ const sv=fadeShape(side); px(sv,'--f',f*pps); a.append(sv) }
        const h=el('span',`ei-fadeh is-${side}`); h.dataset.side=side; px(h,'--f',f*pps)
        attrs(h,{'aria-hidden':'true',title:side==='in'?'Drag to fade in':'Drag to fade out'})
        a.append(h)
      }
    }
    // trim grips
    const nm=nameOf(c)
    for(const [t,edge] of [[r.tin,'start'],[r.tout,'end']]){
      attrs(t,{'aria-label':`Trim ${edge} of ${nm}`,'aria-valuetext':`${mss(len)} long`})
      t.tabIndex=sel ? 0 : -1
      t.dataset.edge=edge
    }
  }
  function paintFilm(r,c,w){
    const s=ctx.sourceOf(c), rec=s && ctx.recOfSource(s)
    const tileW=trackV*16/9
    const n=Math.max(1,Math.min(80,Math.ceil(w/tileW)))
    const len=clipLength(c)
    const times=[]
    for(let k=0;k<n;k++){ const local=Math.min(len,(k+0.5)*tileW/pps); const t=sourceAt(c,local).t; times.push(Math.round(t*20)/20) }
    const key=times.join(',')+'|'+(rec?.handle||'')+'|'+!!rec?.meta
    if(r.film===key) return
    const wasMissing=r.film==='missing'
    r.film=key
    if(r.imgs.length!==n || wasMissing){
      r.imgs=times.map(()=>{ const i=el('img',''); i.alt=''; i.decoding='async'; return i })
      r.v.replaceChildren(...r.imgs,r.top)
    }
    if(!rec?.meta?.video?.decodable) return
    times.forEach((t,k)=>{
      const img=r.imgs[k]
      void ctx.frame(rec,t,160,90).then(url=>{ if(url && r.film===key && img.src!==url) img.src=url })
    })
  }
  function renderAudio({item:x,start,end}){
    let a=anodes.get(x.id)
    if(!a){
      const n=el('div','ei-aclip'); n.dataset.id=x.id; attrs(n,{role:'option','aria-selected':'false',tabindex:'-1'})
      a={n,wave:''}; anodes.set(x.id,a); lane.append(n)
    }
    const w=Math.max(4,(end-start)*pps-2)
    px(a.n,'--x',start*pps); px(a.n,'--w',w)
    const dx=preview?.dx?.get(x.id) ?? 0
    if(dx) px(a.n,'--dx',dx); else a.n.style.removeProperty('--dx')
    const sel=ctx.sel?.kind==='audio' && ctx.sel.id===x.id
    a.n.setAttribute('aria-selected',String(sel)); a.n.tabIndex=sel?0:-1
    a.n.classList.toggle('is-muted',!!x.mute)
    const s=ctx.project.sources.find(z=>z.id===x.src), rec=s && ctx.recOfSource(s)
    const owner=ctx.project.clips.find(c=>c.id===x.anchor)
    const name=`${owner ? nameOf(owner) : s?.label || 'Clip'} audio`
    a.n.setAttribute('aria-label',`${name}${x.mute?', muted':''}, ${mss(end-start)}`)
    const key=[x.in,x.out,x.reverse,Math.round(w/6),!!rec?.peaks,name,x.mute].join('|')
    if(a.wave!==key){
      a.wave=key
      const kids=[]
      if(rec?.peaks) kids.push(wavePath(rec.peaks,s.duration,x.in,x.out,{reverse:x.reverse,bins:Math.max(8,Math.min(600,Math.round(w/3)))}))
      else if(rec) ctx.wantPeaks(rec)
      kids.push(el('span','',icon(x.mute?'volume-x':'audio-lines'),name))
      a.n.replaceChildren(...kids)
    }
  }
  function renderOverlays(){
    // slot (insert / reorder landing)
    const slot=preview?.slot
    if(slot){
      slotN??=el('div','ei-slot'); slotN.setAttribute('aria-hidden','true')
      px(slotN,'--x',slot.x); px(slotN,'--w',Math.max(8,slot.w-2)); setText(slotN,slot.label)
      if(!slotN.isConnected) track.append(slotN)
    } else slotN?.remove()
    track.classList.toggle('is-ripple',!!preview)
    // trim ghost (reach bar)
    const g=gesture?.kind==='trim' ? gesture : null
    const gc=g && ctx.project.clips.find(c=>c.id===g.id)
    if(gc && !isFreezeClip(gc)){
      const s=ctx.sourceOf(gc), sp=gc.speed>0?gc.speed:1, D=s.duration
      const i=ctx.project.clips.indexOf(gc), start=T.layout(ctx.project.clips).starts[i]
      const lead=gc.reverse ? (D-gc.out) : gc.in
      ghostN??=el('div','ei-ghost',el('i','')); ghostN.setAttribute('aria-hidden','true')
      px(ghostN,'--x',(start-lead/sp)*pps); px(ghostN,'--w',D/sp*pps)
      pct(ghostN.firstChild,'--a',lead/D); pct(ghostN.firstChild,'--k',(gc.out-gc.in)/D)
      if(!ghostN.isConnected) track.append(ghostN)
    } else ghostN?.remove()
    // speed bar above the clip whose Speed popover is open
    const sid=ctx.speedFor()
    const sc2=sid && ctx.project.clips.find(c=>c.id===sid)
    if(sc2 && !isFreezeClip(sc2)){
      const i=ctx.project.clips.indexOf(sc2), start=T.layout(ctx.project.clips).starts[i], len=clipLength(sc2)
      if(!speedN){
        speedN=el('div','ei-speedbar',el('b',''))
        attrs(speedN,{role:'slider',tabindex:'0','aria-valuemin':String(SPEED_MIN),'aria-valuemax':String(SPEED_MAX)})
        speedN.addEventListener('pointerdown',speedDown)
        speedN.addEventListener('keydown',speedKey)
      }
      speedN.dataset.id=sc2.id
      px(speedN,'--x',start*pps); px(speedN,'--w',Math.max(16,len*pps-2))
      attrs(speedN,{'aria-label':`Speed of ${nameOf(sc2)}`,'aria-valuenow':String(sc2.speed),'aria-valuetext':`${String(Math.round(sc2.speed*100)/100)} times, ${mss(len)}`})
      if(!speedN.isConnected) track.append(speedN)
    } else speedN?.remove()
  }
  function paintPlayhead(){ px(ph,'--x',ctx.playhead*pps) }
  // Keep the playhead in view while playing.
  function follow(){
    const x=ctx.playhead*pps, l=sc.scrollLeft, w=sc.clientWidth
    if(x<l+12 || x>l+w-36) sc.scrollLeft=Math.max(0,x-w*0.25)
  }
  function showSnap(t,label){
    if(t===null){ snapln.hidden=true; snaplbl.hidden=true; return }
    px(snapln,'--x',t*pps); px(snaplbl,'--x',t*pps)
    snaplbl.replaceChildren(icon('magnet'),label)
    snapln.hidden=false; snaplbl.hidden=false
  }

  // ---------------- snapping ----------------
  function targetsFor(state,{excludeFrom=null,exclude=new Set()}={}){
    const out=new Map()   // time -> label
    const {starts,ends}=T.layout(state.clips)
    state.clips.forEach((c,i)=>{ if(excludeFrom!==null && i>=excludeFrom) return; if(exclude.has(c.id)) return; out.set(starts[i],'Clip edge'); out.set(ends[i],'Clip edge') })
    for(const r of T.resolveAudio(state)) if(!exclude.has(r.item.id)){ if(!out.has(r.start)) out.set(r.start,'Audio edge'); if(!out.has(r.end)) out.set(r.end,'Audio edge') }
    out.set(ctx.playhead,'Playhead')
    return out
  }
  function snap(t,targets,ev){
    if(!ctx.snapping || ev?.altKey) return {t,label:null}
    const r=T.snapTime(t,[...targets.keys()],{pxPerSec:pps,thresholdPx:T.SNAP_PX})
    return r.target===null ? {t,label:null} : {t:r.t,label:targets.get(r.target)}
  }

  // ---------------- gestures on the track ----------------
  function edgeHit(clientX){
    const p=ctx.project; if(!p?.clips.length) return null
    const t=timeAt(clientX), {starts,ends}=T.layout(p.clips)
    let best=null, dist=Infinity
    p.clips.forEach((c,i)=>{
      for(const [edge,at] of [['start',starts[i]],['end',ends[i]]]){
        const d=Math.abs(at-t)*pps
        // At a boundary, the side the pointer is on decides which clip trims.
        const side=edge==='start' ? t>=at : t<=at
        if(d<=8 && (d<dist || d===dist && side)){ dist=d; best={id:c.id,edge,index:i} }
      }
    })
    return best
  }
  function selectClip(id,{focus=false}={}){ ctx.select({kind:'clip',id}); if(focus) nodes.get(id)?.n.focus({preventScroll:true}) }
  track.addEventListener('pointermove',e=>{
    if(gesture) return
    const hit=edgeHit(e.clientX)
    track.style.cursor=hit ? 'ew-resize' : ''
    skimAt(e)
  })
  lanes.addEventListener('pointermove',e=>{ if(!gesture && !track.contains(e.target)) skimAt(e) })
  lanes.addEventListener('pointerleave',()=>{ skim.hidden=true; ctx.skimMovie(null) })
  function skimAt(e){
    if(!ctx.project?.clips.length){ skim.hidden=true; return }
    const t=timeAt(e.clientX)
    if(t>total()){ skim.hidden=true; ctx.skimMovie(null); return }
    px(skim,'--x',t*pps); skim.hidden=false
    if(track.contains(e.target)) ctx.skimMovie(t); else ctx.skimMovie(null)
  }
  track.addEventListener('pointerdown',e=>{
    if(e.button!==0 || gesture) return
    if(e.target.closest('.ei-speedbar')) return
    const vl=e.target.closest('.ei-vline-db'), fh=e.target.closest('.ei-fadeh')
    const clipN=e.target.closest('.ei-clip')
    if(vl && clipN) return volumeDown(e,clipN.dataset.id)
    if(fh && clipN) return fadeDown(e,clipN.dataset.id,fh.dataset.side)
    const grip=e.target.closest('.ei-trim')
    const hit=grip && clipN ? {id:clipN.dataset.id,edge:grip.dataset.edge} : edgeHit(e.clientX)
    if(hit) return trimDown(e,hit.id,hit.edge)
    if(clipN){
      const id=clipN.dataset.id
      selectClip(id)
      return moveDown(e,id)
    }
    // empty track: playhead + deselect
    ctx.select(null)
    ctx.setPlayhead(Math.min(timeAt(e.clientX),total()),{show:true,movie:true})
    scrubDown(e)
  })
  ruler.addEventListener('pointerdown',e=>{ if(e.button!==0) return; ctx.setPlayhead(Math.min(timeAt(e.clientX),total()),{show:true,movie:true}); scrubDown(e) })
  lanes.addEventListener('pointerdown',e=>{
    if(e.button!==0 || gesture || track.contains(e.target) || ruler.contains(e.target)) return
    const an=e.target.closest('.ei-aclip')
    if(an){ ctx.select({kind:'audio',id:an.dataset.id}); return audioDown(e,an.dataset.id) }
    if(e.target===lanes || e.target===lane || e.target===empty || empty.contains(e.target)){ ctx.select(null); ctx.setPlayhead(Math.min(timeAt(e.clientX),total()),{show:true,movie:true}); scrubDown(e) }
  })
  function capture(e,{move,up,cancel}){
    const target=e.currentTarget instanceof Element ? e.currentTarget : lanes
    grab(target,e.pointerId)
    // Esc (cancelGesture) ends the gesture early: later moves/ups of the same pointer are ignored.
    const mine=gesture, alive=()=>gesture===mine
    const onMove=ev=>{ if(alive()) move(ev); else off() }, onUp=ev=>{ off(); if(alive()) up(ev) }, onCancel=()=>{ off(); if(alive()) cancel?.() }
    function off(){ target.removeEventListener('pointermove',onMove); target.removeEventListener('pointerup',onUp); target.removeEventListener('pointercancel',onCancel) }
    target.addEventListener('pointermove',onMove); target.addEventListener('pointerup',onUp); target.addEventListener('pointercancel',onCancel)
    return off
  }
  function scrubDown(e){
    gesture={kind:'scrub'}
    capture(e,{move:ev=>ctx.setPlayhead(Math.min(timeAt(ev.clientX),total()),{show:true,movie:true}),up:()=>{ gesture=null },cancel:()=>{ gesture=null }})
  }
  // ---- trim (both edges, live ripple, snapping, reach ghost) ----
  function trimDown(e,id,edge){
    e.preventDefault()
    const p=ctx.project, i=p.clips.findIndex(c=>c.id===id)
    if(i<0) return
    selectClip(id)
    const c0=p.clips[i], s=ctx.sourceOf(c0)
    if(!s || ctx.isMissing(c0)) return
    const start=T.layout(p.clips).starts[i]
    ctx.begin('trim')
    gesture={kind:'trim',id,edge,x0:e.clientX,len0:clipLength(c0),start,moved:false}
    const fps=s.video?.fps || 30
    const targets=targetsFor(p,{excludeFrom:i})
    const apply=ev=>{
      let delta=(ev.clientX-gesture.x0)/pps
      const before=ctx.snapshotBefore()
      const bc=before.clips.find(c=>c.id===id)
      const op=d=>st=>{
        if(isFreezeClip(bc)){ const dur=Math.min(FREEZE_MAX,Math.max(FREEZE_MIN,bc.freeze.dur+(edge==='end'?d:-d))); return T.updateClip(st,id,{freeze:{...bc.freeze,dur}}) }
        return T.trimClip(st,id,edge,d,{duration:s.duration,minLen:2/fps*(bc.speed||1)})
      }
      // snap the clip's end (the edge that moves on screen) to a target
      let next=op(delta)(before)
      const nc=next.clips.find(c=>c.id===id), end=start+clipLength(nc)
      const sn=snap(end,targets,ev)
      if(sn.label){ delta+= (edge==='end' ? 1 : -1)*(sn.t-end); next=op(delta)(before) }
      ctx.live(()=>next)
      showSnap(sn.label ? sn.t : null,sn.label)
      // the viewer shows the frame under the moving edge
      const c=next.clips.find(x=>x.id===id)
      if(!isFreezeClip(c)){
        const first=(edge==='start')!==!!c.reverse
        const t=first ? c.in : Math.max(c.in,c.out-1/fps)
        ctx.trimFrame(s,t,`${edge==='start'?'First':'Last'} frame of ${nameOf(c)}`,`, ${tc1(t)} in ${s.label}`)
      }
    }
    capture(e,{
      move:ev=>{ if(!gesture.moved && Math.abs(ev.clientX-gesture.x0)<2) return; gesture.moved=true; apply(ev) },
      up:()=>{ const g=gesture; gesture=null; showSnap(null); ctx.trimFrame(null); if(g.moved) ctx.commit(); else ctx.cancel(); render() },
      cancel:()=>{ gesture=null; showSnap(null); ctx.trimFrame(null); ctx.cancel(); render() },
    })
    render()
  }
  // ---- reorder: drag a clip, the slot shows where it lands, the rest closes up ----
  function moveDown(e,id){
    const p=ctx.project, i=p.clips.findIndex(c=>c.id===id)
    const x0=e.clientX, y0=e.clientY
    const t0=timeAt(e.clientX)
    gesture={kind:'move',id,moved:false,to:i}
    const c=p.clips[i], len=clipLength(c), {starts}=T.layout(p.clips), grab=t0-starts[i]
    const rest=p.clips.filter(x=>x.id!==id), restStarts=T.layout(rest).starts
    const compute=ev=>{
      const t=timeAt(ev.clientX)-grab
      const to=T.dropIndex(rest,t+len/2)
      const slotX=(to<rest.length ? restStarts[to] : T.layout(rest).total)
      const dx=new Map()
      rest.forEach((x,k)=>{ const orig=starts[p.clips.indexOf(x)], now=restStarts[k]+(k>=to?len:0); if(Math.abs(now-orig)>1e-6) dx.set(x.id,(now-orig)*pps) })
      dx.set(id,ev.clientX-x0)
      gesture.to=to
      preview={dx,slot:{x:slotX*pps,w:len*pps,label:`Move here, ${mss(len)}`}}
      render()
    }
    capture(e,{
      move:ev=>{
        if(!gesture.moved){ if(Math.hypot(ev.clientX-x0,ev.clientY-y0)<5) return; gesture.moved=true; ctx.stopPlayback() }
        compute(ev)
      },
      up:ev=>{
        const g=gesture; gesture=null; preview=null
        if(!g.moved){
          // a click: select and put the playhead where you clicked
          ctx.setPlayhead(Math.min(timeAt(ev.clientX),total()),{show:true,movie:true})
          render(); return
        }
        const from=ctx.project.clips.findIndex(x=>x.id===id)
        if(g.to!==from) ctx.run('move',st=>T.moveClip(st,id,g.to),{speak:()=>`Moved ${nameOf(c)} to ${g.to+1} of ${ctx.project.clips.length}.`})
        render()
      },
      cancel:()=>{ gesture=null; preview=null; render() },
    })
  }
  // ---- volume line (drag up / down) ----
  function volumeDown(e,id){
    e.preventDefault(); e.stopPropagation()
    selectClip(id)
    const r=nodes.get(id); const box=r.a.getBoundingClientRect()
    ctx.begin('volume')
    gesture={kind:'volume',id}
    const at=ev=>{ const f=Math.min(Math.max((ev.clientY-box.top)/box.height,0),1); const v=Math.round(Math.pow(1-f,2)*4*100)/100; ctx.live(st=>T.updateClip(st,id,{volume:v})); ctx.say(`Volume ${Math.round(v*100)}%`) }
    capture(e,{move:at,up:()=>{ gesture=null; ctx.commit() },cancel:()=>{ gesture=null; ctx.cancel() }})
  }
  // ---- fade corners (drag sideways) ----
  function fadeDown(e,id,side){
    e.preventDefault(); e.stopPropagation()
    const p=ctx.project, i=p.clips.findIndex(c=>c.id===id), start=T.layout(p.clips).starts[i]
    ctx.begin('fade')
    gesture={kind:'fade',id}
    const at=ev=>{
      const c=ctx.snapshotBefore().clips.find(x=>x.id===id), L=clipLength(c)
      const t=timeAt(ev.clientX)-start
      const f=Math.round(Math.min(Math.max(side==='in' ? t : L-t,0),L)*10)/10
      ctx.live(st=>T.updateClip(st,id,side==='in'?{fadeIn:f}:{fadeOut:f}))
    }
    capture(e,{move:at,up:()=>{ gesture=null; ctx.commit() },cancel:()=>{ gesture=null; ctx.cancel() }})
  }
  // ---- speed bar (while the Speed popover is open) ----
  function speedDown(e){
    if(e.button!==0) return
    e.preventDefault(); e.stopPropagation()
    const id=speedN.dataset.id, p=ctx.project, i=p.clips.findIndex(c=>c.id===id)
    if(i<0) return
    const start=T.layout(p.clips).starts[i]
    ctx.begin('speed')
    gesture={kind:'speed',id}
    const at=ev=>{
      const c=ctx.snapshotBefore().clips.find(x=>x.id===id)
      const W=Math.max(2,(timeAt(ev.clientX)-start)*pps), src=c.out-c.in, hold=holdLength(c)
      let sp=src/Math.max(0.01,W/pps-hold)
      if(!ev.shiftKey){ for(const s of STOPS){ const w=(src/s+hold)*pps; if(Math.abs(w-W)<=6){ sp=s; break } } }
      sp=Math.min(SPEED_MAX,Math.max(SPEED_MIN,Math.round(sp*100)/100))
      ctx.live(st=>T.setSpeed(st,id,sp))
    }
    capture(e,{move:at,up:()=>{ gesture=null; ctx.commit(); render() },cancel:()=>{ gesture=null; ctx.cancel(); render() }})
  }
  function speedKey(e){
    const id=speedN.dataset.id, c=ctx.project.clips.find(x=>x.id===id); if(!c) return
    const k=STOPS.findIndex(s=>s>=c.speed-1e-6)
    const d={ArrowRight:-1,ArrowLeft:1}[e.key]   // right = longer = slower
    if(!d) return
    e.preventDefault(); e.stopPropagation()
    const next=STOPS[Math.min(STOPS.length-1,Math.max(0,(k<0?3:k)+d))]
    ctx.run('speed',st=>T.setSpeed(st,id,next))
  }
  // ---- detached audio: move along the lane, trim its edges ----
  function audioDown(e,id){
    const p=ctx.project, r=T.resolveAudio(p).find(x=>x.item.id===id)
    if(!r) return
    e.preventDefault()
    const t0=timeAt(e.clientX)
    const nearStart=Math.abs(t0-r.start)*pps<=8, nearEnd=Math.abs(t0-r.end)*pps<=8
    const kind=nearEnd ? 'end' : nearStart ? 'start' : 'move'
    ctx.begin(kind==='move'?'move audio':'trim audio')
    gesture={kind:'audio',id,moved:false}
    const s=p.sources.find(z=>z.id===r.item.src)
    const targets=targetsFor(p,{exclude:new Set([id])})
    capture(e,{
      move:ev=>{
        const d=timeAt(ev.clientX)-t0
        if(!gesture.moved && Math.abs(d*pps)<3) return
        gesture.moved=true
        const before=ctx.snapshotBefore(), x=before.audio.find(a=>a.id===id), rr=T.resolveAudio(before).find(a=>a.item.id===id)
        let next
        if(kind==='move'){
          let at=Math.max(0,rr.start+d)
          const sn=snap(at,targets,ev), sn2=snap(at+(rr.end-rr.start),targets,ev)
          if(sn.label) at=sn.t; else if(sn2.label) at=sn2.t-(rr.end-rr.start)
          showSnap(sn.label?sn.t:sn2.label?sn2.t:null,sn.label||sn2.label)
          next=T.placeAudio(before,x,at)
        } else {
          const sp=x.speed>0?x.speed:1, head=(kind==='start')!==!!x.reverse
          const patch={}
          if(head){ const v=Math.min(Math.max(x.in+(kind==='start'?d:-d)*sp,0),x.out-0.05); patch.in=v; if(kind==='start') patch.at=x.at+(v-x.in)/sp }
          else { const v=Math.max(Math.min(x.out+(kind==='end'?d:-d)*sp,s?.duration??x.out),x.in+0.05); patch.out=v; if(kind==='start') patch.at=x.at-(v-x.out)/sp }
          next=T.updateAudio(before,id,patch)
        }
        ctx.live(()=>next)
      },
      up:()=>{ gesture=null; showSnap(null); ctx.commit(); render() },
      cancel:()=>{ gesture=null; showSnap(null); ctx.cancel(); render() },
    })
  }

  // ---------------- insert slot (drags from the browser, OS drops) ----------------
  // Where a drop at clientX lands: boundary index and the slot.
  function dropAt(clientX,len,{alt=false}={}){
    const p=ctx.project, t=timeAt(clientX), {starts,total:tot}=T.layout(p.clips)
    if(alt){
      const hit=T.clipAtTime(p.clips,t)
      if(hit && hit.local>0.05 && hit.local<clipLength(p.clips[hit.index])-0.05) return {split:hit,index:hit.index+1,t,x:t}
    }
    const index=T.dropIndex(p.clips,t)
    return {index,x:index<p.clips.length ? starts[index] : tot,t}
  }
  function showSlot(clientX,len,label,{alt=false}={}){
    const d=dropAt(clientX,len,{alt})
    const dx=new Map()
    ctx.project.clips.forEach((c,i)=>{ if(d.split ? i>d.split.index : i>=d.index) dx.set(c.id,len*pps) })
    preview={dx,slot:{x:d.x*pps,w:len*pps,label}}
    render()
    return d
  }
  function clearSlot(){ if(preview){ preview=null; render() } }
  const overTrack=(cx,cy)=>{ const b=sc.getBoundingClientRect(); return cx>=b.left && cx<=b.right && cy>=b.top-8 && cy<=b.bottom }

  // ---------------- bar controls ----------------
  mag.addEventListener('click',()=>ctx.toggleSnapping())
  zOut.addEventListener('click',()=>zoomBy(1/1.5))
  zIn.addEventListener('click',()=>zoomBy(1.5))
  fit.addEventListener('click',()=>zoomFit())
  sc.addEventListener('wheel',e=>{
    if(e.ctrlKey || e.metaKey){ e.preventDefault(); zoomBy(Math.exp(-e.deltaY*0.003),{clientX:e.clientX}); return }
    if(!e.shiftKey && Math.abs(e.deltaY)>Math.abs(e.deltaX)){ e.preventDefault(); sc.scrollLeft+=e.deltaY }
  },{passive:false})
  // timeline height splitter
  hsplit.addEventListener('pointerdown',e=>{
    if(e.button!==0) return
    e.preventDefault()
    const h0=sec.getBoundingClientRect().height, y0=e.clientY
    grab(hsplit,e.pointerId)
    const mv=ev=>ctx.setTimelineHeight(h0-(ev.clientY-y0))
    const up=()=>{ hsplit.removeEventListener('pointermove',mv); hsplit.removeEventListener('pointerup',up); ctx.setTimelineHeight(null,{done:true}) }
    hsplit.addEventListener('pointermove',mv); hsplit.addEventListener('pointerup',up)
  })
  hsplit.addEventListener('keydown',e=>{
    const d={ArrowUp:16,ArrowDown:-16}[e.key]; if(!d) return
    e.preventDefault(); e.stopPropagation()
    ctx.setTimelineHeight(sec.getBoundingClientRect().height+d,{done:true})
  })
  // context menus
  sec.addEventListener('contextmenu',e=>{
    if(!lanes.contains(e.target)) return
    e.preventDefault()
    const p=ctx.project, t=timeAt(e.clientX)
    const clipN=e.target.closest('.ei-clip'), an=e.target.closest('.ei-aclip')
    if(clipN){
      const id=clipN.dataset.id, i=p.clips.findIndex(c=>c.id===id), start=T.layout(p.clips).starts[i]
      selectClip(id)
      return ctx.menus.clip(id,Math.min(Math.max(t-start,0),clipLength(p.clips[i])),{x:e.clientX,y:e.clientY})
    }
    if(an){
      const id=an.dataset.id, r=T.resolveAudio(p).find(x=>x.item.id===id)
      ctx.select({kind:'audio',id})
      return ctx.menus.audio(id,r ? Math.max(0,t-r.start) : 0,{x:e.clientX,y:e.clientY})
    }
    ctx.menus.empty(Math.min(t,total()),{x:e.clientX,y:e.clientY})
  })
  // keyboard on the track / grips / lane
  sec.addEventListener('keydown',e=>{
    const grip=e.target.closest?.('.ei-trim')
    if(grip){
      const d={ArrowLeft:-1,ArrowRight:1}[e.key]; if(!d) return
      e.preventDefault(); e.stopPropagation()
      const id=grip.closest('.ei-clip').dataset.id, c=ctx.project.clips.find(x=>x.id===id), s=ctx.sourceOf(c)
      const step=e.shiftKey ? 1 : 1/(s?.video?.fps || 30)
      // Left/Right move the edge itself: left on the start grip lengthens, right on the end grip lengthens.
      if(isFreezeClip(c)) ctx.run('trim',st=>T.updateClip(st,id,{freeze:{...c.freeze,dur:Math.min(FREEZE_MAX,Math.max(FREEZE_MIN,c.freeze.dur+(grip.dataset.edge==='end'?d:-d)*step))}}))
      else ctx.run('trim',st=>T.trimClip(st,id,grip.dataset.edge,d*step,{duration:s.duration,minLen:2/(s?.video?.fps||30)*(c.speed||1)}))
      requestAnimationFrame(()=>nodes.get(id)?.[grip.dataset.edge==='start'?'tin':'tout'].focus())
      return
    }
    const cn=e.target.closest?.('.ei-clip')
    if(cn && (e.ctrlKey||e.metaKey) && (e.key==='ArrowLeft'||e.key==='ArrowRight')){
      e.preventDefault(); e.stopPropagation()
      const list=ctx.project.clips, i=list.findIndex(c=>c.id===cn.dataset.id)
      const n=list[Math.min(list.length-1,Math.max(0,i+(e.key==='ArrowRight'?1:-1)))]
      if(n){ selectClip(n.id,{focus:true}); ctx.setPlayhead(T.layout(list).starts[list.indexOf(n)],{show:true,movie:true}) }
    }
  })
  track.addEventListener('focusin',e=>{
    const cn=e.target.closest?.('.ei-clip')
    if(cn && !(ctx.sel?.kind==='clip' && ctx.sel.id===cn.dataset.id) && !gesture) selectClip(cn.dataset.id)
  })
  new ResizeObserver(()=>{ if(fitted) render() }).observe(sc)

  return {el:sec,render,paintPlayhead,follow,zoomBy,zoomFit,dropAt,showSlot,clearSlot,overTrack,
    get pps(){ return pps },get busy(){ return !!gesture },
    focusClip:id=>nodes.get(id)?.n.focus({preventScroll:true}),
    focusTrack:()=>{ const n=[...track.children].find(x=>x.tabIndex===0); (n||track).focus({preventScroll:true}) },
    scrollToClip(id){ const r=nodes.get(id); if(!r) return; const x=parseFloat(r.n.style.getPropertyValue('--x'))||0, w=parseFloat(r.n.style.getPropertyValue('--w'))||0; if(x<sc.scrollLeft || x+w>sc.scrollLeft+sc.clientWidth) sc.scrollLeft=Math.max(0,x-24) },
    clipRect:id=>nodes.get(id)?.n.getBoundingClientRect() ?? null,
    cancelGesture(){ if(!gesture) return false; const g=gesture; gesture=null; preview=null; showSnap(null); if(g.kind!=='scrub' && g.kind!=='move') ctx.cancel(); render(); return true },
  }
}
