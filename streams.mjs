import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ErrorCode, floodWaitMs } from '@honeybbq/teamspeak'
import { Streams, StreamCommandName, StreamJoinDeniedError, StreamPayloadTooLargeError } from '@honeybbq/teamspeak/stream'

// The server refuses a flooding client with 524 and names the wait; the
// refused command was not run. Longer waits are surfaced, not slept through.
const FLOOD_WAIT_LIMIT = 10000
const FLOOD_MARGIN = 250

// Message the main process may show as is: it names the refusal and the step
// the user can take, and carries no SDP, candidates or identifiers.
export class StreamRefusedError extends Error {
  constructor(message) {
    super(message)
    this.userFacing = true
  }
}
const busy = seconds => `TeamSpeak is limiting requests from this client. ${seconds}`
const refusal = {
  publish: s => busy(`Share again in ${s} s.`),
  watch: s => busy(`Select Watch again in ${s} s.`),
  retry: s => busy(`Select Retry again in ${s} s.`),
  accept: s => busy(`The viewer was not connected; they can ask to watch again in ${s} s.`),
  viewer: s => busy(`The stream connection stopped. Try again in ${s} s.`),
  owner: () => busy('A viewer could not connect. Your stream is still live.')
}

function requireValid(condition, message = 'Invalid stream request') {
  if (!condition) throw new Error(message)
}

function description(sdp) {
  requireValid(typeof sdp === 'string' && sdp.startsWith('v=0') && sdp.length <= 9150, 'Invalid or oversized SDP')
  return sdp
}

function ice({ candidate, sdpMid, sdpMLineIndex }) {
  requireValid(typeof candidate === 'string' && candidate.startsWith('candidate:') && candidate.length <= 2048)
  requireValid(sdpMid === null || (typeof sdpMid === 'string' && sdpMid.length <= 256))
  requireValid(sdpMLineIndex === null || (Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 && sdpMLineIndex <= 65535))
  requireValid(sdpMid !== null || sdpMLineIndex !== null)
  return { candidate, sdpMid, sdpMLineIndex }
}

