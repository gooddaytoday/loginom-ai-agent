#!/usr/bin/env python3
"""Verify one in-memory Warehouse create, read and cancel in the seeded package."""

from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s39-preview-structured"))
from readonly_oracle import obj, rows, run, verified_output

PACKAGE = "warehouse_smoke.lgp"
TOOL = "dock_connection_warehouse"
TITLE = "Контрольное хранилище"
HOST = "dw-smoke.invalid"
SERVER = HOST + "/3050"
DATABASE = "/data/warehouse_smoke.fdb"
ADDRESS = f"{SERVER}:{DATABASE}"
SETTINGS = {
    "connection_string": ADDRESS, "label_mode": "custom", "title": TITLE,
    "login_prompt": True, "character_set": "UTF8", "quote_names": True,
}
BASE_ARGS = {"action", "document_id", "workflow_id", "operation_id"}
GUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)


def same_fields(actual, expected):
    return all(type(actual.get(key)) is type(value) and actual[key] == value for key, value in expected.items())


def case_allows(tool, args):
    if tool != TOOL:
        return False
    if not all(isinstance(args.get(key), str) and args[key] for key in BASE_ARGS):
        return False

    action = args.get("action")
    options = {key: value for key, value in args.items() if key not in BASE_ARGS}
    if action == "create":
        expected = {**SETTINGS, "login": ""}
        settings = obj(options.get("settings"))
        return options.keys() == {"settings"} and settings.keys() == expected.keys() and same_fields(settings, expected)

    connection_id = options.pop("connection_id", None)
    if not isinstance(connection_id, str) or not GUID.fullmatch(connection_id):
        return False
    if action == "read":
        return options == {"include_properties": True, "connection_dialog": {"action": "inspect"}} and (
            options["include_properties"] is True
        )
    if action == "cancel":
        return options == {"settings": {"comment": "discard-smoke"}, "verify_stay_open": True} and (
            options["verify_stay_open"] is True
        )
    return False


def warehouse_output(call, scope):
    output = verified_output(call, "connection.warehouse", scope)
    action = call["input"].get("action")
    if (
        output.get("action") == action and output.get("scope") == "wizard"
        and output.get("provider") == "warehouse" and output.get("label") == TITLE
        and output.get("active") is False and output.get("status") in ("untested", "off")
        and call["receipt"].get("effect_possible") is (action == "create")
        and not {"test_passed", "test_message", "test_error_category", "tested_settings", "live_verified",
                 "deactivated_for_edit"}.intersection(output)
        and same_fields(obj(output.get("settings")), SETTINGS)
        and same_fields(obj(output.get("auth")), {"login_set": False, "login_prompt": True, "secret_applied": False})
    ):
        return output
    return {}


def observations(calls):
    warehouse_calls = [(call, scope) for call, scope in calls if call["short_tool"] == TOOL]
    actions = [call["input"].get("action") for call, _ in warehouse_calls]
    if actions != ["create", "read", "cancel"]:
        return
    scope = warehouse_calls[0][1]
    if not scope or any(current_scope != scope for _, current_scope in warehouse_calls):
        return
    if not all(case_allows(TOOL, call["input"]) for call, _ in warehouse_calls):
        return
    if len({call["input"].get("operation_id") for call, _ in warehouse_calls}) != 3:
        return

    create, read, cancel = (warehouse_output(call, scope) for call, _ in warehouse_calls)
    connection_id = create.get("connection_id")
    if not isinstance(connection_id, str) or not GUID.fullmatch(connection_id):
        return
    targets = [
        read.get("connection_id"), cancel.get("connection_id"),
        warehouse_calls[1][0]["input"]["connection_id"], warehouse_calls[2][0]["input"]["connection_id"],
    ]
    if any(not isinstance(target, str) or target.lower() != connection_id.lower() for target in targets):
        return

    dialog = obj(read.get("connection_dialog_state"))
    if (
        not same_fields(dialog, {
            "initial_mode": "remote", "initial_protocol": "tcpip", "initial_database": DATABASE,
        })
        or dialog.get("initial_server") not in (HOST, SERVER, "127.0.0.1")
        or "applied_string" not in dialog or dialog["applied_string"] is not None
    ):
        return
    if not any(
        isinstance(prop.get("name"), str)
        and prop["name"].casefold() in ("кодовая страница", "кодировка") and prop.get("value") == "UTF8"
        and prop.get("value_redacted") is not True
        for prop in rows(read.get("properties"))
    ):
        return
    if (
        cancel.get("stayed_open") is not True or create["settings"] != read["settings"]
        or cancel["settings"] != read["settings"] or cancel["settings"].get("comment") == "discard-smoke"
    ):
        return

    yield {
        "connection_id": connection_id, "provider": read["provider"], "active": read["active"],
        "title": read["label"], "connection_string": read["settings"]["connection_string"],
        "login_prompt": read["settings"]["login_prompt"], "character_set": read["settings"]["character_set"],
        "quote_names": read["settings"]["quote_names"], "stayed_open": cancel["stayed_open"],
    }


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, case_allows, observations, allowlist_check="in-memory"))
