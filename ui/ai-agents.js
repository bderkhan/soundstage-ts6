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
import {icon,glyph,retarget} from './icons.js'
import {tally} from './tally.js'
import {output} from './output.js'
import {registerDecorator} from './rich-message.js'
import {ptt} from './diagnostics.js'
// [lane-ai-v2] the cascading AI menu, its dialog, and the Pause/Play key.
import {registerMenuSection,openPersonMenu,openSectionMenu,closeMenus,promptText} from './moderation.js'
import {hotkeys} from './hotkeys.js'
import {tip} from './tooltip.js'

// Saved keys (credentials) by provider. OpenRouter Realtime, Azure OpenAI and
// any other wss:// realtime address are 'compat' keys with a realtimeURL.
const PROVIDERS=['openai','google','xai','elevenlabs','anthropic','cartesia','spicyapi','compat']
const PROVIDER_NAME={openai:'OpenAI',google:'Google Gemini',xai:'xAI Grok',elevenlabs:'ElevenLabs',anthropic:'Anthropic Claude',cartesia:'Cartesia',spicyapi:'SpicyAPI',compat:'Custom (OpenAI-compatible)'}
// The provider name as the engine writes it into the join notice (NAMES in
// ai-providers/endpoints.mjs, "The" lowered mid-sentence).
const WIRE_NAME={openai:'OpenAI',google:'Google',xai:'xAI',elevenlabs:'ElevenLabs',anthropic:'Anthropic',cartesia:'Cartesia',spicyapi:'SpicyAPI',compat:'a custom address','custom-realtime':'a custom address'}
// Realtime voice engines (agent.voice.provider), 2026+ (ai-agents-v2-027 §4
// Option B): OpenAI Realtime, Gemini Live, xAI Grok Voice, ElevenLabs
// Realtime (no hosted agent), SpicyAPI live calls, and 'custom-realtime' (a
// compat key's wss:// address speaking the OpenAI Realtime or Gemini Live protocol).
const REALTIME=['openai','google','xai','elevenlabs','spicyapi','custom-realtime']
const VOICE_NAME={openai:'OpenAI Realtime',google:'Google Gemini Live',xai:'xAI Grok Voice',elevenlabs:'ElevenLabs Realtime',spicyapi:'SpicyAPI Live','custom-realtime':'Custom realtime'}
const TEXT_KINDS=['openai','google','xai','anthropic','spicyapi','compat'], STT_KINDS=['elevenlabs','openai','cartesia','spicyapi','compat'], TTS_KINDS=['elevenlabs','openai','cartesia','spicyapi','compat']
// Shown when an agent leaves its model empty (the engine fills the same; no
// gpt-4o anything: those shut down in January 2027).
const DEFAULT_MODEL={text:{openai:'gpt-6-luna',xai:'grok-4.7',anthropic:'claude-haiku-5-5',spicyapi:'spicy-companion-1'},
  realtime:{openai:'gpt-realtime-2.1-mini',google:'gemini-4-live',xai:'grok-voice-latest',elevenlabs:'eleven_realtime_v1_mini',spicyapi:'spicy-live-2'},tts:{spicyapi:'spicy-voice-3-flash'},voice:{openai:'marin',xai:'eve',spicyapi:'Bella Bright'}}
// SpicyAPI preset voices (Spicy Voice 3 and spicy-live-2) until the live list loads.
const SPICY_VOICES=['Bella Bright','Sarah','Laura','Alice','Matilda','Jessica','Lily','River','Roger','Charlie','George','Callum','Harry','Liam','Will','Eric Smooth','Chris','Brian','Daniel','Adam','Bill']
// Rows a voice list draws at once (Gemini has thousands; the search box
// reaches the rest), and how long a loaded list counts as current (ms).
const VOICE_ROWS=300, VOICES_FRESH=600000
// Settings -> AI agents, Voice engine: one row per preset (design §7).
const PRESETS=[
  {id:'openai',name:'OpenAI',provider:'openai'},
  {id:'google',name:'Google Gemini Live',provider:'google'},
  {id:'xai',name:'xAI Grok Voice',provider:'xai'},
  {id:'elevenlabs',name:'ElevenLabs Realtime',provider:'elevenlabs'},
  {id:'spicyapi',name:'SpicyAPI Live',provider:'spicyapi',hint:'Companion live calls'},
  {id:'openrouter',name:'OpenRouter Realtime',provider:'custom-realtime',preset:'openrouter',hint:'Many providers, one key'},
  {id:'azure',name:'Azure OpenAI',provider:'custom-realtime',preset:'azure',hint:'Your Azure resource'},
  {id:'custom',name:'Custom realtime',provider:'custom-realtime',preset:'custom',hint:'Your own wss:// address'},
  {id:'pipeline',name:'Pipeline',provider:'pipeline',hint:'Any text model, with speech'},
]
// One line per key in the menu's API key list (design §4.5).
const KEY_LINE={openai:'OpenAI · Realtime and GPT-Live',google:'Google Gemini Live',xai:'xAI Grok Voice',elevenlabs:'ElevenLabs Realtime',spicyapi:'SpicyAPI · Live calls, voice and chat',
  openrouter:'OpenRouter Realtime · many providers',azure:'Azure OpenAI Realtime',custom:'Custom realtime address (wss://)'}
// Preset realtime addresses for compat keys (the user still pastes the key).
// Same values as the engine's REALTIME_PRESETS (ai-providers/compat.mjs);
// Azure's <resource> must be replaced by the user (the engine refuses it as is).
const COMPAT_PRESET={openrouter:{label:'OpenRouter',baseURL:'https://openrouter.ai/api/v1',realtimeURL:'wss://openrouter.ai/api/alpha/realtime',protocol:'openai-realtime',authStyle:'bearer',sampleRate:24000},
  azure:{label:'Azure OpenAI',baseURL:'https://<resource>.openai.azure.com/openai/v1',realtimeURL:'wss://<resource>.openai.azure.com/openai/v1/realtime',protocol:'openai-realtime',authStyle:'header',authName:'api-key',sampleRate:24000}}
// Playback jitter cushion (s) for AI voices in the channel (people start at 60 ms); a reply is never in a hurry.
const AI_CUSHION=0.16
const OPENAI_VOICES=['marin','cedar','alloy','ash','ballad','coral','echo','sage','shimmer','verse']
// Voice IDs, or preset names with single inner spaces (SpicyAPI "Bella Bright").
const MODEL_ID=/^[\w.:/@+-]{1,128}$/, VOICE_ID=/^(?=.{1,64}$)[\w.-]+(?: [\w.-]+)*$/
// Paused, needs you (amber): the engine's pause reasons that are not yours
// (alpha.12: filtered by the provider's content filter, balance too low, key
// or model refused, offline after its retries ran out).
const HELD=['budget','limit','moved','error','filtered','balance','key','model','offline']
// Answers (design Answers B, owner 2026-12-21): no length limit by default.
const ANSWERS_TEXT={full:'No limit',groupShort:'Short in groups',short:'Always short'}
// Hands-free "Hang up after quiet" (minutes; 0 = Never, the owner's default).
const QUIET_TEXT=[[2,'2 min'],[5,'5 min'],[15,'15 min'],[0,'Never']]
// Provider dashboards for "balance too low" (verified hosts only).
const DASHBOARD={spicyapi:'https://www.spicyapi.com/dashboard/'}
// "A. B." from parts that may already end in a full stop (never "..").
const sentence=(...parts)=>parts.filter(Boolean).map(p=>String(p).trim().replace(/[.\s]+$/,'')).filter(Boolean).join('. ')+'.'
const TREAT_STORE='soundstage.aiTreatAsBot.v1'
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

