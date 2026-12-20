// Identity manager. Receives safe metadata only (ids, names, UIDs, levels,
// storage mode, lock state) from the main process; private keys never reach
// this page. Export and import go through native file dialogs opened by the
// main process. Built with DOM nodes and textContent only.
const BADGES={encrypted:'Saved securely','memory-only':'Temporary (memory only)'}
const LABEL_MAX=40
const make=(tag,props={},...children)=>{
  const node=document.createElement(tag)
  for (const [key,value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key]=value
    else node.setAttribute(key,value)
  }
  node.append(...children.filter(child=>child!==null && child!==undefined && child!==false))
  return node
}
const pill=(text,kind)=>make('span',{className:'idPill '+kind},text)
const short=uid=>uid.slice(0,12)+'…'
// The same rule as the main process: 1–40 characters, no control or direction characters.
const plain=text=>{ const n=[...text].length; return n>0 && n<=LABEL_MAX && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text) }

export function createIdentity({api,openers}) {
  let info=null, selected=null, shown=null, upgrading=null, ticker, confirmState=null, returnFocus=null, loading, acting=false, bookmarks=null
  const listeners=new Set()
  const $=id=>panel.querySelector('#'+id)
  const panel=make('dialog',{id:'identityPanel','aria-labelledby':'identityTitle','aria-describedby':'identityStatus'},
    make('div',{className:'idHead'},make('h2',{id:'identityTitle'},'Identities'),make('button',{type:'button',id:'identityClose','aria-label':'Close identities'},'×')),
    make('p',{id:'identityBadge',className:'idBadge'}),
    make('p',{id:'identityStatus',className:'idStatus'}),
    make('div',{id:'identityLockedActions',className:'idRow',hidden:true},make('button',{type:'button',id:'identityRetry'},'Try again')),
    make('div',{id:'identityManager',className:'idManager'},
      make('div',{className:'idSide'},
        make('div',{id:'identityList',className:'idList',role:'listbox','aria-label':'Your identities'}),
        make('div',{id:'identityTools',className:'idTools'},
          make('button',{type:'button',id:'identityReset'},'New identity…'),
          make('button',{type:'button',id:'identityImport'},'Import as new…'),
          // The official TeamSpeak client on this PC, read only on this click.
          make('button',{type:'button',id:'identityFromTs'},'From TeamSpeak…')),
        make('div',{id:'identityTsList',className:'idTsList',role:'list',hidden:true})),
      make('section',{id:'identityDetails',className:'idDetail','aria-labelledby':'identityName'},
        make('div',{className:'idDetailHead'},make('h3',{id:'identityName'}),make('span',{id:'identityPills',className:'idPills'})),
        make('label',{htmlFor:'identityLabel'},'Name'),
        make('div',{className:'idRow'},make('input',{id:'identityLabel',maxLength:LABEL_MAX,autocomplete:'off',spellcheck:false}),make('button',{type:'button',id:'identityRename'},'Rename')),
        make('div',{className:'idDefaultRow'},make('button',{type:'button',id:'identitySetDefault'},'Set as default'),make('span',{id:'identityDefaultHint',className:'idSub'})),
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
          make('button',{type:'button',id:'identityCancel'},'Cancel upgrade')),
        make('div',{id:'identityActions',className:'idActions'},
          make('button',{type:'button',id:'identityExport'},'Export…'),
          make('button',{type:'button',id:'identityExportIni'},'Export for TeamSpeak (.ini)…'),
          make('button',{type:'button',id:'identityDelete',className:'idDanger','aria-describedby':'identityDeleteHint'},'Delete identity…')),
        make('p',{id:'identityDeleteHint',className:'idSub'}))),
    make('p',{id:'identityNote',className:'idNote',role:'status'}),
    make('form',{id:'identityConfirm',className:'idConfirm',hidden:true,'aria-labelledby':'identityConfirmTitle','aria-describedby':'identityConfirmText'},
      make('h3',{id:'identityConfirmTitle'}),
      make('p',{id:'identityConfirmText'}),
      make('p',{id:'identityConfirmDetail',className:'idSub'}),
      make('label',{id:'identityConfirmNameRow',htmlFor:'identityConfirmLabel',hidden:true},'Name',
        make('input',{id:'identityConfirmLabel',maxLength:LABEL_MAX,autocomplete:'off',spellcheck:false,placeholder:'e.g. Admin'})),
      make('fieldset',{id:'identityConfirmMode',className:'idMode',hidden:true},
        make('legend',{},'Import as'),
        make('label',{},make('input',{type:'radio',name:'identityImportMode',id:'identityModeNew',value:'new',checked:true}),'A new identity (keeps all current ones)'),
        make('label',{},make('input',{type:'radio',name:'identityImportMode',id:'identityModeReplace',value:'replace'}),make('span',{id:'identityModeReplaceText'}))),
      // Delete: the saved servers that join with it, and what they use next.
      make('div',{id:'identityUses',className:'idUses',hidden:true},
        make('p',{id:'identityUsesLead'},'Used by ',make('span',{id:'identityUsesList'})),
        make('label',{htmlFor:'identityUsesNext'},'Move to'),make('select',{id:'identityUsesNext'}),
        make('small',{className:'idSub'},'Saved passwords stay with their server. They never move with an identity.')),
      make('div',{},make('button',{type:'button',id:'identityConfirmCancel'},'Cancel'),make('button',{id:'identityConfirmGo'}))))
  document.body.append(panel)

  const note=(text,error=false)=>{ $('identityNote').textContent=text; $('identityNote').classList.toggle('error',error) }
  const list=()=>info && !info.locked ? info.identities ?? [] : []
  const current=()=>list().find(i=>i.id===selected) ?? null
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
  // List rows are rebuilt on every change; keyboard focus follows the selection.
  function rows(){
    const box=$('identityList'), focused=box.contains(document.activeElement)
    box.replaceChildren(...list().map(i=>{
      const row=make('button',{type:'button',className:'idItem',role:'option','aria-selected':String(i.id===selected),tabIndex:i.id===selected?0:-1,
        title:`${i.label} · ${i.uid}`},
        make('span',{className:'idItemTop'},make('bdi',{className:'idItemName'},i.label),pill(`Lv ${i.level}`,'level')),
        make('span',{className:'idItemSub'},make('span',{className:'idItemUid'},short(i.uid)),i.isDefault && pill('Default','default'),i.inUse && pill('Connected','live')))
      row.dataset.id=i.id
      row.onclick=()=>pick(i.id)
      return row
    }))
    if(focused) box.querySelector('[aria-selected=true]')?.focus()
  }
  function pick(id,focus=false){
    if(id===selected) return
    selected=id
    note('')
    render()
    if(focus) $('identityList').querySelector('[aria-selected=true]')?.focus()
  }
  $('identityList').onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
    const items=list(), index=items.findIndex(i=>i.id===selected)
    const next={Home:0,End:items.length-1,ArrowUp:Math.max(0,index-1),ArrowDown:Math.min(items.length-1,index+1)}[e.key]
    e.preventDefault()
    if(items[next]) pick(items[next].id,true)
  }
  function render(){
    chip()
    if(!info) return
    const locked=info.locked, temporary=info.storage==='memory-only', busy=!!upgrading || !!confirmState || acting
    $('identityBadge').textContent=locked?'Identity locked':BADGES[info.storage]
    $('identityBadge').dataset.mode=locked?'locked':info.storage
    $('identityStatus').textContent=locked?info.lockReason:temporary?info.reason:'Encrypted with your system keychain. Only your user account on this computer can unlock them.'
    // Try again only where it can work; the lock text never names a missing button.
    $('identityLockedActions').hidden=!locked || !info.retryable
    $('identityManager').classList.toggle('locked',locked)
    $('identityList').hidden=$('identityDetails').hidden=locked
    const items=list()
    if(!items.some(i=>i.id===selected)) selected=info.activeId ?? info.defaultId ?? items[0]?.id ?? null
    rows()
    const full=items.length>=(info.max ?? Infinity)
    $('identityReset').textContent=locked?'Use a new identity…':'New identity…'
    $('identityImport').textContent=locked?'Import…':'Import as new…'
    for (const id of ['identityReset','identityImport','identityRetry','identityFromTs']) $(id).disabled=busy
    if(full && !locked) $('identityReset').disabled=$('identityImport').disabled=$('identityFromTs').disabled=true
    $('identityTools').title=full && !locked?`Up to ${info.max} identities. Delete one to add another.`:''
    const i=current()
    if(!i) return
    $('identityName').textContent=i.label
    $('identityPills').replaceChildren(pill(`Lv ${i.level}`,'level'),i.isDefault?pill('Default','default'):'',i.inUse?pill('Connected','live'):'')
    // Keep a name being typed for this identity.
    if(shown!==i.id || document.activeElement!==$('identityLabel')) $('identityLabel').value=i.label
    shown=i.id
    $('identitySetDefault').hidden=i.isDefault
    $('identitySetDefault').disabled=busy
    $('identityDefaultHint').textContent=i.isDefault?'Default · used for new connections and saved servers without their own identity.':''
    $('identityRename').disabled=busy
    $('identityUid').value=i.uid
    $('identityUid3').textContent=i.uid3
    $('identityLevel').textContent=i.level
    const target=$('identityTarget'), max=info.cap, min=Math.min(i.level+1,max), mine=upgrading?.id===i.id
    target.min=min; target.max=max
    if(!mine && (+target.value<min || +target.value>max || !target.value || target.dataset.for!==i.id)) target.value=Math.min(Math.max(14,min),max)
    target.dataset.for=i.id
    $('identityLevelHint').textContent=i.level>=max?`Level ${max} is the highest Soundstage offers.`:`Choose ${min}–${max}. Some servers require a minimum level. Each level doubles the time: above 24 can take many minutes.`
    $('identityUpgrade').disabled=target.disabled=busy || i.level>=max
    $('identityUpgrade').title=upgrading && !mine?'Another identity is being upgraded. Wait or cancel it first.':''
    $('identityProgress').hidden=!mine
    $('identityCancel').disabled=!!upgrading?.cancelling
    $('identityCancel').textContent=upgrading?.cancelling?'Cancelling…':'Cancel upgrade'
    $('identityExport').disabled=$('identityExportIni').disabled=busy
    const only=items.length<2, why=only?'Your only identity can’t be deleted. Create or import another one first.':i.inUse?'In use by this connection. Disconnect to delete it.':''
    $('identityDelete').disabled=busy || !!why
    $('identityDelete').title=why
    $('identityDeleteHint').textContent=why
  }
  function apply(r){
    if(r?.info){ info=r.info; for (const fn of listeners) try { fn(info) } catch { /* a listener's own problem */ } }
    render()
  }
  async function refresh(){
    const turn=loading=api.identity('info').then(r=>r,()=>({error:'Identity unavailable.'}))
    const r=await turn
    if(turn===loading){ apply(r); if(r?.error) note(r.error,true) }
    return info
  }
  // Rename and Set as default: one request, then the new list.
  async function act(op,arg,done){
    if(acting) return
    note('')
    acting=true
    render()
    let r
    try { r=await api.identity(op,arg) } catch { r={error:'Identity action failed. Nothing was changed.'} }
    acting=false
    apply(r)
    if(r?.error) note(r.error,true)
    else note(done(r))
    return r
  }

  // In-panel confirmation: everything else is inert until the user chooses.
  function confirm({title,text,detail='',go,danger=false,run,cancel,from,name,replace,uses=null}){
    $('identityUses').hidden=!uses
    confirmState={run,cancel,from,go,replace,name}
    $('identityConfirmTitle').textContent=title
    $('identityConfirmText').textContent=text
    $('identityConfirmDetail').textContent=detail
    $('identityConfirmGo').textContent=go
    $('identityConfirmGo').className=danger?'idDanger':'primary'
    $('identityConfirmNameRow').hidden=name===undefined
    $('identityConfirmLabel').value=name ?? ''
    $('identityConfirmLabel').placeholder='e.g. Admin'
    $('identityConfirmMode').hidden=!replace
    $('identityModeNew').checked=true
    if(replace){
      $('identityModeReplaceText').textContent=`Replace “${replace.label}” (its key is permanently replaced)`
      $('identityModeReplace').disabled=!!replace.disabled
      $('identityModeReplace').title=replace.disabled || ''
    }
    for (const id of ['identityManager','identityLockedActions']) $(id).inert=true
    $('identityConfirm').hidden=false
    note('')
    render()
    if(name!==undefined){ $('identityConfirmLabel').focus(); $('identityConfirmLabel').select() }
    else $('identityConfirmCancel').focus()
  }
  // The import choice relabels the confirm button.
  $('identityConfirmMode').onchange=()=>{
    const state=confirmState
    if(!state?.replace) return
    const replacing=$('identityModeReplace').checked, field=$('identityConfirmLabel')
    $('identityConfirmGo').textContent=replacing?'Replace identity':state.go
    $('identityConfirmGo').className=replacing?'idDanger':'primary'
    // Replacing keeps the existing name unless a new one is typed.
    if(replacing && field.value===state.name) field.value=''
    else if(!replacing && !field.value) field.value=state.name
    field.placeholder=replacing?`Keep “${state.replace.label}”`:'e.g. Admin'
  }
  function closeConfirm(){
    const state=confirmState
    confirmState=null
    $('identityConfirm').hidden=true
    for (const id of ['identityManager','identityLockedActions']) $(id).inert=false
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
    if(!$('identityConfirmNameRow').hidden){
      const text=$('identityConfirmLabel').value.trim()
      const replacing=state.replace && $('identityModeReplace').checked
      if(!(replacing && !text) && !plain(text)){ note(`Use 1 to ${LABEL_MAX} plain characters for the name.`,true); return $('identityConfirmLabel').focus() }
    }
    $('identityConfirmGo').disabled=$('identityConfirmCancel').disabled=true
    let r
    try { r=await state.run() } catch { r={error:'Identity action failed. Nothing was changed.'} }
    $('identityConfirmGo').disabled=$('identityConfirmCancel').disabled=false
    // A refused name keeps the form open for another try.
    const retry=r?.error && /name/i.test(r.error) && !$('identityConfirmNameRow').hidden
    if(confirmState===state && !retry) closeConfirm()
    if(r?.select) selected=r.select
    apply(r)
    if(r?.error){ note(r.error,true); if(retry) $('identityConfirmLabel').focus() }
    else if(r?.done) note(r.done)
    if(r?.select && panel.open && !retry) $('identityList').querySelector('[aria-selected=true]')?.focus()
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
    note(r?.error || (info?.locked?'Still locked. Unlock your keyring, import a backup or use a new identity.':'Identities unlocked.'),!!r?.error || !!info?.locked)
  }
  const rename=()=>{
    const i=current(), text=$('identityLabel').value.trim()
    if(!i) return
    if(!plain(text)) return note(`Use 1 to ${LABEL_MAX} plain characters for the name.`,true)
    if(text===i.label) return note('That is already its name.')
    void act('rename',{id:i.id,label:text},()=>`Renamed to “${text}”.`)
  }
  $('identityRename').onclick=rename
  $('identityLabel').onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); rename() } }
  $('identitySetDefault').onclick=async()=>{
    const i=current()
    if(!i) return
    await act('set-default',{id:i.id},()=>`“${i.label}” is now your default identity.`)
    // The button hides once it is the default; keep focus in the same place.
    if($('identitySetDefault').hidden && panel.open) $('identityList').querySelector('[aria-selected=true]')?.focus()
  }
  $('identityExport').onclick=()=>{
    const i=current()
    if(!i) return
    confirm({
      from:$('identityExport'),
      title:`Export “${i.label}”?`,
      text:'The file contains this identity’s private key. Anyone who has it can join servers as this identity, with its permissions and groups. Store it somewhere private and never share it.',
      detail:'Soundstage writes it readable only by your user account where the system allows.',
      go:'Choose location…',
      run:async()=>{
        const r=await api.identity('export',{id:i.id})
        return r?.exported?{...r,done:`Exported “${i.label}” to ${r.exported}. Keep this file private.`}:r?.cancelled?{...r,done:'Export cancelled.'}:r
      },
    })
  }
  // The TeamSpeak 6 / 3 format: the official client imports it (Identities,
  // Import). Same private key, so servers see the same user.
  $('identityExportIni').onclick=()=>{
    const i=current()
    if(!i) return
    confirm({
      from:$('identityExportIni'),
      title:`Export “${i.label}” for TeamSpeak?`,
      text:'Writes a .ini file the official TeamSpeak client can import. It contains this identity’s private key: anyone who has it can join servers as you, with your groups. Store it somewhere private.',
      detail:`TeamSpeak 6 ID ${i.uid}`,
      go:'Choose location…',
      run:async()=>{
        const r=await api.identity('export-ini',{id:i.id})
        return r?.exported?{...r,done:`Exported “${i.label}” to ${r.exported}. Import it in TeamSpeak, then keep the file private.`}:r?.cancelled?{...r,done:'Export cancelled.'}:r
      },
    })
  }
  // Identities of the official TeamSpeak client on this PC: read-only, on
  // this click; one Import per identity, then the usual confirmation.
  const tsList=$('identityTsList')
  function tsConfirm(from,c){
    confirm({
      from,
      title:info?.locked?'Use this TeamSpeak identity?':'Import from TeamSpeak',
      text:'Adds your TeamSpeak identity here, encrypted on this PC. Servers that know you in TeamSpeak (your groups, admin rights) see the same user. TeamSpeak’s own settings are not changed.',
      detail:`TeamSpeak 6 ID ${c.uid} · level ${c.level}`,
      go:info?.locked?'Use identity':'Add identity',
      name:c.label,
      replace:null,
      run:async()=>{
        const r=await api.identity('import-confirm',{label:$('identityConfirmLabel').value.trim(),mode:'new'})
        if(r?.imported){ tsList.hidden=true; tsList.replaceChildren() }
        return r?.imported?{...r,select:r.imported,done:'TeamSpeak identity imported. Choose it per saved server, or make it your default.'}:r
      },
      cancel:()=>void api.identity('import-cancel'),
    })
  }
  $('identityFromTs').onclick=async()=>{
    note('')
    const from=$('identityFromTs')
    from.disabled=true; tsList.hidden=true; tsList.replaceChildren()
    let r
    try { r=await api.identity('scan-teamspeak') } catch { r={error:'Identity action failed. Nothing was changed.'} } finally { from.disabled=false }
    if(r?.error) return note(r.error,true)
    const t=r?.teamspeak
    if(!t?.installed) return note('TeamSpeak isn’t set up for this user on this PC. In TeamSpeak, export your identity as a .ini file and use Import as new…',true)
    if(!t.found.length) return note([...(t.notes ?? []),'No identities found in TeamSpeak on this PC.'].join(' '),true)
    note([`Found ${t.found.length} in TeamSpeak.`,...(t.notes ?? [])].join(' '))
    for(const f of t.found){
      const pick=make('button',{type:'button',disabled:!!f.savedAs},f.savedAs?'Already here':'Import')
      pick.onclick=async()=>{
        pick.disabled=true
        let q
        try { q=await api.identity('import-teamspeak',{pick:f.pick}) } catch { q={error:'Identity action failed. Nothing was changed.'} }
        pick.disabled=false
        if(q?.error) return note(q.error,true)
        if(q?.confirm) tsConfirm(pick,q.confirm)
      }
      const detail=[f.nickname && `as ${f.nickname}`,`${f.uid.slice(0,10)}…`,`level ${f.level}`,f.savedAs && `saved here as “${f.savedAs}”`].filter(Boolean).join(' · ')
      tsList.append(make('div',{className:'idTsItem',role:'listitem'},make('span',{className:'idTsText'},make('strong',{},f.label),make('small',{className:'idSub'},detail)),pick))
    }
    tsList.hidden=false
    tsList.querySelector('button:not(:disabled)')?.focus()
  }
  $('identityDelete').onclick=()=>{
    const i=current()
    if(!i || $('identityDelete').disabled) return
    // Never a silent switch to another identity: each server that joins with
    // this one (by name, or because it is the default) is listed first.
    const uses=bookmarks?.using?.(i.id,i.isDefault) ?? [], others=(info?.identities ?? []).filter(x=>x.id!==i.id)
    if(uses.length){
      const last=uses.length-1
      $('identityUsesList').replaceChildren(...uses.flatMap((u,n)=>[n?n===last?' and ':', ':'',make('bdi',{},u.name)]),'.')
      $('identityUsesNext').replaceChildren(...others.map(x=>make('option',{value:x.id},`${x.label}${x.isDefault?' (default)':''} · Lv ${x.level}`)))
      $('identityUsesNext').value=(others.find(x=>x.isDefault) ?? others[0])?.id ?? ''
    }
    confirm({
      uses:uses.length>0,
      from:$('identityDelete'),
      title:`Delete “${i.label}”?`,
      text:`Its private key is removed from this computer. Servers will treat it as gone: permissions and groups tied to it can’t be used again unless you exported it.${i.isDefault?' Another identity becomes your default.':''}`,
      detail:`TeamSpeak 6 ID ${i.uid}`,
      go:'Delete identity',
      danger:true,
      run:async()=>{
        const r=await api.identity('delete',{id:i.id,confirm:true})
        if(!r?.deleted) return r
        // Saved right after the delete; until then a join is refused, never
        // made as somebody else (identity-store.mjs get).
        const next=$('identityUsesNext').value
        const moved=!uses.length || bookmarks.reassign(uses.map(u=>u.key),next)
        if(!moved) return {...r,select:r.info?.defaultId,error:`Deleted “${i.label}”, but its saved servers could not be changed. Choose their identity in Edit server.`}
        const promoted=r.info?.identities?.find(x=>x.id===r.promoted)
        return {...r,select:r.info?.defaultId,done:`Deleted “${i.label}”.${promoted?` “${promoted.label}” is now your default identity.`:''}${uses.length?` ${uses.length===1?'Its saved server joins':'Its saved servers join'} as “${others.find(x=>x.id===next)?.label ?? ''}”.`:''}`}
      },
    })
  }
  $('identityImport').onclick=async()=>{
    note('')
    const from=$('identityImport'), locked=info?.locked, target=current()
    from.disabled=true
    let r
    try { r=await api.identity('import') } catch { r={error:'Identity action failed. Nothing was changed.'} } finally { from.disabled=false }
    apply(r)
    if(r?.error) return note(r.error,true)
    if(!r?.confirm) return
    const c=r.confirm
    confirm({
      from,
      title:locked?'Use the imported identity?':'Import identity',
      text:locked?'Servers will see you as the imported identity. The locked saved file is kept beside it for recovery.':'Add the imported identity under its own name. Your existing identities, including your default, stay as they are.',
      detail:`TeamSpeak 6 ID ${c.uid} · level ${c.level}`,
      go:locked?'Use identity':'Add identity',
      name:c.label,
      replace:locked || !target?null:{label:target.label,disabled:target.inUse?'In use by this connection. Disconnect to replace it.':''},
      run:async()=>{
        const replacing=!locked && $('identityModeReplace').checked
        const r=await api.identity('import-confirm',{label:$('identityConfirmLabel').value.trim(),mode:replacing?'replace':'new',id:target?.id})
        return r?.imported?{...r,select:r.imported,done:replacing?`Replaced “${target.label}” with the imported identity.`:'Identity imported.'}:r
      },
      cancel:()=>void api.identity('import-cancel'),
    })
  }
  $('identityReset').onclick=()=>{
    if(info?.locked) return confirm({
      from:$('identityReset'),
      title:'Use a new identity?',
      text:'Soundstage creates a new identity. The unreadable saved file is kept beside it for recovery.',
      go:'Use new identity',
      danger:true,
      run:async()=>{ const r=await api.identity('reset',{confirm:true}); return r?.reset?{...r,done:'New identity created.'}:r },
    })
    confirm({
      from:$('identityReset'),
      title:'New identity',
      text:'Creates another identity (security level 10) beside your current ones. Servers see it as a different user. Choose it per saved server, or make it your default.',
      go:'Create identity',
      name:'',
      run:async()=>{
        const label=$('identityConfirmLabel').value.trim()
        const r=await api.identity('create',{label})
        return r?.created?{...r,select:r.created,done:`Created “${label}”.`}:r
      },
    })
  }
  $('identityUpgrade').onclick=async()=>{
    const i=current(), target=Number($('identityTarget').value)
    if(!i || upgrading) return
    if(!Number.isInteger(target) || target<+$('identityTarget').min || target>+$('identityTarget').max) return note(`Choose a level from ${$('identityTarget').min} to ${$('identityTarget').max}.`,true)
    note('')
    upgrading={id:i.id,target,started:performance.now()}
    render(); elapsed()
    ticker=setInterval(elapsed,1000)
    $('identityCancel').focus()
    let r
    try { r=await api.identity('upgrade',{id:i.id,target}) } catch { r={error:'Identity action failed. Nothing was changed.'} }
    clearInterval(ticker)
    const hadFocus=panel.contains(document.activeElement) && document.activeElement.id==='identityCancel'
    upgrading=null
    apply(r)
    if(r?.error) note(r.error,true)
    else if(r?.cancelled) note('Upgrade cancelled. Your identity is unchanged.')
    else note(`“${i.label}” is now security level ${r.upgraded}.${info?.storage==='encrypted'?' Saved securely.':''}`)
    if(hadFocus || !panel.contains(document.activeElement)) (selected===i.id && !$('identityUpgrade').disabled?$('identityUpgrade'):$('identityClose')).focus()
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
    // Opens on the identity in use (or the default), not a stale selection.
    selected=null
    panel.showModal()
    $('identityClose').focus()
    await refresh()
  }
  void refresh()
  return {open,refresh,close:()=>{ if(panel.open) panel.close() },
    // Safe metadata for the per-server identity picker.
    get info(){ return info },
    // Saved servers by identity (ui/servers.js, created later):
    // {using(id,isDefault) -> [{key,name}], reassign(keys,id) -> saved?}
    set bookmarks(hook){ bookmarks=hook },
    onchange(fn){ listeners.add(fn); if(info) fn(info); return ()=>listeners.delete(fn) }}
}
