// A small D-Bus client over a Unix socket, enough for the desktop portals:
// SASL EXTERNAL, Hello, method calls with replies, signals with match rules,
// and the little-endian wire format for every basic type, arrays, structs,
// dicts and variants (no Unix fds). No dependencies. Used in the main process
// only while a feature that needs the session bus is on (portal-shortcuts.mjs).
// Spec: https://dbus.freedesktop.org/doc/dbus-specification.html
import {connect} from 'node:net'
import {EventEmitter} from 'node:events'

export const CALL = 1, RETURN = 2, ERROR = 3, SIGNAL = 4
const FIELD = {path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8}
const FIELD_TYPE = {1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g', 9: 'u'}
const MAX_MESSAGE = 1 << 24
const ALIGN = {y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, v: 1, a: 4, '(': 8, '{': 8, h: 4}

// A variant value with its signature, for marshalling. Unmarshalled
// variants are returned as their plain inner value.
export class Variant { constructor(signature, value) { this.signature = signature; this.value = value } }
export const variant = (signature, value) => new Variant(signature, value)

// Signature string -> list of type trees {t, child?, fields?}.
export function parseSignature(sig) {
  let i = 0
  function one() {
    const c = sig[i++]
    if (c === 'a') {
      if (sig[i] === '{') {
        i++
        const key = one(), value = one()
        if (sig[i++] !== '}' || !'ybnqiuxtdsogh'.includes(key.t)) throw Error('Bad dict signature')
        return {t: 'a', child: {t: '{', fields: [key, value]}}
      }
      return {t: 'a', child: one()}
    }
    if (c === '(') {
      const fields = []
      while (sig[i] !== ')') { if (i >= sig.length) throw Error('Bad struct signature'); fields.push(one()) }
      i++
      if (!fields.length) throw Error('Empty struct')
      return {t: '(', fields}
    }
    if (c && 'ybnqiuxtdsogvh'.includes(c)) return {t: c}
    throw Error('Bad signature')
  }
  if (typeof sig !== 'string' || sig.length > 255) throw Error('Bad signature')
  const out = []
  while (i < sig.length) out.push(one())
  return out
}
const sigOf = type => type.t === 'a' ? 'a' + (type.child.t === '{' ? '{' + type.child.fields.map(sigOf).join('') + '}' : sigOf(type.child))
  : type.t === '(' ? '(' + type.fields.map(sigOf).join('') + ')' : type.t

class Writer {
  constructor() { this.buf = Buffer.alloc(256); this.pos = 0 }
  room(n) { if (this.pos + n > this.buf.length) { const b = Buffer.alloc(Math.max(this.buf.length * 2, this.pos + n)); this.buf.copy(b, 0, 0, this.pos); this.buf = b } }
  align(n) { const pad = (n - this.pos % n) % n; this.room(pad); this.buf.fill(0, this.pos, this.pos + pad); this.pos += pad }
  u8(v) { this.room(1); this.buf.writeUInt8(v, this.pos); this.pos += 1 }
  u32(v) { this.align(4); this.room(4); this.buf.writeUInt32LE(v, this.pos); this.pos += 4 }
  value(type, v) {
    const t = type.t
    this.align(ALIGN[t])
    switch (t) {
      case 'y': return this.u8(v & 255)
      case 'b': return this.u32(v ? 1 : 0)
      case 'n': this.room(2); this.buf.writeInt16LE(v, this.pos); this.pos += 2; return
      case 'q': this.room(2); this.buf.writeUInt16LE(v, this.pos); this.pos += 2; return
      case 'i': this.room(4); this.buf.writeInt32LE(v, this.pos); this.pos += 4; return
      case 'u': case 'h': return this.u32(v >>> 0)
      case 'x': this.room(8); this.buf.writeBigInt64LE(BigInt(v), this.pos); this.pos += 8; return
      case 't': this.room(8); this.buf.writeBigUInt64LE(BigInt(v), this.pos); this.pos += 8; return
      case 'd': this.room(8); this.buf.writeDoubleLE(v, this.pos); this.pos += 8; return
      case 's': case 'o': {
        const b = Buffer.from(String(v), 'utf8')
        if (b.includes(0)) throw Error('NUL in string')
        this.u32(b.length); this.room(b.length + 1); b.copy(this.buf, this.pos); this.pos += b.length; this.buf[this.pos++] = 0; return
      }
      case 'g': {
        const b = Buffer.from(String(v), 'ascii')
        if (b.length > 255) throw Error('Signature too long')
        this.u8(b.length); this.room(b.length + 1); b.copy(this.buf, this.pos); this.pos += b.length; this.buf[this.pos++] = 0; return
      }
      case 'v': {
        const inner = v instanceof Variant ? v : infer(v), types = parseSignature(inner.signature)
        if (types.length !== 1) throw Error('Variant needs one type')
        this.value({t: 'g'}, inner.signature)
        return this.value(types[0], inner.value)
      }
      case '(': {
        if (!Array.isArray(v) || v.length !== type.fields.length) throw Error('Struct arity')
        type.fields.forEach((f, k) => this.value(f, v[k])); return
      }
      case 'a': {
        this.u32(0)
        const at = this.pos - 4
        this.align(ALIGN[type.child.t])
        const start = this.pos
        const items = type.child.t === '{' ? entries(v) : v
        if (!Array.isArray(items)) throw Error('Array expected')
        for (const item of items) this.value(type.child, item)
        this.buf.writeUInt32LE(this.pos - start, at)
        return
      }
      case '{': this.value(type.fields[0], v[0]); this.value(type.fields[1], v[1]); return
    }
    throw Error('Unsupported type ' + t)
  }
  done() { return this.buf.subarray(0, this.pos) }
}
const entries = v => v instanceof Map ? [...v] : Array.isArray(v) ? v : Object.entries(v ?? {})
function infer(v) {
  if (typeof v === 'string') return variant('s', v)
  if (typeof v === 'boolean') return variant('b', v)
  if (typeof v === 'bigint') return variant('t', v)
  if (Number.isInteger(v) && v >= 0 && v <= 0xffffffff) return variant('u', v)
  if (typeof v === 'number') return variant('d', v)
  throw Error('Cannot infer variant type')
}

class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos }
  align(n) { this.pos += (n - this.pos % n) % n; if (this.pos > this.buf.length) throw Error('Truncated') }
  need(n) { if (this.pos + n > this.buf.length) throw Error('Truncated') }
  u32() { this.align(4); this.need(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v }
  value(type, depth = 0) {
    if (depth > 32) throw Error('Too deep')
    const t = type.t
    this.align(ALIGN[t])
    switch (t) {
      case 'y': this.need(1); return this.buf[this.pos++]
      case 'b': { const v = this.u32(); if (v > 1) throw Error('Bad boolean'); return v === 1 }
      case 'n': { this.need(2); const v = this.buf.readInt16LE(this.pos); this.pos += 2; return v }
      case 'q': { this.need(2); const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v }
      case 'i': { this.need(4); const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v }
      case 'u': case 'h': return this.u32()
      case 'x': { this.need(8); const v = this.buf.readBigInt64LE(this.pos); this.pos += 8; return v }
      case 't': { this.need(8); const v = this.buf.readBigUInt64LE(this.pos); this.pos += 8; return v }
      case 'd': { this.need(8); const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v }
      case 's': case 'o': {
        const n = this.u32(); this.need(n + 1)
        if (this.buf[this.pos + n] !== 0) throw Error('Unterminated string')
        const v = this.buf.toString('utf8', this.pos, this.pos + n); this.pos += n + 1; return v
      }
      case 'g': {
        this.need(1); const n = this.buf[this.pos++]; this.need(n + 1)
        const v = this.buf.toString('ascii', this.pos, this.pos + n); this.pos += n + 1; return v
      }
      case 'v': {
        const types = parseSignature(this.value({t: 'g'}))
        if (types.length !== 1) throw Error('Bad variant')
        return this.value(types[0], depth + 1)
      }
      case '(': return type.fields.map(f => this.value(f, depth + 1))
      case 'a': {
        const n = this.u32()
        if (n > MAX_MESSAGE) throw Error('Array too long')
        this.align(ALIGN[type.child.t])
        const end = this.pos + n
        this.need(n)
        const out = []
        while (this.pos < end) out.push(this.value(type.child, depth + 1))
        if (this.pos !== end) throw Error('Array length mismatch')
        // Dicts with string keys become plain objects (null prototype).
        if (type.child.t === '{' && 'sog'.includes(type.child.fields[0].t)) return Object.assign(Object.create(null), Object.fromEntries(out))
        return type.child.t === '{' ? new Map(out) : out
      }
      case '{': return [this.value(type.fields[0], depth + 1), this.value(type.fields[1], depth + 1)]
    }
    throw Error('Unsupported type ' + t)
  }
}

