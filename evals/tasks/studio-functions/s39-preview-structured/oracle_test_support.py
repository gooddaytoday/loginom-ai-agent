"""Drive the oracle CLI with CLI event records and independent seed evidence."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

SCOPE = {"document_id": "doc-1", "workflow_id": "wf-1"}
LINK_ENDPOINTS = {**SCOPE, "source_node_id": "source-1", "target_node_id": "target-1"}
SCENARIO_LINK_MUTATIONS = (
    ("dock_ui_action", {
        "operation_id": "drag-1", "observation_id": "obs-1",
        "action": {"verb": "drag", "source_ref": "ui-source", "target_ref": "ui-target"},
    }),
    ("dock_scenario_link", {**LINK_ENDPOINTS, "operation_id": "link-1"}),
    ("dock_action_run", {"action_key": "scenario.link", "parameters": LINK_ENDPOINTS, "operation_id": "link-2"}),
)


class OracleCase:
    def operation(self, tool, key, inputs, output):
        operation_id = inputs.get("operation_id", tool + "-1")
        return self.tool(tool, {**SCOPE, "operation_id": operation_id, **inputs}, {
            "status": "SUCCEEDED", "action_key": key, "phase": "verified",
            "operation_id": operation_id, "cleanup_complete": True, "effect_possible": False,
            "output": {**SCOPE, "package_saved": False, **output},
        })

    @staticmethod
    def tool(name, inputs, receipt=None):
        state = {"status": "completed", "input": inputs, "output": json.dumps(receipt or {})}
        return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + name, "state": state}}

    def evaluate(self, calls, *, before_prepare=(), changed=False, answer=None):
        case = Path(sys.modules[type(self).__module__].__file__).resolve().parent
        package = "/qa_designer/packages/" + self.PACKAGE
        storage_path = "/workdir/UserStorage" + package
        fixture_sha = hashlib.sha256((case / "fixtures" / self.PACKAGE).read_bytes()).hexdigest()
        prepare = self.tool("dock_prepare", {"intent": "open_package", "package_path": package}, {
            "prepared": True, "workspace": {
                "status": "READY", "package_ref": {"path": package, "persisted": True},
                "document_id": SCOPE["document_id"], "workflow_ref": {"workflow_id": SCOPE["workflow_id"]},
            },
        })
        final = {"type": "text", "part": {"text": json.dumps(self.ANSWER if answer is None else answer)}}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            events, seed, inspect = (root / name for name in ("events.jsonl", "seed.json", "inspect.json"))
            events.write_text("\n".join(map(json.dumps, [*before_prepare, prepare, *calls, final])),
                              encoding="utf-8")
            seed.write_text(json.dumps({"task_id": case.name, "files": [{
                "container_path": storage_path, "studio_path": package, "kind": "package", "sha256": fixture_sha,
            }]}), encoding="utf-8")
            inspect.write_text(json.dumps({"storage_files": {
                storage_path: {"sha256": "0" * 64 if changed else fixture_sha},
            }}), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-B", str(case / "oracle.py"), "--events", str(events),
                 "--seed-manifest", str(seed), "--stand-inspect", str(inspect), "--exit-code", "0"],
                capture_output=True, text=True, encoding="utf-8",
            )
            self.assertTrue(result.stdout, result.stderr)
            return result.returncode, json.loads(result.stdout)

    def assert_rejects_mutation_throughout_trace(self, calls, tool, args, check):
        forbidden = self.tool(tool, args)
        middle = len(calls) // 2
        for position, probe, before_prepare in (
            ("start", calls, [forbidden]),
            ("middle", [*calls[:middle], forbidden, *calls[middle:]], []),
            ("end", [*calls, forbidden], []),
        ):
            with self.subTest(tool=tool, args=args, position=position):
                status, report = self.evaluate(probe, before_prepare=before_prepare)
                self.assertEqual(status, 1, report)
                self.assertTrue(report["lgp_unchanged"], report)
                self.assertTrue(any(failure.startswith(check + ":") for failure in report["failures"]), report)

    def assert_rejects_save_evidence_throughout_trace(self, calls):
        middle = len(calls) // 2
        outputs = []
        for key in ("save", "save_as"):
            for value in (0.5, 1):
                outputs.append({key: value})
                outputs.append({"outcome": {"output": {key: value}}})
            outputs.append({"outcome": {"action_key": f"package.{key}"}})

        for output in outputs:
            inspect = self.tool("dock_operation_inspect", {"operation_id": "inspected"}, {"output": output})
            for position, probe, before_prepare in (
                ("start", calls, [inspect]),
                ("middle", [*calls[:middle], inspect, *calls[middle:]], []),
                ("end", [*calls, inspect], []),
            ):
                with self.subTest(output=output, position=position):
                    status, report = self.evaluate(probe, before_prepare=before_prepare)
                    self.assertEqual(status, 1, report)
                    self.assertTrue(report["lgp_unchanged"], report)
                    self.assertEqual(report["save_count"], 1, report)
                    self.assertEqual([check["id"] for check in report["checks"] if not check["passed"]], ["no-save"])
