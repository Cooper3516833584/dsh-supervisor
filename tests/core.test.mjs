import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../.build/engine.js'
import { Store, uid, page } from '../.build/storage.js'
import { testResults } from '../.build/results.js'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
process.env.DSH_PROVIDER = 'offline'
const md =
  '# Instructions\n## Goal\nTest the workflow.\n## Facts\nInspect a.js\n## Steps\nDo the following.\n### M1 Change behavior\n## Boundaries\nNo other changes.\n## Examples\nEmpty input returns zero.\n## Tests\nTest empty input.\n## Acceptance\nReturn 0.'
const plan = {
  requirements: [{ id: 'R', text: 'Zero' }],
  phases: [
    {
      id: 'A',
      writes: ['a.js'],
      targets: ['a.js'],
      requirements: ['R'],
      acceptance: ['Zero'],
      markdown: md,
      manual: 'Check actual output',
    },
  ],
}
async function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds2-'))
  const workspace = path.join(root, 'work')
  fs.mkdirSync(workspace)
  const store = new Store(path.join(root, 'data')),
    ctx = { thread: 'test', config: { workspace: { quietMs: 10 } } }
  const e = new Engine(store, ctx)
  t.after(() => {
    store.db.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  let done, frame
  e.factory = (dir, cwd, sid, fn) => ({
    questions: new Map(),
    async open() {
      frame = (type, data = {}) => fn('event', { type, data })
    },
    prompt(text, receipt) {
      receipt(uid())
      frame('turn/start', { turn: 1 })
      return new Promise((resolve) => {
        done = () => {
          frame('assistant/message', { message: { content: [{ type: 'text', text: 'Final report' }] } })
          frame('turn/end', { reason: { kind: 'completed' } })
          resolve()
        }
      })
    },
    async control() {
      return { messageId: 'steer1' }
    },
    async close() {},
  })
  const begin = {
    workspace,
    goal: 'Test',
    complexity: 'simple',
    notificationMode: 'long_wait',
    requestId: uid(),
    ...options,
  }
  const { runId } = await e.call('begin', begin)
  assert.equal((await e.call('begin', begin)).runId, runId)
  const raw = (name, a = {}) => e.call(name, { runId, requestId: uid(), phaseId: 'A', ...a })
  const settle = async () => {
    for (let i = 0; i < 1000; i++) {
      if (!e.phases(r).some((x) => ['PREPARING', 'STARTING', 'VERIFYING'].includes(x.state))) return
      await delay(10)
    }
    throw Error('Phase did not settle')
  }
  const call = async (name, a = {}) => {
    const out = await raw(name, a)
    if (['dispatch', 'discover', 'review'].includes(name)) await settle()
    return out
  }
  const submit = () => call('plan', { plan, action: 'submit' })
  const dispatch = () => call('dispatch', { expectedRevision: 1, phases: ['A'] })
  const r = e.runs.get(runId)
  const complete = async () => {
    done()
    await delay(0)
    await settle()
  }
  return {
    raw,
    settle,
    e,
    store,
    call,
    submit,
    dispatch,
    r,
    complete,
    frame: (...args) => frame(...args),
  }
}
test('inventory gate, manual verification and frozen revisions', async (t) => {
  const { call, submit, complete, r } = await setup(t, { complexity: 'complex' })
  await assert.rejects(submit(), /discovery/)
  await call('discover', { markdown: 'Read only. Identify the exact implementation and test targets.' })
  await complete()
  const a = {
    phaseId: 'DISCOVERY',
    decision: 'accept',
    note: 'Inspected',
    evidenceId: r.discovery.evidence,
  }
  await assert.rejects(call('decide', a), /independent/)
  await call('decide', { ...a, manualEvidence: 'No writes and facts confirmed.' })
  await submit()
  await call('dispatch', { expectedRevision: 1 })
  await complete()
  const bad = structuredClone(plan)
  bad.phases[0].markdown += 'extra'
  await assert.rejects(call('plan', { plan: bad }), /rewrite/)
})
test('replay 280 responses, 444 operations, 8 retries, no public text, no hidden data persisted', async (t) => {
  const { call, submit, dispatch, frame, r, complete } = await setup(t)
  await submit()
  await dispatch()
  for (let i = 0; i < 279; i++) {
    frame('step/start', { step: i })
    frame('assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'hidden-sentinel' }] },
    })
  }
  for (let i = 0; i < 444; i++)
    frame('tool/call', { name: 'read', arguments: { secret: 'hidden-sentinel' } })
  for (let i = 0; i < 8; i++) frame('llm/retry')
  await complete()
  const p = r.phases.A
  assert.deepEqual(
    [p.stats.models, p.stats.tools, p.stats.retries, p.stats.duplicates],
    [280, 444, 8, 0],
  )
  assert(p.stats.executionMs >= 0 && p.stats.verificationMs >= 0)
  assert.equal(JSON.stringify(r).includes('hidden-sentinel'), false)
  assert.equal((await call('read', { kind: 'progress' })).events.length, 0)
  const a = await call('wait')
  assert.equal(a.events[0].report, 'Final report')
  assert.equal((await call('wait', { ackThrough: a.ackThrough })).events.length, 0)
  await call('decide', {
    evidenceId: p.evidence,
    decision: 'accept',
    note: 'Correct',
    manualEvidence: 'Checked',
  })
  await call('finish', { note: 'Final integration verified' })
})
test('three accepted repair deliveries then takeover', async (t) => {
  const { call, submit, dispatch, r, complete } = await setup(t)
  await submit()
  await dispatch()
  const p = r.phases.A
  for (let i = 0; i < 4; i++) {
    await complete()
    assert.equal(p.repairs, i)
    await call('decide', { decision: 'reject', note: 'Mismatch', evidenceId: p.evidence })
    if (i < 3) await call('decide', { decision: 'repair', markdown: md })
  }
  assert.equal(p.state, 'TAKEOVER')
  await assert.rejects(call('decide', { decision: 'repair', markdown: md }))
  await call('review')
  assert.equal(p.state, 'REVIEW')
})
test('public updates, deduplication, steer receipt, pause and restart', async (t) => {
  const { call, submit, dispatch, r, e, store, frame } = await setup(t)
  await submit()
  await dispatch()
  const p = r.phases.A
  for (let i = 0; i < 2; i++) {
    frame('tool/call', {
      name: 'supervisor_progress',
      callId: '1',
      arguments: { milestone: 'M1', completed: 'Read files' },
    })
    frame('tool/result', { message: { toolCallId: '1', isError: false } })
  }
  assert.equal(p.stats.duplicates, 1)
  await call('respond', { action: 'steer', expectedTurn: 1, message: 'Correct path' })
  frame('user/message', { id: 'steer1' })
  assert.equal(p.admitted, 'steer1')
  await call('control', { action: 'pause' })
  assert.equal(p.state, 'PAUSED')
  assert.equal(p.repairs, 0)
  const restored = new Engine(store, e.ctx)
  assert.equal(restored.runs.get(r.id).phases.A.state, 'PAUSED')
  assert.equal((await call('read', { kind: 'progress' })).events.length, 1)
})
test('API retry exhaustion never consumes a repair', async (t) => {
  const { e, frame, submit, dispatch, r } = await setup(t)
  await submit()
  await dispatch()
  frame('llm/retry')
  e.slots.get(r.phases.A.sid).retrySince = Date.now() - 310000
  e.tick()
  assert.equal(r.phases.A.state, 'API_ERROR')
  assert.equal(r.phases.A.repairs, 0)
})
test('four independent lanes, fifth held; no dependency bypass', async (t) => {
  const { call, r } = await setup(t, {
    complexity: 'complex',
    discovery: 'skip',
    knownFacts: 'File paths established',
  })
  const p = structuredClone(plan)
  p.phases = [...'ABCDE'].map((id) => {
    fs.mkdirSync(path.join(r.workspace, id))
    return { ...plan.phases[0], id, cwd: id, lane: id }
  })
  await call('plan', { plan: p })
  await call('dispatch', { expectedRevision: 1, phases: [...'ABCD'] })
  assert.deepEqual((await call('status')).ready, [])
  await assert.rejects(call('dispatch', { expectedRevision: 1, phases: ['E'] }))
})
test('tool delivery is idempotent across a state change and evidence is pinned', async (t) => {
  const { call, submit, complete, r } = await setup(t)
  await submit()
  const requestId = uid()
  const go = () => call('dispatch', { expectedRevision: 1, requestId })
  const a = await go()
  await complete()
  assert.deepEqual(await go(), a)
  fs.writeFileSync(path.join(r.workspace, 'a.js'), 'modified')
  await assert.rejects(
    call('decide', {
      decision: 'accept',
      note: 'Ok',
      manualEvidence: 'Ok',
      evidenceId: r.phases.A.evidence,
    }),
    /changed/,
  )
})
test('callback acknowledgement loss is never retried blindly', async (t) => {
  const { e, r, submit, dispatch, frame } = await setup(t)
  let calls = 0
  e.callback = async () => {
    calls++
    throw Error('Lost reply')
  }
  await submit()
  await dispatch()
  r.mode = 'callback'
  frame('assistant/message', { message: { content: [{ type: 'text', text: 'Progress' }] } })
  frame('step/start', { step: 2 })
  await delay(400)
  assert.equal(r.mode, 'long_wait')
  assert.equal(calls, 1)
})
test('structured results and Unicode pages', () => {
  assert.equal(
    testResults('junit', '<testsuites><testsuite><testcase name="test_a"/></testsuite></testsuites>')
      .passed,
    1,
  )
  assert.equal(testResults('pytest', '<testsuite/>').valid, false)
  assert.equal(testResults('jest', '{"numPassedTests":4,"numFailedTests":0}').passed, 4)
  assert.equal(testResults('node', '# pass 4\n# fail 0').passed, 4)
  assert.equal(testResults('go', '{"Test":"TestA","Action":"pass"}').passed, 1)
  const msg = 'a'.repeat(5199) + '🟢 end'
  assert.equal(page(msg).text, msg)
  const a = page(msg, 0, 5200)
  assert.equal(a.text + page(msg, a.nextOffset).text, msg)
})

