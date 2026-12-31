import path from 'node:path'
import { need } from '../dsh/util.mjs'
export function pytestRunner(check, nodes) {
  const [exe, ...args] = check.argv
  const bin = path.win32.basename(exe)
  let i = 0
  if (/^(?:python(?:[0-9.]+)?|py)(?:\.exe)?$/i.test(bin)) {
    if (/^py(?:\.exe)?$/i.test(bin) && /^-\d(?:\.\d+)?$/.test(args[0])) i++
    while (i < args.length) {
      if (/^(?:-[BuIEsP]+|-Xutf8(?:=[01])?)$/.test(args[i])) i++
      else if (args[i] === '-X' && /^utf8(?:=[01])?$/.test(args[i + 1])) i += 2
      else break
    }
    need(args[i] === '-m' && args[i + 1] === 'pytest', 'Unsupported pytest invocation')
    i += 2
  } else need(/^pytest(?:\.exe)?$/i.test(bin), 'Unsupported pytest invocation')
  const rest = args.slice(i)
  need(
    rest.every(
      (x) =>
        /^-(?:q+|v+|s|x|ra)$|^--(?:disable-warnings|tb=\w+)$/.test(x) ||
        (!x.startsWith('-') &&
          !path.isAbsolute(x) &&
          !path.win32.isAbsolute(x) &&
          !x.split(/[\\/]/).includes('..')),
    ),
    'Custom selection requires an explicit preflight baseline',
  )
  return {
    ...check,
    argv: [exe, ...args.slice(0, i), ...rest.filter((x) => x.startsWith('-')), ...nodes],
    passPattern: undefined,
  }
}
export function preflight(plan) {
  const issues = []
  for (const [key, c] of Object.entries(plan.checks || {})) {
    if (c.format !== 'pytest' || c.baseline || c.baselineMode === 'off') continue
    try {
      pytestRunner(c, [])
    } catch (err) {
      issues.push({ key, code: 'BASELINE_UNAVAILABLE', message: err.message })
    }
  }
  return issues
}
