import copy
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def ref(node_id):
    return dict(document_id='document', workflow_id='workflow', node_id=node_id)


def model_journal(expected):
    want = expected['execnode_stage1']
    output = expected['outputs'][0]
    nodes = [
        dict(ref=ref('exec'), type='control.exec_node', label=want['exec_node']['label']),
        dict(ref=ref('main'), type='transform.calculator', label=want['base']['label']),
        dict(ref=ref('decoy'), type='transform.calculator', label=want['decoy']['label']),
        dict(ref=ref('base-input'), type='imports.text', label=want['base']['upstream_label']),
        dict(ref=ref('new-input'), type='imports.text', label=want['exec_node']['input']['source_label']),
    ]
    graph = dict(complete=True, nodes=nodes, document_id='document', workflow_ref=dict(workflow_id='workflow'),
                 links=[dict(source=s, target=t, output=0, input=0) for s, t in
                        [('base-input', 'main'), ('base-input', 'decoy'), ('new-input', 'exec')]])
    events = []
    for index, (filename, rows) in enumerate([(want['initial']['input'], want['initial']['rows']),
                                               (want['replacement_input'], output['rows'])], 1):
        import_op, exec_op, group = f'import-{index}', f'exec-{index}', str(index)
        node = ref('new-input')
        events.extend([
            dict(operation_id=import_op, phase='node_apply_prepared', request=dict(target=dict(
                type='imports.text', **(dict(kind='new') if index == 1 else dict(kind='existing', ref=node))), finish='done')),
            dict(operation_id=import_op, phase='node_checkpoint', result=dict(
                status='SUCCEEDED', cleanup_complete=True, node=node, configuration=dict(status='applied', readback=dict(
                    kind='text_import', node=node, source=dict(source_path='/own/admitted-' + filename))))),
            dict(operation_id=exec_op, phase='node_apply_prepared', request=dict(
                target=dict(type='control.exec_node', kind='existing', ref=ref('exec')),
                finish='execute', parameters={})),
            dict(operation_id=exec_op, phase='node_target_checkpoint',
                 target_state=dict(completed=True, final_graph=copy.deepcopy(graph))),
        ])
        execution_id = 'document:root:' + group
        process_id = group + '.2'
        events.extend([
            dict(operation_id=exec_op, phase='node_phase_completed', receipt=dict(phase='finish', status='verified',
                 value=dict(execution_started=True, execution_id=execution_id,
                            execution_group=dict(root_id='root', group_id=group, group_record_id='group-' + group)))),
            dict(operation_id=exec_op, phase='node_observation_sample', outcome=dict(status='SUCCEEDED', output=dict(
                node_processes=dict(verified=True, inventory_complete=True, show_completed=True, root_id='root',
                                    node_context=ref('exec'), processes=[
                    dict(process_id=group, record_id='group-' + group, parent_id=None,
                         children_loaded=True, state='completed'),
                    dict(process_id=group + '.1', record_id='input-' + group, parent_id=group,
                         caption=nodes[4]['label'], state='completed'),
                    dict(process_id=process_id, record_id='exec-' + group, parent_id=group, caption=nodes[0]['label'],
                         state='completed', owner=dict(verified=True, node_id='exec', source='native_process_model_identity')),
                ])))),
            dict(operation_id=exec_op, phase='node_phase_completed', receipt=dict(phase='execute', status='verified',
                 value=dict(status='completed', verified=True, owner_verified=True, execution_id=execution_id,
                            group_id=group, process_id=process_id, process_record_id='exec-' + group))),
            dict(operation_id=exec_op, phase='node_checkpoint', result=dict(
                status='SUCCEEDED', cleanup_complete=True, node=ref('exec'),
                execution=dict(status='completed', execution_id=execution_id),
                output=dict(execution_id=execution_id, ports=[dict(
                    port=0, port_guid='out', execution_id=execution_id, fresh=True,
                    freshness_basis='completed_execution_port_source', row_count=len(rows),
                    schema=output['columns'], sample_complete=True, precision=dict(numbers_verified=True),
                    sample=[[dict(type='integer', is_null=False, value=str(row[c['name']])) for c in output['columns']]
                            for row in rows])]))),
        ])
    return events


