import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { normalize, errorResponse } from './mcp/compatibility.mjs'
import { onCompletion } from './usage.mjs'
import { measurement } from './review/report.mjs'
import { tools } from './tools.js'
import { context, Store, uid, valid } from './storage.js'
import { Engine } from './engine.js'
import { live } from './events.js'
import { fingerprint } from './checks.mjs'

let ctx = context()
function channel() {
  const tokenFile = path.join(ctx.root, 'connection.json')
  const name = 'dsh-supervisor-' + fingerprint(ctx.root).slice(0, 32)
  const endpoint =
    process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name + '.sock')
  return { tokenFile, endpoint }
}
let { tokenFile, endpoint } = channel()
// Some stdio hosts supply the parent thread only to shell tools. Bind once before opening IPC.
function bindHost(id?: string) {
  if (ctx.thread !== 'local') {
    if (id && id !== ctx.thread) throw Error('Thread mismatch. Use a separate MCP instance.')
    return
  }
  if (!id && process.env.DSH_REQUIRE_THREAD !== '1') return
  if (!id || !valid(id) || id === 'local')
    throw Error(
      'Missing host thread. Read CODEX_THREAD_ID once from the host shell. Retry dsh_begin or dsh_status with hostThreadId.',
    )
  if (socket || connecting) throw Error('Thread already bound')
  process.env.DSH_THREAD_ID = id
  ctx = context()
  ;({ tokenFile, endpoint } = channel())
}
const wire = (s: net.Socket, o: any) => {
  if (!s.destroyed) s.write(JSON.stringify(o) + '\n')
}
function worker() {
  const secret = uid(),
    clients = new Set<net.Socket>()
  let engine: Engine,
    idleSince = Date.now()
  const observing = new Set<string>()
  const server = net.createServer((socket) => {
    clients.add(socket)
    const pending = new Map<string, AbortController>()
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clients.delete(socket)
      for (const c of pending.values()) c.abort()
    })
    const lines = createInterface({ input: socket })
    lines.on('error', () => socket.destroy())
    lines.on('line', async (line) => {
      let id
      try {
        const m = JSON.parse(line)
        if (m.secret !== secret) return socket.destroy()
        id = m.id
        if (m.abort) return pending.get(id)?.abort()
        const c = new AbortController()
        pending.set(id, c)
        const value = await engine.handle(m.name, m.args, c.signal)
        if (
          m.name === 'finish' &&
          value?.state === 'DONE' &&
          ctx.config.measurement?.finalizeOnNextOpen !== false
        ) {
          const run = [...engine.runs.values()].find((r) => r.dir === value.archive && r.closed)
          if (run && !run.finalMeasurement && !observing.has(run.id)) {
            observing.add(run.id)
            onCompletion(ctx.thread, async () => {
              if (
                engine.runs.get(run.id) === run &&
                !run.finalMeasurement &&
                !engine.busy &&
                fs.existsSync(run.dir)
              )
                await measurement(engine, run, { scope: 'turn', detail: 'full' })
            })
          }
        }
        wire(socket, { id, value })
      } catch (e: any) {
        wire(socket, { id, error: e.message })
      } finally {
        pending.delete(id)
      }
    })
  })
  server.on('error', () => process.exit(1))
  server.listen(endpoint, () => {
    const store = new Store(ctx.root)
    engine = new Engine(store, ctx)
    fs.writeFileSync(tokenFile, JSON.stringify({ secret, pid: process.pid }), { mode: 0o600 })
    setInterval(() => {
      engine.tick()
      if (clients.size || engine.busy) {
        idleSince = Date.now()
        return
      }
      const active = [...engine.runs.values()].some((r) => engine.phases(r).some(live))
      if (Date.now() - idleSince < (active ? 1800000 : 5000) || engine.sending.size) return
      if (active && engine.slots.size) {
        for (const slot of engine.slots.values())
          engine.fail(slot, Error('Idle host disconnected. Reconcile before resuming.'))
        idleSince = Date.now()
        return
      }
      fs.rmSync(tokenFile, { force: true })
      server.close(async () => {
        await engine.pool.sweep('*')
        store.db.close()
        process.exit(0)
      })
    }, 1000)
  })
}
let socket: net.Socket | undefined, secret: string, connecting: Promise<net.Socket> | undefined
const pending = new Map<string, { resolve: Function; reject: Function }>()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function connect() {
  fs.mkdirSync(ctx.root, { recursive: true, mode: 0o700 })
  let spawned = false
  for (let i = 0; i < 90; i++) {
    let record: any
    try {
      record = JSON.parse(fs.readFileSync(tokenFile, 'utf8'))
    } catch {}
    if (record) {
      const s = await new Promise<net.Socket | undefined>((resolve) => {
        const client = net.createConnection(endpoint)
        client.on('error', () => {
          client.destroy()
          resolve(undefined)
        })
        client.once('connect', () => resolve(client))
      })
      if (s) {
        secret = record.secret
        s.on('close', () => {
          if (socket === s) socket = undefined
          for (const p of pending.values())
            p.reject(Error('Worker disconnected. Check dsh_status before repeating an operation.'))
          pending.clear()
        })
        const lines = createInterface({ input: s })
        lines.on('error', () => s.destroy())
        lines.on('line', (line) => {
          try {
            const m = JSON.parse(line),
              p = pending.get(m.id)
            pending.delete(m.id)
            if (m.error) p?.reject(Error(m.error))
            else p?.resolve(m.value)
          } catch {
            s.destroy()
          }
        })
        return (socket = s)
      }
    }
    if (!spawned) {
      if (process.platform !== 'win32' && record && Number.isInteger(record.pid)) {
        try {
          process.kill(record.pid, 0)
        } catch (e: any) {
          if (e.code === 'ESRCH') fs.rmSync(endpoint, { force: true })
        }
      }
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker'], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      })
      child.unref()
      spawned = true
    }
    await sleep(100)
  }
  throw Error(
    'Cannot reach thread worker. Check Node version, SDK profile, data directory and local IPC permissions.',
  )
}
async function request(name: string, args: any, signal: AbortSignal) {
  const s =
    socket ??
    (await (connecting ??= connect().finally(() => {
      connecting = undefined
    })))
  const id = uid()
  if (signal.aborted) throw Error('Request cancelled')
  const abort = () => wire(s, { secret, id, abort: true })
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await new Promise<any>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      wire(s, { secret, id, name, args })
    })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
