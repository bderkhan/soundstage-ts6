import {dialog, ipcMain} from 'electron'
import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {link, lstat, open, unlink} from 'node:fs/promises'
import pathApi, {basename, dirname, join, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ErrorCode, floodWaitMs, getOwnPermissions} from '@honeybbq/teamspeak'
import {explainDenied, refusalDetail} from './moderation.mjs'
import {listFiles, uploadFile, initFileDownload, downloadFileData, deleteFile, createDirectory, renameFile, initFileUpload, uploadFileData, stopFileTransfer} from '@honeybbq/teamspeak/file/classic'

// A server entry is one portable leaf, never a path. Reject device names,
// alternate streams, invisible direction changes and ambiguous suffixes.
// Exported read-only for media-library.mjs and media-io.mjs.
export function validName(name) {
  return !!name && Buffer.byteLength(name)<=255 && name===name.trim() &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}]|[.]$/u.test(name) &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(name)
}
export class FileNotice extends Error {}
export function message(err) {
  if (err instanceof FileNotice) return err.message
  switch (err.code) {
    case ErrorCode.PermissionsClientInsufficient:
    case ErrorCode.FileInvalidPermissions: return 'Permission denied. Ask a server admin for channel file access.'
    case ErrorCode.ChannelNoFileTransferSupported: return 'File transfers are disabled here.'
    case ErrorCode.FileAlreadyExists:
    case ErrorCode.FileAlreadyInUse: return 'That name is already in use in this channel. Choose another file name.'
    case ErrorCode.FileNotFound:
    case ErrorCode.FileInvalidPath: return 'File no longer available. Refresh the list.'
    case ErrorCode.FileTransferServerQuotaExceeded:
    case ErrorCode.FileTransferClientQuotaExceeded:
    case ErrorCode.FileTransferLimitReached: return 'TeamSpeak file transfer limit reached.'
    case ErrorCode.FileInvalidSize: return 'The server rejected this file size.'
    case 'EEXIST': return 'Choose a new file name. Existing files are never replaced.'
    case 'ENOSPC': return 'Not enough disk space to save this file.'
    case 'EACCES': case 'EPERM': case 'EROFS': case 'ENOTSUP': return 'Cannot access this file. Check permissions or choose a drive that supports hard links.'
    default: return 'File request failed. Check the connection and server file permissions.'
  }
}
export function fileError(session,err) {
  // ftinitupload sometimes puts the missing name in extra_msg, not msg.
  const named=`${err.extraMessage ?? ''} ${err.message ?? ''}`.match(/failed on (\w+)/)?.[1]
  const raw=named && !err.failedPermissionID ? {code:err.code,failedPermission:named} : err
  const detail=err.name==='AbortError' ? undefined : refusalDetail(session,raw)
  const reason=err.code===ErrorCode.PermissionsClientInsufficient ? explainDenied(session,raw).text :
    err.code===ErrorCode.ChannelInvalidPassword ? 'Enter this channel’s password.' : message(err)
  return {error:(err.level ? `Couldn’t create “${err.level}”. ` : '')+reason,detail}
}
export function checkPath(path, paths=pathApi) {
  // On Windows require a local drive. UNC/device namespaces and alternate
  // streams aren't normal local file destinations, even with a safe leaf.
  const local=paths!==win32 || (/^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':'))
  if (!local || !paths.isAbsolute(path) || !validName(paths.basename(path)) || /\.asar(?:[\\/]|$)/i.test(path)) {
    throw new FileNotice('Choose a local file with a Windows-compatible name outside an app archive.')
  }
}
// Open a regular, non-empty local file without following links.
export async function regular(path) {
  checkPath(path)
  const kind=await lstat(path)
  if (kind.isDirectory()) throw new FileNotice('Folders can’t be uploaded. Choose one file.')
  if (!kind.isFile()) throw new FileNotice('Select a regular file, not a shortcut or folder.')
  const file=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat=await file.stat({bigint:true})
    if (!stat.isFile()) throw new FileNotice('Select a regular file.')
    if (!stat.size || stat.size>BigInt(Number.MAX_SAFE_INTEGER)) throw new FileNotice('Choose a non-empty file.')
    return {file,stat,size:Number(stat.size)}
  } catch (err) { await file.close(); throw err }
}
const same=(a,b)=>a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.mtimeNs===b.mtimeNs
// beta15 exposes the incoming file immediately, even on disconnect. Only
// rename a complete upload. Keep the warning visible in other TS clients too.
export const incomplete=name=>/\.part$/i.test(name) && (name.slice(0,-5) || name)
// Fit a portable leaf by trimming the stem, not its extension or marker.
function variant(name,n,isFolder=false,marker='') {
  const dot=isFolder ? -1 : name.lastIndexOf('.'), ext=dot>0 ? name.slice(dot) : ''
  const suffix=(n>1?` (${n})`:'')+ext+marker
  const stem=Array.from(ext ? name.slice(0,dot) : name)
  while (stem.length && Buffer.byteLength(stem.join('')+suffix)>255) stem.pop()
  if (!stem.length) throw new FileNotice('Shorten the name to keep both copies.')
  return stem.join('')+suffix
}
function nextFree(name,used,isFolder=false) {
  for (let n=2; ;n++) {
    const alt=variant(name,n,isFolder)
    if (!used.has(alt)) return alt
  }
}
// A fresh claim fails with 2050 (exists) or 2058 (still held). Never
// negotiate resume to get past a clash: the server would append by name.
async function claim(job,folder,name,size,opts,avoid) {
  const {client,channel}=job
  const busy=new Set(avoid ? [basename(avoid)] : [])
  let attempts=0
  for (let n=avoid ? 2 : 1; ;n++) {
    const leaf=variant(name,n,false,'.part')
    if (busy.has(leaf) || busy.has(incomplete(leaf))) continue
    if (++attempts>8) throw new FileNotice('The folder keeps changing. Try again.')
    const remote=child(folder,leaf)
    try {
      const info=await initFileUpload(client,channel,remote,BigInt(size),{...opts,overwrite:false,resume:false})
      return {remote,info}
    } catch (err) {
      if (err.code!==ErrorCode.FileAlreadyInUse && err.code!==ErrorCode.FileAlreadyExists) throw err
      busy.add(leaf)
      for (const row of await listFiles(client,channel,folder,opts)) busy.add(row.name)
      job.check()
    }
  }
}
// Cache ownership before disconnect (the SDK clears remoteHost). Without a
// server UID even the same endpoint and user must not inherit a file handle,
// path or overwrite decision. Earlier observations can veto a match, never
// authorize one: the new session still needs a picker and a byte check.
const owners=new WeakMap(), knownServers=new Map(), reminders=new Map()
function partialsOf(session) {
  if (!owners.has(session)) {
    const {address,remoteHost,uid,serverCapabilities}=session.client
    const server=serverCapabilities?.serverUID?.trim()
    const key=JSON.stringify([address,remoteHost,uid,server])
    const mine=new Map(), hints=new Map()
    if (address && remoteHost && uid) {
      const store=server ? knownServers : reminders
      if (!store.has(key)) store.set(key,server ? mine : hints)
    }
    owners.set(session,{mine:knownServers.get(key) ?? mine,hints:reminders.get(key)})
  }
  return owners.get(session).mine
}
const hintKey=p=>`${p.channel}:${p.remote}`
function remember(session,p) {
  const {size,name,have,mismatch}=p
  owners.get(session).hints?.set(hintKey(p),{size,name,source:p.source ?? basename(p.path),have,stamp:p.stamp ?? p.seen,mismatch})
}
function forget(session,p) {
  partialsOf(session).delete(p.ref)
  owners.get(session).hints?.delete(hintKey(p))
}
async function pickOriginal(win,p) {
  const result=await dialog.showOpenDialog(win,{title:`Choose the original file for ${p.name}`,buttonLabel:'Check file',properties:['openFile','dontAddToRecent']})
  if (result.canceled || result.filePaths.length!==1) return null
  const path=result.filePaths[0], {file,stat,size}=await regular(path)
  await file.close()
  if (size!==p.size || basename(path)!==p.source) throw new FileNotice(`Choose the original ${p.source}. Its name and size must match.`)
  return {...p,path,stat}
}
// A folder rename or deletion also affects the recovery cards of its children.
function updatePartials(session,cid,path,target,to) {
  for (const p of partialsOf(session).values()) {
    if (p.channel!==cid || !(p.remote===path || p.remote.startsWith(path+'/'))) continue
    if (!to) { forget(session,p); continue }
    owners.get(session).hints?.delete(hintKey(p))
    const remote=to+p.remote.slice(path.length), slash=remote.lastIndexOf('/')
    Object.assign(p,{channel:target,remote,folder:remote.slice(0,slash) || '/',replace:null})
    if (p.stopped) remember(session,p)
  }
}
// A first listing after reconnect may already describe someone else’s file.
// Never promote that reminder to a ticket, even after repeated refreshes.
function unobserved(p,session) {
  return p.connection!==connection(session) && !(p.have>0 && (p.stamp || p.seen))
}
// beta15 drains queued TCP writes after Cancel. Guests can’t use ftlist,
// but receive the final count for their own transfer on the voice connection.
// Listen before writing (a reset can arrive first). Only that connection may
// establish a baseline. Give the terminal event and both reads 6 s together.
function trackUpload(client,info) {
  const {promise,resolve}=Promise.withResolvers()
  const off=client.on?.('notification',({name,params})=>{
    if (name==='notifystatusfiletransfer' && Number(params.clientftfid)===info.clientFileTransferID)
      resolve(Number(params.size))
  })
  return {promise,resolve,off}
}
async function settleUpload(session,p,password,transfer) {
  const {client}=session, {channel,remote,ref}=p
  const signal=stopped(session,AbortSignal.timeout(6000))
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort',()=>transfer.resolve(null),{once:true})
    const size=await transfer.promise
    if (!Number.isSafeInteger(size) || size<0 || !session.live) return
    if (size>p.written || size<(p.have ?? 0)) { p.mismatch=true; return }
    let first
    while (!signal.aborted) {
      const row=await present(client,channel,remote,password,signal)
      if (signal.aborted || !session.live || partialsOf(session).get(ref)!==p || p.channel!==channel || p.remote!==remote) return
      // Once the terminal count appears, confirm that exact file on the
      // next read. A replacement can also look stable on subsequent reads.
      if (first) {
        if (stamp(row)!==first) { p.mismatch=true; return }
        p.have=size; p.seen=first; return
      }
      if (row?.isDirectory || Number(row?.size)>size) { p.mismatch=true; return }
      if (row && Number(row.size)===size) first=stamp(row)
      await delay(100,undefined,{signal})
    }
  } finally { transfer.off?.() }
}
// Once settled, a later listing may rule out a match, never replace it.
function conflicts(p,row) {
  const baseline=p.stamp ?? p.seen
  return !row || row.isDirectory || p.mismatch || Number(row.size)>(p.written ?? p.size) || Number(row.size)<p.have ||
    (baseline && (Number(row.size)!==p.have || stamp(row)!==baseline))
}
function observe(p,row) {
  if (conflicts(p,row)) return false
  if (!p.stamp) {
    p.have=Number(row.size)
    p.stamp=p.seen ?? stamp(row)
  }
  return true
}
const connections=new WeakMap()
function connection(session) {
  if (!connections.has(session)) connections.set(session,Symbol())
  return connections.get(session)
}
function describePartial(p,local,session) {
  const settling=!!p.settling, unverified=!settling && !(p.stamp || p.seen)
  return {ref:p.ref,name:p.name,leaf:basename(p.remote),have:p.have,size:p.size,channel:String(p.channel),folder:p.folder,
    reconnected:p.connection!==connection(session),pick:!p.path,changed:!!p.path && !local,mismatch:!!p.mismatch,denied:!!p.denied,
    unreadable:!!p.unreadable,canDelete:!!p.canDelete,unverified,settling,
    canResume:!unverified && !p.mismatch && (local || !p.path) && !!(p.stamp || p.seen) && p.have>0}
}
// Focus and listing are metadata-only. The user's gesture authorizes the
// picker (if needed), password prompt and byte comparison, never a refresh.
async function uploadState(session) {
  const partials=[]
  for (const p of partialsOf(session).values()) {
    if (!p.stopped) continue
    if (p.settling) await p.settling
    const stat=p.path && await lstat(p.path,{bigint:true}).catch(()=>null)
    if (partialsOf(session).get(p.ref)===p) partials.push(describePartial(p,!!stat?.isFile() && same(stat,p.stat),session))
  }
  return {partials,reminder:!!owners.get(session).hints?.size}
}
async function verifyPartial(job,p,password) {
  const row=await present(job.client,p.channel,p.remote,password,job.signal)
  const ticket=partialsOf(job.session).get(p.ref)
  if (!ticket?.stopped || ticket.remote!==p.remote || ticket.channel!==p.channel) throw new FileNotice('List again to check the incomplete copy.')
  if (!(p.stamp || p.seen) || !(ticket.stamp || ticket.seen)) throw new FileNotice('List again to check the incomplete copy.')
  if (unobserved(ticket,job.session)) throw new FileNotice('That upload can’t be continued any more. Upload the file again.')
  // Check the action’s snapshot as well as the live ticket. Never copy a
  // newer baseline into an already-authorized operation.
  if (!observe(p,row) || !observe(ticket,row) || !ticket.have) {
    p.mismatch=ticket.mismatch=true
    remember(job.session,ticket)
    throw new FileNotice('Couldn’t verify this incomplete copy. Nothing was replaced.')
  }
  remember(job.session,ticket)
}
// The ordinary delete is a separate user decision. Never issue a speculative
// delete to discover permissions. Unknown rights leave the row action available.
async function canDelete(client,channel,signal) {
  if (channel!==client.channelID) return false
  try {
    const [power,needed]=await getOwnPermissions(client,[{name:'i_ft_file_delete_power'},{name:'i_ft_needed_file_delete_power'}],{signal,timeoutMs:COMMAND_MS})
    return power.value>0 && power.value>=needed.value
  } catch { return false }
}
// No content identifier on beta15. Compare the full stream, including the
// middle, before append, recovery delete or finishing any upload.
async function comparePrefix(job,p,password,file) {
  const {client,signal}=job
  let offset=0, info
  const options=job.options(p.name,p.have,0,true)
  const ticket=partialsOf(job.session).get(p.ref)
  try {
    info=await initFileDownload(client,p.channel,p.remote,{password,signal,timeoutMs:COMMAND_MS,seekPosition:0n})
    ticket.unreadable=false
  } catch (err) {
    if (permissionDenied(err)) {
      ticket.unreadable=true
      ticket.canDelete=await canDelete(client,p.channel,signal)
    }
    throw err
  }
  if (info.size!==BigInt(p.have) || info.seekPosition!==BigInt(offset)) {
    p.mismatch=true
    await stopFileTransfer(client,info.serverFileTransferID).catch(()=>{})
    throw new FileNotice('The incomplete copy changed. List again.')
  }
  const sink=new WritableStream({async write(chunk){
    const buf=Buffer.allocUnsafe(chunk.length)
    if ((await file.read(buf,0,buf.length,offset)).bytesRead!==buf.length || !buf.equals(chunk)) {
      p.mismatch=true
      throw new FileNotice('The copies don’t match. Upload again from the start.')
    }
    offset+=buf.length
    job.progress?.(offset,p.have)
  }})
  await downloadFileData(client.remoteHost,info,sink,options)
  if (offset!==p.have) throw new FileNotice('Couldn’t check the whole copy. Try again.')
}
async function prove(job,p,password,file) {
  await verifyPartial(job,p,password)
  await comparePrefix(job,p,password,file)
  const local=await lstat(p.path,{bigint:true})
  if (!local.isFile() || !same(local,p.stat)) throw new FileNotice('The file changed. Choose it again.')
  await verifyPartial(job,p,password)
}
export async function removePartial(session,ref,passwords,win,{signal:cancel,progress,commit}={}) {
  const ticket=partialsOf(session).get(ref)
  const mismatch='Another file now has this upload’s name. Nothing was deleted.'
  if (!ticket?.stopped || unobserved(ticket,session)) throw new FileNotice('List again and select the file to delete.')
  if (ticket.mismatch) throw new FileNotice(mismatch)
  const {client}=session, signal=stopped(session,cancel)
  const p=ticket.path ? {...ticket} : await pickOriginal(win,ticket)
  if (!p || signal.aborted) return {cancelled:true}
  const password=passwords.get(String(p.channel))
  const {file,stat}=await regular(p.path)
  try {
    if (!same(stat,p.stat)) throw new FileNotice('The file changed. Nothing was deleted.')
    await prove({client,session,signal,progress,options:()=>({signal,idleTimeoutMs:COMMAND_MS})},p,password,file)
    signal.throwIfAborted()
    commit?.()
    await deleteFile(client,p.channel,p.remote,{password,signal,timeoutMs:COMMAND_MS})
    forget(session,p)
    return {deleted:1}
  } catch (err) {
    if (!p.mismatch && !ticket.mismatch) throw err
    ticket.mismatch=true
    remember(session,ticket)
    throw new FileNotice(mismatch)
  } finally { await file.close() }
}
const permissionDenied=err=>err.code===ErrorCode.PermissionsClientInsufficient || err.code===ErrorCode.FileInvalidPermissions
const renameHelp='Finishing an upload needs permission to rename files there. Ask a server admin.'
// Guests can’t query effective file powers. beta15 checks permission before
// rejecting an identical old/new path (2054). This can never move a file.
async function checkRename(client,channel,folder,opts) {
  const path=child(folder,'upload.part')
  try { await renameFile(client,channel,path,path,opts) }
  catch (err) {
    if (permissionDenied(err)) throw Object.assign(new FileNotice(renameHelp),{needsRename:true})
    if (!missing(err) && err.code!==ErrorCode.FileIOError) throw err
  }
}
// beta15 checks download power before reporting a missing file (2051).
// Negotiate only: never create a probe file or transfer any data.
async function checkDownload(client,channel,folder,opts) {
  try {
    const info=await initFileDownload(client,channel,child(folder,randomUUID()),opts)
    await stopFileTransfer(client,info.serverFileTransferID).catch(()=>{})
  } catch (err) {
    if (permissionDenied(err)) throw Object.assign(new FileNotice('Soundstage checks each upload by reading it back, and you don’t have permission to download files there. Ask a server admin.'),{needsDownload:true})
    if (!missing(err)) throw err
  }
}
// folder: '/' or a checked folder of job.channel ('/clips').
// mode: undefined (new upload, never replaces), 'resume' or 'restart' (a
// recorded partial of yours, see `partials`).
async function upload(job, path, password, expected, folder='/', mode, record) {
  const {file,stat,size}=await regular(path)
  const name=record?.name ?? basename(path)
  const mine=partialsOf(job.session), prior=mode && mine.get(record.ref)
  const restart=mode==='restart', baseline=record.stamp ?? record.seen
  const replace=mode && !baseline ? null : record.replace
  let ref=record.ref, transfer
  try {
    const {client,channel,signal}=job, dest=child(folder,name)
    if (reserved(dest) || incomplete(name)) throw new FileNotice('Soundstage reserves that name. Choose another one.')
    if (expected && !same(stat,expected)) throw new FileNotice('The file changed. Choose it again.')
    job.check()
    let from=0, remote=record.remote, info
    const opts={password,signal,timeoutMs:COMMAND_MS}
    await checkRename(client,channel,folder,opts)
    if (prior) prior.denied=false
    if (mode==='resume') {
      await prove(job,record,password,file)
      from=record.have
    } else await checkDownload(client,channel,folder,opts)
    job.check()
    if (from<size) {
      if (from) info=await initFileUpload(client,channel,remote,BigInt(size),{...opts,overwrite:false,resume:true})
      else ({info,remote}=await claim(job,folder,name,size,opts,restart ? record.remote : null))
      if (info.seekPosition!==BigInt(from)) {
        await stopFileTransfer(client,info.serverFileTransferID).catch(()=>{})
        throw new FileNotice('The incomplete copy changed. List again.')
      }
      // A restart has its own ticket. A failed claim, transfer or rename
      // must not cost the user the previous copy or its recovery actions.
      if (restart) ref=randomUUID()
      const p={ref,path,stat,channel,folder,remote,name,size,have:from || undefined,
        replace:restart ? null : replace,original:record.original,connection:connection(job.session)}
      // From negotiation onwards the server can hold a partial. Register
      // before the first byte, not after a possibly impossible network check.
      mine.set(p.ref,p)
      const source=file.createReadStream({autoClose:false,start:from,end:size-1})
      // destroy() closes even an autoClose:false stream’s shared handle.
      // Keep it for readback; the outer finally closes it.
      transfer=trackUpload(client,info)
      // The SDK writes one chunk at a time. Its failed.bytes excludes the
      // last socket write if Cancel beat the callback, even if the server
      // got part of it. Count chunks handed to the writer, not read-ahead.
      p.written=from
      async function* chunks() {
        for await (const chunk of source) {
          signal.throwIfAborted()
          p.written+=chunk.length
          yield chunk
        }
      }
      try { await uploadFileData(client.remoteHost,info,chunks(),job.options(name,size,from)) }
      catch (err) { source.destroy(); throw err }
      // The SDK waits for server EOF. Cancel can still land before the
      // first complete listing; in that case require both stable reads.
      transfer.off?.()
      transfer.off=null
      transfer.resolve(size)
      p.written=p.have=size
    }
    job.check()
    const ticket=mine.get(ref)
    if (!ticket || ticket.remote!==remote || ticket.channel!==channel) throw new FileNotice('List again to check the incomplete copy.')
    // Only a proven old prefix can release its name or carry forward a
    // Replace decision. Never read an unobserved reconnect row as ours.
    let verified=false
    if (restart && baseline && prior && !prior.mismatch && !unobserved(prior,job.session)) {
      try {
        await prove(job,record,password,file)
        verified=true
      } catch {
        if (record.mismatch && mine.get(record.ref)===prior) {
          prior.mismatch=true
          remember(job.session,prior)
        }
      }
      job.check()
    }
    if (from<size) {
      const staged=await present(client,channel,remote,password,signal)
      if (Number(staged?.size)!==size || !observe(ticket,staged)) throw new FileNotice('The server did not receive the whole file.')
      // beta15 rejects a second transfer (2058), but a peer can still
      // rename another file over an active stage. Size and time alone
      // cannot catch that substitution. A complete retry ran prove() above.
      await comparePrefix(job,ticket,password,file)
    }
    const local=await lstat(path,{bigint:true})
    if (!local.isFile() || !same(local,stat)) throw new FileNotice('The file changed during upload. Choose it again.')
    // No conditional rename on beta15. Recheck both names in one listing
    // immediately before publication. Never delete a destination first.
    const rows=await listFiles(client,channel,folder,opts)
    const staged=rows.find(r=>r.name===basename(remote))
    if (mine.get(ref)!==ticket || ticket.remote!==remote || ticket.channel!==channel ||
        !staged || stamp(staged)!==ticket.stamp) throw new FileNotice('The incomplete copy changed. The upload wasn’t finished.')
    job.check()
    const old=restart && rows.find(r=>!r.isDirectory && r.name===basename(record.remote))
    const unchanged=old && verified && mine.get(record.ref)===prior && !prior.mismatch &&
      prior.remote===record.remote && prior.channel===channel && stamp(old)===baseline
    const target=rows.find(r=>r.name===name)
    const approved=(!restart || unchanged) && target && !target.isDirectory && replace?.replace && stamp(target)===replace.stamp
    // A late arrival, including another pending claim, always keeps its name.
    const used=new Set()
    for (const row of rows) {
      if (row.name===basename(remote) || (approved && row===target) || (unchanged && row===old)) continue
      used.add(row.name)
      if (!row.isDirectory && incomplete(row.name)) used.add(incomplete(row.name))
    }
    const final=used.has(name) ? nextFree(record.original || name,used) : name
    job.finish(name,size)
    try { await renameFile(client,channel,remote,child(folder,final),opts) }
    catch (err) {
      if (!permissionDenied(err)) throw err
      ticket.denied=true
      throw new FileNotice('Upload not finished: you need permission to rename files here.')
    }
    forget(job.session,ticket)
    // Even an exact prefix can belong to somebody else. Retire the local
    // reminder only; removing a server file requires a separate decision.
    if (restart && prior && mine.get(record.ref)===prior) forget(job.session,prior)
    return {name:final,...(restart ? {earlier:basename(record.remote)} : final!==name ? {late:name} : {}),...(from ? {resumedFrom:from} : {})}
  } catch (err) {
    const p=mine.get(ref)
    if (p) {
      if (transfer && !p.stopped && !p.stamp) {
        p.settling=settleUpload(job.session,p,password,transfer).catch(()=>{}).finally(()=>{
          delete p.settling
          if (mine.get(p.ref)===p) remember(job.session,p)
        })
      }
      if (!p.stopped) p.stopped=performance.now()
      if (record.mismatch && p.remote===record.remote) p.mismatch=true
      remember(job.session,p)
      err.partial=describePartial(p,!p.path || same(stat,p.stat),job.session)
    }
    throw err
  } finally { await file.close() }
}
async function download(job, entry, path, password) {
  checkPath(path)
  const {name,size}=entry
  try {
    await lstat(path)
    throw new FileNotice('Choose a new file name. Existing files are never replaced.')
  } catch (err) { if (err.code!=='ENOENT') throw err }
  job.check()
  const options=job.options(name,size)
  const info=await initFileDownload(job.client,job.channel,'/'+name,{...options,password})
  job.check()
  if (info.size!==BigInt(size) || info.seekPosition!==0n) throw new FileNotice('File size changed. Refresh before saving.')
  // Write privately next to the destination. Link only a complete file,
  // with no clobber even if another program creates the target mid-transfer.
  const temp=join(dirname(path),`.soundstage-${randomUUID()}.part`)
  const file=await open(temp,'wx',0o600)
  try {
    try {
      job.check()
      const sink=new WritableStream({write:chunk=>file.writeFile(chunk)})
      await downloadFileData(job.client.remoteHost,info,sink,options)
      if ((await file.stat()).size!==size) throw new FileNotice('Incomplete download. Try again.')
    } finally { await file.close() }
    job.check()
    job.committing=true
    await link(temp,path)
    return {name:basename(path)}
  } finally { await unlink(temp) }
}
async function list(job, scope, password, earlier) {
  scope.entries.clear()
  const rows=await listFiles(job.client,job.channel,'/',{password,signal:job.signal,timeoutMs:15000})
  job.check()
  const files=[]
  let skipped=0
  for (const row of rows) {
    const name=row.name, size=Number(row.size)
    if (row.isDirectory || incomplete(name) || !validName(name) || /\.asar$/i.test(name) || !Number.isSafeInteger(size) || size<0 || files.length>=1000) {skipped++;continue}
    const ref=randomUUID()
    scope.entries.set(ref,{name,size})
    files.push({ref,name,size,modified:row.modifiedAt?.getTime()})
  }
  return {files,skipped,...(earlier ? {retained:rows.some(r=>!r.isDirectory && r.name===earlier)} : {})}
}

