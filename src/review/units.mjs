import { definition } from '../analysis.mjs'
import { fingerprint } from '../checks.mjs'
import { scrub } from '../cache.mjs'
import { verified } from '../analysis/index.mjs'
const unique = (xs) => [...new Set(xs)]
const fn = (file, scope) => file + '::' + (scope || '<module>')
const last = (n) => n.split('.').at(-1)
const isTest = (f) => /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(f)
const effect =
  /send|publish|enqueue|submit|commit|rollback|write|execute|delete|kick|ban|approve|create_task|schedule|invalidate|insert|update|save|notify|persist/i
export function graph(entries, config = {}) {
  const definitions = new Map(),
    byName = new Map(),
    imports = new Map(),
    nodes = new Map(),
    forward = new Map(),
    back = new Map(),
    edges = [],
    unknown = new Map()
  const add = (m, k, v) => {
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(v)
  }
  for (const [file, rows] of Object.entries(entries)) {
    for (const [kind, name, line, end, scope, detail] of rows) {
      if (definition(kind)) {
        const id = fn(file, name)
        definitions.set(id, { id, file, name, line, end, kind, hash: detail })
        add(byName, last(name), id)
      } else if (kind === 'Import') imports.set(fn(file, name), detail)
      else add(nodes, fn(file, scope), { kind, name, line, end, detail })
    }
  }
  for (const [from, rows] of nodes) {
    const file = from.split('::')[0]
    for (const n of rows) {
      if (n.kind !== 'Call') continue
      const base = n.name.split('.')[0],
        target = imports.get(fn(file, base)),
        local = n.name.replace(
          /^(self|this)\./,
          from.split('::')[1].split('.').slice(0, -1).join('.') + '.',
        )
      const candidates = byName.get(last(target && n.name === base ? target : n.name)) || []
      const exact = candidates.filter((k) => k === fn(file, local))
      const linked = target
        ? candidates.filter((k) => target.includes(k.split('::')[0].split('/').at(-1).split('.')[0]))
        : []
      const choices = exact.length ? exact : linked.length ? linked : candidates
      if (
        choices.length !== 1 ||
        (!exact.length && !linked.length && n.name.includes('.')) ||
        n.name === '?'
      )
        add(unknown, from, n.name)
      for (const to of choices) {
        const edge = {
          from,
          to,
          line: n.line,
          confidence:
            choices.length > 1
              ? 'ambiguous'
              : exact.length
                ? 'local'
                : linked.length
                  ? 'import candidate'
                  : 'name candidate',
        }
        edges.push(edge)
        add(forward, from, to)
        add(back, to, from)
      }
      if (effect.test(n.name) || config.sideEffects?.includes(n.name)) n.effect = true
    }
  }
  function resolve(target) {
    const direct = definitions.get(target)
    if (direct) return [direct.id]
    if (Object.hasOwn(entries, target))
      return [fn(target, ''), ...[...definitions.keys()].filter((id) => id.startsWith(target + '::'))]
    const names = byName.get(last(target)) || []
    return names.filter((id) => id.endsWith('::' + target) || id.endsWith('.' + target))
  }
  function reach(roots, dir, depth) {
    const set = new Set(roots),
      m = dir === 'up' ? back : forward
    let layer = roots
    for (let i = 0; i < depth && layer.length; i++) {
      layer = unique(layer.flatMap((k) => m.get(k) || [])).filter((k) => !set.has(k))
      for (const k of layer) set.add(k)
    }
    return [...set]
  }
  return { definitions, resolve, reach, edges, nodes, unknown, imports, forward, back }
}
export function inventory(report, entries) {
  const facts = []
  const g = graph(entries)
  for (const m of report.matchAll(
    /(?:^|[\s\x60([])((?:[a-zA-Z0-9_.-]+\/)*[\w.-]+\.(?:py|[cm]?[jt]sx?|json|ya?ml|md))(?:::(\w+(?:\.\w+)*))?(?::(\d+))?/gm,
  )) {
    const [, file, name, line] = m
    const symbols = name ? g.resolve(name).filter((k) => k.startsWith(file + '::')) : []
    const status = !Object.hasOwn(entries, file)
      ? 'unresolved'
      : name && symbols.length !== 1
        ? 'ambiguous'
        : line &&
            name &&
            !symbols.some((k) => g.definitions.get(k).line <= +line && g.definitions.get(k).end >= +line)
          ? 'location mismatch'
          : 'matched'
    facts.push({ file, name, line, status })
  }
  return {
    references: facts.length,
    matched: facts.filter((x) => x.status === 'matched').length,
    unresolved: facts.filter((x) => x.status !== 'matched'),
    scope: 'Paths and definitions only. Check behavior independently.',
  }
}
function testCase(id, tests) {
  const [f, name] = id.split('::')
  if (!name || name === '<module>') return []
  const mod = f.replace(/\.[^.]+$/, '').replaceAll('/', '.')
  const parents = name.split('.').slice(0, -1)
  const suite = [mod, ...parents].join('.')
  return tests.filter((t) => {
    const split = t.id.indexOf('::')
    if (split < 0) return false
    const prefix = t.id.slice(0, split),
      test = t.id.slice(split + 2)
    return (
      (prefix === suite || prefix === f) && (test === last(name) || test.startsWith(last(name) + '['))
    )
  })
}
function explain(nodes) {
  const out = []
  for (const [id, rows] of nodes) {
    const state = rows.filter((x) => x.kind === 'Write' && /state|status|pending/.test(x.name))
    for (const x of rows) {
      if (x.kind === 'Exit' && state.some((a) => a.line < x.line) && state.some((a) => a.line > x.line))
        out.push([id, x.line, 'Possible exit between state writes. Verify cleanup.'])
      if (
        x.effect &&
        rows.some((a) => a.kind === 'Await' && a.line < x.line) &&
        !rows.some(
          (a) =>
            a.kind === 'Guard' &&
            a.line < x.line &&
            rows.some((b) => b.kind === 'Await' && b.line < a.line),
        )
      )
        out.push([id, x.line, 'Check policy after suspension and before effect.'])
      if (x.kind === 'Swallow') out.push([id, x.line, 'Empty exception handler'])
    }
  }
  return out
}
export function assemble(r, p, spec, e, review, index, after, raw) {
  const g = graph(index.entries, r.analysis)
  const groups = new Map(),
    sources = new Map(),
    contracts = spec.contracts || []
  const tests = e.results.flatMap((t) =>
    (t.tests?.cases || []).map((c) => ({
      key: t.key,
      id: c.id,
      status: c.status,
      fingerprint: c.fingerprint,
    })),
  )
  const changed = new Set(e.changed)
  const get = (key, title, level, contract = null) => {
    if (!groups.has(key))
      groups.set(key, {
        id: 'U' + fingerprint(key).slice(0, 10),
        title,
        level,
        contract,
        roots: new Set(),
        risks: [],
        gaps: [],
      })
    return groups.get(key)
  }
  for (const c of contracts) {
    const group = get(
      'contract:' + c.id,
      c.title,
      { normal: 1, critical: 3, high: 2 }[c.priority || 'high'],
      c,
    )
    for (const t of c.targets) {
      const found = g.resolve(t)
      if (!found.length) group.gaps.push('Unresolved target ' + t)
      if (found.length > 1 && !Object.hasOwn(index.entries, t)) group.gaps.push('Ambiguous target ' + t)
      found.forEach((k) => group.roots.add(k))
    }
  }
  const owner = (f, line) =>
    [...g.definitions.values()]
      .filter((x) => x.file === f && x.line <= line && x.end >= line)
      .sort((a, b) => a.end - a.line - (b.end - b.line))[0]?.name || ''
  for (const risk of review.risks) {
    const symbol = risk.scope || owner(risk.file, risk.line)
    const root = fn(risk.file, symbol)
    const matches = [...groups.values()].filter(
      (x) => x.contract && (x.roots.has(root) || x.contract.targets.includes(risk.file)),
    )
    if (!matches.length) matches.push(get('file:' + risk.file, risk.file, risk.level))
    for (const item of matches) {
      item.risks.push(risk)
      item.roots.add(root)
      item.level = Math.max(item.level, risk.level)
    }
  }
  for (const x of review.files)
    if (![...groups.values()].some((u) => [...u.roots].some((k) => k.startsWith(x.file + '::')))) {
      const u = get('file:' + x.file, x.file, x.level)
      for (const s of review.symbols.filter((s) => s.file === x.file && definition(s.type)))
        u.roots.add(fn(x.file, s.name))
      if (!u.roots.size) u.roots.add(fn(x.file, ''))
    }
  const previous = p.unitReviews || {}
  const units = [],
    evidence = {},
    catalog = {}
  const add = (type, value) => {
    const key = type + fingerprint(value).slice(0, 14)
    evidence[key] = value
    return key
  }
  const executable = Object.keys(after).filter((f) => !/[.]mdx?$/i.test(f))
  const global = fingerprint(executable.map((f) => [f, after[f]]))
  const configInputs = executable
    .filter((f) =>
      /(?:config|conftest|settings|fixtures?|\.lock|\.ya?ml$|\.json$|\.ini$|\.toml$|requirements)/i.test(
        f,
      ),
    )
    .map((f) => [f, after[f]])
  const commands = spec.checks.map((key) => r.plan.checks[key])
  function lines(file) {
    if (!sources.has(file)) {
      try {
        sources.set(
          file,
          (raw.get(file)?.b ?? verified(spec.cwd, file, after[file]).toString()).split(/\r?\n/),
        )
      } catch {
        sources.set(file, [])
      }
    }
    return sources.get(file)
  }
  for (const item of groups.values()) {
    const roots = [...item.roots],
      up = g.reach(roots, 'up', r.analysis?.callerDepth ?? 2),
      down = g.reach(roots, 'down', r.analysis?.calleeDepth ?? 3)
    const linked = unique([...up, ...down])
    const related = new Set(linked)
    const deps = g.reach(g.reach(roots, 'up', Infinity), 'down', Infinity)
    const unresolved = unique(deps.flatMap((k) => g.unknown.get(k) || []))
    const testIds = linked.filter((k) => isTest(k.split('::')[0]))
    const cases = [
      ...new Map(testIds.flatMap((k) => testCase(k, tests)).map((t) => [t.key + t.id, t])).values(),
    ]
    const inputs = deps.sort().map((k) => {
      const file = k.split('::')[0],
        d = g.definitions.get(k)
      const mod = g.nodes.get(fn(file, ''))?.find((x) => x.kind === 'Module')
      const exact =
        d?.hash &&
        mod &&
        index.entries[file].filter((row) => definition(row[0]) && row[1] === d.name).length === 1
      return exact ? [k, d.hash, mod.detail] : [k, after[file]]
    })
    const guards = [],
      effects = [],
      writes = [],
      assertions = [],
      refs = new Set(),
      sampled = new Set()
    const excerpt = (file, line, side = 'after') => {
      const source = side === 'before' ? raw.get(file)?.a?.split(/\r?\n/) : lines(file)
      if (!source?.[line - 1]?.trim()) return
      const key = add('E', { file, line, side, text: scrub(source[line - 1]) })
      refs.add(key)
      return key
    }
    for (const risk of item.risks) excerpt(risk.file, risk.line, risk.side)
    const flow = []
    for (const id of linked) {
      const file = id.split('::')[0]
      const arr = g.nodes.get(id) || []
      if (roots.includes(id)) {
        flow.push([id, arr])
        const d = g.definitions.get(id)
        if (item.contract && d && !isTest(file)) excerpt(file, d.line)
      }
      for (const x of arr) {
        if (x.kind === 'Guard') guards.push([id, x.line, x.name])
        if (x.effect) effects.push([id, x.line, x.name])
        if (x.kind === 'Write') writes.push([id, x.line, x.name, x.detail])
        if (x.kind === 'Assert') assertions.push([id, x.line, x.name])
        if (
          roots.includes(id) &&
          (x.effect ||
            (item.contract && ['Exit', 'Guard', 'Cleanup', 'Await'].includes(x.kind)) ||
            (['Guard', 'Await', 'Exit', 'Cleanup', 'Write'].includes(x.kind) &&
              /status|state|pending|policy|auth|permission|enabled|fallback|group|user_id/.test(
                x.name,
              ))) &&
          changed.has(file)
        )
          excerpt(file, x.line)
      }
    }
    const examples = assertions.filter((x) =>
      cases.some((c) => c.id.includes(last(x[0].split('::')[1]))),
    )
    for (const [k, line] of examples)
      if (!sampled.has(k)) {
        sampled.add(k)
        excerpt(k.split('::')[0], line)
      }
    const relations = g.edges.filter((x) => related.has(x.from) && related.has(x.to))
    const hints = explain(flow)
    const warnings = unique([...item.gaps, ...hints.map((h) => h.join(' '))])
    if (item.level >= 2 && !cases.length) warnings.push('No related executed case established')
    if (cases.length && !assertions.length) warnings.push('No direct assertion located')
    if (unresolved.length) warnings.push('Unresolved calls require checking')
    if (index.unavailable.some((f) => roots.some((k) => k.startsWith(f + '::'))))
      warnings.push('Incomplete static analysis')
    const semanticFingerprint = fingerprint([
      item.contract,
      roots,
      inputs,
      configInputs,
      unresolved.length || index.unavailable.length ? global : null,
      item.risks.map((x) => [x.file, x.reason, x.scope, x.side]),
      relations.map((x) => [x.from, x.to]),
    ])
    const evidenceFingerprint = fingerprint([
      cases,
      commands,
      assertions.map(([id, line, name]) => [id, name]),
      e.coverage.uncovered.filter((f) => roots.some((k) => k.startsWith(f + '::'))),
      warnings,
    ])
    const hash = fingerprint([semanticFingerprint, evidenceFingerprint])
    const inherited =
      !!roots.length &&
      !index.error &&
      !index.unavailable.length &&
      !!previous[item.id] &&
      previous[item.id].hash === hash &&
      !item.gaps.length &&
      !cases.some((x) => x.status !== 'passed') &&
      !e.outside.length &&
      e.results.every((x) => !x.expired && !x.checkError) &&
      !previous[item.id].basis?.some((id) => id.startsWith('P')) &&
      !e.coverage.uncovered.length &&
      !item.risks.some((x) => /unavailable|excluded|missing/i.test(x.reason))
    if (item.gaps.length || index.unavailable.some((f) => roots.some((k) => k.startsWith(f + '::'))))
      e.manual = true
    const status = item.gaps.length
      ? 'AMBIGUOUS'
      : cases.some((c) => ['failed', 'error'].includes(c.status))
        ? 'CONTRADICTED'
        : !roots.length
          ? 'UNVERIFIED'
          : !cases.length
            ? 'MAPPED'
            : !assertions.length
              ? 'PARTIAL'
              : cases.every((c) => c.status === 'passed')
                ? 'TESTED'
                : 'PARTIAL'
    if (cases.length) refs.add(add('T', { cases: cases.map((x) => [x.id, x.status]) }))
    if (![...refs].some((id) => id.startsWith('E'))) {
      const targets = unique(roots.map((k) => k.split('::')[0]))
      if (item.level >= 2) e.manual = true
      refs.add(
        add('F', {
          targets: roots,
          files: review.files
            .filter((x) => targets.includes(x.file))
            .map((x) => [x.file, x.action, x.added, x.removed]),
          warnings,
        }),
      )
    }
    const unit = {
      id: item.id,
      title: item.title,
      level: item.level,
      contract: item.contract?.id,
      roots,
      risks: item.risks.map((x) => x.id),
      signals: unique(item.risks.map((x) => x.reason)),
      status,
      assertionsFound: !!assertions.length,
      inherited,
      semanticFingerprint,
      evidenceFingerprint,
      hash,
      refs: [...refs],
      warnings,
      unresolved,
      guards,
      effects,
      writes,
      assertions,
      relations,
      cases,
      hints,
    }
    units.push(unit)
    for (const x of item.risks) {
      x.hash = hash
      x.inherited = inherited
      x.unitId = item.id
    }
  }
  review.units = units
  review.evidence = evidence
  review.contracts = contracts
  review.relations = g.edges
  review.unavailable = index.unavailable
  review.requirements = review.requirements.map((q) => ({
    ...q,
    contracts: contracts.filter((c) => !c.requirement || c.requirement === q.id).map((c) => c.id),
  }))
  const packet = units
    .filter((u) => !u.inherited)
    .map((u) => {
      const basis = u.refs.filter((id) => !id.startsWith('T'))
      for (const id of basis) catalog[id] = evidence[id]
      const paths = unique(
        u.relations
          .filter((x) => u.roots.includes(x.from) || u.roots.includes(x.to))
          .filter((x) => !isTest(x.from.split('::')[0]))
          .map((x) => x.from + ' → ' + x.to),
      )
      return {
        id: u.id,
        title: u.title,
        contract: u.contract,
        level: u.level,
        signals: u.signals,
        status: u.status,
        basis,
        tests: u.cases.length,
        testEvidence: u.refs.find((x) => x.startsWith('T')),
        paths: paths.length ? paths : undefined,
        warnings: u.warnings,
      }
    })
  return {
    units: packet,
    proof: catalog,
    inheritedUnits: units.filter((u) => u.inherited).map((u) => u.id),
    analysisGaps: index.unavailable,
    analysisError: index.error,
  }
}
