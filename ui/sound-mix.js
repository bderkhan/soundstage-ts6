// Stream sound: which apps are heard in a share and how loud (design
// wave031 §2). One component, two homes: the Sound row and panel of the
// share picker (ui/share.js) and, while live, the Stream sound popover
// (openStreamSound). Sources, capture and the app list come from main
// through ui/stream-audio.js; this only shows them and keeps the choice.
// An app is heard only when it is ticked here. One that closes or fails
// stays as a row that says so; nothing is ticked or shared in its place.
import { icon } from './icons.js'
import { toastStack } from './toast-stack.js'
import * as streamAudio from './stream-audio.js'

const link = document.createElement('link')
link.rel = 'stylesheet'
link.href = new URL('./sound-mix.css', import.meta.url).href
document.head.append(link)

const MAX_REMEMBERED = 24
// The choice, kept on this computer and written only when the user changes
// it: {v:2, mode, apps:[name], volumes:{name: 0..1}, all}. App names only.
// v1 ({mode:'app', lastApp}) knew one app; without a name it meant the
// shared window's app, which is what a window share starts with anyway.
const KEY = 'soundstage.streamAudio.v2', OLD_KEY = 'soundstage.streamAudio.v1'
const isName = value => typeof value === 'string' && value.length > 0 && value.length <= 120
const unit = value => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1
function load() {
  const read = key => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null } }
  let value = read(KEY)
  if (value?.v !== 2) {
    const old = read(OLD_KEY)
    value = old?.mode === 'app' ? isName(old.lastApp) && { mode: 'apps', apps: [old.lastApp] } : old
  }
  return {
    mode: ['none', 'apps', 'system'].includes(value?.mode) ? value.mode : null,
    apps: (Array.isArray(value?.apps) ? value.apps : []).filter(isName).slice(0, 8),
    volumes: new Map(Object.entries(value?.volumes ?? {}).filter(([name]) => isName(name)).slice(0, MAX_REMEMBERED).map(([name, v]) => [name, unit(v)])),
    all: unit(value?.all),
  }
}
function save({ mode, apps, volumes, all }) {
  try { localStorage.setItem(KEY, JSON.stringify({ v: 2, mode, apps, volumes: Object.fromEntries([...volumes].slice(-MAX_REMEMBERED)), all })) } catch { /* not saved */ }
}

const el = (tag, className, ...kids) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...kids)
  return node
}
const button = (className, ...kids) => Object.assign(el('button', className, ...kids), { type: 'button' })
// Lucide glyphs (lucide-static 1.91.0, ISC) only this component draws.
const PATHS = {
  back: 'M12 19l-7-7 7-7M19 12H5',
  music: 'M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19M15 16a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M3 19a3 3 0 1 0 6 0a3 3 0 1 0 -6 0',
  globe: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20',
}
function drawn(name) {
  const svg = icon('check')
  svg.firstElementChild.setAttribute('d', PATHS[name])
  return svg
}
// An icon where the app is obvious by name, else its initial.
const KNOWN = [[/spotify|music|rhythmbox|strawberry|foobar|winamp|itunes|tidal|deezer|audacious|elisa/i, 'music'],
  [/firefox|chrom(e|ium)|brave|\bedge\b|opera|vivaldi|librewolf|zen browser/i, 'globe']]
