import path from 'node:path'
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
  const projectFrames = [],
    externalFrames = []
  const paths = /^[a-z]:/i.test(dir) ? path.win32 : path.posix
  for (const s of detail.split(/\r?\n/)) {
    const x = s.match(/^\s*(?:File ["'])?((?:<root>\/|[a-z]:)?[^"'<>:]+?\.py)(?::|["'], line )(\d+)/i)
    if (!x) continue
    const file = x[1].replaceAll('\\', '/').replace(/^<root>\//, '')
    const rel = paths.relative(dir, paths.resolve(dir, file)).replaceAll('\\', '/')
    const outside = rel.startsWith('../') || paths.isAbsolute(rel)
    const kind = /(?:^|\/)(?:site-packages|dist-packages|\.venv|venv)\//i.test(rel)
      ? 'dependency'
      : outside
        ? /(?:^|\/)(?:lib\/python[\d.]+|python\d+\/lib)\//i.test(rel)
          ? 'stdlib'
          : 'external'
        : 'project'
    if (kind === 'project') projectFrames.push([rel, x[2]])
    else externalFrames.push({ file, line: x[2], kind })
  }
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
    externalFrames,
    diagnosticHash: fingerprint([data.fingerprint, externalFrames]),
    specific: !!(projectFrames.length && (specific || (data.assertion && data.exception))),
    hash: fingerprint([
      facts,
      specific
        ? detail.split(/\r?\n/).filter((s) => /FileNotFoundError:|^\s*>|^E\s/.test(s))
        : data.fingerprint,
    ]),
  }
}
