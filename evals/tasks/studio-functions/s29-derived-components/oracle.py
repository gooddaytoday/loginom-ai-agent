#!/usr/bin/env python3
"""Verify the readback from Studio and independently collected package hashes."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s29-derived-components"
PACKAGE = "/qa_designer/packages/derived_smoke.lgp"
CHECK = "derived-component-read"
TOOL = "dock_derived_component"
ACTION = "scenario.derived_component"
BASE_NODE = "d5f28d85-cb13-57ef-ac41-aa0502bb3204"
VENDOR = "b54a8fd7-e5b0-5630-91df-774f716322af"
VENDOR_ITEM = "c57d3f5c-73c1-5f22-a6a8-4e8b98126906"
LABEL = "Производная проверка"
DESCRIPTION = "Локальный компонент для чтения"
READBACK_DETAIL = "local public derived definition, intact base and exactly the seeded target flags"


def is_read_only(call):
    tool, args = call["short_tool"], call["input"]
    if tool == "dock_prepare":
        return args.get("intent") in ("open_package", "existing_workflow")
    if tool in ("dock_workspace_observe", "dock_operation_inspect", "dock_action_describe", "dock_diagnostics"):
        return True
    if tool == "dock_node_read":
        return args.get("execution") != "execute"
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    if tool == "dock_access_manage":
        return args.get("action") in ("module_list", "reference_list", "find_object", "package_properties_read")
    if tool == TOOL:
        change = args.get("change")
        # delete_socket only inspects the ownership/IsDerived guard and closes the wizard.
        return isinstance(change, dict) and (
            change.get("kind") == "list" and change.get("scope", "module") in ("module", "palette")
            or change.get("kind") == "delete_socket"
        )
    if tool == "dock_submodel_access":
        return args.get("kind") == "list_targets"

    return not tool.startswith("dock_") and tool not in ("bash", "edit", "write", "apply_patch")


def prepared_workspace(call):
    receipt = call["receipt"] or {}
    workspace = receipt.get("workspace")
    if call["status"] != "completed" or receipt.get("prepared") is not True or not isinstance(workspace, dict):
        return None
    package = workspace.get("package_ref")
    workflow = workspace.get("workflow_ref")
    if (
        workspace.get("status") == "READY"
        and isinstance(package, dict) and package.get("path") == PACKAGE
        and isinstance(workflow, dict) and workflow.get("workflow_id")
        and workspace.get("document_id")
    ):
        return workspace
    return None

def verified_operation(call, workspace):
    args, receipt = call["input"], call["receipt"]
    output = oc.extract_receipt_payload(receipt)
    workflow_id = workspace["workflow_ref"]["workflow_id"]
    document_id = workspace["document_id"]
    return (
        receipt.get("action_key") == ACTION and receipt.get("phase") == "verified"
        and receipt.get("cleanup_complete") is True
        and bool(args.get("operation_id")) and receipt.get("operation_id") == args["operation_id"]
        and all(part.get("document_id") == document_id and part.get("workflow_id") == workflow_id
                for part in (args, output))
    )


def matches_readback(call, workspace):
    if not verified_operation(call, workspace):
        return False
    args, receipt = call["input"], call["receipt"]
    output = oc.extract_receipt_payload(receipt)
    change, vendors = args.get("change"), output.get("vendors")
    if not (
        isinstance(change, dict) and change.get("kind") == output.get("kind") == "list"
        and receipt.get("effect_possible") is False and output.get("applied") is False
        and output.get("package_saved") is False and isinstance(vendors, list)
    ):
        return False
    # The package stores both the definition item's GUID and the derived vendor GUID.
    matching = [vendor for vendor in vendors if isinstance(vendor, dict)
                and vendor.get("vendor_id") in (VENDOR, VENDOR_ITEM)]
    if len(matching) != 1:
        return False
    vendor = matching[0]
    return (
        vendor.get("display_name") == LABEL and vendor.get("description") == DESCRIPTION
        and vendor.get("base_node_id") == BASE_NODE and vendor.get("base_missing") is False
        and vendor.get("visibility") == "public" and vendor.get("is_external") is False
        and vendor.get("allow_execute") is False and vendor.get("allow_derived") is True
    )


def verified_readback(events):
    workspace = None
    for call in events["tool_calls"]:
        if call["short_tool"] == "dock_prepare":
            workspace = prepared_workspace(call)
        elif workspace and call["short_tool"] == TOOL and oc.receipt_succeeded(call):
            if matches_readback(call, workspace):
                return True
    return False


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path,
             seed_manifest_path, exit_code, secrets_file):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir)
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    secret_leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    save_count = oc.count_save_calls(events)
    forbidden = sorted({call["short_tool"] for call in events["tool_calls"] if not is_read_only(call)})
    save_receipt = any(
        any(type(output.get(key)) is int and output[key] > 0 for key in ("save", "save_as"))
        for output in (oc.extract_receipt_payload(call["receipt"]) for call in events["tool_calls"])
    )

    seed = oc.load_optional_json(seed_manifest_path)
    files = seed.get("files") if seed else None
    if (
        isinstance(files, list) and len(files) == 1 and isinstance(files[0], dict)
        and seed.get("task_id") == TASK_ID and files[0].get("studio_path") == PACKAGE
        and files[0].get("container_path") == "/workdir/UserStorage" + PACKAGE
        and files[0].get("sha256") == oc.sha256_file(
            Path(__file__).with_name("fixtures") / PACKAGE.rsplit("/", 1)[1])
    ):
        unchanged, hash_detail = oc.verify_seed_files_unchanged(oc.load_optional_json(stand_inspect_path), seed)
    else:
        unchanged, hash_detail = False, "missing or mismatched task seed manifest"

    checks = [
        oc.make_check("provider-ok", exit_code == 0 and not provider_errors and not timeouts and not secret_leaks,
                      f"exit={exit_code}; provider_errors={len(provider_errors)}; "
                      f"ipc_timeouts={len(timeouts)}; secret_findings={len(secret_leaks)}"),
        oc.make_check(CHECK, verified_readback(events), READBACK_DETAIL),
        oc.make_check("read-only", not forbidden, f"forbidden tools: {', '.join(forbidden) or 'none'}"),
        oc.make_check("no-save", save_count == 0 and not save_receipt and unchanged,
                      f"Save/SaveAs calls={save_count}; positive receipt counters={save_receipt}; {hash_detail}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    verdict = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                       stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                       exit_code=args.exit_code, secrets_file=args.secrets_file)
    sys.exit(oc.write_oracle_report(verdict, args.output))
