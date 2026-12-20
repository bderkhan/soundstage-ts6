import { captureStream } from './streams.js'
import { loadPreset, savePreset, resolutions, frameRates, modes, qualities, describe, videoConstraints, applyPreset, encoding } from './stream-presets.js'
import * as streamAudio from './stream-audio.js'

// Stream sound choice: {v:1, mode:'none'|'system'|'app', lastApp}. Local,
// not secret, written only when the user changes it.
const SOUND_KEY = 'soundstage.streamAudio.v1'
function loadSound() {
  try {
    const value = JSON.parse(localStorage.getItem(SOUND_KEY) ?? 'null')
    return { mode: ['none', 'system', 'app'].includes(value?.mode) ? value.mode : null,
      lastApp: typeof value?.lastApp === 'string' ? value.lastApp.slice(0, 120) : '' }
  } catch { return { mode: null, lastApp: '' } }
}
const soundNotes = {
  app: 'Only that app’s sound is shared. Soundstage’s own sound (this call) is never included.',
  system: 'Sound from your other apps is shared. Soundstage’s own sound (this call) is left out.',
  none: ''
}

// Stream names are generic. Window titles and display details stay in this
// dialog and are never published or signalled.
const names = { window: 'Window', screen: 'Screen', camera: 'Camera' }
// Wayland portals report windows and whole screens alike (Electron gives
// both "window:" IDs), so the kind is unknowable. Never guess a label.
const portalName = 'Window or screen'
// Confirm only a feed that is presenting frames now, not one that froze.
const freshFrameMs = 2000
// A portal capture shows its first frame well within this once the system
// picker returns. A capture still blank after it is not what the user
// picked: the source went away and the desktop may be asking again.
const firstFrameMs = 1500
// Soundstage cannot close a system picker it did not open, or one that has
// already returned. Say so, and never use what is picked there.
const systemPickerNote = 'If a system screen sharing picker is still open, cancel it there. Nothing picked in it will be shared.'
const pickAgain = 'Choose “Window or screen…” to pick again.'
const style = document.createElement('link')
style.rel = 'stylesheet'
style.href = new URL('./share.css', import.meta.url).href
document.head.append(style)

