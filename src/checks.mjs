import { diagnose, intact, classify } from './diagnostics.mjs'
import { scrub } from './cache.mjs'
import { Worker } from 'node:worker_threads'
import { testResults } from './results.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { monitor } from './verification/progress.mjs'
import { spawn } from 'node:child_process'
import { need, win, save, json } from './dsh/util.mjs'

const digest = (value) => createHash('sha256').update(value).digest('hex')
export const within = (parent, file) => {
  const rel = path.relative(parent, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}
export function validate(plan, dir) {
  need(Array.isArray(plan.phases) && plan.phases.length, 'Missing phases')
  for (const c of Object.values(plan.checks || {})) if (c.baseline === 'auto') c.baseline = 'pytest'
  const ids = new Map(),
    lanes = new Map()
  plan.maxParallel ??= 4
  need(
    Number.isInteger(plan.maxParallel) && plan.maxParallel >= 1 && plan.maxParallel <= 4,
    'maxParallel must be 1..4',
  )
  const root = fs.realpathSync(path.resolve(dir, plan.repo))
  for (const p of plan.phases) {
    need(
      typeof p.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(p.id) && !ids.has(p.id),
      'Duplicate/invalid phase',
    )
    ids.set(p.id, p)
    p.after ??= []
    p.lane ??= 'main'
    p.checks ??= []
    p.brief ??= p.id + '.md'
    need(
      typeof p.lane === 'string' &&
        /^[\w-]+$/.test(p.lane) &&
        Array.isArray(p.after) &&
        Array.isArray(p.checks) &&
        Array.isArray(p.writes) &&
        Array.isArray(p.resources ?? []),
      'Invalid phase ' + p.id,
    )
    p.cwd = fs.realpathSync(path.resolve(root, p.cwd || '.'))
    need(!within(p.cwd, dir) && !within(dir, p.cwd), 'Run directory must be separate from the workspace')
    need(!lanes.has(p.lane) || lanes.get(p.lane) === p.cwd, 'One workspace per lane')
    lanes.set(p.lane, p.cwd)
    need(within(dir, path.resolve(dir, p.brief)), 'Brief outside run')
    need(
      Array.isArray(p.selfChecks ?? []) && Array.isArray(p.transient ?? []),
      'Expected arrays for selfChecks and transient',
    )
    for (const name of p.transient || [])
      need(
        typeof name === 'string' &&
          name.split('/').every((part) => part && !['.', '..'].includes(part) && !/[\\:*?]/.test(part)),
        'Expected relative transient directory',
      )
    for (const [keys, registry] of [
      [p.checks, plan.checks],
      [p.selfChecks || [], plan.selfChecks],
    ])
      for (const key of keys) {
        const c = registry?.[key]
        need(
          Array.isArray(c?.argv) && c.argv.length && c.argv.every((x) => typeof x === 'string'),
          'Unknown check ' + key,
        )
        need(
          c.covers == null || (Array.isArray(c.covers) && c.covers.every((x) => typeof x === 'string')),
          'Invalid covers',
        )
        need(
          !c.baseline ||
            (['pytest', 'auto'].includes(c.baseline) && (!c.format || c.format === 'pytest')),
          'Only pytest supports baseline comparison',
        )
        if (c.passPattern) new RegExp(c.passPattern, 'm')
        need(
          !c.requireTests || c.passPattern || c.format || c.baseline,
          'Specify a positive passPattern for test collection',
        )
      }
  }
  const seen = new Set(),
    visiting = new Set()
  function visit(id) {
    if (seen.has(id)) return
    need(ids.has(id) && !visiting.has(id), 'Missing/circular dependency ' + id)
    visiting.add(id)
    ids.get(id).after.forEach(visit)
    visiting.delete(id)
    seen.add(id)
  }
  ids.forEach((p) => visit(p.id))
  return plan
}
export function conflict(a, b) {
  return (
    a.lane === b.lane ||
    within(a.cwd, b.cwd) ||
    within(b.cwd, a.cwd) ||
    a.resources?.some((r) => b.resources?.includes(r))
  )
}
// File enumeration, hashing and stability checks never occupy the MCP event loop.
export function snapshot(root, options = {}) {
  const { signal, onProgress, writes = [], stable = false, config = {} } = options
  const settings = {
    maxFiles: 200000,
    maxHashBytes: 512 * 1024 * 1024,
    timeoutSec: 60,
    quietMs: 500,
    dataDirs: ['storage', 'runtime', 'logs', 'download', 'downloads', 'cache', 'tmp'],
    fullHash: false,
    ...config,
  }
  for (const key of ['maxFiles', 'maxHashBytes', 'timeoutSec', 'quietMs'])
    need(Number.isSafeInteger(settings[key]) && settings[key] > 0, 'Invalid workspace.' + key)
  need(settings.timeoutSec <= 120, 'Keep workspace.timeoutSec within the host deadline (1..120)')
  need(
    Array.isArray(settings.dataDirs) &&
      settings.dataDirs.every((x) => typeof x === 'string' && /^[\w.-]+$/.test(x)),
    'Use top-level data directory names',
  )
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('Scan cancelled'))
    const worker = new Worker(new URL('./snapshot-worker.mjs', import.meta.url), {
      workerData: { root, writes, settings, stable },
      execArgv: [],
    })
    let finished = false
    function done(err, files) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      void worker.terminate()
      if (err) reject(err)
      else resolve(files)
    }
    const cancel = () => done(Error('Scan cancelled'))
    const timer = setTimeout(
      () =>
        done(
          Error(
            'SCAN_BUDGET: Scan deadline reached. Use a clean source workspace or tune workspace limits.',
          ),
        ),
      settings.timeoutSec * 1000,
    )
    signal?.addEventListener('abort', cancel, { once: true })
    worker.on('error', done)
    worker.on('exit', () => done(Error('Snapshot worker exited before completing')))
    worker.on('message', (msg) => {
      if (finished) return
      if (msg.stats) onProgress?.(msg.stats)
      else done(msg.error ? Error(msg.error) : null, msg.files)
    })
  })
}

