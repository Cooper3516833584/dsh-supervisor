import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { prepare, verifySource } from '../.build/workspace/prepare.mjs'
import { inventory } from '../.build/review/units.mjs'
import { failureIdentity } from '../.build/verification/identity.mjs'
import { ordered, sourceId, runnerKey } from '../.build/review/canonical.mjs'
import { resolveRequest } from '../.build/host/context.mjs'
import { removable } from '../.build/lifecycle/states.mjs'
import { issueHistory } from '../.build/lifecycle/issues.mjs'
import { collect } from '../.build/usage.mjs'
import { execute } from '../.build/checks.mjs'
import { present } from '../.build/presentation/render.mjs'
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}
test('copy verifies the selected source, omits secrets and isolates edits', (t) => {
  const root = temp(t),
    workspace = path.join(root, 'src'),
    history = path.join(root, 'db')
  for (const f of [workspace, history, path.join(workspace, 'tests')]) fs.mkdirSync(f)
  for (const file of ['.env', 'app.ts', 'tests/ok.ts', 'cache.db'])
    fs.writeFileSync(path.join(workspace, file), 'original')
  const cfg = { workspace, prepare: { mode: 'source_copy', destinationParent: root } }
  const first = prepare(cfg, history)
  const second = prepare(
    { ...cfg, prepare: { ...cfg.prepare, mode: 'specified_copy', paths: ['tests'] } },
    history,
  )
  assert.deepEqual(Object.keys(first.files), ['app.ts', 'tests/ok.ts'])
  assert.deepEqual(Object.keys(second.files), ['tests/ok.ts'])
  fs.writeFileSync(path.join(first.workspace, 'app.ts'), 'modified')
  assert.equal(verifySource(first), 2)
  fs.writeFileSync(path.join(workspace, 'app.ts'), 'changed')
  assert.throws(() => verifySource(first), /Original source/)
  assert.equal(verifySource(second), 1)
  assert.throws(() =>
    prepare({ ...cfg, prepare: { ...cfg.prepare, destinationParent: workspace } }, history),
  )
})
test('discovery distinguishes additions, runtime, restricted and unsupported symbols', () => {
  const facts = inventory(
    'Planned: next.ts\nRuntime: cache.json\nlock.py\napi.ts::missing\n',
    { 'api.ts': [] },
    { restricted: ['lock.py'] },
  )
  assert.equal(facts.planned.length, 1)
  assert.equal(facts.runtime.length, 1)
  assert.deepEqual(
    facts.unresolved.map((x) => x.status),
    ['RESTRICTED', 'UNSUPPORTED'],
  )
})
test('ordering applies only to sets and equivalent source ranges', () => {
  const a = [
    { status: 'passed', id: 'beta' },
    { id: 'alpha', status: 'passed' },
  ]
  assert.deepEqual(ordered(a), ordered(a.toReversed()))
  assert.notDeepEqual(runnerKey([{ argv: ['a', 'b'] }]), runnerKey([{ argv: ['b', 'a'] }]))
  assert.deepEqual(
    sourceId({ file: 's', line: 5, text: 'body' }),
    sourceId({ file: 's', start: 5, end: 5, text: 'body', side: 'after' }),
  )
})
test('escaped Windows repr paths preserve actual failure identity', () => {
  const details = (dir, file) =>
    failureIdentity(
      {
        id: 'test_x::read',
        status: 'failed',
        detail: ">  load()\nE   FileNotFoundError: '" + dir + '\\docs\\' + file + "'\nmodule.py:12",
      },
      dir.replaceAll('\\\\', '\\'),
    )
  assert.equal(details('C:\\\\one', 'a.md').hash, details('D:\\two', 'a.md').hash)
  assert.notEqual(details('C:\\one', 'a.md').hash, details('C:\\one', 'b.md').hash)
})
test('ambiguous context and cancelled coverage fail closed', () => {
  const a = { id: 'a', state: 'CANCELLED', requirements: ['r'], after: [] },
    b = { ...a, id: 'b' }
  const r = { phases: { a, b }, plan: { phases: [a, b], requirements: [{ id: 'r' }] } }
  assert.equal(removable(r, a), false)
  b.state = 'ACCEPTED'
  assert.equal(removable(r, a), true)
  b.after = ['a']
  assert.equal(removable(r, a), false)
  const result = resolveRequest(
    {
      runs: new Map([
        ['A', { id: 'A' }],
        ['B', { id: 'B' }],
      ]),
    },
    'dispatch',
    {},
  )
  assert.equal(result.selection.available.length, 2)
})
test('issue resolution needs matching phase and successful check', () => {
  const row = (phase, ok, seq) => ({
    kind: 'review_ready',
    time: seq,
    seq,
    phase,
    checks: [{ key: 'suite', ok, issue: ok ? undefined : 'CHECK_TIMEOUT' }],
  })
  const rows = [row('a', false, 1), row('a', false, 2), row('b', true, 3)]
  assert.equal(issueHistory(rows)[0].status, 'OBSERVED')
  const [issue] = issueHistory([...rows, row('a', true, 4)])
  assert.deepEqual([issue.status, issue.count, issue.outcome], ['RECOVERED', 2, 'D4'])
})
test('agent replay never clips long content and prints shared evidence once', () => {
  const value = 'x'.repeat(120000) + 'end proof'
  const unit = { title: 'Example', basis: ['EV'], level: 2, focus: ['E1'] }
  const e = {
    kind: 'review_ready',
    phase: 'A',
    seq: 33,
    proof: { E1: { file: 'a', text: value } },
    units: [
      { ...unit, id: 'U1' },
      { ...unit, id: 'U2' },
    ],
  }
  const s = present({ events: [e] }, { view: 'agent', section: 'proof' })
  assert.equal(s.split(value).length, 2)
  assert.ok(s.endsWith('End D33'))
})
test('Code Mode public counters distinguish mixed results without storing contents', async (t) => {
  const sessions = temp(t),
    id = randomUUID(),
    turn = 't1'
  const events = [
    ['event_msg', { type: 'task_started', turn_id: turn }],
    [
      'response_item',
      {
        type: 'custom_tool_call',
        call_id: '1',
        input: 'tools.exec_command({});tools.mcp__dsh_supervisor__dsh_read({})',
      },
    ],
    [
      'response_item',
      { type: 'custom_tool_call_output', call_id: '1', output: [{ text: 'fixture raw result' }] },
    ],
    ['event_msg', { type: 'task_complete', turn_id: turn }],
  ]
  fs.writeFileSync(
    path.join(sessions, 'session-' + id + '.jsonl'),
    events
      .map(([type, payload], i) =>
        JSON.stringify({ type, payload, timestamp: new Date(500 + i).toISOString() }),
      )
      .join('\n'),
  )
  const m = await collect(id, { sessions, turn, runId: 'fixture' })
  assert.equal(m.publicTools.mixed.roundTrips, 1)
  assert.equal(m.publicTools.codeMode.visibleCharacters, 18)
  assert.ok(!JSON.stringify(m).includes('fixture raw result'))
})
test('pytest journal keeps the active case after a timeout', async (t) => {
  const root = temp(t)
  fs.writeFileSync(path.join(root, 'test_clock.py'), 'import time\ndef test_holds(): time.sleep(30)\n')
  const x = await execute(
    root,
    { argv: ['python', '-B', '-m', 'pytest', 'test_clock.py'], timeoutSec: 5, format: 'pytest' },
    root,
  )
  assert.equal(x.expired, true)
  assert.equal(x.progress.stage, 'call')
  assert.match(x.progress.lastCase, /test_holds/)
})
