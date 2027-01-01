import { publicView } from './review/packet.mjs'
import { measurement } from './review/report.mjs'
import { Pool } from './dsh/pool.mjs'
import { observe, isShell } from './dsh/tools.mjs'
import { maintain, scrub } from './cache.mjs'
import { pytestTempDenied } from './results.js'
import { EventEmitter } from 'node:events'
import { codexCallback } from './callbacks/callback.mjs'
import { Store, type Obj } from './storage.js'
import { fingerprint } from './checks.mjs'
import { need } from './dsh/util.mjs'

export const live = (p: Obj) =>
  ['PREPARING', 'STARTING', 'RUNNING', 'QUESTION', 'VERIFYING', 'STOPPING'].includes(p.state)
const pauseStates = ['PAUSED', 'CANCELLED', 'RECOVERY_REQUIRED', 'API_ERROR', 'RUNTIME_ERROR']
export class Events {
  pool: Pool
  runs = new Map<string, Obj>()
  slots = new Map<string, Obj>()
  wake = new EventEmitter()
  waiting = new Set<string>()
  sending = new Set<string>()
  callback: any = codexCallback
  constructor(
    public store: Store,
    public ctx: Obj,
  ) {
    this.pool = new Pool(ctx.config.pool)
    for (const r of store.all()) {
      this.runs.set(r.id, r)
      for (const p of this.phases(r))
        if (live(p)) {
          for (const a of p.stats?.attempts || [])
            if (!a.endedAt) {
              a.status = 'INTERRUPTED'
              a.endedAt = null
              a.durationMs = null
            }
          p.state = 'RECOVERY_REQUIRED'
          this.emit(r, p, 'recovery_required', {
            message: 'Interrupted operation. Reconcile workspace and previous delivery before resuming.',
          })
        }
    }
    maintain(this)
    if (ctx.config.measurement?.finalizeOnNextOpen !== false)
      void (async () => {
        for (const r of this.runs.values())
          if (r.closed && !r.finalMeasurement && r.analysis) {
            await measurement(this, r, { detail: 'full' }).catch(() => {})
          }
      })()
  }
  phases(r: Obj): Obj[] {
    return [...(r.discovery ? [r.discovery] : []), ...Object.values<Obj>(r.phases)]
  }
  emit(r: Obj, p: Obj | undefined, kind: string, data: Obj = {}, notify = true, defer = false) {
    if (
      p &&
      r.completion &&
      ['review_ready', 'check_error', 'interrupted', 'recovery_required'].includes(kind) &&
      p.dispatch &&
      p.bundleSent !== p.dispatch
    ) {
      const reportId = p.report || p.pendingReport
      const bundle = {
        progress: this.store.publicUpdates(r.id, p.id, p.dispatch),
        report: reportId ? this.store.load(r.id, reportId) : undefined,
      }
      const opts = r.delivery || {}
      // Archive the unmodified public delivery even if the client asks for a view.
      data.deliveryId = this.store.put(r, p, 'deliveries', bundle)
      if (opts.report !== 'reference') {
        data.report = bundle.report
        if (opts.report === 'summary' || (opts.mode === 'semantic' && !opts.report)) {
          data.report = publicView(bundle.report, p.id === 'DISCOVERY')
          if (data.report !== bundle.report) data.reportView = 'semantic'
        }
      }
      if (opts.progress !== 'reference') {
        if (
          opts.progress === 'summary' ||
          (['compact', 'semantic'].includes(opts.mode) && opts.progress !== 'complete')
        ) {
          data.progress = bundle.progress.filter(
            (x: Obj) =>
              x.issue ||
              x.milestone ||
              /warn|fail|risk|block|issue|error|deviat|untested|not |skip|uncertain|unable|unresolved/i.test(
                x.text || '',
              ),
          )
          data.progressCount = bundle.progress.length
        } else data.progress = bundle.progress
      }
      if (
        data.inventory?.planning?.length &&
        opts.mode === 'semantic' &&
        r.view === 'agent' &&
        !opts.progress &&
        !opts.report
      ) {
        delete data.report
        delete data.progress
      }
      if (reportId) p.bundleSent = p.dispatch
    }
    this.store.log(r, p, kind, data, notify)
    if (notify && !defer) {
      this.wake.emit(r.id)
      this.schedule(r)
    }
  }
  schedule(r: Obj) {
    if (r.mode !== 'callback' || this.sending.has(r.id) || this.waiting.has(r.id) || r.closed) return
    this.sending.add(r.id)
    setTimeout(async () => {
      try {
        if (this.waiting.has(r.id) || r.closed) return
        const items = this.batch(r).filter((x) => !x.delivered)
        if (!items.length) return
        const ids = items.map((x) => x.seq)
        this.store.delivery(r.id, ids, 'SENDING')
        try {
          await this.callback({
            threadId: this.ctx.thread,
            output: { runId: r.id, events: items, ackThrough: ids.at(-1) },
          })
          this.store.delivery(r.id, ids, 'DELIVERED')
        } catch {
          this.store.delivery(r.id, ids, 'UNKNOWN')
          r.mode = 'long_wait'
          this.emit(r, undefined, 'delivery_unknown', {
            message: 'Callback acknowledgement missing. Poll dsh_wait once and reconcile by sequence.',
          })
        }
      } finally {
        this.sending.delete(r.id)
        if (r.mode === 'callback' && !this.waiting.has(r.id) && this.batch(r).some((x) => !x.delivered))
          this.schedule(r)
      }
    }, 200)
  }
  batch(r: Obj) {
    return this.store.getEvents(r.id)
  }
  scansForWait(p: Obj) {
    return ['PREPARING', 'VERIFYING'].includes(p.state) ? p.scan : undefined
  }
  async wait(r: Obj, a: Obj, signal?: AbortSignal, collect = false) {
    need(!this.waiting.has(r.id), 'A waiter is already registered')
    this.waiting.add(r.id)
    const stats = (r[collect ? 'collections' : 'waits'] ??= { calls: 0, empty: 0, elapsedMs: 0 })
    const start = Date.now()
    stats.calls++
    try {
      if (!this.batch(r).length && this.phases(r).some(live) && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            this.wake.off(r.id, done)
            signal?.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(
            done,
            1000 *
              Math.max(
                0,
                Math.min(
                  r.completion ? 3600 : 180,
                  a.timeoutSec ??
                    (r.completion ? Number(process.env.DSH_COLLECT_SEC) || undefined : undefined) ??
                    this.ctx.config.notifications?.longWaitSec ??
                    (Number(process.env.DSH_WAIT_SEC) || 45),
                ),
              ),
          )
          this.wake.once(r.id, done)
          signal?.addEventListener('abort', done, { once: true })
        })
      }
      const events = this.batch(r)
      this.store.delivery(
        r.id,
        events.map((e) => e.seq),
        'RETURNED',
      )
      stats.elapsedMs += Date.now() - start
      if (!events.length) stats.empty++
      this.store.save(r)
      const active = this.phases(r).filter(live)
      return {
        events,
        more:
          this.store.getEvents(r.id, true, events.at(-1)?.seq || 0, '', '', 1).length > 0 || undefined,
        ackThrough: events.at(-1)?.seq,
        active: active.length,
        pending: events.length
          ? undefined
          : active.map((p) => ({ phase: p.id, state: p.state, scan: this.scansForWait(p) })),
      }
    } finally {
      this.waiting.delete(r.id)
    }
  }
  progress(slot: Obj, v: Obj, important = false) {
    const { r, p } = slot
    const hash = fingerprint(v)
    if (p.lastHash === hash) {
      p.stats.duplicates++
      return
    }
    p.lastHash = hash
    slot.progressAt = Date.now()
    slot.since = 0
    slot.pending.push(v)
    if (r.completion || important || Date.now() >= slot.due) this.flush(slot)
  }
  flush(slot: Obj, defer = false) {
    if (!slot.pending.length) return
    const { r, p } = slot
    this.emit(r, p, 'progress', { updates: slot.pending.splice(0) }, !r.completion, defer)
    slot.due = Date.now() + 1000 * (this.ctx.config.supervision?.intervalSec ?? 120)
  }

  // Only match public shell results from this dispatch. Never archive commands or raw output.
  watchTemp(slot: Obj, k: string, d: Obj, resultId: any) {
    const { p, r, dsh } = slot
    if (p.id === 'DISCOVERY' || p.state !== 'RUNNING' || p.turn == null || slot.end || slot.retrySince)
      return
    if (k === 'tool/call' && isShell(d.name) && d.callId != null) {
      let cmd
      try {
        const args = typeof d.arguments === 'string' ? JSON.parse(d.arguments) : d.arguments
        cmd = args?.command ?? args?.cmd ?? args?.script
      } catch {
        return
      }
      if (typeof cmd === 'string' && /\bpytest\b/i.test(cmd)) slot.pytestCalls.add(d.callId)
      return
    }
    if (k !== 'tool/result' || !slot.pytestCalls.delete(resultId)) return
    const blocks = d.message?.content
    if (!Array.isArray(blocks)) return
    const output = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
    if (!pytestTempDenied(output) || /\b[1-9]\d* failed\b/i.test(output)) return
    p.stats.tempDenials = (p.stats.tempDenials || 0) + 1
    if (slot.tempAt) return this.stopTemp(slot)
    slot.tempAt = Date.now()
    this.emit(r, p, 'pytest_temp_denied', { action: 'handoff_requested' }, false)
    void dsh
      .control('steer', {
        turn: p.turn,
        text: 'Stop environment troubleshooting. Report the pytest temporary-directory denial and remaining work in your final report now. The supervisor handles isolated checks. Do not change permissions, request elevation or bypass fixtures.',
      })
      .catch(() => {})
  }
  stopTemp(slot: Obj) {
    if (slot.p.state !== 'RUNNING' || slot.end || slot.dsh.questions.size) return
    const { p, r } = slot
    p.state = 'STOPPING'
    this.store.save(r)
    void slot.dsh
      .control('cancel', { turn: p.turn })
      .catch(() => {})
      .then(async () => {
        if (this.slots.get(p.sid) !== slot) return
        await this.release(slot)
        if (p.state !== 'STOPPING') return
        p.state = 'RECOVERY_REQUIRED'
        p.failure =
          'Pytest temp diagnosis limit reached. Reconcile files and delivery, then resume only remaining work without sandbox pytest. Use the original supervisor checks.'
        this.emit(r, p, 'interrupted', { state: p.state, error: p.failure, received: !!slot.enqueued })
      })
  }
  onFrame(slot: Obj, type: string, value: any) {
    const { p, r, dsh } = slot
    if (this.slots.get(p.sid) !== slot || pauseStates.includes(p.state) || p.state === 'STOPPING') return
    slot.last = Date.now()
    slot.alert = false
    if (type === 'disconnect') {
      if (['STARTING', 'QUESTION', 'RUNNING'].includes(p.state))
        this.fail(slot, new Error('SDK disconnected'))
      return
    }
    if (type === 'request') {
      slot.waitingUser ??= Date.now()
      if (slot.tempAt) slot.questionAt ??= Date.now()
      const q = dsh.questions.get(value)
      p.state = 'QUESTION'
      const payload =
        q?.method === 'approval/request'
          ? { approval: true, request: q.params }
          : { questions: q?.params?.questions }
      this.emit(r, p, 'question', { key: value, ...payload })
      return
    }
    if (type === 'answered' || type === 'cancelled') {
      if (!dsh.questions.size) {
        if (slot.tempAt && slot.questionAt) slot.tempAt += Date.now() - slot.questionAt
        delete slot.questionAt
        if (slot.waitingUser) {
          slot.userMs = (slot.userMs || 0) + Date.now() - slot.waitingUser
          delete slot.waitingUser
        }
        p.state = 'RUNNING'
      }
      this.emit(r, p, type, { key: value }, type === 'cancelled')
      return
    }
    if (type !== 'event') return
    const { type: k, data: d } = value
    if (k === 'turn/start') {
      p.turn = d.turn
      slot.pytestCalls.clear()
      slot.tempAt = 0
      slot.candidate = ''
      slot.end = undefined
      this.store.save(r)
    }
    if (d.turn != null && p.turn != null && d.turn !== p.turn) return
    if (k === 'step/start') {
      const supervision = this.ctx.config.supervision || {}
      if (
        dsh.control &&
        slot.since >= (supervision.toolCountHint ?? 15) &&
        !slot.retrySince &&
        !slot.tempAt &&
        slot.lastHint !== p.turn &&
        p.turn != null &&
        Date.now() - (slot.progressAt || 0) > (supervision.intervalSec ?? 120) * 1000
      ) {
        slot.lastHint = p.turn
        void dsh
          .control('steer', {
            turn: p.turn,
            text: 'At the next natural boundary, post a short factual English milestone with supervisor_progress if work remains. Continue the original brief.',
          })
          .catch(() => {})
      }
      if (slot.candidate) this.progress(slot, { text: slot.candidate })
      slot.candidate = ''
      p.step = d.step
    }
    if (k === 'assistant/message') {
      p.stats.models++
      if (d.usage || d.message.usage) {
        const usage = d.usage || d.message.usage
        const totals = (p.stats.tokens ??= { samples: 0 })
        totals.samples++
        totals.counts ??= {}
        for (const key of [
          'inputTokens',
          'cacheReadTokens',
          'cacheWriteTokens',
          'outputTokens',
          'reasoningTokens',
          'totalTokens',
        ])
          if (Number.isSafeInteger(usage[key])) {
            totals[key] = (totals[key] ?? 0) + usage[key]
            totals.counts[key] = (totals.counts[key] ?? 0) + 1
          }
      }
      const text = d.message.content
        .filter((b: Obj) => b.type === 'text' && typeof b.text === 'string')
        .map((b: Obj) => b.text)
        .join('')
        .trim()
      if (slot.candidate) this.progress(slot, { text: slot.candidate })
      slot.candidate = text
    }
    if (k === 'tool/call') {
      p.stats.tools++
      slot.since++
      if (slot.candidate) {
        this.progress(slot, { text: slot.candidate })
        slot.candidate = ''
      }
      if (d.name === 'supervisor_progress') {
        try {
          const a = typeof d.arguments === 'string' ? JSON.parse(d.arguments) : d.arguments
          const data: Obj = {}
          for (const f of ['milestone', 'completed', 'current', 'next', 'issue'])
            if (typeof a[f] === 'string') data[f] = a[f]
          if (data.milestone && data.completed) slot.calls.set(d.callId, data)
        } catch {}
      }
    }
    const resultId = d.message?.toolCallId ?? d.message?.source?.callId ?? d.callId
    observe(slot, k, d, resultId)
    if (k === 'tool/call' || k === 'tool/result') this.watchTemp(slot, k, d, resultId)
    if (k === 'tool/result' && slot.calls.has(resultId)) {
      const update = slot.calls.get(resultId)
      slot.calls.delete(resultId)
      if (!d.isError && !d.error && !d.message?.isError && d.result?.isError !== true)
        this.progress(slot, update, !!update.issue)
    }
    if (k === 'user/message' && d.id) slot.admitted.add(d.id)
    if (k === 'user/message' && d.id === p.steer && p.steer) {
      p.admitted = p.steer
      this.emit(r, p, 'steer_admitted', { id: p.steer }, !r.completion)
    }
    if (k === 'llm/retry') {
      p.stats.retries++
      slot.retrySince ??= Date.now()
      this.emit(r, p, 'retry', { count: p.stats.retries }, false)
    }
    if (['assistant/message', 'tool/call'].includes(k) && slot.retrySince) {
      slot.retrySince = null
      slot.warned = false
      delete r.degraded
      this.store.save(r)
    }
    if (k === 'turn/end') {
      slot.end = d.reason?.kind
      if (slot.end === 'completed' && slot.candidate) {
        p.pendingReport = this.store.put(r, p, 'reports', slot.candidate)
        this.store.save(r)
      }
    }
  }
  tick() {
    void this.pool.sweep()
    for (const slot of this.slots.values()) {
      const { r, p } = slot
      if (p.state !== 'RUNNING') continue
      const now = Date.now(),
        cfg = this.ctx.config.recovery || {}
      if (
        slot.tempAt &&
        !slot.end &&
        !slot.retrySince &&
        now - slot.tempAt >= (cfg.tempHandoffSec ?? 60) * 1000
      ) {
        this.stopTemp(slot)
        continue
      }
      if (now >= slot.due) this.flush(slot)
      const delay = now - (slot.retrySince || slot.last)
      if (delay > (cfg.degradedAfterSec ?? 120) * 1000 && !slot.warned) {
        slot.warned = true
        if (slot.retrySince) {
          r.degraded = true
          this.emit(r, p, 'degraded', { retries: p.stats.retries }, false)
        }
      }
      if (delay > (cfg.pauseAfterSec ?? 300) * 1000 && !slot.alert) {
        slot.alert = true
        if (slot.retrySince) {
          this.fail(slot, Error('API retry window exhausted'), true)
        } else
          this.emit(r, p, 'stalled', {
            message: 'No SDK activity. Inspect runtime status before cancelling a long command.',
          })
      }
    }
  }
  fail(slot: Obj, error: any, api = false) {
    const { r, p } = slot
    if (this.slots.get(p.sid) !== slot || pauseStates.includes(p.state) || p.state === 'STOPPING') return
    this.flush(slot, true)
    const server = api || slot.retrySince || /\b(429|50[0234]|401|403)\b/.test(String(error))
    p.state = server ? 'API_ERROR' : slot.enqueued ? 'RECOVERY_REQUIRED' : 'RUNTIME_ERROR'
    if (server) r.degraded = true
    p.failure = server
      ? 'Check service availability and authentication.'
      : scrub(String(error.message || error))
    this.emit(r, p, 'interrupted', { state: p.state, error: p.failure, received: !!slot.enqueued })
    void this.release(slot)
  }
  endExecution(slot: Obj, status: string) {
    if (slot.timed || !slot.p.startedAt) return
    slot.timed = true
    const p = slot.p,
      endedAt = Date.now()
    const userMs = (slot.userMs || 0) + (slot.waitingUser ? endedAt - slot.waitingUser : 0)
    const durationMs = endedAt - p.startedAt
    p.stats.executionMs = (p.stats.executionMs || 0) + Math.max(0, durationMs - userMs)
    p.stats.userWaitMs = (p.stats.userWaitMs || 0) + userMs
    ;(p.stats.executions ??= []).push({
      operation: 'execution',
      startedAt: p.startedAt,
      endedAt,
      durationMs,
      userMs,
      status,
      dispatch: p.dispatch,
    })
    this.store.save(slot.r)
  }
  async release(slot: Obj, reuse = false) {
    this.endExecution(slot, slot.p.state)
    if (this.slots.get(slot.p.sid) === slot) this.slots.delete(slot.p.sid)
    await (reuse ? this.pool.release(slot.dsh) : slot.dsh.close()).catch(() => {})
  }
}
