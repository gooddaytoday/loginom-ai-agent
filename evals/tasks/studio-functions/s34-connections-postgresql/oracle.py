#!/usr/bin/env python3
"""Check the inactive PostgreSQL wizard's configuration without a connection attempt."""

from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree as ET

from wave11_oracle import guid, obj, run, verified

# The package keeps the native XML layout from Wave 2's sqlite_connections.lgp.
PACKAGE = "postgresql_smoke.lgp"
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    card = ET.fromstring(archive.read("Unit_0/Unit.xml")).find("./Connections/Nodes/Item")
CARD_ID = card.attrib["Guid"]
LABEL = card.attrib["DisplayName"]
ADDRESS = card.find("./Component/Engine/Connection/Database").attrib["DatabasePath"]


def case_allows(name, args):
    action = args.get("action")
    if name == "dock_connection_postgres":
        return (action == "read" and args.get("allow_deactivate", False) is False
                and not ({"settings", "ssl", "refresh_title"} & args.keys())
                and ("connection_dialog" not in args or args["connection_dialog"] == {"action": "inspect"}))
    if name == "dock_connection_card":
        return action in ("read", "read_sqlite")
    if name == "dock_connection_manage":
        return action in ("list", "read_access")
    if name == "dock_connection_ui":
        return action in ("inspect_workbench", "inspect_properties", "inspect_scenario_connections", "search", "filter")
    if name == "dock_connection_postgres_manage":
        return action == "inspect_references"
    if name == "dock_connection_dialog":
        return (action == "edit_common_fields" and args.get("finish") == "discard"
                and set(args) <= {"operation_id", "document_id", "workflow_id", "action", "target_label",
                                  "connection_id", "finish", "open_via", "verify_sort_preserved"})
    return False


def observed(reads):
    answers = []
    for call, output, scope in reads:
        args = call["input"]
        receipt = call["receipt"]
        if (call["short_tool"] != "dock_connection_postgres" or not verified(call, "connection.postgres")
                or not case_allows(call["short_tool"], args)
                or not all((part.get("document_id"), part.get("workflow_id")) == scope for part in (args, output))
                or guid(output.get("connection_id")) != CARD_ID
                or not (guid(args.get("connection_id")) == CARD_ID or args.get("label") == LABEL)
                or output.get("action") != "read" or output.get("provider") != "postgres"
                or output.get("active") is not False or output.get("status") not in ("untested", "off")
                or receipt.get("effect_possible") is not False or output.get("package_saved") is not False
                or output.get("deactivated_for_edit") is True or "test_passed" in output or "live_verified" in output):
            continue
        settings = obj(output.get("settings"))
        use_ssl = obj(settings.get("ssl")).get("use_ssl")
        login_prompt = settings.get("login_prompt")
        if (settings.get("connection_string") != ADDRESS or type(use_ssl) is not bool
                or type(login_prompt) is not bool):
            continue
        answers.append({"provider": "postgres", "active": False, "connection_string": ADDRESS,
                        "login_prompt": login_prompt, "use_ssl": use_ssl})
    return answers


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, case_allows, observed))
