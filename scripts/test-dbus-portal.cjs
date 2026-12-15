// GlobalShortcuts portal client test against a private dbus-daemon and a
// fake org.freedesktop.portal.Desktop (no desktop, no real portal, no
// network). Checks portal-shortcuts.mjs + dbus-lite.mjs end to end:
// Register -> CreateSession -> BindShortcuts -> ListShortcuts, Activated /
// Deactivated -> hold edges (duplicates, foreign sessions and spoofed
// senders ignored), ShortcutsChanged, the portal vanishing and the bus
// daemon being killed (every active hold released, forced). Independent
// parsers cross-check the wire format: dbus-monitor (libdbus) decodes what
// the client sent, gdbus (GLib) calls the fake portal and emits a spoof.
//   node scripts/test-dbus-portal.cjs [--out=results.json]
//   node scripts/test-dbus-portal.cjs --serve   (fake portal on
//     $DBUS_SESSION_BUS_ADDRESS; stdin lines {"emit":"Activated","id":"ptt"}
//     or {"cancelNext":true}, stdout one JSON line per call; for live labs)
'use strict'
const {spawn, execFile} = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {pathToFileURL} = require('node:url')

const ROOT = path.join(__dirname, '..')
const PORTAL = 'org.freedesktop.portal.Desktop', OBJECT = '/org/freedesktop/portal/desktop'
const IFACE = 'org.freedesktop.portal.GlobalShortcuts', REQUEST = 'org.freedesktop.portal.Request'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const run = (cmd, args, opts = {}) => new Promise(resolve => execFile(cmd, args, {timeout: 10000, ...opts}, (e, out, err) => resolve({code: e ? (e.code ?? 1) : 0, out: String(out), err: String(err)})))
const has = async cmd => (await run('sh', ['-c', `command -v ${cmd}`])).code === 0

// The fake portal: answers the GlobalShortcuts calls like xdg-desktop-portal
// (each request answers with a Response signal on its own request path).
async function fakePortal(dbus, address, {version = 1, onCall = () => {}} = {}) {
  const {Bus, variant, CALL} = dbus
  const bus = await Bus.connect(address)
  const [owned] = await bus.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'RequestName', signature: 'su', body: [PORTAL, 4]})
  if (owned !== 1) throw Error('fake portal could not own its name')
  const sessions = new Map(), bound = new Map(), control = {cancelNext: false}
  const sender = s => s.slice(1).replace(/\./g, '_')
  const respond = (call, token, results, code = 0) => {
    const req = `${OBJECT}/request/${sender(call.sender)}/${token}`
    bus.reply(call, 'o', [req])
    setTimeout(() => bus.signal({path: req, interface: REQUEST, member: 'Response', signature: 'ua{sv}', body: [code, results], destination: call.sender}), 5)
  }
  const shortcutsOf = session => [...(bound.get(session) ?? new Map())].map(([id, s]) => [id, {description: variant('s', s.description), trigger_description: variant('s', s.trigger)}])
  bus.on('message', msg => {
    if (msg.type !== CALL) return
    onCall({member: msg.member, interface: msg.interface, path: msg.path, sender: msg.sender, body: msg.body})
    const key = `${msg.interface}.${msg.member}`
    if (key === 'org.freedesktop.DBus.Properties.Get' && msg.body[0] === IFACE && msg.body[1] === 'version') return bus.reply(msg, 'v', [variant('u', version)])
    if (key === 'org.freedesktop.host.portal.Registry.Register') return bus.reply(msg)
    if (key === `${IFACE}.CreateSession`) {
      const opts = msg.body[0], session = `${OBJECT}/session/${sender(msg.sender)}/${opts.session_handle_token}`
      sessions.set(session, msg.sender)
      return respond(msg, opts.handle_token, {session_handle: variant('s', session)})
    }
    if (key === `${IFACE}.BindShortcuts`) {
      const [session, list, , opts] = msg.body
      if (sessions.get(session) !== msg.sender) return bus.error(msg, 'org.freedesktop.portal.Error.InvalidArgument', 'Invalid session')
      // Like xdg-desktop-portal: one bind attempt per session.
      if (bound.has(session)) return bus.error(msg, 'org.freedesktop.portal.Error.Failed', 'Session already bound')
      if (control.cancelNext) { control.cancelNext = false; bound.set(session, new Map()); return respond(msg, opts.handle_token, {}, 1) }
      bound.set(session, new Map(list.map(([id, o]) => [id, {description: o.description, trigger: o.preferred_trigger ? `Press ${o.preferred_trigger}` : ''}])))
      return respond(msg, opts.handle_token, {shortcuts: variant('a(sa{sv})', shortcutsOf(session))})
    }
    if (key === `${IFACE}.ListShortcuts`) return respond(msg, msg.body[1].handle_token, {shortcuts: variant('a(sa{sv})', shortcutsOf(msg.body[0]))})
    if (key === 'org.freedesktop.portal.Session.Close') { sessions.delete(msg.path); return bus.reply(msg) }
    bus.error(msg, 'org.freedesktop.DBus.Error.UnknownMethod', 'Unknown method')
  })
  const emit = (member, session, id) => bus.signal({path: OBJECT, interface: IFACE, member, signature: 'osta{sv}', body: [session, id, BigInt(Date.now()), {}]})
  return {
    bus, sessions, bound, control,
    activate: (session, id) => emit('Activated', session, id),
    deactivate: (session, id) => emit('Deactivated', session, id),
    changed: (session, triggers) => bus.signal({path: OBJECT, interface: IFACE, member: 'ShortcutsChanged', signature: 'oa(sa{sv})',
      body: [session, Object.entries(triggers).map(([id, t]) => [id, {description: variant('s', id), trigger_description: variant('s', t)}])]}),
    latest: () => [...sessions.keys()].pop(),
  }
}

