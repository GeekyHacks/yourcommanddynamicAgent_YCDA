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

## Visible-chat pilot for `YCDA: Run Phase [id]`

The phase command is not implemented. The no-database pilot verified the **VS Code Agent Host** path on VS Code 1.146.0; it did not use the YCDA extension or instantiate a separate Copilot SDK client.

To reproduce from a Copilot Agent Host chat with session tools available:

1. Create a fresh nested chat named **YCDA visible-chat pilot 1**, explicitly requesting `DeepSeek V4 Pro`. Ask it to reply exactly `YCDA-PILOT-1: ` followed by the sum of 19 and 23. Instruct it not to use tools, read files, access databases, run commands, or make edits. Attach no project data.
2. Read that chat's own turn state. Require `complete` and the expected reply `YCDA-PILOT-1: 42` before creating **YCDA visible-chat pilot 2** with the same restrictions and model, asking for `YCDA-PILOT-2: ` followed by the product of 7 and 8.
3. Require a distinct chat ID and a `complete` turn with `YCDA-PILOT-2: 56`. Verify the model that answered from host metadata (`deepseek/deepseek-v4-pro`), not the model's response or the requested label. Check both entries under the parent session in the VS Code Agents window.

The pilot observed both separate UI entries and both completed turns with the exact model and no child tool calls. The second reply was already visible while its turn was still `inProgress`, so response text alone is not a completion signal. No FOCWARE tests, database operations, master-plan updates, or cancellation tests were run.

