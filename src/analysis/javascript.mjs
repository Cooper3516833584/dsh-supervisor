import { parse } from '@babel/parser'
import { createHash } from 'node:crypto'
const hash = (x) => createHash('sha256').update(x).digest('hex')
function name(x) {
  if (!x) return ''
  if (x.type === 'ThisExpression') return 'this'
  if (x.type === 'MemberExpression' || x.type === 'OptionalMemberExpression')
    return name(x.object) + '.' + (x.computed ? '?' : name(x.property))
  return x.name || ''
}
export function js(file, text) {
  const tree = parse(text, {
    sourceType: 'unambiguous',
    plugins: [
      'decorators-legacy',
      ...(/tsx$|jsx?$/.test(file) ? ['jsx'] : []),
      ...(/tsx?$/.test(file) ? ['typescript'] : []),
    ],
  })
  // Hash module initialization and exported signatures separately from function bodies.
  const moduleParts = tree.program.body.map((x) => {
    const decl = x.declaration || x
    return text.slice(
      x.start,
      decl.type === 'FunctionDeclaration' && decl.body ? decl.body.start : x.end,
    )
  })
  const out = [['Module', '', 1, 1, '', hash(JSON.stringify(moduleParts))]]
  function walk(n, parent, scope) {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const v of n) walk(v, parent, scope)
      return
    }
    if (!n.type || !n.loc) return
    const emit = (kind, key, detail = null, node = n) =>
      out.push([kind, key, node.loc.start.line, node.loc.end.line, scope, detail])
    if (
      /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ClassMethod|ObjectMethod|ClassDeclaration|TSInterfaceDeclaration|TSTypeAliasDeclaration)$/.test(
        n.type,
      )
    ) {
      const local =
        name(n.id || n.key || parent?.id || parent?.key || parent?.left) ||
        (/CallExpression/.test(parent?.type) ? parent.arguments?.[0]?.value : null) ||
        '<anonymous>'
      const full = scope ? scope + '.' + local : String(local)
      emit(n.type, full, hash(text.slice(n.start, n.end)))
      scope = full
    }
    if (n.type === 'ImportDeclaration')
      for (const x of n.specifiers)
        emit('Import', x.local.name, n.source.value + '.' + (x.imported?.name || 'default'))
    if (
      n.type === 'VariableDeclarator' &&
      n.init?.callee?.name === 'require' &&
      n.init.arguments[0]?.value
    )
      emit('Import', name(n.id), n.init.arguments[0].value)
    if (/^(?:Optional)?CallExpression$/.test(n.type)) {
      const fn = name(n.callee) || '?'
      emit('Call', fn)
      if (/^(?:it|test|describe)\.(?:skip|todo|only)$|^(?:xit|xdescribe|xtest)$/.test(fn))
        emit('Bypass', fn)
      if (/^(?:assert(?:\..+)?|expect|fail)$/.test(fn)) emit('Assert', fn)
    }
    if (n.type === 'IfStatement' || n.type === 'ConditionalExpression' || n.type === 'WhileStatement')
      emit('Guard', text.slice(n.test.start, n.test.end), null, n.test)
    if (/^(?:Return|Continue|Break|Throw)Statement$/.test(n.type)) emit('Exit', n.type)
    if (n.type === 'AwaitExpression') emit('Await', 'await')
    if (n.type === 'TryStatement' && n.finalizer) emit('Cleanup', 'finally', null, n.finalizer)
    if (n.type === 'CatchClause' && !n.body.body.length) emit('Swallow', 'empty catch')
    if (
      n.type === 'AssignmentExpression' ||
      n.type === 'VariableDeclarator' ||
      n.type === 'UpdateExpression'
    )
      emit('Write', name(n.left || n.id || n.argument), [
        ...new Set(text.slice((n.right || n.init || n).start, n.end).match(/[A-Za-z_$][\w$]*/g) || []),
      ])
    if (n.type === 'Identifier') emit('Read', n.name)
    for (const v of Object.values(n)) walk(v, n, scope)
  }
  walk(tree, null, '')
  return out
}
