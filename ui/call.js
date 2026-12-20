import {createStreamEngine} from './streams.js'
import {createTheater} from './theater.js'
import {chooseSource} from './share.js'
import {openYourStreams,closeYourStreams,addable,CAP} from './your-streams.js'
import {openStreamSound,showSoundNote} from './sound-mix.js'
import {tally} from './tally.js'
import {createDetached} from './detached.js'
import {createBrowserPopout} from './browser-popout.js'
import './popout-toast.js'
import {glyph} from './icons.js'
import {tip} from './tooltip.js'
import {output} from './output.js'

const $=id=>document.getElementById(id)
const bridge={
  subscribe: window.stage.subscribe,
  async invoke(message){
    const {value,error}=await window.stage.stream(message)
    if(error) throw Error(error)
    return value
  }
}
function text(tag,value){
  const node=document.createElement(tag)
  node.textContent=value
  return node
}

// One decision for this viewer and this publication only. Never stack a
// second approval button over a decision in progress, or remember consent.
function approveViewer({nickname,uid,signal}){
  if(signal.aborted || document.querySelector('dialog[open]')) return false
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog')
    dialog.className='viewerRequest'
    const deny=text('button','Decline'), allow=text('button','Allow once')
    deny.autofocus=true
    allow.className='primary'
    dialog.append(text('h2','Allow a viewer?'),text('bdi',nickname),text('code',uid),
      text('p','Share your live stream directly with this channel member? A peer connection can reveal your IP address. No response declines the request.'),deny,allow)
    document.body.append(dialog)
    const decline=()=>finish(false)
    const timer=setTimeout(decline,30000)
    function finish(answer){
      clearTimeout(timer)
      signal.removeEventListener('abort',decline)
      dialog.onclose=null
      dialog.close();dialog.remove()
      resolve(answer && !signal.aborted)
    }
    deny.onclick=dialog.onclose=decline
    allow.onclick=event=>finish(event.isTrusted && dialog.open)
    signal.addEventListener('abort',decline,{once:true})
    dialog.showModal()
  })
}

