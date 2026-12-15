// Soundstage Clip Ears: the utility process clip-ears.mjs starts only while
// Clip That is on with hands-free (or Mark big moments) on, or while
// Settings runs "Test it". It hears Opus packets that were ALREADY SENT (your
// own) or already received (friends', only when you chose "Anyone in the
// channel" and show as recording), decodes them per speaker with libopus
// (WASM) straight to 16 kHz mono, and runs:
//   - the sherpa-onnx open-vocabulary keyword spotter (WASM, int8 model) for
//     the phrase "clip that" only; it never produces a transcript;
//   - "Mark big moments" on your own voice only: a voiced loudness jump
//     against your own running level (plain signal processing).
// It posts {t:'hit'} / {t:'mark'} events and its own load/usage numbers.
// AI agents (ai-runtime.mjs via clip-ears.mjs) add their own keywords while
// a voice agent is in group mode: "hey/ok <name>", "<name>" (hybrid wake)
// and "<name> stop", "stop <name>" (stop phrases), spotted on the audio that
// agent's own TeamSpeak connection already received ("a<n>:<clid>" streams),
// the stop phrases by their own spotter (see "spotters" below).
// Audio exists here only as a few hundred milliseconds of working memory per
// speaker; nothing is stored, logged or sent anywhere. This process has no
// network code: the modules that could open a socket are refused below,
// before anything else loads.
import Module from 'node:module'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const load = Module._load
Module._load = function (request, ...rest) {
  if (/^(node:)?(net|tls|http|https|http2|dgram|dns|child_process|cluster|worker_threads|inspector)$/.test(request)) throw Error(`Clip Ears does not load ${request}`)
  return load.call(this, request, ...rest)
}
for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']) { try { delete globalThis[name] } catch { /* not there */ } }

