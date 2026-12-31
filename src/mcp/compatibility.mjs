// Keep published schemas usable by hosts that accept only homogeneous array items.
export function validateShape(schema) {
  if (!schema || typeof schema !== 'object') return
  if (Array.isArray(schema.items) || schema.prefixItems || schema.oneOf || schema.anyOf || schema.$ref)
    throw Error('Unsupported host tool parameter shape')
  for (const v of Object.values(schema)) validateShape(v)
}
export function normalize(name, raw) {
  if (name !== 'dsh_inspect' && name !== 'dsh_read') return raw
  function fix(q) {
    if (!q || typeof q !== 'object') return
    if (Array.isArray(q.ranges))
      q.ranges = q.ranges.map((x) =>
        Array.isArray(x) && x.length === 2 ? { start: x[0], end: x[1] } : x,
      )
    if (Array.isArray(q.queries)) q.queries.forEach(fix)
  }
  const copy = structuredClone(raw)
  fix(copy)
  fix(copy?.query)
  return copy
}
export function errorResponse(error) {
  const message = String(error?.message || error)
  const format = /Unsupported test format/.test(message)
  const info = {
    code: format ? 'INVALID_CHECK_FORMAT' : error?.issues ? 'INVALID_ARGUMENT' : 'OPERATION_FAILED',
    message,
  }
  if (format)
    Object.assign(info, {
      field: message.split(' at ')[1],
      supported: ['exit_code', 'pytest', 'junit', 'node', 'jest', 'vitest', 'go'],
      suggestion: 'Use exit_code for commands without a structured test report.',
    })
  return {
    ok: false,
    error: info,
    ...(format || error?.issues ? { dispatched: false, retryable: true } : {}),
  }
}
