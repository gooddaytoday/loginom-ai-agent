import json
import os
from pathlib import Path
import runpy
import shutil
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch


runner = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'run-check.py'))
Runner, read, write = (runner[name] for name in ('Runner', 'read', 'write'))

from run_check_live import LiveChain


IMPORT = dict(id='orders', type='imports.text')
CALCULATOR = dict(id='calculator', type='transform.calculator')
COLUMN = dict(name='Key', type='integer')
OUTPUT = dict(output_node_type=IMPORT['type'], output_port=0, ordered=True,
              columns=[COLUMN], rows=[dict(Key=1), dict(Key=2)])


def port(complete):
    return dict(port=0, row_count=2, sample_complete=complete, precision=dict(numbers_verified=True),
                schema=[dict(COLUMN, label='Key')], freshness_basis='completed_execution_port_source',
                sample=[[dict(type='integer', value=str(value), is_null=False)]
                        for value in ((1, 2) if complete else (1,))])


class CasePortSaveTests(unittest.TestCase):
    def run_chain(self, root, *, complete, calculator_saved, final_changed, original_version_changed=False,
                  last_read_options=None):
        cases, out, pair, build = (root / name for name in ('cases', 'out', 'pair', 'build'))
        resources = build / 'resources/loginom'
        (resources / 'bin').mkdir(parents=True)
        (resources / 'bin/node').symlink_to(shutil.which('node'))
        (resources / 'fake-browser').touch()
        write(resources / 'resource-manifest.json', dict(browser='fake-browser'))
        pair.mkdir()
        out.mkdir()
        write(pair / 'worker.json', dict(url='http://127.0.0.1:1', username='fake',
                                        password='synthetic', package_directory='/fake'))
        graphs = dict(first=[IMPORT, CALCULATOR], last=[IMPORT])
        versions = {name: dict(mtime='2026-11-28T00:00:00.000Z', size=100, hash=digest * 64)
                    for name, digest in (('first', 'a'), ('last', 'b'))}
        saved_types = {versions['first']['hash']: {IMPORT['type']}, versions['last']['hash']: {IMPORT['type']}}
        if calculator_saved:
            saved_types[versions['first']['hash']].add(CALCULATOR['type'])
        for name, nodes in graphs.items():
            folder = cases / name
            folder.mkdir(parents=True)
            (folder / 'task.md').write_text(name)
            write(folder / 'case.json', dict(output_mode='ports', **({'base': 'first'} if name == 'last' else {})))
            write(folder / 'expected.json', dict(graph=dict(nodes=nodes), outputs=[OUTPUT],
                                                 nodes=[dict(type=node['type']) for node in nodes]))

        instance = Runner.__new__(Runner)
        instance.out, instance.auth_source = out, None
        instance.env = dict(os.environ, RUN_CHECK_MODEL='test/fake')
        instance.options = dict(pair=pair, cases=cases, cold=True, live_chain=True, host_load_max=1000, spacing=0)
        instance.report = dict(head='fixture', tree='fixture', phase='setup', runs=[dict(scenario='last', status='PENDING')])
        instance.deadline, instance.last_start = time.time() + 30, 0
        turns, cold_reads = [], []

        def fake_turn(live, folder, executable, env, session, prompt, attachments, deadline):
            name = folder.name
            self.assertEqual(live.model, 'test/fake')
            self.assertEqual(session, None if name == 'first' else 'chat')
            live.child = object()
            turns.append(name)
            receipts = [
                dict(status='SUCCEEDED', action_key='package.save_checkpoint', output=dict(save_completed=True)),
                dict(status='SUCCEEDED', cleanup_complete=True, node=dict(node_id=IMPORT['id']),
                     output=dict(ports=[port(complete or name == 'last')])),
            ]
            events = [dict(type='tool_use', sessionID='chat',
                           part=dict(state=dict(status='completed', output=json.dumps(receipt)))) for receipt in receipts]
            if name == 'last' and last_read_options is not None:
                operation = dict(operation_id='read-last')
                result = dict(receipts[-1], **operation, state='settled',
                              output=dict(ports=[dict(port(False), sample=[], sample_rows=0)]))
                def tool_event(tool, arguments, reply):
                    return dict(type='tool_use', sessionID='chat', part=dict(tool=tool,
                        state=dict(status='completed', input=arguments, output=json.dumps(reply))))

                events[-1:] = [
                    tool_event('loginom_dock_node_read',
                        dict(operation_id='read-other', source_operation_id='apply-last', read=dict(ports=[0], sample_rows=0)),
                        dict(result, operation_id='read-other')),
                    tool_event('loginom_dock_node_read',
                        dict(operation, source_operation_id='apply-last', read=dict(ports=[0], **last_read_options)),
                        dict(operation, state='running')),
                    tool_event('loginom_dock_node_wait', operation, result),
                ]
            (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)) + '\n')
            nodes = [dict(ref=dict(node_id=node['id']), type=node['type']) for node in graphs[name]]
            evidence = dict(recorded_at='2099-01-01T00:00:00.000Z', phase='node_target_checkpoint',
                            target_state=dict(final_graph=dict(complete=True, nodes=nodes, links=[])))
            (live.profile / 'execution-events.jsonl').write_text(json.dumps(evidence) + '\n')
            component = 'e' if name == 'last' and final_changed else 'c'
            settings = dict(node_id=IMPORT['id'], component_sha256=component * 64, engine_sha256='d' * 64)
            live.saved = live.turn_saved = dict(file_version=versions[name], node_settings=[settings])
            live.save_history.append(live.saved)
            return 'chat'

        def phase(name, command, folder, **kwargs):
            if name == 'setup':
                (folder / 'profile/config').mkdir(parents=True)
                write(folder / 'setup.stdout', dict(browser=dict(state='verified')))
                return 0
            if name in ('case-port-oracle', 'case-port-sample-oracle', 'case-port-final-sample-oracle'):
                return Runner.phase(instance, name, command, folder, **kwargs)
            self.assertIn(name, ('case-port-readback', 'case-port-final-readback', 'cold'))
            contract = read(command[command.index('--expected') + 1])
            cold_reads.append((name, len(contract['outputs'])))
            package = instance.current['package']
            opened = (dict(path=package, file_version=versions['last']) if name == 'cold'
                      else read(command[command.index('--saved') + 1]))
            self.assertEqual(opened['path'], package)
            present = saved_types[opened['file_version']['hash']]
            missing = next((node['type'] for node in contract['nodes'] if node['type'] not in present), None)
            result = dict(opened, status='FAIL' if missing else 'PASS', settingsReapplied=False,
                          cleanup=dict(package_closed=True, logged_out=True))
            if name == 'case-port-readback' and original_version_changed:
                result.update(status='UNKNOWN', file_version=dict(versions['first'], hash='f' * 64),
                              error='CASE_PORT_OPENED_FILE_VERSION_CHANGED')
            elif missing:
                result['error'] = f'COLD_NODE_TYPE_MISSING:{missing}'
            else:
                result['correspondence'] = [dict(node=dict(node_id=IMPORT['id'])) for _ in contract['outputs']]
                result['outputs'] = [dict(node=dict(node_id=IMPORT['id']), output=dict(ports=[port(True)]))
                                     for _ in contract['outputs']]
            destination = command[command.index('--output') + 1]
            destination.mkdir()
            write(destination / 'result.json', result)
            return 1 if result['status'] == 'FAIL' else 0

        with patch.object(instance, 'build', return_value=build), patch.object(instance, 'phase', phase), \
                patch.object(LiveChain, 'turn', fake_turn), patch.object(LiveChain, 'close', lambda live: setattr(live, 'child', None)):
            instance.run()
        return read(out / 'results.json')['runs'][0], turns, cold_reads

    def assert_original_save(self, *, complete, calculator_saved):
        for final_changed in (False, True):
            with self.subTest(final_changed=final_changed), TemporaryDirectory() as directory:
                result, turns, cold_reads = self.run_chain(Path(directory), complete=complete,
                    calculator_saved=calculator_saved, final_changed=final_changed)
                first, last = result['turns']
                if calculator_saved:
                    self.assertEqual((result['status'], first['status'], last['status']), ('PASS', 'PASS', 'PASS'),
                                     result.get('detail'))
                    self.assertEqual(turns, ['first', 'last'])
                    reason = None if final_changed else 'FINAL_SAVED_PACKAGE_PORT_MATCH'
                    self.assertEqual(first.get('readback_reason'), reason)
                else:
                    self.assertEqual((result['status'], first['status'], first.get('failure_class'), last['status']),
                                     ('FAIL', 'FAIL', 'COLD_NODE_TYPE_MISSING', 'NOT_RUN'), result.get('detail'))
                    self.assertEqual(turns, ['first'])
                    self.assertEqual(len(cold_reads), 1)
                self.assertEqual(cold_reads[0], ('case-port-readback', 0 if complete else 1))

    def test_complete_port_stops_if_required_type_is_missing_from_original_save(self):
        self.assert_original_save(complete=True, calculator_saved=False)

    def test_complete_port_passes_when_required_type_is_removed_later(self):
        self.assert_original_save(complete=True, calculator_saved=True)

    def test_partial_port_stops_if_required_type_is_missing_from_original_save(self):
        self.assert_original_save(complete=False, calculator_saved=False)

    def test_partial_port_passes_when_required_type_is_removed_later(self):
        self.assert_original_save(complete=False, calculator_saved=True)

    def test_metadata_only_port_is_verified_by_cold_readback(self):
        with TemporaryDirectory() as directory:
            result, turns, cold_reads = self.run_chain(Path(directory), complete=True, calculator_saved=True,
                final_changed=False, last_read_options=dict(sample_rows=0))
            self.assertEqual(result['status'], 'PASS', result.get('detail'))
            self.assertEqual(turns, ['first', 'last'])
            self.assertIn(('case-port-readback', 1), cold_reads)

    def test_empty_port_sample_fails_if_its_own_request_asked_for_rows(self):
        with TemporaryDirectory() as directory:
            result, _, _ = self.run_chain(Path(directory), complete=True, calculator_saved=True,
                final_changed=False, last_read_options=dict(sample_rows=1))
            self.assertEqual(result['status'], 'FAIL')
            self.assertIn('case-port-sample-oracle exit=1', result['detail'])

    def test_empty_default_sample_fails_after_metadata_only_read(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            result, _, _ = self.run_chain(root, complete=True, calculator_saved=True,
                final_changed=False, last_read_options={})
            self.assertEqual(result['status'], 'FAIL', result.get('detail'))
            stderr = (root / 'out/last/last/case-port-sample-oracle.stderr').read_text()
            self.assertIn(f'Error: CASE_PORT_SAMPLE_MISMATCH: {IMPORT["type"]}', stderr)

    def test_final_port_match_cannot_replace_unverified_required_types(self):
        for complete in (False, True):
            with self.subTest(complete=complete), TemporaryDirectory() as directory:
                result, turns, cold_reads = self.run_chain(Path(directory), complete=complete, calculator_saved=True,
                    final_changed=False, original_version_changed=True)
                first, last = result['turns']
                self.assertEqual((result['status'], first['status'], last['status']), ('UNKNOWN', 'UNKNOWN', 'PASS'))
                self.assertEqual(first['failure_class'], 'CASE_PORT_OPENED_FILE_VERSION_CHANGED')
                self.assertEqual(turns, ['first', 'last'])
                self.assertEqual(cold_reads, [('case-port-readback', 0 if complete else 1), ('cold', 1)])
