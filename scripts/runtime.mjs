import path from 'node:path'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { routing, deadline, launch, lines, listen, need, scripts, send } from './util.mjs'

export class Dsh {
  constructor(dir, cwd, sid, handle, route = routing()) {
    Object.assign(this, { dir, cwd, sid, handle, route })
    this.pending = new Map()
    this.questions = new Map()
    this.seq = 0
    this.err = ''
  }
  fail(error) {
    if (this.dead) return
    this.dead = true
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
    this.questions.clear()
    if (!this.closing) this.handle('disconnect', error.message)
  }
  async open(resume = false, record) {
    const token = randomUUID()
    let connected
    const ready = new Promise(resolve => { connected = resolve })
    const { server, address } = await listen(socket => {
      lines(socket, obj => {
        if (socket !== this.bridge) {
          if (obj.token !== token || this.bridge) return socket.destroy()
          this.bridge = socket
          socket.once('close', () => this.fail(Error('Bridge closed')))
          connected()
        } else if ('reasoning' in obj) this.handle('reasoning', obj)
        else this.settle(obj.id, obj, obj.error)
      }, () => socket.destroy())
    })
    this.server = server
    const patch = path.join(this.dir, 'bridge-' + this.sid + '.yml')
    const entries = [{ id: 'supervisor-bridge', name: path.join(scripts, 'bridge.mjs').replaceAll('\\', '/') }]
    const args = ['--profile','sdk','--patch',patch]
    fs.writeFileSync(patch, JSON.stringify([...this.route.patches, { insert: entries }]))
    const env = { ...process.env, DSH_SUPERVISOR_SESSION: this.sid,
      DSH_SUPERVISOR_SOCKET: address, DSH_SUPERVISOR_TOKEN: token }
    // Route changes use our explicit patch, not an inherited destination for an account credential.
    delete env.DEEPSEEK_BASE_URL
    if (env.DSH_SUPERVISOR_PATCH) args.push('--patch', path.resolve(env.DSH_SUPERVISOR_PATCH))
    const proc = this.proc = launch(args, { cwd: this.cwd, env, windowsHide: true })
    this.exited = new Promise(resolve => proc.once('close', code => {
      this.fail(Error('dsh exited ' + code + ' ' + this.err))
      resolve()
    }))
    proc.stderr.on('data', data => { this.err = (this.err + data).slice(-1200) })
    proc.once('error', e => this.fail(e))
    proc.stdin.on('error', e => this.fail(e))
    lines(proc.stdout, f => this.frame(f), e => this.fail(e))
    const init = this.rpc('initialize', {
      cwd: this.cwd, provider: this.route.provider,
      model: this.route.model, approvalRequests: true,
      capabilities: { userQuestions: true }
    })
    await deadline(Promise.all([init, ready]), 45000, 'dsh startup/bridge')
    if (record) await this.control('record',{file:record})
    if (resume) {
      await deadline(this.rpc('session/resume', { sessionId: this.sid }), 30000, 'Resume')
      const result = await this.rpc('session/working-directory/get', { sessionId: this.sid })
      need(fs.realpathSync(result.cwd) === fs.realpathSync(this.cwd), 'Resume directory mismatch')
    }
  }
  settle(id, result, error) {
    const waiter = this.pending.get(id)
    if (!waiter) return
    this.pending.delete(id)
    if (error) waiter.reject(Error(error.message || String(error)))
    else waiter.resolve(result)
  }
  frame({ id, method, params, result, error }) {
    if (!method) return this.settle(id, result, error)
    if (id != null) {
      if (!['user-question/ask','approval/request'].includes(method))
        return send(this.proc.stdin, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported' } })
      const key = params.requestId || randomUUID()
      this.questions.set(key, { id, key, method, params })
      this.handle('request', key)
      return
    }
    if (method === 'user-question.cancelled') {
      this.questions.delete(params.requestId)
      this.handle('cancelled', params.requestId)
    }
    if (params?.sessionId === this.sid && method === 'session.event') this.handle('event', params.event)
  }
  answer(key, result) {
    const req = this.questions.get(key)
    need(req && !this.dead, 'Request expired')
    if (req.method === 'approval/request') {
      need(['allowed-once','rejected','cancelled'].includes(result.outcome), 'Invalid approval')
    } else if (result.cancelled !== true) {
      const answers = result.answers
      need(Array.isArray(answers) && answers.length === req.params.questions.length, 'Answer every question')
      for (const q of req.params.questions) {
        const a = answers.find(x => x.id === q.id)
        need(a && Array.isArray(a.selected) && (a.custom == null || typeof a.custom === 'string')
          && (q.multiSelect || a.selected.length <= 1)
          && (a.selected.length || a.custom?.trim())
          && a.selected.every(s => q.options?.some(o => o.label === s)), 'Check label/custom for ' + q.id)
      }
    }
    send(this.proc.stdin, { jsonrpc: '2.0', id: req.id, result })
    this.questions.delete(key)
    this.handle('answered', key)
  }
  request(stream, body) {
    return new Promise((resolve, reject) => {
      need(!this.dead && stream?.writable, 'Disconnected')
      const id = ++this.seq
      this.pending.set(id, { resolve, reject })
      send(stream, { ...body, id })
    })
  }
  rpc(method, params) { return this.request(this.proc.stdin, { jsonrpc: '2.0', method, params }) }
  control(op, args = {}) { return deadline(this.request(this.bridge, { op, ...args }), 8000, op) }
  async prompt(text, receipt) {
    const result = await deadline(this.rpc('session/prompt', { sessionId: this.sid,
      contentBlocks: [{ type: 'text', text }] }), 30000, 'Enqueue')
    receipt(result.messageId)
    await this.wait()
  }
  async wait() {
    await this.rpc('session/wait', { sessionId: this.sid })
    const {writeError} = await this.control('flush')
    if (writeError) this.handle('writeError',writeError)
  }
  async close() {
    this.closing = true
    if (!this.dead && this.proc) await deadline(this.rpc('shutdown', {}), 8000, 'Shutdown').catch(() => {})
    this.proc?.stdin.end()
    this.bridge?.destroy()
    this.server?.close()
    if (this.exited) await deadline(this.exited, 10000, 'dsh exit')
  }
}
