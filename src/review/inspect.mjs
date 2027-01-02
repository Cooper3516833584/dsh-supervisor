import { reviewPaths } from './paths.mjs'
import { proofIndex } from './index.mjs'
import { sourceId } from './canonical.mjs'
import { buildIndex, verified } from '../analysis/index.mjs'
import { graph } from './units.mjs'
import { scrub, content, secret } from '../cache.mjs'
import { fingerprint } from '../checks.mjs'
import { need } from '../dsh/util.mjs'
import { evidenceView } from '../evidence.mjs'
export async function inspect(engine, r, p, a) {
  const store = engine.store,
    spec = engine.spec(r, p)
  need(
    p.reviewId && p.evidence && (!a.evidenceId || a.evidenceId === p.evidence),
    'Use the current completed delivery',
  )
  const evidenceId = p.evidence,
    review = store.load(r.id, p.reviewId)
  need(review.snapshotId, 'Refresh legacy evidence to use dsh_inspect')
  const manifest = store.load(r.id, review.snapshotId)
  for (const u of review.units)
    if (p.revalidated?.[u.id] === p.evidence) {
      u.inherited = true
      u.reasons = ['PROBE_REVALIDATED']
    }
  const current = await engine.scan(p, spec)
  need(
    p.evidence === evidenceId && fingerprint(current) === fingerprint(manifest),
    'Workspace drift. Refresh evidence before inspecting.',
  )
  const queries = a.queries || [a],
    results = [],
    data = {},
    seen = new Set(),
    ledger = (p.ledger ??= {})
  for (const id of a.confirmedIds || []) {
    need(ledger[id]?.version === p.reviewId, 'Only current evidence may be confirmed')
  }
  let g
  const text = new Map()
  function source(file) {
    need(
      typeof file === 'string' && Object.hasOwn(manifest, file) && !secret.test(file),
      'File outside the inspected snapshot or restricted',
    )
    if (!text.has(file)) {
      const ref = review.refs.find((x) => x.file === file)?.after
      const value =
        ref && ref !== 'missing'
          ? content(store, r, ref)
          : verified(spec.cwd, file, manifest[file]).toString()
      text.set(file, value.split(/\r?\n/))
    }
    return text.get(file)
  }
  function put(type, value, force = false, reference) {
    const id = reference || type + fingerprint(type === 'E' ? sourceId(value) : value).slice(0, 14)
    if (force && data[id]?.alreadyDelivered) data[id] = value
    if (!seen.has(id)) {
      seen.add(id)
      if (!a.full && !force && ledger[id]?.version === p.reviewId)
        data[id] = {
          alreadyDelivered: true,
          confirmed: !!ledger[id].confirmed,
          version: p.reviewId,
          expandWith: 'full',
        }
      else data[id] = value
    }
    return id
  }
  for (const q of queries) {
    const mode = q.mode || 'review'
    try {
      const units = review.units.filter(
        (u) => (!q.units || q.units.includes(u.id)) && (!q.contract || u.contract === q.contract),
      )
      if (q.units)
        need(
          q.units.every((id) => units.some((u) => u.id === id)),
          'Unknown unit',
        )
      if (q.contract) need(units.length, 'Unknown contract')
      let value
      if (mode === 'review_paths') value = reviewPaths(units, q, put, source, scrub)
      else if (mode === 'proof_index') {
        value = proofIndex(review, units, q, p)
      } else if (mode === 'failure_identity')
        value = review.diagnostics
          .flatMap((x) => x.cases)
          .filter((x) => !q.ids || q.ids.includes(x.failureId))
          .map(({ id, failureId, kind, comparison }) => ({ id, failureId, kind, comparison }))
      else if (
        [
          'behavior',
          'entrypoints',
          'equivalent_paths',
          'effect_sources',
          'policy_coverage',
          'identity_resolution',
          'missing_assertions',
          'changed_behavior',
        ].includes(mode)
      ) {
        value = units.map((u) => {
          const b = structuredClone(u.behavior || {})
          const verified =
            u.inherited ||
            p.revalidated?.[u.id] === p.evidence ||
            (p.state === 'ACCEPTED' && p.unitReviews?.[u.id]?.reviewId === p.reviewId)
          if (b.status)
            Object.assign(b.status, {
              sourceReview: verified ? 'REVIEWED' : 'PENDING',
              verdict: verified
                ? 'VERIFIED'
                : p.failedUnits?.includes(u.id) && p.state === 'NEEDS_FIX'
                  ? 'FAILED'
                  : b.gaps?.length
                    ? 'UNCERTAIN'
                    : 'PENDING',
            })
          const rows = (b.paths || []).filter(
            (x) => !q.symbol || x.entry.includes(q.symbol) || x.effect.includes(q.symbol),
          )
          const detail =
            mode === 'identity_resolution'
              ? b.identities
              : mode === 'missing_assertions'
                ? b.gaps?.filter((g) => g.kind.includes('ASSERTION'))
                : mode === 'entrypoints'
                  ? [...new Set(rows.map((x) => x.entry))]
                  : mode === 'equivalent_paths'
                    ? rows.filter((x) => x.alternate)
                    : mode === 'effect_sources'
                      ? rows
                      : mode === 'changed_behavior'
                        ? { delta: u.reasons, paths: rows.filter((x) => !x.alternate) }
                        : mode === 'policy_coverage'
                          ? rows.map(({ entry, effect, guard, negative, assertion }) => ({
                              entry,
                              effect,
                              guard,
                              negative,
                              assertion,
                            }))
                          : { ...b, paths: rows }
          return { unit: u.id, detail }
        })
      } else if (mode === 'proof') {
        need(Array.isArray(q.ids) && q.ids.length, 'Supply evidence IDs')
        const visit = (id) => {
          if (!Object.hasOwn(review.evidence, id)) {
            const found = ledger[id]
            need(
              found?.version === p.reviewId && found.file && found.start,
              'Unknown evidence reference',
            )
            const { file, start, end = start } = found
            put(
              '',
              {
                file,
                start,
                end,
                text: scrub(
                  source(file)
                    .slice(start - 1, end)
                    .join('\n'),
                ),
              },
              true,
              id,
            )
            return id
          }
          const entry = review.evidence[id]
          put('', entry, true, id)
          if (entry.refs) for (const child of entry.refs) visit(child)
          return id
        }
        // Preserve structured clients. Agent bundle requests are metadata-only
        // unless the caller explicitly requests recursive content.
        const bundles = q.ids.filter(
          (id) => review.evidence[id]?.refs && !a.full && (a.view || r.view) === 'agent',
        )
        if (bundles.length) {
          value = {
            index: proofIndex(review, units, { ...q, ids: bundles }, p),
            selected: q.ids.filter((id) => !bundles.includes(id)).map(visit),
            expand: 'Use proof with selected IDs or full true for all descendants.',
          }
        } else value = q.ids.map(visit)
      } else if (mode === 'unknowns') {
        const refs = new Set(q.symbol ? [q.symbol] : units.flatMap((u) => u.roots))
        value = Object.entries(review.unknowns || {})
          .filter(([k]) => refs.has(k) || (q.symbol && k.endsWith('::' + q.symbol)))
          .flatMap(([, v]) => v)
      } else if (mode === 'flow' && (q.from || q.to)) {
        need(q.from && q.to, 'Supply both endpoints')
        if (!g) g = graph((await buildIndex(store, r, spec, manifest, new Map())).entries, r.analysis)
        const start = g.resolve(q.from),
          end = g.resolve(q.to)
        const up = new Set(g.reach(end, 'up', Infinity)),
          down = new Set(g.reach(start, 'down', Infinity))
        need(start.length, 'Unknown flow origin')
        const unknowns = [...down].flatMap((k) => g.uncertain.get(k) || [])
        const endpointCalls = [...down].flatMap((k) =>
          (g.nodes.get(k) || [])
            .filter((row) => row.kind === 'Call' && (row.name === q.to || row.name.endsWith('.' + q.to)))
            .map((row) => ({ from: k, call: row.name, line: row.line })),
        )
        if (!end.length)
          for (const k of g.reach(
            endpointCalls.map((x) => x.from),
            'up',
            Infinity,
          ))
            if (down.has(k)) up.add(k)
        value = {
          start,
          end,
          edges: g.edges.filter((x) => down.has(x.from) && up.has(x.to)),
          endpointCalls,
          unknowns,
          controls: [...down]
            .filter((id) => up.has(id))
            .map((id) => ({
              id,
              records: (g.nodes.get(id) || []).filter(
                (x) => x.effect || ['Guard', 'Write', 'Exit', 'Await', 'Cleanup'].includes(x.kind),
              ),
            })),
          complete: false,
        }
      } else if (mode === 'source') {
        const lines = source(q.file)
        const ranges = q.ranges || [[1, lines.length]]
        value = ranges.map((range) => {
          const [start, end] = Array.isArray(range) ? range : [range.start, range.end]
          need(
            Number.isSafeInteger(start) &&
              Number.isSafeInteger(end) &&
              start >= 1 &&
              end >= start &&
              end <= lines.length,
            'Use valid inclusive snapshot line numbers',
          )
          return put(
            'E',
            { file: q.file, start, end, text: scrub(lines.slice(start - 1, end).join('\n')) },
            true,
          )
        })
      } else if (mode === 'search') {
        need(q.text?.trim(), 'Use literal search text')
        value = []
        const skipped = []
        for (const f of q.file ? [q.file] : Object.keys(manifest)) {
          if (!q.file && !/\.(?:py|[cm]?[jt]sx?|md|ya?ml|json|ini|toml|txt)(?:\.example)?$/i.test(f))
            continue
          try {
            source(f).forEach((line, i) => {
              if (line.includes(q.text))
                value.push(put('E', { file: f, line: i + 1, text: scrub(line) }))
            })
          } catch {
            skipped.push(f)
          }
        }
        value = { matches: value, skipped }
      } else if (mode === 'diff') {
        const kind = { phase: 'diff', attempt: 'attempt_diff', run: 'run_diff' }[q.scope || 'phase']
        value = evidenceView(store, r, p, spec, { ...q, kind })
      } else if (mode === 'failure')
        value = review.diagnostics.filter((x) => !q.check || x.key === q.check)
      else if (mode === 'delta')
        value = {
          files: review.attempt,
          reasons: Object.fromEntries(units.map((u) => [u.id, u.reasons])),
          open: units.filter((x) => !x.inherited).map((x) => x.id),
          inherited: units.filter((x) => x.inherited).map((x) => x.id),
        }
      else if (q.symbol || ['symbol', 'callers', 'callees'].includes(mode)) {
        if (!g) g = graph((await buildIndex(store, r, spec, manifest, new Map())).entries, r.analysis)
        const ids = (q.symbol ? g.resolve(q.symbol) : units.flatMap((x) => x.roots)).filter(
          (id) => !q.file || id.split('::')[0] === q.file,
        )
        need(ids.length, 'Symbol unresolved. Use search or source.')
        if (mode === 'callers' || mode === 'callees') {
          value = g.edges.filter((x) => ids.includes(mode === 'callers' ? x.to : x.from))
        } else
          value = ids.map((id) => {
            const node = g.definitions.get(id)
            const rows = g.nodes.get(id) || []
            const records = rows.filter((x) =>
              mode === 'guards' || q.focus === 'guards'
                ? x.kind === 'Guard'
                : mode === 'effects'
                  ? x.effect
                  : mode === 'tests'
                    ? x.kind === 'Assert'
                    : !['Read', 'Import'].includes(x.kind),
            )
            return {
              id,
              line: node?.line,
              end: node?.end,
              body:
                mode === 'symbol' && !q.focus && node
                  ? put('E', {
                      file: node.file,
                      start: node.line,
                      end: node.end,
                      text: scrub(
                        source(node.file)
                          .slice(node.line - 1, node.end)
                          .join('\n'),
                      ),
                    })
                  : undefined,
              records: mode === 'symbol' && !q.focus && node ? undefined : records,
              unknown: g.unknown.get(id),
            }
          })
      } else {
        const fields = {
          flow: ['guards', 'controls', 'writes', 'effects', 'hints', 'relations'],
          effects: ['effects', 'hints'],
          guards: ['guards'],
          tests: ['cases', 'assertions'],
          contract: ['contract', 'cases', 'assertions', 'warnings'],
          review: q.include || ['changes', 'callers', 'guards', 'effects', 'tests', 'uncertainties'],
        }[mode]
        need(fields, 'Unknown inspect mode')
        const map = {
          changes: ['refs', 'signals', 'roots'],
          callers: ['relations'],
          callees: ['relations'],
          tests: ['cases', 'assertions'],
          uncertainties: ['warnings', 'unresolved', 'hints'],
          flow: ['guards', 'controls', 'writes', 'effects', 'hints'],
          contract: ['contract'],
        }
        value = units.map((u) => {
          const v = { unit: u.id, title: u.title, status: u.status, inherited: u.inherited }
          for (const k of fields.flatMap((f) => map[f] || [f])) {
            need(Object.hasOwn(u, k), 'Unknown evidence section ' + k)
            if (k === 'refs') v.refs = u.refs.map((key) => put('', review.evidence[key], !!q.units, key))
            else if (k === 'contract') v.contract = review.contracts.find((x) => x.id === u.contract)
            else if (
              k === 'controls' ||
              k === 'assertions' ||
              k === 'guards' ||
              k === 'effects' ||
              k === 'writes'
            ) {
              v[k] = (u[k] || []).map(([symbol, line, ...meta]) => {
                const file = symbol.split('::')[0]
                const end = Number.isInteger(meta.at(-1)) ? meta.at(-1) : line
                return [
                  symbol,
                  put('E', {
                    file,
                    line,
                    end,
                    text: scrub(
                      source(file)
                        .slice(line - 1, end)
                        .join('\n'),
                    ),
                  }),
                  ...meta,
                ]
              })
            } else v[k] = u[k]
          }
          return v
        })
      }
      results.push({ mode, value })
    } catch (err) {
      if (!a.queries) throw err
      const key = q.symbol?.split(/::|\./).at(-1)
      const candidates =
        key && g ? [...g.definitions.keys()].filter((x) => x.split(/::|\./).at(-1) === key) : []
      results.push({
        mode,
        status: 'unresolved',
        error: scrub(err.message),
        alternatives: candidates.length
          ? candidates.map((symbol) => ({ mode: 'symbol', symbol }))
          : key
            ? [{ mode: 'search', text: key }]
            : [{ mode: 'review' }],
      })
    }
  }
  need(
    fingerprint(await engine.scan(p, spec)) === fingerprint(manifest) && p.evidence === evidenceId,
    'Evidence changed during inspection',
  )
  for (const id of seen) {
    const file = data[id]?.file
    ledger[id] = {
      version: p.reviewId,
      confirmed: ledger[id]?.version === p.reviewId && !!ledger[id].confirmed,
      time: Date.now(),
      file: file || ledger[id]?.file,
      start: data[id]?.start ?? data[id]?.line ?? ledger[id]?.start,
      end: data[id]?.end ?? ledger[id]?.end,
    }
  }
  for (const id of a.confirmedIds || []) ledger[id].confirmed = true
  const metrics = (r.reviewMetrics ??= {})
  metrics.sourceQueries =
    (metrics.sourceQueries || 0) + queries.filter((q) => q.mode === 'source').length
  metrics.queries = (metrics.queries || 0) + queries.length
  metrics.duplicates =
    (metrics.duplicates || 0) + Object.values(data).filter((v) => v.alreadyDelivered).length
  metrics.expandedBytes = (metrics.expandedBytes || 0) + Buffer.byteLength(JSON.stringify(data))
  store.save(r)
  return { evidenceId, results, data }
}
