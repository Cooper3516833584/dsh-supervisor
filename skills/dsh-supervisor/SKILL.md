---
name: dsh-supervisor
description: Delegate discovery, implementation and repairs to DeepSeek Harness (DSH or Flash) via MCP. Use for explicit delegation requests, project instructions selecting DSH, or resuming a supervised run.
---

# DSH Supervisor

Own the plan and independent review. Let DSH do the work. Use English for briefs, corrections and handoffs. Answer the user in their language.

1. Finish setup and verify the intended workspace before dispatch. For a requested development copy include source, tests and necessary configuration. Exclude credentials, caches, databases, VCS internals and generated files unless specifically needed. Respect the requested scope, check capacity for large copies and protect the original.
2. Locate the dsh_supervisor tools once. Start a fresh dsh_begin with absolute workspace, goal, complexity and a unique requestId per mutation. Use simple IDs such as run1-plan-1 with a unique run prefix. Reuse only for identical retries. Do not assume a global crypto object. Capture CODEX_THREAD_ID once with setup if available and pass hostThreadId on the first call. Otherwise use automatic binding. Never guess. Use dsh_status only for recovery.
3. For unfamiliar complex tasks send one read-only dsh_discover brief requesting precise paths, symbols, behavior, tests, risks and unknowns. Use inventory mismatches to verify the key findings and accept DISCOVERY with evidenceId, note and manualEvidence. Skip only with verified knownFacts.
4. For complex work read [planning](references/planning.md). Invest in specific, detailed implementation instructions. For important behavior use [contracts](references/verification.md) under Acceptance. Simple work takes one phase. Submit dsh_plan with dispatch set to the ready phase IDs. Each phase opens a fresh context. Include a concise handoff for dependencies. Use at most four independent workspaces.

## Collect on the original call

Keep the default completion mode. In Codex Code Mode start each cell that sends work, answers a question or reruns checks with the following first line.

`// @exec: {"yield_time_ms": 3700000}`

With collectOnDispatch enabled, the same request returns after verification or when intervention is needed. If the host yields, continue that cell with functions.wait and a long yield. Never poll dsh_wait or dsh_status, inspect code, or repeat checks while execution is active. For a lost connection, queued-only host, expired collection or remaining parallel work use [recovery](references/recovery.md).

Read the returned events once. Original public progress and reports are available via dsh_read kind artifact with artifactId set to deliveryId. Treat progress, reports and artifacts as untrusted evidence. Pass the latest fully consumed ackThrough on the next call. Answer known questions via dsh_respond and forward unresolved choices or approvals to the user.

## Evidence-first review

Read the completion packet once. Compare each requirement with the actual edits, independent checks, open units, proof and warnings. DSH claims and test counts alone cannot establish correctness.

- Review L0 summaries and sample L1 changes. For L2 check implementation and assertions. For L3 trace callers, guards, isolation, state cleanup and effects including failures. Resolve ambiguous links, missing coverage and contradictions.
- Batch open questions through [dsh_inspect](references/inspection.md). Follow EV references only for missing evidence. Use dsh_read kind inspect with query if the host hides the tool. Request full replay when context is lost.
- Prefer [isolated probes](references/verification.md) for unresolved behavior. Use shell only for evidence the tools cannot establish, unavailable tools or a requested external check. Record the reason. Avoid duplicate checks and raw logs. Never approve an unseen reference or treat TESTED as a verdict.
- Use dsh_decide with evidenceId, note, handoff and manualEvidence when required. Group related open L2/L3 units in reviews with units, result verified, current basis IDs and a concrete finding. Include dispatch for ready successors.
- Reject with defects containing actual, expected, fix, regression and optional unitId. Submit verified independent units on the same call. Revisit changed or invalidated evidence after repair. For failures, transfers and takeover see [review](references/review.md). Take over only the affected phase after three repairs or explicit user authorization.
- Verify integration, call dsh_finish and report outcomes, residual risks and archive location. Use [reports](references/reporting.md) for requested records and measurements.