test('short discovery buffers routine updates and delivers progress with review', async (t) => {
  const { call, r, frame, complete } = await setup(t, { complexity: 'complex' })
  await call('discover', { markdown: 'List the exact target symbols and relevant test locations.' })
  frame('assistant/message', { message: { content: [{ type: 'text', text: 'Checking symbols' }] } })
  frame('step/start', { step: 2 })
  assert.equal((await call('wait', { timeoutSec: 0 })).events.length, 0)
  const batch = call('wait', { timeoutSec: 3 })
  await complete()
  const res = await batch
  assert.deepEqual(
    res.events.map((x) => x.kind),
    ['progress', 'review_ready'],
  )
  assert.equal(r.waits.calls, 2)
  assert.equal(r.waits.empty, 1)
  assert.equal(res.events[1].report, 'Final report')
})
test('urgent discovery issue bypasses batching', async (t) => {
  const { call, frame } = await setup(t, { complexity: 'complex' })
  await call('discover', { markdown: 'List the exact target symbols and relevant test locations.' })
  frame('tool/call', {
    name: 'supervisor_progress',
    callId: 'p',
    arguments: { milestone: 'M1', completed: 'Search', issue: 'Entry missing' },
  })
  frame('tool/result', { callId: 'p' })
  assert.equal((await call('wait', { timeoutSec: 0 })).events[0].updates[0].issue, 'Entry missing')
})
for (const limit of ['time', 'attempts', 'handoff'])
  test('pytest worker diagnosis: ' + limit, async (t) => {
    const { call, submit, r, dispatch, frame, e, complete } = await setup(t)
    await submit()
    await dispatch()
    const p = r.phases.A,
      slot = e.slots.get(p.sid)
    const ops = []
    slot.dsh.control = async (op, a) => {
      assert.equal(a.turn, 1)
      ops.push(op)
    }
    const send = (id, cmd, output) => {
      frame('tool/call', { name: 'shell', callId: id, arguments: { command: cmd } })
      frame('tool/result', {
        message: { source: { callId: id }, content: [{ type: 'text', text: output }] },
      })
    }
    const denied = String.raw`PermissionError: [WinError 5] denied C:\Temp\pytest-of-me sensitive-sentinel`
    send('a', 'echo test', denied)
    send('b', 'python -m pytest', 'PermissionError: different fixture')
    send('c', 'python -m pytest', denied + '\n1 failed')
    assert.deepEqual(ops, [])
    send('d', 'python -m pytest', denied)
    assert.deepEqual(ops, ['steer'])
    if (limit === 'handoff') {
      await complete()
      assert.equal(p.state, 'REVIEW')
      assert.deepEqual(ops, ['steer'])
    } else {
      if (limit === 'time') {
        slot.tempAt -= 61000
        e.tick()
      } else send('e', 'python -m pytest', denied)
      await delay(20)
      assert.deepEqual(ops, ['steer', 'cancel'])
      assert.equal(p.state, 'RECOVERY_REQUIRED')
      assert(!p.report)
    }
    assert.equal(p.repairs, 0)
    assert(!JSON.stringify(await call('read', { kind: 'history' })).includes('sensitive-sentinel'))
  })

