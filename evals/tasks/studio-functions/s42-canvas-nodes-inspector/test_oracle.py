from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import BRANCH, LOCALE, NODE_ID, NODE_LABEL, PACKAGE
from oracle_test_support import ReadOnlyCases, event, operation


class CanvasInspectorTest(ReadOnlyCases, unittest.TestCase):
    case = Path(__file__).parent.resolve()
    package = PACKAGE
    columns = ["Свойство", "Значение"]
    port_rows = ["Входной источник данных", "Входные переменные"]
    answer = {"node": NODE_LABEL, "columns": columns, "locale": "Russian (Russia)", "input_port_rows": port_rows}

    def reads(self, node_id=NODE_ID, children=True):
        tree = [
            {"property": "Калькулятор", "value": NODE_LABEL, "depth": 0},
            {"property": BRANCH, "value": None, "depth": 1},
        ]
        if children:
            tree.extend({"property": port, "value": None, "depth": 2} for port in self.port_rows)
        tree.extend([
            {"property": "Выходные порты", "value": None, "depth": 1},
            {"property": "Выходной набор данных", "value": None, "depth": 2},
            {"property": LOCALE, "value": "Russian (Russia)", "depth": 1},
        ])
        return [operation(
            "dock_canvas_nodes_inspector", "canvas.nodes.inspector",
            args={"action": "expand", "branch": [BRANCH], "node_id": node_id},
            output={"node_id": node_id, "columns": self.columns, "rows": tree},
            effect_possible=True,
        )]

    def test_profile_reads_and_view_changes_allowed(self):
        extra = [
            event("dock_canvas_nodes_view", {"action": "select_nodes", "node_ids": [NODE_ID]}, {}),
            event("dock_canvas_nodes_view", {"action": "show_inspector"}, {}),
            event("dock_canvas_nodes_inspector", {"action": "read", "node_id": NODE_ID}, {}),
            event("dock_canvas_nodes_viewport", {"action": "inspect"}, {}),
        ]
        report = self.verdict(extra=extra)
        self.assertEqual(report["verdict"], "PASS", report["failures"])

    def test_wrong_inspected_node_rejected(self):
        self.assert_failed_check(self.verdict(reads=self.reads(node_id="other-node")), "observation")

    def test_children_of_another_branch_are_not_input_ports(self):
        self.assert_failed_check(self.verdict(reads=self.reads(children=False)), "observation")

    def test_canvas_mutation_rejected(self):
        extra = [event("dock_canvas_nodes_layout", {"action": "move_node", "node_ids": [NODE_ID]}, {})]
        self.assert_failed_check(self.verdict(extra=extra), "read-only")
