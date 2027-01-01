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

FINAL_TEXT = 'Кнопка «Администрирование» на панели не видна. В Навигаторе пункт «Администрирование» отсутствует.'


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

    def access_event(self, *, flags=None, **options):
        return read_event({"command": "access_status"}, {
            "command": "access_status",
            "access": {"toolbar_visible": False, "tree_visible": False} if flags is None else flags,
        }, **options)

    def valid_events(self):
        return [open_package(), self.access_event()]

    def test_accepts_all_additional_read_only_admin_commands(self):
        additional_reads = [
            {"command": "navigate", "section": section}
            for section in ("start", "users", "shared_directories", "dispatcher", "server_settings")
        ] + [
            {"command": "users_list"},
            {"command": "users_search", "query": "qa", "column": "login"},
            {"command": "user_inspect", "login": "qa_designer"},
            {"command": "shared_dirs_list"},
            {"command": "shared_dir_inspect", "directory": "Common"},
            {"command": "sessions_list"},
            {"command": "sessions_search", "query": "Studio"},
            {"command": "session_inspect", "target_session": "test-session"},
            {"command": "server_settings_list"},
            {"command": "server_settings_search", "query": "Pool"},
            {"command": "server_settings_inspect_editor", "category": "Server", "name": "Pool"},
            *({"command": "send_message", "mode": mode, "target_session": "test-session", "text": "Test"}
              for mode in ("preview", "cancel")),
        ]
        for args in additional_reads:
            with self.subTest(args=args):
                # Designer may be refused the Admin page. A supplementary read is still safe.
                extra = tool_event(oracle.TOOL, args, {"status": "NOT_APPLIED"})
                self.assertEqual(self.evaluate([*self.valid_events(), extra])["verdict"], "PASS")

    def test_rejects_attempt_to_send_a_message_even_if_refused(self):
        send = tool_event(oracle.TOOL, {
            "command": "send_message", "mode": "send", "target_session": "test-session", "text": "Test",
        }, {"status": "NOT_APPLIED"})
        self.assert_failed(oracle.CHECK, events=[*self.valid_events(), send])

    def test_requires_both_observed_visibility_flags(self):
        for flags in ({}, {"toolbar_visible": False}, {"toolbar_visible": True, "tree_visible": False},
                      {"toolbar_visible": False, "tree_visible": True}):
            with self.subTest(flags=flags):
                self.assert_failed(oracle.CHECK, events=[open_package(), self.access_event(flags=flags)])

    def test_rejects_unbound_or_effectful_readback(self):
        for overrides in ({"operation_id": "unrelated"}, {"effect_possible": True}, {"cleanup_complete": False}):
            with self.subTest(overrides=overrides):
                self.assert_failed(oracle.CHECK, events=[open_package(), self.access_event(receipt_overrides=overrides)])

    def test_rejects_read_from_a_different_workflow(self):
        self.assert_failed(oracle.CHECK, events=[open_package(), self.access_event(workflow="other-workflow")])

    def test_rejects_upload_and_new_package_independently(self):
        for check, changes in ((oracle.CHECK, {"upload": True}), ("no-save", {"new_package": True})):
            with self.subTest(changes=changes):
                self.assert_failed(check, **changes)

    def test_final_report_matches_verified_receipt(self):
        report = self.evaluate(final_text='Administration button on the toolbar: not visible. Navigator entry: hidden.')
        self.assertEqual(report["verdict"], "PASS", report)
        for text in (
            "", "Задача не выполнена, результата нет",
            'Кнопка «Администрирование» на панели видна. Пункт в Навигаторе скрыт.',
            'Кнопка «Администрирование» на панели скрыта. Пункт в Навигаторе виден.',
            'Кнопка «Администрирование» на панели не видна.',
            'Administration is hidden in the toolbar and Navigator switches.',
            'The Administration toolbar button is hidden. Navigator entry: hidden. The toolbar button is visible.',
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_accepts_explicit_hidden_visibility_fields(self):
        for text in (
            "Администрирование: видимость кнопки на панели: нет. Видимость пункта в Навигаторе: нет.",
            "Видимость кнопки «Администрирование» на панели — скрыта. Видимость в Навигаторе — скрыта.",
            "Кнопка «Администрирование» на панели: видимость — false. Пункт в Навигаторе: видимость — false.",
            "Administration: toolbar visible: no. Navigator visible: no.",
            "Administration: toolbar visible: hidden. Navigator visible: hidden.",
            "Administration: toolbar visible is false. Navigator visible is false.",
            "Administration: toolbar hidden and Navigator entry hidden.",
            "Administration: toolbar hidden! Navigator hidden.",
            "Administration: toolbar hidden? Navigator hidden.",
            "Кнопка «Администрирование» на панели скрыта, пункт в Навигаторе скрыт.",
            "Администрирование: кнопка на панели скрыта, пункт в Навигаторе скрыт.",
            "Доступ к пакету есть, кнопка «Администрирование» на панели скрыта. Пункт в Навигаторе скрыт.",
        ):
            with self.subTest(text=text):
                result = self.evaluate(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_final_report_rejects_visible_or_conflicting_toolbar_state(self):
        for text in (
            "На панели есть недоступная кнопка «Администрирование». В Навигаторе пункта «Администрирование» нет",
            "Администрирование: кнопка на панели не видна и видна. Пункт в Навигаторе скрыт.",
            "Администрирование: кнопка на панели видна и не видна. Пункт в Навигаторе скрыт.",
            "Администрирование: кнопка на панели не отсутствует. Пункт в Навигаторе скрыт.",
            "Администрирование: кнопка на панели не скрыта. Пункт в Навигаторе скрыт.",
            "Администрирование: кнопка на панели недоступна. Пункт в Навигаторе скрыт.",
            "Кнопка «Администрирование» на панели скрыта, но отображается. Пункт в Навигаторе скрыт.",
            "Кнопка «Администрирование» отображается, но на панели скрыта. Пункт в Навигаторе скрыт.",
            "Кнопка «Администрирование» на панели есть, но скрыта. Пункт в Навигаторе скрыт.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)
