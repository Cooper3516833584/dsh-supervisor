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
  function put(type, value, force = false) {
    const id = type + fingerprint(value).slice(0, 14)
    if (!seen.has(id)) {
      seen.add(id)
      if (!a.full && !force && ledger[id]?.version === p.reviewId)
        data[id] = { alreadyDelivered: true, expandWith: 'full' }
      else data[id] = value
    }
    return id
  }
  for (const q of queries) {
    const mode = q.mode || 'review'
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
    if (mode === 'source') {
      const lines = source(q.file)
      const ranges = q.ranges || [[1, lines.length]]
      value = ranges.map(([start, end]) => {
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
            if (line.includes(q.text)) value.push(put('E', { file: f, line: i + 1, text: scrub(line) }))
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
        open: units.filter((x) => !x.inherited).map((x) => x.id),
        inherited: units.filter((x) => x.inherited).map((x) => x.id),
      }
    else if (q.symbol || ['symbol', 'callers', 'callees'].includes(mode)) {
      if (!g) g = graph((await buildIndex(store, r, spec, manifest, new Map())).entries, r.analysis)
      const ids = q.symbol ? g.resolve(q.symbol) : units.flatMap((x) => x.roots)
      need(ids.length, 'Symbol unresolved. Use search or source.')
      if (mode === 'callers' || mode === 'callees') {
        value = g.edges.filter((x) => ids.includes(mode === 'callers' ? x.to : x.from))
      } else
        value = ids.map((id) => {
          const node = g.definitions.get(id)
          const rows = g.nodes.get(id) || []
          const records = rows.filter((x) =>
            q.focus === 'guards'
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
            records,
            unknown: g.unknown.get(id),
          }
        })
    } else {
      const fields = {
        flow: ['guards', 'writes', 'effects', 'hints', 'relations'],
        effects: ['effects', 'hints'],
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
        flow: ['guards', 'writes', 'effects', 'hints'],
        contract: ['contract'],
      }
      value = units.map((u) => {
        const v = { unit: u.id, title: u.title, status: u.status, inherited: u.inherited }
        for (const k of fields.flatMap((f) => map[f] || [f])) {
          need(Object.hasOwn(u, k), 'Unknown evidence section ' + k)
          if (k === 'refs') v.refs = u.refs.map((key) => put(key[0], review.evidence[key], !!q.units))
          else if (k === 'contract') v.contract = review.contracts.find((x) => x.id === u.contract)
          else if (k === 'assertions' || k === 'guards' || k === 'effects' || k === 'writes') {
            v[k] = u[k].map(([symbol, line, ...meta]) => {
              const file = symbol.split('::')[0]
              return [symbol, put('E', { file, line, text: scrub(source(file)[line - 1]) }), ...meta]
            })
          } else v[k] = u[k]
        }
        return v
      })
    }
    results.push({ mode, value })
  }
  need(p.evidence === evidenceId, 'Evidence changed during inspection')
  for (const id of seen) {
    const file = data[id]?.file
    ledger[id] = {
      version: p.reviewId,
      time: Date.now(),
      file: file || ledger[id]?.file,
      start: data[id]?.start ?? data[id]?.line ?? ledger[id]?.start,
      end: data[id]?.end ?? ledger[id]?.end,
    }
  }
  store.save(r)
  return { evidenceId, results, data }
}