test('queued scan stays responsive, can pause and never delivers after cancellation', async (t) => {
  const { e, r, submit, raw, settle } = await setup(t)
  e.ctx.config.workspace.quietMs = 1800
  await submit()
  const q = await raw('dispatch', { expectedRevision: 1 })
  assert.equal(q.dispatched[0].delivery, 'queued')
  assert.equal((await raw('status')).phases[0].state, 'PREPARING')
  const batch = await raw('wait', { timeoutSec: 0, ackThrough: 0 })
  assert.equal(batch.pending[0].state, 'PREPARING')
  const wait = raw('wait', { timeoutSec: 3 })
  assert.equal((await raw('control', { action: 'pause' })).state, 'PAUSED')
  assert.equal((await wait).active, 0)
  await delay(100)
  assert(!r.phases.A.message)
  assert.equal(e.slots.size, 0)
  await raw('control', { action: 'resume', reconciled: true, note: 'Copy finished.' })
  assert.equal(r.phases.A.state, 'READY')
  e.ctx.config.workspace.quietMs = 10
  await raw('dispatch', { expectedRevision: 1 })
  await settle()
  assert.equal(r.phases.A.state, 'RUNNING')
})
test('copy activity during preflight blocks delivery without a repair', async (t) => {
  const { r, submit, raw, settle, e } = await setup(t)
  e.ctx.config.workspace.quietMs = 500
  await submit()
  await raw('dispatch', { expectedRevision: 1 })
  for (let i = 0; i < 300 && r.phases.A.scan?.stage !== 'stability'; i++) await delay(10)
  assert.equal(r.phases.A.scan.stage, 'stability')
  fs.writeFileSync(path.join(r.workspace, 'late.py'), 'missing at launch')
  await settle()
  const res = await raw('wait', { timeoutSec: 0 })
  assert.match(res.events[0].error, /WORKSPACE_UNSTABLE/)
  assert.equal(r.phases.A.state, 'RECOVERY_REQUIRED')
  assert.equal(r.phases.A.repairs, 0)
  assert.equal(r.phases.A.message, null)
})
test('inventory performs just one post-discovery pass and keeps metadata drift visible', async (t) => {
  const { r, call, complete } = await setup(t, { complexity: 'complex' })
  fs.mkdirSync(path.join(r.workspace, 'storage'))
  const f = path.join(r.workspace, 'storage', 'media.dat')
  fs.writeFileSync(f, 'a')
  await call('discover', { markdown: 'Check only the public interfaces and list the missing files.' })
  fs.appendFileSync(f, 'b')
  await complete()
  const review = (await call('wait', { timeoutSec: 0 })).events.at(-1)
  assert.equal(review.ok, false)
  assert.equal(review.outside, 1)
  assert.equal(r.discovery.stats.scans, 2)
  assert.equal(r.discovery.stats.hashBytes, 0)
  await assert.rejects(
    call('decide', {
      phaseId: 'DISCOVERY',
      decision: 'accept',
      evidenceId: r.discovery.evidence,
      note: 'check',
      manualEvidence: 'check',
    }),
    /scope violations/,
  )
})