export const fingerprint = (files) => digest(JSON.stringify(files))
export function changes(before, after, writes) {
  const all = new Set([...Object.keys(before), ...Object.keys(after)])
  const changed = [...all].filter(
    (k) => !Object.hasOwn(before, k) || !Object.hasOwn(after, k) || before[k] !== after[k],
  )
  const outside = changed.filter(
    (k) =>
      !writes.some((w) => w === '**' || w === k || (w.endsWith('/**') && k.startsWith(w.slice(0, -2)))),
  )
  return { changed, outside }
}

export function checkTimeout(c) {
  if (c.timeoutSec != null) {
    need(
      Number.isSafeInteger(c.timeoutSec) && c.timeoutSec > 0 && c.timeoutSec <= 2147483,
      'Invalid timeoutSec',
    )
    return c.timeoutSec
  }
  if ((c.format || c.baseline) !== 'pytest') return 120
  const targets = c.argv.slice(1).filter((x) => /\.py(?:::|$)/i.test(x))
  if (!targets.length || c.argv.some((x) => /^(?:tests?|\.)(?:\/|$)/i.test(x) && !x.includes('.py')))
    return 600
  return targets.length === 1 ? 120 : 300
}

function privateBase(args, base) {
  const clean = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--basetemp') {
      need(args[i + 1] && !args[i + 1].startsWith('-'), 'Invalid --basetemp')
      i++
    } else if (!args[i].startsWith('--basetemp=')) clean.push(args[i])
  }
  clean.push('--basetemp=' + base, '-o', 'cache_dir=' + path.join(path.dirname(base), 'cache'))
  return clean
}

