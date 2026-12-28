// Application-owned archives. Never write Codex's native session files.
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { json, need, save } from './util.mjs'
import { fingerprint, within } from './checks.mjs'

const thread = () => process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID
const valid = name => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(name)
function roots() {
  if (process.env.DSH_HISTORY_DIR) return [path.resolve(process.env.DSH_HISTORY_DIR)]
  if (!valid(thread())) return []
  const home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(),'.codex'))
  return [path.join(home,'dsh-supervisor','history')]
}
export function allocate() {
  const scope = valid(thread()) ? thread() : 'local'
  const dir=path.join(roots()[0] || path.join(os.tmpdir(),'dsh-supervisor-history'),scope,randomUUID(),'run')
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  return {dir:fs.realpathSync(dir)}
}
export function archive(dir, phases) {
  const parent=path.dirname(dir)
  const tid=valid(thread()) ? thread() : 'local'
  if (path.basename(dir)==='run' && roots().some(r=>path.dirname(parent)===path.join(r,tid)) &&
      /^[0-9a-f-]{36}$/.test(path.basename(parent))) {
    return {folder:parent,id:path.basename(parent),thread:tid,created:new Date().toISOString()}
  }
  const id = randomUUID()
  const scope = valid(thread()) ? thread() : 'local'
  const candidates = roots()
  if (!candidates.length) candidates.push(path.join(dir,'history'))
  let last
  for (const [i,base] of candidates.entries()) {
    const folder = path.join(base,scope,id)
    try {
      need(!phases.some(p => within(p.cwd,folder)),'Keep history outside the work tree')
      fs.mkdirSync(folder,{ recursive:true, mode:0o700 })
      const physical = fs.realpathSync(folder)
      need(!phases.some(p => within(p.cwd,physical)),'History points inside the work tree')
      return { folder:physical, id, thread:scope, created:new Date().toISOString(), fallback:i>0 }
    } catch (e) { last=e }
  }
  throw last
}
export function recordPath(db, state) {
  need(valid(state.record),'Invalid record id')
  return path.join(db.archive.folder,state.record+'.txt')
}
export function manifest(dir, db) {
  const file = path.join(db.archive.folder,'index.json')
  const phases = Object.entries(db.states).filter(([,s]) => s.record).map(([id,s]) => ({
    id, sessionId:s.sid, status:s.status, repairs:s.repairs, file:recordPath(db,s),
    streamGap:s.streamGap, checkpoint:s.checkpoint
  }))
  const { folder, id, thread, created } = db.archive
  save(file,{folder,id,thread,created,run:dir,phases})
  const page = ['# DeepSeek Harness', '', 'Codex · ' + db.archive.thread,
    '', 'Run · ' + db.archive.id, '', ...phases.map(p =>
      '- [' + p.id + '](' + path.basename(p.file) + ') · ' + p.status + ' · ' + (p.sessionId || '') +
      (p.streamGap ? ' · 记录可能缺失' : ''))].join('\n')
  fs.writeFileSync(path.join(db.archive.folder,'index.md'),page,{mode:0o600})
}
export function prepare(db, s) {
  if (!s.record || !fs.existsSync(recordPath(db,s))) {
    if (s.dispatch) s.streamGap = true
    s.record = randomUUID()
    delete s.checkpoint
    fs.writeFileSync(recordPath(db,s),'',{flag:'wx',mode:0o600})
  }
  return recordPath(db,s)
}
export function readRecord(db,s) {
  const result = { streamGap: s.streamGap || undefined, reasoning:null }
  if (!s.record) return { ...result, streamGap:s.dispatch ? true : undefined }
  result.file = recordPath(db,s)
  try {
    const bytes = fs.readFileSync(result.file)
    const cp = s.checkpoint
    if (cp && (bytes.length < cp.bytes || fingerprint(bytes.subarray(0,cp.bytes).toString('utf8')) !== cp.digest))
      result.streamGap = true
    try { new TextDecoder('utf-8',{fatal:true}).decode(bytes) } catch { result.streamGap = true }
    result.reasoning = bytes.toString('utf8') || null
  } catch(e) { result.streamGap = true; result.readError = e.code }
  return result
}
export function checkpoint(s, text) {
  s.checkpoint = { bytes:Buffer.byteLength(text),digest:fingerprint(text) }
}
export function history(run, phase, activeOnly = false) {
  if (run) {
    const dir = fs.realpathSync(run)
    const db = json(path.join(dir,'state.json'))
    need(!thread() || !db.archive || ['local',thread()].includes(db.archive.thread),'Wrong Codex thread')
    if (!phase) {
      need(db.archive,'No recording for this legacy run')
      return json(path.join(db.archive.folder,'index.json'))
    }
    need(Object.hasOwn(db.states,phase),'Unknown phase')
    const s = db.states[phase]
    need(!activeOnly || !['PENDING','PASSED'].includes(s.status),'Use recall RUN_UUID ID for a previous phase')
    return {id:phase,status:s.status,turn:s.turn,step:s.step,...readRecord(db,s)}
  }
  const scope = valid(thread()) ? thread() : 'local'
  const runs = []
  for (const root of roots()) {
    const folder = path.join(root,scope)
    if (!fs.existsSync(folder)) continue
    for (const item of fs.readdirSync(folder,{withFileTypes:true})) {
      if (!item.isDirectory() || !/^[0-9a-f-]{36}$/.test(item.name)) continue
      const index = path.join(folder,item.name,'index.json')
      try {
        const data = json(index)
        if (data.thread === scope && data.id === item.name) runs.push({id:item.name,index,page:path.join(folder,item.name,'index.md'),created:data.created,run:data.run,
          phases:data.phases.map(({id,file,status,sessionId})=>({id,file,status,sessionId}))})
      } catch { runs.push({index,unavailable:true}) }
    }
  }
  return { thread:scope,runs:runs.sort((a,b)=>String(b.created).localeCompare(String(a.created))) }
}
export function recall(runId, phase) {
  const run=history().runs.find(r=>r.id===runId && runId)
  need(run,'No such run in the current thread')
  const p=run.phases.find(x=>x.id===phase)
  need(p,'Unknown phase in this run')
  const folder=path.dirname(run.index)
  need(path.dirname(p.file)===folder && /^[0-9a-f-]{36}\.txt$/.test(path.basename(p.file))
    && fs.realpathSync(p.file)===p.file,'Invalid recording')
  const meta=json(run.index).phases.find(x=>x.id===phase)
  const value=readRecord({archive:{folder}},{...meta,record:path.basename(p.file,'.txt')})
  return {runId,phase,sessionId:p.sessionId,...value}
}
