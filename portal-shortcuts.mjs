// Wayland global shortcuts through the desktop portal
// (org.freedesktop.portal.GlobalShortcuts, interface version 1+), over our
// own D-Bus client (dbus-lite.mjs). The compositor owns the keys: it shows
// its own dialog to confirm or change triggers, and sends Activated and
// Deactivated, so hold keys work without seeing any other input. The portal
// is keyboard-only: mouse buttons cannot be bound here.
//
// Flow: Registry.Register(app id) (host apps only) -> CreateSession ->
// BindShortcuts(ids, once per session: KDE 6.7.4+ activates shortcuts only
// after it) -> Activated/Deactivated/ShortcutsChanged. The desktop owns the
// triggers. From the KDE and GNOME portal sources: an id bound before comes
// back without a dialog and keeps its old trigger, whatever we prefer now;
// an id left out of a bind is forgotten. On KDE a refused id is kept without
// a trigger, and is not asked about again until it was left out once. So a
// new key needs a new id, and a new set of ids needs a new session
// (hotkeys.mjs). An app may have two sessions, but closing one takes its keys
// from the other as well (KDE), and a key another session holds isn't given
// twice (GNOME).
// Every Activated id is tracked until its Deactivated; when the session,
// the portal or the bus goes away, each still-active id is released
// (onEdge(id, false, {forced: true})), so a hold can never stay stuck.
// Signals are accepted only from the portal's current owner and the session
// handle we created.
import {Bus, variant, quote, SIGNAL} from './dbus-lite.mjs'

const PORTAL = 'org.freedesktop.portal.Desktop', OBJECT = '/org/freedesktop/portal/desktop'
const IFACE = 'org.freedesktop.portal.GlobalShortcuts', REQUEST = 'org.freedesktop.portal.Request'
const RESPONSE_TIMEOUT = 15000, DIALOG_TIMEOUT = 300000
let tokens = 0
const token = () => `soundstage_${process.pid}_${++tokens}_${Math.random().toString(36).slice(2, 8)}`

// {id: description} of the shortcuts the portal reports.
function triggers(list) {
  const out = {}
  for (const entry of Array.isArray(list) ? list : []) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue
    const d = entry[1]?.trigger_description
    out[entry[0]] = typeof d === 'string' ? d.slice(0, 80) : ''
  }
  return out
}