export async function execute(root, c, dir) {
  if ((c.format || c.baseline) !== 'pytest')
    return runOnce(root, c, dir, {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      ...(c.privateTemp ? { TMP: dir, TEMP: dir, TMPDIR: dir } : {}),
    })
  const deadline = Date.now() + 1000 * checkTimeout(c)
  const attempts = []
  let first
  for (let i = 0; i < 2; i++) {
    // Both the workspace and the shared pytest-of-USER tree stay untouched.
    let temp, result
    try {
      try {
        temp = fs.mkdtempSync(path.join(dir, 'pt-'))
        const probe = path.join(temp, 'probe')
        fs.mkdirSync(probe)
        fs.writeFileSync(path.join(probe, 'ok'), 'ok', { flag: 'wx' })
        fs.unlinkSync(path.join(probe, 'ok'))
        fs.rmdirSync(probe)
      } catch (error) {
        result = {
          ok: false,
          code: null,
          expired: false,
          matched: false,
          checkError: true,
          issue: 'TEMP_PREFLIGHT',
          tail: String(error.code || 'I/O error'),
          tests: testResults('pytest', ''),
        }
        if (attempts.length) result.attempts = attempts
        return result
      }
      const env = {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTEST_DEBUG_TEMPROOT: temp,
        TMPDIR: temp,
        TEMP: temp,
        TMP: temp,
      }
      const remaining = Math.max(1, deadline - Date.now())
      const progress = monitor(temp, c, env)
      result = await runOnce(root, c, dir, env, path.join(temp, 'base'), remaining)
      if (progress) result.progress = progress()
    } finally {
      try {
        if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 1 })
      } catch {
        if (result) result.cleanupPending = true
      }
    }
    const t = result.tests
    const denied =
      t?.tempErrors &&
      t.tempErrors === t.errors &&
      !t.failed &&
      !result.expired &&
      !result.spawnError &&
      result.code === 1
    if (denied) result.issue = 'PYTEST_TEMP_DENIED'
    attempts.push({
      xml: result.xml,
      code: result.code,
      errors: t.errors,
      issue: result.issue,
      cleanupPending: result.cleanupPending,
    })
    if (!denied || i || Date.now() >= deadline || c.argv.some((a) => /^--basetemp(?:=|$)/.test(a))) {
      if (i) {
        result.attempts = attempts
        // A retry that dropped tests or added skips cannot clear a failed check.
        const count = (v) => v.passed + v.failed + v.errors + v.skipped
        if (
          count(t) < count(first) ||
          t.skipped > first.skipped ||
          classify(t.cases, first.cases).some((x) =>
            ['DROPPED', 'DUPLICATE_ID', 'NEW_SKIP'].includes(x.kind),
          )
        ) {
          result.ok = false
          result.checkError = true
          result.issue = 'INCOMPLETE_RETRY'
        }
      }
      return result
    }
    first = t
  }
}
function runOnce(root, c, dir, env = process.env, base = undefined, budgetMs = 1000 * checkTimeout(c)) {
  const cwd = fs.realpathSync(path.resolve(root, c.cwd || '.'))
  need(within(root, cwd), 'Check cwd outside workspace')
  let [exe, ...args] = c.argv
  const format = c.format || c.baseline
  const file = format === 'pytest' ? path.join(dir, randomUUID() + '.xml') : undefined
  if (base) args = privateBase(args, base)
  if (file) args.push('--junitxml=' + file)
  if (win && ['npm', 'pnpm', 'yarn'].includes(exe)) {
    need(
      args.every((a) => /^[\w@./:=+-]+$/.test(a)),
      'Use a trusted wrapper script for complex npm arguments',
    )
    args = ['/d', '/c', exe + '.cmd', ...args]
    exe = process.env.ComSpec || 'cmd.exe'
  }
  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let spawnError = false
    let output = '',
      expired = false
    const timer = setTimeout(() => {
      expired = true
      child.kill()
    }, budgetMs)
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        output += chunk
      })
    }
    child.on('error', (e) => {
      spawnError = true
      output += e.message
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const matched = !c.passPattern || new RegExp(c.passPattern, 'm').test(output)
      const tests = format ? testResults(format, output, file) : null
      const checkError =
        spawnError ||
        !matched ||
        (tests && (!tests.valid || tests.errors > 0 || (code !== 0 && tests.failed === 0)))
      const ok = !expired && !checkError && code === 0 && (!tests || !tests.failed)
      const issue = expired
        ? 'CHECK_TIMEOUT'
        : spawnError
          ? 'RUNNER_START'
          : tests?.errors
            ? 'TEST_SETUP_OR_REPORT'
            : tests && !tests.valid
              ? 'NO_TESTS'
              : !matched
                ? 'PASS_PATTERN'
                : checkError
                  ? 'RUNNER_EXIT'
                  : undefined
      resolve({
        ok,
        issue,
        code,
        expired,
        matched,
        ...(file && { xml: path.basename(file) }),
        ...(spawnError && { spawnError }),
        tail: ok ? undefined : scrub(output),
        checkError: !!checkError,
        ...(tests && { tests }),
      })
    })
  })
}
const usable = (r) =>
  !r.expired &&
  !r.checkError &&
  r.matched &&
  r.tests.valid &&
  r.tests.passed > 0 &&
  !r.tests.errors &&
  r.code === (r.tests.failed ? 1 : 0)
