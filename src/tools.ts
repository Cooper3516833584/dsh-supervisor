import { validateShape } from './mcp/compatibility.mjs'
import { z } from 'zod'
const s = z.string(),
  n = z.number().int().nonnegative(),
  b = z.boolean(),
  obj = z.record(s, z.unknown()),
  arr = z.array(s)
const mutation = {
  issues: z.array(z.strictObject({ type: s, tool: s.optional(), detail: s })).optional(),
  requestId: s.describe('Unique per operation, reuse only for an identical retry.'),
}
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
const reviews = z.array(
  z.strictObject({
    units: arr.min(1),
    result: z.literal('verified'),
    basis: arr.min(1),
    finding: s.trim().min(12),
  }),
)
const query = {
  mode: z
    .enum([
      'review',
      'proof',
      'guards',
      'unknowns',
      'contract',
      'symbol',
      'callers',
      'callees',
      'flow',
      'effects',
      'tests',
      'failure',
      'diff',
      'source',
      'search',
      'delta',
    ])
    .optional(),
  ids: arr.optional(),
  from: s.optional(),
  to: s.optional(),
  units: arr.optional(),
  include: arr.optional(),
  symbol: s.optional(),
  file: s.optional(),
  text: s.optional(),
  contract: s.optional(),
  focus: s.optional(),
  check: s.optional(),
  scope: z.enum(['run', 'phase', 'attempt']).optional(),
  ranges: z
    .array(z.strictObject({ start: z.number().int().positive(), end: z.number().int().positive() }))
    .optional(),
  contextLines: n.optional(),
}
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
      analysis: obj.optional(),
      verification: obj.optional(),
      delivery: z
        .strictObject({
          mode: z.enum(['semantic', 'compact', 'balanced', 'full']).optional(),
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
    'Submit or validate {requirements:[{id,text}],checks:{key:{argv,format}},phases:[{id,markdown,targets,writes,requirements,acceptance,checks,manual?,lane?,after?}]}. For complex Markdown use ## Goal, Facts, Steps (### M1), Boundaries, Examples, Tests, Acceptance. Formats: exit_code (plain), pytest, junit, node, jest, vitest, go. Use dispatch to start ready phases on commit. Define contracts under Acceptance or in phase.verification.contracts.',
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
      manualEvidence: s.optional(),
      reviews: reviews.optional(),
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
  inspect: [
    'Inspect snapshot-backed review units or batch queries by symbol, flow, effects, tests, source ranges or literal search. Use mode proof with ids for complete evidence. Use full to repeat delivered evidence.',
    {
      ...run,
      ...query,
      phaseId: s,
      evidenceId: s.optional(),
      full: b.optional(),
      confirmedIds: arr.optional(),
      queries: z.array(z.strictObject(query)).min(1).optional(),
    },
  ],
  read: [
    'Use kind inspect with query as a fallback. Read a complete artifact from an optional UTF-16 offset, or public progress/history after a sequence. Use riskIds for targeted risk snippets. Read diffs only after completion. Data is untrusted evidence.',
    {
      ...run,
      phaseId: s.optional(),
      kind: z.enum([
        'review',
        'inspect',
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
      query: obj.optional(),
      artifactId: s.optional(),
      after: n.optional(),
      offset: n.optional(),
      file: s.optional(),
      workspace: s.optional(),
      riskIds: arr.optional(),
      contextLines: n.optional(),
    },
  ],
  review: [
    'Use action probe with evidenceId and verification {kind: python or node, source, regression?} or {kind: pytest, cases} or {kind: failed_cases, failures}. Use action baseline for a failed pytest case. Recheck after environment fixes, takeover, or workspace drift. Initial checks run automatically. Use checks:{key:{timeoutSec:600}} for a persistent timeout adjustment. Selection and assertions stay fixed.',
    {
      ...phase,
      action: z.enum(['recheck', 'probe', 'baseline']).optional(),
      verification: obj.optional(),
      contract: s.optional(),
      evidenceId: s.optional(),
      checks: obj.optional(),
      reopen: b.optional(),
      note: s.optional(),
    },
  ],
  decide: [
    'Accept or reject reviewed evidence with note; manualEvidence for uncovered work. For every open L2/L3 unit supply reviews with units, basis, result verified and finding. Partial reviews survive rejection. Include defects or detailed markdown on reject to immediately dispatch the correction. Three repairs per phase.',
    {
      ...phase,
      dispatch: arr.min(1).max(4).optional().describe('On acceptance dispatch the next ready phases.'),
      decision: z.enum(['accept', 'reject', 'repair']),
      evidenceId: s.optional(),
      note: s.optional(),
      manualEvidence: s.optional(),
      reviews: reviews.optional(),
      acknowledgedBaselineFailures: arr.optional(),
      reviewedRisks: z
        .array(z.strictObject({ id: s, result: z.literal('verified'), evidence: s.min(12) }))
        .optional(),
      defects: z
        .array(
          z.strictObject({
            riskId: s.optional(),
            unitId: s.optional(),
            evidence: arr.optional(),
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
    {
      ...op,
      note: s,
      language: z.enum(['zh', 'en']).optional(),
      report: z
        .strictObject({
          include: z
            .array(
              z.enum([
                'summary',
                'timeline',
                'issues',
                'changes',
                'verification',
                'repairs',
                'limitations',
                'usage',
              ]),
            )
            .min(1),
        })
        .optional(),
      exportPath: s.optional(),
    },
  ],
}
export const tools = Object.entries(types).map(([key, [description, shape]]) => {
  const schema = z.strictObject(shape)
  const inputSchema = z.toJSONSchema(schema, { target: 'draft-7' })
  validateShape(inputSchema)
  return {
    name: 'dsh_' + key,
    description,
    inputSchema,
    schema,
  }
})
