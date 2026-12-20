// Updates dialog. Updates are automatic by default and run in the main
// process (updater.mjs owns the mode, release addresses, file names and
// paths); this page shows their state, offers Check / Download / Restart and
// update, and names an action only. The mode (Automatic / Download, then ask /
// Manual) is chosen in Settings › Behavior. Release notes are shown as plain
// text nodes, never markup. soundstage.updater.v1 now keeps only "skipped" (its
// old autoCheck field was the opt-in startup check and is ignored).
import {icon} from './icons.js'
const storageEntry='soundstage.updater.v1'
const VERSION=/^[0-9A-Za-z.-]{1,64}$/
function read(){
  try {
    const data=JSON.parse(localStorage.getItem(storageEntry) ?? 'null')
    if(data?.v!==1) return {skipped:null}
    return {skipped:typeof data.skipped==='string' && VERSION.test(data.skipped) ? data.skipped : null}
  } catch { return {skipped:null} }
}
const make=(tag,props={},...children)=>{
  const node=document.createElement(tag)
  for (const [key,value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key]=value
    else node.setAttribute(key,value)
  }
  node.append(...children)
  return node
}
const mb=bytes=>(bytes/1048576).toFixed(bytes<10485760 ? 1 : 0)
// Markdown-ish release notes to text: headings, bullets and paragraphs only.
function inline(text){
  // Links and images keep their text only; addresses are dropped, never shown as links.
  return text.replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g,'$1')
    .replace(/(\*\*|__)(.+?)\1/g,'$2').replace(/(^|[\s(])([*_])(\S(?:.*?\S)?)\2(?=$|[\s).,;:!?])/g,'$1$3')
    .replace(/`([^`]+)`/g,'$1').replace(/^>\s?/,'').trim()
}
function notes(text){
  const out=[]
  let list=null
  for (const raw of text.split('\n').slice(0,400)) {
    const line=raw.trimEnd()
    // Blank lines, table rules and horizontal rules separate blocks.
    if(!line.trim() || /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-') && line.includes('|') || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)){ list=null; continue }
    const heading=/^\s{0,3}#{1,6}\s+(.*)$/.exec(line), bullet=/^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line)
    if(heading){ list=null; out.push(make('h3',{},inline(heading[1]))) }
    else if(bullet){
      if(!list){ list=make('ul'); out.push(list) }
      list.append(make('li',{},inline(bullet[1])))
    } else {
      list=null
      // Table rows read as "cell · cell".
      const row=line.trim().startsWith('|') ? line.trim().replace(/^\||\|$/g,'').split('|').map(c=>inline(c)).filter(Boolean).join(' · ') : inline(line)
      if(row) out.push(make('p',{},row))
    }
  }
  return out
}

export function createUpdater({api,openers,indicators,connected,openBehavior=()=>{}}) {
  let view=null, prefs=read(), dismissed=null, returnFocus=null, confirming=false, busy=false, cancelling=false
  const $=id=>panel.querySelector('#'+id)
  const panel=make('dialog',{id:'updateDialog','aria-labelledby':'updateTitle','aria-describedby':'updateStatus'},
    make('div',{className:'upHead'},make('h2',{id:'updateTitle'},'Updates'),make('button',{type:'button',id:'updateClose','aria-label':'Close updates'},'×')),
    make('dl',{className:'upFacts'},
      make('dt',{},'Current version'),make('dd',{id:'updateCurrent'}),
      make('dt',{},'Installed as'),make('dd',{id:'updateMode'})),
    make('p',{id:'updateStatus',className:'upStatus',role:'status'}),
    make('p',{id:'updateError',className:'upError',role:'alert',hidden:true}),
    make('section',{id:'updateRelease',className:'upRelease',hidden:true,'aria-labelledby':'updateReleaseName'},
      make('div',{className:'upReleaseHead'},make('h3',{id:'updateReleaseName'}),make('span',{id:'updateReleaseMeta'})),
      make('p',{id:'updateSkipped',className:'upSkipped',hidden:true}),
      make('div',{id:'updateNotes',className:'upNotes',tabIndex:0,'aria-label':'Release notes'})),
    make('div',{id:'updateProgress',className:'upProgress',hidden:true},
      make('progress',{id:'updateBar',max:100,value:0,'aria-label':'Download progress'}),
      make('span',{id:'updateBytes'}),
      make('button',{type:'button',id:'updateCancel'},'Cancel')),
    make('div',{id:'updateReadyBox',className:'upReady',hidden:true},
      make('p',{id:'updateVerified',className:'upVerified'}),
      make('div',{id:'updateCommandRow',className:'upCommand',hidden:true},make('code',{id:'updateCommand'}),make('button',{type:'button',id:'updateCopy'},'Copy install command')),
      make('p',{id:'updateWhere',className:'upSub',hidden:true})),
    make('form',{id:'updateConfirm',className:'upConfirm',hidden:true,'aria-labelledby':'updateConfirmTitle','aria-describedby':'updateConfirmText'},
      make('h3',{id:'updateConfirmTitle'}),
      make('p',{id:'updateConfirmText'},'Soundstage disconnects you cleanly from the server, voice and any streams, then closes to install the update and opens again by itself.'),
      make('div',{},make('button',{type:'button',id:'updateConfirmCancel'},'Stay connected'),make('button',{id:'updateConfirmGo',className:'upDanger'},'Disconnect and install'))),
    make('div',{id:'updateActions',className:'upActions'},
      make('button',{type:'button',id:'updateCheck'},'Check for updates'),
      make('button',{type:'button',id:'updateSkip',hidden:true},'Skip this version'),
      make('button',{type:'button',id:'updateLater',hidden:true},'Later'),
      make('button',{type:'button',id:'updateReveal',hidden:true},'Show in folder'),
      make('button',{type:'button',id:'updateDownload',className:'primary',hidden:true},'Download update'),
      make('button',{type:'button',id:'updateInstall',className:'primary',hidden:true},'Install and restart')),
    // The mode itself is a Settings › Behavior choice (#updateAuto).
    make('p',{id:'updateAutoLine',className:'upSub upAutoLine'},make('span',{id:'updateAutoText'}),' ',
      make('button',{type:'button',id:'updateAutoGo',className:'oa-btn oa-btn--sm oa-btn--quiet'},'Change in Behavior')),
    make('p',{id:'updateSource',className:'upSub upSource'}))
  document.body.append(panel)
  const viewWatchers=new Set()

  // The mode lives in main; automatic until the first view says otherwise.
  const policy=()=>view?.policy ?? 'auto'
  // What the mode does in this build, in one or two sentences.
  function autoText(v){
    if(v?.autoOffByEnv || policy()==='manual') return 'Updates are manual. Soundstage looks for a new version only when you select Check for updates.'
    if(v?.selfUpdating===false) return 'Soundstage downloads and checks new versions in the background and tells you when one is ready. They are saved to Downloads.'
    return policy()==='ask' ? 'Soundstage downloads and checks new versions in the background. You choose when to restart and install.'
      : 'Soundstage downloads and checks new versions in the background and installs them when it starts, never during a call.'
  }
  function save(){
    try { localStorage.setItem(storageEntry,JSON.stringify({v:1,skipped:prefs.skipped})) } catch { /* memory only */ }
  }
  const offered=()=>view?.status==='available' && view.release?.newer ? view.release.version : null
  // A subtle dot, never a prompt: only for a newer release you did not skip
  // or set aside with Later in this run. A finished download keeps it.
  function badge(){
    const version=offered() ?? (view?.status==='ready' ? view.ready?.version : null)
    const show=!!version && version!==prefs.skipped && version!==dismissed
    const suffix=show ? ' · Update available' : ''
    for (const node of [...openers,...indicators]) {
      node.classList.toggle('hasUpdate',show)
      node.dataset.updateLabel??=node.getAttribute('aria-label') ?? ''
      node.dataset.updateTitle??=node.title
      if(node.dataset.updateLabel && node.getAttribute('aria-label')!==node.dataset.updateLabel+suffix) node.setAttribute('aria-label',node.dataset.updateLabel+suffix)
      if(node.dataset.updateTitle && node.title!==node.dataset.updateTitle+suffix) node.title=node.dataset.updateTitle+suffix
    }
    for (const node of openers) {
      const text=node.querySelector('.upLabel')
      if(text) text.textContent=show ? 'Update available' : 'Updates'
    }
  }
  function status(){
    const v=view
    if(!v) return 'Loading…'
    const r=v.release
    switch(v.status){
      case 'checking': return 'Checking GitHub Releases…'
      case 'current': return v.note ?? 'Soundstage is up to date.'
      case 'available': return r?.installable ? r.gaveUp ? `Soundstage v${r.version} didn’t install twice, so it won’t try again by itself today. You can still download and install it here.` : `Soundstage v${r.version} is available.` : `Soundstage v${r?.version} is available. ${r?.reason ?? ''}`.trim()
      case 'downloading': return `Downloading v${r?.version}…`
      case 'ready': return v.ready?.kind==='deb' ? `v${v.ready.version} is downloaded and verified. Install it with your package manager.`
        : v.ready?.applied ? `v${v.ready.version} is installed. Restart Soundstage to use the new version.`
        : v.ready?.staged ? `v${v.ready.version} is downloaded and verified. ${policy()!=='auto' || v.release?.gaveUp ? 'Restart to install it.' : v.mode==='appimage' ? 'It installs the next time Soundstage starts, or restart now.' : 'It installs when you quit Soundstage or the next time it starts, or restart now.'}`
        : `v${v.ready?.version} is downloaded and verified. Ready to install.`
      case 'installing': return 'Starting the update…'
      case 'error': return 'The last check did not finish.'
      default: return autoText(v)
    }
  }
  function render(){
    const v=view, r=v?.release, s=v?.status
    $('updateCurrent').textContent=v ? `v${v.version}` : ''
    $('updateMode').textContent=v?.modeLabel ?? ''
    $('updateStatus').textContent=status()
    const note=v?.note && s!=='current' ? ` ${v.note}` : ''
    if(note) $('updateStatus').textContent+=note
    $('updateError').hidden=!v?.error
    $('updateError').textContent=v?.error ?? ''
    // Release: the newest published one, with its notes.
    const showRelease=!!r && (r.newer || s==='current')
    $('updateRelease').hidden=!showRelease
    if(showRelease && $('updateRelease').dataset.version!==r.version+(r.newer?'+':'')){
      $('updateRelease').dataset.version=r.version+(r.newer?'+':'')
      $('updateReleaseName').textContent=r.newer ? r.name : `Latest published: ${r.name}`
      const date=r.published ? new Date(r.published).toLocaleDateString([],{year:'numeric',month:'short',day:'numeric'}) : ''
      $('updateReleaseMeta').textContent=[date,r.size ? `${mb(r.size)} MB` : ''].filter(Boolean).join(' · ')
      const body=notes(r.notes ?? '')
      $('updateNotes').replaceChildren(...(body.length ? body : [make('p',{},'No release notes.')]))
      $('updateNotes').scrollTop=0
    }
    const skipped=!!r?.newer && r.version===prefs.skipped
    $('updateSkipped').hidden=!skipped || !showRelease
    $('updateSkipped').textContent=skipped ? `You skipped v${r.version}. It is shown here because you checked; Soundstage will not point it out again.` : ''
    // Download progress.
    const p=v?.progress
    $('updateProgress').hidden=s!=='downloading'
    if(p){
      const pct=p.total ? Math.floor(p.received*100/p.total) : 0
      $('updateBar').value=pct
      $('updateBytes').textContent=`${pct}% · ${mb(p.received)} MB of ${mb(p.total)} MB`
    }
    // Verified file.
    const ready=s==='ready' || s==='installing' ? v.ready : null
    $('updateReadyBox').hidden=!ready
    if(ready){
      $('updateVerified').textContent=`SHA-256 verified · ${ready.name}`
      $('updateVerified').title=ready.sha256
      $('updateCommandRow').hidden=ready.kind!=='deb'
      $('updateCommand').textContent=ready.command ?? ''
      $('updateWhere').hidden=!ready.folder
      $('updateWhere').textContent=ready.kind==='deb' ? `Saved in ${ready.folder}. Run the command in a terminal, then restart Soundstage.` : ready.folder ? `Saved in ${ready.folder}.` : ''
    }
    // Actions.
    const working=busy || s==='checking' || s==='downloading' || s==='installing'
    $('updateCheck').hidden=s==='downloading' || s==='ready' || s==='installing'
    $('updateCheck').disabled=working
    $('updateCheck').textContent=s==='checking' ? 'Checking…' : 'Check for updates'
    const available=s==='available' && !!r?.newer
    $('updateDownload').hidden=!available || !r.installable
    $('updateDownload').disabled=working
    $('updateLater').hidden=!available && s!=='ready'
    $('updateSkip').hidden=!available || skipped
    if(s!=='downloading') cancelling=false
    $('updateCancel').disabled=cancelling
    $('updateCancel').textContent=cancelling ? 'Cancelling…' : 'Cancel'
    $('updateInstall').hidden=!ready || ready.kind==='deb'
    $('updateInstall').textContent=ready?.kind==='portable' ? 'Launch new version' : ready?.staged || ready?.applied ? 'Restart and update' : 'Install and restart'
    $('updateInstall').disabled=working || confirming
    $('updateReveal').hidden=!ready || !ready.folder
    $('updateAutoText').textContent=v?.autoOffByEnv ? 'Automatic updates are off for this run (SOUNDSTAGE_UPDATES=off).' : {auto:'Updates: Automatic.',ask:'Updates: Download, then ask.',manual:'Updates: Manual.'}[policy()]
    // The main-process test hook (SOUNDSTAGE_UPDATE_URL) is never silent.
    $('updateSource').textContent=v?.test ? 'Releases come from a local test server (SOUNDSTAGE_UPDATE_URL), not GitHub. Every download is still checked against its SHA-256 checksums.'
      : 'Releases come from github.com/bderkhan/soundstage-ts6. Every download is checked against the release’s SHA-256 checksums before it can be used.'
    badge()
    for(const fn of viewWatchers){ try { fn(view) } catch { /* watcher */ } }
  }
  function apply(next){
    if(next && typeof next==='object' && next.version) view=next
    render()
    // An action that needed a fresh gesture explains itself in place.
    if(next?.error && !next.version){ $('updateError').hidden=false; $('updateError').textContent=next.error }
  }
  async function run(op,arg){
    busy=true; render()
    let r
    try { r=await api.updater(op,arg) } catch { r={error:'The update request failed.'} }
    busy=false
    apply(r)
    return r
  }
  api.updates(next=>apply(next))

  // In-dialog confirmation before an install disconnects you.
  function confirm(){
    confirming=true
    $('updateConfirmTitle').textContent=`Disconnect from voice and install v${view?.ready?.version}?`
    $('updateConfirm').hidden=false
    $('updateActions').inert=true
    render()
    $('updateConfirmCancel').focus()
  }
  function closeConfirm(focus=true){
    if(!confirming) return
    confirming=false
    $('updateConfirm').hidden=true
    $('updateActions').inert=false
    render()
    if(focus && panel.open) ($('updateInstall').hidden ? $('updateClose') : $('updateInstall')).focus()
  }
  $('updateConfirmCancel').onclick=()=>closeConfirm()
  $('updateConfirm').onsubmit=async e=>{
    e.preventDefault()
    if(!confirming || $('updateConfirmGo').disabled) return
    $('updateConfirmGo').disabled=$('updateConfirmCancel').disabled=true
    const r=await run('install',true)
    $('updateConfirmGo').disabled=$('updateConfirmCancel').disabled=false
    closeConfirm(false)
    if(r?.error && !panel.open) open(null)
  }
  panel.addEventListener('cancel',e=>{ if(confirming){ e.preventDefault(); closeConfirm() } })
  panel.addEventListener('close',()=>{
    closeConfirm(false)
    const target=returnFocus
    returnFocus=null
    if(target?.isConnected && !target.closest('[hidden],[inert]')) target.focus()
  })
  $('updateClose').onclick=()=>panel.close()
  $('updateCheck').onclick=()=>run('check')
  $('updateDownload').onclick=async()=>{
    // Downloading a skipped version changes your mind about skipping it.
    if(offered() && offered()===prefs.skipped){ prefs.skipped=null; save() }
    await run('download')
    if(view?.status==='ready' && panel.open && !$('updateInstall').hidden) $('updateInstall').focus()
  }
  $('updateCancel').onclick=()=>{
    if(cancelling) return
    cancelling=true; render()
    void api.updater('cancel').then(apply)
  }
  $('updateLater').onclick=()=>{ dismissed=offered() ?? view?.ready?.version ?? null; panel.close() }
  $('updateSkip').onclick=()=>{
    const version=offered()
    if(!version) return
    prefs.skipped=version; save(); render()
    $('updateCheck').focus()
  }
  $('updateInstall').onclick=async()=>{
    if(connected()) return confirm()
    const r=await run('install',false)
    if(r?.confirm) confirm()
  }
  $('updateReveal').onclick=()=>run('reveal')
  $('updateCopy').onclick=async()=>{
    const text=$('updateCommand').textContent
    let copied=false
    try { await navigator.clipboard.writeText(text); copied=true }
    catch {
      const range=document.createRange(); range.selectNodeContents($('updateCommand'))
      getSelection().removeAllRanges(); getSelection().addRange(range)
      copied=document.execCommand('copy')
    }
    $('updateCopy').textContent=copied ? 'Copied' : 'Select and copy'
    setTimeout(()=>{ $('updateCopy').textContent='Copy install command' },2000)
  }
  $('updateAutoGo').onclick=()=>{ panel.close(); openBehavior() }

  async function open(from){
    if(panel.open) return
    returnFocus=from
    panel.showModal()
    $('updateClose').focus()
    apply(await api.updater('state'))
  }
  for (const node of openers) {
    node.replaceChildren(icon('download'),make('span',{className:'upLabel'},'Updates'))
    node.onclick=()=>open(node)
  }
  void api.updater('state').then(apply)
  // Automatic checks run in main; their results arrive through api.updates.
  return {open,close:()=>{ if(panel.open) panel.close() },
    // Settings › Behavior and the rail: the mode, the status line, its buttons.
    get view(){ return view },
    get checkedAt(){ return view?.checkedAt ?? null },
    onView(fn){ viewWatchers.add(fn); return ()=>viewWatchers.delete(fn) },
    // auto | ask | manual (main keeps it; a click is the gesture main needs).
    get policy(){ return policy() },
    async setPolicy(mode){
      if(view) view={...view,policy:mode}
      render()
      let r
      try { r=await api.updater('set-mode',mode) } catch { r=null }
      apply(r?.version ? r : await api.updater('state').catch(()=>null))
    },
    // In Automatic and Download, then ask a newer release also downloads
    // (main decides, as its own check does); in Manual it only checks.
    check:()=>run('check'),
    reveal:()=>run('reveal'),
    // Download, and install with it when asked (main installs only while you
    // are connected to nothing; else the dialog asks first).
    async download(install,from){
      const r=await run('download',install)
      if(r?.confirm){ await open(from); confirm() }
      return r
    },
    // Restart and update: at once, or after the dialog's own confirmation
    // while you are connected; a refusal shows in the dialog.
    async restartNow(from){
      if(!connected()){
        const r=await run('install',false)
        if(!r?.error && !r?.confirm) return
      }
      await open(from)
      if(connected() && view?.status==='ready') confirm()
    },
  }
}
