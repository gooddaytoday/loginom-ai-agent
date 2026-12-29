import csv
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")
REPO = ORACLE.resolve().parents[4]


class LocalRestOracleTest(unittest.TestCase):
    def test_returns_native_request_id_and_unmodified_response_text(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["RequestID", "Response"],
            ["0", r'{"message": "Принято, партия \"А\"", "revision": 7, "ready": false, "note": null}'],
        ])

    def test_does_not_reserialize_a_changed_fixture(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "replacement.json"
            body = '{\n  "revision": 8, "ready": true\n}\n'
            source.write_bytes(body.encode("utf-8"))
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["RequestID", "Response"],
            ["0", body],
        ])

    def test_native_validator_accepts_local_get_and_rejects_missing_simulation_file(self):
        request = {
            "target": {"kind": "new", "type": "integration.rest_request"},
            "mode": "request",
            "parameters": {
                "connection": {"name": "Offline parcels", "method": "GET",
                               "base_url": "https://offline.example.invalid/parcels"},
                "query_parameters": [],
                "simulation": {"enabled": True, "file_path": "/eval-inputs/response.json"},
            },
            "inputs": [],
            "mappings": [],
            "finish": "execute",
            "read": {"ports": [0]},
        }
        subprocess.run(["bun", "-e", """
            import assert from "node:assert/strict";
            import { validateRestRequestParameters } from "./packages/loginom-runtime/client/lib/rest-request-parameters.mjs";
            const request = await Bun.stdin.json();
            const check = () => validateRestRequestParameters(request.parameters, request.mode, request);
            assert.doesNotThrow(check);
            delete request.parameters.simulation.file_path;
            assert.throws(check, /simulation enabled requires file_path/);
        """], cwd=REPO, input=json.dumps(request), text=True, check=True)