async function cameras() {
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices.filter(d => d.kind === 'videoinput' && d.deviceId && d.deviceId !== 'default')
    .map(d => ({ key: d.deviceId, label: d.label }))
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

// Arrangement thumbnail like the OS display settings; decorative, the text
// beside it carries the same identification for assistive technology.
function arrangement({ map, number, aspect }) {
  const [boxWidth, boxHeight] = [54, 32]
  const width = Math.min(boxWidth, boxHeight * aspect), height = Math.min(boxHeight, boxWidth / aspect)
  const frame = element('div', 'share-map')
  frame.setAttribute('aria-hidden', 'true')
  const inner = element('div')
  inner.style.width = `${width}px`
  inner.style.height = `${height}px`
  for (const [index, [x, y, w, h]] of map.entries()) {
    const tile = element('i', index + 1 === number ? 'this' : '')
    Object.assign(tile.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` })
    inner.append(tile)
  }
  frame.append(inner)
  return frame
}

function describeScreen(item, index, items) {
  const display = item.display
  if (!display?.number) {
    return { title: item.label || `Screen ${index + 1}`, details: ['Size and scale not reported by this system'] }
  }
  const same = items.filter(other => other.display?.label && other.display.label === display.label).length
  const title = !display.label ? `Display ${display.number}` :
    same > 1 ? `${display.label} (${display.number})` : display.label
  // Non-breaking spaces keep each fact on one line at compact widths.
  const details = [`${display.width}\u00a0×\u00a0${display.height}`]
  if (display.scale) details.push(`${Math.round(display.scale * 100)}%\u00a0scale`)
  if (display.count > 1 && display.label) details.push(`display\u00a0${display.number}\u00a0of\u00a0${display.count}`)
  return { title, details }
}

// Quality preset controls: three native selects (one tab stop each, arrow
// keys change the value) and a Low/Medium/High bitrate segmented control
// (native radios: one tab stop, arrow keys move), with a live summary of
// the targets. Restored from and saved to local storage.
function qualityControls(quality, preset) {
  const fields = [
    ['resolution', 'Resolution', resolutions.map(r => [r.value, r.label])],
    ['fps', 'Frame rate', frameRates.map(fps => [fps, `${fps} fps`])],
    ['mode', 'Priority', modes.map(m => [m.value, m.label])]
  ]
  const selects = {}
  for (const [field, caption, options] of fields) {
    const label = element('label')
    const select = selects[field] = element('select')
    select.name = `share-${field}`
    for (const [value, text] of options) select.append(new Option(text, value))
    select.value = String(preset[field])
    label.append(element('span', '', caption), select)
    quality.append(label)
  }
  const tier = element('fieldset', 'share-tier')
  tier.append(element('legend', '', 'Bitrate'))
  const segments = element('div', 'share-segments')
  for (const { value, label: text } of qualities) {
    const label = element('label')
    const radio = element('input')
    Object.assign(radio, { type: 'radio', name: 'share-bitrate', value, checked: value === preset.quality })
    label.append(radio, element('span', '', text))
    segments.append(label)
  }
  tier.append(segments)
  const summary = element('p', 'share-target')
  summary.setAttribute('aria-live', 'polite')
  quality.append(tier, summary)
  const read = () => ({
    resolution: selects.resolution.value, fps: Number(selects.fps.value), mode: selects.mode.value,
    quality: segments.querySelector(':checked')?.value
  })
  const show = value => { summary.textContent = describe(value) }
  show(preset)
  return { read, show }
}

function showChoices(list, source, items) {
  // Screens in arrangement order (left to right), matching the map.
  if (source === 'screen') items = items.toSorted((a, b) => (a.display?.number ?? Infinity) - (b.display?.number ?? Infinity))
  for (const [index, item] of items.entries()) {
    const row = element('label')
    const radio = element('input')
    radio.type = 'radio'
    radio.name = 'share-source'
    radio.value = item.key
    row.append(radio)
    if (item.preview) {
      const image = element('img')
      image.src = item.preview
      image.alt = ''
      row.append(image)
    }
    const text = element('div', 'share-text')
    if (source === 'screen') {
      const { title, details } = describeScreen(item, index, items)
      text.append(element('bdi', '', title))
      const meta = element('small')
      for (const [flag, badge] of [[item.display?.primary, 'Primary'], [item.display?.internal, 'Built-in']]) {
        if (flag) meta.append(element('b', 'share-badge', badge), ' ')
      }
      meta.append(details.join(' · '))
      text.append(meta)
    } else {
      text.append(element('bdi', '', item.label || `${names[source]} ${index + 1}`))
    }
    row.append(text)
    if (source === 'screen' && item.display?.map) row.append(arrangement(item.display))
    list.append(row)
  }
}

// only: the source kinds offered ('window' | 'screen' | 'camera'); a second
// publication next to a live one offers the other kind (ui/call.js, Wave 031).
export async function chooseSource(signal, warn = () => {}, { only } = {}) {
  if (signal?.aborted || document.querySelector('#share-picker')) return null
  const dialog = document.createElement('dialog')
  dialog.id = 'share-picker'
  dialog.setAttribute('aria-labelledby', 'share-title')
  // Built as nodes (never parsed from markup).
  const node = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
    n.append(...kids)
    return n
  }
  const kind = value => node('button', { value, 'aria-pressed': 'false' }, names[value])
  const video = node('video', { muted: '', playsinline: '', 'aria-label': 'Live preview of your selection' })
  video.muted = true
  dialog.append(
    node('h2', { id: 'share-title' }, 'Share in this channel'),
    node('div', { class: 'share-kinds', role: 'group', 'aria-label': 'Source type', hidden: '' }, kind('window'), kind('screen'), kind('camera')),
    node('p', { role: 'status' }, 'Choose what to share. Voice stays separate.'),
    node('div', { role: 'radiogroup', 'aria-label': 'Available sources' }),
    node('figure', { class: 'share-preview', hidden: '' }, video,
      node('figcaption', {}, 'Live preview · only you can see this', node('span', { class: 'share-size' }))),
    node('fieldset', { class: 'share-quality', 'aria-label': 'Stream quality', hidden: '' }),
    node('label', { class: 'share-audio', hidden: '' }, 'Sound ', node('select', { name: 'share-sound' }), node('span', {}, '')),
    // Live level of the granted sound while the preview runs (On Air .oa-*).
    node('div', { class: 'share-level oa-field', hidden: '' },
      node('div', { class: 'oa-meter', role: 'meter', 'aria-valuemin': '-60', 'aria-valuemax': '0', 'aria-valuenow': '-60' }, node('i')),
      node('div', { class: 'oa-hint share-level-hint', 'aria-live': 'polite' })),
    node('div', { class: 'share-actions' }, node('button', {}, 'Cancel'), node('button', { class: 'primary', disabled: '' }, 'Share')))
  const kinds = dialog.querySelector('.share-kinds')
  const list = dialog.querySelector('[role=radiogroup]')
  const status = dialog.querySelector('[role=status]')
  const audio = dialog.querySelector('.share-audio select')
  const audioNote = dialog.querySelector('.share-audio span')
  const [cancel, share] = dialog.querySelectorAll('.share-actions button')
  const previewBox = dialog.querySelector('.share-preview')
  const previewVideo = previewBox.querySelector('video')
  const previewSize = previewBox.querySelector('.share-size')
  const quality = dialog.querySelector('.share-quality')
  const level = dialog.querySelector('.share-level')
  const levelMeter = level.querySelector('[role=meter]')
  const levelBar = levelMeter.querySelector('i')
  const levelHint = level.querySelector('.share-level-hint')
  level.style.marginTop = '10px'
  Object.assign(levelBar.style, { width: '100%', transformOrigin: 'left', transform: 'scaleX(0)' })
  // The stored preset applies to this share; a change is saved at once and
  // applied in place to an unconfirmed preview track (no new capture).
  let preset = loadPreset()
  const controls = qualityControls(quality, preset)
  const capture = window.stage.capture
  const { promise, resolve } = Promise.withResolvers()
  // requested: the button the user chose; source: the kind actually listed.
  // interrupted: a share attempt was revoked; keep saying so until the user acts.
  let id, requested, source, revision = 0, seen = 0, refresh, done = false, pending = false, interrupted = false
  let tracks = []
  // Portal preview: the one live track acquired from the system picker.
  let preview
  // Stream sound: main's capabilities, the Linux app list for this picker
  // and the saved choice. touched: the user chose in this dialog.
  let sound = loadSound(), soundCaps, soundApps = [], soundVersion = 0, touched = false, portalMode = false
  const soundRowHidden = () => audio.parentElement.hidden || !audio.options.length
  function soundChoice() {
    if (soundRowHidden()) return { mode: 'none' }
    const value = audio.value
    return value.startsWith('app:') ? { mode: 'app', appKey: value.slice(4) } : { mode: ['app', 'system'].includes(value) ? value : 'none' }
  }
  function soundHint(note) {
    audioNote.textContent = note ?? soundNotes[soundChoice().mode] ?? ''
  }
  // Fill the Sound select for a source kind ('window', 'screen', 'portal').
  // Linux lists apps playing sound now (PipeWire); Windows offers the shared
  // window's app (helper) and all desktop audio except Soundstage.
  async function soundRow(kind) {
    const version = ++soundVersion
    const row = audio.parentElement
    if (kind === 'camera' || !id) { row.hidden = true; return }
    soundCaps ??= await streamAudio.state().catch(() => null)
    if (!active() || version !== soundVersion) return
    if (!soundCaps?.system) { row.hidden = true; return }
    let note
    const options = [['none', 'No sound']]
    if (soundCaps.platform === 'windows') {
      if (kind === 'window' && soundCaps.helper) options.push(['app', 'Only the shared window’s app'])
      options.push(['system', 'All desktop audio except Soundstage'])
    } else {
      const listed = await streamAudio.apps(id).catch(() => ({ error: 'Stream audio is unavailable.' }))
      if (!active() || version !== soundVersion) return
      soundApps = listed.apps ?? []
      if (listed.error) note = listed.error
      else {
        for (const item of soundApps) options.push([`app:${item.appKey}`, item.name])
        options.push(['system', 'All apps except Soundstage'])
        if (!soundApps.length) note = 'No app is playing sound right now. Start it, then select the source type again.'
      }
    }
    audio.replaceChildren(...options.map(([value, text]) => new Option(text, value)))
    const values = options.map(([value]) => value)
    const saved = sound.mode === 'app' ? soundApps.find(item => item.name === sound.lastApp) : null
    audio.value = saved ? `app:${saved.appKey}` : values.includes(sound.mode) ? sound.mode :
      sound.mode === null && values.includes('app') ? 'app' : 'none'
    touched = false
    row.hidden = false
    soundHint(note)
  }
  // Linux: preselect the app whose name appears in the chosen window's title,
  // unless the user chose in this dialog or saved No sound.
  function matchSound(title) {
    if (touched || sound.mode === 'none' || !title) return
    const lower = title.toLowerCase()
    const found = soundApps.find(item => item.name.length >= 3 && lower.includes(item.name.toLowerCase()))
    if (found) { audio.value = `app:${found.appKey}`; soundHint() }
  }
  audio.onchange = () => {
    touched = true
    const { mode, appKey } = soundChoice()
    const name = soundApps.find(item => item.appKey === appKey)?.name
    sound = { mode, lastApp: name ?? sound.lastApp }
    try { localStorage.setItem(SOUND_KEY, JSON.stringify({ v: 1, ...sound })) } catch { /* not saved */ }
    soundHint()
  }
  // Adds the sound main granted for this picker (if any) to a capture before
  // it is confirmed. Nothing replaces a source that fails: no sound instead.
  async function attachSound(media) {
    const plan = await streamAudio.state({ id }).catch(() => null)
    if (!active() || (plan?.via !== 'device' && plan?.via !== 'pcm')) return
    const track = await streamAudio.attach(media, { id, via: plan.via, onEnded: message => warn(message) })
    if (track) tracks = media.getTracks()
    else if (active()) warn('Stream sound could not start, so this stream has no sound. Nothing else was shared instead.')
  }
  const stop = () => tracks.forEach(track => track.stop())
  const active = () => !done && dialog.open
  // reason: 'cancel' (the user), 'expired' (main's time limit) or none.
  function finish(result = null, reason) {
    if (done) return
    // The system picker for this request is open until getDisplayMedia settles.
    const systemPicker = !result && pending && requested === 'portal' && !preview
    done = true
    clearTimeout(refresh)
    endPreview()
    signal?.removeEventListener('abort', abort)
    if (!result) {
      stop()
      if (id) capture('cancel', { id }).catch(() => {})
    }
    dialog.close()
    dialog.remove()
    if (reason === 'expired') {
      warn(`Sharing timed out before you confirmed a source. Nothing was shared.${systemPicker ? ' ' + systemPickerNote : ''}`)
    } else if (reason === 'cancel' && systemPicker) warn(`Sharing cancelled. ${systemPickerNote}`)
    resolve(result)
  }
  const abort = () => finish()
  const dismiss = () => finish(null, 'cancel')
  signal?.addEventListener('abort', abort, { once: true })
  cancel.onclick = dialog.oncancel = dismiss
  dialog.onclose = abort
  document.body.append(dialog)
  dialog.showModal()

  function clearChoices() {
    revision++
    share.disabled = true
    // The portal's sound row is chosen before its system picker opens.
    if (!portalMode) { soundVersion++; audio.parentElement.hidden = true }
    list.replaceChildren()
  }
  function press(kind) {
    for (const button of kinds.children) button.setAttribute('aria-pressed', button.value === kind)
  }
  // Display layout changed: main has already revoked the old list or grant.
  // Show fresh screens with nothing selected. Portal feeds are not
  // positional; a lost portal source ends its track instead (revokePreview).
  function displaysChanged() {
    clearTimeout(refresh)
    clearChoices()
    const note = `Your displays changed${interrupted ? ' before sharing started. Nothing was shared.' : '.'} ` +
      'Choose a screen again.'
    status.textContent = note
    refresh = setTimeout(() => { if (active() && !pending) load('screen', note) }, 400)
  }
  async function follow() {
    while (active()) {
      const changed = await capture('changes', { id, seen }).catch(() => false)
      if (!changed || !active()) return
      seen = changed
      if (!pending && requested === 'screen') displaysChanged()
    }
  }

  // Sound meter: the level of the sound main granted for this picker, read
  // while its preview runs (the portal flow previews before publishing; the
  // window/screen flow grants sound only when Share is selected). After 2 s
  // of silence from the start it says so; nothing is substituted.
  const silentMs = 2000, silentPeak = 0.001 // -60 dBFS
  let meter
  function stopMeter() {
    meter?.stop?.()
    meter = undefined
    level.hidden = true
    levelHint.textContent = ''
    levelBar.style.transform = 'scaleX(0)'
  }
  async function startMeter(own) {
    stopMeter()
    const chosen = soundChoice()
    if (chosen.mode === 'none') return
    const mine = meter = { own }
    const plan = await streamAudio.state({ id }).catch(() => null)
    if (meter !== mine || preview !== own || !active() || (plan?.via !== 'device' && plan?.via !== 'pcm')) return
    const name = chosen.mode === 'app' ? (audio.selectedOptions[0]?.textContent || 'that app') : 'your other apps'
    levelMeter.setAttribute('aria-label', `Sound level from ${name}`)
    let started = performance.now(), heard = false, shown = 0
    const tap = await streamAudio.monitor(id, plan.via, peak => {
      if (meter !== mine) return
      const db = peak > 0 ? Math.max(-60, 20 * Math.log10(peak)) : -60
      // Fast attack, slow fall: readable at 10 updates a second.
      shown = Math.max((db + 60) / 60, shown - 0.08)
      levelBar.style.transform = `scaleX(${Math.min(1, shown).toFixed(3)})`
      levelMeter.setAttribute('aria-valuenow', String(Math.round(db)))
      levelMeter.setAttribute('aria-valuetext', peak >= silentPeak ? `${Math.round(db)} dB` : 'Silent')
      if (peak >= silentPeak) { heard = true; levelHint.textContent = '' }
      else if (!heard && performance.now() - started > silentMs && !levelHint.textContent) {
        levelHint.textContent = `No sound from ${name} yet. Play something in it, or choose another sound. Nothing else is shared instead.`
      }
    })
    if (!tap) return
    if (meter !== mine || preview !== own || !active()) return tap.stop()
    started = performance.now()
    mine.stop = tap.stop
    level.hidden = false
  }
  // Detach the preview UI and frame watchers. Track ownership stays with
  // `tracks`: finish() stops them unless they were confirmed and handed off.
  function endPreview() {
    stopMeter()
    if (!preview) return
    clearInterval(preview.timer)
    clearTimeout(preview.deadline)
    window.removeEventListener('blur', preview.blur)
    const [track] = preview.media.getVideoTracks()
    track.onended = track.onmute = track.onunmute = null
    previewVideo.srcObject = null
    previewBox.hidden = true
    previewSize.textContent = ''
    preview = undefined
  }
  // Apply the preset to the previewed track itself: same track, same
  // consent, no new picker. Started only after the first presented frame,
  // so the first-frame guard sees the capture exactly as delivered.
  function tunePreview() {
    const own = preview
    if (!own?.frames) return
    own.tuning = applyPreset(own.media.getVideoTracks()[0], preset).then(settings => {
      if (preview === own && settings.width) {
        previewSize.textContent = ` · ${settings.width}\u00a0×\u00a0${settings.height}, up to ${preset.fps}\u00a0fps`
      }
      return settings
    })
  }
  const fresh = () => !!preview && preview.frames >= 2 && previewVideo.videoWidth > 0 &&
    performance.now() - preview.last < freshFrameMs &&
    preview.media.getVideoTracks()[0].readyState === 'live' && !preview.media.getVideoTracks()[0].muted
  function updatePreview() {
    if (!preview || !active() || pending) return
    const ready = fresh()
    share.disabled = !ready
    status.textContent = ready
      ? 'This live preview is exactly what will be shared. Select Share to publish it to the channel. Sharing a whole screen includes notifications.'
      : 'Waiting for the selected window or screen to show frames. Nothing is shared yet.'
  }
  // Lost before confirmation: closed, stopped by the system or failed. Never
  // re-request or substitute a source; the user must pick again.
  function revokePreview(note) {
    if (!preview || done) return
    endPreview()
    stop()
    tracks = []
    pending = false
    share.disabled = true
    press()
    requested = source = undefined
    kinds.hidden = false
    quality.disabled = false
    audio.disabled = false
    void capture('revoke', { id }).catch(() => {})
    status.textContent = note
  }
  // displaced: focus came back after the system picker, then went to
  // another window before capture started (observed: GNOME's second picker).
  function showPreview(media, displaced = false) {
    const [track] = media.getVideoTracks()
    preview = { media, frames: 0, last: 0 }
    const own = preview
    const onFrame = () => {
      if (preview !== own) return
      own.frames++
      own.last = performance.now()
      if (own.frames === 1) tunePreview()
      updatePreview()
      previewVideo.requestVideoFrameCallback(onFrame)
    }
    track.onended = () => revokePreview('Your selection stopped before you shared it: the window closed, ' +
      `the system ended the capture or it became unavailable. Nothing was shared. ${pickAgain}`)
    track.onmute = track.onunmute = updatePreview
    own.timer = setInterval(updatePreview, 500)
    // Fail closed: never wait for, or preview, a replacement the desktop
    // may offer after the picked window closed. Stopping the capture ends
    // that request (GNOME then closes its second picker); the user picks
    // again from Soundstage. Losing focus before the first frame means
    // another picker took over; otherwise a bounded wait catches it.
    const unstarted = () => {
      if (preview !== own || own.frames > 0 || track.stats?.totalFrames > 0) return
      revokePreview('Capture did not start: the window or screen you picked closed or became unavailable. ' +
        `Nothing was shared. ${systemPickerNote} ${pickAgain}`)
    }
    own.deadline = setTimeout(unstarted, displaced ? 0 : firstFrameMs)
    own.blur = unstarted
    window.addEventListener('blur', unstarted)
    previewVideo.srcObject = new MediaStream([track])
    previewBox.hidden = false
    previewVideo.requestVideoFrameCallback(onFrame)
    previewVideo.play().catch(() => {})
    updatePreview()
    void startMeter(own)
  }
  // One click, one system picker, one acquisition. The track is previewed
  // locally and only published after the user confirms that same feed.
  async function pickPortal() {
    clearTimeout(refresh)
    clearChoices()
    const version = revision
    requested = source = 'portal'
    press('portal')
    pending = true
    status.textContent = 'Select one window or screen in the system dialog…'
    let media, refocused = false
    const onFocus = () => { refocused = true }
    window.addEventListener('focus', onFocus)
    try {
      await opened
      if (!active() || version !== revision) return
      // App sound (PipeWire) is linked before the system picker opens.
      const chosen = soundChoice()
      audio.disabled = true
      // The sound choice stays locked while this pick and its preview last.
      const armed = await capture('portal', { id, audio: chosen.mode, appKey: chosen.appKey })
      if (!active() || version !== revision) return
      if (armed !== true) audio.disabled = false
      if (armed === 'audio' || armed === 'gone') {
        pending = false
        press()
        requested = source = undefined
        status.textContent = armed === 'gone' ? 'That app stopped playing. Choose its sound again, then “Window or screen…”.'
          : 'Couldn’t start sound from that app. Choose another sound option, or No sound, then “Window or screen…”.'
        void soundRow('portal')
        return
      }
      if (armed !== true) throw new Error('busy')
      media = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints(preset), audio: false })
    } catch (error) {
      if (!active() || version !== revision) return
      const outcome = error?.message === 'busy' ? 'busy' : await capture('revoke', { id }).catch(() => null)
      if (!active() || version !== revision) return
      audio.disabled = false
      pending = false
      press()
      requested = source = undefined
      status.textContent = outcome === 'busy'
        ? 'An earlier system picker is still open. Cancel it, then choose “Window or screen…” again.'
        : outcome === 'selected'
          ? `Nothing was shared. The window or screen you picked closed or became unavailable before capture started. ${pickAgain}`
          // The portal reports a cancel and a pick that vanished alike.
          : 'Nothing was shared. The system picker was cancelled, or what you picked closed before sharing could start. ' +
            'If no picker appeared, your desktop may be missing a screen sharing portal (xdg-desktop-portal with PipeWire).'
      return
    } finally {
      window.removeEventListener('focus', onFocus)
    }
    tracks = media.getTracks()
    if (!active() || version !== revision) return stop()
    pending = false
    if (media.getVideoTracks().length !== 1 || media.getAudioTracks().length) {
      stop()
      tracks = []
      press()
      requested = source = undefined
      audio.disabled = false
      void capture('revoke', { id }).catch(() => {})
      status.textContent = 'Unexpected capture. Nothing was shared.'
      return
    }
    showPreview(media, refocused && !document.hasFocus())
  }
  // The user confirmed the previewed feed. Publish exactly that track.
  async function confirmPreview() {
    if (!fresh()) return updatePreview()
    const own = preview
    const { media } = own
    const [track] = media.getVideoTracks()
    pending = true
    share.disabled = true
    kinds.hidden = true
    quality.disabled = true
    status.textContent = 'Starting to share…'
    // A quality change made just before Share finishes on the same track.
    await own.tuning
    if (!active()) return
    if (preview !== own) return
    await attachSound(media)
    if (!active() || preview !== own) return
    const valid = await capture('finish', { id }).catch(() => null)
    if (!active()) return
    if (valid !== true || track.readyState !== 'live') {
      if (track.readyState !== 'live') warn('Your selection stopped before sharing started. Nothing was shared.')
      return abort()
    }
    endPreview()
    track.addEventListener('ended', () => {
      if (!signal?.aborted) warn('Sharing stopped: the shared window closed or your system ended the capture.')
    }, { once: true })
    finish({ media, source: 'screen', name: portalName, encoding: encoding(preset) })
  }

  const opened = capture('open').then(info => {
    if (!info) return finish()
    id = info.id
    if (done) return capture('cancel', { id })
    if (info.portal) {
      const [desktop, screen] = kinds.children
      desktop.value = 'portal'
      desktop.textContent = 'Window or screen…'
      screen.remove()
      status.textContent = 'Pick a window or screen in your desktop’s picker. You’ll see a live preview here before anything is shared. Voice stays separate.'
      portalMode = true
      void soundRow('portal')
    }
    // A second publication: only the kinds that may go next to the live one.
    if (only) for (const button of [...kinds.children]) if (!only.includes(button.value === 'portal' ? 'screen' : button.value)) button.remove()
    kinds.hidden = quality.hidden = false
    capture('watch', { id }).then(completed => {
      if (completed === 'expired') finish(null, 'expired')
      else if (!completed) abort()
    }, abort)
    follow()
    return info
  }).catch(abort)

  async function load(kind, note) {
    clearTimeout(refresh)
    clearChoices()
    const version = revision
    requested = source = kind
    press(kind)
    status.textContent = note ?? 'Finding sources…'
    await opened
    if (!active() || version !== revision) return
    try {
      let items = await capture('list', { id, source })
      if (!active() || version !== revision) return
      if (items === 'changed') return displaysChanged()
      if (!items) return abort()
      if (source === 'camera') items = await cameras()
      if (!active() || version !== revision) return
      if (!items.length) {
        status.textContent = source === 'screen' ? 'No screens available. This list updates when a display connects.' :
          `No ${source}s available. Select the source type again to refresh.`
        return
      }
      showChoices(list, source, items)
      const advice = source === 'screen' ? 'Everything on the selected screen will be visible, including notifications.' :
        source === 'camera' ? 'Select a camera. Your microphone won’t be shared.' : 'Select one window. Its title won’t be used as the stream name.'
      status.textContent = note ? `${note} ${advice}` : advice
      void soundRow(source)
    } catch {
      if (version === revision) status.textContent = 'Could not list sources. Check system permissions and try again.'
    }
  }
  // The grant was revoked before sharing finished. Nothing was published;
  // return to a fresh list instead of capturing a different source.
  function retry(reason) {
    pending = false
    tracks = []
    kinds.hidden = quality.disabled = false
    if (reason === 'gone') return load('window', 'That window closed. Choose a window again.')
    if (reason === 'audio') return load(source, 'Couldn’t start that sound source. Choose again, or pick No sound.')
    interrupted = true
    displaysChanged()
  }

  kinds.onclick = async event => {
    if (!event.isTrusted || pending || !event.target.matches('button')) return
    interrupted = false
    const kind = event.target.value
    if (preview) {
      // A deliberate new choice discards the unconfirmed preview first.
      endPreview()
      stop()
      tracks = []
      pending = true
      await capture('revoke', { id }).catch(() => {})
      pending = false
      audio.disabled = false
      if (!active()) return
    }
    if (kind === 'portal') return pickPortal()
    load(kind)
  }
  list.onchange = () => {
    const checked = list.querySelector(':checked')
    share.disabled = !checked
    if (source === 'window') matchSound(checked?.closest('label')?.querySelector('bdi')?.textContent)
  }
  quality.onchange = () => {
    preset = savePreset(controls.read())
    controls.show(preset)
    if (preview && !pending) tunePreview()
  }
  share.onclick = async event => {
    if (preview) {
      if (event.isTrusted && !pending && active()) await confirmPreview()
      return
    }
    const selected = list.querySelector(':checked')
    if (!event.isTrusted || pending || !selected || !active()) return
    const key = selected.value
    const chosen = soundChoice()
    pending = true
    interrupted = false
    clearTimeout(refresh)
    share.disabled = quality.disabled = true
    kinds.hidden = audio.parentElement.hidden = true
    list.replaceChildren()
    status.textContent = 'Starting capture…'
    try {
      const granted = await capture('grant', { id, source, key, audio: chosen.mode, appKey: chosen.appKey })
      if (!active()) return abort()
      if (granted === 'changed' || granted === 'gone' || granted === 'audio') return retry(granted)
      if (granted !== true) return abort()
      // Main started the sound source; Chromium captures it only for
      // Windows system audio (restrictOwnAudio loopback).
      const plan = chosen.mode === 'none' ? null : await streamAudio.state({ id }).catch(() => null)
      if (!active()) return abort()
      const system = plan?.via === 'loopback'
      const media = await captureStream(source, { audio: system, deviceId: key, constraints: videoConstraints(preset) })
      tracks = media.getTracks()
      if (!active()) return stop()
      const [video] = media.getVideoTracks()
      if (media.getVideoTracks().length !== 1 || media.getAudioTracks().length > Number(system) ||
          (source === 'camera' && video.getSettings().deviceId !== key)) throw new Error('Unexpected capture')
      if (system && !media.getAudioTracks().length) {
        warn('System audio was not shared: Windows could not keep Soundstage’s own sound (this call) out of it. Your stream has no sound.')
      }
      // Caps again on the live track (a capture backend may ignore request
      // constraints), plus the content hint.
      await applyPreset(video, preset)
      if (!active()) return stop()
      await attachSound(media)
      if (!active()) return stop()
      const valid = await capture('finish', { id })
      if (valid === 'changed' && active()) { stop(); return retry('changed') }
      if (valid !== true || !active() || tracks.some(track => track.readyState !== 'live')) {
        if (valid === true && source === 'screen') void capture('release', { id }).catch(() => {})
        return abort()
      }
      signal?.addEventListener('abort', stop, { once: true })
      media.addEventListener('inactive', () => {
        signal?.removeEventListener('abort', stop)
        if (source === 'screen') void capture('release', { id }).catch(() => {})
      }, { once: true })
      if (source === 'screen') {
        void capture('monitor', { id }).catch(() => true).then(changed => {
          if (changed === false || !media.active) return
          stop()
          if (!signal?.aborted) warn('Screen sharing stopped because your displays changed. Choose a screen again to resume.')
        })
      }
      finish({ media, source, name: names[source], encoding: encoding(preset) })
    } catch {
      stop()
      if (!active()) return
      const state = await capture('failed', { id }).catch(() => null)
      if (!active()) return
      if (state === 'changed') return retry('changed')
      status.textContent = 'Could not start sharing. Check the source and system permissions, then try again.'
      share.hidden = true
      cancel.textContent = 'Close'
      cancel.focus()
    }
  }
  return promise
}
