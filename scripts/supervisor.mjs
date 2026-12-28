import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { archive, manifest, prepare, checkpoint, readRecord } from './history.mjs'
import { Dsh } from './runtime.mjs'
import { validate, conflict, snapshot, fingerprint, verify } from './checks.mjs'
import { routing, json, need, read, save, scripts } from './util.mjs'

const busy = s => ['STARTING','RUNNING','STOPPING','CHECKING'].includes(s.status)
const live = s => !['PENDING','PASSED'].includes(s.status)

export class Supervisor {
  constructor(dir) {
    this.dir = dir
    this.stateFile = path.join(dir, 'state.json')
    this.plan = validate(json(path.join(dir, 'plan.json')),dir)
    this.phases = this.plan.phases
    this.slots = new Map()
    this.memory = new Map()
    this.route = routing()
    const signature = fingerprint([this.plan,this.route,process.env.DSH_HOME || ''])
    if (fs.existsSync(this.stateFile)) {
      this.db = json(this.stateFile)
      need(this.db.signature === signature, 'Plan or model changed. Restore the original run configuration.')
      for (const s of Object.values(this.db.states)) {
        if (busy(s)) s.status = s.status === 'CHECKING' ? 'REVIEW' : 'UNKNOWN'
        if (s.dispatch && !s.record) s.streamGap = true
      }
    } else {
      this.db = { signature, states: Object.fromEntries(this.phases.map(p =>
        [p.id,{ status:'PENDING', repairs:0 }])), sessions:{} }
    }
    if (!this.db.archive && Object.keys(this.db.sessions).length) this.db.legacyStore = true
    this.db.archive ??= archive(dir,this.phases)
    // Previous versions wrote database cleanup metadata. The thread ID alone scopes history.
    delete this.db.archive.binding
    const thread = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID
    need(!thread || ['local',thread].includes(this.db.archive.thread),'Wrong Codex thread')
    if (!this.db.legacyStore) {
      const root=this.db.archive.folder
      this.route.patches.push(
        {id:'session-persistence-jsonl',config:{root:path.join(root,'sessions')}},
        {id:'storage-json',config:{root:path.join(root,'storages')}})
    }
    for (const p of this.phases) this.reset(p)
    this.persist()
  }
  reset(p) {
    const s = this.state(p)
    const {reasoning,streamGap} = live(s) ? readRecord(this.db,s) : {}
    if (streamGap) s.streamGap = true
    this.memory.set(p.id,{ cot:reasoning || '', admitted:new Set(), count:0, alerts:[], last:Date.now() })
  }
  state(p) { return this.db.states[p.id] }
  persist() {
    save(this.stateFile,this.db)
    manifest(this.dir,this.db)
  }
  mark(p, status, fields = {}) {
    Object.assign(this.state(p),fields,{ status })
    this.persist()
    fs.appendFileSync(path.join(this.dir,'events.jsonl'), JSON.stringify({
      at:new Date().toISOString(), phase:p.id, status, repairs:this.state(p).repairs
    }) + '\n')
  }
  ready(p) {
    const active = this.phases.filter(x => live(this.state(x)))
    return this.state(p).status === 'PENDING' && p.after.every(id => this.db.states[id].status === 'PASSED')
      && active.length < this.plan.maxParallel && !active.some(x => conflict(x,p))
  }
  status() {
    return { archive:this.db.archive,model:this.route.model,provider:this.route.provider,ready: this.phases.filter(p => this.ready(p)).map(p => p.id),
      done: this.phases.every(p => this.state(p).status === 'PASSED'),
      phases: this.phases.map(p => {
        const s = this.state(p), m = this.memory.get(p.id)
        return { id:p.id, status:s.status, repairs:s.repairs, turn:s.turn, step:s.step, error:s.error,
          sessionId:s.sid, streamGap:s.streamGap, requests:busy(s) ? [...(m.dsh?.questions.values() || [])] : [] }
      }) }
  }
  event(slot, type, value) {
    const p = slot.phase
    if (!p) return
    const m = this.memory.get(p.id), s = this.state(p)
    m.last = Date.now()
    if (type === 'reasoning') {
      if (busy(s)) {
        if (value.writeError) s.streamGap = true
        m.cot += value.reasoning
      }
    } else if (type === 'writeError') {
      s.streamGap = true
      m.alerts.push('record_write_error')
    } else if (type === 'event') {
      const { type:kind, data } = value
      if (kind === 'turn/start') { s.turn = data.turn; m.end = null; m.report = '' }
      if (kind === 'step/start') { s.step = data.step; m.report = '' }
      if (kind === 'assistant/message') m.report = data.message.content.filter(c => c.type === 'text').map(c => c.text).join('')
      if (kind === 'user/message') {
        m.admitted.add(data.id)
        if (m.steer === data.id) m.alerts.push('steer_admitted')
      }
      if (kind === 'turn/end') m.end = data.reason
    } else if (type === 'disconnect' && busy(s)) {
      this.mark(p,'UNKNOWN',{ error:value })
      m.alerts.push('disconnect')
    } else if (type === 'cancelled') m.alerts.push('question_expired')
  }
  async release(lane) {
    const slot = this.slots.get(lane)
    if (!slot) return
    slot.phase = null
    await slot.dsh.close()
    this.slots.delete(lane)
  }
  async session(p) {
    const file = prepare(this.db,this.state(p))
    this.persist()
    const lane = p.lane
    let slot = this.slots.get(lane)
    if (slot?.dsh.dead) { await this.release(lane); slot = null }
    if (!slot) {
      if (this.slots.size >= this.plan.maxParallel) {
        const idle = [...this.slots.entries()].find(([,v]) => v.phase && !live(this.state(v.phase)))
        need(idle, 'No free runtime slot')
        await this.release(idle[0])
      }
      const key = 'lane:' + lane
      const existing = this.db.sessions[key]
      const sid = existing || randomUUID()
      slot = { phase:p }
      slot.dsh = new Dsh(this.dir,p.cwd,sid,(...args) => this.event(slot,...args),this.route)
      this.slots.set(lane,slot)
      try { await slot.dsh.open(Boolean(existing),file) }
      catch (e) { await this.release(lane); throw e }
    } else {
      await slot.dsh.control('record',{file})
    }
    slot.phase = p
    this.memory.get(p.id).dsh = slot.dsh
    return slot.dsh
  }
  async dispatch(p, op, input) {
    const s = this.state(p)
    const isNew = op === 'send'
    if (isNew) need(this.ready(p),'Predecessor, concurrency or workspace lock')
    else if (op === 'repair') need(s.status === 'NEEDS_FIX' && s.repairs < 3,'Repair unavailable')
    else need(s.status === 'REVIEW' && s.reason === 'completed' && !s.verdict,'Reply only to an unreviewed question')
    const body = (isNew ? read(path.resolve(this.dir,p.brief)) : input)?.trim()
    need(body,'Missing Markdown')
    if (isNew) {
      this.reset(p)
      save(path.join(this.dir,p.id+'.baseline.json'),snapshot(p.cwd))
    }
    const previous = s.status
    this.mark(p,'STARTING',{ error:undefined })
    let dsh
    try { dsh = await this.session(p) }
    catch (e) { this.mark(p,previous,{error:e.message}); throw e }
    const m = this.memory.get(p.id)
    if (op === 'repair') s.repairs++
    const mid = randomUUID()
    const text = op === 'reply' ? body : [
      '# ' + p.id + ' · ' + (isNew ? '任务书' : '返修 ' + s.repairs) + ' · ' + mid,
      body, '允许修改的相对路径：' + JSON.stringify(p.writes),
      '验收要求：' + JSON.stringify(p.acceptance || []),
      '自检命令（参数数组）：' + JSON.stringify(p.checks.map(k => this.plan.checks[k].argv)),
      read(path.join(scripts,'../assets/instructions.md'))].join('\n\n')
    save(path.join(this.dir,mid+'.dispatch.json'),{ op,phase:p.id,text })
    m.end = null
    m.steer = null
    m.report = ''
    m.alerts = []
    m.last = Date.now()
    m.due = Date.now()+15000
    m.count = 0
    this.mark(p,'RUNNING',{ sid:dsh.sid, dispatch:mid, messageId:undefined, reason:undefined,
      turn:undefined,step:undefined,evidence:undefined,verdict:undefined })
    let enqueued = false
    const accepted = new Promise((resolve, reject) => {
      dsh.prompt(text,id => {
        enqueued = true
        this.db.sessions['lane:'+p.lane] = dsh.sid
        s.messageId = id
        this.persist()
        resolve({ id:p.id, sessionId:dsh.sid, messageId:id, repairs:s.repairs })
      }).then(() => {
        need(m.admitted.has(s.messageId) && m.end && !dsh.questions.size, 'Missing delivery or terminal')
        need(!m.steer || m.admitted.has(m.steer) || m.end.kind === 'aborted','Steer not admitted')
        const report = m.report
        save(path.join(this.dir,mid+'.result.json'),{ report,end:m.end })
        checkpoint(s,m.cot)
        this.mark(p,'REVIEW',{ reason:m.end.kind })
        m.alerts.push('finished')
      }).catch(e => {
        this.mark(p,'UNKNOWN',{error:e.message})
        m.alerts.push('uncertain')
        if (!enqueued) reject(e)
      })
    })
    return accepted
  }
  cot(p) {
    const m = this.memory.get(p.id), s = this.state(p)
    return { id:p.id, turn:s.turn, step:s.step, status:s.status,
      file:s.record ? path.join(this.db.archive.folder,s.record+'.txt') : undefined,
      reasoning:m.cot || null, streamGap:s.streamGap, steerAdmitted:m.steer ? m.admitted.has(m.steer) : undefined }
  }
  async watch(seconds = 100) {
    const until = Date.now()+Number(seconds)*1000
    need(Number.isFinite(until),'Invalid wait time')
    for (;;) {
      const events = []
      let running = false
      for (const p of this.phases) {
        const s = this.state(p), m = this.memory.get(p.id)
        if (!live(s)) continue
        const pending = [...(m.dsh?.questions.values() || [])].filter(q => !m.notified?.has(q.key))
        if (pending.length) {
          m.notified ??= new Set()
          for (const q of pending) m.notified.add(q.key)
          events.push({ id:p.id, requests:pending })
        }
        if (m.alerts.length) events.push({ id:p.id, events:m.alerts.splice(0), status:s.status, reason:s.reason })
        if (!busy(s)) continue
        running = true
        if (m.dsh?.questions.size) continue
        if (Date.now() >= m.due && m.cot.length !== m.readLength) {
          events.push(this.cot(p))
          m.readLength = m.cot.length
          m.due = Date.now() + (++m.count >= 2 ? 90000 : 45000)
        }
        if (Date.now() - m.last > 120000 && m.last !== m.stalled) {
          m.stalled = m.last
          events.push({ id:p.id, event:'no_activity_120s' })
        }
      }
      if (events.length || !running || Date.now() >= until) return { events, running }
      await sleep(200)
    }
  }

