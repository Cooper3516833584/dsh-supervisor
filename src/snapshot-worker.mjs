// Dedicated read-only worker. No workspace code or shell commands run here.
import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'

const { root, writes, settings, stable } = workerData
const started = Date.now()
const stats = {
  files: 0,
  hashed: 0,
  metadata: 0,
  bytes: 0,
  metadataBytes: 0,
  elapsedMs: 0,
  stage: 'listing',
}
const budget = settings.maxHashBytes
const skipped = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.pytest_cache'])
const dataDirs = new Set(settings.dataDirs.map((s) => s.toLowerCase()))
const code =
  /\.(?:pyi?|pyw|js|cjs|mjs|[cm]?tsx?|jsx|java|go|rb|rs|sh|ps1|bat|cmd|sql|c|cpp|cs|h|hpp|php|vue|svelte|html?|css|lua|md|toml|ini|cfg|conf|xml|ya?ml|jsonc?|env|properties|lock|gradle)$/i
const data =
  /\.(?:png|webp|jpe?g|gif|bmp|avif|mp[34]|wav|flac|amr|mkv|avi|mov|pdf|docx?|pptx?|xlsx?|ico|ttf|otf|bin|db|sqlite3?|db-(?:wal|shm)|sqlite3?-(?:wal|shm)|iso|wim|ops|tar|zip|gz|rar|7z|qqxlog|log|bak|tmp)$/i
let last = 0
function progress(force = false) {
  const now = Date.now()
  if (!force && now - last < 400) return
  last = now
  stats.elapsedMs = now - started
  parentPort.postMessage({ stats })
}
const normalize = (x) => (process.platform === 'win32' ? x.toLowerCase() : x)
function index() {
  let d = root
  while (!fs.existsSync(path.join(d, '.git'))) {
    if (path.dirname(d) === d) return new Set()
    d = path.dirname(d)
  }
  const g = spawnSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--cached', '-z', '--', '.'], {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (g.status !== 0)
    throw Error(
      'INDEX_UNAVAILABLE: Cannot confirm tracked files. Check Git access or use a clean source workspace.',
    )
  return new Set(g.stdout.split('\0').map(normalize))
}
const stamp = (s) => [s.mode, s.size, s.mtimeNs, s.ctimeNs, s.ino].join(':')
const unstable = () => {
  throw Error(
    'WORKSPACE_UNSTABLE: File tree changed during preparation. Finish copying, stop external writers, then retry.',
  )
}
function list() {
  const map = new Map()
  function walk(where, prefix) {
    for (const f of fs
      .readdirSync(where, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (skipped.has(f.name)) continue
      const abs = path.join(where, f.name),
        name = prefix + f.name
      if (f.isSymbolicLink()) map.set(name, 'link:' + fs.readlinkSync(abs))
      else if (f.isDirectory()) walk(abs, name + '/')
      else if (f.isFile()) map.set(name, stamp(fs.lstatSync(abs, { bigint: true })))
      if (map.size > settings.maxFiles)
        throw Error(
          'SCAN_BUDGET: Too many files. Use a clean source workspace or increase workspace.maxFiles.',
        )
      if (stats.stage === 'listing') stats.files = map.size
      progress()
    }
  }
  walk(root, '')
  return map
}
function run() {
  const tracked = index()
  const initial = list()
  const files = Object.create(null)
  const buf = Buffer.allocUnsafe(128 * 1024)
  stats.stage = 'hashing'
  for (const [name, mark] of initial) {
    if (mark.startsWith('link:')) {
      files[name] = mark
      continue
    }
    const [mode, sz] = mark.split(':'),
      size = Number(sz)
    const key = normalize(name)
    const target = writes.some(
      (w) =>
        w === '**' ||
        normalize(w) === key ||
        (w.endsWith('/**') && key.startsWith(normalize(w.slice(0, -2)))),
    )
    const inData = name.includes('/') && dataDirs.has(name.split('/')[0].toLowerCase())
    // Always hash tracked files, source/configuration, and explicitly writable targets.
    progress()
    if (
      !settings.fullHash &&
      !target &&
      !tracked.has(key) &&
      !code.test(name) &&
      (inData || data.test(name))
    ) {
      files[name] = 'meta:' + mark
      stats.metadata++
      stats.metadataBytes += size
      continue
    }
    if (stats.bytes + size > budget)
      throw Error(
        'SCAN_BUDGET: Content hash budget exceeded. Use a clean source workspace or increase workspace.maxHashBytes.',
      )
    const hash = createHash('sha256')
    const fd = fs.openSync(path.join(root, name), 'r')
    try {
      if (stamp(fs.fstatSync(fd, { bigint: true })) !== mark) unstable()
      let count
      while ((count = fs.readSync(fd, buf)) > 0) {
        stats.bytes += count
        if (stats.bytes > budget) unstable()
        hash.update(buf.subarray(0, count))
        progress()
      }
      if (stamp(fs.fstatSync(fd, { bigint: true })) !== mark) unstable()
    } finally {
      fs.closeSync(fd)
    }
    files[name] = mode + ':' + hash.digest('hex')
    stats.hashed++
    progress()
  }
  if (stable) {
    stats.stage = 'stability'
    progress(true)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, settings.quietMs)
    const final = list()
    if (final.size !== initial.size) unstable()
    for (const [name, v] of initial) if (final.get(name) !== v) unstable()
  }
  stats.stage = 'done'
  progress(true)
  parentPort.postMessage({ files })
}
try {
  run()
} catch (e) {
  parentPort.postMessage({
    error: ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e.code)
      ? 'WORKSPACE_UNSTABLE: Finish the copy before dispatch.'
      : e.message,
  })
}