async function serve() {
  const server = new Server(
    { name: 'dsh-supervisor', version: '2.11.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ schema, ...def }) => def),
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const def = tools.find((t) => t.name === params.name)
      if (!def) throw Error('Unknown tool')
      const args: any = def.schema.parse(normalize(params.name, params.arguments ?? {}))
      const thread = params._meta?.['codex/threadId'] ?? params._meta?.['codex/thread-id']
      if (typeof thread === 'string' && args.hostThreadId && thread !== args.hostThreadId)
        throw Error('Thread mismatch between host metadata and argument')
      bindHost(typeof thread === 'string' ? thread : args.hostThreadId)
      delete args.hostThreadId
      const response = await request(def.name.slice(4), args, signal)
      return {
        content: [
          { type: 'text', text: typeof response === 'string' ? response : JSON.stringify(response) },
        ],
      }
    } catch (e: any) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(errorResponse(e)) }] }
    }
  })
  server.onclose = () => {
    socket?.destroy()
    process.exit(0)
  }
  await server.connect(new StdioServerTransport())
}
if (process.argv[2] === '--worker') worker()
else if (process.argv[2] === '--probe') {
  const { codexCallback } = await import('./callbacks/callback.mjs')
  console.log(await codexCallback({ threadId: ctx.thread, check: true }))
} else await serve()
