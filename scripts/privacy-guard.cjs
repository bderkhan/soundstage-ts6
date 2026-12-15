#!/usr/bin/env node
// Privacy guard: keep agent docs, private notes, keys and private host
// markers out of the public repo, its history and the packaged app.
// CommonJS, Node stdlib only (plus @electron/asar for --asar, loaded lazily).
//
//   node scripts/privacy-guard.cjs --git              tracked files, full history, tracked contents
//   node scripts/privacy-guard.cjs --staged           index names + staged contents (pre-commit)
//   node scripts/privacy-guard.cjs --asar <app.asar>  packaged entries + our own text entries
//   node scripts/privacy-guard.cjs --dir <path>       unpacked or extracted trees (*.asar inside too)
//   options: --repo <dir>  --markers <file>  --lint-sensitive [dir]
//
// Private markers (hostnames, domains, machine names) live OUTSIDE the repo:
// --markers <file>, else $SOUNDSTAGE_PRIVACY_MARKERS, else
// ~/.config/soundstage-dev/privacy-markers.txt when present. One marker per
// line, '#' comments, case-insensitive. A match prints path:line only, never
// the marker or the matched text. Exit 0 = clean, 1 = findings, 2 = error.
'use strict'
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const MAX_TEXT = 2 * 1024 * 1024
const FORBIDDEN_NAMES = new Set(['agents.md', 'soul.md', 'claude.md', 'plan.md', 'status.md', 'docs.md', 'memory.md',
  'user.md', 'setup_state.md', '.cursorrules', 'identity.bin', 'identities.bin', 'ai-agents.bin', 'server-passwords.bin'])
const FORBIDDEN_DIRS = new Set(['.cursor', '.claude', '.hermes'])
const FORBIDDEN_PATTERNS = [
  [/\.brief\.md$/i, '*.brief.md'],
  [/\.pem$/i, '*.pem'],
  [/\.key$/i, '*.key'],
  [/^server-passwords-unreadable-.*\.bin$/i, 'server-passwords-unreadable-*.bin'],
  [/^\.env/i, '.env*']
]
// Third-party files that would otherwise trip a name rule: exact path + sha256.
// Example shape: { path: 'node_modules/<pkg>/AGENTS.md', sha256: '<hex>' }
const ALLOWLIST = []

// Generic content rules. Built so this file never matches itself.
const PLACEHOLDER_USERS = new Set(['user', 'username', 'runner', 'you', 'yourname', 'name', 'me', 'example'])
const PUBLIC_WIN_USERS = new Set(['public', 'default', 'default user', 'all users', ...PLACEHOLDER_USERS])
const CONTENT_RULES = [
  // 100.64.0.0/10 base and end are network constants (SSRF block lists), not hosts.
  ['cgnat-address', /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?!\.?\d)/g,
    m => m === '100.64.0.0' || m === '100.127.255.255'],
  ['home-path', /(?<![\w.%-])\/home\/([A-Za-z0-9._-]+)\//g, (m, user) => PLACEHOLDER_USERS.has(user.toLowerCase())],
  ['windows-user-path', /\b[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)([^\\/\s"'`<>:*?|%$]+)[\\/]/gi,
    (m, user) => PUBLIC_WIN_USERS.has(user.toLowerCase())],
  ['private-key', new RegExp('-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}', 'g')],
  ['server-password-file', new RegExp('\\.server' + '-password\\b', 'gi')],
  ['token-param', /token=[A-Za-z0-9+/=_-]{20,}/gi],
  ['anthropic-key', new RegExp('\\bsk-' + 'ant-[A-Za-z0-9_-]{20,}', 'g')],
  ['openai-style-key', new RegExp('\\bsk-' + '(?!ant-)[A-Za-z0-9_-]{20,}', 'g')],
  ['xai-key', new RegExp('\\bxai-' + '[A-Za-z0-9_-]{20,}', 'g')]
]
// Unit-test fixtures may carry generic samples; private markers apply everywhere.
const TEST_PATH = /(^|\/)(tests?|__tests__|fixtures?)\/|(^|\/)test-[^/]*\.[cm]?js$|\.(test|spec)\.[cm]?[jt]s$/i
const THIRD_PARTY = /(^|\/)node_modules\//

const norm = p => String(p).replace(/\\/g, '/').replace(/^\.?\/+/, '')

// Why a path is forbidden, or null. Case-insensitive, any depth, any separator.
function forbiddenReason (p) {
  const parts = norm(p).split('/').filter(Boolean)
  const base = (parts[parts.length - 1] || '').toLowerCase()
  for (const dir of parts) if (FORBIDDEN_DIRS.has(dir.toLowerCase())) return `${dir.toLowerCase()}/`
  if (FORBIDDEN_NAMES.has(base)) return base
  for (const [re, label] of FORBIDDEN_PATTERNS) if (re.test(base)) return label
  const plans = parts.findIndex(s => s.toLowerCase() === 'plans')
  if (plans >= 0 && plans < parts.length - 1 && base === 'plan.md') return '**/plans/**/plan.md'
  return null
}

function loadMarkers (file) {
  let source = file
  if (!source && process.env.SOUNDSTAGE_PRIVACY_MARKERS) source = process.env.SOUNDSTAGE_PRIVACY_MARKERS
  if (!source) {
    const fallback = path.join(os.homedir(), '.config', 'soundstage-dev', 'privacy-markers.txt')
    if (!fs.existsSync(fallback)) return { file: null, markers: [] }
    source = fallback
  }
  source = path.resolve(source)
  let text
  try { text = fs.readFileSync(source, 'utf8') } catch { throw usage('cannot read the markers file') }
  const markers = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))
  if (markers.some(m => m.length < 3)) throw usage('markers must be at least 3 characters')
  return { file: source, markers: markers.map(m => m.toLowerCase()) }
}

