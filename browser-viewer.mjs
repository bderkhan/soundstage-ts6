import {dialog, ipcMain, shell} from 'electron'
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'

const loopback = '127.0.0.1'
const digest = value => createHash('sha256').update(value).digest()
const assets = new Map([
  ['/', 'text/html', 'browser.html'], ['/browser.js', 'text/javascript', 'browser.js'],
  ['/browser.css', 'text/css', 'browser.css']
].map(([route, type, file]) => [route, {type, data: readFileSync(new URL(`./ui/${file}`, import.meta.url))}]))
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), display-capture=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'"
}

// Display names come from remote publishers. Only one line of plain text
// (no controls, bidi overrides or separators, at most 60 code points, so at
// most 240 UTF-8 bytes) reaches the browser, which sets it as text only.
const nameLimit = 60
function cleanName(value, slot) {
  const text = typeof value === 'string' ? value.normalize('NFC')
    .replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, ' ').replace(/\s+/gu, ' ').trim() : ''
  const chars = [...text]
  return (chars.length > nameLimit ? chars.slice(0, nameLimit - 1).join('').trimEnd() + '…' : text) || `Stream ${slot + 1}`
}
// Stream preamble, sent only after the ticket is accepted: stream count,
// then per slot a one-byte length and the UTF-8 name.
function preamble(names) {
  const parts = names.map(name => Buffer.from(name, 'utf8'))
  return Buffer.concat([Buffer.from([names.length]), ...parts.flatMap(p => [Buffer.from([p.length]), p])])
}

// One short-lived listener per consent. The browser gets a single response,
// never a command channel, SDP, server address, peer identity or audio track.
function createView(names, dispose) {
  const count = names.length
  const server = createServer({headersTimeout: 5000, requestTimeout: 5000}, serve)
  const ready = Promise.withResolvers(), closed = Promise.withResolvers()
  const lifetime = new AbortController()
  const sources = new Set()
  let host, hash, stream, timer, heartbeat, done = false
  server.maxConnections = 12
  server.on('error', () => close('failed'))

  function close(reason = 'closed') {
    if (done) return
    done = true
    lifetime.abort()
    hash = undefined
    clearTimeout(timer)
    clearInterval(heartbeat)
    server.close()
    server.closeAllConnections()
    stream?.destroy()
    dispose()
    ready.resolve(reason)
    closed.resolve(reason)
  }

  function serve(req, res) {
    const h = req.headers
    const origin = `http://${host}`
    const deny = () => res.writeHead(403, {...headers, Connection: 'close'}).end()
    if (done || stream || !hash || req.socket.remoteAddress !== loopback || h.host !== host ||
        req.headersDistinct.host?.length !== 1 || (h.origin !== undefined && h.origin !== origin) ||
        (h['sec-fetch-site'] !== 'none' && h['sec-fetch-site'] !== 'same-origin')) return deny()
    const asset = assets.get(req.url)
    if (req.method === 'GET' && asset) {
      if (req.url === '/' && h['sec-fetch-dest'] !== 'document') return deny()
      return res.writeHead(200, {...headers, 'Content-Type': `${asset.type}; charset=utf-8`}).end(asset.data)
    }
    if (req.method !== 'POST' || req.url !== '/view' || h.origin !== origin ||
        req.headersDistinct.origin?.length !== 1 || h['sec-fetch-site'] !== 'same-origin' ||
        h['content-length'] !== '0' || !timingSafeEqual(hash, digest(h['x-view'] ?? ''))) return deny()

    // Consume synchronously, before sending even the first byte. Closing the
    // listener still lets this response drain; reject pipelined requests too.
    hash = undefined
    stream = res
    clearTimeout(timer)
    server.close()
    res.on('close', () => close())
    res.on('error', () => close())
    res.setTimeout(15000, () => close())
    res.writeHead(200, {...headers, 'Content-Type': 'application/octet-stream', Connection: 'close'})
    res.write(preamble(names))
    heartbeat = setInterval(() => {
      if (!res.writableNeedDrain) res.write(Buffer.alloc(4))
    }, 3000)
    ready.resolve('live')
  }

  function start() {
    for (let slot = 0; slot < count; slot++) sources.add(slot)
    timer = setTimeout(() => close('failed'), 30000)
    server.listen(0, loopback, () => {
      if (done) return server.close()
      host = `${loopback}:${server.address().port}`
      // Fragments never enter HTTP request URLs. Keep only the digest here.
      const ticket = randomBytes(32).toString('base64url')
      hash = digest(ticket)
      shell.openExternal(`http://${host}/#${ticket}`).catch(() => close('failed'))
    })
    return ready.promise
  }

  // Big-endian length followed by slot, kind (0 deleted, 1 key, 2 delta)
  // and VP8 data. A zero-length packet is a keepalive for static pictures.
  async function send(slot, kind, data) {
    if (done || !stream || !sources.has(slot)) return false
    if (![0, 1, 2].includes(kind)) return close('failed')
    if (kind === 0) sources.delete(slot)
    else if (!(data instanceof Uint8Array) || !data.length || data.length > 8 * 1024 * 1024) return close('failed')
    const size = kind ? data.length : 0
    const packet = Buffer.allocUnsafe(6 + size)
    packet.writeUInt32BE(2 + size)
    packet[4] = slot
    packet[5] = kind
    if (size) packet.set(data, 6)
    if (!stream.write(packet)) {
      try { await once(stream, 'drain', {signal: lifetime.signal}) }
      catch { close('failed') }
    }
    if (!sources.size) close()
    return !done
  }
  return {start, close, send, closed: closed.promise}
}

export function installBrowserViewer({win, trusted, isLive}) {
  const views = new Map()
  let asking = false
  function reset() {
    for (const view of views.values()) view.close()
  }
  ipcMain.handle('browser-viewer', async (event, op, id, slot, kind, data) => {
    if (!trusted(event) || typeof id !== 'string' || id.length !== 36) return false
    const current = views.get(id)
    if (op === 'close') return current?.close()
    if (!isLive()) return false
    if (op === 'wait') return current?.closed ?? 'closed'
    if (op === 'send') return current?.send(slot, kind, data) ?? false
    const count = slot
    if (op !== 'open' || current || asking || !Number.isSafeInteger(count) || count < 1) return false
    if (data !== undefined && (!Array.isArray(data) || data.length !== count)) return false
    if (count > 255) return 'limit'
    const names = Array.from({length: count}, (_, i) => cleanName(data?.[i], i))
    const view = createView(names, () => views.delete(id))
    views.set(id, view)
    let opening = false
    asking = true
    try {
      const {response} = await dialog.showMessageBox(win, {
        type: 'question', title: 'Soundstage', defaultId: 0, cancelId: 0, noLink: true,
        message: count === 1 ? 'Pop out this stream?' : `Pop out these ${count} streams?`,
        detail: 'Browser opens a one-time, video-only view on this computer. Only the selected streams are included. Audio stays in Soundstage. Close the tab or leave the call to end the view.' +
          (count <= 9 ? `\n\n${names.join('\n')}` : ''),
        buttons: ['Cancel', 'Desktop window', 'Open in browser once']
      })
      if (views.get(id) !== view || !trusted(event) || !isLive()) return 'closed'
      if (response !== 2) return response === 1 ? 'native' : 'closed'
      if (views.size > 8) return 'limit'
      opening = true
      return view.start()
    } finally {
      asking = false
      if (!opening) view.close()
    }
  })
  win.once('closed', () => {
    reset()
    ipcMain.removeHandler('browser-viewer')
  })
  return {reset}
}
