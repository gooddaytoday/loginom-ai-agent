"""Cold fixture values stay bound to the independent business oracles."""
import csv
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3] / 'docs/testing/loginom-ai-agent/stability-2026-10-20'


class RequestedSchemaOracle(unittest.TestCase):
    def test_s5_oracle_preserves_canonical_label_policy_and_values(self):
        scenario = ROOT.parent / 'demo-2026-10-22/s5-pivot'
        result = subprocess.run([sys.executable, '-B', str(scenario / 'oracle.py'), '--demo'], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), json.loads((scenario / 'expected-demo.json').read_text()))

    def test_s5_p2_requires_the_pivot_but_wording_variants_require_only_the_result(self):
        runner = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'run-check.py'))
        package = '/fixture/variant.lgp'
        demo = runner['expected_for'](runner['scenario']('s5'), package)
        pivot = demo['outputs'][0]
        self.assertEqual(pivot['export_source'], dict(type='transform.cross_table', port=0))
        for name in ('v1s5', 'v2s5', 'v3s5'):
            with self.subTest(case=name):
                variant = runner['expected_for'](runner['scenario'](name), package)
                self.assertEqual(variant['nodes'], [])
                self.assertEqual(variant['outputs'][0],
                                 {key: value for key, value in pivot.items() if key != 'export_source'})

    def test_s8_oracle_preserves_required_labels_and_independent_values(self):
        scenario = ROOT.parent / 'demo-2026-10-22/s8-rename'
        result = subprocess.run([sys.executable, '-B', str(scenario / 'oracle.py')], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = json.loads(result.stdout)
        self.assertEqual(expected, json.loads((scenario / 'expected.json').read_text()))
        demo = json.loads((scenario / 'expected-demo.json').read_text())
        del demo['outputs'][0]['export_destination']
        self.assertEqual(expected, demo)
        self.assertEqual([c['label'] for c in expected['outputs'][0]['columns']], ['Регион', 'Категория', 'Выручка'])
        self.assertTrue(all(c.get('name_any') and not c.get('label_any') for c in expected['outputs'][0]['columns']))

    def test_cold_references_and_wrong_csv_against_independent_oracles(self):
        with tempfile.TemporaryDirectory(prefix='requested-schema-') as directory:
            for name in ['n13', 'n18', 'n19', 'n20']:
                with self.subTest(case=name):
                    expected = json.loads((ROOT / name / 'expected-demo.json').read_text())['outputs'][0]
                    rows = expected['rows']
                    fields = [column['name'] for column in expected['columns']]
                    path = Path(directory) / (name + '.csv')
                    for correct in [True, False]:
                        values = [dict(row) for row in rows]
                        if not correct:
                            if name == 'n19':
                                for row in values:
                                    row['Group'] = 'one-group'
                            else:
                                field = {'n13': 'Sep', 'n18': 'TotalUnits', 'n20': 'Forecast'}[name]
                                values[0][field] = 999999
                        with path.open('w', newline='', encoding='utf-8') as file:
                            writer = csv.DictWriter(file, fieldnames=fields)
                            writer.writeheader()
                            writer.writerows(values)
                        result = subprocess.run([sys.executable, '-B', str(ROOT / name / 'oracle.py'), str(path)],
                                                capture_output=True, text=True)
                        if correct:
                            self.assertEqual(result.returncode, 0, result.stderr)
                            self.assertEqual(result.stdout.strip(), 'PASS')
                        else:
                            self.assertNotEqual(result.returncode, 0)
                            self.assertTrue(result.stderr.startswith('FAIL:'), result.stderr)

    def test_p22_expected_is_reproduced_by_independent_decimal_oracle(self):
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'p22/oracle.py')], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, (ROOT / 'p22/expected.json').read_bytes())


if __name__ == '__main__':
    unittest.main()
