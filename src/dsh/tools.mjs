import { scrub } from '../cache.mjs'
const shell = new Set([
  'shell',
  'shell_command',
  'run_shell_command',
  'bash',
  'powershell',
  'pwsh',
  'exec_command',
  'run_command',
  'terminal',
])
export const isShell = (name) => shell.has(String(name).toLowerCase())
export function observe(slot, k, d, id) {
  const { p } = slot
  if (k === 'tool/call') {
    const category = isShell(d.name)
      ? 'shell'
      : /todo|plan/i.test(d.name)
        ? 'planning'
        : /read|open/i.test(d.name)
          ? 'reads'
          : /search|grep|glob|find/i.test(d.name)
            ? 'searches'
            : /patch|edit|write|replace/i.test(d.name)
              ? 'writes'
              : 'other'
    const ops = (p.operations ??= {})
    ops[category] = (ops[category] || 0) + 1
    if (!['writes', 'shell'].includes(category)) return
    let a
    try {
      a = typeof d.arguments === 'string' ? JSON.parse(d.arguments) : d.arguments
    } catch {}
    const cmd = a?.command ?? a?.cmd ?? a?.script
    const paths = [
      a?.file_path,
      a?.path,
      ...String(a?.input || '')
        .matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm)
        .map((x) => x[1]),
    ]
      .filter((x) => typeof x === 'string')
      .map(scrub)
    const record = {
      tool: d.name,
      command: typeof cmd === 'string' ? cmd.trim().match(/^[\w.-]+\b/)?.[0] : undefined,
      step: p.step,
      file: paths[0],
      paths,
      exit: null,
    }
    ;(p.commands ??= []).push(record)
    ;(slot.observed ??= new Map()).set(d.callId, record)
  } else if (k === 'tool/result') {
    const item = slot.observed?.get(id)
    if (!item) return
    slot.observed.delete(id)
    const output =
      d.message?.content
        ?.filter?.((x) => x.type === 'text')
        .map((x) => x.text)
        .join('\n') || ''
    const code = [d, d.result, d.message, d.result?.metadata, d.message?.metadata, d.message?.details]
      .flatMap((x) => [x?.exitCode, x?.exit_code])
      .find(Number.isInteger)
    const status = /^(?:Process exited with code|Exit code:|exit_code:)\s*(-?\d+)\s*$/im.exec(output)
    item.exit = code ?? (status ? Number(status[1]) : null)
    const pass = output.match(/\b(\d+) passed\b/i)
    if (pass) item.passed = Number(pass[1])
    item.error = !!(d.error || d.isError || d.message?.isError || d.result?.isError || item.exit)
    if (item.error) {
      item.issue =
        output.match(/\b(?:\w*(?:Error|Exception)|ENOENT|EACCES|EPERM|ETIMEDOUT)\b/)?.[0] || 'TOOL_ERROR'
      item.repeated = p.commands.filter(
        (v) => v.error && v.tool === item.tool && v.command === item.command,
      ).length
    }
  }
}
