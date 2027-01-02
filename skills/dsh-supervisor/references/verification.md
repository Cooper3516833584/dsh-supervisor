# Short verification actions

Use dsh_review with action verify_gap, a current delivery, gap ID and optionally contract to bind a trusted probe. Without executable verification the result requests an assertion. A natural language expectation alone cannot pass. Use action probe directly for other checks.

For Python use verification with kind callback_cases, configuration_matrix, state_transition or effect_assertion, entry module.function or module.Class.method and cases. Each case supports constructorArgs, setup for existing attributes, args, kwargs, expected, expectState and expectCalls. Sinks are patched on the instance or module during invocation. Constructors run before patching. Use only safe local fixtures. Block network and real dependencies through trusted fakes when applicable.

```json
{"action":"verify_gap","delivery":"D8","gap":"G123","verification":{"kind":"effect_assertion","entry":"service.Dispatcher.emit","cases":[{"setup":{"enabled":false},"args":["sample"],"expectCalls":{"sink.publish":0},"expectState":{"count":0}}]}}
```

Identical successful structured cases on unchanged current evidence can be reused. Set reuse false for nondeterministic checks. The disposable copy provides filesystem separation only. Use trusted custom probes for complex dependency injection.

Pass delivery and optional contract to dsh_review. For Python action function_cases use verification {"target":"options.read_limit","cases":[{"args":[{}],"expected":8},{"args":[{"limit":0}],"expected":0}]}. Only run trusted code. An isolated copy does not sandbox execution. For pytest action selected_tests use verification {"ids":["T1"]} with current T references from one runner. Other actions include failed_cases with verification.failures, changed_tests for changed pytest modules, compare for original failure replay and integration for a full recheck. For a reusable probe set verification.reuse false when rerunning would be inappropriate. Replay never automatically accepts a phase.

# Behavioral verification

## Contracts

For material behavior add a contract under the existing ## Acceptance heading in the English phase brief. Keep the exact targets, behavior and edge cases in one place.

```markdown
### C01 Group isolation [critical]
Targets:
- src/access.py::resolve
- src/dispatch.py::send
Invariants:
- Missing group policy must never select another group's data.
- Check the current policy before the external send.
Scenarios:
- Group A has a draft and B has none. Sending in B produces no message.
- Revoke access during the wait. Resume without sending and clear pending state.
```

Use one bullet per target, invariant or scenario. Prefer an unambiguous relative path with a qualified symbol. A path alone includes the module. Priorities are normal, high and critical. Structured alternatives are phase.verification.contracts or plan.verification.contracts. A plan-wide contract also requires requirement. Do not submit the same ID twice. Static links, inventory matches and tests marked TESTED are clues. Independently confirm the invariant and relevant failure paths.

## Missing evidence

Use dsh_inspect with runId, phaseId, current evidenceId and a mode or queries. Examples follow.

```json
{"queries":[
  {"mode":"review","units":["U1"],"include":["changes","callers","guards","effects","tests","uncertainties"]},
  {"mode":"symbol","symbol":"src/access.py::resolve"},
  {"mode":"source","file":"src/dispatch.py","ranges":[{"start":18,"end":52},{"start":97,"end":109}]},
  {"mode":"search","text":"resolve("}
]}
```

Replace example IDs with current ones. Other modes include contract, flow, callers, callees, effects, tests, delta, failure and diff. For diff use scope phase, attempt or run and pass file for text. For failure provide check for one runner. Evidence is keyed once in data. Pass full true on the outer call when a reference is missing from the host context. Source ranges are inclusive and optional. Direct source inspection remains appropriate for missing analysis, dynamic dispatch, unclear coverage, security boundaries, complex state, conflicting results or user-requested deep review.

## Independent probes

When evidence cannot settle a behavior, use dsh_review with action probe, requestId, runId, phaseId, current evidenceId, optional contract and verification. Choose a trusted, focused check. Examples follow.

```json
{"kind":"python","source":"from src.access import resolve\nassert resolve('B', {}) is None"}
{"kind":"node","source":"require('node:assert/strict').equal(require('./format.js')(null), '')"}
{"kind":"pytest","cases":["tests/test_access.py::test_no_cross_group_fallback"],"regression":true}
```

A probe copies available hashed files into a disposable directory. It runs local code with host privileges. It is not a security sandbox. Passing reproducible probes cited in reviews rerun on a new delivery. Inspect replayedProbes and cite the fresh P ID. Use reuse false on a one-off probe or verification.reuseVerifiedProbes false at begin to disable this. Never submit a probe with external effects or credentials. Keep probes hermetic and stub external effects. Installed dependencies, links, secrets or missing source can make reconstruction impossible. With regression true, verify the assertion fails on original source and passes on the delivery. Selected pytest files come from the current revision for both executions. Check the actual cause of failure. A failed probe blocks acceptance for that revision. Resolve the cause and repeat the verification.

## Baseline failures

Use format pytest and trusted argv. Adaptive comparison attempts to rerun failed cases with unchanged test files in a reconstruction of the original workspace. A focused or always baseline runs the specified check before work. Select the relevant cases in its argv. Use verification.baseline.mode on begin or baselineMode on the check. Other modes are on_failure and off. To request a baseline retry use dsh_review action baseline with current evidenceId. Do not create temporary pytest directories in the workspace.

A reproduced unchanged failure still needs explicit acknowledgement. Supply acknowledgedBaselineFailures with the exact current BF IDs and manualEvidence explaining scope, reproduction and remaining risk. Disclose it in the final answer. Never use this exception for a user requirement to pass all tests. Set verification.requireAllPassed true in that case. New or changed failures, missing cases, inconclusive replay and runner problems require resolution.

## Failure selectors

Use dsh_review action probe with the current evidenceId and verification {"kind":"failed_cases","failures":["F..."]} from one pytest check. Use changed_tests for changed Python test files. Explicit pytest cases may use regression true for a before/after check. A probe expecting a green result will block acceptance if the selected case fails. For a pre-existing red case, use action baseline and inspect the BF record instead. Never suppress a failure by changing selection. Recheck after fixing the cause.

Inspect failure for assertion, operator, actual, expected, location and raw diagnostics. A value inferred from operands can be ambiguous. Verify orientation and error identity before classifying a regression. Unknown, changed, missing or newly failing tests require investigation.

A Python probe with signatureError true failed at the probe call site. Correct the invocation using another probe with the same delivery, contract and gap, setting replacesProbe to the failed probe ID and correction to the specific reason. Preserve the target, assertions and surrounding program. Only a successful, independently checked correction can retire that failure. Failed assertions and application exceptions remain blocking. Use a fresh review for other changes.

## Isolated focused checks

Use dsh_review with {"delivery":"D8","action":"focused_tests","verification":{"paths":["tests/test_state.py::test_reload"],"check":"unit"}}. Use current workspace-relative Python test files or node IDs. Omit check when there is only one registered pytest runner. The controller reuses the runner in a disposable workspace. Inspect exceptions and use dsh_read kind artifact with artifactId for raw output. A focused pass supplements the required checks. It cannot by itself resolve unrelated gaps.
