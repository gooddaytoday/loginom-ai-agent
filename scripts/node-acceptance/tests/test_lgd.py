from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import tempfile
import time
import unittest
from unittest.mock import patch
if __package__:
    from .test_run_check import runner, start_model_phase, write_close_ack
else:
    from test_run_check import runner, start_model_phase, write_close_ack


class LgdTests(unittest.TestCase):
    def test_variable_switch_requires_same_node_fresh_executions_and_both_bound_paths(self):
        def result(file, execution, node='same', variable='SourceFile'):
            return {'status': 'SUCCEEDED', 'cleanup_complete': True, 'node': {'node_id': node},
                    'configuration': {'readback': {'kind': 'lgd_import', 'source': {'source_path': '/own/hash-' + file, 'source_variable': variable}}},
                    'execution': {'status': 'completed', 'execution_id': execution},
                    'output': {'ports': [{'port': 0, 'schema': [], 'sample': [], 'sample_complete': True,
                                          'freshness_basis': 'completed_execution_port_source'}]}}
        switch = {'before': 'a.lgd', 'after': 'b.lgd', 'variable': 'SourceFile'}
        first = result('a.lgd', 'one')
        runner.check_lgd_variable_switch([(1, first), (2, result('b.lgd', 'two'))], switch)
        for second in [result('b.lgd', 'one'), result('b.lgd', 'two', 'foreign'),
                       result('b.lgd', 'two', variable='Other'), result('a.lgd', 'two')]:
            with self.assertRaisesRegex(AssertionError, 'SAME_NODE_MISSING'):
                runner.check_lgd_variable_switch([(1, first), (2, second)], switch)

    def test_export_csv_names_are_routed_once_without_suffix_collisions(self):
        class Captured(Exception): pass
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            stage, workspace, profile = [root / n for n in ['stage', 'workspace', 'profile']]
            for p in [stage, workspace, profile]: p.mkdir()
            instance = object.__new__(runner.Runner)
            instance.out, instance.env, instance.current, instance.options = root, {}, {}, {}
            def phase(phase, command, *args, **kwargs):
                self.assertEqual(phase, 'model')
                prompt = command[-1]
                for name in ['None', 'Lzo', 'Lz4None', 'Lz4Compressed', 'Lz4All']:
                    self.assertEqual(len(re.findall(r'/own/[\w-]+-' + name + r'\.csv', prompt)), 1, name)
                self.assertNotIn('Lz4/own/', prompt)
                raise Captured()
            instance.phase = phase
            with self.assertRaises(Captured):
                instance.model('lgd-export-compression', stage, profile, workspace, '/own/run.lgp', {'package_directory': '/own'}, root / 'build')

    def test_export_cases_require_real_same_node_transitions(self):
        path, first = '/own/final.lgd', '/own/first.lgd'
        def exported(destination, sha, existed=False, binding=None):
            return {'status': 'SUCCEEDED', 'execution': {'status': 'completed'},
                    'configuration': {'readback': {'kind': 'lgd_export', 'node': {'node_id': 'sink'},
                        'destination': destination, 'bindings': binding or {},
                        'destination_check': {'existed': existed, 'decision': 'replace' if existed else None, 'overwrite': 'replace' if existed else 'reject'}}},
                    'output': {'file_artifacts': [{'destination': destination, 'bytes': 397, 'sha256': sha * 64}]}}
        rejected = {'status': 'FAILED', 'cleanup_complete': True, 'node': {'node_id': 'sink'},
                    'error': {'message': 'LGD destination exists; reject policy preserved it'}}
        rounds = [(1, exported(path, 'a')), (2, rejected), (3, exported(path, 'b', True))]
        runner.check_lgd_export_case(rounds, 'overwrite', path, first)
        for mutate in [lambda r: r.pop(1),
                       lambda r: r[-1][1]['configuration']['readback']['node'].update(node_id='other'),
                       lambda r: r[-1][1]['output']['file_artifacts'][0].update(sha256='a' * 64),
                       lambda r: r[-1][1]['configuration']['readback']['destination_check'].update(decision='reject')]:
            changed = json.loads(json.dumps(rounds)); mutate(changed)
            with self.assertRaises(AssertionError): runner.check_lgd_export_case(changed, 'overwrite', path, first)
        binding = {'destination': {'variable': 'LgdPath'}}
        rounds = [(1, exported(first, 'a', binding=binding)), (2, exported(path, 'a', binding=binding))]
        runner.check_lgd_export_case(rounds, 'variable', path, first)
        for mutate in [lambda r: r[-1][1]['configuration']['readback'].update(bindings={}),
                       lambda r: r[-1][1]['configuration']['readback'].update(destination=first),
                       lambda r: r[-1][1]['configuration']['readback']['node'].update(node_id='other')]:
            changed = json.loads(json.dumps(rounds)); mutate(changed)
            with self.assertRaises(AssertionError): runner.check_lgd_export_case(changed, 'variable', path, first)

    def test_overwrite_requires_one_refusal_in_the_replacement_chain(self):
        case = 'lgd-export-overwrite'
        config = runner.scenario(case)
        input_csv = config['data'] / 'typed-update.csv'
        lgd_fixture = runner.scenario('lgd-import-checksum')['data'] / 'checksum-both.lgd'
        for variant, failure in [
            ('expected', None), ('explicit matching path', None),
            ('missing', 'LGD_DEFAULT_REJECT_MISSING'),
            ('late', 'LGD_REPLACE_CHAIN_MISSING'), ('other node', 'LGD_REPLACE_CHAIN_MISSING'),
            ('other operation', 'TEXT_EXPORT_CONFLICT_REJECTED'), ('extra refusal', 'TEXT_EXPORT_CONFLICT_REJECTED'),
            ('other path', 'TEXT_EXPORT_CONFLICT_REJECTED'), ('request mismatch', 'TEXT_EXPORT_CONFLICT_REJECTED'),
            ('native path changed', 'TEXT_EXPORT_CONFLICT_REJECTED'), ('native read after refusal', 'TEXT_EXPORT_CONFLICT_REJECTED'),
            ('missing request', 'TEXT_EXPORT_CONFLICT_REJECTED'), ('missing journal refusal', 'LGD_REJECT_PROOF_MISSING'),
        ]:
            with self.subTest(variant=variant), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                profile = root / case / 'profile'
                pair = root / 'pair'
                pair.mkdir()
                runner.write(pair / 'worker.json', dict(package_directory='/test', loginom=dict(
                    username='test', password='test', url='https://example.test')))
                runner.write(root / 'request.json', dict(pair=str(pair), cold=True))
                runner.write(root / 'results.json', dict(head='a' * 40, tree='b' * 40, started=time.time(),
                    runs=[dict(scenario=case, status='PENDING')]))
                instance = runner.Runner(root)

                def phase(name, command, folder, **kwargs):
                    instance.report['phase'] = name
                    if name == 'setup':
                        (profile / 'config').mkdir(parents=True)
                        runner.write(folder / 'setup.stdout', dict(browser=dict(state='verified')))
                    elif name == 'model':
                        ack_dir = start_model_phase(kwargs)
                        expected = runner.read(folder / 'expected.json')
                        destination = expected['lgd']['destination']
                        lgd = profile / Path(destination).name
                        shutil.copyfile(lgd_fixture, lgd)
                        digest = hashlib.sha256(lgd.read_bytes()).hexdigest()
                        csv_path = re.search(r'/test/[\w-]+\.csv', command[-1])[0]
                        (profile / Path(csv_path).name).write_text(input_csv.read_text().replace(r'\N', '?'))
                        sink = dict(node_id='sink', document_id='doc', workflow_id='flow')
                        other_path = str(Path(destination).with_name('preexisting-other.lgd'))
                        parameters = {}
                        if variant in ('other path', 'request mismatch'):
                            parameters = dict(lgd_export=dict(destination=other_path))
                        elif variant in ('explicit matching path', 'native path changed'):
                            parameters = dict(lgd_export=dict(destination=destination))
                        request = dict(target=dict(kind='existing', type='exports.lgd', ref=sink),
                                       finish='execute', parameters=parameters)

                        def tool(reply, *, tool_name='loginom_dock_node_wait', request=None, failed=False):
                            state = dict(status='error', error=json.dumps(reply)) if failed else dict(
                                status='completed', output=json.dumps(reply))
                            return dict(type='tool_use', sessionID='chat',
                                        part=dict(tool=tool_name, state=dict(state, input=request or {})))

                        def exported(op, existed, sha):
                            return tool(dict(operation_id=op, status='SUCCEEDED', execution=dict(status='completed'),
                                configuration=dict(readback=dict(kind='lgd_export', node=sink, destination=destination,
                                    settings=dict(compression=2, checksum=1), destination_check=dict(existed=existed,
                                        decision='replace' if existed else None, overwrite='replace' if existed else 'reject'))),
                                output=dict(file_artifacts=[dict(destination=destination, bytes=lgd.stat().st_size, sha256=sha)])))

                        def rejected(op):
                            node = dict(sink, node_id='foreign-sink') if variant == 'other node' else sink
                            return tool(dict(operation_id=op, node=node, status='FAILED', cleanup_complete=True,
                                error=dict(message='LGD destination exists; reject policy preserved it')), failed=True)

                        replies = [exported('initial', False, 'a' * 64), exported('replace', True, digest)]
                        if variant != 'missing':
                            replies.insert(2 if variant == 'late' else 1, rejected('reject'))
                            replies.insert(1, tool(dict(state='running', operation_id='reject'),
                                tool_name='loginom_dock_node_apply', request=dict(request, operation_id='reject')))
                        if variant == 'extra refusal':
                            replies.insert(3, rejected('unplanned'))
                        rows = expected['outputs'][0]['rows']
                        replies += [
                            tool(dict(status='SUCCEEDED', cleanup_complete=True, execution=dict(status='completed'),
                                configuration=dict(readback=dict(kind='lgd_import')),
                                output=dict(ports=[dict(port=0, schema=[], sample=[], sample_complete=True,
                                    row_count=len(rows), freshness_basis='completed_execution_port_source')]))),
                            tool({}, tool_name='loginom_dock_node_apply', request=dict(target=dict(kind='new',
                                type='exports.text'), finish='execute', parameters=dict(destination=csv_path,
                                    null_marker='?'))),
                            tool(dict(status='SUCCEEDED', action_key='package.save_checkpoint',
                                output=dict(save_completed=True))),
                        ]
                        (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, replies)))
                        conflicts = [] if variant in ('missing', 'missing journal refusal') else [
                            'unplanned' if variant == 'other operation' else 'reject']
                        if variant == 'extra refusal':
                            conflicts.append('unplanned')
                        at = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

                        def native(path):
                            return dict(phase='lgd_export_native_read', operation_id='reject',
                                configuration=dict(verified=True, stage='lgd_export', values=dict(destination=dict(value=path))))

                        journal = [] if variant == 'missing request' else [
                            dict(phase='node_apply_prepared', operation_id='reject', request=request)]
                        last_path = other_path if variant in ('other path', 'native path changed') else destination
                        if variant == 'explicit matching path':
                            journal.append(native(other_path))
                        if variant == 'native path changed':
                            journal.append(native(destination))
                        if variant != 'native read after refusal':
                            journal.append(native(last_path))
                        journal.extend(dict(phase='node_phase_refused', operation_id=op,
                            receipt=dict(verification='text_export_conflict_rejected', before_node=sink)) for op in conflicts)
                        if variant == 'native read after refusal':
                            journal.append(native(destination))
                        (profile / 'execution-events.jsonl').write_text(
                            '\n'.join(json.dumps(dict(event, recorded_at=at)) for event in journal))
                        runner.write(profile / 'saved-package-cleanup.json', dict(session_id='runtime-fixture',
                            status='SUCCEEDED', package_path=expected['package_path'], package_closed=True, logged_out=True))
                        write_close_ack(ack_dir / 'runtime-close-test.json', dict(session_id='runtime-fixture', closed_ack=True))
                    elif name == 'cold':
                        (folder / 'cold').mkdir()
                        runner.write(folder / 'cold/result.json', dict(status='PASS', settingsReapplied=False,
                            cleanup=dict(package_closed=True, logged_out=True)))

                with patch.object(instance, 'build', return_value=root / 'build'), \
                        patch.object(instance, 'phase', side_effect=phase):
                    instance.run()
                result, = runner.read(root / 'results.json')['runs']
                self.assertEqual((result['status'], result.get('failure_class')),
                                 ('FAIL', failure) if failure else ('PASS', None), result)
                if not failure:
                    self.assertEqual((result['csv'], result['cold']), ('PASS', 'PASS'))

    def test_empty_export_is_a_real_zero_row_lgd_roundtrip(self):
        case = runner.scenario('lgd-export-empty-variant')
        self.assertEqual(case['lgd'], 'edges')
        self.assertTrue(case['lgd_empty_variant'])
        expected = runner.expected_for(case, '/own/empty.lgp')
        self.assertEqual(expected['outputs'][0]['output_node_type'], 'imports.lgd')
        self.assertEqual(expected['outputs'][0]['rows'], [])
        self.assertEqual([c['name'] for c in expected['outputs'][0]['columns']], ['Id', 'Text', 'Amount', 'Occurred', 'Active'])
        self.assertEqual(case['input_files'], ['typed.csv', 'schema.json'])

    def test_checksum_switch_requires_two_fresh_full_reads_on_same_node(self):
        def result(checksum, execution, node='same'):
            return {'status': 'SUCCEEDED', 'cleanup_complete': True, 'node': {'node_id': node},
                    'configuration': {'readback': {'kind': 'lgd_import', 'source': {
                        'source_path': '/own/hash-checksum-both.lgd', 'checksum': checksum}}},
                    'execution': {'status': 'completed', 'execution_id': execution},
                    'output': {'ports': [{'port': 0, 'sample_complete': True, 'schema': [{'name': 'Id', 'type': 'integer'}],
                                          'sample': [{'Id': {'type': 'integer', 'value': 1}}],
                                          'freshness_basis': 'completed_execution_port_source'}]}}
        first, second = result(True, 'one'), result(False, 'two')
        runner.check_lgd_checksum_switch([(1, first), (2, second)], 'checksum-both.lgd')
        for replies in [[(1, second)], [(1, first), (2, result(False, 'one'))],
                        [(1, first), (2, result(False, 'two', 'foreign'))]]:
            with self.assertRaisesRegex(AssertionError, 'SAME_NODE_MISSING'):
                runner.check_lgd_checksum_switch(replies, 'checksum-both.lgd')
        second['output']['ports'][0]['sample'][0]['Id']['value'] = 2
        with self.assertRaisesRegex(AssertionError, 'VALUES_CHANGED'):
            runner.check_lgd_checksum_switch([(1, first), (2, second)], 'checksum-both.lgd')

    def test_source_csv_cannot_substitute_for_a_failed_lgd_roundtrip(self):
        reply = {'status': 'SUCCEEDED', 'cleanup_complete': True,
                 'configuration': {'readback': {'kind': 'lgd_import'}},
                 'execution': {'status': 'completed'}, 'output': {'ports': [{
                     'port': 0, 'schema': [], 'sample': [], 'sample_complete': True,
                     'row_count': 5, 'freshness_basis': 'completed_execution_port_source'}]}}
        runner.check_lgd_import_result([(1, reply)], 5)
        for kind, status, complete in [('text_import', 'SUCCEEDED', True),
                                       ('lgd_import', 'AMBIGUOUS', True),
                                       ('lgd_import', 'SUCCEEDED', False)]:
            changed = json.loads(json.dumps(reply))
            changed['configuration']['readback']['kind'] = kind
            changed['status'] = status
            changed['output']['ports'][0]['sample_complete'] = complete
            with self.assertRaises(AssertionError): runner.check_lgd_import_result([(1, changed)], 5)

    def test_binary_source_is_a_user_path_without_provider_file_parts(self):
        class Captured(Exception): pass
        for name in ['lgd-import', 'lgd-properties', 'lgd-corrupt', 'lgd-import-compression']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                stage, workspace, profile = [root / n for n in ['stage', 'workspace', 'profile']]
                for p in [stage, workspace, profile]: p.mkdir()
                instance = object.__new__(runner.Runner)
                instance.out, instance.env, instance.current, instance.options = root, {}, {}, {}
                case = runner.scenario(name)
                sources = [case['data'] / name for name in case['input_files']]
                def phase(phase, command, *args, **kwargs):
                    self.assertEqual(phase, 'model')
                    self.assertNotIn('--file', command)
                    for source in sources:
                        self.assertIn(str(workspace / source.name), command[-1])
                        self.assertEqual((workspace / source.name).read_bytes(), source.read_bytes())
                    self.assertNotIn(str(case['oracle']), command[-1])
                    raise Captured()
                instance.phase = phase
                with self.assertRaises(Captured):
                    instance.model(name, stage, profile, workspace, '/own/run.lgp', {'package_directory': '/own'}, root / 'build')

    def test_corrupt_requires_native_refusal_and_confirmed_main_cleanup(self):
        for clean, settled in [(True, True), (False, True), (True, False)]:
            with self.subTest(clean=clean, settled=settled), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                stage, workspace, profile = [root / n for n in ['stage', 'workspace', 'profile']]
                for p in [stage, workspace, profile]: p.mkdir()
                instance = object.__new__(runner.Runner)
                instance.out, instance.env, instance.current, instance.options = root, {}, {}, {}
                failure = {'status': 'FAILED' if settled else 'AMBIGUOUS', 'cleanup_complete': settled,
                           'execution': {'status': 'not_requested'}, 'output': {'ports': []},
                           'error': {'message': 'Контрольная сумма блока не совпадает'}}
                def phase(name, command, folder, **kwargs):
                    ack_dir = start_model_phase(kwargs)
                    events = [{'type': 'tool_use', 'sessionID': 'session', 'part': {'tool': 'loginom_dock_node_apply', 'state': {
                        'status': 'completed', 'input': {'target': {'type': 'imports.lgd'}}, 'output': json.dumps({'state': 'running'})}}},
                        {'type': 'tool_use', 'sessionID': 'session', 'part': {'tool': 'loginom_dock_node_wait', 'state': {
                            'status': 'error', 'error': json.dumps(failure)}}},
                        {'type': 'tool_use', 'sessionID': 'session', 'part': {'state': {'status': 'completed', 'output': json.dumps({
                            'status': 'SUCCEEDED', 'action_key': 'package.save_checkpoint', 'output': {'save_completed': True}})}}},
                        {'type': 'text', 'sessionID': 'session', 'part': {'text': failure['error']['message']}}]
                    (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
                    runner.write(profile / 'saved-package-cleanup.json', dict(session_id='runtime-fixture', status='SUCCEEDED',
                        package_path='/own/run.lgp', package_closed=clean, logged_out=clean))
                    write_close_ack(ack_dir / 'runtime-close-test.json', {'session_id': 'runtime-fixture', 'closed_ack': True})
                instance.phase = phase
                call = lambda: instance.model('lgd-corrupt', stage, profile, workspace, '/own/run.lgp', {'package_directory': '/own'}, root / 'build')
                if clean and settled:
                    call()
                    self.assertEqual(instance.current['cleanup'], 'main PASS')
                else:
                    with self.assertRaises(AssertionError): call()
