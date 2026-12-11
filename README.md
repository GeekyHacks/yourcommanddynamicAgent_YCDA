# Your Command Dynamic Agent

YCDA is a user-directed CLI for project analysis and explicitly selected tasks. It requires Python 3.9+ and has no third-party dependencies.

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

`replace` requires exactly one match, and `add-test` refuses to overwrite a file. File tools only access paths inside the project. `run` executes the exact command supplied without an implicit shell and returns its exit status; it can nevertheless modify files or access the network, so run only commands you trust. No action is automatically executed from a model response.

## Controls and models

Settings are stored in the project's `.ycda/config.json`. Use `status`, `off`, and `on` to inspect, disable, and re-enable task tools. Configuration and status remain available while off. These controls affect new CLI invocations; turning the agent off does not terminate a command already running.

```sh
python3 ycda.py --project /path/to/project configure --cpu 2 --memory-mb 1024
python3 ycda.py --project /path/to/project configure --easy-model gpt-4o-mini --hard-model gpt-4o
python3 ycda.py --project /path/to/project configure --input-price 1 --output-price 2
python3 ycda.py --project /path/to/project status
```

CPU and memory are unlimited by default. CPU limits use Linux CPU affinity; memory limits use POSIX address-space limits. Limits apply to the CLI and are inherited by launched commands, not to remote model infrastructure. These are operating-system limits, not a sandbox or aggregate resource quota; a subprocess may change its own limits. Use `--unlimited-cpu` or `--unlimited-memory` to clear them. Unsupported platforms reject the relevant configured limit. Restart the interactive guide after changing limits.

Difficulty selects the configured easy, medium, or hard model; `--model` overrides it for an individual `estimate` or `prompt`. The `prompt` tool sends only the supplied instruction to OpenAI's chat completions API and requires `OPENAI_API_KEY` in the environment. It incurs provider charges and requires network access. Never include secrets or sensitive project content unless you intend to send them to the provider. It does not automatically inspect project files or apply its response.

```sh
export OPENAI_API_KEY='your key'
python3 ycda.py --project /path/to/project prompt 'Suggest test cases for login' --difficulty hard
```

Estimates are rough planning heuristics, not guarantees of completion time, token use, resources, or credits. Cost is unknown unless both input and output prices per million tokens are configured for the selected model, in the user's chosen currency. These prices are global settings, so update them when changing models; they are not retrieved from the provider. The prompt tool reports token usage when returned by the API.

## Tests

```sh
python3 -m unittest -v test_ycda
```
