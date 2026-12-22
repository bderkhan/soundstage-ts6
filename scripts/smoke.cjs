// Desktop smoke test. Opens the real Soundstage window with a new, empty profile
// and never connects to a server. Checks the blank first-run form, renderer
// isolation and sandbox, WebCodecs Opus/VP8, opens and closes Identity and Voice
// settings (no microphone capture), runs the bundled FastEnhancer noise filter
// offline under the page CSP, checks the pro voice & audio defaults and their
// own storage entry (soundstage.audioPro.v1), finds no private key outside the
// main process and no network use.
//   Source tree: npx electron scripts/smoke.cjs [Chromium switches]
//   Built app:   node scripts/smoke.cjs --app=<Soundstage executable> [Chromium switches]
// --smoke-evidence=<dir> saves results.json and screenshots. A pass does not
// verify installation, audio hardware or a server connection.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const DEADLINE = 120000
const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const evidence = option('smoke-evidence')
// Identity.export(): base64 private scalar, colon, decimal offset. UIDs have no colon.
const KEY_FORM = /[A-Za-z0-9+/]{40,44}={0,2}:\d{1,20}/
// Exactly the metadata the renderer may receive. Review any addition for secrets.
const SAFE_INFO = ['activeId', 'cap', 'connected', 'defaultId', 'identities', 'level', 'lockReason', 'locked', 'max', 'reason', 'retryable', 'storage', 'uid', 'uid3', 'upgrading']
// Per identity in the list: the same rule, no key material.
const SAFE_ENTRY = ['id', 'inUse', 'isDefault', 'label', 'level', 'uid', 'uid3']
// Every identity change and file dialog is refused without a live user gesture.
const IDENTITY_CHANGES = ['create', 'rename', 'set-default', 'delete', 'upgrade', 'export', 'import', 'import-confirm', 'reset', 'scan-teamspeak', 'import-teamspeak', 'export-ini']
const UNSANDBOXED = ['--no-sandbox', '--disable-seccomp-filter-sandbox', '--disable-namespace-sandbox', '--disable-setuid-sandbox']
const $ = id => `document.getElementById(${JSON.stringify(id)})`
// Settings › Behavior's Linux startup file ($XDG_CONFIG_HOME or ~/.config).
// Its state before and after a run must match: a fresh profile writes nothing.
function autostartSnapshot() {
  const base = path.isAbsolute(process.env.XDG_CONFIG_HOME ?? '') ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), '.config')
  const file = path.join(base, 'autostart', 'soundstage-ts6.desktop')
  try { const s = fs.statSync(file); return {file, exists: true, size: s.size, mtimeMs: s.mtimeMs} } catch { return {file, exists: false} }
}
// Start at sign-in is on by default for installed copies only (tray-hotkeys.mjs
// settleStartupDefault): Windows Setup (Uninstall.exe beside the executable)
// and the installed .deb (/usr/bin/soundstage-ts6 runs it). Source runs and
// unpacked, extracted or portable builds write no startup entry.
let startupExpected = 'off'
function installedCopy(executable) {
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(path.join(path.dirname(executable), 'Uninstall.exe'))
  try { return fs.realpathSync('/usr/bin/soundstage-ts6') === fs.realpathSync(executable) } catch { return false }
}
// The Windows Run value Settings › Behavior writes (HKCU, per user).
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
function windowsRunValue() {
  const {spawnSync} = require('node:child_process')
  const r = spawnSync('reg', ['query', RUN_KEY, '/v', 'Soundstage'], {encoding: 'utf8'})
  return r.status === 0 ? (/Soundstage\s+REG_\w+\s+(.*)$/m.exec(r.stdout)?.[1]?.trim() ?? '') : null
}
function removeWindowsRunValue() {
  const {spawnSync} = require('node:child_process')
  spawnSync('reg', ['delete', RUN_KEY, '/v', 'Soundstage', '/f'], {stdio: 'ignore'})
  spawnSync('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', '/v', 'Soundstage', '/f'], {stdio: 'ignore'})
}
// Checks after the walkthrough are collected, so one run reports every failure.
const failures = []
const expect = new Proxy(assert, {get: (target, name) => (...args) => {
  try { target[name](...args) } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error
    failures.push(error.message)
  }
}})

