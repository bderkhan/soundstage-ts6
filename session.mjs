import { Client, subscribeAllChannels, subscribeChannel, unsubscribeChannel, GroupWhisperType, GroupWhisperScope, MAX_VOICE_FRAME_SIZE } from '@honeybbq/teamspeak/client'
import { ErrorCode, Reason, floodWaitMs, getClientConnectionInfo, getClientProperties, getClientUIDByID, moveClient, sendChannelMessage, sendChatComposing, sendPrivateMessage, sendServerMessage, updateClient } from '@honeybbq/teamspeak'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createStreamAdapter } from './streams.mjs'
import { watchModeration } from './moderation.mjs'
// How many bytes a text message is over the limit (0 or less: it fits),
// channel, private and broadcast alike. Two limits, measured on beta15: 8192
// UTF-8 bytes (8193 answers 1541), and a command line of about 9200 bytes as
// sent, where space / \ | and line breaks take two. A longer line gets no
// answer at all. 9100 leaves room for the rest of the line. The page counts
// the same way (ui/composer.js overBy).
export function chatOver(text) {
  const bytes = Buffer.byteLength(text), twice = text.match(/[\\/ |\x07\b\f\n\r\t\v]/g)?.length ?? 0
  return Math.max(bytes - 8192, bytes + twice - 9100)
}

const CONNECT_BUDGET = 18000
const FLOOD_MARGIN = 250
// Channel voice is dropped while whispering and briefly after release, so
// frames already queued in the channel encoder never carry whispered speech.
const WHISPER_GUARD = 200
// Who may hold the native recording flag (client_is_recording). The flag is
// on while any owner holds it: the local recorder (recording.mjs), the Clip
// That replay buffer, a local AI assistant listening in.
export const RECORDING_OWNERS = Object.freeze(['recorder', 'replay', 'aiLocal'])
// A Soundstage AI companion announces itself in client_meta_data.
const AI_MARKER = 'soundstage-ai/1'
const MAX_CHANNEL_PASSWORDS = 256
// client_talk_request_msg: beta15 takes up to 50 characters (code points;
// 51 is refused with 1541).
const TALK_REQUEST_MAX = 50
// Plain words for a refused talk request (main.mjs returns err.talk).
const TALK_REFUSED = {1538:'This room doesn’t need a request now. You can already speak here, or it no longer needs talk power.',
  1541:`Keep the reason to ${TALK_REQUEST_MAX} characters.`, 2568:'This server doesn’t let you ask to speak here.'}

// virtualserver_hostmessage_mode 3 (ModalQuit): the server wants the message
// shown and the client to leave. start() ends the connection before it is
// live (never unmuted, no voice) and rejects with this; `text` is the
// server's message (untrusted plain text, capped).
export class HostMessageQuit extends Error {
  constructor(text) {
    super('Host message quit')
    this.name = 'HostMessageQuit'
    this.text = clean(text, 1024)
  }
}
// Why a live session ended, as one word the page's reconnect table knows
// (ui/recover.js). beta.33 types every case it can name (lane join probe on
// beta15): only a silent or broken link is 'timeout' / 'stalled'; whatever is
// not recognised stays 'unknown', which is never retried.
export function dropCause(error) {
  if (error === undefined) return {cause:'left'}
  if (error?.name === 'ConnectionTimeoutError') return {cause:'timeout'}
  if (error?.name === 'ConnectionStalledError') return {cause:'stalled'}
  if (error?.name !== 'RemovedError') return {cause:'unknown'}
  const cause = {[Reason.KickServer]:'kick', [Reason.KickServerBan]:'ban', [Reason.ServerStop]:'stopped', [Reason.ServerShutdown]:'stopped'}[error.reason]
  return {cause:cause ?? 'unknown'}
}
// Why a connection attempt failed, for the same table. Only failures that
// mean "no answer" count as 'network'.
const NO_ANSWER = new Set(['ENETUNREACH','EHOSTUNREACH','ENETDOWN','EHOSTDOWN','ECONNREFUSED','ETIMEDOUT','EADDRNOTAVAIL','ENOTFOUND','EAI_AGAIN','ENODATA','ESERVFAIL'])
export function connectCause(err) {
  const wait = floodWaitMs(err)
  if (wait !== undefined) return {cause:'limited', wait:Math.ceil(wait / 1000)}
  const named = {Busy:'busy', Cancelled:'cancelled', 'Identity locked':'identity', 'Identity missing':'identity'}[err?.message]
  if (named) return {cause:named}
  if (err instanceof HostMessageQuit) return {cause:'quit'}
  if (err?.name === 'InvalidAddressError') return {cause:'address'}
  if (typeof err?.code === 'number' && err.name === 'ServerError') {
    if (err.code === ErrorCode.ConnectFailedBanned) return {cause:/flood/i.test(String(err.extraMessage ?? '')) ? 'flood' : 'banned'}
    return {cause:{521:'closing', 1028:'password', 513:'nickname', 519:'identity'}[err.code] ?? 'refused'}
  }
  if (['ConnectionTimeoutError','ConnectionStalledError','CommandTimeoutError','TimeoutError'].includes(err?.name)) return {cause:'network'}
  if (NO_ANSWER.has(err?.code) || NO_ANSWER.has(err?.cause?.code)) return {cause:'network'}
  if (err?.name === 'AbortError') return {cause:'cancelled'}
  return {cause:'unknown'}
}
// Group radio (sendGroupWhisper): who and where, as the page names them.
// Measured on beta15 (work/builder/wave031/BETA15-FACTS.md §1): every
// type and scope here routes exactly as named and bystanders hear nothing.
// Hidden DM peers kept at most (oldest out first).
const HIDDEN_PEERS = 64
const GROUP_TYPES = {server:GroupWhisperType.ServerGroup, channel:GroupWhisperType.ChannelGroup, commander:GroupWhisperType.ChannelCommander, everyone:GroupWhisperType.AllClients}
const GROUP_SCOPES = {all:GroupWhisperScope.AllChannels, current:GroupWhisperScope.CurrentChannel, parent:GroupWhisperScope.ParentChannel,
  parents:GroupWhisperScope.AllParentChannels, family:GroupWhisperScope.ChannelFamily, complete:GroupWhisperScope.CompleteChannelFamily, sub:GroupWhisperScope.Subchannels}
