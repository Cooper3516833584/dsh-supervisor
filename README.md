# DSH Supervisor 2.11

A local stdio MCP server and English agent skill. Delegate discovery and implementation to DeepSeek Harness (DSH), supervise public milestones, then independently review each completed phase. The default route is official deepseek-flash. Use a current Node 24 installation (minimum 22.13) and an installed DSH with its SDK profile.

## Targeted repair and acceptance

Reject in-scope defects in one decision. The supervisor attaches selected locations, explicit evidence and diagnostics once. Correct invalid requests on the same delivery. Additional scope uses supersede with either inherit or a complete phase. Three unsuccessful dispatched repairs trigger phase-level takeover.

Use dsh_inspect review_paths for unresolved behaviors. Review each distinct effect and entry point with current source or isolated probes. Run focused_tests with registered pytest settings in a disposable copy. Full deliveries and artifacts remain available on demand. The connected worker can refresh usage on host completion without a scheduled task.

## Focused acceptance

In agent view dsh_inspect proof_index returns locations, test counts and gaps without loading source into the host. Select sites, cases, roots, gaps or prior for detail. A bundle in proof returns the index by default. Use full true for recursive expansion. Individual source and test IDs remain directly readable. Structured clients keep the earlier behavior.

Verified groups can omit evidence IDs when supported by inspected source, scoped manual findings or current targeted probes. The server checks each unit independently. Test-only changes expose changed inputs for renewed review. Section and unit receipts support selective recovery. Use dsh_finish deliverables to require specific files in the accepted workspace snapshot.

## Short workflow

Start with dsh_begin and the absolute workspace, goal and complexity. Keep the returned runId and taskId. Set startDiscovery true for combined preparation and discovery. Submit an explicit discoveryReview with the structured plan. In a unique active context dsh_discover can take an empty object. Use the delivery reference printed with the report, for example D6, to inspect and decide. The current phase, evidence and revision are resolved within the bound thread. Ambiguous targets require explicit selection. A successful consuming action acknowledges only its own delivery. Reads and incomplete reviews leave it pending.

Use dsh_plan with action submit and dispatch. A phase accepts detailed Markdown or a structured design compiled with shared facts. Read [planning](skills/dsh-supervisor/references/planning.md) for an example. Collect the result on the dispatch call. Answer questions and resolve issues when they arise. Inspect missing evidence, submit grouped findings and attach corrections to the rejection. Failed checks never automatically grant acceptance. See [review](skills/dsh-supervisor/references/review.md).

A fresh short-form run defaults to view agent. Use view structured for existing JSON clients. Request IDs affect idempotency only. JSON clients upgrading from 2.8 must explicitly set view structured at begin. View full on a delivery includes the complete archived public record and review. To recover from host truncation use dsh_read with kind delivery, delivery, view agent and section. The plugin imposes no character, token, line or query quota on evidence delivery. Runner timeouts, concurrency, local storage and analysis safeguards remain independent.

Use prepare with mode source_copy or specified_copy and an absolute destinationParent to create a verified working copy when requested. The manifest includes selected file hashes and exclusions. The original selected set is checked again before closing. Automatic exports use reporting.exportDirectory and a unique Markdown file outside all workspaces and history. Set verification.recordTestProgress false to disable the optional pytest journal. Use dsh_usage with scope turn after the host turn ends. Public Code Mode characters are overlapping activity measurements, separate from token counters. No benchmark-specific thresholds or savings promises are used.

## New in 2.9

- Current agent deliveries include actionable gaps and a source index. Read proof by unit, file or ID. Unambiguous relocated statements keep transport references independently of acceptance checks. Full records remain available.
- Save verified groups on rejection or checkpoint the current review. Correct supported Python probe invocation errors without discarding unrelated checks. See [verification](skills/dsh-supervisor/references/verification.md).
- Codex guidance uses long collection calls. Host telemetry separates empty waits and interrupted turns, including the first response after resumption. Usage refresh runs on demand.
- The host test exercises explicit JSON clients and default agent delivery with a request ID, section recovery, checkpointing and probe correction.

## New in 2.8

- Copy checks use separate source and credential rules, hashes and a local import preflight. The scanner is heuristic. Review sensitive material and use explicit paths for mixed workspaces. A partial selection reports omitted local dependencies without expanding the authorization. Recovery can restore missing, provably identical files before planning.
- Discovery extracts planning facts from public updates and the final response. Use [planning](skills/dsh-supervisor/references/planning.md) to reference them without repeating the inventory.
- Unchanged evidence travels by reference in the live agent view. Every pending decision stays visible. Recover missing semantic sections with [inspection](skills/dsh-supervisor/references/inspection.md). Full public records remain available.
- [Behavior review](skills/dsh-supervisor/references/verification.md) traces candidate effects, alternate entry points, callback registration and inconsistent field access in Python and JS/TS. Static matches are leads. Dynamic registration, external dependencies and business semantics can require independent checks. Explicitly address each flagged unit using scoped manual findings or passing gap probes.
- [Task measurement](skills/dsh-supervisor/references/reporting.md) links attempts by taskId within the bound thread. A containing turn can include other work. Phase attribution is estimated. Missing counters remain unknown. No scheduled task or background watcher is installed.

