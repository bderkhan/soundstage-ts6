import {dialog, ipcMain} from 'electron'
import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {link, lstat, open, unlink} from 'node:fs/promises'
import pathApi, {basename, dirname, join, win32} from 'node:path'
import {ErrorCode} from '@honeybbq/teamspeak'
import {listFiles, uploadFile, initFileDownload, downloadFileData} from '@honeybbq/teamspeak/file/classic'

// A server entry is one portable leaf, never a path. Reject device names,
// alternate streams, invisible direction changes and ambiguous suffixes.
function validName(name) {
  return !!name && Buffer.byteLength(name)<=255 && name===name.trim() &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}]|[.]$/u.test(name) &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(name)
}
class FileNotice extends Error {}
function message(err) {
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
async function regular(path) {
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
async function upload(job, path, password, expected) {
  const {file,stat,size}=await regular(path)
  try {
    // A dropped file was confirmed by name and size: send exactly that file.
    if (expected && !same(stat,expected)) throw new FileNotice('The dropped file changed. Drop it again.')
    job.check()
    const name=basename(path)
    const options=job.options(name,size)
    const source=file.createReadStream({autoClose:false,end:size-1})
    try {
      await uploadFile(job.client,job.channel,'/'+name,source,{...options,password,size,overwrite:false,resume:false})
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
  // A room join doesn't authorize file commands. Never put a password on
  // the session, scope, progress events or file references.
  async function run(job, current, op, entry, password) {
    try {
      job.check()
      if (op==='list') return await list(job,current,password)
      const channelName=job.client.view.channel(job.channel)?.name || 'current channel'
      if (op==='upload') {
        let path=entry?.path
        if (!entry) {
          current.drop=undefined
          const result=await dialog.showOpenDialog(win,{title:`Upload to ${channelName}`,buttonLabel:'Upload',properties:['openFile','dontAddToRecent']})
          job.check()
          if (result.canceled || result.filePaths.length!==1) return {cancelled:true,picker:true}
          path=result.filePaths[0]
        }
        const uploaded=await upload(job,path,password,entry?.stat)
        job.check()
        job.committing=true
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
      return job.signal.aborted ? {cancelled:true} : {error:message(err)}
    } finally {
      running=undefined
      if (entry && current.drop===entry && !job.keep) current.drop=undefined
    }
  }
  // Only the preload's native drop handoff stages a file. Its path stays in
  // memory with this channel scope and is never returned to the page.
  async function stage(current, path) {
    current.drop=undefined
    if (typeof path!=='string' || !path || path.length>32767) return {error:'Drop a file saved on this computer.'}
    try {
      const {file,stat,size}=await regular(path)
      await file.close()
      if (scope!==current || !current.session.live || current.session.client.channelID!==current.channel) return {error:'Channel changed. Reopen Files.'}
      const ref=randomUUID()
      current.drop={ref,path,stat}
      return {ref,name:basename(path),size,channel:current.session.client.view.channel(current.channel)?.name || 'current channel',locked:current.locked}
    } catch (err) { return {error:message(err)} }
  }
  ipcMain.handle('channel-files',(e,op,id,ref,password)=>{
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
    if (op==='drop') return password===undefined ? stage(current,ref) : {error:'Drop the file again.'}
    // Uploads take no path: the native picker, or this scope's staged drop.
    const entry=op!=='upload' ? current.entries.get(ref) : ref===undefined ? undefined : current.drop?.ref===ref ? current.drop : null
    if (entry===null) return {error:'Drop the file again.'}
    if (op!=='list' && op!=='upload' && !(op==='download' && entry)) return {error:'Refresh the list and select a file.'}
    const controller=new AbortController(), {signal}=controller
    const job=running={client:current.session.client,channel:current.channel,signal,controller,
      check(){
        signal.throwIfAborted()
        if (scope!==current || !current.session.live || this.client.channelID!==this.channel) throw new FileNotice('Channel changed.')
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
    job.done=run(job,current,op,entry,password)
    return job.done
  })
  return {bind,reset}
}