// ---- Server-wide helpers for media-library.mjs, server-clips-admin.mjs and
// Clip That sharing. They take a live Session and a channel id (bigint) and
// work on paths inside that channel's file area. Passwords pass through in
// memory only. Counters (no names or paths) for the smoke and lab checks.
const counters={lists:0,downloads:0,uploads:0,deletes:0,mkdirs:0}
export const transferActivity=()=>({...counters})
const COMMAND_MS=15000
// '/a/b.webm': 1–16 levels of portable names (validName), no '.' or '..'.
export function serverPath(path) {
  const parts=typeof path==='string' && path.length<=1024 && path.startsWith('/') ? path.slice(1).split('/') : null
  if (!parts || parts.length>16 || !parts.every(validName)) throw new FileNotice('Invalid file path.')
  return '/'+parts.join('/')
}
function live(session) { if (!session?.live) throw new FileNotice('Not connected.') }
const stopped=(session,signal)=>AbortSignal.any([session.abort.signal,signal].filter(Boolean))
// One 524 is waited out (the server's wait + 600 ms) and the command sent
// again; a second refusal comes back as the error (named wait, F8).
async function paced(task,signal) {
  try { return await task() } catch (err) {
    const wait=floodWaitMs(err)
    if (wait===undefined) throw err
    await delay(wait+600,undefined,{signal})
    return task()
  }
}
const missing=err=>err?.code===ErrorCode.FileNotFound || err?.code===ErrorCode.FileInvalidPath

