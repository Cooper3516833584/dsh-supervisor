// Independent decisions. File names describe a role, contents can override it.
const source = /\.(?:pyi?|[cm]?[jt]sx?|go|rs|java|rb|cs|php|cpp|c|h|vue|svelte|kt|swift|sh|ps1|sql)$/i
const example = /(?:^|[./_-])(?:sample|example|template|dist)(?:\.(?:json|toml|ini|yaml|yml|env))?$/i
const binary = /\.(?:db|sqlite3?|pyc|log|pyo)(?:-wal|-shm)?$/i
const privateFile =
  /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12|jks|kdbx))$/i
const suspect = /(?:credentials?|secrets?|tokens?|password|private[-_]?key)/i
export function sensitiveText(s) {
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[\w.-]{16,}|(?:gh[pousr]_|github_pat_)[\w]{20,}|AKIA[A-Z0-9]{16}/.test(
      s,
    )
  )
    return true
  // Distinguish literal credentials from variable references, fixtures and templates.
  for (const m of s.matchAll(
    /(?:password|api[_-]?key|secret|access[_-]?token|authorization|client[_-]?secret)["']?\s*[:=]\s*(?:["']([^"'\r\n]+)["']|([\w+/=-]+)\s*(?:$|#))/gim,
  )) {
    const val = m[1] || m[2]
    if (/^(?:\$\{|<|example|dummy|replace|your[_-]|placeholder|test[-_]|fake[-_]|mock[-_])/.test(val))
      continue
    if (val.length >= 16 && /[a-z]/.test(val) && /[\dA-Z+/=]/.test(val) && new Set(val).size >= 8)
      return true
  }
  return false
}
export function policy(file, text) {
  const template = example.test(file)
  // Synthetic word-only test fixtures can be copied. Keep possible key material out of model-facing evidence.
  const fixture = /(?:^|[./_])(?:test|tests|spec|__tests__)(?:[./_]|$)/i.test(file) && source.test(file)
  const candidate =
    fixture && text
      ? text.replace(
          /\bsk-(?:[a-z]+-)+(?:dummy|fake|test|placeholder|example|sample|secret)(?:-[a-z]+)*(?=["'])/g,
          'fixture',
        )
      : text
  const restricted =
    binary.test(file) ||
    (privateFile.test(file) && !/^(.+\/)?\.env\.(?:sample|example|template|dist)$/i.test(file)) ||
    (suspect.test(file) && !source.test(file) && !template) ||
    (candidate !== undefined && sensitiveText(candidate))
  const role = restricted
    ? 'restricted'
    : template
      ? 'template'
      : source.test(file)
        ? 'source'
        : 'resource'
  return {
    role,
    copy: !restricted,
    index:
      !restricted &&
      /\.(?:pyi?|[cm]?[jt]sx?|mdx?|json|ya?ml)(?:\.(?:example|sample|template))?$/i.test(file),
    read: !restricted,
    snapshot: !restricted,
  }
}
