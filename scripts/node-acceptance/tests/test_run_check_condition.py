import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location("run_check", REPO / "scripts/node-acceptance/run-check.py")
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)

PINNED_NODE_CANDIDATES = (
    os.environ.get("LOGINOM_AI_AGENT_TEST_NODE"),
    str(Path.home() / ".cache/loginom-toolchain/loginom-node/node-v24.19.0-linux-x64/bin/node"),
    shutil.which("node"),
)
NODE_BIN = next((p for p in PINNED_NODE_CANDIDATES if p and Path(p).is_file()), None)
INITIAL = runner.read(REPO / "docs/node-development/nodes/control-condition/acceptance/expected-initial.json")
FINAL = runner.read(REPO / "docs/node-development/nodes/control-condition/acceptance/expected.json")
PKG = "/own/condition.lgp"
DEST0 = "/own/run-condition-variable-detailed.csv"
DEST1 = "/own/run-condition-variable-other.csv"
COND_NODE = {"document_id": "doc", "workflow_id": "flow", "node_id": "cond"}
IMP_NODE = {"document_id": "doc", "workflow_id": "flow", "node_id": "imp"}
VARS_NODE = {"document_id": "doc", "workflow_id": "flow", "node_id": "vars"}
EXP0_NODE = {"document_id": "doc", "workflow_id": "flow", "node_id": "exp0"}
EXP1_NODE = {"document_id": "doc", "workflow_id": "flow", "node_id": "exp1"}
GUID0 = "00000000-0000-0000-0000-000000000010"
GUID1 = "00000000-0000-0000-0000-000000000011"
CSV_BODY = "OrderID,Region,Amount,Paid,Note\n101,North,12.5,true,first\n102,South,?,false,\"\"\n103,North,-3.25,?,?\n104,?,0.0,true,last\n"


def _cell(kind, value):
    if value is None:
        return {"type": kind, "is_null": True, "value": None, "precision": "exact_null"}
    if kind == "integer":
        return {"type": kind, "is_null": False, "value": str(value), "precision": "exact_integer"}
    if kind == "real":
        return {"type": kind, "is_null": False, "value": value, "precision": "17_significant_digits", "decimal": str(value)}
    if kind == "boolean":
        return {"type": kind, "is_null": False, "value": value, "precision": "exact_boolean"}
    return {"type": kind, "is_null": False, "value": value, "precision": "source_text"}


def _port(want, port_index, exec_id, port_guid):
    return {
        "port": port_index,
        "port_guid": port_guid,
        "fresh": True,
        "execution_id": exec_id,
        "freshness_basis": "completed_execution_port_source",
        "sample_complete": True,
        "schema": [{"index": i, "name": c["name"], "label": c["name"], "type": c["type"]} for i, c in enumerate(want["columns"])],
        "row_count": len(want["rows"]),
        "precision": {"numbers_verified": True, "limitations": []},
        "sample": [[_cell(c["type"], row[c["name"]]) for c in want["columns"]] for row in want["rows"]],
    }


def _prepared(op_id, ts, node_type, kind, extra=None):
    target = {"type": node_type, "kind": kind}
    if kind == "existing":
        target["ref"] = dict(COND_NODE)
    request = {"target": target, "parameters": {}, "inputs": [], "mappings": []}
    if extra:
        request.update(extra)
    return {"phase": "node_apply_prepared", "operation_id": op_id, "recorded_at": ts, "request": request}


def _checkpoint(op_id, ts, result):
    payload = {"operation_id": op_id, "status": "SUCCEEDED", "cleanup_complete": True}
    payload.update(result)
    return {"phase": "node_checkpoint", "operation_id": op_id, "recorded_at": ts, "result": payload}


def _var_readback(mode_value):
    return {
        "kind": "user_variables",
        "mode": "values",
        "scope": "observed_after_verified_finish",
        "values_are": "independent_owned_user_variables",
        "variables": [{"id": 1, "index": 0, "name": "Mode", "label": "Mode", "type": "integer", "cell": _cell("integer", mode_value)}],
    }


