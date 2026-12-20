// Invites: TeamSpeak links in and out.
//
// Out: every copy runs here and writes the OS clipboard directly (Linux:
// CLIPBOARD only, never PRIMARY). Replies say what was copied, never the
// text. If the clipboard still holds our text after 60 s it is cleared.
//   copy              link to a channel, never any password
//   copyPassword      the server password of this connection (RAM only, from
//                     session.secrets())
//   copyWithPassword  link + server password (+ channel password when asked
//                     and known); needs {confirmed:true}; refused outright
//                     while Streamer Mode is armed (a temp invite is offered)
//   createTemp        a new temporary server password (addTempPassword,
//                     24 h by default, 1 h / 24 h / 7 d) and its link
// In: a link from a second instance (or the first launch's argv) becomes
// one pending invite: strict parse, newest replaces older, 5 min lifetime,
// at most one link per 2 s. It never connects by itself; 'join' (a user
// gesture in the page) connects through main's connect() with the link's
// secrets, which never reach the page.
import {clipboard} from 'electron'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {addTempPassword, ErrorCode, floodWaitMs} from '@honeybbq/teamspeak'
import {administer} from './server-admin.mjs'
import {explain} from './moderation.mjs'
import {buildInvite, joinAddress, localOnly, parseInvite, pickUrl, splitAddress} from './protocol-handler.mjs'

export const INVITE_TTL_MS = 5 * 60 * 1000
export const OFFER_INTERVAL_MS = 2000
export const CLIPBOARD_CLEAR_MS = 60 * 1000
const TEMP_HOURS = [1, 24, 168]
const DEFAULT_TEMP_HOURS = 24
const sha = text => createHash('sha256').update(String(text)).digest('hex')
const plain = (text, max) => String(text ?? '').replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim().slice(0, max)

