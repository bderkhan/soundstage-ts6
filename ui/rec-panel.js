// What you see of a recording besides the REC key (ui/recorder.js owns the
// recording itself): the panel over REC (Pause or Resume, Stop and save, who
// is being recorded), the question before one starts, and what was saved.
// DOM nodes and textContent only.
import {icon} from './icons.js'
import {toastStack} from './toast-stack.js'
import {recPrefs,clock,span,size,shownPath} from './rec-prefs.js'

const GAP=8, EDGE=8
// Say so when less than this is left on the disk, or less than an hour.
const LOW=2*1073741824, LOW_MS=3600000, RESERVE=200*1048576
export function h(tag,attrs={},...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(attrs)){
    if(v===null || v===undefined || v===false) continue
    if(k==='class') n.className=v
    else if(k==='text') n.textContent=v
    else n.setAttribute(k,v===true?'':String(v))
  }
  n.append(...kids.filter(Boolean))
  return n
}
export const ic=name=>{ const s=icon(name); s.classList.add('ic'); return s }
const put=(node,text)=>{ if(node.textContent!==text) node.textContent=text }
const btn=(cls,...kids)=>h('button',{type:'button',class:'oa-btn'+(cls?' '+cls:'')},...kids)
// -50 dB .. 0 dB
const meter=peak=>peak>0 ? Math.max(0,Math.min(100,Math.round((20*Math.log10(peak)+50)*2))) : 0
const bar=()=>{ const i=h('i'); return {node:h('div',{class:'oa-meter','aria-hidden':'true'},i),set:v=>{ const w=v+'%'; if(i.style.width!==w) i.style.width=w }} }

