// Speed (#edSpeed, contract §5.5) and Volume and fades (#edVolume, §5.7)
// popovers. Non-modal dialogs anchored under the clip bar's buttons; every
// change applies live as one undo step (the speed bar's drag merges into one).
// update() repaints in place so focus stays where it is.
import {icon} from './icons.js'
import {attrs,button,el,mss,option,segmented,setText,slider,speedText} from './dom.js'
import * as T from './timeline-ops.js'
import {AUDIO_SPEED_MAX,SPEED_MIN,SPEED_MAX,clipLength} from './retime.js'

const STOPS=[0.1,0.25,0.5,1,2,4,8,20]
const FADES=[[0,'Off'],[0.5,'0.5 s'],[1,'1 s'],[2,'2 s']]

function head(title,sub,close){
  const x=button('oa-icbtn','Close (Esc)',icon('x')); x.addEventListener('click',close)
  const small=el('small','',sub)
  return {node:el('div','ei-pop__hd',el('h3','',title),small,x),small}
}

export function speedPopover(ctx,id){
  const clip=()=>ctx.project.clips.find(c=>c.id===id)
  const c0=clip()
  const pop=el('div','ei-pop'); pop.id='edSpeed'; attrs(pop,{role:'dialog','aria-label':`Speed of ${ctx.nameOf(c0)}`})
  const hd=head('Speed',ctx.nameOf(c0),()=>ctx.closePop())
  const cap=el('div','ei-stopcap',el('span','',icon('turtle'),'Slow'),el('span','','Normal'),el('span','','Fast',icon('rabbit'))); cap.setAttribute('aria-hidden','true')
  const stops=el('div','ei-stops'); attrs(stops,{role:'radiogroup','aria-label':'Speed'})
  for(const s of STOPS){
    const b=button('','',speedText(s)); attrs(b,{role:'radio','aria-checked':'false',tabindex:'-1'}); b.dataset.s=String(s)
    b.removeAttribute('title')
    b.setAttribute('aria-label',s<1 ? `${speedText(s)}, slow` : s>1 ? `${speedText(s)}, fast` : '1×, normal')
    b.addEventListener('click',()=>apply(s))
    stops.append(b)
  }
  stops.addEventListener('keydown',e=>{
    const list=[...stops.children], i=list.indexOf(document.activeElement)
    let j=null
    if(e.key==='ArrowRight'||e.key==='ArrowDown') j=i+1
    else if(e.key==='ArrowLeft'||e.key==='ArrowUp') j=i-1
    else if(e.key==='Home') j=0
    else if(e.key==='End') j=list.length-1
    if(j===null) return
    e.preventDefault(); e.stopPropagation()
    const b=list[Math.min(list.length-1,Math.max(0,j))]; b.focus(); b.click()
  })
  const input=el('input',''); attrs(input,{type:'number',min:String(SPEED_MIN),max:String(SPEED_MAX),step:'0.05',inputmode:'decimal','aria-label':'Custom speed, times','aria-describedby':'edSpeedHint'})
  const box=el('span','oa-input',input,el('em','','×'))
  const hint=el('span','oa-hint','0.1× to 20×'); hint.id='edSpeedHint'
  const err=el('span','oa-err',"Pick a speed from 0.1× to 20×."); err.hidden=true; err.id='edSpeedErr'
  const custom=el('label','ei-custom','Custom ',box,' ',hint,err)
  const pitch=option({title:'Keep voices natural',hint:"Preserve pitch: slow voices don't sound deep, fast ones don't squeak.",checked:c0.preservePitch!==false,onChange:v=>ctx.run('keep voices natural',st=>T.updateClip(st,id,{preservePitch:v}))})
  const rev=option({title:'Reverse',hint:'Plays backwards. Takes longer to save.',checked:!!c0.reverse,onChange:v=>ctx.run(v?'reverse':'forward',st=>T.updateClip(st,id,{reverse:v}),{speak:()=>`${ctx.nameOf(clip())} plays ${v?'backwards':'forwards'}.`})})
  const note=el('div','ei-note',icon('volume-x'),el('span','','Above 4× the sound is muted. It would only be noise.')); note.hidden=true
  const result=el('div','ei-result')
  const freeze=button('oa-btn oa-btn--sm','',icon('snowflake'),'Freeze frame at playhead'); freeze.addEventListener('click',()=>{ ctx.closePop(); ctx.act.freeze() })
  const normal=button('oa-btn oa-btn--quiet oa-btn--sm','','Normal speed'); normal.addEventListener('click',()=>ctx.run('normal speed',st=>T.updateClip(T.setSpeed(st,id,1),id,{reverse:false,preservePitch:true}),{speak:()=>`${ctx.nameOf(clip())} at normal speed.`}))
  pop.append(hd.node,el('div','',cap,stops),custom,el('div','ei-opts',pitch.el,rev.el),note,result,el('div','ei-pop__ft',freeze,normal))

  function apply(s){
    const c=clip(); if(!c) return
    if(Math.abs(c.speed-s)<1e-9) return
    ctx.run('speed',st=>T.setSpeed(st,id,s),{speak:()=>{ const n=clip(); return `${ctx.nameOf(n)} at ${s===0.5?'half speed':s===1?'normal speed':`${speedText(s)}`}, ${mss(clipLength(n))}.` }})
  }
  function commitCustom(){
    const v=Number(input.value)
    const bad=!Number.isFinite(v) || v<SPEED_MIN || v>SPEED_MAX
    box.setAttribute('aria-invalid',String(bad)); err.hidden=!bad
    input.setAttribute('aria-describedby',bad?'edSpeedErr':'edSpeedHint')
    if(bad) return
    const s=v<1 ? Math.round(v*100)/100 : Math.round(v*20)/20
    apply(s)
  }
  input.addEventListener('keydown',e=>{ e.stopPropagation(); if(e.key==='Enter'){ e.preventDefault(); commitCustom() } else if(e.key==='Escape'){ e.preventDefault(); ctx.closePop() } })
  input.addEventListener('change',commitCustom)

  function update(){
    const c=clip(); if(!c){ ctx.closePop(); return }
    setText(hd.small,ctx.nameOf(c))
    let anyOn=false
    for(const b of stops.children){ const on=Math.abs(Number(b.dataset.s)-c.speed)<1e-9; anyOn||=on; b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1 }
    if(!anyOn) stops.children[3].tabIndex=0
    if(document.activeElement!==input){ input.value=String(Math.round(c.speed*100)/100); box.setAttribute('aria-invalid','false'); err.hidden=true }
    pitch.set(c.preservePitch!==false); rev.set(!!c.reverse)
    const loud=c.speed>AUDIO_SPEED_MAX
    note.hidden=!loud
    pitch.disable(loud,'Above 4× the sound is muted')
    const src=Math.max(0,c.out-c.in), len=src/c.speed
    result.replaceChildren(...(c.speed<1 ? [`${mss(src)} of the recording plays over `,el('b','',mss(len)),'.'] : c.speed>1 ? [`${mss(src)} of the recording plays in `,el('b','',mss(len)),'.'] : [`${mss(src)} of the recording plays at `,el('b','','normal speed'),'.']))
  }
  update()
  return {node:pop,update,focus:()=>(stops.querySelector('[tabindex="0"]')||stops.firstChild).focus({preventScroll:true})}
}

