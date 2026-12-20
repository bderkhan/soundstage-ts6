// Soundstage AI audio engine: Opus <-> PCM for AI voice agents, off the UI.
// Runs as the sandboxed preload of a hidden, offline window (ui/ai-audio.html
// runs no script of its own) and works through one MessagePort from main:
// no network, no keys, no node access. WebCodecs (Chromium's libopus, the
// same codec ui/voice.js uses) decodes the speakers an agent may hear into
// s16 PCM at the provider's input rate, and encodes the agent's speech into
// 20 ms Opus frames (64 kbps VBR, fullband: about 160 bytes, far under
// TeamSpeak's 484). Local Assistant speech skips Opus entirely: the same
// resampled, limited 48 kHz frames go to the page as PCM (no transcode).
'use strict'
const {ipcRenderer} = require('electron')

const RATE = 48000, FRAME = 960, BITRATE = 64000
const gcd = (a, b) => b ? gcd(b, a % b) : a

// Speech peak limiter, 48 kHz mono, streaming: 2 ms look-ahead (96 samples
// of delay), instant attack spread over the look-ahead, ~60 ms release, so a
// hot provider voice (0 dBFS TTS + resampler/Opus overshoot) never clips at
// the listener. Ceiling -1 dBFS; quiet speech passes untouched (gain 1).
const CEIL = 0.891, LOOK = 96, RELEASE = Math.exp(-1 / (0.06 * RATE))
class Limiter {
  constructor() { this.delay = new Float32Array(LOOK); this.at = 0; this.gain = 1; this.target = 1; this.hold = 0 }
  process(x) {
    const out = new Float32Array(x.length)
    for (let i = 0; i < x.length; i++) {
      // Gain wanted for the sample entering the look-ahead window; any peak
      // still inside the window keeps the lowest gain held.
      const v = Math.abs(x[i])
      const want = v > CEIL ? CEIL / v : 1
      if (want < this.target) { this.target = want; this.hold = LOOK }
      else if (want < 1) this.hold = LOOK
      else if (this.hold > 0) this.hold--
      else this.target = 1
      // Attack: reach the wanted gain within the look-ahead (linear); release: exponential.
      if (this.target < this.gain) this.gain = Math.max(this.target, this.gain - (1 - this.target) / LOOK)
      else this.gain = 1 - (1 - this.gain) * RELEASE
      const d = this.delay[this.at]
      this.delay[this.at] = x[i]
      this.at = (this.at + 1) % LOOK
      const y = d * this.gain
      out[i] = y > CEIL ? CEIL : y < -CEIL ? -CEIL : y
    }
    return out
  }
  // The samples still inside the look-ahead (end of a reply).
  tail() { const t = new Float32Array(LOOK); for (let i = 0; i < LOOK; i++) { const y = this.delay[(this.at + i) % LOOK] * this.gain; t[i] = y > CEIL ? CEIL : y < -CEIL ? -CEIL : y } this.delay.fill(0); return t }
}

// Streaming rational resampler (polyphase windowed-sinc FIR, Blackman).
// Passband to 0.9 x the lower Nyquist; 48 taps per phase (Blackman, about
// -74 dB sidelobes: no audible imaging in the 12-24 kHz octave at 24 -> 48).
class Resampler {
  constructor(from, to, taps = 48) {
    const g = gcd(from, to)
    this.L = to / g; this.M = from / g; this.T = taps
    this.pass = from === to
    if (this.pass) return
    const L = this.L, N = L * taps, fc = 0.45 * Math.min(from, to) / (from * L)
    this.h = new Float32Array(N)
    for (let n = 0; n < N; n++) {
      const x = n - (N - 1) / 2, w = 0.42 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * n / (N - 1))
      this.h[n] = (x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x)) * w * L
    }
    this.reset()
  }
  reset() { if (!this.pass) { this.hist = new Float32Array(this.T - 1); this.p = 0 } }
  process(x) {
    if (this.pass) return x
    const {L, M, T, h} = this, buf = new Float32Array(T - 1 + x.length)
    buf.set(this.hist); buf.set(x, T - 1)
    const out = []
    let p = this.p
    for (;;) {
      const i = Math.floor(p / L)
      if (i >= x.length) break
      const ph = p - i * L
      let y = 0
      for (let k = 0, at = T - 1 + i; k < T; k++, at--) y += h[ph + k * L] * buf[at]
      out.push(y)
      p += M
    }
    this.p = p - x.length * L
    this.hist = buf.slice(buf.length - (T - 1))
    return Float32Array.from(out)
  }
}
const toFloat = int16 => { const f = new Float32Array(int16.length); for (let i = 0; i < f.length; i++) f[i] = int16[i] / 32768; return f }
const toInt16 = f => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); o[i] = v < 0 ? v * 32768 : v * 32767 } return o }

