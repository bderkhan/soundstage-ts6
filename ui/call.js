import {createStreamEngine} from './streams.js'
import {createTheater} from './theater.js'
import {chooseSource} from './share.js'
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
  const watching=new Set(), pending=new Map(), viewers=new Set()
  // Native pop-outs: theirs is the same per-feed Retry and peer reading.
  const detached=createDetached({retry:id=>void retry(id),probe:id=>engine?.probe(id)})
  // Feeds that lost their connection stay on the wall and say so: lost or
  // retrying until you act, ended for a few seconds. Never watched again by
  // themselves. id -> {phase, timer}
  const held=new Map()
  const browser=createBrowserPopout(detached,warn)
  let engine, localId, picking=false, rosterSignature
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
    const action=id===localId ? engine.stop(id) : engine.leave(id)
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
    if(signal.aborted || !engine || id===localId || pending.has(id)) return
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
    const live=engine?.list() ?? [], sharing=localId!=null
    const list=$('catalog'), share=$('share')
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
    $('stopShare').hidden=!sharing
    $('stopShare').textContent=`Stop sharing · ${viewers.size} watching`
    share.disabled=!engine?.supported || picking
    share.classList.toggle('live',sharing)
    tip(share,sharing ? {name:'Stop sharing',what:`${viewers.size} watching. Stops your stream for everyone.`}
      : engine?.supported ? {name:'Share your screen',what:`Pick a screen, window or camera. ${document.getElementById('title')?.textContent?.trim() || 'Your channel'} can watch.`}
      : {name:'Share your screen',what:'Streaming isn’t available here.'})
    glyph(share,'share',sharing?'Stop sharing':picking?'Choosing source…':engine?.supported?'Share screen, window or camera':'Streaming unavailable')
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
      if(local) localId=id
      else watching.add(id)
      // A local preview must never play captured audio back to the device.
      const stream=local?new MediaStream(media.getVideoTracks()):media
      const name=`${local?'You':entry?.nickname || 'Live'} · ${entry?.name || entry?.source || 'Stream'}`
      theater.addStream({id,name,stream,local,muted:local || watching.size>1})
    }else if(type==='removed'){
      if(localId===id){localId=undefined;viewers.clear()}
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
    }else if(type==='peer' && id===localId){
      if(event.state==='connected') viewers.add(clientId)
      else viewers.delete(clientId)
    }
    render()
    if(type==='feed' || type==='removed') sync()
  }
  async function share(){
    if(localId!=null) return stop(localId)
    if(picking || !engine?.supported) return
    picking=true;render()
    let selection
    try {
      selection=await chooseSource(signal,warn)
      if(!selection) return
      if(signal.aborted){selection.media.getTracks().forEach(t=>t.stop());return}
      // encoding: the chosen quality preset's sender hints (ui/stream-presets.js).
      const {media,name,source,encoding}=selection
      await engine.publish(media,{name,source,encoding})
    }catch(error){
      selection?.media.getTracks().forEach(t=>t.stop())
      if(error.name!=='AbortError') report(error)
    }finally{picking=false;render()}
  }
  $('share').onclick=share
  $('stopShare').onclick=()=>stop(localId)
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
  return {shortcuts,streamsOf,unpin,setDeaf:theater.setDeaf,duck:theater.duck,spotlightTrack:theater.spotlightTrack,onSpotlightChange:theater.onSpotlightChange,destroy(){
    life.abort()
    for(const id of [...held.keys()]) unhold(id)
    browser.reset()
    engine?.dispose().catch(()=>{})
    detached.reset();theater.destroy()
    $('share').onclick=$('stopShare').onclick=null
    $('catalog').replaceChildren()
    $('stopShare').hidden=$('liveCount').hidden=true
  }}
}
