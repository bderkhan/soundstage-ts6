// BYOK AI agents, On Air UI (contract-026 §6, §7.3, §8).
//   Settings -> AI agents: agent list, editor, API keys, and the live
//     "How <channel> sees <Name>" preview with the spend meter.
//   Channel: the Summon popover (#aiBtn / #callAiBtn), [AI] bugs and owner
//     controls on roster rows and stage tiles, the tally 'ai' slot, the join
//     notice chyron in chat, and the Local Assistant private drawer with its
//     own Opus playback (chosen speakers, silent while deafened, never sent).
// Keys never enter the page on the main path: "Paste key" makes main read the
// clipboard. The typed fallback (data-sensitive="ai-key") is sent once and
// cleared before the answer returns; answers carry a 4-character hint only.
// DOM is built with createElement/textContent only.
import {icon,glyph} from './icons.js'
import {tally} from './tally.js'
import {output} from './output.js'
import {registerDecorator} from './rich-message.js'
import {ptt} from './diagnostics.js'

const PROVIDERS=['openai','xai','elevenlabs','anthropic','compat']
const PROVIDER_NAME={openai:'OpenAI',xai:'xAI Grok',elevenlabs:'ElevenLabs',anthropic:'Anthropic Claude',compat:'Custom (OpenAI-compatible)'}
// The provider name as the engine writes it into the join notice (NAMES in
// ai-providers/endpoints.mjs, "The" lowered mid-sentence).
const WIRE_NAME={openai:'OpenAI',xai:'xAI',elevenlabs:'ElevenLabs',anthropic:'Anthropic',compat:'a custom address'}
const VOICE_NAME={openai:'OpenAI Realtime',xai:'xAI Grok Voice',elevenlabs:'ElevenLabs Agent'}
const TEXT_KINDS=['openai','xai','anthropic','compat'], STT_KINDS=['elevenlabs','openai','compat'], TTS_KINDS=['elevenlabs','openai','compat']
const DEFAULT_MODEL={text:{openai:'gpt-6-luna',xai:'grok-4.7',anthropic:'claude-haiku-5-5'},realtime:{openai:'gpt-realtime-2.1-mini',xai:'grok-voice-3.0'},voice:{openai:'marin',xai:'eve'}}
const MAX_INSTRUCTIONS=8000
// Push-to-Ask bindings, per agent id, this PC only (key names like "F8").
const ASK_STORE='soundstage.aiAskKeys.v1'
const BAD_NAME=/[[\]@\p{Cc}\p{Bidi_Control}\u2028\u2029]/u

// ---------- tiny DOM helpers ----------
function h(tag,props,...kids){
  const n=document.createElement(tag)
  for(const [k,v] of Object.entries(props||{})){
    if(v===undefined || v===null || v===false) continue
    if(k==='class') n.className=v
    else if(k==='text') n.textContent=v
    else if(k==='on') for(const [ev,fn] of Object.entries(v)) n.addEventListener(ev,fn)
    else if(k==='value' || k==='checked' || k==='disabled' || k==='hidden' || k==='tabIndex') n[k]=v
    // CSSOM only: a style attribute is blocked by CSP (style-src 'self').
    else if(k==='style') for(const [prop,val] of Object.entries(v)) n.style.setProperty(prop,String(val))
    else n.setAttribute(k,v===true?'':String(v))
  }
  for(const kid of kids.flat()) if(kid!==null && kid!==undefined && kid!==false) n.append(kid)
  return n
}
const btn=(text,cls,onclick,{ic,...extra}={})=>h('button',{type:'button',class:'oa-btn'+(cls?' '+cls:''),on:{click:onclick},...extra},ic?icon(ic):null,text?h('span',{text}):null)
const setText=(node,text)=>{ if(node.textContent!==text) node.textContent=text }
const money=v=>'$'+(Math.round((+v||0)*100)/100).toFixed(2)
const base=nick=>String(nick||'').replace(/\s*\[AI\]\s*/g,' ').trim()
const tint=name=>1+[...String(name||'?')].reduce((n,c)=>n+c.codePointAt(0),0)%6
const initial=name=>[...(String(name||'').trim()||'?')][0].toUpperCase()
let uid=0
const nextId=p=>`ai${p}${++uid}`

