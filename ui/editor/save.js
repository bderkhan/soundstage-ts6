// Save sheet (contract §6): where it goes, quality, picture size, the encoder
// line that says what THIS PC will really use, and the export run with a
// determinate bar and a live Cancel.
//
// H1 ladder (plan addendum 026b B1.5), probed with VideoEncoder.isConfigSupported
// on every sheet open:
//   "Small files" (default): H.265 on the GPU (prefer-hardware) -> AV1 on the
//     GPU -> AV1 on the processor -> VP9 on the processor (WebM).
//   "Plays everywhere": H.264, on the GPU when offered, else the processor.
// Chromium has no software H.265 encoder, so a CPU-only PC (every Linux PC
// today) never claims H.265.
import {icon} from './icons.js'
import {mss} from './model.js'

const LINUX=/linux/i.test(navigator.userAgentData?.platform || navigator.platform || '')
// Megabits per second at 1080p30 for H.265; other codecs and sizes scale from it.
const QUALITY={small:2.5,balanced:4,best:6}
const CODEC_FACTOR={hevc:1,av1:1.3,vp9:1.5,avc:1.5}
// Real-time multiples at 1080p30 (plan §3.4 / B1.2, this host's CPU; GPU from NVENC stand-in).
const SPEED={'hevc:gpu':6,'av1:gpu':5,'av1:cpu':2.4,'vp9:cpu':2.6,'avc:gpu':5,'avc:cpu':3}
const PICTURES=[['source','Like recordings'],['1080p','1080p'],['720p','720p']]

export const mb=bytes=>bytes>=1e9 ? `${(bytes/1e9).toFixed(bytes<1e10?1:0)} GB` : bytes>=1e6 ? `${(bytes/1e6).toFixed(bytes<1e7?1:0)} MB` : `${Math.max(1,Math.round(bytes/1e3))} KB`
function about(seconds){ const s=Math.max(1,Math.round(seconds)); return s<60 ? `${s} s` : mss(s) }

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
const NAMES={hevc:'H.265',av1:'AV1',vp9:'VP9',avc:'H.264'}
export function encoderTitle(enc){ return `${NAMES[enc.codec]} on ${enc.where==='gpu'?'your graphics card':'the processor'}` }
// The encoder line, exact copy of contract §6.2 where it applies.
function encoderLine(enc,caps,est){
  const gpu=caps.gpu || 'Your graphics card'
  const time=about(est.seconds)
  if(enc.codec==='hevc') return `${gpu}, about ${time}. Plays on phones, Windows and Mac. Anyone whose PC can't play H.265 in Soundstage can still save it.`
  if(enc.codec==='av1' && enc.where==='gpu') return `${gpu} can't encode H.265 here, so this saves as AV1: about the same size. Older phones may not play it.`
  if(enc.codec==='av1') return LINUX ? `Soundstage on Linux can't encode H.265, so this saves as AV1 on the processor: about the same size, about ${time} to finish. Older phones may not play it.`
    : `This PC can't encode H.265 or AV1 on its graphics card. AV1 on the processor keeps the file small but takes longer: about ${time}.`
  if(enc.codec==='vp9') return LINUX ? `Soundstage on Linux can't encode H.265, so this saves as VP9: a little bigger, about ${time} to finish. Plays in browsers, Android and most players.`
    : `This PC can't encode H.265 or AV1 on its graphics card. VP9 is a little bigger and takes longer: about ${time}.`
  return `You chose "Plays everywhere". Bigger than H.265 at the same quality, about ${mb(est.bytes)}.`
}

const el=(tag,cls,...kids)=>{ const n=document.createElement(tag); if(cls) n.className=cls; for(const k of kids) if(k!==null && k!==undefined && k!==false) n.append(k); return n }
function seg(name,items,value,onpick){
  const g=el('span','oa-seg'); g.setAttribute('role','radiogroup'); g.setAttribute('aria-label',name)
  const set=v=>{ for(const r of g.children){ const on=r.dataset.v===v; r.setAttribute('aria-checked',String(on)); r.tabIndex=on?0:-1 } }
  for(const [v,text] of items){
    const r=el('span','',text); r.setAttribute('role','radio'); r.dataset.v=v
    r.onclick=()=>{ set(v); onpick(v) }
    g.append(r)
  }
  g.onkeydown=e=>{
    const list=[...g.children], at=list.indexOf(document.activeElement)
    const d={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key]
    if(at<0 || !d) return
    e.preventDefault(); e.stopPropagation()
    const n=list[(at+d+list.length)%list.length]; n.click(); n.focus()
  }
  set(value)
  return g
}

