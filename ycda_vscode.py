#!/usr/bin/env python3
"""VS Code Chat CLI submission for YCDA.

Delegates ``analyze`` and ``run-job`` to the YCDA extension through the existing
``code chat`` submission path. Kept in a separate module so ``ycda.py`` remains a
small, single-responsibility dispatcher.
"""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


def vscode_cli_command():
    command = shutil.which("code")
    if not command:
        raise ValueError("VS Code CLI 'code' was not found on PATH.")
    if os.name != "nt" or Path(command).suffix.lower() not in {".cmd", ".bat"}:
        return [command]
    wrapper = Path(command)
    try:
        text = wrapper.read_text(encoding="utf-8")
    except OSError as exc:
        raise ValueError("Could not read the VS Code CLI launcher.") from exc
    match = re.search(
        r'"%~dp0(?P<exe>[^"]+\.exe)"\s+"%~dp0(?P<cli>[^"]*cli\.js)"',
        text,
        re.IGNORECASE,
    )
    if not match:
        raise ValueError("Could not resolve the VS Code CLI launcher safely.")
    executable = (wrapper.parent / match.group("exe")).resolve()
    cli_script = (wrapper.parent / match.group("cli")).resolve()
    if not executable.is_file() or not cli_script.is_file():
        raise ValueError("The VS Code CLI launcher points to missing application files.")
    return [str(executable), str(cli_script)]


def vscode_cli_environment(command):
    env = os.environ.copy()
    if os.name == "nt" and len(command) == 2 and command[0].lower().endswith(".exe"):
        env.pop("VSCODE_DEV", None)
        env["ELECTRON_RUN_AS_NODE"] = "1"
    return env


def check_extension_installed(root, command, env):
    installed = subprocess.run(
        [*command, "--list-extensions"],
        cwd=root,
        check=False,
        env=env,
        capture_output=True,
        text=True,
    )
    if installed.returncode:
        raise ValueError("Could not verify installed VS Code extensions. No chat request sent.")
    extension_id = "geekyhacks.ycda-copilot-chat"
    if extension_id not in {line.strip().lower() for line in installed.stdout.splitlines()}:
        raise ValueError(
            f"YCDA extension '{extension_id}' is not installed in the VS Code CLI profile. "
            "Install YCDA in that profile and the receiving window's profile, or use "
            "@ycda /analyze manually in its Extension Development Host. No chat request sent."
        )


def open_and_submit_chat(root, command, env, chat_text, confirm_text):
    opened = subprocess.run(
        [*command, "--reuse-window", str(root)],
        cwd=root,
        check=False,
        env=env,
    )
    if opened.returncode:
        print("VS Code could not open the requested project.", file=sys.stderr)
        return opened.returncode
    chat = subprocess.run(
        [*command, "chat", "--reuse-window", "--mode", "agent", chat_text],
        cwd=root,
        check=False,
        env=env,
    )
    if chat.returncode:
        print(
            "VS Code Chat did not complete successfully. Ensure YCDA and Copilot Chat are available.",
            file=sys.stderr,
        )
        return chat.returncode
    print(f"Submitted VS Code Chat request for {root}. Confirm {confirm_text} and follow its progress in Chat.")
    print("CLI success does not confirm participant routing or report completion.")
    return 0


def launch_vscode_analysis(root):
    command = vscode_cli_command()
    env = vscode_cli_environment(command)
    check_extension_installed(root, command, env)
    print(
        "Rough analysis estimate: 2-10 minutes after approval. "
        "YCDA extension 0.1.9+ stops incomplete analysis after 10 minutes, "
        "with a 90-second deadline per model attempt.",
        flush=True,
    )
    return open_and_submit_chat(root, command, env, "@ycda /analyze", "@ycda /analyze")


def build_job_spec(args):
    role = args.role.strip()
    if not role:
        raise ValueError("run-job requires a non-empty --role.")
    goal = " ".join(args.goal).strip()
    if not goal:
        raise ValueError("Provide a goal after the run-job options.")
    skills = [name.strip() for name in args.skills.split(",") if name.strip()] if args.skills else []
    return {"role": role, "skills": skills, "goal": goal}


def launch_vscode_job(root, spec):
    command = vscode_cli_command()
    env = vscode_cli_environment(command)
    check_extension_installed(root, command, env)
    print(
        "Job estimate: five phases with up to 8 model requests each; completion is not guaranteed.",
        flush=True,
    )
    message = f"@ycda /run-job {json.dumps(spec)}"
    return open_and_submit_chat(root, command, env, message, "@ycda /run-job")
