// Clip That (On Air contract-026 §7.4, media-studio contract-026 §8): a
// replay buffer that keeps the last minutes of your channel in MEMORY ONLY,
// so you can save a moment after it happens.
//
//  - Arming sets TeamSpeak's own recording flag first (client_is_recording,
//    owner 'replay'); only after the server accepts does anything buffer. A
//    refusal keeps nothing.
//  - The ring lives in ui/replay-worker.js: encoded Opus voice (the mix you
//    hear plus your microphone while it transmits, a passive tap) and, if
//    chosen, encoded video GOPs of your game/screen or of the stream you
//    watch. Bounded by length and by a memory limit; nothing touches the
//    disk until you save. Switching channels wipes it at once (and drops
//    whatever was still on its way); disarming, disconnecting or closing
//    ends the worker (its memory goes with it).
//  - Saving muxes off the UI thread (Mediabunny) and streams ≤ 4 MB parts to
//    main (clips.mjs), which publishes the file without replacing anything.
//  - Posting to the channel follows the remembered choice (asked once, after
//    the first clip): automatically, ask each time, or never.
//  - Received clip notices render as an .oa-clip card that downloads nothing
//    until Play.
import {icon} from './icons.js'
import {chooseSource} from './share.js'
import {registerDecorator} from './rich-message.js'

const STORE = 'soundstage.replay.v1'
// Contract §7.4: seven stops, up to 8:00.
const STOPS = [15, 30, 60, 120, 180, 300, 480]
const MB = 1000 * 1000, MiB = 1024 * 1024, GiB = 1024 * MiB
const LIMITS = [512 * MiB, GiB, 2 * GiB]
const SHARE_LIMITS = [5, 10, 25]
const VOICE_BPS = 12000            // Opus 96 kbps
const QUALITIES = {
  '720p30': {width: 1280, height: 720, fps: 30, label: '720p 30', kbps: 2500},
  '1080p30': {width: 1920, height: 1080, fps: 30, label: '1080p 30', kbps: 4000},
  '1080p60': {width: 1920, height: 1080, fps: 60, label: '1080p 60', kbps: 6000},
}
// Bits needed per codec for the same look as hardware H.265 (plan 026b §B1.2),
// rounded up; software H.264 also overshoots its target (F17).
const FACTOR = {hevc: 1, av1: 1.3, avc: 1.47, vp9: 1.5}
const INLINE_MAX = 25 * MB
const GUARD_MS = 300
const LOW_HEADROOM = 512 * MiB
const DEBOUNCE_MS = 2000
const $ = id => document.getElementById(id)

// ---------- small helpers ----------
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'text') node.textContent = v
    else if (k === 'class') node.className = v
    else if (k.startsWith('on') && typeof v === 'function') node[k] = v
    else node.setAttribute(k, v === true ? '' : String(v))
  }
  node.append(...kids.filter(k => k !== null && k !== undefined && k !== false && k !== ''))
  return node
}
// Lucide 1.91.0 (ISC) icons this lane needs beyond ui/icons.js, one <path d> each.
const PATHS = {
  play: 'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z',
  pause: 'M15 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1zM6 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1z',
  'folder-open': 'M6 14l1.5 -2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1 -1.95 1.5H4a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2h3.9a2 2 0 0 1 1.69 .9l.81 1.2a2 2 0 0 0 1.67 .9H18a2 2 0 0 1 2 2v2',
  'memory-stick': 'M12 12v-2M12 18v-2M16 12v-2M16 18v-2M2 11h1.5M20 18v-2M20.5 11H22M4 18v-2M8 12v-2M8 18v-2M4 6h16a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2v-6a2 2 0 0 1 2 -2z',
  cpu: 'M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2zM9 8h6a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1v-6a1 1 0 0 1 1 -1z',
  gauge: 'M12 14l4 -4M3.34 19a10 10 0 1 1 17.32 0',
  'message-square-plus': 'M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2zM12 8v6M9 11h6',
  info: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 16v-4M12 8h.01',
  x: 'M18 6 6 18M6 6l12 12',
}
function ic(name, cls = 'ic') {
  if (!PATHS[name]) { const s = icon(name); s.setAttribute('class', 'icon ' + cls); s.setAttribute('aria-hidden', 'true'); return s }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'icon ' + cls); svg.setAttribute('aria-hidden', 'true')
  p.setAttribute('d', PATHS[name])
  svg.append(p)
  return svg
}
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t }
export const clock = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
export function size(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1000))} KB`
  if (bytes < 1000 * MB) return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`
  return `${(bytes / (1000 * MB)).toFixed(1)} GB`
}
const limitText = b => b >= GiB ? `${b / GiB} GB` : `${b / MiB} MB`
const memText = b => b >= GiB ? `${(b / GiB).toFixed(b >= 10 * GiB ? 0 : 1).replace(/\.0$/, '')} GB` : b >= MiB ? `${Math.round(b / MiB)} MB` : b > 0 ? `${Math.max(1, Math.round(b / 1024))} KB` : '0 MB'
const spoken = s => { const m = Math.floor(s / 60), r = Math.round(s % 60); return [m && `${m} minute${m > 1 ? 's' : ''}`, r && `${r} second${r > 1 ? 's' : ''}`].filter(Boolean).join(' ') || '0 seconds' }

// ---------- preferences (nothing stored until something changes) ----------
function clean(v) {
  v = v && typeof v === 'object' ? v : {}
  return {
    v: 1,
    seconds: STOPS.includes(v.seconds) ? v.seconds : 30,
    mode: v.mode === 'video' || v.mode === 'voice+video' ? 'video' : 'voice',
    source: v.source === 'stream' ? 'stream' : 'screen',
    quality: Object.hasOwn(QUALITIES, v.quality) ? v.quality : v.video === '1080p30' ? '1080p30' : '720p30',
    memLimit: LIMITS.includes(v.memLimit) ? v.memLimit : GiB,
    share: ['auto', 'ask', 'off'].includes(v.share) ? v.share : null,
    shareMaxMB: SHARE_LIMITS.includes(v.shareMaxMB) ? v.shareMaxMB : 10,
    // Include party chat in video clips: on unless turned off.
    partyChat: v.partyChat !== false,
  }
}
function loadPrefs() { try { return clean(JSON.parse(localStorage.getItem(STORE) ?? 'null')) } catch { return clean(null) } }

// ---------- codec ladder (H1): what this PC really records ----------
function ladder(q) {
  const hi = q.fps > 30 || q.height > 1080
  return [
    {mb: 'hevc', label: 'H.265', codec: 'hvc1.1.6.L123.B0', hw: 'prefer-hardware', where: 'gpu', extra: {hevc: {format: 'hevc'}}},
    {mb: 'av1', label: 'AV1', codec: hi ? 'av01.0.09M.08' : 'av01.0.08M.08', hw: 'prefer-hardware', where: 'gpu'},
    {mb: 'avc', label: 'H.264', codec: hi ? 'avc1.64002A' : 'avc1.640028', hw: 'prefer-hardware', where: 'gpu', extra: {avc: {format: 'avc'}}},
    {mb: 'av1', label: 'AV1', codec: hi ? 'av01.0.09M.08' : 'av01.0.08M.08', hw: 'prefer-software', where: 'cpu'},
    {mb: 'vp9', label: 'VP9', codec: hi ? 'vp09.00.41.08' : 'vp09.00.40.08', hw: 'prefer-software', where: 'cpu'},
    {mb: 'avc', label: 'H.264', codec: hi ? 'avc1.64002A' : 'avc1.640028', hw: 'prefer-software', where: 'cpu', extra: {avc: {format: 'avc'}}},
  ]
}
const probes = new Map()
function probe(key) {
  if (probes.has(key)) return probes.get(key)
  const q = QUALITIES[key]
  const run = (async () => {
    if (typeof VideoEncoder === 'undefined') return null
    for (const step of ladder(q)) {
      const bitrate = Math.round(q.kbps * 1000 * FACTOR[step.mb] * (step.mb === 'avc' && step.where === 'cpu' ? 1.4 : 1))
      const config = {codec: step.codec, width: q.width, height: q.height, bitrate, framerate: q.fps, hardwareAcceleration: step.hw, latencyMode: 'realtime', ...(step.extra ?? {})}
      try { if ((await VideoEncoder.isConfigSupported(config)).supported) return {...step, bitrate, width: q.width, height: q.height, fps: q.fps, quality: key} } catch { /* next */ }
    }
    return null
  })()
  probes.set(key, run)
  return run
}

