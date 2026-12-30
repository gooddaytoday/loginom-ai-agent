#!/usr/bin/env python3
"""Verify the mapping wizard and the source edge for the exact seeded input."""

from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s34-connections-postgresql"))
from wave11_oracle import PACKAGES, guid, obj, rows, run, verified

# Wave 7 s24-scenario-ports fixture, copied byte for byte.
PACKAGE = "ports_demo.lgp"
SOURCE, TARGET = "Старт", "Расчёт"
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    workflow = ET.fromstring(archive.read("Unit_0/Unit.xml")).find("WorkFlow")
SOURCE_ID = workflow.find(f'Nodes/Item[@DisplayName="{SOURCE}"]').attrib["Guid"]
TARGET_ID = workflow.find(f'Nodes/Item[@DisplayName="{TARGET}"]').attrib["Guid"]
SOURCE_PORT = workflow.find(f'Links/Item/SourcePort[@NodeGuid="{SOURCE_ID}"]').attrib["PortGuid"]
TARGET_PORT = workflow.find(f'Links/Item/TargetPort[@NodeGuid="{TARGET_ID}"]').attrib["PortGuid"]
CANVAS_ACTIONS = {
    "dock_canvas_nodes_view": ("inspect", "graph", "table", "select_nodes", "reveal_node",
                               "show_inspector", "hide_inspector"),
    "dock_canvas_nodes_inspector": ("read", "expand"),
    "dock_canvas_nodes_label": ("inspect",),
    "dock_canvas_nodes_commands": ("inspect",),
    "dock_canvas_nodes_port_label": ("inspect", "cancel"),
    "dock_canvas_nodes_palette": ("inspect", "filter", "clear"),
    "dock_canvas_nodes_viewport": ("inspect", "pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"),
}


def case_allows(name, args):
    action = args.get("action")
    if name == "dock_variables_mapping":
        return (args.get("kind") == "mapping" and args.get("change") in ("inspect", "find")
                or args.get("kind") == "derived_output" and args.get("change") == "inspect")
    if name in ("dock_package_variable_list", "dock_scenario_variable_read"):
        return True
    if name == "dock_scenario_preview":
        return args.get("pin", False) is False
    if name == "dock_preview_panel":
        return action in ("inspect", "inspect_port_menu", "open", "select_tab", "select_canvas")
    if name == "dock_preview_structured":
        return action in ("read", "sort", "toggle_tree_node")
    if name == "dock_preview_table":
        return action in ("read", "form_navigate", "form_search")
    if name == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    return action in CANVAS_ACTIONS.get(name, ())


def link_observed(call, output, scope):
    if call["short_tool"] == "dock_canvas_ports_read":
        if (not verified(call, "studio.canvas.ports.read") or output.get("package_saved") is not False
                or (output.get("document_id"), output.get("workflow_id")) != scope):
            return False
        return any(
            tuple(guid(edge.get(key)) for key in ("source_node_id", "source_port_id", "target_node_id", "target_port_id"))
            == (SOURCE_ID, SOURCE_PORT, TARGET_ID, TARGET_PORT)
            for edge in rows(output.get("links"))
        )
    if call["short_tool"] != "dock_workspace_observe" or call["receipt"].get("action_key") != "workspace.observe":
        return False
    identity = obj(output.get("graph_identity"))
    prefix = identity.get("native_prefix")
    truncation = obj(obj(output.get("ui")).get("truncated"))
    if (identity.get("status") != "observed" or not isinstance(prefix, str) or not prefix
            or obj(output.get("package_identity")).get("path") != f"{PACKAGES}/{PACKAGE}"
            or any(truncation.get(key) is not False for key in ("nodes", "links", "ports"))):
        return False
    keys = {}
    for node in rows(output.get("nodes")):
        label = node.get("label_text")
        if label not in (SOURCE, TARGET):
            continue
        expected_id = SOURCE_ID if label == SOURCE else TARGET_ID
        key = obj(node.get("node_ref")).get("node_label")
        if (label in keys or not isinstance(key, str) or not key or "|" in key
                or ("node_id" in node and guid(node["node_id"]) != expected_id)):
            return False
        keys[label] = key
    links = output.get("links")
    return (len(keys) == 2 and keys[SOURCE] != keys[TARGET] and isinstance(links, list)
            and f"{prefix}{keys[SOURCE]}|Output_Var-0|{keys[TARGET]}|Input_Var-0" in links)


def mapping_observed(call, output, scope):
    args = call["input"]
    if (call["short_tool"] != "dock_variables_mapping" or not verified(call, "studio.variables.mapping")
            or not all((part.get("document_id"), part.get("workflow_id")) == scope
                       and guid(part.get("node_id")) == TARGET_ID
                       and part.get("kind") == "mapping" and part.get("change") == "inspect"
                       for part in (args, output))
            or type(args.get("port")) is not int or args["port"] != 0
            or guid(output.get("port_guid")) != TARGET_PORT or output.get("changed") is not False
            or call["receipt"].get("effect_possible") is not False):
        return None
    counts = [output.get(key) for key in ("source_count", "target_count", "link_count")]
    if any(type(n) is not int or n < 0 for n in counts) or counts[2] > counts[1]:
        return None
    return dict(zip(("source_count", "target_count", "mapping_link_count"), counts))


def observed(reads):
    linked = set()
    mappings = []
    for call, output, scope in reads:
        if link_observed(call, output, scope):
            linked.add(scope)
        mapping = mapping_observed(call, output, scope)
        if mapping is not None:
            mappings.append((scope, mapping))
    return [
        {"source": SOURCE, "source_port": "Output_Var-0", "target": TARGET, "target_port": "Input_Var-0", **mapping}
        for scope, mapping in mappings if scope in linked
    ]


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, case_allows, observed))
