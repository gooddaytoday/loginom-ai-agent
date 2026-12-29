"""Exercise the fixture and independent oracle over loopback HTTP."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from fixtures import service

HERE = Path(__file__).resolve().parent
ACTION = "urn:loginom:stage0:sum#Sum"


def envelope(*items):
    fields = "".join(f"<m:Items>{item}</m:Items>" for item in items)
    return (
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" '
        'xmlns:m="urn:loginom:stage0:sum"><soap:Body><m:Sum>'
        f"{fields}</m:Sum></soap:Body></soap:Envelope>"
    )


GROUPED = [("/soap", ACTION, envelope(10, 20)), ("/soap", ACTION, envelope(5))]


class ServiceLedgerTest(unittest.TestCase):
    def run_case(self, case, requests):
        statuses = []

        def serve_requests(server):
            for path, action, body in requests:
                with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=2)) as client:
                    client.request("POST", path, body, {"SOAPAction": action})
                    server.handle_request()
                    with client.getresponse() as response:
                        statuses.append(response.status)
                        response.read()

        with tempfile.TemporaryDirectory() as directory:
            ledger = Path(directory) / "calls.jsonl"
            args = ["service.py", "--bind", "127.0.0.1", "--port", "0", "--ledger", str(ledger)]
            with patch.object(sys, "argv", args), patch.object(service.HTTPServer, "serve_forever", serve_requests):
                service.main()
            records = [json.loads(line) for line in ledger.read_text(encoding="utf-8").splitlines()]
            oracle = subprocess.run(
                [sys.executable, str(HERE / "oracle.py"), "--check", "--case", case, "--ledger", str(ledger)],
                capture_output=True, text=True, timeout=5,
            )
        return statuses, records, oracle

    def test_grouped_and_fault_pass_oracle(self):
        cases = [
            ("grouped", GROUPED, [200, 200]),
            ("fault", [("/fault", ACTION, envelope(-4))], [500]),
        ]
        for case, requests, expected_statuses in cases:
            with self.subTest(case=case):
                statuses, records, oracle = self.run_case(case, requests)
                self.assertEqual(statuses, expected_statuses)
                self.assertEqual([record["http_status"] for record in records], expected_statuses)
                self.assertEqual(oracle.returncode, 0, oracle.stderr)
                self.assertEqual(oracle.stdout.strip(), "SOAP_REQUEST_ORACLE_OK")

    def test_rejected_post_counts_against_grouped_oracle(self):
        rejections = [
            ("wrong SOAPAction", ("/soap", "urn:synthetic:invalid", envelope(10, 20)), 400),
            ("malformed XML", ("/soap", ACTION, "<synthetic-invalid"), 400),
            ("unknown route", ("/unknown", ACTION, envelope(10, 20)), 404),
        ]
        for reason, request, status in rejections:
            with self.subTest(reason=reason):
                statuses, records, oracle = self.run_case("grouped", [request, *GROUPED])
                self.assertEqual(statuses, [status, 200, 200])
                self.assertEqual(oracle.returncode, 1, f"{len(records)} ledger entries, {oracle.stdout.strip()}")
                self.assertIn("different SOAP call count", oracle.stderr)
                self.assertEqual([record["http_status"] for record in records], statuses)
                self.assertEqual([record["request_id"] for record in records], ["stage0-1", "stage0-2", "stage0-3"])
                self.assertEqual(records[0], {"request_id": "stage0-1", "http_status": status})


if __name__ == "__main__":
    unittest.main()
