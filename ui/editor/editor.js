// Soundstage Clip Editor, iMovie model (design-editor-imovie-027 contract;
// Bder: "I want iMovie and simplicity"). One editor, three areas, no modes:
// the clips folder listed automatically (browser.js), one viewer that shows
// whatever you last pointed at, clicked or played (viewer.js), and the movie
// on a magnetic timeline (timeline.js). Speed / slow motion / reverse /
// freeze run on the Project v3 engine (retime.js, timeline-ops.js).
//
// Hosting (shell-nav-ux-027 Option A, Bder 2026-12-14): the editor is a TAB
// in the main window's content area. createEditor mounts <div class="ei-app"
// id="edApp"> inside `root` (section#editor inside article) at 100 % of it;
// nothing over the body, nothing inert, no Back button, no rack mirror (the
// main top bar and its tally stay visible). mode:'window' fills the
// standalone Editor window instead (Pop out) and shows the live mirror.
//
// API: createEditor({root, api, notify, onStateChange, mode}) ->
//   {open(handoff), close(), isOpen(), isSaving(), handleEscape(), shortcuts(listEl), focus()}
//   handoff: none (last movie, or a new empty one) | {handleId, name} (Clip
//   That / chat clip card) | {ref, name, read?, getSize?, size?} (Media A
//   "Edit a copy"). Esc never closes the editor: handleEscape() closes the
//   topmost inner layer and says whether it did.
// Nothing here writes markup as HTML: every node is built with the DOM.
import {icon} from './icons.js'
import {attrs,button,clean,clipName,editable,el,grab,isClipThat,lbl,mb,mss,plural,setText,speedText} from './dom.js'
import * as M from './model.js'
import * as T from './timeline-ops.js'
import {clipLength,playLength,sourceAt,FREEZE_DEFAULT} from './retime.js'
import {createEngine,registerLocalReader} from './media.js'
import {createMediaSet} from './preview.js'
import {createLayers} from './menus.js'
import {createBrowser} from './browser.js'
import {createViewer} from './viewer.js'
import {createTimeline,isFreezeClip} from './timeline.js'
import {speedPopover,volumePopover} from './popovers.js'
import {createSaveSheet} from './save.js'

const PREFS='soundstage.editor.v1'
const DEFAULT_TITLE='My movie'
const FRAME_CACHE=2400
const newId=()=>M.newId(10)
const BLANK={videoOk:false,audioOk:false}
// Contract §7.
const KEYS=[
  [['Space'],'Play or pause what the viewer shows'],
  [['J','K','L'],'Back, stop, forward (J or L again: 2×, 4×)'],
  [['←','→'],'One frame back, forward (Shift: one second)'],
  [['↑','↓'],'Previous, next clip edge'],
  [['Home','End'],'Start, end of the movie (or of the clip in the viewer)'],
  [['E'],'Add the clip you point at (or its picked part) to the end'],
  [['W'],'Insert it at the playhead'],
  [['Ctrl','B'],'Split at the playhead'],
  [['[',']'],'Trim the selected clip’s start, end to the playhead'],
  [['Ctrl','R'],'Speed'],
  [['Alt','F'],'Add freeze frame'],
  [['Ctrl','Alt','B'],'Detach or attach audio'],
  [['M'],'Mute the selected clip'],
  [['Del'],'Delete (the gap closes)'],
  [['Ctrl','D'],'Duplicate'],
  [['Ctrl','C','Ctrl','V'],'Copy, paste at the playhead'],
  [['Ctrl','Z'],'Undo (Ctrl+Shift+Z or Ctrl+Y: redo)'],
  [['Shift','M'],'Snapping on or off'],
  [['Ctrl','+','Ctrl','−'],'Zoom the timeline (or Ctrl+wheel)'],
  [['Shift','Z'],'Zoom to fit'],
  [['F'],'Full screen viewer (Esc leaves)'],
  [['Ctrl','E'],'Save video'],
  [['Shift','F10'],'Menu for the clip or tile in focus'],
  [['?'],'These keys'],
  [['Esc'],'Close the menu, clear a picked part, deselect'],
]