const require = Module.createRequire(import.meta.url)
// The runtime (WASM, glue, decoder) loads from vendor/clip-ears, inside
// app.asar when packaged (readFileSync/require read archives in memory).
// The model is opened by the WASM file system (NODERAWFS: fs.openSync), which
// Electron can only serve from an archive by extracting a temp copy, so
// packaged builds ship it as plain files in resources/ (electron-builder
// extraResources, flat: the Windows installer owns resources\ files by name).
const VENDOR = join(dirname(fileURLToPath(import.meta.url)), 'vendor', 'clip-ears')
const resources = process.argv.find(a => a.startsWith('--resources='))?.slice(12)
const DEV = join(VENDOR, 'kws-model')
const MODEL = resources ? {
  encoder: join(resources, 'clip-ears-encoder.int8.onnx'), decoder: join(resources, 'clip-ears-decoder.int8.onnx'),
  joiner: join(resources, 'clip-ears-joiner.int8.onnx'), tokens: join(resources, 'clip-ears-tokens.txt'),
} : {
  encoder: join(DEV, 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx'), decoder: join(DEV, 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx'),
  joiner: join(DEV, 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx'), tokens: join(DEV, 'tokens.txt'),
}
const RATE = 16000
// Sensitivity -> keyword boost and trigger threshold (voice-clip-trigger-026).
const LEVELS = {low: {score: 1.0, threshold: 0.30}, medium: {score: 1.5, threshold: 0.25}, high: {score: 2.0, threshold: 0.20}}
const IDLE_MS = 30000
// After a speaker's end-of-speech packet the spotter gets this much silence,
// so a phrase said right before letting go of push-to-talk still completes.
// 0.8 s: with 0.4 s a phrase ending a transmission ("…, stop.") was often
// decided only when that person spoke again (qa-wave027 HIGH-1 replays).
const TAIL = new Float32Array(RATE * 0.8)
// An agent's wake stream starts fresh for every transmission, warmed with
// this much silence first: the streaming model needs left context, and a bare
// name at the very start of a transmission ("Nova, what time is it?") was
// missed far more often on a continuous stream (ai-live-tune-028 replays).
const LEAD = new Float32Array(RATE * 1.0)

const port = process.parentPort
const post = m => { try { port.postMessage(m) } catch { /* parent gone */ } }
const t0 = performance.now()

let sherpa = null, OpusDecoder = null
try {
  const wasmModule = {wasmBinary: readFileSync(join(VENDOR, 'sherpa-onnx', 'sherpa-onnx-wasm-nodejs.wasm'))}
  require(join(VENDOR, 'sherpa-onnx', 'sherpa-onnx-wasm-nodejs.js'))(wasmModule)
  sherpa = {module: wasmModule, kws: require(join(VENDOR, 'sherpa-onnx', 'sherpa-onnx-kws.js'))}
  OpusDecoder = require(join(VENDOR, 'opus-decoder', 'opus-decoder.min.js')).OpusDecoder
} catch (e) {
  post({t: 'failed', where: 'load', message: String(e?.message ?? e).slice(0, 200)})
}

// ------------------------------------------------- AI agent keywords
// Open vocabulary: an agent's name becomes BPE pieces of this model's own
// tokens.txt (A-Z and ', word starts marked ▁), no training. Two
// segmentations per phrase (fewest pieces, and greedy longest-first, which
// is closer to how the model's BPE splits) raise recall; both share a tag.
let vocab = null
function pieces() {
  if (vocab) return vocab
  vocab = new Set()
  try {
    for (const line of readFileSync(MODEL.tokens, 'utf8').split('\n')) {
      const piece = line.split(' ')[0]
      if (piece && !piece.startsWith('<')) vocab.add(piece)
    }
  } catch { /* no tokens: no AI keywords */ }
  return vocab
}
function segment(word, greedy) {
  const v = pieces(), target = '▁' + word, n = target.length
  if (greedy) {
    const out = []
    for (let i = 0; i < n;) {
      let j = Math.min(n, i + 16)
      while (j > i && !v.has(target.slice(i, j))) j--
      if (j === i) return null
      out.push(target.slice(i, j)); i = j
    }
    return out
  }
  const best = Array(n + 1).fill(null)
  best[0] = []
  for (let i = 0; i < n; i++) {
    if (!best[i]) continue
    for (let j = i + 1; j <= Math.min(n, i + 16); j++) {
      const p = target.slice(i, j)
      if (v.has(p) && (!best[j] || best[j].length > best[i].length + 1)) best[j] = [...best[i], p]
    }
  }
  return best[n]
}
// "hey Nova" -> ['▁HE Y ▁NO V A', ...] (null when a word can't be spelled).
function spell(phrase) {
  const words = String(phrase).toUpperCase().replace(/[^A-Z' ]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!words.length || words.length > 4) return null
  const out = new Set()
  for (const greedy of [false, true]) {
    const parts = words.map(w => segment(w, greedy))
    if (parts.some(p => !p)) return null
    out.add(parts.flat().join(' '))
  }
  return [...out]
}
// Per kind: keyword boost and trigger threshold. Wake words (hybrid gating)
// trigger at 0.20 (with the fresh stream and 6 paths below): about a third
// of "<name>, ..." asks were missed at 0.25; 0.15 doubled the false wakes on
// real speech (ai-live-tune-028: live captures, 30 synthetic voices, 5.4 h
// LibriSpeech = 2 false wakes).
const AI_SCORE = 1.5, AI_THRESHOLD = {wake: 0.20, stop: 0.25}
// One kind ('wake' | 'stop') of every agent's keyword lines.
function aiLines(list, kind) {
  const lines = [], ok = [], failed = []
  for (const a of list) {
    let good = true
    for (const phrase of a[kind] ?? []) {
      const spelled = spell(phrase)
      if (!spelled) { good = false; continue }
      for (const s of spelled) lines.push(`${s} :${AI_SCORE} #${AI_THRESHOLD[kind]} @ai_${a.n}_${kind}`)
    }
    ;(good ? ok : failed).push(a.n)
  }
  return {lines, ok, failed}
}

// ---------------------------------------------------------------- spotters
// A spotter reports the FIRST keyword that completes, then starts over. With
// a hybrid agent's bare name ("Nova") in the same list as "Nova stop", every
// "Nova, stop" ended as a wake at "Nova" and the stop never completed
// (qa-wave027 HIGH-1). So up to three spotters share the one model:
//   clip  "clip that" (Clip That) only, exactly as without agents;
//   wake  hybrid agents' wake words: a wider search (6 paths) on a fresh,
//         warmed stream per transmission (see LEAD);
//   stop  only the agents' "<name> stop" / "stop <name>".
// An agent's packets go through wake and stop (listen()); everyone else's
// only through clip. A spotter exists only while it has keywords.
const spot = {clip: {kws: null, key: null, field: 'st', paths: 4}, wake: {kws: null, key: null, field: 'wakeSt', paths: 6}, stop: {kws: null, key: null, field: 'stopSt', paths: 4}}
let level = null
// (Re)builds one spotter for `key` (null: none). True when it changed.
function build(name, key, keywords, {score, threshold}) {
  const sp = spot[name]
  if (key === sp.key && (sp.kws || !key)) return false
  for (const s of speakers.values()) { s[sp.field]?.free(); s[sp.field] = null }
  try { sp.kws?.free() } catch { /* freed */ }
  sp.kws = null; sp.key = null
  if (!key) return true
  sp.kws = sherpa.kws.createKws(sherpa.module, {
    featConfig: {samplingRate: RATE, featureDim: 80},
    modelConfig: {transducer: {encoder: MODEL.encoder, decoder: MODEL.decoder, joiner: MODEL.joiner},
      tokens: MODEL.tokens, provider: 'cpu', modelType: '', numThreads: 1, debug: 0, modelingUnit: 'bpe', bpeVocab: ''},
    maxActivePaths: sp.paths, numTrailingBlanks: 1, keywordsScore: score, keywordsThreshold: threshold, keywords,
  })
  sp.key = key
  return true
}
function spotter(want, ai = []) {
  const wake = aiLines(ai, 'wake'), stop = aiLines(ai, 'stop')
  const clipLine = want ? `▁C LI P ▁THAT :${(LEVELS[want] ?? LEVELS.medium).score} #${(LEVELS[want] ?? LEVELS.medium).threshold} @clip_that` : null
  const started = performance.now()
  let changed
  try {
    changed = build('clip', clipLine ? JSON.stringify([want]) : null, clipLine ?? '', LEVELS[want] ?? LEVELS.medium)
    changed = build('wake', wake.lines.length ? JSON.stringify(wake.lines) : null, wake.lines.join('\n'), LEVELS.medium) || changed
    changed = build('stop', stop.lines.length ? JSON.stringify(stop.lines) : null, stop.lines.join('\n'), LEVELS.medium) || changed
  } catch (e) {
    for (const name of Object.keys(spot)) build(name, null, '', LEVELS.medium)
    level = null
    post({t: 'failed', where: 'model', message: String(e?.message ?? e).slice(0, 200)})
    return false
  }
  level = spot.clip.kws || spot.wake.kws || spot.stop.kws ? want || 'medium' : null
  if (changed && level) {
    post({t: 'spotter', level, ms: Math.round(performance.now() - started)})
    if (ai.length) { const failed = [...new Set([...wake.failed, ...stop.failed])]; post({t: 'ai-keywords', ok: ai.map(a => a.n).filter(n => !failed.includes(n)), failed}) }
  }
  return true
}

// ------------------------------------------------- big moments (own voice)
// BS.1770 K-weighted momentary loudness per 100 ms, voicing by normalised
// autocorrelation in the 80-400 Hz pitch range. A mark needs a running
// baseline of 8 s of your voiced speech, then >= 500 ms (5 of the last 6
// blocks) at least 9 dB above that baseline and above -32 LUFS, mostly
// voiced; then 30 s of quiet. Explosions, clicks and gunfire are unvoiced.
function kFilter(rate) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196
  let K = Math.tan(Math.PI * f0 / rate)
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416, a0 = 1 + K / Q + K * K
  const pre = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / rate)
  const d = 1 + K / Q + K * K
  return [...pre, 1, -2, 1, 2 * (K * K - 1) / d, (1 - K / Q + K * K) / d]
}
class Moments {
  constructor(delta = 9) {
    this.delta = delta; this.f = kFilter(RATE); this.s = new Float64Array(4)
    this.hop = RATE / 10; this.buf = new Float32Array(this.hop); this.n = 0; this.acc = 0
    this.subs = []; this.recent = []; this.hist = []; this.block = 0; this.until = 0
  }
  voicing(x) {
    let e0 = 0
    for (let i = 0; i < x.length; i++) e0 += x[i] * x[i]
    if (e0 < 1e-7) return 0
    let best = 0
    for (let lag = Math.round(RATE / 400); lag <= Math.round(RATE / 80); lag++) {
      let c = 0, e1 = 0, e2 = 0
      for (let i = 0; i + lag < x.length; i++) { c += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag] }
      const r = c / Math.sqrt(e1 * e2 + 1e-12)
      if (r > best) best = r
    }
    return best
  }
  // Returns the loudness jump in dB when this chunk completes a mark, else 0.
  push(x) {
    const [b0, b1, b2, a1, a2, c0, c1, c2, d1, d2] = this.f, s = this.s
    let fired = 0
    for (let i = 0; i < x.length; i++) {
      const v = x[i]
      const y = b0 * v + s[0]; s[0] = b1 * v - a1 * y + s[1]; s[1] = b2 * v - a2 * y
      const z = c0 * y + s[2]; s[2] = c1 * y - d1 * z + s[3]; s[3] = c2 * y - d2 * z
      this.acc += z * z; this.buf[this.n++] = v
      if (this.n === this.hop) { fired = this.close() || fired; this.n = 0; this.acc = 0 }
    }
    return fired
  }
  close() {
    const k = this.block++
    this.subs.push(this.acc / this.hop); if (this.subs.length > 4) this.subs.shift()
    const mom = -0.691 + 10 * Math.log10(this.subs.reduce((a, b) => a + b, 0) / this.subs.length + 1e-12)
    const voiced = this.voicing(this.buf) > 0.5
    this.recent.push({mom, voiced}); if (this.recent.length > 6) this.recent.shift()
    if (voiced && mom > -55) { this.hist.push(mom); if (this.hist.length > 600) this.hist.shift() }
    if (this.hist.length < 80 || k < this.until) return 0
    const base = [...this.hist].sort((a, b) => a - b)[this.hist.length >> 1]
    const hot = this.recent.filter(b => b.mom >= base + this.delta && b.mom >= -32)
    if (hot.length >= 5 && hot.filter(b => b.voiced).length >= 0.6 * hot.length) {
      this.until = k + 300
      return Math.max(...hot.map(b => b.mom)) - base
    }
    return 0
  }
}

