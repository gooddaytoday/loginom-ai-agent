from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import FILES, INPUTS, PACKAGE

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s34-connections-postgresql"))
import oracle_test_support
from oracle_test_support import SCOPE, receipt_tool, tool


class StorageOracleTest(oracle_test_support.OracleTest):
    case = Path(__file__).resolve().parent
    package = PACKAGE
    answer = {"directory": INPUTS, "files": FILES}

    def evidence(self, **patch):
        entries = [{"name": "..", "path": "/qa_designer", "kind": "parent", "size_bytes": None}]
        entries += [{"name": name, "path": f"{INPUTS}/{name}", "kind": "file", "size_bytes": size}
                    for name, size in FILES.items()]
        output = {"document_id": SCOPE["document_id"], "directory": INPUTS, "complete": True,
                  "entry_count": len(entries), "entries": entries, "package_saved": False, **patch}
        return [receipt_tool("dock_storage_browse", "storage.browse",
                             {"operation_id": "files", "command": "inspect", "directory": INPUTS}, output)]

    def test_browse_and_navigation(self):
        self.assert_verdict(extra=[tool("dock_storage_browse", {"command": command}, {}) for command in
                                   ("open", "navigate", "sort", "refresh", "context", "return")])

    def test_inspected_saves_fail_with_unchanged_files(self):
        self.assert_inspected_saves_fail()

    def test_inspected_save_checkpoint_and_save_all_fail(self):
        for action_key in ("package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action_key):
                inspect = receipt_tool("dock_operation_inspect", "operation.inspect",
                                       {"operation_id": "readback"}, {"outcome": {"action_key": action_key}})
                self.assert_verdict(verdict="FAIL", failed=("no-save",), extra=[inspect], save_count=1)

    def test_accepts_save_action_description(self):
        metadata = {"action_key": "package.save"}
        describe = tool("dock_action_describe", metadata, {**metadata, "output": metadata})
        self.assert_verdict(extra=[describe], save_count=0)

    def test_storage_list_uses_bytes_and_no_required_phase(self):
        files = [{"name": name, "path": f"{INPUTS}/{name}", "kind": "file", "bytes": size}
                 for name, size in FILES.items()]
        self.assert_verdict(evidence=[receipt_tool("dock_storage_list", "storage.list",
                            {"operation_id": "list", "path": INPUTS}, {
                                "directory": INPUTS, "entries": files, "complete": True, "truncated": False,
                                "files_other": 0, "files_matched": len(FILES),
                            }, phase=None)])

    def test_unverified_listing_is_refused(self):
        for patch in ({"complete": False}, {"entry_count": 1}, {"directory": "/qa_designer/packages"}):
            with self.subTest(patch=patch):
                self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"), evidence=self.evidence(**patch))

    def test_mutations_are_refused(self):
        for name, args in (
            ("dock_storage_copy", {}), ("dock_storage_copy_to", {}), ("dock_storage_upload", {}),
            ("dock_storage_delete_files", {}), ("dock_storage_create_directory", {"mode": "cancel"}),
            ("dock_storage_browse", {"command": "favorite_go", "on_missing": "remove"}),
        ):
            with self.subTest(name=name, args=args):
                self.assert_verdict(verdict="FAIL", failed=("read-only",), extra=[tool(name, args, {})])
