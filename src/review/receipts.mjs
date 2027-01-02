import { sourceId } from './canonical.mjs'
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
    const key = fingerprint([
      u.basis,
      u.title,
      u.invariant,
      u.level,
      u.status,
      u.focus,
      u.warnings,
      u.gaps,
      u.coverage,
      u.signals,
      u.testEvidence,
      u.effects,
    ])
    const prior = previousUnits[u.id]
    book.units[u.id] = { key, delivery: e.delivery }
    if (prior?.key === key && !p.failedUnits?.includes(u.id)) pending.push(u.id)
  }
  for (const [id, value] of Object.entries(e.proof || {})) {
    const hash = fingerprint(value.anchor ? sourceId(value) : value)
    const prior = book.proof[id]
    if (prior?.hash === hash && !compact)
      metrics.repeatedEvidenceBytes =
        (metrics.repeatedEvidenceBytes || 0) + Buffer.byteLength(JSON.stringify(value))
    if (prior?.hash === hash && compact) {
      if (value.anchor && prior.line !== value.line) {
        ;(e.relocated ??= []).push([id, value.file, value.line, value.end])
        prior.line = value.line
        metrics.relocatedProof = (metrics.relocatedProof || 0) + 1
      }
      repeated.push(id)
      if (prior.state === 'sent') unconfirmed.add(prior.delivery)
      delete e.proof[id]
      continue
    }
    book.proof[id] = { hash, line: value.line, delivery: e.delivery, state: 'sent', review: e.reviewId }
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
            testEvidence: u.testEvidence,
            tests: u.tests,
            gapIds: [...new Set((u.gaps || []).map((g) => g.group || g.id))],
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

// Only send unresolved sites inline. All other source remains addressable by
// unit, file or ID in the immutable event. Never mark omitted excerpts as seen.
export function focusDelivery(e) {
  if (!e.units?.length || !e.proof) return
  const inline = new Set(e.units.flatMap((u) => (u.gaps || []).map((g) => g.source)))
  const files = new Map()
  for (const [id, v] of Object.entries(e.proof)) {
    if (!v?.file || !v.text || inline.has(id)) continue
    files.set(v.file, (files.get(v.file) || 0) + 1)
    delete e.proof[id]
  }
  if (files.size) {
    e.sourceIndex = [...files]
    for (const u of e.units)
      if (u.focus) {
        u.focus = u.focus.filter((id) => id in e.proof)
      }
  }
}

// Keep the complete immutable delivery, including every unexpected file.
// Scope violations prevent approval. Defer detailed unit review until scope is clean.
export function scopeBlock(event) {
  if (!event.outsidePaths?.length) return false
  const outside = new Set(event.outsidePaths)
  event.deferredReview = { units: event.units?.length || 0, unexpected: outside.size }
  event.units = []
  event.proof = {}
  delete event.sourceIndex
  event.edits = event.edits?.filter((row) => !row.some((x) => outside.has(x)))
  event.uncovered = event.uncovered?.filter((x) => !outside.has(x))
  event.next =
    'Scope blocked. Identify unexpected paths before rechecking. Read original delivery for all units. Never discard user files.'
  return true
}
