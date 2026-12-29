import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { json, need } from './util.mjs'

export function audit(dir,event,fields={}) {
  fs.appendFileSync(path.join(dir,'events.jsonl'),JSON.stringify({
    at:new Date().toISOString(),event,...fields
  })+'\n',{mode:0o600})
}
export function bound(dir) {
  const db=json(path.join(dir,'state.json'))
  const tid=process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID
  need(!tid || ['local',tid].includes(db.archive.thread),'Wrong Codex thread')
  return db
}
export function summary(dir,id) {
  const db=bound(dir)
  need(Object.hasOwn(db.states,id),'Unknown phase')
  const s=db.states[id]
  const get=file=>fs.existsSync(path.join(dir,file)) ? json(path.join(dir,file)) : undefined
  const evidence=s.evidence && get(s.evidence+'.evidence.json')
  const report=s.dispatch && get(s.dispatch+'.result.json')
  return {id,ok:evidence?.ok,status:s.status,repairs:s.repairs,reason:s.reason,streamGap:s.streamGap,
    report:report?.report, note:get(id+'.handoff.json')?.note, evidence:s.evidence,
    manual:evidence?.manual, changed:evidence?.changed, outside:evidence?.outside, results:evidence?.results,
    coverage:evidence?.coverage, failure:s.evidence && get(s.evidence+'.rejection.json')?.failure}
}

// Explicit opt-in. Read usage records only for the bound thread and time range.
// Other host activity may overlap. These counters are not a quota estimate.
async function usage(file,thread,start,end) {
  const totals={responses:0,waits:0,input:0,cached:0,output:0,reasoning:0}
  const ids=new Set()
  let waiting=false
  for await (const line of createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})) {
    if (!line.includes('"token_usage_record"') && !line.includes('"function_call"')) continue
    let row
    try { row=JSON.parse(line) } catch { continue }
    const t=Date.parse(row.timestamp)
    if (!(t>=start && t<=end)) continue
    const p=row.payload
    if (row.type==='response_item' && p.type==='function_call') waiting=p.name==='wait'
    if (row.type!=='token_usage_record' || p.thread_id!==thread || !p.usage || ids.has(p.response_id)) continue
    ids.add(p.response_id)
    totals.responses++
    if (waiting) totals.waits++
    waiting=false
    for (const [key,name] of Object.entries({input:'input',cached:'cached_input',output:'output',reasoning:'reasoning_output'}))
      totals[key]+=p.usage[name+'_tokens'] || 0
  }
  need(totals.responses,'No matching thread usage records in this run interval')
  return {...totals,uncached:totals.input-totals.cached}
}
export async function metrics(dir,file) {
  const db=bound(dir)
  const counts={},events=[]
  const log=path.join(dir,'events.jsonl')
  if (fs.existsSync(log)) for (const line of fs.readFileSync(log,'utf8').split(/\r?\n/)) {
    if (!line) continue
    const e=JSON.parse(line)
    const name=e.event || 'state'
    counts[name]=(counts[name]||0)+1
    events.push(e)
  }
  const compact=events.filter(e=>!['model','tool','watch'].includes(e.event))
  const {thread,created,folder}=db.archive
  const end=events.findLast(e=>['serve','close'].includes(e.event))?.event==='close' ? events.findLast(e=>e.event==='close').at : undefined
  const codex=file ? await usage(file,thread,Date.parse(created),end?Date.parse(end):Date.now()) : undefined
  return {thread,created,end,page:path.join(folder,'index.md'),sessions:Object.keys(db.sessions).length,
    phases:Object.entries(db.states).map(([id,s])=>({id,status:s.status,repairs:s.repairs,
      takeover:s.takeover,streamGap:s.streamGap,bytes:s.checkpoint?.bytes})),
    counts,emptyPolls:events.filter(e=>e.event==='watch' && !e.count).length,
    deliveredBytes:events.reduce((n,e)=>n+(e.event==='watch'?e.bytes||0:0),0),codex,compact}
}
export async function overview(dir,file,exportMd=false) {
  const {compact,...m}=await metrics(dir,file)
  if (!exportMd) return m
  const lines=['# dsh-supervisor 运行记录','',m.created,'',
    ...m.phases.map(p=>'- '+p.id+' · '+p.status+' · 返修 '+p.repairs+(p.streamGap?' · 记录可能缺失':'')),
    '', '## 事件','',...compact.map(e=>'- '+e.at+' '+(e.phase||'')+' '+(e.status||e.event)+' '+(e.method||e.code||'')),
    '', '## 统计','', '~~~json', JSON.stringify(m,null,2),'~~~','']
  const target=path.join(dir,'run-report.md')
  fs.writeFileSync(target,lines.join('\n'),{mode:0o600})
  return {file:target}
}
