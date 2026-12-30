#!/usr/bin/env python3
"""Verify the property tree for the seeded calculator."""

from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s40-connections-selection"))
from readonly import guid, run, verified

PACKAGE = "canvas_demo.lgp"
NODE_LABEL = "Calc"
BRANCH = "Входные порты"
LOCALE = "Локаль"
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    graph = ET.fromstring(archive.read("Unit_0/Unit.xml"))
NODE_ID = graph.find(f'./WorkFlow/Nodes/Item[@DisplayName="{NODE_LABEL}"]').attrib["Guid"]


def observed(reads):
    answers = []
    for call, output, _ in reads:
        args = call["input"]
        if (call["short_tool"] != "dock_canvas_nodes_inspector" or not verified(call, "canvas.nodes.inspector")
                or args.get("action") != "expand" or args.get("branch") != [BRANCH]
                or guid(args.get("node_id")) != NODE_ID or guid(output.get("node_id")) != NODE_ID
                or output.get("package_saved") is not False):
            continue
        columns, tree = output.get("columns"), output.get("rows")
        if (not isinstance(columns, list) or len(columns) != 2
                or not all(isinstance(column, str) and column for column in columns)
                or not isinstance(tree, list) or not tree
                or any(not isinstance(row, dict) or type(row.get("depth")) is not int
                       or row["depth"] < 0 or not isinstance(row.get("property"), str)
                       or "value" not in row or not isinstance(row["value"], (str, type(None))) for row in tree)
                or tree[0]["depth"] != 0 or tree[0]["value"] != NODE_LABEL):
            continue
        locale_rows = [row for row in tree if row["property"] == LOCALE and row["depth"] == 1]
        if len(locale_rows) != 1:
            continue
        for index, row in enumerate(tree):
            if row["property"] != BRANCH or row["depth"] != 1:
                continue
            children = []
            for child in tree[index + 1:]:
                if child["depth"] <= row["depth"]:
                    break
                if child["depth"] == row["depth"] + 1:
                    children.append(child["property"])
            if children:
                answers.append({"node": NODE_LABEL, "columns": columns, "locale": locale_rows[0]["value"],
                                "input_port_rows": children})
    return answers


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, observed))
