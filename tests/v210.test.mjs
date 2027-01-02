import test from 'node:test'
import assert from 'node:assert/strict'
import { approve } from '../.build/review/decision.mjs'
import { partialReview } from '../.build/review/drafts.mjs'
import { proofIndex } from '../.build/review/index.mjs'
import { present, receipt } from '../.build/presentation/render.mjs'
import { negativeAssertion } from '../.build/analysis/behavior.mjs'
import { expandTargets, validateTargets } from '../.build/review/contracts.mjs'
import { compile } from '../.build/planning/compiler.mjs'

const finding = 'The normalized identifier reaches the indexed lookup.'
const unit = (n) => ({
  id: 'U' + n,
  level: 3,
  refs: ['E' + n, 'T' + n, 'EV' + n],
  bundle: 'EV' + n,
  risks: [],
  contract: 'C' + n,
  roots: ['lib/' + n + '.js::read'],
  relations: [],
  status: 'TESTED',
  cases: [{ key: 'spec', id: 'normalize', status: 'passed' }],
})
const review = {
  units: [unit(1), unit(2)],
  evidence: {
    E1: { text: 'x'.repeat(100000), line: 10, end: 11, file: 'lib/1.js' },
    T1: { cases: [['normalize', 'passed']] },
    EV1: { refs: ['E1', 'T1'] },
  },
}
const phase = () => ({ reviewId: 'r', evidence: 'e', ledger: {}, probes: [] })
const group = (basis = []) => ({
  units: ['U1'],
  finding,
  result: 'verified',
  autoLink: !basis.length,
  basis,
})
const args = (basis, source = 'lib/1.js:10') => ({
  delivery: 'D1',
  decision: 'reject',
  reviews: [group(basis)],
  manual: source ? [{ units: ['U1'], finding, source }] : undefined,
})
const decide = (p, a, v = review) => approve({}, {}, p, a, v)

test('indexes return locations without content or ledger changes and expose test deltas', () => {
  const u = { ...unit(1), reasons: ['TEST_CHANGED'], testSources: [['helpers.js', 'modified']] }
  const p = phase()
  p.findingHistory = { U1: { finding, reviewId: 'prior', tests: [['spec', 'removed', 'passed', null]] } }
  const [summary] = proofIndex(review, [u], {}, p)
  assert.deepEqual(summary.files, [['lib/1.js', 1]])
  assert.equal(summary.previous, undefined)
  assert.deepEqual(summary.testDelta.inputs, ['helpers.js'])
  assert.deepEqual(summary.testDelta.removed, [['spec', 'removed']])
  assert.deepEqual(summary.testDelta.changed, [['spec', 'normalize', 'passed']])
  const [item] = proofIndex(review, [u], { ids: ['EV1'], include: ['sites', 'cases', 'prior'] }, p)
  assert.deepEqual(item.files[0][1][0], ['E1', 10, 11, 'after'])
  assert.equal(item.previous.finding, finding)
  assert(!JSON.stringify(item).includes('xxxx'))
  assert.deepEqual(p.ledger, {})
  assert.throws(() => proofIndex(review, [u], { ids: ['EV2'] }, p))
})

