#!/usr/bin/env python3
r"""Verify a documentation wizard run with Python 3.11+ and Poppler's pdftotext.

Before starting the wizard, save the original package and write the snapshot
outside the monitored directory. Keep application logs and profile data outside
that directory, and place the wizard's runs inside it.

    python3 documentation-oracle.py snapshot <scope> > before.json

After closing the run, read the original package again from disk or download it
again in a clean Loginom session. Supply the two readbacks as separate files.
The verification command opens the reports from disk.

    python3 documentation-oracle.py verify before.json <scope> <run> \
      <original-before.lgp> <original-after.lgp> --package demo.lgp \
      --formats pdf docx md --node 'Источник' --node 'Калькулятор' \
      --link 'Источник[.]DataSet\s*→\s*Калькулятор[.]DataSource'

Choose the node names and directed link patterns from the source graph before the
run. Repeat --node and --link for each expected node and link. The inventory
compares persistent entries inside scope. It allows the retained package copy,
selected reports, and the generator's structure and draft in the run folder.
"""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(root):
    entries = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError(f"Unexpected entry: {path}")
        entries[path.relative_to(root).as_posix()] = "directory" if path.is_dir() else digest(path)
    return entries


def text(path):
    if path.suffix == ".pdf":
        return subprocess.check_output(["pdftotext", "-layout", str(path), "-"], encoding="utf-8")
    if path.suffix == ".docx":
        with ZipFile(path) as archive:
            broken = archive.testzip()
            if broken:
                raise ValueError(f"{path.name}: invalid ZIP entry {broken}")
            archive.read("[Content_Types].xml")
            document = ElementTree.fromstring(archive.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        return "\n".join(
            "".join(run.text or "" for run in paragraph.findall(".//w:t", ns))
            for paragraph in document.findall(".//w:p", ns)
        )
    return path.read_text(encoding="utf-8")


def verify(args, scope):
    run = args.run.resolve(strict=True).relative_to(scope)
    filename = Path(args.package)
    if filename.name != args.package or filename.suffix.lower() != ".lgp":
        raise ValueError("--package must be the name of the .lgp used in the wizard")
    if len(set(args.formats)) != len(args.formats):
        raise ValueError("--formats must list each requested format once")
    if args.original_before.samefile(args.original_after):
        raise ValueError("Original readbacks must be separate files")

    before = json.loads(args.before.read_text(encoding="utf-8"))
    after = inventory(scope)
    original = digest(args.original_before)
    if original != digest(args.original_after) or original != after.get((run / filename).as_posix()):
        raise ValueError("Original before, original after and the run's copy differ")
    changed = sorted(name for name, value in before.items() if after.get(name) != value)
    if changed:
        raise ValueError(f"Snapshot entries changed or disappeared: {changed}")
    added = set(after) - before.keys()
    reports = [run / f"{filename.stem} — описание.{suffix}" for suffix in args.formats]
    work = run / ".work" / "package-docs"
    structures = [
        path for path in map(Path, added) if path.name == "structure.json" and path.parent.parent == work
    ]
    if len(structures) != 1:
        raise ValueError(f"Expected one generated structure, found {len(structures)}")
    expected = [run / filename, *reports, structures[0], structures[0].with_name("report.md")]
    directories = {parent for path in expected for parent in path.parents if parent != Path(".")}
    expected_paths = {path.as_posix() for path in expected}
    expected_paths.update(path.as_posix() for path in directories if path.as_posix() not in before)
    if added != expected_paths:
        raise ValueError(
            f"Unexpected writes: {sorted(added - expected_paths)}. Missing: {sorted(expected_paths - added)}"
        )
    if any(not (scope / path).is_file() for path in expected):
        raise ValueError("Expected the package, reports, structure and draft to be regular files")

    for report in reports:
        contents = " ".join(text(scope / report).split())
        missing_nodes = [node for node in args.node if node not in contents]
        missing_links = [link for link in args.link if not re.search(link, contents)]
        if missing_nodes or missing_links:
            raise ValueError(f"{report.name}: missing nodes {missing_nodes} or links {missing_links}")
    print(json.dumps({"sha256": original, "reports": [report.name for report in reports]}, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    snapshot = commands.add_parser("snapshot")
    snapshot.add_argument("scope", type=Path)
    check = commands.add_parser("verify")
    for name in ("before", "scope", "run", "original_before", "original_after"):
        check.add_argument(name, type=Path)
    check.add_argument("--package", required=True)
    check.add_argument("--formats", nargs="+", required=True, choices=["pdf", "docx", "md"])
    check.add_argument("--node", action="append", required=True)
    check.add_argument("--link", action="append", required=True)
    args = parser.parse_args()
    try:
        scope = args.scope.resolve(strict=True)
        if not scope.is_dir():
            raise ValueError("scope must be a directory")
        if args.command == "snapshot":
            print(json.dumps(inventory(scope), ensure_ascii=False))
        else:
            verify(args, scope)
    except (OSError, ValueError, re.error, KeyError, BadZipFile, ElementTree.ParseError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