test('completion sleeps across public milestones, preserves oversized reports by dispatch and avoids repeat delivery', async (t) => {
  const { e, r, submit, dispatch, frame, complete, call } = await setup(t, { notificationMode: 'auto' })
  assert.equal(r.mode, 'completion')
  await submit()
  const args = { runId: r.id, expectedRevision: 1, phases: ['A'], requestId: uid(), collect: true }
  const result = e.handle('dispatch', args)
  for (let n = 0; n < 500 && r.phases.A.state !== 'RUNNING'; n++) await delay(10)
  assert(e.waiting.has(r.id))
  for (let i = 0; i < 20; i++) {
    frame('assistant/message', {
      message: { content: [{ type: 'text', text: 'Milestone ' + i + 'x'.repeat(650) }] },
    })
    frame('step/start', { step: i + 1 })
  }
  assert.equal(e.batch(r).length, 0)
  assert.equal(e.busy, false)
  await complete()
  const a = await result
  assert.equal(a.events.length, 1)
  const ev = a.events[0]
  assert.equal(ev.kind, 'review_ready')
  let offset = 0,
    txt = ''
  do {
    const page = await call('read', { kind: 'artifact', artifactId: ev.deliveryId, offset })
    txt += page.text
    offset = page.nextOffset
  } while (offset != null)
  assert.equal(JSON.parse(txt).progress.length, 20)
  assert.equal(JSON.parse(txt).report, 'Final report')
  assert.equal(r.waits, undefined)
  assert.equal(r.collections.calls, 1)
  const before = r.phases.A.sid
  await call('decide', {
    decision: 'reject',
    markdown: md,
    note: 'Wrong output',
    evidenceId: ev.evidenceId,
    ackThrough: a.ackThrough,
  })
  assert.equal(r.phases.A.sid, before)
  await complete()
  const repair = e.batch(r)[0]
  assert.equal(repair.report, 'Final report')
  assert.deepEqual(repair.progress, [])
  assert.equal(r.phases.A.repairs, 1)
  await call('review', { ackThrough: 0 })
  assert.equal(e.batch(r).at(-1).report, undefined)
})
test('independent lane phases use distinct native sessions, large repairs reset context', async (t) => {
  const { r, e, call, dispatch, complete, frame } = await setup(t, {
    complexity: 'complex',
    discovery: 'skip',
    knownFacts: 'File a.js inspected.',
  })
  const input = structuredClone(plan)
  input.phases.push({ ...plan.phases[0], id: 'B', after: ['A'] })
  await call('plan', { plan: input })
  await dispatch()
  e.ctx.config.execution = { freshRepairAfterModels: 1 }
  const a = r.phases.A,
    first = a.sid
  await complete()
  await call('decide', { decision: 'reject', evidenceId: a.evidence, note: 'Broken', markdown: md })
  assert.notEqual(first, a.sid)
  await complete()
  await call('decide', {
    decision: 'accept',
    evidenceId: a.evidence,
    note: 'Checked',
    manualEvidence: 'Checked',
    dispatch: ['B'],
  })
  assert.notEqual(r.phases.B.sid, a.sid)
  for (let i = 0; i < 400 && r.phases.B.state !== 'RUNNING'; i++) await delay(10)
  assert.equal(r.phases.B.state, 'RUNNING')
  await complete()
})
test('scope transfer inherits checks, changed files, dependencies and repair count before archive', async (t) => {
  const { r, e, call, dispatch, complete, submit } = await setup(t, {
    complexity: 'complex',
    discovery: 'skip',
    knownFacts: 'File a.js inspected.',
  })
  const input = structuredClone(plan)
  input.checks = { check: { argv: [process.execPath, '-e', 'process.exit(0)'] } }
  input.phases[0].checks = ['check']
  input.phases.push({ ...plan.phases[0], id: 'B', after: ['A'] })
  await call('plan', { action: 'submit', plan: input })
  await dispatch()
  fs.writeFileSync(path.join(r.workspace, 'a.js'), 'a')
  await complete()
  const a = r.phases.A
  const phase = { id: 'fix', writes: ['b.js'], markdown: md + '\nUpdate b.js as well.' }
  const args = {
    action: 'supersede',
    expectedRevision: 1,
    evidenceId: a.evidence,
    phase,
    note: 'Additional implementation file is required.',
  }
  await assert.rejects(call('plan', { ...args, phase: { ...phase, writes: ['**'] } }), /exact/)
  await assert.rejects(call('plan', { ...args, evidenceId: 'stale' }))
  const status = await call('plan', args)
  assert.deepEqual(status.ready, ['fix'])
  assert.equal(a.state, 'SUPERSEDED')
  await assert.rejects(call('finish', { note: 'no' }))
  await assert.rejects(call('dispatch', { expectedRevision: 2, phases: ['B'] }))
  await call('dispatch', { expectedRevision: 2, phases: ['fix'] })
  fs.writeFileSync(path.join(r.workspace, 'b.js'), 'b')
  await complete()
  const p = r.phases.fix
  const v = e.store.load(r.id, p.evidence)
  assert.deepEqual(v.changed.sort(), ['a.js', 'b.js'])
  assert.equal(v.results[0].key, 'check')
  assert.equal(p.repairs, 1)
  const accept = (phaseId) =>
    call('decide', {
      phaseId,
      decision: 'accept',
      note: 'Checked both files',
      manualEvidence: 'Reviewed',
      evidenceId: r.phases[phaseId].evidence,
    })
  await accept('fix')
  await call('dispatch', { expectedRevision: 2, phases: ['B'] })
  await complete()
  await accept('B')
  assert.equal((await call('finish', { note: 'Integrated' })).state, 'DONE')
})
test('review queues immediately and pins only safe timeout adjustments through repairs', async (t) => {
  const { r, e, call, raw, dispatch, complete, settle } = await setup(t, {
    notificationMode: 'completion',
  })
  const input = structuredClone(plan)
  input.checks = { check: { argv: [process.execPath, '-e', 'process.exit(0)'] } }
  input.phases[0].checks = ['check']
  await call('plan', { plan: input })
  await dispatch()
  await complete()
  await assert.rejects(call('review', { checks: { check: { argv: ['echo'] } } }), /Preserve/)
  const out = await raw('review', { checks: { check: { timeoutSec: 601 } } })
  assert.equal(out.state, 'VERIFYING')
  assert.equal(e.busy, false)
  await assert.rejects(raw('review'), /already/)
  await settle()
  const p = r.phases.A
  await call('decide', { decision: 'reject', evidenceId: p.evidence, markdown: md, note: 'Wrong' })
  await complete()
  assert.equal(e.store.load(r.id, p.evidence).results[0].timeoutSec, 601)
})
test('interrupted collector leaves delivery intact and can reattach once', async (t) => {
  const { e, r, submit, settle, complete, call } = await setup(t, { notificationMode: 'completion' })
  await submit()
  const c = new AbortController()
  const out = e.handle(
    'dispatch',
    { runId: r.id, requestId: uid(), collect: true, expectedRevision: 1, phases: ['A'] },
    c.signal,
  )
  await delay(30)
  c.abort()
  assert.equal((await out).active, 1)
  await settle()
  const pending = call('wait', { timeoutSec: 5 })
  await complete()
  assert.equal((await pending).events[0].kind, 'review_ready')
  assert.equal(r.phases.A.repairs, 0)
})

