import { scopeBlock } from './review/receipts.mjs'
import { validateTargets } from './review/contracts.mjs'
import { preflight } from './verification/command.mjs'
import { actions, outcome, removable } from './lifecycle/states.mjs'
import { readFacts, confirmedFacts } from './planning/facts.mjs'
import { inventoryBrief } from './planning/compiler.mjs'
import { prepare as prepareCopy, verifySource, reconcile } from './workspace/prepare.mjs'
import { legacy } from './legacy.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Events, live } from './events.js'
import { Store, uid, valid, page, type Obj } from './storage.js'

import { need, json, save, routing } from './dsh/util.mjs'
import { discovery, phaseState, planFor, prompt, brief } from './plan.js'
import {
  snapshot,
  changes,
  conflict,
  fingerprint,
  verify,
  within,
  baseline,
  checkBaseline,
  checkTimeout,
} from './checks.mjs'
import { baselineRefs, attemptRefs, enrich, evidenceView } from './evidence.mjs'
import { canonical, runnerKey } from './review/canonical.mjs'
import { resolveRequest, reference, consumes } from './host/context.mjs'
import { present } from './presentation/render.mjs'
import { deliver, received, focusDelivery } from './review/receipts.mjs'
import { mergeDraft, partialReview } from './review/drafts.mjs'
import { approve, correction } from './review/decision.mjs'
import { gapPlan } from './verification/cases.mjs'
import { replay, probe, acceptance } from './verification/replay.mjs'
import { measurement, report as generateReport, exportReport } from './review/report.mjs'
import { inspect } from './review/inspect.mjs'
import { storage, maintain, scrub } from './cache.mjs'
import { usage, compareIds } from './usage.mjs'

function recordIssues(r: Obj, issues?: Obj[]) {
  if (!r || !issues?.length || r.closed) return
  const list = (r.hostIssues ??= [])
  for (const i of issues) {
    const item = {
      type: scrub(i.type),
      tool: i.tool ? scrub(i.tool) : undefined,
      detail: scrub(i.detail),
    }
    const existing = list.find(
      (x: Obj) => x.type === item.type && x.tool === item.tool && x.detail === item.detail,
    )
    if (existing) {
      existing.count = (existing.count || 1) + 1
      existing.last = Date.now()
    } else list.push({ ...item, count: 1, first: Date.now(), last: Date.now() })
  }
}
const guidance: Record<string, string> = {
  PYTEST_TEMP_DENIED:
    'Isolated pytest temp access denied. Check runner access and retry dsh_review with fixtures intact.',
  TEMP_PREFLIGHT: 'Check write access to supervisor history, then retry dsh_review.',
  CHECK_TIMEOUT: 'Check runtime limits and rerun dsh_review with a suitable timeout.',
  RUNNER_START: 'Check the executable path and working directory, then rerun dsh_review.',
  TEST_SETUP_OR_REPORT:
    'Inspect the failing setup or missing report in evidence. Preserve fixtures and resolve the cause before rechecking.',
  NO_TESTS: 'Check test selection and executable. Require positive test collection.',
  PASS_PATTERN: 'Inspect the required output pattern and runner output before rechecking.',
  RUNNER_EXIT: 'Inspect the runner exit and evidence before rechecking.',
  INCOMPLETE_RETRY:
    'The retry lost coverage. Restore test selection and investigate skipped cases before rechecking.',
}
const confirmed = (p: Obj) => p.state === 'ACCEPTED'
const successor = (r: Obj, p: Obj): Obj => {
  while (p.state === 'SUPERSEDED') p = r.phases[p.successor]
  return p
}
const resolved = (r: Obj, p: Obj) => confirmed(successor(r, p)) || removable(r, p)
const held = (p: Obj) =>
  (p.state === 'READY' && !!p.transferPending) ||
  !['READY', 'ACCEPTED', 'CANCELLED', 'SUPERSEDED'].includes(p.state)
