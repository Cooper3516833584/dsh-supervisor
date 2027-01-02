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
  const rules = [
    [
      'Conflicting supersede fields',
      'ARGUMENT_CONFLICT',
      {
        conflicts: ['inherit', 'phase'],
        remove: ['phase'],
        keep: ['inherit', 'additionalTargets', 'remainingWork'],
      },
    ],
    ['Supply additionalTargets', 'MISSING_FIELD', { field: 'additionalTargets' }],
    ['Supply remainingWork', 'MISSING_FIELD', { field: 'remainingWork' }],
    [
      'Require additional scope',
      'IN_SCOPE_REPAIR',
      { suggestion: 'Keep this delivery. Use dsh_decide reject with defects only.' },
    ],
    [
      'Use defects with reject',
      'INVALID_REPAIR',
      { suggestion: 'Use decision reject, current delivery and defects. Omit stale evidenceId.' },
    ],
    ['Supply behavioral invariants', 'MISSING_FIELD', { field: 'verification.contracts[].invariants' }],
    ['Replace placeholder', 'INVALID_REPAIR', {}],
    ['Missing host thread', 'HOST_BINDING_REQUIRED', { field: 'hostThreadId' }],
    ['Write a concrete brief', 'INVALID_BRIEF', { field: 'markdown' }],
  ]
  for (const [prefix, code, fields] of rules)
    if (message.includes(prefix))
      return {
        ok: false,
        dispatched: false,
        retryable: true,
        error: { code, message, ...fields },
        next: 'Correct only the indicated arguments. No repair started. Do not take over implementation.',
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
