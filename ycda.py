#!/usr/bin/env python3
"""A user-directed project analysis and task runner."""

import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys

from ycda_vscode import launch_vscode_analysis, launch_vscode_job, build_job_spec


DEFAULTS = {
    "enabled": True,
    "cpu": None,
    "memory_mb": None,
}


def configure_console_encoding():
    # Windows consoles default to the ANSI code page (e.g. cp1252), which cannot
    # encode every character in a UTF-8 project file. Emit UTF-8 so tools such as
    # `inspect` can print file contents without raising UnicodeEncodeError.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass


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
    config = {name: saved.get(name, default) for name, default in DEFAULTS.items()}
    if not isinstance(config["enabled"], bool):
        raise ValueError("Invalid agent settings: enabled must be a boolean.")
    for name in ("cpu", "memory_mb"):
        value = config[name]
        if value is not None and (type(value) is not int or value <= 0):
            raise ValueError(f"Invalid agent settings: {name} must be a positive integer or null.")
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


def write_inventory_report(root, output_name):
    output = project_path(root, output_name)
    if output.exists():
        raise ValueError("Inventory output already exists; choose a new directory.")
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
        "Choose a local task: inspect a file, replace text, add a test, or run a command.\n"
        "Specify the goal, relevant paths, constraints, expected behavior, and acceptance tests. "
        "Use `ycda.py estimate` for a rough planning estimate. "
        "Use `python3 ycda.py guide` for an interactive task prompt, or "
        "`python3 ycda.py --help` for all available tools and options.\n"
    )
    for name, text in sections.items():
        directory = output / name
        directory.mkdir()
        (directory / "README.md").write_text(text, encoding="utf-8")
    print(f"Inventory written to {output}")

def print_jobs(root):
    jobs_dir = project_path(root, ".ycda/jobs")
    paths = sorted(jobs_dir.glob("*.json")) if jobs_dir.exists() else []
    if not paths:
        print("No jobs found.")
        return
    records = []
    for path in paths:
        if path.is_symlink():
            raise ValueError(f"Invalid job record {path.name}: symbolic links are not loaded.")
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"Invalid job record {path.name}: {exc}") from exc
        if not isinstance(record, dict) or not isinstance(record.get("id"), str):
            raise ValueError(f"Invalid job record {path.name}: expected an object with an id.")
        records.append(record)
    for record in sorted(records, key=lambda item: item.get("createdAt", "")):
        print(json.dumps(
            {key: record.get(key) for key in ("id", "status", "phase", "role", "goal", "createdAt")},
            sort_keys=True,
        ))


def estimate(args, config):
    # These are planning heuristics, not measurements or provider quotes.
    input_tokens = max(1, (len(args.instruction) + 3) // 4)
    output_tokens = {"easy": 500, "medium": 1500, "hard": 4000}[args.difficulty]
    minutes = {"easy": "1–5", "medium": "5–30", "hard": "30–120"}[args.difficulty]
    print(f"Estimated input/output tokens: {input_tokens}/{output_tokens}")
    print(f"Rough task time: {minutes} minutes; actual time varies with the task.")
    print(f"Configured CPU limit: {config['cpu'] or 'unlimited'}; "
          f"memory limit: {str(config['memory_mb']) + ' MB' if config['memory_mb'] else 'unlimited'}")
    print("Planning estimates only; these are not provider quotes or guarantees.")


def positive_int(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def guide(root):
    print("Describe the goal, paths, constraints, expected behavior, and acceptance tests.")
    print("Choose a tool: analyze, inventory, inspect, replace, add-test, run, or estimate.")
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
    status = commands.add_parser("status", help="show agent settings")
    status.add_argument("--jobs", action="store_true", help="list persisted jobs under .ycda/jobs")
    commands.add_parser("on", help="enable task tools")
    commands.add_parser("off", help="disable task tools")
    commands.add_parser("guide", help="ask for task instructions interactively")
    settings = commands.add_parser("configure", help="configure local resource limits")
    settings.add_argument("--cpu", type=positive_int, help="maximum number of CPU cores")
    settings.add_argument("--memory-mb", type=positive_int, help="address-space limit in MB")
    settings.add_argument("--unlimited-cpu", action="store_true")
    settings.add_argument("--unlimited-memory", action="store_true")
    commands.add_parser("analyze", help="analyze the project using VS Code Copilot Chat")
    run_job = commands.add_parser("run-job", help="run a phased job through VS Code Copilot Chat")
    run_job.add_argument("--role", required=True, help="agent role name from .github/agents")
    run_job.add_argument("--skills", default="", help="comma-separated skill names")
    run_job.add_argument("goal", nargs="+", help="goal text")
    inventory_command = commands.add_parser("inventory", help="write a filename-based project inventory")
    inventory_command.add_argument("--output", default="ycda-analysis")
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
    estimate = commands.add_parser("estimate", help="estimate a task")
    estimate.add_argument("instruction")
    estimate.add_argument("--difficulty", choices=("easy", "medium", "hard"), default="medium")
    return cli


def main(argv=None):
    configure_console_encoding()
    args = parser().parse_args(argv)
    root = Path(args.project).resolve()
    try:
        if not root.is_dir():
            raise ValueError("Project root must be an existing directory.")
        config = load_config(root)
        if args.action == "status":
            if getattr(args, "jobs", False):
                print_jobs(root)
            else:
                print(json.dumps(config, indent=2))
        elif args.action in ("on", "off"):
            config["enabled"] = args.action == "on"
            save_config(root, config)
            print(f"Agent {args.action}.")
        elif args.action == "configure":
            if (args.cpu and args.unlimited_cpu) or (args.memory_mb and args.unlimited_memory):
                raise ValueError("A limit and its unlimited option cannot be set together.")
            for name in ("cpu", "memory_mb"):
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
            if args.action not in ("analyze", "run-job"):
                apply_limits(config)
            if args.action == "guide":
                guide(root)
            elif args.action == "analyze":
                return launch_vscode_analysis(root)
            elif args.action == "run-job":
                return launch_vscode_job(root, build_job_spec(args))
            elif args.action == "inventory":
                write_inventory_report(root, args.output)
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
    except (ValueError, OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
