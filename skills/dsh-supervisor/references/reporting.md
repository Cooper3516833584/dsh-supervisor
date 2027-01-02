# Automatic export and measurement

Use scope task with taskId to aggregate retries, including cancelled attempts. Supply the same taskId explicitly when recreating a run for that task. Keep unrelated tasks separate. Scope phase takes phaseId. Scope run uses its time window and scope turn includes complete containing host turns. Inspect stageEstimates, publicTools and diagnostics. Attribution from public timestamps is approximate and mixed calls may be unattributed. Characters are independent of token counters.

The connected worker can finalize counters on a host completion event. A later usage request or next opening of this thread can also finalize a completed turn. Public tool references are estimates. Use server metrics for failed requests and dispatched repairs. Check measurementStatus and task-usage.json. Incomplete logs remain provisional or incomplete. No service needs to stay open after the task.

Set reporting.exportDirectory at begin for a requested external Markdown file. The directory must already exist outside source, workspace and history. Confirm exported.file or report the export error. Inspect issue-history.json for grouped events, occurrence counts and observed resolution evidence. A recovered check does not imply task acceptance.

Public tool counters measure input and visible output characters for the selected window. Code Mode, shell and DSH references overlap. Mixed results cannot be attributed exactly to a single call. Possible errors and truncations are heuristics. Token counters are separate. Compare comparable runs after the containing turn closes.

# Reports and measurements

Attach observed host problems to the next normal mutation. Example field value for issues follows.

```json
[{"type":"TOOL_UNAVAILABLE","tool":"dsh_inspect","detail":"The client omitted this tool. Used the read fallback."}]
```

Other examples include SCHEMA_ERROR, DELIVERY_TRUNCATED and MANUAL_FALLBACK. Never include credentials, private reasoning or unrelated logs. The controller separately records observable failures, scope changes, probes, repairs and verification gaps.

Use dsh_finish with a concrete final integration note. Optional language zh selects Chinese report labels. Use report.include to select summary, timeline, verification, changes, repairs, limitations, issues or usage. Full issue and verification records remain in the archive. Set exportPath to a new absolute Markdown path outside the project and history only when requested. Check exported for any error before reporting success. A failed export can be retried on the closed run.

changes.json describes net changes per workspace. change-history.json records restored paths, temporary artifacts and scope incidents. Only entries observed in snapshots can be compared.

If asked for measurements, query dsh_usage with scope turn after the host turn closes. Report the measurement status. Use runWindow for per-run attribution. Never add overlapping turnTotal values. beforeBegin and afterFinish can include unrelated work. Host effective tokens, serialized response payload bytes, host-visible characters for directly identifiable results and generated evidence bytes describe different quantities. Missing data remains unknown. The server cannot observe all host retries or Code Mode transformations.

Task and turn usage queries refresh completed records lazily. Interruptions identify failed turns and the first measured response after each resumption. These tokens remain in the totals. Host wait counts are separate from MCP waits. A running or incomplete measurement cannot establish final savings.
