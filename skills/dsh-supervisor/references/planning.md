# Plan from evidence

For discovery, request file and symbol locations, present behavior, callers, data contracts, configuration, tests, command lines, dependencies, risks, unresolved questions and a suggested decomposition. Ask for evidence separated from conjecture. Require a read-only inventory. Group related observations under relative paths. Aim for 6–10 bullets for a focused change. Expand only for material dependencies or risks. Do not request routine updates for a short inventory. Do not draft implementation phases until discovery is accepted.

Call dsh_plan with action submit, runId, requestId, dispatch ["S1"] and a plan like the following. Omit dispatch only when staging the plan separately. The example uses one phase. Every requirement needs an owner. For large plans use create_draft with the requirements, checks and empty phases, then put_phase with one phase per request and commit. Validate without dispatch via validate. Revisions can replace only unsent phases. Preserve submitted order, check definitions and requirement IDs.

```json
{
  "requirements": [{"id":"R1","text":"Trim whitespace before lookup"}],
  "checks": {"unit":{"argv":["python","-m","pytest","tests/test_keys.py"],"format":"pytest"}},
  "phases": [{
    "id":"S1","after":[],"lane":"core","requirements":["R1"],
    "writes":["src/keys.py","tests/test_keys.py"],
    "targets":["src/keys.py","tests/test_keys.py"],
    "checks":["unit"],
    "acceptance":["A padded key resolves exactly once; empty keys remain invalid."],
    "markdown":"Replace with the full English implementation brief below."
  }]
}
```

## Implementation brief example

Use these exact level-two headings and at least one level-three milestone. Tailor the facts and scope to verified project evidence. Include all targets literally. For simple work use a single concise brief with location, steps, examples, boundaries and checks.

```markdown
## Goal
R1. Normalize ASCII and Unicode whitespace at the key lookup boundary. Preserve response types and existing invalid-key errors.

## Facts
src/keys.py defines lookup(raw: str, store: Store). It currently validates raw and calls store.get(raw) once. The HTTP layer maps InvalidKey to 400. tests/test_keys.py uses a spy store. Confirm these facts before changing either file.

## Steps
### M1 Normalize once
In lookup, after the existing type guard assign key = raw.strip(). Validate key with the existing validator. Feed only that key to store.get. Keep the return annotation and exception mapping. Avoid duplicate store calls. Report the implemented boundary.
### M2 Add regressions
Parameterize the existing spy tests for the cases below. Verify exact arguments and call count. Inspect the assertions and report any uncertainty.

## Boundaries
Do not change internal spaces, letter case, null handling, storage or HTTP routes. Keep the validator shared. Ask if the actual signature differs materially.

## Examples
"  A b " resolves "A b" once. "   " raises InvalidKey with zero store calls. "A" and "a" remain distinct.

## Tests
The supervisor runs python -m pytest tests/test_keys.py after handoff. Include preconditions, action and expected assertion for each case. Report which checks are pending.

## Acceptance
All new and pre-existing cases pass. List changes, verified behavior, gaps and handoff. Stop here.
```

Use trusted argv checks only. Prefer python -m pytest with format pytest. The runner sets private basetemp and selects 120 seconds for a single test file, 300 for multiple test files or 600 for a full suite. Set timeoutSec explicitly for unusual workloads. Specify manual with an independent verification procedure when no runner exists. Checks run after DSH finishes. Only selfChecks are included as commands in the worker prompt. Prefer a single independent pytest run. If a worker self-check is required, also register selfChecks as a top-level map of names to argv objects and reference the names in the phase selfChecks array. Preserve user-required commands. On sandbox temporary-directory denial, hand off immediately with no permission changes or fixture bypasses. Use writes [] for read-only and exact paths or dir/** for edits. Scope checking is retrospective. Use external isolation where needed. Declare other absolute workspaces at begin. Use different lane and cwd per independent workspace, shared resources for ports or databases, after for dependencies. For multi-phase work assign integration checks to the final phase. Each phase gets a fresh DSH session. Repeat relevant contracts and file locations in the brief, include dependencies and pass verified handoffs. Never automatically overwrite an original workspace.

## Focused review

Use optional phase risks such as [{"file":"src/keys.py","line":42,"level":3,"reason":"Group fallback must never cross tenants"}]. Declare business-specific high-risk paths explicitly. Use level 2 for important logic and 3 for critical invariants. Where existing failures or regression risk justify a preflight, select stable relevant pytest checks with baseline "pytest" or "auto". Both run the selected check on the current untouched source and compare individual results later. Avoid broad baselines on trivial changes. Keep the required final suite intact.

For unstarted phases change only the necessary fields with dsh_plan patch_phase and phaseId, patch_check and checkId, or append_phase. Include expectedRevision and the phase or check object. Patches merge top-level fields. Preserve dispatched work and checks.
