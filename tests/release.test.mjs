import test from 'node:test'
import assert from 'node:assert/strict'
import { pythonBatch, symbols } from '../.build/analysis.mjs'
import { graph, inventory } from '../.build/review/units.mjs'
import { dependencyIndex } from '../.build/review/fingerprints.mjs'
import { publicView } from '../.build/review/packet.mjs'
import { pytestRunner, preflight } from '../.build/verification/command.mjs'
import { failureDetail } from '../.build/verification/diagnose.mjs'
import { validateShape, normalize, errorResponse } from '../.build/mcp/compatibility.mjs'
import { netChanges } from '../.build/persistence/changes.mjs'
import { tools } from '../.build/tools.js'
import { storeObject, loadObject } from '../.build/persistence/objects.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

test('all 16 schemas convert and legacy tuples normalize recursively without mutation', () => {
  assert.equal(tools.length, 16)
  for (const tool of tools) validateShape(tool.inputSchema)
  assert.throws(() => validateShape({ type: 'array', items: [{}, {}] }))
  const args = { runId: 'r', phaseId: 'a', queries: [{ mode: 'source', ranges: [[2, 7]] }] }
  const x = tools.find((t) => t.name === 'dsh_inspect').schema.parse(normalize('dsh_inspect', args))
  assert.deepEqual(x.queries[0].ranges, [{ start: 2, end: 7 }])
  assert.deepEqual(normalize('dsh_read', { query: args }).query, x)
  assert(Array.isArray(args.queries[0].ranges[0]))
  assert.equal(errorResponse(new Error('Unsupported test format at checks.a')).error.field, 'checks.a')
})
test('pytest preflight preserves launchers and interpreter flags and refuses custom selection', () => {
  for (const prefix of [
    ['py', '-3.12', '-B', '-m', 'pytest'],
    ['python3', '-u', '-X', 'utf8', '-B', '-m', 'pytest'],
    ['pytest.exe'],
  ]) {
    const c = { argv: [...prefix, '-q', 'tests'] }
    assert.deepEqual(pytestRunner(c, ['test_x.py::test_one']).argv, [
      ...prefix,
      '-q',
      'test_x.py::test_one',
    ])
  }
  const fail = preflight({
    checks: { x: { format: 'pytest', argv: ['python', '-m', 'pytest', '-k', 'a'] } },
  })
  assert.equal(fail[0].code, 'BASELINE_UNAVAILABLE')
})
test('diagnose the marked assertion without borrowing earlier operands', () => {
  const d = failureDetail(
    ' assert unrelated == "old"\n&gt;  assert "cat" in data["body"]\nE   assert "cat" in "dog"\ntest_a.py:9: AssertionError',
  )
  assert.deepEqual(
    [d.assertion, d.expected, d.actual, d.location],
    ['assert "cat" in data["body"]', '"cat"', '"dog"', 'test_a.py:9'],
  )
  const other = failureDetail(
    ' assert x == 4\n>   mock.assert_called_once()\nE AssertionError: Expected call once',
  )
  assert.equal(other.actual, null)
  assert.match(other.assertion, /mock/)
})
test('Python resolves import aliases and typed base methods without expanding generic receivers', () => {
  const [api, main] = pythonBatch([
    'class Base:\n def send(self): pass\nclass Child(Base): pass\ndef get(): pass\ndef warning(): pass\ndef valid(): pass',
    'from api import Child, valid as check\ndef run(a:Child, req):\n check()\n a.send()\n req.get()\n req.warning()\n',
  ])
  const g = graph({ 'api.py': api, 'main.py': main })
  assert.deepEqual(g.forward.get('main.py::run').sort(), ['api.py::Base.send', 'api.py::valid'])
  assert(!g.edges.some((x) => x.to.endsWith('::get')))
  assert.equal(g.uncertain.get('main.py::run').length, 2)
  assert.equal(g.nodes.get('main.py::run').find((x) => x.name === 'a.send').effectType, 'MESSAGE_SEND')
})
test('TS imports resolve and computed dispatch remains uncertain', () => {
  const g = graph({
    'a.ts': symbols('a.ts', 'export function run() {}'),
    'b.ts': symbols(
      'b.ts',
      "import {run as send} from './a'; function main(x:any,k:string){send(); x[k]()}",
    ),
  })
  assert(g.edges.some((x) => x.to === 'a.ts::run'))
  assert(g.uncertain.get('b.ts::main')?.length)
})
test('one unrelated parser gap or comment movement does not invalidate a reviewed function', () => {
  const versions = pythonBatch([
    'def f():\n return 1',
    '# comment\ndef f():\n return 1',
    'def f():\n return 2',
  ])
  function evaluate(i, prior, gaps = ['unrelated.py']) {
    const entries = { 'a.py': versions[i] }
    const run = dependencyIndex(graph(entries), { entries, unavailable: gaps }, { 'a.py': String(i) })
    return run(
      ['a.py::f'],
      { level: 2, risks: [], gaps: [] },
      [],
      [],
      [],
      prior,
      { results: [], outside: [], coverage: { uncovered: [] } },
      {},
    )
  }
  const a = evaluate(0)
  assert(evaluate(1, a).inherited)
  assert(!evaluate(2, a).inherited)
  assert(!evaluate(1, a, ['a.py']).inherited)
})
test('inventory uses unique aliases only and keeps examples and constants', () => {
  const entries = {
    'cfg/app.json.example': [],
    'pkg/m.py': pythonBatch(['FLAG = True'])[0],
    'x/a.py': [],
    'y/a.py': [],
  }
  const v = inventory('app.json.example pkg/m.py::FLAG a.py a.py', entries)
  assert.equal(v.matched, 2)
  assert.equal(v.unresolved[0].status, 'AMBIGUOUS')
  assert.equal(v.references, 3)
})
test('file history separates restored files, temporary writes and final scope', () => {
  const data = { a: { keep: '1', edit: '2' }, b: { keep: '1', edit: '3' }, v: { snapshotId: 'b' } }
  const h = netChanges(
    {
      store: { load: (_, k) => data[k] },
      phases: () => [{ id: 'A', baseline: 'a' }],
      spec: () => ({ cwd: 'dir' }),
    },
    {},
    [
      {
        kind: 'review_ready',
        phase: 'A',
        reviewId: 'v',
        files: ['keep', 'edit', 'temp'],
        outsidePaths: ['temp'],
      },
    ],
  )
  assert.deepEqual(
    [h.restored, h.temporary, h.changes, h.outsideScopeEvents].map((x) => x.map((y) => y.file)),
    [['keep'], ['temp'], ['edit'], ['temp']],
  )
})
test('shared graph, compressed objects and integrity checks', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obj26-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const edge = { from: 'a', to: 'b' }
  const v = {
    units: [{ relations: [edge] }, { relations: [edge] }],
    relations: [edge],
    evidence: {},
    unknowns: {},
  }
  const file = storeObject(dir, 'review', v)
  assert.equal(storeObject(dir, 'review', v), file)
  assert.deepEqual(loadObject(file), v)
  fs.writeFileSync(file, 'bad')
  assert.throws(() => loadObject(file))
})
test('semantic delivery preserves arbitrarily long warnings', () => {
  const report = '## Completed milestones\n' + 'x'.repeat(200000) + ' unresolved risk\n'
  assert.equal(publicView(report, false), report)
})

test('fixtures and related test edits invalidate results while adding an unrelated plain case does not', () => {
  const src =
    'import pytest\nfrom lib import f\n@pytest.fixture\ndef data():\n return 1\ndef test_a(data):\n assert f()==data\n'
  const [lib, ...versions] = pythonBatch([
    'def f(): return 1',
    src,
    src + '\ndef test_other(): assert True',
    src.replace('return 1', 'return 2'),
    src.replace('==data', '!=data'),
  ])
  function evaluate(i, prior) {
    const entries = { 'lib.py': lib, 'test_lib.py': versions[i] }
    const run = dependencyIndex(
      graph(entries),
      { entries, unavailable: [] },
      { 'lib.py': 'lib', 'test_lib.py': String(i) },
    )
    return run(
      ['lib.py::f'],
      { level: 2, risks: [], gaps: [] },
      [],
      [],
      [],
      prior,
      { results: [], outside: [], coverage: { uncovered: [] } },
      {},
    )
  }
  const a = evaluate(0)
  assert(evaluate(1, a).inherited)
  assert(evaluate(2, a).reasons.includes('TEST_CHANGED'))
  assert(evaluate(3, a).reasons.includes('TEST_CHANGED'))
})
