import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
WRAPPER = ROOT / "scripts/studio-capabilities/run-cli-attempt.sh"
ORCH_SKILL = ROOT / ".agents/skills/studio-orchestrator/SKILL.md"
STUDIO_PLAN = ROOT / "docs/plans/2026-12-02-studio-capabilities.md"


class RunCliAttemptHygieneTest(unittest.TestCase):
    def _run_wrapper(self, root, extra_flags, cmd, env):
        return subprocess.run(
            [str(WRAPPER), str(root), "5", *extra_flags, "--", *cmd],
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
        )

    def test_strips_multica_and_unrelated_env_while_allowing_explicit_pass_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_home = root / "home"
            qa_dir = fake_home / ".local/share/studio-qa"
            qa_dir.mkdir(parents=True)
            studio_cfg = qa_dir / "shared-18500-qa-r7.json"
            studio_cfg.write_text("{}", encoding="utf-8")

            env = {
                "PATH": os.environ["PATH"],
                "HOME": str(fake_home),
                "NO_PROXY": "localhost,127.0.0.1",
                "STUDIO_CONFIG": str(studio_cfg),
                "STUDIO_XSD_PATH": "/qa-r7/first.xsd",
                "STUDIO_XSD_SECOND_PATH": "/qa-r7/second.xsd",
                "STUDIO_XSD_THIRD_PATH": "/qa-r7/third.xsd",
                "STUDIO_REST_QA_CERT_PATH": "/qa-r7/client.crt",
                "STUDIO_REST_QA_KEY_PATH": "/qa-r7/client.key",
                "QA_SHELL_ENV_PRESERVED": "ok",
                "MULTICA_CLI_PATH": "/opt/multica/bin/multica",
                "MULTICA_ISSUE_ID": "LAB-8116",
                "MULTICA_API_TOKEN": "synthetic-token",
                "SECRET_OTHER": "should-be-dropped",
            }
            res = self._run_wrapper(
                root,
                ["--pass-env", "QA_SHELL_ENV_PRESERVED"],
                [
                    "python3",
                    "-c",
                    "import json, os; print(json.dumps(sorted(os.environ.keys())))",
                ],
                env,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            keys = json.loads(res.stdout)
            self.assertIn("QA_SHELL_ENV_PRESERVED", keys)
            self.assertIn("NO_PROXY", keys)
            self.assertIn("STUDIO_CONFIG", keys)
            self.assertIn("STUDIO_XSD_PATH", keys)
            self.assertIn("STUDIO_XSD_SECOND_PATH", keys)
            self.assertIn("STUDIO_XSD_THIRD_PATH", keys)
            self.assertIn("STUDIO_REST_QA_CERT_PATH", keys)
            self.assertIn("STUDIO_REST_QA_KEY_PATH", keys)
            self.assertNotIn("SECRET_OTHER", keys)
            self.assertFalse(any(k.upper().startswith("MULTICA_") for k in keys), keys)

            bad_pass = self._run_wrapper(root, ["--pass-env", "MULTICA_ISSUE_ID"], ["true"], env)
            self.assertEqual(bad_pass.returncode, 2, bad_pass.stderr)

    def test_rejects_lab_lgp_and_forbidden_studio_config_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_home = root / "home"
            forbidden_dir = fake_home / ".config/loginom-studio"
            forbidden_dir.mkdir(parents=True)
            forbidden_cfg = forbidden_dir / "designer.json"
            forbidden_cfg.write_text("{}", encoding="utf-8")
            link_cfg = root / "alias.json"
            link_cfg.symlink_to(forbidden_cfg)
            marker = root / "spawned"

            base_env = {"PATH": os.environ["PATH"], "HOME": str(fake_home)}
            for extra_flags, extra_env, args in (
                ([], {}, ["bash", "-c", 'touch "$1"', "f", str(marker), "/qa-r7/LAB-8116-B3.lgp"]),
                ([], {}, ["bash", "-c", 'touch "$1"', "f", str(marker), "Save to LAB-8116.lgp."]),
                ([], {}, ["bash", "-c", 'touch "$1"', "f", str(marker), "Check `LAB-8116.lgp`"]),
                ([], {}, ["bash", "-c", 'touch "$1"', "f", str(marker), "Открой «LAB-8116.lgp»"]),
                ([], {}, ["bash", "-c", 'touch "$1"', "f", str(marker), "Is LAB-8116.lgp?"]),
                ([], {"STUDIO_CONFIG": str(forbidden_cfg)}, ["touch", str(marker)]),
                ([], {"STUDIO_CONFIG": str(link_cfg)}, ["touch", str(marker)]),
                ([], {}, ["bash", "-c", "touch \"$1\"", "f", str(marker), str(forbidden_cfg)]),
                ([], {}, ["bash", "-c", "touch \"$1\"", "f", str(marker), ".config/loginom-studio/designer.json"]),
                ([], {}, ["bash", "-c", "touch \"$1\"", "f", str(marker), f"--config={link_cfg}"]),
                (["--pass-env", "EXTRA_CFG"], {"EXTRA_CFG": str(forbidden_cfg)}, ["touch", str(marker)]),
                (["--pass-env", "EXTRA_CFG"], {"EXTRA_CFG": str(link_cfg)}, ["touch", str(marker)]),
            ):
                res = self._run_wrapper(root, extra_flags, args, {**base_env, **extra_env})
                self.assertEqual(res.returncode, 2, f"{extra_flags} {args} {extra_env}: {res.stderr}")
                self.assertFalse(marker.exists())

            ok = self._run_wrapper(root, [], ["echo", "/qa-r7/qa-shell-env-b3-1735.lgp"], base_env)
            self.assertEqual(ok.returncode, 0, ok.stderr)

    def test_docs_specify_qa_env_allowlist_neutral_lgp_and_config_ban(self):
        for doc in (ORCH_SKILL, STUDIO_PLAN):
            text = doc.read_text(encoding="utf-8")
            for token in (
                "run-cli-attempt.sh",
                "MULTICA_*",
                "LAB-*",
                "$HOME/.config/loginom-studio/*",
            ):
                self.assertIn(token, text, f"{doc.name} missing {token}")


if __name__ == "__main__":
    unittest.main()