const glyphFor = name => { const known = KNOWN.find(([test]) => test.test(name)); return known ? drawn(known[1]) : (name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase() }
const percent = value => `${Math.round(value * 100)}%`

const FOOT = {
  apps: 'Only ticked apps are heard. This call is never included. An app that closes goes silent; nothing else is shared instead.',
  system: 'Sound from all your other apps is shared. This call is never included.',
}
const OLD_WINDOWS = 'Picking apps needs Windows 10 version 2004 or newer. Sound from your other apps can still be shared.'
const NO_APPS = 'Picking apps isn’t available on this PC. Sound from your other apps can still be shared.'
const NO_PIPEWIRE = 'Stream sound needs PipeWire. Your system uses PulseAudio only.'
const NO_SOUND = 'Stream sound couldn’t start on this system. You can share without sound.'

// ---------- rows and choice (both homes) ----------
// onTicks(): the ticked set changed by the user. onVolume(name, value): a
// fader moved (name undefined: the one Level row).
function mixer({ live = false, onTicks = () => {}, onVolume = () => {} } = {}) {
  let apps = [] // the list main shows: {key, name, binary, playing, under?}
  let max = 8, perApp = true, metered = true
  const names = new Map() // key -> name, also of apps that are gone
  const states = new Map() // key -> 'gone' | 'failed' | 'included' ... (live)
  const offered = new Set() // remembered names shown while not playing
  const choice = { keys: new Set(), wants: new Set(), volumes: new Map(), all: 1 }
  const shown = new Map() // row id -> its nodes
  const rows = el('div', 'mx__rows')
  rows.setAttribute('role', 'group')
  rows.setAttribute('aria-label', 'Apps to share sound from')
  const empty = el('div', 'mx__empty', el('b', '', 'No app is playing sound'), el('span', '', 'Start something in the app you want to share. It shows up here by itself.'))
  const allFader = fader('Volume of all ticked apps together', value => { choice.all = value; onVolume(undefined, value); paint() })
  const all = el('div', 'mx__all', el('b', '', 'Level'), el('span', '', 'all ticked apps together'), allFader.input, allFader.value)
  const full = el('p', 'mx__full', '')
  full.setAttribute('aria-live', 'polite')
  const node = el('div', 'mx__list', rows, empty, all, full)
  const count = () => choice.keys.size + choice.wants.size
  const volumeOf = name => name === undefined ? choice.all : choice.volumes.get(name) ?? 1

  function fader(label, onInput) {
    const input = el('input', 'mx__fader'), value = el('span', 'mx__v')
    Object.assign(input, { type: 'range', min: 0, max: 100, step: 1 })
    input.setAttribute('aria-label', label)
    input.oninput = () => onInput(Number(input.value) / 100)
    return { input, value, set(v, text = percent(v)) {
      const at = String(Math.round(v * 100))
      if (input.value !== at) input.value = at
      input.style.setProperty('--fill', `${at}%`)
      input.setAttribute('aria-valuetext', `${at}%`)
      value.textContent = text
    } }
  }
  // Inside the process tree of another ticked app (a game its launcher
  // started): that app's capture already has it.
  function host(app) {
    for (let depth = 0, at = app; at?.under && depth < 8; depth++) {
      at = apps.find(other => other.key === at.under)
      if (at && choice.keys.has(at.key)) return at
    }
  }
  function list() {
    const out = apps.map(app => {
      const inside = host(app), state = states.get(app.key)
      return { id: app.key, key: app.key, name: app.name, untracked: app.untracked, quiet: !app.playing && !metered, ticked: choice.keys.has(app.key) || !!inside,
        ...(inside && { inside: inside.name, off: true }), ...(state === 'failed' && { gone: 'Couldn’t capture · silent now' }) }
    })
    for (const key of choice.keys) if (!apps.some(app => app.key === key)) out.push({ id: key, key, name: names.get(key) ?? 'Unknown app', ticked: true, gone: states.get(key) === 'failed' ? 'Couldn’t capture · silent now' : 'Closed · silent now' })
    for (const name of offered) out.push({ id: `name:${name}`, want: name, name, ticked: choice.wants.has(name), waiting: true })
    // Two processes of the same program are told apart.
    const seen = new Map()
    for (const row of out) { const n = (seen.get(row.name) ?? 0) + 1; seen.set(row.name, n); row.label = n > 1 ? `${row.name} (${n})` : row.name }
    return out
  }
  function make(id) {
    const tick = el('input', 'mx__cb')
    tick.type = 'checkbox'
    const bar = el('i'), meter = el('div', 'oa-meter', bar), title = el('b'), note = el('small')
    meter.setAttribute('aria-hidden', 'true')
    const app = el('span', 'mx__app')
    app.setAttribute('aria-hidden', 'true')
    const check = el('span', 'oa-check')
    check.setAttribute('aria-hidden', 'true')
    const pick = el('label', 'mx__pick', tick, check, app, el('span', 'mx__n', title, meter, note))
    const row = { level: 0, bar, meter, title, note, app, check, tick, node: undefined }
    row.fader = fader('', value => { choice.volumes.delete(row.name); choice.volumes.set(row.name, value); onVolume(row.name, value); paint() })
    row.node = el('div', 'mx__r', pick, row.fader.input, row.fader.value)
    tick.onchange = () => {
      const { key, want } = row
      if (key) tick.checked ? choice.keys.add(key) : choice.keys.delete(key)
      else tick.checked ? choice.wants.add(want) : choice.wants.delete(want)
      if (live && !tick.checked) { offered.delete(want); states.delete(key) }
      paint()
      onTicks()
    }
    shown.set(id, row)
    return row
  }
  function paint() {
    const items = list(), ids = new Set(items.map(item => item.id)), atMax = count() >= max
    for (const [id, row] of shown) if (!ids.has(id)) { row.node.remove(); shown.delete(id) }
    for (const [index, item] of items.entries()) {
      const row = shown.get(item.id) ?? make(item.id)
      if (row.name !== item.name) row.app.replaceChildren(glyphFor(item.name))
      Object.assign(row, { key: item.key, want: item.want, name: item.name })
      row.title.textContent = item.label
      row.tick.checked = item.ticked
      row.tick.disabled = !!item.off || !item.ticked && atMax
      row.check.classList.toggle('is-off', !item.ticked)
      if (item.ticked !== !!row.check.firstChild) row.check.replaceChildren(...item.ticked ? [icon('check')] : [])
      row.note.textContent = item.gone ?? (item.waiting ? 'Not playing right now · added when it starts' : item.inside ? `Included with ${item.inside}` : item.untracked ? 'Soundstage can’t tell when this app closes' : item.quiet ? 'Not playing right now' : '')
      row.note.hidden = !row.note.textContent
      row.meter.hidden = !metered || !!(item.gone || item.waiting || item.inside)
      row.node.className = `mx__r${item.ticked ? '' : ' is-off'}${item.gone ? ' is-gone' : ''}${item.waiting ? ' is-wait' : ''}`
      row.fader.input.hidden = row.fader.value.hidden = !perApp
      row.fader.input.disabled = !item.ticked || !!item.inside
      row.fader.input.setAttribute('aria-label', `${item.label} volume`)
      row.fader.set(volumeOf(item.inside ?? item.name), item.ticked ? undefined : 'Off')
      // Insert only when the place is wrong: moving a node drops its focus.
      if (rows.children[index] !== row.node) rows.insertBefore(row.node, rows.children[index] ?? null)
    }
    rows.classList.toggle('is-plain', !perApp)
    rows.hidden = !items.length
    empty.hidden = !!items.length
    all.hidden = perApp || !items.length
    allFader.set(choice.all)
    full.textContent = atMax ? `One stream can share up to ${max} apps.` : ''
    full.hidden = !atMax
  }
  return {
    node, choice, volumeOf, paint, count, names,
    set({ apps: next, volume, levels, max: cap }) {
      if (cap) max = cap
      if (volume !== undefined) perApp = volume
      if (levels !== undefined) metered = levels
      if (next) {
        apps = next
        for (const app of apps) names.set(app.key, app.name)
        // Before sharing, a ticked app that closed is simply one to wait for,
        // and a remembered one that starts playing is ticked. Live, main
        // does both and says so (state()).
        if (!live) {
          for (const key of [...choice.keys]) if (!apps.some(app => app.key === key)) { choice.keys.delete(key); offered.add(names.get(key)); choice.wants.add(names.get(key)) }
          for (const name of [...offered]) {
            const app = apps.find(app => app.name === name && app.playing && !choice.keys.has(app.key))
            if (!app) continue
            offered.delete(name)
            if (choice.wants.delete(name)) choice.keys.add(app.key)
          }
        }
      }
      paint()
    },
    // Remembered names: ticked where they play, waiting where they do not.
    tickNames(wanted) {
      choice.keys.clear(); choice.wants.clear(); offered.clear()
      for (const name of wanted) { offered.add(name); choice.wants.add(name) }
      this.set({ apps })
    },
    tickOnly(key) { choice.keys.clear(); choice.wants.clear(); offered.clear(); choice.keys.add(key); paint() },
    snapshot: () => ({ keys: new Set(choice.keys), wants: new Set(choice.wants), offered: new Set(offered), volumes: new Map(choice.volumes), all: choice.all }),
    restore({ offered: was, ...before }) {
      Object.assign(choice, before)
      for (const name of was) offered.add(name)
      this.set({ apps }) // the list may have moved on
    },
    ticked: () => [...[...choice.keys].map(key => names.get(key)), ...choice.wants],
    // Live: what main reports for the running stream.
    state({ app, state }) {
      names.set(app.key, app.name)
      states.set(app.key, state)
      if (offered.delete(app.name)) { choice.wants.delete(app.name); choice.keys.add(app.key) }
      paint()
    },
    adopt({ apps: picks, wants }) {
      choice.keys = new Set(picks.map(pick => pick.key))
      choice.wants = new Set(wants)
      offered.clear()
      for (const name of wants) offered.add(name)
      for (const pick of picks) { names.set(pick.key, pick.name); states.set(pick.key, pick.state) }
      paint()
    },
    levels(values) {
      for (const row of shown.values()) {
        const peak = values[row.key] ?? 0
        // Fast attack, slow fall: readable at 10 updates a second.
        row.level = Math.max(peak > 0 ? Math.max(0, (60 + 20 * Math.log10(peak)) / 60) : 0, row.level - 0.08)
        row.bar.style.width = `${(Math.min(1, row.level) * 100).toFixed(1)}%`
      }
    },
  }
}

// A single short-lived warning is easy to miss while streaming, and a
// second app closing would replace it. Give each its own dismissible toast.
export function showSoundNote(message, media) {
  const stack = toastStack(), dismiss = button('oa-icbtn x', icon('close'))
  dismiss.setAttribute('aria-label', 'Dismiss')
  const node = el('div', 'oa-toast mx-notice', el('div', 'oa-toast__hd', icon('audioLines'), 'Stream sound', dismiss), el('p', '', message))
  node.setAttribute('role', 'alert')
  let timer
  const close = () => {
    clearTimeout(timer)
    media.removeEventListener('inactive', close)
    stack.remove(node)
  }
  const arm = () => {
    clearTimeout(timer)
    if (!node.matches(':hover,:focus-within')) timer = setTimeout(close, 12000)
  }
  dismiss.onclick = close
  node.onpointerenter = node.onpointerleave = node.onfocusin = node.onfocusout = arm
  media.addEventListener('inactive', close)
  stack.add(node)
  arm()
}

// ---------- home 1: the share picker ----------
// summary: the Sound row. panel: the drill-in, shown while the dialog has
// the class is-sound. start(id) once the picker has an id.
export function pickerSound(dialog, { onChange = () => {} } = {}) {
  const saved = load()
  const mix = mixer({ onTicks: () => { mode = 'apps'; paint() }, onVolume: () => paint() })
  let mode = saved.mode ?? 'none', id, caps, started, touched = false, before, listing = false, reason = '', match
  mix.choice.volumes = new Map(saved.volumes)
  mix.choice.all = saved.all

  const chips = el('span'), change = button('oa-btn oa-btn--sm', 'Change', icon('chevron-right'))
  const summary = el('div', 'mx-sum', el('b', '', 'Sound'), chips, change)
  summary.hidden = true
  const back = button('oa-icbtn', drawn('back')), title = el('h2', '', 'Stream sound'), now = el('p', '', 'Playing now')
  title.id = 'share-sound-title'
  back.setAttribute('aria-label', 'Back')
  const seg = el('div', 'mx__seg')
  seg.setAttribute('role', 'radiogroup')
  seg.setAttribute('aria-label', 'Stream sound')
  const options = [['none', 'No sound'], ['apps', 'Apps I pick'], ['system', 'All but this call']].map(([value, text]) => {
    const option = button('', text)
    option.value = value
    option.setAttribute('role', 'radio')
    option.onclick = () => { if (allowed(value)) { mode = value; paint() } }
    return option
  })
  seg.append(...options)
  seg.onkeydown = event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    for (let i = options.findIndex(option => option.value === mode) + step, n = 0; n < 3; i += step, n++) {
      const option = options[(i + 3) % 3]
      if (allowed(option.value)) { option.click(); option.focus(); return }
    }
  }
  const footText = el('span'), foot = el('div', 'mx__foot', icon('info'), footText)
  const why = el('p', 'mx__why')
  why.id = 'share-sound-why'
  const cancel = button('', 'Cancel'), done = button('primary', 'Done')
  const panel = el('div', 'mx-panel', el('div', 'mx-hd', back, title, now), el('div', 'mx', seg, why, mix.node, foot), el('div', 'mx-acts', cancel, done))
  panel.hidden = true

  const allowed = value => value === 'none' || value === 'apps' && listing || value === 'system' && !!caps?.system && reason !== NO_PIPEWIRE && reason !== NO_SOUND
  // What Share will use: never more than what is ticked and available.
  const effective = () => !allowed(mode) || mode === 'apps' && !mix.count() ? 'none' : mode
  function paint() {
    const current = allowed(mode) ? mode : 'none'
    for (const option of options) {
      const checked = option.value === current
      option.setAttribute('aria-checked', String(checked))
      option.setAttribute('aria-disabled', String(!allowed(option.value)))
      if (!allowed(option.value)) option.setAttribute('aria-describedby', why.id); else option.removeAttribute('aria-describedby')
      option.tabIndex = checked ? 0 : -1
    }
    why.textContent = reason
    why.hidden = !reason
    mix.node.hidden = current !== 'apps'
    now.hidden = current !== 'apps'
    footText.textContent = FOOT[current] ?? ''
    foot.hidden = !FOOT[current]
    const use = effective(), picked = use === 'apps' ? mix.ticked() : []
    const text = use === 'none' ? ['No sound'] : use === 'system' ? ['All but this call'] : picked
    const chip = (name, extra) => el('span', 'chip', el('b', '', name), ...extra ? [el('i', '', extra)] : [])
    const shown = text.slice(0, text.length > 3 ? 2 : 3)
    chips.replaceChildren(...shown.map(name => chip(name, use === 'apps' && volumes && percent(mix.volumeOf(name)))), ...text.length > shown.length ? [chip(`+${text.length - shown.length}`)] : [])
    change.setAttribute('aria-label', `Change stream sound. Now: ${use === 'apps' ? picked.map(name => volumes ? `${name} ${percent(mix.volumeOf(name))}` : name).join(', ') : text[0]}`)
  }
  let volumes = true
  // The saved choice, adjusted to the window that will be shared: its own
  // app alone, unless it is one of the remembered apps (then all of them).
  function preselect() {
    if (touched || !panel.hidden) return // never under the user's hands
    mode = saved.mode ?? (match ? 'apps' : 'none')
    const name = match && mix.names.get(match)
    if (mode === 'apps' && match && !saved.apps.includes(name)) mix.tickOnly(match)
    else mix.tickNames(saved.apps)
    paint()
  }
  async function watch(levels) {
    const result = await streamAudio.watch(id, { levels,
      onApps: ({ apps, error }) => {
        if (error) { listing = false; reason = caps?.platform === 'linux' ? NO_SOUND : NO_APPS; paint(); return }
        mix.set({ apps }); paint()
      },
      onLevels: values => mix.levels(values) })
    if (result.error) {
      listing = false
      reason = result.code === 'ERR_NO_PIPEWIRE' ? NO_PIPEWIRE : caps.platform === 'linux' ? NO_SOUND : NO_APPS
      return
    }
    listing = true
    reason = ''
    volumes = result.volume
    mix.set({ ...result, max: caps.max })
  }
  async function start(pickerId) {
    id = pickerId
    caps ??= await streamAudio.state().catch(() => null)
    if (!dialog.open || !caps?.system) return false
    if (caps.apps) await watch(false)
    else reason = caps.reason === 'windows' ? OLD_WINDOWS : NO_APPS
    if (!dialog.open) { streamAudio.unwatch(id); return false }
    preselect()
    return true
  }

  function open() {
    before = { mode, mix: mix.snapshot() }
    panel.hidden = false
    dialog.classList.add('is-sound')
    dialog.setAttribute('aria-labelledby', title.id)
    mix.paint()
    paint()
    options.find(option => option.tabIndex === 0)?.focus()
    if (listing) void watch(true).then(paint)
  }
  function close(keep) {
    if (panel.hidden) return
    if (keep) {
      touched = true
      saved.mode = allowed(mode) ? mode : saved.mode
      if (mode === 'apps') saved.apps = [...new Set(mix.ticked())]
      save({ mode: saved.mode, apps: saved.apps, volumes: mix.choice.volumes, all: mix.choice.all })
    } else {
      mode = before.mode
      mix.restore(before.mix)
    }
    panel.hidden = true
    dialog.classList.remove('is-sound')
    dialog.setAttribute('aria-labelledby', 'share-title')
    paint()
    if (listing) void watch(false).then(paint)
    change.focus()
    onChange()
  }
  summary.onclick = open
  back.onclick = cancel.onclick = () => close(false)
  done.onclick = () => close(true)
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return
    event.preventDefault()
    event.stopPropagation()
    close(false)
  })
  paint()
  return {
    summary, panel,
    isOpen: () => !panel.hidden,
    back: () => close(false),
    // Shows the row for a source kind that can carry sound.
    async show(pickerId) {
      started ??= start(pickerId)
      if (await started && dialog.open) summary.hidden = false
      else if (dialog.open) summary.hidden = true
    },
    hide() { summary.hidden = true },
    // The window picked for this share: its app's key (Windows) or title.
    matchWindow({ key, title: windowTitle = '' }) {
      const lower = windowTitle.toLowerCase()
      match = key ?? [...mix.names].find(([, name]) => name.length >= 3 && lower.includes(name.toLowerCase()))?.[0]
      preselect()
    },
    platform: () => caps?.platform,
    // Arguments of the capture grant: hidden means No sound.
    grant: () => summary.hidden ? { audio: 'none' } : { audio: effective(), ...(effective() === 'apps' && { keys: [...mix.choice.keys], wants: [...mix.choice.wants] }) },
    volume: name => name === undefined && effective() !== 'apps' ? 1 : mix.volumeOf(name),
  }
}

