import { caseInfo } from '../diagnostics.mjs'
import { fingerprint } from '../checks.mjs'
export function normalizeRoots(text, dir) {
  const parts = dir.split(/[\\/]/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const root = new RegExp(
    '(?:file:\\/\\/\\/?)?' + parts.join('[\\\\/]+') + '(?=[\\\\/]|$|[\\s"\\x27])',
    /^[a-z]:/i.test(dir) ? 'ig' : 'g',
  )
  return text
    .replace(root, '<root>')
    .replace(/<root>(?:[\\/]+[\w.@-]+)+/g, (x) => x.replace(/[\\/]+/g, '/'))
}
export function failureIdentity(c, dir) {
  const detail = normalizeRoots(c.detail || '', dir)
  const data = caseInfo(c.id, c.status, detail)
  const resource = detail.match(/FileNotFoundError:[^\n]*?['"]<root>\/([^'"\n]+)['"]/i)?.[1]
  const projectFrames = detail
    .split(/\r?\n/)
    .map((s) => s.match(/^\s*((?:<root>\/)?[\w./\\-]+\.py):(\d+)/))
    .filter(Boolean)
    .map((x) => [x[1].replaceAll('\\', '/'), x[2]])
  const facts = {
    projectFrames,
    test: c.id,
    status: c.status,
    stage: c.stage,
    exception: data.exception,
    expression: data.assertion,
    expected: data.expected,
    actual: data.actual,
    operator: data.operator,
    resource,
  }
  // Collapse runner-specific frames only when the failed project expression and missing resource are known.
  const specific = resource && data.assertion && /FileNotFoundError/.test(detail)
  return {
    facts,
    hash: fingerprint([
      facts,
      specific
        ? detail.split(/\r?\n/).filter((s) => /FileNotFoundError:|^\s*>|^E\s/.test(s))
        : data.fingerprint,
    ]),
  }
}
