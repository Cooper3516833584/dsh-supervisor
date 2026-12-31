// Compare content marks from the first and last verified manifests per workspace.
// Observed intermediate files belong in the audit trail, never the final patch.
export function netChanges(engine, r, events) {
  const scopes = new Map()
  for (const event of events) {
    if (event.kind !== 'review_ready') continue
    const phase = engine.phases(r).find((p) => p.id === event.phase)
    const body = event.artifactId ? engine.store.load(r.id, event.artifactId) : event
    if (!phase?.baseline || !body.reviewId) continue
    const view = engine.store.load(r.id, body.reviewId)
    if (!view.snapshotId) continue
    const workspace = engine.spec(r, phase).cwd
    if (!scopes.has(workspace))
      scopes.set(workspace, {
        start: engine.store.load(r.id, phase.baseline),
        seen: new Set(),
        outside: new Set(),
      })
    const scope = scopes.get(workspace)
    for (const f of body.files || []) scope.seen.add(f)
    for (const f of body.outsidePaths || []) scope.outside.add(f)
    scope.end = engine.store.load(r.id, view.snapshotId)
  }
  const changes = [],
    restored = [],
    temporary = [],
    outsideScopeEvents = []
  for (const [workspace, { start, end, seen, outside }] of scopes) {
    for (const file of outside) outsideScopeEvents.push({ workspace, file })
    for (const file of new Set([...Object.keys(start), ...Object.keys(end), ...seen])) {
      const before = start[file] ?? null,
        after = end[file] ?? null
      if (before !== after)
        changes.push({
          workspace,
          file,
          before,
          after,
          action: before === null ? 'added' : after === null ? 'deleted' : 'modified',
        })
      else if (seen.has(file)) (before === null ? temporary : restored).push({ workspace, file })
    }
  }
  return { changes, restored, temporary, outsideScopeEvents }
}
