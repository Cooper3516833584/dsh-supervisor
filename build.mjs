import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
const res = await build({
  entryPoints: ['src/server.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  metafile: true,
  outfile: 'dist/server.js',
  minify: true,
  legalComments: 'eof',
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: '#!/usr/bin/env node\nimport {createRequire} from "node:module";const require=createRequire(import.meta.url);',
  },
})
const analysis = await build({
  entryPoints: ['src/analysis/analysis-worker.mjs'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/analysis-worker.mjs',
  legalComments: 'eof',
  minify: true,
  metafile: true,
  banner: {
    js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
  },
})
Object.assign(res.metafile.inputs, analysis.metafile.inputs)
fs.copyFileSync('src/usage.mjs', 'dist/usage.mjs')
fs.copyFileSync('src/snapshot-worker.mjs', 'dist/snapshot-worker.mjs')
fs.copyFileSync('src/dsh/bridge.mjs', 'dist/bridge.mjs')
fs.chmodSync('dist/server.js', 0o755)
const used = new Map()
for (const file of Object.keys(res.metafile.inputs)) {
  if (!file.includes('node_modules/')) continue
  let dir = path.dirname(file)
  while (dir.includes('node_modules')) {
    const license = fs.readdirSync(dir).find((f) => /^licen[sc]e(?:-MIT)?(\.md|\.txt)?$/i.test(f))
    if (license) {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')))
      used.set(pkg.name + '@' + pkg.version, fs.readFileSync(path.join(dir, license), 'utf8'))
      break
    }
    dir = path.dirname(dir)
  }
}
fs.writeFileSync(
  'dist/DEPENDENCIES.txt',
  [...used]
    .sort()
    .map(([name, t]) => name + '\n' + t)
    .join('\n\n'),
)
