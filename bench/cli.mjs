import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { collect, compareIds, directory, report } from '../dist/usage.mjs'
const [action, id, arg, thread, turn, archive] = process.argv.slice(2)
const root = directory()
const check = (ok, msg) => {
  if (!ok) throw Error(msg)
}
check(/^[\w-]{1,100}$/.test(id || ''), 'Use a unique report ID')
const write = (file, x) =>
  fs.writeFileSync(file, typeof x === 'string' ? x : JSON.stringify(x, null, 2), {
    flag: 'wx',
    mode: 0o600,
  })
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))
const hash = (data) => createHash('sha256').update(data).digest('hex')
const digest = (x) => hash(JSON.stringify(x))
fs.mkdirSync(root, { recursive: true, mode: 0o700 })
const file = path.join(root, id + '.manifest.json')
const result = path.join(root, id + '.json')
const cmdPath = arg ? path.resolve(arg) : ''
const skip =
  /^(?:\.git|node_modules|\.venv|\.pytest_cache|__pycache__|\.env(?:\..*)?|\.npmrc|\.netrc|.*\.(?:pfx|pem|key|sqlite3?|db|log))$/i
function tree(seed, dest) {
  const files = []
  function walk(dir) {
    for (const x of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (skip.test(x.name)) continue
      const f = path.join(dir, x.name),
        rel = path.relative(seed, f)
      check(
        !x.isSymbolicLink() && (x.isDirectory() || x.isFile()),
        'Use a clean source tree without links',
      )
      if (x.isDirectory()) {
        if (dest) fs.mkdirSync(path.join(dest, rel))
        walk(f)
      } else {
        files.push([rel.replaceAll('\\', '/'), hash(fs.readFileSync(f))])
        if (dest) fs.copyFileSync(f, path.join(dest, rel), fs.constants.COPYFILE_EXCL)
      }
    }
  }
  walk(seed)
  check(files.length, 'Empty source')
  return digest(files)
}
const inside = (p, f) => {
  const r = path.relative(p, f)
  return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep)
}
function load() {
  const m = read(file),
    cfg = read(cmdPath)
  check(
    m.config === hash(fs.readFileSync(cmdPath)) && m.workspace === fs.realpathSync(m.workspace),
    'Manifest or workspace mismatch',
  )
  return { m, cfg }
}
if (action === 'prepare') {
  const cfg = read(cmdPath),
    mode = thread
  check(
    ['pure', 'delegated'].includes(mode) &&
      cfg.prompt?.trim() &&
      cfg.environment?.trim() &&
      cfg.checks?.length,
    'Supply pure or delegated and a complete benchmark config',
  )
  const seed = fs.realpathSync(cfg.source),
    dest = path.join(fs.realpathSync(cfg.parent), id)
  check(
    !inside(seed, dest) &&
      !inside(seed, root) &&
      !inside(seed, cmdPath) &&
      !fs.existsSync(file) &&
      !fs.existsSync(result),
    'Use fresh paths and keep benchmark data outside source',
  )
  for (const c of cfg.checks)
    check(
      Array.isArray(c.argv) && c.argv.length && c.argv.every((x) => typeof x === 'string'),
      'Use explicit trusted argv',
    )
  fs.mkdirSync(dest)
  const source = tree(seed, dest)
  check(tree(dest) === source && tree(seed) === source, 'Source changed during preparation')
  const manifest = {
    mode,
    workspace: dest,
    source,
    prompt: hash(cfg.prompt),
    checks: digest(cfg.checks),
    environment: digest([cfg.environment, process.platform, os.arch(), process.version]),
    config: hash(fs.readFileSync(cmdPath)),
    created: Date.now(),
  }
  write(file, manifest)
  console.log(
    'Use a fresh thread in ' +
      dest +
      '\n' +
      (mode === 'pure' ? 'Use only Codex. No delegation.' : 'Use $dsh-supervisor.') +
      ' Work only in this copy. Do not inspect other runs or previous results.\n' +
      cfg.prompt,
  )
} else if (action === 'collect') {
  const { m, cfg } = load()
  check(thread && turn && !fs.existsSync(result), 'Specify a fresh thread and completed turn')
  const record = await collect(thread, { turn })
  check(record.workspaceHash === hash(m.workspace), 'Host turn must run in the prepared workspace')
  check(
    record.complete && record.available && record.start >= m.created,
    'Missing, stale or unfinished host turn',
  )
  let stats
  if (m.mode === 'delegated') {
    check(
      archive && path.basename(path.dirname(path.resolve(archive))) === thread,
      'Use the matching dsh_finish archive',
    )
    stats = read(path.join(archive, 'usage.json'))
    check(
      stats.runId === path.basename(archive) &&
        stats.workspaceHash === hash(m.workspace) &&
        stats.closed >= record.start &&
        stats.closed <= record.end,
      'Wrong archive or turn',
    )
    // Keep the run window and record the completed turn separately in the benchmark.
    stats = { ...stats, measurementStatus: record.invalid ? 'INCOMPLETE' : 'FINAL', turn: record.main }
  }
  const before = tree(m.workspace)
  const outcomes = cfg.checks.map((c) => {
    const res = spawnSync(c.argv[0], c.argv.slice(1), {
      cwd: m.workspace,
      windowsHide: true,
      timeout: (c.timeoutSec || 600) * 1000,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 ** 2,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    })
    const ok =
      !res.error &&
      res.status === 0 &&
      (!c.passPattern || new RegExp(c.passPattern, 'm').test(res.stdout + '\n' + res.stderr))
    return { code: res.status, ok }
  })
  const stable = before === tree(m.workspace)
  const data = report({ ...m, thread }, record, stable && outcomes.every((x) => x.ok), stats)
  write(result, { ...data, stable, outcomes })
  console.log(result, data.passed ? 'PASS' : 'FAIL', data.values)
} else if (action === 'compare') {
  const value = compareIds({ baseline: id, candidate: arg })
  const md = [
    '# A/B comparison',
    '',
    value.comparable ? 'Matched pair' : value.reasons.join(', '),
    '',
    '| Metric | Pure | Delegated | Saved % |',
    '|---|---:|---:|---:|',
    ...Object.entries(value.values).map(
      ([k, v]) => '| ' + [k, ...Object.values(v).map((n) => n ?? 'n/a')].join(' | ') + ' |',
    ),
  ].join('\n')
  console.log(md)
  if (thread) {
    write(path.resolve(thread + '.md'), md)
    write(path.resolve(thread + '.json'), value)
  }
} else throw Error('Use prepare, collect or compare')