async function privateBus(dir) {
  const config = path.join(dir, 'session.conf')
  fs.writeFileSync(config, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=${dir}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
`, {mode: 0o600})
  const daemon = spawn('dbus-daemon', [`--config-file=${config}`, '--nofork', '--print-address=1', '--nopidfile'], {stdio: ['ignore', 'pipe', 'ignore']})
  const address = await new Promise((resolve, reject) => {
    let text = ''
    const t = setTimeout(() => reject(Error('dbus-daemon did not start')), 5000)
    daemon.stdout.on('data', d => { text += d; const line = text.split('\n')[0]; if (text.includes('\n')) { clearTimeout(t); resolve(line.trim()) } })
    daemon.once('exit', () => reject(Error('dbus-daemon exited')))
  })
  return {daemon, address}
}

async function test(out) {
  const dbus = await import(pathToFileURL(path.join(ROOT, 'dbus-lite.mjs')).href)
  const {createPortalShortcuts, portalTrigger} = await import(pathToFileURL(path.join(ROOT, 'portal-shortcuts.mjs')).href)
  const rows = []
  const check = (name, pass, data) => { rows.push({name, result: pass ? 'PASS' : 'FAIL', data: data ?? null}); console.log(pass ? 'PASS' : 'FAIL', name, data === undefined ? '' : JSON.stringify(data, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 300)) }
  const info = (name, data) => { rows.push({name, result: 'INFO', data}); console.log('INFO', name, JSON.stringify(data).slice(0, 300)) }
  const until = async (fn, ms = 2000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return v; await sleep(5) } }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-portal-'))
  const children = []
  try {
    // Wire format round trip (every type the portal uses, and more).
    const sig = 'ybnqiuxtdsogva{sv}a(sa{sv})(ias)'
    const value = [255, true, -2, 65535, -70000, 4000000000, -(2n ** 40n), 2n ** 63n + 5n, 0.25, 'héllo', '/a/b', 'a{sv}', dbus.variant('as', ['x', 'y']),
      {k: dbus.variant('u', 7), s: dbus.variant('s', 'v')}, [['ptt', {description: dbus.variant('s', 'Push to talk')}]], [-1, ['q']]]
    const bytes = dbus.encodeMessage({type: dbus.SIGNAL, serial: 9, path: '/x', interface: 'a.b', member: 'C', signature: sig, body: value})
    const back = dbus.decodeMessage(bytes)
    const plain = JSON.stringify(back.body, (k, v) => typeof v === 'bigint' ? String(v) : v)
    check('dbus-lite marshal/unmarshal round trip (y b n q i u x t d s o g v a{sv} a(sa{sv}) struct)', plain === JSON.stringify([255, true, -2, 65535, -70000, 4000000000, '-1099511627776', '9223372036854775813', 0.25, 'héllo', '/a/b', 'a{sv}', ['x', 'y'], {k: 7, s: 'v'}, [['ptt', {description: 'Push to talk'}]], [-1, ['q']]]), {bytes: bytes.length})
    check('portal triggers from DOM codes', portalTrigger('F13') === 'F13' && portalTrigger('KeyM', ['ctrl', 'shift']) === 'CTRL+SHIFT+m' && portalTrigger('Digit1', ['meta']) === 'LOGO+1' && portalTrigger('ControlRight') === '', {f13: portalTrigger('F13'), ctrlShiftM: portalTrigger('KeyM', ['shift', 'ctrl'])})

    const {daemon, address} = await privateBus(dir)
    children.push(daemon)
    info('private dbus-daemon', {address: address.replace(dir, '<tmp>')})
    const calls = []
    const portal = await fakePortal(dbus, address, {onCall: c => calls.push(c)})
    // libdbus parses every message on the bus independently.
    let monitorText = ''
    if (await has('dbus-monitor')) {
      const mon = spawn('dbus-monitor', ['--address', address, '--monitor', `interface='${IFACE}'`], {stdio: ['ignore', 'pipe', 'ignore']})
      children.push(mon)
      mon.stdout.on('data', d => { monitorText += d })
      await sleep(300)
    }

    const edges = [], changes = [], closes = []
    const client = createPortalShortcuts({appId: 'io.github.soundstage_ts6.Soundstage', address,
      onEdge: (id, down, o) => edges.push({id, down, forced: !!o?.forced, t: Date.now()}), onChanged: t => changes.push(t), onClosed: r => closes.push(r)})
    const opened = await client.open()
    const register = calls.find(c => c.member === 'Register')
    check('Registry.Register(app id) first, then version read, then CreateSession', register?.body[0] === 'io.github.soundstage_ts6.Soundstage' && calls.findIndex(c => c.member === 'Register') < calls.findIndex(c => c.member === 'CreateSession'), {order: calls.map(c => c.member)})
    check('CreateSession -> session handle from the Response', opened.version === 1 && /\/session\//.test(client.session) && portal.sessions.has(client.session), {version: opened.version, session: client.session.replace(/[^/]+$/, '<token>')})
    const shortcuts = [{id: 'ptt', description: 'Soundstage: Push to talk', trigger: 'F13'}, {id: 'ptw', description: 'Soundstage: Push to whisper', trigger: ''}, {id: 'mute', description: 'Soundstage: Toggle mute', trigger: 'CTRL+SHIFT+m'}]
    const bound = await client.bind(shortcuts)
    const bindCall = calls.find(c => c.member === 'BindShortcuts')
    check('BindShortcuts(session, a(sa{sv}), "", {handle_token}) sent ids, descriptions and preferred triggers', bindCall?.body[0] === client.session && JSON.stringify(bindCall.body[1].map(([id, o]) => [id, o.description, o.preferred_trigger ?? null])) === JSON.stringify(shortcuts.map(s => [s.id, s.description, s.trigger || null])) && typeof bindCall.body[3].handle_token === 'string',
      {ids: bindCall?.body[1].map(s => s[0])})
    check('BindShortcuts Response -> trigger descriptions', JSON.stringify(bound.triggers) === JSON.stringify({ptt: 'Press F13', ptw: '', mute: 'Press CTRL+SHIFT+m'}), bound.triggers)
    const listed = await client.list()
    check('ListShortcuts -> same triggers', JSON.stringify(listed) === JSON.stringify(bound.triggers), listed)
    const binds0 = calls.filter(c => c.member === 'BindShortcuts').length
    const again = await client.bind(shortcuts).then(() => 'bound', e => e.code)
    check('a second bind in the same session is refused client-side (portal rule: one attempt per session), no D-Bus call', again === 'Again' && calls.filter(c => c.member === 'BindShortcuts').length === binds0, {again})
    // A cancelled desktop dialog: Response code 1 -> Cancelled; the session is spent.
    {
      const c3 = createPortalShortcuts({appId: 'io.github.soundstage_ts6.Soundstage', address})
      await c3.open()
      portal.control.cancelNext = true
      const cancelled = await c3.bind(shortcuts).then(() => 'bound', e => e.code)
      check('desktop dialog cancelled (Response 1) -> Cancelled; session marked attempted', cancelled === 'Cancelled' && c3.attempted, {cancelled})
      c3.close()
    }

    // Hold edges.
    let t0 = Date.now()
    portal.activate(client.session, 'ptt')
    await until(() => edges.length === 1)
    check('Activated(ptt) -> one down edge', edges.length === 1 && edges[0].id === 'ptt' && edges[0].down && !edges[0].forced, {ms: edges[0] ? edges[0].t - t0 : null})
    portal.activate(client.session, 'ptt')
    await sleep(100)
    check('repeated Activated while held -> no second edge', edges.length === 1, {edges: edges.length})
    portal.deactivate(client.session, 'ptt')
    await until(() => edges.length === 2)
    check('Deactivated(ptt) -> up edge', edges.length === 2 && edges[1].id === 'ptt' && !edges[1].down, {ms: edges[1] ? edges[1].t - t0 : null})
    portal.activate('/org/freedesktop/portal/desktop/session/other/x', 'ptt')
    await sleep(100)
    check('Activated for another session -> ignored', edges.length === 2, {edges: edges.length})
    // A spoof from another bus client with our session handle: wrong sender.
    const spoofer = await dbus.Bus.connect(address)
    spoofer.signal({path: OBJECT, interface: IFACE, member: 'Activated', signature: 'osta{sv}', body: [client.session, 'ptt', 1n, {}]})
    let gdbusSpoof = null
    if (await has('gdbus')) gdbusSpoof = await run('gdbus', ['emit', '--address', address, '--object-path', OBJECT, '--signal', `${IFACE}.Activated`, `objectpath '${client.session}'`, "'ptw'", 'uint64 1', '@a{sv} {}'])
    await sleep(200)
    spoofer.close()
    check('spoofed Activated from other connections (dbus-lite and gdbus emit) -> ignored', edges.length === 2, {edges: edges.length, gdbusEmit: gdbusSpoof ? gdbusSpoof.code : 'skipped (no gdbus)'})
    portal.changed(client.session, {ptt: 'F14', ptw: 'Ctrl+F15'})
    await until(() => changes.length === 1)
    check('ShortcutsChanged -> new trigger descriptions', JSON.stringify(changes[0]) === JSON.stringify({ptt: 'F14', ptw: 'Ctrl+F15'}), changes[0])

    // GLib calls the fake portal (dbus-lite on the serving side) and parses its replies.
    if (await has('gdbus')) {
      const v = await run('gdbus', ['call', '--address', address, '--dest', PORTAL, '--object-path', OBJECT, '--method', 'org.freedesktop.DBus.Properties.Get', IFACE, 'version'])
      const cs = await run('gdbus', ['call', '--address', address, '--dest', PORTAL, '--object-path', OBJECT, '--method', `${IFACE}.CreateSession`, "{'handle_token': <'gtok'>, 'session_handle_token': <'gsess'>}"])
      const parsed = calls.filter(c => c.member === 'CreateSession').pop()
      check('gdbus (GLib) reads the version reply and sends a{sv} that dbus-lite decodes', v.out.trim() === '(<uint32 1>,)' && /objectpath '\/org\/freedesktop\/portal\/desktop\/request\/[^/]+\/gtok'/.test(cs.out) && parsed?.body[0].session_handle_token === 'gsess',
        {version: v.out.trim(), createSession: cs.out.trim().replace(/request\/[^/]+\//, 'request/<sender>/')})
    } else info('gdbus cross-check', 'skipped (no gdbus)')
    if (monitorText) {
      const bind = monitorText.slice(monitorText.indexOf('member=BindShortcuts'))
      check('dbus-monitor (libdbus) decodes the BindShortcuts call: ids, description, preferred_trigger, handle_token', /member=BindShortcuts/.test(monitorText) && /string "ptt"/.test(bind) && /string "Soundstage: Push to talk"/.test(bind) && /string "preferred_trigger"/.test(bind) && /string "F13"/.test(bind) && /string "handle_token"/.test(bind),
        {bytes: monitorText.length})
      fs.writeFileSync(path.join(dir, 'monitor.txt'), monitorText)
      if (out) fs.writeFileSync(out.replace(/\.json$/, '') + '-dbus-monitor.txt', monitorText.replace(new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '<tmp>'))
    } else info('dbus-monitor cross-check', 'skipped (no dbus-monitor)')

    // The portal goes away while two keys are held: both released, session closed.
    portal.activate(client.session, 'ptt'); portal.activate(client.session, 'ptw')
    await until(() => edges.length === 4)
    t0 = Date.now()
    await portal.bus.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'ReleaseName', signature: 's', body: [PORTAL]})
    await until(() => closes.length === 1)
    const released = edges.slice(4)
    check('portal vanished (NameOwnerChanged) with ptt+ptw held -> both released (forced), session closed', closes[0] === 'portal' && released.length === 2 && released.every(e => !e.down && e.forced) && client.closed,
      {closed: closes[0], released: released.map(e => e.id), ms: released.length ? Math.max(...released.map(e => e.t)) - t0 : null})

    // Bus daemon killed while held.
    await portal.bus.call({destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'RequestName', signature: 'su', body: [PORTAL, 4]})
    const edges2 = [], closes2 = []
    const c2 = createPortalShortcuts({appId: 'io.github.soundstage_ts6.Soundstage', address, onEdge: (id, down, o) => edges2.push({id, down, forced: !!o?.forced, t: Date.now()}), onClosed: r => closes2.push({r, t: Date.now()})})
    await c2.open()
    await c2.bind(shortcuts)
    portal.activate(c2.session, 'ptt'); portal.activate(c2.session, 'mute')
    await until(() => edges2.length === 2)
    t0 = Date.now()
    daemon.kill('SIGKILL')
    await until(() => closes2.length === 1, 3000)
    const rel = edges2.slice(2)
    check('dbus-daemon killed with ptt+mute active -> both released (forced) and closed within 100 ms', closes2[0]?.r === 'bus' && rel.length === 2 && rel.every(e => !e.down && e.forced) && closes2[0].t - t0 <= 100,
      {closed: closes2[0]?.r, released: rel.map(e => e.id), ms: closes2[0] ? closes2[0].t - t0 : null})
    client.close(); c2.close()
  } catch (e) {
    check('test error', false, {error: String(e?.stack ?? e).slice(0, 800)})
  } finally {
    for (const c of children) { try { c.kill('SIGKILL') } catch { /* gone */ } }
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), {force: true})
    fs.rmdirSync(dir)
  }
  const pass = rows.filter(r => r.result === 'PASS').length, fail = rows.filter(r => r.result === 'FAIL').length
  if (out) fs.writeFileSync(out, JSON.stringify({pass, fail, rows}, (k, v) => typeof v === 'bigint' ? String(v) : v, 2) + '\n')
  console.log(`dbus portal test: ${pass} PASS / ${fail} FAIL`)
  return fail ? 1 : 0
}

async function serve() {
  const dbus = await import(pathToFileURL(path.join(ROOT, 'dbus-lite.mjs')).href)
  const say = v => process.stdout.write(JSON.stringify(v) + '\n')
  const portal = await fakePortal(dbus, process.env.DBUS_SESSION_BUS_ADDRESS, {onCall: c => say({t: Date.now(), call: c.member, body: c.member === 'BindShortcuts' ? c.body[1].map(([id, o]) => [id, o.preferred_trigger ?? '']) : undefined})})
  say({ready: true})
  let buf = ''
  process.stdin.on('data', d => {
    buf += d
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      let cmd
      try { cmd = JSON.parse(line) } catch { continue }
      if (cmd.cancelNext) { portal.control.cancelNext = true; say({t: Date.now(), cancelNext: true}); continue }
      const session = portal.latest()
      if (!session) { say({error: 'no session'}); continue }
      if (cmd.emit === 'Activated') portal.activate(session, cmd.id)
      else if (cmd.emit === 'Deactivated') portal.deactivate(session, cmd.id)
      else if (cmd.emit === 'quit') process.exit(0)
      say({t: Date.now(), emitted: cmd.emit, id: cmd.id})
    }
  })
  process.stdin.on('end', () => process.exit(0))
}

if (process.argv.includes('--serve')) serve().catch(e => { console.error(String(e)); process.exit(1) })
else test(process.argv.find(a => a.startsWith('--out='))?.slice(6)).then(code => process.exit(code), e => { console.error(e); process.exit(1) })
