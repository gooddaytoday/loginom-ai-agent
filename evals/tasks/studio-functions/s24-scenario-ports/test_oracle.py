import sys
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
from readonly_testkit import DIRECTORY, SCOPE, ReadOnlyCase, read, tool


class PortsTest(ReadOnlyCase, unittest.TestCase):
    task = "s24-scenario-ports"
    package = "ports_demo.lgp"

    answer = {"nodes": ["Итог", "Старт", "Расчёт"], "links": [
        ["Расчёт", "Output_Var-0", "Итог", "Input_Var-0"],
        ["Старт", "Output_Var-0", "Расчёт", "Input_Var-0"],
    ]}

    def inventory(self):
        with zipfile.ZipFile(self.folder / "fixtures" / self.package) as archive:
            flow = ET.fromstring(archive.read("Unit_0/Unit.xml")).find("WorkFlow")
        ports = []
        for node in flow.findall("Nodes/Item"):
            for side in ("Input", "Output"):
                socket = node.find(side + "Ports/Item")
                ports.append({"node_id": node.attrib["Guid"], "port_id": socket.attrib["Guid"],
                              "direction": side.lower(), "subtype": 3, "suffix": side + "_Var-0"})
        links = []
        for edge in flow.findall("Links/Item"):
            link = {"link_id": edge.attrib["Guid"]}
            for side in ("Source", "Target"):
                endpoint = edge.find(side + "Port")
                link[side.lower() + "_node_id"] = endpoint.attrib["NodeGuid"]
                link[side.lower() + "_port_id"] = endpoint.attrib["PortGuid"]
            links.append(link)
        return {**SCOPE, "ports": ports, "links": links, "package_saved": False}

    def calls(self, **changes):
        return [read("dock_canvas_ports_read", "studio.canvas.ports.read", {**SCOPE, "operation_id": "read"},
                     {**self.inventory(), **changes})]

    def graph_nodes(self):
        nodes = [{"node_ref": {"node_label": key}, "label_text": value}
                 for key, value in zip("abc", ["Старт", "Расчёт", "Итог"])]
        nodes.append({"type": "variables.user", "node_ref": {"node_label": "vars"}})
        return nodes

    def graph(self, **changes):
        prefix = "MF;TF-1;Graph;"
        output = {"package_identity": {"path": DIRECTORY + "/" + self.package},
                  "graph_identity": {"status": "observed", "native_prefix": prefix},
                  "nodes": self.graph_nodes(),
                  "links": [prefix + "a|Output_Var-0|b|Input_Var-0", prefix + "b|Output_Var-0|c|Input_Var-0"],
                  "ui": {"truncated": {"nodes": False, "ports": False, "links": False}}, **changes}
        return read("dock_workspace_observe", "workspace.observe", {"scope": "graph"}, output)

    def test_inventory_from_actual_fixture(self):
        self.run_oracle(self.calls(), self.answer, passed=True)

    def test_viewport_navigation(self):
        for action in ("pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"):
            args = {**SCOPE, "operation_id": "view", "action": action}
            if action == "pan":
                args.update(delta_x=100, delta_y=0)
            event = read("dock_canvas_nodes_viewport", "canvas.nodes.viewport", args,
                         {**SCOPE, "package_saved": False}, gesture=True)
            self.run_oracle([event] + self.calls(), self.answer, passed=True)

    def test_extra_unlinked_node(self):
        ports = self.inventory()["ports"]
        ports.append(dict(ports[1], node_id="another-calculator"))
        for other in ([], [self.graph()]):
            self.run_oracle(other + self.calls(ports=ports), self.answer, check="observation")

    def test_inventory_does_not_override_observed_label(self):
        nodes = [{"node_ref": {"node_label": key}, "label_text": value}
                 for key, value in zip("abc", ["Старт", "Расчёт", "Переименован"])]
        self.run_oracle(self.calls() + [self.graph(nodes=nodes)], self.answer, check="observation")

    def test_inventory_cannot_hide_unlabelled_node(self):
        nodes = self.graph_nodes()
        extra = {"node_id": "11111111-2222-4333-8444-555555555555", "type": "calculator",
                 "node_ref": {"kind": "node"}, "ports": []}
        for kind in ("calculator", "variables.user"):
            graph = self.graph(nodes=[*nodes, dict(extra, type=kind)])
            for calls in ([*self.calls(), graph], [graph, *self.calls()]):
                self.run_oracle(calls, self.answer, check="observation")
        # A known calculator without a caption can still be identified by its GUID.
        nodes[0] = dict(extra, node_id=self.inventory()["ports"][0]["node_id"])
        self.run_oracle(self.calls() + [self.graph(nodes=nodes)], self.answer, passed=True)

    def test_builtin_variable_ports_are_not_user_nodes(self):
        ports = self.inventory()["ports"]
        ports.append(dict(ports[1], node_id="623366c0-6e45-5278-b89a-a9ed30e6e7ce"))
        self.run_oracle(self.calls(ports=ports), self.answer, passed=True)

    def test_graph_alone_or_with_inspector(self):
        self.run_oracle([self.graph()], self.answer, passed=True)
        other = [tool("dock_canvas_nodes_" + name, {"action": action}, {}) for name, action in (
            ("view", "select_nodes"), ("view", "show_inspector"), ("inspector", "read"),
            ("inspector", "expand"), ("port_label", "inspect"), ("commands", "inspect"),
            ("label", "inspect"), ("viewport", "inspect"), ("palette", "inspect"))]
        self.run_oracle([*other, self.graph()], self.answer, passed=True)

    def test_graph_must_be_complete_and_bound(self):
        for changes in ({"links": []}, {"package_identity": {"path": "foreign.lgp"}},
                        {"ui": {"truncated": {"nodes": False, "links": True}}}):
            self.run_oracle([self.graph(**changes)], self.answer, check="observation")

    def test_corrupt_port(self):
        for field, value in (("direction", "input"), ("port_id", "wrong"), ("suffix", "Output_Var-1"),
                             ("node_id", "foreign"), ("subtype", 9)):
            ports = self.inventory()["ports"]
            ports[1][field] = value
            self.run_oracle(self.calls(ports=ports), self.answer, check="observation")

    def test_corrupt_edge(self):
        for field in ("source_node_id", "source_port_id", "target_node_id", "target_port_id"):
            links = self.inventory()["links"]
            links[0][field] = "foreign"
            self.run_oracle(self.calls(links=links), self.answer, check="observation")

    def test_wrong_workflow(self):
        self.run_oracle(self.calls(workflow_id="other"), self.answer, check="observation")

    def test_preview_inspection_only(self):
        for name, args in (("dock_preview_panel", {"action": "inspect_port_menu"}),
                           ("dock_scenario_preview", {"port_kind": "variables"})):
            self.run_oracle([tool(name, args, {}), self.graph()], self.answer, passed=True)
        self.run_oracle(self.calls() + [tool("dock_scenario_preview", {"pin": True}, {})],
                        self.answer, check="read-only")

    def test_reverse_edge_in_report(self):
        edges = [list(edge) for edge in self.answer["links"]]
        edges[0][0], edges[0][2] = edges[0][2], edges[0][0]
        self.run_oracle(self.calls(), dict(self.answer, links=edges), check="final-report")

    def test_mutations(self):
        for name, args in (
            ("dock_canvas_nodes_layout", {"action": "move_node"}),
            ("dock_canvas_nodes_label", {"action": "set_manual"}),
            ("dock_canvas_nodes_link_label", {"action": "cancel"}),
            ("dock_scenario_ports_order", {"mode": "set_output_counts"}),
            ("dock_scenario_execution", {"mode": "activate_node"}),
            ("dock_scenario_link", {}), ("dock_scenario_link_remove", {}),
            ("dock_variables_scenario_link", {"change": "connect"}),
            ("dock_node_read", {"execution": "execute"}),
        ):
            self.run_oracle([self.graph(), tool(name, args, {})], self.answer, check="read-only")
