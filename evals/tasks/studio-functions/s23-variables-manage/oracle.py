#!/usr/bin/env python3
"""Check package values, local shadowing and the resolved origin of each value."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
from readonly_oracle import obj, run, verified

PACKAGE = {"Region": {"type": "string", "value": "Север"}, "Rate": {"type": "real", "value": 0.125}}
LOCAL = {"Region": {"type": "string", "value": "Урал"}}
EFFECTIVE = {"Region": dict(LOCAL["Region"], source_port=4), "Rate": dict(PACKAGE["Rate"], source_port=3)}
EXPECTED = {"package": PACKAGE, "local": LOCAL, "effective": EFFECTIVE}
PORTS = {3: PACKAGE, 4: LOCAL, 0: EFFECTIVE}
REQUIRED = {(port, name) for port, values in PORTS.items() for name in values}
BUILTIN = "0a57fb1a-8e11-58ce-9b8f-9a5341dbec93"
SOCKETS = {
    0: "b671426b-642b-3e7c-b9a9-9653573f3199",
    3: "cdece2e4-848d-331b-96e0-b52a51909547",
    4: "8f72d2e6-ba56-3732-b12e-98badbeafe47",
}


def inspection(name, args):
    if name in ("dock_package_variable_list", "dock_scenario_variable_read"):
        return not any(key in args for key in ("change", "action", "mode"))
    if name == "dock_node_apply":
        # Documented prerequisite for a port-4 snapshot. Close the untouched wizard.
        target = obj(args.get("target"))
        return (target.get("kind") == "existing" and target.get("type") == "variables.user"
                and set(target) <= {"kind", "type", "ref"}
                and args.get("mode") == "values" and args.get("finish") == "close"
                and args.get("parameters") == {"variables": []}
                and not any(args.get(k) for k in ("inputs", "variable_inputs", "mappings"))
                and not obj(args.get("read")).get("ports") and not obj(args.get("read")).get("variable_ports"))
    return False


def snapshot(call, output, scope):
    receipt = call["receipt"]
    node = obj(receipt.get("node"))
    if ((node.get("document_id"), node.get("workflow_id")) != scope or node.get("node_id") != BUILTIN
            or not receipt.get("operation_id") or receipt["operation_id"] != call["input"].get("operation_id")
            or receipt.get("cleanup_complete") is not True or receipt.get("package_saved") is not False
            or obj(receipt.get("execution")).get("status") != "not_requested"):
        return []
    ports = output.get("variable_ports")
    if not isinstance(ports, list) or len(ports) != 1:
        return []
    port = obj(ports[0])
    rows = port.get("variables")
    if (port.get("port") == 4 and port.get("port_guid") == SOCKETS[4] and port.get("source") == "snapshot"
            and port.get("fresh") is True and port.get("complete") is True
            and port.get("package_modified") is False and isinstance(rows, list) and port.get("count") == len(rows)):
        return rows
    return []


def preview(call, output, scope):
    args = call["input"]
    index = args.get("port_index")
    ports = output.get("ports")
    if (not verified(call, "scenario.preview") or type(index) is not int or index not in SOCKETS
            or output.get("pinned") is not False or output.get("execution_started") is not False
            or output.get("package_saved") is not False or output.get("completeness") != "complete"
            or not isinstance(ports, list) or len(ports) != 1):
        return []
    for part in (args, output):
        if ((part.get("document_id"), part.get("workflow_id")) != scope or part.get("node_id") != BUILTIN
                or part.get("port_kind") != "variables" or part.get("port_index") != index):
            return []
    port = obj(ports[0])
    rows = port.get("variables")
    if (port.get("port") == index and port.get("port_guid") == SOCKETS[index]
            and port.get("port_kind") == "variables" and port.get("sample_complete") is True
            and isinstance(rows, list) and port.get("variable_count") == len(rows)):
        return rows
    return []


def structured_rows(panel, call, output, scope):
    # The structured reply omits port identity. Require the same active panel.
    if panel is None:
        return None, []
    opened, active, original_scope = panel
    args = call["input"]
    if (scope != original_scope or call["panel_revision"] != opened["panel_revision"]
            or not verified(opened, "preview.panel") or not verified(call, "preview.structured")
            or not all((p.get("document_id"), p.get("workflow_id")) == scope
                       for p in (opened["input"], active, args, output))
            or active.get("action") != opened["input"].get("action")
            or active.get("active_node_id") != BUILTIN or active.get("active_port_kind") != "variables"
            or active.get("state") != "ready" or active.get("view_kind") != "variables"
            or active.get("visible") is not True or active.get("execution_started") is not False
            or active.get("package_saved") is not False or output.get("package_saved") is not False
            or args.get("action") != "read" or args.get("kind", "variables") != "variables"
            or output.get("kind") != "variables" or output.get("response_truncated", False) is not False):
        return None, []
    port = next((p for p, guid in SOCKETS.items() if active.get("active_port_guid") == guid), None)
    rows = output.get("rows")
    if (port is None or not isinstance(rows, list) or output.get("row_count") != len(rows)
            or output.get("total_count") != len(rows)
            or obj(active.get("summary")).get("variable_count") not in (None, len(rows))):
        return None, []
    result = []
    for row in rows:
        if (obj(row).get("value_truncated") is not False or row.get("contains_replacement") is not False
                or not isinstance(row.get("display_value"), str)):
            return None, []
        value = row["display_value"]
        if row.get("data_type") == "real":
            try:
                value = float(value.replace(",", "."))
            except ValueError:
                return None, []
        result.append({"name": row.get("name"), "cell": {
            "type": row.get("data_type"), "value": value, "is_null": row.get("is_null"),
        }})
    return port, result


def observed(reads):
    found = {}
    panel = None
    for call, output, scope in reads:
        args = call["input"]
        name = call["short_tool"]
        if name == "dock_preview_panel":
            panel = (call, output, scope)
            continue
        if name == "dock_preview_structured":
            port, rows = structured_rows(panel, call, output, scope)
        elif name == "dock_scenario_variable_read":
            port = args.get("port")
            rows = output.get("variables")
            names = args.get("names")
            if (not verified(call, "scenario.variable.read") or call["receipt"].get("effect_possible") is not False
                    or output.get("package_saved") is not False or type(port) is not int or port not in PORTS
                    or output.get("port") != port or not isinstance(rows, list) or not isinstance(names, list)
                    or not all((part.get("document_id"), part.get("workflow_id")) == scope for part in (args, output))
                    or [str(obj(row).get("name")).casefold() for row in rows] != [str(n).casefold() for n in names]):
                continue
        elif name == "dock_scenario_preview":
            port = args.get("port_index")
            rows = preview(call, output, scope)
        elif name in ("dock_node_read", "dock_node_wait", "dock_node_status"):
            port = 4
            rows = snapshot(call, output, scope)
        else:
            continue
        for row in rows:
            cell = obj(obj(row).get("cell"))
            for key, expected in PORTS[port].items():
                if str(obj(row).get("name")).casefold() != key.casefold():
                    continue
                # Preview has no source_port. The three separately proved values distinguish
                # the local override from the package fallback in this fixture.
                origin = expected.get("source_port", port)
                source = row.get("source_port") if name == "dock_scenario_variable_read" else row.get("source_port", origin)
                if (source != origin or cell.get("is_null") is not False
                        or cell.get("type") != expected["type"] or cell.get("value") != expected["value"]):
                    return False
                found.setdefault(scope, set()).add((port, key))
    return any(keys == REQUIRED for keys in found.values())


if __name__ == "__main__":
    sys.exit(run(__file__, ["scope_demo.lgp"], inspection, observed, lambda answer: answer == EXPECTED))
