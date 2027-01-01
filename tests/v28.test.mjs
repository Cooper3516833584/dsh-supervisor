import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { prepare, reconcile } from '../.build/workspace/prepare.mjs'
import { policy } from '../.build/workspace/policy.mjs'
import { collectFacts, confirmedFacts, readFacts } from '../.build/planning/facts.mjs'
import { graph } from '../.build/review/units.mjs'
import { pythonBatch, symbols } from '../.build/analysis.mjs'
import { behaviorIndex, testIntegrity } from '../.build/analysis/behavior.mjs'
import { compileCases, gapPlan } from '../.build/verification/cases.mjs'
import { failureIdentity } from '../.build/verification/identity.mjs'
import { deliver, received } from '../.build/review/receipts.mjs'
import { mergeDraft, partialReview } from '../.build/review/drafts.mjs'
import { approve } from '../.build/review/decision.mjs'
import { collect } from '../.build/usage.mjs'
const temp = (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'v28-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
  return folder
}
const fixture = (t) => {
  const root = temp(t),
    source = path.join(root, 'project'),
    history = path.join(root, 'data')
  fs.mkdirSync(source)
  fs.mkdirSync(history)
  const write = (f, s) => fs.writeFileSync(path.join(source, f), s)
  write('app.py', 'from tokens import encode')
  write('tokens.py', 'def encode(x): return str(x)')
  write('credentials.example.json', '{"value":"placeholder"}')
  write('.env', 'KEY=private')
  return {
    source,
    root,
    history,
    write,
    make: (extra = {}) =>
      prepare(
        { workspace: source, prepare: { mode: 'source_copy', destinationParent: root, ...extra } },
        history,
      ),
  }
}
test('classification preserves source, examples and exact hashes and rejects credential material', (t) => {
  const { make } = fixture(t),
    copy = make()
  assert.deepEqual(Object.keys(copy.files), ['app.py', 'credentials.example.json', 'tokens.py'])
  assert.deepEqual(copy.excludedPaths, ['.env'])
  assert(policy('test_secrets.py').index)
  assert(!policy('PrivateKey.ts', 'const key="sk-' + 'a4Z'.repeat(10) + '"').copy)
  assert(!policy('config.yaml', 'password: "A7cdEv28lzF56G9s"').snapshot)
  assert(!policy('id_rsa').read)
})
test('dependency preflight blocks restricted imports and reports a partial selection', (t) => {
  const { make, write } = fixture(t)
  assert.equal(make({ mode: 'specified_copy', paths: ['app.py'] }).missing[0].target, 'tokens.py')
  write('tokens.py', '-----BEGIN RSA PRIVATE KEY-----')
  assert.throws(() => make(), /Excluded internal/)
})
test('recovery restores only proven originals and rejects foreign files, overrides and source drift', (t) => {
  const { make, write } = fixture(t),
    copy = make()
  const f = path.join(copy.workspace, 'tokens.py')
  fs.unlinkSync(f)
  assert.deepEqual(reconcile(copy), ['tokens.py'])
  fs.writeFileSync(path.join(copy.workspace, 'foreign.py'), '')
  assert.throws(() => reconcile(copy), /foreign/)
  fs.unlinkSync(path.join(copy.workspace, 'foreign.py'))
  fs.writeFileSync(f, 'changed')
  assert.throws(() => reconcile(copy), /tokens/)
  write('app.py', 'changed')
  assert.throws(() => reconcile(copy), /app/)
})
test('public discovery joins early body, final correction and references without a length cut', () => {
  const content = '## Runtime behavior\nservice.py::run launches jobs\n' + 'long fact '.repeat(8000)
  const index = { entries: { 'service.py': [['FunctionDef', 'run', 1, 3]] } }
  const v = collectFacts(
    [{ text: content }, { text: content }],
    'Correction: F1 launches scheduled jobs only.',
    index,
  )
  assert.equal(v.facts.length, 3)
  assert.equal(v.facts[0].status, 'superseded')
  assert.equal(v.summary.matched, 1)
  assert.equal(v.facts[1].text.length, 79999)
  assert.throws(() => confirmedFacts(v, { confirmed: ['F1'] }))
  assert.equal(readFacts(v, { ids: ['F3'] })[0].relatedFacts[0], 'F1')
  assert.equal(collectFacts([{ text: content }], 'Done.', index).summary.references, 1)
})
test('delivery receipts keep pending work independent of transport and replay changed content', () => {
  const p = {},
    r = {},
    evt = () => ({
      units: [{ id: 'U', basis: ['EV'], title: 'one', status: 'TESTED' }],
      proof: { E1: { text: 'a' } },
    })
  const a = evt()
  a.delivery = 'D1'
  deliver(r, p, a, { workspaceFingerprint: 'x' }, true)
  const b = evt()
  b.delivery = 'D2'
  deliver(r, p, b, { workspaceFingerprint: 'x' }, true)
  assert.deepEqual(b.proof, {})
  assert.deepEqual(b.reuse.pending, ['U'])
  assert.deepEqual(b.reuse.unconfirmed, ['D1'])
  assert(!p.unitReviews)
  received(p, { delivery: 'D1', receivedSections: ['proof'] })
  assert.equal(p.transmission.proof.E1.state, 'received')
  const c = evt()
  c.delivery = 'D3'
  c.proof.E1.text = 'b'
  deliver(r, p, c, { workspaceFingerprint: 'y' }, true)
  assert.equal(c.proof.E1.text, 'b')
  assert.equal(c.reuse.workspaceUnchanged, false)
})
test('a malformed source only invalidates the relevant manual finding and the draft survives', () => {
  const units = ['A', 'B', 'C'].map((id) => ({
    id,
    roots: [id + '.ts::compute'],
    risks: [],
    refs: ['E' + id],
    relations: [],
    level: 3,
  }))
  const store = { load: () => ({ units }), save: () => {} },
    p = { evidence: 'v', reviewId: 'review1', ledger: {} }
  const finding = 'I checked the absence of side effects.'
  const input = {
    decision: 'accept',
    delivery: 'D1',
    reviews: [
      {
        units: units.map((x) => x.id),
        basis: units.map((x) => 'E' + x.id),
        result: 'verified',
        finding,
      },
    ],
    manual: units.map((x) => ({
      units: [x.id],
      source: x.id === 'B' ? 'unrelated.ts' : x.id + '.ts',
      finding,
    })),
  }
  assert.throws(() => approve(store, {}, p, input))
  const draft = partialReview(store, {}, p, input)
  assert.deepEqual(draft.retained, ['A', 'C'], JSON.stringify(draft))
  const fixed = mergeDraft(p, {
    decision: 'accept',
    draft: draft.draft,
    manual: [{ units: ['B'], source: 'B.ts', finding }],
    reviews: [{ ...input.reviews[0], units: ['B'], basis: ['EB'] }],
  })
  assert.equal(Object.keys(approve(store, {}, p, fixed)).length, 3)
})
test('external frames are diagnostic while project locations, exceptions and resources matter', () => {
  const failure = (s, file = 'a', n = 3) =>
    failureIdentity(
      {
        id: 'test',
        status: 'failed',
        detail:
          '> load_file()\nunit.py:' + n + '\n' + s + '\nE FileNotFoundError: "/work/docs/' + file + '"',
      },
      '/work',
    )
  const v = failure('../../../lib/python3.13/pathlib.py:4')
  assert.equal(v.hash, failure('').hash)
  assert.notEqual(v.diagnosticHash, failure('').diagnosticHash)
  assert.notEqual(v.hash, failure('', 'b').hash)
  assert.notEqual(v.hash, failure('', 'a', 4).hash)
})
test('Python callback aliases and alternate identity keys surface even for unchanged modules', () => {
  const py = [
    'def policy(e):\n if e.get("tenant_id"):\n  broker.publish(e)',
    'def on_retry(e):\n broker.publish(e)\nregister(on_retry)\ndef resolve(e):\n return [e.get(k) for k in ("tenant_id","account_id")]',
  ]
  const [a, b] = pythonBatch(py)
  const g = graph({ 'route.py': a, 'worker.py': b })
  const behavior = behaviorIndex(g)(
    ['route.py::policy'],
    { invariants: [], identityResolvers: ['resolve'], forbiddenEffects: ['Send while disabled'] },
    [],
    [],
    () => [],
    () => true,
  )
  assert(behavior.gaps.some((x) => x.site === 'worker.py::on_retry'))
  assert(behavior.gaps.some((x) => x.kind === 'IDENTITY_MISMATCH'))
  assert(behavior.gaps.some((x) => x.kind === 'NEGATIVE_ASSERTION_UNRESOLVED'))
  const u = { behavior, id: 'U' }
  const gap = behavior.gaps[0].id
  assert.equal(gapPlan({ units: [u] }, { gap, expect: 'no calls' }).state, 'ASSERTION_REQUIRED')
  assert.throws(() => gapPlan({ units: [u] }, { gap: 'wrong' }))
})
test('JS registration and policy side effects stay separate from executed tests', () => {
  const f = 'events.js',
    g = graph({
      [f]: symbols(
        f,
        'function issue(x){if (allowed(x)) sink.send(x)}\nfunction retry(x){sink.send(x)}\nbus.on("timeout",retry)',
      ),
    })
  const b = behaviorIndex(g)(
    [f + '::issue'],
    null,
    [{ status: 'passed', id: 'test' }],
    [],
    () => [],
    () => true,
  )
  assert.equal(b.status.testResult, 'PASSED')
  assert.equal(b.status.behaviorCoverage, 'UNRESOLVED_PATH')
  assert(b.paths.some((x) => x.registration.length))
})
test('structured Python probes enforce state, async return and suppressed effects', (t) => {
  const cwd = temp(t)
  fs.writeFileSync(
    path.join(cwd, 'policy.py'),
    'class Service:\n enabled=True\n count=0\n def publish(self): pass\n async def run(self):\n  if self.enabled: self.publish();self.count+=1\n  return self.enabled',
  )
  for (const kind of [
    'callback_cases',
    'state_transition',
    'configuration_matrix',
    'effect_assertion',
  ]) {
    const v = {
      kind,
      entry: 'policy.Service.run',
      cases: [true, false].map((enabled) => ({
        setup: { enabled },
        expected: enabled,
        expectCalls: { publish: Number(enabled) },
        expectState: { count: Number(enabled) },
      })),
    }
    const run = () =>
      spawnSync(
        process.platform === 'win32' ? 'python' : 'python3',
        ['-B', '-c', compileCases(v).source],
        { cwd, windowsHide: true, encoding: 'utf8' },
      )
    const first = run()
    assert.equal(first.status, 0, first.stderr)
    v.cases[1].expectCalls.publish = 1
    assert.notEqual(run().status, 0)
  }
  assert.throws(() => compileCases({ kind: 'callback_cases', entry: 'x.y', cases: [{}] }))
})
test('test integrity checks new skips, weakening, mocks and changed fixtures', () => {
  const risk = testIntegrity('test_api.py', 'def test_a(): assert run()', 'skip(mock())')
  assert.equal(risk.length, 4)
  assert(testIntegrity('conftest.py', 'a', 'b').length)
})
test('task windows deduplicate shared turns and omit unrelated turns', async (t) => {
  const dir = temp(t),
    thread = '00112233-4455-6677-8899-aabbccddeeff'
  const rows = []
  for (const time of [100, 200, 300]) {
    const turn_id = String(time)
    const add = (n, type, p) =>
      rows.push(
        JSON.stringify({
          timestamp: new Date(time + n).toISOString(),
          type,
          payload: { ...p, turn_id },
        }),
      )
    add(0, 'event_msg', { type: 'task_started' })
    add(5, 'token_usage_record', {
      response_id: turn_id,
      usage: { input_tokens: 12, cached_input_tokens: 7, output_tokens: 3 },
    })
    add(7, 'event_msg', { type: 'task_complete' })
  }
  fs.writeFileSync(path.join(dir, 'run-' + thread + '.jsonl'), rows.join('\n'))
  const v = await collect(thread, {
    sessions: dir,
    start: 101,
    end: 307,
    scope: 'task',
    windows: [
      { start: 101, end: 103 },
      { start: 102, end: 104 },
      { start: 302, end: 307 },
    ],
  })
  assert.equal(v.main.responses, 2)
  assert.equal(v.main.effective, 16)
  assert(v.complete)
})