// Every file and folder of one channel (bounded walk, listing only: no
// transfer is opened). Entries the app could not name safely are counted
// in `skipped`, never returned.
export async function listTree(session,cid,password,{maxDepth=4,max=5000,signal}={}) {
  live(session)
  if (!Number.isInteger(maxDepth) || maxDepth<1 || maxDepth>16) throw new FileNotice('Invalid folder depth.')
  const sig=stopped(session,signal)
  counters.lists++
  // Breadth first, one ftgetfilelist per folder (beta15: no recursive
  // listing command). The budget is checked while walking: a server with a
  // huge tree costs at most `max` entries of work, not all of it.
  const entries=[], queue=[['/',0]]
  let skipped=0, truncated=false, folders=0
  while (queue.length && !truncated) {
    sig.throwIfAborted()
    const [dir,depth]=queue.shift()
    if (++folders>Math.max(64,max)) { truncated=true; break }
    // Replies to scans started before settlement can still contain a
    // shorter prefix. Only compare tickets already settled at request time.
    const mine=partialsOf(session), pending=new Set(), settled=new Set()
    for (const p of mine.values()) if (p.stopped && !p.settling) settled.add(p)
    let rows
    try { rows=await paced(()=>listFiles(session.client,cid,dir,{password,signal:sig,timeoutMs:COMMAND_MS}),sig) }
    catch (err) { if (dir==='/' || !missing(err)) throw err; continue }
    for (const p of mine.values()) {
      if (p.channel!==cid || p.folder!==dir) continue
      pending.add(p.remote)
      if (!settled.has(p)) continue
      const row=rows.find(r=>r.name===basename(p.remote))
      if (!row || row.isDirectory) { forget(session,p); continue }
      if (unobserved(p,session)) continue
      if (conflicts(p,row)) p.mismatch=true
      remember(session,p)
    }
    for (const row of rows) {
      const size=Number(row.size)
      let path
      try { path=serverPath((dir==='/'?'':dir)+'/'+row.name) } catch { skipped++; continue }
      if (!Number.isSafeInteger(size) || size<0) { skipped++; continue }
      if (!row.isDirectory && incomplete(row.name) && !pending.has(path)) {
        const hint=owners.get(session).hints?.get(hintKey({channel:cid,remote:path}))
        if (hint) {
          // Never adopt a replacement's shorter length or newer stamp just
          // because the same user rejoined at the same address.
          const p={ref:randomUUID(),channel:cid,folder:dir,remote:path,...hint,stopped:true}
          if (!unobserved(p,session) && !observe(p,row)) p.mismatch=true
          mine.set(p.ref,p)
          remember(session,p)
        }
      }
      if (entries.length>=max) { truncated=true; break }
      entries.push({path,name:row.name,size:row.isDirectory?0:size,modified:row.modifiedAt?.getTime() ?? null,isDirectory:!!row.isDirectory,depth:depth+1})
      if (row.isDirectory && depth+1<maxDepth) queue.push([path,depth+1])
    }
  }
  return {entries,skipped,truncated}
}

