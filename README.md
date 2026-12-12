# Your Command Dynamic Agent

YCDA combines a user-directed Python CLI for local project tools with a VS Code Copilot Chat participant that uses the model selected in the chat model picker. The CLI requires Python 3.9+; the extension requires VS Code 1.110+, GitHub Copilot Chat, and an available chat model. The extension has no additional npm runtime packages.

## Get started

Run the agent script from this repository, using `--project` before the command to select an existing project directory:

```sh
python3 ycda.py --project /path/to/project analyze
python3 ycda.py --project /path/to/project guide
```

Analysis creates `ycda-analysis/README.md`, with links to technical, behavioral, business, and instruction reports. It inventories filenames and identifies potential manifests, tests, and documentation; it does not understand all project behavior or business requirements. Review its questions and conclusions with a person. Choose another `--output` if the directory already exists; existing reports are never overwritten.

The guide asks what to do next. Give a goal, relevant paths, constraints, expected behavior, and acceptance tests. Enter one of the commands below, or `help` for the full list and `quit` to exit. Commands can also be run directly:

```sh
python3 ycda.py --project /path/to/project inspect README.md
python3 ycda.py --project /path/to/project replace app.py --old 'old text' --new 'new text'
python3 ycda.py --project /path/to/project add-test test_new.py --content 'test content'
python3 ycda.py --project /path/to/project run -- python3 -m unittest
python3 ycda.py --project /path/to/project estimate 'Add tests for login' --difficulty medium
```

`replace` requires exactly one match, and `add-test` refuses to overwrite a file. File tools only access paths inside the project. `run` executes the exact command supplied without an implicit shell and returns its exit status; it can nevertheless modify files or access the network, so run only commands you trust. The Python CLI performs local tasks and does not send prompts or project files to an AI provider.

## VS Code Copilot Chat

The `vscode-extension` folder contains the `@ycda` chat participant. Install and sign in to GitHub Copilot Chat, open that folder in VS Code, and press **F5** to launch an Extension Development Host. In its Copilot Chat view, select an available model from the model picker and ask YCDA a question, for example `@ycda Help me understand this project`.

YCDA uses the model supplied for that chat request by VS Code and sends it the current prompt and prior `@ycda` conversation turns. It does not require an OpenAI API key or choose a separate provider.

The participant uses the active editor's workspace folder when it belongs to one; otherwise, it uses the first workspace folder. Project actions require a local file-backed workspace. It can list matching paths, read files, edit files, create files, and run commands. It asks before sharing paths or contents with the selected model. It excludes common generated directories, blocks common secret-looking paths such as `.env`, credentials, and private keys, rejects symbolic links, and limits shared files to 64 KiB.

In trusted workspaces, YCDA applies requested edits and creates new files automatically, without prompting for each change. Editing an existing file still requires approval to share its contents with the model. YCDA reports the files it changes, does not automatically change VS Code workspace configuration, and never overwrites a file when creating a new one. Changes may still need saving in VS Code.

For example, `@ycda Add a usage example to README.md. Don't run any commands.` asks YCDA to make the edit after you approve sharing the file. Use `@ycda /plan Suggest a usage example for README.md` when you want advice only: plan mode cannot change files or run commands, and still asks before sharing workspace information.

Commands are shown as an exact executable-and-argument list with the workspace as the working directory. YCDA starts commands without an implicit shell, blocks common shell interpreters, and requires confirmation before running. It asks separately before sharing command output with the model. Approved commands can still change files or access the network; review them carefully. Each request is limited to eight agent actions, one hundred listed paths, 64 KiB per shared or edited file, 16 KiB of command output, and a two-minute command timeout.

Local project tools remain available through the Python CLI. They do not send prompts or project files to an AI provider.

## Controls and resources

Settings are stored in the project's `.ycda/config.json`. Use `status`, `off`, and `on` to inspect, disable, and re-enable task tools. Configuration and status remain available while off. These controls affect new CLI invocations; turning the agent off does not terminate a command already running.

```sh
python3 ycda.py --project /path/to/project configure --cpu 2 --memory-mb 1024
python3 ycda.py --project /path/to/project status
```

CPU and memory are unlimited by default. CPU limits use Linux CPU affinity; memory limits use POSIX address-space limits. These are operating-system limits, not a sandbox or aggregate resource quota; a subprocess may change its own limits. Use `--unlimited-cpu` or `--unlimited-memory` to clear them. Unsupported platforms reject the relevant configured limit. Restart the interactive guide after changing limits.

`estimate` provides rough local planning heuristics for time and token counts. It does not call a model or quote provider pricing.

## Tests

```sh
python3 -m unittest -v test_ycda
npm --prefix vscode-extension test
```
