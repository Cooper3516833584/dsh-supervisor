import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { scrub } from '../cache.mjs'
// Use pytest's own hooks. A private journal survives a terminated child, no project import or fixture edits.
const source = String.raw`import json, os, time
def emit(event,node=None):
 with open(os.environ["DSH_CHECK_EVENTS"], "a",encoding="utf8") as f:
  f.write(json.dumps([event,node,time.time()])+"\n")
def pytest_sessionstart(session): emit("SESSION_STARTED")
def pytest_collection_finish(session): emit("COLLECTION_COMPLETE",len(session.items))
def pytest_runtest_setup(item): emit("setup",item.nodeid)
def pytest_runtest_call(item): emit("call",item.nodeid)
def pytest_runtest_teardown(item): emit("teardown",item.nodeid)
def pytest_runtest_logfinish(nodeid,location): emit("finished",nodeid)
def pytest_sessionfinish(session,exitstatus): emit("SESSION_FINISHED")
`
export function monitor(temp, c, env) {
  if (
    (c.format || c.baseline) !== 'pytest' ||
    c.recordProgress === false ||
    c.argv.some((s) => /^-[A-Za-z]*[IE]/.test(s)) ||
    !/(^|[\\/])(?:python[0-9.]*|py|pytest)(?:\.exe)?$/i.test(c.argv[0])
  )
    return
  const key = 'dsh_trace_' + randomUUID().replaceAll('-', '')
  const file = path.join(temp, 'journal.jsonl')
  fs.writeFileSync(path.join(temp, key + '.py'), source, { flag: 'wx' })
  env.PYTHONPATH = [temp, env.PYTHONPATH].filter(Boolean).join(path.delimiter)
  env.DSH_CHECK_EVENTS = file
  env.PYTEST_ADDOPTS = '-p ' + key + ' ' + (env.PYTEST_ADDOPTS || '')
  return () => {
    const progress = { completed: 0 }
    if (!fs.existsSync(file)) return
    for (const row of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!row) continue
      try {
        const [stage, id, time] = JSON.parse(row)
        progress.stage = stage
        progress.at = time
        if (stage === 'COLLECTION_COMPLETE') progress.collected = id
        if (typeof id === 'string') progress.lastCase = scrub(id)
        if (stage === 'finished') progress.completed++
      } catch {
        progress.incomplete = true
      }
    }
    return progress
  }
}