// Pro voice & audio controls as shown (also injected into the page as source).
function proAudio() {
  const $ = id => document.getElementById(id)
  return {inputGain: $('inputGain').value + ' ' + $('inputGainValue').textContent, pttDelay: $('pttDelay').value + ' ' + $('pttDelayValue').textContent,
    ducking: $('streamDucking').value + ' ' + $('streamDuckingValue').textContent, notifyVolume: $('notifyVolume').value + ' ' + $('notifyVolumeValue').textContent,
    quietMode: $('quietMode').checked, muteSounds: $('muteSounds').checked, stored: localStorage.getItem('soundstage.audioPro.v1'), users: localStorage.getItem('soundstage.userAudio.v1')}
}
const PRO_DEFAULTS = {inputGain: '100 100%', pttDelay: '200 200 ms', ducking: '0 Off', notifyVolume: '70 70%', quietMode: false, muteSounds: true, stored: null, users: null}
// Renderer probes run in the page's main world, as page scripts do.
const probes = {
  firstRun: () => {
    const $ = id => document.getElementById(id)
    const shown = node => !!node && !node.closest('[hidden]') && node.getClientRects().length > 0
    return {
      title: document.title,
      blank: ['address', 'nick', 'password', 'alias', 'defaultChannel'].every(id => $(id).value === ''),
      // "Save password on this PC" is ticked by default (wave028-ux §3.6).
      savePasswordOn: $('savePassword').checked,
      // Server alias and default channel stay folded away on first run.
      moreOptionsClosed: !$('moreOptions').open,
      // First run: Home is the Add form itself (no dialog), nothing connected.
      formShown: shown($('login')) && shown($('connect')) && !!$('login').closest('#homeFirst'),
      shell: document.querySelector('main').dataset.sh,
      live: !!document.querySelector('main').dataset.live,
      // Rail: Home and + only, Home is the place.
      rail: [...$('serverRail').children].map(n => n.id || n.className),
      homeCurrent: $('home').getAttribute('aria-current'),
      storedKeys: localStorage.length + sessionStorage.length,
      error: $('loginError').textContent,
      openDialogs: document.querySelectorAll('dialog[open]').length,
      joinMuted: $('joinMuted').checked,
    }
  },
  // Join servers muted: checkbox, start-screen hint, stored value, and every
  // getUserMedia call since this document started (counter installed first).
  join: () => {
    const $ = id => document.getElementById(id)
    let stored
    try { stored = JSON.parse(localStorage.getItem('soundstage.prefs.v1'))?.joinMuted } catch { stored = 'corrupt' }
    return {checked: $('joinMuted').checked, stored: stored ?? null,
      captures: window.smokeDocumentCaptures ?? -1, home: document.querySelector('main').dataset.sh === 'home' && !document.querySelector('main').dataset.live}
  },
  isolation: () => ({
    nodeGlobals: ['require', 'process', 'module', 'exports', 'Buffer', 'global', '__dirname', 'ipcRenderer', 'electron']
      .filter(name => typeof globalThis[name] !== 'undefined'),
    bridge: typeof window.stage?.request === 'function' && Object.values(window.stage).every(v => typeof v === 'function'),
    bridgeFrozen: Object.isFrozen(window.stage),
  }),
  painted: async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const button = document.getElementById('connect'), box = button.getBoundingClientRect()
    return box.width > 0 && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('#connect') === button
  },
  webCodecs: async () => {
    const opus = {codec: 'opus', sampleRate: 48000, numberOfChannels: 1}
    const support = {
      opusEncode: (await AudioEncoder.isConfigSupported({...opus, bitrate: 64000})).supported,
      opusDecode: (await AudioDecoder.isConfigSupported(opus)).supported,
      vp8Encode: (await VideoEncoder.isConfigSupported({codec: 'vp8', width: 640, height: 360, bitrate: 1e6, framerate: 30})).supported,
      vp8Decode: (await VideoDecoder.isConfigSupported({codec: 'vp8'})).supported,
    }
    // Round-trip 100 ms of a 440 Hz tone through Opus.
    const chunks = [], tone = new Float32Array(4800)
    for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 48000)
    let failure = null, decoded = 0, peak = 0
    const encoder = new AudioEncoder({output: chunk => chunks.push(chunk), error: e => { failure = e.message }})
    encoder.configure({...opus, bitrate: 64000})
    encoder.encode(new AudioData({format: 'f32', sampleRate: 48000, numberOfFrames: tone.length, numberOfChannels: 1, timestamp: 0, data: tone}))
    await encoder.flush()
    encoder.close()
    const decoder = new AudioDecoder({output: data => {
      const pcm = new Float32Array(data.numberOfFrames)
      data.copyTo(pcm, {planeIndex: 0, format: 'f32-planar'})
      for (const v of pcm) peak = Math.max(peak, Math.abs(v))
      decoded += data.numberOfFrames
      data.close()
    }, error: e => { failure = e.message }})
    decoder.configure(opus)
    for (const chunk of chunks) decoder.decode(chunk)
    await decoder.flush()
    decoder.close()
    return {...support, chunks: chunks.length, decoded, peak: Math.round(peak * 100) / 100, failure}
  },
  identity: () => {
    const $ = id => document.getElementById(id)
    return {
      open: $('identityPanel').open,
      focus: document.activeElement?.id,
      uid: $('identityUid').value,
      uid3: $('identityUid3').textContent,
      level: $('identityLevel').textContent,
      badge: $('identityBadge').dataset.mode,
      chip: $('identitySettings').textContent,
      actions: ['identityExport', 'identityImport', 'identityReset'].every(id => !$(id).disabled && !$(id).hidden),
      error: $('identityNote').classList.contains('error'),
    }
  },
  settings: () => {
    const $ = id => document.getElementById(id)
    return {
      open: $('settings').open,
      focusInside: $('settings').contains(document.activeElement),
      inputs: $('input').options.length,
      outputs: $('output').options.length,
      chip: $('identitySettings').textContent,
      warnings: [$('inputState'), $('outputState')].filter(n => !n.hidden).length,
      captures: window.smokeCaptures,
      joinMuted: {checked: $('joinMuted').checked, label: $('joinMuted').closest('label')?.textContent},
      micTest: $('micTest').getAttribute('aria-pressed'),
      meter: $('micMeter').classList.contains('testing'),
      processing: {noiseSuppression: $('noiseSuppression').value, echoCancellation: $('echoCancellation').checked, autoGainControl: $('autoGainControl').checked},
      status: $('nsStatus').textContent,
      // Desktop overlay: off on a fresh profile, with its honest scope note.
      overlay: {enabled: $('ovEnabled').checked, edit: $('ovEdit').disabled, note: /^Zero-hook transparent overlay/.test($('ovNote').textContent)},
      // Mic clicks on (push to talk / whisper only), nothing stored.
      qol: {micClicks: $('micClicks').checked, preview: !!$('micClickPreview'), stored: localStorage.getItem('soundstage.qol.v1'), collapsed: localStorage.getItem('soundstage.tree.collapsed.v1')},
      // Settings sidebar, App group in order (design-behavior-027 §3).
      appTabs: [...document.querySelectorAll('[data-group=app] [role=tab]')].map(t => t.textContent),
    }
  },
  // Settings search (design-settings-search-027 §4, §9): 20 queries through
  // the real field change no storage; the last one ("ptt") stays showing.
  settingsSearch: () => {
    const $ = id => document.getElementById(id), input = $('ssInput')
    const count = () => ({local: localStorage.length, session: sessionStorage.length})
    const before = count()
    const queries = ['autostart', 'minimize to tray', 'noise cancellation', 'gpu', 'dark mode', 'api key', 'party chat', 'hotkeys', 'mic test', 'streamer',
      'soundboard', 'update', 'away', 'stream quality', 'browse', 'saved password', 'import teamspeak', 'mark moments', 'clip that', 'ptt']
    input.focus()
    for (const q of queries) { input.value = q; input.dispatchEvent(new Event('input', {bubbles: true})) }
    return {before, after: count(), expanded: input.getAttribute('aria-expanded'), results: !$('settingsSearch').hidden}
  },
  // Settings › Behavior as a fresh profile shows it (design-behavior-027 §6).
  // Switches report aria-checked; radiogroups the checked radio's data-value.
  behavior: () => {
    const $ = id => document.getElementById(id)
    const checked = id => $(id).querySelector('[role=radio][aria-checked=true]')?.dataset.value
    const sw = id => $(id).getAttribute('aria-checked')
    return {
      startup: checked('bhStartup'), connectRow: !!$('bhConnect') || !!$('bhConnectRow'), updates: checked('updateAuto'), whatsNew: !$('newsPane').hidden,
      close: checked('bhClose'), tray: sw('dkTray'), trayLocked: $('dkTray').getAttribute('aria-disabled') === 'true', ask: sw('bhAskQuit'),
      awayAfter: checked('awayAfter'), awayOnLock: sw('awayOnLock'), awayMute: sw('awayMute'), awayMuteDisabled: $('awayMute').getAttribute('aria-disabled') === 'true',
      startupNote: $('bhStartupNote').hidden ? '' : $('bhStartupNote').textContent, startupState: $('bhStartupState').hidden ? '' : $('bhStartupState').textContent,
      version: $('bhVersion').textContent, protocol: !!$('settingsSlotProtocol').querySelector('#protocolSwitch'),
      stored: {desktop: localStorage.getItem('soundstage.desktop.v1'), updater: localStorage.getItem('soundstage.updater.v1'), qol: localStorage.getItem('soundstage.qol.v1')},
    }
  },
  // Settings › Keybinds: one Global keys master, three groups, every key unset.
  keybinds: () => {
    const $ = id => document.getElementById(id)
    return {global: $('hkGlobal').getAttribute('aria-checked'), name: $('hkGlobalName').textContent,
      soundKeys: $('hkSoundKeys').getAttribute('aria-checked'),
      groups: [...document.querySelectorAll('#settingsKeybinds .hk-group > .hk-h, #settingsKeybinds .hk-group > .hk-shead > .hk-h')].map(n => n.textContent),
      rows: [...document.querySelectorAll('#settingsKeybinds .hk-row')].map(n => [n.dataset.action, n.querySelector('.hk-key').textContent]),
      traySummary: !!$('hkTraySection'), stored: localStorage.getItem('soundstage.keybinds.v1')}
  },
  // The bundled FastEnhancer worklet under the page's real CSP, without any
  // microphone: one second of seeded noise (plus a voiced burst) rendered
  // offline through the app's own noise filter in each mode.
  noiseFilter: async () => {
    const violations = []
    const record = e => violations.push(`${e.violatedDirective} ${e.blockedURI}`)
    document.addEventListener('securitypolicyviolation', record)
    try {
      const nf = await import('./noise-filter.js')
      const n = 48000, x = new Float32Array(n)
      let seed = 7
      const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1
      for (let i = 0; i < n; i++) {
        const t = i / n, voiced = t > 0.1 && t < 0.45 ? Math.sin(Math.PI * (t - 0.1) / 0.35) : 0
        let v = 0
        for (let h = 1; h <= 12; h++) v += Math.sin(2 * Math.PI * h * 150 * i / 48000) / h
        x[i] = 0.05 * rnd() + 0.2 * voiced * v
      }
      const energy = (a, from, to) => { let q = 0; for (let i = from; i < to; i++) q += a[i] * a[i]; return 10 * Math.log10(q / (to - from) + 1e-20) }
      const modes = {}
      for (const mode of ['off', 'ai-fast', 'ai-balanced']) {
        const ctx = new OfflineAudioContext(1, n, 48000), buffer = ctx.createBuffer(1, n, 48000)
        buffer.copyToChannel(x, 0)
        const src = new AudioBufferSourceNode(ctx, {buffer}), filter = new nf.Filter(ctx)
        await filter.set(mode)
        src.connect(filter.input); filter.output.connect(ctx.destination); src.start()
        const y = (await ctx.startRendering()).getChannelData(0)
        let lag = 0, best = -Infinity
        for (let d = 0; d <= 1200; d += 1) {
          let s = 0
          for (let i = 4800; i < 21600; i++) s += x[i] * y[i + d]
          if (s > best) { best = s; lag = d }
        }
        modes[mode] = {state: filter.state, lagSamples: lag, noiseReductionDb: Math.round((energy(x, 26400, n) - energy(y, 26400, n)) * 10) / 10}
        filter.close()
      }
      return {csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content, worklet: nf.workletUrl.replace(/^.*\/ui\//, 'ui/'), unavailable: nf.unavailable(), modes, violations}
    } finally { document.removeEventListener('securitypolicyviolation', record) }
  },
  // Local recording and stream snapshots on a fresh start: both Record
  // buttons idle (and hidden with the call UI), nothing recording, and the
  // bridge refuses audio, stop and snapshot requests without a recording,
  // a connection or a valid frame.
  mediaExtras: async () => {
    const $ = id => document.getElementById(id)
    return {
      buttons: ['record', 'callRecord'].map(id => !!$(id) && $(id).classList.contains('recordButton') && !$(id).classList.contains('recording') &&
        $(id).getAttribute('aria-pressed') === 'false' && !$(id).getClientRects().length),
      recording: document.querySelectorAll('.recordButton.recording').length,
      chunk: await window.stage.recording('chunk', new Uint8Array([26, 69, 223, 163])),
      stop: await window.stage.recording('stop'),
      snapshot: typeof (await window.stage.snapshot('save', new Uint8Array(64), 'Smoke'))?.error,
    }
  },
  // TeamSpeak avatars, offline messages and Server Tools Pro on a fresh start:
  // present, idle and asking nothing of a server (none is connected).
  native: async () => {
    const $ = id => document.getElementById(id)
    const tabs = [...document.querySelectorAll('#adminDialog [role=tab]')].map(t => t.textContent)
    return {
      inbox: {exists: !!$('inboxBtn'), hidden: $('inboxBtn')?.hidden, open: $('inboxDialog')?.open, dot: $('inboxBtn')?.querySelector('.inboxDot')?.hidden},
      avatar: {card: !!$('settingsAvatar'), upload: $('avatarUpload')?.disabled, remove: $('avatarRemove')?.disabled, status: $('avatarStatus')?.textContent,
        images: document.querySelectorAll('img.avatarImage').length},
      adminTabs: tabs,
      bridge: typeof window.stage.avatar,
      requests: {
        avatarGet: await window.stage.avatar('get', {id: 1, ref: 'x', hash: 'y'}),
        avatarUpload: (await window.stage.avatar('upload'))?.error ?? null,
        avatarBogus: await window.stage.avatar('path', '/etc/passwd'),
        inbox: await window.stage.request('inbox', {op: 'list'}),
        serverInfo: await window.stage.request('serverAdmin', {op: 'serverInfo'}),
      },
    }
  },
  // Media Studio seams on a fresh start: the three bridges answer without a
  // connection or a gesture by refusing, nothing is listed or stored, and an
  // unknown ssmedia:// token is a 404 under the page CSP (no violation).
  mediaStudio: async () => {
    const violations = []
    document.addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective))
    const s = window.stage, error = async p => (await p)?.error ?? 'allowed'
    const video = document.createElement('video')
    const media = await new Promise(resolve => {
      const timer = setTimeout(() => resolve('timeout'), 5000)
      video.onerror = () => { clearTimeout(timer); resolve(video.error?.code ?? 'error') }
      video.onloadedmetadata = () => { clearTimeout(timer); resolve('loaded') }
      video.src = `ssmedia://${'0'.repeat(32)}/media`
    })
    video.removeAttribute('src')
    return {
      bridges: ['mediaLibrary', 'media', 'serverClips'].map(n => typeof s[n]),
      library: {state: await s.mediaLibrary('state'), channels: await error(s.mediaLibrary('channels')), scan: await error(s.mediaLibrary('scan')),
        preview: await error(s.mediaLibrary('preview', 'x')), remove: await error(s.mediaLibrary('remove', ['x'])), bogus: await error(s.mediaLibrary('path', '/'))},
      media: {projects: await s.media('project.list'), open: await error(s.media('open')), begin: await error(s.media('export.begin', {kind: 'mp4'})),
        read: await error(s.media('read', {handle: 'x', start: 0, end: 1})), write: await error(s.media('export.write', {id: 'x', data: new Uint8Array(4)})),
        drop: await error(s.media('drop')), bogus: await error(s.media('export', {}))},
      serverClips: {state: await error(s.serverClips('state')), enable: await error(s.serverClips('enable', {sgid: '8'})), bogus: await error(s.serverClips('grant', {}))},
      ssmedia: media, violations,
    }
  },
  // Everything page-visible that could carry a secret, returned for scanning
  // by the test process; the key itself is never sent into the page.
  strings: () => {
    const dump = store => Object.keys(store).map(k => `${k}=${store.getItem(k)}`)
    return [document.documentElement.outerHTML, ...[...document.querySelectorAll('input,textarea,select')].map(n => n.value),
      ...dump(localStorage), ...dump(sessionStorage)].join('\n')
  },
}

