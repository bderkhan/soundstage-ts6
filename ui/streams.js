// Renderer ES module. Only plain signalling data crosses the isolated preload;
// MediaStreams, capture permissions, peer connections and playback stay here.
const stopTracks = media => media.getTracks().forEach(track => track.stop())

// Call from a user gesture. Electron must supply a user-approved display picker.
// Never fall back from a denied/mismatched source to another display or a mic.
// constraints: optional caps from ui/stream-presets.js (max/ideal only).
export async function captureStream(source, { audio = false, deviceId, frameRate = 30, constraints } = {}) {
  const video = { ...(constraints ?? { frameRate: { ideal: frameRate } }) }
  if (source === 'camera') {
    if (deviceId) video.deviceId = { exact: deviceId }
    return navigator.mediaDevices.getUserMedia({ video, audio: false })
  }
  const displaySurface = { window: 'window', screen: 'monitor' }[source]
  if (!['screen', 'window'].includes(source)) throw new Error('Unknown capture source')
  const media = await navigator.mediaDevices.getDisplayMedia({ video: { ...video, displaySurface }, audio })
  const actual = media.getVideoTracks()[0]?.getSettings().displaySurface
  if (actual && actual !== displaySurface) {
    stopTracks(media)
    throw new Error('Please select the requested type of display source')
  }
  return media
}

// beta.33 limits escaped commands to 9150 bytes. Offer a compact codec set
// instead of munging SDP, and keep an audio m-line even for silent video (TS6).
function addSource(pc, { media, tracks, bitrate, encoding }) {
  const sound = tracks.find(track => track.kind === 'audio')
  const audio = pc.addTransceiver(sound ?? 'audio', { direction: sound ? 'sendonly' : 'inactive', streams: [media] })
  const track = tracks.find(track => track.kind === 'video')
  const video = pc.addTransceiver(track, {
    direction: 'sendonly', streams: [media], sendEncodings: [{ maxBitrate: encoding?.bitrate(track.getSettings()) ?? bitrate }]
  })
  const codecs = kind => RTCRtpSender.getCapabilities(kind).codecs
  audio.setCodecPreferences(codecs('audio').filter(c => c.mimeType === 'audio/opus'))
  video.setCodecPreferences(codecs('video').filter(c =>
    ['video/VP8', 'video/rtx'].includes(c.mimeType) ||
    (c.mimeType === 'video/H264' && /packetization-mode=1/.test(c.sdpFmtpLine) && /profile-level-id=42/i.test(c.sdpFmtpLine))))
  return video.sender
}

// Quality preset hints on a negotiated video sender: bitrate ceiling (from
// the size the track delivers now), frame rate cap and what to give up under
// load. Optional fields a browser or codec rejects are dropped one at a time;
// the stream keeps sending either way. Unsupported members are ignored by
// WebIDL, so read back to know.
async function tune(sender, { bitrate, maxFramerate, degradationPreference }) {
  const maxBitrate = bitrate(sender.track?.getSettings() ?? {})
  for (const [rate, preference] of [[true, true], [true, false], [false, true], [false, false]]) {
    try {
      const parameters = sender.getParameters()
      const [first] = parameters.encodings ?? []
      if (!first) return
      first.maxBitrate = maxBitrate
      if (rate) first.maxFramerate = maxFramerate
      if (preference) parameters.degradationPreference = degradationPreference
      await sender.setParameters(parameters)
      return
    } catch { /* try without the optional field */ }
  }
}

