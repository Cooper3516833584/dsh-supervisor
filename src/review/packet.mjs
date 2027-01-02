import { obligations } from './paths.mjs'
import { fingerprint } from '../checks.mjs'
const unique = (a) => [...new Set(a)]
const hot =
  /access|isolation|permission|external effect|state transition|assertion removed|bypass|deletion|unavailable|declared|migration/i
// Full evidence stays in the review archive. Default packets contain decision inputs.
export function packet(review, index, r) {
  const full = r.delivery?.mode === 'full'
  const proof = {},
    units = [],
    inheritedUnits = [],
    evidence = review.evidence
  for (const u of review.units) {
    const ids = u.refs.filter((id) => id.startsWith('E'))
    const tests = u.refs.filter((id) => id.startsWith('T'))
    const bundle = 'EV' + fingerprint([u.id, u.hash, ids, tests]).slice(0, 14)
    u.bundle = bundle
    evidence[bundle] = { unit: u.id, refs: [...u.refs], scope: u.roots, status: u.status }
    u.refs.push(bundle)
    if (u.inherited) {
      inheritedUnits.push(u.id)
      if (!full) continue
    }
    const risks = review.risks.filter((x) => u.risks.includes(x.id))
    const marked = risks.filter((x) => x.declared || (x.level >= 3 && hot.test(x.reason)))
    const pivots = new Set(marked.map((x) => x.file + ':' + x.line))
    // A file target may own hundreds of unrelated symbols. Inline controls for explicit
    // symbols and changes at affected sites, retain the whole bundle by reference.
    const targets = review.contracts.find((c) => c.id === u.contract)?.targets || []
    const specific = new Set(u.roots.filter((k) => targets.some((t) => k === t || k.endsWith('::' + t))))
    const linked = new Set(
      [...u.guards, ...(u.controls || []), ...u.effects, ...u.assertions]
        .filter(([k, l]) => specific.has(k) || pivots.has(k.split('::')[0] + ':' + l))
        .map(([k, l]) => k.split('::')[0] + ':' + l),
    )
    const focus = ids.filter((id) => {
      const x = evidence[id]
      return (
        full ||
        u.behavior?.gaps.some((x) => x.source === id) ||
        (u.contract && u.level >= 3 && linked.has(x.file + ':' + x.line)) ||
        (pivots.has(x.file + ':' + x.line) &&
          /permission|enabled|allow|deny|fallback|mock|assert|skip|except|authoriz|admin|group_id|user_id|policy|tenant|scope/i.test(
            x.text,
          ))
      )
    })
    // Preserve every decision-relevant signal, but group repeated warnings by cause.
    const counts = {}
    for (const [, , h] of u.hints) counts[h] = (counts[h] || 0) + 1
    const warnings = unique(u.warnings.filter((w) => !u.hints.some((h) => h.join(' ') === w)))
    const effects = unique(u.effects.filter((x) => u.roots.includes(x[0])).map((x) => x[3] || x[2]))
    const basis = [bundle]
    for (const id of focus) proof[id] = evidence[id]
    const row = {
      id: u.id,
      coverage: u.behavior?.status,
      gaps: u.behavior?.gaps?.length
        ? obligations(u).flatMap((b) => b.gaps.map((g) => ({ ...g, group: b.id })))
        : undefined,
      title: u.title,
      invariant: u.invariant,
      retained: u.retained,
      disposition: u.disposition,
      suggestion:
        u.status === 'TESTED' && !u.unresolved.length
          ? undefined
          : u.cases.length
            ? 'Inspect assertions and unresolved paths or verify selected_tests'
            : 'Check the path with a targeted probe or scoped manual finding',
      contract: u.contract,
      level: u.level,
      signals: u.signals,
      status: u.status,
      basis,
      tests: u.cases.length,
      testEvidence: tests[0],
      focus: focus.length ? focus : undefined,
      effects: effects.length ? effects : undefined,
      warnings: warnings.length ? warnings : undefined,
      hints: u.hints.length ? counts : undefined,
      uncertain: u.unresolved.length || undefined,
      delta: u.reasons,
    }
    if (full) {
      row.details = u
      for (const id of u.refs) proof[id] = evidence[id]
    }
    if (!u.inherited) units.push(row)
  }
  return {
    units,
    proof,
    inheritedUnits,
    gapDetails: index.unavailable.map((file) => [
      file,
      index.restricted?.includes(file) ? 'RESTRICTED' : 'UNAVAILABLE',
    ]),
    analysisGaps: index.unavailable,
    analysisError: index.error,
  }
}
export function publicView(text, discovery) {
  if (typeof text !== 'string') return text
  const seen = new Set()
  // Suppress redundant headings and completed routine sections only. Never slice text.
  const sections = text.split(/(?=^#{1,6} )/m)
  const alert =
    /warn|fail|unresolved|unable|risk|block|issue|error|deviat|untested|not |skip|uncertain|missing|incomplete|limitation|unknown|pending|outside|caveat/i
  const selected = sections.filter((s) => {
    if (seen.has(s)) return false
    seen.add(s)
    if (alert.test(s)) return true
    if (
      /^#+ (?:Routine progress|Completed milestones|Task recap|Original brief|Execution log)\s*$/im.test(
        s,
      )
    )
      return false
    return (
      !discovery ||
      !/^#+ (?:Existing Tests|Architecture|File inventory|Module listing|Files inspected|Reference index)\s*$/im.test(
        s,
      )
    )
  })
  return selected.join('').trim() ? selected.join('') : text
}
