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
