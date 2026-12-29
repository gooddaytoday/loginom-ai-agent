"""Exercise the SOAP fixture and independent ledger oracle."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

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
XSD = "http://www.w3.org/2001/XMLSchema"
XSD_DECLARATIONS = (
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
    f'xmlns:xs="{XSD}"'
)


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


def response_envelope(payload):
    return (
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" '
        'xmlns:m="urn:loginom:stage0:sum"><soap:Body>'
        f"{payload}</soap:Body></soap:Envelope>"
    )


def total(value):
    return response_envelope(f"<m:SumResponse><m:total>{value}</m:total></m:SumResponse>")


FAULT_CODE = "<faultcode>soap:Client</faultcode>"
FAULT_STRING = "<faultstring>Negative order item</faultstring>"


def fault(*, code=FAULT_CODE, message=FAULT_STRING, rejected="-4"):
    return response_envelope(
        f"<soap:Fault>{code}{message}<detail><m:ItemFault>"
        f"<m:rejectedItem>{rejected}</m:rejectedItem>"
        "<m:reason>NEGATIVE_ITEM</m:reason></m:ItemFault></detail></soap:Fault>"
    )


class SoapContractTest(unittest.TestCase):
    def check_ledger(self, case, exchanges, *, expected_exit=0):
        records = [
            {"request_id": f"stage0-{index}", "action": ACTION, "http_status": status,
             "envelope": request, "response_envelope": response}
            for index, (request, status, response) in enumerate(exchanges, 1)
        ]
        with tempfile.TemporaryDirectory() as directory:
            ledger = Path(directory) / "calls.jsonl"
            ledger.write_text("".join(json.dumps(record) + "\n" for record in records), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(HERE / "oracle.py"), "--check", "--case", case, "--ledger", str(ledger)],
                capture_output=True, text=True, timeout=5,
            )
        self.assertEqual(result.returncode, expected_exit, result.stdout + result.stderr)
        marker = "SOAP_REQUEST_ORACLE_MISMATCH:" if expected_exit else "SOAP_REQUEST_ORACLE_OK"
        self.assertIn(marker, result.stdout + result.stderr)

    def test_reply_rejects_non_xsd_integers_and_overflow(self):
        for value in ("1_0", "١٠", "&#xA0;10", "1 0", "2147483648", "-2147483649"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                service.reply(envelope(value), ACTION)
        with self.assertRaises(ValueError):
            service.reply(envelope(2147483647, 1), ACTION)

    def test_reply_accepts_xsd_integer_forms(self):
        forms = (
            ((" \t+0010\r\n", 20), 200, total(30)),
            (("+" + "0" * 4500 + "10",), 200, total(10)),
            (("-0",), 200, total(0)),
            ((2147483647,), 200, total(2147483647)),
            ((-2147483648,), 500, fault(rejected=-2147483648)),
        )
        for items, expected_status, expected_xml in forms:
            with self.subTest(items=tuple(str(item)[:30] for item in items)):
                status, xml = service.reply(envelope(*items), ACTION)
                self.assertEqual(status, expected_status)
                self.assertEqual(ET.canonicalize(xml), ET.canonicalize(expected_xml))

    def test_ledger_rejects_invalid_integers_in_each_field(self):
        invalid = (
            ("1_0", "3_0", "-0_4"),
            ("١٠", "３０", "-٤"),
            ("&#xA0;10", "30&#xA0;", "&#xA0;-4"),
            ("2147483648", "2147483648", "-2147483649"),
            ("10<m:extra/>", "30<m:extra/>", "-4<m:extra/>"),
        )
        for item, result, rejected in invalid:
            grouped = (envelope(5), 200, total(5))
            with self.subTest(field="Items", value=item):
                self.check_ledger("grouped", [(envelope(item, 20), 200, total(30)), grouped], expected_exit=1)
            with self.subTest(field="total", value=result):
                self.check_ledger("grouped", [(envelope(10, 20), 200, total(result)), grouped], expected_exit=1)
            with self.subTest(field="rejectedItem", value=rejected):
                self.check_ledger("fault", [(envelope(-4), 500, fault(rejected=rejected))], expected_exit=1)

    def test_ledger_requires_single_text_faultcode_and_faultstring(self):
        for code, message in (
            ("", ""), ("", FAULT_STRING), (FAULT_CODE, ""),
            ("<faultcode/>", FAULT_STRING), (FAULT_CODE, "<faultstring> </faultstring>"),
            (FAULT_CODE * 2, FAULT_STRING), (FAULT_CODE, FAULT_STRING * 2),
            ("<faultcode>soap:Client<m:extra/></faultcode>", FAULT_STRING),
            (FAULT_CODE, "<faultstring>Negative order item<m:extra/></faultstring>"),
        ):
            with self.subTest(code=code, message=message):
                self.check_ledger("fault", [(envelope(-4), 500, fault(code=code, message=message))], expected_exit=1)

    def test_ledger_requires_soap11_client_faultcode(self):
        codes = (
            ("<faultcode>soap:Server</faultcode>", 1),
            ("<faultcode>not a QName</faultcode>", 1),
            ("<faultcode>alt:Client</faultcode>", 1),
            ('<faultcode xmlns:soap="urn:synthetic:other">soap:Client</faultcode>', 1),
            ('<faultcode xmlns:alt="http://schemas.xmlsoap.org/soap/envelope/"> alt:Client </faultcode>', 0),
        )
        for code, expected_exit in codes:
            with self.subTest(code=code):
                self.check_ledger("fault", [(envelope(-4), 500, fault(code=code))], expected_exit=expected_exit)

    def test_ledger_checks_explicit_total_type_in_scope(self):
        declarations = XSD_DECLARATIONS
        attributes = (
            (f'{declarations} xsi:type="xs:string"', 1),
            (f'{declarations} xsi:type="unknown:int"', 1),
            (f'{declarations} xsi:type="xs:int extra"', 1),
            (declarations.replace(f'"{XSD}"', '"urn:synthetic:other"') + ' xsi:type="xs:int"', 1),
            (f'{declarations} xsi:type=" xs:int "', 0),
            (f'{declarations} xmlns="{XSD}" xsi:type="int"', 0),
            (f'{declarations} xmlns="{XSD}" xsi:type=":int"', 1),
        )
        for attrs, expected_exit in attributes:
            with self.subTest(attrs=attrs):
                response = total(30).replace("<m:total>", f"<m:total {attrs}>")
                self.check_ledger("grouped", [
                    (envelope(10, 20), 200, response),
                    (envelope(5), 200, total(5)),
                ], expected_exit=expected_exit)

    def test_ledger_checks_explicit_items_and_fault_detail_types(self):
        request = envelope(-4).replace("<m:Sum>", f"<m:Sum {XSD_DECLARATIONS}>")
        for item_type, rejected_type, reason_type, expected_exit in (
            ("xs:string", "xs:int", "xs:string", 1),
            ("xs:int", "xs:string", "xs:string", 1),
            ("xs:int", "xs:int", "xs:int", 1),
            ("xs:int", "xs:int", "xs:string", 0),
        ):
            with self.subTest(item_type=item_type, rejected_type=rejected_type, reason_type=reason_type):
                typed_request = request.replace("<m:Items>", f'<m:Items xsi:type="{item_type}">')
                response = fault().replace("<m:ItemFault>", f"<m:ItemFault {XSD_DECLARATIONS}>")
                response = response.replace("<m:rejectedItem>", f'<m:rejectedItem xsi:type="{rejected_type}">')
                response = response.replace("<m:reason>", f'<m:reason xsi:type="{reason_type}">')
                self.check_ledger("fault", [(typed_request, 500, response)], expected_exit=expected_exit)

    def test_ledger_accepts_all_five_cases_and_xsd_integer_forms(self):
        cases = {
            "grouped": [(envelope(10, 20), 200, total(30)), (envelope(5), 200, total(5))],
            "per_row": [(envelope(item), 200, total(item)) for item in (10, 20, 5)],
            "no_input": [(envelope(), 200, total(0))],
            "fault": [(envelope(-4), 500, fault())],
            "updated": [(envelope(7, 7), 200, total(14)), (envelope(2), 200, total(2))],
        }
        for case, exchanges in cases.items():
            with self.subTest(case=case):
                self.check_ledger(case, exchanges)
        self.check_ledger("grouped", [
            (envelope(" \t+0010\r\n", 20), 200, total(" +" + "0" * 4500 + "30 ")),
            (envelope(5), 200, total(5)),
        ])
        self.check_ledger("no_input", [(envelope(), 200, total("-0"))])
        self.check_ledger("fault", [(envelope(" -004 "), 500, fault(rejected="\t-0004\n"))])


if __name__ == "__main__":
    unittest.main()
