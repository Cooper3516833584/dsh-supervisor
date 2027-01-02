import { testIntegrity } from './analysis/behavior.mjs'
import { collectFacts } from './planning/facts.mjs'
import { assemble } from './review/units.mjs'
import { buildIndex } from './analysis/index.mjs'
import { capture, content, indexExtras, scrub } from './cache.mjs'
import { fingerprint, changes } from './checks.mjs'
import { render } from './analysis.mjs'
import { need } from './dsh/util.mjs'
const ref = (files, blobs, k) => (Object.hasOwn(files, k) ? (blobs?.[k] ?? 'missing') : null)
export function baselineRefs(store, r, p, spec, files) {
  p.initial = capture(store, r, spec, files)
}
export function attemptRefs(store, r, p, spec, files) {
  p.attemptBase = store.put(r, p, 'attempts', { files, blobs: capture(store, r, spec, files) })
}
export async function enrich(store, r, p, spec, e) {
  const after = e.after
  delete e.after
  indexExtras(store, r)
  const blobs = capture(store, r, spec, after)
  const initial = store.load(r.id, p.baseline),
    prev = p.attemptBase ? store.load(r.id, p.attemptBase) : { files: initial, blobs: p.initial }
  const attempt = changes(prev.files, after, spec.writes).changed
  const catalog = new Map(),
    risks = [],
    symbols = [],
    assertions = [],
    files = [],
    raw = new Map()
  const changedSet = new Set(e.changed)
  const all = [...new Set([...e.changed, ...attempt])]

  for (const f of all) {
    const refs = {
      file: f,
      before: ref(initial, p.initial, f),
      previous: ref(prev.files, prev.blobs, f),
      after: ref(after, blobs, f),
    }
    catalog.set(f, refs)
    if (!changedSet.has(f)) continue
    try {
      const a = content(store, r, refs.before),
        b = content(store, r, refs.after)
      raw.set(f, { a, b })
    } catch (err) {
      refs.issue = err.message
    }
  }
  const index = await buildIndex(store, r, spec, after, raw)
  const add = (file, x) => {
    const id = 'R-' + fingerprint([file, x.reason, x.scope, x.line, x.side]).slice(0, 14)
    if (!risks.some((q) => q.id === id)) risks.push({ id, file, ...x })
  }
  for (const f of e.changed) {
    const refs = catalog.get(f)
    const rec = {
      file: f,
      action: refs.before === null ? 'added' : refs.after === null ? 'deleted' : 'modified',
      level: /\.mdx?$/i.test(f) ? 0 : 1,
    }
    files.push(rec)
    if (refs.after === null) add(f, { level: 3, reason: 'file deletion', line: 1, side: 'before' })
    if (raw.has(f))
      try {
        for (const reason of testIntegrity(f, raw.get(f).a, raw.get(f).b))
          add(f, { level: 3, reason, line: 1, side: raw.get(f).b ? 'after' : 'before' })
        const v = index.diffs[f]
        Object.assign(rec, {
          test: v.test,
          added: v.added,
          removed: v.removed,
          ranges: v.ranges,
          truncated: v.truncated,
        })
        if (v.test) assertions.push({ file: f, ...v.counts, examples: v.examples })
        for (const [type, name, start, end, side] of v.symbols)
          symbols.push({ file: f, type, name, start, end, side })
        for (const x of v.signals) add(f, x)
      } catch (err) {
        refs.issue = 'Analysis unavailable'
      }
    if (refs.issue) {
      add(f, { level: 2, reason: refs.issue, line: 1, side: 'after' })
      e.manual = true
    }
  }
  for (const d of spec.risks || [])
    add(d.file, {
      level: d.level ?? 3,
      line: d.line ?? 1,
      reason: d.reason,
      side: 'after',
      declared: true,
    })
  const coverage = e.coverage
  const relations = []
  const checks = e.results.map((v) => ({
    key: v.key,
    ok: v.ok,
    passed: v.tests?.passed,
    failed: v.tests?.failed,
    skipped: v.tests?.skipped,
  }))
  const diagnostics = e.results
    .filter((v) => !v.ok || v.diagnosis.cases.length)
    .map((v) => ({ key: v.key, ...v.diagnosis }))
  const requirements = (spec.requirements || []).map((id) => {
    const q = r.plan.requirements.find((v) => v.id === id)
    const terms = (q?.text || '').toLowerCase().match(/[a-z_][a-z0-9_]{3,}/g) || []
    const matches = symbols.filter((s) => terms.includes(s.name.toLowerCase()))
    return {
      id,
      candidateFiles: files.filter((x) => !x.test).map((x) => x.file),
      candidateTests: files.filter((x) => x.test).map((x) => x.file),
      namedMatches: matches,
      checks: spec.checks,
      uncovered: coverage.uncovered,
    }
  })
  for (const risk of risks) {
    const rec = files.find((x) => x.file === risk.file)
    if (rec) rec.level = Math.max(rec.level, risk.level)
  }
  const review = {
    workspaceFingerprint: fingerprint(after),
    files,
    risks,
    relations,
    checks,
    coverage,
    requirements,
    assertions,
    diagnostics,
    symbols,
    attempt,
    refs: [...catalog.values()],
    commands: p.commands || [],
    dispatch: p.dispatch,
  }
  review.snapshotId = store.put(r, p, 'manifests', after)
  const packet = assemble(r, p, spec, e, review, index, after, raw)
  if (p.id === 'DISCOVERY') {
    const previous = p.priorFacts ? store.load(r.id, p.priorFacts).facts : undefined
    const { facts, summary } = collectFacts(
      store.publicUpdates(r.id, p.id, p.dispatch),
      store.load(r.id, p.report),
      { ...index, paths: Object.keys(after) },
      previous,
      p.affected,
      spec.cwd,
    )
    review.facts = facts
    packet.inventory = summary
    delete p.priorFacts
    delete p.affected
  }
  if (index.error || index.unavailable.some((f) => changedSet.has(f))) e.manual = true
  p.reviewId = e.reviewId = store.put(r, p, 'review', review)
  const metrics = (r.reviewMetrics ??= {})
  const inc = (key, n = 1) => {
    metrics[key] = (metrics[key] || 0) + n
  }
  inc('deliveries')
  inc('generatedEvidenceBytes', Buffer.byteLength(JSON.stringify(review)))
  inc('defaultPacketBytes', Buffer.byteLength(JSON.stringify(packet)))
  inc('resolvedEdges', review.relations.length)
  inc('ambiguousCalls', review.resolution?.POSSIBLE || 0)
  for (const unit of review.units) {
    if (p.unitReviews?.[unit.id]) {
      inc('unitsPreviouslyVerified')
      inc(unit.inherited ? 'unitsInherited' : 'unitsReopened')
      if (!unit.inherited)
        for (const reason of unit.reasons) {
          const counts = (metrics.reopenReasons ??= {})
          counts[reason] = (counts[reason] || 0) + 1
        }
    } else inc('unitsCreated')
  }
  for (const check of e.results) {
    for (const c of check.diagnosis?.cases || []) {
      if (c.reproduced || c.kind === 'BASELINE_UNAVAILABLE') inc('baselineComparisons')
      if (c.reproduced) inc('baselineReproduced')
    }
  }
  p.commands = []
  delete p.checkpoints
  p.probes = []
  p.ledger = {}
  // Transport records only the excerpts actually returned to the client.
  if (r.view !== 'agent' || r.delivery?.mode === 'full')
    for (const id of Object.keys(packet.proof)) p.ledger[id] = { version: p.reviewId, time: Date.now() }
  return {
    ...packet,
    reviewId: e.reviewId,
    attemptFiles: attempt,
    operations: p.operations,
    requiredCount: packet.units.filter((x) => x.level >= 2).length,
    edits: files
      .filter((x) => attempt.includes(x.file))
      .map((x) => [x.file, x.action, x.added, x.removed, x.level]),
    diagnostics: diagnostics.map(({ tail, cases, ...d }) => ({
      ...d,
      cases: cases.map(({ detail, ...c }) => c),
      ...(cases.length ? { details: 'dsh_inspect failure' } : { tail }),
    })),
  }
}
export function evidenceView(store, r, p, spec, a) {
  const review = store.load(r.id, p.reviewId)
  const kind = a.kind
  if (kind === 'review' && a.riskIds?.length)
    return evidenceView(store, r, p, spec, { ...a, kind: 'risk' })
  if (kind === 'review') return { ...review, refs: undefined, symbols: undefined, commands: undefined }
  if (kind === 'run_diff' || kind === 'diff' || kind === 'attempt_diff') {
    let refs = review.refs
    if (kind === 'run_diff') {
      const merged = new Map()
      for (const phase of Object.values(r.phases)
        .filter((v) => v.reviewId && r.plan.phases.find((s) => s.id === v.id)?.cwd === spec.cwd)
        .sort((x, y) => x.startedAt - y.startedAt)) {
        for (const v of store.load(r.id, phase.reviewId).refs)
          merged.set(v.file, { ...v, before: merged.has(v.file) ? merged.get(v.file).before : v.before })
      }
      refs = [...merged.values()]
    }
    const key = kind === 'attempt_diff' ? 'previous' : 'before'
    if (!a.file)
      return refs.filter((v) => v[key] !== v.after || v.after === 'missing').map((v) => v.file)
    const v = refs.find((x) => x.file === a.file)
    need(v, 'Not in the changed set')
    return render(v.file, content(store, r, v[key]), content(store, r, v.after), a.contextLines ?? 3)
  }
  if (kind === 'risk') {
    if (!a.riskIds?.length) return review.risks
    return a.riskIds.map((id) => {
      const x = review.risks.find((v) => v.id === id)
      need(x, 'Unknown risk')
      const refs = review.refs.find((v) => v.file === x.file)
      try {
        const context = a.contextLines ?? 6
        const snippets = {}
        for (const side of ['before', 'after']) {
          const lines = content(store, r, refs?.[side]).split('\n')
          const h = review.files
            .find((f) => f.file === x.file)
            ?.ranges?.find((h) => {
              const i = x.side === 'before' ? 0 : 2
              return x.line >= h[i] && x.line < h[i] + h[i + 1]
            })
          const line = side === x.side || !h ? x.line : h[side === 'before' ? 0 : 2]
          const start = Math.max(0, line - context - 1)
          snippets[side] = {
            start: start + 1,
            text: scrub(lines.slice(start, line + context).join('\n')),
          }
        }
        return {
          ...x,
          ...snippets,
          relations: review.relations.filter((v) => v.callee === x.file || v.caller === x.file),
          candidateAssertions: review.assertions,
        }
      } catch (e) {
        return { ...x, unavailable: e.message }
      }
    })
  }
  return a.file && Array.isArray(review[kind])
    ? review[kind].filter((x) => x.file === a.file)
    : review[kind]
}