// ======================================================================
export function createClipThat({api, voice, state, call, hotkeys, tally, warn, openSettings, openKeybinds}) {
  let prefs = loadPrefs()
  let ring = null           // the armed buffer (one at a time)
  let phase = 'off'         // off | arming | on
  let note = null           // {kind:'refused'|'error'|'low', text}
  let lastStats = null, sysInfo = null, specs = {}
  let lastSave = -Infinity, saveJob = null
  const savePrefs = patch => {
    prefs = clean({...prefs, ...patch})
    // partyChat is stored only when turned off (on is the default).
    const {partyChat, ...stored} = prefs
    try { localStorage.setItem(STORE, JSON.stringify(partyChat ? stored : {...stored, partyChat: false})) } catch { /* this run only */ }
    render()
  }
  const channelName = () => state()?.channels.find(c => c.id === state().channel)?.name || 'this channel'

  // ---------------------------------------------------------- toasts
  // Bottom-right of the stage (call view: above the call strip; chat view:
  // above the composer), measured, since the stage column changes with the view.
  const stack = el('div', {class: 'ct-toasts', 'aria-live': 'polite'})
  document.body.append(stack)
  function place() {
    if (!stack.childElementCount) return
    const bar = $('callBar'), art = document.querySelector('article'), msgs = $('messages')
    let right = innerWidth, bottom = innerHeight
    if (bar && !bar.hidden && bar.offsetParent) { right = art.getBoundingClientRect().right; bottom = bar.getBoundingClientRect().top }
    else if (msgs?.offsetParent) { const r = msgs.getBoundingClientRect(); right = r.right; bottom = r.bottom }
    stack.style.right = `${Math.max(8, Math.round(innerWidth - right + 16))}px`
    stack.style.bottom = `${Math.max(8, Math.round(innerHeight - bottom + 12))}px`
  }
  addEventListener('resize', place)
  const placeOn = new ResizeObserver(place)
  for (const n of [document.querySelector('article'), $('conversation')]) if (n) placeOn.observe(n)
  const toastOf = new WeakMap()
  function toast({title, iconName = 'history', body, actions = [], attn = false, ask = false, progress = null, sticky = false, role}) {
    const close = el('button', {type: 'button', class: 'oa-icbtn x', 'aria-label': 'Dismiss', title: 'Dismiss'}, ic('x'))
    const head = el('div', {class: 'oa-toast__hd'}, ic(iconName), el('span', {class: 'ct-title', text: title}), close)
    const bar = progress === null ? null : el('div', {class: 'oa-load'}, el('i'))
    const node = el('div', {class: `oa-toast oa-enter${attn ? ' is-attn' : ''}${ask ? ' is-ask' : ''}${sticky ? ' is-sticky' : ''}`, role: role ?? (ask ? 'dialog' : attn ? 'alert' : 'status'), 'aria-label': ask ? title : null},
      head, body ? el('p', {text: body}) : null, bar, actions.length ? el('div', {class: 'act'}, ...actions) : null)
    const t = {node, bar, head, timer: 0, closed: false,
      set title(v) { setText(head.querySelector('.ct-title'), v) },
      set progress(p) { if (bar) bar.firstChild.style.width = `${Math.round(Math.min(1, Math.max(0, p)) * 100)}%` },
      close() { if (t.closed) return; t.closed = true; clearTimeout(t.timer); node.remove(); t.onclose?.() },
      actions(list) { node.querySelector(':scope>.act')?.remove(); if (list.length) node.append(el('div', {class: 'act'}, ...list)) },
      arm() {
        clearTimeout(t.timer)
        if (ask || sticky) return
        t.timer = setTimeout(() => { if (!node.matches(':hover,:focus-within')) t.close(); else t.arm() }, 6000)
      },
    }
    if (progress !== null) t.progress = progress
    close.onclick = () => t.close()
    node.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); t.close() } })
    node.addEventListener('mouseleave', () => t.arm())
    node.addEventListener('focusout', () => t.arm())
    toastOf.set(node, t)
    stack.append(node)
    // At most three. The one just shown always stays; the oldest finished
    // notice goes first, then the oldest other non-question. There is only
    // ever one question (askOnce), so it can't crowd out save toasts.
    while (stack.childElementCount > 3) {
      const old = [...stack.children].filter(n => n !== node && !n.classList.contains('is-ask'))
      const out = old.find(n => !n.classList.contains('is-sticky')) ?? old[0] ?? [...stack.children].find(n => n !== node)
      if (!out) break
      const gone = toastOf.get(out)
      if (gone) gone.close(); else out.remove()
    }
    place()
    t.arm()
    return t
  }
  const btn = (label, fn, {primary = false, quiet = false, iconName} = {}) =>
    el('button', {type: 'button', class: `oa-btn oa-btn--sm${primary ? ' oa-btn--primary' : ''}${quiet ? ' oa-btn--quiet' : ''}`, onclick: fn}, iconName ? ic(iconName) : null, label)

  // ---------------------------------------------------------- the ring
  // What the ring may hold. Party chat (everyone you hear plus your sent mic)
  // is always kept in Voice only; with video only while "Include party chat"
  // is on. Peer data (party chat, or a stream someone else sends) needs the
  // native recording flag first; your own game alone does not.
  const wantsParty = () => prefs.mode === 'voice' || prefs.partyChat
  const wantsFlag = () => wantsParty() || (prefs.mode === 'video' && prefs.source === 'stream')
  const refusedNote = refused => ({kind: 'refused', text: `Clip That couldn't turn on: the server refused the recording indicator (${/permission/i.test(refused) ? 'permission' : String(refused).replace(/\.$/, '').toLowerCase()}). Nothing was kept.`})
  // Returns the refusal text, or null once the server shows the flag as asked.
  async function setFlag(r, on) {
    if (r.flag === on) return null
    if (on) {
      let refused
      try { refused = await api.request('recording', {owner: 'replay', active: true}) } catch { refused = 'Request failed.' }
      if (!refused) r.flag = true
      return refused || null
    }
    r.flag = false
    let still = await api.request('recording', {owner: 'replay', active: false}).catch(() => 'Request failed.')
    if (still && still !== 'Not connected.') { await new Promise(res => setTimeout(res, 1500)); still = await api.request('recording', {owner: 'replay', active: false}).catch(() => 'Request failed.') }
    if (still && still !== 'Not connected.') warn(`The server may still show you as recording (${String(still).replace(/\.$/, '')}).`)
    return null
  }
  // One audio bus on the voice context. Party chat and the captured game's own
  // sound join it; the worker gets its track only while something feeds it,
  // so a game-only clip has no audio track at all (never silence posing as one).
  function syncAudio(r) {
    const v = r.voice
    if (r.tap && r.tap.ctx !== v.ctx) { dropTap(r); r.worker.postMessage({t: 'audio-stop'}) }
    const party = wantsParty() && r.flag, game = r.video?.audio?.readyState === 'live' ? r.video.audio : null
    if (!party && !game) {
      if (r.tap) { dropTap(r); r.worker.postMessage({t: 'audio-stop'}) }
      return
    }
    if (!r.tap) {
      const ctx = v.ctx, dest = ctx.createMediaStreamDestination()
      dest.channelCount = 2
      const [track] = dest.stream.getAudioTracks()
      r.tap = {ctx, dest, track, party: false, tx: null, game: null, gameTrack: null}
      const readable = new MediaStreamTrackProcessor({track}).readable
      r.worker.postMessage({t: 'audio', readable}, [readable])
    }
    const t = r.tap
    if (party && !t.party) { v.mix.connect(t.dest); t.tx = v.txTap; t.tx.connect(t.dest); t.party = true }
    else if (!party && t.party) unparty(r)
    if (game !== t.gameTrack) {
      try { t.game?.disconnect() } catch { /* graph gone */ }
      t.game = game ? t.ctx.createMediaStreamSource(new MediaStream([game])) : null
      t.game?.connect(t.dest)
      t.gameTrack = game
    }
  }
  function unparty(r) {
    const t = r.tap
    if (!t?.party) return
    try { r.voice.mix.disconnect(t.dest) } catch { /* graph gone */ }
    try { t.tx?.disconnect(t.dest) } catch { /* graph gone */ }
    t.party = false; t.tx = null
  }
  function dropTap(r) {
    const t = r.tap
    if (!t) return
    unparty(r)
    try { t.game?.disconnect() } catch { /* graph gone */ }
    r.tap = null
    t.track.stop()
  }
  function wipeRing(r) {
    r.gen++
    r.worker.postMessage({t: 'wipe', guardMs: GUARD_MS, gen: r.gen})
    if (saveJob?.ring === r) saveJob.left = true
    lastStats = null
  }
  // Every change of what the ring holds goes through here, one at a time:
  // flag first (before any peer data), then the video source, then a wipe
  // when party chat leaves the mix (or on request), then the audio bus, and
  // the flag goes last, once no peer data is left in memory.
  function reconcile(r, {video = false, gesture = false, clear = false} = {}) {
    r.queue = r.queue.then(async () => {
      if (ring !== r) return
      if (wantsFlag() && !r.flag) {
        const refused = await setFlag(r, true)
        if (ring !== r) { if (r.flag) await setFlag(r, false); return }
        if (refused) { note = refusedNote(refused); return void disarm('refused') }
      }
      if (video) await attachVideo(r, gesture)
      if (ring !== r) return
      if (clear || (r.tap?.party && !wantsParty())) wipeRing(r)
      syncAudio(r)
      if (!wantsFlag() && r.flag) await setFlag(r, false)
      render()
    }).catch(() => {})
    return r.queue
  }
  async function arm() {
    const v = voice(), s = state()
    if (!v || !s || phase !== 'off') return
    if (typeof MediaStreamTrackProcessor === 'undefined' || typeof AudioEncoder === 'undefined') { note = {kind: 'error', text: 'Clip That needs WebCodecs, which this device lacks. Nothing was kept.'}; return render() }
    phase = 'arming'; note = null; render()
    const r = {voice: v, worker: null, tap: null, flag: false, queue: Promise.resolve(), chan: state().channel, gen: 0, video: null, started: performance.now(), stats: null, wipes: []}
    // The flag first: no peer audio or stream is kept unless the server shows you recording.
    if (wantsFlag()) {
      const refused = await setFlag(r, true)
      if (refused || voice() !== v || !state()) {
        phase = 'off'
        if (r.flag) void setFlag(r, false)
        note = refused && voice() === v ? refusedNote(refused) : null
        return render()
      }
    }
    try {
      r.worker = new Worker(new URL('./replay-worker.js', import.meta.url), {type: 'module', name: 'Clip That'})
      r.worker.onmessage = ({data}) => message(r, data)
      r.worker.onerror = e => { e.preventDefault?.(); if (ring === r) { note = {kind: 'error', text: 'Clip That stopped: its recorder failed. Nothing was saved.'}; void disarm('error') } }
      r.worker.postMessage({t: 'start', seconds: prefs.seconds, cap: prefs.memLimit})
      r.tapWatch = {changed() { if (ring === r && r.tap && v.ctx !== r.tap.ctx) { try { syncAudio(r) } catch { /* no voice graph */ } } }, sending() {}}
      v.taps.add(r.tapWatch)
      ring = r; phase = 'on'
      syncAudio(r)
    } catch {
      ring = null
      try { r.worker?.terminate() } catch { /* gone */ }
      dropTap(r)
      phase = 'off'
      if (r.flag) void setFlag(r, false)
      note = {kind: 'error', text: 'Clip That couldn’t start on this device. Nothing was kept.'}
      return render()
    }
    if (prefs.mode === 'video') await reconcile(r, {video: true, gesture: true})
    r.poll = setInterval(() => tick(r), 1000)
    r.memPoll = setInterval(() => void memory(r), 5000)
    void memory(r)
    render()
  }
  // Disarm (switch), leave (disconnect/close) or error. The worker and its
  // memory end at once; the flag clears unless the session is already gone.
  async function disarm(reason = 'off') {
    const r = ring
    if (!r) { phase = 'off'; return render() }
    ring = null; phase = 'off'
    clearInterval(r.poll); clearInterval(r.memPoll)
    r.worker.postMessage({t: 'stop'})
    r.worker.terminate()
    dropTap(r)
    r.voice.taps.delete(r.tapWatch)
    stopVideo(r)
    if (saveJob?.ring === r) saveJob.fail('Clip That turned off before the clip was saved.')
    lastStats = null
    render()
    if (reason === 'disconnect') r.flag = false
    else if (r.flag) await setFlag(r, false)
  }
  function stopVideo(r) {
    const vid = r.video
    r.video = null
    vid?.unsubscribe?.()
    for (const t of vid?.tracks ?? []) t.stop()
    if (vid?.owned) for (const t of vid.owned.getTracks()) t.stop()
  }
  async function attachVideo(r, gesture) {
    stopVideo(r)
    try { r.worker.postMessage({t: 'video-stop'}) } catch { /* gone */ }
    if (prefs.mode !== 'video') return render()
    const spec = await probe(prefs.quality)
    if (ring !== r) return
    if (!spec) { note = {kind: 'error', text: 'This PC has no video encoder Soundstage can use, so Clip That keeps voice only.'}; return render() }
    const bitrate = spec.bitrate
    const send = track => {
      const clone = track.clone()
      const readable = new MediaStreamTrackProcessor({track: clone}).readable
      r.worker.postMessage({t: 'video', readable, spec: {...spec, bitrate}}, [readable])
      return clone
    }
    if (prefs.source === 'stream') {
      const vid = r.video = {kind: 'stream', tracks: [], track: null, call: null, audio: null}
      const follow = () => {
        const c = call()
        if (vid.call !== c) { vid.unsubscribe?.(); vid.call = c; vid.unsubscribe = c?.onSpotlightChange?.(() => follow()) }
        const track = c?.spotlightTrack?.() ?? null
        if (track === vid.track || ring !== r || r.video !== vid) return
        for (const t of vid.tracks) t.stop()
        vid.tracks = []; vid.track = track
        if (track) vid.tracks.push(send(track))
        else r.worker.postMessage({t: 'video-stop'})
        render()
      }
      vid.follow = follow
      follow()
    } else {
      // My game or screen: a source picked for Clip That only (never published).
      if (!gesture) return render()
      const picked = await pickScreen()
      if (ring !== r) { for (const t of picked?.media.getTracks() ?? []) t.stop(); return }
      if (!picked) { note = {kind: 'info', text: `No game or screen chosen, so Clip That keeps ${wantsParty() ? 'party chat' : 'nothing'} for now. Choose one under Voice and video.`}; return render() }
      const [track] = picked.media.getVideoTracks()
      // The game's own sound, when the picker's Sound row granted one.
      const audio = picked.media.getAudioTracks()[0] ?? null
      const vid = r.video = {kind: 'screen', owned: picked.media, tracks: [send(track)], name: picked.name, audio}
      track.addEventListener('ended', () => {
        if (r.video !== vid) return
        r.worker.postMessage({t: 'video-stop'})
        vid.audio = null
        syncAudio(r)
        note = {kind: 'info', text: 'Your game or screen capture ended, so Clip That has no video now.'}
        render()
      }, {once: true})
    }
    render()
  }
  // The share picker, retitled: it lists and grants through capture-policy
  // exactly as a share does, but Clip That keeps the track to itself.
  async function pickScreen() {
    const pending = chooseSource(undefined, warn)
    const d = $('share-picker')
    if (d) {
      setText(d.querySelector('#share-title'), 'Choose your game or screen for Clip That')
      const status = d.querySelector('[role=status]')
      if (status) status.textContent = 'Clip That keeps it in memory on this PC. Nothing is shared with the channel.'
      const go = d.querySelector('.share-actions .primary')
      if (go) go.textContent = 'Use for Clip That'
      d.classList.add('ct-picker')
    }
    return pending
  }
  function message(r, m) {
    if (ring !== r && !(saveJob && saveJob.ring === r)) return
    switch (m.t) {
      case 'stats': if (!m.peaks && lastStats?.peaks) m.peaks = lastStats.peaks; r.stats = lastStats = m; paint(); break
      case 'wiped': r.wipes.push({ms: m.ms, bytes: m.bytes}); break
      case 'error': if (m.where === 'video' && r.video) { note = {kind: 'info', text: 'The video encoder stopped, so Clip That keeps voice only now.'}; render() } break
      case 'save-begin': case 'chunk': case 'progress': case 'saved': case 'save-error': saveJob?.message(m); break
    }
  }
  function tick(r) {
    if (ring !== r) return
    const visible = $('settings')?.open && !$('settingsClip')?.hidden
    r.worker.postMessage({t: 'stats', peaks: !!visible})
    renderTally()
  }
  // Low memory: Clip That gets shorter rather than spilling to the disk.
  async function memory(r) {
    const info = await api.clips('state').catch(() => null)
    if (ring !== r || !info?.memory) return
    sysInfo = info
    const used = r.stats?.bytes ?? 0, room = used + info.memory.free - LOW_HEADROOM
    const effCap = room < prefs.memLimit ? Math.max(16 * MiB, room) : null
    const was = r.effCap ?? null
    r.effCap = effCap
    r.worker.postMessage({t: 'cap', effCap})
    if (effCap !== null && was === null) {
      const rate = r.stats?.rate || VOICE_BPS, reach = Math.min(prefs.seconds, effCap / rate)
      toast({title: `Memory is low, so Clip That now reaches back ${clock(reach)}. Nothing went to disk.`, iconName: 'memory-stick', attn: true, role: 'status'})
    }
    paint()
  }
  // Channel change: the ring is wiped now; what was still in flight is dropped.
  function wipe() {
    const r = ring
    if (!r) return
    r.chan = state()?.channel
    wipeRing(r)
    if (r.video?.kind === 'stream') queueMicrotask(() => r.video?.follow?.())
    paint()
  }

  // ---------------------------------------------------------- saving
  async function save(from = 'hotkey') {
    const r = ring
    if (!r) {
      if (state()) toast({title: 'Clip That is off', body: 'Turn it on in Settings, Clip That. It keeps the last minutes ready in memory.', iconName: 'history',
        actions: [btn('Open Clip That', () => openSettings())]})
      return
    }
    const now = performance.now()
    if (now - lastSave < DEBOUNCE_MS || saveJob) return
    lastSave = now
    const seconds = Math.min(prefs.seconds, Math.max(1, r.stats?.reach ?? prefs.seconds))
    const t = toast({title: `Saving ${clock(seconds)} clip, 0%`, progress: 0, sticky: true})
    const id = crypto.randomUUID(), chan = String(r.chan)
    let mainId = null, begun = null, closed = false
    const job = saveJob = {ring: r, id, left: false,
      async message(m) {
        if (m.id !== id || closed) return
        if (m.t === 'progress') { t.title = `Saving ${clock(seconds)} clip, ${Math.round(m.p * 100)}%`; t.progress = m.p }
        else if (m.t === 'save-begin') begun = api.clips('save', {op: 'begin', ext: m.ext, kind: m.kind, seconds, channel: chan})
        else if (m.t === 'chunk') {
          let error = null
          try {
            const b = await (begun ?? Promise.resolve({error: 'The clip could not start.'}))
            if (b?.error) throw new Error(b.error)
            mainId = b.id
            const w = await api.clips('save', {op: 'write', id: mainId, position: m.position, bytes: new Uint8Array(m.data)})
            if (w?.error) throw new Error(w.error)
          } catch (e) { error = e.message || 'Could not write the clip.' }
          r.worker.postMessage({t: 'ack', id, n: m.n, error})
        } else if (m.t === 'saved') void finish(m)
        else if (m.t === 'save-error') job.fail(m.message)
      },
      fail(text) {
        if (closed) return
        closed = true; saveJob = null
        if (mainId) void api.clips('save', {op: 'abort', id: mainId})
        else void begun?.then(b => b?.id && api.clips('save', {op: 'abort', id: b.id}))
        t.close()
        toast({title: 'Clip not saved', body: text, attn: true, iconName: 'circle-alert'})
      },
    }
    // The ext is fixed by what the ring holds; tell main before the first part.
    r.worker.postMessage({t: 'save', id, seconds})
    async function finish(m) {
      if (closed) return
      // Main must know the real kind: a "video" ring without frames saves voice.
      if (!mainId) { job.fail('Nothing to save yet.'); return }
      const c = await api.clips('save', {op: 'commit', id: mainId, duration: m.duration})
      closed = true; saveJob = null
      t.close()
      if (!c || c.error) return toast({title: 'Clip not saved', body: c?.error || 'Could not save the clip.', attn: true, iconName: 'circle-alert'})
      saved({...c, duration: m.duration, kind: m.kind, video: m.video, channel: chan, channelName: channelName(), left: job.left})
    }
  }
  // A clip is on disk. Then: the ask-once question, or the remembered choice.
  function saved(c) {
    const edit = typeof window.soundstageEditor?.open === 'function' && c.handle
    const actions = () => [
      btn('Play', () => void api.clips('open', {clipId: c.clipId, how: 'play'}).then(r => r?.error && warn(r.error)), {iconName: 'play'}),
      btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}).then(r => r?.error && warn(r.error)), {iconName: 'folder-open'}),
      edit ? btn('Edit', () => window.soundstageEditor.open({handleId: c.handle, name: c.name}), {iconName: 'scissors'}) : null,
      prefs.share === 'ask' ? btn(`Post to #${c.channelName}`, () => void postClip(c, false, t), {iconName: 'upload'}) : null,
    ].filter(Boolean)
    const t = toast({title: `Clip saved, ${clock(c.duration)}, ${size(c.bytes)}`, actions: actions()})
    if (prefs.share === null) askOnce(c, t, actions)
    else if (prefs.share === 'auto') void postClip(c, true, t)
  }
  // One question at a time: clips saved while it is open join it, and the
  // answer applies to every clip waiting on it.
  let ask = null            // {toast, waiting: [{c, saveToast, actions}]}
  function askOnce(c, saveToast, actions) {
    if (ask && !ask.toast.closed && ask.toast.node.isConnected) {
      ask.waiting.push({c, saveToast, actions})
      const title = `Post your clips to #${c.channelName} chat?`
      ask.toast.title = title
      ask.toast.node.setAttribute('aria-label', title)
      return
    }
    const mine = ask = {toast: null, waiting: [{c, saveToast, actions}]}
    const answer = choice => {
      if (ask !== mine) return
      ask = null
      savePrefs({share: choice})
      mine.toast.close()
      for (const w of mine.waiting) {
        // The saved toast keeps Play / Show in folder / Edit (+ Post when "Ask each time").
        if (!w.saveToast.closed) w.saveToast.actions(w.actions())
        if (choice === 'auto') void postClip(w.c, true, w.saveToast)
      }
    }
    mine.toast = toast({title: `Post your clips to #${c.channelName} chat?`, iconName: 'message-square-plus', ask: true,
      body: `Clips under ${prefs.shareMaxMB} MB go to the channel's Files and a link appears in chat. Soundstage remembers your answer. Change it any time in Settings, Clip That.`,
      actions: [btn('Post automatically', () => answer('auto'), {primary: true}), btn('Keep on my PC', () => answer('off')), btn('Ask each time', () => answer('ask'), {quiet: true})]})
    // Dismissed: nothing stored; the next clip asks again.
    mine.toast.onclose = () => { if (ask === mine) ask = null }
    mine.toast.node.querySelector('.oa-btn--primary')?.focus({preventScroll: true})
  }
  const REASONS = {
    left: c => `You left #${c.channelName} before it was posted.`,
    permission: c => `You can't upload files in #${c.channelName}.`,
    quota: () => 'The server\'s file space is full.',
    disabled: () => 'File transfers are off on this server.',
    password: () => 'This channel\'s files need a password. Use Post to enter it.',
    failed: () => 'Upload failed.',
  }
  async function postClip(c, auto, saveToast) {
    const r = auto ? await api.clips('save', {op: 'post', clipId: c.clipId, maxBytes: prefs.shareMaxMB * MB}) : await api.clips('share', {clipId: c.clipId})
    if (!r || r.error) return toast({title: 'Saved on your PC only', body: r?.error || REASONS.failed(c), attn: true, iconName: 'circle-alert'})
    if (r.posted) {
      saveToast?.close()
      return toast({title: `Posted to #${c.channelName}, ${size(c.bytes)}`, iconName: 'upload'})
    }
    if (r.reason === 'server-off') return
    if (r.paused && auto) return   // already said once this connection
    if (r.first && (r.reason === 'permission' || r.reason === 'quota')) return refusedNotice(c, r.reason)
    const body = r.reason === 'size' ? `${size(c.bytes)} is over your ${prefs.shareMaxMB} MB posting limit.` : (REASONS[r.reason] ?? REASONS.failed)(c)
    toast({title: 'Saved on your PC only', body, attn: true, iconName: 'circle-alert',
      actions: [r.reason === 'failed' ? btn('Retry', () => void postClip(c, false)) : null, btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}), {iconName: 'folder-open'})].filter(Boolean)})
  }
  // One quiet notice per server and connection; automatic posting pauses
  // until the next connect. Admins get a way to the setting that fixes it.
  async function refusedNotice(c, reason) {
    const admin = await api.serverClips?.('state').then(r => !!r?.value?.admin).catch(() => false)
    const t = toast({title: 'Saved on your PC only', iconName: 'circle-alert', attn: true,
      body: reason === 'quota' ? 'The server\'s file space is full, so clips stay on your PC. Posting is paused until you reconnect.'
        : 'This server doesn\'t let members share clips. Saved to your PC. Posting is paused until you reconnect.',
      actions: [admin && $('serverTools') ? btn('Open Server tools', () => { t.close(); $('serverTools').click() }) : null, btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}), {iconName: 'folder-open'})].filter(Boolean)})
  }

  // ---------------------------------------------------------- tally / call bar
  // Call strip: a Clip button after Record (made here, so the shared
  // #callBar markup stays untouched).
  let callBtn = $('callClip')
  if (!callBtn && $('callRecord')) {
    callBtn = el('button', {id: 'callClip', type: 'button', 'aria-pressed': 'false', hidden: true})
    $('callRecord').after(callBtn)
  }
  if (callBtn) {
    callBtn.replaceChildren(icon('history'))
    callBtn.onclick = () => ring ? void save('callbar') : openSettings()
  }
  // Red (on air) while the server shows you recording or you asked it to
  // (party chat or someone's stream); armed for your game alone, nobody is
  // told or included, so the bugs use the plate (On Air Q1).
  const onAir = () => !!ring && (ring.flag || wantsFlag())
  function renderTally() {
    if (!ring) {
      tally.set('clip', null)
      tally.navBug('settingsTabClip', null)
    } else {
      const reach = ring.effCap ? Math.min(prefs.seconds, (ring.stats?.rate ? ring.effCap / ring.stats.rate : prefs.seconds)) : prefs.seconds
      const text = clock(reach), tone = onAir() ? 'rec' : 'plate'
      tally.set('clip', {tone, icon: 'history', text: `Clip ${text}`, short: text,
        label: `Clip That on: the last ${text} is kept in memory${tone === 'plate' ? ', your game only. Nobody sees you as recording' : ''}. Save a clip`, title: `Save the last ${text}. Right-click for Clip That settings.`, action: () => void save('tally')})
      tally.navBug('settingsTabClip', 'Rec', tone)
      const bug = tally.slot('clip')
      if (bug && !bug.dataset.ctMenu) { bug.dataset.ctMenu = '1'; bug.addEventListener('contextmenu', e => { e.preventDefault(); openSettings() }) }
    }
    if (callBtn) {
      callBtn.hidden = !state()
      callBtn.setAttribute('aria-pressed', String(!!ring))
      const label = ring ? 'Clip That: save the last minutes' : 'Clip That (off): open settings'
      if (callBtn.title !== label) { callBtn.title = label; callBtn.setAttribute('aria-label', label) }
    }
  }

  // ---------------------------------------------------------- settings page
  const tab = $('settingsTabClip'), pane = $('settingsClip'), slot = $('settingsSlotClip')
  if (tab) tab.hidden = false
  const head = pane?.querySelector('.settingsPageHead')
  head?.append(el('p', {text: 'Keeps the last minutes of your channel ready in memory, so you can save a moment after it happens.'}))
  const ui = {}
  if (slot) {
    ui.sw = el('button', {type: 'button', role: 'switch', class: 'oa-switch is-rec', id: 'clipArm', 'aria-checked': 'false', 'aria-label': 'Clip That'})
    ui.bannerText = el('p')
    ui.bug = el('span', {class: 'oa-bug is-rec'}, ic('history'), 'Rec')
    ui.banner = el('div', {class: 'ct-banner'}, ui.bug, ui.bannerText, ui.sw)
    ui.note = el('div', {class: 'oa-note ct-note', role: 'status', hidden: true})
    ui.tc = el('div', {class: 'ct-tc', 'aria-hidden': 'true'})
    ui.tcHint = el('p', {class: 'oa-hint ct-tchint'})
    ui.stops = el('div', {class: 'ct-stops', role: 'radiogroup', 'aria-label': 'Clip length'},
      ...STOPS.map(s => el('button', {type: 'button', class: 'ct-stop', role: 'radio', 'data-s': s, 'aria-label': spoken(s), text: clock(s)})))
    ui.fillHead = el('span'); ui.fillWhere = el('span', {class: 'ct-where'})
    ui.done = el('div', {class: 'done'})
    ui.fill = el('div', {class: 'ct-fill', role: 'img'}, ui.done, el('span', {class: 'now'}))
    ui.ticks = el('div', {class: 'ct-ticks', 'aria-hidden': 'true'})
    ui.optVoice = el('div', {class: 'ct-opt', role: 'radio', tabindex: '0', 'data-mode': 'voice'}, el('span', {class: 'oa-radio'}),
      el('div', {}, el('b', {text: 'Voice only'}), el('small', {text: 'Everyone you hear, mixed'})), el('em', {}, el('span', {class: 'ct-size'}), el('small', {text: 'in memory'})))
    ui.videoSub = el('small')
    ui.source = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Video'},
      el('span', {role: 'radio', tabindex: '-1', 'data-v': 'screen', text: 'My game'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'stream', text: 'Stream I watch'}))
    ui.quality = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Quality'},
      ...Object.entries(QUALITIES).map(([k, q]) => el('span', {role: 'radio', tabindex: '-1', 'data-v': k, text: q.label})))
    ui.qualityWhy = el('span', {class: 'oa-hint ct-why'})
    // Include party chat (video clips; Voice only is party chat already).
    ui.party = el('button', {type: 'button', role: 'switch', class: 'oa-switch', id: 'clipParty', 'aria-checked': 'true', 'aria-labelledby': 'clipPartyLabel', 'aria-describedby': 'clipPartyHint'})
    ui.partyHint = el('small', {id: 'clipPartyHint'})
    ui.partyRow = el('div', {class: 'ct-party'}, ui.party, el('div', {}, el('b', {id: 'clipPartyLabel', text: 'Include party chat'}), ui.partyHint))
    ui.optVideo = el('div', {class: 'ct-opt', role: 'radio', tabindex: '0', 'data-mode': 'video'}, el('span', {class: 'oa-radio'}),
      el('div', {}, el('b', {text: 'Voice and video'}), ui.videoSub), el('em', {}, el('span', {class: 'ct-size'}), el('small', {text: 'in memory'})),
      el('div', {class: 'sub'}, ui.source, ui.quality, ui.qualityWhy, ui.partyRow))
    ui.opts = el('div', {class: 'ct-opts', role: 'radiogroup', 'aria-label': 'What to keep'}, ui.optVoice, ui.optVideo)
    // Memory block (media-studio §8).
    ui.memNow = el('b'); ui.memOf = el('span')
    ui.limits = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Memory limit'},
      ...LIMITS.map(b => el('span', {role: 'radio', tabindex: '-1', 'data-v': b, text: limitText(b)})))
    ui.use = el('i', {class: 'use'}); ui.full = el('i', {class: 'full'})
    ui.meter = el('div', {class: 'cm-meter', role: 'meter', 'aria-label': 'Clip That memory', 'aria-valuemin': '0'}, ui.use, ui.full, el('i', {class: 'lim'}))
    ui.tNow = el('span'); ui.tFull = el('b'); ui.tLim = el('span')
    ui.factCpu = el('span'); ui.factPc = el('span'); ui.factSsd = el('span')
    ui.mem = el('div', {class: 'cm', id: 'clipMem'},
      el('div', {class: 'cm-now'}, ui.memNow, ui.memOf), ui.limits, ui.meter,
      el('div', {class: 'cm-ticks'}, ui.tNow, el('span', {}, ui.tFull), ui.tLim),
      el('div', {class: 'cm-facts'}, el('div', {class: 'cm-fact'}, ic('memory-stick'), ui.factSsd), el('div', {class: 'cm-fact'}, ic('cpu'), ui.factCpu), el('div', {class: 'cm-fact'}, ic('gauge'), ui.factPc)))
    ui.keys = el('div', {class: 'ct-kbds'})
    ui.folder = el('button', {type: 'button', class: 'oa-input ct-folder', id: 'clipFolder', title: 'Choose where clips are saved'}, el('span', {text: 'Videos'}), ic('folder', 'ic'))
    ui.share = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Post clips to channel chat'},
      el('span', {role: 'radio', tabindex: '-1', 'data-v': 'auto', text: 'Automatically'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'ask', text: 'Ask each time'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'off', text: 'Never'}))
    ui.maxLabel = el('span', {class: 'oa-hint', text: 'when the clip is under'})
    ui.max = el('select', {class: 'ct-max', 'aria-label': 'Posting limit'}, ...SHARE_LIMITS.map(n => el('option', {value: n, text: `${n} MB`})))
    ui.fit = el('span', {class: 'oa-hint ct-fit'})
    ui.shareNote = el('div', {class: 'oa-note ct-sharenote', hidden: true}, ic('info'), el('span'))
    ui.serverNever = el('input', {type: 'checkbox', id: 'clipServerNever'})
    ui.serverRow = el('label', {class: 'ct-server', for: 'clipServerNever', hidden: true}, ui.serverNever, el('span'))
    slot.append(el('div', {class: 'ct-page'},
      ui.banner, ui.note,
      el('div', {class: 'ct-cliprow'},
        el('div', {class: 'ct-tcwrap'}, ui.tc, el('p', {class: 'ct-tccap', text: 'How far back a clip reaches'}), ui.tcHint),
        el('div', {class: 'ct-right'}, ui.stops,
          el('div', {class: 'ct-fillbox'}, el('div', {class: 'ct-fillhead'}, ui.fillHead, ui.fillWhere), ui.fill, ui.ticks))),
      ui.opts,
      el('div', {class: 'ct-sect', text: 'Memory'}), ui.mem,
      el('div', {class: 'ct-two'},
        el('div', {class: 'oa-field'}, el('label', {text: 'Hotkey'}), ui.keys),
        el('div', {class: 'oa-field'}, el('label', {for: 'clipFolder', text: 'Save clips to'}), ui.folder)),
      el('div', {class: 'ct-sect', text: 'Post clips to channel chat'}),
      el('div', {class: 'ct-share'}, ui.share, ui.maxLabel, ui.max, ui.fit),
      ui.shareNote,
      el('ul', {class: 'ct-plain'},
        el('li', {text: 'Never automatic in channels with a password, or after you\'ve left the channel the clip came from.'}),
        el('li', {text: 'If a clip is too big, you can\'t upload there, or the server\'s file space is full, it stays on your PC and you\'re told why.'})),
      ui.serverRow))

    ui.sw.onclick = () => { if (ring) void disarm('off'); else void arm() }
    const roving = (group, pick) => {
      group.addEventListener('click', e => { const n = e.target.closest('[role=radio]'); if (n && group.contains(n) && n.getAttribute('aria-disabled') !== 'true') pick(n) })
      group.addEventListener('keydown', e => {
        const items = [...group.querySelectorAll('[role=radio]')].filter(n => n.getAttribute('aria-disabled') !== 'true')
        const i = items.indexOf(document.activeElement)
        const next = {ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: items.length - 1}[e.key]
        if (next === undefined || i < 0) return
        e.preventDefault()
        const n = items[(next + items.length) % items.length]
        n.focus(); pick(n)
      })
    }
    roving(ui.stops, n => setSeconds(+n.dataset.s))
    roving(ui.opts, n => setMode(n.dataset.mode))
    for (const o of [ui.optVoice, ui.optVideo]) o.addEventListener('keydown', e => { if (e.target === o && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); setMode(o.dataset.mode) } })
    ui.partyRow.addEventListener('click', e => e.stopPropagation())
    ui.party.onclick = () => setParty(!prefs.partyChat)
    roving(ui.source, n => setVideo({source: n.dataset.v}))
    roving(ui.quality, n => setVideo({quality: n.dataset.v}))
    for (const seg of [ui.source, ui.quality]) seg.addEventListener('click', e => e.stopPropagation())
    roving(ui.limits, n => { savePrefs({memLimit: +n.dataset.v}); ring?.worker.postMessage({t: 'config', seconds: prefs.seconds, cap: prefs.memLimit}) })
    roving(ui.share, n => savePrefs({share: n.dataset.v}))
    ui.max.onchange = () => savePrefs({shareMaxMB: +ui.max.value})
    ui.folder.onclick = async () => {
      const r = await api.clips('folder')
      if (r?.error) warn(r.error)
      if (r?.folder) { sysInfo = {...sysInfo, folder: r.folder}; paint() }
    }
    ui.serverNever.onchange = async () => {
      const r = await api.clips('state', {set: {serverShare: ui.serverNever.checked ? 'never' : null}})
      if (r?.server) sysInfo = r
      paint()
    }
    // Opening the page refreshes the folder, memory and encoder facts once.
    new MutationObserver(() => { if (!pane.hidden && $('settings')?.open) void refresh() }).observe(pane, {attributes: true, attributeFilter: ['hidden']})
    $('settings')?.addEventListener('close', () => paint())
  }
  async function refresh() {
    const info = await api.clips('state').catch(() => null)
    if (info && !info.error) sysInfo = info
    for (const k of Object.keys(QUALITIES)) specs[k] = await probe(k)
    paint()
    if (ring) ring.worker.postMessage({t: 'stats', peaks: true})
  }
  function setSeconds(s) {
    if (!STOPS.includes(s)) return
    savePrefs({seconds: s})
    ring?.worker.postMessage({t: 'config', seconds: s, cap: prefs.memLimit})
  }
  function setMode(mode) {
    if (mode === prefs.mode) return
    savePrefs({mode})
    if (ring) void reconcile(ring, {video: true, gesture: navigator.userActivation?.isActive})
  }
  function setVideo(patch) {
    const before = {source: prefs.source, quality: prefs.quality}
    savePrefs(patch)
    if (ring && prefs.mode === 'video' && (before.source !== prefs.source || before.quality !== prefs.quality)) void reconcile(ring, {video: true, gesture: navigator.userActivation?.isActive})
  }
  // Include party chat: any change wipes the ring, so nothing heard before an
  // "off" can end up in a clip saved after it.
  function setParty(on) {
    if (on === prefs.partyChat) return
    savePrefs({partyChat: on})
    if (ring && prefs.mode === 'video') void reconcile(ring, {clear: true})
  }
  // Bytes per second for a choice: measured once 30 s exist, else the target.
  function bps(mode, quality) {
    if (mode !== 'video') return VOICE_BPS
    const spec = specs[quality]
    const voice = prefs.partyChat ? VOICE_BPS : 0
    const target = spec ? spec.bitrate / 8 + voice : QUALITIES[quality].kbps * 1000 * 1.5 / 8 + voice
    const live = ring && lastStats?.rate && lastStats.rateSpan >= 30 && lastStats.video && quality === prefs.quality && prefs.mode === 'video' ? lastStats.rate : null
    return live ?? target
  }
  const project = (mode, quality, seconds) => bps(mode, quality) * seconds
  function maxReach(mode, quality) {
    const fits = STOPS.filter(s => project(mode, quality, s) <= prefs.memLimit)
    return fits.at(-1) ?? 0
  }

  function render() {
    renderTally()
    paint()
  }
  // Everything visible on the settings page, from prefs + the latest stats.
  function paint() {
    if (!slot || !ui.sw) return
    const on = !!ring, s = state(), name = channelName()
    ui.sw.setAttribute('aria-checked', String(on || phase === 'arming'))
    ui.sw.disabled = !s || phase === 'arming'
    ui.sw.title = !s ? 'Connect to a server to turn on Clip That.' : on ? 'Turn off Clip That (clears the buffer)' : 'Turn on Clip That'
    ui.banner.classList.toggle('is-on', on)
    ui.bug.hidden = !on
    const air = onAir()
    ui.bug.classList.toggle('is-rec', !on || air)
    ui.bug.classList.toggle('is-plate', on && !air)
    ui.bannerText.replaceChildren(...(on && ring.flag ? [el('b', {text: 'Clip That is on.'}), ' People in your channel see you as recording, in Soundstage and in official TeamSpeak clients.']
      : on ? [el('b', {text: 'Clip That is on.'}), ' Keeping your game only, without party chat, so nobody sees you as recording.']
      : phase === 'arming' ? [el('b', {text: 'Turning on…'}), wantsFlag() ? ' Asking the server to show you as recording first.' : ' Starting your game capture.']
        : [el('b', {text: 'Clip That is off.'}), s ? ' Nothing is kept.' : ' Nothing is kept. Connect to a server to turn it on.']))
    ui.note.hidden = !note
    if (note) {
      ui.note.replaceChildren(ic(note.kind === 'info' ? 'info' : 'circle-alert'), el('span', {text: note.text}))
      ui.note.classList.toggle('is-info', note.kind === 'info')
    }
    // Length
    const sec = prefs.seconds
    setText(ui.tc, clock(sec))
    setText(ui.tcHint, prefs.mode === 'voice' ? `Voice only uses ${size(project('voice', null, sec))} of memory at this length.`
      : sec >= 300 ? 'Long enough for a full round or a montage.' : `Voice and video use about ${size(project('video', prefs.quality, sec))} of memory at this length.`)
    for (const n of ui.stops.children) {
      const v = +n.dataset.s, checked = v === sec, fits = project(prefs.mode, prefs.quality, v) <= prefs.memLimit
      n.setAttribute('aria-checked', String(checked)); n.tabIndex = checked ? 0 : -1
      if (!fits && !checked) n.setAttribute('aria-disabled', 'true'); else n.removeAttribute('aria-disabled')
      n.title = fits ? `Keep the last ${spoken(v)}` : `${QUALITIES[prefs.quality].label} reaches back ${clock(maxReach(prefs.mode, prefs.quality))} at most with your ${limitText(prefs.memLimit)} limit.`
    }
    // Fill meter
    const reach = on && lastStats ? Math.min(sec, lastStats.reach) : 0
    ui.fillHead.replaceChildren(...(on ? [el('b', {text: `Ready to clip: ${clock(reach)}`}), ` of ${clock(sec)}`] : [el('b', {text: 'Nothing is kept.'})]))
    setText(ui.fillWhere, on ? `Fills while you stay in ${name}. Switching channels clears it.` : 'Turn on Clip That to start keeping the last minutes.')
    ui.done.style.width = `${(reach / sec) * 100}%`
    ui.fill.setAttribute('aria-label', on ? `Ready to clip ${spoken(reach)} of ${spoken(sec)}` : 'Nothing is kept')
    const peaks = on && Array.isArray(lastStats?.peaks) ? lastStats.peaks.slice(-Math.ceil(reach)) : []
    // One 2 px bar every 3 px across the filled part; each shows the loudest second it covers.
    const bars = peaks.length ? Math.max(0, Math.floor((ui.fill.clientWidth || 640) * (reach / sec) / 3)) : 0
    const per = bars ? peaks.length / bars : 1
    while (ui.done.childElementCount > bars) ui.done.lastChild.remove()
    while (ui.done.childElementCount < bars) ui.done.append(el('i'))
    for (let i = 0; i < bars; i++) {
      let p = 0
      for (let k = Math.floor(i * per), end = Math.max(k + 1, Math.floor((i + 1) * per)); k < end; k++) p = Math.max(p, peaks[k] ?? 0)
      ui.done.children[i].style.height = `${Math.max(2, Math.round(Math.min(1, Math.sqrt(Math.max(0, p))) * 30))}px`
    }
    const tickSec = sec <= 30 ? 10 : sec <= 120 ? 30 : 60, marks = []
    for (let t = sec; t > 0; t -= tickSec) marks.push(t)
    ui.ticks.replaceChildren(...marks.map((t, i) => el('span', {style: null, text: i === 0 ? `${clock(t)} ago` : clock(t)})), el('span', {text: 'now'}))
    marks.forEach((t, i) => { ui.ticks.children[i].style.left = `${(1 - t / sec) * 100}%` })
    ui.ticks.lastChild.style.left = '100%'
    // What to keep
    ui.optVoice.setAttribute('aria-checked', String(prefs.mode === 'voice')); ui.optVoice.tabIndex = prefs.mode === 'voice' ? 0 : -1
    ui.optVideo.setAttribute('aria-checked', String(prefs.mode === 'video')); ui.optVideo.tabIndex = prefs.mode === 'video' ? 0 : -1
    setText(ui.optVoice.querySelector('.ct-size'), size(project('voice', null, sec)))
    setText(ui.optVideo.querySelector('.ct-size'), size(project('video', prefs.quality, sec)))
    const q = QUALITIES[prefs.quality]
    setText(ui.videoSub, `${prefs.source === 'stream' ? 'The stream in the big view' : 'Your game'}, ${q.label}${prefs.partyChat ? ', with party chat' : ''}`)
    ui.party.setAttribute('aria-checked', String(prefs.partyChat))
    ui.party.title = prefs.partyChat ? 'Turn off party chat in video clips (clears the buffer)' : 'Turn on party chat in video clips (clears the buffer)'
    setText(ui.partyHint, prefs.partyChat ? 'Everyone you hear and your mic, for the reactions. You show as recording.'
      : prefs.source === 'stream' ? 'The stream only, no party chat. Keeping someone\'s stream still shows you as recording.'
        : 'Your game only. Party chat isn\'t kept, and you don\'t show as recording.')
    for (const n of ui.source.children) { const c = n.dataset.v === prefs.source; n.setAttribute('aria-checked', String(c)); n.tabIndex = c ? 0 : -1 }
    let why = ''
    for (const n of ui.quality.children) {
      const k = n.dataset.v, c = k === prefs.quality, fits = project('video', k, sec) <= prefs.memLimit
      n.setAttribute('aria-checked', String(c)); n.tabIndex = c ? 0 : -1
      if (!fits && !c) n.setAttribute('aria-disabled', 'true'); else n.removeAttribute('aria-disabled')
      if (!fits && !why) why = `${QUALITIES[k].label} reaches back ${clock(maxReach('video', k))} at most.`
    }
    if (project('video', prefs.quality, sec) > prefs.memLimit) why = `${q.label} reaches back ${clock(maxReach('video', prefs.quality))} at most. Raise the memory limit or pick a shorter length.`
    setText(ui.qualityWhy, prefs.mode === 'video' ? why : '')
    // Memory
    const now = on ? lastStats?.bytes ?? 0 : 0, full = project(prefs.mode, prefs.quality, sec), lim = prefs.memLimit
    setText(ui.memNow, memText(now))
    setText(ui.memOf, `in memory now, of your ${limitText(lim)} limit`)
    const half = sysInfo?.memory?.total ? sysInfo.memory.total / 2 : Infinity
    for (const n of ui.limits.children) {
      const b = +n.dataset.v, c = b === lim
      n.setAttribute('aria-checked', String(c)); n.tabIndex = c ? 0 : -1
      n.hidden = b > half && !c
    }
    ui.use.style.width = `${Math.min(100, (now / lim) * 100)}%`
    ui.full.style.left = `${Math.min(100, (now / lim) * 100)}%`
    ui.full.style.width = `${Math.max(0, Math.min(100, (Math.min(full, lim) - now) / lim * 100))}%`
    ui.meter.setAttribute('aria-valuemax', String(Math.round(lim / MiB)))
    ui.meter.setAttribute('aria-valuenow', String(Math.round(now / MiB)))
    ui.meter.setAttribute('aria-valuetext', `${memText(now)} of ${limitText(lim)}; about ${size(full)} when ${clock(sec)} is full`)
    setText(ui.tNow, `Now ${memText(now)}`)
    setText(ui.tFull, `Full at ${clock(sec)}: about ${size(full)}`)
    setText(ui.tLim, `Limit ${limitText(lim)}`)
    ui.factSsd.replaceChildren(el('b', {text: 'Clip That never writes to your SSD.'}), ` The last ${clock(sec)} lives in memory and is cleared when you turn it off or leave the channel. Only clips you save are written to disk.`)
    const spec = specs[prefs.quality], gpu = sysInfo?.gpu, linux = sysInfo?.platform === 'linux'
    const need1080 = project('video', '1080p60', sec)
    let cpu
    if (!spec) cpu = 'Checking which video encoder this PC has.'
    else if (spec.where === 'gpu') cpu = `Records ${spec.label} on your graphics card${gpu ? ` (${gpu})` : ''}, so ${clock(sec)} of ${q.label} fits in about ${size(project('video', prefs.quality, sec))}.`
    else cpu = `Records ${spec.label} on the processor. ${linux ? 'Soundstage on Linux can\'t encode H.265, so video takes more memory.' : 'This PC can\'t encode H.265 on its graphics card, so video takes more memory.'}` +
      (need1080 > lim ? ` ${clock(sec)} of 1080p 60 would need about ${size(need1080)}, more than your ${limitText(lim)} limit, so 1080p 60 is off until you raise it.` : ` ${clock(sec)} of ${q.label} fits in about ${size(project('video', prefs.quality, sec))}.`)
    setText(ui.factCpu, cpu)
    const mem = sysInfo?.memory
    setText(ui.factPc, mem ? `This PC has ${memText(mem.total)} of memory, ${memText(mem.free)} free right now. If it runs low, Clip That keeps less time instead of using the disk, and tells you.`
      : 'If memory runs low, Clip That keeps less time instead of using the disk, and tells you.')
    // Hotkey + folder
    const bind = hotkeys?.prefs?.binds?.clip?.global, global = !!hotkeys?.prefs?.global
    const keyParts = bind && global ? hotkeys.label(bind).split('+') : []
    ui.keys.replaceChildren(...(keyParts.length ? keyParts.map(k => el('span', {class: 'oa-kbd', text: k})) : [el('span', {class: 'oa-hint', text: bind ? 'Global keys are off' : 'Not set'})]),
      el('button', {type: 'button', class: 'oa-btn oa-btn--quiet', text: 'Change', onclick: () => openKeybinds?.()}))
    const folder = sysInfo?.folder
    setText(ui.folder.firstChild, folder ? `${folder.name}${Number.isFinite(folder.free) && folder.free !== null ? `, ${size(folder.free)} free` : ''}` : 'Videos, Soundstage Clips')
    // Posting
    for (const n of ui.share.children) { const c = n.dataset.v === prefs.share; n.setAttribute('aria-checked', String(c)); n.tabIndex = c || (prefs.share === null && n.dataset.v === 'auto') ? 0 : -1 }
    ui.max.value = String(prefs.shareMaxMB)
    const showMax = prefs.share === 'auto'
    ui.maxLabel.hidden = ui.max.hidden = !showMax
    const limitB = prefs.shareMaxMB * MB, clipB = project(prefs.mode, prefs.quality, sec)
    const fitSec = Math.floor(limitB / bps(prefs.mode, prefs.quality))
    setText(ui.fit, prefs.share === null ? 'Not chosen yet. You\'ll be asked after your first clip.'
      : prefs.share === 'off' ? 'Clips stay on your PC.' : prefs.share === 'ask' ? 'Each saved clip offers Post.'
        : prefs.mode === 'voice' ? (project('voice', null, 480) <= limitB ? 'Every voice clip up to 8:00 fits.' : `Voice clips over ${clock(fitSec)} stay on your PC.`)
          : `With video, clips over ${clock(fitSec)} stay on your PC.`)
    const over = prefs.share !== 'off' && prefs.mode === 'video' && clipB > limitB
    ui.shareNote.hidden = !over
    if (over) setText(ui.shareNote.lastChild, `A ${clock(sec)} clip with video is about ${size(clipB)}, so it stays on your PC even with automatic posting (your limit is ${prefs.shareMaxMB} MB). Trim it in the clip editor, or share a voice-only clip.`)
    const server = sysInfo?.server
    ui.serverRow.hidden = !s || !server
    if (s && server) {
      ui.serverNever.checked = server.share === 'never'
      setText(ui.serverRow.lastChild, `Never post clips on ${s.server || 'this server'}`)
    }
  }

  // ---------------------------------------------------------- chat card
  const CARD = /^\[Soundstage Clip\] (?:clips\/)?([\p{L}\p{N}_ .()-]{1,160}\.(webm|mp4)) · (\d{1,2}:\d{2}) · (\d{1,4}(?:\.\d)? (?:KB|MB|GB))$/u
  const toBytes = t => { const [n, u] = t.split(' '); return +n * {KB: 1e3, MB: 1e6, GB: 1e9}[u] }
  registerDecorator((body, {text, message}) => {
    const s = state()
    if (!s || !message || message.room !== s.channel) return
    const m = CARD.exec(text)
    if (!m) return
    // Only from someone in this channel right now (or yourself).
    const sender = message.own || s.people.some(p => p.id === message.from && p.name === message.author && p.channel === s.channel)
    if (!sender) return
    body.append(card({name: m[1], ext: m[2], dur: m[3], sizeText: m[4], bytes: toBytes(m[4]), channelName: channelName()}))
  })
  function card(c) {
    const stamp = /(\d{8})-(\d{2})(\d{2})\d{2}(?:-\d+)?\.\w+$/.exec(c.name)
    const when = stamp ? `${stamp[2]}:${stamp[3]}` : ''
    const kind = c.ext === 'mp4' ? 'video' : 'voice'
    const pl = el('button', {type: 'button', class: 'pl is-play', 'aria-label': 'Play clip'}, ic('play'))
    const chip = el('span', {class: 'oa-bug is-off', text: c.dur})
    const meta = el('small', {text: `${c.channelName}${when ? ' ' + when : ''}, ${kind}, ${c.sizeText}`})
    const line = el('small', {text: 'Loads when you press play'})
    const bd = el('div', {class: 'bd'}, el('b', {}, 'Replay', chip), meta, line)
    const node = el('div', {class: 'oa-clip ct-card', 'data-clip': c.name}, pl, bd)
    let media = null, url = null, playId = null, abort = null
    const acts = el('div', {class: 'act'})
    const saveCopy = async (andEdit) => {
      const r = await api.clips('open', {saveRemote: {name: c.name, sizeText: c.sizeText}})
      if (!r || r.error) return warn(r?.error || 'Could not save the clip.')
      if (r.missing) return missing()
      toast({title: `Saved ${r.name}`, body: `In ${r.folder}.`, iconName: 'download', actions: [btn('Show in folder', () => void api.clips('open', {clipId: r.clipId}), {iconName: 'folder-open'})]})
      if (andEdit && r.handle) window.soundstageEditor?.open({handleId: r.handle, name: r.name})
    }
    acts.append(btn('Save', () => void saveCopy(false), {iconName: 'download'}))
    if (typeof window.soundstageEditor?.open === 'function') acts.append(btn('Edit a copy', () => void saveCopy(true), {iconName: 'scissors'}))
    bd.append(acts)
    function stuck(textLine) {
      node.classList.add('is-stuck'); pl.replaceChildren(ic('film')); pl.disabled = true; pl.setAttribute('aria-label', 'Can\'t play here')
      line.textContent = textLine
      acts.replaceChildren(btn('Save to watch', () => void saveCopy(false), {iconName: 'download'}))
    }
    function missing() {
      node.classList.add('is-err'); pl.replaceChildren(ic('circle-alert')); pl.disabled = true; pl.setAttribute('aria-label', 'Not found')
      meta.textContent = 'Not in this channel\'s Files any more.'; line.textContent = 'It may have been deleted.'
      acts.replaceChildren()
    }
    if (c.bytes > INLINE_MAX) stuck('Too big to play here.')
    pl.onclick = async () => {
      if (media) { if (media.paused) void media.play(); else media.pause(); return }
      if (abort) { abort.cancelled = true; abort = null; pl.replaceChildren(ic('play')); line.textContent = 'Loads when you press play'; return }
      const job = abort = {cancelled: false}
      pl.replaceChildren(ic('x')); pl.setAttribute('aria-label', 'Cancel'); pl.classList.remove('is-play')
      line.replaceChildren('Loading')
      const r = await api.clips('play', {remote: {name: c.name, sizeText: c.sizeText}})
      if (job.cancelled) return
      if (!r || r.error) { abort = null; pl.replaceChildren(ic('play')); pl.classList.add('is-play'); line.textContent = r?.error || 'Could not load the clip.'; return }
      if (r.missing) { abort = null; return missing() }
      if (r.tooBig) { abort = null; return stuck('Too big to play here.') }
      playId = r.playId
      const parts = [], bar = el('span', {class: 'oa-load'}, el('i')), loaded = el('span', {text: `Loading 0 KB of ${size(r.size)}`}), scrub = el('div', {class: 'scrub'}, loaded, bar)
      line.replaceWith(scrub)
      for (let at = 0; at < r.size; at += 4 * MiB) {
        const end = Math.min(r.size, at + 4 * MiB), part = await api.clips('play', {playId, start: at, end})
        if (job.cancelled || !part?.bytes) { scrub.replaceWith(line); line.textContent = part?.error || 'Loads when you press play'; abort = null; pl.replaceChildren(ic('play')); pl.classList.add('is-play'); return }
        parts.push(part.bytes)
        bar.firstChild.style.width = `${Math.round(end / r.size * 100)}%`
        loaded.textContent = `Loading ${size(end)} of ${size(r.size)}`
      }
      abort = null
      url = URL.createObjectURL(new Blob(parts, {type: r.type}))
      media = el(kind === 'video' ? 'video' : 'audio', {class: 'ct-media', preload: 'auto'})
      if (kind === 'video') media.playsInline = true
      media.src = url
      const cur = document.createTextNode('0:00'), total = document.createTextNode(c.dur)
      bar.firstChild.style.width = '0%'
      scrub.replaceChildren(el('span', {}, cur), bar, el('span', {}, total))
      // Video shows under the card; audio stays in the card (hidden), so it
      // stops with the message when the chat is cleared.
      if (kind === 'video') node.after(media)
      else node.append(media)
      media.addEventListener('timeupdate', () => {
        cur.textContent = clock(media.currentTime)
        if (Number.isFinite(media.duration) && media.duration > 0) { total.textContent = clock(media.duration); bar.firstChild.style.width = `${(media.currentTime / media.duration) * 100}%` }
      })
      bar.addEventListener('click', e => { const box = bar.getBoundingClientRect(); if (Number.isFinite(media.duration)) media.currentTime = (e.clientX - box.left) / box.width * media.duration })
      media.addEventListener('play', () => { pl.replaceChildren(ic('pause')); pl.setAttribute('aria-label', 'Pause'); pl.classList.add('is-play') })
      media.addEventListener('pause', () => { pl.replaceChildren(ic('play')); pl.setAttribute('aria-label', 'Play clip') })
      media.addEventListener('error', () => {
        media.remove(); media = null; URL.revokeObjectURL(url)
        stuck(/\.mp4$/.test(c.name) ? 'H.265 video doesn\'t play on this PC.' : 'This clip doesn\'t play on this PC.')
      }, {once: true})
      void media.play().catch(() => {})
    }
    return node
  }

  // ---------------------------------------------------------- wiring
  hotkeys?.on?.('clip', () => void save('hotkey'))
  render()
  return {
    // app.js: every roster/state update while connected.
    update() {
      const s = state()
      if (ring && s && s.channel !== ring.chan) wipe()
      ring?.video?.follow?.()
      render()
    },
    // app.js reset(): disconnect, kick, window going away. Synchronous: the
    // worker (and every byte it held) is gone before this returns.
    reset() {
      if (ring) void disarm('disconnect')
      note = null; sysInfo = sysInfo ? {...sysInfo, server: null} : null
      ask = null
      stack.replaceChildren()
      render()
    },
    save: () => save('api'),
    get armed() { return !!ring },
  }
}
