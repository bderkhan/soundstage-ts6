// Turn-taking ears for AI voice agents (pure logic, no Electron, no timers):
// from 20 ms frame levels alone it tells, per speaker, speech from that
// speaker's own background noise, and a person really talking from the
// agent's own voice coming back through their speakers and microphone
// (bleed). ai-runtime.mjs decides with it who holds the floor, what may
// interrupt the agent, what reaches the provider and when a turn ends.
//
// Echo: the incoming level curve is compared with what the agent SENT, at
// every delay from 40 to 720 ms, over the last 1.6 s. The agent's echo follows
// its speech closely (square-root levels: correlation >= 0.96 at the start of
// a reply, 0.95 typical), unrelated speech does not (0.4 typical, 0.77 at the
// 99th percentile). Once heard, a speaker's echo delay and strength are
// remembered, so talking over the agent shows as level its echo can't explain.
export const SLOT = 20
const SIZE = 512                       // ~10 s of 20 ms slots
const FLOOR_FRAMES = 150               // noise floor: the quietest of the last 3 s heard
const STEADY = 30, STEADY_RANGE = 1.8  // 600 ms within 5 dB is noise, not speech
const ABS = 0.0025, OVER = 2.5         // voiced: above -52 dBFS and 8 dB over the floor
const LAG_MIN = 2, LAG_MAX = 36, WINDOW = 80
const R_ECHO = 0.8, R_LEARN = 0.85, R_KNOWN = 0.85
const LASTS = 6                        // voiced frames in a row unlike the agent before it can be a person
const CLEAN = 50, R_CLEAN = 0.93        // 1 s of the agent's speech that never came back: only a near-perfect match is echo
const LEARNED = 10                     // confident frames before the remembered echo counts
const EXPLAINED = 2                    // up to 6 dB over the expected echo is still echo
const RUN_GAP = 30                     // 600 ms of nothing sent starts a new talk spurt
const RESYNC = 8, DRIFT = 0.002        // place(): 160 ms off the packet grid re-anchors; follow clock drift up to 1 slot per 500 frames
export const BARGE = {need: 13, of: 25, learned: 10}   // 260 ms of speech inside 500 ms (200 ms over a known echo)
export const TAIL = {need: 8, of: 25}                  // just after a reply: 160 ms
export const ONSET = {need: 3, of: 8}                  // nobody else talking: 60 ms
const MOVES = 1.6                      // speech moves at least 4 dB within a window
// Energy over the known echo that means a second voice, for this many frames.
// A faint echo (below about -10 dB) must be beaten by more: people are far louder.
const EXCESS = 2.2, EXCESS_FAINT = 3, FAINT = 0.1, OVERS = 10
const FAR = 0.4                        // an interruption peaks at least this near their usual (mean) level
const PREROLL = 6                      // 120 ms before the first voiced frame

