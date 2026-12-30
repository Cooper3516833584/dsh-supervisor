import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { once } from 'node:events'
import { codexCallback } from '../src/callbacks/callback.mjs'
test('local app-server transport reads the correct thread and uses tool output', async (t) => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(ws, 'listening')
  t.after(() => ws.close())
  const endpoint = 'ws://127.0.0.1:' + ws.address().port
  let sent = 0
  ws.on('connection', (s) =>
    s.on('message', (bytes) => {
      const { id, method, params } = JSON.parse(bytes)
      if (method === 'initialized') return
      let result = {}
      if (method === 'thread/read') result = { thread: { id: 'fixture', status: 'idle' } }
      if (method === 'turn/start') {
        assert.deepEqual(params.input, [])
        assert.equal(params.threadId, 'fixture')
        assert.equal(JSON.parse(params.toolOutput.output).eventId, 'test1')
        sent++
        result = { turn: { id: 'fake-turn', status: 'inProgress' } }
      }
      s.send(JSON.stringify({ id, result }))
    }),
  )
  await assert.rejects(codexCallback({ threadId: 'wrong', endpoint, check: true }))
  assert.equal(
    (await codexCallback({ threadId: 'fixture', endpoint, check: true })).thread_id,
    'fixture',
  )
  assert.equal(
    (await codexCallback({ threadId: 'fixture', endpoint, output: { eventId: 'test1' } })).turn_id,
    'fake-turn',
  )
  assert.equal(sent, 1)
})