test('review gates, snapshots, delta repair, pin and cache expiry', async (t) => {
  const { call, r, complete, dispatch, store, frame } = await setup(t, {
    delivery: { mode: 'compact', progress: 'reference' },
  })
  const file = path.join(r.workspace, 'a.js')
  fs.writeFileSync(file, 'function original() {return 1}\n')
  const input = structuredClone(plan)
  input.checks = { unit: { argv: [process.execPath, '-e', 'process.exit(0)'] } }
  input.phases[0].checks = ['unit']
  input.phases[0].writes.push('extra.md')
  await call('plan', { action: 'submit', plan: input })
  await dispatch()
  const read = (kind, args = {}) => call('read', { kind, ...args }).then((v) => v.text)
  await assert.rejects(read('diff', { file: 'a.js' }))
  fs.writeFileSync(file, 'async function cache() {return 2}\n')
  frame('tool/call', { name: 'shell', callId: 's', arguments: { command: 'python --token=private' } })
  frame('tool/result', { callId: 's', isError: true })
  await complete()
  const p = r.phases.A
  assert.equal(p.state, 'REVIEW', p.failure)
  assert.match(await read('diff', { file: 'a.js' }), /-function original/)
  const commands = JSON.parse(await read('commands'))
  assert.equal(commands[0].exit, null)
  assert(!JSON.stringify(commands).includes('private'))
  const risks = JSON.parse(await read('risk'))
  assert.equal(risks[0].level, 2)
  assert.match(await read('risk', { riskIds: [risks[0].id] }), /function cache/)
  const a = { decision: 'accept', note: 'Independent review', evidenceId: p.evidence }
  await assert.rejects(call('decide', a), /mandatory/)
  const reviewedRisks = risks.map((v) => ({
    id: v.id,
    result: 'verified',
    evidence: 'Inspected cache return value',
  }))
  await call('decide', {
    ...a,
    decision: 'reject',
    reviewedRisks,
    defects: [
      { actual: 'docs absent', expected: 'docs', fix: 'add example', regression: 'verify example' },
    ],
  })
  fs.writeFileSync(path.join(r.workspace, 'extra.md'), '# Title\n')
  await complete()
  assert.deepEqual(JSON.parse(await read('attempt_diff')), ['extra.md'])
  assert.match(await read('run_diff', { file: 'a.js' }), /original/)
  assert(JSON.parse(await read('risk')).every((x) => x.inherited))
  await call('decide', { ...a, evidenceId: p.evidence })
  await call('finish', { note: 'Done' })
  const { storage } = await import('../.build/cache.mjs')
  const engine = { store, runs: new Map([[r.id, r]]), ctx: { config: { storage: { snapshotDays: 0 } } } }
  await call('storage', { action: 'pin', pinned: true })
  assert.equal(storage(engine, { action: 'cleanup' }).removed.count, 0)
  await call('storage', { action: 'pin', pinned: false })
  assert(storage(engine, { action: 'preview_cleanup' }).eligible.count > 0)
  assert(storage(engine, { action: 'cleanup' }).removed.count > 0)
  await assert.rejects(read('diff', { file: 'a.js' }), /expired/)
  assert.match(await read('report'), /Final report/)
  assert.match(fs.readFileSync(file, 'utf8'), /cache/)
})
test('patch actions require revision and preserve frozen checks', async (t) => {
  const { call, submit, r } = await setup(t, {
    complexity: 'complex',
    discovery: 'skip',
    knownFacts: 'Fixture',
  })
  await submit()
  await assert.rejects(call('plan', { action: 'patch_phase', phase: { manual: 'revised' } }))
  await call('plan', {
    action: 'patch_check',
    checkId: 'unit',
    check: { argv: [process.execPath, '-v'] },
    expectedRevision: 1,
  })
  await call('plan', { action: 'patch_phase', phase: { checks: ['unit'] }, expectedRevision: 2 })
  await call('plan', {
    action: 'append_phase',
    phase: { ...plan.phases[0], id: 'B', after: ['A'] },
    expectedRevision: 3,
  })
  await call('dispatch', { expectedRevision: 4, phases: ['A'] })
  await call('control', { action: 'cancel' })
  await assert.rejects(
    call('plan', {
      action: 'patch_check',
      expectedRevision: 4,
      checkId: 'unit',
      check: { argv: ['other'] },
    }),
    /rewrite/,
  )
  assert.equal(r.rev, 4)
})
test('restricted snapshot cannot expose credentials or bypass manual review', async (t) => {
  const { call, complete, dispatch, r } = await setup(t)
  const input = structuredClone(plan)
  input.phases[0].writes = ['.env']
  await call('plan', { action: 'submit', plan: input })
  await dispatch()
  fs.writeFileSync(path.join(r.workspace, '.env'), 'SECRET=fixture')
  await complete()
  await assert.rejects(call('read', { kind: 'diff', file: '.env' }), /unavailable/)
  assert.equal(JSON.parse((await call('read', { kind: 'risk' })).text)[0].level, 2)
})