export function createRecPanel({api,warn,avatar,channel,server,key,view,start,pause,stop,onopen=()=>{}}){
  let pop=null, anchor=null, pressed=null, deckUi=null, kind='', tick=0
  const isOpen=()=>!!pop?.matches(':popover-open')
  function ensure(){
    if(pop) return
    pop=h('div',{class:'recPop',id:'recPop',popover:'auto',role:'dialog'})
    // Pointerdown on the opener while open light-dismisses; its click must
    // not open it again (capture runs before the dismissal).
    document.addEventListener('pointerdown',e=>{ pressed=isOpen() && anchor?.contains(e.target) ? anchor : null },true)
    pop.addEventListener('toggle',e=>{
      if(e.newState==='open') return
      clearInterval(tick); deckUi=null; kind=''
      anchor?.classList.remove('is-open')
      onopen(null)
      const back=anchor
      if(back?.checkVisibility?.() && (document.activeElement===document.body || pop.contains(document.activeElement))) back.focus({preventScroll:true})
      pop.replaceChildren()
    })
    addEventListener('resize',()=>{ if(isOpen()) place() })
    document.body.append(pop)
  }
  function place(){
    const a=anchor.getBoundingClientRect(), w=pop.offsetWidth, t=pop.offsetHeight
    const top=a.top-GAP-t>=EDGE ? a.top-GAP-t : Math.min(a.bottom+GAP,innerHeight-EDGE-t)
    pop.style.left=Math.round(Math.max(EDGE,Math.min(a.left+a.width/2-w/2,innerWidth-EDGE-w)))+'px'
    pop.style.top=Math.round(Math.max(EDGE,top))+'px'
  }
  function open(at,name,label,content,focus){
    ensure()
    if(pressed===at && at){ pressed=null; return }
    if(isOpen()){ const same=anchor===at && kind===name; pop.hidePopover(); if(same) return }
    anchor=at; kind=name
    pop.className='recPop '+(name==='deck'?'rd':'rs')
    pop.setAttribute('aria-label',label)
    pop.replaceChildren(...content())
    pop.showPopover()
    at.classList.add('is-open')
    onopen(at)
    place()
    focus()?.focus({preventScroll:true})
  }

  // ---------- while recording ----------
  function deck(at){
    if(!view()) return
    open(at,'deck','Recording',()=>{
      const st=h('span',{class:'rd__st'}), time=h('span',{class:'rd__time'}), sub=h('span',{class:'rd__sub'},h('span'),h('span'))
      const list=h('div',{role:'list','aria-label':'Tracks'}), box=h('div',{class:'rd__trk',tabindex:'0'},h('h5',{},'Tracks',h('span',{text:'one file per person'})),list), mix=bar(), mixRow=h('div',{class:'rd__mix'},h('span',{text:'Mix'}),mix.node)
      const limit=h('div',{class:'rd__note',hidden:true,text:'Only the first 16 people get a file of their own. Everyone else is in the mix.'})
      const low=h('div',{class:'rd__dn',hidden:true},ic('circle-alert'),h('b'),h('p'))
      const note=h('div',{class:'rd__note'}), toggle=btn(''), end=btn('',h('span',{class:'sq','aria-hidden':'true'}),'Stop and save')
      toggle.id='recPauseBtn'; end.id='recStopBtn'
      toggle.onclick=()=>pause()
      end.onclick=()=>{ pop.hidePopover(); stop() }
      deckUi={st,time,sub,list,box,rows:new Map(),mix,mixRow,limit,low,note,toggle,shown:''}
      fill()
      return [h('div',{class:'rd__hd'},st,time,sub),box,mixRow,limit,low,note,h('div',{class:'rd__act'},toggle,end)]
    },()=>deckUi?.toggle)
    if(isOpen()) tick=setInterval(()=>update(),1000)
  }
  function row(p){
    const b=h('b'), small=h('small'), m=bar(), face=avatar(p.avatar ?? p.name,p.uid)
    return {node:h('div',{class:'rd__t',role:'listitem'},h('span',{class:'rd__av','aria-hidden':'true'},face),b,m.node,small),b,small,m}
  }
  function fill(){
    const v=view(), ui=deckUi
    if(!v || !ui) return
    const mode=v.paused?'paused':'live'
    if(ui.shown!==mode){
      ui.shown=mode
      pop.classList.toggle('is-paused',v.paused)
      pop.setAttribute('aria-label',v.paused?'Recording paused':'Recording')
      ui.st.textContent=v.paused?'Paused':'Recording'
      const k=key('recPause'), chip=k && h('span',{class:'kb',text:k})
      ui.toggle.classList.toggle('oa-btn--rec',v.paused)
      ui.toggle.replaceChildren(...[v.paused?ic('circle-dot'):h('span',{class:'pz','aria-hidden':'true'}),v.paused?'Resume':'Pause',chip].filter(Boolean))
      ui.note.replaceChildren(...(v.paused
        ? [h('b',{text:'Others still see you as recording'}),' until you stop, so the sign doesn’t flicker on and off.']
        : [`Everyone on ${server()} sees that you’re recording.`]))
    }
    const tracks=v.people.filter(p=>p.heard!==null && !p.dropped).length
    put(ui.time,clock(v.ms))
    put(ui.sub.firstChild,v.paused?`Paused for ${span(v.pausedFor)}`:channel())
    put(ui.sub.lastChild,v.paused?' · nothing saved':` · ${v.tracks?`mix + ${tracks} track${tracks===1?'':'s'}`:'one file'} · ${size(v.bytes)}`)
    ui.box.hidden=!v.tracks; ui.mixRow.hidden=v.tracks
    ui.mix.set(v.paused?0:meter(v.mix))
    for(const [k,r] of ui.rows) if(!v.people.some(p=>p.key===k)){ r.node.remove(); ui.rows.delete(k) }
    for(const p of v.people){
      let r=ui.rows.get(p.key)
      if(!r){ ui.rows.set(p.key,r=row(p)); ui.list.append(r.node) }
      put(r.b,p.name)
      put(r.small,!p.here?`Left at ${clock(p.left)} · ${p.dropped?'in the mix':'track kept'}`:v.paused?'Not saved while paused':p.dropped?'In the mix only':p.level>.01?'Speaking'
        :p.self?'Your mic, only while you transmit':p.joined>0?`Joined at ${clock(p.joined)}`:p.heard===null?'Nothing said yet':`First heard at ${clock(p.heard)}`)
      r.node.classList.toggle('is-gone',!p.here)
      r.m.set(v.paused?0:meter(p.level))
    }
    ui.limit.hidden=!v.full
    // What is left at the rate so far.
    const room=v.free===null?null:v.free-RESERVE, left=room!==null && v.bytes>1e6 && v.ms>30000 ? room/(v.bytes/v.ms) : Infinity
    ui.low.hidden=!(v.free!==null && (v.free<LOW || left<LOW_MS))
    if(!ui.low.hidden){
      const min=Math.max(1,Math.round(left/60000))
      put(ui.low.querySelector('b'),`Only ${size(v.free)} left on this drive`)
      put(ui.low.querySelector('p'),`${left<Infinity?`About ${min} minute${min===1?'':'s'} more. `:''}Soundstage stops and saves by itself at 200 MB free.`)
    }
  }
  function update(){
    if(!isOpen()) return
    const v=view()
    if(kind==='deck'){ if(!v || v.state==='stopping') return pop.hidePopover(); const t=pop.offsetHeight; fill(); if(pop.offsetHeight!==t) place() }
    else if(kind==='ask' && v) pop.hidePopover()
  }

  // ---------- before one starts ----------
  function ask(at){
    const p=recPrefs.get()
    const option=(value,title,text)=>h('label',{class:'ol__o'},h('input',{type:'radio',name:'recWhatNow',value,checked:(value==='tracks')===p.tracks}),h('b',{text:title}),h('small',{text}))
    const folder=h('b',{text:'…'}), change=btn('oa-btn--sm oa-btn--quiet','Change')
    const again=h('input',{type:'checkbox'}), box=h('span',{class:'oa-check is-off','aria-hidden':'true'},ic('check')), cancel=btn('','Cancel'), go=btn('oa-btn--rec','Start recording')
    const show=r=>{ if(r?.folder) folder.textContent=shownPath(r.folder); else if(r?.error) warn(r.error) }
    go.id='recStart'; change.id='recChange'
    change.onclick=()=>void api.recording('folder').then(show,()=>{})
    cancel.onclick=()=>pop.hidePopover()
    go.onclick=()=>{
      const tracks=pop.querySelector('input[name=recWhatNow]:checked')?.value==='tracks'
      recPrefs.set({tracks,...(again.checked?{ask:false}:{})})
      pop.hidePopover()
      start(tracks,at)
    }
    open(at,'ask',`Record ${channel()}`,()=>[h('h3',{text:`Record ${channel()}`}),
      h('div',{class:'ol',role:'radiogroup','aria-label':'What to record'},
        option('mix','One file','Everyone mixed together, like you hear it.'),
        option('tracks','Mix + a track per person','Also one file per speaker, all the same length, so they line up in any editor.')),
      h('div',{class:'rs__to'},ic('folder'),h('span',{},'Saves to ',folder),change),
      h('div',{class:'rs__warn'},h('span',{text:`Everyone on ${server()} sees that you’re recording, from the moment you start until you stop.`})),
      h('div',{class:'rs__ft'},h('label',{class:'cb'},again,box,'Start right away next time (skip this)'),cancel,go)],()=>go)
    again.onchange=()=>box.classList.toggle('is-off',!again.checked)
    void api.recording('info').then(r=>{ show(r); if(isOpen()) place() },()=>{})
  }

  // The server did not let us show that we are recording: nothing was recorded.
  function refused(at,reason){
    const close=btn('oa-btn--sm','Close')
    const why=h('details',{},h('summary',{},ic('chevron-right'),'Server details'),h('code',{text:String(reason)}))
    why.ontoggle=()=>{ if(isOpen()) place() } // it grows: keep it off the call bar
    close.onclick=()=>pop.hidePopover()
    open(at,'refused','Recording not started',()=>[h('div',{class:'rd__dn',role:'alert'},ic('circle-alert'),h('b',{text:`${server()} refused the recording sign`}),
      h('p',{text:'Nothing was recorded. The server has to allow you to show that you’re recording.'}),
      why),h('div',{class:'rs__ft'},close)],()=>close)
  }

  // ---------- saved ----------
  let toast=null
  function saved(r){
    const stack=toastStack(), tracks=r.dir
    let timer=0
    const close=()=>{ clearTimeout(timer); stack.remove(node); if(toast===node) toast=null }
    const x=h('button',{type:'button',class:'oa-icbtn x','aria-label':'Dismiss'},ic('close'))
    x.onclick=close
    const act=(name,label,op,cls)=>{ const b=btn('oa-btn--sm '+cls,ic(name),label); b.onclick=()=>void api.recording(op).then(y=>y?.error?warn(y.error):op==='copy-path' && b.replaceChildren(ic('circle-check'),'Copied'),()=>{}); return b }
    const files=tracks ? [...r.files.slice(0,r.files.length>4?3:4).map(f=>[f.name,f.bytes]),...(r.files.length>4?[[r.files.slice(3).map(f=>f.name).join(', '),r.files.slice(3).reduce((n,f)=>n+f.bytes,0)]]:[])] : []
    const facts=[r.name,tracks?`${r.files.length} files`:size(r.bytes),r.pauses?`${r.pauses} pause${r.pauses===1?'':'s'} (${span(r.pausedMs)} left out)`:'']
    const node=h('div',{class:'oa-toast rsum',role:'group','aria-label':'Recording saved'},
      h('div',{class:'oa-toast__hd'},ic('circle-check'),h('span',{text:`Recording saved · ${clock(r.ms)}`}),x),
      r.why && h('div',{class:'why'},ic('circle-alert'),h('span',{text:r.why})),
      h('p',{text:facts.filter(Boolean).join(' · ')}),
      files.length && h('div',{class:'rsum__files'},...files.map(([name,bytes])=>h('div',{class:'rsum__f'},ic('file'),h('span',{text:name,title:name}),h('em',{text:size(bytes)})))),
      h('div',{class:'act'},act('folder-open','Show in folder','reveal','oa-btn--primary'),act('copy','Copy folder path','copy-path','oa-btn--quiet')))
    if(toast) stack.remove(toast)
    toast=node
    stack.add(node)
    if(!tracks && !r.why){
      const arm=()=>{ clearTimeout(timer); timer=setTimeout(close,12000) }
      node.onpointerenter=node.onfocusin=()=>clearTimeout(timer)
      node.onpointerleave=node.onfocusout=arm
      arm()
    }
  }
  return {deck,ask,refused,update,saved,close(){ if(isOpen()) pop.hidePopover() }}
}
