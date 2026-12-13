# YCDA Agent Execution Guide

## `/analyze` sequence

The Python CLI submits `/analyze` through VS Code. It does not call an AI provider directly. VS Code Chat owns model selection, provider access, streaming, and request cancellation. The participant owns approval, analysis tools, evidence validation, report creation, and the live diagnostic trace.

```mermaid
sequenceDiagram
    participant CLI as Python CLI
    participant VS as VS Code Chat
    participant Host as YCDA participant
    participant Tools as Workspace tools
    participant Model as Selected model/provider

    CLI->>VS: Submit @ycda /analyze
    VS->>Host: Dispatch request
    Host->>Host: Resolve workspace and selected model
    Host->>VS: Show one analysis approval
    VS-->>Host: Approve or cancel
    Host->>Tools: Authorize analysis scope
    loop Up to 48 model turns
        Host->>Model: Send prompt and approved evidence context
        Model-->>Host: Stream JSON action or answer
        Host->>Tools: Execute approved list/read/report action
        Tools-->>Host: Safe result and evidence status
        Host->>Model: Return action result
    end
    Host->>VS: Final answer plus existing final-only Activity
    Host-->>Tools: End analysis authorization
```

## Owning functions

- CLI submission and routing: `ycda.py` functions around `--project`, `analyze`, and VS Code Chat submission.
- Chat participant and model loop: `vscode-extension/agent.js`, especially `createAgentHandler` and `taskPrompt`.
- Action schemas, strict parser, and analysis correction feedback: `vscode-extension/actionResponse.js`, `inspectAction`, `parseAction`, and `analysisCorrection`. The initial prompt and correction examples share the same action schemas.
- Single analysis approval and authorization lifetime: `vscode-extension/analysisAuthorization.js`, `createAnalysisAuthorization`.
- Analysis deadlines and linked cancellation: `vscode-extension/requestDeadline.js`, `createDeadline` and `runWithAnalysisDeadline`; model attempts and retries: `vscode-extension/modelResponseRunner.js`, `readModelResponse`.
- Workspace reads, writes, restrictions, and report update rules: `vscode-extension/workspaceTools.js`, `createWorkspaceTools`.
- Evidence discovery and report validator: `vscode-extension/analysisEvidence.js`, `validateAnalysisEvidence`.
- Output-channel trace: `vscode-extension/analysisDiagnosticTrace.js`, `createAnalysisDiagnosticTrace`; participant activation is in `vscode-extension/extension.js`.
- Existing final Activity: the `finally` block in `createAgentHandler` in `vscode-extension/agent.js`.

## CLI, host, and provider boundaries

The CLI submits a chat request and does not receive or validate report contents. VS Code routes the request to the participant and selected chat model. The participant creates the model messages and executes workspace actions. The provider executes inference and streams fragments. Provider-specific UI prompts, authentication, network policy, and model availability are owned by VS Code/Copilot; YCDA does not implement a separate provider client.

Only one analysis approval is requested. It authorizes permitted reads and creation or update of `ycda-analysis/project-summary.md` for the request lifetime. It does not add per-file prompts or override VS Code trust/provider prompts.

## Prompts and actions

The model receives the user prompt, prior `@ycda` turns, task instructions, and approved tool results. It may return exactly one JSON action: `answer`, `list_files`, `read_file`, `edit_file`, `create_file`, or `run_command`. Analysis mode accepts only list/read and the designated report write. A final `answer` is rejected until the report was successfully created or updated.

`answer` and JSON parsing do not execute project changes. Approved action results are counted and summarized in the final-only Activity. Invalid JSON, an answer before report creation, and unsupported actions do not execute a hidden action.

## Discovery and evidence rules

The existing validator requires:

- The root `README.md` read.
- Listing searches for every supported root dependency manifest pattern.
- Every listed existing root dependency manifest read.
- Searches for architecture, workflow, and implementation source files.
- At least one listed source read in each found category.
- The report sections for Purpose, Technology stack, Core workflows, Evidence status, Sources inspected, and Limitations.
- Relative source links for every source actually read and no source-link mismatch.

The live trace reports counts and outstanding checklist categories, not file names or report contents. It does not send trace data to the model.