let port = null
const agents = new Map()   // agent -> {rateIn, decoders: Map, enc, gen}
const post = (message, quiet) => { try { port?.postMessage(message) } catch { if (!quiet) throw Error('port') } }

function decoderFor(a, agent, key) {
  let d = a.decoders.get(key)
  if (d) return d
  // seqs: decode timestamp -> packet number, so each frame keeps its place in time.
  d = {res: new Resampler(RATE, a.rateIn), held: new Map(), timer: 0, ts: 0, at: 0, seqs: new Map()}
  d.codec = new AudioDecoder({
    output: frame => {
      try {
        // By 20 ms frame index: the decoder hands timestamps back rounded (279999 for 280000).
        const at = Math.round(frame.timestamp / 20000), seq = d.seqs.get(at)
        d.seqs.delete(at)
        const f = new Float32Array(frame.numberOfFrames)
        frame.copyTo(f, {planeIndex: 0, format: 'f32-planar'})
        const pcm = toInt16(d.res.process(f))
        let sum = 0
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i]
        if (pcm.length) post({k: 'pcm', agent, key, pcm, rms: Math.sqrt(sum / Math.max(1, f.length)), seq}, true)
      } finally { frame.close() }
    },
    error: e => { if (a.decoders.get(key) === d) a.decoders.delete(key); post({k: 'error', agent, what: `decode ${String(e?.name ?? '').slice(0, 40)}`}, true) },
  })
  d.codec.configure({codec: 'opus', sampleRate: RATE, numberOfChannels: 1})
  a.decoders.set(key, d)
  if (a.decoders.size > 16) { const [old] = a.decoders.keys(); dropDecoder(a, old) }
  return d
}
function dropDecoder(a, key) { const d = a.decoders.get(key); if (d) { a.decoders.delete(key); clearTimeout(d.timer); try { d.codec.close() } catch {} } }
// What the agent hears is decoded in sequence order: a packet that arrives
// before its predecessor waits up to 40 ms for it (UDP and the server can
// swap close packets); repeats and stale packets are dropped; a lost one is
// skipped once the wait is over. Timestamps are monotonic per decoder.
function inOrder(a, key, d, seq, data) {
  const now = performance.now()
  if (d.expect === undefined || now - d.at > 500) { flushHeld(a, key, d, true); d.expect = seq }
  d.at = now
  const ahead = (seq - d.expect) & 0xffff
  if (ahead > 0x7fff) return
  if (ahead > 25) { flushHeld(a, key, d, true); d.expect = seq }
  else if (ahead > 0) { d.held.set(seq, data); d.timer ||= setTimeout(() => { d.timer = 0; if (a.decoders.get(key) === d) flushHeld(a, key, d, true) }, 40); return }
  decodeOne(a, key, d, data, seq)
  d.expect = (seq + 1) & 0xffff
  flushHeld(a, key, d, false)
}
function flushHeld(a, key, d, skip) {
  for (;;) {
    while (d.held.has(d.expect)) { const data = d.held.get(d.expect); d.held.delete(d.expect); decodeOne(a, key, d, data, d.expect); d.expect = (d.expect + 1) & 0xffff }
    if (!d.held.size || !skip) break
    let next = null, gap = Infinity
    for (const s of d.held.keys()) { const g = (s - d.expect) & 0xffff; if (g < gap) { gap = g; next = s } }
    d.expect = next
  }
  if (!d.held.size && d.timer) { clearTimeout(d.timer); d.timer = 0 }
}
function decodeOne(a, key, d, data, seq) {
  if (!data.length || a.decoders.get(key) !== d) return
  d.seqs.set((d.ts += 20000) / 20000, seq)
  if (d.seqs.size > 64) d.seqs.delete(d.seqs.keys().next().value)
  try { d.codec.decode(new EncodedAudioChunk({type: 'key', timestamp: d.ts, data})) } catch { dropDecoder(a, key) }
}

