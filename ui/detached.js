// The main process marks this page where a pop-out cannot be kept on top
// (Wayland) and then allows only the ?pin=off viewer, which shows the pin
// disabled from its first frame.
const viewerURL = () => new URL(document.documentElement.hasAttribute('data-popout-nopin')
  ? './detached.html?pin=off' : './detached.html', import.meta.url).href

// One native window per stream ID, null for the whole theater, or a chosen
// subset object. A single feed's onPopout selection is partial: never sync
// other windows from it. A subset shows only its pinned tracks: it drops a
// stream that ends or is replaced and never takes on another one.
//
// A feed that lost its connection does not close the window that shows it:
// the window stays where it is, says what happened and shows the new picture
// after Retry. A subset window cannot take a new track, so it still drops it.
// retry(id) and probe(id) act on the main window's one connection.
export function createDetached({ retry, probe } = {}) {
  const windows = new Map()

  function close(id) {
    const entry = windows.get(id)
    if (!entry) return
    windows.delete(id)
    entry.cancel()
    if (!entry.child.closed) entry.child.close()
  }

  function update(id, selection) {
    const entry = windows.get(id)
    const subset = id?.tracks instanceof Map ? id : null
    const feeds = []
    for (const { id: key, name, stream } of selection.streams) {
      if (subset ? !subset.tracks.has(key) : id !== null && id !== key) continue
      const track = stream.getVideoTracks().find(t => t.readyState === 'live')
      if (!track || (subset && !subset.current(key, track))) continue
      feeds.push({ id: key, name, track })
    }
    const holding = new Map(subset ? [] : [...selection.holding ?? []]
      .filter(([key, { phase }]) => (id === null || id === key) && phase !== 'ended'))
    if (entry.child.closed || (!feeds.length && !holding.size)) return close(id)
    // A subset window owns its spotlight once shown; later syncs leave it.
    const spotlight = subset && entry.shown ? undefined : selection.spotlightId
    if (entry.render) {
      entry.render(feeds, spotlight, { holding, probe, retry: subset ? undefined : retry })
      entry.shown = true
    } else entry.pending = selection
  }

  function open(id, selection) {
    if (windows.get(id)?.child.closed) close(id)
    if (windows.has(id)) {
      windows.get(id).child.focus()
      return update(id, selection)
    }
    const viewer = viewerURL()
    const child = window.open(viewer, '_blank')
    if (!child) return
    function ready({ detail }) {
      if (detail?.child !== child || child.location.href !== viewer) return
      cancel()
      child.addEventListener('pagehide', () => {
        if (windows.get(id) === entry) windows.delete(id)
      }, { once: true })
      entry.render = detail.render
      // Recheck the latest selection: tracks can end during navigation.
      update(id, entry.pending)
      entry.pending = null
    }
    function cancel() {
      clearTimeout(timeout)
      window.removeEventListener('soundstage-viewer', ready)
    }
    const timeout = setTimeout(() => close(id), 10000)
    const entry = { child, cancel }
    window.addEventListener('soundstage-viewer', ready)
    windows.set(id, entry)
    update(id, selection)
  }

  function sync(selection) {
    for (const id of windows.keys()) update(id, selection)
  }
  function reset() {
    for (const id of windows.keys()) close(id)
  }
  return { open, sync, reset, get count() { return [...windows.values()].filter(entry => !entry.child.closed).length } }
}
