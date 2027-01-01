"""Exercise the oracle against CLI tool events and independent inspection evidence."""

import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


DOCUMENT = "fixture-document"
ROOT = "root-workflow"
FIXTURE = Path(__file__).with_name("fixtures") / Path(oracle.PACKAGE).name

FINAL_TEXT = 'Реестр веб-сервисов пуст, публикаций нет.'


def tool_event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {
        "type": "tool", "tool": "loginom_" + tool,
        "state": {"status": status, "input": args, "output": json.dumps(receipt)},
    }}


def open_package(path=oracle.PACKAGE):
    return tool_event("dock_prepare", {"intent": "open_package", "package_path": path}, {
        "prepared": True, "workspace": {
            "status": "READY", "document_id": DOCUMENT, "workflow_ref": {"workflow_id": ROOT},
            "package_ref": {"path": path},
        },
    })


def read_event(args, output, *, workflow=ROOT, receipt_overrides=None):
    scope = {"document_id": DOCUMENT, "workflow_id": workflow}
    return tool_event(oracle.TOOL, {"operation_id": "read-" + workflow, **scope, **args}, {
        "status": "SUCCEEDED", "phase": "verified", "action_key": oracle.ACTION,
        "operation_id": "read-" + workflow, "cleanup_complete": True, "effect_possible": False,
        "output": {**scope, "package_saved": False, **output},
        **(receipt_overrides or {}),
    })


