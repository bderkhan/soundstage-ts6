// Settings search: reference ranking engine (design-settings-search-027).
// Ship as ui/settings-search-core.js (pure functions, no DOM, no network,
// no storage). ui/settings-search.js wires it to the dialog (contract §5).
// The plates in screens/ were rendered by running THIS file, so the ranking
// shown is the ranking the contract specifies.
import {TABS, CONCEPTS, ENTRIES} from './settings-index.js'

const W = {t: 10, a: 9, o: 7, sec: 5, tab: 4, d: 2}          // field weights
const STOP = new Set(['a', 'an', 'the', 'to', 'my', 'me', 'i', 'of', 'for', 'how', 'do', 'does', 'can',
  'is', 'where', 'setting', 'settings', 'option', 'options', 'change', 'enable', 'disable', 'turn', 'want', 'make', 'please'])
const THRESHOLD = 4, LIMIT = 40

// ---------- text ----------
const fold = s => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
// Words with their character spans in the ORIGINAL string (for <mark> ranges).
export function words(s) {
  const out = []
  for (const m of String(s).matchAll(/[\p{L}\p{N}]+/gu)) out.push({w: fold(m[0]), at: m.index, len: m[0].length})
  return out
}
const toks = s => words(s).map(x => x.w)

// Optimal string alignment distance, bailing out above `max`.
function osa(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2 = null, prev = Array.from({length: b.length + 1}, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c)
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      cur.push(v); if (v < best) best = v
    }
    if (best > max) return max + 1
    prev2 = prev; prev = cur
  }
  return prev[b.length]
}

// One query word against one field's words. Returns {q, i} (quality, word index).
function matchWord(w, f, short, fz = true) {
  let best = {q: 0, i: -1}
  const take = (q, i) => { if (q > best.q) best = {q, i} }
  for (let i = 0; i < f.length; i++) {
    const t = f[i]
    if (t === w) { take(1, i); continue }
    if (i + 1 < f.length && t + f[i + 1] === w) take(0.95, i)                 // "hotkey" vs "hot key"
    if (t.startsWith(w) && (w.length >= 2 || short)) take(0.6 + 0.3 * w.length / t.length, i)
    if (short) continue
    if (fz && w.length >= 4 && t.length >= 3 && t[0] === w[0]) {
      const d = osa(w, t, w.length >= 8 ? 2 : 1)
      if (d <= (w.length >= 8 ? 2 : 1)) take(0.6 - 0.05 * d, i)
    }
    if (w.length >= 3 && t.length > w.length && t.includes(w)) take(0.35, i)
  }
  return best
}
// A query term (one or more words, e.g. "push to talk") against a field.
function matchSeq(seq, f, short, fz = true) {
  if (seq.length === 1) { const m = matchWord(seq[0], f, short, fz); return {q: m.q, hits: m.i < 0 ? [] : [m.i]} }
  for (let i = 0; i + seq.length <= f.length; i++) {                          // consecutive phrase
    let ok = true
    for (let j = 0; j < seq.length && ok; j++) ok = j === seq.length - 1 ? f[i + j].startsWith(seq[j]) : f[i + j] === seq[j]
    if (ok) return {q: 1, hits: seq.map((_, j) => i + j)}
  }
  const joined = seq.join('')
  const at = f.indexOf(joined); if (at >= 0) return {q: 0.95, hits: [at]}
  let sum = 0; const hits = []                                                // all words, any order
  for (const w of seq) { const m = matchWord(w, f, short, fz); if (m.q < 0.6) return {q: 0, hits: []}; sum += m.q; hits.push(m.i) }
  return {q: 0.7 * sum / seq.length, hits}
}

// ---------- query ----------
const CONCEPT_TOKS = CONCEPTS.map(g => g.map(toks))
// Concept phrases are found first (so "do not disturb" survives), then stop
// words outside them are dropped (unless nothing else is left).
export function parse(query) {
  const q = toks(query)
  const spans = []
  for (let i = 0; i < q.length;) {
    let hit = null
    for (const group of CONCEPT_TOKS) for (const p of group) {           // longest concept phrase at i
      if (p.length && p.length <= q.length - i && p.every((w, j) => q[i + j] === w) && (!hit || p.length > hit.len)) hit = {group, len: p.length, p}
      else if (p.length > 1 && q[i] === p.join('') && !hit) hit = {group, len: 1, p}
    }
    if (hit) { spans.push({raw: q.slice(i, i + hit.len), alts: [{seq: hit.p, w: 1}, ...hit.group.filter(x => x !== hit.p).map(seq => ({seq, w: 0.9}))]}); i += hit.len }
    else { spans.push({raw: [q[i]], alts: [{seq: [q[i]], w: 1}], stop: STOP.has(q[i])}); i++ }
  }
  const kept = spans.filter(s => !s.stop)
  const terms = kept.length ? kept : spans
  const ws = terms.flatMap(t => t.raw)
  return {terms, norm: ws.join(' '), multi: ws.length > 1, short: ws.join('').length === 1}
}

