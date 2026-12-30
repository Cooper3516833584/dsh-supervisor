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
 def walk(n,scope):
  if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)):
   name=scope+'.'+n.name if scope else n.name
   emit(type(n).__name__,name,n,scope,hashlib.sha256(ast.dump(n).encode()).hexdigest())
   if n.name.startswith('test') and all(isinstance(x,ast.Pass) or isinstance(x,ast.Expr) and isinstance(x.value,ast.Constant) for x in n.body):emit('Bypass',n.name,n,name)
   for d in n.decorator_list:
    x=ast.unparse(d.func if isinstance(d,ast.Call) else d)
    if x.split('.')[-1] in ('skip','skipIf','skipUnless','skipif','xfail'):emit('Bypass',x,d,name)
   scope=name
  elif isinstance(n,(ast.Import,ast.ImportFrom)):
   for a in n.names:emit('Import',a.asname or a.name.split('.')[0],n,scope,((n.module or '')+'.'+a.name if isinstance(n,ast.ImportFrom) else a.name))
  elif isinstance(n,ast.Call):
   name=ast.unparse(n.func) if isinstance(n.func,(ast.Name,ast.Attribute)) else '?'
   emit('Call',name,n,scope)
   if name.split('.')[-1] in ('skip','skipTest','xfail'):emit('Bypass',name,n,scope)
   if name.split('.')[-1].startswith('assert') or name.endswith('.raises'):emit('Assert',name,n,scope)
  elif isinstance(n,ast.Assert):
   emit('Assert','assert',n,scope)
   if isinstance(n.test,ast.Constant) and n.test.value:emit('Bypass','constant assertion',n,scope)
  elif isinstance(n,(ast.If,ast.IfExp,ast.While)):emit('Guard',ast.unparse(n.test),n.test,scope)
  elif isinstance(n,(ast.Return,ast.Break,ast.Continue,ast.Raise)):emit('Exit',type(n).__name__,n,scope)
  elif isinstance(n,ast.Await):emit('Await','await',n,scope)
  elif isinstance(n,ast.Try) and n.finalbody:emit('Cleanup','finally',n.finalbody[0],scope)
  elif isinstance(n,ast.ExceptHandler) and all(isinstance(x,ast.Pass) for x in n.body):emit('Swallow','pass',n,scope)
  elif isinstance(n,(ast.Assign,ast.AnnAssign,ast.AugAssign)):
   for x in n.targets if isinstance(n,ast.Assign) else [n.target]:emit('Write',ast.unparse(x),n,scope,sorted(set(y.id for y in ast.walk(n.value) if isinstance(y,ast.Name))) if n.value else [])
  elif isinstance(n,ast.Name) and isinstance(n.ctx,ast.Load):emit('Read',n.id,n,scope)
  for child in ast.iter_child_nodes(n):walk(child,scope)
 walk(t,'')
 for n in t.body:
  if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)):n.body=[]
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
