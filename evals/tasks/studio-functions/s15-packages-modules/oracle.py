#!/usr/bin/env python3
"""Check the read-only Studio Files and module inventories."""

from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, is_read_only, verify_storage_unchanged

TASK_ID = "s15-packages-modules"
DIRECTORY = "/qa_designer/packages"
READ_TOOLS = {"dock_action_describe", "dock_operation_inspect", "dock_workspace_observe", "dock_canvas_ports_read"}
READ_ACTIONS = {
    "dock_access_manage": ("action", {"module_list", "reference_list", "package_properties_read"}),
    "dock_storage_browse": ("command", {"open", "inspect", "navigate", "refresh", "return", "open_package"}),
}


def fixture_modules():
    result = {}
    for package in sorted((Path(__file__).parent / "fixtures").glob("*.lgp")):
        with zipfile.ZipFile(package) as archive:
            units = [ET.fromstring(archive.read(name)) for name in archive.namelist()
                     if name.startswith("Unit_") and name.endswith("/Info.xml")]
        result[package.name] = {unit.attrib["Name"]: unit.attrib["DisplayName"] for unit in units}
    return result


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path, seed_manifest_path,
             exit_code, secrets_file=None):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    manifest = oc.load_optional_json(seed_manifest_path)
    unchanged, detail = verify_storage_unchanged(oc.load_optional_json(stand_inspect_path), manifest)
    expected = fixture_modules()
    paths = {f"{DIRECTORY}/{name}": name for name in expected}
    seeded = {file.get("studio_path") for file in (manifest or {}).get("files", [])}
    unchanged = unchanged and paths.keys() <= seeded
    saves = count_saves(events)
    errors = oc.detect_provider_errors(events, stderr, archive_dir=archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))

    bindings = {}
    listed = False
    observed = set()
    non_read = set()
    for call in events["tool_calls"]:
        name = call["short_tool"]
        if not name.startswith("dock_") or name in READ_TOOLS:
            continue
        receipt = call["receipt"] or {}
        if name == "dock_prepare":
            args = call["input"]
            if not any(is_read_only(name, args, package) for package in paths):
                non_read.add(name)
                continue
            workspace = receipt.get("workspace") or {}
            path = (workspace.get("package_ref") or {}).get("path")
            binding = (workspace.get("document_id"), (workspace.get("workflow_ref") or {}).get("workflow_id"))
            if (
                call["status"] == "completed" and receipt.get("prepared") is True
                and workspace.get("status") == "READY" and path in paths
                and all(isinstance(part, str) and part for part in binding)
            ):
                bindings[binding] = paths[path]
            continue
        if name not in READ_ACTIONS:
            non_read.add(name)
            continue
        field, allowed = READ_ACTIONS[name]
        action = call["input"].get(field)
        if not isinstance(action, str) or action not in allowed:
            non_read.add(name)
            continue
        if not oc.receipt_succeeded(call):
            continue
        payload = oc.extract_receipt_payload(receipt)
        if name == "dock_storage_browse" and payload.get("directory") == DIRECTORY and payload.get("complete") is True:
            entries = {item.get("path") for item in payload.get("entries", []) if item.get("kind") == "file"}
            listed |= paths.keys() <= entries
        if name == "dock_access_manage" and action == payload.get("action") == "module_list":
            package = bindings.get((payload.get("document_id"), payload.get("workflow_id")))
            modules = payload.get("modules")
            if (
                package and isinstance(modules, list) and len(modules) == len(expected[package])
                and {item.get("module_id"): item.get("label") for item in modules} == expected[package]
                and payload.get("applied") is False and payload.get("package_saved") is False
            ):
                observed.add(package)

    final = events["final_text"].strip().removeprefix("```json").removesuffix("```").strip()
    report = oc.parse_json_safe(final)
    inventory = {name: list(modules.values()) for name, modules in expected.items()}
    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not errors, f"provider_errors={errors}"),
        oc.make_check("no_ipc_timeouts", not oc.detect_ipc_timeouts(events, stderr), "Studio tool calls settled"),
        oc.make_check("package_listing", listed, "Complete Files listing includes the seeded packages"),
        oc.make_check("module_listing", bool(expected) and observed == expected.keys(), f"Observed packages: {sorted(observed)}"),
        oc.make_check("read_only", not non_read, f"Tools outside the read-only workflow: {sorted(non_read)}"),
        oc.make_check("final_report", report == {"packages": inventory}, "Report lists the module of each package"),
        oc.make_check("save_count_zero", saves == 0, f"save_count={saves}"),
        oc.make_check("lgp_unchanged", unchanged, detail if paths.keys() <= seeded else "Target packages missing from manifest"),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=errors, save_count=saves, lgp_unchanged=unchanged)


def main():
    args = oc.parse_oracle_args()
    report = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                      stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                      exit_code=args.exit_code, secrets_file=args.secrets_file)
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
