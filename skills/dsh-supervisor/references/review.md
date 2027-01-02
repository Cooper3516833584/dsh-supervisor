# Acceptance and repair

Use actual current IDs. Group units that share a conclusion. For example, send {"delivery":"D9","decision":"accept","verified":[{"units":["U1"],"finding":"The lookup preserved zero and defaulted null."}]}. The server links inspected evidence and current probes. Provide a specific conclusion about the observed behavior. A metadata index alone is insufficient.

For a manual check use source and finding. For multiple behaviors in one unit, use coverage as below. Inspect all occurrences in each B group. Cite its exact file:line, file::symbol or a current inspected source ID covering that site. For a contract without a concrete site use a related location. Check negative assertions per effect. A passing verify_gap probe covers only its G occurrence.

~~~json
{"delivery":"D9","decision":"accept","verified":[{"units":["U1"],"finding":"Both entry paths enforce the active policy.","coverage":[{"groups":["B1"],"source":"src/service.py:46","finding":"The handler rejects disabled users before writing."},{"groups":["B2"],"source":"src/jobs.py:92","finding":"Retries reload the policy before sending."}]}]}
~~~

On REVIEW_INCOMPLETE preserve the draft, decision and delivery. Supply corrected groups or just missing manual entries such as {"units":["U1"],"groups":["B2"],"source":"src/jobs.py:92","finding":"Retries check current policy before sending."} in manual. Inspect invalid evidence owners. A revision change invalidates a draft.

Prefer one reject with verified groups and defects. Provide actual, expected, fix and regression. Include unit and relevant evidence IDs when known. Reference exact symbols, reproduction input and preservation constraints. Independent diagnostics are attached once. Use markdown for additional instructions. If dispatched is false, correct the indicated fields and retry on the same delivery. A validation error does not spend a repair. Use decision repair only from NEEDS_FIX.

For newly authorized paths use dsh_plan action supersede with delivery, inherit set to the phase ID, exact additionalTargets, remainingWork and optional preserve unit IDs. Omit phase. Alternatively provide a complete phase without inherit. Resolve existing violations first. For a clean green scope extension use purpose scope_extension. Check inherited requirements and dispatch the returned successor. In-scope corrections use reject.

- For CHECK_ERROR or TIMEOUT with current partial evidence and reject in allowedActions, send confirmed implementation defects directly for correction. Partial evidence cannot be accepted. For environment issues start with issue, next and diagnostics in the review. Inspect only the relevant evidence if needed. A recovered PYTEST_TEMP_DENIED with passed checks needs no rerun. Preserve conftest, fixtures, target files and assertions. Do not debug the plugin or modify ACLs. For a timeout send dsh_review with checks such as {"unit":{"timeoutSec":600}}. The override persists for this phase and repairs. Test arguments and assertions are frozen. For drift inspect the sample paths and reconcile actual changes before rechecking. Never blanket-ignore or delete user files. Recheck the same delivery without spending a repair. Never weaken an assertion to force acceptance.
- At TAKEOVER correct this phase directly. Call dsh_review again. Inspect the final revision and use dsh_decide as above. Continue delegating the remaining phases.
- For multiple workspaces inspect the integrated result and run a final regression. If the latest accepted workspace changed, use dsh_review with reopen true and note. Finish with a summary of tested behavior and outstanding limitations.

A rejection accepts verified groups alongside defects. For a scoped manual finding put source directly in the verified group. Example:

~~~json
{"delivery":"D9","decision":"reject","verified":[{"units":["U1"],"evidence":["EV1","T1"],"source":"parser.py:42","finding":"The parser rejects malformed values before any write. Both cases pass."}],"defects":[{"unit":"U2","evidence":["F123"],"actual":"A retry duplicates the write","expected":"One durable write","fix":"Check the idempotency key before committing","regression":"Exercise two identical attempts and assert one write"}]}
~~~

Use actual current IDs, including failureId from failure diagnostics. For a review spanning several interactions, dsh_review action checkpoint saves verified findings without consuming the delivery. Submit remaining findings with the final decision. A checkpoint is local to the current review. After rejection only eligible, unaffected findings survive dependency and verification checks.
