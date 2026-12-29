import json
import sys
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
from readonly_testkit import SCOPE, ReadOnlyCase, read, tool


class VariablesTest(ReadOnlyCase, unittest.TestCase):
    task = "s23-variables-manage"
    package = "scope_demo.lgp"
    local_row = {"name": "Region", "data_type": "string", "display_value": "Урал", "is_null": False,
                 "value_truncated": False, "contains_replacement": False}

    answer = {
        "package": {"Region": {"type": "string", "value": "Север"}, "Rate": {"type": "real", "value": 0.125}},
        "local": {"Region": {"type": "string", "value": "Урал"}},
        "effective": {"Region": {"type": "string", "value": "Урал", "source_port": 4},
                      "Rate": {"type": "real", "value": 0.125, "source_port": 3}},
    }

    def port(self, index, names, *, scope=SCOPE, **override):
        args = {**SCOPE, "operation_id": f"read-{index}-{names[0]}", "port": index, "names": names}
        rows = []
        for name in names:
            source = index or (4 if name == "Region" else 3)
            cell = self.answer["package" if source == 3 else "local"][name]
            rows.append({"name": name, "source_port": source, "cell": {**cell, "is_null": False}})
        rows[0].update(override)
        return read("dock_scenario_variable_read", "scenario.variable.read", args,
                    {**scope, "port": index, "package_saved": False, "variables": rows})

    def calls(self):
        return [self.port(3, ["Region", "Rate"]), self.port(4, ["Region"]), self.port(0, ["Rate", "Region"])]

    def test_three_ports(self):
        self.run_oracle(self.calls(), self.answer, passed=True)

    def test_definitions_in_package_and_user_socket(self):
        with zipfile.ZipFile(self.folder / "fixtures" / self.package) as z:
            package = ET.fromstring(z.read("Variables.xml"))
            unit = ET.fromstring(z.read("Unit_0/Unit.xml"))
        user = unit.find('.//ServiceNodes/Item/Component/OutputSockets/Item[@Name="UserVariables"]')
        for scope, root in (("local", user.find("Socket/Variables")), ("package", package)):
            actual = {v.attrib["Name"]: (v.attrib["DataType"], v.find("Value").attrib["Value"])
                      for v in root.findall("Elements/Item")}
            types = {"real": "dtFloat", "string": "dtString"}
            self.assertEqual(actual, {k: (types[v["type"]], str(v["value"]))
                                      for k, v in self.answer[scope].items()})

    def test_variable_preview(self):
        args = {**SCOPE, "operation_id": "preview", "node_id": "0a57fb1a-8e11-58ce-9b8f-9a5341dbec93",
                "port_kind": "variables", "port_index": 4}
        port = {"port": 4, "port_kind": "variables", "port_guid": "8f72d2e6-ba56-3732-b12e-98badbeafe47",
                "sample_complete": True, "variable_count": 1,
                "variables": [{"name": "Region", "cell": {"type": "string", "is_null": False, "value": "Урал"}}]}
        output = {**args, "ports": [port], "package_saved": False, "pinned": False,
                  "execution_started": False, "completeness": "complete"}
        for extra in ({}, {"completeness": "truncated"}, {"node_id": "foreign"}):
            calls = self.calls()
            calls[1] = read("dock_scenario_preview", "scenario.preview", args, {**output, **extra})
            self.run_oracle(calls, self.answer, passed=not extra)

    def test_user_snapshot(self):
        port = {"port": 4, "port_guid": "8f72d2e6-ba56-3732-b12e-98badbeafe47", "source": "snapshot",
                "fresh": True, "complete": True, "count": 1, "package_modified": False,
                "variables": [{"name": "Region", "cell": {"type": "string", "is_null": False, "value": "Урал"}}]}
        for changed in (False, True):
            calls = self.calls()
            calls[1] = tool("dock_node_read", {"operation_id": "snap", "source_operation_id": "values"}, {
                "status": "SUCCEEDED", "operation_id": "snap", "cleanup_complete": True,
                "node": {**SCOPE, "node_id": "0a57fb1a-8e11-58ce-9b8f-9a5341dbec93"},
                "package_saved": False, "execution": {"status": "not_requested"},
                "output": {"variable_ports": [dict(port, package_modified=changed)]},
            })
            self.run_oracle(calls, self.answer, passed=not changed)

    def structured_preview(self, before=None, after=None):
        target = {**SCOPE, "node_id": "0a57fb1a-8e11-58ce-9b8f-9a5341dbec93",
                  "operation_id": "open", "action": "open", "port_kind": "variables", "port_index": 4}
        panel = {**SCOPE, "action": "open", "visible": True, "state": "ready", "view_kind": "variables",
                 "active_node_id": target["node_id"], "active_port_kind": "variables",
                 "active_port_guid": "8f72d2e6-ba56-3732-b12e-98badbeafe47", "summary": {"variable_count": 1},
                 "package_saved": False, "execution_started": False}
        args = {**SCOPE, "operation_id": "rows", "action": "read", "kind": "variables"}
        result = {**SCOPE, "kind": "variables", "row_count": 1, "total_count": 1,
                  "rows": [self.local_row], "package_saved": False}
        return (read("dock_preview_panel", "preview.panel", target, {**panel, **(before or {})}, gesture=True),
                read("dock_preview_structured", "preview.structured", args, {**result, **(after or {})}))

    def test_observe_keeps_active_panel_until_navigation(self):
        opened, rows = self.structured_preview()
        observe = read("dock_workspace_observe", "workspace.observe", {"scope": "roots"}, SCOPE)
        switched = read("dock_module_scenario_open", "module.scenario.open", {**SCOPE, "operation_id": "nav"},
                        {"document_id": "doc", "workflow_ref": {"workflow_id": "flow"}}, gesture=True)
        for middle, passed in (
            ([observe], True), ([observe, observe], True), ([observe, switched], False),
            ([self.prepare, observe], False),
            ([read("dock_workspace_observe", "workspace.observe", {"scope": "roots"},
                   dict(SCOPE, workflow_id="other"))], False),
            ([tool("dock_preview_panel", {"action": "select_tab"}, {}, "error")], False),
        ):
            calls = self.calls()
            calls[1:2] = [opened, *middle, rows]
            self.run_oracle(calls, self.answer, passed=passed, check=None if passed else "observation")

    def test_structured_preview_bound_to_active_port(self):
        _, rows = self.structured_preview()
        row = self.local_row
        for before, after in (
            ({}, {}), ({"active_port_guid": "wrong"}, {}), ({"active_node_id": "wrong"}, {}),
            ({}, {"response_truncated": True}), ({}, {"total_count": 2}), ({}, {"workflow_id": "other"}),
            ({}, {"rows": [dict(row, value_truncated=True)]}), ({}, {"rows": [dict(row, is_null=True)]}),
            ({}, {"rows": [dict(row, display_value="Север")]}),
        ):
            calls = self.calls()
            calls[1:2] = self.structured_preview(before, after)
            self.run_oracle(calls, self.answer, passed=not (before or after))
        calls = self.calls()
        calls[1] = rows
        self.run_oracle(calls, self.answer, check="observation")

    def test_navigation_during_read_invalidates_preview(self):
        opened, rows = self.structured_preview({"placement": "docked_bottom"})
        readers = [
            read("dock_package_variable_list", "package.variable.list", {"document_id": "doc", "operation_id": "list"},
                 {"document_id": "doc", "rows": []}),
            read("dock_storage_list", "storage.list", {"path": "/qa_designer/packages"}, {}),
            read("dock_storage_source", "storage.source", {"path": "/qa_designer/packages/a.csv"}, {}),
            self.port(3, ["Rate"]),
        ]
        for event in readers:
            calls = self.calls()
            calls[1:2] = [opened, event, rows]
            self.run_oracle(calls, self.answer, check="observation")

    def test_observed_tab_must_match_prepared_workflow(self):
        state = self.prepare["part"]["state"]
        prepared = json.loads(state["output"])
        tab = {"tab_tid": "MF;cntMain;cntWorkspace;Workspace;t.br;tb-1", "prefix": "MF;TF-1"}
        prepared["workspace"]["workflow_ref"].update(tab)
        state["output"] = json.dumps(prepared)
        opened, rows = self.structured_preview()
        other = {"tab_tid": "MF;cntMain;cntWorkspace;Workspace;t.br;tb-2", "prefix": "MF;TF-2"}
        for ref, passed in ((tab, True), (other, False), (None, False),
                            (dict(tab, prefix=other["prefix"]), False), (dict(tab, tab_tid=other["tab_tid"]), False)):
            observe = read("dock_workspace_observe", "workspace.observe", {"scope": "roots"}, {"workflow_ref": ref})
            calls = self.calls()
            calls[1:2] = [opened, observe, rows]
            self.run_oracle(calls, self.answer, passed=passed, check=None if passed else "observation")

    def test_split_reads_and_package_list(self):
        listing = read("dock_package_variable_list", "package.variable.list",
                       {"document_id": "doc", "operation_id": "list"},
                       {"document_id": "doc", "rows": [{"name": "Region", "type": "string"},
                                                       {"name": "Rate", "type": "float"}]})
        calls = [listing, self.port(3, ["Rate"]), self.port(3, ["Region"]), *self.calls()[1:]]
        self.run_oracle(calls, self.answer, passed=True)
        self.run_oracle([listing, *self.calls()[1:]], self.answer, check="observation")

    def test_typed_values_not_just_names(self):
        for cell in ({"type": "real", "value": "Урал", "is_null": False},
                     {"type": "string", "value": "Север", "is_null": False},
                     {"type": "string", "value": "Урал", "is_null": True}):
            calls = self.calls()
            calls[1] = self.port(4, ["Region"], cell=cell)
            self.run_oracle(calls, self.answer, check="observation")

    def test_override_and_fallback_require_source(self):
        for name, wrong in (("Region", 3), ("Rate", 4)):
            calls = self.calls()[:2] + [self.port(0, [name, "Rate" if name == "Region" else "Region"],
                                                 source_port=wrong)]
            self.run_oracle(calls, self.answer, check="observation")

    def test_wrong_document_or_workflow(self):
        for key in SCOPE:
            calls = self.calls()[:2] + [self.port(0, ["Rate", "Region"], scope={**SCOPE, key: "foreign"})]
            self.run_oracle(calls, self.answer, check="observation")

    def test_no_port_may_be_omitted(self):
        for index in range(3):
            calls = self.calls()
            del calls[index]
            self.run_oracle(calls, self.answer, check="observation")

    def test_read_only_mapping_and_snapshot(self):
        args = {"target": {"type": "variables.user", "kind": "existing"}, "mode": "values",
                "finish": "close", "parameters": {"variables": []}, "inputs": [], "mappings": []}
        reads = [tool("dock_variables_mapping", {"kind": "mapping", "change": "inspect"}, {}),
                 tool("dock_node_apply", args, {}), tool("dock_node_read", {"read": {"variable_ports": [4]}}, {})]
        self.run_oracle(reads + self.calls(), self.answer, passed=True)
        for changes in ({"finish": "done"}, {"parameters": {"variables": [], "remove": ["Rate"]}},
                        {"parameters": {"variables": [{"name": "Rate"}]}}, {"inputs": [{}]}):
            self.run_oracle(self.calls() + [tool("dock_node_apply", dict(args, **changes), {})],
                            self.answer, check="read-only")

    def test_mutation_and_execution(self):
        for name, args in (
            ("dock_variables_mapping", {"kind": "scenario", "change": "upsert"}),
            ("dock_variables_mapping", {"kind": "mapping", "change": "sync"}),
            ("dock_variables_copy", {}), ("dock_package_variable_delete", {}),
            ("dock_scenario_variable_read", {"command": "update"}),
            ("dock_node_read", {"execution": "execute"}),
        ):
            self.run_oracle(self.calls() + [tool(name, args, {})], self.answer, check="read-only")
