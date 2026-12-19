# Your Command Dynamic Agent

YCDA adds the `@ycda` Copilot Chat participant. It requires VS Code 1.110 or newer and GitHub Copilot Chat with an available chat model. YCDA uses the model supplied for the current chat request; it does not configure a separate provider.

## Commands

- `@ycda /plan` reviews approved workspace sources and returns a read-only plan.
- `@ycda /analyze` asks once, before any model request or source inspection, to authorize sharing permitted project paths and files and writing `ycda-analysis/project-summary.md`. After approval, it proceeds without per-file prompts. It cannot run commands or edit project source files.
- `@ycda /run-job` runs a phased `plan → test → implement → review → verify` job from a JSON job specification sent by the Python CLI. It loads validated `.github/agents/*.agent.md` and `.github/skills/*/SKILL.md` definitions, uses an 8-turn model budget per phase, persists a checkpoint at every phase boundary under `<project>/.ycda/jobs/<job-id>.json`, and stops with a persisted decision when blocked instead of guessing. See the [execution guide](../docs/agent-execution-guide.md#layer-a-orchestration).

Analysis authorization is scoped to the displayed workspace and selected model for that request only. It requires workspace trust and expires when the request ends; cancellation stops further analysis. Known sensitive paths, symlinks, outside-workspace paths, size limits, and concurrent-edit checks stay enforced. An existing report is read and updated under the same upfront authorization. VS Code's own trust and provider-access prompts remain independent.

The analysis approval dialog shows a rough estimate of **2-10 minutes after approval**, not a completion guarantee. Analysis has a **90-second deadline per model attempt**, covering send and stream together, and a **10-minute overall deadline** starting after approval. Timeouts share the three-total-attempt budget with recognized connection errors; an overall timeout never retries. YCDA cancels the pending request, discards partial output, and explicitly reports incomplete analysis. Ordinary requests and `/plan` do not gain these analysis deadlines.

YCDA writes metadata-only live diagnostics to the `YCDA Analysis Trace` VS Code Output channel; chat shows request activity together after completion, not as approval prompts. The repository's `docs/agent-execution-guide.md` describes execution and trace interpretation. Model-request counts are upper limits, not completion percentages. VS Code may discard output after cancellation. Cancellation is cooperative: a provider may keep processing, and a report write already submitted to VS Code may finish after a deadline. YCDA does not execute late model responses; if a report write was pending, inspect the report before retrying.

If the selected model reports `ERR_HTTP2_PROTOCOL_ERROR`, `ERR_HTTP2_PING_FAILED`, or `ERR_CONNECTION_RESET` in an error code or message, YCDA makes up to three total model-request attempts. It recognizes direct and serialized error objects, including bounded, cycle-safe `cause` chains; other transport codes are not retried. Incomplete responses are discarded before any action runs, and completed actions are never replayed. Retries may incur additional model usage. A provider abort is reported as an interrupted request without retrying; actual request-token cancellation remains cancellation. Interrupted or cancelled work must be started again.

Analysis stops with a clear message after three consecutive unusable model responses or rejected tool actions, rather than consuming the remaining turn limit. A successful tool action resets this consecutive-failure count. The 48-turn analysis limit still applies to otherwise valid, longer analyses.

Starting with 0.1.10, rejected analysis responses include a safe reason in the live trace and final Activity: `empty-response`, `invalid-json`, `invalid-shape`, `unsupported-action`, `invalid-fields`, `invalid-types`, or `output-limit`. The trace also records the retained text length (UTF-16 code units) and whether YCDA truncated it. No response excerpts, arbitrary field names, or JSON parser error messages are logged. YCDA gives the model reason-specific correction instructions within the same three-failure guard; this does not guarantee that the model will recover. Existing JSON objects and whole-response JSON code fences remain supported; prose surrounding an action and multiple actions remain rejected.

YCDA retains at most 65,536 UTF-16 code units of model output. If more text arrives, it rejects the entire response even if the retained prefix looks like a valid action. Analysis can request a shorter complete response; ordinary requests and `/plan` stop with an explicit size-limit message. This model-output limit is separate from the workspace tools' 64 KiB file limit.

Ordinary requests and `/plan` also ask once before the model or project tools run. Plan mode only shares permitted paths and files, including unsaved editor contents. Prior `@ycda` conversation turns are also sent to the selected model. For an ordinary request, approval also permits requested edits, commands, and sharing command output with the model without further prompts. Commands are not sandboxed and may modify files, access the network or other paths, or expose secrets in output. Authorization is limited to the displayed trusted workspace, model, and request; VS Code's own prompts remain independent.

## Install

From the repository root, package and install the extension in the current `code` profile:

```powershell
Push-Location .\vscode-extension
npm.cmd ci --ignore-scripts
npx.cmd --yes @vscode/vsce package --allow-missing-repository --out .\ycda-copilot-chat-0.1.10.vsix
code --install-extension .\ycda-copilot-chat-0.1.10.vsix
Pop-Location
```

The first packaging run may download `@vscode/vsce` with npm. Sign in to GitHub Copilot Chat and reload VS Code if prompted.

For development, restore the locked dependencies with `npm.cmd ci --ignore-scripts`, open this folder in VS Code, and press **F5** to launch an Extension Development Host. Run the Node-only regression suite with `npm.cmd test`. Packaging must include runtime dependencies; do not use `--no-dependencies`.

## Experimental no-database pilot

**YCDA: Run No-Database Chat Pilot** (`ycda.runChatPilot`) is a Command Palette prototype, not a phase runner. It requires trusted local Windows VS Code **1.146.0**, exactly one live editor-owned AHP **1.1.0** host, and the exact `gpt-6-luna` model. It never substitutes another model.

**YCDA: Reconcile Failed Pilot Cleanup** (`ycda.reconcileFailedPilotCleanup`) is a separate cleanup-only recovery for a saved `cleanup-failed` run. After its own modal approval, it checks only that run's exact Agent Host session and extension-owned workspace, verifies session absence and connection shutdown, and removes only unchanged owned files. On success, it archives the original failure evidence and marks the run blocked; it never creates another chat. If verification or state persistence fails, inspect the saved state, output, and owned path before further recovery because resource cleanup and record updates may not be atomic.

The approval dialog also offers **Probe Agent Host pipe only**. This opens and closes the discovered local named pipe from the Extension Host, without sending credentials or creating a chat, workspace, or AHP client. The metadata-only result is written to the **YCDA Chat Pilot** Output channel.

The modal approval covers one fixed arithmetic prompt, a temporary extension-owned Agent Plugins package, and removal of its unchanged manifest and agent files. The session publishes that plugin through the AHP active-client customization field. It uses manual permissions with explicit denials for shell, read, edit, and web-fetch access, plus a nonempty tool allowlist. The advertised echo tool is a tripwire: any attempted tool call blocks the pilot; no handler executes it. Provider consent remains independent. These controls are not an OS sandbox.

Inspect **YCDA Chat Pilot** in Output. Evidence is saved under the extension global-state key `ycda.chatPilot`; reconciled failures are archived under `ycda.chatPilot.history`. Records include the stage and owned IDs; chat ID, actual-model evidence, terminal event, and cleanup flags are present when available. Credentials, raw provider errors, and response text are excluded. Known runtime error codes are retained for diagnosis. A saved `running` or unresolved `cleanup-failed` record blocks replay; do not clear it without resolving the owned run and resources. This pilot has no multi-window coordinator lock.

For failures at `validating-agent`, new records can include the fixed `validationStep` values `agent-customization`, `chat-identity`, `chat-subscription`, `chat-freshness`, or `title-dispatch`. Known validation rejections also include the fixed `validationReason` values `active-hook`, `agent-not-found`, `agent-model-mismatch`, `agent-tools-mismatch`, `invalid-chat-identity`, or `chat-not-fresh`. Unexpected errors omit the reason; cancellation or failure while entering the stage can also omit the step. These diagnostics never include host customization values or raw errors and cannot classify older records retroactively.

Duplicate invocations report the active stage, including pending approval. Result notifications no longer hold the command lock until dismissed; actual approval, execution, cleanup, and chat opening still hold it. Saved unresolved records are never cleared by this change. The pipe WebSocket now declares `socketPath` through `ws+unix`, preserving local IPC routing through VS Code's HTTP proxy patch rather than connecting to localhost.

The host may create the default chat with its backing deferred until the first message. A read-only root-catalog check found that the `copilotcli` provider advertised the required model but no server-provided customization containers, so a temporary `.github/agents` file was not discoverable by this session. The pilot now packages its agent using the Agent Plugins 1.0 layout under `com.github.copilot/agents` and publishes the plugin in `createSession.activeClient.customizations`. It waits for the default chat and matching session-agent customization before sending, then validates the exact model and restrictions. After `createSession` returns, default-chat readiness and matching customization each have a separate 120-second wait; the AHP client request timeout is 15 seconds. Bounded `root/progress` counters are correlated to the per-run token without retaining progress text. This publication fix is not live-verified.

If cleanup is unresolved, use the cleanup-only command to verify the exact owned session is absent from the complete host catalog or dispose it with a matching `root/sessionRemoved` event, shut down its inspection connection, and remove only the unchanged owned workspace. Failed session or connection verification prevents workspace cleanup. Workspace cleanup preflights and removes only the unchanged owned plugin manifest and agent file (and supports cleanup of earlier agent-only workspaces); unexpected files are preserved and prevent success. State/history persistence follows resource cleanup, so a persistence failure can leave records inconsistent even if resource cleanup succeeded. Inspect saved state and output before any further recovery attempt.

`awaiting-visibility` means protocol evidence passed, not that native visibility was proven. Inspect the actual fresh entry in VS Code's Agents window before proceeding. Cancellation, model mismatch, tool calls, missing evidence, or cleanup failure cannot pass.

**Current checkpoint:** the separately approved run `40eaa7cb-009b-407a-bf3e-58715efa381b` finished blocked at `validating-agent` with `validationStep=agent-customization` and `validationReason=agent-not-found`; no chat, actual-model evidence, terminal turn event, or native-chat visibility was verified. Cleanup recovery reported `sessionAbsent=true`, `connection=true`, and `workspace=true`; the exact owned path was independently confirmed absent. A read-only root-catalog check showed `copilotcli` with the required model but no customizations. The implementation now publishes an ephemeral Agent Plugins 1.0 package through `createSession.activeClient.customizations`. `npm.cmd test` passed all 120 extension Node tests; no coordinator or database tests ran. The fix is not live-verified, and this approved pilot is consumed; any new pilot requires fresh approval. Do not build the coordinator or run FOCWARE/database work without separate required approval. See the [execution guide](../docs/agent-execution-guide.md#extension-command-checkpoint).
