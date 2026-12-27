from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
CLIENT_FULL_WF = ROOT / ".github/workflows/loginom-client-full.yml"
TEST_WF = ROOT / ".github/workflows/test.yml"


def _step_block(text, step_name):
    marker = f"- name: {step_name}"
    start = text.index(marker)
    rest = text[start + len(marker):]
    next_step = re.search(r"\n      - name: ", rest)
    return rest[: next_step.start()] if next_step else rest


class CiClientFullWorkflowTest(unittest.TestCase):
    def test_client_full_workflow_triggers_on_runtime_src(self):
        text = CLIENT_FULL_WF.read_text(encoding="utf-8")
        self.assertIn('"packages/loginom-runtime/src/**"', text)
        self.assertIn('"packages/loginom-runtime/client/**"', text)
        self.assertIn('".github/workflows/loginom-client-full.yml"', text)

    def test_test_workflow_runs_browser_and_managed_signal_vm_tests(self):
        text = TEST_WF.read_text(encoding="utf-8")
        step = _step_block(text, "Verify Loginom workspace address and native link contracts")
        self.assertIn("test/connection-check.test.mjs", step)
        self.assertIn("client/test/login-browser-signals.test.mjs", step)
        self.assertIn("client/test/managed-signal-order.test.mjs", step)

    def test_changes_studio_scoped_does_not_include_runtime_src(self):
        text = TEST_WF.read_text(encoding="utf-8")
        match = re.search(r"allowed = \((.*?)\)", text, re.DOTALL)
        self.assertIsNotNone(match)
        self.assertNotIn("packages/loginom-runtime/src/", match.group(1))


if __name__ == "__main__":
    unittest.main()
