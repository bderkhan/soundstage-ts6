// Clip That replay buffer (module worker, owned by ui/clip-that.js).
//
// Everything here lives in this worker's memory and nowhere else: encoded
// Opus packets and encoded video GOPs in two rings, bounded by time (the
// chosen length) and by bytes (the memory limit). Nothing is written to
// disk, OPFS or IndexedDB while buffering. The oldest GOP (and the audio
// before the first kept GOP) rolls off first. A save copies packets out of
// the ring into Mediabunny (no video re-encode) and streams the file to the
// page in parts of at most 4 MB, each acknowledged before the next.
//
// Sources arrive as transferred ReadableStreams from MediaStreamTrackProcessor:
//   audio: the voice mix bus plus your transmitted microphone (ui/voice.js
//          txTap), a passive tap: nothing is added to the send or play path.
//   video: a clone of the stream you watch, or of your own game/screen.
// Timestamps are moved onto this worker's clock (first-frame offset per
// source), so audio and video line up and "now" is performance.now().
//
// Big moments (Mark big moments, design-voice-trigger-027 P2 b): a mark keeps
// REFERENCES to the packets and GOPs from 0:25 before it to 0:05 after it, so
// they stay in memory after the ring rolls past them (no copy, no disk). Up
// to 5, oldest dropped first. Bytes that only a moment still holds count
// toward the memory limit; a wipe (channel change), audio-stop or stop drops
// every moment with the ring.
//
// Messages in:  start, video, video-stop, config, cap, wipe, stats, save, ack, stop,
//               mark, moment-drop, moments-clear
// Messages out: started, error, stats, wiped, chunk, progress, saved, save-error, stopped,
//               moments
const MB_URL = './vendor/mediabunny/mediabunny.min.mjs'
globalThis[Symbol.for('mediabunny:workerUrl')] = new URL('./vendor/mediabunny/mediabunny.worker.js', import.meta.url).href
globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')] = new URL('./vendor/mediabunny/mediabunny-aac-encoder.worker.js', import.meta.url).href

const PART = 4 * 1024 * 1024
const GOP_US = 1e6
const nowUs = () => performance.now() * 1000

let cfg = { seconds: 30, cap: 1024 * 1024 * 1024, effCap: Infinity }
let guardUntil = 0
let generation = 0
let audio = null, video = null
const peaks = new Map()  // second index (worker clock) -> peak 0..1
const rate = []          // [arrival µs, bytes] of the last 30 s, for the projection
let stopped = false
let errorCount = 0
let saving = 0
const acks = new Map()

const BEFORE_US = 25e6, AFTER_US = 5e6, MOMENTS_MAX = 5
let moments = []         // {id, at, wall, audio:Set, gops:Set, decoderConfig, peaks, done, timer, finished}
let heldOut = 0          // bytes held only by moments (already gone from the ring)

function post(msg, transfer) { self.postMessage(msg, transfer ?? []) }
function fail(where, error) { errorCount++; post({ t: 'error', where, message: String(error?.message ?? error).slice(0, 200) }) }

