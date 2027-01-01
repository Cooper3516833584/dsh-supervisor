import path from 'node:path'
import fs from 'node:fs'
// Resolve only concrete local modules present in the original tree. Never execute imports.
export function dependencies(root, files, selected) {
  const missing = [],
    posix = path.posix
  for (const f of Object.keys(files)) {
    if (!/\.(?:py|[cm]?[jt]sx?)$/i.test(f)) continue
    const text = fs.readFileSync(path.join(root, f), 'utf8'),
      dir = posix.dirname(f)
    function match(candidates) {
      for (const name of candidates) {
        const target = posix.normalize(name)
        if (target.startsWith('../') || posix.isAbsolute(target) || target.includes(':')) continue
        if (Object.hasOwn(files, target)) return
        let at = root
        try {
          for (const part of target.split('/')) {
            at = path.join(at, part)
            if (fs.lstatSync(at).isSymbolicLink()) throw Error()
          }
          if (!fs.statSync(at).isFile()) continue
        } catch {
          continue
        }
        missing.push({
          file: f,
          target,
          reason: selected ? 'omitted by selection or policy' : 'excluded dependency',
        })
        return
      }
    }
    if (f.endsWith('.py')) {
      for (const m of text.matchAll(/^\s*(?:from\s+([.\w]+)\s+import\s+(\w+)|import\s+([\w.]+))/gm)) {
        const mod = m[1] || m[3],
          rel = mod.match(/^\.+/)?.[0].length || 0
        const sub = mod.slice(rel).replaceAll('.', '/')
        for (const prefix of rel ? [posix.join(dir, '../'.repeat(rel - 1))] : ['', dir]) {
          const base = posix.join(prefix, sub)
          if (sub) match([base + '.py', base + '/__init__.py'])
          if (m[2]) match([base + '/' + m[2] + '.py', base + '/' + m[2] + '/__init__.py'])
        }
      }
    } else
      for (const m of text.matchAll(/(?:from\s*|(?:import|require)\s*\(?\s*)["'](\.\.?\/[^'"]+)["']/g)) {
        const base = posix.join(dir, m[1])
        match([
          base,
          ...['.js', '.mjs', '.ts', '.tsx', '.json', '.jsx', '.cjs'].flatMap((x) => [
            base + x,
            base + '/index' + x,
          ]),
        ])
      }
  }
  return [...new Map(missing.map((x) => [JSON.stringify(x), x])).values()]
}