// Fullband speech: 'audio' keeps the whole band (no voip high-pass/emphasis),
// VBR spends bits where the voice needs them. Older Chromium without the
// extra Opus fields falls back to the plain config.
const OPUS = {frameDuration: 20000, complexity: 10, application: 'audio', signal: 'voice', usedtx: false}
function makeEncoder(a, agent) {
  const gen = a.gen
  // The speech's own level per frame, in encode order (echo checks in main).
  const levels = a.levels = []
  a.res = new Resampler(a.rateOut, RATE); a.resRate = a.rateOut; a.lim = new Limiter(); a.partial = new Float32Array(0); a.ts = 0
  if (a.local) { a.enc = null; return }
  const enc = new AudioEncoder({
    output: chunk => { const frame = new Uint8Array(chunk.byteLength); chunk.copyTo(frame); post({k: 'opus', agent, frame, gen, rms: levels.shift() ?? 0}, true) },
    error: e => post({k: 'error', agent, what: `encode ${String(e?.name ?? '').slice(0, 40)}`}, true),
  })
  const base = {codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: BITRATE, bitrateMode: 'variable'}
  try { enc.configure({...base, opus: OPUS}) } catch { enc.configure({...base, opus: {frameDuration: 20000, complexity: 10}}) }
  a.enc = enc
}
const rmsOf = f => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return Math.sqrt(s / Math.max(1, f.length)) }
// 48 kHz float speech -> limiter -> whole 20 ms frames: Opus for the
// companion, PCM for the Local Assistant page.
function encodeFrames(a, agent, f48, gen) {
  const lim = a.lim.process(f48)
  const all = new Float32Array(a.partial.length + lim.length)
  all.set(a.partial); all.set(lim, a.partial.length)
  let off = 0
  for (; off + FRAME <= all.length; off += FRAME) {
    const pcm = all.slice(off, off + FRAME)
    if (!a.enc) { post({k: 'pcm48', agent, pcm, gen, rms: rmsOf(pcm)}, true); continue }
    a.levels.push(rmsOf(pcm))
    const data = new AudioData({format: 'f32', sampleRate: RATE, numberOfFrames: FRAME, numberOfChannels: 1, timestamp: a.ts, data: pcm})
    a.ts += 20000
    a.enc.encode(data); data.close()
  }
  a.partial = all.slice(off)
}
// Provider PCM of any rate: a rate change (Gemini, ElevenLabs, WAV clips)
// gets its own resampler at once, never the previous chunk's rate.
function speak(a, agent, pcm, rate, gen) {
  const r = Number.isInteger(rate) && rate >= 8000 && rate <= 192000 ? rate : a.rateOut
  if (r !== a.resRate) { a.res = new Resampler(r, RATE); a.resRate = r }
  encodeFrames(a, agent, a.res.process(toFloat(pcm)), gen)
}

