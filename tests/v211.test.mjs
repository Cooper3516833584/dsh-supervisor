import test from 'node:test'
import assert from 'node:assert/strict'
import { correction, approve } from '../.build/review/decision.mjs'
import { reviewPaths, obligations } from '../.build/review/paths.mjs'
import { partialReview, mergeDraft } from '../.build/review/drafts.mjs'
import { errorResponse } from '../.build/mcp/compatibility.mjs'
import { graph } from '../.build/review/units.mjs'
import { pythonBatch } from '../.build/analysis.mjs'
import { behaviorIndex } from '../.build/analysis/behavior.mjs'
import { scopeBlock } from '../.build/review/receipts.mjs'
import { inventoryLines } from '../.build/presentation/render.mjs'
import { contracts } from '../.build/review/contracts.mjs'

const gaps = [
  { id: 'G1', kind: 'GUARD', site: 'a.py::one', line: 4, detail: 'store.put', linked: [] },
  { id: 'G2', kind: 'GUARD', site: 'b.py::two', line: 5, detail: 'remote.notify', linked: [] },
]
const u = {
  id: 'U',
  title: 'Update',
  contract: 'C',
  level: 3,
  roots: ['a.py::one', 'b.py::two'],
  relations: [],
  risks: [],
  behavior: { gaps },
  bundle: 'EV',
  refs: ['E1', 'E2', 'EV'],
}
const view = {
  units: [u],
  evidence: {
    E1: { file: 'a.py', line: 4, text: 'assert not rows([tbd])' },
    E2: { file: 'b.py', text: 'unrelated'.repeat(100000) },
    EV: { refs: ['E1', 'E2'], unit: 'U' },
  },
  diagnostics: [{ cases: [{ failureId: 'F1', id: 'test_state', actual: 'FIXME' }] }],
}
const store = { load: () => view, save: () => {} }
const phase = () => ({ reviewId: 'v', evidence: 'e' })
const finding = 'The caller checks before making the write.'
const review = { units: ['U'], basis: [], autoLink: true, result: 'verified', finding }
test('structured correction deduplicates selected evidence and never traverses implicit bundles', () => {
  const d = {
    unitId: 'U',
    actual: 'The helper dropped a record',
    expected: 'Preserve the payload',
    fix: 'Check one',
    regression: 'Add a regression test',
    evidence: ['E1', 'F1', 'EV'],
  }
  const result = correction(store, {}, phase(), {
    decision: 'reject',
    evidenceId: 'e',
    defects: [d, d, d],
  })
  assert.equal(result.match(/assert not rows/g).length, 1)
  assert.equal(result.match(/test_state/g).length, 1)
  assert.equal(result.match(/### Defect/g).length, 3)
  assert(!result.includes('unrelated'))
  assert.throws(
    () =>
      correction(store, {}, phase(), {
        decision: 'reject',
        evidenceId: 'e',
        defects: [{ ...d, evidence: ['P_unknown'] }],
      }),
    /Unknown defect/,
  )
})
test('supersede conflict gives a precise non-dispatch correction', () => {
  const result = errorResponse(Error('Conflicting supersede fields: inherit and phase'))
  assert.equal(result.dispatched, false)
  assert.deepEqual(result.error.remove, ['phase'])
})
test('one source cannot clear distinct behaviors and a draft retains the other coverage', () => {
  const p = phase()
  const groups = obligations(u)
  const manual = groups.map((b, i) => ({
    units: ['U'],
    source: i ? 'b.py:5' : 'a.py:4',
    groups: [b.id],
    finding,
  }))
  const a = { decision: 'accept', reviews: [review], manual: [manual[0]] }
  assert.throws(() => approve(store, {}, p, a), /behavior gaps/)
  for (const source of ['a.py:7', 'a.py', 'a.py::other']) {
    assert.throws(
      () => approve(store, {}, p, { ...a, manual: [{ ...manual[0], source }, manual[1]] }),
      /gaps|related source/,
    )
  }
  const draft = partialReview(store, {}, p, a, Error())
  assert.deepEqual(draft.missing[0].groups, [groups[1].id])
  const fixed = mergeDraft(p, { draft: draft.draft, decision: 'accept', manual: [manual[1]] })
  assert.equal(approve(store, {}, p, fixed).U.coverage.length, 2)
  assert.throws(
    () => approve(store, {}, p, { ...a, manual: [{ ...manual[0], groups: groups.map((b) => b.id) }] }),
    /gaps/,
  )
})
test('path index does not read code until requested and restricts sites to the selected group', () => {
  const b = obligations(u)[1]
  const rows = reviewPaths([u], { ids: [b.id] })
  assert.equal(rows[0].groups.length, 1)
  const data = []
  reviewPaths(
    [u],
    { ids: [b.id], include: ['source'] },
    (_, v) => data.push(v),
    () => Array(5).fill('notify()'),
    (x) => x,
  )
  assert.deepEqual(data, [{ file: 'b.py', line: 5, end: 5, text: 'notify()' }])
})
test('unguarded async sibling is identified across modules for a custom operation', () => {
  const [a, b] = pythonBatch([
    'async def normal(x):\n if access_allowed(x) and policy_allowed(x):\n  await relay.process(x)',
    'async def secondary(x):\n if access_allowed(x):\n  await relay.process(x)',
  ])
  const g = graph({ 'one.py': a, 'two.py': b })
  const result = behaviorIndex(g)(
    ['one.py::normal'],
    { invariants: [] },
    [],
    [],
    () => [],
    () => true,
  )
  assert(
    result.gaps.some(
      (x) =>
        x.kind === 'ALTERNATE_EFFECT_UNRESOLVED' &&
        x.site === 'two.py::secondary' &&
        x.detail === 'relay.process',
    ),
  )
})
test('effect bindings are validated and map individual obligations to named endpoints', () => {
  const c = {
    id: 'C',
    title: 'Disabled callbacks',
    targets: ['x.py'],
    invariants: ['Do not dispatch'],
    forbiddenEffects: ['Keep queue empty'],
    effectBindings: [{ requirement: 'Keep queue empty', endpoints: ['relay.send', 'relay.publish'] }],
  }
  const spec = { verification: { contracts: [c] }, markdown: '' }
  contracts({}, spec)
  const [a] = pythonBatch(['def route(x):\n relay.publish(x)\n relay.send(x)'])
  const result = behaviorIndex(graph({ 'x.py': a }))(
    ['x.py::route'],
    c,
    [],
    [],
    () => [],
    () => true,
  )
  assert.deepEqual(
    result.gaps
      .filter((x) => x.kind === 'NEGATIVE_ASSERTION_UNRESOLVED')
      .map((x) => x.detail)
      .sort(),
    ['relay.publish', 'relay.send'],
  )
  c.effectBindings[0].requirement = 'Unknown'
  assert.throws(() => contracts({}, spec), /effectBindings/)
})
test('out-of-scope files block compact unit review without being hidden', () => {
  const e = {
    units: [u],
    proof: view.evidence,
    outsidePaths: ['data/out'],
    edits: [
      ['M', 'data/out'],
      ['M', 'a.py'],
    ],
  }
  const archived = structuredClone(e)
  assert(scopeBlock(e))
  assert.deepEqual(e.outsidePaths, ['data/out'])
  assert.deepEqual(e.units, [])
  assert.equal(archived.units.length, 1)
  assert.equal(archived.proof.E2.text.length, 900000)
})
test('supporting inventory can be recovered and alerts remain inline', () => {
  const data = {
    headings: { F1: '## Tests' },
    planning: [
      ['F1', 'reported', 'routine files'],
      ['F2', 'reported', 'missing assertions'],
    ],
  }
  const compact = inventoryLines(data, true).join('\n')
  assert.match(compact, /missing assertions/)
  assert.match(compact, /ids F1/)
  assert(!compact.includes('routine files'))
  assert(inventoryLines(data, false).join('\n').includes('routine files'))
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { onCompletion } from '../.build/usage.mjs'
test('finalization observes only a new completed host event in the bound thread', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-')),
    thread = randomUUID()
  const file = path.join(root, 'rollout-' + thread + '.jsonl')
  const last = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n'
  fs.writeFileSync(file, last)
  let called = 0,
    resolve
  const seen = new Promise((r) => {
    resolve = r
  })
  const stop = onCompletion(
    thread,
    () => {
      called++
      resolve()
    },
    root,
  )
  let timer
  t.after(() => {
    clearTimeout(timer)
    stop()
    fs.rmSync(root, { recursive: true, force: true })
  })
  fs.appendFileSync(
    file,
    JSON.stringify({ type: 'response_item', payload: { type: 'task_complete' } }) +
      '\n' +
      last.slice(0, 9),
  )
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(called, 0)
  fs.appendFileSync(file, last.slice(9))
  await Promise.race([
    seen,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('No refresh')), 5000)
    }),
  ])
  assert.equal(called, 1)
})
