// Push-to-whisper: the whisper list (members bound to this session's roster
// ref, never a bare numeric id, and channels), named whisper sets with a hold
// key each (ui/whisper-sets.js), and the incoming-whisper indicator.
// Whispering needs an unmuted microphone; it taps that capture with its own
// encoder while the key is held. Playback of received whispers goes through
// Voice.receive, so deafen and the chosen or paused speakers apply exactly
// as for channel voice.
//
// What a whisper key promises: your room never hears you while one is down.
// Main drops channel voice from the press ('start') to the release ('stop'),
// also when nobody can be whispered to; then nothing at all is sent and the
// voice strip says why. One whisper at a time: a second key is ignored. When
// a hold ends without you letting go (focus, lock, the key helper), the room
// stays closed until you pause, so the rest of the sentence doesn't go there.
import {chimes} from './chimes.js'
import {tip} from './tooltip.js'
import {hotkeys} from './hotkeys.js'
import {createWhisperSets,hears,listNames,missing,once,physical,resolveSet,setAction,slotOf,summary as setSummary} from './whisper-sets.js'
const $=id=>document.getElementById(id)
const STORE='soundstage.whisperKey.v1', DEFAULT_KEY='AltRight'
const MAX_CLIENTS=32, MAX_CHANNELS=255
// A pause this long in your speech reopens the room after a cut-off hold.
const PAUSE_MS=400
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
const NOBODY=Object.freeze({clients:[],channels:[]})
// server: what names this server (its endpoint). changed: the destination shown
// in the voice strip changed.
export function createWhisper({api,warn,activity,voice,state,pttCode=()=>'ControlRight',server=()=>null,changed=()=>{}}){
  // key -> {kind:'client'|'channel', id, ref?, name}
  const list=new Map()
  let code=DEFAULT_KEY, turn=0, rebinding=false, heard=new Map(), seqs=new Map()
  try { const saved=localStorage.getItem(STORE); if(saved && /^[A-Za-z0-9]{2,24}$/.test(saved) && !RESERVED.has(saved) && saved!==pttCode()) code=saved } catch { /* default */ }
  // Push to talk saved on the default whisper key by an earlier version: use the other right-hand modifier.
  if(code===pttCode()) code=code==='AltRight'?'ControlRight':'AltRight'
  const button=$('whisper'), panel=$('whisperPanel'), banner=$('whisperBanner'), incoming=$('whisperIncoming')
  // The word WHISPER (wave030-expanded SPEC §1), built once; the count, key and sets are in its tooltip.
  for(const b of [button,$('callWhisper')].filter(Boolean)){ b.classList.add('oa-key'); b.replaceChildren(Object.assign(document.createElement('span'),{textContent:'WHISPER'})); b.removeAttribute('title') }

  // ---------- destinations: 'list' or a set's 'ws1'..'ws8' ----------
  const sets=createWhisperSets(), watchers=new Set()
  const setOf=key=>sets.bySlot(slotOf(key))
  function summary(){
    const all=[...list.values()].map(t=>t.kind==='channel'?'#'+t.name:t.name)
    return all.length<=3 ? all.join(', ') : `${all.slice(0,2).join(', ')} and ${all.length-2} more`
  }
  // A set key that clashes with another hold key in this window is off, in
  // words ('' = fine). Recorders refuse a clash; this catches one made while
  // another server's sets were loaded.
  function keyProblem(set){
    const b=set.bind
    if(!b) return ''
    if(b.type==='key' && b.code===pttCode()) return `${hotkeys.label(b)} is push-to-talk now. Choose another key.`
    if(b.type==='key' && b.code===code) return `${hotkeys.label(b)} is your whisper list key now. Choose another key.`
    const first=sets.list.find(s=>s.bind && physical(s.bind)===physical(b))
    return first!==set ? `${hotkeys.label(b)} is already ${first.name}. Choose another key.` : ''
  }
  // Direct counts exclude deafened people; radio counts everyone matching
  // in voice, including deafened people. Neither is a delivery receipt.
  function destination(key){
    const s=state()
    if(key==='list'){
      const clients=[...list.values()].filter(t=>t.kind==='client'), rooms=new Set([...list.values()].filter(t=>t.kind==='channel').map(t=>t.id))
      const ears=new Set(s.people.filter(p=>p.id!==s.self && hears(p) && (rooms.has(p.channel) || clients.some(t=>t.id===p.id && t.ref===p.ref))).map(p=>p.uid || p.id))
      return {name:'Whisper list',to:summary(),targets:{clients:once(s.people.filter(p=>clients.some(t=>t.id===p.id && t.ref===p.ref)),[...rooms]),channels:[...rooms]},count:ears.size,
        why:list.size?'Nobody on your whisper list can hear you right now':'Your whisper list is empty. Choose members or channels in the whisper list first'}
    }
    const set=setOf(key)
    if(!set) return {name:'Whisper set',to:'',targets:NOBODY,count:0,why:'No whisper set uses this key on this server'}
    const r=resolveSet(set,s), gone=missing(r)
    if(r.radio) return {...r,name:set.name,to:r.route,key:set.bind?hotkeys.label(set.bind):''}
    return {name:set.name,to:set.name,targets:r.targets,count:r.count,
      why:set.members.length+set.rooms.length ? `Nobody in ${set.name} can hear you${gone?': '+gone:' right now'}` : `${set.name} has nobody in it yet`}
  }
  // Before you press: someone who was here left a set that has a key, or one
  // of its rooms changed. The voice strip says so until you look (or they
  // are back); people who were never here this time are only listed.
  const seen=new Set(), reviewed=new Set()
  let issues=new Set(), flag=null
  function review(found){
    issues=new Set(); flag=null
    for(const [set,r] of found){
      if(!set.bind) continue
      const out=[], add=(key,words)=>{ issues.add(key); if(!reviewed.has(key)) out.push(words) }
      for(const p of r.people){
        const key=set.id+' '+p.uid
        if(p.status!=='offline') seen.add(key); else if(seen.has(key)) add(key,`${p.name} left`)
      }
      for(const x of r.rooms) if(!x.room) add(`${set.id} ${x.id} ${x.status}`,x.status==='missing'?`#${x.name} is gone`:`#${x.name} changed`)
      if(out.length && !flag) flag={id:set.id,name:set.name,out}
    }
    for(const key of reviewed) if(!issues.has(key)) reviewed.delete(key)
  }
  function sync(){
    const n=list.size, label=n?`Whisper list · ${n} ${n===1?'target':'targets'} · hold ${keyName(code)}`:`Whisper list · empty · hold ${keyName(code)} to whisper`
    const s=state(), found=s?sets.list.map(set=>[set,resolveSet(set,s)]):[]
    const lines=found.map(([set,r])=>`${set.name}${set.bind?` (${hotkeys.label(set.bind)})`:''}: ${setSummary(r)}`)
    const attention=found.some(([set,r])=>r.review || keyProblem(set))
    review(found)
    const people=[...list.values()].filter(t=>t.kind==='client').length, rooms=n-people
    const who=[people && `${people} ${people===1?'person':'people'}`,rooms && `${rooms} ${rooms===1?'channel':'channels'}`].filter(Boolean).join(', ') || 'empty'
    // SPEC 1.6: the list alone, or the sets (one line each) when this server has any.
    const words=found.length ? {name:'Whisper sets',what:[...lines,`Whisper list (${keyName(code)}): ${who}.`,'Click to edit.'].join('\n')}
      : {name:'Whisper',key:keyName(code),what:`Hold the key to talk only to your whisper list (${who}). Click to edit the list.`}
    normalTip=words
    for(const b of [button,$('callWhisper')].filter(Boolean)){
      b.setAttribute('aria-label',[label,...lines].join('. ')); b.dataset.count=n||''
      tip(b,words)
      b.classList.toggle('armed',n>0)
      b.classList.toggle('review',attention || !!flag)
      b.classList.toggle('is-attn',attention || !!flag)
    }
    $('whisperKeyName').textContent=keyName(code)
    show()
    if(panel.open) renderPanel()
    for(const fn of watchers) fn()
  }

  // ---------- holds ----------
  // key -> the sources holding it: 'app' (this window), 'global' (the key
  // engine, ui/hotkeys.js) and 'deck' (a Sound Deck square, ui/deck/actions.js,
  // which lets go of it in every way a hold can end). A hold lasts while one
  // of them is down.
  const pressed=new Map(), SOURCES=['app','global','deck'], holdWatchers=new Set()
  // held: {key, phase:'start'|'live'|'blocked', to, count, why, ...audio graph}
  // closed: main keeps channel voice closed until we send 'stop'.
  let held=null, closed=false, resume=null, targets=NOBODY, linger=null, wasBrowsing=false, testing=null
  function closeRoom(to=NOBODY){ targets=to; closed=true; return api.whisper('start',to).catch(()=>({error:'Whisper failed.'})) }
  function openRoom(){
    resume?.(); resume=null
    if(closed){ closed=false; void api.whisper('stop',targets).catch(()=>{}) }
    targets=NOBODY
  }
  function press(key,source){
    if(testing?.key===key){ testing.down=true; return }
    const first=!pressed.has(key)
    if(first) pressed.set(key,new Set())
    pressed.get(key).add(source)
    if(!first) return
    if(held){
      // Stays ignored until it is pressed again on its own.
      if(held.key!==key) warn(`You are already whispering to ${held.name}. Let go of that key first.`)
      return
    }
    void begin(key)
  }
  // forced: not your own release (focus, lock, helper gone).
  function release(key,source,forced=false){
    if(testing?.key===key){ if(testing.down) testing.done?.({value:{pressed:true,released:true}}); return }
    const from=pressed.get(key)
    if(!from?.delete(source) || from.size) return
    pressed.delete(key)
    const mine=held?.key===key, live=mine && held.phase!=='blocked'
    if(mine) finish()
    // Another whisper key is still down: the room stays closed for it too.
    if(pressed.size){ if(!held){ held={key:[...pressed.keys()][0],name:'Whisper',phase:'blocked',why:'Let go of every whisper key, then press one'}; show() } return }
    if(forced && (live || closed)) afterPause(); else openRoom()
    show()
  }
  function hold(source,down,key='list',forced=false){
    if(!SOURCES.includes(source)) return
    if(down) press(key,source); else release(key,source,forced)
  }
  function releaseAll(source=null){
    for(const [key,from] of [...pressed]) for(const s of [...from]) if(!source || s===source) release(key,s,true)
  }
  // The hold was cut off mid-sentence: with voice activity the rest would go
  // to the room, so it stays closed until you pause (or say so).
  function afterPause(){
    const v=voice()
    if(!closed || !v || v.muted || v.deaf || $('mode').value==='ptt') return openRoom()
    let timer
    const done=()=>{ openRoom(); show() }
    const tap={changed(){},sending(open){ clearTimeout(timer); if(!open) timer=setTimeout(done,PAUSE_MS) }}
    resume=()=>{ clearTimeout(timer); v.taps.delete(tap) }
    v.taps.add(tap)
    if(!v.sending) tap.sending(false)
  }
  // Stays down but sends nothing more until it is pressed again.
  function block(why,phase=held.phase){
    const {key,name}=held
    if(phase!=='blocked') stopAudio()
    if(phase==='live') void api.whisper('stop',targets).catch(()=>{})
    held={key,name,phase:'blocked',why}
    void closeRoom()
    show()
  }
  async function begin(key){
    const v=voice(), s=state()
    if(!s) return
    resume?.(); resume=null
    const to=destination(key), mine=held={key,turn:++turn,phase:'start',name:to.name,to:to.to,count:to.count,radio:to.radio?to:null}
    // Browse sends no voice at all: nothing to close, nothing to hold.
    if(s.browsing){ held=null; return warn('Join voice to whisper.') }
    // Sent in the same turn as the key press, so the room is closed from here.
    const answer=closeRoom(to.count || to.partial ? to.targets : NOBODY)
    if(!v || v.muted || v.deaf || !v.live || !v.ready) return block('Unmute your microphone to whisper')
    if(!to.count && !to.partial){
      if(to.radio) warn(`${to.why}. Nobody will hear this radio right now.`)
      return block(to.why)
    }
    show()
    const result=await answer
    if(held!==mine) return
    if(result.error) return block(result.error.replace(/\.$/,''))
    // Tap the processed microphone (after the noise filter), as channel voice.
    const capture=v.capture, tap=v.tap
    if(v!==voice() || v.muted || v.deaf || !v.stream || !tap) return block('Your microphone is off')
    let time=0
    const ctx=tap.context, src=ctx.createGain(), node=new AudioWorkletNode(ctx,'frames')
    tap.connect(src)
    const encoder=new AudioEncoder({output:chunk=>{
      if(held!==mine || mine.encoder!==encoder) return
      const data=new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      api.whisper('frame',targets,data)
      activity('self')
    },error:()=>{ if(held===mine) block('Whisper stopped: the encoder failed') }})
    encoder.configure({codec:'opus',sampleRate:48000,numberOfChannels:1,bitrate:32000,opus:{frameDuration:20000}})
    // A new capture (speaker switch, microphone lost) ends this one: say so.
    const watch={changed(){ if(held===mine && v.capture!==capture) block('Your microphone was interrupted') },sending(){}}
    v.taps.add(watch)
    Object.assign(mine,{phase:'live',tap,src,node,encoder,unwatch:()=>v.taps.delete(watch)})
    refresh()
    if(held!==mine) return
    // Mic click: the whisper is keyed now; its end plays the release.
    mine.keyed=true; chimes.cue('whisperOn')
    // Held like push-to-talk: every frame goes out until release.
    node.port.onmessage=({data})=>{
      if(held!==mine) return
      if(v!==voice() || v.muted || v.deaf) return block('Your microphone was interrupted')
      if(encoder.encodeQueueSize>4) return
      const frame=new AudioData({format:'f32',sampleRate:48000,numberOfFrames:data.length,numberOfChannels:1,timestamp:time,data})
      time+=20000
      encoder.encode(frame); frame.close()
    }
    src.connect(node).connect(ctx.destination)
  }
  // A hold in progress follows the roster: someone back under a new client ID
  // is whispered to again, someone gone is not, nobody left stops it.
  function refresh(){
    if(!held || held.phase==='blocked') return
    const to=destination(held.key)
    // Never widen or replace a radio rule under a held key.
    if(JSON.stringify(held.radio?.targets.group)!==JSON.stringify(to.targets.group)) return block('Radio changed. Release and press again')
    Object.assign(held,{name:to.name,to:to.to,count:to.count,radio:to.radio?to:null})
    if(!to.count && !to.partial) return block(to.why)
    targets=to.targets
    show()
  }
  // Stop encoding at once; queued frames are discarded.
  function stopAudio(silent=false){
    const h=held
    h.unwatch?.()
    try { h.tap?.disconnect(h.src) } catch { /* already gone */ }
    try { h.src?.disconnect(); h.node?.disconnect(); h.node?.port.close() } catch { /* closed context */ }
    if(h.encoder?.state==='configured') h.encoder.close()
    if(h.keyed && !silent) chimes.cue('whisperOff')
  }
  function finish(){
    if(held.phase==='blocked'){ clearTimeout(linger); linger=setTimeout(()=>{ linger=null; show() },4000) }
    else stopAudio()
    held=null
  }
  // Muted, deafened or leaving voice: the whisper is over, the key may still
  // be down (then the room stays closed until it is let go). Safe any time.
  function end(){
    if(held && held.phase!=='blocked') block('Unmute your microphone to whisper')
    else if(resume){ openRoom(); show() }
  }

  // ---------- what the voice strip and the banner say ----------
  // null when your voice goes where it always goes.
  let last=null, normalTip, radioTip=null
  // voicePanel sets the native title again on every roster. Keep a single
  // On Air tooltip on that strip for the duration of the hold.
  const stripTip=new MutationObserver(()=>{
    if(radioTip && $('connection').title) tip($('connection'),radioTip)
  })
  function shown(){
    if(held?.phase==='blocked') return {phase:'blocked',head:'Not sending',where:held.why,title:held.why+'. Nothing is sent, and your room can’t hear you.'}
    if(held?.radio){
      const {route,inVoice}=held.radio
      return {phase:'live',head:'Radio',where:inVoice,
        title:`Routes to ${route} (${inVoice}). No regular room audio is sent. Release to stop.`}
    }
    if(held) return {phase:'live',head:'Whispering',where:held.count?`${held.name} · ${held.count} confirmed`:held.name,
      title:`Whispering to ${held.to}. Your room can’t hear you. ${held.count===1?'1 person is':held.count+' people are'} in voice and can hear it.`}
    if(resume) return {phase:'paused',head:'Room paused',where:'Pause to go back to the room',title:'Your whisper was cut off. Your room can’t hear you until you stop talking for a moment.'}
    if(flag) return {phase:'review',head:`${flag.name} · ${flag.out.length} missing`,where:`${listNames(flag.out)}. Review before you whisper`,
      title:`${flag.name}: ${listNames(flag.out)}. Your room hears you as usual; the set’s key reaches only who is here.`}
    return null
  }
  function show(){
    const strip=shown(), now=strip?.phase==='review'?null:strip, key=JSON.stringify([strip,!!linger])
    document.body.classList.toggle('whispering',now?.phase==='live')
    const radio=held?.radio, full=radio?{name:`Radio · ${held.name}`,key:radio.key,what:strip.title}:null
    $('connection').classList.toggle('is-radio',!!radio)
    if(full || radioTip) for(const b of [button,$('callWhisper')]) tip(b,full || normalTip)
    if(full && !radioTip) stripTip.observe($('connection'),{attributes:true,attributeFilter:['title']})
    if(!full && radioTip) stripTip.disconnect()
    radioTip=full
    if(key===last) return
    // A refusal stays readable for a moment after a short tap.
    if(now){ clearTimeout(linger); linger=null }
    if(now || !linger){
      banner.hidden=!now
      banner.dataset.phase=now?.phase ?? ''
      if(now){
        const words=document.createElement('span')
        if(now.phase==='live' && held.radio) words.textContent=`Radio · Routes to ${held.to} (${held.radio.inVoice})`
        else if(now.phase==='live') words.append('Whispering to ',Object.assign(document.createElement('bdi'),{textContent:held.to}),held.count?` · ${held.count} confirmed`:'')
        else words.textContent=now.phase==='blocked'?now.where+'. Nothing is sent.':'Whisper cut off. The room hears you again after a short pause.'
        banner.replaceChildren(svg(),words)
        if(now.phase==='paused'){
          const go=Object.assign(document.createElement('button'),{type:'button',textContent:'Talk to the room'})
          go.onclick=()=>{ openRoom(); show() }
          banner.append(go)
        }
      }
    }
    last=JSON.stringify([strip,!!linger])
    changed()
    for(const fn of holdWatchers) fn()
    if(full) tip($('connection'),full)
  }

  // ---------- roster ----------
  let attached=false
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
    // The first roster can arrive before the page knows which server it is
    // on: app.js calls again once it does.
    const where=server(), uid=s.people.find(p=>p.id===s.self)?.uid
    if(!attached && where && uid){ attached=true; void sets.attach({server:where,uid}) }
    // The same snapshot drives both whisper playback and voice priority;
    // avoid another preload listener copying every incoming audio frame.
    voice()?.priorityRoster(s)
    if(sets.ready) sets.learn(s)
    refresh()
    // Joined voice with a whisper key already down: the room stays closed.
    if(wasBrowsing && !s.browsing && pressed.size) void closeRoom()
    wasBrowsing=!!s.browsing
    sync()
  }
  function keysChanged(){
    void hotkeys.setWhisperKeys(sets.list.filter(s=>s.bind && !keyProblem(s)).map(s=>({action:setAction(s.slot),name:s.name,bind:s.bind})))
  }
  sets.watch(()=>{ keysChanged(); if(state()) refresh(); sync() })

  // ---------- panel: the whisper list ----------
  function checkbox(text,detail,checked,disabled,toggle){
    const label=document.createElement('label'), box=document.createElement('input'), name=document.createElement('bdi')
    box.type='checkbox'; box.checked=checked; box.disabled=disabled && !checked
    box.onchange=()=>toggle(box.checked)
    name.textContent=text; label.append(box,name)
    if(detail) label.append(Object.assign(document.createElement('small'),{textContent:detail}))
    return label
  }
  // The list changed under a held list key: whisper to what it says now.
  const listChanged=()=>{ if(held?.key==='list') refresh(); sync() }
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
        listChanged()
      })
      row.dataset.key=key; people.append(row)
    }
    if(!people.childElementCount) people.append(Object.assign(document.createElement('p'),{textContent:'Nobody else is online.'}))
    const channels=[...list.values()].filter(t=>t.kind==='channel').length
    for(const c of s.channels){
      const key='channel:'+c.id
      const row=checkbox(c.name,c.id===s.channel?'your channel':'',list.has(key),channels>=MAX_CHANNELS,on=>{
        if(on) list.set(key,{kind:'channel',id:c.id,name:c.name}); else list.delete(key)
        listChanged()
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
    for(const key of issues) reviewed.add(key)
    renderPanel(); panel.showModal()
    // Sets first: they are at the top, and the list below can be long.
    ;(sets.list.length && panel.querySelector('#whisperSets button:not(:disabled)') || panel.querySelector('#whisperPeopleList input:not(:disabled)') || $('whisperRebind')).focus()
    sync()
  }
  function keyState(text){ $('whisperKeyState').textContent=text; $('whisperRebind').setAttribute('aria-pressed',String(rebinding)); $('whisperRebind').textContent=rebinding?'Press a key… (Esc cancels)':'Change key' }
  button.onclick=open
  $('whisperDone').onclick=()=>panel.close()
  $('whisperClose').onclick=()=>panel.close()
  $('whisperClear').onclick=()=>{ list.clear(); listChanged(); $('whisperRebind').focus() }
  $('whisperRebind').onclick=()=>{ rebinding=!rebinding; keyState(rebinding?'Press the key to hold for whispering.':'') }
  panel.addEventListener('cancel',e=>{ if(rebinding) e.preventDefault() })
  panel.addEventListener('close',()=>{ rebinding=false; keyState(''); if(state()) (opener.checkVisibility()?opener:button).focus() })
  function rebind(e){
    e.preventDefault(); e.stopPropagation()
    if(e.repeat) return
    if(e.code==='Escape'){ rebinding=false; return keyState(`Kept ${keyName(code)}.`) }
    if(e.code===pttCode()) return keyState(`${keyName(e.code)} is push-to-talk. Choose another key.`)
    if(RESERVED.has(e.code) || !/^[A-Za-z0-9]{2,24}$/.test(e.code)) return keyState(`${keyName(e.code)||'That key'} can't be used. Choose another key.`)
    const next=e.code
    void hotkeys.taken(next,'ptw').then(why=>{
      if(!rebinding) return
      if(why) return keyState(`${why} Choose another key.`)
      code=next; rebinding=false
      try { localStorage.setItem(STORE,code) } catch { /* this run only */ }
      keyState(`Whisper key set to ${keyName(code)}.`); sync()
    })
  }

  // ---------- keys in this window ----------
  const editable=t=>t?.isContentEditable || t?.tagName==='TEXTAREA' || t?.tagName==='SELECT' || t?.tagName==='INPUT' && !['checkbox','radio','range','button','submit'].includes(t.type)
  // Typing in a field wins over a set key that would type or move the caret
  // there (Right Alt too: it is AltGr on many layouts).
  const types=e=>editable(e.target) && (e.code==='AltRight' || /^(Arrow|Home|End|Page|Backspace|Delete|Enter)/.test(e.code) || e.key.length===1 && !e.metaKey && e.ctrlKey===e.altKey)
  const MOD={ctrl:'ctrlKey',alt:'altKey',shift:'shiftKey',meta:'metaKey'}
  const boundSet=test=>sets.list.find(s=>s.bind && test(s.bind) && !keyProblem(s))
  // A key-up can be lost to a system grab without a blur. For a modifier
  // key, any later input showing that modifier released ends the in-app hold.
  function released(e){
    for(const [key,from] of [...pressed]){
      if(!from.has('app')) continue
      const mod=/^(Alt|Control|Shift)(Left|Right)$/.exec(key==='list'?code:setOf(key)?.bind?.code ?? '')?.[1]
      if(mod && !e.getModifierState(mod) && !(mod==='Alt' && e.getModifierState('AltGraph'))) release(key,'app')
    }
  }
  for(const type of ['pointerdown','pointermove']) window.addEventListener(type,released,true)
  window.addEventListener('keydown',e=>{
    if(rebinding && panel.open) return rebind(e)
    if(!state()) return
    if(e.code===code){
      if(editable(e.target)) return
      // Also keeps Alt from toggling the hidden menu bar.
      e.preventDefault()
      if(!e.repeat) press('list','app')
      return
    }
    const set=boundSet(b=>b.code===e.code && b.mods.every(m=>e[MOD[m]]))
    if(!set) return released(e)
    if(types(e)) return
    e.preventDefault()
    if(!e.repeat) press(setAction(set.slot),'app')
  },true)
  window.addEventListener('keyup',e=>{
    if(e.code===code){
      if(pressed.has('list') || !editable(e.target)) e.preventDefault()
      return release('list','app')
    }
    const set=sets.list.find(s=>s.bind?.code===e.code)
    if(!set) return
    const key=setAction(set.slot)
    if(pressed.has(key)) e.preventDefault()
    release(key,'app')
  },true)
  // Mouse 3, 4 and 5 as set keys; no history navigation from them meanwhile.
  const MOUSE={1:3,3:4,4:5}
  window.addEventListener('mousedown',e=>{
    const set=state() && MOUSE[e.button] && boundSet(b=>b.button===MOUSE[e.button])
    if(set){ e.preventDefault(); press(setAction(set.slot),'app') }
  },true)
  window.addEventListener('mouseup',e=>{
    const set=MOUSE[e.button] && sets.list.find(s=>s.bind?.button===MOUSE[e.button])
    if(set){ e.preventDefault(); release(setAction(set.slot),'app') }
  },true)
  window.addEventListener('blur',()=>releaseAll('app'))
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) releaseAll('app') })
  // "Press and release your key" for a set: nothing is sent meanwhile. The
  // key engine answers when it runs; otherwise this window's own keys do.
  async function test(key,engine=null){
    releaseAll()
    const mine=testing={key,down:false}
    try {
      if(engine) return await engine()
      return await new Promise(done=>{ mine.done=done; setTimeout(()=>done({value:{pressed:mine.down,released:false}}),10000) })
    } finally { if(testing===mine) testing=null }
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
    if(held) stopAudio(true)
    resume?.(); clearTimeout(linger)
    pressed.clear(); held=resume=linger=null; closed=wasBrowsing=attached=false; targets=NOBODY
    void sets.attach(null)
    list.clear(); seqs.clear(); seen.clear(); reviewed.clear(); deafened(); rebinding=false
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
    listChanged()
    return has(p)
  }
  sync()
  return {update,receive,reset,deafened,end,hold,releaseAll,has,toggle,sets,keyProblem,test,open,
    // keyTargets already filters out template and ServerQuery groups.
    radioGroups:()=>api.request('serverAdmin',{op:'keyTargets'}),
    // The set the voice strip asks you to look at, or null.
    get flagged(){return flag?.id ?? null},
    // Told after every roster, list or set change (ui/whisper-sets-ui.js).
    watch(fn){ watchers.add(fn) },
    // Told when what is held, or whether it is sent, changed. held: {key:
    // 'list'|'ws1'.., phase:'start'|'live'|'blocked', why} or null.
    onhold(fn){ holdWatchers.add(fn) },
    get held(){return held && {key:held.key,phase:held.phase,why:held.why ?? ''}},
    // {phase:'live'|'blocked'|'paused'|'review', head, where, title} or null.
    get destination(){return shown()},get key(){return code},get targets(){return targets},
    // Not empty while the room is closed for a whisper (the soundboard waits).
    get holds(){return closed || pressed.size ? ['whisper'] : []}}
}
