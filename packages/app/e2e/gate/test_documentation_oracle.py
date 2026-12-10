import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile


ORACLE = Path(__file__).resolve().with_name("documentation-oracle.py")
PACKAGE = ORACLE.parents[3] / "loginom-host/test/fixtures/package-docs/demo.lgp"
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
NODES = ["Узел: Источник", "Узел: Калькулятор"]
LINK = "Источник.DataSet → Калькулятор.DataSource"
REVERSE = "Калькулятор.DataSource → Источник.DataSet"


class DocumentationOracleTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.scope = root / "scope"
        self.run = self.scope / "run"
        work = self.run / ".work/package-docs/demo-fixture"
        work.mkdir(parents=True)
        (work / "structure.json").write_text("{}", encoding="utf-8")
        (work / "report.md").write_text("", encoding="utf-8")
        for file in (root / "before.lgp", root / "after.lgp", self.run / "demo.lgp"):
            file.write_bytes(PACKAGE.read_bytes())
        manifest = root / "before.json"
        manifest.write_text(json.dumps({}), encoding="utf-8")
        self.command = [
            sys.executable, str(ORACLE), "verify", str(manifest), str(self.scope), str(self.run),
            str(root / "before.lgp"), str(root / "after.lgp"), "--package", "demo.lgp",
            "--formats", "docx", "--node", "Источник", "--node", "Калькулятор",
        ]

    def check_report(self, *lines, link=LINK):
        document = ElementTree.Element(WORD + "document")
        body = ElementTree.SubElement(document, WORD + "body")
        for line in lines:
            paragraph = ElementTree.SubElement(body, WORD + "p")
            run = ElementTree.SubElement(paragraph, WORD + "r")
            ElementTree.SubElement(run, WORD + "t").text = line
        with ZipFile(self.run / "demo — описание.docx", "w") as archive:
            archive.writestr("[Content_Types].xml", """+<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Override PartName="/word/document.xml"
    ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>""")
            archive.writestr("word/document.xml", ElementTree.tostring(document, encoding="utf-8"))
        parameters = [] if link is None else ["--link", link]
        return subprocess.run([*self.command, *parameters], capture_output=True, text=True, check=False)

    def test_exact_graph_passes_regardless_of_record_order(self):
        result = self.check_report(f"Связь: {LINK}", *reversed(NODES))
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_original_and_extra_reverse_link_fail(self):
        result = self.check_report(*NODES, f"Связь: {LINK}", f"Связь: {REVERSE}")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(f"extra links ['{REVERSE}']", result.stderr)

    def test_original_graph_with_invented_node_and_link_fails(self):
        result = self.check_report(
            *NODES, f"Связь: {LINK}", "Узел: Выгрузка", "Связь: Калькулятор.DataSet → Выгрузка.DataSource"
        )
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("extra nodes ['Выгрузка']", result.stderr)
        self.assertIn("extra links ['Калькулятор.DataSet → Выгрузка.DataSource']", result.stderr)

    def test_replacing_link_with_reverse_fails(self):
        result = self.check_report(*NODES, f"Связь: {REVERSE}")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(f"missing links ['{LINK}']", result.stderr)

    def test_a_link_does_not_replace_a_node_record(self):
        result = self.check_report(NODES[0], f"Связь: {LINK}")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("missing nodes ['Калькулятор']", result.stderr)

    def test_unstructured_extra_graph_line_fails(self):
        result = self.check_report(*NODES, f"Связь: {LINK}", REVERSE)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("unrecognized graph record", result.stderr)

    def test_package_without_links(self):
        result = self.check_report(*NODES, link=None)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.check_report(*NODES, f"Связь: {LINK}", link=None)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(f"extra links ['{LINK}']", result.stderr)


if __name__ == "__main__":
    unittest.main()