const usage = msg => Object.assign(Error(msg), { usage: true })

class Report {
  constructor (markers = []) { this.markers = markers; this.findings = []; this.warnings = []; this.seen = new Set() }
  // A path that itself contains a private marker is never printed.
  show (p) { const low = norm(p).toLowerCase(); return this.markers.some(m => low.includes(m)) ? '<path redacted: private marker>' : norm(p) }
  add (kind, where, why) {
    const line = `${kind}: ${where} (${why})`
    if (!this.seen.has(line)) { this.seen.add(line); this.findings.push(line) }
  }
  // extra.key: the path inside the archive or tree, matched exactly against the allowlist.
  name (kind, p, extra = {}) {
    const why = forbiddenReason(p)
    if (why) {
      const key = norm(extra.key ?? p)
      const allowed = ALLOWLIST.concat(extra.allow || []).find(a => norm(a.path) === key)
      if (!allowed) return this.add(kind, this.show(p), `forbidden ${why}`)
      const sha = extra.sha256 ? extra.sha256() : null
      if (sha !== allowed.sha256.toLowerCase()) return this.add(kind, this.show(p), `allowlisted ${why} but sha256 mismatch`)
    }
    if (this.markers.length && norm(p).toLowerCase().split('/').some(seg => this.markers.some(m => seg.includes(m)))) {
      this.add(kind, this.show(p), 'path matches a private marker')
    }
  }
  // Scan one text blob; prints path:line and the rule name only.
  content (p, buf) {
    if (!buf || buf.length > MAX_TEXT || buf.includes(0)) return false
    const rel = norm(p), generic = !TEST_PATH.test(rel)
    const lines = buf.toString('utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (generic) {
        for (const [rule, re, exempt] of CONTENT_RULES) {
          re.lastIndex = 0
          for (const m of line.matchAll(re)) if (!exempt || !exempt(...m)) { this.add('content', `${this.show(rel)}:${i + 1}`, rule); break }
        }
      }
      if (this.markers.length) {
        const low = line.toLowerCase()
        if (this.markers.some(m => low.includes(m))) this.add('content', `${this.show(rel)}:${i + 1}`, 'private marker')
      }
    }
    return true
  }
}

const git = (repo, args, opts = {}) => execFileSync('git', ['-C', repo, '-c', 'core.quotePath=false', ...args],
  { maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...opts })
const zsplit = buf => buf.toString('utf8').split('\0').filter(Boolean)

function repoRoot (dir) {
  try { return git(dir, ['rev-parse', '--show-toplevel']).toString().trim() } catch { throw usage(`not a git repository: ${dir}`) }
}

// Read blobs from the index (":path") in one git process. Skips >2 MB and non-blobs.
function indexBlobs (repo, paths) {
  const want = paths.filter(p => !p.includes('\n'))
  if (!want.length) return new Map()
  const input = want.map(p => `:${p}\n`).join('')
  const sizes = git(repo, ['cat-file', '--batch-check'], { input }).toString().split('\n')
  const small = want.filter((p, i) => { const [, type, size] = (sizes[i] || '').split(' '); return type === 'blob' && Number(size) <= MAX_TEXT })
  const out = new Map()
  if (!small.length) return out
  const raw = git(repo, ['cat-file', '--batch'], { input: small.map(p => `:${p}\n`).join('') })
  let at = 0
  for (const p of small) {
    const nl = raw.indexOf(10, at)
    const size = Number(raw.subarray(at, nl).toString().split(' ')[2])
    out.set(p, raw.subarray(nl + 1, nl + 1 + size))
    at = nl + 1 + size + 1
  }
  return out
}

