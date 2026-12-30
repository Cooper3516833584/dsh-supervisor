// Session-scoped plugin loaded by the SDK. stdout belongs to JSON-RPC.
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
export const name = 'dsh-supervisor-bridge'
export const inject = ['agents', 'tools']
export function apply(ctx) {
  const {
    DSH_SUPERVISOR_SOCKET: address,
    DSH_SUPERVISOR_SESSION: initial,
    DSH_SUPERVISOR_TOKEN: token,
  } = process.env
  let sid = initial,
    lease = process.env.DSH_SUPERVISOR_LEASE
  if (!address || !sid || !token) throw Error('Missing supervisor channel')
  const socket = net.createConnection(address)
  const send = (obj) => {
    if (!socket.destroyed) socket.write(JSON.stringify(obj) + '\n')
  }
  socket.on('error', () => socket.destroy())
  ctx.effect(() => () => socket.destroy())
  let turn = null
  ctx.on('session/event', (session, e) => {
    if (session.id !== sid) return
    if (e.type === 'turn/start') turn = e.data.turn
    if (e.type === 'turn/end') turn = null
  })
  const props = Object.fromEntries(
    ['milestone', 'completed', 'current', 'next', 'issue'].map((k) => [k, { type: 'string' }]),
  )
  ctx.tools.register({
    name: 'supervisor_progress',
    host: 'independent',
    description:
      'Publish a short factual status at a milestone. Give completed work, current action, next action and any issue in English. Continue working after acknowledgement. Use ask_user_question for blocking decisions.',
    parameters: {
      type: 'object',
      properties: props,
      required: ['milestone', 'completed', 'next'],
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute(args, exec) {
      if (!exec.agent || exec.agent.session.id !== sid || turn == null) throw Error('Inactive session')
      if (!args.completed || !args.milestone) throw Error('Missing milestone or completed work')
      // The parent observes the SDK tool/result event. No duplicate side channel.
      return 'Status received. Continue.'
    },
  })
  socket.once('connect', () => send({ token, progressTool: true }))
  createInterface({ input: socket }).on('line', (line) => {
    let req
    try {
      req = JSON.parse(line)
      if (req.sid !== sid || req.lease !== lease) throw Error('STALE_LEASE')
      const agent = ctx.agents.get(sid)
      if (req.op === 'bind') {
        if (turn != null || agent?.status === 'running' || !req.next || !req.nextLease)
          throw Error('BUSY')
        sid = req.next
        lease = req.nextLease
        process.env.DSH_SUPERVISOR_SESSION = sid
        send({ id: req.id, bound: sid, lease })
        return
      }
      if (!agent || turn == null || agent.status !== 'running' || turn !== req.turn)
        throw Error('STALE_TURN')
      if (req.op === 'steer' && req.text?.trim()) {
        const id = randomUUID()
        agent.steer({
          role: 'user',
          source: { kind: 'user' },
          id,
          content: [{ type: 'text', text: req.text }],
        })
        send({ id: req.id, messageId: id })
      } else if (req.op === 'cancel') {
        agent.cancel({ kind: 'user' })
        send({ id: req.id, stopping: true })
      } else throw Error('Invalid operation')
    } catch (e) {
      send({ id: req?.id, error: e.message })
    }
  })
}
