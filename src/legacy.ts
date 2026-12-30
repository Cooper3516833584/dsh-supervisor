import fs from 'node:fs'
import path from 'node:path'
import { json, need } from './dsh/util.mjs'
import { valid } from './storage.js'

// Read only explicitly named legacy public artifacts. Never open a raw session or stream.
export function legacy(dir: string, thread: string) {
  const folder = fs.realpathSync(dir)
  const read = (file: string) => {
    const full = path.join(folder, file)
    need(
      fs.lstatSync(full).isFile() && fs.realpathSync(full) === full,
      'Expected regular legacy artifact',
    )
    return json(full)
  }
  const state = read('state.json')
  need(state.archive.thread === thread, 'Legacy archive belongs to a different thread')
  const plan = read('plan.json')
  const stages = Object.entries<any>(state.states).map(([id, p]) => {
    need(valid(id), 'Invalid legacy phase')
    const result =
      p.dispatch && valid(p.dispatch) && fs.existsSync(path.join(folder, p.dispatch + '.result.json'))
        ? read(p.dispatch + '.result.json')
        : null
    const evidence =
      p.evidence && valid(p.evidence) && fs.existsSync(path.join(folder, p.evidence + '.evidence.json'))
        ? read(p.evidence + '.evidence.json')
        : null
    const file = path.join(folder, id + '.md')
    const brief = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()
      ? fs.readFileSync(file, 'utf8')
      : undefined
    return {
      id,
      status: p.status,
      sessionId: p.sid,
      repairs: p.repairs,
      brief,
      report: result?.report,
      evidence,
    }
  })
  return { legacyRunId: state.archive.id, mode: 'read-only', plan, stages }
}
