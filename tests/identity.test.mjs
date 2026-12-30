import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'

test('new stdio clients explicitly bind the right thread, reject cross-thread reuse and restore history', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mcp-id-'))
  const env = { ...process.env, DSH_REQUIRE_THREAD: '1', DSH_HISTORY_DIR: path.join(root, 'data') }
  for (const k of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'DSH_THREAD_ID', 'DSH_CONFIG']) delete env[k]
  const workspace = path.join(root, 'work')
  fs.mkdirSync(workspace)
  let runId
  for (const id of ['first', 'second', 'first']) {
    const c = new Client({ name: 'fixture', version: '1' })
    const t = new StdioClientTransport({
      command: process.execPath,
      args: [process.env.DSH_TEST_SERVER || path.resolve('dist/server.js')],
      cwd: workspace,
      env,
    })
    await c.connect(t)
    try {
      const status = (hostThreadId) => c.callTool({ name: 'dsh_status', arguments: { hostThreadId } })
      assert((await status()).isError)
      const info = JSON.parse((await status(id)).content[0].text)
      assert.equal(info.thread, id)
      assert((await status('wrong')).isError)
      if (!runId) {
        const a = await c.callTool({
          name: 'dsh_begin',
          arguments: {
            requestId: randomUUID(),
            goal: 'Only initialize this isolated run',
            complexity: 'simple',
            workspace,
          },
        })
        runId = JSON.parse(a.content[0].text).runId
        assert(runId)
      } else
        assert.equal(
          info.runs.some((x) => x.id === runId),
          id === 'first',
        )
    } finally {
      await c.close()
    }
  }
})

test('stdio metadata binds once and rejects conflicting explicit IDs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-auto-'))
  const env = { ...process.env, DSH_REQUIRE_THREAD: '1', DSH_HISTORY_DIR: root }
  for (const k of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'DSH_THREAD_ID', 'DSH_CONFIG']) delete env[k]
  const c = new Client({ name: 'meta', version: '1' })
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [process.env.DSH_TEST_SERVER || path.resolve('dist/server.js')],
      cwd: root,
      env,
    }),
  )
  try {
    const status = (id, hostThreadId) =>
      c.callTool({ name: 'dsh_status', arguments: { hostThreadId }, _meta: { 'codex/threadId': id } })
    assert.equal(JSON.parse((await status('threadA')).content[0].text).thread, 'threadA')
    assert((await status('threadB')).isError)
    assert((await status('threadA', 'threadB')).isError)
  } finally {
    await c.close()
  }
})