// ---------- index ----------
const tabOf = Object.fromEntries(TABS.map(t => [t.key, t]))
function prep(e, env) {
  const lin = env.os === 'linux'
  const title = (lin && e.tl) || e.t, sec = (lin && e.secl) || e.sec || ''
  return {e, title, sec,
    f: {t: [toks(title)], a: (e.a || []).map(toks), o: (e.o || []).map(toks), sec: [toks(sec)], tab: [toks(tabOf[e.tab].name)], d: [toks(e.d || '')]}}
}

// ---------- gates: honest reasons, never hidden ----------
// env: {os:'windows'|'linux', wayland:bool, install:'nsis'|'portable'|'unsupported'|'deb'|'appimage'|'source',
//       connected:bool, on:(id)=>bool (live state of a req switch/choice), agentOpen:bool,
//       tabOff:(tabKey)=>bool (that feature's tab didn't mount in this copy)}
export function gateOf(e, env) {
  const g = e.gate || {}
  if (e.k !== 'info' && env.tabOff && env.tabOff(e.tab)) return {kind: 'os', off: true, text: 'Not available in this copy of Soundstage.'}
  if (g.install && ['portable', 'unsupported', 'source'].includes(env.install)) return {
    kind: 'os', text: {portable: 'Not available in the portable app.', unsupported: 'Not available in this copy of Soundstage.', source: 'Not available when running from source.'}[env.install]}
  if (g.os === 'windows' && env.os !== 'windows') return {kind: 'os', text: 'Windows only. Linux can’t hide windows from screen capture.'}
  if (g.os === 'wayland' && !(env.os === 'linux' && env.wayland)) return {kind: 'os', text: env.os === 'windows'
    ? 'Linux with Wayland only. On Windows, Global keys need no desktop setup.' : 'Wayland only. On X11, Global keys need no desktop setup.'}
  if (g.connected && !env.connected) return {kind: 'state', text: 'Connect to a server to change this.'}
  if (e.req && env.on && !env.on(e.req)) return {kind: 'state', text: e.reqt}
  if (e.k === 'agent' && !env.agentOpen) return {kind: 'state', text: 'Set for each agent. Pick one to change it.'}
  return null
}