// ---------------------------------------------------------------- audio
function newAudio() {
  return { enc: null, chunks: [], head: 0, bytes: 0, offset: null, decoderConfig: null, reader: null, gen: 0 }
}
// Opus at the voice graph's own rate and channel count (the encoder resamples
// to 48 kHz itself); made on the first frame and again after a wipe, a
// failure (at most once a second) or a jump in the track's timestamps. Each
// encoder keeps the clock offset it was made with, so its packets land on
// this worker's clock even if the track's time base changes later.
function audioEncoder(a, sampleRate, numberOfChannels) {
  a.encAt = performance.now()
  a.format = `${sampleRate}/${numberOfChannels}`
  const offset = a.offset
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (audio !== a || stopped || a.enc !== enc) return
      if (meta?.decoderConfig) a.decoderConfig = copyConfig(meta.decoderConfig)
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      const ts = chunk.timestamp + offset
      if (ts < guardUntil) return
      a.chunks.push({ ts, dur: chunk.duration ?? 20000, data })
      a.bytes += data.byteLength
      measure(data.byteLength)
      evict()
    },
    error: e => fail('audio', e),
  })
  enc.configure({ codec: 'opus', sampleRate, numberOfChannels, bitrate: 96000, opus: { frameDuration: 20000 } })
  return enc
}
function ensureEncoder(a, data, rebased) {
  const format = `${data.sampleRate}/${data.numberOfChannels}`
  if (!rebased && a.enc?.state === 'configured' && a.format === format) return true
  if (!rebased && a.enc && a.format === format && performance.now() - (a.encAt ?? 0) < 1000) return false
  try { a.enc?.close() } catch { /* closed */ }
  a.enc = null
  try { a.enc = audioEncoder(a, data.sampleRate, data.numberOfChannels) } catch (e) { fail('audio', e); a.enc = { state: 'closed' }; a.format = format; return false }
  return a.enc.state === 'configured'
}
const SCALE = { f32: 1, 'f32-planar': 1, s16: 1 / 32768, 's16-planar': 1 / 32768, s32: 1 / 2147483648, 's32-planar': 1 / 2147483648 }
function peakOf(data, a) {
  const size = data.allocationSize({ planeIndex: 0 })
  if (!a.scratch || a.scratch.byteLength < size) a.scratch = new ArrayBuffer(size)
  data.copyTo(a.scratch, { planeIndex: 0 })
  const f = data.format, scale = SCALE[f]
  const view = f?.startsWith('f32') ? new Float32Array(a.scratch, 0, size >> 2) : f?.startsWith('s16') ? new Int16Array(a.scratch, 0, size >> 1)
    : f?.startsWith('s32') ? new Int32Array(a.scratch, 0, size >> 2) : new Uint8Array(a.scratch, 0, size)
  let p = 0
  if (scale === undefined) { for (const v of view) p = Math.max(p, Math.abs(v - 128) / 128) } else for (let i = 0; i < view.length; i++) { const v = Math.abs(view[i]); if (v > p) p = v }
  return scale === undefined ? p : p * scale
}
async function pumpAudio(readable) {
  const a = audio, reader = a.reader = readable.getReader()
  for (;;) {
    let r
    try { r = await reader.read() } catch { break }
    if (r.done || audio !== a || stopped) { r.value?.close(); break }
    const data = r.value, arrival = nowUs()
    try {
      a.rateSeen = data.sampleRate
      if (arrival < guardUntil) continue
      // Anchor the track's timestamps to this worker's clock; re-anchor (with
      // a new encoder) if they jump by more than a second.
      let rebased = false
      if (a.offset === null || Math.abs(data.timestamp + a.offset - arrival) > 1e6) { a.offset = arrival - data.timestamp; rebased = true; a.rebases = (a.rebases ?? 0) + 1 }
      // Per-second peak for the fill meter, read in the frame's own sample
      // format (plane 0: the first channel, or all of them interleaved).
      const p = peakOf(data, a)
      const sec = Math.floor((data.timestamp + a.offset) / 1e6)
      if (p > (peaks.get(sec) ?? 0)) peaks.set(sec, p)
      // An encoder that failed (or was closed under us) is replaced, never left silent.
      if (ensureEncoder(a, data, rebased)) { a.enc.encode(data); a.frames = (a.frames ?? 0) + 1 }
    } catch (e) { fail('audio', e) } finally { data.close() }
  }
}