async function onMessage({data: m}) {
  const a = agents.get(m?.agent)
  switch (m?.k) {
    case 'cfg': {
      const old = agents.get(m.agent)
      if (old) close(m.agent)
      const n = {rateIn: m.rateIn, rateOut: m.rateOut, local: !!m.local, decoders: new Map(), gen: 0}
      agents.set(m.agent, n)
      makeEncoder(n, m.agent)
      post({k: 'cfgd', agent: m.agent})
      break
    }
    // Input rate changes drop the decoders (their resamplers); the output
    // rate is only the default now: every chunk carries its own rate.
    case 'rates': if (a) { if (m.rateIn !== a.rateIn) { a.rateIn = m.rateIn; for (const key of [...a.decoders.keys()]) dropDecoder(a, key) } a.rateOut = m.rateOut } break
    // Companion <-> Local Assistant: Opus or page PCM from the next reply on.
    case 'local': if (a && a.local !== !!m.local) { a.local = !!m.local; try { a.enc?.close() } catch {} makeEncoder(a, m.agent) } break
    case 'dec': {
      if (!a || !(m.data instanceof Uint8Array)) break
      const d = decoderFor(a, m.agent, m.key)
      inOrder(a, m.key, d, m.seq & 0xffff, m.data)
      break
    }
    case 'drop': if (a) dropDecoder(a, m.key); break
    case 'enc': if (a && m.pcm instanceof Int16Array && m.gen === a.gen && m.pcm.length) speak(a, m.agent, m.pcm, m.rate, a.gen); break
    case 'end': {
      if (!a || m.gen !== a.gen) break
      const gen = a.gen
      // The limiter's look-ahead, then silence to the frame edge (and the
      // resampler's own delay is part of that pad).
      const t = a.lim.tail(), pad = FRAME - ((a.partial.length + t.length) % FRAME)
      const rest = new Float32Array(a.partial.length + t.length + (pad === FRAME ? 0 : pad))
      rest.set(a.partial); rest.set(t, a.partial.length)
      a.partial = new Float32Array(0)
      // A new reply's resampler starts clean (no ringing from this one);
      // reset now, before the await, so a reply queued meanwhile keeps it.
      a.res = new Resampler(a.resRate, RATE)
      for (let off = 0; off + FRAME <= rest.length; off += FRAME) {
        const pcm = rest.slice(off, off + FRAME)
        if (!a.enc) { post({k: 'pcm48', agent: m.agent, pcm, gen, rms: rmsOf(pcm)}, true); continue }
        a.levels.push(rmsOf(pcm))
        const data = new AudioData({format: 'f32', sampleRate: RATE, numberOfFrames: FRAME, numberOfChannels: 1, timestamp: a.ts, data: pcm})
        a.ts += 20000
        a.enc.encode(data); data.close()
      }
      if (a.enc) try { await a.enc.flush() } catch {}
      if (gen === a.gen) post({k: 'ended', agent: m.agent, gen}, true)
      break
    }
    case 'flush': {
      // Barge-in: everything queued for the agent's current reply is dropped.
      if (!a) break
      a.gen = m.gen
      try { a.enc.close() } catch {}
      makeEncoder(a, m.agent)
      break
    }
    case 'close': close(m.agent); break
    case 'ping': post({k: 'pong', t: m.t, webcodecs: typeof AudioEncoder === 'function' && typeof AudioDecoder === 'function'}); break
  }
}
function close(agent) {
  const a = agents.get(agent)
  if (!a) return
  agents.delete(agent)
  for (const key of [...a.decoders.keys()]) dropDecoder(a, key)
  try { a.enc.close() } catch {}
}

ipcRenderer.once('ai-audio-port', event => {
  port = event.ports[0]
  port.onmessage = message => { onMessage(message).catch(() => post({k: 'error', agent: message.data?.agent, what: 'bridge'}, true)) }
  port.start?.()
  post({k: 'ready', webcodecs: typeof AudioEncoder === 'function' && typeof AudioDecoder === 'function'}, true)
})
