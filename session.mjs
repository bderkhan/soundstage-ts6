import { Client, subscribeAllChannels, MAX_VOICE_FRAME_SIZE } from '@honeybbq/teamspeak/client'
import { floodWaitMs, getClientConnectionInfo, getClientProperties, moveClient, sendChannelMessage, sendChatComposing, sendPrivateMessage, sendServerMessage, updateClient } from '@honeybbq/teamspeak'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createStreamAdapter } from './streams.mjs'
import { watchModeration } from './moderation.mjs'

const CONNECT_BUDGET = 18000
const FLOOD_MARGIN = 250
// Channel voice is dropped while whispering and briefly after release, so
// frames already queued in the channel encoder never carry whispered speech.
const WHISPER_GUARD = 200

export class Session {
  constructor(identity, {address, nickname, password}, emit) {
    // Let the SDK validate hostnames, IP literals and optional ports, including [IPv6]:port.
    if (typeof address !== 'string' || !address.trim() || address.length > 256 || typeof nickname !== 'string' || !nickname.trim() || nickname.length > 30 || typeof password !== 'string') throw Error('Invalid settings')
    this.client = new Client(identity, address, nickname.trim(), { serverPassword: password, nicknameLookup: false })
    this.emit = emit
    this.muted = true
    this.deaf = false
    this.abort = new AbortController()
    this.recipients = new Map()
    // Client IDs this session asked the server to stop sending voice from
    // (moderation.mjs localMute). The server forgets it when either leaves.
    this.localMuted = new Set()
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
    c.on('disconnected', () => {
      if (this.live) this.emit('ended')
      this.live = false
      clearInterval(this.refresh)
    })
    c.on('clientLeave', ({clientID}) => { this.recipients.delete(clientID); this.composed?.delete(clientID); this.localMuted.delete(clientID) })
    c.on('viewChanged', () => { if (this.live) this.snapshot() })
    c.on('voiceData', ({clientID, codec, data, seq, whisper}) => {
      if (this.live && !this.deaf && (codec === 4 || codec === 5)) this.emit('voice', {clientID, data, seq, whisper: !!whisper})
    })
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
    watchModeration(this)
    await c.connect({signal})
    await c.view.whenReady({signal})
    // Always join muted: nothing is sent before the renderer has a working
    // microphone. It then unmutes (voice activity) unless the user chose
    // "Join servers muted" (ui/app.js joinLive).
    await paced(() => updateClient(c, {isInputMuted:true, isOutputMuted:false, hasOutputHardware:true}, {signal}))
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
        channels.push({id:String(ch.id), name:ch.name, locked:ch.hasPassword, depth, topic:ch.topic, codec:ch.codec})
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
    for (const id of this.recipients.keys()) { const p = v.client(id); if (!p || !voice(p)) this.recipients.delete(id) }
    const people = Array.from(v.clients.values()).filter(voice).map(p => {
      let recipient=this.recipients.get(p.id)
      if (!recipient || recipient.uid!==p.uid || recipient.name!==p.nickname) {
        recipient={uid:p.uid, name:p.nickname, ref:randomUUID()}
        this.recipients.set(p.id,recipient)
      }
      // uid: the member's public TeamSpeak identity (never a key); the
      // renderer keys per-user volume to it, not to the reusable numeric id.
      return {id:p.id, ref:recipient.ref, uid:typeof p.uid==='string' ? p.uid.slice(0,64) : '', name:p.nickname, channel:String(p.channelID), muted:p.isInputMuted, deaf:p.isOutputMuted,
        isAway:!!p.isAway, awayMessage:p.isAway ? String(p.awayMessage ?? '').slice(0,160) : '', isPrioritySpeaker:!!p.isPrioritySpeaker,
        isChannelCommander:!!p.isChannelCommander, isTalker:!!p.isTalker, isRecording:!!p.isRecording,
        // client_flag_avatar: the announced avatar hash ('' for none). The image
        // itself is fetched only on request (avatars.mjs).
        avatar:typeof p.avatar === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p.avatar) ? p.avatar : '',
        localMuted:this.localMuted.has(p.id)}
    })
    this.emit('state', {server:v.server.name, version:c.serverCapabilities.version, self:c.clientID, channel:String(c.channelID), channels, people, ping:c.roundTrip?.meanMs})
  }
  async action(kind, arg) {
    const c = this.client
    if (!this.live) throw Error('Offline')
    if (kind === 'join' && /^\d+$/.test(arg.id) && c.view.channel(BigInt(arg.id))) {
      await moveClient(c,c.clientID,BigInt(arg.id),{password:arg.password || undefined})
      return
    }
    if (kind === 'chat' && typeof arg.text === 'string' && arg.text.trim() && Buffer.byteLength(arg.text)<=1024) {
      if (arg.room === String(c.channelID)) return sendChannelMessage(c,arg.text)
      if (arg.room === 'server') return sendServerMessage(c,arg.text)
      const id = this.bound(arg)
      if (id !== undefined) { this.composed?.delete(id); return sendPrivateMessage(c,id,arg.text) }
    }
    // Typing notice to a live DM recipient; at most one per 3 s each.
    if (kind === 'composing') {
      const id = this.bound(arg), now = Date.now()
      if (id === undefined) throw Error('Invalid request')
      if (now - (this.composed?.get(id) ?? -Infinity) < 3000) return
      ;(this.composed ??= new Map()).set(id, now)
      return sendChatComposing(c,id)
    }
    if (kind === 'audio') {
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
    if (kind === 'away' && typeof arg?.away === 'boolean') {
      const message = arg.away && typeof arg.message === 'string' ? arg.message.trim().slice(0, 80) : ''
      await updateClient(c, {isAway:arg.away, awayMessage:message})
      return
    }
    // Local recording: the native TeamSpeak flag, so every client (official
    // TeamSpeak included) shows this client as recording. Audio is written
    // (recording.mjs) only after the server accepted it; a stop blocks
    // writes before the clear is even sent.
    if (kind === 'recording' && typeof arg?.active === 'boolean') {
      const turn = this.recordTurn = (this.recordTurn ?? 0) + 1
      if (!arg.active) this.recording = false
      this.flagged = this.flagged || arg.active
      await updateClient(c, {isRecording:arg.active})
      if (turn !== this.recordTurn) return
      this.recording = arg.active
      this.flagged = arg.active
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
      })
      return
    }
    throw Error('Invalid request')
  }
  // The client ID of a DM room still bound to this session's roster entry.
  bound({room, ref}) {
    if (typeof room !== 'string' || !/^dm:\d+$/.test(room)) return
    const id = Number(room.slice(3)), current=this.client.view.client(id), recipient=this.recipients.get(id)
    if (current && recipient && recipient.ref===ref && recipient.uid===current.uid && recipient.name===current.nickname) return id
  }
  send(bytes) {
    if (!this.live || this.muted || this.deaf || !(bytes instanceof Uint8Array) || bytes.length > MAX_VOICE_FRAME_SIZE) return
    if (this.whispering || performance.now() < this.whisperQuiet) return
    const c=this.client, codec=c.view.channel(c.channelID)?.codec
    if (codec===4 || codec===5) c.sendVoice(bytes, codec)
  }
  // Whisper targets as the renderer names them: clients by id plus this
  // session's roster ref (never a bare numeric id, which the server reuses),
  // channels by id. Only targets that are still live and still the same
  // client survive; anything else is dropped, never redirected.
  whisperTargets(list) {
    const c=this.client, v=c.view, clients=[], channels=[]
    if (!list || typeof list !== 'object') return {clients, channels}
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
    const t=this.whisperTargets(list), any=t.clients.length || t.channels.length
    if (op==='start') {
      if (!any) throw Error('No whisper targets')
      // End any channel speech in progress before the whisper begins.
      if (!this.whispering) this.send(new Uint8Array())
      this.whispering=true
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
    if (!this.live || !this.whispering || this.muted || this.deaf || !(bytes instanceof Uint8Array) || bytes.length > MAX_VOICE_FRAME_SIZE) return
    const t=this.whisperTargets(list)
    if (t.clients.length || t.channels.length) this.whisperFrame(bytes, t)
  }
  whisperFrame(bytes, targets) {
    const c=this.client, codec=c.view.channel(c.channelID)?.codec
    // Frames are always Opus; a non-Opus home channel still whispers Opus voice.
    c.sendWhisper(bytes, targets, codec===5 ? 5 : 4)
  }
  async close() {
    // Leaving while recording: clear the flag before the connection goes.
    if (this.live && this.flagged) {
      this.recording = this.flagged = false
      this.recordTurn = (this.recordTurn ?? 0) + 1
      await updateClient(this.client, {isRecording:false}, {signal:AbortSignal.timeout(1500)}).catch(() => {})
    }
    this.live = false
    this.streams?.dispose()
    this.abort.abort()
    clearInterval(this.refresh)
    await this.client.disconnect().catch(() => {})
  }
}