// Levels on a 20 ms grid. Times are arrival/send times: frames that belong
// together keep consecutive slots although packets arrive or leave in bursts.
// Heard frames with a packet number are placed by it (place()): Wi-Fi holds
// packets back and lets them go in a burst, and arrival times would bend the
// curve by up to 100 ms against the agent's own (QA alpha.10 H1: its echo
// then looked like a person talking over it).
export class Curve {
  constructor() { this.levels = new Float32Array(SIZE); this.slots = new Int32Array(SIZE).fill(-1); this.last = -1; this.start = -1; this.drift = 0 }
  push(t, rms) {
    const at = t / SLOT
    let k = this.last + 1
    const off = at - k
    if (this.last < 0 || Math.abs(off) >= 4) { k = Math.round(at); this.drift = 0 }
    else {
      // Lost packets or a slow clock: follow the arrivals, one slot at a time.
      this.drift += 0.05 * (off - this.drift)
      if (this.drift > 1) { k++; this.drift -= 1 } else if (this.drift < -1) { k--; this.drift += 1 }
    }
    return this.#set(k, rms)
  }
  // A frame by its sender's packet number: slot = packet count + the least
  // network delay seen (a late packet keeps its own slot). Arriving RESYNC
  // slots later than that starts a new talk spurt (packet numbers do not
  // advance while a client is silent) or follows a lasting change of path.
  // A client whose voice gate closes and reopens sends an end marker, which
  // uses one packet number, then goes on numbering as if no time had passed:
  // the first frame after a marker (or after any skipped number that comes
  // later than its number says) re-anchors instead of keeping the old
  // offset (QA alpha.10 RC3 H1: short gate gaps added up until the agent's
  // own echo no longer lined up and read as someone else talking).
  place(t, seq, rms) {
    const step = this.seq === undefined ? 0 : (((seq - this.seq) & 0xffff) ^ 0x8000) - 0x8000
    this.n = this.seq === undefined ? 0 : this.n + step
    this.seq = seq
    const c = t / SLOT - this.n
    const after = this.endSeq !== undefined && ((seq - this.endSeq) & 0xffff) > 0 && ((seq - this.endSeq) & 0xffff) < 0x8000
    if (after) this.endSeq = undefined
    if (this.off === undefined || Math.abs(c - this.off) > RESYNC || after || (step > 1 && c > this.off + 1)) this.off = c
    else if (c < this.off) this.off = c
    else this.off += Math.min(c - this.off, DRIFT)
    return this.#set(Math.round(this.n + this.off), rms)
  }
  // The sender's end-of-speech marker (packet number `seq`).
  ended(seq) { this.endSeq = seq }
  #set(k, rms) {
    if (k - this.last > RUN_GAP || this.last < 0) this.start = k
    const i = ((k % SIZE) + SIZE) % SIZE
    this.levels[i] = this.slots[i] === k ? Math.max(this.levels[i], rms) : rms
    this.slots[i] = k
    this.last = Math.max(this.last, k)
    return k
  }
  at(k) { const i = ((k % SIZE) + SIZE) % SIZE; return k >= 0 && this.slots[i] === k ? this.levels[i] : 0 }
  // Forget what was planned after now (local playback that was stopped).
  cut(t) { const k = Math.round(t / SLOT); if (this.last <= k) return; for (let s = k + 1; s <= this.last; s++) this.slots[((s % SIZE) + SIZE) % SIZE] = -1; this.last = k }
}

