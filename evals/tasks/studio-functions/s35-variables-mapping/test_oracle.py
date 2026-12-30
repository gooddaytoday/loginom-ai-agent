from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import PACKAGE, SOURCE, SOURCE_ID, SOURCE_PORT, TARGET, TARGET_ID, TARGET_PORT

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s34-connections-postgresql"))
import oracle_test_support
from oracle_test_support import SCOPE, receipt_tool, tool


class VariablesMappingOracleTest(oracle_test_support.OracleTest):
    case = Path(__file__).resolve().parent
    package = PACKAGE
    answer = {"source": SOURCE, "source_port": "Output_Var-0", "target": TARGET, "target_port": "Input_Var-0",
              "source_count": 1, "target_count": 0, "mapping_link_count": 0}

    def mapping(self, **patch):
        args = {**SCOPE, "operation_id": "mapping", "node_id": TARGET_ID, "kind": "mapping", "change": "inspect", "port": 0}
        output = {**SCOPE, "node_id": TARGET_ID, "kind": "mapping", "change": "inspect",
                  "port_guid": TARGET_PORT, "changed": False, "links": [], "link_count": 0,
                  "source_count": 1, "target_count": 0, "links_available": True, **patch}
        return receipt_tool("dock_variables_mapping", "studio.variables.mapping", args, output)

    def canvas(self, **patch):
        edge = {"link_id": "native-link", "source_node_id": SOURCE_ID, "source_port_id": SOURCE_PORT,
                "target_node_id": TARGET_ID, "target_port_id": TARGET_PORT, **patch}
        return receipt_tool("dock_canvas_ports_read", "studio.canvas.ports.read",
                            {**SCOPE, "operation_id": "edge"},
                            {**SCOPE, "links": [edge], "ports": [], "count_preference": None, "package_saved": False})

    def evidence(self):
        return [self.canvas(), self.mapping()]

    def test_verified_graph_observation_is_also_supported(self):
        graph = {
            "package_identity": {"path": f"/qa_designer/packages/{PACKAGE}"},
            "graph_identity": {"status": "observed", "native_prefix": "Graph;"},
            "ui": {"truncated": {"nodes": False, "links": False, "ports": False}},
            "nodes": [
                {"label_text": SOURCE, "node_id": SOURCE_ID, "node_ref": {"node_label": "I0"}},
                {"label_text": TARGET, "node_id": TARGET_ID, "node_ref": {"node_label": "I1"}},
            ],
            "links": ["Graph;I0|Output_Var-0|I1|Input_Var-0"],
        }
        self.assert_verdict(evidence=[
            receipt_tool("dock_workspace_observe", "workspace.observe", {"operation_id": "observation"}, graph),
            self.mapping(),
        ], extra=[tool("dock_variables_mapping", {"kind": "mapping", "change": "find"}, {})])

    def test_shape_uses_port_guid_and_does_not_require_package_saved_in_mapping(self):
        self.assert_verdict()

    def test_inspected_saves_fail_with_unchanged_files(self):
        self.assert_inspected_saves_fail()

    def test_inspected_save_checkpoint_and_save_all_fail(self):
        for action_key in ("package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action_key):
                inspect = receipt_tool("dock_operation_inspect", "operation.inspect",
                                       {"operation_id": "readback"}, {"outcome": {"action_key": action_key}})
                self.assert_verdict(verdict="FAIL", failed=("no-save",), extra=[inspect], save_count=1)

    def test_accepts_save_action_description(self):
        metadata = {"action_key": "package.save"}
        describe = tool("dock_action_describe", metadata, {**metadata, "output": metadata})
        self.assert_verdict(extra=[describe], save_count=0)

    def test_unrelated_edge_cannot_prove_mapping(self):
        self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"),
                            evidence=[self.canvas(source_node_id=TARGET_ID), self.mapping()])

    def test_missing_or_unrelated_mapping_cannot_prove_inspection(self):
        for mapping in ([], [self.mapping(port_guid=SOURCE_PORT)], [self.mapping(workflow_id="wf-other")]):
            with self.subTest(mapping=mapping):
                self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"),
                                    evidence=[self.canvas(), *mapping])

    def test_mapping_and_scenario_link_mutations_are_refused(self):
        self.assert_verdict(verdict="FAIL", failed=("read-only",), extra=[
            tool("dock_variables_mapping", {"kind": "mapping", "change": "clear_links"}, {}),
            tool("dock_variables_scenario_link", {"change": "cancel_remove"}, {}),
        ])
