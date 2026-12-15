// TeamSpeak identities from the official clients, main process only.
//
//  - TeamSpeak 3 / TeamSpeak 6 `.ini` export ([Identity] id=, identity="<counter>V<blob>",
//    nickname=), the bare "<counter>V<blob>" value, or a plain libtomcrypt key:
//    readTeamSpeakIdentity(text). The blob is TeamSpeak's obfuscation of a
//    base64 libtomcrypt P-256 key (static XOR key + SHA-1 mask); the file's
//    public key must be the one its private key makes, otherwise it is refused.
//  - Writing one back: teamSpeakIni(identity, {label, nickname}) (the
//    official TeamSpeak 6 client imports .ini files; it cannot export).
//  - The official TeamSpeak 6 client on this PC: scanTeamSpeak(appData) reads
//    <appData>/TeamSpeak/<profile>/settings.db read-only (SQLite immutable
//    mode: no lock, no -shm/-wal created, writes refused) and only when the
//    user asks. Identities live in table ProtobufItems as protobuf records;
//    an identity record carries field 1 = "<counter>V<blob>", 2 = identity
//    name, 3 = nickname (layout read from a reference install).
//
// Private keys stay in the returned @honeybbq/teamspeak Identity objects;
// callers (identity-store.mjs) never send them over IPC or log them. Errors
// carry fixed wording only, never the input.
import {createECDH, createHash} from 'node:crypto'
import {promises as fs} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseIdentity} from '@honeybbq/teamspeak/client'
import {UIDAlgorithm} from '@honeybbq/teamspeak'

// TeamSpeak's static XOR key: the 128 ASCII characters of this hex string.
const TSKEY = Buffer.from('b9dfaa7bee6ac57ac7b65f1094a1c155e747327bc2fe5d51c512023fe54a280201004e90ad1daaae1075d53b7d571c30e063b5a62a4a017bb394833aa0983e6e', 'ascii')
const MAX_U64 = (1n << 64n) - 1n
const IDENTITY_VALUE = /^(\d{1,20})V([A-Za-z0-9+/]{20,4096}={0,2})$/
const MAX_TEXT = 4096
const MAX_DB = 64 * 1024 * 1024
const MAX_ROWS = 4000
const MAX_ROW = 1024 * 1024
const MAX_PROFILES = 16
const MAX_FOUND = 32
const NAME_MAX = 64

export class ImportRefused extends Error {}
const refuse = message => { throw new ImportRefused(message) }

function sha1Mask(d) {
  if (d.length <= 20) return
  let end = d.indexOf(0, 20); if (end < 0) end = d.length
  const h = createHash('sha1').update(d.subarray(20, end)).digest()
  for (let i = 0; i < 20; i++) d[i] ^= h[i]
}
const staticXor = d => { for (let i = 0; i < Math.min(100, d.length); i++) d[i] ^= TSKEY[i] }
function deobfuscate(b64) {
  const d = Buffer.from(b64, 'base64')
  if (d.length < 21) throw Error('short')
  sha1Mask(d); staticXor(d)
  return d
}
function obfuscate(ascii) { const d = Buffer.from(ascii, 'ascii'); staticXor(d); sha1Mask(d); return d.toString('base64') }

// Minimal DER: SEQUENCE of BIT STRING / INTEGER, short or 0x81/0x82 lengths.
function tlv(buf, at) {
  if (at + 2 > buf.length) throw Error('der short')
  const tag = buf[at]; let p = at + 1, len = buf[p++]
  if (len === 0x81) len = buf[p++]; else if (len === 0x82) { len = (buf[p] << 8) | buf[p + 1]; p += 2 } else if (len > 0x7f) throw Error('der len')
  if (p + len > buf.length) throw Error('der overrun')
  return {tag, value: buf.subarray(p, p + len), next: p + len}
}
function uint(v, size = 32) {
  let s = 0; while (s < v.length - 1 && v[s] === 0) s++
  const t = v.subarray(s); if (t.length > size) throw Error('int too big')
  const o = Buffer.alloc(size); t.copy(o, size - t.length); return o
}
// libtomcrypt ecc_export: SEQ{BITSTRING flags, INT 32, INT x, INT y, INT k}
// (private: flags bit 0x80); TS3AudioBot short form: SEQ{BITSTRING, INT 32, INT k}.
function fromTomcrypt(der) {
  const seq = tlv(der, 0)
  if (seq.tag !== 0x30 || seq.next !== der.length) throw Error('not a sequence')
  const items = []
  for (let p = 0; p < seq.value.length && items.length < 8;) { const t = tlv(seq.value, p); items.push(t); p = t.next }
  const bits = items[0]
  if (bits?.tag !== 0x03 || bits.value.length < 2 || !(bits.value[1] & 0x80)) throw Error('no private key')
  if (items.some(t => t !== bits && t.tag !== 0x02)) throw Error('layout')
  if (items.length === 5) return {d: uint(items[4].value), x: uint(items[2].value), y: uint(items[3].value)}
  if (items.length === 3) return {d: uint(items[2].value)}
  throw Error('layout')
}
function toTomcrypt(d) {
  const e = createECDH('prime256v1'); e.setPrivateKey(d)
  const pub = e.getPublicKey(null, 'uncompressed')
  const int = b => { let s = 0; while (s < b.length - 1 && b[s] === 0) s++; let t = b.subarray(s); if (t[0] & 0x80) t = Buffer.concat([Buffer.from([0]), t]); return Buffer.concat([Buffer.from([0x02, t.length]), t]) }
  const body = Buffer.concat([Buffer.from([0x03, 0x02, 0x07, 0x80]), Buffer.from([0x02, 0x01, 0x20]), int(pub.subarray(1, 33)), int(pub.subarray(33)), int(d)])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}

