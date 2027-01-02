import { posix } from 'node:path'
import { need } from '../dsh/util.mjs'
const checkId = (s) =>
  typeof s === 'string' && /^[a-zA-Z][\w-]*$/.test(s) && !['constructor', 'prototype'].includes(s)
function embedded(md) {
  const section = md.split(/^## Acceptance\s*$/im)[1]?.split(/^## /m)[0] || ''
  const items = []
  let item, field
  for (const line of section.split(/\r?\n/)) {
    const m = line.match(/^### ([\w-]+) (.+?) \[(critical|high|normal)\]\s*$/i)
    if (m) {
      item = {
        id: m[1],
        title: m[2],
        priority: m[3].toLowerCase(),
        targets: [],
        scenarios: [],
        invariants: [],
      }
      field = 'invariants'
      items.push(item)
      continue
    }
    if (/^### /.test(line)) item = null
    if (!item) continue
    const label = line.trim().match(/^(Targets|Scenarios|Invariants):$/i)
    if (label) {
      field = label[1].toLowerCase()
      continue
    }
    if (/^\s*[-*] /.test(line))
      item[field].push(
        line
          .trim()
          .slice(2)
          .replace(/^\x60|\x60$/g, ''),
      )
  }
  return items
}
export function contracts(plan, p) {
  const fromPlan = plan.verification?.contracts || []
  need(
    Array.isArray(fromPlan) &&
      fromPlan.every(
        (x) =>
          (x.requirements || [x.requirement]).length &&
          (x.requirements || [x.requirement]).every((id) => plan.requirements.some((q) => q.id === id)),
      ),
    'Map global contracts to requirements',
  )
  const list = [
    ...fromPlan.filter((x) =>
      (x.requirements || [x.requirement]).some((id) => p.requirements.includes(id)),
    ),
    ...(p.verification?.contracts || []),
    ...embedded(p.markdown),
  ]
  for (const old of p.carriedContracts || []) {
    const match = list.find((c) => c.id === old.id)
    if (match)
      need(JSON.stringify(match) === JSON.stringify(old), 'Cannot rewrite a transferred contract')
    else list.push(old)
  }
  const ids = new Set()
  for (const x of list) {
    need(
      checkId(x.id) && !ids.has(x.id) && x.title?.trim(),
      'Use unique contract IDs and titles in each phase',
    )
    ids.add(x.id)
    for (const k of [
      'subjects',
      'contexts',
      'expectedEffects',
      'forbiddenEffects',
      'entryPoints',
      'identityResolvers',
      'requirements',
    ])
      need(
        x[k] == null || (Array.isArray(x[k]) && x[k].every((s) => typeof s === 'string' && s.trim())),
        'Invalid ' + k,
      )
    if (x.requirements)
      need(
        x.requirements.length &&
          x.requirements.some((id) => p.requirements.includes(id)) &&
          x.requirements.every((id) => plan.requirements.some((q) => q.id === id)),
        'Unrelated requirements',
      )
    if (x.effectBindings != null) {
      const seen = new Set()
      need(Array.isArray(x.effectBindings), 'Use effectBindings as an array')
      for (const b of x.effectBindings) {
        need(
          b &&
            [...(x.expectedEffects || []), ...(x.forbiddenEffects || [])].includes(b.requirement) &&
            !seen.has(b.requirement) &&
            Array.isArray(b.endpoints) &&
            b.endpoints.length &&
            b.endpoints.every((k) => typeof k === 'string' && k.trim()),
          'Map each effectBindings requirement once to concrete endpoints',
        )
        seen.add(b.requirement)
      }
    }
    if (x.examples) need(Array.isArray(x.examples), 'Use an examples array')
    need(
      !x.requirement || p.requirements.includes(x.requirement),
      'Contract refers to unrelated requirement',
    )
    need(
      ['critical', 'high', 'normal'].includes(x.priority || 'high') &&
        Array.isArray(x.targets) &&
        x.targets.length &&
        x.targets.every((t) => typeof t === 'string' && t.trim()),
      'Declare priority and existing target paths or symbols',
    )
    expandTargets(x.targets, [])
    need(
      Array.isArray(x.invariants) &&
        x.invariants.length &&
        x.invariants.every((s) => typeof s === 'string' && s.trim()),
      'Supply behavioral invariants for contract ' + x.id + ' in verification.contracts[].invariants',
    )
    need(
      (x.scenarios || []).every((s) =>
        typeof s === 'string' ? !!s.trim() : s.given && s.when && s.expected,
      ),
      'Invalid contract scenario',
    )
  }
  return list
}
export function contractPrompt(spec, body) {
  const extra = (spec.contracts || []).filter((x) => !embedded(body).some((v) => v.id === x.id))
  return extra.length
    ? '## Behavioral contracts\n' +
        extra
          .map((x) =>
            [
              '### ' + x.id + ' ' + x.title + ' [' + (x.priority || 'high') + ']',
              ...[
                'subjects',
                'contexts',
                'expectedEffects',
                'forbiddenEffects',
                'effectBindings',
                'entryPoints',
                'identityResolvers',
                'examples',
              ]
                .filter((k) => x[k]?.length)
                .map((k) => k + ' ' + JSON.stringify(x[k])),
              ...x.invariants.map((s) => '- ' + s),
              'Targets: ' + x.targets.join(', '),
              ...(x.scenarios || []).map((s) => '- ' + (typeof s === 'string' ? s : JSON.stringify(s))),
            ].join('\n'),
          )
          .join('\n\n')
    : ''
}

// Only match the existing workspace manifest. No filesystem traversal or write grant.
export function expandTargets(targets, files, writes = null) {
  const expanded = new Set()
  for (const t of targets) {
    if (!/[*?]|\/$/.test(t)) {
      expanded.add(t)
      continue
    }
    const pattern = t.endsWith('/') ? t + '**' : t
    need(
      !/[\\:\[\]{}()!]|(^|\/)\.\.?($|\/)|^\/|\/\//.test(pattern),
      'Use a relative contract glob with *, ? or **: ' + t,
    )
    const matches = files.filter((f) => posix.matchesGlob(f, pattern))
    if (!matches.length) {
      if (writes)
        need(
          writes.some((w) =>
            w.endsWith('/**')
              ? pattern.startsWith(w.slice(0, -2)) || posix.matchesGlob(w, pattern)
              : posix.matchesGlob(w, pattern),
          ),
          'Contract target matches no files: ' +
            t +
            '. Check the directory or declare the new path in writes.',
        )
      expanded.add(t)
    }
    for (const file of matches) expanded.add(file)
  }
  return [...expanded].sort()
}
export function validateTargets(spec, manifest) {
  const files = Object.keys(manifest)
  for (const c of spec.contracts || []) expandTargets(c.targets, files, spec.writes || [])
}
