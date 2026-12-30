# Paired benchmark

Use Node 24. Keep the benchmark config, external acceptance suite, reports and trusted source tree outside the working copies. Prepare a clean, secret-free seed and an empty parent. The CLI skips common local stores, caches, credentials and dependencies and rejects links. Inspect the seed yourself. Run checks only from a trusted config. Each check runs with the invoking user's permissions and no shell. Use absolute executable paths when needed.

Example config for a Node fixture

~~~json
{
  "source": "/bench/seed",
  "parent": "/bench/jobs",
  "environment": "Node 24, locked dependencies v1, acceptance suite v3",
  "prompt": "Inspect the current formatter. Update format.js to trim and uppercase strings and return an empty string for non-strings. Keep the CommonJS export. Verify the boundary cases.",
  "checks": [
    {"argv":["node","/bench/private/verify.mjs"], "passPattern":"^ALL PASS$", "timeoutSec":60}
  ]
}
~~~

1. Run `node bench/cli.mjs prepare pure01 case.json pure`. Open the printed workspace in a fresh Codex thread. Submit the printed prompt. Use one completed turn, the same host model, reasoning effort and environment for both runs. Do not inspect other runs. Keep acceptance tests inaccessible to either agent using an isolated execution environment when required.
2. After that turn ends, run `node bench/cli.mjs collect pure01 case.json THREAD_UUID TURN_UUID`. This independently executes the acceptance suite and checks for workspace drift. A nonzero exit, timeout, unmet output pattern or changed source fails acceptance. Write generated files outside the copy.
3. Run `node bench/cli.mjs prepare delegated01 case.json delegated` and repeat with a fresh thread and fresh caches. Use `node bench/cli.mjs collect delegated01 case.json THREAD_UUID TURN_UUID ABSOLUTE_FINISH_ARCHIVE`. The last argument is the run directory returned by dsh_finish.
4. Run `node bench/cli.mjs compare pure01 delegated01 pair01` for Markdown and JSON files. Omit the last argument to print only. The MCP equivalent is dsh_compare with baseline and candidate report IDs. Store reports in DSH_BENCH_DIR or ~/.dsh-supervisor/benchmarks. Use new IDs for repeats. No phase reuses prior reports.

Use the same trusted check files and dependencies in each pair. Version their contents in the environment field. Source, task, check specification, environment, model and effort must match. Comparisons with missing counters, failed acceptance, shared threads or overlapping pair windows suppress percentages. Missing values are null. The CLI cannot enforce external workspace isolation or exclude unrelated account activity. Report the median across multiple matched pairs for each workload, keeping failed pairs in the quality report. Suitable workloads include inventory, a focused bug, a cross-file feature, a multi-module refactor and diagnosis of an injected regression.

The primary metric is host input minus cached input plus output. Reasoning is included in output. Review guardian activity separately and compare combined totals as well. DSH token totals follow the provider accounting. Local rate-limit samples are observations and cannot establish the billed cost of a turn. The CLI reads only the named local thread log, with no network requests of its own. Its prompt and log IDs are supplied by the benchmark operator. Tool-character counts are transport measurements, not token estimates.