function markersInside (repo, markerFile) {
  if (!markerFile) return false
  const real = p => (fs.realpathSync.native || fs.realpathSync)(p)
  const a = real(repo), b = real(markerFile)
  const rel = process.platform === 'win32'
    ? path.relative(a.toLowerCase(), b.toLowerCase())
    : path.relative(a, b)
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

function checkGit (dir, report) {
  const repo = repoRoot(dir)
  const tracked = zsplit(git(repo, ['ls-files', '-z']))
  for (const p of tracked) report.name('tracked', p)
  // -m shows merge diffs, --no-renames lists both sides, --all covers every ref and the stash.
  const history = new Set(zsplit(git(repo, ['log', '--all', '-m', '--no-renames', '--name-only', '--format=', '-z'])))
  for (const p of history) if (!tracked.includes(p)) report.name('history', p)
  const blobs = indexBlobs(repo, tracked)
  for (const [p, buf] of blobs) report.content(p, buf)
  if (git(repo, ['rev-parse', '--is-shallow-repository']).toString().trim() === 'true') {
    const msg = 'shallow clone: history check is incomplete (use fetch-depth: 0)'
    if (process.env.CI) report.add('history', '<repository>', msg); else report.warnings.push(msg)
  }
  return { repo, tracked: tracked.length, history: history.size, scanned: blobs.size }
}

function checkStaged (dir, report) {
  const repo = repoRoot(dir)
  const index = zsplit(git(repo, ['ls-files', '-z']))
  for (const p of index) report.name('index', p)
  let staged
  try { staged = zsplit(git(repo, ['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '--no-renames', '-z'])) } catch {
    staged = index // no commit yet: everything in the index is staged
  }
  for (const p of staged) report.name('staged', p)
  const blobs = indexBlobs(repo, staged)
  for (const [p, buf] of blobs) report.content(p, buf)
  return { repo, index: index.length, staged: staged.length, scanned: blobs.size }
}

function scanAsar (asarPath, opts = {}) {
  const asar = require('@electron/asar')
  const report = opts.report || new Report(opts.markers || loadMarkers(opts.markersFile).markers)
  const file = path.resolve(asarPath)
  if (!fs.statSync(file).isFile()) throw usage(`not an ASAR file: ${asarPath}`)
  const label = opts.label || norm(path.basename(file))
  let entries = 0, scanned = 0
  try {
    for (const raw of asar.listPackage(file, {})) {
      const p = norm(raw)
      if (!p) continue
      entries++
      // @electron/asar walks the header with path.sep, so use native separators.
      const native = p.split('/').join(path.sep)
      let st
      try { st = asar.statFile(file, native, false) } catch { st = {} }
      const isFile = 'size' in st && !('files' in st) && !('link' in st)
      const read = () => asar.extractFile(file, native, false)
      report.name('asar', `${label}/${p}`, { key: p, allow: opts.allow,
        sha256: () => isFile ? createHash('sha256').update(read()).digest('hex') : null })
      // Our own files only: third-party code is checked by name, not content.
      if (isFile && st.size <= MAX_TEXT && !THIRD_PARTY.test(p)) {
        let buf
        try { buf = read() } catch { report.add('asar', `${label}/${p}`, 'entry could not be read'); continue }
        if (report.content(`${label}/${p}`, buf)) scanned++
      }
    }
  } finally { asar.uncache(file) }
  return { report, entries, scanned }
}

function scanDir (root, report, opts = {}) {
  const top = path.resolve(root)
  if (!fs.statSync(top).isDirectory()) throw usage(`not a directory: ${root}`)
  let files = 0, scanned = 0, asars = 0
  const skip = new Set(opts.skipDirs || ['.git'])
  const walk = dir => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name), rel = norm(path.relative(top, full))
      files++
      report.name('dir', rel, { key: rel, allow: opts.allow, sha256: () => ent.isFile() ? createHash('sha256').update(fs.readFileSync(full)).digest('hex') : null })
      if (ent.isDirectory()) { if (!skip.has(ent.name)) walk(full); continue }
      if (!ent.isFile()) continue // symlinks are checked by name, never followed
      if (/\.asar$/i.test(ent.name)) { scanAsar(full, { report, label: rel, allow: opts.allow }); asars++; continue }
      if (THIRD_PARTY.test(rel)) continue
      const size = fs.statSync(full).size
      if (size <= MAX_TEXT && report.content(rel, fs.readFileSync(full))) scanned++
    }
  }
  walk(top)
  return { files, scanned, asars }
}

// Warn-only lint: HTML tags whose id/class mention uid/address/password without data-sensitive.
function lintSensitive (dir) {
  const warnings = []
  const walk = d => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (ent.isDirectory() && ent.name !== 'node_modules' && ent.name !== 'vendor') walk(full)
      else if (ent.isFile() && /\.html?$/i.test(ent.name)) {
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          for (const [tag] of line.matchAll(/<[a-z][^>]*>/gi)) {
            if (/\b(id|class)\s*=\s*["'][^"']*(uid|address|password)/i.test(tag) && !/\bdata-sensitive\b/i.test(tag)) {
              warnings.push(`${norm(path.relative(process.cwd(), full))}:${i + 1}`)
            }
          }
        })
      }
    }
  }
  walk(path.resolve(dir))
  return warnings
}

