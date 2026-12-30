import fs from 'node:fs'
import path from 'node:path'
import { usage } from '../usage.mjs'
import { scrub } from '../cache.mjs'
import { save, need } from '../dsh/util.mjs'
import { within } from '../checks.mjs'

export async function measurement(engine, r, args = {}) {
  const options = { ...args, detail: 'full', scope: args.scope || 'turn' }
  const result = await usage(engine, r, options)
  if (r.closed && result.measurementStatus === 'FINAL' && options.scope === 'turn') {
    save(path.join(r.dir, 'usage.json'), result)
    r.finalMeasurement = true
    engine.store.save(r)
  }
  const detail = args.detail || 'summary'
  if (detail === 'full') return result
  if (detail !== 'summary') return result[detail]
  const { tools, storage, models, phases, hostRecord, quota, ...summary } = result
  return summary
}
export function report(engine, r, lang = 'en') {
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
  const combined = new Map()
  for (const event of events) {
    const { phase, kind } = event
    const label = '- ' + new Date(event.time).toISOString() + ' ' + phase + ' ' + kind + ' '
    if (kind === 'review_ready') {
      const body = event.artifactId ? engine.store.load(r.id, event.artifactId) : event
      if (!body.evidenceId) continue
      const e = engine.store.load(r.id, body.evidenceId)
      const view = e.reviewId && engine.store.load(r.id, e.reviewId)
      checks.push(label + body.evidenceId)
      for (const v of e.results) {
        const t = v.tests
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
      if (view?.refs) {
        const cwd = engine.spec(
          r,
          engine.phases(r).find((v) => v.id === phase),
        ).cwd
        for (const x of view.refs) {
          const key = cwd + '|' + x.file
          combined.set(key, {
            workspace: cwd,
            file: x.file,
            before: combined.has(key) ? combined.get(key).before : x.before,
            after: x.after,
          })
        }
      }
    } else if (kind === 'decision') {
      checks.push(label + event.decision + ' ' + scrub(event.note))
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
      if (event.decision === 'reject') issues.push(label + scrub(event.note))
    } else if (kind === 'probe') checks.push(label + event.id + ' ' + (event.ok ? 'PASS' : 'FAIL'))
    else if (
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
  const changes = [...combined.values()].filter((x) => x.before !== x.after || x.after === 'missing')
  lines.push(
    '',
    '## ' + tx('Changed files', '文件变化'),
    ...changes.map((x) => '- ' + x.file),
    '',
    tx(
      'Local counters are in usage.json. Refresh after the turn completes.',
      '本地用量见 usage.json，会话回合结束后可刷新。',
    ),
  )
  save(path.join(r.dir, 'changes.json'), changes)
  for (const [name, arr] of [
    ['verification', checks],
    ['issues', issues],
    ['report', [...lines, '', ...checks, '', ...issues]],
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
