// Page side of the clip editor's media plumbing.
//  - createEngine(api): the engine worker (engine-worker.js) for analysis,
//    stills, encoder probes and export. stage.media exists only in the page,
//    so this relays the worker's reads (<= 4 MB) and export writes.
//  - pageSource(api, handle, size): a Mediabunny source for the preview
//    players in this page, reading the same handle in <= 4 MB copies.
import {CustomSource} from '../vendor/mediabunny/mediabunny.min.mjs'

const CHUNK=4*1024*1024
const localReaders=new Map()
let localSeq=0
export function registerLocalReader(readFn){
  const id=`mem:${++localSeq}`
  localReaders.set(id,readFn)
  return id
}
async function readRange(api,handle,start,end){
  const custom=localReaders.get(handle)
  if(custom){
    const bytes=await custom(start,end)
    if(!(bytes instanceof Uint8Array)) throw new Error('Media request failed.')
    return bytes
  }
  const r=await api.media('read',{handle,start,end})
  if(!r || r.error || !(r.bytes instanceof Uint8Array)) throw new Error(r?.error || 'Media request failed.')
  return r.bytes
}
export async function readAll(api,handle,start,end){
  if(end-start<=CHUNK) return readRange(api,handle,start,end)
  const out=new Uint8Array(end-start)
  for(let at=start;at<end;at+=CHUNK) out.set(await readRange(api,handle,at,Math.min(end,at+CHUNK)),at-start)
  return out
}
export function pageSource(api,handle,size){
  return new CustomSource({getSize:()=>size,read:(a,b)=>readAll(api,handle,a,b),maxCacheSize:24<<20,prefetchProfile:'fileSystem'})
}

export function createEngine(api){
  let worker=null, seq=0
  const calls=new Map()
  function start(){
    if(worker) return worker
    worker=new Worker(new URL('./engine-worker.js',import.meta.url),{type:'module',name:'Clip editor engine'})
    worker.onmessage=({data})=>{
      if(data.type==='read'){
        readRange(api,data.handle,data.start,data.end).then(
          bytes=>worker?.postMessage({type:'read-reply',rid:data.rid,bytes},[bytes.buffer]),
          err=>worker?.postMessage({type:'read-reply',rid:data.rid,error:String(err.message||err)}))
        return
      }
      if(data.type==='write'){
        api.media('export.write',{id:data.exportId,position:data.position,data:data.data}).then(
          r=>worker?.postMessage(r?.error ? {type:'write-reply',rid:data.rid,error:r.error} : {type:'write-reply',rid:data.rid}),
          err=>worker?.postMessage({type:'write-reply',rid:data.rid,error:String(err?.message||err)}))
        return
      }
      const call=calls.get(data.id)
      if(!call) return
      if(data.type==='progress'){ call.progress?.(data); return }
      if(data.type==='done'){
        calls.delete(data.id)
        if(data.error){ const e=new Error(data.error); e.cancelled=!!data.cancelled; e.gpu=!!data.gpu; e.notice=!!data.notice; call.reject(e) }
        else call.resolve(data.result)
      }
    }
    worker.onerror=e=>{ for(const c of calls.values()) c.reject(new Error(e.message||'The editor engine stopped.')); calls.clear(); worker=null }
    return worker
  }
  function call(type,payload={},progress){
    const id=++seq
    const promise=new Promise((resolve,reject)=>calls.set(id,{resolve,reject,progress}))
    start().postMessage({...payload,type,id})
    promise.id=id
    return promise
  }
  return {
    info:(handle,size)=>call('info',{handle,size}),
    close:handle=>{ localReaders.delete(handle); return worker ? call('close',{handle}) : Promise.resolve({}) },
    peaks:(handle,size,bins,progress)=>call('peaks',{handle,size,bins},progress),
    thumbs:(handle,size,times,w,h)=>call('thumbs',{handle,size,times,w,h}),
    probe:args=>call('probe',args),
    export:(plan,exportId,progress)=>call('export',{plan,exportId},progress),
    selftestStretch:()=>call('selftest-stretch'),
    cancel:id=>worker?.postMessage({type:'cancel',id}),
    stop(){ worker?.terminate(); worker=null; for(const c of calls.values()){ const e=new Error('cancelled'); e.cancelled=true; c.reject(e) } calls.clear() },
    get running(){ return !!worker },
  }
}
