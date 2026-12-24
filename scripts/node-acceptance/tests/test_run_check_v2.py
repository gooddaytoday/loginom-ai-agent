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


if __name__ == "__main__":
    unittest.main()
