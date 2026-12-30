import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { snapshot } from '../.build/checks.mjs'

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scan-regression-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'storage'))
  return root
}
test('untracked data gets metadata, tracked blobs, explicit targets and source get content hashes', async (t) => {
  const root = workspace(t)
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' })
  git('init', '-q')
  for (const f of ['storage/a.db', 'storage/app.py', 'storage/b.db', 'storage/c.db', 'ordinary.txt'])
    fs.writeFileSync(path.join(root, f), 'xx')
  git('add', '-f', 'storage/b.db')
  fs.writeFileSync(path.join(root, 'storage', 'large.zip'), Buffer.alloc(2 * 1024 * 1024))
  let stats
  const opts = { config: { maxHashBytes: 10 }, writes: ['storage/c.db'], onProgress: (v) => (stats = v) }
  const files = await snapshot(root, opts)
  assert.equal(stats.bytes, 8)
  assert.equal(stats.metadata, 2)
  assert.match(files['storage/a.db'], /^meta:/)
  for (const f of ['storage/app.py', 'storage/b.db', 'storage/c.db', 'ordinary.txt'])
    assert.match(files[f], /^\d+:[a-f0-9]{64}$/)
  await assert.rejects(snapshot(root, { ...opts, writes: ['storage/**'] }), /SCAN_BUDGET/)
  await assert.rejects(snapshot(root, { config: { maxFiles: 2 } }), /SCAN_BUDGET/)
  await assert.rejects(snapshot(root, { config: { maxHashBytes: 16, fullHash: true } }), /SCAN_BUDGET/)
})
test('deadline does not starve main-thread timers', async (t) => {
  const root = workspace(t)
  let ticks = 0
  const id = setInterval(() => ticks++, 30)
  try {
    await assert.rejects(
      snapshot(root, { stable: true, config: { timeoutSec: 1, quietMs: 2000 } }),
      /deadline/,
    )
  } finally {
    clearInterval(id)
  }
  assert(ticks > 5)
})
