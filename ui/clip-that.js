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
//  - Hands-free (design-voice-trigger-027): "Say “clip that” to save" and
//    "Mark big moments" are off by default. While Clip That is on with
//    either switched on, main runs the Clip Ears utility process (clip-ears.mjs)
//    on the Opus packets you already sent (and, with "Anyone in the channel"
//    while you show as recording, on friends' received packets). A phrase
//    saves through the same path as the hotkey: one hands-free save per 10 s,
//    a friend's trigger wins an echo within 1.5 s and never auto-posts, your
//    own auto-post waits 5 s for Undo (paused while pointer or focus is on
//    the toast). A big moment is only a mark: the replay worker holds its
//    0:30 in memory for the Moments popover in the channel header.
import {icon} from './icons.js'
import {chooseSource} from './share.js'
import {registerDecorator} from './rich-message.js'
import {startClipTest} from './clip-test.js'
import {openServerTools} from './server-admin.js'
import {tip} from './tooltip.js'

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
// Inline styles through the CSSOM (the page CSP has no 'unsafe-inline' for a style attribute).
function css(node, props) {
  for (const [k, v] of Object.entries(props)) node.style.setProperty(k, v)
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
  check: 'M20 6 9 17l-5-5',
  'undo-2': 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11',
  'rotate-ccw': 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5',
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
    // Hands-free: both off until chosen; Only my voice and Medium by default.
    handsFree: v.handsFree === true,
    scope: v.scope === 'anyone' ? 'anyone' : 'self',
    sensitivity: SENSITIVITY.includes(v.sensitivity) ? v.sensitivity : 'medium',
    moments: v.moments === true,
  }
}
const SENSITIVITY = ['low', 'medium', 'high']
const VOICE_COOLDOWN_MS = 10000
const ECHO_MS = 1500
const UNDO_MS = 5000
const TEST_MS = 60000
const QUIET_MS = 20000
// Curly quotes in copy (V11); the plain form only where they can't go.
const PHRASE = '“clip that”'
// Hands-free copy (design-voice-trigger-027 §3.2, exact).
const SAY_HINT = `Saves the same clip as your hotkey. Soundstage listens only for those two words, on this PC, while Clip That is on. It doesn't write down or send anything you say. Works best in a sentence, like “oh, clip that!”`
const MOMENTS_HINT = 'When you laugh or shout, Clip That marks the moment instead of saving a file, and keeps 0:30 of it in memory. Pick the ones worth keeping from Moments in the channel header. Only your own voice is measured.'
const SENS_HINT = {low: 'Fewest accidental saves. You may need to say it twice.', medium: 'Recommended. Rarely saves by accident.', high: 'Catches more, and now and then “click that” too.'}
const ANYONE_WHY = 'Anyone needs Include party chat, so other voices are heard only while you show as recording.'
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
export function createClipThat({api, voice, state, call, hotkeys, tally, warn, openSettings, openKeybinds, soundboard}) {
  let prefs = loadPrefs()
  let ring = null           // the armed buffer (one at a time)
  let phase = 'off'         // off | arming | on
  let note = null           // {kind:'refused'|'error'|'low', text}
  let lastStats = null, sysInfo = null, specs = {}
  let lastSave = -Infinity, saveJob = null
  // Hands-free state (design-voice-trigger-027); its code is the "hands-free" section below.
  const hfs = {ears: {state: 'off', reason: '', running: false, testing: false}, sent: '', boardTx: false,
    lastVoice: -Infinity, lastPeer: -Infinity, pendingSelf: 0, undo: null, metrics: null, metricsTimer: 0,
    list: [], held: 0, rows: new Map(), pop: null, popClosedAt: -Infinity, slotDown: -1, queue: [], restarting: false, test: null, asking: false}
  const hf = {moments: m => onMoments(m), momentWall: id => (hfs.list.find(x => x.id === id) ?? hfs.rows.get(id))?.wall ?? Date.now()}
  // Told after every change of what status (at the end) reports.
  const watchers = new Set()
  const told = () => { for (const fn of watchers) fn() }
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
  // body: text, or a list of nodes/strings (a bold .vt-who lead); extra: a
  // node under the body (the auto-post countdown rule).
  const para = body => !body ? null : Array.isArray(body) ? el('p', {}, ...body) : el('p', {text: body})
  function toast({title, iconName = 'history', body, extra = null, actions = [], attn = false, ask = false, progress = null, sticky = false, role}) {
    const close = el('button', {type: 'button', class: 'oa-icbtn x', 'aria-label': 'Dismiss', title: 'Dismiss'}, ic('x'))
    const head = el('div', {class: 'oa-toast__hd'}, ic(iconName), el('span', {class: 'ct-title', text: title}), close)
    const bar = progress === null ? null : el('div', {class: 'oa-load'}, el('i'))
    const node = el('div', {class: `oa-toast oa-enter${attn ? ' is-attn' : ''}${ask ? ' is-ask' : ''}${sticky ? ' is-sticky' : ''}`, role: role ?? (ask ? 'dialog' : attn ? 'alert' : 'status'), 'aria-label': ask ? title : null},
      head, para(body), extra, bar, actions.length ? el('div', {class: 'act'}, ...actions) : null)
    const t = {node, bar, head, timer: 0, closed: false, sticky,
      // A sticky toast (saving, a countdown) waits; unstick() starts the normal 6 s.
      unstick() { t.sticky = false; node.classList.remove('is-sticky'); t.arm() },
      set title(v) { setText(head.querySelector('.ct-title'), v) },
      set icon(name) { head.firstChild.replaceWith(ic(name)) },
      set body(v) { const p = para(v), old = node.querySelector(':scope>p'); if (old && p) old.replaceWith(p); else if (old) old.remove(); else if (p) head.after(p) },
      set progress(p) { if (bar) bar.firstChild.style.width = `${Math.round(Math.min(1, Math.max(0, p)) * 100)}%` },
      close() { if (t.closed) return; t.closed = true; clearTimeout(t.timer); node.remove(); t.onclose?.() },
      actions(list) { node.querySelector(':scope>.act')?.remove(); if (list.length) node.append(el('div', {class: 'act'}, ...list)) },
      arm() {
        clearTimeout(t.timer)
        if (ask || t.sticky) return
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
    endHandsFree()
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
      // A part of a save that was cancelled or failed is refused, so the worker stops.
      case 'chunk': if (saveJob?.id === m.id) void saveJob.message(m); else r.worker.postMessage({t: 'ack', id: m.id, n: m.n, error: CANCELLED}); break
      case 'save-begin': case 'progress': case 'saved': case 'save-error': saveJob?.message(m); break
      case 'moments': if (ring === r) hf.moments(m); break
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
    // Held moments go with the ring, at once (the worker drops them too).
    endHandsFree()
    wipeRing(r)
    if (r.video?.kind === 'stream') queueMicrotask(() => r.video?.follow?.())
    paint()
  }

  // ---------------------------------------------------------- saving
  // from: 'hotkey' | 'tally' | 'callbar' | 'api' | 'voice' | 'moment'.
  // opts.trigger {who:'self'|'peer', name}: a hands-free save (ear toasts).
  // opts.moment: a held moment's id (0:30; no toasts unless it fails;
  // opts.onProgress(p) drives its popover row). Resolves {ok, c} or {ok:false, error}.
  async function save(from = 'hotkey', opts = {}) {
    const r = ring
    if (!r) {
      if (state() && !opts.moment) toast({title: 'Clip That is off', body: 'Turn it on in Settings, Clip That. It keeps the last minutes ready in memory.', iconName: 'history',
        actions: [btn('Open Clip That', () => openSettings())]})
      return {ok: false, error: 'Clip That is off.'}
    }
    const now = performance.now()
    if (saveJob || (!opts.moment && now - lastSave < DEBOUNCE_MS)) return {ok: false, error: 'busy'}
    if (!opts.moment) lastSave = now
    const trigger = opts.trigger ?? null, moment = typeof opts.moment === 'string' ? opts.moment : null
    const seconds = moment ? 30 : Math.min(prefs.seconds, Math.max(1, r.stats?.reach ?? prefs.seconds))
    const lead = trigger ? [whoSaid(trigger)] : null
    // A moment's row shows its own progress; a voice save says who said it.
    const t = moment ? silentToast() : toast({title: `Saving ${clock(seconds)} clip, 0%`, progress: 0, sticky: true, iconName: trigger ? 'ear' : 'history', body: lead})
    const id = crypto.randomUUID(), chan = String(r.chan)
    let mainId = null, begun = null, closed = false, settle
    const outcome = new Promise(res => { settle = res })
    const job = saveJob = {ring: r, id, left: false, moment,
      async message(m) {
        if (m.id !== id || closed) return
        if (m.t === 'progress') { t.title = `Saving ${clock(seconds)} clip, ${Math.round(m.p * 100)}%`; t.progress = m.p; opts.onProgress?.(m.p) }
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
        // A cancelled moment save says nothing; any other failure says which.
        if (text !== CANCELLED) toast({title: 'Clip not saved', body: moment ? [`The moment from ${ago(hf.momentWall(moment))}: `, text] : text, attn: true, iconName: 'circle-alert'})
        settle({ok: false, error: text})
      },
    }
    // The ext is fixed by what the ring holds; tell main before the first part.
    r.worker.postMessage({t: 'save', id, seconds, moment})
    async function finish(m) {
      if (closed) return
      // Main must know the real kind: a "video" ring without frames saves voice.
      if (!mainId) { job.fail('Nothing to save yet.'); return }
      const c = await api.clips('save', {op: 'commit', id: mainId, duration: m.duration})
      closed = true; saveJob = null
      t.close()
      if (!c || c.error) {
        toast({title: 'Clip not saved', body: c?.error || 'Could not save the clip.', attn: true, iconName: 'circle-alert'})
        return settle({ok: false, error: c?.error || 'Could not save the clip.'})
      }
      const clip = {...c, duration: m.duration, kind: m.kind, video: m.video, channel: chan, channelName: channelName(), left: job.left}
      settle({ok: true, c: clip, posted: saved(clip, {trigger, moment})})
    }
    return outcome
  }
  const CANCELLED = 'Cancelled.'
  // A stand-in for the saving toast of a moment (its popover row shows progress).
  const silentToast = () => ({set title(v) {}, set progress(v) {}, close() {}})
  const whoSaid = trigger => el('b', {class: 'vt-who', text: trigger.who === 'peer' ? `${trigger.name || 'Someone'} said ${PHRASE}.` : `You said ${PHRASE}.`})
  function ago(wall) {
    const m = Math.max(0, Math.round((Date.now() - wall) / 60000))
    return m < 1 ? 'just now' : `${m} min ago`
  }
  // A clip is on disk. Then: the ask-once question, or the remembered choice.
  // Hands-free (V5-V7): your own phrase follows the choice, an automatic post
  // waiting 5 s for Undo; a friend's phrase is never posted for you. A held
  // moment (a deliberate Save in the Moments popover) follows the choice with
  // no wait and no toast. Returns a promise of the outcome line for moments.
  function saved(c, {trigger = null, moment = null} = {}) {
    const edit = typeof window.soundstageEditor?.open === 'function' && c.handle
    const friend = trigger?.who === 'peer'
    const waiting = moment ? 0 : unsavedMoments().length
    let t = null
    const post = () => btn(`Post to #${c.channelName}`, () => void postClip(c, false, t), {iconName: 'upload'})
    const actions = () => [
      waiting ? btn('Review', () => openPop(), {iconName: 'flag'}) : null,
      trigger && (friend || prefs.share === 'ask') ? post() : null,
      btn('Play', () => void api.clips('open', {clipId: c.clipId, how: 'play'}).then(r => r?.error && warn(r.error)), {iconName: 'play'}),
      btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}).then(r => r?.error && warn(r.error)), {iconName: 'folder-open'}),
      edit ? btn('Edit', () => window.soundstageEditor.open({handleId: c.handle, name: c.name}), {iconName: 'scissors'}) : null,
      !trigger && prefs.share === 'ask' ? post() : null,
    ].filter(Boolean)
    const title = `Clip saved, ${clock(c.duration)}, ${size(c.bytes)}`
    if (moment) {
      if (prefs.share === 'auto') return postClip(c, true, null, {quiet: true})
      if (prefs.share === null) { const t0 = toast({title, actions: actions()}); askOnce(c, t0, actions) }
      return Promise.resolve('Saved on this PC')
    }
    const lead = trigger ? whoSaid(trigger) : null
    const waitText = waiting ? `${waiting} big moment${waiting === 1 ? ' is' : 's are'} waiting.` : ''
    if (friend) {
      overlayLine(`${trigger.name || 'Someone'} said ${PHRASE}. Saved, ${clock(c.duration)}`)
      t = toast({title, iconName: 'ear', body: [lead, ' Saved on your PC only, so chat doesn\'t get two copies.', waitText ? ` ${waitText}` : ''], actions: actions()})
      return Promise.resolve('Saved on this PC')
    }
    if (trigger && prefs.share === 'auto') return countdown(c, {title, lead, actions})
    t = toast({title, iconName: trigger ? 'ear' : 'history', body: trigger ? [lead, waitText ? ` ${waitText}` : ''] : waitText || null, actions: actions()})
    if (prefs.share === null) askOnce(c, t, actions)
    else if (prefs.share === 'auto') void postClip(c, true, t)
    return Promise.resolve('Saved on this PC')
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
  // Resolves the outcome line (a moment's row shows it); quiet: no toasts
  // (the Moments popover row says what happened instead).
  async function postClip(c, auto, saveToast, {quiet = false} = {}) {
    const r = auto ? await api.clips('save', {op: 'post', clipId: c.clipId, maxBytes: prefs.shareMaxMB * MB}) : await api.clips('share', {clipId: c.clipId})
    if (!r || r.error) {
      if (!quiet) toast({title: 'Saved on your PC only', body: r?.error || REASONS.failed(c), attn: true, iconName: 'circle-alert'})
      return r?.error || REASONS.failed(c)
    }
    if (r.posted) {
      saveToast?.close()
      if (!quiet) toast({title: `Posted to #${c.channelName}, ${size(c.bytes)}`, iconName: 'upload'})
      return `Posted to #${c.channelName}`
    }
    if (r.reason === 'server-off') return 'Saved on this PC'
    if (r.paused && auto) return 'Saved on this PC. Posting is paused until you reconnect.'   // already said once this connection
    if (r.first && (r.reason === 'permission' || r.reason === 'quota')) { if (!quiet) void refusedNotice(c, r.reason); return REASONS[r.reason](c) }
    const body = r.reason === 'size' ? `${size(c.bytes)} is over your ${prefs.shareMaxMB} MB posting limit.` : (REASONS[r.reason] ?? REASONS.failed)(c)
    if (!quiet) toast({title: 'Saved on your PC only', body, attn: true, iconName: 'circle-alert',
      actions: [r.reason === 'failed' ? btn('Retry', () => void postClip(c, false)) : null, btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}), {iconName: 'folder-open'})].filter(Boolean)})
    return body
  }
  // One quiet notice per server and connection; automatic posting pauses
  // until the next connect. Admins get a way to the setting that fixes it.
  async function refusedNotice(c, reason) {
    const admin = await api.serverClips?.('state').then(r => !!r?.value?.admin).catch(() => false)
    const t = toast({title: 'Saved on your PC only', iconName: 'circle-alert', attn: true,
      body: reason === 'quota' ? 'The server\'s file space is full, so clips stay on your PC. Posting is paused until you reconnect.'
        : 'This server doesn\'t let members share clips. Saved to your PC. Posting is paused until you reconnect.',
      // Server tools has no header button any more: open it at Clips and files.
      actions: [admin ? btn('Open Server tools', () => { t.close(); openServerTools('clips') }) : null, btn('Show in folder', () => void api.clips('open', {clipId: c.clipId}), {iconName: 'folder-open'})].filter(Boolean)})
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
    // The word CLIP (wave030-expanded SPEC §1), built once.
    callBtn.classList.add('oa-key')
    callBtn.replaceChildren(el('span', {text: 'CLIP'}))
    callBtn.removeAttribute('title')
    callBtn.onclick = () => ring ? void save('callbar') : openSettings()
  }
  // Red (on air) while the server shows you recording or you asked it to
  // (party chat or someone's stream); armed for your game alone, nobody is
  // told or included, so the bugs use the plate (On Air Q1).
  const onAir = () => !!ring && (ring.flag || wantsFlag())
  // Seconds a clip saved now can go back: less than chosen when memory is low.
  const reaches = () => ring?.effCap ? Math.min(prefs.seconds, ring.stats?.rate ? ring.effCap / ring.stats.rate : prefs.seconds) : prefs.seconds
  function renderTally() {
    if (!ring) {
      tally.set('clip', null)
      tally.navBug('settingsTabClip', null)
    } else {
      const text = clock(reaches()), tone = onAir() ? 'rec' : 'plate'
      tally.set('clip', {tone, icon: 'history', text: `Clip ${text}`, short: text,
        label: clipLabel(text, tone), title: hfLabel(text) ?? `Save the last ${text}. Right-click for Clip That settings.`, action: () => void save('tally')})
      tally.navBug('settingsTabClip', 'Rec', tone)
      const bug = tally.slot('clip')
      if (bug && !bug.dataset.ctMenu) { bug.dataset.ctMenu = '1'; bug.addEventListener('contextmenu', e => { e.preventDefault(); openSettings() }) }
    }
    if (callBtn) {
      callBtn.hidden = !state()
      callBtn.setAttribute('aria-pressed', String(!!ring))
      const label = ring ? hfLabel(clock(prefs.seconds)) ?? 'Clip That: save the last minutes' : 'Clip That (off): open settings'
      if (callBtn.getAttribute('aria-label') !== label) callBtn.setAttribute('aria-label', label)
      // Outlined = off; plate = your game only (nobody told); red = party chat or a watched stream (others see you recording).
      const party = !!ring && onAir(), len = clock(prefs.seconds), key = keyName('clip') || ''
      callBtn.classList.toggle('is-rec', party)
      callBtn.classList.toggle('is-plate', !!ring && !party)
      tip(callBtn, !ring ? {name: 'Clip That is off', what: 'Turn it on to save the last minutes of your game whenever something good happens.'}
        : party ? {name: 'Save a clip', key, tone: 'rec', what: `Saves the last ${len} of your game and this call to Videos. Kept in memory only until you save. Others see that you’re recording.`}
        : {name: 'Save a clip', key, what: `Saves the last ${len} of your game to Videos. Nobody else is included or told.`})
    }
    momentsTally()
    told()
  }
  // §5.1: with hands-free on, the Clip bug's label and tooltip say how to save (no new colour).
  function hfLabel(text) {
    if (!ring || !prefs.handsFree) return null
    const key = keyName('clip'), e = hfs.ears.state
    if (e === 'stopped' || e === 'failed') return `Clip That on: the last ${text} is kept in memory. Hands-free stopped${key ? `; press ${key} to save` : ''}.`
    return `Clip That on: the last ${text} is kept in memory. Say ${PHRASE}${key ? ` or press ${key}` : ''} to save.`
  }
  function clipLabel(text, tone) {
    return hfLabel(text) ?? `Clip That on: the last ${text} is kept in memory${tone === 'plate' ? ', your game only. Nobody sees you as recording' : ''}. Save a clip`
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
    // Ids clipLen … clipSens anchor Settings search (ui/settings-index.js).
    ui.stops = el('div', {class: 'ct-stops', role: 'radiogroup', 'aria-label': 'Clip length', id: 'clipLen'},
      ...STOPS.map(s => el('button', {type: 'button', class: 'ct-stop', role: 'radio', 'data-s': s, 'aria-label': spoken(s), text: clock(s)})))
    ui.fillHead = el('span'); ui.fillWhere = el('span', {class: 'ct-where'})
    ui.done = el('div', {class: 'done'})
    ui.fill = el('div', {class: 'ct-fill', role: 'img'}, ui.done, el('span', {class: 'now'}))
    ui.ticks = el('div', {class: 'ct-ticks', 'aria-hidden': 'true'})
    ui.optVoice = el('div', {class: 'ct-opt', role: 'radio', tabindex: '0', 'data-mode': 'voice'}, el('span', {class: 'oa-radio'}),
      el('div', {}, el('b', {text: 'Voice only'}), el('small', {text: 'Everyone you hear, mixed'})), el('em', {}, el('span', {class: 'ct-size'}), el('small', {text: 'in memory'})))
    ui.videoSub = el('small')
    ui.source = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Video', id: 'clipSource'},
      el('span', {role: 'radio', tabindex: '-1', 'data-v': 'screen', text: 'My game'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'stream', text: 'Stream I watch'}))
    ui.quality = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Quality', id: 'clipQuality'},
      ...Object.entries(QUALITIES).map(([k, q]) => el('span', {role: 'radio', tabindex: '-1', 'data-v': k, text: q.label})))
    ui.qualityWhy = el('span', {class: 'oa-hint ct-why'})
    // Include party chat (video clips; Voice only is party chat already).
    ui.party = el('button', {type: 'button', role: 'switch', class: 'oa-switch', id: 'clipParty', 'aria-checked': 'true', 'aria-labelledby': 'clipPartyLabel', 'aria-describedby': 'clipPartyHint'})
    ui.partyHint = el('small', {id: 'clipPartyHint'})
    ui.partyRow = el('div', {class: 'ct-party'}, ui.party, el('div', {}, el('b', {id: 'clipPartyLabel', text: 'Include party chat'}), ui.partyHint))
    ui.optVideo = el('div', {class: 'ct-opt', role: 'radio', tabindex: '0', 'data-mode': 'video'}, el('span', {class: 'oa-radio'}),
      el('div', {}, el('b', {text: 'Voice and video'}), ui.videoSub), el('em', {}, el('span', {class: 'ct-size'}), el('small', {text: 'in memory'})),
      el('div', {class: 'sub'}, ui.source, ui.quality, ui.qualityWhy, ui.partyRow))
    ui.opts = el('div', {class: 'ct-opts', role: 'radiogroup', 'aria-label': 'What to keep', id: 'clipKeepMode'}, ui.optVoice, ui.optVideo)
    // Memory block (media-studio §8).
    ui.memNow = el('b'); ui.memOf = el('span')
    ui.limits = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Memory limit', id: 'clipMemLimit'},
      ...LIMITS.map(b => el('span', {role: 'radio', tabindex: '-1', 'data-v': b, text: limitText(b)})))
    ui.use = el('i', {class: 'use'}); ui.full = el('i', {class: 'full'})
    ui.meter = el('div', {class: 'cm-meter', role: 'meter', 'aria-label': 'Clip That memory', 'aria-valuemin': '0'}, ui.use, ui.full, el('i', {class: 'lim'}))
    ui.tNow = el('span'); ui.tFull = el('b'); ui.tLim = el('span')
    ui.factCpu = el('span'); ui.factPc = el('span'); ui.factSsd = el('span')
    ui.mem = el('div', {class: 'cm', id: 'clipMem'},
      el('div', {class: 'cm-now'}, ui.memNow, ui.memOf), ui.limits, ui.meter,
      el('div', {class: 'cm-ticks'}, ui.tNow, el('span', {}, ui.tFull), ui.tLim),
      el('div', {class: 'cm-facts'}, el('div', {class: 'cm-fact'}, ic('memory-stick'), ui.factSsd), el('div', {class: 'cm-fact'}, ic('cpu'), ui.factCpu), el('div', {class: 'cm-fact'}, ic('gauge'), ui.factPc)))
    ui.keys = el('div', {class: 'ct-kbds', id: 'clipHotkey'})
    ui.folder = el('button', {type: 'button', class: 'oa-input ct-folder', id: 'clipFolder', title: 'Choose where clips are saved'}, el('span', {text: 'Videos'}), ic('folder', 'ic'))
    ui.share = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-label': 'Post clips to channel chat', id: 'clipPost'},
      el('span', {role: 'radio', tabindex: '-1', 'data-v': 'auto', text: 'Automatically'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'ask', text: 'Ask each time'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'off', text: 'Never'}))
    ui.maxLabel = el('span', {class: 'oa-hint', text: 'when the clip is under'})
    ui.max = el('select', {class: 'ct-max', 'aria-label': 'Posting limit', id: 'clipPostLimit'}, ...SHARE_LIMITS.map(n => el('option', {value: n, text: `${n} MB`})))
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
      el('div', {class: 'ct-two'},
        el('div', {class: 'oa-field'}, el('label', {text: 'Hotkey'}), ui.keys),
        el('div', {class: 'oa-field'}, el('label', {for: 'clipFolder', text: 'Save clips to'}), ui.folder)),
      // Hands-free (design-voice-trigger-027 V1): how a clip gets saved, then where it goes.
      ui.hfHead = el('div', {class: 'ct-sect', id: 'clipHandsHead', text: 'Hands-free'}),
      ui.hfSlot = el('div'),
      el('div', {class: 'ct-sect', text: 'Post clips to channel chat'}),
      el('div', {class: 'ct-share'}, ui.share, ui.maxLabel, ui.max, ui.fit),
      ui.shareNote,
      el('ul', {class: 'ct-plain'},
        el('li', {text: 'Never automatic in channels with a password, or after you\'ve left the channel the clip came from.'}),
        el('li', {text: 'If a clip is too big, you can\'t upload there, or the server\'s file space is full, it stays on your PC and you\'re told why.'}),
        el('li', {text: `Hands-free: only clips you said ${PHRASE} for. Someone else's ${PHRASE} is never posted for you.`})),
      ui.serverRow,
      // Memory is reference material: last (V1).
      el('div', {class: 'ct-sect', text: 'Memory'}), ui.mem))

    // Turning off with held moments asks first (P3); Esc there keeps it on.
    ui.sw.onclick = () => {
      if (!ring) return void arm()
      if (hfs.asking) return ui.banner.querySelector('.vt-ask__acts .oa-btn--primary')?.focus({preventScroll: true})
      if (unsavedMoments().length) return askOff()
      void disarm('off')
    }
    ui.banner.addEventListener('keydown', e => { if (hfs.asking && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keepOn() } })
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
    ui.hfSlot.replaceWith(buildHandsFree(roving))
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
    new MutationObserver(() => { if (!pane.hidden && $('settings')?.open) void refresh(); else if (pane.hidden) stopTest(); pollMetrics() }).observe(pane, {attributes: true, attributeFilter: ['hidden']})
    // Closing Settings ends a Test (the microphone is released at once).
    $('settings')?.addEventListener('close', () => { stopTest(); pollMetrics(); paint() })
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
    syncEars()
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
    if (on && hfs.asking) paintAsk()
    else unAsk()
    if (!(on && hfs.asking)) ui.bannerText.replaceChildren(...(on && ring.flag ? [el('b', {text: 'Clip That is on.'}), ' People in your channel see you as recording, in Soundstage and in official TeamSpeak clients.']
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
    ui.fill.setAttribute('aria-label', on ? `Ready to clip ${spoken(reach)} of ${spoken(sec)}.${paintPins(sec, reach)}` : 'Nothing is kept')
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
    paintHandsFree()
    pollMetrics()
  }

  // ---------------------------------------------------------- hands-free
  // design-voice-trigger-027: "Say “clip that” to save", Test it, Mark big
  // moments. Main runs Clip Ears (clip-ears.mjs) from the config sent here;
  // this page decides what a "heard" or "mark" event does.
  const hasEars = typeof api.clipEars === 'function'
  const overlayLine = text => { try { api.overlayFeed?.('toast', {kind: 'clip', author: 'Clip That', text}) } catch { /* overlay gone */ } }
  // A global key's name, as "Ctrl Shift C" (null when not set or global keys are off).
  function keyName(action) {
    const p = hotkeys?.prefs, b = p?.binds?.[action]?.global
    return b && p.global ? hotkeys.label(b).split('+').join(' ') : null
  }
  // P4: friends are listened to only while the ring keeps party chat and the
  // server shows you recording. Before arming, the option follows the mode.
  const anyoneAvailable = () => wantsParty() && (!ring || !!ring.flag)
  const effAnyone = () => prefs.handsFree && prefs.scope === 'anyone' && !!ring && wantsParty() && !!ring.flag
  function syncEars() {
    if (!hasEars) return
    const cfg = {armed: !!ring && phase === 'on', phrase: prefs.handsFree, moments: prefs.moments, anyone: effAnyone(), sensitivity: prefs.sensitivity, board: hfs.boardTx}
    const key = JSON.stringify(cfg)
    if (key === hfs.sent) return
    hfs.sent = key
    void api.clipEars('config', cfg).then(v => { if (v && !v.error) earsState(v) }).catch(() => {})
  }
  function earsState(v) {
    const was = hfs.ears.state
    hfs.ears = {state: v.state, reason: v.reason ?? '', running: !!v.running, testing: !!v.testing}
    if (v.state === 'listening') hfs.restarting = false
    else if ((v.state === 'stopped' || v.state === 'failed') && was !== v.state && ring && !hfs.test) {
      if (hfs.restarting) {
        hfs.restarting = false
        toast({title: 'Hands-free couldn\'t restart', iconName: 'ear-off', attn: true, role: 'alert',
          body: 'Clip That is still on, and your hotkey still works. Turn hands-free off and on in Settings to try again.',
          actions: [btn('Clip That settings', () => openSettings(), {quiet: true})]})
      } else if (v.state === 'stopped') {
        overlayLine('Hands-free stopped. Hotkey still works')
        const t = toast({title: 'Hands-free stopped', iconName: 'ear-off', attn: true, role: 'alert',
          body: `Saying ${PHRASE} won't save for now. Clip That is still on, and your hotkey still works.`,
          actions: [btn('Restart hands-free', () => { t.close(); void restartEars() }, {iconName: 'rotate-ccw'}), btn('Clip That settings', () => openSettings(), {quiet: true})]})
      }
    }
    render()
  }
  async function restartEars() {
    hfs.restarting = true
    const v = await api.clipEars('restart').catch(() => null)
    if (v && !v.error) earsState(v)
  }
  function onEars(ev) {
    if (!ev || typeof ev !== 'object') return
    if (ev.t === 'state') return earsState(ev)
    if (ev.t === 'mark') { if (ring && prefs.moments && !hfs.test) ring.worker.postMessage({t: 'mark', id: crypto.randomUUID(), wall: Number(ev.at) || Date.now()}); return }
    if (ev.t === 'hit') return heard(ev)
  }
  // A phrase. Silent by design: within 10 s of the last hands-free save, while
  // a save runs, a friend's echo in your own voice (the friend wins within
  // 1.5 s), or your own while a Test runs. Main already dropped muted,
  // deafened, whispers, AI agents and the soundboard.
  function heard(ev) {
    if (ev.who === 'test') return testHeard(ev)
    if (!ring || phase !== 'on' || !prefs.handsFree) return
    const now = performance.now()
    if (ev.who === 'peer') {
      if (!effAnyone()) return
      if (hfs.pendingSelf) { clearTimeout(hfs.pendingSelf); hfs.pendingSelf = 0 }
      hfs.lastPeer = now
      return voiceSave({who: 'peer', name: String(ev.name ?? '').slice(0, 64)})
    }
    if (ev.who !== 'self' || hfs.test) return
    if (now - hfs.lastPeer < ECHO_MS || hfs.pendingSelf) return
    // With friends listened to, wait out the echo window first.
    if (effAnyone()) { hfs.pendingSelf = setTimeout(() => { hfs.pendingSelf = 0; voiceSave({who: 'self'}) }, ECHO_MS); return }
    voiceSave({who: 'self'})
  }
  function voiceSave(trigger) {
    const now = performance.now()
    if (!ring || saveJob || now - hfs.lastVoice < VOICE_COOLDOWN_MS) return
    hfs.lastVoice = now
    void save('voice', {trigger})
  }

  // ---- 5 s Undo before an automatic post (V6, P1)
  function countdown(c, {title, lead, actions}) {
    const where = `#${c.channelName}`
    // Posting can't happen (too big, left the channel): say so now, no countdown.
    if (c.left || c.bytes > prefs.shareMaxMB * MB) {
      const t = toast({title, iconName: 'ear', body: [lead], actions: actions().filter(b => !/^Post to/.test(b.textContent))})
      return postClip(c, true, t)
    }
    const pre = el('span', {'aria-hidden': 'true'}), num = el('span', {class: 'num', 'aria-hidden': 'true'}), tail = el('span', {'aria-hidden': 'true', text: ' s.'})
    // Announced once (the visible number is hidden from screen readers).
    const sr = el('span', {class: 'vt-sr', text: ` Posting to ${c.channelName} in 5 seconds. Press Undo to keep it on your PC.`})
    const rule = el('i'), bar = el('div', {class: 'vt-count', 'aria-hidden': 'true'}, rule)
    const play = () => void api.clips('open', {clipId: c.clipId, how: 'play'}).then(r => r?.error && warn(r.error))
    const folder = () => void api.clips('open', {clipId: c.clipId}).then(r => r?.error && warn(r.error))
    let left = UNDO_MS, since = performance.now(), paused = false, over = false, tick = 0, anim = null
    const undoBtn = btn('Undo', () => undo(), {primary: true, iconName: 'undo-2'})
    const t = toast({title, iconName: 'ear', body: [lead, pre, num, tail, sr], extra: bar, sticky: true,
      actions: [undoBtn, btn('Play', play, {iconName: 'play'}), btn('Show in folder', folder, {iconName: 'folder-open'})]})
    try { anim = rule.animate([{transform: 'scaleX(1)'}, {transform: 'scaleX(0)'}], {duration: UNDO_MS, fill: 'forwards', easing: 'linear'}) } catch { /* no WAAPI */ }
    const show = () => {
      pre.textContent = paused ? ` Posting to ${where} when you move away.` : ` Posting to ${where} in `
      num.textContent = paused ? '' : String(Math.max(1, Math.ceil(left / 1000)))
      tail.textContent = paused ? '' : ' s.'
    }
    const remaining = () => paused ? left : left - (performance.now() - since)
    function pause() { if (over || paused) return; left = remaining(); paused = true; anim?.pause(); show() }
    function resume() { if (over || !paused) return; paused = false; since = performance.now(); anim?.play(); show() }
    const inside = () => t.node.matches(':hover') || t.node.contains(document.activeElement)
    t.node.addEventListener('pointerenter', pause)
    t.node.addEventListener('focusin', pause)
    t.node.addEventListener('pointerleave', () => { if (!t.node.contains(document.activeElement)) resume() })
    t.node.addEventListener('focusout', () => setTimeout(() => { if (!inside()) resume() }))
    const finish = () => { over = true; clearInterval(tick); if (hfs.undo === handle) { hfs.undo = null; told() } }
    async function go() {
      finish()
      bar.remove()
      const out = await postClip(c, true, t)
      if (!t.closed) t.close()
      return out
    }
    function undo() {
      if (over) return false
      finish()
      anim?.cancel(); bar.remove()
      t.title = 'Kept on your PC'
      t.icon = 'hard-drive'
      t.body = `Not posted to ${where}.`
      t.actions([btn('Post anyway', () => { t.close(); void postClip(c, false) }, {iconName: 'upload'}), btn('Show in folder', folder, {iconName: 'folder-open'})])
      t.unstick()
      return true
    }
    let settle
    const outcome = new Promise(res => { settle = res })
    const handle = hfs.undo = {undo: () => { if (undo()) settle('Saved on this PC') },
      // Disconnect: nothing is posted, nothing more is said.
      cancel: () => { if (over) return; finish(); anim?.cancel(); settle('Saved on this PC') }}
    t.onclose = () => { /* dismissing is not Undo: the post still goes at 0 */ }
    show()
    told()
    tick = setInterval(() => {
      const ms = remaining()
      if (ms <= 0) void go().then(settle)
      else if (!paused) { left = ms; since = performance.now(); show() }
    }, 200)
    const key = keyName('clipKeep')
    overlayLine(key ? `Clip saved, ${clock(c.duration)}. Press ${key} to keep it off chat` : `Clip saved, ${clock(c.duration)}. Posting in 5 s`)
    return outcome
  }

  // ---- Settings: the Hands-free section (contract §3; copy at the top of the file)
  function buildHandsFree(roving) {
    const sw = (id, label, hint) => el('button', {type: 'button', role: 'switch', class: 'oa-switch', id, 'aria-checked': 'false', 'aria-labelledby': `${id}L`, 'aria-describedby': `${id}H`})
    ui.hfVoice = sw('clipVoice')
    ui.hfMoments = sw('clipMoments')
    ui.hfWho = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-labelledby': 'clipWhoL', id: 'clipWho'},
      el('span', {role: 'radio', tabindex: '-1', 'data-v': 'self', text: 'Only my voice'}), el('span', {role: 'radio', tabindex: '-1', 'data-v': 'anyone', text: 'Anyone in the channel'}))
    ui.hfWhoHint = el('span', {class: 'oa-hint', id: 'clipWhoHint'})
    ui.hfSens = el('span', {class: 'oa-seg', role: 'radiogroup', 'aria-labelledby': 'clipSensL', id: 'clipSens'},
      ...SENSITIVITY.map(k => el('span', {role: 'radio', tabindex: '-1', 'data-v': k, text: k[0].toUpperCase() + k.slice(1)})))
    ui.hfTestLabel = el('span', {text: 'Test it'})
    ui.hfTestBtn = el('button', {type: 'button', class: 'oa-btn oa-btn--sm vt-test-btn', id: 'clipTest', 'aria-pressed': 'false'}, ic('mic-vocal'), ui.hfTestLabel)
    ui.hfSensHint = el('span', {class: 'oa-hint'})
    ui.hfStatus = el('div', {class: 'vt-status', role: 'status'})
    ui.hfNote = el('div', {class: 'oa-note', role: 'alert', hidden: true})
    ui.hfTest = el('div', {class: 'vt-test', role: 'group', 'aria-labelledby': 'clipTestH', hidden: true})
    ui.hfSub = el('div', {class: 'vt-sub', hidden: true},
      el('div', {class: 'vt-ctl'}, el('span', {class: 'vt-lab', id: 'clipWhoL', text: 'Whose voice'}), el('div', {class: 'vt-line'}, ui.hfWho, ui.hfWhoHint)),
      el('div', {class: 'vt-ctl'}, el('span', {class: 'vt-lab', id: 'clipSensL', text: 'Sensitivity'}), el('div', {class: 'vt-line'}, ui.hfSens, ui.hfTestBtn, ui.hfSensHint)),
      ui.hfStatus, ui.hfNote, ui.hfTest)
    ui.hfBox = el('div', {class: 'vt'},
      el('div', {class: 'vt-row'}, ui.hfVoice, el('div', {class: 'vt-main'}, el('b', {id: 'clipVoiceL', text: `Say ${PHRASE} to save`}), el('span', {class: 'oa-hint', id: 'clipVoiceH', text: SAY_HINT}), ui.hfSub)),
      el('div', {class: 'vt-row'}, ui.hfMoments, el('div', {class: 'vt-main'}, el('b', {id: 'clipMomentsL', text: 'Mark big moments'}), el('span', {class: 'oa-hint', id: 'clipMomentsH', text: MOMENTS_HINT}))),
      el('ul', {class: 'ct-plain'},
        el('li', {text: 'Muted, you aren\'t listened to. Deafened, nobody else is.'}),
        el('li', {text: 'Whispers, AI agents and soundboard sounds never trigger it.'}),
        el('li', {text: `One hands-free save every 10 seconds. “Did you clip that?” counts too, so automatic posts wait 5 seconds for Undo.`})))
    ui.hfVoice.onclick = () => { if (prefs.handsFree && hfs.test) stopTest(); savePrefs({handsFree: !prefs.handsFree}) }
    ui.hfMoments.onclick = () => savePrefs({moments: !prefs.moments})
    roving(ui.hfWho, n => savePrefs({scope: n.dataset.v}))
    roving(ui.hfSens, n => { savePrefs({sensitivity: n.dataset.v}); hfs.sent = ''; syncEars() })
    ui.hfTestBtn.onclick = () => { if (hfs.test) stopTest(); else void startTest() }
    return ui.hfBox
  }
  const STATUS_ICONS = {'mic-off': 'mute', 'headphone-off': 'headphoneOff'}
  // The line is a live region: it is rebuilt only when its state changes.
  function status(iconName, ...kids) {
    const line = el('span', {}, ...kids), key = `${iconName}|${line.textContent}`
    if (ui.hfStatus.dataset.k === key) return
    ui.hfStatus.dataset.k = key
    ui.hfStatus.replaceChildren(ic(STATUS_ICONS[iconName] ?? iconName), line)
  }
  function paintHandsFree() {
    if (!ui.hfBox) return
    ui.hfVoice.setAttribute('aria-checked', String(prefs.handsFree))
    ui.hfMoments.setAttribute('aria-checked', String(prefs.moments))
    ui.hfSub.hidden = !prefs.handsFree
    // Whose voice (P4): the saved choice is kept; the effective scope shows.
    const avail = anyoneAvailable(), scope = prefs.scope === 'anyone' && avail ? 'anyone' : 'self'
    for (const n of ui.hfWho.children) {
      const c = n.dataset.v === scope
      n.setAttribute('aria-checked', String(c)); n.tabIndex = c ? 0 : -1
      if (n.dataset.v === 'anyone' && !avail) { n.setAttribute('aria-disabled', 'true'); n.setAttribute('aria-describedby', 'clipWhoHint') }
      else { n.removeAttribute('aria-disabled'); n.removeAttribute('aria-describedby') }
    }
    setText(ui.hfWhoHint, !avail ? ANYONE_WHY : scope === 'anyone' ? `Also saves your copy when someone else in ${channelName()} says it. It stays on your PC until you post it.`
      : 'Saves when you say it. Friends with Soundstage save their own.')
    for (const n of ui.hfSens.children) { const c = n.dataset.v === prefs.sensitivity; n.setAttribute('aria-checked', String(c)); n.tabIndex = c ? 0 : -1 }
    setText(ui.hfSensHint, hfs.test ? 'Changes apply to the test right away.' : SENS_HINT[prefs.sensitivity])
    ui.hfTestBtn.setAttribute('aria-pressed', String(!!hfs.test))
    setText(ui.hfTestLabel, hfs.test ? 'Testing' : 'Test it')
    ui.hfTestBtn.disabled = !hasEars
    // One of: the test, an alert note, or the status line.
    const e = hfs.ears.state
    ui.hfTest.hidden = !hfs.test
    const noteKind = !hfs.test && ring && (e === 'stopped' || e === 'failed') ? e : null
    ui.hfNote.hidden = !noteKind
    ui.hfStatus.hidden = !!hfs.test || !!noteKind
    if (noteKind === 'stopped') ui.hfNote.replaceChildren(ic('ear-off'), el('span', {}, el('b', {text: 'Hands-free stopped.'}), ` Saying ${PHRASE} won't save for now. Your hotkey still works.`),
      btn('Restart', () => void restartEars(), {iconName: 'rotate-ccw'}))
    else if (noteKind === 'failed') ui.hfNote.replaceChildren(ic('circle-alert'), el('span', {}, el('b', {text: 'Hands-free couldn\'t start on this PC.'}), ' Your hotkey still works. Details are in Diagnostics.'),
      btn('Try again', () => void restartEars(), {iconName: 'rotate-ccw'}))
    if (!ui.hfStatus.hidden) paintStatus()
    if (hfs.test) paintTest()
  }
  function paintStatus() {
    const v = voice(), e = hfs.ears.state
    if (!ring) return status('ear', 'Starts when you turn on Clip That.')
    if (e === 'starting' || (e === 'off' && prefs.handsFree)) {
      if (ui.hfStatus.dataset.k === 'starting') return
      ui.hfStatus.dataset.k = 'starting'
      // Determinate by real steps: the process exists (1 of 3); then listening.
      return ui.hfStatus.replaceChildren(ic('ear'), el('span', {}, el('b', {text: 'Starting hands-free'})), el('span', {class: 'oa-load'}, css(el('i'), {width: `${e === 'starting' ? 33 : 0}%`})))
    }
    if (v?.deaf && prefs.scope === 'anyone') return status('headphone-off', el('b', {text: 'You\'re deafened,'}), ' so only your own voice is listened to.')
    if (v?.muted) return status('mic-off', el('b', {text: 'You\'re muted,'}), ' so your voice isn\'t listened to.')
    if (prefs.scope === 'anyone' && !effAnyone()) return status('info', el('b', {text: 'Only your voice for now.'}), ' Party chat isn\'t kept, so others aren\'t listened to. You chose Anyone; it comes back when party chat is on.')
    if ($('mode')?.value === 'ptt') return status('keyboard', el('b', {text: `Listening for ${PHRASE}.`}), ' With push-to-talk, hold your key while you say it.')
    const m = hfs.metrics
    if (!m) return status('ear', el('b', {text: `Listening for ${PHRASE}.`}))
    const cpu = m.cpu === null ? null : `${m.cpu < 1 ? m.cpu.toFixed(1) : Math.round(m.cpu)}% of one processor core`
    const numbers = `${cpu ? `${cpu}, ` : ''}${Math.round(m.memory / MiB)} MB`
    // Once a second: only the numbers change, and they aren't announced each time.
    if (ui.hfStatus.dataset.k === 'metrics') return setText(ui.hfStatus.querySelector('.num'), numbers)
    ui.hfStatus.dataset.k = 'metrics'
    ui.hfStatus.replaceChildren(ic('ear'), el('span', {}, el('b', {text: `Listening for ${PHRASE}.`}), ' Right now: ', el('span', {class: 'num', 'aria-live': 'off', text: numbers}), ' of memory.'))
  }
  // Clip Ears' real CPU and memory, once a second, only while this page is open.
  function pollMetrics() {
    const open = !!$('settings')?.open && !!pane && !pane.hidden && hfs.ears.running && prefs.handsFree
    if (open && !hfs.metricsTimer) {
      const read = async () => {
        const r = await api.clipEars('metrics').catch(() => null)
        hfs.metrics = r?.value ?? null
        if (ui.hfStatus && !ui.hfStatus.hidden) paintStatus()
      }
      hfs.metricsTimer = setInterval(read, 1000)
      void read()
    } else if (!open && hfs.metricsTimer) { clearInterval(hfs.metricsTimer); hfs.metricsTimer = 0; hfs.metrics = null }
  }

  // ---- Test it (contract §4): local mic, never saves, never posts
  async function startTest() {
    if (hfs.test || !hasEars) return
    const on = await api.clipEars('test', {on: true}).catch(() => null)
    if (!on || on.error) return warn('Test it couldn\'t start. Press it again.')
    if (ui.hfTest) delete ui.hfTest.dataset.k
    const t = hfs.test = {kind: 'say', ends: performance.now() + TEST_MS, tries: [], hits: [], quiet: null, result: null, level: 0, heardAt: performance.now(), engine: null, raf: 0, timer: 0}
    paint()
    try {
      t.engine = await startClipTest({voice, send: bytes => api.clipEars('frame', bytes),
        onLevel: (level, rms) => { t.level = level; if (rms > 0.002) t.heardAt = performance.now() },
        onBurst: b => burst(t, b)})
    } catch (e) { stopTest(); return warn(e.message) }
    if (hfs.test !== t) { t.engine.stop(); return }
    t.timer = setInterval(() => {
      if (hfs.test !== t) return
      if (performance.now() > Math.max(t.ends, t.quiet?.ends ?? 0)) return stopTest()
      if (t.quiet && performance.now() > t.quiet.ends) endQuiet(t)
      paintTest()
    }, 250)
    const frame = () => {
      if (hfs.test !== t) return
      t.raf = requestAnimationFrame(frame)
      ui.hfTest.querySelector('.vt-lvl>i')?.style.setProperty('transform', `scaleX(${t.level.toFixed(3)})`)
      ui.hfTest.querySelector('.vt-lvl')?.setAttribute('aria-valuenow', String(Math.round(t.level * 100)))
    }
    t.raf = requestAnimationFrame(frame)
    ui.hfTest.querySelector('.vt-test__hd .oa-btn')?.focus({preventScroll: true})
  }
  function stopTest() {
    const t = hfs.test
    if (!t) return
    hfs.test = null
    clearInterval(t.timer); cancelAnimationFrame(t.raf)
    t.engine?.stop()
    void api.clipEars('test', {on: false}).then(v => { if (v && !v.error) earsState(v) }).catch(() => {})
    paint()
    if (ui.hfTest?.contains(document.activeElement) || document.activeElement === document.body) ui.hfTestBtn?.focus({preventScroll: true})
  }
  function testHeard(ev) {
    const t = hfs.test
    if (!t) return
    const at = performance.now() - Math.max(0, Date.now() - (Number(ev.at) || Date.now()))
    if (t.quiet) { t.quiet.found.push(at - t.quiet.started); return paintTest() }
    t.hits.push(at)
  }
  // A speech burst of 0.3-2.5 s ends a try; a hit within it (or up to 1.2 s
  // after it ends) makes it Heard, timed from the end of speech.
  function burst(t, b) {
    if (t.quiet || hfs.test !== t) return
    setTimeout(() => {
      if (hfs.test !== t || t.quiet) return
      const i = t.hits.findIndex(h => h >= b.start - 200 && h <= b.end + 1200)
      const hit = i >= 0 ? t.hits.splice(i, 1)[0] : null
      if (!hit && (b.ms < 300 || b.ms > 2500)) return
      t.tries.push(hit ? {hit: true, s: Math.max(0, hit - b.end) / 1000} : {hit: false})
      if (t.tries.length > 6) t.tries.shift()
      paintTest()
    }, 1250)
  }
  function startQuiet() {
    const t = hfs.test
    if (!t || t.quiet) return
    // Keeps Clip Ears listening to the test for the whole check (needs this press).
    void api.clipEars('test', {on: true}).catch(() => {})
    t.quiet = {started: performance.now(), ends: performance.now() + QUIET_MS, found: []}
    t.result = null
    paintTest()
    ui.hfTest.querySelector('.vt-test__hd .oa-btn')?.focus({preventScroll: true})
  }
  function endQuiet(t, stopped = false) {
    const q = t.quiet
    t.quiet = null
    if (!stopped) t.result = q.found.length ? {found: q.found.length, at: q.found[0] / 1000} : {found: 0}
    t.ends = Math.max(t.ends, performance.now() + 5000)
    paintTest()
  }
  function paintTest() {
    const t = hfs.test, box = ui.hfTest
    if (!t || !box) return
    const s = state(), v = voice()
    const q = t.quiet, left = Math.max(0, ((q ? q.ends : t.ends) - performance.now()) / 1000)
    const silent = performance.now() - t.heardAt > 5000
    // Rebuilt only when what it says changes; the clock ticks in place.
    const key = JSON.stringify([!!q, silent, t.tries, t.result, prefs.sensitivity, !!v, !!v?.muted, !!s])
    if (box.dataset.k === key && box.firstChild) { setText(box.querySelector('.vt-left'), `${clock(Math.ceil(left))} left`); return }
    box.dataset.k = key
    const head = el('div', {class: 'vt-test__hd'}, ic(q ? 'ear' : 'mic-vocal'), el('h2', {id: 'clipTestH', text: q ? 'Talk normally' : `Say ${PHRASE} now`}),
      el('span', {class: 'vt-left', text: `${clock(Math.ceil(left))} left`}),
      btn(q ? 'Stop' : 'Done', () => { if (hfs.test?.quiet) endQuiet(hfs.test, true); else stopTest() }))
    const lvl = el('div', {class: 'vt-lvl', role: 'meter', 'aria-label': 'Microphone level', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(t.level * 100))},
      css(el('i'), {transform: `scaleX(${t.level.toFixed(3)})`}))
    const kids = [head, lvl]
    if (silent) kids.push(el('div', {class: 'oa-note'}, ic('circle-alert'), el('span', {text: 'No sound from your microphone. Check the input in Voice and audio.'})))
    else if (q) kids.push(el('p', {class: 'oa-hint', text: 'Chat as you would, and try “click that” or “flip that”. Anything it would have saved shows here.'}))
    else {
      kids.push(el('p', {class: 'oa-hint', text: v && !v.muted ? `${channelName()} hears you as usual. Nothing is saved while you test, and nothing you say is written down.`
        : s && v ? `Testing locally. You stay muted in ${channelName()}; nothing is sent and no clip is saved.` : 'Testing locally. Nothing is sent, and no clip is saved.'}))
      const tries = t.tries
      kids.push(el('div', {class: 'vt-tries', role: 'list', 'aria-label': 'Tries'}, ...(tries.length ? [
        ...tries.map(x => el('span', {class: `vt-try ${x.hit ? 'is-hit' : 'is-miss'}`, role: 'listitem'}, ic(x.hit ? 'check' : 'x'), x.hit ? 'Heard' : 'Missed', x.hit ? el('small', {text: `${x.s.toFixed(1)} s`}) : null)),
        el('span', {class: 'vt-tally', role: 'status'}, el('b', {text: String(tries.filter(x => x.hit).length)}), ` of ${tries.length} heard`)]
        : [el('span', {class: 'oa-hint', text: 'Say it the way you would in a game. Each try shows here.'})])))
      if (tries.some(x => !x.hit)) {
        kids.push(prefs.sensitivity === 'high'
          ? el('div', {class: 'vt-tip'}, ic('info'), el('span', {text: 'Say it a little louder or closer to the mic, or in a sentence like “oh, clip that!”'}))
          : el('div', {class: 'vt-tip'}, ic('info'), el('span', {}, 'Missed one. Say it in a sentence, like “oh, clip that!”, or try ', el('b', {text: 'High'}), ', which catches more.'),
            btn('Use High', () => { savePrefs({sensitivity: 'high'}); hfs.sent = ''; syncEars() })))
      }
      const r = t.result
      kids.push(el('div', {class: 'vt-test__ft'}, btn(r ? 'Check again' : 'Check it stays quiet', () => startQuiet(), {quiet: true, iconName: 'ear'}),
        r ? (r.found ? el('div', {class: 'vt-result is-found'}, ic('info'), el('span', {}, `Would have saved ${r.found === 1 ? 'once' : `${r.found} times`}, at ${clock(Math.round(r.at))}. If that wasn't ${PHRASE}, try `, el('b', {text: 'Low'}), '.'))
          : el('div', {class: 'vt-result'}, ic('circle-check'), el('span', {text: `Stayed quiet for ${clock(QUIET_MS / 1000)}.`}))) : null))
    }
    // Keep focus on the head button across repaints (it is rebuilt).
    const hadFocus = box.contains(document.activeElement) ? document.activeElement.textContent : null
    box.replaceChildren(...kids)
    if (hadFocus) [...box.querySelectorAll('button')].find(b => b.textContent === hadFocus)?.focus({preventScroll: true})
  }

  // ---- Mark big moments (contract §6): rack slot, popover, pins, turn-off ask
  function onMoments(m) {
    hfs.list = Array.isArray(m.list) ? m.list : []
    hfs.held = Number(m.held) || 0
    // A moment that left memory (wiped, cleared, dropped) can't be saved any more.
    for (const [id, row] of hfs.rows) if (row.state !== 'saved' && !hfs.list.some(x => x.id === id)) hfs.rows.delete(id)
    if (hfs.asking && !unsavedMoments().length) hfs.asking = false
    renderMoments()
  }
  const unsavedMoments = () => hfs.list.filter(x => hfs.rows.get(x.id)?.state !== 'saved')
  function renderMoments() {
    renderTally()
    if (hfs.pop?.matches(':popover-open')) renderPop()
    paint()
  }
  function openPop() {
    if (!ring || !unsavedMoments().length && ![...hfs.rows.values()].some(r => r.state === 'saved')) return
    // A press on the slot while open light-dismisses on pointerdown; its click must not reopen.
    if (hfs.popClosedAt === hfs.slotDown && performance.now() - hfs.slotDown < 1000) { hfs.slotDown = -1; return }
    if (!hfs.pop) {
      hfs.pop = el('div', {class: 'vt-pop', popover: 'auto', role: 'dialog', 'aria-labelledby': 'clipPopH', id: 'clipMomentsPop'})
      // Pointerdown on the slot while the popover is open: remember it (capture runs before light dismiss).
      document.addEventListener('pointerdown', e => {
        if (hfs.pop?.matches(':popover-open') && tally.slot('moments')?.contains(e.target)) hfs.slotDown = hfs.popClosedAt = performance.now()
      }, true)
      hfs.pop.addEventListener('toggle', e => {
        if (e.newState === 'open') return
        if (performance.now() - hfs.slotDown > 50) hfs.popClosedAt = performance.now()
        for (const [id, row] of hfs.rows) if (row.state === 'saved') hfs.rows.delete(id)
        renderTally()
        const back = tally.slot('moments')
        if (back && (!document.activeElement || document.activeElement === document.body || hfs.pop.contains(document.activeElement))) back.focus({preventScroll: true})
      })
      document.body.append(hfs.pop)
    }
    renderPop()
    hfs.pop.showPopover()
    placePop()
    renderTally()
    hfs.pop.querySelector('.vt-mo [data-act=save]')?.focus({preventScroll: true})
  }
  function placePop() {
    const pop = hfs.pop, anchor = tally.slot('moments')
    if (!pop || !anchor) return
    // The main column (main>article), not <main>: <main> also holds the rail
    // and the sidebar, so the popover spilled over the channel list (§6.2).
    const col = (document.querySelector('main>article') ?? document.querySelector('main') ?? document.body).getBoundingClientRect()
    pop.style.setProperty('max-width', `${Math.max(240, Math.floor(col.width - 24))}px`)
    const a = anchor.getBoundingClientRect(), w = pop.offsetWidth
    const left = Math.max(col.left + 12, Math.min(a.right - w, col.right - 12 - w))
    pop.style.left = `${Math.round(Math.max(12, left))}px`
    pop.style.top = `${Math.round(a.bottom + 6)}px`
  }
  addEventListener('resize', () => { if (hfs.pop?.matches(':popover-open')) placePop() })
  function trace(peaks) {
    const vals = Array.isArray(peaks) ? peaks : [], bars = 28, per = vals.length / bars || 1
    const out = [], max = Math.max(0.05, ...vals)
    for (let i = 0; i < bars; i++) {
      let p = -1
      for (let k = Math.floor(i * per); k < Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per)); k++) p = Math.max(p, vals[k] ?? -1)
      out.push(css(el('i', {class: p >= 0.6 * max && p > 0 ? 'is-peak' : null}), {height: `${p < 0 ? 2 : Math.max(2, Math.round(Math.sqrt(p) * 26))}px`}))
    }
    // The mark: 0:25 into the 0:30.
    out.push(css(el('span', {class: 'mk'}), {left: '83%'}))
    return el('span', {class: 'vt-trace', 'aria-hidden': 'true'}, ...out)
  }
  const hhmm = wall => new Date(wall).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', hour12: false})
  function agoWords(wall) { const m = Math.max(0, Math.round((Date.now() - wall) / 60000)); return m < 1 ? 'just now' : `${m} minute${m === 1 ? '' : 's'} ago` }
  function renderPop() {
    const pop = hfs.pop
    if (!pop) return
    const focusKey = pop.contains(document.activeElement) ? `${document.activeElement.closest('[data-id]')?.dataset.id ?? ''}|${document.activeElement.dataset.act ?? document.activeElement.textContent}` : null
    // Newest first: held moments, plus rows saved while the popover is open.
    const items = new Map()
    for (const m of hfs.list) items.set(m.id, m)
    for (const [id, row] of hfs.rows) if (!items.has(id) && row.state === 'saved') items.set(id, row)
    const list = [...items.values()].sort((a, b) => b.wall - a.wall).slice(0, 5)
    const unsaved = list.filter(m => !hfs.rows.get(m.id)).length
    const rows = list.map(m => {
      const row = hfs.rows.get(m.id), when = ago(m.wall), meta = el('small')
      let act
      if (row?.state === 'saving') {
        meta.textContent = `Saving, ${Math.round((row.p ?? 0) * 100)}%`
        act = btn('Cancel', () => cancelMoment(m.id), {quiet: true}); act.dataset.act = 'cancel'
      } else if (row?.state === 'saved') {
        meta.textContent = row.line
        act = el('button', {type: 'button', class: 'oa-icbtn', 'aria-label': 'Show in folder', title: 'Show in folder', 'data-act': 'folder', onclick: () => void api.clips('open', {clipId: row.clipId})}, ic('folder-open'))
      } else {
        meta.textContent = `${hhmm(m.wall)}, ${m.video ? 'with video' : 'voice'}, ${size(m.bytes)}`
        act = btn('Save', () => void saveMoment(m.id), {iconName: 'download'}); act.dataset.act = 'save'
        act.setAttribute('aria-label', `Save the moment from ${agoWords(m.wall)}`)
      }
      return el('li', {class: 'vt-mo', 'data-id': m.id}, trace(m.peaks), el('div', {}, el('b', {text: when}), meta), act,
        row?.state === 'saving' ? el('span', {class: 'oa-load'}, css(el('i'), {width: `${Math.round((row.p ?? 0) * 100)}%`})) : null)
    })
    const saveAll = btn(`Save all ${unsaved}`, () => void saveAllMoments(), {primary: true, iconName: 'download'})
    saveAll.disabled = !unsaved
    pop.replaceChildren(
      el('div', {class: 'vt-pop__hd'}, el('h2', {id: 'clipPopH', text: 'Big moments'}), el('span', {class: 'oa-hint', text: `${hfs.list.length} marked`}),
        el('button', {type: 'button', class: 'oa-icbtn', 'aria-label': 'Close (Esc)', title: 'Close (Esc)', onclick: () => pop.hidePopover()}, ic('x'))),
      el('p', {text: `Marked when you laughed or shouted. Each keeps 0:30 in memory until you save it, turn off Clip That or leave ${channelName()}.`}),
      el('ul', {class: 'vt-mos'}, ...rows),
      el('div', {class: 'vt-pop__ft'}, saveAll, btn('Clear', () => { hfs.queue = []; ring?.worker.postMessage({t: 'moments-clear'}) }, {quiet: true}),
        el('span', {class: 'oa-hint', text: 'Saved moments follow your posting choice. Up to 5 are kept, newest first.'})))
    if (focusKey) {
      const [id, what] = focusKey.split('|')
      const li = id ? pop.querySelector(`[data-id="${CSS.escape(id)}"]`) : null
      const target = li ? li.querySelector('button') : [...pop.querySelectorAll('button')].find(b => b.textContent === what)
      ;(target ?? pop.querySelector('.vt-pop__hd .oa-icbtn'))?.focus({preventScroll: true})
    }
  }
  // One save at a time (the same path as the hotkey, file name included).
  async function saveMoment(id) {
    if (hfs.rows.get(id) || !hfs.list.some(x => x.id === id)) return
    const m = hfs.list.find(x => x.id === id)
    // Carries its id: once saved, the moment leaves memory and the popover draws this row instead.
    const row = {id, state: 'saving', p: 0, wall: m.wall, peaks: m.peaks, video: m.video, bytes: m.bytes}
    hfs.rows.set(id, row)
    renderMoments()
    while (saveJob && hfs.rows.get(id) === row) await new Promise(res => setTimeout(res, 150))
    if (hfs.rows.get(id) !== row) return {ok: false, error: CANCELLED}
    const res = await save('moment', {moment: id, onProgress: p => { row.p = p; if (hfs.pop?.matches(':popover-open')) renderPop() }})
    if (hfs.rows.get(id) !== row) return res
    if (res.ok) {
      row.state = 'saved'; row.clipId = res.c.clipId
      row.line = 'Saving…'
      ring?.worker.postMessage({t: 'moment-drop', id})
      row.line = await res.posted
    } else hfs.rows.delete(id)
    renderMoments()
    return res
  }
  function cancelMoment(id) {
    if (saveJob?.moment === id) saveJob.fail(CANCELLED)
    hfs.rows.delete(id)
    renderMoments()
  }
  async function saveAllMoments() {
    const results = []
    for (const m of [...unsavedMoments()].sort((a, b) => b.wall - a.wall)) {
      if (!hfs.rows.get(m.id)) results.push(await saveMoment(m.id))
    }
    return results
  }
  // The rack slot (neutral outline; hidden at 0) and the fill meter pins.
  function momentsTally() {
    const n = unsavedMoments().length
    if (!ring || !n) { tally.set('moments', null); return }
    const open = !!hfs.pop?.matches(':popover-open')
    tally.set('moments', {tone: 'off', icon: 'flag', text: `${n} moment${n === 1 ? '' : 's'}`, short: String(n),
      label: `${n} big moment${n === 1 ? '' : 's'} marked. Review`, title: `${n} big moment${n === 1 ? '' : 's'} marked. Review`,
      action: () => openPop(), className: 'vt-mobug', aria: {'aria-haspopup': 'dialog', 'aria-expanded': String(open)}})
  }
  function paintPins(sec, reach) {
    if (!ui.fill) return
    for (const p of ui.fill.querySelectorAll('.vt-pin')) p.remove()
    if (!ring || !reach) return ''
    const now = Date.now(), inRing = hfs.list.map(m => (now - m.wall) / 1000).filter(age => age >= 0 && age <= reach).sort((a, b) => b - a)
    for (const age of inRing) { const pin = el('span', {class: 'vt-pin'}); pin.style.left = `${(1 - age / sec) * 100}%`; ui.fill.append(pin) }
    if (!inRing.length) return ''
    const list = inRing.map(a => clock(Math.round(a)))
    return ` ${inRing.length} big moment${inRing.length === 1 ? '' : 's'} marked, ${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]} ago.`
  }
  // Turning Clip That off with held moments asks first, in the banner (P3).
  function askOff() {
    hfs.asking = true
    paint()
    ui.banner.querySelector('.vt-ask__acts .oa-btn--primary')?.focus({preventScroll: true})
  }
  function paintAsk() {
    const n = unsavedMoments().length
    ui.banner.classList.add('vt-ask')
    ui.banner.setAttribute('role', 'alertdialog')
    ui.banner.setAttribute('aria-labelledby', 'clipAskT')
    ui.banner.setAttribute('aria-describedby', 'clipAskD')
    if (ui.banner.querySelector('.vt-ask__acts')?.dataset.n === String(n)) return
    ui.bannerText.id = 'clipAskD'
    ui.bannerText.replaceChildren(el('b', {id: 'clipAskT', text: `${n} big moment${n === 1 ? ' is' : 's are'} still in memory.`}),
      ` Turning off Clip That clears ${n === 1 ? 'it' : 'them'} with everything else.${ring?.flag ? ' You stay shown as recording until you choose.' : ''}`)
    const acts = el('div', {class: 'vt-ask__acts', 'data-n': String(n)},
      btn(`Save ${n}, then turn off`, async () => {
        hfs.asking = false; paint()
        await saveAllMoments()
        if (ring) void disarm('off')
      }, {primary: true, iconName: 'download'}),
      btn('Turn off without saving', () => { hfs.asking = false; void disarm('off') }),
      btn('Keep Clip That on', () => keepOn(), {quiet: true}))
    ui.banner.querySelector('.vt-ask__acts')?.remove()
    ui.banner.append(acts)
  }
  function keepOn() { hfs.asking = false; paint(); ui.sw?.focus({preventScroll: true}) }
  function unAsk() {
    if (!ui.banner?.classList.contains('vt-ask')) return
    ui.banner.classList.remove('vt-ask')
    for (const a of ['role', 'aria-labelledby', 'aria-describedby']) ui.banner.removeAttribute(a)
    ui.bannerText.removeAttribute('id')
    ui.banner.querySelector('.vt-ask__acts')?.remove()
  }
  // Everything hands-free ends with the ring (switch off, channel move, disconnect).
  function endHandsFree() {
    if (hfs.pendingSelf) { clearTimeout(hfs.pendingSelf); hfs.pendingSelf = 0 }
    hfs.list = []; hfs.held = 0; hfs.queue = []
    for (const [id, row] of hfs.rows) if (row.state !== 'saved') hfs.rows.delete(id)
    hfs.asking = false
    if (hfs.pop?.matches(':popover-open')) hfs.pop.hidePopover()
    hfs.rows.clear()
  }
  if (hasEars) api.clipEarsEvents?.(onEars)
  // Soundboard sounds you send are never listened to (plus a short tail in main).
  try {
    const sb = soundboard?.()
    sb?.on?.('playing', list => { const tx = Array.isArray(list) && list.some(p => p.tx); if (tx !== hfs.boardTx) { hfs.boardTx = tx; syncEars() } })
  } catch { /* no soundboard */ }
  hotkeys?.on?.('clipKeep', () => hfs.undo?.undo())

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
      // Disconnect ends a Test too; the Undo countdown and toasts go with the stack.
      stopTest()
      endHandsFree()
      hfs.undo?.cancel()
      hfs.undo = null
      note = null; sysInfo = sysInfo ? {...sysInfo, server: null} : null
      ask = null
      stack.replaceChildren()
      render()
    },
    save: () => save('api'),
    get armed() { return !!ring },
    // For the Sound Deck's squares. arm() is the switch on the settings page,
    // keep() is Undo on a clip about to be posted. picks: turning it on opens
    // the game or screen picker. voice: it keeps other people's sound, so it
    // needs the recording sign, which the server shows only in voice.
    arm, keep: () => hfs.undo?.undo(),
    get status() {
      return {on: !!ring, arming: phase === 'arming', length: clock(reaches()), posting: !!hfs.undo, note: ring ? '' : note?.text ?? '',
        picks: prefs.mode === 'video' && prefs.source === 'screen', voice: wantsFlag()}
    },
    watch(fn) { watchers.add(fn) },
  }
}
