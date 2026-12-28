// Runs inside dsh. SDK stdout is reserved for JSON-RPC.
import net from 'node:net'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

export const name = 'dsh-supervisor-bridge'
export const inject = ['agents']

export function apply(ctx) {
  const { DSH_SUPERVISOR_SOCKET: address, DSH_SUPERVISOR_SESSION: sid,
    DSH_SUPERVISOR_TOKEN: token } = process.env
  if (!address || !sid || !token) throw Error('Missing supervisor channel')
  const socket = net.createConnection(address)
  const send = obj => { if (!socket.destroyed) socket.write(JSON.stringify(obj) + '\n') }
  socket.on('error', () => socket.destroy())
  socket.once('connect', () => send({ token }))
  ctx.effect(() => () => socket.destroy())
  let fd, attempt, hasText = false, writeError
  function finish() {
    if (fd !== undefined) {
      try { fs.fsyncSync(fd) } catch(e) { writeError = e.code }
      finally { fs.closeSync(fd); fd = undefined }
    }
  }
  ctx.effect(() => finish)
  let turn = null
  ctx.on('session/event', (session, e) => {
    if (session.id !== sid) return
    if (e.type === 'turn/start') turn = e.data.turn
    if (e.type === 'turn/end') turn = null
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent.session.id !== sid || agent !== ctx.agents.get(sid)) return
    if (frame.type !== 'chunk' || frame.chunk.type !== 'reasoning-delta' || !frame.chunk.text) return
    // Append at the source before notification, even if the supervisor has disconnected.
    const text = (hasText && attempt !== frame.attemptId ? '\n' : '') + frame.chunk.text
    if (fd !== undefined) {
      try { fs.writeFileSync(fd,text) } catch(e) { writeError = e.code }
    }
    attempt = frame.attemptId
    hasText = true
    send({ reasoning:text, turn, attempt, writeError })
  })
  createInterface({ input: socket }).on('line', line => {
    let req
    try {
      req = JSON.parse(line)
      if (req.op === 'record') {
        finish()
        const stat = fs.lstatSync(req.file)
        if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected private regular file')
        fd = fs.openSync(req.file, 'a')
        hasText = stat.size > 0
        attempt = writeError = undefined
        return send({ id:req.id, ok:true })
      }
      if (req.op === 'flush') {
        finish()
        return send({ id:req.id, ok:true, writeError })
      }
      const agent = ctx.agents.get(sid)
      if (!agent || turn == null || agent.status !== 'running' || turn !== req.turn)
        throw Error('STALE_TURN')
      if (req.op === 'steer' && req.text?.trim()) {
        const id = randomUUID()
        agent.steer({ role: 'user', source: { kind: 'user' }, id,
          content: [{ type: 'text', text: req.text }] })
        send({ id: req.id, messageId: id })
      } else if (req.op === 'cancel') {
        agent.cancel({ kind: 'user' })
        send({ id: req.id, stopping: true })
      } else throw Error('Invalid operation')
    } catch (error) { send({ id: req?.id, error: error.message }) }
  })
}
