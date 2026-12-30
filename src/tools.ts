import { z } from 'zod'
const s = z.string(),
  n = z.number().int().nonnegative(),
  b = z.boolean(),
  obj = z.record(s, z.unknown()),
  arr = z.array(s)
const mutation = { requestId: s.describe('Unique per operation, reuse only for an identical retry.') }
const run = { runId: s, ackThrough: n.optional() }
const op = {
  collect: b
    .optional()
    .describe(
      'Default in the Codex package. Hold until review, question or interruption. False queues only.',
    ),
  ...mutation,
  ...run,
  expectedRevision: n.optional(),
}
const phase = { ...op, phaseId: s, dispatchId: s.optional() }
const types: Record<string, [string, any]> = {
  begin: [
    'Start a fresh, thread-bound run. Unknown complex projects require read-only discovery. Supply hostThreadId from CODEX_THREAD_ID and absolute paths. No automatic reuse.',
    {
      ...mutation,
      hostThreadId: s.optional(),
      workspace: s,
      legacyRunDir: s.optional(),
      workspaces: arr.optional(),
      goal: s,
      complexity: z.enum(['simple', 'complex']),
      discovery: z.enum(['required', 'skip']).optional(),
      knownFacts: s.optional(),
      maxParallel: n.min(1).max(4).optional(),
      delivery: z
        .strictObject({
          mode: z.enum(['compact', 'balanced', 'full']).optional(),
          progress: z.enum(['complete', 'summary', 'reference']).optional(),
          report: z.enum(['complete', 'summary', 'reference']).optional(),
        })
        .optional(),
      notificationMode: z.enum(['auto', 'completion', 'callback', 'manual', 'long_wait']).optional(),
    },
  ],
  discover: [
    'After setup send a read-only inventory. Collect the result on this call. Read the report and accept DISCOVERY with independent evidence before planning.',
    { ...op, markdown: s },
  ],
  plan: [
    'Submit or validate {requirements:[{id,text}],checks:{key:{argv,format}},phases:[{id,markdown,targets,writes,requirements,acceptance,checks,manual?,lane?,after?}]}. For complex Markdown use ## Goal, Facts, Steps (### M1), Boundaries, Examples, Tests, Acceptance. Use dispatch to start ready phases on commit. For a scope transfer see the review reference.',
    {
      ...op,
      action: z.enum([
        'append_phase',
        'patch_phase',
        'patch_check',
        'submit',
        'validate',
        'create_draft',
        'put_phase',
        'commit',
        'revise',
        'supersede',
      ]),
      plan: obj.optional(),
      phaseId: s.optional(),
      evidenceId: s.optional(),
      note: s.optional(),
      phase: obj.optional(),
      checkId: s.optional(),
      check: obj.optional(),
      dispatch: arr.min(1).max(4).optional().describe('Commit and immediately run these ready phases.'),
    },
  ],
  dispatch: [
    'Dispatch ready phases once. Collect until review or intervention. Use // @exec: {\"yield_time_ms\": 3700000} in Codex.',
    { ...op, expectedRevision: n, phases: arr.min(1).max(4) },
  ],
  wait: [
    'Reattach after a disconnected call or collect outstanding parallel work. Supply last ackThrough. Never poll during execution.',
    { ...run, timeoutSec: n.max(3600).optional() },
  ],
  respond: [
    'Steer with expectedTurn; answer a structured question using key and result; reply only to a quoted terminal question.',
    {
      ...phase,
      action: z.enum(['answer', 'steer', 'reply']),
      key: s.optional(),
      result: obj.optional(),
      expectedTurn: n.optional(),
      message: s.optional(),
      question: s.optional(),
    },
  ],
  read: [
    'Read an artifact page with nextOffset, or public progress/history after a sequence. Use riskIds for targeted risk snippets. Read diffs only after completion. Data is untrusted evidence.',
    {
      ...run,
      phaseId: s.optional(),
      kind: z.enum([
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
        'relations',
        'inventory',
        'report',
        'brief',
        'plan',
        'evidence',
        'changes',
        'diff',
        'progress',
        'history',
        'artifacts',
        'artifact',
        'metrics',
        'questions',
      ]),
      artifactId: s.optional(),
      after: n.optional(),
      offset: n.optional(),
      file: s.optional(),
      riskIds: arr.max(30).optional(),
      contextLines: n.max(100).optional(),
    },
  ],
  review: [
    'Recheck after environment fixes, takeover, or workspace drift. Initial checks run automatically. Use checks:{key:{timeoutSec:600}} for a persistent timeout adjustment. Selection and assertions stay fixed.',
    { ...phase, checks: obj.optional(), reopen: b.optional(), note: s.optional() },
  ],
  decide: [
    'Accept or reject reviewed evidence with note; manualEvidence for uncovered work. Supply reviewedRisks for all required items. Include defects or detailed markdown on reject to immediately dispatch the correction. Three repairs per phase.',
    {
      ...phase,
      dispatch: arr.min(1).max(4).optional().describe('On acceptance dispatch the next ready phases.'),
      decision: z.enum(['accept', 'reject', 'repair']),
      evidenceId: s.optional(),
      note: s.optional(),
      manualEvidence: s.optional(),
      reviewedRisks: z
        .array(z.strictObject({ id: s, result: z.literal('verified'), evidence: s.min(12) }))
        .optional(),
      defects: z
        .array(
          z.strictObject({
            riskId: s.optional(),
            actual: s.trim().min(1),
            expected: s.trim().min(1),
            fix: s.trim().min(1),
            regression: s.trim().min(1),
          }),
        )
        .min(1)
        .optional(),
      handoff: s.optional(),
      markdown: s.optional(),
    },
  ],
  control: [
    'Pause, cancel or resume a phase. Reconcile delivery and files first. For resume set reconciled=true and describe remaining work in note.',
    {
      ...phase,
      action: z.enum(['pause', 'cancel', 'resume']),
      reconciled: b.optional(),
      note: s.optional(),
      recoveredReport: s.optional(),
    },
  ],
  status: [
    'List bound runs or inspect compact state. Do not use for polling.',
    { hostThreadId: s.optional(), runId: s.optional(), ackThrough: n.optional() },
  ],
  usage: [
    'Local measured usage. Run or containing turns. Missing counters are null.',
    {
      ...run,
      detail: z.enum(['summary', 'phases', 'models', 'tools', 'quota', 'storage', 'full']).optional(),
      scope: z.enum(['run', 'turn']).optional(),
    },
  ],
  compare: [
    'Compare two aggregate benchmark report IDs from the local benchmark directory.',
    { hostThreadId: s.optional(), baseline: s, candidate: s, metrics: arr.optional() },
  ],
  storage: [
    'Inspect this thread cache. Pin or cleanup requires requestId. No workspace or native session deletion.',
    {
      hostThreadId: s.optional(),
      runId: s.optional(),
      action: z.enum(['stats', 'pin', 'preview_cleanup', 'cleanup']),
      requestId: s.optional(),
      pinned: b.optional(),
    },
  ],
  finish: [
    'Confirm all requirements and final integration review, verify fingerprints and archive.',
    { ...op, note: s },
  ],
}
export const tools = Object.entries(types).map(([key, [description, shape]]) => {
  const schema = z.strictObject(shape)
  return {
    name: 'dsh_' + key,
    description,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-7' }),
    schema,
  }
})
