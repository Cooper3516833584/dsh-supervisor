// Only infer operands from the failing expression or explicit runner output.
export function failureDetail(raw) {
  const text = raw
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
  const rows = text.split(/\r?\n/),
    marker = rows.findLastIndex((s) => /^\s*>\s+/.test(s))
  const marked = marker < 0 ? '' : rows[marker].replace(/^\s*>\s+/, '')
  const errors = rows
    .filter((x) => /^E\s+/.test(x))
    .map((x) => x.replace(/^E\s+/, ''))
    .join('\n')
  const info = errors || text
  const exception = info.match(/\b[\w.]*(?:Exception|Error)\b/)?.[0]
  const location = [...text.matchAll(/[\w./\\-]+\.(?:py|[jt]sx?|go):\d+/g)].at(-1)?.[0]
  const failing = info.match(/^(?:AssertionError:\s*)?assert\s+([^\n]+)/m)?.[1]
  const assertion = marked || (failing && 'assert ' + failing)
  const expr = errors ? failing : marker < 0 && /^assert [^\n]+$/.test(text) ? failing : null
  const match = expr?.match(/^(.+?)\s+(not in|is not|is|in|==|!=|>=|<=|>|<)\s+(.+)$/)
  const explicitExpected = info.match(/(?:^|\b)expected:\s*([^\n]+)/i)?.[1]
  const explicitActual = info.match(/(?:received|actual):\s*([^\n]+)/i)?.[1]
  const contains = match?.[2]?.endsWith('in')
  const expected = explicitExpected ?? (match ? (contains ? match[1] : match[3]) : null)
  const actual = explicitActual ?? (match ? (contains ? match[3] : match[1]) : null)
  const reason = info.match(
    /(?:Expected .+? (?:called|awaited)[^\n]*|DID NOT RAISE[^\n]*|fixture [^\n]* not found)/i,
  )?.[0]
  return {
    assertion,
    operator: match?.[2],
    expected,
    actual,
    location,
    exception,
    reason,
    confidence: expected != null && actual != null ? 'reported' : assertion ? 'expression' : 'unknown',
  }
}