// ---------- home 2: while live ----------
// Opens over anchor (the Stream sound button of your own tile, or the item
// in Your streams). media: the published MediaStream. label: 'Screen ·
// Valorant'. watching: how many people watch. Returns {update(watching),
// close()}.
let current
export function openStreamSound(anchor, { media, label = '', watching = 0 } = {}) {
  if (current?.anchor === anchor) { current.close(); return current }
  current?.close()
  const id = streamAudio.soundOf(media)
  const node = el('section', 'mx-pop')
  node.setAttribute('role', 'dialog')
  node.setAttribute('aria-label', 'Stream sound')
  node.popover = 'auto'
  const footText = el('span'), foot = el('div', 'mx__foot', icon('info'), footText)
  const body = el('div', 'mx')
  const note = text => { body.replaceChildren(el('p', 'mx__why', text)); foot.hidden = true }
  node.append(el('header', '', el('b', '', 'Stream sound'), el('small', '', label)), body, foot)
  const self = { anchor, close() { if (node.matches(':popover-open')) node.hidePopover() }, update(n) {
    footText.textContent = n > 0 ? `Changes are heard right away by the ${n === 1 ? '1 person' : `${n} people`} watching.` : 'Changes are heard right away by anyone who watches.'
  } }
  const saved = load()
  const keep = () => {
    saved.mode = 'apps'
    saved.apps = [...new Set(mix.ticked())]
    saved.volumes = mix.choice.volumes
    saved.all = mix.choice.all
    save(saved)
  }
  const mix = mixer({ live: true,
    onTicks: () => {
      keep()
      void streamAudio.pick(id, [...mix.choice.keys], [...mix.choice.wants], mix.volumeOf).then(result => {
        if (result.apps && node.isConnected) mix.adopt(result)
      })
    },
    onVolume: (name, value) => { keep(); streamAudio.setVolume(id, name, value) } })
  function place() {
    const at = anchor.getBoundingClientRect(), width = node.offsetWidth, height = node.offsetHeight
    const top = at.top - 8 - height
    node.style.left = `${Math.max(8, Math.min(at.right - width, innerWidth - width - 8))}px`
    node.style.top = `${top >= 8 ? top : Math.min(at.bottom + 8, Math.max(8, innerHeight - height - 8))}px`
  }
  let again = false
  async function start() {
    const plan = id && await streamAudio.state({ id }).catch(() => null)
    if (plan?.mode !== 'apps') {
      return note(plan?.mode === 'system' ? 'This stream shares the sound of all your other apps, never this call. To pick apps, stop it and share again.'
        : 'This stream has no sound. To add some, stop it and share again.')
    }
    mix.choice.volumes = saved.volumes
    mix.choice.all = saved.all
    const result = await streamAudio.watch(id, { levels: true,
      // The list ended: with the sound itself (start() says so), or alone.
      onApps: ({ apps, error }) => {
        if (!error) return mix.set({ apps })
        if (again) return note('The app list stopped. Your stream keeps the sound it has.')
        again = true
        void start()
      },
      onLevels: values => mix.levels(values), onState: value => mix.state(value) })
    if (result.error) return note('Stream sound can’t be changed right now. Your stream keeps the sound it has.')
    mix.adopt(plan)
    mix.set({ ...result, volume: plan.volume })
    body.replaceChildren(mix.node)
  }
  node.addEventListener('toggle', event => {
    if (event.newState !== 'closed') return
    if (id) streamAudio.unwatch(id)
    removeEventListener('resize', place)
    sized.disconnect()
    node.remove()
    if (current === self) current = undefined
    anchor.setAttribute('aria-expanded', 'false')
  })
  const sized = new ResizeObserver(place)
  self.update(watching)
  document.body.append(node)
  current = self
  anchor.setAttribute('aria-expanded', 'true')
  node.showPopover()
  addEventListener('resize', place)
  sized.observe(node)
  place()
  void start().then(() => { if (node.isConnected) node.querySelector('input:enabled')?.focus() })
  return self
}