// "<counter>V<blob>" or a plain base64 tomcrypt key -> Identity. Throws on
// anything that is not exactly a valid P-256 private key.
function identityFromValue(value) {
  let counter = 0n, ascii
  const m = IDENTITY_VALUE.exec(value)
  if (m) {
    counter = BigInt(m[1]); if (counter > MAX_U64) throw Error('counter')
    const d = deobfuscate(m[2]), z = d.indexOf(0)
    ascii = d.subarray(0, z < 0 ? d.length : z).toString('latin1')
  } else ascii = value
  if (ascii.length > MAX_TEXT || !/^[A-Za-z0-9+/]+={0,2}$/.test(ascii)) throw Error('not base64')
  const k = fromTomcrypt(Buffer.from(ascii, 'base64'))
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(k.d)
  // The stored public key must be the one the private key makes.
  if (k.x) { const p = ecdh.getPublicKey(null, 'uncompressed'); if (!p.subarray(1, 33).equals(k.x) || !p.subarray(33).equals(k.y)) throw Error('public key mismatch') }
  return parseIdentity(`${k.d.toString('base64')}:${counter}`)
}

// A short plain label from a file or database (identity name, nickname).
function cleanName(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '').trim().normalize('NFC')
  return [...text].slice(0, NAME_MAX).join('')
}

// Text of a .ini export, its identity= value, a bare "<counter>V<blob>" or a
// plain tomcrypt key. Returns {key, label, nickname} or throws ImportRefused.
export function readTeamSpeakIdentity(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT) refuse('That file is too large to be a TeamSpeak identity.')
  let value = text.replace(/^\uFEFF/, '').trim(), label = '', nickname = ''
  const line = /^[ \t]*identity[ \t]*=[ \t]*"?([^"\r\n]+)"?[ \t]*$/mi.exec(value)
  if (line) {
    value = line[1].trim()
    label = cleanName(/^[ \t]*id[ \t]*=[ \t]*(.*)$/mi.exec(text)?.[1] ?? '')
    nickname = cleanName(/^[ \t]*nickname[ \t]*=[ \t]*(.*)$/mi.exec(text)?.[1] ?? '')
  }
  let key
  try { key = identityFromValue(value) } catch { refuse('That file is not a valid TeamSpeak identity.') }
  return {key, label, nickname}
}

