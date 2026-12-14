import {glyph,icon} from './icons.js'

function size(bytes) {
  const units=['B','KiB','MiB','GiB','TiB','PiB']
  let i=0
  while (bytes>=1024 && i<units.length-1) {bytes/=1024;i++}
  return `${Number(bytes.toFixed(1))} ${units[i]}`
}
export function createFilesPanel(api,warn) {
  const $=id=>document.getElementById('file'+id)
  const panel=$('Panel'), trigger=document.getElementById('files'), list=$('List'), status=$('Status')
  const upload=$('Upload'), refresh=$('Refresh'), cancel=$('Cancel')
  const auth=$('Auth'), key=$('Key'), drop=$('Drop'), chat=document.getElementById('conversation'), hint=$('DropHint')
  let scope, active, needsPassword, pending, dropping, visible=false, roomName='', serverName='', depth=0
  glyph(trigger,'folder','Channel files')
  glyph(refresh,'refresh','Refresh files')
  upload.prepend(icon('upload'))
  trigger.onclick=()=>{
    panel.showModal()
    if (!active && (!trigger.classList.contains('updated') || needsPassword)) void request('list')
    trigger.classList.remove('updated')
  }
  $('Close').onclick=()=>panel.close()
  panel.onclose=()=>{if (!panel.open) {forget();clearPrompt();clearDrop()}}
  $('Back').onclick=()=>{forget();clearPrompt();status.textContent='Cancelled.'}
  // Release a staged drop whose password prompt was abandoned.
  function forget() {if (pending?.op==='upload' && pending.ref) discard(pending.ref)}
  function discard(ref) {if (scope && ref) api.files('discard',scope,ref).catch(()=>{})}
  function clearDrop() {
    if (dropping?.ref) discard(dropping.ref)
    dropping=null
    drop.hidden=true
    if (!active) upload.disabled=refresh.disabled=false
  }
  function notify(text) {
    if (!panel.open) return warn(text)
    status.classList.add('error')
    status.textContent=text
  }
  // Deliberate drop: one regular local file onto the current channel's chat
  // or Files. Nothing transfers until the user confirms name, size and room.
  function verdict(e) {
    const data=e.dataTransfer, types=[...data.types], files=types.includes('Files')
    const editable=!!e.target.closest?.('textarea,input,[contenteditable]')
    const blocked=!scope || document.querySelector('dialog[open]:not(#filePanel)')
    const zone=blocked ? null : panel.open ? panel : !chat.hidden && chat.contains(e.target) ? chat : null
    if (!files) return {zone,editable,text:zone && !editable && types.includes('text/uri-list') ? 'Only files from your computer can be uploaded. Links aren’t shared.' : ''}
    if (blocked) return {files,text:''}
    const channel=visible ? `#${roomName}` : ''
    if (!zone) return {files,text:channel ? `Drop on the ${channel} chat or Files to upload.` : 'Open your voice channel chat to share a file.'}
    if (!channel) return {zone,files,text:'Private messages can’t receive files.\nOpen your voice channel chat to share one.'}
    if ([...data.items].filter(i=>i.kind==='file').length>1) return {zone,files,text:'Drop one file at a time.'}
    if (active || dropping || pending) return {zone,files,text:'Finish the current file request first.'}
    return {zone,files,ok:true,text:`Drop to upload to ${channel}\nYou’ll confirm the file before it’s sent.`}
  }
  function mark(v={}) {
    const zone=v.text && v.zone
    for (const node of [chat,panel]) if (node!==zone) node.classList.remove('dropTarget','dropReject')
    if (zone) {
      v.zone.dataset.drop=v.text
      v.zone.classList.add('dropTarget')
      v.zone.classList.toggle('dropReject',!v.ok)
    }
    hint.textContent=v.zone ? '' : v.text || ''
    hint.hidden=!hint.textContent
  }
  function dragging(e) {
    if (!e.dataTransfer) return
    const v=verdict(e)
    if (!v.files && v.editable) return // ordinary text drag into a field
    e.preventDefault() // a dropped item never navigates the app
    e.dataTransfer.dropEffect=v.ok ? 'copy' : 'none'
    mark(v)
    return v
  }
  document.addEventListener('dragenter',e=>{depth++;dragging(e)})
  document.addEventListener('dragover',dragging)
  document.addEventListener('dragleave',()=>{if (--depth<=0) {depth=0;mark()}})
  document.addEventListener('dragend',()=>{depth=0;mark()})
  document.addEventListener('drop',e=>{
    depth=0
    const v=dragging(e)
    mark()
    if (!v || (!v.files && v.editable)) return
    if (!v.ok) {if (v.text) notify(v.text.replace('\n',' '));return}
    const data=e.dataTransfer
    if ([...data.items].some(i=>i.webkitGetAsEntry?.()?.isDirectory)) return notify('Folders can’t be uploaded. Drop one file.')
    if (data.files.length!==1) return notify('Drop one file at a time.')
    // The preload hands over only this event's native file; call it now.
    const id=scope, ticket=dropping={id}, response=api.files('drop',id)
    if (!panel.open) panel.showModal()
    for (const node of ['Name','Size','To']) $('Drop'+node).textContent='…'
    $('DropNote').textContent=''
    $('DropSend').disabled=true
    drop.hidden=false
    upload.disabled=refresh.disabled=true
    status.classList.remove('error')
    status.textContent='Checking the dropped file…'
    response.then(result=>{
      if (dropping!==ticket || scope!==id) return
      if (result.error) {clearDrop();notify(result.error);return}
      ticket.ref=result.ref
      status.textContent=''
      $('DropName').textContent=result.name
      $('DropSize').textContent=`${size(result.size)} (${result.size.toLocaleString()} bytes)`
      $('DropTo').textContent=`#${result.channel} · channel files${serverName ? ' on '+serverName : ''}`
      $('DropNote').textContent=result.locked ? 'Protected channel. You’ll be asked for its password for this upload.' : 'Visible to everyone with access to this channel.'
      $('DropSend').disabled=false
      $('DropCancel').focus()
    },()=>{if (dropping===ticket) {clearDrop();notify('File request failed. Try again.')}})
  })
  $('DropCancel').onclick=()=>{
    clearDrop()
    status.classList.remove('error')
    status.textContent='Upload cancelled. Nothing was sent.'
  }
  drop.onsubmit=e=>{
    e.preventDefault()
    const ticket=dropping
    if (!ticket?.ref || ticket.id!==scope || active) return
    dropping=null
    drop.hidden=true
    void request('upload',ticket.ref)
  }
  auth.onsubmit=e=>{
    e.preventDefault()
    if (pending) void request(pending.op,pending.ref,true)
  }
  function clearPrompt() {
    key.value=''
    auth.hidden=true
    pending=null
  }
  function prompt(op,ref,failed=false) {
    clearPrompt()
    needsPassword=true
    if (op==='list') {list.replaceChildren();$('Count').textContent=''}
    if (!panel.open) return
    pending={op,ref}
    status.classList.toggle('error',failed)
    status.textContent=failed?'Incorrect channel password. Try again.':''
    $('Continue').textContent=op==='list'?'List files':op==='upload'?ref?'Upload':'Choose file…':'Save as…'
    auth.hidden=false
    key.focus()
  }
  refresh.onclick=()=>request('list')
  upload.onclick=()=>request('upload')
  cancel.onclick=()=>{
    cancel.disabled=true
    status.textContent='Cancelling…'
    void api.files('cancel',scope)
  }
  function busy(op) {
    active=op
    upload.disabled=refresh.disabled=!!op
    list.inert=!!op
    trigger.classList.toggle('working',!!op)
    $('Transfer').hidden=true
    cancel.disabled=false
  }
  function reset() {
    scope=null
    clearPrompt()
    clearDrop()
    mark()
    needsPassword=false
    panel.close()
    busy(null)
    list.replaceChildren()
    trigger.hidden=true
    trigger.classList.remove('updated')
    for (const id of ['Name','Bytes','Room','Status','Count']) $(id).textContent=''
  }
  function update(id,name,shown,server='') {
    if (id!==scope) reset()
    scope=id
    visible=!!id && shown
    roomName=name || 'current channel'
    serverName=server
    trigger.hidden=!visible
    if (trigger.hidden) panel.close()
    $('Room').textContent=name || 'Current voice channel'
  }
  function display({files,skipped}) {
    list.replaceChildren()
    $('Count').textContent=`${files.length} file${files.length===1?'':'s'}`
    files.sort((a,b)=>(b.modified||0)-(a.modified||0) || a.name.localeCompare(b.name))
    for (const file of files) {
      const row=document.createElement('li'), details=document.createElement('div')
      const name=document.createElement('bdi'), meta=document.createElement('span')
      name.textContent=file.name
      meta.textContent=size(file.size)+(file.modified?' · '+new Date(file.modified).toLocaleString():'')
      details.append(name,meta)
      const save=document.createElement('button')
      save.append(icon('download'),'Save as…')
      save.setAttribute('aria-label','Save as… '+file.name)
      save.onclick=()=>request('download',file.ref)
      row.append(icon('file'),details,save)
      list.append(row)
    }
    if (skipped) $('Count').textContent+=` · ${skipped} omitted`
    if (!files.length) {
      const empty=document.createElement('li')
      empty.className='empty'
      empty.append(icon('folder'),skipped?'No supported files in the channel root.':'No files here yet.')
      list.append(empty)
    }
  }
  async function request(op,ref,submitted=false) {
    if (active || !scope) return
    if (needsPassword && !submitted) return prompt(op,ref)
    const id=scope
    busy(op)
    status.classList.remove('error')
    status.textContent=op==='list'?'Loading files…':op==='upload'?ref?'Starting upload…':'Choose a file to share…':'Choose where to save…'
    if (op==='list') {list.replaceChildren();$('Count').textContent=''}
    try {
      const response=api.files(op,id,ref,key.value || undefined)
      clearPrompt()
      const result=await response
      if (scope!==id) return
      if (result.needsPassword) return prompt(op,ref,submitted)
      if (result.error) {status.classList.add('error');status.textContent=result.error;return}
      if (result.cancelled) {
        if (op==='upload' && !result.picker) {
          status.classList.add('error')
          status.textContent='Upload cancelled. Refresh to check for a partial file. Ask a channel admin to remove it before retrying.'
        } else status.textContent='Cancelled.'
        return
      }
      if (op==='list') {display(result);status.textContent='';return}
      status.textContent=(op==='upload'?'Uploaded ':'Saved ')+result.name
      if (op==='upload') {
        if (result.files) display(result)
        else {list.replaceChildren();$('Count').textContent='';status.textContent+='. Refresh to see changes.'}
      }
    } catch {
      if (scope===id) {status.classList.add('error');status.textContent='File request failed. Try again.'}
    } finally {
      if (scope===id) {
        busy(null)
        if (!panel.open) trigger.classList.add('updated')
      }
    }
  }
  function progress({id,name,bytes,total}) {
    if (id!==scope || !active || cancel.disabled) return
    status.textContent=active==='upload'?'Uploading to channel…':'Downloading…'
    $('Transfer').hidden=false
    $('Name').textContent=name
    $('Bar').max=total || 1
    $('Bar').value=bytes
    if (total && bytes===total) {cancel.disabled=true;status.textContent='Finishing transfer…'}
    $('Bytes').textContent=`${size(bytes)} / ${size(total)} · ${total?Math.floor(bytes/total*100):0}%`
  }
  return {update,reset,progress}
}
