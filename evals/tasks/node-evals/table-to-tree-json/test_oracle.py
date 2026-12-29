import json
from pathlib import Path
import subprocess
import sys
import unittest


class TableToTreeOracleTest(unittest.TestCase):
    def test_typed_items_keep_source_order_and_repeat_order_ids(self):
        result = subprocess.check_output(
            [sys.executable, Path(__file__).with_name("oracle.py")], encoding="utf-8"
        )
        self.assertEqual(json.loads(result), {"items": [
            {
                "RowID": 1, "OrderID": 10, "ExternalID": 9007199254740993,
                "details": {"SKU": "A", "Qty": 2, "Price": 1.25, "Active": False, "Note": None},
            },
            {
                "RowID": 2, "OrderID": 10, "ExternalID": 9007199254740993,
                "details": {"SKU": "B", "Qty": 0, "Price": 0.5, "Active": True, "Note": ""},
            },
            {
                "RowID": 3, "OrderID": 20, "ExternalID": 9007199254740994,
                "details": {"SKU": "Кофе", "Qty": None, "Price": 2.0, "Active": False,
                            "Note": 'Он сказал "да"\nстрока'},
            },
        ]})
        first = json.loads(result)["items"][0]
        self.assertIs(type(first["ExternalID"]), int)
        self.assertIs(first["details"]["Active"], False)
