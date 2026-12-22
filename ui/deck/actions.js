// The deck's controls and sounds, run in the app page.
//   app: {$, api, state, voice, inVoice, whisper, clipThat, recorder, userPop,
//         server, choose, joinVoice}
//
// A control square has no logic of its own: it presses what the app already
// has (#mic, #ears, the Record key's action, a channel row ...) and shows what
// that shows. A press the server or the app refuses is answered {error} with the
// sentence the app itself shows. live() is worked out again after anything that can change it;
// the watchers hear about it only when it really changed.
//
// live().actions: a control's id, or the pad's id for one with args ->
//   {tone:'off'|'live'|'attn'|'rec', on, text, icon?, value?, disabled?, why?}
//   value goes where the icon would be: a clip's length, a channel's people.
//   why is the tooltip; it can be there without disabled.
import {AWAY_MESSAGE} from '../idle.js'
import {prefs} from '../prefs.js'
import {clock} from '../rec-prefs.js'
import {resolveRoom,roomRef,withPaths} from '../rooms.js'
import {PEAKS} from '../sound-measure.js'
import {input} from '../voice.js'
import {setAction} from '../whisper-sets.js'
import {CONTROLS} from './controls.js'

const CONNECT='Connect to a server first.', JOIN='Join voice first.', NOT_ALLOWED='This server doesn’t let you do that.', SWITCHING='Your mic is still switching. Try again.'
const CLIP_OFF='Clip That is off. Press to turn it on. This may open Soundstage.'
// The engine's reasons as the deck names them.
const REASON={talkPower:'talkpower',micOff:'starting'}
// Moving the mouse ends Auto-Away by itself. A press on "You're away" this
// soon after belongs to that return and doesn't set Away again (ui/idle.js).
const RETURN_MS=1500
// Pressed this soon after you were muted, Mute was still offering to mute.
const JUST_MUTED_MS=300
// How long Deafen waits for the microphone to finish switching.
const BUSY_MS=3000
// How long a press waits to hear whether it was refused. No answer by then is
// not a refusal: the app still says so when it comes. The hub waits 15 s, and
// a channel press may wait twice (it saves a recording first).
const ANSWER_MS=6000
const HOLDS=new Set(CONTROLS.filter(c=>c.hold).map(c=>c.id)), CHOICES=new Set(CONTROLS.filter(c=>c.choice).map(c=>c.id))
// An AI agent paused for one of these isn't waiting for you to fix anything.
const QUIET_PAUSE=new Set(['owner','empty'])

