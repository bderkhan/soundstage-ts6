// Streamer-Safe Mode settings page and wiring (contract-026 §7.5, plan
// §2.5). The engine is in main (streamer.mjs, stage.streamer): it protects
// every window from capture where the OS can (Windows, macOS) and pushes its
// state ('streamer-event'); this page applies it to the DOM through
// ui/streamer-mode.js (dots and bars over tagged nodes, never blur) and to
// the tally rack's Safe bug.
//
//  - Master switch (and Ctrl Alt S anywhere in the window). Arming never
//    needs a gesture; turning it off and every setting do (the preload
//    checks), so a page script cannot quietly switch protection off.
//  - "When I share a whole screen": capture-policy.mjs arms before the
//    share starts and turns it off when that share ends (if it armed it).
//  - Live preview: "You, what you see" and "Live, what viewers see", small
//    copies of the sidebar and DM column rendered with the same redaction.
//  - Hide categories (passwords are always hidden while armed).
//  - Tags other panes' sensitive nodes (addresses, UIDs, IPs, keys, DMs)
//    with data-sensitive as they appear, so the redaction CSS covers them.
import {streamer} from './streamer-mode.js'
import {tally} from './tally.js'
import {uiIcon} from './ts-icons.js'
const api=window.stage
const $=id=>document.getElementById(id)
function el(tag,props={},...kids){
  const node=document.createElement(tag)
  for(const [k,v] of Object.entries(props)){
    if(v===undefined || v===null || v===false) continue
    if(k==='text') node.textContent=v
    else if(k==='class') node.className=v
    else if(k in node && typeof v!=='string') node[k]=v
    else node.setAttribute(k,v)
  }
  node.append(...kids.filter(k=>k!=null && k!==false && k!==0 && k!==''))
  return node
}
const ROWS=[
  {cats:['address','uid','ip'],label:'Server addresses, IDs and IPs'},
  {cats:['invite'],label:'Invites and passwords'},  // passwords: always hidden while armed
  {cats:['dm'],label:'Direct message text',hint:'reveal for 10 s'},
  {cats:['ai-key','banner'],label:'AI agent keys and server banners'},
  {chimes:true,label:'Notification sounds'},
]
// Not a choice: overlay toasts (overlay.mjs cleanToast) and desktop
// notifications (notifications.mjs) while Streamer Mode is on.
const ALWAYS=[
  [{id:'smOverlay'},'Game overlay','Names and message text are hidden in overlay toasts while Streamer Mode is on.'],
  [{id:'smDesktop'},'Desktop notifications','They say only “New message” while Streamer Mode is on.'],
]
const NOTE={
  win:'Hidden windows also turn black in your own recordings and remote-desktop apps. The browser pop-out viewer can’t be hidden. Shares started in OBS or Discord aren’t detected, so turn this on yourself.',
  linuxLead:'Linux can’t hide windows from screen capture.',
  linux:' Soundstage hides the items on the right, but everything else in its windows shows on your stream. Shares started in OBS or Discord aren’t detected, so turn this on yourself.',
}
// Other panes' nodes that show something sensitive (their files are owned by
// other lanes): tagged here as they appear.
const TAGS=[
  ['#address, .savedPick bdi, #serverTip, #upFact-server','address'],
  ['#password, #key, #fileKey','password'],
  ['#identityUid, #identityUid3, .idItemUid, #upFact-uid, .inboxUid, .umUid, #adminBanUID','uid'],
  ['.adminBans .adminValue','uid ip'],
  ['.adminSecretValue, .adminMasked','invite password'],
  ['.inboxText, #inboxBody, .inboxSubject, .inboxReadSubject','dm'],
  ['#modAlert :is(.modPoke, .modOlder)>bdi','dm'],  // poke text
]
const REVEAL_MS=10000