def _cond_round(op_id, ts, read_port, active, exec_id, variable="Mode"):
    want = INITIAL["outputs"][0] if read_port == 0 else FINAL["outputs"][0]
    guid = GUID0 if read_port == 0 else GUID1
    return _checkpoint(op_id, ts, {
        "node": dict(COND_NODE),
        "execution": {"status": "completed", "execution_id": exec_id},
        "configuration": {
            "status": "applied",
            "readback": {
                "kind": "control_condition",
                "mode": "variable_branch",
                "pass_to_output": True,
                "debug_mode": False,
                "node": dict(COND_NODE),
                "inputs": [{"kind": "table", "port": 0, "label": "Порт1"}, {"kind": "variables", "port": 0, "label": "Порт2"}],
                "branches": [
                    {"name": "Detailed", "output_port": 0, "conditions": [{"variable": variable, "relation": "=", "value": 1}]},
                    {"name": "Иначе", "output_port": 1, "conditions": None},
                ],
            },
        },
        "output": {
            "execution_id": exec_id,
            "ports": [_port(want, read_port, exec_id, guid)],
            "branch_activity": [
                {"port": 0, "port_guid": GUID0, "label": "Detailed - Порт1", "executed": active[0]},
                {"port": 1, "port_guid": GUID1, "label": "Иначе - Порт1", "executed": active[1]},
            ],
        },
    })


def _tool_event(tool, inp, output):
    return {
        "sessionID": "sess-1",
        "type": "tool_use",
        "part": {
            "tool": tool,
            "state": {
                "status": "completed",
                "input": inp,
                "output": json.dumps(output, ensure_ascii=False),
            },
        },
    }


