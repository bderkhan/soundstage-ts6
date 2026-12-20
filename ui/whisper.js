// Push-to-whisper: a per-session whisper list of members (bound to this
// session's roster ref, never a bare numeric id) and channels, a dedicated
// hold key, and the incoming-whisper indicator. Whispering needs an unmuted
// microphone; it taps that capture with its own encoder while the key is
// held, and the main process drops channel voice meanwhile. Playback of
// received whispers goes through Voice.receive, so deafen and the chosen or
// paused speakers apply exactly as for channel voice.
import {chimes} from './chimes.js'
import {tip} from './tooltip.js'
const $=id=>document.getElementById(id)
const STORE='soundstage.whisperKey.v1', DEFAULT_KEY='AltRight'
const MAX_CLIENTS=32, MAX_CHANNELS=255
// Keys that keep their meaning: activation, focus, cancel, OS keys.
const RESERVED=new Set(['Escape','Tab','Enter','NumpadEnter','Space','MetaLeft','MetaRight','ContextMenu'])
export function keyName(code){
  const side=/^(.+?)(Left|Right)$/.exec(code)
  if(side && !/^Arrow/.test(code)) return `${side[2]} ${{Control:'Ctrl',Meta:'Super'}[side[1]]??side[1]}`
  return code.replace(/^(Key|Digit)/,'').replace(/^Arrow(.+)/,'$1 Arrow').replace(/^Numpad(.+)/,'Numpad $1')
}
function svg(){
  const ns='http://www.w3.org/2000/svg', node=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  node.setAttribute('viewBox','0 0 24 24'); node.setAttribute('aria-hidden','true'); node.setAttribute('class','icon')
  // Speech bubble with a hush line: talk to a chosen few.
  path.setAttribute('d','M4 5h12v9H9l-4 3v-3H4zM8 9.5h4M19 8q2 2.5 0 5M21.5 6q3.5 4.5 0 9')
  node.append(path); return node
}
export function createWhisper({api,warn,activity,voice,state,pttCode=()=>'ControlRight'}){
  // key -> {kind:'client'|'channel', id, ref?, name}
  const list=new Map()
  let code=DEFAULT_KEY, held=null, turn=0, rebinding=false, heard=new Map(), seqs=new Map(), targets={clients:[],channels:[]}
  try { const saved=localStorage.getItem(STORE); if(saved && /^[A-Za-z0-9]{2,24}$/.test(saved) && !RESERVED.has(saved) && saved!==pttCode()) code=saved } catch { /* default */ }
  // Push to talk saved on the default whisper key by an earlier version: use the other right-hand modifier.
  if(code===pttCode()) code=code==='AltRight'?'ControlRight':'AltRight'
  const button=$('whisper'), panel=$('whisperPanel'), banner=$('whisperBanner'), incoming=$('whisperIncoming')
  // The word WHISPER (wave030-expanded SPEC §1), built once; the count and key are in its tooltip.
  for(const b of [button,$('callWhisper')].filter(Boolean)){ b.classList.add('oa-key'); b.replaceChildren(Object.assign(document.createElement('span'),{textContent:'WHISPER'})); b.removeAttribute('title') }
  const names=()=>[...list.values()].map(t=>t.kind==='channel'?'#'+t.name:t.name)
  function summary(){
    const all=names()
    return all.length<=3 ? all.join(', ') : `${all.slice(0,2).join(', ')} and ${all.length-2} more`
  }
  function sync(){
    targets={
      clients:[...list.values()].filter(t=>t.kind==='client').map(t=>({id:t.id,ref:t.ref})),
      channels:[...list.values()].filter(t=>t.kind==='channel').map(t=>t.id)
    }
    const n=list.size, label=n?`Whisper list · ${n} ${n===1?'target':'targets'} · hold ${keyName(code)}`:`Whisper list · empty · hold ${keyName(code)} to whisper`
    const people=[...list.values()].filter(t=>t.kind==='client').length, rooms=n-people
    const who=[people && `${people} ${people===1?'person':'people'}`,rooms && `${rooms} ${rooms===1?'channel':'channels'}`].filter(Boolean).join(', ') || 'empty'
    for(const b of [button,$('callWhisper')].filter(Boolean)){
      b.setAttribute('aria-label',label); b.dataset.count=n||''
      tip(b,{name:'Whisper',key:keyName(code),what:`Hold the key to talk only to your whisper list (${who}). Click to edit the list.`})
      b.classList.toggle('armed',n>0)
    }
    $('whisperKeyName').textContent=keyName(code)
    if(held) showBanner()
    if(panel.open) renderPanel()
  }
  function showBanner(){
    banner.hidden=false
    const text=document.createElement('span')
    text.append('Whispering to ',Object.assign(document.createElement('bdi'),{textContent:summary()}))
    banner.replaceChildren(svg(),text)
    document.body.classList.add('whispering')
  }
  function hideBanner(){ banner.hidden=true; document.body.classList.remove('whispering') }
  // Live roster validation: a departed, renamed or replaced member and a
  // deleted channel leave the list for good, even if the id comes back.
  function update(s){
    const dropped=[]
    for(const [key,t] of list){
      if(t.kind==='client'){
        const p=s.people.find(p=>p.id===t.id && p.ref===t.ref)
        if(!p || p.id===s.self){ list.delete(key); dropped.push(t.name) }
      }else{
        const c=s.channels.find(c=>c.id===t.id)
        if(!c){ list.delete(key); dropped.push('#'+t.name) } else t.name=c.name
      }
    }
    for(const id of seqs.keys()) if(!s.people.some(p=>p.id===id)) seqs.delete(id)
    if(dropped.length) warn(`${dropped.join(', ')} left your whisper list (no longer available).`,true)
    sync()
    if(held && !list.size) end()
  }
  function checkbox(text,detail,checked,disabled,toggle){
    const label=document.createElement('label'), box=document.createElement('input'), name=document.createElement('bdi')
    box.type='checkbox'; box.checked=checked; box.disabled=disabled && !checked
    box.onchange=()=>toggle(box.checked)
    name.textContent=text; label.append(box,name)
    if(detail) label.append(Object.assign(document.createElement('small'),{textContent:detail}))
    return label
  }
  function renderPanel(){
    const s=state(); if(!s) return
    const focused=document.activeElement?.closest?.('#whisperPanel label')?.dataset.key
    const people=$('whisperPeopleList'), rooms=$('whisperRoomList')
    const clients=[...list.values()].filter(t=>t.kind==='client').length
    people.replaceChildren(); rooms.replaceChildren()
    for(const p of s.people){
      if(p.id===s.self) continue
      const key='client:'+p.id+':'+p.ref, where=s.channels.find(c=>c.id===p.channel)?.name
      const row=checkbox(p.name,where?'in '+where:'',list.has(key),clients>=MAX_CLIENTS,on=>{
        if(on) list.set(key,{kind:'client',id:p.id,ref:p.ref,name:p.name}); else list.delete(key)
        sync()
      })
      row.dataset.key=key; people.append(row)
    }
    if(!people.childElementCount) people.append(Object.assign(document.createElement('p'),{textContent:'Nobody else is online.'}))
    const channels=[...list.values()].filter(t=>t.kind==='channel').length
    for(const c of s.channels){
      const key='channel:'+c.id
      const row=checkbox(c.name,c.id===s.channel?'your channel':'',list.has(key),channels>=MAX_CHANNELS,on=>{
        if(on) list.set(key,{kind:'channel',id:c.id,name:c.name}); else list.delete(key)
        sync()
      })
      row.style.setProperty('--depth',Math.min(c.depth,6)); row.dataset.key=key; rooms.append(row)
    }
    if(focused) panel.querySelector(`label[data-key="${CSS.escape(focused)}"] input`)?.focus()
    $('whisperClear').disabled=!list.size
    $('whisperLimit').hidden=clients<MAX_CLIENTS
  }
  let opener=button
  function open(){
    if(!state()) return
    opener=document.activeElement?.id==='callWhisper'?$('callWhisper'):button
    rebinding=false; keyState('')
    renderPanel(); panel.showModal()
    ;(panel.querySelector('#whisperPeopleList input:not(:disabled)') || $('whisperRebind')).focus()
  }
  function keyState(text){ $('whisperKeyState').textContent=text; $('whisperRebind').setAttribute('aria-pressed',String(rebinding)); $('whisperRebind').textContent=rebinding?'Press a key… (Esc cancels)':'Change key' }
  button.onclick=open
  $('whisperDone').onclick=()=>panel.close()
  $('whisperClose').onclick=()=>panel.close()
  $('whisperClear').onclick=()=>{ list.clear(); sync(); $('whisperRebind').focus() }
  $('whisperRebind').onclick=()=>{ rebinding=!rebinding; keyState(rebinding?'Press the key to hold for whispering.':'') }
  panel.addEventListener('cancel',e=>{ if(rebinding) e.preventDefault() })
  panel.addEventListener('close',()=>{ rebinding=false; keyState(''); if(state()) (opener.checkVisibility()?opener:button).focus() })
  function rebind(e){
    e.preventDefault(); e.stopPropagation()
    if(e.repeat) return
    if(e.code==='Escape'){ rebinding=false; return keyState(`Kept ${keyName(code)}.`) }
    if(e.code===pttCode()) return keyState(`${keyName(e.code)} is push-to-talk. Choose another key.`)
    if(RESERVED.has(e.code) || !/^[A-Za-z0-9]{2,24}$/.test(e.code)) return keyState(`${keyName(e.code)||'That key'} can't be used. Choose another key.`)
    code=e.code; rebinding=false
    try { localStorage.setItem(STORE,code) } catch { /* this run only */ }
    keyState(`Whisper key set to ${keyName(code)}.`); sync()
  }
  const editable=t=>t?.isContentEditable || t?.tagName==='TEXTAREA' || t?.tagName==='SELECT' || t?.tagName==='INPUT' && !['checkbox','radio','range','button','submit'].includes(t.type)
  // Hold sources: 'app' (the whisper key in this window) and 'global' (a
  // global hold key, ui/hotkeys.js). The whisper runs while either is held;
  // blur, hiding the window or a lost key-up release only the in-app source.
  const sources=new Set()
  function hold(source,down){
    if(source!=='app' && source!=='global') return
    if(down){ sources.add(source); if(!held) void begin(); return }
    if(!sources.delete(source)) return
    if(!sources.size) end()
  }
  // A key-up can be lost to a system grab without a blur. For a modifier
  // key, any later input showing that modifier released ends the in-app hold.
  function released(e){
    const mod=sources.has('app') && /^(Alt|Control|Shift)(Left|Right)$/.exec(code)?.[1]
    if(mod && !e.getModifierState(mod) && !(mod==='Alt' && e.getModifierState('AltGraph'))) hold('app',false)
  }
  for(const type of ['pointerdown','pointermove']) window.addEventListener(type,released,true)
  window.addEventListener('keydown',e=>{
    if(rebinding && panel.open) return rebind(e)
    if(e.code!==code) return released(e)
    if(!state() || editable(e.target)) return
    // Also keeps Alt from toggling the hidden menu bar.
    e.preventDefault()
    if(!e.repeat) hold('app',true)
  },true)
  window.addEventListener('keyup',e=>{
    if(e.code!==code) return
    if(held || !editable(e.target)) e.preventDefault()
    hold('app',false)
  },true)
  window.addEventListener('blur',()=>hold('app',false))
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) hold('app',false) })
  async function begin(){
    if(held) return
    const v=voice(), mine=held={turn:++turn}
    if(!list.size){ held=null; return warn('Your whisper list is empty. Choose members or channels in the whisper list first.') }
    if(!v || v.muted || v.deaf || !v.live || !v.ready){ held=null; return warn('Unmute your microphone to whisper.') }
    showBanner()
    let result
    try { result=await api.whisper('start',targets) } catch { result={error:'Whisper failed.'} }
    if(held!==mine){ if(result?.value) void api.whisper('stop',targets).catch(()=>{}); return }
    if(result.error){ held=null; hideBanner(); return warn(result.error) }
    // Tap the processed microphone (after the noise filter), as channel voice.
    const capture=v.capture, tap=v.tap
    if(v!==voice() || v.muted || v.deaf || !v.stream || !tap) return end()
    let time=0
    const ctx=tap.context, src=ctx.createGain(), node=new AudioWorkletNode(ctx,'frames')
    tap.connect(src)
    const encoder=new AudioEncoder({output:chunk=>{
      if(held!==mine || mine.encoder!==encoder) return
      const data=new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      api.whisper('frame',targets,data)
      activity('self')
    },error:()=>{ if(held===mine){ end(); warn('Whisper stopped: the encoder failed.') } }})
    encoder.configure({codec:'opus',sampleRate:48000,numberOfChannels:1,bitrate:32000,opus:{frameDuration:20000}})
    Object.assign(mine,{tap,src,node,encoder})
    // Mic click: the whisper is keyed now; end() plays the release.
    mine.keyed=true; chimes.cue('whisperOn')
    // Held like push-to-talk: every frame goes out until release.
    node.port.onmessage=({data})=>{
      if(held!==mine) return
      if(v!==voice() || v.muted || v.deaf || v.capture!==capture) return end()
      if(encoder.encodeQueueSize>4) return
      const frame=new AudioData({format:'f32',sampleRate:48000,numberOfFrames:data.length,numberOfChannels:1,timestamp:time,data})
      time+=20000
      encoder.encode(frame); frame.close()
    }
    src.connect(node).connect(ctx.destination)
  }
  // Release: stop encoding at once (queued frames are discarded), then tell
  // the server the whisper ended. Safe to call any time.
  function end(silent=false){
    // Ended for any reason: every source has to press again.
    sources.clear()
    const h=held
    if(!h) return
    held=null
    hideBanner()
    try { h.tap?.disconnect(h.src) } catch { /* already gone */ }
    try { h.src?.disconnect(); h.node?.disconnect(); h.node?.port.close() } catch { /* closed context */ }
    if(h.encoder?.state==='configured') h.encoder.close()
    if(h.keyed && !silent) chimes.cue('whisperOff')
    if(!silent && h.encoder) void api.whisper('stop',targets).catch(()=>{})
  }
  // Incoming voice. Whispers and channel voice from one speaker carry two
  // separate sequence counters: keep a single ordered sequence per speaker
  // for the decoder. Marks the sender while their whisper is heard.
  function receive(value){
    const id=value.clientID, w=!!value.whisper
    let s=seqs.get(id)
    if(!s){ s={kind:w,last:value.seq,off:[0,0]}; seqs.set(id,s) }
    else if(s.kind!==w){ s.off[+w]=(s.last+1-value.seq)&65535; s.kind=w }
    const seq=(value.seq+s.off[+w])&65535
    if(((seq-s.last)<<16>>16)>0) s.last=seq
    if(w && value.data.length) cue(id)
    return {...value,seq}
  }
  function cue(id){
    const v=voice(), s=state()
    if(!v || v.deaf || !s) return
    const who=s.people.find(p=>p.id===id)?.name ?? 'Someone'
    incoming.hidden=false
    const text=document.createElement('span')
    text.append(Object.assign(document.createElement('bdi'),{textContent:who}),v.routed?' is whispering to you':' is whispering to you · speakers paused')
    incoming.replaceChildren(svg(),text)
    for(const n of [$('member'+id),$('participant'+id),$('tile'+id)]) n?.classList.add('whisperFrom')
    clearTimeout(heard.get(id))
    heard.set(id,setTimeout(()=>{
      heard.delete(id)
      for(const n of [$('member'+id),$('participant'+id),$('tile'+id)]) n?.classList.remove('whisperFrom')
      if(!heard.size) incoming.hidden=true
    },450))
  }
  // Deafen: drop the cue at once, the session stops delivering whispers.
  function deafened(){ for(const t of heard.values()) clearTimeout(t); heard.clear(); incoming.hidden=true; document.querySelectorAll('.whisperFrom').forEach(n=>n.classList.remove('whisperFrom')) }
  function reset(){
    end(true); list.clear(); seqs.clear(); deafened(); rebinding=false
    if(panel.open) panel.close()
    sync()
  }
  // One member (bound by id and roster ref) on or off the list, as the
  // panel's checkbox does. Returns whether they are on it afterwards.
  const memberKey=p=>'client:'+p.id+':'+p.ref
  const has=p=>list.has(memberKey(p))
  function toggle(p){
    const s=state(), live=s?.people.find(x=>x.id===p.id && x.ref===p.ref)
    if(!live || live.id===s.self) return false
    if(has(p)) list.delete(memberKey(p))
    else {
      if([...list.values()].filter(t=>t.kind==='client').length>=MAX_CLIENTS){ warn(`The whisper list holds up to ${MAX_CLIENTS} people.`); return false }
      list.set(memberKey(p),{kind:'client',id:live.id,ref:live.ref,name:live.name})
    }
    sync()
    if(held && !list.size) end()
    return has(p)
  }
  sync()
  return {update,receive,reset,deafened,end,hold,has,toggle,get key(){return code},get targets(){return targets},get holds(){return [...sources]}}
}
