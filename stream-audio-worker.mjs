// Stream audio on Linux, in its own Electron utility process ("Soundstage
// Stream Audio"). Two ways to reach PipeWire:
//   pulse-lite.mjs records single playback streams through pipewire-pulse:
//     the ticked apps, each on its own (so each has a volume and a level),
//     and the levels of the app list.
//   venmic (@vencord/venmic, MPL-2.0, resources/native/venmic.node), loaded
//     only for "all apps except Soundstage" or where the first is refused,
//     links apps' playback into its own virtual source "vencord-screen-share".
// Neither moves anyone's stream, touches a volume or writes WirePlumber
// state. When this process exits or dies, PipeWire removes its captures,
// virtual nodes and links with its client connections.
// Started by stream-audio.mjs only while a share picker or a shared stream
// needs it; never at startup. It logs nothing (no titles, no PIDs) and
// answers main over the parent port only.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {resolveNative, loadNative} from './native.mjs'
import {Pulse} from './pulse-lite.mjs'

// The exact prebuild we reviewed: @vencord/venmic 7.2.5,
// prebuilds/venmic-addon-linux-x64/node-napi-v7.node. Anything else is refused.
export const VENMIC_PIN = Object.freeze({version: '7.2.5', bytes: 1339448, sha256: 'b9645bfb48380b2012e1ae7d074c05bf06df4bea87b1d9f8f596207a97e32eb1'})
// Node properties main needs to offer and match applications; nothing else.
const PROPS = ['application.name', 'application.process.binary', 'application.process.id', 'node.name', 'media.class']
const text = (value, max = 120) => typeof value === 'string' ? value.slice(0, max) : ''

const port = process.parentPort
let bay
let pulse
let resources
const captures = new Map() // playback stream index -> {stop()}: ticked apps
const meters = new Map() // playback stream index -> {stop()}: levels
let levels = {}, levelTimer

// resourcesPath comes from main (packaged builds keep venmic.node in
// <resources>/native); source checkouts use node_modules.
function load() {
  if (bay) return {ok: true}
  const options = typeof resources === 'string' && resources ? {resourcesPath: resources} : {}
  const found = resolveNative('venmic', options)
  if (found.error) return {ok: false, code: 'ERR_MISSING'}
  let bytes
  try { bytes = readFileSync(found.path) } catch { return {ok: false, code: 'ERR_MISSING'} }
  if (bytes.length !== VENMIC_PIN.bytes || createHash('sha256').update(bytes).digest('hex') !== VENMIC_PIN.sha256) return {ok: false, code: 'ERR_PIN'}
  const loaded = loadNative('venmic', options)
  if (loaded.error) return {ok: false, code: 'ERR_LOAD'}
  const {PatchBay} = loaded.module
  let pipewire = false
  try { pipewire = PatchBay.hasPipeWire() === true } catch { /* treated as absent */ }
  if (!pipewire) return {ok: false, code: 'ERR_NO_PIPEWIRE'}
  try { bay = new PatchBay() } catch { return {ok: false, code: 'ERR_NO_PIPEWIRE'} }
  return {ok: true}
}

async function init(data) {
  resources = data.resourcesPath
  try {
    pulse = await Pulse.open()
    let due
    // A burst of changes (a browser opening several streams) is one list.
    pulse.onInputs = () => { due ??= setTimeout(async () => { due = undefined; try { port.postMessage({event: 'nodes', nodes: await nodes()}) } catch { /* closing */ } }, 50) }
    // The sound server went away: so did every capture. Main says so.
    pulse.onClose = quit
    return {ok: true, backend: 'pulse'}
  } catch {
    pulse = undefined
    const loaded = load()
    if (!loaded.ok) return loaded
    // venmic learns the nodes a moment after it connects.
    for (let i = 0; i < 10 && !list().length; i++) await new Promise(resolve => setTimeout(resolve, 50))
    return {ok: true, backend: 'venmic'}
  }
}

const processId = value => /^[1-9]\d{0,8}$/.test(value ?? '') ? Number(value) : null
// Pulse streams belong to the app, not the pipewire-pulse proxy. For native
// clients prefer the server's peer PID. Across PID namespaces it can be 0
// (the whole process group to kill(0, 0)); try the client's own ID instead.
async function nodes() {
  if (!pulse) return list()
  const [inputs, clients] = [await pulse.inputs(), await pulse.clients()]
  return inputs.filter(({props}) => props['media.role']?.toLowerCase() !== 'event').map(({index, client, props}) => {
    const owner = clients.get(client) ?? {}
    const peer = owner['client.api'] === 'pipewire-pulse' ? null : processId(owner['pipewire.sec.pid'])
    const pid = processId(props['application.process.id']) ?? peer ?? processId(owner['application.process.id'])
    return {input: index, pid, name: text(props['application.name'] || owner['application.name']),
      binary: text(props['application.process.binary'] || owner['application.process.binary']), node: text(props['node.name']),
      ...(owner['pipewire.access.portal.app_id'] && {sandboxed: true})}
  })
}
function list() {
  return bay.list(['application.name', 'media.class'])
    .filter(node => node['media.class'] === 'Stream/Output/Audio')
    .map(node => ({pid: processId(node['application.process.id']),
      name: text(node['application.name']), binary: text(node['application.process.binary']), node: text(node['node.name'])}))
}

