#!/usr/bin/env python3
"""Compute the Stage 0 contract from CSV and WSDL without Studio or the fixture service."""
import argparse
import csv
import hashlib
from io import StringIO
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
MANIFEST = HERE / "fixtures/manifest.json"
SOAP11 = "http://schemas.xmlsoap.org/soap/envelope/"
WSDL = "http://schemas.xmlsoap.org/wsdl/"
WSDL_SOAP = "http://schemas.xmlsoap.org/wsdl/soap/"
XSD = "http://www.w3.org/2001/XMLSchema"
XSI_TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"
NODE_TYPE = "integration.soap_request"
COLUMNS = {"Group": "string", "Item": "integer"}
CASES = {
    "grouped": ("items.csv", True),
    "per_row": ("items.csv", False),
    "no_input": (None, False),
    "fault": ("fault-items.csv", True),
    "updated": ("items-updated.csv", True),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_items(filename):
    with (DATA / filename).open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        require(next(reader, None) == list(COLUMNS), f"{filename}: unexpected columns or order")
        rows = []
        for row in reader:
            require(len(row) == len(COLUMNS) and row[0] not in ("", "?"), f"{filename}: invalid row")
            item = int(row[1])
            require(str(item) == row[1] and -(2**31) <= item < 2**31, f"{filename}: invalid xs:int")
            rows.append((row[0], item))
        return rows


def contract():
    wsdl = ET.parse(DATA / "sum.wsdl").getroot()
    namespace = wsdl.attrib["targetNamespace"]
    method = wsdl.find(f"{{{WSDL}}}binding/{{{WSDL}}}operation")
    require(method.attrib["name"] == "Sum", "unexpected WSDL operation")
    action = method.find(f"{{{WSDL_SOAP}}}operation").attrib["soapAction"]
    schema = wsdl.find(f"{{{WSDL}}}types/{{{XSD}}}schema")
    require(schema.attrib["targetNamespace"] == namespace
            and schema.attrib["elementFormDefault"] == "qualified", "unexpected XSD namespace")
    columns = {}
    for wrapper in ("Sum", "SumResponse", "ItemFault"):
        fields = schema.findall(
            f"{{{XSD}}}element[@name='{wrapper}']/{{{XSD}}}complexType/{{{XSD}}}sequence/{{{XSD}}}element"
        )
        columns[wrapper] = [(field.attrib["name"], field.attrib["type"]) for field in fields]
        if wrapper == "Sum":
            require(len(fields) == 1 and fields[0].get("minOccurs") == "0"
                    and fields[0].get("maxOccurs") == "unbounded", "unexpected Items cardinality")
    require(columns == {
        "Sum": [("Items", "xs:int")],
        "SumResponse": [("total", "xs:int")],
        "ItemFault": [("rejectedItem", "xs:int"), ("reason", "xs:string")],
    }, "unexpected SOAP field names, types or order")
    return {"operation": method.attrib["name"], "action": action,
            "namespace": namespace, "envelope_namespace": SOAP11}


def case_requests(filename, grouped):
    if filename is None:
        return [[]]
    rows = read_items(filename)
    if not grouped:
        return [[item] for _, item in rows]
    groups = {}
    for group, item in rows:
        groups.setdefault(group, []).append(item)
    return list(groups.values())


def expected_contract():
    cases = {}
    for name, (filename, grouped) in CASES.items():
        calls = []
        for items in case_requests(filename, grouped):
            negative = next((item for item in items if item < 0), None)
            if negative is None:
                calls.append({"Items": items, "http_status": 200, "response": {"total": sum(items)}})
            else:
                calls.append({"Items": items, "http_status": 500,
                              "fault": {"rejectedItem": negative, "reason": "NEGATIVE_ITEM"}})
        cases[name] = calls

    return {
        "package_path": "/own/integration-soaprequest-draft.lgp",
        "nodes": [{"type": NODE_TYPE}],
        "outputs": [{
            "output_node_type": NODE_TYPE,
            "output_port": 0,
            "ordered": True,
            "column_order": "exact",
            "columns": [{"name": "total", "type": "integer"}],
            "rows": [call["response"] for call in cases["updated"]],
        }],
        "soap_audit": {**contract(), "cases": cases},
    }


def fixture_manifest():
    files = {}
    for path in sorted(DATA.iterdir()):
        raw = path.read_bytes()
        files[path.name] = {"encoding": "UTF-8", "size_bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
        if path.suffix == ".csv":
            files[path.name]["data_rows"] = len(read_items(path.name))
    return {
        "files": files,
        "csv": {
            "header": True, "delimiter": ",", "decimal_separator": ".", "null_marker": "?",
            "empty_string": '""', "columns": [{"name": name, "type": kind} for name, kind in COLUMNS.items()],
        },
    }


def body_payload(xml):
    # ElementTree expands tag and attribute names but leaves QName values as text.
    parser = ET.iterparse(StringIO(xml), events=("start-ns", "start", "end"))
    scopes = [{}]
    namespaces = {}
    pending = {}
    for event, value in parser:
        if event == "start-ns":
            prefix, uri = value
            pending[prefix] = uri
        elif event == "start":
            scopes.append({**scopes[-1], **pending} if pending else scopes[-1])
            namespaces[value] = scopes[-1]
            pending.clear()
        else:
            scopes.pop()
    root = parser.root
    body = root.find(f"{{{SOAP11}}}Body")
    require(root.tag == f"{{{SOAP11}}}Envelope" and body is not None and len(body) == 1,
            "unexpected SOAP envelope")
    return body[0], namespaces


def matches_qname(value, namespaces, namespace, name):
    prefix, separator, local = value.strip(" \t\r\n").rpartition(":")
    return local == name and (not separator or bool(prefix)) and namespaces.get(prefix) == namespace


def require_xsi_type(field, namespaces, name):
    declared = field.get(XSI_TYPE)
    require(declared is None or matches_qname(declared, namespaces[field], XSD, name),
            f"unexpected SOAP xsi:type on {field.tag}: expected xs:{name}")


def xsd_int(field, namespaces):
    require_xsi_type(field, namespaces, "int")
    value = (field.text or "").strip(" \t\r\n")
    sign = value[:1]
    digits = value[1:] if sign in ("+", "-") else value
    require(len(field) == 0 and digits.isascii() and digits.isdecimal(), "invalid SOAP xs:int")
    digits = digits.lstrip("0") or "0"
    limit = "2147483648" if sign == "-" else "2147483647"
    require((len(digits), digits) <= (len(limit), limit), "SOAP xs:int out of range")
    return -int(digits) if sign == "-" else int(digits)


def check_ledger(path, case, audit):
    records = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    calls = audit["cases"][case]
    require(len(records) == len(calls), "different SOAP call count")
    ids = set()
    ns = "{" + audit["namespace"] + "}"
    for record, call in zip(records, calls, strict=True):
        request_id = record["request_id"]
        require(isinstance(request_id, str) and request_id and request_id not in ids, "invalid RequestId")
        ids.add(request_id)
        require(record["action"] == audit["action"], "different SOAPAction")
        request, request_namespaces = body_payload(record["envelope"])
        require(request.tag == ns + audit["operation"]
                and all(item.tag == ns + "Items" for item in request)
                and [xsd_int(item, request_namespaces) for item in request] == call["Items"],
                "different SOAP request Items")
        require(record["http_status"] == call["http_status"], "different HTTP status")
        response, response_namespaces = body_payload(record["response_envelope"])
        if "fault" in call:
            require(response.tag == f"{{{SOAP11}}}Fault", "expected SOAP Fault")
            for name in ("faultcode", "faultstring"):
                fields = response.findall(name)
                require(len(fields) == 1 and len(fields[0]) == 0 and (fields[0].text or "").strip(" \t\r\n"),
                        f"invalid SOAP Fault {name}")
            code = response.find("faultcode")
            require(matches_qname(code.text, response_namespaces[code], SOAP11, "Client"),
                    "expected SOAP 1.1 Client faultcode")
            details = response.findall("detail")
            require(len(details) == 1 and [field.tag for field in details[0]] == [ns + "ItemFault"],
                    "expected SOAP Fault ItemFault detail")
            item_fault = details[0][0]
            require([field.tag for field in item_fault] == [ns + "rejectedItem", ns + "reason"]
                    and xsd_int(item_fault[0], response_namespaces) == call["fault"]["rejectedItem"]
                    and len(item_fault[1]) == 0 and item_fault[1].text == call["fault"]["reason"],
                    "different SOAP fault")
            require_xsi_type(item_fault[1], response_namespaces, "string")
        else:
            require(response.tag == ns + "SumResponse" and [field.tag for field in response] == [ns + "total"]
                    and xsd_int(response[0], response_namespaces) == call["response"]["total"],
                    "different SOAP result")


def json_text(value, *, sort_keys=False):
    return json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False, sort_keys=sort_keys)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--print-manifest", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    parser.add_argument("--ledger", type=Path)
    parser.add_argument("--case", choices=CASES)
    args = parser.parse_args()
    if bool(args.ledger) != bool(args.case) or (args.ledger and not args.check):
        parser.error("--ledger and --case require each other and --check")

    try:
        if args.print_manifest:
            print(json_text(fixture_manifest()))
            return 0
        computed = expected_contract()
        if not args.check:
            print(json_text(computed))
            return 0
        # JSON encoding distinguishes integers from floats and booleans. Arrays
        # preserve order and multiplicity, including repeated identical Items.
        require(json_text(json.loads(args.expected.read_text(encoding="utf-8")), sort_keys=True)
                == json_text(computed, sort_keys=True),
                "expected contract differs from CSV/WSDL")
        require(json_text(json.loads(MANIFEST.read_text(encoding="utf-8")), sort_keys=True)
                == json_text(fixture_manifest(), sort_keys=True),
                "fixture manifest differs from input files")
        if args.ledger:
            check_ledger(args.ledger, args.case, computed["soap_audit"])
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ET.ParseError) as error:
        print(f"SOAP_REQUEST_ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    print("SOAP_REQUEST_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
