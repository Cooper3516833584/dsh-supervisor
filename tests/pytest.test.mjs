import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { verify, snapshot } from '../.build/checks.mjs'

const fixture = String.raw`
const fs=require('node:fs'),path=require('node:path')
const args=process.argv.slice(1),temp=process.env.PYTEST_DEBUG_TEMPROOT
const file=args.find(a=>a.startsWith('--junitxml=')).slice(11)
const dir=path.dirname(file)
const base=args.find(a=>a.startsWith('--basetemp='))
if(!fs.statSync(temp).isDirectory() || path.dirname(temp)!==dir ||
  (!base || process.env.PYTHONDONTWRITEBYTECODE!=='1'|| base!==('--basetemp='+path.join(temp,'base'))) || !args.includes('tests/target.py')) process.exit(3)
const retry=fs.existsSync(path.join(dir,'calls'))
fs.appendFileSync(path.join(dir,'calls'),temp+'\n')
const denied='<testcase name="target"><error message="failed on setup with &quot;PermissionError: [WinError 5] denied C:\\Temp\\pytest-of-Test&quot;"/></testcase>'
const other='<testcase name="other"><error message="failed on setup with PermissionError: C:\\Project\\fixture"/></testcase>'
const mode=args[0]
const ok='<testcase name="target"/>'
const payload=mode==='mixed'?denied+other : mode==='assert'?denied+'<testcase name="fail"><failure/></testcase>' :
mode==='setup'?other : retry ? mode==='persistent'?denied:ok : mode==='lost'?denied+ok:denied
fs.writeFileSync(file,'<testsuite>'+payload+'</testsuite>')
if(mode==='timeout') setTimeout(()=>process.exit(1),5000)
else process.exit(payload.includes('<error')?1:0)
`
async function run(mode, count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-pt-'))
  try {
    const cwd = path.join(dir, 'work')
    fs.mkdirSync(cwd)
    const check = {
      format: 'pytest',
      argv: [process.execPath, '-e', fixture, '--', mode, 'tests/target.py'],
      timeoutSec: mode === 'timeout' ? 1 : 10,
    }
    const evidence = await verify(
      { checks: { check } },
      { cwd, writes: [], checks: ['check'] },
      await snapshot(cwd),
      dir,
    )
    const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n')
    assert.equal(calls.length, count)
    assert.equal(new Set(calls).size, count)
    for (const d of calls) assert(!fs.existsSync(d))
    assert.equal(fs.readdirSync(dir).filter((x) => x.endsWith('.xml')).length, count)
    return evidence.results[0]
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
test('isolated pytest retries setup denial once in a fresh directory and retains both XML reports', async () => {
  const r = await run('success', 2)
  assert.equal(r.ok, true)
  assert.equal(r.attempts[0].issue, 'PYTEST_TEMP_DENIED')
  assert.equal(r.tests.passed, 1)
})
test('persistent denial and lost coverage stay blocked', async () => {
  for (const [mode, issue] of [
    ['persistent', 'PYTEST_TEMP_DENIED'],
    ['lost', 'INCOMPLETE_RETRY'],
  ]) {
    const r = await run(mode, 2)
    assert(!r.ok && r.checkError)
    assert.equal(r.issue, issue)
  }
})
test('never retry mixed failures, unrelated setup errors, assertions or timeouts', async () => {
  for (const mode of ['mixed', 'setup', 'assert', 'timeout']) {
    const r = await run(mode, 1)
    assert(!r.ok)
    assert(!r.attempts)
    if (mode === 'timeout') assert(r.expired)
  }
})

test('real pytest overrides project basetemp, preserves addopts and resolves only executed tests', async (t) => {
  const { spawnSync } = await import('node:child_process')
  if (spawnSync('python', ['-m', 'pytest', '--version']).status !== 0) return t.skip('pytest missing')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt23-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  fs.mkdirSync(path.join(cwd, 'test', 'integration'), { recursive: true })
  fs.mkdirSync(path.join(cwd, '.pytest_tmp'))
  fs.writeFileSync(path.join(cwd, '.pytest_tmp', 'keep'), 'safe')
  fs.writeFileSync(
    path.join(cwd, 'pytest.ini'),
    '[pytest]\naddopts = -q -p no:cacheprovider --basetemp=.pytest_tmp -k selected\n',
  )
  const before = await snapshot(cwd)
  const f = 'test/integration/test_ok.py'
  fs.writeFileSync(
    path.join(cwd, f),
    "from pathlib import Path\nimport os\nclass TestFoo:\n def test_selected(self,tmp_path):\n  assert Path(os.environ['TEMP']) in tmp_path.parents\n def test_other(self): assert False\n",
  )
  const g = 'test/integration/test_skip.py'
  fs.writeFileSync(path.join(cwd, g), 'def test_unrelated(): assert False\n')
  const c = { format: 'pytest', argv: ['python', '-m', 'pytest'] }
  const ev = await verify({ checks: { c } }, { cwd, writes: [f, g], checks: ['c'] }, before, dir)
  assert.equal(ev.ok, true, ev.results[0].tail)
  assert.equal(ev.results[0].tests.passed, 1)
  assert.equal(ev.results[0].timeoutSec, 600)
  assert.deepEqual(ev.coverage.uncovered, [g])
  assert.equal(fs.readFileSync(path.join(cwd, '.pytest_tmp', 'keep'), 'utf8'), 'safe')
  assert(!fs.existsSync(path.join(cwd, 'test', 'integration', '__pycache__')))
})
test('workspace drift is actionable and never ignored', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt23-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  fs.mkdirSync(cwd)
  const c = { argv: [process.execPath, '-e', "require('fs').writeFileSync('real.js','bad')"] }
  await assert.rejects(
    verify({ checks: { c } }, { cwd, writes: ['real.js'], checks: ['c'] }, await snapshot(cwd), dir),
    (e) => e.drift?.sample[0] === 'real.js',
  )
})