const join = path.join
export class Engine extends Events {
  factory: any = (...args: any[]) => Reflect.apply(this.pool.acquire, this.pool, args)
  busy = false
  route = routing()
  spec(r: Obj, p: Obj): Obj {
    return p.id === 'DISCOVERY'
      ? { ...discovery, cwd: r.workspace }
      : r.plan.phases.find((s: Obj) => s.id === p.id)
  }
  status(r: Obj) {
    return {
      runId: r.id,
      taskId: r.taskId || r.id,
      mode: r.mode,
      view: r.view,
      revision: r.rev,
      model: r.model,
      provider: r.provider,
      state: r.closed
        ? 'DONE'
        : r.degraded
          ? 'DEGRADED'
          : r.discovery && !confirmed(r.discovery)
            ? 'DISCOVERY'
            : !r.plan
              ? 'PLANNING'
              : Object.values<Obj>(r.phases).every((p) => resolved(r, p))
                ? 'FINAL_REVIEW'
                : 'IMPLEMENTATION',
      phases: this.phases(r).map((p) => ({
        id: p.id,
        state: p.state,
        allowedActions: actions(p),
        delivery: p.deliveryRef,
        repairs: p.repairs,
        successor: p.successor,
        inheritedFrom: p.inheritedFrom,
        turn: p.turn,
        canSteer: p.state === 'RUNNING' && p.turn != null && this.slots.get(p.sid)?.p === p,
        sessionId: p.sid,
        dispatchId: p.dispatch,
        steer: p.steer && { id: p.steer, admitted: p.steer === p.admitted },
        reportId: p.report || p.pendingReport,
        evidenceId: p.evidence,
        error: p.failure,
        scan: p.scan,
        questions: [...(this.slots.get(p.sid)?.dsh.questions.keys() || [])],
        progressAvailable: !!p.lastHash,
      })),
      ready: this.phases(r)
        .filter((p) => p.id !== 'DISCOVERY' && this.ready(r, p))
        .map((p) => p.id),
    }
  }
  ready(r: Obj, p: Obj) {
    if (r.closed || r.degraded || p.state !== 'READY') return false
    const spec = this.spec(r, p)
    if (!spec.after.every((id: string) => resolved(r, r.phases[id]))) return false
    let total = 0
    for (const run of this.runs.values())
      for (const other of this.phases(run).filter(held)) {
        if (other === p) continue
        total++
        if (
          conflict(
            { ...this.spec(run, other), lane: run.id + ':' + this.spec(run, other).lane },
            { ...spec, lane: r.id + ':' + spec.lane },
          )
        )
          return false
      }
    return total < 4 && this.phases(r).filter((q) => q !== p && held(q)).length < r.maxParallel
  }
  async begin(a: Obj) {
    need(!a.taskId || valid(a.taskId), 'Invalid taskId')
    need(!a.startDiscovery || a.discovery !== 'skip', 'Cannot start skipped discovery')
    const root = fs.realpathSync(this.store.root)
    const legacyData = a.legacyRunDir ? legacy(a.legacyRunDir, this.ctx.thread) : undefined
    const sdkHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const profile = path.join(sdkHome, 'profiles', 'sdk')
    for (const file of [profile, path.join(profile, 'cordis.yml')]) {
      try {
        fs.accessSync(file, fs.constants.R_OK)
      } catch (e: any) {
        if (e.code !== 'ENOENT') throw Error('SDK profile not readable: ' + e.code)
      }
    }
    for (const w of [a.workspace, ...(a.workspaces || [])].map((v: string) => fs.realpathSync(v)))
      need(
        fs.statSync(w).isDirectory() && !within(w, root) && !within(root, w),
        'Use a workspace separate from history',
      )
    need(a.goal?.trim(), 'Specify a goal')
    const id = uid(),
      dir = join(root, id),
      complex = a.complexity !== 'simple'
    const maxParallel = a.maxParallel ?? this.ctx.config.execution?.maxParallel ?? 4
    need(
      Number.isInteger(maxParallel) && maxParallel > 0 && maxParallel <= 4,
      'maxParallel must be 1..4',
    )
    const discover =
      a.startDiscovery || a.discovery === 'required' || (complex && a.discovery !== 'skip')
    if (complex && !discover) need(a.knownFacts?.trim(), 'Supply verified facts to skip discovery')
    const copy = prepareCopy(a, root)
    const workspace = copy?.workspace || fs.realpathSync(a.workspace)
    const roots = [workspace, ...(a.workspaces || []).map((v: string) => fs.realpathSync(v))]
    const r: Obj = {
      id,
      taskId: a.taskId || id,
      dir,
      workspace,
      roots,
      goal: a.goal,
      view: a.view || 'structured',
      review: { ...this.ctx.config.review },
      reporting: { ...this.ctx.config.reporting, ...a.reporting },
      analysis: { ...this.ctx.config.analysis, ...a.analysis },
      verification: { ...this.ctx.config.verification, ...a.verification },
      delivery: {
        mode: this.ctx.config.review?.delivery || 'semantic',
        ...this.ctx.config.delivery,
        ...a.delivery,
      },
      complex,
      maxParallel,
      rev: 0,
      phases: {},
      sessions: {},
      created: Date.now(),
      mode: 'long_wait',
      model: this.route.model,
      provider: this.route.provider,
      routeKey: fingerprint(this.route),
    }
    if (discover) r.discovery = phaseState(discovery)
    if (this.ctx.config.verification?.requireAllPassed) r.verification.requireAllPassed = true
    const desired = a.notificationMode || this.ctx.config.notifications?.mode || 'auto'
    r.completion = desired !== 'long_wait'
    if (desired === 'auto' || desired === 'completion') r.mode = 'completion'
    else if (desired === 'manual') r.mode = 'manual'
    else if (
      !['long_wait'].includes(desired) &&
      process.env.CODEX_THREAD_ID &&
      this.ctx.thread === process.env.CODEX_THREAD_ID
    ) {
      try {
        await this.callback({ threadId: this.ctx.thread, check: true }, { timeoutMs: 4000 })
        r.mode = 'callback'
      } catch {
        r.mode = 'completion'
        r.fallback = 'Local Codex proxy unavailable. Collect on the dispatch call.'
      }
    }
    if (desired === 'callback' && r.mode === 'long_wait') r.mode = 'completion'
    fs.mkdirSync(dir, { mode: 0o700 })
    if (copy) r.copyId = this.store.put(r, undefined, 'source_manifest', copy)
    if (legacyData) r.legacyId = this.store.put(r, undefined, 'legacy', legacyData)
    maintain(this)
    this.runs.set(id, r)
    this.emit(r, undefined, 'created', {}, false)
    return {
      ...this.status(r),
      version: '2.11.0',
      fresh: true,
      taskId: r.taskId,
      prepared: copy
        ? {
            workspace,
            files: Object.keys(copy.files).length,
            missingDependencies: copy.missing,
            bytes: copy.size,
            excluded: copy.excludedPaths.length,
            artifact: r.copyId,
          }
        : undefined,
      collectOnDispatch: r.mode === 'completion' && Number(process.env.DSH_COLLECT_SEC) > 0,
      legacyArtifactId: r.legacyId,
      fallback: r.fallback,
      capabilities: {
        inspect: true,
        inspectFallback: 'dsh_read kind inspect',
        sourceRanges: 'objects',
        groupedReviews: true,
        evidenceBundles: true,
        failureSelectors: true,
        automaticProbeReplay: r.verification?.reuseVerifiedProbes !== false,
        probe: true,
        baselineReplay: true,
        incrementalReview: true,
        reportExport: true,
        questions: true,
        steer: true,
        progress: 'public',
        sdk: 'checked on first dispatch',
      },
    }
  }
  plan(r: Obj, a: Obj) {
    need(!r.discovery || confirmed(r.discovery), 'Review and accept discovery before planning')
    let draft = a.plan ?? r.draft
    if (['append_phase', 'patch_phase', 'patch_check'].includes(a.action)) {
      need(a.expectedRevision === r.rev && r.plan && !a.plan, 'Specify current revision and a patch')
      draft = structuredClone(r.plan)
      if (a.action === 'append_phase') draft.phases.push(a.phase)
      else if (a.action === 'patch_phase') {
        const item = draft.phases.find((x: Obj) => x.id === a.phaseId)
        need(
          item && a.phase && (!a.phase.id || a.phase.id === item.id),
          'Specify a known phase and patch',
        )
        if (item.compiled && !a.phase.markdown) delete item.markdown
        Object.assign(item, a.phase)
      } else {
        need(valid(a.checkId) && a.check, 'Specify checkId and check')
        draft.checks ??= {}
        draft.checks[a.checkId] = { ...draft.checks[a.checkId], ...a.check }
      }
    }
    if (a.action === 'create_draft' || a.action === 'put_phase') {
      if (a.action === 'create_draft')
        r.draft = structuredClone(draft || { requirements: [], phases: [] })
      else {
        need(r.draft && a.phase?.id, 'Create a draft and provide phase')
        r.draft.phases = r.draft.phases.filter((p: Obj) => p.id !== a.phase.id).concat(a.phase)
      }
      this.store.save(r)
      return { draft: r.draft.phases.map((p: Obj) => p.id) }
    }
    need(draft, 'Missing plan')
    const plan = planFor(r, draft)
    const warnings = preflight(plan)
    if (a.action === 'validate') return { valid: true, warnings }
    need(!this.phases(r).some(live), 'Wait for active phases before revising the plan')
    const phases = Object.fromEntries(
      plan.phases.map((spec: Obj) => [spec.id, r.phases[spec.id] ?? phaseState(spec)]),
    )
    const artifact = this.store.put(r, undefined, 'plans', plan)
    for (const spec of plan.phases)
      if (!phases[spec.id].dispatch)
        phases[spec.id].briefId = this.store.put(r, spec, 'briefs', spec.markdown)
    Object.assign(r, { rev: r.rev + 1, plan, phases, planId: artifact, draft: undefined })
    recordIssues(
      r,
      warnings.map((x) => ({ type: x.code, tool: 'plan', detail: x.key + ' ' + x.message })),
    )
    this.emit(r, undefined, 'planned', { revision: r.rev, artifact, warnings }, false)
    return { ...this.status(r), warnings }
  }
  async start(r: Obj, p: Obj, action: string, extra = '') {
    const spec = this.spec(r, p)
    if (action === 'resume') need(!this.slots.has(p.sid), 'Previous session still attached')
    need(
      !r.degraded &&
        !Array.from(this.runs.values()).some(
          (v) => v.degraded && v.routeKey === r.routeKey && !v.closed,
        ),
      'Route paused. Reconcile API recovery first.',
    )
    need(fingerprint(this.route) === r.routeKey, 'Route changed. Restore the original route to resume.')
    const repair = action === 'repair'
    if (repair) need(p.state === 'NEEDS_FIX' && p.repairs < 3, 'Repair not allowed')
    if (action === 'dispatch' || action === 'discover')
      need(this.ready(r, p), 'Phase blocked by dependency, state or workspace lease')
    const body = p.id === 'DISCOVERY' ? p.discoveryBrief : spec.markdown
    const text = prompt(
      r,
      spec,
      body,
      extra,
      spec.after.map((id: string) => successor(r, r.phases[id]).handoff).filter(Boolean),
    )
    delete r.cancelledAt
    const original = p.state
    delete p.pausedFrom
    p.message = null
    const dispatch = uid()
    p.priorDispatch = p.dispatch
    const previousRef = p.deliveryRef
    p.dispatch = dispatch
    p.deliveryRef = undefined
    p.previous = original
    p.failure = null
    if (p.transferPending) need(p.repairs < 3, 'Repair limit reached')
    if (p.baseline) {
      try {
        const snap = await this.scan(p, spec, true)
        if (action === 'repair' && p.evidence)
          need(
            this.store.load(r.id, p.evidence).fingerprint === fingerprint(snap),
            'Workspace changed. Recheck before repair.',
          )
        attemptRefs(this.store, r, p, spec, snap)
      } catch (error) {
        p.dispatch = p.priorDispatch
        p.deliveryRef = previousRef
        throw error
      }
      return this.launch(r, p, spec, action, text, dispatch)
    }
    // A receipt only confirms a durable queue entry. Delivery remains a separate event.
    p.state = 'PREPARING'
    this.emit(r, p, 'preparing', { action }, false)
    void this.prepare(r, p, spec, action, text, dispatch).catch((error) => {
      if (p.dispatch !== dispatch || !['PREPARING', 'STARTING'].includes(p.state)) return
      p.state = 'RECOVERY_REQUIRED'
      p.failure = scrub(String(error.message || error))
      this.emit(r, p, 'interrupted', {
        state: p.state,
        error: p.failure,
        received: false,
        next: 'Resolve the workspace issue, reconcile and resume. If READY, dispatch again. Do not implement locally.',
      })
    })
    return { id: p.id, state: 'PREPARING', dispatchId: dispatch, delivery: 'queued', mode: r.mode }
  }
  verifying = new Set<Obj>()
  scans = new Map<Obj, AbortController>()
  async scan(p: Obj, spec: Obj, stable = false) {
    const op = new AbortController()
    need(!this.scans.has(p), 'A scan is still active')
    this.scans.set(p, op)
    p.scan = { stage: 'starting' }
    try {
      const result = await snapshot(spec.cwd, {
        config: this.ctx.config.workspace || {},
        writes: spec.writes,
        stable,
        signal: op.signal,
        onProgress: (status: Obj) => {
          p.scan = status
        },
      })
      if (op.signal.aborted) throw Error('Scan cancelled')
      p.stats.scans = (p.stats.scans || 0) + 1
      p.stats.hashBytes = (p.stats.hashBytes || 0) + p.scan.bytes
      p.stats.scanMs = (p.stats.scanMs || 0) + p.scan.elapsedMs
      return result
    } finally {
      if (p.scan.stage !== 'done') p.scan.stage = op.signal.aborted ? 'cancelled' : 'failed'
      this.scans.delete(p)
    }
  }
  async prepare(r: Obj, p: Obj, spec: Obj, action: string, text: string, dispatch: string) {
    const active = () => p.state === 'PREPARING' && p.dispatch === dispatch
    const scan = () => {
      need(active(), 'Preparation interrupted')
      return this.scan(p, spec, true)
    }
    const snap = spec.checks.some((k: string) => r.plan.checks[k].baseline)
      ? await baseline(r.dir, r.plan, spec, scan)
      : await scan()
    if (!active()) return
    validateTargets(spec, snap)
    if (p.id !== 'DISCOVERY') checkBaseline(r.dir, r.plan, spec, snap)
    r.snapshotPolicy = {
      maxSnapshotFileMB: this.ctx.config.storage?.maxSnapshotFileMB,
      maxRunSnapshotMB: this.ctx.config.storage?.maxRunSnapshotMB,
      minFreeDiskGB: this.ctx.config.storage?.minFreeDiskGB,
      maxCacheGB: this.ctx.config.storage?.maxCacheGB,
    }
    baselineRefs(this.store, r, p, spec, snap)
    p.baseline = this.store.put(r, p, 'baseline', snap)
    await this.launch(r, p, spec, action, text, dispatch)
  }
  async launch(r: Obj, p: Obj, spec: Obj, action: string, text: string, dispatch: string) {
    const repair = action === 'repair' || (!!p.transferPending && !p.extensionOnly)
    p.state = 'STARTING'
    const samePhase =
      (['repair', 'reply', 'resume'].includes(action) || !!p.transferPending) &&
      !!p.sid &&
      r.sessions[spec.lane] === p.sid
    const resume =
      samePhase &&
      !(repair && (p.lastModels || 0) >= (this.ctx.config.execution?.freshRepairAfterModels ?? Infinity))
    p.sid = resume ? p.sid : uid()
    if (!resume || p.modelStart == null) p.modelStart = p.stats.models
    need(!this.slots.has(p.sid), 'Previous worker still attached')
    const briefId = this.store.put(r, p, 'dispatches', text)
    Object.assign(p, {
      dispatch,
      briefId,
      turn: null,
      commands: [],
      operations: {},
      report: null,
      pendingReport: null,
      reported: false,
      evidence: null,
      failure: null,
      lastHash: null,
      startedAt: Date.now(),
      steer: null,
    })
    const slot: Obj = {
      r,
      p,
      pending: [],
      calls: new Map(),
      pytestCalls: new Set(),
      admitted: new Set(),
      last: Date.now(),
      progressAt: Date.now(),
      due:
        p.id === 'DISCOVERY' ? Date.now() + (this.ctx.config.supervision?.intervalSec ?? 120) * 1000 : 0,
      since: 0,
    }
    this.slots.set(p.sid, slot)
    this.emit(r, p, 'starting', { action, briefId }, false)
    try {
      const d = (slot.dsh = this.factory(
        r.dir,
        spec.cwd,
        p.sid,
        (t: string, v: any) => this.onFrame(slot, t, v),
        this.route,
      ))
      const worker = await d.open(resume)
      if (worker?.poolStatus) {
        slot.dsh = worker
        const pool = (p.stats.pool ??= { cold: 0, hit: 0, fallback: 0, openMs: 0 })
        pool[worker.poolStatus]++
        pool.openMs += worker.openMs
      }
      if (this.slots.get(p.sid) !== slot) {
        await slot.dsh.close()
        throw Error('Startup interrupted')
      }
      p.state = 'RUNNING'
      this.store.save(r)
      await new Promise<void>((resolve, reject) => {
        slot.dsh
          .prompt(text, (message: string) => {
            slot.enqueued = true
            if (repair) {
              p.repairs++
            }
            delete p.transferPending
            r.sessions[spec.lane] = p.sid
            p.message = message
            this.emit(r, p, 'received', { action, repairs: p.repairs }, false)
            resolve()
          })
          .then(() => this.complete(slot))
          .catch((e: any) => {
            this.fail(slot, e)
            reject(e)
          })
      })
      return { id: p.id, state: p.state, dispatchId: dispatch, delivery: 'confirmed', mode: r.mode }
    } catch (e) {
      this.fail(slot, e)
      throw e
    }
  }
  async complete(slot: Obj) {
    const { p, r } = slot
    if (this.slots.get(p.sid) !== slot || p.state === 'STOPPING') return
    if (slot.end !== 'completed' || !slot.candidate || slot.dsh.questions.size) {
      this.flush(slot)
      this.fail(slot, Error('No completed root turn with a final report. Check the original session.'))
      return
    }
    // Keep final progress in history and return it with the review, without an extra wake-up.
    this.flush(slot, true)
    p.lastModels = p.stats.models - p.modelStart
    p.report = p.pendingReport || this.store.put(r, p, 'reports', slot.candidate)
    delete p.pendingReport
    this.endExecution(slot, 'COMPLETED')
    p.state = 'VERIFYING'
    this.store.save(r)
    await this.release(slot, true)
    if (p.state === 'VERIFYING') await this.review(r, p, p.runner, true)
  }
  queueReview(r: Obj, p: Obj, override?: Obj) {
    need(
      ['REVIEW', 'CHECK_ERROR', 'TIMEOUT', 'TAKEOVER', 'NEEDS_FIX', 'VERIFYING'].includes(p.state),
      'Review unavailable in current state',
    )
    if (override) {
      const changes: Obj = {}
      for (const [id, c] of Object.entries<any>(override)) {
        const old = r.plan.checks[id]
        need(
          this.spec(r, p).checks.includes(id) && old && !old.baseline,
          'Use the original baseline check',
        )
        const next = { ...old, ...c }
        checkTimeout(next)
        need(
          Object.keys(c).every(
            (k) => k === 'timeoutSec' || JSON.stringify(c[k]) === JSON.stringify(old[k]),
          ),
          'Preserve the original runner, selection, coverage and assertions. Only timeoutSec may change.',
        )
        changes[id] = next
      }
      p.runner = { ...p.runner, ...changes }
      this.store.put(r, p, 'check_revisions', p.runner)
    }
    void this.review(r, p, p.runner, true)
    return { state: 'VERIFYING', phaseId: p.id, dispatchId: p.dispatch }
  }
  async review(r: Obj, p: Obj, override?: Obj, auto = false) {
    need(
      ['VERIFYING', 'CHECK_ERROR', 'TIMEOUT', 'REVIEW', 'TAKEOVER', 'NEEDS_FIX'].includes(p.state),
      'Review unavailable in current state',
    )
    const spec = this.spec(r, p)
    p.state = 'VERIFYING'
    p.failure = null
    const dispatch = p.dispatch
    const started = Date.now(),
      base = !!p.forceBaseline
    delete p.forceBaseline
    const attempt: Obj = {
      startedAt: started,
      started,
      operation: base ? 'baseline' : 'verification',
      dispatch,
    }
    ;(p.stats.attempts ??= []).push(attempt)
    this.verifying.add(p)
    this.store.save(r)
    try {
      const plan = override ? { ...r.plan, checks: { ...r.plan.checks, ...override } } : { ...r.plan }
      if (r.verification?.recordTestProgress === false)
        plan.checks = Object.fromEntries(
          Object.entries<Obj>(plan.checks || {}).map(([k, c]) => [k, { ...c, recordProgress: false }]),
        )
      const checkStart = Date.now()
      let evidence: Obj
      if (base) {
        const current = await this.scan(p, spec)
        evidence = this.store.load(r.id, p.evidence)
        need(
          evidence.dispatch === dispatch &&
            evidence.fingerprint === fingerprint(current) &&
            !evidence.partial,
          'Cannot reuse stale verification. Recheck.',
        )
        need(
          evidence.runner === fingerprint(runnerKey(spec.checks.map((k: string) => plan.checks[k]))),
          'Check definition changed. Recheck.',
        )
        evidence.after = current
        attempt.reusedCurrent = true
      } else
        evidence = await verify(
          plan,
          spec,
          this.store.load(r.id, p.baseline),
          r.dir,
          () => {
            need(p.state === 'VERIFYING' && p.dispatch === dispatch, 'Verification interrupted')
            return this.scan(p, spec)
          },
          p.origin || p.id,
        ).catch((err: any) => {
          if (err.partial) return { ...err.partial, partial: true }
          throw err
        })
      evidence.runner = fingerprint(runnerKey(spec.checks.map((k: string) => plan.checks[k])))
      if (evidence.results.some((x: Obj) => x.expired || x.checkError)) evidence.partial = true
      if (p.state !== 'VERIFYING' || dispatch !== p.dispatch) return { state: p.state }
      if (
        !evidence.partial &&
        spec.checks.length &&
        evidence.results.some((x: Obj) => x.tests?.failed)
      ) {
        const t = Date.now()
        await replay(this, r, p, spec, evidence, plan, base)
        const elapsed = Date.now() - t
        attempt.baselineMs = elapsed
        p.stats.baselineMs = (p.stats.baselineMs || 0) + elapsed
        p.stats.checkMs = (p.stats.checkMs || 0) - elapsed
        delete p.forceBaseline
        need(
          evidence.fingerprint === fingerprint(await this.scan(p, spec)),
          'Workspace drift during baseline verification',
        )
      }
      p.stats.checkMs = (p.stats.checkMs || 0) + Date.now() - checkStart
      p.stats.verificationMs = (p.stats.verificationMs || 0) + Date.now() - checkStart
      p.stats.checkRetries =
        (p.stats.checkRetries || 0) + evidence.results.filter((v: Obj) => v.attempts?.length > 1).length
      maintain(this)
      const t = Date.now()
      attempt.verificationMs = Date.now() - checkStart
      const review = await enrich(this.store, r, p, spec, evidence)
      attempt.analysisMs = Date.now() - t
      p.stats.analysisMs = (p.stats.analysisMs || 0) + attempt.analysisMs
      need(p.state === 'VERIFYING' && p.dispatch === dispatch, 'Verification interrupted')
      p.evidence = this.store.put(r, p, 'evidence', { ...evidence, dispatch })
      const repeated: Obj[] = []
      if (
        !evidence.partial &&
        r.verification?.reuseVerifiedProbes !== false &&
        !evidence.results.some((v: Obj) => v.expired || v.checkError)
      ) {
        const previous = new Set<string>(
          Object.values<Obj>(p.unitReviews || {}).flatMap((u) => u.probeArtifacts || []),
        )
        for (const artifact of previous) {
          const prior = this.store.load(r.id, artifact)
          if (!prior?.reusable || !prior.ok) continue
          try {
            const rec = await probe(
              this,
              r,
              p,
              spec,
              {
                evidenceId: p.evidence,
                contract: prior.contract,
                gap: prior.gap,
                verification: prior.verification,
              },
              true,
            )
            repeated.push({
              prior: prior.id,
              id: rec.id,
              contract: rec.contract,
              ok: rec.ok,
              artifact: rec.artifact,
            })
          } catch (err: any) {
            repeated.push({ prior: prior.id, ok: false, error: scrub(err.message) })
            ;(p.probes ??= []).push({ evidenceId: p.evidence, ok: false, id: prior.id })
          }
          if (p.state !== 'VERIFYING' || p.dispatch !== dispatch) return { state: p.state }
        }
      }
      if (repeated.length) {
        const m = (r.reviewMetrics ??= {})
        m.verificationReplays = (m.verificationReplays || 0) + repeated.length
      }
      if (repeated.length && repeated.every((x) => x.ok)) {
        const archived = this.store.load(r.id, p.reviewId)
        for (const unit of archived.units.filter((x: Obj) => x.probeOnly)) {
          const prior = p.unitReviews[unit.id]
          const fresh = prior.basis
            .filter((id: string) => id.startsWith('P'))
            .map((id: string) => repeated.find((x) => x.prior === id))
          if (
            !fresh.length ||
            !fresh.every((x: Obj) => x?.ok && x.contract && x.contract === unit.contract)
          )
            continue
          prior.basis = prior.basis.map((id: string) => repeated.find((x) => x.prior === id)?.id || id)
          prior.probeArtifacts = fresh.map((x: Obj) => x.artifact)
          ;(p.revalidated ??= {})[unit.id] = p.evidence
          review.units = review.units.filter((x: Obj) => x.id !== unit.id)
          review.inheritedUnits.push(unit.id)
          review.requiredCount = review.units.filter((u: Obj) => u.level >= 2).length
          const m = r.reviewMetrics
          m.unitsReopened--
          m.unitsInherited = (m.unitsInherited || 0) + 1
          m.probesRevalidated = (m.probesRevalidated || 0) + 1
          if (m.reopenReasons?.REVERIFY) m.reopenReasons.REVERIFY--
        }
      }
      p.state = evidence.drift
        ? 'CHECK_ERROR'
        : evidence.results.some((v: Obj) => v.expired)
          ? 'TIMEOUT'
          : evidence.results.some((v: Obj) => v.checkError)
            ? 'CHECK_ERROR'
            : 'REVIEW'
      const report = r.completion || p.reported ? '' : this.store.load(r.id, p.report)
      p.reported = true
      const summary = {
        ...review,
        ...outcome(p, evidence),
        drift: evidence.drift,
        category: evidence.drift ? 'WORKSPACE_DRIFT' : undefined,
        replayedProbes: repeated.length ? repeated : undefined,
        state: p.state,
        reportId: p.report || p.pendingReport,
        evidenceId: p.evidence,
        ok:
          evidence.ok &&
          repeated.every((v) => v.ok) &&
          !evidence.results.some((x: Obj) => x.tests?.failed),
        baselineFailures: evidence.results.flatMap(
          (x: Obj) =>
            x.diagnosis?.cases.filter((v: Obj) => v.baselineId).map((v: Obj) => v.baselineId) || [],
        ),
        changed: evidence.changed.length,
        files: evidence.changed,
        outsidePaths: evidence.outside,
        uncovered: evidence.coverage.uncovered,
        outside: evidence.outside.length,
        manual: evidence.manual,
        checks: evidence.results.map((v: Obj) => ({
          key: v.key,
          progress: v.expired || v.checkError ? v.progress : undefined,
          failures: v.tests?.failures?.length ? v.tests.failures : undefined,
          timeoutSec: v.expired ? v.timeoutSec : undefined,
          ok: v.ok,
          code: v.code,
          passed: v.tests?.passed,
          failed: v.tests?.failed,
          skipped: v.tests?.skipped,
          errors: v.tests?.errors,
          issue: v.issue,
          next: guidance[v.issue],
          category: v.diagnosis?.category,
          cleanupPending: v.cleanupPending,
          attempts: v.attempts?.length,
          recovered: v.attempts && v.ok ? v.attempts[0].issue : undefined,
        })),
      }
      this.emit(
        r,
        p,
        'review_ready',
        {
          ...summary,
          ...(!r.completion && report ? { report } : {}),
        },
        auto,
      )
      return summary
    } catch (e: any) {
      if (p.state === 'VERIFYING' && p.dispatch === dispatch) {
        p.state = 'CHECK_ERROR'
        p.failure = e.message
        p.reviewId = undefined
        p.evidence = undefined
        this.emit(r, p, 'check_error', {
          state: p.state,
          error: p.failure,
          drift: e.drift,
          category: e.drift ? 'WORKSPACE_DRIFT' : 'CHECK_ERROR',
          next: 'Resolve runner or workspace access and retry dsh_review for this same delivery.',
        })
      }
      return { state: p.state, error: p.failure }
    } finally {
      attempt.status = p.state
      attempt.endedAt = Date.now()
      attempt.durationMs = attempt.endedAt - started
      this.verifying.delete(p)
      this.store.save(r)
    }
  }
  async respond(r: Obj, p: Obj, a: Obj) {
    if (a.action === 'reply') {
      need(p.state === 'REVIEW' && a.message?.trim(), 'Reply only to an ended question')
      need(
        /[?��]/.test(a.question || '') &&
          a.question?.trim() &&
          this.store.load(r.id, p.report).includes(a.question),
        'Quote the unanswered question',
      )
      return this.start(r, p, 'reply', a.message)
    }
    const slot = this.slots.get(p.sid)
    if (
      (!slot || slot.p !== p) &&
      a.action === 'steer' &&
      ['VERIFYING', 'REVIEW', 'CHECK_ERROR', 'TIMEOUT'].includes(p.state)
    )
      return {
        queued: false,
        state: p.state,
        canSteer: false,
        next: 'Worker already finished. Collect the current delivery and submit any defect there.',
      }
    if (!slot || slot.p !== p) throw Error('No active session')
    if (a.action === 'answer') {
      slot.dsh.answer(a.key, a.result)
      return { state: p.state }
    }
    need(
      p.state === 'RUNNING' && p.turn != null && a.expectedTurn === p.turn && a.message?.trim(),
      'Supply current turn and guidance',
    )
    const x = await slot.dsh.control('steer', { turn: p.turn, text: a.message })
    p.steer = x.messageId
    if (slot.admitted.has(p.steer)) {
      p.admitted = p.steer
      this.emit(r, p, 'steer_admitted', { id: p.steer }, !r.completion)
    }
    this.emit(r, p, 'steer_queued', { id: p.steer, message: a.message }, false)
    return { queued: true, id: p.steer, admitted: p.admitted === p.steer }
  }
  async decide(r: Obj, p: Obj, a: Obj) {
    a = mergeDraft(p, a)
    if (a.defects?.length) {
      if (a.markdown?.trim()) brief(a.markdown, false)
      a = { ...a, markdown: correction(this.store, r, p, a) }
    }
    if (a.decision === 'repair') {
      need(p.id !== 'DISCOVERY', 'Use supplemental discovery')
      brief(a.markdown, false)
      need(a.markdown.length >= 90, 'Specify failure, expected behavior, fix and regression test')
      return this.start(r, p, 'repair', '## Repair ' + (p.repairs + 1) + '\n' + a.markdown)
    }
    need(
      (p.state === 'REVIEW' ||
        (a.decision === 'reject' && ['CHECK_ERROR', 'TIMEOUT'].includes(p.state))) &&
        a.evidenceId === p.evidence &&
        p.evidence,
      'Review the latest evidence first',
    )
    if (a.decision === 'reject' && a.markdown) {
      need(p.id !== 'DISCOVERY', 'Use supplemental discovery')
      if (!a.defects?.length) brief(a.markdown, false)
      need(a.markdown.length >= 90, 'Specify a detailed correction')
    }
    const spec = this.spec(r, p),
      e = this.store.load(r.id, p.evidence)
    need(
      e.dispatch === p.dispatch && e.fingerprint === fingerprint(await this.scan(p, spec)),
      'Workspace changed. Recheck before deciding.',
    )
    need(a.note?.trim(), 'Describe independent evidence or the defect')
    if (a.decision === 'accept')
      need(e.reviewId && e.reviewId === p.reviewId, 'Run dsh_review to refresh legacy evidence')
    if (a.decision === 'accept') {
      need(
        !e.partial && acceptance(e, a, r.verification),
        'Resolve failed checks or scope violations. Explicitly acknowledge independently reproduced baseline failures with manualEvidence.',
      )
      need(
        !(p.probes || []).some((x: Obj) => !x.ok && !x.replacedBy && x.evidenceId === p.evidence),
        'Recheck failed probes and review new evidence before acceptance',
      )
    }
    let verified: Obj
    try {
      verified = approve(this.store, r, p, a)
    } catch (err) {
      if ((a.decision === 'accept' || a.defects) && (a.delivery || a.verified || a.draft))
        return partialReview(this.store, r, p, a, err)
      throw err
    }
    if (a.decision === 'accept' && e.manual)
      need(a.manualEvidence?.trim(), 'Supply independent verification for missing test coverage')
    for (const unit of Object.values<Obj>(verified))
      for (const id of unit.basis || [])
        if (p.ledger?.[id]?.version === p.reviewId) p.ledger[id].confirmed = true
    p.reviewDraft = undefined
    if (a.manualEvidence) {
      const m = (r.reviewMetrics ??= {})
      m.manualFallbacks = (m.manualFallbacks || 0) + 1
    }
    if (a.decision === 'accept') {
      p.state = 'ACCEPTED'
      p.handoff =
        a.handoff ||
        [
          a.note,
          e.changed?.length ? 'Verified files ' + e.changed.join(', ') : '',
          e.results
            .map((v: Obj) => v.key + ' ' + (v.ok ? 'passed' : v.issue || 'baseline exception'))
            .join(', '),
          a.acknowledgedBaselineFailures?.join(', '),
        ]
          .filter(Boolean)
          .join('\n')
      p.acceptedAt = Date.now()
    } else if (a.decision === 'reject') {
      p.state = p.id === 'DISCOVERY' ? 'NEEDS_DISCOVERY' : p.repairs >= 3 ? 'TAKEOVER' : 'NEEDS_FIX'
      if (p.state === 'TAKEOVER') p.takeover = true
    } else throw Error('Unknown decision')
    // Never inherit a finding on a defect target. Unchanged findings already
    // included by approve carry their original version, including across transfers.
    delete p.checkpoints
    const reviewed = this.store.load(r.id, p.reviewId)
    const history: Obj = {}
    p.failedUnits = []
    for (const u of reviewed.units || []) {
      if (a.defects?.some((d: Obj) => d.unitId === u.id || (d.riskId && u.risks.includes(d.riskId)))) {
        p.failedUnits.push(u.id)
        continue
      }
      const past = p.unitReviews?.[u.id] || p.findingHistory?.[u.id]
      if (!verified[u.id] && past) history[u.id] = past
    }
    p.findingHistory = history
    p.unitReviews = verified
    delete p.reviewDraft
    this.emit(
      r,
      p,
      'decision',
      {
        decision: a.decision,
        reviewedRisks: a.reviewedRisks,
        reviews: a.reviews,
        defects: a.defects,
        baseline: a.acknowledgedBaselineFailures,
        note: a.note,
        manualEvidence: a.manualEvidence,
        state: p.state,
      },
      false,
    )
    if (a.decision === 'reject' && a.markdown && p.state === 'NEEDS_FIX')
      return this.start(r, p, 'repair', '## Repair ' + (p.repairs + 1) + '\n' + a.markdown)
    if (a.decision === 'accept' && a.dispatch) return this.chain(r, a.dispatch)
    return this.status(r)
  }

