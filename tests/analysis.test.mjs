import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, pythonBatch, symbols } from '../.build/analysis.mjs'
import { diagnose, caseInfo, intact, classify } from '../.build/diagnostics.mjs'
import { testResults } from '../.build/results.js'
import { collect, compare, aggregate } from '../.build/usage.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
test('static Python, TSX, Markdown and JSON analysis', () => {
  const before = 'def test_policy():\n    assert has_role()\n',
    after = 'def test_policy():\n    pass\n'
  const py = pythonBatch([before, after])
  assert.equal(py[0][0][1], 'test_policy')
  const v = analyze('test_policy.py', before, after, ...py)
  assert.equal(v.counts.removed, 1)
  assert(v.signals.some((x) => x.level === 3))
  assert(symbols('c.tsx', 'const Form=()=> <div/>').some((x) => x[1] === 'Form'))
  assert.equal(symbols('c.json', '{"a":{"b":1}}')[1][1], '/a/b')
  assert.equal(symbols('c.md', '# hi')[0][0], 'Heading')
  assert.equal(symbols('bad.ts', 'const ='), null)
})
test('individual failures, skipped and missing cases preserve identity', () => {
  const get = (s) =>
    testResults(
      'junit',
      '<testsuite><testcase classname="suite" name="case"><failure>AssertionError expected: ' +
        s +
        '\nactual: 7\nfile.py:23</failure></testcase></testsuite>',
    ).cases
  const original = get('42')
  assert.equal(original[0].location, 'file.py:23')
  assert.equal(original[0].expected, '42')
  assert(intact(classify(original, original)))
  for (const [xs, kind] of [
    [get('43'), 'CHANGED_FAILURE'],
    [[], 'DROPPED'],
    [[caseInfo('suite::case', 'skipped')], 'NEW_SKIP'],
    [[caseInfo('other', 'failed')], 'NEW_REGRESSION'],
  ]) {
    const v = classify(xs, original)
    assert(!intact(v))
    assert.equal(v[0].kind, kind)
  }
  assert.equal(classify(original)[0].kind, 'NO_BASELINE')
  assert.equal(diagnose({ tail: 'ModuleNotFoundError' }).category, 'MISSING_DEPENDENCY')
})
test('turn metrics filter responses, separate guardian and reject invalid comparisons', async (t) => {
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  t.after(() => fs.rmSync(sessions, { recursive: true, force: true }))
  const thread = randomUUID(),
    turn = randomUUID()
  const usage = {
    input_tokens: 120,
    cached_input_tokens: 100,
    output_tokens: 15,
    reasoning_output_tokens: 5,
    total_tokens: 135,
  }
  const items = [
    ['event_msg', { type: 'task_started', turn_id: turn }],
    ['turn_context', { turn_id: turn, effort: 'high' }],
    ...['x', 'x'].map((response_id) => [
      'token_usage_record',
      { response_id, thread_id: thread, turn_id: turn, model: 'm', usage },
    ]),
    [
      'event_msg',
      {
        type: 'raw_response_completed',
        response_id: 'g',
        guardian: { parent_turn_id: turn },
        token_usage: usage,
      },
    ],
    ['event_msg', { type: 'task_complete', turn_id: turn }],
  ]
  fs.writeFileSync(
    path.join(sessions, 'rollout-' + thread + '.jsonl'),
    items
      .map(([type, payload], i) =>
        JSON.stringify({ type, payload, timestamp: new Date(1000 + i).toISOString() }),
      )
      .join('\n'),
  )
  const m = await collect(thread, { sessions, turn })
  assert.equal(m.main.effective, 35)
  const left = await collect(thread, { sessions, scope: 'turn', start: 1000, end: 1001 })
  const right = await collect(thread, { sessions, scope: 'turn', start: 1003, end: 1004 })
  assert.equal(left.turnTotal.effective, 35)
  assert.equal(left.afterFinish.effective, 35)
  assert.equal(right.beforeBegin.effective, 35)
  assert.equal(right.runWindow.main.responses, 0)
  assert.equal(m.combined.effective, 70)
  assert(m.complete)
  assert.equal(aggregate([]).effective, null)
  const base = {
    thread: 'a',
    source: 's',
    mode: 'pure',
    prompt: 'p',
    checks: 'c',
    environment: 'e',
    model: 'm',
    effort: 'high',
    start: 1,
    end: 2,
    passed: true,
    complete: true,
    values: { effective: 100 },
  }
  const b = { ...base, mode: 'delegated', thread: 'b', start: 3, end: 4, values: { effective: 75 } }
  assert.equal(compare(base, b).values.effective.savedPercent, 25)
  for (const delta of [
    { start: 1 },
    { prompt: 'wrong' },
    { passed: false },
    { thread: 'a' },
    { complete: false },
  ])
    assert.equal(compare(base, { ...b, ...delta }).values.effective.savedPercent, null)
})

test('baseline compares real case identity even when passing counts stay constant', async (t) => {
  const { baseline, verify } = await import('../.build/checks.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-base-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const work = path.join(root, 'work')
  fs.mkdirSync(work)
  const code = String.raw`const fs=require("node:fs"),path=require("node:path"),file=process.argv.find(x=>x.startsWith("--junitxml=")).slice(11)
const mode=fs.readFileSync(path.join(path.dirname(file),"mode"),"utf8")
fs.writeFileSync(file,"<testsuite><testcase name=\""+(mode==="replace"?"replacement":"original")+"\"/><testcase name=\"known\"><failure>expected: "+(mode==="change"?9:1)+"</failure></testcase></testsuite>")
process.exit(1)`
  const plan = { checks: { a: { argv: [process.execPath, '-e', code, '--'], baseline: 'pytest' } } }
  const spec = { id: 'S', cwd: work, writes: [], checks: ['a'] }
  const set = (v) => fs.writeFileSync(path.join(root, 'mode'), v)
  set('initial')
  const files = await baseline(root, plan, spec)
  for (const mode of ['initial', 'change', 'replace']) {
    set(mode)
    const e = await verify(plan, spec, files, root)
    assert.equal(e.ok, mode === 'initial')
    assert(
      e.results[0].diagnosis.cases.some(
        (x) =>
          x.kind ===
          { initial: 'EXISTING_FAILURE', change: 'CHANGED_FAILURE', replace: 'DROPPED' }[mode],
      ),
    )
  }
})
test('idle SDK retirement never touches active processes', async () => {
  const { Pool } = await import('../.build/dsh/pool.mjs')
  const pool = new Pool({ maxIdle: 1 })
  const create = () => ({
    poolKey: 'k',
    leases: 1,
    born: Date.now(),
    async close() {
      this.closed = true
    },
  })
  const a = create(),
    b = create(),
    active = create()
  await pool.release(a)
  await pool.release(b)
  assert(b.closed)
  assert(!a.closed)
  a.last -= 181000
  await pool.sweep()
  assert(a.closed)
  assert(!active.closed)
})
