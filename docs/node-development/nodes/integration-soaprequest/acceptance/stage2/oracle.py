#!/usr/bin/env python3
"""Compute the stage 2 table expectations independently of Loginom."""
import argparse
import csv
import hashlib
import json
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT.parent.parent / "fixtures" / "stage2"
NS = {
    "wsdl": "http://schemas.xmlsoap.org/wsdl/",
    "xs": "http://www.w3.org/2001/XMLSchema",
    "soap": "http://schemas.xmlsoap.org/soap/envelope/",
    "binding": "http://schemas.xmlsoap.org/wsdl/soap/",
    "t": "urn:loginom:acceptance:soap:stage2",
}
NODE = "integration.soap_request"
CASES = {
    "dates": ("Даты SOAP", "dates.xml"),
    "repeat-parents": ("Дублирование выключено", "repeat.xml"),
    "strict-xsd": ("Строгая проверка", "extra-attribute.xml"),
    "fault": ("Описания выключены", "fault.xml"),
    "raw-response": ("Сырой ответ включён", "result.xml"),
    "request-dump": ("Запись SOAP", "result.xml"),
    "timeout": ("Общий тайм-аут", "timeout-request.csv"),
}
FIXTURE_TYPES = {
    "stage2.wsdl": {"InspectResponse": "complex", "InspectFault": "string"},
    "dates.xml": {"StampZ": "datetime", "StampOffset": "datetime", "StampLocal": "datetime"},
    "repeat.xml": {"BatchId": "string", "Score": "real"},
    "extra-attribute.xml": {"Result": "integer"},
    "fault.xml": {"faultcode": "string", "faultstring": "string", "InspectFault": "string"},
    "result.xml": {"Result": "integer"},
    "timeout-request.csv": {"RequestId": "string"},
}
RESULT = ("Result", "integer")


def tag(name):
    prefix, _, local = name.rpartition(":")
    return f"{{{NS[prefix]}}}{local}" if prefix else local


def children(element, *names, attributes=None):
    if (element.attrib != (attributes or {}) or (element.text or "").strip()
            or any((child.tail or "").strip() for child in element)
            or [child.tag for child in element] != [tag(name) for name in names]):
        raise ValueError(f"{element.tag}: expected child elements {names} and attributes {attributes or {}}")
    return list(element)


def leaf(element):
    if element.attrib or len(element) or element.text is None:
        raise ValueError(f"{element.tag}: expected a scalar value")
    return element.text


def fixture(case, name):
    path = ROOT / case / "data" / name
    raw = path.read_bytes()
    if raw != (FIXTURES / name).read_bytes():
        raise ValueError(f"{case}/data/{name} differs from the canonical fixture")
    return raw


def output(label, port, fields, records):
    columns = []
    for name, kind in fields:
        column = {"name": name, "type": kind, "label_any": True}
        if kind == "real":
            column["tolerance"] = {"abs": 1e-12, "rel": 0}
        columns.append(column)
    return {
        "output_node_type": NODE,
        "output_node_label": label,
        "output_port": port,
        "ordered": True,
        "column_order": "any",
        "columns": columns,
        "rows": [dict(zip((name for name, _ in fields), row, strict=True)) for row in records],
    }


def data(label, fields, *records):
    return output(label, 0, [("RequestID", "integer"), *fields], [(0, *row) for row in records])


def diagnostics(label, code, *, description=True):
    fields = [("RequestID", "integer"), ("ErrorCode", "integer")]
    values = [0, code]
    if description:
        fields.append(("ErrorDesc", "string"))
        values.append({0: "Нет ошибок", 11: "Время выполнения истекло"}[code])
    return output(label, 2, fields, [values])


def civil_timestamp(value, server_zone):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is not None:
        stamp = stamp.astimezone(server_zone).replace(tzinfo=None)
    return stamp.isoformat(timespec="milliseconds")


