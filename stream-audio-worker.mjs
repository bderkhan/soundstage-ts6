// Per-app stream audio on Linux, in its own Electron utility process
// ("Soundstage Stream Audio"). It loads venmic (@vencord/venmic, MPL-2.0,
// resources/native/venmic.node), which talks to PipeWire natively: it links
// the chosen applications' playback into its own virtual source
// "vencord-screen-share" and never moves anyone's stream or writes
// WirePlumber state. When this process exits or dies, PipeWire removes the
// virtual nodes and links with its client connection.
// Started by stream-audio.mjs only while a share picker or a shared stream
// needs it; never at startup. It logs nothing (no titles, no PIDs) and
// answers main over the parent port only.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {resolveNative, loadNative} from './native.mjs'

// The exact prebuild we reviewed: @vencord/venmic 7.2.5,
// prebuilds/venmic-addon-linux-x64/node-napi-v7.node. Anything else is refused.
export const VENMIC_PIN = Object.freeze({version: '7.2.5', bytes: 1339448, sha256: 'b9645bfb48380b2012e1ae7d074c05bf06df4bea87b1d9f8f596207a97e32eb1'})
// Node properties main needs to offer and match applications; nothing else.
const PROPS = ['application.name', 'application.process.binary', 'application.process.id', 'node.name', 'media.class']
const text = (value, max = 120) => typeof value === 'string' ? value.slice(0, max) : ''

const port = process.parentPort
let bay

// resourcesPath comes from main (packaged builds keep venmic.node in
// <resources>/native); source checkouts use node_modules.
function load(resourcesPath) {
  if (bay) return {ok: true}
  const options = typeof resourcesPath === 'string' && resourcesPath ? {resourcesPath} : {}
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

// Application playback streams. PulseAudio-API clients (Chromium, Firefox,
// Wine, most games) carry application.process.id on the node; native
// PipeWire clients (pw-play, some SDL3/mpv builds) may carry only
// application.name. venmic returns every property of a listed node; only
// these are passed on, trimmed, and never logged.
function list() {
  return bay.list(['application.name', 'media.class'])
    .filter(node => node['media.class'] === 'Stream/Output/Audio')
    .map(node => ({pid: /^\d{1,9}$/.test(node['application.process.id'] ?? '') ? Number(node['application.process.id']) : null,
      name: text(node['application.name']), binary: text(node['application.process.binary']), node: text(node['node.name'])}))
}

// Property equality matches only, built by main from its own lists (never
// anything the page supplied).
const matcher = item => !!item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length > 0 &&
  Object.entries(item).every(([key, value]) => PROPS.includes(key) && typeof value === 'string' && value.length <= 120)

function link(data) {
  const include = Array.isArray(data?.include) ? data.include : []
  const exclude = Array.isArray(data?.exclude) ? data.exclude : []
  if (include.length > 16 || exclude.length > 64 || ![...include, ...exclude].every(matcher)) return false
  return bay.link({include, exclude, only_speakers: include.length === 0, ignore_devices: true, only_default_speakers: false}) === true
}

function quit() {
  try { bay?.unlink() } catch { /* exiting removes the nodes anyway */ }
  bay = undefined
  process.exit(0)
}

port.on('message', ({data}) => {
  const {seq, op} = data ?? {}
  let reply
  try {
    if (op === 'init') reply = load(data.resourcesPath)
    else if (op === 'quit') return quit()
    else if (!bay) reply = {ok: false, code: 'ERR_NOT_READY'}
    else if (op === 'list') reply = {ok: true, nodes: list()}
    else if (op === 'link') reply = {ok: link(data.data)}
    else if (op === 'unlink') { bay.unlink(); reply = {ok: true} }
    else reply = {ok: false, code: 'ERR_OP'}
  } catch { reply = {ok: false, code: 'ERR_PIPEWIRE'} }
  port.postMessage({seq, ...reply})
})
