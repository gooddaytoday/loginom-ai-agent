"""Regression checks for the bundled package-linter (Python 3.9–3.11 and lxml)."""

import io
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import tracemalloc
import types
import unittest
from unittest import mock
from xml.etree import ElementTree
import zipfile
from zipfile import ZipFile

product = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(product / "skills/package-linter/scripts"))

import package_linter
import scoring


class PackageLinterTest(unittest.TestCase):
    def test_module_order_and_ownership_of_evidence(self):
        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "modules.lgp"
            with ZipFile(source, "w") as archive:
                archive.writestr("PackageIndex.xml", '''
                    <PackageIndex><Units>
                        <Item BasePath="Sales#2026/Unit_2"/>
                        <Item BasePath="Sales#2026/Unit_10"/>
                    </Units></PackageIndex>''')
                for folder in ("Sales#2026/Unit_2", "Sales#2026/Unit_10"):
                    archive.writestr(folder + "/Unit.xml", "<Unit><WorkFlow/></Unit>")

            evidence = package_linter.inspect(source)
            first, second = (module["id"] for module in evidence["modules"])
            self.assertEqual(first, "Sales#2026/Unit_2/Unit.xml#/Unit")
            self.assertEqual(second, "Sales#2026/Unit_10/Unit.xml#/Unit")
            assessment = self.assessment(evidence)
            output = package_linter.report(source, assessment)
            content = output.read_text(encoding="utf-8")
            self.assertIn("## Заключение\n\nКраткое заключение.\n", content)
            with self.assertRaisesRegex(ValueError, "Output already exists"):
                package_linter.report(source, assessment)
            self.assertEqual(output.read_text(encoding="utf-8"), content)

            assessment["modules"][0]["criteria"][0]["evidence"] = [second]
            with self.assertRaisesRegex(ValueError, "own-module evidence"):
                package_linter.check_assessment(assessment, evidence)

    def test_native_views_and_references(self):
        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "views.lgp"
            with ZipFile(source, "w") as archive:
                archive.writestr("Unit_0/Unit.xml", '''
                    <Unit><WorkFlow/><ModelViews><Nodes>
                        <Item Guid="00000000-0000-0000-0000-000000000001" DisplayName="Preview"/>
                    </Nodes></ModelViews></Unit>''')
                archive.writestr("References.xml", '''
                    <References><Item Guid="00000000-0000-0000-0000-000000000002" HintPath="other.lgp">
                        <Name Guid="00000000-0000-0000-0000-000000000003" Name="Other"/>
                    </Item></References>''')

            evidence = package_linter.inspect(source)
            self.assertEqual(evidence["calculated"]["package"]["structure"]["metrics"]["total"], 0)
            view, = evidence["view_nodes"]
            self.assertEqual(view["label"], "Preview")
            self.assertIn(view["locator"], evidence["locators"])
            reference, = evidence["declared_references"]
            self.assertEqual(reference["package_guid"], "00000000-0000-0000-0000-000000000003")

    def test_missing_output_port_does_not_confirm_topology(self):
        fixture = product.parent / "loginom-host/test/fixtures/package-docs/demo.lgp"
        member = "Unit_0/Unit.xml"
        baseline = package_linter.inspect(fixture)
        self.assertEqual(baseline["links"][0]["status"], "resolved")

        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "missing-port.lgp"
            with ZipFile(fixture) as original, ZipFile(source, "w") as archive:
                root = ElementTree.fromstring(original.read(member))
                root.find("WorkFlow/Links/Item/SourcePort").set("PortGuid", "00000000-0000-0000-0000-000000000001")
                archive.writestr(member, ElementTree.tostring(root))

            evidence = package_linter.inspect(source)
            link, = evidence["links"]
            self.assertEqual(link["status"], "unresolved_or_ambiguous")
            self.assertEqual([node["topology"] for node in evidence["nodes"]], ["unknown", "unknown"])
            self.assertEqual([len(group["members"]) for group in evidence["groups"]], [1, 1])

    def test_rejects_bzip2_and_lzma_bombs_with_spoofed_file_size(self):
        xml = ("<Unit><WorkFlow/><!-- " + (" " * (2 * 1024 * 1024)) + " --></Unit>").encode("utf-8")
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            with self.subTest(method=method), TemporaryDirectory() as directory:
                source = Path(directory).resolve() / "bomb.lgp"
                self.write_spoofed_zip(source, [("Unit_0/Unit.xml", xml)], compression=method, spoof_file_size=100)
                with self.assertRaisesRegex(ValueError, "Unsupported ZIP compression method"):
                    package_linter.inspect(source)

    def test_bounds_memory_on_deflated_bomb_with_spoofed_file_size(self):
        xml = ("<Unit><WorkFlow/><!-- " + (" " * (33 * 1024 * 1024)) + " --></Unit>").encode("utf-8")
        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "deflated-bomb.lgp"
            self.write_spoofed_zip(source, [("Unit_0/Unit.xml", xml)], compression=zipfile.ZIP_DEFLATED, spoof_file_size=100)
            tracemalloc.start()
            try:
                with self.assertRaisesRegex(ValueError, "Cannot safely read package: Bad CRC-32"):
                    package_linter.inspect(source)
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
            self.assertLess(peak, 4 * 1024 * 1024)

    def test_read_zip_member_enforces_streaming_member_total_and_ratio_limits(self):
        class CountingStream(io.BytesIO):
            def __init__(self, data):
                super().__init__(data)
                self.bytes_read = 0

            def read(self, size=-1):
                chunk = super().read(size)
                self.bytes_read += len(chunk)
                return chunk

        class FakeArchive:
            def __init__(self, stream):
                self.stream = stream

            def open(self, _item):
                return self.stream

        member_stream = CountingStream(b"x" * (200 * 1024))
        with mock.patch.object(package_linter, "MAX_MEMBER", 128 * 1024):
            with self.assertRaisesRegex(ValueError, "ZIP member byte limit exceeded"):
                package_linter.read_zip_member(FakeArchive(member_stream), types.SimpleNamespace(compress_size=1024), 0)
            self.assertLessEqual(member_stream.bytes_read, 128 * 1024 + 1)

        total_stream = CountingStream(b"x" * (150 * 1024))
        with mock.patch.multiple(package_linter, MAX_MEMBER=256 * 1024, MAX_TOTAL=300 * 1024):
            with self.assertRaisesRegex(ValueError, "ZIP expanded byte limit exceeded"):
                package_linter.read_zip_member(FakeArchive(total_stream), types.SimpleNamespace(compress_size=1024), 200 * 1024)
            self.assertLessEqual(total_stream.bytes_read, 100 * 1024 + 1)

        ratio_stream = CountingStream(b"x" * (1200 * 1024))
        with self.assertRaisesRegex(ValueError, "ZIP compression ratio limit exceeded"):
            package_linter.read_zip_member(FakeArchive(ratio_stream), types.SimpleNamespace(compress_size=10), 0)
        self.assertLessEqual(ratio_stream.bytes_read, 1024 * 1024 + 1)

        boundary_payload = b"y" * (128 * 1024)
        with mock.patch.multiple(package_linter, MAX_MEMBER=128 * 1024, MAX_TOTAL=256 * 1024):
            data, total = package_linter.read_zip_member(
                FakeArchive(CountingStream(boundary_payload)),
                types.SimpleNamespace(compress_size=1024),
                128 * 1024,
            )
            self.assertEqual(data, boundary_payload)
            self.assertEqual(total, 256 * 1024)

    def test_rejects_inflated_compress_size_header(self):
        xml = b"<Unit><WorkFlow/></Unit>"
        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "compress-spoof.lgp"
            self.write_spoofed_zip(
                source,
                [("Unit_0/Unit.xml", xml)],
                compression=zipfile.ZIP_DEFLATED,
                spoof_compress_size=1024 * 1024,
            )
            with self.assertRaisesRegex(ValueError, "ZIP compressed byte limit exceeded"):
                package_linter.inspect(source)

    @staticmethod
    def write_spoofed_zip(source, entries, compression, spoof_file_size=None, spoof_compress_size=None):
        with ZipFile(source, "w", compression=compression) as archive:
            for name, content in entries:
                archive.writestr(name, content)
        raw = bytearray(source.read_bytes())
        eocd = raw.rfind(b"PK\x05\x06")
        if eocd < 0:
            raise AssertionError("Missing EOCD signature")
        cd_size, cd_offset = struct.unpack_from("<II", raw, eocd + 12)
        pos = cd_offset
        while pos < cd_offset + cd_size:
            if raw[pos:pos + 4] != b"PK\x01\x02":
                raise AssertionError("Unexpected CDH signature")
            name_len, extra_len, comment_len = struct.unpack_from("<HHH", raw, pos + 28)
            local_offset = struct.unpack_from("<I", raw, pos + 42)[0]
            if raw[local_offset:local_offset + 4] != b"PK\x03\x04":
                raise AssertionError("Unexpected LFH signature")
            if spoof_compress_size is not None:
                struct.pack_into("<I", raw, pos + 20, spoof_compress_size)
                struct.pack_into("<I", raw, local_offset + 18, spoof_compress_size)
            if spoof_file_size is not None:
                struct.pack_into("<I", raw, pos + 24, spoof_file_size)
                struct.pack_into("<I", raw, local_offset + 22, spoof_file_size)
            pos += 46 + name_len + extra_len + comment_len
        source.write_bytes(raw)

    @staticmethod
    def assessment(evidence):
        def criteria(locator):
            return [
                dict(id=key, status="unavailable", rationale="Нет наблюдений.", evidence=[locator],
                     decisions=[
                         dict(id=decision, value={"adequacy": True, "substance": False}.get(decision),
                              rationale="Нет наблюдений.", evidence=[locator])
                         for decision in scoring.DECISIONS[key]
                     ])
                for key in scoring.DECISIONS
            ]

        locator = evidence["modules"][0]["id"]
        return dict(
            format_version=3, source_sha256=evidence["source"]["sha256"], summary="    Краткое заключение.",
            structure=[dict(text="Два модуля.", evidence=[locator])], strengths=[], findings=[], recommendations=[],
            criteria=criteria(locator), modules=[
                dict(id=module["id"], summary="Пустой модуль.", criteria=criteria(module["id"]), recommendations=[])
                for module in evidence["modules"]
            ],
        )


if __name__ == "__main__":
    unittest.main()
