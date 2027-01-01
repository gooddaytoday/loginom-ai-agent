import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location('runner', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class TreesStage1Tests(unittest.TestCase):
    def test_runner_model_loads_journal_for_tree_audit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder, profile, workspace = (root / name for name in ('stage', 'profile', 'workspace'))
            for path in (folder, profile, workspace):
                path.mkdir()
            journal = profile / 'execution-events.jsonl'
            event = dict(phase='node_apply_prepared', action_key='node.apply', operation_id='join-op',
                         session_id='runtime-session', signature='join-signature', recorded_at='2000-01-01T00:00:00Z',
                         request=dict(target=dict(type='trees.join'), mode='apply', finish='execute'))
            journal.write_text(json.dumps(event) + '\n', encoding='utf-8')
            package = '/test/tree.lgp'
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.current = root, {}, {}

            def phase(name, command, folder, timeout, **kwargs):
                if name == 'model':
                    saved = dict(status='SUCCEEDED', action_key='package.save_as', cleanup_complete=True,
                                 output=dict(save_completed=True, path=package))
                    reply = dict(type='tool_use', sessionID='model-session',
                                 part=dict(tool='loginom_dock_action_run',
                                           state=dict(status='completed', output=json.dumps(saved))))
                    (folder / 'model.stdout').write_text(json.dumps(reply) + '\n', encoding='utf-8')
                    return
                self.assertEqual(name, 'fixture-oracle')
                subprocess.run(command, cwd=folder, timeout=timeout, check=True, capture_output=True)

            args = ('trees-joindatatree', folder, profile, workspace, package,
                    {'package_directory': '/test'}, root / 'build')
            with patch.object(instance, 'phase', side_effect=phase), \
                    patch.object(runner, 'audit_stage1_trees', wraps=runner.audit_stage1_trees) as audit:
                with self.assertRaisesRegex(AssertionError, '^STAGE1_TREE_EXECUTION_COUNT$'):
                    instance.model(*args)
                self.assertEqual(audit.call_count, 1)
                self.assertEqual(audit.call_args.args[2], [event])

                audit.reset_mock()
                journal.unlink()
                with self.assertRaisesRegex(AssertionError, '^TREE_STAGE1_JOURNAL_MISSING$'):
                    instance.model(*args)
                audit.assert_not_called()

    def test_registered_inputs_are_the_frozen_task_and_data_only(self):
        for name, files in {
            'trees-joindatatree': ['main.csv', 'attached.csv'],
            'trees-uniontree': ['sources.json', 'left.csv', 'right.csv', 'third.csv', 'empty.csv', 'repeat.csv'],
            'trees-calculatortree': ['items.csv', 'order.json'],
        }.items():
            with self.subTest(name=name):
                case = runner.scenario(name)
                self.assertEqual(case['prompt'], case['source'] / 'task.md')
                self.assertEqual(case['oracle'], case['source'] / 'oracle.py')
                self.assertEqual(case['input_files'], files)
                self.assertTrue(all((case['data'] / file).is_file() for file in files))
                self.assertTrue(case['tree_only'])

    def test_frozen_calculator_schema_keeps_named_root_and_capital_items(self):
        expected = runner.expected_for(runner.scenario('trees-calculatortree'), '/test/tree.lgp')
        target = expected['tree_outputs'][0]
        self.assertEqual(target['output_node_type'], 'trees.calculator')
        self.assertEqual([phase['name'] for phase in expected['tree_stage1']['phases']],
                         ['initial', 'after-edit', 'replacement'])
        schema = target['stage1_tree']['schema']
        self.assertEqual(schema[0]['name'], 'Order')
        self.assertTrue(any(field['path'] == '/Items/Total' for field in schema))
        self.assertFalse(any(field['path'] == '/items/Total' for field in schema))
        self.assertIn('source', expected['tree_stage1']['sources'])

    def test_calculator_requires_its_private_seed_beside_the_pair(self):
        case = runner.scenario('trees-calculatortree')
        with tempfile.TemporaryDirectory() as directory:
            pair = Path(directory)
            self.assertIsNone(runner.stage1_source_package(runner.scenario('trees-uniontree'), pair))
            with self.assertRaisesRegex(ValueError, 'STAGE1_TREE_CALCULATOR_SEED_REQUIRED'):
                runner.stage1_source_package(case, pair)
            seed = pair / 'trees-calculatortree.lgp'
            seed.touch()
            self.assertEqual(runner.stage1_source_package(case, pair), seed)

    def test_complete_native_trees_reject_case_order_types_and_container_substitutions(self):
        for name in runner.TREE_STAGE1:
            expected = runner.expected_for(runner.scenario(name), '/test/tree.lgp')
            for phase in expected['tree_stage1']['phases']:
                with self.subTest(name=name, phase=phase['name']):
                    contract = {'stage1_tree': phase['tree']}
                    port = tree_port(phase['tree'])
                    runner.check_tree(port, contract)
                    bad = copy.deepcopy(port)
                    bad['tree']['schema'][1]['path'] = '/items'
                    with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SCHEMA'):
                        runner.check_tree(bad, contract)
                    bad = copy.deepcopy(port)
                    bad['tree']['instances'][0]['children'].reverse()
                    with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
                        runner.check_tree(bad, contract)
                    bad = copy.deepcopy(port)
                    integer = next(cell for cell in bad['tree']['instances']
                                   if cell['type'] == 'integer' and cell['is_null'] is False)
                    integer['value'] = int(integer['value'])
                    with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
                        runner.check_tree(bad, contract)

    def test_join_collision_keeps_both_existing_fields_and_exact_int64(self):
        case = runner.scenario('trees-joindatatree')
        collision = runner.read(case['source'] / 'expected.json')['cases']['r02-collision']
        tree = runner.stage1_join_tree(collision['output'])
        port = tree_port(tree)
        target = [field['name'] for field in tree['schema'] if field['path'].startswith('/Backup/Target/')]
        self.assertEqual(target, ['id', 'active_1', 'active', 'active_2'])
        runner.check_tree(port, {'stage1_tree': tree})
        cell = next(item for item in port['tree']['instances'] if item.get('value') == '9007199254740993')
        cell['value'] = '9007199254740992'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
            runner.check_tree(port, {'stage1_tree': tree})

    def test_union_checks_metadata_absent_container_and_repeat_multiplicity(self):
        expected = runner.expected_for(runner.scenario('trees-uniontree'), '/test/tree.lgp')
        contract = expected['tree_outputs'][0]
        port = tree_port(contract['stage1_tree'])
        runner.check_tree(port, contract)
        for key in ('data_kind', 'purpose'):
            bad = copy.deepcopy(port)
            next(field for field in bad['tree']['schema'] if field['name'] == 'rank').pop(key)
            with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SCHEMA'):
                runner.check_tree(bad, contract)
        bad = copy.deepcopy(port)
        bad['tree']['instances'].pop()
        bad['tree']['node_count'] -= 1
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
            runner.check_tree(bad, contract)
        initial = expected['tree_stage1']['phases'][0]['tree']
        bad = tree_port(initial)
        empty = next(item for item in bad['tree']['instances'] if item['type'] == 'array' and not item['children'])
        empty['type'] = 'object'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
            runner.check_tree(bad, {'stage1_tree': initial})
        empty.update(type='array', is_null=True, value=None)
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_INSTANCES'):
            runner.check_tree(bad, {'stage1_tree': initial})


def tree_port(tree):
    return dict(port_kind='tree', sample_complete=True, tree={
        **copy.deepcopy(tree), 'complete': True, 'node_count': len(tree['instances']),
        'max_depth': max(item['path'].count('/') for item in tree['instances']),
    })


def tree_evidence(name, *, refreshed_source=None, source_rerun=None):
    case = runner.scenario(name)
    expected = runner.expected_for(case, '/test/tree.lgp')
    audit = expected['tree_stage1']
    is_union = name == 'trees-uniontree'
    if is_union:
        # #2358 leaves the fixture to #2364. Exercise the agreed contract here.
        for field in audit['sources']['Client']['schema']:
            if field['path'] == '/details/rank':
                field['purpose'] = 'unspecified'
    events, replies = [], []
    target_type = expected['tree_outputs'][0]['output_node_type']
    target = identity(target_type.rsplit('.', 1)[1])
    alias_refs = {name: identity(name) for name in audit['sources']}

    def append_operation(node, tree, graph=None, *, port_guid=None, existing_execution=None):
        op = 'op-' + str(len(events))
        execution_id = existing_execution or 'document:root:' + op
        finish = dict(mode='done', execution_started=False, execution_id=execution_id) if existing_execution else dict(
            mode='execute', execution_started=True, execution_id=execution_id,
            execution_group={'node': node, 'execution_id': execution_id})
        operation_type = target_type if graph else 'trees.from_json'
        ports = []
        if tree is not None:
            output = tree_port(tree)
            if is_union:
                for field in output['tree']['schema']:
                    field.pop('data_kind', None)
                    field.pop('purpose', None)
            output.update(port=0, port_guid=port_guid or node['node_id'] + '-port', fresh=True, execution_id=execution_id,
                          freshness_basis='completed_execution_port_source')
            ports.append(output)
        receipt = dict(operation_id=op, node=node, execution=dict(status='completed', execution_id=execution_id),
                       status='SUCCEEDED', cleanup_complete=True, output={'ports': ports})
        signature = op + '-signature'
        events.append(dict(action_key='node.apply', phase='node_apply_prepared', operation_id=op,
                           signature=signature, request={'target': {'type': operation_type}, 'finish': finish['mode'],
                                                         'mode': 'read_existing_output' if existing_execution else 'apply',
                                                         'read': {'ports': [port['port'] for port in ports]}}))
        if graph:
            events.append(dict(phase='node_target_checkpoint', operation_id=op, internal_provenance='node_target_v1',
                               target_state=dict(completed=True, targetId=target['node_id'], final_graph=graph)))
        for phase, value in [
            ('target', {'node': node}),
            ('finish', finish),
            ('execute', dict(status='completed', execution_id=execution_id, owner_verified=True)),
            ('read', dict(execution_id=execution_id, ports=ports)),
        ]:
            if phase == 'finish':
                events.append(dict(action_key='node.apply', phase='node_phase_prepared', signature=signature, operation_id=op,
                                   receipt=dict(phase=phase, receipt_id=op + ':' + phase)))
            if phase == 'read' and is_union and ports:
                is_output = node == target
                fields = {
                    'union': [('/tag', 2), ('/tag_1', 2), ('/details/rank', 1)],
                    'User': [('/tag', 2), ('/details/rank', 1)],
                    'Client': [('/tag', 2), ('/details/rank', 2)],
                }.get(node['node_id'], [])
                metadata = dict(fields=[dict(path=path, DataKind=kind, UsageType=0, DefaultUsageType=0)
                                        for path, kind in fields])
                if not is_output:
                    metadata['edge_guid'] = node['node_id'] + '-edge'
                events.append(dict(phase='node_port_output_read', operation_id=op, action_key='node.apply',
                                   internal_provenance='client_node_procedure_v1',
                                   outcome=dict(node_context=dict(node, verified=True), verified=True,
                                                cleanup_complete=True, output=copy.deepcopy(ports[0]),
                                                union_tree_metadata=metadata)))
            events.append(dict(action_key='node.apply', phase='node_phase_completed', signature=signature, operation_id=op,
                               receipt=dict(phase=phase, receipt_id=op + ':' + phase, status='verified',
                                            value=dict(value, verified=True, cleanup_complete=True))))
        events.append(dict(action_key='node.apply', phase='node_checkpoint', signature=signature, operation_id=op, result=receipt))
        replies.append((len(replies) + 1, receipt))
        return execution_id

    for alias, tree in audit['sources'].items():
        append_operation(alias_refs[alias], tree)
    for index, phase in enumerate(audit['phases']):
        if source_rerun is not None and index == source_rerun[0]:
            _, alias, read_mode = source_rerun
            source, tree = alias_refs[alias], audit['sources'][alias]
            execution_id = append_operation(source, tree if read_mode in ('inline', 'both') else None)
            if read_mode in ('existing', 'both'):
                append_operation(source, tree, existing_execution=execution_id)
        if index == 1 and refreshed_source:
            append_operation(alias_refs[refreshed_source], audit['sources'][refreshed_source],
                             port_guid='different-port')
        graph = dict(complete=True, document_id='document', workflow_ref={'workflow_id': 'workflow'},
                     nodes=[dict(ref=target, type=target_type, inputs=list(range(len(phase['inputs']))),
                                 input_kinds=['tree'] * len(phase['inputs']), outputs=[0], output_kinds=['tree']),
                            *(dict(ref=ref, type='trees.from_json', outputs=[0], output_kinds=['tree'])
                              for ref in alias_refs.values())],
                     links=[dict(source=alias_refs[alias]['node_id'], target=target['node_id'], output=0, input=index)
                            for index, alias in enumerate(phase['inputs'])])
        if is_union:
            for node in graph['nodes']:
                guid = node['ref']['node_id'] + '-port'
                node['tree_output_ports'] = [dict(port=0, native_index=0, port_guid=guid)]
            graph['nodes'][0]['tree_input_ports'] = [
                dict(port=i, native_index=(0, 1, 3)[i], port_guid=f'input-{i}') for i in range(len(phase['inputs']))]
            for edge in graph['links']:
                edge.update(native_link_guid=edge['source'] + '-edge', source_port_guid=edge['source'] + '-port',
                            target_port_guid=f"input-{edge['input']}")
                if refreshed_source == edge['source'] and index > 0:
                    edge['source_port_guid'] = 'different-port'
                    graph_node = next(node for node in graph['nodes'] if node['ref']['node_id'] == edge['source'])
                    graph_node['tree_output_ports'][0]['port_guid'] = 'different-port'
        if name == 'trees-calculatortree':
            graph['nodes'].append(dict(ref=identity('original-source'), type='trees.from_json',
                                       label='OrderSource', outputs=[0], output_kinds=['tree']))
        append_operation(target, phase['tree'], graph)
    if name == 'trees-calculatortree':
        append_operation(alias_refs['source'], audit['sources']['source'])
    for event in events:
        event['session_id'] = 'test-profile'
    replies.append((len(replies) + 1, dict(status='SUCCEEDED', action_key='package.save_as', cleanup_complete=True,
                                          output={'save_completed': True, 'path': expected['package_path']})))
    return case, expected, events, replies


def union_evidence():
    return tree_evidence('trees-uniontree')


def identity(node):
    return dict(document_id='document', workflow_id='workflow', node_id=node)


def prepend_declared_javascript(events, operation='prepare-input', group='42'):
    execution = 'document:root:' + group
    node = identity('javascript')
    owner = dict(action_key='node.apply', operation_id=operation, session_id='test-profile',
                 signature=operation + '-signature')
    target = dict(kind='new', type='programming.javascript')
    request = dict(operation_id=operation, target=target, mode='script', finish='execute',
                   document_id=node['document_id'], workflow_ref={'workflow_id': node['workflow_id']},
                   parameters={'schema_mode': 'declared'}, read={'ports': []})
    phases = [
        ('target', dict(node=node, target={'node': {'ref': node, 'type': target['type']}})),
        ('node_finish', dict(mode='done', schema_mode='declared', settings_applied=True,
                             explicit_execute_requested=False, execution_id=None, execution_started=None,
                             wizard_commit_verified=True, graph_owner_verified=True,
                             source_readback_verified=True, owned_done_settled=True)),
        ('materialization_start', dict(effect_possible=False, materialization_required=False, schema_mode='declared')),
        ('materialization_execute', dict(effect_possible=False, materialization_required=False, schema_mode='declared')),
        ('finish', dict(mode='execute', execution_started=True, execution_id=execution,
                        execution_group={'node': node, 'execution_id': execution, 'group_id': group})),
        ('execute', dict(status='completed', execution_id=execution, group_id=group, owner_verified=True)),
        ('read', dict(status='complete', execution_id=execution, ports=[], evidence_ref=operation + ':read')),
    ]
    completed = {}
    journal = [dict(owner, phase='node_apply_prepared', request=request)]
    for phase, value in phases:
        skipped = phase in ('materialization_start', 'materialization_execute')
        completed[phase] = dict(owner, phase='node_phase_completed', receipt=dict(
            phase=phase, receipt_id=operation + ':' + phase, status='not_requested' if skipped else 'verified',
            effect_possible=not skipped, value=dict(value, verified=True, cleanup_complete=True)))
        journal.append(completed[phase])
    journal.append(dict(owner, phase='node_checkpoint', result=dict(
        operation_id=operation, status='SUCCEEDED', cleanup_complete=True, node=node,
        execution={'status': 'completed', 'execution_id': execution}, output={'ports': []})))
    events[:0] = journal
    return journal[0], completed


def prepend_existing_declared_javascript(events, **kwargs):
    admission, completed = prepend_declared_javascript(events, **kwargs)
    request = admission['request']
    request['target'].update(kind='existing', ref=completed['target']['receipt']['value']['node'])
    request['parameters'].pop('schema_mode')
    opened = dict(completed['target'], receipt=dict(
        phase='open', receipt_id=admission['operation_id'] + ':open', status='verified', effect_possible=True,
        value=dict(verified=True, cleanup_complete=True, effect_possible=True, settings_observed=True,
                   schema_mode='declared')))
    events.insert(events.index(completed['node_finish']), opened)
    completed['open'] = opened
    return admission, completed


def prepend_code_javascript(events, *, existing=False, operation='prepare-input', group='42'):
    if existing:
        admission, completed = prepend_existing_declared_javascript(events, operation=operation, group=group)
        completed['open']['receipt']['value']['schema_mode'] = 'code'
    else:
        admission, completed = prepend_declared_javascript(events, operation=operation, group=group)
        admission['request']['parameters']['schema_mode'] = 'code'
    completed['node_finish']['receipt']['value']['schema_mode'] = 'code'
    _, materialized = prepend_declared_javascript([], operation=operation, group=group + '-materialization')
    for phase, native in (('materialization_start', 'finish'), ('materialization_execute', 'execute')):
        completed[phase]['receipt'].update(
            status='verified', effect_possible=native == 'finish', value=materialized[native]['receipt']['value'])
    node = completed['target']['receipt']['value']['node']
    finish = completed['finish']
    events.insert(events.index(finish), dict(finish, phase='node_phase_prepared', receipt=dict(
        phase='finish', receipt_id=operation + ':finish', effect_possible=True, before_node=node)))
    return admission, completed


def prepend_stopped_javascript(events, skip_count, *, materialized=False, existing=False):
    if materialized:
        admission, completed = prepend_code_javascript(events, existing=existing, operation='stopped-input', group='41')
    else:
        prepend = prepend_existing_declared_javascript if existing else prepend_declared_javascript
        admission, completed = prepend(events, operation='stopped-input', group='41')
    operation = admission['operation_id']
    phases = ('materialization_start', 'materialization_execute')
    if materialized:
        journal = [event for event in events if event['operation_id'] == operation]
        events.remove(next(event for event in journal if event['phase'] == 'node_phase_prepared'))
        node = completed['target']['receipt']['value']['node']
        for phase in phases:
            receipt = completed[phase]['receipt']
            events.insert(events.index(completed[phase]), dict(completed[phase], phase='node_phase_prepared',
                receipt=dict(phase=phase, receipt_id=receipt['receipt_id'], before_node=node,
                             effect_possible=receipt['effect_possible'])))
    for phase in (*phases[skip_count:], 'finish', 'execute', 'read'):
        events.remove(completed[phase])
    checkpoint = next(event for event in events if event['operation_id'] == operation
                      and event['phase'] == 'node_checkpoint')
    execution = dict(status='not_requested', execution_id=None)
    if materialized:
        execution = dict(status='completed', execution_id=completed['materialization_execute']['receipt']['value']['execution_id'])
    result = dict(checkpoint['result'], status='FAILED', pending_phase=None, execution=execution,
                  output=dict(status='not_refreshed', ports=[]))
    terminal = dict(phase='completed', action_key='node.apply', operation_id=operation,
                    session_id=admission['session_id'], outcome=dict(
                        status='FAILED', cleanup_complete=True, action_key='node.apply',
                        operation_id=operation, output=result))
    events[events.index(checkpoint)] = terminal
    return admission, completed, terminal


def prepend_javascript_policy_refusal(events, phase='finish', *, materialized=False, existing=False):
    during_materialization = phase == 'materialization_start'
    skip_count = 0 if during_materialization else 2
    admission, completed, terminal = prepend_stopped_javascript(
        events, skip_count, materialized=materialized, existing=existing)
    if during_materialization:
        admission['request']['parameters']['schema_mode'] = 'code'
        completed['node_finish']['receipt']['value']['schema_mode'] = 'code'
    outcome = terminal['outcome']
    error = dict(code='NODE_APPLY_STOPPED', message='JavaScript source admission refused: effect_drift')
    outcome.update(error=error, effect_possible=True)
    outcome['output'].update(error=error, effect_possible=True)
    operation = admission['operation_id']
    node = completed['target']['receipt']['value']['node']
    session = admission['session_id']
    owner = dict(operation_id=operation, session_id=session, action_key='node.apply',
                 signature=admission['signature'])
    deadline = 1000
    identity = dict(source_sha256='a' * 64, source_utf8_bytes=12, source_lf_lines=1)
    proof = dict(phase=phase, operation_id=operation, node=node, closed=dict(
        owner=dict(node, operation_id=operation, ui_epoch=1), deadline=deadline, read_id=2,
        admission_id='00000000-0000-4000-8000-000000000001', reason='effect_drift',
        source_identity=identity, settings_sha256='b' * 64, source_read_discard_verified=True,
        check_callback_dispatched=False, policy=dict(
            identity, status='ADMITTED', policy='javascript-module-v1',
            parser=dict(name='acorn', version='8.15.0', ecma_version=2025, source_type='module'))))
    mapping = dict(owner, phase='node_phase_completed', receipt=dict(
        phase='output_mapping', receipt_id=operation + ':output_mapping', status='verified', effect_possible=True,
        value=dict(verified=True, cleanup_complete=True, effect_possible=True, mapping_changes=0)))
    pending = dict(phase=phase, receipt_id=operation + ':' + phase, effect_possible=True, deadline=deadline,
                   before_node=node)
    prepared = dict(owner, phase='node_phase_prepared', receipt=pending)
    closed = dict(operation_id=operation, session_id=session, phase='javascript_source_policy_closed',
                  proof=copy.deepcopy(proof))
    refused = dict(owner, phase='node_phase_refused', receipt=dict(
        pending, status='FAILED', cleanup_complete=True, settings_unchanged=True,
        verification='javascript_source_policy_closed', proof=proof))
    index = events.index(terminal)
    events[index:index] = [prepared, closed, refused] if during_materialization else [mapping, prepared, closed, refused]
    return prepared, closed, refused, terminal


def prepend_code_retry(events, *, group='42'):
    admission, _ = prepend_code_javascript(events, existing=True, group=group)
    checkpoint = next(event for event in events if event['operation_id'] == admission['operation_id']
                      and event['phase'] == 'node_checkpoint')
    events.insert(events.index(checkpoint) + 1, dict(
        phase='completed', action_key='node.apply', operation_id=admission['operation_id'],
        session_id=admission['session_id'], outcome=dict(
            status='SUCCEEDED', cleanup_complete=True, action_key='node.apply',
            operation_id=admission['operation_id'], output=copy.deepcopy(checkpoint['result']))))
    return admission


class TreesStage1HistoryTests(unittest.TestCase):
    def test_existing_declared_javascript_cannot_execute_without_its_commit_and_skips(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            case, expected, events, replies = tree_evidence(name)
            baseline = runner.audit_stage1_trees(case, expected, events, replies)
            _, completed = prepend_existing_declared_javascript(events)
            self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)
            events.remove(completed['node_finish'])
            for defect in ('verified pair', 'missing pair'):
                with self.subTest(name=name, defect=defect):
                    for phase in ('materialization_start', 'materialization_execute'):
                        if defect == 'verified pair':
                            completed[phase]['receipt']['status'] = 'verified'
                        else:
                            events.remove(completed[phase])
                    with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                        runner.audit_stage1_trees(case, expected, events, replies)

    def test_existing_javascript_execution_requires_consistent_mode_evidence(self):
        for defect in ('conflicting open', 'no mode evidence', 'declared skips marked as code'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                _, completed = prepend_existing_declared_javascript(events)
                if defect == 'no mode evidence':
                    for phase in ('open', 'node_finish', 'materialization_start', 'materialization_execute'):
                        events.remove(completed[phase])
                else:
                    completed['open']['receipt']['value']['schema_mode'] = 'code'
                    if defect == 'declared skips marked as code':
                        completed['node_finish']['receipt']['value']['schema_mode'] = 'code'
                        for phase in ('materialization_start', 'materialization_execute'):
                            completed[phase]['receipt']['status'] = 'verified'
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_checkpoint_cannot_replace_the_native_launch_journal(self):
        case, expected, events, replies = union_evidence()
        _, completed = prepend_existing_declared_javascript(events)
        for phase in ('node_finish', 'materialization_start', 'materialization_execute', 'finish', 'execute', 'read'):
            events.remove(completed[phase])
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_mode_cannot_replace_declared_evidence_without_a_real_materialization(self):
        case, expected, events, replies = union_evidence()
        baseline = runner.audit_stage1_trees(case, expected, events, replies)
        _, completed = prepend_code_javascript(events, existing=True)
        self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)
        for phase in ('materialization_start', 'materialization_execute'):
            events.remove(completed[phase])
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_materialization_cannot_replace_the_final_execute_receipt(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                baseline = runner.audit_stage1_trees(case, expected, events, replies)
                _, completed = prepend_code_javascript(events)
                self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)
                events.remove(completed['execute'])
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_failed_final_execute_cannot_be_hidden_by_success_on_the_same_node(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                prepend_code_javascript(events, existing=True)
                admission, completed = prepend_code_javascript(events, operation='earlier-input', group='41')
                failed = completed['execute']['receipt']['value']
                failed.update(status='failed', failure_verified=True, output_refreshed=False)
                checkpoint = next(event for event in events if event['operation_id'] == admission['operation_id']
                                  and event['phase'] == 'node_checkpoint')
                checkpoint['result'].update(status='FAILED', execution=dict(
                    status='failed', execution_id=failed['execution_id'], failure_verified=True))
                events.remove(completed['read'])
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_final_execute_receipt_cannot_be_borrowed_from_the_successful_retry(self):
        case, expected, events, replies = union_evidence()
        _, later = prepend_code_javascript(events, existing=True)
        _, earlier = prepend_code_javascript(events, operation='earlier-input', group='41')
        # Keep the first attempt's receipt envelope and substitute only its native execution proof.
        earlier['execute']['receipt']['value'] = copy.deepcopy(later['execute']['receipt']['value'])
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_final_execute_with_lost_launch_reply_cannot_allow_a_same_node_retry(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                prepend_code_javascript(events, existing=True)
                admission, completed = prepend_code_javascript(events, operation='earlier-input', group='41')
                operation = admission['operation_id']
                checkpoint = next(event for event in events if event['operation_id'] == operation
                                  and event['phase'] == 'node_checkpoint')
                for phase in ('finish', 'execute', 'read'):
                    events.remove(completed[phase])
                result = dict(checkpoint['result'], status='AMBIGUOUS', cleanup_complete=False,
                              pending_phase='finish', execution=dict(
                                  status='completed',
                                  execution_id=completed['materialization_execute']['receipt']['value']['execution_id']),
                              output=dict(status='not_refreshed', ports=[]))
                events[events.index(checkpoint)] = dict(
                    phase='completed', action_key='node.apply', operation_id=operation, session_id=admission['session_id'],
                    outcome=dict(status='AMBIGUOUS', cleanup_complete=False, action_key='node.apply',
                                 operation_id=operation, output=result))
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_finish_receipt_must_follow_its_own_launch_boundary(self):
        for defect in ('foreign node', 'foreign signature', 'foreign session', 'late launch', 'repeated launch'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                _, completed = prepend_code_javascript(events)
                finish = completed['finish']
                index = events.index(finish)
                prepared = events[index - 1]
                if defect == 'foreign node':
                    prepared['receipt']['before_node'] = identity('another-node')
                elif defect == 'foreign signature':
                    prepared['signature'] = 'another-signature'
                elif defect == 'foreign session':
                    prepared['session_id'] = 'another-profile'
                elif defect == 'late launch':
                    events.insert(index, events.pop(index - 1))
                else:
                    events.insert(index, copy.deepcopy(prepared))
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_final_execute_receipt_must_precede_read_and_checkpoint(self):
        case, expected, events, replies = union_evidence()
        admission, completed = prepend_code_javascript(events)
        checkpoint = next(event for event in events if event['operation_id'] == admission['operation_id']
                          and event['phase'] == 'node_checkpoint')
        receipt = completed['execute']
        events.remove(receipt)
        events.insert(events.index(checkpoint) + 1, receipt)
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_declared_javascript_materialization_skips_preserve_complete_tree_evidence(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                baseline = runner.audit_stage1_trees(case, expected, events, replies)
                prepend_declared_javascript(events)
                self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_declared_javascript_execute_requires_its_materialization_receipts(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            for defect in ('missing pair', 'verified pair'):
                with self.subTest(name=name, defect=defect):
                    case, expected, events, replies = tree_evidence(name)
                    _, completed = prepend_declared_javascript(events)
                    for phase in ('materialization_start', 'materialization_execute'):
                        if defect == 'missing pair':
                            events.remove(completed[phase])
                        else:
                            completed[phase]['receipt']['status'] = 'verified'
                    with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                        runner.audit_stage1_trees(case, expected, events, replies)

    def test_declared_javascript_execute_cannot_disguise_a_missing_commit_as_code(self):
        for defect in ('missing commit', 'code commit'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                _, completed = prepend_declared_javascript(events)
                if defect == 'missing commit':
                    events.remove(completed['node_finish'])
                else:
                    completed['node_finish']['receipt']['value']['schema_mode'] = 'code'
                for phase in ('materialization_start', 'materialization_execute'):
                    completed[phase]['receipt']['status'] = 'verified'
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_settled_javascript_stop_before_finish_allows_a_successful_retry(self):
        for count in (1, 2):
            with self.subTest(skip_count=count):
                case, expected, events, replies = union_evidence()
                baseline = runner.audit_stage1_trees(case, expected, events, replies)
                retry, receipts = prepend_declared_javascript(events)
                retry['request']['target'].update(kind='existing', ref=receipts['target']['receipt']['value']['node'])
                retry['request']['parameters'].pop('schema_mode')
                prepend_stopped_javascript(events, count)
                self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_javascript_policy_refusal_before_execute_allows_a_successful_retry(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                baseline = runner.audit_stage1_trees(case, expected, events, replies)
                prepend_existing_declared_javascript(events)
                prepend_javascript_policy_refusal(events)
                self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_javascript_policy_refusal_before_materialization_allows_a_successful_retry(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                baseline = runner.audit_stage1_trees(case, expected, events, replies)
                prepend_code_javascript(events, existing=True)
                prepend_javascript_policy_refusal(events, 'materialization_start')
                self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_javascript_finish_refusal_after_materialization_allows_a_successful_retry(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            for existing in (False, True):
                with self.subTest(name=name, existing=existing):
                    case, expected, events, replies = tree_evidence(name)
                    baseline = runner.audit_stage1_trees(case, expected, events, replies)
                    prepend_code_retry(events)
                    prepend_javascript_policy_refusal(events, materialized=True, existing=existing)
                    self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_javascript_finish_refusal_requires_output_mapping_after_materialization(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            for existing in (False, True):
                for defect in ('missing mapping', 'before materialization', 'after finish prepared'):
                    with self.subTest(name=name, existing=existing, defect=defect):
                        case, expected, events, replies = tree_evidence(name)
                        prepend_code_retry(events)
                        prepared, _, _, _ = prepend_javascript_policy_refusal(
                            events, materialized=True, existing=existing)
                        completed = {event['receipt']['phase']: event for event in events
                                     if event['operation_id'] == prepared['operation_id']
                                     and event['phase'] == 'node_phase_completed'}
                        mapping = completed['output_mapping']
                        events.remove(mapping)
                        if defect == 'before materialization':
                            events.insert(events.index(completed['materialization_execute']), mapping)
                        elif defect == 'after finish prepared':
                            events.insert(events.index(prepared) + 1, mapping)
                        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                            runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_finish_refusal_after_materialization_requires_an_owned_stop_and_retry(self):
        for defect in ('missing materialization', 'failed materialization', 'foreign materialization',
                       'late materialization', 'foreign execution', 'wrong phase', 'dispatched callback',
                       'missing refusal', 'missing pending state', 'pending finish', 'earlier ambiguous outcome',
                       'started finish', 'completed finish', 'missing retry', 'foreign retry', 'foreign retry action',
                       'earlier ambiguous retry', 'reused execution'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                group = '41-materialization' if defect == 'reused execution' else '42'
                retry = prepend_code_retry(events, group=group)
                prepared, closed, refused, terminal = prepend_javascript_policy_refusal(events, materialized=True)
                operation = prepared['operation_id']
                materialized = next(event for event in events if event['operation_id'] == operation
                                    and event['phase'] == 'node_phase_completed'
                                    and event['receipt']['phase'] == 'materialization_execute')
                result = terminal['outcome']['output']
                if defect == 'missing materialization':
                    events.remove(materialized)
                elif defect == 'failed materialization':
                    materialized['receipt']['value']['status'] = 'failed'
                elif defect == 'foreign materialization':
                    materialized['signature'] = 'another-signature'
                elif defect == 'late materialization':
                    events.remove(materialized)
                    events.insert(events.index(prepared) + 1, materialized)
                elif defect == 'foreign execution':
                    result['execution']['execution_id'] = 'another-execution'
                elif defect == 'wrong phase':
                    closed['proof']['phase'] = refused['receipt']['proof']['phase'] = 'materialization_start'
                elif defect == 'dispatched callback':
                    closed['proof']['closed']['check_callback_dispatched'] = True
                    refused['receipt']['proof']['closed']['check_callback_dispatched'] = True
                elif defect == 'missing refusal':
                    events.remove(refused)
                elif defect == 'missing pending state':
                    result.pop('pending_phase')
                elif defect == 'pending finish':
                    result['pending_phase'] = 'finish'
                elif defect == 'earlier ambiguous outcome':
                    ambiguous = copy.deepcopy(terminal)
                    ambiguous['outcome']['status'] = 'AMBIGUOUS'
                    events.insert(events.index(prepared), ambiguous)
                elif defect in ('started finish', 'completed finish'):
                    _, completed = prepend_code_javascript([], operation=operation, group='41')
                    phases = ('finish',) if defect == 'started finish' else ('finish', 'execute')
                    events[events.index(terminal):events.index(terminal)] = [completed[phase] for phase in phases]
                elif defect == 'missing retry':
                    events = [event for event in events if event['operation_id'] != retry['operation_id']]
                elif defect in ('foreign retry', 'foreign retry action', 'earlier ambiguous retry'):
                    retry_terminal = next(event for event in events if event['operation_id'] == retry['operation_id']
                                          and event['phase'] == 'completed')
                    if defect == 'foreign retry':
                        retry_terminal['session_id'] = 'another-profile'
                    elif defect == 'foreign retry action':
                        retry_terminal['outcome']['action_key'] = 'node.read'
                    else:
                        ambiguous = copy.deepcopy(retry_terminal)
                        ambiguous['outcome']['status'] = 'AMBIGUOUS'
                        events.insert(events.index(retry) + 1, ambiguous)
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_(PHASE_RECEIPT|RECEIPT_IDENTITY)'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_code_failure_after_completed_final_execute_cannot_be_hidden_by_retry(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            with self.subTest(name=name):
                case, expected, events, replies = tree_evidence(name)
                admission, completed = prepend_code_javascript(events, operation='earlier-input', group='41')
                operation = admission['operation_id']
                events.remove(completed['read'])
                checkpoint = next(event for event in events if event['operation_id'] == operation
                                  and event['phase'] == 'node_checkpoint')
                result = dict(checkpoint['result'], status='FAILED', pending_phase=None)
                terminal = dict(phase='completed', action_key='node.apply', operation_id=operation,
                                session_id=admission['session_id'], outcome=dict(
                                    status='FAILED', cleanup_complete=True, action_key='node.apply',
                                    operation_id=operation, output=result))
                events[events.index(checkpoint)] = terminal
                runner.audit_stage1_trees(case, expected, events, replies)
                retry = []
                prepend_code_retry(retry)
                index = events.index(terminal) + 1
                events[index:index] = retry
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_materialization_refusal_requires_its_own_journal_evidence(self):
        for defect in ('missing prepare', 'missing close', 'missing refusal', 'missing all',
                       'wrong phase', 'foreign operation', 'foreign profile', 'reversed',
                       'lost terminal', 'ambiguous terminal', 'pending', 'execution', 'output'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                prepend_code_javascript(events, existing=True)
                prepared, closed, refused, terminal = prepend_javascript_policy_refusal(events, 'materialization_start')
                if defect == 'missing prepare':
                    events.remove(prepared)
                elif defect == 'missing close':
                    events.remove(closed)
                elif defect == 'missing refusal':
                    events.remove(refused)
                elif defect == 'missing all':
                    for event in (prepared, closed, refused):
                        events.remove(event)
                elif defect == 'wrong phase':
                    closed['proof']['phase'] = 'finish'
                    refused['receipt']['proof']['phase'] = 'finish'
                elif defect == 'foreign operation':
                    closed['operation_id'] = 'prepare-input'
                elif defect == 'foreign profile':
                    prepared['session_id'] = 'another-profile'
                elif defect == 'reversed':
                    events.remove(refused)
                    events.insert(events.index(closed), refused)
                elif defect == 'lost terminal':
                    events.remove(terminal)
                elif defect == 'ambiguous terminal':
                    terminal['outcome']['status'] = 'AMBIGUOUS'
                elif defect == 'pending':
                    terminal['outcome']['output']['pending_phase'] = 'materialization_start'
                elif defect == 'execution':
                    terminal['outcome']['output']['execution'].update(status='completed', execution_id='41')
                else:
                    terminal['outcome']['output']['output']['ports'] = [{'port': 0}]
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_declared_finish_refusal_requires_its_boundary_with_either_terminal_error(self):
        for name in ('trees-joindatatree', 'trees-uniontree'):
            for existing in (False, True):
                for reported_in in ('both', 'outcome', 'output'):
                    with self.subTest(name=name, existing=existing, reported_in=reported_in):
                        case, expected, events, replies = tree_evidence(name)
                        baseline = runner.audit_stage1_trees(case, expected, events, replies)
                        prepend_existing_declared_javascript(events)
                        prepared, closed, refused, terminal = prepend_javascript_policy_refusal(events, existing=existing)
                        outcome = terminal['outcome']
                        if reported_in == 'output':
                            del outcome['error']
                        elif reported_in == 'outcome':
                            del outcome['output']['error']
                        self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)
                        for event in (prepared, closed, refused):
                            events.remove(event)
                        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                            runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_finish_refusal_requires_its_own_ordered_closed_read_and_receipt(self):
        for defect in ('missing close', 'missing refusal', 'receipt id', 'operation', 'signature', 'profile',
                       'before node', 'owner', 'deadline', 'settings', 'discard', 'callback', 'proof mismatch',
                       'reversed', 'duplicate prepare', 'lost terminal', 'ambiguous terminal'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                prepend_existing_declared_javascript(events)
                prepared, closed, refused, terminal = prepend_javascript_policy_refusal(events)
                receipt = refused['receipt']
                if defect == 'missing close':
                    events.remove(closed)
                elif defect == 'missing refusal':
                    events.remove(refused)
                elif defect == 'receipt id':
                    receipt['receipt_id'] = 'another-operation:finish'
                elif defect == 'operation':
                    closed['operation_id'] = 'another-operation'
                elif defect == 'signature':
                    refused['signature'] = 'another-signature'
                elif defect == 'profile':
                    closed['session_id'] = 'another-profile'
                elif defect == 'before node':
                    receipt['before_node'] = identity('another-node')
                elif defect == 'owner':
                    receipt['proof']['closed']['owner']['node_id'] = 'another-node'
                elif defect == 'deadline':
                    receipt['proof']['closed']['deadline'] += 1
                elif defect == 'settings':
                    receipt['settings_unchanged'] = False
                elif defect == 'discard':
                    receipt['proof']['closed']['source_read_discard_verified'] = False
                elif defect == 'callback':
                    receipt['proof']['closed']['check_callback_dispatched'] = True
                elif defect == 'proof mismatch':
                    closed['proof']['closed']['read_id'] += 1
                elif defect == 'reversed':
                    events.remove(closed)
                    events.insert(events.index(prepared), closed)
                elif defect == 'duplicate prepare':
                    events.insert(events.index(prepared), copy.deepcopy(prepared))
                elif defect == 'lost terminal':
                    events.remove(terminal)
                else:
                    terminal['outcome']['status'] = 'AMBIGUOUS'
                if defect in ('owner', 'deadline', 'discard', 'callback'):
                    closed['proof'] = copy.deepcopy(receipt['proof'])
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_finish_refusal_cannot_coexist_with_an_execute_in_the_same_operation(self):
        case, expected, events, replies = union_evidence()
        prepend_existing_declared_javascript(events)
        _, _, refused, terminal = prepend_javascript_policy_refusal(events)
        _, completed = prepend_declared_javascript([], operation=refused['operation_id'], group='41')
        for phase in ('finish', 'execute'):
            events.insert(events.index(terminal), completed[phase])
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_released_javascript_output_mapping_allows_a_successful_retry(self):
        case, expected, events, replies = union_evidence()
        baseline = runner.audit_stage1_trees(case, expected, events, replies)
        prepend_declared_javascript(events)
        admission, _, terminal = prepend_stopped_javascript(events, 2)
        result = terminal['outcome']['output']
        result.update(checkpoint_kind='local_node_released', released_phase='output_mapping')
        release = dict(terminal, phase='node_operation_released', signature=admission['signature'],
                       receipt=dict(phase='output_mapping',
                                    receipt_id=admission['operation_id'] + ':output_mapping',
                                    proof=dict(verified=True, cleanup_complete=True, node_context=result['node'])),
                       result=result)
        release.pop('outcome')
        events[events.index(terminal)] = release
        self.assertEqual(runner.audit_stage1_trees(case, expected, events, replies), baseline)

    def test_ambiguous_javascript_outcome_after_execute_is_not_a_clean_stop(self):
        case, expected, events, replies = union_evidence()
        admission, _ = prepend_declared_javascript(events)
        operation = admission['operation_id']
        checkpoint = next(event for event in events if event['operation_id'] == operation
                          and event['phase'] == 'node_checkpoint')
        events[events.index(checkpoint)] = dict(
            phase='completed', action_key='node.apply', operation_id=operation,
            session_id=admission['session_id'], outcome=dict(
                status='AMBIGUOUS', effect_possible=True, cleanup_complete=False))
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_stopped_javascript_receipts_cannot_prove_the_retry(self):
        case, expected, events, replies = union_evidence()
        _, completed = prepend_declared_javascript(events)
        _, _, terminal = prepend_stopped_javascript(events, 0)
        for phase in ('materialization_start', 'materialization_execute'):
            receipt = completed[phase]
            events.remove(receipt)
            receipt.update(operation_id=terminal['operation_id'], signature='stopped-input-signature')
            receipt['receipt']['receipt_id'] = terminal['operation_id'] + ':' + phase
            events.insert(events.index(terminal), receipt)
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_unsettled_or_foreign_javascript_stop_cannot_allow_the_retry(self):
        for defect in ('missing terminal', 'ambiguous', 'successful', 'unconfirmed cleanup',
                       'unsettled phase', 'foreign profile', 'foreign operation', 'foreign node',
                       'possible launch', 'after terminal'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                prepend_declared_javascript(events)
                admission, completed, terminal = prepend_stopped_javascript(events, 2)
                outcome = terminal['outcome']
                result = outcome['output']
                if defect == 'missing terminal':
                    events.remove(terminal)
                elif defect in ('ambiguous', 'successful'):
                    outcome['status'] = result['status'] = {'ambiguous': 'AMBIGUOUS', 'successful': 'SUCCEEDED'}[defect]
                elif defect == 'unconfirmed cleanup':
                    result['cleanup_complete'] = False
                elif defect == 'unsettled phase':
                    result['pending_phase'] = 'output_mapping'
                elif defect == 'foreign profile':
                    terminal['session_id'] = 'another-profile'
                elif defect == 'foreign operation':
                    result['operation_id'] = 'another-operation'
                elif defect == 'foreign node':
                    result['node'] = identity('another-node')
                elif defect == 'possible launch':
                    events.insert(events.index(terminal), dict(
                        completed['finish'], phase='node_phase_prepared', receipt=dict(
                            phase='finish', receipt_id=admission['operation_id'] + ':finish', effect_possible=True)))
                else:
                    events.remove(terminal)
                    events.insert(events.index(completed['materialization_start']), terminal)
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_execute_failure_or_stop_is_still_counted_as_a_real_attempt(self):
        for status, verification in (('failed', 'failure_verified'), ('cancelled', 'stop_verified')):
            with self.subTest(status=status):
                case, expected, events, replies = union_evidence()
                prepend_declared_javascript(events)
                admission, completed = prepend_declared_javascript(events, operation='earlier-input', group='41')
                value = completed['execute']['receipt']['value']
                value.update(status=status, **{verification: True})
                checkpoint = next(event for event in events if event['operation_id'] == admission['operation_id']
                                  and event['phase'] == 'node_checkpoint')
                checkpoint['result'].update(status='FAILED', execution=dict(
                    status=status, execution_id=value['execution_id'], **{verification: True}))
                events.remove(completed['read'])
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_materialization_skip_rejects_an_inapplicable_request_or_phase(self):
        for defect in ('tree', 'other node type', 'other phase', 'code request', 'code commit',
                       'done request', 'possible effect', 'materialization required', 'dispatched', 'reversed'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                admission, completed = prepend_declared_javascript(events)
                start = completed['materialization_start']
                if defect in ('tree', 'other node type'):
                    node_type = 'trees.union' if defect == 'tree' else 'programming.python'
                    admission['request']['target']['type'] = node_type
                    completed['target']['receipt']['value']['target']['node']['type'] = node_type
                elif defect == 'other phase':
                    start['receipt'].update(phase='configure', receipt_id='prepare-input:configure')
                elif defect == 'code request':
                    admission['request']['parameters']['schema_mode'] = 'code'
                elif defect == 'code commit':
                    completed['node_finish']['receipt']['value']['schema_mode'] = 'code'
                elif defect == 'done request':
                    admission['request']['finish'] = 'done'
                elif defect == 'possible effect':
                    start['receipt']['value']['effect_possible'] = True
                elif defect == 'materialization required':
                    start['receipt']['value']['materialization_required'] = True
                elif defect == 'dispatched':
                    events.insert(events.index(start), dict(start, phase='node_phase_prepared'))
                else:
                    events.remove(start)
                    events.insert(events.index(completed['finish']), start)
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_materialization_skip_rejects_foreign_receipt_node_execution_or_profile(self):
        for defect in ('receipt id', 'signature', 'node', 'execution', 'process group', 'phase profile', 'operation profile'):
            with self.subTest(defect=defect):
                case, expected, events, replies = union_evidence()
                admission, completed = prepend_declared_javascript(events)
                start = completed['materialization_start']
                if defect == 'receipt id':
                    start['receipt']['receipt_id'] = 'another-op:materialization_start'
                elif defect == 'signature':
                    start['signature'] = 'other-signature'
                elif defect == 'node':
                    completed['finish']['receipt']['value']['execution_group']['node'] = identity('another-node')
                elif defect == 'execution':
                    completed['execute']['receipt']['value']['execution_id'] = 'document:root:100'
                elif defect == 'process group':
                    completed['execute']['receipt']['value']['group_id'] = '100'
                elif defect == 'phase profile':
                    start['session_id'] = 'another-profile'
                else:
                    for event in events:
                        if event['operation_id'] == admission['operation_id']:
                            event['session_id'] = 'another-profile'
                with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_(PHASE_RECEIPT|RECEIPT_IDENTITY)'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_javascript_skip_requires_both_receipts_and_native_commit_and_execute_proof(self):
        for missing in ('admission', 'target', 'node_finish', 'materialization_start', 'materialization_execute',
                        'finish', 'execute', 'receipt value'):
            with self.subTest(missing=missing):
                case, expected, events, replies = union_evidence()
                admission, completed = prepend_declared_javascript(events)
                if missing == 'receipt value':
                    completed['materialization_start']['receipt'].pop('value')
                else:
                    events.remove(admission if missing == 'admission' else completed[missing])
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PHASE_RECEIPT'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_calculator_rejects_an_identical_tree_from_another_node_with_original_still_present(self):
        case, expected, events, replies = tree_evidence('trees-calculatortree')
        expected['tree_stage1']['source_identity'] = dict(node_id='original-source', port_guid='original-source-port')
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_calculator_rejects_reexecution_without_the_native_scratch_edit(self):
        case, expected, events, replies = tree_evidence('trees-calculatortree')
        expected['tree_stage1']['source_identity'] = dict(node_id='source', port_guid='source-port')
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_CALCULATOR_EDITOR_UNVERIFIED'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_cold_calculator_checks_the_seed_even_if_warm_evidence_selected_a_substitute(self):
        _, expected, events, _ = tree_evidence('trees-calculatortree')
        contract = expected['tree_stage1']
        contract['source_identity'] = dict(node_id='original-source', port_guid='original-source-port')
        contract['saved'] = dict(target=dict(node_id='calculator', port_guid='calculator-port'),
                                 inputs=[dict(node_id='source', port_guid='source-port')])
        graph = next(event['target_state']['final_graph'] for event in events if 'target_state' in event)
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED'):
            runner.stage1_cold_tree_reads(graph, expected)
        graph['links'][0]['source'] = 'original-source'
        contract['saved']['inputs'] = [contract['source_identity']]
        self.assertEqual(runner.stage1_cold_tree_reads(graph, expected)[0]['port_guid'], 'original-source-port')

    def test_three_native_executions_prove_the_ordered_replacements(self):
        case, expected, events, replies = union_evidence()
        proof = runner.audit_stage1_trees(case, expected, events, replies)
        self.assertEqual(proof['target'], {'node_id': 'union', 'port_guid': 'union-port'})
        self.assertEqual([x['node_id'] for x in proof['inputs']], ['User', 'Client', 'Repeat'])

    def test_union_input_native_reads_do_not_have_to_be_delivered_to_the_model(self):
        case, expected, events, replies = union_evidence()
        shown = [(line, reply) for line, reply in replies
                 if reply.get('node', {}).get('node_id') in (None, 'union')]
        proof = runner.audit_stage1_trees(case, expected, events, shown)
        self.assertEqual([x['node_id'] for x in proof['inputs']], ['User', 'Client', 'Repeat'])

    def test_union_requires_a_fresh_input_read_after_source_reexecution(self):
        for phase in (0, 1, 2):
            with self.subTest(phase=phase):
                case, expected, events, replies = tree_evidence(
                    'trees-uniontree', source_rerun=(phase, 'Client', 'none'))
                with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_FULL_READ: Client'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_union_requires_the_refreshed_input_before_the_target_launch(self):
        case, expected, events, replies = tree_evidence('trees-uniontree', source_rerun=(1, 'Client', 'inline'))
        proof = runner.audit_stage1_trees(case, expected, events, replies)
        self.assertIn({'node_id': 'Client', 'port_guid': 'Client-port'}, proof['inputs'])

        refreshed = [event for event in events if event['phase'] == 'node_checkpoint'
                     and event['result']['node']['node_id'] == 'Client'][-1]
        read = next(event for event in events if event['operation_id'] == refreshed['operation_id']
                    and event.get('receipt', {}).get('phase') == 'read')
        second_union = replies[-3][1]['operation_id']
        launch = next(event for event in events if event['operation_id'] == second_union
                      and event['phase'] == 'node_phase_prepared')
        events.remove(read)
        events.remove(refreshed)
        after_launch = events.index(launch) + 1
        events[after_launch:after_launch] = [read, refreshed]
        with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_FULL_READ: Client'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_union_accepts_a_separate_read_only_receipt_for_the_latest_execution(self):
        for read_mode in ('existing', 'both'):
            with self.subTest(read_mode=read_mode):
                case, expected, events, replies = tree_evidence('trees-uniontree', source_rerun=(1, 'Client', read_mode))
                proof = runner.audit_stage1_trees(case, expected, events, replies)
                self.assertIn({'node_id': 'Client', 'port_guid': 'Client-port'}, proof['inputs'])

                original, _, reread = [reply for _, reply in replies if reply.get('node', {}).get('node_id') == 'Client']
                stale_id = original['execution']['execution_id']
                reread['execution']['execution_id'] = stale_id
                reread['output']['ports'][0]['execution_id'] = stale_id
                for event in events:
                    if (event['operation_id'] == reread['operation_id'] and event['phase'] == 'node_phase_completed'
                            and event['receipt']['phase'] in ('finish', 'execute', 'read')):
                        event['receipt']['value']['execution_id'] = stale_id
                with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_FULL_READ: Client'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_join_input_native_reads_do_not_have_to_be_delivered_to_the_model(self):
        case, expected, events, replies = tree_evidence('trees-joindatatree')
        shown = [(line, reply) for line, reply in replies
                 if reply.get('node', {}).get('node_id') in (None, 'join')]
        proof = runner.audit_stage1_trees(case, expected, events, shown)
        self.assertEqual(proof, {
            'target': {'node_id': 'join', 'port_guid': 'join-port'},
            'inputs': [{'node_id': name, 'port_guid': name + '-port'}
                       for name in ('main.csv', 'attached.csv')],
        })

    def test_join_rejects_a_native_read_receipt_from_another_execution(self):
        case, expected, events, replies = tree_evidence('trees-joindatatree')
        main, attached = [reply for _, reply in replies[:2]]
        read = next(event['receipt']['value'] for event in events
                    if event['operation_id'] == main['operation_id'] and event.get('receipt', {}).get('phase') == 'read')
        read['execution_id'] = attached['execution']['execution_id']
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_NATIVE_READ'):
            runner.audit_stage1_trees(case, expected, events, replies[2:])

    def test_join_requires_both_native_inputs_in_the_target_profile(self):
        for defect in ('missing checkpoint', 'foreign profile'):
            with self.subTest(defect=defect):
                case, expected, events, replies = tree_evidence('trees-joindatatree')
                attached = next(reply['operation_id'] for _, reply in replies if reply.get('node', {}).get('node_id') == 'attached.csv')
                evidence = [event for event in events if event['operation_id'] == attached]
                if defect == 'missing checkpoint':
                    events.remove(evidence[-1])
                else:
                    for event in evidence:
                        event['session_id'] = 'other-profile'
                with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_FULL_READ: attached.csv'):
                    runner.audit_stage1_trees(case, expected, events, replies[2:])

    def test_join_rejects_a_substituted_input_port_in_the_second_mode(self):
        case, expected, events, replies = tree_evidence('trees-joindatatree')
        graph = [event['target_state']['final_graph'] for event in events if 'target_state' in event][-1]
        graph['links'][1]['output'] = 1
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SOURCE_PORT'):
            runner.audit_stage1_trees(case, expected, events, replies[2:])

    def test_join_requires_full_native_inputs_and_both_delivered_outputs(self):
        case, expected, events, replies = tree_evidence('trees-joindatatree')
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_FULL_READ'):
            runner.audit_stage1_trees(case, expected, events, replies[2:-2] + replies[-1:])

        main = replies[0][1]['output']['ports'][0]['tree']
        exact = next(item for item in main['instances'] if item.get('value') == '9007199254740993')
        exact['value'] = '9007199254740992'
        with self.assertRaisesRegex(AssertionError, r'STAGE1_TREE_FULL_READ: main.csv: STAGE1_TREE_INSTANCES'):
            runner.audit_stage1_trees(case, expected, events, replies[2:])

    def test_union_reports_missing_native_input_metadata(self):
        case, expected, events, replies = union_evidence()
        read = next(event['outcome'] for event in events if event['phase'] == 'node_port_output_read'
                    and event['outcome']['node_context']['node_id'] == 'Client')
        rank = next(field for field in read['union_tree_metadata']['fields'] if field['path'] == '/details/rank')
        rank.pop('DefaultUsageType')
        with self.assertRaisesRegex(AssertionError, r'Client: STAGE1_TREE_SCHEMA: /details/rank native purpose'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_union_rejects_a_changed_native_port_on_a_retained_source(self):
        case, expected, events, replies = tree_evidence('trees-uniontree', refreshed_source='Client')
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SOURCE_CHANGED'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_absent_read_and_foreign_execution_cannot_prove_a_phase(self):
        case, expected, events, replies = union_evidence()
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_FULL_READ'):
            runner.audit_stage1_trees(case, expected, events, replies[:-3] + replies[-2:])
        bad = copy.deepcopy(events)
        next(event for event in bad if event.get('receipt', {}).get('phase') == 'execute')['receipt']['value']['execution_id'] = 'foreign'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_NATIVE_READ'):
            runner.audit_stage1_trees(case, expected, bad, replies)

    def test_a_hidden_execute_without_a_model_read_is_still_counted(self):
        case, expected, events, replies = union_evidence()
        last_operation = events[-1]['operation_id']
        for event in copy.deepcopy(events):
            if event['operation_id'] != last_operation:
                continue
            event['operation_id'] = 'extra-execute'
            if 'receipt' in event:
                event['receipt']['receipt_id'] = 'extra-execute:' + event['receipt']['phase']
            if 'result' in event:
                event['result']['operation_id'] = 'extra-execute'
            events.append(event)
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_EXECUTION_COUNT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_cold_join_refuses_a_main_link_without_unique_native_identity(self):
        case, expected, events, replies = tree_evidence('trees-joindatatree')
        expected['tree_stage1']['saved'] = runner.audit_stage1_trees(case, expected, events, replies)
        graph = [event['target_state']['final_graph'] for event in events if 'target_state' in event][-1]
        edge_guid = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        main, attached = graph['links']
        attached['native_link_guid'] = edge_guid
        for invalid in (None, 'logical-link-id', edge_guid.upper()):
            with self.subTest(invalid=invalid):
                if invalid is not None:
                    main['native_link_guid'] = invalid
                with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_JOIN_MAIN_EDGE'):
                    runner.stage1_cold_tree_reads(graph, expected)

    def test_warm_and_cold_reject_source_role_substitution(self):
        case, expected, events, replies = union_evidence()
        graphs = [event['target_state']['final_graph'] for event in events if 'target_state' in event]
        expected['tree_stage1']['saved'] = runner.audit_stage1_trees(case, expected, events, replies)
        cold = copy.deepcopy(graphs[-1])
        cold['document_id'] = 'opened'
        cold['workflow_ref']['workflow_id'] = 'cold-workflow'
        for node in cold['nodes']:
            node['ref'].update(document_id='opened', workflow_id='cold-workflow')
        plans = runner.stage1_cold_tree_reads(cold, expected)
        self.assertEqual([plan['node']['node_id'] for plan in plans], ['User', 'Client', 'Repeat', 'union'])
        cold['links'][2]['source'] = 'Root'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SAVED_INPUTS'):
            runner.stage1_cold_tree_reads(cold, expected)
        graphs[-1]['links'][2]['source'] = 'Root'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_NATIVE_EDGE'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_a_prelaunch_refusal_is_distinct_from_an_unresolved_finish(self):
        case, expected, events, replies = union_evidence()
        events.append(dict(phase='node_apply_prepared', operation_id='additional', signature='extra',
                           request={'target': {'type': 'trees.union'}, 'finish': 'execute'}))
        runner.audit_stage1_trees(case, expected, events, replies)
        events.append(dict(phase='node_phase_prepared', operation_id='additional', signature='extra',
                           receipt=dict(phase='finish', receipt_id='additional:finish')))
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_EXECUTION_COUNT'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_a_same_shaped_read_from_another_session_is_not_evidence(self):
        case, expected, events, replies = union_evidence()
        second_phase = replies[-3][1]['operation_id']
        for event in events:
            if event['operation_id'] == second_phase:
                event['session_id'] = 'other-profile'
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_EXECUTION_OWNER'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_save_receipt_must_identify_the_checked_package(self):
        case, expected, events, replies = union_evidence()
        replies[-1][1]['output'].pop('path')
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_SAVE_MISSING'):
            runner.audit_stage1_trees(case, expected, events, replies)

class UnionMetadataTests(unittest.TestCase):
    def test_native_client_zero_pair_validates_unchanged_tree(self):
        tree = runner.expected_for(runner.scenario('trees-uniontree'), '/test/tree.lgp')['tree_stage1']['sources']['Client']
        port = tree_port(tree)
        rank = next(field for field in tree['schema'] if field['path'] == '/details/rank')
        rank['purpose'] = 'unspecified'
        for field in port['tree']['schema']:
            field.pop('data_kind', None)
            field.pop('purpose', None)
        metadata = {'fields': [
            dict(path='/tag', DataKind=2, UsageType=0, DefaultUsageType=0),
            dict(path='/details/rank', DataKind=2, UsageType=0, DefaultUsageType=0),
        ]}
        runner.check_tree(port, {'stage1_tree': tree}, union_metadata=metadata)
        self.assertEqual(next(cell['value'] for cell in port['tree']['instances'] if cell['path'] == '/details/rank'), '0')

    def test_warm_output_needs_the_private_read_even_with_the_same_delivered_tree(self):
        case, expected, events, replies = union_evidence()
        events = [event for event in events if event['phase'] != 'node_port_output_read']
        with self.assertRaisesRegex(AssertionError, 'STAGE1_TREE_PRIVATE_READ'):
            runner.audit_stage1_trees(case, expected, events, replies)

    def test_native_client_rank_rejects_non_integer_or_incomplete_purpose(self):
        for changes in ({'UsageType': None}, {'UsageType': False}, {'UsageType': '0'},
                        {'UsageType': 0.0}, {'UsageType': 3}, {'DefaultUsageType': 99}, {}):
            with self.subTest(changes=changes):
                case, expected, events, replies = union_evidence()
                read = next(event['outcome'] for event in events if event['phase'] == 'node_port_output_read'
                            and event['outcome']['node_context']['node_id'] == 'Client')
                rank = next(field for field in read['union_tree_metadata']['fields'] if field['path'] == '/details/rank')
                if changes:
                    rank.update(changes)
                else:
                    rank.pop('UsageType')
                with self.assertRaisesRegex(AssertionError, r'Client: STAGE1_TREE_SCHEMA: /details/rank native purpose'):
                    runner.audit_stage1_trees(case, expected, events, replies)

    def test_warm_private_metadata_refuses_detached_or_ambiguous_evidence(self):
        for change in ('session', 'operation', 'owner', 'port', 'execution', 'edge', 'output', 'duplicate', 'late'):
            with self.subTest(change=change):
                case, expected, events, replies = union_evidence()
                event = next(event for event in events if event['phase'] == 'node_port_output_read'
                             and event['outcome']['node_context']['node_id'] == 'Client')
                outcome = event['outcome']
                if change == 'session':
                    event['session_id'] = 'another-session'
                elif change == 'operation':
                    event['operation_id'] = 'another-operation'
                elif change == 'owner':
                    outcome['node_context']['node_id'] = 'User'
                elif change == 'port':
                    outcome['output']['port_guid'] = 'another-port'
                elif change == 'execution':
                    outcome['output']['execution_id'] = 'old-execution'
                elif change == 'edge':
                    outcome['union_tree_metadata']['edge_guid'] = 'another-edge'
                elif change == 'output':
                    outcome['output']['tree']['instances'][0]['children'] = []
                elif change == 'duplicate':
                    events.insert(events.index(event), copy.deepcopy(event))
                else:
                    events.remove(event)
                    events.append(event)
                with self.assertRaisesRegex(AssertionError, r'Client: STAGE1_TREE_PRIVATE_READ'):
                    runner.audit_stage1_trees(case, expected, events, replies)
