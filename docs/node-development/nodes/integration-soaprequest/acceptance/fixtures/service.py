#!/usr/bin/env python3
"""Synthetic SOAP 1.1 endpoint for an isolated Stage 0 stand."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import time
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

SOAP = "{http://schemas.xmlsoap.org/soap/envelope/}"
SUM = "{urn:loginom:stage0:sum}"
ACTION = "urn:loginom:stage0:sum#Sum"
WSDL = Path(__file__).resolve().parents[1] / "data/sum.wsdl"
PLACEHOLDER = "https://soap-fixture.invalid/soap"
ROUTES = {"/soap": "/sum.wsdl", "/fault": "/fault.wsdl",
          "/malformed": "/malformed.wsdl", "/delay": "/delay.wsdl"}
DELAY_SECONDS = 2
MAX_REQUEST_BYTES = 65536

ET.register_namespace("soap", SOAP[1:-1])
ET.register_namespace("m", SUM[1:-1])


def parse_item(text):
    match = re.fullmatch(r"([+-]?)([0-9]+)", (text or "").strip(" \t\r\n"))
    if match is None:
        raise ValueError("expected xs:int Items")
    sign, digits = match.groups()
    # Strip leading zeros before applying the range and Python's conversion limit.
    digits = digits.lstrip("0") or "0"
    if len(digits) > 10:
        raise ValueError("Items outside xs:int range")
    item = int(sign + digits)
    if not -(2**31) <= item < 2**31:
        raise ValueError("Items outside xs:int range")
    return item


def reply(request_xml, action, route="/soap"):
    if action != ACTION or "<!" in request_xml:
        raise ValueError("invalid test SOAP request")
    request = ET.fromstring(request_xml)
    body = request.find(SOAP + "Body")
    if request.tag != SOAP + "Envelope" or body is None or len(body) != 1 or body[0].tag != SUM + "Sum":
        raise ValueError("expected SOAP 1.1 Sum operation")
    if any(field.tag != SUM + "Items" or len(field) for field in body[0]):
        raise ValueError("expected repeated Items")
    items = [parse_item(field.text) for field in body[0]]

    if route == "/malformed":
        return 200, '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>'
    envelope = ET.Element(SOAP + "Envelope")
    result = ET.SubElement(envelope, SOAP + "Body")
    negative = next((item for item in items if item < 0), None)
    if negative is not None or route == "/fault":
        if negative is None:
            raise ValueError("the fault route requires a negative Item")
        fault = ET.SubElement(result, SOAP + "Fault")
        ET.SubElement(fault, "faultcode").text = "soap:Client"
        ET.SubElement(fault, "faultstring").text = "Negative order item"
        detail = ET.SubElement(ET.SubElement(fault, "detail"), SUM + "ItemFault")
        ET.SubElement(detail, SUM + "rejectedItem").text = str(negative)
        ET.SubElement(detail, SUM + "reason").text = "NEGATIVE_ITEM"
        return 500, ET.tostring(envelope, encoding="unicode")

    total = sum(items)
    if total >= 2**31:
        raise ValueError("total exceeds xs:int")
    response = ET.SubElement(result, SUM + "SumResponse")
    ET.SubElement(response, SUM + "total").text = str(total)
    return 200, ET.tostring(envelope, encoding="unicode")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="localhost")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--origin", help="Origin of this fixture as seen from the authorized stand")
    parser.add_argument("--ledger", type=Path, required=True, help="New private JSONL file")
    args = parser.parse_args()
    endpoint = (args.origin or f"http://localhost:{args.port}").rstrip("/")
    wsdl = WSDL.read_text(encoding="utf-8")
    request_count = 0

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send_xml(self, status, content, request_id=None):
            data = content.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/xml; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            if request_id:
                self.send_header("RequestId", request_id)
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            for route, path in ROUTES.items():
                if self.path == path:
                    self.send_xml(200, wsdl.replace(PLACEHOLDER, escape(endpoint + route, {'"': "&quot;"})))
                    return
            self.send_error(404)

        def record_attempt(self, status, **details):
            nonlocal request_count
            request_count += 1
            request_id = f"stage0-{request_count}"
            ledger.write(json.dumps({
                "request_id": request_id, "http_status": status, **details,
            }, ensure_ascii=False) + "\n")
            ledger.flush()
            return request_id

        def do_POST(self):
            if self.path not in ROUTES:
                self.record_attempt(404)
                self.send_error(404)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= MAX_REQUEST_BYTES:
                    raise ValueError("invalid request size")
                request_xml = self.rfile.read(size).decode("utf-8")
                action = self.headers.get("SOAPAction", "").strip().strip('"')
                status, response = reply(request_xml, action, self.path)
            except (ValueError, ET.ParseError):
                # Rejected input may contain arbitrary text in its headers and body.
                self.record_attempt(400)
                self.send_error(400)
                return
            request_id = self.record_attempt(
                status, action=action, envelope=request_xml, response_envelope=response,
            )
            if self.path == "/delay":
                time.sleep(DELAY_SECONDS)
            try:
                self.send_xml(status, response, request_id)
            except (BrokenPipeError, ConnectionResetError):
                pass

    with HTTPServer((args.bind, args.port), Handler) as server:
        with open(args.ledger, "x", encoding="utf-8", opener=private_file) as ledger:
            server.serve_forever()


def private_file(path, flags):
    return os.open(path, flags, 0o600)


if __name__ == "__main__":
    main()