// context(): {server, channel, address, nickname} for the preview (live data while connected).
export function mountStreamer({context,warn}){
  let view={armed:false,reason:null,osProtection:false,platform:'',autoScreen:true,muteChimes:true,protect:{main:true,windows:true},hide:[]}
  let busy=false

  // ---- Tab and page head
  const tab=$('settingsTabStreamer'), pane=$('settingsStreamer'), slot=$('settingsSlotStreamer')
  tab.hidden=false
  const head=pane.querySelector('.settingsPageHead')
  const h3=head.querySelector('h3')
  const lead=el('p',{text:'Hides addresses, passwords, keys and private messages while you stream or share your screen.'})
  const master=el('button',{type:'button',role:'switch',class:'oa-switch',id:'smMaster','aria-checked':'false','aria-label':'Streamer Mode','aria-keyshortcuts':'Control+Alt+S'})
  const kbd=el('span',{class:'smKbd','aria-hidden':'true'},el('kbd',{class:'oa-kbd',text:'Ctrl'}),el('kbd',{class:'oa-kbd',text:'Alt'}),el('kbd',{class:'oa-kbd',text:'S'}))
  head.classList.add('smHead')
  head.replaceChildren(el('div',{class:'smHeadText'},h3,lead),el('div',{class:'smHeadActions'},kbd,master))
  const status=el('p',{class:'smStatus',id:'smStatus',role:'status'})

  // ---- Preview pair
  function mini(live){
    const bug=live?el('span',{class:'oa-bug is-rec',text:'Live'}):el('span',{class:'oa-bug is-plate',text:'You'})
    const f={server:el('b',{class:'smServer'}),address:el('span',{'data-mini':'address'}),channel:el('span',{class:'smChan'}),
      invite:el('span',{'data-mini':'invite',text:'Invite link + password'}),
      dmName:el('b',{text:'Direct message'}),dm:el('span',{'data-mini':'dm',text:'meet in Lobby at 9, here’s the password'}),
      key:el('span',{'data-mini':'ai-key',text:'Saved, ends in a1B2'})}
    const scr=el('div',{class:'smScr','aria-hidden':'true'},
      el('div',{class:'r1'},el('i',{class:'w'}),el('i'),el('i')),
      el('div',{class:'r2'},f.server,f.address,f.channel,f.invite),
      el('div',{class:'r3'},el('span',{text:'Direct messages'}),el('div',{class:'dm'},f.dmName,f.dm),el('div',{class:'dm'},el('b',{text:'AI agent key'}),f.key)))
    const box=el('figure',{class:'smMini'+(live?' is-live':''),id:live?'smPreviewLive':'smPreviewYou'},
      el('figcaption',{class:'lab'},bug,el('span',{text:live?'What viewers see':'What you see'})),scr)
    return {box,f}
  }
  const you=mini(false), live=mini(true)
  const pair=el('div',{class:'smPair',role:'group','aria-label':'Preview: what you see and what viewers see'},you.box,live.box)

  // ---- Turn on
  function switchRow(id,label,hint){
    const sw=el('button',{type:'button',role:'switch',class:'oa-switch',id,'aria-checked':'false'})
    const text=el('span',{class:'smLabel',text:label})
    const small=el('small',{text:hint||''})
    const row=el('div',{class:'smRow'},sw,text,small)
    sw.setAttribute('aria-label',label)
    return {row,sw,small}
  }
  const auto=switchRow('smAutoScreen','When I share a whole screen','off when the share ends')
  const hideWin=switchRow('smProtect','Hide Soundstage windows from capture','')
  const note=el('div',{class:'oa-note smNote',id:'smOsNote'})
  // ---- Hide
  const checks=ROWS.map((r,i)=>{
    const box=el('button',{type:'button',role:'checkbox',class:'oa-check',id:'smHide'+i,'aria-checked':'true'},uiIcon('check','ic'))
    box.setAttribute('aria-label',r.label)
    const row=el('div',{class:'smRow'},box,el('span',{class:'smLabel',text:r.label}),r.hint && el('small',{text:r.hint}))
    return {r,box,row}
  })
  slot.replaceChildren(el('div',{class:'oa smPage'},status,pair,
    el('div',{class:'smCols'},
      el('section',{'aria-labelledby':'smTurnOn'},el('h4',{class:'smSect',id:'smTurnOn',text:'Turn on'}),auto.row,hideWin.row,note),
      el('section',{'aria-labelledby':'smHideHead'},el('h4',{class:'smSect',id:'smHideHead',text:'Hide'}),...checks.map(c=>c.row),
        ...ALWAYS.map(([at,label,words])=>el('div',{class:'smRow smAlways',...at},el('span',{class:'smLabel'},label,el('span',{class:'smWords',text:words})),el('small',{text:'Always'})))))))

  // ---- Paint from the engine's state
  function paint(){
    const armed=!!view.armed, hide=new Set(view.hide)
    master.setAttribute('aria-checked',String(armed)); master.disabled=busy
    status.replaceChildren(...(armed?[el('span',{class:'oa-bug is-plate',text:'Safe'}),
      el('span',{text:view.reason==='screen-share'?'On while you share your screen. It turns off when the share ends.':'On. The items ticked under Hide are hidden in every Soundstage window.'})]
      :[]))
    status.hidden=!armed
    auto.sw.setAttribute('aria-checked',String(!!view.autoScreen)); auto.sw.disabled=busy
    const os=!!view.osProtection
    hideWin.sw.setAttribute('aria-checked',String(os && !!view.protect?.main && !!view.protect?.windows))
    hideWin.sw.disabled=busy || !os
    hideWin.row.classList.toggle('is-off',!os)
    hideWin.small.textContent=os?'':'Not on Linux'
    note.replaceChildren(uiIcon('circle-alert'),os?el('span',{text:NOTE.win}):el('span',{},el('b',{text:NOTE.linuxLead}),NOTE.linux))
    for(const {r,box} of checks){
      const on=r.chimes ? !!view.muteChimes : r.cats.every(c=>hide.has(c))
      box.setAttribute('aria-checked',String(on)); box.classList.toggle('is-off',!on); box.disabled=busy
    }
    // Live preview: the categories that would be hidden.
    for(const cat of ['address','uid','ip','invite','dm','ai-key','banner']) live.box.toggleAttribute('data-prev-'+cat,hide.has(cat))
    const c=context?.() ?? {}
    for(const {f} of [you,live]){
      f.server.textContent=c.server || 'Your server'
      f.address.textContent=c.address || 'ts.example.net:9987'
      f.channel.textContent='# '+(c.channel || 'Lobby')
    }
  }
  function receive(v){
    if(!v || typeof v!=='object') return
    view={...view,...v,hide:Array.isArray(v.hide)?v.hide:view.hide}
    streamer.apply({armed:!!view.armed,hide:view.hide})
    safeBug()
    paint()
  }
  // The rack's Safe bug: plate "Safe" while armed (auto-armed says why), an
  // unlit slot while off; pressing it toggles.
  function safeBug(){
    if(view.armed) tally.set('safe',{tone:'plate',icon:'shield-check',text:'Safe',action:toggle,
      label:view.reason==='screen-share'?'Streamer Mode, on while you share your screen. Turn off':'Streamer Mode on. Turn off',
      title:view.reason==='screen-share'?'Streamer Mode, on while you share your screen':'Streamer Mode on'})
    else tally.set('safe',{tone:'off',icon:'shield',text:'Safe',label:'Streamer Mode off. Turn on',title:'Streamer Mode off (Ctrl Alt S)',action:toggle})
  }
  async function call(op,arg){
    busy=true; paint()
    const r=await api.streamer(op,arg).catch(()=>({error:'Streamer Mode is unavailable.'}))
    busy=false
    if(r?.error) warn?.(r.error)
    if(r?.value) receive(r.value); else paint()
    return r
  }
  async function toggle(){ return call(view.armed?'disarm':'arm') }
  master.onclick=()=>void toggle()
  auto.sw.onclick=()=>void call('set',{autoScreen:!view.autoScreen})
  hideWin.sw.onclick=()=>{ const on=!(view.protect?.main && view.protect?.windows); void call('set',{protect:{main:on,windows:on}}) }
  for(const {r,box} of checks) box.onclick=()=>{
    const on=box.getAttribute('aria-checked')!=='true'
    void call('set',r.chimes?{muteChimes:on}:{hide:Object.fromEntries(r.cats.map(c=>[c,on]))})
  }
  // Ctrl Alt S anywhere in the window (a key press counts as a gesture).
  addEventListener('keydown',e=>{
    if(e.repeat || !e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey || e.code!=='KeyS') return
    e.preventDefault(); e.stopPropagation()
    void toggle()
  },true)
  api.streamerEvents(receive)
  tally.safe(toggle)
  void api.streamer('state').then(r=>{ if(r?.value) receive(r.value); else { safeBug(); paint() } },()=>{ safeBug(); paint() })
  // Preview text follows the connection while the page is open.
  api.listen(kind=>{ if((kind==='state' || kind==='ended') && !pane.hidden) paint() })
  new MutationObserver(()=>{ if(!pane.hidden) paint() }).observe(pane,{attributes:true,attributeFilter:['hidden']})

  // ---- Sensitive tags for nodes other files create
  function tag(root){
    for(const [sel,cats] of TAGS){
      if(root.nodeType===1 && root.matches(sel) && root.getAttribute('data-sensitive')!==cats) root.setAttribute('data-sensitive',cats)
      for(const n of root.querySelectorAll?.(sel) ?? []) if(n.getAttribute('data-sensitive')!==cats && !n.hasAttribute('data-sensitive-shown')) n.setAttribute('data-sensitive',cats)
    }
  }
  tag(document.body)
  new MutationObserver(list=>{ for(const m of list) for(const n of m.addedNodes) if(n.nodeType===1) tag(n) }).observe(document.body,{childList:true,subtree:true})

  // ---- Direct messages: select a hidden message to read it for 10 s.
  document.addEventListener('click',e=>{
    if(!streamer.hidden('dm')) return
    const node=e.target.closest?.('#messages [data-sensitive~="dm"], .inboxText[data-sensitive~="dm"], #modAlert [data-sensitive~="dm"]')
    if(!node) return
    const cats=node.getAttribute('data-sensitive')
    node.removeAttribute('data-sensitive'); node.setAttribute('data-sensitive-shown',cats)
    setTimeout(()=>{ node.setAttribute('data-sensitive',cats); node.removeAttribute('data-sensitive-shown') },REVEAL_MS)
  },true)

  return {
    // Notification sounds stay quiet while armed with "Notification sounds" ticked.
    mutesChimes:()=>!!view.armed && !!view.muteChimes,
    get armed(){ return !!view.armed },
  }
}