// ---------------------------------------------------------------- video
function newVideo(spec) {
  return { spec, enc: null, gops: [], bytes: 0, offset: null, config: null, reader: null, src: null, nextAt: 0, lastKey: -Infinity,
    forceKey: true, dropped: 0, frames: 0, w: 0, h: 0, encodedW: 0, encodedH: 0, error: null }
}
// Fit the source into the quality's box, keeping its shape (even sizes).
function fit(w, h, spec) {
  const scale = Math.min(1, spec.width / w, spec.height / h)
  const even = v => Math.max(2, Math.round(v * scale / 2) * 2)
  return [even(w), even(h)]
}
async function configureVideo(v, w, h) {
  const [ew, eh] = fit(w, h, v.spec)
  if (v.enc) { try { v.enc.close() } catch { /* closed */ } }
  const s = v.spec, config = {
    codec: s.codec, width: ew, height: eh, bitrate: s.bitrate, framerate: s.fps, hardwareAcceleration: s.hw,
    latencyMode: 'realtime', bitrateMode: 'variable', ...(s.extra ?? {}),
  }
  const ok = await VideoEncoder.isConfigSupported(config).then(r => r.supported).catch(() => false)
  if (!ok) throw new Error(`${s.label} can't encode ${ew}x${eh} here`)
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (video !== v || stopped) return
      if (meta?.decoderConfig) v.config = copyConfig(meta.decoderConfig)
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      const ts = chunk.timestamp
      if (ts < guardUntil) return
      if (chunk.type === 'key') v.gops.push({ start: ts, chunks: [], bytes: 0, config: v.config, w: v.encodedW, h: v.encodedH })
      const gop = v.gops.at(-1)
      if (!gop) return  // deltas before the first keyframe are useless
      gop.chunks.push({ ts, key: chunk.type === 'key', data })
      gop.bytes += data.byteLength
      v.bytes += data.byteLength
      measure(data.byteLength)
      evict()
    },
    error: e => { v.error = String(e?.message ?? e); fail('video', e) },
  })
  enc.configure(config)
  v.enc = enc; v.w = w; v.h = h; v.encodedW = ew; v.encodedH = eh; v.forceKey = true; v.config = null
}
async function pumpVideo(v, readable) {
  const reader = v.reader = readable.getReader()
  const step = 1e6 / v.spec.fps
  for (;;) {
    let r
    try { r = await reader.read() } catch { break }
    if (r.done || video !== v || stopped) { r.value?.close(); break }
    const frame = r.value, arrival = nowUs()
    try {
      if (arrival < guardUntil) continue
      if (v.offset === null) v.offset = arrival - frame.timestamp
      const ts = frame.timestamp + v.offset
      // Frame-rate cap (the game may run far above the chosen rate).
      if (ts < v.nextAt - step * 0.25) continue
      v.nextAt = Math.max(v.nextAt + step, ts)
      const w = frame.displayWidth, h = frame.displayHeight
      if (!v.enc || v.enc.state === 'closed' || w !== v.w || h !== v.h) await configureVideo(v, w, h)
      // Keep up in real time: a busy encoder drops a frame, never queues seconds.
      if (v.enc.encodeQueueSize > 3) { v.dropped++; continue }
      const key = v.forceKey || ts - v.lastKey >= GOP_US
      const stamped = new VideoFrame(frame, { timestamp: Math.round(ts) })
      try { v.enc.encode(stamped, { keyFrame: key }) } finally { stamped.close() }
      v.frames++
      if (key) { v.lastKey = ts; v.forceKey = false }
    } catch (e) { v.error = String(e?.message ?? e); fail('video', e); break } finally { frame.close() }
  }
}
function stopVideo() {
  const v = video
  video = null
  if (!v) return
  try { v.reader?.cancel().catch(() => {}) } catch { /* gone */ }
  try { v.enc?.close() } catch { /* closed */ }
  for (const g of v.gops) leftRing(g, g.bytes)
  v.gops.length = 0
}

