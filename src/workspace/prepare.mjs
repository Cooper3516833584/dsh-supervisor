import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { secret } from '../cache.mjs'
import { need } from '../dsh/util.mjs'
import { within, fingerprint } from '../checks.mjs'
const excluded = new Set([
  '.git',
  '.hg',
  '.svn',
  '.venv',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.cache',
  'coverage',
  '.tox',
])
function manifest(root, paths) {
  const files = Object.create(null),
    excludedPaths = []
  const selected = paths?.map((s) => {
    need(
      typeof s === 'string' &&
        s &&
        !s.includes('\\') &&
        !s.includes(':') &&
        !s.startsWith('/') &&
        !s.split('/').some((x) => !x || x === '.' || x === '..'),
      'Use relative copy paths',
    )
    return s
  })
  function walk(dir, base = '') {
    for (const item of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = base + item.name,
        src = path.join(dir, item.name)
      if (
        selected &&
        !selected.some((x) => file === x || file.startsWith(x + '/') || x.startsWith(file + '/'))
      )
        continue
      if (
        item.isSymbolicLink() ||
        excluded.has(item.name) ||
        secret.test(file) ||
        /\.(?:db|sqlite3?|pyc|log|pyo)(?:-wal|-shm)?$/i.test(file)
      ) {
        excludedPaths.push(file)
        continue
      }
      if (item.isDirectory()) {
        walk(src, file + '/')
        continue
      }
      if (!item.isFile()) continue
      const data = fs.readFileSync(src)
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[\w.-]{16,}/.test(data.toString())) {
        excludedPaths.push(file)
        continue
      }
      files[file] = { hash: createHash('sha256').update(data).digest('hex'), size: data.length }
    }
  }
  walk(root)
  if (selected)
    for (const f of selected)
      need(
        Object.keys(files).some((k) => k === f || k.startsWith(f + '/')),
        'Selection excluded or missing ' + f,
      )
  return { files, excludedPaths }
}
export function prepare(a, history) {
  const cfg = a.prepare
  if (!cfg || cfg.mode === 'existing') return
  need(
    ['source_copy', 'specified_copy'].includes(cfg.mode) && !a.workspaces?.length,
    'Use a single source workspace',
  )
  const source = fs.realpathSync(a.workspace)
  need(path.isAbsolute(cfg.destinationParent || ''), 'Use absolute destinationParent')
  const parent = fs.realpathSync(cfg.destinationParent)
  need(
    !within(source, parent) &&
      !within(history, parent) &&
      !within(source, history) &&
      !within(history, source),
    'Use a destination and history outside source',
  )
  const prefix = cfg.namePrefix || 'work'
  need(/^[\p{L}\p{N}_.-]+$/u.test(prefix), 'Invalid copy name')
  const paths = cfg.mode === 'specified_copy' ? cfg.paths : undefined
  if (cfg.mode === 'specified_copy') need(Array.isArray(paths) && paths.length, 'Supply copy paths')
  const { files, excludedPaths } = manifest(source, paths)
  const size = Object.values(files).reduce((s, x) => s + x.size, 0)
  const disk = fs.statfsSync(parent)
  need(
    Object.keys(files).length && disk.bavail * disk.bsize > size,
    'Empty source or insufficient disk space',
  )
  const workspace = path.join(parent, prefix + '-' + randomUUID())
  fs.mkdirSync(workspace)
  for (const [file, mark] of Object.entries(files)) {
    const target = path.join(workspace, file),
      src = path.join(source, file)
    need(fs.realpathSync(src) === src && !fs.lstatSync(src).isSymbolicLink(), 'Source moved during copy')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL)
    need(
      createHash('sha256').update(fs.readFileSync(target)).digest('hex') === mark.hash,
      'Source changed while copying',
    )
  }
  return { source, workspace, paths, files, excludedPaths, size, verify: cfg.verifySource !== false }
}
export function verifySource(copy) {
  if (!copy?.verify) return
  const current = manifest(copy.source, copy.paths)
  need(
    fingerprint(copy.files) === fingerprint(current.files),
    'Original source changed since preparation. Reconcile it before closing.',
  )
  return Object.keys(copy.files).length
}
