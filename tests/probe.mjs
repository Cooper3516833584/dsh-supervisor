import { codexCallback } from '../src/callbacks/callback.mjs'
const threadId = process.env.CODEX_THREAD_ID
if (!threadId) throw Error('Missing thread ID')
const info = await codexCallback({ threadId, check: true })
console.log('Verified host thread:', info.thread_id === threadId, info.status?.type)