// api: { invoke(request): Promise, subscribe(listener): unsubscribe }.
// Subscribe once per connected session. No capture, automatic joins, external
// STUN/TURN or viewer approval by default. Treat names as text, never HTML.
export async function createStreamEngine(api, { onEvent = () => {}, approveViewer = () => false, iceServers = [] } = {}) {
  const jobs = new Map()
  let catalog, disposed = false
  const active = job => jobs.get(job.key) === job
  const command = (job, op, fields) => api.invoke({ session: catalog.session, key: job.key, op, ...fields })
  const notify = event => {
    try { onEvent(event) } catch (error) { console.error('Stream UI callback failed', error) }
  }
  const report = (job, error) => notify({ type: 'error', id: job.id, message: error.message })

  function release(job) {
    if (!active(job)) return
    jobs.delete(job.key)
    clearTimeout(job.timer)
    job.abort.abort()
    job.pc?.close()
    if (job.owner) {
      notify({ type: 'peer', id: job.id, clientId: job.clientId, state: 'closed' })
      return
    }
    if (job.local) {
      for (const peer of jobs.values()) if (peer.owner === job) release(peer)
      for (const track of job.tracks) track.stop()
    } else stopTracks(job.media)
    if (job.visible || !job.local) notify({ type: 'removed', id: job.id })
  }

  async function close(job) {
    if (!job || !active(job)) return
    release(job) // stop sending immediately, not after a server round trip
    await command(job, 'close')
  }
  function fail(job, error) {
    if (!active(job)) return
    close(job).catch(e => report(job, e))
    report(job, error)
  }
  function show(job) {
    if (!active(job) || job.visible) return
    job.visible = true
    notify({ type: 'feed', id: job.id, media: job.media, local: job.local })
  }

  // Serialize SDP and trickled ICE per peer, not per stream. In particular,
  // accept() creates the SDK ViewerPeer; no candidates may be sent before it.
  function enqueue(job, task) {
    job.queue = job.queue.then(() => active(job) && task()).catch(error => fail(job, error))
  }

  function connect(job) {
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
    job.pc = pc
    job.early = []
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate) enqueue(job, () => command(job, 'candidate', { value: candidate.toJSON() }))
    }
    // A viewer's failed connection never ends the publisher's own stream.
    const lost = job.owner ? 'A viewer connection failed. Your stream is still live.' : null
    function deadline(ms) {
      clearTimeout(job.timer)
      job.timer = setTimeout(() => fail(job, new Error(lost ?? 'Media connection timed out. Select Watch to try again.')), ms)
    }
    deadline(30000)
    pc.onconnectionstatechange = () => {
      if (!active(job)) return
      const state = pc.connectionState
      if (state === 'connected') {
        clearTimeout(job.timer)
        if (!job.owner) show(job)
      } else if (state === 'disconnected') deadline(10000)
      else if (state === 'failed') return fail(job, new Error(lost ?? 'Media connection failed. Select Watch to try again.'))
      notify({ type: 'peer', id: job.id, clientId: job.clientId, state })
    }
    if (!job.owner) pc.ontrack = ({ track }) => {
      if (!active(job)) return track.stop()
      job.media.addTrack(track)
      if (track.kind === 'video') track.onended = () => close(job).catch(error => report(job, error))
    }
    return pc
  }

  async function approve(job, { id, clientId, nickname, uid }) {
    const approved = await approveViewer({ id, clientId, nickname, uid, signal: job.abort.signal })
    if (!active(job)) return
    if (approved !== true || !active(job.owner)) return close(job)
    const pc = connect(job)
    job.sender = addSource(pc, job.owner)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    if (active(job)) await command(job, 'accept', { value: offer.sdp })
  }

  async function receive(job, { type, value }) {
    const pc = job.pc ?? connect(job)
    if (type === 'candidate') {
      if (pc.remoteDescription) await pc.addIceCandidate(value)
      else if (job.early.length < 128) job.early.push(value)
      return
    }
    await pc.setRemoteDescription({ type, sdp: value })
    for (const candidate of job.early.splice(0)) await pc.addIceCandidate(candidate)
    if (type === 'answer' && job.sender && job.owner.encoding) await tune(job.sender, job.owner.encoding)
    if (type === 'offer') {
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      if (active(job)) await command(job, 'answer', { value: answer.sdp })
    }
  }

  function register(fields) {
    const job = { key: crypto.randomUUID(), abort: new AbortController(), queue: Promise.resolve(), ...fields }
    jobs.set(job.key, job)
    return job
  }

  function handle(event) {
    if (disposed || event.session !== catalog.session) return
    const { type, key } = event
    if (type === 'catalog') {
      catalog = event
      notify({ type, supported: catalog.supported, streams: catalog.streams })
    } else if (type === 'reset') {
      dispose(false)
      notify({ type })
    } else if (type === 'request') {
      const owner = jobs.get(event.owner)
      const job = register({ key, owner, id: event.id, clientId: event.clientId })
      if (!owner?.local) {
        jobs.delete(key)
        command(job, 'close').catch(error => report(job, error))
      } else enqueue(job, () => approve(job, event))
    } else if (type === 'warning' || type === 'error') notify({ type, message: event.message })
    else {
      const job = jobs.get(key)
      if (!job) return
      if (type === 'closed') release(job)
      else if (['offer', 'answer', 'candidate'].includes(type)) enqueue(job, () => receive(job, event))
    }
  }

  const pending = []
  const unsubscribe = api.subscribe(event => catalog ? handle(event) : pending.push(event))
  try { catalog = await api.invoke({ op: 'list' }) } catch (error) { unsubscribe(); throw error }
  for (const event of pending.splice(0)) handle(event)
  const findFeed = (id, local) => [...jobs.values()].find(job => job.id === id && job.local === local)

  // Takes ownership of a dedicated capture (one video and optional audio).
  // The caller keeps playback/volume local by attaching feed.media to <video>.
  // encoding: optional sender hints from ui/stream-presets.js; its bitrate
  // ceiling for the capture as it is now is also the advertised bitrate.
  async function publish(media, { source, name = source, encoding, bitrate = encoding?.bitrate(media.getVideoTracks()[0]?.getSettings() ?? {}) ?? 4000000, viewerLimit = 8 } = {}) {
    const tracks = media.getTracks()
    if ([...jobs.values()].some(job => (job.tracks ?? job.media?.getTracks())?.some(t => tracks.includes(t)))) {
      throw new Error('Use a separate capture for each stream')
    }
    if (disposed || !catalog.supported || media.getVideoTracks().length !== 1 ||
        media.getAudioTracks().length > 1 || tracks.some(track => track.readyState !== 'live')) {
      stopTracks(media)
      throw new Error('Streaming unavailable or invalid capture')
    }
    // MediaStream is mutable. Only send and release the originally approved
    // tracks, even if a preview later removes or adds a track.
    const job = register({ local: true, media, tracks, bitrate, encoding })
    const ended = () => close(job).catch(error => report(job, error))
    for (const track of tracks) track.addEventListener('ended', ended, { signal: job.abort.signal })
    media.addEventListener('inactive', ended, { signal: job.abort.signal })
    try {
      job.id = await command(job, 'publish', { source, name, bitrate, viewerLimit, audio: media.getAudioTracks().length === 1 })
      if (!active(job)) throw new Error('Capture stopped')
      show(job)
      return job.id
    } catch (error) {
      // The capture ended while the request was in flight and close() has
      // already withdrawn it: not a server or permission failure.
      const stopped = !active(job)
      release(job)
      if (stopped) throw new DOMException('Capture stopped before sharing started', 'AbortError')
      throw error
    }
  }

  // Resolves on publisher acceptance. Only a later feed event means connected.
  async function watch(id) {
    const info = catalog.streams.find(stream => stream.id === id && !stream.mine)
    if (disposed || !info || findFeed(id, false)) throw new Error('Stream unavailable or already requested')
    const job = register({ local: false, id, clientId: info.clientId, media: new MediaStream() })
    try { await command(job, 'watch', { id }) } catch (error) { release(job); throw error }
  }

  async function dispose(signal = true) {
    if (disposed) return
    disposed = true
    unsubscribe()
    const closing = []
    for (const job of jobs.values()) {
      if (signal) closing.push(close(job))
      else release(job)
    }
    await Promise.all(closing)
  }

  return {
    get supported() { return !disposed && catalog.supported },
    list: () => disposed ? [] : catalog.streams.slice(),
    publish, watch,
    stop: id => close(findFeed(id, true)),
    leave: id => close(findFeed(id, false)),
    dispose: () => dispose()
  }
}
