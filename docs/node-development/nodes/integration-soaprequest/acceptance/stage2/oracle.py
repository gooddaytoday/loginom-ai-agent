#!/usr/bin/env python3
"""Compute the stage 2 table expectations independently of Loginom."""
import argparse
import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from lxml import etree

ROOT = Path(__file__).resolve().parent
NS = {
    "wsdl": "http://schemas.xmlsoap.org/wsdl/",
    "xs": "http://www.w3.org/2001/XMLSchema",
    "soap": "http://schemas.xmlsoap.org/soap/envelope/",
    "binding": "http://schemas.xmlsoap.org/wsdl/soap/",
    "t": "urn:loginom:acceptance:soap:stage2",
}
NODE = "integration.soap_request"
CASES = {
    "dates": "dates.xml",
    "repeat-parents": "repeat.xml",
    "strict-xsd": "extra-attribute.xml",
    "fault": "fault.xml",
    "raw-response": "result.xml",
    "request-dump": "result.xml",
    "timeout": None,
}


def load(path):
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    return etree.parse(str(path), parser).getroot()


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
    return output(label, 0, [("RequestID", "integer"), *fields], [(0, *r) for r in records])


def diagnostics(label, code, *, description=True, raw=False):
    fields = [("RequestID", "integer"), ("ErrorCode", "integer")]
    values = [0, code]
    if description:
        fields.append(("ErrorDesc", "string"))
        values.append({
            0: "Нет ошибок",
            5: "Сервер вернул сообщение об ошибке",
            11: "Время выполнения истекло",
        }[code])
    if raw:
        fields.append(("RawOutput", "string"))
        values.append("")
    return output(label, 2, fields, [values])


def civil_timestamp(value, server_zone):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is not None:
        stamp = stamp.astimezone(server_zone).replace(tzinfo=None)
    return stamp.isoformat(timespec="milliseconds")


def tables(mode, payload, schema, server_zone):
    if mode == "dates":
        label = "Даты SOAP"
        names = ("StampZ", "StampOffset", "StampLocal")
        stamps = [civil_timestamp(payload.findtext(f"t:{name}", namespaces=NS), server_zone)
                  for name in names]
        return [data(label, [(name, "datetime") for name in names], stamps),
                diagnostics(label, 0)]
    if mode == "repeat-parents":
        batch = payload.find("t:Batch", NS)
        batch_id = batch.findtext("t:BatchId", namespaces=NS)
        scores = [float(line.findtext("t:Score", namespaces=NS)) for line in batch.findall("t:Line", NS)]
        fields = [("BatchId", "string"), ("group_idx_Line", "integer"), ("Score", "real")]
        results = []
        for label, repeat in (("Дублирование включено", True), ("Дублирование выключено", False)):
            rows = [(batch_id if repeat or index == 0 else None, index, score)
                    for index, score in enumerate(scores)]
            results.extend((data(label, fields, *rows), diagnostics(label, 0)))
        return results
    if mode == "strict-xsd":
        relaxed, strict = "Упрощённая проверка", "Строгая проверка"
        result = int(payload.findtext("t:Result", namespaces=NS))
        if schema.validate(payload):
            raise ValueError("The invalid response unexpectedly satisfies the WSDL XSD")
        return [data(relaxed, [("Result", "integer")], (result,)),
                diagnostics(relaxed, 0, description=False),
                data(strict, [("Result", "integer")]),
                diagnostics(strict, 7, description=False)]
    if mode == "fault":
        if payload.tag != f"{{{NS['soap']}}}Fault":
            raise ValueError("Expected a SOAP 1.1 Fault")
        schema.assertValid(payload.find("detail/t:InspectFault", NS))
        fields = [("RequestID", "integer"), ("FaultName", "string"),
                  ("faultcode", "string"), ("faultstring", "string")]
        row = (0, "", payload.findtext("faultcode"), payload.findtext("faultstring"))
        results = []
        for label, desc in (("Описания включены", True), ("Описания выключены", False)):
            results.extend((data(label, [("Result", "integer")]),
                            output(label, 1, fields, [row]), diagnostics(label, 5, description=desc)))
        return results
    if mode == "raw-response":
        labels = (("Сырой ответ включён", True), ("Сырой ответ выключен", False))
    else:
        labels = (("Запись SOAP", False),)
    result = int(payload.findtext("t:Result", namespaces=NS))
    return [table for label, raw in labels for table in
            (data(label, [("Result", "integer")], (result,)), diagnostics(label, 0, raw=raw))]


def expected(mode, server_zone):
    inputs = ROOT / mode / "data"
    wsdl = load(inputs / ("stage2-delay.wsdl" if mode == "timeout" else "stage2.wsdl"))
    schema = etree.XMLSchema(wsdl.find("wsdl:types/xs:schema", NS))
    result = {"package_path": "{{PACKAGE_PATH}}", "nodes": [{"type": NODE}]}
    if mode == "timeout":
        endpoint = wsdl.find("wsdl:service/wsdl:port/binding:address", NS).get("location")
        label = "Общий тайм-аут"
        result["outputs"] = [data(label, [("Result", "integer")]), diagnostics(label, 11)]
        result["timeout"] = {
            "endpoint": endpoint,
            "seconds": 1,
            "control_seconds": 20,
            "fallback": "not_checked",
        }
        return result

    filename = CASES[mode]
    envelope = load(inputs / filename)
    body = envelope.find("soap:Body", NS)
    if body is None or len(body) != 1:
        raise ValueError(f"{filename}: expected a single SOAP Body element")
    payload = body[0]
    if mode not in {"fault", "strict-xsd"}:
        schema.assertValid(payload)
    result["outputs"] = tables(mode, payload, schema, server_zone)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--server-zone", default="UTC", help="IANA zone for converting zoned SOAP DateTime values")
    parser.add_argument("--check", action="store_true", help="Compare generated expectations with expected.json")
    args = parser.parse_args()
    modes = (args.case,) if args.case else CASES
    if not args.check and not args.case:
        parser.error("--case is required when printing an expectation")
    for mode in modes:
        result = expected(mode, ZoneInfo(args.server_zone))
        if not args.check:
            print(json.dumps(result, indent=2, ensure_ascii=False))
            continue
        actual = json.loads((ROOT / mode / "expected.json").read_text(encoding="utf-8"))
        if result != actual:
            raise SystemExit(f"{mode}: expected.json differs from the standalone oracle")
        print(f"{mode}: OK")


if __name__ == "__main__":
    main()
