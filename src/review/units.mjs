import { expandTargets } from './contracts.mjs'
import { behaviorIndex } from '../analysis/behavior.mjs'
import { sourceId, sourceAnchors } from './canonical.mjs'
import { ordered } from './canonical.mjs'
import { dependencyIndex } from './fingerprints.mjs'
import { packet } from './packet.mjs'
import { definition } from '../analysis.mjs'
import { fingerprint } from '../checks.mjs'
import { scrub } from '../cache.mjs'
import { verified } from '../analysis/index.mjs'
const unique = (xs) => [...new Set(xs)]
const fn = (file, scope) => file + '::' + (scope || '<module>')
const last = (n) => n.split('.').at(-1)
const isTest = (f) => /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(f)
import { resolver, effectType } from '../analysis/resolver.mjs'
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
  const { classify, duplicates } = resolver(entries, definitions, byName, config)
  const uncertain = new Map(),
    counts = {}
  for (const [from, rows] of nodes) {
    for (const n of rows) {
      if (n.kind !== 'Call') continue
      const { kind, to, candidates } = classify(from, n)
      counts[kind] = (counts[kind] || 0) + 1
      if (to) n.target = to
      n.confidence = kind
      n.effectType = effectType(n.name, config.sideEffects)
      if (n.effectType) n.effect = true
      if (to) {
        edges.push({ from, to, line: n.line, confidence: kind })
        add(forward, from, to)
        add(back, to, from)
        const ctor = [to + '.__init__', to + '.constructor'].find((id) => definitions.has(id))
        if (ctor) {
          edges.push({ from: to, to: ctor, line: n.line, confidence: 'EXACT' })
          add(forward, to, ctor)
          add(back, ctor, to)
        }
      } else if (kind !== 'EXTERNAL') {
        add(unknown, from, n.name)
        add(uncertain, from, {
          from,
          call: n.name,
          line: n.line,
          kind,
          candidates: candidates || [],
          effect: n.effectType,
        })
      }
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
  return {
    definitions,
    resolve,
    reach,
    edges,
    nodes,
    unknown,
    uncertain,
    counts,
    duplicates,
    imports,
    forward,
    back,
  }
}
export function inventory(report, entries, index = {}) {
  const facts = [],
    seen = new Set(),
    files =
      index.manifest ||
      new Set([
        ...Object.keys(entries),
        ...(index.paths || []),
        ...(index.unavailable || []),
        ...(index.restricted || []),
      ])
  for (const m of report
    .replaceAll('\\', '/')
    .matchAll(
      /(?:^|[\s\x60(\[])(?:\.\/)?((?:[a-zA-Z0-9_.-]+\/)*[\w.-]+\.(?:json|toml|ini|env|pyi?|[cm]?[jt]sx?|ya?ml|mdx?)(?:\.example)?)(?![\w.-])(?:::(\w+(?:\.\w+)*))?(?::(\d+))?/gim,
    )) {
    const [, file, name, line] = m
    const key = [file, name, line].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    const exact = files.has(file)
    const paths = exact ? [file] : [...files].filter((f) => f.endsWith('/' + file))
    const resolved = paths.length === 1 ? paths[0] : undefined
    const symbols =
      resolved && name
        ? (entries[resolved] || []).filter(
            ([kind, s]) => (definition(kind) || kind === 'Binding' || kind === 'Import') && s === name,
          )
        : []
    const prefix = report.slice(0, m.index)
    const context =
      prefix
        .split(/\n/)
        .at(-1)
        .replace(/^\s*[-*]?\s*$/, '')
        .trim() ||
      prefix
        .split(/\n/)
        .filter((x) => /^#+ /.test(x))
        .at(-1) ||
      ''
    const planned = /^(?:#+\s*|[-*]\s*)?(?:planned|proposed|new file|additions?)\b/i.test(context)
    const runtime = /^(?:#+\s*|[-*]\s*)?runtime\b/i.test(context)
    const status = index.restricted?.includes(resolved || file)
      ? 'RESTRICTED'
      : index.unavailable?.includes(resolved || file)
        ? 'UNAVAILABLE'
        : !resolved && !paths.length && planned
          ? 'PLANNED'
          : !resolved && !paths.length && runtime
            ? 'RUNTIME_PATH'
            : paths.length > 1
              ? 'AMBIGUOUS'
              : !resolved
                ? /(^|\/)(?:runtime|storage|private|logs|cache|tmp)\//.test(file)
                  ? 'RUNTIME_PATH'
                  : 'MISSING'
                : name && symbols.length !== 1
                  ? symbols.length
                    ? 'AMBIGUOUS'
                    : 'UNSUPPORTED'
                  : line && name && !symbols.some((x) => x[2] <= +line && x[3] >= +line)
                    ? 'LOCATION_MISMATCH'
                    : exact
                      ? 'MATCHED'
                      : 'UNIQUE_SHORT_PATH'
    facts.push({ file, name, line, resolved, status })
  }
  const unresolved = facts.filter(
    (x) => !['MATCHED', 'PLANNED', 'RUNTIME_PATH', 'UNIQUE_SHORT_PATH'].includes(x.status),
  )
  return {
    sources: facts,
    references: facts.length,
    matched: facts.filter((f) => ['MATCHED', 'UNIQUE_SHORT_PATH'].includes(f.status)).length,
    planned: facts.filter((f) => f.status === 'PLANNED'),
    runtime: facts.filter((f) => f.status === 'RUNTIME_PATH'),
    unresolved,
    aliases: facts.filter((x) => x.status === 'UNIQUE_SHORT_PATH'),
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
  index = {
    ...index,
    entries: Object.fromEntries(
      Object.keys(index.entries)
        .sort()
        .map((k) => [k, index.entries[k]]),
    ),
    unavailable: [...index.unavailable].sort(),
  }
  const g = graph(index.entries, r.analysis)
  const groups = new Map(),
    sources = new Map(),
    contracts = (spec.contracts || []).map((c) => ({
      ...c,
      targets: expandTargets(c.targets, Object.keys(after)),
    }))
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
  const behavior = behaviorIndex(g)
  const anchor = sourceAnchors(g, fingerprint)
  const previous = p.unitReviews || {}
  const units = [],
    evidence = {},
    evaluate = dependencyIndex(g, index, after)
  const add = (type, value) => {
    const key = type + fingerprint(type === 'E' ? sourceId(value) : value).slice(0, 14)
    evidence[key] = value
    return key
  }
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
    const roots = [...item.roots].sort()
    const linked = unique([...g.reach(roots, 'up', Infinity), ...g.reach(roots, 'down', Infinity)])
    const related = new Set(linked)
    const unresolved = unique(roots.flatMap((k) => g.unknown.get(k) || []))
    const testIds = linked.filter((k) => isTest(k.split('::')[0]))
    const cases = ordered([
      ...new Map(
        testIds.flatMap((k) => testCase(k, tests)).map((t) => [JSON.stringify([t.key, t.id]), t]),
      ).values(),
    ])
    const controls = [],
      guards = [],
      effects = [],
      writes = [],
      assertions = [],
      refs = new Set()
    const excerpt = (file, line, side = 'after', end = line) => {
      const source = side === 'before' ? raw.get(file)?.a?.split(/\r?\n/) : lines(file)
      if (!source?.[line - 1]?.trim()) return
      const key = add('E', {
        file,
        line,
        end,
        side,
        anchor: side === 'after' ? anchor(file, source, line, end) : undefined,
        text: scrub(source.slice(line - 1, end).join('\n')),
      })
      refs.add(key)
      return key
    }
    for (const risk of item.risks) {
      const rows = index.entries[risk.file] || []
      const ends =
        risk.side === 'before'
          ? []
          : rows
              .filter(
                (x) =>
                  x[2] === risk.line &&
                  ['Guard', 'Call', 'Write', 'Exit', 'Assert', 'Await'].includes(x[0]),
              )
              .map((x) => x[3])
      excerpt(risk.file, risk.line, risk.side, Math.max(risk.line, ...ends))
    }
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
        if (x.kind === 'Guard') guards.push([id, x.line, scrub(x.name), x.end])
        if (['Await', 'Cleanup', 'Exit'].includes(x.kind)) controls.push([id, x.line, x.kind, x.end])
        if (x.effect) effects.push([id, x.line, x.name, x.effectType, x.end])
        if (x.kind === 'Write') writes.push([id, x.line, x.name, x.detail, x.end])
        if (x.kind === 'Assert') assertions.push([id, x.line, x.name, x.end])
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
          excerpt(file, x.line, 'after', x.end)
      }
    }
    const examples = assertions.filter((x) =>
      cases.some((c) => c.id.includes(last(x[0].split('::')[1]))),
    )
    for (const [k, line, , end] of examples) {
      excerpt(k.split('::')[0], line, 'after', end)
    }
    const relations = g.edges.filter((x) => related.has(x.from) && related.has(x.to))
    const hints = explain(flow)
    const warnings = unique([...item.gaps, ...hints.map((h) => h.join(' '))])
    if (item.level >= 2 && !cases.length) warnings.push('No related executed case established')
    if (cases.length && !assertions.length) warnings.push('No direct assertion located')
    if (unresolved.length) warnings.push('Unresolved calls require checking')
    if (index.unavailable.some((f) => roots.some((k) => k.startsWith(f + '::'))))
      warnings.push('Incomplete static analysis')
    const coverage =
      r.review?.behavioralPaths === false
        ? undefined
        : behavior(roots, item.contract, cases, assertions, lines, (id) => {
            const d = g.definitions.get(id)
            if (!d) return changed.has(id.split('::')[0])
            return (
              review.symbols.some(
                (x) => x.file === d.file && x.name === d.name && x.side !== 'before',
              ) || item.risks.some((x) => x.file === d.file && x.line >= d.line && x.line <= d.end)
            )
          })
    if (coverage) {
      item.dependencies = unique([
        ...coverage.dependencies,
        ...coverage.gaps.map((x) => x.site).filter((k) => k?.includes('::')),
      ]).sort()
      for (const gap of coverage.gaps) {
        if (gap.line) gap.source = excerpt(gap.site.split('::')[0], gap.line)
        warnings.push(gap.kind)
      }
      if (coverage.gaps.length) item.level = Math.max(item.level, 2)
    }
    const prior = previous[item.id] || p.findingHistory?.[item.id]
    const verdict = evaluate(roots, item, commands, cases, warnings, prior, e, r.review)
    if (prior && !previous[item.id]) {
      verdict.inherited = false
      verdict.probeOnly = false
      if (verdict.disposition !== 'BLOCKED') verdict.disposition = 'REVERIFY'
      verdict.reasons = verdict.reasons.filter((k) => k !== 'INHERITED')
      verdict.reasons.push('HISTORY_ONLY')
    }
    const { hash, inherited } = verdict
    if (verdict.reasons.includes('ANALYSIS_GAP')) e.manual = true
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
      invariant: item.contract?.invariants,
      level: item.level,
      contract: item.contract?.id,
      roots,
      risks: item.risks.map((x) => x.id),
      signals: unique(item.risks.map((x) => x.reason)),
      status,
      behavior: coverage,
      assertionsFound: !!assertions.length,
      ...verdict,
      refs: [...refs],
      warnings,
      unresolved,
      guards,
      controls,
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
  review.unknowns = Object.fromEntries(g.uncertain)
  review.resolution = g.counts
  review.unavailable = index.unavailable
  review.requirements = review.requirements.map((q) => ({
    ...q,
    contracts: contracts
      .filter((c) =>
        c.requirements ? c.requirements.includes(q.id) : !c.requirement || c.requirement === q.id,
      )
      .map((c) => c.id),
  }))
  return packet(review, index, r)
}