test('automatic evidence links require a real current source, scoped finding or targeted probe', () => {
  const p = phase()
  assert.throws(() => decide(p, args([], null)), /Inspect/)
  assert.throws(() => decide(p, args([], 'EV1')), /Manual/)
  assert.deepEqual(decide(p, args([])).U1.basis, ['EV1'])
  p.ledger.E1 = { file: 'lib/1.js', version: 'before' }
  assert.throws(() => decide(p, args([], null)))
  p.ledger.Eother = { file: 'lib/1.js', start: 90, end: 95, version: 'r' }
  assert.throws(() => decide(p, args([], null)))
  p.ledger.E1.version = 'r'
  assert.deepEqual(decide(p, args([], null)).U1.basis, ['E1', 'EV1'])
  const v = { units: [{ ...unit(1), behavior: { gaps: [{ id: 'G' }] } }] }
  assert.throws(() => decide(p, args([], null), v), /gaps/)
  p.probes = [{ id: 'P', ok: true, evidenceId: 'e', contract: 'C2', gap: 'G' }]
  assert.throws(() => decide(p, args([], null), v), /gaps/)
  p.probes[0].contract = 'C1'
  assert(decide(p, args([], null), v).U1.targetedProbe)
})
test('salvage independently supported groups, identify exact stale IDs, never discard unknowns', () => {
  const a = args(['EV1', 'T2', 'E2'])
  assert.deepEqual(decide(phase(), a).U1.basis, ['EV1'])
  assert.deepEqual(
    a.reviews[0].ignored.map((x) => x.owners),
    [['U2'], ['U2']],
  )
  for (const bad of ['EV2', 'P2', 'Tunknown'])
    assert.throws(
      () => decide(phase(), args(['EV1', bad])),
      (err) => err.invalid[0].id === bad,
    )
  const p = phase()
  p.checkpoints = { U2: { reviewId: 'r' } }
  const x = partialReview(
    { load: () => review, save: () => {} },
    {},
    p,
    { ...args(['T2']), decision: 'accept' },
    Error(),
  )
  assert.equal(x.missing.length, 1)
  assert.deepEqual(x.missing[0].invalid, [{ id: 'T2', reason: 'other_unit', owners: ['U2'] }])
  assert.equal(x.missing[0].bundle, 'EV1')
})
test('wildcard contracts cover nested files and future writes without broadening permissions', () => {
  const files = ['lib/main.js', 'lib/sub/a.js', 'other/a.js']
  assert.deepEqual(expandTargets(['lib/**/*.js', 'lib/'], files), files.slice(0, 2))
  assert.deepEqual(expandTargets(['lib/????.js'], files), ['lib/main.js'])
  assert.throws(() => expandTargets(['../lib/**'], files))
  const spec = { writes: [], contracts: [{ targets: ['new/**'] }] }
  assert.throws(() => validateTargets(spec, {}), /matches no files/)
  spec.writes = ['new/code.js']
  validateTargets(spec, {})
  assert.deepEqual(spec.writes, ['new/code.js'])
  assert.deepEqual(expandTargets(['gone/**'], []), ['gone/**'])
})
test('separate negative assertions identify the effect and preserve nonzero results', () => {
  assert(negativeAssertion('sink.send.assert_not_called()', 'send'))
  assert(negativeAssertion('assert writer.count == 0', 'writer'))
  assert(!negativeAssertion('assert writer.count != 0', 'writer'))
  assert(!negativeAssertion('assert writer.count == 0.5', 'writer'))
  assert(!negativeAssertion('assert sink.send()', 'send'))
  assert(!negativeAssertion('assert resender.count == 0', 'send'))
})
test('receipts identify missing middle content even if the final delimiter survives', () => {
  const u = { ...unit(1), title: 'Lookup', basis: ['EV1'] }
  const event = { units: [u], seq: 3, phase: 'P', kind: 'review_ready', report: 'head\nmiddle\ntail' }
  const body = present({ events: [event] }, { view: 'agent' })
  const contracts = body.split('## contracts\n')[1].split('\nEnd D3')[0]
  assert(body.includes('Units U1 ' + receipt(contracts)))
  assert(body.includes('execution ' + receipt(event.report)))
  assert(!body.includes('execution ' + receipt('head\ntail')))
  assert(body.endsWith('End D3'))
  assert(!body.includes('EV1'))
  assert(present({ events: [event] }, { view: 'agent', section: 'contracts' }).includes('EV1'))
})
test('milestone self checks stay distinct from independent handoff checks', () => {
  const p = {
    title: 'Add a parser',
    requirements: ['R'],
    steps: [
      { instruction: 'Parse the integer', checks: ['all'], selfChecks: ['quick'] },
      { instruction: 'Validate the range', checks: ['all'] },
    ],
    targets: ['a.js'],
    examples: ['0 returns 0'],
    acceptance: ['Reject strings'],
  }
  const plan = {
    requirements: [{ id: 'R', text: 'Parse' }],
    checks: { all: { argv: ['node', 'all'] } },
    selfChecks: { quick: { argv: ['node', 'quick'] } },
  }
  compile(plan, p, { workspace: 'w' })
  assert.deepEqual(p.checks, ['all'])
  assert.deepEqual(p.selfChecks, ['quick'])
  assert.match(p.markdown, /before continuing/)
  assert.throws(() =>
    compile(
      plan,
      { ...p, markdown: undefined, steps: [{ instruction: 'Fix', checks: ['unknown'] }] },
      {},
    ),
  )
})