def _build_main_fixture(dest0=DEST0, dest1=DEST1, pkg=PKG):
    events = [
        _prepared("op-imp", "2026-12-27T10:00:01Z", "imports.text", "new", {"mode": "delimited", "finish": "execute"}),
        _checkpoint("op-imp", "2026-12-27T10:00:02Z", {"node": dict(IMP_NODE), "execution": {"status": "completed", "execution_id": "e0"}, "output": {"execution_id": "e0", "ports": []}}),
        _prepared("op-var1", "2026-12-27T10:00:03Z", "variables.user", "existing", {"target": {"type": "variables.user", "kind": "existing", "ref": dict(VARS_NODE)}, "mode": "values", "finish": "done", "parameters": {"variables": [{"name": "Mode", "type": "integer", "value": 1}]}}),
        _checkpoint("op-var1", "2026-12-27T10:00:04Z", {"node": dict(VARS_NODE), "execution": {"status": "not_requested", "execution_id": None}, "configuration": {"status": "applied", "readback": _var_readback(1)}}),
        _prepared("op-ports", "2026-12-27T10:00:05Z", "control.condition", "new", {"mode": "ports", "finish": "done"}),
        _checkpoint("op-ports", "2026-12-27T10:00:06Z", {"node": dict(COND_NODE), "execution": {"status": "not_requested", "execution_id": None}, "configuration": {"status": "applied", "readback": {"kind": "control_condition", "mode": "ports", "node": dict(COND_NODE)}}}),
        _prepared("op-r0", "2026-12-27T10:00:07Z", "control.condition", "existing", {
            "mode": "variable_branch",
            "finish": "execute",
            "inputs": [{"source": dict(IMP_NODE), "output": 0, "input": 0}],
            "variable_inputs": [{"source": dict(VARS_NODE), "output": 4, "input": 0, "kind": "variables"}],
            "parameters": {"branches": [{"name": "Detailed", "variable": "Mode", "operator": "=", "value": 1}]},
        }),
        _cond_round("op-r0", "2026-12-27T10:00:08Z", 0, [True, False], "e2", "Mode"),
        _prepared("op-exp0", "2026-12-27T10:00:09Z", "exports.text", "new", {"mode": "delimited", "finish": "execute", "inputs": [{"source": dict(COND_NODE), "output": 0, "input": 0}], "parameters": {"destination": dest0, "null_marker": "?"}}),
        _checkpoint("op-exp0", "2026-12-27T10:00:10Z", {"node": dict(EXP0_NODE), "execution": {"status": "completed", "execution_id": "e3"}, "configuration": {"status": "applied", "readback": {"kind": "text_export", "node": dict(EXP0_NODE), "destination": dest0, "settings": {"null_marker": "?"}}}, "output": {"execution_id": "e3", "file_artifacts": [{"destination": dest0, "execution_id": "e3"}]}}),
        _prepared("op-var0", "2026-12-27T10:00:11Z", "variables.user", "existing", {"target": {"type": "variables.user", "kind": "existing", "ref": dict(VARS_NODE)}, "mode": "values", "finish": "done", "parameters": {"variables": [{"name": "Mode", "type": "integer", "value": 0}]}}),
        _checkpoint("op-var0", "2026-12-27T10:00:12Z", {"node": dict(VARS_NODE), "execution": {"status": "not_requested", "execution_id": None}, "configuration": {"status": "applied", "readback": _var_readback(0)}}),
        _prepared("op-r1", "2026-12-27T10:00:13Z", "control.condition", "existing", {"mode": "variable_branch", "finish": "execute"}),
        _cond_round("op-r1", "2026-12-27T10:00:14Z", 1, [False, True], "e4", "Mode"),
        _prepared("op-exp1", "2026-12-27T10:00:15Z", "exports.text", "new", {"mode": "delimited", "finish": "execute", "inputs": [{"source": dict(COND_NODE), "output": 1, "input": 0}], "parameters": {"destination": dest1, "null_marker": "?"}}),
        _checkpoint("op-exp1", "2026-12-27T10:00:16Z", {"node": dict(EXP1_NODE), "execution": {"status": "completed", "execution_id": "e5"}, "configuration": {"status": "applied", "readback": {"kind": "text_export", "node": dict(EXP1_NODE), "destination": dest1, "settings": {"null_marker": "?"}}}, "output": {"execution_id": "e5", "file_artifacts": [{"destination": dest1, "execution_id": "e5"}]}}),
        {"phase": "completed", "operation_id": "op-save", "action_key": "package.save_as", "recorded_at": "2026-12-27T10:00:17Z", "outcome": {"status": "SUCCEEDED", "cleanup_complete": True, "output": {"save_completed": True, "reopened": True, "package_ref": {"kind": "package", "path": pkg, "active_identity": pkg}}}},
    ]
    save_reply = {
        "operation_id": "op-save",
        "action_key": "package.save_as",
        "state": "settled",
        "status": "SUCCEEDED",
        "cleanup_complete": True,
        "output": {"save_completed": True, "reopened": True, "package_ref": {"kind": "package", "path": pkg, "active_identity": pkg}},
    }
    model_lines = [
        _tool_event("loginom_dock_node_apply", {"operation_id": "op-r0", "target": {"type": "control.condition"}}, {"operation_id": "op-r0", "state": "settled", "status": "SUCCEEDED", "cleanup_complete": True, "node": dict(COND_NODE), "execution": {"status": "completed", "execution_id": "e2"}, "output": {"execution_id": "e2", "ports": [_port(INITIAL["outputs"][0], 0, "e2", GUID0)]}}),
        _tool_event("loginom_dock_node_apply", {"operation_id": "op-exp0", "target": {"type": "exports.text", "kind": "new"}, "parameters": {"destination": dest0, "null_marker": "?"}}, {"operation_id": "op-exp0", "state": "settled", "status": "SUCCEEDED", "cleanup_complete": True, "node": dict(EXP0_NODE), "configuration": {"status": "applied", "readback": {"kind": "text_export", "node": dict(EXP0_NODE), "destination": dest0, "settings": {"null_marker": "?"}}}}),
        _tool_event("loginom_dock_node_apply", {"operation_id": "op-var0", "target": {"type": "variables.user", "kind": "existing", "ref": dict(VARS_NODE)}}, {"operation_id": "op-var0", "state": "settled", "status": "SUCCEEDED", "cleanup_complete": True, "node": dict(VARS_NODE)}),
        _tool_event("loginom_dock_node_apply", {"operation_id": "op-r1", "target": {"type": "control.condition"}}, {"operation_id": "op-r1", "state": "settled", "status": "SUCCEEDED", "cleanup_complete": True, "node": dict(COND_NODE), "execution": {"status": "completed", "execution_id": "e4"}, "output": {"execution_id": "e4", "ports": [_port(FINAL["outputs"][0], 1, "e4", GUID1)]}}),
        _tool_event("loginom_dock_node_apply", {"operation_id": "op-exp1", "target": {"type": "exports.text", "kind": "new"}, "parameters": {"destination": dest1, "null_marker": "?"}}, {"operation_id": "op-exp1", "state": "settled", "status": "SUCCEEDED", "cleanup_complete": True, "node": dict(EXP1_NODE), "configuration": {"status": "applied", "readback": {"kind": "text_export", "node": dict(EXP1_NODE), "destination": dest1, "settings": {"null_marker": "?"}}}}),
        _tool_event("loginom_dock_action_run", {"action_key": "package.save_as", "parameters": {"path": pkg}}, save_reply),
    ]
    return events, model_lines