// target: {kind:'clip'|'audio', id}
export function volumePopover(ctx,target){
  const item=()=>target.kind==='clip' ? ctx.project.clips.find(c=>c.id===target.id) : ctx.project.audio.find(x=>x.id===target.id)
  const nameOf=()=>{ const x=item(); if(!x) return ''; if(target.kind==='clip') return ctx.nameOf(x); const o=ctx.project.clips.find(c=>c.id===x.anchor); return `${o?ctx.nameOf(o):'Clip'} audio` }
  const patch=(label,p)=>ctx.run(label,st=>target.kind==='clip' ? T.updateClip(st,target.id,p) : T.updateAudio(st,target.id,p))
  const pop=el('div','ei-pop'); pop.id='edVolume'; attrs(pop,{role:'dialog','aria-label':`Volume of ${nameOf()}`})
  const hd=head('Volume',nameOf(),()=>ctx.closePop())
  const val=el('b','ei-volval','')
  let live=false
  const sl=slider({label:'Volume',value:(item()?.volume ?? 1)/4,step:0.025,text:v=>`${Math.round(v*400)}%`,cls:'ei-volslider',onInput:(v,{done})=>{
    const vol=Math.round(v*400)/100
    if(!live){ ctx.begin('volume'); live=true }
    ctx.live(st=>target.kind==='clip' ? T.updateClip(st,target.id,{volume:vol}) : T.updateAudio(st,target.id,{volume:vol}))
    setText(val,`${Math.round(vol*100)}%`)
    if(done){ ctx.commit(); live=false }
  }})
  const mute=option({title:'Mute',hint:'Silences this clip in the movie. M',checked:!!item()?.mute,onChange:v=>patch(v?'mute':'unmute',{mute:v})})
  const fin=segmented('Fade in',FADES,nearest(item()?.fadeIn ?? 0),v=>patch('fade in',{fadeIn:Number(v)}))
  const fout=segmented('Fade out',FADES,nearest(item()?.fadeOut ?? 0),v=>patch('fade out',{fadeOut:Number(v)}))
  pop.append(hd.node,el('div','ei-volrow',sl.el,val),el('div','ei-opts',mute.el),
    el('div','ei-fades',el('p','ei-lbl','Fade in'),fin.el,el('p','ei-lbl','Fade out'),fout.el))
  function nearest(v){ let best=0; for(const [f] of FADES) if(Math.abs(f-v)<Math.abs(best-v)) best=f; return best }
  function update(){
    const x=item(); if(!x){ ctx.closePop(); return }
    setText(hd.small,nameOf())
    if(!live) sl.set((x.volume??1)/4)
    setText(val,`${Math.round((x.volume??1)*100)}%`)
    mute.set(!!x.mute)
    fin.set(nearest(x.fadeIn)); fout.set(nearest(x.fadeOut))
  }
  update()
  return {node:pop,update,focus:()=>sl.el.focus({preventScroll:true})}
}
