// Only aggregate counters cross the thread boundary. No messages are returned.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
const keys = [
  'input_tokens',
  'cached_input_tokens',
  'cache_write_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
]
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export const directory = () =>
  path.resolve(process.env.DSH_BENCH_DIR || path.join(os.homedir(), '.dsh-supervisor', 'benchmarks'))
function valid(id) {
  return /^[a-zA-Z0-9_-]{1,100}$/.test(id)
}
const uuid = (x) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(x)
function findSession(root, id) {
  if (!uuid(id) || !fs.existsSync(root)) return
  // Recent UUIDv7 threads can be located without a recursive scan.
  const date = new Date(parseInt(id.slice(0, 13).replace('-', ''), 16))
  for (const delta of [0, -1, 1]) {
    const dir = path.join(
      root,
      ...new Date(+date + delta * 86400000).toISOString().slice(0, 10).split('-'),
    )
    if (!fs.existsSync(dir)) continue
    const file = fs.readdirSync(dir).find((x) => x.endsWith('-' + id + '.jsonl'))
    if (file) return path.join(dir, file)
  }
  function walk(dir, depth) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith('-' + id + '.jsonl')) return path.join(dir, f.name)
      if (depth > 0 && f.isDirectory() && /^\d+$/.test(f.name)) {
        const result = walk(path.join(dir, f.name), depth - 1)
        if (result) return result
      }
    }
  }
  return walk(root, 3)
}
// Only follow new records in the bound thread. Never keep a worker alive to collect metrics.
export function onCompletion(
  thread,
  refresh,
  sessions = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions'),
) {
  let watch,
    reading = false,
    again = false,
    stopped = false
  const stop = () => {
    stopped = true
    watch?.close()
  }
  try {
    const file = findSession(sessions, thread)
    if (!file) return stop
    let offset = fs.statSync(file).size
    const update = async () => {
      if (reading) {
        again = true
        return
      }
      reading = true
      try {
        do {
          again = false
          const size = fs.statSync(file).size
          if (size < offset) return stop()
          if (size === offset) continue
          const input = fs.createReadStream(file, { start: offset, end: size - 1 })
          let rest = '',
            done = false
          for await (const chunk of input) {
            const rows = (rest + chunk.toString('latin1')).split('\n')
            rest = rows.pop()
            for (const line of rows) {
              if (!line.includes('task_complete') && !line.includes('turn_aborted')) continue
              try {
                const event = JSON.parse(line)
                if (
                  event.type === 'event_msg' &&
                  ['task_complete', 'turn_aborted'].includes(event.payload?.type)
                )
                  done = true
              } catch {}
            }
          }
          offset = size - rest.length
          if (done && !stopped) {
            stop()
            await refresh()
          }
        } while (again && !stopped)
      } catch {
        stop()
      } finally {
        reading = false
      }
    }
    watch = fs.watch(file, { persistent: false }, (event) =>
      event === 'rename' ? stop() : void update(),
    )
    watch.on('error', stop)
    void update()
  } catch {
    stop()
  }
  return stop
}
const sum = (rows, k) =>
  rows.length && rows.every((x) => Number.isSafeInteger(x[k]) && x[k] >= 0)
    ? rows.reduce((n, x) => n + x[k], 0)
    : null
