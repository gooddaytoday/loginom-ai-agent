#!/usr/bin/env python3
"""Compute the synthetic Kafka export expectation without Studio or a broker."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
NODE = HERE.parent
BROKER_MANIFEST = "fixtures/broker-manifest.json"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def compute_effect(case, schema):
    path = HERE / "data" / case["input"]
    offset = case["before_end_offset"]
    marker = case["marker"]
    records = []
    with path.open(encoding=schema["encoding"], newline="") as stream:
        reader = csv.reader(stream, delimiter=schema["delimiter"], strict=True)
        if next(reader, None) != [column["name"] for column in schema["columns"]]:
            raise ValueError(f"{path.name}: unexpected header or column order")
        for raw_id, key, payload in reader:
            row_id = int(raw_id)
            if str(row_id) != raw_id or row_id <= 0 or marker not in payload:
                raise ValueError(f"{path.name}: invalid Id or missing correlation marker")
            records.append({
                "partition": 0,
                "offset": offset + len(records),
                "key_hex": None if key == schema["null_marker"] else key.encode("utf-8").hex(),
                "value_hex": payload.encode("utf-8").hex(),
            })
    return {
        "input_file": case["input"],
        "kind": "kafka_publish",
        "target_node_type": "exports.kafka",
        "destination": {"topic": case["topic"], "partitions": [0]},
        "correlation_marker": marker,
        "before": {"end_offsets": {"0": offset}},
        "after": {"end_offsets": {"0": offset + len(records)}, "records": records},
        "expected_write_count": len(records),
        "cold_execute_forbidden": True,
    }


def compute_expected():
    fixtures = read_json(NODE / "fixtures/manifest.json")
    broker_manifest = read_json(NODE / BROKER_MANIFEST)
    cases = broker_manifest["cases"]
    files = [f"acceptance/data/{case['input']}" for case in cases]
    if len(set(files)) != len(cases) or set(fixtures["files"]) != {BROKER_MANIFEST, *files}:
        raise ValueError("fixture inventory differs from the broker manifest")
    for name, metadata in fixtures["files"].items():
        contents = (NODE / name).read_bytes()
        if metadata != {"bytes": len(contents), "sha256": hashlib.sha256(contents).hexdigest()}:
            raise ValueError(f"fixture fingerprint mismatch: {name}")
    if (
        broker_manifest["partitions"] != [0]
        or len({case["topic"] for case in cases}) != len(cases)
        or len({case["marker"] for case in cases}) != len(cases)
        or any(type(case["before_end_offset"]) is not int or case["before_end_offset"] < 0 for case in cases)
    ):
        raise ValueError("each fixture case needs its own topic and marker on partition zero")

    schema = fixtures["csv"]
    return {
        "package_path": "/exports-kafka.lgp",
        "nodes": [{"type": "exports.kafka", "mode": "publish"}],
        "input": schema,
        "bindings": {"key": "Key", "message": "Payload", "client_id": "exports-kafka-acceptance"},
        "duplicate_key_policy": "preserve_all_in_partition_order",
        "external_effects": [compute_effect(case, schema) for case in cases],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare against the frozen expectation")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        computed = compute_expected()
        if not args.check:
            print(json.dumps(computed, ensure_ascii=False, indent=2))
            return 0
        # JSON serialization distinguishes booleans, integers, floats, and null.
        if json.dumps(computed, sort_keys=True) != json.dumps(read_json(args.expected), sort_keys=True):
            print("ORACLE_MISMATCH: Kafka expectation differs from fixtures", file=sys.stderr)
            return 1
    except (OSError, ValueError, KeyError, TypeError, csv.Error) as error:
        print(f"ORACLE_INVALID: {error}", file=sys.stderr)
        return 1
    print("EXPORTS_KAFKA_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