// Soundstage pins live in /.soundstage (pins.mjs). Ordinary deletes (Files,
// media library, clip cleanup) never include that folder or anything in it;
// only pins.mjs touches it, through its own temp + rename writes.
export const RESERVED_DIR='/.soundstage'
export const reserved=path=>path===RESERVED_DIR || path.startsWith(RESERVED_DIR+'/')

// Delete paths in one channel. ftdeletefile is not atomic (F5): the server
// stops at the first path it cannot delete, and the rows before it are
// already gone. So: batches of at most 50, a re-list after every batch, and
// each path reported from what the server shows afterwards:
//   deleted  removed by this request (a folder takes its contents, F6)
//   gone     missing when the server reached it (deleted by someone else)
//   failed   still there, with the reason (permission, password, …)
// Rows the server never reached because an earlier row was missing are sent
// again in the next pass.
export async function deletePaths(session,cid,paths,password,{signal}={}) {
  live(session)
  if (!Array.isArray(paths) || !paths.length || paths.length>5000) throw new FileNotice('Choose files to delete.')
  const wanted=[...new Set(paths.map(serverPath))]
  if (wanted.some(reserved)) throw new FileNotice('Soundstage pins aren’t deleted with other files. Change them in the pins menu.')
  const sig=stopped(session,signal), c=session.client
  // A path inside a folder that is also being deleted goes with that folder.
  const parentOf=new Map()
  for (const p of wanted) { const up=wanted.find(q=>q!==p && p.startsWith(q+'/')); if (up) parentOf.set(p,up) }
  const queue=wanted.filter(p=>!parentOf.has(p))
  const depth=Math.max(...queue.map(p=>p.split('/').length-1))
  const out={deleted:[],gone:[],failed:[],batches:0,relists:0}
  const present=async()=>{ out.relists++; return new Set((await listTree(session,cid,password,{maxDepth:depth,max:1e6,signal:sig})).entries.map(e=>e.path)) }
  for (let i=0;i<queue.length;i+=50) {
    let batch=queue.slice(i,i+50)
    while (batch.length) {
      let error
      out.batches++
      counters.deletes++
      try { await paced(()=>deleteFile(c,cid,batch,{password,signal:sig,timeoutMs:COMMAND_MS}),sig) }
      catch (err) { if (sig.aborted) throw err; error=err }
      const now=await present()
      const firstLeft=batch.findIndex(p=>now.has(p))
      if (!error) {
        for (const p of batch) (now.has(p) ? out.failed.push({path:p,error:'Still on the server after deleting. Refresh and try again.',code:null}) : out.deleted.push(p))
        break
      }
      // A missing row ended the command: rows before it were deleted, it was
      // gone, rows after it were not tried (send those again).
      const refused=firstLeft<0 ? batch.length-1 : firstLeft-1
      if (missing(error) && refused>=0) {
        batch.forEach((p,k)=>{ if (k<refused) out.deleted.push(p); else if (k===refused || !now.has(p)) out.gone.push(p) })
        batch=batch.filter((p,k)=>k>refused && now.has(p))
        continue
      }
      // Anything else (2568, 781, 524 twice, a network error): what is gone
      // went with this request, the rest stays with the reason.
      const reason=error.code===ErrorCode.ChannelInvalidPassword ? 'Enter this channel’s password.' : floodWaitMs(error)!==undefined ? 'TeamSpeak is limiting requests. Try again in a moment.' : message(error)
      const detail=fileError(session,error).detail
      for (const p of batch) (now.has(p) ? out.failed.push({path:p,error:reason,detail,code:typeof error.code==='number'?error.code:null}) : out.deleted.push(p))
      break
    }
  }
  for (const [p,up] of parentOf) {
    const fate=out.deleted.includes(up) ? 'deleted' : out.gone.includes(up) ? 'gone' : 'failed'
    if (fate==='failed') out.failed.push({error:'Not deleted.',code:null,...out.failed.find(f=>f.path===up),path:p})
    else out[fate].push(p)
  }
  for (const path of [...out.deleted,...out.gone]) updatePartials(session,cid,path)
  return out
}

