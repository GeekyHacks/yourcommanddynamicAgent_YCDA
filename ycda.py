#!/usr/bin/env python3
"""A user-directed project analysis and task runner."""

import argparse
import json
import math
import os
from pathlib import Path
import shlex
import subprocess
import sys
import urllib.error
import urllib.request


DEFAULTS = {
    "enabled": True,
    "cpu": None,
    "memory_mb": None,
    "easy_model": "gpt-4o-mini",
    "medium_model": "gpt-4o-mini",
    "hard_model": "gpt-4o",
    "input_price": None,
    "output_price": None,
}


def project_path(root, name):
    path = (root / name).resolve()
    if not path.is_relative_to(root):
        raise ValueError("Path must be inside the project.")
    return path


def load_config(root):
    path = project_path(root, ".ycda/config.json")
    if not path.exists():
        return DEFAULTS.copy()
    with path.open(encoding="utf-8") as file:
        saved = json.load(file)
    if not isinstance(saved, dict):
        raise ValueError("Invalid agent settings: expected an object.")
    config = {**DEFAULTS, **saved}
    if not isinstance(config["enabled"], bool):
        raise ValueError("Invalid agent settings: enabled must be a boolean.")
    for name in ("cpu", "memory_mb"):
        value = config[name]
        if value is not None and (type(value) is not int or value <= 0):
            raise ValueError(f"Invalid agent settings: {name} must be a positive integer or null.")
    for name in ("easy_model", "medium_model", "hard_model"):
        if not isinstance(config[name], str) or not config[name].strip():
            raise ValueError(f"Invalid agent settings: {name} must be a nonempty string.")
    for name in ("input_price", "output_price"):
        value = config[name]
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0):
            raise ValueError(f"Invalid agent settings: {name} must be a nonnegative number or null.")
    return config


def save_config(root, config):
    path = project_path(root, ".ycda/config.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")


def apply_limits(config):
    if config["cpu"] is not None:
        if not hasattr(os, "sched_getaffinity"):
            raise ValueError("CPU limits require Linux CPU affinity support.")
        available = sorted(os.sched_getaffinity(0))
        if config["cpu"] > len(available):
            raise ValueError("Requested CPUs exceed the available CPU affinity.")
        os.sched_setaffinity(0, set(available[:config["cpu"]]))
    if config["memory_mb"] is not None:
        try:
            import resource
        except ImportError as exc:
            raise ValueError("Memory limits require POSIX resource limits.") from exc
        limit = config["memory_mb"] * 1024 * 1024
        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        if hard != resource.RLIM_INFINITY and limit > hard:
            raise ValueError("Requested memory exceeds the system hard limit.")
        resource.setrlimit(resource.RLIMIT_AS, (limit, hard))


def inventory(root, output):
    files = []
    for directory, dirs, names in os.walk(root, followlinks=False):
        current = Path(directory)
        dirs[:] = sorted(
            name for name in dirs
            if name not in {".git", ".ycda", "__pycache__", "node_modules", ".venv"}
            and not (current / name).is_symlink()
            and (current / name).resolve() != output
        )
        files.extend(str((current / name).relative_to(root)) for name in sorted(names)
                     if not (current / name).is_symlink())
    return sorted(files)


def analyze(root, output_name):
    output = project_path(root, output_name)
    if output.exists():
        raise ValueError("Analysis output already exists; choose a new directory.")
    files = inventory(root, output)
    names = {Path(name).name.lower() for name in files}
    manifests = sorted(names & {"package.json", "pyproject.toml", "requirements.txt",
                                "cargo.toml", "go.mod", "makefile"})
    tests = [name for name in files if "test" in Path(name).name.lower()]
    docs = [name for name in files if Path(name).name.lower().startswith("readme")]
    output.mkdir(parents=True)
    sections = {
        "technical": (
            "# Technical factors\n\n"
            f"- Files inventoried: {len(files)}\n"
            f"- Detected manifests/build files: {', '.join(manifests) or 'none'}\n"
            "- Inventory is based on filenames, not a code or security audit.\n\n"
            "## Files\n\n" + ("\n".join(f"- `{name}`" for name in files) or "- None") + "\n"
        ),
        "behavioral": (
            "# Behavioral factors\n\n"
            f"- Potential test files: {', '.join(tests) or 'none detected'}\n"
            "- Confirm expected user journeys, inputs, outputs, and error handling with the user; "
            "filenames alone do not establish behavior.\n"
        ),
        "business": (
            "# Business factors\n\n"
            f"- Project README files: {', '.join(docs) or 'none detected'}\n"
            "- Confirm stakeholders, goals, constraints, success measures, and priorities with "
            "the user; these cannot be inferred reliably from filenames.\n"
        ),
    }
    (output / "README.md").write_text(
        "# Project analysis\n\n"
        "This is a filename-based starting point, not a complete audit. Review and supplement it.\n\n"
        "- [Technical factors](technical/README.md)\n"
        "- [Behavioral factors](behavioral/README.md)\n"
        "- [Business factors](business/README.md)\n"
        "- [User instructions](instructions/README.md)\n", encoding="utf-8")
    sections["instructions"] = (
        "# User instructions\n\n"
        "Choose a task: inspect a file, replace text, add a test, run a command, or ask a model.\n"
        "Specify the goal, relevant paths, constraints, expected behavior, and acceptance tests. "
        "Use `ycda.py estimate` before a task; estimates are not guarantees. "
        "Use `python3 ycda.py guide` for an interactive task prompt, or "
        "`python3 ycda.py --help` for all available tools and options.\n"
    )
    for name, text in sections.items():
        directory = output / name
        directory.mkdir()
        (directory / "README.md").write_text(text, encoding="utf-8")
    print(f"Analysis written to {output}")


