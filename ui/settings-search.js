// Settings search (design-settings-search-027, Direction B: results, then
// land). A field at the top of the Settings nav; typing replaces the page
// with grouped results; Enter (or a click) opens the real setting on its own
// page with a landing ring and focus on its control.
//   Searched text: ui/settings-index.js only (ranking: settings-search-core.js).
//   Shown text: that file, plus values from the `v` allowlist read from our
//   own controls (On/Off, our option labels, our <output> text, key names).
//   Never: device, server, sound, agent or folder names, notes, passwords.
//   No storage, no IPC, no network, no query history. Search never changes a
//   setting: it switches tabs and may open a UI-only sub-view, nothing else.
// Anchors: each index entry names the real element id of its control (`at`)
// and, when needed, of its row (`row`); scripts/test-settings-search.cjs
// checks every one against the shipped markup and builders, and audit()
// (window.soundstageSettingsSearch, for scripts/smoke.cjs) against the live DOM.
// Built with createElement/textContent only.
import {search, ranges, TABS, ENTRIES} from './settings-search-core.js'
import {icon} from './icons.js'

const $ = id => document.getElementById(id)
const WINDOWS = /Windows/.test(navigator.userAgent)
const byId = new Map(ENTRIES.map(e => [e.id, e]))
const tabOf = new Map(TABS.map(t => [t.key, t]))
// Lucide `search` and `arrow-left`, one path each (ui/icons.js has neither).
const PATHS = {search: 'M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0M21 21l-4.34 -4.34', back: 'M12 19l-7 -7 7 -7M19 12H5'}
function svg(name) {
  const s = icon(PATHS[name] ? 'info' : name)
  if (PATHS[name]) s.firstElementChild.setAttribute('d', PATHS[name])
  s.setAttribute('class', 'icon ic')
  return s
}
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') n.className = v
    else if (k === 'text') n.textContent = v
    else n.setAttribute(k, v === true ? '' : String(v))
  }
  n.append(...kids.filter(k => k !== null && k !== undefined && k !== false))
  return n
}
// Rows that take the landing ring, nearest first (contract §4 anchors).
const ROW = ['.bh-row', '.bh-ans', '.hk-row', '.hk-master', '.hk-toggle', '.hk-section', '.sbSetRow', '.ct-banner', '.ct-cliprow', '.ct-opts',
  '.ct-party', '.ct-share', '.oa-field', '.vt-ctl', '.vt-row', '.cm', '.smHead', '.smRow', '.apSection', '.spThemeRow', '.profileField',
  '.linkRow', '.settingsCard', '.ovRow', '#pttRow', '#micClickRow', 'label', 'fieldset', '.settingsGroup'].join(',')
const FOCUSABLE = '[role=switch],[role=checkbox],input:not([type=hidden]),select,textarea,button,[role=radio][tabindex="0"],[tabindex="0"]'
const COMPACT = matchMedia('(max-width:1000px),(max-height:640px)')
const shown = n => !!n && n.isConnected && !n.closest('[hidden]') && n.getClientRects().length > 0
const switchOn = id => $(id)?.getAttribute('aria-checked') === 'true'

// Live state of a parent setting (`req`): read from our own controls.
const REQ = {
  hkGlobal: () => switchOn('hkGlobal'),
  clipKeep: () => $('clipKeepMode')?.querySelector('[data-mode=video]')?.getAttribute('aria-checked') === 'true',
  clipVoice: () => switchOn('clipVoice'),
  awayAny: () => ($('awayAfter')?.querySelector('[role=radio][aria-checked=true]')?.dataset.value ?? '0') !== '0' || switchOn('awayOnLock'),
}
// Behavior writes exactly these leads when startup can't work in this copy.
const INSTALL = {'Not available in the portable app.': 'portable', 'Not available when running from source.': 'source'}
function installMode() {
  if ($('bhStartup')?.getAttribute('aria-disabled') !== 'true') return 'nsis'
  return INSTALL[$('bhStartupNoteText')?.querySelector('b')?.textContent ?? ''] || 'unsupported'
}

