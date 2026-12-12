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

    def test_analysis_creates_linked_factor_reports_without_overwriting(self):
        (self.root / "README.md").write_text("Example", encoding="utf-8")
        (self.root / "test_app.py").write_text("", encoding="utf-8")
        self.assertEqual(self.run_agent("analyze")[0], 0)
        output = self.root / "ycda-analysis"
        index = (output / "README.md").read_text(encoding="utf-8")
        for section in ("technical", "behavioral", "business", "instructions"):
            self.assertIn(f"{section}/README.md", index)
            self.assertTrue((output / section / "README.md").is_file())
        self.assertIn("test_app.py", (output / "behavioral/README.md").read_text())
        self.assertEqual(self.run_agent("analyze")[0], 1)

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