export function createEditor({root,api,notify=()=>{},onStateChange=null,onTabChange=null,mode='tab',live=null}={}){
  if(!root) return {open(){},close:async()=>true,isOpen:()=>false,isSaving:()=>false,handleEscape:()=>false,shortcuts(){},focus(){}}
  const stateCb=onStateChange || onTabChange || (()=>{})
  let built=false, opened=false
  let app, ui={}, layers, browser, viewer, timeline, save, engine, medias
  let project=null, sel=null, playhead=0, snapping=true, clipboard=null, titleAuto=false
  let lastSaved='', saveTimer=0, savePromise=null, saved={state:'empty',why:''}
  let library={loaded:false,files:[],folderName:'',folderPath:'',error:''}
  let added=[], prefs={}, popObj=null, speedFor=null, gestureBefore=null, drag=null, renderQueued=false
  let pendingSelect=null, saveProgress=null
  const files=new Map()    // handle -> file record
  const ranges=new Map()   // handle -> {a,b} picked in the browser
  const frames=new Map()   // thumb cache key -> Promise<url|null>
  let commands

  // ---------------- prefs (only touched once the editor is opened) ----------------
  function loadPrefs(){ try { const v=JSON.parse(localStorage.getItem(PREFS)||'null'); prefs=v && typeof v==='object' ? v : {} } catch { prefs={} } }
  function savePrefs(patch){ Object.assign(prefs,patch); try { localStorage.setItem(PREFS,JSON.stringify(prefs)) } catch { /* storage full or off */ } }

  // ---------------- build ----------------
  function build(){
    built=true
    loadPrefs()
    snapping=prefs.snap!==false
    engine=createEngine(api); medias=createMediaSet(api)
    app=el('div','ei-app oa'); app.id='edApp'; app.dataset.mode=mode
    attrs(app,{role:'region','aria-label':'Clip editor'})
    layers=createLayers(app)
    commands=T.createCommands({
      get:()=>({clips:project.clips,audio:project.audio,sel}),
      set:s=>{ project.clips=s.clips; project.audio=s.audio; sel=s.sel ?? null; afterEdit() },
      onChange:({label,kind})=>{ changed(); if(kind==='undo') say(`Undid ${label}.`); else if(kind==='redo') say(`Redid ${label}.`) },
    })
    buildBar()
    browser=createBrowser(ctx)
    viewer=createViewer(ctx)
    timeline=createTimeline(ctx)
    const vsplit=el('div','ei-vsplit'); attrs(vsplit,{role:'separator','aria-orientation':'vertical','aria-label':'Resize clips',tabindex:'0'})
    wireVsplit(vsplit)
    const top=el('div','ei-top',browser.el,vsplit,viewer.el)
    ui.status=el('div','ei-sr'); ui.status.id='edStatus'; attrs(ui.status,{role:'status','aria-live':'polite'})
    app.append(ui.bar,top,timeline.el,ui.status)
    if(prefs.brW) app.style.setProperty('--ei-br-user',`${prefs.brW}px`)
    if(prefs.tlH){ app.dataset.tl='1'; app.style.setProperty('--ei-tl-user',`${prefs.tlH}px`) }
    save=createSaveSheet({layers,engine,api,
      project:()=>project,
      runtime:()=>T.layout(project.clips).total,
      sources:()=>project.sources.filter(s=>project.clips.some(c=>c.src===s.id)),
      sections:()=>project.clips.map(c=>{ const s=sourceOf(c), r=recOfSource(s); return {handle:s.handle,size:r?.size ?? 0,in:c.in,out:c.out,speed:c.speed,reverse:c.reverse,preservePitch:c.preservePitch,
        volume:c.volume,fadeIn:c.fadeIn,fadeOut:c.fadeOut,mute:c.mute,audioDetached:c.audioDetached,freeze:c.freeze} }),
      lane:()=>T.resolveAudio(project).map(({item:x,start})=>{ const s=project.sources.find(z=>z.id===x.src), r=recOfSource(s); return {handle:s.handle,size:r?.size ?? 0,in:x.in,out:x.out,start,speed:x.speed,
        reverse:x.reverse,preservePitch:x.preservePitch,volume:x.volume,fadeIn:x.fadeIn,fadeOut:x.fadeOut,mute:x.mute} }),
      missing:()=>{ const n=project.clips.filter(c=>isMissing(c)).length+project.audio.filter(x=>{ const s=project.sources.find(z=>z.id===x.src); return !recOfSource(s) || recOfSource(s).status==='bad' }).length; return n ? `${n===1?"1 clip's file is":`${n} clips' files are`} missing. Find ${n===1?'it':'them'} or delete ${n===1?'it':'them'} first.` : '' },
      slow:()=>project.clips.some(c=>c.reverse || c.speed<1 && !isFreezeClip(c)),
      folder:()=>library.folderPath || 'Videos\\Soundstage Clips',
      sep:()=>(library.folderPath||'\\').includes('/') ? '/' : '\\',
      isOpen:()=>opened,
      busy:b=>{ if(!b) saveProgress=null; paintBar(); stateCb(stateNow()) },
      progress:p=>{ saveProgress=p; paintSaveButton() },
      say,
      saved:v=>savedToast(v),
    })
    wireKeys()
    wireDrops()
    api.mediaEvents?.(kind=>{ if(kind==='library-changed' && opened) relistSoon() })
    // A hidden tab (another place chosen in the top bar) stops playback.
    new ResizeObserver(([e])=>{ if(opened && (e.contentRect.width<1 || e.contentRect.height<1)) viewer.stop() }).observe(root)
    root.replaceChildren(app)
    if(mode==='tab'){ root.setAttribute('aria-label','Clip editor') }
  }

  // ---------------- small helpers ----------------
  function say(text){ ui.status.textContent=''; requestAnimationFrame(()=>{ ui.status.textContent=text }) }
  const clipById=id=>project?.clips.find(c=>c.id===id) ?? null
  const sourceOf=c=>c ? project.sources.find(s=>s.id===c.src) ?? null : null
  const recOfSource=s=>s?.handle ? files.get(s.handle) ?? null : null
  const nameOf=c=>c ? (c.title || sourceOf(c)?.label || 'Clip') : ''
  const isMissing=c=>{ const r=recOfSource(sourceOf(c)); return !r || r.status==='bad' }
  const fileKey=r=>`${r.name}\0${r.size}`
  const stateNow=()=>({open:opened,title:project?.title ?? '',saving:!!save?.running,progress:saveProgress})
  function visible(){ return opened && root.isConnected && (root.checkVisibility?.() ?? root.offsetParent!==null) }

  // ---------------- file records ----------------
  // own: this editor made the handle (Open, drop, project load, export) and
  // releases it on close; library handles end with the folder list, and
  // handed-in handles (Clip That, chat card) stay with whoever made them.
  function recFor({handle,name,size,mtime,lib=false,own=false}){
    let r=files.get(handle)
    if(!r){
      r={handle,name:String(name||'Recording'),label:clipName(name),size:Number(size)||0,mtime:Number(mtime)||Date.now(),lib,own,added:false,
        revealable:!String(handle).startsWith('mem:'),status:'idle',meta:null,poster:null,skim:null,peaks:null,error:'',jobs:0}
      files.set(handle,r)
    } else { if(name) { r.name=String(name); r.label=clipName(name) } if(size) r.size=Number(size); if(mtime) r.mtime=Number(mtime); r.lib=r.lib||lib; r.own=r.own||own }
    return r
  }
  function analyse(r){
    if(r.status==='ready' || r.status==='bad') return Promise.resolve(r)
    if(r.analysing) return r.analysing
    r.status='reading'
    r.analysing=engine.info(r.handle,r.size).then(meta=>{
      r.meta={duration:Math.max(0.001,Math.min(meta.duration||0,4*3600)),video:meta.video,audio:meta.audio}
      r.status='ready'
    },err=>{ r.status='bad'; r.error=clean(err?.message || "Can't read this file",120) }).then(()=>{ r.analysing=null; browser.paintRec(r); render(); return r })
    return r.analysing
  }
  function ensurePoster(r){
    if(r.poster || r.posterWant) return
    r.posterWant=true
    void analyse(r).then(()=>{
      if(r.status!=='ready' || !r.meta.video?.decodable){ browser.paintRec(r); return }
      return frame(r,r.meta.duration*0.1,160,90).then(url=>{ r.poster=url; browser.paintRec(r); render() })
    })
  }
  function ensureSkim(r){
    if(r.skim || r.status!=='ready' || !r.meta.video?.decodable) return
    r.skim=[]
    const D=r.meta.duration
    const times=Array.from({length:10},(_,k)=>(k+0.5)/10*D)
    Promise.all(times.map(t=>frame(r,t,160,90))).then(urls=>{ r.skim=urls })
  }
  function wantPeaks(r){
    if(r.peaks || r.peaking || r.status!=='ready' || !r.meta.audio) return
    r.peaking=true
    engine.peaks(r.handle,r.size,1200).then(p=>{ r.peaks=p; render() },()=>{}).finally(()=>{ r.peaking=false })
  }
  const mediaOf=r=>medias.get(r.handle,r.size)

  // ---------------- frames (posters, skim, filmstrips, viewer stills) ----------------
  const fq=[]; let fRunning=0
  function frame(r,t,w,h,{latest=false}={}){
    if(!r?.meta?.video?.decodable) return Promise.resolve(null)
    t=Math.min(Math.max(0,t),Math.max(0,r.meta.duration-0.001))
    const k=`${r.handle}|${w}x${h}|${t.toFixed(2)}`
    const hit=frames.get(k)
    if(hit){ frames.delete(k); frames.set(k,hit); return hit }
    const p=new Promise(res=>{
      const job={r,t,w,h,res,latest,k}
      if(latest){ for(const j of fq) if(j.latest && !j.dead){ j.dead=true; j.res(null) } fq.unshift(job) } else fq.push(job)
      pump()
    })
    if(!latest){ frames.set(k,p); if(frames.size>FRAME_CACHE) for(const key of [...frames.keys()].slice(0,200)) frames.delete(key) }
    return p
  }
  function pump(){
    while(fRunning<2 && fq.length){
      const first=fq.shift()
      if(first.dead) continue
      const batch=[first]
      for(let i=0;i<fq.length && batch.length<12;){
        const j=fq[i]
        if(!j.dead && !j.latest && !first.latest && j.r===first.r && j.w===first.w && j.h===first.h){ batch.push(j); fq.splice(i,1) } else i++
      }
      fRunning++; first.r.jobs++
      const order=[...batch].sort((a,b)=>a.t-b.t)
      engine.thumbs(first.r.handle,first.r.size,order.map(j=>j.t),first.w,first.h).then(urls=>{
        order.forEach((j,i)=>{ const u=urls?.[i] ?? null; if(j.latest && u) frames.set(j.k,Promise.resolve(u)); j.res(u) })
      },()=>{ for(const j of order){ if(!j.latest) frames.delete(j.k); j.res(null) } }).finally(()=>{ fRunning--; first.r.jobs--; pump() })
    }
  }

  // ---------------- sources ----------------
  function sourceFor(r){
    let s=project.sources.find(x=>x.handle===r.handle)
    if(s) return s
    const m=r.meta, v=m.video, a=m.audio
    s={id:newId(),handle:r.handle,label:r.label.slice(0,80),kind:r.lib || isClipThat(r.name) ? 'clip' : 'file',duration:m.duration,
      video:v ? {codec:String(v.string||v.codec||'unknown').slice(0,64),w:Math.max(1,v.w|0),h:Math.max(1,v.h|0),fps:Math.min(480,Math.max(0.001,v.fps||30))} : null,
      audio:a ? {codec:String(a.codec||'unknown').slice(0,64),rate:Math.min(384000,Math.max(8000,a.rate|0)),ch:Math.min(32,Math.max(1,a.ch|0))} : null,
      marks:[],pending:{in:null,out:null}}
    project.sources.push(s)
    project.activeSource??=s.id
    return s
  }
  function usedRanges(r){
    if(!project) return []
    const key=fileKey(r), out=[]
    for(const c of project.clips){ const rr=recOfSource(sourceOf(c)); if(rr && (rr===r || fileKey(rr)===key)) out.push({a:Math.min(c.in,c.out),b:Math.max(c.in,c.out)}) }
    out.sort((x,y)=>x.a-y.a)
    const merged=[]
    for(const p of out){ const l=merged.at(-1); if(l && p.a<=l.b) l.b=Math.max(l.b,p.b); else merged.push({...p}) }
    return merged
  }

  // ---------------- edits (undoable) ----------------
  // One undo step per real change: the op runs once on a copy; a result that
  // changes nothing (an edge too close to split, …) adds no step.
  function run(label,op,{speak=null}={}){
    if(!project) return false
    const cur={clips:project.clips,audio:project.audio,sel}
    const next=op(structuredClone(cur))
    if(!next) return false
    if(JSON.stringify([next.clips,next.audio])===JSON.stringify([cur.clips,cur.audio])){
      if(JSON.stringify(next.sel ?? null)!==JSON.stringify(sel)){ sel=next.sel ?? null; render() }
      return false
    }
    const ok=commands.run(label,()=>next)
    if(ok && speak) say(typeof speak==='function' ? speak() : speak)
    return ok
  }
  function afterEdit(){ viewer?.invalidate(); render() }
  function changed(){
    if(!project) return
    project.updatedAt=Date.now()
    clearTimeout(saveTimer)
    saveTimer=setTimeout(()=>void flush(),1200)
    if(saved.state!=='saving') setSaved(project.clips.length||project.audio.length ? 'pending' : 'empty')
  }
  const withSel=(n,s)=>{ n.sel=s; return n }
  const act={
    splitAtPlayhead(){
      if(sel?.kind==='audio'){ const r=T.resolveAudio(project).find(x=>x.item.id===sel.id); if(r && playhead>r.start && playhead<r.end) return act.splitAudio(sel.id,playhead-r.start); return say('Put the playhead inside the selected sound to split it.') }
      const hit=clipUnderPlayhead()
      if(!hit) return say('Put the playhead inside a clip to split it.')
      act.split(hit.id,hit.local)
    },
    split(id,local){
      const c=clipById(id); if(!c) return
      const L=clipLength(c), f=1/(sourceOf(c)?.video?.fps||30)
      if(local<2*f || local>L-2*f) return say('Too close to the edge of the clip to split it.')
      let right=null
      run('split',st=>{ const n=T.splitClip(st,id,local,()=>{ right=newId(); return right }); return withSel(n,{kind:'clip',id:right}) },{speak:()=>`Split ${nameOf(c)} at ${mss(local)}. ${plural(project.clips.length,'clip')}.`})
    },
    splitAudio(id,local){
      run('split',st=>{
        const n=structuredClone(st), i=n.audio.findIndex(a=>a.id===id); if(i<0) return st
        const x=n.audio[i], sp=x.speed||1, len=(x.out-x.in)/sp
        if(local<=0.02 || local>=len-0.02) return st
        const cut=x.reverse ? x.out-local*sp : x.in+local*sp
        const left={...x,fadeOut:0,fadeIn:Math.min(x.fadeIn,local)}, right={...x,id:newId(),fadeIn:0,fadeOut:Math.min(x.fadeOut,len-local),at:x.at+local}
        if(x.reverse){ left.in=cut; right.out=cut } else { left.out=cut; right.in=cut }
        n.audio.splice(i,1,left,right)
        return withSel(n,{kind:'audio',id:right.id})
      },{speak:'Split the sound.'})
    },
    trimTo(id,edge,local){
      const c=clipById(id); if(!c) return
      const s=sourceOf(c), L=clipLength(c), fps=s?.video?.fps||30
      if(isFreezeClip(c)) return say('Drag the edges of a freeze frame to change how long it holds.')
      run('trim',st=>T.trimClip(st,id,edge,edge==='start' ? local : local-L,{duration:s.duration,minLen:2/fps*(c.speed||1)}),{speak:()=>`${nameOf(c)} is now ${mss(clipLength(clipById(id)))}.`})
    },
    trimAudioTo(id,edge,local){
      run('trim',st=>{
        const n=structuredClone(st), x=n.audio.find(a=>a.id===id); if(!x) return st
        const sp=x.speed||1, len=(x.out-x.in)/sp
        if(local<=0.02 || local>=len-0.02) return st
        const head=(edge==='start')!==!!x.reverse
        if(edge==='start'){ if(head) x.in+=local*sp; else x.out-=local*sp; x.at+=local }
        else { const cut=len-local; if(head) x.in+=cut*sp; else x.out-=cut*sp }
        const L=(x.out-x.in)/sp; x.fadeIn=Math.min(x.fadeIn,L); x.fadeOut=Math.min(x.fadeOut,Math.max(0,L-x.fadeIn))
        return n
      })
    },
    trimToPlayhead(edge){
      const c=sel?.kind==='clip' ? clipById(sel.id) : null
      if(!c) return say('Select a clip first.')
      const i=project.clips.indexOf(c), start=T.layout(project.clips).starts[i], L=clipLength(c)
      if(playhead<=start || playhead>=start+L) return say('Put the playhead inside the selected clip.')
      act.trimTo(c.id,edge,playhead-start)
    },
    freeze(id=null,local=null){
      let c=id ? clipById(id) : null
      if(!c){
        const hit=clipUnderPlayhead(); if(!hit) return say('Put the playhead on a clip to freeze that frame.')
        c=clipById(hit.id); local=hit.local
      }
      if(isFreezeClip(c)) return say('This is already a freeze frame.')
      const s=sourceOf(c), fps=s?.video?.fps||30
      if(!s?.video) return say('A clip with no picture has no frame to freeze.')
      const L=clipLength(c)
      local=Math.min(Math.max(local ?? 0,0),L)
      const t=sourceAt({...c,freeze:null},Math.min(local,playLength(c))).t
      let a=Math.min(Math.max(Math.round(t*fps)/fps,0),s.duration), b=Math.min(s.duration,a+1/fps)
      if(b-a<1e-4){ a=Math.max(0,s.duration-1/fps); b=s.duration }
      const fz=M.newClip({src:c.src,in:a,out:b,mute:true,freeze:{at:a,dur:FREEZE_DEFAULT}})
      run('freeze frame',st=>{
        let n=st
        if(local>0.05 && local<L-0.05) n=T.splitClip(n,c.id,local,newId)
        const i=n.clips.findIndex(x=>x.id===c.id)
        n=T.insertClips(n,[fz],local<=0.05 ? i : i+1)
        return withSel(n,{kind:'clip',id:fz.id})
      },{speak:`Added a ${FREEZE_DEFAULT}-second freeze frame of ${nameOf(c)}. Drag its edges to change how long it holds.`})
    },
    replay(id,speed){
      const c=clipById(id); if(!c) return
      const L=clipLength(c), name=nameOf(c)
      let made=null
      run('instant replay',st=>{
        const before=new Set(st.clips.map(x=>x.id))
        let n=T.instantReplay(st,id,0,L,speed,newId)
        made=n.clips.find(x=>!before.has(x.id) && Math.abs(x.speed-speed)<1e-9) ?? n.clips.find(x=>!before.has(x.id))
        if(made){ n=T.updateClip(n,made.id,{title:`${name} replay`.slice(0,120)}); n.sel={kind:'clip',id:made.id} }
        return n
      },{speak:()=>`Added ${name} replay${speed===1?'':` at ${speedText(speed)}`}.`})
    },
    toggleDetach(id){
      const c=clipById(id); if(!c) return
      if(c.audioDetached) return act.attachClip(id)
      if(!sourceOf(c)?.audio) return say('This clip has no sound.')
      if(isFreezeClip(c)) return say('A freeze frame is silent.')
      run('detach audio',st=>T.detachAudio(st,id,newId),{speak:`${nameOf(c)}'s sound is now below it. It moves with the clip.`})
    },
    attachClip(id){
      run('attach audio',st=>{ const n=structuredClone(st); n.audio=n.audio.filter(x=>x.anchor!==id); const c=n.clips.find(x=>x.id===id); if(c) c.audioDetached=false; return withSel(n,{kind:'clip',id}) },{speak:'Sound attached again.'})
    },
    attach(audioId){
      const x=project.audio.find(a=>a.id===audioId)
      if(!x?.anchor || !clipById(x.anchor)) return say('This sound has no clip to go back to. Delete it, or leave it where it is.')
      act.attachClip(x.anchor)
    },
    mute(){
      if(sel?.kind==='audio'){ const x=project.audio.find(a=>a.id===sel.id); if(x) run(x.mute?'unmute':'mute',st=>T.updateAudio(st,x.id,{mute:!x.mute}),{speak:x.mute?'Sound on.':'Muted.'}); return }
      const c=sel?.kind==='clip' ? clipById(sel.id) : null
      if(!c) return say('Select a clip first.')
      run(c.mute?'unmute':'mute',st=>T.updateClip(st,c.id,{mute:!c.mute}),{speak:`${nameOf(c)} ${c.mute?'unmuted':'muted'}.`})
    },
    del(){
      if(sel?.kind==='audio'){ const id=sel.id; run('delete',st=>withSel(T.deleteAudio(st,[id]),null),{speak:'Deleted the sound. Ctrl+Z to undo.'}); return }
      const c=sel?.kind==='clip' ? clipById(sel.id) : null
      if(!c) return say('Select a clip first.')
      const i=project.clips.indexOf(c), name=nameOf(c)
      run('delete',st=>{ const n=T.rippleDelete(st,[c.id]); const next=n.clips[Math.min(i,n.clips.length-1)]; return withSel(n,next?{kind:'clip',id:next.id}:null) },{speak:`Deleted ${name}. Ctrl+Z to undo.`})
      setPlayhead(Math.min(playhead,T.layout(project.clips).total),{show:true})
    },
    dup(){
      const c=sel?.kind==='clip' ? clipById(sel.id) : null
      if(!c) return say('Select a clip first.')
      let made=null
      run('duplicate',st=>{ const n=T.duplicateClip(st,c.id,()=>{ made=newId(); return made }); return withSel(n,{kind:'clip',id:made}) },{speak:`Duplicated ${nameOf(c)}.`})
    },
    copy(){
      const c=sel?.kind==='clip' ? clipById(sel.id) : null
      if(!c) return say('Select a clip first.')
      clipboard=structuredClone(c); say(`Copied ${nameOf(c)}.`)
    },
    paste(at=playhead){
      if(!clipboard) return say('Nothing copied yet.')
      if(!project.sources.some(s=>s.id===clipboard.src)) return say('The copied clip is from another movie.')
      const c={...structuredClone(clipboard),id:newId()}
      run('paste',st=>withSel(T.insertAtTime(st,[c],at,newId),{kind:'clip',id:c.id}),{speak:`Pasted ${nameOf(c)}.`})
    },
  }
  function clipUnderPlayhead(){
    if(!project?.clips.length) return null
    const {starts}=T.layout(project.clips)
    const s=sel?.kind==='clip' ? clipById(sel.id) : null
    if(s){ const i=project.clips.indexOf(s), a=starts[i], L=clipLength(s); if(playhead>a && playhead<a+L) return {id:s.id,local:playhead-a} }
    const hit=T.clipAtTime(project.clips,playhead)
    return hit ? {id:hit.id,local:hit.local} : null
  }

  // ---------------- adding clips ----------------
  async function addFromBrowser(r,where='end',range=undefined){
    if(!project) return
    if(r.status!=='ready') await analyse(r)
    if(r.status!=='ready') return say(`Can’t read ${r.label}.`)
    range=range===undefined ? ranges.get(r.handle) ?? null : range
    const s=sourceFor(r), fps=s.video?.fps||30
    const a=Math.max(0,Math.round((range?.a ?? 0)*fps)/fps), b=Math.min(s.duration,range ? Math.round(range.b*fps)/fps : s.duration)
    if(b-a<2/fps) return say('Pick a longer part.')
    const c=M.newClip({src:s.id,in:a,out:b})
    if(titleAuto && !project.clips.length){ project.title=r.label.slice(0,120) || DEFAULT_TITLE; titleAuto=false; stateCb(stateNow()) }
    run('add',st=>{
      let n
      if(where==='end') n=T.appendClips(st,[c])
      else if(where==='playhead') n=T.insertAtTime(st,[c],playhead,newId)
      else if(where?.split) n=T.insertClips(T.splitClip(st,where.split.id,where.split.local,newId),[c],where.split.index+1)
      else n=T.insertClips(st,[c],where?.index ?? st.clips.length)
      return withSel(n,{kind:'clip',id:c.id})
    },{speak:`Added ${mss(b-a)} of ${r.label}.`})
    ranges.delete(r.handle)
    wantPeaks(r)
    requestAnimationFrame(()=>timeline.scrollToClip(c.id))
  }
  // Drag a tile (or its picked part) down onto the timeline.
  function startInsertDrag(r,range,ev){
    if(r.status!=='ready' || drag) return
    const len=range ? range.b-range.a : r.meta.duration
    const img=el('div','ei-dragimg',r.poster ? Object.assign(el('img',''),{alt:'',src:r.poster}) : null,el('span','',mss(len)))
    img.setAttribute('aria-hidden','true')
    app.append(img)
    let at=null
    const place=e=>{ const b=app.getBoundingClientRect(); img.style.setProperty('--x',`${Math.round(e.clientX-b.left+12)}px`); img.style.setProperty('--y',`${Math.round(e.clientY-b.top+12)}px`) }
    const move=e=>{
      place(e)
      if(timeline.overTrack(e.clientX,e.clientY)) at=timeline.showSlot(e.clientX,len,`Insert ${mss(len)}`,{alt:e.altKey})
      else { at=null; timeline.clearSlot() }
    }
    const end=e=>{
      const d=drag; if(!d) return
      cleanup()
      if(e && at) void addFromBrowser(r,at.split ? {split:{id:project.clips[at.split.index].id,local:at.split.local,index:at.split.index}} : {index:at.index},range)
    }
    const cleanup=()=>{ removeEventListener('pointermove',move,true); removeEventListener('pointerup',end,true); removeEventListener('pointercancel',cancel,true); img.remove(); timeline.clearSlot(); drag=null }
    const cancel=()=>{ cleanup() }
    drag={cancel}
    addEventListener('pointermove',move,true); addEventListener('pointerup',end,true); addEventListener('pointercancel',cancel,true)
    move(ev)
  }
  async function addRecording(){
    const r=await api.media('open')
    if(r?.cancelled) return
    if(r?.error) return say(`Couldn’t open: ${r.error}`)
    for(const e of r?.errors||[]) say(`Couldn’t open ${e.name}: ${e.error}`)
    const recs=takeFiles(r?.files||[])
    if(recs[0]){ browser.render(); browser.choose(recs[0],{quiet:true}); say(`Added ${plural(recs.length,'recording')} to the clips list.`) }
    return recs
  }
  // Files opened or dropped from elsewhere: listed under Added (this movie
  // only), or the library tile when it is the same file.
  function takeFiles(list){
    const out=[]
    for(const f of list){
      const r=recFor({handle:f.handle,name:f.name,size:f.size,own:true})
      const twin=library.files.find(x=>fileKey(x)===fileKey(r))
      if(twin){ out.push(twin); continue }
      if(!r.added){ r.added=true; added.push(r) }
      ensurePoster(r)
      out.push(r)
    }
    return out
  }

  // ---------------- the clips folder ----------------
  let relistTimer=0, listing=null
  const relistSoon=()=>{ clearTimeout(relistTimer); relistTimer=setTimeout(()=>void relist(),150) }
  async function relist(){
    if(listing) return listing.then(()=>relist())
    listing=(async()=>{
      const r=await api.media('library.list')
      if(!opened) return
      if(r?.error){ library={...library,loaded:true,error:r.error}; browser.render(); return }
      const path=String(r.folder?.name||'')
      const first=!library.loaded
      const before=new Set(library.files.map(x=>x.handle))
      const now=(r.files||[]).map(f=>recFor({...f,lib:true}))
      // A file used in the movie that left the folder: its clips show "File missing".
      const keep=new Set(now.map(x=>x.handle))
      for(const old of library.files) if(!keep.has(old.handle) && project?.sources.some(s=>s.handle===old.handle)){ old.status='bad'; old.error='File missing' }
      library={loaded:true,files:now,folderPath:path,folderName:path.split(/[\\/]/).filter(Boolean).pop() || 'Soundstage Clips',error:''}
      for(const x of now) if(!first && !before.has(x.handle)) ensurePoster(x)
      if(pendingSelect){ const twin=now.find(x=>fileKey(x)===pendingSelect); if(twin){ browser.render(); browser.choose(twin,{quiet:true}); pendingSelect=null } }
      browser.render()
      render()
    })()
    try { await listing } finally { listing=null }
  }
  let libReady=null
  function startLibrary(){ libReady=relist().catch(()=>{}); void api.media('library.watch') }
  function reveal(r){
    if(!r) return
    void api.media('library.reveal',r.handle).then(x=>{ if(x?.error) say(x.error) })
  }
  async function findFile(c){
    const r=await api.media('open')
    if(r?.cancelled || !r?.files?.length){ if(r?.error) say(r.error); return }
    const rec=recFor({handle:r.files[0].handle,name:r.files[0].name,size:r.files[0].size,own:true})
    await analyse(rec)
    if(rec.status!=='ready') return say(`Can’t read ${rec.label}.`)
    const s=sourceOf(c)
    if(Math.abs(rec.meta.duration-s.duration)>1) say(`${rec.label} is ${mss(rec.meta.duration)} long; the missing file was ${mss(s.duration)}. Using it anyway.`)
    s.handle=rec.handle
    changed(); viewer.invalidate(); render()
    say(`Found ${rec.label}.`)
  }

  // ---------------- the movie project ----------------
  function setProject(p,{auto=false}={}){
    project=p
    for(const k of ['sources','clips','audio']) if(!Array.isArray(project[k])) project[k]=[]
    commands.clear(); sel=null; playhead=0; titleAuto=auto; ranges.clear()
    added=[]; lastSaved=''
    viewer.toMovie({show:false}); viewer.invalidate()
    timeline.zoomFit()
    setSaved(project.clips.length ? 'saved' : 'empty')
    stateCb(stateNow())
  }
  function newMovie(title=DEFAULT_TITLE){
    setProject(M.newProject(title),{auto:title===DEFAULT_TITLE})
    savePrefs({last:project.id})
    render(); void viewer.show()
  }
  async function loadMovie(id){
    await flush()
    const r=await api.media('project.load',id)
    if(r?.error){ say(`Couldn’t open that movie: ${r.error}`); return false }
    const p=M.upgrade(r.project)
    setProject(p)
    lastSaved=JSON.stringify(M.toStored(p))
    savePrefs({last:p.id})
    for(const s of p.sources){
      if(!s.handle) continue
      const st=await api.media('stat',s.handle)
      if(st?.error){ s.handle=null; continue }
      const rec=recFor({handle:s.handle,name:st.name,size:st.size,own:true})
      void analyse(rec).then(()=>{ wantPeaks(rec); render() })
      if(!library.files.some(x=>fileKey(x)===fileKey(rec)) && !rec.added){ rec.added=true; added.push(rec) }
    }
    if(r.missing?.length) say(`${plural(r.missing.length,'recording')} of ${p.title} ${r.missing.length===1?'is':'are'} missing. Select ${r.missing.length===1?'its clip':'those clips'} and choose Find file.`)
    else say(`Opened ${p.title}.`)
    browser.render(); render(); void viewer.show()
    return true
  }
  async function reopenLast(){
    if(prefs.last && await loadQuiet(prefs.last)) return
    const list=await api.media('project.list')
    const first=list?.projects?.[0]
    if(first && await loadQuiet(first.id)) return
    newMovie()
  }
  async function loadQuiet(id){ const r=await api.media('project.list'); if(!r?.projects?.some(x=>x.id===id)) return false; return loadMovie(id) }
  // Saves only a movie with something in it; copies of channel files (held
  // in memory) can't be kept, so such a movie says it isn't saved.
  async function flush(){
    clearTimeout(saveTimer); saveTimer=0
    if(!project) return
    if(!project.clips.length && !project.audio.length){ setSaved('empty'); return }
    const used=new Set([...project.clips.map(c=>c.src),...project.audio.map(x=>x.src)])
    const sources=project.sources.filter(s=>used.has(s.id))
    if(sources.some(s=>String(s.handle).startsWith('mem:'))){ setSaved('error','This movie uses a copy of a channel file, which lives only while the editor is open. Save the video to keep it.'); return }
    const stored=M.toStored({...project,sources:sources.map(s=>({...s,handle:s.handle && !String(s.handle).startsWith('mem:') ? s.handle : null})),activeSource:sources.some(s=>s.id===project.activeSource) ? project.activeSource : sources[0]?.id ?? null})
    const text=JSON.stringify(stored)
    if(text===lastSaved){ setSaved('saved'); return }
    setSaved('saving')
    await savePromise
    savePromise=api.media('project.save',stored).then(r=>{
      if(r?.error) setSaved('error',r.error)
      else { lastSaved=text; setSaved('saved'); if(prefs.last!==stored.id) savePrefs({last:stored.id}) }
    },()=>setSaved('error','The project could not be written.'))
    return savePromise
  }
  function setSaved(state,why=''){ saved={state,why}; paintSaved() }

  // ---------------- top bar ----------------
  function buildBar(){
    ui.title=el('h1','',DEFAULT_TITLE)
    ui.proj=button('ei-proj','',ui.title,icon('chevron-down')); ui.proj.id='edProject'
    attrs(ui.proj,{'aria-haspopup':'menu','aria-expanded':'false',title:'Rename, new movie, recent movies'})
    ui.proj.removeAttribute('aria-label')
    ui.saved=el('span','ei-saved'); ui.saved.id='edSaved'
    ui.undo=button('oa-icbtn','Undo (Ctrl+Z)',icon('undo-2')); ui.undo.id='edUndo'
    ui.redo=button('oa-icbtn','Redo (Ctrl+Shift+Z)',icon('redo-2')); ui.redo.id='edRedo'
    ui.keys=button('oa-icbtn','Editor keys (?)',icon('keyboard')); ui.keys.id='edKeys'
    ui.save=button('oa-btn oa-btn--primary','',icon('download'),el('span','','Save video')); ui.save.id='edSave'
    const kids=[ui.proj,ui.saved,el('span','ei-bar__sp')]
    if(mode==='window'){
      ui.live=button('ei-live',''); ui.live.id='edLive'; ui.live.title='Show the Soundstage window'; ui.live.hidden=true
      ui.live.addEventListener('click',()=>void api.editor?.('focus-main'))
      ui.liveRule=el('span','ei-vline'); ui.liveRule.hidden=true
      kids.push(ui.live,ui.liveRule)
    }
    kids.push(ui.undo,ui.redo,ui.keys,ui.save)
    ui.bar=el('header','ei-bar',...kids); ui.bar.id='edBar'
    ui.proj.addEventListener('click',()=>projectMenu())
    ui.proj.addEventListener('dblclick',e=>{ e.preventDefault(); layers.closeMenu({restore:false}); rename() })
    ui.undo.addEventListener('click',()=>{ if(commands.canUndo){ commands.undo() } })
    ui.redo.addEventListener('click',()=>{ if(commands.canRedo){ commands.redo() } })
    ui.keys.addEventListener('click',()=>openKeys())
    ui.save.addEventListener('click',()=>openSave())
  }
  function paintBar(){
    if(!project) return
    setText(ui.title,project.title)
    ui.proj.setAttribute('aria-label',`${project.title}. Movie menu: rename, new movie, recent movies`)
    if(mode==='window') document.title=`${project.title} – Soundstage Editor`
    for(const [b,on] of [[ui.undo,commands.canUndo],[ui.redo,commands.canRedo]]) b.setAttribute('aria-disabled',String(!on))
    paintSaveButton()
    paintSaved()
    paintLive()
  }
  function paintSaveButton(){
    if(!project) return
    const label=ui.save.lastChild
    if(save?.running){
      setText(label,saveProgress===null ? 'Saving…' : `Saving ${saveProgress}%`)
      ui.save.removeAttribute('aria-disabled'); ui.save.title='Saving. Click to see progress or stop it.'
      return
    }
    setText(label,'Save video')
    const missing=project.clips.filter(isMissing).length
    const why=!project.clips.length ? 'Add a clip first' : missing ? `${missing===1?"1 clip's file is":`${missing} clips' files are`} missing` : ''
    if(why){ ui.save.setAttribute('aria-disabled','true'); ui.save.title=why } else { ui.save.removeAttribute('aria-disabled'); ui.save.title='Save video (Ctrl+E)' }
  }
  function paintSaved(){
    if(!ui.saved) return
    const s=saved.state
    ui.saved.hidden=s==='empty'
    ui.saved.classList.toggle('is-attn',s==='error')
    const [ic,text,title]=s==='saving' || s==='pending' ? ['loader-circle','Saving…','Saving automatically'] : s==='error' ? ['triangle-alert','Not saved',saved.why] : ['check','Saved','Saved automatically']
    if(ui.saved.dataset.k!==s+text){ ui.saved.dataset.k=s+text; ui.saved.replaceChildren(icon(ic),lbl(text)) }
    ui.saved.title=title
    ui.saved.setAttribute('aria-label',s==='error' ? `Not saved: ${saved.why}` : text)
  }
  // Pop out window only: "In <channel>" + Clip / Rec bugs while they are on.
  function paintLive(){
    if(mode!=='window' || !ui.live) return
    const w=typeof live==='function' ? live() : null
    const on=!!w?.channel
    ui.live.hidden=!on; ui.liveRule.hidden=!on
    if(!on) return
    const kids=[lbl(`In ${clean(w.channel,64)}`)]
    for(const b of (w.bugs||[]).slice(0,3)) kids.push(el('span','oa-bug is-rec',icon(b.kind==='clip'?'history':'circle-dot'),clean(b.text,24)))
    ui.live.replaceChildren(...kids)
    ui.live.setAttribute('aria-label',`In ${clean(w.channel,64)}. Show the Soundstage window`)
  }
  async function projectMenu(){
    const list=await api.media('project.list')
    const others=(list?.projects||[]).filter(p=>p.id!==project?.id).slice(0,8)
    const items=[
      {label:'New movie',icon:'plus',run:()=>void (async()=>{ await flush(); newMovie() })()},
      {label:'Rename…',icon:'pencil',run:()=>rename()},
    ]
    if(others.length){
      items.push({sep:true})
      for(const p of others) items.push({label:p.title,icon:'film',key:mss(p.runtime||0),run:()=>void loadMovie(p.id)})
    }
    items.push({sep:true},{label:'Delete movie…',icon:'trash-2',run:()=>void deleteMovie()})
    layers.openMenu(items,'Movie',{anchor:ui.proj},{back:ui.proj,onClose:()=>ui.proj.setAttribute('aria-expanded','false')})
    ui.proj.setAttribute('aria-expanded','true')
  }
  function rename(){
    if(!project || ui.bar.querySelector('.ei-proj__in')) return
    const input=el('input','ei-proj__in'); attrs(input,{maxlength:'120','aria-label':'Movie name',spellcheck:'false'})
    input.value=project.title
    ui.proj.hidden=true
    ui.proj.after(input)
    input.focus(); input.select()
    let done=false
    const finish=ok=>{
      if(done) return; done=true
      const v=clean(input.value,120)
      input.remove(); ui.proj.hidden=false
      if(ok && v && v!==project.title){ project.title=v; titleAuto=false; changed(); say(`Renamed to ${v}.`); stateCb(stateNow()) }
      paintBar(); ui.proj.focus()
    }
    input.addEventListener('keydown',e=>{ e.stopPropagation(); if(e.key==='Enter'){ e.preventDefault(); finish(true) } else if(e.key==='Escape'){ e.preventDefault(); finish(false) } })
    input.addEventListener('blur',()=>finish(true))
  }
  async function deleteMovie(){
    if(!project) return
    const title=project.title, id=project.id
    const ok=await layers.confirm({title:`Delete ${title}?`,text:'The movie goes. Your recordings stay where they are, and videos you saved stay too.',ok:'Delete movie',cancel:'Keep it',danger:true})
    if(!ok) return
    clearTimeout(saveTimer)
    const r=await api.media('project.delete',id)
    if(r?.error) return say(`Couldn’t delete ${title}: ${r.error}`)
    lastSaved=''
    project=null
    const list=await api.media('project.list')
    const next=list?.projects?.[0]
    if(!(next && await loadMovie(next.id))) newMovie()
    say(`Deleted ${title}.`)
  }
  function openKeys(){
    const dl=el('dl','ei-keys')
    for(const [keys,what] of KEYS) dl.append(el('dt','',...keys.map(k=>el('span','oa-kbd',k))),el('dd','',what))
    const close=button('oa-btn','','Close')
    const h=el('h2','','Editor keys'); h.id='edKeysT'
    const x=button('oa-icbtn','Close (Esc)',icon('x'))
    const sheet=el('div','ei-sheet',el('div','ei-sheet__hd',h,x),el('div','ei-sheet__bd',dl),el('div','ei-sheet__ft',el('small','','Single-letter keys are off while you type in a name or number.'),close))
    sheet.id='edKeySheet'; attrs(sheet,{role:'dialog','aria-modal':'true','aria-labelledby':'edKeysT'})
    const s=layers.openSheet(sheet,{back:ui.keys})
    close.addEventListener('click',()=>s.close()); x.addEventListener('click',()=>s.close())
    close.focus()
  }
  function openSave(){
    if(ui.save.getAttribute('aria-disabled')==='true'){ say(ui.save.title); return }
    viewer.stop()
    void flush()
    void save.open()
  }
  function savedToast(v){
    app.querySelector('.ei-toast')?.remove()
    const t=el('div','oa-toast ei-toast'); attrs(t,{role:'status'}); t.id='edToast'
    const x=button('oa-icbtn x','Dismiss',icon('x')); x.addEventListener('click',()=>t.remove())
    const acts=el('div','act')
    const rec=v.handle ? recFor({handle:v.handle,name:v.name,size:v.size,own:true}) : null
    if(rec){
      const show=button('oa-btn oa-btn--sm','',icon('folder-open'),'Show in folder'); show.addEventListener('click',()=>reveal(rec))
      const play=button('oa-btn oa-btn--sm','',icon('play'),'Play'); play.addEventListener('click',()=>{ t.remove(); void watch(rec,{t:0,play:true}) })
      acts.append(show,play)
    }
    t.append(el('div','oa-toast__hd',icon('circle-check'),el('span','',`Saved ${v.name}, ${mb(v.size)}`),x),
      el('p','',`${v.codec==='hevc'?'H.265':v.codec==='av1'?'AV1':v.codec==='vp9'?'VP9':'H.264'} on ${v.where==='gpu'?'your graphics card':'the processor'}. Your recordings are unchanged.`),acts)
    app.append(t)
    say(`Saved ${v.name}.`)
    notify({kind:'saved',text:`Saved ${v.name}, ${mb(v.size)}`})
    relistSoon()
    stateCb(stateNow())
  }

  // ---------------- popovers ----------------
  function openSpeed(id,anchor=null){
    const c=clipById(id); if(!c) return
    if(isFreezeClip(c)) return say('A freeze frame has no speed. Drag its edges to change how long it holds.')
    if(layers.popKey()===`speed:${id}`){ layers.closePop(); return }
    select({kind:'clip',id})
    viewer.toMovie({show:false}); viewer.paintBar()
    anchor ||= document.getElementById('edSpeedBtn')
    if(!anchor) return
    popObj=speedPopover(ctx,id); speedFor=id
    layers.openPop(popObj.node,{anchor,key:`speed:${id}`,onClose:()=>{ popObj=null; speedFor=null; render() }})
    popObj.focus(); render()
  }
  function openVolume(target,anchor=null){
    if(layers.popKey()===`volume:${target.id}`){ layers.closePop(); return }
    select(target)
    viewer.toMovie({show:false}); viewer.paintBar()
    anchor ||= document.getElementById('edVolBtn')
    if(!anchor) return
    popObj=volumePopover(ctx,target); speedFor=null
    layers.openPop(popObj.node,{anchor,key:`volume:${target.id}`,onClose:()=>{ popObj=null; render() }})
    popObj.focus(); render()
  }

  // ---------------- menus (contract §6) ----------------
  const menus={
    clip(id,local,at){
      const c=clipById(id); if(!c) return
      const s=sourceOf(c), L=clipLength(c), fr=isFreezeClip(c), silent=!s?.audio, r=recOfSource(s), f=1/(s?.video?.fps||30)
      const edge=local<2*f || local>L-2*f
      const fadeKey=v=>v>0 ? `${Math.round(v*10)/10} s` : null
      layers.openMenu([
        {label:'Split here',icon:'scissors',disabled:edge,why:'Too close to the edge of the clip',run:()=>act.split(id,local)},
        {label:'Split at playhead',icon:'scissors-line-dashed',key:'Ctrl+B',run:()=>{ select({kind:'clip',id}); act.splitAtPlayhead() }},
        {label:'Trim start to here',icon:'arrow-left-to-line',disabled:edge||fr,why:fr?'Drag the edges of a freeze frame':'Too close to the edge',run:()=>act.trimTo(id,'start',local)},
        {label:'Trim end to here',icon:'arrow-right-to-line',disabled:edge||fr,why:fr?'Drag the edges of a freeze frame':'Too close to the edge',run:()=>act.trimTo(id,'end',local)},
        {sep:true},
        {label:'Speed…',icon:'gauge',key:'Ctrl+R',disabled:fr,why:'A freeze frame has no speed',run:()=>openSpeed(id)},
        {label:'Add freeze frame',icon:'snowflake',key:'Alt+F',disabled:fr||!s?.video,why:fr?'This is a freeze frame':'This clip has no picture',run:()=>act.freeze(id,local)},
        {label:'Instant replay',icon:'repeat-2',disabled:fr,why:'A freeze frame has nothing to replay',sub:[
          {label:'Replay at normal speed',key:'1×',run:()=>act.replay(id,1)},
          {label:'Replay slow',key:'0.5×',run:()=>act.replay(id,0.5)},
          {label:'Replay slower',key:'0.25×',run:()=>act.replay(id,0.25)},
          {label:'Replay slowest',key:'0.1×',run:()=>act.replay(id,0.1)},
        ]},
        {sep:true},
        {label:c.audioDetached?'Attach audio':'Detach audio',icon:c.audioDetached?'link':'unlink',key:'Ctrl+Alt+B',disabled:!c.audioDetached && (silent||fr),why:fr?'A freeze frame is silent':'This clip has no sound',run:()=>act.toggleDetach(id)},
        {label:'Volume and fades',icon:'volume-2',disabled:silent||fr||c.audioDetached,why:c.audioDetached?'Its sound is below it now':fr?'A freeze frame is silent':'This clip has no sound',sub:[
          {label:'Mute',checked:!!c.mute,key:'M',run:()=>{ select({kind:'clip',id}); act.mute() }},
          {label:'Volume…',icon:'sliders-horizontal',run:()=>openVolume({kind:'clip',id})},
          {sep:true},
          {label:'Fade in',checked:c.fadeIn>0,key:fadeKey(c.fadeIn),run:()=>run('fade in',st=>T.updateClip(st,id,{fadeIn:c.fadeIn>0?0:Math.min(0.5,L/2)}))},
          {label:'Fade out',checked:c.fadeOut>0,key:fadeKey(c.fadeOut),run:()=>run('fade out',st=>T.updateClip(st,id,{fadeOut:c.fadeOut>0?0:Math.min(0.5,L/2)}))},
        ]},
        {sep:true},
        {label:'Duplicate',icon:'copy',key:'Ctrl+D',run:()=>{ select({kind:'clip',id}); act.dup() }},
        {label:'Delete',icon:'trash-2',key:'Del',run:()=>{ select({kind:'clip',id}); act.del() }},
        {label:'Show in folder',icon:'folder-open',disabled:!r?.revealable || r.status==='bad',why:'This file isn’t on this PC',run:()=>reveal(r)},
      ],nameOf(c),at,{back:document.querySelector(`#edTrack .ei-clip[data-id="${CSS.escape(id)}"]`) || document.activeElement})
    },
    audio(id,local,at){
      const x=project.audio.find(a=>a.id===id); if(!x) return
      const len=(x.out-x.in)/(x.speed||1), edge=local<=0.05 || local>=len-0.05
      const owner=clipById(x.anchor)
      const items=[
        {label:'Split here',icon:'scissors',disabled:edge,why:'Too close to the edge',run:()=>act.splitAudio(id,local)},
        {label:'Split at playhead',icon:'scissors-line-dashed',key:'Ctrl+B',run:()=>{ select({kind:'audio',id}); act.splitAtPlayhead() }},
        {label:'Trim start to here',icon:'arrow-left-to-line',disabled:edge,why:'Too close to the edge',run:()=>act.trimAudioTo(id,'start',local)},
        {label:'Trim end to here',icon:'arrow-right-to-line',disabled:edge,why:'Too close to the edge',run:()=>act.trimAudioTo(id,'end',local)},
        {sep:true},
        {label:'Attach audio',icon:'link',key:'Ctrl+Alt+B',disabled:!owner,why:'Its clip is gone',run:()=>act.attach(id)},
        {label:'Volume and fades',icon:'volume-2',sub:[
          {label:'Mute',checked:!!x.mute,key:'M',run:()=>{ select({kind:'audio',id}); act.mute() }},
          {label:'Volume…',icon:'sliders-horizontal',run:()=>openVolume({kind:'audio',id})},
          {sep:true},
          {label:'Fade in',checked:x.fadeIn>0,key:x.fadeIn>0?`${Math.round(x.fadeIn*10)/10} s`:null,run:()=>run('fade in',st=>T.updateAudio(st,id,{fadeIn:x.fadeIn>0?0:Math.min(0.5,len/2)}))},
          {label:'Fade out',checked:x.fadeOut>0,key:x.fadeOut>0?`${Math.round(x.fadeOut*10)/10} s`:null,run:()=>run('fade out',st=>T.updateAudio(st,id,{fadeOut:x.fadeOut>0?0:Math.min(0.5,len/2)}))},
        ]},
        {sep:true},
        {label:'Delete',icon:'trash-2',key:'Del',run:()=>{ select({kind:'audio',id}); act.del() }},
      ]
      layers.openMenu(items,`${owner?nameOf(owner):'Clip'} audio`,at)
    },
    empty(t,at){
      layers.openMenu([
        {label:'Add recording…',icon:'plus',run:()=>void addRecording()},
        {label:'Paste',icon:'clipboard-paste',key:'Ctrl+V',disabled:!clipboard,why:'Nothing copied yet',run:()=>act.paste(t)},
        {label:'Play from here',icon:'play',disabled:!project.clips.length,why:'Add a clip first',run:()=>{ setPlayhead(t,{movie:true}); void viewer.togglePlay() }},
        {sep:true},
        {label:'Snapping',checked:snapping,key:'Shift+M',run:()=>toggleSnapping()},
        {label:'Zoom to fit',icon:'scan-line',key:'Shift+Z',disabled:!project.clips.length,why:'Add a clip first',run:()=>timeline.zoomFit()},
      ],'Movie',at)
    },
    tile(r,at){
      const ok=r.status!=='bad'
      layers.openMenu([
        {label:'Add to movie',icon:'list-plus',key:'E',disabled:!ok,why:"Can't read this file",run:()=>void addFromBrowser(r,'end')},
        {label:'Insert at playhead',icon:'between-horizontal-start',key:'W',disabled:!ok,why:"Can't read this file",run:()=>void addFromBrowser(r,'playhead')},
        {label:'Play',icon:'play',key:'Space',disabled:!ok,why:"Can't read this file",run:()=>void watch(r,{t:ranges.get(r.handle)?.a ?? 0,play:true})},
        {sep:true},
        {label:'Show in folder',icon:'folder-open',disabled:!r.revealable,why:'This file isn’t on this PC',run:()=>reveal(r)},
      ],r.label,at)
    },
  }

  // ---------------- selection, playhead, viewer ----------------
  function select(s){
    const same=(s?.kind===sel?.kind && s?.id===sel?.id)
    sel=s
    if(s && viewer.mode==='clip') viewer.toMovie({show:true})
    if(!same){ if(popObj && layers.popKey() && !layers.popKey().endsWith(`:${s?.id}`)) layers.closePop({restore:false}); render() }
  }
  function setPlayhead(t,{show=false,movie=false}={}){
    if(!project) return
    playhead=Math.min(Math.max(t,0),T.layout(project.clips).total)
    timeline.paintPlayhead()
    if(movie && viewer.mode!=='movie') viewer.toMovie({show:false})
    if(viewer.mode==='movie'){
      if(show){ if(viewer.playing) viewer.stop(); void viewer.show(playhead) }
      viewer.paintTc()
    }
  }
  async function watch(r,{t=0,play=false}={}){
    pendingSelect=null
    if(r.status!=='ready') await analyse(r)
    if(r.status!=='ready') return say(`Can’t read ${r.label}.`)
    browser.choose(r,{quiet:true})
    await viewer.showClip(r,{t,playNow:play})
  }
  let skimT=0, skimTimer=0
  function skimMovie(t){
    if(t===null || viewer.playing || timeline.busy || drag){ clearTimeout(skimTimer); if(viewer.overlay?.kind==='movie-skim') viewer.clearOverlay(); return }
    if(viewer.mode!=='movie') return
    skimT=t
    clearTimeout(skimTimer)
    skimTimer=setTimeout(()=>{
      const hit=T.clipAtTime(project.clips,skimT); if(!hit) return
      const c=project.clips[hit.index], r=recOfSource(sourceOf(c))
      if(!r || isMissing(c)) return
      const src=sourceAt(c,hit.local).t
      viewer.showOverlay(frame(r,src,640,360,{latest:true}),[el('span','','Movie',lbl(`, ${nameOf(c)}`))],'movie-skim')
    },40)
  }
  function trimFrame(s,t,what,tail){
    if(!s){ if(viewer.overlay?.kind==='trim') viewer.clearOverlay(); return }
    const r=recOfSource(s); if(!r) return
    viewer.showOverlay(frame(r,t,640,360,{latest:true}),[el('span','',what,lbl(tail))],'trim')
  }
  async function movieSegments(){
    const {starts}=T.layout(project.clips), out=[]
    for(const [i,c] of project.clips.entries()){
      const s=sourceOf(c), r=recOfSource(s)
      let media=BLANK
      if(r && r.status!=='bad'){ if(r.status!=='ready') await analyse(r); if(r.status==='ready') media=await mediaOf(r).catch(()=>BLANK) }
      out.push({...c,media,start:starts[i],fps:s?.video?.fps||30})
    }
    return out
  }
  async function movieLane(){
    const out=[]
    for(const {item,start} of T.resolveAudio(project)){
      const s=project.sources.find(x=>x.id===item.src), r=recOfSource(s)
      if(r?.status==='ready') out.push({...item,media:await mediaOf(r).catch(()=>BLANK),start})
    }
    return out
  }
  const movieKey=()=>JSON.stringify([project?.clips,project?.audio,project?.sources.map(s=>[s.id,s.handle,recOfSource(s)?.status])])

  // ---------------- render ----------------
  function render(){
    if(!built || renderQueued) return
    renderQueued=true
    requestAnimationFrame(()=>{
      renderQueued=false
      if(!project || !opened) return
      paintBar()
      timeline.render()
      viewer.render()
      for(const r of library.files) browser.paintRec(r)
      for(const r of added) browser.paintRec(r)
      popObj?.update()
      layers.reposition()
    })
  }
  function toggleSnapping(){ snapping=!snapping; savePrefs({snap:snapping}); say(snapping?'Snapping on.':'Snapping off.'); render() }
  function setTimelineHeight(h,{done=false}={}){
    if(h!==null){
      const max=Math.max(180,app.getBoundingClientRect().height-180)
      const v=Math.round(Math.min(Math.max(h,160),max))
      app.dataset.tl='1'; app.style.setProperty('--ei-tl-user',`${v}px`)
      ui.tlH=v
    }
    if(done && ui.tlH) savePrefs({tlH:ui.tlH})
    timeline.render()
  }
  function wireVsplit(v){
    const set=w=>{ const max=Math.max(240,app.getBoundingClientRect().width-380); const px=Math.round(Math.min(Math.max(w,220),max)); app.style.setProperty('--ei-br-user',`${px}px`); return px }
    v.addEventListener('pointerdown',e=>{
      if(e.button!==0) return
      e.preventDefault()
      const w0=browser.el.getBoundingClientRect().width, x0=e.clientX
      grab(v,e.pointerId)
      let last=w0
      const mv=ev=>{ last=set(w0+ev.clientX-x0) }
      const up=()=>{ v.removeEventListener('pointermove',mv); v.removeEventListener('pointerup',up); savePrefs({brW:last}); timeline.render() }
      v.addEventListener('pointermove',mv); v.addEventListener('pointerup',up)
    })
    v.addEventListener('keydown',e=>{
      const d={ArrowLeft:-16,ArrowRight:16}[e.key]; if(!d) return
      e.preventDefault(); e.stopPropagation()
      savePrefs({brW:set(browser.el.getBoundingClientRect().width+d)})
    })
  }

  // ---------------- OS drops (up to 32 files) ----------------
  function wireDrops(){
    let depth=0
    const hasFiles=e=>e.dataTransfer?.types?.includes('Files')
    app.addEventListener('dragenter',e=>{ if(!hasFiles(e)) return; e.preventDefault(); depth++ })
    app.addEventListener('dragover',e=>{
      if(!hasFiles(e)) return
      e.preventDefault(); e.dataTransfer.dropEffect='copy'
      const n=e.dataTransfer.items?.length || 0
      if(timeline.overTrack(e.clientX,e.clientY) && project){ browser.hideDrop(); timeline.showSlot(e.clientX,5,n>1?`Insert ${n} videos`:'Insert') }
      else { timeline.clearSlot(); browser.showDrop(n) }
    })
    app.addEventListener('dragleave',e=>{ if(!hasFiles(e)) return; depth=Math.max(0,depth-1); if(!depth){ browser.hideDrop(); timeline.clearSlot() } })
    app.addEventListener('drop',e=>{
      if(!hasFiles(e)) return
      e.preventDefault(); e.stopPropagation()
      depth=0
      const over=timeline.overTrack(e.clientX,e.clientY) && project ? timeline.dropAt(e.clientX,5) : null
      browser.hideDrop(); timeline.clearSlot()
      // The preload hands over this trusted drop's files (same task).
      const pending=api.media('drop')
      void pending.then(async r=>{
        if(r?.error) return say(`Couldn’t add: ${r.error}`)
        for(const x of r?.errors||[]) say(`Couldn’t add ${x.name}: ${x.error}`)
        const recs=takeFiles(r?.files||[])
        browser.render()
        if(r?.skipped) say(`Added the first 32 files. ${r.skipped} more were left out.`)
        if(!over){ if(recs.length) say(`Added ${plural(recs.length,'video')} under Added.`); return }
        let index=over.index
        for(const rec of recs){ await analyse(rec); if(rec.status==='ready'){ await addFromBrowser(rec,{index},null); index++ } }
      })
    })
  }

  // ---------------- keyboard (contract §7) ----------------
  function wireKeys(){
    app.addEventListener('keydown',onKey)
    // Keys with focus nowhere (body) while the editor tab is showing.
    document.addEventListener('keydown',e=>{ if(e.target===document.body || e.target===document.documentElement){ if(visible()) onKey(e) } })
  }
  function onKey(e){
    if(!opened || e.isComposing || e.defaultPrevented) return
    const k=e.key, code=e.code, ctrl=e.ctrlKey||e.metaKey, shift=e.shiftKey, alt=e.altKey
    if(['Control','Shift','Alt','Meta','AltGraph','OS'].includes(k)) return
    const eat=()=>{ e.preventDefault(); e.stopImmediatePropagation() }
    if(k==='Escape'){ if(handleEscape()) eat(); return }
    if(layers.sheetOpen || layers.menuOpen) return
    const typing=editable(e.target)
    if(typing) return
    const t=e.target
    const onTile=!!t.closest?.('.ei-tile'), onClip=!!t.closest?.('.ei-clip,.ei-aclip')
    const onControl=!!t.closest?.('button,[role=radio],[role=menuitem],[role=checkbox],[role=slider],input,select')
    // Ctrl / Cmd shortcuts
    if(ctrl && !alt){
      if(code==='KeyZ'){ eat(); if(shift) commands.redo(); else commands.undo(); return }
      if(code==='KeyY'){ eat(); commands.redo(); return }
      if(code==='KeyB'){ eat(); act.splitAtPlayhead(); return }
      if(code==='KeyR'){ eat(); if(sel?.kind==='clip') openSpeed(sel.id); else { const h=clipUnderPlayhead(); if(h) openSpeed(h.id); else say('Select a clip first.') } return }
      if(code==='KeyD'){ eat(); act.dup(); return }
      if(code==='KeyC'){ if(onClip || sel){ eat(); act.copy() } return }
      if(code==='KeyV'){ eat(); act.paste(); return }
      if(code==='KeyE'){ eat(); openSave(); return }
      if(k==='='||k==='+'||code==='NumpadAdd'){ eat(); timeline.zoomBy(1.5); return }
      if(k==='-'||code==='NumpadSubtract'){ eat(); timeline.zoomBy(1/1.5); return }
      if(code==='Slash'){ eat(); openKeys(); return }
      return
    }
    if(ctrl && alt && code==='KeyB'){ eat(); if(sel?.kind==='audio') act.attach(sel.id); else if(sel?.kind==='clip') act.toggleDetach(sel.id); else say('Select a clip first.'); return }
    if(alt && !ctrl && code==='KeyF'){ eat(); act.freeze(); return }
    if(alt) return
    if((k==='F10' && shift) || k==='ContextMenu'){
      const cn=t.closest?.('.ei-clip'), an=t.closest?.('.ei-aclip')
      if(cn){ eat(); const b=cn.getBoundingClientRect(); const i=project.clips.findIndex(c=>c.id===cn.dataset.id); const start=T.layout(project.clips).starts[i]; menus.clip(cn.dataset.id,Math.min(Math.max(playhead-start,0),clipLength(project.clips[i])),{x:b.left+12,y:b.bottom-8}); return }
      if(an){ eat(); const b=an.getBoundingClientRect(); menus.audio(an.dataset.id,0,{x:b.left+12,y:b.bottom-8}); return }
      return
    }
    switch(k){
      case ' ':
        if(onControl && !t.closest('#edPlay')) return
        eat()
        if(onTile){ const r=browser.selected; if(r){ if(viewer.mode==='clip' && viewer.clip?.rec===r) void viewer.togglePlay(); else void watch(r,{t:ranges.get(r.handle)?.a ?? 0,play:true}) } return }
        if(onClip && viewer.mode!=='movie') viewer.toMovie({show:false})
        void viewer.togglePlay(); return
      case '?': eat(); openKeys(); return
      case 'Delete': case 'Backspace': if(!sel || onTile) return; eat(); act.del(); return
      case 'ArrowLeft': case 'ArrowRight':
        if(onControl && !t.closest('#edPlay')) return
        eat(); viewer.step((k==='ArrowRight'?1:-1)*(shift ? (viewer.mode==='clip' ? viewer.clip?.rec.meta?.video?.fps||30 : fpsAt(playhead)) : 1)); return
      case 'ArrowUp': case 'ArrowDown':
        if(onControl || onTile) return
        eat(); jumpEdge(k==='ArrowDown'?1:-1); return
      case 'Home': case 'End':
        if(onTile) return
        eat(); viewer.jump(k==='End'); return
      case '[': eat(); act.trimToPlayhead('start'); return
      case ']': eat(); act.trimToPlayhead('end'); return
    }
    switch(code){
      case 'KeyJ': eat(); void viewer.shuttleBy(-1); return
      case 'KeyK': eat(); viewer.stop(); return
      case 'KeyL': eat(); void viewer.shuttleBy(1); return
      case 'KeyE': case 'KeyW': {
        const r=browser.hover || (viewer.mode==='clip' ? viewer.clip?.rec : null) || browser.selected
        if(!r) return
        eat(); void addFromBrowser(r,code==='KeyE'?'end':'playhead'); return
      }
      case 'KeyM': eat(); if(shift) toggleSnapping(); else act.mute(); return
      case 'KeyZ': if(shift){ eat(); timeline.zoomFit() } return
      case 'KeyF': if(shift) return; eat(); viewer.toggleFull(); return
    }
  }
  function fpsAt(t){ const h=project ? T.clipAtTime(project.clips,t) : null; return h ? sourceOf(project.clips[h.index])?.video?.fps || 30 : 30 }
  function jumpEdge(dir){
    if(!project?.clips.length) return
    const {starts,total}=T.layout(project.clips), edges=[...starts,total]
    const next=dir>0 ? edges.find(x=>x>playhead+1e-3) : [...edges].reverse().find(x=>x<playhead-1e-3)
    if(next!==undefined){ viewer.toMovie({show:false}); setPlayhead(next,{show:true}); timeline.follow() }
  }

  // ---------------- Esc ladder (never closes the editor) ----------------
  function handleEscape(){
    if(!opened) return false
    if(drag){ drag.cancel(); say('Cancelled.'); return true }
    if(browser.cancelPress()) return true
    if(timeline.cancelGesture()){ say('Cancelled.'); return true }
    if(layers.any){ layers.escape(); return true }
    if(document.fullscreenElement && app.contains(document.fullscreenElement)){ void document.exitFullscreen().catch(()=>{}); return true }
    const editing=app.querySelector('.ei-proj__in'); if(editing){ editing.blur(); return true }
    if(ranges.size){ const list=[...ranges.keys()]; ranges.clear(); for(const h of list){ const r=files.get(h); if(r) browser.paintRec(r) } viewer.render(); say('Picked part cleared.'); return true }
    if(sel){ select(null); say('Nothing selected.'); return true }
    return false
  }

  // ---------------- the context modules share ----------------
  const ctx={
    api,
    get app(){ return app },
    get project(){ return project },
    get sel(){ return sel },
    get playhead(){ return playhead },
    get snapping(){ return snapping },
    get prefs(){ return prefs },
    get library(){ return library },
    added:()=>added,
    savePrefs,
    say,
    isOpen:()=>opened,
    nameOf,sourceOf,recOfSource,isMissing,usedRanges,
    rangeOf:r=>ranges.get(r.handle) ?? null,
    setRange(r,v){ if(v) ranges.set(r.handle,v); else ranges.delete(r.handle); browser.paintRec(r); viewer.render() },
    analyse,ensurePoster,ensureSkim,wantPeaks,frame,mediaOf,
    select,setPlayhead,
    onPlayTime(t){ playhead=t; timeline.paintPlayhead(); timeline.follow(); viewer.paintTc() },
    fpsAt,
    movieSegments,movieLane,movieKey,
    viewChanged(){ render() },
    overlay:(url,what,kind)=>viewer.showOverlay(url,what,kind),
    clearOverlay:kind=>{ if(!kind || viewer.overlay?.kind===kind) viewer.clearOverlay() },
    skimMovie,trimFrame,
    watch,addFromBrowser,startInsertDrag,addRecording,reveal,findFile,
    openMenu:(items,label,at,opts)=>layers.openMenu(items,label,at,opts),
    menus,act,
    openSpeed,openVolume,
    popKey:()=>layers.popKey(),
    closePop:()=>layers.closePop(),
    speedFor:()=>speedFor,
    run,
    begin(label){ gestureBefore=structuredClone({clips:project.clips,audio:project.audio,sel}); commands.begin(label) },
    live(op){ return commands.live(op) },
    commit(){ gestureBefore=null; return commands.commit() },
    cancel(){ gestureBefore=null; commands.cancel() },
    snapshotBefore:()=>gestureBefore,
    stopPlayback:()=>viewer.stop(),
    toggleSnapping,setTimelineHeight,
  }

  // ---------------- open / close ----------------
  async function open(handoff){
    if(!built) build()
    const first=!opened
    if(first){
      opened=true
      if(mode==='window') document.body.classList.add('oa')
      startLibrary()
      stateCb(stateNow())
    }
    const h=handoff && typeof handoff==='object' ? handoff : null
    try {
      if(h && (typeof h.handleId==='string' || typeof h.ref==='string' || typeof h.read==='function')) await takeHandoff(h)
      else if(!project) await reopenLast()
    } catch(err) { say(`Couldn’t open that: ${err?.message||err}`); if(!project) newMovie() }
    render()
    if(first) requestAnimationFrame(()=>focus())
  }
  async function takeHandoff(h){
    const name=clean(h.name,255) || 'Channel clip'
    let rec
    if(typeof h.handleId==='string'){
      const st=await api.media('stat',h.handleId)
      if(st?.error) throw new Error(st.error)
      rec=recFor({handle:h.handleId,name:st.name||name,size:st.size})
    } else {
      const size=Number.isFinite(h.size) ? h.size : Number(h.getSize?.())
      if(!(size>0)) throw new Error('Open the file again.')
      const read=typeof h.read==='function' ? h.read
        : (start,end)=>Promise.resolve(api.mediaLibrary?.('read',{ref:h.ref,start,end})).then(r=>r?.bytes instanceof Uint8Array ? r.bytes : Promise.reject(new Error(r?.error||'File request failed.')))
      rec=recFor({handle:registerLocalReader(read),name,size})
    }
    // The same file in the clips folder (a Clip That save): use its tile.
    await libReady
    const twin=library.files.find(x=>fileKey(x)===fileKey(rec))
    const use=twin || rec
    await analyse(use)
    if(use.status!=='ready') throw new Error(use.error || 'Can’t read this file.')
    // A new movie with that clip already on the timeline (the open one is
    // kept: it is autosaved). An empty open movie is reused.
    if(!project || project.clips.length || project.audio.length){ await flush(); setProject(M.newProject(use.label.slice(0,120) || DEFAULT_TITLE)); savePrefs({last:project.id}) }
    else { project.title=use.label.slice(0,120) || DEFAULT_TITLE; titleAuto=false }
    if(!twin && !rec.added){ rec.added=true; added.push(rec) }
    ensurePoster(use)
    await addFromBrowser(use,'end',null)
    browser.render()
    browser.choose(use,{quiet:true})
    setPlayhead(0,{show:true,movie:true})
    stateCb(stateNow())
  }
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  async function close(){
    if(!opened) return true
    if(save.running){
      const stop=await layers.confirm({title:`Stop saving ${save.title}?`,text:'The video isn’t finished. Stopping leaves nothing behind.',ok:'Stop',cancel:'Keep saving'})
      if(!stop) return false
      save.stop()
      for(let i=0;i<100 && save.running;i++) await sleep(50)
    }
    timeline.cancelGesture(); drag?.cancel(); layers.closeAll()
    viewer.stop(); viewer.unload()
    app.querySelector('.ei-toast')?.remove()
    await flush()
    await savePromise
    opened=false
    clearTimeout(relistTimer)
    void api.media('library.unwatch')
    // Release what this editor opened (the clips folder's own handles end with its list).
    for(const r of files.values()){ engine.close(r.handle).catch(()=>{}); if(r.own && !r.lib) void api.media('release',r.handle) }
    await medias.closeAll()
    engine.stop()
    files.clear(); ranges.clear(); frames.clear(); fq.length=0; added=[]
    library={loaded:false,files:[],folderName:library.folderName,folderPath:library.folderPath,error:''}
    project=null; sel=null; commands.clear(); clipboard=null
    stateCb(stateNow())
    if(mode==='window') void api.editor?.('close')
    return true
  }
  function focus(){
    if(!built) return
    if(browser.selected || library.files.length) browser.focus()
    else timeline.focusTrack()
  }
  // The app's shortcuts sheet (?): one row that says where the editor's keys are.
  function shortcuts(list){
    if(!list || list.querySelector('[data-ed]')) return
    const li=document.createElement('li'); li.tabIndex=-1; li.dataset.ed='1'
    li.append(el('span','ssCombo',el('kbd','','?')),el('span','ssWhat','Clip editor keys: Space play, E add, Ctrl+B split, Ctrl+R speed, Alt+F freeze, Del delete, Ctrl+Z undo, Ctrl+E save video'),el('small','ssWhere','Clip editor'))
    list.append(li)
  }
  if(mode==='window') addEventListener('pagehide',()=>{ void flush() })
  return {
    open:h=>open(h),
    close,
    isOpen:()=>opened,
    isSaving:()=>!!save?.running,
    handleEscape,
    shortcuts,
    focus,
    refreshLive:()=>{ if(built) paintLive() },
    notice:text=>{ if(built) say(text) },
  }
}
