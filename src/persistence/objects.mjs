import { gzipSync, gunzipSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const sha = (b) => createHash('sha256').update(b).digest('hex')
export const compressed = new Set([
  'review',
  'deliveries',
  'manifests',
  'reports',
  'evidence',
  'probes',
  'attempts',
  'baseline',
])
function writeObject(dir, value) {
  const data = Buffer.from(JSON.stringify(value)),
    id = sha(data)
  const file = path.join(dir, id + '.json.gz')
  if (!fs.existsSync(file)) fs.writeFileSync(file, gzipSync(data), { mode: 0o600, flag: 'wx' })
  else if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked artifact')
  return id
}
export function storeObject(dir, kind, value) {
  let obj = value
  if (kind === 'review' && value.units) {
    const pos = new Map(value.relations.map((x, i) => [x, i]))
    const { units, relations, evidence, unknowns, ...rest } = value
    const graph = writeObject(dir, { relations, unknowns })
    const proof = writeObject(dir, evidence)
    const ids = units.map(({ relations, ...u }) =>
      writeObject(dir, { ...u, edgeIds: relations.map((x) => pos.get(x)) }),
    )
    obj = { schema: 'review26', graph, proof, ids, rest }
  }
  return path.join(dir, writeObject(dir, obj) + '.json.gz')
}
export function loadObject(file) {
  const dir = path.dirname(file)
  function read(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid object reference')
    const f = path.join(dir, id + '.json.gz')
    if (fs.lstatSync(f).isSymbolicLink()) throw Error('Linked artifact')
    const data = gunzipSync(fs.readFileSync(f))
    if (sha(data) !== id) throw Error('Artifact integrity check failed')
    return JSON.parse(data.toString())
  }
  const data = read(path.basename(file, '.json.gz'))
  if (data?.schema !== 'review26') return data
  const { relations, unknowns } = read(data.graph)
  const units = data.ids.map((id) => {
    const { edgeIds, ...u } = read(id)
    return { ...u, relations: edgeIds.map((i) => relations[i]) }
  })
  return { ...data.rest, units, relations, unknowns, evidence: read(data.proof) }
}
