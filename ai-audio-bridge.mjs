// The AI voice audio bridge (main side). Main has no WebCodecs, so Opus is
// coded in a hidden, sandboxed, offline BrowserWindow (ui/ai-audio.html with
// ui/ai-audio.js as its preload) over a MessageChannelMain port.
//  - Created lazily when the first voice agent is summoned, destroyed when
//    the last one leaves (and with the main window): a fresh profile and a
//    text-only agent never create it.
//  - Its own in-memory partition: every non-file request is cancelled, every
//    permission refused, navigation and new windows blocked.
//  - It sees audio only: never keys, provider URLs or text.
import {BrowserWindow, MessageChannelMain, session} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const PAGE = pathToFileURL(join(import.meta.dirname, 'ui/ai-audio.html')).href
const PARTITION = 'ai-audio'
let hardened = false, refused = 0

function harden() {
  if (hardened) return session.fromPartition(PARTITION)
  const s = session.fromPartition(PARTITION)
  s.webRequest.onBeforeRequest((details, done) => { const cancel = details.url !== PAGE; if (cancel) refused++; done({cancel}) })
  s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  s.setPermissionCheckHandler(() => false)
  s.setDevicePermissionHandler?.(() => false)
  s.setSpellCheckerLanguages([])
  hardened = true
  return s
}

