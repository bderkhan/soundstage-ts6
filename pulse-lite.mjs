// A small PulseAudio native-protocol client over a Unix socket, enough for
// per-app stream audio on PipeWire (pipewire-pulse speaks this protocol):
// list the playback streams and their clients, hear when they come and go,
// and record exactly ONE playback stream (direct_on_input), as PCM or as a
// level. No dependencies. It changes nothing it finds: no volume, default,
// route or module command exists here. Used only in the "Soundstage Stream
// Audio" utility process (stream-audio-worker.mjs).
// A record stream is created so that it can never land on another source:
// it carries node.dont-fallback / node.dont-reconnect, so losing its app
// ends it (it never moves to the default source, the microphone), and it
// leaves no volume or route memory behind (state.restore-*).
// Wire format: 20-byte big-endian descriptor (length, channel, offset, flags)
// then a tagged structure (control, channel 0xffffffff) or raw samples.
import {connect} from 'node:net'
import {join} from 'node:path'

const VERSION = 35 // libpulse 15+; the server answers with the lower of both
const NONE = 0xffffffff
const COMMAND = {error: 0, reply: 2, createRecord: 5, deleteRecord: 6, auth: 8, setClientName: 9, serverInfo: 20,
  clients: 28, sinkInputs: 30, subscribe: 35, recordKilled: 65, subscribeEvent: 66}
const FLOAT32LE = 5
const MAX_FRAME = 1 << 22
export const RATE = 48000

// ---------- tagged structures ----------
const u32 = value => { const b = Buffer.alloc(5); b[0] = 0x4c; b.writeUInt32BE(value >>> 0, 1); return b }
const text = value => value === null ? Buffer.from('N') : Buffer.concat([Buffer.from('t'), Buffer.from(value, 'utf8'), Buffer.alloc(1)])
const flag = value => Buffer.from(value ? '1' : '0')
const blob = value => { const b = Buffer.alloc(5); b[0] = 0x78; b.writeUInt32BE(value.length, 1); return Buffer.concat([b, value]) }
const proplist = props => Buffer.concat([Buffer.from('P'), ...Object.entries(props).flatMap(([key, value]) => {
  const data = Buffer.concat([Buffer.from(String(value), 'utf8'), Buffer.alloc(1)])
  return [text(key), u32(data.length), blob(data)]
}), Buffer.from('N')])
const spec = (channels, rate) => { const b = Buffer.alloc(7); b[0] = 0x61; b[1] = FLOAT32LE; b[2] = channels; b.writeUInt32BE(rate, 3); return b }
const channelMap = channels => Buffer.from(channels === 1 ? [0x6d, 1, 0] : [0x6d, 2, 1, 2])
const volumes = channels => { const b = Buffer.alloc(2 + 4 * channels); b[0] = 0x76; b[1] = channels; for (let i = 0; i < channels; i++) b.writeUInt32BE(0x10000, 2 + 4 * i); return b }

// Every tagged value of a packet, in order. Throws on anything malformed.
export function parse(data) {
  const out = []
  let at = 0
  const need = n => { if (at + n > data.length) throw Error('Truncated packet'); const from = at; at += n; return from }
  const word = () => data.readUInt32BE(need(4))
  const string = () => { const end = data.indexOf(0, at); if (end < 0) throw Error('Truncated string'); const value = data.toString('utf8', at, end); at = end + 1; return value }
  function value() {
    const tag = String.fromCharCode(data[need(1)])
    if (tag === 'L' || tag === 'V') return word()
    if (tag === 't') return string()
    if (tag === 'N') return null
    if (tag === '1' || tag === '0') return tag === '1'
    if (tag === 'B') return data[need(1)]
    if (tag === 'R' || tag === 'r' || tag === 'U' || tag === 'T') { need(8); return 0 } // latencies: not used
    if (tag === 'a') { const from = need(6); return {format: data[from], channels: data[from + 1], rate: data.readUInt32BE(from + 2)} }
    if (tag === 'm') { need(data[need(1)]); return 'map' }
    if (tag === 'v') { need(4 * data[need(1)]); return 'volumes' }
    if (tag === 'x') { const size = word(); const from = need(size); return data.subarray(from, from + size) }
    if (tag === 'P') {
      const props = {}
      for (let key; (key = value()) !== null;) {
        if (typeof key !== 'string') throw Error('Bad proplist')
        value()
        const bytes = value()
        if (!Buffer.isBuffer(bytes)) throw Error('Bad proplist')
        props[key] = bytes.toString('utf8').replace(/\0+$/, '')
      }
      return props
    }
    if (tag === 'f') { need(1); need(1); return {format: value()} } // 'B' encoding, then a proplist
    throw Error('Unknown tag')
  }
  while (at < data.length) out.push(value())
  return out
}

// unix: socket of the user's own session. A TCP or remote server is never used.
export function socketPath(env = process.env) {
  const server = (env.PULSE_SERVER ?? '').trim().split(/\s+/).find(entry => /^(\{[^}]*\})?(unix:)?\//.test(entry))
  if (server) return server.replace(/^\{[^}]*\}/, '').replace(/^unix:/, '')
  if (env.PULSE_SERVER) return null
  return env.XDG_RUNTIME_DIR ? join(env.PULSE_RUNTIME_PATH || join(env.XDG_RUNTIME_DIR, 'pulse'), 'native') : null
}

export class Pulse {
  #socket; #buffer = []; #buffered = 0; #seq = 0; #pending = new Map(); #records = new Map(); #early = new Map()
  closed = false
  onInputs = () => {} // a playback stream came, went or changed
  onClose = () => {}