## Live trace contract

Open `YCDA Analysis Trace` in the VS Code Output view while `/analyze` is running. YCDA appends metadata lines; it does not show a chat progress message or focus the Output view.

Each line is metadata only:

- Extension version, run ID, selected model ID, turn, attempt, elapsed and duration.
- UTF-8 input text byte count, measured from the input prompt text, not provider tokens or wire bytes.
- Send or stream success/failure, recognized connection code, and retry decision.
- Parse failure and premature-answer state. Since 0.1.10, parse failures also include an allowlisted `reason`, `retainedChars` (UTF-16 code units, not bytes or tokens), and `truncated` (whether YCDA's local output buffer discarded text).
- Sanitized permitted search glob and action result count.
- Read and outstanding evidence counts/checklist categories.
- Stop stage and report status.

The trace excludes prompts, file and report contents, absolute or denied paths, credentials, raw errors, command input/output, reasoning, and model response text. Output-channel diagnostics are not persisted by YCDA.

Chat keeps final-only Activity: success, failure, cancellation, and action summaries appear after the request finishes. Cancellations may be discarded by VS Code itself.

`phase=success` means that a model response stream completed, not that its text was a valid action or the analysis succeeded. A following `parseFailure` is a response-format rejection, not a connection failure or workspace-tool failure.

### Response rejection reasons (0.1.10+)

| Reason | Meaning | Correction sent to the model |
| --- | --- | --- |
| `empty-response` | No non-whitespace text was returned. | Return one JSON action; no empty assistant message is added to the next request. |
| `invalid-json` | Text cannot be parsed as one JSON value, after optional whole-response code-fence removal. | Return valid JSON with no surrounding prose; escape quotes and newlines in strings. |
| `invalid-shape` | Parsed value is not an object with a string `action` field. | Return one object, not an array, scalar, or action batch. |
| `unsupported-action` | The action name is not recognized. | Choose a supported action from analysis-safe examples. |
| `invalid-fields` | A known action has missing or extra fields. | Use the exact required field names from the schema. |
| `invalid-types` | A required field has the wrong type. | Use the schema's string or string-array types. |
| `output-limit` | YCDA discarded output beyond its 65,536 UTF-16 code-unit buffer. | Return a shorter complete action without omitting required report evidence. |

Correction feedback uses static schema names and example placeholders, never arbitrary returned field names or parser exception text. The model is told that the rejected response executed no action and not to repeat completed actions. Existing nonempty, untruncated rejected text remains in that request's model conversation, but is not copied to diagnostics or Chat. Empty and truncated responses are not added as assistant messages. The original action shapes and whole-response code-fence support remain unchanged; no JSON substring extraction, field coercion, or relaxed validation is used. Tool authorization and report evidence checks still apply after parsing succeeds.

The trace reports local truncation only; it cannot prove whether a provider independently cut off output. These metadata categories diagnose the rejection, not why a provider generated that response. Old traces without `reason` cannot be classified retroactively. Correction feedback consumes the existing turn/failure budget and is not a guarantee of live model recovery.

## Growth and limits

A normal request has up to eight model turns. `/analyze` has up to 48, but stops earlier after three consecutive unusable model responses or rejected tool actions. A successful tool action resets that consecutive-failure count. A turn is one model request loop; an attempt is one send/stream retry within a turn. Invalid or premature responses count toward the turn limit.

Starting with extension 0.1.9, `/analyze` also has a 90-second total deadline per model attempt (send plus stream, not an idle timeout) and a 10-minute overall deadline beginning after approval. Approval time is excluded; model waits, retries, and workspace actions count. Ordinary requests and `/plan` retain their existing limits. These deadlines stop incomplete work; the 2-10 minute estimate is not a promise that evidence collection or report creation will succeed.

The deadline helper adapts an `AbortSignal` to VS Code's structural `CancellationToken` interface. Each attempt is linked to the analysis token, which is linked to user cancellation. Timers and listeners are disposed when their scope ends. A cancellation race bounds YCDA's waiting even when a provider ignores cancellation; late results and rejections remain observed, and no late model response is executed as an action. Cancellation cannot force a remote provider to stop or undo a report write already submitted to `workspace.applyEdit`. A pending report write is reported as `write-pending`, not as success or absence; inspect the report before retrying. Report edits may remain unsaved under the existing editor workflow.

A listing returns at most 100 paths. Shared and edited text files are limited to 64 KiB. Analysis cannot run commands or edit project source files. Manifest and evidence discovery can require many turns, but repeated searches and unnecessary reads should be avoided.

Model text is retained up to 65,536 UTF-16 code units, a separate limit from file bytes. A response exactly at the limit may be parsed if complete; any locally truncated response is rejected even if its retained prefix is valid JSON. Analysis uses the existing correction loop; ordinary and plan requests stop explicitly without executing or displaying the truncated response.

## Step 4 reset

Some `@ycda /analyze` workflows use a four-step approval/discovery state in tests or automation. Step 4 means the evidence/report write state is reset for a fresh request only. It does not mean a prior approval is reusable or that stale evidence becomes valid. The next analysis starts its own approval and empty evidence state.

## Retry and error interpretation

YCDA retries a recognized `ERR_HTTP2_PROTOCOL_ERROR`, `ERR_HTTP2_PING_FAILED`, or `ERR_CONNECTION_RESET` up to three total send or stream attempts for the same model request. The trace records send versus stream failure, the recognized code, and whether retry was selected.

In analysis mode, per-attempt timeouts use this same three-attempt budget, rather than adding another retry loop. They emit `kind=timeout`, `code=MODEL_ATTEMPT_TIMEOUT`, and a duration entry with `phase=timeout`. Exhaustion ends with `stage=model-timeout`; the overall limit ends with `stage=analysis-timeout`. An overall deadline or user cancellation never retries. Successful retried actions carry the actual attempt number. For existing connection retry entries, `phase=retry` still labels the upcoming attempt, while `duration` measures the preceding failed attempt.

A provider abort is an interruption, not a connection retry. Actual request-token cancellation is cancellation. Unexpected errors stop the run without emitting raw error details. Parse failures do not replay completed actions. A connection failure after all attempts should be recovered by checking VS Code/Copilot provider access, network, proxy, or another selected model, then starting the analysis again.

No trace line by itself proves the provider, network, proxy, prompt, or evidence was the cause. It proves only that YCDA observed the recorded state. Do not report a speculative cause unless separate evidence supports it.

## Troubleshooting

- **No trace channel:** verify the extension activated and run `/analyze`; ordinary requests do not create trace entries.
- **Trace stopped at approval:** inspect the approval result and workspace trust. No model or tools started after denial/cancellation.
- **Premature answers:** YCDA expected the report to exist first; it resubmits a report-required instruction and continues.
- **Parse failures:** inspect `reason`, `retainedChars`, and `truncated` using the table above. The response is not executed. Three consecutive parse failures or rejected tool actions still stop the run; a successful tool action resets the counter. Increasing this limit would not correct a response-format mismatch.
- **Evidence outstanding:** read or search the listed category, then use the existing validator through the report write.
- **Send failure with a connection code:** retry count is available in the trace; persistent failures require provider/network investigation and a fresh run.
- **Stream failure:** partial output is discarded; no partial action is replayed.
- **Timeout:** inspect `kind=timeout` and the final stop stage. A per-attempt deadline may retry within the three-attempt budget; the overall deadline stops analysis without retries. Neither proves a network/provider root cause. A named model can be tried for comparison, but YCDA never switches the selected model automatically.
- **Unexpected error:** restart with the same scope only after checking the report status and VS Code diagnostics. Do not infer a provider cause from the metadata-only line.
- **Report missing:** cancellation, interruption, deadlines, connection exhaustion, action limit, or evidence rejection can stop creation. The trace reports the stop stage and report status; a pending write must be checked in the editor.

## Future options

Potential future work is limited to backward-compatible metadata:

- Optional per-run trace filtering or log grouping.
- Bounded historical view in memory for the current VS Code session.
- Better provider-neutral retry timing categories.
- Diagnostics export only with explicit approval and a documented redaction test.

These options should not add prompt/file payload logging, telemetry, disk reports, or model-visible trace instructions.
