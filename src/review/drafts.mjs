import { approve } from './decision.mjs'
import { randomUUID } from 'node:crypto'
import { need } from '../dsh/util.mjs'
export function mergeDraft(p, a) {
  if (!a.draft) return a
  const d = p.reviewDraft
  need(
    d && a.draft === d.id && d.evidence === p.evidence && d.input.decision === a.decision,
    'Draft is stale or unknown',
  )
  const replace = new Set((a.reviews || []).flatMap((x) => x.units))
  const keep = (xs) =>
    (xs || [])
      .map((x) => ({ ...x, units: x.units.filter((k) => !replace.has(k)) }))
      .filter((x) => x.units.length)
  return {
    ...d.input,
    ...a,
    note: a.note || d.input.note,
    manualEvidence: a.manualEvidence || d.input.manualEvidence,
    manual: [
      ...keep(d.input.manual),
      ...(d.input.manual || []).filter(
        (m) =>
          m.groups &&
          m.units.every((k) => replace.has(k)) &&
          !a.manual?.some(
            (n) =>
              n.units.some((k) => m.units.includes(k)) && n.groups?.some((g) => m.groups.includes(g)),
          ),
      ),
      ...(a.manual || []),
    ],
    reviews: [...keep(d.input.reviews), ...(a.reviews || [])],
  }
}
export function partialReview(store, r, p, a, error) {
  const v = store.load(r.id, p.reviewId)
  const groups = [],
    manual = [],
    missing = [],
    seen = new Set()
  const scope = (x, id) => ({ ...x, units: [id] })
  for (const x of a.reviews || []) {
    for (const id of x.units) {
      try {
        need(!seen.has(id), 'Duplicate unit')
        const related = (a.manual || []).filter((m) => m.units.includes(id)).map((m) => scope(m, id))
        const unit = v.units.find((u) => u.id === id)
        need(unit, 'Unknown review unit')
        // Reject invented evidence even when a group has some usable references.
        const group = { ...x, units: x.units.filter((k) => v.units.some((u) => u.id === k)) }
        const record = approve(
          store,
          r,
          p,
          {
            ...a,
            decision: 'reject',
            reviews: [group],
            manual: related,
            onlyUnit: id,
            defects: undefined,
          },
          v,
        )[id]
        need(record, 'Missing evidence')
        groups.push({ ...scope(x, id), basis: record.basis })
        manual.push(...related)
        seen.add(id)
      } catch (err) {
        if (err.groups?.length && !seen.has(id)) {
          // Retry only the uncovered groups against the same immutable review.
          groups.push(scope(x, id))
          manual.push(...(a.manual || []).filter((m) => m.units.includes(id)).map((m) => scope(m, id)))
        }
        missing.push({
          units: [id],
          reason: err.message,
          invalid: err.invalid,
          groups: err.groups,
          bundle: v.units.find((u) => u.id === id)?.bundle,
        })
      }
    }
  }
  for (const m of a.manual || [])
    for (const id of m.units)
      if (!seen.has(id) && !missing.some((x) => x.units.includes(id)))
        missing.push({ units: [id], reason: 'Pair manual evidence with a related reviewed unit' })
  if (a.decision === 'accept')
    for (const u of v.units)
      if (
        u.level >= 2 &&
        !u.inherited &&
        !(p.reviewId && p.checkpoints?.[u.id]?.reviewId === p.reviewId) &&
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
      manual,
      defects: a.defects,
      manualEvidence: a.manual?.length
        ? manual.map((m) => m.source + ' ' + m.finding).join('\n')
        : a.manualEvidence,
      acknowledgedBaselineFailures: a.acknowledgedBaselineFailures,
    },
  }
  store.save(r)
  return { state: 'REVIEW_INCOMPLETE', draft: id, delivery: p.deliveryRef, retained: [...seen], missing }
}
