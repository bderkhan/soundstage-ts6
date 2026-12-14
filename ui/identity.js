// Identity panel. Receives safe metadata only (UIDs, level, storage mode,
// lock state) from the main process; the private key never reaches this page.
// Export and import go through native file dialogs opened by the main process.
const BADGES={encrypted:'Saved securely','memory-only':'Temporary (memory only)'}
const make=(tag,props={},...children)=>{
  const node=document.createElement(tag)
  for (const [key,value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key]=value
    else node.setAttribute(key,value)
  }
  node.append(...children)
  return node
}

export function createIdentity({api,openers}) {
  let info=null, upgrading=null, ticker, confirmState=null, returnFocus=null, loading
  const $=id=>panel.querySelector('#'+id)
  const panel=make('dialog',{id:'identityPanel','aria-labelledby':'identityTitle','aria-describedby':'identityStatus'},
    make('div',{className:'idHead'},make('h2',{id:'identityTitle'},'Identity'),make('button',{type:'button',id:'identityClose','aria-label':'Close identity'},'×')),
    make('p',{id:'identityBadge',className:'idBadge'}),
    make('p',{id:'identityStatus',className:'idStatus'}),
    make('div',{id:'identityLockedActions',className:'idRow',hidden:true},make('button',{type:'button',id:'identityRetry'},'Try again')),
    make('div',{id:'identityDetails'},
      make('label',{htmlFor:'identityUid'},'Unique ID · TeamSpeak 6'),
      make('div',{className:'idRow'},make('input',{id:'identityUid',readOnly:true,spellcheck:false}),make('button',{type:'button',id:'identityCopy'},'Copy')),
      make('p',{className:'idSub'},'TeamSpeak 3 ID ',make('bdi',{id:'identityUid3'})),
      make('div',{className:'idLevel'},
        make('div',{},make('span',{},'Security level'),make('strong',{id:'identityLevel'})),
        make('label',{htmlFor:'identityTarget'},'Upgrade to'),
        make('input',{type:'number',id:'identityTarget',inputMode:'numeric','aria-describedby':'identityLevelHint'}),
        make('button',{type:'button',id:'identityUpgrade'},'Upgrade')),
      make('p',{id:'identityLevelHint',className:'idSub'}),
      make('div',{id:'identityProgress',className:'idProgress',hidden:true},
        make('progress',{id:'identityBar','aria-label':'Upgrading security level'}),
        make('span',{id:'identityElapsed'}),
        make('button',{type:'button',id:'identityCancel'},'Cancel upgrade'))),
    make('div',{id:'identityActions',className:'idActions'},
      make('button',{type:'button',id:'identityExport'},'Export…'),
      make('button',{type:'button',id:'identityImport'},'Import…'),
      make('button',{type:'button',id:'identityReset',className:'idDanger'},'New identity…')),
    make('p',{id:'identityNote',className:'idNote',role:'status'}),
    make('form',{id:'identityConfirm',className:'idConfirm',hidden:true,'aria-labelledby':'identityConfirmTitle','aria-describedby':'identityConfirmText'},
      make('h3',{id:'identityConfirmTitle'}),
      make('p',{id:'identityConfirmText'}),
      make('p',{id:'identityConfirmDetail',className:'idSub'}),
      make('div',{},make('button',{type:'button',id:'identityConfirmCancel'},'Cancel'),make('button',{id:'identityConfirmGo'}))))
  document.body.append(panel)

  const note=(text,error=false)=>{ $('identityNote').textContent=text; $('identityNote').classList.toggle('error',error) }
  const elapsed=()=>{
    if(!upgrading) return
    const s=Math.floor((performance.now()-upgrading.started)/1000)
    $('identityElapsed').textContent=`Working toward level ${upgrading.target} · ${s<60?s+' s':Math.floor(s/60)+' min '+s%60+' s'}`
  }
  function chip(){
    const mode=!info?null:info.locked?'locked':info.storage
    for (const node of openers) {
      node.textContent=!info?'Identity':`Identity · ${info.locked?'Locked':BADGES[info.storage]}`
      if(mode) node.dataset.mode=mode
    }
  }
  function render(){
    chip()
    if(!info) return
    const locked=info.locked, temporary=info.storage==='memory-only', busy=!!upgrading || !!confirmState
    $('identityBadge').textContent=locked?'Identity locked':BADGES[info.storage]
    $('identityBadge').dataset.mode=locked?'locked':info.storage
    $('identityStatus').textContent=locked?info.lockReason:temporary?info.reason:'Encrypted with your system keychain. Only your user account on this computer can unlock it.'
    // Try again only where it can work; the lock text never names a missing button.
    $('identityLockedActions').hidden=!locked || !info.retryable
    $('identityDetails').hidden=locked
    if(!locked){
      $('identityUid').value=info.uid
      $('identityUid3').textContent=info.uid3
      $('identityLevel').textContent=info.level
      const target=$('identityTarget'), max=info.cap, min=Math.min(info.level+1,max)
      target.min=min; target.max=max
      if(!upgrading && (+target.value<min || +target.value>max || !target.value)) target.value=Math.min(Math.max(14,min),max)
      $('identityLevelHint').textContent=info.level>=max?`Level ${max} is the highest Soundstage offers.`:`Choose ${min}–${max}. Some servers require a minimum level. Each level doubles the time: above 24 can take many minutes.`
      $('identityUpgrade').disabled=target.disabled=busy || info.level>=max
      $('identityProgress').hidden=!upgrading
      $('identityCancel').disabled=!!upgrading?.cancelling
      $('identityCancel').textContent=upgrading?.cancelling?'Cancelling…':'Cancel upgrade'
    }
    $('identityExport').hidden=locked
    $('identityReset').textContent=locked?'Use a new identity…':'New identity…'
    for (const id of ['identityExport','identityImport','identityReset','identityRetry']) $(id).disabled=busy || info.connected
    $('identityActions').title=info.connected?'Disconnect to export, import or replace your identity.':''
    if(info.connected && !$('identityNote').textContent) note('Disconnect to export, import or replace your identity.')
  }
  async function refresh(){
    const turn=loading=api.identity('info').then(r=>{ if(r?.info) info=r.info; return r })
    const r=await turn
    if(turn===loading){ render(); if(r?.error) note(r.error,true) }
    return info
  }
  function apply(r){ if(r?.info) info=r.info; render() }

  // In-panel confirmation: everything else is inert until the user chooses.
  function confirm({title,text,detail='',go,danger=false,run,cancel,from}){
    confirmState={run,cancel,from}
    $('identityConfirmTitle').textContent=title
    $('identityConfirmText').textContent=text
    $('identityConfirmDetail').textContent=detail
    $('identityConfirmGo').textContent=go
    $('identityConfirmGo').className=danger?'idDanger':'primary'
    for (const id of ['identityDetails','identityActions','identityLockedActions']) $(id).inert=true
    $('identityConfirm').hidden=false
    note('')
    render()
    $('identityConfirmCancel').focus()
  }
  function closeConfirm(){
    const state=confirmState
    confirmState=null
    $('identityConfirm').hidden=true
    for (const id of ['identityDetails','identityActions','identityLockedActions']) $(id).inert=false
    render()
    const target=state?.from
    if(target && !target.disabled && !target.hidden && panel.open) target.focus()
    else if(panel.open) $('identityClose').focus()
    return state
  }
  $('identityConfirmCancel').onclick=()=>{ closeConfirm()?.cancel?.() }
  $('identityConfirm').onsubmit=async e=>{
    e.preventDefault()
    const state=confirmState
    if(!state || $('identityConfirmGo').disabled) return
    $('identityConfirmGo').disabled=$('identityConfirmCancel').disabled=true
    let r
    try { r=await state.run() } catch { r={error:'Identity action failed. Nothing was changed.'} }
    $('identityConfirmGo').disabled=$('identityConfirmCancel').disabled=false
    if(confirmState===state) closeConfirm()
    if(r?.info) info=r.info
    render()
    if(r?.error) note(r.error,true)
    else if(r?.done) note(r.done)
  }
  panel.addEventListener('cancel',e=>{
    if(confirmState){ e.preventDefault(); closeConfirm()?.cancel?.() }
  })
  panel.addEventListener('close',()=>{
    if(confirmState) closeConfirm()?.cancel?.()
    note('')
    const target=returnFocus
    returnFocus=null
    if(target?.isConnected && !target.closest('[hidden],[inert]')) target.focus()
  })
  $('identityClose').onclick=()=>panel.close()

  $('identityCopy').onclick=async()=>{
    const value=$('identityUid').value
    let copied=false
    try { await navigator.clipboard.writeText(value); copied=true }
    catch {
      $('identityUid').select()
      copied=document.execCommand('copy')
      $('identityCopy').focus()
    }
    note(copied?'Unique ID copied.':'Could not copy. Select the ID and copy it manually.',!copied)
  }
  $('identityRetry').onclick=async()=>{
    note('')
    const r=await api.identity('retry')
    apply(r)
    note(r?.error || (info?.locked?'Still locked. Unlock your keyring, import a backup or use a new identity.':'Identity unlocked.'),!!r?.error || !!info?.locked)
  }
  $('identityExport').onclick=()=>confirm({
    from:$('identityExport'),
    title:'Export your identity?',
    text:'The file contains your private key. Anyone who has it can join servers as you, with your permissions and groups. Store it somewhere private and never share it.',
    detail:'Soundstage writes it readable only by your user account where the system allows.',
    go:'Choose location…',
    run:async()=>{
      const r=await api.identity('export')
      return r?.exported?{...r,done:`Exported to ${r.exported}. Keep this file private.`}:r?.cancelled?{...r,done:'Export cancelled.'}:r
    },
  })
  $('identityImport').onclick=async()=>{
    note('')
    const from=$('identityImport')
    from.disabled=true
    let r
    try { r=await api.identity('import') } finally { from.disabled=false }
    apply(r)
    if(r?.error) return note(r.error,true)
    if(!r?.confirm) return
    const c=r.confirm
    confirm({
      from,
      title:'Replace your identity?',
      text:c.replaces?`Servers will see you as the imported identity. Your current identity${c.saved?' saved on this computer':''} is permanently replaced unless you exported it.`:'Servers will see you as the imported identity.',
      detail:`Importing ${c.uid} (level ${c.level})${c.replaces?` · replacing ${c.replaces}`:''}`,
      go:'Replace identity',
      danger:true,
      run:async()=>{ const r=await api.identity('import-confirm'); return r?.imported?{...r,done:'Identity imported.'}:r },
      cancel:()=>void api.identity('import-cancel'),
    })
  }
  $('identityReset').onclick=()=>confirm({
    from:$('identityReset'),
    title:info?.locked?'Use a new identity?':'Create a new identity?',
    text:info?.locked?'Soundstage creates a new identity. The unreadable saved file is kept beside it for recovery.':'Your current identity is permanently replaced. Servers will treat you as a new user: permissions, groups and bans tied to the old identity no longer apply. Export it first to keep it.',
    detail:info?.uid?`Replacing ${info.uid}`:'',
    go:'Replace with new identity',
    danger:true,
    run:async()=>{ const r=await api.identity('reset',{confirm:true}); return r?.reset?{...r,done:'New identity created.'}:r },
  })
  $('identityUpgrade').onclick=async()=>{
    const target=Number($('identityTarget').value)
    if(!Number.isInteger(target) || target<+$('identityTarget').min || target>+$('identityTarget').max) return note(`Choose a level from ${$('identityTarget').min} to ${$('identityTarget').max}.`,true)
    note('')
    upgrading={target,started:performance.now()}
    render(); elapsed()
    ticker=setInterval(elapsed,1000)
    $('identityCancel').focus()
    let r
    try { r=await api.identity('upgrade',{target}) } catch { r={error:'Identity action failed. Nothing was changed.'} }
    clearInterval(ticker)
    const hadFocus=panel.contains(document.activeElement) && document.activeElement.id==='identityCancel'
    upgrading=null
    apply(r)
    if(r?.error) note(r.error,true)
    else if(r?.cancelled) note('Upgrade cancelled. Your identity is unchanged.')
    else note(`Security level is now ${r.upgraded}.${info?.storage==='encrypted'?' Saved securely.':''}`)
    if(hadFocus || !panel.contains(document.activeElement)) $('identityUpgrade').focus()
  }
  $('identityTarget').onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); $('identityUpgrade').click() } }
  $('identityCancel').onclick=()=>{
    if(!upgrading || upgrading.cancelling) return
    upgrading.cancelling=true
    render()
    void api.identity('cancel-upgrade')
  }

  for (const node of openers) node.onclick=()=>open(node)
  async function open(from){
    if(panel.open) return
    returnFocus=from
    note('')
    panel.showModal()
    $('identityClose').focus()
    await refresh()
  }
  void refresh()
  return {open,refresh,close:()=>{ if(panel.open) panel.close() }}
}
