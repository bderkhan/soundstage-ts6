// An AI agent's own TeamSpeak connection (the "companion"), main process.
// It is a real participant with its own identity: nickname "<Name> [AI]",
// client_meta_data "soundstage-ai/1", recording flag on while it hears voice,
// a plain join notice, rate-limited chat, and 20 ms paced Opus voice. It
// joins only the server and channel its owner is in, with the passwords the
// owner's own session already used (RAM only, never stored or logged).
import {Client, MAX_VOICE_FRAME_SIZE} from '@honeybbq/teamspeak/client'
import {ErrorCode, editClient, floodWaitMs, moveClient, sendChannelMessage, sendPrivateMessage, updateClient} from '@honeybbq/teamspeak'
import {setTimeout as delay} from 'node:timers/promises'

export const AI_MARKER = 'soundstage-ai/1'
const SETUP_BUDGET = 18000
const FLOOD_MARGIN = 250
// TeamSpeak takes at most 1024 bytes per chat message; a longer reply goes
// out as several, paced by the flood bucket below (owner, 2026-12-21: no
// output limits). CHAT_PARTS is a flood-safety bound (~32 KB), not a style cap.
const CHAT_BYTES = 1024
const CHAT_PARTS = 32
const FRAME_MS = 20
// Voice-out clock (see queueFrame): 200 ms cushion at the start of a talk
// spurt (or 350 ms after its first frame, whichever comes first), 60 ms after
// a mid-reply underrun, at most 3 frames of catch-up after a stall.
// Sends are at least MIN_GAP ms apart. Fast engines such as SpicyAPI Live 2
// deliver a 5 s answer in ~0.6 s, so a long answer queues far ahead of the
// clock: QUEUE_MAX is a memory bound only (60 min of speech, ~20 MB of Opus),
// never a length limit (owner, 2026-12-21: "don't limit speech output"); if
// it is ever reached the owner is told, it is never a silent cut.
const PRIME_FRAMES = 10, PRIME_MS = 350, REPRIME_FRAMES = 3, REPRIME_MS = 60, CATCHUP = 3, MIN_GAP = 5, QUEUE_MAX = 180000

// Plain messages for the renderer (plan §3.7).
export function joinError(error, what = 'join') {
  const code = error?.code
  if (code === ErrorCode.ConnectFailedBanned) return {message: 'This server is temporarily limiting connections from your network. Wait about a minute before summoning again, or use the agent privately (Local Assistant).', suggestLocal: true, flood: true}
  if (floodWaitMs(error) !== undefined) return {message: `TeamSpeak is limiting requests from the AI agent. Try again in ${Math.max(1, Math.ceil(floodWaitMs(error) / 1000))} s.`}
  if (code === ErrorCode.ClientTooManyClonesConnected) return {message: 'The agent’s identity is already connected to this server.'}
  if (code === ErrorCode.ChannelMaxClientsReached) return {message: 'The channel is full.', suggestLocal: true}
  if (code === ErrorCode.ServerMaxClientsReached) return {message: 'The server is full.', suggestLocal: true}
  if (code === ErrorCode.ChannelInvalidPassword) return {message: 'The AI agent could not join: incorrect channel password.'}
  if (code === ErrorCode.ServerInvalidPassword) return {message: 'The AI agent could not join: incorrect server password.'}
  if (code === ErrorCode.PermissionsClientInsufficient) return {message: `This server’s permissions don’t allow the AI agent to ${what}.`, suggestLocal: true}
  if (code === ErrorCode.ClientCouldNotValidateIdentity) return {message: 'The server needs a higher identity security level for the AI agent. Upgrade it in AI Agents, then summon it again.', upgrade: true}
  if (code === ErrorCode.ClientNicknameInUse) return {message: 'Another client already uses the agent’s name here.'}
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || /timed? ?out|stalled/i.test(String(error?.name) + String(error?.message))) return {message: 'The AI agent could not reach the server in time.', suggestLocal: true}
  return {message: 'The AI agent could not join this server.', suggestLocal: true}
}

