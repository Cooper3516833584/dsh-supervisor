import { need } from '../dsh/util.mjs'
function list(values, label) {
  need(
    Array.isArray(values) && values.length && values.every((v) => typeof v === 'string' && v.trim()),
    'Supply concrete ' + label,
  )
  return values.map((x) => '- ' + x).join('\n')
}
export function compile(plan, p, r) {
  need(
    p.manual == null || typeof p.manual === 'string',
    'manual must describe a verification method as text',
  )
  if (p.markdown) return
  need(
    p.title && Array.isArray(p.steps) && p.steps.length,
    'Supply markdown or title and concrete steps',
  )
  const ctx = plan.context || {}
  const facts = (p.facts || []).map((id) => {
    const v = [...(r.sharedFacts || []), ...(ctx.facts || [])].find((x) => x.id === id)
    need(v && v.text?.trim(), 'Unknown verified fact ' + id)
    return v.text
  })
  const steps = p.steps.map((x, i) => {
    const instruction = typeof x === 'string' ? x : x.instruction
    need(instruction?.trim(), 'Supply a concrete step')
    const checks = x.checks ?? [],
      self = x.selfChecks ?? []
    for (const [key, keys] of [
      ['checks', checks],
      ['selfChecks', self],
    ]) {
      need(
        Array.isArray(keys) &&
          keys.every((k) => typeof k === 'string' && Object.hasOwn(plan[key] || {}, k)),
        'Unknown milestone ' + key + ' in M' + (i + 1),
      )
      if (keys.length) p[key] = [...new Set([...(p[key] || []), ...keys])]
    }
    return [
      '### M' + (i + 1) + ' ' + (x.title || 'Implementation'),
      instruction,
      self.length &&
        'Run these self-checks before continuing. Fix failures within scope. ' +
          JSON.stringify(self.map((k) => plan.selfChecks[k].argv)),
      checks.length && 'Supervisor checks at integrated handoff: ' + checks.join(', '),
    ]
      .filter(Boolean)
      .join('\n')
  })
  const req = plan.requirements
    .filter((q) => p.requirements?.includes(q.id))
    .map((q) => q.id + ' ' + q.text)
  const checks = (p.checks || []).map((k) => k + ' ' + JSON.stringify(plan.checks?.[k]?.argv))
  p.compiled = true
  p.markdown = [
    '## Goal',
    p.title,
    'Workspace ' + r.workspace,
    r.goal,
    list(req, 'requirements'),
    '## Facts',
    list(
      [...(p.targets || []), ...facts, ...(ctx.interfaces || []), ...(p.interfaces || [])],
      'targets or facts',
    ),
    '## Steps',
    ...steps,
    'Check alternate entry points, callbacks and failures. Preserve unrelated behavior. Add negative tests for forbidden effects where relevant.',
    '## Boundaries',
    list(
      [
        ...(ctx.constraints || []),
        ...(p.boundaries || []),
        ...(p.compatibility || []),
        ...(p.failureBehavior || []),
        'Limit edits to ' + (p.writes?.join(', ') || 'no files') + '. Preserve unrelated changes.',
      ],
      'boundaries',
    ),
    '## Examples',
    list(p.examples, 'examples and expected results'),
    '## Tests',
    list(
      [...checks, ...(p.tests || []), ...(p.manual ? [p.manual] : [])],
      'checks or manual verification',
    ),
    '## Acceptance',
    list(p.acceptance, 'acceptance criteria'),
  ].join('\n\n')
}
export const inventoryBrief =
  'Inspect the project read-only for the goal below. Report verified behavior, configuration defaults, interfaces, state, isolation, external effects, tests and entry points. Cite exact workspace-relative file::symbol references. Give each actionable fact once, including exceptions, relevant callers and test commands. Use headings by capability. Avoid repeating progress in the report. Separate risks and unknowns from facts. Mark additions as Planned and runtime files as Runtime. Put supporting file lists and routine lookups under File inventory. Keep blockers and disagreements in the main findings. No implementation, directory dumps or test runs.'