class RunCheckExecNodeTests(unittest.TestCase):
    def test_start_requires_cold_before_reading_pair(self):
        with (
            patch.object(sys, 'argv', ['run-check.py', 'start', '--head', 'HEAD',
                                       '--scenarios', 'control-execnode', '--pair', 'unused']),
            patch.object(runner, 'read', side_effect=AssertionError('pair must not be read')),
        ):
            with self.assertRaisesRegex(ValueError, 'EXECNODE_COLD_REQUIRED'):
                runner.main()

    def test_runner_requires_a_successful_cold_reopen_after_warm(self):
        for fault in ('missing-warm-run', 'disabled', 'skipped', 'failed', 'changed-identity', None):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                out, build, pair = [root / name for name in ('run', 'build', 'pair')]
                out.mkdir()
                pair.mkdir()
                resources = build / 'resources/loginom/bin'
                resources.mkdir(parents=True)
                (resources / 'node').symlink_to(shutil.which('node'))
                auth = root / 'auth.json'
                runner.write(auth, {})
                runner.write(pair / 'worker.json', {'package_directory': '/own', 'loginom': {
                    'username': 'test', 'password': 'synthetic-password', 'url': 'https://example.test'}})
                runner.write(out / 'request.json', {'pair': str(pair), 'cold': fault != 'disabled'})
                runner.write(out / 'results.json', {'head': 'a' * 40, 'tree': 'b' * 40, 'started': time.time(), 'phase': 'build',
                             'runs': [{'scenario': 'control-execnode', 'status': 'PENDING'}]})
                instance = runner.Runner(out)
                phases = []

                def phase(name, command, folder, **kwargs):
                    phases.append(name)
                    instance.report['phase'] = name
                    profile = out / 'control-execnode/profile'
                    if name == 'setup':
                        (profile / 'data').mkdir(parents=True)
                        (profile / 'config').mkdir()
                        runner.write(folder / 'setup.stdout', {'browser': {'state': 'verified'}})
                    elif name == 'model':
                        expected = runner.read(folder / 'expected.json')
                        journal = model_journal(expected)
                        if fault == 'missing-warm-run':
                            journal = [e for e in journal if e['operation_id'] != 'exec-1']
                        (profile / 'execution-events.jsonl').write_text(
                            ''.join(json.dumps(e) + '\n' for e in journal), encoding='utf-8')
                        runner.write(profile / 'saved-package-cleanup.json', dict(package_closed=True, logged_out=True))
                        runner.write(profile / 'runtime-close-test.json', dict(closed_ack=True))
                        package = instance.current['package']
                        reply = dict(status='SUCCEEDED', action_key='package.save_as', output=dict(
                            save_completed=True, package_ref=dict(kind='package', path=package, active_identity=package)))
                        event = dict(type='tool_use', sessionID='session',
                                     part=dict(state=dict(status='completed', output=json.dumps(reply))))
                        (folder / 'model.stdout').write_text(json.dumps(event) + '\n', encoding='utf-8')
                    elif name == 'cold':
                        identity = dict(instance.current['execnode_warm'])
                        if fault == 'changed-identity':
                            identity['import_node_id'] = 'another-import'
                        (folder / 'cold').mkdir()
                        runner.write(folder / 'cold/result.json', dict(
                            status='FAIL' if fault == 'failed' else 'PASS', settingsReapplied=False,
                            cleanup=dict(package_closed=True, logged_out=True), execnode_identity=identity))
                    else:
                        self.fail(f'Unexpected phase: {name}')

                model = instance.model

                def skip_cold(*args):
                    session, expected, actual, delimiter = model(*args)
                    if fault == 'skipped':
                        expected['execution_error'] = {'code': 'unexpected'}
                    return session, expected, actual, delimiter

                with (patch.object(runner, 'AUTH', auth), patch.object(instance, 'build', return_value=build),
                      patch.object(instance, 'phase', side_effect=phase),
                      patch.object(instance, 'model', side_effect=skip_cold)):
                    instance.run()
                result = runner.read(out / 'results.json')['runs'][0]
                self.assertEqual(result['status'], 'FAIL' if fault else 'PASS', result)
                self.assertEqual('cold' in phases, fault not in ('disabled', 'skipped', 'missing-warm-run'))
                if fault is None:
                    self.assertEqual(result['cold'], 'PASS')

    def test_warm_requires_both_owned_results_and_no_calculator_launch(self):
        expected = runner.expected_for(runner.scenario('control-execnode'), '/own/package.lgp')
        events = model_journal(expected)
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)

            def verify(journal):
                (profile / 'execution-events.jsonl').write_text(
                    ''.join(json.dumps(event) + '\n' for event in journal), encoding='utf-8')
                return runner.check_execnode_warm(expected, profile, 'node')

            proof = verify(events)
            self.assertEqual(proof['node_id'], 'exec')
            self.assertEqual(proof['import_node_id'], 'new-input')

            initial_result = next(e for e in events if e['operation_id'] == 'exec-1' and e['phase'] == 'node_checkpoint')
            with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_'):
                verify([e for e in events if e is not initial_result])

            for operation, column in [('exec-1', 0), ('exec-2', 1)]:
                with self.subTest(operation=operation):
                    bad = copy.deepcopy(events)
                    result = next(e['result'] for e in bad if e['operation_id'] == operation and e['phase'] == 'node_checkpoint')
                    result['output']['ports'][0]['sample'][0][column]['value'] = '999'
                    with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_'):
                        verify(bad)

            bad = copy.deepcopy(events)
            replacement = next(e for e in bad if e['operation_id'] == 'import-2' and e['phase'] == 'node_checkpoint')
            replacement['result']['node'] = ref('other-import')
            with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_'):
                verify(bad)

            for base in [expected['execnode_stage1'][name] for name in ('base', 'decoy')]:
                bad = copy.deepcopy(events)
                snapshot = next(e for e in bad if e['phase'] == 'node_observation_sample')
                snapshot['outcome']['output']['node_processes']['processes'][1]['caption'] = base['label']
                with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_'):
                    verify(bad)

            with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_'):
                verify(events + [dict(operation_id='base-execute', phase='node_apply_prepared',
                                       request=dict(target=dict(type='transform.calculator'), finish='execute'))])

            # A further Execute can launch a dependency before the read fails.
            # The two successful round receipts cannot clear that attempt.
            with self.assertRaisesRegex(AssertionError, 'WARM_EXECNODE_UNAUDITED_EXECUTE'):
                verify(events + [
                    dict(operation_id='unsettled', phase='node_apply_prepared', request=dict(
                        target=dict(type='control.exec_node', kind='existing', ref=ref('exec')), finish='execute')),
                    dict(operation_id='unsettled', phase='node_phase_prepared', receipt=dict(phase='finish')),
                ])
