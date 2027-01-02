## Review boundaries

Keep tightly coupled edits in ordered steps under one integrated acceptance gate. Give each step concrete instructions, dependencies and observable outcomes. A step object may supply checks (named independent commands run at handoff) and selfChecks (named worker commands to run before continuing). Register commands in the corresponding plan tables. Reserve separate phases for independent changes or decisions needed before the next step.

Contract targets support relative file patterns using *, ? and ** or a directory ending in /. Match against the workspace snapshot. Declare intended new paths in writes. Patterns grant no write permission. Prefer exact path::symbol for sensitive paths. Name forbiddenEffects by endpoint, with independent negative tests for each effect. Include configuration, docs and other required deliverables in the plan and complete them before acceptance.

# Structured planning

For an unfamiliar project set startDiscovery true on dsh_begin. Check important claims with dsh_inspect. Use dsh_read with {"kind":"facts","delivery":"D4","ids":["F2"],"include":["sources","relations"]} when needed. Check unresolved references. Never confirm superseded, stale or conflicting facts. In dsh_plan submit add {"discoveryReview":{"delivery":"D4","confirmed":["F2"],"finding":"The observed loader and actual exported signature agree.","resolution":"Explain any unknowns or conflicts and how they were resolved."}}. Include only independently verified IDs. Reference them in phase.facts. The resolution field is optional for clean discovery. Omit discoveryReview if already accepted separately.

Before planning, use dsh_control with action reconcile_preparation and the discovery delivery for missing files from a verified copy. Unproven changes and changed originals block recovery. Check the supplemental inventory before proceeding.

A phase.verification.contracts entry may include requirements, subjects, contexts, entryPoints, identityResolvers, expectedEffects and forbiddenEffects as arrays of strings and examples as an array. Give exact file::symbol references where available. Describe defaults, prohibited effects and alternate paths as appropriate.

For a requested source copy pass prepare {"mode":"source_copy","destinationParent":"/absolute/existing/parent","namePrefix":"work"} to dsh_begin. For a selected subtree use specified_copy and paths such as ["src","tests","package.json"]. Verify required inputs, inspect the exclusions manifest by artifact ID, and work only in the returned workspace. The copier excludes common credentials, databases, links, dependency and cache directories. Explicitly select trusted paths for a project with other sensitive data. Never use a copy without user authorization.

For a unique run send a single dsh_plan call. Adapt the following design to the verified architecture. Supply precise steps including interfaces, data flow, transition order, adverse inputs, concurrency, recovery, observable effects, tests and invariants wherever relevant. Pass only verified fact IDs. Values in interfaces, constraints, examples, compatibility, failureBehavior, boundaries and tests are strings. A check key references independent verification. Keep worker self-checks distinct.

```json
{
 "action":"submit","dispatch":["S1"],
 "plan":{
  "requirements":[{"id":"R","text":"Preserve explicit numeric zero when applying defaults."}],
  "context":{"facts":[{"id":"F","text":"readLimit uses a truthiness fallback."}],"interfaces":["readLimit(options) returns a number."],"constraints":["Keep the public export."]},
  "checks":{"unit":{"argv":["node","--test","test/options.test.js"],"format":"node"}},
  "phases":[{
   "id":"S1","title":"Correct the fallback in readLimit","facts":["F"],"requirements":["R"],
   "targets":["src/options.js","test/options.test.js"],"writes":["src/options.js","test/options.test.js"],
   "steps":["Add cases for absent, null, zero and positive values using the public export.","In readLimit default only nullish values to 8. Preserve validation before returning. Do not mutate options."],
   "examples":["{} gives 8","{limit:0} gives 0","{limit:3} gives 3"],
   "checks":["unit"],"acceptance":["All numeric inputs keep their value."],
   "verification":{"contracts":[{"id":"C1","priority":"high","title":"Fallback","targets":["src/options.js::readLimit"],"invariants":["Zero is a valid limit."]}]}
  }]
 }
}
```

Use the full Markdown form below when it expresses the design more precisely. IDs and explicit revisions remain available to structured clients.

# Plan from evidence

For discovery, request file and symbol locations, present behavior, callers, data contracts, configuration, tests, command lines, dependencies, risks, unresolved questions and a suggested decomposition. Ask for evidence separated from conjecture. Require a read-only inventory. Group related observations under relative paths. Cite paths and qualified symbols for each material finding. Do not request routine updates for a short inventory. Do not draft implementation phases until discovery is accepted.

Call dsh_plan with action submit, dispatch ["S1"] and a plan like the following. Omit dispatch only when staging the plan separately. The example uses one phase. Every requirement needs an owner. For large plans use create_draft with the requirements, checks and empty phases, then put_phase with one phase per request and commit. Validate without dispatch via validate. Revisions can replace only unsent phases. Preserve submitted order, check definitions and requirement IDs.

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

Use [verification](verification.md) to define critical invariants in Acceptance, include failure scenarios and choose the baseline policy. Declare additional phase risks such as [{"file":"src/keys.py","line":42,"level":3,"reason":"Group fallback must never cross tenants"}]. Use level 2 for important logic and 3 for critical invariants. Keep all user-required tests intact. Prefer adaptive replay unless a preflight baseline is warranted.

For unstarted phases change only the necessary fields with dsh_plan patch_phase and phaseId, patch_check and checkId, or append_phase. Include expectedRevision and the phase or check object. Patches merge top-level fields. Preserve dispatched work and checks.

## Plan by behavior

Ask discovery for entry points, permissions, isolation keys, configuration precedence, side effects, tests, modification targets, known risks and unknowns. Prefer repository-relative paths with exact symbols. Mark guesses explicitly. Avoid source dumps. Verify unresolved references material to the plan.

Separate changes that have independent acceptance criteria. Keep one invariant and all of its callers together when a partial change would break behavior. Specify files, symbols, signatures, data flow, error paths, negative examples and expected assertions. Carry explicit dependencies across phases. Run the affected tests per phase and the necessary integration checks at the end. Do not repeat the entire suite when the evidence already establishes the same result on the same snapshot.

For a plain command use argv and omit format or use exit_code. For pytest use a conventional invocation such as ["python","-B","-m","pytest","-q","tests"]. Check preflight warnings. For custom selection choose an explicit baseline before dispatch. Preserve the original command through repairs.

## Effect contracts

Keep explicit invariants for every contract. Identify alternate callers, identity resolvers and observable endpoints. Use concrete endpoint names in expectedEffects or forbiddenEffects when known. For prose requirements add effectBindings such as [{"requirement":"No writes while inactive","endpoints":["store.put","audit.append"]}]. Copy the corresponding requirement exactly. Each endpoint requires its own evidence. Leave unknown endpoints unresolved for inspection.