// A call survives chat/DM switches and membership refreshes, not a move
// to a different channel. The stream engine alone owns tracks and peers.
export function createCall(warn,refreshRoster){
  const life=new AbortController(), {signal}=life
  const watching=new Set(), pending=new Map()
  // Native pop-outs: theirs is the same per-feed Retry and peer reading.
  const detached=createDetached({retry:id=>void retry(id),probe:id=>engine?.probe(id)})
  // Feeds that lost their connection stay on the wall and say so: lost or
  // retrying until you act, ended for a few seconds. Never watched again by
  // themselves. id -> {phase, timer}
  const held=new Map()
  const browser=createBrowserPopout(detached,warn)
  // Your own publications (Wave 031: beta15 lets one person publish several
  // streams, each watched and stopped on its own; measured on beta15). At most a
  // camera and one screen/window, or two screens/windows (ui/your-streams.js
  // CAP). id -> {source, name, preview, viewers:Set}
  const mine=new Map()
  let engine, picking=false, rosterSignature
  const ownSource=new Map() // publication id -> source kind, known at publish
  // Your streams › Stream sound…: the live sound popover (ui/sound-mix.js)
  // for your screen or window stream (a camera carries no app sound), over
  // the Share button. published: id -> the MediaStream that was published.
  const published=new Map()
  let streamSound=(anchor=$('share'))=>{
    const entry=[...mine.entries()].find(([,m])=>m.source!=='camera') ?? [...mine.entries()][0]
    if(!entry) return
    const [id,m]=entry, media=published.get(id) ?? m.preview
    const what=m.source==='camera' ? 'Camera' : m.source==='window' ? 'Window' : 'Screen'
    openStreamSound(anchor,{media,label:[what,m.name && m.name!==m.source ? m.name : ''].filter(Boolean).join(' · '),watching:m.viewers.size})
  }
  const actions=new Map()
  // Stream audio follows the same confirmed speakers as voice.
  const theater=createTheater($('theater'),{
    output,
    // Layout menu and Pop out live in the call header row (contract §6.2).
    controls:$('layoutTools'),
    onPopout:browser.open,
    onRetry:id=>void retry(id),
    probe:id=>engine?.probe(id),
    onGather:gather,
    // The main process marks this page where windows cannot be placed (Wayland).
    popouts:()=>({native:detached.count,browser:browser.count,movable:!document.documentElement.hasAttribute('data-popout-nopin')}),
    onTeardown(id,reason){
      if(reason==='closed' || reason==='ended') stop(id)
    }
  })
  const report=error=>{if(!signal.aborted) warn(error.message)}
  function sync(){
    const selection=theater.selection()
    detached.sync(selection)
    browser.sync(selection)
  }
  async function gather(){
    const result=await window.stage.popouts('gather').catch(()=>null)
    if(!result || result.error) report(Error(result?.error || 'Could not gather the windows. Try again.'))
  }
  const listed=id=>!!engine?.list().some(entry=>entry.id===id)
  function unhold(id){
    clearTimeout(held.get(id)?.timer)
    return held.delete(id)
  }
  // Take a feed off the wall for good.
  function drop(id){
    unhold(id)
    theater.removeStream(id)
  }
  function hold(id,phase,detail){
    unhold(id)
    if(phase==='lost' && !listed(id)){ phase='ended';detail='' }
    const entry={phase}
    held.set(id,entry)
    theater.hold(id,{phase,detail})
    if(phase!=='ended') return
    // Gone after a moment; a little later while you point at it or use it.
    let more=4
    entry.timer=setTimeout(function away(){
      if(more-->0 && theater.busy(id)) return void (entry.timer=setTimeout(away,3000))
      drop(id);render();sync()
    },10000)
  }
  function stop(id){
    if(signal.aborted || !engine) return
    const request=pending.get(id)
    if(request) request.cancelled=true
    // A held feed may have no connection left to report its removal.
    if(held.has(id)){ pending.delete(id);drop(id);render();sync() }
    const action=mine.has(id) || ownSource.has(id) ? engine.stop(id) : engine.leave(id)
    action.catch(report)
  }
  async function watch(id){
    if(held.has(id)) return retry(id)
    if($('notice').textContent==='Viewer request declined') $('notice').hidden=true
    const token={}
    pending.set(id,token); render()
    try { await engine.watch(id) }
    catch(error){
      if(pending.get(id)===token){pending.delete(id);render()}
      if(!token.cancelled) report(error)
    }
  }
  // This feed only, on your click: leave it, then one new request that the
  // streamer decides on. Its tile keeps its place, volume and mute; the other
  // feeds keep playing. A refusal is said on the tile, with Retry again.
  async function retry(id){
    if(signal.aborted || !engine || mine.has(id) || pending.has(id)) return
    const token={}
    pending.set(id,token);watching.delete(id)
    hold(id,'retrying');render();sync()
    try { await engine.retry(id,()=>!!token.cancelled || signal.aborted) }
    catch(error){
      if(signal.aborted || token.cancelled) return
      if(pending.get(id)===token) pending.delete(id)
      hold(id,'lost',error.message==='Viewer request declined' ? 'The streamer declined.' : error.message)
      render();sync()
    }
  }
  function render(){
    if(signal.aborted) return
    const live=engine?.list() ?? [], sharing=mine.size>0
    const list=$('catalog'), share=$('share')
    const watchers=[...mine.values()].reduce((n,m)=>n+m.viewers.size,0)
    list.replaceChildren()
    actions.clear()
    for(const entry of live){
      if(entry.mine) continue
      const {id,nickname,name}=entry, request=pending.get(id), open=watching.has(id)
      const action=open?'Leave':request?'Cancel':watching.size?'+ Watch too':'Watch'
      const button=text('button','')
      button.append(text('bdi',nickname),text('span',name),text('strong',action))
      // A feed on the wall says its state and has its own Retry there.
      button.className=open || held.has(id)?'watching':request?'pending':'watch'
      button.title=`${action} ${nickname} · ${name}${entry.audio?' with audio':''} · Direct peer connection may reveal your IP address`
      button.onclick=()=>{
        if(request) request.cancelled=true
        if(request || open) stop(id)
        else void watch(id)
      }
      list.append(button)
      actions.set(id,{entry,action,button})
    }
    list.hidden=!list.childElementCount
    $('liveCount').hidden=!live.length
    $('liveCount').textContent=`${live.length} LIVE`
    $('liveCount').title='Show live streams in your voice channel'
    $('stage').hidden=sharing || !!watching.size || !!held.size
    $('theater').hidden=!$('stage').hidden
    // One Stop per publication (the first is #stopShare, a second is made
    // next to it): each names what it stops and who watches it.
    const own=[...mine.entries()], stops=[$('stopShare'),...document.querySelectorAll('.stopShareMore')]
    while(stops.length<own.length){ const b=document.createElement('button'); b.className='stopShareMore'; stops.at(-1).after(b); stops.push(b) }
    stops.forEach((b,k)=>{
      const entry=own[k]
      b.hidden=!entry
      if(!entry){ if(k) b.remove(); b.onclick=null; return }
      const [id,m]=entry, what=m.source==='camera' ? 'camera' : m.source==='window' ? 'window' : 'screen'
      b.textContent=own.length>1 ? `Stop ${what} · ${m.viewers.size} watching` : `Stop sharing · ${m.viewers.size} watching`
      b.onclick=()=>stop(id)
    })
    // While live, Share opens Your streams (each stream, its Stop, adding a
    // second one); with nothing live it opens the picker as before.
    share.disabled=!engine?.supported || picking
    share.classList.toggle('live',sharing)
    share.setAttribute('aria-haspopup',sharing ? 'menu' : 'dialog')
    const what=[...mine.values()].map(m=>m.source==='camera' ? 'camera' : m.source==='window' ? 'window' : 'screen')
    tip(share,sharing ? {name:'Your streams',what:`${what.join(' and ').replace(/^./,c=>c.toUpperCase())} ${what.length>1?'are':'is'} live · ${watchers} watching. Add another, or stop one.`}
      : engine?.supported ? {name:'Share your screen',what:`Pick a screen, window or camera. ${document.getElementById('title')?.textContent?.trim() || 'Your channel'} can watch.`}
      : {name:'Share your screen',what:'Streaming isn’t available here.'})
    glyph(share,'share',sharing?'Your streams':picking?'Choosing source…':engine?.supported?'Share screen, window or camera':'Streaming unavailable')
    // Header rack: red while you broadcast (D2); Live / Live 2.
    tally.set('share',sharing ? {tone:'rec',text:mine.size>1 ? `Live ${mine.size}` : 'Live',short:'Live',icon:'share',
      label:`Your streams: ${mine.size} live, ${watchers} watching`,title:'Your streams',action:e=>menu(e.currentTarget)} : null)
    const signature=JSON.stringify([...actions.values()].map(({entry,action})=>[entry.id,entry.clientId,action,entry.name]))
    if(engine && signature!==rosterSignature){rosterSignature=signature;refreshRoster()}
  }
  function onEvent(event){
    if(signal.aborted) return
    const {type,id,local,media,clientId,reason}=event
    if(type==='warning' || type==='error') return warn(event.message,type==='warning')
    if(type==='feed'){
      const entry=engine.list().find(item=>item.id===id)
      pending.delete(id);unhold(id)
      if(local) mine.set(id,{source:ownSource.get(id) ?? entry?.source,name:entry?.name,preview:media,viewers:mine.get(id)?.viewers ?? new Set()})
      else watching.add(id)
      // A local preview must never play captured audio back to the device.
      const stream=local?new MediaStream(media.getVideoTracks()):media
      const name=`${local?'You':entry?.nickname || 'Live'} · ${entry?.name || entry?.source || 'Stream'}`
      theater.addStream({id,name,stream,local,muted:local || watching.size>1})
    }else if(type==='removed'){
      mine.delete(id); ownSource.delete(id); published.delete(id)
      const open=watching.delete(id) || held.has(id)
      if(reason==='retry') return
      pending.delete(id)
      if(open && ['ended','closed','failed'].includes(reason)) hold(id,reason==='ended'?'ended':'lost',event.message)
      else drop(id)
    }else if(type==='catalog'){
      // The stream behind a disconnected feed ended meanwhile.
      const over=[...held.keys()].filter(key=>held.get(key).phase==='lost' && !listed(key))
      for(const key of over) hold(key,'ended')
      if(over.length) sync()
    }else if(type==='peer' && mine.has(id)){
      if(event.state==='connected') mine.get(id).viewers.add(clientId)
      else mine.get(id).viewers.delete(clientId)
    }
    render()
    if(type==='feed' || type==='removed') sync()
  }
  function menu(anchor=$('share')){
    if(!mine.size) return
    openYourStreams({anchor,
      streams:[...mine.entries()].map(([id,m])=>{
        const s=m.preview?.getVideoTracks()[0]?.getSettings?.() ?? {}
        return {id,source:m.source,name:m.name && m.name!==m.source ? m.name : '',preview:m.preview,watching:m.viewers.size,
          quality:s.height ? `${s.height}p${s.frameRate ? Math.round(s.frameRate) : ''}` : ''}
      }),
      onStop:id=>stop(id),
      onStopAll:()=>{ for(const id of [...mine.keys()]) stop(id) },
      onAdd:kinds=>share(kinds),
      onSound:streamSound ? ()=>streamSound() : undefined})
  }
  async function share(only){
    if(picking || !engine?.supported) return
    // Live already: the button opens Your streams; adding comes from there
    // with the kinds that may go next to what is live (cap CAP).
    if(!Array.isArray(only) && mine.size) return menu()
    const allowed=addable([...mine.values()].map(m=>m.source))
    if(Array.isArray(allowed) && !allowed.length) return warn(`You’re already streaming ${CAP} things. Stop one to add another.`)
    if(Array.isArray(only) && allowed) only=only.filter(k=>allowed.includes(k))
    else only=allowed
    picking=true;render()
    let selection
    try {
      selection=await chooseSource(signal,warn,{only,onSoundNote:showSoundNote})
      if(!selection) return
      if(signal.aborted){selection.media.getTracks().forEach(t=>t.stop());return}
      // encoding: the chosen quality preset's sender hints (ui/stream-presets.js).
      const {media,name,source,encoding}=selection
      // A second capture of the same kind is refused before publishing.
      if(only && !only.includes(source)){ media.getTracks().forEach(t=>t.stop()); return }
      const id=await engine.publish(media,{name,source,encoding})
      published.set(id,media)
      ownSource.set(id,source)
      if(mine.has(id)) mine.get(id).source=source
    }catch(error){
      selection?.media.getTracks().forEach(t=>t.stop())
      if(error.name!=='AbortError') report(error)
    }finally{picking=false;render()}
  }
  $('share').onclick=()=>share()
  render()
  createStreamEngine(bridge,{onEvent,approveViewer}).then(value=>{
    if(signal.aborted) return value.dispose()
    engine=value;render()
  }).catch(report)
  function shortcuts(person,clientId){
    for(const {entry,action,button} of actions.values()){
      if(entry.clientId!==clientId) continue
      const link=text('button','')
      link.className='watchLink';link.title=button.title
      link.append(text('span',entry.name),text('strong',action))
      link.onclick=()=>{$('connection').click();button.click()}
      person.after(link)
    }
  }
  // A member's live streams in this channel for the user menu. run() is the
  // same Watch / Leave / Cancel as the catalog and the tree shortcut, so the
  // publisher's consent prompt applies unchanged.
  function streamsOf(clientId){
    return [...actions.values()].filter(({entry})=>entry.clientId===clientId)
      .map(({entry,action,button})=>({name:entry.name,action,run:()=>{$('connection').click();button.click()}}))
  }
  function unpin(){
    if(theater.selection().spotlightId===null) return false
    theater.setSpotlight(null);return true
  }
  return {shortcuts,streamsOf,unpin,setStreamSound:fn=>{ streamSound=typeof fn==="function" ? fn : null },setDeaf:theater.setDeaf,duck:theater.duck,spotlightTrack:theater.spotlightTrack,onSpotlightChange:theater.onSpotlightChange,destroy(){
    life.abort()
    for(const id of [...held.keys()]) unhold(id)
    browser.reset()
    engine?.dispose().catch(()=>{})
    detached.reset();theater.destroy()
    $('share').onclick=$('stopShare').onclick=null
    $('catalog').replaceChildren()
    $('stopShare').hidden=$('liveCount').hidden=true
    for(const b of document.querySelectorAll('.stopShareMore')) b.remove()
    closeYourStreams(); tally.set('share',null)
  }}
}
