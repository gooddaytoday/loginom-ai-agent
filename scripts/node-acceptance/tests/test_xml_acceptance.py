import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


spec = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class XmlAcceptanceTests(unittest.TestCase):
    def export_storage_configs(self, out, *, audit_cleanup=None):
        instance = object.__new__(runner.Runner)
        instance.out = out
        folder = out / 'exports-xml' / 'exports-xml'
        folder.mkdir(parents=True)
        login = {'package_directory': '/test/worker'}
        configs = {}

        def phase(name, command, workdir, **kwargs):
            self.assertEqual(workdir, folder)
            self.assertEqual(command[1].name, 'exports-excel-modes.mjs')
            configs[name] = runner.read(command[-2])
            command[-1].mkdir()
            receipt = {'package_closed': True, 'logged_out': True}
            if name == 'xml-export-after' and audit_cleanup is not None:
                receipt = audit_cleanup
            runner.write(command[-1] / 'result.json', {'cleanup': receipt})

        instance.phase = phase
        before, _ = instance.xml_export_storage(folder, login, out / 'build', 'xml-export-before')
        after, snapshot = instance.xml_export_storage(folder, login, out / 'build', 'xml-export-after')
        prepared = configs['xml-export-before']
        audited = configs['xml-export-after']
        self.assertEqual(prepared['login'], login)
        self.assertEqual(audited['login'], login)
        self.assertNotIn('text_folders', audited)
        self.assertEqual(prepared['text_folders']['children'], ['output'])
        parent = login['package_directory'] + '/' + prepared['text_folders']['parent']
        self.assertEqual(audited['fs_audit'], parent)
        self.assertEqual(before, parent + '/output')
        self.assertEqual(after, before)
        self.assertEqual(snapshot, folder / 'xml-export-after' / 'files.zip')
        return parent

    def test_export_directory_for_spaced_local_output_is_valid_for_both_phases(self):
        with TemporaryDirectory() as temporary:
            out = Path(temporary) / 'xml review'
            parent = self.export_storage_configs(out)
            self.assertRegex(parent, r'\A/test/worker/[A-Za-z0-9_-]{1,100}\Z')
            self.assertTrue((out / 'exports-xml' / 'exports-xml' / 'xml-export-after.json').is_file())

    def test_export_directory_preserves_ordinary_run_name(self):
        with TemporaryDirectory() as temporary:
            parent = self.export_storage_configs(Path(temporary) / 'xml-review')
            self.assertEqual(parent, '/test/worker/xml-review-exports-xml-xml')

    def test_export_directory_keeps_distinct_local_runs_separate(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            outputs = [root / name for name in ('xml review', 'xml-review', 'xml_review',
                                                'long-' + 'a' * 100, 'other/xml review')]
            parents = [self.export_storage_configs(out) for out in outputs]
            for parent in parents:
                self.assertRegex(parent, r'\A/test/worker/[A-Za-z0-9_-]{1,100}\Z')
            self.assertEqual(len(set(parents)), len(outputs))

    def test_export_audit_requires_its_own_cleanup_receipt(self):
        with TemporaryDirectory() as temporary, self.assertRaisesRegex(AssertionError, 'XML_STORAGE_CLEANUP'):
            self.export_storage_configs(Path(temporary) / 'xml review', audit_cleanup={'package_closed': True})

    def test_import_attaches_only_inputs_and_uses_frozen_ordered_port(self):
        case = runner.scenario('imports-xml')
        self.assertEqual(case['input_files'], ['orders.xml', 'schema.xsd'])
        self.assertTrue(runner.should_skip_csv_export(case, {}))
        expected = runner.expected_for(case, '/test/saved.lgp')
        self.assertEqual(expected['package_path'], '/test/saved.lgp')
        output, = expected['outputs']
        self.assertEqual(output['output_port'], 0)
        self.assertTrue(output['ordered'])
        self.assertEqual(output['column_order'], 'exact')
        self.assertEqual([row['Order_Item_Name'] for row in output['rows']], ['А', '', None])

    def test_export_checks_actual_bytes_without_requiring_oracle_serialization(self):
        import subprocess
        case = runner.scenario('exports-xml')
        expected = runner.expected_for(case, '/test/saved.lgp')
        reference = subprocess.check_output(['python3', '-B', case['oracle'], '--reference', 'xml-source'])
        actual = reference.replace(b'\n\t', b'\n  ').replace(b'&#x9;', b'&#9;')
        self.assertNotEqual(reference, actual)
        facts = runner.verify_xml_export_bytes(actual, expected['xml_export'])
        self.assertEqual(facts['bytes'], len(actual))
        self.assertEqual(len(facts['sha256']), 64)
        for substituted in (actual[3:], actual.replace(b'&apos;', b"'"), actual.replace(b'>25<', b'>26<'),
                            actual.replace(b'Details', b'Timing'), actual.replace(b'.000<', b'.000Z<')):
            with self.subTest(substituted=substituted[:60]), self.assertRaises((AssertionError, ValueError)):
                runner.verify_xml_export_bytes(substituted, expected['xml_export'])

    def test_export_rejects_missing_foreign_or_repeated_native_execution(self):
        node = {'node_id': 'xml', 'document_id': 'doc', 'workflow_id': 'flow'}
        execution = {'status': 'completed', 'verified': True, 'owner_verified': True,
                     'execution_id': 'doc:root:1', 'process_record_id': 'xml-1', 'cleanup_complete': True}
        path = '/test/run/output/stage0-xml-source.xml'
        facts = {'bytes': 123, 'sha256': 'a' * 64}
        receipt = {'operation_id': 'apply', 'status': 'SUCCEEDED', 'cleanup_complete': True, 'node': node, 'execution': execution,
                   'output': {'file_artifacts': [{**facts, 'destination': path, 'artifact_id': 'file',
                       'verification_id': 'proof', 'execution_id': execution['execution_id'],
                       'freshness_basis': 'native_absence_check_and_completed_execution'}]}}
        process = {'process_id': '1.1', 'record_id': 'xml-1', 'state': 'completed', 'error': False,
                   'owner': {'verified': True, 'source': 'native_process_model_identity', 'node_id': 'xml'}}
        history = {'outcome': {'output': {'node_processes': {
            'verified': True, 'inventory_complete': True, 'show_completed': True, 'root_id': 'root',
            'node_context': {**node, 'verified': True}, 'processes': [process]}}}}
        phase = {'operation_id': 'apply', 'phase': 'node_phase_completed',
                 'receipt': {'phase': 'execute', 'status': 'verified', 'receipt_id': 'apply:execute',
                             'value': execution}}
        self.assertEqual(runner.verify_xml_export_execution([receipt, receipt], [phase, history, history], path, facts), node)
        extra_file = dict(receipt['output']['file_artifacts'][0], destination='/test/run/copy.xml',
                          artifact_id='second-file', verification_id='second-proof')
        extra = dict(receipt, operation_id='second-write', output={'file_artifacts': [extra_file]})
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_UNEXPECTED_WRITE'):
            runner.verify_xml_export_execution([receipt, extra], [phase, history], path, facts)
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_UNEXPECTED_WRITE'):
            runner.verify_xml_export_execution([receipt], [phase, history], path, facts, later_replies=[extra])
        repeat = dict(extra, output={'file_artifacts': [dict(extra_file, destination=path)]})
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_EXECUTION_RECEIPT'):
            runner.verify_xml_export_execution([receipt, repeat], [phase, history], path, facts)
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_WRITE_AFTER_SAVE'):
            runner.verify_xml_export_execution([receipt], [phase, history], path, facts, later_replies=[repeat])
        self.assertEqual(runner.verify_xml_export_execution(
            [receipt], [phase, history], path, facts, later_replies=[receipt]), node)
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_NATIVE_EXECUTION'):
            runner.verify_xml_export_execution([receipt], [phase], path, facts)
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_FILE_RECEIPT'):
            runner.verify_xml_export_execution([receipt], [phase, history], path, {**facts, 'bytes': 12})
        process['owner']['node_id'] = 'another'
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_NATIVE_EXECUTION'):
            runner.verify_xml_export_execution([receipt], [phase, history], path, facts)
        process['owner']['node_id'] = 'xml'
        history['outcome']['output']['node_processes']['processes'].append(
            {**process, 'record_id': 'xml-2', 'process_id': '2.1', 'state': 'failed', 'error': True})
        with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_NATIVE_EXECUTION'):
            runner.verify_xml_export_execution([receipt], [phase, history], path, facts)

    def test_generation_compares_documents_semantically_and_preserves_group_identity(self):
        case = runner.scenario('integration-datatoxml')
        contract = runner.expected_for(case, '/test/saved.lgp')['xml_table']
        stage = contract['stages'][0]
        generated = stage['documents']
        data = {
            'schema': [{'name': name, 'label': name, 'type': 'string'} for name in ['XML', 'ID']],
            'row_count': len(generated), 'sample_complete': True, 'precision': {'numbers_verified': True},
            'sample': [[{'type': 'string', 'is_null': False, 'value': value} for value in [
                document['xml'].replace('><', '>\n<'), document['id']]] for document in reversed(generated)],
        }
        runner.verify_generated_xml(data, contract['schema'], stage)
        data['sample'][0][1]['value'] = data['sample'][1][1]['value']
        with self.assertRaisesRegex(AssertionError, 'XML_GROUP_IDS'):
            runner.verify_generated_xml(data, contract['schema'], stage)
        data['sample'][0][1]['value'] = generated[-1]['id']
        data['sample'][0][0]['value'] = generated[0]['xml']
        with self.assertRaisesRegex(AssertionError, 'XML_DOCUMENT_CONTENT'):
            runner.verify_generated_xml(data, contract['schema'], stage)

    def test_phase_ports_belong_to_same_completed_execution(self):
        node = {'node_id': 'extract', 'document_id': 'doc', 'workflow_id': 'flow'}
        execution = {'status': 'completed', 'execution_id': 'doc:root:1'}
        ports = [{'port': index, 'port_guid': f'port-{index}', 'execution_id': execution['execution_id'],
                  'fresh': True, 'freshness_basis': 'completed_execution_port_source',
                  'sample_complete': True, 'schema': [], 'sample': [], 'row_count': 0}
                 for index in (0, 1)]
        reports = [{'node': node, 'cleanup_complete': True, 'execution': execution,
                    'status': 'SUCCEEDED', 'output': {'ports': ports}}]
        self.assertEqual(runner.xml_phase_ports(reports, node, execution['execution_id'], [0, 1]), ports)
        reports[0]['output']['ports'] = ports[:1]
        with self.assertRaisesRegex(AssertionError, 'XML_PHASE_PORTS'):
            runner.xml_phase_ports(reports, node, execution['execution_id'], [0, 1])
        reports[0]['output']['ports'] = ports
        ports[1]['execution_id'] = 'doc:other:1'
        with self.assertRaisesRegex(AssertionError, 'XML_PORT_OWNERSHIP'):
            runner.xml_phase_ports(reports, node, execution['execution_id'], [0, 1])
        ports[1]['execution_id'] = execution['execution_id']
        reports[0]['node'] = {**node, 'workflow_id': 'another'}
        with self.assertRaisesRegex(AssertionError, 'XML_PHASE_PORTS'):
            runner.xml_phase_ports(reports, node, execution['execution_id'], [0, 1])

    def test_xsd_proof_follows_file_card_reference_and_both_link_endpoints(self):
        node = {'node_id': 'xml', 'document_id': 'doc', 'workflow_id': 'flow'}
        path = '/test/input/schema.xsd'
        fixture = {'bytes': 17, 'sha256': 'b' * 64}
        prepared = {'phase': 'artifact_delivery_prepared', 'operation_id': 'delivery', 'artifact_id': 'input',
                    'destination': path, **fixture}
        delivered = {'phase': 'artifact_delivery_completed', 'operation_id': 'delivery', 'result': {
            'status': 'SUCCEEDED', 'destination': path, 'upload_operation_id': 'delivery:upload',
            'upload_completion_verified': True, 'cleanup_complete': True, 'verification_id': 'server', **fixture}}
        edge = {'link_id': 'link', 'source_node_id': 'reference', 'target_node_id': 'xml',
                'source_port': 'Output_Connection-0', 'target_port': 'Input_Connection-2'}
        def receipt(key, **output):
            return {'action_key': key, 'status': 'SUCCEEDED', 'cleanup_complete': True,
                    'output': {'document_id': 'doc', 'workflow_id': 'flow', **output}}
        reference = receipt('connection.card', action='add_reference', connection_id='card', provider='xsd',
                            node_id='reference', port='Output_Connection-0')
        reference.update(operation_id='add-reference', action_revision='1', phase='verified',
                         effect_possible=True)
        operation = {key: reference[key] for key in ('operation_id', 'action_key', 'action_revision')}
        parameters = {'action': 'add_reference', 'document_id': 'doc', 'workflow_id': 'flow',
                      'connection_id': 'card'}
        admission = dict(operation, phase='studio_op_admitted', session_id='session', parameters=parameters)
        completion = dict(admission, phase='studio_op_completed', outcome=reference)
        history = [prepared, delivered, admission, completion]
        observations = [
            receipt('connection.xsd', action='read', connection_id='card', settings={'files': [path]},
                    package_saved=False),
            reference,
            receipt('connection.xsd.scenario', action='link_xsd', link=edge, package_saved=False),
        ]
        def verify(events=history, *, target_type='imports.xml'):
            return runner.verify_xml_xsd(observations, events, node, fixture, target_type=target_type)

        proof = verify()
        self.assertEqual(proof['link'], edge)
        for target_type, index in (('imports.xml', 2), ('exports.xml', 3), ('integration.data_to_xml', 0),
                                   ('integration.extract_xml', 0)):
            with self.subTest(target_type=target_type):
                edge['target_port'] = 'Input_Connection-' + str(index)
                self.assertEqual(verify(target_type=target_type)['link'], edge)
                edge['target_port'] = 'Input_Connection-' + str((index + 2) % 4)
                with self.assertRaisesRegex(AssertionError, 'XML_XSD_LINK_PORT'):
                    verify(target_type=target_type)
        edge['target_port'] = 'Input_Connection-2'
        save = {'session_id': 'session', 'phase': 'prepared', 'action_key': 'package.save_checkpoint'}
        self.assertEqual(verify([*history, save]), proof)
        with self.assertRaisesRegex(AssertionError, 'XML_XSD_REFERENCE_SAVE'):
            verify([*history[:-1], save, completion])
        for bad_history in (
                [prepared, delivered, completion],
                [*history[:-1], dict(completion, session_id='foreign')],
                [*history[:-1], dict(completion, outcome=dict(reference, output=dict(reference['output'],
                                                                                   connection_id='foreign')))],
        ):
            with self.subTest(bad_history=bad_history), self.assertRaisesRegex(
                    AssertionError, 'XML_XSD_REFERENCE_RECEIPT'):
                verify(bad_history)
        for observation, code in ((observations[0], 'XML_XSD_CARD_FILES'), (observations[2], 'XML_XSD_LINK')):
            observation['output']['package_saved'] = True
            with self.assertRaisesRegex(AssertionError, code):
                verify()
            observation['output']['package_saved'] = False
        delivered['result']['sha256'] = 'c' * 64
        with self.assertRaisesRegex(AssertionError, 'XML_UPLOAD_LINEAGE'):
            verify()
        delivered['result']['sha256'] = fixture['sha256']
        edge['source_node_id'] = 'foreign'
        with self.assertRaisesRegex(AssertionError, 'XML_XSD_REFERENCE'):
            verify()

    def test_extract_registration_keeps_two_independent_ports_and_fails_closed_without_native_mapping(self):
        case = runner.scenario('integration-extractxml')
        contract = runner.expected_for(case, '/test/saved.lgp')
        self.assertEqual(case['input_files'], ['documents.csv', 'corrected.csv', 'order.xsd'])
        self.assertEqual([o['output_port'] for o in contract['outputs']], [0, 1])
        stage = contract['xml_table']['stages'][0]
        with self.assertRaisesRegex(AssertionError, 'XML_EXTRACT_NATIVE_DIAGNOSTICS_UNCONFIRMED'):
            runner.verify_extracted_xml([], stage, native=None)

    def test_export_rejects_any_extra_file_in_the_run_directory(self):
        from io import BytesIO
        import subprocess
        from zipfile import ZipFile

        case = runner.scenario('exports-xml')
        contract = runner.expected_for(case, '/test/saved.lgp')['xml_export']
        result = subprocess.check_output(['python3', '-B', case['oracle'], '--reference', 'xml-source'])
        for extra in (None, 'run/sidecar.txt', 'run/output/sidecar.txt', 'run/output/nested/', 'elsewhere/result.xml'):
            archive = BytesIO()
            with ZipFile(archive, 'w') as bundle:
                bundle.writestr('run/', '')
                bundle.writestr('run/output/', '')
                bundle.writestr('run/output/' + contract['file']['destination'], result)
                if extra:
                    bundle.writestr(extra, '')
            with self.subTest(extra=extra):
                if extra:
                    with self.assertRaisesRegex(AssertionError, 'XML_EXPORT_DIRECTORY_DIFF'):
                        runner.xml_export_snapshot(archive, '/test/run/output', contract)
                else:
                    self.assertEqual(runner.xml_export_snapshot(archive, '/test/run/output', contract)['bytes'], len(result))