// ---------------------------------------------------------------- speakers
let config = {phrase: false, moments: false, sensitivity: 'medium'}
const speakers = new Map()   // who -> {dec, st, moments, last}
let packets = 0, busyMs = 0, decodeErrors = 0
function speaker(who) {
  let s = speakers.get(who)
  if (!s) {
    const dec = new OpusDecoder({channels: 1, sampleRate: RATE})
    s = {dec, ready: dec.ready, st: null, moments: null, last: 0}
    speakers.set(who, s)
  }
  return s
}
function drop(who) {
  const s = speakers.get(who)
  if (!s) return
  speakers.delete(who)
  for (const sp of Object.values(spot)) { try { s[sp.field]?.free() } catch { /* freed */ } }
  try { s.dec.free() } catch { /* freed */ }
}
// A new wake stream that has already heard LEAD (decoded now, off the next
// transmission's onset; silence completes no keyword).
function warmed(kws) {
  const st = kws.createStream()
  st.acceptWaveform(RATE, LEAD)
  while (kws.isReady(st)) { kws.decode(st); if (kws.getResult(st).keyword) kws.reset(st) }
  return st
}
// AI streams are "a<n>:<clid>" (agent n hearing a peer on its own
// connection): they only ever report that agent's own tags; every other
// stream only "clip that".
function listen(who, s, pcm, m) {
  const agent = /^a(\d+):/.exec(who)?.[1]
  // Clip That's streams: the clip spotter. An agent's stream: wake and stop.
  // The stop stream is continuous (a stream fed only now and then hears
  // much less, and "Nova, | stop" can span two transmissions), so
  // "<name>, stop" completes even when the bare name, a wake word, completed
  // first. The wake stream is fresh per transmission (LEAD). ai-runtime.mjs
  // acts on a stop only while the agent answers and on a wake only while it
  // is quiet.
  for (const sp of agent !== undefined ? [spot.wake, spot.stop] : config.phrase ? [spot.clip] : []) {
    const kws = sp.kws
    if (!kws) continue
    const st = s[sp.field] ??= sp === spot.wake ? warmed(kws) : kws.createStream()
    st.acceptWaveform(RATE, pcm)
    while (kws.isReady(st)) {
      kws.decode(st)
      const r = kws.getResult(st)
      if (r.keyword) {
        const tag = /^ai_(\d+)_(wake|stop)$/.exec(r.keyword)
        if (agent !== undefined ? tag?.[1] === agent : r.keyword === 'clip_that') post({t: 'hit', who, keyword: r.keyword, at: Date.now(), sent: m.sent ?? null, level})
        kws.reset(st)
      }
    }
    // End of a transmission: the next one starts on a fresh, warmed stream.
    if (sp === spot.wake && pcm === TAIL) { st.free(); s[sp.field] = warmed(kws) }
  }
  if (who === 'self' && config.moments && pcm !== TAIL) {
    s.moments ??= new Moments()
    const jump = s.moments.push(pcm)
    if (jump) post({t: 'mark', who, at: Date.now(), jump: Math.round(jump * 10) / 10})
  }
}
const queue = []
let draining = false
async function drain() {
  if (draining) return
  draining = true
  try {
    while (queue.length) {
      const m = queue.shift()
      if (!OpusDecoder) continue
      const s = speaker(m.who)
      await s.ready
      const started = performance.now()
      s.last = Date.now()
      try {
        if (!m.data?.length) listen(m.who, s, TAIL, m)
        else {
          const {channelData, samplesDecoded} = s.dec.decodeFrame(m.data)
          if (samplesDecoded > 0) listen(m.who, s, channelData[0], m)
        }
      } catch { decodeErrors++ }
      busyMs += performance.now() - started
      packets++
    }
  } finally { draining = false }
}
setInterval(() => { const now = Date.now(); for (const [who, s] of speakers) if (now - s.last > IDLE_MS) drop(who) }, 10000).unref?.()

