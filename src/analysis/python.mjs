import { spawnSync } from 'node:child_process'
// Parse only. No workspace module is imported or executed.
const script = String.raw`
import ast,json,hashlib,sys
def scan(src):
 t=ast.parse(src)
 out=[];lines=src.splitlines()
 def emit(kind,name,n,scope,detail=None):
  a=getattr(n,'lineno',1);b=getattr(n,'end_lineno',None) or a
  out.append([kind,name,a,b,scope,detail])
 def typename(v):
  if not v:return ''
  if isinstance(v,ast.Subscript):return typename(v.value)
  if isinstance(v,ast.Constant) and isinstance(v.value,str):return v.value
  if isinstance(v,(ast.Name,ast.Attribute)):return ast.unparse(v)
  return ''
 def walk(n,scope):
  if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)):
   name=scope+'.'+n.name if scope else n.name
   emit(type(n).__name__,name,n,scope,hashlib.sha256(ast.dump(n).encode()).hexdigest())
   if n.name.startswith('test') and all(isinstance(x,ast.Pass) or isinstance(x,ast.Expr) and isinstance(x.value,ast.Constant) for x in n.body):emit('Bypass',n.name,n,name)
   for d in n.decorator_list:
    x=ast.unparse(d.func if isinstance(d,ast.Call) else d)
    if x.split('.')[-1] in ('skip','skipIf','skipUnless','skipif','xfail'):emit('Bypass',x,d,name)
   if isinstance(n,ast.ClassDef):
    for b in n.bases:emit('Base',name,n,scope,typename(b))
   else:
    for a in [*n.args.args,*n.args.posonlyargs,*n.args.kwonlyargs]:
     if a.annotation:emit('Receiver',a.arg,a,name,typename(a.annotation))
    if n.returns:emit('ResultType',name,n,scope,typename(n.returns))
   scope=name
  elif isinstance(n,(ast.Import,ast.ImportFrom)):
   for a in n.names:emit('Import',a.asname or a.name.split('.')[0],n,scope,('.'*n.level+((n.module+'.') if n.module else '')+a.name if isinstance(n,ast.ImportFrom) else (a.name if a.asname else a.name.split('.')[0])))
  elif isinstance(n,ast.Call):
   name=typename(n.func) or '?'
   if isinstance(n.func,ast.Attribute) and isinstance(n.func.value,ast.Call):name=(typename(n.func.value.func) or '?')+'().'+n.func.attr
   emit('Call',name,n,scope)
   if name.split('.')[-1]=='get' and n.args and isinstance(n.args[0],ast.Constant) and isinstance(n.args[0].value,str):emit('Field',n.args[0].value,n,scope)
   for arg in [*n.args,*[k.value for k in n.keywords]]:
    if isinstance(arg,(ast.Name,ast.Attribute)) and (name.split('.')[-1][:1].isupper() or any(x in name.lower() for x in ['register','listen','subscribe','callback','schedule','connect','attach','hook','add_']) or name.split('.')[-1]=='on'):emit('Callback',typename(arg),arg,scope,name)
   if name.split('.')[-1] in ('skip','skipTest','xfail'):emit('Bypass',name,n,scope)
   if name.split('.')[-1].startswith('assert') or name.endswith('.raises'):emit('Assert',name,n,scope)
  elif isinstance(n,(ast.comprehension,ast.For)) and isinstance(n.iter,(ast.Tuple,ast.List,ast.Set)):
   for child in n.iter.elts:
    if isinstance(child,ast.Constant) and isinstance(child.value,str):emit('FieldAlternative',child.value,child,scope,n.iter.lineno)
  elif isinstance(n,ast.Attribute):emit('Field',n.attr,n,scope)
  elif isinstance(n,ast.Subscript) and isinstance(n.slice,ast.Constant) and isinstance(n.slice.value,str):emit('Field',n.slice.value,n,scope)
  elif isinstance(n,ast.Assert):
   emit('Assert','assert',n,scope)
   if isinstance(n.test,ast.Constant) and n.test.value:emit('Bypass','constant assertion',n,scope)
  elif isinstance(n,(ast.If,ast.IfExp,ast.While)):emit('Guard',ast.unparse(n.test),n.test,scope)
  elif isinstance(n,(ast.Return,ast.Break,ast.Continue,ast.Raise)):emit('Exit',type(n).__name__,n,scope)
  elif isinstance(n,ast.Await):emit('Await','await',n,scope)
  elif isinstance(n,ast.Try) and n.finalbody:emit('Cleanup','finally',n.finalbody[0],scope)
  elif isinstance(n,ast.ExceptHandler) and all(isinstance(x,ast.Pass) for x in n.body):emit('Swallow','pass',n,scope)
  elif isinstance(n,(ast.Assign,ast.AnnAssign,ast.AugAssign)):
   for x in n.targets if isinstance(n,ast.Assign) else [n.target]:
    dest=ast.unparse(x)
    v=n.value
    if isinstance(n,ast.AnnAssign) and typename(n.annotation):emit('Receiver',dest,n,scope,typename(n.annotation))
    elif isinstance(v,(ast.Dict,ast.DictComp,ast.List,ast.ListComp,ast.Set,ast.Tuple)):emit('Receiver',dest,n,scope,'@builtin')
    elif isinstance(v,ast.Call):emit('Receiver',dest,n,scope,(typename(v.func) or '?')+'()')
    elif isinstance(v,(ast.Name,ast.Attribute)):emit('Alias',dest,n,scope,typename(v))
    elif isinstance(v,(ast.Subscript,ast.Lambda)):emit('Dynamic',dest,n,scope)
    if not scope and isinstance(x,ast.Name):emit('Binding',dest,n,scope)
    emit('Write',ast.unparse(x),n,scope,sorted(set(y.id for y in ast.walk(n.value) if isinstance(y,ast.Name))) if n.value else [])
  elif isinstance(n,ast.Name) and isinstance(n.ctx,ast.Load):emit('Read',n.id,n,scope)
  for child in ast.iter_child_nodes(n):walk(child,scope)
 walk(t,'')
 # Plain test declarations are hashed separately. Defaults, annotations and decorators execute at import.
 def plain_test(n):
  return isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name.startswith('test_') and not (n.decorator_list or n.returns or n.args.defaults or any(n.args.kw_defaults) or getattr(n,'type_params',[]) or any(isinstance(a,ast.arg) and a.annotation for a in ast.walk(n.args)))
 t.body=[n for n in t.body if not plain_test(n)]
 for n in t.body:
  if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and not any(ast.unparse(d).split('(')[0].split('.')[-1] in ('fixture','yield_fixture') for d in n.decorator_list):n.body=[]
  if isinstance(n,ast.ClassDef):
   for member in n.body:
    if isinstance(member,(ast.FunctionDef,ast.AsyncFunctionDef)):member.body=[]
 out.append(['Module','',1,1,'',hashlib.sha256(ast.dump(t).encode()).hexdigest()])
 return out
def one(s):
 try:return scan(s)
 except Exception:return None
print(json.dumps([one(s) for s in json.loads(sys.stdin.buffer.read())]))
`
export function pythonBatch(texts) {
  if (!texts.length) return []
  for (const cmd of process.platform === 'win32' ? ['python'] : ['python3', 'python']) {
    const v = spawnSync(cmd, ['-I', '-B', '-c', script], {
      windowsHide: true,
      timeout: 30000,
      input: JSON.stringify(texts),
      encoding: 'utf8',
      maxBuffer: 128 * 1024 ** 2,
    })
    if (v.status === 0)
      try {
        return JSON.parse(v.stdout)
      } catch {}
  }
  return []
}
