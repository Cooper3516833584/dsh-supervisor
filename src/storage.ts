import { compressed, storeObject, loadObject } from './persistence/objects.mjs'
import { DatabaseSync } from 'node:sqlite'
import { initCache } from './cache.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { need, json, save } from './dsh/util.mjs'
export type Obj = Record<string, any>
export const uid = () => randomUUID()
export const valid = (s: any) =>
  typeof s === 'string' &&
  /^[a-zA-Z0-9_-]{1,128}$/.test(s) &&
  !['__proto__', 'constructor', 'prototype'].includes(s)
export function context() {
  const env = process.env
  const thread = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || env.DSH_THREAD_ID || 'local'
  need(valid(thread), 'Invalid host thread')
  const root = path.resolve(
    env.DSH_HISTORY_DIR ||
      path.join(env.PLUGIN_DATA || path.join(os.homedir(), '.dsh-supervisor'), 'history'),
    thread,
  )
  const config = env.DSH_CONFIG ? json(env.DSH_CONFIG) : {}
  return { thread, root, config }
}
export class Store {
  db: DatabaseSync
  constructor(public root: string) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path.join(root, 'supervisor.sqlite'))
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
        'CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, state TEXT);' +
        'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, run TEXT, phase TEXT, kind TEXT, data TEXT, time INTEGER, delivered TEXT, ack INTEGER DEFAULT 0);' +
        'CREATE INDEX IF NOT EXISTS by_run ON events(run,seq);' +
        'CREATE TABLE IF NOT EXISTS receipts(key TEXT PRIMARY KEY, hash TEXT, response TEXT);' +
        'CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY, run TEXT, phase TEXT, kind TEXT, file TEXT, time INTEGER);',
    )
    initCache(this.db)
    this.db.exec("UPDATE events SET delivered='UNKNOWN' WHERE delivered='SENDING'")
  }
  all(): Obj[] {
    return this.db
      .prepare('SELECT state FROM runs')
      .all()
      .map((x) => JSON.parse(String(x.state)))
  }
  save(r: Obj) {
    this.db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?)').run(r.id, JSON.stringify(r))
  }
  log(r: Obj, p: Obj | undefined, kind: string, data: Obj = {}, notify = true) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.save(r)
      const id = this.db
        .prepare('INSERT INTO events(run,phase,kind,data,time,ack) VALUES(?,?,?,?,?,?)')
        .run(
          r.id,
          p?.id ?? '',
          kind,
          JSON.stringify({ dispatch: p?.dispatch, ...data }),
          Date.now(),
          notify ? 0 : 1,
        ).lastInsertRowid
      this.db.exec('COMMIT')
      return Number(id)
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  getEvents(id: string, pending = true, after = 0, phase = '', kind = '', limit = -1): Obj[] {
    const q =
      'SELECT seq,phase,kind,data,time,delivered FROM events WHERE run=? AND seq>?' +
      (pending ? ' AND ack=0' : '') +
      (phase ? ' AND phase=?' : '') +
      (kind ? ' AND kind=?' : '') +
      ' ORDER BY seq LIMIT ?'
    return this.db
      .prepare(q)
      .all(id, after, ...(phase ? [phase] : []), ...(kind ? [kind] : []), limit)
      .map(({ data, ...row }) => ({ ...row, ...JSON.parse(String(data)) }))
  }
  publicUpdates(id: string, phase: string, dispatch: string) {
    const rows = this.db
      .prepare(
        "SELECT data FROM events WHERE run=? AND phase=? AND kind='progress' AND json_extract(data,'$.dispatch')=? ORDER BY seq",
      )
      .all(id, phase, dispatch)
    return rows.flatMap((row) => {
      const d = JSON.parse(String(row.data))
      return (d.artifactId ? this.load(id, d.artifactId) : d).updates || []
    })
  }
  ack(id: string, seq: number) {
    need(
      this.db
        .prepare('SELECT seq FROM events WHERE run=? AND seq=? AND delivered IS NOT NULL')
        .get(id, seq),
      'Unknown or undelivered cursor',
    )
    this.db
      .prepare('UPDATE events SET ack=1 WHERE run=? AND seq<=? AND delivered IS NOT NULL')
      .run(id, seq)
  }
  delivery(id: string, ids: number[], state: string) {
    const update = this.db.prepare('UPDATE events SET delivered=? WHERE run=? AND seq=? AND ack=0')
    for (const n of ids) update.run(state, id, n)
  }
  receipt(key: string, hash: string) {
    const row = this.db.prepare('SELECT * FROM receipts WHERE key=?').get(key)
    if (!row) return
    need(row.hash === hash, 'requestId reused with different arguments')
    return JSON.parse(String(row.response))
  }
  remember(key: string, hash: string, out: any) {
    this.db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(key, hash, JSON.stringify(out))
  }
  put(r: Obj, p: Obj | undefined, kind: string, value: any) {
    const id = uid(),
      dir = path.join(this.root, r.id, kind)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const plain = typeof value === 'string'
    const file = compressed.has(kind)
      ? storeObject(dir, kind, value)
      : path.join(dir, id + (plain ? '.md' : '.json'))
    if (!compressed.has(kind)) {
      if (plain) fs.writeFileSync(file, value, { flag: 'wx', mode: 0o600 })
      else save(file, value)
    }
    this.db
      .prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?)')
      .run(id, r.id, p?.id ?? '', kind, file, Date.now())
    return id
  }
  list(id: string, phase = '') {
    return this.db
      .prepare(
        'SELECT id,phase,kind,time FROM artifacts WHERE run=?' +
          (phase ? ' AND phase=?' : '') +
          ' ORDER BY time',
      )
      .all(id, ...(phase ? [phase] : []))
  }
  file(id: string, artifact: string) {
    const row = this.db.prepare('SELECT file FROM artifacts WHERE run=? AND id=?').get(id, artifact)
    if (!row) throw Error('Unknown artifact for this run')
    return String(row.file)
  }
  load(id: string, artifact: string) {
    const file = this.file(id, artifact)
    if (file.endsWith('.json.gz')) return loadObject(file)
    return file.endsWith('.json') ? json(file) : fs.readFileSync(file, 'utf8')
  }
  metrics(id: string) {
    return this.db
      .prepare(
        'SELECT kind,count(*) AS count,sum(length(data)) AS characters,sum(ack) AS acknowledged FROM events WHERE run=? GROUP BY kind',
      )
      .all(id)
  }
}
export function page(text: string, offset = 0, size = text.length) {
  need(Number.isSafeInteger(offset) && offset >= 0 && offset <= text.length, 'Invalid UTF-16 offset')
  let end = Math.min(offset + size, text.length)
  if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--
  return {
    text: text.slice(offset, end),
    offset,
    nextOffset: end < text.length ? end : null,
    length: text.length,
  }
}
