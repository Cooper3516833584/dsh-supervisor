// Optional, manifest-based staging. Operate only on regular files in explicit scopes.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { json, need, save } from './util.mjs'
import { snapshot, fingerprint, changes, within, validate } from './checks.mjs'
import { bound, audit } from './audit.mjs'

const excluded=new Set(['.git','.venv','node_modules','.pytest_cache','__pycache__'])
function clean(name) {
  need(typeof name==='string' && name.split('/').every(x=>x && !/[\\:*?]/.test(x) &&
    !/[. ]$/.test(x) && !excluded.has(x.toLowerCase())), 'Invalid or excluded relative path: '+name)
  return name
}
function regular(root,name,create=false) {
  let file=root
  const parts=clean(name).split('/')
  for (const [i,part] of parts.entries()) {
    file=path.join(file,part)
    if (i<parts.length-1 && create && !fs.existsSync(file)) fs.mkdirSync(file)
    const stat=fs.lstatSync(file,{throwIfNoEntry:false})
    if (!stat) continue
    need(!stat.isSymbolicLink() && (i===parts.length-1 ? stat.isFile() : stat.isDirectory()),
      'Linked or unexpected path: '+name)
  }
  return file
}
function hash(file) {
  if (!fs.existsSync(file)) return null
  const fd=fs.openSync(file,'r'), buf=Buffer.allocUnsafe(65536), h=createHash('sha256')
  try {
    let n
    while ((n=fs.readSync(fd,buf))>0) h.update(buf.subarray(0,n))
    return h.digest('hex')
  } finally {fs.closeSync(fd)}
}
function inventory(source,policy) {
  need(Array.isArray(policy.include) && policy.include.length,'Supply include paths')
  const files=new Set(), large=[]
  let bytes=0
  const excludes=(policy.exclude||[]).map(clean)
  function walk(name) {
    if (excludes.some(x=>x===name || name.startsWith(x+'/'))) return
    const parts=clean(name).split('/')
    let file=source
    for (const part of parts) {
      file=path.join(file,part)
      need(!fs.lstatSync(file).isSymbolicLink(),'Linked path: '+name)
    }
    const stat=fs.statSync(file)
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file)) if (!excluded.has(child.toLowerCase())) walk(name+'/'+child)
    } else if (!files.has(name)) {
      need(stat.isFile(),'Not a regular file: '+name)
      if (stat.size>(policy.maxFileBytes??16777216)) large.push({name,bytes:stat.size})
      bytes+=stat.size
      files.add(name)
    }
  }
  for (const name of policy.include) walk(name)
  return {files:[...files].sort(),bytes,large}
}
const manifest=dir=>path.join(dir,'workspace.json')
export function prepareWorkspace(dir,src,work,policyFile,preview=false) {
  const source=fs.realpathSync(src),policy=json(policyFile)
  const {files,bytes,large}=inventory(source,policy)
  if (preview) return {count:files.length,bytes,large,files}
  need(files.length && !large.length,'Empty or oversized set. Check inventory and explicit size limits')
  need(!fs.existsSync(manifest(dir)) && !fs.existsSync(path.join(dir,'state.json')),'Use an unused RUN')
  const target=path.join(fs.realpathSync(path.dirname(path.resolve(work))),path.basename(path.resolve(work)))
  need(![source,dir].some(x=>within(x,target)||within(target,x)),'Use separate source, work and RUN')
  fs.mkdirSync(target,{mode:0o700})
  for (const name of files) {
    const from=regular(source,name),to=regular(target,name,true)
    fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL)
    need(hash(from)===hash(to),'Copy changed: '+name)
  }
  const original=snapshot(target)
  save(manifest(dir),{source,work:target,original})
  return {work:target,count:files.length,bytes}
}
export function staged(dir,destination) {
  const {source,work,original}=json(manifest(dir))
  const after=snapshot(work)
  const {changed}=changes(original,after,['**'])
  const removed=changed.filter(n=>!Object.hasOwn(after,n))
  if (!destination) return {changed,removed}
  const db=bound(dir), plan=validate(json(path.join(dir,'plan.json')),dir)
  const target=fs.realpathSync(destination)
  need(fs.statSync(target).isDirectory() && ![work,dir].some(x=>within(x,target)||within(target,x)),
    'Expected an independent destination directory')
  need(!removed.length,'Deletions require explicit separate review')
  need(plan.phases.every(p=>p.cwd===work && db.states[p.id]?.status==='PASSED') &&
    Object.keys(db.states).length===plan.phases.length,'Only fully accepted single-workspace runs can be delivered')
  const phases=plan.phases.map(p=>({p,s:db.states[p.id]})).sort((a,b)=>a.s.acceptedAt-b.s.acceptedAt)
  const accepted=phases.map(({p,s})=>{
    const ev=json(path.join(dir,s.evidence+'.evidence.json'))
    need(ev.ok && ev.dispatch===s.dispatch && ev.id===p.id,'Evidence mismatch')
    return ev
  })
  const allow=new Set(accepted.flatMap(e=>e.changed))
  need(changed.every(n=>allow.has(n)) && accepted.at(-1).fingerprint===fingerprint(after),
    'Missing accepted final snapshot or unreviewed changes')
  for (const [name,v] of Object.entries(original))
    need(hash(regular(source,name))===v.split(':').at(-1),'Source changed: '+name)
  const actions=changed.map(name=>{
    const prev=Object.hasOwn(original,name) ? original[name].split(':').at(-1) : null
    const next=after[name].split(':').at(-1)
    const from=regular(work,name), to=regular(target,name)
    need(hash(from)===next && hash(to)===prev,'Source or destination drift: '+name)
    return {name,prev,next,from,to}
  })
  const completed=[]
  try {
    for (const a of actions) {
      regular(target,a.name,true)
      const suffix='.'+randomUUID()
      const tmp=a.to+suffix+'.new'
      try {
        fs.copyFileSync(a.from,tmp,fs.constants.COPYFILE_EXCL)
        need(hash(tmp)===a.next && hash(a.to)===a.prev,'Concurrent change: '+a.name)
        if (a.prev!==null) {
          fs.renameSync(a.to,a.to+suffix)
          a.backup=a.to+suffix
        }
        completed.push(a)
        fs.renameSync(tmp,a.to)
        need(hash(a.to)===a.next,'Delivery verification failed: '+a.name)
      } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) }
    }
  } catch (error) {
    for (const a of completed.reverse()) {
      if (hash(a.to)===a.next) fs.unlinkSync(a.to)
      if (a.backup && !fs.existsSync(a.to)) fs.renameSync(a.backup,a.to)
    }
    throw error
  }
  for (const a of completed) if (a.backup) fs.unlinkSync(a.backup)
  audit(dir,'delivered',{count:completed.length})
  return {delivered:completed.length,target}
}
