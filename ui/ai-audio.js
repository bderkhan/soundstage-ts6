// Soundstage AI audio engine: Opus <-> PCM for AI voice agents, off the UI.
// Runs as the sandboxed preload of a hidden, offline window (ui/ai-audio.html
// runs no script of its own) and works through one MessagePort from main:
// no network, no keys, no node access. WebCodecs (Chromium's libopus, the
// same codec ui/voice.js uses) decodes the speakers an agent may hear into
// s16 PCM at the provider's input rate, and encodes the agent's speech into
// 20 ms CBR Opus frames (48 kbps = 120 bytes, far under TeamSpeak's 484).
'use strict'
const {ipcRenderer} = require('electron')

const RATE = 48000, FRAME = 960, BITRATE = 48000
const gcd = (a, b) => b ? gcd(b, a % b) : a

// Streaming rational resampler (polyphase windowed-sinc FIR, Blackman).
// Passband to 0.9 x the lower Nyquist; 32 taps per phase.
class Resampler {
  constructor(from, to, taps = 32) {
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
  d = {last: null, res: new Resampler(RATE, a.rateIn)}
  d.codec = new AudioDecoder({
    output: frame => {
      try {
        const f = new Float32Array(frame.numberOfFrames)
        frame.copyTo(f, {planeIndex: 0, format: 'f32-planar'})
        const pcm = toInt16(d.res.process(f))
        let sum = 0
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i]
        if (pcm.length) post({k: 'pcm', agent, key, pcm, rms: Math.sqrt(sum / Math.max(1, f.length))}, true)
      } finally { frame.close() }
    },
    error: e => { if (a.decoders.get(key) === d) a.decoders.delete(key); post({k: 'error', agent, what: `decode ${String(e?.name ?? '').slice(0, 40)}`}, true) },
  })
  d.codec.configure({codec: 'opus', sampleRate: RATE, numberOfChannels: 1})
  a.decoders.set(key, d)
  if (a.decoders.size > 16) { const [old] = a.decoders.keys(); dropDecoder(a, old) }
  return d
}
function dropDecoder(a, key) { const d = a.decoders.get(key); if (d) { a.decoders.delete(key); try { d.codec.close() } catch {} } }

function makeEncoder(a, agent) {
  const gen = a.gen
  const enc = new AudioEncoder({
    output: chunk => { const frame = new Uint8Array(chunk.byteLength); chunk.copyTo(frame); post({k: 'opus', agent, frame, gen}, true) },
    error: e => post({k: 'error', agent, what: `encode ${String(e?.name ?? '').slice(0, 40)}`}, true),
  })
  enc.configure({codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: BITRATE, bitrateMode: 'constant', opus: {frameDuration: 20000, complexity: 9}})
  a.enc = enc; a.res = new Resampler(a.rateOut, RATE); a.partial = new Float32Array(0); a.ts = 0
}
function encodeFrames(a, f48) {
  const all = new Float32Array(a.partial.length + f48.length)
  all.set(a.partial); all.set(f48, a.partial.length)
  let off = 0
  for (; off + FRAME <= all.length; off += FRAME) {
    const data = new AudioData({format: 'f32', sampleRate: RATE, numberOfFrames: FRAME, numberOfChannels: 1, timestamp: a.ts, data: all.slice(off, off + FRAME)})
    a.ts += 20000
    a.enc.encode(data); data.close()
  }
  a.partial = all.slice(off)
}

async function onMessage({data: m}) {
  const a = agents.get(m?.agent)
  switch (m?.k) {
    case 'cfg': {
      const old = agents.get(m.agent)
      if (old) close(m.agent)
      const n = {rateIn: m.rateIn, rateOut: m.rateOut, decoders: new Map(), gen: 0}
      agents.set(m.agent, n)
      makeEncoder(n, m.agent)
      post({k: 'cfgd', agent: m.agent})
      break
    }
    case 'rates': if (a) { a.rateIn = m.rateIn; for (const key of [...a.decoders.keys()]) dropDecoder(a, key); if (m.rateOut !== a.rateOut) { a.rateOut = m.rateOut; a.res = new Resampler(a.rateOut, RATE) } } break
    case 'dec': {
      if (!a || !(m.data instanceof Uint8Array)) break
      const d = decoderFor(a, m.agent, m.key)
      // Late or repeated packets (signed 16-bit seq difference) are dropped.
      if (d.last !== null && ((m.seq - d.last) << 16 >> 16) <= 0) break
      d.last = m.seq
      if (!m.data.length) break
      try { d.codec.decode(new EncodedAudioChunk({type: 'key', timestamp: (m.seq & 0xffff) * 20000, data: m.data})) } catch { dropDecoder(a, m.key) }
      break
    }
    case 'drop': if (a) dropDecoder(a, m.key); break
    case 'enc': if (a && m.pcm instanceof Int16Array && m.gen === a.gen) encodeFrames(a, a.res.process(toFloat(m.pcm))); break
    case 'end': {
      if (!a || m.gen !== a.gen) break
      if (a.partial.length) encodeFrames(a, new Float32Array(FRAME - a.partial.length))
      const gen = a.gen
      try { await a.enc.flush() } catch {}
      post({k: 'ended', agent: m.agent, gen}, true)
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
