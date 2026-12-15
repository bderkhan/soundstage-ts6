// The one viewer (contract E1, §4.3): no Source/Program modes. It shows the
// movie, or a clip from the browser "as recorded" (click a tile), and for a
// moment whatever you point at (skimming) or trim (the edge frame). A plain
// line (#edWhat) says which. The clip bar above it (#edAdj) holds the
// selected clip's settings; the scrub row appears only for a browser clip.
import {icon,retarget} from './icons.js'
import {attrs,button,caret,el,grab,hide,lbl,mb,mss,pct,setText,slider,speedText,tc} from './dom.js'
import {createPlayer} from './preview.js'
import {clipLength} from './retime.js'
import * as T from './timeline-ops.js'
import {isFreezeClip} from './timeline.js'

export function createViewer(ctx){
  // ---------------- DOM ----------------
  const sec=el('section','ei-view'); sec.id='edViewer'; sec.setAttribute('aria-label','Viewer')
  const adj=el('div','ei-adj'); adj.id='edAdj'; attrs(adj,{role:'toolbar','aria-label':'Selection'})
  const canvas=el('canvas',''); canvas.width=1280; canvas.height=720; canvas.setAttribute('aria-hidden','true')
  const shot=el('img','ei-shot'); shot.alt=''; shot.hidden=true
  const msg=el('div','ei-screen__msg')
  const screen=el('div','ei-screen',canvas,shot,msg); screen.id='edScreen'
  const stage=el('div','ei-stage',screen)
  // scrub row (browser clip only)
  const sFrom=el('span','','0:00'), sTo=el('span','','0:00')
  const sPlayed=el('i',''), sRange=el('u',''), sKnob=el('b','')
  const sTrk=el('span','ei-scrub__trk',sPlayed,sRange,sKnob); attrs(sTrk,{role:'slider',tabindex:'0','aria-label':'Position in the recording'})
  const scrub=el('div','ei-scrub',sFrom,sTrk,sTo); scrub.id='edScrub'; scrub.hidden=true
  // transport
  const play=el('button','ei-play',icon('play')); play.type='button'; play.id='edPlay'
  const tcNow=el('span',''), tcAll=el('small','')
  const tcN=el('span','ei-tc',tcNow,' ',tcAll); tcN.id='edTc'
  const what=el('span','ei-what'); what.id='edWhat'
  const muteB=button('oa-icbtn','Preview volume. Click to mute',icon('volume-2'))
  const vol=slider({label:'Preview volume (not saved into the movie)',value:ctx.prefs.previewVolume ?? 0.8,onInput:(v,{done})=>{ player.setVolume(muted?0:v); if(done) ctx.savePrefs({previewVolume:v}) }})
  const full=button('oa-icbtn','Full screen (F)',icon('maximize')); full.id='edFull'
  const tp=el('div','ei-tp',play,tcN,what,el('span','ei-tp__sp'),el('span','ei-vol',muteB,vol.el),full)
  sec.append(adj,stage,scrub,tp)

  // ---------------- state ----------------
  let mode='movie'          // 'movie' | 'clip'
  let clip=null             // {rec, t}
  let overlay=null          // {kind:'skim'|'trim'|'movie-skim', what:[...nodes]}
  let loadedKey='', shuttle=null, muted=false, barKey=''
  const player=createPlayer({canvas,
    onTime:t=>{ if(mode==='movie') ctx.onPlayTime(t); else if(clip){ clip.t=t; paintScrub(); paintTc() } },
    onSegment:()=>{},
    onEnd:()=>{ paintPlay(); if(mode==='movie') ctx.onPlayTime(player.total); },
    onError:err=>{ ctx.say(`Playback stopped: ${err?.message||err}`); paintPlay() }})
  player.setVolume(vol.value)

  // ---------------- loading ----------------
  async function load(){
    if(mode==='clip'){
      const key=`clip:${clip.rec.handle}`
      if(key===loadedKey) return true
      const m=await ctx.mediaOf(clip.rec).catch(()=>null)
      if(!m || mode!=='clip' || clip?.rec.handle!==key.slice(5)) return false
      player.load([{media:m,in:0,out:clip.rec.meta.duration,start:0,fps:clip.rec.meta.video?.fps||30}])
      loadedKey=key
      return true
    }
    const key=ctx.movieKey()
    if(key===loadedKey) return true
    const segs=await ctx.movieSegments()
    if(mode!=='movie') return false
    if(!segs?.length){ loadedKey=''; player.load([]); player.blank(); return false }
    player.load(segs,{lane:await ctx.movieLane()})
    loadedKey=key
    return true
  }
  const timeNow=()=>mode==='movie' ? ctx.playhead : clip?.t ?? 0
  const totalNow=()=>mode==='movie' ? T.layout(ctx.project?.clips ?? []).total : clip?.rec.meta?.duration ?? 0
  async function show(at=timeNow()){
    if(!(await load())) { paintMsg(); return }
    player.show(at)
    paintMsg()
  }
  function invalidate(){ loadedKey='' }

  // ---------------- what is showing ----------------
  function toMovie({show:doShow=true}={}){
    if(mode==='movie') return
    stop()
    mode='movie'; clip=null; overlay=null; shot.hidden=true
    ctx.viewChanged()
    render()
    if(doShow) void show()
  }
  async function showClip(rec,{t=0,playNow=false}={}){
    stop()
    if(!rec.meta) await ctx.analyse(rec)
    if(!rec.meta) return
    mode='clip'; clip={rec,t:Math.min(Math.max(t,0),rec.meta.duration)}
    overlay=null; shot.hidden=true
    ctx.viewChanged()
    render()
    if(playNow) await togglePlay(); else await show(clip.t)
  }
  // Skim / trim / movie-skim: a picture over the viewer for a moment.
  let overlayTok=0
  function showOverlay(urlPromise,whatNodes,kind='skim'){
    const tok=++overlayTok
    overlay={kind,what:whatNodes}
    paintWhat(); paintMsg()
    Promise.resolve(urlPromise).then(url=>{ if(tok!==overlayTok || !overlay) return; if(url){ if(shot.src!==url) shot.src=url; shot.hidden=false; paintMsg() } })
  }
  function clearOverlay(){ if(!overlay) return; overlayTok++; overlay=null; shot.hidden=true; paintWhat(); paintMsg() }

  // ---------------- transport ----------------
  async function togglePlay(){
    if(shuttle) return stop()
    clearOverlay()
    if(player.playing){ player.pause(); paintPlay(); return }
    if(mode==='movie' && !ctx.project?.clips.length) return
    if(!(await load())) return
    let at=timeNow()
    if(at>=player.total-0.01) at=0
    await player.play(at)
    paintPlay()
  }
  function stop(){
    if(shuttle){ clearInterval(shuttle.timer); shuttle=null }
    if(player.playing) player.pause()
    paintPlay()
  }
  // J / K / L: back / stop / forward; again for 2x, 4x (silent away from 1x).
  async function shuttleBy(dir){
    if(dir===0) return stop()
    const now=shuttle ? shuttle.rate : player.playing ? 1 : 0
    const rate=dir>0 ? (now>0 ? Math.min(now*2,4) : 1) : (now<0 ? Math.max(now*2,-4) : -1)
    stop()
    if(rate===1) return togglePlay()
    if(!(await load())) return
    shuttle={rate,timer:setInterval(()=>{
      const t=timeNow()+rate*0.1, end=totalNow()
      if(t<=0 || t>=end){ stop(); return }
      seek(t)
    },100)}
    ctx.say(`${dir<0?'Back':'Forward'} ${Math.abs(rate)} times.`)
    paintPlay()
  }
  function seek(t){
    t=Math.min(Math.max(t,0),totalNow())
    if(mode==='movie') ctx.setPlayhead(t,{show:true})
    else if(clip){ clip.t=t; paintScrub(); paintTc(); void show(t) }
  }
  function step(frames){
    stop()
    const fps=mode==='clip' ? clip?.rec.meta?.video?.fps || 30 : ctx.fpsAt(ctx.playhead)
    seek(timeNow()+frames/fps)
  }

  // ---------------- painting ----------------
  function render(){ paintBar(); paintWhat(); paintTc(); paintScrub(); paintPlay(); paintMsg() }
  function paintPlay(){
    const on=player.playing || !!shuttle
    retarget(play.firstChild,on?'pause':'play')
    const empty=mode==='movie' && !ctx.project?.clips.length
    play.setAttribute('aria-disabled',String(empty))
    const l=on ? 'Pause (Space)' : empty ? 'Play (Space). Add a clip first' : 'Play (Space). J K L to shuttle'
    play.setAttribute('aria-label',l); play.title=l
  }
  function paintTc(){ setText(tcNow,tc(timeNow())); setText(tcAll,`/ ${tc(totalNow())}`) }
  function paintWhat(){
    let kids
    if(overlay) kids=overlay.what
    else if(mode==='clip' && clip){
      const add=button('oa-btn oa-btn--sm','',icon('plus'),'Add to movie'); add.id='edAddToMovie'; add.title='Add to movie (E). Insert at playhead (W)'
      add.addEventListener('click',()=>ctx.addFromBrowser(clip.rec,'end'))
      kids=[el('span','',clip.rec.label,lbl(', as recorded')),add]
    } else kids=[el('span','','Movie')]
    const key=kids.map(k=>k.textContent).join('|')
    if(what.dataset.key===key) return
    what.dataset.key=key
    what.replaceChildren(...kids)
  }
  function paintScrub(){
    const on=mode==='clip' && !!clip?.rec.meta
    hide(scrub,!on)
    if(!on) return
    const D=clip.rec.meta.duration, f=D ? clip.t/D : 0
    setText(sTo,mss(D)); pct(sPlayed,'--p',f); pct(sKnob,'--p',f)
    const r=ctx.rangeOf(clip.rec)
    hide(sRange,!r)
    if(r){ pct(sRange,'--a',r.a/D); pct(sRange,'--w',(r.b-r.a)/D) }
    sTrk.setAttribute('aria-valuetext',`${mss(clip.t)} of ${mss(D)}${r?`, ${mss(r.b-r.a)} picked`:''}`)
  }
  function paintMsg(){
    const empty=mode==='movie' && !ctx.project?.clips.length && !overlay
    const kids=[]
    if(empty) kids.push(icon('monitor-play'),el('b','','Point at a clip to preview it'),el('span','','Click it to watch the whole recording. Drag it down to start your movie.'))
    else if(mode==='clip' && clip && clip.rec.meta?.video && !clip.rec.meta.video.decodable && !overlay) kids.push(icon('circle-alert'),el('b','',"This PC can't show this video's pictures"),el('span','','Its sound still plays and it can still go in your movie.'))
    hide(msg,!kids.length)
    if(msg.childElementCount!==kids.length || kids.length && msg.textContent!==kids.map(k=>k.textContent).join('')) msg.replaceChildren(...kids)
    canvas.hidden=empty
  }
  // The clip bar: the selected movie clip, the browser clip, or a hint.
  function paintBar(){
    const p=ctx.project, sel=ctx.sel
    let key, build
    if(mode==='clip' && clip){
      const m=clip.rec.meta, v=m?.video
      const facts=[mss(m?.duration||0),v ? `${v.h}p${Math.round(v.fps)}` : 'Sound only',mb(clip.rec.size)].join(' · ')
      key=`b|${clip.rec.handle}|${facts}|${clip.rec.lib}`
      build=()=>{
        const kids=[el('span','ei-adj__name',el('span','',clip.rec.label),el('small','',facts)),el('span','ei-adj__sp')]
        if(clip.rec.revealable){ const b=button('oa-icbtn','Show in folder',icon('folder-open')); b.addEventListener('click',()=>ctx.reveal(clip.rec)); kids.push(b) }
        adj.setAttribute('aria-label','Clip in the browser')
        return kids
      }
    } else if(sel?.kind==='clip' && p?.clips.some(c=>c.id===sel.id)){
      const c=p.clips.find(x=>x.id===sel.id), name=ctx.nameOf(c), len=clipLength(c), missing=ctx.isMissing(c)
      const s=ctx.sourceOf(c), freeze=isFreezeClip(c), silent=!s?.audio || freeze
      key=['c',c.id,name,mss(len),c.speed,c.volume,c.mute,c.audioDetached,missing,silent,freeze && c.freeze.dur,ctx.popKey()].join('|')
      build=()=>{
        // A freeze frame: one held picture, silent; its edges set the hold.
        if(freeze){
          adj.setAttribute('aria-label','Selected clip: freeze frame')
          const split=button('oa-icbtn','Split at playhead (Ctrl+B)',icon('scissors')); split.addEventListener('click',()=>ctx.act.splitAtPlayhead())
          const del=button('oa-icbtn','Delete (Del)',icon('trash-2')); del.addEventListener('click',()=>ctx.act.del())
          return [el('span','ei-adj__name',el('span','','Freeze frame'),el('small','',`holds ${c.freeze.dur.toFixed(1)} s`)),el('span','ei-adj__hint','Drag its edges to hold it longer or shorter.'),el('span','ei-adj__sp'),split,del]
        }
        adj.setAttribute('aria-label',`Selected clip: ${name}`)
        const kids=[el('span','ei-adj__name',el('span','',name),el('small','',mss(len)))]
        if(missing){
          const f=button('oa-btn oa-btn--sm','',icon('folder-open'),'Find file…'); f.id='edFind'
          f.addEventListener('click',()=>ctx.findFile(c))
          kids.push(f)
        } else {
          const sIcon=c.speed<1 ? 'turtle' : c.speed>1 ? 'rabbit' : 'gauge'
          const sp=button('ei-tool','',icon(sIcon),lbl('Speed'),el('b','',speedText(c.speed)),caret('chevron-down')); sp.id='edSpeedBtn'
          attrs(sp,{'aria-haspopup':'dialog','aria-expanded':String(ctx.popKey()===`speed:${c.id}`),title:'Speed (Ctrl+R)','aria-label':`Speed, ${speedText(c.speed)}`})
          sp.addEventListener('click',()=>ctx.openSpeed(c.id,sp))
          kids.push(sp)
          if(!silent){
            const vb=button('ei-tool','',icon(c.mute||c.audioDetached?'volume-x':'volume-2'),lbl('Volume'),el('b','',c.audioDetached?'Below':c.mute?'Muted':`${Math.round(c.volume*100)}%`),caret('chevron-down')); vb.id='edVolBtn'
            attrs(vb,{'aria-haspopup':'dialog','aria-expanded':String(ctx.popKey()===`volume:${c.id}`),title:'Volume and fades','aria-label':`Volume, ${c.mute?'muted':`${Math.round(c.volume*100)}%`}`})
            vb.addEventListener('click',()=>ctx.openVolume({kind:'clip',id:c.id},vb))
            if(c.audioDetached) vb.disabled=true
            kids.push(vb)
          }
        }
        kids.push(el('span','ei-adj__sp'))
        const split=button('oa-icbtn','Split at playhead (Ctrl+B)',icon('scissors')); split.addEventListener('click',()=>ctx.act.splitAtPlayhead())
        const det=button('oa-icbtn ei-hide-sm',c.audioDetached?'Attach audio (Ctrl+Alt+B)':'Detach audio (Ctrl+Alt+B)',icon(c.audioDetached?'link':'unlink')); det.addEventListener('click',()=>ctx.act.toggleDetach(c.id))
        if(silent && !c.audioDetached){ det.setAttribute('aria-disabled','true'); det.title='This clip has no sound' }
        const del=button('oa-icbtn','Delete (Del)',icon('trash-2')); del.addEventListener('click',()=>ctx.act.del())
        kids.push(split,det,del)
        return kids
      }
    } else if(sel?.kind==='audio' && p?.audio.some(x=>x.id===sel.id)){
      const x=p.audio.find(a=>a.id===sel.id), owner=p.clips.find(c=>c.id===x.anchor)
      const name=`${owner ? ctx.nameOf(owner) : p.sources.find(s=>s.id===x.src)?.label || 'Clip'} audio`, len=Math.max(0,x.out-x.in)/(x.speed||1)
      key=['a',x.id,name,mss(len),x.volume,x.mute,ctx.popKey()].join('|')
      build=()=>{
        adj.setAttribute('aria-label',`Selected sound: ${name}`)
        const vb=button('ei-tool','',icon(x.mute?'volume-x':'volume-2'),lbl('Volume'),el('b','',x.mute?'Muted':`${Math.round(x.volume*100)}%`),caret('chevron-down')); vb.id='edVolBtn'
        attrs(vb,{'aria-haspopup':'dialog','aria-expanded':String(ctx.popKey()===`volume:${x.id}`),title:'Volume and fades'})
        vb.addEventListener('click',()=>ctx.openVolume({kind:'audio',id:x.id},vb))
        const split=button('oa-icbtn','Split at playhead (Ctrl+B)',icon('scissors')); split.addEventListener('click',()=>ctx.act.splitAtPlayhead())
        const att=button('oa-icbtn ei-hide-sm','Attach audio (Ctrl+Alt+B)',icon('link')); att.addEventListener('click',()=>ctx.act.attach(x.id))
        const del=button('oa-icbtn','Delete (Del)',icon('trash-2')); del.addEventListener('click',()=>ctx.act.del())
        return [el('span','ei-adj__name',el('span','',name),el('small','',mss(len))),vb,el('span','ei-adj__sp'),split,att,del]
      }
    } else {
      key='none'
      build=()=>{ adj.setAttribute('aria-label','Selection'); return [el('span','ei-adj__hint','Click a clip in your movie to change its speed or volume.')] }
    }
    if(key===barKey) return
    barKey=key
    const focusedId=adj.contains(document.activeElement) ? document.activeElement.id : null
    adj.replaceChildren(...build())
    if(focusedId) document.getElementById(focusedId)?.focus({preventScroll:true})
  }

  // ---------------- input ----------------
  play.addEventListener('click',()=>{ if(play.getAttribute('aria-disabled')==='true') return; void togglePlay() })
  muteB.addEventListener('click',()=>{
    muted=!muted
    player.setVolume(muted?0:vol.value)
    retarget(muteB.firstChild,muted?'volume-x':'volume-2')
    const l=muted ? 'Preview muted. Click to hear it' : 'Preview volume. Click to mute'
    muteB.setAttribute('aria-label',l); muteB.title=l
  })
  full.addEventListener('click',()=>toggleFull())
  function toggleFull(){
    if(document.fullscreenElement) void document.exitFullscreen().catch(()=>{})
    else void stage.requestFullscreen?.().catch(()=>{})
  }
  document.addEventListener('fullscreenchange',()=>{
    const on=document.fullscreenElement===stage
    retarget(full.firstChild,on?'minimize-2':'maximize')
    const l=on?'Leave full screen (Esc)':'Full screen (F)'
    full.setAttribute('aria-label',l); full.title=l
  })
  // scrub row: drag to move; Shift+drag picks a range (same state as the tile)
  sTrk.addEventListener('pointerdown',e=>{
    if(e.button!==0 || !clip) return
    e.preventDefault()
    stop()
    grab(sTrk,e.pointerId); sTrk.focus({preventScroll:true})
    const D=clip.rec.meta.duration
    const at=ev=>{ const b=sTrk.getBoundingClientRect(); return Math.min(Math.max((ev.clientX-b.left)/Math.max(1,b.width),0),1)*D }
    const t0=at(e), picking=e.shiftKey
    if(!picking) seek(t0)
    const mv=ev=>{ const t=at(ev); if(picking){ const a=Math.min(t0,t), b=Math.max(t0,t); if(b-a>0.1) ctx.setRange(clip.rec,{a,b}) } else seek(t) }
    const up=()=>{ sTrk.removeEventListener('pointermove',mv); sTrk.removeEventListener('pointerup',up); sTrk.removeEventListener('pointercancel',up) }
    sTrk.addEventListener('pointermove',mv); sTrk.addEventListener('pointerup',up); sTrk.addEventListener('pointercancel',up)
  })
  sTrk.addEventListener('keydown',e=>{
    if(!clip) return
    const d={ArrowLeft:-1,ArrowRight:1,PageUp:-10,PageDown:10}[e.key]
    if(d===undefined) return
    e.preventDefault(); e.stopPropagation()
    if(Math.abs(d)===1 && !e.shiftKey) step(d); else seek(clip.t+(Math.abs(d)===1?d:d))
  })
  // a click on the picture plays / pauses
  stage.addEventListener('click',e=>{ if(e.target===canvas || e.target===shot || e.target===screen) void togglePlay() })
  stage.addEventListener('dblclick',()=>toggleFull())

  paintMsg()
  return {el:sec,render,paintBar,paintTc,paintPlay,show,invalidate,toMovie,showClip,showOverlay,clearOverlay,togglePlay,stop,shuttleBy,step,seek,toggleFull,
    get mode(){ return mode },get clip(){ return clip },get playing(){ return player.playing || !!shuttle },get overlay(){ return overlay },
    focusPlay:()=>play.focus({preventScroll:true}),
    jump(end){ stop(); seek(end ? totalNow() : 0) },
    destroy(){ stop(); player.destroy() },
    unload(){ stop(); player.load([]); loadedKey='' },
  }
}
