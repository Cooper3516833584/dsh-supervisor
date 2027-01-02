import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { execute, fingerprint, within } from '../checks.mjs'
import { content, safe, scrub } from '../cache.mjs'
import { need } from '../dsh/util.mjs'
import { policy } from '../workspace/policy.mjs'
import { compileCases } from './cases.mjs'
import { failureIdentity } from './identity.mjs'

const hash = (b) => createHash('sha256').update(b).digest('hex')
const modes = ['off', 'always', 'focused', 'on_failure', 'adaptive']
export function normalizeBaseline(check, options = {}) {
  const setting = check.baseline ?? check.baselineMode ?? options.baseline
  const mode = typeof setting === 'object' ? setting?.mode : setting
  if (['auto', 'pytest'].includes(mode)) return
  if (!mode) return
  need(modes.includes(mode), 'Invalid baseline mode')
  if (check.format !== 'pytest') {
    need(!check.baseline, 'Use pytest for baseline checks')
    return
  }
  check.baselineMode = mode
  if (['always', 'focused'].includes(mode)) check.baseline = 'pytest'
  else delete check.baseline
}
function original(engine, r, p, spec) {
  const phases = Object.values(r.phases)
    .filter((x) => x.baseline && engine.spec(r, x).cwd === spec.cwd)
    .sort((a, b) => a.startedAt - b.startedAt)
  const files = engine.store.load(r.id, (phases[0] || p).baseline),
    blobs = {}
  for (const phase of phases)
    for (const [file, key] of Object.entries(phase.initial || {}))
      if (files[file]?.endsWith(':' + key)) blobs[file] = key
  return { files, blobs }
}
async function copyTree(engine, r, spec, files, blobs, work) {
  const available = fs.statfsSync(work)
  let remaining =
    available.bavail * available.bsize - (engine.ctx.config.storage?.minFreeDiskGB ?? 5) * 1024 ** 3
  for (const [file, mark] of Object.entries(files)) {
    const dest = path.resolve(work, file)
    need(within(work, dest) && /^\d+:[\da-f]{64}$/.test(mark), 'Unreconstructable file or link')
    need(policy(file).copy, 'Restricted baseline input')
    const key = mark.split(':')[1]
    let b
    if (Object.hasOwn(blobs, file)) b = Buffer.from(content(engine.store, r, blobs[file]))
    else {
      const src = path.resolve(spec.cwd, file)
      need(safe(spec.cwd, src), 'Baseline input unavailable')
      b = await fs.promises.readFile(src)
    }
    need(policy(file, b.toString()).copy, 'Restricted baseline input')
    need(hash(b) === key, 'Baseline content missing or changed')
    remaining -= b.length
    need(remaining > 0, 'Free disk reserve reached')
    await fs.promises.mkdir(path.dirname(dest), { recursive: true })
    await fs.promises.writeFile(dest, b, { flag: 'wx', mode: Number(mark.split(':')[0]) & 0o777 })
  }
}
async function disposable(engine, r, spec, files, blobs, fn) {
  const temp = await fs.promises.mkdtemp(path.join(r.dir, 'verify-'))
  try {
    const work = path.join(temp, 'source')
    fs.mkdirSync(work)
    // A run may live inside a different Node package. Stop package lookup at the copy boundary.
    fs.writeFileSync(path.join(temp, 'package.json'), '{}', { flag: 'wx' })
    await copyTree(engine, r, spec, files, blobs, work)
    return await fn(work, temp)
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
function selector(id, files, cwd) {
  const [module, ...rest] = id.split('::')
  const name = rest.join('::')
  if (!module || !name) return
  const prefix = cwd && cwd !== '.' ? cwd.replaceAll('\\', '/').replace(/\/$/, '') + '/' : ''
  const matches = []
  for (const f of Object.keys(files)) {
    if (!f.endsWith('.py') || !f.startsWith(prefix)) continue
    const rel = f.slice(prefix.length)
    for (const x of new Set([rel, f])) {
      const m = x.slice(0, -3).replaceAll('/', '.')
      if (module === m || module.startsWith(m + '.'))
        matches.push({
          file: f,
          selector: [rel, ...module.slice(m.length).split('.').filter(Boolean), name].join('::'),
        })
    }
  }
  if (matches.length === 1 && !matches[0].selector.startsWith('-')) return matches[0]
}
import { pytestRunner } from './command.mjs'
export async function replay(engine, r, p, spec, e, plan, force = false) {
  const { files, blobs } = original(engine, r, p, spec)
  const items = []
  for (const res of e.results) {
    const c = plan.checks[res.key]
    if (
      c.format !== 'pytest' ||
      c.baseline ||
      (!force && c.baselineMode === 'off') ||
      res.ok ||
      res.expired ||
      res.checkError ||
      res.code !== 1 ||
      !res.matched
    )
      continue
    const failures = res.diagnosis.cases.filter(
      (x) =>
        x.kind === 'NO_BASELINE' ||
        (force &&
          [
            'CHANGED_FAILURE',
            'BASELINE_UNAVAILABLE',
            'UNKNOWN',
            'EXISTING_FAILURE',
            'NEW_REGRESSION',
          ].includes(x.kind)),
    )
    if (force) {
      delete res.diagnosis.baseline
      for (const x of failures) {
        delete x.reproduced
        delete x.baselineId
        delete x.comparison
        x.kind = 'NO_BASELINE'
      }
    }
    if (!failures.length) continue
    const nodes = []
    for (const x of failures) {
      const mapping = selector(x.id, e.after, c.cwd)
      if (!mapping) {
        x.kind = x.baseline = 'BASELINE_UNAVAILABLE'
        continue
      }
      if (!Object.hasOwn(files, mapping.file)) {
        x.kind = 'NEW_TEST_FAILURE'
        continue
      }
      if (files[mapping.file] !== e.after[mapping.file]) {
        x.kind = x.baseline = 'TEST_CHANGED'
        continue
      }
      nodes.push({ ...mapping, x })
    }
    if (nodes.length) items.push({ c, res, nodes })
  }
  if (!items.length) return
  for (const { c, res, nodes } of items) {
    try {
      const run = pytestRunner(
        c,
        nodes.map((x) => x.selector),
      )
      await disposable(engine, r, spec, files, blobs, async (work, temp) => {
        const base = await execute(work, run, temp)
        need(
          !base.expired &&
            !base.checkError &&
            base.tests.valid &&
            [0, 1].includes(base.code) &&
            base.tests.cases.length === nodes.length,
          'Unreliable replay',
        )
        const matches = nodes.map(({ x }) => base.tests.cases.filter((v) => v.id === x.id))
        need(
          matches.every((arr) => arr.length === 1),
          'Case mismatch',
        )
        for (const [i, { x }] of nodes.entries()) {
          const before = matches[i][0]
          x.baseline = before.status
          x.comparison = { before: failureIdentity(before, work), current: failureIdentity(x, spec.cwd) }
          x.kind =
            before.status === 'passed'
              ? 'NEW_REGRESSION'
              : before.status !== 'failed'
                ? 'UNKNOWN'
                : before.detail && x.detail && x.comparison.before.hash === x.comparison.current.hash
                  ? 'EXISTING_FAILURE'
                  : 'CHANGED_FAILURE'
          const { before: prior, current } = x.comparison
          if (
            x.kind === 'EXISTING_FAILURE' &&
            prior.diagnosticHash !== current.diagnosticHash &&
            !(prior.specific && current.specific)
          )
            x.kind = 'UNKNOWN'
          x.comparison.classification =
            x.kind === 'EXISTING_FAILURE'
              ? prior.diagnosticHash === current.diagnosticHash
                ? 'EXACT'
                : 'EXTERNAL_VARIATION'
              : x.kind
          if (x.kind === 'EXISTING_FAILURE') {
            x.baselineId = 'BF' + fingerprint([res.key, x.id, x.fingerprint]).slice(0, 12)
            x.reproduced = true
          }
        }
      })
    } catch (err) {
      for (const { x } of nodes) x.kind = x.baseline = 'BASELINE_UNAVAILABLE'
      res.diagnosis.baseline = 'BASELINE_UNAVAILABLE: ' + scrub(err.message)
    }
  }
}
export function acceptance(e, a, policy = {}) {
  if (e.ok && !e.results.some((v) => v.tests?.failed)) return true
  if (
    e.outside.length ||
    policy.requireAllPassed ||
    !a.manualEvidence?.trim() ||
    !a.acknowledgedBaselineFailures?.length
  )
    return false
  const ids = []
  for (const x of e.results) {
    if (x.ok && !x.tests?.failed) continue
    if (
      x.expired ||
      x.checkError ||
      !x.matched ||
      x.code !== 1 ||
      !x.tests?.failed ||
      !x.tests.passed ||
      x.tests.errors
    )
      return false
    const prior = x.diagnosis.cases.filter(
      (v) => v.kind === 'EXISTING_FAILURE' && v.reproduced && v.baselineId,
    )
    if (
      prior.length !== x.tests.failed ||
      x.diagnosis.cases.some((v) => !['EXISTING_FAILURE', 'RESOLVED', 'SKIPPED'].includes(v.kind))
    )
      return false
    ids.push(...prior.map((v) => v.baselineId))
  }
  return (
    ids.length > 0 &&
    ids.every((k) => a.acknowledgedBaselineFailures.includes(k)) &&
    a.acknowledgedBaselineFailures.every((k) => ids.includes(k))
  )
}
// Only a Python binding error at the harness call site is eligible. A traceback
// ending in product code, an assertion failure or a failed test remains blocking.
export function signatureFailure(result) {
  if (result.ok || result.code !== 1 || result.before || result.tests) return false
  const detail = (result.detail || '').trim()
  const last = [...detail.matchAll(/^\s*File "([^"]+)", line \d+/gm)].at(-1)
  return (
    last?.[1] === '<string>' &&
    /^TypeError: [\w.]+\(\) (?:takes .*arguments? but .* (?:was|were) given|got an unexpected keyword argument .+|missing .*required .*argument.*|got multiple values for argument .+)$/.test(
      detail.split('\n').at(-1),
    )
  )
}
export async function probe(engine, r, p, spec, a, rerunning = false) {
  const started = Date.now()
  need(
    p.state === (rerunning ? 'VERIFYING' : 'REVIEW') && a.evidenceId === p.evidence,
    'Use a completed current review',
  )
  const v = compileCases(structuredClone(a.verification))
  const e = engine.store.load(r.id, p.evidence)
  if (v) {
    delete v.checkKey
    delete v.selectors
    delete v.expectedIds
  }
  const aliases = {
    custom_node: 'node',
    custom_python: 'python',
    regression_confirmation: 'pytest',
    original_comparison: 'pytest',
  }
  if (v && Object.hasOwn(aliases, v.kind)) {
    if (v.kind.endsWith('_comparison') || v.kind.endsWith('_confirmation')) v.regression = true
    v.kind = aliases[v.kind]
  }
  if (v?.kind === 'function_cases') {
    need(
      typeof v.target === 'string' &&
        /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(v.target) &&
        Array.isArray(v.cases) &&
        v.cases.length &&
        v.cases.every((c) => c && Array.isArray(c.args || []) && Object.hasOwn(c, 'expected')),
      'Supply module.function and cases with args and expected',
    )
    const payload = JSON.stringify({ target: v.target, cases: v.cases })
    v.source = [
      'import asyncio,importlib,inspect,json',
      'd=json.loads(' + JSON.stringify(payload) + ')',
      'm,_,k=d["target"].rpartition(".")',
      'f=getattr(importlib.import_module(m),k)',
      'for i,c in enumerate(d["cases"]):',
      ' x=f(*c.get("args",[]),**c.get("kwargs",{}))',
      ' if inspect.isawaitable(x): x=asyncio.run(x)',
      ' if x!=c["expected"] or isinstance(x,bool)!=isinstance(c["expected"],bool): raise AssertionError((i,x,c["expected"]))',
    ].join('\n')
    v.kind = 'python'
    delete v.cases
  }
  if (v?.kind === 'focused_tests' || (v?.kind === 'selected_tests' && v.paths)) {
    const keys = (spec.checks || []).filter(
      (k) => r.plan.checks[k]?.format === 'pytest' && (!v.check || k === v.check),
    )
    need(keys.length === 1, 'Select one registered pytest runner with verification.check')
    const check = r.plan.checks[keys[0]]
    const prefix =
      check.cwd && check.cwd !== '.' ? check.cwd.replaceAll('\\', '/').replace(/\/$/, '') + '/' : ''
    need(
      Array.isArray(v.paths) &&
        v.paths.length &&
        v.paths.every(
          (s) =>
            typeof s === 'string' &&
            s.startsWith(prefix) &&
            !s.slice(prefix.length).startsWith('-') &&
            s.split('::')[0].endsWith('.py'),
        ),
      'Use exact workspace-relative pytest files or file::test selectors',
    )
    v.kind = 'pytest'
    v.cases = [...new Set(v.paths)]
    v.selectors = v.cases.map((s) => s.slice(prefix.length))
    v.checkKey = keys[0]
    v.label = 'focused_tests'
    pytestRunner(check, v.selectors)
  }
  if (v?.kind === 'selected_tests') {
    const review = engine.store.load(r.id, p.reviewId)
    need(
      Array.isArray(v.ids) &&
        v.ids.length &&
        v.ids.every((id) => id.startsWith('T') && review.evidence[id]?.cases),
      'Use current T evidence IDs',
    )
    const ids = [...new Set(v.ids.flatMap((id) => review.evidence[id].cases.map((c) => c[0])))]
    const matches = e.results.filter(
      (x) =>
        r.plan.checks[x.key]?.format === 'pytest' &&
        ids.every((id) => x.tests?.cases?.some((c) => c.id === id)),
    )
    need(ids.length && matches.length === 1, 'Use unambiguous executed pytest cases')
    const manifest = engine.store.load(r.id, review.snapshotId)
    v.checkKey = matches[0].key
    const paths = ids.map((id) => selector(id, manifest, r.plan.checks[v.checkKey].cwd))
    need(paths.every(Boolean), 'Ambiguous selected test paths')
    v.kind = 'pytest'
    v.cases = paths.map((x) => x.file)
    v.selectors = paths.map((x) => x.selector)
    v.expectedIds = ids
  }
  if (v?.kind === 'changed_tests') {
    v.kind = 'pytest'
    v.cases = e.changed.filter(
      (f) => /(^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(f) && !e.outside.includes(f),
    )
  }
  if (v?.kind === 'failed_cases' || (v?.kind === 'pytest' && v.failures)) {
    const wanted = v.failures && new Set(v.failures)
    const matches = e.results.flatMap((x) =>
      x.diagnosis.cases
        .filter((c) => c.failureId && (!wanted || wanted.has(c.failureId)))
        .map((c) => ({ x, c })),
    )
    need(
      matches.length &&
        (!wanted || matches.length === wanted.size) &&
        new Set(matches.map((m) => m.x.key)).size === 1,
      'Use current failure IDs from one pytest runner',
    )
    const check = r.plan.checks[matches[0].x.key]
    need(check.format === 'pytest', 'Use a pytest check')
    const manifest = engine.store.load(r.id, engine.store.load(r.id, p.reviewId).snapshotId)
    const paths = matches.map(({ c }) => selector(c.id, manifest, check.cwd))
    need(paths.every(Boolean), 'Specify unambiguous case selectors')
    v.kind = 'pytest'
    v.cases = paths.map((x) => x.file + '::' + x.selector.split('::').slice(1).join('::'))
    v.checkKey = matches[0].x.key
    v.selectors = paths.map((x) => x.selector)
    v.expectedIds = matches.map((x) => x.c.id)
    v.regression = !!(v.compareOriginal || v.regression)
  }
  need(
    v && ['python', 'node', 'pytest'].includes(v.kind),
    'Use trusted python, node or pytest verification',
  )
  need(!a.contract || spec.contracts?.some((c) => c.id === a.contract), 'Unknown contract')
  need(
    v.timeoutSec == null || (Number.isInteger(v.timeoutSec) && v.timeoutSec > 0 && v.timeoutSec <= 600),
    'Invalid probe timeout',
  )
  const check = async () => {
    const files = await engine.scan(p, spec)
    need(
      fingerprint(files) === e.fingerprint && p.evidence === a.evidenceId,
      'Workspace drift. Recheck first.',
    )
    return files
  }
  const files = await check()
  let replaced
  if (a.replacesProbe != null) {
    replaced = p.probes?.find((x) => x.id === a.replacesProbe)
    need(
      !rerunning &&
        replaced?.signatureError &&
        !replaced.replacedBy &&
        !replaced.ok &&
        replaced.evidenceId === a.evidenceId &&
        replaced.snapshot === e.fingerprint &&
        replaced.contract === a.contract &&
        replaced.gap === a.gap &&
        v.kind === 'python' &&
        replaced.label === (v.label || '') &&
        a.correction?.trim().length >= 12,
      'Replace only a current harness signature error with the same target and a correction explanation',
    )
    const original = engine.store.load(r.id, replaced.artifact).verification
    need(
      v.source &&
        v.source !== original.source &&
        signatureChecks(original.source, v.source, replaced.detail),
      'Keep the original probe assertions and correct the invocation',
    )
  }
  const identity = fingerprint([
    a.contract,
    a.gap,
    v,
    e.fingerprint,
    process.version,
    process.platform,
    process.env.VIRTUAL_ENV,
    process.env.PYTHONPATH,
    process.env.PYTEST_ADDOPTS,
    process.env.PATH,
  ])
  if (
    !rerunning &&
    !replaced &&
    v.reuse !== false &&
    ['configuration_matrix', 'callback_cases', 'effect_assertion', 'state_transition'].includes(
      v.label,
    ) &&
    a.verification?.kind === v.label
  ) {
    const previous = p.probes?.find(
      (x) => x.ok && x.identity === identity && x.evidenceId === a.evidenceId,
    )
    if (previous) return { ...previous, reused: true }
  }
  const runner = async (work, temp) => {
    const pytest = v.kind === 'pytest'
    if (pytest)
      need(
        Array.isArray(v.cases) &&
          v.cases.length &&
          v.cases.every(
            (s) => typeof s === 'string' && !s.startsWith('-') && Object.hasOwn(files, s.split('::')[0]),
          ),
        'Specify exact snapshot test paths',
      )
    else need(typeof v.source === 'string' && v.source.trim(), 'Supply verification source')
    const argv = pytest
      ? ['python', '-B', '-m', 'pytest', ...v.cases]
      : v.kind === 'node'
        ? [process.execPath, '-e', v.source]
        : ['python', '-B', '-c', v.source]
    const res = await execute(
      work,
      {
        ...(pytest && v.checkKey ? pytestRunner(r.plan.checks[v.checkKey], v.selectors) : { argv }),
        privateTemp: true,
        format: pytest ? 'pytest' : undefined,
        timeoutSec:
          v.timeoutSec || (pytest && v.checkKey && r.plan.checks[v.checkKey].timeoutSec) || 120,
      },
      temp,
    )
    return {
      ok:
        !!res.ok &&
        (!pytest || res.tests?.passed > 0) &&
        !res.tests?.skipped &&
        (!v.expectedIds ||
          (res.tests?.cases.length === v.expectedIds.length &&
            v.expectedIds.every((id) => res.tests.cases.some((c) => c.id === id)))),
      code: res.code,
      tests: res.tests?.cases,
      issue: res.issue,
      detail: res.ok ? undefined : res.tail,
    }
  }
  const result = await disposable(engine, r, spec, files, {}, runner)
  if (v.regression) {
    const before = original(engine, r, p, spec)
    if (v.kind === 'pytest')
      for (const file of v.cases.map((x) => x.split('::')[0])) {
        before.files[file] = files[file]
        delete before.blobs[file]
      }
    result.before = await disposable(engine, r, spec, before.files, before.blobs, runner)
    result.regressionConfirmed = !!(
      result.ok &&
      !result.before.ok &&
      result.before.code === 1 &&
      (/AssertionError/.test(result.before.detail || '') ||
        result.before.tests?.some((x) => x.status === 'failed'))
    )
    result.ok = result.regressionConfirmed
  }
  await check()
  const elapsed = Date.now() - started
  p.stats.probeMs = (p.stats.probeMs || 0) + elapsed
  p.stats.probeCalls = (p.stats.probeCalls || 0) + 1
  const record = {
    reusable: !!(
      result.ok &&
      !v.checkKey &&
      !v.failures &&
      (!v.source || v.source === scrub(v.source)) &&
      v.reuse !== false
    ),
    identity,
    signatureError: (v.kind === 'python' && signatureFailure(result)) || undefined,
    replacesProbe: replaced?.id,
    correction: replaced ? scrub(a.correction) : undefined,
    gap: a.gap,
    replayed: rerunning,
    id: 'P' + randomUUID(),
    probeHash: fingerprint([a.contract, v]),
    snapshot: e.fingerprint,
    contract: a.contract,
    evidenceId: p.evidence,
    kind: v.kind,
    label: scrub(v.label || ''),
    ...result,
  }
  record.artifact = engine.store.put(r, p, 'probes', {
    ...record,
    verification: { ...v, source: scrub(v.source) },
  })
  if (record.ok && replaced) replaced.replacedBy = record.id
  ;(p.probes ??= []).push(record)
  engine.emit(
    r,
    p,
    'probe',
    { id: record.id, ok: result.ok, artifact: record.artifact, replacesProbe: record.replacesProbe },
    false,
  )
  if (v.label === 'focused_tests' && (a.view || r.view) === 'agent') {
    const { tests, before, ...summary } = record
    const cases = tests || []
    return {
      ...summary,
      passed: cases.filter((x) => x.status === 'passed').length,
      exceptions: cases.filter((x) => x.status !== 'passed'),
      before: before && { ok: before.ok, code: before.code },
      full: 'Read artifact with dsh_read kind artifact and artifactId.',
    }
  }
  return record
}

// Parse only. Compare the whole Python AST with arguments to the failing
// callable erased. Preserve assertion polarity, expected values and call count.
export function signatureChecks(before, after, detail) {
  const name = detail
    .trim()
    .split('\n')
    .at(-1)
    ?.match(/^TypeError: (?:\w+\.)*(\w+)\(\)/)?.[1]
  if (!name || typeof before !== 'string') return false
  const code = [
    'import ast,json,sys',
    'name,old,new=json.loads(sys.stdin.buffer.read())',
    'def shape(src):',
    ' tree=ast.parse(src)',
    ' calls=checks=0',
    ' for n in ast.walk(tree):',
    '  if isinstance(n,(ast.Assert,ast.Raise)): checks+=1',
    '  if isinstance(n,ast.Call) and (getattr(n.func,"id",None) or getattr(n.func,"attr",None)) == name:',
    '   calls+=1',
    '   n.args=[]',
    '   n.keywords=[]',
    ' assert calls and checks',
    ' return ast.dump(tree)',
    'sys.exit(0 if shape(old)==shape(new) else 1)',
  ].join('\n')
  return (
    spawnSync('python', ['-I', '-B', '-S', '-c', code], {
      windowsHide: true,
      input: JSON.stringify([name, before, after]),
      timeout: 10000,
    }).status === 0
  )
}
