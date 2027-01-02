import { validateShape } from './mcp/compatibility.mjs'
import { z } from 'zod'
const s = z.string(),
  n = z.number().int().nonnegative(),
  b = z.boolean(),
  obj = z.record(s, z.unknown()),
  arr = z.array(s)
const mutation = {
  issues: z.array(z.strictObject({ type: s, tool: s.optional(), detail: s })).optional(),
  requestId: s.describe('Unique per operation, reuse only for an identical retry.').optional(),
}
const concise = {
  verified: z
    .array(
      z.strictObject({
        units: arr.min(1),
        evidence: arr.min(1).optional(),
        coverage: z
          .array(
            z.strictObject({ groups: arr.min(1), source: s.trim().min(1), finding: s.trim().min(12) }),
          )
          .optional(),
        source: s.trim().min(1).optional(),
        finding: s.trim().min(12),
      }),
    )
    .optional(),
  manual: z
    .array(
      z.strictObject({
        units: arr.min(1),
        groups: arr.min(1).optional(),
        source: s.trim().min(1),
        finding: s.trim().min(12),
      }),
    )
    .optional(),
}
const run = { runId: s.optional(), delivery: s.optional(), ackThrough: n.optional() }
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
const phase = { ...op, phaseId: s.optional(), dispatchId: s.optional() }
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
      'proof_index',
      'review_paths',
      'proof',
      'behavior',
      'entrypoints',
      'equivalent_paths',
      'effect_sources',
      'policy_coverage',
      'identity_resolution',
      'missing_assertions',
      'changed_behavior',
      'failure_identity',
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
    'Bind and prepare a run. Agent text is the default even with requestId. For JSON specify structured. Use startDiscovery for inventory. Copy with prepare {mode:source_copy,destinationParent}. Supply hostThreadId only from the host.',
    {
      ...mutation,
      hostThreadId: s.optional(),
      startDiscovery: b.optional(),
      collect: b.optional(),
      taskId: s.optional(),
      workspace: s,
      prepare: obj.optional(),
      reporting: obj.optional(),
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
    'Run a read-only inventory or supplement a rejected one.',
    { ...op, markdown: s.optional() },
  ],
  plan: [
    'Submit requirements, checks and phases with title, targets, writes, requirements, steps, examples, acceptance and checks. Confirm discoveryReview and dispatch together. Use inherit for extra scope.',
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
      discoveryReview: z
        .strictObject({
          delivery: s,
          confirmed: arr,
          finding: s.trim().min(12),
          resolution: s.optional(),
        })
        .optional(),
      inherit: s.optional(),
      additionalTargets: arr.optional(),
      remainingWork: arr.optional(),
      preserve: arr.optional(),
      plan: obj.optional(),
      phaseId: s.optional(),
      evidenceId: s.optional(),
      note: s.optional(),
      purpose: z.enum(['scope_extension', 'repair']).optional(),
      phase: obj.optional(),
      manualEvidence: s.optional(),
      reviews: reviews.optional(),
      ...concise,
      checkId: s.optional(),
      check: obj.optional(),
      dispatch: arr.min(1).max(4).optional().describe('Commit and immediately run these ready phases.'),
    },
  ],
  dispatch: [
    'Start ready phases and collect through completion.',
    { ...op, expectedRevision: n.optional(), phases: arr.min(1).max(4).optional() },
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
    'Use review_paths with units or B ids for behavior, include source, assertions or effects. Use proof_index for sites. Full true expands proof bundles.',
    {
      ...run,
      ...query,
      phaseId: s.optional(),
      evidenceId: s.optional(),
      full: b.optional(),
      confirmedIds: arr.optional(),
      queries: z.array(z.strictObject(query)).min(1).optional(),
    },
  ],
  read: [
    'Read facts by ID, missing sections via resume_delivery, or delivery section proof filtered by units, file or ids. Use full without filters for the original archive.',
    {
      ...run,
      phaseId: s.optional(),
      section: s.optional(),
      ids: arr.optional(),
      include: arr.optional(),
      receivedSections: arr.optional(),
      units: arr.optional(),
      kind: z.enum([
        'facts',
        'resume_delivery',
        'delivery',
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
    'Use focused_tests with verification.paths (pytest files or node IDs) in an isolated copy. Checkpoint findings, verify_gap, probe or recheck after drift.',
    {
      ...phase,
      action: z
        .enum([
          'checkpoint',
          'recheck',
          'verify_gap',
          'probe',
          'baseline',
          'failed_cases',
          'changed_tests',
          'selected_tests',
          'focused_tests',
          'function_cases',
          'integration',
          'compare',
        ])
        .optional(),
      ...concise,
      replacesProbe: s.optional(),
      correction: s.optional(),
      expect: s.optional(),
      gap: s.optional(),
      verification: obj.optional(),
      contract: s.optional(),
      evidenceId: s.optional(),
      checks: obj.optional(),
      reopen: b.optional(),
      note: s.optional(),
    },
  ],
  decide: [
    'Use verified with units and finding. For multiple B groups supply coverage [{groups,source,finding}] per behavior. Reject with defects to start repair directly.',
    {
      ...phase,
      dispatch: arr.min(1).max(4).optional().describe('On acceptance dispatch the next ready phases.'),
      draft: s.optional(),
      decision: z.enum(['accept', 'reject', 'repair']),
      evidenceId: s.optional(),
      note: s.optional(),
      manualEvidence: s.optional(),
      reviews: reviews.optional(),
      ...concise,
      acknowledgedBaselineFailures: arr.optional(),
      reviewedRisks: z
        .array(z.strictObject({ id: s, result: z.literal('verified'), evidence: s.min(12) }))
        .optional(),
      defects: z
        .array(
          z.strictObject({
            riskId: s.optional(),
            unit: s.optional(),
            unitId: s.optional(),
            evidence: arr.optional(),
            actual: s.trim().min(1),
            expected: s.trim().min(1),
            fix: s.trim().min(1).optional(),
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
    'Pause, cancel, resume after reconciliation, or reconcile_preparation before implementation.',
    {
      ...phase,
      action: z.enum(['pause', 'cancel', 'resume', 'reconcile_preparation']),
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
    'Measured counters and estimated attribution. Use task for all linked attempts or phase with phaseId.',
    {
      ...run,
      taskId: s.optional(),
      phaseId: s.optional(),
      detail: z.enum(['summary', 'phases', 'models', 'tools', 'quota', 'storage', 'full']).optional(),
      scope: z.enum(['run', 'turn', 'task', 'phase']).optional(),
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
      note: s.optional(),
      summary: s.optional(),
      deliverables: arr
        .optional()
        .describe(
          'Required files relative to the main workspace, including final configuration and docs.',
        ),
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
  const schema = z.strictObject({ ...shape, view: z.enum(['agent', 'structured', 'full']).optional() })
  const inputSchema = z.toJSONSchema(schema, { target: 'draft-7' })
  validateShape(inputSchema)
  return {
    name: 'dsh_' + key,
    description,
    inputSchema,
    schema,
  }
})
