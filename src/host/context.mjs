import { randomUUID } from 'node:crypto'
import { need } from '../dsh/util.mjs'
import { inventoryBrief } from '../planning/compiler.mjs'
const readOnly = ['read', 'inspect', 'status', 'wait', 'usage', 'compare']
const phaseNames = ['decide', 'inspect', 'review', 'control', 'respond']
export function resolveRequest(engine, name, input) {
  const a = { ...input }
  const result = (list) => ({ selection: { state: 'SELECTION_REQUIRED', available: list } })
  if (name === 'begin') {
    a.view ??= 'agent'
  } else if (!['status', 'storage', 'compare'].includes(name)) {
    if (
      name === 'read' &&
      (a.kind === 'resume_delivery' ||
        (a.kind === 'delivery' && (a.section || a.units || a.file || a.ids)))
    ) {
      a.view ??= 'agent'
      need(
        a.view === 'agent' || !(a.receivedSections || a.section || a.units || a.file || a.ids),
        'Use agent view for filtered delivery recovery',
      )
      if ((a.file || a.ids) && !a.section) a.section = 'proof'
    }
    if (name === 'plan' && a.discoveryReview) {
      need(!a.delivery || a.delivery === a.discoveryReview.delivery, 'Conflicting discovery')
      a.delivery = a.discoveryReview.delivery
    }
    if (name === 'plan' && a.inherit) {
      need(!a.phaseId || a.phaseId === a.inherit, 'Conflicting predecessor')
      a.phaseId = a.inherit
    }
    if (name === 'control' && a.action === 'reconcile_preparation') a.phaseId ??= 'DISCOVERY'
    if (name === 'usage' && a.taskId && !a.runId)
      a.runId = [...engine.runs.values()].find((r) => r.taskId === a.taskId)?.id
    let ref
    if (typeof a.delivery === 'string') {
      need(/^D[1-9]\d*$/.test(a.delivery), 'Supply a D reference from this thread')
      ref = engine.store.db
        .prepare('SELECT run,phase,seq,data,kind FROM events WHERE seq=?')
        .get(Number(a.delivery.slice(1)))
      need(
        ref && ['review_ready', 'check_error', 'question', 'interrupted'].includes(ref.kind),
        'Unknown delivery',
      )
      need(
        (!a.runId || a.runId === ref.run) && (!a.phaseId || a.phaseId === ref.phase),
        'Conflicting delivery target',
      )
      a.runId = ref.run
      a.phaseId = ref.phase
    }
    if (!a.runId) {
      const active = [...engine.runs.values()].filter((r) => !r.closed && !r.cancelledAt)
      if (active.length !== 1) return result(active.map((r) => ({ runId: r.id, created: r.created })))
      a.runId = active[0].id
    }
    const r = engine.runs.get(a.runId)
    need(r, 'Unknown run in this thread')
    if (ref) {
      const e = JSON.parse(ref.data)
      if (name !== 'read' || !['delivery', 'resume_delivery'].includes(a.kind)) {
        const phase = engine.phases(r).find((p) => p.id === ref.phase)
        need(
          phase && e.dispatch === phase.dispatch && (!e.evidenceId || e.evidenceId === phase.evidence),
          'Stale delivery. Read current status.',
        )
        need(!a.evidenceId || a.evidenceId === e.evidenceId, 'Conflicting evidence')
        a.evidenceId = e.evidenceId
        if (name === 'respond' && a.action === 'answer') {
          need(ref.kind === 'question' && (!a.key || a.key === e.key), 'Conflicting question')
          a.key = e.key
        }
      }
    }
    if (phaseNames.includes(name) && !a.phaseId) {
      const possible = engine
        .phases(r)
        .filter((p) =>
          name === 'respond'
            ? ['RUNNING', 'QUESTION'].includes(p.state)
            : name === 'control'
              ? !['ACCEPTED', 'SUPERSEDED', 'CANCELLED'].includes(p.state)
              : !!p.evidence && !['SUPERSEDED', 'CANCELLED', 'ACCEPTED'].includes(p.state),
        )
      if (possible.length !== 1)
        return result(possible.map((p) => ({ phaseId: p.id, delivery: p.deliveryRef, state: p.state })))
      a.phaseId = possible[0].id
    }
    if (name === 'dispatch' && !a.phases) {
      const ready = Object.values(r.phases)
        .filter((p) => engine.ready(r, p))
        .map((p) => p.id)
      if (ready.length !== 1) return result(ready)
      a.phases = ready
    }
    if (name === 'review') {
      if (
        ['failed_cases', 'changed_tests', 'selected_tests', 'focused_tests', 'function_cases'].includes(
          a.action,
        )
      ) {
        a.verification = { ...a.verification, kind: a.action }
        a.action = 'probe'
      }
      if (a.action === 'integration') a.action = 'recheck'
      if (a.action === 'compare') a.action = 'baseline'
    }
    if (name === 'discover') a.markdown ??= inventoryBrief + '\n' + r.goal
    if (['plan', 'dispatch'].includes(name)) a.expectedRevision ??= r.rev
    if (name === 'decide' || name === 'plan' || (name === 'review' && a.action === 'checkpoint')) {
      if (a.verified) {
        a.manual = [
          ...(a.manual || []),
          ...a.verified.flatMap((x) => (x.coverage || []).map((m) => ({ ...m, units: x.units }))),
          ...a.verified
            .filter((x) => x.source)
            .map(({ units, source, finding }) => ({ units, source, finding })),
        ]
        if (!a.manual.length) delete a.manual
        a.reviews = [
          ...(a.reviews || []),
          ...a.verified.map((x) => ({
            units: x.units,
            result: 'verified',
            basis: x.evidence || [],
            autoLink: !x.evidence,
            finding: x.finding,
          })),
        ]
      }
      if (a.manual) a.manualEvidence ??= a.manual.map((x) => x.source + ' ' + x.finding).join('\n')
      if (a.defects)
        a.defects = a.defects.map((d) => ({
          ...d,
          unitId: d.unitId || d.unit,
          fix: d.fix || 'Investigate the root cause before implementing the expected behavior.',
        }))
      a.note ??=
        a.defects?.map((x) => x.actual).join('\n') ||
        a.reviews?.map((x) => x.finding).join('\n') ||
        a.manualEvidence
    }
    if (name === 'finish') a.note ??= a.summary
    if (
      !a.delivery &&
      ['decide', 'review', 'plan'].includes(name) &&
      consumes(name, a) &&
      a.phaseId &&
      !a.evidenceId &&
      a.ackThrough == null
    ) {
      const p = engine.phases(r).find((x) => x.id === a.phaseId)
      if (p?.deliveryRef && p.evidence && name === 'decide' && a.decision !== 'repair')
        need(false, 'Use current delivery ' + p.deliveryRef + ' or explicit evidenceId')
    }
  }
  if (!readOnly.includes(name) && !a.requestId) {
    // A fresh begin is never inferred from another begin. Explicit IDs support reconnect across requests.
    a.requestId = randomUUID()
  }
  return { args: a }
}
export function reference(engine, r, events) {
  for (const ev of events || []) {
    if (!['review_ready', 'check_error', 'question', 'interrupted'].includes(ev.kind)) continue
    ev.delivery = 'D' + ev.seq
    const p = engine.phases(r).find((p) => p.id === ev.phase)
    if (p && ev.dispatch === p.dispatch && (!ev.evidenceId || ev.evidenceId === p.evidence))
      p.deliveryRef = ev.delivery
  }
}

export function consumes(name, a) {
  return (
    name === 'decide' ||
    (name === 'review' &&
      ['recheck', 'integration', 'baseline', 'compare', undefined].includes(a.action)) ||
    (name === 'respond' && ['answer', 'reply'].includes(a.action)) ||
    (name === 'control' && ['resume', 'cancel', 'reconcile_preparation'].includes(a.action)) ||
    (name === 'plan' && (a.action === 'supersede' || (!!a.discoveryReview && a.action === 'submit')))
  )
}