test('grouped review, unbounded complete delivery, batch queries, probes and archive', async (t) => {
  const { call, r, e, dispatch, complete, frame } = await setup(t, {
    notificationMode: 'completion',
    delivery: { mode: 'full' },
  })
  const cfg = structuredClone(plan)
  cfg.phases[0].verification = {
    contracts: [
      {
        id: 'C01',
        title: 'Output contract',
        priority: 'critical',
        targets: ['compute'],
        invariants: ['Return zero'],
      },
    ],
  }
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  frame('assistant/message', {
    message: { content: [{ type: 'text', text: 'a'.repeat(65000) + 'end' }] },
  })
  frame('step/start', { step: 2 })
  const file = path.join(r.workspace, 'a.js')
  fs.writeFileSync(file, 'function compute(){ return 0 }\nmodule.exports=compute\n')
  await complete()
  const x = e.batch(r)[0]
  assert.equal(x.progress[0].text.length, 65003)
  assert.equal(x.units[0].contract, 'C01')
  const u = x.units[0]
  const queries = [
    { mode: 'source', file: 'a.js', ranges: [[1, 2]] },
    { mode: 'symbol', symbol: 'compute' },
    { mode: 'review', units: [u.id] },
  ]
  const out = await call('inspect', { queries })
  assert.match(JSON.stringify(out), /function compute/)
  const rangeId = out.results[0].value[0]
  const rangeReplay = await call('inspect', { mode: 'proof', ids: [rangeId], full: true })
  assert.equal(rangeReplay.data[rangeId].text, out.data[rangeId].text)
  const proof = await call('read', { kind: 'inspect', query: { mode: 'proof', ids: u.basis } })
  assert(proof.data[u.basis[0]].refs.length)
  await call('inspect', { mode: 'delta', confirmedIds: u.basis })
  assert(r.phases.A.ledger[u.basis[0]].confirmed)
  await assert.rejects(call('inspect', { mode: 'proof', ids: ['invalid'] }))
  await assert.rejects(call('inspect', { mode: 'source', file: '../other' }))
  assert.deepEqual(JSON.parse((await call('read', { kind: 'run_diff', phaseId: undefined })).text), [
    'a.js',
  ])
  const evidenceId = r.phases.A.evidence
  const probe = await call('review', {
    action: 'probe',
    contract: 'C01',
    evidenceId,
    verification: { kind: 'node', source: 'require("node:assert/strict").equal(require("./a.js")(),0)' },
  })
  assert.equal(probe.ok, true, probe.detail)
  const accept = {
    decision: 'accept',
    evidenceId,
    note: 'Verified',
    manualEvidence: 'Independent probe and code',
    reviews: [
      {
        units: [u.id],
        result: 'verified',
        basis: ['invalid'],
        finding: 'Confirmed zero at the export.',
      },
    ],
  }
  await assert.rejects(call('decide', accept), /reference/)
  accept.reviews[0].basis = [probe.id]
  await call('decide', accept)
  const dest = path.join(path.dirname(r.workspace), 'exported.md')
  const done = await call('finish', {
    note: 'complete',
    language: 'zh',
    issues: [{ type: 'TOOL_UNAVAILABLE', tool: 'example', detail: 'fixture' }],
    exportPath: dest,
    report: { include: ['summary', 'timeline', 'verification', 'issues', 'usage'] },
  })
  assert(done.exported.file)
  assert.match(fs.readFileSync(dest, 'utf8'), /TOOL_UNAVAILABLE/)
  assert.match(fs.readFileSync(dest, 'utf8'), /时间线/)
  for (const f of ['report.md', 'verification.md', 'issues.md', 'changes.json', 'usage.json'])
    assert(fs.existsSync(path.join(r.dir, f)))
  assert.equal((await call('usage')).measurementStatus, 'INCOMPLETE')
})
test('adaptive pytest baseline uses a fresh copy and needs acknowledgement', async (t) => {
  const { call, r, dispatch, complete, store } = await setup(t)
  fs.writeFileSync(
    path.join(r.workspace, 'test_old.py'),
    'def test_old():\n assert 1 == 2\n\ndef test_ok():\n assert True\n',
  )
  const cfg = structuredClone(plan)
  cfg.checks = { test: { format: 'pytest', argv: ['python', '-B', '-m', 'pytest', '-q'] } }
  cfg.phases[0].checks = ['test']
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  fs.writeFileSync(path.join(r.workspace, 'a.js'), 'a')
  await complete()
  const p = r.phases.A
  const ev = store.load(r.id, p.evidence)
  const d = ev.results[0].diagnosis
  assert.equal(d.cases[0].kind, 'EXISTING_FAILURE', JSON.stringify(d))
  await call('review', { action: 'baseline', evidenceId: p.evidence })
  assert.equal(p.stats.attempts.at(-1).reusedCurrent, true)
  assert.equal(store.load(r.id, p.evidence).results[0].diagnosis.cases[0].kind, 'EXISTING_FAILURE')
  const a = {
    decision: 'accept',
    evidenceId: p.evidence,
    note: 'Reviewed unchanged failure',
    manualEvidence: 'Unchanged assertion confirmed unrelated',
  }
  await assert.rejects(call('decide', a), /acknowledge/)
  await call('decide', { ...a, acknowledgedBaselineFailures: [d.cases[0].baselineId] })
  assert(!fs.readdirSync(r.dir).some((x) => x.startsWith('verify-')))
})
test('inspection refuses drift and exact source is never cut to 5200 characters', async (t) => {
  const { call, r, submit, dispatch, complete } = await setup(t)
  await submit()
  await dispatch()
  const file = path.join(r.workspace, 'a.js')
  fs.writeFileSync(file, '//' + 'x'.repeat(15000) + 'end')
  await complete()
  const view = await call('inspect', { mode: 'source', file: 'a.js' })
  assert.equal(Object.values(view.data)[0].text.length, 15005)
  fs.appendFileSync(file, 'changed')
  await assert.rejects(call('inspect', { mode: 'source', file: 'a.js' }), /drift/)
})

test('a repair in a sibling function reopens only affected contract units', async (t) => {
  const { call, r, e, dispatch, complete } = await setup(t, { notificationMode: 'completion' })
  const cfg = structuredClone(plan)
  cfg.phases[0].verification = {
    contracts: ['first', 'second'].map((name, i) => ({
      id: 'C' + i,
      title: name,
      targets: [name],
      invariants: ['Return zero'],
    })),
  }
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  const file = path.join(r.workspace, 'a.js')
  const source = (n) => 'function first() {return 0}\nfunction second() {return ' + n + '}\n'
  fs.writeFileSync(file, source(1))
  await complete()
  const ev = e.batch(r)[0]
  const a = ev.units.find((x) => x.contract === 'C0'),
    b = ev.units.find((x) => x.contract === 'C1')
  const read = await call('inspect', { mode: 'symbol', symbol: 'first' })
  await call('decide', {
    decision: 'reject',
    evidenceId: ev.evidenceId,
    note: 'second returns one',
    reviews: [
      {
        units: [a.id],
        result: 'verified',
        basis: Object.keys(read.data),
        finding: 'first returns zero without side effects',
      },
    ],
    defects: [
      {
        unitId: b.id,
        actual: 'returns 1',
        expected: 'returns 0',
        fix: 'return zero',
        regression: 'assert zero',
      },
    ],
  })
  fs.writeFileSync(file, source(0))
  await complete()
  const latest = e.batch(r).at(-1)
  assert.deepEqual(latest.inheritedUnits, [a.id])
  assert.deepEqual(
    latest.units.map((x) => x.id),
    [b.id],
  )
  await assert.rejects(
    call('decide', {
      decision: 'accept',
      evidenceId: latest.evidenceId,
      note: 'verified',
      reviews: [
        {
          units: [b.id],
          result: 'verified',
          basis: Object.keys(read.data),
          finding: 'inspected previous version',
        },
      ],
    }),
    /reference/,
  )
})
test('source delivery deduplicates repeated symbol requests and allows full replay', async (t) => {
  const { call, r, submit, dispatch, complete } = await setup(t)
  await submit()
  await dispatch()
  fs.writeFileSync(path.join(r.workspace, 'a.js'), 'function fn() {return "a"}\n')
  await complete()
  const arg = { mode: 'symbol', symbol: 'fn' }
  const a = await call('inspect', arg)
  const b = await call('inspect', arg)
  assert(Object.values(b.data)[0].alreadyDelivered)
  assert.deepEqual((await call('inspect', { ...arg, full: true })).data, a.data)
})

