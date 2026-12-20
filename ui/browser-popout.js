// Unlike a second RTCPeerConnection, this path never gathers LAN candidates.
// The engine owns the original tracks. Only read video; don't clone or stop it.
async function relay(track, send, signal, fail) {
  const reader = new MediaStreamTrackProcessor({track, maxBufferSize: 1}).readable.getReader()
  let pending = 0, width, height, nextKey = 0, last = -Infinity
  const encoder = new VideoEncoder({
    error: fail,
    async output(chunk) {
      if (signal.aborted) return
      const bytes = new Uint8Array(chunk.byteLength)
      chunk.copyTo(bytes)
      pending++
      try {
        // The wait operation owns end-of-view notification, including a
        // tab closed while its final packet was still crossing IPC.
        await send(chunk.type === 'key' ? 1 : 2, bytes)
      } catch { fail() }
      finally { pending-- }
    }
  })
  function release() {
    reader.cancel().catch(() => {})
    if (encoder.state !== 'closed') encoder.close()
  }
  signal.addEventListener('abort', release, {once: true})
  try {
    while (!signal.aborted) {
      const {done, value: frame} = await reader.read()
      if (done) break
      try {
        const now = performance.now()
        if (signal.aborted || pending >= 2 || encoder.encodeQueueSize >= 2 || now - last < 30) continue
        last = now
        if (frame.displayWidth !== width || frame.displayHeight !== height) {
          width = frame.displayWidth
          height = frame.displayHeight
          const scale = Math.min(1, 1920 / width, 1080 / height)
          encoder.configure({codec: 'vp8', width: Math.ceil(width * scale), height: Math.ceil(height * scale),
            latencyMode: 'realtime', bitrate: 4_000_000, framerate: 30})
          nextKey = 0
        }
        const keyFrame = now >= nextKey
        encoder.encode(frame, {keyFrame})
        if (keyFrame) nextKey = now + 2000
      } finally { frame.close() }
    }
  } finally {
    signal.removeEventListener('abort', release)
    if (!signal.aborted) release()
  }
}

// Same selection contract as createDetached. Never add new or replacement
// tracks to an approved grid; another selection requires a fresh decision.
// A chosen subset is checked again after consent, before either view opens.
export function createBrowserPopout(detached, warn) {
  const views = new Set()
  const request = window.stage.browserViewer
  const rejected = 'A chosen stream ended or changed, so nothing opened. Choose streams again.'

  async function open(id, selection) {
    const key = crypto.randomUUID()
    const subset = id?.tracks instanceof Map ? id : null
    const feeds = selection.streams.map(({id, name, stream}, slot) => ({
      id, slot, name: typeof name === 'string' ? name : '',
      track: subset?.tracks.get(id) ?? stream.getVideoTracks().find(t => t.readyState === 'live'),
      life: new AbortController()
    }))
    const changed = () => subset && feeds.some(f => !f.track || !subset.current(f.id, f.track))
    const view = {feeds, close, remove, get live() { return live }}
    let live = false, dropped = false
    views.add(view)

    function close() {
      if (!views.delete(view)) return
      for (const feed of feeds) feed.life.abort()
      request('close', key).catch(() => {})
    }
    function fail() {
      if (!views.has(view)) return
      close()
      warn('Browser video unavailable. Try opening the view again.')
    }
    function remove(feed) {
      if (feed.life.signal.aborted) return
      feed.life.abort()
      dropped ||= !live
      if (!live || feeds.every(f => f.life.signal.aborted)) return close()
      request('send', key, feed.slot, 0).catch(fail)
    }
    for (const feed of feeds) {
      feed.track?.addEventListener('ended', () => remove(feed), {signal: feed.life.signal})
    }
    try {
      // Names as shown in the theater; the main process reduces them to plain text.
      const result = await request('open', key, feeds.length, undefined, feeds.map(f => f.name))
      if (!views.has(view) || result === 'closed') return void (subset && dropped && warn(rejected))
      if (result === 'native') return changed() ? warn(rejected) : detached.open(id, selection)
      if (result === 'limit') return warn('Close a browser view before opening another.')
      if (changed()) return warn(rejected)
      if (result !== 'live' || feeds.some(f => f.track?.readyState !== 'live')) return fail()
      live = true
      for (const feed of feeds) {
        const send = (kind, bytes) => request('send', key, feed.slot, kind, bytes)
        relay(feed.track, send, feed.life.signal, fail).then(() => remove(feed), fail)
      }
      if (await request('wait', key) === 'failed') fail()
    } catch { fail() }
    finally { close() }
  }

  function sync({streams}) {
    for (const view of views) {
      for (const feed of view.feeds) {
        const current = streams.find(s => s.id === feed.id)
        if (!current?.stream.getVideoTracks().includes(feed.track)) view.remove(feed)
      }
    }
  }
  function reset() {
    for (const view of views) view.close()
  }
  return {open, sync, reset, get count() { return [...views].filter(view => view.live).length }}
}
