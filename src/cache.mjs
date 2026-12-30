import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { need } from './dsh/util.mjs'
const sha = (b) => createHash('sha256').update(b).digest('hex')
const MiB = 1024 ** 2
export const secret =
  /(?:^|\/)(?:\.env(?:\.|$)|\.npmrc|\.pypirc|\.netrc|id_rsa|id_ed25519|.*(?:credentials?|secrets?|tokens?|password|private[-_]?key).*|.*\.(?:pem|key|pfx|p12|jks|kdbx))$/i
export function scrub(s) {
  return String(s ?? '').replace(
    /(?:sk-[\w.-]{10,}|(?:bearer|basic)\s+[\w./+=-]+|(?:api[_-]?key|password|token|secret|authorization)\s*["']?\s*[:=]\s*["']?[^\s"']+|:\/\/[^/@\s]+:[^/@\s]+@)/gi,
    '[redacted]',
  )
}
export function safe(root, file) {
  const rel = path.relative(root, file)
  if (!rel || rel.split(path.sep).includes('..') || path.isAbsolute(rel)) return false
  let at = root
  for (const part of ['', ...rel.split(path.sep)]) {
    at = path.join(at, part)
    if (fs.lstatSync(at).isSymbolicLink()) return false
  }
  return fs.statSync(file).isFile()
}
export function initCache(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS cache(run TEXT, name TEXT, kind TEXT, bytes INTEGER, used INTEGER, PRIMARY KEY(run,name));CREATE TABLE IF NOT EXISTS maintenance(id TEXT PRIMARY KEY,time INTEGER)',
  )
}
export function track(store, r, name, kind, size) {
  store.db
    .prepare('INSERT OR IGNORE INTO cache VALUES(?,?,?,?,?)')
    .run(r.id, name, kind, size, Date.now())
}
export function indexExtras(store, r) {
  for (const name of fs.readdirSync(r.dir)) {
    if (!/^[a-f0-9-]{36}\.xml$/i.test(name)) continue
    const f = path.join(r.dir, name)
    if (safe(store.root, f)) track(store, r, name, 'xml', fs.statSync(f).size)
  }
}
export function capture(store, r, spec, manifest) {
  const dir = path.join(r.dir, 'snapshots')
  const map = Object.create(null)
  const cfg = r.snapshotPolicy || {}
  const maxFile = Math.min(4, cfg.maxSnapshotFileMB ?? 4) * MiB
  const limit = Math.min(128, cfg.maxRunSnapshotMB ?? 128) * MiB
  let available =
    (cfg.maxCacheGB ?? 2) * 1024 * MiB -
    store.db.prepare('SELECT coalesce(sum(bytes),0) AS n FROM cache').get().n
  try {
    const stat = fs.statfsSync(r.dir)
    available = Math.min(available, stat.bavail * stat.bsize - (cfg.minFreeDiskGB ?? 5) * 1024 * MiB)
  } catch {}

  for (const [file, mark] of Object.entries(manifest)) {
    if (
      !spec.writes.some(
        (w) => w === '**' || file === w || (w.endsWith('/**') && file.startsWith(w.slice(0, -2))),
      ) ||
      secret.test(file) ||
      !/^\d+:[a-f0-9]{64}$/.test(mark)
    )
      continue
    const hash = mark.split(':')[1],
      name = 'snapshots/' + hash + '.gz',
      dest = path.join(r.dir, name)
    try {
      if (!fs.existsSync(dest)) {
        const src = path.join(spec.cwd, file)
        if (!safe(spec.cwd, src) || fs.statSync(src).size > maxFile) continue
        const b = fs.readFileSync(src)
        if (
          sha(b) !== hash ||
          b.includes(0) ||
          !Buffer.from(b.toString()).equals(b) ||
          /-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[\w.-]{16,}/.test(b.toString())
        )
          continue
        if ((r.snapshotBytes || 0) + b.length > limit || b.length > available) continue
        available -= b.length
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(r.dir).isSymbolicLink()) continue
        fs.writeFileSync(dest, gzipSync(b, { level: 2 }), { flag: 'wx', mode: 0o600 })
        r.snapshotBytes = (r.snapshotBytes || 0) + b.length
      }
      if (!safe(store.root, dest)) continue
      track(store, r, name, 'snapshot', fs.statSync(dest).size)
      map[file] = hash
    } catch {}
  }
  return map
}
export function content(store, r, ref) {
  if (ref === null) return ''
  if (!/^[a-f0-9]{64}$/.test(ref))
    throw Error('Snapshot unavailable: excluded, restricted, over budget or unsupported')
  const name = 'snapshots/' + ref + '.gz',
    f = path.join(r.dir, name)
  if (!fs.existsSync(f)) throw Error('Snapshot expired')
  need(safe(store.root, f), 'Unsafe snapshot path')
  const b = gunzipSync(fs.readFileSync(f), { maxOutputLength: 4 * MiB })
  need(sha(b) === ref, 'Snapshot hash mismatch')
  store.db.prepare('UPDATE cache SET used=? WHERE run=? AND name=?').run(Date.now(), r.id, name)
  return b.toString()
}
export function storage(engine, a = {}, now = Date.now()) {
  const { store, runs } = engine,
    { db } = store,
    cfg = engine.ctx.config.storage || {}
  const r = runs.get(a.runId)
  if (a.runId) need(r, 'Unknown run')
  if (a.action === 'pin') {
    a = { ...a, pinned: a.pinned ?? true }
    need(r && typeof a.pinned === 'boolean', 'Provide runId and pinned')
    r.pinned = a.pinned
    store.save(r)
    return { pinned: r.pinned }
  }
  const rows = db.prepare('SELECT * FROM cache ORDER BY used').all()
  let used = rows.reduce((n, x) => n + x.bytes, 0),
    free = null
  try {
    const v = fs.statfsSync(store.root)
    free = v.bavail * v.bsize
  } catch {}
  const limit = (cfg.maxCacheMB ?? (cfg.maxCacheGB ?? 2) * 1024) * MiB,
    min = (cfg.minFreeMB ?? (cfg.minFreeDiskGB ?? 5) * 1024) * MiB
  let bytes = 0,
    count = 0,
    blocked = 0,
    total = 0
  const byKind = {}
  for (const x of rows) {
    if (a.runId && x.run !== a.runId) continue
    total += x.bytes
    byKind[x.kind] = (byKind[x.kind] || 0) + x.bytes
    const owner = runs.get(x.run)
    if (!owner?.closed || owner.pinned || count >= 500) continue
    const days =
      x.kind === 'index'
        ? (cfg.indexDays ?? 7)
        : x.kind === 'xml'
          ? (cfg.xmlDays ?? 7)
          : (cfg.snapshotDays ?? 30)
    if (
      now - Math.max(x.used, owner.closed) < days * 86400000 &&
      used - bytes <= limit &&
      (free === null || free + bytes >= min)
    )
      continue
    const f = path.join(owner.dir, x.name)
    try {
      need(
        path.resolve(owner.dir) === path.resolve(store.root, x.run) &&
          /^(?:(?:snapshots|indexes)\/[a-f0-9]{64}\.gz|[a-f0-9-]{36}\.xml)$/.test(x.name),
        'Invalid cache entry',
      )
      if (fs.existsSync(f)) {
        need(safe(store.root, f), 'Unsafe cache entry')
        if (a.action === 'cleanup') fs.unlinkSync(f)
      }
      if (a.action === 'cleanup')
        db.prepare('DELETE FROM cache WHERE run=? AND name=?').run(x.run, x.name)
      bytes += x.bytes
      count++
    } catch {
      blocked++
    }
  }
  if (a.action === 'cleanup' && (count || blocked)) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS maintenance_log(time INTEGER,entries INTEGER,bytes INTEGER,blocked INTEGER)',
    )
    db.prepare('INSERT INTO maintenance_log VALUES(?,?,?,?)').run(now, count, bytes, blocked)
  }
  return {
    scope: 'thread cache',
    pinned: r?.pinned ?? false,
    total,
    byKind,
    free,
    limit,
    min,
    blocked,
    [a.action === 'cleanup' ? 'removed' : 'eligible']: { bytes, count },
  }
}
export function maintain(engine) {
  try {
    const db = engine.store.db
    if (
      engine.ctx.config.storage?.auto === false ||
      Date.now() - (db.prepare("SELECT time FROM maintenance WHERE id='gc'").get()?.time || 0) < 43200000
    )
      return
    storage(engine, { action: 'cleanup' })
    db.prepare("INSERT OR REPLACE INTO maintenance VALUES('gc',?)").run(Date.now())
  } catch {
    /* Maintenance must never block delivery. */
  }
}