// Server-supplied text for the renderer: a string, capped, NUL-free.
function clean(value, max) { return typeof value === 'string' ? value.replace(/\0/g, '').slice(0, max) : '' }
// Icon ids are unsigned 32-bit; the protocol may carry them signed. 0 = none.
function iconId(value) {
  let n = Number(value)
  if (!Number.isInteger(n) || n === 0 || n < -0x80000000 || n > 0xffffffff) return 0
  if (n < 0) n += 0x100000000
  return n
}
// {active} (owner 'recorder'), {owner, active} or a bare boolean.
function recordingRequest(arg) {
  const request = typeof arg === 'boolean' ? {active: arg} : arg
  const owner = request?.owner ?? 'recorder'
  if (typeof request?.active !== 'boolean' || !RECORDING_OWNERS.includes(owner)) return null
  return {owner, active: request.active}
}

export class Session {
  // RAM only, for main-process consumers (invites, AI companions) through
  // secrets(): never in snapshot(), IPC replies or logs; wiped in close().
  #serverPassword = ''
  // Channel id (string) -> the password a successful join used.
  #channelPasswords = new Map()
  constructor(identity, {address, nickname, password, defaultChannel, defaultChannelPassword, privilegeKey}, emit) {
    // Let the SDK validate hostnames, IP literals and optional ports, including [IPv6]:port.
    if (typeof address !== 'string' || !address.trim() || address.length > 256 || typeof nickname !== 'string' || !nickname.trim() || nickname.length > 30 || typeof password !== 'string') throw Error('Invalid settings')
    // clientinit extras: land in a channel by name (or "/<cid>") without a
    // visible move, its password, and a privilege key used once at join
    // (RAM only; the SDK sends it on the first successful connection only).
    const channel = typeof defaultChannel === 'string' && defaultChannel.trim() && defaultChannel.length <= 64 && !/[\p{Cc}\p{Bidi_Control}]/u.test(defaultChannel) ? defaultChannel.trim() : undefined
    const channelPassword = channel && typeof defaultChannelPassword === 'string' && defaultChannelPassword && defaultChannelPassword.length <= 512 ? defaultChannelPassword : undefined
    const token = typeof privilegeKey === 'string' && privilegeKey.trim() && privilegeKey.trim().length <= 256 && !/[\s\x00-\x1f\x7f]/.test(privilegeKey.trim()) ? privilegeKey.trim() : undefined
    // The page's Joining steps (wave028-ux dom-map: Finding host / Reaching
    // the server / Logging in / Loading channels) follow the SDK's own trace
    // milestones; nothing secret is passed on.
    const stage = name => () => { if (!this.live) this.emit?.('connecting', {stage: name}) }
    const trace = {resolveStart: stage('find'), resolveDone: stage('reach'), handshakeDone: stage('login'), sessionStart: stage('channels')}
    this.client = new Client(identity, address, nickname.trim(), { serverPassword: password, nicknameLookup: false,
      defaultChannel: channel, defaultChannelPassword: channelPassword, privilegeKey: token, trace })
    this.#serverPassword = password
    this.emit = emit
    this.muted = true
    this.deaf = false
    // Browse: connected and listed in a channel with sound off (no input or
    // output hardware, input muted). The server then sends no voice to this
    // client and drops any it sends (beta15: 0/50 frames both ways). Every
    // connection starts here; action('voice', {on:true}) joins voice.
    this.browsing = true
    this.abort = new AbortController()
    this.recipients = new Map()
    // Client IDs this session asked the server to stop sending voice from
    // (moderation.mjs localMute). The server forgets it when either leaves.
    this.localMuted = new Set()
    // Owners currently holding the recording flag (see RECORDING_OWNERS).
    this.recordingOwners = new Set()
    // The isRecording value last sent: a session starts not recording.
    this.recordSent = false
    // Voice frames refused for exceeding MAX_VOICE_FRAME_SIZE (484 bytes).
    this.droppedVoiceFrames = 0
    // Private mic check (action 'micCheck'): while on, nothing that carries
    // speech leaves this session, whoever asks: channel voice, push to
    // whisper (also a key already held), the soundboard mixed into voice, and
    // Push-to-Ask (main.mjs). Ending it never unmutes.
    this.txHold = false
    // Voice and whisper packets handed to the SDK, and those the private
    // check refused (connectionInfo reports them as `tx`).
    this.tx = {voice: 0, whisper: 0, held: 0}
    // Optional main-process hook (AI runtime): clid -> this app's own companion.
    this.isOwnCompanion = undefined
    this.groupTableHash = ''
    // Rooms whose people this client can see (channelSubscribed, plus every
    // room it joined or moved into). Rooms the user chose to hide are in
    // `hidden`; any other room is unknown: the server skipped it (subscribe
    // power) and said nothing, so it must never read as empty.
    this.subscribed = new Set()
    this.hidden = new Set()
  }
  // Main process only. Never send the result to a renderer or log it.
  secrets() {
    return Object.freeze({serverPassword: this.#serverPassword, channelPasswords: new Map(this.#channelPasswords)})
  }
  async start() {
    const c = this.client
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(CONNECT_BUDGET)])
    const deadline = Date.now() + CONNECT_BUDGET
    // Beta15 keeps anti-flood points for a moment after a busy session (two
    // watched streams): an immediate reconnect is accepted, then its first
    // setup command is refused with 524 and a named wait. A refused command
    // was not run: send it again once that wait passes, within this connect
    // budget only. The connection attempt itself is never repeated.
    const paced = async task => {
      for (;;) {
        try { return await task() } catch (error) {
          const wait = floodWaitMs(error)
          if (wait === undefined || Date.now() + wait + FLOOD_MARGIN >= deadline) throw error
          console.warn(`[session] setup refused by TeamSpeak anti-flood (524), wait ${wait} ms`)
          this.emit('connecting', {seconds: Math.ceil((wait + FLOOD_MARGIN) / 1000)})
          await delay(wait + FLOOD_MARGIN, undefined, {signal})
        }
      }
    }
    c.on('disconnected', ({error} = {}) => {
      // The reason travels with the end (ui/recover.js decides on it).
      if (this.live) this.emit('ended', dropCause(error))
      this.live = false
      clearInterval(this.refresh)
    })
    c.on('clientLeave', ({clientID}) => { this.recipients.delete(clientID); this.composed?.delete(clientID); this.localMuted.delete(clientID) })
    c.on('viewChanged', () => { if (this.live) this.snapshot() })
    c.on('voiceData', ({clientID, codec, data, seq, whisper}) => {
      if (this.live && !this.deaf && !this.browsing && (codec === 4 || codec === 5)) this.emit('voice', {clientID, data, seq, whisper: !!whisper})
    })
    // Your own server groups changed (a privilege key, an admin, yourself):
    // main clears cached refusals (invites, media), the page re-reads what
    // depends on your rights. The roster follows through viewChanged.
    const groups = added => ({clientID, groupID}) => {
      if (this.live && clientID === c.clientID) this.emit('selfGroups', {added, group: String(groupID)})
    }
    c.on('clientServerGroupAdded', groups(true))
    c.on('clientServerGroupRemoved', groups(false))
    c.on('textMessage', m => {
      const own = m.invokerID === c.clientID
      const room = m.targetMode === 1 ? `dm:${own ? m.targetID : m.invokerID}` : m.targetMode === 2 ? String(c.channelID) : 'server'
      this.emit('chat', {room, author:m.invokerName, text:m.message, own, from:m.invokerID})
    })
    // Typing in (or closing) a private chat with us: only for the bound roster entry.
    const typing = closed => ({clientID, uid}) => {
      const current = c.view.client(clientID), recipient = this.recipients.get(clientID)
      if (this.live && current && recipient && current.uid === uid && recipient.uid === uid && recipient.name === current.nickname) this.emit('composing', {room:`dm:${clientID}`, ref:recipient.ref, closed})
    }
    c.on('clientChatComposing', typing(false))
    c.on('clientChatClosed', typing(true))
    // Which rooms' people are known (see this.subscribed). Joining or moving
    // into a room subscribes it without an event; leaving keeps it.
    c.on('channelSubscribed', ({channelID}) => { this.subscribed.add(String(channelID)); this.hidden.delete(String(channelID)) })
    c.on('channelUnsubscribed', ({channelID}) => this.subscribed.delete(String(channelID)))
    c.on('channelDeleted', ({channelID}) => { this.subscribed.delete(String(channelID)); this.hidden.delete(String(channelID)) })
    c.on('clientMoved', ({clientID, targetChannelID}) => { if (clientID === c.clientID) { this.subscribed.add(String(targetChannelID)); this.hidden.delete(String(targetChannelID)) } })
    watchModeration(this)
    await c.connect({signal})
    await c.view.whenReady({signal})
    this.subscribed.add(String(c.channelID))
    // Host message mode 3 (ModalQuit): leave before anything is set up, so
    // the session never goes live, never unmutes and sends no voice.
    if (c.serverCapabilities?.hostMessageMode === 3) {
      const quit = new HostMessageQuit(c.serverCapabilities.hostMessage)
      await c.disconnect().catch(() => {})
      throw quit
    }
    // Always start in Browse: sound off in place. The SDK's clientinit
    // announces hardware on; this first clientupdate turns it off before any
    // voice could flow (none is sent before the page joins voice). Joining
    // voice is action('voice', {on:true}) (ui/app.js joinVoice).
    await paced(() => updateClient(c, {isInputMuted:true, isOutputMuted:false, hasInputHardware:false, hasOutputHardware:false}, {signal}))
    // Some servers allow the current room only; a flood refusal is not that.
    await paced(() => subscribeAllChannels(c,{signal})).catch(error => { if (floodWaitMs(error) !== undefined) throw error })
    signal.throwIfAborted()
    if (c.view.status !== 'live') throw Error('Offline')
    this.streams = createStreamAdapter(c, event => this.emit('stream',event))
    this.live = true
    this.refresh = setInterval(() => this.snapshot(), 5000)
    this.snapshot()
  }
  snapshot() {
    const c = this.client, v = c.view
    const channels = [], seen = new Set()
    const visit = (list, depth) => {
      for (const ch of list) {
        if (seen.has(ch.id)) continue
        seen.add(ch.id)
        // Channel facts (ui/channel-facts.js). beta15's welcome channellist and
        // channel notifications carry them to every voice client. Not given =
        // unknown (left out), never 0 / unlimited / open.
        channels.push({id:String(ch.id), name:ch.name, locked:ch.hasPassword, depth, topic:ch.topic, codec:ch.codec,
          icon:iconId(ch.iconID), neededTalkPower:Number.isFinite(ch.neededTalkPower) ? ch.neededTalkPower : undefined,
          maxClients:Number.isInteger(ch.maxClients) ? ch.maxClients : undefined,
          maxUnlimited:typeof ch.isMaxClientsUnlimited === 'boolean' ? ch.isMaxClientsUnlimited : undefined,
          isDefault:ch.isDefault === true, lifetime:ch.isPermanent ? 'permanent' : ch.isSemiPermanent ? 'semi' : 'temporary',
          // Wave 031 room facts (every client gets them on beta15). parent +
          // order: sibling order for reordering (order = the sibling before it).
          parent:String(ch.parentID ?? 0n), order:String(ch.order ?? 0n),
          quality:Number.isInteger(ch.codecQuality) ? ch.codecQuality : undefined,
          unencrypted:typeof ch.isUnencrypted === 'boolean' ? ch.isUnencrypted : undefined,
          silenced:typeof ch.isForcedSilence === 'boolean' ? ch.isForcedSilence : undefined,
          familyMax:Number.isInteger(ch.maxFamilyClients) ? ch.maxFamilyClients : undefined,
          familyUnlimited:typeof ch.isMaxFamilyClientsUnlimited === 'boolean' ? ch.isMaxFamilyClientsUnlimited : undefined,
          familyInherited:typeof ch.isMaxFamilyClientsInherited === 'boolean' ? ch.isMaxFamilyClientsInherited : undefined,
          deleteDelay:Number.isFinite(ch.deleteDelayMs) && ch.deleteDelayMs > 0 ? Math.round(ch.deleteDelayMs / 1000) : undefined,
          phonetic:clean(ch.namePhonetic, 64),
          // 'known': people in it are listed; 'hidden': you chose not to see
          // them; 'unknown': the server didn't let you (never "empty").
          roster:this.subscribed.has(String(ch.id)) ? 'known' : this.hidden.has(String(ch.id)) ? 'hidden' : 'unknown'})
        if (depth < 32) visit(v.children(ch.id), depth+1)
      }
    }
    visit(v.children(), 0)
    visit(v.channels.values(), 0)
    // Like the official client, list voice clients only: ServerQuery
    // connections (client_type 1, e.g. serveradmin) are neither shown nor DM
    // or whisper targets. Our own entry always stays.
    const voice = p => p.type === 0 || p.id === c.clientID
    // Numeric client IDs can be reused. Bind each DM to this particular roster entry.
    // Someone who drops out of view WITHOUT a clientLeave went out of view with
    // a room you (or the server) don't show (beta15: unsubscribing sends no
    // leave). They stay a DM peer with the same ref, marked hidden, until a
    // leave, a mismatch on reappearing, or a send that finds them gone (send
    // checks their UID with the server first: a client id can be reused).
    for (const [id, r] of this.recipients) {
      const p = v.client(id)
      if (p && !voice(p)) this.recipients.delete(id)
      else if (!p && !r.hidden) r.hidden = Date.now()
    }
    const hidden = [...this.recipients].filter(([, r]) => r.hidden).sort((a, b) => a[1].hidden - b[1].hidden)
    for (const [id] of hidden.slice(0, Math.max(0, hidden.length - HIDDEN_PEERS))) this.recipients.delete(id)
    const people = Array.from(v.clients.values()).filter(voice).map(p => {
      let recipient=this.recipients.get(p.id)
      if (!recipient || recipient.uid!==p.uid || recipient.name!==p.nickname) {
        recipient={uid:p.uid, name:p.nickname, ref:randomUUID()}
        this.recipients.set(p.id,recipient)
      }
      recipient.hidden = 0
      // uid: the member's public TeamSpeak identity (never a key); the
      // renderer keys per-user volume to it, not to the reusable numeric id.
      return {id:p.id, ref:recipient.ref, uid:typeof p.uid==='string' ? p.uid.slice(0,64) : '', name:p.nickname, channel:String(p.channelID), muted:p.isInputMuted, deaf:p.isOutputMuted,
        isAway:!!p.isAway, awayMessage:p.isAway ? String(p.awayMessage ?? '').slice(0,160) : '', isPrioritySpeaker:!!p.isPrioritySpeaker,
        isChannelCommander:!!p.isChannelCommander, isTalker:!!p.isTalker, isRecording:!!p.isRecording,
        // Asking to speak in a moderated room (client_talk_request) and the
        // optional reason; the server clears both on grant, move, kick or a
        // room that stops needing talk power. A reason is shown only while asking.
        talkRequest:!!p.isRequestingTalk, talkRequestMsg:p.isRequestingTalk ? clean(p.talkRequestMessage, TALK_REQUEST_MAX * 2) : '',
        // Hardware off = "not in voice" (TeamSpeak's own Browse state). Unknown counts as on.
        inputHardware:p.hasInputHardware !== false, outputHardware:p.hasOutputHardware !== false,
        talkPower:Number.isFinite(p.talkPower) ? p.talkPower : undefined,
        // client_flag_avatar: the announced avatar hash ('' for none). The image
        // itself is fetched only on request (avatars.mjs).
        avatar:typeof p.avatar === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p.avatar) ? p.avatar : '',
        localMuted:this.localMuted.has(p.id),
        // Group badges (server groups, channel group), own icon, phonetic name.
        groups:Array.isArray(p.serverGroups) ? p.serverGroups.slice(0,64).map(String) : [],
        cgroup:p.channelGroupID === undefined ? '' : String(p.channelGroupID),
        icon:iconId(p.iconID), phonetic:clean(p.nicknamePhonetic, 30),
        // AI participants: announced by meta data; ownAi only from main's hook.
        ai:typeof p.metaData === 'string' && p.metaData.includes(AI_MARKER), ownAi:this.ownCompanion(p.id)}
    })
    // DM peers out of your view (see above): a DM with them stays open and
    // can still be written; the page says "Not in your view".
    const dmPeers = [...this.recipients].filter(([, r]) => r.hidden).map(([id, r]) => ({id, ref:r.ref, uid:typeof r.uid==='string' ? r.uid.slice(0,64) : '', name:r.name, hidden:true}))
    const state = {server:v.server.name, version:c.serverCapabilities.version, self:c.clientID, channel:String(c.channelID), channels, people, dmPeers, ping:c.roundTrip?.meanMs,
      // This connection: Browse (sound off) or in voice.
      browsing:this.browsing,
      // {known, admin}: your server-level rights as the server pushes them (moderation.mjs watchRights).
      rights:this.rights?.() ?? {known:false},
      serverIcon:iconId(v.server.iconID), branding:this.branding(), groupTableHash:this.groupTableHash}
    // The group table (names and icons for badges) only when it changed.
    const table = this.groupTable()
    if (table) { state.groupTable = table; state.groupTableHash = this.groupTableHash }
    this.emit('state', state)
  }
  ownCompanion(id) {
    try { return typeof this.isOwnCompanion === 'function' && this.isOwnCompanion(id) === true } catch { return false }
  }
  // {s:{id:{name,icon,sort}}, c:{…}} when it differs from the last one sent, else undefined.
  groupTable() {
    const v = this.client.view
    if (!v.groupsLoaded) return
    const pack = groups => Object.fromEntries([...groups.values()].slice(0, 512).map(g => [String(g.id), {name:clean(g.name, 64), icon:iconId(g.iconID), sort:Number.isFinite(g.sortID) ? g.sortID : 0}]))
    const table = {s:pack(v.serverGroups), c:pack(v.channelGroups)}
    const hash = createHash('sha256').update(JSON.stringify(table)).digest('base64url').slice(0, 16)
    if (hash === this.groupTableHash) return
    this.groupTableHash = hash
    return table
  }
  // Host banner, host button and host message as the server announces them.
  // Addresses only: nothing is fetched here (server-branding.mjs decides).
  branding() {
    const s = this.client.view.server, caps = this.client.serverCapabilities
    const url = value => typeof value === 'string' && value.length <= 2048 ? value : ''
    const mode = value => Number.isInteger(value) ? value : 0
    return {bannerURL:url(s.bannerURL), bannerImageURL:url(s.bannerImageURL), bannerMode:mode(s.bannerMode),
      bannerIntervalMs:Number.isFinite(s.bannerIntervalMs) ? s.bannerIntervalMs : 0,
      hostButtonURL:url(s.hostButtonURL), hostButtonImageURL:url(s.hostButtonImageURL), hostButtonTooltip:clean(s.hostButtonTooltip, 128),
      // The mode decided at join (initserver); later edits update the text only.
      hostMessage:clean(s.hostMessage || caps?.hostMessage, 1024), hostMessageMode:mode(caps?.hostMessageMode)}
  }
  async action(kind, arg) {
    const c = this.client
    if (!this.live) throw Error('Offline')
    if (kind === 'join' && /^\d+$/.test(arg.id) && c.view.channel(BigInt(arg.id))) {
      await moveClient(c,c.clientID,BigInt(arg.id),{password:arg.password || undefined})
      // Kept (RAM only) once the server accepted it: invites and companions reuse it.
      if (this.live && typeof arg.password === 'string' && arg.password && arg.password.length <= 512) {
        const id = String(BigInt(arg.id))
        this.#channelPasswords.delete(id)
        if (this.#channelPasswords.size >= MAX_CHANNEL_PASSWORDS) this.#channelPasswords.delete(this.#channelPasswords.keys().next().value)
        this.#channelPasswords.set(id, arg.password)
      }
      return
    }
    if (kind === 'chat' && typeof arg.text === 'string' && arg.text.trim() && chatOver(arg.text)<=0) {
      const {onSent} = arg // chat.mjs: told when the line was written
      if (arg.room === String(c.channelID)) return sendChannelMessage(c,arg.text,{onSent})
      if (arg.room === 'server') return sendServerMessage(c,arg.text,{onSent})
      const id = this.bound(arg)
      if (id !== undefined) {
        if (!c.view.client(id)) await this.confirmHidden(id)
        this.composed?.delete(id); return sendPrivateMessage(c,id,arg.text,{onSent})
      }
    }
    // Typing notice to a live DM recipient; at most one per 3 s each.
    if (kind === 'composing') {
      const id = this.bound(arg), now = Date.now()
      if (id === undefined) throw Error('Invalid request')
      // No typing notices to a peer out of view (each would cost a UID check).
      if (!c.view.client(id)) return
      if (now - (this.composed?.get(id) ?? -Infinity) < 3000) return
      ;(this.composed ??= new Map()).set(id, now)
      return sendChatComposing(c,id)
    }
    // Join or leave voice without leaving the server (Browse). One
    // clientupdate carries the hardware and mute flags; joining always
    // starts with the microphone muted (the page unmutes through 'audio').
    // Leaving ends speech first, blocks voice at once, and drops every
    // recording owner (the flag clears in the same update), like a
    // disconnect does. One short anti-flood wait (524) is honoured in place.
    if (kind === 'voice' && typeof arg?.on === 'boolean') {
      const on = arg.on, turn = this.audioTurn = (this.audioTurn ?? 0) + 1
      this.unmuting?.abort()
      const update = on ? {isInputMuted:true, isOutputMuted:!!arg.deaf, hasInputHardware:true, hasOutputHardware:true}
        : {isInputMuted:true, isOutputMuted:false, hasInputHardware:false, hasOutputHardware:false}
      if (!on) {
        this.send(new Uint8Array())
        this.muted = true
        this.browsing = true
        this.whispering = false
        if (this.recordingOwners.size || this.recordSent !== false) {
          this.recordingOwners.clear()
          this.recording = this.flagged = this.flagConfirmed = false
          this.recordTurn = (this.recordTurn ?? 0) + 1
          this.recordSent = false
          update.isRecording = false
        }
      }
      const signal = this.abort.signal
      try { await updateClient(c, update, {signal}) } catch (error) {
        const wait = floodWaitMs(error)
        if (wait === undefined || wait > 6000) throw error
        await delay(wait + FLOOD_MARGIN, undefined, {signal})
        if (!this.live) throw Error('Offline')
        await updateClient(c, update, {signal})
      }
      if (turn !== this.audioTurn) return
      if (on) { this.browsing = false; this.muted = true; this.deaf = !!arg.deaf }
      else this.deaf = false
      if (this.live) this.snapshot()
      return
    }
    if (kind === 'audio') {
      // Not in voice: nothing to mute or unmute (join voice first).
      if (this.browsing) throw Error('Not in voice')
      // Only an explicit end of the private mic check makes unmuting possible again.
      if (this.txHold && arg.muted === false && !arg.deaf) throw Error('Mic check')
      const muted = arg.muted !== false || !!arg.deaf, turn = this.audioTurn = (this.audioTurn ?? 0) + 1
      if (muted) {this.send(new Uint8Array()); this.muted = true}
      this.deaf = !!arg.deaf
      // A mute that arrives while an unmute is still unanswered (Cancel unmute)
      // goes out at once: an unmute not yet written is dropped, one already
      // written is followed straight away (commands run in order), and voice
      // stays blocked because only the latest request sets `muted`.
      if (muted) this.unmuting?.abort()
      const pending = muted ? undefined : this.unmuting = new AbortController()
      try {
        await updateClient(c,{isInputMuted:muted,isOutputMuted:this.deaf,hasInputHardware:true,hasOutputHardware:true},{signal:pending?.signal})
      } catch (error) {
        if (pending?.signal.aborted) return
        throw error
      } finally { if (this.unmuting === pending) this.unmuting = undefined }
      if (turn === this.audioTurn) this.muted = muted
      return
    }
    // Private mic check (ui/mic-test.js). On: close speech in progress, block
    // every send path at once, then set the server's mute flag. Off: only
    // lifts the block; you stay muted until you unmute yourself.
    if (kind === 'micCheck' && typeof arg?.on === 'boolean') {
      const turn = this.holdTurn = (this.holdTurn ?? 0) + 1
      if (!arg.on) { this.txHold = false; return }
      if (!this.txHold) {
        if (this.whispering && !this.muted && !this.deaf) {
          const t = this.whisperTargets(this.whisperTo)
          if (t.group || t.clients.length || t.channels.length) this.whisperFrame(new Uint8Array(), t)
        }
        this.send(new Uint8Array())
      }
      const settled = this.muted && !this.unmuting && c.view.client(c.clientID)?.isInputMuted === true
      this.txHold = true
      this.muted = true
      this.audioTurn = (this.audioTurn ?? 0) + 1
      this.unmuting?.abort()
      // Browse has the microphone off at the server already.
      if (this.browsing || settled) return
      const signal = this.abort.signal, mute = () => updateClient(c, {isInputMuted:true, isOutputMuted:this.deaf, hasInputHardware:true, hasOutputHardware:true}, {signal})
      try {
        try { await mute() } catch (error) {
          const wait = floodWaitMs(error)
          if (wait === undefined || wait > 6000) throw error
          await delay(wait + FLOOD_MARGIN, undefined, {signal})
          if (!this.live) throw Error('Offline')
          if (!this.browsing) await mute()
        }
      } catch (error) {
        // Not started. Still muted here, so nothing goes out.
        if (turn === this.holdTurn) this.txHold = false
        throw error
      }
      return
    }
    if (kind === 'away' && typeof arg?.away === 'boolean') {
      const message = arg.away && typeof arg.message === 'string' ? arg.message.trim().slice(0, 80) : ''
      await updateClient(c, {isAway:arg.away, awayMessage:message})
      return
    }
    // Local recording: the native TeamSpeak flag, so every client (official
    // TeamSpeak included) shows this client as recording. Audio is written
    // (recording.mjs) only after the server accepted it; a stop blocks
    // writes before the clear is even sent. Several owners (RECORDING_OWNERS)
    // share the one flag: it is set when the first starts and cleared when
    // the last stops; nothing is sent in between.
    const recording = kind === 'recording' ? recordingRequest(arg) : null
    if (recording) {
      const {owner, active} = recording, owners = this.recordingOwners
      // Recording covers voice: Browse has none to record.
      if (active && this.browsing) throw Error('Not in voice')
      if (active) owners.add(owner); else owners.delete(owner)
      const want = owners.size > 0
      if (!want) this.recording = false
      try { await this.recordingFlag(want) } catch (error) {
        // Refused or failed: this owner never started.
        if (active) owners.delete(owner)
        throw error
      }
      // Joining a flag another owner already holds (and the server confirmed).
      if (active && this.recordSent === true && this.flagConfirmed && owners.has(owner)) this.recording = true
      return
    }
    // Live rename. The server's answer is the renderer's: 513 (taken), 2568
    // (not allowed here) and 524 (anti-flood, with its wait) map to plain
    // messages in main.mjs. One short anti-flood wait is honoured in place.
    if (kind === 'nickname' && typeof arg?.nickname === 'string') {
      const nickname = arg.nickname.trim()
      if (nickname.length < 3 || nickname.length > 30 || /[\p{Cc}\p{Bidi_Control}]/u.test(nickname)) throw Error('Invalid request')
      if (nickname === c.view.client(c.clientID)?.nickname) return
      const signal = this.abort.signal
      try { await updateClient(c, {nickname}, {signal}) } catch (error) {
        const wait = floodWaitMs(error)
        if (wait === undefined || wait > 3000) throw error
        await delay(wait + FLOOD_MARGIN, undefined, {signal})
        if (!this.live) throw Error('Offline')
        await updateClient(c, {nickname}, {signal})
      }
      return
    }
    // Request to speak / Cancel request in a moderated room (clientupdate
    // client_talk_request + client_talk_request_msg). Asking names the room
    // the page showed: after a move it is refused, never sent for another
    // room. A host grants with clientedit client_is_talker (moderation.mjs).
    if (kind === 'talkRequest' && typeof arg?.on === 'boolean') {
      const message = arg.on && typeof arg.message === 'string' ? arg.message.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim() : ''
      if ([...message].length > TALK_REQUEST_MAX) throw Object.assign(Error('Invalid request'), {talk: TALK_REFUSED[1541]})
      if (arg.on && arg.channel !== String(c.channelID)) throw Object.assign(Error('Moved'), {talk: 'You’re in another room now. Ask again there if you need to.'})
      const update = arg.on ? {isRequestingTalk:true, talkRequestMessage:message} : {isRequestingTalk:false}
      const signal = this.abort.signal
      const send = () => updateClient(c, update, {signal}).catch(error => {
        if (TALK_REFUSED[error?.code]) error.talk = TALK_REFUSED[error.code]
        throw error
      })
      try { await send() } catch (error) {
        const wait = floodWaitMs(error)
        if (wait === undefined || wait > 3000) throw error
        await delay(wait + FLOOD_MARGIN, undefined, {signal})
        if (!this.live) throw Error('Offline')
        if (arg.on && String(c.channelID) !== arg.channel) throw Object.assign(Error('Moved'), {talk: 'You’re in another room now. Ask again there if you need to.'})
        await send()
      }
      return
    }
    // Show or hide the people in a room (channelsubscribe / channelunsubscribe).
    // Hiding is quiet: the server sends no leave for them, and a DM with
    // someone in that room keeps working. Your own room is always shown.
    // Refused (subscribe power, beta15 2568 perm 146) = the server keeps that
    // room's people unknown to you; nothing changes here.
    if (kind === 'roster' && typeof arg?.channel === 'string' && /^\d{1,20}$/.test(arg.channel) && typeof arg.show === 'boolean') {
      const id = BigInt(arg.channel)
      if (!c.view.channel(id)) throw Error('Invalid request')
      if (!arg.show && id === c.channelID) throw Object.assign(Error('Own room'), {roster:'You’re in this room, so its people always show.'})
      const signal = this.abort.signal
      const run = () => (arg.show ? subscribeChannel : unsubscribeChannel)(c, id, {signal})
      try { await run() } catch (error) {
        const wait = floodWaitMs(error)
        if (wait !== undefined && wait <= 6000) { await delay(wait + FLOOD_MARGIN, undefined, {signal}); if (!this.live) throw Error('Offline'); await run() }
        else {
          if (error?.code === 2568) error.roster = 'This server doesn’t show you who is in that room.'
          throw error
        }
      }
      if (arg.show) { this.hidden.delete(arg.channel); this.subscribed.add(arg.channel) }
      else { this.subscribed.delete(arg.channel); this.hidden.add(arg.channel) }
      if (this.live) this.snapshot()
      return
    }
    // Your own Channel Commander flag (clientupdate client_is_channel_commander).
    // beta15: needs b_client_use_channel_commander (guests don't have it, 2568);
    // nobody can set it for someone else; if the right is taken away while it
    // is on, it stays on until you reconnect (and can't be cleared, 2568).
    if (kind === 'commander' && typeof arg?.on === 'boolean') {
      const signal = this.abort.signal
      try { await updateClient(c, {isChannelCommander:arg.on}, {signal}) } catch (error) {
        const wait = floodWaitMs(error)
        if (wait === undefined || wait > 6000) {
          if (error?.code === 2568) error.commander = arg.on ? 'This server doesn’t let you be Channel Commander.' : 'You can’t turn Commander off here any more. It clears when you reconnect.'
          throw error
        }
        await delay(wait + FLOOD_MARGIN, undefined, {signal})
        if (!this.live) throw Error('Offline')
        await updateClient(c, {isChannelCommander:arg.on}, {signal})
      }
      return
    }
    // On demand only: the renderer asks while its Connection Info popover is open.
    if (kind === 'connectionInfo') {
      // Beta15 answers getconnectioninfo about yourself with loss and idle time
      // only; clientinfo carries the server's totals and connected time.
      const options = {signal:this.abort.signal, timeoutMs:4000}
      const info = await getClientConnectionInfo(c, c.clientID, options)
      const props = await getClientProperties(c, c.clientID, options)
      if (!this.live) return
      const ch = c.view.channel(c.channelID), rtt = c.roundTrip
      const n = key => Number(props[`connection_${key}`]) || 0
      // Server-side counters: what the server received from you is your upload.
      const traffic = way => ({bytes:n(`bytes_${way}_total`), packets:n(`packets_${way}_total`), rate:n(`bandwidth_${way}_last_second_total`)})
      this.emit('connectionInfo', {
        // A client cannot read its own connection_ping: RTT is the client's keepalive estimate.
        rtt:rtt ? {mean:rtt.meanMs, deviation:rtt.deviationMs} : null,
        connectedMs:n('connected_time'), loss:info.clientToServerLoss,
        sent:traffic('received'), received:traffic('sent'),
        channel:String(c.channelID), codec:ch?.codec, quality:ch?.codecQuality,
        version:c.serverCapabilities.version,
        // Packets this client really handed over, counted here (not the server's figures).
        tx:{...this.tx}, micCheck:this.txHold,
      })
      return
    }
    throw Error('Invalid request')
  }
  // Sends isRecording only on a 0↔1 change of the owner set. A repeat of the
  // value already sent waits for that answer instead; a failed or refused
  // send leaves the server state unknown, so the next request sends again.
  recordingFlag(want) {
    if (this.recordSent === want) return this.recordFlight
    const turn = this.recordTurn = (this.recordTurn ?? 0) + 1
    this.recordSent = want
    this.flagged = this.flagged || want
    const flight = this.recordFlight = (async () => {
      try { await updateClient(this.client, {isRecording:want}) } catch (error) {
        if (turn === this.recordTurn) this.recordSent = undefined
        throw error
      }
      if (turn !== this.recordTurn) return
      this.recording = want
      this.flagged = this.flagConfirmed = want
    })()
    return flight
  }
  // The client ID of a DM room still bound to this session's roster entry.
  bound({room, ref}) {
    if (typeof room !== 'string' || !/^dm:\d+$/.test(room)) return
    const id = Number(room.slice(3)), current=this.client.view.client(id), recipient=this.recipients.get(id)
    if (current && recipient && recipient.ref===ref && recipient.uid===current.uid && recipient.name===current.nickname) return id
    // Out of view: the same roster entry, still to be confirmed (confirmHidden).
    if (!current && recipient?.hidden && recipient.ref===ref) return id
  }
  // A hidden DM peer is still the same person: the server's UID for that
  // client id must equal the one bound to the thread. Otherwise the peer is
  // dropped and the send refused as "left the server" (code 512).
  async confirmHidden(id) {
    const recipient=this.recipients.get(id)
    if (this.client.view.client(id)) return
    let uid
    try { uid=await getClientUIDByID(this.client,id,{signal:this.abort.signal,timeoutMs:6000}) }
    catch (error) { if (floodWaitMs(error)!==undefined) throw error; uid=undefined }
    if (!recipient || !uid || String(uid)!==recipient.uid) {
      this.recipients.delete(id)
      if (this.live) this.snapshot()
      throw Object.assign(Error('Gone'),{code:ErrorCode.ClientInvalidID})
    }
  }
  send(bytes) {
    if (bytes instanceof Uint8Array && bytes.length > MAX_VOICE_FRAME_SIZE) { this.droppedVoiceFrames++; return }
    if (this.txHold) { if (bytes?.length) this.tx.held++; return }
    if (!this.live || this.muted || this.deaf || !(bytes instanceof Uint8Array)) return
    // Browse: an end-of-speech frame may still close speech that was in
    // progress when voice was left; nothing else goes out.
    if (this.browsing && bytes.length) return
    if (this.whispering || performance.now() < this.whisperQuiet) return
    const c=this.client, codec=c.view.channel(c.channelID)?.codec
    if (codec===4 || codec===5) { this.tx.voice++; c.sendVoice(bytes, codec) }
  }
  // Whisper targets as the renderer names them: clients by id plus this
  // session's roster ref (never a bare numeric id, which the server reuses),
  // channels by id. Only targets that are still live and still the same
  // client survive; anything else is dropped, never redirected.
  whisperTargets(list) {
    const c=this.client, v=c.view, clients=[], channels=[]
    if (!list || typeof list !== 'object') return {clients, channels}
    // Group radio: one group target instead of people and rooms. A server or
    // channel group must still exist on this server; the server decides who
    // is in it at each frame (it never tells us who was reached).
    const g=list.group
    if (g && typeof g === 'object') {
      const type=GROUP_TYPES[g.type], scope=GROUP_SCOPES[g.scope]
      if (type === undefined || scope === undefined) return {clients, channels}
      if (g.type === 'server' || g.type === 'channel') {
        const id=typeof g.id === 'string' && /^\d{1,20}$/.test(g.id) ? BigInt(g.id) : undefined
        const groups=g.type === 'server' ? v.serverGroups : v.channelGroups
        if (id === undefined || !groups?.get?.(id)) return {clients, channels}
        return {clients, channels, group:{type, scope, group:id}}
      }
      return {clients, channels, group:{type, scope}}
    }
    for (const t of Array.isArray(list.clients) ? list.clients.slice(0,32) : []) {
      const id=t?.id, recipient=Number.isInteger(id) && this.recipients.get(id), current=recipient && v.client(id)
      if (id!==c.clientID && current && typeof t.ref==='string' && recipient.ref===t.ref && recipient.uid===current.uid && recipient.name===current.nickname && !clients.includes(id)) clients.push(id)
    }
    for (const id of Array.isArray(list.channels) ? list.channels.slice(0,255) : []) {
      if (typeof id==='string' && /^\d{1,20}$/.test(id) && v.channel(BigInt(id)) && !channels.some(x=>x===BigInt(id))) channels.push(BigInt(id))
    }
    return {clients, channels}
  }
  // op: 'start' | 'stop'. Start answers the targets that are valid now.
  whisper(op, list) {
    if (!this.live) throw Error('Offline')
    const t=this.whisperTargets(list), any=!!t.group || t.clients.length || t.channels.length
    if (op==='start') {
      if (this.browsing) throw Error('Not in voice')
      if (this.txHold) throw Error('Mic check')
      // End any channel speech in progress before the whisper begins. The
      // channel stays closed until 'stop' even when nobody can be whispered
      // to: those words were not meant for the room.
      if (!this.whispering) this.send(new Uint8Array())
      this.whispering=true
      this.whisperTo=list
      if (!any) throw Error('No whisper targets')
      if (t.group) return {group:list.group}
      return {clients:t.clients, channels:t.channels.map(String)}
    }
    if (op==='stop') {
      if (this.whispering && any && !this.muted && !this.deaf) this.whisperFrame(new Uint8Array(), t)
      this.whispering=false
      this.whisperQuiet=performance.now()+WHISPER_GUARD
      return null
    }
    throw Error('Invalid request')
  }
  sendWhisper(bytes, list) {
    if (bytes instanceof Uint8Array && bytes.length > MAX_VOICE_FRAME_SIZE) { this.droppedVoiceFrames++; return }
    if (this.txHold) { if (bytes?.length) this.tx.held++; return }
    if (!this.live || this.browsing || !this.whispering || this.muted || this.deaf || !(bytes instanceof Uint8Array)) return
    const t=this.whisperTargets(list)
    this.whisperTo=list
    if (t.group || t.clients.length || t.channels.length) this.whisperFrame(bytes, t)
  }
  whisperFrame(bytes, targets) {
    if (this.txHold) return
    const c=this.client, codec=c.view.channel(c.channelID)?.codec
    // Frames are always Opus; a non-Opus home channel still whispers Opus voice.
    this.tx.whisper++
    if (targets.group) c.sendGroupWhisper(bytes, targets.group, codec===5 ? 5 : 4)
    else c.sendWhisper(bytes, targets, codec===5 ? 5 : 4)
  }
  async close() {
    // Every owner stops with the session; the secrets go with it.
    this.recordingOwners.clear()
    this.#serverPassword = ''
    this.#channelPasswords.clear()
    // Leaving while recording: clear the flag before the connection goes.
    if (this.live && this.flagged) {
      this.recording = this.flagged = this.flagConfirmed = false
      this.recordTurn = (this.recordTurn ?? 0) + 1
      this.recordSent = false
      await updateClient(this.client, {isRecording:false}, {signal:AbortSignal.timeout(1500)}).catch(() => {})
    }
    this.recording = false
    this.live = false
    this.streams?.dispose()
    this.abort.abort()
    clearInterval(this.refresh)
    await this.client.disconnect().catch(() => {})
  }
}