// One message -> bytes. msg: {type, flags, serial, path, interface, member,
// errorName, replySerial, destination, sender, signature, body:[...]}
export function encodeMessage(msg) {
  const body = new Writer(), types = parseSignature(msg.signature ?? '')
  const values = msg.body ?? []
  if (values.length !== types.length) throw Error('Body does not match signature')
  types.forEach((type, k) => body.value(type, values[k]))
  const fields = []
  for (const [name, code] of Object.entries(FIELD)) {
    const v = msg[name]
    if (v === undefined || v === null || (name === 'signature' && v === '')) continue
    fields.push([code, variant(FIELD_TYPE[code], v)])
  }
  const head = new Writer()
  head.u8(0x6c); head.u8(msg.type); head.u8(msg.flags ?? 0); head.u8(1)
  head.u32(body.pos); head.u32(msg.serial)
  head.value({t: 'a', child: {t: '(', fields: [{t: 'y'}, {t: 'v'}]}}, fields)
  head.align(8)
  return Buffer.concat([head.done(), body.done()])
}

// Bytes needed for the message starting at buf[0], or 0 if not yet known.
function frameLength(buf) {
  if (buf.length < 16) return 0
  if (buf[0] !== 0x6c && buf[0] !== 0x42) throw Error('Bad endianness')
  const le = buf[0] === 0x6c
  const bodyLen = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4), fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12)
  const total = 16 + fieldsLen + ((8 - fieldsLen % 8) % 8) + bodyLen
  if (total > MAX_MESSAGE) throw Error('Message too large')
  return total
}
export function decodeMessage(buf) {
  if (buf[0] !== 0x6c) throw Error('Big-endian messages are not supported')
  if (buf[3] !== 1) throw Error('Bad protocol version')
  const r = new Reader(buf, 12)
  const fields = r.value({t: 'a', child: {t: '(', fields: [{t: 'y'}, {t: 'v'}]}})
  r.align(8)
  const msg = {type: buf[1], flags: buf[2], serial: buf.readUInt32LE(8)}
  const names = Object.fromEntries(Object.entries(FIELD).map(([k, v]) => [v, k]))
  for (const [code, value] of fields) if (names[code]) msg[names[code]] = value
  msg.signature ??= ''
  const types = parseSignature(msg.signature)
  const body = new Reader(buf.subarray(r.pos))
  msg.body = types.map(type => body.value(type))
  if (body.pos !== buf.length - r.pos) throw Error('Body length mismatch')
  return msg
}

