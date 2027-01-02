import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
const live = process.argv.includes('--live')
const root = fs.mkdtempSync(path.join(process.env.DSH_TEST_ROOT || os.tmpdir(), 'dsh2-e2e-'))
const workspace = path.join(root, 'sandbox')
fs.mkdirSync(workspace)
const env = { ...process.env, DSH_HISTORY_DIR: path.join(root, 'db'), DSH_THREAD_ID: 'fixture' }
for (const key of [
  'DSH_CONFIG',
  'DSH_API',
  'DSH_PROVIDER',
  'DSH_MODEL',
  'DSH_BASE_URL',
  'DSH_SUPERVISOR_PATCH',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'DEEPSEEK_BASE_URL',
  'DSH_HOME',
])
  delete env[key]
env.DSH_COLLECT_SEC = '150'
if (live) {
  if (process.argv.includes('--configured')) {
    assert(process.env.DSH_CONFIG)
    env.DSH_CONFIG = process.env.DSH_CONFIG
    env.DSH_HOME = path.join(root, 'home')
    fs.mkdirSync(env.DSH_HOME)
  } else env.DSH_MODEL = 'deepseek-flash'
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ type: 'commonjs' }))
  fs.writeFileSync(path.join(workspace, 'format.js'), 'module.exports = function format(s) { return s }')
} else {
  const plugin = fileURLToPath(new URL('fixture.mjs', import.meta.url)).replaceAll('\\', '/')
  env.DSH_HOME = path.join(root, 'home')
  fs.mkdirSync(env.DSH_HOME)
  env.DSH_PROVIDER = 'offline-probe'
  env.DSH_MODEL = 'mock'
  env.DSH_PRIMARY_RUNTIME = ''
  env.DSH_SUPERVISOR_PATCH = path.join(root, 'offline.yml')
  fs.writeFileSync(
    env.DSH_SUPERVISOR_PATCH,
    JSON.stringify([{ insert: [{ id: 'offline-probe', name: plugin }] }]),
  )
}
const server = process.env.DSH_TEST_SERVER || path.resolve('dist/server.js')
const client = new Client({ name: 'isolated-test', version: '1' })
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [server],
  env,
  cwd: workspace,
})
let runId, ackThrough
const call = async (name, args = {}) => {
  const r = await client.callTool(
    {
      name: 'dsh_' + name,
      arguments: {
        runId,
        ackThrough,
        ...(!['wait', 'status', 'read', 'usage', 'inspect'].includes(name)
          ? { requestId: randomUUID() }
          : {}),
        ...args,
      },
    },
    undefined,
    { timeout: 175000 },
  )
  if (r.isError) throw Error(r.content[0].text)
  const value = JSON.parse(r.content[0].text)
  if (value.ackThrough) ackThrough = value.ackThrough
  return value
}
try {
  console.log('Isolated test:', root, live ? 'live isolated check' : 'local fixture')
  await client.connect(transport)
  assert.equal((await client.listTools()).tools.length, 16)
  const init = await call('begin', {
    view: 'structured',
    goal: 'Test a single local fixture. Do not access any other directory, network or services.',
    workspace,
    complexity: 'simple',
    discovery: 'required',
    startDiscovery: live,
    notificationMode: 'auto',
  })
  runId = init.runId
  console.log('Run', runId, init.provider, init.model)
  assert.equal(init.mode, 'completion')
  assert(init.collectOnDispatch)
  assert(
    env.DSH_CONFIG
      ? init.provider === JSON.parse(fs.readFileSync(env.DSH_CONFIG)).dsh.provider
      : live
        ? ['deepseek-account', 'deepseek-official'].includes(init.provider)
        : init.provider === 'offline-probe',
  )
  let discoveryReview
  {
    const batch = live
      ? init
      : await call('discover', {
          markdown: live
            ? 'Read format.js in this directory without writing anything. Report the export and current behavior, then stop.'
            : 'Survey this read-only fixture. List files and stop immediately.',
        })
    assert.equal(batch.active, 0)
    assert.equal(batch.events[0]?.kind, 'review_ready')
    const inventory = await call('read', { kind: 'inventory' })
    if (live) {
      const delivery = batch.events[0].delivery
      const facts = await call('read', { kind: 'facts', delivery })
      assert.match(JSON.stringify(facts), /format/i)
      discoveryReview = {
        delivery,
        confirmed: [],
        finding: 'The inventory identifies the isolated formatter module.',
        resolution: 'The test fixture has a single known formatter export and no external integration.',
      }
      console.log('Combined discovery and planning facts', facts.length)
    } else assert.equal(inventory.text, 'Fixture complete.')
    if (!live)
      await call('decide', {
        phaseId: 'DISCOVERY',
        decision: 'accept',
        note: 'Verified inventory',
        manualEvidence: 'Directory remained untouched',
        evidenceId: batch.events[0].evidenceId,
      })
  }
  const markdown = live
    ? 'Modify only format.js in the current directory. Read format.js. Call supervisor_progress once with milestone M1, completed "Read format.js", next "Implement and test". Keep the CommonJS export and make format(s) trim whitespace and uppercase strings, returning an empty string for non-strings. Verify format("  hi ") equals "HI" and format(null) equals "". Do not create files or use the network. Report actual checks, then stop.'
    : 'ASK_FIRST. Please ask a question and report the result. Do not modify any file.'
  const code = live
    ? 'const f=require("./format.js");if(f(" hi ")!=="HI"||f(null)!==""||f(7)!==""||f("  ")!=="")process.exit(1)'
    : 'process.exit(0)'
  const plan = {
    requirements: [{ id: 'R', text: 'Verify isolated fixture' }],
    checks: { result: { argv: [process.execPath, '-e', code] } },
    phases: [
      {
        id: 'A',
        markdown,
        requirements: ['R'],
        acceptance: ['Fixture passes'],
        ...(live
          ? {
              verification: {
                contracts: [
                  {
                    id: 'C01',
                    title: 'Formatting behavior',
                    priority: 'critical',
                    targets: ['format.js'],
                    invariants: ['Trim and uppercase strings. Non-strings return an empty string.'],
                  },
                ],
              },
            }
          : {}),
        writes: live ? ['format.js'] : [],
        checks: ['result'],
      },
    ],
  }
  let nextBatch = await call('plan', { plan, discoveryReview, action: 'submit', dispatch: ['A'] })
  let repaired = false
  let done = false,
    asked = false,
    progress = 0
  for (let i = 0; i < 16 && !done; i++) {
    const result = nextBatch
    nextBatch = undefined
    assert(result?.events?.length, 'Expected a completion or question, no polling')
    for (const ev of result.events) {
      console.log(ev.kind, ev.phase, ev.seq, ev.state || '')
      if (ev.kind === 'question') {
        if (ev.questions?.[0]?.id === 'color' && !live) {
          asked = true
          nextBatch = await call('respond', {
            phaseId: 'A',
            action: 'answer',
            key: ev.key,
            result: { answers: [{ id: 'color', selected: ['blue'] }] },
          })
        } else throw Error('Unexpected request; do not auto-approve.')
      }
      assert.notEqual(ev.kind, 'progress')
      if (ev.progress?.some((v) => v.milestone === 'M1' && v.completed)) progress++
      if (ev.kind === 'review_ready') {
        const e = JSON.parse((await call('read', { phaseId: 'A', kind: 'evidence' })).text)
        console.log('Independent checks', e.ok, e.changed)
        assert.equal(e.ok, true)
        if (live) {
          assert.deepEqual(e.changed, ['format.js'])
          assert(progress > 0, 'No public M1 event delivered')
        } else assert(asked)
        if (!live && !repaired) {
          const first = (await call('status')).phases.find((p) => p.id === 'A')
          nextBatch = await call('decide', {
            phaseId: 'A',
            decision: 'reject',
            note: 'Simulated defect for same-session repair',
            evidenceId: ev.evidenceId,
            markdown:
              'Fix the simulated mismatch. Preserve the original behavior. Repeat the local test and report the actual result. Do not write files.',
          })
          const next = (await call('status')).phases.find((p) => p.id === 'A')
          assert.equal(first.sessionId, next.sessionId)
          assert.equal(next.repairs, 1)
          repaired = true
          continue
        }
        const reviews = []
        if (live) {
          const packet = await call('inspect', { phaseId: 'A', mode: 'source', file: 'format.js' })
          const contents = Object.values(packet.data)[0].text
          assert.match(contents, /trim/)
          assert.match(contents, /toUpperCase/)
          assert(ev.units.some((u) => u.contract === 'C01' && u.level === 3))
          const checked = await call('review', {
            phaseId: 'A',
            action: 'probe',
            contract: 'C01',
            evidenceId: ev.evidenceId,
            verification: {
              kind: 'node',
              source:
                'const f=require("./format.js");require("node:assert/strict").equal(f(" a B  "),"A B")',
              regression: true,
            },
          })
          assert.equal(checked.regressionConfirmed, true, checked.detail)
          console.log('Verified contract, source and independent before/after probe')
          for (const u of ev.units.filter((x) => x.level >= 2))
            reviews.push({
              units: [u.id],
              basis: u.contract === 'C01' ? [checked.id, ...Object.keys(packet.data)] : u.basis,
              result: 'verified',
              finding: 'Checked the formatter source, trim, uppercase and four independent inputs.',
            })
        }
        if (live && !repaired) {
          nextBatch = await call('decide', {
            phaseId: 'A',
            decision: 'reject',
            evidenceId: ev.evidenceId,
            reviews,
            note: 'The scalar formatter is verified. Complete the second fixture requirement in the same session.',
            defects: [
              {
                actual: 'Array support is still missing in format.js.',
                expected: 'The scalar API must stay unchanged and array inputs must format each value.',
                fix: 'Add module.exports.many = values => values.map(module.exports) in format.js. Do not change any other file.',
                regression:
                  'Check [" a ",null] gives ["A",""]. Preserve scalar behavior. Report results.',
              },
            ],
          })
          repaired = true
          continue
        }
        if (live) {
          assert(
            ev.replayedProbes?.some((x) => x.ok && x.contract === 'C01'),
            'Expected fresh independent evidence after repair',
          )
          const extra = await call('review', {
            phaseId: 'A',
            action: 'probe',
            evidenceId: ev.evidenceId,
            verification: {
              kind: 'node',
              source:
                'require("node:assert/strict").deepEqual(require("./format.js").many([" a ",null]),["A",""])',
            },
          })
          assert(extra.ok)
          console.log('Verified repair, automatic probe replay and array formatting')
        }
        await call('decide', {
          reviews,
          decision: 'accept',
          phaseId: 'A',
          note: 'Independent fixture assertions passed.',
          evidenceId: ev.evidenceId,
        })
        done = true
      }
      if (['interrupted', 'stalled', 'check_error'].includes(ev.kind)) throw Error(ev.error || ev.kind)
    }
  }
  assert(done)
  assert(repaired)
  const m = await call('read', { kind: 'metrics' })
  assert.equal(m.waits, undefined)
  const stats = await call('usage', { detail: 'full' })
  const hit = stats.phases.phases.find((x) => x.id === 'A').pool.hit
  console.log('Pool hits', hit, 'DSH usage', stats.dsh)
  if (!live) assert.equal(hit, 2)
  if (live) assert(stats.dsh.totalTokens > 0)
  console.log('Merged progress:', progress, 'collections:', m.collections.calls, 'standalone waits: 0')
  const finish = await call('finish', { note: 'Isolated verification passed.' })
  assert.equal(finish.state, 'DONE')
  for (const f of finish.reports) assert(fs.existsSync(path.join(finish.archive, f)))
  console.log('Archive verified', finish.reports.length, 'reports')
} catch (error) {
  if (runId) await call('control', { phaseId: 'A', action: 'pause' }).catch(() => {})
  throw error
} finally {
  await client.close()
}
