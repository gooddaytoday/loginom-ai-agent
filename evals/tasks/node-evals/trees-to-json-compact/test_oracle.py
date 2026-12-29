import csv
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class TreeToJsonOracleTest(unittest.TestCase):
    def test_serializes_one_compact_document_with_typed_values_in_item_order(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        header, row = csv.reader(io.StringIO(actual))
        self.assertEqual(header, ["JSON"])
        self.assertEqual(row, [
            '{"batch":9007199254741017,"approved":true,"items":['
            r'{"code":"B-4","weight":1.5,"ok":false,"note":"вес \"A\"\nлевая"},'
            '{"code":"A-2","weight":0.0,"ok":true,"note":""},'
            '{"code":"B-4","weight":2.25,"ok":false,"note":null},'
            '{"code":"C-3","weight":0.5,"ok":true,"note":null}]}',
        ])
        self.assertIs(type(json.loads(row[0])["batch"]), int)

    def test_recomputes_unicode_and_missing_note_from_alternative_document(self):
        document = {"batch": 9, "approved": False, "items": [
            {"code": "雪", "weight": 4.5, "ok": True, "note": "line\tend"},
            {"code": "A", "weight": 1.0, "ok": False},
        ]}
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            with source.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(("RowID", "Document"))
                writer.writerow((2, json.dumps(document)))
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, row = csv.reader(io.StringIO(actual))
        value = json.loads(row[0])
        self.assertEqual(value["batch"], 9)
        self.assertIs(value["approved"], False)
        self.assertEqual([item["code"] for item in value["items"]], ["雪", "A"])
        self.assertEqual([item["note"] for item in value["items"]], ["line\tend", None])