// unix:path=/run/user/1000/bus  |  unix:abstract=/tmp/dbus-XXXX  (several, ';' separated)
export function parseAddress(address) {
  const out = []
  for (const part of String(address ?? '').split(';')) {
    const m = /^unix:(.*)$/.exec(part.trim())
    if (!m) continue
    const kv = Object.fromEntries(m[1].split(',').map(p => { const i = p.indexOf('='); return [p.slice(0, i), decodeURIComponent(p.slice(i + 1))] }))
    if (kv.path) out.push(kv.path)
    else if (kv.abstract) out.push('\0' + kv.abstract)
  }
  return out
}

export class Bus extends EventEmitter {
  #socket; #buf = Buffer.alloc(0); #serial = 0; #pending = new Map(); #closed = false
  uniqueName = ''
  // Opens and authenticates; resolves once Hello has answered.
  static async connect(address = process.env.DBUS_SESSION_BUS_ADDRESS, {timeout = 5000} = {}) {
    const paths = parseAddress(address)
    if (!paths.length) throw Object.assign(Error('No session bus'), {code: 'NoBus'})
    let last
    for (const path of paths) {
      try { return await Bus.#open(path, timeout) } catch (e) { last = e }
    }
    throw last
  }
  static #open(path, timeout) {
    return new Promise((resolve, reject) => {
      const socket = connect({path})
      const timer = setTimeout(() => { socket.destroy(); reject(Object.assign(Error('Bus timeout'), {code: 'Timeout'})) }, timeout)
      let text = '', stage = 'auth'
      const fail = e => { clearTimeout(timer); socket.destroy(); reject(e) }
      socket.once('error', fail)
      socket.on('connect', () => {
        const uid = Buffer.from(String(process.getuid?.() ?? 0)).toString('hex')
        socket.write(Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${uid}\r\n`)]))
      })
      const onData = chunk => {
        if (stage !== 'auth') return
        text += chunk.toString('latin1')
        const end = text.indexOf('\r\n')
        if (end < 0) { if (text.length > 512) fail(Error('Bad auth reply')); return }
        const line = text.slice(0, end), rest = Buffer.from(text.slice(end + 2), 'latin1')
        if (!/^OK [0-9a-f]{32}$/.test(line)) return fail(Object.assign(Error('Bus refused authentication'), {code: 'Auth'}))
        stage = 'open'
        socket.off('data', onData)
        socket.write('BEGIN\r\n')
        const bus = new Bus(socket)
        socket.off('error', fail)
        if (rest.length) bus.#data(rest)
        bus.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'Hello'}, {timeout})
          .then(([name]) => { clearTimeout(timer); bus.uniqueName = name; resolve(bus) }, e => { clearTimeout(timer); bus.close(); reject(e) })
      }
      socket.on('data', onData)
    })
  }
  constructor(socket) {
    super()
    this.#socket = socket
    socket.on('data', chunk => this.#data(chunk))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
  }
  get closed() { return this.#closed }
  #data(chunk) {
    this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk
    try {
      for (;;) {
        const n = frameLength(this.#buf)
        if (!n || this.#buf.length < n) return
        const frame = this.#buf.subarray(0, n)
        this.#buf = this.#buf.subarray(n)
        this.#dispatch(decodeMessage(frame))
      }
    } catch { this.close() }
  }
  #dispatch(msg) {
    if (msg.type === RETURN || msg.type === ERROR) {
      const p = this.#pending.get(msg.replySerial)
      if (!p) return
      this.#pending.delete(msg.replySerial)
      clearTimeout(p.timer)
      if (msg.type === RETURN) p.resolve(msg.body)
      else p.reject(Object.assign(Error(typeof msg.body[0] === 'string' ? msg.body[0] : msg.errorName), {code: msg.errorName}))
      return
    }
    this.emit('message', msg)
    if (msg.type === SIGNAL) this.emit('signal', msg)
  }
  // Sends a raw message (serial assigned here); returns the serial.
  send(msg) {
    if (this.#closed) throw Object.assign(Error('Bus closed'), {code: 'Closed'})
    const serial = ++this.#serial
    this.#socket.write(encodeMessage({...msg, serial}))
    return serial
  }
  call({destination, path, interface: iface, member, signature = '', body = []}, {timeout = 25000} = {}) {
    return new Promise((resolve, reject) => {
      let serial
      try { serial = this.send({type: CALL, destination, path, interface: iface, member, signature, body}) } catch (e) { return reject(e) }
      const timer = setTimeout(() => { this.#pending.delete(serial); reject(Object.assign(Error('No reply'), {code: 'Timeout'})) }, timeout)
      this.#pending.set(serial, {resolve, reject, timer})
    })
  }
  signal({path, interface: iface, member, signature = '', body = [], destination}) {
    return this.send({type: SIGNAL, path, interface: iface, member, signature, body, destination})
  }
  reply(call, signature = '', body = []) {
    return this.send({type: RETURN, flags: 1, replySerial: call.serial, destination: call.sender, signature, body})
  }
  error(call, name, text = '') {
    return this.send({type: ERROR, flags: 1, replySerial: call.serial, destination: call.sender, errorName: name, signature: 's', body: [text]})
  }
  addMatch(rule) {
    return this.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'AddMatch', signature: 's', body: [rule]})
  }
  close() {
    if (this.#closed) return
    this.#closed = true
    for (const p of this.#pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(Error('Bus closed'), {code: 'Closed'})) }
    this.#pending.clear()
    this.#socket.destroy()
    this.emit('close')
  }
}
// For match rules: a quoted value (D-Bus escapes a single quote as '\'').
export const quote = v => "'" + String(v).replace(/'/g, "'\\''") + "'"
export {sigOf as signatureOf}
