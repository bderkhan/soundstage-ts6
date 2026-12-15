// The clips browser (contract §4.2, §5.1–§5.2): the clips folder listed with
// no clicks (media-io library.list, live via library.watch), grouped by day,
// a poster per tile (10 % in) that skims on hover through 10 cached frames,
// click to watch as recorded, drag sideways to pick a range, drag down (or E
// / W / + Add to movie) to put it in the movie. Files dropped or opened from
// elsewhere are listed under "Added" for this movie and are not copied.
import {icon} from './icons.js'
import {attrs,button,dayOf,el,grab,hide,lbl,mb,mss,pct,plural,setText,tileName} from './dom.js'

const SKIM_N=10
export function createBrowser(ctx){
  // ---------------- DOM ----------------
  const sec=el('section','ei-br'); sec.id='edBrowser'; sec.setAttribute('aria-label','Soundstage Clips')
  const h2=el('h2','','Soundstage Clips'), count=el('span','ei-br__n','')
  const addRec=button('oa-btn oa-btn--quiet oa-btn--sm','',icon('plus'),lbl('Add recording…')); addRec.id='edAddRec'
  const more=button('oa-icbtn','More: Show folder, Sort',icon('ellipsis')); more.id='edBrMore'; more.setAttribute('aria-haspopup','menu')
  const hd=el('div','ei-br__hd',h2,count,el('span','ei-bar__sp'),addRec,more)
  const list=el('div','ei-br__list'); list.id='edClips'; attrs(list,{role:'listbox','aria-label':'Clips in Videos\\Soundstage Clips'})
  const drop=el('div','ei-drop'); drop.hidden=true
  sec.append(hd,list,drop)

  // ---------------- state ----------------
  const tiles=new Map()     // handle -> {n, th, img, used, dur, name, meta, skimLn, at, range, rec}
  let current=null          // handle of the selected tile
  let hover=null            // rec under the pointer
  let press=null            // pointer gesture on a thumbnail
  let sort='newest'
  const io=new IntersectionObserver(entries=>{ for(const e of entries) if(e.isIntersecting){ const r=tiles.get(e.target.dataset.h)?.rec; if(r) ctx.ensurePoster(r) } },{root:list,rootMargin:'200px 0px'})

  // ---------------- render ----------------
  function groups(){
    const lib=ctx.library.files, added=ctx.added()
    const out=[]
    if(sort==='longest'){
      const all=[...lib].sort((a,b)=>(b.meta?.duration ?? -1)-(a.meta?.duration ?? -1))
      if(all.length) out.push({key:'all',label:'Longest first',recs:all})
    } else {
      const sorted=[...lib].sort((a,b)=>sort==='oldest' ? a.mtime-b.mtime : b.mtime-a.mtime)
      const now=new Date()
      for(const r of sorted){
        const d=dayOf(r.mtime,now)
        let g=out.at(-1)
        if(!g || g.key!==d.key){ g={key:d.key,label:d.label,recs:[]}; out.push(g) }
        g.recs.push(r)
      }
    }
    if(added.length) out.push({key:'added',label:'Added',recs:added})
    return out
  }
  function render(){
    const lib=ctx.library
    setText(h2,lib.folderName || 'Soundstage Clips')
    sec.setAttribute('aria-label',lib.folderName || 'Soundstage Clips')
    list.setAttribute('aria-label',`Clips in ${lib.folderPath || 'Videos\\Soundstage Clips'}`)
    const n=lib.files.length+ctx.added().length
    setText(count,lib.loaded ? plural(n,'clip') : '')
    addRec.title=`Add recording… (opens ${lib.folderPath || 'Videos\\Soundstage Clips'})`
    // keep the tile at the top of the view where it is (new clips arrive above)
    const anchor=[...list.querySelectorAll('.ei-tile')].find(t=>t.offsetTop+t.offsetHeight>list.scrollTop)
    const anchorTop=anchor ? anchor.offsetTop-list.scrollTop : 0
    const gs=groups(), seen=new Set(), kids=[]
    for(const g of gs){
      const ul=el('ul','ei-tiles'); ul.setAttribute('role','presentation')
      for(const r of g.recs){ seen.add(r.handle); ul.append(tileFor(r).n) }
      const h=el('h3','ei-day',g.label,' ',el('span','',String(g.recs.length))); h.setAttribute('aria-hidden','true')
      const grp=el('div','ei-grp',h,ul); attrs(grp,{role:'group','aria-label':`${g.label}, ${plural(g.recs.length,'clip')}`})
      kids.push(grp)
    }
    for(const [hnd,t] of tiles) if(!seen.has(hnd)){ io.unobserve(t.n); tiles.delete(hnd); if(current===hnd) current=null }
    if(!kids.length){
      if(!lib.loaded) kids.push(el('div','ei-br__wait',el('div','oa-load',el('i','')),el('span','','Looking in your clips folder…')))
      else if(lib.error) kids.push(el('div','oa-empty',el('h3','',"Can't open the clips folder"),el('span','',lib.error),emptyAdd()))
      else kids.push(el('div','oa-empty',el('h3','','No clips yet'),el('span','',`Clips you save with Clip That land in ${lib.folderPath || 'Videos\\Soundstage Clips'} and show up here.`),emptyAdd()))
    }
    list.replaceChildren(...kids)
    if(anchor?.isConnected && list.scrollTop>0) list.scrollTop=Math.max(0,anchor.offsetTop-anchorTop)
    // one tab stop
    const all=[...list.querySelectorAll('.ei-tile')]
    const cur=all.find(t=>t.dataset.h===current) ?? all[0]
    for(const t of all) t.tabIndex=t===cur?0:-1
    for(const t of tiles.values()) paintTile(t)
  }
  function emptyAdd(){ const b=button('oa-btn','',icon('plus'),'Add recording…'); b.addEventListener('click',()=>ctx.addRecording()); return b }
  function tileFor(r){
    let t=tiles.get(r.handle)
    if(t){ t.rec=r; return t }
    const img=el('img',''); img.alt=''; img.decoding='async'; img.hidden=true
    const dur=el('span','ei-tile__dur'), used=el('span','ei-tile__used')
    const skimLn=el('span','ei-tile__skim'), at=el('span','ei-tile__at'), range=el('span','ei-tile__range')
    skimLn.hidden=true; at.hidden=true; range.hidden=true
    const load=el('div','oa-load',el('i',''))
    const th=el('div','ei-tile__th',img,load,range,used,skimLn,at,dur)
    const name=el('span','ei-tile__name'), meta=el('span','ei-tile__meta')
    const n=el('li','ei-tile',th,name,meta); n.dataset.h=r.handle
    attrs(n,{role:'option','aria-selected':'false',tabindex:'-1'})
    t={n,th,img,load,used,dur,name,meta,skimLn,at,range,rec:r,slate:null,key:''}
    tiles.set(r.handle,t)
    io.observe(n)
    return t
  }
  function paintTile(t){
    const r=t.rec, D=r.meta?.duration ?? 0
    t.n.setAttribute('aria-selected',String(current===r.handle))
    const bad=r.status==='bad'
    t.n.classList.toggle('is-bad',bad)
    t.n.classList.toggle('is-loading',!bad && !r.poster && r.meta?.video?.decodable!==false)
    // "Dec 14 · 22:13" for Clip That files, else a middle cut keeping the last 8 characters
    const tn=tileName(r.name)
    if(t.name.dataset.k!==r.name){ t.name.dataset.k=r.name; t.name.replaceChildren(el('span','ei-tile__nh',tn.head),...(tn.tail ? [el('span','ei-tile__nt',tn.tail)] : [])) }
    t.name.title=r.name
    // poster / slate
    if(bad){
      if(!t.slate){ t.slate=el('div','ei-tile__slate',icon('circle-alert'),el('span',"","Can't read this file")); t.th.prepend(t.slate) }
      t.img.hidden=true; hide(t.load,true)
    } else {
      t.slate?.remove(); t.slate=null
      if(r.poster && t.img.src!==r.poster) t.img.src=r.poster
      hide(t.img,!r.poster)
      hide(t.load,!!r.poster || r.meta?.video?.decodable===false)
      if(!r.poster && r.meta && !r.meta.video){ hide(t.load,true) }
    }
    setText(t.dur,D ? mss(D) : '')
    hide(t.dur,!D)
    // parts already in the movie
    const parts=D ? ctx.usedRanges(r) : []
    const ukey=parts.map(p=>`${p.a.toFixed(3)}-${p.b.toFixed(3)}`).join(',')
    if(t.used.dataset.k!==ukey){
      t.used.dataset.k=ukey
      t.used.replaceChildren(...parts.map(p=>{ const i=el('i',''); pct(i,'--a',p.a/D); pct(i,'--w',(p.b-p.a)/D); return i }))
    }
    hide(t.used,!parts.length)
    // picked range
    const rg=ctx.rangeOf(r)
    hide(t.range,!rg || !D)
    if(rg && D){ pct(t.range,'--a',rg.a/D); pct(t.range,'--w',(rg.b-rg.a)/D) }
    // meta line
    const age=Date.now()-r.mtime
    let mk, kids
    if(rg){ mk=`r${rg.a}-${rg.b}`; kids=[el('b','',mss(rg.b-rg.a)),el('span','',`picked, ${mss(rg.a)} to ${mss(rg.b)}`)] }
    else if(bad){ mk='bad'; kids=[el('span','',r.error || "Can't read this file")] }
    else if(parts.length){ mk='used'; kids=[icon('check'),el('span','','In movie')] }
    else if(r.lib && age<60000 && age>=-5000){ mk=`new${r.size}`; kids=[el('span','',`Just now, ${mb(r.size)}`)] }
    else { mk=`s${r.size}`; kids=[el('span','',mb(r.size))] }
    if(t.meta.dataset.k!==mk){ t.meta.dataset.k=mk; t.meta.replaceChildren(...kids) }
    const words=[tn.words]
    if(D) words.push(D>=60 ? `${Math.round(D/60)} minute${Math.round(D/60)===1?'':'s'}` : `${Math.round(D)} seconds`)
    if(parts.length) words.push('in movie')
    if(rg) words.push(`${mss(rg.b-rg.a)} picked`)
    if(bad) words.push("can't read this file")
    t.n.setAttribute('aria-label',words.join(', '))
  }
  function paintRec(r){ const t=tiles.get(r.handle); if(t) paintTile(t) }

  // ---------------- skim ----------------
  let skimTimer=0, skimTok=0
  function skimAt(t,e){
    const r=t.rec, D=r.meta?.duration
    if(!D || r.status==='bad') return
    const b=t.th.getBoundingClientRect(), f=Math.min(Math.max((e.clientX-b.left)/Math.max(1,b.width),0),1)
    pct(t.skimLn,'--p',f); pct(t.at,'--p',f)
    setText(t.at,mss(f*D))
    t.skimLn.hidden=false; t.at.hidden=false
    if(!r.meta.video?.decodable) return
    // nearest cached frame now, the exact frame after 120 ms still
    ctx.ensureSkim(r)
    const k=Math.min(SKIM_N-1,Math.floor(f*SKIM_N))
    const near=r.skim?.[k] || r.poster
    const what=[el('span','',r.label,lbl(', as recorded'))]
    if(near) ctx.overlay(near,what,'skim')
    clearTimeout(skimTimer)
    const tok=++skimTok
    skimTimer=setTimeout(()=>{ if(tok===skimTok && hover===r) ctx.overlay(ctx.frame(r,f*D,640,360,{latest:true}),what,'skim') },120)
  }
  function skimEnd(t){
    t.skimLn.hidden=true; t.at.hidden=true
    clearTimeout(skimTimer); skimTok++
    ctx.clearOverlay('skim')
  }
  list.addEventListener('pointerover',e=>{
    const n=e.target.closest('.ei-tile'); const t=n && tiles.get(n.dataset.h)
    if(t && hover!==t.rec){ hover=t.rec; ctx.ensurePoster(t.rec) }
  })
  list.addEventListener('pointermove',e=>{
    if(press) return
    const th=e.target.closest('.ei-tile__th'); const n=th?.closest('.ei-tile'); const t=n && tiles.get(n.dataset.h)
    if(t) skimAt(t,e)
  })
  list.addEventListener('pointerout',e=>{
    const th=e.target.closest('.ei-tile__th')
    if(th && !th.contains(e.relatedTarget)){ const t=tiles.get(th.closest('.ei-tile').dataset.h); if(t && !press) skimEnd(t) }
    const n=e.target.closest('.ei-tile')
    if(n && !n.contains(e.relatedTarget) && hover?.handle===n.dataset.h) hover=null
  })

  // ---------------- press: click / pick a range / drag into the movie ----------------
  list.addEventListener('pointerdown',e=>{
    if(e.button!==0) return
    const n=e.target.closest('.ei-tile'); const t=n && tiles.get(n.dataset.h)
    if(!t) return
    const r=t.rec
    if(r.status==='bad'){ choose(r); return }
    const onThumb=!!e.target.closest('.ei-tile__th')
    const b=t.th.getBoundingClientRect(), D=r.meta?.duration ?? 0
    const fAt=ev=>Math.min(Math.max((ev.clientX-b.left)/Math.max(1,b.width),0),1)
    const f0=fAt(e), rg=ctx.rangeOf(r)
    press={t,x0:e.clientX,y0:e.clientY,f0,onThumb,mode:null,inRange:!!(rg && D && onThumb && f0*D>=rg.a && f0*D<=rg.b),pointer:e.pointerId}
    grab(n,e.pointerId)
    const move=ev=>{
      const p=press; if(!p) return
      const dx=ev.clientX-p.x0, dy=ev.clientY-p.y0
      if(!p.mode){
        if(p.inRange && Math.hypot(dx,dy)>=8) p.mode='drag'
        else if(onThumb && D && Math.abs(dx)>=6 && Math.abs(dx)>Math.abs(dy)) p.mode='pick'
        else if(Math.abs(dy)>=8 && Math.abs(dy)>=Math.abs(dx)) p.mode='drag'
        else if(!onThumb && Math.hypot(dx,dy)>=8) p.mode='drag'
        if(p.mode==='drag'){ skimEnd(t); off(); ctx.startInsertDrag(r,ctx.rangeOf(r),ev,n) ; press=null; return }
      }
      if(p.mode==='pick'){
        const f=fAt(ev), a=Math.min(p.f0,f)*D, bb=Math.max(p.f0,f)*D
        if(bb-a>=0.1){ ctx.setRange(r,{a,b:bb}); choose(r,{quiet:true}) }
        skimAt(t,ev)
      }
    }
    const up=ev=>{
      off()
      const p=press; press=null
      if(!p) return
      if(p.mode==='pick'){ const rg2=ctx.rangeOf(r); if(rg2) ctx.say(`${mss(rg2.b-rg2.a)} picked, ${mss(rg2.a)} to ${mss(rg2.b)}. Press E to add it.`); return }
      if(!p.mode){
        // a click: watch it as recorded from the clicked point
        const rg2=ctx.rangeOf(r)
        if(rg2 && !(p.inRange)) ctx.setRange(r,null)
        const from=p.onThumb && D ? fAt(ev)*D : (rg2?.a ?? 0)
        choose(r)
        skimEnd(t)
        void ctx.watch(r,{t:from,play:true})
      }
    }
    const cancel=()=>{ off(); press=null }
    function off(){ n.removeEventListener('pointermove',move); n.removeEventListener('pointerup',up); n.removeEventListener('pointercancel',cancel) }
    n.addEventListener('pointermove',move); n.addEventListener('pointerup',up); n.addEventListener('pointercancel',cancel)
  })
  function choose(r,{quiet=false}={}){
    const prev=current; current=r.handle
    if(prev!==current) for(const t of tiles.values()){ t.n.setAttribute('aria-selected',String(t.rec.handle===current)); t.n.tabIndex=t.rec.handle===current?0:-1 }
    if(!quiet) tiles.get(r.handle)?.n.focus({preventScroll:true})
  }
  list.addEventListener('contextmenu',e=>{
    const n=e.target.closest('.ei-tile'); const t=n && tiles.get(n.dataset.h)
    e.preventDefault()
    if(!t) return
    choose(t.rec)
    ctx.menus.tile(t.rec,{x:e.clientX,y:e.clientY})
  })
  // keyboard: one tab stop; arrows move, Enter watches, Shift+F10 menu
  list.addEventListener('keydown',e=>{
    const all=[...list.querySelectorAll('.ei-tile')]
    const i=all.indexOf(document.activeElement)
    if(i<0) return
    const cur=all[i]
    let j=null
    if(e.key==='ArrowRight') j=i+1
    else if(e.key==='ArrowLeft') j=i-1
    else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      const x=cur.getBoundingClientRect().left, dir=e.key==='ArrowDown'?1:-1
      const row=all.filter((t,k)=>dir>0 ? k>i && t.offsetTop>cur.offsetTop : k<i && t.offsetTop<cur.offsetTop)
      const lineTop=dir>0 ? Math.min(...row.map(t=>t.offsetTop)) : Math.max(...row.map(t=>t.offsetTop))
      const line=row.filter(t=>t.offsetTop===lineTop)
      const best=line.sort((a,b)=>Math.abs(a.getBoundingClientRect().left-x)-Math.abs(b.getBoundingClientRect().left-x))[0]
      j=best ? all.indexOf(best) : null
    }
    else if(e.key==='Home') j=0
    else if(e.key==='End') j=all.length-1
    else if(e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); const t=tiles.get(cur.dataset.h); if(t && t.rec.status!=='bad'){ choose(t.rec); void ctx.watch(t.rec,{t:ctx.rangeOf(t.rec)?.a ?? 0,play:true}) } return }
    else if(e.key==='ContextMenu' || e.key==='F10' && e.shiftKey){ e.preventDefault(); e.stopPropagation(); const t=tiles.get(cur.dataset.h); if(t) ctx.menus.tile(t.rec,{anchor:cur.querySelector('.ei-tile__th')}); return }
    if(j===null) return
    e.preventDefault(); e.stopPropagation()
    const n=all[Math.min(all.length-1,Math.max(0,j))]
    if(n){ const t=tiles.get(n.dataset.h); choose(t.rec); n.scrollIntoView({block:'nearest'}) }
  })
  list.addEventListener('focusin',e=>{ const n=e.target.closest?.('.ei-tile'); if(n && current!==n.dataset.h){ const t=tiles.get(n.dataset.h); if(t) choose(t.rec,{quiet:true}) } })

  // ---------------- head ----------------
  addRec.addEventListener('click',()=>ctx.addRecording())
  more.addEventListener('click',()=>{
    const first=ctx.library.files[0]
    ctx.openMenu([
      {label:'Show folder',icon:'folder-open',disabled:!first,why:'No clips in the folder yet',run:()=>ctx.reveal(first)},
      {sep:true},
      {label:'Sort by newest',checked:sort==='newest',run:()=>setSort('newest')},
      {label:'Sort by oldest',checked:sort==='oldest',run:()=>setSort('oldest')},
      {label:'Sort by longest',checked:sort==='longest',run:()=>setSort('longest')},
    ],'Clips folder',{anchor:more,alignRight:true})
  })
  function setSort(s){ sort=s; ctx.savePrefs({sort:s}); render() }
  sort=ctx.prefs.sort==='oldest'||ctx.prefs.sort==='longest' ? ctx.prefs.sort : 'newest'

  // ---------------- OS drop overlay ----------------
  function showDrop(n){
    const what=n===1 ? '1 video' : n>1 ? `${n} videos` : 'videos'
    const key=String(n)
    if(drop.dataset.k!==key){
      drop.dataset.k=key
      drop.replaceChildren(icon('download'),el('b','',`Drop to add ${what}`),el('span','',"They stay where they are. Soundstage lists them here under Added and doesn't copy them."))
    }
    drop.hidden=false
  }
  function hideDrop(){ drop.hidden=true }

  // refresh "Just now" once a minute while shown
  setInterval(()=>{ if(sec.isConnected && ctx.isOpen()) for(const t of tiles.values()) if(t.rec.lib && Date.now()-t.rec.mtime<120000) paintTile(t) },30000)

  return {el:sec,render,paintRec,showDrop,hideDrop,choose,
    get hover(){ return hover },
    get selected(){ return current ? tiles.get(current)?.rec ?? null : null },
    focus(){ const n=list.querySelector('.ei-tile[tabindex="0"]'); (n || addRec).focus({preventScroll:true}) },
    focusTile(h){ tiles.get(h)?.n.focus({preventScroll:true}) },
    tileRect(h){ return tiles.get(h)?.th.getBoundingClientRect() ?? null },
    cancelPress(){ if(!press) return false; press=null; return true },
  }
}
