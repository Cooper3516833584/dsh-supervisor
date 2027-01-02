// Sort sets at their call sites. Arrays inside records (argv, ordered rules and ASTs) keep their order.
export function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical)
  if (!x || typeof x !== 'object') return x
  return Object.fromEntries(
    Object.keys(x)
      .sort()
      .map((k) => [k, canonical(x[k])]),
  )
}
export function ordered(xs) {
  return xs
    .map((v) => [JSON.stringify(canonical(v)), v])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v)
}
export function sourceId(value) {
  if (!value?.file || typeof value.text !== 'string') return value
  if (value.anchor) return [value.file, value.side || 'after', value.anchor, value.text]
  const start = value.start ?? value.line
  return [value.file, start, value.end ?? start, value.side || 'after', value.text]
}
export function runnerKey(commands) {
  return [
    canonical(commands),
    process.platform,
    process.arch,
    process.version,
    process.env.PATH,
    process.env.VIRTUAL_ENV,
    process.env.PYTEST_ADDOPTS,
    process.env.PYTHONPATH,
  ]
}
export function disposition(reasons, previous, hash, parts) {
  if (!previous) return 'NEW'
  if (reasons.includes('ANALYSIS_GAP')) return 'BLOCKED'
  if (previous.hash === hash && !reasons.length) return 'INHERITED'
  if (
    previous.parts?.contract === parts.contract &&
    previous.parts?.implementation === parts.implementation
  )
    return 'PARTIAL_REVIEW'
  return 'INVALIDATED'
}

// Transport identity only. Approval still depends on the complete unit fingerprint.
// Anchor an unambiguous AST statement in its enclosing definition. If surrounding
// control flow or repeated sites make relocation uncertain, retain the line key.
export function sourceAnchors(graph, digest) {
  const byFile = new Map(),
    scopes = new Map()
  for (const d of graph.definitions.values()) {
    if (!byFile.has(d.file)) byFile.set(d.file, [])
    byFile.get(d.file).push(d)
  }
  for (const ds of byFile.values()) ds.sort((a, b) => a.end - a.line - (b.end - b.line))
  return (file, source, line, end) => {
    const d = byFile.get(file)?.find((d) => d.line <= line && end <= d.end)
    if (!d || graph.duplicates.has(d.id)) return
    if (!scopes.has(d.id)) {
      const rows = new Map()
      for (let i = d.line; i <= d.end; i++) {
        const key = source[i - 1]
        rows.set(key, rows.has(key) ? null : i)
      }
      scopes.set(d.id, rows)
    }
    if (scopes.get(d.id).get(source[line - 1]) !== line) return
    const context = (graph.nodes.get(d.id) || [])
      .filter((n) => n.line <= line && n.end >= end)
      .map((n) => [n.kind, n.name, n.target, n.effectType])
    if (!context.length && d.line !== line) return
    return digest([
      d.id,
      d.kind,
      context,
      source.slice(Math.max(d.line - 1, line - 2), line - 1),
      source.slice(end, Math.min(end + 1, d.end)),
    ])
  }
}
