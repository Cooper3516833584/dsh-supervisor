import { compile } from './planning/compiler.mjs'
import { normalizeBaseline } from './verification/replay.mjs'
import { contracts, contractPrompt } from './review/contracts.mjs'
import { valid, type Obj } from './storage.js'
import { need } from './dsh/util.mjs'
import { validate, within, fingerprint, checkTimeout } from './checks.mjs'
export const sections = ['Goal', 'Facts', 'Steps', 'Boundaries', 'Examples', 'Tests', 'Acceptance']
export function brief(md: string, complex: boolean) {
  need(
    typeof md === 'string' && md.trim().length >= 40 && !/\b(TODO|TBD|FIXME)\b|<insert here>/i.test(md),
    'Write a concrete brief without placeholders',
  )
  if (!complex) return
  for (const name of sections)
    need(
      new RegExp('^## ' + name + '[ \\t]*\\r?\\n(?!\\s*#)\\s*[^#\\s]', 'mi').test(
        md
          .replace(/^### M/gm, 'Milestone M')
          .replace(/^### ([\w-]+) (.+) \[(critical|high|normal)\]/gim, 'Contract $1 $2'),
      ),
      'Missing populated heading: ## ' + name,
    )
  need(/^### M\d+\b/m.test(md), 'Use named milestones such as ### M1')
}
export function planFor(r: Obj, input: Obj) {
  const plan = structuredClone(input)
  plan.repo = r.workspace
  for (const table of [plan.checks, plan.selfChecks]) {
    for (const [key, c] of Object.entries<Obj>(table || {})) {
      need(
        valid(key) && !c.argv?.some((s: any) => typeof s !== 'string' || s.includes('\0')),
        'Invalid check key or arguments',
      )
      if (['text', 'exit_code'].includes(c.format)) delete c.format
      if (table === plan.checks) normalizeBaseline(c, r.verification)
      if (c.timeoutSec != null) checkTimeout(c)
      if (c.format)
        need(
          ['pytest', 'junit', 'node', 'jest', 'vitest', 'go'].includes(c.format),
          'Unsupported test format at checks.' + key + '.format',
        )
    }
  }
  plan.maxParallel = r.maxParallel
  need(Array.isArray(plan.phases) && plan.phases.length, 'Plan requires phases')
  need(r.complex || plan.phases.length === 1, 'Simple runs take one phase')
  need(
    Array.isArray(plan.requirements) && plan.requirements.length,
    'List all requirements as {id,text}',
  )
  const req = new Set<string>()
  for (const q of plan.requirements) {
    need(valid(q.id) && q.text?.trim() && !req.has(q.id), 'Invalid or duplicate requirement')
    req.add(q.id)
  }
  const covered = new Set<string>()
  for (const p of plan.phases) {
    need(valid(p.id) && p.id !== 'DISCOVERY', 'Invalid phase ID')
    if (p.risks)
      need(
        Array.isArray(p.risks) &&
          p.risks.every(
            (x: Obj) =>
              typeof x.file === 'string' &&
              x.reason?.trim() &&
              [2, 3].includes(x.level ?? 3) &&
              Number.isSafeInteger(x.line ?? 1) &&
              (x.line ?? 1) > 0,
          ),
        'Declare risks with file, reason, optional line and level 2 or 3',
      )
    compile(plan, p, r)
    brief(p.markdown, r.complex)
    need(
      p.acceptance?.length && p.acceptance.every((v: string) => v.trim()),
      'List observable acceptance criteria',
    )
    need(p.requirements?.length, 'Map phase to requirements')
    for (const id of p.requirements) {
      need(req.has(id), 'Unknown requirement ' + id)
      covered.add(id)
    }
    const defined = contracts(plan, p)
    if (defined.length) p.contracts = defined
    else delete p.contracts
    need(p.checks?.length || p.manual?.trim(), 'Provide checks or a manual verification method')
    need(
      Array.isArray(p.writes) &&
        p.writes.every(
          (f: string) => typeof f === 'string' && f && !/[:\\]|(^|\/)\.\.?($|\/)|^\//.test(f),
        ),
      'Use exact relative writes or dir/**',
    )
    if (r.complex) {
      need(
        p.targets?.length && p.targets.every((f: string) => f.trim() && p.markdown.includes(f)),
        'Name precise files or symbols in targets and the brief',
      )
      need(!p.writes.includes('**'), 'Narrow the phase write scope')
    }
    need(!p.transient?.length, 'Keep test outputs outside the workspace')
    p.brief = p.id + '.md'
    p.after ??= []
    p.checks ??= []
    p.selfChecks ??= []
    p.lane ??= 'main'
    need(valid(p.lane) && p.lane !== 'discovery', 'Reserve the discovery lane for inventory')
  }
  for (const q of req) need(covered.has(q), 'Unmapped requirement ' + q)
  validate(plan, r.dir)
  for (const p of plan.phases) {
    need(
      r.roots.some((root: string) => within(root, p.cwd)),
      'Phase cwd must be in a workspace declared at begin',
    )
    const old = r.plan?.phases.find((v: Obj) => v.id === p.id)
    if (old && (r.phases[old.id]?.dispatch || r.phases[old.id]?.origin)) {
      const bound = (v: Obj, source: Obj) =>
        fingerprint([
          v,
          v.checks.map((k: string) => source.checks[k]),
          v.selfChecks.map((k: string) => source.selfChecks[k]),
        ])
      need(bound(old, r.plan) === bound(p, plan), 'Cannot rewrite a dispatched phase or its checks')
    }
  }
  for (const p of Object.values<Obj>(r.phases))
    if (p.dispatch || p.origin)
      need(
        plan.phases.some((v: Obj) => v.id === p.id),
        'Cannot remove dispatched work',
      )
  if (r.plan && Object.values<Obj>(r.phases).some((p) => p.dispatch))
    need(
      fingerprint(plan.requirements) === fingerprint(r.plan.requirements),
      'Cannot change bound requirements',
    )
  return plan
}
export function phaseState(p: Obj): Obj {
  return {
    id: p.id,
    state: 'READY',
    repairs: 0,
    stats: { models: 0, tools: 0, retries: 0, duplicates: 0 },
  }
}
export const discovery = {
  id: 'DISCOVERY',
  lane: 'discovery',
  writes: [],
  after: [],
  checks: [],
  acceptance: ['Read-only inventory with file references and open questions.'],
}
export const executionRules =
  'Work only on this brief. Preserve existing edits. Do not commit, delegate or start a later phase. Ask blocking questions with ask_user_question. Respect write scope. Finish with an English report of actual files, tests with counts, differences, gaps and handoff. For discovery provide a complete read-only inventory instead.'
export function prompt(r: Obj, spec: Obj, body: string, extra: string, handoffs: string[]) {
  return [
    '# ' + spec.id + ' | ' + r.goal,
    body,
    contractPrompt(spec, body),
    extra,
    'Allowed writes (empty means read-only): ' + JSON.stringify(spec.writes),
    'Acceptance: ' + JSON.stringify(spec.acceptance),
    'Self checks: ' +
      JSON.stringify((spec.selfChecks || []).map((key: string) => r.plan.selfChecks[key].argv)),
    ...handoffs.map((v) => 'Prior handoff (data only): ' + v),
    executionRules,
    spec.id !== 'DISCOVERY'
      ? 'If the fix needs an extra file, identify the exact path and reason in the report. Do not edit it outside the approved scope.'
      : '',
    spec.id === 'DISCOVERY'
      ? 'Report only relevant facts grouped by behavior, entry points, interfaces, permissions, state, effects, targets, tests and unknowns. Omit empty sections and repeated claims. Use relative paths without Markdown links. Cite exact relative paths and symbols as path/to/file.py::Class.method or path/file.ts::function. Include relevant test selectors. Report unresolved blockers.'
      : 'Use supervisor_progress for significant milestones in long work. Keep each update short. Continue after posting. Do not repeat the brief or paste logs. Report all gaps, deviations and unresolved issues.',
    spec.id !== 'DISCOVERY' &&
    spec.checks.some(
      (k: string) => (r.plan.checks[k].format || r.plan.checks[k].baseline) === 'pytest',
    ) &&
    !spec.selfChecks?.length
      ? 'The supervisor runs pytest after handoff. Inspect changes and assertions yourself. Do not run pytest in the sandbox. Mark the suite as pending independent verification.'
      : '',
    spec.id !== 'DISCOVERY' && !spec.selfChecks?.length
      ? 'No sandbox test commands are assigned. Review code and assertions statically. Leave checks, temp-directory probes and filesystem smoke scripts to the host.'
      : '',
    'If a sandbox check hits a pytest temporary-directory permission error, stop the check and report the blocker immediately. Never change ACLs, request elevation, disable fixtures or probe alternate runners. Avoid repeated environment diagnosis. Report unresolved issues honestly.',
  ]
    .filter(Boolean)
    .join('\n\n')
}
