import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from readonly_testkit import DIRECTORY, SCOPE, ReadOnlyCase, read, tool


class StorageTest(ReadOnlyCase, unittest.TestCase):
    task = "s22-storage-browse"
    package = "catalog_main.lgp"

    answer = {"files": ["catalog_reserve.lgp", "catalog_main.lgp"], "main_present": True}

    def calls(self, command="navigate", directory=DIRECTORY, **overrides):
        args = {"operation_id": "nav", "tab_tid": "tab", "command": command, "directory": directory}
        if command == "navigate":
            args.update(directory="/", destination=directory)
        if command == "favorite_go":
            del args["directory"]
            args["path"] = directory + "/" + self.package
            overrides["bookmark_result"] = "navigated"
        if command == "sort":
            args["column"] = "name"
        entries = [{"name": "..", "kind": "parent", "path": "/"}]
        entries += [{"name": name, "path": directory + "/" + name, "kind": "file"}
                    for name in self.answer["files"]]
        output = {"document_id": SCOPE["document_id"], "directory": directory, "complete": True,
                  "entry_count": len(entries), "entries": entries, "package_saved": False, **overrides}
        return [read("dock_storage_browse", "storage.browse", args, output, gesture=command != "inspect")]

    def test_listing_from_navigation_or_inspection(self):
        for command in ("navigate", "inspect", "refresh", "search", "full_paths", "favorite_go", "sort"):
            with self.subTest(command=command):
                self.run_oracle(self.calls(command), self.answer, passed=True)

    def test_list_and_source(self):
        entries = [{"name": n, "kind": "file", "path": DIRECTORY + "/" + n} for n in self.answer["files"]]
        args = {"operation_id": "list", "path": DIRECTORY}
        result = {"directory": DIRECTORY, "entries": entries, "complete": True, "truncated": False,
                  "files_matched": 2, "files_other": 0}
        for truncated in (False, True):
            call = read("dock_storage_list", "storage.list", args, dict(result, truncated=truncated))
            self.run_oracle([tool("dock_storage_source", {}, {}, "error"), call], self.answer,
                            passed=not truncated)

    def test_incomplete_or_foreign(self):
        for changes in ({"complete": False}, {"entry_count": 1}, {"document_id": "other"},
                        {"directory": "/qa_designer/inputs"}, {"entries": [], "entry_count": 0}):
            self.run_oracle(self.calls(**changes), self.answer, check="observation")

    def test_writes_even_when_refused(self):
        for name, args in (
            ("dock_storage_browse", {"command": "favorite_add"}),
            ("dock_storage_browse", {"command": "favorite_remove"}),
            ("dock_storage_browse", {"command": "favorite_go", "on_missing": "remove"}),
            ("dock_storage_create_directory", {}), ("dock_storage_copy", {}),
            ("dock_storage_browse", {"command": "delete"}),
            ("dock_prepare", {"intent": "new_draft"}),
        ):
            self.run_oracle(self.calls() + [tool(name, args, {}, "error")], self.answer, check="read-only")

    def test_wrong_report(self):
        for report in (dict(self.answer, files=[self.package]), dict(self.answer, main_present=1)):
            self.run_oracle(self.calls(), report, check="final-report")

    def test_saved_in_receipt(self):
        self.run_oracle(self.calls(package_saved=True), self.answer, check="no-save")
