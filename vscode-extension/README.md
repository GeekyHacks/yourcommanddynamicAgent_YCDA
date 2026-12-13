# Your Command Dynamic Agent

YCDA adds the `@ycda` Copilot Chat participant. It requires VS Code 1.110 or newer and GitHub Copilot Chat with an available chat model. YCDA uses the model supplied for the current chat request; it does not configure a separate provider.

## Commands

- `@ycda /plan` reviews approved workspace sources and returns a read-only plan.
- `@ycda /analyze` asks once, before any model request or source inspection, to authorize sharing permitted project paths and files and writing `ycda-analysis/project-summary.md`. After approval, it proceeds without per-file prompts. It cannot run commands or edit project source files.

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
npx.cmd --yes @vscode/vsce package --no-dependencies --allow-missing-repository --out .\ycda-copilot-chat-0.1.10.vsix
code --install-extension .\ycda-copilot-chat-0.1.10.vsix
Pop-Location
```

The first packaging run may download `@vscode/vsce` with npm. Sign in to GitHub Copilot Chat and reload VS Code if prompted.

For development, open this folder in VS Code and press **F5** to launch an Extension Development Host.