def select_model(args, config):
    return args.model or config[f"{args.difficulty}_model"]


def estimate(args, config):
    # These are planning heuristics, not measurements or provider quotes.
    input_tokens = max(1, (len(args.instruction) + 3) // 4)
    output_tokens = {"easy": 500, "medium": 1500, "hard": 4000}[args.difficulty]
    minutes = {"easy": "1–5", "medium": "5–30", "hard": "30–120"}[args.difficulty]
    print(f"Model: {select_model(args, config)}")
    print(f"Estimated input/output tokens: {input_tokens}/{output_tokens}")
    print(f"Rough task time: {minutes} minutes; actual time varies with the task.")
    print(f"Configured CPU limit: {config['cpu'] or 'unlimited'}; "
          f"memory limit: {str(config['memory_mb']) + ' MB' if config['memory_mb'] else 'unlimited'}")
    if config["input_price"] is None or config["output_price"] is None:
        print("Estimated cost/credits: unknown (configure model prices to estimate cost).")
    else:
        cost = (input_tokens * config["input_price"] + output_tokens * config["output_price"]) / 1_000_000
        print(f"Estimated cost: {cost:.6f} (using configured currency per million tokens).")
    print("Planning estimates only; actual token usage, pricing, credits and resources can differ.")


def prompt(args, config):
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise ValueError("Set OPENAI_API_KEY to use the prompt tool.")
    payload = json.dumps({
        "model": select_model(args, config),
        "messages": [{"role": "user", "content": args.instruction}],
    }).encode("utf-8")
    request = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=payload,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            result = json.load(response)
    except urllib.error.HTTPError as exc:
        raise ValueError(f"Model request failed with HTTP {exc.code}.") from exc
    except urllib.error.URLError as exc:
        raise ValueError("Model request failed; check the network connection.") from exc
    try:
        content = result["choices"][0]["message"]["content"]
        if not isinstance(content, str):
            raise ValueError
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ValueError("Model returned an invalid response.") from exc
    print(content)
    if "usage" in result:
        print(f"Token usage: {json.dumps(result['usage'])}", file=sys.stderr)


def positive_int(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def nonnegative_float(value):
    number = float(value)
    if not math.isfinite(number) or number < 0:
        raise argparse.ArgumentTypeError("must be a finite nonnegative number")
    return number


def nonempty_string(value):
    if not value.strip():
        raise argparse.ArgumentTypeError("must not be empty")
    return value


def guide(root):
    print("Describe the goal, paths, constraints, expected behavior, and acceptance tests.")
    print("Choose a tool: analyze, inspect, replace, add-test, run, estimate, or prompt.")
    print("Enter tool arguments as shown in --help; type 'help' or 'quit'.")
    while True:
        try:
            instruction = input("What should the agent do? ")
        except EOFError:
            print()
            return
        if instruction.strip() in ("quit", "exit"):
            return
        if instruction.strip() == "help":
            parser().print_help()
            continue
        try:
            parts = shlex.split(instruction)
            if not parts:
                continue
            if parts[0].startswith("-"):
                print("Choose a tool, not a global option.", file=sys.stderr)
                continue
            if parts[0] == "guide":
                print("Already in the guide.")
                continue
            main(["--project", str(root), *parts])
        except (ValueError, SystemExit) as exc:
            print(f"Invalid instruction: {exc}", file=sys.stderr)


def parser():
    cli = argparse.ArgumentParser(description="User-directed project analysis and task tools.")
    cli.add_argument("--project", default=".", help="project root (default: current directory)")
    commands = cli.add_subparsers(dest="action", required=True)
    commands.add_parser("status", help="show agent settings")
    commands.add_parser("on", help="enable task tools")
    commands.add_parser("off", help="disable task tools")
    commands.add_parser("guide", help="ask for task instructions interactively")
    settings = commands.add_parser("configure", help="configure limits, models and prices")
    settings.add_argument("--cpu", type=positive_int, help="maximum number of CPU cores")
    settings.add_argument("--memory-mb", type=positive_int, help="address-space limit in MB")
    settings.add_argument("--unlimited-cpu", action="store_true")
    settings.add_argument("--unlimited-memory", action="store_true")
    for difficulty in ("easy", "medium", "hard"):
        settings.add_argument(f"--{difficulty}-model", type=nonempty_string)
    settings.add_argument("--input-price", type=nonnegative_float, help="cost per million input tokens")
    settings.add_argument("--output-price", type=nonnegative_float, help="cost per million output tokens")
    analysis = commands.add_parser("analyze", help="write project analysis documentation")
    analysis.add_argument("--output", default="ycda-analysis")
    inspect = commands.add_parser("inspect", help="read a UTF-8 project file")
    inspect.add_argument("path")
    replace = commands.add_parser("replace", help="replace one exact occurrence in a project file")
    replace.add_argument("path")
    replace.add_argument("--old", required=True)
    replace.add_argument("--new", required=True)
    test = commands.add_parser("add-test", help="create a new test file")
    test.add_argument("path")
    test.add_argument("--content", required=True)
    run = commands.add_parser("run", help="run an explicitly supplied command")
    run.add_argument("command", nargs=argparse.REMAINDER)
    for name in ("estimate", "prompt"):
        item = commands.add_parser(name, help="estimate a task" if name == "estimate" else "send an instruction to OpenAI")
        item.add_argument("instruction")
        item.add_argument("--difficulty", choices=("easy", "medium", "hard"), default="medium")
        item.add_argument("--model", type=nonempty_string, help="override the configured model")
    return cli


def main(argv=None):
    args = parser().parse_args(argv)
    root = Path(args.project).resolve()
    try:
        if not root.is_dir():
            raise ValueError("Project root must be an existing directory.")
        config = load_config(root)
        if args.action == "status":
            print(json.dumps(config, indent=2))
        elif args.action in ("on", "off"):
            config["enabled"] = args.action == "on"
            save_config(root, config)
            print(f"Agent {args.action}.")
        elif args.action == "configure":
            if (args.cpu and args.unlimited_cpu) or (args.memory_mb and args.unlimited_memory):
                raise ValueError("A limit and its unlimited option cannot be set together.")
            for name in ("cpu", "memory_mb", "easy_model", "medium_model", "hard_model",
                         "input_price", "output_price"):
                value = getattr(args, name)
                if value is not None:
                    config[name] = value
            if args.unlimited_cpu:
                config["cpu"] = None
            if args.unlimited_memory:
                config["memory_mb"] = None
            save_config(root, config)
            print("Settings saved.")
        else:
            if not config["enabled"]:
                raise ValueError("Agent is off; use 'on' to enable task tools.")
            apply_limits(config)
            if args.action == "guide":
                guide(root)
            elif args.action == "analyze":
                analyze(root, args.output)
            elif args.action == "inspect":
                print(project_path(root, args.path).read_text(encoding="utf-8"), end="")
            elif args.action == "replace":
                path = project_path(root, args.path)
                text = path.read_text(encoding="utf-8")
                if not args.old or text.count(args.old) != 1:
                    raise ValueError("Old text must occur exactly once and must not be empty.")
                path.write_text(text.replace(args.old, args.new, 1), encoding="utf-8")
                print(f"Updated {path}")
            elif args.action == "add-test":
                path = project_path(root, args.path)
                with path.open("x", encoding="utf-8") as file:
                    file.write(args.content)
                print(f"Created {path}")
            elif args.action == "run":
                command = args.command
                if command and command[0] == "--":
                    command = command[1:]
                if not command:
                    raise ValueError("Provide a command after 'run --'.")
                return subprocess.run(command, cwd=root, check=False).returncode
            elif args.action == "estimate":
                estimate(args, config)
            elif args.action == "prompt":
                prompt(args, config)
    except (ValueError, OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