export function createAiAgents({api,warn,state,voice,openSettings,whisperKey=()=>''}){
  const $=id=>document.getElementById(id)
  const call=(op,arg)=>api?.ai ? api.ai(op,arg).catch(()=>({error:'AI agent action failed. Nothing was changed.'})) : Promise.resolve({error:'Unavailable'})
  // ---------- model ----------
  let snap={storage:null,reason:null,locked:false,lockReason:null,agents:[],credentials:[],globalLimits:{monthlyUSD:20,maxCompanions:3},monthUSD:0,max:{instructions:MAX_INSTRUCTIONS},live:[]}
  let loaded=false
  const live=new Map()        // agentId -> live summary + last status fields
  const problems=new Map()    // agentId -> {message, suggestLocal, upgrade} from a failed summon
  const busy=new Set()        // agentIds with a summon in flight
  let waiting=[]              // chat notices waiting for the sender's AI marker
  const lines=new Map()       // agentId -> transcript rows (Local Assistant drawer)
  const agentById=id=>snap.agents.find(a=>a.id===id)
  const credById=id=>snap.credentials.find(c=>c.id===id)
  const channelName=()=>{ const s=state(); return s?.channels.find(c=>c.id===s.channel)?.name || '' }
  const ownerName=()=>{ const s=state(); return s?.people.find(p=>p.id===s.self)?.name || '' }
  const nickOf=a=>a.companion?.nickFormat==='prefix'?`[AI] ${a.name}`:`${a.name} [AI]`
  const hearing=l=>!!l && l.voice && l.recording && !l.paused && l.state!=='joining' && l.state!=='error'

  function applySnapshot(next){
    if(!next || typeof next!=='object' || next.error) return
    snap={...snap,...next}
    loaded=true
    const seen=new Set()
    for(const s of next.live||[]){
      seen.add(s.agentId)
      live.set(s.agentId,{...live.get(s.agentId),...s})
    }
    for(const id of [...live.keys()]) if(!seen.has(id)) live.delete(id)
    for(const id of [...lines.keys()]) if(!live.has(id) && !agentById(id)) lines.delete(id)
    paint()
  }
  let refreshing=null, again=false
  async function refresh(){
    if(refreshing){ again=true; return refreshing }
    refreshing=(async()=>{
      do { again=false; applySnapshot(await call('state')) } while(again)
    })().finally(()=>{ refreshing=null })
    return refreshing
  }
  let soon=0
  const refreshSoon=()=>{ clearTimeout(soon); soon=setTimeout(()=>void refresh(),120) }

  // ---------- engine events ----------
  api?.aiEvents?.((kind,value)=>{
    if(kind==='agents') return applySnapshot(value)
    if(kind==='voice') return player.frame(value)
    if(!value || typeof value!=='object') return
    const id=value.agentId
    if(kind==='status'){
      if(value.state==='dismissed'){
        // The engine forgets the conversation on dismiss; so does the page.
        live.delete(id); player.stop(id); lines.delete(id)
        if(value.message) warn(value.message)
        if(drawer.agent===id) drawer.close()
      }else if(value.state==='error' && !live.has(id)){
        // The summon reply (which also carries `upgrade`) may land before or
        // after this event: keep the richer flags for the same message.
        const message=value.message||'The AI agent could not start.', prev=problems.get(id), same=prev?.message===message
        problems.set(id,{message,suggestLocal:!!value.suggestLocal || same && prev.suggestLocal,upgrade:!!value.upgrade || same && !!prev.upgrade})
      }else{
        const l=live.get(id)
        if(l){
          if(value.state) l.state=value.state
          l.message=value.message ?? (value.state==='live' || value.state==='listening' ? null : l.message)
          l.seconds=value.seconds ?? null
          // The engine's connect pacing: count it down on screen.
          l.until=value.state==='joining' && value.seconds>0 ? Date.now()+value.seconds*1000 : null
          if(l.until) countdown()
          l.speaker=value.speaker ?? null
          if(value.state==='paused') { l.paused=value.message||l.paused||'Paused'; l.recording=false }
          else if(value.state==='live') l.paused=null
        }
        if(value.bargeIn) player.stop(id)
      }
      paint(); refreshSoon(); return
    }
    if(kind==='usage'){
      const l=live.get(id); if(l) l.sessionUSD=value.usd
      const a=agentById(id); if(a) a.usage={monthUSD:value.monthUSD,todayUSD:value.todayUSD,minutes:value.minutes,replies:value.replies}
      paintPreview(); popover.paint(); refreshSoon(); return
    }
    if(kind==='transcript') return drawer.transcript(value)
  })

  // ---------- describing an agent ----------
  function providerLine(a){
    if(!a) return ''
    if(a.mode==='text'){ const c=credById(a.text?.credentialId); return c?`${c.provider==='compat'?c.label||'Custom address':PROVIDER_NAME[c.provider]}, text only`:'Text only, no key yet' }
    if(a.voice?.provider==='pipeline'){ const c=credById(a.text?.credentialId); return `${c?PROVIDER_NAME[c.provider]:'Pipeline'} with speech` }
    return VOICE_NAME[a.voice?.provider] || 'Voice'
  }
  // The provider the engine names in the join notice (ai-runtime summonCompanion).
  function wireProvider(a){
    const p=a.mode==='text' || a.voice?.provider==='pipeline' ? credById(a.text?.credentialId)?.provider : a.voice?.provider
    return WIRE_NAME[p] || 'the AI provider'
  }
  // A sentence of who receives the audio, for tooltips and the tile sub-line.
  function viaName(a){
    const p=a.mode==='text' || a.voice?.provider==='pipeline' ? credById(a.text?.credentialId)?.provider : a.voice?.provider
    return p==='compat'?'a custom address':WIRE_NAME[p] || 'an AI provider'
  }
  // The join notice exactly as ai-companion.mjs joinText() posts it
  // (contract §7.3): [bold lead sentence, rest]. The ask sentence names only
  // the triggers that really work (askClause() there; keep in step).
  function askClause(n,owner,t={}){
    const wake=typeof t.wakeWord==='string'?t.wakeWord.trim():'', at=t.mention!==false
    if(t.open) return at?`Speak to it or type @${n} to ask it something.`:'Speak to it to ask it something.'
    if(wake) return at?`Say "${wake}" or type @${n} to ask it something.`:`Say "${wake}" to ask it something.`
    if(at && t.pushToAsk) return `Type @${n} or use Push-to-Ask to ask it something.`
    if(at) return `Type @${n} to ask it something.`
    if(t.pushToAsk) return `${owner} can ask it with Push-to-Ask.`
    return 'It answers direct messages only.'
  }
  function joinNotice(a,owner){
    const n=a.name||'Nova', nick=nickOf({...a,name:n}), provider=wireProvider(a), t=a.triggers||{}
    const lead=`${nick} joined for ${owner}.`
    if(a.mode!=='text') return [lead,` What it hears in this channel is sent to ${provider} while it is here. ${askClause(n,owner,t)} ${owner} can dismiss it at any time.`]
    return [lead,t.mention===false?` Direct messages to it are sent to ${provider}. It does not hear voice.`:` Messages in this channel that mention @${n} are sent to ${provider}. It does not hear voice.`]
  }
  // What really asks the agent, for the editor hint (the runtime's rules:
  // speech is dropped unless Open mic, a wake word or Push-to-Ask is active).
  function answersText(n,voiceOn,t){
    const at=t.mention!==false
    if(!voiceOn) return at?`Answers to @${n}`:'Answers direct messages only'
    if(t.open) return `Answers speech without a wake word${at?` and @${n}`:''}`
    const wake=(t.wakeWord||'').trim()
    if(wake) return `Answers to "${wake}"${at?` or @${n}`:''}`
    const ways=[at?`@${n}`:null,t.pushToAsk?'Push-to-Ask':null].filter(Boolean)
    return ways.length?`Answers only to ${ways.join(' or ')}. Other speech is not answered.`:'Answers direct messages only. Turn on a way to ask it below.'
  }
  function missingKey(a){
    if(!a) return false
    const need=[]
    if(a.mode!=='voice' || a.voice?.provider==='pipeline') need.push(a.text?.credentialId)
    if(a.mode!=='text'){
      if(a.voice?.provider==='pipeline') need.push(a.voice?.stt?.credentialId,a.voice?.tts?.credentialId)
      else need.push(a.voice?.credentialId)
    }
    return need.some(id=>!id || !credById(id))
  }
  // Once a second while a join waits: only the status texts change.
  let ticking=null
  function countdown(){
    if(ticking) return
    ticking=setInterval(()=>{
      const waiting=[...live.entries()].filter(([,l])=>l.until && l.state==='joining')
      if(!waiting.length){ clearInterval(ticking); ticking=null; return }
      for(const [id,l] of waiting){
        const text=statusText(l)
        for(const n of document.querySelectorAll(`#aiPop [data-agent="${id}"] .aiPopState, #aiStudio .aiRow[data-agent="${id}"] small`)) setText(n,text)
      }
    },1000)
  }
  function statusText(l){
    if(!l) return ''
    const where=channelName()
    switch(l.state){
      case 'joining': {
        const s=l.until?Math.ceil((l.until-Date.now())/1000):0
        return s>0?`Joining in ${s} s`:'Joining'
      }
      case 'listening': return l.speaker?`Listening to ${l.speaker}`:'Listening'
      case 'thinking': return 'Thinking'
      case 'speaking': return 'Speaking'
      case 'paused': return l.paused || l.message || 'Paused'
      case 'error': return l.message || 'Something went wrong'
      default:
        if(l.mode==='local') return l.voice?'Listening privately for you':'Ready, only for you'
        return hearing(l)?`Hears ${where||'your channel'}`:`In ${where||'your channel'}`
    }
  }

  // =====================================================================
  // Settings -> AI agents
  // =====================================================================
  const tab=$('settingsTabAgents'), pane=$('settingsAgents'), slot=$('settingsSlotAgents')
  const studio={root:null,list:null,main:null,preview:null,selected:null,view:'agent',drafts:new Map(),keyFor:null}
  function mountStudio(){
    if(!slot || studio.root) return
    tab.hidden=false
    const head=pane.querySelector('.settingsPageHead')
    const lead=h('p',{text:'Bring your own key. Agents join as visible participants, and the channel is told who hears them.'})
    const newBtn=btn('New agent','oa-btn--primary aiNewTop',()=>startNew(),{ic:'plus',id:'aiNewAgent'})
    head.classList.add('aiHead')
    head.append(lead,newBtn)
    studio.list=h('div',{class:'aiList'})
    studio.main=h('div',{class:'aiMain'})
    studio.preview=h('aside',{class:'aiPreview','aria-label':'Preview'})
    studio.root=h('div',{class:'aia',id:'aiStudio'},studio.list,studio.main,studio.preview)
    // Inside the settings <form method=dialog>: Enter must never submit (it
    // would close Settings); Ctrl+Enter saves the open agent.
    studio.root.addEventListener('keydown',e=>{
      if(e.key!=='Enter' || e.target.tagName==='TEXTAREA' && !e.ctrlKey) return
      if(e.target.tagName==='BUTTON') return
      e.preventDefault()
      if(studio.view==='agent' && e.ctrlKey) studio.save?.()
    })
    slot.append(studio.root)
    tab.addEventListener('click',()=>void refresh())
    // Opening Settings straight on this tab (or arriving by keyboard).
    new MutationObserver(()=>{ if(!pane.hidden) void refresh() }).observe(pane,{attributes:true,attributeFilter:['hidden']})
  }
  function paint(){
    paintStudio()
    popover.paint()
    drawer.paint()
    rosterControls()
    update()
  }
  // The roster can render before the engine reports a companion's client id
  // (or after it left): bring owner controls on rendered rows/tiles in step.
  function rosterControls(){
    const s=state()
    if(!s) return
    for(const p of s.people){
      if(!p.ai || !p.ownAi) continue
      const row=$('participant'+p.id), tileNode=$('tile'+p.id), l=ownLive(p)
      const peerBox=row?.parentElement?.classList.contains('voicePeer') ? row.parentElement : null
      const want=l?`${l.agentId}|${l.paused||''}`:''
      for(const [host,cls,after] of [[peerBox,'aiOwn',row],[tileNode,'aiHud',null]]){
        if(!host) continue
        const old=host.querySelector(':scope>.'+cls)
        if((old?.dataset.key||'')===want) continue
        old?.remove()
        if(!l) continue
        const box=ownControls(p,cls)
        box.dataset.key=want
        if(after){ host.classList.add('aiOwnPeer'); after.after(box) } else host.append(box)
      }
      const sub=tileNode?.querySelector('.aiTileSub'), a=l && agentById(l.agentId)
      if(sub && a) setText(sub,`Agent of ${ownerName()||'you'}, via ${viaName(a)}`)
    }
  }
  function paintStudio(){
    if(!studio.root) return
    if(studio.selected && studio.selected!=='new' && !agentById(studio.selected) && loaded) { studio.selected=null; studio.drafts.clear() }
    if(!studio.selected && snap.agents.length && studio.view==='agent') studio.selected=snap.agents[0].id
    paintList()
    // The keys view and the locked state have no preview: the main column widens.
    studio.root.classList.toggle('is-wide',studio.view==='keys' || !!snap.locked)
    studio.root.classList.toggle('is-locked',!!snap.locked)
    if(studio.view==='keys') paintKeysView()
    else if(!studio.built || studio.built!==studio.selected) buildEditor()
    else studio.sync?.()
    paintPreview()
  }

  // ---------- agent list ----------
  function paintList(){
    const list=studio.list
    const rows=[]
    if(snap.locked){
      const top=$('aiNewAgent'); if(top) top.hidden=true
      list.replaceChildren(h('div',{class:'oa-note aiStore',role:'status'},icon('circle-alert'),h('div',null,h('b',{text:'Saved agents are locked. '}),snap.lockReason||'')),
        btn('Start over','',e=>startOver(e.currentTarget)))
      return
    }
    for(const a of snap.agents){
      const l=live.get(a.id), selected=studio.view==='agent' && studio.selected===a.id
      const bug=hearing(l)?h('span',{class:'oa-bug is-rec',text:'Hears'}):missingKey(a)?h('span',{class:'oa-bug is-attn',text:'No key'}):null
      const row=h('button',{type:'button',class:'aiRow',role:'option','aria-selected':String(selected),tabIndex:selected?0:-1,'data-agent':a.id,
        title:l?`${a.name}: ${statusText(l)}`:a.name,on:{click:()=>selectAgent(a.id)}},
        h('span',{class:`aiMono t${tint(a.name)}`,'aria-hidden':'true',text:initial(a.name)}),
        h('span',{class:'aiRowText'},h('b',{text:a.name}),h('small',{text:l?statusText(l):providerLine(a)})),bug)
      rows.push(row)
    }
    const listbox=h('div',{class:'aiRows',role:'listbox','aria-label':'Your AI agents',on:{keydown:rovingKeys}},rows)
    // One "New agent" on the page: the page head's (#aiNewAgent); with no
    // agents the empty card carries it instead.
    const keys=btn(`API keys${snap.credentials.length?` (${snap.credentials.length})`:''}`,'oa-btn--quiet aiKeysBtn',()=>showKeys(),{ic:'key-round','aria-pressed':String(studio.view==='keys'),id:'aiKeysOpen'})
    const store=snap.storage==='memory-only'?h('div',{class:'oa-note aiStore',role:'note'},icon('circle-alert'),h('div',null,h('b',{text:'Memory only. '}),snap.reason||'')):null
    const sentence=h('p',{class:'aiProviders',text:'OpenAI, xAI Grok, ElevenLabs, Anthropic Claude, or any OpenAI-compatible address (Ollama, LM Studio, OpenRouter).'})
    const focused=list.contains(document.activeElement) && document.activeElement?.dataset.agent
    const none=!snap.agents.length && !studio.selected && studio.view==='agent'
    const top=$('aiNewAgent'); if(top) top.hidden=none
    list.replaceChildren(...[listbox,keys,store,sentence].filter(Boolean))
    if(focused) list.querySelector(`[data-agent="${focused}"]`)?.focus()
  }
  function rovingKeys(e){
    const rows=[...e.currentTarget.querySelectorAll('.aiRow')], i=rows.indexOf(document.activeElement)
    const next={ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:rows.length-1}[e.key]
    if(next===undefined || i<0) return
    e.preventDefault()
    const row=rows[(next+rows.length)%rows.length]
    selectAgent(row.dataset.agent); studio.list.querySelector(`[data-agent="${row.dataset.agent}"]`)?.focus()
  }
  function selectAgent(id){
    keepDraft()
    studio.view='agent'; studio.selected=id; studio.built=null
    paintStudio()
  }
  function startNew(){
    keepDraft()
    studio.view='agent'; studio.selected='new'; studio.built=null; studio.drafts.delete('new')
    paintStudio()
    studio.main.querySelector('#aiName')?.focus()
  }
  function showKeys(provider){
    keepDraft()
    studio.view=studio.view==='keys' && !provider?'agent':'keys'
    studio.keyFor=provider||null; studio.built=null
    paintStudio()
  }
  async function startOver(button){
    if(button.dataset.confirm!=='1'){ button.dataset.confirm='1'; button.lastChild.textContent='Delete saved agents and keys'; return }
    const r=await call('delete',{all:true,confirm:true})
    if(r?.error) warn(r.error)
    await refresh()
  }

  // ---------- draft (the editor's working copy) ----------
  function fresh(){
    const firstOf=kinds=>snap.credentials.find(c=>kinds.includes(c.provider))?.id ?? null
    const voiceKey=firstOf(['openai'])
    // A new voice agent answers its name out of the box: Wake word is on and
    // follows the name until the wake word field is edited (wakeAuto). The
    // speech recognition key a Realtime wake word needs defaults to the
    // OpenAI voice key (same provider); without a usable one the untouched
    // default stays off instead of blocking Save (wakeDefault).
    return {id:undefined,name:'',nickFormat:'suffix',mode:voiceKey?'voice':'text',
      text:{credentialId:firstOf(TEXT_KINDS),model:'',api:'responses'},
      voice:{provider:'openai',credentialId:voiceKey,model:'',voice:'',stt:{credentialId:voiceKey,model:''},tts:{credentialId:null,voice:'',model:''}},
      instructions:'',verbosity:'short',triggers:{mention:true,wakeWord:'',pushToAsk:true,open:false},audience:'owner',allowUIDs:[],
      aiToAi:{enabled:false,turnCap:4},channelSwitch:'follow',allowLinks:false,limits:{sessionUSD:1,dailyUSD:2,sessionMinutes:15,repliesPerMin:6,idleMinutes:10},
      wakeOn:true,wakeAuto:true,wakeDefault:true,dirty:false}
  }
  // A saved agent loads exactly as stored: an empty wake word stays off.
  function fromAgent(a){
    const d=structuredClone(a)
    return {...fresh(),...d,nickFormat:a.companion?.nickFormat||'suffix',text:{...fresh().text,...d.text},voice:{...fresh().voice,...d.voice,stt:{...fresh().voice.stt,...d.voice?.stt},tts:{...fresh().voice.tts,...d.voice?.tts}},
      triggers:{...fresh().triggers,...d.triggers},aiToAi:{...fresh().aiToAi,...d.aiToAi},limits:{...fresh().limits,...d.limits},
      wakeOn:!!a.triggers?.wakeWord,wakeAuto:false,wakeDefault:false,dirty:false}
  }
  // The wake word as it will be saved ('' = off). Realtime voice decides it
  // with a speech recognition key; Pipeline uses its own transcript.
  const wakeUsable=d=>d.voice.provider==='pipeline' || !!d.triggers.open || STT_KINDS.includes(credById(d.voice.stt.credentialId)?.provider)
  const wakeOnOf=d=>!!d.wakeOn && (!d.wakeDefault || wakeUsable(d))
  const wakeWordOf=d=>wakeOnOf(d)?(d.triggers.wakeWord.trim()||d.name.trim()):''
  const triggersOf=d=>({...d.triggers,wakeWord:wakeWordOf(d)})
  // The same for hints and the preview while the name is still empty ("Nova").
  const shownTriggers=(d,n)=>({...d.triggers,wakeWord:wakeOnOf(d)?(d.triggers.wakeWord.trim()||n):''})
  const draft=()=>{
    const key=studio.selected||'new'
    if(!studio.drafts.has(key)) studio.drafts.set(key,key==='new'?fresh():fromAgent(agentById(key)))
    return studio.drafts.get(key)
  }
  function keepDraft(){ const k=studio.selected; if(k && studio.drafts.get(k) && !studio.drafts.get(k).dirty) studio.drafts.delete(k) }
  function payload(d){
    const vp=d.voice.provider, text=d.mode!=='voice' || vp==='pipeline'
    const okCred=(id,kinds)=>{ const c=credById(id); return c && kinds.includes(c.provider) ? c.id : null }
    return {id:d.id,name:d.name.trim(),nickFormat:d.nickFormat,mode:d.mode,color:undefined,
      text:{credentialId:okCred(d.text.credentialId,TEXT_KINDS),model:text?d.text.model.trim():'',api:credById(d.text.credentialId)?.provider==='compat'?'chat':d.text.api||'responses',maxTokens:d.text.maxTokens,temperature:d.text.temperature},
      voice:{provider:vp,credentialId:vp==='pipeline'?null:okCred(d.voice.credentialId,[vp]),model:d.voice.model.trim(),voice:d.voice.voice.trim(),
        stt:{credentialId:okCred(d.voice.stt.credentialId,STT_KINDS),model:d.voice.stt.model.trim()},tts:{credentialId:okCred(d.voice.tts.credentialId,TTS_KINDS),voice:d.voice.tts.voice.trim(),model:d.voice.tts.model.trim()}},
      instructions:d.instructions,verbosity:d.verbosity,triggers:triggersOf(d),audience:d.audience,allowUIDs:d.allowUIDs,
      aiToAi:d.aiToAi,channelSwitch:d.channelSwitch,allowLinks:d.allowLinks,limits:d.limits}
  }

  // ---------- form atoms ----------
  function field(label,control,{hint,wide,id}={}){
    const target=control.control || control.querySelector?.(':scope>input,:scope>select') || control
    const cid=target.id || (target.id=nextId('f'))
    const lbl=h('label',{for:cid,text:label})
    const box=h('div',{class:'oa-field aiField'+(wide?' is-wide':''),id},lbl,control)
    box.label=lbl
    if(hint) box.append(hint instanceof Node?hint:h('div',{class:'oa-hint',text:hint}))
    return box
  }
  function seg(label,options,get,set,{disabled=()=>false}={}){
    const box=h('div',{class:'oa-seg',role:'radiogroup','aria-label':label})
    const items=options.map(([value,text])=>h('button',{type:'button',role:'radio','data-v':value,text,on:{click:()=>{ if(!disabled(value)){ set(value); box.paint() } }}}))
    box.append(...items)
    box.addEventListener('keydown',e=>{
      const on=items.filter(b=>!b.disabled), i=on.indexOf(document.activeElement)
      const next={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:on.length-1}[e.key]
      if(next===undefined || i<0) return
      e.preventDefault(); const b=on[(next+on.length)%on.length]; b.click(); b.focus()
    })
    box.paint=()=>{
      const v=String(get())
      for(const b of items){
        const on=b.dataset.v===v, off=disabled(b.dataset.v)
        b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1; b.disabled=off
      }
      if(!items.some(b=>b.getAttribute('aria-checked')==='true')) items.find(b=>!b.disabled)?.setAttribute('tabindex','0')
    }
    box.paint()
    return box
  }
  function toggle(text,get,set,{hint,rec}={}){
    const id=nextId('s')
    const sw=h('button',{type:'button',role:'switch',class:'oa-switch'+(rec?' is-rec':''),'aria-labelledby':id,on:{click:()=>{ set(!get()); sw.paint() }}})
    sw.paint=()=>sw.setAttribute('aria-checked',String(!!get()))
    sw.paint()
    const row=h('div',{class:'aiToggle'},sw,h('div',null,h('span',{id,class:'aiToggleLbl',text}),hint?h('div',{class:'oa-hint',text:hint}):null))
    row.sw=sw
    return row
  }
  const input=(props,get,set)=>{
    const n=h('input',{type:'text',autocomplete:'off',spellcheck:'false',...props,value:get()??''})
    n.addEventListener('input',()=>set(n.value))
    n.sync=()=>{ if(document.activeElement!==n && n.value!==String(get()??'')) n.value=get()??'' }
    return n
  }
  const number=(props,get,set)=>{
    const n=h('input',{type:'number',inputmode:'decimal',...props,value:String(get())})
    n.addEventListener('change',()=>{ const v=+n.value; if(Number.isFinite(v)) set(v); n.value=String(get()) })
    return n
  }
  // A saved-key picker for one role: options from the key manager, plus "Add".
  function keyPicker(kindsOf,get,set,label){
    const kinds=()=>typeof kindsOf==='function'?kindsOf():kindsOf
    const sel=h('select',{'aria-label':label})
    const status=h('div',{class:'aiKeyStatus',role:'status'})
    const test=btn('Test','oa-btn--sm',async()=>{
      const id=get(); if(!id) return
      const c=credById(id)
      result(status,'testing',`Testing key with ${PROVIDER_NAME[c?.provider]||'the provider'}`)
      const t=performance.now(), r=await call('test',{credentialId:id})
      if(r?.ok) result(status,'ok',`Key works. Answered in ${Math.max(1,Math.round(performance.now()-t))} ms.`)
      else result(status,'err',keyError(c,r?.error))
    })
    const replace=btn('Replace','oa-btn--sm',async()=>{
      const c=credById(get()); if(!c) return
      const r=await call('pasteKey',{provider:c.provider,label:c.label,credentialId:c.id,baseURL:c.baseURL??undefined,region:c.region??undefined,version:c.version??undefined})
      if(r?.error) result(status,'err',r.error)
      else { result(status,'ok',`Replaced from the clipboard. Saved, ends in ${r.hint}.`); await refresh() }
    },{title:'Replace this key with the one on your clipboard'})
    sel.addEventListener('change',()=>{
      if(sel.value==='__add'){ sel.value=get()??''; return showKeys(kinds()[0]) }
      set(sel.value||null); status.replaceChildren(); paintPicker()
    })
    const saved=h('span',{class:'aiSaved'})
    function paintPicker(){
      const keys=snap.credentials.filter(c=>kinds().includes(c.provider))
      const want=get()??''
      sel.replaceChildren(h('option',{value:'',text:keys.length?'Choose a saved key':'No saved key yet'}),
        ...keys.map(c=>h('option',{value:c.id,text:`${PROVIDER_NAME[c.provider]}, ${c.label}`})),
        h('option',{value:'__add',text:'Add a key…'}))
      sel.value=keys.some(c=>c.id===want)?want:''
      const c=credById(sel.value)
      setText(saved,c?`Saved, ends in ${c.hint}`:'')
      saved.hidden=!c
      sel.setAttribute('aria-invalid',String(!c))
      test.disabled=replace.disabled=!c
    }
    paintPicker()
    const box=h('div',{class:'aiKey'},h('div',{class:'aiKeyRow'},sel,replace,test),saved,status)
    box.paint=paintPicker
    box.control=sel
    return box
  }
  function result(node,tone,text){
    node.replaceChildren()
    if(tone==='testing') node.append(h('div',{class:'oa-load'},h('i',{style:{width:'40%'}})),h('div',{class:'oa-hint',text}))
    else if(tone==='ok') node.append(h('div',{class:'oa-ok'},icon('circle-check'),h('span',{text})))
    else node.append(h('div',{class:'oa-err'},icon('circle-alert'),h('span',{text})))
  }
  // Fixed engine wording, extended with the fix (contract §7.3 / plan §3.7).
  function keyError(c,error){
    const name=PROVIDER_NAME[c?.provider]||'The provider'
    if(/rejected the API key/.test(error||'')) return `${name} rejected this key. Check it was copied in full.`
    if(/rate limit/.test(error||'')) return `${name} says this key hit its rate limit or quota. Try again later or check your plan.`
    if(/unavailable/.test(error||'')) return `${name} is unavailable right now. The key was not checked.`
    return error||'The key could not be tested.'
  }

  // ---------- the editor ----------
  function buildEditor(){
    const main=studio.main
    studio.built=studio.selected
    studio.sync=null; studio.save=null
    if(snap.locked){ main.replaceChildren(); return }
    if(!studio.selected){
      main.replaceChildren(h('div',{class:'oa-empty aiEmpty'},h('h3',{text:'No agents yet'}),
        h('span',{text:'Add an agent with your own key from OpenAI, xAI, ElevenLabs, Anthropic or a local server.'}),
        btn('New agent','oa-btn--primary',()=>startNew(),{ic:'plus',id:'aiNewFirst'})))
      return
    }
    const d=draft()
    const agent=studio.selected==='new'?null:agentById(studio.selected)
    const syncers=[]
    const changed=()=>{ d.dirty=true; sync(); paintPreview() }
    const on=(fn)=>(...a)=>{ fn(...a); changed() }

    // Identity: name + nickname format
    // The wake word follows the name until the wake word field is edited.
    const name=input({id:'aiName',maxlength:'24',placeholder:'Nova'},()=>d.name,on(v=>{ d.name=v; if(d.wakeAuto) d.triggers.wakeWord=v.trim() }))
    const nameErr=h('div',{class:'oa-err',role:'alert',hidden:true})
    const nick=seg('Nickname format',[['suffix','Name [AI]'],['prefix','[AI] Name']],()=>d.nickFormat,on(v=>{ d.nickFormat=v }))
    // Mode + engine
    const mode=seg('Mode',[['text','Text'],['voice','Voice'],['voice+text','Voice + Text']],()=>d.mode,on(v=>{ d.mode=v; if(v!=='text' && !d.voice.provider) d.voice.provider='openai' }))
    const engine=seg('Engine',[['realtime','Realtime'],['pipeline','Pipeline'],['text','Text']],
      ()=>d.mode==='text'?'text':d.voice.provider==='pipeline'?'pipeline':'realtime',
      on(v=>{ if(v==='text') d.mode='text'; else { if(d.mode==='text') d.mode='voice'; d.voice.provider=v==='pipeline'?'pipeline':(d.voice.provider==='pipeline'?'openai':d.voice.provider) } }))
    // Realtime voice
    const vprov=h('select',{id:'aiVoiceProvider'},...['openai','xai','elevenlabs'].map(p=>h('option',{value:p,text:VOICE_NAME[p]})))
    vprov.value=['openai','xai','elevenlabs'].includes(d.voice.provider)?d.voice.provider:'openai'
    vprov.addEventListener('change',on(()=>{ d.voice.provider=vprov.value; if(credById(d.voice.credentialId)?.provider!==vprov.value) d.voice.credentialId=snap.credentials.find(c=>c.provider===vprov.value)?.id ?? null; d.voice.model=''; d.voice.voice='' }))
    const vkey=keyPicker(()=>[d.voice.provider],()=>d.voice.credentialId,on(v=>{ d.voice.credentialId=v }),'Voice API key')
    const vmodelList=h('datalist',{id:nextId('models')})
    const vmodel=input({id:'aiVoiceModel',list:vmodelList.id,placeholder:'Default model'},()=>d.voice.model,on(v=>{ d.voice.model=v }))
    const vvoiceList=h('datalist',{id:nextId('voices')})
    const vvoice=input({id:'aiVoiceVoice',list:vvoiceList.id,placeholder:'Default voice'},()=>d.voice.voice,on(v=>{ d.voice.voice=v }))
    const fetchModels=(credId,list,note)=>async()=>{
      if(!credId()) return result(note,'err','Choose a saved key first.')
      result(note,'testing','Fetching models')
      const r=await call('models',{credentialId:credId()})
      if(r?.error) return result(note,'err',r.error)
      list.replaceChildren(...(r.models||[]).slice(0,500).map(m=>h('option',{value:m})))
      result(note,'ok',`${(r.models||[]).length} models listed. Pick one or type a model ID.`)
    }
    const fetchVoices=(credId,list,note)=>async()=>{
      if(!credId()) return result(note,'err','Choose a saved key first.')
      result(note,'testing','Fetching voices')
      const r=await call('voices',{credentialId:credId()})
      if(r?.error) return result(note,'err',r.error)
      list.replaceChildren(...(r.voices||[]).slice(0,300).map(v=>h('option',{value:v.id,text:v.name&&v.name!==v.id?v.name:undefined})))
      result(note,'ok',`${(r.voices||[]).length} voices listed.`)
    }
    const vnote=h('div',{class:'aiNote',role:'status'})
    const vmodelBtn=btn('Fetch models','oa-btn--sm',fetchModels(()=>d.voice.credentialId,vmodelList,vnote))
    const vvoiceBtn=btn('Fetch voices','oa-btn--sm',fetchVoices(()=>d.voice.credentialId,vvoiceList,vnote))
    const eleven=h('div',{class:'aiEleven'})
    const elevenState=h('span',{class:'oa-hint'})
    const elevenBtn=btn('Sync with ElevenLabs','oa-btn--sm',async()=>{
      if(!d.id) return result(vnote,'err','Save the agent first, then sync it.')
      if(d.dirty) return result(vnote,'err','Save your changes first, then sync.')
      result(vnote,'testing','Setting up a private ElevenLabs agent')
      const r=await call('syncEleven',{agentId:d.id})
      if(r?.error) result(vnote,'err',r.error); else { result(vnote,'ok','Synced. ElevenLabs runs this agent privately for your key.'); await refresh() }
    })
    eleven.append(elevenBtn,elevenState)
    // Pipeline: speech recognition and speech keys
    const sttKey=keyPicker(STT_KINDS,()=>d.voice.stt.credentialId,on(v=>{ d.voice.stt.credentialId=v }),'Speech recognition key')
    const sttModel=input({placeholder:'Default'},()=>d.voice.stt.model,on(v=>{ d.voice.stt.model=v }))
    const ttsKey=keyPicker(TTS_KINDS,()=>d.voice.tts.credentialId,on(v=>{ d.voice.tts.credentialId=v }),'Speech key')
    const ttsVoiceList=h('datalist',{id:nextId('ttsv')})
    const ttsVoice=input({list:ttsVoiceList.id,placeholder:'Default voice'},()=>d.voice.tts.voice,on(v=>{ d.voice.tts.voice=v }))
    const ttsNote=h('div',{class:'aiNote',role:'status'})
    const ttsVoiceBtn=btn('Fetch voices','oa-btn--sm',fetchVoices(()=>d.voice.tts.credentialId,ttsVoiceList,ttsNote))
    // Text replies
    const tkey=keyPicker(TEXT_KINDS,()=>d.text.credentialId,on(v=>{ d.text.credentialId=v }),'Text API key')
    const tmodelList=h('datalist',{id:nextId('tmodels')})
    const tmodel=input({id:'aiTextModel',list:tmodelList.id,placeholder:'Default model'},()=>d.text.model,on(v=>{ d.text.model=v }))
    const tnote=h('div',{class:'aiNote',role:'status'})
    const tmodelBtn=btn('Fetch models','oa-btn--sm',fetchModels(()=>d.text.credentialId,tmodelList,tnote))
    // Instructions
    const max=snap.max?.instructions||MAX_INSTRUCTIONS
    const instr=h('textarea',{id:'aiInstructions',class:'oa-ta',rows:'4',maxlength:String(max),placeholder:'What the agent is for and how it should answer.',value:d.instructions})
    const count=h('span',{class:'oa-hint aiCount'})
    instr.addEventListener('input',on(()=>{ d.instructions=instr.value }))
    const verbosity=seg('Reply length',[['short','Short'],['normal','Normal'],['detailed','Detailed']],()=>d.verbosity,on(v=>{ d.verbosity=v }))
    // Who it listens to
    const audience=seg('Who it listens to',[['owner','Only me'],['everyone','Everyone here'],['allowlist','Chosen people']],()=>d.audience,on(v=>{ d.audience=v }))
    // Settings search anchors (ui/settings-index.js).
    verbosity.id='aiReplyLength'; audience.id='aiAudience'
    const answers=h('div',{class:'oa-hint aiAnswers'})
    const allow=h('div',{class:'aiAllow',role:'group','aria-label':'Chosen people'})
    // Triggers
    const tMention=toggle('@mention in chat',()=>d.triggers.mention,on(v=>{ d.triggers.mention=v }),{hint:'Answers messages that mention it, and direct messages.'})
    const tWake=toggle('Wake word',()=>wakeOnOf(d),on(v=>{
      d.wakeOn=v; d.wakeDefault=false
      if(!v){ d.triggers.wakeWord=''; d.wakeAuto=false }
      else if(!d.triggers.wakeWord.trim()){ d.triggers.wakeWord=d.name.trim(); d.wakeAuto=true }
    }),{hint:'Answers speech that starts with the word. Realtime voice needs a speech recognition key for this.'})
    // Typing here makes the wake word your own: it stops following the name.
    const wake=input({id:'aiWake',maxlength:'24',placeholder:'Nova'},()=>d.triggers.wakeWord,on(v=>{ d.triggers.wakeWord=v; d.wakeAuto=false; d.wakeOn=true; d.wakeDefault=false }))
    // Realtime voice: the key of the speech recognition that decides the wake word.
    const wakeKey=keyPicker(STT_KINDS,()=>d.voice.stt.credentialId,on(v=>{ d.voice.stt.credentialId=v }),'Speech recognition key for the wake word')
    const tAsk=toggle('Push-to-Ask',()=>d.triggers.pushToAsk,on(v=>{ d.triggers.pushToAsk=v }),{hint:'Hold a key while you speak. Your microphone must be on; your channel still hears you.'})
    const askKey=h('button',{type:'button',class:'oa-btn oa-btn--sm aiAskKey',id:'aiAskKey','aria-pressed':'false'})
    const askState=h('div',{class:'oa-hint',role:'status'})
    const tOpen=toggle('Open mic',()=>d.triggers.open,on(v=>{ d.triggers.open=v }),{hint:'Answers everyone it is allowed to hear, without a wake word.'})
    const sw=seg('When you switch channels',[['follow','Follow me'],['stay','Stay'],['dismiss','Leave']],()=>d.channelSwitch,on(v=>{ d.channelSwitch=v }))
    // Guardrails
    const ai2ai=toggle('Answer other AI agents',()=>d.aiToAi.enabled,on(v=>{ d.aiToAi.enabled=v }),{hint:'Off stops two agents talking in a loop.'})
    const cap=number({min:'1',max:'10',step:'1',id:'aiTurnCap'},()=>d.aiToAi.turnCap,on(v=>{ d.aiToAi.turnCap=Math.round(Math.min(10,Math.max(1,v))) }))
    const links=toggle('Allow links in replies',()=>d.allowLinks,on(v=>{ d.allowLinks=v }))
    const lim=(key,props,min,max,round)=>number({...props,id:'aiLim'+key},()=>d.limits[key],on(v=>{ d.limits[key]=round?Math.round(Math.min(max,Math.max(min,v))):Math.min(max,Math.max(min,Math.round(v*100)/100)) }))
    const limits=h('div',{class:'aiGrid aiLimits'},
      field('Session budget, $',lim('sessionUSD',{min:'0.01',max:'100',step:'0.5'},0.01,100)),
      field('Daily budget, $',lim('dailyUSD',{min:'0.01',max:'500',step:'0.5'},0.01,500)),
      field('Most replies a minute',lim('repliesPerMin',{min:'1',max:'30',step:'1'},1,30,true)),
      field('Leaves when idle for, min',lim('idleMinutes',{min:'1',max:'120',step:'1'},1,120,true)),
      field('Voice session limit, min',lim('sessionMinutes',{min:'1',max:'60',step:'1'},1,60,true)),
      field('Monthly cap, all agents, $',(()=>{
        const n=h('input',{type:'number',min:'0.01',max:'1000',step:'1',id:'aiMonthly',value:String(snap.globalLimits?.monthlyUSD??20)})
        n.addEventListener('change',async()=>{ const v=+n.value; if(!Number.isFinite(v)) return; const r=await call('limits',{monthlyUSD:v}); if(r?.globalLimits){ snap.globalLimits=r.globalLimits; n.value=String(r.globalLimits.monthlyUSD) } paintPreview() })
        return n
      })()))
    // Companion identity (its own TeamSpeak UID)
    const level=h('span',{class:'aiLevel'})
    const target=h('input',{type:'number',min:'1',max:'32',step:'1',id:'aiUpgradeTo'})
    const upNote=h('div',{class:'aiNote',role:'status'})
    const upgrade=btn('Upgrade identity','oa-btn--sm',async()=>{
      if(!d.id) return result(upNote,'err','Save the agent first.')
      const to=Math.round(+target.value)
      result(upNote,'testing',`Upgrading to level ${to}. This can take minutes at high levels; keep Soundstage open.`)
      upgrade.disabled=true
      const r=await call('identityUpgrade',{agentId:d.id,target:to})
      upgrade.disabled=false
      if(r?.error) result(upNote,'err',r.error)
      else if(r?.cancelled) result(upNote,'err','The upgrade was cancelled. The identity is unchanged.')
      else { result(upNote,'ok',`Upgraded. Security level ${r.upgraded}.`); await refresh() }
    },{id:'aiUpgrade'})
    // Actions
    const err=h('div',{class:'oa-err aiSaveErr',role:'alert',hidden:true})
    const saved=h('div',{class:'oa-hint aiSaved',role:'status'})
    const dismiss=btn('','oa-btn--outline',async()=>{ const r=await call('dismiss',{agentId:d.id}); if(r?.error) warn(r.error); await refresh() },{ic:'log-out',id:'aiDismissEditor'})
    const del=btn('Delete agent','oa-btn--quiet',()=>confirmDelete(),{id:'aiDelete'})
    const confirmBox=h('div',{class:'aiConfirm',hidden:true,role:'group','aria-label':'Confirm delete'})
    const save=btn('Save','oa-btn--primary',()=>doSave(),{id:'aiSave'})
    studio.save=()=>void doSave()
    function confirmDelete(){
      const a=agentById(d.id)
      if(!a){ studio.drafts.delete('new'); studio.selected=snap.agents[0]?.id||null; studio.built=null; return paintStudio() }
      confirmBox.replaceChildren(h('span',{text:`Delete ${a.name}? Its usage history and TeamSpeak identity go too.`}),
        btn('Cancel','oa-btn--sm',()=>{ confirmBox.hidden=true; del.focus() }),
        btn('Delete agent','oa-btn--sm oa-btn--outline',async()=>{
          const r=await call('delete',{agentId:a.id})
          if(r?.error){ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:r.error})); return }
          studio.drafts.delete(a.id); studio.selected=null; studio.built=null; await refresh()
        },{id:'aiDeleteConfirm'}))
      confirmBox.hidden=false
      confirmBox.querySelector('button')?.focus()
    }
    async function doSave(){
      const problem=validate()
      if(problem){ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:problem})); return }
      save.disabled=true
      const r=await call('save',payload(d))
      save.disabled=false
      if(r?.error){ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:r.error})); return }
      err.hidden=true
      d.dirty=false
      if(studio.selected==='new'){ studio.drafts.delete('new'); studio.selected=r.id; studio.built=null }
      else studio.drafts.delete(r.id)
      await refresh()
      setText(studio.main.querySelector('.aiSaved')||saved,'Saved.')
    }
    function validate(){
      const n=d.name.trim()
      if(!n || [...n].length>24 || BAD_NAME.test(n)) return 'Use 1 to 24 plain characters for the agent name, without [ ] or @.'
      if(d.instructions.length>max) return `Keep instructions under ${max} characters.`
      return null
    }
    // Ask key (this PC only; Push-to-Ask)
    function askKeyPaint(){
      const code=askKeys()[d.id]
      askKey.lastChild?.remove()
      askKey.replaceChildren(icon('keyboard'),h('span',{text:askKey.getAttribute('aria-pressed')==='true'?'Press a key…':code?keyName(code):'Set key'}))
      askKey.disabled=!d.id
      askKey.title=d.id?'Key you hold to ask this agent (while Soundstage is focused)':'Save the agent first'
    }
    askKey.addEventListener('click',()=>{
      askKey.setAttribute('aria-pressed','true'); askKeyPaint(); setText(askState,'Press a key, or Escape to cancel. Backspace clears it.')
      const done=()=>{ removeEventListener('keydown',grab,true); askKey.setAttribute('aria-pressed','false'); askKeyPaint() }
      const grab=e=>{
        e.preventDefault(); e.stopPropagation()
        if(e.key==='Escape'){ setText(askState,''); return done() }
        if(['Control','Shift','Alt','AltGraph','Meta','OS'].includes(e.key)) return
        const keys=askKeys()
        if(e.key==='Backspace'){ delete keys[d.id]; saveAskKeys(keys); setText(askState,'Push-to-Ask key cleared.'); return done() }
        const clash=e.code===ptt.code?'push-to-talk':e.code===whisperKey()?'push-to-whisper':Object.entries(keys).some(([k,v])=>k!==d.id && v===e.code)?'another agent':''
        if(clash){ setText(askState,`${keyName(e.code)} is your ${clash} key. Choose another.`); return }
        keys[d.id]=e.code; saveAskKeys(keys); setText(askState,`Hold ${keyName(e.code)} to ask ${d.name||'the agent'}. Works while Soundstage is focused.`); done()
      }
      addEventListener('keydown',grab,true)
    })
    // Sections
    const sec=(title,...kids)=>h('section',{class:'aiSec'},h('h4',{class:'aiSecHead',text:title}),...kids)
    const vkeyField=field('API key',vkey)
    const voiceRealtime=h('div',{class:'aiGrid'},field('Voice provider',vprov),vkeyField,
      field('Model',h('div',{class:'aiInline'},vmodel,vmodelBtn,vmodelList)),field('Voice',h('div',{class:'aiInline'},vvoice,vvoiceBtn,vvoiceList)))
    const voicePipeline=h('div',{class:'aiGrid'},field('Speech recognition key',sttKey),field('Speech recognition model',sttModel),
      field('Speech key',ttsKey),field('Speech voice',h('div',{class:'aiInline'},ttsVoice,ttsVoiceBtn,ttsVoiceList)),h('div',{class:'is-wide'},ttsNote))
    const textBlock=h('div',{class:'aiGrid'},field('Text API key',tkey),field('Text model',h('div',{class:'aiInline'},tmodel,tmodelBtn,tmodelList)),h('div',{class:'is-wide'},tnote))
    const voiceSec=sec('Voice',voiceRealtime,h('div',{class:'is-wide'},vnote),eleven,voicePipeline)
    const textSec=sec('Text replies',textBlock)
    const wakeKeyField=field('Speech recognition key',wakeKey)
    const wakeRow=h('div',{class:'aiSub aiWakeRow'},wake,wakeKeyField)
    const askRow=h('div',{class:'aiSub aiAskRow'},askKey,askState)
    const listenSec=sec('Who it listens to',audience,answers,allow,
      h('div',{class:'aiToggles'},tMention,tWake,wakeRow,tAsk,askRow,tOpen),
      field('When you switch channels',sw,{id:'aiSwitchField'}))
    const guardSec=sec('Limits',limits,h('div',{class:'aiToggles'},ai2ai,h('div',{class:'aiSub'},field('Replies in a row to other agents',cap)),links),
      h('p',{class:'oa-hint',text:'Spend is an estimate from list prices. Your provider bills the real amount.'}))
    const idSec=sec('TeamSpeak identity',h('div',{class:'aiIdRow'},level,field('Upgrade to level',target),upgrade),upNote,
      h('p',{class:'oa-hint',text:'Each agent joins with its own TeamSpeak identity. Some servers need a higher security level.'}))
    const head=h('div',{class:'aiGrid'},
      field('Name',name,{hint:nameErr}),field('Nickname',nick),
      field('Mode',mode,{id:'aiModeField'}),field('Engine',engine,{id:'aiEngineField'}))
    const instrField=field('Instructions',instr,{hint:h('div',{class:'aiRowEnd'},verbosity,count),wide:true})
    const actions=h('div',{class:'aiActions'},dismiss,h('span',{class:'aiGrow'}),del,save)
    main.replaceChildren(h('div',{class:'aiEditor',id:'aiEditor'},head,voiceSec,textSec,instrField,listenSec,guardSec,idSec,err,confirmBox,actions,saved))

    function sync(){
      const a=agentById(d.id), l=live.get(d.id)
      for(const n of [name,vmodel,vvoice,sttModel,ttsVoice,tmodel,wake]) n.sync?.()
      for(const s of [nick,mode,engine,verbosity,audience,sw]) s.paint()
      for(const t of [tMention,tWake,tAsk,tOpen,ai2ai,links]) t.sw.paint()
      for(const k of [vkey,sttKey,ttsKey,tkey,wakeKey]) k.paint()
      const vp=d.voice.provider
      setText(vkeyField.label,`${PROVIDER_NAME[vp]||'Voice'} API key`)
      if(vp!=='pipeline' && vprov.value!==vp) vprov.value=vp
      const voiceOn=d.mode!=='text'
      voiceSec.hidden=!voiceOn
      voiceRealtime.hidden=vp==='pipeline'
      voicePipeline.hidden=vp!=='pipeline'
      eleven.hidden=vp!=='elevenlabs'
      textSec.hidden=d.mode==='voice' && vp!=='pipeline'
      wakeRow.hidden=!wakeOnOf(d) || !voiceOn
      wakeKeyField.hidden=vp==='pipeline' || !!d.triggers.open
      for(const t of [tWake,tAsk,tOpen]) t.hidden=!voiceOn
      askRow.hidden=!voiceOn || !d.triggers.pushToAsk
      allow.hidden=d.audience!=='allowlist'
      const n=d.name.trim()||'Nova'
      wake.placeholder=n
      setText(answers,answersText(n,voiceOn,shownTriggers(d,n)))
      setText(count,`${d.instructions.length.toLocaleString()} / ${max.toLocaleString()}`)
      const bad=d.name && ([...d.name.trim()].length>24 || BAD_NAME.test(d.name))
      name.setAttribute('aria-invalid',String(!!bad)); nameErr.hidden=!bad
      if(bad) nameErr.replaceChildren(icon('circle-alert'),h('span',{text:'Use plain characters, without [ ] or @.'}))
      // ElevenLabs sync state
      setText(elevenState,!a?'Save first, then sync.':a.voice?.elevenAgentId?(a.voice.elevenSynced?'Synced with ElevenLabs.':'Changed since the last sync. Sync again.'):'Not set up with ElevenLabs yet.')
      // identity
      setText(level,a?.companion?.level?`Security level ${a.companion.level}`:'Made when you save')
      target.disabled=upgrade.disabled=!a || !!l
      if(a?.companion?.level && document.activeElement!==target) { target.min=String(a.companion.level+1); if(!target.value || +target.value<=a.companion.level) target.value=String(Math.min(32,a.companion.level+4)) }
      upgrade.title=l?'Dismiss the agent before upgrading its identity':''
      // actions
      dismiss.hidden=!l
      if(l) dismiss.replaceChildren(icon('log-out'),h('span',{text:l.mode==='local'?'Dismiss':`Dismiss from ${channelName()||'channel'}`}))
      del.hidden=!a && studio.selected!=='new'
      setText(del.lastChild,a?'Delete agent':'Discard')
      setText(saved,d.dirty?'Unsaved changes.':'')
      askKeyPaint()
      paintAllow()
    }
    function paintAllow(){
      if(allow.hidden) return
      const s=state(), people=(s?.people||[]).filter(p=>p.id!==s.self && !p.ai && p.uid)
      const known=new Map(people.map(p=>[p.uid,p.name]))
      const uids=[...new Set([...d.allowUIDs,...people.map(p=>p.uid)])].slice(0,80)
      if(!uids.length){ allow.replaceChildren(h('div',{class:'oa-hint',text:'Connect to a server to choose people by their TeamSpeak identity.'})); return }
      allow.replaceChildren(...uids.map(u=>{
        const on=d.allowUIDs.includes(u)
        const row=h('button',{type:'button',role:'checkbox',class:'aiCheck','aria-checked':String(on),on:{click:()=>{
          d.allowUIDs=on?d.allowUIDs.filter(x=>x!==u):[...d.allowUIDs,u].slice(0,64); changed()
        }}},h('span',{class:'oa-check'+(on?'':' is-off')},on?icon('circle-check'):null),h('span',{text:known.get(u)||`Not here now (…${u.slice(-6)})`}))
        return row
      }))
    }
    studio.sync=sync
    sync()
  }

  // ---------- API keys view ----------
  function paintKeysView(){
    const main=studio.main
    studio.built='keys'; studio.sync=null; studio.save=null
    const rows=snap.credentials.map(c=>{
      const note=h('div',{class:'aiKeyStatus',role:'status'})
      const users=snap.agents.filter(a=>[a.text?.credentialId,a.voice?.credentialId,a.voice?.stt?.credentialId,a.voice?.tts?.credentialId].includes(c.id)).map(a=>a.name)
      return h('div',{class:'aiKeyItem','data-credential':c.id},
        h('div',{class:'aiKeyMeta'},h('b',{text:c.label}),h('span',{text:PROVIDER_NAME[c.provider]}),
          h('span',{class:'aiSaved',text:c.hasKey?`Saved, ends in ${c.hint}`:'No key (local server)'}),
          c.baseURL?h('span',{class:'oa-hint','data-sensitive':'address',text:c.baseURL}):null,
          c.region && c.region!=='default'?h('span',{class:'oa-hint',text:`Region: ${c.region.toUpperCase()}`}):null,
          users.length?h('span',{class:'oa-hint',text:`Used by ${users.join(', ')}`}):null),
        h('div',{class:'aiKeyBtns'},
          btn('Test','oa-btn--sm',async()=>{ result(note,'testing',`Testing key with ${PROVIDER_NAME[c.provider]}`); const t=performance.now(), r=await call('test',{credentialId:c.id}); if(r?.ok) result(note,'ok',`Key works. Answered in ${Math.max(1,Math.round(performance.now()-t))} ms.`); else result(note,'err',keyError(c,r?.error)) }),
          btn('Replace','oa-btn--sm',async()=>{ const r=await call('pasteKey',{provider:c.provider,label:c.label,credentialId:c.id,baseURL:c.baseURL??undefined,region:c.region??undefined,version:c.version??undefined}); if(r?.error) result(note,'err',r.error); else { await refresh() } },{title:'Replace with the key on your clipboard'}),
          btn('Remove','oa-btn--sm oa-btn--quiet',async e=>{
            const b=e.currentTarget
            if(b.dataset.confirm!=='1'){ b.dataset.confirm='1'; setText(b.lastChild,'Confirm remove'); return }
            const r=await call('removeKey',{credentialId:c.id}); if(r?.error) result(note,'err',r.error); else await refresh()
          })),note)
    })
    // Add a key
    const want=studio.keyFor&&PROVIDERS.includes(studio.keyFor)?studio.keyFor:'openai'
    const prov=h('select',{id:'aiKeyProvider'},...PROVIDERS.map(p=>h('option',{value:p,text:PROVIDER_NAME[p]})))
    prov.value=want
    const label=h('input',{type:'text',id:'aiKeyLabel',maxlength:'40',placeholder:'Personal',autocomplete:'off',spellcheck:'false'})
    const baseURL=h('input',{type:'url',id:'aiKeyBase',placeholder:'http://127.0.0.1:11434/v1',autocomplete:'off',spellcheck:'false','data-sensitive':'address'})
    const region=h('select',{id:'aiKeyRegion'},h('option',{value:'default',text:'Default'}),h('option',{value:'us',text:'United States'}),h('option',{value:'eu',text:'European Union'}))
    const version=h('select',{id:'aiKeyVersion'},h('option',{value:'2023-06-01',text:'2023-06-01'}),h('option',{value:'2026-10-21',text:'2026-10-21'}))
    const typed=h('input',{type:'password',id:'aiKeyTyped',autocomplete:'off',spellcheck:'false','data-sensitive':'ai-key',placeholder:'Or type the key here',maxlength:'512'})
    const note=h('div',{class:'aiKeyStatus',role:'status'})
    const extraBase=field('Base URL',baseURL,{hint:'https, or http only for this PC or your local network. A key is optional for local servers.'})
    const extraRegion=field('Data region',region)
    const extraVersion=field('API version',version)
    const opts=()=>{
      const p=prov.value
      return {provider:p,label:label.value.trim()||undefined,baseURL:p==='compat'?baseURL.value.trim():undefined,region:p==='elevenlabs'?region.value:undefined,version:p==='anthropic'?version.value:undefined}
    }
    const after=async r=>{
      if(r?.error) return result(note,'err',r.error)
      label.value=''
      result(note,'ok',`Saved, ends in ${r.hint}.`)
      await refresh()
      // Back to the agent that asked for a key, with it chosen.
      const d=studio.selected && studio.drafts.get(studio.selected)
      if(studio.keyFor && d){
        const kind=prov.value
        if(d.mode!=='text' && d.voice.provider===kind && !d.voice.credentialId) d.voice.credentialId=r.id
        else if(TEXT_KINDS.includes(kind) && !d.text.credentialId) d.text.credentialId=r.id
        d.dirty=true
        studio.view='agent'; studio.keyFor=null; studio.built=null; paintStudio()
      }
    }
    const paste=btn('Paste key from clipboard','oa-btn--primary',async()=>{ result(note,'testing','Reading the clipboard in Soundstage (the key is not shown here)'); after(await call('pasteKey',opts())) },{ic:'key-round',id:'aiPasteKey'})
    const saveTyped=btn('Save typed key','',async()=>{
      const key=typed.value
      typed.value=''   // cleared before the answer: the page keeps no copy
      if(!key && prov.value!=='compat') return result(note,'err','Type or paste the API key.')
      after(await call('setKey',{...opts(),key}))
    },{id:'aiSaveTyped'})
    const sync=()=>{ const p=prov.value; extraBase.hidden=p!=='compat'; extraRegion.hidden=p!=='elevenlabs'; extraVersion.hidden=p!=='anthropic' }
    prov.addEventListener('change',sync)
    sync()
    const add=h('section',{class:'aiSec aiAddKey'},h('h4',{class:'aiSecHead',text:'Add a key'}),
      h('div',{class:'aiGrid'},field('Provider',prov),field('Name',label),extraBase,extraRegion,extraVersion),
      h('div',{class:'aiActions'},paste),
      // Same storage truth as the line above the list (snap.storage).
      h('div',{class:'aiTyped'},field('Typing instead',typed,{hint:snap.storage==='memory-only'?'Kept in memory only until Soundstage quits; the box empties as soon as you save.':'Saved encrypted on this PC; the box empties as soon as you save.'}),saveTyped),
      note)
    const back=btn('Back to agents','oa-btn--quiet',()=>showKeys(),{id:'aiKeysBack'})
    main.replaceChildren(h('div',{class:'aiEditor aiKeysView',id:'aiKeys'},
      h('div',{class:'aiKeysHead'},h('h4',{class:'aiSecHead',text:'API keys'}),back),
      h('p',{class:'oa-hint',text:snap.storage==='memory-only'?'Keys stay in memory only on this PC and are lost when Soundstage quits.':'Keys are encrypted with your system keyring and never shown again. Only the last four characters are kept visible.'}),
      rows.length?h('div',{class:'aiKeyList'},rows):h('div',{class:'oa-hint',text:'No keys saved yet.'}),add))
  }

  // ---------- preview: "How <channel> sees <Name>" ----------
  function paintPreview(){
    if(!studio.preview) return
    const box=studio.preview
    if(snap.locked || studio.view==='keys' || !studio.selected){ box.replaceChildren(); box.hidden=true; return }
    box.hidden=false
    const d=draft()
    const n=d.name.trim()||'Nova', chan=channelName()||'your channel', owner=ownerName()||'you'
    const a={...d,companion:{nickFormat:d.nickFormat},triggers:shownTriggers(d,n)}
    const l=live.get(d.id), saved=agentById(d.id)
    const voiceOn=d.mode!=='text'
    const tile=h('div',{class:'oa-wallzone aiPvWall'},h('div',{class:'oa-tile aiPvTile'},
      h('div',{class:'tl'},voiceOn?h('span',{class:'oa-bug is-rec',text:'Hears'}):null,h('span',{class:'oa-bug is-plate',text:'AI'})),
      h('span',{class:'oa-av is-ai','aria-hidden':'true',text:initial(n)}),
      h('div',{class:'oa-lt is-sm'},h('span',{class:'oa-lt__name',text:nickOf({...a,name:n})}),
        h('span',{class:'oa-lt__sub aiPvSub',title:`Agent of ${owner}, via ${viaName(a)}`},h('span',{text:`Agent of ${owner}, via ${viaName(a)}`})))))
    const [lead,rest]=joinNotice({...a,name:n},owner)
    const chyron=h('div',{class:'oa-chyron aiPvChyron'},h('p',null,h('b',{text:lead}),rest))
    // Spend (estimates from the engine's price table)
    const u=saved?.usage||{todayUSD:0,monthUSD:0}
    // Any spend shows at least a sliver of fill (CSSOM width, CSP-safe).
    const day=d.limits.dailyUSD, spent=+u.todayUSD||0, pct=spent>0?Math.min(100,Math.max(2,spent/(day||1)*100)):0
    const cost=h('div',{class:'aiCost'},
      h('div',{class:'aiCostRow'},h('span',{text:'Spent today (estimate)'}),h('b',{class:'oa-num',text:`${money(u.todayUSD)} of ${money(day)}`})),
      h('div',{class:'oa-meter',role:'meter','aria-label':'Spent today','aria-valuemin':'0','aria-valuemax':String(day),'aria-valuenow':String(+(u.todayUSD||0).toFixed(2))},h('i',{style:{width:`${+pct.toFixed(2)}%`}})),
      l?h('div',{class:'aiCostRow'},h('span',{text:'This session'}),h('b',{class:'oa-num',text:`${money(l.sessionUSD)} of ${money(d.limits.sessionUSD)}`})):null,
      h('div',{class:'aiCostRow'},h('span',{text:'This month, all agents'}),h('b',{class:'oa-num',text:`${money(snap.monthUSD)} of ${money(snap.globalLimits?.monthlyUSD??20)}`})),
      h('div',{class:'aiCostRow'},h('span',{text:'Leaves when idle for'}),h('b',{class:'oa-num',text:`${d.limits.idleMinutes} min`})),
      h('div',{class:'aiCostRow'},h('span',{text:'Most replies a minute'}),h('b',{class:'oa-num',text:String(d.limits.repliesPerMin)})),
      saved?btn('Reset usage','oa-btn--sm oa-btn--quiet aiReset',async()=>{ const r=await call('resetUsage',{agentId:saved.id}); if(r?.error) warn(r.error); await refresh() },{id:'aiResetUsage'}):null)
    const status=l?h('div',{class:'aiPvStatus',role:'status'},hearing(l)?h('span',{class:'oa-bug is-rec',text:'Hears'}):null,h('span',{text:statusText(l)})):null
    box.replaceChildren(...[h('h4',{class:'aiPvHead',id:'aiPreviewTitle',text:`How ${chan} sees ${n}`}),tile,chyron,status,cost].filter(Boolean))
  }

  // =====================================================================
  // Channel: Summon popover, roster/stage bugs, tally
  // =====================================================================
  const popover=(()=>{
    const node=h('section',{id:'aiPop',class:'aiPop',role:'dialog','aria-label':'AI agents in this channel',popover:'auto'})
    document.body.append(node)
    let anchor=null, focusAgent=null
    node.addEventListener('toggle',e=>{ if(e.newState==='closed'){ for(const b of openers()) b.setAttribute('aria-expanded','false'); anchor=null } })
    function openers(){ return [$('aiBtn'),$('callAiBtn')].filter(Boolean) }
    function place(){
      if(!anchor?.isConnected) return
      const r=anchor.getBoundingClientRect(), w=Math.min(380,innerWidth-16)
      node.style.width=w+'px'
      node.style.left=Math.max(8,Math.min(r.right-w,innerWidth-w-8))+'px'
      if(r.top>innerHeight/2){ node.style.top='auto'; node.style.bottom=(innerHeight-r.top+8)+'px'; node.style.maxHeight=(r.top-16)+'px' }
      else { node.style.bottom='auto'; node.style.top=(r.bottom+8)+'px'; node.style.maxHeight=(innerHeight-r.bottom-16)+'px' }
    }
    async function open(from,agentId){
      anchor=from||openers().find(b=>b.checkVisibility?.())||$('aiBtn')
      focusAgent=agentId||null
      if(!node.matches(':popover-open')) node.showPopover()
      for(const b of openers()) b.setAttribute('aria-expanded',String(b===anchor))
      paint(); place()
      await refresh()
      place()
      ;(focusAgent&&node.querySelector(`[data-agent="${focusAgent}"] button`)||node.querySelector('button:not(.aiPopClose)')||node.querySelector('button'))?.focus()
    }
    function close(){ if(node.matches(':popover-open')) node.hidePopover() }
    function paint(){
      if(!node.matches(':popover-open')) return
      const s=state(), chan=channelName()
      const head=h('div',{class:'aiPopHead'},h('div',null,h('b',{class:'aiPopTitle',text:'AI agents'}),h('span',{class:'oa-hint',text:s?`In ${chan}`:'Not connected'})),
        h('button',{type:'button',class:'oa-icbtn aiPopClose','aria-label':'Close',title:'Close',on:{click:close}},icon('close')))
      const body=[]
      if(!s) body.push(h('div',{class:'oa-note'},icon('circle-alert'),h('span',{text:'Connect to a server to summon an agent.'})))
      if(snap.locked) body.push(h('div',{class:'oa-note'},icon('circle-alert'),h('span',{text:snap.lockReason||'Saved agents are locked.'})))
      else if(loaded && !snap.agents.length) body.push(h('div',{class:'oa-empty aiPopEmpty'},h('h3',{text:'No agents yet'}),h('span',{text:'Add an agent with your own key in Settings, AI agents.'}),
        btn('New agent','oa-btn--primary',()=>{ close(); openStudio('new') },{ic:'plus'})))
      for(const a of snap.agents) body.push(agentRow(a,s,chan))
      // Agents of other people in this channel (read-only, honest).
      const others=(s?.people||[]).filter(p=>p.ai && !p.ownAi && p.channel===s.channel)
      if(others.length) body.push(h('div',{class:'aiPopOthers'},h('div',{class:'aiPopSub',text:`Also in ${chan}`}),
        ...others.map(p=>h('div',{class:'aiPopOther'},h('span',{class:'aiMono aiRing','aria-hidden':'true',text:initial(base(p.name))}),h('span',{class:'aiPopName',text:p.name}),
          p.isRecording?h('span',{class:'oa-bug is-rec',text:'Hears'}):h('span',{class:'oa-bug is-plate',text:'AI'})))))
      const foot=h('div',{class:'aiPopFoot'},btn('Keys and instructions in Settings','oa-btn--quiet oa-btn--sm',()=>{ close(); openStudio() },{ic:'settings',id:'aiPopSettings'}))
      const focusedAgent=node.contains(document.activeElement)?document.activeElement.closest('[data-agent]')?.dataset.agent:null
      const focusedText=document.activeElement?.textContent
      node.replaceChildren(head,h('div',{class:'aiPopBody'},body),foot)
      if(focusedAgent){
        const row=node.querySelector(`[data-agent="${focusedAgent}"]`)
        ;([...(row?.querySelectorAll('button')||[])].find(b=>b.textContent===focusedText)||row?.querySelector('button'))?.focus()
      }
      place()
    }
    function agentRow(a,s,chan){
      const l=live.get(a.id), problem=problems.get(a.id), joining=busy.has(a.id)
      const row=h('div',{class:'aiPopRow','data-agent':a.id},
        h('span',{class:`aiMono t${tint(a.name)}`,'aria-hidden':'true',text:initial(a.name)}),
        h('div',{class:'aiPopText'},h('b',{class:'aiPopName',text:a.name}),h('span',{class:'aiPopState',text:l?statusText(l):joining?'Starting':providerLine(a)})),
        hearing(l)?h('span',{class:'oa-bug is-rec',text:'Hears'}):l?.mode==='local'?h('span',{class:'oa-bug is-plate',text:'Private'}):null)
      const acts=h('div',{class:'aiPopActs'})
      if(!l){
        const off=!s || joining || missingKey(a)
        acts.append(
          btn(`Join ${chan||'channel'}`,'oa-btn--primary oa-btn--sm aiSummon',()=>summon(a.id,'companion'),{disabled:off,title:missingKey(a)?'Add the API key in Settings first':`${nickOf(a)} joins as its own participant. Everyone sees it.`}),
          btn('Just me','oa-btn--sm aiLocal',()=>summon(a.id,'local'),{disabled:off,title:'Local Assistant: no extra participant. Answers come privately to you.'}))
        if(missingKey(a)) acts.append(h('span',{class:'oa-bug is-attn',text:'No key'}))
      }else{
        const paused=l.paused||'', speaking=l.state==='speaking'||l.state==='thinking'
        if(speaking) acts.append(btn('Stop','oa-btn--sm',()=>{ player.stop(a.id); control(a.id,'stop') },{ic:'speakerOff',title:'Stop speaking'}))
        if(/ is muted\.$/.test(paused)) acts.append(btn('Unmute','oa-btn--sm',()=>control(a.id,'unmute'),{ic:'mic'}))
        else if(/was moved by/.test(paused)) acts.append(btn('Return','oa-btn--sm',()=>control(a.id,'return'),{title:`Bring ${a.name} back to your channel`}))
        else if(paused) acts.append(btn('Resume','oa-btn--sm',()=>control(a.id,'resume'),{title:'Starts a new session budget; daily and monthly caps still apply'}))
        else if(l.voice && l.state!=='joining') acts.append(btn('Mute','oa-btn--sm',()=>control(a.id,'mute'),{ic:'mute',title:`${a.name} stops listening and speaking until unmuted`}))
        if(l.mode==='local') acts.append(btn('Open','oa-btn--sm',()=>{ close(); drawer.open(a.id) },{ic:'chat',title:'Private answers'}))
        // While a join waits, Dismiss cancels it.
        acts.append(btn(l.state==='joining'?'Cancel':'Dismiss','oa-btn--outline oa-btn--sm aiDismiss',()=>dismiss(a.id),{ic:l.state==='joining'?'close':'log-out'}))
        if(l.sessionUSD>0) acts.append(h('span',{class:'oa-hint oa-num',text:`${money(l.sessionUSD)} this session`}))
      }
      row.append(acts)
      if(problem && !l){
        const note=h('div',{class:'oa-note aiProblem',role:'alert'},icon('circle-alert'),h('div',null,h('span',{text:problem.message}),
          h('div',{class:'aiPopActs'},
            problem.suggestLocal?btn('Try Local Assistant','oa-btn--sm',()=>summon(a.id,'local'),{id:'aiTryLocal'}):null,
            problem.upgrade?btn('Upgrade identity','oa-btn--sm',()=>{ close(); openStudio(a.id,'#aiUpgradeTo') },{id:'aiUpgradeOffer'}):null,
            btn('Dismiss message','oa-btn--quiet oa-btn--sm',()=>{ problems.delete(a.id); paint() }))))
        row.append(note)
      }
      return row
    }
    addEventListener('resize',()=>place())
    return {open,close,paint,get node(){ return node }}
  })()
  async function summon(agentId,mode){
    problems.delete(agentId); busy.add(agentId); paint()
    const r=await call('summon',{agentId,mode})
    busy.delete(agentId)
    if(r?.error){
      const prev=problems.get(agentId), same=prev?.message===r.error
      problems.set(agentId,{message:r.error,suggestLocal:(!!r.suggestLocal || same && prev.suggestLocal) && mode!=='local',upgrade:!!r.upgrade || same && !!prev.upgrade})
    }
    else if(mode==='local') drawer.open(agentId)
    await refresh()
  }
  async function control(agentId,action,extra={}){
    const r=await call('control',{agentId,action,...extra})
    if(r?.error) warn(r.error)
    refreshSoon()
    return r
  }
  async function dismiss(agentId){
    player.stop(agentId)
    const r=await call('dismiss',{agentId})
    if(r?.error) warn(r.error)
    await refresh()
  }
  function openStudio(agentId,focus){
    openSettings()
    mountStudio()
    if(agentId==='new') startNew()
    else if(agentId) selectAgent(agentId)
    void refresh().then(()=>{ if(focus) { const n=studio.main.querySelector(focus); n?.scrollIntoView({block:'center'}); n?.focus() } })
  }

  // Header (#aiBtn, made here) and call strip (#callAiBtn, index.html) openers.
  const viewTools=document.querySelector('article .viewTools')
  if(viewTools && !$('aiBtn')){
    const b=h('button',{type:'button',id:'aiBtn','aria-haspopup':'dialog','aria-expanded':'false','aria-controls':'aiPop'})
    viewTools.insertBefore(b,$('call'))
  }
  for(const b of [$('aiBtn'),$('callAiBtn')].filter(Boolean)){
    glyph(b,'bot','AI agents: summon or dismiss')
    b.setAttribute('aria-haspopup','dialog'); b.setAttribute('aria-controls','aiPop'); b.setAttribute('aria-expanded','false')
    b.addEventListener('click',()=>{ if(popover.node.matches(':popover-open')) popover.close(); else void popover.open(b) })
  }

  // ---------- roster rows and stage tiles ----------
  const ownLive=p=>[...live.values()].find(l=>l.clientID===p.id && l.mode==='companion')
  function ownControls(p,cls){
    const l=ownLive(p)
    if(!l) return null
    const a=agentById(l.agentId)
    const name=a?.name||base(p.name)
    const paused=l.paused||''
    const box=h('div',{class:cls,role:'group','aria-label':`${name} controls`,'data-key':`${l.agentId}|${paused}`})
    const mk=(ic,label,fn)=>h('button',{type:'button',class:'aiCtl',title:label,'aria-label':label,on:{click:e=>{ e.stopPropagation(); fn() }}},icon(ic))
    box.append(mk('speakerOff',`Stop ${name} speaking`,()=>control(l.agentId,'stop')),
      / is muted\.$/.test(paused)?mk('mic',`Unmute ${name}`,()=>control(l.agentId,'unmute')):mk('mute',`Mute ${name}`,()=>control(l.agentId,'mute')),
      mk('log-out',`Dismiss ${name}`,()=>dismiss(l.agentId)))
    return box
  }
  // A participant row (tree) or member row: the AI identity bug, an outlined
  // avatar, and (own agents, tree only) Stop / Mute / Dismiss.
  function peer(node,p){
    if(!p?.ai || !node) return
    node.classList.add('aiPerson')
    node.querySelector(':scope>.avatar')?.classList.add('aiAvatar')
    const name=[...node.children].find(c=>c.tagName==='SPAN' && !c.classList.contains('avatar'))
    const bug=h('span',{class:'oa-bug is-plate aiBug',text:'AI',title:'AI agent'})
    if(name) name.after(bug); else node.append(bug)
    const label=node.getAttribute('aria-label')
    if(label && !/AI agent/.test(label)) node.setAttribute('aria-label',label+', AI agent'+(p.isRecording?', hears this channel':''))
    if(p.ownAi && node.parentElement?.classList.contains('voicePeer')){
      node.parentElement.classList.add('aiOwnPeer')
      const box=ownControls(p,'aiOwn')
      if(box) node.after(box)
    }
  }
  // A stage tile: Hears + AI bugs top-right, outlined avatar, sub-line, and
  // owner controls (own agents) on hover or focus.
  function tile(node,label,p){
    if(!p?.ai || !node) return
    node.classList.add('aiTile')
    node.querySelector(':scope>.avatar')?.classList.add('aiAvatar')
    node.append(h('div',{class:'aiTr'},p.isRecording?h('span',{class:'oa-bug is-rec',text:'Hears'}):null,h('span',{class:'oa-bug is-plate',text:'AI'})))
    const l=p.ownAi && ownLive(p), a=l && agentById(l.agentId)
    label?.append(h('span',{class:'aiTileSub',text:a?`Agent of ${ownerName()||'you'}, via ${viaName(a)}`:'AI agent'}))
    const box=p.ownAi?ownControls(p,'aiHud'):null
    if(box) node.append(box)
  }

  // ---------- tally rack + Settings nav bug ----------
  function update(){
    const s=state()
    recheckChyrons()
    let hears=false
    for(const l of live.values()) if(hearing(l)) hears=true
    tally.navBug('settingsTabAgents',hears?'Hears':null)
    if(!s){ tally.set('ai',null); return }
    const list=[]
    for(const p of s.people){
      if(!p.ai || p.channel!==s.channel || !p.isRecording) continue
      const n=base(p.name)||p.name, l=p.ownAi && ownLive(p), a=l && agentById(l.agentId)
      list.push({tone:'rec',icon:'bot',text:`${n} hears`,short:n,
        label:`${n} hears this channel. What it hears is sent to ${a?viaName(a):'an AI provider'}.`+(l?' Open its controls':' Open its user menu'),
        action:e=>l?void popover.open(e?.currentTarget,l.agentId):userMenu(p)})
    }
    for(const l of live.values()){
      if(l.mode!=='local' || !hearing(l)) continue
      const a=agentById(l.agentId), n=a?.name||'Assistant'
      list.push({tone:'rec',icon:'bot',text:`${n} hears`,short:n,label:`${n} hears this channel privately for you (Local Assistant). What it hears is sent to ${a?viaName(a):'an AI provider'}. Open it`,
        action:()=>drawer.open(l.agentId)})
    }
    tally.set('ai',list)
  }
  function userMenu(p){
    const n=$('tile'+p.id)||$('participant'+p.id)||$('member'+p.id)
    if(!n) return
    const r=n.getBoundingClientRect()
    n.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+12,clientY:r.top+12}))
  }

  // ---------- join / leave notice as a chyron (contract §7.3) ----------
  // Only a message from a participant that announces soundstage-ai/1 and
  // matches the notice pattern; the same text from anyone else stays a
  // normal message. Text is unchanged and copyable.
  // Both the §7.3 wording ("joined for <owner>.") and the older one
  // ("joined (owner: <owner>).") from earlier builds still in use.
  const JOIN=/^(.{1,40}?) joined (?:\(owner: [^)]{1,40}\)|for .{1,40}?)\.(?=\s)/u, LEAVE=/^.{1,40}? left\. It no longer hears this channel\.$/u
  const chyrons=new WeakMap()
  // A companion sends its notice right after it joins, sometimes before its
  // soundstage-ai/1 marker reaches the roster: such bodies wait (briefly) for
  // the next roster update instead of being judged once (`waiting`, above).
  const kindOf=(text,message)=>{
    const p=state()?.people.find(q=>q.id===message.from && q.name===message.author)
    if(!p) return undefined
    return p.ai && !message.own ? (JOIN.test(text)?'join':LEAVE.test(text)?'leave':null) : null
  }
  function recheckChyrons(){
    if(!waiting.length) return
    const now=Date.now()
    waiting=waiting.filter(w=>{
      if(!w.body.isConnected || now-w.at>15000) return false
      const kind=kindOf(w.text,w.message)
      if(kind===undefined || kind===null && now-w.at<4000) return true
      chyrons.set(w.message,kind)
      if(kind) chyron(w.body,w.text,kind)
      return false
    })
  }
  registerDecorator((body,{text,message})=>{
    if(!message || typeof text!=='string' || message.own) return
    let kind=chyrons.get(message)
    if(kind===undefined){
      kind=kindOf(text,message)
      // Only the notice shapes are worth waiting for.
      if(!kind && (JOIN.test(text) || LEAVE.test(text)) && waiting.length<20) waiting.push({body,text,message,at:Date.now()})
      if(kind) chyrons.set(message,kind)
    }
    if(kind) chyron(body,text,kind)
  })
  function chyron(body,text,kind){
    // A verified notice is never an @mention (amber = needs you; nothing
    // does): unwrap the owner's-name marks and clear the flag app.js reads
    // right after the decorators (body.mentioned), and the row class when the
    // notice was upgraded later (recheckChyrons). Re-renders run this again.
    for(const m of body.querySelectorAll('.richMention')) m.replaceWith(...m.childNodes)
    body.mentioned=false
    body.closest('.message')?.classList.remove('mentioned')
    if(body.classList.contains('aiChyron')) return
    body.normalize()
    body.classList.add('aiChyron','oa-chyron')
    if(kind==='leave') body.classList.add('is-neutral')
    // Bold lead sentence. The renderer may have split it, so move whole
    // leading nodes into <b> and split the text node that crosses the end of
    // the sentence.
    const m=JOIN.exec(text) || /^[^.]+\./.exec(text)
    if(!m || !body.textContent.startsWith(m[0])) return
    const b=document.createElement('b')
    let left=m[0].length
    while(left>0 && body.firstChild){
      const n=body.firstChild, len=n.textContent.length
      if(len<=left){ b.append(n); left-=len; continue }
      if(n.nodeType!==3) break     // never cut inside an element
      n.splitText(left); b.append(n); left=0
    }
    body.prepend(b)
  }

  // =====================================================================
  // Local Assistant: private drawer + playback
  // =====================================================================
  const drawer=(()=>{
    const node=h('section',{id:'aiDrawer',class:'aiDrawer',role:'dialog','aria-label':'Local Assistant',popover:'manual'})
    document.body.append(node)
    let agent=null, built=null
    const parts={}
    function open(id){
      agent=id; built=null
      if(!node.matches(':popover-open')) node.showPopover()
      paint()
      parts.text?.focus()
    }
    function close(){ if(node.matches(':popover-open')) node.hidePopover(); agent=null; built=null; node.replaceChildren(); holdOff() }
    function build(){
      const a=agentById(agent), name=a?.name||'Assistant'
      built=agent
      parts.status=h('span',{class:'aiDrawerState',role:'status'})
      parts.log=h('div',{class:'aiLog',role:'log','aria-live':'polite','aria-label':`${name}, private answers`})
      parts.text=h('input',{type:'text',id:'aiAskText',maxlength:'2000',autocomplete:'off',spellcheck:'true',placeholder:`Ask ${name} privately`})
      const send=btn('Ask','oa-btn--sm',()=>ask(),{ic:'send',id:'aiAskSend'})
      parts.text.addEventListener('keydown',e=>{ if(e.key==='Enter' && !e.isComposing){ e.preventDefault(); ask() } })
      parts.hold=h('button',{type:'button',class:'oa-btn oa-btn--sm aiHold',id:'aiHold','aria-pressed':'false'},icon('mic'),h('span',{text:'Hold to ask'}))
      parts.hold.addEventListener('pointerdown',e=>{ if(e.button===0){ parts.hold.setPointerCapture?.(e.pointerId); hold(agent,true) } })
      for(const ev of ['pointerup','pointercancel','lostpointercapture']) parts.hold.addEventListener(ev,()=>hold(agent,false))
      parts.hold.addEventListener('keydown',e=>{ if((e.key===' '||e.key==='Enter') && !e.repeat){ e.preventDefault(); hold(agent,true) } })
      parts.hold.addEventListener('keyup',e=>{ if(e.key===' '||e.key==='Enter') hold(agent,false) })
      parts.holdHint=h('div',{class:'oa-hint'})
      parts.dismiss=btn('Dismiss','oa-btn--quiet oa-btn--sm',()=>dismiss(agent),{ic:'log-out'})
      node.replaceChildren(
        h('div',{class:'aiDrawerHead'},h('span',{class:`aiMono t${tint(name)}`,'aria-hidden':'true',text:initial(name)}),
          h('div',{class:'aiDrawerTitle'},h('b',{text:name}),h('span',{class:'oa-hint',text:'Local Assistant. Only you see and hear this.'})),
          h('button',{type:'button',class:'oa-icbtn',title:'Close (the assistant stays)','aria-label':'Close',on:{click:()=>close()}},icon('close'))),
        h('div',{class:'aiDrawerBar'},parts.status,parts.dismiss),
        parts.log,
        h('div',{class:'aiAskRow'},parts.text,send),
        h('div',{class:'aiAskRow'},parts.hold,parts.holdHint))
      for(const row of lines.get(agent)||[]) parts.log.append(row.node)
      parts.log.scrollTop=parts.log.scrollHeight
    }
    function paint(){
      if(!agent || !node.matches(':popover-open')) return
      if(!live.has(agent) && !lines.has(agent)) return close()
      if(built!==agent) build()
      const l=live.get(agent), a=agentById(agent)
      setText(parts.status,l?statusText(l):'Dismissed')
      parts.hold.hidden=!(l?.voice && a?.triggers?.pushToAsk)
      const code=askKeys()[agent]
      setText(parts.holdHint,parts.hold.hidden?'':code?`Or hold ${keyName(code)}. Your microphone must be on; your channel still hears you.`:'Your microphone must be on; your channel still hears you.')
      parts.dismiss.hidden=!l
      parts.text.disabled=!l
      for(const row of lines.get(agent)||[]) row.paint?.()
    }
    async function ask(){
      const text=parts.text.value.trim()
      if(!text || !agent) return
      parts.text.value=''
      const r=await call('ask',{agentId:agent,text})
      if(r?.error) warn(r.error)
    }
    // Transcript rows: final lines replace the streaming draft; the agent's
    // final lines offer "Post to #<channel>" (sent as you, labelled [AI]).
    function transcript(t){
      const id=t.agentId
      if(!live.get(id) || live.get(id).mode!=='local') return
      const list=lines.get(id) || []; lines.set(id,list)
      const name=agentById(id)?.name||'Assistant'
      const who=t.who==='agent'?name:(t.who===base(ownerName())||t.who===ownerName()?'You':t.who)
      let row=list.at(-1)
      if(row?.pending && t.who==='agent'){
        if(t.final){ row.pending=false; row.line=t.line; setText(row.body,t.text); row.finish() }
        else setText(row.body,row.body.textContent+t.text)
      }else if(t.who==='agent' && !t.final){
        row=makeRow(who,t.text,true,id,null); list.push(row)
      }else if(t.final){
        row=makeRow(who,t.text,false,id,t.who==='agent'?t.line:null); list.push(row)
      }else return
      while(list.length>200) list.shift().node.remove()
      if(built===id && row && !row.node.isConnected){ parts.log.append(row.node) }
      if(built===id) parts.log.scrollTop=parts.log.scrollHeight
    }
    function makeRow(who,text,pending,agentId,line){
      const body=h('p',{class:'aiLine',text})
      const node=h('div',{class:'aiMsg'+(who==='You'?' is-you':'')},h('b',{class:'aiWho',text:who}),body)
      const row={node,body,pending,line}
      row.finish=()=>{
        if(row.line==null || node.querySelector('.aiPost')) return
        const post=btn('','oa-btn--quiet oa-btn--sm aiPost',async()=>{
          post.disabled=true
          const r=await control(agentId,'post',{line:row.line})
          if(r?.error){ post.disabled=false; return }
          setText(post.lastChild,`Posted to #${channelName()}`)
        },{ic:'send'})
        post.append(h('span',{text:`Post to #${channelName()||'channel'}`}))
        node.append(post)
        row.paint=()=>{ if(!post.disabled) setText(post.lastChild,`Post to #${channelName()||'channel'}`) }
      }
      if(!pending) row.finish()
      return row
    }
    return {open,close,paint,transcript,get agent(){ return agent }}
  })()

  // Push-to-Ask: on-screen hold button and the optional per-agent key.
  const held=new Set()
  function hold(agentId,down){
    if(!agentId) return
    if(down===held.has(agentId)) return
    if(down){ held.add(agentId); player.stop(agentId) } else held.delete(agentId)
    drawer.paint()
    const b=$('aiHold'); if(b && drawer.agent===agentId) b.setAttribute('aria-pressed',String(down))
    void call('ask',{agentId,hold:down}).then(r=>{ if(r?.error && down){ held.delete(agentId); warn(r.error) } })
  }
  function holdOff(){ for(const id of [...held]) hold(id,false) }
  function askKeys(){ try { const v=JSON.parse(localStorage.getItem(ASK_STORE)||'{}'); return v && typeof v==='object' && !Array.isArray(v)?v:{} } catch { return {} } }
  function saveAskKeys(v){
    const clean=Object.fromEntries(Object.entries(v).filter(([k,c])=>/^a_[0-9a-f]{16}$/.test(k) && /^[A-Za-z0-9]{1,24}$/.test(c)).slice(0,64))
    if(Object.keys(clean).length) localStorage.setItem(ASK_STORE,JSON.stringify(clean)); else localStorage.removeItem(ASK_STORE)
  }
  const keyName=code=>String(code).replace(/^Key/,'').replace(/^Digit/,'').replace(/^(Control|Shift|Alt|Meta)(Left|Right)$/,'$2 $1').replace(/^Numpad/,'Numpad ')
  const editable=t=>t instanceof Element && (t.closest('input,textarea,select,[contenteditable=""],[contenteditable=true]'))
  addEventListener('keydown',e=>{
    if(e.repeat || editable(e.target) || document.querySelector('dialog[open]')) return
    const keys=askKeys()
    for(const [id,code] of Object.entries(keys)){
      const l=live.get(id)
      if(code===e.code && l?.voice){ e.preventDefault(); hold(id,true) }
    }
  })
  addEventListener('keyup',e=>{ for(const [id,code] of Object.entries(askKeys())) if(code===e.code && held.has(id)) hold(id,false) })
  addEventListener('blur',()=>holdOff())

  // Local Assistant voice: Opus frames from main, decoded here (WebCodecs,
  // 48 kHz mono) and played on the voice context's chosen speakers. Never
  // into the microphone path or the recorder mix; silent while deafened or
  // while speakers are unavailable.
  const player=(()=>{
    const players=new Map()
    let watch=0
    function make(id,ctx){
      const p={ctx,next:0,ts:0,sources:new Set(),gain:ctx.createGain()}
      p.gain.connect(ctx.destination)
      p.dec=new AudioDecoder({output:frame=>{
        try {
          const v=voice()
          if(!v || v.deaf || v.closed || v.ctx!==ctx || !output.ready || players.get(id)!==p) return
          const buf=ctx.createBuffer(1,frame.numberOfFrames,frame.sampleRate)
          frame.copyTo(buf.getChannelData(0),{planeIndex:0,format:'f32-planar'})
          if(p.next<ctx.currentTime) p.next=ctx.currentTime+0.06
          if(p.next-ctx.currentTime>90) return
          const src=ctx.createBufferSource()
          src.buffer=buf; src.connect(p.gain); src.start(p.next)
          p.next+=buf.duration
          p.sources.add(src); src.onended=()=>p.sources.delete(src)
          if(!watch) watch=setInterval(check,200)
        } finally { frame.close() }
      },error:()=>stop(id)})
      p.dec.configure({codec:'opus',sampleRate:48000,numberOfChannels:1})
      players.set(id,p)
      return p
    }
    function frame(value){
      const id=value?.agentId
      if(typeof id!=='string') return
      if(value.end) return
      const v=voice(), bytes=value.data
      if(!v || v.deaf || v.closed || !v.ctx || !output.ready || !(bytes?.byteLength>0) || typeof AudioDecoder!=='function') return stop(id)
      let p=players.get(id)
      if(p && p.ctx!==v.ctx){ stop(id); p=null }
      p??=make(id,v.ctx)
      if(p.dec.state!=='configured') return
      p.dec.decode(new EncodedAudioChunk({type:'key',timestamp:p.ts,data:bytes}))
      p.ts+=20000
    }
    function stop(id){
      const p=players.get(id)
      if(!p) return
      players.delete(id)
      for(const s of p.sources) try { s.stop() } catch {}
      p.sources.clear()
      try { if(p.dec.state!=='closed') p.dec.close() } catch {}
      try { p.gain.disconnect() } catch {}
    }
    // Deafen, speakers lost, voice context replaced or closed: stop at once.
    function check(){
      const v=voice()
      for(const [id,p] of players) if(!v || v.deaf || v.closed || v.ctx!==p.ctx || !output.ready) stop(id)
      if(!players.size){ clearInterval(watch); watch=0 }
    }
    return {frame,stop,stopAll:()=>{ for(const id of [...players.keys()]) stop(id) },get count(){ return players.size }}
  })()

  // ---------- lifecycle ----------
  function reset(){
    popover.close(); drawer.close(); holdOff(); player.stopAll()
    problems.clear(); busy.clear(); lines.clear()
    for(const l of live.values()) if(l.mode==='local') l.recording=false
    update()
  }
  mountStudio()
  return {peer,tile,update,reset,open:(from,id)=>popover.open(from,id),refresh}
}