## Use

The bundled dist directory includes runtime dependencies. Run node /absolute/path/to/dist/server.js as a stdio MCP server. In other agents install skills/dsh-supervisor as a skill and set DSH_THREAD_ID to a stable, unique per-conversation identifier if the host does not supply CODEX_THREAD_ID. Without either identifier generic servers share the local namespace. The Codex package requires an identity and can bind hostThreadId once per stdio client when environment forwarding is absent. The fallback also supports completion collection. Set DSH_HISTORY_DIR to a writable private path outside all workspaces. Do not point multiple identities at the same namespace.

To prepare a local Codex marketplace, run these from the checkout with a **new** output directory outside the checkout. The packer pins the current Node executable in the local copy. Installation is opt-in.

```sh
node pack.mjs /absolute/path/to/dsh-marketplace
codex plugin marketplace add /absolute/path/to/dsh-marketplace
codex plugin add dsh-supervisor@dsh-local
```

Avoid enabling an older standalone skill simultaneously. Start a new chat after installation. Ask to use $dsh-supervisor for a task. The agent sends a read-only discovery brief for unfamiliar complex work, then submits an evidence-based plan. See [planning](skills/dsh-supervisor/references/planning.md) and [review](skills/dsh-supervisor/references/review.md).

## Large workspaces

The worker queues discovery and dispatch before preparation. The Codex package collects the result on the initiating call by default. PREPARING runs the snapshot and checks for a changing file tree before delivering work. Allow the copy to finish before calling the plugin. The stability check detects observed changes within a short interval and cannot prove a paused external copier has exited. Use dsh_status and dsh_wait to recover a disconnected caller and dsh_control to pause a scan. Metadata and hashing run on a dedicated worker thread. A read-only inventory with no checks uses one verification pass. A preparation failure leaves a recoverable run without consuming a repair.

The default policy hashes tracked files, source and configuration files, and declared writes. For untracked media, databases, archives and other non-source data under dataDirs the scanner records size, mode, modification and change times, and file identity. These checks detect common changes but cannot guarantee byte equality. Set workspace.fullHash to true for strict content checks within the scanned tree. The existing exclusions for .git, node_modules, .venv, __pycache__ and .pytest_cache remain. Symbolic links are recorded without traversal. Use a new run when changing policy. Scan limits stop the check and keep acceptance blocked. Large, explicitly tracked assets may need a higher hash budget or a smaller development workspace.

## Independent pytest checks

Use a trusted argv with format pytest. The supervisor probes a fresh directory outside the workspace for each invocation and sets PYTEST_DEBUG_TEMPROOT, TEMP, TMP and TMPDIR only for the check process. A private --basetemp overrides project defaults and supplied temporary paths on every run. Child processes inherit PYTHONDONTWRITEBYTECODE. The default budget is 120 seconds for one Python file, 300 for several and 600 for full discovery. Passing JUnit classes provide module coverage hints. Unexpected file drift blocks review and reports sample paths. A JUnit setup failure confined to permission errors in pytest-of-USER permits one retry using a fresh private basetemp within the original time budget. Explicit basetemp arguments disable retries. The original fixtures, test selection and assertions remain in effect. Both XML reports are retained. Failed assertions, unrelated errors, lost coverage and timeouts block acceptance.

For DSH self-checks the supervisor scans matching public shell results in memory for this diagnostic. It requests immediate handoff. A second matching denial or a 60-second handoff timeout interrupts the phase for reconciliation. No implicit acceptance, privilege changes or repair charges occur. Other environment troubleshooting limits are prompt guidance. The supervisor does not archive raw DSH shell output.

## Settings

Use DSH_CONFIG pointing to trusted JSON. DSH_BIN overrides the DSH executable. DSH_CODEX_BIN overrides the local Codex proxy. DSH_MODEL, DSH_PROVIDER, DSH_BASE_URL, DSH_API and DSH_API_KEY_ENV override route settings. The desktop account or official API key route is selected automatically. Do not put secrets in config, tasks or logs. An endpoint change requires a new run. Restart the worker before changing configuration. The worker uses its initiating process environment.

