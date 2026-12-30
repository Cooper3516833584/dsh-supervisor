import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, symbols, pythonBatch } from '../.build/analysis.mjs'
import { contracts } from '../.build/review/contracts.mjs'
import { graph, inventory } from '../.build/review/units.mjs'
import { observe } from '../.build/dsh/tools.mjs'
import { acceptance } from '../.build/verification/replay.mjs'

test('only executable test bypasses signal a skip', () => {
  const text = 'def test_a():\n    # only skipped\n    assert "only" != "skipped"\n'
  const changed = text + '    pytest.skip("offline")\n'
  const [a, b] = pythonBatch([text, changed])
  assert(!analyze('test_a.py', '', text, [], a).signals.some((x) => x.reason.includes('bypass')))
  assert(analyze('test_a.py', text, changed, a, b).signals.some((x) => x.reason.includes('bypass')))
  assert(analyze('x.test.ts', '', 'it.only("x",()=>{})').signals.some((x) => x.level === 3))
  assert(!analyze('x.test.ts', '', '// it.only("bad")\nconst s="skip"').signals.length)
})
test('configuration examples and unsupported YAML', () => {
  assert.equal(symbols('c.json.example', '{"foo":true}')[0][1], '/foo')
  assert.equal(symbols('c.yaml', 'foo:\n  abc: 1')[1][1], '/foo/abc')
  assert.equal(symbols('c.yaml', 'foo: !custom value'), null)
})
test('resolve Python calls, flow, imports and inventory references', () => {
  const [a, b] = pythonBatch([
    'from data import send\ndef start(x):\n if x: send(x)',
    'def send(x):\n print(x)',
  ])
  const entries = { 'app.py': a, 'data.py': b }
  const g = graph(entries)
  assert.deepEqual(g.reach(['app.py::start'], 'down', 2), ['app.py::start', 'data.py::send'])
  assert(g.nodes.get('app.py::start').some((x) => x.kind === 'Guard'))
  assert(g.nodes.get('app.py::start').some((x) => x.effect))
  assert.equal(inventory('app.py::start data.py::unknown', entries).matched, 1)
})
test('Markdown contracts and duplicate validation', () => {
  const p = {
    requirements: ['R'],
    markdown:
      '## Acceptance\n### C01 Title [critical]\n- Existing behavior\nTargets:\n- start\nScenarios:\n- Run start\n',
  }
  const v = contracts({}, p)
  assert.equal(v[0].targets[0], 'start')
  assert.throws(() => contracts({}, { ...p, verification: { contracts: v } }), /unique/)
})
test('classify pwsh, patch and todo tools independently', () => {
  const slot = { p: {} }
  for (const [name, callId, args] of [
    ['pwsh', 1, { command: 'python -m pytest' }],
    ['apply_patch', 2, { input: '*** Update File: a.py\n*** Add File: b.py\n' }],
    ['todo_write', 3, {}],
  ]) {
    observe(slot, 'tool/call', { name, callId, arguments: args })
    observe(slot, 'tool/result', { result: { exit_code: 1 } }, callId)
  }
  assert.deepEqual(slot.p.operations, { shell: 1, writes: 1, planning: 1 })
  assert.deepEqual(slot.p.commands[1].paths, ['a.py', 'b.py'])
  assert.equal(slot.p.commands[0].exit, 1)
})
test('baseline acknowledgement cannot hide scope and selection errors', () => {
  const a = { manualEvidence: 'Reproduced', acknowledgedBaselineFailures: ['BF'] }
  const e = {
    outside: [],
    results: [
      {
        code: 1,
        matched: true,
        tests: { passed: 4, failed: 1 },
        diagnosis: { cases: [{ kind: 'EXISTING_FAILURE', reproduced: true, baselineId: 'BF' }] },
      },
    ],
  }
  assert(acceptance(e, a))
  assert(!acceptance(e, a, { requireAllPassed: true }))
  assert(!acceptance({ ...e, outside: ['extra'] }, a))
  e.results[0].diagnosis.cases.push({ kind: 'DROPPED' })
  assert(!acceptance(e, a))
})