// onCrash(reason): the window went away unexpectedly (renderer crash/kill).
export function createAudioBridge({onCrash, owner}) {
  let win = null, port = null, opening = null
  const agents = new Map()   // agentId -> {onPcm, onOpus, onEnded, gen}
  const ready = new Map()

  function deliver({data: m}) {
    if (m?.k === 'ready' || m?.k === 'pong') { ready.get('ready')?.(m); return }
    if (m?.k === 'cfgd') { ready.get(m.agent)?.(); return }
    const a = agents.get(m?.agent)
    if (!a) return
    if (m.k === 'pcm' && m.pcm instanceof Int16Array) a.onPcm(m.key, m.pcm, m.rms, m.seq)
    else if (m.k === 'opus' && m.frame instanceof Uint8Array && m.gen === a.gen) a.onOpus(m.frame, Number(m.rms) || 0)
    else if (m.k === 'pcm48' && m.pcm instanceof Float32Array && m.gen === a.gen) a.onLocal?.(m.pcm, Number(m.rms) || 0)
    else if (m.k === 'ended' && m.gen === a.gen) a.onEnded()
    else if (m.k === 'error') a.onError?.(m.what)
  }
  let closing = null
  async function open() {
    if (win && !win.isDestroyed() && port) return
    if (opening) return opening
    opening = (async () => {
      const s = harden()
      // A window destroyed a moment ago may still own the renderer process
      // the new one would reuse: wait for it to be gone first (bounded).
      if (closing) await Promise.race([closing, new Promise(r => setTimeout(r, 2000))])
      // One retry with a fresh window if the page fails to load.
      for (let attempt = 0; ; attempt++) {
        try { await load(s); return } catch (error) {
          if (attempt >= 1) throw error
          drop()
          await new Promise(r => setTimeout(r, 250))
        }
      }
    })()
    try { await opening } catch (error) { teardown(); throw error } finally { opening = null }
  }
  async function load(s) {
    {
      const w = win = new BrowserWindow({show: false, width: 64, height: 64, skipTaskbar: true, focusable: false, paintWhenInitiallyHidden: false, title: 'Soundstage AI audio',
        webPreferences: {session: s, preload: join(import.meta.dirname, 'ui/ai-audio.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, webgl: false, images: false}})
      w.webContents.setWindowOpenHandler(() => ({action: 'deny'}))
      for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) w.webContents.on(name, e => e.preventDefault())
      w.webContents.on('render-process-gone', (_e, details) => {
        if (win !== w) return
        teardown()
        onCrash?.(details?.reason ?? 'gone')
      })
      w.on('closed', () => { if (win === w) { const had = agents.size > 0; teardown(); if (had) onCrash?.('closed') } })
      await w.loadURL(PAGE)
      const {port1, port2} = new MessageChannelMain()
      port1.on('message', deliver)
      port1.start()
      const hello = new Promise((resolve, reject) => { ready.set('ready', resolve); setTimeout(() => reject(Error('Audio engine did not start')), 8000) })
      w.webContents.postMessage('ai-audio-port', null, [port2])
      const answer = await hello
      ready.delete('ready')
      if (!answer?.webcodecs) throw Error('Audio engine has no codec')
      port = port1
    }
  }
  // Destroys the window (and its port) and remembers when it is really gone.
  function drop() {
    const w = win
    win = null
    try { port?.close() } catch {}
    port = null
    if (w && !w.isDestroyed()) {
      closing = new Promise(resolve => { w.once('closed', resolve); w.webContents.once('destroyed', resolve) })
      w.destroy()
    }
  }
  function teardown() {
    drop()
    agents.clear()
    for (const resolve of ready.values()) try { resolve() } catch {}
    ready.clear()
  }
  const send = m => { try { port?.postMessage(m) } catch {} }

  return {
    get open() { return !!win && !win.isDestroyed() },
    get webContentsId() { return win && !win.isDestroyed() ? win.webContents.id : null },
    // An agent's audio path: rateIn = what the provider wants from speakers,
    // rateOut = its usual output rate (each speak() chunk may carry its own).
    // local: the agent speaks on this PC only, so its speech comes back as
    // 48 kHz PCM frames (onLocal) instead of Opus (onOpus): no transcode.
    async attach(agentId, {rateIn, rateOut, local = false, onPcm, onOpus, onLocal, onEnded, onError}) {
      await open()
      const a = {onPcm, onOpus, onLocal, onEnded, onError, gen: 0}
      agents.set(agentId, a)
      const done = new Promise(resolve => ready.set(agentId, resolve))
      send({k: 'cfg', agent: agentId, rateIn, rateOut, local: !!local})
      await Promise.race([done, new Promise(r => setTimeout(r, 3000))])
      ready.delete(agentId)
      return {
        feed: (key, seq, data) => send({k: 'dec', agent: agentId, key, seq, data}),
        forget: key => send({k: 'drop', agent: agentId, key}),
        // A view into a bigger buffer (a clip's subarray) is copied tight:
        // structured clone would otherwise send the whole buffer each time.
        speak: (pcm, rate) => send({k: 'enc', agent: agentId, pcm: pcm.byteOffset || pcm.byteLength !== pcm.buffer.byteLength ? pcm.slice() : pcm, rate, gen: a.gen}),
        local: on => send({k: 'local', agent: agentId, local: !!on}),
        finish: () => send({k: 'end', agent: agentId, gen: a.gen}),
        flush: () => { a.gen++; send({k: 'flush', agent: agentId, gen: a.gen}) },
        rates: (rIn, rOut) => send({k: 'rates', agent: agentId, rateIn: rIn, rateOut: rOut}),
        detach: () => { agents.delete(agentId); send({k: 'close', agent: agentId}); if (!agents.size && !opening) teardown() },
      }
    },
    // Opens the engine (and proves WebCodecs works) without attaching an agent.
    ensure: open,
    close: teardown,
    // Lab/diagnostics: round trip to the engine (no audio).
    async ping() { if (!port) return null; const t = performance.now(); const p = new Promise(r => ready.set('ready', r)); send({k: 'ping', t}); const m = await Promise.race([p, new Promise(r => setTimeout(r, 2000))]); ready.delete('ready'); return m ? {ms: performance.now() - t, webcodecs: m.webcodecs} : null },
    // Requests the engine's partition refused (must stay 0: it fetches nothing).
    get refused() { return refused },
    owner,
  }
}