  static async open({path = socketPath(), name = 'Soundstage', timeout = 3000, events = true} = {}) {
    if (!path) throw Error('No PulseAudio socket')
    const self = new Pulse()
    const socket = self.#socket = connect(path)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(Error('Timed out')) }, timeout)
      socket.once('connect', () => { clearTimeout(timer); resolve() })
      socket.once('error', error => { clearTimeout(timer); reject(error) })
    })
    socket.on('error', () => {})
    socket.once('close', () => self.close())
    socket.on('data', data => { try { self.#receive(data) } catch { self.close() } })
    try {
      const [version] = await self.#call(COMMAND.auth, u32(VERSION), blob(Buffer.alloc(256)))
      // Below 22 the record stream request has another shape; every
      // pipewire-pulse speaks 35.
      if (!((version & 0xffff) >= 30)) throw Error('Server too old')
      await self.#call(COMMAND.setClientName, proplist({'application.name': name}))
      const info = await self.#call(COMMAND.serverInfo)
      if (!/pipewire/i.test(String(info[0]))) throw Error('Not PipeWire')
      if (events) await self.#call(COMMAND.subscribe, u32(0x4))
    } catch (error) { self.close(); throw error }
    return self
  }

  #send(channel, data) {
    const head = Buffer.alloc(20)
    head.writeUInt32BE(data.length, 0)
    head.writeUInt32BE(channel, 4)
    this.#socket.write(Buffer.concat([head, data]))
  }
  #call(command, ...parts) {
    if (this.closed) return Promise.reject(Error('Closed'))
    const seq = this.#seq = (this.#seq + 1) >>> 0
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(seq); reject(Error('Timed out')) }, 3000)
      this.#pending.set(seq, {resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) }})
      this.#send(NONE, Buffer.concat([u32(command), u32(seq), ...parts]))
    })
  }
  #receive(data) {
    this.#buffer.push(data)
    this.#buffered += data.length
    if (this.#buffered < 20) return
    let all = this.#buffer.length === 1 ? this.#buffer[0] : Buffer.concat(this.#buffer)
    while (all.length >= 20) {
      const size = all.readUInt32BE(0)
      if (size > MAX_FRAME) throw Error('Oversized packet')
      if (all.length < 20 + size) break
      const channel = all.readUInt32BE(4), body = all.subarray(20, 20 + size)
      all = all.subarray(20 + size)
      if (channel === NONE) this.#control(body)
      else if (this.#records.has(channel)) this.#records.get(channel).onData(body)
      // Samples may arrive in the same read as the reply that names their channel.
      else if (this.#early.size < 8) this.#early.set(channel, body)
    }
    this.#buffer = all.length ? [all] : []
    this.#buffered = all.length
  }
  #control(body) {
    const [command, seq, ...values] = parse(body)
    if (command === COMMAND.reply || command === COMMAND.error) {
      const call = this.#pending.get(seq)
      this.#pending.delete(seq)
      if (command === COMMAND.reply) call?.resolve(values)
      else call?.reject(Error(`Refused (${values[0]})`))
    } else if (command === COMMAND.subscribeEvent) this.onInputs()
    else if (command === COMMAND.recordKilled) {
      const record = this.#records.get(values[0])
      this.#records.delete(values[0])
      record?.onEnd()
    }
  }

  // Playback streams: {index, client, corked, props}; props of the stream.
  async inputs() {
    const values = await this.#call(COMMAND.sinkInputs)
    const out = []
    for (let i = 0; i + 18 <= values.length; i += 18) out.push({index: values[i], client: values[i + 3], props: values[i + 13], corked: values[i + 14] === true})
    return out
  }
  // Connected clients: index -> props.
  async clients() {
    const values = await this.#call(COMMAND.clients)
    const out = new Map()
    for (let i = 0; i + 5 <= values.length; i += 5) out.set(values[i], values[i + 4])
    return out
  }
  // Records one playback stream: 48 kHz stereo float (onData gets raw
  // little-endian bytes), or with peaks a mono level value 25 times a second.
  // onEnd: the server ended it. Resolves to {stop()}. Give each record
  // stream a connection of its own: on a shared one pipewire-pulse (1.6)
  // sends the third and later streams in bursts 50 to 100 ms apart.
  async record(input, {peaks = false, onData, onEnd = () => {}}) {
    const channels = peaks ? 1 : 2, rate = peaks ? 25 : RATE
    const fragment = peaks ? 4 : 960 * 8 // 20 ms
    const reply = await this.#call(COMMAND.createRecord,
      spec(channels, rate), channelMap(channels), u32(NONE), text(null), u32(NONE), flag(false), u32(fragment),
      flag(false), flag(false), flag(false), flag(false), flag(false), flag(true /* dont_move */), flag(false),
      flag(peaks), flag(true /* adjust_latency */),
      proplist({'media.name': peaks ? 'Soundstage level' : 'Soundstage stream sound', 'node.dont-fallback': 'true', 'node.dont-reconnect': 'true',
        'node.dont-move': 'true', 'state.restore-props': 'false', 'state.restore-target': 'false'}),
      u32(input), flag(false), flag(true /* dont_inhibit_auto_suspend */), flag(false),
      Buffer.from([0x42, 0]), volumes(channels), flag(false), flag(false), flag(false), flag(false), flag(false))
    const channel = reply[0]
    this.#records.set(channel, {onData, onEnd})
    const early = this.#early.get(channel)
    this.#early.delete(channel)
    if (early) onData(early)
    return {stop: () => {
      if (!this.#records.delete(channel)) return
      this.#call(COMMAND.deleteRecord, u32(channel)).catch(() => {})
    }}
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.#socket.destroy()
    for (const call of this.#pending.values()) call.reject(Error('Closed'))
    this.#pending.clear()
    this.#records.clear()
    this.onClose()
  }
}
