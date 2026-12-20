// Settings search fast checks (design-settings-search-027). Pure Node, no
// Electron, no DOM: node scripts/test-settings-search.cjs [--verbose]
//  1. Acceptance: the contract's 76 queries plus the Wave 027 additions keep
//     their top result; gated, partial, spelling and empty cases behave.
//  2. Index: ids unique, tabs/req/land/opt parents exist, every setting has
//     an anchor.
//  3. Sync: every anchor id (`at`, `row`, `open`) exists in the shipped
//     Settings markup (ui/index.html #settings) or in a Settings builder.
//  4. Hygiene: no innerHTML, no storage/IPC/network in the search files, no
//     colour literals in its CSS, nothing private in the index.
// The live-DOM version of check 3 runs in scripts/smoke.cjs (audit()).
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {pathToFileURL} = require('node:url')

const ROOT = path.resolve(__dirname, '..'), UI = path.join(ROOT, 'ui')
const verbose = process.argv.includes('--verbose')
const read = f => fs.readFileSync(path.join(UI, f), 'utf8')
const failures = []
const fail = msg => failures.push(msg)
const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n)

const ACCEPT = [
  // design-settings-search-027 §10 (76)
  ['autostart', 'bhStartup'], ['boot', 'bhStartup'], ['startup', 'bhStartup'], ['start with windows', 'bhStartup'],
  ['minimize to tray', 'bhClose-tray'], ['minimise to tray', 'bhClose-tray'], ['close to tray', 'bhClose-tray'],
  ['ptt', 'mode-ptt'], ['push to talk', 'mode-ptt'], ['push-to-talk', 'mode-ptt'], ['pushtotalk', 'mode-ptt'], ['ptt key', 'pttKey'],
  ['noise cancellation', 'noiseSuppression'], ['noise cancelation', 'noiseSuppression'], ['krisp', 'noiseSuppression'],
  ['gpu', 'clipQuality'], ['hevc', 'clipQuality'], ['h.265', 'clipQuality'],
  ['dark mode', 'apTheme-dark'], ['light theme', 'apTheme-ash'], ['light mode', 'apTheme-ash'], ['oled', 'apTheme-onyx'],
  ['api key', 'aiKeys'], ['openai key', 'aiKeys'], ['party chat', 'clipParty'],
  ['hotkey', 'p-keybinds'], ['hotkeys', 'p-keybinds'], ['shortcuts', 'p-keybinds'],
  ['mic test', 'micTest'], ['test mic', 'micTest'], ['test my microphone', 'micTest'],
  ['streamer', 'p-streamer'], ['obs', 'p-streamer'], ['soundboard', 'p-soundboard'], ['sfx', 'p-soundboard'],
  ['update', 'updateAuto'], ['updates', 'updateAuto'], ['version', 'bhCheckNow'],
  ['away', 'awayAfter'], ['afk', 'awayAfter'], ['idle', 'awayAfter'],
  ['tray', 'bhClose-tray'], ['echo', 'echoCancellation'], ['dnd', 'quietMode'], ['do not disturb', 'quietMode'],
  ['microphone', 'input'], ['headset', 'headsetRoute'], ['instant replay', 'p-clip'], ['clip length', 'clipLen'],
  ['8 minutes', 'clipLen'], ['say clip that', 'clipVoice'], ['overlay', 'p-overlay'], ['opacity', 'ovOpacity'],
  ['font size', 'apFont'], ['24 hour', 'apTime'], ['stream quality', 'x-share'], ['user volume', 'x-uservol'],
  ['ban', 'x-server'], ['nickname', 'x-nick'], ['identity', 'identity'], ['avatar', 'avatar'], ['pfp', 'avatar'],
  ['wayland', 'kb-wayland'], ['noise supression', 'noiseSuppression'], ['streamr mode', 'p-streamer'], ['keybnds', 'p-keybinds'],
  ['ducking', 'streamDucking'], ['agc', 'autoGainControl'], ['vad', 'mode-vad'], ['threshold', 'threshold'],
  ['ts3server', 'bhProtocol'], ['budget', 'ag-budget'], ['prompt', 'ag-instructions'], ['hide ip', 'sm-addr'],
  ['quit', 'bhClose-quit'], ['exit', 'bhClose'],
]
const WAVE027 = [
  // admin-auth-build-027: Browse / Join voice, saved passwords, TS identity import/export
  ['browse', 'connectMode'], ['browse with voice off', 'connectMode'], ['join voice right away', 'connectMode'], ['when i connect', 'connectMode'],
  ['auto join voice', 'connectMode'], ['clicking a channel joins voice', 'clickJoins'], ['click channel', 'clickJoins'],
  ['join voice muted', 'joinMuted'], ['join muted', 'joinMuted'], ['start muted', 'joinMuted'],
  ['saved password', 'x-passwords'], ['saved passwords', 'x-passwords'], ['remember password', 'x-passwords'], ['forget password', 'x-passwords'],
  ['import teamspeak', 'idImportTs'], ['import from teamspeak', 'idImportTs'], ['official client', 'idImportTs'], ['teamspeak identity', 'identity'],
  ['export ini', 'idExportIni'], ['export for teamspeak', 'idExportIni'],
  // voice-clip-trigger-027: Hands-free, Mark big moments, Test it, keep-off key
  ['clip that', 'p-clip'], ['hands free', 'clipVoice'], ['voice command', 'clipVoice'], ['whose voice', 'clipWhose'],
  ['test it', 'clipVoiceTest'], ['test clip that', 'clipVoiceTest'], ['mark moments', 'clipMoments'], ['mark big moments', 'clipMoments'],
  ['keep the last clip off chat', 'kb-keepoff'], ['undo clip', 'kb-keepoff'],
  // wave030 updates: three modes and What's New
  ['auto update', 'updateAuto'], ['turn off updates', 'updateAuto-manual'], ['download and ask', 'updateAuto-ask'], ['download, then ask', 'updateAuto-ask'], ['check for updates', 'bhCheckNow'], ['changelog', 'bhWhatsNew'], ["what's new", 'bhWhatsNew'],
  // behavior-tab-027 and the rest of Settings
  ['ask before quitting', 'bhAskQuit'], ['system tray', 'dkTray'], ['screen lock', 'awayOnLock'], ['check now', 'bhCheckNow'],
  ['global keys', 'hkGlobal'], ['toggle mute', 'kb-mute'], ['xwayland', 'kb-xwayland'], ['stop all sounds', 'kb-sbstop'],
  ['spam cooldown', 'sb-cooldown'], ['even out loudness', 'sbSetAuto'], ['memory limit', 'clipMem'], ['save clips to', 'clipFolder'],
  ['post clips', 'clipPost'], ['reply length', 'ag-reply'], ['monthly cap', 'ag-monthly'], ['upgrade to level', 'ag-level'],
  ['density', 'apDensity'], ['timestamps', 'apTime'], ['sidebar width', 'apWidth'], ['sound theme', 'soundTheme'],
  ['custom sounds', 'customSounds'], ['notification volume', 'notifyVolume'], ['compact', 'ovCompact'], ['description', 'profileDesc'],
  ['icon cache', 'iconCache'], ['server banners', 'banners'], ['friend volume', 'x-uservol'], ['bans', 'x-server'],
  ['keyboard shortcuts', 'p-keybinds'], ['record a call', 'x-record'], ['utostart', 'bhStartup'],
  // spicy-alpha8: SpicyAPI provider
  ['spicyapi', 'p-agents'], ['spicyapi key', 'aiKeys'], ['spicy live', 'ag-preset'], ['bella bright', 'ag-voice'],
]

