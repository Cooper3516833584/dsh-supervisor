import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { secret, safe, track } from '../cache.mjs'
import { need } from '../dsh/util.mjs'
const sha = (b) => createHash('sha256').update(b).digest('hex')
export function verified(cwd, file, mark) {
  const src = path.resolve(cwd, file)
  need(
    !secret.test(file) && /^\d+:[a-f0-9]{64}$/.test(mark) && safe(cwd, src),
    'Source excluded or not in snapshot',
  )
  const raw = fs.readFileSync(src)
  need(sha(raw) === mark.split(':')[1], 'Workspace drift. Refresh evidence.')
  need(
    !raw.includes(0) &&
      Buffer.from(raw.toString()).equals(raw) &&
      !/-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[\w.-]{16,}/.test(raw.toString()),
    'Restricted source',
  )
  return raw
}
let busy = 0
const pending = []
async function work(data, config) {
  if (busy >= Math.max(1, Math.min(2, config.maxWorkers || 2)))
    await new Promise((resolve) => pending.push(resolve))
  busy++
  try {
    return await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./analysis-worker.mjs', import.meta.url), {
        workerData: data,
        execArgv: [],
      })
      const timer = setTimeout(
        () => {
          reject(Error('Analysis timed out'))
          void worker.terminate()
        },
        1000 * (config.timeoutSec || 60),
      )
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => {
        clearTimeout(timer)
        reject(Error('Analysis interrupted'))
      })
    })
  } finally {
    busy--
    pending.shift()?.()
  }
}
export async function buildIndex(store, r, spec, after, raw) {
  const config = r.analysis || {}
  const dir = path.join(r.dir, 'indexes')
  const refs = {},
    fresh = {},
    entries = {},
    unavailable = []
  let size = 0
  for (const [file, mark] of Object.entries(after)) {
    if (!/\.(?:pyi?|[cm]?[jt]sx?|mdx?|json|ya?ml)(?:\.example)?$/i.test(file) || secret.test(file))
      continue
    try {
      const key = sha('2.7.0:' + file + ':' + mark),
        f = path.join(dir, key + '.gz')
      const n = fs.lstatSync(path.join(spec.cwd, file)).size
      if (
        config.enabled === false ||
        n > (config.maxFileMB || 4) * 1048576 ||
        size + n > (config.maxIndexMB || 128) * 1048576
      )
        throw Error('Index resource limit')
      size += n
      if (fs.existsSync(f) && safe(store.root, f)) {
        const cached = JSON.parse(
          gunzipSync(fs.readFileSync(f), { maxOutputLength: 128 * 1048576 }).toString(),
        )
        if (cached.mark === mark && cached.file === file) entries[file] = cached.nodes
      }
      if (!entries[file]) fresh[file] = mark
      refs[file] = key
    } catch {
      unavailable.push(file)
    }
  }
  let result
  try {
    result = await work({ fresh, raw, cwd: spec.cwd }, config)
  } catch (e) {
    return {
      entries: {},
      unavailable: [...unavailable, ...Object.keys(refs)],
      diffs: {},
      error: e.message,
    }
  }
  for (const [file, nodes] of Object.entries(result.entries)) {
    if (!nodes) {
      unavailable.push(file)
      continue
    }
    entries[file] = nodes
    try {
      const name = 'indexes/' + refs[file] + '.gz',
        f = path.join(r.dir, name)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(r.dir).isSymbolicLink()) continue
      const value = gzipSync(JSON.stringify({ file, mark: after[file], nodes }), { level: 1 })
      if (!fs.existsSync(f)) fs.writeFileSync(f, value, { flag: 'wx', mode: 0o600 })
      if (safe(store.root, f)) track(store, r, name, 'index', fs.statSync(f).size)
    } catch {}
  }
  return { entries, unavailable, restricted: result.restricted || [], diffs: result.diffs }
}