export function aggregate(rows) {
  const totals = Object.fromEntries(keys.map((k) => [k, sum(rows, k)]))
  const { input_tokens: i, cached_input_tokens: c, output_tokens: o } = totals
  return {
    responses: rows.length,
    ...totals,
    uncached_input_tokens: i == null || c == null || i < c ? null : i - c,
    effective: [i, c, o].includes(null) || c > i ? null : i - c + o,
  }
}
function by(rows, key) {
  return Object.fromEntries(
    [...new Set(rows.map((x) => x[key]))].map((k) => [k, aggregate(rows.filter((x) => x[key] === k))]),
  )
}
export async function collect(thread, opts = {}) {
  const {
    start = 0,
    end = Date.now(),
    turn,
    scope = 'run',
    markers = [],
    windows,
    phaseId,
    runId,
    sessions = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions'),
  } = opts
  const file = findSession(sessions, thread)
  if (!file) return { available: false, reason: 'Local host usage unavailable', main: aggregate([]) }
  const rows = [],
    limits = [],
    turns = new Map(),
    seen = new Set()
  const observations = new Map()
  const visibleCalls = new Set(),
    visibleResults = new Map()
  let active = '',
    invalid = 0
  const input = fs.createReadStream(file, { encoding: 'utf8' })
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (
      !line.includes('token_usage_record') &&
      !line.includes('event_msg') &&
      !line.includes('turn_context') &&
      !(
        runId &&
        line.includes('response_item') &&
        (line.includes('function_call') || line.includes('custom_tool_call'))
      )
    )
      continue
    let x
    try {
      x = JSON.parse(line)
    } catch {
      invalid++
      continue
    }
    const p = x.payload,
      t = Date.parse(x.timestamp)
    if (!p || !Number.isFinite(t)) continue
    if (runId && x.type === 'response_item' && p.call_id) {
      if (['custom_tool_call', 'function_call'].includes(p.type)) {
        const code = p.type === 'custom_tool_call',
          text = code ? p.input : p.arguments
        const direct = /^dsh_|^mcp__dsh[-_]supervisor__dsh_/.test(p.name || '')
        const tools = code
          ? [...String(text).matchAll(/(?:mcp__dsh[-_]supervisor__|\b)dsh_(\w+)\s*\(/g)].map((x) => x[1])
          : direct
            ? [p.name.split('dsh_').at(-1)]
            : []
        observations.set(p.call_id, {
          t,
          turn: active,
          code,
          hostWait: p.name === 'wait' && !direct,
          tools,
          activity: /reconcile_preparation/.test(text)
            ? 'PREPARATION_RECOVERY'
            : /resume_delivery/.test(text)
              ? 'RECOVERY'
              : tools.includes('inspect')
                ? 'SOURCE_INSPECTION'
                : tools.includes('review')
                  ? 'INDEPENDENT_VERIFICATION'
                  : tools.includes('respond')
                    ? 'EXECUTION_INTERVENTION'
                    : tools.includes('decide') && /reject/.test(text)
                      ? 'REPAIR_PLANNING'
                      : tools.includes('finish')
                        ? 'FINAL_REVIEW'
                        : tools.includes('dispatch')
                          ? 'DISPATCH'
                          : tools.includes('begin')
                            ? 'WORKSPACE_PREPARATION'
                            : undefined,
          shell: /\b(?:exec_command|write_stdin)\b/.test(code ? text : p.name),
          input: text?.length || 0,
          phase: markers.findLast((x) => x.time <= t)?.phase || 'preparation',
        })
      } else if (
        ['custom_tool_call_output', 'function_call_output'].includes(p.type) &&
        observations.has(p.call_id)
      ) {
        const record = observations.get(p.call_id)
        const text = Array.isArray(p.output)
          ? p.output.map((x) => x?.text || '').join('')
          : typeof p.output === 'string'
            ? p.output
            : ''
        record.output = text.length
        record.emptyWait =
          record.hostWait &&
          /Script running with cell ID/.test(text) &&
          !text
            .split(/Output:\s*/)
            .at(-1)
            ?.trim()
        record.truncated = /output (?:was )?truncated|truncated output|tokens truncated/i.test(text)
        record.error =
          /Script failed|exited with code [1-9]|"isError":\s*true|"ok":\s*false,\s*"error"|Traceback \(most recent call last\)/i.test(
            text,
          )
      }
      if (p.type === 'function_call' && /^dsh_|^mcp__dsh[-_]supervisor__dsh_/.test(p.name || '')) {
        try {
          if (JSON.parse(p.arguments).runId === runId) visibleCalls.add(p.call_id)
        } catch {}
      }
      if (
        p.type === 'function_call_output' &&
        visibleCalls.has(p.call_id) &&
        typeof p.output === 'string'
      )
        visibleResults.set(p.call_id, p.output.length)
    }
    if (
      x.type === 'turn_context' ||
      (x.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(p.type))
    ) {
      const id = p.turn_id || active
      if (!id) continue
      const v = turns.get(id) || { start: t }
      if (x.type === 'turn_context') {
        active = id
        if (p.cwd) v.workspaceHash = createHash('sha256').update(path.resolve(p.cwd)).digest('hex')
        v.effort = p.effort ?? p.reasoning_effort ?? v.effort
        v.model = p.model ?? v.model
      }
      if (p.type === 'task_started') {
        active = id
        v.start = t
      }
      if (p.type === 'task_complete' || p.type === 'turn_aborted') {
        v.end = t
        v.aborted = p.type === 'turn_aborted'
        if (p.error)
          v.failure =
            typeof p.error.codex_error_info === 'string' ? p.error.codex_error_info : 'task_error'
        active = ''
      }
      turns.set(id, v)
    }
    if (x.type === 'event_msg' && p.type === 'token_count' && p.rate_limits)
      limits.push({ t, primary: p.rate_limits.primary, secondary: p.rate_limits.secondary })
    const guardian =
      x.type === 'event_msg' && p.type === 'raw_response_completed' && p.guardian?.parent_turn_id
    if (!guardian && x.type !== 'token_usage_record') continue
    if (!guardian && p.thread_id && p.thread_id !== thread) continue
    const stats = guardian ? p.token_usage : p.usage
    if (!stats || !p.response_id || seen.has(p.response_id)) continue
    seen.add(p.response_id)
    const id = guardian || p.turn_id || active
    const marker = markers.findLast((m) => m.time <= t)
    rows.push({
      t,
      id,
      phaseId: marker?.id,
      guardian: !!guardian,
      model: p.model || turns.get(id)?.model || 'unknown',
      phase: t < start ? 'preparation' : t > end ? 'reporting' : marker?.phase || 'preparation',
      ...Object.fromEntries(keys.map((k) => [k, stats[k]])),
    })
  }
  const selected = turn
    ? [turn]
    : [...turns]
        .filter(([, v]) =>
          (windows || [{ start, end }]).some((w) => v.start <= w.end && (v.end ?? Infinity) >= w.start),
        )
        .map(([id]) => id)
  const complete =
    selected.length > 0 &&
    selected.every((id) => turns.get(id)?.end && !turns.get(id).aborted) &&
    !turns.get(selected.at(-1))?.failure
  const full = ['turn', 'task'].includes(scope) || turn
  const included = rows.filter((x) =>
    full ? selected.includes(x.id) : x.t >= start && x.t <= end && (!phaseId || x.phaseId === phaseId),
  )
  const main = included.filter((x) => !x.guardian),
    guardian = included.filter((x) => x.guardian)
  const lo = full ? Math.min(...selected.map((id) => turns.get(id)?.start ?? Infinity)) : start
  const hi = full ? Math.max(...selected.map((id) => turns.get(id)?.end ?? Date.now())) : end
  const obs = [...observations.values()].filter((x) =>
    full
      ? selected.includes(x.turn)
      : x.t >= start &&
        x.t <= end &&
        (!phaseId || markers.findLast((m) => m.time <= x.t)?.id === phaseId),
  )
  const counts = (arr) => ({
    roundTrips: arr.length,
    inputCharacters: arr.reduce((s, x) => s + x.input, 0),
    visibleCharacters: arr.reduce((s, x) => s + (x.output || 0), 0),
    missingOutputs: arr.filter((x) => x.output == null).length,
    possibleErrors: arr.filter((x) => x.error).length,
    possibleTruncations: arr.filter((x) => x.truncated).length,
  })
  const labels = {
    preparation: 'HOST_SETUP',
    inventoryReview: 'DISCOVERY_REVIEW',
    planning: 'PLANNING',
    execution: 'DISPATCH',
    repair: 'REPAIR_PLANNING',
    review: 'IMPLEMENTATION_REVIEW',
    integration: 'FINAL_REVIEW',
    reporting: 'FINAL_RESPONSE',
    finish: 'REPORTING',
    discovery: 'DISCOVERY',
    recovery: 'RECOVERY',
  }
  for (const x of obs)
    x.stage =
      x.shell && x.tools.length ? 'UNATTRIBUTED' : x.activity || labels[x.phase] || 'UNATTRIBUTED'
  let last = -Infinity
  for (const x of main) {
    const calls = obs.filter((c) => c.turn === x.id && c.t > last && c.t <= x.t)
    const tags = [...new Set(calls.map((c) => c.stage))]
    x.stage = tags.length > 1 ? 'UNATTRIBUTED' : tags[0] || labels[x.phase] || 'UNATTRIBUTED'
    last = x.t
  }
  const stageEstimates = by(main, 'stage')
  for (const [stage, counters] of Object.entries(stageEstimates)) {
    const samples = main.filter((x) => x.stage === stage)
    const calls = obs.filter((x) => x.stage === stage)
    Object.assign(counters, counts(calls), {
      observedSpanMs: samples.length > 1 ? samples.at(-1).t - samples[0].t : null,
    })
  }
  const publicTools = runId
    ? {
        scope: full ? 'containing turns' : 'run time window',
        ...counts(obs),
        hostWaits: obs.filter((x) => x.hostWait).length,
        emptyHostWaits: obs.filter((x) => x.emptyWait).length,
        codeMode: counts(obs.filter((x) => x.code)),
        dshReferences: counts(obs.filter((x) => x.tools.length)),
        byDshTool: Object.fromEntries(
          [...new Set(obs.flatMap((x) => x.tools))].map((name) => {
            const matching = obs.filter((x) => x.tools.includes(name))
            return [
              name,
              {
                references: matching.reduce((n, x) => n + x.tools.filter((t) => t === name).length, 0),
                isolatedPossibleErrors: matching.filter(
                  (x) => x.error && !x.shell && x.tools.length === 1,
                ).length,
              },
            ]
          }),
        ),
        shell: counts(obs.filter((x) => x.shell)),
        reviewShell: obs.filter((x) => x.shell && ['review', 'integration'].includes(x.phase)).length,
        mixed: counts(obs.filter((x) => x.shell && x.tools.length)),
        byPhase: Object.fromEntries(
          [...new Set(obs.map((x) => x.phase))].map((p) => [
            p,
            counts(obs.filter((x) => x.phase === p)),
          ]),
        ),
      }
    : undefined
  const quota = {}
  for (const k of ['primary', 'secondary']) {
    const data = limits.filter((x) => x.t >= lo && x.t <= hi && x[k]).map((x) => x[k])
    const a = data[0],
      b = data.at(-1)
    quota[k] = data.length
      ? {
          samples: data.length,
          windowMinutes: a.window_minutes,
          first: a.used_percent,
          last: b.used_percent,
          observedDelta:
            data.length > 1 &&
            data.every((x) => x.resets_at === a.resets_at) &&
            b.used_percent >= a.used_percent
              ? b.used_percent - a.used_percent
              : null,
        }
      : null
  }
  return {
    workspaceHash: selected.length === 1 ? turns.get(selected[0])?.workspaceHash : undefined,
    available: !!main.length,
    stageEstimates,
    turnIds: selected,
    publicTools,
    hostVisibleCharacters: visibleResults.size
      ? [...visibleResults.values()].reduce((x, y) => x + y, 0)
      : null,
    visibleToolResults: visibleResults.size,
    complete,
    invalid,
    turns: selected.length,
    aborted: selected.some((id) => turns.get(id)?.aborted) || !!turns.get(selected.at(-1))?.failure,
    interruptions: selected.flatMap((id, i) => {
      const turn = turns.get(id)
      if (!turn?.failure && !turn?.aborted) return []
      const next = selected[i + 1]
      const response = next && main.find((x) => x.id === next)
      return [
        {
          turn: id,
          reason: turn.failure || 'turn_aborted',
          resumedIn: next,
          firstResponse: response ? aggregate([response]) : undefined,
        },
      ]
    }),
    start: Number.isFinite(lo) ? lo : null,
    end: complete ? hi : null,
    efforts: [...new Set(selected.map((id) => turns.get(id)?.effort || 'unknown'))],
    turnTotal: full ? aggregate(main) : undefined,
    beforeBegin: full ? aggregate(main.filter((x) => x.t < start)) : undefined,
    afterFinish: full ? aggregate(main.filter((x) => x.t > end)) : undefined,
    runWindow: {
      start,
      end,
      main: aggregate(main.filter((x) => x.t >= start && x.t <= end)),
      phaseEstimate: by(
        main.filter((x) => x.t >= start && x.t <= end),
        'phase',
      ),
    },
    main: aggregate(main),
    guardian: aggregate(guardian),
    combined: aggregate(included),
    models: by(main, 'model'),
    phaseEstimate: by(main, 'phase'),
    guardianPhaseEstimate: by(guardian, 'phase'),
    quota,
    quotaCaveat: 'Observed samples only. Other threads and reset windows affect quota.',
  }
}
export async function usage(engine, r, a) {
  const task = a.scope === 'task'
  if (a.taskId && a.taskId !== (r.taskId || r.id)) throw Error('Conflicting task identity')
  if (a.scope === 'phase' && !engine.phases(r).some((x) => x.id === a.phaseId))
    throw Error('Specify a known phaseId')
  const runs = task
    ? [...engine.runs.values()].filter((x) => (x.taskId || x.id) === (r.taskId || r.id))
    : [r]
  const windows = runs.map((x) => ({ start: x.created, end: x.closed || x.cancelledAt || Date.now() }))
  const start = Math.min(...windows.map((w) => w.start)),
    end = Math.max(...windows.map((w) => w.end))
  const closed = runs.every((x) => x.closed || x.cancelledAt) ? end : undefined
  const markers = runs
    .flatMap((run) =>
      engine.store.db
        .prepare(
          "SELECT time,phase,kind,json_extract(data,'$.action') AS action FROM events WHERE run=? AND kind IN ('created','starting','review_ready','check_error','decision','planned','finished','cancelled','interrupted','recovery_required','probe') ORDER BY seq",
        )
        .all(run.id),
    )
    .sort((a, b) => a.time - b.time)
    .map((x) => ({
      id: x.phase,
      time: x.time,
      phase: ['interrupted', 'cancelled', 'recovery_required'].includes(x.kind)
        ? 'recovery'
        : x.kind === 'probe'
          ? 'review'
          : x.kind === 'finished'
            ? 'finish'
            : x.kind === 'starting'
              ? x.phase === 'DISCOVERY'
                ? 'discovery'
                : x.action === 'repair'
                  ? 'repair'
                  : 'execution'
              : x.kind === 'review_ready' && x.phase === 'DISCOVERY'
                ? 'inventoryReview'
                : x.kind === 'review_ready' || x.kind === 'check_error'
                  ? 'review'
                  : x.kind === 'decision' && x.phase !== 'DISCOVERY'
                    ? 'integration'
                    : 'planning',
    }))
  let host
  try {
    host = await collect(engine.ctx.thread, {
      runId: r.id,
      start,
      end,
      windows,
      phaseId: a.scope === 'phase' ? a.phaseId : undefined,
      scope: a.scope,
      markers,
    })
  } catch {
    host = { available: false, reason: 'Local host metadata not readable' }
  }
  const phases = runs.flatMap((run) =>
    engine
      .phases(run)
      .filter((p) => a.scope !== 'phase' || p.id === a.phaseId)
      .map((p) => ({ runId: run.id, id: p.id, ...p.stats, repairs: p.repairs, takeover: !!p.takeover })),
  )
  const samples = phases.flatMap((x) => (x.tokens ? [x.tokens] : []))
  const dsh = {
    model: runs.every((x) => x.model === r.model) ? r.model : 'mixed',
    provider: runs.every((x) => x.provider === r.provider) ? r.provider : 'mixed',
    messages: phases.reduce((n, x) => n + x.models, 0),
    samples: samples.reduce((n, x) => n + x.samples, 0),
    ...Object.fromEntries(
      [
        'inputTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
        'outputTokens',
        'reasoningTokens',
        'totalTokens',
      ].map((k) => [k, samples.every((v) => v.counts?.[k] === v.samples) ? sum(samples, k) : null]),
    ),
  }
  dsh.complete = dsh.messages === dsh.samples && !!dsh.samples && dsh.totalTokens != null
  const archiveBytes = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).reduce((n, f) => {
      const file = path.join(dir, f.name)
      return n + (f.isDirectory() ? archiveBytes(file) : f.isFile() ? fs.statSync(file).size : 0)
    }, 0)
  let bytes = null
  try {
    bytes = runs.reduce((n, x) => n + archiveBytes(x.dir), 0)
  } catch {}
  function totals(xs) {
    const merged = {}
    for (const x of xs)
      for (const [k, v] of Object.entries(x || {})) {
        if (typeof v === 'number') merged[k] = (merged[k] || 0) + v
        else if (v && typeof v === 'object' && !Array.isArray(v)) merged[k] = totals([merged[k], v])
      }
    return merged
  }
  const total = (k) => runs.reduce((n, x) => n + (x.reviewMetrics?.[k] || 0), 0)
  const summary = {
    attributionMethod:
      'Estimated from public operation timestamps. Tool character counts are separate. Mixed operations may be unattributed.',
    taskId: r.taskId || r.id,
    runId: r.id,
    closed,
    attempts: runs.map((x) => ({
      id: x.id,
      start: x.created,
      end: x.closed || x.cancelledAt,
      cancelled: !!x.cancelledAt,
    })),
    stageEstimates: host.stageEstimates,
    diagnostics: {
      preparationRecoveryTokens: host.stageEstimates?.PREPARATION_RECOVERY?.effective ?? null,
      redundantDiscoveryCount: Math.max(
        0,
        markers.filter((x) => x.id === 'DISCOVERY' && x.phase === 'discovery').length - 1,
      ),
      unchangedProofCount: total('proofReferences'),
      repeatedEvidenceBytes: total('repeatedEvidenceBytes'),
      reusedFindingCount: total('unitsInherited'),
      reopenedBehaviorCount: total('unitsReopened'),
      unreviewedDeliveredCount: runs
        .flatMap((x) => engine.phases(x))
        .flatMap((x) => Object.values(x.transmission?.proof || {}))
        .filter((x) => x.state === 'sent').length,
      verificationReplayCount: total('verificationReplays'),
      redundantVerificationCount: total('probeReuses'),
      partialDecisionRetries: total('partialDecisionRetries'),
      deliveryRecoveryCalls: total('deliveryRecoveryCalls'),
      hostTruncationCount: host.publicTools?.possibleTruncations ?? null,
      shellInspectionCalls: host.publicTools?.byPhase?.review?.roundTrips
        ? host.publicTools.reviewShell
        : null,
    },

    workspaceHash: createHash('sha256').update(r.workspace).digest('hex'),
    scope: a.scope || 'run',
    measurementStatus: !closed
      ? 'RUNNING'
      : !host.available || host.invalid || host.main?.effective == null || host.aborted
        ? 'INCOMPLETE'
        : ['task', 'turn'].includes(a.scope) && host.complete
          ? 'FINAL'
          : 'PROVISIONAL',
    provisional:
      !closed ||
      !host.complete ||
      !['task', 'turn'].includes(a.scope) ||
      !host.available ||
      !!host.invalid,
    host: host.main,
    runWindow: host.runWindow,
    turnTotal: host.turnTotal,
    beforeBegin: host.beforeBegin,
    afterFinish: host.afterFinish,
    hostEffectiveTokens: host.main?.effective ?? null,
    interruptions: host.interruptions,
    publicTools: host.publicTools,
    hostVisibleCharacters: host.hostVisibleCharacters ?? null,
    visibleToolResults: host.visibleToolResults ?? 0,
    archiveBytes: bytes,
    hostRetryDelayMs: null,
    hostReviewMs: null,
    mcpResponseBytes: runs
      .flatMap((x) => Object.values(x.toolMetrics || {}))
      .reduce((n, v) => n + (v.mcpResponseBytes || 0), 0),
    review: {
      ...(task ? totals(runs.map((x) => x.reviewMetrics)) : r.reviewMetrics),
      probeCalls: phases.reduce((n, p) => n + (p.probeCalls || 0), 0),
      repairs: phases.reduce((n, p) => n + (p.repairs || 0), 0),
    },
    attribution: ['turn', 'task'].includes(a.scope)
      ? 'Whole turns may include other runs. Use the run window for per-run estimates.'
      : undefined,
    guardian: host.guardian,
    combined: host.combined,
    available: host.available,
    dsh,
    durationMs: a.scope === 'phase' ? null : end - start,
  }
  const tools = {
    events: engine.store.metrics(r.id),
    calls: task ? totals(runs.map((x) => x.toolMetrics)) : r.toolMetrics,
    waits: task ? totals(runs.map((x) => x.waits)) : r.waits,
    collections: task ? totals(runs.map((x) => x.collections)) : r.collections,
  }
  const detail = {
    phases: {
      phases,
      hostEstimate: task ? host.phaseEstimate : host.runWindow?.phaseEstimate || host.phaseEstimate,
      guardianEstimate: host.guardianPhaseEstimate,
    },
    models: host.models,
    tools,
    quota: { ...host.quota, note: host.quotaCaveat },
    storage: engine.cacheStats(r),
  }
  if (a.detail === 'full') return { ...summary, hostRecord: host, ...detail }
  return detail[a.detail] ?? summary
}
const metrics = [
  'effective',
  'uncached_input_tokens',
  'guardianResponses',
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
  'responses',
  'durationMs',
  'guardianEffective',
  'combinedEffective',
  'dshTokens',
  'repairs',
  'takeovers',
  'waits',
  'toolCharacters',
  'reviewEffective',
  'executionEffective',
]
export function compare(a, b, fields = metrics) {
  const reasons = []
  for (const key of ['source', 'prompt', 'checks', 'model', 'effort', 'environment'])
    if (!a[key] || a[key] !== b[key] || String(a[key]).split(',').includes('unknown'))
      reasons.push('mismatch or unknown ' + key)
  if (!a.passed || !b.passed) reasons.push('acceptance incomplete')
  if (!a.complete || !b.complete) reasons.push('incomplete measurement')
  if (!a.thread || !b.thread || a.thread === b.thread) reasons.push('independent threads required')
  if (!a.start || !b.start || !a.end || !b.end || (a.start < b.end && b.start < a.end))
    reasons.push('overlapping or missing time windows')
  if (a.mode !== 'pure' || b.mode !== 'delegated') reasons.push('expected pure and delegated')
  const values = {}
  for (const key of fields) {
    if (!metrics.includes(key)) throw Error('Unknown metric')
    const x = a.values?.[key],
      y = b.values?.[key]
    values[key] = {
      baseline: Number.isFinite(x) ? x : null,
      candidate: Number.isFinite(y) ? y : null,
      savedPercent:
        !reasons.length && x > 0 && Number.isFinite(y) ? Math.round(10000 * (1 - y / x)) / 100 : null,
    }
  }
  return { comparable: !reasons.length, reasons, values }
}
export function compareIds(a) {
  const read = (id) => {
    if (!valid(id)) throw Error('Invalid report ID')
    const file = path.join(directory(), id + '.json')
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 1024 ** 2)
      throw Error('Invalid benchmark report')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data.schema !== 'dsh-bench-1') throw Error('Unexpected report format')
    return data
  }
  return compare(read(a.baseline), read(a.candidate), a.metrics)
}
export function report(manifest, record, passed, stats = {}) {
  const main = record.main
  const phases = stats.phases?.phases || []
  const pure = manifest.mode === 'pure'
  return {
    schema: 'dsh-bench-1',
    measurementStatus:
      record.invalid || !record.available ? 'INCOMPLETE' : record.complete ? 'FINAL' : 'PROVISIONAL',
    runWindow: stats.runWindow?.main,
    mode: manifest.mode,
    source: manifest.source,
    prompt: manifest.prompt,
    checks: manifest.checks,
    environment: manifest.environment,
    model: Object.keys(record.models || {}).join(','),
    effort: record.efforts?.join(','),
    thread: hash(manifest.thread),
    start: record.start,
    end: record.end,
    complete: !!(
      record.complete &&
      record.available &&
      !record.invalid &&
      record.turns === 1 &&
      main.effective != null &&
      (pure || stats.runId)
    ),
    passed,
    values: {
      ...main,
      reviewEffective: stats.phases?.hostEstimate?.review?.effective ?? null,
      executionEffective: stats.phases?.hostEstimate?.execution?.effective ?? null,
      durationMs: record.end ? record.end - record.start : null,
      guardianResponses: record.guardian?.responses,
      guardianEffective: record.guardian?.effective,
      combinedEffective: record.combined?.effective,
      dshTokens: pure ? 0 : stats.dsh?.complete ? stats.dsh.totalTokens : null,
      repairs: pure ? 0 : phases.reduce((n, p) => n + p.repairs, 0),
      takeovers: pure ? 0 : phases.filter((x) => x.takeover).length,
      waits: pure ? 0 : (stats.tools?.waits?.calls ?? 0),
      toolCharacters: pure
        ? null
        : stats.tools?.calls
          ? Object.values(stats.tools.calls).reduce((n, x) => n + x.chars, 0)
          : null,
    },
    quota: record.quota,
  }
}