The extension still needs a supported way to create a visible chat, target that exact chat and model, and observe its terminal state, including cancellation. The stable [VS Code Chat API](https://code.visualstudio.com/api/extension-guides/ai/chat) exposes the selected model to an existing participant request; it does not expose the Agent Host session tools used above. The installed `code chat` CLI has no exact-model or completion flag. Do not substitute a headless model call or assume SDK-created sessions appear in VS Code. Keep the live batch gated until the chosen integration, the coordinator failure paths, and the FOCWARE harness are verified.

### Command Palette investigation

On the same build, `code agent ps --all --json` found the pilot's parent session on the local Agent Host. The CLI can list sessions, stream events, and request cancellation, but it has no command to create a chat or send its initial prompt. The [Agent Host Protocol](https://microsoft.github.io/agent-host-protocol/guide/getting-started.html) is a candidate for the extension adapter: it addresses chats explicitly and exposes separate completion and cancellation events keyed to a turn. On Windows, the editor-owned host uses an authenticated named pipe; the protocol's ordinary WebSocket URL example does not connect to that pipe as-is.

The remaining no-database check is an extension-initiated round trip to that same authenticated host: create a fresh chat, bind the exact model before sending, and correlate model evidence and a terminal event to the owned chat and turn. Keep provider consent intact and verify the pilot cannot invoke workspace or shell tools before automating it. Do not chain focus-based workbench commands: they cannot guarantee that the prompt and model target the newly opened chat. Host discovery alone is not evidence that the adapter works.

### Extension-command checkpoint

The extension now contributes **YCDA: Run No-Database Chat Pilot** (`ycda.runChatPilot`). It uses the pinned `@microsoft/agent-host-protocol` 1.1.0 client over an authenticated local named-pipe WebSocket (`ws` 8.23.2). It is explicitly limited to local Windows VS Code 1.146.0; existing participant requests retain their original minimum version and model-picker behavior.

The scoped modal authorizes only one arithmetic prompt and an extension-owned temporary Agent Plugins package, not FOCWARE work. The adapter requires `deepseek/deepseek-v4-pro` in the host catalog, preserves manual approval and explicit permission denials, and verifies the discovered agent's exact model and nonempty tool allowlist before sending. Empty `tools: []` is deliberately avoided: this host converts it to unrestricted selection. Any tool attempt is a failure; the declared echo tripwire has no execution handler. These are host-level controls, not an OS sandbox, and live startup/customization behavior remains unverified.

Implementation ownership: [pilot lifecycle and cleanup](../vscode-extension/chatPilot.js), [ephemeral plugin files and validation](../vscode-extension/pilotWorkspace.js), [commands, approvals, and saved evidence](../vscode-extension/pilotCommand.js), and [local host discovery and AHP transport](../vscode-extension/pilotHost.js). The regression tests are under `vscode-extension/test/`. This repository has no C4 architecture or database reference to link; the source map is the direct ownership trail for this extension workflow.

The same approval dialog offers **Probe Agent Host pipe only**. It discovers the local editor endpoint, opens and closes its named pipe directly from the Extension Host, and reports only a safe stage/error code and cleanup result. It sends no token, creates no AHP client, chat, or workspace, and makes no project or database access.

Completion requires correlated `chat/usage` actual-model metadata and a terminal event for the owned chat and turn. Reply text is not evidence. Cancellation is attempted on an unfinished owned turn; cleanup separately records terminal, connection, and workspace results. Cleanup preflights and removes only the unchanged plugin manifest and agent file, supports older agent-only workspace layouts, and preserves unexpected or changed files. Failed cleanup blocks automatic replay. `awaiting-visibility` still requires inspection of the native chat; an opener returning is not proof.

Observed live checkpoint:

- The development extension activated and its Command Palette entry and scoped approval appeared.
- The older run `558a1fa3-c417-4e53-b489-f27c83036620` finished `blocked` at `transport` with `ECONNREFUSED`; it was not still executing. Awaiting dismissal of its result notification could nevertheless hold the command's in-memory lock and cause the misleading "already running" message.
- The lock now covers approval, execution, cleanup, and opening the result, but not dismissal of result notifications. Duplicate invocations report the active stage; notification failures are observed and safely logged. Saved unresolved evidence remains protected.
- Both the standalone Node connection and the Extension Host pipe-only probe succeeded. Inspection of VS Code's HTTP patch showed that requests lacking `socketPath` can have their routing agent replaced. The WebSocket now uses `ws+unix` to set `socketPath` explicitly; a regression test simulating agent replacement failed before the fix and passed afterward.
- The updated extension run `f86e080f-072f-47cc-b0fe-e5fd0214c5e9` connected, prepared its owned workspace, and reached `creating`. It stopped about 30 seconds later while awaiting session readiness, before `validating-agent` or prompt submission. Saved state is `blocked`, `stage=finished`, `failureStage=creating`; actual model and terminal evidence are absent.
- The host logged creation of a deferred chat at 21:07:22, removal of this pilot's active client at 21:07:53, and disposal of the empty unsubscribed session at 21:08:23 on 2026-12-14. This is not proof of native visibility or inference. The precise reason readiness was not observed remains unresolved.
- The saved terminal/connection/workspace cleanup flags are true and the owned folder was independently verified absent. Here `terminal=true` means no turn was sent, not that a terminal event occurred. Host customization discovery subsequently reported the removed working directory as invalid: background discovery quiescence before workspace deletion is **not** verified.
- `node --test .\test\pilotSafety.test.js` passed 15 focused tests; `npm.cmd test` passed all 101 extension tests. These tests cover notification-lock behavior and IPC routing, not live session readiness or discovery cleanup ordering.
- The pilot now opts into `root/progress` using an owned per-run token and retains only matching numeric progress counters, never notification text. The session readiness deadline is 120 seconds and the final record captures the observed lifecycle (for example `creating` versus `failed`).
- For an attempted but unsuccessful session creation, cleanup now sends `disposeSession` for its generated session URI and requires the matching `root/sessionRemoved` event before deleting the owned workspace. Missing acknowledgement/event or a disposal error preserves the workspace, marks cleanup failed, and blocks replay. A passing run retains its native session for visibility inspection.
- At that checkpoint, focused regression tests covered progress-token correlation, disposal-before-workspace-cleanup, a missing removal confirmation, and workspace preservation when disposal fails. A complete test run and separately approved no-database live retry were still pending; these tests did not prove host readiness.
- The later run `d3e7f26e-0db0-4052-8074-6144be2864ff` reached `creating` but did not send a turn. At 19:21:58 on 2026-12-17, the host logged that its chat backing was deferred until the first send. This explains the readiness deadlock: the pilot waited for lifecycle `ready` before dispatching the message that starts the deferred backing. The pilot now waits for the owned default-chat URI and can send while lifecycle remains `creating`.
- The failed retry `9ef05e3c-5978-45e0-9e10-c6b9d424cca4` stopped at `validating-agent`. Its exact validation failure remains unresolved; the saved record contains only a generic `Error`, so do not infer which validation failed. The cleanup-only command subsequently verified the session absent from the complete host catalog, shut down its inspection connection, and removed only the unchanged owned workspace. The `YCDA Chat Pilot` output log records `sessionAbsent=true`, `connection=true`, and `workspace=true`; an independent check confirmed the exact `pilot-9ef05e3c-5978-45e0-9e10-c6b9d424cca4` path is absent. The command's success path awaited updates to the current global-state record and recovery history before logging this result.
- The saved `validating-agent` record contains only `errorType=Error` and has no `chat` field. In the implementation, that stage checks the pilot-agent customization and default-chat identity before assigning `record.chat`, so the failure is narrowed to that pre-assignment segment but the available evidence cannot identify the rejecting check. No Agent Host protocol-log directory was present. The two host-log warnings at the matching time were Git root-discovery warnings and do not establish the pilot failure's cause.
- A separately approved diagnostic run `5b7c47d1-8340-41b9-8bd0-ec3df889cac6` with VS Code protocol logging enabled again stopped at `validating-agent` with `errorType=Error` and `cleanup-failed`; no chat field was recorded. Its cleanup-only recovery was separately approved. The output log recorded `sessionAbsent=true`, `connection=true`, and `workspace=true`; an independent check confirmed its exact owned workspace path is absent.
- Although a VS Code protocol log existed, it contained no frames directly correlated by session/channel to that pilot. Occurrences of the ID in other chat activity are not pilot protocol evidence. The validation failure's precise cause remains unresolved. The temporary user setting `chat.agentHost.ahpJsonlLoggingEnabled` was subsequently verified as `false`; existing logs may contain other sessions' data and must remain private.
- The diagnostic attempt is consumed. Actual-model usage, a terminal turn event, and native chat visibility were not verified, so the session-adapter gate still fails. Do not start another pilot, coordinator work, or the FOCWARE batch without the required separate approvals.
- The later separately approved run `c413bebe-94ac-4d00-ba98-081a3be8db40` finished `blocked`, not running, at `validating-agent`. Its saved allowlisted diagnostics identify `validationStep=agent-customization` and `validationReason=agent-not-found`; no chat was accepted, and actual-model usage, a turn-terminal event, and native visibility are absent. The error notification was a completed result, not a pending approval.
- That run's initial cleanup could not confirm session disposal. After separate cleanup-only approval, recovery found the session already absent (`sessionWasPresent=false`), verified the recovery connection closed, and removed the unchanged owned workspace. The saved cleanup recovery flags are `sessionAbsent=true`, `connection=true`, and `workspace=true`; the exact owned path was independently checked absent. `cleanup.terminal=true` means no turn was sent, not that a terminal event occurred.
- The later run `40eaa7cb-009b-407a-bf3e-58715efa381b` still failed with `agent-not-found` after the delayed-customization wait was added. A read-only AHP root-catalog diagnostic found the `copilotcli` provider advertised the required model but had no customizations; it therefore provided no server-declared directory from which this temporary workspace agent could be discovered. The implementation now packages the pilot agent as an Agent Plugins 1.0 plugin under `com.github.copilot/agents` and publishes it through `createSession.activeClient.customizations`. Cleanup preflights the unchanged manifest and agent before removal and remains compatible with older agent-only workspace layouts. `npm.cmd test` passed all 120 extension Node tests; this is regression coverage, not live verification. The publication fix has not been live-verified.
- Live session-level diagnostics (2026-12-19) reproduced the `validating-agent` path against the running AHP 1.1.0 host and identified three root causes, all fixed and live-verified: (1) the host discovers agents under `.github/agents/`, not the Agent Plugins `com.github.copilot/agents` layout, so the pilot now writes the agent file there; (2) discovered agent URIs use a percent-encoded drive letter (`file:///c%3A/...`) while `pathToFileURL` produces `file:///C:/...`, so agent matching now percent-decodes and lowercases both sides; (3) the tool allowlist is exposed on the active client (`activeClients[].tools`), not on the discovered agent entry, so the exact-model check runs against the agent and a new `assertPilotTools` check validates the nonempty `[ycda_pilot_echo]` allowlist against the active client. The `validating-agent` stage (agent discovery, exact `deepseek/deepseek-v4-pro` model, tripwire-only tools) passed against the live host with no orphan sessions. A full headless pilot run then sent the arithmetic prompt and confirmed `chat/usage` actual-model evidence (`deepseek-v4-pro`) and a `chat/turnComplete` terminal event with zero tool calls, reaching `awaiting-visibility`. Native visibility was then checked and is confirmed **not** achievable: headless AHP `createSession` sessions exist on the host and round-trip correctly, but do not appear in the VS Code Agents window. The visible-chat gate therefore remains blocked by the VS Code API — there is no supported way for an extension to create a visible chat with an exact model and observe its terminal state. The retained sessions were disposed and their temp workspaces removed.
- Cleanup-only recovery for `40eaa7cb-009b-407a-bf3e-58715efa381b` reported `sessionAbsent=true`, `connection=true`, and `workspace=true`; the exact owned workspace path was independently verified absent. No new chat was created by recovery. The approved pilot is consumed, so any live verification requires fresh scoped approval; no coordinator or database tests ran. Do not start a coordinator, database tests, or the phase batch before the pilot gate passes.

Validation failures can now record a fixed `validationStep` and, for recognized rejections, an allowlisted `validationReason` as documented in the [extension README](../vscode-extension/README.md#experimental-no-database-pilot). Unexpected errors omit the reason; failure or cancellation while entering the stage can omit the step. Host customization values and raw errors are not recorded. These fields cannot identify the cause of previous failures retroactively and have not yet been verified in a live pilot.

Any further pilot needs fresh approval. Require verified actual-model metadata, a terminal completion/cancellation event, separate native VS Code chat visibility, and owned-resource cleanup before building the coordinator. The coordinator must still pass simulated success, failure, cancellation, unavailable-model, failed-cleanup, concurrent-start, and restart scenarios. Connecting the FOCWARE harness and executing P4-08 through P4-16 requires a fresh scoped live-batch approval; no coordinator tests, database-backed tests, or master-plan updates have run.

The evidence is available in **YCDA Chat Pilot** Output and extension global state `ycda.chatPilot`. Treat saved `running`/`cleanup-failed` records as unresolved, not retryable successes. The prototype does not yet provide cross-window locking or restart reconciliation. Cancellation acknowledgement, background-work quiescence, and ambiguous session-creation timeouts require further validation before any batch integration.

## Layer A orchestration

`@ycda /run-job` and the CLI `run-job` command run a phased implementation job through the existing model loop and workspace tools. The CLI submits a single JSON job specification as the chat prompt, for example:

```json
{"role":"FOCWARE Engineer","skills":["security-review","task-patterns"],"goal":"Implement the requested feature"}
```

Resume reuses the same shape with `"jobId":"<id>"` and, for a blocked job, `"decision":"<the missing decision or approval>"`. One job has exactly one role, selected at creation; per-phase role switching is a future concern.

The runner loads validated definitions from `.github/agents/*.agent.md` and `.github/skills/*/SKILL.md` in both the YCDA repository and the target project. YCDA's own definitions are the base; a target-project entry with the same `kind` and `name` overrides it, and non-conflicting entries from both remain available. Malformed definitions fail closed (the whole run stops rather than skipping a file). Role and skill guidance is merged into the phase prompt from these validated entries only; unmatched skill names are dropped.

Phases run in order: `plan → test → implement → review → verify`. Each phase has an 8-turn model budget. The `plan` phase is read-only (only `list_files` and `read_file` are executed). A phase completes when the model returns an `answer` action with a one-sentence summary; a `checkpoint` action persists a progress note within the current phase. Every phase boundary persists a checkpoint and advances the phase. After `verify`, the job is marked `complete`.

A `blocked` terminal state stops the run and persists the exact missing decision or approval. The model signals it with an `answer` whose message starts with `BLOCKED: `; budget exhaustion and repeated rejected responses also block with a resume-required decision. YCDA never re-plans to bypass an unspecified business rule. Resume keeps the stored role and requires an explicit `decision`; without one, the job stays blocked.

Jobs and checkpoints are stored without a database under `<project>/.ycda/jobs/<job-id>.json` with atomic rename writes. `python3 ycda.py --project <project> status --jobs` lists them locally. Corrupt JSON fails closed for both the extension and the CLI.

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
