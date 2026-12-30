import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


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

    def test_model_identity_must_survive_apply_and_be_independent_of_execution(self):
        capture = dict(node={'node_id': 'node'}, execution_id='process')
        runner.datamining_model_ids(capture, dict(model_id_before_apply='fit', model_id='fit'), 'apply', previous='fit')
        for proof in (dict(model_id_before_apply='fit', model_id='other'), dict(model_id='process'), {}):
            with self.subTest(proof=proof), self.assertRaisesRegex(ValueError, 'DATAMINING_MODEL_'):
                runner.datamining_model_ids(capture, proof, 'apply', previous='fit')

    def test_sonn_checks_geometric_readback_and_reopened_weights(self):
        import math

        case = runner.scenario('datamining-sonn')
        frozen = runner.read(case['source'] / 'expected.json')
        initial = [(0, 0), (20, 0), (0, 20)]
        replacement = [(x + 100, y - 30) for x, y in initial]
        rounds = {}
        for phase, file in {**frozen['phases'], **frozen['optional_phases']}.items():
            weights = initial if phase in ('initial', 'repeat', 'holdout') else replacement
            partition = []
            for row, x, y in frozen['inputs'][file]['rows']:
                distances = [math.hypot(x - wx, y - wy) for wx, wy in weights]
                index = distances.index(min(distances))
                partition.append(dict(Cluster=index, Node=index, Distance=distances[index], RowID=row, X=x, Y=y))
            coordinates = [dict(Node=i, Cluster=i, X=x, Y=y) for i, (x, y) in enumerate(weights)]
            rounds[phase] = dict(node={'node_id': 'network'}, source={'node': {'node_id': file if file == 'holdout.csv' else 'train'}},
                tables=[dict(columns=runner.datamining_schema(case, frozen, i), rows=rows)
                        for i, rows in enumerate([partition, coordinates])])
        runner.datamining_values(case, rounds, reopened=True)
        for substitute in ('holdout', 'replacement'):
            with self.subTest(substitute=substitute), self.assertRaisesRegex(ValueError, 'reopened_holdout'):
                runner.datamining_values(case, dict(rounds, reopened_holdout=rounds[substitute]), reopened=True)

    def test_sonn_rejects_saving_before_readback_or_saving_twice(self):
        case = runner.scenario('datamining-sonn')
        path = '/test/model.lgp'
        saved = dict(phase='completed', outcome=dict(status='SUCCEEDED', action_key='package.save_checkpoint',
                      output=dict(save_completed=True, path=path)))
        runner.datamining_save(case, [{}, saved], path, 0)
        for evidence in ([saved, {}], [saved, saved], []):
            with self.subTest(evidence=evidence), self.assertRaisesRegex(ValueError, 'DATAMINING_SAVE_ORDER'):
                runner.datamining_save(case, evidence, path, 0)

    def test_clope_warm_and_reopen_require_verified_source_and_native_launches(self):
        case = runner.scenario('datamining-clope')
        node = dict(node_id='clope', document_id='warm', workflow_id='flow')
        source = dict(node_id='import', document_id='warm', workflow_id='flow')
        manifest = runner.read(case['source'].parent / 'fixtures/manifest.json')['files']['transactions.csv']
        package, path = '/test/model.lgp', '/test/transactions.csv'
        journal = []

        def event(operation_id, phase, **fields):
            journal.append(dict(operation_id=operation_id, phase=phase, **fields))

        def phase(operation_id, name, **fields):
            event(operation_id, 'node_phase_completed', receipt=dict(phase=name, status='verified',
                  receipt_id=operation_id + ':' + name, value=dict(verified=True, cleanup_complete=True, **fields)))

        def finish(operation_id, owner, configuration, **fields):
            event(operation_id, 'node_checkpoint', result=dict(operation_id=operation_id,
                  status='SUCCEEDED', cleanup_complete=True, node=owner, configuration={'readback': configuration}, **fields))

        def gesture(operation_id, step, action):
            event(operation_id, 'node_step_prepared', internal_operation_id=step, action=action)
            event(operation_id, 'node_step_completed', internal_operation_id=step, outcome=dict(
                  operation_id=step, status='SUCCEEDED', cleanup_complete=True, output={'gesture_applied': True}))

        def proof(document):
            return dict(status='completed', execution_id=document + ':process-root:2', verified=True,
                        owner_verified=True, group_id='2', process_id='2.1', process_record_id='record')

        def ports(execution_id):
            frozen = runner.read(case['source'] / 'expected.json')
            return [dict(port=i, port_guid=f'port-{i}', fresh=True, execution_id=execution_id,
                freshness_basis='completed_execution_port_source', precision={'numbers_verified': True},
                sample_complete=True, sample_rows=len(table['rows']), row_count=len(table['rows']),
                schema=[dict(c, label=c.get('label', c['name'])) for c in table['columns']],
                sample=[[dict(type=c['type'], is_null=False,
                    value=str(row[c['name']]) if c['type'] == 'integer' else row[c['name']])
                    for c in table['columns']] for row in table['rows']])
                for i, table in enumerate(frozen['outputs'])]

        event('import', 'node_apply_prepared', request={'target': {'type': 'imports.text'}})
        phase('import', 'target', node=source)
        phase('import', 'source', source=dict(destination=path, bytes=manifest['bytes'], sha256=manifest['sha256']))
        phase('import', 'finish', settings_applied=True)
        finish('import', source, dict(kind='text_import', node=source, source={'source_path': path},
               output_mapping={'fields': [dict(name=n, label=n, type='string') for n in ('Transaction', 'Item')]}))
        event('target', 'node_apply_prepared', request={'target': {'type': 'datamining.clope'}})
        phase('target', 'target', node=node)
        event('target', 'node_target_checkpoint', target_state=dict(completed=True, final_graph={
            'nodes': [dict(type='imports.text', ref=source)],
            'links': [dict(source='import', target='clope', output=0, input=0)],
        }))
        event('target', 'node_observation_completed', outcome={'output': {'node_training_read': True,
            'ui': {'elements': [dict(label='Обучить узел', tid='mn;train', ref='menu', allowed_actions=['click'])]}}})
        gesture('target', 'target:n1', dict(verb='click', ref='menu'))
        gesture('target', 'target:n2', dict(verb='execute_graph_node'))
        execution = proof('warm')
        execution_id = execution['execution_id']
        training = dict(status='trained', node=node, source=[dict(node=source, output=0, input=0)],
                        execution_id='warm:process-root:1')
        phase('target', 'finish', execution_started=True, execution_id=execution_id, training=training)
        phase('target', 'execute', **{k: v for k, v in execution.items() if k != 'verified'})
        phase('target', 'read', execution_id=execution_id, ports=ports(execution_id))
        finish('target', node, dict(node=node, values_are='observed_ui_values', training=training,
               transaction_field='Transaction', item_field='Item', repulsion=2.6), execution=execution)
        event('save', 'completed', outcome=dict(status='SUCCEEDED', action_key='package.save_checkpoint',
              output=dict(save_completed=True, path=package)))

        rounds = runner.datamining_warm(case, journal, package)
        cold_execution = proof('cold')
        actual = dict(node=dict(node, document_id='cold'), execute_count=1, execution=cold_execution,
                      source=dict(rounds['initial']['source'], node=dict(source, document_id='cold')),
                      output={'ports': ports(cold_execution['execution_id'])})
        runner.datamining_cold('clope', rounds, actual)
        for changes in (dict(execute_count=2), dict(execution=execution), dict(source=dict(actual['source'], sha256='wrong'))):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'DATAMINING_REOPEN'):
                runner.datamining_cold('clope', rounds, dict(actual, **changes))
        with self.assertRaisesRegex(ValueError, 'DATAMINING_NATIVE_PHASE_ORDER'):
            runner.datamining_warm(case, [e for e in journal if e.get('internal_operation_id') != 'target:n1'], package)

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