// ---------------------------------------------------------------- ring
function copyConfig(c) {
  const out = { ...c }
  if (c.description) out.description = new Uint8Array(ArrayBuffer.isView(c.description) ? c.description.buffer.slice(c.description.byteOffset, c.description.byteOffset + c.description.byteLength) : c.description.slice(0))
  return out
}
function measure(bytes) {
  const t = nowUs()
  rate.push([t, bytes])
  while (rate.length && rate[0][0] < t - 30e6) rate.shift()
}
const total = () => (audio?.bytes ?? 0) + (video?.bytes ?? 0)
// Everything Clip That keeps in memory: the ring plus what only moments hold.
const used = () => total() + heldOut
// A packet or GOP leaving the ring stays in memory while a moment holds it.
function leftRing(item, bytes) { if (item.hold > 0 && !item.out) { item.out = true; heldOut += bytes } }
function dropGop() {
  const g = video.gops.shift()
  video.bytes -= g.bytes
  leftRing(g, g.bytes)
}
function dropAudioBefore(ts) {
  const a = audio
  if (!a) return
  while (a.head < a.chunks.length && a.chunks[a.head].ts < ts) { const c = a.chunks[a.head]; a.bytes -= c.data.byteLength; leftRing(c, c.data.byteLength); a.chunks[a.head] = null; a.head++ }
  if (a.head > 4096 && a.head * 2 > a.chunks.length) { a.chunks = a.chunks.slice(a.head); a.head = 0 }
}
// Keep exactly what a clip of the chosen length needs, within the byte cap
// (held moments included; if they alone take half the limit, the oldest goes).
function evict() {
  const keepFrom = nowUs() - cfg.seconds * 1e6
  const cap = Math.min(cfg.cap, cfg.effCap)
  while (moments.length && heldOut > cap / 2) release(moments[0], 'memory')
  if (video) {
    // A GOP goes only once the next one still reaches back far enough.
    while (video.gops.length > 1 && video.gops[1].start <= keepFrom) dropGop()
    while (used() > cap && video.gops.length > 1) dropGop()
    if (used() > cap && video.gops.length === 1 && video.gops[0].bytes > cap) dropGop()
    const first = video.gops[0]?.start
    dropAudioBefore(first !== undefined ? Math.min(first, keepFrom) : keepFrom)
  } else dropAudioBefore(keepFrom)
  if (audio) while (used() > cap && audio.head < audio.chunks.length) dropAudioBefore(audio.chunks[audio.head].ts + 1)
  const oldest = Math.min(keepFrom, ...moments.map(m => m.at - BEFORE_US))
  for (const k of peaks.keys()) if (k < Math.floor(oldest / 1e6) - 1) peaks.delete(k)
}

