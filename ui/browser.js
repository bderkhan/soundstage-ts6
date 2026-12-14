const wall = document.querySelector('main')
const statusLine = document.querySelector('[role=status]')
const count = document.querySelector('#count')
const tools = document.querySelector('#tools')
const end = document.querySelector('#end')
const gridButton = document.querySelector('#grid')
const infoButton = document.querySelector('#info')
const fullButton = document.querySelector('#full')
const session = new AbortController()
const tiles = new Map()
const svgNS = 'http://www.w3.org/2000/svg'
let spotlight = null

// Same reduction as the desktop app; names are only ever set as text.
const clean = (value, slot) => [...String(value).normalize('NFC')
  .replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, ' ').replace(/\s+/gu, ' ').trim()]
  .slice(0, 60).join('') || `Stream ${slot + 1}`

function icon(path) {
  const svg = document.createElementNS(svgNS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(svgNS, 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}
const expand = 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5', shrink = 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5'

// Grid: columns that give every 16:9 picture the most room. Spotlight: the
// chosen picture fills the wall, the others form a strip beside it (wide
// windows) or below it (narrow ones).
function fit() {
  const n = tiles.size
  if (!n) return
  const list = [...tiles.values()]
  if (spotlight !== null && !tiles.has(spotlight)) spotlight = null
  const lead = n > 1 ? tiles.get(spotlight) : undefined
  for (const tile of list) {
    tile.node.style.gridRow = tile.node.style.gridColumn = ''
    tile.node.classList.toggle('lead', tile === lead)
  }
  if (lead) {
    const others = n - 1, side = wall.clientWidth >= wall.clientHeight * 1.25
    wall.dataset.layout = side ? 'side' : 'below'
    if (side) {
      const strip = Math.round(Math.min(Math.max(wall.clientWidth * 0.2, 132), 300))
      wall.style.gridTemplateColumns = `minmax(0, 1fr) ${strip}px`
      wall.style.gridTemplateRows = `repeat(${others}, minmax(0, 1fr))`
      lead.node.style.gridColumn = '1'
      lead.node.style.gridRow = `1 / span ${others}`
    } else {
      const strip = Math.round(Math.min(Math.max(wall.clientHeight * 0.22, 84), 200))
      wall.style.gridTemplateColumns = `repeat(${others}, minmax(0, 1fr))`
      wall.style.gridTemplateRows = `minmax(0, 1fr) ${strip}px`
      lead.node.style.gridColumn = `1 / span ${others}`
      lead.node.style.gridRow = '1'
    }
  } else {
    let columns = 1, best = 0
    for (let c = 1; c <= n; c++) {
      const size = Math.min(wall.clientWidth / c, wall.clientHeight / Math.ceil(n / c) * 16 / 9)
      if (size >= best) { best = size; columns = c }
    }
    wall.dataset.layout = 'grid'
    wall.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`
    wall.style.gridTemplateRows = ''
  }
  list.forEach((tile, i) => tile.number(i + 1, tile === lead))
  gridButton.hidden = !lead
  // The title keeps the full status readable if a very narrow window clips it.
  count.textContent = count.title = lead ? `Spotlight · ${n} streams` : n === 1 ? '1 stream' : `${n} streams`
}
window.addEventListener('resize', fit)

function spot(slot) {
  if (session.signal.aborted) return
  spotlight = slot
  fit()
}

// Optional readout, off by default. Size is that of the last frame drawn
// here; the rate counts animation frames in which a newly decoded frame
// reached the canvas (draws the page never presented are not counted),
// over the last 2 s. Never the sender's target. Nothing runs while it is
// off or the tab is hidden.
const RECENT = 2000, TICK = 1000
let info = false, measuring = false, loop = 0, ticker = 0
function rate(samples, now) {
  const windowStart = now - RECENT
  let base = 0
  while (2 * (base + 1) < samples.length && samples[2 * (base + 1)] <= windowStart) base++
  if (base) samples.splice(0, 2 * base)
  const n = samples.length / 2
  if (!n) return null
  const lastAt = samples[2 * n - 2], last = samples[2 * n - 1]
  if (n < 2) return {fps: null, lastAt, interval: null}
  let startAt = samples[0], endAt = lastAt
  const frames = last - samples[1]
  if (n >= 3) {
    const cadence = last > samples[3] ? (lastAt - samples[2]) / (last - samples[3]) : Infinity
    if (startAt <= windowStart && samples[2] - startAt > 2 * cadence) startAt = windowStart
    if (now - lastAt > 2 * cadence) endAt = now
  }
  const span = endAt - startAt
  if (span < 500 || frames < 2) return {fps: null, lastAt, interval: null}
  return {fps: frames * 1000 / span, lastAt, interval: span / frames}
}
const format = fps => fps >= 10 ? String(Math.round(fps)) : fps.toFixed(1)
function sample(now) {
  loop = requestAnimationFrame(sample)
  for (const tile of tiles.values()) {
    if (!tile.meter.fresh) continue
    tile.meter.fresh = false
    tile.meter.samples.push(now, ++tile.meter.presented)
    if (tile.meter.samples.length > 1200) tile.meter.samples.splice(0, tile.meter.samples.length - 1200)
  }
}
function render() {
  if (!measuring) return
  const now = performance.now()
  for (const tile of tiles.values()) {
    const {canvas, stats, meter} = tile
    const size = meter.presented ? `${canvas.width}×${canvas.height}` : ''
    const measured = rate(meter.samples, now)
    const quiet = measured ? now - measured.lastAt : null
    let state = 'measured', detail
    if (quiet !== null && quiet > Math.max(1500, 2.5 * (measured.interval ?? 0))) {
      state = 'stalled'
      detail = `No new frames ${Math.floor(quiet / 1000)}\u00a0s`
    } else if (measured?.fps) detail = `${format(measured.fps)}\u00a0fps`
    else { state = 'measuring'; detail = size ? 'Measuring…' : 'Waiting for first frame' }
    const text = [size, detail].filter(Boolean).join('\u00a0· ')
    if (stats.textContent !== text) stats.textContent = text
    if (stats.dataset.state !== state) stats.dataset.state = state
  }
}
function settle() {
  const want = info && !session.signal.aborted && document.visibilityState === 'visible'
  if (want === measuring) return
  measuring = want
  for (const tile of tiles.values()) tile.meter = {fresh: false, presented: 0, samples: []}
  if (want) {
    loop = requestAnimationFrame(sample)
    ticker = setInterval(render, TICK)
    render()
  } else {
    cancelAnimationFrame(loop)
    clearInterval(ticker)
    loop = ticker = 0
  }
}
document.addEventListener('visibilitychange', settle)
function setInfo(on) {
  info = on && !session.signal.aborted
  infoButton.setAttribute('aria-pressed', String(info))
  for (const tile of tiles.values()) {
    tile.stats.hidden = !info
    if (!info) { tile.stats.textContent = ''; delete tile.stats.dataset.state }
  }
  settle()
}
infoButton.onclick = () => setInfo(!info)

function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen().catch(() => {})
  if (!session.signal.aborted) document.documentElement.requestFullscreen({navigationUI: 'hide'}).catch(() => {})
}
function fullState() {
  const on = Boolean(document.fullscreenElement)
  fullButton.setAttribute('aria-pressed', String(on))
  fullButton.title = on ? 'Exit full screen (F)' : 'Full screen (F)'
  fullButton.querySelector('span').textContent = on ? 'Exit full screen' : 'Full screen'
  fullButton.querySelector('svg').replaceWith(icon(on ? shrink : expand))
  document.documentElement.toggleAttribute('data-fullscreen', on)
}
document.addEventListener('fullscreenchange', fullState)
fullButton.hidden = !document.fullscreenEnabled
fullButton.onclick = toggleFullscreen
gridButton.onclick = () => spot(null)

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !tiles.size) return
  const key = event.key
  if (/^[1-9]$/.test(key)) {
    const tile = [...tiles.values()][key - 1]
    if (tile) spot(tile.slot)
  } else if (key === '0' || (key === 'Escape' && spotlight !== null)) spot(null)
  else if (key === 'f' || key === 'F') { if (!event.repeat) toggleFullscreen() }
  else if (key === 'i' || key === 'I') { if (!event.repeat) setInfo(!info) }
  else return
  event.preventDefault()
})

function finish(text = 'View ended. Open a new view from Soundstage to reconnect.') {
  if (session.signal.aborted) return
  session.abort()
  setInfo(false)
  for (const tile of tiles.values()) tile.close()
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  tools.hidden = true
  count.textContent = count.title = 'Local viewer'
  statusLine.hidden = false
  statusLine.textContent = text
}
end.onclick = () => finish()
window.addEventListener('pagehide', () => finish(), {once: true})

function add(slot, name) {
  const node = document.createElement('figure')
  node.className = 'tile'
  node.setAttribute('aria-label', name)
  const canvas = document.createElement('canvas')
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', name)
  const caption = document.createElement('figcaption')
  const number = document.createElement('kbd')
  const label = document.createElement('bdi')
  label.textContent = caption.title = name
  caption.append(number, label)
  const focus = document.createElement('button')
  focus.type = 'button'
  focus.className = 'spot'
  const stats = document.createElement('span')
  stats.className = 'stats'
  stats.hidden = !info
  stats.title = 'Size and frame rate of the frames decoded and drawn in this tab'
  node.append(canvas, caption, focus, stats)
  const context = canvas.getContext('2d', {alpha: false})
  const tile = {slot, node, canvas, stats, meter: {fresh: false, presented: 0, samples: []}}
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth
          canvas.height = frame.displayHeight
        }
        context.drawImage(frame, 0, 0)
        if (measuring) tile.meter.fresh = true
      } finally { frame.close() }
    },
    error: () => finish('Video decoding stopped. Reopen the view in a compatible browser.')
  })
  decoder.configure({codec: 'vp8', optimizeForLatency: true})
  let shownAs
  tile.number = (n, lead) => {
    const as = `${n} ${lead}`
    if (as === shownAs) return
    shownAs = as
    number.textContent = n <= 9 ? String(n) : ''
    number.hidden = n > 9
    focus.setAttribute('aria-pressed', String(lead))
    focus.setAttribute('aria-label', lead ? `Back to grid from ${name}` : `Spotlight ${name}`)
    focus.title = lead ? 'Back to grid (0)' : n <= 9 ? `Spotlight (${n})` : 'Spotlight'
    focus.replaceChildren(icon(lead ? shrink : expand))
  }
  focus.onclick = () => spot(spotlight === slot && tiles.size > 1 ? null : slot)
  tile.decoder = decoder
  tile.close = () => {
    tiles.delete(slot)
    if (decoder.state !== 'closed') decoder.close()
    node.remove()
  }
  wall.append(node)
  tiles.set(slot, tile)
}

async function connect() {
  let ticket = location.hash.slice(1)
  history.replaceState(null, '', '/')
  if (!/^[\w-]{43}$/.test(ticket)) return finish()
  if (!window.VideoDecoder) return finish('This viewer needs WebCodecs. Try Chrome or Edge.')
  const response = fetch('/view', {method: 'POST', headers: {'X-View': ticket},
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal: session.signal})
  ticket = ''
  const result = await response
  if (!result.ok || session.signal.aborted) return finish()
  const reader = result.body.getReader()
  let buffer = new Uint8Array()
  // HTTP chunks need not line up with a header or a compressed frame.
  async function read(size) {
    const bytes = new Uint8Array(size)
    let offset = 0
    while (offset < size) {
      if (!buffer.length) {
        const {value, done} = await reader.read()
        if (done || session.signal.aborted) throw Error('Closed')
        buffer = value
      }
      const n = Math.min(buffer.length, size - offset)
      bytes.set(buffer.subarray(0, n), offset)
      buffer = buffer.subarray(n)
      offset += n
    }
    return bytes
  }
  const [total] = await read(1)
  if (!total) return finish()
  const names = new TextDecoder()
  for (let slot = 0; slot < total; slot++) {
    const [length] = await read(1)
    add(slot, clean(names.decode(await read(length)), slot))
  }
  statusLine.hidden = true
  tools.hidden = false
  fit()
  while (!session.signal.aborted) {
    const size = new DataView((await read(4)).buffer).getUint32(0)
    if (!size) continue
    if (size < 2 || size > 8 * 1024 * 1024 + 2) return finish()
    const packet = await read(size)
    const tile = tiles.get(packet[0])
    if (!tile) return finish()
    if (!packet[1]) {
      tile.close()
      fit()
      continue
    }
    const {decoder} = tile
    if (decoder.decodeQueueSize > 10) {
      await new Promise(resolve => decoder.addEventListener('dequeue', resolve, {once: true}))
      if (session.signal.aborted) return
    }
    decoder.decode(new EncodedVideoChunk({type: packet[1] === 1 ? 'key' : 'delta',
      timestamp: Math.round(performance.now() * 1000), data: packet.subarray(2)}))
  }
}
connect().catch(() => finish())