export function createDeckActions({engine,app}){
  const {$,api,whisper,clipThat,recorder,userPop}=app
  const watchers=new Set()
  let deck=null, lib={}, windowMode='closed', tab=null, ai={agents:[],live:[]}, aiAsked=false, aiTimer=0
  let sent='', queued=false, connected=false, autoAway=false, returned=-Infinity, muted=true, mutedAt=-Infinity
  const me=()=>{ const s=app.state(); return s?.people.find(p=>p.id===s.self) }
  const pads=()=>deck?.tabs.flatMap(t=>t.pads) ?? []

  // ---------- what every control shows ----------
  const shows=(tone,on,text,more)=>({tone,on,text,...more})
  const blocked=(text,why,on=false)=>({tone:'off',on,text,disabled:true,why})
  const needs=voice=>!app.state() ? CONNECT : voice && !app.inVoice() ? JOIN : ''
  const lostMic=()=>input.ready ? '' : `Microphone lost: ${input.chosen.label}. You are muted.`
  const look={
    mute(){
      const no=needs(true), v=app.voice()
      if(no || !v) return blocked('Mute mic',no || CONNECT)
      if(v.deaf) return shows('attn',true,'Muted',{icon:'mute',disabled:true,why:'Undeafen to use your microphone.'})
      return v.muted ? shows('attn',true,'Muted',{icon:'mute',why:lostMic()}) : shows('off',false,'Mute mic')
    },
    deafen(){
      const no=needs(true), v=app.voice()
      if(no || !v) return blocked('Deafen',no || CONNECT)
      return v.deaf ? shows('attn',true,'Deafened',{icon:'headphoneOff'}) : shows('off',false,'Deafen')
    },
    away(){
      if(needs()) return blocked('Away',CONNECT)
      return me()?.isAway ? shows('attn',true,'You’re away') : shows('off',false,'Away')
    },
    sbStop(){ const air=engine.playing.some(p=>p.tx && !p.stopping); return shows(air?'rec':'off',air,'Stop all') },
    clip(){
      const st=clipThat.status
      if(st.on) return shows('off',true,'Clip That',{value:st.length})
      const no=needs(st.voice)
      return no ? blocked('Clip is off',no) : shows('off',false,'Clip is off',{why:st.note || CLIP_OFF})
    },
    clipKeep(){ return clipThat.status.posting ? shows('attn',true,'Don’t post') : blocked('Don’t post',needs() || 'No clip is waiting.') },
    aiToggle(){
      const mine=ai.live ?? []
      if(needs() || !mine.length) return blocked('Pause AI',needs() || 'You have no AI agent here.')
      const name=l=>ai.agents?.find(a=>a.id===l.agentId)?.name || 'AI'
      const hears=mine.filter(l=>l.voice && l.recording && !l.paused && l.state!=='joining' && l.state!=='error')
      const paused=mine.filter(l=>l.paused), waits=paused.find(l=>!QUIET_PAUSE.has(l.paused.why)), one=mine.length===1 && name(mine[0])
      if(hears.length) return shows('rec',true,one ? `${one} hears` : hears.length===1 ? '1 AI hears' : `${hears.length} AI hear`)
      if(paused.length===mine.length) return shows(waits?'attn':'off',false,one ? `${one} paused` : 'AI paused',{icon:'circle-pause',why:waits?.paused.message ?? ''})
      return shows('off',false,one ? `Pause ${one}` : 'Pause AI')
    },
    recToggle(){
      const r=recorder.status
      if(r.on) return shows('rec',true,clock(r.ms),r.stopping ? {disabled:true,why:'Saving the recording.'} : {})
      return needs(true) ? blocked('Record',needs(true)) : shows('off',false,'Record')
    },
    recPause(){
      const r=recorder.status
      if(!r.on || r.stopping) return blocked('Pause rec','Nothing is recording.')
      return r.paused ? shows('attn',true,'Rec paused') : shows('off',false,'Pause rec')
    },
    channel(args){
      const s=app.state(), {error,room}=roomOf(args)
      if(error) return blocked(args?.path?.at?.(-1) || 'Channel',error)
      const ch=s.channels.find(c=>c.id===room.id), here=s.channel===room.id && app.inVoice()
      // The people the channel list shows there; no number while they're hidden.
      const count=s.people.filter(p=>p.channel===room.id && (p.id===s.self ? app.inVoice() : p.ai || !(p.inputHardware===false && p.outputHardware===false))).length
      return shows(here?'live':'off',here,ch.name,count || ch.roster==='known' ? {value:String(count)} : {})
    },
    ptw:()=>whispers('list','Whisper'),
    whisperSet(args){
      const {error,set}=setOf(args), name=set?.name || args?.name || 'Whisper set'
      return error ? blocked(name,error) : whispers(setAction(set.slot),name)
    },
    commander(){
      const s=app.state(), on=!!me()?.isChannelCommander
      if(!s) return blocked('Commander',CONNECT)
      if(s.rights?.commander!==true) return {...blocked('Commander',NOT_ALLOWED,on),tone:on?'live':'off'}
      return shows(on?'live':'off',on,'Commander')
    },
  }
  function whispers(key,text){
    const no=needs(true), h=whisper.held
    if(h?.key!==key) return no ? blocked(text,no) : shows('off',false,text)
    // Held, but nothing goes out (muted, or nobody to hear it): the app's words.
    return h.phase==='blocked' ? shows('attn',false,'Not sending',{why:h.why && h.why+'.'}) : shows('live',true,'Whispering')
  }
  // The room a square means now: by its id, also after a rename or a move, or
  // the one that stands at its exact place in the list (made again).
  function roomOf(args){
    const s=app.state(), server=app.server()?.key
    if(!s || !server) return {error:CONNECT}
    if(args?.server!==server) return {error:'That channel is on another server.'}
    const byId=s.channels.find(c=>c.id===args.id), found=byId ? null : resolveRoom(s.channels,{ref:args})
    const room=byId ?? (found.status==='replaced' ? found.room : null)
    return room ? {room} : {error:'That channel is gone. Pick another in its details.'}
  }
  function setOf(args){
    const server=app.server()?.key
    if(!app.state() || !server || !whisper.sets.ready) return {error:CONNECT}
    const set=whisper.sets.list.find(x=>x.id===args?.set)
    if(!set && args?.server===server && !whisper.sets.list.length) return {error:'Make a whisper set first, in Keybinds.'}
    return set ? {set} : {error:args?.server!==server ? 'That whisper set is on another server.' : 'That whisper set is gone. Pick another in its details.'}
  }

  function live(){
    const actions={}
    for(const c of CONTROLS) if(!c.choice) actions[c.id]=look[c.id]()
    for(const p of pads()) if(p.kind==='action' && CHOICES.has(p.action)) actions[p.id]=look[p.action](p.args)
    for(const a of Object.values(actions)) if(!a.why) delete a.why
    const why=engine.blockedReason, until=engine.cooldownUntil, {broadcast,monitor}=engine.settings
    return {connected:!!app.state(), reason:why && (REASON[why] ?? why),
      playing:engine.playing.filter(p=>!p.stopping).map(p=>({...(p.pad ? {pad:p.pad} : {}),sound:p.id,tx:p.tx,startedAt:p.startedAt,durationMs:p.durationMs})),
      ...(until ? {cooldownUntil:until} : {}), levels:{channel:broadcast,mine:monitor}, actions}
  }
  function check(){
    queued=false
    const away=me(), auto=!!away?.isAway && away.awayMessage===AWAY_MESSAGE
    if(autoAway && !away?.isAway) returned=performance.now()
    autoAway=auto
    const quiet=app.voice()?.muted!==false
    if(quiet && !muted) mutedAt=performance.now()
    muted=quiet
    // The end of a wait between sounds is no news: views count it down.
    const {cooldownUntil,...value}=live(), now=JSON.stringify(value)
    if(now===sent) return
    sent=now
    for(const fn of [...watchers]) { try { fn() } catch(err){ console.error('Deck',err) } }
  }
  // Many changes in one turn are one check.
  const changed=()=>{ if(!queued){ queued=true; queueMicrotask(check) } }

  // ---------- holds ----------
  // pad id -> {key, from:'page'|'window'|'key', what}. A hold ends when its
  // pointer, key or window does. whisper.js ends it itself on screen lock,
  // mute, deafen and disconnect.
  const held=new Map()
  let touching=null       // the press in this page: its pointer id or key
  function letGo(which,forced=true){
    for(const [id,h] of [...held]) if(which(h,id)){
      held.delete(id)
      // The same control may be held on another square too.
      if(![...held.values()].some(x=>x.key===h.key)) whisper.hold('deck',false,h.key,forced)
    }
  }
  function hold(id,key,what,byKey){
    if(held.has(id)) return
    held.set(id,{key,what,from:byKey ? 'key' : touching!==null ? 'page' : 'window',by:touching})
    whisper.hold('deck',true,key)
  }
  whisper.onhold(()=>{ if(!whisper.held) held.clear(); changed() })
  // A square in this page (Settings, the docked column): its pointer or key is
  // this window's, whatever happened to the square meanwhile.
  const fromPage=h=>h.from==='page', presses=e=>e.key===' ' || e.key==='Enter'
  // Only the press that started a hold ends it here, not another button or key.
  const up=(by,forced=false)=>{ if(touching===by) touching=null; letGo(h=>fromPage(h) && h.by===by,forced) }, away=()=>{ touching=null; letGo(fromPage) }
  addEventListener('pointerdown',e=>{ touching=e.pointerId },true)
  addEventListener('keydown',e=>{ if(presses(e) && !e.repeat) touching=e.key },true)
  addEventListener('pointerup',e=>up(e.pointerId),true)
  addEventListener('pointercancel',e=>up(e.pointerId,true),true)
  addEventListener('keyup',e=>{ if(presses(e)) up(e.key) },true)
  addEventListener('blur',away)
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) away() })

  // ---------- presses ----------
  const done={value:true}, refuse=why=>({refused:'disabled',...(why ? {why} : {})})
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  const within=answer=>Promise.race([Promise.resolve(answer).catch(()=>null),pause(ANSWER_MS)])
  // answer: the sentence shown for a refusal, or nothing.
  const told=async answer=>{ const why=await within(answer); return typeof why==='string' && why ? {error:why} : done }
  // For what app.js does itself: it answers only in its notice (warn()).
  //   goal()  it happened, so a notice now is about something else. null: any
  //           notice is the answer (a refused mute still stops the mic here)
  //   over()  the app has finished with it, or it needs you there
  function noticed(go,goal,over){
    const happened=()=>!!goal?.()
    return new Promise(resolve=>{
      const end=value=>{ clearInterval(tick); clearTimeout(timer); seen.disconnect(); resolve(value) }
      const look=()=>{ if(happened() || over()) end(done) }
      const seen=new MutationObserver(()=>end(happened() ? done : {error:$('notice').textContent}))
      const tick=setInterval(look,50), timer=setTimeout(()=>end(done),ANSWER_MS)
      seen.observe($('notice'),{childList:true})
      go()
      // After the observer: a notice shown at once counts first.
      queueMicrotask(look)
    })
  }
  // #ears is off for as long as the app works on a mute or deafen.
  const switched=v=>()=>!$('ears').disabled || app.voice()!==v || !app.inVoice()
  const act={
    // As #mic does: a press while an unmute is on its way cancels it, and one
    // with the microphone lost says so in the app. It never unmutes someone
    // who pressed Mute just as a key or the app muted them.
    mute(){
      if($('mic').disabled) return {error:SWITCHING}
      const v=app.voice(), was=v.muted
      if(was && performance.now()-mutedAt<JUST_MUTED_MS) return done
      return noticed(()=>$('mic').click(),null,switched(v))
    },
    // The app's button is off while the microphone switches. The press counts:
    // it waits, unless something else did it meanwhile.
    async deafen(){
      const v=app.voice(), was=v?.deaf, end=performance.now()+BUSY_MS
      while($('ears').disabled && performance.now()<end) await pause(30)
      if(app.voice()!==v || v?.deaf!==was) return done
      if($('ears').disabled) return {error:SWITCHING}
      return noticed(()=>$('ears').click(),null,switched(v))
    },
    away(){ return me()?.isAway || performance.now()-returned>RETURN_MS ? told(userPop.setAway(!me()?.isAway,'')) : done },
    sbStop(){ void engine.stopAll(); return done },
    // forward: the app is needed in front, for its game or screen picker.
    async clip(){
      const {on,picks}=clipThat.status
      if(on){
        const r=await within(clipThat.save())
        // busy: a clip is being saved already.
        return r?.ok===false && r.error!=='busy' ? {error:r.error} : done
      }
      let over=false
      const arming=within(clipThat.arm()).then(()=>{ over=true })
      // On, and only then the picker opens: arm() lasts until you chose.
      if(picks) while(!over && !clipThat.status.on) await pause(30); else await arming
      const now=clipThat.status
      return now.on ? (picks ? {...done,forward:true} : done) : now.note ? {error:now.note} : done
    },
    clipKeep(){ clipThat.keep(); return done },
    async aiToggle(){ const r=await within(api.ai('control',{all:true,action:'toggle'})); askAi(); return r?.error ? {error:r.error} : done },
    recToggle(){ return told(recorder.toggle()) },
    recPause(){ recorder.pause(); return done },
    async channel(args){
      const id=roomOf(args).room.id, at=()=>app.state()?.channel===id
      if(at() && app.inVoice()) return done
      // As a click on the room does (app.js join()), but first: what it says
      // about the recording is no answer to the move.
      if(!at() && recorder.active) await within(recorder.finish('Recording stopped: you switched channels.'))
      const room=app.state()?.channels.find(c=>c.id===id), voice=!app.inVoice() && prefs.get('clickJoins'), ask=$('locked')
      if(!room) return refuse(roomOf(args).error)
      const there=()=>at() && (!voice || app.inVoice())
      const r=await noticed(()=>app.choose(room),there,()=>ask.open || !app.state())
      // forward: it asks for the password.
      return !r.error && ask.open && !there() ? {...done,forward:true} : r
    },
    commander(){ return told(userPop.toggleCommander()) },
  }
  // A whisper can be refused too: nobody to hear it, or the server's answer.
  async function whisperOn(id,key,what,byKey){
    const mine=()=>whisper.held?.key===key ? whisper.held : null
    const r=await noticed(()=>hold(id,key,what,byKey),()=>mine()?.phase==='live',()=>mine()?.phase!=='start')
    const h=mine()
    return r.error || h?.phase!=='blocked' || !h.why ? r : {error:h.why+'.'}
  }
  async function sound(id,pad){
    const at=pad && deck?.tabs.find(t=>t.pads.some(p=>p.id===pad))?.id
    if(at && at!==tab){ tab=at; prepare() }
    const r=await engine.play(id,{pad})
    if(!r.error) return done
    if(r.reason==='cooldown') return {refused:'cooldown',retryInMs:r.retryInMs}
    if(r.reason) return {refused:REASON[r.reason] ?? r.reason}
    return r.missing ? {refused:'missing'} : {error:r.error}
  }
  async function press(arg){
    const pad=typeof arg?.pad==='string' ? {id:arg.pad,action:arg.action,args:arg.args} : arg?.pad
    if(arg?.sound) return arg.down ? sound(arg.sound,pad?.id) : done
    if(!Object.hasOwn(look,pad?.action ?? '')) return {refused:'gone'}
    const {action,args}=pad
    if(!arg.down){
      // Letting go always works, whatever changed while it was held.
      if(HOLDS.has(action)) letGo((_,id)=>id===pad.id,arg.forced===true)
      return done
    }
    const now=look[action](args)
    if(now.disabled) return refuse(now.why)
    if(!HOLDS.has(action)) return act[action](args)
    return whisperOn(pad.id,action==='ptw' ? 'list' : setAction(setOf(args).set.slot),JSON.stringify([action,args]),arg.key===true)
  }
  // The buttons in the bar and the strip: each does what it says, never the reverse.
  const strip={
    stopAll:act.sbStop,
    unmute(){ const v=app.voice(); return v?.muted && !v.deaf ? act.mute() : done },
    undeafen(){ return app.voice()?.deaf ? act.deafen() : done },
    back(){ return me()?.isAway ? told(userPop.setAway(false)) : done },
    joinVoice(){ return noticed(()=>void app.joinVoice(),()=>app.inVoice(),()=>!app.state()) },
  }

  // ---------- AI agents ----------
  // Main's own list: which are here, paused or listening.
  function askAi(){
    aiAsked=true
    clearTimeout(aiTimer)
    aiTimer=setTimeout(async()=>{ const r=await api.ai('state').catch(()=>null); if(r?.live){ ai=r; changed() } },80)
  }
  api.aiEvents?.((kind,value)=>{
    if(kind==='agents' && value?.live){ ai=value; changed() }
    else if(kind==='status') askAi()
  })

  // ---------- the deck and its sounds ----------
  let timer=0, measuring=false
  const measured=new Set()
  // Soon after a change: sounds of the open tab ready to play, then the ones
  // with a key and the other tabs. Not connected, the open tab is enough.
  // No view says which tab is open, so it is the one last pressed in.
  function prepare(){ clearTimeout(timer); timer=setTimeout(()=>void ready(),300) }
  async function ready(){
    if(!deck) return
    const first=deck.tabs.find(t=>t.id===tab) ?? deck.tabs[0]
    const of=t=>t.pads.filter(p=>p.kind==='sound').sort((a,b)=>a.row-b.row || a.col-b.col).map(p=>p.sound)
    const keyed=Object.entries(deck.sounds).filter(([,x])=>x.key).map(([id])=>id)
    const ids=new Set([...(first ? of(first) : []),...(connected ? [...keyed,...deck.tabs.flatMap(of)] : [])])
    await engine.warm([...ids])
    if(measuring) return
    // Sounds from before waveforms were kept get theirs, one at a time.
    measuring=true
    try {
      for(const id of new Set([...ids,...Object.keys(lib)])){
        if(!lib[id] || lib[id].missing || lib[id].peaks?.length===PEAKS || measured.has(id)) continue
        measured.add(id)
        await engine.measure(id)
      }
    } finally { measuring=false }
  }
  // Sounds main added, removed, renamed or replaced: the engine reads the list again.
  function library(next){
    lib=next
    const known=new Map(engine.clips.map(c=>[c.id,c])), ids=Object.keys(lib)
    if(ids.length!==known.size || ids.some(id=>known.get(id)?.name!==lib[id].name || known.get(id)?.durationMs!==lib[id].durationMs)) void engine.refresh()
    // Not measured, or its file was replaced (Find it).
    for(const id of ids) if(lib[id].durationMs===null) measured.delete(id)
  }
  function take(value){
    if(value?.deck && !(value.deck.rev<deck?.rev)){
      deck=value.deck
      const now=new Map(pads().map(p=>[p.id,JSON.stringify([p.action,p.args])]))
      // Taken off or changed while held.
      letGo((h,id)=>now.get(id)!==h.what)
      if(!aiAsked && pads().some(p=>p.action==='aiToggle')) askAi()
    }
    if(value?.lib) library(value.lib)
    if(value?.window){
      // The deck window closed, or became the other one, with a square held.
      if(value.window.mode!==windowMode) letGo(h=>h.from==='window')
      windowMode=value.window.mode
    }
    if(value?.deck || value?.lib){ prepare(); changed() }
  }
  api.deckEvents(value=>{ if(value && !value.ask) take(value) })
  void api.deck('state').then(r=>take(r?.value))

  for(const name of ['playing','reason','settings']) engine.on(name,changed)
  whisper.watch(changed); recorder.watch(changed); clipThat.watch(changed)
  // Mute, deafen, joining and leaving voice, a lost microphone (app.js controls()).
  document.addEventListener('soundstage:voice',changed)

  // What a channel or whisper set square can be set to here and now:
  // [{name, detail, args}], for its details.
  const choices={
    channel(){
      const s=app.state(), server=app.server()?.key
      return !s || !server ? [] : withPaths(s.channels).flatMap(c=>{ const ref=roomRef(s.channels,c.id); return ref ? [{name:c.name,detail:c.path.slice(0,-1).join(' › '),args:{server,...ref}}] : [] })
    },
    set(){ const server=app.server()?.key; return server ? whisper.sets.list.map(x=>({name:x.name,detail:'',args:{server,set:x.id,name:x.name}})) : [] },
  }

  return {
    // Every control: [{id, name, line, text, icon, hold?, choice?:'channel'|'set', choices?()}].
    list:CONTROLS.map(c=>c.choice ? {...c,choices:choices[c.choice]} : c),
    live,
    on(fn){ watchers.add(fn); return ()=>watchers.delete(fn) },
    // After every roster update, and after a disconnect.
    update(){
      const now=!!app.state()
      if(!now) letGo(()=>true)
      if(now!==connected){ connected=now; if(!now) ai={...ai,live:[]}; prepare() }
      changed()
    },
    // {pad?, sound} | {pad:{id,action,args}}, down, forced?, key?
    press,
    // Nothing is pressed in the deck window any more.
    release:(forced=false)=>letGo(h=>h.from==='window',forced),
    async strip(action){ return Object.hasOwn(strip,action) ? strip[action]() : {error:'Unavailable'} },
    async preview(id){ const r=await engine.play(id,{local:true}); return r.error ? {error:r.error} : done },
    async level({channel,mine}={}){
      const to={}
      for(const [name,v] of [['broadcast',channel],['monitor',mine]]) if(Number.isFinite(v)) to[name]=Math.min(100,Math.max(0,Math.round(v)))
      engine.set(to)
      return done
    },
    // Decode-checks new sounds: {value:{ok:[id], refused:[{name,reason}]}}.
    async analyse(ids){ return {value:await engine.analyse(ids)} },
  }
}
