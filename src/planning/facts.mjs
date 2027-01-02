import { inventory } from '../review/units.mjs'
import { need } from '../dsh/util.mjs'

export function collectFacts(updates, report, index, prior = [], affected = [], workspace = '') {
  const localize = (text) => {
    if (!workspace) return text
    const root = workspace.replaceAll('\\', '/') + '/'
    const local = (s) =>
      workspace
        ? s
            .replaceAll('\\', '/')
            .replaceAll(root, '')
            .replace(/^\/(?=[\w.-]+\/)/, '')
        : s
    return text
      .replace(/\[([^\]\n]+)\]\(<?([^)>\n]+)>?\)/g, (raw, label, href) => {
        const path = local(href).replace(/^\//, '')
        if (!workspace || !href.replaceAll('\\', '/').includes(root)) return raw
        return path === label || label.startsWith(path + '::') ? label : path + ' ' + label
      })
      .replaceAll(workspace + '\\', '')
      .replaceAll(root, '')
  }
  const messages = [
    ...updates.map((x) =>
      [x.text, x.issue, x.milestone, x.completed, x.next, ...(Array.isArray(x.files) ? x.files : [])]
        .filter((x) => typeof x === 'string')
        .join('\n'),
    ),
    report,
  ]
    .filter(Boolean)
    .map(localize)
  const facts = structuredClone(prior)
  const delta = []
  for (const fact of facts)
    if (fact.sources.some((x) => affected.includes(x.resolved || x.file))) {
      fact.status = 'stale'
      delta.push(fact.id)
    }
  const seen = new Map(facts.filter((f) => f.status !== 'stale').map((f) => [f.text, f]))
  const inventoryIndex = {
    ...index,
    manifest: new Set([
      ...Object.keys(index.entries),
      ...(index.paths || []),
      ...(index.unavailable || []),
      ...(index.restricted || []),
    ]),
  }
  const resolve = (text) => inventory(text, index.entries, inventoryIndex)
  let previous
  for (const [i, message] of messages.entries()) {
    let heading = ''
    for (const block of message.split(/\r?\n/)) {
      const text = block.trim()
      if (/^#+\s/.test(text)) {
        heading = text
        continue
      }
      if (
        !text ||
        /^[-:| ]+$/.test(text) ||
        /^(?:done|complete|finished|inventory complete)[.!]?$/i.test(text)
      )
        continue
      if (seen.has(text)) {
        previous = seen.get(text)
        continue
      }
      const { sources } = resolve(heading + '\n' + text)
      const correction = /^(?:[-*]\s*)?(?:correction|retract|supersedes|amendment)\b/i.test(text)
      const unknown = /unknown|unclear|blocked|unresolved|uncertain|question|conflict/i.test(
        heading + ' ' + text,
      )
      const relatedFacts = []
      if (correction) {
        const explicit = text.match(/\bF\d+\b/g) || []
        for (const f of facts) {
          if (explicit.includes(f.id)) {
            f.status = 'superseded'
            relatedFacts.push(f.id)
            delta.push(f.id)
          } else if (
            !explicit.length &&
            (f === previous || f.sources.some((x) => sources.some((y) => x.file === y.file)))
          ) {
            if (f.status !== 'superseded') f.status = 'conflicting'
            relatedFacts.push(f.id)
            delta.push(f.id)
          }
        }
      }
      const support = sources.filter((x) => ['MATCHED', 'UNIQUE_SHORT_PATH'].includes(x.status))
      const status = unknown
        ? 'unknown'
        : sources.length === 0
          ? 'reported'
          : support.length === sources.length
            ? 'references_matched'
            : support.length
              ? 'partial'
              : 'unresolved'
      const f = {
        id: 'F' + (facts.length + 1),
        text,
        heading,
        status,
        sources,
        relatedFacts,
        message: i + 1,
      }
      facts.push(f)
      seen.set(text, f)
      delta.push(f.id)
      previous = f
    }
  }
  const { sources, ...summary } = resolve(messages.join('\n'))
  const focus = facts.filter(
    (x) =>
      delta.includes(x.id) &&
      (!/file inventory|files inspected|module listing|reference index/i.test(x.heading) ||
        /unknown|conflicting|stale|superseded/.test(x.status) ||
        /[.!?]$/.test(x.text)),
  )
  const planning = focus.map((x) =>
    [x.id, x.status, x.text, x.relatedFacts.length ? x.relatedFacts : undefined].filter(Boolean),
  )
  return {
    facts,
    summary: {
      ...summary,
      planning,
      headings: Object.fromEntries(
        focus
          .filter((x, i) => x.heading && x.heading !== focus[i - 1]?.heading)
          .map((x) => [x.id, x.heading]),
      ),
      retained: facts.length - new Set(delta).size,
      messages: messages.length,
      scope: 'References only. Check claims independently. Use facts for full sources.',
    },
  }
}
export function readFacts(review, a) {
  const facts = review.facts || []
  need(!a.ids || a.ids.every((id) => facts.some((x) => x.id === id)), 'Unknown fact')
  return facts
    .filter((x) => !a.ids || a.ids.includes(x.id))
    .map((x) => ({
      ...x,
      sources: !a.include || a.include.includes('sources') ? x.sources : undefined,
      relations: a.include?.includes('relations')
        ? review.relations.filter((e) =>
            x.sources.some((s) =>
              [e.from, e.to].some((k) => k?.startsWith((s.resolved || s.file) + '::')),
            ),
          )
        : undefined,
    }))
}
export function confirmedFacts(review, decision) {
  const chosen = readFacts(review, { ids: decision.confirmed })
  need(
    chosen.every((x) => !['superseded', 'conflicting', 'stale', 'unknown'].includes(x.status)),
    'Resolve conflicting or stale facts first',
  )
  need(
    !review.facts.some((x) => ['unknown', 'conflicting', 'stale'].includes(x.status)) ||
      decision.resolution?.trim(),
    'Describe how unresolved discovery issues were handled',
  )
  return chosen.map(({ id, text }) => ({ id, text }))
}