port.on('message', ({data: m}) => {
  if (!m || typeof m !== 'object') return
  switch (m.t) {
    case 'opus': case 'opus-batch':
      // main batches the packets of one event-loop turn ({t:'opus-batch', items}).
      for (const p of m.t === 'opus' ? [m] : Array.isArray(m.items) ? m.items : []) {
        if (!p || typeof p.who !== 'string' || !(p.data instanceof Uint8Array || p.data === null)) continue
        queue.push(p)
      }
      // A backlog means this PC can't keep up: drop the oldest, never grow.
      if (queue.length > 500) queue.splice(0, queue.length - 250)
      void drain()
      break
    case 'end': drop(String(m.who)); break
    case 'config': {
      const ai = Array.isArray(m.ai) ? m.ai.filter(a => Number.isInteger(a?.n) && a.n >= 0 && a.n < 1000).slice(0, 8).map(a => ({n: a.n,
        wake: (Array.isArray(a.wake) ? a.wake : []).filter(p => typeof p === 'string' && p.length <= 64).slice(0, 6),
        stop: (Array.isArray(a.stop) ? a.stop : []).filter(p => typeof p === 'string' && p.length <= 64).slice(0, 6)})) : []
      config = {phrase: m.phrase === true, moments: m.moments === true, sensitivity: LEVELS[m.sensitivity] ? m.sensitivity : 'medium', ai}
      if (sherpa) spotter(config.phrase ? config.sensitivity : null, ai)
      if (!config.moments) for (const s of speakers.values()) s.moments = null
      break
    }
    case 'reset': for (const who of [...speakers.keys()]) if (!m.who || m.who === who) drop(who); break
    case 'stats': {
      const c = process.cpuUsage(), mem = process.memoryUsage()
      post({t: 'stats', loadMs, packets, busyMs: Math.round(busyMs), cpuS: (c.user + c.system) / 1e6, rss: mem.rss,
        speakers: speakers.size, queue: queue.length, decodeErrors, level, phrase: config.phrase, moments: config.moments})
      break
    }
  }
})
const loadMs = Math.round(performance.now() - t0)
if (sherpa && OpusDecoder) post({t: 'ready', loadMs})
