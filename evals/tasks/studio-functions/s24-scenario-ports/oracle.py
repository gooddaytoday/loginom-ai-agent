#!/usr/bin/env python3
"""Check the directed chain from either native port IDs or a complete graph observation."""

import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
from readonly_oracle import DIRECTORY, obj, run, verified

PACKAGE = "ports_demo.lgp"
# The port inventory has GUIDs but no captions. Resolve them against the immutable seed.
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    workflow = ET.fromstring(archive.read("Unit_0/Unit.xml")).find("WorkFlow")
NODES = {n.attrib["DisplayName"]: n.attrib["Guid"] for n in workflow.findall("Nodes/Item")}
BUILTIN = workflow.find('ServiceNodes/Item[@Name="VariablesNode"]').attrib["Guid"]
# Loginom reuses each calculator's socket GUID. Bind it to the owning node.
OUT = "b671426b-642b-3e7c-b9a9-9653573f3199"
IN = "d252e390-f72d-36c4-97fc-60d86186c3c6"
EDGES = [("Старт", "Расчёт"), ("Расчёт", "Итог")]
LINKS = [[source, "Output_Var-0", target, "Input_Var-0"] for source, target in EDGES]
ACTIONS = {
    "dock_canvas_nodes_view": ("inspect", "graph", "table", "select_nodes", "reveal_node",
                               "show_inspector", "hide_inspector"),
    "dock_canvas_nodes_inspector": ("read", "expand"),
    "dock_canvas_nodes_label": ("inspect",),
    "dock_canvas_nodes_commands": ("inspect",),
    "dock_canvas_nodes_port_label": ("inspect",),
    "dock_canvas_nodes_palette": ("inspect", "filter", "clear"),
    "dock_canvas_nodes_viewport": ("inspect", "pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"),
    "dock_canvas_nodes_setup": ("inspect_cancel",),
    "dock_canvas_nodes_quick_access": ("inspect", "expand", "collapse", "component_commands"),
    "dock_scenario_notes": ("read",),
}


def inspection(name, args):
    if name == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    return args.get("action") in ACTIONS.get(name, ())


def inventory(call, output, scope):
    if (not verified(call, "studio.canvas.ports.read") or call["receipt"].get("effect_possible") is not False
            or output.get("package_saved") is not False
            or not all((p.get("document_id"), p.get("workflow_id")) == scope for p in (call["input"], output))):
        return False
    ports, links = output.get("ports"), output.get("links")
    if not isinstance(ports, list) or not isinstance(links, list) or len(links) != len(EDGES):
        return False
    endpoints = set()
    users = set()
    for port in ports:
        if obj(port).get("node_id") == BUILTIN:
            continue
        if obj(port).get("node_id") not in NODES.values():
            return False
        users.add(port["node_id"])
        if port.get("port_id") not in (OUT, IN):
            continue
        direction, suffix = ("output", "Output_Var-0") if port["port_id"] == OUT else ("input", "Input_Var-0")
        endpoint = (port["node_id"], port["port_id"])
        if (endpoint in endpoints or port.get("direction") != direction or port.get("subtype") != 3
                or port.get("suffix") not in (suffix, None)):
            return False
        endpoints.add(endpoint)
    if users != set(NODES.values()):
        return False
    for source, target in EDGES:
        if (NODES[source], OUT) not in endpoints or (NODES[target], IN) not in endpoints:
            return False
        if not any(isinstance(link, dict) and link.get("source_node_id") == NODES[source]
                   and link.get("source_port_id") == OUT and link.get("target_node_id") == NODES[target]
                   and link.get("target_port_id") == IN for link in links):
            return False
    return True


def graph(output):
    identity = obj(output.get("graph_identity"))
    prefix = identity.get("native_prefix")
    truncated = obj(obj(output.get("ui")).get("truncated"))
    nodes, links = output.get("nodes"), output.get("links")
    if (obj(output.get("package_identity")).get("path") != f"{DIRECTORY}/{PACKAGE}"
            or identity.get("status") != "observed" or not isinstance(prefix, str) or not prefix
            or any(truncated.get(k) is not False for k in ("nodes", "links", "ports"))
            or not isinstance(nodes, list) or not isinstance(links, list)):
        return False
    keys = {}
    for node in nodes:
        if obj(node).get("type") == "variables.user" and node.get("node_id", BUILTIN) == BUILTIN:
            continue
        caption = obj(node).get("label_text")
        key = obj(obj(node).get("node_ref")).get("node_label")
        if (not isinstance(key, str) or not key or "|" in key or key in keys.values()
                or not isinstance(caption, str) or caption not in NODES or caption in keys
                or node.get("node_id", NODES[caption]) != NODES[caption]):
            return False
        keys[caption] = key
    return (keys.keys() == NODES.keys() and len(links) == len(EDGES)
            and all(f"{prefix}{keys[a]}|{out}|{keys[b]}|{inp}" in links for a, out, b, inp in LINKS))


def observed(reads):
    proven = False
    for call, output, scope in reads:
        if call["short_tool"] == "dock_canvas_ports_read":
            if not inventory(call, output, scope):
                return False
            proven = True
        if (call["short_tool"] == "dock_workspace_observe" and call["receipt"].get("action_key") == "workspace.observe"
                and call["receipt"].get("effect_possible") is False):
            if graph(output):
                proven = True
            elif (obj(output.get("package_identity")).get("path") == f"{DIRECTORY}/{PACKAGE}"
                  and obj(output.get("graph_identity")).get("status") == "observed"
                  and obj(obj(output.get("ui")).get("truncated")).get("nodes") is False):
                # Ports alone cannot override a conflicting node ID or caption.
                for node in output.get("nodes") or []:
                    guid = obj(node).get("node_id")
                    if obj(node).get("type") == "variables.user" and guid in (None, BUILTIN):
                        continue
                    if guid is not None and guid not in NODES.values():
                        return False
                    label = obj(node).get("label_text")
                    if isinstance(label, str) and (label not in NODES or node.get("node_id", NODES[label]) != NODES[label]):
                        return False
    return proven


def matches(answer):
    nodes, links = answer.get("nodes"), answer.get("links")
    return (set(answer) == {"nodes", "links"} and isinstance(nodes, list) and len(nodes) == len(NODES)
            and all(label in nodes for label in NODES) and isinstance(links, list) and len(links) == len(LINKS)
            and all(link in links for link in LINKS))


if __name__ == "__main__":
    sys.exit(run(__file__, [PACKAGE], inspection, observed, matches))
