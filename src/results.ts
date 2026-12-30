import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { caseInfo } from './diagnostics.mjs'
import fs from 'node:fs'

// Require an actual pytest-managed temp path on the permission error line.
export function pytestTempDenied(text: string) {
  return text
    .split(/\r?\n/)
    .some(
      (line) =>
        /(?:PermissionError|WinError 5\b|Access is denied|\bEACCES\b|\bEPERM\b)/i.test(line) &&
        /[\\/]pytest-of-[^\s\\/'"]+/i.test(line),
    )
}
export function testResults(format: string, output: string, file?: string) {
  let passed = 0,
    skipped = 0,
    failed = 0,
    errors = 0,
    tempErrors = 0
  const failures: string[] = []
  const cases: any[] = []
  const classes = new Set<string>()
  try {
    if (format === 'pytest' || format === 'junit') {
      const xml = file ? fs.readFileSync(file, 'utf8') : output
      if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw Error('Invalid XML')
      const doc = new XMLParser({ ignoreAttributes: false, processEntities: false }).parse(xml)
      function visit(s: any) {
        if (!s) return
        for (const t of [s.testcase || []].flat()) {
          const err = t.error ?? t.failure
          const status = Object.hasOwn(t, 'error')
            ? 'error'
            : Object.hasOwn(t, 'failure')
              ? 'failed'
              : Object.hasOwn(t, 'skipped')
                ? 'skipped'
                : 'passed'
          cases.push(
            caseInfo(
              (t['@_classname'] || '') + '::' + t['@_name'],
              status,
              [err?.['@_message'], err?.['#text'] ?? (typeof err === 'string' ? err : '')]
                .filter(Boolean)
                .join('\n'),
            ),
          )
          if (Object.hasOwn(t, 'skipped')) skipped++
          else if (Object.hasOwn(t, 'error')) {
            errors++
            const msg = t.error?.['@_message']
            if (
              format === 'pytest' &&
              typeof msg === 'string' &&
              /failed on setup/i.test(msg) &&
              pytestTempDenied(msg)
            )
              tempErrors++
          } else if (Object.hasOwn(t, 'failure')) {
            failed++
            failures.push(t['@_classname'] + '::' + t['@_name'])
          } else {
            passed++
            if (format === 'pytest' && typeof t['@_classname'] === 'string')
              classes.add(t['@_classname'])
          }
        }
        for (const x of [s.testsuite || []].flat()) visit(x)
      }
      visit(doc.testsuites || doc)
    } else if (['vitest', 'jest'].includes(format)) {
      const d = JSON.parse(output)
      for (const suite of d.testResults || [])
        for (const t of suite.assertionResults || [])
          cases.push(
            caseInfo(
              suite.name + '::' + t.fullName,
              ['pending', 'todo', 'disabled'].includes(t.status) ? 'skipped' : t.status,
              t.failureMessages?.join('\n'),
            ),
          )
      passed = d.numPassedTests
      failed = d.numFailedTests
      skipped = d.numPendingTests || 0
      if (d.success === false && !failed) errors++
    } else if (format === 'go') {
      for (const l of output.trim().split(/\r?\n/)) {
        const v = JSON.parse(l)
        if (!v.Test) continue
        if (['pass', 'fail', 'skip'].includes(v.Action))
          cases.push(
            caseInfo(
              v.Package + '::' + v.Test,
              v.Action === 'pass' ? 'passed' : v.Action === 'fail' ? 'failed' : 'skipped',
              v.Action === 'fail' ? v.Output : '',
            ),
          )
        if (v.Action === 'pass') passed++
        if (v.Action === 'fail') failed++
        if (v.Action === 'skip') skipped++
      }
    } else if (format === 'node') {
      for (const m of output.matchAll(/^(not ok|ok|✔|✖|﹣)\s+(?:\d+ - )?(.+?)(?: \([\d.]+ms\))?$/gm))
        cases.push(
          caseInfo(
            m[2],
            /SKIP/.test(m[2]) || m[1] === '﹣'
              ? 'skipped'
              : ['ok', '✔'].includes(m[1])
                ? 'passed'
                : 'failed',
          ),
        )
      const read = (name: string) =>
        Number(output.match(new RegExp('^[^\\w]*' + name + '\\s+(\\d+)', 'm'))?.[1] || 0)
      passed = read('pass')
      failed = read('fail')
      skipped = read('skipped')
      errors = read('cancelled')
    } else throw Error('Unsupported format')
    if (![passed, failed, skipped, errors].every((x) => Number.isSafeInteger(x) && x >= 0))
      throw Error('Invalid test count')
    return {
      valid: passed + failed > 0,
      ...(tempErrors && { tempErrors }),
      passed,
      failed,
      skipped,
      errors,
      failures,
      cases,
      ...(classes.size && { classes: [...classes] }),
    }
  } catch {
    return { valid: false, errors: 1, passed: 0, failed: 0, skipped: 0, failures: [] }
  }
}