// Join / leave notices, exact wire text (contract-026 §7.3). The sentence
// on how to ask names only the triggers that really work: a voice agent with
// neither wake word nor open mic ignores speech outside Push-to-Ask.
// ui/ai-agents.js joinNotice() mirrors this for the preview; keep in step.
export function askClause({name: n, owner, triggers: t = {}}) {
  const wake = typeof t.wakeWord === 'string' ? t.wakeWord.trim() : '', at = t.mention !== false
  if (t.open) return at ? `Speak to it or type @${n} to ask it something.` : 'Speak to it to ask it something.'
  if (wake) return at ? `Say "${wake}" or type @${n} to ask it something.` : `Say "${wake}" to ask it something.`
  if (at && t.pushToAsk) return `Type @${n} or use Push-to-Ask to ask it something.`
  if (at) return `Type @${n} to ask it something.`
  if (t.pushToAsk) return `${owner} can ask it with Push-to-Ask.`
  return 'It answers direct messages only.'
}
export function joinText({name, nick, owner, provider, voice, triggers}) {
  if (voice) return `${nick} joined for ${owner}. What it hears in this channel is sent to ${provider} while it is here. ${askClause({name, owner, triggers})} ${owner} can dismiss it at any time.`
  return triggers?.mention === false
    ? `${nick} joined for ${owner}. Direct messages to it are sent to ${provider}. It does not hear voice.`
    : `${nick} joined for ${owner}. Messages in this channel that mention @${name} are sent to ${provider}. It does not hear voice.`
}
export const leaveText = (nick, why) => why === 'empty' ? `${nick} left (no one listening). It no longer hears this channel.` : `${nick} left. It no longer hears this channel.`
export const providerText = (nick, provider) => `${nick} now uses ${provider}. What it hears in this channel is sent to ${provider} while it is here.`
const describe = (owner, provider, voice) => `AI agent of ${owner}, provider: ${provider}. ${voice ? 'Voice and chat' : 'Chat addressed to it'} in this channel is processed by ${provider} while it is here.`

// BBCode tags TeamSpeak clients render (links, images, colours, layout).
const BBCODE = /\[\/?(?:b|i|u|s|url|img|color|size|quote|code|list|\*|left|right|center|justify|hr|table|tr|td|th|time|spoiler|h\d)(?:=[^\]]*)?\]/gi
// Plain text, at most CHAT_PARTS messages of ≤ 1024 bytes. Model output can
// carry no markup: BBCode tags are removed (TeamSpeak has no escape for
// them), while plain brackets such as "[AI]" stay as they are.
export function chatParts(text, {allowLinks = false} = {}) {
  let clean = String(text ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, c => c === '\n' ? '\n' : ' ').replace(BBCODE, '').trim()
  if (!allowLinks) clean = clean.replace(/\b(?:https?|ftp):\/\/\S+/gi, '(link removed)')
  const parts = []
  let rest = clean
  while (rest && parts.length < CHAT_PARTS) {
    let cut = rest.length
    while (Buffer.byteLength(rest.slice(0, cut)) > CHAT_BYTES) cut = Math.floor(cut * 0.9)
    if (cut < rest.length) { const space = rest.lastIndexOf(' ', cut); if (space > cut * 0.6) cut = space }
    let part = rest.slice(0, cut).trim()
    rest = rest.slice(cut).trim()
    if (rest && parts.length === CHAT_PARTS - 1) { while (Buffer.byteLength(part + '…') > CHAT_BYTES) part = part.slice(0, -8); part += '…'; rest = '' }
    if (part) parts.push(part)
  }
  return parts
}

