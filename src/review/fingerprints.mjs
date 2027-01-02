import { fingerprint } from '../checks.mjs'
import { canonical, ordered, disposition } from './canonical.mjs'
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
  const extra = Object.keys(after)
    .sort()
    .filter((f) =>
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
    const dynamicSites = ordered(
      uncertain
        .filter((x) => x.kind === 'DYNAMIC')
        .map((x) => [x.from, x.call, x.effect, uniq(x.candidates)]),
    )
    const dynamic = !!dynamicSites.length || deps.some((k) => g.duplicates.has(k))
    const criticalDynamic =
      deps.some((k) => g.duplicates.has(k)) ||
      (direct.some((x) => x.effect || x.kind === 'DYNAMIC') && !prior?.targetedProbe)
    const knownDynamic =
      prior?.dynamicVerified && prior?.parts?.uncertainty === fingerprint(dynamicSites)
    const reasons = []
    const testInputs = [
      canonical(commands),
      [
        process.platform,
        process.version,
        process.arch,
        process.env.VIRTUAL_ENV || null,
        process.env.PYTEST_ADDOPTS || null,
      ],
      helpers.map(mark),
      deps.filter((k) => isTest(fileOf(k))).map(mark),
      config.filter(isTest).map((f) => [f, after[f]]),
    ]
    const testSources = [
      ['runner', fingerprint(testInputs.slice(0, 2))],
      ...testInputs.slice(2).flatMap((rows) => rows.map((row) => [row[0], fingerprint(row)])),
    ]
    const parts = {
      uncertainty: fingerprint(dynamicSites),
      contract: fingerprint([
        canonical(item.contract),
        item.level,
        ordered(item.risks.map((x) => [x.file, x.reason, x.scope, x.side])),
      ]),
      implementation: fingerprint(uniq(roots).map(mark)),
      dependencies: fingerprint([
        deps.filter((k) => !roots.includes(k) && !isTest(fileOf(k))).map(mark),
        candidates.map(mark),
        (item.dependencies || []).map(mark),
        ordered(uncertain.map((x) => [x.from, x.call, x.kind, uniq(x.candidates)])),
        config.filter((f) => !isTest(f)).map((f) => [f, after[f]]),
      ]),
      tests: fingerprint([ordered(cases), ...testInputs]),
      evidence: fingerprint([
        uniq(unavailable),
        uniq(warnings.map((x) => x.replace(/ \d+ /g, ' '))),
        uniq(e.coverage.uncovered.filter((f) => files.includes(f))),
      ]),
    }
    const hash = fingerprint(parts)
    if (!prior) reasons.push('NEW')
    else
      for (const [k, label] of Object.entries({
        uncertainty: 'UNCERTAINTY_CHANGED',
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
      (dynamic && (criticalDynamic || !knownDynamic)) ||
      (!prior && direct.some((x) => x.effect)) ||
      e.results.some((x) => x.expired || x.checkError) ||
      e.outside.length ||
      cases.some((x) => x.status !== 'passed') ||
      e.coverage.uncovered.some((f) => files.includes(f)) ||
      policy?.reuseVerifiedFindings === false ||
      policy?.incremental === false
    )
      reasons.push('REVERIFY')
    const probeOnly =
      !!prior &&
      prior.hash === hash &&
      !reasons.length &&
      !!prior.basis?.some((id) => id.startsWith('P'))
    if (probeOnly) reasons.push('REVERIFY')
    const inherited = !!prior && !reasons.length && prior.hash === hash
    if (!reasons.length) reasons.push(inherited ? 'INHERITED' : 'REVERIFY')
    return {
      disposition: inherited ? 'INHERITED' : disposition(reasons, prior, hash, parts),
      retained: prior ? Object.keys(parts).filter((k) => prior.parts?.[k] === parts[k]) : [],
      probeOnly,
      testSources,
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