  async control(r: Obj, p: Obj, a: Obj) {
    const slot = this.slots.get(p.sid)
    need(p.state !== 'SUPERSEDED', 'Use the successor phase')
    if (['pause', 'cancel'].includes(a.action)) {
      need(!confirmed(p), 'Phase already accepted')
      if (p.state === 'PAUSED' && a.action === 'pause') return { state: p.state }
      need(
        !this.verifying.has(p) || this.scans.has(p),
        'A check process is still running. Pause at a scan boundary or after it exits.',
      )
      this.scans.get(p)?.abort()
      p.pausedFrom = p.state
      p.state = 'STOPPING'
      this.store.save(r)
      if (slot && slot.p === p) {
        await slot.dsh.control('cancel', { turn: p.turn }).catch(() => {})
        await this.release(slot)
      }
      p.state = a.action === 'pause' ? 'PAUSED' : 'CANCELLED'
      if (!this.phases(r).some((q) => q.state === 'API_ERROR')) r.degraded = false
      if (
        a.action === 'cancel' &&
        this.phases(r).every((x) => ['ACCEPTED', 'SUPERSEDED', 'CANCELLED'].includes(x.state))
      )
        r.cancelledAt = Date.now()
      this.emit(r, p, p.state.toLowerCase(), {}, false)
      this.wake.emit(r.id)
      return { state: p.state }
    }
    need(
      a.action === 'resume' &&
        ['RECOVERY_REQUIRED', 'RUNTIME_ERROR', 'API_ERROR', 'PAUSED'].includes(p.state),
      'Not resumable',
    )
    need(
      a.reconciled === true && a.note?.trim(),
      'Check previous delivery and workspace first. Specify remaining work.',
    )
    r.degraded = false
    if (
      p.state === 'PAUSED' &&
      [
        'NEEDS_DISCOVERY',
        'REVIEW',
        'TAKEOVER',
        'CHECK_ERROR',
        'TIMEOUT',
        'NEEDS_FIX',
        'READY',
        'VERIFYING',
      ].includes(p.pausedFrom)
    ) {
      p.state = p.pausedFrom === 'VERIFYING' ? 'CHECK_ERROR' : p.pausedFrom
      this.store.save(r)
      return this.status(r)
    }
    if (!p.baseline) {
      p.state = 'READY'
      this.store.save(r)
      return this.status(r)
    }
    if (p.report && !a.recoveredReport && p.state === 'RECOVERY_REQUIRED') {
      p.state = 'CHECK_ERROR'
      this.store.save(r)
      return this.status(r)
    }
    if (a.recoveredReport?.trim()) {
      p.report = this.store.put(r, p, 'reports', a.recoveredReport)
      p.state = 'VERIFYING'
      return this.queueReview(r, p)
    }
    if (p.previous === 'NEEDS_FIX' && p.message == null) {
      p.state = 'NEEDS_FIX'
      this.store.save(r)
      return this.status(r)
    }
    return this.start(r, p, 'resume', '## Reconciled continuation\n' + a.note)
  }
  expand(r: Obj, e: Obj) {
    if (e.deliveryId) Object.assign(e, this.store.load(r.id, e.deliveryId))
    if (e.reviewId) e.review = this.store.load(r.id, e.reviewId)
  }
  read(r: Obj, a: Obj) {
    if (a.kind === 'facts') {
      need(r.discovery?.reviewId, 'Complete discovery first')
      return readFacts(this.store.load(r.id, r.discovery.reviewId), a)
    }
    if (a.kind === 'delivery' || a.kind === 'resume_delivery') {
      need(a.delivery, 'Specify delivery')
      const seq = Number(a.delivery.slice(1))
      const e = this.store.getEvents(r.id, false, seq - 1, '', '', 1)[0]
      need(e?.seq === seq, 'Missing delivery')
      if (a.kind === 'resume_delivery') e.delivery = a.delivery
      if (a.kind === 'delivery' && e.deliveryId) Object.assign(e, this.store.load(r.id, e.deliveryId))
      return { events: [e] }
    }
    let p = this.phases(r).find((p) => p.id === a.phaseId)
    if (a.kind === 'run_diff' && !a.phaseId) {
      need(!this.phases(r).some(live), 'Wait for all phases')
      const byWorkspace = new Map<string, Obj>()
      for (const x of Object.values<Obj>(r.phases)
        .filter((v) => v.reviewId && v.evidence)
        .sort((a, b) => a.startedAt - b.startedAt))
        byWorkspace.set(this.spec(r, x).cwd, x)
      if (byWorkspace.size > 1 && !a.workspace)
        return {
          workspaces: [...byWorkspace].map(([workspace, phase]) => ({
            workspace,
            phaseId: phase.id,
            changedFiles: evidenceView(this.store, r, phase, this.spec(r, phase), a).length,
          })),
        }
      p = a.workspace ? byWorkspace.get(a.workspace) : [...byWorkspace.values()][0]
    }
    if (a.phaseId) need(p, 'Unknown phase')
    if (a.kind === 'metrics') return this.metrics(r)
    if (a.kind === 'progress' || a.kind === 'history') {
      const events = this.store.getEvents(
        r.id,
        false,
        a.after ?? 0,
        a.phaseId || '',
        a.kind === 'progress' ? 'progress' : '',
        -1,
      )
      return { events, next: events.at(-1)?.seq }
    }
    if (a.kind === 'artifacts') return this.store.list(r.id, a.phaseId)
    if (a.kind === 'questions')
      return [...(this.slots.get(p?.sid)?.dsh.questions.values() || [])].map(
        ({ key, method, params }) => ({ key, method, params }),
      )
    if (
      [
        'review',
        'risk',
        'symbols',
        'commands',
        'diagnostics',
        'requirements',
        'assertions',
        'coverage',
        'attempt_diff',
        'run_diff',
        'diff',
        'relations',
      ].includes(a.kind)
    ) {
      need(p?.evidence && p.reviewId && !live(p!), 'Review current evidence first')
      if (a.kind === 'run_diff')
        need(!this.phases(r).some(live), 'Wait for all phases before run review')
      const view = evidenceView(this.store, r, p, this.spec(r, p!), a)
      return {
        reviewId: p!.reviewId,
        ...page(typeof view === 'string' ? view : JSON.stringify(view), a.offset),
      }
    }
    const id =
      a.artifactId ||
      (
        {
          report: p?.report,
          inventory: r.discovery?.report,
          evidence: p?.evidence,
          brief: p?.briefId,
          plan: r.planId,
          changes: p?.evidence,
        } as Obj
      )[a.kind]
    need(id, 'Specify artifactId or a valid phase and kind')
    let v = this.store.load(r.id, id)
    if (a.kind === 'changes') v = { changed: v.changed, outside: v.outside }
    return { artifactId: id, ...page(typeof v === 'string' ? v : JSON.stringify(v), a.offset) }
  }
  metrics(r: Obj) {
    return {
      events: this.store.metrics(r.id),
      review: r.reviewMetrics,
      tools: r.toolMetrics,
      waits: r.waits,
      collections: r.collections,
      durationMs: (r.closed || Date.now()) - r.created,
      phases: this.phases(r).map((p) => ({
        id: p.id,
        ...p.stats,
        repairs: p.repairs,
        takeover: !!p.takeover,
      })),
      hostTokens: 'Use dsh_usage for local counters. Refresh after the host turn ends.',
    }
  }
  async finish(r: Obj, a: Obj) {
    need(
      r.plan && this.phases(r).every((p) => resolved(r, p)) && a.note?.trim(),
      'Complete all phases and supply final integration review',
    )
    const required = new Set<string>(a.deliverables || [])
    const latest = new Map<string, Obj>()
    for (const p of Object.values<Obj>(r.phases)
      .filter(confirmed)
      .sort((a, b) => a.acceptedAt - b.acceptedAt))
      latest.set(this.spec(r, p).cwd, p)
    for (const [cwd, p] of latest) {
      const spec = this.spec(r, p)
      const e = this.store.load(r.id, p.evidence)
      const finalManifest = await this.scan(p, spec)
      if (cwd === r.workspace)
        for (const file of required) if (Object.hasOwn(finalManifest, file)) required.delete(file)
      need(
        e.fingerprint === fingerprint(finalManifest),
        'Final workspace changed. Reopen the affected last phase.',
      )
    }
    need(
      !required.size,
      'Missing or untracked final deliverables: ' +
        [...required].join(', ') +
        '. Reopen the phase and recheck before finishing.',
    )
    const verifiedSource = r.copyId ? verifySource(this.store.load(r.id, r.copyId)) : undefined
    await this.pool.sweep(r.dir)
    r.closed = Date.now()
    this.emit(r, undefined, 'finished', { note: a.note, deliverables: a.deliverables }, false)
    maintain(this)
    save(join(r.dir, 'metrics.json'), this.metrics(r))
    try {
      const counters = await usage(this, r, { detail: 'full', scope: 'task' })
      save(join(r.dir, 'task-usage.json'), counters)
      const tools = counters.publicTools
      if (tools?.possibleTruncations) {
        const issues = (r.hostIssues ??= [])
        issues.push({
          type: 'POSSIBLE_TRUNCATION',
          tool: 'host',
          count: tools.possibleTruncations,
          detail:
            'Observed output truncation markers in containing turns. Verify receipt of required sections.',
          first: r.created,
          last: r.closed,
        })
      }
    } catch {
      save(join(r.dir, 'task-usage.json'), { taskId: r.taskId || r.id, measurementStatus: 'INCOMPLETE' })
    }
    const changed = generateReport(this, r, a.language || r.reporting?.language, a.report?.include)
    let exported
    if (!a.exportPath && typeof r.reporting?.exportDirectory === 'string')
      a.exportPath = join(r.reporting.exportDirectory, 'DSH-' + r.id + '.md')
    if (a.exportPath) {
      try {
        exported = exportReport(
          { ...r, roots: r.copyId ? [...r.roots, this.store.load(r.id, r.copyId).source] : r.roots },
          a.exportPath,
        )
      } catch (err: any) {
        exported = { error: scrub(err.message) }
      }
    }
    try {
      save(join(r.dir, 'usage.json'), await usage(this, r, { detail: 'full' }))
    } catch {
      save(join(r.dir, 'usage.json'), { runId: r.id, measurementStatus: 'INCOMPLETE', scope: 'run' })
    }
    save(join(r.dir, 'manifest.json'), { ...this.status(r), artifacts: this.store.list(r.id) })
    return {
      state: 'DONE',
      deliverables: a.deliverables,
      scope: 'Accepted snapshots at finish time only. Later edits require fresh verification.',
      verifiedSource,
      exported,
      archive: r.dir,
      changed,
      reports: [
        'report.md',
        'verification.md',
        'issues.md',
        'issue-history.json',
        'changes.json',
        'change-history.json',
        'usage.json',
        'task-usage.json',
        'metrics.json',
        'manifest.json',
      ],
      requirements: r.plan.requirements.length,
      waits: r.waits,
      collections: r.collections,
    }
  }
  // Persist mutation receipts before suspending the client. A lost connection never repeats delivery.
  cacheStats(r: Obj) {
    return storage(this, { action: 'stats', runId: r.id })
  }
  async handle(name: string, a: Obj, signal?: AbortSignal) {
    let out
    const original = a
    const identity = fingerprint([name, canonical(original)])
    const key =
      a.requestId ||
      ((typeof a.delivery === 'string' || a.discoveryReview?.delivery) &&
        consumes(name, a) &&
        'auto-' + identity)
    const replay = key && this.store.receipt(key, identity)
    if (replay) return present(replay, { ...a, name, view: a.view || this.runs.get(replay.runId)?.view })
    try {
      const resolved = resolveRequest(this, name, a)
      if (resolved.selection) return resolved.selection
      a = resolved.args!
      if (name === 'begin' && !original.view && this.ctx.config.delivery?.view)
        a.view = this.ctx.config.delivery.view
      if (key) a.requestId = key
      out = await this.collectResult(name, a, signal, identity)
    } catch (err: any) {
      const r = this.runs.get(a.runId)
      if (r && !r.closed && !signal?.aborted && name !== 'usage') {
        const calls = (r.toolMetrics ??= {})
        const record = (calls[name] ??= { count: 0, chars: 0, inputChars: 0 })
        record.failed = (record.failed || 0) + 1
        record.failedInputChars = (record.failedInputChars || 0) + JSON.stringify(original).length
        const metrics = (r.reviewMetrics ??= {})
        if (name === 'decide' && ['reject', 'repair'].includes(a.decision))
          metrics.failedRepairRequests = (metrics.failedRepairRequests || 0) + 1
        if (name === 'plan' && a.action === 'supersede')
          metrics.failedTransfers = (metrics.failedTransfers || 0) + 1
        recordIssues(r, [{ type: 'TOOL_ERROR', tool: name, detail: String(err.message || err) }])
        this.store.save(r)
      }
      throw err
    }
    const run = this.runs.get(a.runId || out.runId)
    if (run && name !== 'usage') {
      if (out.events && (name === 'wait' || name !== 'read' || a.kind === 'delivery'))
        reference(this, run, out.events)
      if ((a.view || run.view) === 'full' && out.events) for (const e of out.events) this.expand(run, e)
      const target = this.phases(run).find((x: Obj) => x.id === a.phaseId)
      if (target && out.state !== 'REVIEW_INCOMPLETE') received(target, a)
      const agentView = (a.view || run.view) === 'agent' && run.delivery?.mode !== 'full'
      for (const event of out.events || []) {
        const phase = this.phases(run).find((x: Obj) => x.id === event.phase)
        if (agentView && name !== 'read' && scopeBlock(event)) continue
        if (
          agentView &&
          (name !== 'read' ||
            (a.kind === 'resume_delivery' && !a.section && !a.units && !a.file && !a.ids))
        )
          focusDelivery(event)
        if (
          name !== 'read' &&
          phase &&
          event.reviewId &&
          event.reviewId === phase.reviewId &&
          event.units
        )
          deliver(
            run,
            phase,
            event,
            { workspaceFingerprint: this.store.load(run.id, event.evidenceId).fingerprint },
            agentView && run.delivery?.incrementalEvidence !== false,
          )
        if (
          phase &&
          event.reviewId &&
          event.reviewId === phase.reviewId &&
          (name !== 'read' ||
            ((!a.section || a.section === 'proof') && !a.receivedSections?.includes('proof')))
        ) {
          const allowed =
            a.units &&
            new Set(
              event.units?.filter((u: Obj) => a.units.includes(u.id)).flatMap((u: Obj) => u.focus || []),
            )
          for (const [id, entry] of Object.entries<Obj>(event.proof || {})) {
            if (
              (allowed && !allowed.has(id)) ||
              (a.ids && !a.ids.includes(id)) ||
              (a.file && entry.file !== a.file)
            )
              continue
            ;(phase.ledger ??= {})[id] ??= {
              version: phase.reviewId,
              time: Date.now(),
              file: entry.file,
              start: entry.line,
              end: entry.end,
            }
          }
        }
      }
      out = present(out, {
        ...a,
        name,
        view:
          a.view ||
          (name === 'read' && !['delivery', 'resume_delivery'].includes(a.kind)
            ? 'structured'
            : run.view),
      })
      const rm = (run.reviewMetrics ??= {})
      for (const [k, add] of Object.entries({
        partialDecisionRetries: a.draft,
        deliveryRecoveryCalls: a.kind === 'resume_delivery',
        probeReuses: out?.reused,
        pathQueries:
          name === 'inspect' && (a.queries || [a]).some((q: Obj) => q.mode === 'review_paths'),
        focusedChecks: name === 'review' && a.verification?.kind === 'focused_tests',
        manualTakeovers:
          name === 'review' && a.issues?.some((x: Obj) => /TAKEOVER|MANUAL_REPAIR/.test(x.type)),
      }))
        if (add) rm[k] = (rm[k] || 0) + 1
      const calls = (run.toolMetrics ??= {})
      const value = (calls[name] ??= { count: 0, chars: 0, inputChars: 0 })
      value.count++
      value.inputChars += JSON.stringify(original).length
      const payload = typeof out === 'string' ? out : JSON.stringify(out)
      value.chars += payload.length
      value.mcpResponseBytes = (value.mcpResponseBytes || 0) + Buffer.byteLength(payload)
      this.store.save(run)
    }
    return out
  }
  async collectResult(name: string, a: Obj, signal?: AbortSignal, identity?: string) {
    const out = await this.call(name, a, signal, identity)
    const ignored = a.reviews?.flatMap((g: Obj) => g.ignored || [])
    if (ignored?.length) out.ignoredEvidence = ignored
    const r = this.runs.get(a.runId || out.runId)
    if (
      !r ||
      r.mode !== 'completion' ||
      a.collect === false ||
      !(a.collect || Number(process.env.DSH_COLLECT_SEC) > 0)
    )
      return out
    const dispatched = out.dispatched?.some((item: Obj) => item.dispatchId)
    const take =
      dispatched ||
      (['begin', 'discover', 'decide', 'respond', 'control', 'review'].includes(name) &&
        (out.dispatchId || out.state === 'VERIFYING' || (name === 'respond' && a.action === 'answer')))
    if (!take || this.waiting.has(r.id)) return out
    const batch = await this.wait(r, {}, signal, true)
    const errors = out.dispatched?.filter((x: Obj) => x.error)
    return {
      ...batch,
      ...(ignored?.length ? { ignoredEvidence: ignored } : {}),
      ...(name === 'begin'
        ? {
            version: out.version,
            view: r.view,
            mode: r.mode,
            model: r.model,
            provider: r.provider,
            collectOnDispatch: out.collectOnDispatch,
            workspace: r.workspace,
            prepared: out.prepared,
            taskId: r.taskId,
          }
        : {}),
      warnings: out.warnings,
      runId: r.id,
      revision: r.rev,
      errors: errors?.length ? errors : undefined,
    }
  }
  async call(name: string, a: Obj, signal?: AbortSignal, identity?: string) {
    const read = ['status', 'read', 'wait'].includes(name)
    const r = this.runs.get(a.runId)
    if (name === 'status' && !a.runId)
      return {
        thread: this.ctx.thread,
        runs: [...this.runs.values()].map((r) => ({
          id: r.id,
          taskId: r.taskId || r.id,
          state: this.status(r).state,
          created: r.created,
        })),
      }
    if (name === 'compare') return compareIds(a)
    if (name === 'storage' && ['stats', 'preview_cleanup'].includes(a.action)) return storage(this, a)
    if (name !== 'begin' && name !== 'storage' && !r) throw Error('Unknown run in this thread')
    if (r && a.ackThrough != null && a.ackThrough !== 0) {
      this.store.ack(r.id, a.ackThrough)
      this.schedule(r)
    }
    if (name === 'usage') return measurement(this, r!, a)
    if (name === 'wait') return this.wait(r!, a, signal)
    if (name === 'status') return this.status(r!)
    if (name === 'inspect' || (name === 'read' && a.kind === 'inspect')) {
      if (name === 'read')
        a = {
          ...a.query,
          view: a.view || a.query?.view,
          runId: a.runId,
          phaseId: a.phaseId,
          evidenceId: a.evidenceId ?? a.query?.evidenceId,
        }
      const p = this.phases(r!).find((v) => v.id === a.phaseId)
      need(
        p &&
          !live(p) &&
          !this.phases(r!).some((x) => live(x) && conflict(this.spec(r!, x), this.spec(r!, p!))),
        'Inspect completed phases only',
      )
      return inspect(this, r!, p, a)
    }
    if (name === 'read') return this.read(r!, a)
    need(!read && valid(a.requestId), 'Provide a unique requestId for every mutation')
    const target = r && this.phases(r).find((p) => p.id === a.phaseId)
    const interrupt =
      this.busy &&
      name === 'control' &&
      ['pause', 'cancel'].includes(a.action) &&
      target &&
      !confirmed(target) &&
      this.scans.has(target)
    need(!this.busy || interrupt, 'Mutation in progress. Retry with same requestId.')
    const key = a.requestId,
      hash = identity || fingerprint([name, a])
    const prior = this.store.receipt(key, hash)
    if (prior) return prior
    if (r) recordIssues(r, a.issues)
    if (!interrupt) this.busy = true
    try {
      const out =
        name === 'storage'
          ? storage(this, a)
          : name === 'begin'
            ? await this.begin(a)
            : await this.mutate(r!, name, a)
      if (name === 'begin' && a.startDiscovery) {
        const started = this.runs.get(out.runId)!
        try {
          Object.assign(
            out,
            await this.mutate(started, 'discover', { markdown: inventoryBrief + '\n' + started.goal }),
          )
        } catch (error: any) {
          out.discoveryError = error.message
        }
      }
      if (name === 'begin' && a.issues) {
        const started = this.runs.get(out.runId)!
        recordIssues(started, a.issues)
        this.store.save(started)
      }
      if (r && name === 'control' && a.action === 'reconcile_preparation' && !a.delivery)
        a.delivery = target?.deliveryRef
      if (r && a.delivery && consumes(name, a) && out.state !== 'REVIEW_INCOMPLETE') {
        this.store.db
          .prepare('UPDATE events SET ack=1 WHERE run=? AND seq=? AND delivered IS NOT NULL')
          .run(r.id, Number(a.delivery.slice(1)))
      }
      this.store.remember(key, hash, out)
      return out
    } finally {
      if (!interrupt) this.busy = false
    }
  }
  async chain(r: Obj, phases: string[]) {
    try {
      return await this.dispatch(r, { phases, expectedRevision: r.rev })
    } catch (e: any) {
      return { ...this.status(r), committed: true, dispatchError: e.message }
    }
  }
  async dispatch(r: Obj, a: Obj) {
    need(a.expectedRevision === r.rev, 'Specify expectedRevision from the committed plan')
    const ids = a.phases || [a.phaseId]
    need(
      ids.length > 0 &&
        new Set(ids).size === ids.length &&
        ids.every((id: string) => Object.hasOwn(r.phases, id) && this.ready(r, r.phases[id])),
      'Not ready. Check dependencies, concurrent workspaces and the current phase lease. Repair an existing blocked phase in place.',
    )
    const specs = ids.map((id: string) => this.spec(r, r.phases[id]))
    const other = [...this.runs.values()].flatMap((run) =>
      this.phases(run).filter((q) => held(q) && !(run === r && ids.includes(q.id))),
    )
    need(
      specs.length + other.length <= 4 &&
        specs.length + this.phases(r).filter((q) => held(q) && !ids.includes(q.id)).length <=
          r.maxParallel &&
        specs.every((spec: Obj, i: number) =>
          specs.slice(0, i).every((prev: Obj) => !conflict(spec, prev)),
        ),
      'Split this batch into independent ready lanes',
    )
    const dispatched: Obj[] = []
    for (const id of ids) {
      try {
        dispatched.push(await this.start(r, r.phases[id], 'dispatch'))
      } catch (e: any) {
        dispatched.push({ id, error: e.message })
        break
      }
    }
    return { dispatched }
  }
  async supersede(r: Obj, a: Obj) {
    if (a.inherit) a.note ??= a.remainingWork?.join('\n')
    const old = Object.hasOwn(r.phases, a.phaseId) ? r.phases[a.phaseId] : null
    need(
      r.complex &&
        old &&
        ['REVIEW', 'NEEDS_FIX'].includes(old.state) &&
        !this.phases(r).some(live) &&
        old.repairs < 3 &&
        old.evidence &&
        a.evidenceId === old.evidence &&
        a.expectedRevision === r.rev &&
        a.note?.trim(),
      'Require current revision, reviewed evidence, reason and available repair',
    )
    const prior = this.spec(r, old)
    const evidence = this.store.load(r.id, old.evidence)
    need(
      evidence.dispatch === old.dispatch &&
        !evidence.outside.length &&
        evidence.fingerprint === fingerprint(await this.scan(old, prior)),
      'Resolve original scope violations and drift before transfer',
    )
    if (a.inherit) {
      need(!a.phase, 'Conflicting supersede fields: inherit and phase')
      need(a.additionalTargets?.length, 'Supply additionalTargets with new exact paths')
      need(a.remainingWork?.length, 'Supply remainingWork with concrete steps')
      const review = this.store.load(r.id, old.reviewId)
      const keep = (a.preserve || []).map((id: string) => {
        const u = review.units.find((x: Obj) => x.id === id)
        need(u, 'Unknown unit')
        return u.title
      })
      a.phase = {
        id: prior.id + '_next',
        writes: a.additionalTargets,
        markdown:
          prior.markdown +
          '\n\n## Scope extension\nAdditional targets ' +
          a.additionalTargets.join(', ') +
          '\nRemaining work\n' +
          a.remainingWork.join('\n') +
          '\nPreserve ' +
          keep.join(', '),
      }
    }
    const next = a.phase
    need(
      next &&
        valid(next.id) &&
        !Object.hasOwn(r.phases, next.id) &&
        Array.isArray(next.writes) &&
        next.writes.length &&
        next.writes.every((x: string) => typeof x === 'string' && !/[?*]/.test(x)),
      'Specify a new phase ID and exact extra write paths',
    )
    need(
      next.writes.some((x: string) => !prior.writes.includes(x)),
      'Require additional scope. Use reject with defects for in-scope repairs',
    )
    need(
      next.writes.every((x: string) => next.markdown?.includes(x)),
      'Explain each additional target in the brief',
    )
    const combined = {
      ...prior,
      id: next.id,
      markdown: next.markdown,
      carriedContracts: prior.contracts || [],
      targets: [...new Set([...prior.targets, ...next.writes])],
      acceptance: [...prior.acceptance, ...(next.acceptance || [])],
      writes: [...new Set([...prior.writes, ...next.writes])],
    }
    const input = { ...r.plan, phases: [...r.plan.phases, combined] }
    const checked = planFor(r, input)
    // One durable state transition. The successor retains the original baseline, checks and repair budget.
    const planId = this.store.put(r, undefined, 'plans', checked)
    const b = this.store.put(r, combined, 'briefs', combined.markdown)
    const transferred: any = {}
    baselineRefs(this.store, r, transferred, combined, this.store.load(r.id, old.baseline))
    const p: Obj = {
      ...phaseState(combined),
      origin: old.origin || old.id,
      inheritedFrom: old.id,
      transmission: old.transmission,
      unitReviews: a.reviews
        ? approve(this.store, r, old, {
            reviews: a.reviews,
            manualEvidence: a.manualEvidence,
            manual: a.manual,
            delivery: a.delivery,
            decision: 'reject',
          })
        : old.unitReviews,
      transferPending: true,
      extensionOnly:
        a.purpose === 'scope_extension' &&
        old.state === 'REVIEW' &&
        evidence.ok &&
        !evidence.outside.length,
      sid: old.sid,
      lastModels: old.lastModels,
      repairs: old.repairs,
      runner: old.runner,
      baseline: old.baseline,
      initial: { ...transferred.initial, ...old.initial },
      briefId: b,
    }
    Object.assign(old, { state: 'SUPERSEDED', successor: p.id })
    r.phases[p.id] = p
    Object.assign(r, { rev: r.rev + 1, plan: checked, planId, draft: undefined })
    this.emit(
      r,
      old,
      'superseded',
      { successor: p.id, reason: a.note, evidenceId: old.evidence, revision: r.rev },
      false,
    )
    return this.status(r)
  }
  async mutate(r: Obj, name: string, a: Obj) {
    if (name === 'finish' && a.exportPath && r.closed)
      return exportReport(
        { ...r, roots: r.copyId ? [...r.roots, this.store.load(r.id, r.copyId).source] : r.roots },
        a.exportPath,
      )
    need(!r.closed, 'Run closed')
    if (a.expectedRevision != null) need(a.expectedRevision === r.rev, 'Stale plan revision')
    if (name === 'plan') {
      if (a.action === 'supersede') return this.supersede(r, a)
      if (a.dispatch)
        need(
          ['submit', 'commit', 'revise', 'append_phase', 'patch_phase', 'patch_check'].includes(
            a.action,
          ),
          'Dispatch requires a committed plan',
        )
      if (a.discoveryReview) {
        const d = r.discovery
        need(
          a.action === 'submit' &&
            d?.state === 'REVIEW' &&
            a.phaseId === 'DISCOVERY' &&
            d.evidence === a.evidenceId,
          'Use a current discovery delivery with submit',
        )
        const review = this.store.load(r.id, d.reviewId)
        need(review.facts && a.plan, 'Provide a plan with current discovery facts')
        const sharedFacts = confirmedFacts(review, a.discoveryReview)
        const plan = planFor({ ...r, sharedFacts }, a.plan)
        preflight(plan)
        if (review.snapshotId)
          for (const spec of plan.phases)
            if (spec.cwd === r.workspace && spec.contracts?.length)
              validateTargets(spec, this.store.load(r.id, review.snapshotId))
        await this.decide(r, d, {
          decision: 'accept',
          delivery: a.delivery,
          evidenceId: d.evidence,
          note: a.discoveryReview.finding,
          manualEvidence: a.discoveryReview.resolution || a.discoveryReview.finding,
        })
        r.sharedFacts = sharedFacts
      }
      const result = this.plan(r, a)
      if (!a.dispatch) return result
      return { ...(await this.chain(r, a.dispatch)), warnings: result.warnings }
    }
    if (name === 'discover') {
      const d = r.discovery
      need(d && ['READY', 'NEEDS_DISCOVERY'].includes(d.state), 'Discovery not ready')
      brief(a.markdown, false)
      d.state = 'READY'
      d.discoveryBrief =
        'Read-only investigation. Do not write to the project or implement changes.\n' + a.markdown
      return this.start(r, d, 'discover')
    }
    if (name === 'dispatch') return this.dispatch(r, a)
    if (name === 'finish') return this.finish(r, a)
    const p = this.phases(r).find((p) => p.id === a.phaseId)
    if (!p) throw Error('Unknown phase')
    if (a.dispatchId != null) need(a.dispatchId === p.dispatch, 'Stale dispatch')
    if (name === 'respond') return this.respond(r, p, a)
    if (name === 'control' && a.action === 'reconcile_preparation') {
      need(
        r.copyId && p === r.discovery && !r.rev && !live(p) && p.reviewId,
        'Require completed discovery in a prepared copy before planning',
      )
      const copy = this.store.load(r.id, r.copyId)
      const restored = reconcile(copy)
      const review = this.store.load(r.id, p.reviewId)
      const snapshot = this.store.load(r.id, review.snapshotId)
      const affected = [
        ...new Set([...restored, ...Object.keys(copy.files).filter((f) => !Object.hasOwn(snapshot, f))]),
      ]
      need(
        affected.length || this.store.load(r.id, p.evidence).outside?.length,
        'No preparation drift to reconcile',
      )
      recordIssues(r, [{ type: 'COPY_RECONCILED', tool: 'control', detail: affected.join(', ') }])
      const fresh = {
        ...phaseState(discovery),
        stats: p.stats,
        sid: p.sid,
        priorFacts: p.reviewId,
        affected,
        lastModels: p.lastModels,
      }
      r.discovery = fresh
      return this.mutate(r, 'discover', {
        markdown:
          'Read-only supplemental inventory. Revisit affected files and their consumers. Report corrected facts, unresolved risks and new references only. Files: ' +
          affected.join(', '),
      })
    }
    if (name === 'control') return this.control(r, p, a)
    if (name === 'review') {
      need(!a.replacesProbe || a.action === 'probe', 'Use replacesProbe on a corrected probe')
      if (a.action === 'checkpoint') {
        need(
          p.state === 'REVIEW' && p.evidence && p.evidence === a.evidenceId && a.reviews?.length,
          'Use verified findings on the current delivery',
        )
        const v = this.store.load(r.id, p.reviewId)
        const snapshot = this.store.load(r.id, p.evidence)
        need(
          snapshot.fingerprint === fingerprint(await this.scan(p, this.spec(r, p))),
          'Workspace changed. Recheck first.',
        )
        const selected = approve(this.store, r, p, a, v)
        const ids = [...new Set<string>(a.reviews.flatMap((g: Obj) => g.units))]
        for (const id of ids) (p.checkpoints ??= {})[id] = selected[id]
        this.emit(r, p, 'checkpoint', { reviewId: p.reviewId, units: ids, reviews: a.reviews }, false)
        return {
          saved: ids,
          pending: v.units.filter((u: Obj) => u.level >= 2 && !selected[u.id]).map((u: Obj) => u.id),
        }
      }
      if (a.action === 'verify_gap') {
        need(p.reviewId && p.evidence === a.evidenceId && p.state === 'REVIEW', 'Use a current review')
        a = gapPlan(this.store.load(r.id, p.reviewId), a)
        if (a.state) return a
      }
      if (a.action === 'probe') {
        need(
          !this.phases(r).some((x) => live(x) && conflict(this.spec(r, x), this.spec(r, p))),
          'Wait for outstanding changes',
        )
        return probe(this, r, p, this.spec(r, p), a)
      }
      if (a.action === 'baseline') {
        need(
          a.evidenceId === p.evidence && p.state === 'REVIEW',
          'Use current evidence for baseline recheck',
        )
        p.forceBaseline = true
      }
      need(p.state !== 'VERIFYING', 'Independent checks are already running')
      if (confirmed(p)) {
        need(!a.checks, 'Reopen with the original checks first')
        need(
          a.reopen && a.note && !this.phases(r).some(live),
          'Provide reopen and explain final workspace drift',
        )
        const spec = this.spec(r, p)
        need(
          !Object.values<Obj>(r.phases).some(
            (q) =>
              q !== p && confirmed(q) && conflict(this.spec(r, q), spec) && q.acceptedAt > p.acceptedAt,
          ),
          'Reopen the latest affected phase',
        )
        p.state = 'REVIEW'
      }
      return this.queueReview(r, p, a.checks)
    }
    if (name === 'decide') return this.decide(r, p, a)
    throw Error('Unsupported operation')
  }
}