  async command(op, id, arg, input) {
    if (op === 'status') return this.status()
    if (op === 'watch') return this.watch(id)
    if (op === 'close') {
      need(!this.phases.some(x => busy(this.state(x))), 'Still running')
      await Promise.all([...this.slots.keys()].map(l => this.release(l)))
      return { closed:true }
    }
    const p = this.phases.find(x => x.id === id)
    need(p,'Unknown phase')
    const s = this.state(p), m = this.memory.get(id)
    if (['send','repair','reply'].includes(op)) return this.dispatch(p,op,input)
    if (op === 'cot') {
      need(live(s),'Use recall RUN_UUID ID for a previous phase')
      return this.cot(p)
    }
    if (op === 'report') {
      need(s.reason,'No completed report')
      return json(path.join(this.dir,s.dispatch+'.result.json'))
    }
    if (op === 'answer') {
      need(s.status === 'RUNNING' && m.dsh,'No live request')
      const { key, ...result } = JSON.parse(input)
      m.dsh.answer(key,result)
      return { answered:key }
    }
    if (op === 'steer' || op === 'cancel') {
      need(s.status === 'RUNNING' && s.turn != null && s.turn === Number(arg),'Stale turn')
      if (op === 'steer') {
        need(input?.trim() && !m.dsh.questions.size,'Use answer for pending questions')
        need(!m.steer || m.admitted.has(m.steer),'Previous steer still queued')
      }
      const result = await m.dsh.control(op,{ turn:s.turn, text:input })
      if (op === 'steer') {
        m.steer = result.messageId
        m.count = 0
        m.due = Date.now()+15000
        return { queued:m.steer, admitted:m.admitted.has(m.steer) }
      }
      if (s.status === 'RUNNING') this.mark(p,'STOPPING')
      return result
    }
    if (op === 'resume') {
      need(s.status === 'UNKNOWN' && (!this.slots.has(p.lane) || this.slots.get(p.lane).dsh.dead),'Restart controller or wait for disconnection first')
      need(this.db.sessions['lane:'+p.lane] === s.sid && s.sid,'No acknowledged session, inspect manually')
      this.mark(p,'STARTING')
      try {
        const dsh = await this.session(p)
        this.mark(p,'RUNNING')
        dsh.wait().then(() => {
          checkpoint(s,m.cot)
          this.mark(p,'RECONCILE')
          m.alerts.push('inspect_workspace')
        }).catch(e => this.mark(p,'UNKNOWN',{error:e.message}))
        return { restored:true, resent:false }
      } catch(e) { this.mark(p,'UNKNOWN',{error:e.message}); throw e }
    }
    if (op === 'reconcile') {
      need(s.status === 'RECONCILE' && input?.trim(),'Document actual workspace and delivery evidence')
      save(path.join(this.dir,s.dispatch+'.result.json'),{ report:input, recovered:true })
      this.mark(p,'REVIEW',{ reason:'reconciled',error:undefined })
      return { verifyRequired:true }
    }
    if (op === 'verify') {
      need(['REVIEW','TAKEOVER','VERIFIED'].includes(s.status),'Not ready for verification')
      const previous = s.status
      this.mark(p,'CHECKING')
      try {
        const result = await verify(this.plan,p,json(path.join(this.dir,id+'.baseline.json')))
        const evidence = randomUUID()
        const ok = result.ok && (s.takeover || ['completed','reconciled'].includes(s.reason))
        const record = { ...result, ok, evidence, id, dispatch:s.dispatch, repairs:s.repairs, reason:s.reason }
        save(path.join(this.dir,evidence+'.evidence.json'),record)
        this.mark(p,ok ? 'VERIFIED' : (s.takeover || s.repairs >= 3) ? 'TAKEOVER' : 'NEEDS_FIX',
          { evidence, verdict:ok, takeover:s.takeover || (!ok && s.repairs >= 3) })
        return { ...record, status:s.status }
      } catch(e) { this.mark(p,previous); throw e }
    }
    if (op === 'reject') {
      need(['REVIEW','VERIFIED'].includes(s.status) && input?.trim(),'Supply failure evidence')
      const takeover = Boolean(s.takeover || s.repairs >= 3)
      const evidence = randomUUID()
      save(path.join(this.dir,evidence+'.rejection.json'),{ id, dispatch:s.dispatch, failure:input })
      this.mark(p,takeover ? 'TAKEOVER' : 'NEEDS_FIX',{ takeover, evidence,verdict:false })
      return { status:s.status, repairs:s.repairs }
    }
    if (op === 'accept') {
      need(s.status === 'VERIFIED' && arg && s.evidence === arg,'Expected latest successful evidence ID')
      const result = json(path.join(this.dir,arg+'.evidence.json'))
      need(result.id === id && result.dispatch === s.dispatch && result.ok &&
        result.fingerprint === fingerprint(snapshot(p.cwd)),'Workspace changed. Run verify again')
      this.mark(p,'PASSED')
      this.reset(p)
      return this.status()
    }
    throw Error('Unknown command')
  }
}