// Token bucket for the companion's own command lines (SDK flood-control
// recipe): 5 points/s, burst 50; a chat line costs 15, anything else 5.
function bucket() {
  let tokens = 50, at = performance.now()
  return next => async (line, options) => {
    const cost = /^sendtextmessage\b/.test(line.text) ? 15 : 5
    for (;;) {
      const now = performance.now()
      tokens = Math.min(50, tokens + (now - at) * 0.005); at = now
      if (tokens >= cost) { tokens -= cost; break }
      await delay(Math.ceil((cost - tokens) / 0.005), undefined, {signal: options.signal})
    }
    return next(line, options)
  }
}

export class Companion {
  constructor({agent, identity, address, ownerNick, providerName, voice, emit}) {
    this.agent = agent
    this.voice = !!voice
    this.emit = emit
    this.ownerNick = ownerNick
    this.providerName = providerName
    this.abort = new AbortController()
    this.queue = []
    this.levels = []
    this.sentLevels = []
    this.stats = {runs: 0, underruns: 0, stalls: 0, tight: 0, overflow: 0, primeWait: []}
    this.sending = false
    this.framesSent = 0
    this.recording = false
    this.chatAllowed = true
    this.left = false
    const base = agent.name
    this.nickname = agent.companion.nickFormat === 'prefix' ? `[AI] ${base}` : `${base} [AI]`
    this.identity = identity
    this.address = address
  }
  get client() { return this.c }
  get clientID() { return this.c?.clientID }
  get live() { return !!this.c && this.c.status === 'connected' && !this.left }