export function createInvites() {
  let pending = null, lastOffer = -Infinity, expiry, ctx = null, held = null, deferred = null, quitChecked = false
  const tempDenied = new WeakSet()
  let busy = false

  function alive() {
    if (pending && Date.now() - pending.at >= INVITE_TTL_MS) { pending = null; clearTimeout(expiry) }
    return pending
  }
  // What the page may know about the pending invite: no secret values.
  function pendingView() {
    const p = alive()
    if (!p) return null
    const s = ctx?.session()
    const here = s?.live ? splitAddress(s.client.address) : null
    return {id: p.id, host: p.host, port: p.port, address: joinAddress(p), channelLabel: p.channelPath.join(' / ') || (p.cid ? `Channel ${p.cid}` : ''),
      hasPassword: !!p.secrets.password, hasChannelPassword: !!p.secrets.channelPassword, hasToken: !!p.secrets.token,
      suggestedNickname: p.nickname, addBookmark: p.addBookmark, ignoredParams: p.ignored, localOnly: localOnly(p.host),
      expiresAt: p.at + INVITE_TTL_MS, replaced: p.replaced, connected: !!s?.live, sameServer: !!here && here.host === p.host && here.port === p.port}
  }
  function push() {
    const w = ctx?.win
    if (w && !w.isDestroyed() && w.webContents.getURL() === ctx.page) w.webContents.send('update', 'invite', {pending: pendingView()})
  }
  function focus() {
    const w = ctx?.win
    if (!w || w.isDestroyed()) return
    if (!w.isVisible()) w.show()
    if (w.isMinimized()) w.restore()
    w.focus()
  }
  // A link offered by the OS. Returns why it was not kept, or null.
  function offer(url) {
    if (url === undefined) return 'no link'
    const now = Date.now()
    if (now - lastOffer < OFFER_INTERVAL_MS) return 'rate limited'
    lastOffer = now
    let parsed
    try { parsed = parseInvite(url) } catch { return 'invalid' }
    clearTimeout(expiry)
    pending = {...parsed, id: randomUUID(), at: now, replaced: !!alive()}
    expiry = setTimeout(() => { if (pending && Date.now() - pending.at >= INVITE_TTL_MS - 5) { pending = null; push() } }, INVITE_TTL_MS)
    expiry.unref?.()
    push()
    return null
  }

  // ---- clipboard (main only). Electron 45: the top-level clipboard is the
  // system CLIPBOARD and asynchronous; Linux PRIMARY is clipboard.selection.
  // Measured on X11: writeText() also sets PRIMARY, and clear() leaves
  // PRIMARY alone, so a copied password would stay middle-click-pasteable
  // forever. PRIMARY is therefore put back to what it held before the copy
  // (read just before, never kept) or emptied. Only a hash of what we wrote
  // is kept.
  async function put(text) {
    const primary = process.platform === 'linux' ? clipboard.selection : undefined
    let before = ''
    try { if (primary) before = await primary.readText() } catch { /* no PRIMARY */ }
    await clipboard.writeText(text)
    try { if (primary) { if (before && before !== text) await primary.writeText(before); else primary.clear() } } catch { /* no PRIMARY */ }
    before = ''
    clearTimeout(held?.timer)
    const mine = held = {hash: sha(text), timer: setTimeout(() => { void clearIfOurs(mine) }, CLIPBOARD_CLEAR_MS)}
    held.timer.unref?.()
  }
  async function clearIfOurs(which = held) {
    if (!which || which !== held) return false
    held = null
    clearTimeout(which.timer)
    let now
    try { now = await clipboard.readText() } catch { return false }
    if (sha(now) !== which.hash) return false
    clipboard.clear()
    return true
  }

  // ---- outgoing links for the live session
  function channelFor(s, id) {
    const v = s.client.view
    let ch
    try { ch = id === undefined || id === null || id === '' ? v.channel(s.client.channelID) : /^\d{1,20}$/.test(String(id)) ? v.channel(BigInt(id)) : undefined } catch { ch = undefined }
    return ch
  }
  function linkFor(s, ch, secrets = {}) {
    const address = splitAddress(s.client.address)
    if (!address) throw new Notice('This connection’s address cannot be shared as a link.')
    let channelPath = []
    try { channelPath = s.client.view.path(ch.id).map(c => String(c.name)) } catch { channelPath = [String(ch.name)] }
    if (!channelPath.length || channelPath.length > 8 || channelPath.some(n => !n || n.length > 40 || /[\p{Cc}\p{Bidi_Control}]/u.test(n))) channelPath = []
    return {address, url: buildInvite({...address, cid: String(ch.id), channelPath, ...secrets})}
  }
  const copied = (includes, address, extra) => ({value: {copied: true, includes, clearsIn: CLIPBOARD_CLEAR_MS / 1000, localOnly: localOnly(address.host), ...extra}})
  function live() {
    const s = ctx?.session()
    if (!s?.live) throw new Notice('Not connected.')
    return s
  }
  function channelOrThrow(s, id) {
    const ch = channelFor(s, id)
    if (!ch) throw new Notice('That channel no longer exists.')
    return ch
  }

  const ops = {
    state() {
      const s = ctx?.session(), on = !!s?.live
      const secrets = on ? s.secrets() : null
      return {value: {pending: pendingView(), connected: on, hasPassword: !!secrets?.serverPassword,
        channelPasswords: secrets ? [...secrets.channelPasswords.keys()] : [], tempDenied: on && tempDenied.has(s),
        streamerBlocked: !!ctx?.streamer?.armed, tempHours: TEMP_HOURS, defaultTempHours: DEFAULT_TEMP_HOURS,
        clipboardHeld: !!held}}
    },
    async copy(arg) {
      const s = live(), ch = channelOrThrow(s, arg?.channel)
      const {address, url} = linkFor(s, ch)
      await put(url)
      return copied([], address)
    },
    async copyPassword() {
      const s = live(), password = s.secrets().serverPassword
      if (!password) throw new Notice('This connection did not use a server password.')
      await put(password)
      return {value: {copied: true, includes: ['password'], clearsIn: CLIPBOARD_CLEAR_MS / 1000}}
    },
    async copyWithPassword(arg) {
      const s = live()
      if (ctx.streamer?.armed) return {error: 'Streamer Mode is on, so the server password cannot be copied into an invite. Create a temporary invite instead.', blocked: 'streamer', offerTemp: true}
      const secrets = s.secrets()
      if (!secrets.serverPassword) throw new Notice('This connection did not use a server password.')
      if (arg?.confirmed !== true) return {confirm: true, note: 'Anyone with this link can join until the password changes.'}
      const ch = channelOrThrow(s, arg?.channel)
      const channelPassword = arg?.includeChannelPassword === true ? secrets.channelPasswords.get(String(ch.id)) : undefined
      if (arg?.includeChannelPassword === true && !channelPassword) throw new Notice('You did not join this channel with a password in this session.')
      const {address, url} = linkFor(s, ch, {password: secrets.serverPassword, channelPassword})
      await put(url)
      return copied(channelPassword ? ['password', 'channelPassword'] : ['password'], address)
    },
    async createTemp(arg) {
      const s = live()
      if (tempDenied.has(s)) return {error: denied, denied: true}
      const hours = arg?.hours === undefined ? DEFAULT_TEMP_HOURS : arg.hours
      if (!TEMP_HOURS.includes(hours)) throw new Notice('Choose 1 hour, 24 hours or 7 days.')
      const ch = channelOrThrow(s, arg?.channel)
      // A protected channel would need its password in the invite: the
      // invite lands in the default channel instead and says so.
      const locked = !!ch.hasPassword
      const password = randomBytes(12).toString('base64url')
      const nick = plain(s.client.view.client(s.client.clientID)?.nickname, 30) || 'Soundstage'
      try {
        await addTempPassword(s.client, {password, description: `Invite by ${nick}`, durationMs: hours * 3600 * 1000, targetChannelID: locked ? undefined : ch.id},
          {signal: s.abort.signal, timeoutMs: 8000})
      } catch (err) {
        if (err?.code === ErrorCode.PermissionsClientInsufficient) { tempDenied.add(s); return {error: denied, denied: true} }
        const wait = floodWaitMs(err)
        if (wait !== undefined) throw new Notice(`TeamSpeak is limiting requests from this client. Try again in ${Math.max(1, Math.ceil(wait / 1000))} s.`)
        throw new Notice('Creating the invite failed. Check the connection and permissions.')
      }
      if (!s.live) throw new Notice('Not connected.')
      const target = locked ? undefined : ch
      const address = splitAddress(s.client.address)
      if (!address) throw new Notice('This connection’s address cannot be shared as a link.')
      const url = target ? linkFor(s, target, {password}).url : buildInvite({...address, password})
      await put(url)
      return copied(['tempPassword'], address, {expiresAt: Date.now() + hours * 3600 * 1000, hours, channelOmitted: locked})
    },
    async join(arg) {
      const p = alive()
      if (!p || typeof arg?.id !== 'string' || arg.id !== p.id) return {error: 'This invite expired. Open the link again.'}
      const s = ctx.session()
      const here = s?.live ? splitAddress(s.client.address) : null
      const same = !!here && here.host === p.host && here.port === p.port
      if (s && !same && arg.disconnect !== true) return {confirm: 'disconnect'}
      // Used once: the secrets leave memory with this request.
      pending = null; clearTimeout(expiry)
      push()
      let session = s
      if (!same) {
        const nickname = arg.useSuggestedNickname === true && p.nickname ? p.nickname : arg.nickname
        if (typeof nickname !== 'string' || nickname.trim().length < 1 || nickname.trim().length > 30) return {error: 'Enter a nickname.'}
        if (s) await ctx.leave()
        try {
          await ctx.connect({address: joinAddress(p), nickname: nickname.trim(), password: p.secrets.password,
            identityId: typeof arg.identityId === 'string' ? arg.identityId : undefined})
        } catch (err) { return {error: ctx.describe(err)} }
        session = ctx.session()
        if (!session?.live) return {error: 'Connection failed. Check server, password and nickname.'}
      }
      const out = {connected: true, moved: same, channel: null, redeemed: null}
      // Channel: id first, then the name path, in the local view only
      // (guests cannot search channels on the server).
      // An id that now belongs to one room while another sits at the link's
      // path could mean either: neither is joined (nor sent the password).
      const v = session.client.view
      let ch = p.cid ? channelFor(session, p.cid) : undefined
      let at, parent
      for (const name of p.channelPath) {
        at = (parent === undefined ? v.children() : v.children(parent)).find(c => c.name === name)
        if (!at) break
        parent = at.id
      }
      const unsure = !!ch && !!at && ch.id !== at.id
      ch ??= at
      const name = ch ? plain(ch.name, 64) : ''
      if (unsure) out.channel = {joined: false, name: plain(p.channelPath.at(-1), 64), reason: 'This link could mean two rooms here. Pick the right one in the channel list.'}
      else if (ch && ch.id !== session.client.channelID) {
        try {
          await session.action('join', {id: String(ch.id), password: p.secrets.channelPassword || undefined})
          out.channel = {joined: true, name}
        } catch (err) { out.channel = {joined: false, name, reason: explain(err)} }
      } else out.channel = ch ? {joined: true, already: true, name} : (p.cid || p.channelPath.length ? {joined: false, reason: 'The channel in this invite was not found.'} : null)
      // Not where the link points: name the room you are really in.
      if (out.channel?.joined === false) out.landed = plain(v.channel(session.client.channelID)?.name, 64)
      // The privilege key only on the user's explicit choice, on either path,
      // and once: the secrets already left `pending`, so a refusal or a
      // failed move never leads to a second try. Only group names come back.
      if (p.secrets.token) {
        if (arg.redeemToken === true) {
          const r = await administer(session, {op: 'redeem', token: p.secrets.token})
          out.redeemed = r?.error ? {ok: false, reason: r.error} : {ok: true, groups: Array.isArray(r?.value?.groups) ? r.value.groups.slice(0, 8) : null}
        } else out.keyUnused = true
      }
      return {value: out}
    },
    dismiss(arg) {
      const p = alive()
      if (p && (arg?.id === undefined || arg.id === p.id)) { pending = null; clearTimeout(expiry); push() }
      return {value: {pending: null}}
    },
  }

  return {
    // Your own server groups changed (privilege key, an admin): a refusal
    // remembered for temporary invites no longer holds; ask the server again.
    groupsChanged(s) { if (s) tempDenied.delete(s) },
    // second-instance: show the window, then offer exactly one strict link.
    secondInstance(argv) {
      if (!ctx) { deferred = pickUrl(argv); return 'deferred' }
      focus()
      return offer(pickUrl(argv))
    },
    offerArgv(argv) { return offer(pickUrl(argv)) },
    install({win, page, session, streamer, connect, leave, describe}) {
      ctx = {win, page, session, streamer, connect, leave, describe}
      if (deferred !== null) { const url = deferred; deferred = null; if (url) offer(url) }
    },
    pendingView,
    // Quit while our text is still on the clipboard: the 60 s timer dies with
    // the process (and Windows keeps clipboard text after exit), so the quit
    // waits for the check (at most 500 ms) once, then continues.
    beforeQuit(event, app) {
      if (!held || quitChecked) return
      quitChecked = true
      event.preventDefault()
      void Promise.race([clearIfOurs().catch(() => {}), new Promise(r => setTimeout(r, 500))]).finally(() => app.quit())
    },
    async handle(_e, op, arg) {
      if (typeof op !== 'string' || !Object.hasOwn(ops, op)) return {error: 'Unavailable'}
      const exclusive = op !== 'state' && op !== 'dismiss'
      if (exclusive && busy) return {error: 'Still working on the previous invite action.'}
      if (exclusive) busy = true
      try { return await ops[op](arg) }
      catch (err) { return {error: err instanceof Notice ? err.message : 'The invite action failed.'} }
      finally { if (exclusive) busy = false }
    },
  }
}
const denied = 'Your groups cannot create temporary invites on this server (b_virtualserver_modify_password). Ask an admin, or copy the invite link.'
class Notice extends Error {}
