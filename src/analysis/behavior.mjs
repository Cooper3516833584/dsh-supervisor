import { fingerprint } from '../checks.mjs'
const uniq = (xs) => [...new Set(xs)].sort()
const file = (id) => id.split('::')[0]
const test = (id) => /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(file(id))
const lifecycle =
  /(?:^|[.:_])(?:on_?\w+|handle\w*|callback|schedule\w*|retry\w*|confirm\w*|ack\w*|complete\w*|startup|shutdown|listener\w*|dispatch\w*)$/i
const policy =
  /allow|enable|permission|policy|disable|deny|permit|authoriz|scope|block|eligible|access|suppress|opt_?out/i
const identity =
  /^(?:[a-z]\w*?[_-]id|[a-z]\w*?Id|account|recipient|tenant|owner|subject|principal|destination|receiver|target|sender|user)$/
// An effect is identified by a resolved endpoint or receiver and member, never by category alone.
export function behaviorIndex(g) {
  const sinks = new Map(),
    byId = new Map(),
    fields = new Map(),
    registered = new Map(),
    guards = new Map()
  const put = (map, k, v) => {
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(v)
  }
  const upstream = new Map()
  const edgeLines = new Map(g.edges.map((e) => [e.from + '#' + e.to, e.line]))

  for (const [id, nodes] of g.nodes) {
    if (test(id)) continue
    for (const n of nodes) {
      if (n.kind === 'Callback') {
        const match = g.resolve(n.name.replace(/^(?:self|this)\./, ''))
        const keys = match.length ? match : g.resolve(n.name.split('.').at(-1))
        for (const key of keys)
          put(registered, key, {
            site: id,
            line: n.line,
            registration: n.detail,
            confidence: keys.length === 1 ? 'candidate' : 'ambiguous',
          })
      }
      if (['Field', 'FieldAlternative'].includes(n.kind) && identity.test(n.name)) put(fields, id, n)
      if (['Guard', 'Call'].includes(n.kind) && policy.test(n.name)) put(guards, id, n.line)
      if ((n.kind === 'Call' && n.effect) || (n.kind === 'Write' && /^(?:self|this)\./.test(n.name))) {
        const key = (n.kind === 'Call' && n.target) || n.name.replace(/^(self|this)\./, '')
        if (
          n.effectType === 'STATE_WRITE' &&
          /^[\w$]+\.(append|push)$/.test(key) &&
          nodes.some(
            (x) => x.name === key.split('.')[0] && x.kind === 'Receiver' && x.detail === '@builtin',
          )
        )
          continue
        const sink = { id, line: n.line, kind: n.effectType || 'WRITE', key }
        put(sinks, key, sink)
        put(byId, id, sink)
      }
    }
  }
  // Match identical awaited endpoints even if the SDK does not expose a known effect type.
  const asyncSites = new Map()
  for (const [id, nodes] of g.nodes) {
    if (test(id)) continue
    const policies = nodes
      .filter((n) => n.kind === 'Guard' && policy.test(n.name))
      .map((n) => ({
        line: n.line,
        names: (n.name.match(/[A-Za-z_$][\w$]*/g) || []).filter((key) => policy.test(key)),
      }))
    const awaited = nodes.filter((n) => n.kind === 'Await')
    for (const n of nodes) {
      if (
        n.kind !== 'Call' ||
        (!n.target && !n.name.includes('.')) ||
        !awaited.some((a) => a.line <= n.line && a.end >= n.line)
      )
        continue
      const key = n.target || n.name
      if (!n.target && /^(self|this)\./.test(key)) continue
      put(asyncSites, key, {
        id,
        line: n.line,
        key,
        policies: new Set(policies.filter((p) => p.line <= n.line).flatMap((p) => p.names)),
      })
    }
  }
  return (roots, contract, cases, assertions, lines, modified) => {
    const declared = uniq(
      [...(contract?.entryPoints || []), ...(contract?.identityResolvers || [])].flatMap((x) =>
        g.resolve(x),
      ),
    )
    const focus = uniq([
      ...roots.filter((k) => !test(k) && modified(k)),
      ...declared,
      ...roots.filter((k) => contract?.targets?.includes(k)),
    ])
    const executed = new Set(
      cases.filter((c) => c.status === 'passed').map((c) => c.id.split('::').at(-1).split('[')[0]),
    )
    const targets = new Set(focus),
      paths = [],
      identities = [],
      gaps = [],
      extra = new Set()
    const gap = (kind, site, line, detail, linked = []) => {
      const id = 'G' + fingerprint([kind, site, line, detail]).slice(0, 12)
      if (!gaps.some((x) => x.id === id)) gaps.push({ id, kind, site, line, detail, linked })
    }
    const visited = new Set()
    const addPath = (source, other, via) => {
      const k = [source.key, other.id, other.line].join('|')
      if (visited.has(k)) return
      visited.add(k)
      const registration = registered.get(other.id) || []
      const alternate = !targets.has(other.id)
      const guard = (guards.get(other.id) || []).filter((l) => l <= other.line)
      const name = other.id.split('::')[1]
      const callback = registration.length > 0 || lifecycle.test(name)
      if (!upstream.has(other.id))
        upstream.set(other.id, new Set(g.reach([other.id], 'up', Infinity).filter(test)))
      const tests = upstream.get(other.id)
      const linked = assertions.filter(
        ([id]) => tests.has(id) && executed.has(id.split('::')[1].split('.').at(-1)),
      )
      const statements = linked.map(([id, l, , end]) =>
        lines(file(id))
          .slice(l - 1, end)
          .join(' '),
      )
      const sink = source.key.split(/::|\./).at(-1)
      const matches = statements.filter((text) => text.includes(sink))
      const direct = matches.length > 0
      const negative = matches.some((text) => negativeAssertion(text, sink))
      const row = {
        entry: other.id,
        line: other.line,
        effect: source.key,
        type: source.kind,
        via,
        alternate,
        callback,
        registration,
        guard,
        assertion: direct ? 'candidate' : 'unresolved',
        negative,
      }
      paths.push(row)
      if (alternate && (callback || declared.includes(other.id))) extra.add(other.id)
      if (
        (alternate || declared.includes(other.id)) &&
        (!guard.length || !direct) &&
        (callback || declared.includes(other.id)) &&
        (guards.has(source.id) ||
          policy.test(source.id) ||
          declared.includes(other.id) ||
          registration.length ||
          (lifecycle.test(name) && via !== 'shared endpoint candidate'))
      ) {
        gap(
          !guard.length ? 'GUARD_UNRESOLVED' : 'ASSERTION_UNRESOLVED',
          other.id,
          other.line,
          source.key,
          [source.id, ...registration.map((x) => x.site)],
        )
      }
    }
    for (const [key, sites] of asyncSites) {
      const protectedSites = sites.filter((x) => x.policies.size)
      if (!protectedSites.length || !sites.some((x) => targets.has(x.id))) continue
      for (const alternate of sites) {
        const linked = uniq(
          protectedSites
            .filter(
              (x) =>
                x.id !== alternate.id &&
                (targets.has(x.id) || targets.has(alternate.id)) &&
                // A shared permission check cannot establish a separate policy.
                x.policies.size > alternate.policies.size &&
                [...alternate.policies].every((k) => x.policies.has(k)),
            )
            .map((x) => x.id),
        )
        if (!linked.length) continue
        extra.add(alternate.id)
        addPath({ id: linked[0], kind: 'ASYNC', key }, alternate, 'shared awaited operation')
        gap('ALTERNATE_EFFECT_UNRESOLVED', alternate.id, alternate.line, key, linked)
      }
    }
    for (const id of focus) {
      for (const sink of byId.get(id) || []) {
        addPath(sink, sink, 'direct')
        for (const other of sinks.get(sink.key)) {
          if (
            !declared.includes(other.id) &&
            !registered.has(other.id) &&
            file(other.id) !== file(id) &&
            !sink.key.includes('::')
          )
            continue
          if (
            sink.kind === 'WRITE' &&
            other.id.split('::')[1].split('.')[0] !== id.split('::')[1].split('.')[0]
          )
            continue
          if (
            other.id === id ||
            targets.has(other.id) ||
            (!sink.key.includes('.') && !sink.key.includes('::') && file(id) !== file(other.id))
          )
            continue
          addPath(sink, other, 'shared endpoint candidate')
        }
      }
    }
    // Walk back from affected effects. Keep callback boundaries and alternative branches only.
    const local = new Set(focus)
    // Follow forwarding wrappers until the first effect or a separate policy boundary.
    for (const current of local) {
      if (!targets.has(current) && (byId.has(current) || guards.has(current))) continue
      for (const child of g.forward.get(current) || [])
        if (!test(child) && (!byId.has(current) || declared.includes(child))) local.add(child)
    }
    for (const sinkId of local) {
      for (const sink of byId.get(sinkId) || []) {
        if (
          !targets.has(sinkId) &&
          !contract &&
          !guards.has(sinkId) &&
          !focus.some((k) => guards.has(k))
        )
          continue
        const queue = [sinkId],
          seen = new Set(queue)
        for (const current of queue) {
          for (const parent of g.back.get(current) || []) {
            if (test(parent) || seen.has(parent)) continue
            seen.add(parent)
            if (
              !targets.has(parent) &&
              (registered.has(parent) ||
                lifecycle.test(parent.split('::')[1]) ||
                declared.includes(parent))
            ) {
              const line = edgeLines.get(parent + '#' + current)
              addPath(sink, { id: parent, line }, current)
            } else if (!guards.has(parent) && !byId.has(parent) && !targets.has(parent))
              queue.push(parent)
          }
        }
      }
    }
    // Compare field vocabularies only for related resolvers with an overlapping field.
    const names = (id) => uniq((fields.get(id) || []).map((n) => n.name))
    for (const id of focus) {
      const used = names(id)
      if (!used.length) continue
      for (const [other] of fields) {
        if (other === id) continue
        const existing = names(other)
        if (!existing.some((k) => used.includes(k)) || !existing.some((k) => !used.includes(k))) continue
        const aliases = fields
          .get(other)
          .filter((n) => n.kind === 'FieldAlternative')
          .map((n) => n.name)
        const fallback = aliases.some((k) => used.includes(k)) && aliases.some((k) => !used.includes(k))
        if (
          !declared.includes(other) &&
          !(policy.test(id) || guards.has(id) || /context|resolv|principal|identity|subject/i.test(id))
        )
          continue
        if (
          !fallback &&
          !declared.includes(other) &&
          !/(?:resolv|context|identity|recipient|destination|target|principal|subject|address|normaliz|extract)/i.test(
            other.split('::')[1],
          ) &&
          !extra.has(other)
        )
          continue
        if (
          !fallback &&
          !declared.includes(other) &&
          !extra.has(other) &&
          !g.forward.get(id)?.includes(other) &&
          !targets.has(other)
        )
          continue
        if (
          !fallback &&
          (!used.every((k) => existing.includes(k)) ||
            (!declared.includes(other) &&
              !(
                extra.has(other) &&
                policy.test(id) &&
                /resolv|context|principal|subject|identity/i.test(other)
              )))
        )
          continue
        const row = {
          site: id,
          fields: used,
          alternative: other,
          additional: existing.filter((k) => !used.includes(k)),
          line: fields.get(id)[0].line,
        }
        identities.push(row)
        extra.add(other)
        gap('IDENTITY_MISMATCH', id, row.line, row.additional.join(', '), [other])
      }
    }
    for (const name of [...(contract?.entryPoints || []), ...(contract?.identityResolvers || [])])
      if (g.resolve(name).length !== 1) gap('UNRESOLVED_ENTRY', name, 0, 'Check path and symbol')
    const asserted = assertions.filter(([id]) => executed.has(id.split('::')[1].split('.').at(-1)))
    const body = asserted
      .map(([id, l, , end]) =>
        lines(file(id))
          .slice(l - 1, end)
          .join(' '),
      )
      .join('\n')
    for (const [field, negative] of [
      ['forbiddenEffects', true],
      ['expectedEffects', false],
    ]) {
      for (const effect of contract?.[field] || []) {
        const bindings = contract.effectBindings?.find((x) => x.requirement === effect)?.endpoints || [
          effect,
        ]
        for (const name of bindings) {
          const key = name.trim().toLowerCase()
          const matches = paths.filter((x) =>
            [x.effect, x.effect.split(/::|\./).at(-1)].some((s) => s.toLowerCase() === key),
          )
          const kind = negative ? 'NEGATIVE_ASSERTION_UNRESOLVED' : 'EFFECT_ASSERTION_UNRESOLVED'
          if (!matches.length) {
            // Suggestions are navigation only. Never approve a prose match.
            const words = (s) =>
              s
                .replace(/([a-z])([A-Z])/g, '$1 $2')
                .toLowerCase()
                .split(/[^a-z0-9]+/)
                .filter((w) => w.length >= 4)
            const tokens = new Set(words(name))
            const possible = uniq(
              paths.filter((x) => words(x.effect).some((w) => tokens.has(w))).map((x) => x.entry),
            )
            gap(kind, contract.id, 0, name, possible)
          } else
            for (const x of matches) {
              if (x.assertion !== 'candidate' || (negative && !x.negative))
                gap(kind, x.entry, x.line, name)
            }
        }
      }
    }
    if (
      contract?.invariants.some((x) => /default|backward.compat/i.test(x)) &&
      !/default|compat/i.test(body)
    )
      gap('DEFAULT_ASSERTION_UNRESOLVED', contract.id, 0, 'Verify defaults')
    return {
      paths,
      identities,
      gaps,
      dependencies: uniq([...extra, ...declared, ...gaps.flatMap((x) => x.linked)]),
      status: {
        execution: cases.length ? 'EXECUTED' : 'UNMAPPED',
        testResult: cases.some((c) => ['failed', 'error'].includes(c.status))
          ? 'CONTRADICTED'
          : cases.length && cases.every((c) => c.status === 'passed')
            ? 'PASSED'
            : 'INCOMPLETE',
        behaviorCoverage: gaps.length
          ? 'UNRESOLVED_PATH'
          : asserted.length
            ? 'ASSERTION_LINKED'
            : 'PARTIAL_COVERAGE',
        sourceReview: 'PENDING',
      },
    }
  }
}
export function testIntegrity(file, before, after) {
  const risks = []
  const reduced = (re) => [...before.matchAll(re)].length > [...after.matchAll(re)].length
  if (
    /(?:^|\/)(?:pytest\.ini|conftest\.py|pyproject\.toml|(?:jest|vitest)\.config\.[^/]+)$/.test(file) &&
    before &&
    before !== after
  )
    risks.push('shared fixture or collection configuration changed')
  if (!test(file)) return risks
  if (reduced(/\b(?:def\s+test\w*|(?:test|it)\s*\()/g)) risks.push('test declarations removed')
  if (reduced(/\b(?:assert|expect|assert_\w+)\b/g)) risks.push('assertions reduced')
  for (const [pattern, warning] of [
    [/\b(?:skip|xfail|todo|only|skipif)\b/g, 'new test exclusions'],
    [/\b(?:mock|patch|monkeypatch|spyOn|MagicMock)\b/gi, 'expanded mocks'],
  ])
    if ([...after.matchAll(pattern)].length > [...before.matchAll(pattern)].length) risks.push(warning)
  return risks
}

// An unrelated negative assertion in the same test cannot cover a sink.
export function negativeAssertion(text, sink) {
  if (!sink || !text.split(/[^\w$]+/).includes(sink)) return false
  return /\b(?:not|never)\b|(?:assert_)?not_called\b|===?\s*(?:false\b|none\b|null\b|0\b(?!\.\d)|\[\])|\bis\s+(?:false|none)\b|toHaveLength\(0\)/i.test(
    text.replace(/(?:!=+|!==?)\s*/g, ' '),
  )
}
