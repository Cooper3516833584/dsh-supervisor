# Short decisions

Prefer verified groups such as {"units":["U1"],"finding":"The isolated lookup returned zero and defaulted null."}. Omit evidence to link inspected implementation and test evidence or current matching probes. Include source in that same group for scoped manual verification, for example "src/options.js:18". Give a specific finding about the observed behavior. Each gap needs a scoped finding or a passing probe targeting that gap. Confirm the absence of every forbidden effect independently. A metadata index alone is insufficient.

Explicit IDs remain available. On REVIEW_INCOMPLETE, invalid lists rejected IDs and their owners. The bundle field points to the unit itself. Preserve the draft, decision and delivery. Submit only corrected groups. Unknown or stale evidence cannot pass. Check ignoredEvidence for redundant cross-unit child references.

When authorized extra files are necessary, use dsh_plan with action supersede, the current delivery, inherit set to the predecessor phase ID, exact additionalTargets, remainingWork instructions and optional preserve unit IDs. The successor inherits the original brief, scope, checks and repair count. Verify the added scope before dispatch.

Use the current D reference. Send verified groups with a concise finding and evidence for every listed unit. For example, after independently checking a contract probe, send {"delivery":"D9","decision":"accept","verified":[{"units":["U1"],"evidence":["P1"],"finding":"The isolated check preserved zero and defaulted null."}]}. Substitute real references. Supply manualEvidence for uncovered scope. A critical unit needs targeted evidence, linked inspected implementation and executed tests, or a scoped manual record such as {"units":["U1"],"source":"src/options.js:18","finding":"Null is handled before returning the validated numeric value."} inside manual. A global note cannot clear multiple critical units.

Review the retained list. A new evidence revision invalidates the draft. On rejection send defects with unit, actual, expected, regression, optional evidence and fix. Include all unaffected verified groups. For a scope-only addition use purpose scope_extension. Keep the original review open if a requirement is unresolved. Explicit client fields are shown below.

# Verification and repair

Start with the completion packet. Use [verification](verification.md) for inspection, probes and baseline handling. For current evidence, one example review entry is shown below.

```json
{"units":["U1","U2"],"result":"verified","basis":["E1","E2","T3"],"finding":"The tenant lookup and send both use the active group. Assertions cover a missing policy and a rejected send."}
```

Use actual unit IDs. Every unit needs corresponding independent evidence. Cite proof entries, linked source, tests or a passing probe from the same revision. F entries describe file scope only. Confirm behavior directly and provide manualEvidence for any uncovered logic. Recheck inherited conclusions if their assumptions no longer hold.

Prefer one rejection with verified reviews and defects. Each defect needs actual, expected, fix and regression. Include unitId and relevant evidence IDs when known. The controller supplies context and diagnostics. Use explicit markdown instead of defects when a longer replacement brief is necessary.

- Provide dsh_decide with decision accept, phaseId, evidenceId, concrete note, handoff and manualEvidence when checks are absent or coverage incomplete. Review uncovered tests independently. The phase's revision must still match the workspace.
- For an actual defect send decision reject with evidenceId, note and markdown together. Use separate decision repair only from NEEDS_FIX. Include exact failing criterion, reproduction input, actual and expected results, location, cause if verified, constrained fix, preserved behavior and a regression assertion. Do not use reply to bypass repair accounting.
- For CHECK_ERROR or TIMEOUT with current partial evidence and reject in allowedActions, send confirmed implementation defects directly for correction. Partial evidence cannot be accepted. For environment issues start with issue, next and diagnostics in the review. Inspect only the relevant evidence if needed. A recovered PYTEST_TEMP_DENIED with passed checks needs no rerun. Preserve conftest, fixtures, target files and assertions. Do not debug the plugin or modify ACLs. For a timeout send dsh_review with checks such as {"unit":{"timeoutSec":600}}. The override persists for this phase and repairs. Test arguments and assertions are frozen. For drift inspect the sample paths and reconcile actual changes before rechecking. Never blanket-ignore or delete user files. Recheck the same delivery without spending a repair. Never weaken an assertion to force acceptance.
- For a verified scope gap in a complex phase use dsh_plan with action supersede before cancelling. Require REVIEW or NEEDS_FIX, no active work, current expectedRevision, phaseId, evidenceId, and a note explaining the need. Supply phase with a new id, writes listing exact additional paths, and a complete replacement markdown covering all prior targets, extra paths, risks and regression assertions. Stay within user authorization. Resolve existing scope violations first. Dispatch the returned successor with the new revision. It inherits the original baseline, checks, acceptance criteria, dependencies, requirements and repair count. Its first delivery costs one repair unless purpose is scope_extension on a green, scope-clean REVIEW phase. Downstream work and final archive require successor acceptance. Cancellation alone never satisfies a requirement.
- At TAKEOVER correct this phase directly. Call dsh_review again. Inspect the final revision and use dsh_decide as above. Continue delegating the remaining phases.
- For multiple workspaces inspect the integrated result and run a final regression. If the latest accepted workspace changed, use dsh_review with reopen true and note. Finish with a summary of tested behavior and outstanding limitations.

A rejection accepts verified groups alongside defects. For a scoped manual finding put source directly in the verified group. Example:

~~~json
{"delivery":"D9","decision":"reject","verified":[{"units":["U1"],"evidence":["EV1","T1"],"source":"parser.py:42","finding":"The parser rejects malformed values before any write. Both cases pass."}],"defects":[{"unit":"U2","evidence":["F123"],"actual":"A retry duplicates the write","expected":"One durable write","fix":"Check the idempotency key before committing","regression":"Exercise two identical attempts and assert one write"}]}
~~~

Use actual current IDs, including failureId from failure diagnostics. For a review spanning several interactions, dsh_review action checkpoint saves verified findings without consuming the delivery. Submit remaining findings with the final decision. A checkpoint is local to the current review. After rejection only eligible, unaffected findings survive dependency and verification checks.
