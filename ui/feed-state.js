// One honest state per theater feed. The picture is the evidence: while the
// feed is on screen in a visible window, one requestVideoFrameCallback is
// armed per second (never one per frame). Only when no frame came for a few
// seconds does probe() read the peer's existing WebRTC counters, to tell a
// streamer who stopped sending from frames that are sent but do not get here.
// Hidden or off screen nothing runs and nothing is claimed.
//
//   waiting   no frame shown yet
//   live      frames arrive
//   paused    connected, but the streamer sends no new picture
//   stalled   frames stopped although the streamer still sends, or the
//             connection dropped out
//   hidden    not on screen here, so not measured
//   checking  back on screen, not judged yet
// The host adds the states of the connection itself (theater.hold):
//   lost      disconnected while the stream is still listed
//   retrying  asking to watch again
//   ended     the stream is over
export const TICK = 1000
const STALLED = 4000, PAUSED = 8000, WAITING = 10000, SAMPLE = 2000

/**
 * @typedef {{connection: string, bytes: number, decoded: number, sent?: number}} Sample
 *   bytes: video payload received (no padding); decoded: frames decoded;
 *   sent: packets the streamer reported sending, when the peer says so.
 */

/**
 * Judge a feed whose last frame is `quiet` ms old from two samples taken
 * about SAMPLE ms apart. Null means: not enough evidence yet, claim nothing new.
 * @param {{quiet: number, seen: boolean, a?: Sample|null, b?: Sample|null}} facts
 * @returns {{state: string, why?: string} | null}
 */
export function judge({ quiet, seen, a, b }) {
  if (quiet < (seen ? STALLED : WAITING)) return null
  if (!b) return null
  if (b.connection !== 'connected') return { state: 'stalled', why: 'connection' }
  if (!a) return null
  // Decoded but not shown here: give the compositor time before saying so.
  if (b.decoded > a.decoded) return quiet < WAITING ? null : { state: 'stalled', why: 'picture' }
  if (b.bytes > a.bytes) return { state: 'stalled', why: 'frames' }
  if (b.sent !== undefined && a.sent !== undefined && b.sent > a.sent) return { state: 'stalled', why: 'frames' }
  // Connected and nothing is being sent. A still picture can be quiet for a
  // few seconds, so this takes longer to say.
  if (!seen) return { state: 'waiting', why: 'nothing' }
  return quiet < PAUSED ? null : { state: 'paused' }
}

const ago = ms => ms < 120000 ? `${Math.max(1, Math.floor(ms / 1000))} s` : `${Math.floor(ms / 60000)} min`

/**
 * Words for one state; null when there is nothing to say. `said` is what a
 * screen reader hears, once: the title without its running count.
 * @param {string} state
 * @param {{why?: string, detail?: string, local?: boolean, name?: string, quiet?: number}} [facts]
 * @returns {{icon: string, title: string, said: string, detail: string, retry: boolean} | null}
 */
export function describe(state, { why, detail = '', local = false, name = 'the streamer', quiet = 0 } = {}) {
  const view = (icon, title, detail = '', retry = false, said = title) => ({ icon, title, said, detail, retry })
  if (local) {
    return state === 'waiting' ? view('wait', 'Waiting for your first frame')
      : state === 'paused' ? view('pause', 'Your share is paused', 'The window you share may be minimized.') : null
  }
  switch (state) {
    // Connected for a while and nothing came: asking again costs no picture.
    case 'waiting': return why === 'nothing' ? view('wait', `Waiting for ${name}’s first frame`, 'Connected, but no picture was sent yet.', true)
      : view('wait', `Waiting for ${name}’s first frame`)
    case 'paused': return view('pause', `Paused by ${name}`, `Picture returns when ${name} resumes.`)
    case 'stalled': return view('alert', `No new picture for ${ago(quiet)}`, '', true, `No new picture from ${name}`)
    case 'lost': return view('alert', 'Disconnected', detail || `${name} is still live.`, true)
    case 'retrying': return view('wait', `Asking ${name} again`, `${name} may need to allow it.`, true)
    case 'ended': return view('stop', `${name} stopped sharing`)
  }
  return null
}

/**
 * @param {HTMLVideoElement} video
 * @param {{local?: boolean, probe?: () => Promise<Sample|null>|undefined, onChange?: () => void}} [options]
 */
export function createFeedState(video, { local = false, probe, onChange = () => {} } = {}) {
  const supported = typeof video.requestVideoFrameCallback === 'function'
  let state = supported ? 'waiting' : 'checking', why
  let seen = false, active = false, onScreen = false, stopped = false
  let lastAt = 0, armed = 0, timer = 0
  /** @type {Sample|null} */
  let sample = null
  let sampledAt = 0, sampling = false, epoch = 0

  function set(next, reason) {
    if (state === next && why === reason) return
    state = next
    why = reason
    onChange()
  }
  function frame() {
    armed = 0
    if (!active) return
    seen = true
    lastAt = performance.now()
    sample = null
    set('live')
  }
  const arm = () => { if (!armed) armed = video.requestVideoFrameCallback(frame) }

  async function examine(quiet) {
    const now = performance.now()
    if (sampling || now - sampledAt < SAMPLE) return
    sampling = true
    const turn = epoch, from = lastAt
    let next = null
    try { next = await probe?.() ?? null } catch { /* the peer is gone; the host says so */ }
    sampling = false
    // A frame, a hide or a new source meanwhile makes this reading void.
    if (!active || turn !== epoch || from !== lastAt) return
    const verdict = judge({ quiet, seen, a: sample, b: next })
    sample = next
    sampledAt = now
    if (verdict) set(verdict.state, verdict.why)
  }
  function tick() {
    const track = video.srcObject?.getVideoTracks?.().find(t => t.readyState === 'live')
    // No picture to judge: audio only, or playback still needs a click.
    if (!track || (video.paused && seen)) { lastAt = performance.now(); return }
    arm()
    const quiet = performance.now() - lastAt
    if (quiet < STALLED) return
    // The plate counts the seconds.
    if (state === 'stalled') onChange()
    // A still capture sends nothing new and is fine; a muted one is not drawing.
    if (local) { if (track.muted) set(seen ? 'paused' : 'waiting'); else if (seen) set('live') }
    else void examine(quiet)
  }

  function settle() {
    const want = !stopped && supported && onScreen && document.visibilityState === 'visible'
    if (want === active) {
      // Off screen from the start: nothing was measured, so say so.
      if (!want && !stopped && supported) set('hidden')
      return
    }
    active = want
    epoch++
    sample = null
    sampledAt = 0
    if (want) {
      // Time we did not watch is never counted as time without frames.
      lastAt = performance.now()
      set(seen ? 'checking' : 'waiting')
      arm()
      timer = setInterval(tick, TICK)
    } else {
      if (armed) video.cancelVideoFrameCallback(armed)
      armed = 0
      clearInterval(timer)
      timer = 0
      if (!stopped) set('hidden')
    }
  }
  const observer = new IntersectionObserver(entries => {
    onScreen = entries[entries.length - 1].isIntersecting
    settle()
  })
  document.addEventListener('visibilitychange', settle)
  observer.observe(video)

  return {
    get state() { return state },
    get why() { return why },
    /** Time without a new frame while on screen, in ms. */
    get quiet() { return performance.now() - lastAt },
    get running() { return active },
    // The connection ended or the tile goes away: no more measuring.
    stop() {
      if (stopped) return
      stopped = true
      observer.disconnect()
      document.removeEventListener('visibilitychange', settle)
      settle()
    },
  }
}
