// Save video sheet (design-editor-imovie-027 §5.8): where it goes, two
// formats ("Small files, H.265" / "Plays everywhere, H.264"), picture size,
// a real-bitrate estimate, the encoder line that says what THIS PC will
// really use, then the export run in the same sheet with a determinate bar
// and Cancel (which leaves nothing behind: media-io removes the .part).
//
// H1 ladder (plan addendum 026b B1.5), probed with VideoEncoder.isConfigSupported
// on every sheet open:
//   "Small files" (default): H.265 on the GPU (prefer-hardware) -> AV1 on the
//     GPU -> AV1 on the processor -> VP9 on the processor (WebM).
//   "Plays everywhere": H.264, on the GPU when offered, else the processor.
// Chromium has no software H.265 encoder, so a CPU-only PC (every Linux PC
// today) never claims H.265.
import {icon} from './icons.js'
import {attrs,button,el,mb,mss,segmented} from './dom.js'

export {mb}
const LINUX=/linux/i.test(navigator.userAgentData?.platform || navigator.platform || '')
// Megabits per second at 1080p30 for H.265; other codecs and sizes scale from it.
const QUALITY={small:2.5,balanced:4,best:6}
const CODEC_FACTOR={hevc:1,av1:1.3,vp9:1.5,avc:1.5}
// Real-time multiples at 1080p30 (plan §3.4 / B1.2, this host's CPU; GPU from NVENC stand-in).
const SPEED={'hevc:gpu':6,'av1:gpu':5,'av1:cpu':2.4,'vp9:cpu':2.6,'avc:gpu':5,'avc:cpu':3}
const NAMES={hevc:'H.265',av1:'AV1',vp9:'VP9',avc:'H.264'}

// Codec strings with a level that fits the picture (luma samples per second).
export function codecStrings(w,h,fps){
  const rate=w*h*fps, size=w*h
  const hevc=rate<=66846720 && size<=2228224 ? 'hvc1.1.6.L123.B0' : rate<=133693440 && size<=8912896 ? 'hvc1.1.6.L150.B0' : rate<=267386880 ? 'hvc1.1.6.L153.B0' : 'hvc1.1.6.L156.B0'
  const av1=rate<=31950720 && size<=1065024 ? 'av01.0.05M.08' : rate<=66846720 && size<=2228224 ? 'av01.0.08M.08' : rate<=133693440 && size<=2228224 ? 'av01.0.09M.08' : rate<=267386880 ? 'av01.0.12M.08' : 'av01.0.13M.08'
  const mbs=Math.ceil(w/16)*Math.ceil(h/16), mbps=mbs*fps
  const avc=mbs<=8192 && mbps<=245760 ? 'avc1.640028' : mbs<=8704 && mbps<=522240 ? 'avc1.64002a' : mbs<=22080 && mbps<=589824 ? 'avc1.640032' : mbs<=36864 && mbps<=983040 ? 'avc1.640033' : 'avc1.640034'
  const vp9=rate<=66846720 ? 'vp09.00.40.08' : rate<=133693440 ? 'vp09.00.41.08' : rate<=267386880 ? 'vp09.00.50.08' : 'vp09.00.51.08'
  return {hevc,av1,avc,vp9}
}
// Output picture from the sources and the chosen size (even dimensions).
export function picture(sources,choice,fpsChoice='source'){
  const vids=sources.filter(s=>s.video)
  const big=vids.reduce((a,s)=>!a || s.video.h*s.video.w>a.h*a.w ? s.video : a,null) || {w:1280,h:720,fps:30}
  let h=big.h, w=big.w
  const cap={'1080p':1080,'720p':720,'2160p':2160,'1440p':1440,'480p':480}[choice]
  if(cap && h>cap){ w=w*cap/h; h=cap }
  if(h>2160){ w=w*2160/h; h=2160 }
  w=Math.max(2,Math.round(w/2)*2); h=Math.max(2,Math.round(h/2)*2)
  let fps=fpsChoice==='source' ? Math.max(...vids.map(s=>s.video.fps),24) : fpsChoice
  fps=Math.min(60,Math.round(fps))
  const mixed=new Set(vids.map(s=>`${s.video.w}x${s.video.h}@${Math.round(s.video.fps)}`)).size>1
  return {w,h,fps,mixed,vids}
}
const label=p=>`${p.h}p ${p.fps}`