export function createPortalShortcuts({appId, onEdge = () => {}, onChanged = () => {}, onClosed = () => {}, address} = {}) {
  let bus = null, owner = '', session = '', closed = false, version = 0
  const active = new Set(), waiting = new Set()
  const portal = (member, signature, body, iface = IFACE) => bus.call({destination: PORTAL, path: OBJECT, interface: iface, member, signature, body})

  function release() {
    for (const id of [...active]) { active.delete(id); try { onEdge(id, false, {forced: true}) } catch { /* listener */ } }
  }
  // Resolves once the desktop has let go of the session's keys.
  let gone = Promise.resolve()
  function shutdown(reason) {
    if (closed) return gone
    closed = true
    release()
    const b = bus
    bus = null
    if (b && !b.closed) {
      if (session) gone = b.call({destination: PORTAL, path: session, interface: 'org.freedesktop.portal.Session', member: 'Close'}, {timeout: 2000}).catch(() => {}).finally(() => b.close())
      else b.close()
    }
    session = ''
    for (const stop of [...waiting]) stop()
    try { onClosed(reason) } catch { /* listener */ }
    return gone
  }

  // A portal request: subscribe to its Response before calling, then wait.
  async function request(member, signature, body, timeout = RESPONSE_TIMEOUT) {
    const handle = token()
    const path = `/org/freedesktop/portal/desktop/request/${bus.uniqueName.slice(1).replace(/\./g, '_')}/${handle}`
    let done
    const answer = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { done(); reject(Object.assign(Error('The desktop did not answer'), {code: 'Timeout'})) }, timeout)
      const stop = () => { done(); reject(Object.assign(Error('The session was closed'), {code: 'Closed'})) }
      const on = msg => {
        if (msg.path !== path || msg.interface !== REQUEST || msg.member !== 'Response' || msg.sender !== owner) return
        done()
        resolve({code: msg.body[0], results: msg.body[1] ?? {}})
      }
      done = () => { clearTimeout(timer); waiting.delete(stop); bus?.off('signal', on) }
      waiting.add(stop)
      bus.on('signal', on)
    })
    answer.catch(() => {})
    await bus.addMatch(`type='signal',sender=${quote(PORTAL)},interface=${quote(REQUEST)},member='Response',path=${quote(path)}`)
    const options = body[body.length - 1]
    options.handle_token = variant('s', handle)
    let returned
    try { [returned] = await portal(member, signature, body) } catch (e) { done(); throw e }
    // Older portals may pick their own handle; follow it.
    if (returned !== path) { done(); throw Object.assign(Error('Unexpected request handle'), {code: 'Protocol'}) }
    return answer
  }

  async function open() {
    const b = await Bus.connect(address)
    if (closed) { b.close(); throw Object.assign(Error('The session was closed'), {code: 'Closed'}) }
    bus = b
    bus.on('close', () => shutdown('bus'))
    const [name] = await bus.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'GetNameOwner', signature: 's', body: [PORTAL]})
      .catch(() => { throw Object.assign(Error('No desktop portal'), {code: 'NoPortal'}) })
    owner = name
    await bus.addMatch(`type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0=${quote(PORTAL)}`)
    await bus.addMatch(`type='signal',sender=${quote(PORTAL)},interface=${quote(IFACE)},path=${quote(OBJECT)}`)
    bus.on('signal', signal)
    // A host (non-Flatpak, non-Snap) app names itself first, so the portal can
    // match it to its .desktop file. Older portals lack the registry: fine.
    if (appId && !process.env.FLATPAK_ID && !process.env.SNAP) {
      await portal('Register', 'sa{sv}', [appId, {}], 'org.freedesktop.host.portal.Registry').catch(() => {})
    }
    try {
      const [v] = await bus.call({destination: PORTAL, path: OBJECT, interface: 'org.freedesktop.DBus.Properties', member: 'Get', signature: 'ss', body: [IFACE, 'version']})
      version = Number(v) || 0
    } catch { version = 0 }
    if (!version) throw Object.assign(Error('Global shortcuts are not offered by this desktop'), {code: 'Unsupported'})
    const created = await request('CreateSession', 'a{sv}', [{session_handle_token: variant('s', token())}])
    if (created.code !== 0 || typeof created.results.session_handle !== 'string') throw Object.assign(Error('The desktop refused a shortcuts session'), {code: 'Refused'})
    session = created.results.session_handle
    return {version}
  }

  function signal(msg) {
    if (msg.type !== SIGNAL) return
    if (msg.interface === 'org.freedesktop.DBus' && msg.member === 'NameOwnerChanged' && msg.sender === 'org.freedesktop.DBus') {
      if (msg.body[0] === PORTAL && msg.body[2] !== owner) shutdown('portal')
      return
    }
    // Only the portal's owner, only our session.
    if (msg.sender !== owner || msg.interface !== IFACE || msg.path !== OBJECT || msg.body[0] !== session || !session) return
    if (msg.member === 'Activated' || msg.member === 'Deactivated') {
      const id = msg.body[1]
      if (typeof id !== 'string') return
      const down = msg.member === 'Activated'
      if (down ? active.has(id) : !active.has(id)) return
      if (down) active.add(id); else active.delete(id)
      try { onEdge(id, down, {}) } catch { /* listener */ }
    } else if (msg.member === 'ShortcutsChanged') {
      try { onChanged(triggers(msg.body[1])) } catch { /* listener */ }
    }
  }

  // shortcuts: [{id, description, trigger?}] -> {triggers} or throws.
  // Once per session (the portal allows one attempt; a retry needs a new
  // session). Ids bound before by this app come back with their stored
  // triggers without a dialog; new ones show the desktop's dialog, and the
  // user may take minutes.
  let attempted = false
  async function bind(shortcuts) {
    if (!session || closed) throw Object.assign(Error('No shortcuts session'), {code: 'Closed'})
    if (attempted) throw Object.assign(Error('This session already bound its shortcuts'), {code: 'Again'})
    attempted = true
    const list = shortcuts.map(s => [s.id, Object.assign({description: variant('s', s.description)}, s.trigger ? {preferred_trigger: variant('s', s.trigger)} : {})])
    const r = await request('BindShortcuts', 'oa(sa{sv})sa{sv}', [session, list, '', {}], DIALOG_TIMEOUT)
    if (r.code === 1) throw Object.assign(Error('Shortcut setup was cancelled'), {code: 'Cancelled'})
    if (r.code !== 0) throw Object.assign(Error('The desktop refused the shortcuts'), {code: 'Refused'})
    return {triggers: triggers(r.results.shortcuts)}
  }
  async function list() {
    if (!session || closed) throw Object.assign(Error('No shortcuts session'), {code: 'Closed'})
    const r = await request('ListShortcuts', 'oa{sv}', [session, {}])
    if (r.code !== 0) throw Object.assign(Error('The desktop refused to list shortcuts'), {code: 'Refused'})
    return triggers(r.results.shortcuts)
  }
  return {
    open, bind, list, release,
    close: () => shutdown('closed'),
    get session() { return session },
    get version() { return version },
    get active() { return [...active] },
    get attempted() { return attempted },
    get closed() { return closed },
  }
}

// A DOM key code plus modifiers as a shortcuts-spec trigger (preferred_trigger),
// e.g. CTRL+SHIFT+m, LOGO+F13. '' when the key has no portable keysym name.
const KEYSYM = {Space: 'space', Tab: 'Tab', Backspace: 'BackSpace', Enter: 'Return', Escape: 'Escape', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'Page_Up', PageDown: 'Page_Down',
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Pause: 'Pause', ScrollLock: 'Scroll_Lock', PrintScreen: 'Print', Minus: 'minus', Equal: 'equal',
  BracketLeft: 'bracketleft', BracketRight: 'bracketright', Backslash: 'backslash', Semicolon: 'semicolon', Quote: 'apostrophe', Backquote: 'grave', Comma: 'comma', Period: 'period', Slash: 'slash'}
export function portalTrigger(code, mods = []) {
  if (typeof code !== 'string') return ''
  let key = /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase() ?? /^Digit(\d)$/.exec(code)?.[1] ?? (/^Numpad(?:\d|Add|Subtract|Multiply|Divide|Decimal|Enter)$/.test(code) ? 'KP_' + code.slice(6) : '')
  if (!key && /^F(?:[1-9]|1\d|2[0-4])$/.test(code)) key = code
  key ||= KEYSYM[code]
  if (!key) return ''
  const names = {ctrl: 'CTRL', alt: 'ALT', shift: 'SHIFT', meta: 'LOGO'}
  return [...['ctrl', 'alt', 'shift', 'meta'].filter(m => mods.includes(m)).map(m => names[m]), key].join('+')
}