// ---------------------------------------------------------------- moments
function hold(m, from, to) {
  if (audio) {
    for (let i = audio.head; i < audio.chunks.length; i++) {
      const c = audio.chunks[i]
      if (c && c.ts >= from && c.ts <= to && !m.audio.has(c)) { m.audio.add(c); c.hold = (c.hold ?? 0) + 1 }
    }
    m.decoderConfig ??= audio.decoderConfig
  }
  if (video) {
    const gops = video.gops
    for (let i = 0; i < gops.length; i++) {
      const g = gops[i], end = gops[i + 1]?.start ?? Infinity
      if (g.start <= to && end > from && !m.gops.has(g)) { m.gops.add(g); g.hold = (g.hold ?? 0) + 1 }
    }
    if (m.gops.size) m.spec ??= video.spec
  }
  for (let s = Math.floor(from / 1e6); s <= Math.floor(to / 1e6); s++) if (peaks.has(s)) m.peaks.set(s, peaks.get(s))
}
function unhold(item, bytes) {
  item.hold--
  if (item.hold <= 0) { item.hold = 0; if (item.out) { item.out = false; heldOut -= bytes } }
}
function release(m, why = 'dropped') {
  const i = moments.indexOf(m)
  if (i < 0) return
  moments.splice(i, 1)
  clearTimeout(m.timer)
  for (const c of m.audio) unhold(c, c.data.byteLength)
  for (const g of m.gops) unhold(g, g.bytes)
  m.audio.clear(); m.gops.clear()
  m.finished?.resolve()
  if (heldOut < 0) heldOut = 0
  postMoments(why)
}
function clearMoments(why) {
  for (const m of [...moments]) release(m, why)
  heldOut = 0
}
function momentBytes(m) { let n = 0; for (const c of m.audio) n += c.data.byteLength; for (const g of m.gops) n += g.bytes; return n }
function postMoments(why) {
  post({ t: 'moments', why: why ?? null, held: heldOut, list: moments.map(m => {
    const first = Math.floor((m.at - BEFORE_US) / 1e6), list = []
    for (let s = first; s < first + 30; s++) list.push(+(m.peaks.get(s) ?? -1).toFixed(3))
    const ts = [...m.audio].map(c => c.ts).concat([...m.gops].map(g => g.start))
    const reach = ts.length ? Math.max(0, Math.min(25, (m.at - Math.min(...ts)) / 1e6)) : 0
    return { id: m.id, wall: m.wall, done: m.done, bytes: momentBytes(m), video: m.gops.size > 0, before: reach, peaks: list }
  }) })
}
function mark({ id, wall }) {
  if (typeof id !== 'string' || stopped) return
  const at = nowUs()
  const m = { id, at, wall: Number(wall) || Date.now(), audio: new Set(), gops: new Set(), decoderConfig: null, peaks: new Map(), done: false, timer: 0 }
  let done
  m.finished = { promise: new Promise(r => { done = r }), resolve: () => done() }
  hold(m, at - BEFORE_US, at)
  moments.push(m)
  while (moments.length > MOMENTS_MAX) release(moments[0], 'full')
  m.timer = setTimeout(() => {
    if (!moments.includes(m)) return
    hold(m, at, at + AFTER_US)
    m.done = true
    m.finished.resolve()
    postMoments('done')
  }, AFTER_US / 1000 + 250)
  evict()
  postMoments('marked')
}
setInterval(() => { if (!stopped) evict() }, 500)

// Channel change: nothing heard before it may be saved after it. Frames
// already on their way (jitter buffers, the track's own queue) arrive within
// the guard and are dropped; encoders restart so no queued input survives.
function wipe(guardMs) {
  const t0 = performance.now()
  clearMoments('wiped')
  guardUntil = nowUs() + Math.max(0, guardMs) * 1000
  peaks.clear(); rate.length = 0
  if (audio) {
    audio.chunks = []; audio.head = 0; audio.bytes = 0
    // A fresh encoder: nothing queued in the old one can come out after this
    // (and anything that did would be older than the guard anyway).
    try { audio.enc?.close() } catch { /* closed */ }
    audio.enc = null; audio.format = null; audio.offset = null
  }
  if (video) {
    video.gops = []; video.bytes = 0; video.forceKey = true; video.nextAt = 0
    try { video.enc?.reset() } catch { /* closed */ }
    try { video.enc?.close() } catch { /* closed */ }
    video.enc = null  // reconfigured by the next frame
  }
  return { bytes: total(), ms: performance.now() - t0 }
}

