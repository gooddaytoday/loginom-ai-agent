import hashlib
import importlib.util
import json
from pathlib import Path
import unittest


SPEC = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class ReferenceScenarioTest(unittest.TestCase):
    def test_stage1_routes_both_inputs_without_csv_export(self):
        spec = runner.scenario('control-referencenode')
        self.assertEqual(spec['input_files'], ['source.csv', 'replace.csv'])
        self.assertTrue(all((spec['data'] / name).is_file() for name in spec['input_files']))
        self.assertEqual(spec['prompt'], spec['source'] / 'task.md')
        self.assertEqual(spec['oracle'], spec['source'] / 'oracle.py')
        expected = runner.read(spec['source'] / 'expected.json')
        self.assertTrue(runner.should_skip_csv_export(spec, expected))

    def test_only_a_complete_native_notes_reply_supplies_a_comment_digest(self):
        comment = dict(node_id='native-primary', text='Основной расчёт', text_length=15, text_truncated=False)
        output = dict(document_id='doc', workflow_id='flow', action='comment_set', package_saved=False, comment=comment)
        reply = dict(operation_id='notes-1', action_key='scenario.notes', status='SUCCEEDED',
                     cleanup_complete=True, output=output)
        tool_use = dict(type='tool_use', part=dict(tool='loginom_dock_scenario_notes',
                        state=dict(status='completed', output=json.dumps(reply))))
        spec = runner.scenario('control-referencenode')
        events = [(1, tool_use)]
        record, = runner.reference_replies(events, runner.model_replies(events), spec, '/test/package.lgp')
        self.assertEqual(record['notes']['comment'], dict(
            node_id=comment['node_id'], text_length=comment['text_length'], text_truncated=False,
            text_sha256=hashlib.sha256(comment['text'].encode()).hexdigest()))
        self.assertNotIn(comment['text'], json.dumps(record, ensure_ascii=False))

        tool_use['part']['tool'] = 'another_tool'
        record, = runner.reference_replies(events, runner.model_replies(events), spec, '/test/package.lgp')
        self.assertNotIn('notes', record)

        tool_use['part']['tool'] = 'loginom_dock_scenario_notes'
        comment['text_truncated'] = True
        tool_use['part']['state']['output'] = json.dumps(reply)
        record, = runner.reference_replies(events, runner.model_replies(events), spec, '/test/package.lgp')
        self.assertIsNone(record['notes']['comment'])