// ---------- search ----------
const PREP = {}
export function search(query, env = {os: 'windows', install: 'nsis', connected: true}) {
  const p = parse(query)
  if (!p.terms.length) return {query, groups: [], count: 0, partial: false, suggest: null}
  const rows = PREP[env.os] || (PREP[env.os] = ENTRIES.map(e => prep(e, env)))   // tokenised once per OS, not per keystroke
  const run = (needAll) => {
    const out = []
    for (const r of rows) {
      let score = 0, matched = 0; const titleHits = new Set(), descHits = new Set(); let via = null, strong = false, loose = false
      for (const term of p.terms) {
        let best = {s: 0}
        for (const alt of term.alts) for (const [field, lists] of Object.entries(r.f)) {
          if (p.short && !['t', 'tab'].includes(field)) continue
          for (const list of lists) {
            const m = matchSeq(alt.seq, list, p.short, alt.w === 1)   // typo tolerance only for what was typed, never for synonyms
            const s = W[field] * m.q * alt.w
            if (s > best.s) best = {s, field, hits: m.hits, alt, q: m.q}
          }
        }
        if (best.s > 0) {
          matched++; score += best.s
          if (best.field === 't') best.hits.forEach(i => titleHits.add(i))
          if (best.field === 'd') best.hits.forEach(i => descHits.add(i))
          if (best.field === 'a' || best.field === 'o') via = via || best.field
          if (best.field !== 'd') strong = true
          if (best.q < 0.6) loose = true                                       // typo or mid-word match
        } else if (needAll) { score = 0; break }
      }
      if (!score) continue
      if (!needAll && matched < Math.ceil(p.terms.length / 2)) continue
      // Marks are collected separately from the score: every alternative that
      // clearly matches the title (or description) is underlined, so "ptt"
      // still marks "Push-to-talk key" even when an alias scored it.
      for (const term of p.terms) for (const alt of term.alts) {
        const mt = matchSeq(alt.seq, r.f.t[0], p.short, alt.w === 1); if (mt.q >= 0.6) mt.hits.forEach(i => titleHits.add(i))
        if (!p.short) { const md = matchSeq(alt.seq, r.f.d[0], false, false); if (md.q >= 0.8) md.hits.forEach(i => descHits.add(i)) }
      }
      const nt = r.f.t[0]
      if (p.multi && (' ' + nt.join(' ') + ' ').includes(' ' + p.norm)) score += 5      // the whole phrase, in order, in the title
      if (nt.length && nt.every((_, i) => titleHits.has(i))) score += 3                  // title fully matched
      if (r.f.a.some(a => a.join(' ') === p.norm)) score += 3                            // an alias said exactly
      if (strong && r.e.k === 'page') score += 3                                     // bonuses only for a title, synonym, option or tab match
      // An entry's own priority counts only when its title shows the match: a
      // synonym alone ("mute notifications") must not put "Quiet mode" above
      // "Mute & deafen sounds" for "mute" (VIS L5).
      if (strong && titleHits.size) score += r.e.p || 0
      const gate = gateOf(r.e, env)
      if (r.e.k === 'info') score *= 0.8
      else if (gate && gate.kind === 'os') score *= 0.92
      if (score < (strong ? THRESHOLD : 1.8)) continue
      out.push({id: r.e.id, e: r.e, tab: r.e.tab, title: r.title, sec: r.sec, score: +score.toFixed(2), titleHits: [...titleHits], descHits: [...descHits], gate, via, strong, loose})
    }
    return out
  }
  let hits = run(true), partial = false
  if (hits.some(h => h.strong)) hits = hits.filter(h => h.strong)   // descriptions only count when nothing else matches
  if (hits.some(h => !h.loose)) hits = hits.filter(h => !h.loose)   // typo tolerance only when the words as typed find nothing
  if (!hits.length && p.terms.length > 1) { hits = run(false); partial = hits.length > 0 }
  const order = Object.fromEntries(TABS.map((t, i) => [t.key, i]))
  const idx = Object.fromEntries(ENTRIES.map((e, i) => [e.id, i]))
  hits.sort((a, b) => b.score - a.score || order[a.tab] - order[b.tab] || idx[a.id] - idx[b.id])
  hits = hits.slice(0, LIMIT)
  const groups = []
  for (const h of hits) {
    let g = groups.find(x => x.tab === h.tab)
    if (!g) groups.push(g = {tab: h.tab, name: tabOf[h.tab].name, icon: tabOf[h.tab].icon, items: []})
    g.items.push(h)
  }
  // Groups keep the order of their best result, "Not in Settings" included: when
  // the honest answer is "it isn't a setting" (nickname, bans), it leads.
  if (!hits.length && !env.noFix) {                    // nothing at all: try the closest spelling once and say so
    const fix = didYouMean(p)
    if (fix) { const r = search(fix, {...env, noFix: true}); if (r.count) return {...r, query, corrected: fix} }
  }
  return {query, groups, count: hits.length, partial, corrected: null}
}

// Closest vocabulary word per query word (titles, aliases, options, tabs).
let VOCAB = null
function didYouMean(p) {
  VOCAB = VOCAB || [...new Set([...ENTRIES.flatMap(e => [e.t, ...(e.a || []), ...(e.o || []), tabOf[e.tab].name]), ...CONCEPTS.flat()].flatMap(toks).filter(w => w.length >= 3))]
  let changed = false
  const out = p.terms.flatMap(t => t.raw).map(w => {
    if (w.length < 3 || VOCAB.includes(w)) return w
    let best = null, bd = 9
    for (const v of VOCAB) { const d = osa(w, v, 2); if (d < bd || (d === bd && best && v.length < best.length)) { bd = d; best = v } }
    if (best && bd <= (w.length < 5 ? 1 : 2)) { changed = true; return best }
    return w
  })
  return changed ? out.join(' ') : null
}

// Character ranges to <mark> in a string, given word indices from search().
export function ranges(s, idx) {
  const ws = words(s), out = []
  for (const [a, b] of [...new Set(idx)].filter(i => ws[i]).map(i => [ws[i].at, ws[i].at + ws[i].len]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1]
    if (last && /^[\s\-/]*$/.test(s.slice(last[1], a))) last[1] = b    // "Push to talk" is one mark, not three
    else out.push([a, b])
  }
  return out
}
export {TABS, ENTRIES}
