import importlib.util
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