const baseFile = (dir, p) => path.join(dir, p.id + '.tests.json')
const scope = (plan, p) => p.checks.filter((key) => plan.checks[key].baseline)
export async function baseline(dir, plan, p, scan = () => snapshot(p.cwd, { writes: p.writes })) {
  const keys = scope(plan, p)
  need(keys.length, 'No baseline checks configured')
  const file = baseFile(dir, p)
  need(!fs.existsSync(file), 'Baseline already recorded')
  const hash = fingerprint(await scan())
  const results = []
  for (const key of keys) {
    const result = await execute(p.cwd, plan.checks[key], dir)
    need(
      usable(result) && new Set(result.tests.cases.map((x) => x.id)).size === result.tests.cases.length,
      'Incomplete pytest baseline for ' +
        key +
        ': ' +
        (result.issue || 'check failed') +
        '. Check the runner and temporary directory access before retrying.',
    )
    results.push({ key, tests: result.tests, command: fingerprint(plan.checks[key]) })
  }
  const files = await scan()
  need(hash === fingerprint(files), 'Workspace changed during baseline')
  save(file, { hash, results })
  return files
}
export function checkBaseline(dir, plan, p, files) {
  if (!scope(plan, p).length) return
  need(
    fs.existsSync(baseFile(dir, p)) && json(baseFile(dir, p)).hash === fingerprint(files),
    'Run baseline on the unchanged workspace before sending this phase',
  )
}
export async function verify(
  plan,
  p,
  baseline,
  dir,
  scan = () => snapshot(p.cwd, { writes: p.writes }),
  originalId = p.id,
) {
  const results = []
  const before = await scan()
  for (const key of p.checks) {
    const c = plan.checks[key],
      r = await execute(p.cwd, { ...c, recordProgress: c.recordProgress ?? plan.recordProgress }, dir)
    let prior
    if (c.baseline) {
      const original = json(baseFile(dir, { id: originalId })).results.find((x) => x.key === key)
      need(original?.command === fingerprint(c), 'Missing matching baseline')
      const a = original.tests,
        b = r.tests
      prior = a.cases
      r.newFailures = b.failures.filter((id) => !a.failures.includes(id))
      r.ok =
        usable(r) &&
        !!prior &&
        intact(classify(b.cases, prior)) &&
        !r.newFailures.length &&
        b.skipped <= a.skipped &&
        b.passed >= a.passed &&
        b.passed + b.failed >= a.passed + a.failed
      if (r.ok) delete r.tail
    }
    r.diagnosis = diagnose(r, prior)
    for (const x of r.diagnosis.cases)
      if (['failed', 'error'].includes(x.status))
        x.failureId = 'F' + fingerprint([key, x.id, x.fingerprint]).slice(0, 14)
    if (prior && r.ok)
      for (const x of r.diagnosis.cases)
        if (x.kind === 'EXISTING_FAILURE') {
          x.reproduced = true
          x.baselineId = 'BF' + fingerprint([key, x.id, x.fingerprint]).slice(0, 12)
        }
    if (!r.ok && !r.issue) r.issue = r.diagnosis.category
    if (r.tests?.cases && prior) {
      const priorIds = new Set(prior.map((x) => x.id))
      r.diagnosis.newPassed = r.tests.cases.filter(
        (x) => x.status === 'passed' && !priorIds.has(x.id),
      ).length
    }
    results.push({ key, timeoutSec: checkTimeout(c), ...r })
  }
  const after = p.checks.length ? await scan() : before
  const drift = before === after ? [] : changes(before, after, []).changed
  if (drift.length) {
    const error = Error('Workspace changed during checks. Stabilize files and verify again')
    error.drift = { count: drift.length, sample: drift }
    error.partial = {
      ...changes(baseline, after, p.writes),
      after,
      results,
      fingerprint: fingerprint(after),
      coverage: { uncovered: [] },
      ok: false,
      manual: true,
      drift: error.drift,
    }
    throw error
  }
  const diff = changes(baseline, after, p.writes)
  const tests = diff.changed.filter(
    (k) =>
      Object.hasOwn(after, k) &&
      /(?:^|\/)(?:(?:test_|spec_)[^/]+|[^/]+(?:[._](?:test|spec))\.[^/]+)$/i.test(k),
  )
  const covered = p.checks.flatMap(
    (key) => plan.checks[key].covers || plan.checks[key].argv.map((a) => a.replaceAll('\\', '/')),
  )
  // Require an executed passing case. A selector alone can collect zero tests from a changed module.
  const pytest = results.filter(
    (r) => (plan.checks[r.key].format || plan.checks[r.key].baseline) === 'pytest',
  )
  const collected = (file) =>
    pytest.some((r) => {
      const cwd = path.resolve(p.cwd, plan.checks[r.key].cwd || '.')
      return [file, path.relative(cwd, path.resolve(p.cwd, file)).replaceAll('\\', '/')].some((f) => {
        if (!f.endsWith('.py') || f.startsWith('../')) return false
        const module = f.slice(0, -3).replaceAll('/', '.')
        return r.tests?.classes?.some((cls) => cls === module || cls.startsWith(module + '.'))
      })
    })
  const uncovered = tests.filter((k) =>
    pytest.length && k.endsWith('.py')
      ? !collected(k)
      : !covered.some(
          (w) =>
            w === k ||
            (w && !w.startsWith('-') && k.startsWith(w.replace(/\/$/, '') + '/')) ||
            (w.endsWith('/**') && k.startsWith(w.slice(0, -2))),
        ),
  )
  return {
    ...diff,
    after,
    results,
    fingerprint: fingerprint(after),
    coverage: { uncovered },
    ok: !diff.outside.length && results.every((r) => r.ok),
    manual:
      !results.length ||
      uncovered.length > 0 ||
      results.some((x) => x.tests?.skipped > 0 && !plan.checks[x.key].baseline),
  }
}
