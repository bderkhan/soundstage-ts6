// Soundstage clip editor, Editor B "Rundown" (media-studio-contract-026 §5–§6).
// One monitor shows the Source recording or the Program (Q toggles); a
// Rundown lists the cut sections in program order; the Program strip shows
// the whole result to scale. Quick trim (E2): opening one recording makes
// section 1 the whole recording, selected, so I and O move its start and end.
// Enter adds the marked part as a new section. Edits are commands on an
// unlimited undo stack; the project (Project v2, no music in v1) saves itself
// through stage.media('project.save') after every change.
// Nothing here writes markup as HTML: every node is built with the DOM.
import {icon,retarget} from './icons.js'
import * as M from './model.js'
import * as R from './retime.js'
import * as T from './timeline-ops.js'
import {createEngine,registerLocalReader} from './media.js'
import {createMediaSet,createPlayer} from './preview.js'
import {createSaveSheet,mb} from './save.js'

const CONTROL=/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu
const clean=(text,max)=>String(text??'').replace(CONTROL,'').trim().slice(0,max)
const baseName=name=>clean(String(name||'Recording').replace(/\.[A-Za-z0-9]{1,5}$/,''),80) || 'Recording'
function el(tag,cls,...kids){
  const n=document.createElement(tag)
  if(cls) n.className=cls
  for(const k of kids) if(k!==null && k!==undefined && k!==false && k!=='') n.append(k)
  return n
}
function button(cls,label,...kids){
  const b=el('button',cls,...kids); b.type='button'
  if(label){ b.setAttribute('aria-label',label); b.title=label }
  return b
}
const kbd=(...keys)=>keys.map(k=>typeof k==='string' ? el('span','oa-kbd',k) : el('span','oa-kbd',k))
const editable=n=>!!n?.closest?.('input,textarea,select,[contenteditable=""],[contenteditable=true]')
const plural=(n,one,many=one+'s')=>`${n} ${n===1?one:many}`

// The keys of contract §5.2 (the editor's own sheet, ? inside the editor).
const KEYS=[
  ['Play or pause',['Space']],
  ['Add marked part to rundown',['Enter']],
  ['Reverse, stop, forward (press again to go faster)',['J','K','L']],
  ['Move selected section',['Alt','arrow-up','arrow-down']],
  ['One frame back, forward (Shift: one second)',[',','.']],
  ['Remove selected section',['Del']],
  ['Rename selected section (or double-click its name)',['F2']],
  ['Mark In, Out (trims the selected section)',['I','O']],
  ['Undo, redo',['Ctrl','Z','Ctrl','Shift','Z']],
  ['Split the selected section at the playhead',['S']],
  ['Duplicate the selected section',['Ctrl','D']],
  ['Drop a mark',['M']],
  ['Monitor: Source or Program',['Q']],
  ['Start, end',['Home','End']],
  ['Save',['Ctrl','S']],
]
const keyNode=k=>k==='arrow-up'||k==='arrow-down' ? el('span','oa-kbd',icon(k)) : el('span','oa-kbd',k)

