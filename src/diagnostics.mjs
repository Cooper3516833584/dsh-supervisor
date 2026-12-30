import { createHash } from 'node:crypto'
import { scrub } from './cache.mjs'
export function caseInfo(id, status, raw = '') {
  const value = scrub(raw)
    .replace(/0x[\da-f]{6,}/gi, '<address>')
    .replace(/(pytest-of-[^\\/\s]+[\\/]pytest-)\d+/g, '$1#')
    .trim()
  const assertion = value.match(/(?:assert|AssertionError[: ]+)\s*([^\n=]{1,160})\s*==\s*([^\n]{1,160})/)
  const short = value
    .split(/\r?\n/)
    .filter((v) => v.trim())
    .slice(-6)
    .join('\n')
  return {
    id: scrub(id),
    status,
    ...(value && {
      fingerprint: createHash('sha256').update(value).digest('hex'),
      exception: value.match(/\b\w*(?:Exception|Error)\b/)?.[0],
      location: value.match(/[\w./\\-]+\.(?:py|[jt]sx?|go):\d+/)?.[0],
      expected: value.match(/expected[: ]+([^\n]+)/i)?.[1]?.slice(0, 150) ?? assertion?.[2],
      actual: value.match(/(?:received|actual)[: ]+([^\n]+)/i)?.[1]?.slice(0, 150) ?? assertion?.[1],
      detail: short.slice(-520),
    }),
  }
}
export function classify(cases = [], prior = undefined) {
  const old = new Map(prior?.map((x) => [x.id, x])),
    seen = new Set(),
    out = []
  for (const x of cases) {
    const prev = old.get(x.id)
    let kind
    if (seen.has(x.id)) kind = 'DUPLICATE_ID'
    else if (x.status === 'skipped' && prev?.status !== 'skipped') kind = prior ? 'NEW_SKIP' : 'SKIPPED'
    else if (x.status === 'error') kind = 'SETUP_ERROR'
    else if (x.status === 'failed')
      kind = !prior
        ? 'NO_BASELINE'
        : prev?.status !== 'failed'
          ? 'NEW_REGRESSION'
          : x.fingerprint && x.fingerprint === prev.fingerprint
            ? 'EXISTING_FAILURE'
            : 'CHANGED_FAILURE'
    else if (x.status === 'passed' && prev?.status === 'failed') kind = 'RESOLVED'
    if (kind) out.push({ kind, ...x })
    seen.add(x.id)
  }
  for (const [id] of old) if (!seen.has(id)) out.push({ kind: 'DROPPED', id })
  return out
}
export function diagnose(result, prior = undefined) {
  const cases = classify(result.tests?.cases, prior)
  const text = [result.tail, ...cases.map((x) => x.detail)].join('\n')
  const category = cases.some((x) => ['DROPPED', 'NEW_SKIP', 'DUPLICATE_ID'].includes(x.kind))
    ? 'COVERAGE_DROP'
    : result.expired
      ? 'RUNNER_TIMEOUT'
      : result.spawnError
        ? 'RUNNER_START'
        : result.issue === 'PYTEST_TEMP_DENIED' || result.issue === 'TEMP_PREFLIGHT'
          ? 'TEMP_PERMISSION'
          : /ModuleNotFoundError|Cannot find module|No module named/i.test(text)
            ? 'MISSING_DEPENDENCY'
            : /error collecting|collection error/i.test(text)
              ? 'COLLECTION_ERROR'
              : result.tests?.errors
                ? 'TEST_SETUP_ERROR'
                : result.tests?.failed || /AssertionError/.test(text)
                  ? 'ASSERTION_FAILURE'
                  : result.issue || (!result.ok ? 'UNKNOWN' : undefined)
  return {
    category,
    cases,
    dependency: text.match(/(?:No module named|Cannot find module)\s+['"]?([\w./@-]+)/i)?.[1],
    action: result.ok
      ? 'review'
      : result.expired || result.checkError
        ? 'resolve_environment_and_recheck'
        : 'inspect_and_repair',
    tail: result.ok ? undefined : scrub(result.tail).slice(-480),
  }
}
export const intact = (cases) => cases.every((x) => ['RESOLVED', 'EXISTING_FAILURE'].includes(x.kind))
