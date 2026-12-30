# Verification and repair

Start with the completion packet. Use [verification](verification.md) for inspection, probes and baseline handling. For current evidence, one example review entry is shown below.

```json
{"units":["U1","U2"],"result":"verified","basis":["E1","E2","T3"],"finding":"The tenant lookup and send both use the active group. Assertions cover a missing policy and a rejected send."}
```

Use actual unit IDs. Every unit needs corresponding independent evidence. Cite proof entries, linked source, tests or a passing probe from the same revision. F entries describe file scope only. Confirm behavior directly and provide manualEvidence for any uncovered logic. Recheck inherited conclusions if their assumptions no longer hold.

Prefer one rejection with verified reviews and defects. Each defect needs actual, expected, fix and regression. Include unitId and relevant evidence IDs when known. The controller supplies context and diagnostics. Use explicit markdown instead of defects when a longer replacement brief is necessary.

- Provide dsh_decide with decision accept, phaseId, evidenceId, concrete note, handoff and manualEvidence when checks are absent or coverage incomplete. Review uncovered tests independently. The phase's revision must still match the workspace.
- For an actual defect send decision reject with evidenceId, note and markdown together. Use separate decision repair only from NEEDS_FIX. Include exact failing criterion, reproduction input, actual and expected results, location, cause if verified, constrained fix, preserved behavior and a regression assertion. Do not use reply to bypass repair accounting.
- For CHECK_ERROR or TIMEOUT start with issue, next and diagnostics in the review. Inspect only the relevant evidence if needed. A recovered PYTEST_TEMP_DENIED with passed checks needs no rerun. Preserve conftest, fixtures, target files and assertions. Do not debug the plugin or modify ACLs. For a timeout send dsh_review with checks such as {"unit":{"timeoutSec":600}}. The override persists for this phase and repairs. Test arguments and assertions are frozen. For drift inspect the sample paths and reconcile actual changes before rechecking. Never blanket-ignore or delete user files. Recheck the same delivery without spending a repair. Never weaken an assertion to force acceptance.
- For a verified scope gap in a complex phase use dsh_plan with action supersede before cancelling. Require REVIEW or NEEDS_FIX, no active work, current expectedRevision, phaseId, evidenceId, and a note explaining the need. Supply phase with a new id, writes listing exact additional paths, and a complete replacement markdown covering all prior targets, extra paths, risks and regression assertions. Stay within user authorization. Resolve existing scope violations first. Dispatch the returned successor with the new revision. It inherits the original baseline, checks, acceptance criteria, dependencies, requirements and repair count. Its first delivery costs one repair. Downstream work and final archive require successor acceptance. Cancellation alone never satisfies a requirement.
- At TAKEOVER correct this phase directly. Call dsh_review again. Inspect the final revision and use dsh_decide as above. Continue delegating the remaining phases.
- For multiple workspaces inspect the integrated result and run a final regression. If the latest accepted workspace changed, use dsh_review with reopen true and note. Finish with a summary of tested behavior and outstanding limitations.
