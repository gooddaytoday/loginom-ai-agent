#!/usr/bin/env python3
"""Compute the Stage 1 typed tree for each frozen concatenation fixture."""

import argparse
import csv
from hashlib import sha256
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
JS_MAX_SAFE_INTEGER = 2**53 - 1


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_scalar(type_name, value):
    if value == "?":
        return None
    if type_name == "string":
        return value
    if type_name == "boolean":
        return {"true": True, "false": False}[value]
    if type_name == "integer":
        number = int(value)
        if str(number) == value and -(2**63) <= number < 2**63:
            return number
    raise ValueError(f"Invalid {type_name} value in fixture")


def read_tree(field, path, rows):
    type_name = field["type"]
    if field.get("array", False):
        prefix = path + "/"
        indices = sorted({int(key[len(prefix):].split("/")[0]) for key in rows if key.startswith(prefix)})
        if indices != list(range(len(indices))):
            raise ValueError(f"Nonconsecutive array indices at {path}")
        item = {**field, "array": False}
        return [read_tree(item, f"{path}/{index}", rows) for index in indices]
    if type_name == "container":
        values = {}
        for child in field["children"]:
            child_path = f"{path}/{child['name']}"
            if any(key == child_path or key.startswith(child_path + "/") for key in rows):
                values[child["name"]] = read_tree(child, child_path, rows)
        return values
    actual_type, value = rows.pop(path)
    if actual_type != type_name:
        raise ValueError(f"Wrong scalar type at {path}")
    return read_scalar(type_name, value)


def read_source(source, schema):
    with (HERE / "data" / source["file"]).open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != ["Path", "Type", "Value", "Present"]:
            raise ValueError("Invalid fixture CSV header")
        rows = {}
        for row in reader:
            path = row["Path"]
            if row["Present"] != "true" or path in rows or None in row:
                raise ValueError(f"Invalid or duplicate fixture path {path}")
            rows[path] = (row["Type"], row["Value"])
    tree = read_tree(schema, "/" + schema["name"], rows)
    if rows:
        raise ValueError(f"Undeclared paths in {source['file']}: {list(rows)}")
    return tree if schema.get("array", False) else [tree]


def field_shape(field):
    return field["type"], field.get("array", False)


def merge_fields(input_fields):
    # Each compatible variant keeps its first position in port and field order.
    variants = {}
    for fields in input_fields:
        for field in fields:
            variants.setdefault((field["name"], field_shape(field)), []).append(field)

    names = {name for name, _ in variants}
    variant_counts = {}
    merged = []
    for (name, _), fields in variants.items():
        index = variant_counts.get(name, 0)
        variant_counts[name] = index + 1
        output_name = f"{name}_{index}" if index else name
        if index and output_name in names:
            raise ValueError(f"Fixture uses an existing conflict suffix {output_name}")
        output = {**fields[0], "name": output_name}
        children = merge_fields(field.get("children", []) for field in fields)
        if output["type"] == "container":
            output["children"] = [child for _, child, _ in children]
        merged.append((name, output, children))
    return merged


def project(merged, source_fields, record):
    source_by_name = {field["name"]: field for field in source_fields}
    result = {}
    for name, output, children in merged:
        source = source_by_name.get(name)
        output_name = output["name"]
        if source is None or field_shape(source) != field_shape(output) or name not in record:
            if output["type"] != "container":
                result[output_name] = [] if output.get("array", False) else None
            continue
        value = record[name]
        if output["type"] == "container":
            fields = source["children"]
            value = (
                [project(children, fields, item) for item in value]
                if output.get("array", False)
                else project(children, fields, value)
            )
        result[output_name] = value
    return result


def compute():
    node_dir = HERE.parents[1]
    manifest = load_json(node_dir / "fixtures/manifest.json")
    for name, descriptor in manifest["files"].items():
        content = (node_dir / name).read_bytes()
        if descriptor != {"bytes": len(content), "sha256": sha256(content).hexdigest()}:
            raise ValueError(f"Fixture digest mismatch: {name}")

    inputs = load_json(HERE / "data/sources.json")
    runs = {}
    for run, names in inputs["runs"].items():
        sources = [inputs["sources"][name] for name in names]
        schemas = [inputs["schemas"][source["schema"]] for source in sources]
        fields = merge_fields(schema["children"] for schema in schemas)
        runs[run] = {
            "inputs": [{"source": name, "output_port": source["output_port"]} for name, source in zip(names, sources)],
            "schema": {**schemas[0], "array": True, "children": [schema for _, schema, _ in fields]},
            "values": [
                project(fields, schema["children"], record)
                for source, schema in zip(sources, schemas)
                for record in read_source(source, schema)
            ],
        }
    return {"component_id": "component.trees.UnionTree", "runs": runs, "external_effects": []}


def json_tree_values(value):
    if type(value) is int and abs(value) > JS_MAX_SAFE_INTEGER:
        return str(value)
    if isinstance(value, dict):
        return {key: json_tree_values(item) for key, item in value.items()}
    if isinstance(value, list):
        return [json_tree_values(item) for item in value]
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    computed = compute()
    for run in computed["runs"].values():
        run["values"] = json_tree_values(run["values"])
    if not args.check:
        print(json.dumps(computed, ensure_ascii=False, indent=2))
        return 0

    # Canonical JSON keeps bool, float and integer distinct and preserves list order.
    expected = load_json(args.expected)
    if json.dumps(computed, sort_keys=True) != json.dumps(expected, sort_keys=True):
        parser.exit(1, "ORACLE_MISMATCH: expected inputs, typed schema, ordered values or effects differ\n")
    print("TREES_UNIONTREE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
