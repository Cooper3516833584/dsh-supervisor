import path from 'node:path'
const key = (file, name) => file + '::' + (name || '<module>')
const builtins = new Set(
  'print isinstance bool any all len str list tuple set dict float int bytes enumerate range zip min max sum sorted map filter getattr setattr hasattr open type super Exception ValueError RuntimeError TypeError KeyError next iter object format abs round repr id reversed isinstance frozenset callable object'.split(
    ' ',
  ),
)
const uniq = (xs) => [...new Set(xs)]
function moduleName(f) {
  return f
    .replace(/\.(?:pyi?|[cm]?[jt]sx?)$/, '')
    .replace(/\/(?:__init__|index)$/, '')
    .replaceAll('/', '.')
}
export function resolver(entries, defs, byName, config) {
  const imports = new Map(),
    bindings = new Map(),
    bases = new Map(),
    returns = new Map(),
    defaults = new Map(),
    modules = new Map(),
    duplicates = new Set(),
    names = new Set()
  const add = (m, k, v) => {
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(v)
  }
  for (const [file, rows] of Object.entries(entries)) {
    if (!/\.(?:pyi?|[cm]?[jt]sx?)$/.test(file)) continue
    add(modules, moduleName(file), file)
    for (const [kind, name, line, end, scope, detail] of rows) {
      const id = key(file, name)
      if (kind === 'Import') imports.set(key(file, scope) + '/' + name, detail)
      if (['Alias', 'Receiver', 'Dynamic'].includes(kind)) {
        const owner =
          name.startsWith('self.') || name.startsWith('this.')
            ? scope.split('.').slice(0, -1).join('.')
            : scope
        add(bindings, key(file, owner) + '/' + name, { kind, detail, line })
      }
      if (kind === 'Base') add(bases, id, detail)
      if (kind === 'ResultType') returns.set(id, detail)
      if (kind === 'Default') defaults.set(file, name)
      if (defs.get(id)?.kind === kind) {
        if (names.has(id)) duplicates.add(id)
        names.add(id)
      }
    }
  }
  function lookup(m, file, scope, name) {
    for (let s = scope; ; s = s.split('.').slice(0, -1).join('.')) {
      const found = m.get(key(file, s) + '/' + name)
      if (found || !s) return found
    }
  }
  function imported(file, ref, trail = new Set()) {
    if (!ref || trail.has(file + '#' + ref)) return []
    trail.add(file + '#' + ref)
    if (/\.pyi?$/.test(file)) {
      const dots = ref.match(/^\.+/)?.[0].length || 0
      if (dots) ref = [...file.split('/').slice(0, -dots), ref.slice(dots)].join('.')
    } else {
      if (ref.startsWith('.')) ref = path.posix.join(path.posix.dirname(file), ref)
      ref = ref
        .replace(/\.[cm]?[jt]sx?(?=\.)/, '')
        .replaceAll('/', '.')
        .replace(/\.\*(?=\.|$)/, '')
    }
    const parts = ref.split('.')
    for (let i = parts.length - 1; i > 0; i--) {
      const files = modules.get(parts.slice(0, i).join('.'))
      if (!files) continue
      return uniq(
        files.flatMap((f) => {
          const name = parts
            .slice(i)
            .join('.')
            .replace(/^default\b/, defaults.get(f) || 'default')
          const target = key(f, name)
          if (defs.has(target)) return [target]
          const first = name.split('.')[0],
            alias = lookup(imports, f, '', first)
          return alias ? imported(f, alias + name.slice(first.length), trail) : []
        }),
      )
    }
    return []
  }
  function find(file, scope, name) {
    const base = name.split('.')[0],
      alias = lookup(imports, file, scope, base)
    if (alias && config.resolveImports !== false) return imported(file, alias + name.slice(base.length))
    for (let s = scope; ; s = s.split('.').slice(0, -1).join('.')) {
      const id = key(file, s ? s + '.' + name : name)
      if (defs.has(id)) return [id]
      if (!s) return []
    }
  }
  function method(id, member, seen = new Set()) {
    if (seen.has(id)) return []
    seen.add(id)
    if (defs.has(id + '.' + member)) return [id + '.' + member]
    if (config.resolveInheritance === false) return []
    return (bases.get(id) || []).flatMap((b) =>
      find(id.split('::')[0], '', b).flatMap((t) => method(t, member, seen)),
    )
  }
  const classify = (from, n) => {
    const [file, scope] = from.split('::')
    const name = n.name,
      member = name.split('.').at(-1),
      base = name.slice(0, -member.length - 1)
    const fallback = () => ({
      kind: name.includes('?') ? 'DYNAMIC' : byName.has(member) ? 'POSSIBLE' : 'UNKNOWN',
      candidates: byName.get(member) || [],
    })
    const pick = (ids, kind) =>
      ids.length === 1 && !duplicates.has(ids[0])
        ? { to: ids[0], kind }
        : { kind: 'POSSIBLE', candidates: ids }
    const alias = lookup(bindings, file, scope, base || name)
    if (alias?.length > 1) return fallback()
    const obj = alias?.[0]
    if (obj?.kind === 'Dynamic') return { kind: 'DYNAMIC', candidates: [] }
    if (obj?.kind === 'Alias' && !base && obj.detail) return pick(find(file, scope, obj.detail), 'ALIAS')
    if (!base && obj?.kind === 'Receiver')
      return { kind: 'DYNAMIC', candidates: byName.get(member) || [] }
    if (base && config.resolveReceivers !== false) {
      let type =
        base === 'self' || base === 'this'
          ? scope.split('.').slice(0, -1).join('.')
          : obj?.detail || base
      if (
        type === '@builtin' ||
        (/^(?:logging\.getLogger|dict|list|set|tuple)\(\)$/.test(type) &&
          !defs.has(key(file, type.slice(0, -2))))
      )
        return { kind: 'EXTERNAL' }
      const call = type.endsWith('()')
      type = type.replace(/\(\)$/, '').replace(/^['"]|['"]$/g, '')
      let ids = find(file, scope, type)
      if (call && ids.length === 1 && returns.has(ids[0]))
        ids = find(ids[0].split('::')[0], '', returns.get(ids[0]))
      if (ids.length) {
        const methods = uniq(ids.flatMap((id) => method(id, member)))
        if (methods.length)
          return pick(
            methods,
            ids.some((id) => methods.includes(id + '.' + member)) ? 'RECEIVER' : 'INHERITED',
          )
      }
    }
    const targets = find(file, scope, name)
    const imp = lookup(imports, file, scope, name.split('.')[0])
    if (targets.length) return pick(targets, imp ? 'IMPORTED' : 'EXACT')
    if (
      config.classifyExternalCalls !== false &&
      ((!base && builtins.has(name) && !imp) ||
        (!imp && /^(?:console|JSON|Math|Object|Array|Promise)\./.test(name)) ||
        /^(?:logging|os|sys|re|json|typing|pathlib|asyncio|datetime|unittest|collections|functools|pytest|node:)(?:\.|$)/.test(
          imp || '',
        ))
    )
      return { kind: 'EXTERNAL' }
    return fallback()
  }
  return { classify, imports, duplicates }
}
export function effectType(name, extra = []) {
  const method = name.split('.').at(-1).toLowerCase()
  if (extra.includes(name)) return 'CUSTOM'
  for (const [pattern, label] of [
    [/^(?:send|publish|notify|reply|emit)/, 'MESSAGE_SEND'],
    [/^(?:request|fetch|post|put|http|connect|upload)/, 'NETWORK'],
    [/^(?:commit|rollback|execute|insert|update|save|persist|write|appendfile|open)/, 'PERSISTENCE'],
    [/^(?:cache|invalidate|evict)/, 'CACHE'],
    [/^(?:create_task|enqueue|schedule|settimeout|setinterval|call_later)/, 'SCHEDULE'],
    [/^(?:kick|ban|approve|grant|revoke|authorize)/, 'PERMISSION'],
    [/^(?:delete|remove|unlink|rmdir|drop)/, 'DELETE'],
    [/^(?:append|push|add_record|record|observe|remember|track|log_event)/, 'STATE_WRITE'],
    [/^(?:transition|set_state|set_status|submit)/, 'STATE'],
  ])
    if (pattern.test(method)) return label
}