def tables(mode, label, payload, server_zone):
    if mode == "fault":
        if payload.tag != tag("soap:Fault"):
            raise ValueError("Expected a SOAP 1.1 Fault")
        code, message, detail = children(payload, "faultcode", "faultstring", "detail")
        declared_fault, = children(detail, "t:InspectFault")
        leaf(declared_fault)
        fields = [("RequestID", "integer"), ("FaultName", "string"),
                  ("faultcode", "string"), ("faultstring", "string")]
        return [data(label, [RESULT]), output(label, 1, fields, [(0, "", leaf(code), leaf(message))]),
                diagnostics(label, 5, description=False)]

    if payload.tag != tag("t:InspectResponse"):
        raise ValueError("Expected an InspectResponse")
    if mode == "dates":
        names = ("StampZ", "StampOffset", "StampLocal")
        values = children(payload, *(f"t:{name}" for name in names))
        stamps = [civil_timestamp(leaf(value), server_zone) for value in values]
        return [data(label, [(name, "datetime") for name in names], stamps), diagnostics(label, 0)]
    if mode == "repeat-parents":
        batch, = children(payload, "t:Batch")
        batch_id, *lines = children(batch, "t:BatchId", "t:Line", "t:Line")
        fields = [("BatchId", "string"), ("group_idx_Line", "integer"), ("Score", "real")]
        rows = []
        for index, line in enumerate(lines):
            score, = children(line, "t:Score")
            rows.append((leaf(batch_id) if index == 0 else None, index, float(leaf(score))))
        return [data(label, fields, *rows), diagnostics(label, 0)]

    extra = {"ProbeExtra": "outside-xsd"} if mode == "strict-xsd" else None
    result, = children(payload, "t:Result", attributes=extra)
    value = int(leaf(result))
    if not -(2 ** 31) <= value < 2 ** 31:
        raise ValueError("Result is outside the xs:int range")
    if mode == "strict-xsd":
        return [data(label, [RESULT]), diagnostics(label, 7, description=False)]
    result_table = data(label, [RESULT], (value,))
    # RawOutput presence is a native schema check. The table matcher compares all cells.
    return [result_table] if mode == "raw-response" else [result_table, diagnostics(label, 0)]


def expected(mode, server_zone):
    label, filename = CASES[mode]
    raw = fixture(mode, filename)
    if mode == "timeout":
        rows = list(csv.reader(raw.decode("utf-8").splitlines(), strict=True))
        if rows != [["RequestId"], ["timeout-probe"]]:
            raise ValueError("Expected one synthetic SOAP request identifier")
        outputs = [data(label, [("Total", "integer")]), diagnostics(label, 11)]
    else:
        wsdl = ElementTree.fromstring(fixture(mode, "stage2.wsdl"))
        schema = wsdl.find("wsdl:types/xs:schema", NS)
        operation = wsdl.find("wsdl:portType/wsdl:operation", NS)
        address = wsdl.find("wsdl:service/wsdl:port/binding:address", NS)
        if (wsdl.tag != tag("wsdl:definitions") or schema is None
                or schema.get("targetNamespace") != NS["t"]
                or operation is None or operation.get("name") != "Inspect"
                or address is None or address.get("location") != "https://example.invalid/soap-stage2"):
            raise ValueError("Expected the offline Stage 2 Inspect WSDL")
        if schema.findall(".//xs:attribute", NS):
            raise ValueError("The offline schema must leave ProbeExtra undeclared")
        envelope = ElementTree.fromstring(raw)
        if envelope.tag != tag("soap:Envelope"):
            raise ValueError(f"{filename}: expected a SOAP 1.1 Envelope")
        body, = children(envelope, "soap:Body")
        if len(body) != 1:
            raise ValueError(f"{filename}: expected one SOAP Body element")
        payload, = children(body, "soap:Fault" if mode == "fault" else "t:InspectResponse")
        outputs = tables(mode, label, payload, server_zone)
    return {"package_path": "{{PACKAGE_PATH}}", "nodes": [{"type": NODE}], "outputs": outputs}


def manifest():
    entries = []
    for name, types in FIXTURE_TYPES.items():
        raw = (FIXTURES / name).read_bytes()
        raw.decode("utf-8")
        entries.append({
            "path": name,
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "encoding": "UTF-8",
            "bom": raw.startswith(b"\xef\xbb\xbf"),
            "null_marker": None,
            "types": types,
        })
    return {"files": entries}


def serialize(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--server-zone", default="UTC", help="IANA zone for converting zoned SOAP DateTime values")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="Regenerate expected.json and the fixture manifest")
    mode.add_argument("--check", action="store_true", help="Compare generated bytes with the checked-in JSON files")
    args = parser.parse_args()
    if not (args.check or args.write or args.case):
        parser.error("--case is required when printing an expectation")
    if args.write and (args.case or args.server_zone != "UTC"):
        parser.error("--write regenerates all expectations in UTC")
    zone = ZoneInfo(args.server_zone)
    if not (args.check or args.write):
        print(serialize(expected(args.case, zone)).decode("utf-8"), end="")
        return
    artifacts = [(ROOT / case / "expected.json", expected(case, zone))
                 for case in ((args.case,) if args.case else CASES)]
    artifacts.append((FIXTURES / "manifest.json", manifest()))
    for path, value in artifacts:
        content = serialize(value)
        if args.write:
            path.write_bytes(content)
        elif not path.is_file() or path.read_bytes() != content:
            raise SystemExit(f"STALE: {path.relative_to(ROOT.parent.parent)}")
        print(f"{path.relative_to(ROOT.parent.parent)}: OK")


if __name__ == "__main__":
    main()
