import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

export const scripts = path.dirname(fileURLToPath(import.meta.url))
export const win = process.platform === 'win32'
export function need(condition, message) {
  if (!condition) throw Error(message)
}
export const read = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
export const json = (file) => JSON.parse(read(file))
export function save(file, data) {
  const temp = file + '.' + randomUUID()
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  fs.renameSync(temp, file)
}
export function listen(handler) {
  return new Promise((resolve, reject) => {
    const key = 'dsh-' + randomUUID()
    const address = win ? '\\\\.\\pipe\\' + key : path.join(os.tmpdir(), key)
    const server = net.createServer((socket) => {
      socket.on('error', () => socket.destroy())
      handler(socket)
    })
    server.once('error', reject)
    server.listen(address, () => resolve({ server, address }))
  })
}
export const send = (socket, obj) => socket.write(JSON.stringify(obj) + '\n')
export function lines(stream, onFrame, onError) {
  const input = createInterface({ input: stream, crlfDelay: Infinity })
  input.on('error', onError)
  input.on('line', (line) => {
    try {
      onFrame(JSON.parse(line))
    } catch (e) {
      onError(e)
    }
  })
}
export function launch(args, options, sync = false) {
  const bundled = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd',
  )
  const exe = process.env.DSH_BIN || (win && fs.existsSync(bundled) ? bundled : win ? 'dsh.cmd' : 'dsh')
  const run = sync ? spawnSync : spawn
  if (!win || !/\.(cmd|bat)$/i.test(exe)) return run(exe, args, options)
  // Only trusted launcher paths and fixed flags. Task text travels over stdin.
  const parts = [exe, ...args].map((s) => {
    need(!/["%\r\n!]/.test(s), 'Unsupported CMD path')
    return '"' + s + '"'
  })
  return run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + parts.join(' ') + '"'], {
    ...options,
    windowsVerbatimArguments: true,
    windowsHide: true,
  })
}
export function deadline(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(label + ' timeout')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
// Follow the desktop model route without accessing the credential store.
function provider() {
  if (process.env.DSH_PROVIDER) return process.env.DSH_PROVIDER
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const patch = path.join(home, 'profiles/desktop/cordis.patch.yml')
  if (fs.existsSync(patch)) {
    const section = read(patch)
      .split(/^- /m)
      .find((s) => /^id:\s*agent-default-model\s*$/m.test(s))
    const route = section?.match(/^\s*provider:\s*(deepseek-account|deepseek-official)\s*$/m)
    if (route) return route[1]
  }
  return 'deepseek-official'
}

export function routing() {
  const parsed = process.env.DSH_CONFIG ? json(path.resolve(process.env.DSH_CONFIG)) : {}
  const config = { ...(parsed.dsh || parsed) }
  if (['auto', 'custom'].includes(config.provider)) delete config.provider
  const baseURL = process.env.DSH_BASE_URL || config.baseURL
  const model = process.env.DSH_MODEL || config.model || 'deepseek-flash'
  const api = process.env.DSH_API || config.api || (baseURL ? 'openai-completions' : 'native')
  const providerId =
    process.env.DSH_PROVIDER ||
    config.provider ||
    (baseURL ? (api === 'deepseek-messages' ? 'deepseek-official' : 'supervisor-custom') : provider())
  const patches = []
  need(
    typeof model === 'string' &&
      model.trim() &&
      typeof providerId === 'string' &&
      /^[A-Za-z0-9_.-]+$/.test(providerId),
    'Invalid provider/model',
  )
  if (!baseURL) {
    need(api === 'native', 'Custom API requires baseURL')
  } else {
    const url = new URL(baseURL)
    need(
      !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
      'Use an HTTPS endpoint or local server, without embedded credentials',
    )
    const apiKeyEnv = process.env.DSH_API_KEY_ENV || config.apiKeyEnv || 'DSH_CUSTOM_API_KEY'
    need(/^[a-zA-Z_]\w*$/.test(apiKeyEnv), 'apiKeyEnv takes a variable name')
    const settings = { baseURL, apiKeyEnv, models: [{ id: model }] }
    if (api === 'deepseek-messages') {
      need(providerId === 'deepseek-official', 'DeepSeek Messages requires the API key provider')
      patches.push({ id: 'llm-deepseek', config: settings })
    } else {
      need(
        !['deepseek-account', 'deepseek-official', '__proto__', 'constructor', 'prototype'].includes(
          providerId,
        ),
        'Custom provider must use a separate name',
      )
      need(
        [
          'openai-completions',
          'openai-responses',
          'anthropic-messages',
          'google-generative-ai',
        ].includes(api),
        'Unsupported protocol',
      )
      patches.push({ id: 'llm-pi-ai', config: { providers: { [providerId]: { ...settings, api } } } })
    }
  }
  const credentialFile = config.windowsCredentialFile
  if (credentialFile) {
    need(
      win &&
        baseURL &&
        path.isAbsolute(credentialFile) &&
        api === 'openai-completions' &&
        !process.env.DSH_SUPERVISOR_PATCH &&
        /^DSH_[A-Z0-9_]+_API_KEY$/.test(config.apiKeyEnv) &&
        !process.env.DSH_API_KEY_ENV &&
        !process.env.DSH_BASE_URL &&
        !process.env.DSH_PROVIDER,
      'Protected route requires a pinned Windows connection without credential or endpoint overrides',
    )
  }
  return {
    provider: providerId,
    model,
    api,
    baseURL,
    patches,
    credentialFile,
    credentialEnv: credentialFile ? config.apiKeyEnv : undefined,
  }
}

// Only the SDK child receives this value. No shell interpolation, argv secret or disk plaintext.
export function unlock(route) {
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = [
    "$ErrorActionPreference='Stop'",
    '$s=ConvertTo-SecureString ([IO.File]::ReadAllText($env:DSH_CREDENTIAL_PATH))',
    "[Console]::Write(([Net.NetworkCredential]::new('', $s)).Password)",
  ].join(';')
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      PSModulePath: path.join(path.dirname(exe), 'Modules'),
      DSH_CREDENTIAL_PATH: route.credentialFile,
    },
  })
  let secret
  try {
    if (result.status === 0) secret = JSON.parse(result.stdout)
  } catch {}
  need(
    secret?.endpoint === route.baseURL && typeof secret.key === 'string' && secret.key.length > 0,
    'Protected credential unavailable or endpoint mismatch',
  )
  return secret.key
}
