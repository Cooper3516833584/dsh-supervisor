#!/usr/bin/env node
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { routing, json, read, save, need, lines, send, listen, launch } from './util.mjs'
import { overview, audit, summary } from './audit.mjs'
import { prepareWorkspace, staged } from './workspace.mjs'
import { Dsh } from './runtime.mjs'
import { history, recall, allocate } from './history.mjs'
import { Supervisor } from './supervisor.mjs'

async function serve(dir) {
  const lock = path.join(dir,'owner.json')
  if (fs.existsSync(lock)) {
    const owner = json(lock)
    try { process.kill(owner.pid,0); throw Error('Run already owned by PID '+owner.pid) }
    catch (e) { if (e.code !== 'ESRCH') throw e }
    fs.renameSync(lock,lock+'.stale.'+randomUUID())
  }
  fs.writeFileSync(lock, JSON.stringify({pid:process.pid}), {flag:'wx',mode:0o600})
  process.on('exit', () => { try { if (json(lock).pid === process.pid) fs.unlinkSync(lock) } catch {} })
  const sup = new Supervisor(dir)
  const token = randomUUID()
  let closing = false
  const { server, address } = await listen(socket => {
    let used = false
    socket.setTimeout(10000, () => socket.destroy())
    lines(socket, req => {
      need(!used && req.token === token && !closing, 'Invalid connection')
      need(!req.thread || ['local',req.thread].includes(sup.db.archive.thread),'Wrong Codex thread')
      used = true
      socket.setTimeout(0)
      if (req.op === 'close') closing = true
      sup.command(req.op,req.id,req.arg,req.input,()=>socket.destroyed).then(data => {
        socket.end(JSON.stringify({data})+'\n')
        if (req.op === 'close') server.close()
      }).catch(e => {
        if (req.op === 'close') closing = false
        audit(dir,'command_error',{command:req.op,code:e.code||'REJECTED'})
        socket.end(JSON.stringify({error:e.message})+'\n')
      })
    },() => socket.destroy())
  })
  save(path.join(dir,'endpoint.json'),{ address,token })
  console.log(JSON.stringify({ serving:true,pid:process.pid,...sup.status() }))
}
function call(dir, req) {
  const { address,token } = json(path.join(dir,'endpoint.json'))
  return new Promise((resolve,reject) => {
    const socket = net.createConnection(address, () => send(socket,{...req,token,thread:process.env.CODEX_THREAD_ID||process.env.CODEX_SESSION_ID}))
    socket.on('error',reject)
    socket.on('close',() => reject(Error('Disconnected')))
    lines(socket,r => r.error ? reject(Error(r.error)) : resolve(r.data),reject)
  })
}
async function doctor() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'supervisor-doctor-'))
  const version = launch(['--version'],{encoding:'utf8',timeout:10000},true)
  need(version.status === 0,version.error?.message || 'dsh --version failed. Set DSH_BIN')
  const route = routing()
  process.env.DSH_HOME = path.join(dir,'isolated')
  fs.mkdirSync(process.env.DSH_HOME)
  process.env.DSH_PRIMARY_RUNTIME = ''
  const dsh = new Dsh(dir,dir,randomUUID(),()=>{},route)
  try {
    await dsh.open()
    return { version:version.stdout.trim(), sdk:true, bridge:true, model:route.model,
      provider:route.provider, api:route.api, baseURL:route.baseURL, authentication:'untested', inference:'untested' }
  } finally {
    await dsh.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
async function main([op,root,id,arg,file]) {
  if (op === 'allocate') {
    try { return allocate() }
    catch (e) {
      if (['EACCES','EPERM'].includes(e.code)) throw Error(e.code+': choose an authorized private DSH_HISTORY_DIR outside the work tree for all commands or use the same authorized host context')
      throw e
    }
  }
  if (op === 'preflight') {
    const route=routing()
    const info={platform:process.platform,model:route.model,provider:route.provider,api:route.api,
      history:process.env.DSH_HISTORY_DIR||'default',inference:'untested'}
    const sdk=path.join(process.env.DSH_HOME || path.join(os.homedir(),'.dsh'),'profiles','sdk')
    try {
      const config=path.join(sdk,'cordis.yml')
      if (fs.existsSync(config)) fs.closeSync(fs.openSync(config,'r+'))
      else if (fs.existsSync(sdk)) fs.accessSync(sdk,fs.constants.W_OK)
      else info.sdkProfile='not-created'
    } catch(e) { info.sdkProfile=e.code }
    if (!root) return info
    const dir=fs.realpathSync(root)
    const probe=path.join(dir,'.probe-'+randomUUID())
    fs.writeFileSync(probe,'',{flag:'wx',mode:0o600})
    fs.unlinkSync(probe)
    if (!fs.existsSync(path.join(dir,'endpoint.json'))) return {...info,writable:true,endpoint:false}
    const status=await call(dir,{op:'status'})
    return {...info,writable:true,endpoint:true,ready:status.ready}
  }
  if (op === 'recall') return recall(root,id)
  if (op === 'history') return history(root,id)
  if (op === 'simple') {
    need(root && id && arg,'simple RUN REPO BRIEF.md [--read-only | write-path ...]')
    const repo = fs.realpathSync(id)
    const brief = read(arg)
    need(brief.trim() && (!fs.existsSync(root) || fs.readdirSync(root).every(x=>x==='workspace.json')), 'Use a new directory and nonempty Markdown')
    const paths = process.argv.slice(6)
    need(!paths.includes('--read-only') || paths.length === 1,'Do not combine --read-only and paths')
    const writes = paths[0] === '--read-only' ? [] : paths.length ? paths : ['**']
    fs.mkdirSync(root,{recursive:true,mode:0o700})
    save(path.resolve(root,'plan.json'),{repo, phases:[{id:'S1', writes}]})
    fs.writeFileSync(path.resolve(root,'S1.md'),brief)
    return { dir:fs.realpathSync(root), phase:'S1', writes, manual:true }
  }
  if (!op || op === '--help') return 'preflight [RUN] | inventory RUN SOURCE POLICY | prepare RUN SOURCE WORK POLICY | diff RUN | deliver RUN TARGET | baseline/review/summary RUN ID | supervise RUN [seconds] | delta RUN ID [byteOffset] | metrics/export RUN [ROLLOUT] | allocate | history [RUN [ID]] | recall RUN_UUID ID | simple RUN REPO BRIEF.md [--read-only | write-path ...] | doctor | serve RUN | status/watch/close RUN [seconds] | send RUN ID [--wait] | cot/cancel/report/verify/resume RUN ID [turn] | accept RUN ID EVIDENCE [NOTE] | steer RUN ID TURN FILE | answer/repair/reply/reject/reconcile RUN ID FILE'
  if (op === 'doctor') return doctor()
  need(root,'Missing RUN or unsupported command. Use --help')
  const dir = fs.realpathSync(root)
  if (op === 'serve') return serve(dir)
  if (op === 'metrics' || op === 'export') return overview(dir,id,op==='export')
  if (op === 'summary') return summary(dir,id)
  if (op === 'inventory') return prepareWorkspace(dir,id,null,arg,true)
  if (op === 'prepare') return prepareWorkspace(dir,id,arg,file)
  if (op === 'diff' || op === 'deliver') {
    need(op==='diff' || id,'Missing delivery destination')
    return staged(dir,op==='deliver' ? id : null)
  }
  const dataFile = ['steer','accept'].includes(op) ? file : ['repair','reply','reject','answer','reconcile'].includes(op) ? arg : null
  const input = dataFile ? read(dataFile === '-' ? 0 : path.resolve(dataFile)) : undefined
  try {
    const receipt=await call(dir,{op,id,arg,input})
    if (['send','reply','answer','repair','steer'].includes(op) && process.argv.at(-1)==='--wait') {
      try { return {receipt,...await call(dir,{op:'supervise'})} }
      catch (e) { return {receipt,watchError:e.message,next:'status'} }
    }
    return receipt
  }
  catch(e) {
    if (['EACCES','EPERM'].includes(e.code)) throw Error(e.code+': run the client in the same authorized user context as serve. Check preflight RUN before retrying')
    if (op === 'cot' && ['ENOENT','ECONNREFUSED','EPIPE'].includes(e.code)) return history(dir,id,true)
    throw e
  }
}
try {
  const result = await main(process.argv.slice(2))
  if (result !== undefined) console.log(JSON.stringify(result))
} catch(e) {
  console.error(JSON.stringify({ error:e.message }))
  process.exitCode = 1
}