// A download as a Web ReadableStream of the file's bytes (from `offset`).
// The transfer is opened here (one ftinitdownload) and only here; `done`
// settles when the transfer ends. Cancel the stream or abort `signal` to stop.
export async function openDownloadStream(session,cid,path,{password,signal,offset=0}={}) {
  live(session)
  const p=serverPath(path), sig=stopped(session,signal), c=session.client
  if (!Number.isSafeInteger(offset) || offset<0) throw new FileNotice('Invalid offset.')
  counters.downloads++
  const info=await paced(()=>initFileDownload(c,cid,p,{password,signal:sig,timeoutMs:COMMAND_MS,seekPosition:BigInt(offset)}),sig)
  if (info.seekPosition!==BigInt(offset)) {
    await stopFileTransfer(c,info.serverFileTransferID).catch(()=>{})
    throw new FileNotice('The server didn’t start at the requested position. Save a fresh copy.')
  }
  const size=Number(info.size)
  const {readable,writable}=new TransformStream({},new CountQueuingStrategy({highWaterMark:8}),new CountQueuingStrategy({highWaterMark:8}))
  // The SDK never closes its sink: end the stream here, either way.
  const done=downloadFileData(c.remoteHost,info,writable,{signal:sig,timeoutMs:COMMAND_MS,idleTimeoutMs:COMMAND_MS})
    .then(()=>writable.close(),err=>{ writable.abort(err).catch(()=>{}); throw err })
  done.catch(()=>{})
  return {size,offset,stream:readable,done}
}

