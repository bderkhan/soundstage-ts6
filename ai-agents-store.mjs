// BYOK AI agents: the encrypted store (main process only).
// userData/ai-agents.bin holds agents, provider credentials (API keys),
// each agent's companion TeamSpeak identity and the usage ledger, encrypted
// with the OS keychain (safeStorage), written verify-then-atomic-replace like
// identities.bin. Without a keychain (Linux basic_text) everything stays in
// memory only, never in plain text. The file is created on the first save
// only: a fresh profile reads nothing but one lstat, writes nothing.
// The renderer sees safe metadata only: key hints (last 4), never keys, never
// identity exports. Keys are lent to provider code through withKey() only.
import {app, safeStorage} from 'electron'
import {generateIdentity, parseIdentity, MAX_SECURITY_LEVEL} from '@honeybbq/teamspeak/client'
import {UIDAlgorithm} from '@honeybbq/teamspeak'
import {constants, promises as fs} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {basename, dirname, join} from 'node:path'
import {customBase, customRealtime} from './ai-providers/endpoints.mjs'
import {DEFAULTS, PROVIDERS, ROLES, VOICE_PREFERENCE, VOICE_PROVIDERS, defaultVoice, heardVoice} from './ai-providers/index.mjs'

const MAX_FILE = 1024 * 1024
const MAX_AGENTS = 64, MAX_CREDENTIALS = 32, MAX_INSTRUCTIONS = 8000, MAX_BOTS = 256
const UID = /^[A-Za-z0-9+/=_-]{8,64}$/
const START_LEVEL = 10
const UPGRADE_CAP = Math.min(32, MAX_SECURITY_LEVEL)
const ID = /^[ac]_[0-9a-f]{16}$/
const USAGE_FLUSH_MS = 30000
const reasons = {
  keychain: 'This system has no secure storage available. AI agents and API keys are kept in memory only and are lost when Soundstage quits.',
  basic: 'No system keyring (such as GNOME Keyring or KWallet) is available. Soundstage never stores API keys in plain text, so AI agents and keys are kept in memory only and lost when Soundstage quits.',
  refused: 'The system keyring refused to save your AI agents. They are kept in memory only and lost when Soundstage quits.',
}
const locks = {
  unreadable: 'Soundstage found saved AI agents but could not decrypt them. The file may be damaged, or it was saved by another user account or keyring.',
  keyring: 'Saved AI agents exist, but the system keyring they need is unavailable right now.',
  restart: 'Saved AI agents exist, but Soundstage started without access to a system keyring, so it cannot unlock them. Make sure your keyring is running and unlocked, then quit and reopen Soundstage.',
  unsafe: 'The saved AI agents file is not a regular file, so Soundstage will not read it.',
}
export class Refusal extends Error {}
const refuse = message => { throw new Refusal(message) }
const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`
const month = (d = new Date()) => d.toISOString().slice(0, 7)
const day = (d = new Date()) => d.toISOString().slice(8, 10)

// ---------- validation ----------
const BAD_TEXT = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u
function name(value) {
  const text = typeof value === 'string' ? value.trim().normalize('NFC') : ''
  const n = [...text].length
  if (!n || n > 24 || BAD_TEXT.test(text) || /[[\]@]/.test(text)) refuse('Use 1 to 24 plain characters for the agent name, without [ ] or @.')
  return text
}
function label(value, fallback) {
  const text = typeof value === 'string' ? value.trim().normalize('NFC') : ''
  if (!text) return fallback
  if ([...text].length > 40 || BAD_TEXT.test(text)) refuse('Use up to 40 plain characters for the key name.')
  return text
}
const pick = (value, list, fallback) => list.includes(value) ? value : fallback
const num = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
// A limit the user may set; none (null, '', 0) means no limit (owner,
// 2026-12-21: no default caps that pause the agent; budgets only when set).
const optional = (value, min, max, round = false) => {
  if (value === null || value === undefined || value === '' || value === 0 || !Number.isFinite(value) || value < 0) return null
  const n = Math.min(max, Math.max(min, value))
  return round ? Math.round(n) : n
}
// The defaults before alpha.12 (limits) and 400 (text tokens): a value
// still equal to them was never chosen, so it becomes "no limit" once.
const OLD_DEFAULTS = Object.freeze({sessionUSD: 1, dailyUSD: 2, sessionMinutes: 15, repliesPerMin: 6, idleMinutes: 10})
function migrateLimits(a) {
  if (a.limitsV === 2) return
  a.limits ??= {}
  for (const [k, v] of Object.entries(OLD_DEFAULTS)) if (a.limits[k] === v) a.limits[k] = null
  if (a.text && a.text.maxTokens === 400) a.text.maxTokens = null
  a.answers ??= 'full'
  a.limitsV = 2
}
// Once, for agents saved before alpha.14: the SpicyAPI voice they really spoke with.
function migrateVoice(a) {
  if (a.voicesV === 1) return
  if (a.voice?.provider === 'spicyapi') a.voice.voice = heardVoice(a.voice.model, a.voice.voice)
  a.voicesV = 1
}
export const ANSWERS = Object.freeze(['full', 'groupShort', 'short'])
// Hands-free quiet hang-up, minutes (0 = never, the default).
export const QUIET_HANGUP = Object.freeze([0, 2, 5, 15])
const bool = (value, fallback) => typeof value === 'boolean' ? value : fallback
function model(value, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || value.length > 128 || !/^[\w.:/@+-]+$/.test(value)) refuse('Model names use letters, digits and . _ - : / @ + only.')
  return value
}
function voiceId(value, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback
  // Voice IDs, or preset names with single inner spaces (SpicyAPI "Bella Bright").
  if (typeof value !== 'string' || value.length > 64 || !/^[\w.-]+(?: [\w.-]+)*$/.test(value)) refuse('Choose a voice from the list.')
  return value
}
export function validKey(key, provider) {
  if (provider === 'compat' && key === '') return ''
  if (typeof key !== 'string') refuse('Paste the API key.')
  const k = key.trim()
  if (k.length < 8 || k.length > 512 || !/^[\x21-\x7e]+$/.test(k)) refuse('That does not look like an API key: use 8 to 512 characters without spaces.')
  return k
}
const hint = key => key ? key.slice(-4) : ''

// ---------- store ----------
export function createAgentStore() {
  let data = empty(), mode, reason, locked, lockedFile, loading, dirty = false, usageTimer = null, task = null, upgrade = null
  const file = () => join(app.getPath('userData'), 'ai-agents.bin')
  // bots: TeamSpeak UIDs the owner marked "Treat as bot" (never counted as a
  // listener for the empty-channel rule). Local only, never sent anywhere.
  function empty() { return {v: 1, credentials: [], agents: [], globalLimits: {monthlyUSD: null, maxCompanions: 3, v: 2}, usage: {}, bots: []} }
  function storage() {
    const available = safeStorage.isEncryptionAvailable()
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return ['memory-only', 'basic']
    return available ? ['encrypted'] : ['memory-only', 'keychain']
  }
  async function lstat(path) { try { return await fs.lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
  async function readBounded(path) {
    const stat = await lstat(path)
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) refuse('unsafe')
    if (stat.size > MAX_FILE) refuse('unsafe')
    const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.ino !== stat.ino) refuse('unsafe')
      const buf = Buffer.alloc(Math.min(MAX_FILE, opened.size) + 1)
      const {bytesRead} = await handle.read(buf, 0, buf.length, 0)
      if (bytesRead > MAX_FILE) refuse('unsafe')
      return buf.subarray(0, bytesRead)
    } finally { await handle.close() }
  }
  async function replaceFile(target, bytes) {
    const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
    const handle = await fs.open(temp, 'wx', 0o600)
    try { await handle.writeFile(bytes); await handle.sync() }
    catch (error) { await handle.close(); await fs.rm(temp, {force: true}); throw error }
    await handle.close()
    try { await fs.rename(temp, target) } catch (error) { await fs.rm(temp, {force: true}); throw error }
    await fs.chmod(target, 0o600).catch(() => {})
  }
  function decode(text) {
    const d = JSON.parse(text)
    if (d?.v !== 1 || !Array.isArray(d.credentials) || !Array.isArray(d.agents)) throw Error('format')
    for (const a of d.agents) { if (!ID.test(a?.id) || typeof a.companion?.identity !== 'string') throw Error('agent'); parseIdentity(a.companion.identity) }
    for (const c of d.credentials) if (!ID.test(c?.id) || !PROVIDERS.includes(c.provider) || typeof c.key !== 'string') throw Error('credential')
    d.globalLimits ??= {monthlyUSD: null, maxCompanions: 3, v: 2}
    if (d.globalLimits.v !== 2) { if (d.globalLimits.monthlyUSD === 20) d.globalLimits.monthlyUSD = null; d.globalLimits.v = 2 }
    for (const a of d.agents) { migrateLimits(a); migrateVoice(a) }
    d.usage ??= {}
    d.bots = Array.isArray(d.bots) ? d.bots.filter(u => typeof u === 'string' && UID.test(u)).slice(0, MAX_BOTS) : []
    return d
  }
  // Encrypt, prove it decrypts to the same text, then atomically replace.
  async function persist(next) {
    const text = JSON.stringify(next)
    const blob = safeStorage.encryptString(text)
    if (blob.length > MAX_FILE || safeStorage.decryptString(blob) !== text) throw Error('Verification failed')
    await replaceFile(file(), blob)
  }
  async function load() {
    data = empty(); locked = lockedFile = undefined
    ;[mode, reason] = storage()
    const stat = await lstat(file())
    if (!stat) return
    if (mode === 'memory-only') { locked = reason === 'basic' ? 'restart' : 'keyring'; lockedFile = file(); return }
    let bytes
    try { bytes = await readBounded(file()) } catch (error) { locked = error instanceof Refusal ? 'unsafe' : 'unreadable'; lockedFile = file(); return }
    try { data = decode(safeStorage.decryptString(bytes)) } catch { data = empty(); locked = 'unreadable'; lockedFile = file() }
  }
  const ready = () => loading ??= load().catch(error => { loading = undefined; throw error })

  // Saves a changed copy (encrypted mode) and only then uses it.
  async function commit(next, failure = 'Could not save to secure storage. Nothing was changed.') {
    if (locked) refuse(locks[locked])
    if (mode === 'encrypted') { try { await persist(next) } catch { refuse(failure) } }
    data = next
    dirty = false
  }
  const clone = () => structuredClone(data)
  async function exclusive(run) {
    if (task) refuse('Another AI agent change is in progress.')
    task = true
    try { return await run() } finally { task = false }
  }

  // ---------- safe views ----------
  function identityInfo(a) {
    try { const id = parseIdentity(a.companion.identity); return {uid: id.uid(UIDAlgorithm.SHA256), uid3: id.uid(UIDAlgorithm.SHA1), level: id.securityLevel()} } catch { return null }
  }
  function safeAgent(a) {
    const {companion, ...rest} = structuredClone(a)
    return {...rest, companion: {...identityInfo(a), nickFormat: companion.nickFormat}}
  }
  const safeCredential = c => ({id: c.id, provider: c.provider, label: c.label, baseURL: c.baseURL ?? null, region: c.region ?? null, version: c.version ?? null, hint: c.hint, hasKey: !!c.key, addedAt: c.addedAt,
    realtimeURL: c.realtimeURL ?? null, protocol: c.protocol ?? null, authStyle: c.authStyle ?? null, authName: c.authName ?? null, sampleRate: c.sampleRate ?? null, transcribeModel: c.transcribeModel ?? null})
  // The key a new voice agent starts with: OpenAI when several could (owner,
  // 2026-12-14), else the user's own voice-capable key.
  function preferredVoice() {
    for (const p of VOICE_PREFERENCE) {
      const c = data.credentials.find(x => x.provider === p && (p !== 'compat' || x.realtimeURL))
      if (c) return {credentialId: c.id, provider: p === 'compat' ? 'custom-realtime' : p, model: DEFAULTS[p === 'compat' ? 'custom-realtime' : p]?.realtime ?? ''}
    }
    return null
  }
  function usageOf(agentId) {
    const m = data.usage[month()]?.[agentId]
    return {monthUSD: m?.usd ?? 0, todayUSD: m?.days?.[day()] ?? 0, minutes: m?.minutes ?? 0, replies: m?.replies ?? 0}
  }
  function state() {
    return {
      storage: mode, reason: reason ? reasons[reason] : null, locked: !!locked, lockReason: locked ? locks[locked] : null,
      agents: locked ? [] : data.agents.map(a => ({...safeAgent(a), usage: usageOf(a.id)})),
      credentials: locked ? [] : data.credentials.map(safeCredential),
      globalLimits: {...data.globalLimits}, monthUSD: Object.values(data.usage[month()] ?? {}).reduce((s, u) => s + (u.usd ?? 0), 0),
      max: {agents: MAX_AGENTS, credentials: MAX_CREDENTIALS, instructions: MAX_INSTRUCTIONS, bots: MAX_BOTS},
      bots: locked ? [] : [...data.bots],
      voiceDefault: locked ? null : preferredVoice(),
    }
  }

  // ---------- agents ----------
  function credentialRef(id, kinds, what) {
    if (id === undefined || id === null || id === '') return null
    const c = typeof id === 'string' && data.credentials.find(x => x.id === id)
    if (!c) refuse(`Choose a saved API key for ${what}.`)
    if (kinds && !kinds.includes(c.provider)) refuse(`That API key cannot be used for ${what}.`)
    return c.id
  }
  function agentFrom(input, before) {
    if (!input || typeof input !== 'object') refuse('Invalid agent.')
    const mode = pick(input.mode, ['text', 'voice', 'voice+text'], before?.mode ?? 'text')
    const instructions = typeof input.instructions === 'string' ? input.instructions.replace(/\0/g, '') : (before?.instructions ?? '')
    if (instructions.length > MAX_INSTRUCTIONS) refuse(`Keep instructions under ${MAX_INSTRUCTIONS} characters.`)
    const t = input.text ?? before?.text ?? {}
    const textCred = credentialRef(t.credentialId, ROLES.text, 'text replies')
    const tp = textCred && data.credentials.find(c => c.id === textCred).provider
    const v = input.voice ?? before?.voice ?? {}
    // The voice engine: as chosen, else what the chosen key drives, else the
    // preferred key's (OpenAI first when several could).
    const keyed = typeof v.credentialId === 'string' && data.credentials.find(c => c.id === v.credentialId)
    const inferred = keyed ? (keyed.provider === 'compat' ? 'custom-realtime' : keyed.provider) : preferredVoice()?.provider ?? 'openai'
    const vp = pick(v.provider, VOICE_PROVIDERS, VOICE_PROVIDERS.includes(inferred) ? inferred : 'openai')
    const voiceCredId = v.credentialId ?? (v.provider === undefined && !before ? preferredVoice()?.credentialId : undefined)
    const voiceCred = vp === 'pipeline' ? null : credentialRef(voiceCredId, [vp === 'custom-realtime' ? 'compat' : vp], 'voice')
    if (vp === 'custom-realtime' && voiceCred && !data.credentials.find(c => c.id === voiceCred).realtimeURL) refuse('That custom endpoint has no realtime address. Add one to the key first.')
    const stt = v.stt ?? {}, tts = v.tts ?? {}
    const sttCred = credentialRef(stt.credentialId, ROLES.stt, 'speech recognition')
    const ttsCred = credentialRef(tts.credentialId, ROLES.tts, 'speech')
    if (mode !== 'text') {
      if (vp === 'pipeline' && (!textCred || !sttCred || !ttsCred)) refuse('A pipeline voice agent needs a text key, a speech recognition key and a speech key.')
      if (vp !== 'pipeline' && !voiceCred) refuse('Choose an API key for the voice provider.')
    }
    if ((mode === 'text' || mode === 'voice+text') && !textCred) refuse('Choose an API key for text replies.')
    const textModel = model(t.model, DEFAULTS[tp]?.text ?? '')
    if (textCred && !textModel && (mode !== 'voice' || vp === 'pipeline')) refuse('Choose a text model for this key.')
    const voiceModel = model(v.model, DEFAULTS[vp]?.realtime ?? '')
    if (mode !== 'text' && vp !== 'pipeline' && !voiceModel) refuse('Choose a voice model for this key.')
    const triggers = input.triggers ?? before?.triggers ?? {}
    const wake = typeof triggers.wakeWord === 'string' ? triggers.wakeWord.trim() : ''
    if (wake && ([...wake].length > 24 || BAD_TEXT.test(wake) || !/^[\p{L}\p{N}' -]+$/u.test(wake))) refuse('Use letters only for the wake word.')
    // The wake word / name is no longer checked by a cloud speech-to-text
    // gate: group mode uses the provider itself, or Clip Ears on this PC.
    const follow = input.followUpSec ?? before?.followUpSec
    if (follow !== undefined && follow !== null && !(Number.isFinite(follow) && follow >= 0 && follow <= 8)) refuse('The follow-up window is 0 to 8 seconds.')
    const allow = Array.isArray(input.allowUIDs) ? input.allowUIDs : before?.allowUIDs ?? []
    if (allow.length > 64 || allow.some(u => typeof u !== 'string' || !/^[A-Za-z0-9+/=_-]{8,64}$/.test(u))) refuse('The allow list holds up to 64 TeamSpeak identities.')
    const limits = input.limits ?? before?.limits ?? {}
    const ai = input.aiToAi ?? before?.aiToAi ?? {}
    const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color.toLowerCase() : before?.color ?? '#7c5cff'
    return {
      id: before?.id ?? newId('a'), name: name(input.name ?? before?.name), color, mode,
      engine: mode === 'text' ? 'text' : vp === 'pipeline' ? 'pipeline' : 'realtime',
      // maxTokens null (default): the model's own maximum output.
      text: {credentialId: textCred, model: textModel, maxTokens: optional(t.maxTokens, 16, 1000000, true), temperature: num(t.temperature, 0, 2, 0.7), api: pick(t.api, ['responses', 'chat'], tp === 'compat' || tp === 'google' || tp === 'spicyapi' ? 'chat' : 'responses')},
      voice: {provider: vp, credentialId: voiceCred, model: voiceModel, voice: voiceId(v.voice, defaultVoice(vp, voiceModel)),
        elevenAgentId: before?.voice?.elevenAgentId ?? null, elevenSynced: before?.voice?.elevenSynced ?? null,
        stt: {credentialId: sttCred, model: model(stt.model, '')}, tts: {credentialId: ttsCred, voice: voiceId(tts.voice, ''), model: model(tts.model, '')}},
      // Answers (owner, 2026-12-21): 'full' (default, no length rule at all),
      // 'groupShort' (about 12 s when 2+ people are here) or 'short' (one
      // to three sentences). Instructions only, never a token cap.
      instructions, answers: pick(input.answers, ANSWERS, before?.answers ?? 'full'),
      // Hands-free: hang up after this many quiet minutes (0 = never).
      quietHangup: pick(input.quietHangup, QUIET_HANGUP, before?.quietHangup ?? 0),
      triggers: {mention: bool(triggers.mention, true), wakeWord: wake, pushToAsk: bool(triggers.pushToAsk, true), open: bool(triggers.open, false)},
      audience: pick(input.audience, ['owner', 'everyone', 'allowlist'], before?.audience ?? 'owner'), allowUIDs: [...new Set(allow)],
      aiToAi: {enabled: bool(ai.enabled, false), turnCap: Math.round(num(ai.turnCap, 1, 10, 4))},
      channelSwitch: pick(input.channelSwitch, ['follow', 'stay', 'dismiss'], before?.channelSwitch ?? 'follow'),
      // Group chat (owner, 2026-12-14): adaptive = 1 present human talks
      // freely, 2+ = group mode (answers its name, short replies, floor held
      // while it speaks). groupGate 'provider' (default) lets the voice
      // provider hear the room and decide, with "<name>, stop" spotted on
      // this PC; 'hybrid' wakes on the name locally (Clip Ears) and sends
      // only addressed turns. followUpSec: the asker may continue without
      // the name for this long after a reply.
      groupMode: pick(input.groupMode, ['adaptive', 'always'], before?.groupMode ?? 'adaptive'),
      groupGate: pick(input.groupGate, ['provider', 'hybrid'], before?.groupGate ?? 'provider'),
      followUpSec: Number.isFinite(follow) ? Math.round(follow * 2) / 2 : 4,
      allowLinks: bool(input.allowLinks, before?.allowLinks ?? false),
      // Every limit is the user's own choice: null = no limit.
      limits: {sessionUSD: optional(limits.sessionUSD, 0.01, 1000), dailyUSD: optional(limits.dailyUSD, 0.01, 1000), sessionMinutes: optional(limits.sessionMinutes, 1, 1440, true),
        repliesPerMin: optional(limits.repliesPerMin, 1, 60, true), idleMinutes: optional(limits.idleMinutes, 1, 1440, true)},
      limitsV: 2, voicesV: 1,
      companion: {identity: before?.companion?.identity, nickFormat: pick(input.nickFormat ?? input.companion?.nickFormat, ['suffix', 'prefix'], before?.companion?.nickFormat ?? 'suffix')},
      updatedAt: Date.now(),
    }
  }
  async function saveAgent(input) {
    return exclusive(async () => {
      const before = input?.id === undefined ? null : data.agents.find(a => a.id === input.id) ?? refuse('That agent no longer exists.')
      if (!before && data.agents.length >= MAX_AGENTS) refuse(`Soundstage keeps up to ${MAX_AGENTS} agents. Delete one first.`)
      const agent = agentFrom(input, before)
      if (data.agents.some(a => a.id !== agent.id && a.name.toLocaleLowerCase() === agent.name.toLocaleLowerCase())) refuse('Another agent already has that name.')
      // Its own TeamSpeak identity (the companion's UID), made once.
      agent.companion.identity ??= (await generateIdentity(START_LEVEL)).export()
      if (before && before.voice.provider === 'elevenlabs' && JSON.stringify([before.instructions, before.voice.voice, before.voice.model]) !== JSON.stringify([agent.instructions, agent.voice.voice, agent.voice.model])) agent.voice.elevenSynced = null
      const next = clone()
      next.agents = before ? next.agents.map(a => a.id === agent.id ? agent : a) : [...next.agents, agent]
      await commit(next)
      return {id: agent.id}
    })
  }
  async function deleteAgent(id) {
    return exclusive(async () => {
      if (!data.agents.some(a => a.id === id)) refuse('That agent no longer exists.')
      const next = clone()
      next.agents = next.agents.filter(a => a.id !== id)
      for (const m of Object.values(next.usage)) delete m[id]
      await commit(next)
      return {deleted: id}
    })
  }
  // One live change from the right-click menu: merged over the saved agent
  // and validated like a full save (so it sticks as the new default).
  async function patchAgent(id, patch) {
    const before = data.agents.find(a => a.id === id) ?? refuse('That agent no longer exists.')
    const {companion, ...base} = structuredClone(before)
    void companion
    return saveAgent({...base, ...patch, id, nickFormat: before.companion.nickFormat})
  }
  // "Treat as bot" by TeamSpeak UID (never counted as a listener).
  async function setBot(uid, on) {
    return exclusive(async () => {
      if (typeof uid !== 'string' || !UID.test(uid)) refuse('That is not a TeamSpeak identity.')
      const has = data.bots.includes(uid)
      if (has === !!on) return {bots: [...data.bots]}
      if (on && data.bots.length >= MAX_BOTS) refuse(`Soundstage keeps up to ${MAX_BOTS} bots. Remove one first.`)
      const next = clone()
      next.bots = on ? [...next.bots, uid] : next.bots.filter(u => u !== uid)
      await commit(next)
      return {bots: [...next.bots]}
    })
  }
  async function setElevenAgent(id, elevenAgentId) {
    const next = clone(), a = next.agents.find(x => x.id === id)
    if (!a) refuse('That agent no longer exists.')
    a.voice.elevenAgentId = elevenAgentId
    a.voice.elevenSynced = Date.now()
    await commit(next)
  }

  // ---------- credentials ----------
  async function setKey(arg, key) {
    return exclusive(async () => {
      const provider = pick(arg?.provider, PROVIDERS, null) ?? refuse('Choose a provider.')
      const k = validKey(key, provider)
      const before = arg?.credentialId ? data.credentials.find(c => c.id === arg.credentialId) ?? refuse('That key no longer exists.') : null
      if (before && before.provider !== provider) refuse('A saved key keeps its provider. Add a new key instead.')
      if (!before && data.credentials.length >= MAX_CREDENTIALS) refuse(`Soundstage keeps up to ${MAX_CREDENTIALS} keys. Remove one first.`)
      const c = {id: before?.id ?? newId('c'), provider, label: label(arg?.label, before?.label ?? provider), key: k, hint: hint(k), addedAt: Date.now()}
      if (provider === 'compat') {
        try { c.baseURL = customBase(arg?.baseURL ?? before?.baseURL) } catch (error) { refuse(error.message) }
        // Optional custom realtime voice endpoint (OpenAI-Realtime or Gemini
        // Live protocol). '' removes it; undefined keeps the saved one.
        const rt = arg?.realtimeURL === undefined ? before?.realtimeURL : arg.realtimeURL
        if (rt) {
          try { c.realtimeURL = customRealtime(rt) } catch (error) { refuse(error.message) }
          c.protocol = pick(arg?.protocol, ['openai-realtime', 'gemini-live'], before?.protocol ?? 'openai-realtime')
          c.authStyle = pick(arg?.authStyle, ['bearer', 'header', 'query'], before?.authStyle ?? 'bearer')
          const authName = arg?.authName ?? before?.authName
          if (authName !== undefined && authName !== null && authName !== '' && (typeof authName !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(authName) || /^(host|origin|cookie|content-|connection|upgrade|sec-)/i.test(authName))) refuse('Use a plain header or parameter name (letters, digits, - and _).')
          if (c.authStyle !== 'bearer') c.authName = authName || (c.authStyle === 'header' ? 'api-key' : 'key')
          c.sampleRate = [16000, 24000, 48000].includes(arg?.sampleRate) ? arg.sampleRate : before?.sampleRate ?? (c.protocol === 'gemini-live' ? 16000 : 24000)
          const tm = model(arg?.transcribeModel === undefined ? before?.transcribeModel : arg.transcribeModel, '')
          if (tm) c.transcribeModel = tm
        }
      }
      if (provider === 'elevenlabs') c.region = pick(arg?.region, ['default', 'us', 'eu'], before?.region ?? 'default')
      if (provider === 'anthropic') c.version = pick(arg?.version, ['2023-06-01', '2026-10-21'], before?.version ?? '2023-06-01')
      const next = clone()
      next.credentials = before ? next.credentials.map(x => x.id === c.id ? c : x) : [...next.credentials, c]
      await commit(next, 'Could not save the key to secure storage. Nothing was changed.')
      return {id: c.id, hint: c.hint}
    })
  }
  async function removeKey(id) {
    return exclusive(async () => {
      if (!data.credentials.some(c => c.id === id)) refuse('That key no longer exists.')
      const users = data.agents.filter(a => [a.text.credentialId, a.voice.credentialId, a.voice.stt.credentialId, a.voice.tts.credentialId].includes(id)).map(a => a.name)
      if (users.length) refuse(`This key is used by ${users.slice(0, 3).join(', ')}. Choose another key there first.`)
      const next = clone()
      next.credentials = next.credentials.filter(c => c.id !== id)
      await commit(next)
      return {removed: id}
    })
  }
  // Lends a key to `fn(meta, key)`; meta has no key. Nothing returns the key itself.
  async function withKey(id, fn) {
    await ready()
    if (locked) refuse(locks[locked])
    const c = data.credentials.find(x => x.id === id) ?? refuse('An API key this agent needs was removed.')
    const {key, ...meta} = c
    return fn(Object.freeze(meta), key)
  }

  // ---------- usage ledger (debounced writes) ----------
  function addUsage(agentId, {usd = 0, minutes = 0, replies = 0}) {
    const m = data.usage[month()] ??= {}
    const u = m[agentId] ??= {usd: 0, minutes: 0, replies: 0, days: {}}
    u.usd += usd; u.minutes += minutes; u.replies += replies
    u.days[day()] = (u.days[day()] ?? 0) + usd
    // Keep the current and the previous month only.
    for (const key of Object.keys(data.usage).sort().slice(0, -2)) delete data.usage[key]
    dirty = true
    if (mode === 'encrypted' && !locked && !usageTimer) usageTimer = setTimeout(flush, USAGE_FLUSH_MS)
  }
  async function flush() {
    clearTimeout(usageTimer); usageTimer = null
    if (!dirty || mode !== 'encrypted' || locked || task) return
    try { await persist(data); dirty = false } catch { /* next change retries */ }
  }
  const monthUSD = () => Object.values(data.usage[month()] ?? {}).reduce((s, u) => s + (u.usd ?? 0), 0)
  async function resetUsage(agentId) {
    return exclusive(async () => {
      const next = clone()
      if (agentId) { for (const m of Object.values(next.usage)) delete m[agentId] } else next.usage = {}
      await commit(next)
      return {reset: agentId ?? 'all'}
    })
  }
  async function setLimits(arg) {
    return exclusive(async () => {
      const next = clone()
      // monthlyUSD: null/0 = no monthly limit; left out = unchanged.
      const monthly = arg && Object.prototype.hasOwnProperty.call(arg, 'monthlyUSD') ? optional(arg.monthlyUSD, 0.01, 10000) : data.globalLimits.monthlyUSD
      next.globalLimits = {monthlyUSD: monthly, maxCompanions: Math.round(num(arg?.maxCompanions, 1, 5, data.globalLimits.maxCompanions)), v: 2}
      await commit(next)
      return {globalLimits: next.globalLimits}
    })
  }
  async function upgradeIdentity(agentId, target) {
    return exclusive(async () => {
      const a = data.agents.find(x => x.id === agentId) ?? refuse('That agent no longer exists.')
      const from = parseIdentity(a.companion.identity), level = from.securityLevel()
      if (!Number.isInteger(target) || target <= level || target > UPGRADE_CAP) refuse(`Choose a level from ${level + 1} to ${UPGRADE_CAP}.`)
      const controller = upgrade = new AbortController()
      try {
        const key = await from.upgradeToLevel(target, {signal: controller.signal})
        if (controller.signal.aborted) return {cancelled: true}
        if (key.uid(UIDAlgorithm.SHA256) !== from.uid(UIDAlgorithm.SHA256) || key.securityLevel() < target) refuse('The upgrade did not verify. The agent identity is unchanged.')
        const next = clone()
        next.agents.find(x => x.id === agentId).companion.identity = key.export()
        await commit(next)
        return {upgraded: key.securityLevel()}
      } catch (error) { if (controller.signal.aborted) return {cancelled: true}; throw error }
      finally { upgrade = null }
    })
  }
  // Locked store: keep the unreadable file aside, start an empty one.
  async function reset() {
    return exclusive(async () => {
      if (locked && mode === 'encrypted' && lockedFile) {
        const aside = join(dirname(lockedFile), `ai-agents-unreadable-${Date.now()}.bin`)
        if (locked === 'unsafe') await fs.rename(lockedFile, aside); else await fs.copyFile(lockedFile, aside, constants.COPYFILE_EXCL)
      }
      locked = lockedFile = undefined
      const next = empty()
      if (mode === 'encrypted') await persist(next)
      data = next
      return {reset: true}
    })
  }

  return {
    ready, state, saveAgent, patchAgent, setBot, deleteAgent, setElevenAgent, setKey, removeKey, withKey, addUsage, flush, monthUSD, usageOf, resetUsage, setLimits, upgradeIdentity, reset,
    isBot: uid => typeof uid === 'string' && data.bots.includes(uid),
    get mode() { return mode },
    get locked() { return !!locked },
    hasAgents: () => !locked && data.agents.length > 0,
    agent: id => { const a = data.agents.find(x => x.id === id); return a ? structuredClone(a) : null },
    credential: id => { const c = data.credentials.find(x => x.id === id); return c ? safeCredential(c) : null },
    identity: id => { const a = data.agents.find(x => x.id === id); return a ? parseIdentity(a.companion.identity) : null },
    globalLimits: () => ({...data.globalLimits}),
    abort: () => upgrade?.abort(),
  }
}
