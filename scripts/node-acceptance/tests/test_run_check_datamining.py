import copy
import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

spec = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def execution_proof(document, group):
    return dict(status='completed', execution_id=f'{document}:process-root:{group}', verified=True,
                owner_verified=True, group_id=group, process_id=group + '.1', process_record_id='record-' + group)


def native_table(index, execution_id, schema, rows):
    return dict(port=index, port_guid=f'port-{index}', fresh=True, execution_id=execution_id,
                freshness_basis='completed_execution_port_source', precision={'numbers_verified': True},
                sample_complete=True, sample_rows=len(rows), row_count=len(rows), schema=schema,
                sample=[[dict(type=c['type'], is_null=False, value=str(row[c['name']]) if c['type'] == 'integer'
                              else row[c['name']]) for c in schema] for row in rows])


def regression_summary(execution_id, train_samples, row_count):
    inventory = []
    fields = [('TotalSamples', row_count), ('TotalSelectedSamples', row_count), ('TrainSamples', train_samples),
              ('TrainRMSError', 0.0), ('TrainAvgError', 0.0), ('TrainAvgRelError', 0.0), ('GTest_X', 0.0),
              ('GTestDF_X', 1), ('GTestPValue_X', 0.0), ('MutualInf_X', 0.0)]
    for index, (name, value) in enumerate(fields):
        kind = 'integer' if type(value) is int else 'real'
        inventory.append(dict(name=name, label=name, id=index, index=index, type=kind, cell=dict(
            type=kind, is_null=False, value=str(value) if kind == 'integer' else value,
            precision='exact_integer' if kind == 'integer' else '17_significant_digits')))
    size = len(inventory)
    return dict(port=0, port_guid='summary-0', execution_id=execution_id, fresh=True, kind='variables',
                source='execution', native_source='VariablesForm', read_id='summary', complete=True, count=size,
                completeness=dict(loaded=True, count=size, store_count=size, unique_ids=size), variables=inventory)


class NativeJournal:
    def __init__(self):
        self.events = []
        self.node = dict(node_id='network', document_id='warm', workflow_id='warm-flow')

    def add(self, operation_id, phase, **fields):
        self.events.append(dict(operation_id=operation_id, phase=phase, **fields))

    def phase(self, token, name, **value):
        self.add(token, 'node_phase_completed', receipt=dict(phase=name, status='verified',
                 receipt_id=f'{token}:{name}', value=dict(value, verified=True, cleanup_complete=True)))

    def checkpoint(self, token, node, readback, **fields):
        self.add(token, 'node_checkpoint', result=dict(operation_id=token, status='SUCCEEDED', cleanup_complete=True,
                 node=node, configuration=dict(status='applied', readback=readback), **fields))

    def import_csv(self, token, guid, path, fixture, encoding='UTF-8 (65001)'):
        node = dict(self.node, node_id=guid)
        self.add(token, 'node_apply_prepared', request={'target': {'type': 'imports.text'}})
        self.phase(token, 'target', node=node)
        self.phase(token, 'source', source=dict(destination=path, bytes=fixture['bytes'], sha256=fixture['sha256']))
        self.phase(token, 'finish', settings_applied=True)
        self.checkpoint(token, node, dict(kind='text_import', node=node, values_are='observed_ui_values',
                                        source=dict(source_path=path, encoding=encoding)))
        return node

    def execute(self, token, kind, execution, source, settings, output, train=None):
        self.add(token, 'node_apply_prepared', request={'target': {'type': kind}})
        self.phase(token, 'target', node=self.node)
        self.add(token, 'node_target_checkpoint', target_state=dict(completed=True, final_graph={
            'nodes': [dict(type='imports.text', ref=source)],
            'links': [dict(source=source['node_id'], target=self.node['node_id'], input=0, output=0)],
        }))
        actions = []
        finish = dict(execution_started=True, execution_id=execution['execution_id'])
        readback = dict(settings, node=self.node, values_are='observed_ui_values', training={'status': 'not_requested'})
        if train is not None:
            self.add(token, 'node_observation_completed', outcome={'output': {'node_training_read': True,
                     'ui': {'elements': [dict(label='Обучить узел', tid='mn;train', ref='menu', allowed_actions=['click'])]}}})
            actions.append(dict(verb='click', ref='menu'))
            finish['training'] = readback['training'] = dict(status='trained', node=self.node, execution_id=train,
                                                            source=[dict(node=source, output=0, input=0)])
        actions.append(dict(verb='execute_graph_node'))
        for i, action in enumerate(actions):
            step = f'{token}:n{i}'
            self.add(token, 'node_step_prepared', internal_operation_id=step, action=action)
            self.add(token, 'node_step_completed', internal_operation_id=step, outcome=dict(
                     status='SUCCEEDED', operation_id=step, cleanup_complete=True, output={'gesture_applied': True}))
        self.phase(token, 'finish', **finish)
        self.phase(token, 'execute', **{k: v for k, v in execution.items() if k != 'verified'})
        self.phase(token, 'read', execution_id=execution['execution_id'], **output)
        self.checkpoint(token, self.node, readback, execution=execution)

    def save(self, path, token='save', phase='completed', action='package.save_checkpoint'):
        identity = dict(operation_id=token, action_key=action, action_revision='2')
        journal_fields = dict(identity, session_id='warm-session',
                              parameters=dict(path=path, conflict_policy='fail'), checkpoint={'path': path})
        output = dict(reopened=action == 'package.save_as' and phase != 'reconciled',
                      package_ref=dict(kind='package', path=path, active_identity=path))
        if action == 'package.save_checkpoint':
            output.update(save_completed=True, workflow_preserved=True)
        trace = []
        if phase == 'reconciled':
            trace.append(dict(event='postcondition_verified', proof='save_receipt_and_unmodified_native_package',
                              package_path=path, reopened=output['reopened']))
        self.events.append(dict(journal_fields, phase='prepared'))
        if phase != 'completed':
            self.events.append(dict(journal_fields, phase='completed', outcome=dict(identity,
                status='AMBIGUOUS', phase='unverified', effect_possible=True, output={})))
        self.events.append(dict(journal_fields, phase=phase, outcome=dict(identity,
            status='SUCCEEDED', phase='verified', effect_possible=True, cleanup_complete=True,
            output=output, trace=trace)))