const TAIL=64*1024 // Compare this much overlap when continuing a download.
// Save one server file to a local path chosen by the user: private .part
// next to it, hard-linked without replacing anything (as the
// Files panel's downloads).
export async function saveFile(session,cid,path,destination,{password,signal,size,modified,progress,previous,hold}={}) {
  // Never reopen a pathname for append. Keep the original exclusive handle
  // and check that the private directory entry still identifies it.
  const temp=previous?.temp ?? join(dirname(destination),`.soundstage-${randomUUID()}.part`)
  let file=previous?.file, bytes=previous?.have ?? 0, kept=false, stream
  const sig=stopped(session,signal)
  async function intact() {
    const stat=await file.stat({bigint:true}), named=await lstat(temp,{bigint:true})
    if (!named.isFile() || named.nlink!==1n || !same(stat,named) || stat.size!==BigInt(bytes)) throw new FileNotice('The temporary download changed. Save a fresh copy.')
    return stat
  }
  async function discard() {
    if (!file) return
    const ours=await intact().catch(()=>null)
    await file.close().catch(()=>{})
    if (ours) await unlink(temp).catch(()=>{})
  }
  try {
    live(session)
    checkPath(destination)
    try { await lstat(destination); throw new FileNotice('Choose a new file name. Existing files are never replaced.') } catch (err) { if (err.code!=='ENOENT') throw err }
    const overlap=Buffer.alloc(Math.min(bytes,TAIL)), offset=bytes-overlap.length
    if (previous) {
      const row=await present(session.client,cid,path,password,sig)
      if (!row || row.isDirectory || Number(row.size)!==size || (modified!=null && row.modifiedAt?.getTime()!==modified)) throw new FileNotice('The server file changed. Save a fresh copy.')
      if (!same(previous.stat,await intact()) || (await file.read(overlap,0,overlap.length,offset)).bytesRead!==overlap.length) throw new FileNotice('The temporary download changed. Save a fresh copy.')
    } else file=await open(temp,'wx+',0o600)
    const opened=await openDownloadStream(session,cid,path,{password,signal,offset})
    stream=opened.stream
    const total=opened.size
    if (size!==undefined && total!==size) throw new FileNotice('File size changed. Refresh before saving.')
    let checked=0
    try {
      for await (const chunk of stream) {
        const n=Math.min(overlap.length-checked,chunk.length)
        if (n && !overlap.subarray(checked,checked+n).equals(chunk.subarray(0,n))) throw new FileNotice('The server file changed. Save a fresh copy.')
        checked+=n
        if (n===chunk.length) continue
        const {bytesWritten}=await file.write(chunk,n,chunk.length-n,bytes)
        bytes+=bytesWritten
        if (bytesWritten!==chunk.length-n) throw new FileNotice('Could not write the complete file.')
        progress?.(bytes,total)
      }
      await opened.done
      if (bytes!==total) throw new Error('Incomplete download')
    } catch (err) {
      if (hold && !(err instanceof FileNotice) && bytes>0 && bytes<total && !session.abort.signal.aborted) {
        kept=hold({file,temp,have:bytes,stat:await intact(),discard})
      }
      throw err
    }
    await intact()
    sig.throwIfAborted()
    await link(temp,destination)
    await file.close().catch(()=>{})
    file=null
    await unlink(temp).catch(()=>{})
    return {name:basename(destination),size:total}
  } finally {
    if (stream && !stream.locked) await stream.cancel().catch(()=>{})
    if (!kept) await discard()
  }
}

// ---- Folder operations (measured on TeamSpeak 6.0.0-beta15).
// ftcreatedir needs its parent to exist (2052 otherwise): create one level
// at a time. A folder already there is reported, never an error for parents.
export async function createFolder(session,cid,path,{password,signal}={}) {
  live(session)
  const p=serverPath(path), sig=stopped(session,signal), c=session.client
  if (reserved(p)) throw new FileNotice('Soundstage keeps its shared lists in this folder. Choose another name.')
  const parts=p.split('/').slice(1)
  let created=false
  for (let k=1;k<=parts.length;k++) {
    const dir='/'+parts.slice(0,k).join('/')
    counters.mkdirs++
    try { await paced(()=>createDirectory(c,cid,dir,{password,signal:sig,timeoutMs:COMMAND_MS}),sig); created=k===parts.length || created }
    catch (err) {
      err.level=parts[k-1]
      if (err.code!==ErrorCode.FileAlreadyExists || k===parts.length || !(await present(c,cid,dir,password,sig))?.isDirectory) throw err
    }
  }
  return {path:p,created}
}
// Exists? One listing of the parent folder (getFileInfo answers the same,
// but a listing also tells a folder from a file).
async function present(c,cid,path,password,sig) {
  const parent=path.slice(0,path.lastIndexOf('/')) || '/', name=path.slice(path.lastIndexOf('/')+1)
  try { return (await paced(()=>listFiles(c,cid,parent,{password,signal:sig,timeoutMs:COMMAND_MS}),sig)).find(e=>e.name===name) ?? null }
  catch (err) { if (missing(err)) return null; throw err }
}
const child=(folder,name)=>serverPath((folder==='/'?'':folder)+'/'+name)
const stamp=row=>row && `${row.isDirectory?'d':'f'}:${row.size}:${row.modifiedAt?.getTime()}`
// Plan against a fresh listing, not the (possibly clipped) media scan. Reserve
// original and suggested names within this batch as well as on the server.
export async function planClashes(session,cid,folder,items,password,signal) {
  live(session)
  if (folder!=='/') serverPath(folder)
  const sig=stopped(session,signal)
  const rows=await paced(()=>listFiles(session.client,cid,folder,{password,signal:sig,timeoutMs:COMMAND_MS}),sig)
  const taken=new Map(rows.map(r=>[r.name,r])), used=new Set([...taken.keys(),...items.map(i=>i.name)])
  // Moves need a reviewed target. Fresh uploads can claim the next .part
  // automatically and check the final destination again at publication.
  const pending=new Set(), moving=items.some(i=>i.cid!==undefined)
  for (const row of rows) {
    const label=!row.isDirectory && incomplete(row.name)
    if (!label) continue
    pending.add(label); used.add(label)
    if (moving && !taken.has(label)) taken.set(label,null)
  }
  const clashes=[]
  for (const {ref,name,isFolder} of items) {
    const row=taken.get(name), path=child(folder,name)
    if (reserved(path)) throw new FileNotice('Soundstage keeps its shared lists here. Choose another name.')
    if (taken.has(name)) {
      const alt=nextFree(name,used,isFolder)
      used.add(alt)
      // A recursive delete must never include any source of this move.
      const replace=!!row && (moving || !row.isDirectory) && !pending.has(name) && !items.some(i=>i.cid===cid && (i.path===path || i.path.startsWith(path+'/')))
      clashes.push({ref,name,alt,replace,folder:!!row?.isDirectory,stamp:stamp(row)})
    }
    taken.set(name,null)
  }
  return clashes
}
async function deleteTarget(session,cid,path,clash,password,signal) {
  const row=await present(session.client,cid,path,password,signal)
  if (reserved(path) || !clash.replace || !row || stamp(row)!==clash.stamp) throw new FileNotice('The destination changed. Nothing was replaced.')
  await deleteFile(session.client,cid,path,{password,signal,timeoutMs:COMMAND_MS})
  updatePartials(session,cid,path)
  counters.deletes++
}
// beta15 has no conditional rename. Don't automatically replay one after a
// flood wait: check the destination immediately before each rename instead.
export async function movePaths(session,cid,paths,to,{password,targetPassword,signal,choices=new Map()}={}) {
  live(session)
  if (!Array.isArray(paths) || !paths.length || paths.length>200) throw new FileNotice('Choose what to move.')
  const sig=stopped(session,signal), c=session.client
  const folder=to.folder==='/' ? '/' : serverPath(to.folder), tcid=to.channel ?? cid
  if (reserved(folder)) throw new FileNotice('Soundstage keeps its shared lists in this folder. Choose another one.')
  const out={moved:[],skipped:[]}
  for (const raw of paths) {
    const from=serverPath(raw), {choice,clash}=choices.get(from) ?? {}, pw=tcid===cid?password:targetPassword
    const name=choice==='keep' ? clash.alt : from.slice(from.lastIndexOf('/')+1)
    let removed=false
    try {
      const dest=child(folder,name)
      if (reserved(from) || reserved(dest)) throw new FileNotice('Soundstage pins stay where they are.')
      if (tcid===cid && dest===from) throw new FileNotice('Already in that folder.')
      if (tcid===cid && (folder===from || folder.startsWith(from+'/'))) throw new FileNotice('A folder can’t go inside itself.')
      if (clash && !['keep','replace'].includes(choice)) { out.skipped.push({path:from,reason:'Left in place.',left:true}); continue }
      if (choice==='replace') {
        if (!await present(c,cid,from,password,sig)) throw new FileNotice('The original is no longer there.')
        await deleteTarget(session,tcid,dest,clash,pw,sig)
        removed=true
      }
      if (await present(c,tcid,dest,pw,sig)) throw new FileNotice(`${name} is already in that folder.`)
      await renameFile(c,cid,from,dest,{password,signal:sig,timeoutMs:COMMAND_MS,...(tcid!==cid && {targetChannelID:tcid,targetChannelPassword:targetPassword})})
      updatePartials(session,cid,from,tcid,dest)
      out.moved.push({path:from,to:dest})
    } catch (err) {
      if (sig.aborted) throw err
      const {error,detail}=fileError(session,err)
      out.skipped.push({path:from,reason:(removed?'The old copy was deleted. ':'')+error,detail})
      if (err.code===ErrorCode.PermissionsClientInsufficient || floodWaitMs(err)!==undefined) { for (const rest of paths.slice(paths.indexOf(raw)+1)) out.skipped.push({path:rest,reason:'Not tried.'}); break }
    }
  }
  return out
}

