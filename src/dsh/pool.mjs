import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { Dsh } from './runtime.mjs'
import { scripts, need } from './util.mjs'
function key(dir, cwd, route) {
  const files = [
    process.env.DSH_CONFIG,
    route.credentialFile,
    process.env.DSH_SUPERVISOR_PATCH,
    process.env.DSH_BIN,
    path.join(scripts, 'bridge.mjs'),
    path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'profiles/sdk/cordis.yml'),
  ].filter(Boolean)
  return JSON.stringify([
    dir,
    fs.realpathSync(cwd),
    route,
    files.map((f) => {
      try {
        const s = fs.statSync(f)
        return [f, s.size, createHash('sha256').update(fs.readFileSync(f)).digest('hex')]
      } catch {
        return [f]
      }
    }),
  ])
}
export class Pool {
  idle = []
  closing = new Set()
  retire(d) {
    const task = d
      .close()
      .catch(() => {})
      .finally(() => this.closing.delete(task))
    this.closing.add(task)
    return task
  }
  constructor(config = {}) {
    this.config = config
  }
  sweep(endDir = '') {
    const keep = [],
      tasks = []
    for (const d of this.idle) {
      if (
        d.dead ||
        d.dir === endDir ||
        endDir === '*' ||
        Date.now() - d.last > 1000 * (this.config.idleSec ?? 180) ||
        Date.now() - d.born >= 3600000 ||
        d.leases >= 20
      )
        tasks.push(this.retire(d))
      else keep.push(d)
    }
    this.idle = keep
    return Promise.all([...tasks, ...this.closing])
  }
  release(d) {
    if (
      !d.poolKey ||
      d.dead ||
      d.pending?.size ||
      d.questions?.size ||
      this.config.enabled === false ||
      this.idle.length >= Math.min(2, this.config.maxIdle ?? 2)
    )
      return this.retire(d)
    d.handle = () => {}
    d.last = Date.now()
    this.idle.push(d)
    return this.sweep()
  }
  acquire(dir, cwd, sid, handle, route) {
    const retiring = this.sweep()
    const id = key(dir, cwd, route)
    const stale = this.idle.filter((d) => d.dir === dir && d.cwd === cwd && d.poolKey !== id)
    this.idle = this.idle.filter((d) => !stale.includes(d))
    const retired = Promise.all(stale.map((d) => this.retire(d)))
    const index = this.idle.findIndex((d) => d.poolKey === id)
    const d = index < 0 ? new Dsh(dir, cwd, sid, handle, route) : this.idle.splice(index, 1)[0]
    d.poolKey = id
    d.born ??= Date.now()
    d.leases = (d.leases || 0) + 1
    const start = Date.now()
    d.open = async (resume) => {
      await Promise.all([retiring, retired])
      const fallback = async () => {
        d.handle = () => {}
        await this.retire(d)
        const fresh = new Dsh(dir, cwd, sid, handle, route)
        // Only startup and binding failures are retryable. No prompt has been sent.
        d.replacement = fresh
        await fresh.open(resume)
        fresh.poolStatus = 'fallback'
        fresh.poolKey = id
        fresh.leases = 1
        fresh.born = Date.now()
      }
      if (index < 0) {
        d.handle = () => {}
        try {
          await Dsh.prototype.open.call(d, resume)
          need(!d.dead, 'Startup interrupted')
          d.handle = handle
          d.poolStatus = 'cold'
        } catch (error) {
          if (d.closing || resume || /credential|route|protected/i.test(error.message)) throw error
          await fallback()
        }
      } else {
        const lease = randomUUID()
        try {
          need(!d.dead, 'Expired worker')
          const reply = await d.control('bind', { next: sid, nextLease: lease })
          need(reply.bound === sid && reply.lease === lease, 'Stale SDK lease')
          const loaded = d.sid === sid
          d.lease = lease
          d.sid = sid
          if (resume && !loaded) await d.restore()
          d.handle = handle
          d.poolStatus = 'hit'
        } catch {
          need(!d.closing, 'Startup interrupted')
          await fallback()
        }
      }
      const current = d.replacement || d
      current.openMs = Date.now() - start
      if (current.poolStatus !== 'hit') current.poolKey = key(dir, cwd, route)
      return current
    }
    return d
  }
}