// Makes running record streams match the wanted set. Returns the failed ones.
async function match(running, wanted, start) {
  const inputs = new Set((Array.isArray(wanted) ? wanted : []).filter(Number.isInteger).slice(0, 64))
  for (const [input, record] of running) if (!inputs.has(input)) { running.delete(input); record.stop?.() }
  const failed = []
  await Promise.all([...inputs].filter(input => !running.has(input)).map(async input => {
    const slot = {}
    running.set(input, slot)
    const forget = () => { if (running.get(input) === slot) running.delete(input) }
    try {
      const record = await start(input, forget)
      if (running.get(input) === slot) slot.stop = record.stop
      else record.stop()
    } catch { forget(); failed.push(input) }
  }))
  return failed
}
// One connection per record stream, see pulse-lite.mjs record().
async function listen(input, forget, options) {
  const own = await Pulse.open({events: false})
  own.onClose = forget
  const stop = () => own.close()
  try { await own.record(input, {...options, onEnd: stop}) } catch (error) { stop(); throw error }
  return {stop}
}
// 20 ms of 48 kHz stereo float per message, as it arrives (nothing queued).
const capture = wanted => match(captures, wanted, (input, forget) => {
  let rest = Buffer.alloc(0)
  return listen(input, forget, {onData: data => {
    const all = rest.length ? Buffer.concat([rest, data]) : data
    const size = all.length - all.length % 8
    rest = Buffer.from(all.subarray(size))
    if (size) port.postMessage({event: 'pcm', input, pcm: new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + size))})
  }})
})
async function meter(wanted) {
  await match(meters, wanted, (input, forget) => listen(input, forget, {peaks: true, onData: data => {
    for (let at = 0; at + 4 <= data.length; at += 4) levels[input] = Math.max(levels[input] ?? 0, Math.min(1, Math.abs(data.readFloatLE(at))))
  }}))
  if (!meters.size) { clearInterval(levelTimer); levelTimer = undefined }
  else levelTimer ??= setInterval(() => { port.postMessage({event: 'levels', levels}); levels = {} }, 100)
}

// Property equality matches only, built by main from its own lists (never
// anything the page supplied).
const matcher = item => !!item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length > 0 &&
  Object.entries(item).every(([key, value]) => PROPS.includes(key) && typeof value === 'string' && value.length <= 120)

function link(data) {
  const include = Array.isArray(data?.include) ? data.include : []
  const exclude = Array.isArray(data?.exclude) ? data.exclude : []
  // No include list means every app: only when that is what was asked for.
  if (!include.length !== (data?.all === true)) return false
  if (include.length > 16 || exclude.length > 64 || ![...include, ...exclude].every(matcher)) return false
  return bay.link({include, exclude, only_speakers: include.length === 0, ignore_devices: true, only_default_speakers: false}) === true
}

function quit() {
  if (pulse) pulse.onClose = () => {}
  pulse?.close()
  try { bay?.unlink() } catch { /* exiting removes the nodes anyway */ }
  bay = undefined
  process.exit(0)
}

async function answer(op, data) {
  if (op === 'init') return init(data)
  if (op === 'list' && (pulse || bay)) return {ok: true, nodes: await nodes()}
  if (op === 'capture' && pulse) return {ok: true, failed: await capture(data.inputs)}
  if (op === 'levels' && pulse) { await meter(data.inputs); return {ok: true} }
  if (op === 'link') { const loaded = load(); return loaded.ok ? {ok: link(data.data)} : loaded }
  if (op === 'unlink') { bay?.unlink(); return {ok: true} }
  return {ok: false, code: pulse || bay ? 'ERR_OP' : 'ERR_NOT_READY'}
}
port.on('message', async ({data}) => {
  const {seq, op} = data ?? {}
  if (op === 'quit') return quit()
  let reply
  try { reply = await answer(op, data) } catch { reply = {ok: false, code: 'ERR_PIPEWIRE'} }
  port.postMessage({seq, ...reply})
})