const fail = (report, what) => Object.assign(Error(`privacy guard failed for ${what}:\n  ${report.findings.join('\n  ')}`),
  { code: 'EPRIVACY', findings: report.findings.slice() })

// For build hooks (afterPack, scripts/linux.mjs): throws on any finding, so a
// caller that ignores the return value still fails closed.
function checkAsar (asarPath, opts = {}) {
  const { report, entries, scanned } = scanAsar(asarPath, opts)
  if (report.findings.length) throw fail(report, asarPath)
  return { ok: true, entries, scanned, findings: [] }
}

function checkDir (dirPath, opts = {}) {
  const report = new Report(opts.markers || loadMarkers(opts.markersFile).markers)
  const stats = scanDir(dirPath, report, opts)
  if (report.findings.length) throw fail(report, dirPath)
  return { ok: true, ...stats, findings: [] }
}

function main (argv) {
  const modes = [], opts = { repo: process.cwd() }
  let markersFile = null, lint = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], value = () => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw usage(`${a} needs a value`); return argv[++i] }
    if (a === '--git' || a === '--staged') modes.push([a.slice(2)])
    else if (a === '--asar' || a === '--dir') modes.push([a.slice(2), value()])
    else if (a === '--repo') opts.repo = value()
    else if (a === '--markers') markersFile = value()
    else if (a === '--lint-sensitive') lint = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : 'ui'
    else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 17).join('\n')); return 0 }
    else throw usage(`unknown argument: ${a}`)
  }
  if (!modes.length && !lint) throw usage('choose --git, --staged, --asar <file>, --dir <path> or --lint-sensitive')
  const { file, markers } = loadMarkers(markersFile)
  const report = new Report(markers)
  const summary = []
  for (const [mode, arg] of modes) {
    if ((mode === 'git' || mode === 'staged') && markersInside(repoRoot(opts.repo), file)) {
      throw usage('the markers file is inside the repository; keep it outside the repo')
    }
    if (mode === 'git') { const s = checkGit(opts.repo, report); summary.push(`git: ${s.tracked} tracked, ${s.history} history paths, ${s.scanned} scanned`) }
    if (mode === 'staged') { const s = checkStaged(opts.repo, report); summary.push(`staged: ${s.staged} staged of ${s.index}, ${s.scanned} scanned`) }
    if (mode === 'asar') { const s = scanAsar(arg, { report }); summary.push(`asar: ${s.entries} entries, ${s.scanned} scanned`) }
    if (mode === 'dir') { const s = scanDir(arg, report); summary.push(`dir: ${s.files} entries, ${s.scanned} scanned, ${s.asars} asar`) }
  }
  if (lint) for (const w of lintSensitive(lint)) console.warn(`privacy-guard: warning: ${w} (sensitive id/class without data-sensitive)`)
  for (const w of report.warnings) console.warn(`privacy-guard: warning: ${w}`)
  const where = [...summary, markers.length ? `${markers.length} private markers` : 'no private markers'].join('; ')
  if (report.findings.length) {
    console.error(`privacy-guard: FAIL (${where})`)
    for (const f of report.findings) console.error(`  ${f}`)
    console.error(`privacy-guard: ${report.findings.length} problem(s)`)
    return 1
  }
  console.log(`privacy-guard: ok (${where})`)
  return 0
}

module.exports = { checkAsar, checkDir, scanAsar, forbiddenReason, loadMarkers, lintSensitive, main, Report, ALLOWLIST }

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)) } catch (err) {
    // Never echo file contents or markers here: the message is ours, not data.
    console.error(`privacy-guard: error: ${err.usage ? err.message : err.code === 'EPRIVACY' ? err.message : (err.message || err).toString().split('\n')[0]}`)
    process.exitCode = 2
  }
}
