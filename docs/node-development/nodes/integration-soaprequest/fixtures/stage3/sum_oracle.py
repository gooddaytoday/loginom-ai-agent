import argparse
import csv
import json
from pathlib import Path
from xml.etree import ElementTree


SOAP_NS = {"soap": "urn:loginom:fixture:soap"}


def main(case: Path) -> None:
    parser = argparse.ArgumentParser(description="Сверить ожидание Sum с независимым XML-эталоном.")
    parser.add_argument("--check", action="store_true", help="Сверить зафиксированный expected.json")
    args = parser.parse_args()

    requests = ElementTree.parse(Path(__file__).with_name("sum-requests.xml"))
    inputs = []
    rows = []
    for index, request in enumerate(requests.findall("soap:Sum", SOAP_NS)):
        request_id = request.findtext("soap:RequestId", namespaces=SOAP_NS)
        item = int(request.findtext("soap:Item", namespaces=SOAP_NS))
        inputs.append({"RequestId": request_id, "Item": str(item)})
        rows.append({"RequestID": index, "Total": item, "RequestId_1": request_id})

    with (case / "data" / "requests.csv").open(encoding="utf-8", newline="") as source:
        if list(csv.DictReader(source)) != inputs:
            parser.exit(1, f"{case.name}: requests.csv расходится с XML-эталоном\n")

    if not args.check:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return

    expected = json.loads((case / "expected.json").read_text(encoding="utf-8"))
    output, = expected["outputs"]
    fields = [(column["name"], column["type"]) for column in output["columns"]]
    if (
        output["output_port"] != 0
        or output["ordered"] is not True
        or output["column_order"] != "exact"
        or fields != [("RequestID", "integer"), ("Total", "integer"), ("RequestId_1", "string")]
        or json.dumps(output["rows"], sort_keys=True) != json.dumps(rows, sort_keys=True)
    ):
        parser.exit(1, f"{case.name}: expected.json расходится с XML-эталоном\n")
    print(f"{case.name}: PASS")
