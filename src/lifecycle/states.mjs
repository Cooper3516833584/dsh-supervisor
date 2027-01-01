export function actions(p) {
  switch (p?.state) {
    case 'CHECK_ERROR':
    case 'TIMEOUT':
      return [...(p.evidence && p.reviewId ? ['inspect', 'reject'] : []), 'recheck']
    case 'REVIEW':
      return ['inspect', 'probe', 'accept', 'reject', 'recheck']
    case 'NEEDS_FIX':
      return ['repair', 'recheck']
    case 'TAKEOVER':
      return ['recheck']
    case 'QUESTION':
      return ['answer']
    case 'READY':
      return ['dispatch']
    case 'PAUSED':
    case 'RUNTIME_ERROR':
    case 'API_ERROR':
    case 'RECOVERY_REQUIRED':
      return ['resume']
    default:
      return []
  }
}
export function outcome(p, e) {
  const partial = p.state === 'CHECK_ERROR' || p.state === 'TIMEOUT'
  return {
    execution: 'COMPLETED',
    verification: e.drift ? 'WORKSPACE_DRIFT' : partial ? p.state : e.ok ? 'PASSED' : 'FAILED',
    review: 'REVIEWABLE',
    completeness: partial ? 'partial' : 'complete',
    canRepair: p.id !== 'DISCOVERY' && p.repairs < 3,
    allowedActions: actions(p).filter(
      (a) =>
        a !== 'accept' || e.ok || e.results.some((x) => x.diagnosis?.cases.some((c) => c.baselineId)),
    ),
  }
}
export function removable(r, p) {
  if (
    !r.plan ||
    p.state !== 'CANCELLED' ||
    p.dispatch ||
    p.baseline ||
    p.transferPending ||
    p.report ||
    p.evidence
  )
    return false
  const others = r.plan.phases.filter((q) => q.id !== p.id)
  return (
    others.length > 0 &&
    !others.some((q) => q.after.includes(p.id)) &&
    r.plan.requirements.every((q) =>
      others.some((o) => r.phases[o.id]?.state !== 'CANCELLED' && o.requirements.includes(q.id)),
    )
  )
}