test('failure ID selection runs the exact pytest case in isolation', async (t) => {
  const { call, r, dispatch, complete, store } = await setup(t)
  fs.writeFileSync(
    path.join(r.workspace, 'test_old.py'),
    'def test_old():\n assert 1 == 2\n\ndef test_ok():\n assert True\n',
  )
  const cfg = structuredClone(plan)
  cfg.checks = { test: { format: 'pytest', argv: ['python', '-B', '-m', 'pytest', '-q'] } }
  cfg.phases[0].checks = ['test']
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  await complete()
  const evidenceId = r.phases.A.evidence
  const failure = store.load(r.id, evidenceId).results[0].diagnosis.cases[0]
  assert.match(failure.failureId, /^F/)
  const result = await call('review', {
    action: 'probe',
    evidenceId,
    verification: { kind: 'failed_cases', failures: [failure.failureId] },
  })
  assert.equal(result.ok, false)
  assert.deepEqual(
    result.tests.map((x) => x.id),
    [failure.id],
  )
  await assert.rejects(
    call('review', {
      action: 'probe',
      evidenceId,
      verification: { kind: 'failed_cases', failures: ['Fstale'] },
    }),
    /current failure/,
  )
})

test('short delivery supports partial queries, exact replay, incomplete acceptance and retries', async (t) => {
  const { r, e, dispatch, complete, store } = await setup(t, {
    notificationMode: 'completion',
    view: 'agent',
  })
  const cfg = structuredClone(plan)
  const p = cfg.phases[0]
  delete p.markdown
  Object.assign(p, {
    title: 'Evaluate zero',
    steps: ['Implement both functions without side effects.'],
    examples: ['first() and second() return zero'],
    verification: {
      contracts: ['first', 'second'].map((name, i) => ({
        id: 'C' + i,
        title: name,
        targets: [name],
        priority: 'critical',
        invariants: ['Return zero'],
      })),
    },
  })
  const input = { action: 'submit', plan: cfg, requestId: uid() }
  await e.handle('plan', input)
  assert.equal((await e.handle('plan', input)).revision, 1)
  assert.match(r.plan.phases[0].markdown, /### M1/)
  await dispatch()
  fs.writeFileSync(
    path.join(r.workspace, 'a.js'),
    'function first(){return 0}\nfunction second(){return 0}\n',
  )
  await complete()
  const batch = await e.handle('wait', {})
  const delivery = r.phases.A.deliveryRef
  assert.ok(batch.endsWith('End ' + delivery))
  const event = (await e.handle('read', { delivery, kind: 'delivery', view: 'full' })).events[0]
  assert.equal(event.review.units.length, 2)
  const result = await e.handle('inspect', {
    delivery,
    queries: [
      { mode: 'symbol', symbol: 'first' },
      { mode: 'symbol', symbol: 'absent' },
    ],
  })
  assert.ok(result.results[0].value.length)
  assert.equal(result.results[1].status, 'unresolved')
  const finding = 'Returns zero without side effects.'
  const [u, v] = event.units
  const group = (x) => ({ units: [x.id], evidence: x.basis, finding })
  const manual = (x) => ({ units: [x.id], source: 'a.js', finding })
  const first = await e.handle('decide', {
    delivery,
    decision: 'accept',
    verified: [group(u), group(v)],
    manual: [manual(u)],
  })
  assert.deepEqual(first.retained, [u.id])
  assert.equal(first.state, 'REVIEW_INCOMPLETE')
  assert.equal(store.getEvents(r.id).length, 1)
  const request = {
    delivery,
    decision: 'accept',
    draft: first.draft,
    verified: [group(v)],
    manual: [manual(v)],
  }
  const out = await e.handle('decide', request)
  assert.equal(out.state, 'FINAL_REVIEW')
  assert.deepEqual(await e.handle('decide', request), JSON.parse(JSON.stringify(out)))
  assert.equal(store.getEvents(r.id).length, 0)
  const archived = await e.handle('finish', {
    summary: 'Reviewed integration',
    report: { include: ['issues'] },
  })
  assert.equal(archived.state, 'DONE')
  assert.ok(fs.existsSync(path.join(archived.archive, 'issue-history.json')))
})
test('timeout retains independent evidence and repairs within the same phase', async (t) => {
  const { r, e, call, dispatch, complete, settle } = await setup(t, { notificationMode: 'completion' })
  const cfg = structuredClone(plan)
  cfg.checks = { run: { argv: [process.execPath, 'a.js'], timeoutSec: 1 } }
  cfg.phases[0].checks = ['run']
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  const file = path.join(r.workspace, 'a.js')
  fs.writeFileSync(file, 'setInterval(()=>{},1000)')
  await complete()
  const p = r.phases.A,
    sid = p.sid
  const batch = await e.handle('wait', { view: 'structured' })
  const ev = batch.events[0]
  assert.equal(ev.state, 'TIMEOUT')
  assert.ok(ev.allowedActions.includes('reject') && !ev.allowedActions.includes('accept'))
  await assert.rejects(
    e.handle('decide', { delivery: ev.delivery, decision: 'accept', note: 'Do not accept' }),
  )
  const repair = {
    delivery: ev.delivery,
    decision: 'reject',
    defects: [
      {
        actual: 'Node never exited',
        expected: 'Exit after returning zero',
        regression: 'Run a.js without timers',
      },
    ],
  }
  await e.handle('decide', repair)
  await settle()
  await e.handle('decide', repair)
  assert.equal(p.sid, sid)
  assert.equal(p.repairs, 1)
  fs.writeFileSync(file, 'process.exit(0)')
  await complete()
  assert.equal(p.state, 'REVIEW')
  assert.equal(p.stats.attempts.length, 2)
  assert.ok(p.stats.attempts[0].durationMs >= 900)
  await assert.rejects(e.handle('inspect', { delivery: ev.delivery, mode: 'delta' }), /Stale/)
  assert.equal(
    (await e.handle('read', { kind: 'delivery', delivery: ev.delivery, view: 'structured' })).events[0]
      .state,
    'TIMEOUT',
  )
})
test('workspace drift blocks approval but preserves repairable evidence and a current view', async (t) => {
  const { r, e, call, dispatch, complete } = await setup(t, { notificationMode: 'completion' })
  const cfg = structuredClone(plan)
  cfg.checks = {
    write: { argv: [process.execPath, '-e', "require('fs').writeFileSync('a.js','changed')"] },
  }
  cfg.phases[0].checks = ['write']
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  await complete()
  const ev = e.batch(r)[0]
  assert.equal(ev.state, 'CHECK_ERROR')
  assert.equal(ev.completeness, 'partial')
  assert.ok(ev.allowedActions.includes('reject'))
  assert.equal((await call('inspect', { mode: 'source', file: 'a.js' })).results.length, 1)
  await call('decide', {
    decision: 'reject',
    evidenceId: ev.evidenceId,
    note: 'Test modified workspace',
  })
  assert.equal(r.phases.A.state, 'NEEDS_FIX')
})
test('explicit scope extension retains session without consuming a repair', async (t) => {
  const { r, call, dispatch, complete, submit } = await setup(t, {
    complexity: 'complex',
    discovery: 'skip',
    knownFacts: 'Verified targets',
  })
  await submit()
  await dispatch()
  await complete()
  const a = r.phases.A
  await call('plan', {
    action: 'supersede',
    purpose: 'scope_extension',
    phase: { id: 'more', writes: ['b.js'], markdown: md + '\nAlso update b.js.' },
    note: 'Include an additional documented target.',
    expectedRevision: 1,
    evidenceId: a.evidence,
  })
  await call('dispatch', { expectedRevision: 2, phases: ['more'] })
  assert.equal(r.phases.more.sid, a.sid)
  assert.equal(r.phases.more.repairs, 0)
  await complete()
})

test('selected test evidence replays only its exact pytest case', async (t) => {
  const { r, e, call, dispatch, complete } = await setup(t, { notificationMode: 'completion' })
  fs.writeFileSync(
    path.join(r.workspace, 'test_range.py'),
    'def test_low():\n assert 1 < 2\ndef test_high():\n assert 3 > 2\n',
  )
  const cfg = structuredClone(plan)
  cfg.checks = { unit: { argv: ['python', '-B', '-m', 'pytest', '-q'], format: 'pytest' } }
  Object.assign(cfg.phases[0], {
    checks: ['unit'],
    verification: {
      contracts: [
        {
          id: 'C1',
          title: 'Order',
          targets: ['test_range.py::test_low'],
          invariants: ['Less than two'],
        },
      ],
    },
  })
  await call('plan', { action: 'submit', plan: cfg })
  await dispatch()
  await complete()
  const ev = (await e.handle('wait', { view: 'structured' })).events[0]
  const entry = ev.units.find((u) => u.contract === 'C1')
  assert.ok(entry.testEvidence)
  const result = await e.handle('review', {
    delivery: ev.delivery,
    action: 'selected_tests',
    verification: { ids: [entry.testEvidence] },
  })
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(result.tests.length, 1)
  assert.match(result.tests[0].id, /test_low/)
})
test('short acknowledgement does not consume an unrelated concurrent event', async (t) => {
  const { e, r, store, dispatch, complete, submit } = await setup(t, { notificationMode: 'completion' })
  await submit()
  await dispatch()
  await complete()
  const q = store.log(r, { id: 'B', dispatch: uid() }, 'question', { key: 'other' })
  const batch = await e.handle('wait', { view: 'structured' })
  const delivery = batch.events.find((x) => x.phase === 'A').delivery
  await e.handle('decide', {
    delivery,
    decision: 'accept',
    note: 'Verified no edits',
    manualEvidence: 'The workspace is unchanged.',
  })
  assert.deepEqual(
    store.getEvents(r.id).map((x) => x.seq),
    [q],
  )
})

test('failed repair validation preserves state and calls, structured reject starts exactly one real attempt', async (t) => {
  const { submit, dispatch, complete, settle, e, r, store } = await setup(t)
  await submit()
  await dispatch()
  await complete()
  const p = r.phases.A
  const a = {
    runId: r.id,
    phaseId: 'A',
    decision: 'reject',
    note: 'Read the recorded failure',
    evidenceId: p.evidence,
    requestId: uid(),
    defects: [
      {
        actual: 'An existing fixture uses the identifier tbd.',
        expected: 'Do not discard the input',
        fix: 'TODO',
        regression: 'Exercise an existing record.',
      },
    ],
  }
  await assert.rejects(e.handle('decide', a), /placeholder/)
  assert.equal(p.repairs, 0)
  assert.equal(p.state, 'REVIEW')
  assert.equal(r.toolMetrics.decide.failed, 1)
  a.defects[0].fix = 'Keep the valid names tbd and FIXME when reading records.'
  a.markdown = 'Extend only the existing parser and check that the original records are preserved.'
  a.requestId = uid()
  await e.handle('decide', a)
  await settle()
  assert.equal(p.repairs, 1)
  assert.match(store.load(r.id, p.briefId), /tbd and FIXME/)
  await e.handle('decide', a)
  assert.equal(p.repairs, 1)
  await complete()
})
test('focused pytest uses the registered runner, avoids workspace debris, keeps full artifact', async (t) => {
  const { call, dispatch, complete, r, store, e } = await setup(t, { view: 'agent' })
  const q = structuredClone(plan)
  q.checks = {
    suite: {
      argv: ['python', '-B', '-m', 'pytest', '-q', 'test_floor.py'],
      format: 'pytest',
      baselineMode: 'off',
    },
  }
  q.phases[0].checks = ['suite']
  const file = path.join(r.workspace, 'test_floor.py')
  fs.writeFileSync(file, 'def test_value(tmp_path):\n assert tmp_path.is_dir()\n')
  fs.writeFileSync(
    path.join(r.workspace, 'pytest.ini'),
    '[pytest]\naddopts = --basetemp=.project_test_tmp\n',
  )
  await call('plan', { action: 'submit', plan: q })
  await dispatch()
  await complete()
  const p = r.phases.A
  const probe = (paths) =>
    e.handle('review', {
      runId: r.id,
      phaseId: 'A',
      evidenceId: p.evidence,
      action: 'focused_tests',
      verification: { paths },
      view: 'agent',
    })
  await assert.rejects(probe(['../test_floor.py']), /exact snapshot/)
  const out = await probe(['test_floor.py::test_value'])
  assert(out.ok)
  assert.equal(out.passed, 1)
  assert.equal(out.tests, undefined)
  assert.equal(store.load(r.id, out.artifact).tests.length, 1)
  assert.deepEqual(fs.readdirSync(r.workspace).sort(), ['pytest.ini', 'test_floor.py'])
})
