import { fingerprint } from '../checks.mjs'
import { need } from '../dsh/util.mjs'

const fileOf = (s) => s?.split('::')[0]
const uniq = (xs) => [...new Set(xs)]
// Group repeated occurrences within a function, but never conflate distinct effects or sites.
export function obligations(u) {
  const map = new Map()
  for (const g of u.behavior?.gaps || []) {
    const identity = JSON.stringify([g.kind, g.site, g.detail])
    if (!map.has(identity))
      map.set(identity, {
        id: 'B' + fingerprint([u.id, identity]).slice(0, 10),
        kind: g.kind,
        site: g.site,
        detail: g.detail,
        gaps: [],
      })
    map.get(identity).gaps.push(g)
  }
  return [...map.values()]
}

export function validateCoverage(unit, manual, linked, probes, p) {
  const groups = obligations(unit)
  const relevant = manual.filter((m) => m.units.includes(unit.id))
  for (const m of relevant)
    for (const id of m.groups || [])
      need(
        groups.some((b) => b.id === id),
        'Unknown behavior group ' + id + ' for ' + unit.id,
      )
  const missing = []
  for (const b of groups) {
    const files = uniq(
      [b.site, ...b.gaps.flatMap((g) => g.linked || [])].filter((s) => s?.includes('::')).map(fileOf),
    )
    const anchored = relevant.some((m) => {
      if (m.groups ? !m.groups.includes(b.id) : groups.length > 1) return false
      const row = p.ledger?.[m.source]
      const current = row?.version === p.reviewId && row?.file ? row : undefined
      const file = current?.file || m.source.split(':')[0]
      if (!b.site?.includes('::')) return !files.length || files.includes(file)
      if (m.source === b.site) return true
      if (file !== fileOf(b.site)) return false
      const lines = b.gaps.map((g) => g.line).filter(Boolean)
      if (!lines.length) return true
      const line = current?.start ?? current?.line ?? Number(m.source.slice(file.length + 1))
      return lines.some((n) => line <= n && n <= (current?.end ?? line))
    })
    const proven = b.gaps.every((g) =>
      probes.some((x) => x.gap === g.id && linked.includes(x.id) && x.contract === unit.contract),
    )
    if (!anchored && !proven) missing.push(b.id)
  }
  if (missing.length)
    throw Object.assign(
      Error(
        'Unresolved behavior gaps. Inspect review_paths for these groups and submit scoped coverage or targeted gap probes.',
      ),
      { groups: missing },
    )
}

// Index evidence by behavior. Source is loaded only for explicitly requested, related sites.
export function reviewPaths(units, q, put, source, scrub) {
  const wanted = new Set(q.ids || []),
    found = new Set(),
    include = new Set(q.include || [])
  const rows = []
  for (const u of units) {
    const selected = obligations(u).filter(
      (b) =>
        (!wanted.size || wanted.has(b.id)) &&
        (!q.file ||
          fileOf(b.site) === q.file ||
          b.gaps.some((g) => g.linked?.some((k) => fileOf(k) === q.file))) &&
        (!q.symbol || b.site?.includes(q.symbol) || b.detail?.includes(q.symbol)),
    )
    if (!selected.length && (wanted.size || q.file || q.symbol)) continue
    const loc = (site, line) => {
      const file = fileOf(site)
      if (!line || !site?.includes('::') || !include.has('source')) return line
      try {
        const text = source(file)[line - 1]
        if (text === undefined) return [line, 'unavailable']
        return [line, put('E', { file, line, end: line, text: scrub(text) })]
      } catch {
        return [line, 'unavailable']
      }
    }
    const groups = selected.map((b) => {
      found.add(b.id)
      const sites = uniq([b.site, ...b.gaps.flatMap((g) => g.linked || [])])
      const effects = include.has('effects')
        ? (u.behavior?.paths || [])
            .filter((x) => sites.includes(x.entry) || x.effect === b.detail)
            .map((x) => [x.entry, x.line, x.effect, x.assertion, x.negative])
        : undefined
      const guards =
        !include.has('source') && !include.has('guards')
          ? undefined
          : (u.guards || [])
              .filter(([site]) => sites.includes(site))
              .map(([site, line, name]) => [site, loc(site, line), name])
      return {
        id: b.id,
        kind: b.kind,
        site: b.site,
        detail: b.detail,
        linked: sites.slice(1),
        sites: b.gaps.map((g) => [g.id, loc(b.site, g.line)]),
        guards,
        effects,
      }
    })
    const assertions = include.has('assertions')
      ? u.assertions?.map(([id, line]) => [id, loc(id, line)])
      : undefined
    rows.push({ unit: u.id, groups, assertions })
  }
  for (const id of wanted) need(found.has(id), 'Unknown or filtered behavior group ' + id)
  return rows
}
