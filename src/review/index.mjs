import { need } from '../dsh/util.mjs'

// Build an index without marking source excerpts or test bundles as delivered.
export function proofIndex(review, units, q, p) {
  const requested = new Set(q.ids || [])
  const chosen = units.filter((u) => !requested.size || u.refs.some((id) => requested.has(id)))
  for (const id of requested)
    need(
      chosen.some((u) => u.refs.includes(id)),
      'Unknown or unrelated proof ' + id,
    )
  const include = new Set(q.include || [])
  return chosen.map((u) => {
    const files = new Map(),
      tests = []
    for (const id of u.refs) {
      const row = review.evidence[id]
      if (!row) continue
      if (row.cases) {
        tests.push([id, include.has('cases') ? row.cases : row.cases.length])
      } else if (row.file && (!q.file || q.file === row.file)) {
        if (!files.has(row.file)) files.set(row.file, [])
        const flags = []
        if (u.behavior?.gaps?.some((g) => g.source === id)) flags.push('gap')
        if (p.ledger?.[id]?.version === p.reviewId) flags.push('sent')
        files.get(row.file).push([id, row.line ?? row.start, row.end, row.side || 'after', ...flags])
      }
    }
    const prior = p.unitReviews?.[u.id] || p.findingHistory?.[u.id]
    let testDelta
    if (prior?.tests && u.reasons?.includes('TEST_CHANGED')) {
      const key = ([k, id]) => JSON.stringify([k, id])
      const remaining = new Map(prior.tests.map((t) => [key(t), t]))
      const changed = []
      for (const c of u.cases) {
        const row = [c.key, c.id, c.status, c.fingerprint ?? null]
        const old = remaining.get(key(row))
        if (!old || JSON.stringify(old) !== JSON.stringify(row)) changed.push(row.slice(0, 3))
        remaining.delete(key(row))
      }
      const oldSources = new Map(prior.testSources || []),
        newSources = new Map(u.testSources || [])
      const inputs = [...new Set([...oldSources.keys(), ...newSources.keys()])].filter(
        (id) => oldSources.get(id) !== newSources.get(id),
      )
      testDelta = {
        inputs,
        changed,
        removed: [...remaining.values()].map((t) => t.slice(0, 2)),
        review:
          inputs.length || changed.length || remaining.size
            ? undefined
            : 'Check test bodies, helpers and commands even if case identities match.',
      }
    }
    return {
      testDelta,
      unit: u.id,
      bundle: u.bundle,
      title: u.title,
      status: u.status,
      level: u.level,
      delta: u.reasons,
      inherited: !!u.inherited,
      tests,
      files: [...files].map(([f, sites]) => [f, include.has('sites') ? sites : sites.length]),
      roots: include.has('roots') ? u.roots : undefined,
      previous:
        include.has('prior') && prior ? { finding: prior.finding, reviewId: prior.reviewId } : undefined,
      gaps: include.has('gaps')
        ? u.behavior?.gaps
        : u.behavior?.gaps?.map((g) => [g.id, g.kind, g.source]),
      probes: (p.probes || [])
        .filter((x) => x.ok && x.evidenceId === p.evidence && x.contract && x.contract === u.contract)
        .map((x) => x.id),
    }
  })
}