export function createAiAgents({api,warn,state,voice,openSettings,whisperKey=()=>'',askLink=null}){
  const $=id=>document.getElementById(id)
  const call=(op,arg)=>api?.ai ? api.ai(op,arg).catch(()=>({error:'AI agent action failed. Nothing was changed.'})) : Promise.resolve({error:'Unavailable'})
  // ---------- model ----------
  let snap={storage:null,reason:null,locked:false,lockReason:null,agents:[],credentials:[],globalLimits:{monthlyUSD:null,maxCompanions:3},monthUSD:0,max:{instructions:MAX_INSTRUCTIONS},live:[]}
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

  // ---------- AI Agents v2 state (design-ai-v2-027 §3) ----------
  // The runtime's pause reason: {why:'owner'|'empty'|'budget'|'limit'|
  // 'moved'|'error', since, message, by?} (engine v2), or the 026 message
  // string, read as well as it can be.
  function pauseOf(l){
    const p=l?.paused
    if(p && typeof p==='object') return {why:String(p.why||'owner'),message:String(p.message||''),by:p.by?String(p.by):'',since:p.since,
      report:!!p.report,reported:!!p.reported,details:typeof p.details==='string'?p.details:''}
    if(typeof p==='string' && p){
      const why=/moved by/i.test(p)?'moved':/session (time )?limit|minutes/i.test(p)?'limit':/budget|limit|spend|\$/i.test(p)?'budget':/error|stopped answering|failed|did ?n.t accept/i.test(p)?'error':'owner'
      return {why,message:p,by:/moved by (.+?)(?:\.|$)/i.exec(p)?.[1] ?? ''}
    }
    return l?.state==='paused'?{why:'owner',message:String(l.message||''),by:''}:null
  }
  // live | speaking | paused | held | switching (+ why), from a live summary.
  function viewOf(l){
    if(!l) return null
    if(l.state==='switching' || l.state==='reconnecting' || l.switching) return {state:'switching',retry:l.state==='reconnecting',attempt:l.attempt ?? l.retry?.attempt ?? null,of:l.of ?? l.retry?.of ?? null,to:l.switching?.model || l.switchingTo || ''}
    if(l.state==='joining') return {state:'switching',joining:true}
    const p=pauseOf(l)
    if(p) return HELD.includes(p.why)?{state:'held',why:p.why,p}:{state:'paused',why:p.why,p}
    if(l.state==='error') return {state:'held',why:'error',p:{why:'error',message:String(l.message||''),by:''}}
    if(l.state==='speaking') return {state:'speaking'}
    return {state:'live'}
  }
  // Held by the daily limit (the one "Raise limit" can lift), not session/month.
  const dailyHeld=v=>v?.why==='budget' && (!v.p?.message || /daily|today/i.test(v.p.message))
  const HELD_TAIL={budget:'Limit',limit:'Time limit',moved:'Moved',error:'Error',filtered:'Filtered',balance:'Balance',key:'Key',model:'Model',offline:'Offline'}
  // The reason in full (People sub-line, tile note, titles; contract §3.2).
  function heldReason(v,a){
    if(v.why==='budget') return dailyHeld(v) ? "Today's limit reached" : v.p.message
    if(v.why==='limit') return 'Session time limit reached'
    if(v.why==='moved') return v.p?.by?`Moved by ${v.p.by}`:'Moved to another channel'
    return v.p?.message || `${providerName(a)} stopped answering`
  }
  // The provider as people know it ("OpenAI", "Google"), for this agent's voice.
  function providerName(a){
    const vp=a?.voice?.provider
    if(a?.mode==='text' || vp==='pipeline') { const c=credById(a?.text?.credentialId); return c?(c.provider==='compat'?c.label||'Custom address':WIRE_NAME[c.provider]):'Pipeline' }
    if(vp==='custom-realtime'){ const c=credById(a.voice.credentialId); return c?.label || 'Custom realtime' }
    return WIRE_NAME[vp] || 'the AI provider'
  }
  const modelOf=a=>{
    if(!a) return ''
    if(a.mode==='text' || a.voice?.provider==='pipeline') return a.text?.model || DEFAULT_MODEL.text[credById(a.text?.credentialId)?.provider] || ''
    return a.voice?.model || DEFAULT_MODEL.realtime[a.voice?.provider] || ''
  }
  const voiceOf=a=>a?.voice?.provider==='pipeline'?(a.voice?.tts?.voice||''):(a?.voice?.voice || DEFAULT_MODEL.voice[a?.voice?.provider] || '')
  const cap=s=>String(s||'').replace(/^./,c=>c.toUpperCase())
  // A compat key with a realtime address drives 'custom-realtime'; which preset.
  const keyKind=c=>!c?null:c.provider==='compat'?(c.realtimeURL || c.protocol?'custom-realtime':'compat'):c.provider
  const compatPreset=c=>c?.preset && KEY_LINE[c.preset] ? c.preset : /openrouter\.ai/i.test(c?.realtimeURL||'')?'openrouter':/\.openai\.azure\.com/i.test(c?.realtimeURL||'')?'azure':'custom'
  const voiceCapable=c=>REALTIME.includes(keyKind(c))
  // Group chat settings, with the owner's defaults: provider gate, finish
  // its answer, 4 s follow-up, adaptive 1:1, short answers. The engine stores
  // groupGate / followUpSec / groupMode ('adaptive'|'always') on the agent;
  // the draft keeps them together in d.group (UI only).
  function groupOf(a){
    const g=a?.group && typeof a.group==='object'?a.group:{}
    const sec=Number.isFinite(g.followUpSec)?g.followUpSec:Number.isFinite(a?.followUpSec)?a.followUpSec:4
    const adaptive=g.adaptive ?? (a?.groupMode?a.groupMode!=='always':a?.adaptive)
    return {gate:(g.gate ?? a?.groupGate)==='hybrid'?'hybrid':'provider',bargeIn:(g.bargeIn ?? a?.bargeIn)==='anyone'?'anyone':'finish',
      followUpSec:Math.max(0,Math.min(8,Math.round(sec*2)/2)),adaptive:adaptive!==false,shortReplies:(g.shortReplies ?? a?.shortReplies)!==false}
  }
  const onEmptyOf=a=>(a?.onEmpty==='pause'?'pause':'leave')
  // Listens to: its name (local wake word) | Push-to-Ask only | everything.
  const listenOf=a=>{ const t=a?.triggers||{}; return t.open?'open':(t.wakeWord||'').trim()?'name':'ptt' }
  const LISTEN_TEXT={name:'Its name',ptt:'Push-to-Ask',open:'Hands-free'}
  const WHO_TEXT={everyone:'Everyone here',owner:'Only me',allowlist:'Chosen people'}
  const MODE_TEXT={'voice+text':'Voice and text',voice:'Voice only',text:'Text only'}
  // Spend today for one agent (engine usage ledger).
  const todayUSD=id=>+(agentById(id)?.usage?.todayUSD ?? 0) || 0
  // "Raise limit": $1 above the higher of the limit and today's spend (QA L2: a
  // limit far below the spend was raised to a value still below it).
  const raisedDaily=a=>Math.round((Math.max(+a?.limits?.dailyUSD||0,todayUSD(a?.id))+1)*100)/100
  // A date-only string ("2027-06-01") is a calendar day: shown as-is (UTC),
  // not shifted into the previous day west of Greenwich.
  const dateText=v=>{
    const dayOnly=typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    const t=typeof v==='number'?(v<1e12?v*1000:v):Date.parse(v)
    return Number.isFinite(t)?new Date(t).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',...(dayOnly?{timeZone:'UTC'}:{})}):''
  }

  // "Treat as bot" (design §8.2): UIDs your agents never count as listening.
  // On this PC only: the engine stores the list (state().bots, used by its
  // presence count) and this page keeps a copy in localStorage, so the
  // choice survives an engine without the list and is pushed back to one
  // that lost it.
  const UID_RE=/^[A-Za-z0-9+/=_-]{8,64}$/
  function localBots(){ try { const v=JSON.parse(localStorage.getItem(TREAT_STORE)||'[]'); return new Set(Array.isArray(v)?v.filter(u=>typeof u==='string' && UID_RE.test(u)).slice(0,256):[]) } catch { return new Set() } }
  function saveLocalBots(set){ if(set.size) localStorage.setItem(TREAT_STORE,JSON.stringify([...set].slice(0,256))); else localStorage.removeItem(TREAT_STORE) }
  const treated=()=>Array.isArray(snap.bots)?new Set(snap.bots.filter(u=>typeof u==='string')):localBots()
  async function setTreated(uid,on){
    const set=localBots()
    if(on) set.add(uid); else set.delete(uid)
    saveLocalBots(set)
    const r=await call('control',{action:'treatAsBot',uid,on})
    if(Array.isArray(r?.bots)) snap.bots=r.bots
    else if(r?.error && r.error!=='Unavailable') warn(r.error)
    paint()
  }
  // After each snapshot: mirror the engine's list here, and hand the engine
  // any UID only this page still has (once per UID per run).
  const botsPushed=new Set()
  function syncTreated(){
    if(!Array.isArray(snap.bots)) return
    const mine=localBots(), theirs=new Set(snap.bots)
    let changed=false
    for(const u of theirs) if(UID_RE.test(u) && !mine.has(u)){ mine.add(u); changed=true }
    if(changed) saveLocalBots(mine)
    for(const u of mine) if(!theirs.has(u) && !botsPushed.has(u)){
      botsPushed.add(u)
      void call('control',{action:'treatAsBot',uid:u,on:true}).then(r=>{ if(Array.isArray(r?.bots)){ snap.bots=r.bots; paint() } })
    }
  }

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
    if(snap.agents.length) syncTreated()
    watchHeld()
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
        const was=live.get(id)
        live.delete(id); player.stop(id); lines.delete(id)
        // Its held toast ("Nova paused: today's limit") leaves with it.
        heldSeen.delete(id); toasts.drop('held-'+id)
        // Nobody was listening (design §5): no error, an Add back toast once
        // you listen again. Other dismissals keep their message.
        const empty=value.why==='empty' || value.reason==='empty' || /no one listening|nobody (in voice )?was listening/i.test(value.message||'')
        if(empty && was) leftEmpty(id,was)
        else if(value.message) warn(value.message)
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
          // alpha.12: the reconnect try (A1) and the running answer's start.
          l.attempt=value.state==='reconnecting'?value.attempt ?? null:null
          l.of=value.state==='reconnecting'?value.of ?? null:null
          if(value.state==='speaking'){ if(value.answerSince) { l.answerSince=value.answerSince; l.answerUSD=0 } }
          else l.answerSince=null
          // Engine v2 sends the structured reason; the 026 engine a message.
          if(value.state==='paused') { l.paused=value.paused ?? (value.message||l.paused||'Paused'); l.recording=false }
          else if(['live','listening','thinking','speaking'].includes(value.state)) l.paused=null
          l.switching=value.state==='switching'?(value.switching ?? {model:value.model ?? '',provider:value.provider ?? ''}):null
        }
        if(value.bargeIn) player.stop(id)
        watchHeld()
      }
      paint(); refreshSoon(); return
    }
    // A one-off notice for the owner (alpha.12): a fresh start after the
    // content filter refused the earlier conversation (A4), or a call the
    // filter ended (mid-call). Only this PC's page gets it.
    if(kind==='notice') return notice(id,value)
    if(kind==='usage'){
      const l=live.get(id); if(l){ l.sessionUSD=value.usd; if(Number.isFinite(value.answerUSD)) l.answerUSD=value.answerUSD }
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
    if(a.voice?.provider==='custom-realtime'){ const c=credById(a.voice.credentialId); return c?`${c.label}, realtime`:'Custom realtime' }
    return VOICE_NAME[a.voice?.provider] || 'Voice'
  }
  // The provider the engine names in the join notice (ai-runtime summonCompanion).
  // Custom addresses are never named by URL (design §5.4).
  function wireProvider(a){
    const p=a.mode==='text' || a.voice?.provider==='pipeline' ? credById(a.text?.credentialId)?.provider : a.voice?.provider
    return WIRE_NAME[p] || 'the AI provider'
  }
  // A sentence of who receives the audio, for tooltips and the tile sub-line.
  function viaName(a){
    const p=a.mode==='text' || a.voice?.provider==='pipeline' ? credById(a.text?.credentialId)?.provider : a.voice?.provider
    return p==='compat' || p==='custom-realtime'?'a custom address':WIRE_NAME[p] || 'an AI provider'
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
    // Starts a sentence: "you" (the preview's owner) becomes "You".
    const Owner=owner.charAt(0).toUpperCase()+owner.slice(1)
    if(a.mode!=='text') return [lead,` What it hears in this channel is sent to ${provider} while it is here. ${askClause(n,Owner,t)} ${Owner} can dismiss it at any time.`]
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
      case 'paused': {
        const v=viewOf(l)
        if(v?.state==='held') return `Paused: ${heldReason(v,agentById(l.agentId))}`
        return v?.why==='empty'?'Paused · nobody is listening':'Paused · costs nothing'
      }
      case 'switching': return l.switching?.model?`Switching to ${l.switching.model}`:'Switching'
      case 'reconnecting': return l.attempt?`Reconnecting, ${l.attempt} of ${l.of||3}`:'Reconnecting'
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
    installLeaveGuard()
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
  // (or after it left), and engine states change without a roster render:
  // bring the rendered rows and tiles in step (attributes and tails, in place).
  function rosterControls(){
    const s=state()
    if(!s) return
    for(const p of s.people){
      if(!p.ai){ if(p.id!==s.self) for(const n of [$('participant'+p.id),$('member'+p.id)]) if(n) markBot(n,p); continue }
      for(const n of [$('participant'+p.id),$('member'+p.id)]) if(n) decorateRow(n,p)
      const t=$('tile'+p.id)
      if(t) decorateTile(t,p)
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
    // Changed elsewhere (the right-click menu): an editor without edits of its
    // own starts over from what is saved, or the next Save would undo it.
    const kept=agentById(studio.built), was=kept && studio.drafts.get(kept.id)
    if(kept && kept.updatedAt!==studio.builtAt && !studio.saving && !(was && edited(kept.id,was))){ studio.drafts.delete(kept.id); studio.built=null }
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
    const sentence=h('p',{class:'aiProviders',text:'OpenAI, Google Gemini, xAI Grok, ElevenLabs, Anthropic Claude, SpicyAPI, Cartesia, OpenRouter, Azure OpenAI, or any OpenAI-compatible address (Ollama, LM Studio).'})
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
    if(id===studio.selected && studio.view==='agent') return
    if(!leave(()=>selectAgent(id))) return
    keepDraft()
    studio.view='agent'; studio.selected=id; studio.built=null
    paintStudio()
  }
  function startNew(){
    if(!leave(()=>startNew())) return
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
    // The voice key: OpenAI when there is one (the owner's default), else
    // the first key that can talk (Gemini Live, Grok Voice, a wss:// address).
    const voiceCred=snap.credentials.find(c=>c.provider==='openai') ?? snap.credentials.find(voiceCapable)
    const voiceKey=voiceCred?.id ?? null, voiceProv=voiceCred?keyKind(voiceCred):'openai'
    // Owner direction (2026-12-19): a new agent hears everyone in the channel
    // and talks back like ChatGPT Voice (Who it listens to: Everyone here;
    // Listens to: Everything). Its name / Push-to-Ask stay one click away;
    // saved agents keep what they had (fromAgent). Choosing "Its name" later
    // turns the wake word on and it follows the name (wakeAuto).
    return {id:undefined,name:'',nickFormat:'suffix',mode:voiceKey?'voice':'text',
      text:{credentialId:firstOf(TEXT_KINDS),model:'',api:'responses'},
      voice:{provider:voiceProv,credentialId:voiceKey,model:'',voice:'',stt:{credentialId:voiceCred?.provider==='openai'?voiceKey:firstOf(STT_KINDS),model:''},tts:{credentialId:null,voice:'',model:''}},
      // Owner (2026-12-21): answers have no length limit, Hands-free never
      // hangs up by itself, and no limit is set until you set one (null).
      instructions:'',answers:'full',quietHangup:0,triggers:{mention:true,wakeWord:'',pushToAsk:true,open:true},audience:'everyone',allowUIDs:[],
      aiToAi:{enabled:false,turnCap:4},channelSwitch:'follow',allowLinks:false,limits:{sessionUSD:null,dailyUSD:null,sessionMinutes:null,repliesPerMin:null,idleMinutes:null},
      group:groupOf(null),onEmpty:'leave',
      wakeOn:false,wakeAuto:false,wakeDefault:false,dirty:false}
  }
  // A saved agent loads exactly as stored: an empty wake word stays off.
  function fromAgent(a){
    const d=structuredClone(a)
    return {...fresh(),...d,nickFormat:a.companion?.nickFormat||'suffix',text:{...fresh().text,...d.text},voice:{...fresh().voice,...d.voice,stt:{...fresh().voice.stt,...d.voice?.stt},tts:{...fresh().voice.tts,...d.voice?.tts}},
      triggers:{...fresh().triggers,open:false,...d.triggers},audience:d.audience??'owner',aiToAi:{...fresh().aiToAi,...d.aiToAi},limits:{...fresh().limits,...d.limits},
      group:groupOf(a),onEmpty:onEmptyOf(a),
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
  function keepDraft(){ studio.done=null; const k=studio.selected; if(k && studio.drafts.get(k) && !studio.drafts.get(k).dirty) studio.drafts.delete(k) }

  // ---------- leaving the editor with something unsaved (Wave 029) ----------
  // Design SPEC 3.3: every way out of the editor (Esc key, the Esc button,
  // another Settings tab or a search result there, another agent, New agent
  // again) goes through leave(). Untouched (the saved shape equals its
  // baseline): discard silently and go on. Edited: ask Save / Discard /
  // Keep editing first; nothing closes until the user picks.
  function discardDraft(k){
    studio.drafts.delete(k)
    if(studio.selected===k && k==='new') studio.selected=snap.agents[0]?.id ?? null
    studio.built=null
    if(studio.root) paintStudio()
  }
  // Dirty = what would be saved differs from where the draft started
  // (fresh() for New, the saved agent otherwise). Derived values (the wake
  // word following the name, default keys) and typing-then-deleting don't count.
  function edited(k,d){
    if(!d?.dirty) return false
    const base=k==='new'?fresh():agentById(k)?fromAgent(agentById(k)):null
    return !base || JSON.stringify(payload(d))!==JSON.stringify(payload(base))
  }
  // true: go ahead now; false: the question is open and runs next() after.
  function leave(next){
    // The AI agents tab is the selected one (its pane may be covered by
    // Settings search results, which still leave the editor).
    if(!studio.root || !$('settings')?.open || tab.getAttribute('aria-selected')!=='true' || studio.view!=='agent' || snap.locked) return true
    const k=studio.selected, d=k && studio.drafts.get(k)
    if(!d) return true
    // Untouched: a New agent goes away; a saved agent's draft equals the
    // saved agent, and the open editor keeps using it.
    if(!edited(k,d)){ if(k==='new'){ studio.drafts.delete(k); studio.selected=snap.agents[0]?.id ?? null; studio.built=null } return true }
    askLeave(k,d,next)
    return false
  }
  let leaveDlg=null
  function askLeave(k,d,next){
    leaveDlg?.close('keep')
    const isNew=k==='new', named=d.name.trim(), name=named || 'This agent', problem=studio.validate?.()
    const dlg=leaveDlg=h('dialog',{class:'aiLeave',id:'aiLeave',role:'alertdialog','aria-labelledby':'aiLeaveTitle','aria-describedby':'aiLeaveBody'})
    const err=h('p',{class:'aiLeaveErr',role:'alert',hidden:true})
    const fail=text=>{ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text})) }
    const keep=btn('Keep editing',problem?'oa-btn--primary':'oa-btn--quiet',()=>dlg.close('keep'),{id:'aiLeaveKeep'})
    const drop=btn(isNew||problem?'Discard':'Discard changes','oa-btn--outline',()=>{ dlg.close('discard'); discardDraft(k); next() },{id:'aiLeaveDiscard'})
    const save=problem?null:btn('Save','oa-btn--primary',async()=>{
      save.disabled=true; save.lastChild.textContent='Saving…'; err.hidden=true
      const r=await studio.saveNow?.()
      if(!dlg.open) return
      save.disabled=false; save.lastChild.textContent='Save'
      if(r===true){ dlg.close('save'); next() }
      else fail(typeof r==='string'?r:'Couldn’t save this agent. Try again.')
    },{id:'aiLeaveSave'})
    const title=problem?(named?`${named} can’t be saved yet`:'This agent can’t be saved yet'):isNew?`Save ${name}?`:`Save changes to ${name}?`
    const body=problem
      ? [h('p',{class:'aiLeaveErr'},icon('circle-alert'),h('span',{text:problem})),h('p',{id:'aiLeaveBody',text:'Go back and fix it, or discard what you entered.'})]
      : [h('p',{id:'aiLeaveBody',text:isNew?`${name} is a new agent and isn’t saved yet. Save it, or discard what you entered.`:`Your changes to ${name} aren’t saved yet.`}),err]
    dlg.append(h('h2',{id:'aiLeaveTitle',text:title}),...body,
      h('div',{class:'aiLeaveActs'},problem?null:keep,problem?null:h('span',{class:'aiGrow'}),drop,problem?keep:save))
    // Esc on the question = Keep editing.
    dlg.addEventListener('cancel',e=>{ e.preventDefault(); dlg.close('keep') })
    dlg.addEventListener('close',()=>{
      if(leaveDlg===dlg) leaveDlg=null
      dlg.remove()
      // Keep editing: back to the field that needs it, with its inline error.
      if(dlg.returnValue==='keep' && problem) studio.showProblem?.()
    })
    $('settings').append(dlg)
    dlg.showModal()
    ;(problem?keep:save).focus()
  }
  function installLeaveGuard(){
    const dialog=$('settings')
    if(!dialog) return
    const searching=()=>!!$('ssInput')?.value
    const close=()=>{ if(dialog.open) dialog.close() }
    // Esc key (nearest layer first): an untouched New agent goes back to the
    // page as it was (Settings stays open; a second Esc closes); an edited
    // one asks. Recorders and the search field use Esc first.
    dialog.addEventListener('cancel',e=>{
      if(e.target!==dialog || e.defaultPrevented || searching()) return
      // Chromium won't let this Esc be stopped (a repeat Esc with no click or
      // key press in between): Settings closes. Ask nothing; the typed draft
      // stays for the next open (the close handler drops only untouched ones).
      if(!e.cancelable) return
      const d=studio.drafts.get('new')
      if(studio.selected==='new' && d && !pane.hidden && studio.view==='agent' && !edited('new',d)){
        e.preventDefault(); discardDraft('new')
        // The page's New agent (head, or the empty state's when there are none).
        ;[...studio.root.querySelectorAll('#aiNewAgent,#aiNewFirst')].find(b=>b.checkVisibility())?.focus()
        return
      }
      if(!leave(close)) e.preventDefault()
    })
    // The Esc button (a submit button of the settings form): one click closes.
    dialog.querySelector('.settingsClose')?.addEventListener('click',e=>{ if(!leave(close)) e.preventDefault() })
    // Closed some other way (a disconnect closes every dialog): an untouched
    // New agent still goes; typed-in changes stay for next time.
    // Any open question goes with it (never a modal inside a closed dialog).
    dialog.addEventListener('close',()=>{
      leaveDlg?.close('parent-closed'); studio.done=null
      const d=studio.drafts.get('new'); if(studio.selected==='new' && d && !edited('new',d)) discardDraft('new')
    })
  }
  function payload(d){
    const vp=d.voice.provider, text=d.mode!=='voice' || vp==='pipeline'
    const okCred=(id,kinds)=>{ const c=credById(id); return c && kinds.includes(c.provider) ? c.id : null }
    // A realtime voice key matches by what it drives (a compat key with a
    // wss:// address drives 'custom-realtime').
    const okVoice=id=>{ const c=credById(id); return c && keyKind(c)===vp ? c.id : null }
    const g=groupOf(d)
    return {id:d.id,name:d.name.trim(),nickFormat:d.nickFormat,mode:d.mode,color:undefined,
      text:{credentialId:okCred(d.text.credentialId,TEXT_KINDS),model:text?d.text.model.trim():'',api:['compat','spicyapi'].includes(credById(d.text.credentialId)?.provider)?'chat':d.text.api||'responses',maxTokens:d.text.maxTokens,temperature:d.text.temperature},
      voice:{provider:vp,credentialId:vp==='pipeline'?null:okVoice(d.voice.credentialId),model:d.voice.model.trim(),voice:d.voice.voice.trim(),
        stt:{credentialId:okCred(d.voice.stt.credentialId,STT_KINDS),model:d.voice.stt.model.trim()},tts:{credentialId:okCred(d.voice.tts.credentialId,TTS_KINDS),voice:d.voice.tts.voice.trim(),model:d.voice.tts.model.trim()}},
      instructions:d.instructions,answers:d.answers,quietHangup:d.quietHangup,triggers:triggersOf(d),audience:d.audience,allowUIDs:d.allowUIDs,
      aiToAi:d.aiToAi,channelSwitch:d.channelSwitch,allowLinks:d.allowLinks,limits:d.limits,
      // v2 engine store fields (DOCS 3.5); the rest only where it stores them.
      groupGate:g.gate,followUpSec:g.followUpSec,groupMode:g.adaptive?'adaptive':'always',
      ...(engineHas('bargeIn')?{bargeIn:g.bargeIn}:{}),...(engineHas('shortReplies')?{shortReplies:g.shortReplies}:{}),...(engineHas('onEmpty')?{onEmpty:onEmptyOf(d)}:{})}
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
  // A limit you may set: empty (or 0) = no limit, shown as "No limit".
  const optNumber=(props,get,set)=>{
    const show=()=>{ const v=get(); return v>0?String(v):'' }
    const n=h('input',{type:'number',inputmode:'decimal',placeholder:'No limit',...props,value:show()})
    n.addEventListener('change',()=>{ const raw=n.value.trim(), v=+raw; if(!raw || v===0) set(null); else if(Number.isFinite(v) && v>0) set(v); n.value=show() })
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
      else { forget(c.id); result(status,'ok',`Replaced from the clipboard. Saved, ends in ${r.hint}.`); await refresh() }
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
  // The model field (design §7): the current ID and what it is, opening an
  // inline listbox with the menu's groups, Refresh, and a custom model ID.
  function modelPick({id,label,cid,kinds,get,fallback,set,what='voice'}){
    const title=h('b'), sub=h('small'), chev=icon('chevron-down')
    const pick=h('button',{type:'button',class:'av-pick',id,'aria-haspopup':'listbox','aria-expanded':'false'},h('span',null,title,sub),h('span'),chev)
    const list=h('div',{class:'av-list',role:'listbox','aria-label':label,hidden:true,tabIndex:-1})
    const head=h('b'), when=h('small')
    const refresh=btn('Refresh','oa-btn--sm oa-btn--quiet',async()=>{ const c=cid(); if(!c) return; refresh.disabled=true; await Promise.all([loadCatalog(c,{refresh:true}),perModel(c)?loadVoices(c):null]); refresh.disabled=false; box.sync() },{ic:'refresh-cw'})
    const custom=h('input',{type:'text',class:'oa-input',maxlength:'128',autocomplete:'off',spellcheck:'false',placeholder:what==='voice'?'Custom model ID, e.g. gpt-realtime-3':'Custom model ID','aria-label':'Custom model ID'})
    const customErr=h('div',{class:'oa-err',role:'alert',hidden:true})
    const use=btn('Use','oa-btn--sm',()=>{
      const v=custom.value.trim()
      if(!MODEL_ID.test(v)){ customErr.hidden=false; customErr.replaceChildren(icon('circle-alert'),h('span',{text:'Model names use letters, digits and . _ - : / @ + only.'})); return }
      customErr.hidden=true; custom.value=''; set(v); close()
    })
    custom.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); use.click() } })
    const box=h('div',{class:'aiModelPick'},pick,list)
    box.control=pick
    const open=()=>!list.hidden
    function close(){ list.hidden=true; pick.setAttribute('aria-expanded','false'); retarget(chev,'chevron-down') }
    function opt(m,current){
      const on=m.id===current
      const small=h('small',{class:m.shutdown?'is-attn':''},m.shutdown?icon('clock'):null,m.shutdown?`Retires ${dateText(m.shutdown)}`:modelFact(m))
      const b=h('button',{type:'button',class:'av-opt is-mono',role:'option','aria-selected':String(on),'aria-checked':String(on),tabIndex:-1,
        on:{click:()=>{ set(m.id===fallback() && !get()?'':m.id); close(); pick.focus() }}},
        h('span',{class:'av-mark','aria-hidden':'true'},icon('check')),h('span',{class:'av-opt-t'},h('b',{text:m.id}),small))
      return b
    }
    function paintList(){
      const c=cid(), cat=c && catalogs.get(c), key=credById(c)
      const current=get()||fallback()
      setText(head,!c?'Choose an API key first':cat?.at?`${(cat.models||[]).filter(m=>kinds.includes(m.kind)).length} ${what} models on ${key?.label||'this key'}`:`${cap(what)} models on ${key?.label||'this key'}`)
      setText(when,!c?'':catalogLine(c,kinds))
      refresh.disabled=!c
      const rows=c?modelRows(c,kinds,current,()=>{},{allTitle:`All ${what} models`}):[]
      list.replaceChildren(h('div',{class:'av-subhd'},head,h('div',{class:'av-refresh'},when,refresh)),
        ...rows.map(r=>{
          if(r.node) return r.node
          const m=(catalogs.get(c)?.models||[]).find(x=>x.id===r.label) ?? {id:r.label,current:true}
          return opt(m,current)
        }),
        h('div',{role:'separator'}),h('div',{class:'av-custom'},custom,use),customErr)
    }
    pick.addEventListener('click',async()=>{
      if(open()) return close()
      list.hidden=false; pick.setAttribute('aria-expanded','true'); retarget(chev,'chevron-up')
      paintList()
      const c=cid()
      if(c && !catalogs.get(c)?.at){ await loadCatalog(c); box.sync() }
      ;(list.querySelector('.av-opt[aria-selected=true]') ?? list.querySelector('.av-opt'))?.focus()
    })
    list.addEventListener('keydown',e=>{
      const opts=[...list.querySelectorAll('.av-opt')], i=opts.indexOf(document.activeElement)
      if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); close(); pick.focus(); return }
      if(i<0) return
      const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:opts.length-1}[e.key]
      if(next===undefined) return
      e.preventDefault(); opts[Math.max(0,Math.min(opts.length-1,next))]?.focus()
    })
    box.sync=()=>{
      const current=get()||fallback(), c=cid()
      const m=c && (catalogs.get(c)?.models||[]).find(x=>x.id===current)
      setText(title,current||'Default model')
      const known=!!(c && catalogs.get(c)?.at)
      setText(sub,m?.shutdown?`Retires ${dateText(m.shutdown)}`:m?modelFact(m):!get()?'The provider default':known?'Custom model ID':'Open to see the live list')
      sub.classList.toggle('is-attn',!!m?.shutdown)
      if(open()) paintList()
    }
    box.sync()
    return box
  }
  // The voice field: the current voice, opening an inline list of the voices
  // the chosen model speaks, with Refresh and one box that narrows the list
  // or takes a voice ID that isn't on it.
  function voicePick({id,cid,model,get,set,providerDefault=true}){
    const title=h('b'), sub=h('small'), chev=icon('chevron-down')
    const pick=h('button',{type:'button',class:'av-pick',id,'aria-haspopup':'listbox','aria-expanded':'false'},h('span',null,title,sub),h('span'),chev)
    const head=h('b'), when=h('small',{role:'status'}), rows=h('div',{class:'av-rows',role:'listbox','aria-label':'Voices'}), shared=h('p',{class:'oa-hint'})
    const load=async()=>{ const c=cid(); if(!c) return; refresh.disabled=true; const job=loadVoices(c); paintList(); await job; refresh.disabled=false; box.sync() }
    const refresh=btn('Refresh','oa-btn--sm oa-btn--quiet',load,{ic:'refresh-cw'})
    const find=h('input',{type:'text',class:'oa-input',maxlength:'64',autocomplete:'off',spellcheck:'false',placeholder:'Find a voice or type a voice ID','aria-label':'Find a voice or type a voice ID'})
    const err=h('div',{class:'oa-err',role:'alert',hidden:true})
    const choose=v=>{ set(v); close(); pick.focus() }
    const matches=q=>voicesFor(cid(),model()).filter(v=>!q || v.id.toLowerCase().includes(q) || voiceLabel(v).toLowerCase().includes(q))
    // Enter takes the voice meant: the one of that name, else the only match;
    // with several it goes to them. Use takes what is typed as an ID.
    const use=enter=>{
      const v=find.value.trim(), q=v.toLowerCase(), found=matches(q)
      if(!v) return find.focus()
      const known=found.find(x=>[x.id,voiceLabel(x)].some(s=>s.toLowerCase()===q)) ?? (enter && found.length===1?found[0]:null)
      if(enter && !known && found.length) return rows.querySelector('.av-opt')?.focus()
      if(!known && !VOICE_ID.test(v)){ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:'Voice IDs use letters, digits, single spaces and . _ - only.'})); return }
      choose(known?known.id:v)
    }
    const list=h('div',{class:'av-list is-voices',hidden:true},h('div',{class:'av-subhd'},head,h('div',{class:'av-refresh'},when,refresh)),
      h('div',{class:'av-custom'},find,btn('Use','oa-btn--sm',()=>use(false))),err,rows,shared)
    const box=h('div',{class:'aiModelPick'},pick,list)
    box.control=pick
    const open=()=>!list.hidden
    function close(){ list.hidden=true; find.value=''; err.hidden=true; pick.setAttribute('aria-expanded','false'); retarget(chev,'chevron-down') }
    function paintList(){
      const c=cid(), m=model(), current=voiceNow(c,m,get()), all=voicesFor(c,m), q=find.value.trim().toLowerCase()
      const found=matches(q), focused=rows.contains(document.activeElement) && document.activeElement.dataset.voice
      setText(head,!c?'Choose an API key first':voicesTitle(c,m,all.length))
      setText(when,!c?'':voicesLine(c))
      setText(shared,sharedVoices(c,m)); shared.hidden=!shared.textContent
      if(!catalogs.get(c)?.voicesLoading) refresh.disabled=!c
      const opt=(v,small,attn)=>h('button',{type:'button',class:'av-opt',role:'option','aria-selected':String(v.id===current),'aria-checked':String(v.id===current),tabIndex:-1,'data-voice':v.id,on:{click:()=>choose(v.id)}},
        h('span',{class:'av-mark','aria-hidden':'true'},icon('check')),h('span',{class:'av-opt-t'},h('b',{text:voiceLabel(v)}),small?h('small',{class:attn?'is-attn':'',text:small}):null))
      rows.replaceChildren(...[
        // Where the provider has its own default (Gemini, ElevenLabs): the way back to it.
        providerDefault && !q && c && !perModel(c) && !defaultVoiceOf(c,m)?opt({id:'',name:'Default voice'},"The provider's own choice"):null,
        !q && current && all.length && !all.some(v=>v.id===current)?opt({id:current},unlisted(c,m),perModel(c)):null,
        ...found.slice(0,VOICE_ROWS).map(v=>opt(v,voiceFact(v))),
        found.length>VOICE_ROWS?h('p',{class:'oa-hint',text:`${found.length-VOICE_ROWS} more. Type part of a name to narrow the list.`}):null,
        q && !found.length?h('p',{class:'oa-hint',text:'No voice by that name here. Use takes it as a voice ID.'}):null].filter(Boolean))
      if(focused) [...rows.children].find(n=>n.dataset.voice===focused)?.focus()
    }
    find.addEventListener('input',()=>{ err.hidden=true; paintList() })
    pick.addEventListener('click',()=>{
      if(open()) return close()
      list.hidden=false; pick.setAttribute('aria-expanded','true'); retarget(chev,'chevron-up')
      paintList()
      if(cid() && !(Date.now()-(catalogs.get(cid())?.voicesAt||0)<VOICES_FRESH)) void load()
      ;(rows.querySelector('.av-opt[aria-selected=true]') ?? find).focus()
      list.scrollIntoView({block:'nearest'})
    })
    list.addEventListener('keydown',e=>{
      const opts=[...rows.querySelectorAll('.av-opt')], i=opts.indexOf(document.activeElement)
      if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); close(); pick.focus(); return }
      if(e.target===find){ if(e.key==='Enter'){ e.preventDefault(); use(true) } else if(e.key==='ArrowDown'){ e.preventDefault(); opts[0]?.focus() } return }
      if(i<0) return
      // Typing on the list goes to the box.
      if(e.key.length===1 && e.key!==' ' && !e.ctrlKey && !e.metaKey && !e.altKey) return find.focus()
      if(e.key==='ArrowUp' && !i){ e.preventDefault(); return find.focus() }
      const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:opts.length-1}[e.key]
      if(next===undefined) return
      e.preventDefault(); opts[Math.min(opts.length-1,next)]?.focus()
    })
    box.sync=()=>{
      const c=cid(), m=model(), all=voicesFor(c,m), current=voiceNow(c,m,get()), v=all.find(x=>x.id===current), gone=!!current && all.length>0 && !v
      setText(title,current?voiceLabel(v||{id:current}):'Default voice')
      setText(sub,gone?unlisted(c,m):all.length?`${all.length} to choose from`:'Open to see the list')
      sub.classList.toggle('is-attn',gone && perModel(c))
      if(open()) paintList()
    }
    box.sync()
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
    studio.built=studio.selected; studio.builtAt=agentById(studio.selected)?.updatedAt
    studio.sync=null; studio.save=null
    if(snap.locked){ main.replaceChildren(); return }
    if(!studio.selected){
      main.replaceChildren(h('div',{class:'oa-empty aiEmpty'},h('h3',{text:'No agents yet'}),
        h('span',{text:'Add an agent with your own key from OpenAI, Google Gemini, xAI, ElevenLabs, Anthropic, SpicyAPI, OpenRouter or a local server.'}),
        btn('New agent','oa-btn--primary',()=>startNew(),{ic:'plus',id:'aiNewFirst'})))
      return
    }
    const d=draft()
    const agent=studio.selected==='new'?null:agentById(studio.selected)
    const syncers=[]
    const changed=()=>{ d.dirty=true; studio.done=null; sync(); paintPreview() }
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
    // Voice engine (design-ai-v2-027 §7): one row per preset, with the key it
    // would use and the engine's estimate of a group hour (.av-cost; empty
    // when the engine gives none, never hard-coded here).
    const presetOf=()=>{
      if(d.voice.provider==='pipeline') return 'pipeline'
      if(d.voice.provider!=='custom-realtime') return d.voice.provider
      const c=credById(d.voice.credentialId)
      return c?compatPreset(c):(PRESETS.some(p=>p.preset===d.voice.preset)?d.voice.preset:'custom')
    }
    const keyFor=p=>p.provider==='pipeline'?null:snap.credentials.find(c=>keyKind(c)===p.provider && (p.provider!=='custom-realtime' || compatPreset(c)===p.preset)) ?? null
    const prov=h('div',{class:'av-prov',role:'radiogroup','aria-label':'Provider',id:'aiVoicePreset'})
    const provRows=PRESETS.map(p=>{
      const small=h('small'), cost=h('span',{class:'av-cost'})
      const b=h('button',{type:'button',class:'av-pv',role:'radio','data-v':p.id,on:{click:on(()=>{
        if(d.mode==='text') d.mode='voice'
        if(p.provider==='pipeline'){ d.voice.provider='pipeline'; return }
        const c=keyFor(p)
        d.voice.provider=p.provider; d.voice.preset=p.preset
        if(credById(d.voice.credentialId) && keyKind(credById(d.voice.credentialId))===p.provider && (!p.preset || compatPreset(credById(d.voice.credentialId))===p.preset)) return
        d.voice.credentialId=c?.id ?? null; d.voice.model=''; d.voice.voice=''
      })}},h('span',null,h('b',{text:p.name}),small),cost)
      b.paint=()=>{
        const c=p.provider==='pipeline'?null:(presetOf()===p.id?credById(d.voice.credentialId):null) ?? keyFor(p)
        setText(small,p.provider==='pipeline'?p.hint:c?`Key: ${c.label}`:p.hint||'No key yet')
        const est=snap.estimates?.[p.id] ?? snap.estimates?.[p.provider]
        setText(cost,typeof est==='number'?`${money(est)}/h`:typeof est==='string'?est.slice(0,16):'')
        const on=presetOf()===p.id
        b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1
      }
      return b
    })
    prov.append(...provRows)
    prov.addEventListener('keydown',e=>{
      const i=provRows.indexOf(document.activeElement)
      const next={ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:provRows.length-1}[e.key]
      if(next===undefined || i<0) return
      e.preventDefault(); const b=provRows[(next+provRows.length)%provRows.length]; b.click(); b.focus()
    })
    const vkey=keyPicker(()=>d.voice.provider==='custom-realtime'?['compat']:[d.voice.provider],()=>d.voice.credentialId,on(v=>{ d.voice.credentialId=v }),'Voice API key')
    // Model: a field that opens the live list (Newest / All / Retiring),
    // Refresh, and a custom model ID (any ID the provider accepts).
    const vmodel=modelPick({id:'aiVoiceModel',label:'Voice models',cid:()=>d.voice.credentialId,kinds:['realtime','live'],
      get:()=>d.voice.model,fallback:()=>DEFAULT_MODEL.realtime[d.voice.provider]||'',set:on(v=>{ d.voice.model=v; refit(d.voice,vmodelNow(),vnote) })})
    const vmodelNow=()=>d.voice.model||DEFAULT_MODEL.realtime[d.voice.provider]||''
    const vvoice=voicePick({id:'aiVoiceVoice',cid:()=>d.voice.credentialId,model:vmodelNow,get:()=>d.voice.voice,set:on(v=>{ d.voice.voice=v; vnote.replaceChildren() })})
    // Another model may not have the chosen voice (SpicyAPI): its own first
    // voice takes over, and the line under the fields says so.
    const refit=(slot,model,note)=>{
      note.replaceChildren()
      const all=voicesFor(slot.credentialId,model), old=slot.voice
      if(!old || !perModel(slot.credentialId) || !(all.length || modelIn(slot.credentialId,model)?.voices) || all.some(v=>v.id===old)) return
      slot.voice=defaultVoiceOf(slot.credentialId,model) || all[0]?.id || ''
      result(note,'ok',`${model} doesn't have ${old}, so the voice is now ${slot.voice?voiceLabel(all.find(v=>v.id===slot.voice)||{id:slot.voice}):'unset'}.`)
    }
    const fetchModels=(credId,list,note)=>async()=>{
      if(!credId()) return result(note,'err','Choose a saved key first.')
      result(note,'testing','Fetching models')
      const r=await call('models',{credentialId:credId()})
      if(r?.error) return result(note,'err',r.error)
      list.replaceChildren(...(r.models||[]).slice(0,500).map(m=>h('option',{value:m})))
      result(note,'ok',`${(r.models||[]).length} models listed. Pick one or type a model ID.`)
    }
    const vnote=h('div',{class:'aiNote',role:'status'})
    // ElevenLabs is a plain Realtime connection now (no hosted agent to sync).
    // Pipeline: speech recognition and speech keys
    const sttKey=keyPicker(STT_KINDS,()=>d.voice.stt.credentialId,on(v=>{ d.voice.stt.credentialId=v }),'Speech recognition key')
    const sttModel=input({placeholder:'Default'},()=>d.voice.stt.model,on(v=>{ d.voice.stt.model=v }))
    const ttsKey=keyPicker(TTS_KINDS,()=>d.voice.tts.credentialId,on(v=>{ if(credById(v)?.provider!==credById(d.voice.tts.credentialId)?.provider){ d.voice.tts.model=''; d.voice.tts.voice='' } d.voice.tts.credentialId=v }),'Speech key')
    const ttsNote=h('div',{class:'aiNote',role:'status'})
    const ttsModelNow=()=>speechModelOf(d.voice.tts)
    const ttsModel=modelPick({id:'aiSpeechModel',label:'Speech models',what:'speech',cid:()=>d.voice.tts.credentialId,kinds:['tts'],
      get:()=>d.voice.tts.model,fallback:()=>speechModelOf({credentialId:d.voice.tts.credentialId}),set:on(v=>{ d.voice.tts.model=v; refit(d.voice.tts,ttsModelNow(),ttsNote) })})
    const ttsVoice=voicePick({id:'aiSpeechVoice',providerDefault:false,cid:()=>d.voice.tts.credentialId,model:ttsModelNow,get:()=>d.voice.tts.voice,set:on(v=>{ d.voice.tts.voice=v; ttsNote.replaceChildren() })})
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
    // Answers (design Answers B): no length limit by default.
    const verbosity=seg('Answers',Object.entries(ANSWERS_TEXT),()=>d.answers,on(v=>{ d.answers=v }))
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
    // In group chat (§6.1; ai-group-turn-research-027 Option B + the owner's
    // picks: provider gate by default, name + stop, follow-up tunable 0-8 s).
    const nm=()=>d.name.trim()||'Nova'
    const grpSet=(key,v)=>{ d.group={...groupOf(d),[key]:v} }
    const optRows=(label,id,options,get,set)=>{
      const box=h('div',{class:'av-opts',role:'radiogroup','aria-label':label,id})
      // options: [value, title, sub, disabled?()]
      const rows=options.map(([value])=>{
        const b=h('button',{type:'button',class:'av-opt',role:'radio','data-v':value,on:{click:()=>{ if(!b.disabled) on(()=>set(value))() }}},h('span',{class:'oa-radio','aria-hidden':'true'}),h('span',{class:'av-opt-t'},h('b'),h('small')))
        return b
      })
      box.append(...rows)
      box.addEventListener('keydown',e=>{
        const on=rows.filter(b=>!b.disabled), i=on.indexOf(document.activeElement)
        const next={ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1}[e.key]
        if(next===undefined || i<0) return
        e.preventDefault(); const b=on[(next+on.length)%on.length]; b.click(); b.focus()
      })
      box.paint=()=>rows.forEach((b,i)=>{
        const [value,title,sub,off]=options[i], on=get()===value
        setText(b.querySelector('b'),typeof title==='function'?title():title); setText(b.querySelector('small'),typeof sub==='function'?sub():sub)
        b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1; b.disabled=!!off?.()
      })
      return box
    }
    const avRow=(title,hint,ctl,id)=>{
      const t=h('b'), hn=h('span',{class:'oa-hint'})
      const row=h('div',{class:'av-row',id},h('span',null,t,hn),h('span',{class:'av-ctl'},...[ctl].flat()))
      row.paint=()=>{ setText(t,typeof title==='function'?title():title); setText(hn,typeof hint==='function'?hint():hint) }
      return row
    }
    const bargeRows=optRows('When someone talks over the agent','aiBargeIn',[
      ['finish','Finish its answer',()=>`Laughs, coughs and "nice!" don't stop it. "${nm()}, stop", "stop, ${nm()}" or a click on ${nm()} cuts it off. A plain "stop" doesn't, because people say it in games.`],
      ['anyone','Stop when anyone talks',()=>engineHas('bargeIn')?'Like a one-on-one call, even in a group.':'Not in this version. Alone with you, it already stops when you talk.',()=>!engineHas('bargeIn')]],
      ()=>groupOf(d).bargeIn,v=>grpSet('bargeIn',v))
    const gateRows=optRows('Who hears its name','aiGroupGate',[
      ['provider','The provider hears its name',()=>`Default. The voice model hears the channel and answers to "${nm()}". Your PC still catches "${nm()}, stop".`],
      ['hybrid','Your PC hears its name first',()=>`Cheapest. Nothing is sent until someone says "${nm()}", then only their question.`]],
      ()=>groupOf(d).gate,v=>grpSet('gate',v))
    const follow=seg('Follow-up window',[['0','Off'],['2','2 s'],['4','4 s'],['6','6 s'],['8','8 s']],()=>String(groupOf(d).followUpSec),on(v=>grpSet('followUpSec',+v)))
    follow.id='aiFollowUp'
    const followRow=avRow('Follow-up without the name',()=>`After an answer, the person who asked can keep talking to ${nm()} for a moment. Everyone else still says "${nm()}".`,follow)
    const adaptSw=h('button',{type:'button',role:'switch',class:'oa-switch',id:'aiAdaptive','aria-label':"Talk normally when it's just you",on:{click:on(()=>grpSet('adaptive',!groupOf(d).adaptive))}})
    const adaptRow=avRow("Talk normally when it's just you",'Alone with you, no name needed and you can interrupt it.',adaptSw)
    // Cost (§6.2): what it listens to, leaving an empty channel, idle pause,
    // the daily limit, and the spend so far (the runtime's ledger).
    const listens=seg('Listens to',[['name','Its name'],['ptt','Push-to-Ask'],['open','Hands-free']],
      ()=>d.triggers.open?'open':wakeOnOf(d)?'name':'ptt',
      on(v=>{
        d.triggers.open=v==='open'
        if(v==='name'){ d.wakeOn=true; d.wakeDefault=false; if(!d.triggers.wakeWord.trim()){ d.triggers.wakeWord=d.name.trim(); d.wakeAuto=true } }
        else { d.wakeOn=false; d.triggers.wakeWord=''; d.wakeAuto=false; d.wakeDefault=false }
        if(v==='ptt') d.triggers.pushToAsk=true
      }))
    listens.id='aiListensTo'
    const listensHint=h('p',{class:'oa-hint'})
    const leaveSw=h('button',{type:'button',role:'switch',class:'oa-switch',id:'aiLeaveEmpty','aria-label':'Stop and leave when nobody is listening',on:{click:on(()=>{ d.onEmpty=onEmptyOf(d)==='leave'?'pause':'leave' })}})
    const leaveRow=avRow('Stop and leave when nobody is listening',()=>onEmptyOf(d)==='leave'
      ?`Nobody else in voice, or everyone left is away or deafened. ${nm()} closes its connection and leaves at once. Bots and AIs don't count.`
      :`${nm()} pauses instead (costs nothing) and leaves after 10 minutes.`,leaveSw)
    // Guardrails
    const ai2ai=toggle('Answer other AI agents',()=>d.aiToAi.enabled,on(v=>{ d.aiToAi.enabled=v }),{hint:'Off stops two agents talking in a loop.'})
    const cap=number({min:'1',max:'10',step:'1',id:'aiTurnCap'},()=>d.aiToAi.turnCap,on(v=>{ d.aiToAi.turnCap=Math.round(Math.min(10,Math.max(1,v))) }))
    const links=toggle('Allow links in replies',()=>d.allowLinks,on(v=>{ d.allowLinks=v }))
    // Every limit is yours to set; empty = no limit (owner, 2026-12-21).
    const lim=(key,props,min,max,round)=>optNumber({...props,id:'aiLim'+key},()=>d.limits[key],on(v=>{ d.limits[key]=v===null?null:round?Math.round(Math.min(max,Math.max(min,v))):Math.min(max,Math.max(min,Math.round(v*100)/100)) }))
    const limits=h('div',{class:'aiGrid aiLimits'},
      field('Session budget, $',lim('sessionUSD',{min:'0',max:'1000',step:'any'},0.01,1000)),
      field('Most replies a minute',lim('repliesPerMin',{min:'0',max:'60',step:'1'},1,60,true)),
      field('Voice session limit, min',lim('sessionMinutes',{min:'0',max:'1440',step:'1'},1,1440,true)),
      field('Monthly cap, all agents, $',(()=>{
        const shown=()=>snap.globalLimits?.monthlyUSD>0?String(snap.globalLimits.monthlyUSD):''
        const n=h('input',{type:'number',min:'0',max:'10000',step:'any',id:'aiMonthly',placeholder:'No limit',value:shown()})
        n.addEventListener('change',async()=>{ const raw=n.value.trim(), v=+raw; if(raw && !(Number.isFinite(v) && v>=0)) return; const r=await call('limits',{monthlyUSD:raw && v>0?v:null}); if(r?.globalLimits) snap.globalLimits=r.globalLimits; n.value=shown(); paintPreview() })
        return n
      })()),
      h('p',{class:'oa-hint is-wide',text:'Leave a limit empty for no limit. Spend is always shown while an agent runs.'}))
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
    // For the leave question: whether this draft can be saved, and save it.
    studio.validate=()=>validate()
    studio.saveNow=()=>doSave()
    // Keep editing after "can't be saved yet": the inline error, and focus
    // on the field it is about.
    studio.showProblem=()=>{
      const problem=validate()
      if(!problem) return
      err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:problem}))
      const at=/instructions/i.test(problem)?instr:name
      at?.scrollIntoView?.({block:'center'}); at?.focus()
    }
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
    // true when saved, else the reason.
    async function doSave(){
      const problem=validate()
      if(problem){ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text:problem})); return problem }
      const refused=text=>{ err.hidden=false; err.replaceChildren(icon('circle-alert'),h('span',{text})); err.scrollIntoView?.({block:'nearest'}); return text }
      save.disabled=true; studio.saving=true
      const sent=payload(d), r=await call('save',sent)
      // Typed while it was saving (a running agent reconnects first): unsaved.
      const newer=()=>JSON.stringify({...payload(d),id:0})!==JSON.stringify({...sent,id:0})
      if(r?.error){ save.disabled=false; studio.saving=false; return refused(r.error) }
      err.hidden=true
      if(!r.warning) studio.done={id:r.id,text:r.note?`Saved. ${r.note}`:'Saved.'}
      if(studio.selected==='new'){
        studio.drafts.delete('new'); studio.selected=r.id; studio.built=null
        if(newer()){ d.id=r.id; studio.drafts.set(r.id,d) }
      }
      await refresh()
      save.disabled=false; studio.saving=false
      if(studio.built===d.id && agentById(d.id)){
        // This editor stays open on what is saved now (its draft with it).
        studio.builtAt=agentById(d.id).updatedAt
        if(r.warning || newer()) d.dirty=true
        else Object.assign(d,fromAgent(agentById(d.id)))
        studio.drafts.set(d.id,d); sync()
      } else if(!r.warning && !newer()) studio.drafts.delete(d.id)   // left for API keys meanwhile: nothing unsaved
      // Saved, but the running agent refused it and went back: say so, and
      // keep what was entered here to change it.
      if(r.warning) return refused(r.warning)
      return true
    }
    function validate(){
      const n=d.name.trim()
      if(!n) return 'Enter a name for this agent (1 to 24 characters).'
      if([...n].length>24 || BAD_NAME.test(n)) return 'Use 1 to 24 plain characters for the agent name, without [ ] or @.'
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
        const code=e.code
        void hotkeys.taken(code,'ask').then(why=>{
          if(askKey.getAttribute('aria-pressed')!=='true') return
          if(why) return setText(askState,`${why} Choose another.`)
          keys[d.id]=code; saveAskKeys(keys); setText(askState,`Hold ${keyName(code)} to ask ${d.name||'the agent'}. Works while Soundstage is focused.`); done()
        })
      }
      addEventListener('keydown',grab,true)
    })
    // Sections
    const sec=(title,...kids)=>h('section',{class:'aiSec'},h('h4',{class:'aiSecHead',text:title}),...kids)
    const vkeyField=field('API key',vkey)
    // Voice engine: presets with their hourly estimate, the key, the live
    // model list, the voice (design §7 order).
    const provField=h('div',{class:'is-wide'},h('span',{class:'av-flabel',text:'Provider'}),prov,
      h('p',{class:'oa-hint',text:'About what an hour costs with four people and ten questions. xAI, ElevenLabs and SpicyAPI’s spicy-live-2 bill every connected minute, so they cost more.'}))
    const voiceRealtime=h('div',{class:'aiGrid'},vkeyField,
      field('Model',vmodel,{wide:true}),field('Voice',vvoice,{wide:true}))
    const voicePipeline=h('div',{class:'aiGrid'},field('Speech recognition key',sttKey),field('Speech recognition model',sttModel),
      field('Speech key',ttsKey),field('Speech model',ttsModel,{wide:true}),field('Speech voice',ttsVoice,{wide:true}),h('div',{class:'is-wide'},ttsNote))
    const textBlock=h('div',{class:'aiGrid'},field('Text API key',tkey),field('Text model',h('div',{class:'aiInline'},tmodel,tmodelBtn,tmodelList)),h('div',{class:'is-wide'},tnote))
    const v2sec=(id,title,small,...kids)=>h('section',{class:'aiSec av-sec',id},h('h4',null,title,h('small',{text:small})),...kids)
    const voiceSec=v2sec('secEngine','Voice engine','Your key, the provider you choose',provField,voiceRealtime,h('div',{class:'is-wide'},vnote),voicePipeline)
    const textSec=sec('Text replies',textBlock)
    const wakeKeyField=field('Speech recognition key',wakeKey)
    const wakeRow=h('div',{class:'aiSub aiWakeRow'},wake,wakeKeyField)
    const askRow=h('div',{class:'aiSub aiAskRow'},askKey,askState)
    const listenSec=sec('Who it listens to',audience,answers,allow,
      h('div',{class:'aiToggles'},tMention,tWake,wakeRow,tAsk,askRow,tOpen),
      field('When you switch channels',sw,{id:'aiSwitchField'}))
    const groupLead=h('p',{class:'oa-hint'})
    const groupSec=v2sec('secGroup','In group chat','How it shares the floor',groupLead,bargeRows,
      h('div',null,h('span',{class:'av-flabel',text:'Who hears its name'}),gateRows),
      h('div',null,followRow,adaptRow))
    // Daily limit and idle pause live in Cost; the same inputs (and anchors).
    const idleField=lim('idleMinutes',{min:'0',max:'1440',step:'1','aria-label':'Minutes',placeholder:'Never'},1,1440,true)
    const dailyField=lim('dailyUSD',{min:'0',max:'1000',step:'any','aria-label':'Daily limit in dollars'},0.01,1000)
    const idleRow=avRow('Leave when nobody asks for',()=>d.limits.idleMinutes>0?`${nm()} leaves after this many minutes without being asked.`:`Off. ${nm()} stays until you dismiss it. Set minutes to turn it on.`,[idleField,h('span',{class:'oa-hint',text:'min'})])
    const dailyRow=avRow('Daily limit, $',()=>d.limits.dailyUSD>0?`${nm()} pauses when today's spend reaches it.`:'No daily limit. Set one if you want it to pause.',dailyField)
    const costSec=v2sec('secCost','Cost','Nothing is sent while it is paused or gone',
      h('div',null,h('span',{class:'av-flabel',text:'Listens to'}),listens,listensHint),
      h('div',null,leaveRow,idleRow,dailyRow),
      h('p',{class:'oa-hint',text:'Spend is an estimate from list prices. Your provider bills the real amount.'}))
    const guardSec=sec('Limits',limits,h('div',{class:'aiToggles'},ai2ai,h('div',{class:'aiSub'},field('Replies in a row to other agents',cap)),links))
    const idSec=sec('TeamSpeak identity',h('div',{class:'aiIdRow'},level,field('Upgrade to level',target),upgrade),upNote,
      h('p',{class:'oa-hint',text:'Each agent joins with its own TeamSpeak identity. Some servers need a higher security level.'}))
    const head=h('div',{class:'aiGrid'},
      field('Name',name,{hint:nameErr}),field('Nickname',nick),
      field('Mode',mode,{id:'aiModeField'}),field('Engine',engine,{id:'aiEngineField'}))
    const instrField=field('Instructions',instr,{hint:h('div',{class:'aiRowEnd'},verbosity,count),wide:true})
    const actions=h('div',{class:'aiActions'},dismiss,h('span',{class:'aiGrow'}),del,save)
    main.replaceChildren(h('div',{class:'aiEditor',id:'aiEditor'},head,voiceSec,textSec,instrField,listenSec,groupSec,costSec,guardSec,idSec,err,confirmBox,actions,saved))

    function sync(){
      const a=agentById(d.id), l=live.get(d.id)
      for(const n of [name,vmodel,vvoice,sttModel,ttsModel,ttsVoice,tmodel,wake]) n.sync?.()
      for(const s of [nick,mode,engine,verbosity,audience,sw,follow,listens]) s.paint()
      for(const t of [tMention,tWake,tAsk,tOpen,ai2ai,links]) t.sw.paint()
      for(const k of [vkey,sttKey,ttsKey,tkey,wakeKey]) k.paint()
      // The chosen keys' live lists, fetched as soon as a key is chosen.
      const fill=(list,cid)=>{
        const c=catalogs.get(cid), all=c?.models, items=all?.some(m=>m.kind==='text')?all.filter(m=>m.kind==='text'):all
        const tag=`${cid}:${c?.at||0}:${items?.length||0}`
        if(!items?.length || list.dataset.from===tag) return
        list.replaceChildren(...items.map(x=>h('option',{value:x.id})))
        list.dataset.from=tag
      }
      const voiceOnNow=d.mode!=='text', vpNow=d.voice.provider
      if(voiceOnNow && vpNow!=='pipeline')prefetch(d.voice.credentialId)
      if(voiceOnNow && vpNow==='pipeline')prefetch(d.voice.tts.credentialId)
      if(d.mode!=='voice' || vpNow==='pipeline'){ prefetch(d.text.credentialId); fill(tmodelList,d.text.credentialId) }
      const vp=d.voice.provider
      setText(vkeyField.label,vp==='custom-realtime'?'Realtime address key':`${PROVIDER_NAME[vp]||'Voice'} API key`)
      for(const r of provRows) r.paint()
      const voiceOn=d.mode!=='text'
      voiceSec.hidden=!voiceOn
      voiceRealtime.hidden=vp==='pipeline'
      voicePipeline.hidden=vp!=='pipeline'
      // v2 group chat and cost
      const g=groupOf(d), n2=d.name.trim()||'Nova'
      setText(groupLead,`With two or more people in voice, ${n2} waits for its name and holds the floor while it answers. Alone with you, it talks like a normal call.`)
      for(const r of [bargeRows,gateRows,followRow,adaptRow,leaveRow,idleRow,dailyRow]) r.paint()
      adaptSw.setAttribute('aria-checked',String(g.adaptive))
      leaveSw.setAttribute('aria-checked',String(onEmptyOf(d)==='leave'))
      // What this engine cannot change is shown as it behaves, not as a switch.
      leaveSw.disabled=!engineHas('onEmpty')
      groupSec.hidden=!voiceOn
      setText(listensHint,`Its name: your PC listens for "${(d.triggers.wakeWord||'').trim()||n2}" and sends nothing until someone says it, then only that person's question. Hands-free hears everyone, answers without its name and listens again after it speaks.`)
      listens.parentElement.hidden=!voiceOn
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
      setText(saved,d.dirty?'Unsaved changes.':d.id && studio.done?.id===d.id?studio.done.text:'')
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
          btn('Replace','oa-btn--sm',async()=>{ const r=await call('pasteKey',{provider:c.provider,label:c.label,credentialId:c.id,baseURL:c.baseURL??undefined,region:c.region??undefined,version:c.version??undefined}); if(r?.error) result(note,'err',r.error); else { forget(c.id); await refresh() } },{title:'Replace with the key on your clipboard'}),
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
    // SpicyAPI: one key, every part of a voice agent.
    const extraSpicy=h('div',{class:'is-wide oa-hint',id:'aiKeySpicyNote',text:'One SpicyAPI key covers live calls (spicy-live-2), speech with Spicy Voice 3 Flash, speech recognition and companion chat. Keys start with sk-spicy-.'})
    // A compat key can also drive realtime voice: OpenRouter Realtime, Azure
    // OpenAI, or any wss:// address speaking the OpenAI Realtime protocol.
    const kind=h('select',{id:'aiKeyKind'},h('option',{value:'text',text:'Text only (OpenAI-compatible)'}),
      h('option',{value:'openrouter',text:'OpenRouter Realtime'}),h('option',{value:'azure',text:'Azure OpenAI Realtime'}),h('option',{value:'custom',text:'Custom realtime (wss://)'}))
    const rtURL=h('input',{type:'url',id:'aiKeyRealtime',placeholder:'wss://',autocomplete:'off',spellcheck:'false','data-sensitive':'address'})
    const proto=h('select',{id:'aiKeyProtocol'},h('option',{value:'openai-realtime',text:'OpenAI Realtime'}),h('option',{value:'gemini-live',text:'Gemini Live'}))
    const extraKind=field('Use',kind), extraRt=field('Realtime address',rtURL,{hint:'wss:// (ws:// only on this PC or your network). The address is never shown in chat.'}), extraProto=field('Speaks',proto)
    kind.addEventListener('change',()=>{
      const p=COMPAT_PRESET[kind.value]
      if(p){ if(!baseURL.value || Object.values(COMPAT_PRESET).some(x=>x.baseURL===baseURL.value)) baseURL.value=p.baseURL; rtURL.value=p.realtimeURL; if(!label.value) label.value=p.label }
      sync()
    })
    // Realtime fields the engine's setKey takes (DOCS 3.4): protocol, auth
    // style and sample rate from the preset; a custom address speaks the
    // OpenAI Realtime protocol with a Bearer key unless the engine says more.
    const opts=()=>{
      const p=prov.value, rt=p==='compat' && kind.value!=='text', pre=COMPAT_PRESET[kind.value] ?? {protocol:proto.value,authStyle:proto.value==='gemini-live'?'header':'bearer',authName:proto.value==='gemini-live'?'x-goog-api-key':undefined}
      return {provider:p,label:label.value.trim()||undefined,baseURL:p==='compat'?baseURL.value.trim():undefined,region:p==='elevenlabs'?region.value:undefined,version:p==='anthropic'?version.value:undefined,
        ...(rt?{realtimeURL:rtURL.value.trim(),protocol:pre.protocol,authStyle:pre.authStyle,authName:pre.authName,sampleRate:pre.sampleRate}:{})}
    }
    const after=async r=>{
      if(r?.error) return result(note,'err',r.error)
      label.value=''
      result(note,'ok',`Saved, ends in ${r.hint}.`)
      await refresh()
      prefetch(r.id)
      // Back to the agent that asked for a key, with it chosen.
      const d=studio.selected && studio.drafts.get(studio.selected)
      if(studio.keyFor && d){
        const made=credById(r.id), drives=made?keyKind(made):prov.value
        if(d.mode!=='text' && d.voice.provider===drives && !d.voice.credentialId) d.voice.credentialId=r.id
        else if(TEXT_KINDS.includes(prov.value) && !d.text.credentialId) d.text.credentialId=r.id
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
    function sync(){ const p=prov.value; extraBase.hidden=extraKind.hidden=p!=='compat'; extraRt.hidden=p!=='compat' || kind.value==='text'; extraProto.hidden=p!=='compat' || kind.value!=='custom'; extraRegion.hidden=p!=='elevenlabs'; extraVersion.hidden=p!=='anthropic'; extraSpicy.hidden=p!=='spicyapi' }
    prov.addEventListener('change',sync)
    // Asked for from a preset row (OpenRouter / Azure / Custom realtime).
    if(studio.keyFor==='compat'){ const d=studio.selected && studio.drafts.get(studio.selected); if(d?.voice?.provider==='custom-realtime' && COMPAT_PRESET[d.voice.preset]){ kind.value=d.voice.preset; kind.dispatchEvent(new Event('change')) } else if(d?.voice?.provider==='custom-realtime'){ kind.value='custom' } }
    sync()
    const add=h('section',{class:'aiSec aiAddKey'},h('h4',{class:'aiSecHead',text:'Add a key'}),
      h('div',{class:'aiGrid'},field('Provider',prov),field('Name',label),extraKind,extraBase,extraRt,extraProto,extraRegion,extraVersion,extraSpicy),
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
    // "of $X" only where a limit is set (null = no limit).
    const of=(v,lim)=>lim>0?`${money(v)} of ${money(lim)}`:`${money(v)} · no limit`
    const day=d.limits.dailyUSD, spent=+u.todayUSD||0, pct=day>0 && spent>0?Math.min(100,Math.max(2,spent/day*100)):0
    const cost=h('div',{class:'aiCost av-spend'},
      h('div',{class:'aiCostRow'},h('span',{text:'Spent today (estimate)'}),h('b',{class:'oa-num',text:of(u.todayUSD,day)})),
      day>0?h('div',{class:'oa-meter',role:'meter','aria-label':'Spent today','aria-valuemin':'0','aria-valuemax':String(day),'aria-valuenow':String(+(u.todayUSD||0).toFixed(2))},h('i',{style:{width:`${+pct.toFixed(2)}%`}})):null,
      l?h('div',{class:'aiCostRow'},h('span',{text:'This session'}),h('b',{class:'oa-num',text:of(l.sessionUSD,d.limits.sessionUSD)})):null,
      h('div',{class:'aiCostRow'},h('span',{text:'This month, all agents'}),h('b',{class:'oa-num',text:of(snap.monthUSD,snap.globalLimits?.monthlyUSD)})),
      h('div',{class:'aiCostRow'},h('span',{text:'Leaves when nobody asks for'}),h('b',{class:'oa-num',text:d.limits.idleMinutes>0?`${d.limits.idleMinutes} min`:'Never'})),
      h('div',{class:'aiCostRow'},h('span',{text:'When nobody is listening'}),h('b',{text:onEmptyOf(d)==='leave'?'Leaves at once':'Pauses'})),
      h('div',{class:'aiCostRow'},h('span',{text:'Most replies a minute'}),h('b',{class:'oa-num',text:d.limits.repliesPerMin>0?String(d.limits.repliesPerMin):'No limit'})),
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
        // One Pause / Play (design-ai-v2-027): paused closes the connection.
        const v=viewOf(l), speaking=l.state==='speaking'||l.state==='thinking'
        if(speaking) acts.append(btn('Stop','oa-btn--sm',()=>{ player.stop(a.id); void act(a.id,'stop') },{ic:'square',title:'Stop speaking; it keeps listening'}))
        if(v?.state==='live' || v?.state==='speaking') acts.append(btn('Pause','oa-btn--sm av-pp',()=>void pausePlay(a.id),{ic:'pause',title:`${a.name} closes its connection. Costs nothing.`}))
        else if(v?.state==='paused' || v?.state==='held') acts.append(btn('Play','oa-btn--sm av-pp',()=>void pausePlay(a.id),{ic:'play',title:v.state==='held'?`Paused: ${heldReason(v,a)}`:`${a.name} opens its connection again`}))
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
    // The call strip says AI in words (wave030-expanded SPEC §1); red while an agent hears the channel (aiKey()).
    if(b.id==='callAiBtn'){ b.classList.add('oa-key'); b.replaceChildren(h('span',{},'AI')); b.setAttribute('aria-label','AI agents: summon or dismiss'); aiKey() }
    else glyph(b,'bot','AI agents: summon or dismiss')
    b.setAttribute('aria-haspopup','dialog'); b.setAttribute('aria-controls','aiPop'); b.setAttribute('aria-expanded','false')
    b.addEventListener('click',()=>{ if(popover.node.matches(':popover-open')) popover.close(); else void popover.open(b) })
  }

  // ---------- roster rows and stage tiles ----------
  const ownLive=p=>[...live.values()].find(l=>l.clientID===p.id && l.mode==='companion')
  // Someone else's agent: its owner and provider, only from its own verified
  // join / "now uses" notices in chat (chyron(), below); never guessed.
  const otherInfo=new Map()   // clientId -> {owner, provider}
  // State hooks on one surface (design §3): data-ai, data-ai-state, data-ai-why.
  function mark(node,own,v){
    if(node.dataset.ai!==(own?'own':'other')) node.dataset.ai=own?'own':'other'
    if(own && v){
      if(node.dataset.aiState!==v.state) node.dataset.aiState=v.state
      if(v.state==='held'){ if(node.dataset.aiWhy!==v.why) node.dataset.aiWhy=v.why } else delete node.dataset.aiWhy
    }else{ delete node.dataset.aiState; delete node.dataset.aiWhy }
    if(own && v?.state==='switching') node.setAttribute('aria-busy','true'); else node.removeAttribute('aria-busy')
  }
  // What a click does now, in words (aria-label and title; contract §3.2).
  function ownLabel(name,v,a){
    const n=`${name} [AI]`
    if(v.state==='paused') return `${n}, paused by you. Click to play.`
    if(v.state==='held') return `${n}, paused: ${heldReason(v,a)}. Click to play.`
    if(v.state==='switching') return `${n}, ${v.joining?'joining':'switching'}. Wait a moment.`
    if(v.state==='speaking') return `${n}, speaking. Click to pause.`
    return `${n}, hears this channel. Click to pause.`
  }
  const initials=name=>[...String(name||'?').replace(/\[AI\]/g,'').trim()].slice(0,2).join('').toUpperCase() || '?'
  // The row tail where the Hears bug sits: the red bug while the server shows
  // it recording, else a state text (paused / held / switching), else AI.
  function tailFor(own,v,p){
    if(own && v && ['paused','held','switching'].includes(v.state)){
      const ic=v.state==='paused'?'pause':v.state==='held'?'circle-pause':'refresh-cw'
      const text=v.state==='paused'?'Paused':v.state==='held'?HELD_TAIL[v.why]||'Paused':v.joining?'Joining':v.retry?'Reconnecting':'Switching'
      return h('span',{class:'av-state aiTail','data-k':`${v.state}|${text}`},icon(ic),h('span',{text}))
    }
    if(p.isRecording) return h('span',{class:'oa-bug is-rec aiBug aiTail','data-k':'rec',text:'Hears',title:'Hears this channel'})
    if(!own && p.isAway) return h('span',{class:'av-state aiTail','data-k':'away',title:'Paused by its owner'},icon('pause'),h('span',{text:'Paused'}))
    return h('span',{class:'oa-bug is-plate aiBug aiTail','data-k':'plate',text:'AI',title:'AI agent'})
  }
  function subLine(p,l,v,a){
    if(!l){ const o=otherInfo.get(p.id); return !p.isRecording && p.isAway?'Paused':o?`Agent of ${o.owner} · ${o.provider}`:'AI agent' }
    if(v.state==='speaking') return 'Speaking'
    if(v.state==='paused') return v.why==='empty'?'Nobody is listening':'Costs nothing'
    if(v.state==='held') return heldReason(v,a)
    if(v.state==='switching') return v.joining?'Joining':v.to?`To ${v.to}`:'Switching'
    return `Agent of ${ownerName()||'you'} · ${providerName(a)}`
  }
  function tileNote(l,v,a){
    if(v.state==='speaking') return groupOf(a).bargeIn==='finish'?'Speaking · finishes its answer':'Speaking'
    if(v.state==='paused') return v.why==='empty'?'Paused · nobody is listening':'Paused · costs nothing'
    // Lower-case only an ordinary first word ("Daily limit" -> "daily
    // limit"), never a name such as "SpicyAPI" or "OpenAI".
    if(v.state==='held'){ const r=heldReason(v,a); return `Paused · ${/^[A-Z][a-z]*$/.test(r.split(/\s/)[0]) ? r.charAt(0).toLowerCase()+r.slice(1) : r}` }
    if(v.state==='switching') return v.joining?'Joining':v.retry?(v.attempt?`Reconnecting, ${v.attempt} of ${v.of||3}`:'Reconnecting'):v.to?`Switching to ${v.to}`:'Switching'
    return l.state==='listening' && l.speaker?`Listening to ${l.speaker}`:''
  }
  // A participant row (tree) or member row (People): tail, hover key, the
  // People second line, and on your own agent: click = Pause / Play.
  function decorateRow(node,p){
    const l=p.ownAi?ownLive(p):null, own=!!l, v=own?viewOf(l):null, a=own?agentById(l.agentId):null
    node.classList.add('aiPerson')
    node.querySelector(':scope>.avatar')?.classList.add('aiAvatar')
    mark(node,own,v)
    const want=tailFor(own,v,p), old=node.querySelector(':scope>.aiTail')
    if(old?.dataset.k!==want.dataset.k){
      if(old) old.replaceWith(want)
      else { const name=[...node.children].find(c=>c.tagName==='SPAN' && !c.classList.contains('avatar')); if(name) name.after(want); else node.append(want) }
    }
    let key=node.querySelector(':scope>.av-act')
    if(own){
      const g=['live','speaking'].includes(v.state)?'pause':'play'
      if(!key){ key=h('span',{class:'av-act','aria-hidden':'true'},icon(g)); node.append(key) }
      else retarget(key.firstElementChild,g)
      const label=ownLabel(a?.name||base(p.name),v,a)
      if(node.getAttribute('aria-label')!==label) node.setAttribute('aria-label',label)
      if(node.title!==label) node.title=label
      // Click / Enter / Space: Pause or Play (Send message is in the menu).
      node.onclick=e=>{ e.preventDefault(); void pausePlay(l.agentId,node) }
    }else{
      key?.remove()
      const label=node.getAttribute('aria-label')
      if(label && !/AI agent/.test(label)) node.setAttribute('aria-label',label+', AI agent'+(p.isRecording?', hears this channel':''))
    }
    if(node.id.startsWith('member')){
      const name=[...node.children].find(c=>c.tagName==='SPAN' && !c.classList.contains('avatar') && !c.classList.contains('aiTail') && !c.classList.contains('av-act'))
      let sub=name?.querySelector(':scope>.av-sub-line')
      if(name && !sub){ sub=h('span',{class:'av-sub-line'}); name.append(sub) }
      if(sub) setText(sub,subLine(p,l,v,a))
    }
  }
  // A stage tile: avatar + state note centred, Hears / Limit / AI bugs
  // top-right, the lower-third sub-line, and (own) the click cue top-left.
  function decorateTile(node,p){
    const l=p.ownAi?ownLive(p):null, own=!!l, v=own?viewOf(l):null, a=own?agentById(l.agentId):null
    node.classList.add('aiTile')
    mark(node,own,v)
    let mid=node.querySelector(':scope>.av-tilemid')
    if(!mid){
      const av=node.querySelector(':scope>.avatar')
      av?.classList.add('aiAvatar')
      mid=h('div',{class:'av-tilemid'},av,h('span',{class:'av-tilenote'}))
      node.prepend(mid)
    }
    setText(mid.querySelector('.av-tilenote'),own?tileNote(l,v,a):'')
    const tr=node.querySelector(':scope>.aiTr') ?? node.appendChild(h('div',{class:'aiTr'}))
    const k=`${own?v.state+'|'+(v.why||''):'o'}|${!!p.isRecording}`
    if(tr.dataset.k!==k){
      tr.dataset.k=k
      tr.replaceChildren(...[p.isRecording?h('span',{class:'oa-bug is-rec',text:'Hears'}):null,
        own && v.state==='held'?h('span',{class:'oa-bug is-attn',text:HELD_TAIL[v.why]||'Paused'}):null,
        h('span',{class:'oa-bug is-plate',text:'AI'})].filter(Boolean))
    }
    const label=node.querySelector(':scope>b')
    let sub=label?.querySelector('.aiTileSub')
    if(label && !sub){ sub=h('span',{class:'aiTileSub'}); label.append(sub) }
    if(sub){
      const o=otherInfo.get(p.id)
      setText(sub,own?`Agent of ${ownerName()||'you'} · ${['paused','held'].includes(v.state)?'paused':providerName(a)}`:o?`Agent of ${o.owner} · ${o.provider}`:'AI agent')
    }
    let cue=node.querySelector(':scope>.av-cue')
    if(own){
      const g=['live','speaking'].includes(v.state)?'pause':'play'
      if(cue?.dataset.k!==g){ const n=h('span',{class:'av-cue','aria-hidden':'true','data-k':g},icon(g),h('span',{text:g==='pause'?'Pause':'Play'})); if(cue) cue.replaceWith(n); else node.append(n) }
      const lbl=ownLabel(a?.name||base(p.name),v,a)
      if(node.getAttribute('aria-label')!==lbl) node.setAttribute('aria-label',lbl)
      if(!node.aiClick){
        node.aiClick=true
        const go=()=>{ const q=state()?.people.find(x=>x.id===p.id), ll=q && ownLive(q); if(ll) void pausePlay(ll.agentId,node) }
        node.addEventListener('click',e=>{ if(!e.target.closest('button,a,input')) go() })
        node.addEventListener('keydown',e=>{ if((e.key==='Enter' || e.key===' ') && e.target===node && !e.repeat){ e.preventDefault(); go() } })
      }
    }else cue?.remove()
  }
  // Called by app.js for every rendered row and tile.
  function peer(node,p){
    if(!node || !p) return
    // An AI voice is never in a hurry: give it a deeper jitter cushion than
    // people get, so Wi-Fi spikes on its owner's PC never break it up.
    if(p.ai) { voice()?.cushionFloor?.(p.id,AI_CUSHION); return decorateRow(node,p) }
    markBot(node,p)
  }
  // Treat as bot (design §8.2): a bot glyph on the row, a People sub-line;
  // in place, so a change shows before the next roster render.
  function markBot(node,p){
    const on=snap.agents.length>0 && !!p.uid && treated().has(p.uid)
    const mark=node.querySelector(':scope>.av-botmark'), note=` · You treat ${p.name} as a bot`
    if(on===!!mark) return
    const bare=note.slice(3)
    if(!on){
      mark.remove(); node.querySelector('.av-sub-line.av-botline')?.remove()
      if(node.title===bare) node.title=''
      else if(node.title.endsWith(note)) node.title=node.title.slice(0,-note.length)
      return
    }
    const bot=icon('bot'); bot.classList.add('av-botmark')
    node.append(bot)
    node.title=node.title?node.title+note:bare
    if(node.id.startsWith('member')){
      const name=[...node.children].find(c=>c.tagName==='SPAN' && !c.classList.contains('avatar'))
      name?.append(h('span',{class:'av-sub-line av-botline',text:'Treated as a bot on this PC'}))
    }
  }
  function tile(node,label,p){ if(node && p?.ai) decorateTile(node,p) }

  // ---------- Pause / Play ----------
  // The 026 engine's actions as a fallback (pause = mute; play = unmute,
  // return or resume), so every surface works before the v2 engine lands.
  const LEGACY={pause:()=>'mute',play:v=>v?.why==='moved'?'return':v?.why==='owner'?'unmute':'resume'}
  async function act(agentId,action,extra={}){
    const {quiet,...rest}=extra
    let r=await call('control',{agentId,action,...rest})
    if(r?.error==='Unavailable' && LEGACY[action]) r=await call('control',{agentId,action:LEGACY[action](viewOf(live.get(agentId))),...rest})
    if(r?.error && !quiet) warn(r.error)
    refreshSoon()
    return r
  }
  // One click on your own agent anywhere (§4.1). Switching: nothing. Held:
  // a Play attempt; if the engine refuses, the menu opens with the reason.
  async function pausePlay(agentId,from){
    const l=live.get(agentId), v=viewOf(l)
    if(!v || v.state==='switching') return null
    if(v.state==='live' || v.state==='speaking'){ player.stop(agentId); return act(agentId,'pause') }
    // Moved away by someone: Play brings it back to your channel (engine 'return').
    // A Play refused by a limit holds the agent (r.held): the menu opens with
    // the Raise limit action instead of a generic notice.
    const r=await act(agentId,v.why==='moved'?'return':'play',{quiet:true})
    if(r?.error){ if(v.state==='held' || r.held) openAgentMenu(agentId,{anchor:from}); else warn(r.error) }
    return r
  }
  // The global key (Settings › Keybinds, "Pause/Play my AI agents"): your
  // agents in this channel; any that hears pauses them all, else all play.
  // The v2 engine handles the global key itself (aiRuntime.toggleAll); this
  // covers an in-app trigger: one control for all agents, else per agent.
  hotkeys.on('aiToggle',async()=>{
    const r=await call('control',{all:true,action:'toggle'})
    if(!r?.error){ refreshSoon(); return }
    const s=state()
    const mine=[...live.values()].filter(l=>l.mode==='local' || s && s.people.some(p=>p.id===l.clientID && p.channel===s.channel))
    const views=mine.map(l=>[l,viewOf(l)]).filter(([,v])=>v && v.state!=='switching')
    const playing=views.filter(([,v])=>v.state==='live' || v.state==='speaking')
    for(const [l] of playing.length?playing:views) void pausePlay(l.agentId)
  })
  // A menu pick: saved to the agent and applied live by the engine, as one
  // control action in the engine's shape (ai-agents-v2-engine-027 DOCS 3.2,
  // e.g. {action:'model', model, target?:'text'}). `ctl` null, or an engine
  // without that action: one save instead (a live agent applies a save at once
  // on the v2 engine; the 026 engine on its next join).
  async function choose(agentId,ctl,patch){
    let r=ctl?await call('control',{agentId,...ctl}):{error:'Unavailable'}
    if(r?.error==='Unavailable' && patch && agentById(agentId)){
      const d=fromAgent(agentById(agentId)); patch(d)
      r=await call('save',payload(d))
      if(r?.warning) warn(r.warning)
    }
    if(r?.error || r?.note) warn(r.error || r.note)
    refreshSoon()
    return r
  }
  // What this engine stores (older engines lack the newer fields): a control
  // the engine cannot honour is shown disabled, never as a dead switch.
  const hasField=(a,k)=>!!a && (Object.prototype.hasOwnProperty.call(a,k) || !!a.group && Object.prototype.hasOwnProperty.call(a.group,k))
  const engineHas=k=>snap.agents.some(a=>hasField(a,k))
  // Today's limit reached: raise this agent's daily limit by $1 (a saved
  // setting, shown as such), then play.
  async function raiseAndPlay(agentId){
    const a=agentById(agentId)
    if(!a) return
    const d=fromAgent(a); d.limits.dailyUSD=raisedDaily(a)
    const s=await call('save',payload(d))
    if(s?.error) return warn(s.error)
    await refresh()
    return act(agentId,'play')
  }
  function openAgentMenu(agentId,{anchor,x,y}={}){
    const l=live.get(agentId)
    if(!l) return false
    const r=anchor?.getBoundingClientRect?.()
    const at={anchor,x:x ?? (r?r.left:undefined),y:y ?? (r?r.bottom+4:undefined)}
    if(l.mode==='local' || l.clientID==null) return openSectionMenu(agentSection(agentId,null),at)
    return openPersonMenu(l.clientID,at)
  }

  // ---------- the right-click AI menu (design §4.3 - §4.5, §8) ----------
  registerMenuSection((person,{self})=>{
    const s=state(), p=!self && person && s?.people.find(q=>q.id===person.id)
    if(!p) return null
    const l=p.ai && p.ownAi ? ownLive(p) : null
    if(l) return agentSection(l.agentId,p)
    if(p.ai) return {head:otherHead(p)}
    if(snap.agents.length && /^[A-Za-z0-9+/=_-]{8,64}$/.test(p.uid||'')) return {afterMute:[{node:treatRow(p)}]}
    return null
  })
  function otherHead(p){
    const o=otherInfo.get(p.id)
    return h('div',{class:'av-hd is-other'},h('span',{class:'oa-av is-ai','aria-hidden':'true',text:initials(base(p.name))}),
      h('div',{class:'av-who'},h('div',{class:'av-name'},h('b',{text:p.name}),p.isRecording?h('span',{class:'oa-bug is-rec',text:'Hears'}):h('span',{class:'oa-bug is-plate',text:'AI'})),
        h('div',{class:'av-meta',text:o?`Agent of ${o.owner} · via ${o.provider}`:'AI agent of someone here'}),
        h('div',{class:'av-meta is-3',text:p.isRecording?'Hears this channel while it is here':'Paused. It hears nothing now.'}),
        h('div',{class:'av-ro'},icon('lock'),h('span',{text:o?`Only ${o.owner} can pause or change it.`:'Only its owner can pause or change it.'}))))
  }
  function treatRow(p){
    const b=h('button',{type:'button',role:'menuitemcheckbox',tabindex:'-1',class:'umCheck av-bot','aria-checked':String(treated().has(p.uid))},
      h('span',null,'Treat as bot',h('small',{text:`Your AI agents don't count ${p.name} as someone listening. Only on this PC.`})),
      h('span',{class:'umBox','aria-hidden':'true'}))
    b.addEventListener('click',()=>{ const on=b.getAttribute('aria-checked')!=='true'; b.setAttribute('aria-checked',String(on)); setTreated(p.uid,on) })
    return b
  }
  // The header: who, state, provider · model, spend today (or the reason).
  function menuHead(agentId){
    const av=h('span',{class:'oa-av is-ai','aria-hidden':'true'}), nm=h('b'), row=h('div',{class:'av-name'},nm)
    const meta=h('div',{class:'av-meta'}), meta3=h('div',{class:'av-meta is-3'})
    const node=h('div',{class:'av-hd'},av,h('div',{class:'av-who'},row,meta,meta3))
    function paint(){
      const l=live.get(agentId), a=agentById(agentId)
      if(!l || !a) return
      const v=viewOf(l), today=money(todayUSD(agentId)), n=a.name
      if(node.dataset.aiState!==v.state) node.dataset.aiState=v.state
      setText(av,initials(n)); av.classList.toggle('is-talk',v.state==='speaking')
      setText(nm,l.mode==='local'?`${n} · just you`:nickOf(a))
      // A1 Reconnecting: a neutral bug (not amber: nothing for you to do).
      const bug=v.state==='held'?['oa-bug is-attn',HELD_TAIL[v.why]||'Paused']:v.retry?['oa-bug is-plate','Reconnecting']:l.recording && ['live','speaking'].includes(v.state)?['oa-bug is-rec','Hears']:null
      const old=row.querySelector('.oa-bug')
      if(!bug) old?.remove()
      else if(!old) row.append(h('span',{class:bug[0],text:bug[1]}))
      else { if(old.className!==bug[0]) old.className=bug[0]; setText(old,bug[1]) }
      // The engine's live summary names what is really running (v2).
      const model=typeof l.model==='string' && l.model?l.model:modelOf(a)
      setText(meta,`${v.state==='held'?'Paused · ':''}${typeof l.providerName==='string' && l.providerName?l.providerName:providerName(a)}${model?` · ${model}`:''}`)
      const retiring=typeof l.retires==='string' && l.retires?{shutdown:l.retires}:catalogs.get(a.voice?.provider==='pipeline' || a.mode==='text'?a.text?.credentialId:a.voice?.credentialId)?.models?.find(m=>m.id===model && m.shutdown)
      const listen=listenOf(a), wake=(a.triggers?.wakeWord||a.name).trim()
      let third, attn=false, wrap=false
      const prov=typeof l.providerName==='string' && l.providerName?l.providerName:providerName(a)
      if(v.state==='held'){ attn=true; third=v.why==='budget' && dailyHeld(v)?`${today} today, your daily limit. Nothing is sent.`:sentence(heldReason(v,a),'Nothing is sent') }
      else if(v.state==='switching') { third=v.joining?'Joining':v.retry?(v.attempt?`The connection to ${prov} dropped. Trying again, ${v.attempt} of ${v.of||3}. Conversation kept.`:'Reconnecting'):v.to?`Switching to ${v.to}`:'Switching'; wrap=!v.joining && !!v.retry }
      else if(v.state==='paused') third=v.why==='empty'?(l.mode==='local'?"Stopped: you're not listening. Play when you're back.":'Paused · nobody is listening · $0 now'):'Paused by you · $0 now'
      else if(v.state==='speaking'){
        // Answers B: the running answer's time and cost, live.
        const s=l.answerSince?Math.max(0,Math.floor((Date.now()-l.answerSince)/1000)):null
        third=s===null?`Speaking · ${today} today`:`Speaking ${Math.floor(s/60)}:${String(s%60).padStart(2,'0')} · ${money(l.answerUSD)} this answer`
        clearTimeout(node.tick); node.tick=setTimeout(()=>{ if(node.isConnected) paint() },1000)
      }
      else if(l.state==='listening' && l.speaker) third=`Listening to ${l.speaker}`
      // A4: started over without the refused conversation (for two minutes).
      else if(l.fresh && Date.now()-l.fresh.at<120000) third=`Started fresh · ${listen==='open'?'listening to everyone':listen==='name'?`listening for "${wake}"`:'Push-to-Ask only'}`
      else third=listen==='open'?`Listening to everyone · ${today} today`:`${today} today · ${listen==='name'?`listening for "${wake}"`:'Push-to-Ask only'}`
      if(retiring && !attn && v.state!=='switching'){ third=`Retires ${dateText(retiring.shutdown)} · switch it under Model`; attn=true }
      setText(meta3,third)
      meta3.className='av-meta '+(attn?'is-attn':wrap?'is-3 is-wrap':'is-3')
    }
    return {node,paint}
  }
  // The whole menu for one of your agents (p: its TeamSpeak client; null for
  // the Local Assistant, which has no volume or user info).
  function agentSection(agentId,p){
    const a0=agentById(agentId), hd=menuHead(agentId), local=!p
    const utilities=cls=>[
      {icon:'scroll-text',label:'Show transcript',className:cls,run:()=>drawer.open(agentId)},
      {icon:'rotate-ccw',label:'Reset conversation',className:cls,title:'Forgets the conversation; settings stay',run:()=>void act(agentId,'reset')},
      {icon:'settings',label:'Edit settings…',className:cls,run:()=>openStudio(agentId)},
      p?{builtin:'sendMessage',className:cls}:null,
    ].filter(Boolean)
    const items=[
      {separator:true},
      {id:'aiMiPause',primary:true,icon:'pause',label:'Pause',sub:'',run:()=>void menuPlay(agentId)},
      {id:'aiMiStop',icon:'square',label:'Stop speaking',value:'keeps listening',run:()=>{ player.stop(agentId); void act(agentId,'stop') }},
      // alpha.12 held states (design Pass 1c): A5 Try again and Report as
      // wrong, A2 Copy details. Hidden unless they apply.
      {id:'aiMiRetry',icon:'refresh-cw',label:'Try again',value:'sometimes passes',run:()=>void act(agentId,'play')},
      {id:'aiMiReport',icon:'flag',label:'Report as wrong',value:'',keep:true,run:()=>{ const n=document.getElementById('aiMiReport'); void reportWrong(agentId,null).then(r=>{ if(!r?.error && n){ setText(n.querySelector('.lbl')||n.querySelector('b'),`Reported to ${providerName(agentById(agentId))}`); const v0=n.querySelector('.av-val'); if(v0) setText(v0,''); n.setAttribute('aria-disabled','true') } }) }},
      {id:'aiMiCopy',icon:'copy',label:'Copy details',value:'',run:()=>{ const p=pauseOf(live.get(agentId)); void navigator.clipboard?.writeText(`${p?.message||''}${p?.details?` (${p.details})`:''}`).catch(()=>{}) }},
      {separator:true},
      {id:'aiMiModel',icon:'cpu',label:'Model',value:'',submenu:ctx=>modelMenu(agentId,ctx)},
      {id:'aiMiKey',icon:'key-round',label:'API key',value:'',submenu:()=>keyMenu(agentId)},
      {id:'aiMiVoice',icon:'audio-waveform',label:'Voice',value:'',submenu:ctx=>voiceMenu(agentId,ctx)},
      {id:'aiMiAnswers',icon:'list',label:'Answers',value:'',submenu:()=>answersMenu(agentId)},
      {id:'aiMiGroup',icon:'messages-square',label:'Talked over',value:'',submenu:()=>groupMenu(agentId)},
      {separator:true},
      {id:'aiMiListen',icon:'ear',label:'Listens to',value:'',submenu:()=>listenMenu(agentId)},
      {id:'aiMiWho',icon:'users',label:'Who can ask',value:'',submenu:()=>whoMenu(agentId)},
      {id:'aiMiMode',icon:'layers',label:'Mode',value:'',submenu:()=>modeMenu(agentId)},
      {id:'aiMiFollow',icon:'arrow-left-right',label:'When I switch channels',submenu:()=>followMenu(agentId)},
      {id:'aiMiEmpty',icon:'door-open',label:'When the channel empties',submenu:()=>emptyMenu(agentId)},
      {separator:true,className:'av-wide-only'},
      ...utilities('av-wide-only'),
      ...(p?[{separator:true,className:'av-wide-only'},{builtin:'volume',className:'av-wide-only'},{builtin:'mute',className:'av-wide-only'},{builtin:'userInfo',className:'av-wide-only'}]:[]),
      // Short windows (max-height 700 px): the rows above fold into More.
      {id:'aiMiMore',icon:'ellipsis',label:'More',className:'av-short-only',submenu:()=>({label:'More',className:'is-narrow',
        items:[...utilities(''),...(p?[{separator:true},{builtin:'volume',set:'more'},{builtin:'mute',set:'more'},{builtin:'userInfo'}]:[])]})},
      {separator:true},
      {id:'aiMiDismiss',icon:'log-out',label:local?'Dismiss':`Dismiss from ${channelName()||'this channel'}`,className:'is-end',run:()=>void dismiss(agentId)},
    ]
    return {replace:true,className:'aiMenu',label:`Actions for ${a0?nickOf(a0):'your agent'}`,backLabel:a0?.name||'Back',head:hd.node,items,
      update(){
        const root=hd.node.parentElement, l=live.get(agentId), a=agentById(agentId)
        if(!root) return
        if(!l || !a) return void closeMenus()
        hd.paint()
        const v=viewOf(l), q=id=>root.querySelector('#'+id)
        const val=(id,text)=>{ const n=q(id)?.querySelector('.av-val'); if(n) setText(n,text) }
        const pp=q('aiMiPause')
        if(pp){
          const playing=v.state==='live' || v.state==='speaking', more=v.state==='held' && dailyHeld(v) && a.limits?.dailyUSD>0
          const pv=prim(v,a,playing,more)
          retarget(pp.firstElementChild,pv.icon)
          pp.classList.toggle('lf-stroke',!!pv.stroke)
          setText(pp.querySelector('b'),pv.label)
          setText(pp.querySelector('small'),pv.sub)
          if(v.state==='switching' && !v.retry) pp.setAttribute('aria-disabled','true'); else pp.removeAttribute('aria-disabled')
        }
        const stop=q('aiMiStop'); if(stop) stop.hidden=v.state!=='speaking'
        const held=v.state==='held'
        const retry=q('aiMiRetry'); if(retry) retry.hidden=!(held && v.why==='filtered')
        const rep=q('aiMiReport')
        if(rep){
          rep.hidden=!(held && v.why==='filtered' && (v.p?.report || v.p?.reported))
          val('aiMiReport',v.p?.reported?'':`to ${providerName(a)}`)
          setText(rep.querySelector('.lbl')||rep.querySelector('b'),v.p?.reported?`Reported to ${providerName(a)}`:'Report as wrong')
          if(v.p?.reported) rep.setAttribute('aria-disabled','true'); else rep.removeAttribute('aria-disabled')
          rep.title='Sends '+providerName(a)+' the ID of the blocked text so it can review the rule.'
        }
        const copy=q('aiMiCopy'); if(copy) copy.hidden=!(held && v.why==='offline')
        const text=a.mode==='text'
        val('aiMiAnswers',ANSWERS_TEXT[a.answers]||'No limit')
        val('aiMiModel',modelOf(a)||'Default')
        val('aiMiKey',keyLabel(a))
        val('aiMiVoice',text?'No voice':cap(voiceOf(a))||'Default')
        if(text) q('aiMiVoice')?.setAttribute('aria-disabled','true'); else q('aiMiVoice')?.removeAttribute('aria-disabled')
        val('aiMiGroup',groupOf(a).bargeIn==='finish'?'Finishes its answer':'Stops when anyone talks')
        if(l.gateNote) q('aiMiGroup')?.setAttribute('title',l.gateNote==='ears-unavailable'?`Local listening is off: "${a.name}, stop" works by click or key only.`:'This provider does not report what it hears, so your PC hears the name first.')
        val('aiMiListen',text?'@mentions':LISTEN_TEXT[listenOf(a)])
        val('aiMiWho',WHO_TEXT[a.audience]||'')
        val('aiMiMode',MODE_TEXT[a.mode]||'')
        val('aiMiFollow',a.channelSwitch==='stay'?'Stays':a.channelSwitch==='dismiss'?'Leaves':'Follows')
        val('aiMiEmpty',onEmptyOf(a)==='leave'?'Leaves':'Pauses')
      }}
  }
  const keyLabel=a=>{
    if(a.voice?.provider==='pipeline' && a.mode!=='text') return 'Pipeline'
    return credById(a.mode==='text'?a.text?.credentialId:a.voice?.credentialId)?.label || 'No key'
  }
  // The primary row for each state (design Pass 1c): what fixes it, first.
  function prim(v,a,playing,more){
    const p=providerName(a), n=a.name
    if(v.state==='switching' && v.retry) return {icon:'pause',label:'Stop trying and pause',sub:'Keeps the conversation. Play when you want it back.'}
    if(v.state==='held'){
      if(v.why==='filtered') return {icon:'pencil',stroke:true,label:'Edit instructions…',sub:`The filter checks them each time ${n} connects.`}
      if(v.why==='balance' && DASHBOARD[a.voice?.provider]) return {icon:'external-link',stroke:true,label:`Open ${p} dashboard`,sub:`Add credit there, then play ${n}.`}
      if(v.why==='key') return {icon:'key-round',stroke:true,label:'Fix the key…',sub:'Opens your saved keys.'}
      if(v.why==='offline') return {icon:'play',label:'Reconnect',sub:'Keeps the conversation.'}
      if(more){ const raised=money(raisedDaily(a)); return {icon:'play',label:`Play, raise the daily limit to ${raised}`,sub:`Saves ${n}'s daily limit as ${raised}. Change it in Settings.`} }
    }
    if(playing) return {icon:'pause',label:'Pause',sub:v.state==='speaking'?'Stops talking and closes the connection.':'Stops listening, even for its name, and closes the connection. Costs nothing.'}
    return {icon:'play',label:'Play',sub:v.state==='switching'?'Wait a moment.':v.why==='moved'?'Brings it back to your channel and opens the connection again.':'Opens the connection again and keeps the conversation.'}
  }
  async function menuPlay(agentId){
    const l=live.get(agentId), v=viewOf(l), a=agentById(agentId)
    if(v?.state==='switching' && v.retry) return act(agentId,'pause')
    if(v?.state==='held' && a){
      if(v.why==='filtered') return openStudio(agentId,'#aiInstructions')
      if(v.why==='balance' && DASHBOARD[a.voice?.provider]) return askLink?.(DASHBOARD[a.voice.provider])
      if(v.why==='key'){ openStudio(); return showKeys() }
      if(dailyHeld(v) && a.limits?.dailyUSD>0) return raiseAndPlay(agentId)
    }
    return pausePlay(agentId)
  }

  // ---------- submenus ----------
  const grp=text=>({node:h('div',{class:'av-grp'},h('span',{text}))})
  const subhd=(title,small)=>({node:h('div',{class:'av-subhd'},h('b',{text:title}),small?h('small',{text:small}):null)})
  const hint=(...parts)=>({node:h('p',{class:'av-hint'},...parts)})
  const radio=(label,sub,checked,run,extra={})=>({kind:'opt',role:'menuitemradio',label,sub,checked,run,...extra})
  const check=(label,sub,checked,run)=>({kind:'opt',role:'menuitemcheckbox',box:true,keep:true,label,sub,checked,run})
  // Voice model lists per saved key (main fetches and classifies; only ids,
  // kinds and dates reach the page). Cached until Refresh list.
  const catalogs=new Map()   // credentialId -> {at, models, voices, error, loading}
  const guessKind=id=>/realtime/i.test(id)?'realtime':/(^|[-_])live([-_.]|$)/i.test(id)?'live':/voice/i.test(id)?'realtime':/transcribe|whisper|scribe|ink-/i.test(id)?'stt':/tts|sonic|eleven_(v\d|flash|turbo|multilingual)/i.test(id)?'tts':'text'
  function loadCatalog(cid,{refresh=false}={}){
    const have=catalogs.get(cid)
    if(have?.loading) return have.loading
    const job=(async()=>{
      let r=await call('catalog',{credentialId:cid,refresh})
      // An engine without the catalog: the plain list, classified here.
      if(r?.error==='Unavailable'){
        const m=await call('models',{credentialId:cid})
        r=m?.error?m:{models:(m.models||[]).map(id=>({id:String(id),kind:guessKind(String(id))}))}
      }
      if(r?.error) return {error:r.error}
      return {at:Number.isFinite(r.checkedAt)?r.checkedAt:Date.now(),error:null,defaults:r.defaults && typeof r.defaults==='object'?r.defaults:null,
        models:(Array.isArray(r.models)?r.models:[]).filter(m=>m && typeof m.id==='string' && MODEL_ID.test(m.id)).map(m=>({...m,kind:m.kind||guessKind(m.id)})).slice(0,500)}
    })().then(v=>{ catalogs.set(cid,{...catalogs.get(cid),...v,loading:null}); return v },()=>{ catalogs.set(cid,{...catalogs.get(cid),loading:null}); return {error:'The list could not be loaded.'} })
    catalogs.set(cid,{...have,loading:job})
    return job
  }
  // The voices of one key, asked for anew each time. If that fails, the list
  // it had stays and the reason is shown.
  function loadVoices(cid){
    const have=catalogs.get(cid)
    if(have?.voicesLoading) return have.voicesLoading
    const job=call('voices',{credentialId:cid}).then(r=>{
      const v=r?.error?{voicesError:r.error}:{voicesAt:Date.now(),voicesError:null,voices:(r?.voices||[]).filter(x=>x && typeof x.id==='string' && VOICE_ID.test(x.id))}
      catalogs.set(cid,{...catalogs.get(cid),...v,voicesLoading:null}); return v
    })
    catalogs.set(cid,{...have,voicesLoading:job})
    return job
  }
  const modelIn=(cid,model)=>(catalogs.get(cid)?.models||[]).find(m=>m.id===model)
  // Only SpicyAPI ties voices to models.
  const perModel=cid=>credById(cid)?.provider==='spicyapi'
  // What can be chosen: the voices `model` speaks, on this key.
  function voicesFor(cid,model){
    const all=catalogs.get(cid)?.voices, p=credById(cid)?.provider
    if(all?.length) return all.filter(v=>!v.models || v.models.includes(model))
    return p==='openai'?OPENAI_VOICES.map(id=>({id})):p==='spicyapi' && /^spicy-(live-2|voice-3)/.test(model)?SPICY_VOICES.map(id=>({id})):[]
  }
  const speechModelOf=tts=>tts?.model || catalogs.get(tts?.credentialId)?.defaults?.tts || DEFAULT_MODEL.tts[credById(tts?.credentialId)?.provider] || ''
  function defaultVoiceOf(cid,model){
    const c=catalogs.get(cid), m=modelIn(cid,model)
    if(m?.ownVoices) return ''   // your own voices: none is a default
    return m?.voice || (m?.kind==='tts'?c?.defaults?.ttsVoice:'') || DEFAULT_MODEL.voice[credById(cid)?.provider] || ''
  }
  const voiceNow=(cid,model,voice)=>voice || defaultVoiceOf(cid,model)
  const voiceLabel=v=>v.name && v.name!==v.id?v.name:cap(v.id)
  const voiceFact=v=>[v.own?'Your voice':'',v.name && v.name.toLowerCase()!==v.id.toLowerCase()?v.id:''].filter(Boolean).join(' · ')
  // Elsewhere a voice ID of your own needn't be on the list to work.
  const unlisted=(cid,model)=>perModel(cid)?`Not on ${model}`:'Your own voice ID'
  const voicesTitle=(cid,model,n)=>`${n} voice${n===1?'':'s'} on ${perModel(cid)?model:credById(cid)?.label||'this key'}`
  const voicesLine=cid=>{ const c=catalogs.get(cid); return c?.voicesLoading?'Loading the list…':c?.voicesError?`${c.voicesError}${c.voices?' This is the list from before.':''}`:c?.voicesAt?`Checked ${ago(c.voicesAt)}`:'Not loaded yet' }
  // SpicyAPI's own note on Spicy Voice 1 (heard 2026-12-22: Marcus, Peter and
  // Ryan are one voice), which looks like a change that did nothing.
  const sharedVoices=(cid,model)=>perModel(cid) && model==='spicy-voice-1'?'SpicyAPI speaks several of these names with the same voice.':''
  // A replaced key may belong to another account: its lists go.
  const forget=cid=>{ catalogs.delete(cid); prefetched.delete(cid) }
  // Owner direction (2026-12-19): a key that is saved, or chosen in the
  // editor, brings its live models AND voices at once (no Fetch / Load
  // voices click). Once per key per session; Refresh asks again.
  const prefetched=new Set()
  function prefetch(cid){
    if(!cid || prefetched.has(cid) || !credById(cid)) return
    prefetched.add(cid)
    void (async()=>{
      const cat=await loadCatalog(cid)
      if(!cat?.error && !catalogs.get(cid)?.voicesAt) await loadVoices(cid)
      studio.sync?.()
    })()
  }
  const ago=t=>{ const s=Math.max(0,Math.round((Date.now()-t)/1000)); return s<60?'just now':s<3600?`${Math.round(s/60)} min ago`:`${Math.round(s/3600)} h ago` }
  const stamp=m=>{ const t=typeof m.created==='number'?(m.created<1e12?m.created*1000:m.created):Date.parse(m.created||''); return Number.isFinite(t)?t:0 }
  function modelFact(m){
    const proto=m.protocol || (m.kind==='live'?(/^gpt-live/.test(m.id)?'GPT-Live':'Live'):m.kind==='realtime'?'Realtime':m.kind==='stt'?'Speech to text':m.kind==='tts'?'Speech':'Text')
    const fact=m.note || (m.billing==='minute'?'billed per minute':m.alias?'always the latest':/[-_]mini(\b|_|$)/.test(m.id)?'smaller, cheaper':'')
    return [proto,m.created?dateText(m.created):'',fact].filter(Boolean).join(' · ')
  }
  // Newest (180 days, newest first), then the rest, then Retiring (§4.5).
  // The engine's catalog carries no release dates: there, Newest is every
  // current model in the engine's order and the rest are the legacy ones.
  // supported:false (e.g. WebRTC-only GPT-Live) is listed but cannot be picked.
  function modelRows(cid,kinds,current,pick,{groups=true,allTitle='All voice models'}={}){
    const list=(catalogs.get(cid)?.models||[]).filter(m=>kinds.includes(m.kind))
    const sub=m=>m.shutdown?`Retires ${dateText(m.shutdown)}`:m.current?'Current model':m.supported===false?`${modelFact(m)} · not in Soundstage yet`:modelFact(m)
    const opt=m=>radio(m.id,sub(m),m.id===current,()=>pick(m.id),
      {subClass:m.shutdown?'is-attn':'',subIcon:m.shutdown?'clock':null,className:'is-mono',disabled:m.supported===false && m.id!==current})
    const rows=[]
    if(current && !list.some(m=>m.id===current)) rows.push(opt({id:current,current:true}))
    const dated=list.some(m=>stamp(m)>0)
    const retiring=list.filter(m=>m.shutdown), cut=Date.now()-180*864e5
    const isFresh=m=>dated?stamp(m)>=cut:!m.legacy
    const fresh=list.filter(m=>!m.shutdown && isFresh(m)).sort((x,y)=>dated?stamp(y)-stamp(x):0)
    const rest=list.filter(m=>!m.shutdown && !isFresh(m)).sort((x,y)=>x.id.localeCompare(y.id))
    if(!groups) return [...rows,...[...fresh,...rest,...retiring].map(opt)]
    if(fresh.length) rows.push(grp('Newest'),...fresh.map(opt))
    if(rest.length) rows.push(grp(fresh.length?allTitle:'Voice models'),...rest.map(opt))
    if(retiring.length) rows.push(grp('Retiring'),...retiring.map(opt))
    return rows
  }
  const catalogLine=(cid,kinds)=>{
    const c=catalogs.get(cid)
    if(c?.loading && !c.at) return 'Loading the list…'
    if(c?.error) return c.error
    if(!c?.at) return 'Not loaded yet'
    return `Checked ${ago(c.at)} · ${(c.models||[]).filter(m=>kinds.includes(m.kind)).length} found`
  }
  // The engine's live model swap covers the voice model and the text model;
  // pipeline speech models are saved (null = save only).
  const modelCtl=(role,model)=>!role || role==='voice'?{action:'model',model}:role==='text'?{action:'model',model,target:'text'}:null
  function customModel(agentId,role,patch){
    const a=agentById(agentId)
    promptText({title:'Custom model ID',lead:`Any model ${a?providerName(a):'the provider'} offers on this protocol, including ones released today. If the provider refuses it, ${a?.name||'the agent'} goes back to its current model, paused.`,
      label:'Model ID',placeholder:'e.g. gpt-realtime-3',submit:'Use this model',run:async id=>{
        if(!MODEL_ID.test(id)) return {error:'Model names use letters, digits and . _ - : / @ + only.'}
        const r=await choose(agentId,modelCtl(role,id),d=>patch(d,id))
        return r?.error?{error:r.error}:{done:`${a?.name||'The agent'} switches to ${id}.`}
      }})
  }
  function modelMenu(agentId,ctx){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const pipeline=a.mode==='text' || a.voice?.provider==='pipeline'
    const build=()=>{
      const b=agentById(agentId) || a
      const roles=pipeline?[
        ...(b.mode!=='text'?[['stt','Speech to text',b.voice?.stt?.credentialId,['stt'],b.voice?.stt?.model,(d,id)=>{ d.voice.stt.model=id }]]:[]),
        ['text','Text model',b.text?.credentialId,['text'],b.text?.model || DEFAULT_MODEL.text[credById(b.text?.credentialId)?.provider],(d,id)=>{ d.text.model=id }],
        ...(b.mode!=='text'?[['tts','Speech',b.voice?.tts?.credentialId,['tts'],b.voice?.tts?.model,(d,id)=>{ d.voice.tts.model=id }]]:[]),
      ]:[['voice',null,b.voice?.credentialId,['realtime','live'],modelOf(b),(d,id)=>{ d.voice.model=id }]]
      for(const [, , cid] of roles) if(cid && !catalogs.get(cid)?.at && !catalogs.get(cid)?.loading && !catalogs.get(cid)?.error) void loadCatalog(cid).then(()=>ctx.rebuild(build()))
      const first=roles[0], c=credById(first?.[2])
      const items=[subhd(pipeline?`Models for ${b.name}`:`Voice models on ${c?.label||'no key'}`,first?.[2]?catalogLine(first[2],first[3]):'Choose an API key first')]
      for(const [role,title,cid,kinds,current,patch] of roles){
        if(title) items.push(grp(title))
        if(!cid){ items.push(hint(`No key for ${title?.toLowerCase()||'voice'} yet.`)); continue }
        const pick=id=>void choose(agentId,modelCtl(role,id),d=>patch(d,id))
        items.push(...modelRows(cid,kinds,current,pick,{groups:!title}))
      }
      items.push({separator:true},
        {icon:'refresh-cw',label:'Refresh list',keep:true,run:async()=>{ for(const [, , cid] of roles) if(cid) await loadCatalog(cid,{refresh:true}); ctx.rebuild(build()) }},
        {icon:'text-cursor-input',label:'Custom model ID…',run:()=>{ const [role, , , , ,patch]=roles.find(r=>r[0]==='voice' || r[0]==='text') || roles[0]; customModel(agentId,role==='voice'?null:role,patch) }},
        hint(pipeline?'Applies to the next answer.':`${b.name} stays in the channel, reconnects in a second or two and keeps the conversation.`))
      return {label:'Model',width:320,items}
    }
    return build()
  }
  function keyMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const n=a.name
    if(a.mode==='text'){
      const keys=snap.credentials.filter(c=>TEXT_KINDS.includes(c.provider))
      return {label:'API key',width:320,items:[subhd('Your keys for text','Keys stay on this PC.'),
        ...keys.map(c=>radio(c.label,PROVIDER_NAME[c.provider],c.id===a.text?.credentialId,()=>void choose(agentId,{action:'credential',credentialId:c.id,target:'text'},d=>{ d.text.credentialId=c.id; d.text.model='' }))),
        {separator:true},{icon:'plus',label:'Add a key…',run:()=>{ openStudio(); showKeys() }}]}
    }
    const current=a.voice?.provider==='pipeline'?'pipeline':a.voice?.credentialId
    const sorted=[...snap.credentials].sort((x,y)=>Number(voiceCapable(y))-Number(voiceCapable(x)))
    const items=[subhd('Your keys that can talk','Keys stay on this PC. Only the provider you pick hears the channel.')]
    for(const c of sorted){
      if(voiceCapable(c)) items.push(radio(c.label,KEY_LINE[c.provider==='compat'?compatPreset(c):c.provider]||PROVIDER_NAME[c.provider],c.id===current,
        ()=>void choose(agentId,{action:'credential',credentialId:c.id},d=>{ d.voice.provider=keyKind(c); d.voice.credentialId=c.id; d.voice.model=''; d.voice.voice='' })))
      else items.push(radio(c.label,'Text only. Use it inside a pipeline.',false,null,{disabled:true}))
    }
    const tp=credById(a.text?.credentialId)?.provider
    if(a.text?.credentialId && a.voice?.stt?.credentialId && a.voice?.tts?.credentialId)
      items.push(radio('Pipeline',`Pipeline: speech to text, ${tp==='anthropic'?'Claude':PROVIDER_NAME[tp]||'a text model'}, speech`,current==='pipeline',()=>void choose(agentId,null,d=>{ d.voice.provider='pipeline' })))
    items.push({separator:true},{icon:'plus',label:'Add a key…',run:()=>{ openStudio(); showKeys() }},
      hint(`A new provider means ${n} reconnects and tells the channel, for example `,h('b',{text:`"${n} now uses Google."`})))
    return {label:'API key',width:320,items}
  }
  function voiceMenu(agentId,ctx){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const pipeline=a.voice?.provider==='pipeline', cid=pipeline?a.voice?.tts?.credentialId:a.voice?.credentialId, n=a.name
    const build=()=>{
      const b=agentById(agentId) || a, model=pipeline?speechModelOf(b.voice.tts):modelOf(b), current=voiceNow(cid,model,voiceOf(b))
      const all=voicesFor(cid,model), list=all.slice(0,VOICE_ROWS)
      if(current && !list.some(x=>x.id===current)) list.unshift(all.find(x=>x.id===current) ?? {id:current})
      const set=id=>void choose(agentId,{action:'voice',voice:id},d=>{ if(pipeline) d.voice.tts.voice=id; else d.voice.voice=id })
      const items=[subhd(voicesTitle(cid,model,all.length),cid?voicesLine(cid):'Choose an API key first'),...list.map(x=>radio(voiceLabel(x),voiceFact(x),x.id===current,()=>set(x.id)))]
      if(all.length>VOICE_ROWS) items.push(hint(`${all.length-VOICE_ROWS} more in Settings, with a search box.`))
      if(sharedVoices(cid,model)) items.push(hint(sharedVoices(cid,model)))
      items.push({separator:true})
      if(cid) items.push({icon:'refresh-cw',label:'Refresh list',keep:true,run:()=>void load()})
      items.push({icon:'text-cursor-input',label:'Custom voice ID…',run:()=>promptText({title:'Custom voice ID',lead:'A voice ID from your provider, for example a cloned voice.',label:'Voice ID',submit:'Use this voice',
        run:async id=>{ id=String(id??'').trim(); if(!VOICE_ID.test(id)) return {error:'Voice IDs use letters, digits, single spaces and . _ - only.'}; const r=await choose(agentId,{action:'voice',voice:id},d=>{ if(pipeline) d.voice.tts.voice=id; else d.voice.voice=id }); return r?.error?{error:r.error}:{done:`${n} uses the voice ${id}.`} }})},
        hint(pipeline?'Applies to the next answer.':`Changing voice reconnects ${n} (about 1–2 s).`))
      return {label:'Voice',className:'is-narrow',items}
    }
    const load=async()=>{ const job=loadVoices(cid); ctx.rebuild(build()); await job; ctx.rebuild(build()) }
    if(cid && !(Date.now()-(catalogs.get(cid)?.voicesAt||0)<VOICES_FRESH)) void loadVoices(cid).then(()=>ctx.rebuild(build()))
    return build()
  }
  function groupMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const g=groupOf(a), n=a.name
    // Engine fields (DOCS 3.2): groupGate, followUpSec, groupMode. bargeIn and
    // shortReplies only where the engine stores them; otherwise the engine's
    // fixed behaviour is shown, disabled.
    const set=(ctl,key,value)=>void choose(agentId,ctl,d=>{ d.group={...groupOf(d),[key]:value} })
    const barge=hasField(a,'bargeIn'), handsFree=listenOf(a)==='open'
    const adapt=check(`Talk normally when it's just you`,'Alone with you, no name needed and you can interrupt it.',g.adaptive,on=>set({action:'groupMode',groupMode:on?'adaptive':'always'},'adaptive',!!on))
    const head=[
      subhd(`When someone talks over ${n}`,`Laughs and "nice!" shouldn't cut it off.`),
      radio('Finish its answer',`In a group, only "${n}, stop" or a click cuts it off. Alone with you, it stops when you talk.`,g.bargeIn==='finish',barge?()=>set({action:'bargeIn',bargeIn:'finish'},'bargeIn','finish'):null),
      radio('Stop when anyone talks',barge?'Like a one-on-one call, even in a group.':'Not in this version. Alone with you, it already stops when you talk.',g.bargeIn==='anyone',()=>set({action:'bargeIn',bargeIn:'anyone'},'bargeIn','anyone'),{disabled:!barge})]
    // Hands-free needs no name: the name rows do nothing there (design A).
    if(handsFree) return {label:'Talked over',width:340,items:[...head,{separator:true},adapt]}
    return {label:'Talked over',width:340,items:[...head,
      {separator:true},grp('Who hears its name'),
      radio('The provider',`Default. The voice model hears the channel and answers to "${n}". Your PC still catches "${n}, stop".`,g.gate==='provider',()=>set({action:'groupGate',groupGate:'provider'},'gate','provider')),
      radio('Your PC first',`Cheapest. Nothing is sent until someone says "${n}", then only their question.`,g.gate==='hybrid',()=>set({action:'groupGate',groupGate:'hybrid'},'gate','hybrid')),
      {separator:true},grp('After it answers'),
      check('Follow-up without the name',g.followUpSec?`For ${g.followUpSec} s, the person who asked can keep talking to ${n}.`:`Off. Everyone says "${n}" each time. Set the time in Settings.`,g.followUpSec>0,on=>{
        if(!on && g.followUpSec) lastFollow.set(agentId,g.followUpSec)
        const sec=on?(lastFollow.get(agentId)||4):0
        set({action:'followUpSec',followUpSec:sec},'followUpSec',sec)
      }),
      adapt,
    ]}
  }
  const lastFollow=new Map()   // agentId -> the follow-up seconds before Off
  function triggersFor(a,listen,mention){
    const t=a.triggers||{}
    return {mention:mention ?? t.mention!==false,wakeWord:listen==='name'?((t.wakeWord||'').trim()||a.name):'',pushToAsk:listen==='ptt'?true:t.pushToAsk!==false,open:listen==='open'}
  }
  // Hands-free cost line (design Pass 1c): only engines billed per connected
  // minute show the price (live figure from the engine) and the user's own
  // limits; token-billed engines say a quiet call costs nothing.
  function costLine(agentId){
    const a=agentById(agentId), l=live.get(agentId), per=+l?.perMinute||0
    const model=modelOf(a)||providerName(a)
    if(!(per>0)) return [h('span',{text:`${providerName(a)} bills for what is said and heard, not connected time, so a quiet call costs nothing.`})]
    const lim=a.limits||{}, set=[lim.sessionUSD>0?`${money(lim.sessionUSD)} a session`:'',lim.dailyUSD>0?`${money(lim.dailyUSD)} a day`:''].filter(Boolean)
    const link=h('a',{class:'lf-link',href:'#',text:set.length?'Change limits…':'Set a limit…',on:{click:e=>{ e.preventDefault(); closeMenus(); openStudio(agentId,'#aiLimdailyUSD') }}})
    return [h('span',{text:`${model} bills about ${money(per*60)} an hour while connected, even when nobody talks. ${set.length?`Your limits: ${set.join(', ')}.`:'No spending limit set.'} `}),link]
  }
  function listenMenu(agentId,ctx){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const n=a.name, cur=listenOf(a), key=askKeys()[agentId], chan=channelName()||'this channel'
    const set=(listen,mention)=>{ const t=triggersFor(agentById(agentId)||a,listen,mention); void choose(agentId,{action:'triggers',triggers:t},d=>{ d.triggers={...d.triggers,...t}; d.wakeOn=!!t.wakeWord; d.wakeAuto=false; d.wakeDefault=false }) }
    const per=+live.get(agentId)?.perMinute||0, follow=groupOf(a).followUpSec
    // Hands-free extras (shown under it while it is chosen): the quiet
    // hang-up (per-minute engines only; Never by default), cost, how to stop.
    const extras=[]
    if(cur==='open' && a.mode!=='text'){
      if(per>0){
        let qv=String(a.quietHangup ?? 0)
        const q=seg('Hang up after quiet',QUIET_TEXT.map(([m,t])=>[String(m),t]),()=>qv,
          v=>{ qv=v; void choose(agentId,{action:'quietHangup',quietHangup:+v},d=>{ d.quietHangup=+v }) })
        extras.push({node:h('div',{class:'lf-segrow'},h('span',{text:'Hang up after quiet'}),q)})
      }
      extras.push({node:h('p',{class:'av-hint lf-in'},...costLine(agentId))},
        {node:h('p',{class:'av-hint lf-in',text:`${per>0 && (a.quietHangup>0)?'The next person to talk wakes it again in about 2 s. ':''}"${n}, stop" or a click cuts it off.`})})
    }
    return {label:'Listens to',width:340,items:[
      ...(a.mode==='text'?[]:[
        subhd(`How ${n} takes turns`,'Who it hears, and what it does after it speaks.'),
        radio('Hands-free',`Hears everyone, no name needed. Says all it wants, then listens again by itself. Answers anything said in ${chan}.`,cur==='open',()=>set('open')),
        ...extras,
        {separator:true},
        radio('Its name',`Waits for "${(a.triggers?.wakeWord||n).trim()}".${follow>0?` After an answer, the person who asked can carry on for ${follow} s.`:''}`,cur==='name',()=>set('name')),
        radio('Push-to-Ask',`Only while you hold ${key?keyName(key):'your Push-to-Ask key'}.`,cur==='ptt',()=>set('ptt')),
        {separator:true}]),
      check(`@${n} in chat`,'Typed questions, answered in chat.',a.triggers?.mention!==false,on=>set(listenOf(agentById(agentId)||a),!!on)),
    ]}
  }
  function answersMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const n=a.name, p=providerName(a), cur=a.answers||'full', day=a.limits?.dailyUSD
    const set=v=>void choose(agentId,{action:'answers',answers:v},d=>{ d.answers=v })
    return {label:'Answers',width:320,items:[
      subhd(`How long ${n} talks`,'Applies from its next answer.'),
      radio('No limit',day>0?`Says everything it wants. Only your daily limit (${money(day)}) or ${p} itself ends it.`:`Says everything it wants. Only you or ${p} itself ends it.`,cur==='full',()=>set('full')),
      radio('Short in groups',"About 12 s when two or more people are here, then it offers more. Full answers when it's just you.",cur==='groupShort',()=>set('groupShort')),
      radio('Always short','One to three sentences.',cur==='short',()=>set('short')),
      {separator:true},
      hint(`Cut it off any time: click ${n} or say "${n}, stop".`),
    ]}
  }
  function whoMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const set=v=>void choose(agentId,{action:'audience',audience:v},d=>{ d.audience=v })
    return {label:'Who can ask',className:'is-narrow',items:[
      radio('Everyone in the channel','',a.audience==='everyone',()=>set('everyone')),
      radio('Only me','',a.audience==='owner',()=>set('owner')),
      radio('People I choose…','',a.audience==='allowlist',()=>{ set('allowlist'); openStudio(agentId,'#aiAudience') }),
    ]}
  }
  function modeMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const set=v=>void choose(agentId,{action:'mode',mode:v},d=>{ d.mode=v })
    return {label:'Mode',className:'is-narrow',items:[
      radio('Voice and text','',a.mode==='voice+text',()=>set('voice+text')),
      radio('Voice only','',a.mode==='voice',()=>set('voice')),
      radio('Text only',"It doesn't hear voice.",a.mode==='text',()=>set('text')),
    ]}
  }
  function followMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    const set=v=>void choose(agentId,{action:'channelSwitch',channelSwitch:v},d=>{ d.channelSwitch=v })
    return {label:'When I switch channels',className:'is-narrow',items:[
      radio('Follow me','',a.channelSwitch!=='stay' && a.channelSwitch!=='dismiss',()=>set('follow')),
      radio('Stay here','',a.channelSwitch==='stay',()=>set('stay')),
      radio('Leave','',a.channelSwitch==='dismiss',()=>set('dismiss')),
    ]}
  }
  function emptyMenu(agentId){
    const a=agentById(agentId)
    if(!a) return {items:[]}
    // The owner's rule is leave at once; "Pause and stay listed" only where the
    // engine stores onEmpty (it does not in 027).
    const can=hasField(a,'onEmpty'), cur=onEmptyOf(a), set=v=>void choose(agentId,{action:'onEmpty',onEmpty:v},d=>{ d.onEmpty=v })
    return {label:'When the channel empties',width:320,items:[
      subhd('When nobody is listening',"Nobody in voice, or everyone left is away or deafened. Bots and other AIs don't count."),
      radio('Stop and leave right away','Closes the connection and leaves. Add it back from the AI button.',cur==='leave',can?()=>set('leave'):null),
      radio('Pause and stay listed',can?'Costs nothing. Leaves after 10 minutes.':'Not in this version.',cur==='pause',()=>set('pause'),{disabled:!can}),
    ]}
  }

  // ---------- toasts (held, left; design §3.2, §5.3) ----------
  const toasts=(()=>{
    // Clip That's stack when it is there (one corner for all toasts).
    const stack=()=>document.querySelector('.ct-toasts') ?? document.body.appendChild(h('div',{class:'ct-toasts','aria-live':'polite'}))
    function show({key,title,ic,body,actions=[],attn=false}){
      if(key) for(const old of document.querySelectorAll('.ct-toasts [data-ai-toast]')) if(old.dataset.aiToast===key) old.remove()
      let timer=0
      const done=()=>{ clearTimeout(timer); node.remove() }
      const close=h('button',{type:'button',class:'oa-icbtn x','aria-label':'Close',title:'Close',on:{click:done}},icon('close'))
      const node=h('div',{class:'oa-toast'+(attn?' is-attn':''),role:attn?'alert':'status','data-ai-toast':key||''},
        h('div',{class:'oa-toast__hd'},icon(ic),h('span',{class:'ct-title',text:title}),close),h('p',{text:body}),
        // keep: the toast stays and the action gets its button (Report as wrong).
        actions.length?h('div',{class:'act'},...actions.map(([label,fn,primary,ic2,keep])=>h('button',{type:'button',class:'oa-btn oa-btn--sm '+(primary?'oa-btn--primary':'oa-btn--quiet'),
          on:{click:e=>{ if(keep){ arm(); fn?.(e.currentTarget) } else { done(); fn?.() } }}},ic2?icon(ic2):null,h('span',{text:label})))):null)
      // Status toasts leave after 6 s, only once the pointer and focus left.
      const arm=()=>{ clearTimeout(timer); if(!attn) timer=setTimeout(()=>{ if(node.matches(':hover,:focus-within')) arm(); else done() },6000) }
      node.addEventListener('mouseleave',arm); node.addEventListener('focusout',arm)
      node.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.stopPropagation(); done() } })
      stack().append(node); arm()
    }
    // Closes a toast by key (e.g. the held toast once its agent left).
    function drop(key){ for(const old of document.querySelectorAll('.ct-toasts [data-ai-toast]')) if(old.dataset.aiToast===key) old.remove() }
    return {show,drop}
  })()
  // Report as wrong (design Pass 1c): the blocked text's ID goes to the
  // provider, only on this click. Then "Reported to SpicyAPI", disabled.
  async function reportWrong(agentId,button){
    const p=providerName(agentById(agentId))
    if(button){ button.disabled=true; setText(button.querySelector('span')||button,'Reporting…') }
    const r=await call('control',{agentId,action:'report'})
    if(r?.error){ if(button){ button.disabled=false; setText(button.querySelector('span')||button,'Report as wrong') } warn(r.error); return r }
    if(button) setText(button.querySelector('span')||button,`Reported to ${p}`)
    const l=live.get(agentId); if(l){ l.reported=true; if(l.paused && typeof l.paused==='object') l.paused={...l.paused,report:false,reported:true} }
    paint(); refreshSoon()
    return r
  }
  function notice(agentId,value){
    if(typeof value.body!=='string' || !value.body) return
    const l=live.get(agentId)
    if(l && value.kind==='fresh') l.fresh={at:Date.now()}
    toasts.show({key:'notice-'+agentId,ic:'rotate-ccw',title:String(value.title||'Your agent reconnected'),body:value.body,
      actions:[['Show transcript',()=>drawer.open(agentId),false,'scroll-text'],
        ...(value.report?[['Report as wrong',btn=>void reportWrong(agentId,btn),false,'flag',true]]:[])]})
    paint()
  }
  // Held by today's limit: once per pause (role=alert).
  const heldSeen=new Map()
  function watchHeld(){
    for(const [id,l] of live){
      const v=viewOf(l), key=v?.state==='held'?`${v.why}|${v.p?.since ?? ''}`:''
      const prev=heldSeen.get(id) ?? ''
      heldSeen.set(id,key)
      // Played again (or held for another reason): the limit toast is stale.
      if(prev && !key.startsWith('budget|')) toasts.drop('held-'+id)
      if(!key || key===prev || v.why!=='budget') continue
      const a=agentById(id), n=a?.name||'Your agent'
      toasts.show({key:'held-'+id,attn:true,ic:'circle-alert',title:`${n} paused: today's limit`,
        body:`${n} reached ${money(a?.limits?.dailyUSD ?? 0)}, your daily limit, and closed its connection. Nothing is sent until you play it again.`,
        actions:[[`Raise limit to ${money(raisedDaily(a))} and play`,()=>void raiseAndPlay(id),true],['Change limit',()=>openStudio(id,'#aiLimdailyUSD')]]})
    }
    // Dismissed or left: its held toast goes with it.
    for(const id of [...heldSeen.keys()]) if(!live.has(id)){ heldSeen.delete(id); toasts.drop('held-'+id) }
  }
  // Left an empty channel: "Add <Name> back" once you listen there again.
  let leftPending=[]
  // When you stopped listening (Browse, Away, deafened): an empty leave right
  // after that is yours, not "Everyone else left voice" (QA LOW-5).
  let ownerOn=false, ownerOffAt=0
  function ownerKind(){
    const s=state(), me=s?.people.find(p=>p.id===s.self), v=voice()
    return !s || !me ? 'gone' : s.browsing?'browse':v?.deaf || me.deaf?'deaf':me.isAway?'away':''
  }
  function trackOwner(){
    const on=!ownerKind()
    if(ownerOn && !on) ownerOffAt=Date.now()
    ownerOn=on
  }
  function leftEmpty(id,was){
    const s=state()
    const x={agentId:id,mode:was.mode,channel:s?.channel,channelName:channelName(),cause:'',ownerOn,at:Date.now()}
    leftPending=[...leftPending.filter(y=>y.agentId!==id),x]
    // The roster can trail the engine's event a moment: name the cause after.
    setTimeout(()=>{ x.cause=leaveCause(x); checkLeft() },800)
  }
  function leaveCause(x){
    const kind=ownerKind()
    if(!kind || kind==='gone') return 'others'
    // A private agent hears only you; else yours if you stopped just before.
    if(x.mode==='local' || x.ownerOn || ownerOffAt>=x.at-5000) return kind==='deaf'?'deaf':'you-'+kind
    return kind==='away'?'away':kind==='deaf'?'deaf':'others'
  }
  function checkLeft(){
    if(!leftPending.length) return
    const s=state(), me=s?.people.find(p=>p.id===s.self), v=voice()
    if(!s || !v || v.closed || v.deaf || me?.deaf || me?.isAway) return
    const ready=leftPending.filter(x=>x.cause)
    leftPending=leftPending.filter(x=>!x.cause)
    for(const x of ready){
      const a=agentById(x.agentId)
      if(!a || x.channel!==s.channel || Date.now()-x.at>30*60e3) continue
      const n=a.name
      const body={deaf:`You were deafened and nobody else was in voice, so ${n} closed its connection and left. Nothing was sent after that.`,
        away:`Everyone here was away, so ${n} closed its connection and left. Nothing was sent after that.`,
        'you-browse':`You left voice, so ${n} closed its connection and left. Nothing was sent after that.`,
        'you-away':`You went Away, so ${n} closed its connection and left. Nothing was sent after that.`,
        others:`Everyone else left voice, so ${n} closed its connection and left. Nothing was sent after that.`}[x.cause]
      toasts.show({key:'left-'+x.agentId,ic:'door-open',title:`${n} left ${x.channelName||'the channel'}`,body,
        actions:[[`Add ${n} back`,()=>void summon(x.agentId,x.mode==='local'?'local':'companion'),true,'plus'],['Not now',null]]})
    }
  }

  // ---------- the AI key in the call strip (wave030-expanded SPEC §1) ----------
  // Red while any agent (yours or someone else's) hears this channel.
  function aiKey(){
    const b=$('callAiBtn')
    if(!b?.classList.contains('oa-key')) return
    const s=state(), room=s?.channels?.find(c=>c.id===s.channel)?.name
    const heard=!!s && (s.people.some(p=>p.ai && p.channel===s.channel && p.isRecording) || [...live.values()].some(hearing))
    b.classList.toggle('is-rec',heard)
    tip(b,{name:'AI agents',what:`Bring an agent into ${room || 'this channel'}, or ask one privately.`,tone:heard?'rec':''})
  }
  // ---------- tally rack + Settings nav bug ----------
  function update(){
    const s=state()
    trackOwner()
    recheckChyrons()
    let hears=false
    for(const l of live.values()) if(hearing(l)) hears=true
    tally.navBug('settingsTabAgents',hears?'Hears':null)
    aiKey()
    if(!s){ tally.set('ai',null); return }
    // Your voice agents keep their bug while paused (design §3): the same
    // slot reads "Nova hears", "Nova paused", "Nova switching"; click plays
    // or pauses, right-click opens the AI menu below the bug.
    const list=[]
    for(const p of s.people){
      if(!p.ai || p.channel!==s.channel) continue
      const l=p.ownAi?ownLive(p):null
      if(l){ if(l.voice) list.push(rackBug(l,p)); continue }
      if(!p.isRecording) continue
      const n=base(p.name)||p.name, o=otherInfo.get(p.id)
      list.push({tone:'rec',icon:'bot',text:`${n} hears`,short:n,data:{'data-ai':'other'},
        label:`${n} hears this channel. What it hears is sent to ${o?.provider||'an AI provider'}. Open its menu`,
        action:e=>userMenu(p,e?.currentTarget),menu:e=>userMenu(p,e?.currentTarget)})
    }
    for(const l of live.values()) if(l.mode==='local' && l.voice) list.push(rackBug(l,null))
    tally.set('ai',list)
    checkLeft()
  }
  function rackBug(l,p){
    const a=agentById(l.agentId), n=a?.name||(p?base(p.name):'Assistant'), v=viewOf(l)
    const common={short:n,data:{'data-ai':'own','data-ai-state':v.state,'data-ai-why':v.state==='held'?v.why:null},aria:{'aria-busy':v.state==='switching'?'true':null},
      action:e=>void pausePlay(l.agentId,e?.currentTarget),menu:e=>openAgentMenu(l.agentId,{anchor:e?.currentTarget})}
    if(v.state==='switching') return {...common,tone:'off',icon:'refresh-cw',text:`${n} ${v.joining?'joining':v.retry?'reconnecting':'switching'}`,label:v.retry?`${n} is reconnecting${v.attempt?`, try ${v.attempt} of ${v.of||3}`:''}`:`${n} is ${v.joining?'joining':'switching'}${v.to?` to ${v.to}`:''}`}
    if(v.state==='paused') return {...common,tone:'off',className:'av-paused',icon:'pause',text:`${n} paused`,label:`${n} is paused. Click to play.`}
    if(v.state==='held'){ const why=heldReason(v,a); return {...common,tone:'attn',icon:'circle-pause',text:`${n} paused`,title:`Paused: ${why}`,label:`${n} paused: ${why}. Click for options.`} }
    if(v.state==='speaking') return {...common,tone:'rec',icon:'audio-lines',text:`${n} speaking`,label:`${n} is speaking. Click to pause.`}
    // The rack reads "Nova hears" (contract §3.1); who it is listening to
    // goes in the tooltip and label, not the bar (keeps the rack short).
    const who=l.state==='listening' && l.speaker?` Listening to ${l.speaker}.`:''
    const where=l.mode==='local'?' privately for you':''
    return {...common,tone:'rec',icon:'bot',text:`${n} hears`,title:`${n} hears this channel.${who}`,label:`${n} hears this channel${where}.${who} What it hears is sent to ${a?viaName(a):'an AI provider'}. Click to pause.`}
  }
  // Someone else's agent from its rack bug: its user menu, below the bug.
  function userMenu(p,anchor){
    const r=anchor?.getBoundingClientRect?.()
    openPersonMenu(p.id,r?{anchor,x:r.left,y:r.bottom+4}:{})
  }

  // ---------- join / leave notice as a chyron (contract §7.3) ----------
  // Only a message from a participant that announces soundstage-ai/1 and
  // matches the notice pattern; the same text from anyone else stays a
  // normal message. Text is unchanged and copyable.
  // Both the §7.3 wording ("joined for <owner>.") and the older one
  // ("joined (owner: <owner>).") from earlier builds still in use.
  // v2 (design §5.4): the leave notice may say why ("Nobody in voice was
  // listening, so it stopped."), and a provider change posts "<Nick> now uses
  // <Provider>. What it hears ... is sent to <Provider> while it is here."
  const JOIN=/^(.{1,40}?) joined (?:\(owner: [^)]{1,40}\)|for .{1,40}?)\.(?=\s)/u
  // Leave: "<nick> left. It no longer…", the design's "<nick> left. Nobody in
  // voice was listening, so it stopped. It no longer…", and the engine's
  // "<nick> left (no one listening). It no longer hears this channel."
  const LEAVE=/^.{1,40}? left(?:\.(?: [^.]{1,120}\.)?| \((?:no one|nobody) (?:is )?listening\)\.?) It no longer hears this channel\.$/u
  const SWITCH=/^(.{1,40}?) now uses (.{1,40}?)\. What it hears in this channel is sent to .{1,40}? while it is here\.$/u
  const OWNED=/^.{1,40}? joined for (.{1,40}?)\. What it hears in this channel is sent to (.{1,40}?) while it is here\./u
  const chyrons=new WeakMap()
  // A companion sends its notice right after it joins, sometimes before its
  // soundstage-ai/1 marker reaches the roster: such bodies wait (briefly) for
  // the next roster update instead of being judged once (`waiting`, above).
  const kindOf=(text,message)=>{
    const p=state()?.people.find(q=>q.id===message.from && q.name===message.author)
    if(!p) return undefined
    if(!p.ai || message.own) return null
    const kind=JOIN.test(text)?'join':LEAVE.test(text)?'leave':SWITCH.test(text)?'switch':null
    // Whose agent and who hears through it, from its own verified notice
    // (People sub-line, read-only menu header). Never for your own agents.
    if(!p.ownAi){
      const own=OWNED.exec(text), sw=SWITCH.exec(text)
      if(own) otherInfo.set(p.id,{owner:own[1],provider:own[2]})
      else if(sw && otherInfo.has(p.id)) otherInfo.set(p.id,{...otherInfo.get(p.id),provider:sw[2]})
    }
    return kind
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
      if(!kind && (JOIN.test(text) || LEAVE.test(text) || SWITCH.test(text)) && waiting.length<20) waiting.push({body,text,message,at:Date.now()})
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
      // v2 header (design §3.1 drawer): lamp + state + spend, the labelled
      // Pause / Play (held: Options), and the AI menu on right-click.
      const local=live.get(agent)?.mode!=='companion'
      const agentId=agent
      parts.status.className='aiDrawerState'
      parts.pp=h('button',{type:'button',class:'oa-btn oa-btn--sm av-pp',id:'aiDrawerPP'},icon('pause'),h('span',{text:'Pause'}))
      parts.pp.addEventListener('click',()=>{
        const v=viewOf(live.get(agentId))
        if(v?.state==='held') openAgentMenu(agentId,{anchor:parts.pp})
        else void pausePlay(agentId,parts.pp)
      })
      parts.head=h('div',{class:'av-dhead'},h('span',{class:`aiMono t${tint(name)}`,'aria-hidden':'true',text:initials(name)}),
        h('div',{class:'av-dtitle'},h('b',{text:local?`${name} · just you`:`${name} · transcript`}),h('span',{class:'av-dstate'},h('i',{class:'av-lamp','aria-hidden':'true'}),parts.status)),
        parts.pp,
        h('button',{type:'button',class:'oa-icbtn',title:local?'Close (the assistant stays)':'Close','aria-label':'Close',on:{click:()=>close()}},icon('close')))
      parts.head.addEventListener('contextmenu',e=>{ e.preventDefault(); e.stopPropagation(); openAgentMenu(agentId,{anchor:parts.head,x:e.clientX,y:e.clientY}) })
      parts.ask=[h('div',{class:'aiAskRow'},parts.text,send),h('div',{class:'aiAskRow'},parts.hold,parts.holdHint)]
      node.setAttribute('aria-label',local?`${name}, just you`:`${name}, transcript`)
      node.replaceChildren(parts.head,parts.log,...(local?parts.ask:[]))
      for(const row of lines.get(agent)||[]) parts.log.append(row.node)
      parts.log.scrollTop=parts.log.scrollHeight
    }
    function paint(){
      if(!agent || !node.matches(':popover-open')) return
      if(!live.has(agent) && !lines.has(agent)) return close()
      if(built!==agent) build()
      const l=live.get(agent), a=agentById(agent), v=viewOf(l)
      if(v){ node.dataset.ai='own'; node.dataset.aiState=v.state; if(v.state==='held') node.dataset.aiWhy=v.why; else delete node.dataset.aiWhy }
      else { delete node.dataset.aiState; delete node.dataset.aiWhy }
      const today=money(todayUSD(agent))
      setText(parts.status,!l?'Dismissed':v.state==='live'?(l.state==='listening' && l.speaker?`Listening to ${l.speaker}`:`Hears you · ${today} today`)
        :v.state==='speaking'?'Speaking':v.state==='switching'?(v.joining?'Joining':'Switching')
        :v.state==='held'?`Paused: ${heldReason(v,a)}`
        :v.why==='empty'?"Stopped: you're not listening. Play when you're back.":'Paused · $0')
      const playing=v?.state==='live' || v?.state==='speaking'
      parts.pp.hidden=!l || !l.voice
      retarget(parts.pp.firstElementChild,playing?'pause':'play')
      setText(parts.pp.lastChild,v?.state==='held'?'Options':playing?'Pause':'Play')
      parts.pp.setAttribute('aria-label',v?.state==='held'?`${a?.name||'Assistant'} paused. Options`:`${playing?'Pause':'Play'} ${a?.name||'the assistant'}`)
      parts.pp.classList.toggle('oa-btn--primary',v?.state==='paused')
      parts.pp.disabled=v?.state==='switching'
      parts.hold.hidden=!(l?.voice && a?.triggers?.pushToAsk)
      const code=askKeys()[agent]
      setText(parts.holdHint,parts.hold.hidden?'':code?`Or hold ${keyName(code)}. Your microphone must be on; your channel still hears you.`:'Your microphone must be on; your channel still hears you.')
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
      // Local Assistant answers, and your companions' transcript (Show
      // transcript in the AI menu). Only a Local Assistant line can be posted.
      if(!live.get(id)) return
      if(live.get(id).mode!=='local') t={...t,line:null}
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

  // Local Assistant voice: 48 kHz PCM frames from main (the provider's audio
  // resampled and limited, never Opus-coded: nothing to lose on this PC), or
  // Opus frames from an older engine, played on the voice context's chosen
  // speakers. Never into the microphone path or the recorder mix; silent
  // while deafened or while speakers are unavailable.
  // Frames arrive in bursts as the provider streams. Each talk spurt starts
  // `target` ahead of the audio clock (a jitter cushion); a frame that comes
  // too late (the queue ran dry mid-reply) restarts the stream with a 4 ms
  // fade-in and widens the cushion by 40 ms (up to 300 ms) for this agent.
  const player=(()=>{
    // learned: each agent's cushion, kept across stops (barge-in) this run.
    const players=new Map(), learned=new Map(), START=0.12, STEP=0.04, MAX=0.3, FADE=192, AHEAD_S=30, LATER_S=3600
    let watch=0
    function make(id,ctx){
      const p={ctx,next:0,ts:0,sources:new Set(),gain:ctx.createGain(),target:learned.get(id)??START,dry:0,ended:true,later:[],laterS:0,told:false}
      p.gain.connect(ctx.destination)
      p.dec=typeof AudioDecoder==='function' ? new AudioDecoder({output:frame=>{
        try {
          if(players.get(id)!==p) return
          const f=new Float32Array(frame.numberOfFrames)
          frame.copyTo(f,{planeIndex:0,format:'f32-planar'})
          play(id,p,f,frame.sampleRate)
        } finally { frame.close() }
      },error:()=>stop(id)}) : null
      p.dec?.configure({codec:'opus',sampleRate:48000,numberOfChannels:1})
      players.set(id,p)
      return p
    }
    function play(id,p,f,rate,drain=false){
      const v=voice(), ctx=p.ctx
      if(!v || v.deaf || v.closed || v.ctx!==ctx || !output.ready) return stop(id)
      const now=ctx.currentTime
      let fade=false
      if(p.next<now+0.003){
        // A new spurt starts with the cushion; running dry mid-reply widens it.
        if(!p.ended){ p.dry++; p.target=Math.min(MAX,p.target+STEP); learned.set(id,p.target) }
        p.next=now+p.target; fade=true
      }
      p.ended=false
      // Audio far ahead of the clock waits here unscheduled (fast engines send
      // a long answer in seconds): the whole answer plays, nothing is cut
      // (owner, 2026-12-21). Bounded by memory only: past LATER_S of speech
      // ahead the rest is not kept, and the owner is told once.
      if(!drain && (p.later.length || p.next-now>AHEAD_S)){
        if(p.laterS<LATER_S){ p.later.push([f,rate]); p.laterS+=f.length/rate }
        else if(!p.told){ p.told=true; warn('This answer is over an hour of speech ahead of playback, so the rest of it was not kept.') }
        if(!watch) watch=setInterval(check,200)
        return
      }
      if(fade) for(let i=0;i<Math.min(FADE,f.length);i++) f[i]*=i/FADE
      const buf=ctx.createBuffer(1,f.length,rate)
      buf.copyToChannel(f,0)
      const src=ctx.createBufferSource()
      src.buffer=buf; src.connect(p.gain); src.start(p.next)
      p.next+=buf.duration
      p.sources.add(src); src.onended=()=>p.sources.delete(src)
      if(!watch) watch=setInterval(check,200)
    }
    function frame(value){
      const id=value?.agentId
      if(typeof id!=='string') return
      // stop: barge-in / interrupted / pause, silent at once; end: the reply finished normally.
      if(value.stop) return stop(id)
      if(value.end){ const p=players.get(id); if(p) p.ended=true; return }
      const v=voice(), pcm=value.pcm instanceof Float32Array && value.pcm.length ? value.pcm : null, bytes=pcm ? null : value.data
      if(!v || v.deaf || v.closed || !v.ctx || !output.ready || !(pcm || bytes?.byteLength>0)) return stop(id)
      let p=players.get(id)
      if(p && p.ctx!==v.ctx){ stop(id); p=null }
      p??=make(id,v.ctx)
      if(pcm) return play(id,p,pcm,48000)
      if(p.dec?.state!=='configured') return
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
      for(const [id,p] of players){
        if(!v || v.deaf || v.closed || v.ctx!==p.ctx || !output.ready){ stop(id); continue }
        // Schedule waiting audio as the clock reaches it (in order).
        while(p.later.length && p.next-p.ctx.currentTime<AHEAD_S/2){ const [f,rate]=p.later.shift(); p.laterS-=f.length/rate; const ended=p.ended; play(id,p,f,rate,true); p.ended=ended }
        if(!p.later.length){ p.laterS=0; p.told=false }
      }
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
  // silence(): deafened, so every Local Assistant voice stops with the channel at once.
  return {peer,tile,update,reset,open:(from,id)=>popover.open(from,id),refresh,leave,silence:()=>player.stopAll()}
}
