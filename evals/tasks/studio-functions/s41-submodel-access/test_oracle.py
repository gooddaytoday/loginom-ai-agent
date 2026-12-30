from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import PACKAGE, TARGET, TARGET_ID, WIZARD_ID
from oracle_test_support import ReadOnlyCases, event, operation, receipt, replace_receipt


class SubmodelAccessTest(ReadOnlyCases, unittest.TestCase):
    case = Path(__file__).parent.resolve()
    package = PACKAGE
    path = ["Узлы в текущем модуле", TARGET]
    answer = {"modifier": "private", "name": "", "target_path": path}

    def reads(self):
        return [
            operation("dock_submodel_access", "scenario.submodel.access", args={"kind": "read", "node_id": TARGET_ID},
                      output={"kind": "read", "node_id": TARGET_ID, "guid": "{" + TARGET_ID.upper() + "}",
                              "modifier": "private", "name": "", "name_editable": False,
                              "visibility_icon": None, "supports_visibility": True, "is_derived_instance": False}),
            operation("dock_submodel_access", "scenario.submodel.access", operation_id="list-1",
                      args={"kind": "list_targets", "wizard": "execute", "node_id": WIZARD_ID},
                      output={"kind": "list_targets", "wizard": "execute", "node_id": WIZARD_ID,
                              "targets": [{"path": self.path, "text": TARGET, "selectable": True}]}),
        ]

    def test_canvas_wide_access_read_and_other_access_reads_allowed(self):
        reads = self.reads()
        data = receipt(reads[0])
        access = data["output"]
        row = {key: value for key, value in access.items()
               if key not in ("document_id", "workflow_id", "kind", "package_saved")}
        for key in row:
            del access[key]
        access["nodes"] = [{"label": TARGET, **row}]
        del reads[0]["part"]["state"]["input"]["node_id"]
        replace_receipt(reads[0], data)
        extra = [
            event("dock_access_manage", {"action": "module_list"}, {}),
            event("dock_derived_component", {"change": {"kind": "list", "scope": "palette"}}, {}),
        ]
        report = self.verdict(reads=reads, extra=extra)
        self.assertEqual(report["verdict"], "PASS", report["failures"])

    def test_missing_target_rejected(self):
        reads = self.reads()
        data = receipt(reads[1])
        data["output"]["targets"] = []
        replace_receipt(reads[1], data)
        self.assert_failed_check(self.verdict(reads=reads), "observation")

    def test_applying_target_or_visibility_rejected(self):
        for kind in ("visibility", "execute", "reference"):
            with self.subTest(kind=kind):
                extra = [event("dock_submodel_access", {"kind": kind}, {})]
                self.assert_failed_check(self.verdict(extra=extra), "read-only")
