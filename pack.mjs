// Build a local marketplace without installing anything in the user's home.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.dirname(fileURLToPath(import.meta.url))
if (!process.argv[2]) throw Error('Supply a new marketplace output directory.')
const dest = path.resolve(process.argv[2])
if (fs.existsSync(dest)) throw Error('Use a new directory.')
const plugin = path.join(dest, 'plugins', 'dsh-supervisor')
fs.mkdirSync(plugin, { recursive: true })
for (const f of [
  '.mcp.json',
  '.codex-plugin',
  'dist',
  'bench',
  'skills',
  'THIRD_PARTY_NOTICES.md',
  'README.md',
  'package.json',
]) {
  fs.cpSync(path.join(root, f), path.join(plugin, f), { recursive: true })
}
const cfg = path.join(plugin, '.mcp.json')
const mcp = JSON.parse(fs.readFileSync(cfg))
mcp.mcpServers['dsh-supervisor'].command = process.execPath
fs.writeFileSync(cfg, JSON.stringify(mcp, null, 2))
const meta = path.join(dest, '.agents', 'plugins')
fs.mkdirSync(meta, { recursive: true })
fs.writeFileSync(
  path.join(meta, 'marketplace.json'),
  JSON.stringify(
    {
      name: 'dsh-local',
      interface: { displayName: 'DSH local' },
      plugins: [
        {
          name: 'dsh-supervisor',
          source: { source: 'local', path: './plugins/dsh-supervisor' },
          policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
          category: 'Developer tools',
        },
      ],
    },
    null,
    2,
  ),
)
console.log(dest)
