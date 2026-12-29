import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")
REPO = ORACLE.resolve().parents[4]


class WarehouseSchemaOracleTest(unittest.TestCase):
    def test_projects_custom_column_order_and_preserves_group_multiplicity(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE])
        self.assertEqual(actual, (
            "RecordCount,ItemSKU,VolumeSum\n"
            "2,0003,3.75\n"
            "3,0012,9.25\n"
            "1,0040,0\n"
        ).encode("utf-8"))

    def test_groups_by_item_path_and_sorts_sku_as_a_string(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "replacement.json"
            source.write_text(json.dumps({"rows": [
                {"Item>SKU": "2", "Supplier>SKU": "same", "Volume": 0},
                {"Item>SKU": "10", "Supplier>SKU": "same", "Volume": 2.5},
                {"Item>SKU": "2", "Supplier>SKU": "other", "Volume": 3},
            ]}), encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source])
        self.assertEqual(actual, b"RecordCount,ItemSKU,VolumeSum\n1,10,2.5\n2,2,3\n")

    def test_native_validator_requires_one_output_per_selected_leaf_and_aggregation(self):
        fixture = json.loads((ORACLE.parent / "inputs/warehouse.json").read_text(encoding="utf-8"))
        request = {
            "target": {"kind": "new", "type": "imports.warehouse"},
            "mode": "process",
            "parameters": {"warehouse": {
                "connection_id": fixture["connection_id"],
                "object_id": fixture["object_id"],
                "fields": [{"field": "Item>SKU"}, {"field": "Volume", "aggregations": ["sum", "count"]}],
                "output_columns": [
                    {"source_field": "Volume", "aggregation": "count", "name": "RecordCount", "label": "Записей"},
                    {"source_field": "Item>SKU", "name": "ItemSKU", "label": "Код товара"},
                    {"source_field": "Volume", "aggregation": "sum", "name": "VolumeSum", "label": "Объём"},
                ],
            }},
            "inputs": [],
            "mappings": [],
            "finish": "execute",
            "read": {"ports": [0]},
        }
        subprocess.run(["bun", "-e", """
            import assert from "node:assert/strict";
            import { validateWarehouseImportParameters } from "./packages/loginom-runtime/client/lib/imports-warehouse-parameters.mjs";
            const request = await Bun.stdin.json();
            const check = () => validateWarehouseImportParameters(request.parameters, request.mode, request);
            assert.doesNotThrow(check);
            const columns = request.parameters.warehouse.output_columns;
            const sum = columns.pop();
            assert.throws(check, /list every output exactly once/);
            columns.push({ ...sum, name: "itemsku" });
            assert.throws(check, /output names must be unique/);
        """], cwd=REPO, input=json.dumps(request), text=True, check=True)
