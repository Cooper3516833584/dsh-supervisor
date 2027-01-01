import { fingerprint } from '../checks.mjs'
// Keep the original event immutable. Only shorten the live agent view on subsequent deliveries.
export function deliver(r, p, e, review, compact) {
  const book = (p.transmission ??= { units: {}, proof: {} })
  const metrics = (r.reviewMetrics ??= {})
  const previous = book.last
  if (!e.delivery || previous === e.delivery) return
  const previousUnits = book.units
  book.units = {}
  const pending = [],
    repeated = [],
    unconfirmed = new Set()
  for (const u of e.units || []) {
    const key = fingerprint([u.basis, u.status, u.focus, u.warnings, u.gaps])
    const prior = previousUnits[u.id]
    book.units[u.id] = { key, delivery: e.delivery }
    if (prior?.key === key && !p.failedUnits?.includes(u.id)) pending.push(u.id)
  }
  for (const [id, value] of Object.entries(e.proof || {})) {
    const hash = fingerprint(value)
    const prior = book.proof[id]
    if (prior?.hash === hash && !compact)
      metrics.repeatedEvidenceBytes =
        (metrics.repeatedEvidenceBytes || 0) + Buffer.byteLength(JSON.stringify(value))
    if (prior?.hash === hash && compact) {
      repeated.push(id)
      if (prior.state === 'sent') unconfirmed.add(prior.delivery)
      delete e.proof[id]
      continue
    }
    book.proof[id] = { hash, delivery: e.delivery, state: 'sent', review: e.reviewId }
  }
  if (compact && previous && (pending.length || repeated.length)) {
    const same = book.snapshot === review.workspaceFingerprint
    e.reuse = {
      from: previous,
      workspaceUnchanged: same,
      pending,
      unchangedProof: repeated.length,
      unconfirmed: [...unconfirmed],
    }
    e.units = e.units.map((u) =>
      pending.includes(u.id)
        ? {
            id: u.id,
            title: u.title,
            level: u.level,
            basis: u.basis,
            status: u.status,
            prior: previous,
            gapIds: u.gaps?.map((g) => g.id),
          }
        : u,
    )
    if (same) e.edits = []
    metrics.proofReferences = (metrics.proofReferences || 0) + repeated.length
    metrics.pendingReferences = (metrics.pendingReferences || 0) + pending.length
  }
  book.last = e.delivery
  book.snapshot = review.workspaceFingerprint
}
export function received(p, a) {
  const book = p.transmission
  if (!book) return
  for (const [id, item] of Object.entries(book.proof)) {
    if (a.confirmedIds?.includes(id) || a.reviews?.some((x) => x.basis.includes(id)))
      item.state = 'confirmed'
    else if (
      a.delivery === item.delivery &&
      a.receivedSections?.includes('proof') &&
      item.state === 'sent'
    )
      item.state = 'received'
  }
}
