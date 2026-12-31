# Reports and measurements

Attach observed host problems to the next normal mutation. Example field value for issues follows.

```json
[{"type":"TOOL_UNAVAILABLE","tool":"dsh_inspect","detail":"The client omitted this tool. Used the read fallback."}]
```

Other examples include SCHEMA_ERROR, DELIVERY_TRUNCATED and MANUAL_FALLBACK. Never include credentials, private reasoning or unrelated logs. The controller separately records observable failures, scope changes, probes, repairs and verification gaps.

Use dsh_finish with a concrete final integration note. Optional language zh selects Chinese report labels. Use report.include to select summary, timeline, verification, changes, repairs, limitations, issues or usage. Full issue and verification records remain in the archive. Set exportPath to a new absolute Markdown path outside the project and history only when requested. Check exported for any error before reporting success. A failed export can be retried on the closed run.

changes.json describes net changes per workspace. change-history.json records restored paths, temporary artifacts and scope incidents. Only entries observed in snapshots can be compared.

If asked for measurements, query dsh_usage with scope turn after the host turn closes. Report the measurement status. Use runWindow for per-run attribution. Never add overlapping turnTotal values. beforeBegin and afterFinish can include unrelated work. Host effective tokens, serialized response payload bytes, host-visible characters for directly identifiable results and generated evidence bytes describe different quantities. Missing data remains unknown. The server cannot observe all host retries or Code Mode transformations.
