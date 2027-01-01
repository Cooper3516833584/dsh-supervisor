import { approve } from './decision.mjs'
import { randomUUID } from 'node:crypto'
import { need } from '../dsh/util.mjs'
export function mergeDraft(p, a) {
  if (!a.draft) return a
  need(a.decision === 'accept', 'Resume an acceptance draft only with accept')
  const d = p.reviewDraft
  need(d && a.draft === d.id && d.evidence === p.evidence, 'Draft is stale or unknown')
  const replace = new Set((a.reviews || []).flatMap((x) => x.units))
  return {
    ...d.input,
    ...a,
    decision: d.input.decision,
    note: a.note || d.input.note,
    manualEvidence: a.manualEvidence || d.input.manualEvidence,
    manual: [...(d.input.manual || []), ...(a.manual || [])],
    reviews: [
      ...d.input.reviews
        .map((x) => ({ ...x, units: x.units.filter((k) => !replace.has(k)) }))
        .filter((x) => x.units.length),
      ...(a.reviews || []),
    ],
  }
}
export function partialReview(store, r, p, a, error) {
  const v = store.load(r.id, p.reviewId)
  const groups = [],
    missing = [],
    seen = new Set()
  for (const x of a.reviews || []) {
    try {
      approve(store, r, p, { ...a, decision: 'reject', reviews: [x] })
      need(
        x.units.every((k) => !seen.has(k)),
        'Duplicate unit',
      )
      groups.push(x)
      for (const k of x.units) seen.add(k)
    } catch (err) {
      missing.push({ units: x.units, reason: err.message })
    }
  }
  for (const u of v.units)
    if (
      u.level >= 2 &&
      !u.inherited &&
      p.revalidated?.[u.id] !== p.evidence &&
      !seen.has(u.id) &&
      !missing.some((x) => x.units.includes(u.id))
    )
      missing.push({ units: [u.id], reason: 'Supply finding and linked evidence' })
  if (!missing.length) throw error
  const id = 'A' + randomUUID().slice(0, 12)
  p.reviewDraft = {
    id,
    evidence: p.evidence,
    input: {
      decision: a.decision,
      note: a.note,
      reviews: groups,
      manual: a.manual?.filter((m) => m.units.every((id) => seen.has(id))),
      manualEvidence: a.manualEvidence,
      acknowledgedBaselineFailures: a.acknowledgedBaselineFailures,
    },
  }
  store.save(r)
  return { state: 'REVIEW_INCOMPLETE', draft: id, delivery: p.deliveryRef, retained: [...seen], missing }
}