class RunCheckConditionTests(unittest.TestCase):
    def _run_model(self, mutate=None, csv0=CSV_BODY, csv1=CSV_BODY, cleanup=True, close_ack=True, raw_journal_tail=None):
        self.assertIsNotNone(NODE_BIN, "Node binary is required for condition-branches-oracle")
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "run"
            out.mkdir()
            folder = out / "condition-variable" / "condition-variable"
            folder.mkdir(parents=True)
            profile = out / "condition-variable" / "profile"
            workspace = out / "condition-variable" / "workspace"
            profile.mkdir()
            workspace.mkdir()
            build = Path(tmp) / "build"
            node_path = build / "resources/loginom/bin/node"
            node_path.parent.mkdir(parents=True)
            node_path.symlink_to(NODE_BIN)
            runner.write(out / "request.json", {"head": "a" * 40, "scenarios": ["condition-variable"], "cold": True})
            runner.write(out / "results.json", {"head": "a" * 40, "started": 0, "runs": [{"scenario": "condition-variable"}]})
            instance = runner.Runner(out)
            instance.current = instance.report["runs"][0]
            login = {"url": "https://app.loginom.ai", "username": "worker", "password": "secret", "package_directory": "/own"}
            dest0 = f"/own/{out.name}-condition-variable-detailed.csv"
            dest1 = f"/own/{out.name}-condition-variable-other.csv"
            events, model_lines = _build_main_fixture(dest0, dest1, PKG)
            if mutate:
                mutate(events, model_lines, dest0, dest1)
            journal = profile / "execution-events.jsonl"
            text = "\n".join(json.dumps(e, ensure_ascii=False) for e in events) + "\n"
            if raw_journal_tail:
                text += raw_journal_tail
            journal.write_text(text, encoding="utf-8")
            (profile / Path(dest0).name).write_text(csv0, encoding="utf-8")
            (profile / Path(dest1).name).write_text(csv1, encoding="utf-8")
            if cleanup:
                runner.write(profile / "saved-package-cleanup.json", {"package_closed": True, "logged_out": True})
            if close_ack:
                runner.write(profile / "runtime-close-1.json", {"closed_ack": True})

            def fake_phase(name, command, phase_folder, timeout=1800, stdin=None, env=None, cwd=None):
                if name == "model":
                    (phase_folder / "model.stdout").write_text(
                        "\n".join(json.dumps(line, ensure_ascii=False) for line in model_lines) + "\n",
                        encoding="utf-8",
                    )
                    return
                res = subprocess.run([str(c) for c in command], capture_output=True, text=True, timeout=timeout, env=env, cwd=cwd)
                (phase_folder / f"{name}.stdout").write_text(res.stdout, encoding="utf-8")
                (phase_folder / f"{name}.stderr").write_text(res.stderr, encoding="utf-8")
                if res.returncode:
                    raise AssertionError((res.stderr or res.stdout).strip())

            with patch.object(instance, "phase", side_effect=fake_phase):
                instance.model("condition-variable", folder, profile, workspace, PKG, login, build)
            proof = runner.read(folder / "condition-branches-oracle.stdout") if (folder / "condition-branches-oracle.stdout").is_file() else None
            return dict(instance.current), proof

    def test_runner_model_control_passes(self):
        current, proof = self._run_model()
        self.assertEqual(current["save"], "PASS")
        self.assertEqual(current["port-read"], "PASS")
        self.assertEqual(current["cleanup"], "main PASS")
        self.assertEqual(current["csv"], "PASS")
        self.assertEqual(proof["status"], "PASS")
        self.assertEqual(proof["node"], COND_NODE)
        self.assertEqual(proof["executions"], ["e2", "e4"])

    def test_runner_model_rejects_exports_from_import(self):
        def mutate(events, _lines, _d0, _d1):
            for e in events:
                if e.get("phase") == "node_apply_prepared" and e["operation_id"] in ("op-exp0", "op-exp1"):
                    e["request"]["inputs"] = [{"source": dict(IMP_NODE), "output": 0, "input": 0}]
        with self.assertRaisesRegex(AssertionError, "CONDITION_EXPORT_INITIAL_SOURCE"):
            self._run_model(mutate=mutate)

    def test_runner_model_rejects_premature_save_in_stdout_and_events(self):
        def early_stdout_only(events, lines, _d0, _d1):
            events.pop()
            save = lines.pop()
            lines.insert(0, save)
        with self.assertRaisesRegex(AssertionError, "CONDITION_PREMATURE_SAVE"):
            self._run_model(mutate=early_stdout_only)

        def early_stdout_and_events(events, lines, _d0, _d1):
            save_ev = events.pop()
            events.insert(0, save_ev)
            save = lines.pop()
            lines.insert(0, save)
        with self.assertRaisesRegex(AssertionError, "CONDITION_PREMATURE_SAVE"):
            self._run_model(mutate=early_stdout_and_events)

        def early_event_only(events, _lines, _d0, _d1):
            save_ev = events.pop()
            events.insert(10, save_ev)
        with self.assertRaisesRegex(AssertionError, "CONDITION_PREMATURE_SAVE"):
            self._run_model(mutate=early_event_only)

    def test_runner_model_rejects_failed_or_missing_mode_update(self):
        def failed_update(events, _lines, _d0, _d1):
            for e in events:
                if e.get("phase") == "node_checkpoint" and e["operation_id"] == "op-var0":
                    e["result"]["status"] = "FAILED"
        with self.assertRaisesRegex(AssertionError, "CONDITION_MODE_UPDATE"):
            self._run_model(mutate=failed_update)

        def missing_update(events, _lines, _d0, _d1):
            events[:] = [e for e in events if not (e.get("phase") == "node_checkpoint" and e["operation_id"] == "op-var0")]
        with self.assertRaisesRegex(AssertionError, "CONDITION_MODE_UPDATE"):
            self._run_model(mutate=missing_update)

    def test_runner_model_rejects_round1_other_variable_and_port0(self):
        def other_var(events, _lines, _d0, _d1):
            for e in events:
                if e.get("phase") == "node_checkpoint" and e["operation_id"] == "op-r1":
                    e["result"]["configuration"]["readback"]["branches"][0]["conditions"][0]["variable"] = "Other"
        with self.assertRaisesRegex(AssertionError, "CONDITION_BRANCH_FINAL"):
            self._run_model(mutate=other_var)

        def port0(events, _lines, _d0, _d1):
            for i, e in enumerate(events):
                if e.get("phase") == "node_checkpoint" and e["operation_id"] == "op-r1":
                    events[i] = _cond_round("op-r1", "2026-12-27T10:00:14Z", 0, [True, False], "e4", "Mode")
        with self.assertRaisesRegex(AssertionError, "CONDITION_BRANCH_FINAL"):
            self._run_model(mutate=port0)

    def test_runner_model_rejects_corrupt_journal(self):
        with self.assertRaisesRegex(AssertionError, "CONDITION_JOURNAL_CORRUPT"):
            self._run_model(raw_journal_tail="{not-json\n")

    def test_runner_model_keeps_csv_null_marker_and_cleanup_checks(self):
        with self.assertRaisesRegex(AssertionError, "CSV_VALUES_OR_ORDER"):
            self._run_model(csv1=CSV_BODY.replace("101", "999"))

        def empty_null_marker(events, lines, _d0, _d1):
            for line in lines:
                inp = line["part"]["state"]["input"]
                if inp.get("target", {}).get("type") == "exports.text":
                    inp["parameters"]["null_marker"] = ""
                    out = json.loads(line["part"]["state"]["output"])
                    out["configuration"]["readback"]["settings"]["null_marker"] = ""
                    line["part"]["state"]["output"] = json.dumps(out, ensure_ascii=False)
        with self.assertRaisesRegex(AssertionError, "CSV_NULL_MARKER_COLLISION"):
            self._run_model(mutate=empty_null_marker)

        with self.assertRaisesRegex(AssertionError, "MAIN_CLEANUP_UNCONFIRMED"):
            self._run_model(cleanup=False)
        with self.assertRaisesRegex(AssertionError, "RUNTIME_CLOSE_ACK_MISSING"):
            self._run_model(close_ack=False)

    def test_runner_model_rejects_early_save_checkpoint_to_intermediate_path(self):
        def early_checkpoint(events, lines, _d0, _d1):
            early_cp = {
                "phase": "completed",
                "operation_id": "op-early-cp",
                "action_key": "package.save_checkpoint",
                "recorded_at": "2026-12-27T10:00:10.500Z",
                "outcome": {
                    "status": "SUCCEEDED",
                    "cleanup_complete": True,
                    "output": {
                        "save_completed": True,
                        "reopened": True,
                        "package_ref": {
                            "kind": "package",
                            "path": "/own/intermediate.lgp",
                            "active_identity": "/own/intermediate.lgp",
                        },
                    },
                },
            }
            events.insert(10, early_cp)
            early_reply = {
                "operation_id": "op-early-cp",
                "action_key": "package.save_checkpoint",
                "state": "settled",
                "status": "SUCCEEDED",
                "cleanup_complete": True,
                "output": {
                    "save_completed": True,
                    "reopened": True,
                    "package_ref": {
                        "kind": "package",
                        "path": "/own/intermediate.lgp",
                        "active_identity": "/own/intermediate.lgp",
                    },
                },
            }
            lines.insert(2, _tool_event("loginom_dock_action_run", {"action_key": "package.save_checkpoint", "parameters": {"path": "/own/intermediate.lgp"}}, early_reply))
        with self.assertRaisesRegex(AssertionError, "CONDITION_PREMATURE_SAVE"):
            self._run_model(mutate=early_checkpoint)

    def test_runner_model_rejects_close_replaced_links_export_relink(self):
        def close_relink(events, _lines, dest0, _dest1):
            events[8:10] = [
                _prepared("op-exp0-cfg", "2026-12-27T10:00:08.500Z", "exports.text", "new", {
                    "mode": "delimited",
                    "finish": "done",
                    "inputs": [{"source": dict(COND_NODE), "output": 0, "input": 0}],
                    "parameters": {"destination": dest0, "null_marker": "?"},
                }),
                _checkpoint("op-exp0-cfg", "2026-12-27T10:00:08.800Z", {
                    "node": dict(EXP0_NODE),
                    "execution": {"status": "not_requested", "execution_id": None},
                    "configuration": {"status": "applied", "readback": {"kind": "text_export", "node": dict(EXP0_NODE), "destination": dest0, "settings": {"null_marker": "?"}}},
                }),
                _prepared("op-exp0-close", "2026-12-27T10:00:09.000Z", "exports.text", "existing", {
                    "target": {"type": "exports.text", "kind": "existing", "ref": dict(EXP0_NODE)},
                    "mode": "delimited",
                    "finish": "close",
                    "inputs": [{"source": dict(IMP_NODE), "output": 0, "input": 0, "replace_existing": True}],
                    "parameters": {"destination": dest0, "null_marker": "?"},
                }),
                _checkpoint("op-exp0-close", "2026-12-27T10:00:09.300Z", {
                    "node": dict(EXP0_NODE),
                    "execution": {"status": "not_requested", "execution_id": None},
                    "configuration": {"status": "discarded"},
                    "replaced_links": [{
                        "removed": {"source": "cond", "output": 0, "target": "exp0", "input": 0},
                        "created": {"source": "imp", "output": 0, "target": "exp0", "input": 0},
                    }],
                }),
                _prepared("op-exp0", "2026-12-27T10:00:09.600Z", "exports.text", "existing", {
                    "target": {"type": "exports.text", "kind": "existing", "ref": dict(EXP0_NODE)},
                    "mode": "delimited",
                    "finish": "execute",
                    "inputs": [],
                    "parameters": {},
                }),
                _checkpoint("op-exp0", "2026-12-27T10:00:10.000Z", {
                    "node": dict(EXP0_NODE),
                    "execution": {"status": "completed", "execution_id": "e3"},
                    "output": {"execution_id": "e3", "file_artifacts": [{"destination": dest0, "execution_id": "e3"}]},
                }),
            ]
        with self.assertRaisesRegex(AssertionError, "CONDITION_EXPORT_INITIAL_SOURCE"):
            self._run_model(mutate=close_relink)

    def test_runner_model_handles_non_dict_reply_output(self):
        def non_dict_outputs(_events, lines, _d0, _d1):
            lines.insert(0, _tool_event("loginom_dock_action_run", {"action_key": "node.inspect"}, {
                "operation_id": "op-null-out",
                "action_key": "node.inspect",
                "status": "FAILED",
                "state": "settled",
                "output": None,
            }))
            lines.insert(1, _tool_event("loginom_dock_action_run", {"action_key": "node.inspect"}, {
                "operation_id": "op-str-out",
                "action_key": "node.inspect",
                "status": "FAILED",
                "state": "settled",
                "output": "unexpected-string",
            }))
        current, proof = self._run_model(mutate=non_dict_outputs)
        self.assertEqual(current["save"], "PASS")
        self.assertEqual(proof["status"], "PASS")

    def test_condition_cold_expected_and_result_verification(self):
        base_expected = copy.deepcopy(FINAL)
        snapshot_before = copy.deepcopy(base_expected)
        proof = {
            "status": "PASS",
            "node": dict(COND_NODE),
            "import_node": dict(IMP_NODE),
            "variables_node": dict(VARS_NODE),
            "final_variables": [{"name": "Mode", "type": "integer", "value": 0, "label_any": True}],
        }
        cold_expected = runner.condition_cold_expected(base_expected, proof)
        self.assertEqual(base_expected, snapshot_before)
        self.assertEqual(cold_expected["condition_audit"], {
            "node_id": "cond",
            "import_node_id": "imp",
            "variables_node_id": "vars",
            "branch_name": "Detailed",
            "variable_name": "Mode",
            "condition_value": 1,
            "read_port": 1,
        })
        self.assertEqual(cold_expected["variable_inventory"]["outputs"][0]["node"], {"type": "variables.user"})
        self.assertEqual(cold_expected["variable_inventory"]["outputs"][0]["port"], 4)
        self.assertEqual(cold_expected["variable_inventory"]["outputs"][0]["variables"][0]["value"], 0)
        self.assertEqual(cold_expected["variable_inventory"]["links"][0], {
            "source": {"type": "variables.user"},
            "output": 4,
            "target": {"type": "control.condition"},
            "input": 0,
            "kind": "variables",
        })

        valid_cold = {
            "status": "PASS",
            "outputs": [{
                "node": dict(COND_NODE),
                "execution": {"execution_id": "cold-e1"},
                "output": {"ports": [{"port": 1, "port_guid": GUID1, "execution_id": "cold-e1", "row_count": 4}]},
            }],
            "correspondence": {"matched": True},
            "condition_branch_activity": {
                "node": dict(COND_NODE),
                "execution_id": "cold-e1",
                "read_port": 1,
                "port_guid": GUID1,
                "branch_activity": [
                    {"port": 0, "port_guid": GUID0, "label": "Detailed - Порт1", "executed": False},
                    {"port": 1, "port_guid": GUID1, "label": "Иначе - Порт1", "executed": True},
                ],
            },
            "condition_saved_settings": {
                "ports": [{"index": 0, "kind": "table", "label": "Порт1", "pass_to_output": True}],
                "branch": "Detailed",
                "condition": {"variable": "Mode", "relation": "=", "value": 1},
                "debug_mode": False,
                "settings_applied": False,
            },
        }
        runner.verify_condition_cold_result(valid_cold)
        singular_cold = {
            "status": "PASS",
            "node": dict(COND_NODE),
            "execution": {"execution_id": "cold-e1"},
            "output": {"ports": [{"port": 1, "port_guid": GUID1, "execution_id": "cold-e1", "row_count": 4}]},
            "condition_branch_activity": copy.deepcopy(valid_cold["condition_branch_activity"]),
            "condition_saved_settings": copy.deepcopy(valid_cold["condition_saved_settings"]),
        }
        runner.verify_condition_cold_result(singular_cold)
        entry = valid_cold["outputs"][0]
        for bad in (
            {**valid_cold, "outputs": []},
            {**valid_cold, "outputs": [copy.deepcopy(entry), copy.deepcopy(entry)]},
            {**valid_cold, "outputs": [{**entry, "node": dict(IMP_NODE)}]},
            {**valid_cold, "outputs": [{**entry, "execution": {"execution_id": "other"}}]},
            {**valid_cold, "outputs": [{**entry, "output": {"ports": [{"port": 0, "port_guid": GUID1, "execution_id": "cold-e1"}]}}]},
            {**valid_cold, "outputs": [{**entry, "output": {"ports": [{"port": 1, "execution_id": "cold-e1"}]}}]},
            {**valid_cold, "outputs": [{**entry, "output": {"ports": [{"port": 1, "port_guid": GUID0, "execution_id": "cold-e1"}]}}]},
            {**valid_cold, "outputs": [{**entry, "output": {"ports": [{"port": 1, "port_guid": GUID1, "execution_id": "other"}]}}]},
            {k: v for k, v in valid_cold.items() if k != "condition_branch_activity"},
            {k: v for k, v in valid_cold.items() if k != "condition_saved_settings"},
            {**valid_cold, "condition_saved_settings": {**valid_cold["condition_saved_settings"], "settings_applied": True}},
            {**valid_cold, "condition_saved_settings": {**valid_cold["condition_saved_settings"], "debug_mode": True}},
            {**valid_cold, "condition_branch_activity": {**valid_cold["condition_branch_activity"], "port_guid": GUID0}},
            {**valid_cold, "condition_branch_activity": {**valid_cold["condition_branch_activity"], "read_port": 0}},
            {**valid_cold, "condition_branch_activity": {**valid_cold["condition_branch_activity"], "execution_id": "other"}},
            {**valid_cold, "condition_branch_activity": {**valid_cold["condition_branch_activity"], "branch_activity": [
                {"port": 0, "port_guid": GUID0, "label": "Detailed - Порт1", "executed": True},
                {"port": 1, "port_guid": GUID1, "label": "Иначе - Порт1", "executed": False},
            ]}},
        ):
            with self.assertRaisesRegex(AssertionError, "CONDITION_COLD_"):
                runner.verify_condition_cold_result(bad)


if __name__ == "__main__":
    unittest.main()