const ID_RE = /^[A-Za-z][\w-]*$/
const PRIVATE = [/\b\d{1,3}(?:\.\d{1,3}){3}\b/, /bkvsync/i, /\b[\w.+-]+@[\w-]+\.[\w.]+\b/, /sk-[A-Za-z0-9]{8,}/, /\/home\/|C:\\\\Users/i, /\.server-password/]

;(async () => {
  const core = await import(pathToFileURL(path.join(UI, 'settings-search-core.js')).href)
  const {TABS, ENTRIES, CONCEPTS} = await import(pathToFileURL(path.join(UI, 'settings-index.js')).href)
  const {search} = core
  const win = {os: 'windows', install: 'nsis', connected: true, on: () => false}
  const top = (q, env = {}) => search(q, {...win, ...env}).groups.flatMap(g => g.items)

  // ---------- 1. acceptance ----------
  let pass = 0
  const lines = []
  for (const [label, cases] of [['contract', ACCEPT], ['wave027', WAVE027]]) {
    for (const [q, want] of cases) {
      for (const os of ['windows', 'linux']) {
        const flat = top(q, {os})
        const ok = flat[0]?.id === want
        if (ok) pass++
        else fail(`${label} query ${JSON.stringify(q)} (${os}): top ${flat[0]?.id ?? '(none)'}, want ${want}`)
        if (os === 'windows') lines.push(`${ok ? 'PASS' : 'FAIL'}  ${pad(label, 8)} ${pad(JSON.stringify(q), 34)} -> ${pad(flat[0]?.id ?? '(none)', 18)} next: ${flat.slice(1, 4).map(h => h.id).join(', ')}`)
      }
    }
  }
  const total = (ACCEPT.length + WAVE027.length) * 2
  if (ACCEPT.length !== 76) fail(`contract list has ${ACCEPT.length} queries, not 76`)
  // Gated, partial, spelling, empty, one letter (contract §5, §10).
  const gateText = (q, env, id) => search(q, {...win, ...env}).groups.flatMap(g => g.items).find(h => h.id === id)?.gate?.text
  const expectEq = (got, want, what) => { if (got !== want) fail(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
  expectEq(gateText('startup', {install: 'portable'}, 'bhStartup'), 'Not available in the portable app.', 'portable startup gate')
  expectEq(gateText('wayland', {}, 'kb-wayland'), 'Linux with Wayland only. On Windows, Global keys need no desktop setup.', 'Windows wayland gate')
  expectEq(gateText('wayland', {os: 'linux', wayland: true}, 'kb-wayland'), undefined, 'Wayland gate off on Wayland')
  expectEq(gateText('hide windows from capture', {os: 'linux'}, 'sm-capture'), 'Windows only. Linux can’t hide windows from screen capture.', 'Linux capture gate')
  expectEq(gateText('sensitivity', {}, 'clipSens'), 'Shows when Say “clip that” to save is on.', 'conditional gate')
  expectEq(gateText('sensitivity', {on: () => true}, 'clipSens'), undefined, 'conditional gate lifts')
  expectEq(gateText('avatar', {connected: false}, 'avatar'), 'Connect to a server to change this.', 'connected gate')
  expectEq(gateText('prompt', {agentOpen: false}, 'ag-instructions'), 'Set for each agent. Pick one to change it.', 'agent gate')
  expectEq(gateText('soundboard', {tabOff: k => k === 'soundboard'}, 'p-soundboard'), 'Not available in this copy of Soundstage.', 'unmounted tab gate')
  expectEq(search('controller', win).count, 0, 'no results for controller')
  expectEq(search('utostart', win).corrected, 'autostart', 'spelling fix')
  expectEq(search('tray volume', win).partial, true, 'partial match')
  expectEq(search('boot', win).groups.flatMap(g => g.items).some(h => h.id === 'inputGain'), false, '"boot" never finds mic boost')
  expectEq(search('quit', win).groups.flatMap(g => g.items).some(h => h.id === 'quietMode'), false, '"quit" never finds Quiet mode')
  expectEq(search('away', win).groups.flatMap(g => g.items).some(h => h.tab === 'appearance'), false, '"away" never finds Appearance')
  const linuxStart = search('startup', {...win, os: 'linux'}).groups.flatMap(g => g.items)[0]
  expectEq(linuxStart?.title, 'Start Soundstage when you log in', 'Linux copy')
  const p = search('p', win).groups.flatMap(g => g.items)
  if (!p.length || p.some(h => !/^p/i.test(h.title) && !/(^| )p/i.test(h.title))) fail('one letter matches only title word prefixes')
  // Speed: 830 keystroke prefixes of the acceptance queries.
  const keys = [...ACCEPT, ...WAVE027].flatMap(([q]) => [...q].map((_, i) => q.slice(0, i + 1)))
  const times = keys.map(k => { const t = process.hrtime.bigint(); search(k, win); return Number(process.hrtime.bigint() - t) / 1e6 }).sort((a, b) => a - b)
  const p95 = times[Math.floor(times.length * 0.95)], worst = times[times.length - 1]
  if (p95 > 8) fail(`search p95 ${p95.toFixed(2)} ms over 8 ms`)

  // ---------- 2. index integrity ----------
  const ids = new Set(), byId = new Map(ENTRIES.map(e => [e.id, e])), tabKeys = new Set(TABS.map(t => t.key))
  const html = read('index.html')
  const start = html.indexOf('<dialog id="settings"'), end = html.indexOf('</dialog>', start)
  const settingsHtml = html.slice(start, end)
  if (start < 0 || end < 0) fail('index.html has no <dialog id="settings">')
  const staticIds = new Set([...settingsHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]))
  const searchSrc = read('settings-search.js')
  for (const t of TABS) if (t.tab && !staticIds.has(t.tab)) fail(`tab ${t.key}: nav tab #${t.tab} missing in #settings`)
  for (const e of ENTRIES) {
    if (ids.has(e.id)) fail(`duplicate id ${e.id}`)
    ids.add(e.id)
    if (!ID_RE.test(e.id)) fail(`bad id ${e.id}`)
    if (!tabKeys.has(e.tab)) fail(`${e.id}: unknown tab ${e.tab}`)
    if (!e.t || !e.d) fail(`${e.id}: needs a title and a description`)
    if (e.req && !byId.has(e.req) && !new RegExp(`\\b${e.req}:`).test(searchSrc)) fail(`${e.id}: req ${e.req} is neither an entry nor a REQ reader`)
    if (e.req && !e.reqt) fail(`${e.id}: req without reqt`)
    if (e.land && !byId.has(e.land)) fail(`${e.id}: land ${e.land} missing`)
    if (e.k === 'opt' && !byId.has(e.id.slice(0, e.id.lastIndexOf('-')))) fail(`${e.id}: option without its parent entry`)
    if (e.k === 'info') { if (e.at || e.tab !== 'elsewhere') fail(`${e.id}: Not in Settings entries never anchor`); continue }
    if (e.k !== 'page' && !e.at) fail(`${e.id}: no anchor (at)`)
    for (const text of [e.t, e.tl, e.d, e.sec, ...(e.a || []), ...(e.o || [])].filter(Boolean)) for (const re of PRIVATE) if (re.test(text)) fail(`${e.id}: private-looking text ${re}`)
  }
  for (const g of CONCEPTS) for (const w of g) for (const re of PRIVATE) if (re.test(w)) fail(`concept ${w}: private-looking text`)
  for (const id of ['connectMode', 'clickJoins', 'joinMuted', 'idImportTs', 'idExportIni', 'x-passwords', 'clipVoice', 'clipWhose', 'clipSens', 'clipVoiceTest', 'clipMoments', 'kb-keepoff', 'bhStartup', 'bhAskQuit', 'dkTray', 'ovHotkey'])
    if (!byId.has(id)) fail(`Wave 027 setting ${id} is not indexed`)

  // ---------- 3. anchors against the shipped DOM sources ----------
  const builders = fs.readdirSync(UI).filter(f => f.endsWith('.js') && !f.startsWith('settings-'))
  const sources = new Map(builders.map(f => [f, read(f)]))
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  function where(id) {
    if (staticIds.has(id)) return 'index.html'
    for (const [f, src] of sources) {
      const lit = new RegExp(`(?:\\bid\\s*[:=]\\s*|['"]id['"]\\s*,\\s*|\\bsw\\(\\s*)['"\`]${esc(id)}['"\`]`)
      if (lit.test(src)) return f
      // Computed ids: 'prefix'+name where the name is a literal in the same builder.
      for (let i = 2; i < id.length; i++) {
        const pre = id.slice(0, i), suf = id.slice(i)
        if (!new RegExp(`['"\`]${esc(pre)}['"\`]\\s*\\+|\`${esc(pre)}\\$\\{`).test(src)) continue
        if (/^\d+$/.test(suf)) {
          const rows = src.match(/const ROWS=\[([\s\S]*?)\n\]/)?.[1]?.match(/label:'/g)?.length ?? 0
          if (+suf < rows) return `${f} (${pre}N, ${rows} rows)`
        } else if (new RegExp(`['"\`]${esc(suf)}['"\`]|\\b${esc(suf)}:\\[`).test(src)) return `${f} (${pre}+'${suf}')`
      }
    }
    // An id passed to a builder helper that sets it from a parameter:
    // seg('sbSetCooldown', …), switchRow('smAutoScreen', …), group(…, 'apTime').
    for (const [f, src] of sources) {
      if (new RegExp(`[(,]\\s*['"\`]${esc(id)}['"\`]\\s*[,)]`).test(src) && /[{,]\s*id\s*[,}]|\(id\?\{id\}/.test(src)) return `${f} (helper argument)`
    }
    return null
  }
  const anchors = []
  for (const e of ENTRIES) {
    for (const k of ['at', 'row', 'open']) {
      const id = e[k]
      if (!id || id === '=') continue
      const f = where(id)
      if (!f) fail(`${e.id}.${k}: #${id} not found in #settings markup or any Settings builder`)
      anchors.push(`${pad(e.id, 18)} ${pad(k, 4)} #${pad(id, 22)} ${f ?? 'MISSING'}`)
    }
  }
  // Rows the landing ring may use must not already draw ::before/::after.
  const css = read('settings-search.css')

  // ---------- 4. hygiene ----------
  for (const f of ['settings-search.js', 'settings-search-core.js', 'settings-index.js']) {
    const src = read(f).replace(/^\s*\/\/.*$/gm, '')
    for (const [re, what] of [[/\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write/, 'HTML injection API'],
      [/localStorage|sessionStorage|indexedDB|document\.cookie/, 'storage'], [/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon/, 'network'],
      [/window\.stage|ipcRenderer|\bapi\./, 'IPC'], [/\.textContent\s*\)\s*;?\s*\/\/\s*index/, 'DOM text crawl']])
      if (re.test(src)) fail(`${f}: uses ${what}`)
  }
  if (!/^import \{search, ranges, TABS, ENTRIES\} from '\.\/settings-search-core\.js'$/m.test(searchSrc)) fail('settings-search.js must take its data only from settings-search-core.js')
  if (/^import /m.test(read('settings-search-core.js').replace(/^import \{TABS, CONCEPTS, ENTRIES\} from '\.\/settings-index\.js'$/m, ''))) fail('settings-search-core.js imports something besides the index')
  if (/^import /m.test(read('settings-index.js'))) fail('settings-index.js imports something')
  for (const [re, what] of [[/#[0-9a-fA-F]{3,8}\b/, 'hex colour'], [/rgba?\(|hsla?\(/, 'rgb/hsl colour'], [/backdrop-filter|blur\(/, 'blur'], [/\binfinite\b/, 'infinite animation'],
    [/Segoe|system-ui/, 'font literal'], [/gradient/, 'gradient'], [/border-(left|inline-start)(-width)?:\s*([2-9]|[1-9]\d)(\.\d+)?px/, 'left bar']])
    if (re.test(css)) fail(`settings-search.css: ${what}`)
  if (!html.includes('<link rel="stylesheet" href="settings-search.css">')) fail('index.html does not link settings-search.css')
  if ((html.match(/settings-search\.css/g) || []).length !== 1) fail('settings-search.css linked more than once')

  // ---------- report ----------
  if (verbose) { console.log(lines.join('\n')); console.log('\nAnchors:\n' + anchors.join('\n')) }
  console.log(`queries: ${pass}/${total} top results (${ACCEPT.length} contract + ${WAVE027.length} Wave 027, Windows and Linux)`)
  console.log(`index: ${ENTRIES.length} entries (${ENTRIES.filter(e => e.k === 'page').length} pages, ${ENTRIES.filter(e => e.k === 'info').length} Not in Settings), ${anchors.length} anchors checked against #settings markup and ${builders.length} builders`)
  console.log(`speed: ${keys.length} keystroke searches, median ${times[times.length >> 1].toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, worst ${worst.toFixed(2)} ms`)
  if (failures.length) { console.log(`FAIL: ${failures.length}\n  ` + failures.join('\n  ')); process.exit(1) }
  console.log('PASS: settings search')
})().catch(error => { console.error(error); process.exit(1) })