  // Connect into `channelID` of the owner's server. Throws the SDK error on
  // refusal (the caller maps it with joinError).
  async join({serverPassword, channelID, channelPassword, path}) {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(SETUP_BUDGET)])
    const deadline = Date.now() + SETUP_BUDGET
    const make = nickname => new Client(this.identity, this.address, nickname, {
      serverPassword, defaultChannel: path, defaultChannelPassword: channelPassword || undefined,
      metaData: AI_MARKER, nicknameLookup: false, lineMiddleware: [bucket()]})
    this.c = make(this.nickname)
    this.wire()
    await this.c.connect({signal})
    await this.c.view.whenReady({signal})
    const paced = async task => {
      for (;;) {
        try { return await task() } catch (error) {
          const wait = floodWaitMs(error)
          if (wait === undefined || Date.now() + wait + FLOOD_MARGIN >= deadline) throw error
          this.emit('joining', {seconds: Math.ceil((wait + FLOOD_MARGIN) / 1000)})
          await delay(wait + FLOOD_MARGIN, undefined, {signal})
        }
      }
    }
    // The name path did not land us in the owner's channel: move once.
    if (this.c.channelID !== channelID) await paced(() => moveClient(this.c, this.c.clientID, channelID, {password: channelPassword || undefined, signal}))
    this.paced = paced
    // Voice modes announce working input hardware (voice is only relayed
    // then); text agents join input-muted. One update, then the flag.
    await paced(() => updateClient(this.c, {isInputMuted: !this.voice, hasInputHardware: this.voice, isOutputMuted: false, hasOutputHardware: true, nicknamePhonetic: this.agent.name.slice(0, 30)}, {signal}))
    // Best effort: guests often may not edit their own description (2568).
    editClient(this.c, this.c.clientID, {description: describe(this.ownerNick, this.providerName, this.voice)}, {signal}).catch(() => {})
    return this.c
  }
  wire() {
    const c = this.c
    c.on('textMessage', m => { if (!this.left) this.emit('text', m) })
    // Who is in its channel changed (enter, leave, move, away, deafen,
    // hardware): the runtime recounts listeners. One event per batch.
    c.on('viewChanged', () => { if (!this.left && c.status === 'connected') this.emit('roster', null) })
    c.on('voiceData', v => { if (!this.left) this.emit('voice', v) })
    c.on('kicked', k => { if (!this.left) this.emit('kicked', {reason: k.reason, by: String(k.invokerName ?? '').slice(0, 30), message: String(k.reasonMessage ?? '').slice(0, 120)}) })
    c.on('clientMoved', m => { if (!this.left && m.clientID === c.clientID && m.reason !== 4) this.emit('moved', {channelID: m.targetChannelID, by: String(m.invokerName ?? '').slice(0, 30), self: !m.invokerName || m.invokerUID === c.uid}) })
    c.on('disconnected', () => { if (!this.left) { this.left = true; this.stopVoice(); this.emit('gone', null) } })
  }
  // Recording flag: on before any audio is forwarded, off on pause/leave.
  async setRecording(on) {
    if (!this.live || this.recording === on) return
    await this.paced(() => updateClient(this.c, {isRecording: on}, {signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(4000)])}))
    this.recording = on
  }
  // Pause/Play in ONE clientupdate. Paused = TeamSpeak's own Browse state
  // (no input or output hardware: the server sends it 0 voice frames) plus
  // Away "Paused" and the recording flag off, honest in every client. Play
  // turns hardware and the recording flag on before any provider session
  // opens, so audio never reaches a provider without the flag.
  async setPresence({paused}) {
    if (!this.live) return
    const update = paused
      ? {isRecording: false, hasInputHardware: false, hasOutputHardware: false, isAway: true, awayMessage: 'Paused'}
      : {isRecording: this.voice, hasInputHardware: this.voice, hasOutputHardware: true, isInputMuted: !this.voice, isAway: false, awayMessage: ''}
    await this.paced(() => updateClient(this.c, update, {signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(4000)])}))
    this.recording = !paused && this.voice
    this.paused = !!paused
  }
  // Voice mode changed live (voice <-> text): hardware follows on the next Play.
  setVoice(on) { this.voice = !!on }
  // A live provider change: a one-line honest channel notice and description.
  async providerChanged(providerName) {
    if (!this.live || providerName === this.providerName) return
    this.providerName = providerName
    editClient(this.c, this.c.clientID, {description: describe(this.ownerNick, providerName, this.voice)}).catch(() => {})
    if (this.chatAllowed) await sendChannelMessage(this.c, providerText(this.nickname, providerName)).catch(() => {})
  }
  talkPowerOk() {
    const v = this.c.view, self = v.client(this.c.clientID), ch = v.channel(this.c.channelID)
    const needed = Number.isFinite(ch?.neededTalkPower) ? ch.neededTalkPower : 0
    return needed <= (self?.talkPower ?? 0) || !!self?.isTalker
  }
  async requestTalk() {
    await updateClient(this.c, {isRequestingTalk: true, talkRequestMessage: `AI agent ${this.agent.name} (owner: ${this.ownerNick}) requests talk power`.slice(0, 120)}).catch(() => {})
  }
  async say(text, {to} = {}) {
    if (!this.live || !this.chatAllowed) return 0
    const parts = chatParts(text, {allowLinks: this.agent.allowLinks})
    let sent = 0
    for (const part of parts) {
      try {
        if (to !== undefined) await sendPrivateMessage(this.c, to, part)
        else await sendChannelMessage(this.c, part)
        sent++
      } catch (error) {
        if (error?.code === ErrorCode.PermissionsClientInsufficient) { this.chatAllowed = false; this.emit('notice', 'This server’s permissions don’t allow the AI agent to send messages.') }
        break
      }
    }
    return sent
  }
  async announce(owner, provider) {
    const sent = await this.say(joinText({name: this.agent.name, nick: this.nickname, owner, provider, voice: this.voice, triggers: this.agent.triggers}))
    if (sent) this.announced = true
    return sent
  }
  async moveTo(channelID, password) {
    await this.paced(() => moveClient(this.c, this.c.clientID, channelID, {password: password || undefined}))
  }
  // ---- voice out: FIFO of Opus frames on a steady 20 ms clock ----
  // Provider audio arrives in bursts and gaps (network, server-side
  // synthesis); listeners' jitter buffers are small (Soundstage starts at
  // ~60 ms, TeamSpeak's own is similar). So:
  //  - a talk spurt starts only with PRIME_FRAMES queued (or PRIME_MS after
  //    its first frame, or at once when the reply already ended), so a slow
  //    second delta never drains the listener right after the first word;
  //  - frame n of a run is due at start + n*20 ms and each timer turn sends
  //    at most one frame, at least MIN_GAP ms after the previous one, so
  //    timer lateness (Windows' 15.6 ms tick, a busy main loop) never makes
  //    a back-to-back pair and never accumulates;
  //  - an underrun ends the run (no catch-up burst later): the next frames
  //    re-prime with REPRIME_FRAMES and start a fresh, re-anchored run;
  //  - a main-loop stall beyond CATCHUP frames re-anchors instead of
  //    trying to win the time back.
  // stats: what this companion really did (Connection info / lab evidence).
  codec() { const codec = this.c?.view.channel(this.c.channelID)?.codec; return codec === 4 || codec === 5 ? codec : null }
  queueFrame(frame, rms = 0) {
    if (!this.live || !(frame instanceof Uint8Array) || !frame.length) return
    if (frame.length > MAX_VOICE_FRAME_SIZE) { this.oversize = (this.oversize ?? 0) + 1; return }
    // Memory bound (60 min ahead of the clock): beyond it the newest audio is
    // refused (never the start of a reply), and the owner hears why.
    if (this.queue.length >= QUEUE_MAX) {
      if (!this.stats.overflow++) this.emit('notice', 'This answer is over an hour of speech ahead of playback, so the rest of it was not kept.')
      return
    }
    this.queue.push(frame)
    this.levels.push(rms)
    this.maxFrame = Math.max(this.maxFrame ?? 0, frame.length)
    if (this.sending) return
    // A reply that follows at once continues the talk spurt: no marker between.
    if (this.markerPending) { clearTimeout(this.timer); this.markerPending = false }
    if (this.primeAt === undefined) { this.primeAt = performance.now(); clearTimeout(this.primeTimer); this.primeTimer = setTimeout(() => this.startClock(), this.primeMs) }
    if (this.queue.length >= this.primeFrames) this.startClock()
  }
  // The reply's last frame is queued: send the end-of-speech marker after it.
  endSpeech() {
    this.ending = true
    if (this.sending) return
    if (this.queue.length) this.startClock()
    else this.finish()
  }
  startClock() {
    clearTimeout(this.primeTimer)
    if (this.sending || !this.queue.length) return
    this.stats.primeWait.push(Math.round(performance.now() - (this.primeAt ?? performance.now())))
    if (this.stats.primeWait.length > 64) this.stats.primeWait.shift()
    this.primeAt = undefined
    clearTimeout(this.timer)
    this.markerPending = false
    this.sending = true
    this.stats.runs++
    this.clockStart = performance.now()
    this.clockFrames = 0
    const tick = () => {
      if (!this.sending) return
      const now = performance.now()
      // (+1e-6: a turn that lands exactly on a frame's time, give or take a
      // float rounding, sends it rather than waiting another timer tick.)
      let due = Math.floor((now - this.clockStart) / FRAME_MS + 1e-6) + 1
      // Stalled main loop: keep CATCHUP frames to catch up, re-anchor the rest.
      if (due - this.clockFrames > CATCHUP) { this.clockStart += (due - this.clockFrames - CATCHUP) * FRAME_MS; due = this.clockFrames + CATCHUP; this.stats.stalls++ }
      if (!this.queue.length) {
        if (this.ending) return this.finish()
        // Underrun mid-reply (a frame is due and none is here): end this
        // run; the next frames re-prime and start a fresh one.
        if (this.clockFrames < due) { this.sending = false; this.stats.underruns++; this.primeFramesNow = REPRIME_FRAMES; return }
      } else if (this.clockFrames < due) {
        // One frame per turn: two datagrams sent back to back can reach
        // listeners swapped (seen on beta15 loopback), and receivers that
        // play in arrival order lose one. A late turn catches up in
        // MIN_GAP steps instead.
        const frame = this.queue.shift(), rms = this.levels.shift() ?? 0
        const codec = this.codec()
        try { if (codec && this.live) this.c.sendVoice(frame, codec) } catch { /* dropped while leaving */ }
        this.clockFrames++; this.framesSent++
        if (this.lastSentAt !== undefined && now - this.lastSentAt < MIN_GAP) this.stats.tight++
        this.lastSentAt = now
        this.sentLevels.push(now, rms)
        if (this.sentLevels.length > 600) this.sentLevels.splice(0, this.sentLevels.length - 600)   // ~6 s of (time, level)
        if (!this.queue.length && this.ending) return this.finish()
      }
      // Next turn: when the next frame is due, never sooner than MIN_GAP after this send.
      const at = Math.max(this.clockStart + this.clockFrames * FRAME_MS, (this.lastSentAt ?? 0) + MIN_GAP)
      this.timer = setTimeout(tick, Math.max(0, at - performance.now()))
    }
    tick()
  }
  get primeFrames() { return this.primeFramesNow ?? PRIME_FRAMES }
  get primeMs() { return this.primeFramesNow ? REPRIME_MS : PRIME_MS }
  // The agent's own recent output level: [time, rms, time, rms, ...] (ms,
  // performance.now()) of frames actually sent (echo/bleed checks).
  sentSince(t) { const out = []; for (let i = 0; i < this.sentLevels.length; i += 2) if (this.sentLevels[i] >= t) out.push(this.sentLevels[i], this.sentLevels[i + 1]); return out }
  // The end-of-speech marker goes out in the next 20 ms slot, after the last
  // frame, so listeners do not receive it ahead of that frame.
  finish() {
    this.sending = false
    this.ending = false
    this.primeFramesNow = undefined
    this.primeAt = undefined
    clearTimeout(this.primeTimer)
    clearTimeout(this.timer)
    this.markerPending = true
    this.timer = setTimeout(() => {
      this.markerPending = false
      if (this.sending || this.queue.length) return
      try { const codec = this.codec(); if (codec && this.live) this.c.sendVoice(new Uint8Array(), codec) } catch {}
      this.emit('spoken', {framesSent: this.framesSent})
    }, FRAME_MS)
  }
  // Barge-in / stop: nothing queued goes out, the listener hears the end now.
  stopVoice() {
    const had = this.sending || this.queue.length > 0 || this.markerPending || this.primeAt !== undefined
    this.markerPending = false
    this.queue = []
    this.levels = []
    this.ending = false
    this.primeFramesNow = undefined
    this.primeAt = undefined
    clearTimeout(this.primeTimer)
    clearTimeout(this.timer)
    if (this.sending || had) { this.sending = false; try { const codec = this.codec(); if (codec && this.live) this.c.sendVoice(new Uint8Array(), codec) } catch {} }
    return had
  }
  // Bounded: recording flag off (≤ 1.2 s), the leave notice (≤ 0.8 s, only
  // after a posted join notice and only while still connected), then the
  // goodbye (≤ 1.2 s).
  async leave(reason = 'AI agent left with its owner', {notice = false, why} = {}) {
    if (this.left && !this.c) return
    const wasLeft = this.left
    this.left = true
    this.stopVoice()
    this.abort.abort()
    const c = this.c
    if (!c || wasLeft) return
    if (this.recording) { this.recording = false; await updateClient(c, {isRecording: false}, {signal: AbortSignal.timeout(1200)}).catch(() => {}) }
    if (notice && this.announced && this.chatAllowed && c.status === 'connected') await sendChannelMessage(c, leaveText(this.nickname, why), {signal: AbortSignal.timeout(800)}).catch(() => {})
    await c.disconnect({reasonMessage: reason.slice(0, 80), signal: AbortSignal.timeout(1200)}).catch(() => {})
  }
}