export function mountSettingsSearch({settingsTab, connected = () => false} = {}) {
  const dialog = $('settings'), input = $('ssInput'), nav = dialog?.querySelector('.settingsNav')
  const section = $('settingsSearch'), list = $('ssList'), lead = $('ssLead'), partial = $('ssPartial'), empty = $('ssEmpty')
  const status = $('ssStatus'), back = $('ssBack'), field = input?.closest('.ss-field'), clearBtn = field?.querySelector('.ss-clear')
  if (!dialog || !input || !section || !list || typeof settingsTab !== 'function' || input.dataset.mounted) return null
  input.dataset.mounted = '1'
  const tabs = [...dialog.querySelectorAll('#settingsTabs [role=tab]')]
  field.prepend(svg('search'))
  clearBtn.append(svg('close'))
  back.replaceChildren(svg('back'), el('span'))
  list.tabIndex = -1

  let mode = 'idle'            // idle | results | landed
  let prevTab = null, result = null, flat = [], active = 0, frame = 0, sayTimer = 0
  let landed = null            // {row, note, added:{tabIndex, describedby}}

  const env = () => ({
    os: WINDOWS ? 'windows' : 'linux', wayland: shown($('hkWayland')), install: installMode(), connected: !!connected(),
    on: id => (REQ[id] ? REQ[id]() : true), agentOpen: !!$('aiEditor'),
    tabOff: key => { const t = tabOf.get(key); return !!t?.tab && (!$(t.tab) || $(t.tab).hidden) },
  })
  const say = (text, delay = 0) => {
    clearTimeout(sayTimer)
    sayTimer = setTimeout(() => { status.textContent = ''; requestAnimationFrame(() => { status.textContent = text }) }, delay)
  }
  const selectedTab = () => tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0]
  const panes = () => tabs.map(t => $(t.getAttribute('aria-controls'))).filter(Boolean)

  // ---------- results pane ----------
  function showResults() {
    unland()
    if (mode === 'idle') prevTab = selectedTab()
    mode = 'results'
    for (const p of panes()) p.hidden = true
    section.hidden = false
    nav.classList.add('ss-on')
    back.hidden = true
    input.setAttribute('aria-expanded', 'true')
    section.closest('.settingsPanes')?.scrollTo?.(0, 0)
  }
  function hideResults() {
    section.hidden = true
    nav.classList.remove('ss-on')
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant'); list.removeAttribute('aria-activedescendant')
    for (const t of tabs) { t.classList.remove('ss-has'); t.querySelector('.ss-n')?.remove() }
  }
  function clear({restore = false, quiet = true} = {}) {
    const was = mode
    input.value = ''
    field.classList.remove('has-q')
    back.hidden = true
    unland()
    if (was === 'results') { hideResults(); if (restore && prevTab) settingsTab(prevTab) }
    mode = 'idle'; result = null; flat = []; active = 0; prevTab = null
    if (!quiet) say('Search cleared.')
  }

  function run() {
    const q = input.value
    field.classList.toggle('has-q', !!q)
    if (!q.trim()) {
      if (mode !== 'idle') clear({restore: mode === 'results'})
      return
    }
    if (mode !== 'results') showResults()
    result = search(q, env())
    flat = result.groups.flatMap(g => g.items)
    active = 0
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(render)
    const tabsN = result.groups.filter(g => g.tab !== 'elsewhere').length
    say(result.count ? `${plural(result.count, 'result')}${tabsN ? ` in ${plural(tabsN, 'tab')}` : ''}.` : `No settings match ${q.trim()}.`, 500)
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
  function marked(text, idx) {
    const out = []; let at = 0
    for (const [a, b] of ranges(text, idx)) { out.push(text.slice(at, a), el('mark', {class: 'ss-hit', text: text.slice(a, b)})); at = b }
    out.push(text.slice(at))
    return out.filter(x => x !== '')
  }
  function render() {
    if (mode !== 'results' || !result) return
    const q = result.query.trim(), tabsN = result.groups.filter(g => g.tab !== 'elsewhere').length
    if (result.count) {
      lead.replaceChildren(`${plural(result.count, 'result')} for `, el('span', {class: 'ss-q', text: `“${q}”`}),
        tabsN ? ` in ${plural(tabsN, 'tab')}.` : '.', ' Arrow keys choose, Enter goes there.')
    } else lead.replaceChildren('No settings match ', el('span', {class: 'ss-q', text: `“${q}”`}), '.')
    partial.hidden = !(result.partial || result.corrected)
    partial.replaceChildren(svg('info'), el('span', {text: result.corrected
      ? `Nothing matches “${q}”, so these are for “${result.corrected}”.`
      : 'No setting matches every word. These match some of them.'}))
    empty.hidden = !!result.count
    empty.replaceChildren(...(result.count ? [] : [
      el('p', {text: 'Check the spelling, or try a word for what it does, like “keys”, “mic” or “startup”. Some things live outside Settings, like stream quality (in the Share dialog) and a friend’s volume (right-click them).'}),
      Object.assign(el('button', {type: 'button', class: 'oa-btn oa-btn--sm', text: 'Clear search'}), {onclick: () => { clear({restore: true, quiet: false}); input.focus() }})]))
    list.hidden = !result.count
    list.replaceChildren(...result.groups.map(g => {
      const hid = 'ssG-' + g.tab
      return el('div', {class: 'ss-grp', role: 'group', 'aria-labelledby': hid},
        el('h4', {class: 'ss-gh', id: hid}, svg(g.icon), el('span', {text: g.name}), el('small', {text: String(g.items.length)})),
        ...g.items.map(option))
    }))
    // Nav: tabs with matches read in ink with a count.
    const count = new Map(result.groups.map(g => [g.tab, g.items.length]))
    for (const t of TABS) {
      const b = t.tab && $(t.tab)
      if (!b) continue
      b.querySelector('.ss-n')?.remove()
      const n = count.get(t.key) || 0
      b.classList.toggle('ss-has', n > 0)
      if (n) b.querySelector('.lbl')?.after(el('span', {class: 'ss-n', 'aria-hidden': 'true', text: String(n)}))
    }
    paintActive(false)
  }
  function option(h) {
    const e = h.e, id = 'ssO-' + e.id, off = e.k === 'info' || !!h.gate?.off
    const desc = [], kids = []
    kids.push(el('span', {class: 'ss-t', id: id + '-t'}, ...marked(h.title, h.titleHits)))
    if (h.sec && h.sec !== h.title) { kids.push(el('span', {class: 'ss-path', id: id + '-p', text: h.sec})); desc.push(id + '-p') }
    if (e.d) { kids.push(el('span', {class: 'ss-d', id: id + '-d'}, ...marked(e.d, h.descHits))); desc.push(id + '-d') }
    if (h.gate) { kids.push(el('span', {class: 'ss-gate', id: id + '-g'}, svg('info'), el('span', {text: h.gate.text}))); desc.push(id + '-g') }
    const v = valueOf(e)
    const right = el('span', {class: 'ss-v' + (v?.off ? ' is-off' : ''), id: id + '-v'})
    if (v?.keys) right.append(...v.keys.map(k => el('kbd', {class: 'oa-kbd', text: k})))
    else if (v) right.append(v.text)
    if (v) desc.push(id + '-v')
    right.append(el('kbd', {class: 'oa-kbd ss-enter', 'aria-hidden': 'true', text: 'Enter'}))
    const row = el('div', {class: 'ss-opt', role: 'option', id, 'aria-selected': 'false', 'aria-disabled': off ? 'true' : null, 'aria-labelledby': id + '-t', 'aria-describedby': desc.join(' ') || null},
      el('div', {}, ...kids), right)
    row.addEventListener('mousedown', ev => ev.preventDefault())     // keep focus in the field
    row.addEventListener('click', () => { active = flat.indexOf(h); paintActive(true); jump(h) })
    return row
  }
  function paintActive(scroll = true) {
    const h = flat[active]
    for (const n of list.querySelectorAll('.ss-opt[aria-selected=true]')) n.setAttribute('aria-selected', 'false')
    if (!h) { input.removeAttribute('aria-activedescendant'); list.removeAttribute('aria-activedescendant'); return }
    const n = $('ssO-' + h.e.id)
    n?.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', 'ssO-' + h.e.id); list.setAttribute('aria-activedescendant', 'ssO-' + h.e.id)
    if (scroll) n?.scrollIntoView({block: 'nearest'})
  }
  function move(to) {
    if (!flat.length) return
    active = Math.max(0, Math.min(flat.length - 1, to))
    paintActive()
  }
  function moveGroup(dir) {
    if (!flat.length) return
    const tab = flat[active].tab, gi = result.groups.findIndex(g => g.tab === tab)
    const g = result.groups[Math.max(0, Math.min(result.groups.length - 1, gi + dir))]
    move(flat.indexOf(g.items[0]))
  }

  // ---------- values: our own controls only (contract §6, S8) ----------
  function shortLabel(e, text) {
    const t = text.replace(/\s+/g, ' ').trim()
    const o = (e.o || []).find(x => t.toLowerCase().startsWith(x.toLowerCase()))
    return o || t.split(/ · | \(/)[0].slice(0, 32)
  }
  function valueOf(e) {
    if (!e.at) return null
    const n = $(e.at)
    if (e.k === 'opt') return optionChosen(e, n) ? {text: 'Current'} : null
    if (!n || !e.v) return null
    const onOff = on => ({text: on ? 'On' : 'Off', off: !on})
    if (e.v === 'switch' || (e.v === 'check' && n.getAttribute('role'))) {
      const s = n.matches('[role=switch],[role=checkbox]') ? n : n.querySelector('[role=switch],[role=checkbox]')
      return s ? onOff(s.getAttribute('aria-checked') === 'true') : null
    }
    if (e.v === 'check') return n.type === 'checkbox' ? onOff(n.checked) : null
    if (e.v === 'range') {
      const out = n.id && dialog.querySelector(`output[for="${CSS.escape(n.id)}"]`)
      return out?.textContent.trim() ? {text: out.textContent.trim()} : null
    }
    if (e.v === 'choice') {
      if (n.tagName === 'SELECT') return n.selectedOptions[0] ? {text: shortLabel(e, n.selectedOptions[0].textContent)} : null
      const scope = n.querySelector('[role=radio],input[type=radio]') ? n : n.closest(ROW) || n
      const r = scope.querySelector('[role=radio][aria-checked=true]')
      if (r) return {text: shortLabel(e, (r.querySelector('b') || r).textContent)}
      const i = scope.querySelector('input[type=radio]:checked'), label = i?.closest('label') || i?.labels?.[0]
      const l = label && (label.querySelector('b,span') || label)
      return l ? {text: shortLabel(e, l.textContent)} : null
    }
    if (e.v === 'keys') {
      const kbd = [...n.querySelectorAll('kbd,.oa-kbd')].map(k => k.textContent.trim()).filter(Boolean)
      if (kbd.length) return {keys: kbd}
      if (n.tagName === 'BUTTON' && n.getAttribute('aria-pressed') !== 'true' && n.textContent.trim()) return {keys: n.textContent.trim().split('+')}
      return {text: 'Not set', off: true}
    }
    return null
  }
  function optionChosen(e, n) {
    if (!n) return false
    if (n.tagName === 'SELECT') return n.value === e.id.slice(e.id.lastIndexOf('-') + 1)
    if (n.matches('input')) return n.checked
    return n.getAttribute('aria-checked') === 'true'
  }

  // ---------- jump and land (contract §6) ----------
  function jump(h) {
    const e = h.e
    if (e.k === 'info') return say(`Not in Settings. ${e.d}`)
    if (h.gate?.off) return say(`${h.title}. ${h.gate.text}`)
    const tab = $(tabOf.get(e.tab).tab)
    hideResults()
    // Settings may ask first (an edited AI agent: Save / Discard / Keep
    // editing); landing waits for the tab change, once.
    let done = false
    const landed = () => {
      if (done) return
      done = true
      mode = 'landed'
      back.hidden = false
      back.lastChild.textContent = `Back to ${plural(flat.length, 'result')}`
      land(e, h)
    }
    if (settingsTab(tab, false, landed) !== false) landed()
  }
  function land(e, h) {
    unland()
    const pane = $($(tabOf.get(e.tab).tab)?.getAttribute('aria-controls') ?? '')
    if (!pane) return
    const where = `${tabOf.get(e.tab).name}, ${h?.sec || h?.title || e.t}.`
    const title = h?.title || e.t
    if (e.k === 'page') return page(pane, null, `${tabOf.get(e.tab).name}.`)
    if (e.open && !shown($(e.at))) $(e.open)?.click()           // UI-only sub-view (AI agents › API keys)
    let target = e, why = null
    const ctl = $(e.at)
    const ev = env()
    if (e.k === 'agent' && !ev.agentOpen) return page(pane, [el('b', {text: title}), ' is set for each agent. Pick an agent to change it.'], where)
    if (!shown(ctl) || !pane.contains(ctl)) {
      const parent = e.req && byId.get(e.req)
      if (parent && shown($(parent.at)) && !ev.on(e.req)) {
        target = parent
        why = parent.v === 'switch' ? [el('b', {text: title}), ' shows when this is on. Search never turns anything on for you.']
          : [el('b', {text: title}), `: ${e.reqt} Search never turns anything on for you.`]
      } else if (e.land && byId.get(e.land)) {
        target = byId.get(e.land)
        why = h?.gate?.text ? [el('b', {text: title}), `: ${h.gate.text}`] : [el('b', {text: title}), ' isn’t shown here right now.']
        if (e.id === 'ag-monthly') why = [el('b', {text: title}), ' is in each agent’s Limits. Pick or add an agent to change it.']
        if (target.k === 'page') return page(pane, why, where)
      } else return page(pane, h?.gate?.text ? [el('b', {text: title}), `: ${h.gate.text}`] : [el('b', {text: title}), ' isn’t shown here right now.'], where)
    } else if (e.note) why = [el('b', {text: title}), e.note]
    const tctl = $(target.at)
    const ringOn = target.k === 'opt' ? rowOf(byId.get(target.id.slice(0, target.id.lastIndexOf('-'))) || target) : rowOf(target)
    const row = ringOn || tctl
    if (!row) return page(pane, why, where)
    // Open a UI-only disclosure around it (never a setting).
    for (let d = row.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) d.open = true
    scrollTo(row)
    const added = {}
    let note = null
    const focus = focusTarget(target, row, tctl)
    // A disabled control (or none): the row takes focus and names the reason.
    if (!why && !focus && h?.gate?.text) why = [el('b', {text: title}), `: ${h.gate.text}`]
    if (why) {
      note = el('div', {class: 'ss-why', id: 'ssWhy', role: 'note'}, svg('info'), el('span', {}, ...why))
      row.after(note)
    }
    row.classList.add('ss-land')
    if (focus) focus.focus({preventScroll: true})
    else {
      added.tabIndex = row.getAttribute('tabindex'); added.describedby = row.getAttribute('aria-describedby')
      row.tabIndex = -1
      if (note) row.setAttribute('aria-describedby', 'ssWhy')
      row.focus({preventScroll: true})
    }
    const leave = ev2 => { if (!row.contains(ev2.relatedTarget)) row.classList.add('is-out') }
    row.addEventListener('focusout', leave)
    landed = {row, note, added, leave}
    say(where)
  }
  function page(pane, why, where) {
    const head = pane.querySelector('.settingsPageHead')
    let note = null
    if (why) { note = el('div', {class: 'ss-why', id: 'ssWhy', role: 'note'}, svg('info'), el('span', {}, ...why)); (head || pane.firstElementChild)?.after(note) }
    const sc = scroller(pane); if (sc) sc.scrollTop = 0
    const first = [...pane.querySelectorAll(FOCUSABLE)].find(n => !n.disabled && shown(n))
    first?.focus({preventScroll: true})
    landed = {row: null, note, added: {}}
    say(where)
  }
  function rowOf(e) {
    const ctl = e?.at && $(e.at)
    if (!ctl) return null
    if (e.row === '=') return ctl
    if (e.row) return $(e.row) || ctl.closest(ROW) || ctl
    return ctl.closest(ROW) || ctl
  }
  function focusTarget(e, row, ctl) {
    const ok = n => !!n && !n.disabled && shown(n)
    if (e.k === 'opt' && ok(ctl)) return ctl
    const marked = row.querySelector('[data-ss-focus]'); if (ok(marked)) return marked
    if (ok(ctl) && ctl.matches(FOCUSABLE)) return ctl
    for (const scope of [ctl, row].filter(Boolean)) {
      const r = scope.querySelector('[role=radio][aria-checked=true],input[type=radio]:checked')
      if (ok(r)) return r
    }
    for (const scope of [ctl, row].filter(Boolean)) {
      const n = [...scope.querySelectorAll(FOCUSABLE)].find(ok)
      if (n) return n
    }
    return null
  }
  function scroller(n) {
    for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p).overflowY
      if ((s === 'auto' || s === 'scroll') && p.scrollHeight > p.clientHeight) return p
    }
    return null
  }
  function scrollTo(row) {
    const sc = scroller(row)
    if (!sc) return
    const r = row.getBoundingClientRect(), s = sc.getBoundingClientRect()
    let offset = COMPACT.matches ? 48 : 64
    if (r.height > sc.clientHeight - offset) offset = 12          // taller than the pane: its top
    sc.scrollTop += r.top - s.top - offset
  }
  function unland() {
    if (!landed) return
    const {row, note, added, leave} = landed
    landed = null
    note?.remove()
    if (row) {
      row.classList.remove('ss-land', 'is-out')
      if (leave) row.removeEventListener('focusout', leave)
      if ('tabIndex' in added) { if (added.tabIndex === null) row.removeAttribute('tabindex'); else row.setAttribute('tabindex', added.tabIndex) }
      if ('describedby' in added) { if (added.describedby === null) row.removeAttribute('aria-describedby'); else row.setAttribute('aria-describedby', added.describedby) }
    }
  }
  function backToResults() {
    if (mode !== 'landed' || !result) return
    showResults()
    render()
    input.focus()
  }

  // ---------- keys ----------
  input.addEventListener('input', run)
  function listKeys(e, fromList) {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); if (mode === 'landed') backToResults(); else move(active + 1) }
    else if (e.key === 'ArrowUp' && mode === 'results') { e.preventDefault(); move(active - 1) }
    else if (e.key === 'PageDown' && mode === 'results') { e.preventDefault(); moveGroup(1) }
    else if (e.key === 'PageUp' && mode === 'results') { e.preventDefault(); moveGroup(-1) }
    else if (e.key === 'Enter') { e.preventDefault(); if (mode === 'results' && flat[active]) jump(flat[active]) }
    else if (e.key === 'Tab' && !e.shiftKey && !fromList && mode === 'results' && flat.length) { e.preventDefault(); list.focus() }
    else if (e.key === 'Tab' && e.shiftKey && fromList) { e.preventDefault(); input.focus() }
    else if (fromList && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); input.focus(); input.value += e.key; run()
    }
  }
  input.addEventListener('keydown', e => listKeys(e, false))
  list.addEventListener('keydown', e => listKeys(e, true))
  clearBtn.addEventListener('click', () => { clear({restore: true, quiet: false}); input.focus() })
  back.addEventListener('click', backToResults)
  // A tab the user picks (click or arrows) clears the search and shows that tab.
  for (const t of tabs) t.addEventListener('click', () => { if (mode !== 'idle') clear() })
  dialog.querySelector('#settingsTabs')?.addEventListener('keydown', e => {
    if (mode !== 'idle' && e.defaultPrevented && ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(e.key)) clear()
  })
  // Esc ladder (§7): recorders, popovers, inner confirms and fields that own
  // Esc handle it first (they preventDefault); then a query is cleared; only
  // then does the dialog close. Bubble phase, never capture.
  let swallowCancel = false
  dialog.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return
    if (e.key === 'Escape') {
      if (!input.value || dialog.querySelector(':popover-open')) return
      e.preventDefault()
      swallowCancel = true; setTimeout(() => { swallowCancel = false })
      const wasResults = mode === 'results'
      clear({restore: wasResults, quiet: false})
      if (wasResults) input.focus()
      return
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyF') { e.preventDefault(); input.focus(); input.select(); return }
    if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !typing(e.target)) { e.preventDefault(); input.focus(); input.select() }
  })
  dialog.addEventListener('cancel', e => { if (swallowCancel) e.preventDefault() })
  dialog.addEventListener('close', () => clear())
  // Ctrl+, anywhere in the main window: open Settings with the field focused.
  addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'Comma' || e.defaultPrevented) return
    if (document.querySelector('dialog[open]:not(#settings)')) return
    e.preventDefault()
    if (!dialog.open) $('prefs')?.click()
    if (dialog.open) { input.focus(); input.select() }
  })
  // Every opener goes through #prefs (gear, rail logo, profile card, start
  // screen): land in the field. Deep links that pick a tab or a control
  // afterwards keep their own focus.
  $('prefs')?.addEventListener('click', () => { if (dialog.open) input.focus() })
  window.soundstageSettingsSearch = Object.freeze({audit})
  return {clear, get mode() { return mode }}
}
const typing = t => !!t?.closest?.('input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit]),textarea,select,[contenteditable=""],[contenteditable=true]')

// Drift guard for scripts/smoke.cjs (contract §4): ids only, never text.
export function audit() {
  const missing = [], rows = []
  for (const e of ENTRIES) {
    if (!e.at || e.k === 'info' || e.k === 'agent' || e.open) continue
    const n = $(e.at)
    if (!n) { if (!e.land) missing.push(e.id); continue }
    if (e.row && e.row !== '=' && !$(e.row)) missing.push(e.id + ':row')
    rows.push(e.row === '=' ? n : (e.row && $(e.row)) || n.closest(ROW) || n)
  }
  const uncovered = []
  for (const c of document.querySelectorAll('#settings .settingsPanes :is(input,select,textarea,button,[role=switch],[role=radio],[role=slider])')) {
    if (c.closest('#settingsSearch,.settingsClose,[data-ss-skip]') || rows.some(r => r.contains(c))) continue
    uncovered.push(c.id || `${c.tagName.toLowerCase()}${c.className ? '.' + String(c.className).trim().split(/\s+/).join('.') : ''} in #${c.closest('[id]')?.id || '?'}`)
  }
  return {entries: ENTRIES.length, missing, uncovered}
}