async function exercise(page) {
  const r = {}
  const until = async (expr, label, ms = 20000) => {
    const end = Date.now() + ms
    while (!await page.eval(expr)) {
      if (Date.now() > end) throw Error(`Timed out waiting for ${label}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const shot = async name => { if (evidence) fs.writeFileSync(path.join(evidence, `${name}.png`), await page.screenshot()) }
  await until(`typeof ${$('login')}?.onsubmit === 'function' && !!${$('identitySettings')}?.dataset.mode`, 'the first-run form')
  r.firstRun = await page.eval(probes.firstRun)
  r.isolation = await page.eval(probes.isolation)
  r.painted = await page.eval(probes.painted)
  await shot('first-run')
  r.mediaExtras = await page.eval(probes.mediaExtras)
  r.webCodecs = await page.eval(probes.webCodecs)

  // Identity: metadata only, opened from the first-run form, closed by button and Escape.
  r.info = await page.eval(`window.stage.identity('info')`)
  // No trusted input has reached the page yet, so there is no user activation.
  r.identityGestures = await page.eval(`(async () => { const out = {}; for (const op of ${JSON.stringify(IDENTITY_CHANGES)}) out[op] = (await window.stage.identity(op, {label: 'Smoke', id: '0000000000000000', target: 11, confirm: true}))?.error ?? 'allowed'; return out })()`)
  r.identityAfterGestures = await page.eval(`window.stage.identity('info').then(r => r.info.identities.length)`)
  // The server form's identity picker: Default (its name) plus each identity.
  r.picker = await page.eval(`(() => { const s = ${$('serverIdentity')}; return {value: s.value, options: [...s.options].map(o => [o.value, o.textContent]), note: ${$('serverIdentityNote')}.hidden} })()`)
  // Identity lives in Settings › Account (the Home dock's Settings opens there).
  await page.eval(`${$('homeSettings')}.click()`)
  await until(`${$('settings')}.open && !${$('settingsAccount')}.hidden`, 'Settings › Account from the Home dock')
  await page.eval(`${$('identitySettings')}.click()`)
  await until(`${$('identityPanel')}.open && !!${$('identityUid')}.value`, 'identity details')
  r.identity = await page.eval(probes.identity)
  await shot('identity')
  const seen = [await page.eval(probes.strings)]
  // The close event, which restores focus, follows the open state change.
  await page.eval(`${$('identityClose')}.click()`)
  await until(`!${$('identityPanel')}.open && document.activeElement?.id === 'identitySettings'`, 'identity to close and return focus')
  r.identityClosed = await page.eval(`document.activeElement?.id`)
  await page.eval(`${$('identitySettings')}.click()`)
  await until(`${$('identityPanel')}.open`, 'identity to reopen')
  await page.escape()
  await until(`!${$('identityPanel')}.open`, 'Escape to close identity')
  await page.escape()
  await until(`!${$('settings')}.open && document.activeElement?.id === 'homeSettings'`, 'Escape to close Settings back to the Home dock')

  // Voice settings from its visible start-screen button, beside Identity.
  // Count capture requests: listing devices must never open the microphone.
  await page.eval(`(() => {
    const media = navigator.mediaDevices, capture = media.getUserMedia.bind(media)
    window.smokeCaptures = 0
    media.getUserMedia = (...args) => { window.smokeCaptures++; return capture(...args) }
    ${$('voiceSettingsOpen')}.focus()
    ${$('voiceSettingsOpen')}.click()
  })()`)
  await until(`${$('settings')}.open && ${$('input')}.options.length > 0`, 'Voice settings')
  await new Promise(resolve => setTimeout(resolve, 500))
  r.settings = await page.eval(probes.settings)
  r.pro = await page.eval(proAudio)
  await shot('voice-settings')
  // Behavior and Keybinds as a fresh profile shows them. Opening Behavior
  // may read the OS (startup entry, link handler); it must write nothing.
  await page.eval(`${$('settingsTabBehavior')}.click()`)
  await until(`!${$('settingsBehavior')}.hidden && !!${$('bhVersion')}.textContent`, 'Settings › Behavior')
  await new Promise(resolve => setTimeout(resolve, 800))
  r.behavior = await page.eval(probes.behavior)
  await shot('behavior')
  await page.eval(`${$('settingsTabKeybinds')}.click()`)
  await until(`!${$('settingsKeybinds')}.hidden`, 'Settings › Keybinds')
  r.keybinds = await page.eval(probes.keybinds)
  await shot('keybinds')
  // Settings search: drift guard against the live DOM (ids only), zero side
  // effects, then Esc clears the search first and Settings stays open on
  // the tab that showed before the search.
  r.searchAudit = await page.eval(`window.soundstageSettingsSearch?.audit() ?? null`)
  r.searchRun = await page.eval(probes.settingsSearch)
  await until(`${$('ssList')}.querySelector('[aria-selected=true]')?.id === 'ssO-mode-ptt'`, 'Settings search results for ptt')
  await shot('settings-search')
  await page.escape()
  await until(`${$('settingsSearch')}.hidden && ${$('ssInput')}.value === ''`, 'Escape to clear the settings search')
  r.searchEsc = await page.eval(`({open: ${$('settings')}.open, tab: document.querySelector('#settingsTabs [aria-selected=true]')?.id, keybinds: !${$('settingsKeybinds')}.hidden, focus: document.activeElement?.id})`)
  await page.eval(`${$('settingsTabAccount')}.click()`)
  await page.eval(`${$('identitySettings')}.click()`)
  await until(`${$('identityPanel')}.open && !!${$('identityUid')}.value`, 'identity over settings')
  seen.push(await page.eval(probes.strings))
  await page.eval(`${$('identityClose')}.click()`)
  await until(`!${$('identityPanel')}.open && document.activeElement?.id === 'identitySettings'`, 'identity over settings to close')
  r.settingsAfterIdentity = await page.eval(`({open: ${$('settings')}.open, focus: document.activeElement?.id})`)
  await page.escape()
  await until(`!${$('settings')}.open`, 'Escape to close Voice settings')
  r.after = await page.eval(`({first: (${probes.firstRun})(), captures: window.smokeCaptures, focus: document.activeElement?.id})`)
  r.native = await page.eval(probes.native)
  r.mediaStudio = await page.eval(probes.mediaStudio)
  seen.push(await page.eval(probes.strings))
  r.noiseFilter = await page.eval(probes.noiseFilter)
  r.afterNoiseFilter = await page.eval(`({captures: window.smokeCaptures, stored: localStorage.length})`)
  return {r, seen}
}

// "Join voice muted" preference: off by default, set through Voice
// settings like a user, kept across reloads, and unreadable or wrong-typed
// storage falls back to off. Counts getUserMedia from the start of every
// document: Home must never open the microphone (and never joins a server:
// main[data-sh=home], no live session).
const CAPTURE_COUNTER = `(() => {
  const proto = MediaDevices.prototype, capture = proto.getUserMedia
  window.smokeDocumentCaptures = 0
  proto.getUserMedia = function (...args) { window.smokeDocumentCaptures++; return capture.apply(this, args) }
})()`
async function joinPrefs(page) {
  const j = {}
  const until = async (expr, label, ms = 20000) => {
    const end = Date.now() + ms
    while (!await page.eval(expr)) {
      if (Date.now() > end) throw Error(`Timed out waiting for ${label}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const reload = async () => {
    await page.eval('window.smokeOldDocument = true')
    await page.reload()
    await until(`!window.smokeOldDocument && document.readyState === 'complete' && typeof ${$('login')}?.onsubmit === 'function' && !!${$('identitySettings')}?.dataset.mode`, 'the reloaded start screen')
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  await page.onNewDocument(CAPTURE_COUNTER)
  await reload()
  j.initial = await page.eval(probes.join)
  await page.eval(`${$('voiceSettingsOpen')}.click()`)
  await until(`${$('settings')}.open`, 'Voice settings for Join servers muted')
  await page.eval(`${$('joinMuted')}.closest('label').click()`)
  j.toggled = await page.eval(probes.join)
  await page.escape()
  await until(`!${$('settings')}.open`, 'Escape to close Voice settings')
  await reload()
  j.reloaded = await page.eval(probes.join)
  await page.eval(`localStorage.setItem('soundstage.prefs.v1', '{"v":1,"joinMuted":')`)
  await reload()
  j.corrupt = await page.eval(probes.join)
  await page.eval(`localStorage.setItem('soundstage.prefs.v1', JSON.stringify({v: 1, joinMuted: 'yes', mode: 'vad'}))`)
  await reload()
  j.wrongType = await page.eval(probes.join)
  await page.eval(`localStorage.removeItem('soundstage.prefs.v1')`)
  await reload()
  j.cleared = await page.eval(probes.join)
  return j
}
function checkJoin(j) {
  const off = {checked: false, captures: 0, home: true}
  expect.deepEqual(j.initial, {...off, stored: null}, 'joinMuted defaults to off (join live on voice activity)')
  expect.deepEqual(j.toggled, {checked: true, stored: true, captures: 0, home: true}, 'Join servers muted saved')
  expect.deepEqual(j.reloaded, {checked: true, stored: true, captures: 0, home: true}, 'Join servers muted persisted across reload')
  expect.deepEqual(j.corrupt, {...off, stored: 'corrupt'}, 'corrupt prefs fall back to joining live')
  expect.deepEqual(j.wrongType, {...off, stored: 'yes'}, 'wrong-typed joinMuted falls back to off')
  expect.deepEqual(j.cleared, {...off, stored: null}, 'cleared prefs join live')
}

function check({r, seen}, secrets) {
  expect.deepEqual(r.firstRun, {title: 'Soundstage', blank: true, savePasswordOn: true, moreOptionsClosed: true, formShown: true, shell: 'home', live: false,
    rail: ['addServer'], homeCurrent: 'page', storedKeys: 0, error: '', openDialogs: 0, joinMuted: false}, 'first-run Home: the Add form inline, rail with Home and + only, nothing connected')
  expect.deepEqual(r.isolation, {nodeGlobals: [], bridge: true, bridgeFrozen: true}, 'renderer isolation')
  expect.equal(r.painted, true, 'first-run form painted and hit-testable')
  expect.deepEqual(r.mediaExtras, {buttons: [true, true], recording: 0, chunk: {error: 'Not recording.'}, stop: {error: 'Not recording.'}, snapshot: 'string'},
    'recording idle and refused without a recording; snapshot refused without a frame')
  const c = r.webCodecs
  expect.ok(c.opusEncode && c.opusDecode && c.vp8Encode && c.vp8Decode && !c.failure, 'WebCodecs support')
  expect.ok(c.chunks >= 4 && c.decoded >= 3840 && c.peak > 0.2, 'Opus round trip')
  expect.deepEqual(Object.keys(r.info.info).sort(), SAFE_INFO, 'identity metadata fields')
  const info = r.info.info
  expect.ok(['encrypted', 'memory-only'].includes(info.storage) && !info.locked && !info.connected && !info.upgrading && typeof info.retryable === 'boolean', 'fresh identity state')
  expect.match(info.uid, /^[A-Za-z0-9+/]{43}=$/)
  expect.match(info.uid3, /^[A-Za-z0-9+/]{27}=$/)
  expect.ok(Number.isInteger(info.level) && info.level >= 10 && info.level < info.cap)
  const [only, ...others] = info.identities ?? []
  expect.ok(only && !others.length && only.isDefault && !only.inUse && only.label === 'Default' && info.defaultId === only.id && info.activeId === null, 'one Default identity on a fresh profile')
  expect.deepEqual(Object.keys(only ?? {}).sort(), SAFE_ENTRY, 'identity list entry fields')
  expect.ok(only?.uid === info.uid && only?.uid3 === info.uid3 && only?.level === info.level && /^[0-9a-f]{16}$/.test(only?.id), 'list entry matches the identity metadata')
  expect.deepEqual(r.identityGestures, Object.fromEntries(IDENTITY_CHANGES.map(op => [op, 'Select the button again to continue.'])), 'identity changes refused without a user gesture')
  expect.equal(r.identityAfterGestures, 1, 'no identity created by scripted calls')
  expect.deepEqual(r.picker, {value: '', options: [['', 'Default (Default)'], [only?.id, `Default · Lv ${info.level}`]], note: true}, 'server identity picker defaults to Default')
  const i = r.identity
  expect.ok(i.open && i.focus === 'identityClose' && i.uid === info.uid && i.uid3 === info.uid3 && i.level === String(info.level), 'identity dialog shows the same metadata')
  expect.ok(i.badge === info.storage && i.chip.startsWith('Identity · ') && i.actions && !i.error, 'identity dialog state')
  expect.equal(r.identityClosed, 'identitySettings', 'focus returns to the Identity button')
  const s = r.settings
  expect.ok(s.open && s.focusInside && s.inputs >= 1 && s.outputs >= 1 && s.chip.startsWith('Identity · ') && s.warnings === 0, 'Voice settings')
  expect.deepEqual(s.joinMuted, {checked: false, label: 'Join voice mutedStart muted whenever you join voice. Off by default.'}, 'Join voice muted setting, off by default')
  expect.deepEqual({micTest: s.micTest, meter: s.meter, captures: s.captures, processing: s.processing}, {micTest: 'false', meter: false, captures: 0,
    processing: {noiseSuppression: 'standard', echoCancellation: true, autoGainControl: true}}, 'Voice settings opens without a microphone test; default processing')
  expect.equal(s.status, 'Applies when your microphone is on or while testing.', 'processing status idle without a capture')
  const nf = r.noiseFilter
  expect.equal(nf.csp, "default-src 'none'; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; media-src 'self' blob: ssmedia:; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'", 'page CSP adds only wasm-unsafe-eval, local fonts and ssmedia: media')
  const m = r.mediaStudio
  const GESTURE = 'Select the button again to continue.'
  expect.deepEqual(m.bridges, ['function', 'function', 'function'], 'Media Studio bridges present')
  expect.deepEqual(m.library, {state: {connected: false, scanning: false, previews: 0, locked: [], deleteDenied: []}, channels: 'Not connected.', scan: GESTURE, preview: GESTURE, remove: GESTURE, bogus: 'Unavailable'},
    'server media: idle, listing needs a connection, scan/preview/delete need a gesture')
  expect.deepEqual(m.media, {projects: {projects: [], invalid: 0}, open: GESTURE, begin: GESTURE, read: 'Open the file again.', write: 'This export has ended.', drop: 'Drop a file onto the channel chat or Files.', bogus: 'Unavailable'},
    'editor media I/O: no projects, dialogs need a gesture, unknown handles and exports refused')
  expect.deepEqual(m.serverClips, {state: 'Not connected.', enable: GESTURE, bogus: 'Unavailable'}, 'admin clip sharing needs a connection and a gesture')
  expect.equal(m.ssmedia, 4, 'an unknown ssmedia:// token is refused (MEDIA_ERR_SRC_NOT_SUPPORTED)')
  expect.deepEqual(m.violations, [], 'no CSP violation loading ssmedia: media')
  expect.deepEqual(nf.violations, [], 'no CSP violations running the noise filter')
  expect.equal(nf.worklet, 'ui/vendor/fastenhancer/processor.js', 'worklet loads from the bundled file')
  expect.equal(nf.unavailable, null, 'AI noise suppression available (WebAssembly SIMD, worklet)')
  expect.deepEqual({state: nf.modes.off?.state, lag: nf.modes.off?.lagSamples}, {state: 'direct', lag: 0}, 'Off passes audio through with no delay')
  for (const mode of ['ai-fast', 'ai-balanced']) {
    expect.deepEqual({state: nf.modes[mode]?.state, lag: nf.modes[mode]?.lagSamples}, {state: 'ai', lag: 896}, `${mode} runs FastEnhancer with its 896-sample delay`)
    expect.ok(nf.modes[mode]?.noiseReductionDb > 10, `${mode} attenuates noise (${nf.modes[mode]?.noiseReductionDb} dB)`)
  }
  expect.ok(Math.abs(nf.modes.off?.noiseReductionDb) < 0.1, 'Off leaves noise untouched')
  expect.deepEqual(r.afterNoiseFilter, {captures: 0, stored: 0}, 'noise filter self-test opens no microphone and stores nothing')
  expect.deepEqual(s.overlay, {enabled: false, edit: true, note: true}, 'overlay off by default')
  expect.deepEqual(s.qol, {micClicks: true, preview: true, stored: null, collapsed: null}, 'mic clicks on by default, nothing stored')
  expect.deepEqual(s.appTabs, ['Appearance', 'Behavior', 'Notifications and chat', 'Overlay', 'Account'], 'Settings App group: Appearance, Behavior, Notifications and chat, Overlay, Account')
  const {startupNote, version, ...behavior} = r.behavior ?? {}
  const {startupState, ...rest} = behavior
  expect.deepEqual(rest, {startup: startupExpected, connectRow: false, updates: /Windows portable app|Debian package/.test(version ?? '') ? 'ask' : 'auto', whatsNew: false, close: 'quit', tray: 'false', trayLocked: false, ask: 'true',
    awayAfter: '0', awayOnLock: 'false', awayMute: 'false', awayMuteDisabled: true, protocol: true, stored: {desktop: null, updater: null, qol: null}},
  `Behavior on a fresh profile: start at sign-in ${startupExpected === 'open' ? 'Open (installed default)' : 'Stay closed (not installed)'}, updates Automatic (portable, .deb: Download, then ask), no What's New on a fresh profile, Quit on close, no tray, ask before quitting, Auto-Away off; nothing stored`)
  expect.ok(startupExpected === 'open' ? /^On\. /.test(startupState ?? '') : startupState === '', `start at sign-in status line (${startupState})`)
  // Source runs and the portable build say why startup is unavailable; installed builds have no note.
  expect.ok(startupExpected === 'open' ? startupNote === '' : /^Not available (when running from source|in the portable app|in this copy of Soundstage)\./.test(startupNote), `startup availability note (${startupNote})`)
  // Packaged runs keep updates on (pointed at the loopback stand-in, which has
  // no releases): the automatic check ~3 s after load may already have
  // answered when Behavior is read. The request count is checked below.
  expect.match(version ?? '', /^(Soundstage \S+, (running from source|.+)\.( (Not checked yet|Automatic updates are off for this run \(SOUNDSTAGE_UPDATES=off\))\.)?|Up to date\. Soundstage \S+, .+\. Checked today at .+\.)$/, 'version line: not checked yet, updates off for this run, or up to date from the loopback check')
  expect.deepEqual(r.keybinds, {global: 'false', name: 'Global keys', soundKeys: 'false', groups: ['Talking', 'Your voice state', 'Clips and sounds', 'Sound keys', 'Recording', 'AI agents'],
    rows: [['ptt', 'Not set'], ['ptw', 'Not set'], ['mute', 'Not set'], ['deafen', 'Not set'], ['away', 'Not set'], ['clip', 'Not set'], ['clipKeep', 'Not set'], ['sbStop', 'Not set'], ['recToggle', 'Not set'], ['recPause', 'Not set'], ['aiToggle', 'Not set']], traySummary: false, stored: null},
  'Keybinds: Global keys and Sound keys (both off), six groups, every key unset, nothing stored')
  expect.deepEqual(r.pro, PRO_DEFAULTS, 'pro voice & audio defaults shown; nothing stored')
  expect.deepEqual(r.searchAudit?.missing, [], 'every Settings search anchor resolves in the live DOM')
  expect.deepEqual({...r.searchRun, after: undefined}, {before: r.searchRun.after, after: undefined, expanded: 'true', results: true}, 'settings search shows results and stores nothing')
  expect.deepEqual(r.searchEsc, {open: true, tab: 'settingsTabKeybinds', keybinds: true, focus: 'ssInput'}, 'Esc clears the settings search first and keeps Settings open')
  expect.deepEqual(r.settingsAfterIdentity, {open: true, focus: 'identitySettings'}, 'identity closes back into Voice settings')
  expect.equal(r.after.captures, 0, 'no microphone capture without connecting')
  expect.equal(r.after.focus, 'voiceSettingsOpen', 'focus returns to the Voice settings button')
  const n = r.native
  expect.deepEqual(n.inbox, {exists: true, hidden: true, open: false, dot: true}, 'offline messages button hidden until connected')
  expect.deepEqual(n.avatar, {card: true, upload: true, remove: true, status: 'Connect to a server to set your avatar there.', images: 0}, 'avatar settings idle until connected')
  expect.deepEqual(n.adminTabs, ['Server info', 'Groups', 'Bans', 'Privilege keys', 'Invite passwords', 'Redeem key', 'Clips and files'], 'Server tools tabs')
  expect.equal(n.bridge, 'function', 'avatar bridge')
  expect.deepEqual(n.requests.avatarGet, {error: 'Not connected.'}, 'avatar download needs a connection')
  expect.ok(['Select the button again to continue.', 'Not connected.'].includes(n.requests.avatarUpload), `avatar upload refused without a gesture and connection (${n.requests.avatarUpload})`)
  expect.deepEqual(n.requests.avatarBogus, {error: 'Unavailable'}, 'unknown avatar operations refused in the preload')
  expect.deepEqual(n.requests.inbox, {error: 'Not connected.'}, 'offline messages need a connection')
  expect.deepEqual(n.requests.serverInfo, {error: 'Not connected.'}, 'server info needs a connection')
  expect.deepEqual(r.after.first, r.firstRun, 'first-run screen unchanged after dialogs')
  for (const text of seen) {
    expect.ok(!KEY_FORM.test(text), 'no private-key form in page-visible state')
    expect.ok(!secrets.some(key => text.includes(key)), 'no private key in page-visible state')
  }
}

// Processes started from `root`, read from /proc (Linux only).
function linuxTree(root) {
  const all = []
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
      // Chromium child processes rewrite their title, joining arguments with spaces.
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0 ]+/)
      all.push({pid: +pid, ppid: +/^PPid:\s+(\d+)/m.exec(status)[1], status, cmd})
    } catch { /* exited */ }
  }
  const members = new Set([root])
  for (let grew = true; grew;) {
    grew = false
    for (const p of all) if (!members.has(p.pid) && members.has(p.ppid)) { members.add(p.pid); grew = true }
  }
  return all.filter(p => members.has(p.pid)).map(p => ({...p, type: p.cmd.find(arg => arg.startsWith('--type='))?.slice(7) ?? 'browser'}))
}
// Kernel socket tables: hex address:port; decode to tell loopback from network.
function endpoint(hex) {
  const [address, port] = hex.split(':')
  const bytes = Buffer.from(address, 'hex')
  for (let i = 0; i < bytes.length; i += 4) bytes.subarray(i, i + 4).reverse()
  const ip = bytes.length === 4 ? [...bytes].join('.') : bytes.toString('hex').replace(/(.{4})(?!$)/g, '$1:')
  return `${ip}:${parseInt(port, 16)}`
}
function linuxSandbox(root) {
  const tree = linuxTree(root)
  const renderers = tree.filter(p => p.type === 'renderer')
  const sockets = [], unreadable = []
  for (const p of tree) {
    let inodes
    try { inodes = new Set(fs.readdirSync(`/proc/${p.pid}/fd`).map(fd => { try { return /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${p.pid}/fd/${fd}`))?.[1] } catch { return undefined } }).filter(Boolean)) }
    catch { unreadable.push(p.type); continue }
    for (const table of ['tcp', 'tcp6', 'udp', 'udp6']) {
      let lines = []
      try { lines = fs.readFileSync(`/proc/${p.pid}/net/${table}`, 'utf8').split('\n').slice(1) } catch { /* table unavailable */ }
      for (const line of lines) {
        const field = line.trim().split(/\s+/)
        // Remote end only: the local address can identify the tester.
        if (inodes.has(field[9])) sockets.push(`${p.type} ${table} -> ${endpoint(field[2])}`)
      }
    }
  }
  return {
    processes: tree.map(p => p.type),
    renderers: renderers.length,
    seccomp: renderers.every(p => /^Seccomp:\s+2$/m.test(p.status)),
    pidNamespace: renderers.every(p => (/^NSpid:(.*)$/m.exec(p.status)?.[1].trim().split(/\s+/).length ?? 0) > 1),
    unsandboxedFlags: tree.flatMap(p => p.cmd.filter(arg => UNSANDBOXED.includes(arg))),
    inetSockets: sockets,
    unreadable,
  }
}
function checkLinux(os) {
  expect.ok(os.renderers >= 1 && os.seccomp && os.pidNamespace, `renderers run in the seccomp and namespace sandbox: ${JSON.stringify(os)}`)
  expect.deepEqual(os.unsandboxedFlags, [], 'no sandbox-disabling switches')
  expect.deepEqual(os.inetSockets, [], 'no TCP or UDP sockets')
}

// Profile files after the run: the key in any form, and identities.bin storage
// (a fresh profile never writes the single-identity identity.bin of older versions).
function scanProfile(profile, storage, secrets) {
  const hits = [], walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && fs.statSync(file).size < 64e6) {
        let raw
        try { raw = fs.readFileSync(file) } catch (err) {
          if (entry.name !== 'identities.bin' && ['EBUSY', 'EACCES', 'EPERM', 'ENOENT'].includes(err?.code)) continue
          throw err
        }
        const text = raw.toString('latin1'), wide = raw.toString('utf16le')
        if ([text, wide].some(t => KEY_FORM.test(t) || secrets.some(key => t.includes(key)))) hits.push(path.relative(profile, file))
      }
    }
  }
  walk(profile)
  const bin = path.join(profile, 'identities.bin'), stat = fs.existsSync(bin) ? fs.statSync(bin) : null
  expect.deepEqual(hits, [], 'no private key in profile files')
  expect.equal(!!stat, storage === 'encrypted', 'identities.bin exists only for encrypted storage')
  expect.equal(fs.existsSync(path.join(profile, 'identity.bin')), false, 'no single-identity identity.bin on a fresh profile')
  if (stat && process.platform !== 'win32') expect.equal(stat.mode & 0o077, 0, 'identities.bin private to the user')
  return {files: hits.length, identityFile: !!stat}
}

// Media Studio files in a profile: the encrypted preview cache, saved edit
// projects and the admin clip-sharing record (none on a fresh profile).
function mediaFiles(profile) {
  const count = dir => { try { return fs.readdirSync(dir, {recursive: true, withFileTypes: true}).filter(e => e.isFile()).length } catch { return 0 } }
  return {mediaCache: count(path.join(profile, 'media-cache')), edits: count(path.join(profile, 'edits')), serverClips: fs.existsSync(path.join(profile, 'server-clips.json'))}
}

// Network activity from Chromium's own log (every process, from startup): request
// origins and resolved hosts. Local files, data and internal pages are not network.
function netLogHosts(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return ['(net log missing)'] }
  const hosts = new Set()
  for (const [, key, value] of text.matchAll(/"(url|host)":"([^"]+)"/g)) {
    if (key === 'url' && /^(file|data|blob|devtools|chrome|chrome-extension|about|ssmedia):/.test(value)) continue
    hosts.add(key === 'url' ? value.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]*).*$/i, '$1') : value)
  }
  return [...hosts].sort()
}

function report(mode, data) {
  const summary = {mode, platform: process.platform, arch: process.arch, passed: !failures.length, failures, ...data}
  if (evidence) fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify(summary, null, 2) + '\n')
  const name = `${process.platform} ${process.arch} ${mode}, identity ${data.storage}`
  if (!failures.length) console.log(`Desktop smoke passed: ${name}`)
  else console.error(`Desktop smoke FAILED: ${name}\n${failures.map(f => `- ${f}`).join('\n')}`)
  return !failures.length
}
const remove = dir => { try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5}) } catch { console.warn('Could not remove the temporary profile') } }

// Automatic updates are on by default. Smoke runs never reach GitHub: a
// loopback stand-in for the Releases API (no releases, Connection: close)
// counts the update checks that arrive. Packaged runs prove the default
// check happens and reaches only this address; the source run proves
// SOUNDSTAGE_UPDATES=off sends none.
function releaseMock() {
  const http = require('node:http')
  const hits = []
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`)
    res.writeHead(200, {'Content-Type': 'application/json', Connection: 'close'})
    res.end('[]')
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}/releases`, hits,
    close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()) }),
  })))
}
// updates.json after a first run: the default mode and the version What's New
// starts from (so a fresh profile is never told it was updated).
function updatesFile(profile) {
  try { return JSON.parse(fs.readFileSync(path.join(profile, 'updates.json'), 'utf8')) } catch { return null }
}
const UPDATES_FRESH = {v: 1, auto: true, mode: 'auto', seen: require('../package.json').version}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (test()) return true
  return test()
}

// Source tree: run inside Electron's main process and load main.mjs directly.
async function inProcess(profile) {
  const {app, BrowserWindow, dialog, ipcMain, netLog, session} = require('electron')
  app.setPath('userData', profile)
  // Updates off for this run only (SOUNDSTAGE_UPDATES=off): the automatic
  // check must send nothing, even with a loopback test address set. Counted
  // at node:http/https get (what updater.mjs uses); no listening socket here,
  // since this process is the app.
  const updateRequests = []
  for (const lib of [require('node:http'), require('node:https')]) {
    const get = lib.get
    lib.get = function (...args) { updateRequests.push(String(args[0]?.href ?? args[0])); return get.apply(this, args) }
  }
  process.env.SOUNDSTAGE_UPDATE_URL = 'http://127.0.0.1:9/releases'
  process.env.SOUNDSTAGE_UPDATES = 'off'
  const netFile = path.join(profile, 'net-log.json')
  // A blocked main thread (such as a keyring prompt) cannot stop a timer, so a worker does.
  const {Worker} = require('node:worker_threads')
  new Worker(`setTimeout(() => { require('fs').writeSync(2, 'Smoke timed out\\n'); process.kill(${process.pid}, 'SIGKILL') }, ${DEADLINE})`, {eval: true}).unref()
  const errors = [], requests = [], replies = [], prompts = []
  let expectingCrash = false
  dialog.showMessageBox = async (_, options) => { prompts.push(options); return {response: 0} }
  app.on('web-contents-created', (_, contents) => {
    contents.on('console-message', (event, legacyLevel, legacyMessage) => {
      if (event.level !== 'error' && legacyLevel !== 3) return
      errors.push('console')
      // The renderer's own words, so a failing smoke says what broke (lab data only).
      console.error('[renderer error]', String(event.message ?? legacyMessage ?? '').slice(0, 400))
    })
    contents.on('preload-error', () => errors.push('preload'))
    contents.on('render-process-gone', () => { if (!expectingCrash) errors.push('renderer gone') })
  })
  // Record every identity reply exactly as the renderer receives it.
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, async (...args) => {
    const result = await listener(...args)
    if (channel === 'identity') replies.push(JSON.stringify(result ?? null))
    return result
  })
  // Observe every session from creation (before main.mjs or Electron initializes defaultSession).
  app.on('session-created', created => {
    created.webRequest.onBeforeRequest((details, done) => {
      // ssmedia: is the app's in-process media scheme (no socket).
      if (!/^(file|data|blob|devtools|chrome|ssmedia):/.test(details.url)) requests.push(new URL(details.url).protocol)
      done({})
    })
    // Browser-process downloads bypass webRequest; Linux Chromium fetches Hunspell dictionaries.
    created.on('spellcheck-dictionary-download-begin', (_, language) => requests.push(`spellcheck dictionary ${language}`))
  })
  // Test-only hook: note each identity the app uses so its exported key can be searched for.
  const {Identity} = await import('@honeybbq/teamspeak/client')
  const used = new Set(), uid = Identity.prototype.uid, exportKey = Identity.prototype.export
  Identity.prototype.uid = function (...args) { used.add(this); return uid.apply(this, args) }
  // Tripwires: a fresh profile creates no tray, registers no global shortcut
  // and never touches the OS login items.
  const {Tray, globalShortcut, Notification} = require('electron')
  const desktopCalls = []
  const trip = (target, name, label) => {
    const original = target[name]
    target[name] = function (...args) { desktopCalls.push(label); return original.apply(this, args) }
  }
  for (const name of ['setToolTip', 'setContextMenu', 'setImage']) trip(Tray.prototype, name, `Tray.${name}`)
  for (const name of ['register', 'registerAll']) trip(globalShortcut, name, `globalShortcut.${name}`)
  trip(app, 'setLoginItemSettings', 'app.setLoginItemSettings')
  trip(Notification.prototype, 'show', 'Notification.show')
  // The Linux autostart entry (Settings › Behavior) under this run's HOME.
  const autostartBefore = autostartSnapshot()
  // Load main.mjs before ready, matching real app startup so its session-created hooks run first.
  const {windowReady} = await import('../main.mjs')
  const {activity} = await import('../tray-hotkeys.mjs')
  const {transferActivity} = await import('../channel-files.mjs')
  const {mediaLibraryActivity} = await import('../media-library.mjs'), {mediaIOActivity} = await import('../media-io.mjs'), {serverClipsActivity} = await import('../server-clips-admin.mjs')
  const hotkeys = await import('../hotkeys.mjs'), native = await import('../native.mjs')
  await app.whenReady()
  await netLog.startLogging(netFile)
  await windowReady
  const loadedAt = Date.now()
  const [win] = BrowserWindow.getAllWindows()
  assert.ok(win?.isVisible(), 'window visible')
  win.focus()
  const contents = win.webContents
  const prefs = contents.getLastWebPreferences()
  expect.deepEqual({sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration,
    nodeIntegrationInWorker: prefs.nodeIntegrationInWorker, nodeIntegrationInSubFrames: prefs.nodeIntegrationInSubFrames, webviewTag: prefs.webviewTag},
  {sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false}, 'main window webPreferences')
  const page = {
    eval: code => contents.executeJavaScript(typeof code === 'function' ? `(${code})()` : code),
    escape: async () => { for (const type of ['keyDown', 'keyUp']) contents.sendInputEvent({type, keyCode: 'Escape'}) },
    screenshot: async () => (await contents.capturePage()).toPNG(),
    reload: async () => { const done = new Promise(resolve => contents.once('did-finish-load', resolve)); contents.reload(); await done },
    onNewDocument: async source => {
      contents.debugger.attach('1.3')
      await contents.debugger.sendCommand('Page.enable')
      await contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {source})
    },
  }
  await page.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`)
  let image
  for (let i = 0; i < 5; i++) {
    try { image = await contents.capturePage(); break } catch { await new Promise(r => setTimeout(r, 200)) }
  }
  if (image) {
    const pixels = image.toBitmap(), colors = new Set()
    for (let i = 0; i < pixels.length; i += 4 * 97) colors.add(pixels.readUInt32LE(i))
    expect.ok(colors.size > 8, 'window shows rendered content')
  }
  const result = await exercise(page)
  // The overlay is off by default: no second window (or renderer) exists.
  const windows = BrowserWindow.getAllWindows().length
  expect.equal(windows, 1, 'no overlay window on a fresh start')
  const secrets = [...used].map(id => exportKey.call(id))
  assert.ok(secrets.length >= 1, 'identity observed')
  check(result, secrets)
  for (const reply of replies) expect.ok(!KEY_FORM.test(reply) && !secrets.some(key => reply.includes(key)), 'identity IPC carries metadata only')
  const join = await joinPrefs(page)
  checkJoin(join)
  contents.debugger.detach()
  // Non-secret preferences persistence, clamping/corrupt fallback, and renderer crash recovery.
  const loaded = () => new Promise(resolve => contents.once('did-finish-load', resolve))
  const reload = async () => { const done = loaded(); contents.reload(); await done }
  const voice = `(() => { const $ = id => document.getElementById(id); return {mode: $('mode').value, threshold: $('threshold').value, noise: $('noiseSuppression').value, echo: $('echoCancellation').checked, gain: $('autoGainControl').checked} })()`
  expect.deepEqual(await page.eval(voice), {mode: 'vad', threshold: '12', noise: 'standard', echo: true, gain: true}, 'default voice prefs')
  await page.eval(`for (const [id, v] of [['mode', 'ptt'], ['threshold', '37'], ['noiseSuppression', 'ai-balanced']]) { const n = document.getElementById(id); n.value = v; n.dispatchEvent(new Event('change')) }
    for (const id of ['echoCancellation', 'autoGainControl']) { const n = document.getElementById(id); n.checked = false; n.dispatchEvent(new Event('change')) }; 0`)
  await reload()
  expect.deepEqual(await page.eval(voice), {mode: 'ptt', threshold: '37', noise: 'ai-balanced', echo: false, gain: false}, 'voice prefs persisted across reload')
  const stored = JSON.parse(await page.eval(`localStorage.getItem('soundstage.prefs.v1')`))
  expect.deepEqual(Object.keys(stored).sort(), ['autoGainControl', 'clickJoins', 'connectMode', 'echoCancellation', 'input', 'joinMuted', 'members', 'mode', 'noiseSuppression', 'output', 'threshold', 'v'], 'prefs keys match allowlist')
  await page.eval(`localStorage.setItem('soundstage.prefs.v1', '{"v":1,"mode":')`)
  await reload()
  expect.deepEqual(await page.eval(voice), {mode: 'vad', threshold: '12', noise: 'standard', echo: true, gain: true}, 'corrupt prefs fall back to defaults')
  await page.eval(`localStorage.setItem('soundstage.prefs.v1', JSON.stringify({v: 1, mode: 'shout', threshold: 500, members: 'no', input: {id: '../x'}, address: 'example.invalid', noiseSuppression: 'turbo', echoCancellation: 'off', autoGainControl: 0}))`)
  await reload()
  expect.deepEqual(await page.eval(voice), {mode: 'vad', threshold: '100', noise: 'standard', echo: true, gain: true}, 'out-of-range prefs clamp safely')
  // Pro voice & audio: set like a user (input events), kept in its own entry
  // across reloads; soundstage.prefs.v1 keeps exactly its allowlisted keys.
  const pro = `(${proAudio})()`
  await page.eval(`localStorage.removeItem('soundstage.prefs.v1')`)
  await reload()
  await page.eval(`for (const [id, v] of [['inputGain', '180'], ['pttDelay', '400'], ['streamDucking', '50'], ['notifyVolume', '35']]) { const n = document.getElementById(id); n.value = v; n.dispatchEvent(new Event('input')) }
    for (const id of ['quietMode', 'muteSounds']) { const n = document.getElementById(id); n.checked = !n.checked; n.dispatchEvent(new Event('change')) }; 0`)
  await reload()
  const proSaved = await page.eval(pro)
  expect.deepEqual({...proSaved, stored: JSON.parse(proSaved.stored)}, {inputGain: '180 180%', pttDelay: '400 400 ms', ducking: '50 50% quieter', notifyVolume: '35 35%', quietMode: true, muteSounds: false,
    stored: {v: 1, inputGain: 180, pttReleaseMs: 400, ducking: 50, notifyVolume: 35, quietMode: true, muteSounds: false}, users: null}, 'pro audio settings persisted in soundstage.audioPro.v1')
  expect.equal(await page.eval(`localStorage.getItem('soundstage.prefs.v1')`), null, 'pro audio settings never touch soundstage.prefs.v1')
  await page.eval(`localStorage.setItem('soundstage.audioPro.v1', '{"v":1,"inputGain":')`)
  await reload()
  expect.deepEqual(await page.eval(pro), {...PRO_DEFAULTS, stored: '{"v":1,"inputGain":'}, 'corrupt pro audio settings fall back to defaults')
  await page.eval(`localStorage.setItem('soundstage.audioPro.v1', JSON.stringify({v: 1, inputGain: 900, pttReleaseMs: -5, ducking: 95, notifyVolume: 'loud', quietMode: 'yes', muteSounds: 0, extra: 1}))`)
  await reload()
  const clamped = await page.eval(pro)
  expect.deepEqual({...clamped, stored: undefined}, {...PRO_DEFAULTS, inputGain: '200 200%', pttDelay: '0 Off · stops at once', ducking: '80 80% quieter', stored: undefined}, 'out-of-range pro audio settings clamp safely')
  await page.eval(`localStorage.removeItem('soundstage.audioPro.v1')`)
  await page.eval(`localStorage.removeItem('soundstage.prefs.v1')`)
  expectingCrash = true
  const recovered = loaded()
  contents.forcefullyCrashRenderer()
  await recovered
  expectingCrash = false
  expect.equal(prompts.length, 1, 'crash recovery prompted once')
  expect.deepEqual(prompts[0]?.buttons, ['Reload', 'Quit'], 'crash recovery prompt buttons')
  expect.deepEqual(await page.eval(`({blank: ['address','nick','password'].every(id => !document.getElementById(id).value), savePasswordOn: document.querySelector('#savePassword').checked, connected: !!document.querySelector('main').dataset.live, home: document.querySelector('main').dataset.sh, ready: typeof document.querySelector('#login').onsubmit === 'function'})`), {blank: true, savePasswordOn: true, connected: false, home: 'home', ready: true}, 'crash recovery returned to a blank first-run Home')
  const linux = process.platform === 'linux' ? linuxSandbox(process.pid) : null
  expect.deepEqual(requests, [], 'no network requests')
  if (linux) checkLinux(linux)
  expect.deepEqual(errors, [], 'no renderer errors')
  // Close like a user: main.mjs quits once the last window has gone.
  const quitting = new Promise(resolve => app.once('will-quit', event => { event.preventDefault(); resolve() }))
  win.close()
  await quitting
  const desktop = {calls: desktopCalls, activity: activity(), shortcutsRegistered: ['CommandOrControl+Shift+O', 'CommandOrControl+Shift+M', 'CommandOrControl+Shift+D'].filter(a => globalShortcut.isRegistered(a))}
  expect.deepEqual(desktop, {calls: [], activity: {traysCreated: 0, registerCalls: 0, trays: 0, shortcuts: 0, loginChanges: 0, autostartWrites: 0, notifications: 0, startupDefaults: 0}, shortcutsRegistered: []},
    'fresh profile from source: no tray, no global shortcut, no login item change, no autostart write (startup default is for installed copies only), no notification; close quits')
  expect.deepEqual(autostartSnapshot(), autostartBefore, 'fresh profile from source: the autostart entry is untouched (absent unless it was there before)')
  expect.equal(fs.existsSync(path.join(profile, 'startup.json')), false, 'source run: no startup default marker')
  const input = app.getAppMetrics().filter(m => m.type === 'Utility' && (m.serviceName || m.name) === 'Soundstage Input').length
  expect.deepEqual({hotkeys: hotkeys.activity(), native: native.activity(), input},
    {hotkeys: {workersStarted: 0, workers: 0, workerMessages: 0, workerErrors: 0, portalSessions: 0, portalOpen: 0, delivered: 0}, native: {resolved: 0, loaded: 0}, input: 0},
    'fresh profile: no input hook worker, no portal session, no hotkey event, no native addon resolved or loaded')
  const mediaStudio = {transfers: transferActivity(), library: mediaLibraryActivity(), io: mediaIOActivity(), serverClips: serverClipsActivity(), files: mediaFiles(profile)}
  expect.deepEqual(mediaStudio, {transfers: {lists: 0, downloads: 0, uploads: 0, deletes: 0, mkdirs: 0},
    library: {scans: 0, previews: 0, memory: 0, disk: 0, tokens: 0, removes: 0, saves: 0}, io: {opened: 0, reads: 0, exports: 0, committed: 0, aborted: 0, saved: 0, rejected: 0},
    serverClips: {reads: 0, writes: 0, restores: 0}, files: {mediaCache: 0, edits: 0, serverClips: false}},
  'fresh profile: no file listing or ftinitdownload, no media-cache file, no project, no clip-sharing record')
  // The automatic check would have run 3 s after the first load.
  await sleep(Math.max(0, loadedAt + 5000 - Date.now()))
  const updates = {requests: updateRequests.length, settings: updatesFile(profile), staged: fs.existsSync(path.join(profile, 'pending-update'))}
  expect.deepEqual(updates, {requests: 0, settings: UPDATES_FRESH, staged: false}, 'SOUNDSTAGE_UPDATES=off: no update request; only the first version recorded')
  await netLog.stopLogging()
  const network = netLogHosts(netFile)
  expect.deepEqual(network, [], 'no network activity in the net log')
  const storage = result.r.info.info.storage
  const files = scanProfile(profile, storage, secrets)
  return report('source', {storage, webPreferences: prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration, identityReplies: replies.length, windows, network, linux, files, desktop, mediaStudio, updates, checks: result.r, join})
}

// Built app: drive the real executable over a private DevTools pipe (no port).
async function external(executable) {
  const {spawn, spawnSync} = require('node:child_process')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'soundstage-smoke-'))
  const extra = process.argv.slice(2).filter(a => !/^--(app|smoke-evidence)=/.test(a))
  const netFile = path.join(profile, 'net-log.json')
  // Default updates (on), pointed at the loopback stand-in for GitHub.
  const releases = await releaseMock()
  const env = {...process.env, SOUNDSTAGE_UPDATE_URL: releases.url}
  delete env.SOUNDSTAGE_UPDATES
  // Start at sign-in: on by default for an installed copy. On Linux the
  // autostart file lands in this run's own config folder (never the user's);
  // on Windows the per-user Run value is read before and after, and removed
  // again when this run created it.
  const installed = installedCopy(executable)
  startupExpected = installed ? 'open' : 'off'
  const linuxConfig = path.join(profile, 'xdg-config')
  if (process.platform !== 'win32') { fs.mkdirSync(linuxConfig, {mode: 0o700}); env.XDG_CONFIG_HOME = linuxConfig }
  const runBefore = process.platform === 'win32' ? windowsRunValue() : null
  const child = spawn(executable, ['--remote-debugging-pipe', `--user-data-dir=${profile}`, `--log-net-log=${netFile}`, ...extra], {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', env,
  })
  const log = []
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => log.push(...String(chunk).split('\n')) && log.splice(0, Math.max(0, log.length - 40)))
  let next = 0, buffer = '', ended = null
  const pending = new Map(), handlers = []
  // The last DevTools calls, printed when the run fails, so a stall names
  // its step (Windows CI 49708744343 stalled with no clue where).
  const trail = []
  const started = Date.now()
  const note = text => { trail.push(`${((Date.now() - started) / 1000).toFixed(1)} s ${text}`); if (trail.length > 16) trail.shift() }
  const explain = () => { if (trail.length) console.error('Last DevTools calls:\n  ' + trail.join('\n  ')); if (log.length) console.error('Application output:\n' + log.filter(Boolean).slice(-20).join('\n')) }
  // A call that can no longer be answered fails at once instead of waiting
  // for the deadline: the app exited, or the page crashed or went away.
  const failAll = reason => { ended ??= reason; for (const waiter of pending.values()) waiter.reject(Error(reason)); pending.clear() }
  const exited = new Promise(resolve => child.once('exit', (code, signal) => { failAll(`the application exited (${code ?? signal})`); resolve({code, signal}) }))
  const kill = () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
    else try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
  }
  // Past the deadline nothing may keep this process alive (the update
  // stand-in's server, a call that never returns): report, stop the app,
  // and exit with a failure.
  const deadline = setTimeout(() => {
    console.error('Smoke timed out')
    explain()
    kill()
    failAll('the smoke test timed out')
    process.exitCode = 1
    void releases.close()
    setTimeout(() => process.exit(1), 5000)
  }, DEADLINE)
  child.stdio[4].setEncoding('utf8')
  child.stdio[4].on('data', chunk => {
    buffer += chunk
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      const waiter = pending.get(message.id)
      if (waiter) { pending.delete(message.id); message.error ? waiter.reject(Error(message.error.message)) : waiter.resolve(message.result) }
      else for (const handler of handlers) handler(message)
    }
  })
  // Every call answers within CALL_MS or fails with its name.
  const CALL_MS = 30000
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (ended) return reject(Error(ended))
    const id = ++next
    note(method + (method === 'Runtime.evaluate' ? ' ' + String(params.expression).replace(/\s+/g, ' ').slice(0, 110) : ''))
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`DevTools ${method} got no answer in ${CALL_MS / 1000} s`)) }, CALL_MS)
    pending.set(id, {resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) }})
    child.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0')
  })
  try {
    const errors = [], requests = []
    // Windows Setup and AppImage first show the slate, which goes
    // once Soundstage opens: every page is attached and the main one found
    // by its address.
    let attached
    const sessions = new Set(), shown = new Set()
    handlers.push(({method, params, sessionId}) => {
      if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId)
      if (method === 'Inspector.targetCrashed' && sessionId === attached) failAll('the page crashed')
      if (method === 'Target.detachedFromTarget' && params.sessionId === attached) failAll('the page went away (detached)')
    })
    // A target attached with waitForDebuggerOnStart is paused: send the
    // enables and the resume together and only then wait for the answers.
    // Waiting for Runtime.enable before resuming left Windows CI 49745471366
    // with no answer in 30 s (the paused renderer never replied). A failed
    // call rejects firstPage instead of escaping as an uncaught exception,
    // so the failure trail is printed.
    const firstPage = new Promise((resolve, reject) => handlers.push(({method, params, sessionId}) => {
      if (method === 'Target.attachedToTarget') {
        const {sessionId: id, targetInfo, waitingForDebugger} = params
        const calls = []
        const page = targetInfo.type === 'page'
        if (page) {
          sessions.add(id)
          calls.push(send('Runtime.enable', {}, id), send('Network.enable', {}, id), send('Page.enable', {}, id))
        }
        if (waitingForDebugger) calls.push(send('Runtime.runIfWaitingForDebugger', {}, id))
        const done = Promise.all(calls)
        // The slate may go while it is being attached: not a failure.
        if (page) done.then(resolve, error => sleep(500).then(() => { if (sessions.has(id)) reject(error) }))
        else done.catch(() => { /* another target went away */ })
      } else if (sessions.has(sessionId)) {
        if (method === 'Runtime.exceptionThrown' || (method === 'Runtime.consoleAPICalled' && params.type === 'error')) errors.push(method)
        if (method === 'Network.requestWillBeSent' && !/^(file|data|blob|devtools|chrome|ssmedia):/.test(params.request.url)) requests.push(new URL(params.request.url).protocol)
      }
    }))
    // The window may load before this attaches; the net log covers startup.
    const version = await send('Browser.getVersion')
    await send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true})
    await Promise.race([firstPage, sleep(CALL_MS).then(() => { throw Error(ended ?? `no page attached in ${CALL_MS / 1000} s`) })])
    const evaluate = async expression => {
      const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, attached)
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    }
    // Within CALL_MS one of the pages is the main window, loaded. A page that
    // goes away or is being replaced meanwhile simply isn't it.
    const where = async id => {
      const probe = send('Runtime.evaluate', {expression: `location.pathname.split('/').pop() + ' ' + document.readyState`, returnByValue: true}, id)
      return Promise.race([probe.then(r => r.result.value, () => ''), sleep(2000).then(() => '')])
    }
    for (const end = Date.now() + CALL_MS; !attached; await sleep(100)) {
      for (const id of [...sessions]) {
        const at = await where(id)
        if (at) shown.add(at.split(' ')[0])
        if (at === 'index.html complete') attached = id
      }
      if (ended) throw Error(ended)
      if (!attached && Date.now() > end) throw Error(`the main page did not load (showing ${[...shown].join(', ') || 'nothing'})`)
    }
    const page = {
      eval: code => evaluate(typeof code === 'function' ? `(${code})()` : code),
      escape: async () => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27}, attached) },
      screenshot: async () => Buffer.from((await send('Page.captureScreenshot', {format: 'png'}, attached)).data, 'base64'),
      // Resolve on the new document's load event: never evaluate while the old one is torn down.
      reload: async () => {
        const loaded = new Promise(resolve => handlers.push(function onLoad({method, sessionId}) {
          if (method !== 'Page.loadEventFired' || sessionId !== attached) return
          handlers.splice(handlers.indexOf(onLoad), 1)
          resolve()
        }))
        await send('Page.reload', {}, attached)
        await loaded
      },
      onNewDocument: source => send('Page.addScriptToEvaluateOnNewDocument', {source}, attached),
    }
    const pkg = require('../package.json')
    expect.ok(version.userAgent.includes(`${pkg.productName}/${pkg.version}`) && version.userAgent.includes(`Electron/${pkg.devDependencies.electron}`), 'expected application build')
    const result = await exercise(page)
    check(result, [])
    // The overlay is off by default: the main window is the only page.
    const pages = (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').map(t => new URL(t.url).pathname.split('/').pop())
    expect.deepEqual(pages, ['index.html'], 'no overlay window on a fresh start')
    const join = await joinPrefs(page)
    checkJoin(join)
    // The automatic update check (by the slate before this page, or
    // 3 s after load in the other builds) reached only the stand-in, once; its connection is closed before the socket tables are read.
    await until(() => releases.hits.length > 0, 20000)
    await sleep(1000)
    const updates = {requests: [...releases.hits], settings: updatesFile(profile), staged: fs.existsSync(path.join(profile, 'pending-update'))}
    expect.deepEqual(updates, {requests: ['GET /releases'], settings: UPDATES_FRESH, staged: false}, 'updates on by default: one check, to the loopback stand-in only; only the first version recorded')
    const linux = process.platform === 'linux' ? linuxSandbox(child.pid) : null
    if (linux) checkLinux(linux)
    expect.deepEqual(requests, [], 'no network requests')
    expect.deepEqual(errors, [], 'no renderer errors')
    await send('Runtime.evaluate', {expression: 'setTimeout(() => window.close())'}, attached)
    const {code, signal} = await exited
    expect.ok(code === 0 && !signal, `application exited cleanly (${code ?? signal})`)
    expect.ok(fs.existsSync(path.join(profile, 'Local State')), 'the temporary profile was used')
    const network = netLogHosts(netFile)
    expect.deepEqual(network, [], 'no network activity in the net log')
    const storage = result.r.info.info.storage
    const files = scanProfile(profile, storage, [])
    const mediaStudio = mediaFiles(profile)
    expect.deepEqual(mediaStudio, {mediaCache: 0, edits: 0, serverClips: false}, 'fresh profile: no media-cache file, no project, no clip-sharing record')
    // Start at sign-in default: what this run left in the OS and its marker.
    let marker = null
    try { marker = JSON.parse(fs.readFileSync(path.join(profile, 'startup.json'), 'utf8')) } catch { /* none */ }
    let startup
    if (process.platform === 'win32') {
      const after = windowsRunValue()
      startup = {installed, before: runBefore !== null, after: after !== null, marker: marker?.settled ?? null}
      if (installed) {
        expect.ok(after !== null && after.toLowerCase().includes(path.resolve(executable).toLowerCase()) && !after.includes('--background'), `installed: Run value Soundstage opens this Soundstage.exe with its window (${after})`)
        expect.equal(marker?.settled, runBefore === null ? 'default' : 'existing', 'installed: startup default settled once (added now, or an existing entry kept)')
      } else {
        expect.equal(after, runBefore, 'not installed: Run value untouched')
        expect.equal(marker, null, 'not installed: no startup default marker')
      }
      if (runBefore === null && after !== null) removeWindowsRunValue()
    } else {
      const file = path.join(linuxConfig, 'autostart', 'soundstage-ts6.desktop')
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
      startup = {installed, file: text !== null, marker: marker?.settled ?? null}
      if (installed) {
        expect.ok(text !== null && /^Exec=\/usr\/bin\/soundstage-ts6$/m.test(text) && /^X-GNOME-Autostart-enabled=true$/m.test(text), 'installed .deb: autostart entry opens /usr/bin/soundstage-ts6 with its window')
        expect.equal(marker?.settled, 'default', 'installed .deb: startup default settled once')
      } else {
        expect.equal(text, null, 'not installed: no autostart entry')
        expect.equal(marker, null, 'not installed: no startup default marker')
      }
    }
    return report('packaged', {storage, pages, network, linux, files, mediaStudio, updates: {...updates, updaterWindow: shown.has('update-splash.html')}, startup, checks: result.r, join})
  } catch (error) {
    kill()
    explain()
    throw error
  } finally {
    clearTimeout(deadline)
    await exited
    await releases.close()
    remove(profile)
  }
}

if (evidence) fs.mkdirSync(evidence, {recursive: true})
if (process.versions.electron && process.type === 'browser') {
  const {app} = require('electron')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'soundstage-smoke-'))
  const finish = code => { remove(profile); app.exit(code) }
  inProcess(profile).then(passed => finish(passed ? 0 : 1), error => { console.error(error); finish(1) })
} else {
  const app = option('app')
  if (!app) throw Error('Usage: node scripts/smoke.cjs --app=<Soundstage executable>, or npx electron scripts/smoke.cjs')
  // A failure until proven otherwise: a run that stops early never passes.
  process.exitCode = 1
  external(path.resolve(app)).then(passed => { process.exitCode = passed ? 0 : 1 }, error => { console.error(error); process.exitCode = 1 })
}