// Uploads the app makes by itself (Clip That sharing): at least 300 ms
// apart per connection (F8: 524 after ~39 unpaced ftinitupload), never
// replacing a file. `mkdir` creates missing parent folders first.
const uploadSlots=new WeakMap()
export async function uploadInternal(session,cid,path,data,{password,signal,size,mkdir=false}={}) {
  live(session)
  const p=serverPath(path), sig=stopped(session,signal), c=session.client
  if (!Number.isSafeInteger(size) || size<=0) throw new FileNotice('Invalid file size.')
  const previous=uploadSlots.get(c) ?? Promise.resolve()
  let release
  const mine=new Promise(r=>{release=r})
  uploadSlots.set(c,previous.then(()=>mine))
  await previous
  try {
    if (mkdir) {
      const parts=p.split('/').slice(1,-1)
      for (let k=1;k<=parts.length;k++) {
        const dir='/'+parts.slice(0,k).join('/')
        counters.mkdirs++
        try { await paced(()=>createDirectory(c,cid,dir,{password,signal:sig,timeoutMs:COMMAND_MS}),sig) }
        catch (err) {
          if (err.code!==ErrorCode.FileAlreadyExists && !(await listFiles(c,cid,k>1?'/'+parts.slice(0,k-1).join('/'):'/',{password,signal:sig,timeoutMs:COMMAND_MS}).catch(()=>[])).some(e=>e.isDirectory && e.name===parts[k-1])) throw err
        }
      }
    }
    counters.uploads++
    await paced(()=>uploadFile(c,cid,p,data,{password,size,overwrite:false,resume:false,signal:sig,timeoutMs:COMMAND_MS,idleTimeoutMs:COMMAND_MS}),sig)
    return {path:p}
  } finally {
    setTimeout(release,300)
  }
}

