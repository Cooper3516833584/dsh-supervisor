import { need } from '../dsh/util.mjs'
const dotted = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/
export function compileCases(v) {
  if (
    !['callback_cases', 'effect_assertion', 'configuration_matrix', 'state_transition'].includes(v?.kind)
  )
    return v
  const target = v.entry || v.target
  need(
    typeof target === 'string' && dotted.test(target) && target.includes('.'),
    'Supply a Python module.function or module.Class.method',
  )
  const rows = v.cases || [{}]
  need(Array.isArray(rows) && rows.length, 'Supply cases')
  const cases = rows.map((c) => {
    const x = { ...v, ...c }
    const counts = x.expectCalls || {}
    need(
      Object.entries(counts).every(
        ([name, count]) => dotted.test(name) && Number.isSafeInteger(count) && count >= 0,
      ),
      'Specify observed call counts',
    )
    need(
      (x.observe || []).every((k) => Object.hasOwn(counts, k)),
      'Each observed sink requires an expected count',
    )
    need(
      Object.keys(counts).length ||
        Object.hasOwn(x, 'expected') ||
        Object.keys(x.expectState || {}).length,
      'Specify expected, expectState or expectCalls',
    )
    if (v.kind === 'state_transition')
      need(Object.keys(x.expectState || {}).length, 'Supply expectState')
    if (v.kind === 'effect_assertion') need(Object.keys(counts).length, 'Supply expected effect counts')
    need(Array.isArray(x.args || []) && Array.isArray(x.constructorArgs || []), 'Use argument arrays')
    return {
      setup: x.setup,
      constructorArgs: x.constructorArgs,
      kwargs: x.kwargs,
      args: x.args,
      expected: x.expected,
      expectCalls: counts,
      expectState: x.expectState,
    }
  })
  const payload = JSON.stringify({ target, cases })
  const source = [
    'import asyncio,importlib,inspect,json,contextlib,unittest.mock as mock',
    'data=json.loads(' + JSON.stringify(payload) + ')',
    'parts=data["target"].split(".")',
    'try: module=importlib.import_module(".".join(parts[:-1])); cls=None',
    'except ModuleNotFoundError as ex:',
    ' if len(parts)<3 or ex.name!=".".join(parts[:-1]): raise',
    ' module=importlib.import_module(".".join(parts[:-2])); cls=getattr(module,parts[-2])',
    'def owner(obj,path):',
    ' names=path.split(".")',
    ' for k in names[:-1]: obj=getattr(obj,k)',
    ' return obj,names[-1]',
    'def equal(actual,want):',
    ' if type(actual)!=type(want) or actual!=want: raise AssertionError((actual,want))',
    'for c in data["cases"]:',
    ' obj=cls(*c.get("constructorArgs",[])) if cls else module',
    ' with contextlib.ExitStack() as stack:',
    '  for key,val in c.get("setup",{}).items(): stack.enter_context(mock.patch.object(*owner(obj,key),val))',
    '  sinks={key:stack.enter_context(mock.patch.object(*owner(obj,key))) for key in c["expectCalls"]}',
    '  result=getattr(obj,parts[-1])(*c.get("args",[]),**c.get("kwargs",{}))',
    '  if inspect.isawaitable(result): result=asyncio.run(result)',
    '  if "expected" in c: equal(result,c["expected"])',
    '  for key,want in c["expectCalls"].items(): equal(sinks[key].call_count,want)',
    '  for key,want in c.get("expectState",{}).items(): equal(getattr(*owner(obj,key)),want)',
  ].join('\n')
  return {
    kind: 'python',
    source,
    label: v.kind,
    regression: v.regression,
    timeoutSec: v.timeoutSec,
    reuse: v.reuse,
  }
}
export function gapPlan(review, a) {
  const matches = review.units.filter(
    (u) => u.behavior?.gaps.some((g) => g.id === a.gap) && (!a.contract || u.contract === a.contract),
  )
  need(
    matches.length && new Set(matches.map((x) => x.contract)).size === 1,
    'Provide a current gap and disambiguate by contract',
  )
  const u = matches[0],
    gap = u.behavior.gaps.find((g) => g.id === a.gap)
  if (!a.verification)
    return {
      state: 'ASSERTION_REQUIRED',
      gap,
      contract: u.contract,
      unit: u.id,
      needed:
        'Provide trusted verification with entry, args and expected result, effect counts or state, or custom verification code.',
    }
  return { ...a, action: 'probe', contract: u.contract }
}
