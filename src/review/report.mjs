import { issueHistory } from '../lifecycle/issues.mjs'
import { netChanges } from '../persistence/changes.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { usage } from '../usage.mjs'
import { scrub } from '../cache.mjs'
import { save, need } from '../dsh/util.mjs'
import { within } from '../checks.mjs'

export async function measurement(engine, r, args = {}) {
  const options = { ...args, detail: 'full', scope: args.scope || 'turn' }
  const result = await usage(engine, r, options)
  if (options.scope === 'task' && result.measurementStatus === 'FINAL') {
    save(path.join(r.dir, 'task-usage.json'), result)
    if (r.closed && !r.finalMeasurement && !args.refreshing)
      await measurement(engine, r, { scope: 'turn', detail: 'full', refreshing: true })
  }
  if (r.closed && result.measurementStatus === 'FINAL' && options.scope === 'turn') {
    save(path.join(r.dir, 'usage.json'), result)
    if (r.taskId && !args.refreshing)
      await measurement(engine, r, { detail: 'full', scope: 'task', refreshing: true })
    r.finalMeasurement = true
    engine.store.save(r)
  }
  const detail = args.detail || 'summary'
  if (detail === 'full') return result
  if (detail !== 'summary') return result[detail]
  const { tools, storage, models, phases, hostRecord, quota, ...summary } = result
  return summary
}
export function report(engine, r, lang = 'en', include) {
  const zh = lang === 'zh'
  const tx = (a, b) => (zh ? b : a)
  const events = engine.store.getEvents(r.id, false, 0, '', '', -1)
  const lines = [
    '# ' + tx('Supervisor run', '任务记录') + ' ' + r.id,
    '',
    scrub(r.goal),
    r.provider + ' / ' + r.model,
    new Date(r.created).toISOString() + ' → ' + new Date(r.closed).toISOString(),
  ]
  const checks = ['# ' + tx('Verification', '验收记录')],
    issues = ['# ' + tx('Issues and repairs', '问题与返修')]

  const timeline = ['# ' + tx('Timeline', '时间线')],
    repairs = ['# ' + tx('Repairs', '返修')],
    limits = ['# ' + tx('Limitations', '已知限制')]
  for (const event of events) {
    const { phase, kind } = event
    const label = '- ' + new Date(event.time).toISOString() + ' ' + phase + ' ' + kind + ' '
    if (
      [
        'starting',
        'review_ready',
        'decision',
        'checkpoint',
        'superseded',
        'probe',
        'interrupted',
        'finished',
      ].includes(kind)
    )
      timeline.push(label + (event.decision || event.action || event.state || ''))
    if (kind === 'superseded' || event.decision === 'reject')
      repairs.push(label + scrub(event.reason || event.note || ''))
    if (kind === 'review_ready') {
      const body = event.artifactId ? engine.store.load(r.id, event.artifactId) : event
      if (!body.evidenceId) continue
      const e = engine.store.load(r.id, body.evidenceId)

      checks.push(label + body.evidenceId)
      if (body.analysisGaps?.length || body.analysisError)
        limits.push(
          label +
            'ANALYSIS_UNAVAILABLE ' +
            scrub([body.analysisError, ...(body.analysisGaps || [])].filter(Boolean).join(' ')),
        )
      const gaps = new Map((body.units || []).flatMap((u) => (u.gaps || []).map((g) => [g.id, g])))
      if (gaps.size) checks.push(label + 'Behavior candidates ' + [...gaps.keys()].join(', '))
      if (body.manual) limits.push(label + tx('Manual verification required', '需要人工核实'))
      if (body.inventory?.unresolved?.length)
        issues.push(label + 'INVENTORY_MISMATCH ' + body.inventory.unresolved.length)
      for (const row of body.replayedProbes || [])
        if (!row.ok) issues.push(label + 'PROBE_FAILED ' + row.prior + ' ' + (row.error || ''))
      if (body.inheritedUnits?.length)
        checks.push('  - ' + tx('Inherited', '继承') + ' ' + body.inheritedUnits.join(', '))
      for (const v of e.results) {
        const t = v.tests
        if (v.diagnosis?.baseline) issues.push(label + v.diagnosis.baseline)
        checks.push(
          '  - ' +
            v.key +
            ' ' +
            (v.ok && !t?.failed ? 'PASS' : 'FAIL') +
            (t
              ? ' ' +
                t.passed +
                ' passed, ' +
                t.failed +
                ' failed, ' +
                t.errors +
                ' errors, ' +
                t.skipped +
                ' skipped'
              : ''),
        )
        for (const x of v.diagnosis?.cases || [])
          if (x.status !== 'skipped')
            issues.push(
              label + [x.kind, x.id, x.location, x.exception, x.baselineId].filter(Boolean).join(' '),
            )
        if (!v.ok) issues.push(label + v.key + ' ' + (v.issue || 'failure'))
      }
      if (e.outside.length) issues.push(label + 'scope ' + e.outside.join(', '))
    } else if (kind === 'decision' || kind === 'checkpoint') {
      for (const defect of event.defects || [])
        repairs.push(
          label +
            scrub(
              [defect.unitId, defect.actual, defect.expected, defect.regression]
                .filter(Boolean)
                .join(' · '),
            ),
        )
      checks.push(
        kind === 'checkpoint' ? label + 'CHECKPOINT' : label + event.decision + ' ' + scrub(event.note),
      )
      for (const group of event.reviews || [])
        checks.push(
          '  - ' +
            group.units.join(', ') +
            ' · ' +
            scrub(group.finding) +
            ' [' +
            group.basis.join(', ') +
            ']',
        )
      if (event.manualEvidence) checks.push('  - ' + scrub(event.manualEvidence))
      for (const d of event.defects || [])
        issues.push(
          label +
            scrub(
              [d.unitId || d.riskId, d.actual, d.expected, d.fix, d.regression]
                .filter(Boolean)
                .join(' · '),
            ),
        )
      if (event.baseline?.length) checks.push('  - Acknowledged ' + event.baseline.join(', '))
      if (event.decision === 'reject') issues.push(label + 'REPAIR_REQUIRED ' + scrub(event.note))
    } else if (kind === 'probe') {
      checks.push(label + event.id + ' ' + (event.ok ? 'PASS' : 'FAIL'))
      if (event.ok && event.replacesProbe) checks.push(label + 'REPLACED ' + event.replacesProbe)
      if (!event.ok) issues.push(label + 'PROBE_FAILED ' + event.id)
    } else if (
      [
        'check_error',
        'retry',
        'recovery_required',
        'degraded',
        'interrupted',
        'superseded',
        'stalled',
        'question',
        'answered',
        'answer',
        'api_error',
        'workspace_drift',
      ].includes(kind)
    )
      issues.push(
        label +
          scrub(
            event.error || event.reason || event.message || event.id || event.key || event.state || '',
          ),
      )
    else if (kind === 'finished') lines.push('', scrub(event.note))
  }
  for (const p of engine.phases(r))
    lines.push(
      '- ' +
        p.id +
        ' ' +
        p.state +
        ' · ' +
        (p.stats.executionMs || 0) +
        ' ms · ' +
        p.repairs +
        tx(' cumulative repairs', ' 次累计返修') +
        ' · ' +
        (p.stats.tokens?.totalTokens ?? '?') +
        ' DSH tokens',
    )
  const { changes, ...history } = netChanges(engine, r, events)
  save(path.join(r.dir, 'change-history.json'), history)
  for (const issue of r.hostIssues || [])
    issues.push('- ' + scrub([issue.type, issue.tool, issue.detail].filter(Boolean).join(' · ')))
  if (history.outsideScopeEvents.length)
    issues.push(
      '- ' +
        tx('Outside scope during execution', '执行中曾超出范围的文件') +
        ' ' +
        history.outsideScopeEvents.length,
    )
  issues.push(
    '- ' +
      tx('Restored files', '已恢复文件') +
      ' ' +
      history.restored.length +
      ' · ' +
      tx('Temporary files', '临时文件') +
      ' ' +
      history.temporary.length,
  )

  const grouped = issueHistory(events, r.hostIssues)
  for (const previous of engine.runs.values())
    if (previous !== r && r.taskId && r.taskId === previous.taskId) {
      const prior = engine.store.getEvents(previous.id, false, 0, '', '', -1)
      for (const item of issueHistory(prior, previous.hostIssues))
        grouped.push({ ...item, id: previous.id + '/' + item.id, run: previous.id })
      if (previous.cancelledAt) issues.push('- ' + previous.id + ' CANCELLED')
    }
  save(path.join(r.dir, 'issue-history.json'), {
    grouped,
    taskId: r.taskId || r.id,
    events: issues.slice(1),
    host: r.hostIssues || [],
  })
  const compact = [
    issues[0],
    ...grouped.map(
      (x) =>
        '- ' +
        [
          x.id,
          x.category,
          x.phase,
          x.code,
          x.target,
          x.status,
          '×' + x.count,
          x.detail,
          x.impact,
          x.evidence?.join(', '),
          x.outcome,
        ]
          .filter(Boolean)
          .join(' · '),
    ),
    ...new Set(issues.slice(1).filter((x) => !/^-\s+\d{4}-/.test(x))),
    ...new Set(limits),
  ]
  issues.push(...limits)
  const sectionsByName = {
    summary: lines,
    timeline,
    issues: compact,
    repairs,
    limitations: limits,
    verification: checks,
    changes: [
      '# ' + tx('Changed files', '文件变化'),
      ...changes.map((x) => '- ' + x.action + ' ' + x.file),
    ],
    usage: [
      '# ' + tx('Usage at finish', '结束时用量'),
      tx('DSH tokens reported', 'DSH 已上报 Token') +
        ' ' +
        engine.phases(r).reduce((n, p) => n + (p.stats.tokens?.totalTokens || 0), 0),
      tx(
        'Provisional host counters are in usage.json. Refresh after the turn completes.',
        '宿主用量暂存于 usage.json，回合结束后可刷新。',
      ),
    ],
  }
  const sections = (
    include || ['summary', 'timeline', 'changes', 'verification', 'issues', 'usage']
  ).flatMap((k) => [...sectionsByName[k], ''])
  save(path.join(r.dir, 'changes.json'), changes)
  for (const [name, arr] of [
    ['verification', checks],
    ['issues', issues],
    ['report', sections],
  ])
    fs.writeFileSync(path.join(r.dir, name + '.md'), arr.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
  return changes.length
}
export function exportReport(r, file) {
  need(
    r.closed && path.isAbsolute(file) && file.toLowerCase().endsWith('.md'),
    'Specify an absolute new Markdown file after finish',
  )
  const dir = fs.realpathSync(path.dirname(file))
  need(
    !r.roots.some((w) => within(w, dir)) && !within(path.dirname(r.dir), dir),
    'Keep exports outside the project and supervisor history',
  )
  const dest = path.join(dir, path.basename(file))
  fs.copyFileSync(path.join(r.dir, 'report.md'), dest, fs.constants.COPYFILE_EXCL)
  return { file: dest }
}
