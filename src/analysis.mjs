import { parse } from '@babel/parser'
import { structuredPatch, formatPatch } from 'diff'
import { scrub } from './cache.mjs'

import { pythonBatch } from './analysis/python.mjs'
import { js } from './analysis/javascript.mjs'
import { parseDocument, isMap, isSeq, LineCounter } from 'yaml'
export { pythonBatch }
export const definition = (kind) =>
  /Function|Method|Class|Interface|TypeAlias|Heading|JSON|YAML/.test(kind)
export function symbols(file, text, python = undefined) {
  const out = []
  try {
    if (/\.pyi?$/.test(file)) return python || null
    if (/\.mdx?(?:\.example)?$/i.test(file)) {
      text.split('\n').forEach((s, i) => {
        if (/^#{1,6}\s/.test(s)) out.push(['Heading', scrub(s), i + 1, i + 1])
      })
      return out
    }
    if (!text) return []
    if (/\.ya?ml(?:\.example)?$/i.test(file)) {
      const lc = new LineCounter(),
        d = parseDocument(text, { schema: 'core', lineCounter: lc })
      if (d.errors.length || d.warnings.length) return null
      function walk(v, p) {
        if (isMap(v))
          for (const item of v.items) {
            const name = p + '/' + String(item.key.value)
            out.push([
              'YAML',
              name,
              lc.linePos(item.key.range[0]).line,
              lc.linePos((item.value || item.key).range[1]).line,
            ])
            walk(item.value, name)
          }
        else if (isSeq(v)) v.items.forEach((x, i) => walk(x, p + '/' + i))
      }
      walk(d.contents, '')
      return out
    }
    if (/\.json(?:\.example)?$/i.test(file)) {
      JSON.parse(text)
      function keys(x, p) {
        if (x.type === 'ObjectExpression')
          for (const k of x.properties) {
            const name = p + '/' + String(k.key.value).replaceAll('~', '~0').replaceAll('/', '~1')
            out.push(['JSON', name, k.loc.start.line, k.loc.end.line])
            keys(k.value, name)
          }
        else if (x.type === 'ArrayExpression') x.elements.forEach((s, i) => keys(s, p + '/' + i))
      }
      keys(parse('(' + text + ')').program.body[0].expression, '')
      return out
    }
    if (!/\.[cm]?[jt]sx?$/i.test(file)) return null
    return js(file, text)
  } catch {
    return null
  }
}
export function patch(file, a, b, context = 3) {
  const result = structuredPatch(file, file, a, b, '', '', {
    context,
    timeout: 2000,
  })
  if (!result) throw Error('Diff complexity limit exceeded. Inspect source manually.')
  return result
}
export const render = (file, a, b, context) => scrub(formatPatch(patch(file, a, b, context)))
export function analyze(file, a, b, oldPy = undefined, newPy = undefined, parsed = undefined) {
  const before = symbols(file, a, oldPy),
    after = parsed ?? symbols(file, b, newPy)
  const diff = patch(file, a, b, 1)
  const added = [],
    removed = [],
    ranges = []
  for (const h of diff.hunks) {
    let i = h.oldStart,
      j = h.newStart
    for (const s of h.lines) {
      if (s.startsWith('+')) added.push([j++, s.slice(1)])
      else if (s.startsWith('-')) removed.push([i++, s.slice(1)])
      else if (s.startsWith(' ')) {
        i++
        j++
      }
    }
    ranges.push([h.oldStart, h.oldLines, h.newStart, h.newLines])
  }
  const touched = (list, side) =>
    list?.filter(([, n, start, end]) =>
      ranges.some((h) => start < h[side] + h[side + 1] && end >= h[side]),
    ) || []
  const prior = touched(before, 0),
    next = touched(after, 2)
  const names = new Set(after?.map((x) => x[1]))
  const changed = next
    .map((x) => [...x, 'after'])
    .concat(prior.filter((x) => !names.has(x[1])).map((x) => [...x, 'removed']))
  const test = /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(file)
  const signals = []
  const signal = (level, reason, line, side = 'after', scope = '') => {
    if (!signals.some((x) => x.scope === scope && x.reason === reason && x.side === side))
      signals.push({ level, reason, line, side, scope })
  }
  const pos = new Set(added.map((x) => x[0])),
    neg = new Set(removed.map((x) => x[0]))
  const addedNodes = (after || []).filter((x) => pos.has(x[2])),
    removedNodes = (before || []).filter((x) => neg.has(x[2]))
  const newAssertions = addedNodes.filter((x) => x[0] === 'Assert')
  const removedAssertions = removedNodes.filter((x) => x[0] === 'Assert')
  const counts = { added: newAssertions.length, removed: removedAssertions.length }
  if (before === null || after === null)
    signal(2, 'parser unavailable or invalid syntax', added[0]?.[0] || 1)
  for (const [nodes, side] of [
    [addedNodes, 'after'],
    [removedNodes, 'before'],
  ]) {
    for (const [kind, key, line, , owner] of nodes) {
      const scope = (definition(kind) ? key : owner) || ''
      const flag = (lvl, reason) => signal(lvl, reason, line, side, scope)
      if (test) {
        if (side === 'after' && ['Bypass', 'Swallow'].includes(kind)) flag(3, 'possible test bypass')
        if (kind === 'Assert' && side === 'before') flag(3, 'assertion removed or replaced')
        if (kind === 'Assert' && /mock|assert_called/i.test(key)) flag(2, 'verify mocked boundary')
        if (
          side === 'after' &&
          definition(kind) &&
          /(^|\.)test_/.test(key) &&
          !after.some((x) => x[0] === 'Assert' && x[4] === key)
        )
          flag(2, 'no direct assertion identified')
        continue
      }
      if (kind === 'Guard' || kind === 'Call' || kind === 'Write' || kind === 'Read') {
        if (/permission|auth|admin|privilege|owner|has_role|allowlist/i.test(key))
          flag(3, 'access or identity')
        if (/fallback|tenant|(?:group|user|session|scope)_?id|cross.context|global[_.]/i.test(key))
          flag(3, 'context isolation or fallback')
        if (/cache|timeout|lock|reload/i.test(key)) flag(2, 'cache or lifetime')
        if (/default|migrat|schema|config/i.test(key)) flag(2, 'default or migration')
      }
      if (
        kind === 'Await' ||
        (definition(kind) &&
          /\basync\b/.test((side === 'after' ? added : removed).find((x) => x[0] === line)?.[1] || ''))
      )
        flag(2, 'asynchronous behavior')
      if (
        (kind === 'Exit' &&
          (!/^Return/.test(key) ||
            nodes.some((x) => ['Guard', 'Write', 'Await'].includes(x[0]) && x[4] === owner))) ||
        (kind === 'Write' && /status|state/.test(key)) ||
        kind === 'Cleanup'
      )
        flag(3, 'early exit or state transition')
      if (
        kind === 'Call' &&
        /send|publish|enqueue|commit|rollback|write|execute|delete|kick|ban|approve|create_task/.test(
          key,
        )
      )
        flag(3, 'external effect')
    }
  }
  if (test)
    for (const [kind, name, line] of prior)
      if (definition(kind) && /(^|\.)test/.test(name) && !names.has(name))
        signal(3, 'test removed', line, 'before', name)
  return {
    test,
    examples: newAssertions.map((x) => [
      x[2],
      scrub(
        b
          .split('\n')
          .slice(x[2] - 1, x[3])
          .join('\n'),
      ),
    ]),
    ranges,
    added: added.length,
    removed: removed.length,
    counts,
    signals,
    symbols: changed.filter((x) => definition(x[0]) || x[0] === 'Call'),
    truncated: false,
  }
}
