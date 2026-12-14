// TeamSpeak offline messages for one live Session: the inbox the server keeps
// for this identity, reading (which marks a message read), deleting, and
// leaving a message for someone by roster entry or unique ID. Every request is
// made when the page asks (once after connecting, on opening the inbox, on
// Refresh); nothing polls. Texts go to the page as plain strings.
import {deleteMessage, ErrorCode, floodWaitMs, getMessage, listMessages, sendOfflineMessage, updateMessageFlag} from '@honeybbq/teamspeak'
import {explain} from './moderation.mjs'

class Refused extends Error {}
const UID = /^(?:[A-Za-z0-9+/]{27}|[A-Za-z0-9+/]{43})=$/
const LIST = 200
const SUBJECT = 200
const BODY = 4096
const options = session => ({signal: session.abort.signal, timeoutMs: 8000})
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
// The ids last listed for each session: read, flag and delete name one of them.
const seen = new WeakMap()
const busy = new WeakMap()

function denied(err, what) {
  if (err instanceof Refused) return err.message
  if (err?.code === ErrorCode.PermissionsClientInsufficient) return `Permission denied by the server. ${what} is not allowed for your groups here.`
  if (err?.code === ErrorCode.MessageInvalidID || err?.code === ErrorCode.DatabaseEmptyResult) return 'This message no longer exists. Refresh the inbox.'
  return explain(err)
}
// Who sent it, as far as this session can tell without asking the server.
function sender(session, uid) {
  for (const p of session.client.view.clients.values()) if (p.uid === uid) return text(p.nickname, 64)
  return ''
}
function row(session, m) {
  const sent = m.sentAt?.getTime()
  return {id: String(m.id), uid: text(m.uid, 64), from: sender(session, m.uid), subject: text(m.subject, SUBJECT), read: !!m.isRead, sent: Number.isFinite(sent) ? sent : null}
}
function known(session, id) {
  const entry = typeof id === 'string' && /^\d{1,20}$/.test(id) && seen.get(session)?.get(id)
  if (!entry) throw new Refused('This message changed since the inbox loaded. Refresh and try again.')
  return entry
}
// A roster entry bound like a private message, or a typed unique ID.
function recipient(session, {to}) {
  const c = session.client
  if (to && typeof to === 'object') {
    const {client, ref} = to, current = Number.isSafeInteger(client) && c.view.client(client), bound = current && session.recipients.get(client)
    if (!current || !bound || bound.ref !== ref || bound.uid !== current.uid || bound.name !== current.nickname) throw new Refused('That person left or changed identity. Nothing was sent.')
    return {uid: current.uid, name: current.nickname}
  }
  if (typeof to !== 'string' || !UID.test(to.trim())) throw new Refused('Choose someone on this server or enter a TeamSpeak unique ID (28 or 44 characters ending in =).')
  return {uid: to.trim(), name: sender(session, to.trim())}
}

const operations = {
  async list(session) {
    let list
    try { list = await listMessages(session.client, options(session)) }
    catch (err) { throw new Refused(denied(err, 'Reading offline messages')) }
    const messages = list.slice(0, LIST).map(m => row(session, m)).sort((a, b) => (b.sent ?? 0) - (a.sent ?? 0))
    seen.set(session, new Map(messages.map(m => [m.id, m])))
    return {messages, unread: list.filter(m => !m.isRead).length, total: list.length, at: Date.now()}
  },
  async open(session, {id}) {
    const entry = known(session, id), c = session.client
    let m
    try { m = await getMessage(c, BigInt(id), options(session)) }
    catch (err) { throw new Refused(denied(err, 'Reading offline messages')) }
    let marked = !!m.isRead
    // Opening it is reading it: mark it read on the server too.
    if (!marked) {
      try { await updateMessageFlag(c, BigInt(id), {read: true}, options(session)); marked = true }
      catch (err) { if (floodWaitMs(err) === undefined && err?.code !== ErrorCode.PermissionsClientInsufficient) throw new Refused(denied(err, 'Marking a message read')) }
    }
    entry.read = marked
    return {...row(session, m), read: marked, body: text(m.message, BODY * 2)}
  },
  async flag(session, {id, read}) {
    const entry = known(session, id)
    if (typeof read !== 'boolean') throw new Refused('Invalid request.')
    try { await updateMessageFlag(session.client, BigInt(id), {read}, options(session)) }
    catch (err) { throw new Refused(denied(err, 'Changing a message')) }
    entry.read = read
    return {id, read}
  },
  async remove(session, {id}) {
    known(session, id)
    try { await deleteMessage(session.client, BigInt(id), options(session)) }
    catch (err) { throw new Refused(denied(err, 'Deleting offline messages')) }
    seen.get(session)?.delete(id)
    return {id}
  },
  async send(session, arg) {
    const to = recipient(session, arg)
    const subject = typeof arg.subject === 'string' ? arg.subject.trim() : ''
    const body = typeof arg.body === 'string' ? arg.body : ''
    if (!subject) throw new Refused('Enter a subject.')
    if (!body.trim()) throw new Refused('Write a message.')
    if ([...subject].length > SUBJECT) throw new Refused(`The subject is longer than ${SUBJECT} characters.`)
    if (Buffer.byteLength(body) > BODY) throw new Refused(`The message is longer than ${BODY.toLocaleString('en-US')} bytes.`)
    if (to.uid === session.client.uid) throw new Refused('That is your own unique ID.')
    try { await sendOfflineMessage(session.client, to.uid, subject, body, options(session)) }
    catch (err) {
      if (err?.code === ErrorCode.ClientInvalidID || err?.code === ErrorCode.DatabaseEmptyResult) throw new Refused('This server has never seen that unique ID. Offline messages can only go to people who have connected here before.')
      throw new Refused(denied(err, 'Sending offline messages'))
    }
    return {to: to.name || to.uid}
  },
}

export async function offlineMessages(session, arg) {
  if (!session?.live) return {error: 'Not connected.'}
  const op = arg?.op, run = Object.hasOwn(operations, op) && operations[op]
  if (!run) return {error: 'Invalid request.'}
  // One request of each kind at a time, never repeated by itself.
  const mine = busy.get(session) ?? new Set()
  busy.set(session, mine)
  if (mine.has(op)) return {error: 'Still working on the previous request.'}
  mine.add(op)
  try { return {value: await run(session, arg)} }
  catch (err) { return {error: err instanceof Refused ? err.message : explain(err)} }
  finally { mine.delete(op) }
}
