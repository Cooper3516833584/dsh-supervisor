import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRequest } from '../.build/host/context.mjs'
import { present } from '../.build/presentation/render.mjs'
import { sourceId, sourceAnchors } from '../.build/review/canonical.mjs'
import { deliver, focusDelivery } from '../.build/review/receipts.mjs'
import { signatureFailure, signatureChecks } from '../.build/verification/replay.mjs'
import { correction, approve } from '../.build/review/decision.mjs'
import { collect } from '../.build/usage.mjs'
import { inventory } from '../.build/review/units.mjs'
import { fingerprint } from '../.build/checks.mjs'

test('idempotency is independent of delivery format', () => {
  for (const requestId of [undefined, 'reconnect']) {
    for (const view of [undefined, 'structured', 'agent', 'full']) {
      const a = resolveRequest({}, 'begin', { view, requestId }).args
      assert.equal(a.view, view ?? 'agent')
      if (requestId) assert.equal(a.requestId, requestId)
    }
  }
})
test('unbounded evidence is addressable by file, unit, ID and section without default duplication', () => {
  const e = {
    kind: 'review_ready',
    seq: 11,
    phase: 'A',
    delivery: 'D11',
    report: 'Issue remains',
    units: [
      {
        id: 'U',
        basis: ['EV'],
        title: 'Queue draining',
        focus: ['E1', 'E2'],
        gaps: [
          {
            id: 'G',
            source: 'E1',
            kind: 'GUARD',
            site: 'file',
            line: 3,
            detail: 'Check before write',
            linked: [],
          },
        ],
      },
    ],
    proof: {
      E1: { file: 'a.py', text: 'verify()' },
      E2: { file: 'b.py', text: 'evidence '.repeat(20000) + 'finish()' },
    },
  }
  const live = structuredClone(e)
  focusDelivery(live)
  const show = (event, args = {}) => present({ events: [event] }, { view: 'agent', ...args })
  assert.match(show(live), /verify\(\)/)
  assert.match(show(live), /b\.py/)
  assert.doesNotMatch(show(live), /finish\(\)/)
  for (const filter of [{ file: 'b.py' }, { ids: ['E2'] }, { units: ['U'] }]) {
    const v = show(e, { section: 'proof', ...filter })
    assert.match(v, /finish\(\)/)
    assert.match(v, /End D11$/)
    assert.doesNotMatch(v, /Issue remains/)
  }
  assert.throws(() => show(e, { ids: ['bad'] }))
  assert.throws(() => show(e, { receivedSections: ['typo'] }))
  assert.doesNotMatch(show(e, { receivedSections: ['proof'] }), /finish\(\)/)
  assert.equal(present({ events: [e] }, { view: 'structured' }).events[0].proof.E2.text, e.proof.E2.text)
})
function lineProof(offset = 0, scope = 'run', guard = 'allowed', duplicate = false) {
  const lines = [
    ...Array(offset).fill(''),
    'def run():',
    ' if allowed:',
    '  send()',
    duplicate ? '  send()' : ' return',
  ]
  const id = 'a.py::' + scope
  const graph = {
    definitions: new Map([
      [id, { id, file: 'a.py', line: offset + 1, end: offset + 4, kind: 'FunctionDef' }],
    ]),
    duplicates: new Set(),
    nodes: new Map([
      [
        id,
        [
          { kind: 'Guard', name: guard, line: offset + 2, end: offset + 4 },
          { kind: 'Call', name: 'send', line: offset + 3, end: offset + 3 },
        ],
      ],
    ]),
  }
  const line = offset + 3
  return {
    file: 'a.py',
    line,
    end: line,
    side: 'after',
    text: lines[line - 1],
    anchor: sourceAnchors(graph, fingerprint)('a.py', lines, line, line),
  }
}
test('unambiguous moves retain source references, with current coordinates and no automatic approval', () => {
  const a = lineProof(),
    b = lineProof(9)
  assert.deepEqual(sourceId(a), sourceId(b))
  assert.notDeepEqual(sourceId(a), sourceId(lineProof(0, 'other')))
  assert.notDeepEqual(sourceId(a), sourceId(lineProof(0, 'run', 'denied')))
  assert.notDeepEqual(sourceId(a), sourceId({ ...a, side: 'before' }))
  assert.equal(lineProof(0, 'run', 'allowed', true).anchor, undefined)
  const p = {},
    r = {},
    e = { delivery: 'D2', units: [], proof: { E: b } }
  deliver(r, p, { delivery: 'D1', units: [], proof: { E: a } }, { workspaceFingerprint: 'A' }, true)
  deliver(r, p, e, { workspaceFingerprint: 'B' }, true)
  assert.deepEqual(e.proof, {})
  assert.deepEqual(e.relocated, [['E', 'a.py', 12, 12]])
  assert.deepEqual(e.reuse.unconfirmed, ['D1'])
  assert(!p.unitReviews)
})
test('current diagnostic failures are legitimate repair references, stale IDs are rejected', () => {
  const v = {
    diagnostics: [{ cases: [{ failureId: 'Faa', id: 'test_negative', kind: 'NEW_FAILURE' }] }],
    units: [],
    evidence: {},
  }
  const run = (id) =>
    correction(
      { load: () => v },
      { id: 'R' },
      { reviewId: 'V', evidence: 'E' },
      {
        evidenceId: 'E',
        decision: 'reject',
        defects: [{ actual: 'failure', expected: 'pass', evidence: [id] }],
      },
    )
  assert.match(run('Faa'), /test_negative/)
  assert.throws(() => run('Fbb'), /Unknown defect evidence/)
})
test('checkpoint findings stay scoped to their review and exclude defect targets', () => {
  const v = { units: ['A', 'B'].map((id) => ({ id, level: 2, risks: [] })) }
  const p = { reviewId: 'V', checkpoints: { A: { reviewId: 'V' }, B: { reviewId: 'old' } } }
  const select = (a) => approve({}, {}, p, a, v)
  assert.deepEqual(Object.keys(select({ decision: 'reject', defects: [{ unitId: 'B' }] })), ['A'])
  assert.deepEqual(Object.keys(select({ decision: 'reject', defects: [{ unitId: 'A' }] })), [])
  assert.throws(() => select({ decision: 'accept' }), /mandatory/)
})
test('replace only harness binding failures, retaining assertions and target', () => {
  const detail =
    '  File "<string>", line 2, in <module>\nTypeError: ping() takes 0 positional arguments but 1 was given\n'
  const failure = { ok: false, code: 1, detail }
  assert(signatureFailure(failure))
  assert(!signatureFailure({ ...failure, detail: detail.replace('<string>', 'app.py') }))
  assert(!signatureFailure({ ...failure, detail: 'AssertionError: False' }))
  assert(!signatureFailure({ ...failure, tests: [] }))
  const old = 'assert ping(1) == "yes"'
  assert(signatureChecks(old, 'assert ping() == "yes"', detail))
  for (const changed of [
    'pass',
    'assert ping() == "no"',
    'assert pong() == "yes"',
    'if False:\n ' + old,
  ]) {
    assert(!signatureChecks(old, changed, detail))
  }
})
test('resolve short configuration names against the full manifest without guessing or exposing content', () => {
  const names = ['lib/a.toml', 'conf/b.json.example', 'test/a.toml', 'private/keys.ini']
  const { sources } = inventory(
    'a.toml b.json.example keys.ini',
    {},
    { paths: names, restricted: ['private/keys.ini'] },
  )
  assert.deepEqual(
    sources.map((x) => x.status),
    ['AMBIGUOUS', 'UNIQUE_SHORT_PATH', 'RESTRICTED'],
  )
})
test('resumed quota errors are reported separately without altering measured totals', async (t) => {
  const sessions = mkdtempSync(join(tmpdir(), 'dsh-usage-'))
  t.after(() => rmSync(sessions, { recursive: true, force: true }))
  const thread = '00112233-4455-6677-8899-aabbccddeeff',
    rows = []
  const add = (n, type, p) =>
    rows.push(
      JSON.stringify({
        timestamp: new Date(n).toISOString(),
        type,
        payload: { turn_id: n < 10 ? 'a' : 'b', ...p },
      }),
    )
  for (const i of [1, 11]) {
    add(i, 'event_msg', { type: 'task_started' })
    add(i + 1, 'response_item', { type: 'function_call', call_id: 'x' + i, name: 'wait' })
    add(i + 2, 'response_item', {
      type: 'function_call_output',
      call_id: 'x' + i,
      output: 'Script running with cell ID x\nOutput:\n',
    })
    add(i + 3, 'token_usage_record', {
      response_id: '' + i,
      usage: { input_tokens: 32, cached_input_tokens: 12, output_tokens: 3 },
    })
    add(i + 4, 'event_msg', {
      type: 'task_complete',
      error: i === 1 ? { codex_error_info: 'usage_limit_exceeded' } : undefined,
    })
  }
  writeFileSync(join(sessions, 'run-' + thread + '.jsonl'), rows.join('\n'))
  const opts = { sessions, runId: 'R', scope: 'task', start: 1, end: 15 }
  const v = await collect(thread, opts)
  assert(v.complete)
  assert.equal(v.main.effective, 46)
  assert.equal(v.interruptions[0].firstResponse.effective, 23)
  assert.equal(v.publicTools.emptyHostWaits, 2)
  assert((await collect(thread, { ...opts, end: 5 })).aborted)
})