```json
{
  "dsh": {"model":"deepseek-flash","provider":"auto"},
  "supervision":{"intervalSec":120},
  "workspace":{"maxFiles":200000,"maxHashBytes":536870912,"timeoutSec":60,"quietMs":500,"fullHash":false,"dataDirs":["storage","runtime","logs","download","downloads","cache","tmp"]},
  "notifications":{"mode":"auto"},
  "execution":{"maxParallel":4,"freshRepairAfterModels":60},
  "recovery":{"degradedAfterSec":120,"pauseAfterSec":300,"tempHandoffSec":60}
}
```

For a local Windows OpenAI-compatible route, an optional windowsCredentialFile points to a current-user DPAPI ConvertFrom-SecureString file containing an encrypted JSON object with endpoint and key. Use a dedicated DSH_*_API_KEY variable name. The endpoint must match baseURL exactly. Keep local settings and the encrypted file outside the distribution. The worker launches Windows PowerShell hidden only to decrypt a protected route at SDK startup.

Custom service example using a named credential variable

```json
{"dsh":{"provider":"custom","baseURL":"https://example.org/v1","api":"openai-completions","apiKeyEnv":"DSH_CUSTOM_API_KEY","model":"custom-flash"}}
```

Other adapter names include openai-responses, anthropic-messages, google-generative-ai and deepseek-messages. Compatibility depends on the DSH installation. Custom endpoints use HTTPS or local HTTP. The supervisor never silently reroutes a failed job.

## Lifecycle

Fifteen MCP tools share one on-demand worker per history root and thread. A fresh run has a new ID and new SDK sessions. Up to four lanes per worker use disjoint workspaces and resources. Independent hosts must coordinate shared repositories. Only trusted callers should have access. The worker executes DSH and trusted verification argv under its own OS identity. The write scope is checked after execution and does not sandbox a process. Use isolated worktrees or copies for concurrent edits. No automatic merge, commit, external transmission to unrelated services, system service, scheduled task or window is required.

The Codex package requests CODEX_THREAD_ID forwarding. An MCP host may provide codex/threadId or codex/thread-id in request metadata. A conflicting ID is rejected. Explicit binding remains available. The default completion mode persists public updates locally. The Codex package sets DSH_COLLECT_SEC to 3600 under a 3900-second MCP deadline. The initiating call holds a single event listener until verification finishes, a question or blocker arrives, or the collection deadline expires. No polling or new host turn is needed during ordinary execution. A host may impose a shorter outer deadline. This mechanism relies on an open request. It cannot wake a closed app. Reattach with dsh_wait after a lost response or to collect remaining parallel results. Use the last consumed ackThrough. Each public delivery is archived under deliveryId and can be read in full. Set collect false to queue only. For generic clients set a suitable DSH_COLLECT_SEC below their deadline. Without it the server queues by default. Explicit long_wait keeps legacy streaming. Callback mode requires a compatible, verified app server and thread. A probe only checks identity.

A fresh DSH session starts each phase. Repairs reuse the same session by default. Set execution.freshRepairAfterModels to opt into a fresh session for long repairs. Keep phase briefs self-contained. Submit and dispatch together, accept and dispatch together, or reject with a repair brief. A scope transfer through dsh_plan supersede preserves the baseline, requirements, checks and repair budget. Cancelled phases cannot close a run. See [review](skills/dsh-supervisor/references/review.md).

One worker can survive a disconnected client for up to 30 minutes while active. SQLite and public artifacts survive restart. Host shutdown may stop children sooner. Reconcile uncertain deliveries before resuming. Read metrics for collection counts and separate wait calls. Use dsh_usage to read available host counters.

Progress uses public assistant text and supervisor_progress. The adapter ignores hidden reasoning blocks. A silent model can still finish and be reviewed. The original DSH session follows its own retention policy. No automatic deletion of native history. To attach a v1 archive read-only, set legacyRunDir on dsh_begin to the original run directory in the same host thread and read the returned legacyArtifactId. No live prompt replay.

Independent checks can parse pytest (automatic JUnit file), junit (XML on stdout), node (test summary), go (go test -json), jest and vitest (JSON on stdout). Test collection and coverage hints do not replace inspection. Review changed files, including untracked files, before acceptance. Metrics report worker events and counts, not host quota. See [recovery](skills/dsh-supervisor/references/recovery.md).

## Evidence and review

Define behavioral contracts once under Acceptance or pass structured contracts. A worker thread builds a local index of Python, JavaScript, TypeScript, JSON, YAML and Markdown. The completion packet groups changed files, risks, evidence and tests by behavior. Analysis can miss dynamic calls or misidentify a candidate. A match never certifies correctness. See [contract and verification examples](skills/dsh-supervisor/references/verification.md).

