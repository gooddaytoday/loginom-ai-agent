import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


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
            expected.update(b"bin/loginom-ai-agent-cli")
            expected.update(b"\0")
            expected.update(binary.read_bytes())

            digest = runner.compute_build_sha256(build)
            self.assertEqual(digest, expected.hexdigest())

    def test_save_confirmed_requires_exact_package_path_binding(self):
        package = "/own/dw.lgp"
        for good in (
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {
                "save_completed": True,
                "package_ref": {"kind": "package", "path": package, "active_identity": package},
            }},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {
                "save_completed": True, "path": package,
            }},
            {"status": "SUCCEEDED", "action_key": "package.save_checkpoint", "output": {
                "save_completed": True, "package_ref": {"kind": "package", "path": package},
            }},
            {"status": "SUCCEEDED", "action_key": "package.save_checkpoint", "output": {
                "save_completed": True, "package_ref": {"active_identity": package},
            }},
        ):
            with self.subTest(good=good):
                self.assertTrue(runner.save_confirmed({}, good, package))
        for bad in (
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True}},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True, "package_ref": {}}},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True, "package_ref": {"kind": "package"}}},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {"save_completed": True, "package_ref": "bad"}},
            {"status": "SUCCEEDED", "action_key": "package.save_as", "output": {
                "save_completed": True, "package_ref": {"kind": "other", "path": package},
            }},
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
            "dw_connection_string": "db.example.test/18531:/var/tmp/example.fdb",
            "dw_user": "TEST_USER",
            "dw_password": "isolated-dw-password",
            "external_secrets": ["extra-dw-token"],
        }
        login = runner.pair_login(copy.deepcopy(cfg), "reviewer.json", expected_url="http://127.0.0.1:18530/app/")
        self.assertEqual(login["package_directory"], "/own")
        self.assertEqual(login["dw_connection_string"], cfg["dw_connection_string"])
        self.assertEqual(login["dw_user"], "TEST_USER")
        self.assertEqual(login["dw_character_set"], "UTF8")
        self.assertEqual(login["dw_password"], "isolated-dw-password")
        self.assertEqual(login["external_secrets"], ["isolated-dw-password", "extra-dw-token"])
        with self.assertRaisesRegex(RuntimeError, "SECRET_IN_RESULT"):
            runner.check_result_secrets({"detail": "leaked isolated-dw-password"}, login["external_secrets"])
        runner.check_result_secrets({"detail": "clean"}, login["external_secrets"])

    def test_pair_login_validates_public_dw_fields_without_echoing_invalid_values(self):
        config = {"username": "tester", "package_directory": "/test"}
        self.assertEqual(
            runner.pair_login({**config, "dw_character_set": "WIN1251"}, "worker.json")["dw_character_set"],
            "WIN1251",
        )
        for field in ("dw_connection_string", "dw_user", "dw_character_set"):
            for value in (42, None, "invalid\nvalue", "invalid\x7fvalue"):
                with self.subTest(field=field, value=value):
                    with self.assertRaisesRegex(ValueError, field):
                        runner.pair_login({**config, field: value}, "worker.json")
        for value in (
            "db.example.test:/var/tmp/example.fdb?PASSWORD = test-secret-value",
            "firebird://TEST_USER:test-secret-value@db.example.test/example.fdb",
            "TEST_USER:test-secret-value@db.example.test/18531:/var/tmp/example.fdb",
        ):
            with self.subTest(value=value):
                with self.assertRaisesRegex(ValueError, "dw_connection_string") as exc:
                    runner.pair_login({**config, "dw_connection_string": value}, "worker.json")
                self.assertNotIn("test-secret-value", str(exc.exception))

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

    def test_local_url_without_app_rejected_even_without_expected_url_and_save_checkpoint_allows_legacy_receipt(self):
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
        self.assertTrue(runner.save_confirmed({}, {
            "status": "SUCCEEDED",
            "action_key": "package.save_checkpoint",
            "output": {"save_completed": True, "path": "/own/dw.lgp"},
        }, "/own/dw.lgp"))
        self.assertTrue(runner.save_confirmed({}, {
            "status": "SUCCEEDED",
            "action_key": "package.save_checkpoint",
            "output": {"save_completed": True, "package_ref": {"kind": "package", "path": "/own/dw.lgp"}},
        }, "/own/dw.lgp"))
        self.assertFalse(runner.save_confirmed({}, {
            "status": "SUCCEEDED",
            "action_key": "package.save_checkpoint",
            "output": {"save_completed": True, "path": "/other.lgp"},
        }, "/own/dw.lgp"))

    def test_secret_checks_catch_json_escaped_secrets_and_scrub_failure_journal(self):
        tricky = 'пароль"\\секрет'
        with self.assertRaisesRegex(RuntimeError, "SECRET_IN_RESULT"):
            runner.check_result_secrets({"detail": f"bad {tricky}"}, [tricky])
        with self.assertRaisesRegex(RuntimeError, "SECRET_IN_RESULT"):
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

    def _run_automated_audit_case(self, *, before_snap, after_snap, after_cold_snap, write_count_query="SELECT 'CNT', COUNT(*) FROM log_tbl;\n", include_config=True, counts=(4, 5, 5), extra_scenarios=(), fail_after_model=False, use_demo_expected=False, post_failure_snap=None, post_failure_count=None, fail_phase=None):
        import time
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            src = root / "cases/dw-export"
            src.mkdir(parents=True)
            effect = {
                "kind": "dw_write",
                "target_node_type": "exports.warehouse",
                "cold_execute_forbidden": True,
                "expected_write_count": 1,
                "before": {"A": "10", "B": "20"},
                "after": {"A": "5", "B": "20", "C": "7"},
            }
            expected = {"package_path": "/own/dw.lgp", "nodes": [{"type": "exports.warehouse"}], "outputs": [], "external_effects": effect}
            if use_demo_expected:
                runner.write(src / "expected-demo.json", expected)
                (src / "task.md").write_text("demo", encoding="utf-8")
            else:
                runner.write(src / "expected.json", expected)
            (root / "pair").mkdir()
            worker_cfg = {
                "package_directory": "/test",
                "loginom": {"username": "wrk", "password": "worker-secret-login", "url": "http://127.0.0.1:18530/app/"},
            }
            if include_config:
                worker_cfg["external_audit"] = {
                    "db_spec": "127.0.0.1/18530:/srv/dw.fdb",
                    "db_file": "/srv/dw.fdb",
                    "backup_file": "/srv/dw.fbk",
                    "user": "SYSDBA",
                    "password": "isolated-dw-password",
                    "query": "SELECT k, v FROM t;\n",
                    "write_count_query": write_count_query,
                }
            runner.write(root / "pair/worker.json", worker_cfg)
            runner.write(root / "request.json", {
                "pair": str(root / "pair"), "cold": True, "role": "worker",
                "model": "openai/gpt-6.1-terra", "variant": "high",
                "expected_url": "http://127.0.0.1:18530/app/",
            })
            runs = [{"scenario": "dw-export", "status": "PENDING"}] + [{"scenario": s, "status": "PENDING"} for s in extra_scenarios]
            runner.write(root / "results.json", {
                "head": "a" * 40, "tree": "b" * 40, "started": time.time(), "phase": "build",
                "runs": runs,
            })
            instance = runner.Runner(root)
            fake_build = root / "build"
            (fake_build / "resources/loginom/bin").mkdir(parents=True)
            fake_auth = root / "auth.json"
            fake_auth.write_text("{}", encoding="utf-8")
            phases = []
            generated_audit = {}
            def fake_model(step, stage, *args, **kwargs):
                phases.append("model")
                # Real createNodeOperationRunner shape: apply returns running, wait returns top-level execution.
                apply_ev = {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-1", "target": {"type": "exports.warehouse"}},
                    "output": json.dumps({"operation_id": "op-1", "state": "running"}),
                }}}
                wait_ev = {"type": "tool_use", "part": {"tool": "loginom_dock_node_wait", "state": {
                    "input": {"operation_id": "op-1"},
                    "output": json.dumps({"operation_id": "op-1", "status": "SUCCEEDED", "execution": {"status": "completed", "execution_id": "exec-1"}}),
                }}}
                (stage / "model.stdout").write_text(json.dumps(apply_ev) + "\n" + json.dumps(wait_ev) + "\n", encoding="utf-8")
                if fail_after_model:
                    raise RuntimeError("MODEL_POST_ERROR")
                return "sid", expected, None, None
            def fake_phase(name, command, folder, **kwargs):
                instance.report["phase"] = name
                phases.append(name)
                if fail_phase is not None and name == fail_phase:
                    raise RuntimeError(f"FAIL_{name}")
                if name == "setup":
                    (folder / "profile/data").mkdir(parents=True)
                    (folder / "profile/config").mkdir(parents=True)
                    runner.write(folder / "setup.stdout", {"browser": {"state": "verified"}})
                elif name == "dw-reset":
                    self.assertEqual(kwargs["env"]["ISC_PASSWORD"], "isolated-dw-password")
                    self.assertNotIn("isolated-dw-password", " ".join(map(str, command)))
                elif name == "dw-snapshot-before":
                    runner.write(folder / "dw-before.json", before_snap)
                elif name == "dw-count-before":
                    runner.write(folder / "dw-count-before.json", {"CNT": str(counts[0])})
                elif name == "dw-snapshot-after":
                    runner.write(folder / "dw-after.json", after_snap)
                elif name == "dw-count-after":
                    runner.write(folder / "dw-count-after.json", {"CNT": str(counts[1])})
                elif name == "cold":
                    audit_path = Path(command[command.index("--external-audit") + 1])
                    generated_audit.update(runner.read(audit_path))
                    (folder / "cold").mkdir(parents=True, exist_ok=True)
                    runner.write(folder / "cold/result.json", {
                        "status": "PASS", "settingsReapplied": False,
                        "cleanup": {"package_closed": True, "logged_out": True},
                        "external_write_audit": {"status": "PASS", "cold_exports_executed": 0, "write_count": generated_audit["write_count"]},
                    })
                elif name == "dw-snapshot-after-cold":
                    runner.write(folder / "dw-after-cold.json", after_cold_snap)
                elif name == "dw-count-after-cold":
                    runner.write(folder / "dw-count-after-cold.json", {"CNT": str(counts[2])})
                elif name == "dw-snapshot-post-failure" and post_failure_snap is not None:
                    runner.write(folder / "dw-post-failure.json", post_failure_snap)
                elif name == "dw-count-post-failure" and post_failure_count is not None:
                    runner.write(folder / "dw-count-post-failure.json", {"CNT": str(post_failure_count)})
            with patch.object(runner, "AUTH", fake_auth), \
                 patch.object(instance, "build", return_value=fake_build), \
                 patch.object(instance, "model", side_effect=fake_model), \
                 patch.object(runner, "scenario", return_value={"source": src, "prompt": src / "task.md", "base": None, "no_csv": True}), \
                 patch.object(instance, "phase", side_effect=fake_phase):
                instance.run()
            return instance.report["runs"], phases, generated_audit, instance.external_secrets

    def test_automated_external_audit_cycle_and_write_count_query(self):
        runs, phases, audit, secrets = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
        )
        run = runs[0]
        self.assertEqual(phases, ["setup", "dw-reset", "dw-snapshot-before", "dw-count-before", "model", "dw-snapshot-after", "dw-count-after", "cold", "dw-snapshot-after-cold", "dw-count-after-cold"])
        self.assertEqual(run["status"], "PASS")
        self.assertEqual(run["external_write_audit"], "PASS")
        self.assertEqual(run["cold_exports_executed"], 0)
        self.assertEqual(run["external_audit_source"], "automated")
        self.assertEqual(audit["write_count"], 1)
        self.assertEqual(audit["source"], "automated")
        self.assertIn("isolated-dw-password", secrets)

    def test_automated_external_audit_fail_closed_cases(self):
        runs_before, phases_before, _, _ = self._run_automated_audit_case(
            before_snap={"A": "99", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
        )
        self.assertEqual(runs_before[0]["failure_class"], "EXTERNAL_BEFORE_MISMATCH")
        self.assertNotIn("model", phases_before)

        runs_cold, phases_cold, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "999", "B": "20", "C": "7"},
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_cold[0]["failure_class"], "COLD_EXPORT_REEXECUTION_FORBIDDEN")
        self.assertEqual(runs_cold[0]["external_write_audit"], "FAIL")
        self.assertEqual(runs_cold[0]["cold_exports_executed"], 1)
        self.assertEqual(runs_cold[1]["status"], "NOT_RUN")
        self.assertEqual(runs_cold[1]["reason"], "STOP_ON_EXTERNAL_DB_DEFECT")
        self.assertEqual(phases_cold.count("dw-reset"), 1)

        runs_missing, phases_missing, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            include_config=False,
            use_demo_expected=True,
        )
        self.assertEqual(runs_missing[0]["failure_class"], "EXTERNAL_AUDIT_CONFIG_REQUIRED")
        self.assertNotIn("model", phases_missing)

        runs_post, phases_post, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            fail_after_model=True,
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_post[0]["failure_class"], "MODEL_POST_ERROR")
        self.assertIn("dw-snapshot-post-failure", phases_post)
        self.assertEqual(runs_post[0]["external_write_audit"], "FAIL")
        self.assertEqual(runs_post[1]["status"], "NOT_RUN")
        self.assertEqual(runs_post[1]["reason"], "STOP_ON_EXTERNAL_DB_DEFECT")
        self.assertEqual(phases_post.count("dw-reset"), 1)

        runs_dirty, phases_dirty, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            fail_after_model=True,
            post_failure_snap={"A": "999", "B": "20"},
            post_failure_count=5,
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_dirty[0]["failure_class"], "MODEL_POST_ERROR")
        self.assertEqual(runs_dirty[0]["external_write_audit"], "FAIL")
        self.assertEqual(runs_dirty[1]["status"], "NOT_RUN")
        self.assertEqual(runs_dirty[1]["reason"], "STOP_ON_EXTERNAL_DB_DEFECT")
        self.assertEqual(phases_dirty.count("dw-reset"), 1)

        runs_clean, phases_clean, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            fail_after_model=True,
            post_failure_snap={"A": "10", "B": "20"},
            post_failure_count=4,
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_clean[0]["failure_class"], "MODEL_POST_ERROR")
        self.assertIn("dw-count-post-failure", phases_clean)
        self.assertEqual(phases_clean.count("dw-reset"), 2)

        runs_reset_fail, phases_reset_fail, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            fail_phase="dw-reset",
            post_failure_snap={"A": "10", "B": "20"},
            post_failure_count=4,
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_reset_fail[0]["external_write_audit"], "FAIL")
        self.assertEqual(runs_reset_fail[1]["status"], "NOT_RUN")
        self.assertEqual(runs_reset_fail[1]["reason"], "STOP_ON_EXTERNAL_DB_DEFECT")
        self.assertEqual(phases_reset_fail.count("dw-reset"), 1)

        runs_cnt_fail, phases_cnt_fail, _, _ = self._run_automated_audit_case(
            before_snap={"A": "10", "B": "20"},
            after_snap={"A": "5", "B": "20", "C": "7"},
            after_cold_snap={"A": "5", "B": "20", "C": "7"},
            fail_phase="dw-count-before",
            post_failure_snap={"A": "10", "B": "20"},
            post_failure_count=4,
            extra_scenarios=("dw-export-2",),
        )
        self.assertEqual(runs_cnt_fail[0]["external_write_audit"], "FAIL")
        self.assertEqual(runs_cnt_fail[1]["status"], "NOT_RUN")
        self.assertEqual(runs_cnt_fail[1]["reason"], "STOP_ON_EXTERNAL_DB_DEFECT")
        self.assertEqual(phases_cnt_fail.count("dw-reset"), 1)

    def test_count_model_node_executions_supports_dock_operation_inspect(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            events = [
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-1", "target": {"type": "exports.warehouse"}},
                    "output": json.dumps({"operation_id": "op-1", "state": "running"}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_operation_inspect", "state": {
                    "input": {"operation_id": "op-1"},
                    "output": json.dumps({"output": {"state": "resolved", "outcome": {
                        "operation_id": "op-1", "status": "SUCCEEDED",
                        "execution": {"status": "completed", "execution_id": "ex-1"},
                    }}}),
                }}},
            ]
            (stage / "model.stdout").write_text("\n".join(json.dumps(e) for e in events) + "\n", encoding="utf-8")
            self.assertEqual(runner.count_model_node_executions(stage, "exports.warehouse"), 1)

    def test_count_model_node_executions_ignores_rejected_competing_apply(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            events = [
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-1", "target": {"type": "exports.warehouse"}},
                    "output": json.dumps({"operation_id": "op-1", "state": "running"}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-2", "target": {"type": "imports.text"}},
                    "output": json.dumps({"operation_id": "op-1", "phase": "request_rejected", "status": "NOT_APPLIED", "effect_possible": False}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_wait", "state": {
                    "input": {"operation_id": "op-1"},
                    "output": json.dumps({"operation_id": "op-1", "status": "SUCCEEDED", "execution": {"status": "completed", "execution_id": "ex-1"}}),
                }}},
            ]
            (stage / "model.stdout").write_text("\n".join(json.dumps(e) for e in events) + "\n", encoding="utf-8")
            self.assertEqual(runner.count_model_node_executions(stage, "exports.warehouse"), 1)

    def test_count_model_node_executions_uses_real_apply_wait_protocol(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            events = [
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-1", "target": {"type": "exports.warehouse"}},
                    "output": json.dumps({"operation_id": "op-1", "state": "running"}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_wait", "state": {
                    "input": {"operation_id": "op-1"},
                    "output": json.dumps({"operation_id": "op-1", "status": "SUCCEEDED", "execution": {"status": "completed", "execution_id": "ex-1"}}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_status", "state": {
                    "input": {"operation_id": "op-1"},
                    "output": json.dumps({"operation_id": "op-1", "status": "SUCCEEDED", "execution": {"status": "completed", "execution_id": "ex-1"}}),
                }}},
                {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                    "input": {"operation_id": "op-2", "target": {"type": "exports.warehouse"}},
                    "output": json.dumps({"operation_id": "op-2", "status": "SUCCEEDED", "execution": {"status": "not_requested"}}),
                }}},
            ]
            (stage / "model.stdout").write_text("\n".join(json.dumps(e) for e in events) + "\n", encoding="utf-8")
            self.assertEqual(runner.count_model_node_executions(stage, "exports.warehouse"), 1)

            events.append({"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                "input": {"operation_id": "op-3", "target": {"type": "exports.warehouse"}},
                "output": json.dumps({"operation_id": "op-3", "status": "FAILED", "effect_possible": True}),
            }}})
            (stage / "model.stdout").write_text("\n".join(json.dumps(e) for e in events) + "\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "EXTERNAL_WRITE_AMBIGUOUS_FAILURE"):
                runner.count_model_node_executions(stage, "exports.warehouse")

    def test_build_sha256_detects_tampered_resource_node_and_save_confirmed_rejects_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            build = Path(directory)
            node_bin = build / "resources/loginom/bin/node"
            node_bin.parent.mkdir(parents=True)
            node_bin.write_bytes(b"real-node")
            runner.write(build / "cli-manifest.json", {
                "format": "loginom-cli-artifact-v1",
                "metadata": {"sourceCommit": "a" * 40, "sourceDirty": False},
                "files": [{"path": "resources/loginom/bin/node", "sha256": hashlib.sha256(b"real-node").hexdigest(), "mode": 493}],
            })
            self.assertEqual(len(runner.compute_build_sha256(build)), 64)
            node_bin.write_bytes(b"evil-node")
            with self.assertRaisesRegex(ValueError, "BUILD_MANIFEST_TAMPERED"):
                runner.compute_build_sha256(build)

        self.assertFalse(runner.save_confirmed({}, {
            "status": "SUCCEEDED", "action_key": "package.save_as",
            "output": {"save_completed": True, "path": "/wrong.lgp", "package_ref": {"kind": "package", "path": "/own/dw.lgp", "active_identity": "/own/dw.lgp"}},
        }, "/own/dw.lgp"))

    def test_warehouse_scenarios_resolve_and_isc_env_is_scrubbed(self):
        import os
        from unittest.mock import patch
        imp = runner.scenario("imports-warehouse")
        exp = runner.scenario("exports-warehouse")
        self.assertTrue(imp["prompt"].is_file())
        self.assertTrue(exp["prompt"].is_file())
        self.assertTrue(imp["no_csv"])
        self.assertTrue(exp["no_csv"])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            runner.write(root / "request.json", {"model_timeout": 1800})
            runner.write(root / "results.json", {"started": 1000.0, "runs": [{"scenario": "s1"}]})
            with patch.dict(os.environ, {"ISC_PASSWORD": "inherited-db-secret", "ISC_USER": "SYSDBA"}):
                inst = runner.Runner(root)
            self.assertNotIn("ISC_PASSWORD", inst.env)
            self.assertNotIn("ISC_USER", inst.env)

    def _run_warehouse_case(self, root, case, *, cold=True, missing=None, blank=False, leak=False,
                            audit_shares_password=False, inherited_env=None):
        secret = "test-secret-value"
        stem = "LOGINOM_DW_SECRET_STAND"
        spec = runner.scenario(case)
        effect = runner.read(spec["source"] / "expected.json").get("external_effects")
        out = root / "run"
        out.mkdir()
        (root / "pair").mkdir()
        config = {
            "package_directory": "/test",
            "loginom": {"username": "tester", "password": "studio-password", "url": "https://app.loginom.ai"},
            "dw_connection_string": "db.example.test/18531:/var/tmp/example.fdb",
            "dw_user": "TEST_USER",
            "dw_password": secret,
            "external_audit": {
                "db_spec": "127.0.0.1/18531:/var/tmp/example.fdb",
                "db_file": "/var/tmp/example.fdb",
                "backup_file": "/var/tmp/example.fbk",
                "user": "TEST_AUDITOR",
                "password": "test-audit-value",
                "query": "SELECT k, v FROM t",
                "write_count_query": "SELECT COUNT(*) AS CNT FROM t",
            },
        }
        if missing:
            if blank:
                config[missing] = " "
            else:
                del config[missing]
        if audit_shares_password:
            config["external_audit"]["password"] = secret
        runner.write(root / "pair/worker.json", config)
        runner.write(out / "request.json", {
            "pair": str(root / "pair"), "cold": cold, "spacing": 0, "host_load_max": 10000,
        })
        runner.write(out / "results.json", {
            "head": "a" * 40, "tree": "b" * 40, "started": time.time(), "phase": "build",
            "runs": [{"scenario": case, "status": "PENDING"}],
        })
        with patch.dict(os.environ, {stem: "stale-test-value"}):
            os.environ.pop("LOGINOM_AI_AGENT_PERMISSION", None)
            os.environ.update(inherited_env or {})
            instance = runner.Runner(out)
        phases = []
        real_phase = instance.phase

        def fake_phase(name, command, folder, **kwargs):
            env = kwargs.get("env") or instance.env
            phases.append((name, command, env))
            if name == "setup":
                (folder / "profile/data").mkdir(parents=True)
                (folder / "profile/config").mkdir()
                runner.write(folder / "setup.stdout", {"browser": {"state": "verified"}})
            elif name == "fixture-oracle":
                real_phase(name, command, folder, **kwargs)
            elif name == "model":
                if leak:
                    real_phase(name, [sys.executable, "-c", (
                        "import os, sys; value = os.environ.get('LOGINOM_DW_SECRET_STAND', 'missing'); "
                        "print(value); print(value, file=sys.stderr)"
                    )], folder, **kwargs)
                profile = Path(env["LOGINOM_AI_AGENT_CLI_PROFILE"])
                runner.write(profile / "saved-package-cleanup.json", {"package_closed": True, "logged_out": True})
                runner.write(profile / "runtime-close-1.json", {"closed_ack": True})
                pkg = instance.current["package"]
                reply = {
                    "status": "SUCCEEDED", "action_key": "package.save_as",
                    "output": {
                        "save_completed": True,
                        "package_ref": {"kind": "package", "path": pkg, "active_identity": pkg},
                    },
                }
                events = [{"type": "tool_use", "sessionID": "s", "part": {
                    "tool": "loginom_dock_action_run", "state": {"status": "completed", "output": json.dumps(reply)},
                }}]
                if effect:
                    events.extend([
                        {"type": "tool_use", "part": {"tool": "loginom_dock_node_apply", "state": {
                            "input": {"operation_id": "op", "target": {"type": "exports.warehouse"}},
                            "output": json.dumps({"operation_id": "op", "state": "running"}),
                        }}},
                        {"type": "tool_use", "part": {"tool": "loginom_dock_node_wait", "state": {
                            "input": {"operation_id": "op"}, "output": json.dumps({
                                "operation_id": "op", "status": "SUCCEEDED",
                                "execution": {"status": "completed", "execution_id": "exec"},
                            }),
                        }}},
                    ])
                (folder / "model.stdout").write_text("".join(json.dumps(ev) + "\n" for ev in events))
            elif name.startswith("dw-snapshot-"):
                runner.write(command[command.index("--output") + 1], effect["before" if name.endswith("before") else "after"])
            elif name.startswith("dw-count-"):
                runner.write(command[command.index("--output") + 1], {"CNT": "0" if name.endswith("before") else "1"})
            elif name == "cold":
                result = {"status": "PASS", "settingsReapplied": False, "cleanup": {
                    "package_closed": True, "logged_out": True,
                }}
                if effect:
                    result["external_write_audit"] = {"status": "PASS", "cold_exports_executed": 0}
                (folder / "cold").mkdir()
                runner.write(folder / "cold/result.json", result)

        with patch.object(runner, "AUTH", root / "auth.json"), \
             patch.object(instance, "build", return_value=root / "fake-build"), \
             patch.object(instance, "phase", side_effect=fake_phase):
            instance.run()
        return instance, phases

    def test_warehouse_requires_cold_before_model(self):
        for case in ("imports-warehouse", "exports-warehouse"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory:
                instance, phases = self._run_warehouse_case(Path(directory), case, cold=False)
                result = runner.read(instance.out / "results.json")["runs"][0]
                self.assertEqual(result["status"], "FAIL", result)
                self.assertEqual(result["failure_class"], "WAREHOUSE_COLD_REQUIRED")
                self.assertEqual(phases, [])

    def test_warehouse_requires_all_connection_fields_before_model(self):
        for case in ("imports-warehouse", "exports-warehouse"):
            for field in ("dw_connection_string", "dw_user", "dw_password"):
                for blank in (False, True):
                    with self.subTest(case=case, field=field, blank=blank), tempfile.TemporaryDirectory() as directory:
                        instance, phases = self._run_warehouse_case(Path(directory), case, missing=field, blank=blank)
                        result = runner.read(instance.out / "results.json")["runs"][0]
                        self.assertEqual(result["failure_class"], "DW_CONNECTION_CONFIG_REQUIRED")
                        self.assertIn(field, result["detail"])
                        self.assertEqual(phases, [])

    def test_warehouse_rejects_non_linux_before_model(self):
        for platform in ("darwin", "win32"):
            for case in ("imports-warehouse", "exports-warehouse"):
                with self.subTest(platform=platform, case=case), tempfile.TemporaryDirectory() as directory:
                    with patch.object(runner.sys, "platform", platform):
                        instance, phases = self._run_warehouse_case(Path(directory), case)
                    report = instance.out / "results.json"
                    result = runner.read(report)["runs"][0]
                    self.assertEqual(result["status"], "FAIL", result)
                    self.assertEqual(result["failure_class"], "DW_LINUX_ONLY_REQUIRED")
                    self.assertEqual(phases, [])
                    self.assertNotIn("LOGINOM_DW_SECRET_STAND", instance.env)
                    self.assertNotIn("test-secret-value", report.read_text())

    def test_warehouse_export_stops_before_reset_if_audit_shares_model_password(self):
        with tempfile.TemporaryDirectory() as directory:
            instance, phases = self._run_warehouse_case(Path(directory), "exports-warehouse", audit_shares_password=True)
            result = runner.read(instance.out / "results.json")["runs"][0]
            self.assertEqual(result["failure_class"], "EXTERNAL_AUDIT_PASSWORD_MUST_BE_DISTINCT")
            self.assertEqual([name for name, _, _ in phases], ["setup"])

    def test_warehouse_runs_oracle_then_scopes_password_to_model_env(self):
        for case in ("imports-warehouse", "exports-warehouse"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                instance, phases = self._run_warehouse_case(root, case)
                result = runner.read(instance.out / "results.json")["runs"][0]
                phase_names = [name for name, _, _ in phases]
                self.assertEqual(result["status"], "PASS", result.get("detail"))
                self.assertEqual(result["cold"], "PASS")
                config_path = Path(result["profile"]) / "config/loginom-ai-agent.json"
                profile_config = runner.read(config_path)
                self.assertEqual(profile_config.get("permission"), {"bash": "deny"})
                for agent in ("build", "plan", "explore", "general"):
                    self.assertEqual(profile_config.get("agent", {}).get(agent), {"permission": {"bash": "deny"}}, agent)
                self.assertNotIn("LOGINOM_DW_SECRET_STAND", config_path.read_text())
                self.assertEqual(
                    profile_config["provider"],
                    runner.model_profile_config(instance.model_id, instance.model_variant)["provider"],
                )
                self.assertIn("test-secret-value", instance.external_secrets)
                self.assertNotIn("LOGINOM_DW_SECRET_STAND", instance.env)
                self.assertNotIn("LOGINOM_AI_AGENT_PERMISSION", instance.env)
                self.assertLess(phase_names.index("fixture-oracle"), phase_names.index("model"))
                self.assertLess(phase_names.index("model"), phase_names.index("cold"))
                for name, command, env in phases:
                    if name == "model":
                        self.assertEqual(env["LOGINOM_DW_SECRET_STAND"], "test-secret-value")
                        self.assertEqual(env["LOGINOM_AI_AGENT_PERMISSION"], '{"bash":"deny"}')
                        prompt = command[-1]
                        self.assertIn("db.example.test/18531:/var/tmp/example.fdb", prompt)
                        self.assertIn("TEST_USER", prompt)
                        self.assertIn("UTF8", prompt)
                        self.assertIn('auth.password_ref={"env":"LOGINOM_DW_SECRET_STAND"}', prompt)
                    else:
                        self.assertNotIn("LOGINOM_DW_SECRET_STAND", env)
                        self.assertNotIn("LOGINOM_AI_AGENT_PERMISSION", env)
                        self.assertNotIn("test-secret-value", env.values())
                    if name == "fixture-oracle":
                        self.assertEqual(command[-2:], [runner.scenario(case)["oracle"], "--check"])
                    if name == "cold":
                        self.assertNotIn("--csv", command)
                    if name.startswith("dw-"):
                        self.assertEqual(env["ISC_PASSWORD"], "test-audit-value")
                    self.assertNotIn("test-secret-value", " ".join(map(str, command)))
                for path in instance.out.rglob("*"):
                    if path.is_file() and not path.is_symlink():
                        self.assertNotIn(b"test-secret-value", path.read_bytes(), str(path))

    def test_warehouse_model_isolates_inherited_permissions_and_config(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inherited_managed = root / "inherited-managed"
            inherited_managed.mkdir()
            permissive_config = {"agent": {"build": {"permission": {"bash": "allow"}}}}
            config_path = inherited_managed / "loginom-ai-agent.json"
            runner.write(config_path, permissive_config)
            config_overrides = {
                "LOGINOM_AI_AGENT_CONFIG": str(config_path),
                "LOGINOM_AI_AGENT_CONFIG_CONTENT": json.dumps(permissive_config),
                "LOGINOM_AI_AGENT_CONFIG_DIR": str(inherited_managed),
                "OPENCODE_CONFIG": str(config_path),
                "OPENCODE_CONFIG_CONTENT": json.dumps(permissive_config),
                "OPENCODE_CONFIG_DIR": str(inherited_managed),
                "OPENCODE_PERMISSION": '{"bash":"allow"}',
            }
            inherited_env = dict(
                config_overrides,
                LOGINOM_AI_AGENT_PERMISSION='{"bash *":"allow"}',
                LOGINOM_AI_AGENT_TEST_MANAGED_CONFIG_DIR=str(inherited_managed),
            )
            instance, phases = self._run_warehouse_case(root, "imports-warehouse", inherited_env=inherited_env)
            result = runner.read(instance.out / "results.json")["runs"][0]
            self.assertEqual(result["status"], "PASS", result.get("detail"))
            model_env, = [env for name, _, env in phases if name == "model"]
            self.assertEqual(model_env["LOGINOM_AI_AGENT_PERMISSION"], '{"bash":"deny"}')
            self.assertTrue(config_overrides.keys().isdisjoint(model_env))
            model_folder = Path(result["profile"]).parent / "imports-warehouse"
            managed = Path(model_env["LOGINOM_AI_AGENT_TEST_MANAGED_CONFIG_DIR"])
            self.assertEqual(managed, model_folder / "dw-managed-config")
            self.assertEqual(list(managed.iterdir()), [])
            self.assertEqual({key: instance.env[key] for key in inherited_env}, inherited_env)
            self.assertNotIn("LOGINOM_DW_SECRET_STAND", instance.env)

    def test_non_warehouse_model_keeps_permissions_and_has_no_dw_secret(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder, workspace, profile = root / "run", root / "workspace", root / "profile"
            folder.mkdir()
            workspace.mkdir()
            (profile / "config").mkdir(parents=True)
            config = runner.model_profile_config("openai/gpt-6.1-sol")
            config["permission"] = {"bash": "ask"}
            config_path = profile / "config/loginom-ai-agent.json"
            runner.write(config_path, config)
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.options, instance.current = root, {}, {}
            instance.env = {"LOGINOM_AI_AGENT_PERMISSION": '{"bash":"ask"}'}

            def phase(name, *args, **kwargs):
                if name == "model":
                    self.assertEqual(runner.read(config_path), config)
                    self.assertEqual(kwargs["env"]["LOGINOM_AI_AGENT_PERMISSION"], '{"bash":"ask"}')
                    self.assertNotIn("LOGINOM_DW_SECRET_STAND", kwargs["env"])
                    raise InterruptedError

            with patch.object(instance, "phase", side_effect=phase), self.assertRaises(InterruptedError):
                instance.model("rest-error-descriptions", folder, profile, workspace, "/test/run.lgp",
                               {"package_directory": "/test"}, root / "build")

    def test_warehouse_password_in_model_output_is_redacted_and_fails_run(self):
        with tempfile.TemporaryDirectory() as directory:
            instance, phases = self._run_warehouse_case(Path(directory), "imports-warehouse", leak=True)
            result = runner.read(instance.out / "results.json")["runs"][0]
            self.assertEqual(result["failure_class"], "SECRET_IN_RESULT")
            self.assertNotIn("cold", [name for name, _, _ in phases])
            stage = instance.out / "imports-warehouse/imports-warehouse"
            for name in ("model.stdout", "model.stderr"):
                self.assertEqual((stage / name).read_text().strip(), "[REDACTED]")
            self.assertNotIn("test-secret-value", (instance.out / "results.json").read_text())

    def test_secret_collision_still_writes_finished_report_so_wait_never_hangs(self):
        from unittest.mock import patch
        import time
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "pair").mkdir()
            runner.write(root / "pair/worker.json", {
                "package_directory": "/test",
                "loginom": {"username": "tester", "password": "studio-password", "url": "http://127.0.0.1:18530/app/"},
                "dw_password": "worker",
            })
            runner.write(root / "request.json", {"pair": str(root / "pair"), "cold": False, "role": "worker"})
            runner.write(root / "results.json", {
                "head": "a" * 40, "tree": "b" * 40, "started": time.time(), "phase": "build",
                "runs": [{"scenario": "s1", "status": "PENDING"}],
            })
            inst = runner.Runner(root)
            fake_build = root / "build"
            (fake_build / "resources/loginom/bin").mkdir(parents=True)
            with patch.object(inst, "build", return_value=fake_build), \
                 patch.object(inst, "phase", side_effect=RuntimeError("boom worker")):
                inst.run()
            final = runner.read(root / "results.json")
            self.assertEqual(final["phase"], "complete")
            self.assertIsInstance(final["finished"], float)
            self.assertEqual(final["runs"][0]["failure_class"], "SECRET_IN_RESULT")

    def test_pair_login_adds_external_audit_password_to_secrets(self):
        login = runner.pair_login({
            "package_directory": "/own",
            "loginom": {"username": "wrk", "url": "http://127.0.0.1:18530/app/"},
            "external_audit": {"db_spec": "127.0.0.1/18530:/srv/dw.fdb", "password": "isolated-audit-secret"},
        }, "worker.json")
        with self.assertRaisesRegex(RuntimeError, "SECRET_IN_RESULT"):
            runner.check_result_secrets({"detail": "leaked isolated-audit-secret"}, login["external_secrets"])


if __name__ == "__main__":
    unittest.main()