// Which encoder the ladder lands on for this PC.
export function choose(caps,preset){
  if(preset==='compatible') return caps.avcGpu ? {codec:'avc',hw:'prefer-hardware',where:'gpu'} : caps.avcCpu ? {codec:'avc',hw:'prefer-software',where:'cpu'} : null
  if(caps.hevcGpu) return {codec:'hevc',hw:'prefer-hardware',where:'gpu'}
  if(caps.av1Gpu) return {codec:'av1',hw:'prefer-hardware',where:'gpu'}
  if(caps.av1Cpu) return {codec:'av1',hw:'prefer-software',where:'cpu'}
  if(caps.vp9Cpu) return {codec:'vp9',hw:'prefer-software',where:'cpu'}
  return null
}
export function estimate(pic,enc,quality,runtime){
  const scale=Math.pow((pic.w*pic.h)/(1920*1080),0.75)*(pic.fps>30?1.5:1)
  const video=Math.round(QUALITY[quality]*CODEC_FACTOR[enc.codec]*scale*1e6)
  const audio=enc.codec==='vp9' ? 128000 : 160000
  const bytes=(video+audio)*runtime/8*1.02
  const speed=SPEED[`${enc.codec}:${enc.where}`]/((pic.w*pic.h*pic.fps)/(1920*1080*30))
  return {video,audio,bytes,seconds:runtime/Math.max(speed,0.2)}
}
export function encoderTitle(enc){ return `${NAMES[enc.codec]} on ${enc.where==='gpu'?'your graphics card':'the processor'}` }
// The encoder line: bold lead + sentence (Windows GPU / Linux CPU wording of the plates).
function encoderLine(enc,caps,est){
  const time=mss(est.seconds)
  if(enc.codec==='hevc') return [el('b','','Your graphics card'),` saves this${caps.gpu?`: ${caps.gpu}`:''}, H.265. About ${time}.`]
  if(enc.codec==='av1' && enc.where==='gpu') return [el('b','',"Your graphics card can't encode H.265 here"),`, so this saves as AV1${caps.gpu?` on ${caps.gpu}`:''}: about the same size, about ${time}. Older phones may not play it.`]
  if(enc.codec==='av1') return LINUX ? [el('b','',"Soundstage on Linux can't encode H.265"),`, so this saves as AV1 on the processor: about the same size, about ${time} to finish. Older phones may not play it.`]
    : [el('b','',"This PC can't encode H.265 or AV1 on its graphics card"),`. AV1 on the processor keeps the file small but takes longer: about ${time}.`]
  if(enc.codec==='vp9') return LINUX ? [el('b','',"Soundstage on Linux can't encode H.265"),`, so this saves as VP9: a little bigger, about ${time} to finish. Plays in browsers, Android and most players.`]
    : [el('b','',"This PC can't encode H.265 or AV1 on its graphics card"),`. VP9 is a little bigger and takes longer: about ${time}.`]
  return [el('b','',enc.where==='gpu'?'Your graphics card':'The processor'),` saves this as H.264${enc.where==='gpu'&&caps.gpu?` (${caps.gpu})`:''}. Bigger than H.265 at the same quality. About ${time}.`]
}