function reach() {
  const t = nowUs()
  const first = video?.gops[0]?.start ?? (audio && audio.head < audio.chunks.length ? audio.chunks[audio.head].ts : null)
  return first === null || first === undefined ? 0 : Math.max(0, Math.min(cfg.seconds, (t - first) / 1e6))
}
function stats(withPeaks) {
  const t = nowUs(), span = rate.length ? (t - rate[0][0]) / 1e6 : 0
  const bytes30 = rate.reduce((n, r) => n + r[1], 0)
  const out = { t: 'stats', bytes: used(), held: heldOut, moments: moments.length, audioBytes: audio?.bytes ?? 0, videoBytes: video?.bytes ?? 0, reach: reach(), seconds: cfg.seconds,
    cap: cfg.cap, effCap: Number.isFinite(cfg.effCap) ? cfg.effCap : null, rate: span >= 2 ? bytes30 / span : null, rateSpan: span,
    gops: video?.gops.length ?? 0, audioPackets: audio ? audio.chunks.length - audio.head : 0, audioIn: audio?.frames ?? 0, audioRate: audio?.rateSeen ?? null, audioRebases: audio?.rebases ?? 0, errors: errorCount, saving,
    video: video ? { label: video.spec.label, where: video.spec.where, w: video.encodedW, h: video.encodedH, fps: video.spec.fps, frames: video.frames, dropped: video.dropped, error: video.error } : null }
  if (withPeaks) {
    const now = Math.floor(t / 1e6), list = []
    for (let s = now - cfg.seconds + 1; s <= now; s++) list.push(+(peaks.get(s) ?? -1).toFixed(3))
    out.peaks = list
  }
  return out
}