// Soundstage's own shared lists (pins.mjs) are never an upload destination (reserved() above).
export function installChannelFiles({win,trusted}) {
  let scope, running
  function reset() {
    if (scope) scope.drop=undefined
    scope=undefined
    running?.controller.abort()
    return running?.done
  }
  function bind(session) {
    const {client}=session
    const locked=!!client.view.channel(client.channelID)?.hasPassword
    if (scope?.session!==session || scope.channel!==client.channelID || scope.locked!==locked) {
      reset()
      scope={session,channel:client.channelID,locked,id:randomUUID(),entries:new Map()}
    }
    return scope.id
  }
  // Where an upload goes: {channel, folder} as the page named it on the
  // button, checked here (a channel that exists, a plain path), or the top of
  // the channel you are in. `label` is what the picker and the card say.
  function destination(current,to) {
    const view=current.session.client.view
    const id=to===undefined ? current.channel : typeof to?.channel==='string' && /^\d{1,20}$/.test(to.channel) ? BigInt(to.channel) : undefined
    const ch=id && view.channel(id)
    if (!ch) throw new FileNotice('That channel no longer exists.')
    const folder=to===undefined || to.folder==='/' ? '/' : serverPath(to.folder)
    if (reserved(folder)) throw new FileNotice('Soundstage keeps its shared lists in this folder. Choose another one.')
    return {channel:ch.id,folder,name:ch.name,locked:!!ch.hasPassword,label:`#${ch.name}${folder==='/'?'':' / '+folder.slice(1).split('/').join(' / ')}`}
  }
  // A room join doesn't authorize file commands. Never put a password on
  // the session, scope, progress events or file references.
  async function run(job, current, op, entry, password, to) {
    try {
      job.check()
      if (op==='list') return await list(job,current,password)
      const channelName=job.client.view.channel(job.channel)?.name || 'current channel'
      if (op==='upload') {
        let items=entry?.items ?? [entry], clashes=entry?.clashes
        if (entry?.mode && to.locked && password===undefined) return {needsPassword:true}
        if (entry?.mode && !entry.path) {
          const picked=await pickOriginal(win,entry)
          job.check()
          if (!picked) return {cancelled:true,picker:true}
          items=[picked]
        }
        if (!entry) {
          current.drop=undefined
          const result=await dialog.showOpenDialog(win,{title:`Upload to ${to.label}`,buttonLabel:'Upload',properties:['openFile','multiSelections','dontAddToRecent']})
          job.check()
          if (result.canceled || !result.filePaths.length) return {cancelled:true,picker:true}
          items=[]
          for (const path of result.filePaths) {
            const {file,stat}=await regular(path)
            await file.close()
            items.push({path,stat,name:basename(path),ref:randomUUID()})
          }
        }
        // A collision keeps only a main-owned, same-scope picker ticket. The
        // page may choose among the reviewed outcomes, never supply a path.
        const askClashes=async()=>{
          const found=await planClashes(job.session,to.channel,to.folder,items,password,job.signal)
          if (!found.length) return null
          job.check()
          const ref=randomUUID()
          current.drop={items,clashes:found,to,ref}
          return {ref,clashes:found}
        }
        if (!clashes && !entry?.mode) {
          if (items.length===1) {
            const [item]=items
            for (const p of partialsOf(job.session).values()) {
              if (p.channel===to.channel && p.folder===to.folder && p.path===item.path && p.name===item.name) {
                if (!same(item.stat,p.stat)) continue // new selection, new clash review
                return {error:'This upload is unfinished. Choose how to continue.',partial:describePartial(p,true,job.session)}
              }
            }
          }
          const ask=await askClashes()
          if (ask) return ask
        }
        let uploaded, count=0
        try {
          for (const item of items) {
            job.check()
            const clash=clashes?.find(c=>c.ref===item.ref), choice=job.choices?.[item.ref]
            if (clash && choice!=='keep' && choice!=='replace') continue
            if (clash && choice==='replace' && !clash.replace) throw new FileNotice('Keep both or leave the file on this PC.')
            const record=clash ? {...item,original:item.name,name:choice==='keep'?clash.alt:item.name,replace:choice==='replace'?clash:null} : item
            job.committing=false
            uploaded=await upload(job,item.path,password,item.stat,to.folder,item.mode,record)
            count++
          }
        } catch (err) {
          job.sent=count
          throw err
        }
        // Every clash was answered "Leave it on this PC": nothing was sent.
        // Its own key: list() below also returns a `skipped` count.
        if (!uploaded) return {left:true}
        if (count>1) uploaded.count=count
        if (count<items.length) uploaded.leftCount=items.length-count
        job.check()
        job.committing=true
        // A large upload outlives the gesture for a new library scan. Check
        // the earlier leaf as part of this upload, in its destination only.
        try {
          if (to.channel===current.channel && to.folder==='/') {
            const {skipped:_unlisted,...listed}=await list(job,current,password,uploaded.earlier)
            return {...uploaded,...listed}
          }
          if (uploaded.earlier) {
            const old=await present(job.client,to.channel,child(to.folder,uploaded.earlier),password,job.signal)
            uploaded.retained=!!old && !old.isDirectory
          }
        } catch {} // Upload may be allowed without browse access.
        return uploaded
      }
      const result=await dialog.showSaveDialog(win,{title:`Save from ${channelName}`,defaultPath:entry.name,properties:['dontAddToRecent','showOverwriteConfirmation']})
      job.check()
      if (result.canceled || !result.filePath) return {cancelled:true}
      return await download(job,entry,result.filePath,password)
    } catch (err) {
      // A confirmed drop stays staged only while its channel password is asked.
      if (err.code===ErrorCode.ChannelInvalidPassword) {job.keep=true;return {needsPassword:true,detail:refusalDetail(job.session,err)}}
      if (op==='upload' && missing(err)) return {error:`${to.label} no longer exists. List the files again.`,detail:refusalDetail(job.session,err)}
      // Only return the recovery card once the transfer has settled or
      // timed out. Cancelling the upload does not cancel this metadata check.
      if (err?.partial?.settling) {
        if (current===scope && !win.isDestroyed())
          win.webContents.send('update','fileProgress',{id:current.id,name:err.partial.name,stopping:true})
        const ticket=partialsOf(job.session).get(err.partial.ref)
        if (ticket) {
          await ticket.settling
          err.partial=describePartial(ticket,!err.partial.changed,job.session)
        }
      }
      const partial=err?.partial ? {partial:{...err.partial,label:to?.label}} : {}
      const outcome=job.signal.aborted ? {cancelled:true} : fileError(job.session,err)
      return {...outcome,...partial,sent:job.sent,needsRename:err.needsRename,needsDownload:err.needsDownload}
    } finally {
      running=undefined
      if (entry && current.drop===entry && !job.keep) current.drop=undefined
    }
  }
  // Only the preload's native drop handoff stages a file. Its path stays in
  // memory with this channel scope and is never returned to the page.
  async function stage(current, path, dest) {
    current.drop=undefined
    if (typeof path!=='string' || !path || path.length>32767) return {error:'Drop a file saved on this computer.'}
    try {
      const to=destination(current,dest)
      const {file,stat,size}=await regular(path)
      await file.close()
      if (scope!==current || !current.session.live || current.session.client.channelID!==current.channel) return {error:'Channel changed. Reopen Files.'}
      const ref=randomUUID()
      current.drop={ref,path,stat,to,name:basename(path)}
      return {ref,name:basename(path),size,channel:to.name,label:to.label,locked:to.locked}
    } catch (err) { return {error:message(err)} }
  }
  ipcMain.handle('channel-files',(e,op,id,ref,password,dest)=>{
    const current=scope
    if (!trusted(e) || !current || current.id!==id || !current.session.live || !current.channel ||
        current.channel!==current.session.client.channelID) return {error:'Channel changed. Reopen Files.'}
    if (password!==undefined && (typeof password!=='string' || password.length>256)) return {error:'Invalid channel password.'}
    if (op==='partials') return uploadState(current.session)
    if (op==='cancel') {
      if (!running?.committing) running?.controller.abort()
      return {}
    }
    if (op==='discard') {
      if (current.drop?.ref===ref) current.drop=undefined
      const p=partialsOf(current.session).get(ref)
      if (p?.stopped && !running) forget(current.session,p)
      return {}
    }
    if (running) return {error:'Finish the current file request first.'}
    if (op==='drop') return password===undefined ? stage(current,ref,dest) : {error:'Drop the file again.'}
    // [w031] Resume (or explicitly replace) a stopped upload of yours by its
    // handle: it goes back to the same channel and folder it was sent to.
    let recovery
    const choices=dest?.choices
    if (op==='resume' || op==='restart') {
      const rec=typeof ref==='string' && partialsOf(current.session).get(ref)
      if (!rec?.stopped || (op==='resume' && unobserved(rec,current.session))) return {error:'That upload can’t be continued any more. Upload the file again.'}
      if (rec.settling) return {error:'List again to check the incomplete copy.'}
      const ch=current.session.client.view.channel(rec.channel)
      if (!ch) return {error:'That channel no longer exists.'}
      recovery={...rec,mode:op}
      dest={channel:String(rec.channel),folder:rec.folder}
      op='upload'
    }
    // Only a main-created ticket may carry a path, stat or mode.
    const entry=op!=='upload' ? current.entries.get(ref) : recovery ?? (ref===undefined ? undefined : current.drop?.ref===ref ? current.drop : null)
    if (entry===null) return {error:'Drop the file again.'}
    if (op!=='list' && op!=='upload' && !(op==='download' && entry)) return {error:'Refresh the list and select a file.'}
    // A dropped file goes where its card said, whatever is browsed by now.
    let to
    if (op==='upload') try { to=entry?.to ?? destination(current,dest) } catch (err) { return {error:message(err)} }
    const controller=new AbortController(), {signal}=controller
    const job=running={session:current.session,client:current.session.client,channel:to?.channel ?? current.channel,signal,controller,choices,
      check(){
        signal.throwIfAborted()
        if (scope!==current || !current.session.live || this.client.channelID!==current.channel) throw new FileNotice('Channel changed.')
      },
      // Sending the last byte still leaves a cancellable server check.
      finish(name,total){
        this.committing=true
        if (!win.isDestroyed()) win.webContents.send('update','fileProgress',{id,name,bytes:total,total,finishing:true})
      },
      options(name,total,from=0,checking=false){
        let last=-Infinity
        function progress({bytes}) {
          bytes+=from
          if (current!==scope || signal.aborted || win.isDestroyed() || running!==job) return
          if (bytes && bytes!==total && performance.now()-last<100) return
          if (bytes) last=performance.now()
          win.webContents.send('update','fileProgress',{id,name,bytes,total,checking})
        }
        progress({bytes:0})
        return {signal,timeoutMs:15000,idleTimeoutMs:15000,trace:{progress}}
      }
    }
    job.done=run(job,current,op,entry,password,to)
    return job.done
  })
  return {bind,reset}
}
