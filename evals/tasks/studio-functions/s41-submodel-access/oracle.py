#!/usr/bin/env python3
"""Verify the seeded submodel's access and its availability in a wizard."""

from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s40-connections-selection"))
from readonly import guid, rows, run, verified

PACKAGE = "submodel_access.lgp"
TARGET = "Проверка структуры"
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    graph = ET.fromstring(archive.read("Unit_0/Unit.xml"))
TARGET_ID = graph.find(f'./WorkFlow/Nodes/Item[@DisplayName="{TARGET}"]').attrib["Guid"]
WIZARD_ID = graph.find('./WorkFlow/Nodes/Item[@DisplayName="Выполнение узла"]').attrib["Guid"]


def case_allows(call):
    return call["short_tool"] == "dock_submodel_access" and call["input"].get("kind") in ("read", "list_targets")


def access_observed(output, args):
    if args.get("node_id") is None:
        candidates = [row for row in rows(output.get("nodes"))
                      if guid(row.get("node_id")) == TARGET_ID and row.get("label") == TARGET]
    elif guid(args["node_id"]) == guid(output.get("node_id")) == TARGET_ID:
        candidates = [output]
    else:
        return False

    return len(candidates) == 1 and all(
        guid(node.get("guid")) == TARGET_ID and node.get("modifier") == "private"
        and node.get("name") == "" and node.get("name_editable") is False
        and node.get("supports_visibility") is True and node.get("is_derived_instance") is False
        and "visibility_icon" in node and node["visibility_icon"] is None
        for node in candidates
    )


def observed(reads):
    access_scopes = set()
    listings = []
    for call, output, scope in reads:
        args = call["input"]
        kind = args.get("kind")
        if (not case_allows(call) or not verified(call, "scenario.submodel.access")
                or output.get("kind") != kind or output.get("package_saved") is not False
                or call["receipt"].get("effect_possible") is not False):
            continue
        if kind == "read" and access_observed(output, args):
            access_scopes.add(scope)
        if (kind == "list_targets" and args.get("wizard") == output.get("wizard") == "execute"
                and guid(args.get("node_id")) == guid(output.get("node_id")) == WIZARD_ID):
            path = ["Узлы в текущем модуле", TARGET]
            if any(row.get("path") == path and row.get("text") == TARGET and row.get("selectable") is True
                   for row in rows(output.get("targets"))):
                listings.append((scope, path))
    return [{"modifier": "private", "name": "", "target_path": path}
            for scope, path in listings if scope in access_scopes]


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, observed, case_allows))