// standalone: the editor fills its own window (editor-window.mjs); Back
// closes that window instead of returning to the app.
export function createEditor({api,where=()=>null,share=null,openers=[],standalone=false}){
  const root=document.getElementById('editor')
  if(!root) return {open(){},close(){},get isOpen(){ return false }}
  const engine=createEngine(api), medias=createMediaSet(api)
  const history=M.createHistory()
  let project=null, built=false, isOpen=false, opener=null
  let sel=null, mode='source', progTime=0, shuttle=null, loadedKey='', saveTimer=0, savePromise=null, lastSaved=''
  let menu=null, keysheet=null, drag=null, trimHintGone=false
  const info=new Map()     // source id -> {size, status, progress, error, peaks, media, thumbs, srcTime}
  const ui={}

  // ---------------- DOM (built once, filled by render*) ----------------
  function build(){
    built=true
    root.classList.add('ed-app')
    root.setAttribute('aria-label','Clip editor')
    // On-air strip
    ui.back=button('oa-btn oa-btn--quiet','',icon('arrow-left'),el('span','')); ui.back.id='edBack'
    ui.title=el('b',''); ui.title.id='edTitle'; ui.title.tabIndex=0; ui.title.setAttribute('role','button')
    ui.count=el('small','')
    ui.rack=el('div','oa-rack'); ui.rack.id='edRack'; ui.rack.setAttribute('role','toolbar')
    ui.undo=button('oa-icbtn','Undo (Ctrl+Z)',icon('undo-2')); ui.undo.id='edUndo'
    ui.redo=button('oa-icbtn','Redo (Ctrl+Shift+Z)',icon('redo-2')); ui.redo.id='edRedo'
    ui.keys=button('oa-icbtn ed-help','Keyboard shortcuts (?)',icon('keyboard')); ui.keys.id='edKeys'
    ui.save=button('oa-btn oa-btn--primary','',icon('download'),'Save'); ui.save.id='edSave'
    ui.titleBox=el('div','ed-title',ui.title,ui.count)
    const strip=ui.strip=el('header','ed-strip',ui.back,el('span','vline'),ui.titleBox,ui.rack,el('span','vline'),ui.undo,ui.redo,ui.keys,ui.save)
    // Source panel
    ui.tabs=el('div','ed-tabs'); ui.tabs.id='edSources'; ui.tabs.setAttribute('role','tablist'); ui.tabs.setAttribute('aria-label','Recordings')
    // Recordings that don't fit the tab row: '+N', before Add recording (Q3).
    ui.more=button('oa-btn oa-btn--quiet oa-btn--sm ed-more',''); ui.more.id='edMoreSources'; ui.more.setAttribute('aria-haspopup','menu'); ui.more.hidden=true
    ui.add=button('oa-btn oa-btn--quiet oa-btn--sm','Add recording',icon('plus'),el('span','ed-addt','Add recording')); ui.add.id='edAddSource'; ui.add.setAttribute('aria-haspopup','menu')
    ui.mode=el('span','oa-seg ed-mode'); ui.mode.id='edMode'; ui.mode.setAttribute('role','radiogroup'); ui.mode.setAttribute('aria-label','Monitor shows (Q)')
    for(const [v,t] of [['source','Source'],['program','Program']]){ const r=el('span','',t); r.setAttribute('role','radio'); r.dataset.v=v; ui.mode.append(r) }
    ui.canvas=el('canvas',''); ui.canvas.id='edMonitor'; ui.canvas.width=1280; ui.canvas.height=720
    ui.bug=el('span','oa-bug is-meta'); ui.bug.id='edBug'
    ui.tc=el('span','oa-lt__name'); ui.tc.id='edTc'
    ui.tcOf=el('span','oa-lt__sub')
    ui.monMsg=el('div','ed-monmsg'); ui.monMsg.hidden=true
    ui.mon=el('div','ed-mon',ui.canvas,el('div','tl',ui.bug),el('div','oa-lt',ui.tc,ui.tcOf),ui.monMsg)
    ui.empty=el('div','ed-start'); ui.empty.hidden=true
    ui.monbox=el('div','ed-monbox oa-wallzone',ui.mon)
    ui.used=el('div','ed-ov__used'); ui.used.setAttribute('aria-hidden','true')
    ui.marks=el('div','ed-ov__marks'); ui.marks.setAttribute('aria-hidden','true')
    ui.wave=el('div','ed-wave'); ui.wave.setAttribute('aria-hidden','true')
    ui.ruler=el('div','ed-ruler'); ui.ruler.setAttribute('aria-hidden','true')
    ui.ov=el('div','ed-ov',ui.used,ui.marks,ui.wave,el('span','ed-ov__range'),el('span','ed-ov__ph'),ui.ruler)
    ui.ov.id='edOverview'; ui.ov.tabIndex=0; ui.ov.setAttribute('role','slider')
    ui.stepBack=button('oa-icbtn ed-step','Back one frame (,)',icon('chevron-left')); ui.stepBack.id='edFrameBack'
    ui.play=button('oa-icbtn','Play source (Space)',icon('play')); ui.play.id='edPlay'
    ui.stepFwd=button('oa-icbtn ed-step','Forward one frame (.)',icon('chevron-right')); ui.stepFwd.id='edFrameFwd'
    const field=(id,key)=>{
      const input=el('input',''); input.id=id+'Value'; input.type='text'; input.spellcheck=false; input.autocomplete='off'; input.inputMode='decimal'
      const name=el('span','ed-tcn')
      const label=el('label','ed-tcf',name,input,el('span','oa-kbd',key)); label.id=id
      return {label,input,name}
    }
    ui.in=field('edIn','I'); ui.out=field('edOut','O')
    ui.len=el('span','ed-len')
    ui.addRow=button('oa-btn oa-btn--primary','',icon('plus'),el('span',''),el('span','oa-kbd','Enter')); ui.addRow.id='edAdd'
    ui.ctl=el('div','ed-ctl',ui.stepBack,ui.play,ui.stepFwd,ui.in.label,ui.out.label,ui.len,ui.addRow)
    ui.srctop=el('div','ed-srctop',ui.tabs,ui.more,ui.add,ui.mode)
    const src=el('section','ed-src',ui.srctop,ui.monbox,ui.empty,ui.ov,ui.ctl)
    src.setAttribute('aria-label','Source')
    // Rundown
    ui.rdCount=el('span','')
    ui.runtime=el('b','ed-runtime'); ui.runtime.id='edRuntime'
    ui.list=el('ol','ed-list'); ui.list.id='edRundown'; ui.list.setAttribute('role','listbox'); ui.list.tabIndex=0
    const move=el('span','',...kbd('Alt'),keyNode('arrow-up'),keyNode('arrow-down'),'Move')
    const rdKeys=el('div','ed-rdkeys',move,el('span','',...kbd('Del'),'Remove'),el('span','',...kbd('Ctrl','Z'),'Undo'),el('span','',...kbd('?'),'All keys'))
    const rd=el('aside','ed-rd',el('div','ed-rdh',el('div','',el('h2','','Rundown'),ui.rdCount),el('div','rt',el('span','','Runtime'),ui.runtime)),ui.list,rdKeys)
    rd.setAttribute('aria-label','Rundown')
    // Program strip
    ui.pplay=button('ed-pplay','Play program (Space)',icon('play')); ui.pplay.id='edPPlay'
    ui.ptc=el('b','')
    ui.film=el('div','ed-film'); ui.film.id='edFilm'; ui.film.setAttribute('aria-hidden','true')
    const prog=el('footer','ed-prog',ui.pplay,el('div','ed-ptc',el('small','','Program'),ui.ptc),ui.film)
    prog.setAttribute('aria-label','Program')
    ui.live=el('div','visually-hidden'); ui.live.id='edLive'; ui.live.setAttribute('aria-live','polite')
    root.replaceChildren(strip,src,rd,prog,ui.live)
    ui.player=createPlayer({canvas:ui.canvas,
      onTime:t=>{ if(mode==='program') progTime=t; else { const s=active(); if(s) inf(s).srcTime=t } paintTime() },
      onSegment:i=>{ if(mode==='program') paintBug(i) },
      onEnd:()=>{ paintPlay(); if(mode==='program') progTime=ui.player.total; paintTime() },
      onError:err=>{ say(`Playback stopped: ${err?.message||err}`); paintPlay() }})
    wire()
    new ResizeObserver(()=>{ paintWave(); paintRuler() }).observe(ui.ov)
    new ResizeObserver(()=>fitRack()).observe(ui.strip)
    new ResizeObserver(()=>fitTabs()).observe(ui.srctop)
  }

  // ---------------- small helpers ----------------
  const say=text=>{ ui.live.textContent=''; requestAnimationFrame(()=>{ ui.live.textContent=text }) }
  const inf=s=>{ let i=info.get(s.id); if(!i){ i={size:0,status:'reading',progress:0,error:null,peaks:null,media:null,thumbs:new Map(),srcTime:0}; info.set(s.id,i) } return i }
  const active=()=>project?.sources.find(s=>s.id===project.activeSource) || project?.sources[0] || null
  const srcOf=r=>project.sources.find(s=>s.id===r.src)
  const rowIndex=id=>project.clips.findIndex(r=>r.id===id)
  const selected=()=>project?.clips.find(r=>r.id===sel) || null
  const rowName=r=>r.title || srcOf(r)?.label || 'Section'
  const fpsOf=s=>s?.video?.fps || 30
  const trimMode=()=>{ const r=selected(), s=active(); return !!(r && s && r.src===s.id) }

  // ---------------- open / close ----------------
  function show(){
    if(!built) build()
    if(!isOpen){
      opener=document.activeElement
      isOpen=true
      root.hidden=false
      document.body.classList.add('ed-open')
      for(const n of [document.querySelector('main'),document.getElementById('welcome')]) if(n) n.inert=true
      ui.empty.replaceChildren()
    }
    renderAll()
    if(!root.contains(document.activeElement)) (project?.sources.length ? ui.list : (ui.empty.querySelector('button')||ui.back)).focus()
  }
  async function close(){
    if(!isOpen) return
    if(save.running){ say('Saving is still running. Cancel it first.'); return }
    stopAll()
    closeMenu(); closeKeys(); save.close()
    root.querySelector('.ed-toast')?.remove()
    await flushProject()
    // The edit is saved; leaving releases the files and decoders. Recent
    // edits on the start card opens it again.
    const handles=project ? project.sources.map(s=>s.handle).filter(Boolean) : []
    await resetMedia()
    for(const h of handles) void api.media('release',h)
    project=null; sel=null; history.clear(); loadedKey=''; lastSaved=''
    ui.player.load([])
    isOpen=false
    if(standalone){ void api.editor('close'); return }
    root.hidden=true
    document.body.classList.remove('ed-open')
    for(const n of [document.querySelector('main'),document.getElementById('welcome')]) if(n) n.inert=false
    if(opener?.isConnected && !opener.closest('#editor')) opener.focus()
    else (document.getElementById('welcome')?.hidden ? document.querySelector('main') : document.getElementById('address'))?.focus?.()
  }
  // window.soundstageEditor.open({handleId, name, kind}) from Clip That and
  // Media A, or with no argument from the app's Clip editor buttons.
  async function open(arg){
    show()
    if(arg && typeof arg==='object' && typeof arg.handleId==='string'){
      const st=await api.media('stat',arg.handleId)
      if(st?.error) return say(`Couldn’t open ${clean(arg.name,80)||'that recording'}: ${st.error}`)
      await addSources([{handle:arg.handleId,name:arg.name||st.name,size:st.size,kind:arg.kind==='clip'||st.kind==='clip'?'clip':'file'}])
    }else if(arg && typeof arg==='object' && typeof arg.read==='function' && Number.isFinite(arg.size ?? arg.getSize?.())){
      const size=arg.size ?? arg.getSize()
      const handle=registerLocalReader(arg.read)
      await addSources([{handle,name:arg.name||'Channel clip',size,kind:'clip'}])
    }
  }

  // ---------------- project ----------------
  function newProjectFrom(first){
    project=M.newProject(baseName(first?.name) || 'Untitled edit')
    history.clear(); sel=null; mode='source'; progTime=0; trimHintGone=false
    lastSaved=''
  }
  function changed(){
    if(!project) return
    project.updatedAt=Date.now()
    clearTimeout(saveTimer)
    saveTimer=setTimeout(()=>void flushProject(),1200)
  }
  async function flushProject(){
    clearTimeout(saveTimer); saveTimer=0
    if(!project || !project.sources.some(s=>inf(s).status!=='error')) return
    if(project.sources.some(s=>String(s.handle).startsWith('mem:'))) return
    const stored=M.toStored({...project,sources:project.sources.filter(s=>inf(s).status!=='error')})
    const text=JSON.stringify(stored)
    if(text===lastSaved) return
    await savePromise
    savePromise=api.media('project.save',stored).then(r=>{ if(r?.error) say(`Couldn’t keep this edit: ${r.error}`); else lastSaved=text })
    return savePromise
  }
  async function loadProject(id){
    await flushProject()
    const r=await api.media('project.load',id)
    if(r?.error) return say(`Couldn’t open that edit: ${r.error}`)
    stopAll()
    await resetMedia()
    project=r.project
    for(const k of ['sources','clips','audio']) if(!Array.isArray(project[k])) project[k]=[]
    history.clear(); mode='source'; progTime=0; trimHintGone=project.clips.length>1
    sel=project.clips[0]?.id ?? null
    lastSaved=JSON.stringify(M.toStored(project))
    for(const s of project.sources){
      const i=inf(s)
      if(!s.handle){ i.status='missing'; continue }
      const st=await api.media('stat',s.handle)
      i.size=st?.size||0
      void analyse(s)
    }
    if(r.missing?.length) say(`${plural(r.missing.length,'recording')} of this edit ${r.missing.length===1?'is':'are'} missing or changed. Open ${r.missing.length===1?'it':'them'} again to edit.`)
    else say(`Opened ${project.title}.`)
    renderAll(); showFrame()
  }
  async function resetMedia(){
    for(const h of [...info.values()].map(i=>i.handle).filter(Boolean)) void engine.close(h)
    await medias.closeAll()
    info.clear()
  }

  // ---------------- sources ----------------
  async function addSources(files){
    if(!files.length) return
    if(!project) newProjectFrom(files[0])
    let firstNew=null
    for(const f of files){
      const s={id:M.newId(10),handle:f.handle,label:baseName(f.name),kind:f.kind==='clip'?'clip':'file',duration:0.001,video:null,audio:null,marks:[],pending:{in:null,out:null}}
      const i=inf(s); i.size=f.size; i.handle=f.handle
      project.sources.push(s)
      firstNew??=s
    }
    project.activeSource=firstNew.id
    mode='source'
    renderAll()
    for(const s of project.sources.slice(-files.length)) await analyse(s)
    renderAll(); showFrame()
  }
  async function analyse(s){
    const i=inf(s)
    i.status='reading'; i.progress=0; i.handle=s.handle
    renderMonitor()
    try {
      const meta=await engine.info(s.handle,i.size)
      s.duration=Math.max(0.001,Math.min(meta.duration,4*3600))
      s.video=meta.video ? {codec:meta.video.string||meta.video.codec,w:meta.video.w,h:meta.video.h,fps:meta.video.fps} : null
      s.audio=meta.audio ? {codec:meta.audio.codec,rate:Math.max(8000,meta.audio.rate|0),ch:Math.max(1,meta.audio.ch|0)} : null
      i.videoOk=!!meta.video?.decodable; i.wasm=!!meta.video?.wasm; i.hevc=meta.video?.codec==='hevc'
      i.media=medias.get(s.handle,i.size)
      i.peaks=await engine.peaks(s.handle,i.size,1200,p=>{ i.progress=p.total ? p.done/p.total : 0; if(active()===s) renderMonitor() })
      await i.media
      i.status='ready'
      // Quick trim: the first recording becomes section 1, whole and selected.
      if(project.clips.length===0 && project.sources.length===1){
        const row=M.newClip({src:s.id,in:0,out:s.duration})
        project.clips.push(row); sel=row.id
      }
      changed()
    } catch(err) {
      i.status='error'; i.error=String(err?.message||err)
      say(`Couldn’t open ${s.label}: ${i.error}`)
    }
    if(isOpen) renderAll()
    if(active()===s) showFrame()
  }
  function pickActive(id){
    if(!project.sources.some(s=>s.id===id)) return
    stopAll()
    project.activeSource=id
    // Already showing Source: setMode is a no-op, so render the new tab here.
    if(mode==='source'){ renderAll(); showFrame() } else setMode('source')
    changed()
  }

  // ---------------- commands (undoable) ----------------
  function command(label,fn,{speak}={}){
    const before={clips:M.clone(project.clips),audio:M.clone(project.audio??[]),sel}
    if(fn()===false) return false
    history.push({label,before,after:{clips:M.clone(project.clips),audio:M.clone(project.audio??[]),sel}})
    if(project.clips.length>1) trimHintGone=true
    changed(); renderAll()
    if(speak) say(typeof speak==='function' ? speak() : speak)
    if(mode==='program') showFrame()
    return true
  }
  function restore(state){ project.clips=M.clone(state.clips); project.audio=M.clone(state.audio??[]); sel=state.sel; changed(); renderAll(); showFrame() }
  function undo(){ const e=history.undo(); if(!e) return say('Nothing to undo.'); restore(e.before); say(`Undid ${e.label}.`) }
  function redo(){ const e=history.redo(); if(!e) return say('Nothing to redo.'); restore(e.after); say(`Redid ${e.label}.`) }
  const runtimeText=()=>`Runtime ${M.mss(M.runtime(project.clips))}.`

  function addMarked(){
    const s=active()
    if(!s || inf(s).status!=='ready') return say('Open a recording first.')
    const f=M.frame(fpsOf(s))
    const a=s.pending.in ?? 0, b=s.pending.out ?? s.duration
    if(b-a<M.MIN_FRAMES*f-1e-6) return say('Out must be at least two frames after In.')
    const row=M.newClip({src:s.id,in:a,out:b})
    const at=sel ? rowIndex(sel)+1 : project.clips.length
    command('add',()=>{ project.clips.splice(at,0,row); sel=row.id },{speak:()=>`Added ${rowName(row)}, ${M.spoken(M.length(row))}. ${runtimeText()}`})
    ensureThumb(row)
  }
  function removeRow(id=sel){
    const i=rowIndex(id)
    if(i<0) return
    const row=project.clips[i]
    command('remove',()=>{ project.clips.splice(i,1); sel=project.clips[Math.min(i,project.clips.length-1)]?.id ?? null },{speak:()=>`Removed ${rowName(row)}. Undo with Control Z.`})
  }
  function moveRow(id,to){
    const from=rowIndex(id)
    if(from<0) return
    to=Math.max(0,Math.min(to,project.clips.length-1))
    if(to===from) return
    const row=project.clips[from]
    command('move',()=>{ project.clips.splice(from,1); project.clips.splice(to,0,row); sel=row.id },{speak:()=>`${rowName(row)} moved to ${to+1} of ${project.clips.length}.`})
  }
  function retrim(id,a,b){
    const row=project.clips.find(r=>r.id===id), s=row && srcOf(row)
    if(!row) return
    const f=M.frame(fpsOf(s))
    a=M.snap(a,fpsOf(s),s.duration); b=M.snap(b,fpsOf(s),s.duration)
    if(b-a<M.MIN_FRAMES*f-1e-6){ say('The end must be at least two frames after the start.'); return false }
    if(a===row.in && b===row.out) return false
    return command('trim',()=>{ row.in=a; row.out=b },{speak:()=>`${rowName(row)} now ${M.mss(a)} to ${M.mss(b)}, ${M.spoken(b-a)}. ${runtimeText()}`})
  }
  function splitRow(){
    const row=selected()
    if(!row) return say('Select a section to split.')
    const s=srcOf(row), f=M.frame(fpsOf(s))
    let at=null
    const rows=project.clips, starts=M.starts(rows), i=rowIndex(row.id)
    // The cut is a point on the timeline (local to the clip): retime-aware,
    // so a slowed, reversed or frozen clip splits where the playhead shows.
    if(mode==='program' && progTime>starts[i] && progTime<starts[i]+M.length(row)) at=progTime-starts[i]
    else if(mode==='source' && active()?.id===row.src){ const t=M.snap(inf(s).srcTime,fpsOf(s),s.duration); if(t>row.in && t<row.out) at=R.localAt(row,t) }
    if(at===null) return say('Put the playhead inside the selected section to split it.')
    const halves=R.splitAt(row,at,()=>M.newId(10))
    if(!halves || M.length(halves[0])<M.MIN_FRAMES*f-1e-6 || M.length(halves[1])<M.MIN_FRAMES*f-1e-6) return say('Too close to the edge of the section to split.')
    const [first,second]=halves, cut=R.sourceAt(row,at).t
    command('split',()=>{ rows.splice(i,1,first,second); project.audio=T.splitClip({clips:[row],audio:project.audio??[]},row.id,at,()=>second.id).audio; sel=second.id },{speak:()=>`Split ${rowName(row)} at ${M.mss(cut)}. ${plural(rows.length,'section')}.`})
    ensureThumb(second)
  }
  function duplicateRow(){
    const row=selected()
    if(!row) return say('Select a section to duplicate.')
    const copy={...row,id:M.newId(10)}
    command('duplicate',()=>{ project.clips.splice(rowIndex(row.id)+1,0,copy); sel=copy.id },{speak:()=>`Duplicated ${rowName(row)}. ${runtimeText()}`})
  }
  function toggleMute(id=sel){
    const row=project.clips.find(r=>r.id===id)
    if(!row) return
    command(row.mute?'unmute':'mute',()=>{ row.mute=!row.mute },{speak:()=>`${rowName(row)} ${row.mute?'muted':'unmuted'}.`})
  }
  function renameRow(id){
    const row=project.clips.find(r=>r.id===id), li=document.getElementById('edRow-'+id)
    if(!row || !li) return
    const b=li.querySelector('.ed-rname b'), input=el('input','ed-rename'); input.value=rowName(row); input.maxLength=120; input.setAttribute('aria-label','Section name')
    b.replaceWith(input); input.focus(); input.select()
    let done=false
    const finish=ok=>{ if(done) return; done=true; const v=clean(input.value,120); if(ok && v!==rowName(row)) command('rename',()=>{ row.title=v===srcOf(row)?.label?'':v }); else renderRundown(); ui.list.focus() }
    input.onkeydown=e=>{ e.stopPropagation(); if(e.key==='Enter'){ e.preventDefault(); finish(true) } else if(e.key==='Escape'){ e.preventDefault(); finish(false) } }
    input.onblur=()=>finish(true)
  }
  function renameProject(){
    const input=el('input','ed-rename'); input.value=project.title; input.maxLength=120; input.setAttribute('aria-label','Edit name')
    ui.title.replaceWith(input); input.focus(); input.select()
    let done=false
    const finish=ok=>{
      if(done) return; done=true
      const v=clean(input.value,120)
      input.replaceWith(ui.title)
      if(ok && v && v!==project.title){ project.title=v; changed(); say(`Renamed to ${v}.`) }
      renderStrip(); ui.title.focus()
    }
    input.onkeydown=e=>{ e.stopPropagation(); if(e.key==='Enter'){ e.preventDefault(); finish(true) } else if(e.key==='Escape'){ e.preventDefault(); finish(false) } }
    input.onblur=()=>finish(true)
  }

  // ---------------- marks, playhead, transport ----------------
  const srcTimeOf=s=>inf(s).srcTime||0
  function setSrcTime(t,{show=true}={}){
    const s=active(); if(!s) return
    inf(s).srcTime=Math.min(Math.max(t,0),s.duration)
    if(mode!=='source') setMode('source',{silent:true})
    paintTime(); if(show) showFrame()
  }
  function setProgTime(t,{show=true}={}){
    progTime=Math.min(Math.max(t,0),M.runtime(project.clips))
    if(mode!=='program') setMode('program',{silent:true})
    paintTime(); if(show) showFrame()
  }
  function mark(which){
    const s=active()
    if(!s || inf(s).status!=='ready') return
    // The playhead, as a time in the recording on the monitor.
    let t=srcTimeOf(s), row=selected()
    if(mode==='program' && row){
      const i=rowIndex(row.id), start=M.starts(project.clips)[i]
      if(progTime>=start-1e-6 && progTime<=start+M.length(row)+1e-6 && row.src===s.id) t=R.sourceAt(row,progTime-start).t
      else if(row.src!==s.id) row=null
    } else if(row && row.src!==s.id) row=null
    t=M.snap(t,fpsOf(s),s.duration)
    if(row){
      // Quick trim: I and O move the selected section's start and end.
      const ok=which==='in' ? retrim(row.id,t,row.out) : retrim(row.id,row.in,t)
      if(ok!==false){ s.pending[which]=t; changed() }
      return
    }
    const other=which==='in' ? s.pending.out : s.pending.in
    if(other!==null && (which==='in' ? t>=other : t<=other)) s.pending[which==='in'?'out':'in']=null
    s.pending[which]=t
    changed(); renderSource()
    say(`${which==='in'?'In':'Out'} ${M.tc(t)}.`)
  }
  function dropMark(){
    const s=active(); if(!s || inf(s).status!=='ready') return
    if(s.marks.length>=2048) return
    s.marks.push({t:M.snap(srcTimeOf(s),fpsOf(s),s.duration),kind:'mark'})
    changed(); paintOverview(); say(`Mark at ${M.tc(srcTimeOf(s))}.`)
  }
  function step(frames){
    stopAll()
    if(mode==='program'){ const s=selected() ? srcOf(selected()) : active(); setProgTime(progTime+frames*M.frame(fpsOf(s))) }
    else { const s=active(); if(s) setSrcTime(srcTimeOf(s)+frames*M.frame(fpsOf(s))) }
  }
  function jump(end){
    stopAll()
    if(mode==='program') setProgTime(end ? M.runtime(project.clips) : 0)
    else { const s=active(); if(s) setSrcTime(end ? s.duration : 0) }
  }
  async function segmentsFor(m){
    if(m==='source'){
      const s=active(); if(!s || inf(s).status!=='ready') return null
      return [{media:await inf(s).media,in:0,out:s.duration,start:0,fps:fpsOf(s)}]
    }
    const starts=M.starts(project.clips), out=[]
    for(const [k,r] of project.clips.entries()){
      const s=srcOf(r), i=s && inf(s)
      if(!i || i.status!=='ready') return null
      out.push({...r,media:await i.media,start:starts[k],fps:fpsOf(s)})
    }
    return out.length ? out : null
  }
  // Detached sound (Project v3 connected lane) at its timeline position.
  async function laneFor(){
    const out=[]
    for(const {item,start} of T.resolveAudio(project)){
      const s=project.sources.find(x=>x.id===item.src), i=s && inf(s)
      if(i?.status==='ready') out.push({...item,media:await i.media,start})
    }
    return out
  }
  async function load(){
    const key=JSON.stringify([mode,mode==='source' ? project?.activeSource : [project?.clips,project?.audio]])
    if(key===loadedKey) return true
    const segs=await segmentsFor(mode)
    if(!segs) { loadedKey=''; ui.player.load([]); ui.player.blank(); return false }
    ui.player.load(segs,{lane:mode==='program' ? await laneFor() : []}); loadedKey=key
    return true
  }
  async function showFrame(){
    if(!built || !project) return
    if(!(await load())) return
    ui.player.show(mode==='program' ? progTime : srcTimeOf(active()))
  }
  async function togglePlay(which=mode){
    if(shuttle) return stopAll()
    if(which!==mode) setMode(which,{silent:true})
    if(ui.player.playing){ ui.player.pause(); paintPlay(); return }
    if(!(await load())) return say(mode==='program' ? 'Nothing in the rundown yet.' : 'Open a recording first.')
    let at=mode==='program' ? progTime : srcTimeOf(active())
    if(at>=ui.player.total-0.01) at=0
    await ui.player.play(at)
    paintPlay()
  }
  // J / K / L: reverse, stop, forward; again for 2x, 4x (no sound away from 1x).
  async function shuttleBy(dir){
    if(dir===0) return stopAll()
    const now=shuttle ? shuttle.rate : ui.player.playing ? 1 : 0
    const rate=dir>0 ? (now>0 ? Math.min(now*2,4) : 1) : (now<0 ? Math.max(now*2,-4) : -1)
    stopAll()
    if(rate===1) return togglePlay()
    if(!(await load())) return
    const speed=Math.abs(rate)
    shuttle={rate,timer:setInterval(()=>{
      const t=(mode==='program'?progTime:srcTimeOf(active()))+rate*0.1, end=ui.player.total
      if(t<=0 || t>=end){ stopAll(); return }
      if(mode==='program') setProgTime(t); else setSrcTime(t)
    },100)}
    say(`${dir<0?'Reverse':'Forward'} ${speed}x.`)
    paintPlay()
  }
  function stopAll(){
    if(shuttle){ clearInterval(shuttle.timer); shuttle=null }
    if(ui.player?.playing){ ui.player.pause() }
    if(built) paintPlay()
  }
  function setMode(m,{silent=false}={}){
    if(m===mode) return
    if(ui.player?.playing || shuttle) stopAll()
    mode=m
    renderSource(); renderProgram(); paintTime()
    if(!silent) showFrame()
  }

  // ---------------- rendering ----------------
  function renderAll(){
    if(!built) return
    renderStrip(); renderSource(); renderRundown(); renderProgram()
  }
  function renderStrip(){
    const w=where()
    // In its own window Back closes the editor (the call is in the main window).
    const back=standalone ? 'Close' : w?.channel || 'Back'
    ui.back.lastChild.textContent=back
    ui.back.setAttribute('aria-label',!standalone && w?.channel ? `Back to ${w.channel}` : 'Close the editor')
    ui.back.title=ui.back.getAttribute('aria-label')
    ui.title.textContent=project?.title || 'Clip editor'
    ui.title.setAttribute('aria-label',project ? `${project.title}. Rename` : 'Clip editor')
    ui.title.title=project ? 'Rename' : ''
    const n=project?.sources.length || 0
    ui.count.textContent=n ? plural(n,'recording') : ''
    mirrorRack()
    ui.undo.disabled=!history.canUndo; ui.redo.disabled=!history.canRedo
    ui.save.disabled=!project?.clips.length
  }
  // The rack mirrors #tally: every bug in its order (Mic, Board, Clip, Rec,
  // each '<Agent> hears', Safe), same tones and labels; presses go to the
  // real buttons. Mirrors are updated in place, so a press that spans an
  // update (the Mic bug lights on every word) still lands.
  const mirrorOf=new WeakMap()   // mirror button -> {src, icon}
  function mirrorRack(){
    const w=where(), tally=document.getElementById('tally')
    ui.rack.hidden=!w
    if(!w || !tally) { ui.rack.replaceChildren(); return }
    ui.rack.setAttribute('aria-label',`Still live in ${w.channel}`)
    ui.where??=el('span','ed-where')
    if(ui.where.textContent!==`In ${w.channel}`) ui.where.textContent=`In ${w.channel}`
    const have=[...ui.rack.querySelectorAll(':scope>button.oa-bug')], kids=[ui.where]
    for(const [k,b] of [...tally.querySelectorAll(':scope>button.oa-bug')].entries()){
      let m=have[k]
      if(!m || m.dataset.slot!==(b.dataset.slot||'')){
        m=el('button','oa-bug',el('span','lbl',el('span','long'),el('span','short'))); m.type='button'
        m.dataset.slot=b.dataset.slot||''
        m.onclick=()=>{
          // Four or more agents share one 'AI n hear' bug whose menu lives in
          // the hidden header: list them here instead.
          const list=m.dataset.slot==='ai' && document.getElementById('tallyAiMenu')
          if(list) openMenu(m,[...list.querySelectorAll('[role=menuitem]')].map(it=>({label:it.textContent,run:()=>it.click()})),'AI agents that hear this channel')
          else mirrorOf.get(m)?.src.click()
        }
        mirrorOf.set(m,{src:b,icon:''})
      }
      paintMirror(m,b)
      kids.push(m)
    }
    if(kids.length!==ui.rack.children.length || kids.some((n,k)=>ui.rack.children[k]!==n)) ui.rack.replaceChildren(...kids)
    fitRack()
  }
  function paintMirror(m,b){
    const rec=mirrorOf.get(m); rec.src=b
    if(m.className!==b.className) m.className=b.className
    const label=b.getAttribute('aria-label')||b.textContent, title=b.title||label
    if(m.getAttribute('aria-label')!==label) m.setAttribute('aria-label',label)
    if(m.title!==title) m.title=title
    if(m.disabled!==b.disabled) m.disabled=b.disabled
    const svg=b.querySelector('svg'), key=svg ? [...svg.querySelectorAll('path')].map(p=>p.getAttribute('d')).join('|') : ''
    if(key!==rec.icon){
      rec.icon=key
      m.querySelector(':scope>svg')?.remove()
      const copy=svg?.cloneNode(true)
      if(copy){ copy.setAttribute('class','icon ic'); copy.setAttribute('aria-hidden','true'); m.prepend(copy) }
    }
    const long=b.querySelector('.long')?.textContent ?? b.textContent, short=b.querySelector('.short')?.textContent || long
    const [l,s]=m.querySelector('.lbl').children
    if(l.textContent!==long) l.textContent=long
    if(s.textContent!==short) s.textContent=short
  }
  // Like #tally under 560 px: when the full rack would squeeze the edit's
  // name below 140 px, unlit bugs other than Mic/Safe leave, labels go
  // short and Mic/Safe icon-only ('compact'); narrower still, only Rec and
  // Clip keep text ('tight'). The rack itself never shrinks, so it can't run
  // under Undo/Redo.
  function fitRack(){
    if(!built || !isOpen || ui.rack.hidden) return
    const want=Math.min(ui.title.isConnected ? ui.title.scrollWidth : 140,140)
    for(const f of ['full','compact','tight']){
      if(ui.rack.dataset.fit!==f) ui.rack.dataset.fit=f
      if(f==='tight') break
      if(ui.titleBox.getBoundingClientRect().width>=want-0.5 && ui.strip.scrollWidth<=ui.strip.clientWidth+0.5) break
    }
  }
  function renderSource(){
    const s=active(), i=s && inf(s)
    // tabs (roving tabindex); the ones that don't fit go to '+N' (fitTabs)
    const tabs=(project?.sources||[]).map(x=>{
      const shown=tabText(x), dur=durText(x)
      const t=button('ed-tab','',shown===x.label ? midCut(x.label,'ed-tabn') : el('span','ed-tabn',shown),el('em','',dur))
      t.setAttribute('role','tab'); t.id='edTab-'+x.id; t.dataset.id=x.id
      t.setAttribute('aria-selected',String(x===s)); t.tabIndex=x===s?0:-1
      // The full name stays in the title and the accessible name.
      const full=shown===x.label ? x.label : `${shown}, ${x.label}`
      t.title=dur ? `${full}, ${dur}` : full
      t.setAttribute('aria-label',t.title)
      return t
    })
    ui.tabs.replaceChildren(...tabs)
    for(const r of ui.mode.children){ const on=r.dataset.v===mode; r.setAttribute('aria-checked',String(on)); r.tabIndex=on?0:-1 }
    ui.mode.hidden=!project?.sources.length
    ui.add.hidden=false
    fitTabs()
    renderMonitor()
    paintOverview()
    renderCtl()
  }
  // Q3 source tabs. Clip That recordings read 'Clip 21:41' by capture time
  // (as on the plate); the name carries the stamp (clips.mjs fileStamp).
  const STAMPS=[/_(\d{8})-(\d{2})(\d{2})\d{2}(?:-\d+)?$/,/_(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})(?:-\d{2})?$/]
  function clipTime(s){
    if(!(s.kind==='clip' || /^Soundstage_Clip_/i.test(s.label))) return null
    for(const re of STAMPS){ const m=re.exec(s.label); if(m) return `${m[2]}:${m[3]}` }
    return null
  }
  const tabText=s=>{ const t=clipTime(s); return t ? `Clip ${t}` : s.label }
  const durText=s=>{ const st=inf(s).status; return st==='ready' ? M.mss(s.duration) : st==='missing' ? 'missing' : st==='error' ? 'error' : '…' }
  // A name cut in the middle: the head ellipsizes, the last 8 characters stay.
  function midCut(text,cls){
    const keep=8, head=text.length>keep ? text.slice(0,-keep) : ''
    return el('span',cls+' ed-mid',el('span','ed-mid__h',head),el('span','ed-mid__t',head ? text.slice(-keep) : text))
  }
  // Tabs share the row equally (120 to 220 px each, CSS). Those that don't
  // fit go into '+N' before Add recording; the selected one always shows.
  const TAB_MIN=120, TAB_GAP=4
  function fitTabs(){
    if(!built) return
    const tabs=[...ui.tabs.children], n=tabs.length
    for(const t of tabs) t.hidden=false
    ui.more.hidden=true
    if(!n) return
    let show=n
    if(n>1){
      const top=ui.srctop, gap=parseFloat(getComputedStyle(top).columnGap)||0
      let others=0, count=0
      for(const k of top.children){ if(k===ui.tabs || k===ui.more || k.hidden) continue; others+=k.getBoundingClientRect().width; count++ }
      const room=w=>Math.max(0,Math.floor((w+TAB_GAP)/(TAB_MIN+TAB_GAP)))
      const free=top.clientWidth-others-gap*count
      if(room(free)<n){
        ui.more.hidden=false
        ui.more.textContent=`+${n}`
        show=Math.max(1,room(free-ui.more.getBoundingClientRect().width-gap))
      }
    }
    const act=Math.max(0,tabs.findIndex(t=>t.getAttribute('aria-selected')==='true'))
    const keep=new Set(tabs.slice(0,show))
    if(act>=show){ keep.delete(tabs[show-1]); keep.add(tabs[act]) }
    for(const t of tabs) t.hidden=!keep.has(t)
    const hidden=n-keep.size
    ui.tabs.style.setProperty('--ed-ntabs',String(Math.max(1,keep.size)))
    if(!hidden) return
    ui.more.textContent=`+${hidden}`
    const label=plural(hidden,'more recording')
    ui.more.setAttribute('aria-label',label); ui.more.title=label
  }
  function moreMenu(){
    const hidden=[...ui.tabs.children].filter(t=>t.hidden).map(t=>project.sources.find(s=>s.id===t.dataset.id)).filter(Boolean)
    openMenu(ui.more,hidden.map(s=>{
      const shown=tabText(s)
      return {label:shown,sub:shown===s.label ? durText(s) : `${s.label}, ${durText(s)}`,run:()=>{ pickActive(s.id); document.getElementById('edTab-'+s.id)?.focus() }}
    }),'More recordings')
  }
  function renderMonitor(){
    if(!built) return
    const s=active(), i=s && inf(s)
    const empty=!project || !project.sources.length
    ui.monbox.hidden=empty; ui.ctl.hidden=empty; ui.empty.hidden=!empty
    if(empty){ if(!ui.empty.firstChild) void renderStart(); return }
    ui.monMsg.hidden=true
    if(mode==='source' && i?.status==='reading'){
      const bar=el('div','oa-load',el('i','')); bar.firstChild.style.width='100%'; bar.firstChild.style.transformOrigin='left center'; bar.firstChild.style.transform=`scaleX(${i.progress||0})`
      ui.monMsg.replaceChildren(el('div','oa-tilemsg',el('b','',`Reading ${s.label}`),el('span','',`Building the overview, ${Math.floor((i.progress||0)*100)}%`),bar))
      ui.monMsg.hidden=false
    } else if(mode==='source' && i?.status==='missing'){
      ui.monMsg.replaceChildren(el('div','oa-tilemsg',icon('film'),el('b','',`${s.label} isn’t on this PC any more`),el('span','','It was moved, changed or deleted. Its sections stay in the rundown but can’t play or save until you open it again.')))
      ui.monMsg.hidden=false
    } else if(mode==='source' && i?.status==='error'){
      ui.monMsg.replaceChildren(el('div','oa-tilemsg',icon('film'),el('b','',`Couldn’t open ${s.label}`),el('span','',i.error||'')))
      ui.monMsg.hidden=false
    } else if(mode==='source' && i?.status==='ready' && s.video && !i.videoOk){
      ui.monMsg.replaceChildren(el('div','oa-tilemsg',icon('film'),el('b','',`This PC can't decode ${i.hevc?'H.265':'this'} video`),el('span','','So this file can\'t be edited here. It\'s still in the list, and Save works.')))
      ui.monMsg.hidden=false
    } else if(mode==='program' && !project.clips.length){
      ui.monMsg.replaceChildren(el('div','oa-tilemsg',el('b','','Nothing in the rundown yet'),el('span','','Mark In and Out on a recording, then press Enter to add that part.')))
      ui.monMsg.hidden=false
    }
    paintBug()
    paintTime()
  }
  async function renderStart(){
    // No recording yet: open one, or carry on with a saved edit.
    const open=button('oa-btn oa-btn--primary','',icon('folder-open'),'Open a file…'); open.id='edOpenFile'
    open.onclick=()=>void pickFiles()
    const box=el('div','oa-empty ed-startbox',el('h3','','Open a recording to edit'),
      el('span','','Trim it, cut out parts and put sections in any order. Drop a video file here, or open one.'),open)
    ui.empty.replaceChildren(box)
    const list=await api.media('project.list')
    if(!list?.projects?.length || !ui.empty.contains(box)) return
    const rows=el('div','ed-recent'); rows.setAttribute('role','list'); rows.setAttribute('aria-label','Recent edits')
    for(const p of list.projects.slice(0,5)){
      const b=button('ed-recentrow','',el('b','',p.title),el('span','',`${plural(p.rows,'section')}, ${M.mss(p.runtime)}`))
      b.setAttribute('role','listitem'); b.dataset.id=p.id
      b.onclick=()=>void loadProject(p.id)
      rows.append(b)
    }
    box.append(el('h4','ed-recenth','Recent edits'),rows)
  }
  function paintBug(index){
    if(!built || !project) return
    if(mode==='source'){ const s=active(); ui.bug.textContent=s ? `Source, ${s.label}` : 'Source'; return }
    const rows=project.clips
    if(index===undefined){ const at=M.rowAt(rows,progTime); index=at?.index }
    const r=rows[index]
    ui.bug.textContent=r ? `Program, ${index+1} ${rowName(r)}` : 'Program'
  }
  function renderCtl(){
    const s=active(), ready=s && inf(s).status==='ready', trim=trimMode()
    for(const n of [ui.stepBack,ui.play,ui.stepFwd,ui.in.input,ui.out.input,ui.addRow]) n.disabled=!ready
    ui.in.name.textContent=trim?'Start':'In'; ui.out.name.textContent=trim?'End':'Out'
    const row=selected()
    const a=trim ? row.in : s?.pending.in, b=trim ? row.out : s?.pending.out
    if(document.activeElement!==ui.in.input) ui.in.input.value=a===null||a===undefined ? '–' : M.tc(a)
    if(document.activeElement!==ui.out.input) ui.out.input.value=b===null||b===undefined ? '–' : M.tc(b)
    ui.in.input.setAttribute('aria-label',`${trim?'Start':'In'} (I). Arrow keys move one frame, Shift one second`)
    ui.out.input.setAttribute('aria-label',`${trim?'End':'Out'} (O). Arrow keys move one frame, Shift one second`)
    const len=ready ? (b??s.duration)-(a??0) : 0
    ui.len.replaceChildren(el('b','',M.tc(Math.max(0,len))),' long')
    ui.len.hidden=!ready
    ui.addRow.className=trim ? 'oa-btn' : 'oa-btn oa-btn--primary'
    ui.addRow.children[1].textContent=trim ? 'Add as new section' : 'Add to rundown'
  }
  function paintPlay(){
    if(!built) return
    const playing=ui.player.playing || !!shuttle
    const src=playing && mode==='source', prog=playing && mode==='program'
    retarget(ui.play.firstChild,src?'pause':'play'); ui.play.setAttribute('aria-label',src?'Pause source (Space)':'Play source (Space)'); ui.play.title=ui.play.getAttribute('aria-label')
    retarget(ui.pplay.firstChild,prog?'pause':'play'); ui.pplay.setAttribute('aria-label',prog?'Pause program (Space)':'Play program (Space)'); ui.pplay.title=ui.pplay.getAttribute('aria-label')
  }
  function paintTime(){
    if(!built || !project) return
    const s=active()
    if(mode==='source'){
      const t=s ? srcTimeOf(s) : 0
      ui.tc.textContent=M.tc(t); ui.tcOf.textContent=`of ${M.tc(s?.duration||0)}`
    } else {
      ui.tc.textContent=M.tc(progTime); ui.tcOf.textContent=`of ${M.tc(M.runtime(project.clips))}`
      paintBug()
    }
    // overview playhead + slider text
    if(s && inf(s).status==='ready'){
      const d=s.duration, t=srcTimeOf(s), row=trimMode() ? selected() : null
      const a=row ? row.in : s.pending.in, b=row ? row.out : s.pending.out
      ui.ov.style.setProperty('--ph',`${t/d*100}%`)
      ui.ov.style.setProperty('--in',`${(a??0)/d*100}%`)
      ui.ov.style.setProperty('--out',`${(a===null&&b===null)?0:(b??d)/d*100}%`)
      ui.ov.setAttribute('aria-valuemin','0'); ui.ov.setAttribute('aria-valuemax',String(Math.round(d)))
      ui.ov.setAttribute('aria-valuenow',String(Math.round(t)))
      const range=row ? ` Section ${rowIndex(row.id)+1} starts ${M.mss(row.in)} and ends ${M.mss(row.out)}.` : a!==null||b!==null ? ` In ${M.mss(a??0)}, out ${M.mss(b??d)}.` : ''
      ui.ov.setAttribute('aria-valuetext',`${M.spoken(t)}.${range}`)
    }
    const total=M.runtime(project.clips)
    ui.ptc.replaceChildren(M.mss(progTime),el('small','',`of ${M.mss(total)}`))
    ui.film.style.setProperty('--ph',`${total?progTime/total*100:0}%`)
  }
  function paintOverview(){
    const s=active(), ready=s && inf(s).status==='ready'
    ui.ov.hidden=!ready
    if(!ready) return
    ui.ov.setAttribute('aria-label',s.label)
    const d=s.duration
    ui.used.replaceChildren(...project.clips.map((r,k)=>r.src!==s.id ? null : (()=>{ const sp=el('span',''); sp.dataset.n=String(k+1); sp.style.left=`${r.in/d*100}%`; sp.style.width=`${Math.max(0.3,(r.out-r.in)/d*100)}%`; return sp })()).filter(Boolean))
    ui.marks.replaceChildren(...s.marks.map(m=>{ const sp=el('span','ed-ov__mark',icon('flag')); sp.style.left=`${m.t/d*100}%`; sp.title=`Mark ${M.tc(m.t)}`; return sp }))
    paintWave(); paintRuler(); paintTime()
  }
  function paintWave(){
    const s=active(), i=s && inf(s)
    if(!i?.peaks || ui.ov.hidden) { ui.wave.replaceChildren(); return }
    const n=Math.max(40,Math.floor((ui.wave.clientWidth||600)/3)), p=i.peaks, row=trimMode()?selected():null
    let max=0.02; for(const v of p) if(v>max) max=v
    const bars=[]
    for(let k=0;k<n;k++){
      const a=Math.floor(k*p.length/n), b=Math.max(a+1,Math.floor((k+1)*p.length/n))
      let v=0; for(let j=a;j<b;j++) if(p[j]>v) v=p[j]
      const bar=el('i',''); bar.style.height=`${Math.max(2,Math.round(Math.sqrt(v/max)*28))}px`
      if(row){ const t=(k+0.5)/n*s.duration; if(t<row.in || t>row.out) bar.className='is-out' }
      bars.push(bar)
    }
    ui.wave.replaceChildren(...bars)
  }
  function paintRuler(){
    const s=active()
    if(!s || ui.ov.hidden) return
    const d=s.duration, steps=[1,2,5,10,15,30,60,120,300,600,900,1800,3600]
    const w=ui.ov.clientWidth||600, most=Math.max(2,Math.floor(w/90))
    const stepS=steps.find(x=>d/x<=most) || 3600
    const marks=[]
    for(let t=0;t<d-stepS*0.45;t+=stepS) marks.push(t)
    marks.push(d)
    ui.ruler.replaceChildren(...marks.map(t=>{ const sp=el('span','',M.mss(t)); sp.style.left=`${t/d*100}%`; return sp }))
  }
  function renderRundown(){
    if(!project){ ui.list.replaceChildren(); ui.rdCount.textContent=''; ui.runtime.textContent='0:00'; return }
    const rows=project.clips, total=M.runtime(rows)
    ui.rdCount.textContent=plural(rows.length,'section')
    ui.runtime.textContent=M.mss(total)
    ui.list.setAttribute('aria-label',`Rundown, ${plural(rows.length,'section')}, ${M.spoken(total)}`)
    const items=rows.map((r,k)=>{
      const s=srcOf(r), on=r.id===sel
      const li=el('li','ed-row'+(r.mute?' is-muted':'')); li.id='edRow-'+r.id; li.dataset.id=r.id
      li.setAttribute('role','option'); li.setAttribute('aria-selected',String(on))
      const img=el('img',''); img.alt=''; const thumb=inf(s).thumbs.get(r.in.toFixed(2)); if(thumb) img.src=thumb; else ensureThumb(r)
      const range=`${M.mss(r.in)} to ${M.mss(r.out)}`
      // Times first so they are never cut; the recording's name (renamed
      // rows only) is cut in the middle after them (D9c).
      const small=el('small','',r.mute?icon('volume-x'):null,el('span','ed-rtime',`${M.mss(r.in)}–${M.mss(r.out)}`),
        r.mute?el('span','ed-rtime','· Muted'):null,r.title?el('span','ed-rtime','·'):null,!r.title||!s ? null : clipTime(s) ? el('span','ed-rsrc',tabText(s)) : midCut(s.label,'ed-rsrc'))
      const mute=button('oa-icbtn',r.mute?'Unmute section':'Mute section',icon(r.mute?'volume-x':'volume-2')); mute.dataset.act='mute'; mute.tabIndex=-1
      const del=button('oa-icbtn','Remove section (Del)',icon('trash-2')); del.dataset.act='remove'; del.tabIndex=-1
      const more=button('oa-icbtn','More actions (Shift+F10)',icon('ellipsis')); more.dataset.act='more'; more.tabIndex=-1; more.setAttribute('aria-haspopup','menu')
      const grip=el('span','ed-grip',icon('grip-vertical')); grip.setAttribute('aria-hidden','true')
      li.append(grip,el('span','ed-num',String(k+1)),el('span','ed-thumb',img),el('span','ed-rname',el('b','',rowName(r)),small),el('span','ed-tail',mute,del,more,el('span','ed-dur',M.mss(M.length(r)))))
      li.setAttribute('aria-label',`${k+1}, ${rowName(r)}${r.title?`, ${s?.label}`:''}, ${range}, ${M.spoken(M.length(r))}${r.mute?', muted':''}`)
      return li
    })
    if(project.sources.length && rows.length===0){
      items.push(el('li','ed-rdempty',el('div','oa-empty',el('h3','','Nothing in the rundown yet'),el('span','','Mark In (',...kbd('I'),') and Out (',...kbd('O'),') on the recording, then press ',...kbd('Enter'),' to add that part.'))))
    } else if(rows.length===1 && !trimHintGone){
      items.push(el('li','ed-rdempty',el('div','oa-empty',el('h3','','Quick trim'),el('span','','With a section selected, ',...kbd('I'),' and ',...kbd('O'),' move its start and end to the playhead. Press ',...kbd('Enter'),' to add the marked part as a new section instead, for a montage.'))))
    }
    ui.list.replaceChildren(...items)
    if(sel) ui.list.setAttribute('aria-activedescendant','edRow-'+sel); else ui.list.removeAttribute('aria-activedescendant')
    document.getElementById('edRow-'+sel)?.scrollIntoView({block:'nearest'})
    renderStrip()
  }
  function ensureThumb(r){
    const s=srcOf(r), i=s && inf(s), key=r.in.toFixed(2)
    if(!i || i.status!=='ready' || !i.videoOk || i.thumbs.has(key)) return
    i.thumbs.set(key,null)
    engine.thumbs(s.handle,i.size,[Math.min(r.in+0.05,s.duration)],160,90).then(([url])=>{
      if(!url) return
      i.thumbs.set(key,url)
      for(const li of ui.list.querySelectorAll('.ed-row')){ const row=project.clips.find(x=>x.id===li.dataset.id); if(row?.src===s.id && row.in.toFixed(2)===key) li.querySelector('.ed-thumb img').src=url }
      renderProgram()
    },()=>{})
  }
  function renderProgram(){
    if(!project){ ui.film.replaceChildren(); ui.pplay.disabled=true; ui.ptc.replaceChildren('0:00'); return }
    const rows=project.clips
    const secs=rows.map((r,k)=>{
      const d=el('div','ed-sec',el('span','',String(k+1))); d.dataset.id=r.id
      d.style.flex=`${Math.max(0.05,M.length(r))} 1 0`
      const url=inf(srcOf(r)).thumbs.get(r.in.toFixed(2))
      if(url) d.style.backgroundImage=`url("${url}")`
      if(r.id===sel) d.setAttribute('aria-selected','true')
      return d
    })
    ui.film.replaceChildren(...secs,el('span','ed-film__ph'))
    ui.pplay.disabled=!rows.length
    paintTime()
  }

  // ---------------- menus and sheets ----------------
  function closeMenu(){ if(!menu) return; const back=menu.back; menu.node.remove(); menu=null; back?.isConnected && back.focus() }
  function openMenu(anchor,items,label){
    closeMenu()
    const node=el('div','ed-menu'); node.setAttribute('role','menu'); node.setAttribute('aria-label',label); node.id='edMenu'
    for(const it of items){
      if(it.heading){ node.append(el('div','ed-menuh',it.heading)); continue }
      const b=button('ed-menuitem','',it.icon?icon(it.icon):null,el('span','',it.label),it.keys?el('span','ed-menukeys',...it.keys.map(keyNode)):null)
      b.removeAttribute('title'); b.setAttribute('role','menuitem'); b.tabIndex=-1; b.disabled=!!it.disabled
      if(it.sub) b.append(el('small','',it.sub))
      b.onclick=()=>{ closeMenu(); it.run() }
      node.append(b)
    }
    root.append(node)
    // A hover-only button has no box when opened from the keyboard: anchor to its row.
    let a=anchor.getBoundingClientRect()
    if(!a.width && !a.height) a=(anchor.closest('.ed-row')||anchor.parentElement||root).getBoundingClientRect()
    const r=root.getBoundingClientRect()
    const top=Math.min(a.bottom+4-r.top,r.height-node.offsetHeight-8), left=Math.min(Math.max(8,a.left-r.left),r.width-node.offsetWidth-8)
    node.style.top=`${Math.max(8,top)}px`; node.style.left=`${left}px`
    // Row menus give focus back to the rundown list (its rows' buttons are not tab stops).
    menu={node,back:anchor.closest?.('#edRundown') ? ui.list : anchor}
    node.querySelector('[role=menuitem]:not(:disabled)')?.focus()
    node.onkeydown=e=>{
      const list=[...node.querySelectorAll('[role=menuitem]:not(:disabled)')], i=list.indexOf(document.activeElement)
      const d={ArrowDown:1,ArrowUp:-1}[e.key]
      if(d){ e.preventDefault(); list[(i+d+list.length)%list.length]?.focus() }
      else if(e.key==='Home'||e.key==='End'){ e.preventDefault(); (e.key==='Home'?list[0]:list.at(-1))?.focus() }
      else if(e.key==='Tab'){ e.preventDefault(); closeMenu() }
    }
  }
  async function addMenu(){
    const list=await api.media('project.list')
    const items=[{label:'Open a file…',icon:'folder-open',run:()=>void pickFiles()}]
    const others=(list?.projects||[]).filter(p=>p.id!==project?.id).slice(0,6)
    if(others.length){
      items.push({heading:'Recent edits'})
      for(const p of others) items.push({label:p.title,sub:`${plural(p.rows,'section')}, ${M.mss(p.runtime)}`,run:()=>void loadProject(p.id)})
    }
    openMenu(ui.add,items,'Add recording')
  }
  function rowMenu(id,anchor){
    const row=project.clips.find(r=>r.id===id); if(!row) return
    sel=id; renderRundown(); renderProgram()
    // The re-render replaced the row: point at the new row's More button.
    const li=document.getElementById('edRow-'+id)
    if(!anchor?.isConnected) anchor=li?.querySelector('[data-act=more]') || li || ui.list
    const i=rowIndex(id)
    openMenu(anchor,[
      {label:'Trim in Source',icon:'scissors',run:()=>trimInSource(id)},
      {label:'Split at playhead',icon:'scissors',keys:['S'],run:()=>splitRow()},
      {label:'Duplicate',icon:'copy',keys:['Ctrl','D'],run:()=>duplicateRow()},
      {label:'Rename',run:()=>renameRow(id)},
      {label:row.mute?'Unmute':'Mute',icon:row.mute?'volume-2':'volume-x',run:()=>toggleMute(id)},
      {label:'Move up',icon:'arrow-up',keys:['Alt','arrow-up'],disabled:i===0,run:()=>moveRow(id,i-1)},
      {label:'Move down',icon:'arrow-down',keys:['Alt','arrow-down'],disabled:i===project.clips.length-1,run:()=>moveRow(id,i+1)},
      {label:'Remove',icon:'trash-2',keys:['Del'],run:()=>removeRow(id)},
    ],`Section ${i+1}, ${rowName(row)}`)
  }
  // Load a section's range back into the Source monitor (trim mode).
  function trimInSource(id){
    const row=project.clips.find(r=>r.id===id); if(!row) return
    stopAll()
    sel=id; project.activeSource=row.src
    inf(srcOf(row)).srcTime=row.in
    setMode('source',{silent:true}); renderAll(); showFrame()
    ui.ov.focus()
    say(`Trimming ${rowName(row)}: I and O set its start and end.`)
  }
  function closeKeys(){ if(!keysheet) return; keysheet.remove(); keysheet=null; ui.keys.focus() }
  function openKeys(){
    if(keysheet) return closeKeys()
    closeMenu()
    const done=button('oa-btn','','Close'); done.onclick=()=>closeKeys()
    const sheet=el('div','ed-save oa-enter',el('div','ed-save__hd',el('h2','','Editor keys'),button('oa-icbtn','Close (Esc)',icon('x'))),
      el('div','ed-keysheet',...KEYS.map(([what,keys])=>el('div','',el('span','',what),...keys.map(keyNode)))),
      el('div','ed-save__acts',el('span','oa-hint','Single-letter keys don’t work while you type in a name or time.'),done))
    sheet.setAttribute('role','dialog'); sheet.setAttribute('aria-modal','true'); sheet.setAttribute('aria-labelledby','edKeysT'); sheet.id='edKeySheet'
    sheet.querySelector('h2').id='edKeysT'
    sheet.querySelector('.ed-save__hd .oa-icbtn').onclick=()=>closeKeys()
    const dim=el('div','ed-dim'); dim.onclick=()=>closeKeys()
    keysheet=el('div','ed-modal',dim,sheet)
    root.append(keysheet)
    done.focus()
  }
  async function pickFiles(){
    const r=await api.media('open')
    if(r?.cancelled) return
    if(r?.error) return say(`Couldn’t open: ${r.error}`)
    for(const e of r?.errors||[]) say(`Couldn’t open ${e.name}: ${e.error}`)
    await addSources(r?.files||[])
  }

  // ---------------- Save sheet ----------------
  const save=createSaveSheet({
    root,engine,api,
    project:()=>project,
    runtime:()=>M.runtime(project.clips),
    sources:()=>project.sources.filter(s=>project.clips.some(r=>r.src===s.id)),
    sections:()=>project.clips.map(r=>{ const s=srcOf(r); return {handle:s.handle,size:inf(s).size,in:r.in,out:r.out,speed:r.speed,reverse:r.reverse,preservePitch:r.preservePitch,
      volume:r.volume,fadeIn:r.fadeIn,fadeOut:r.fadeOut,mute:r.mute,audioDetached:r.audioDetached,freeze:r.freeze} }),
    lane:()=>T.resolveAudio(project).map(({item,start})=>{ const s=project.sources.find(x=>x.id===item.src); return {handle:s.handle,size:inf(s).size,in:item.in,out:item.out,start,speed:item.speed,
      reverse:item.reverse,preservePitch:item.preservePitch,volume:item.volume,fadeIn:item.fadeIn,fadeOut:item.fadeOut,mute:item.mute} }),
    missing:()=>{ const n=project.sources.filter(s=>project.clips.some(r=>r.src===s.id) && inf(s).status!=='ready').length; return n ? `${plural(n,'recording')} in this rundown ${n===1?'isn’t':'aren’t'} ready. Open ${n===1?'it':'them'} again, or remove ${n===1?'its':'their'} sections.` : '' },
    busy:b=>{ ui.save.disabled=b || !project?.clips.length },
    closed:()=>{ if(!root.contains(document.activeElement)) ui.save.focus() },
    say,
    saved:v=>savedToast(v),
  })
  function savedToast(v){
    root.querySelector('.ed-toast')?.remove()
    const w=where()
    const t=el('div','oa-toast ed-toast'); t.setAttribute('role','status'); t.id='edToast'
    const x=button('oa-icbtn x','Dismiss',icon('x')); x.onclick=()=>t.remove()
    const acts=el('div','act')
    if(w?.channel && share){
      const b=button('oa-btn oa-btn--sm','',icon('download'),`Share to #${w.channel}`); b.id='edShare'
      b.onclick=()=>{ t.remove(); void close().then(()=>share()) }
      acts.append(b)
    }
    const playIt=button('oa-btn oa-btn--sm','',icon('play'),'Play'); playIt.id='edPlaySaved'
    playIt.onclick=()=>{ t.remove(); setMode('program'); void togglePlay('program') }
    acts.prepend(playIt)
    t.append(el('div','oa-toast__hd',icon('circle-check'),el('span','',`Saved ${v.name}, ${M.mss(v.runtime)}, ${mb(v.size)}`),x),
      el('p','',`${v.codec==='hevc'?'H.265':v.codec==='av1'?'AV1':v.codec==='vp9'?'VP9':'H.264'} on ${v.where==='gpu'?'your graphics card':'the processor'}, ${Math.max(1,Math.round(v.seconds))} s. Your recordings are unchanged.`),acts)
    root.append(t)
    say(`Saved ${project.title}.`)
    ;(acts.querySelector('#edShare')||playIt).focus()
  }

  // ---------------- input wiring ----------------
  function wire(){
    ui.back.onclick=()=>void close()
    ui.title.onclick=()=>{ if(project) renameProject() }
    ui.title.onkeydown=e=>{ if((e.key==='Enter'||e.key===' ') && project){ e.preventDefault(); e.stopPropagation(); renameProject() } }
    ui.undo.onclick=()=>undo(); ui.redo.onclick=()=>redo()
    ui.keys.onclick=()=>openKeys()
    ui.save.onclick=()=>{ if(project?.clips.length){ stopAll(); void flushProject(); void save.open(ui.save) } }
    ui.add.onclick=()=>void addMenu()
    ui.more.onclick=()=>moreMenu()
    ui.tabs.onclick=e=>{ const t=e.target.closest('.ed-tab'); if(t) pickActive(t.dataset.id) }
    // Arrows walk every recording in order, the ones under '+N' too (the
    // selected tab is always shown).
    ui.tabs.onkeydown=e=>{
      const ids=(project?.sources||[]).map(s=>s.id), i=ids.indexOf(ui.tabs.contains(document.activeElement) ? document.activeElement.dataset.id : null), d={ArrowRight:1,ArrowLeft:-1}[e.key]
      if(i<0 || !d) return
      e.preventDefault(); e.stopPropagation()
      const id=ids[(i+d+ids.length)%ids.length]; pickActive(id); document.getElementById('edTab-'+id)?.focus()
    }
    ui.mode.onclick=e=>{ const r=e.target.closest('[role=radio]'); if(r) setMode(r.dataset.v) }
    ui.mode.onkeydown=e=>{ if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){ e.preventDefault(); e.stopPropagation(); setMode(mode==='source'?'program':'source'); ui.mode.querySelector('[aria-checked=true]')?.focus() } }
    // Overview: click/drag scrubs the Source.
    ui.ov.onpointerdown=e=>{
      const s=active(); if(!s || inf(s).status!=='ready' || e.button!==0) return
      stopAll()
      const at=ev=>{ const b=ui.wave.getBoundingClientRect(); setSrcTime((ev.clientX-b.left)/b.width*s.duration) }
      ui.ov.setPointerCapture(e.pointerId); at(e)
      ui.ov.onpointermove=ev=>{ if(ev.buttons&1) at(ev) }
      ui.ov.onpointerup=()=>{ ui.ov.onpointermove=null }
    }
    ui.ov.onkeydown=e=>{
      const s=active(); if(!s) return
      const d={ArrowLeft:-1,ArrowRight:1,PageUp:-10,PageDown:10}[e.key]
      if(d===undefined || e.altKey || e.ctrlKey) return
      e.preventDefault(); e.stopPropagation(); stopAll(); setSrcTime(srcTimeOf(s)+d)
    }
    ui.stepBack.onclick=()=>step(-1); ui.stepFwd.onclick=()=>step(1)
    ui.play.onclick=()=>void togglePlay('source')
    ui.pplay.onclick=()=>void togglePlay('program')
    ui.addRow.onclick=()=>addMarked()
    for(const [f,which] of [[ui.in,'in'],[ui.out,'out']]){
      f.input.onfocus=()=>{ f.input.select() }
      f.input.onkeydown=e=>{
        const s=active(); if(!s) return
        if(e.key==='ArrowUp'||e.key==='ArrowDown'){
          e.preventDefault(); e.stopPropagation()
          const row=trimMode()?selected():null, cur=row ? row[which] : s.pending[which] ?? (which==='in'?0:s.duration)
          const t=cur+(e.key==='ArrowUp'?1:-1)*(e.shiftKey?1:M.frame(fpsOf(s)))
          setField(which,t); f.input.select()
        } else if(e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); commitField(f,which); f.input.blur() }
        else if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); renderCtl(); f.input.blur() }
      }
      f.input.onchange=()=>commitField(f,which)
      f.input.onblur=()=>renderCtl()
    }
    // Rundown: one tab stop; arrows select, Alt+arrows move.
    ui.list.onkeydown=e=>{
      if(!project?.clips.length) return
      const i=sel ? rowIndex(sel) : -1
      if(e.altKey && (e.key==='ArrowUp'||e.key==='ArrowDown')) return // global handler moves
      const d={ArrowDown:1,ArrowUp:-1}[e.key]
      if(d){ e.preventDefault(); e.stopPropagation(); selectRow(project.clips[Math.max(0,Math.min(project.clips.length-1,i+d))].id) }
      else if(e.key==='Home'||e.key==='End'){ e.preventDefault(); e.stopPropagation(); selectRow(project.clips[e.key==='Home'?0:project.clips.length-1].id) }
      else if(e.key==='F10' && e.shiftKey || e.key==='ContextMenu'){ e.preventDefault(); e.stopPropagation(); const li=document.getElementById('edRow-'+sel); if(li) rowMenu(sel,li.querySelector('[data-act=more]')) }
      else if(e.key==='F2' && sel){ e.preventDefault(); e.stopPropagation(); renameRow(sel) }
    }
    ui.list.onclick=e=>{
      const li=e.target.closest('.ed-row'); if(!li || drag?.moved) return
      const act=e.target.closest('[data-act]')?.dataset.act
      if(act==='mute') return toggleMute(li.dataset.id)
      if(act==='remove') return removeRow(li.dataset.id)
      if(act==='more') return rowMenu(li.dataset.id,e.target.closest('button'))
      selectRow(li.dataset.id); ui.list.focus()
    }
    // Double-click: on the name renames (like F2), elsewhere on the row trims in Source.
    ui.list.ondblclick=e=>{
      const li=e.target.closest('.ed-row'); if(!li || e.target.closest('button,input')) return
      if(e.target.closest('.ed-rname b')) renameRow(li.dataset.id); else trimInSource(li.dataset.id)
    }
    ui.list.oncontextmenu=e=>{ const li=e.target.closest('.ed-row'); if(!li) return; e.preventDefault(); rowMenu(li.dataset.id,li.querySelector('[data-act=more]')||li) }
    ui.list.onpointerdown=e=>startDrag(e)
    ui.film.onpointerdown=e=>{
      if(!project?.clips.length || e.button!==0) return
      stopAll()
      const at=ev=>{ const b=ui.film.getBoundingClientRect(); setProgTime((ev.clientX-b.left)/b.width*M.runtime(project.clips)) }
      ui.film.setPointerCapture(e.pointerId); at(e)
      ui.film.onpointermove=ev=>{ if(ev.buttons&1) at(ev) }
      ui.film.onpointerup=()=>{ ui.film.onpointermove=null }
    }
    // Trusted OS drop: the preload hands over that one file (as for channel files).
    for(const t of ['dragenter','dragover']) root.addEventListener(t,e=>{ if(e.dataTransfer?.types?.includes('Files')){ e.preventDefault(); e.dataTransfer.dropEffect='copy' } e.stopPropagation() })
    root.addEventListener('dragleave',e=>e.stopPropagation())
    root.addEventListener('drop',e=>{
      e.preventDefault(); e.stopPropagation()
      if(!e.dataTransfer?.files?.length) return
      const pending=api.media('drop')
      void pending.then(r=>{ if(r?.error) say(`Couldn’t open: ${r.error}`); else return addSources(r.files||[]) })
    })
    // Mirror the tally rack whenever it changes (connect, mute, clip, rec…).
    const tally=document.getElementById('tally')
    if(tally) new MutationObserver(()=>{ if(isOpen) renderStrip() }).observe(tally,{subtree:true,childList:true,attributes:true,characterData:true})
  }
  function selectRow(id){
    if(id===sel && mode==='program') return
    stopAll()
    sel=id
    const i=rowIndex(id)
    progTime=M.starts(project.clips)[i] ?? 0
    const row=project.clips[i]
    if(row) project.activeSource=row.src
    setMode('program',{silent:true})
    renderAll(); showFrame()
  }
  function setField(which,t){
    const s=active(); if(!s) return
    const row=trimMode()?selected():null
    t=M.snap(t,fpsOf(s),s.duration)
    if(row){ if(which==='in') retrim(row.id,t,row.out); else retrim(row.id,row.in,t); return }
    s.pending[which]=t
    const o=which==='in'?'out':'in'
    if(s.pending[o]!==null && (which==='in' ? t>=s.pending[o] : t<=s.pending[o])) s.pending[o]=null
    changed(); renderCtl(); paintTime()
  }
  // Typed times: m:ss.hh, ss.hh or h:mm:ss.
  function commitField(f,which){
    const v=f.input.value.trim()
    if(!v || v==='–') return renderCtl()
    const parts=v.split(':').map(Number)
    if(parts.some(n=>!Number.isFinite(n) || n<0)) { say('Type a time like 1:02.50.'); return renderCtl() }
    const t=parts.reduce((a,n)=>a*60+n,0)
    setField(which,t)
  }
  // Drag to reorder: the lifted row moves 8 px right; a dashed slot shows where it lands. Esc puts it back.
  function startDrag(e){
    const li=e.target.closest('.ed-row')
    if(!li || e.button!==0 || e.target.closest('button,input')) return
    const id=li.dataset.id, y0=e.clientY
    drag={id,li,moved:false,slot:null,to:rowIndex(id),pointer:e.pointerId}
    const move=ev=>{
      if(!drag) return
      if(!drag.moved){
        if(Math.abs(ev.clientY-y0)<5) return
        drag.moved=true
        ui.list.setPointerCapture(drag.pointer)
        stopAll()
        li.classList.add('is-lifted'); li.setAttribute('aria-grabbed','true')
        drag.slot=el('li','ed-slot'); drag.slot.setAttribute('aria-hidden','true')
      }
      const rows=[...ui.list.querySelectorAll('.ed-row:not(.is-lifted)')]
      let to=rows.length
      for(let k=0;k<rows.length;k++){ const b=rows[k].getBoundingClientRect(); if(ev.clientY<b.top+b.height/2){ to=k; break } }
      drag.to=to
      const before=rows[to] || ui.list.querySelector('.ed-rdempty')
      if(before) ui.list.insertBefore(drag.slot,before); else ui.list.append(drag.slot)
      li.style.transform=`translate(8px,${ev.clientY-y0}px)`
    }
    const up=()=>{
      ui.list.removeEventListener('pointermove',move); ui.list.removeEventListener('pointerup',up); ui.list.removeEventListener('pointercancel',cancel)
      const d=drag
      setTimeout(()=>{ if(drag===d) drag=null })
      if(!d?.moved) return
      d.slot?.remove(); li.classList.remove('is-lifted'); li.style.transform=''
      if(d.to!==rowIndex(d.id)) moveRow(d.id,d.to); else renderRundown()
      ui.list.focus()
    }
    const cancel=()=>{ if(drag?.moved){ drag.slot?.remove(); li.classList.remove('is-lifted'); li.style.transform=''; renderRundown() } drag=null
      ui.list.removeEventListener('pointermove',move); ui.list.removeEventListener('pointerup',up); ui.list.removeEventListener('pointercancel',cancel) }
    drag.cancel=cancel
    ui.list.addEventListener('pointermove',move); ui.list.addEventListener('pointerup',up); ui.list.addEventListener('pointercancel',cancel)
  }

  // ---------------- keyboard (capture phase, ahead of the app) ----------------
  function onKey(e){
    if(!isOpen || e.isComposing) return
    const k=e.key, code=e.code, ctrl=e.ctrlKey||e.metaKey, typing=editable(e.target)
    const eat=()=>{ e.preventDefault(); e.stopImmediatePropagation() }
    // Modifier-only presses pass (push to talk can be Right Ctrl).
    if(['Control','Shift','Alt','Meta','AltGraph','OS'].includes(k)) return
    if(save.isOpen()){ if(save.key(e)) e.stopImmediatePropagation(); else if(ctrl) e.stopImmediatePropagation(); return }
    if(keysheet){
      if(k==='Escape' || k==='?'){ eat(); closeKeys() }
      else if(k==='Tab'){ eat(); keysheet.querySelector('.oa-btn')?.focus() }
      else if(ctrl) e.stopImmediatePropagation()
      return
    }
    if(menu){ if(k==='Escape'){ eat(); closeMenu() } else e.stopImmediatePropagation(); return }
    if(k==='Escape'){
      eat()
      if(drag?.moved){ drag.cancel(); return say('Move cancelled.') }
      if(shuttle || ui.player.playing) return stopAll()
      if(typing) return e.target.blur()
      root.querySelector('.ed-toast')?.remove()
      return
    }
    if(typing){ if(ctrl && ['KeyF','KeyK','KeyE','Slash'].includes(code)) eat(); return }
    if(ctrl && !e.altKey){
      if(code==='KeyZ'){ eat(); return e.shiftKey ? redo() : undo() }
      if(code==='KeyY'){ eat(); return redo() }
      if(code==='KeyS'){ eat(); if(project?.clips.length){ stopAll(); void flushProject(); void save.open(ui.save) } else void flushProject(); return }
      if(code==='KeyD'){ eat(); return duplicateRow() }
      if(code==='Slash'){ eat(); return openKeys() }
      eat(); return // no app shortcuts (chat search, channel finder…) behind the editor
    }
    if(e.altKey && (k==='ArrowUp'||k==='ArrowDown')){ eat(); if(sel) moveRow(sel,rowIndex(sel)+(k==='ArrowUp'?-1:1)); return }
    if(e.altKey) return
    const onButton=!!e.target.closest?.('button,[role=radio],[role=tab],[role=menuitem]')
    switch(k){
      case ' ': if(onButton && !e.target.closest('#edPlay,#edPPlay')) return; eat(); return void togglePlay()
      case 'Enter': if(onButton) return; eat(); return addMarked()
      case '?': eat(); return openKeys()
      case 'F2': if(!sel) return; eat(); return renameRow(sel)
      case 'Delete': case 'Backspace': eat(); return removeRow()
      case 'Home': case 'End': if(e.target===ui.list) return; eat(); return jump(k==='End')
      case ',': case '<': eat(); return step(e.shiftKey ? -Math.round(fpsOf(active())) : -1)
      case '.': case '>': eat(); return step(e.shiftKey ? Math.round(fpsOf(active())) : 1)
    }
    switch(code){
      case 'KeyI': eat(); return mark('in')
      case 'KeyO': eat(); return mark('out')
      case 'KeyJ': eat(); return void shuttleBy(-1)
      case 'KeyK': eat(); return stopAll()
      case 'KeyL': eat(); return void shuttleBy(1)
      case 'KeyM': eat(); return dropMark()
      case 'KeyQ': eat(); return setMode(mode==='source'?'program':'source')
      case 'KeyS': eat(); return splitRow()
    }
  }
  addEventListener('keydown',onKey,true)

  // Shortcuts sheet of the app (?): one row that says where the editor's keys are.
  function shortcuts(list){
    if(!list || list.querySelector('[data-ed]')) return
    const li=document.createElement('li'); li.tabIndex=-1; li.dataset.ed='1'
    const combo=el('span','ssCombo',el('kbd','','?'))
    li.append(combo,el('span','ssWhat','Clip editor keys: Space play, I/O mark, Enter add, S split, Alt+arrows move, Ctrl+Z undo, Ctrl+S save'),el('small','ssWhere','Clip editor'))
    list.append(li)
  }
  // App-shell entry points (start screen and server rail).
  for(const b of openers) if(b) b.addEventListener('click',()=>void open())

  // The window is closing (its own close button): keep the edit.
  if(standalone) addEventListener('pagehide',()=>{ void flushProject() })
  return {
    open:arg=>open(arg),
    close,
    notice:text=>{ show(); say(text) },
    shortcuts,
    get isOpen(){ return isOpen },
  }
}