class DataminingTests(unittest.TestCase):
    def test_scenarios_register_only_frozen_task_and_inputs(self):
        for suffix, inputs in {
            'clope': ['transactions.csv'],
            'emclust': ['points.csv', 'holdout.csv', 'replace.csv'],
            'sonn': ['points.csv', 'holdout.csv', 'replace.csv'],
            'neuralnetclass': ['binary/train.csv', 'binary/holdout.csv', 'binary/replace.csv'],
            'neuralnetreg': ['train.csv', 'holdout.csv', 'replace.csv'],
        }.items():
            with self.subTest(suffix=suffix):
                case = runner.scenario('datamining-' + suffix)
                self.assertEqual(case['input_files'], inputs)
                self.assertEqual(case['prompt'], case['source'] / 'task.md')
                self.assertTrue(all((case['data'] / name).is_file() for name in inputs))
                self.assertTrue(runner.should_skip_csv_export(case, {}))
                expected = runner.expected_for(case, '/test/saved.lgp')
                self.assertEqual(expected['package_path'], '/test/saved.lgp')
                self.assertEqual(expected['outputs'], [])
                self.assertEqual(expected['datamining'], suffix)

    def test_tables_require_two_full_distinct_ports_from_the_same_execution(self):
        def port(index):
            return dict(port=index, port_guid=f'port-{index}', fresh=True, execution_id='execute',
                        freshness_basis='completed_execution_port_source', row_count=1, sample_rows=1,
                        sample_complete=True, precision={'numbers_verified': True},
                        schema=[dict(name='Cluster', label='Номер кластера', type='integer')],
                        sample=[[dict(type='integer', is_null=False, value='0')]])

        output = dict(ports=[port(0), port(1)])
        self.assertEqual(runner.datamining_read_ports('clope', output, 'execute')[0][0]['rows'], [{'Cluster': 0}])
        for changes in (dict(execution_id='foreign'), dict(port_guid='port-0'),
                        dict(sample_complete=False), dict(row_count=2)):
            polluted = copy.deepcopy(output)
            polluted['ports'][1].update(changes)
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING'):
                runner.datamining_read_ports('clope', polluted, 'execute')
        with self.assertRaisesRegex(ValueError, 'DATAMINING'):
            runner.datamining_read_ports('clope', dict(ports=[port(0)]), 'execute')

    def test_em_checks_assignments_against_the_same_center_permutation(self):
        case = runner.scenario('datamining-emclust')
        reference = runner.read(case['source'] / 'expected.json')
        wanted = reference['holdout_saved_model']
        centers = [dict(Cluster=5 - label, X=x, Y=y) for label, x, y in wanted['model_centers']]
        rows = [dict(Cluster=5 - label, Probability=p, RowID=row, X=x, Y=y)
                for row, x, y, label, p in wanted['assignments']]
        tables = [dict(columns=runner.datamining_schema(case, reference, i), rows=r)
                  for i, r in enumerate([rows, centers])]
        runner.datamining_em_round(reference, 'holdout_saved_model', tables)
        for changes in (dict(Cluster=4), dict(Probability=1.000000001), dict(RowID=102)):
            polluted = copy.deepcopy(tables)
            polluted[0]['rows'][0].update(changes)
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING'):
                runner.datamining_em_round(reference, 'holdout_saved_model', polluted)

    def test_apply_refuses_a_second_train_even_with_matching_output_execution(self):
        node = dict(node_id='trained-node', document_id='document', workflow_id='flow')
        source = dict(node_id='holdout-import', document_id='document', workflow_id='flow')
        runner.datamining_training(node, source, 'apply', 'execute', {}, {'status': 'not_requested'}, set())
        train = dict(status='trained', node=node, source=[dict(node=source, output=0, input=0)],
                     execution_id='secret-retrain')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_HIDDEN_TRAIN'):
            runner.datamining_training(node, source, 'apply', 'execute', {'training': train},
                                       {'status': 'not_requested'}, set())

    def test_clope_oracle_uses_the_same_renumbering_across_the_two_ports(self):
        case = runner.scenario('datamining-clope')
        reference = runner.read(case['source'] / 'expected.json')
        tables = [
            dict(columns=[dict(c, label=c.get('label', c['name'])) for c in port['columns']],
                 rows=[dict(row, Cluster=row['Cluster'] + 10) for row in reversed(port['rows'])])
            for port in reference['outputs']
        ]
        rounds = {'initial': dict(tables=tables)}
        runner.datamining_values(case, rounds)
        tables[1]['rows'][0]['N'] += 1
        with self.assertRaisesRegex(ValueError, 'N/W/S'):
            runner.datamining_values(case, rounds)

    def test_regression_rejects_holdout_refit_and_rmse_with_complete_values(self):
        case = runner.scenario('datamining-neuralnetreg')
        reference = runner.read(case['source'] / 'expected.json')
        rounds = {}
        for phase, output in {**reference['checkpoints'], 'replacement': reference['outputs'][0]}.items():
            rounds[phase] = dict(tables=[dict(columns=runner.datamining_schema(case, reference, 0),
                                              rows=copy.deepcopy(output['rows']))],
                                 summary={'TrainSamples': len(reference['checkpoints']['initial_train']['rows'])})
        runner.datamining_values(case, rounds)
        polluted = copy.deepcopy(rounds)
        polluted['holdout']['summary']['TrainSamples'] = len(reference['checkpoints']['holdout']['rows'])
        with self.assertRaisesRegex(ValueError, 'DATAMINING_TRAIN_SAMPLES'):
            runner.datamining_values(case, polluted)
        for row in rounds['replacement']['tables'][0]['rows']:
            row['Y_predicted'] += 0.005
        with self.assertRaisesRegex(ValueError, 'RMSE'):
            runner.datamining_values(case, rounds)

    def test_regression_reopens_with_full_receipts_and_without_model_id(self):
        case = runner.scenario('datamining-neuralnetreg')
        frozen = runner.read(case['source'] / 'expected.json')
        manifest = runner.read(case['source'].parent / 'fixtures/manifest.json')['files']
        package = '/test/model.lgp'
        journal = NativeJournal()
        schema = runner.datamining_schema(case, frozen, 0)
        phases = [('initial_train', 'train.csv'), ('holdout', 'holdout.csv'), ('replacement', 'replace.csv')]
        for group, (phase, filename) in enumerate(phases, start=1):
            fit = phase != 'holdout'
            settings = dict(runner.datamining_settings('neuralnetreg', frozen), mode='manual' if fit else 'apply')
            fixture = manifest[filename]
            source_node = journal.import_csv('import-' + phase, 'fit-input' if fit else 'holdout-input',
                                             '/test/' + filename, fixture)
            execution = execution_proof('warm', str(group))
            execution_id = execution['execution_id']
            rows = frozen['checkpoints'].get(phase, frozen['outputs'][0])['rows']
            output = dict(ports=[native_table(0, execution_id, schema, rows)],
                          variable_ports=[regression_summary(execution_id, 41, len(rows))])
            journal.execute(phase, 'datamining.neural_net_reg', execution, source_node, settings, output,
                            train=f'warm:process-root:{group + 10}' if fit else None)
        journal.save(package)
        rounds = runner.datamining_warm(case, journal.events, package)
        node, source = (rounds['replacement'][k] for k in ('node', 'source'))
        execution = execution_proof('cold', '1')
        reopened = dict(document_id='cold', workflow_id='cold-flow')
        rows = frozen['outputs'][0]['rows']
        actual = dict(package_ref=dict(path=package, persisted=True), node=dict(node, **reopened),
                      source=dict(source, node=dict(source['node'], **reopened)), execution=execution,
                      execute_count=1, output=dict(ports=[native_table(0, execution['execution_id'], schema, rows)],
                          variable_ports=[regression_summary(execution['execution_id'], 41, len(rows))]))
        runner.datamining_cold('neuralnetreg', rounds, actual, package)
        actual['output']['variable_ports'][0]['variables'][2]['cell']['value'] = '4'
        with self.assertRaisesRegex(ValueError, 'DATAMINING_TRAIN_SAMPLES'):
            runner.datamining_cold('neuralnetreg', rounds, actual, package)

    def test_classifier_cannot_substitute_reported_identity_for_native_reads(self):
        case = runner.scenario('datamining-neuralnetclass')
        frozen = runner.read(case['source'] / 'expected.json')
        manifest = runner.read(case['source'].parent / 'fixtures/manifest.json')['files']
        package = '/test/model.lgp'
        execution = execution_proof('warm', '2')
        train = execution_proof('warm', '1')['execution_id']
        for model in (None, train, execution['process_id'], execution['process_record_id'],
                      'warm', 'warm-flow', 'network', package, 'claimed-model'):
            with self.subTest(model=model), self.assertRaisesRegex(ValueError, 'DATAMINING_NATIVE_MODEL_ID_UNAVAILABLE'):
                journal = NativeJournal()
                file = 'binary/train.csv'
                source = journal.import_csv('import', 'training-input', '/test/' + file, manifest[file])
                settings = runner.datamining_settings('neuralnetclass', frozen)
                if model is not None:
                    settings.update(model_id=model, model_id_before_apply=model, model_identity_verified=True)
                journal.execute('train', 'datamining.neural_net_class', execution, source, settings, {}, train=train)
                runner.datamining_warm(case, journal.events, package)

    def test_sonn_checks_geometric_readback_and_reopened_weights(self):
        import math

        case = runner.scenario('datamining-sonn')
        frozen = runner.read(case['source'] / 'expected.json')
        manifest = {f['path'].split('/')[-1]: f for f in
                    runner.read(case['source'].parent / 'fixtures/manifest.json')['files']}
        initial = [(0, 0), (20, 0), (0, 20)]
        replacement = [(x + 100, y - 30) for x, y in initial]

        def ports(filename, weights, execution_id):
            partition = []
            for row, x, y in frozen['inputs'][filename]['rows']:
                distances = [math.hypot(x - wx, y - wy) for wx, wy in weights]
                index = distances.index(min(distances))
                partition.append(dict(Cluster=index, Node=index, Distance=distances[index], RowID=row, X=x, Y=y))
            coordinates = [dict(Node=i, Cluster=i, X=x, Y=y) for i, (x, y) in enumerate(weights)]
            return [native_table(i, execution_id, runner.datamining_schema(case, frozen, i), rows)
                    for i, rows in enumerate([partition, coordinates])]

        journal = NativeJournal()
        phases = [('initial', 'points.csv', initial), ('repeat', 'points.csv', initial),
                  ('holdout', 'holdout.csv', initial), ('replacement', 'replace.csv', replacement),
                  ('final_holdout', 'holdout.csv', replacement)]
        package = '/test/model.lgp'
        sources = {}
        for group, (phase, filename, weights) in enumerate(phases, start=1):
            if filename not in sources:
                sources[filename] = journal.import_csv('import-' + phase,
                    'holdout-input' if filename == 'holdout.csv' else 'fit-input', '/test/' + filename, manifest[filename])
            execution = execution_proof('warm', str(group))
            sonn_mode = 'apply' if filename == 'holdout.csv' else 'kohonen'
            sonn_readback = dict(mode=sonn_mode, topology='1d', features=frozen['settings']['used_fields'],
                                 size_x=frozen['settings']['size_x'], seed=frozen['settings']['seed'],
                                 normalization=frozen['settings']['normalization'])
            journal.execute(phase, 'datamining.sonn', execution, sources[filename], sonn_readback,
                            dict(ports=ports(filename, weights, execution['execution_id'])),
                            train=f'warm:process-root:{group + 10}' if filename != 'holdout.csv' else None)
        journal.save(package)

        rounds = runner.datamining_warm(case, journal.events, package)
        execution = execution_proof('cold', '1')
        reopened = dict(document_id='cold', workflow_id='cold-flow')
        source = rounds['final_holdout']['source']
        actual = dict(package_ref=dict(path=package, persisted=True), node=dict(journal.node, **reopened),
                      source=dict(source, node=dict(source['node'], **reopened), encoding='UTF-8 (65001)'),
                      execution=execution, execute_count=1,
                      output=dict(ports=ports('holdout.csv', replacement, execution['execution_id'])))
        runner.datamining_cold('sonn', rounds, actual, package)
        for file, weights in [('holdout.csv', initial), ('replace.csv', replacement)]:
            with self.subTest(file=file), self.assertRaisesRegex(ValueError, 'reopened_holdout'):
                runner.datamining_cold('sonn', rounds,
                    dict(actual, output=dict(ports=ports(file, weights, execution['execution_id']))), package)
        actual['source']['encoding'] = 'Кириллическая (1251)'
        with self.assertRaisesRegex(ValueError, 'DATAMINING_IMPORT_ENCODING'):
            runner.datamining_cold('sonn', rounds, actual, package)
        events = copy.deepcopy(journal.events)
        for event in events:
            if event['operation_id'] == 'import-holdout' and event.get('receipt', {}).get('phase') == 'source':
                event['receipt']['value']['source']['sha256'] = manifest['replace.csv']['sha256']
        with self.assertRaisesRegex(ValueError, 'DATAMINING_PHASE_SOURCE'):
            runner.datamining_warm(case, events, package)

    def test_warm_checks_observed_encoding_even_for_ascii_input(self):
        for kind in ('sonn', 'neuralnetclass'):
            case = runner.scenario('datamining-' + kind)
            for encoding, reason in [('UTF-8 (65001)', 'MISSING_ROUNDS'), ('Кириллическая (1251)', 'IMPORT_ENCODING'),
                                     (None, 'IMPORT_ENCODING')]:
                journal = NativeJournal()
                journal.import_csv('import', 'input', '/test/input.csv', dict(bytes=42, sha256='fixture'), encoding)
                with self.subTest(kind=kind, encoding=encoding), self.assertRaisesRegex(ValueError, 'DATAMINING_' + reason):
                    runner.datamining_warm(case, journal.events, '/test/model.lgp')

    def test_sonn_resolves_only_frozen_input_paths_from_list_manifest(self):
        case = runner.scenario('datamining-sonn')
        frozen = runner.read(case['source'].parent / 'fixtures/manifest.json')
        points = next(f for f in frozen['files'] if f['path'] == '../acceptance/data/points.csv')
        foreign = dict(points, path='../foreign/points.csv')
        others = [f for f in frozen['files'] if f != points]
        with self.assertRaisesRegex(ValueError, 'DATAMINING_MISSING_ROUNDS'):
            runner.datamining_warm(case, [], '/test/model.lgp')
        with TemporaryDirectory() as work:
            root = Path(work)
            (root / 'fixtures').mkdir()
            (root / 'acceptance').mkdir()
            (root / 'acceptance/expected.json').write_bytes((case['source'] / 'expected.json').read_bytes())
            for files in ([foreign, *others], [points, points, *others]):
                runner.write(root / 'fixtures/manifest.json', dict(frozen, files=files))
                with self.subTest(files=len(files)), self.assertRaisesRegex(ValueError, 'DATAMINING_FIXTURE_MANIFEST'):
                    runner.datamining_warm(dict(case, source=root / 'acceptance'), [], '/test/model.lgp')

    def test_sonn_accepts_the_original_save_after_reads_when_its_receipt_is_recovered(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        journal = NativeJournal()
        journal.add('final-read', 'node_checkpoint')
        journal.save(path, phase='receipt_recovered')
        runner.datamining_save(case, journal.events, path, 0)
        journal.events.append(dict(journal.events[-1], phase='reconciled'))
        runner.datamining_save(case, journal.events, path, 0)

    def test_sonn_accepts_reconciled_save_as_with_observed_saved_package_still_open(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        journal = NativeJournal()
        journal.add('final-read', 'node_checkpoint')
        journal.save(path, phase='reconciled', action='package.save_as')
        runner.datamining_save(case, journal.events, path, 0)

    def test_sonn_rejects_saving_before_readback_or_saving_twice(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        journal = NativeJournal()
        journal.save('/test/other.lgp', token='early', phase='receipt_recovered', action='package.save_as')
        recovered = journal.events.pop()
        journal.add('final-read', 'node_checkpoint')
        journal.events.append(recovered)
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
            runner.datamining_save(case, journal.events, '/test/other.lgp', 2)
        journal.save(path)
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
            runner.datamining_save(case, journal.events, path, 2)

    def test_sonn_rejects_an_unconfirmed_or_foreign_save_receipt(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        journal = NativeJournal()
        journal.add('final-read', 'node_checkpoint')
        journal.save(path, phase='receipt_recovered')
        receipt = journal.events[-1]
        for changes in (dict(operation_id='foreign'), dict(action_key='package.save_as'),
                        dict(action_revision='1'), dict(cleanup_complete=False), dict(output={})):
            foreign = dict(receipt, outcome=dict(receipt['outcome'], **changes))
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
                runner.datamining_save(case, [*journal.events[:-1], foreign], path, 0)
        for evidence in (journal.events[:-1], [journal.events[0], receipt],
                         [*journal.events[:-1], dict(receipt, session_id='other-session')]):
            with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
                runner.datamining_save(case, evidence, path, 0)

    def clope_journal(self):
        case = runner.scenario('datamining-clope')
        journal = NativeJournal()
        node = journal.node
        manifest = runner.read(case['source'].parent / 'fixtures/manifest.json')['files']['transactions.csv']
        package, path = '/test/model.lgp', '/test/transactions.csv'
        source = journal.import_csv('import', 'input', path, manifest)

        def ports(execution_id):
            frozen = runner.read(case['source'] / 'expected.json')
            return [native_table(i, execution_id, [dict(c, label=c.get('label', c['name'])) for c in table['columns']],
                                 table['rows']) for i, table in enumerate(frozen['outputs'])]

        for token, status, request, finish_state in (
            ('preview', 'discarded', dict(finish='close', parameters={'preview_only': True}),
             dict(mode='close', draft_discarded=True, execution_started=False)),
            ('read', 'not_requested', dict(mode='read_existing_output', finish='execute'),
             dict(mode='execute', execution_started=False)),
        ):
            journal.add(token, 'node_apply_prepared', request=dict(target={'type': 'imports.text'}, **request))
            journal.phase(token, 'target', node=source)
            journal.phase(token, 'source', source=dict(destination='/test/foreign.csv', bytes=manifest['bytes'],
                                                       sha256='foreign'))
            journal.phase(token, 'finish', settings_applied=False, **finish_state)
            journal.add(token, 'node_checkpoint', result=dict(operation_id=token, status='SUCCEEDED',
                        cleanup_complete=True, node=source, configuration={'status': status}))
        execution = execution_proof('warm', '2')
        journal.execute('target', 'datamining.clope', execution, source,
                        dict(transaction_field='Transaction', item_field='Item', repulsion=2.6),
                        dict(ports=ports(execution['execution_id'])), train='warm:process-root:1')
        cold_execution = execution_proof('cold', '2')
        cold_owner = dict(document_id='cold', workflow_id='cold-flow')
        actual = dict(node=dict(node, **cold_owner), package_ref=dict(path=package, persisted=True),
                      execute_count=1, execution=cold_execution,
                      source=dict(node=dict(source, **cold_owner), path=path, sha256=manifest['sha256'],
                                  bytes=manifest['bytes']),
                      output={'ports': ports(cold_execution['execution_id'])})
        return case, journal, package, actual

    def clope_edit(self, journal, repulsion, finish='done'):
        node = journal.node
        token = 'edit-settings'
        settings = dict(transaction_field='Transaction', item_field='Item', repulsion=repulsion)
        start = len(journal.events)
        journal.add(token, 'node_apply_prepared', request=dict(target=dict(type='datamining.clope', kind='existing',
                    ref=node), operation_id=token, finish=finish, mappings=[], parameters={'settings': settings}))
        journal.phase(token, 'target', node=node, target=dict(created=False, effects=[]))
        applied = finish == 'done'
        journal.phase(token, 'finish', mode=finish, settings_applied=applied, execution_started=False,
                      execution_id=None, **({} if applied else {'draft_discarded': True}))
        journal.add(token, 'node_checkpoint', result=dict(operation_id=token, status='SUCCEEDED',
                    cleanup_complete=True, node=node, execution=dict(status='not_requested', execution_id=None),
                    checkpoint_kind='local_node_checkpoint' if applied else 'local_node_cancellation',
                    configuration=(dict(status='applied', readback=dict(settings, node=node,
                                   values_are='observed_ui_values')) if applied else dict(status='discarded'))))
        for event in journal.events[start:]:
            event.update(session_id='warm-session', action_key='node.apply', action_revision='1.0.0',
                         signature='edit-settings-signature')

    def test_clope_can_discard_a_draft_after_the_only_save(self):
        case, journal, package, actual = self.clope_journal()
        journal.save(package)
        self.clope_edit(journal, 2.7, finish='close')
        rounds = runner.datamining_warm(case, journal.events, package)
        runner.datamining_cold('clope', rounds, actual, package)

    def test_clope_rejects_a_second_save_after_discarding_the_draft(self):
        for phase in ('completed', 'receipt_recovered'):
            with self.subTest(phase=phase):
                case, journal, package, _ = self.clope_journal()
                journal.save(package, phase=phase)
                self.clope_edit(journal, 2.7, finish='close')
                journal.save(package, token='extra-save')
                with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
                    runner.datamining_warm(case, journal.events, package)

    def test_clope_requires_a_verified_close_from_the_same_operation(self):
        case, journal, package, _ = self.clope_journal()
        journal.save(package)
        self.clope_edit(journal, 2.7, finish='close')
        prepared, target, finish, checkpoint = journal.events[-4:]
        for changes in (dict(session_id='foreign'), dict(signature='foreign'), dict(operation_id='foreign')):
            evidence = [*journal.events[:-2], dict(finish, **changes), checkpoint]
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING_CANCEL_RECEIPT'):
                runner.datamining_warm(case, evidence, package)

        for changes in (dict(draft_discarded=False), dict(settings_applied=True),
                        dict(execution_started=True), dict(mode='done')):
            changed = copy.deepcopy(journal.events)
            changed[-2]['receipt']['value'].update(changes)
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING_CANCEL_RECEIPT'):
                runner.datamining_warm(case, changed, package)

        for events in ([prepared, target, checkpoint], [prepared, target, checkpoint, finish]):
            with self.assertRaisesRegex(ValueError, 'DATAMINING_CANCEL_RECEIPT'):
                runner.datamining_warm(case, [*journal.events[:-4], *events], package)

    def test_clope_does_not_treat_done_after_save_as_a_cancellation(self):
        for repulsion, reason in [(2.6, 'SAVE_ORDER_OR_REPEAT'), (2.7, 'SETTINGS_READBACK')]:
            with self.subTest(repulsion=repulsion):
                case, journal, package, _ = self.clope_journal()
                journal.save(package)
                self.clope_edit(journal, repulsion)
                with self.assertRaisesRegex(ValueError, 'DATAMINING_' + reason):
                    runner.datamining_warm(case, journal.events, package)

    def test_clope_refuses_a_later_done_with_changed_repulsion_even_when_reopened_outputs_match(self):
        case, journal, package, actual = self.clope_journal()
        self.clope_edit(journal, 2.7)
        journal.save(package)
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SETTINGS_READBACK'):
            rounds = runner.datamining_warm(case, journal.events, package)
            runner.datamining_cold('clope', rounds, actual, package)

    def test_clope_accepts_discarded_settings_and_native_confirmation_of_unchanged_settings(self):
        for finish, repulsion in [('close', 2.7), ('close', 2.6), ('done', 2.6)]:
            with self.subTest(finish=finish, repulsion=repulsion):
                case, journal, package, actual = self.clope_journal()
                self.clope_edit(journal, repulsion, finish)
                journal.save(package)
                rounds = runner.datamining_warm(case, journal.events, package)
                runner.datamining_cold('clope', rounds, actual, package)

    def test_clope_requires_owned_observed_readback_after_committing_settings(self):
        case, journal, package, _ = self.clope_journal()
        self.clope_edit(journal, 2.6)
        config = journal.events[-1]['result']['configuration']
        journal.save(package)
        native = config['readback']
        for readback in ({}, dict(native, values_are='requested_values'),
                         dict(native, node=dict(journal.node, workflow_id='foreign')),
                         dict(native, item_field='Transaction')):
            with self.subTest(readback=readback), self.assertRaisesRegex(ValueError, 'DATAMINING_SETTINGS_READBACK'):
                config['readback'] = readback
                runner.datamining_warm(case, journal.events, package)

    def test_clope_can_read_both_ports_again_from_the_existing_execution(self):
        case, journal, package, actual = self.clope_journal()
        token = 'inspect-outputs'
        original = [e for e in journal.events if e['operation_id'] == 'target']
        execution = execution_proof('warm', '2')
        journal.add(token, 'node_apply_prepared', request=dict(target=dict(type='datamining.clope', kind='existing',
                    ref=journal.node), mode='read_existing_output', finish='execute',
                    parameters={'execution_policy': 'existing'}))
        journal.phase(token, 'target', node=journal.node)
        graph = next(e['target_state'] for e in original if e['phase'] == 'node_target_checkpoint')
        journal.add(token, 'node_target_checkpoint', target_state=graph)
        journal.phase(token, 'finish', mode='execute', settings_applied=False, execution_started=False,
                      execution_id=execution['execution_id'])
        journal.phase(token, 'execute', **execution)
        read = next(e['receipt']['value'] for e in original if e.get('receipt', {}).get('phase') == 'read')
        journal.phase(token, 'read', **read)
        journal.add(token, 'node_checkpoint', result=dict(operation_id=token, status='SUCCEEDED',
                    cleanup_complete=True, node=journal.node, execution=execution,
                    configuration={'status': 'not_requested'}))
        journal.save(package)
        rounds = runner.datamining_warm(case, journal.events, package)
        runner.datamining_cold('clope', rounds, actual, package)

    def test_clope_warm_and_reopen_require_verified_source_and_native_launches(self):
        case, journal, package, actual = self.clope_journal()
        journal.save(package)

        rounds = runner.datamining_warm(case, journal.events, package)
        substituted = copy.deepcopy(journal.events)
        for e in substituted:
            if e['operation_id'] == 'preview' and e.get('receipt', {}).get('phase') == 'finish':
                e['receipt']['value']['settings_applied'] = True
        with self.assertRaisesRegex(ValueError, 'DATAMINING_IMPORT'):
            runner.datamining_warm(case, substituted, package)
        runner.datamining_cold('clope', rounds, actual, package)
        for changes in (dict(execute_count=2), dict(execution=execution_proof('warm', '2')),
                        dict(package_ref=dict(path='/test/other.lgp', persisted=True)),
                        dict(package_ref=dict(path=package, persisted=False)),
                        dict(node=dict(actual['node'], node_id='substitute')),
                        dict(source=dict(actual['source'], node=dict(actual['source']['node'], workflow_id='other'))),
                        dict(source=dict(actual['source'], sha256='wrong'))):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING_REOPEN'):
                runner.datamining_cold('clope', rounds, dict(actual, **changes), package)
        with self.assertRaisesRegex(ValueError, 'DATAMINING_NATIVE_PHASE_ORDER'):
            runner.datamining_warm(case, [e for e in journal.events if e.get('internal_operation_id') != 'target:n0'],
                                   package)
        journal.events[-1]['outcome']['output'].pop('package_ref')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
            runner.datamining_warm(case, journal.events, package)

    def test_classification_binds_binary_predictions_and_posterior_to_retrained_model(self):
        import csv

        case = runner.scenario('datamining-neuralnetclass')
        frozen = runner.read(case['source'] / 'expected.json')
        profile = frozen['profiles']['binary']
        holdout = (case['data'] / profile['holdout']['input']).read_text().splitlines()
        holdout_sha256 = runner.read(case['source'].parent / 'fixtures/manifest.json')['files'][profile['holdout']['input']]['sha256']
        rounds = {}
        for phase in ('initial', 'retrained', 'reopened'):
            run = profile['runs']['initial' if phase == 'initial' else 'retrained']
            model = 'initial-model' if phase == 'initial' else 'replacement-model'
            rows = [
                dict(PredictedClsID=0, ActualClsID=0, Class_predicted=prediction, PredictedClsProb=0.9,
                     GiniIndex=0.0, RowID=int(row['RowID']), X=float(row['X']), Y=float(row['Y']),
                     Class=row['Class'], IsTest=True)
                for (_, prediction), row in zip(run['rows'], csv.DictReader(holdout))
            ]
            rounds[phase] = dict(tables=[dict(columns=runner.datamining_schema(case, frozen, 0), rows=rows)],
                summary={'TrainSamples': run['train_rows']}, model_id=model, model_id_before_apply=model,
                node={'node_id': 'classifier'}, source={'sha256': holdout_sha256})
        for phase, run in [('train', 'initial'), ('replacement', 'retrained')]:
            rounds[phase] = dict(tables=[], source={'sha256': profile['runs'][run]['fit_sha256']})
        runner.datamining_values(case, rounds, reopened=True)
        for changes in (dict(Class_predicted='C'), dict(PredictedClsProb=0.8), dict(X=999)):
            polluted = copy.deepcopy(rounds)
            polluted['reopened']['tables'][0]['rows'][0].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                runner.datamining_values(case, polluted, reopened=True)

    def test_single_save_rejects_ambiguous_extra_conflicting_prepared_and_wrong_revision(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        # Unsettled AMBIGUOUS save before a valid save must fail.
        journal = NativeJournal()
        journal.add('final-read', 'node_checkpoint')
        journal.events.append(dict(operation_id='save-amb', action_key='package.save_as', action_revision='2',
                                   session_id='warm-session', checkpoint={'path': path}, phase='prepared'))
        journal.events.append(dict(operation_id='save-amb', action_key='package.save_as', action_revision='2',
                                   session_id='warm-session', checkpoint={'path': path}, phase='completed',
                                   outcome=dict(operation_id='save-amb', action_key='package.save_as',
                                                action_revision='2', status='AMBIGUOUS', effect_possible=True)))
        journal.save(path, token='save-ok')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, journal.events, path, 0)
        # Missing session_id must fail.
        bad_sid = NativeJournal()
        bad_sid.add('final-read', 'node_checkpoint')
        bad_sid.save(path)
        for ev in bad_sid.events:
            if 'session_id' in ev:
                ev.pop('session_id')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, bad_sid.events, path, 0)
        # Conflicting duplicate prepared record must fail.
        dup = NativeJournal()
        dup.add('final-read', 'node_checkpoint')
        dup.events.append(dict(operation_id='save', action_key='package.save_as', action_revision='2',
                               session_id='warm-session', checkpoint={'path': '/test/other.lgp'}, phase='prepared'))
        dup.save(path, action='package.save_as')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, dup.events, path, 0)
        # Reconciled save_as with action_revision='1' must fail.
        bad_rev = NativeJournal()
        bad_rev.add('final-read', 'node_checkpoint')
        bad_rev.save(path, phase='reconciled', action='package.save_as')
        for ev in bad_rev.events:
            if ev.get('action_key') == 'package.save_as':
                ev['action_revision'] = '1'
                if isinstance(ev.get('outcome'), dict):
                    ev['outcome']['action_revision'] = '1'
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, bad_rev.events, path, 0)

    def test_standalone_ui_and_scenario_launches_rejected_and_sonn_done_settings_checked(self):
        import math
        case = runner.scenario('datamining-sonn')
        frozen = runner.read(case['source'] / 'expected.json')
        manifest = {f['path'].split('/')[-1]: f for f in
                    runner.read(case['source'].parent / 'fixtures/manifest.json')['files']}
        initial = [(0, 0), (20, 0), (0, 20)]
        replacement = [(x + 100, y - 30) for x, y in initial]

        def ports(filename, weights, execution_id):
            partition = []
            for row, x, y in frozen['inputs'][filename]['rows']:
                distances = [math.hypot(x - wx, y - wy) for wx, wy in weights]
                index = distances.index(min(distances))
                partition.append(dict(Cluster=index, Node=index, Distance=distances[index], RowID=row, X=x, Y=y))
            coordinates = [dict(Node=i, Cluster=i, X=x, Y=y) for i, (x, y) in enumerate(weights)]
            return [native_table(i, execution_id, runner.datamining_schema(case, frozen, i), rows)
                    for i, rows in enumerate([partition, coordinates])]

        def base_journal():
            j = NativeJournal()
            sources = {}
            for group, (phase, filename, weights) in enumerate(
                [('initial', 'points.csv', initial), ('repeat', 'points.csv', initial),
                 ('holdout', 'holdout.csv', initial), ('replacement', 'replace.csv', replacement),
                 ('final_holdout', 'holdout.csv', replacement)], start=1):
                if filename not in sources:
                    sources[filename] = j.import_csv('import-' + phase,
                        'holdout-input' if filename == 'holdout.csv' else 'fit-input', '/test/' + filename, manifest[filename])
                execution = execution_proof('warm', str(group))
                sonn_readback = dict(mode='apply' if filename == 'holdout.csv' else 'kohonen',
                                     topology='1d', features=frozen['settings']['used_fields'],
                                     size_x=frozen['settings']['size_x'], seed=frozen['settings']['seed'],
                                     normalization=frozen['settings']['normalization'])
                j.execute(phase, 'datamining.sonn', execution, sources[filename], sonn_readback,
                          dict(ports=ports(filename, weights, execution['execution_id'])),
                          train=f'warm:process-root:{group + 10}' if filename != 'holdout.csv' else None)
            return j

        # Out-of-band ui.act execute_graph_node must fail.
        ui_j = base_journal()
        ui_j.events.append(dict(session_id='s', operation_id='sneaky-ui', action_key='ui.act', phase='prepared',
                                parameters=dict(action=dict(verb='execute_graph_node'))))
        ui_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, ui_j.events, '/test/model.lgp')

        # Out-of-band scenario.execution activate_node must fail.
        sc_j = base_journal()
        sc_j.events.append(dict(session_id='s', operation_id='sneaky-sc', action_key='scenario.execution',
                                phase='studio_op_admitted', parameters=dict(mode='activate_node')))
        sc_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, sc_j.events, '/test/model.lgp')

        # Post-rounds SONN Done changing seed must fail SETTINGS_READBACK.
        done_j = base_journal()
        done_j.add('tamper', 'node_apply_prepared', request={'target': {'type': 'datamining.sonn'}})
        done_j.phase('tamper', 'target', node=done_j.node)
        done_j.phase('tamper', 'finish', settings_applied=True, execution_started=False)
        done_j.checkpoint('tamper', done_j.node, dict(
            mode='kohonen', topology='1d', features=frozen['settings']['used_fields'],
            size_x=99, seed=999, normalization=frozen['settings']['normalization'],
            node=done_j.node, values_are='observed_ui_values'))
        done_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SETTINGS_READBACK'):
            runner.datamining_warm(case, done_j.events, '/test/model.lgp')

        # Standalone ui.act click on 'Обучить узел' observed via observation_completed must fail.
        tr_j = base_journal()
        tr_j.events.append(dict(session_id='s', operation_id='obs-1', phase='observation_completed',
                                outcome=dict(output=dict(ui=dict(elements=[
                                    dict(ref='ui-tr', label='Обучить узел', tid='mn;train', allowed_actions=['click'])])))))
        tr_j.events.append(dict(session_id='s', operation_id='sneaky-tr', action_key='ui.act', phase='prepared',
                                parameters=dict(action=dict(verb='click', ref='ui-tr'))))
        tr_j.events.append(dict(session_id='s', operation_id='sneaky-tr', action_key='ui.act', phase='completed',
                                outcome=dict(operation_id='sneaky-tr', status='SUCCEEDED', effect_possible=True,
                                             cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        tr_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, tr_j.events, '/test/model.lgp')

        # tid=None on 'Обучить узел' must not crash with AttributeError (in both observation phases).
        null_tid_j = base_journal()
        null_tid_j.events.append(dict(session_id='s', operation_id='obs-n', phase='observation_completed',
                                      outcome=dict(output=dict(ui=dict(elements=[
                                          dict(ref='ui-n', label='Обучить узел', tid=None, allowed_actions=['click'])])))))
        null_tid_j.events.append(dict(session_id='s', operation_id='obs-n2', phase='node_observation_completed',
                                      outcome=dict(output=dict(node_training_read=True, ui=dict(elements=[
                                          dict(ref='ui-n2', label='Обучить узел', tid=None, allowed_actions=['click'])])))))
        null_tid_j.save('/test/model.lgp')
        runner.datamining_warm(case, null_tid_j.events, '/test/model.lgp')

        # right_click ui.act returning 'Обучить узел' in outcome.output.ui.elements followed by click must fail.
        rc_j = base_journal()
        rc_j.events.append(dict(session_id='s', operation_id='rc-1', action_key='ui.act', phase='completed',
                                outcome=dict(operation_id='rc-1', status='SUCCEEDED', effect_possible=False,
                                             cleanup_complete=True, output=dict(ui=dict(elements=[
                                                 dict(ref='ui-rc-tr', label='Обучить узел', tid='mn;mniTeachNode',
                                                      allowed_actions=['click'])])))))
        rc_j.events.append(dict(session_id='s', operation_id='rc-2', action_key='ui.act', phase='prepared',
                                parameters=dict(action=dict(verb='click', ref='ui-rc-tr'))))
        rc_j.events.append(dict(session_id='s', operation_id='rc-2', action_key='ui.act', phase='completed',
                                outcome=dict(operation_id='rc-2', status='SUCCEEDED', effect_possible=True,
                                             cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        rc_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, rc_j.events, '/test/model.lgp')

        # Nested ARIA menuitem with tid=None for 'Обучить узел' clicked via ui.act must fail.
        mi_j = base_journal()
        mi_j.events.append(dict(session_id='s', operation_id='obs-mi', phase='observation_completed',
                                outcome=dict(output=dict(ui=dict(elements=[
                                    dict(ref='ui-mi', role='menuitem', label='Обучить узел', tid=None,
                                         allowed_actions=['click'])])))))
        mi_j.events.append(dict(session_id='s', operation_id='mi-click', action_key='ui.act', phase='prepared',
                                parameters=dict(action=dict(verb='click', ref='ui-mi'))))
        mi_j.events.append(dict(session_id='s', operation_id='mi-click', action_key='ui.act', phase='completed',
                                outcome=dict(operation_id='mi-click', status='SUCCEEDED', effect_possible=True,
                                             cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        mi_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, mi_j.events, '/test/model.lgp')

        # Toolbar btnRetrain click recorded via checkpoint.target_tids must fail.
        tb_j = base_journal()
        tb_j.events.append(dict(session_id='s', operation_id='tb-retrain', action_key='ui.act', phase='prepared',
                                checkpoint=dict(target_tids=['MF;TF-1;ModelForm;btnRetrain']),
                                parameters=dict(action=dict(verb='click', ref='ui-tb'))))
        tb_j.events.append(dict(session_id='s', operation_id='tb-retrain', action_key='ui.act', phase='completed',
                                checkpoint=dict(target_tids=['MF;TF-1;ModelForm;btnRetrain']),
                                outcome=dict(operation_id='tb-retrain', status='SUCCEEDED', effect_possible=True,
                                             cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        tb_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, tb_j.events, '/test/model.lgp')

        # ui.act launch with ui_gesture_applied cannot be masked by a sibling NOT_APPLIED event.
        mask_j = base_journal()
        mask_j.events.append(dict(session_id='s', operation_id='ui-mask', action_key='ui.act', phase='prepared',
                                  parameters=dict(action=dict(verb='execute_graph_node'))))
        mask_j.events.append(dict(session_id='s', operation_id='ui-mask', action_key='ui.act', phase='completed',
                                  outcome=dict(operation_id='ui-mask', status='NOT_APPLIED', effect_possible=False,
                                               cleanup_complete=True)))
        mask_j.events.append(dict(session_id='s', operation_id='ui-mask', action_key='ui.act', phase='completed',
                                  outcome=dict(operation_id='ui-mask', status='SUCCEEDED', effect_possible=True,
                                               cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        mask_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, mask_j.events, '/test/model.lgp')

        # Standalone ui.act reusing an internal node_step_prepared id in the same session must still fail.
        reuse_j = base_journal()
        internal_step = next(e['internal_operation_id'] for e in reuse_j.events if e.get('phase') == 'node_step_prepared')
        reuse_session = next(e.get('session_id') for e in reuse_j.events if e.get('phase') == 'node_step_prepared')
        reuse_j.events.append(dict(session_id=reuse_session, operation_id=internal_step, action_key='ui.act', phase='prepared',
                                   parameters=dict(action=dict(verb='execute_graph_node'))))
        reuse_j.events.append(dict(session_id=reuse_session, operation_id=internal_step, action_key='ui.act', phase='completed',
                                   outcome=dict(operation_id=internal_step, status='SUCCEEDED', effect_possible=True,
                                                cleanup_complete=True, trace=[dict(event='ui_gesture_applied')])))
        reuse_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, reuse_j.events, '/test/model.lgp')

        # scenario.execution completed(effect_possible=True) followed by receipt_recovered(unchanged) must fail.
        sc_ord_j = base_journal()
        sc_params = dict(document_id='warm', workflow_id='warm-flow', mode='activate_node', node_id='n1')
        sc_ord_j.events.append(dict(session_id='s', operation_id='sc-ord', action_key='scenario.execution',
                                    action_revision='1', phase='studio_op_admitted', parameters=sc_params))
        sc_ord_j.events.append(dict(session_id='s', operation_id='sc-ord', action_key='scenario.execution',
                                    action_revision='1', phase='studio_op_completed', parameters=sc_params,
                                    outcome=dict(operation_id='sc-ord', action_key='scenario.execution', action_revision='1',
                                                 status='SUCCEEDED', effect_possible=True, cleanup_complete=True,
                                                 output=dict(sc_params, result='completed'))))
        sc_ord_j.events.append(dict(session_id='s', operation_id='sc-ord', action_key='scenario.execution',
                                    action_revision='1', phase='receipt_recovered', parameters=sc_params,
                                    outcome=dict(operation_id='sc-ord', action_key='scenario.execution', action_revision='1',
                                                 status='SUCCEEDED', effect_possible=False, cleanup_complete=True,
                                                 output=dict(sc_params, result='unchanged'))))
        sc_ord_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, sc_ord_j.events, '/test/model.lgp')

        # Forged scenario.execution with mismatched parameters must fail.
        sc_pm_j = base_journal()
        sc_pm_j.events.append(dict(session_id='s', operation_id='sc-pm', action_key='scenario.execution',
                                   action_revision='1', phase='studio_op_admitted', parameters=sc_params))
        sc_pm_j.events.append(dict(session_id='s', operation_id='sc-pm', action_key='scenario.execution',
                                   action_revision='1', phase='studio_op_completed',
                                   parameters=dict(sc_params, node_id='other'),
                                   outcome=dict(operation_id='sc-pm', action_key='scenario.execution', action_revision='1',
                                                status='SUCCEEDED', effect_possible=False, cleanup_complete=True,
                                                output=dict(sc_params, result='unchanged'))))
        sc_pm_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, sc_pm_j.events, '/test/model.lgp')

        # AMBIGUOUS save followed by completed(SUCCEEDED) (not reconciled/recovered) must fail.
        amb_done = NativeJournal()
        amb_done.add('final-read', 'node_checkpoint')
        amb_done.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                    session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='prepared'))
        amb_done.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                    session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='completed',
                                    outcome=dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                                 status='AMBIGUOUS', effect_possible=True)))
        amb_done.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                    session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='completed',
                                    outcome=dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                                 status='SUCCEEDED', effect_possible=True, cleanup_complete=True,
                                                 output=dict(path='/test/model.lgp', saved=True))))
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, amb_done.events, '/test/model.lgp', 0)

        # NeuralNetReg mode='apply' on train round and bool-vs-int (False vs 0) must fail.
        nnr_case = runner.scenario('datamining-neuralnetreg')
        nnr_node = dict(node_id='n1', node_tid='n1', name='NNR')
        nnr_settings = runner.datamining_settings('neuralnetreg', runner.read(nnr_case['source'] / 'expected.json'))
        nnr_rb = dict(nnr_settings, mode='apply', regularization=0, node=nnr_node, values_are='observed_ui_values')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SETTINGS_READBACK'):
            runner.datamining_verify_settings(nnr_rb, nnr_node, dict(nnr_settings, mode='manual', regularization=0))
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SETTINGS_READBACK'):
            runner.datamining_verify_settings(dict(nnr_rb, mode='manual', regularization=False), nnr_node, dict(nnr_settings, mode='manual', regularization=0))

        # Forged scenario.execution with mismatched identity must fail.
        bad_sc_j = base_journal()
        bad_sc_j.events.append(dict(session_id='s', operation_id='sc-bad', action_key='scenario.execution',
                                    action_revision='1', phase='studio_op_admitted',
                                    parameters=dict(document_id='warm', workflow_id='warm-flow', mode='activate_node', node_id='n1')))
        bad_sc_j.events.append(dict(session_id='s', operation_id='sc-bad', action_key='scenario.execution',
                                    action_revision='1', phase='studio_op_completed',
                                    parameters=dict(document_id='warm', workflow_id='warm-flow', mode='activate_node', node_id='n1'),
                                    outcome=dict(operation_id='wrong-op', action_key='other.action', action_revision='99',
                                                 status='SUCCEEDED', effect_possible=False, cleanup_complete=True,
                                                 output=dict(document_id='warm', workflow_id='warm-flow', mode='deactivate_node', node_id='other', result='unchanged'))))
        bad_sc_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_UNTRACKED_LAUNCH'):
            runner.datamining_warm(case, bad_sc_j.events, '/test/model.lgp')

        # AMBIGUOUS save followed by NOT_APPLIED must fail (cannot erase effect_possible).
        amb_na = NativeJournal()
        amb_na.add('final-read', 'node_checkpoint')
        amb_na.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                  session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='prepared'))
        amb_na.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                  session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='completed',
                                  outcome=dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                               status='AMBIGUOUS', effect_possible=True)))
        amb_na.events.append(dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                  session_id='warm-session', checkpoint={'path': '/test/model.lgp'}, phase='completed',
                                  outcome=dict(operation_id='s1', action_key='package.save_as', action_revision='2',
                                               status='NOT_APPLIED', effect_possible=False, cleanup_complete=True)))
        amb_na.save('/test/model.lgp', token='s2')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER_OR_REPEAT'):
            runner.datamining_save(case, amb_na.events, '/test/model.lgp', 0)

        # Incomplete node_finish commit on non-CLOPE node must fail OPERATION_UNCONFIRMED.
        staged_j = base_journal()
        staged_j.add('staged', 'node_apply_prepared', request={'target': {'type': 'datamining.sonn'}})
        staged_j.phase('staged', 'target', node=staged_j.node)
        staged_j.phase('staged', 'node_finish', settings_applied=True)
        staged_j.save('/test/model.lgp')
        with self.assertRaisesRegex(ValueError, 'DATAMINING_OPERATION_UNCONFIRMED'):
            runner.datamining_warm(case, staged_j.events, '/test/model.lgp')
