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
// agent's own TeamSpeak connection already received ("a<n>:<clid>" streams).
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
const TAIL = new Float32Array(RATE * 0.4)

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
const AI_SCORE = 1.5, AI_THRESHOLD = 0.25
function aiLines(list) {
  const lines = [], ok = [], failed = []
  for (const a of list) {
    let good = true
    for (const [kind, phrases] of [['wake', a.wake], ['stop', a.stop]]) {
      for (const phrase of phrases ?? []) {
        const spelled = spell(phrase)
        if (!spelled) { good = false; continue }
        for (const s of spelled) lines.push(`${s} :${AI_SCORE} #${AI_THRESHOLD} @ai_${a.n}_${kind}`)
      }
    }
    ;(good ? ok : failed).push(a.n)
  }
  return {lines, ok, failed}
}

// ---------------------------------------------------------------- spotter
let kws = null, spotterKey = null, level = null
function spotter(want, ai = []) {
  const {lines, ok, failed} = aiLines(ai)
  const key = want || lines.length ? JSON.stringify([want, lines]) : null
  if (key === spotterKey && (kws || !key)) return true
  for (const s of speakers.values()) { s.st?.free(); s.st = null }
  try { kws?.free() } catch { /* freed */ }
  kws = null; level = null; spotterKey = null
  if (!key) return true
  const {score, threshold} = LEVELS[want] ?? LEVELS.medium
  const started = performance.now()
  try {
    kws = sherpa.kws.createKws(sherpa.module, {
      featConfig: {samplingRate: RATE, featureDim: 80},
      modelConfig: {transducer: {encoder: MODEL.encoder, decoder: MODEL.decoder, joiner: MODEL.joiner},
        tokens: MODEL.tokens, provider: 'cpu', modelType: '', numThreads: 1, debug: 0, modelingUnit: 'bpe', bpeVocab: ''},
      maxActivePaths: 4, numTrailingBlanks: 1, keywordsScore: score, keywordsThreshold: threshold,
      keywords: [...(want ? [`▁C LI P ▁THAT :${score} #${threshold} @clip_that`] : []), ...lines].join('\n'),
    })
    level = want || 'medium'
    spotterKey = key
    post({t: 'spotter', level, ms: Math.round(performance.now() - started)})
    if (ai.length) post({t: 'ai-keywords', ok, failed})
    return true
  } catch (e) {
    kws = null
    post({t: 'failed', where: 'model', message: String(e?.message ?? e).slice(0, 200)})
    return false
  }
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
  try { s.st?.free() } catch { /* freed */ }
  try { s.dec.free() } catch { /* freed */ }
}
// AI streams are "a<n>:<clid>" (agent n hearing a peer on its own
// connection): they only ever report that agent's own tags; every other
// stream only "clip that".
function listen(who, s, pcm, m) {
  const agent = /^a(\d+):/.exec(who)?.[1]
  if (kws && (agent !== undefined || config.phrase)) {
    s.st ??= kws.createStream()
    s.st.acceptWaveform(RATE, pcm)
    while (kws.isReady(s.st)) {
      kws.decode(s.st)
      const r = kws.getResult(s.st)
      if (r.keyword) {
        const tag = /^ai_(\d+)_(wake|stop)$/.exec(r.keyword)
        if (agent !== undefined ? tag?.[1] === agent : r.keyword === 'clip_that') post({t: 'hit', who, keyword: r.keyword, at: Date.now(), sent: m.sent ?? null, level})
        kws.reset(s.st)
      }
    }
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