// One adapter per connected Client and trusted renderer. The host must scope
// invoke + emit to its main frame and dispose on navigation/renderer loss.
export function createStreamAdapter(client, emit) {
  requireValid(client.status === 'connected', 'Connect before attaching streams')
  const sdk = new Streams(client)
  const session = randomUUID()
  const jobs = new Map()
  let disposed = false
  const channel = () => client.view.client(client.clientID)?.channelID
  const send = event => {
    if (!disposed) emit({ session, ...event })
  }
  const report = () => send({ type: 'error', message: 'TeamSpeak stream signalling failed' })
  const current = job => !disposed && jobs.get(job.key) === job

  // Anti-flood: once the server names a wait, every stream command of this
  // session holds until it passes instead of spending more of the budget.
  // Only signalling and cleanup the server refused (so never ran) are sent
  // again; publish, watch, accept and deny are never resent.
  let quietUntil = 0, noticeUntil = 0
  const lifetime = new AbortController()
  const seconds = () => Math.max(1, Math.ceil((quietUntil - Date.now()) / 1000))
  async function quiet(failFast, signal = lifetime.signal) {
    // Another refusal may extend the window while this one waits.
    for (let wait; (wait = quietUntil - Date.now()) > 0;) {
      if (wait > FLOOD_WAIT_LIMIT && failFast) throw new StreamRefusedError(failFast(seconds()))
      // Bound each timer and release outstanding waits when leaving this server.
      await delay(Math.min(wait, 60000), undefined, { ref: false, signal })
    }
  }
  async function paced(op, task, { refused, failFast, resend = 0, limit = FLOOD_WAIT_LIMIT, notice, signal } = {}) {
    for (let attempt = 0; ; attempt++) {
      await quiet(failFast, signal)
      requireValid(!disposed, 'Stream session disconnected')
      try {
        return await task()
      } catch (error) {
        const wait = floodWaitMs(error)
        if (wait === undefined) throw error
        // Operation and numbers only: never SDP, candidates or identities.
        console.warn(`[stream] ${op} refused by TeamSpeak anti-flood (524), wait ${wait} ms, attempt ${attempt + 1}`)
        quietUntil = Math.max(quietUntil, Date.now() + wait + FLOOD_MARGIN)
        if (attempt >= resend || wait > limit) {
          if (refused) throw new StreamRefusedError(refused(seconds()))
          throw error
        }
        if (notice && Date.now() >= noticeUntil) {
          noticeUntil = quietUntil
          send({ type: 'warning', message: notice(seconds()) })
        }
      }
    }
  }
  const slowSetup = s => `TeamSpeak asked this client to slow down. Stream setup continues in ${s} s.`
  const slowList = s => `TeamSpeak asked this client to slow down. Live streams refresh in ${s} s.`

  function catalog() {
    const here = channel()
    const streams = sdk.list().filter(info => here && client.view.client(info.clientId)?.channelID === here)
      .map(info => ({ ...info, mine: info.clientId === client.clientID, nickname: client.view.client(info.clientId).nickname }))
    return { session, supported: sdk.supported, streams }
  }
  let lastCatalog
  function refresh() {
    const snapshot = catalog()
    const signature = JSON.stringify(snapshot.streams)
    if (signature === lastCatalog) return
    lastCatalog = signature
    send({ type: 'catalog', ...snapshot })
  }

  // TS6 forwards joins across channels and does NOT enforce private/limit.
  // Bind each decision to the original peer identity and channel, even while
  // the approval prompt or an SDK command is outstanding.
  function allowed(job) {
    if (!current(job) || !job.channel || channel() !== job.channel) return false
    if (!job.remote) return true
    const entry = client.view.client(job.remote)
    return entry?.channelID === job.channel && entry.uid === job.uid && (!job.owner || current(job.owner))
  }

  function start(key, remote) {
    requireValid(typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key) && !jobs.has(key))
    const job = { key, channel: channel(), remote, uid: remote && client.view.client(remote)?.uid, abort: new AbortController() }
    jobs.set(key, job)
    if (!allowed(job)) {
      jobs.delete(key)
      throw new Error('Stream is not in your current channel')
    }
    return job
  }

  // cause: why the server side ended it ('stopped': the stream is over), so a
  // feed can say "ended" or "disconnected" without guessing.
  function finish(job, cause) {
    if (!current(job)) return
    jobs.delete(job.key)
    clearTimeout(job.timer)
    job.abort.abort()
    send({ type: 'closed', key: job.key, cause })
  }

  // The SDK view sends its leave once. A leave the server refused as flooding
  // was not run: after the named wait send that same leave again, or the
  // server keeps this client joined and refuses its next Watch.
  // A new Watch of the same stream waits for this leave to reach the server.
  const leaving = new Map()
  async function leave(job) {
    try {
      await paced('leave', () => job.peer.close())
    } catch (error) {
      if (floodWaitMs(error) === undefined) throw error
      try {
        await paced('leave', () => client.send({
          command: StreamCommandName.JoinStreamRequest,
          params: [['id', job.stream], ['clid', job.remote], ['msg', ''], ['is_remove', true]]
        }), { resend: 5, limit: 30000, refused: () => busy('Wait a few seconds before watching this stream again.') })
      } catch (again) {
        // The stream ended meanwhile: nothing is left to leave.
        if (again?.code !== ErrorCode.StreamNotFound) throw again
      }
    }
  }

  async function close(job) {
    if (!current(job)) return
    finish(job)
    if (job.pub) {
      for (const other of jobs.values()) if (other.owner === job) close(other).catch(report)
      // Media already stopped locally; only the listing waits for the server.
      await paced('stop', async () => { if (!job.pub.ended) await job.pub.stop() }, {
        resend: 3, limit: 30000,
        notice: () => 'Media stopped. Waiting for TeamSpeak to remove the listing.'
      })
    } else if (job.peer && !job.owner) {
      const done = leave(job).finally(() => { if (leaving.get(job.stream) === done) leaving.delete(job.stream) })
      leaving.set(job.stream, done)
      await done
    } else if (job.peer) await job.peer.close()
    else if (job.request?.state === 'pending') await paced('deny', () => job.request.deny())
  }

  function bind(job, peer) {
    if (!allowed(job) || peer.closed) {
      peer.close().catch(report)
      finish(job)
      throw new Error('Stream peer left')
    }
    job.peer = peer
    const relay = (type, value) => {
      if (allowed(job)) send({ type, key: job.key, value })
    }
    peer.on('closed', event => finish(job, event?.cause))
    // The SDK replays early ICE synchronously on listener attachment.
    if (!job.owner) relay('offer', peer.offer)
    const inbound = job.owner ? 'answer' : 'offer'
    peer.on(inbound, sdp => relay(inbound, sdp))
    peer.on('candidate', candidate => relay('candidate', candidate))
  }

  function requestViewer(owner, request, limit) {
    if (request.state !== 'pending') return
    const { clientId, uid, nickname } = request.viewer
    const entry = client.view.client(clientId)
    if (!allowed(owner) || !uid || entry?.uid !== uid || entry.channelID !== owner.channel ||
        clientId === client.clientID || [...jobs.values()].filter(job => job.owner === owner).length >= limit) {
      paced('deny', () => request.deny()).catch(report)
      return
    }
    const job = start(randomUUID(), clientId)
    Object.assign(job, { owner, request })
    job.timer = setTimeout(() => close(job).catch(report), 45000)
    request.on('closed', () => finish(job))
    send({ type: 'request', key: job.key, owner: owner.key, id: request.streamId, clientId, nickname, uid })
  }

  async function publish({ key, name, source, audio, bitrate, viewerLimit }) {
    requireValid(typeof name === 'string' && name.trim() && name.length <= 128 && !/[\x00-\x1f]/.test(name))
    requireValid(['camera', 'screen', 'window'].includes(source) && typeof audio === 'boolean')
    requireValid(Number.isInteger(bitrate) && bitrate >= 100000 && bitrate <= 50000000)
    requireValid(Number.isInteger(viewerLimit) && viewerLimit >= 1 && viewerLimit <= 32)
    const job = start(key)
    try {
      const pub = await paced('publish', () => sdk.publish({ name, source, audio, bitrate, viewerLimit, accessibility: 'private', signal: job.abort.signal }), { refused: refusal.publish, failFast: refusal.publish })
      if (!allowed(job) || pub.ended) {
        await pub.stop()
        throw new Error('Stream ended before publication')
      }
      job.pub = pub
      pub.on('ended', () => finish(job))
      pub.on('request', request => requestViewer(job, request, viewerLimit))
      return pub.id
    } catch (error) {
      finish(job)
      throw error
    }
  }

  // retry: the same single request after leaving a stalled feed. It differs in
  // wording only: never resent by itself, and the publisher decides again.
  async function watch({ key, id, retry }) {
    const refused = retry === true ? refusal.retry : refusal.watch
    const action = retry === true ? 'Retry' : 'Watch'
    const info = sdk.get(id)
    requireValid(info?.clientId && info.clientId !== client.clientID, 'Unknown or local stream')
    const job = start(key, info.clientId)
    job.stream = id
    try {
      if (quietUntil - Date.now() > FLOOD_WAIT_LIMIT) throw new StreamRefusedError(refused(seconds()))
      await leaving.get(id)?.catch(() => {})
      requireValid(allowed(job), 'Stream peer left')
      bind(job, await paced('watch', () => {
        requireValid(allowed(job) && sdk.get(id)?.clientId === job.remote, 'Stream peer left')
        return sdk.watch(id, { signal: job.abort.signal })
      }, { refused, failFast: refused }))
    } catch (error) {
      finish(job)
      if (error instanceof StreamJoinDeniedError) throw new Error('Viewer request declined')
      // The SDK withdrew the unanswered request; nothing is left pending.
      if (error?.name === 'CommandTimeoutError') throw new StreamRefusedError(`No answer from the streamer. Select ${action} to ask again.`)
      if (error?.code === ErrorCode.StreamAlreadyJoined) throw new StreamRefusedError(busy(`TeamSpeak still lists you as a viewer. Select ${action} again in a few seconds.`))
      throw error
    }
  }

  // Trickled ICE and the viewer's answer are plain relays: one the server
  // refused as flooding is sent again after the wait it named, in order.
  function signal(job, op, task) {
    return paced(op, () => {
      requireValid(allowed(job) && !job.peer.closed, 'Stream peer left')
      return task()
    }, { resend: 3, refused: job.owner ? refusal.owner : refusal.viewer, failFast: job.owner ? refusal.owner : refusal.viewer, notice: job.owner ? undefined : slowSetup })
  }

  async function invoke(message) {
    requireValid(!disposed && client.status === 'connected', 'Stream session disconnected')
    const { op, key } = message
    if (op === 'list') return catalog()
    requireValid(session === message.session && sdk.supported, 'Stale or unsupported stream session')
    if (op === 'publish') return publish(message)
    if (op === 'watch') return watch(message)
    const job = jobs.get(key)
    if (op === 'close') return job && close(job)
    requireValid(job && allowed(job), 'Stream peer no longer available')
    if (op === 'accept' && job.request?.state === 'pending') {
      clearTimeout(job.timer)
      try {
        const offer = description(message.value)
        bind(job, await paced('accept', () => {
          requireValid(allowed(job) && job.request.state === 'pending', 'Stream peer left')
          return job.request.accept(offer)
        }, { refused: refusal.accept, failFast: refusal.accept }))
      } catch (error) {
        // Media closes immediately. Don't hold the error behind a delayed denial.
        void close(job).catch(report)
        if (error instanceof StreamPayloadTooLargeError) throw new Error('Offer exceeds TeamSpeak SDP limit')
        throw error
      }
    } else if (op === 'answer' && job.peer && !job.owner) {
      const answer = description(message.value)
      await signal(job, 'answer', () => job.peer.answer(answer))
    } else if (op === 'candidate' && job.peer) {
      const candidate = ice(message.value)
      await signal(job, 'candidate', () => job.peer.sendCandidate(candidate))
    } else throw new Error('Invalid stream operation')
  }

  function dispose() {
    if (disposed) return
    disposed = true
    lifetime.abort()
    owed.clear()
    for (const off of subscriptions) off()
    for (const job of jobs.values()) clearTimeout(job.timer)
    jobs.clear()
    sdk.dispose()
    emit({ session, type: 'reset' })
  }

  // The SDK asks a streaming member for its streams once, and again only when
  // it starts streaming anew. Right after a busy session (immediate reconnect
  // after two watched streams) beta15 refuses that request with 524, so the
  // streams would never be listed. Remember each streaming member still
  // missing when a refusal arrives and ask again, after the named wait, for
  // those in this client's channel: right away, when this client joins their
  // channel later, or when they come into it. One loop per channel visit;
  // leaving the channel or the server drops its wait. Listing only, never Watch.
  const owed = new Map() // client id -> uid when the refusal arrived
  const asking = new Set()
  let discovery, discoveryChannel
  // 'send' now, 'later' (another channel), or 'done' (listed, stopped, gone or replaced).
  function owedState(id) {
    const peer = client.view.client(id)
    if (!peer?.isStreaming || peer.uid !== owed.get(id) || sdk.list().some(info => info.clientId === id)) return 'done'
    const here = channel()
    return here && peer.channelID === here ? 'send' : 'later'
  }
  function nextOwed() {
    for (const id of owed.keys()) {
      const state = owedState(id)
      if (state === 'done') owed.delete(id)
      else if (state === 'send' && !asking.has(id)) return id
    }
  }
  function rediscover() {
    const here = channel()
    if (discovery && discoveryChannel !== here) {
      discovery.abort()
      discovery = undefined
    }
    if (disposed || discovery || nextOwed() === undefined) return
    const run = discovery = new AbortController()
    discoveryChannel = here
    const signal = AbortSignal.any([lifetime.signal, run.signal])
    if (quietUntil > Date.now() && Date.now() >= noticeUntil) {
      noticeUntil = quietUntil
      send({ type: 'warning', message: slowList(seconds()) })
    }
    ;(async () => {
      for (;;) {
        await quiet(undefined, signal)
        signal.throwIfAborted()
        const id = nextOwed()
        if (id === undefined) return
        asking.add(id)
        try {
          await paced('discover', async () => {
            // Recheck the live member (same uid, still streaming, still here, still unlisted) right before asking.
            signal.throwIfAborted()
            if (owedState(id) !== 'send') return
            await client.send({ command: StreamCommandName.RequestStreamInfo, params: [['clid', id]] })
            owed.delete(id)
          }, { resend: 3, limit: 30000, signal, notice: slowList })
        } catch (error) {
          // Still refused after the named waits: kept for the next channel change or roster update.
          if (!signal.aborted && floodWaitMs(error) === undefined) owed.delete(id)
          throw error
        } finally { asking.delete(id) }
      }
    })().catch(error => {
      if (!disposed && !run.signal.aborted && floodWaitMs(error) === undefined) report()
    }).finally(() => { if (discovery === run) discovery = undefined })
  }
  function sdkError(error) {
    const wait = floodWaitMs(error)
    if (wait === undefined) return report()
    console.warn(`[stream] sdk request refused by TeamSpeak anti-flood (524), wait ${wait} ms, attempt 1`)
    quietUntil = Math.max(quietUntil, Date.now() + wait + FLOOD_MARGIN)
    for (const entry of client.view.clients.values()) {
      if (entry.isStreaming === true && entry.id !== client.clientID && !owed.has(entry.id) &&
          !sdk.list().some(info => info.clientId === entry.id)) owed.set(entry.id, entry.uid)
    }
    rediscover()
  }

  const subscriptions = [
    sdk.on('started', refresh), sdk.on('updated', refresh), sdk.on('stopped', refresh),
    sdk.on('error', sdkError), sdk.on('warning', warning => send({ type: 'warning', message: warning.message })),
    client.on('viewChanged', () => {
      for (const job of jobs.values()) if (!allowed(job)) close(job).catch(report)
      refresh()
      if (owed.size) rediscover()
    }),
    client.on('disconnected', dispose)
  ]
  return { invoke, dispose }
}
