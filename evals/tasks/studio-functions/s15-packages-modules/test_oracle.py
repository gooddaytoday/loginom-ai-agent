import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


class PackagesModulesOracleTest(unittest.TestCase):
    def evaluate(self, *, swap_workflows=False, omit_package=False, mutate=False, save=False,
                 changed=False, wrong_report=False, upload=False, new_package=False, existing_package=False):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        root = Path(root.name)
        directory = "/qa_designer/packages"
        inventories = {"wave4_catalog.lgp": ["Каталог"], "wave4_library.lgp": ["Библиотека"]}

        def tool(name, args, output):
            return {"type": "tool_use", "part": {"type": "tool", "tool": f"loginom_{name}",
                    "state": {"status": "completed", "input": args, "output": json.dumps(output)}}}

        paths = {name: f"{directory}/{name}" for name in inventories}
        listed = list(paths)[:1] if omit_package else list(paths)
        events = []
        for index, (name, labels) in enumerate(inventories.items()):
            events.append(tool("dock_prepare", {"intent": "open_package", "package_path": paths[name]},
                               {"prepared": True, "workspace": {
                                   "status": "READY", "document_id": "doc-1",
                                   "workflow_ref": {"workflow_id": f"workflow-{index}"},
                                   "package_ref": {"path": paths[name]},
                               }}))
            if index == 0:
                events.append(tool("dock_storage_browse", {"command": "inspect"}, {"status": "SUCCEEDED", "output": {
                    "directory": directory, "complete": True,
                    "entries": [{"path": paths[name], "kind": "file"} for name in listed],
                }}))
            action = "module_list"
            events.append(tool("dock_access_manage", {"action": action}, {"status": "SUCCEEDED", "output": {
                "action": action, "document_id": "doc-1",
                "workflow_id": f"workflow-{1 - index if swap_workflows else index}",
                "modules": [{"module_id": "Unit1", "label": labels[0]}], "applied": False, "package_saved": False,
            }}))
        if upload:
            opened = events[0]
            opened["part"]["state"]["input"]["local_package_path"] = "extra.lgp"
        if mutate:
            events.append(tool("dock_access_manage", {"action": "module_rename"}, {"status": "REFUSED"}))
        if save:
            events.append(tool("dock_action_run", {"action_key": "package.save"}, {"status": "REFUSED"}))
        report = {"packages": {} if wrong_report else inventories}
        events.append({"type": "text", "part": {"text": json.dumps(report)}})

        event_path = root / "events.jsonl"
        event_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        files = [{"studio_path": path, "container_path": f"/workdir/UserStorage{path}", "sha256": "a" * 64}
                 for path in paths.values()]
        if existing_package:
            files.append({
                "studio_path": "/Common/preseeded.lgp",
                "container_path": "/workdir/UserStorage/Common/preseeded.lgp",
                "sha256": "a" * 64,
            })
        manifest = root / "seed.json"
        manifest.write_text(json.dumps({"files": files}), encoding="utf-8")
        inspect = root / "inspect.json"
        storage = {entry["container_path"]: {
            "sha256": ("b" if changed and index == 1 else "a") * 64,
        } for index, entry in enumerate(files)}
        if new_package:
            storage[f"/workdir/UserStorage{directory}/extra.LGP"] = {"sha256": "a" * 64}
        inspect.write_text(json.dumps({"storage_files": storage}), encoding="utf-8")
        return oracle.evaluate(events_path=event_path, stderr_path=None, archive_dir=None,
                               stand_inspect_path=inspect, seed_manifest_path=manifest, exit_code=0)

    def test_lists_both_packages_and_modules(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_module_evidence_is_tied_to_package(self):
        self.assertEqual(self.evaluate(swap_workflows=True)["verdict"], "FAIL")

    def test_requires_file_listing_and_correct_final_report(self):
        self.assertEqual(self.evaluate(omit_package=True)["verdict"], "FAIL")
        self.assertEqual(self.evaluate(wrong_report=True)["verdict"], "FAIL")

    def test_rejects_mutation_save_or_changed_seed(self):
        for changes in ({"mutate": True}, {"save": True}, {"changed": True}):
            with self.subTest(changes=changes):
                report = self.evaluate(**changes)
                self.assertEqual(report["verdict"], "FAIL")
                self.assertEqual(report["save_count"], int(changes.get("save", False)))
                self.assertEqual(report["lgp_unchanged"], not changes.get("changed", False))

    def test_rejects_upload_and_new_package_independently(self):
        for changes in ({"upload": True}, {"new_package": True}):
            with self.subTest(changes=changes):
                report = self.evaluate(**changes)
                self.assertEqual(report["verdict"], "FAIL", report)
                self.assertEqual(report["save_count"], 0)

    def test_allows_existing_packages_recorded_in_seed_inventory(self):
        report = self.evaluate(existing_package=True)
        self.assertEqual(report["verdict"], "PASS", report)
