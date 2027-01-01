import { scrub } from '../cache.mjs'
// Resolve only by a later observable success for this phase and this check.
export function issueHistory(events, host) {
  const items = new Map()
  function record(phase, category, code, target, time, evidence, detail, count = 1) {
    const id = JSON.stringify([phase, category, code, target])
    const item = items.get(id) || {
      id: 'I' + (items.size + 1),
      phase,
      category,
      code,
      target,
      first: time,
      count: 0,
      evidence: [],
    }
    item.count += count
    item.last = time
    item.impact =
      category === 'baseline'
        ? 'Explicit acknowledgement required'
        : category === 'project'
          ? 'Review and regression evidence required'
          : 'Check execution and evidence completeness'
    item.status = category === 'baseline' ? 'REPRODUCED' : 'OBSERVED'
    if (detail) item.detail = scrub(detail)
    if (evidence) item.evidence.push(evidence)
    items.set(id, item)
    return item
  }
  function resolved(event, match) {
    for (const item of items.values())
      if (item.phase === event.phase && item.status === 'OBSERVED' && match(item)) {
        item.status = 'RECOVERED'
        item.outcome = event.evidenceId || 'D' + event.seq
      }
  }
  for (const e of events) {
    const add = (category, code, target, detail) =>
      record(e.phase, category, code, target, e.time, e.evidenceId || 'D' + e.seq, detail)
    if (e.kind === 'review_ready') {
      if (!e.drift && e.completeness === 'complete')
        resolved(e, (x) => x.code === 'WORKSPACE_DRIFT' || (x.code === 'CHECK_ERROR' && !x.target))
      if (e.drift) add('workspace', 'WORKSPACE_DRIFT')
      for (const x of e.checks || []) {
        if (x.recovered) add('runner', x.recovered, x.key)
        if (x.ok && !x.failed && !e.drift)
          resolved(e, (z) => z.target === x.key && ['project', 'runner'].includes(z.category))
        else if (
          x.failed &&
          e.baselineFailures?.length === x.failed &&
          !x.errors &&
          e.checks.filter((c) => c.failed).length === 1
        )
          add('baseline', 'EXISTING_FAILURE', x.key, e.baselineFailures.join(' '))
        else if (!x.ok || x.failed)
          add(
            x.failed ? 'project' : 'runner',
            x.issue || x.category || 'FAILED',
            x.key,
            x.progress?.lastCase,
          )
      }
      if (e.outsidePaths?.length) add('workspace', 'OUTSIDE_SCOPE', undefined, e.outsidePaths.join(', '))
      else resolved(e, (z) => z.code === 'OUTSIDE_SCOPE')
      if (e.analysisGaps?.length)
        add('analysis', 'INCOMPLETE_INDEX', undefined, e.analysisGaps.join(', '))
    } else if (e.kind === 'decision') {
      if (e.decision === 'reject') add('project', 'REPAIR_REQUIRED', undefined, e.note)
      if (e.decision === 'accept') resolved(e, (x) => x.code === 'REPAIR_REQUIRED')
    } else if (e.kind === 'cancelled') add('execution', 'CANCELLED')
    else if (['check_error', 'interrupted', 'degraded', 'retry', 'recovery_required'].includes(e.kind))
      add(
        e.kind === 'check_error' ? 'runner' : 'execution',
        e.category || e.kind.toUpperCase(),
        undefined,
        e.error || e.reason,
      )
  }
  for (const x of host || []) {
    const row = record('host', 'host', x.type, x.tool, x.first, undefined, x.detail, x.count)
    row.last = x.last
  }
  return [...items.values()]
}
