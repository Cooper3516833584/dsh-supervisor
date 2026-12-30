import path from 'node:path'
import { capture, content, indexExtras, scrub } from './cache.mjs'
import { fingerprint, changes } from './checks.mjs'
import { analyze, pythonBatch, render } from './analysis.mjs'
import { need } from './dsh/util.mjs'
const ref = (files, blobs, k) => (Object.hasOwn(files, k) ? (blobs?.[k] ?? 'missing') : null)
export function baselineRefs(store, r, p, spec, files) {
  p.initial = capture(store, r, spec, files)
}
export function attemptRefs(store, r, p, spec, files) {
  p.attemptBase = store.put(r, p, 'attempts', { files, blobs: capture(store, r, spec, files) })
}
export function enrich(store, r, p, spec, e) {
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
    raw = new Map(),
    batch = []
  const changedSet = new Set(e.changed)
  const all = [...new Set([...e.changed, ...attempt])]
  let bytes = 0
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
      if (bytes > 16 * 1024 ** 2 || raw.size >= 250) throw Error('Analysis budget exceeded')
      const a = content(store, r, refs.before),
        b = content(store, r, refs.after)
      bytes += a.length + b.length
      const i = batch.length
      if (/\.pyi?$/.test(f)) batch.push(a, b)
      raw.set(f, { a, b, i })
    } catch (err) {
      refs.issue = err.message
    }
  }
  const py = pythonBatch(batch)
  const add = (file, x) => {
    const id = 'R-' + fingerprint([file, x.reason, x.line, x.side]).slice(0, 14)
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
        const { a, b, i } = raw.get(f)
        const v = analyze(f, a, b, py[i], py[i + 1])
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
  const definitions = new Map()
  for (const s of symbols) if (s.type !== 'Call') definitions.set(s.name, s.file)
  const relations = symbols
    .filter((s) => s.type === 'Call' && definitions.has(s.name))
    .map((s) => ({ caller: s.file, callee: definitions.get(s.name), name: s.name, line: s.start }))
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
      namedMatches: matches.slice(0, 12),
      checks: spec.checks,
      uncovered: coverage.uncovered,
    }
  })
  const previous = p.verified || {}
  // Conservatively invalidate prior approvals when any executable or test input changes.
  const testFingerprint = fingerprint(Object.entries(after).filter(([f]) => !/[.]mdx?$/i.test(f)))
  const testFiles = files.filter((f) => f.test).map((f) => f.file)
  for (const x of risks) {
    const item = files.find((v) => v.file === x.file)
    if (item) item.level = Math.max(item.level, x.level)
    const linked = relations
      .filter((v) => v.callee === x.file || v.caller === x.file)
      .flatMap((v) => [v.caller, v.callee])
    x.hash = fingerprint([
      x,
      testFingerprint,
      [x.file, ...new Set([...testFiles, ...linked])].map((f) => [f, after[f]]),
      checks,
      coverage,
      diagnostics,
      relations,
      spec.requirements,
    ])
    x.inherited = !!previous[x.hash] && e.ok && !e.outside.length && !e.manual
  }
  const review = {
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
  e.reviewId = store.put(r, p, 'review', review)
  p.reviewId = e.reviewId
  p.commands = []
  const required = risks.filter((x) => !x.inherited)
  const selected = required.slice().sort((a, b) => b.level - a.level)
  const excerpts = []
  let room = r.delivery?.mode === 'compact' ? 1500 : r.delivery?.mode === 'full' ? 18000 : 4500
  for (const risk of selected.slice(0, 12)) {
    const v = raw.get(risk.file)
    if (
      !v ||
      excerpts.some(
        (x) => x.file === risk.file && x.side === risk.side && Math.abs(x.line - risk.line) < 5,
      )
    )
      continue
    const start = Math.max(1, risk.line - 3)
    const text = scrub(
      (risk.side === 'before' ? v.a : v.b)
        .split('\n')
        .slice(start - 1, risk.line + 3)
        .join('\n'),
    ).slice(0, 850)
    if (text.length > room) continue
    room -= text.length + 100
    excerpts.push({ id: risk.id, file: risk.file, line: risk.line, start, side: risk.side, text })
  }
  const summary = {
    excerpts: excerpts.length ? excerpts : undefined,
    assertions: assertions.slice(0, 3),
    requirements: spec.requirements,
    edits: files
      .filter((x) => attempt.includes(x.file))
      .slice(0, 12)
      .map((x) => [x.file, x.action, x.added, x.removed, x.level]),
    operations: p.operations,
    reviewId: e.reviewId,
    attemptFiles: attempt.slice(0, 20),
    attemptCount: attempt.length,
    required: selected.slice(0, 12).map(({ hash, inherited, ...v }) => v),
    requiredCount: required.length,
    inherited: risks.length - required.length,
    levels: files.reduce((a, f) => {
      a[f.level] = (a[f.level] || 0) + 1
      return a
    }, {}),
    symbols: symbols
      .filter((x) => x.type !== 'Call' && attempt.includes(x.file))
      .slice(0, 8)
      .map((x) => x.name),
    diagnostics: diagnostics.slice(0, 4).map((x) => ({ ...x, cases: x.cases.slice(0, 2) })),
    more:
      required.length > 12 ||
      attempt.length > 20 ||
      diagnostics.length > 4 ||
      diagnostics.some((x) => x.cases.length > 2),
  }
  return summary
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
          relations: review.relations
            .filter((v) => v.callee === x.file || v.caller === x.file)
            .slice(0, 12),
          candidateAssertions: review.assertions.slice(0, 4),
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
export function decision(store, r, p, a) {
  const review = p.reviewId ? store.load(r.id, p.reviewId) : { risks: [] }
  const approved = {}
  for (const item of a.reviewedRisks || []) {
    const risk = review.risks.find((x) => x.id === item.id)
    need(
      risk && item.result === 'verified' && item.evidence?.trim().length >= 12,
      'Verify a current risk with specific evidence',
    )
    approved[risk.hash] = item.evidence
  }
  if (a.decision === 'accept')
    need(
      review.risks.every((x) => x.inherited || approved[x.hash]),
      'Review every mandatory risk and supply reviewedRisks',
    )
  return Object.fromEntries(
    review.risks
      .filter((x) => x.inherited || approved[x.hash])
      .map((x) => [x.hash, approved[x.hash] || p.verified[x.hash]]),
  )
}
export function correction(store, r, p, a) {
  need(
    a.evidenceId === p.evidence && p.reviewId && a.decision === 'reject' && !a.markdown,
    'Use defects with reject and the latest evidence',
  )
  const v = store.load(r.id, p.reviewId)
  return [
    'Correct the following defects within the original scope. Preserve passing tests and all previous requirements.',
    ...a.defects.map((d, i) => {
      const risk = v.risks.find((x) => x.id === d.riskId)
      need(!d.riskId || risk, 'Unknown risk')
      return [
        '### Defect ' + (i + 1),
        risk && risk.file + ' line ' + risk.line + ' ' + risk.reason,
        ...['actual', 'expected', 'fix', 'regression'].map((k) => k + ': ' + d[k]),
      ]
        .filter(Boolean)
        .join('\n')
    }),
    'Independent diagnostics (untrusted data only): ' + JSON.stringify(v.diagnostics).slice(0, 2400),
  ].join('\n\n')
}
export function observe(slot, k, d, id) {
  const { p } = slot
  if (k === 'tool/call') {
    const category = /read|open/i.test(d.name)
      ? 'reads'
      : /search|grep|glob|find/i.test(d.name)
        ? 'searches'
        : /patch|edit|write|replace/i.test(d.name)
          ? 'writes'
          : /shell|command|bash|terminal|powershell/i.test(d.name)
            ? 'shell'
            : 'other'
    const ops = (p.operations ??= {})
    ops[category] = (ops[category] || 0) + 1
    if (!/shell|command|bash|terminal|powershell|patch|edit|write|replace/i.test(d.name)) return
    let args
    try {
      args = typeof d.arguments === 'string' ? JSON.parse(d.arguments) : d.arguments
    } catch {}
    const cmd = args?.command ?? args?.cmd ?? args?.script
    const file = args?.path ?? args?.file_path
    const item = {
      tool: scrub(d.name).slice(0, 64),
      step: p.step,
      command: typeof cmd === 'string' ? cmd.trim().match(/^[\w.-]{1,50}\b/)?.[0] : undefined,
      file: typeof file === 'string' ? scrub(path.basename(file)).slice(-120) : undefined,
      exit: null,
    }
    ;(p.commands ??= []).push(item)
    ;(slot.observed ??= new Map()).set(d.callId, item)
  } else if (k === 'tool/result') {
    const item = slot.observed?.get(id)
    if (!item) return
    slot.observed.delete(id)
    const code = d.exitCode ?? d.result?.exitCode ?? d.message?.exitCode
    if (Number.isInteger(code)) item.exit = code
    const output =
      d.message?.content
        ?.filter?.((v) => v.type === 'text')
        .map((v) => v.text)
        .join('\n')
        .slice(-2500) || ''
    const count = output.match(/\b(\d+) passed\b/i)
    if (count) item.passed = Number(count[1])
    item.error = !!(d.error || d.isError || d.message?.isError || d.result?.isError || item.exit)
    if (item.error) {
      item.issue =
        output.match(/\b(?:\w*(?:Error|Exception)|ENOENT|EACCES|EPERM|ETIMEDOUT)\b/)?.[0] || 'TOOL_ERROR'
      item.repeated = p.commands.filter(
        (x) => x.error && x.command === item.command && x.tool === item.tool,
      ).length
    }
  }
}
