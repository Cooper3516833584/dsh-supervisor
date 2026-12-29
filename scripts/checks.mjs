import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { need, win, save, json } from './util.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
export const within = (parent, file) => {
  const rel = path.relative(parent, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}
export function validate(plan, dir) {
  need(Array.isArray(plan.phases) && plan.phases.length, 'Missing phases')
  const ids = new Map(), lanes = new Map()
  plan.maxParallel ??= 4
  need(Number.isInteger(plan.maxParallel) && plan.maxParallel >= 1 && plan.maxParallel <= 4, 'maxParallel must be 1..4')
  const root = fs.realpathSync(path.resolve(dir, plan.repo))
  for (const p of plan.phases) {
    need(typeof p.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(p.id) && !ids.has(p.id), 'Duplicate/invalid phase')
    ids.set(p.id, p)
    p.after ??= []
    p.lane ??= 'main'
    p.checks ??= []
    p.brief ??= p.id + '.md'
    need(typeof p.lane === 'string' && /^[\w-]+$/.test(p.lane) && Array.isArray(p.after)
      && Array.isArray(p.checks) && Array.isArray(p.writes) && Array.isArray(p.resources ?? []), 'Invalid phase ' + p.id)
    p.cwd = fs.realpathSync(path.resolve(root, p.cwd || '.'))
    need(!within(p.cwd, dir) && !within(dir, p.cwd), 'Run directory must be separate from the workspace')
    need(!lanes.has(p.lane) || lanes.get(p.lane) === p.cwd, 'One workspace per lane')
    lanes.set(p.lane, p.cwd)
    need(within(dir, path.resolve(dir, p.brief)), 'Brief outside run')
    need(Array.isArray(p.selfChecks ?? []) && Array.isArray(p.transient ?? []),'Expected arrays for selfChecks and transient')
    for (const name of p.transient || []) need(typeof name==='string' && name.split('/').every(part=>
      part && !['.','..'].includes(part) && !/[\\:*?]/.test(part)),'Expected relative transient directory')
    for (const [keys,registry] of [[p.checks,plan.checks],[p.selfChecks||[],plan.selfChecks]]) for (const key of keys) {
      const c = registry?.[key]
      need(Array.isArray(c?.argv) && c.argv.length && c.argv.every(x => typeof x === 'string'), 'Unknown check ' + key)
      need(c.covers==null || (Array.isArray(c.covers) && c.covers.every(x=>typeof x==='string')),'Invalid covers')
      need(!c.baseline || c.baseline==='pytest','Only pytest supports baseline comparison')
      if (c.passPattern) new RegExp(c.passPattern, 'm')
      need(!c.requireTests || c.passPattern, 'Specify a positive passPattern for test collection')
    }
  }
  const seen = new Set(), visiting = new Set()
  function visit(id) {
    if (seen.has(id)) return
    need(ids.has(id) && !visiting.has(id), 'Missing/circular dependency ' + id)
    visiting.add(id)
    ids.get(id).after.forEach(visit)
    visiting.delete(id)
    seen.add(id)
  }
  ids.forEach(p => visit(p.id))
  return plan
}
export function conflict(a, b) {
  return a.lane === b.lane || within(a.cwd, b.cwd) || within(b.cwd, a.cwd)
    || a.resources?.some(r => b.resources?.includes(r))
}
// Compare actual contents (including pre-existing changes and new files).
export function snapshot(root,transient=[]) {
  // A disappearing test artifact can invalidate the walk. Never skip a missing file
  // in place: re-enumerate the whole tree or fail closed if it remains unstable.
  try { return scan(root,transient) }
  catch (e) {
    if (e.code!=='ENOENT') throw e
    return scan(root,transient)
  }
}
function scan(root,transient) {
  const files = Object.create(null)
  const buf = Buffer.allocUnsafe(65536)
  const walk = (folder, prefix) => {
    for (const d of fs.readdirSync(folder, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : 1)) {
      if (['.git','node_modules','.venv','__pycache__','.pytest_cache'].includes(d.name)) continue
      const file = path.join(folder, d.name), name = prefix + d.name
      if (d.isDirectory() && !d.isSymbolicLink() && transient.includes(name)) continue
      if (d.isSymbolicLink()) files[name] = 'link:' + fs.readlinkSync(file)
      else if (d.isDirectory()) walk(file, name + '/')
      else if (d.isFile()) {
        const hash = createHash('sha256')
        const fd = fs.openSync(file, 'r')
        try {
          let count
          while ((count = fs.readSync(fd, buf)) > 0) hash.update(buf.subarray(0,count))
          files[name] = fs.fstatSync(fd).mode + ':' + hash.digest('hex')
        } finally { fs.closeSync(fd) }
      }
    }
  }
  walk(root, '')
  return files
}
export const fingerprint = files => digest(JSON.stringify(files))
export function changes(before, after, writes) {
  const all = new Set([...Object.keys(before), ...Object.keys(after)])
  const changed = [...all].filter(k => !Object.hasOwn(before,k) || !Object.hasOwn(after,k) || before[k] !== after[k])
  const outside = changed.filter(k => !writes.some(w => w === '**' || w === k ||
    (w.endsWith('/**') && k.startsWith(w.slice(0,-2)))))
  return { changed, outside }
}
function execute(root, c) {
  const cwd = fs.realpathSync(path.resolve(root, c.cwd || '.'))
  need(within(root, cwd), 'Check cwd outside workspace')
  let [exe,...args] = c.argv
  if (win && ['npm','pnpm','yarn'].includes(exe)) {
    need(args.every(a => /^[\w@./:=+-]+$/.test(a)), 'Use a trusted wrapper script for complex npm arguments')
    args = ['/d','/c',exe + '.cmd',...args]
    exe = process.env.ComSpec || 'cmd.exe'
  }
  return new Promise(resolve => {
    const child = spawn(exe,args,{ cwd, windowsHide: true, stdio:['ignore','pipe','pipe'] })
    let output = '', expired = false
    const timer = setTimeout(() => { expired = true; child.kill() }, 1000 * (c.timeoutSec || 120))
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', chunk => { output += chunk })
    }
    child.on('error', e => { output += e.message })
    child.on('close', code => {
      clearTimeout(timer)
      const matched = !c.passPattern || new RegExp(c.passPattern,'m').test(output)
      const ok = !expired && code === 0 && matched
      resolve({ ok, code, expired, matched, tail: ok ? undefined : output.slice(-1500),
        ...(c.baseline && {tests:pytest(output)}) })
    })
  })
}
function pytest(output) {
  const lines=output.replace(/\x1b\[[\d;]*m/g,'').trim().split(/\r?\n/)
  const last=lines.at(-1) || ''
  const count=what=>Number(last.match(new RegExp('(\\d+) '+what+'\\b'))?.[1] || 0)
  const failures=lines.filter(x=>x.startsWith('FAILED ')).map(x=>x.slice(7).split(' - ')[0].trim()).sort()
  return {passed:count('passed'),skipped:count('skipped'),failed:count('failed'),
    errors:count('errors?'),failures,valid:/\d+ passed\b/.test(last) && failures.length===count('failed')}
}
const usable = r => !r.expired && r.matched && r.tests.valid && r.tests.passed>0 &&
  !r.tests.errors && r.code===(r.tests.failed ? 1 : 0)
const baseFile=(dir,p)=>path.join(dir,p.id+'.tests.json')
const scope=(plan,p)=>p.checks.filter(key=>plan.checks[key].baseline)
export async function baseline(dir,plan,p) {
  const keys=scope(plan,p)
  need(keys.length,'No baseline checks configured')
  const file=baseFile(dir,p)
  need(!fs.existsSync(file),'Baseline already recorded')
  const hash=fingerprint(snapshot(p.cwd,p.transient))
  const results=[]
  for (const key of keys) {
    const result=await execute(p.cwd,plan.checks[key])
    need(usable(result),'Unrecognized or incomplete pytest baseline for '+key)
    results.push({key,tests:result.tests,command:fingerprint(plan.checks[key])})
  }
  need(hash===fingerprint(snapshot(p.cwd,p.transient)),'Workspace changed during baseline')
  save(file,{hash,results})
  return {id:p.id,results}
}
export function checkBaseline(dir,plan,p,files) {
  if (!scope(plan,p).length) return
  need(fs.existsSync(baseFile(dir,p)) && json(baseFile(dir,p)).hash===fingerprint(files),
    'Run baseline on the unchanged workspace before sending this phase')
}
export async function verify(plan,p,baseline,dir) {
  const results=[]
  const before=snapshot(p.cwd,p.transient)
  for (const key of p.checks) {
    const c=plan.checks[key], r=await execute(p.cwd,c)
    if (c.baseline) {
      const original=json(baseFile(dir,p)).results.find(x=>x.key===key)
      need(original?.command===fingerprint(c),'Missing matching baseline')
      const a=original.tests,b=r.tests
      r.newFailures=b.failures.filter(id=>!a.failures.includes(id))
      r.ok=usable(r) && !r.newFailures.length && b.skipped<=a.skipped &&
        b.passed>=a.passed && b.passed+b.failed>=a.passed+a.failed
      if (r.ok) delete r.tail
    }
    results.push({key,...r})
  }
  const after=snapshot(p.cwd,p.transient)
  need(fingerprint(before)===fingerprint(after),'Workspace changed during checks. Stabilize files and verify again')
  const diff=changes(baseline,after,p.writes)
  const tests=diff.changed.filter(k=>Object.hasOwn(after,k) &&
    /(?:^|\/)(?:(?:test_|spec_)[^/]+|[^/]+(?:[._](?:test|spec))\.[^/]+)$/i.test(k))
  const covered=p.checks.flatMap(key=>plan.checks[key].covers || plan.checks[key].argv.map(a=>a.replaceAll('\\','/')))
  const uncovered=tests.filter(k=>!covered.some(w=>w===k || (w.endsWith('/**') && k.startsWith(w.slice(0,-2)))))
  return {...diff,results,fingerprint:fingerprint(after),coverage:{uncovered},
    ok:!diff.outside.length && results.every(r=>r.ok),
    manual:!results.length || uncovered.length>0}
}