// host: {layers, engine, api, project(), runtime(), sources(), sections(), lane(),
//   missing() -> '' | reason, slow() -> bool, folder() -> 'Videos\\Soundstage Clips',
//   busy(bool), say(text), saved(view)}
export function createSaveSheet(host){
  let sheet=null, run=null, layer=null, last={f:0,done:0,left:0}
  const state={preset:'small',picture:'source',caps:null,error:null}
  const isOpen=()=>!!sheet
  function close(){
    if(run) return false
    layer?.close(); layer=null; sheet=null
    return true
  }
  // While saving, Hide puts the sheet away; editing goes on and the Save
  // video button shows the progress (host.progress). Open brings it back.
  function hideRun(){ if(!run) return; const l=layer; layer=null; sheet=null; l?.close(); host.progress(Math.floor(last.f*100)) }
  function newSheet(onEscape){
    sheet=el('div','ei-sheet'); sheet.id='edSaveSheet'
    attrs(sheet,{role:'dialog','aria-modal':'true','aria-labelledby':'edSaveT'})
    layer=host.layers.openSheet(sheet,{onEscape})
    return sheet
  }
  async function open(){
    if(sheet) return
    if(run){ newSheet(()=>hideRun()); progressView(last.f,last.done,last.left); return }
    const p=host.project()
    newSheet(()=>{ if(run) hideRun(); else close() })
    const h=el('h2','',`Save ${p.title}`); h.id='edSaveT'
    sheet.append(el('div','ei-sheet__hd',h,closeButton()),el('div','ei-sheet__bd',el('p','oa-hint','Checking what this PC can save…')),el('div','ei-sheet__ft',el('small','','Your recordings stay as they are.')))
    sheet.querySelector('#edSaveClose')?.focus()
    const pic=picture(host.sources(),'source')
    try { state.caps=await host.engine.probe({w:pic.w,h:pic.h,fps:pic.fps,codecs:codecStrings(pic.w,pic.h,pic.fps)}) }
    catch { state.caps={} }
    if(!sheet) return
    state.error=null
    render({focus:true})
  }
  function closeButton(){
    const b=button('oa-icbtn','Close (Esc)',icon('x')); b.id='edSaveClose'
    b.addEventListener('click',()=>close())
    return b
  }
  function render({focus=false}={}){
    if(!sheet || run) return
    const p=host.project(), runtime=host.runtime()
    const pic=picture(host.sources(),state.picture)
    const enc=choose(state.caps,state.preset)
    const est=enc ? estimate(pic,enc,'balanced',runtime) : null
    const h=el('h2','',`Save ${p.title}`); h.id='edSaveT'
    const hd=el('div','ei-sheet__hd',h,closeButton())
    const bd=el('div','ei-sheet__bd')
    // Where it goes
    const ext=enc?.codec==='vp9' ? 'webm' : 'mp4'
    const path=`${host.folder()}${host.sep()}${p.title} (edit).${ext}`
    const change=button('oa-btn oa-btn--sm','','Change…'); change.id='edSaveWhere'
    change.title='Choose the folder and name. Nothing is ever replaced.'
    change.addEventListener('click',()=>void start(pic,enc,est))
    // one line, cut in the middle: the folder ellipsises, the file name stays whole
    const file=`${host.sep()}${p.title} (edit).${ext}`, pathN=el('span','ei-path',el('span','ei-path__head',host.folder()),el('span','ei-path__tail',file))
    pathN.title=path
    bd.append(el('div','',el('p','ei-lbl','Where it goes'),el('div','ei-where',el('span','oa-input',icon('folder'),pathN),change)))
    // Format
    const choices=el('div','ei-choices'); attrs(choices,{role:'radiogroup','aria-label':'Format'})
    for(const [v,title,sub] of [['small','Small files, H.265','Recommended. About a third smaller than H.264 at the same quality.'],['compatible','Plays everywhere, H.264','Opens on any phone, PC or site. Bigger files.']]){
      const on=state.preset===v
      const c=button('ei-choice','',el('span','oa-radio'+(on?' is-on':'')),el('b','',title),el('small','',sub))
      c.removeAttribute('title'); attrs(c,{role:'radio','aria-checked':String(on),tabindex:on?'0':'-1'}); c.dataset.v=v
      c.addEventListener('click',()=>{ if(state.preset!==v){ state.preset=v; render(); sheet.querySelector(`.ei-choice[data-v="${v}"]`)?.focus() } })
      choices.append(c)
    }
    choices.addEventListener('keydown',e=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return
      e.preventDefault(); e.stopPropagation()
      const other=[...choices.children].find(c=>c.getAttribute('aria-checked')!=='true'); other?.click()
    })
    bd.append(el('div','',el('p','ei-lbl','Smaller file'),choices))
    // Picture size + estimate
    const src=picture(host.sources(),'source')
    const sizes=[['source',label(src)]]
    if(src.h>720) sizes.unshift(['720p',`720p`])
    const row=el('div','ei-row2')
    if(sizes.length>1) row.append(el('div','',el('p','ei-lbl','Picture size'),segmented('Picture size',sizes,state.picture,v=>{ state.picture=v; render() }).el))
    else row.append(el('div','',el('p','ei-lbl','Picture size'),el('span','ei-est',label(src))))
    if(est) row.append(el('div','ei-est','About ',el('b','',mb(est.bytes)),` for ${mss(runtime)}`))
    bd.append(row)
    // Encoder line (real probe)
    if(enc) bd.append(el('div','ei-enc',icon('cpu'),el('span','',...encoderLine(enc,state.caps,est))))
    else bd.append(el('div','ei-note is-attn',icon('circle-alert'),el('span','',el('b','',"This PC can't save video here. "),'Soundstage found no video encoder it can use.')))
    if(pic.mixed) bd.append(el('div','ei-note',icon('info'),el('span','',`Your clips come in different sizes. The movie saves as ${label(pic)}.`)))
    if(host.slow()) bd.append(el('div','ei-note',icon('info'),el('span','','One clip plays backwards or slowed down, so saving takes a little longer.')))
    if(state.error) bd.append(el('div','ei-note is-attn',icon('circle-alert'),el('span','',...state.error)))
    const missing=host.missing()
    if(missing) bd.append(el('div','ei-note is-attn',icon('circle-alert'),el('span','',missing)))
    // Footer
    const cancel=button('oa-btn','','Cancel'); cancel.addEventListener('click',()=>close())
    const go=button('oa-btn oa-btn--primary','',icon('download'),'Save'); go.id='edSaveGo'
    go.removeAttribute('title')
    const blocked=!enc || !runtime || !!missing
    if(blocked){ go.setAttribute('aria-disabled','true'); go.title=missing || (!runtime ? 'Add a clip first' : "This PC can't save video here") }
    go.addEventListener('click',()=>{ if(!blocked) void start(pic,enc,est) })
    const ft=el('div','ei-sheet__ft',el('small','','Your recordings stay as they are.'),cancel,go)
    sheet.replaceChildren(hd,bd,ft)
    if(focus || !sheet.contains(document.activeElement)) (blocked ? cancel : sheet.querySelector('.ei-choice[aria-checked=true]') || go).focus({preventScroll:true})
  }

  // ---- the export run ----
  async function start(pic,enc,est){
    if(run || !enc || !est) return
    if(host.missing()) return
    const p=host.project()
    const container=enc.codec==='vp9' ? 'webm' : 'mp4'
    const plan={clips:host.sections(),lane:host.lane(),container,
      video:{codec:enc.codec,string:codecStrings(pic.w,pic.h,pic.fps)[enc.codec],hw:enc.hw,bitrate:est.video,w:pic.w,h:pic.h,fps:pic.fps},
      audio:{codec:container==='mp4'?'aac':'opus',bitrate:est.audio}}
    // The OS Save dialog opens in the clips folder (needs this click), then
    // the engine streams into the private .part next to the destination.
    const begin=await host.api.media('export.begin',{suggestedName:p.title,kind:container})
    if(!sheet){ if(begin?.id) await host.api.media('export.abort',begin.id); return }
    if(begin?.cancelled) return
    if(begin?.error || !begin?.id){ state.error=[begin?.error || 'Couldn’t start saving.']; return render() }
    state.error=null
    run={exportId:begin.id,name:begin.name,enc,cancelled:false,job:null,title:p.title,runtime:host.runtime(),pic}
    host.busy(true)
    progressView(0,0,est.seconds)
    const job=host.engine.export(plan,begin.id,v=>{
      const f=v.total ? Math.min(1,v.done/v.total) : 0
      const left=f>0.02 && v.elapsed ? (v.elapsed/f)*(1-f) : est.seconds
      progressView(f,v.done||0,left)
    })
    run.job=job
    let result=null, failure=null
    try { result=await job } catch(err) { failure=err }
    const r=run
    // A failure while the sheet is hidden brings it back with the reason.
    const reopen=()=>{ if(!sheet && host.isOpen()){ newSheet(()=>close()) } if(sheet) render({focus:true}) }
    if(failure || r.cancelled){
      await host.api.media('export.abort',r.exportId)
      run=null; host.busy(false)
      if(r.cancelled || failure?.cancelled){ host.say('Saving stopped. Nothing was saved.'); if(sheet) render({focus:true}); return }
      state.error=failure.gpu ? [el('b','','Your graphics card stopped encoding.'),' Nothing was saved. Choose Plays everywhere, H.264, or try again.'] : [`Couldn’t save: ${failure.message}`]
      reopen()
      return
    }
    const done=await host.api.media('export.commit',r.exportId)
    run=null; host.busy(false)
    if(done?.error){ state.error=[`Couldn’t save: ${done.error}`]; reopen(); return }
    layer?.close(); layer=null; sheet=null
    host.saved({name:done.name,size:done.size,handle:done.handle,runtime:result?.runtime ?? r.runtime,seconds:result?.seconds ?? 0,codec:enc.codec,where:enc.where,title:r.title})
  }
  function progressView(f,doneSec,leftSec){
    if(!run) return
    last={f,done:doneSec,left:leftSec}
    host.progress(Math.floor(f*100))
    if(!sheet) return
    let bar=sheet.querySelector('#edSaveBar')
    if(!bar){
      const h=el('h2','',`Saving ${run.title}`); h.id='edSaveT'
      const fill=el('i','')
      bar=el('div','ei-progress',el('div','oa-load',fill),el('p','',el('b',''),el('span',''),el('span','')))
      bar.id='edSaveBar'
      attrs(bar,{role:'progressbar','aria-valuemin':'0','aria-valuemax':'100','aria-label':`Saving ${run.title}`})
      const encLine=el('div','ei-enc',icon('cpu'),el('span','',`${encoderTitle(run.enc)}, ${label(run.pic)} into ${host.folder()}. You can keep editing; changes after this point aren't in this file.`))
      const cancel=button('oa-btn','','Cancel'); cancel.id='edSaveCancel'
      cancel.addEventListener('click',()=>stop())
      const hideB=button('oa-btn','','Hide'); hideB.id='edSaveHide'; hideB.title='Keep editing while it saves'
      hideB.addEventListener('click',()=>hideRun())
      sheet.replaceChildren(el('div','ei-sheet__hd',h),el('div','ei-sheet__bd',bar,encLine),el('div','ei-sheet__ft',el('small','','Cancel leaves nothing behind.'),cancel,hideB))
      hideB.focus({preventScroll:true})
    }
    const pct=Math.floor(f*100)
    bar.querySelector('.oa-load>i').style.setProperty('--p',`${pct}%`)
    bar.setAttribute('aria-valuenow',String(pct))
    bar.setAttribute('aria-valuetext',`${pct} percent, about ${mss(leftSec)} left`)
    const [b,s1,s2]=bar.querySelector('p').children
    b.textContent=`${pct}%`; s1.textContent=`${mss(doneSec)} of ${mss(run.runtime)} done`; s2.textContent=`About ${mss(leftSec)} left`
  }
  function stop(){
    if(!run) return
    run.cancelled=true
    sheet?.querySelector('#edSaveCancel')?.setAttribute('aria-disabled','true')
    host.engine.cancel(run.job?.id)
  }
  return {open,close,isOpen,stop,get running(){ return !!run },get title(){ return run?.title ?? '' },refresh(){ if(sheet && !run) render() }}
}
