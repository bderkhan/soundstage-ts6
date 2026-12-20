import {dialog, ipcMain} from 'electron'
import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {link, lstat, open, unlink} from 'node:fs/promises'
import pathApi, {basename, dirname, join, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {listFiles, listFilesRecursive, uploadFile, initFileDownload, downloadFileData, deleteFile, createDirectory} from '@honeybbq/teamspeak/file/classic'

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
// folder: '/' or a checked folder of job.channel ('/clips').
async function upload(job, path, password, expected, folder='/') {
  const {file,stat,size}=await regular(path)
  try {
    // A dropped file was confirmed by name and size: send exactly that file.
    if (expected && !same(stat,expected)) throw new FileNotice('The dropped file changed. Drop it again.')
    job.check()
    const name=basename(path)
    const options=job.options(name,size)
    const source=file.createReadStream({autoClose:false,end:size-1})
    try {
      await uploadFile(job.client,job.channel,(folder==='/'?'':folder)+'/'+name,source,{...options,password,size,overwrite:false,resume:false})
    } finally { source.destroy() }
    return {name}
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
  // Write privately next to the destination. Publish only a complete file,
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
async function list(job, scope, password) {
  scope.entries.clear()
  const rows=await listFiles(job.client,job.channel,'/',{password,signal:job.signal,timeoutMs:15000})
  job.check()
  const files=[]
  let skipped=0
  for (const row of rows) {
    const name=row.name, size=Number(row.size)
    if (row.isDirectory || !validName(name) || /\.asar$/i.test(name) || !Number.isSafeInteger(size) || size<0 || files.length>=1000) {skipped++;continue}
    const ref=randomUUID()
    scope.entries.set(ref,{name,size})
    files.push({ref,name,size,modified:row.modifiedAt?.getTime()})
  }
  return {files,skipped}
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
  const rows=await paced(()=>listFilesRecursive(session.client,cid,'/',{password,maxDepth,signal:sig,timeoutMs:COMMAND_MS}),sig)
  const entries=[]
  let skipped=0, truncated=false
  for (const row of rows) {
    const size=Number(row.size)
    let path
    try { path=serverPath(row.path) } catch { skipped++; continue }
    if (!Number.isSafeInteger(size) || size<0) { skipped++; continue }
    if (entries.length>=max) { truncated=true; break }
    entries.push({path,name:row.name,size:row.isDirectory?0:size,modified:row.modifiedAt?.getTime() ?? null,isDirectory:!!row.isDirectory,depth:path.split('/').length-1})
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
      for (const p of batch) (now.has(p) ? out.failed.push({path:p,error:reason,code:typeof error.code==='number'?error.code:null}) : out.deleted.push(p))
      break
    }
  }
  for (const [p,up] of parentOf) {
    const fate=out.deleted.includes(up) ? 'deleted' : out.gone.includes(up) ? 'gone' : 'failed'
    if (fate==='failed') out.failed.push({path:p,error:out.failed.find(f=>f.path===up)?.error ?? 'Not deleted.',code:out.failed.find(f=>f.path===up)?.code ?? null})
    else out[fate].push(p)
  }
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
  const size=Number(info.size)
  const {readable,writable}=new TransformStream({},new CountQueuingStrategy({highWaterMark:8}),new CountQueuingStrategy({highWaterMark:8}))
  // The SDK never closes its sink: end the stream here, either way.
  const done=downloadFileData(c.remoteHost,info,writable,{signal:sig,timeoutMs:COMMAND_MS,idleTimeoutMs:COMMAND_MS})
    .then(()=>writable.close(),err=>{ writable.abort(err).catch(()=>{}); throw err })
  done.catch(()=>{})
  return {size,offset,stream:readable,done}
}

// Save one server file to a local path chosen by the user: private .part
// next to it, published by hard link without replacing anything (as the
// Files panel's downloads).
export async function saveFile(session,cid,path,destination,{password,signal,size,progress}={}) {
  live(session)
  checkPath(destination)
  try { await lstat(destination); throw new FileNotice('Choose a new file name. Existing files are never replaced.') } catch (err) { if (err.code!=='ENOENT') throw err }
  const {stream,size:total,done}=await openDownloadStream(session,cid,path,{password,signal})
  if (size!==undefined && total!==size) { await stream.cancel().catch(()=>{}); throw new FileNotice('File size changed. Refresh before saving.') }
  const temp=join(dirname(destination),`.soundstage-${randomUUID()}.part`)
  const file=await open(temp,'wx',0o600)
  try {
    try {
      let bytes=0
      for await (const chunk of stream) { await file.write(chunk); bytes+=chunk.byteLength; progress?.(bytes,total) }
      await done
      if ((await file.stat()).size!==total) throw new FileNotice('Incomplete download. Try again.')
    } finally { await file.close() }
    await link(temp,destination)
    return {name:basename(destination),size:total}
  } finally { await unlink(temp).catch(()=>{}) }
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

// Soundstage's own shared lists (pins.mjs) are never an upload destination.
const reserved=folder=>folder==='/.soundstage' || folder.startsWith('/.soundstage/')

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
        let path=entry?.path
        if (!entry) {
          current.drop=undefined
          const result=await dialog.showOpenDialog(win,{title:`Upload to ${to.label}`,buttonLabel:'Upload',properties:['openFile','dontAddToRecent']})
          job.check()
          if (result.canceled || result.filePaths.length!==1) return {cancelled:true,picker:true}
          path=result.filePaths[0]
        }
        const uploaded=await upload(job,path,password,entry?.stat,to.folder)
        job.check()
        job.committing=true
        // The scope's own list is the top of the channel you are in.
        if (to.channel!==current.channel || to.folder!=='/') return uploaded
        try {return {...uploaded,...await list(job,current,password)}}
        catch {return uploaded} // Upload may be allowed without browse access.
      }
      const result=await dialog.showSaveDialog(win,{title:`Save from ${channelName}`,defaultPath:entry.name,properties:['dontAddToRecent','showOverwriteConfirmation']})
      job.check()
      if (result.canceled || !result.filePath) return {cancelled:true}
      return await download(job,entry,result.filePath,password)
    } catch (err) {
      // A confirmed drop stays staged only while its channel password is asked.
      if (err.code===ErrorCode.ChannelInvalidPassword) {job.keep=true;return {needsPassword:true}}
      if (op==='upload' && missing(err)) return {error:`${to.label} no longer exists. List the files again.`}
      return job.signal.aborted ? {cancelled:true} : {error:message(err)}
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
      current.drop={ref,path,stat,to}
      return {ref,name:basename(path),size,channel:to.name,label:to.label,locked:to.locked}
    } catch (err) { return {error:message(err)} }
  }
  ipcMain.handle('channel-files',(e,op,id,ref,password,dest)=>{
    const current=scope
    if (!trusted(e) || !current || current.id!==id || !current.session.live || !current.channel ||
        current.channel!==current.session.client.channelID) return {error:'Channel changed. Reopen Files.'}
    if (password!==undefined && (typeof password!=='string' || password.length>256)) return {error:'Invalid channel password.'}
    if (op==='cancel') {
      if (!running?.committing) running?.controller.abort()
      return {}
    }
    if (op==='discard') {
      if (current.drop?.ref===ref) current.drop=undefined
      return {}
    }
    if (running) return {error:'Finish the current file request first.'}
    if (op==='drop') return password===undefined ? stage(current,ref,dest) : {error:'Drop the file again.'}
    // Uploads take no path: the native picker, or this scope's staged drop.
    const entry=op!=='upload' ? current.entries.get(ref) : ref===undefined ? undefined : current.drop?.ref===ref ? current.drop : null
    if (entry===null) return {error:'Drop the file again.'}
    if (op!=='list' && op!=='upload' && !(op==='download' && entry)) return {error:'Refresh the list and select a file.'}
    // A dropped file goes where its card said, whatever is browsed by now.
    let to
    if (op==='upload') try { to=entry?.to ?? destination(current,dest) } catch (err) { return {error:message(err)} }
    const controller=new AbortController(), {signal}=controller
    const job=running={client:current.session.client,channel:to?.channel ?? current.channel,signal,controller,
      check(){
        signal.throwIfAborted()
        if (scope!==current || !current.session.live || this.client.channelID!==current.channel) throw new FileNotice('Channel changed.')
      },
      options(name,total){
        let last=-Infinity
        function progress({bytes}) {
          if (current!==scope || signal.aborted || win.isDestroyed() || running!==job) return
          if (bytes && bytes!==total && performance.now()-last<100) return
          if (bytes) last=performance.now()
          win.webContents.send('update','fileProgress',{id,name,bytes,total})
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