// host: {root (the .ed-app), engine, api, project(), sources(), title(), plan(picture,enc), connected(), say(text), toast(view)}
export function createSaveSheet(host){
  let modal=null, run=null, opener=null
  const state={quality:'balanced',preset:'small',picture:'source',caps:null}
  const isOpen=()=>!!modal

  function close(){
    if(run) return
    modal?.remove(); modal=null
    host.closed?.()
    opener?.isConnected && opener.focus()
  }
  async function open(from){
    if(modal || run) return
    opener=from || document.activeElement
    host.root.querySelector('.ed-toast')?.remove()
    const p=host.project()
    modal=el('div','ed-modal'); modal.id='edSaveModal'
    const dim=el('div','ed-dim'); dim.onclick=()=>close()
    const sheet=el('div','ed-save oa-enter'); sheet.id='edSaveSheet'
    sheet.setAttribute('role','dialog'); sheet.setAttribute('aria-modal','true'); sheet.setAttribute('aria-labelledby','edSaveT')
    modal.append(dim,sheet)
    host.root.append(modal)
    sheet.append(el('div','ed-save__hd',el('h2','',`Save ${p.title}`),el('b','ed-runtime',mss(host.runtime())),closeButton()))
    sheet.lastChild.firstChild.id='edSaveT'
    sheet.append(el('p','oa-hint','Checking what this PC can encode…'))
    const pic=picture(host.sources(),state.picture)
    try { state.caps=await host.engine.probe({w:pic.w,h:pic.h,fps:pic.fps,codecs:codecStrings(pic.w,pic.h,pic.fps)}) }
    catch { state.caps={} }
    if(!modal) return
    render()
  }
  function closeButton(){
    const b=el('button','oa-icbtn',icon('x')); b.type='button'; b.id='edSaveClose'; b.setAttribute('aria-label','Close (Esc)'); b.onclick=()=>close()
    return b
  }
  function render(){
    const sheet=modal.querySelector('.ed-save'), p=host.project(), runtime=host.runtime()
    const pic=picture(host.sources(),state.picture)
    const enc=choose(state.caps,state.preset)
    const est=enc ? estimate(pic,enc,state.quality,runtime) : null
    const kids=[]
    const hd=el('div','ed-save__hd',el('h2','',`Save ${p.title}`),el('b','ed-runtime',mss(runtime)),closeButton()); hd.firstChild.id='edSaveT'
    kids.push(hd)
    const where=el('div','ed-grp',el('h3','','Where it goes'))
    const pc=el('div','ed-opt',el('span','oa-check',icon('check')),el('b','','Save to this PC'),el('em',''),el('small','','You choose the folder next. Existing files are never replaced.'))
    pc.setAttribute('role','checkbox'); pc.setAttribute('aria-checked','true'); pc.setAttribute('aria-readonly','true'); pc.title='Always saved to this PC'
    where.append(pc)
    kids.push(where)
    const q=el('div','ed-grp',el('h3','','Quality'))
    const hint=el('span','oa-hint')
    if(est){ hint.append('About ',el('b','',mb(est.bytes)),`, ${label(pic)}${state.picture==='source' && !pic.mixed ? ' like your recordings' : ''}`) }
    q.append(el('div','ed-q',seg('Quality',[['small','Smaller file'],['balanced','Balanced'],['best','Best']],state.quality,v=>{ state.quality=v; render() }),hint))
    kids.push(q)
    const sizes=PICTURES.filter(([v])=>v==='source' || picture(host.sources(),'source').h>Number.parseInt(v))
    if(sizes.length>1){
      const s=el('div','ed-grp',el('h3','','Picture'))
      s.append(el('div','ed-q',seg('Picture size',sizes,state.picture,v=>{ state.picture=v; render() })))
      kids.push(s)
    }
    if(pic.mixed){
      const top=pic.vids.reduce((a,v)=>v.video.h>a.video.h?v:a)
      const others=[...new Set(pic.vids.filter(v=>v.video.h!==top.video.h || Math.round(v.video.fps)!==Math.round(top.video.fps)).map(v=>label({h:v.video.h,fps:Math.round(v.video.fps)})))]
      kids.push(el('div','oa-note',icon('info'),el('span','',`Sections come from ${label({h:top.video.h,fps:Math.round(top.video.fps)})} and ${others.join(', ')} recordings. The montage saves as ${label(pic)}; ${pic.h>Math.min(...pic.vids.map(v=>v.video.h)) ? 'smaller parts are scaled up' : 'each part keeps its picture'}.`)))
    }
    const encRow=el('div','ed-enc')
    encRow.id='edEnc'
    if(enc){
      encRow.append(icon('cpu'),el('b','',encoderTitle(enc)),el('span','',encoderLine(enc,state.caps,est)))
      encRow.dataset.codec=enc.codec; encRow.dataset.where=enc.where
    } else encRow.append(icon('circle-alert'),el('b','','This PC can’t encode video here'),el('span','','Soundstage found no video encoder it can use. Nothing can be saved on this PC.'))
    const fmt=el('button','oa-btn oa-btn--quiet oa-btn--sm','Format',icon('chevron-down')); fmt.type='button'; fmt.id='edFormat'
    fmt.setAttribute('aria-expanded',String(!!state.formatOpen)); fmt.setAttribute('aria-controls','edFormatList')
    fmt.onclick=()=>{ state.formatOpen=!state.formatOpen; render(); modal.querySelector('#edFormat')?.focus() }
    encRow.append(fmt)
    kids.push(encRow)
    if(state.formatOpen){
      const g=el('div','ed-grp'); g.id='edFormatList'; g.setAttribute('role','radiogroup'); g.setAttribute('aria-label','Format')
      for(const [v,title,sub] of [['small','Small files, H.265 (recommended)','H.265 where your graphics card can, otherwise AV1. Same quality in about a third less space than H.264.'],['compatible','Plays everywhere, H.264','Opens on any phone, PC or site. Bigger files.']]){
        const o=el('div','ed-opt',el('span','oa-radio'),el('b','',title),el('em',''),el('small','',sub))
        o.setAttribute('role','radio'); o.setAttribute('aria-checked',String(state.preset===v)); o.tabIndex=state.preset===v?0:-1; o.dataset.v=v
        o.onclick=()=>{ state.preset=v; state.formatOpen=false; render(); modal.querySelector('#edFormat')?.focus() }
        o.onkeydown=e=>{ if(e.key===' '||e.key==='Enter'){ e.preventDefault(); o.click() } }
        g.append(o)
      }
      kids.push(g)
    }
    if(state.error) kids.push(el('div','oa-note',icon('circle-alert'),el('span','',...state.error)))
    const missing=host.missing()
    if(missing) kids.push(el('div','oa-note',icon('circle-alert'),el('span','',missing)))
    const cancel=el('button','oa-btn','Cancel'); cancel.type='button'; cancel.onclick=()=>close()
    const go=el('button','oa-btn oa-btn--primary',icon('download'),'Save'); go.type='button'; go.id='edSaveGo'
    go.disabled=!enc || !runtime || !!missing
    go.onclick=()=>void start(pic,enc,est)
    kids.push(el('div','ed-save__acts',el('span','oa-hint','Your recordings stay as they are.'),cancel,go))
    sheet.replaceChildren(...kids)
    if(!sheet.contains(document.activeElement)) go.disabled ? cancel.focus() : go.focus()
  }

  // ---- the export run ----
  async function start(pic,enc,est){
    if(run) return
    const p=host.project()
    const container=enc.codec==='vp9' ? 'webm' : 'mp4'
    const plan={clips:host.sections(),lane:host.lane?.() ?? [],container,
      video:{codec:enc.codec,string:codecStrings(pic.w,pic.h,pic.fps)[enc.codec],hw:enc.hw,bitrate:est.video,w:pic.w,h:pic.h,fps:pic.fps},
      audio:{codec:container==='mp4'?'aac':'opus',bitrate:est.audio}}
    // Save dialog first (needs this click), then the engine streams into the .part.
    const begin=await host.api.media('export.begin',{suggestedName:p.title,kind:container})
    if(!modal) { if(begin?.id) await host.api.media('export.abort',begin.id); return }
    if(begin?.cancelled) return
    if(begin?.error || !begin?.id){ state.error=[begin?.error || 'Couldn’t start saving.']; return render() }
    state.error=null
    run={exportId:begin.id,name:begin.name,enc,cancelled:false,job:null,started:performance.now()}
    host.busy(true)
    progressView(0,'Starting')
    const job=host.engine.export(plan,begin.id,v=>{
      const f=v.total ? Math.min(1,v.done/v.total) : 0
      const left=f>0.02 ? (v.elapsed/f)*(1-f) : est.seconds
      progressView(f,`${encoderTitle(enc)}, about ${about(left)} left`)
    })
    run.job=job
    let result=null, failure=null
    try { result=await job } catch(err) { failure=err }
    const r=run
    if(failure || r.cancelled){
      await host.api.media('export.abort',r.exportId)
      run=null; host.busy(false)
      if(r.cancelled || failure?.cancelled){ host.say('Saving cancelled. Nothing was saved.'); render(); return }
      state.error=failure.gpu ? [el('b','','Your graphics card stopped encoding.'),' Nothing was saved. Choose Plays everywhere under Format, or try again.'] : [`Couldn’t save: ${failure.message}`]
      return render()
    }
    const done=await host.api.media('export.commit',r.exportId)
    run=null; host.busy(false)
    if(done?.error){ state.error=[done.error]; return render() }
    modal?.remove(); modal=null
    host.closed?.()
    host.saved({name:done.name,size:done.size,handle:done.handle,runtime:result.runtime,seconds:result.seconds,codec:enc.codec,where:enc.where})
  }
  function progressView(f,text){
    const sheet=modal?.querySelector('.ed-save')
    if(!sheet) return
    let bar=sheet.querySelector('#edSaveBar')
    if(!bar){
      const p=host.project()
      const i=el('i'); i.style.width='100%'; i.style.transformOrigin='left center'; i.style.transform='scaleX(0)'
      bar=el('div','oa-load',i); bar.id='edSaveBar'; bar.setAttribute('role','progressbar'); bar.setAttribute('aria-label',`Saving ${p.title}`)
      bar.setAttribute('aria-valuemin','0'); bar.setAttribute('aria-valuemax','100')
      const cancel=el('button','oa-btn oa-btn--sm','Cancel'); cancel.type='button'; cancel.id='edSaveCancel'
      cancel.onclick=()=>{ if(!run) return; run.cancelled=true; cancel.disabled=true; host.engine.cancel(run.job?.id) }
      const hd=el('div','ed-save__hd',el('h2','',`Saving ${p.title}`),el('b','ed-runtime','0%')); hd.firstChild.id='edSaveT'
      sheet.replaceChildren(hd,bar,el('div','ed-save__acts',el('span','oa-hint',''),cancel))
      cancel.focus()
    }
    const pct=Math.floor(f*100)
    bar.firstChild.style.transform=`scaleX(${f})`
    bar.setAttribute('aria-valuenow',String(pct))
    sheet.querySelector('.ed-runtime').textContent=`${pct}%`
    sheet.querySelector('.ed-save__acts .oa-hint').textContent=text
  }
  return {
    open, close, isOpen, get running(){ return !!run },
    cancel(){ if(run){ run.cancelled=true; host.engine.cancel(run.job?.id) } },
    key(e){
      if(e.key==='Escape'){ e.preventDefault(); if(state.formatOpen){ state.formatOpen=false; render() } else close(); return true }
      if(e.key==='Tab' && modal){ // keep focus inside the sheet
        const f=[...modal.querySelectorAll('button:not(:disabled),[tabindex="0"]')].filter(n=>n.checkVisibility())
        if(!f.length) return true
        const i=f.indexOf(document.activeElement)
        if(e.shiftKey && i<=0){ e.preventDefault(); f.at(-1).focus() } else if(!e.shiftKey && i===f.length-1){ e.preventDefault(); f[0].focus() }
        return true
      }
      return false
    },
  }
}
