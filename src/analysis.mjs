import { parse } from '@babel/parser'
import { spawnSync } from 'node:child_process'
import { structuredPatch, formatPatch } from 'diff'
import { scrub } from './cache.mjs'

const py = String.raw`
import ast,json,sys
def analyze(text):
 try:
  nodes=ast.walk(ast.parse(text))
  items=[]
  for x in nodes:
   if isinstance(x,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)): n=x.name
   elif isinstance(x,ast.Call): n=getattr(x.func,"id",getattr(x.func,"attr","?"))
   elif isinstance(x,ast.Assert): n="assert"
   else: continue
   items.append([type(x).__name__,n,x.lineno,x.end_lineno])
  return items
 except Exception: return None
print(json.dumps([analyze(s) for s in json.loads(sys.stdin.buffer.read())]))
`
export function pythonBatch(texts) {
  if (!texts.length) return []
  for (const cmd of process.platform === 'win32' ? ['python'] : ['python3', 'python']) {
    const v = spawnSync(cmd, ['-I', '-B', '-c', py], {
      windowsHide: true,
      timeout: 3500,
      input: JSON.stringify(texts),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 ** 2,
    })
    if (v.status === 0)
      try {
        return JSON.parse(v.stdout)
      } catch {}
  }
  return []
}
export function symbols(file, text, python = undefined) {
  const out = []
  try {
    if (/\.pyi?$/.test(file)) return python || null
    if (/\.mdx?$/i.test(file)) {
      text.split('\n').forEach((s, i) => {
        if (/^#{1,6}\s/.test(s)) out.push(['Heading', scrub(s.slice(0, 120)), i + 1, i + 1])
      })
      return out
    }
    if (/\.json$/i.test(file)) {
      JSON.parse(text)
      function keys(x, p) {
        if (x.type === 'ObjectExpression')
          for (const k of x.properties) {
            const name = p + '/' + String(k.key.value).replaceAll('~', '~0').replaceAll('/', '~1')
            out.push(['JSON', name.slice(0, 180), k.loc.start.line, k.loc.end.line])
            keys(k.value, name)
          }
        else if (x.type === 'ArrayExpression') x.elements.forEach((s, i) => keys(s, p + '/' + i))
      }
      keys(parse('(' + text + ')').program.body[0].expression, '')
      return out
    }
    if (!/\.[cm]?[jt]sx?$/i.test(file)) return null
    const tree = parse(text, {
      sourceType: 'unambiguous',
      plugins: [
        'decorators-legacy',
        ...(/tsx$|jsx?$/.test(file) ? ['jsx'] : []),
        ...(/tsx?$/.test(file) ? ['typescript'] : []),
      ],
    })
    function walk(node, parent) {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const x of node) walk(x, parent)
        return
      }
      if (!node.type) return
      const n = node.callee || node.id || node.key || parent?.id || parent?.key
      if (
        /Function|Method|ClassDeclaration|CallExpression|TSInterfaceDeclaration|TSTypeAliasDeclaration/.test(
          node.type,
        )
      )
        out.push([
          node.callee ? 'Call' : node.type,
          n?.name || n?.property?.name || '<anonymous>',
          node.loc.start.line,
          node.loc.end.line,
        ])
      for (const v of Object.values(node)) walk(v, node)
    }
    walk(tree)
    return out
  } catch {
    return null
  }
}
export function patch(file, a, b, context = 3) {
  const result = structuredPatch(file, file, a, b, '', '', {
    context,
    timeout: 250,
    maxEditLength: 24000,
  })
  if (!result) throw Error('Diff complexity limit exceeded. Inspect source manually.')
  return result
}
export const render = (file, a, b, context) => scrub(formatPatch(patch(file, a, b, context)))
export function analyze(file, a, b, oldPy = undefined, newPy = undefined) {
  const before = symbols(file, a, oldPy),
    after = symbols(file, b, newPy)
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
  const assert = /\b(?:assert\w*|expect|raises|fail|should|assertions)\b/i
  const test = /(?:^|[./_])(?:tests?|spec|__tests__)(?:[./_]|$)/i.test(file)
  const counts = {
    added: added.filter((x) => assert.test(x[1])).length,
    removed: removed.filter((x) => assert.test(x[1])).length,
  }
  const signals = []
  const signal = (level, reason, line, side = 'after') => signals.push({ level, reason, line, side })
  const first = added[0]?.[0] || 1
  const rules = [
    [
      3,
      'access or identity',
      /\b(?:permissions?|auth\w*|roles?|allowlist|admin|privilege|owner|acl|access|is_admin)\b/i,
    ],
    [
      3,
      'context isolation or fallback',
      /fallback|tenant|group_id|user_id|session[_A-Z]?id|cross.context|global[_.]|scope_id/i,
    ],
    [
      3,
      'early exit or state transition',
      /\b(?:continue|break|transition|rollback|commit|state\s*=|finally)\b/,
    ],
    [2, 'async or cache', /\b(?:await|async|Promise|cache\w*|concurrent\w*|timeout|thread\w*|lock)\b/i],
    [2, 'default or migration', /\b(?:default\w*|migrat\w*|schema|config\w*)\b|\?\?/i],
  ]
  if (!/\.mdx?$/i.test(file)) {
    for (const [level, reason, pattern] of rules) {
      const pos = added.find((x) => pattern.test(x[1])),
        neg = removed.find((x) => pattern.test(x[1]))
      if (pos || neg) signal(level, reason, (pos || neg)[0], pos ? 'after' : 'before')
    }
    if (before === null || after === null) signal(2, 'parser unavailable or invalid syntax', first)
  }
  if (test) {
    const skip = added.find((x) => /\b(?:skip\w*|xfail|todo|only|xdescribe|xit|pass)\b/i.test(x[1]))
    if (skip) signal(3, 'possible test bypass', skip[0])
    const weak = removed.find((x) => assert.test(x[1]))
    if (weak) signal(3, 'assertion removed or replaced', weak[0], 'before')
    if (changed.some((x) => x[4] === 'removed' && /^test/.test(x[1])))
      signal(3, 'test removed', 1, 'before')
  }
  return {
    test,
    examples: added
      .filter((x) => assert.test(x[1]))
      .slice(0, 3)
      .map(([line, s]) => [line, scrub(s.trim()).slice(0, 140)]),
    ranges,
    added: added.length,
    removed: removed.length,
    counts,
    signals,
    symbols: changed.slice(0, 500),
    truncated: changed.length > 500,
  }
}
