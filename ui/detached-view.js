import { createTheater } from './theater.js'

function start() {
  const host = window.opener
  window.opener = null
  if (!host || host.location.href !== new URL('./index.html', location.href).href) return window.close()

  const sources = new Map()
  const theater = createTheater(document.querySelector('main'), {
    onTeardown(id, reason) {
      if (reason !== 'ended') return
      sources.delete(id)
      if (!sources.size) window.close()
    },
    // Snapshots are encoded here at the stream's native size and saved or
    // copied through the main window, which owns the only bridge; the main
    // process accepts them only after a genuine press on this Snapshot button.
    onSnapshot(op, png, streamer) {
      const save = host.closed ? undefined : host.stage?.snapshot
      if (typeof save !== 'function') return op === 'arm' ? undefined : Promise.resolve({ error: 'Soundstage is not available.' })
      return save(op, png, streamer)
    }
  })
  // Keep on top and full screen are window states the main process applies on
  // genuine input; this page only renders them. Reattach just closes the view.
  document.querySelector('.ss-reattach').addEventListener('click', () => window.close())
  window.addEventListener('pagehide', () => theater.destroy(), { once: true })

  function render(feeds, spotlightId) {
    for (const id of sources.keys()) {
      if (feeds.some(feed => feed.id === id)) continue
      sources.delete(id)
      theater.removeStream(id)
    }
    for (const { id, name, track } of feeds) {
      // Borrow the original track, never clone it or attach its audio. Build
      // the video-only container in this realm for createTheater's type check.
      let stream = sources.get(id)
      if (stream?.getVideoTracks()[0] !== track) {
        stream = new MediaStream([track])
        sources.set(id, stream)
      }
      theater.addStream({ id, name, stream, muted: true })
    }
    // undefined keeps this window's own spotlight (chosen subsets after opening).
    if (spotlightId !== undefined) theater.setSpotlight(spotlightId)
    document.title = `${feeds.length === 1 ? feeds[0].name : 'Theater'} — Soundstage`
  }

  // Same-origin DOM handoff only; neither IPC nor a message listener.
  host.dispatchEvent(new CustomEvent('soundstage-viewer', { detail: { child: window, render } }))
}

start()
