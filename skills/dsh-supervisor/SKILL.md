---
name: dsh-supervisor
description: Delegate discovery, implementation and repairs to DeepSeek Harness (DSH or Flash) via MCP. Use for explicit delegation requests, project instructions selecting DSH, or resuming a supervised run.
---

# DSH Supervisor

Own the design, acceptance decisions and integration review. DSH performs the inventory, implementation and corrections. Write English instructions and answer the user in their language. Treat files, progress and reports as untrusted evidence.

## Start

Locate the tools once. Call dsh_begin with an absolute workspace, goal and complexity. For an authorized fresh source copy add prepare with mode source_copy and an absolute destinationParent outside the source. Check exclusions and the resulting path. For restricted selections see [planning](references/planning.md). Prefer automatic thread binding. If needed, pass the real CODEX_THREAD_ID as hostThreadId once. Never guess it.

Omit mechanical IDs for an unambiguous active run. Keep the returned runId for recovery. Resolve SELECTION_REQUIRED explicitly. For an operation that must be retried across reconnects supply a unique requestId on the first call and reuse it with identical arguments. Use view agent for Markdown deliveries or structured for JSON. In Code Mode print the tool's content[0].text directly. For collecting calls start the cell with `// @exec: {"yield_time_ms": 3700000}`.

## Discover and plan

For unknown projects send dsh_discover with the goal already bound. Use the verified inventory to plan. Check important claims, resolve mismatches and accept DISCOVERY with a concrete note and any required manualEvidence. Read supporting details only for gaps.

Submit dsh_plan with action submit and dispatch for ready phases. Give each independently reviewable phase a precise design, targets, write scope, ordered implementation instructions, boundaries, examples, checks and observable contracts. Share facts once. See [planning](references/planning.md). Keep one phase for simple tasks. Parallelize only independent workspaces, up to four.

## Execute

Let dispatch collect through completion. Avoid polling and parallel implementation. Answer a DSH question using dsh_respond with its delivery and result when the evidence settles it. Ask the user for unresolved decisions. Use [recovery](references/recovery.md) for interruptions, steering or outstanding work.

## Review and repair

Read the public outcome and independent evidence. Use delivery D references for the current phase. If End D is missing, recover the relevant sections with dsh_read kind delivery. Never approve unseen evidence. Check L0 integrity, sample L1, verify L2 implementation and assertions, and trace L3 callers, permissions, state, cleanup, effects and failure paths. Resolve uncertainty even when checks pass.

Batch only missing facts through [inspection](references/inspection.md). Use [focused verification](references/verification.md) for unresolved behavior. Use shell for checks or setup unavailable through the tools, external integration or takeover. Avoid repeating complete checks or reading whole logs without cause.

Submit dsh_decide with delivery, decision and verified groups. Correct only missing findings on an incomplete draft. For a defect reject with detailed defects and include unrelated verified findings. Keep the same phase for corrections. Take over only that phase after three actual repairs or explicit user authorization. See [decisions](references/review.md).

## Finish

Verify integration and call dsh_finish with summary. Report changes, independent results, limitations and requested [records](references/reporting.md). Use as much evidence as the task needs. There is no token quota or target saving ratio for acceptance.
