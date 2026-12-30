import csv
import json
import sys
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("inputs") / "response.json"
    body = source.read_bytes().decode("utf-8")
    json.loads(body)
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RequestID", "Response"))
    writer.writerow((0, body))