// The .ini TeamSpeak 3 and the official TeamSpeak 6 client import.
export function teamSpeakIni(identity, {label = 'Soundstage', nickname = ''} = {}) {
  const [dB64, offset] = identity.export().split(':')
  const raw = Buffer.from(dB64, 'base64')
  if (raw.length > 32 || !/^\d{1,20}$/.test(offset ?? '')) throw Error('format')
  const d = Buffer.alloc(32); raw.copy(d, 32 - raw.length)
  const safe = s => cleanName(s).replace(/[\r\n"]/g, '')
  return `[Identity]\nid=${safe(label) || 'Soundstage'}\nidentity="${offset}V${obfuscate(toTomcrypt(d).toString('base64'))}"\nnickname=${safe(nickname)}\n`
}

// ---- Protobuf (wire format only, no schema). Bounded depth and length.
function varint(b, i) {
  let r = 0n, s = 0n
  for (let n = 0; n < 10; n++) {
    if (i >= b.length) throw Error('eof')
    const x = b[i++]; r |= BigInt(x & 0x7f) << s; s += 7n
    if (!(x & 0x80)) return [r, i]
  }
  throw Error('varint')
}
// Fields of one message, or null when the bytes are not a well-formed message.
function fields(b) {
  const out = []
  try {
    for (let i = 0; i < b.length;) {
      let key; [key, i] = varint(b, i)
      const field = Number(key >> 3n), type = Number(key & 7n)
      if (!field || field > 536870911) return null
      if (type === 0) { let v; [v, i] = varint(b, i); out.push({field, type, value: v}) }
      else if (type === 2) {
        let n; [n, i] = varint(b, i)
        if (n > BigInt(b.length - i)) return null
        out.push({field, type, bytes: b.subarray(i, i + Number(n))}); i += Number(n)
      } else if (type === 1) { if (i + 8 > b.length) return null; i += 8 }
      else if (type === 5) { if (i + 4 > b.length) return null; i += 4 }
      else return null
      if (out.length > 4096) return null
    }
  } catch { return null }
  return out
}
const text = bytes => { try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes) } catch { return null } }
// Every identity record inside a ProtobufItems value: a message whose
// field 1 is "<counter>V<blob>" (field 2 name, field 3 nickname).
function records(b, depth = 0, out = []) {
  if (depth > 6 || out.length >= MAX_FOUND) return out
  const list = fields(b)
  if (!list) return out
  const one = list.find(f => f.field === 1 && f.type === 2)
  const value = one && one.bytes.length <= MAX_TEXT ? text(one.bytes) : null
  if (value && IDENTITY_VALUE.test(value)) {
    const str = n => { const f = list.find(x => x.field === n && x.type === 2); return f && f.bytes.length <= 1024 ? text(f.bytes) ?? '' : '' }
    out.push({value, label: cleanName(str(2)), nickname: cleanName(str(3))})
    return out
  }
  for (const f of list) if (f.type === 2 && f.bytes.length > 2) records(f.bytes, depth + 1, out)
  return out
}

// Where the official TeamSpeak 6 client keeps profiles: %APPDATA%\TeamSpeak
// (Windows), ~/.config/TeamSpeak (Linux), ~/Library/Application Support/TeamSpeak (macOS).
async function databases(appData) {
  const root = join(appData, 'TeamSpeak'), found = []
  let names
  try { names = await fs.readdir(root, {withFileTypes: true}) } catch { return found }
  // Default first, then the other profile folders.
  names.sort((a, b) => (b.name === 'Default') - (a.name === 'Default') || a.name.localeCompare(b.name))
  for (const entry of names.slice(0, 64)) {
    if (!entry.isDirectory() || found.length >= MAX_PROFILES) continue
    const file = join(root, entry.name, 'settings.db')
    try {
      const stat = await fs.lstat(file)
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= MAX_DB) found.push({file, profile: cleanName(entry.name) || 'Default'})
    } catch { /* no database in this folder */ }
  }
  return found
}

async function readDatabase(file) {
  const {DatabaseSync} = await import('node:sqlite')
  // immutable=1: SQLite takes no lock and writes no journal/-shm next to the
  // official client's database; readOnly refuses every write.
  const url = pathToFileURL(file)
  url.searchParams.set('mode', 'ro'); url.searchParams.set('immutable', '1')
  const db = new DatabaseSync(url, {readOnly: true})
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ProtobufItems'").get()
    if (!table) return []
    const rows = db.prepare('SELECT value FROM ProtobufItems LIMIT ?').all(MAX_ROWS)
    const out = []
    for (const {value} of rows) {
      const bytes = value instanceof Uint8Array ? value : typeof value === 'string' ? Buffer.from(value, 'latin1') : null
      if (!bytes || bytes.length > MAX_ROW) continue
      records(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0, out)
      if (out.length >= MAX_FOUND) break
    }
    return out
  } finally { db.close() }
}

// Identities of the official TeamSpeak 6 client on this PC, verified and
// de-duplicated by UID: [{key, label, nickname, profile}]. `notes` says what
// could not be read (never a path or a key).
export async function scanTeamSpeak(appData) {
  const found = [], notes = [], seen = new Set()
  const list = await databases(appData)
  if (!list.length) return {found, notes, installed: false}
  for (const {file, profile} of list) {
    let rows
    try { rows = await readDatabase(file) }
    catch { notes.push(`TeamSpeak profile “${profile}” could not be read. Close TeamSpeak and try again.`); continue }
    for (const row of rows) {
      let key
      try { key = identityFromValue(row.value) } catch { continue }
      const uid = key.uid(UIDAlgorithm.SHA256)
      if (seen.has(uid)) continue
      seen.add(uid)
      found.push({key, label: row.label, nickname: row.nickname, profile})
      if (found.length >= MAX_FOUND) break
    }
  }
  return {found, notes, installed: true}
}

export const TS_INI_MAX = MAX_TEXT
// For the fast self-check script only; never reaches IPC.
export const _internal = {obfuscate, deobfuscate, records, fields, identityFromValue}