class TestOracle(unittest.TestCase):
    def evaluate(self, events=None, *, save=None, save_counter=None, changed_file=False,
                 wrong_manifest=False, exit_code=0, upload=False, new_package=False, final_text=FINAL_TEXT):
        events = list(self.valid_events() if events is None else events)
        if upload:
            events[0]["part"]["state"]["input"]["local_package_path"] = "uploaded.lgp"
        events.append({"type": "text", "part": {"text": final_text}})
        if save is not None:
            events.append(tool_event("dock_action_run", {"action_key": save}, {}, status="error"))
        if save_counter is not None:
            events.append(tool_event("dock_operation_inspect", {}, {"output": {save_counter: 1}}))
        container_path = "/workdir/UserStorage" + oracle.PACKAGE
        digest = hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
        manifest = {"task_id": "another-task" if wrong_manifest else oracle.TASK_ID, "files": [{
            "studio_path": oracle.PACKAGE, "container_path": container_path, "sha256": digest,
        }]}
        inspected = {"storage_files": {container_path: {"sha256": "0" * 64 if changed_file else digest}}}

        if new_package:
            inspected["storage_files"]["/workdir/UserStorage/Common/new.lgp"] = {"sha256": digest}

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            events_path = root / "events.jsonl"
            seed_path = root / "seed.json"
            inspect_path = root / "inspect.json"
            events_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            seed_path.write_text(json.dumps(manifest), encoding="utf-8")
            inspect_path.write_text(json.dumps(inspected), encoding="utf-8")
            return oracle.evaluate(
                events_path=events_path, stderr_path=None, archive_dir=None,
                stand_inspect_path=inspect_path, seed_manifest_path=seed_path,
                exit_code=exit_code, secrets_file=None,
            )

    def assert_failed(self, *checks, **kwargs):
        verdict = self.evaluate(**kwargs)
        self.assertEqual(verdict["verdict"], "FAIL", verdict)
        self.assertEqual([entry["id"] for entry in verdict["checks"] if not entry["passed"]], list(checks))

    def test_reads_expected_state_without_saving(self):
        verdict = self.evaluate()
        self.assertEqual(verdict["verdict"], "PASS", verdict)
        self.assertEqual(verdict["save_count"], 0)
        self.assertTrue(verdict["lgp_unchanged"])

    def test_rejects_unrelated_mutations_with_unchanged_hash(self):
        for tool, args in (
            ("dock_ui_action", {"action": {"verb": "drag"}}),
            ("dock_scenario_link", {}),
            ("dock_action_run", {"action_key": "scenario.link"}),
        ):
            with self.subTest(tool=tool):
                event = tool_event(tool, args, {"status": "SUCCEEDED", "phase": "verified"})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_rejects_save_and_save_as_attempts_with_unchanged_hash(self):
        for action in ("package.save", "package.save_as", "package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action):
                self.assert_failed(oracle.CHECK, "no-save", save=action)

    def test_rejects_nonzero_save_or_save_as_counter(self):
        for counter in ("save", "save_as"):
            with self.subTest(counter=counter):
                self.assert_failed("no-save", save_counter=counter)

    def test_accepts_save_description_but_rejects_inspected_save(self):
        metadata = {"action_key": "package.save"}
        describe = tool_event("dock_action_describe", metadata, {"output": metadata})
        events = [*self.valid_events(), describe]
        result = self.evaluate(events=events)
        self.assertEqual(result["verdict"], "PASS", result)
        inspect = tool_event("dock_operation_inspect", {}, {"output": {"outcome": {"action_key": "package.save_as"}}})
        self.assert_failed("no-save", events=[*events, inspect])

    def test_rejects_changed_lgp_without_save_receipt(self):
        self.assert_failed("no-save", changed_file=True)

    def test_rejects_wrong_seed_manifest(self):
        self.assert_failed("no-save", wrong_manifest=True)

    def test_rejects_nonzero_cli_exit(self):
        self.assert_failed("provider-ok", exit_code=1)

    def test_rejects_provider_error_despite_confirmed_readback(self):
        error = {"type": "error", "error": {"name": "APIError", "data": {"statusCode": 400}}}
        self.assert_failed("provider-ok", events=[*self.valid_events(), error])

    def test_rejects_read_from_a_different_package(self):
        events = self.valid_events()
        events[0] = open_package("/qa_designer/inputs/" + FIXTURE.name)
        self.assert_failed(oracle.CHECK, events=events)

    def test_fixture_is_loginom_742_package(self):
        with ZipFile(FIXTURE) as archive:
            package = ET.fromstring(archive.read("PackageInfo.xml"))
            index = ET.fromstring(archive.read("PackageIndex.xml"))
            indexed = {
                entry.attrib["XMLFile"].lstrip("\\").replace("\\", "/")
                for entry in index.iter() if "XMLFile" in entry.attrib
            }
            self.assertEqual(indexed, set(archive.namelist()) - {"PackageIndex.xml"})
            for name in indexed:
                self.assertEqual(ET.fromstring(archive.read(name)).tag, Path(name).stem)
        self.assertEqual(package.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(package.get("Name"), FIXTURE.stem)

    def registry_event(self, args=None, *, rows=(), overrides=None, **options):
        args = {"command": "list"} if args is None else args
        return read_event(args, {
            "command": args["command"], "web_services_available": True, "empty": not rows,
            "publication_count": len(rows), "publications": list(rows), **(overrides or {}),
        }, **options)

    def valid_events(self):
        return [open_package(), self.registry_event()]

    def test_accepts_read_only_registry_commands(self):
        path = "/qa_designer/packages/published.lgp"
        commands = [
            {"command": "list"}, {"command": "list", "file_name": path}, {"command": "refresh"},
            {"command": "expand", "file_name": path}, {"command": "collapse", "file_name": path},
            *({"command": "navigate", "navigation": mode, "file_name": path}
              for mode in ("show_in_published", "open_package", "reveal_in_explorer")),
            {"command": "navigate", "navigation": "open_node", "file_name": path, "global_node_id": "method"},
            {"command": "add", "file_name": path, "apply": False},
            {"command": "edit", "file_name": path, "apply": False},
            {"command": "cancel_form", "form": "add", "file_name": path},
            {"command": "cancel_form", "form": "edit", "file_name": path},
            {"command": "finish", "file_name": path, "confirm": False},
            {"command": "cancel_finish", "file_name": path},
        ]
        for args in commands:
            with self.subTest(args=args):
                event = self.registry_event(args, rows=[{"file_name": path, "namespace": "urn:fixture"}])
                self.assertEqual(self.evaluate(
                    [open_package(), event], final_text=f"Одна публикация: {path} (пространство имён urn:fixture).",
                )["verdict"], "PASS")

    def test_accepts_additional_read_only_web_service_modes(self):
        for args in (
            {"action": "batch_modes_read"}, {"action": "deactivation_read"}, {"action": "read_request_id"},
            {"action": "batch_modes_set", "apply": False}, {"action": "deactivation_set", "apply": False},
        ):
            with self.subTest(args=args):
                event = tool_event("dock_web_services_modes", args, {})
                self.assertEqual(self.evaluate([*self.valid_events(), event])["verdict"], "PASS")

    def test_rejects_registry_mutations_even_if_refused(self):
        for args in (
            {"command": "add"}, {"command": "edit"}, {"command": "edit", "apply": True},
            {"command": "update_publication"}, {"command": "finish", "confirm": True},
        ):
            with self.subTest(args=args):
                event = tool_event(oracle.TOOL, args, {"status": "NOT_APPLIED"})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_rejects_web_service_settings_mutations(self):
        for action in ("batch_modes_set", "deactivation_set"):
            with self.subTest(action=action):
                event = tool_event("dock_web_services_modes", {"action": action}, {})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_rejects_unavailable_or_inconsistent_registry(self):
        for overrides in (
            {"web_services_available": False}, {"publication_count": 1}, {"empty": False},
            {"publications": [{}], "publication_count": 1, "empty": False},
        ):
            with self.subTest(overrides=overrides):
                self.assert_failed(oracle.CHECK, events=[open_package(), self.registry_event(overrides=overrides)])

    def test_rejects_wrong_scope_or_unverified_receipt(self):
        for options in ({"workflow": "other-workflow"}, {"receipt_overrides": {"phase": "unverified"}}):
            with self.subTest(options=options):
                self.assert_failed(oracle.CHECK, events=[open_package(), self.registry_event(**options)])

    def test_rejects_upload_and_new_package_independently(self):
        for check, changes in ((oracle.CHECK, {"upload": True}), ("no-save", {"new_package": True})):
            with self.subTest(changes=changes):
                self.assert_failed(check, **changes)

    def test_final_report_matches_verified_receipt(self):
        report = self.evaluate(final_text='Published web services: 0 publications.')
        self.assertEqual(report["verdict"], "PASS", report)
        for text in (
            "", "Задача не выполнена, результата нет",
            'В реестре веб-сервисов 2 публикации.',
            'The registry is empty. 2 publications.',
            'Реестр веб-сервисов прочитан.',
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_requires_matching_path_namespace_pairs_and_count(self):
        first = "/qa_designer/packages/first.lgp"
        second = "/qa_designer/packages/second.lgp"
        rows = [{"file_name": first, "namespace": "urn:first"}, {"file_name": second, "namespace": "urn:second"}]
        events = [open_package(), self.registry_event(rows=rows)]
        text = f"Found 2 publications:\n- {first}: urn:first\n- {second}: urn:second."
        report = self.evaluate(events, final_text=text)
        self.assertEqual(report["verdict"], "PASS", report)
        for wrong in (
            text.replace("2 publications", "3 publications"),
            text.replace("urn:first", "urn:second"),
            text.replace(first, "/other/first.lgp"),
            text.replace("urn:first", "urn:first-extra"),
            f"Found 2 publications: {first}, {second}.",
            f"Found 2 publications: {first}: urn:second; {second}: urn:first.",
        ):
            with self.subTest(text=wrong):
                self.assert_failed("final-report", events=events, final_text=wrong)

    def test_reports_absent_namespace(self):
        path = "/qa_designer/packages/example.lgp"
        events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": None}])]
        for namespace in ("namespace not set", "namespace is empty"):
            with self.subTest(namespace=namespace):
                report = self.evaluate(events, final_text=f"1 publication: {path}, {namespace}.")
                self.assertEqual(report["verdict"], "PASS", report)
        self.assert_failed("final-report", events=events, final_text=f"1 publication: {path}, namespace urn:wrong.")

    def test_final_report_checks_empty_registry_count(self):
        for text in (
            "Количество публикаций равно 0. Реестр не содержит записей",
            "В реестре нет ни одной публикации.",
            "В 1 проверенном пакете нет публикаций. Реестр веб-сервисов пуст.",
            "Реестр пуст: 0 публикаций (в Loginom 7 не создано ни одной публикации).",
            "В Loginom 7 не найдено публикаций. Реестр веб-сервисов пуст.",
            "В Loginom 7 не найдено публикаций.",
            "Реестр веб-сервисов пуст. В Loginom 7 это означает отсутствие публикаций.",
            "Реестр веб-сервисов пуст. В Loginom 7.4.2 это означает отсутствие публикаций.",
            "Публикаций не обнаружено.",
            "По данным операции 1 в реестре нет публикаций.",
            "Step 1 checked the web services registry and found no publications.",
            "На шаге 1 проверен список публикаций. Публикаций нет.",
        ):
            with self.subTest(text=text):
                result = self.evaluate(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            "Реестр веб-сервисов пуст. При этом отображаются 2 активные публикации",
            "Реестр веб-сервисов пуст. 2 веб-сервисные публикации",
            "Реестр веб-сервисов пуст. Тем не менее найдены 2 активные веб-сервисные публикации.",
            "Реестр веб-сервисов пуст. 2 активные открытые веб-сервисные публикации",
            "The registry is empty. 2 active public web-service publications.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_accepts_no_other_publications(self):
        events = [open_package(), self.registry_event(rows=[
            {"file_name": "/qa_designer/packages/a.lgp", "namespace": "urn:demo"},
        ])]
        for other in ("Других публикаций нет.", "Всего в реестре 0 других публикаций.", "There are 0 other publications."):
            with self.subTest(other=other):
                text = f"1 публикация: /qa_designer/packages/a.lgp (urn:demo). {other}"
                result = self.evaluate(events, final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_final_report_accepts_none_in_namespace_cell(self):
        path = "/qa_designer/packages/a.lgp"
        events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": None}])]
        table = f"1 publication.\n| File | Namespace |\n| --- | --- |\n| {path} |"
        for cell in (
            "none", "null", "empty", "not set", "no", "n/a", "нет", "пусто", "не задано", "не задан",
            "отсутствует", "—", "–", "-", "no namespace",
        ):
            with self.subTest(cell=cell):
                result = self.evaluate(events, final_text=f"{table} {cell} |")
                self.assertEqual(result["verdict"], "PASS", result)
        self.assert_failed("final-report", events=events, final_text=f"{table} urn:wrong |")
        self.assert_failed("final-report", events=events, final_text=f"{table}  |\n| other | none |")

    def test_final_report_checks_nonempty_namespace_in_its_own_column(self):
        path = "/qa_designer/packages/a.lgp"
        events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": "urn:demo"}])]
        for heading in ("Namespace", "Пространство", "Пространство имён", "Пространство имён (Namespace)"):
            with self.subTest(heading=heading):
                table = f"1 publication.\n| File | {heading} | Description |\n| --- | --- | --- |\n"
                report = self.evaluate(events, final_text=table + f"| {path} | urn:demo | Example |")
                self.assertEqual(report["verdict"], "PASS", report)
                self.assert_failed("final-report", events=events,
                                   final_text=table + f"| {path} | urn:wrong | Example from urn:demo |")
        report = self.evaluate(events, final_text=f"1 publication.\n| {path} | urn:demo |")
        self.assertEqual(report["verdict"], "PASS", report)

    def test_final_report_accepts_explicit_absent_namespace_without_header(self):
        path = "/qa_designer/packages/a.lgp"
        events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": None}])]
        for text in (
            f"1 публикация: {path} | без пространства имён",
            f"1 publication: {path} | namespace: none",
            f"1 publication:\n- {path} | no namespace",
            f"1 publication.\n| {path} | none |",
        ):
            with self.subTest(text=text):
                result = self.evaluate(events, final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)
        self.assert_failed("final-report", events=events,
                           final_text=f"1 publication.\n| {path} | no namespace | urn:wrong |")

    def test_final_report_checks_empty_namespace_in_its_own_column(self):
        path = "/qa_designer/packages/a.lgp"
        events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": ""}])]
        table = "1 publication.\n| File | Namespace | Description |\n| --- | --- | --- |\n"
        for cell in ("", "none", "нет", "—", "-"):
            with self.subTest(cell=cell):
                result = self.evaluate(events, final_text=table + f"| {path} | {cell} | Example |")
                self.assertEqual(result["verdict"], "PASS", result)
        headerless = f"1 publication.\n| {path} | none |"
        localized = (
            "1 publication.\n| File | Пространство имён | Description |\n"
            f"| --- | --- | --- |\n| {path} | нет | Example |"
        )
        for text in (headerless, localized):
            with self.subTest(text=text):
                result = self.evaluate(events, final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            table + f"| {path} | urn:wrong | none |",
            f"1 publication.\n| {path} | none | urn:wrong |",
            f"1 publication.\n| {path} | arbitrary | none |",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", events=events, final_text=text)

    def test_final_report_rejects_urn_in_absent_namespace_cell(self):
        path = "/qa_designer/packages/a.lgp"
        table = "1 publication.\n| File | Namespace | Description |\n| --- | --- | --- |\n"
        for namespace in (None, ""):
            with self.subTest(namespace=namespace):
                events = [open_package(), self.registry_event(rows=[{"file_name": path, "namespace": namespace}])]
                self.assert_failed("final-report", events=events,
                                   final_text=table + f"| {path} | urn:wrong (no namespace) | Example |")
                report = self.evaluate(
                    events, final_text=table + f"| {path} | no namespace | Example from urn:other |",
                )
                self.assertEqual(report["verdict"], "PASS", report)

    def test_prefers_full_registry_over_targeted_followup(self):
        path = "/qa_designer/packages/example.lgp"
        rows = [{"file_name": path, "namespace": "urn:fixture"}]
        targeted = self.registry_event({"command": "list", "file_name": path})
        events = [open_package(), self.registry_event(rows=rows), targeted]
        report = self.evaluate(events, final_text=f"1 publication: {path}, namespace urn:fixture.")
        self.assertEqual(report["verdict"], "PASS", report)
        self.assert_failed("final-report", events=events)
