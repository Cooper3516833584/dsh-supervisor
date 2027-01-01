import { workerData, parentPort } from 'node:worker_threads'
import { pythonBatch, symbols, analyze } from '../analysis.mjs'
import { verified } from './index.mjs'
const { fresh, raw, cwd } = workerData
const restricted = []
const entries = Object.create(null),
  diffs = Object.create(null),
  batch = [],
  texts = new Map()
function add(file, text) {
  const id = batch.length
  if (/\.pyi?$/.test(file)) batch.push(text)
  return id
}
for (const [f, mark] of Object.entries(fresh)) {
  try {
    const b = verified(cwd, f, mark).toString()
    texts.set(f, [b, add(f, b)])
  } catch (err) {
    if (err.message === 'Restricted source') restricted.push(f)
    entries[f] = null
  }
}
for (const [f, x] of raw) {
  x.old = add(f, x.a)
  if (!texts.has(f)) x.next = add(f, x.b)
}
const py = pythonBatch(batch)
for (const [file, [text, i]] of texts) entries[file] = symbols(file, text, py[i])
for (const [file, x] of raw) {
  try {
    diffs[file] = analyze(file, x.a, x.b, py[x.old], py[x.next], entries[file])
  } catch {
    diffs[file] = null
  }
}
parentPort.postMessage({ restricted, entries, diffs })
