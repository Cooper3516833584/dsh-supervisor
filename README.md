# DSH Supervisor 2.3

A local stdio MCP server and English agent skill. Delegate discovery and implementation to DeepSeek Harness (DSH), supervise public milestones, then independently review each completed phase. The default route is official deepseek-flash. Use a current Node 24 installation (minimum 22.13) and an installed DSH with its SDK profile.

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

Twelve MCP tools share one on-demand worker per history root and thread. A fresh run has a new ID and new SDK sessions. Up to four lanes per worker use disjoint workspaces and resources. Independent hosts must coordinate shared repositories. Only trusted callers should have access. The worker executes DSH and trusted verification argv under its own OS identity. The write scope is checked after execution and does not sandbox a process. Use isolated worktrees or copies for concurrent edits. No automatic merge, commit, external transmission to unrelated services, system service, scheduled task or window is required.

The Codex package requests CODEX_THREAD_ID forwarding. An MCP host may provide codex/threadId or codex/thread-id in request metadata. A conflicting ID is rejected. Explicit binding remains available. The default completion mode persists public updates locally. The Codex package sets DSH_COLLECT_SEC to 3600 under a 3900-second MCP deadline. The initiating call holds a single event listener until verification finishes, a question or blocker arrives, or the collection deadline expires. No polling or new host turn is needed during ordinary execution. A host may impose a shorter outer deadline. This mechanism relies on an open request. It cannot wake a closed app. Reattach with dsh_wait after a lost response or to collect remaining parallel results. Use the last consumed ackThrough. Large deliveries use deliveryId and paged artifact reads. Set collect false to queue only. For generic clients set a suitable DSH_COLLECT_SEC below their deadline. Without it the server queues by default. Explicit long_wait keeps legacy streaming. Callback mode requires a compatible, verified app server and thread. A probe only checks identity.

A fresh DSH session starts each phase. Repairs reuse a session below the configurable model response threshold. Keep phase briefs self-contained. Submit and dispatch together, accept and dispatch together, or reject with a repair brief. A scope transfer through dsh_plan supersede preserves the baseline, requirements, checks and repair budget. Cancelled phases cannot close a run. See [review](skills/dsh-supervisor/references/review.md).

One worker can survive a disconnected client for up to 30 minutes while active. SQLite and public artifacts survive restart. Host shutdown may stop children sooner. Reconcile uncertain deliveries before resuming. Read metrics for collection counts and separate wait calls. Measure token usage at the host.

Progress uses public assistant text and supervisor_progress. The adapter ignores hidden reasoning blocks. A silent model can still finish and be reviewed. The original DSH session follows its own retention policy. No automatic deletion of native history. To attach a v1 archive read-only, set legacyRunDir on dsh_begin to the original run directory in the same host thread and read the returned legacyArtifactId. No live prompt replay.

Independent checks can parse pytest (automatic JUnit file), junit (XML on stdout), node (test summary), go (go test -json), jest and vitest (JSON on stdout). Test collection and coverage hints do not replace inspection. Review changed files, including untracked files, before acceptance. Metrics report worker events and counts, not host quota. See [recovery](skills/dsh-supervisor/references/recovery.md).

## Development

Use pnpm install --frozen-lockfile, pnpm check, pnpm build and pnpm test. Run pnpm test:sdk with an installed DSH for the isolated offline adapter. pnpm test:live explicitly calls the official model on a disposable example and consumes API quota. Neither live credentials nor test workspace files belong in this repository.

See [third-party notices](THIRD_PARTY_NOTICES.md).
