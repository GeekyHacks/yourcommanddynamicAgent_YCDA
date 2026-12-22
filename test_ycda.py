import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import ycda
import ycda_vscode


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def run_agent(self, *args):
        output, error = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error):
            result = ycda.main(["--project", str(self.root), *args])
        return result, output.getvalue(), error.getvalue()

    def test_inventory_creates_linked_factor_reports_without_overwriting(self):
        (self.root / "README.md").write_text("Example", encoding="utf-8")
        (self.root / "test_app.py").write_text("", encoding="utf-8")
        self.assertEqual(self.run_agent("inventory")[0], 0)
        output = self.root / "ycda-analysis"
        index = (output / "README.md").read_text(encoding="utf-8")
        for section in ("technical", "behavioral", "business", "instructions"):
            self.assertIn(f"{section}/README.md", index)
            self.assertTrue((output / section / "README.md").is_file())
        self.assertIn("test_app.py", (output / "behavioral/README.md").read_text())
        self.assertEqual(self.run_agent("inventory", "--output", "custom-analysis")[0], 0)
        self.assertTrue((self.root / "custom-analysis/README.md").is_file())
        self.assertEqual(self.run_agent("inventory")[0], 1)

    def test_analyze_opens_the_project_and_invokes_ycda_chat(self):
        success = ycda.subprocess.CompletedProcess(args=[], returncode=0)
        installed = ycda.subprocess.CompletedProcess(
            args=[], returncode=0, stdout="geekyhacks.ycda-copilot-chat\n",
        )

        def run_vscode(command, **kwargs):
            if "--list-extensions" in command:
                return installed
            self.assertRegex(sys.stdout.getvalue(), r"Rough analysis estimate: \d+-\d+ minutes after approval")
            return success

        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["Code.exe", "cli.js"]), \
                mock.patch("ycda_vscode.subprocess.run", side_effect=run_vscode) as run:
            result, output, _ = self.run_agent("analyze")

        self.assertEqual(result, 0)
        self.assertIn("VS Code Chat", output)
        self.assertEqual(run.call_args_list[0].args[0], [
            "Code.exe", "cli.js", "--list-extensions",
        ])
        self.assertEqual(run.call_args_list[1].args[0], [
            "Code.exe", "cli.js", "--reuse-window", str(self.root),
        ])
        self.assertEqual(run.call_args_list[2].args[0], [
            "Code.exe", "cli.js", "chat", "--reuse-window", "--mode", "agent",
            "@ycda /analyze",
        ])
        for call in run.call_args_list:
            self.assertEqual(call.kwargs["cwd"], self.root)
            self.assertFalse(call.kwargs.get("shell", False))

    def test_analyze_does_not_send_chat_when_ycda_is_not_installed(self):
        installed = ycda.subprocess.CompletedProcess(
            args=[], returncode=0,
            stdout="ms-vscode.vscode-chat-customizations-evaluations\n",
        )
        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["code"]), \
                mock.patch("ycda_vscode.subprocess.run", return_value=installed) as run:
            result, output, error = self.run_agent("analyze")

        self.assertEqual(result, 1)
        self.assertIn("geekyhacks.ycda-copilot-chat", error)
        self.assertIn("No chat request sent", error)
        self.assertNotIn("Started", output)
        self.assertNotIn("analysis estimate", output)
        self.assertEqual(run.call_count, 1)

    def test_analyze_does_not_send_chat_when_extension_check_fails(self):
        failed = ycda.subprocess.CompletedProcess(args=[], returncode=1, stdout="")
        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["code"]), \
                mock.patch("ycda_vscode.subprocess.run", return_value=failed) as run:
            result, _, error = self.run_agent("analyze")

        self.assertEqual(result, 1)
        self.assertIn("verify installed VS Code extensions", error)
        self.assertEqual(run.call_count, 1)

    def test_analyze_reports_when_vscode_cli_is_unavailable(self):
        with mock.patch("ycda_vscode.vscode_cli_command", side_effect=ValueError("VS Code CLI not found.")):
            result, _, error = self.run_agent("analyze")

        self.assertEqual(result, 1)
        self.assertIn("VS Code CLI not found", error)

    def test_analyze_does_not_apply_local_limits_to_vscode(self):
        success = ycda.subprocess.CompletedProcess(
            args=[], returncode=0, stdout="geekyhacks.ycda-copilot-chat\n",
        )
        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["code"]), \
                mock.patch("ycda_vscode.subprocess.run", return_value=success), \
                mock.patch("ycda.apply_limits") as apply_limits:
            result, _, _ = self.run_agent("analyze")

        self.assertEqual(result, 0)
        apply_limits.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows VS Code command shim required")
    def test_windows_vscode_shim_resolves_to_cli_js_without_shell(self):
        wrapper_dir = self.root / "install" / "bin"
        wrapper_dir.mkdir(parents=True)
        wrapper = wrapper_dir / "code.cmd"
        wrapper.write_text(
            '"%~dp0..\\Code.exe" "%~dp0..\\build\\resources\\app\\out\\cli.js" %*\n',
            encoding="utf-8",
        )
        executable = self.root / "install" / "Code.exe"
        cli = self.root / "install" / "build" / "resources" / "app" / "out" / "cli.js"
        executable.touch()
        cli.parent.mkdir(parents=True)
        cli.touch()

        with mock.patch("ycda_vscode.shutil.which", return_value=str(wrapper)):
            command = ycda_vscode.vscode_cli_command()

        self.assertEqual(command, [str(executable), str(cli)])
        self.assertEqual(ycda_vscode.vscode_cli_environment(command)["ELECTRON_RUN_AS_NODE"], "1")

    def test_off_blocks_tools_but_allows_configuration_and_on(self):
        self.assertEqual(self.run_agent("off")[0], 0)
        self.assertEqual(self.run_agent("analyze")[0], 1)
        self.assertEqual(self.run_agent("configure", "--cpu", "1")[0], 0)
        self.assertEqual(self.run_agent("status")[0], 0)
        self.assertEqual(self.run_agent("on")[0], 0)
        self.assertEqual(ycda.load_config(self.root)["cpu"], 1)

    def test_file_tools_and_path_boundaries(self):
        (self.root / "app.py").write_text("old", encoding="utf-8")
        self.assertEqual(self.run_agent("inspect", "app.py")[1], "old")
        self.assertEqual(self.run_agent("replace", "app.py", "--old", "old", "--new", "new")[0], 0)
        self.assertEqual((self.root / "app.py").read_text(), "new")
        self.assertEqual(self.run_agent("replace", "app.py", "--old", "missing", "--new", "x")[0], 1)
        self.assertEqual(self.run_agent("add-test", "test_app.py", "--content", "test")[0], 0)
        self.assertEqual(self.run_agent("add-test", "test_app.py", "--content", "overwrite")[0], 1)
        self.assertEqual(self.run_agent("inspect", "../outside")[0], 1)

    def test_inspect_prints_unicode_content_on_legacy_windows_console(self):
        (self.root / "unicode.md").write_text("arrow \u2192 end", encoding="utf-8")
        buffer = io.BytesIO()
        stream = io.TextIOWrapper(buffer, encoding="cp1252", write_through=True)
        with mock.patch.object(ycda.sys, "stdout", stream):
            result = ycda.main(["--project", str(self.root), "inspect", "unicode.md"])
        stream.flush()
        output = buffer.getvalue()
        stream.detach()
        self.assertEqual(result, 0)
        self.assertEqual(output.decode("utf-8"), "arrow \u2192 end")

    def test_run_propagates_exit_status(self):
        result, _, _ = self.run_agent("run", "--", sys.executable, "-c", "raise SystemExit(7)")
        self.assertEqual(result, 7)

    def test_estimates_use_local_planning_heuristics(self):
        result, output, _ = self.run_agent("estimate", "implement feature", "--difficulty", "hard")
        self.assertEqual(result, 0)
        self.assertIn("Estimated input/output tokens:", output)
        self.assertIn("Rough task time:", output)
        self.assertNotIn("Model:", output)

    def test_guide_prompts_for_and_runs_selected_tool(self):
        (self.root / "example.txt").write_text("contents", encoding="utf-8")
        with mock.patch("builtins.input", side_effect=["inspect example.txt", "quit"]) as ask:
            result, output, _ = self.run_agent("guide")
        self.assertEqual(result, 0)
        self.assertIn("contents", output)
        self.assertEqual(ask.call_args_list[0].args[0], "What should the agent do? ")

    def test_guide_rejects_global_project_override(self):
        with tempfile.TemporaryDirectory() as outside:
            (Path(outside) / "secret.txt").write_text("outside", encoding="utf-8")
            with mock.patch("builtins.input", side_effect=[f"--project {outside} inspect secret.txt", "quit"]):
                result, output, error = self.run_agent("guide")
        self.assertEqual(result, 0)
        self.assertNotIn("outside", output)
        self.assertIn("global option", error)

    def test_invalid_configuration_reports_error(self):
        directory = self.root / ".ycda"
        directory.mkdir()
        for value in ([], {"cpu": "1"}, {"memory_mb": -1}, {"enabled": "false"}):
            with self.subTest(value=value):
                (directory / "config.json").write_text(json.dumps(value), encoding="utf-8")
                result, _, error = self.run_agent("status")
                self.assertEqual(result, 1)
                self.assertIn("Invalid agent settings", error)

    def test_legacy_provider_settings_are_ignored(self):
        directory = self.root / ".ycda"
        directory.mkdir()
        (directory / "config.json").write_text(json.dumps({
            "easy_model": "old-provider-model",
            "input_price": 123,
            "output_price": 456,
        }), encoding="utf-8")

        result, output, _ = self.run_agent("status")

        self.assertEqual(result, 0)
        self.assertEqual(json.loads(output), ycda.DEFAULTS)

    def test_run_job_submits_chat_with_role_skills_and_goal(self):
        installed = ycda.subprocess.CompletedProcess(
            args=[], returncode=0, stdout="geekyhacks.ycda-copilot-chat\n",
        )
        success = ycda.subprocess.CompletedProcess(args=[], returncode=0)

        def run_vscode(command, **kwargs):
            if "--list-extensions" in command:
                return installed
            self.assertRegex(sys.stdout.getvalue(), r"Job estimate: five phases")
            return success

        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["Code.exe", "cli.js"]), \
                mock.patch("ycda_vscode.subprocess.run", side_effect=run_vscode) as run:
            result, output, _ = self.run_agent(
                "run-job", "--role", "FOCWARE Engineer",
                "--skills", "security-review, task-patterns",
                "Add", "a", "feature",
            )

        self.assertEqual(result, 0)
        self.assertIn("VS Code Chat", output)
        self.assertEqual(run.call_args_list[0].args[0], [
            "Code.exe", "cli.js", "--list-extensions",
        ])
        self.assertEqual(run.call_args_list[1].args[0], [
            "Code.exe", "cli.js", "--reuse-window", str(self.root),
        ])
        self.assertEqual(run.call_args_list[2].args[0], [
            "Code.exe", "cli.js", "chat", "--reuse-window", "--mode", "agent",
            "@ycda /run-job {\"role\": \"FOCWARE Engineer\", "
            "\"skills\": [\"security-review\", \"task-patterns\"], \"goal\": \"Add a feature\"}",
        ])
        for call in run.call_args_list:
            self.assertEqual(call.kwargs["cwd"], self.root)
            self.assertFalse(call.kwargs.get("shell", False))

    def test_run_job_does_not_apply_local_limits_to_vscode(self):
        installed = ycda.subprocess.CompletedProcess(
            args=[], returncode=0, stdout="geekyhacks.ycda-copilot-chat\n",
        )
        with mock.patch("ycda_vscode.vscode_cli_command", return_value=["code"]), \
                mock.patch("ycda_vscode.subprocess.run", return_value=installed), \
                mock.patch("ycda.apply_limits") as apply_limits:
            result, _, _ = self.run_agent("run-job", "--role", "FOCWARE Engineer", "Goal")
        self.assertEqual(result, 0)
        apply_limits.assert_not_called()

    def test_build_job_spec_validates_role_and_goal(self):
        namespace = ycda.argparse.Namespace(
            role=" FOCWARE Engineer ", skills="a, b ,c", goal=["Add", "a feature"],
        )
        self.assertEqual(ycda_vscode.build_job_spec(namespace), {
            "role": "FOCWARE Engineer", "skills": ["a", "b", "c"], "goal": "Add a feature",
        })
        with self.assertRaises(ValueError):
            ycda_vscode.build_job_spec(ycda.argparse.Namespace(role="  ", skills="", goal=["x"]))
        with self.assertRaises(ValueError):
            ycda_vscode.build_job_spec(ycda.argparse.Namespace(role="R", skills="", goal=[]))

    def test_status_jobs_lists_persisted_jobs(self):
        jobs = self.root / ".ycda" / "jobs"
        jobs.mkdir(parents=True)
        (jobs / "a.json").write_text(json.dumps({
            "id": "a", "status": "complete", "phase": "done", "role": "R",
            "goal": "G", "createdAt": "2026-01-01T00:00:00Z",
        }), encoding="utf-8")

        result, output, _ = self.run_agent("status", "--jobs")

        self.assertEqual(result, 0)
        record = json.loads(output.strip().splitlines()[-1])
        self.assertEqual(record["id"], "a")
        self.assertEqual(record["status"], "complete")

    def test_status_jobs_reports_no_jobs(self):
        result, output, _ = self.run_agent("status", "--jobs")
        self.assertEqual(result, 0)
        self.assertEqual(output.strip(), "No jobs found.")

    def test_status_jobs_rejects_corrupt_record(self):
        jobs = self.root / ".ycda" / "jobs"
        jobs.mkdir(parents=True)
        (jobs / "broken.json").write_text("{not json", encoding="utf-8")
        result, _, error = self.run_agent("status", "--jobs")
        self.assertEqual(result, 1)
        self.assertIn("Invalid job record broken.json", error)

    @unittest.skipUnless(hasattr(os, "sched_getaffinity"), "Linux CPU affinity required")
    def test_cpu_limit_uses_available_cores(self):
        with mock.patch("ycda.os.sched_getaffinity", return_value={2, 4}), \
                mock.patch("ycda.os.sched_setaffinity") as set_affinity:
            ycda.apply_limits({**ycda.DEFAULTS, "cpu": 1})
        set_affinity.assert_called_once_with(0, {2})

    def test_config_symlink_cannot_escape_project(self):
        with tempfile.TemporaryDirectory() as outside:
            (self.root / ".ycda").symlink_to(outside, target_is_directory=True)
            self.assertEqual(self.run_agent("off")[0], 1)
            self.assertFalse((Path(outside) / "config.json").exists())


if __name__ == "__main__":
    unittest.main()
