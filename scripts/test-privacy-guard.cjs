#!/usr/bin/env node
// Tests for scripts/privacy-guard.cjs. Builds throwaway git repos, ASARs and
// marker files in a temp dir and removes them at the end.
//   node scripts/test-privacy-guard.cjs
// Optional real inputs (skipped when absent):
//   PRIVACY_GUARD_PUBLIC_REPO  git checkout to check with --git and --staged
//                              (default: this script's checkout, if it is one)
//   PRIVACY_GUARD_REAL_ASAR    a released app.asar (read-only; a copy is checked)
//                              (default: <checkout>/release/linux-unpacked/resources/app.asar)
//   PRIVACY_GUARD_REAL_APPIMAGE  a released AppImage; its resources/app.asar is extracted and checked
//   PRIVACY_GUARD_RESULTS      write a JSON summary here
// Secret-looking samples are assembled from pieces so this file never matches.
'use strict'
const assert = require('node:assert/strict')
const { spawnSync, execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const asar = require('@electron/asar')
const guard = require('./privacy-guard.cjs')

const GUARD = path.join(__dirname, 'privacy-guard.cjs')
const CHECKOUT = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg026-test-'))
const home = path.join(tmp, 'home')
const emptyConfig = path.join(tmp, 'gitconfig')
fs.mkdirSync(home)
fs.writeFileSync(emptyConfig, '')

// Fixture runs never see the developer's markers, git config or CI flag.
const isoEnv = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig }
for (const k of ['SOUNDSTAGE_PRIVACY_MARKERS', 'CI', 'GITHUB_ACTIONS', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete isoEnv[k]
const sha = buf => createHash('sha256').update(buf).digest('hex')

const results = []
async function test (name, fn) {
  try {
    const note = await fn()
    if (note && note.skip) { results.push({ name, status: 'skip', why: note.skip }); console.log(`skip ${name} (${note.skip})`); return }
    results.push({ name, status: 'pass', ...(note || {}) }); console.log(`ok   ${name}`)
  } catch (err) {
    results.push({ name, status: 'fail', error: String(err.message).split('\n').slice(0, 6).join(' | ') })
    console.log(`FAIL ${name}\n     ${String(err.message).split('\n').slice(0, 8).join('\n     ')}`)
  }
}

const run = (args, { env = isoEnv, cwd = tmp } = {}) => {
  const r = spawnSync(process.execPath, [GUARD, ...args], { encoding: 'utf8', env, cwd })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const git = (repo, ...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { env: isoEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const write = (root, files) => { for (const [p, body] of Object.entries(files)) { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body) } }
function repo (files, { commit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'repo-'))
  git(dir, 'init', '-q')
  write(dir, { 'README.md': '# Fixture\n', ...files })
  git(dir, 'add', '-A')
  if (commit) git(dir, 'commit', '-q', '-m', 'fixture')
  return dir
}
async function pack (files) {
  const src = fs.mkdtempSync(path.join(tmp, 'asar-src-'))
  write(src, files)
  const out = `${src}.asar`
  await asar.createPackage(src, out)
  return out
}
const expectFail = (r, ...needles) => {
  assert.equal(r.code, 1, `expected exit 1, got ${r.code}\n${r.out}`)
  for (const s of needles) assert.ok(r.out.includes(s), `output lacks ${JSON.stringify(s)}\n${r.out}`)
}
const expectPass = r => assert.equal(r.code, 0, `expected exit 0, got ${r.code}\n${r.out}`)
const swapCase = s => [...s].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join('')

// Samples. Pieces are joined at runtime.
const SAMPLES = {
  'cgnat-address': 'const host = "100.' + '101.7.9"',
  'home-path': 'const dir = "/ho' + 'me/alice/project"',
  'windows-user-path': 'const dir = "C:\\\\Us' + 'ers\\\\alice\\\\AppData"',
  'private-key': '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
  'server-password-file': 'cat ~/.server' + '-password',
  'token-param': 'ts3server://h?tok' + 'en=' + 'Ab9+/'.repeat(5),
  'anthropic-key': 'k = "sk-' + 'ant-api03-' + 'x'.repeat(24) + '"',
  'openai-style-key': 'k = "sk-' + 'proj-' + 'Ab1'.repeat(8) + '"',
  'xai-key': 'k = "xai-' + 'Z9'.repeat(12) + '"'
}
const FORBIDDEN = ['AGENTS.md', 'SOUL.md', 'CLAUDE.md', 'PLAN.md', 'STATUS.md', 'DOCS.md', 'MEMORY.md', 'USER.md', 'SETUP_STATE.md',
  '.cursorrules', '.cursor/rules.mdc', '.claude/settings.json', '.hermes/config.yaml', 'lane.brief.md', 'work/plans/x/plan.md',
  'identity.bin', 'identities.bin', 'ai-agents.bin', 'server-passwords.bin', 'server-passwords-unreadable-1765000000000.bin',
  'server.pem', 'tls.key', '.env', '.env.local']

async function main () {
  await test('forbiddenReason: names, dirs, patterns, any case, either separator', () => {
    for (const p of FORBIDDEN) {
      for (const v of [p, p.toUpperCase(), p.toLowerCase(), `ui/deep/${p}`, `ui\\deep\\${swapCase(p)}`]) assert.ok(guard.forbiddenReason(v), v)
    }
    for (const ok of ['README.md', 'docs/guide.md', 'planning.md', 'ui/user.js', 'keyboard.js', 'environment.js', 'ui/plans.js', 'plan.mdx', 'LICENSE']) {
      assert.equal(guard.forbiddenReason(ok), null, ok)
    }
  })

  await test('clean fixture repo passes --git and --staged', () => {
    const dir = repo({ 'src/app.js': 'export const x = 1\n', 'docs/guide.md': '# Guide\nUse C:\\Users\\<name>\\ and /home/<user>/ here.\n',
      'ui/index.html': '<p>hello</p>\n', 'tests/fixtures/sample.txt': SAMPLES['cgnat-address'] + '\n' + SAMPLES['home-path'] + '\n',
      'src/ssrf.js': "block.addSubnet('100.64.0.0', 10) // 100.64.0.0 - 100.127.255.255\n" })
    expectPass(run(['--git', '--repo', dir]))
    write(dir, { 'src/more.js': 'export const y = 2\n' }); git(dir, 'add', '-A')
    expectPass(run(['--staged', '--repo', dir]))
    expectPass(run(['--git'], { cwd: path.join(dir, 'src') })) // repo found from a subdirectory
  })

  let nameCases = 0
  await test('forbidden names: root and nested, original/upper/lower case, --git fails', () => {
    for (const p of FORBIDDEN) {
      for (const v of [p, p.toUpperCase(), p.toLowerCase(), `src/deep/${p}`, `src/deep/${swapCase(p)}`]) {
        const dir = repo({ [v]: 'x\n' })
        expectFail(run(['--git', '--repo', dir]), `tracked: ${v}`)
        nameCases++
      }
    }
    return { cases: nameCases }
  })

  await test('forbidden names staged but not committed: --staged fails', () => {
    for (const v of ['AGENTS.md', 'ui/plan.md', 'src/.Claude/x.json', '.env.production']) {
      const dir = repo({}); write(dir, { [v]: 'x\n' }); git(dir, 'add', '-A')
      expectFail(run(['--staged', '--repo', dir]), `staged: ${v}`)
    }
    const fresh = repo({ 'MEMORY.md': 'x\n' }, { commit: false }) // no HEAD yet
    expectFail(run(['--staged', '--repo', fresh]), 'MEMORY.md')
  })

  await test('history-only forbidden files fail --git (deleted, renamed, side branch, merge)', () => {
    const deleted = repo({ 'AGENTS.md': 'x\n', 'docs/claude.md': 'y\n' })
    git(deleted, 'rm', '-q', 'AGENTS.md', 'docs/claude.md'); git(deleted, 'commit', '-q', '-m', 'rm')
    assert.equal(git(deleted, 'ls-files').includes('AGENTS'), false)
    expectFail(run(['--git', '--repo', deleted]), 'history: AGENTS.md', 'history: docs/claude.md')
    expectPass(run(['--staged', '--repo', deleted])) // the index itself is clean

    const renamed = repo({ 'PLAN.md': 'x\n' })
    git(renamed, 'mv', 'PLAN.md', 'notes.txt'); git(renamed, 'commit', '-q', '-m', 'mv')
    expectFail(run(['--git', '--repo', renamed]), 'history: PLAN.md')

    const branch = repo({})
    git(branch, 'checkout', '-q', '-b', 'side'); write(branch, { 'ops/STATUS.md': 'x\n' }); git(branch, 'add', '-A'); git(branch, 'commit', '-q', '-m', 's')
    git(branch, 'checkout', '-q', 'main')
    expectFail(run(['--git', '--repo', branch]), 'history: ops/STATUS.md')

    const merge = repo({})
    git(merge, 'checkout', '-q', '-b', 'side'); write(merge, { 'a.txt': 'a\n' }); git(merge, 'add', '-A'); git(merge, 'commit', '-q', '-m', 'a')
    git(merge, 'checkout', '-q', 'main'); write(merge, { 'b.txt': 'b\n' }); git(merge, 'add', '-A'); git(merge, 'commit', '-q', '-m', 'b')
    // Added in one merge and removed in another: no ordinary commit ever names it.
    git(merge, 'merge', '-q', '--no-commit', 'side'); write(merge, { 'SOUL.md': 'evil merge\n' }); git(merge, 'add', '-A'); git(merge, 'commit', '-q', '-m', 'm1')
    git(merge, 'checkout', '-q', '-b', 'side2'); write(merge, { 'c.txt': 'c\n' }); git(merge, 'add', '-A'); git(merge, 'commit', '-q', '-m', 'c')
    git(merge, 'checkout', '-q', 'main'); write(merge, { 'd.txt': 'd\n' }); git(merge, 'add', '-A'); git(merge, 'commit', '-q', '-m', 'd')
    git(merge, 'merge', '-q', '--no-commit', 'side2'); git(merge, 'rm', '-q', 'SOUL.md'); git(merge, 'commit', '-q', '-m', 'm2')
    git(merge, 'branch', '-q', '-D', 'side', 'side2')
    assert.equal(git(merge, 'log', '--all', '--name-only', '--format=').includes('SOUL.md'), false, 'fixture leaks outside merges')
    expectFail(run(['--git', '--repo', merge]), 'history: SOUL.md')
  })

  await test('generic content patterns fail --git and --staged with path:line only', () => {
    for (const [rule, sample] of Object.entries(SAMPLES)) {
      const dir = repo({ 'src/config.js': `// config\n${sample}\n` })
      const r = run(['--git', '--repo', dir])
      expectFail(r, `content: src/config.js:2 (${rule})`)
      assert.ok(!r.out.includes(sample.split('"')[1] || sample), `${rule}: matched text was printed`)
      const staged = repo({}); write(staged, { 'lib/x.txt': `a\nb\n${sample}\n` }); git(staged, 'add', '-A')
      expectFail(run(['--staged', '--repo', staged]), `content: lib/x.txt:3 (${rule})`)
    }
    // Unit-test fixtures may hold generic samples.
    expectPass(run(['--git', '--repo', repo({ 'tests/fixtures/all.txt': Object.values(SAMPLES).join('\n') })]))
  })

  const markerDir = path.join(tmp, 'private')
  const markerFile = path.join(markerDir, 'markers.txt')
  const M1 = 'secret-host.example', M2 = 'NightOwlPC'
  fs.mkdirSync(markerDir)
  fs.writeFileSync(markerFile, `# private\n\n${M1}\n  ${M2}  \n`)
  const noMarkerText = out => { for (const s of [M1, M2]) assert.ok(!out.toLowerCase().includes(s.toLowerCase()), `marker text printed:\n${out}`) }

  await test('private markers print path:line only, never the marker or line', () => {
    const line = 'connect to SECRET-HOST.example quickly'
    const dir = repo({ 'docs/notes.txt': `one\ntwo\n${line}\n`, 'tests/fixtures/f.txt': 'ok\nnightowlpc\n' })
    for (const r of [
      run(['--git', '--repo', dir, '--markers', markerFile]),
      run(['--git', '--repo', dir], { env: { ...isoEnv, SOUNDSTAGE_PRIVACY_MARKERS: markerFile } })
    ]) {
      expectFail(r, 'content: docs/notes.txt:3 (private marker)', 'content: tests/fixtures/f.txt:2 (private marker)')
      noMarkerText(r.out)
      assert.ok(!r.out.includes('connect to') && !r.out.includes('quickly'), 'line text printed')
    }
    // Default location: ~/.config/soundstage-dev/privacy-markers.txt
    const cfg = path.join(home, '.config', 'soundstage-dev')
    fs.mkdirSync(cfg, { recursive: true }); fs.copyFileSync(markerFile, path.join(cfg, 'privacy-markers.txt'))
    try { const r = run(['--git', '--repo', dir]); expectFail(r, 'docs/notes.txt:3'); noMarkerText(r.out) } finally { fs.rmSync(cfg, { recursive: true }) }
    expectPass(run(['--git', '--repo', dir])) // without markers the same repo is clean
  })

  await test('a path containing a private marker is redacted', () => {
    const dir = repo({ 'hosts/nightowlpc-setup.txt': 'x\n' })
    const r = run(['--git', '--repo', dir, '--markers', markerFile])
    expectFail(r, '<path redacted: private marker>')
    noMarkerText(r.out)
  })

  await test('markers file inside the repo, missing or too short: error exit 2', () => {
    const dir = repo({ 'notes/m.txt': `${M1}\n` })
    let r = run(['--git', '--repo', dir, '--markers', path.join(dir, 'notes/m.txt')])
    assert.equal(r.code, 2, r.out); noMarkerText(r.out)
    r = run(['--git', '--repo', dir, '--markers', path.join(tmp, 'nope.txt')]); assert.equal(r.code, 2, r.out)
    const short = path.join(markerDir, 'short.txt'); fs.writeFileSync(short, 'ab\n')
    r = run(['--git', '--repo', dir, '--markers', short]); assert.equal(r.code, 2, r.out); assert.ok(!/\bab\b/.test(r.out))
  })

  await test('usage errors exit 2', () => {
    for (const args of [[], ['--bogus'], ['--asar'], ['--dir', path.join(tmp, 'missing')], ['--git', '--repo', home]]) {
      assert.equal(run(args).code, 2, args.join(' '))
    }
  })

  await test('crafted ASARs with agent docs fail (ui/PLAN.md, AGENTS.md, lowercase, third-party)', async () => {
    const base = { 'main.mjs': 'export {}\n', 'ui/index.html': '<p></p>\n' }
    for (const p of ['ui/PLAN.md', 'AGENTS.md', 'ui/plan.md', 'node_modules/pkg/CLAUDE.md', 'ui/.cursor/rules', 'certs/dev.pem']) {
      const file = await pack({ ...base, [p]: 'x\n' })
      expectFail(run(['--asar', file]), `${path.basename(file)}/${p}`)
      assert.throws(() => guard.checkAsar(file), e => e.code === 'EPRIVACY' && e.findings.some(f => f.includes(p)))
    }
  })

  await test('ASAR content: our files scanned with path:line, third-party content not scanned', async () => {
    const file = await pack({ 'main.mjs': 'export {}\n', 'ui/app.js': `1\n2\n3\n4\n${SAMPLES['token-param']}\n`,
      'ui/hosts.js': `x\n${M2}\n`, 'node_modules/dep/README.md': `${SAMPLES['home-path']}\n` })
    const r = run(['--asar', file, '--markers', markerFile])
    expectFail(r, `${path.basename(file)}/ui/app.js:5 (token-param)`, `${path.basename(file)}/ui/hosts.js:2 (private marker)`)
    assert.ok(!r.out.includes('node_modules/dep/README.md'), r.out)
    noMarkerText(r.out)
  })

  await test('allowlisted third-party file by exact path + sha256: match passes, mismatch fails', async () => {
    const body = 'Third-party agent notes shipped by a dependency\n'
    const file = await pack({ 'main.mjs': 'export {}\n', 'node_modules/sdk/AGENTS.md': body, 'node_modules/sdk/THIRD_PARTY_NOTICES.md': 'notices\n' })
    const entry = 'node_modules/sdk/AGENTS.md'
    assert.equal(guard.checkAsar(file, { allow: [{ path: entry, sha256: sha(body) }] }).ok, true)
    assert.throws(() => guard.checkAsar(file, { allow: [{ path: entry, sha256: sha('other') }] }), e => e.findings.some(f => f.includes('sha256 mismatch')))
    assert.throws(() => guard.checkAsar(file, { allow: [{ path: 'node_modules/other/AGENTS.md', sha256: sha(body) }] }), /forbidden agents\.md/)
  })

  await test('clean crafted ASAR passes; checkAsar returns ok and is importable from ESM', async () => {
    const file = await pack({ 'main.mjs': 'export {}\n', 'ui/index.html': '<p></p>\n', 'ui/vendor/lib.js': 'x\n', 'node_modules/sdk/THIRD_PARTY_NOTICES.md': 'n\n' })
    expectPass(run(['--asar', file]))
    const res = guard.checkAsar(file)
    assert.equal(res.ok, true); assert.equal(res.entries, 8) // listPackage counts directories too
    const esm = `import g from ${JSON.stringify(require('node:url').pathToFileURL(GUARD).href)}; const r = g.checkAsar(${JSON.stringify(file)}); if (!r.ok) process.exit(3)`
    execFileSync(process.execPath, ['--input-type=module', '-e', esm], { env: isoEnv })
  })

  await test('--dir: forbidden names, content and nested *.asar inside an unpacked tree', async () => {
    const top = fs.mkdtempSync(path.join(tmp, 'unpacked-'))
    write(top, { 'LICENSE.txt': 'MIT\n', 'resources/icon.png': Buffer.from([137, 80, 78, 71, 0, 1]) })
    expectPass(run(['--dir', top]))
    fs.copyFileSync(await pack({ 'ui/PLAN.md': 'x\n' }), path.join(top, 'resources/app.asar'))
    expectFail(run(['--dir', top]), 'resources/app.asar/ui/PLAN.md')
    assert.throws(() => guard.checkDir(top), e => e.code === 'EPRIVACY')
    fs.rmSync(path.join(top, 'resources/app.asar'))
    write(top, { 'usr/share/doc/x/Status.md': 'x\n', 'etc/conf.txt': `${SAMPLES['private-key']}\n` })
    expectFail(run(['--dir', top]), 'dir: usr/share/doc/x/Status.md', 'content: etc/conf.txt:1 (private-key)')
  })

  await test('pre-commit hook refuses a staged agent doc and allows a clean commit', () => {
    const hooks = path.join(CHECKOUT, '.githooks')
    assert.ok(fs.statSync(path.join(hooks, 'pre-commit')).mode & 0o100 || process.platform === 'win32', 'hook not executable')
    const dir = repo({})
    git(dir, 'config', 'core.hooksPath', hooks)
    const head = git(dir, 'rev-parse', 'HEAD')
    write(dir, { 'ui/Agents.md': 'x\n' }); git(dir, 'add', '-A')
    assert.throws(() => git(dir, 'commit', '-q', '-m', 'bad'))
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
    git(dir, 'rm', '-q', '--cached', 'ui/Agents.md'); fs.rmSync(path.join(dir, 'ui/Agents.md'))
    write(dir, { 'ui/ok.js': 'ok\n' }); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'good')
    assert.notEqual(git(dir, 'rev-parse', 'HEAD'), head)
  })

  await test('--lint-sensitive warns but never fails', () => {
    const ui = path.join(tmp, 'lint-ui')
    write(ui, { 'index.html': '<span id="userUid"></span>\n<input class="address">\n<b id="uid2" data-sensitive="uid"></b>\n' })
    const r = run(['--lint-sensitive', ui])
    expectPass(r)
    assert.equal((r.out.match(/warning:/g) || []).length, 2, r.out)
  })

  await test('this checkout and this test file are clean (--dir, test file scanned as if not a test)', () => {
    // Dev dependencies never ship; the packaged ASAR tests cover what does.
    assert.equal(guard.checkDir(CHECKOUT, { markers: [], skipDirs: ['.git', 'node_modules', 'release'] }).ok, true)
    const report = new guard.Report([])
    report.content('src/not-a-test.cjs', fs.readFileSync(__filename))
    report.content('src/guard-copy.cjs', fs.readFileSync(GUARD))
    assert.deepEqual(report.findings, [])
  })

  // Real inputs, run with the caller's environment (real markers when configured).
  let publicRepo = process.env.PRIVACY_GUARD_PUBLIC_REPO
  if (!publicRepo) { try { execFileSync('git', ['-C', CHECKOUT, 'rev-parse'], { stdio: 'ignore' }); publicRepo = CHECKOUT } catch {} }
  await test('real repository passes --git and --staged', () => {
    if (!publicRepo) return { skip: 'PRIVACY_GUARD_PUBLIC_REPO not set and this checkout is not a git repo' }
    const g = run(['--git', '--repo', publicRepo], { env: process.env })
    const s = run(['--staged', '--repo', publicRepo], { env: process.env })
    expectPass(g); expectPass(s)
    return { git: g.out.trim(), staged: s.out.trim() }
  })

  const realAsar = process.env.PRIVACY_GUARD_REAL_ASAR || path.join(CHECKOUT, 'release/linux-unpacked/resources/app.asar')
  await test('real released app.asar (read-only copy) passes with 0 forbidden files and markers', () => {
    if (!fs.existsSync(realAsar)) return { skip: 'no released app.asar' }
    const before = sha(fs.readFileSync(realAsar))
    const copy = path.join(tmp, 'real-app.asar')
    fs.copyFileSync(realAsar, copy)
    const res = guard.checkAsar(copy)
    const r = run(['--asar', copy], { env: process.env })
    expectPass(r)
    assert.equal(sha(fs.readFileSync(realAsar)), before, 'source ASAR changed')
    return { sha256: before, entries: res.entries, scanned: res.scanned, cli: r.out.trim() }
  })

  const appImage = process.env.PRIVACY_GUARD_REAL_APPIMAGE
  await test('app.asar extracted from the real AppImage passes (as scripts/linux.mjs does)', () => {
    if (!appImage || !fs.existsSync(appImage)) return { skip: 'PRIVACY_GUARD_REAL_APPIMAGE not set' }
    const before = sha(fs.readFileSync(appImage))
    const work = fs.mkdtempSync(path.join(tmp, 'appimage-'))
    execFileSync(appImage, ['--appimage-extract', 'resources/app.asar'], { cwd: work, stdio: 'ignore' })
    const extracted = path.join(work, 'squashfs-root/resources/app.asar')
    const res = guard.checkAsar(extracted)
    const same = fs.existsSync(realAsar) ? sha(fs.readFileSync(extracted)) === sha(fs.readFileSync(realAsar)) : null
    // The whole extracted image, as the CI "Open the built AppImage" step checks it.
    const full = fs.mkdtempSync(path.join(tmp, 'appimage-full-'))
    execFileSync(appImage, ['--appimage-extract'], { cwd: full, stdio: 'ignore' })
    const r = run(['--dir', path.join(full, 'squashfs-root')], { env: process.env })
    expectPass(r)
    assert.equal(sha(fs.readFileSync(appImage)), before, 'AppImage changed')
    return { entries: res.entries, scanned: res.scanned, sha256: sha(fs.readFileSync(extracted)), sameAsLinuxUnpacked: same, fullTree: r.out.trim() }
  })
}

main().catch(err => { results.push({ name: 'harness', status: 'fail', error: String(err && err.stack) }); console.log(err) }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  const removed = !fs.existsSync(tmp)
  const count = s => results.filter(r => r.status === s).length
  const summary = { pass: count('pass'), fail: count('fail') + (removed ? 0 : 1), skip: count('skip'), tempDir: tmp, tempRemoved: removed, results }
  if (process.env.PRIVACY_GUARD_RESULTS) fs.writeFileSync(process.env.PRIVACY_GUARD_RESULTS, JSON.stringify(summary, null, 2) + '\n')
  console.log(`\n${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped; temp ${removed ? 'removed' : 'NOT removed'}`)
  process.exitCode = summary.fail ? 1 : 0
})
