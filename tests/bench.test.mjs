import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
test('benchmark CLI isolates inputs, verifies external assertions and emits paired reports', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const seed = path.join(root, 'source'),
    config = path.join(root, 'case.json'),
    sessions = path.join(root, 'sessions'),
    reports = path.join(root, 'reports')
  for (const d of [seed, sessions]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(seed, 'file.txt'), 'seed')
  fs.writeFileSync(path.join(seed, '.env'), 'private')
  fs.writeFileSync(
    config,
    JSON.stringify({
      source: seed,
      parent: root,
      environment: 'test',
      prompt: 'Update file',
      checks: [
        {
          argv: [
            process.execPath,
            '-e',
            'if(require("node:fs").readFileSync("file.txt","utf8")!=="ok") process.exit(2)',
          ],
        },
      ],
    }),
  )
  const call = (...args) =>
    spawnSync(process.execPath, ['bench/cli.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, DSH_BENCH_DIR: reports, CODEX_HOME: root },
      windowsHide: true,
    })
  for (const mode of ['pure', 'delegated']) {
    const id = 'run-' + mode,
      thread = randomUUID(),
      turn = randomUUID()
    const result = call('prepare', id, config, mode)
    assert.equal(result.status, 0, result.stderr)
    assert.notEqual(call('prepare', id, config, mode).status, 0)
    const work = path.join(root, id)
    assert(!fs.existsSync(path.join(work, '.env')))
    assert.equal(fs.readFileSync(path.join(work, 'file.txt'), 'utf8'), 'seed')
    fs.writeFileSync(path.join(work, 'file.txt'), 'ok')
    const start = Date.now() - 5
    const items = [
      ['event_msg', { type: 'task_started', turn_id: turn }],
      ['turn_context', { cwd: fs.realpathSync(work), turn_id: turn, effort: 'high' }],
      [
        'token_usage_record',
        {
          response_id: 'x',
          thread_id: thread,
          turn_id: turn,
          model: 'm',
          usage: {
            input_tokens: mode === 'pure' ? 120 : 70,
            cached_input_tokens: 50,
            output_tokens: 30,
            reasoning_output_tokens: 5,
            total_tokens: mode === 'pure' ? 150 : 100,
          },
        },
      ],
      ['event_msg', { type: 'task_complete', turn_id: turn }],
    ]
    fs.writeFileSync(
      path.join(sessions, 'rollout-' + thread + '.jsonl'),
      items
        .map(([type, payload], i) =>
          JSON.stringify({ type, payload, timestamp: new Date(start + i).toISOString() }),
        )
        .join('\n'),
    )
    const archive = path.join(root, thread, 'fixture')
    fs.mkdirSync(archive, { recursive: true })
    fs.writeFileSync(
      path.join(archive, 'usage.json'),
      JSON.stringify({
        workspaceHash: createHash('sha256').update(fs.realpathSync(work)).digest('hex'),
        closed: start + 2,
        runId: 'fixture',
      }),
    )
    const res = call('collect', id, config, thread, turn, ...(mode === 'pure' ? [] : [archive]))
    assert.equal(res.status, 0, res.stderr)
  }
  const out = path.join(root, 'comparison')
  const cmp = call('compare', 'run-pure', 'run-delegated', out)
  assert.equal(cmp.status, 0, cmp.stderr)
  assert.equal(JSON.parse(fs.readFileSync(out + '.json')).values.effective.savedPercent, 50)
  assert.match(fs.readFileSync(out + '.md', 'utf8'), /Matched pair/)
  assert.equal(fs.readFileSync(path.join(seed, 'file.txt'), 'utf8'), 'seed')
})
