// On-demand playback readout for one theater video: frame size and measured
// frame rate of what this element actually presents. Reads only the existing
// element; no extra video copies, peer stats or network requests.
//
// Size: width × height of the last frame this element presented
// (requestVideoFrameCallback metadata; videoWidth × videoHeight before that).
// Frame rate: presentedFrames delta ÷ presentationTime delta over the last
// 2 s, anchored on actual presented frames (see rate()). Frames the
// compositor dropped are not counted. Never the sender's target or the
// capture setting. A received feed counts frames decoded and shown here; a
// local preview counts the capture as shown here, not what viewers receive.
//
// Nothing runs while the readout is hidden. While shown, a frame callback
// records two numbers per presented frame and the text changes at most once
// a second, and only while the picture is on screen in a visible window.
const RECENT = 2000, TICK = 1000
let serial = 0

// Pop-outs get bare tracks without the host's local flag. In Electron 45 a
// received WebRTC track reports no size capabilities, while camera, canvas
// and display captures do (a received track still reports a deviceId).
/** @param {MediaStreamTrack} track */
const isCapture = track => 'width' in (track.getCapabilities?.() ?? {})

/** @param {HTMLVideoElement} video @param {{local?: boolean}} [options] */
export function createFeedStats(video, { local = false } = {}) {
  const node = document.createElement('span')
  node.className = 'ss-stats-readout'
  node.id = `ss-stats-${++serial}`
  node.hidden = true
  node.title = 'Frame size and frame rate measured from the frames shown here'
  const supported = typeof video.requestVideoFrameCallback === 'function'
  let shown = false, active = false, handle = 0, timer = 0
  /** @type {MediaStreamTrack | undefined} */
  let track
  let origin = local ? 'Local preview' : 'Received'
  /** @type {number[]} flat [presentationTime, presentedFrames, ...] */
  let samples = []
  let width = 0, height = 0
  /** @type {IntersectionObserver | null} */
  let observer = null
  let onScreen = false
  let events = null

  const liveTrack = () => video.srcObject?.getVideoTracks?.().find(t => t.readyState === 'live')

  /** @type {VideoFrameRequestCallback} */
  function frame(_now, meta) {
    handle = video.requestVideoFrameCallback(frame)
    // Rebinding the element (speaker change) restarts its frame count.
    if (meta.presentedFrames < (samples[samples.length - 1] ?? 0)) samples = []
    samples.push(meta.presentationTime, meta.presentedFrames)
    width = meta.width
    height = meta.height
    if (samples.length > 1200) samples.splice(0, samples.length - 1200)
  }

  function reset() {
    samples = []
    width = height = 0
  }

  // Start or stop measuring as the readout, picture and window come and go.
  function settle() {
    const want = shown && onScreen && document.visibilityState === 'visible'
    if (want === active) return
    active = want
    if (want) {
      // Never carry a gap we did not watch into the new measurement.
      reset()
      if (supported) handle = video.requestVideoFrameCallback(frame)
      timer = setInterval(render, TICK)
      render()
    } else {
      if (supported && handle) video.cancelVideoFrameCallback(handle)
      handle = 0
      clearInterval(timer)
      timer = 0
    }
  }

  // Frames presented since the last frame at or before the window start,
  // divided by the time between that frame and the latest one: exact for a
  // steady feed. A pause in presentation across either end of the window
  // counts as time without frames, so a stalling or recovering feed is never
  // reported faster than it played.
  function rate(now) {
    const windowStart = now - RECENT
    let base = 0
    while (2 * (base + 1) < samples.length && samples[2 * (base + 1)] <= windowStart) base++
    if (base) samples.splice(0, 2 * base)
    const n = samples.length / 2
    if (!n) return null
    const lastAt = samples[2 * n - 2], last = samples[2 * n - 1]
    if (n < 2) return { fps: null, lastAt, interval: null }
    let startAt = samples[0], endAt = lastAt
    const frames = last - samples[1]
    if (n >= 3) {
      // Normal spacing of presented frames after the base frame.
      const cadence = last > samples[3] ? (lastAt - samples[2]) / (last - samples[3]) : Infinity
      if (startAt <= windowStart && samples[2] - startAt > 2 * cadence) startAt = windowStart
      if (now - lastAt > 2 * cadence) endAt = now
    }
    const span = endAt - startAt
    if (span < 500 || frames < 2) return { fps: null, lastAt, interval: null }
    return { fps: frames * 1000 / span, lastAt, interval: span / frames }
  }

  const format = fps => fps >= 10 ? String(Math.round(fps)) : fps.toFixed(1)

  function render() {
    if (!active) return
    const current = liveTrack()
    if (current !== track) {
      track = current
      origin = local || (track && isCapture(track)) ? 'Local preview' : 'Received'
      reset()
    }
    const w = width || video.videoWidth, h = height || video.videoHeight
    const size = w && h ? `${w}×${h}` : ''
    let state = 'measured', detail
    if (!track) { state = 'unavailable'; detail = 'No video' }
    else if (video.paused) { state = 'paused'; detail = 'Paused' }
    else if (track.muted) {
      state = 'stalled'
      detail = origin === 'Received' ? 'No video arriving' : 'No frames from source'
    } else if (!supported) { state = 'unavailable'; detail = 'Frame rate unavailable' }
    else {
      const now = performance.now()
      const measured = rate(now)
      const quiet = measured ? now - measured.lastAt : null
      const limit = Math.max(1500, 2.5 * (measured?.interval ?? 0))
      if (quiet !== null && quiet > limit) {
        state = 'stalled'
        detail = `No new frames ${Math.floor(quiet / 1000)}\u00a0s`
      } else if (measured?.fps) detail = `${format(measured.fps)}\u00a0fps`
      else { state = 'measuring'; detail = video.readyState < 2 && !size ? 'Waiting for first frame' : 'Measuring…' }
    }
    // Facts stay whole; the line may wrap only between them.
    const text = [origin, size, detail].filter(Boolean).join('\u00a0· ')
    if (node.textContent !== text) node.textContent = text
    if (node.dataset.state !== state) node.dataset.state = state
  }

  function onVisibility() { settle() }

  function show() {
    if (shown) return
    shown = true
    node.hidden = false
    node.textContent = ''
    events = new AbortController()
    document.addEventListener('visibilitychange', onVisibility, { signal: events.signal })
    observer = new IntersectionObserver(entries => {
      onScreen = entries[entries.length - 1].isIntersecting
      settle()
    })
    observer.observe(video)
  }

  function hide() {
    if (!shown) return
    shown = false
    node.hidden = true
    observer?.disconnect()
    observer = null
    events?.abort()
    events = null
    onScreen = false
    settle()
    track = undefined
    reset()
  }

  return {
    node,
    get shown() { return shown },
    show,
    hide,
    toggle() { (shown ? hide : show)(); return shown },
    destroy() { hide(); node.remove() },
  }
}
