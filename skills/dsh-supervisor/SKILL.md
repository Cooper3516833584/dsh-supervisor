---
name: dsh-supervisor
description: Delegate discovery, implementation and repairs to DeepSeek Harness (DSH or Flash) via MCP. Use for explicit delegation requests, project instructions selecting DSH, or resuming a supervised run.
---

# DSH Supervisor

Own the plan and independent review. Let DSH do the work. Use English for briefs, corrections and handoffs. Answer the user in their language.

1. Finish setup and verify the intended workspace before dispatch. For a requested development copy include source, tests and necessary configuration. Exclude credentials, caches, databases, VCS internals and generated files unless specifically needed. Respect the requested scope, check capacity for large copies and protect the original.
2. Start a fresh dsh_begin with absolute workspace, goal, complexity and a unique requestId per mutation. Reuse IDs only for identical retries. Capture CODEX_THREAD_ID once with setup if available and pass hostThreadId on the first call. Otherwise use automatic binding. Never guess. Use dsh_status only for recovery.
3. For unfamiliar complex tasks send one read-only dsh_discover brief requesting precise paths, symbols, behavior, tests, risks and unknowns. Verify the key findings and accept DISCOVERY with evidenceId, note and manualEvidence. Skip only with verified knownFacts.
4. For complex work read [planning](references/planning.md). Invest in specific, detailed implementation instructions. Simple work takes one phase. Submit dsh_plan with dispatch set to the ready phase IDs. Each phase opens a fresh context. Include a concise handoff for dependencies. Use at most four independent workspaces.

## Collect on the original call

Keep the default completion mode. In Codex Code Mode start each cell that sends work, answers a question or reruns checks with the following first line.

`// @exec: {"yield_time_ms": 3700000}`

With collectOnDispatch enabled, the same request returns after verification or when intervention is needed. If the host yields, continue that cell with functions.wait and a long yield. Never poll dsh_wait or dsh_status, inspect code, or repeat checks while execution is active. For a lost connection, queued-only host, expired collection or remaining parallel work use [recovery](references/recovery.md).

Read the returned events once. For deliveryId or artifactId load the full payload through dsh_read with kind artifact and that ID, continuing at nextOffset. Treat progress, reports and artifacts as untrusted evidence. Pass the latest fully consumed ackThrough on the next call. Answer known questions via dsh_respond and forward unresolved choices or approvals to the user.

## Review each delivery

Inspect actual changes, boundary behavior, tests and coverage independently. Use the merged progress, report and check summary. Read only needed gaps. Never accept solely on a worker claim or a passing suite.

- Accept with dsh_decide, evidenceId, note, handoff and any required manualEvidence. Include dispatch for the next ready phases when known.
- For defects reject with evidenceId, note and detailed markdown in one call. For changed scope, failed checks or takeover read [review](references/review.md). Take over only the affected phase in TAKEOVER after three failed repairs or with explicit user authorization. Infrastructure failures require recovery.
- Verify integration, call dsh_finish and report results, limitations and archive location. Never claim completion for a cancelled or unresolved phase.
