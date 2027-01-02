import { createHash } from 'node:crypto'
import { need } from '../dsh/util.mjs'
const json = (x) => JSON.stringify(x)

// UTF-16 lengths let Code Mode check sections and individual units independently.
export function receipt(text) {
  return text.length + '@' + createHash('sha256').update(text).digest('hex').slice(0, 12)
}
function concise(u, shown) {
  const groups = new Map()
  for (const g of u.gaps || []) {
    if (!g.group && shown.has(g.id)) {
      groups.set(g.id, [])
      continue
    }
    shown.add(g.id)
    const key = [g.group, g.kind, g.site, g.detail, ...(g.linked || [])].filter(Boolean).join(' ')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(g.group ? g.line : g.line + '=' + g.id)
  }
  const warnings = (u.warnings || []).filter((w) => !u.gaps?.some((g) => g.kind === w))
  return [
    [
      u.id,
      'L' + u.level,
      u.title,
      u.status,
      u.disposition,
      ...(u.delta || []).filter((x) => x !== u.disposition),
      u.prior && 'pending ' + u.prior,
    ]
      .filter(Boolean)
      .join(' '),
    u.invariant?.join('\n'),
    [
      u.coverage?.testResult,
      u.coverage?.behaviorCoverage,
      u.tests != null && u.tests + ' cases',
      u.uncertain && u.uncertain + ' unresolved',
    ]
      .filter(Boolean)
      .join(' '),
    u.effects?.length && 'Effects ' + u.effects.join(', '),
    u.signals?.join(', '),
    warnings.join('\n'),
    u.hints && json(u.hints),
    u.gapIds?.length && 'Open ' + u.gapIds.join(' '),
    ...[...groups].map(([key, ids]) => [...ids, key].join(' ')),
  ]
    .filter(Boolean)
    .join('\n')
}
function diagnostics(d) {
  if (!d.cases?.length) return json(d)
  const { cases, ...summary } = d
  const groups = new Map()
  for (const { id, failureId, fingerprint, ...details } of cases) {
    const key = json(details)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push([failureId, id].filter(Boolean).join(' '))
  }
  return [json(summary), ...[...groups].map(([details, ids]) => [details, ...ids].join('\n'))].join('\n')
}
export function inventoryLines(data, compact) {
  if (!data) return []
  const { headings, planning = [], ...meta } = data
  const deferred = []
  if (compact && Array.isArray(meta.aliases)) meta.aliases = meta.aliases.length
  const result = [json(meta)]
  let heading = ''
  for (const [id, state, text, related] of planning) {
    if (headings?.[id]) {
      heading = headings[id]
      result.push(heading)
    }
    if (
      compact &&
      /^#+\s+(?:file inventory|reference index|files inspected|module listing|test inventory|tests)\s*$/i.test(
        heading,
      ) &&
      ['references_matched', 'reported'].includes(state) &&
      !related?.length &&
      !/missing|fail|warn|issue|gap|block|risk|unknown|unresolved|error|untested|not |skip|conflict/i.test(
        text,
      )
    ) {
      deferred.push(id)
      continue
    }
    result.push(
      [
        id,
        compact ? { references_matched: 'matched', reported: 'claim' }[state] || state : state,
        text,
        related ? '(updates ' + related.join(', ') + ')' : '',
      ]
        .filter(Boolean)
        .join(' '),
    )
  }
  if (deferred.length)
    result.push('Supporting inventory via dsh_read kind facts ids ' + deferred.join(' '))
  return result
}
function renderEvent(e, opts) {
  const sections = {}
  const lines = (name, ...parts) => {
    sections[name] = parts.filter((x) => x != null && x !== '').join('\n')
  }
  if (opts.units)
    need(
      opts.units.every((id) => e.units?.some((u) => u.id === id) || e.inheritedUnits?.includes(id)),
      'Unknown delivery unit',
    )
  const units = (e.units || []).filter((u) => !opts.units || opts.units.includes(u.id))
  const shown = new Set()
  const compact =
    opts.name !== 'read' &&
    !opts.section &&
    !opts.units &&
    !opts.full &&
    !e.units?.some((u) => u.details)
  const unitReceipts = []
  const used = new Set(units.flatMap((u) => u.focus || []))
  lines(
    'execution',
    e.progressCount ? 'Public progress records ' + e.progressCount : undefined,
    e.report,
    e.progress?.map((p) => (p.issue || p.milestone ? json(p) : p.text || json(p))).join('\n'),
    ...inventoryLines(e.inventory, compact),
    e.deliveryId && 'Original public record ' + e.deliveryId,
  )
  lines(
    'verification',
    ...(e.checks || []).map((c) => json(c)),
    ...(e.diagnostics || []).map((d) => (compact ? diagnostics(d) : json(d))),
    e.replayedProbes && 'Fresh probes ' + json(e.replayedProbes),
    e.baselineFailures?.length ? 'Baseline acknowledgement ' + e.baselineFailures.join(' ') : null,
    e.deferredReview && 'Review deferred ' + json(e.deferredReview),
    e.outsidePaths?.length ? 'Outside scope ' + json(e.outsidePaths) : null,
    e.drift && 'Drift ' + json(e.drift),
    e.uncovered?.length ? 'Uncovered ' + json(e.uncovered) : null,
    e.manual ? 'Manual coverage finding required' : null,
    e.analysisGaps?.length ? 'Analysis gaps ' + json(e.gapDetails || e.analysisGaps) : null,
    e.analysisError,
  )
  lines('changes', ...(e.edits || []).map((row) => row.join(' ')))
  lines(
    'contracts',
    e.sourceIndex &&
      'Additional source via dsh_read kind delivery section proof with units, file or ids. Excerpts by file ' +
        json(e.sourceIndex),
    e.relocated && 'Current locations ' + json(e.relocated),
    e.reuse && 'Evidence available via dsh_read delivery or dsh_inspect proof. ' + json(e.reuse),
    e.inheritedUnits?.length ? 'Retained ' + e.inheritedUnits.join(' ') : null,
    ...units.map((u) => {
      const body = compact
        ? concise(u, shown)
        : u.prior
          ? [
              u.id +
                ' L' +
                u.level +
                ' pending ' +
                u.basis.join(' ') +
                ' ' +
                u.title +
                (u.testEvidence ? ' Tests ' + u.testEvidence : '') +
                (u.gapIds?.length ? ' · unresolved ' + u.gapIds.join(' ') : ''),
            ].join('')
          : [
              '### ' +
                u.id +
                ' · L' +
                u.level +
                ' · ' +
                u.title +
                ' · ' +
                u.status +
                ' · ' +
                u.disposition,
              u.coverage &&
                [u.coverage.testResult, u.coverage.behaviorCoverage, 'decision pending'].join(' · '),
              ...(u.gaps || []).map((g) =>
                shown.has(g.id) && !g.group
                  ? g.id
                  : (shown.add(g.id),
                    (g.group ? g.group + ' ' : '') +
                      g.id +
                      ' ' +
                      g.kind +
                      ' ' +
                      g.site +
                      ':' +
                      g.line +
                      ' ' +
                      g.detail +
                      ' ' +
                      g.linked.join(' ') +
                      (g.source ? ' ' + g.source : '')),
              ),
              u.invariant?.join('\n'),
              u.delta?.length ? 'Delta ' + u.delta.join(', ') : null,
              u.retained?.length ? 'Unchanged ' + u.retained.join(', ') : null,
              'Bundle ' + u.basis.join(' ') + (u.focus?.length ? ' · Source ' + u.focus.join(' ') : ''),
              u.testEvidence ? 'Tests ' + u.testEvidence + ' (' + u.tests + ')' : null,
              u.effects?.length ? 'Effects ' + u.effects.join(', ') : null,
              u.signals?.join(', '),
              u.warnings?.join('\n'),
              u.hints && json(u.hints),
              u.uncertain ? 'Unresolved calls ' + u.uncertain : null,
              u.suggestion,
            ]
              .filter(Boolean)
              .join('\n')
      unitReceipts.push([u.id, receipt(body)])
      return body
    }),
  )
  lines(
    'proof',
    ...Object.entries(e.proof || {})
      .filter(
        ([id, item]) =>
          (!opts.units || used.has(id)) &&
          (!opts.file || item.file === opts.file) &&
          (!opts.ids || opts.ids.includes(id)),
      )
      .map(([id, item]) =>
        item.text
          ? id +
            ' ' +
            item.file +
            ':' +
            (item.line ?? item.start) +
            '-' +
            item.end +
            ' ' +
            (item.side || '') +
            '\n' +
            item.text
          : id + ' ' + json(item),
      ),
  )
  if (opts.ids)
    need(
      opts.ids.every((id) => Object.hasOwn(e.proof || {}, id)),
      'Unknown proof ID in delivery',
    )
  if (opts.file)
    need(
      Object.values(e.proof || {}).some((x) => x.file === opts.file),
      'Unknown proof file in delivery',
    )
  if (opts.receivedSections)
    need(
      opts.receivedSections.every((k) => Object.hasOwn(sections, k)),
      'Unknown received section',
    )
  const names = Object.keys(sections).filter((k) => sections[k])
  if (opts.section)
    need(
      Object.hasOwn(sections, opts.section),
      'Unknown section. Use ' + Object.keys(sections).join(', '),
    )
  const sent = names.filter(
    (k) => (!opts.section || opts.section === k) && !opts.receivedSections?.includes(k),
  )
  const ref = e.delivery || 'D' + e.seq
  return [
    '# ' + ref + ' · ' + e.phase + ' · ' + (e.state || e.kind),
    'Sections ' + sent.map((k) => k + ' ' + receipt(sections[k])).join(', '),
    sent.includes('contracts') &&
      unitReceipts.length > 0 &&
      'Units ' + unitReceipts.map(([id, sum]) => id + ' ' + sum).join(', '),
    e.verification && [e.execution, e.verification, e.completeness, e.review].join(' · '),
    e.allowedActions && 'Actions ' + e.allowedActions.join(', '),
    e.next,
    e.error,
    ...names
      .filter((k) => (!opts.section || opts.section === k) && !opts.receivedSections?.includes(k))
      .map((k) => '## ' + k + '\n' + sections[k]),
    'End ' + ref,
  ]
    .filter(Boolean)
    .join('\n')
}
export function present(out, opts) {
  if (opts.view !== 'agent') return out
  if (!out.events) {
    if (out.runId && out.phases && ['begin', 'plan', 'decide', 'control'].includes(opts.name)) {
      const { capabilities, phases, model, provider, mode, ready, runId, ...rest } = out
      return {
        ...rest,
        ...(opts.name === 'begin' ? { runId, model, provider, mode } : {}),
        ...(ready?.length ? { ready } : {}),
        phases: phases
          .filter((p) => !['ACCEPTED', 'SUPERSEDED', 'READY'].includes(p.state))
          .map(({ id, state, delivery, error, allowedActions }) => ({
            id,
            state,
            delivery,
            error,
            allowedActions,
          })),
      }
    }
    return out
  }
  const { events, ...header } = out
  if (events.length) {
    delete header.ackThrough
    if (!header.active) delete header.active
  }
  return [
    Object.values(header).some((x) => x != null) ? json(header) : '',
    ...events.map((e) =>
      ['review_ready', 'check_error'].includes(e.kind) ? renderEvent(e, opts) : json(e),
    ),
  ]
    .filter(Boolean)
    .join('\n')
}
