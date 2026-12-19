# Your Command Dynamic Agent

YCDA combines a user-directed Python CLI for local project tools with a VS Code Copilot Chat participant that uses the model selected in the chat model picker. The CLI requires Python 3.9+; the extension requires VS Code 1.110+, GitHub Copilot Chat, and an available chat model. Its experimental no-database chat pilot additionally uses the pinned Agent Host Protocol client and `ws` runtime packages.

## Get started

Run the agent script from this repository, using `--project` before the command to select an existing project directory:

```sh
python3 ycda.py --project /path/to/project analyze
python3 ycda.py --project /path/to/project inventory
python3 ycda.py --project /path/to/project guide
```

`analyze` checks for the installed YCDA extension, opens the project in the last active VS Code window, and submits `@ycda /analyze` through the VS Code Chat CLI. The YCDA extension and Copilot Chat must be available in that window. Select the model in Copilot Chat and approve the single upfront analysis authorization in VS Code. This happens before YCDA sends a model request or inspects sources; subsequent permitted steps do not ask again. On successful completion, YCDA writes the report to `ycda-analysis/project-summary.md`; cancelling the request or unavailable/incomplete analysis can leave no report. This command delegates through VS Code rather than calling an AI provider from Python.

The terminal and approval dialog show a rough planning estimate of **2-10 minutes after approval**, not a measured ETA or completion guarantee. Extension 0.1.9+ enforces a **90-second deadline per complete model attempt** (send and stream combined) and a **10-minute overall analysis deadline**, starting after approval. Timeouts and recognized connection failures share at most three total attempts per turn. A deadline stops incomplete analysis explicitly; it does not guarantee a report. Chat displays timing and activity together at the end; live metadata is available in `YCDA Analysis Trace`. VS Code may discard output after cancellation. [Install the updated extension](./vscode-extension/README.md#install) to enable these limits.

YCDA makes up to three total model-request attempts for `ERR_HTTP2_PROTOCOL_ERROR`, `ERR_HTTP2_PING_FAILED`, and `ERR_CONNECTION_RESET`, without executing a partial response. It stops analysis after three consecutive unusable model responses or rejected actions instead of using the full turn limit. Retrying can incur additional model usage. If the connection error persists, check the selected model provider, network and proxy, or try another model; restart any interrupted analysis.

Extension 0.1.10+ reports privacy-safe response rejection reasons in `YCDA Analysis Trace` and final Activity, and gives the model specific correction feedback without relaxing validation or adding retries. Reasons distinguish empty text, invalid JSON, wrong action structure, unsupported actions, incorrect fields/types, and local output truncation. No response excerpts or parser error text are logged. A completed response stream is not proof of a valid action. See the [rejection-reason reference](./docs/agent-execution-guide.md#response-rejection-reasons-0110) for interpretation and recovery limits.

The terminal check requires `geekyhacks.ycda-copilot-chat` in `code --list-extensions` for the CLI's profile. Having this repository on disk or running YCDA only through F5 does not satisfy that check. If it is missing or the check fails, the command stops without opening a project or sending a chat request. If the receiving window uses another profile, install YCDA there too. This check cannot verify activation in the receiving window: confirm that the chat request actually targets `@ycda /analyze`. A successful CLI exit only confirms submission, not participant routing, the picker model used, or report creation. A response about Chat Customizations Evaluations is not a YCDA project analysis.

`inventory` is the local, filename-only report generator. It creates `ycda-analysis/README.md` and linked technical, behavioral, business, and instruction inventories. It does not understand project behavior or business requirements. Choose another `--output` if that directory already exists; existing reports are never overwritten.

`run-job` delegates a phased implementation job to the extension through the same VS Code Chat path as `analyze`:

```sh
python3 ycda.py --project /path/to/project run-job --role "FOCWARE Engineer" \
  --skills security-review,task-patterns "Implement the requested feature"
```

One job has one role, selected at creation. The participant loads the reusable definitions in `.github/agents/*.agent.md` and `.github/skills/*/SKILL.md` (YCDA's own definitions first, with same-name target-project overrides), then runs five phases — `plan → test → implement → review → verify` — with an 8-turn model budget per phase and a checkpoint persisted at every phase boundary under `<project>/.ycda/jobs/<job-id>.json`. A blocked phase stops and persists the exact missing decision or approval; resume requires an explicit user decision and never guesses. `status --jobs` lists persisted jobs locally without starting VS Code:

```sh
python3 ycda.py --project /path/to/project status --jobs
```

See the [execution guide](./docs/agent-execution-guide.md#layer-a-orchestration) for the phase protocol, job record shape, and resume rules.

The guide asks what to do next. Give a goal, relevant paths, constraints, expected behavior, and acceptance tests. Enter one of the commands below, or `help` for the full list and `quit` to exit. Commands can also be run directly:

```sh
python3 ycda.py --project /path/to/project inspect README.md
python3 ycda.py --project /path/to/project replace app.py --old 'old text' --new 'new text'
python3 ycda.py --project /path/to/project add-test test_new.py --content 'test content'
python3 ycda.py --project /path/to/project run -- python3 -m unittest
python3 ycda.py --project /path/to/project estimate 'Add tests for login' --difficulty medium
```

`replace` requires exactly one match, and `add-test` refuses to overwrite a file. File tools only access paths inside the project. `run` executes the exact command supplied without an implicit shell and returns its exit status; it can nevertheless modify files or access the network, so run only commands you trust. Other Python CLI tools are local-only and do not send prompts or project files to an AI provider.

## VS Code Copilot Chat

The `vscode-extension` folder contains the `@ycda` chat participant. Install and sign in to GitHub Copilot Chat, run `npm.cmd ci --ignore-scripts` from that folder, open it in VS Code, and press **F5** to launch an Extension Development Host. In its Copilot Chat view, select an available model from the model picker and ask YCDA a question, for example `@ycda Help me understand this project`.

Without an installed copy of YCDA, open the target project in the Extension Development Host and invoke `@ycda /analyze` manually there. The terminal launcher requires an installed copy; it does not install or load the development extension automatically.

The experimental Command Palette entry **YCDA: Run No-Database Chat Pilot** is pinned to local Windows VS Code 1.146.0 and AHP 1.1.0. It is not `YCDA: Run Phase [id]`. Extension-created visible-chat verification is currently blocked; no coordinator or FOCWARE harness is connected. See the [pilot checkpoint](./docs/agent-execution-guide.md#extension-command-checkpoint) before running it.

YCDA uses the model supplied for that chat request by VS Code and sends it the current prompt and prior `@ycda` conversation turns. It does not require an OpenAI API key or choose a separate provider.

The participant uses the active editor's workspace folder when it belongs to one; otherwise, it uses the first workspace folder. Project actions require a trusted local file-backed workspace. Each request asks once for authorization before the model or project tools run. File listings exclude common generated directories, but direct reads can access them. File tools block common secret-looking paths such as `.env`, credentials, and private keys, reject symbolic links, and limit shared files to 64 KiB. Reads can share unsaved editor contents.

For ordinary requests, the upfront approval covers sharing permitted paths and file contents, requested edits, commands, and command output. YCDA reports the files it changes, does not automatically change VS Code workspace configuration, and never overwrites a file when creating a new one. Changes may still need saving in VS Code. `/plan` remains read-only. Each approval expires at the end of its request.

Use `@ycda /analyze` to have the selected model read approved project sources and create `ycda-analysis/project-summary.md`. Before it begins, one **Approve analysis** dialog identifies the workspace, model, and scope: share permitted project paths and text files (including an existing report), and create or update only that report. Approval covers the whole request without per-file prompts; it is not saved for later requests or other workspaces. Denial stops before any model call or source inspection. Analysis requires a trusted local workspace; cancellation or loss of trust blocks further analysis tools. Secret-path, symlink, size, evidence, and concurrent-edit checks remain enforced. This does not bypass VS Code's own trust or provider-access prompts.

The report summarizes purpose, stack, and workflows; links every source it inspected; and distinguishes documented facts, claims verified in inspected code, and unverified gaps. [Agent execution guide](./docs/agent-execution-guide.md) explains the `/analyze` sequence, diagnostic trace, evidence rules, retries, and troubleshooting. YCDA requires the root README, searches for all supported root dependency manifests and reads every match, and searches for architecture, workflow, and source files before it can create the report. When those searches find files, it must read at least one from each category. The report has Purpose, Technology stack, Core workflows, Evidence status, Sources inspected, and Limitations sections. Analysis mode cannot run commands or modify source files; if a report already exists, it must first be read under the initial authorization before YCDA can update it.

For example, `@ycda Add a usage example to README.md. Don't run any commands.` asks YCDA to make the edit after the upfront approval. Use `@ycda /plan Suggest a usage example for README.md` when you want advice only: plan mode cannot change files or run commands.

Outside analysis and plan modes, upfront approval allows commands and sharing their output without additional prompts. Commands start in the workspace without an implicit shell, and common shell interpreters are blocked. Commands are not sandboxed: they can change files, access the network or other paths, and expose secrets in output sent to the model. Ordinary requests are limited to eight model requests and analysis to 48, but analysis stops early after three consecutive unusable model responses or rejected actions. Other limits are one hundred listed paths per listing, 64 KiB per shared or edited file, 16 KiB of command output, and a two-minute command timeout.

Local project tools remain available through the Python CLI. Except for `analyze`, which delegates to VS Code Chat as described above, they do not send prompts or project files to an AI provider.

## Controls and resources

Settings are stored in the project's `.ycda/config.json`. Use `status`, `off`, and `on` to inspect, disable, and re-enable task tools. Configuration and status remain available while off. These controls affect new CLI invocations; turning the agent off does not terminate a command already running.

```sh
python3 ycda.py --project /path/to/project configure --cpu 2 --memory-mb 1024
python3 ycda.py --project /path/to/project status
```

CPU and memory are unlimited by default. CPU limits use Linux CPU affinity; memory limits use POSIX address-space limits. These are operating-system limits, not a sandbox or aggregate resource quota; a subprocess may change its own limits. A direct `analyze` invocation skips YCDA's local CPU and memory limits. Analysis launched from `guide` may inherit limits already applied to that process; run `analyze` directly when VS Code must remain unrestricted. Use `--unlimited-cpu` or `--unlimited-memory` to clear limits for local tools. Unsupported platforms reject the relevant configured limit. Restart the interactive guide after changing limits.

`estimate` provides rough local planning heuristics for time and token counts. It does not call a model or quote provider pricing.

## Tests

```sh
python3 -m unittest -v test_ycda
npm --prefix vscode-extension test
```
