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
import {customBase} from './ai-providers/endpoints.mjs'
import {DEFAULTS, PROVIDERS} from './ai-providers/index.mjs'

const MAX_FILE = 1024 * 1024
const MAX_AGENTS = 64, MAX_CREDENTIALS = 32, MAX_INSTRUCTIONS = 8000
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
const bool = (value, fallback) => typeof value === 'boolean' ? value : fallback
function model(value, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || value.length > 128 || !/^[\w.:/@+-]+$/.test(value)) refuse('Model names use letters, digits and . _ - : / @ + only.')
  return value
}
function voiceId(value, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || value.length > 64 || !/^[\w.-]+$/.test(value)) refuse('Choose a voice from the list.')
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
  function empty() { return {v: 1, credentials: [], agents: [], globalLimits: {monthlyUSD: 20, maxCompanions: 3}, usage: {}} }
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
    d.globalLimits ??= {monthlyUSD: 20, maxCompanions: 3}
    d.usage ??= {}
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
  const safeCredential = c => ({id: c.id, provider: c.provider, label: c.label, baseURL: c.baseURL ?? null, region: c.region ?? null, version: c.version ?? null, hint: c.hint, hasKey: !!c.key, addedAt: c.addedAt})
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
      max: {agents: MAX_AGENTS, credentials: MAX_CREDENTIALS, instructions: MAX_INSTRUCTIONS},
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
    const textCred = credentialRef(t.credentialId, ['openai', 'xai', 'anthropic', 'compat'], 'text replies')
    const tp = textCred && data.credentials.find(c => c.id === textCred).provider
    const v = input.voice ?? before?.voice ?? {}
    const vp = pick(v.provider, ['openai', 'xai', 'elevenlabs', 'pipeline'], 'openai')
    const voiceCred = vp === 'pipeline' ? null : credentialRef(v.credentialId, [vp], 'voice')
    const stt = v.stt ?? {}, tts = v.tts ?? {}
    const sttCred = credentialRef(stt.credentialId, ['elevenlabs', 'openai', 'compat'], 'speech recognition')
    const ttsCred = credentialRef(tts.credentialId, ['elevenlabs', 'openai', 'compat'], 'speech')
    if (mode !== 'text') {
      if (vp === 'pipeline' && (!textCred || !sttCred || !ttsCred)) refuse('A pipeline voice agent needs a text key, a speech recognition key and a speech key.')
      if (vp !== 'pipeline' && !voiceCred) refuse('Choose an API key for the voice provider.')
    }
    if ((mode === 'text' || mode === 'voice+text') && !textCred) refuse('Choose an API key for text replies.')
    const triggers = input.triggers ?? before?.triggers ?? {}
    const wake = typeof triggers.wakeWord === 'string' ? triggers.wakeWord.trim() : ''
    if (wake && ([...wake].length > 24 || BAD_TEXT.test(wake) || !/^[\p{L}\p{N}' -]+$/u.test(wake))) refuse('Use letters only for the wake word.')
    // Speech-to-speech + wake word: a local gatekeeper STT decides which
    // utterances reach the voice provider, so it needs its own STT key.
    if (mode !== 'text' && vp !== 'pipeline' && wake && triggers.open !== true && !sttCred) refuse('A wake word needs a speech recognition key: it decides which speech is sent to the voice provider. Add one, or use Push-to-Ask.')
    const allow = Array.isArray(input.allowUIDs) ? input.allowUIDs : before?.allowUIDs ?? []
    if (allow.length > 64 || allow.some(u => typeof u !== 'string' || !/^[A-Za-z0-9+/=_-]{8,64}$/.test(u))) refuse('The allow list holds up to 64 TeamSpeak identities.')
    const limits = input.limits ?? before?.limits ?? {}
    const ai = input.aiToAi ?? before?.aiToAi ?? {}
    const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color.toLowerCase() : before?.color ?? '#7c5cff'
    return {
      id: before?.id ?? newId('a'), name: name(input.name ?? before?.name), color, mode,
      engine: mode === 'text' ? 'text' : vp === 'pipeline' ? 'pipeline' : 'realtime',
      text: {credentialId: textCred, model: model(t.model, DEFAULTS[tp]?.text ?? ''), maxTokens: Math.round(num(t.maxTokens, 16, 4000, 400)), temperature: num(t.temperature, 0, 2, 0.7), api: pick(t.api, ['responses', 'chat'], tp === 'compat' ? 'chat' : 'responses')},
      voice: {provider: vp, credentialId: voiceCred, model: model(v.model, DEFAULTS[vp]?.realtime ?? ''), voice: voiceId(v.voice, DEFAULTS[vp]?.voice ?? ''),
        elevenAgentId: before?.voice?.elevenAgentId ?? null, elevenSynced: before?.voice?.elevenSynced ?? null,
        stt: {credentialId: sttCred, model: model(stt.model, '')}, tts: {credentialId: ttsCred, voice: voiceId(tts.voice, ''), model: model(tts.model, '')}},
      instructions, verbosity: pick(input.verbosity, ['short', 'normal', 'detailed'], before?.verbosity ?? 'short'),
      triggers: {mention: bool(triggers.mention, true), wakeWord: wake, pushToAsk: bool(triggers.pushToAsk, true), open: bool(triggers.open, false)},
      audience: pick(input.audience, ['owner', 'everyone', 'allowlist'], before?.audience ?? 'owner'), allowUIDs: [...new Set(allow)],
      aiToAi: {enabled: bool(ai.enabled, false), turnCap: Math.round(num(ai.turnCap, 1, 10, 4))},
      channelSwitch: pick(input.channelSwitch, ['follow', 'stay', 'dismiss'], before?.channelSwitch ?? 'follow'),
      allowLinks: bool(input.allowLinks, before?.allowLinks ?? false),
      limits: {sessionUSD: num(limits.sessionUSD, 0.01, 100, 1), dailyUSD: num(limits.dailyUSD, 0.01, 500, 2), sessionMinutes: Math.round(num(limits.sessionMinutes, 1, 60, 15)),
        repliesPerMin: Math.round(num(limits.repliesPerMin, 1, 30, 6)), idleMinutes: Math.round(num(limits.idleMinutes, 1, 120, 10))},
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
      next.globalLimits = {monthlyUSD: num(arg?.monthlyUSD, 0.01, 1000, data.globalLimits.monthlyUSD), maxCompanions: Math.round(num(arg?.maxCompanions, 1, 5, data.globalLimits.maxCompanions))}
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
    ready, state, saveAgent, deleteAgent, setElevenAgent, setKey, removeKey, withKey, addUsage, flush, monthUSD, usageOf, resetUsage, setLimits, upgradeIdentity, reset,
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
