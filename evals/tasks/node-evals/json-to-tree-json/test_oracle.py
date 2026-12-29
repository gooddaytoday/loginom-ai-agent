import json
from pathlib import Path
import subprocess
import sys
import unittest


class JsonToTreeOracleTest(unittest.TestCase):
    def test_auto_structure_materializes_missing_leaf_and_preserves_values(self):
        result = subprocess.check_output(
            [sys.executable, Path(__file__).with_name("oracle.py")], encoding="utf-8"
        )
        document = json.loads(result)
        self.assertEqual(document, {
            "id": 9007199254740993,
            "active": False,
            "items": [
                {"sku": "A", "qty": 2, "price": 1.25, "note": None},
                {"sku": "B", "qty": 0, "price": 0.5, "note": ""},
                {"sku": "C", "qty": 3, "price": 2.0, "note": "x"},
                {"sku": "D", "qty": 1, "price": 0.5, "note": None},
            ],
        })
        self.assertIs(type(document["id"]), int)
        self.assertIs(document["active"], False)