export class Ear {
  constructor() {
    this.heard = new Curve()
    this.recent = []          // last FLOOR_FRAMES levels, whatever their time
    this.floor = 0
    this.marks = new Uint8Array(SIZE)   // per slot: 0 quiet, 1 speech, 2 speech its echo can't explain
    this.echo = {lag: 0, gain: 0, sure: 0, power: 0, worst: 1}
    this.over = 0             // frames in a row clearly louder than the echo alone
    this.voice = 0            // how loud this person usually talks (heard while the agent is quiet)
    this.r = -1
    this.clean = 0; this.checked = 0
    this.unlike = 0           // voiced frames in a row unlike the agent's own voice
  }
  // How long after the agent's last frame its voice may still come back (ms).
  get tail() { return this.knowsEcho ? this.echo.lag * SLOT + 300 : this.clean >= CLEAN ? 0 : LAG_MAX * SLOT }
  get knowsEcho() { return this.echo.sure >= LEARNED }
  // One decoded frame. `out`: Curve of what the agent sent, or null when
  // nothing it said can be in this frame. `seq`: its packet number, when
  // known (places it on the sender's own 20 ms grid). Returns {k, voiced, echo}.
  hear(t, rms, out = null, seq) {
    // A frame that lost its number on a speaker already on the packet grid
    // stays on it (next number), never back on arrival time.
    const k = Number.isInteger(seq) ? this.heard.place(t, seq, rms)
      : this.heard.seq !== undefined ? this.heard.place(t, (this.heard.seq + 1) & 0xffff, rms) : this.heard.push(t, rms)
    this.#noise(rms)
    const voiced = rms > Math.max(ABS, this.floor * OVER)
    this.k = k
    this.voiced = voiced
    this.marks[k % SIZE] = voiced ? 1 : 0
    this.r = -1
    if (out && out.last >= 0 && k - out.last <= LAG_MAX + WINDOW) this.#compare(k, voiced, out)
    else if (voiced) { this.marks[k % SIZE] = 2; this.unlike = LASTS; this.voice += (this.voice ? 0.02 : 1) * (rms - this.voice) }
    this.out = out
    return {k, voiced, echo: voiced && this.r >= R_ECHO}
  }
  #noise(rms) {
    const a = this.recent
    a.push(rms)
    if (a.length > FLOOR_FRAMES) a.shift()
    if (a.length < STEADY) return
    let lo = Infinity, hi = 0, sum = 0
    for (let i = a.length - STEADY; i < a.length; i++) { const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; sum += v }
    if (hi < lo * STEADY_RANGE) { this.floor = sum / STEADY; return }
    let min = Infinity
    for (let i = 2; i < a.length; i++) min = Math.min(min, (a[i] + a[i - 1] + a[i - 2]) / 3)
    this.floor = min
  }
  #level(k) { return Math.max(0, this.heard.at(k) - this.floor) }
  // The agent's own level as a room gives it back: attack at once, ~100 ms tail.
  static #ring(out, k) { let m = out.at(k + 1), g = 1; for (let j = 0; j <= 8; j++, g *= 0.8) m = Math.max(m, out.at(k - j) * g); return m }
  // Energy heard / energy of its expected echo, last 15 slots, at the delay
  // (give or take 40 ms) that explains most of it; 0 while too little came.
  #excess(k, out) {
    const e = this.echo, floor = (this.floor * 1.2) ** 2 + ABS * ABS
    let x = 0, n = 0, best = 0
    for (let i = k - 14; i <= k; i++) if (this.heard.slots[i % SIZE] === i) { x += this.heard.levels[i % SIZE] ** 2; n++ }
    if (n < 12) return 0
    for (let d = -2; d <= 2; d++) {
      let y = 0
      for (let i = k - 14; i <= k; i++) if (this.heard.slots[i % SIZE] === i) y += e.power * Ear.#ring(out, i - e.lag + d) ** 2
      best = Math.max(best, y)
    }
    return x / (best + n * floor)
  }
  // Loud agent speech whose echo would have arrived by now and did not.
  #silence(k, out) {
    for (let i = Math.max(this.checked + 1, k - SIZE / 2); i <= k - LAG_MAX; i++) {
      this.checked = i
      if (out.at(i) < 0.05) continue
      let back = false
      for (let j = LAG_MIN; j <= LAG_MAX && !back; j++) back = this.heard.slots[(i + j) % SIZE] === i + j && this.marks[(i + j) % SIZE] > 0
      if (!back) this.clean = Math.min(500, this.clean + 1)
    }
  }
  #compare(k, voiced, out) {
    const e = this.echo
    this.#silence(k, out)
    if (!voiced) {
      // Its echo should be plain to hear by now and isn't (headphones on).
      if (e.sure && e.gain * out.at(k - e.lag) > 3 * Math.max(ABS, this.floor * OVER)) e.sure = Math.max(0, e.sure - 0.5)
      return
    }
    // Square-root levels once per frame, then one correlation per delay.
    const from = Math.max(k - WINDOW + 1, out.start), n = k - from + 1
    if (n < 5) { this.unlike++; this.marks[k % SIZE] = 2; return }
    const x = this.x ??= new Float64Array(WINDOW), y = this.y ??= new Float64Array(WINDOW + LAG_MAX)
    let sx = 0, xx = 0
    for (let i = 0; i < n; i++) { const v = this.#level(from + i); x[i] = Math.sqrt(v); sx += x[i]; xx += v }
    for (let i = 0; i < n + LAG_MAX; i++) y[i] = Math.sqrt(out.at(from - LAG_MAX + i))
    this.rs ??= new Float64Array(LAG_MAX + 1)
    let r = -1, lag = 0
    for (let l = LAG_MIN; l <= LAG_MAX; l++) {
      let sy = 0, yy = 0, xy = 0
      for (let i = 0, j = LAG_MAX - l; i < n; i++, j++) { sy += y[j]; yy += y[j] * y[j]; xy += x[i] * y[j] }
      const d = (xx - sx * sx / n) * (yy - sy * sy / n), v = this.rs[l] = d > 1e-9 ? (xy - sx * sy / n) / Math.sqrt(d) : 0
      if (v > r) { r = v; lag = l }
    }
    this.r = r; this.lag = lag
    const limit = this.knowsEcho ? R_KNOWN : this.clean >= CLEAN ? R_CLEAN : R_ECHO
    this.unlike = r < limit ? this.unlike + 1 : 0
    if (r >= R_LEARN && !this.over && this.count(BARGE.of, 1) >= 5) {
      // How loud it comes back: the upper quartile over its speech frames (a
      // voice gate or noise suppression swallows the quiet ones).
      const ratios = []
      for (let i = from; i <= k; i++) if (this.marks[i % SIZE] && this.heard.slots[i % SIZE] === i) { const v = Ear.#ring(out, i - lag); if (v > 0.005) ratios.push(this.#level(i) / v) }
      const gain = ratios.sort((a, b) => a - b)[Math.floor(ratios.length * 0.75)] ?? 0
      let xx2 = 0, yy2 = 0
      for (let i = from; i <= k; i++) if (this.heard.slots[i % SIZE] === i) { xx2 += this.#level(i) ** 2; yy2 += Ear.#ring(out, i - lag) ** 2 }
      const power = yy2 > 0 ? xx2 / yy2 : 0
      if (!e.sure || Math.abs(e.lag - lag) > 3) { if (e.sure > 5) e.sure -= 5; else { e.lag = lag; e.gain = gain; e.power = power; e.worst = 1; e.sure = 1 } }
      else { this.clean = 0; e.lag = lag; e.power += 0.15 * (power - e.power); e.gain += 0.15 * (gain - e.gain); e.sure = Math.min(50, e.sure + 1) }
    }
    // Louder than this speaker's echo has been so far, over the last 300 ms:
    // someone talks on top of it (at the echo's own level, long before the
    // curves stop matching).
    const q = this.#excess(k, out)
    if (this.knowsEcho && q > Math.max(e.power < FAINT ? EXCESS_FAINT : EXCESS, e.worst * 1.25)) this.over++
    else { this.over = 0; if (r >= 0.7 && e.sure > 2) e.worst = Math.max(q, e.worst - (e.worst - 1) * 0.002) }
    // Before its echo is known, what looks like one is never held against it.
    const own = e.gain * Ear.#ring(out, k - e.lag) * EXPLAINED + this.floor * OVER
    if (this.knowsEcho ? this.heard.at(k) > own : r < R_ECHO) this.marks[k % SIZE] = 2
  }
  // Speech starting with nothing else going on: its first slot, or null.
  starts() {
    if (!this.voiced || this.count(ONSET.of) < ONSET.need) return null
    for (let i = this.k - ONSET.of + 1; ; i++) if (this.heard.slots[i % SIZE] === i && this.marks[i % SIZE]) return {from: i - PREROLL}
  }
  // Was a whole turn speech, judged by what is now known of the noise?
  spoke(levels) { let c = 0; for (const v of levels) if (v > Math.max(ABS, this.floor * OVER) && ++c >= ONSET.need) return true; return false }
  // Frames of the last `n` slots marked at least `level`, since slot `from`.
  count(n, level = 1, from = 0) { let c = 0; for (let i = Math.max(from, this.k - n + 1, 0); i <= this.k; i++) if (this.heard.slots[i % SIZE] === i && this.marks[i % SIZE] >= level) c++; return c }
  // Is a person really talking (not noise, not the agent's echo), and since
  // which slot? `from`: only count frames since then (the reply's start).
  talking({need, of}, from = 0) {
    const over = this.knowsEcho && this.over >= OVERS
    if (!this.voiced || (this.unlike < LASTS && !over)) return null    // noise, or it follows the agent's own voice
    let level = 1, want = need
    if (over) want = BARGE.learned
    else if (this.knowsEcho && this.r >= -0.99 && this.rs) {
      // A listener known to bleed, while the agent's voice can be in what
      // they send: only what its echo can't explain counts. A person adds
      // level (marks 2, or `over`); a curve that merely stops matching does
      // not (a voice gate chopping the echo, its delay drifting a few
      // frames: QA alpha.10 RC3 H1, where every such frame was within the
      // echo's own level).
      level = 2; want = Math.min(need, BARGE.learned)
    }
    // Enough frames, and moving like speech does: a fan never heard before
    // holds one level.
    let c = 0, lo = Infinity, hi = 0
    for (let i = Math.max(from, this.k - of + 1, 0); i <= this.k; i++) if (this.heard.slots[i % SIZE] === i && this.marks[i % SIZE] >= level) { const v = this.heard.levels[i % SIZE]; c++; if (v < lo) lo = v; if (v > hi) hi = v }
    if (c < want || hi < lo * MOVES) return null
    // Far fainter than they ever talk: a faint echo the gate chopped up.
    if (this.r > -1 && hi < this.voice * FAR) return null
    // Back to where this speech began (gaps under 300 ms belong to it).
    let first = this.k, gap = 0
    for (let i = this.k; i > this.k - 75 && i >= from - PREROLL && gap < 15; i--) if (this.heard.slots[i % SIZE] === i && this.marks[i % SIZE] >= level) { first = i; gap = 0 } else gap++
    return {from: first - PREROLL}
  }
}
