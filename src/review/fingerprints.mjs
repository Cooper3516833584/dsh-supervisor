import { fingerprint } from '../checks.mjs'
const uniq = (xs) => [...new Set(xs)].sort()
const fileOf = (id) => id.split('::')[0]
const isTest = (f) => /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(f)
const moduleName = (f) =>
  f
    .replace(/\.(pyi?|[cm]?[jt]sx?)$/, '')
    .replace(/\/__init__$/, '')
    .replaceAll('/', '.')
export function dependencyIndex(g, index, after) {
  const marks = new Map()
  function mark(id) {
    if (marks.has(id)) return marks.get(id)
    const file = fileOf(id),
      d = g.definitions.get(id)
    const module = g.nodes.get(file + '::<module>')?.find((x) => x.kind === 'Module')
    const value =
      d?.hash && module && !g.duplicates.has(id)
        ? [id, d.hash, module.detail]
        : [id, after[file] || null]
    marks.set(id, value)
    return value
  }
  const extra = Object.keys(after).filter((f) =>
    /(?:^|\/)(?:conftest\.py|pyproject\.toml|pytest\.ini|package\.json|.*\.lock|requirements[^/]*|[^/]*(?:config|settings|fixture)[^/]*)$|\.(?:json|toml|ini|ya?ml)(?:\.example)?$/i.test(
      f,
    ),
  )
  const imports = new Map()
  for (const [file, rows] of Object.entries(index.entries))
    imports.set(
      file,
      rows.filter((x) => x[0] === 'Import').map((x) => x[5]),
    )
  return (roots, item, commands, cases, warnings, prior, e, policy) => {
    const callers = g.reach(roots, 'up', Infinity)
    const callees = g.reach(roots, 'down', Infinity)
    const testSupport = g.reach(
      [...callers].filter((k) => isTest(fileOf(k))),
      'down',
      Infinity,
    )
    const deps = uniq([...callers, ...callees])
    const helpers = uniq([...testSupport].filter((k) => isTest(fileOf(k)) && !deps.includes(k)))
    const files = uniq(deps.map(fileOf))
    const uncertain = deps.flatMap((id) => g.uncertain.get(id) || [])
    const direct = roots.flatMap((id) => g.uncertain.get(id) || [])
    const candidates = uniq(
      uncertain.flatMap((x) =>
        x.candidates.filter((id) => !isTest(fileOf(id)) || isTest(fileOf(x.from))),
      ),
    )
    const used = files.flatMap((f) => imports.get(f) || [])
    const unavailable = index.unavailable.filter(
      (f) =>
        files.includes(f) ||
        item.contract?.targets.some((x) => fileOf(x) === f) ||
        used.some(
          (m) =>
            m === moduleName(f) ||
            m.startsWith(moduleName(f) + '.') ||
            m.endsWith('/' + f.replace(/\.[^.]+$/, '')),
        ) ||
        (/(?:^|\/)conftest\.py$/.test(f) && files.some(isTest)),
    )
    const testFiles = files.filter(isTest)
    const config = extra.filter((f) =>
      files.includes(f) || /conftest\.py$/.test(f)
        ? files.includes(f) || testFiles.some((t) => t.startsWith(f.replace(/conftest\.py$/, '')))
        : !isTest(f) || !!testFiles.length,
    )
    const dynamic = uncertain.some((x) => x.kind === 'DYNAMIC') || deps.some((k) => g.duplicates.has(k))
    const reasons = []
    const parts = {
      contract: fingerprint([
        item.contract,
        item.level,
        item.risks.map((x) => [x.file, x.reason, x.scope, x.side]).sort(),
      ]),
      implementation: fingerprint(uniq(roots).map(mark)),
      dependencies: fingerprint([
        deps.filter((k) => !roots.includes(k) && !isTest(fileOf(k))).map(mark),
        candidates.map(mark),
        uncertain.map((x) => [x.from, x.call, x.kind]),
        config.filter((f) => !isTest(f)).map((f) => [f, after[f]]),
      ]),
      tests: fingerprint([
        cases,
        commands,
        helpers.map(mark),
        deps.filter((k) => isTest(fileOf(k))).map(mark),
        config.filter(isTest).map((f) => [f, after[f]]),
      ]),
      evidence: fingerprint([
        unavailable,
        warnings.map((x) => x.replace(/ \d+ /g, ' ')),
        e.coverage.uncovered.filter((f) => files.includes(f)),
      ]),
    }
    const hash = fingerprint(parts)
    if (!prior) reasons.push('NEW')
    else
      for (const [k, label] of Object.entries({
        contract: 'CONTRACT_CHANGED',
        implementation: 'IMPLEMENTATION_CHANGED',
        dependencies: 'DEPENDENCY_CHANGED',
        tests: 'TEST_CHANGED',
        evidence: 'EVIDENCE_CHANGED',
      }))
        if (prior.parts?.[k] !== parts[k]) reasons.push(label)
    const gap =
      !roots.length ||
      index.error ||
      unavailable.length ||
      item.gaps.length ||
      item.risks.some((x) => /unavailable|excluded|missing/i.test(x.reason))
    if (gap) reasons.push('ANALYSIS_GAP')
    if (
      dynamic ||
      (!prior && direct.some((x) => x.effect)) ||
      prior?.basis?.some((id) => id.startsWith('P')) ||
      e.results.some((x) => x.expired || x.checkError) ||
      e.outside.length ||
      cases.some((x) => x.status !== 'passed') ||
      e.coverage.uncovered.some((f) => files.includes(f)) ||
      policy?.incremental === false
    )
      reasons.push('REVERIFY')
    const inherited = !!prior && !reasons.length && prior.hash === hash
    if (!reasons.length) reasons.push(inherited ? 'INHERITED' : 'REVERIFY')
    return {
      parts,
      hash,
      reasons,
      inherited,
      unavailable,
      dynamic,
      semanticFingerprint: fingerprint([parts.contract, parts.implementation, parts.dependencies]),
      evidenceFingerprint: fingerprint([parts.tests, parts.evidence]),
    }
  }
}
