// What's new (wave030-expanded 2.3 A): a place on Home under Clip editor with
// the highlights of this version, bundled (whats-new.json through main's
// updater channel; no request). It opens by itself once, on the first Home
// after an update; not over a link you opened, a dialog, voice or a server:
// then its row is bold until you open it. Main keeps what was shown, so a
// reload or a second window never shows it again. Text nodes only.
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const ic=name=>{ const s=icon(name); s.classList.add('ic'); return s }
const el=(tag,cls,...kids)=>{ const n=document.createElement(tag); if(cls) n.className=cls; n.append(...kids); return n }
const btn=(cls,...kids)=>{ const n=el('button',cls,...kids); n.type='button'; return n }
const NOTES='https://github.com/bderkhan/soundstage-ts6/releases/tag/v'
const dated=d=>d.toLocaleDateString([],{month:'long',day:'numeric',...(d.getFullYear()===new Date().getFullYear() ? {} : {year:'numeric'})})
// "2026-12-16" is that calendar day everywhere, not midnight UTC.
const day=text=>{ const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(text ?? ''); return m ? dated(new Date(+m[1],m[2]-1,+m[3])) : '' }

// action(target): what a highlight's button does, or null when this build
// has no such place (then there is no button). askLink: the link question.
export function mountWhatsNew({api,updater,inVoice,action,askLink}){
  const main=document.querySelector('main'), pane=el('div','wn-pane'), home=$('homePane')
  pane.id='newsPane'; pane.hidden=true; pane.tabIndex=0
  pane.setAttribute('role','region'); pane.setAttribute('aria-labelledby','newsTitle')
  home.after(pane)
  const place=btn('oa-row',ic('list'),el('span','lbl','What’s new')), link=btn('oa-btn oa-btn--quiet',ic('list'),'What’s new')
  place.id='whatsNewPlace'; link.id='whatsNewOpen'
  $('editorPlace').after(place); $('editorOpen').after(link)
  let on=false, data=null, tried=false
  const shell=()=>main.dataset.sh
  // The Clip editor shows in Home's place: its own row is the current one.
  const editor=()=>main.classList.contains('snSolo')

  function items(r){
    return el('ol','wn__list',...r.highlights.slice(0,5).map((h,i)=>{
      const n=el('span','wn__n',String(i+1).padStart(2,'0')), li=el('li','wn__item',n,el('b','',h.title),el('p','',h.body))
      const go=h.action && action(h.action.target)
      n.setAttribute('aria-hidden','true')
      if(go){ const b=btn('oa-btn oa-btn--sm oa-btn--outline',h.action.label); b.onclick=go; li.append(b) }
      return li
    }))
  }
  const fixes=r=>r.fixes?.length ? [el('div','wn__fix',el('h4','','Also in this update'),el('ul','',...r.fixes.slice(0,8).map(f=>el('li','',f))))] : []
  function older(r,open){
    const row=btn('',el('b','',r.version),el('span','',day(r.date)),ic('chevron-right')), body=el('div','wn__past',el('h3','',r.title),items(r),...fixes(r))
    const set=v=>{ row.setAttribute('aria-expanded',String(v)); body.hidden=!v }
    body.id='news-'+r.version.replace(/[^0-9A-Za-z-]/g,'-'); row.setAttribute('aria-controls',body.id)
    row.onclick=()=>set(body.hidden)
    set(open)
    return el('div','',row,body)
  }
  function paint(){
    const [top,...rest]=data.releases, at=data.updated?.at ? new Date(data.updated.at) : null
    const title=el('h2','wn__title',top?.title ?? 'No highlights for this version')
    title.id='newsTitle'; title.tabIndex=-1
    const when=at ? `Updated ${at.toDateString()===new Date().toDateString() ? 'today' : dated(at)}` : day(top?.date)
    const full=btn('oa-btn oa-btn--sm oa-btn--quiet',ic('external-link'),'Full release notes')
    full.onclick=()=>askLink(NOTES+(top?.version ?? data.version))
    pane.replaceChildren(el('div','wn',
      el('div','wn__eyebrow',...(when ? [el('span','',when)] : []),el('span','num',at ? `${data.updated.from} → ${data.version}` : top?.version ?? data.version)),
      title,...(top ? [items(top),...fixes(top)] : []),el('div','wn__foot',full),
      // Skipped a version or two: those that are also new to you are open.
      ...(rest.length ? [el('div','wn__older',...rest.map(r=>older(r,data.fresh.includes(r.version))))] : [])))
    pane.scrollTop=0
  }
  // servers.js paints Home; this puts the page in its place while it is open.
  function show(){
    const here=on && shell()==='home' && !editor()
    if(shell()==='home') home.hidden=here
    pane.hidden=!here
    place.hidden=$('editorPlace').hidden
    if(here){
      place.setAttribute('aria-current','page'); $('homePlace').removeAttribute('aria-current')
      $('homeKind').replaceChildren(ic('list')); $('homeTitle').textContent='What’s new'; $('homeTopic').textContent=data.version
    }else if(place.hasAttribute('aria-current')){
      place.removeAttribute('aria-current')
      if(!editor()) $('homePlace').setAttribute('aria-current','page')
    }
    place.classList.toggle('is-unread',!here && !!updater.view?.whatsNew)
  }
  // Seen once it is really on screen (Soundstage may start in the tray).
  function seen(){
    if(document.visibilityState!=='visible') return document.addEventListener('visibilitychange',seen,{once:true})
    if(updater.view?.whatsNew) void api.updater('whats-new-seen').catch(()=>{})
  }
  async function open(){
    const r=await api.updater('whats-new').catch(()=>null)
    if(!Array.isArray(r?.releases)) return
    data=r
    // Home first: it leaves the Clip editor, or a server's view (you stay in it).
    $('homePlace').click()
    if(shell()!=='home') return
    on=true; tried=true
    paint(); show()
    $('newsTitle').focus({preventScroll:true})
    seen()
  }
  place.onclick=link.onclick=()=>void open()
  $('bhWhatsNew').onclick=()=>{ $('settings').close(); void open() }
  document.addEventListener('soundstage:whats-new',()=>void open())
  document.addEventListener('soundstage:home',()=>{ on=false })
  document.addEventListener('soundstage:shell',()=>{ if(shell()!=='home') on=false; show(); offer() })
  new MutationObserver(show).observe(main,{attributeFilter:['class']})
  // Enter on plain Home joins the last server (servers.js); not from here.
  addEventListener('keydown',e=>{ if(e.key==='Enter' && !pane.hidden && (document.activeElement===document.body || document.activeElement===main)) e.stopPropagation() },true)

  // ---- By itself, once: the first Home of this start, nothing in the way.
  function offer(){
    const v=updater.view
    if(tried || !v) return
    if(!v.whatsNew || !v.whatsNewOpens || shell()!=='home' || inVoice()){ tried=true; return }
    if(editor() || document.querySelector('dialog[open],:popover-open')) return
    void open()
  }
  updater.onView(()=>{ show(); offer() })
  document.addEventListener('close',()=>setTimeout(offer),true)
  show()
  return {open}
}