// ---------------------------------------------------------------- save
let MB = null
async function mediabunny() {
  MB ??= await import(MB_URL)
  return MB
}
const MB_CODEC = { hevc: 'hevc', av1: 'av1', avc: 'avc', vp9: 'vp9' }
// The packets a save uses: the last `seconds` of the ring, or one held moment
// (0:25 before its mark to 0:05 after; waits for the 0:05 if needed).
async function source(seconds, momentId) {
  if (!momentId) {
    const end = nowUs()
    return { end, from: end - seconds * 1e6, gops: video?.gops ?? [], aChunks: audio ? audio.chunks.slice(audio.head) : [], decoderConfig: audio?.decoderConfig, spec: video?.spec }
  }
  const m = moments.find(x => x.id === momentId)
  if (m && !m.done) await m.finished.promise
  if (!m || !moments.includes(m)) throw new Error('This moment is no longer in memory.')
  return { end: m.at + AFTER_US, from: m.at - BEFORE_US, gops: [...m.gops].sort((x, y) => x.start - y.start), aChunks: [...m.audio].sort((x, y) => x.ts - y.ts),
    decoderConfig: m.decoderConfig ?? audio?.decoderConfig, spec: m.spec ?? video?.spec }
}
async function save({ id, seconds, moment }) {
  saving++
  try {
    const mb = await mediabunny()
    // A snapshot of references: the ring keeps rolling while this muxes.
    const src = await source(seconds, typeof moment === 'string' ? moment : null)
    const { end, from } = src
    let gops = [], t0
    if (src.gops.length) {
      const last = src.gops.at(-1).config
      gops = src.gops.filter(g => g.config === last && g.config && g.chunks.length)
      let i = -1
      for (let k = 0; k < gops.length; k++) if (gops[k].start <= from) i = k
      gops = gops.slice(Math.max(0, i))
    }
    const a = { decoderConfig: src.decoderConfig }
    const aChunks = src.aChunks
    if (gops.length) t0 = gops[0].start
    else {
      const first = aChunks.find(c => c.ts >= from) ?? aChunks[0]
      if (!first) throw new Error('Nothing is in the buffer yet.')
      t0 = first.ts
    }
    const audioPackets = aChunks.filter(c => c.ts >= t0 && c.ts <= end)
    const vPackets = gops.flatMap(g => g.chunks).filter(c => c.ts <= end)
    if (!audioPackets.length && !vPackets.length) throw new Error('Nothing is in the buffer yet.')
    const isVideo = vPackets.length > 0
    const spec = src.spec
    const lastTs = Math.max(audioPackets.at(-1)?.ts ?? t0, vPackets.at(-1)?.ts ?? t0)
    const duration = (lastTs - t0) / 1e6 + (isVideo ? 1 / (spec?.fps || 30) : 0.02)

    let written = 0, high = 0, seq = 0
    const writable = new WritableStream({
      async write(chunk) {
        const data = chunk.data.slice()
        const n = ++seq
        const ack = new Promise((resolve, reject) => acks.set(`${id}:${n}`, { resolve, reject }))
        post({ t: 'chunk', id, n, position: chunk.position, data }, [data.buffer])
        await ack
        written += data.byteLength
        high = Math.max(high, chunk.position + data.byteLength)
      },
    })
    // Main opens the .part for exactly this container before the first part.
    post({ t: 'save-begin', id, ext: isVideo ? 'mp4' : 'webm', kind: isVideo ? 'video' : 'voice' })
    const target = new mb.StreamTarget(writable, { chunked: true, chunkSize: PART })
    let out, vsrc = null, asrc
    if (isVideo) {
      out = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'reserve' }), target })
      vsrc = new mb.EncodedVideoPacketSource(MB_CODEC[spec.mb])
      // No frameRate: Mediabunny would snap real capture timestamps to a grid
      // and two frames could share one (duplicate PTS).
      out.addVideoTrack(vsrc, { maximumPacketCount: vPackets.length + 1 })
      // Audio only when the ring has some (party chat or the game's own sound);
      // a game-only clip is a valid video-only MP4.
      if (audioPackets.length) {
        if (!(await mb.canEncodeAudio('aac'))) {
          const { registerAacEncoder } = await import('./vendor/mediabunny/mediabunny-aac-encoder.min.mjs')
          registerAacEncoder()
        }
        asrc = new mb.AudioSampleSource({ codec: 'aac', bitrate: 160000 })
        out.addAudioTrack(asrc, { maximumPacketCount: Math.ceil(duration * 48000 / 1024) + 64 })
      }
    } else {
      out = new mb.Output({ format: new mb.WebMOutputFormat(), target })
      asrc = new mb.EncodedAudioPacketSource('opus')
      out.addAudioTrack(asrc)
    }
    await out.start()

    // Opus -> PCM for the AAC track (video clips only).
    let decoder = null, pcm = []
    if (isVideo && audioPackets.length) {
      decoder = new AudioDecoder({ output: d => pcm.push(d), error: e => fail('save-decode', e) })
      decoder.configure(a.decoderConfig ?? { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    }
    const count = (vPackets.length + audioPackets.length) || 1
    let done = 0, vi = 0, ai = 0, lastProgress = 0
    const stepUs = 1e6
    let firstVideo = true, firstAudio = true
    for (let wEnd = t0 + stepUs; vi < vPackets.length || ai < audioPackets.length; wEnd += stepUs) {
      while (vi < vPackets.length && vPackets[vi].ts < wEnd) {
        const c = vPackets[vi], next = vPackets[vi + 1]
        const dur = next ? (next.ts - c.ts) / 1e6 : 1 / spec.fps
        const packet = new mb.EncodedPacket(c.data, c.key ? 'key' : 'delta', Math.max(0, (c.ts - t0) / 1e6), Math.max(dur, 1e-4))
        await vsrc.add(packet, firstVideo ? { decoderConfig: gops[0].config } : undefined)
        firstVideo = false
        vi++; done++
      }
      while (ai < audioPackets.length && audioPackets[ai].ts < wEnd) {
        const c = audioPackets[ai]
        const ts = Math.max(0, c.ts - t0)
        if (decoder) decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, duration: c.dur, data: c.data }))
        else {
          await asrc.add(new mb.EncodedPacket(c.data, 'key', ts / 1e6, c.dur / 1e6), firstAudio ? { decoderConfig: a.decoderConfig } : undefined)
          firstAudio = false
        }
        ai++; done++
      }
      if (decoder) {
        await decoder.flush()
        for (const d of pcm) { const s = new mb.AudioSample(d); await asrc.add(s); s.close(); d.close() }
        pcm = []
      }
      const p = done / count
      if (p - lastProgress >= 0.02) { lastProgress = p; post({ t: 'progress', id, p: Math.min(0.99, p) }) }
      if (stopped) throw new Error('Stopped')
    }
    if (decoder) { try { decoder.close() } catch { /* closed */ } }
    await out.finalize()
    post({ t: 'saved', id, ext: isVideo ? 'mp4' : 'webm', kind: isVideo ? 'video' : 'voice', duration, bytes: high, written,
      video: isVideo ? { codec: spec.label, mb: spec.mb, where: spec.where, w: gops[0].w, h: gops[0].h, fps: spec.fps } : null,
      audio: isVideo ? (audioPackets.length ? 'aac' : null) : 'opus', packets: { video: vPackets.length, audio: audioPackets.length } })
  } catch (e) {
    post({ t: 'save-error', id, message: String(e?.message ?? e).slice(0, 200) })
  } finally {
    saving--
    for (const [k, v] of acks) if (k.startsWith(id + ':')) { v.reject(new Error('aborted')); acks.delete(k) }
  }
}

