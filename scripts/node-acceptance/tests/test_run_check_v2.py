import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


SPEC = importlib.util.spec_from_file_location(
    "run_check",
    Path(__file__).resolve().parents[1] / "run-check.py",
)
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class RunCheckV2Tests(unittest.TestCase):
    def test_model_profile_config_supports_terra_high_and_sol_medium(self):
        sol = runner.model_profile_config("openai/gpt-6.1-sol", "medium")
        self.assertEqual(
            sol["provider"]["openai"]["models"]["gpt-6.1-sol"]["variants"],
            {"medium": {"reasoningEffort": "medium"}},
        )
        terra = runner.model_profile_config("openai/gpt-6.1-terra", "high")
        model = terra["provider"]["openai"]["models"]["gpt-6.1-terra"]
        self.assertEqual(model["variants"], {"high": {"reasoningEffort": "high"}})
        self.assertTrue(model["reasoning"])
        self.assertTrue(model["tool_call"])
        self.assertEqual(model["limit"], {"context": 400000, "output": 128000})

        with self.assertRaisesRegex(ValueError, "UNSUPPORTED_MODEL"):
            runner.model_profile_config("anthropic/unknown-model", "high")

    def test_validate_stand_url_requires_app_path_for_local_stands_and_matches_expected(self):
        self.assertEqual(
            runner.validate_stand_url("http://127.0.0.1:18530/app/", "http://127.0.0.1:18530/app/"),
            "http://127.0.0.1:18530/app/",
        )
        self.assertEqual(
            runner.validate_stand_url("https://app.loginom.ai"),
            "https://app.loginom.ai",
        )
        with self.assertRaisesRegex(ValueError, "LOGINOM_STAND_URL_PATH_REQUIRED"):
            runner.validate_stand_url("http://127.0.0.1:18530/")
        with self.assertRaisesRegex(ValueError, "LOGINOM_STAND_URL_MISMATCH"):
            runner.validate_stand_url("http://127.0.0.1:18531/app/", "http://127.0.0.1:18530/app/")
        with self.assertRaisesRegex(ValueError, "LOGINOM_URL_INVALID"):
            runner.validate_stand_url("http://user:pass@127.0.0.1:18530/app/")

    def test_compute_build_sha256_hashes_manifest_and_binary(self):
        with tempfile.TemporaryDirectory() as directory:
            build = Path(directory)
            manifest = build / "cli-manifest.json"
            manifest.write_text('{"metadata":{"sourceCommit":"' + "a" * 40 + '"}}\n', encoding="utf-8")
            binary = build / "bin/loginom-ai-agent-cli"
            binary.parent.mkdir()
            binary.write_bytes(b"fake-cli-binary")

            expected = hashlib.sha256()
            expected.update(manifest.read_bytes())
            expected.update(b"\0")
            expected.update(binary.read_bytes())

            digest = runner.compute_build_sha256(build)
            self.assertEqual(digest, expected.hexdigest())

    def test_save_confirmed_rejects_mismatched_path_and_save_as_without_path(self):
        package = "/own/dw.lgp"
        self.assertTrue(runner.save_confirmed({}, {
            "status": "SUCCEEDED",
            "action_key": "package.save_as",
            "output": {"save_completed": True, "package_ref": {"kind": "package", "path": package, "active_identity": package}},
        }, package))
        for bad in (
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True}},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True, "path": "/other.lgp"}},
            {"status": "SUCCEEDED", "action_key": "package.save_checkpoint", "output": {
                "save_completed": True,
                "package_ref": {"kind": "package", "path": "/other.lgp", "active_identity": "/other.lgp"},
            }},
            {"status": "SUCCEEDED", "action_key": "package.save_checkpoint", "output": {
                "save_completed": True,
                "package_ref": {"kind": "package", "path": package, "active_identity": "/other.lgp"},
            }},
        ):
            with self.subTest(bad=bad):
                self.assertFalse(runner.save_confirmed({}, bad, package))

    def test_pair_login_and_secret_check_protect_dw_password(self):
        cfg = {
            "package_directory": "/own",
            "loginom": {"username": "tester", "password": "studio-password", "url": "http://127.0.0.1:18530/app/"},
            "dw_password": "isolated-dw-password",
            "external_secrets": ["extra-dw-token"],
        }
        login = runner.pair_login(copy.deepcopy(cfg), "reviewer.json", expected_url="http://127.0.0.1:18530/app/")
        self.assertEqual(login["package_directory"], "/own")
        self.assertEqual(login["external_secrets"], ["isolated-dw-password", "extra-dw-token"])
        with self.assertRaisesRegex(AssertionError, "SECRET_IN_RESULT"):
            runner.check_result_secrets({"detail": "leaked isolated-dw-password"}, login["external_secrets"])
        runner.check_result_secrets({"detail": "clean"}, login["external_secrets"])

    def test_arguments_accept_reviewer_terra_budget_and_sha256(self):
        sha256 = "f" * 64
        args = runner.arguments([
            "start",
            "--head", "a" * 40,
            "--scenarios", "dw-import",
            "--pair", "/tmp/pair",
            "--role", "reviewer",
            "--model", "openai/gpt-6.1-terra",
            "--variant", "high",
            "--build-sha256", sha256,
            "--expected-url", "http://127.0.0.1:18530/app/",
            "--batch-budget-seconds", "28800",
            "--model-timeout", "7200",
        ])
        self.assertEqual(args.role, "reviewer")
        self.assertEqual(args.model, "openai/gpt-6.1-terra")
        self.assertEqual(args.variant, "high")
        self.assertEqual(args.build_sha256, sha256)
        self.assertEqual(args.expected_url, "http://127.0.0.1:18530/app/")
        self.assertEqual(args.batch_budget_seconds, 28800)
        self.assertEqual(args.model_timeout, 7200)

    def test_should_skip_csv_export_for_external_effects(self):
        self.assertTrue(runner.should_skip_csv_export({"no_csv": True}, {}))
        self.assertTrue(runner.should_skip_csv_export({}, {"external_effects": {"kind": "dw_write"}}))
        self.assertFalse(runner.should_skip_csv_export({}, {}))

    def test_local_url_without_app_rejected_even_without_expected_url_and_save_checkpoint_requires_path(self):
        with self.assertRaisesRegex(ValueError, "LOGINOM_STAND_URL_PATH_REQUIRED"):
            runner.pair_login(
                {"package_directory": "/own", "loginom": {"username": "u", "url": "http://127.0.0.1:18530/"}},
                "reviewer.json",
            )
        self.assertFalse(runner.save_confirmed({}, {
            "status": "SUCCEEDED",
            "action_key": "package.save_checkpoint",
            "output": {"save_completed": True},
        }, "/own/dw.lgp"))

    def test_secret_checks_catch_json_escaped_secrets_and_scrub_failure_journal(self):
        tricky = 'p"a\\ss'
        with self.assertRaisesRegex(AssertionError, "SECRET_IN_RESULT"):
            runner.check_result_secrets({"detail": f"bad {tricky}"}, [tricky])
        with self.assertRaisesRegex(AssertionError, "SECRET_IN_RESULT"):
            runner.check_text_secrets(f"raw {tricky}", [tricky])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = runner.Runner.__new__(runner.Runner)
            instance.report = {"phase": "cold"}
            instance.external_secrets = [tricky]
            result = {"scenario": "dw-export"}
            instance.failure(result, RuntimeError(f"boom {tricky}"), root)
            self.assertEqual(result["failure_class"], "SECRET_IN_RESULT")
            self.assertNotIn(tricky, result["detail"])
            self.assertNotIn(tricky, (root / "dw-export-checks.jsonl").read_text(encoding="utf-8"))

    def test_runner_budget_scales_with_run_count_and_scrubs_cli_bundle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            runner.write(root / "request.json", {"model_timeout": 7200, "batch_budget_seconds": 8100})
            runner.write(root / "results.json", {
                "started": 1000.0,
                "runs": [{"scenario": "a"}, {"scenario": "b"}, {"scenario": "c"}],
            })
            import os
            from unittest.mock import patch
            with patch.dict(os.environ, {"LOGINOM_AI_AGENT_CLI_BUNDLE": "/evil/bundle", "CODEX_SECRET": "x"}):
                instance = runner.Runner(root)
            self.assertEqual(instance.deadline, 1000.0 + 7200 * 3 + 900)
            self.assertNotIn("LOGINOM_AI_AGENT_CLI_BUNDLE", instance.env)
            self.assertNotIn("CODEX_SECRET", instance.env)

    def test_arguments_honors_run_check_variant_env(self):
        from unittest.mock import patch
        with patch.object(runner, "MODEL", "openai/gpt-6.1-sol"), patch.object(runner, "VARIANT", "low"):
            args = runner.arguments(["start", "--head", "a" * 40, "--scenarios", "s1", "--pair", "/tmp/pair"])
        self.assertEqual(args.variant, "low")

    def test_external_effects_model_returns_without_csv_or_unbound_actual(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            case = root / "cases/dw-export"
            (case / "data").mkdir(parents=True)
            (case / "task.md").write_text("Загрузи данные в Product.", encoding="utf-8")
            (case / "oracle.py").write_text("print('ok')\n", encoding="utf-8")
            runner.write(case / "expected.json", {
                "package_path": "/own/dw.lgp",
                "nodes": [{"type": "exports.warehouse"}],
                "outputs": [],
                "external_effects": {
                    "kind": "dw_write",
                    "target_node_type": "exports.warehouse",
                    "cold_execute_forbidden": True,
                    "expected_write_count": 1,
                    "before": {"A": "10"},
                    "after": {"A": "5"},
                },
            })
            folder, workspace, profile = root / "run", root / "workspace", root / "profile"
            folder.mkdir()
            workspace.mkdir()
            profile.mkdir()
            runner.write(profile / "saved-package-cleanup.json", {
                "package_closed": True, "logged_out": True, "unsaved_changes_discarded": False,
            })
            runner.write(profile / "runtime-close-1.json", {"closed_ack": True})
            event = {"type": "tool_use", "sessionID": "s", "part": {"tool": "loginom_dock_action_run", "state": {
                "status": "completed",
                "output": json.dumps({
                    "status": "SUCCEEDED",
                    "action_key": "package.save_as",
                    "output": {"save_completed": True, "package_ref": {"kind": "package", "path": "/test/dw.lgp", "active_identity": "/test/dw.lgp"}},
                }),
            }}}
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.current = root, {}, {}
            instance.options = {"cases": str(case.parent)}
            def fake_phase(name, command, *args, **kwargs):
                if name == "model":
                    (folder / "model.stdout").write_text(json.dumps(event) + "\n", encoding="utf-8")
            with patch.object(instance, "phase", side_effect=fake_phase):
                res = instance.model("dw-export", folder, profile, workspace, "/test/dw.lgp", {"package_directory": "/test"}, root / "build")
            self.assertEqual(res[2:], (None, None))
            self.assertEqual(instance.current["save"], "PASS")
            self.assertEqual(instance.current["csv"], "— (external)")
            self.assertNotIn("CSV", (folder / "task.md").read_text(encoding="utf-8"))

    def test_runner_propagates_cold_error_code_into_failure_class(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "pair").mkdir()
            runner.write(root / "pair/reviewer.json", {
                "package_directory": "/test",
                "loginom": {"username": "rev", "password": "reviewer-secret-pw", "url": "http://127.0.0.1:18530/app/"},
            })
            runner.write(root / "request.json", {
                "pair": str(root / "pair"), "cold": True, "role": "reviewer",
                "model": "openai/gpt-6.1-terra", "variant": "high",
                "expected_url": "http://127.0.0.1:18530/app/",
            })
            import time
            runner.write(root / "results.json", {
                "head": "a" * 40, "tree": "b" * 40, "started": time.time(), "phase": "build",
                "runs": [{"scenario": "s1", "status": "PENDING"}],
            })
            instance = runner.Runner(root)
            fake_build = root / "build"
            (fake_build / "resources/loginom").mkdir(parents=True)
            def fake_phase(name, command, folder, **kwargs):
                instance.report["phase"] = name
                if name == "setup":
                    (folder / "profile/data").mkdir(parents=True)
                    (folder / "profile/config").mkdir(parents=True)
                    runner.write(folder / "setup.stdout", {"browser": {"state": "verified"}})
                elif name == "cold":
                    (folder / "cold").mkdir(parents=True, exist_ok=True)
                    runner.write(folder / "cold/result.json", {"status": "FAIL", "error": "COLD_EXPORT_REEXECUTION_FORBIDDEN"})
                    raise AssertionError(f"cold exit=1: {folder / 'cold.stderr'}:1")
            fake_auth = root / "auth.json"
            fake_auth.write_text("{}", encoding="utf-8")
            with patch.object(runner, "AUTH", fake_auth), \
                 patch.object(instance, "build", return_value=fake_build), \
                 patch.object(instance, "model", return_value=("sid", {"outputs": []}, None, None)), \
                 patch.object(runner, "scenario", return_value={"no_csv": True, "base": None}), \
                 patch.object(instance, "phase", side_effect=fake_phase):
                instance.run()
            self.assertEqual(instance.report["runs"][0]["failure_class"], "COLD_EXPORT_REEXECUTION_FORBIDDEN")


if __name__ == "__main__":
    unittest.main()