- Inspect open units with dsh_inspect. Batch paths, symbols, effects, control flow, tests and source ranges. Request full true to repeat previously delivered evidence. dsh_read still exposes public artifacts, raw diagnostics and phase, attempt or run diffs. Specify workspace for a multi-workspace run_diff.
- Use dsh_review for focused verification or failure replay. Probes and adaptive pytest baselines use disposable copies with verified inputs. They execute trusted local code and do not isolate network or external effects. Reconstruction errors keep failures unresolved.
- Use grouped reviews in dsh_decide and include verified units even when rejecting another unit. Supply structured defects for repairs. Changes in dependencies, test evidence, contracts and ambiguity can invalidate prior findings. Explicitly acknowledge verified historical failures or require a fully passing suite.
- Delivery has no fixed token or character ceiling. Semantic delivery keeps milestones, warnings, open units, selected source and evidence links. Set delivery.mode to full for expanded evidence and complete public updates. Set delivery.progress or delivery.report to summary or reference for narrower views. Compact progress keeps milestones and warning signals. Read the original using dsh_read kind artifact with the deliveryId as artifactId. Host transport limits are independent. Resource limits on scans and analysis are surfaced as errors or evidence gaps.
- dsh_finish archives report.md, verification.md, issues.md, issue-history.json, changes.json, change-history.json, metrics.json, usage.json and manifest.json. Set language to zh for Chinese headings. Use exportPath on the first finish call. To export afterwards, call finish again with a new requestId, note and absolute exportPath for a new Markdown file outside the workspaces and history.
- dsh_usage distinguishes RUNNING, PROVISIONAL, FINAL and INCOMPLETE. Refresh after the host turn ends. Turn totals may span several runs. Use runWindow for per-run estimates and avoid summing overlapping turns. No resident scheduler is required.

See [targeted inspection](skills/dsh-supervisor/references/inspection.md) for object ranges, evidence expansion and the dsh_read fallback. See [reporting](skills/dsh-supervisor/references/reporting.md) for issue records and measurement scope. Reproducible probes cited in a review rerun on a new delivery unless disabled. Use only trusted, isolated checks. Set verification.reuseVerifiedProbes to false at begin to opt out.

## Host regression

After building, run pnpm test, pnpm test:sdk and pnpm test:host. The last command requires Python and an installed Codex CLI. It starts an isolated Codex home with a loopback Responses fixture. The real client must list and execute all 16 tools including nested dsh_inspect queries, a compatibility read, a probe and a grouped decision. It uses an offline DSH fixture and does not query a hosted model. Set DSH_TEST_SERVER to verify an installed dist/server.js. The optional live SDK test makes paid model calls.

## Local operation and measurements

dsh_usage accepts runId, scope run or turn, and detail summary, phases, tools, models, quota, storage or full. It reads local metadata from the bound Codex thread when available. Use scope turn after completion to include preparation and closing messages. The archive at finish is provisional. Main and guardian counters are separate. Effective tokens equal uncached input plus output. Reasoning is already part of output. Stage attribution uses event times and is approximate. DSH counters come directly from SDK usage events. Null indicates unavailable data. See the [benchmark procedure](bench/README.md) for independent matched pairs. There is no fixed savings guarantee.

The SDK pool keeps at most two idle processes per worker for up to 180 seconds, 20 leases or one hour. Sessions are separate across phases. Reuse is confined to the same run, canonical workspace, route and compatible configuration. Set pool.enabled to false for cold starts. A failed bind is discarded before enqueue. Uncertain prompts are never automatically replayed.

dsh_storage supports stats, preview_cleanup, cleanup and pin. Provide requestId on mutation, runId for pin, and pinned false to unpin. Cache stats and limits apply to the current thread. Only registered cache files in closed unpinned runs are eligible. Default retention is 30 days for compressed source objects and seven days for XML. Diffs are computed on demand. Raw pytest temporary directories are removed immediately when possible. Set storage.auto to false to disable lifecycle cleanup. There is no scheduled job or native session deletion. Plans, public reports, acceptance evidence and bindings remain available.

In DSH_CONFIG use storage.maxCacheGB (2), minFreeDiskGB (5), maxRunSnapshotMB (128) and maxSnapshotFileMB (4). The last two can lower the built-in limits. The capacity target applies to reclaimable files. Sensitive filenames, binary data, links, non-UTF-8 files and over-budget inputs can lack snippets. Other source and diagnostic data may still be confidential. Use a private history directory. Redaction is best effort. Python AST extraction uses a local isolated Python interpreter when available. JS, JSX, TypeScript, TSX, JSON, YAML and Markdown use bundled parsers. Unknown or failed analysis requires closer review.


## Development

Use pnpm install --frozen-lockfile, pnpm check, pnpm build and pnpm test. Run pnpm test:sdk with an installed DSH for the isolated offline adapter. pnpm test:live explicitly calls the official model on a disposable example and consumes API quota. Neither live credentials nor test workspace files belong in this repository.

See [third-party notices](THIRD_PARTY_NOTICES.md).