// ---------------------------------------------------------------- messages
self.onmessage = async ({ data: m }) => {
  if (!m || typeof m !== 'object') return
  try {
    switch (m.t) {
      case 'start': {
        cfg.seconds = m.seconds; cfg.cap = m.cap
        // Audio arrives separately ('audio'), only while something feeds it.
        audio = null
        if (m.audio) { audio = newAudio(); void pumpAudio(m.audio) }
        post({ t: 'started' })
        break
      }
      case 'video': {
        stopVideo()
        const v = video = newVideo(m.spec)
        guardUntil = Math.max(guardUntil, 0)
        void pumpVideo(v, m.readable)
        break
      }
      case 'audio': {
        // The page's audio bus: first source, or a new voice graph (device
        // change). Packets already kept stay; a new encoder takes over.
        if (!audio) audio = newAudio()
        else {
          try { audio.reader?.cancel().catch(() => {}) } catch { /* gone */ }
          try { audio.enc?.close() } catch { /* closed */ }
          audio = { ...audio, offset: null, reader: null, enc: null, format: null }
        }
        void pumpAudio(m.readable)
        break
      }
      case 'audio-stop': {
        // Nothing feeds the bus any more (party chat off, no game sound):
        // every audio packet in memory goes with it.
        const a = audio
        audio = null
        // Held moments go too: nothing that bus carried may outlive it.
        clearMoments('audio')
        if (a) { try { a.reader?.cancel().catch(() => {}) } catch { /* gone */ } try { a.enc?.close() } catch { /* closed */ } a.chunks = []; a.bytes = 0 }
        break
      }
      case 'mark': mark(m); break
      case 'moment-drop': { const mo = moments.find(x => x.id === m.id); if (mo) release(mo, 'dropped'); break }
      case 'moments-clear': clearMoments('cleared'); break
      case 'video-stop': stopVideo(); break
      case 'config': cfg.seconds = m.seconds; cfg.cap = m.cap; evict(); break
      case 'cap': cfg.effCap = m.effCap ?? Infinity; evict(); break
      case 'wipe': { const r = wipe(m.guardMs ?? 300); post({ t: 'wiped', ...r, gen: m.gen }); break }
      case 'stats': post(stats(!!m.peaks)); break
      case 'save': void save(m); break
      case 'ack': { const k = `${m.id}:${m.n}`, w = acks.get(k); acks.delete(k); if (m.error) w?.reject(new Error(m.error)); else w?.resolve(); break }
      case 'stop': {
        stopped = true
        clearMoments('stopped')
        stopVideo()
        if (audio) { try { audio.reader?.cancel().catch(() => {}) } catch { /* gone */ } try { audio.enc?.close() } catch { /* closed */ } audio.chunks = []; audio.bytes = 0; audio = null }
        peaks.clear(); rate.length = 0
        post({ t: 'stopped', bytes: 0 })
        break
      }
    }
  } catch (e) { fail(m.t, e) }
  generation++
}
