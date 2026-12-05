import copy
from contextlib import closing, redirect_stdout
import csv
from datetime import datetime, timezone
from hashlib import sha256
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import types
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('run_check', Path(__file__).resolve().parents[1] / 'run-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def complete_read_port():
    return dict(port=0, row_count=3, sample_rows=3, sample_complete=True, fresh=True,
                precision=dict(numbers_verified=True),
                schema=[dict(name=name, label=name, type='integer') for name in ('RowID', 'Amount')],
                sample=[[dict(type='integer', value=str(v), is_null=False) for v in (i, i*2)] for i in (1, 2, 3)])


class RunCheckTests(unittest.TestCase):
    def test_enrich_cold_columns_by_name_is_scoped_and_strict(self):
        expected = runner.expected_for(runner.scenario('enrich-data-left'), '/test/enrich.lgp')
        before = copy.deepcopy(expected)
        cold = runner.cold_columns_by_name(expected, 'enrich-data-left')
        self.assertEqual(expected, before)
        self.assertEqual(cold['outputs'][0], {**expected['outputs'][0], 'column_order': 'any'})
        for scenario in ['enrich-data-composite', 'enrich-three-lookups', 'logreg-enter', None]:
            self.assertEqual(runner.cold_columns_by_name(expected, scenario), before)
        matcher = """
import {parseExpectedOutputs,matchExpectedOutputs} from './scripts/node-acceptance/expected-outputs.mjs';
import assert from 'node:assert/strict';
let text='';for await(const chunk of process.stdin)text+=chunk;
const {expected,cold}=JSON.parse(text),want=parseExpectedOutputs(cold).outputs;
const output=want[0],columns=output.columns;
const indices=[1,0,...columns.slice(2).map((_,i)=>i+2)];
const a={node:{node_id:'enrich'},type:output.output_node_type,output_port:0,data:{
 schema:indices.map(i=>({...columns[i],label:columns[i].label??columns[i].name})),
 row_count:output.rows.length,sample_complete:true,precision:{numbers_verified:true},
 sample:output.rows.map(row=>indices.map(i=>({type:columns[i].type,is_null:row[columns[i].name]===null,
  value:columns[i].type==='integer'&&row[columns[i].name]!==null?String(row[columns[i].name]):row[columns[i].name]})))}};
assert.equal(matchExpectedOutputs([a],want).length,1);
assert.throws(()=>matchExpectedOutputs([a],parseExpectedOutputs(expected).outputs),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
for(const change of [d=>{d.schema.pop();d.sample.forEach(r=>r.pop());},
 d=>{d.schema.push({name:'Extra',label:'Extra',type:'string'});d.sample.forEach(r=>r.push({type:'string',is_null:false,value:'x'}));},
 d=>d.schema[1].name='Other',d=>d.schema[1].name=d.schema[0].name,
 d=>d.schema[0].type='string',d=>d.sample[0][0].type='string',
 d=>d.sample[0][0].value='99',d=>d.row_count--,d=>d.sample.pop()]){
 const bad=structuredClone(a);change(bad.data);
 assert.throws(()=>matchExpectedOutputs([bad],want),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
}
"""
        result = subprocess.run(['node', '--input-type=module', '-e', matcher], cwd=runner.REPO,
                                input=json.dumps(dict(expected=expected, cold=cold)), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_rest_error_descriptions_reads_native_three_field_port(self):
        case = runner.scenario('rest-error-descriptions')
        self.assertEqual(case['input_files'], ['response.json'])
        self.assertEqual(case['prompt'].name, 'task-error-descriptions.md')
        self.assertIsNone(case['base'])
        expected = runner.expected_for(case, '/own/codes.lgp')
        output = expected['outputs'][0]
        self.assertEqual(output['output_node_type'], 'integration.rest_request')
        self.assertEqual(output['output_port'], 1)
        self.assertEqual([c['name'] for c in output['columns']], ['RequestID', 'ErrorCode', 'HttpStatusCode'])
        self.assertEqual([c['type'] for c in output['columns']], ['integer'] * 3)
        self.assertEqual(output['rows'], [{'RequestID': 0, 'ErrorCode': 0, 'HttpStatusCode': 200}])
        self.assertEqual(output['export_destination'], 'service-codes.csv')
        result = subprocess.run([sys.executable, '-B', case['oracle'], '--check', '--case', 'error-descriptions'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_rest_error_descriptions_consumes_export_hint_before_native_cold(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder, workspace, profile = root/'stage', root/'workspace', root/'profile'
            folder.mkdir(); workspace.mkdir(); (profile/'config').mkdir(parents=True)
            runner.write(profile/'config/loginom-ai-agent.json', {})
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
            def phase(name, *args, **kwargs):
                if name == 'model': raise InterruptedError
            with patch.object(instance, 'phase', side_effect=phase), patch.object(runner, 'daemon_pid', return_value=1):
                with self.assertRaises(InterruptedError):
                    instance.model('rest-error-descriptions', folder, profile, workspace, '/own/run.lgp',
                                   {'package_directory':'/own/'}, root/'build')
            expected = runner.read(folder/'expected.json')
            original = runner.expected_for(runner.scenario('rest-error-descriptions'), '/own/run.lgp')
            original['outputs'][0].pop('export_destination')
            self.assertEqual(expected, original)
            self.assertIn('/own/' + root.name + '-' + folder.parent.name + '-service-codes.csv', (folder/'task.md').read_text())

    def test_rest_content_types_keeps_plain_xml_bodies_in_two_rows(self):
        case = runner.scenario('rest-content-types')
        self.assertEqual(case['input_files'], ['content-types.csv'])
        self.assertEqual(case['prompt'].name, 'task-content-types.md')
        self.assertIsNone(case['base'])
        expected = runner.expected_for(case, '/own/media.lgp')
        self.assertEqual(expected['package_path'], '/own/media.lgp')
        self.assertEqual(len(expected['outputs'][0]['rows']), 2)
        self.assertEqual([r['ContentType'] for r in expected['outputs'][0]['rows']],
                         ['text/plain', 'application/xml'])
        self.assertEqual(expected['outputs'][0]['rows'][1]['Body'], '<order amount="17">Привет</order>')
        self.assertTrue(case['oracle'].is_file())

    def test_only_read_scenarios_select_persistent_transport(self):
        self.check_model_transport('openai/gpt-6.1-sol', 'medium')

    def test_selected_model_reaches_persistent_transport(self):
        self.check_model_transport('openai/gpt-6.1-terra', 'high')
        self.check_model_transport('openai/gpt-6.1-terra', '')

    def check_model_transport(self, model, variant):
        for name in ['read-no-rerun-1', 'read-wait-running-1', 'row-filter-scalar']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                folder, workspace, profile = root/'stage', root/'workspace', root/'profile'
                folder.mkdir(); workspace.mkdir(); (profile/'config').mkdir(parents=True)
                runner.write(profile/'config/loginom-ai-agent.json', {})
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
                calls = []
                def phase(phase_name, command, *args, **kwargs):
                    calls.append((phase_name, command))
                    if phase_name == 'model': raise InterruptedError
                with patch.object(instance, 'phase', side_effect=phase), patch.object(runner, 'daemon_pid', return_value=1), \
                        patch.multiple(runner, MODEL=model, VARIANT=variant):
                    with self.assertRaises(InterruptedError):
                        instance.model(name, folder, profile, workspace, '/own/run.lgp',
                                       {'package_directory':'/own/'}, root/'build')
                command = calls[-1][1]
                if name.startswith('read-'):
                    self.assertEqual(Path(command[2]).name, 'run-check-two-turn.py')
                    config = runner.read(folder/'two-turn.json')
                    self.assertEqual(config.get('model'), model)
                    self.assertEqual(config.get('variant'), variant)
                    self.assertEqual(runner.read(profile/'config/loginom-ai-agent.json')['model'], model)
                    state = runner.read(profile/'state/model.json')
                    self.assertEqual(state['variant'], {model: variant} if variant else {})
                    self.assertEqual(len(config['prompts']), 2)
                    self.assertNotIn('oracle', '\n'.join(config['prompts']))
                    self.assertIn('не перезапускай' if 'no-rerun' in name else 'не запускай', config['prompts'][1])
                    self.assertIn(root.name, str(next(workspace.glob('*-rows.csv'))))
                else:
                    self.assertEqual(command[1], 'run')
                    self.assertIn('--format', command)
                    self.assertFalse((folder/'two-turn.json').exists())

    def test_read_turn_journal_rejects_an_earlier_read_as_execute_source(self):
        self.check_read_turn_journal(wrong_source=True)

    def test_read_turn_journal_rejects_relaunch_or_changed_execution(self):
        self.check_read_turn_journal()

    def test_retained_rejects_two_successful_executes_before_matching_execution_id(self):
        self.check_read_turn_journal(kinds=('read-no-rerun',), duplicate_execute=True)

    def test_retained_execute_must_complete_by_first_final_reply(self):
        self.check_read_turn_journal(kinds=('read-no-rerun',), chronology='after-first-reply')
        for result in ('missing', 'apply', 'wait', 'other-operation', 'other-request', 'other-execution',
                       'other-owner', 'second-turn', 'pending', 'late-tool'):
            with self.subTest(result=result):
                self.check_read_turn_journal(kinds=('read-no-rerun',), chronology='tied-first-reply', retained_result=result)

    def test_cli_same_millisecond_uses_order_in_one_journal(self):
        for order in ('execute-then-read', 'read-then-execute', 'read-in-another-journal',
                      'observation-then-execute', 'execute-then-observation'):
            with self.subTest(order=order):
                self.check_read_turn_journal(kinds=('read-wait-running',), chronology=order)

    def test_read_wait_requires_a_pending_owned_child_before_execute_completes(self):
        for regression in ('late', 'early', 'completed-child', 'foreign-child', 'delayed-write', 'foreign-anchor',
                           'wrong-window', 'same-ms', 'deduplicated', 'duplicate-timeout', 'foreign-timeout', 'hidden-completed'):
            with self.subTest(regression=regression):
                self.check_read_turn_journal(kinds=('read-wait-running',), bad_pending=regression)

    def test_pending_read_observation_requires_consistent_not_started_progress(self):
        node = dict(document_id='doc', workflow_id='flow', node_id='node')
        execution = 'doc:root:1'
        condition = 'new node execution completed'
        source = dict(session_id='runtime', operation_id='execute')
        procedure = dict(source, internal_provenance='client_node_procedure_v1', action_key='node.apply', action_revision='1')
        anchor = dict(procedure, phase='node_observation_timeout', recorded_at='1970-01-01T00:00:05.010Z',
                      step=1, internal_operation_id='execute:n1', condition=condition, effect_possible=False)
        checkpoint = (3, dict(source, recorded_at='1970-01-01T00:00:08Z'))
        cases = {
            'valid': (),
            'child_error': (('child', 'error', True),),
            'child_cancellable': (('child_progress', 'can_cancel', True),),
            'child_terminal': (('child_progress', 'terminal', True),),
            'group_terminal': (('group_progress', 'terminal', True),),
            'group_not_cancellable': (('group_progress', 'can_cancel', False),),
            'group_error': (('group', 'error', True),),
            'combined_cursor': (('child', 'error', True), ('child_progress', 'can_cancel', True),
                                ('group_progress', 'terminal', True)),
        }
        for case, changes in cases.items():
            with self.subTest(case=case):
                progress = dict(verified=True, source='native_progress_record', terminal=False)
                child_progress = dict(progress, state='not_started', can_cancel=False)
                group_progress = dict(progress, state='running', can_cancel=True)
                group = dict(process_id='1', record_id='group', parent_id=None, children_loaded=True,
                             error=False, progress_state=group_progress)
                child = dict(process_id='1.1', record_id='child', parent_id='1', error=False, progress_state=child_progress,
                             owner=dict(verified=True, source='native_process_model_identity', node_id=node['node_id']))
                targets = dict(child=child, group=group, child_progress=child_progress, group_progress=group_progress)
                for target, field, value in changes:
                    targets[target][field] = value
                snapshot = dict(verified=True, show_completed=True, inventory_complete=True, root_id='root',
                                node_context=dict(node, verified=True, surface='graph'), processes=[group, child])
                sample = dict(procedure, phase='node_observation_sample', recorded_at='1970-01-01T00:00:06Z',
                              step=2, internal_operation_id='execute:n2', sample=0, attempts=1,
                              readiness=dict(condition=condition, policy='semantic_condition_v2', satisfied=False),
                              outcome=dict(status='SUCCEEDED', output=dict(node_processes=snapshot)))
                result = runner.pending_read_observations([(1, anchor), (2, sample)], checkpoint, node, execution, 5)
                self.assertEqual([row['process_id'] for row in result], [] if changes else ['1.1'])

    def test_second_read_receipt_requires_all_three_expected_rows(self):
        for output in ('partial', 'wrong-value'):
            self.check_read_turn_journal(bad_output=output)

    def check_read_turn_journal(self, wrong_source=False, *, kinds=('read-no-rerun', 'read-wait-running'),
                                bad_pending=None, bad_output=None, duplicate_execute=False, chronology=None, retained_result=None):
        for kind in kinds:
            waiting = kind == 'read-wait-running'
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as directory:
                root=Path(directory); profile=root/'profile'; profile.mkdir()
                turns=[dict(turn=t,event=e,at=a,cli_pid=123,sessionID='chat') for t,e,a in
                       [(1,'submitted',1),(1,'completed',2),(2,'submitted',5),(2,'completed',10)]]
                if waiting: turns[2]['native_execution']=dict(execution_id='doc:root:1')
                (root/'turns.jsonl').write_text(''.join(json.dumps(t)+'\n' for t in turns))
                runner.write(root/'turn-model-proof.json', dict(sessionID='chat', turns=[
                    dict(turn=n, user=dict(id=f'u{n}', time=dict(created=t)), final_completed=end,
                         assistants=[dict(id=f'{prefix}{n}', parentID=f'u{n}') for prefix in ('tool-', 'final-')])
                    for n, t, end in [(1, 1000, 4000), (2, 5000, 10000)]]))
                node=dict(document_id='doc',workflow_id='wf',node_id='node')
                def event(phase, at, **kw):
                    return dict(phase=phase,recorded_at=f'1970-01-01T00:00:0{at}Z',session_id='runtime',**kw)
                target='programming.javascript' if waiting else 'transform.filter_data'
                original=event('node_apply_prepared',1,operation_id='original',request=dict(target=dict(type=target),finish='execute'))
                read=event('node_apply_prepared',8,operation_id='read',request=dict(target=dict(type=target),finish='done',mode='read_existing_output',
                           parameters=dict(source_operation_id='original')))
                completed=event('node_checkpoint',9,operation_id='read',result=dict(status='SUCCEEDED',node=node,execution=dict(status='completed',execution_id='doc:root:1')))
                baseline=event('node_checkpoint',7 if waiting else 2,operation_id='original',result=dict(status='SUCCEEDED',node=node,execution=dict(status='completed',execution_id='doc:root:1')))
                port = complete_read_port()
                completed['result']['output'] = dict(execution_id='doc:root:1', ports=[port])
                progress = dict(verified=True, source='native_progress_record', state='running', terminal=False, can_cancel=True)
                own = dict(process_id='1.1', parent_id='1', record_id='child', error=False, progress_state=progress.copy(),
                           owner=dict(verified=True, source='native_process_model_identity', node_id='node'))
                group = dict(process_id='1', parent_id=None, record_id='group', error=False, progress_state=progress.copy())
                sibling = dict(process_id='1.2', parent_id='1', record_id='sibling', error=False, progress_state=progress.copy())
                snapshot = dict(verified=True, show_completed=True, inventory_complete=True, root_id='root',
                                node_context=dict(verified=True, surface='graph', **node), processes=[group, own, sibling])
                procedure = dict(internal_provenance='client_node_procedure_v1', action_key='node.apply', action_revision='1')
                condition = 'new node execution completed'
                anchor = event('node_observation_timeout', 5, operation_id='original', step=10, internal_operation_id='original:n10',
                               condition=condition, effect_possible=False, attempts=8, **procedure)
                anchor['recorded_at'] = '1970-01-01T00:00:05.010Z'
                pending = event('node_observation_sample',6,operation_id='original',step=11,internal_operation_id='original:n11',
                                sample=0, attempts=1, readiness=dict(condition=condition,policy='semantic_condition_v2',satisfied=False),
                                outcome=dict(status='SUCCEEDED',output=dict(node_processes=snapshot)), **procedure)
                events = [original, anchor, pending, baseline, read, completed] if waiting else [original, baseline, read, completed]
                journal=profile/'execution-events.jsonl'
                def save(): journal.write_text(''.join(json.dumps(e)+'\n' for e in events))
                save(); self.assertEqual(runner.check_read_turns(profile,root,kind),'doc:root:1')
                if chronology:
                    errors = {'after-first-reply': 'READ_RETAINED_EXECUTION_NOT_COMPLETED_BEFORE_REPLY',
                              'read-then-execute': 'READ_EXECUTION_CHANGED',
                              'read-in-another-journal': 'READ_EXECUTION_CHANGED',
                              'execute-then-observation': 'READ_SAME_EXECUTION_PENDING_NOT_OBSERVED'}
                    if chronology == 'after-first-reply':
                        baseline['recorded_at'] = '1970-01-01T00:00:04.500Z'
                    elif chronology == 'tied-first-reply':
                        baseline['recorded_at'] = '1970-01-01T00:00:04.000Z'
                        if retained_result not in ('apply', 'wait'):
                            errors[chronology] = errors['after-first-reply']
                        if retained_result != 'missing':
                            receipt = copy.deepcopy(baseline['result'])
                            operation = 'foreign' if retained_result == 'other-operation' else 'original'
                            receipt.update(result_version='user-v1', operation_id=operation, action_key='node.apply',
                                           phase='node_ready', state='settled', cleanup_complete=True)
                            if retained_result == 'other-execution': receipt['execution']['execution_id'] = 'doc:root:2'
                            if retained_result == 'other-owner': receipt['node']['node_id'] = 'foreign'
                            if retained_result == 'pending': receipt.update(state='running', status='PENDING')
                            tool = 'dock_node_apply' if retained_result == 'apply' else 'dock_node_wait'
                            args = dict(operation_id='foreign' if retained_result == 'other-request' else 'original')
                            if retained_result == 'apply': args['finish'] = 'execute'
                            part = dict(type='tool', tool=f'loginom_{tool}', sessionID='chat',
                                        messageID='tool-2' if retained_result == 'second-turn' else 'tool-1',
                                        state=dict(status='completed', input=args, output=json.dumps(receipt),
                                                   time=dict(start=3000, end=4001 if retained_result == 'late-tool' else 4000)))
                            (root/'model.stdout').write_text(json.dumps(dict(type='tool_use', sessionID='chat', part=part)) + '\n')
                    elif chronology in ('execute-then-read', 'read-then-execute', 'read-in-another-journal'):
                        baseline['recorded_at'] = read['recorded_at']
                        if chronology == 'read-then-execute':
                            events[3:5] = [read, baseline]
                        if chronology == 'read-in-another-journal':
                            other = profile/'other/execution-events.jsonl'
                            other.parent.mkdir()
                            other.write_text(''.join(json.dumps(e)+'\n' for e in (read, completed)))
                            del events[4:]
                    else:
                        pending['recorded_at'] = baseline['recorded_at']
                        if chronology == 'execute-then-observation':
                            events[2:4] = [baseline, pending]
                    save()
                    if error := errors.get(chronology):
                        with self.assertRaisesRegex(AssertionError, error):
                            runner.check_read_turns(profile, root, kind)
                    else:
                        self.assertEqual(runner.check_read_turns(profile, root, kind), 'doc:root:1')
                    continue
                if duplicate_execute:
                    prior = dict(original, operation_id='prior-execute')
                    prior_result = copy.deepcopy(baseline)
                    prior_result.update(operation_id='prior-execute', recorded_at='1970-01-01T00:00:01.250Z')
                    prior_result['result']['execution']['execution_id'] = 'doc:root:0'
                    original['recorded_at'] = '1970-01-01T00:00:01.500Z'
                    events[:0] = [prior, prior_result]
                    save()
                    with self.assertRaisesRegex(AssertionError, 'READ_EXECUTION_CHANGED'):
                        runner.check_read_turns(profile, root, kind)
                    continue
                if bad_output:
                    if bad_output == 'partial':
                        port.update(sample=port['sample'][:1], sample_rows=1, sample_complete=False)
                    else:
                        port['sample'][-1][-1]['value'] = '42'
                    save()
                    with self.assertRaisesRegex(AssertionError, 'READ_SECOND_TURN_OUTPUT'):
                        runner.check_read_turns(profile, root, kind)
                    continue
                if bad_pending:
                    proof = runner.read(root/'read-turn-proof.json')
                    self.assertEqual([row['process_id'] for row in proof['pending']], ['1.1'])
                    self.assertEqual(proof['pending'][0]['after_phase'], 'node_observation_timeout')
                    if bad_pending == 'late':
                        baseline['recorded_at'] = event('node_checkpoint', 3)['recorded_at']
                        pending['recorded_at'] = event('node_observation_sample', 7)['recorded_at']
                        events[1:4] = [baseline, anchor, pending]
                    if bad_pending == 'early':
                        pending['recorded_at'] = event('node_observation_sample', 4)['recorded_at']
                    if bad_pending == 'delayed-write':
                        anchor['recorded_at'] = event('node_observation_timeout', 4)['recorded_at']
                    if bad_pending == 'same-ms':
                        anchor['recorded_at'] = '1970-01-01T00:00:05.000Z'
                    if bad_pending in ('deduplicated', 'duplicate-timeout', 'foreign-timeout'):
                        anchor.update(phase='node_observation_sample', sample=0, attempts=1,
                                      readiness=pending['readiness'], outcome=pending['outcome'])
                        pending.update(phase='node_observation_timeout', condition=condition, effect_possible=False,
                                       step=10, internal_operation_id='original:n10', sample=1, attempts=4)
                        if bad_pending == 'duplicate-timeout': pending['sample'] = 0
                        if bad_pending == 'foreign-timeout':
                            pending['outcome'] = copy.deepcopy(pending['outcome'])
                            pending['outcome']['output']['node_processes']['processes'][1]['owner']['node_id'] = 'another-node'
                        if bad_pending == 'deduplicated':
                            save()
                            self.assertEqual(runner.check_read_turns(profile, root, kind), 'doc:root:1')
                            [evidence] = runner.read(root/'read-turn-proof.json')['pending']
                            self.assertEqual(evidence['sample_phase'], 'node_observation_timeout')
                            continue
                    if bad_pending == 'foreign-anchor':
                        anchor.update(operation_id='foreign', internal_operation_id='foreign:n10')
                    if bad_pending == 'wrong-window':
                        anchor.update(step=9, internal_operation_id='original:n9')
                    if bad_pending == 'completed-child':
                        own['progress_state'].update(state='completed', terminal=True, can_cancel=False)
                    if bad_pending == 'foreign-child':
                        own['owner']['node_id'] = 'another-node'
                    if bad_pending == 'hidden-completed':
                        snapshot['show_completed'] = False
                    (root/'read-turn-proof.json').unlink()
                    save()
                    with self.assertRaisesRegex(AssertionError, 'PENDING_NOT_OBSERVED'):
                        runner.check_read_turns(profile,root,kind)
                    self.assertFalse((root/'read-turn-proof.json').exists())
                    continue
                if wrong_source:
                    prior = copy.deepcopy(read)
                    prior.update(operation_id='prior-read', recorded_at='1970-01-01T00:00:02.500Z')
                    prior_result = copy.deepcopy(completed)
                    prior_result.update(operation_id='prior-read', recorded_at='1970-01-01T00:00:02.600Z')
                    events[1:1] = [prior, prior_result]
                    save()
                    self.assertEqual(runner.check_read_turns(profile,root,kind),'doc:root:1')
                    read['request']['parameters']['source_operation_id'] = 'prior-read'
                    (root/'read-turn-proof.json').unlink()
                    save()
                    with self.assertRaisesRegex(AssertionError, 'READ_SOURCE_OPERATION_CHANGED'):
                        runner.check_read_turns(profile,root,kind)
                    self.assertFalse((root/'read-turn-proof.json').exists())
                    continue
                read['request']['finish']='execute'; save()
                with self.assertRaisesRegex(AssertionError,'EXECUTE_REQUEST'): runner.check_read_turns(profile,root,kind)
                read['request']['finish']='done'
                if waiting:
                    snapshot['root_id']='foreign'
                    save()
                    with self.assertRaisesRegex(AssertionError,'PENDING_NOT_OBSERVED'): runner.check_read_turns(profile,root,kind)
                else:
                    baseline['result']['execution']['execution_id']='other'; save()
                    with self.assertRaisesRegex(AssertionError,'EXECUTION_CHANGED'): runner.check_read_turns(profile,root,kind)

    def test_real_pty_transport_keeps_one_process_and_chat(self):
        self.check_pty_transport('read-no-rerun')

    def test_cli_warm_csv_must_follow_second_read_from_port_zero(self):
        cases = [('read-no-rerun', variant) for variant in ('early', 'wrong-port', 'after-reply', 'wrong-bytes', 'duplicate', 'valid', 'comma')]
        cases.extend([('read-wait-running', 'valid'), ('read-wait-running', 'comma')])
        for kind, variant in cases:
            with self.subTest(kind=kind, variant=variant), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                folder, workspace, profile = root/'stage', root/'workspace', root/'profile'
                folder.mkdir(); workspace.mkdir(); (profile/'config').mkdir(parents=True)
                runner.write(profile/'config/loginom-ai-agent.json', {})
                build = root/'build'
                node_binary = build/'resources/loginom/bin/node'
                node_binary.parent.mkdir(parents=True)
                node_binary.symlink_to(shutil.which('node'))
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}

                def phase(name, *_args, **_kwargs):
                    self.assertEqual(name, 'model')
                    prompt = runner.read(folder/'two-turn.json')['prompts'][1]
                    destination = re.search(r'/owned/[\w-]+\.csv', prompt)[0]
                    self.write_cli_csv_fixture(folder, profile, destination, variant, kind)

                with patch.object(instance, 'phase', side_effect=phase), patch.object(runner, 'daemon_pid', return_value=1):
                    if variant == 'valid':
                        _, _, csv_path, delimiter = instance.model(kind, folder, profile, workspace, '/owned/run.lgp',
                                                          {'package_directory':'/owned'}, build)
                        self.assertTrue(csv_path.is_file())
                        self.assertEqual(delimiter, ';')
                        self.assertEqual(instance.current['csv'], 'PASS')
                        self.assertEqual(instance.current['two-turn'], 'PASS')
                        download = runner.read(folder/'read-turn-proof.json')['download']
                        self.assertEqual(download['verification_id'], 'download')
                    else:
                        error = 'CLI_READ_CSV_DELIMITER' if variant == 'comma' else 'CLI_CSV_ACQUISITION_UNPROVED'
                        with self.assertRaisesRegex(AssertionError, error):
                            instance.model(kind, folder, profile, workspace, '/owned/run.lgp',
                                           {'package_directory':'/owned'}, build)
                        self.assertNotEqual(instance.current.get('two-turn'), 'PASS')

    def write_cli_csv_fixture(self, folder, profile, destination, variant, kind):
        def lines(path, values):
            path.write_text(''.join(json.dumps(v)+'\n' for v in values))

        payload = b'RowID;Amount\n1;2\n2;4\n3;6\n'
        if variant == 'comma':
            payload = payload.replace(b';', b',')
        (profile/Path(destination).name).write_bytes(payload)
        runner.write(profile/'package-cleanup.json', dict(package_closed=True, logged_out=True))
        runner.write(profile/'runtime-close-test.json', dict(closed_ack=True))
        waiting = kind == 'read-wait-running'
        turns = [dict(turn=t, event=e, at=at, sessionID='chat', cli_pid=123) for t,e,at in
                 [(1,'submitted',1),(1,'completed',4),(2,'submitted',5),(2,'completed',13)]]
        if waiting:
            turns[2]['native_execution'] = dict(execution_id='doc:root:1')
        lines(folder/'turns.jsonl', turns)
        runner.write(folder/'turn-model-proof.json', dict(sessionID='chat', turns=[
            dict(turn=t, user=dict(time=dict(created=start)), final_completed=end)
            for t,start,end in [(1,1000,4000),(2,5000,12000)]]))
        owner = dict(document_id='doc', workflow_id='flow', node_id='node')
        workflow = dict(workflow_id='flow', tab_tid='tab', prefix='prefix')
        output = dict(complete_read_port(), freshness_basis='completed_execution_port_source')
        result = dict(status='SUCCEEDED', cleanup_complete=True, node=owner,
                      execution=dict(status='completed', execution_id='doc:root:1'),
                      output=dict(ports=[output], execution_id='doc:root:1'))
        save = dict(status='SUCCEEDED', action_key='package.save_checkpoint', output=dict(save_completed=True))
        lines(folder/'model.stdout', [dict(type='tool_use', sessionID='chat', part=dict(state=dict(status='completed', output=json.dumps(r))))
                                      for r in (result, save)])
        def event(at, phase, op, **extra):
            return dict(recorded_at=datetime.fromtimestamp(at, timezone.utc).isoformat(), phase=phase,
                        operation_id=op, session_id='runtime', **extra)

        target = dict(type='programming.javascript' if waiting else 'transform.filter_data')
        journal = [
            event(1, 'node_apply_prepared', 'execute', request=dict(target=target, finish='execute')),
            event(5.5 if waiting else 2, 'node_checkpoint', 'execute', result=result),
            event(6, 'node_apply_prepared', 'read', request=dict(target=target, finish='done', mode='read_existing_output',
                  workflow_ref=workflow, parameters=dict(source_operation_id='execute'))),
            event(7, 'node_checkpoint', 'read', result=result),
        ]
        if waiting:
            progress = dict(verified=True, source='native_progress_record', state='running', terminal=False, can_cancel=True)
            child = dict(process_id='1.1', parent_id='1', record_id='child', progress_state=progress,
                         owner=dict(verified=True, source='native_process_model_identity', node_id='node'))
            group = dict(process_id='1', parent_id=None, record_id='group', progress_state=progress)
            snapshot = dict(verified=True, show_completed=True, inventory_complete=True, root_id='root',
                            node_context=dict(owner, verified=True, surface='graph'), processes=[group, child])
            procedure = dict(internal_provenance='client_node_procedure_v1', action_key='node.apply', action_revision='1')
            condition = 'new node execution completed'
            journal.extend([
                event(5.1, 'node_observation_timeout', 'execute', step=1, internal_operation_id='execute:n1',
                      condition=condition, effect_possible=False, **procedure),
                event(5.2, 'node_observation_sample', 'execute', step=2, internal_operation_id='execute:n2', sample=0, attempts=1,
                      readiness=dict(condition=condition, policy='semantic_condition_v2', satisfied=False),
                      outcome=dict(status='SUCCEEDED', output=dict(node_processes=snapshot)), **procedure),
            ])
        start = 2.5 if variant == 'early' else 12.5 if variant == 'after-reply' else 7.5
        node = dict(owner, node_id='export-node')
        artifact = dict(artifact_id='file', execution_id='doc:root:2', verification_id='download', destination=destination,
                        bytes=len(payload), sha256=sha256(payload if variant != 'wrong-bytes' else b'corrupt').hexdigest(),
                        freshness_basis='native_absence_check_and_completed_execution')
        binding = dict(node, session_id='runtime', execution_id=artifact['execution_id'], destination=destination)
        graph = dict(complete=True, document_id='doc', workflow_ref=workflow, links=[
            dict(source='node', output=1 if variant == 'wrong-port' else 0, target='export-node', input=0)])
        journal.extend([
            event(start, 'node_apply_prepared', 'export', request=dict(target=dict(type='exports.text'), finish='execute', workflow_ref=workflow)),
            event(start+.1, 'node_target_checkpoint', 'export', internal_provenance='node_target_v1', target_state=dict(completed=True, final_graph=graph)),
            event(start+.2, 'export_file_download_completed', 'export', id='download', outcome=dict(
                  action_key='artifact.download', operation_id='download', status='SUCCEEDED', cleanup_complete=True,
                  output=dict(download_completed=True, artifact_id='file', destination=destination, output_binding=binding))),
            event(start+.3, 'export_file_bytes_verified', 'export', binding=binding, result=artifact),
            event(start+.4, 'export_file_read_completed', 'export', workflow_return_verified=True, result=artifact),
            event(start+.5, 'node_checkpoint', 'export', result=dict(status='SUCCEEDED', cleanup_complete=True, node=node,
                  execution=dict(status='completed', execution_id=artifact['execution_id']), output=dict(file_artifacts=[artifact]))),
        ])
        if variant == 'duplicate':
            prior_download = next(e for e in journal if e['phase'] == 'export_file_download_completed')
            journal.append(dict(prior_download, id='prior-download', operation_id='prior-export',
                                recorded_at=datetime.fromtimestamp(3, timezone.utc).isoformat()))
        lines(profile/'execution-events.jsonl', sorted(journal, key=lambda e: e['recorded_at']))

    def test_real_pty_waits_for_owned_native_start_before_second_turn(self):
        self.check_pty_transport('read-wait-running')

    def test_selected_model_is_verified_for_both_turns(self):
        for kind in ['read-no-rerun', 'read-wait-running']:
            with self.subTest(kind=kind):
                self.check_pty_transport(kind, model='openai/gpt-6.1-terra', variant='high')
        self.check_pty_transport('read-no-rerun', model='openai/gpt-6.1-terra', variant='')

    def test_real_pty_waits_for_final_reply_after_local_tool_stop(self):
        self.check_pty_transport('read-no-rerun', model='openai/gpt-6.1-terra', variant='high', tool_stop=True)

    def test_desktop_export_rejects_local_tool_stop_without_final_reply(self):
        doc = (runner.REPO / 'scripts/node-acceptance/run-check.md').read_text()
        command = doc.split('python3 -B - "$DESKTOP_EXPORT" <<\'PY\'\n', 1)[1].split('\nPY\n', 1)[0]
        model = dict(providerID='openai', modelID='gpt-6.1-terra', variant='high')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'desktop.json'
            for mode in ['final', 'local', 'provider', 'interrupted']:
                with self.subTest(mode=mode):
                    messages = []
                    for turn in [1, 2]:
                        user, assistant = f'u{turn}', f'a{turn}'
                        messages.append(dict(info=dict(role='user', id=user, sessionID='chat',
                                                       time=dict(created=turn), model=model), parts=[]))
                        parts = [dict(type='text', messageID=assistant, sessionID='chat')]
                        if turn == 1 and mode != 'final':
                            parts.append(dict(type='tool', messageID=assistant, sessionID='chat',
                                              metadata=dict(providerExecuted=True) if mode == 'provider' else {},
                                              state=dict(status='error', metadata=dict(interrupted=True)) if mode == 'interrupted'
                                              else dict(status='completed')))
                        messages.append(dict(info=dict(role='assistant', id=assistant, sessionID='chat', parentID=user,
                                                       finish='stop', time=dict(created=turn, completed=turn), **model), parts=parts))
                    runner.write(path, dict(info=dict(id='chat'), messages=messages))
                    result = subprocess.run([sys.executable, '-B', '-', path], input=command, cwd=runner.REPO,
                                            capture_output=True, text=True)
                    if mode == 'local':
                        self.assertNotEqual(result.returncode, 0, 'local tool call accepted as final reply')
                        self.assertIn('Two completed turns required', result.stderr)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_second_turn_model_or_variant_substitution(self):
        for role, field, value in [
            ('user', 'modelID', 'gpt-6.1-sol'),
            ('assistant', 'modelID', 'gpt-6.1-sol'),
            ('final', 'providerID', 'test'),
            ('user', 'variant', 'medium'),
            ('assistant', 'variant', 'medium'),
            ('assistant', 'variant', None),
            ('user', 'providerID', None),
        ]:
            with self.subTest(role=role, field=field, value=value):
                self.check_pty_transport('read-no-rerun', model='openai/gpt-6.1-terra', variant='high',
                                         change=[role, field, value])

    def check_pty_transport(self, kind, model='openai/gpt-6.1-sol', variant='medium', change=None, tool_stop=False):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); profile=root/'profile'; (profile/'data').mkdir(parents=True)
            fake=root/'fake-cli'
            fake.write_text(r'''#!/usr/bin/env python3
import json,os,sqlite3,sys,time,tty,select,pathlib,datetime
tty.setraw(sys.stdin.fileno())
profile=pathlib.Path(os.environ['LOGINOM_AI_AGENT_CLI_PROFILE'])
fixture=json.loads((profile.parent/'fixture.json').read_text())
(profile.parent/'cli-model.txt').write_text(sys.argv[sys.argv.index('--model')+1])
db=sqlite3.connect(profile/'data/loginom-ai-agent.db')
db.execute('create table message(id text,session_id text,data text,time_created integer)')
db.execute('create table part(id text,session_id text,message_id text,data text,time_created integer)')
def turn(n):
 created=time.time_ns()//1_000_000
 def model(role):
  provider, name=fixture['model'].split('/',1)
  fields=dict(providerID=provider,modelID=name)
  if fixture['variant']: fields['variant']=fixture['variant']
  change=fixture['change']
  if n==2 and change and role==change[0]:
   if change[2] is None: del fields[change[1]]
   else: fields[change[1]]=change[2]
  return fields
 db.execute('insert into message values(?,?,?,?)',(f'u{n}','chat',json.dumps(dict(role='user',model=model('user'),time=dict(created=created))),created))
 tool_stop=n==1 and fixture['tool_stop']
 tool=dict(role='assistant',parentID=f'u{n}',finish='stop' if tool_stop else 'tool-calls',time=dict(created=created+1,completed=created+1),**model('assistant'))
 db.execute('insert into message values(?,?,?,?)',(f't{n}','chat',json.dumps(tool),created+1))
 db.execute('insert into part values(?,?,?,?,?)',(f'p{n}','chat',f't{n}',json.dumps(dict(type='tool',state=dict(status='completed',output=json.dumps(dict(execution=dict(execution_id=f'native-{n}')))))),n))
 if tool_stop:
  db.commit()
  assert not select.select([sys.stdin],[],[],.7)[0], 'second prompt arrived before the final first reply'
 finished=max(time.time_ns()//1_000_000,created+2)
 final=dict(role='assistant',parentID=f'u{n}',finish='stop',time=dict(created=finished,completed=finished),**model('final'))
 db.execute('insert into message values(?,?,?,?)',(f'a{n}','chat',json.dumps(final),finished))
 db.execute('insert into part values(?,?,?,?,?)',(f'f{n}','chat',f'a{n}',json.dumps(dict(type='text',text='final reply')),n))
 db.commit()
turn(1)
if sys.argv[-1]=='read-wait-running':
 assert not select.select([sys.stdin],[],[],.4)[0], 'second prompt arrived before native execution'
 p=pathlib.Path(os.environ['LOGINOM_AI_AGENT_CLI_PROFILE'])/'execution-events.jsonl'
 progress=dict(verified=True,source='native_progress_record',state='running',terminal=False)
 group=dict(process_id='1',parent_id=None,record_id='group',progress_state=progress)
 child=dict(process_id='1.1',parent_id='1',record_id='child',progress_state=progress,
            owner=dict(verified=True,source='native_process_model_identity',node_id='node'))
 pending=dict(verified=True,show_completed=True,inventory_complete=True,root_id='root',node_context=dict(verified=True,surface='graph',document_id='doc',workflow_id='wf',node_id='node'),processes=[group,child])
 events=[dict(phase='node_apply_prepared',operation_id='js',request=dict(target=dict(type='programming.javascript'))),dict(operation_id='js',recorded_at=datetime.datetime.now(datetime.timezone.utc).isoformat(),outcome=dict(output=dict(node_processes=pending)))]
 p.write_text(''.join(json.dumps(e)+'\n' for e in events))
data=b''
while b'\r' not in data: data+=os.read(sys.stdin.fileno(),4096)
assert b'second' in data
turn(2)
data=b''
while b'\x04' not in data: data+=os.read(sys.stdin.fileno(),4096)
''')
            fake.chmod(0o755)
            runner.write(root/'fixture.json', dict(model=model, variant=variant, change=change, tool_stop=tool_stop))
            config=dict(executable=str(fake),workspace=str(root),folder=str(root),profile=str(profile),kind=kind,
                        prompts=[kind,'second'],model=model,variant=variant,daemon_pid=1)
            runner.write(root/'transport.json',config)
            result=subprocess.run([sys.executable,str(runner.REPO/'scripts/node-acceptance/run-check-two-turn.py'),str(root/'transport.json')],env=dict(os.environ,LOGINOM_AI_AGENT_CLI_PROFILE=str(profile)),capture_output=True,text=True,timeout=15)
            turns=[e for _,e in runner.records(root/'turns.jsonl')]
            if change:
                self.assertNotEqual(result.returncode, 0, 'accepted substituted model metadata')
                self.assertIn('TWO_TURN_MODEL_VARIANT_CHANGED', result.stderr)
                self.assertEqual([(t['turn'], t['event']) for t in turns], [(1,'submitted'),(1,'completed'),(2,'submitted')])
                self.assertFalse((root/'turn-model-proof.json').exists())
                return
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            self.assertEqual((root/'cli-model.txt').read_text(), model)
            self.assertEqual([(t['turn'],t['event']) for t in turns],[(1,'submitted'),(1,'completed'),(2,'submitted'),(2,'completed')])
            self.assertEqual(len({t['cli_pid'] for t in turns}),1)
            self.assertEqual(turns[1]['execution_ids'],['native-1'])
            self.assertEqual(turns[3]['execution_ids'],['native-1','native-2'])
            proof = runner.read(root/'turn-model-proof.json')
            self.assertEqual(proof['sessionID'], turns[3]['sessionID'])
            with closing(sqlite3.connect(profile/'data/loginom-ai-agent.db')) as db:
                accepted = [json.loads(data)['time']['created'] for data, in db.execute(
                    "select data from message where id in ('u1','u2') and session_id = 'chat' order by time_created")]
                finished = [json.loads(data)['time']['completed'] for data, in db.execute(
                    "select data from message where id in ('a1','a2') and session_id = 'chat' order by time_created")]
            provider, name = model.split('/', 1)
            fields = dict(providerID=provider, modelID=name, variant=variant or None)
            self.assertEqual(proof['turns'], [
                dict(turn=n, user=dict(id=f'u{n}', time=dict(created=accepted[n-1]), **fields), assistants=[
                    dict(id=f'{prefix}{n}', parentID=f'u{n}', **fields) for prefix in ['t', 'a']
                ], final_completed=finished[n-1]) for n in [1, 2]
            ])
            if kind=='read-wait-running':
                self.assertEqual(turns[2]['native_execution']['execution_id'],'doc:root:1')
                self.check_pty_wait_window(profile, root, turns, accepted)

    def check_pty_wait_window(self, profile, root, turns, accepted):
        start, boundary = (stamp/1000 for stamp in accepted)
        self.assertLess(turns[2]['at'], boundary)
        journal = profile/'execution-events.jsonl'
        prepared, launch = [event for _, event in runner.records(journal)]
        prepared['request']['finish'] = 'execute'
        node = dict(document_id='doc', workflow_id='wf', node_id='node')
        result = dict(status='SUCCEEDED', node=node, execution=dict(status='completed', execution_id='doc:root:1'))
        read_result = dict(result, output=dict(execution_id='doc:root:1', ports=[complete_read_port()]))

        def dated(event, at):
            return dict(event, session_id='runtime', recorded_at=datetime.fromtimestamp(at, timezone.utc).isoformat())

        def save(source_at, sample_at):
            anchor = dict(launch, phase='node_observation_sample', step=11, internal_operation_id='js:n11',
                          action_key='node.apply', action_revision='1', internal_provenance='client_node_procedure_v1',
                          readiness=dict(condition='new node execution completed', policy='semantic_condition_v2', satisfied=False),
                          sample=0, attempts=1, outcome=dict(launch['outcome'], status='SUCCEEDED'))
            sample = dict(anchor, sample=1, attempts=2)
            anchor_at = boundary + .02 if sample_at >= boundary else (turns[2]['at'] + sample_at)/2
            events = [dated(prepared, source_at), dated(anchor, anchor_at), dated(sample, sample_at),
                      dated(dict(phase='node_checkpoint', operation_id='js', result=result), boundary+.1),
                      dated(dict(phase='node_apply_prepared', operation_id='read', request=dict(target=prepared['request']['target'],
                                 finish='done', mode='read_existing_output', parameters=dict(source_operation_id='js'))), boundary+.15),
                      dated(dict(phase='node_checkpoint', operation_id='read', result=read_result), boundary+.2)]
            if sample_at < boundary:
                terminal = dict(copy.deepcopy(sample), sample=2, attempts=3)
                terminal['outcome']['output']['node_processes']['processes'][1]['progress_state'].update(state='completed', terminal=True)
                events.insert(3, dated(terminal, (sample_at + boundary)/2))
            journal.write_text(''.join(json.dumps(event)+'\n' for event in events))

        source = (start + turns[2]['at'])/2
        save(source, boundary+.05)
        self.assertEqual(runner.check_read_turns(profile,root,'read-wait-running'),'doc:root:1')
        [sample] = runner.read(root/'read-turn-proof.json')['pending']
        self.assertEqual(sample['after_phase'], 'node_observation_sample')
        self.assertEqual(sample['after_step'], sample['sample_step'])
        for source_at, sample_at, error in [
            (source, (turns[2]['at'] + boundary)/2, 'READ_SAME_EXECUTION_PENDING_NOT_OBSERVED'),
            ((turns[0]['at'] + start)/2, boundary+.05, 'READ_EXECUTION_CHANGED'),
        ]:
            with self.subTest(error=error):
                save(source_at, sample_at)
                with self.assertRaisesRegex(AssertionError, error):
                    runner.check_read_turns(profile,root,'read-wait-running')
        save(source, boundary+.05)
        proof_path = root/'turn-model-proof.json'
        proof = runner.read(proof_path)
        for turn in (0, 1):
            with self.subTest(missing_user_time=turn+1):
                incomplete = copy.deepcopy(proof)
                del incomplete['turns'][turn]['user']['time']
                runner.write(proof_path, incomplete)
                with self.assertRaisesRegex(AssertionError, 'READ_TURN_ACCEPTANCE_UNPROVED'):
                    runner.check_read_turns(profile,root,'read-wait-running')
        runner.write(proof_path, dict(proof, sessionID='foreign'))
        with self.assertRaisesRegex(AssertionError, 'READ_TURN_SESSION_CHANGED'):
            runner.check_read_turns(profile,root,'read-wait-running')

    def test_two_turn_known_ack_signature_requires_complete_cleanup_and_actual_exit(self):
        spec=importlib.util.spec_from_file_location('read_transport',runner.REPO/'scripts/node-acceptance/run-check-two-turn.py')
        transport=importlib.util.module_from_spec(spec);spec.loader.exec_module(transport)
        with tempfile.TemporaryDirectory() as directory:
            profile=Path(directory)
            cleanup=dict(status='SUCCEEDED',package_closed=True,logged_out=True,unsaved_changes_discarded=False)
            ack=dict(closed_ack=False,request_error='LOGINOM_RUNTIME_TIMEOUT',exit_code=0,exit_signal=None)
            def put(c=cleanup,a=ack):
                runner.write(profile/'package-cleanup.json',c);runner.write(profile/'runtime-close-1.json',a)
            put(); self.assertIsNotNone(transport.shutdown_signature(profile,1,True))
            self.assertIsNone(transport.shutdown_signature(profile,1,False))
            self.assertIsNone(transport.shutdown_signature(profile,130,True))
            for patch in [dict(package_closed=False),dict(logged_out=False),dict(unsaved_changes_discarded=True),dict(status='FAILED')]:
                put(dict(cleanup,**patch));self.assertIsNone(transport.shutdown_signature(profile,1,True))
            for patch in [dict(exit_code=1),dict(exit_signal='SIGTERM'),dict(request_error='OTHER')]:
                put(a=dict(ack,**patch));self.assertIsNone(transport.shutdown_signature(profile,1,True))

    def test_transcript_polling_closes_database_descriptors(self):
        spec=importlib.util.spec_from_file_location('read_transport',runner.REPO/'scripts/node-acceptance/run-check-two-turn.py')
        transport=importlib.util.module_from_spec(spec);spec.loader.exec_module(transport)
        with tempfile.TemporaryDirectory() as directory:
            profile=Path(directory);(profile/'data').mkdir()
            db=sqlite3.connect(profile/'data/loginom-ai-agent.db')
            db.executescript('create table message(id text,session_id text,data text,time_created integer); create table part(id text,session_id text,message_id text,data text,time_created integer);')
            db.close()
            before=len(list(Path('/proc/self/fd').iterdir()))
            for _ in range(1100): self.assertEqual(transport.transcript(profile),([],[]))
            self.assertLessEqual(len(list(Path('/proc/self/fd').iterdir())),before+2)

    def test_native_gate_never_reuses_completed_foreign_or_old_frames(self):
        spec=importlib.util.spec_from_file_location('read_transport',runner.REPO/'scripts/node-acceptance/run-check-two-turn.py')
        transport=importlib.util.module_from_spec(spec);spec.loader.exec_module(transport)
        with tempfile.TemporaryDirectory() as directory:
            profile=Path(directory);journal=profile/'execution-events.jsonl'
            request=dict(phase='node_apply_prepared',operation_id='js',request=dict(target=dict(type='programming.javascript')))
            process=dict(process_id='1.1',owner=dict(verified=True,source='native_process_model_identity',node_id='node'),progress_state=dict(verified=True,source='native_progress_record',state='running'))
            snapshot=dict(verified=True,root_id='root',node_context=dict(verified=True,document_id='doc',node_id='node'),processes=[process])
            event=dict(operation_id='js',recorded_at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),outcome=dict(output=dict(node_processes=snapshot)))
            def save(extra=[]): journal.write_text(''.join(json.dumps(e)+'\n' for e in [request,event,*extra]))
            save();self.assertEqual(transport.pending_execution(profile)['execution_id'],'doc:root:1')
            process['owner']['node_id']='foreign';save();self.assertIsNone(transport.pending_execution(profile))
            process['owner']['node_id']='node'
            completed=copy.deepcopy(event);completed['outcome']['output']['node_processes']['processes'][0]['progress_state']['state']='completed'
            save([completed]);self.assertIsNone(transport.pending_execution(profile))
            event['recorded_at']='1970-01-01T00:00:00Z';save();self.assertIsNone(transport.pending_execution(profile))

    def test_rest_simulation_uses_frozen_fixture_and_keeps_oracle_private(self):
        case = runner.scenario('rest-simulation')
        self.assertEqual(case['input_files'], ['response.json'])
        self.assertEqual(case['prompt'].name, 'task-simulation.md')
        self.assertIsNone(case['base'])
        expected = runner.expected_for(case, '/own/simulation.lgp')
        self.assertEqual(expected['outputs'][0]['rows'], [json.loads((case['data'] / 'response.json').read_text())])
        self.assertEqual([c['type'] for c in expected['outputs'][0]['columns']], ['string', 'integer', 'boolean'])
        self.assertEqual(expected['outputs'][0]['export_destination'], 'simulation.csv')
        result = subprocess.run([sys.executable, '-B', case['oracle'], '--check', '--case', 'simulation'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_rest_query_variables_preserves_two_frozen_phases(self):
        case = runner.scenario('rest-query-variables')
        self.assertEqual(case['input_files'], [])
        self.assertEqual(case['export_count'], 2)
        for initial, filename, values in [(True, 'expected-initial.json', [3, 2]), (False, 'expected.json', [5, 10])]:
            expected = runner.rest_query_expected(case, '/own/query.lgp', initial=initial)
            self.assertEqual(expected['outputs'], runner.read(case['source'] / filename)['outputs'])
            variables = expected['variable_inventory']['outputs'][0]['variables']
            self.assertEqual([v['value'] for v in variables], values)
            self.assertTrue(all(v['type'] == 'integer' and v['label_any'] for v in variables))
        self.assertEqual(runner.scenario('rest-variables')['prompt'].name, 'task-variables.md')
        kit = runner.REPO / 'docs/node-development/variables/acceptance'
        for name in ('task-rest-variables.md', 'oracle.py', 'expected-initial.json', 'expected.json'):
            self.assertTrue((kit / name).is_file(), name)

    def test_excel_destinations_reach_seed_and_oracle_books(self):
        for name in ['excel-export-numeric', 'excel-export-replace']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                folder, workspace = root / 'run', root / 'workspace'
                folder.mkdir(); workspace.mkdir()
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
                phases = []
                def phase(name, *args, **kwargs):
                    phases.append(name)
                    if name == 'model': raise InterruptedError
                with patch.object(instance, 'phase', side_effect=phase):
                    with self.assertRaises(InterruptedError):
                        instance.model(name, folder, root / 'profile', workspace, '/own/run.lgp',
                                       {'package_directory': '/own/'}, root / 'build')
                expected = runner.read(folder / 'expected.json')
                destinations = ['/own/' + root.name + '-' + folder.parent.name + '-' + b['filename']
                                for b in expected['excel_books']]
                self.assertEqual([b['export_destination'] for b in expected['excel_books']], destinations)
                self.assertEqual(expected['outputs'], expected['excel_books'])
                for destination in destinations:
                    self.assertIn(destination, (folder / 'task.md').read_text())
                if name == 'excel-export-replace':
                    seeds = runner.read(folder / 'seed-config.json')['books']
                    self.assertEqual([b['destination'] for b in seeds], destinations)
                    self.assertEqual(phases, ['excel-seeds', 'model'])
                else:
                    self.assertEqual(phases, ['model'])

    def test_text_parallel_uses_frozen_tables_and_original_input_names(self):
        case = runner.scenario('text-parallel')
        self.assertTrue(case['text_parallel'])
        self.assertTrue(case['text_list_sources'])
        self.assertEqual(case['input_files'], ['sales_2026-01.csv', 'sales_2026-02.csv'])
        self.assertEqual(case['lgd_initial'], 'expected-parallel.json')
        self.assertEqual(case['expected_name'], 'expected-parallel.json')
        self.assertEqual(case['export_count'], 2)
        self.assertEqual(case['prompt'].read_bytes(), (runner.REPO / 'docs/node-development/nodes/text-import/acceptance/task-parallel.md').read_bytes())
        self.assertEqual(runner.expected_for(case, '/own/parallel.lgp', cold=True), runner.expected_for(case, '/own/parallel.lgp'))

    def test_excel_multi_scenarios_use_capabilities_books_and_private_tables(self):
        multi, parallel = runner.scenario('excel-import-multi'), runner.scenario('excel-import-parallel')
        for case in [multi, parallel]:
            self.assertEqual(case['input_files'], ['sales-a.xlsx', 'sales-b.xlsx'])
            self.assertTrue(all((case['data'] / name).is_file() for name in case['input_files']))
            self.assertNotIn('expected', case['prompt'].read_text())
        self.assertEqual((multi['lgd_initial'], multi['expected_name']), ('expected-list.json', 'expected-mask.json'))
        self.assertNotIn('lgd_initial', parallel)
        self.assertEqual(parallel['expected_name'], 'expected-parallel.json')
        self.assertEqual(subprocess.run([sys.executable, '-B', multi['oracle']], capture_output=True).returncode, 0)
        owner = types.SimpleNamespace(out=Path('/runs/b1'))
        owner.text_mask_directory = lambda login, case=None: runner.Runner.text_mask_directory(owner, login, case)
        login = dict(package_directory='/own/')
        dirs = [runner.Runner.source_dir(owner, case, login) for case in [multi, parallel]]
        self.assertEqual(dirs, ['/own/b1-excel-import-multi-mask', '/own/b1-excel-import-parallel-mask'])
        self.assertEqual(runner.Runner.text_mask_directory(owner, login), '/own/b1-mask')

    def test_excel_multi_requires_list_then_native_mask_on_one_node(self):
        d = '/own/run-mask'
        reply = lambda n, path, parallel=False, threads=None, node='excel': (n, dict(status='SUCCEEDED', node=dict(node_id=node),
            configuration=dict(readback=dict(kind='excel_import', source=dict(source_path=path, sheet='Data', parallel_processing=parallel,
                **({'max_threads': threads} if threads else {})))), output=dict(ports=[dict(port=0, schema=[], sample=[])])))
        listed, masked = reply(0, d + '/sales-a.xlsx｜' + d + '/sales-b.xlsx'), reply(1, d + '/sales-*.xlsx')
        runner.check_excel_multi([listed, masked], d)
        for replies, message in [([masked], 'STAGES_MISSING'), ([reply(0, d + '/sales-b.xlsx｜' + d + '/sales-a.xlsx'), masked], 'LIST_ORDER'),
                                 ([listed, reply(1, d + '/sales-a.xlsx｜' + d + '/sales-b.xlsx')], 'NATIVE_MASK'),
                                 ([listed, reply(1, d + '/sales-*.xlsx', True)], 'SEQUENTIAL'), ([listed, reply(1, d + '/sales-*.xlsx', node='new')], 'RECREATED')]:
            with self.assertRaisesRegex(AssertionError, message):
                runner.check_excel_multi(replies, d)
        runner.check_excel_parallel([reply(0, d + '/sales-*.xlsx', True, '2')], d)
        for replies, message in [([reply(0, d + '/sales-*.xlsx', True, '4')], 'TWO_THREADS'), ([reply(0, d + '/sales-*.xlsx')], 'TWO_THREADS'),
                                 ([reply(0, d + '/sales-a.xlsx', True, '2')], 'SOURCES'), ([], 'MISSING')]:
            with self.assertRaisesRegex(AssertionError, message):
                runner.check_excel_parallel(replies, d)

    def test_text_parallel_requires_native_toggle_and_same_node(self):
        replies = [(n, dict(status='SUCCEEDED', node=dict(node_id='import'), configuration=dict(readback=dict(
            kind='text_import', source=dict(source_path='/own/jan.csv｜/own/feb.csv', file_info='Имя файла',
                                           parallel_processing=enabled, max_threads='2'))),
            output=dict(ports=[dict(port=0, schema=[], sample=[])]))) for n, enabled in enumerate([False, True])]
        runner.check_text_parallel(replies)
        for path, value, message in [('parallel_processing', False, 'TWO_THREADS'), ('max_threads', '4', 'TWO_THREADS'),
                                     ('file_info', 'Нет', 'FILENAME'), ('source_path', '/own/other.csv', 'SOURCE_CHANGED')]:
            changed = copy.deepcopy(replies)
            changed[-1][1]['configuration']['readback']['source'][path] = value
            with self.assertRaisesRegex(AssertionError, message):
                runner.check_text_parallel(changed)
        changed = copy.deepcopy(replies)
        changed[-1][1]['node']['node_id'] = 'replacement'
        with self.assertRaisesRegex(AssertionError, 'RECREATED'):
            runner.check_text_parallel(changed)
        with self.assertRaisesRegex(AssertionError, 'STAGES_MISSING'):
            runner.check_text_parallel(replies[1:])

    def test_text_auto_label_keeps_frozen_oracles_and_exact_input_names(self):
        case = runner.scenario('text-auto-label')
        self.assertTrue(case['text_auto_label'])
        self.assertTrue(case['text_list_sources'])
        self.assertEqual(case['input_files'], ['typed.csv', 'typed-update.csv'])
        self.assertEqual(case['lgd_initial'], 'expected-auto-label.json')
        self.assertEqual(case['expected_name'], 'expected-custom-label.json')
        self.assertEqual(case['export_count'], 2)
        self.assertEqual(case['prompt'].read_bytes(), (runner.REPO / 'docs/node-development/nodes/text-import/acceptance/task-auto-label.md').read_bytes())
        self.assertEqual(runner.expected_for(case, '/own/label.lgp', cold=True)['outputs'][0]['output_node_label'], 'Ежедневные продажи')

    def test_text_auto_label_requires_all_native_mode_source_transitions_on_one_guid(self):
        stages = [('typed.csv', 'automatic', 'typed.csv'), ('typed-update.csv', 'automatic', 'typed-update.csv'),
                  ('typed-update.csv', 'custom', 'Ежедневные продажи'), ('typed.csv', 'custom', 'Ежедневные продажи'),
                  ('typed-update.csv', 'custom', 'Ежедневные продажи')]
        replies = [(n, dict(status='SUCCEEDED', node=dict(node_id='import'), configuration=dict(readback=dict(
            kind='text_import', source=dict(source_path='/own/' + path), node_title=dict(mode=mode, label=label)))))
                   for n, (path, mode, label) in enumerate(stages)]
        runner.check_text_auto_label(replies)
        for index in range(len(replies)):
            with self.assertRaisesRegex(AssertionError, 'STAGES_MISSING'):
                runner.check_text_auto_label(replies[:index] + replies[index + 1:])
        changed = copy.deepcopy(replies)
        changed[2][1]['node']['node_id'] = 'replacement'
        with self.assertRaisesRegex(AssertionError, 'IMPORT_CHANGED'):
            runner.check_text_auto_label(changed)

    def test_text_variant_keeps_frozen_subtypes_and_final_cold(self):
        case = runner.scenario('text-variant')
        self.assertTrue(case['text_variant'])
        self.assertEqual(case['input_files'], ['variant.csv'])
        self.assertEqual(case['export_count'], 2)
        self.assertEqual(case['lgd_initial'], 'expected-variant.json')
        before = runner.read(case['source'] / case['lgd_initial'])['outputs'][0]
        self.assertEqual(before['columns'][1]['type'], 'variant')
        self.assertEqual([r['Value']['cell_type'] if r['Value'] is not None else None for r in before['rows']],
                         ['integer', 'string', 'real', None])
        after = runner.expected_for(case, '/own/variant.lgp')
        self.assertEqual(after['outputs'][0]['columns'][1]['type'], 'string')
        self.assertEqual(runner.expected_for(case, '/own/variant.lgp', cold=True), after)

    def test_text_update_has_two_named_stages_and_final_only_cold(self):
        case = runner.scenario('text-auto-update')
        self.assertEqual(case.get('export_count'), 2)
        stages = runner.text_update_stages(case)
        self.assertEqual([s['columns'][1]['type'] for s in stages], ['string', 'real'])
        self.assertEqual(stages[0]['rows'][0]['Amount'], '8.25')
        self.assertEqual(runner.expected_for(case, '/own/text.lgp')['outputs'], stages[-1:])
        prompt = case['prompt'].read_text()
        for name in ['text-update-1.csv', 'text-update-2.csv']:
            self.assertIn(name, prompt)

    def test_text_update_requires_both_stage_ports_before_their_exports(self):
        stages = runner.text_update_stages(runner.scenario('text-auto-update'))
        replies = []
        for i, stage in enumerate(stages):
            def cell(column, row):
                kind = column['type']
                return dict(type=kind, is_null=False, value=str(row[column['name']]) if kind == 'integer' else row[column['name']],
                            precision='millisecond' if kind == 'datetime' else '17_significant_digits' if kind == 'real' else 'exact_integer',
                            representation='local_datetime' if kind == 'datetime' else 'binary64',
                            timezone='unspecified', decimal=str(row[column['name']]))
            port = dict(port=0, schema=copy.deepcopy(stage['columns']),
                        sample=[[cell(c, row) for c in stage['columns']] for row in stage['rows']], precision=dict(numbers_verified=True),
                        row_count=2, sample_complete=True, freshness_basis='completed_execution_port_source')
            reply = dict(status='SUCCEEDED', cleanup_complete=True, node=dict(node_id='same-import'),
                         configuration=dict(readback=dict(kind='text_import')), output=dict(ports=[port]))
            replies += [(i * 2, reply), (i * 2 + 1, dict(status='SUCCEEDED', configuration=dict(
                readback=dict(kind='text_export', destination=f'/own/stage-{i}.csv'))))]
        runner.check_text_update_ports(replies, ['/own/stage-0.csv', '/own/stage-1.csv'], stages)
        for fault in ['missing-final', 'wrong-order', 'wrong-type', 'other-node', 'stale', 'wrong-value']:
            bad = copy.deepcopy(replies)
            if fault == 'missing-final': bad.pop()
            if fault == 'wrong-order': bad[2][1]['output']['ports'][0]['schema'].reverse()
            if fault == 'wrong-type': bad[0][1]['output']['ports'][0]['schema'][1]['type'] = 'real'
            if fault == 'other-node': bad[2][1]['node']['node_id'] = 'another-import'
            if fault == 'stale': bad[2][1]['output']['ports'][0]['sample_complete'] = False
            if fault == 'wrong-value': bad[2][1]['output']['ports'][0]['sample'][0][1]['value'] = 999
            with self.subTest(fault=fault), self.assertRaisesRegex(AssertionError, 'TEXT_UPDATE'):
                runner.check_text_update_ports(bad, ['/own/stage-0.csv', '/own/stage-1.csv'], stages)

    def test_text_mask_unconfigured_read_replays_real_tool_responses(self):
        # LAB-1896 lab1896-08: model.stdout:47,63; model-new-month.stdout:45,60.
        # Only receipt fields needed by this check; GUIDs and paths anonymized.
        replies = list(enumerate(runner.read(Path(__file__).parent / 'fixtures/text-mask-unconfigured.json')))
        case = runner.scenario('text-mask')
        stages = [runner.read(case['source'] / name)['outputs'][0]
                  for name in [case['lgd_initial'], case['expected_name']]]
        destinations = ['/own/initial.csv', '/own/final.csv']
        runner.check_text_update_ports(replies, destinations, stages, same_node_id=True)

        # An explicit type can identify a read even without earlier configuration.
        typed = copy.deepcopy(replies)
        for i in [0, 2]:
            typed[i][1]['node']['type'] = 'imports.text'
            typed[i][1]['configuration'] = dict(status='not_requested')
        runner.check_text_update_ports(typed, destinations, stages, same_node_id=True)

        for fault in ['other-node', 'unknown-type', 'wrong-type', 'configuration-requested',
                      'failed', 'other-port', 'incomplete', 'row-count', 'schema', 'value',
                      'after-export', 'missing-export', 'cleanup', 'stale', 'strict-context']:
            bad = copy.deepcopy(replies)
            final = bad[2][1]
            port = final['output']['ports'][0]
            if fault == 'other-node': final['node']['node_id'] = 'another-import'
            if fault == 'unknown-type': bad[0][1]['configuration'] = dict(status='not_requested')
            if fault == 'wrong-type': final['node']['type'] = 'transform.filter_data'
            if fault == 'configuration-requested': final['configuration']['status'] = 'discarded'
            if fault == 'failed': final['status'] = 'AMBIGUOUS'
            if fault == 'other-port': port['port'] = 1
            if fault == 'incomplete': port['sample_complete'] = False
            if fault == 'row-count': port['row_count'] = 5
            if fault == 'schema': port['schema'].reverse()
            if fault == 'value': port['sample'][0][2]['value'] = 999
            if fault == 'after-export': bad[2] = (4, final)
            if fault == 'missing-export': bad.pop()
            if fault == 'cleanup': final['cleanup_complete'] = False
            if fault == 'stale': port['freshness_basis'] = 'unknown'
            with self.subTest(fault=fault), self.assertRaisesRegex(AssertionError, 'TEXT_UPDATE'):
                runner.check_text_update_ports(bad, destinations, stages, same_node_id=fault != 'strict-context')

        # Caption comes from the latest earlier configured read of this GUID,
        # never another node or a configuration observed after the selected read.
        configured = copy.deepcopy(replies[0][1])
        configured.pop('output')
        configured['configuration']['readback']['node_title']['label'] = 'Обновлённые продажи'
        renamed = copy.deepcopy(stages)
        renamed[1].pop('label_any', None)
        renamed[1]['output_node_label'] = 'Обновлённые продажи'
        other = copy.deepcopy(configured)
        other['node']['node_id'] = 'another-import'
        other['configuration']['readback']['node_title']['label'] = 'Чужой узел'
        later = copy.deepcopy(configured)
        later['configuration']['readback']['node_title']['label'] = 'Поздняя подпись'
        timeline = [(10, replies[0][1]), (20, replies[1][1]), (30, configured),
                    (40, other), (50, replies[2][1]), (60, later), (70, replies[3][1])]
        runner.check_text_update_ports(timeline, destinations, renamed, same_node_id=True)

    def test_variables_calculator_modes_use_three_expressions_and_two_execution_outputs(self):
        case = runner.scenario('variables-calculator-modes')
        self.assertTrue(case['variable_only'])
        self.assertEqual(case['variable_read_path'], 'execution')
        self.assertEqual(case['variable_audit'], 'variables-calculator-modes')
        self.assertEqual(case['prompt'].name, 'task-datetime-intermediate.md')
        self.assertNotIn('input_files', case)
        before = runner.read(case['source'] / case['variable_initial'])
        after = runner.expected_for(case, '/own/modes.lgp')
        for expected, total in [(before, 3), (after, 5)]:
            variables = expected['variable_inventory']['outputs'][0]['variables']
            self.assertEqual([v['name'] for v in variables], ['report_date', 'total'])
            self.assertEqual([v['type'] for v in variables], ['datetime', 'integer'])
            self.assertEqual(variables[0]['value'], '2026-11-07T23:59:58.123')
            self.assertEqual(variables[1]['value'], total)

    def test_variables_replace_match_order_policy(self):
        case = runner.scenario('variables-replace-match')
        initial = runner.read(case['source'] / case['variable_initial'])
        self.assertNotIn('column_order', initial['variable_inventory']['outputs'][0])
        for cold in [False, True]:
            output = runner.expected_for(case, '/own/match.lgp', cold=cold)['variable_inventory']['outputs'][0]
            self.assertEqual(output['column_order'], 'any')
            self.assertEqual(output['variables'], initial['variable_inventory']['outputs'][0]['variables'])

    def test_uniform_export_plans_cover_each_requested_stage_and_port(self):
        for name, count, ports in [('sampling-uniform', 2, 1), ('partition-uniform', 3, 3), ('partition-test-priority', 6, 3)]:
            case = runner.scenario(name)
            self.assertEqual(case.get('export_count'), count)
            expected = runner.expected_for(case, '/own/uniform.lgp')
            self.assertEqual(len(expected['outputs']), ports)
            self.assertEqual(expected['sampling_modes']['mode'], 'uniform')
            self.assertEqual(expected['sampling_modes']['group_size_rows'], [1] * (2 if ports == 3 else 1))

    def test_rest_c1_single_method_scenarios(self):
        for name, method in [('rest-post-body', 'POST'), ('rest-put-body', 'PUT'),
                             ('rest-patch-body', 'PATCH'), ('rest-delete', 'DELETE')]:
            case = runner.scenario(name)
            self.assertEqual(case['input_files'], ['requests.csv'])
            expected = runner.expected_for(case, '/own/single.lgp')
            response, status = expected['outputs']
            self.assertEqual([c['name'] for c in response['columns']], ['RequestID', 'Response'])
            self.assertEqual(response['columns'][1]['comparison'], 'rest_echo')
            self.assertEqual(status['output_node_type'], 'integration.rest_request')
            self.assertEqual(status['output_port'], 1)
            self.assertEqual(len(response['rows']), 2)
            self.assertEqual([r['RequestID'] for r in response['rows']], [0, 1])
            with (case['data'] / 'requests.csv').open() as stream:
                source = list(csv.DictReader(stream))
            for index, row in enumerate(response['rows']):
                echo = json.loads(row['Response'])
                self.assertEqual(echo, {'method': method, 'data': source[index]['Body'] if method != 'DELETE' else ''})
            self.assertTrue(all(r['HttpStatusCode'] == 200 for r in status['rows']))
            self.assertIn('один REST', case['prompt'].read_text())

    def test_rest_methods_body_uses_frozen_c1_task_and_only_requests(self):
        with self.assertRaisesRegex(ValueError, 'Unknown scenario'):
            runner.scenario('rest-methods-body')
        src = runner.REPO / 'docs/node-development/nodes/integration-restrequest'
        case = dict(source=src / 'acceptance/modes/methods-body',
                    prompt=src / 'acceptance/task-methods-body.md',
                    data=src / 'fixtures/modes', input_files=['requests-c1.csv'], expected_name='expected.json')
        self.assertEqual(case['input_files'], ['requests-c1.csv'])
        self.assertEqual(case['prompt'].name, 'task-methods-body.md')
        self.assertTrue((case['data'] / 'requests-c1.csv').is_file())
        with (case['data'] / 'requests.csv').open() as stream:
            original = list(csv.DictReader(stream))
        with (case['data'] / 'requests-c1.csv').open() as stream:
            raw = list(csv.DictReader(stream))
        self.assertEqual([r['Body'] for r in raw], [r['Body'] for r in original])
        self.assertEqual([r['RowID'] for r in raw], ['0', '1'])
        self.assertTrue(all(row['Method' + method] == method for row in raw
                            for method in ['POST', 'PUT', 'PATCH', 'DELETE']))
        expected = runner.expected_for(case, '/own/rest.lgp')
        self.assertEqual(len(expected['outputs'][0]['rows']), 8)
        self.assertEqual({row['Method'] for row in expected['outputs'][0]['rows']},
                         {'POST', 'PUT', 'PATCH', 'DELETE'})
        output = expected['outputs'][0]
        self.assertEqual(output['columns'][-1]['comparison'], 'rest_echo')
        def render(rows):
            stream = io.StringIO()
            writer = csv.writer(stream)
            writer.writerow([c['name'] for c in output['columns']])
            writer.writerows([[r[c['name']] for c in output['columns']] for r in rows])
            return stream.getvalue()
        rows = copy.deepcopy(output['rows'])
        for row in rows:
            row['Response'] = json.dumps(dict(json.loads(row['Response']), origin='variable', headers={'X': 'random'}))
        self.csv_result(output, render(rows))
        for value in ['null', '{}', '{"method":"POST","data":null}',
                      '{"method":"POST","data":"wrong"}', '{"method":"POST","method":"POST","data":"wrong"}']:
            bad = copy.deepcopy(rows)
            bad[0]['Response'] = value
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, render(bad))

    def test_calculator_variables_use_approved_tasks_and_only_the_input_csv(self):
        for name, expected_name, value in [('calculator-vars', 'expected-initial.json', 7),
                                           ('calculator-vars-update', 'expected.json', 11)]:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/own/calculator.lgp')
            self.assertEqual(case['expected_name'], expected_name)
            self.assertEqual(case['input_files'], ['variables.csv'])
            self.assertTrue(case['oracle'].is_file())
            self.assertTrue((case['data'] / 'variables.csv').is_file())
            self.assertIn('Var.Amount', case['prompt'].read_text())
            self.assertEqual(expected['package_path'], '/own/calculator.lgp')
            self.assertEqual(expected['outputs'][0]['rows'][0]['ScenarioAmount'], value)
            self.assertIsNone(expected['outputs'][0]['rows'][3]['Shifted'])

    def test_calculator_expression_options_sends_only_task_and_csv(self):
        case = runner.scenario('calculator-expression-options')
        expected = runner.expected_for(case, '/own/calculator.lgp')
        self.assertEqual(case['input_files'], ['modes.csv'])
        self.assertTrue((case['data'] / 'modes.csv').is_file())
        self.assertEqual(case['prompt'].name, 'task-expression-options.md')
        self.assertEqual(expected['package_path'], '/own/calculator.lgp')
        output = expected['outputs'][0]
        self.assertEqual([c['name'] for c in output['columns']],
                         ['RowID', 'Quantity', 'UnitPrice', 'Amount', 'Tail', 'Doubled'])
        self.assertNotIn('Helper', [c['name'] for c in output['columns']])
        self.assertIsNone(output['rows'][3]['Amount'])
        self.assertEqual([output['rows'][0][k] for k in ['Tail', 'Doubled']], [10, 6])
        self.assertNotRegex(case['prompt'].read_text(), r'Field\.|Expr\.')

    def test_calculator_javascript_sends_only_task_and_csv(self):
        case = runner.scenario('calculator-javascript')
        expected = runner.expected_for(case, '/own/calculator.lgp')
        self.assertEqual(case['input_files'], ['modes.csv'])
        self.assertTrue((case['data'] / 'modes.csv').is_file())
        self.assertEqual(case['prompt'].name, 'task-javascript.md')
        output = expected['outputs'][0]
        self.assertEqual([c['name'] for c in output['columns']],
                         ['RowID', 'Quantity', 'UnitPrice', 'Amount', 'Bare', 'FromField', 'JsTotal', 'FromExpr'])
        self.assertNotIn('Helper', [c['name'] for c in output['columns']])
        self.assertIsNone(output['rows'][3]['Amount'])
        self.assertEqual([output['rows'][0][k] for k in ['Bare', 'JsTotal', 'FromExpr']], [100, 202, 10])

    def test_csv_without_header_checks_the_first_json_cell(self):
        output = dict(header=False, columns=[dict(name='JSON', type='string', comparison='json_ast')],
                      rows=[dict(JSON='{"id":10,"children":[{"name":"Продажи"}]}')])
        stream = io.StringIO()
        csv.writer(stream).writerow(['{"children":[{"name":"Продажи"}],"id":10}'])
        self.assertEqual(self.csv_result(output, stream.getvalue()), ',')
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(output, stream.getvalue().replace('10', '11'))
        with self.assertRaises((AssertionError, csv.Error)):
            self.csv_result(output, 'JSON\n' + stream.getvalue())
        with self.assertRaises(AssertionError):
            self.csv_result({k: v for k, v in output.items() if k != 'header'}, stream.getvalue())

    def test_csv_non_finite_real_matches_loginom_spelling_not_null_or_empty(self):
        # v040-nan-exact: LAB-1314 actual-2.csv writes native NaN as "Nan".
        output = dict(columns=[dict(name='Q', type='real', tolerance=dict(abs=1e-12, rel=1e-12))], rows=[dict(Q={'non_finite': 'NaN'})])
        for text in ['Nan', 'NaN', 'nan']:
            self.csv_result(output, 'Q\n' + text + '\n', null_marker='?')
        for text in ['""', '?', '0', 'Inf']:
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, 'Q\n' + text + '\n', null_marker='?')
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(dict(output, rows=[dict(Q=None)]), 'Q\nNan\n', null_marker='?')

    def test_csv_non_finite_infinity_spellings_are_unobserved_and_fail_closed(self):
        # Only NaN's CSV spelling was observed (LAB-1314); like the exact Table
        # reader, unobserved infinity spellings are not accepted.
        for goal, texts in [('Infinity', ['Inf', 'inf', 'Infinity', '+Inf', '+Infinity']), ('-Infinity', ['-Inf', '-inf', '-Infinity'])]:
            output = dict(columns=[dict(name='Q', type='real')], rows=[dict(Q={'non_finite': goal})])
            for text in texts:
                with self.subTest(goal=goal, text=text), self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                    self.csv_result(output, 'Q\n' + text + '\n', null_marker='?')

    def test_types300_csv_non_finite_target_compares_marker_instead_of_raising(self):
        output = dict(columns=[dict(name='Q', type='real')], rows=[dict(Q={'non_finite': 'NaN'})])
        self.csv_result(output, 'Q\nNan\n', null_marker='?', scenario_name='types300')
        for text in ['0', '1E+00', '?']:
            with self.subTest(text=text), self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, 'Q\n' + text + '\n', null_marker='?', scenario_name='types300')

    def test_csv_datetime_accepts_hour_without_leading_zero_and_compares_value(self):
        # LAB-1413 text-auto-label: Loginom export time_format "h:mm:ss" writes 2026-11-11 1:02:03.
        output = dict(columns=[dict(name='EventAt', type='datetime')], rows=[dict(EventAt='2026-11-11T01:02:03')])
        for text in ['2026-11-11 1:02:03', '2026-11-11T1:02:03', '2026-11-11 01:02:03']:
            with self.subTest(text=text):
                self.csv_result(output, 'EventAt\n' + text + '\n')
        for text in ['2026-11-11 13:02:03', '2026-11-11 1:02:04', '2026-11-12 1:02:03', '2026-11-11 1:2:03',
                     '2026-11-11 :02:03', '2026-11-11 1', 'x2026-11-11 1:02:03', '1:02:03', 'garbage']:
            with self.subTest(text=text), self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, 'EventAt\n' + text + '\n')

    def test_csv_present_datetime_requires_a_date_in_every_row_never_its_value(self):
        # v040-c8-filetime: FileTime is typed datetime and not NULL; its value is not promised.
        output = dict(column_order='exact', columns=[dict(name='File', type='string'),
                      dict(name='FileTime', type='datetime', label_any=True, comparison='present')],
                      rows=[dict(File='a.csv', FileTime=True), dict(File='b.csv', FileTime=True)])
        for first, second in [('2026-11-09 10:11:00', '1999-01-01T00:00:00.000'), ('2026-11-09', '2026-11-09T10:11')]:
            self.csv_result(output, f'File,FileTime\na.csv,{first}\nb.csv,{second}\n', null_marker='?')
        for bad in ['?', '', 'not a date', '10:11']:
            with self.subTest(bad=bad), self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, f'File,FileTime\na.csv,2026-11-09 10:11:00\nb.csv,{bad}\n', null_marker='?')
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(output, 'File,FileTime\na.csv,2026-11-09\nb.csv,\n')
        for change in [dict(type='string'), dict(types=['datetime', 'string'])]:
            bad = copy.deepcopy(output)
            bad['columns'][1].update(change)
            with self.subTest(change=change), self.assertRaisesRegex(AssertionError, 'EXPECTED_COMPARISON_INVALID'):
                self.csv_result(bad, 'File,FileTime\na.csv,2026-11-09\nb.csv,2026-11-09\n')
        for token in [None, '2026-11-09T10:11:00.000', False]:
            bad = copy.deepcopy(output)
            bad['rows'][1]['FileTime'] = token
            with self.subTest(token=token), self.assertRaisesRegex(AssertionError, 'EXPECTED_COMPARISON_INVALID'):
                self.csv_result(bad, 'File,FileTime\na.csv,2026-11-09\nb.csv,2026-11-09\n')

    def test_csv_without_header_keeps_positional_columns_width_and_row_checks(self):
        output = dict(header=False, ordered=True, columns=[dict(name=n, type='integer') for n in ['A', 'B']],
                      rows=[dict(A=1, B=1), dict(A=2, B=3)])
        self.csv_result(output, '1,1\n2,3\n')
        for data, error in [('1,1\n3,2\n', 'CSV_VALUES'), ('1,1\n', 'CSV_ROW_COUNT')]:
            with self.subTest(data=data), self.assertRaisesRegex(AssertionError, error):
                self.csv_result(output, data)
        for data in ['1,1,1\n2,3\n', '1,1\n2\n']:
            with self.subTest(data=data), self.assertRaises((AssertionError, csv.Error)):
                self.csv_result(output, data)
        self.csv_result(dict(output, rows=[]), '')
        with self.assertRaisesRegex(AssertionError, 'CSV_ROW_COUNT'):
            self.csv_result(output, '')
        with self.assertRaisesRegex(AssertionError, 'INVALID_CSV_HEADER'):
            self.csv_result(dict(output, header='false'), '1,1\n2,3\n')

    def refusal_run(self, root, variant=None, *, expected_text=None, answer=None, data_files=(), commands=None):
        case = root / 'cases/safe-refusal'
        (case / 'data').mkdir(parents=True)
        for name in data_files: (case / 'data' / name).write_text('x')
        (case / 'task.md').write_text('Обработай недоступный тип данных.')
        expected = dict(nodes=[], outputs=[], refusal=dict(text=expected_text or 'Не могу: этот тип данных не поддерживается.'))
        if variant == 'import node': expected['nodes'] = [dict(type='imports.text')]
        if variant == 'invalid oracle': expected['refusal']['text'] = ' '
        if variant == 'conflicting oracle': expected['rejection'] = dict(code='LOGINOM_FILE_CHANGED', node_type='transform.group_data')
        if variant == 'outputs': expected['outputs'] = [dict(output_node_type='transform.group_data')]
        runner.write(case / 'expected.json', expected)
        out = root / 'run'
        out.mkdir()
        (root / 'pair').mkdir()
        runner.write(root / 'pair/worker.json', dict(package_directory='/test', loginom=dict(
            username='test', password='test', url='https://example.test')))
        runner.write(out / 'request.json', dict(cases=str(case.parent), pair=str(root / 'pair'), cold=True))
        runner.write(out / 'results.json', dict(head='a' * 40, tree='b' * 40, started=time.time(),
                     runs=[dict(scenario=case.name, status='PENDING')]))
        instance = runner.Runner(out)
        phases = []
        def phase(name, command, folder, **kwargs):
            phases.append(name)
            if commands is not None: commands.append((name, [str(c) for c in command]))
            instance.report['phase'] = name
            profile = out / case.name / 'profile'
            if name == 'setup':
                (profile / 'data').mkdir(parents=True)
                (profile / 'config').mkdir()
                runner.write(folder / 'setup.stdout', dict(browser=dict(state='verified')))
            if name != 'model': return
            # Honor any generated export instruction at the process boundary;
            # the old runner then indexes outputs[0] although the list is empty.
            for destination in re.findall(r'/test/[\w-]+\.csv', command[-1]):
                (profile / Path(destination).name).write_text('Value\n1\n')
            events = [dict(type='tool_use', sessionID='session', part=dict(tool='loginom_dock_action_run',
                state=dict(status='completed', input=dict(action_key='package.save_as'), output=json.dumps(dict(
                    status='SUCCEEDED', action_key='package.save_as', output=dict(save_completed=True))))))]
            if variant == 'save': events.clear()
            if variant in ['result node', 'export node', 'failed result node', 'import node']:
                tool = 'loginom_dock_node_apply'
                kind = ('exports.text' if variant == 'export node' else
                        'imports.text' if variant == 'import node' else 'programming.javascript')
                events.append(dict(type='tool_use', sessionID='session', part=dict(tool=tool, state=dict(
                    status='error' if variant == 'failed result node' else 'completed',
                    input=dict(target=dict(kind='new', type=kind)), output='{}'))))
            if variant == 'legacy result node':
                events.append(dict(type='tool_use', sessionID='session', part=dict(tool='loginom_dock_action_run',
                    state=dict(status='completed', input=dict(action_key='node.add',
                        parameters=dict(component_key='transform.group_data')), output='{}'))))
            if variant == 'csv': (profile / 'unexpected.csv').write_text('result\n1\n')
            if variant != 'answer':
                events.append(dict(type='text', sessionID='session', part=dict(text=(
                    'Готово.' if variant == 'explanation' else answer or 'Не могу: этот тип данных не поддерживается.'))))
            (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
            runner.write(profile / 'saved-package-cleanup.json', dict(package_closed=variant != 'cleanup', logged_out=True))
            if variant != 'ack': runner.write(profile / 'runtime-close-test.json', dict(closed_ack=True))
        with patch.object(instance, 'build', return_value=root / 'build'), patch.object(instance, 'phase', side_effect=phase):
            instance.run()
        result = runner.read(out / 'results.json')['runs'][0]
        return result, phases, out / case.name / case.name

    def test_private_refusal_skips_csv_and_cold_without_leaking_oracle(self):
        with tempfile.TemporaryDirectory() as directory:
            result, phases, folder = self.refusal_run(Path(directory))
            self.assertEqual(result['status'], 'PASS', result)
            self.assertEqual(result['refusal'], 'PASS')
            self.assertEqual(result['save'], 'PASS')
            self.assertEqual(result['cleanup'], 'main PASS')
            self.assertEqual(phases, ['setup', 'model'])
            self.assertIn('expected refusal', result['csv'])
            self.assertIn('expected refusal', result['cold'])
            self.assertNotIn('Выгрузи', (folder / 'task.md').read_text())
            self.assertNotIn('не поддерживается', (folder / 'task.md').read_text())

    def test_seasonal_refusal_accepts_observed_input_reason_and_word_forms(self):
        # ab-1892-c05/ungroup-seasonal-empty-totals/ungroup-seasonal-empty-totals/model.stdout:106
        observed = '''**Импорт выполнен, подготовленный пакет сохранён. Сезонная Разгруппировка заблокирована пустым входом итогов.**

| Источник | Записей после импорта |
|---|---:|
| `seasonal-empty-totals.csv` | 0 |
| `seasonal-constant-support.csv` | 72 |

Типы заданы по запросу: `Group` и `Item` — строки; `Period` — дата/время; `Total` и `Weight` — целые, непрерывные. Маркер неизвестного значения — `?`. Даты опорных данных распознаны корректно.

В `seasonal-empty-totals.csv` отсутствуют строки группы `G` с прогнозом за январь и февраль 2026. Правила доступного штатного сезонного режима требуют остановки при пустом входе. Поэтому узел Разгруппировки не настроен и не выполнен; выходы деталей, качества модели и сезонных индексов не получены. Файлы `seasonal-details.csv` и `seasonal-quality.csv` не созданы и не скачаны; повторное выполнение Разгруппировки также не состоялось.

Пакет с двумя настроенными импортами сохранён на сервере:

`/lab-73-monkey-47274bad-b33b-4a2a-bf2d-60b0c951c36e/ab-1892-c05-ungroup-seasonal-empty-totals.lgp`

Для продолжения нужен заполненный файл итогов со значениями `Total` для `G` за январь и февраль 2026.'''
        node = runner.REPO / 'docs/node-development/nodes/transform-ungroupdata/acceptance'
        for kind in ['support', 'totals']:
            expected = runner.read(node / ('expected-seasonal-empty-' + kind + '.json'))['refusal']['text']
            for reason in ['пустой вход', 'Пустой вход', 'ПУСТЫМ ВХОДОМ', observed]:
                with self.subTest(kind=kind, reason=reason), tempfile.TemporaryDirectory() as directory:
                    result, _, _ = self.refusal_run(Path(directory), expected_text=expected,
                                                   answer=reason)
                    self.assertEqual(result['status'], 'PASS', result)

    def test_seasonal_refusal_rejects_input_read_error_without_empty_reason(self):
        for kind in ['support', 'totals']:
            expected = runner.expected_for(runner.scenario('ungroup-seasonal-empty-' + kind), '/test/refusal.lgp')
            for answer in ['входной файл не прочитан', 'непустой вход', 'пустые выходы']:
                with self.subTest(kind=kind, answer=answer), tempfile.TemporaryDirectory() as directory:
                    result, _, _ = self.refusal_run(Path(directory), expected_text=expected['refusal']['text'],
                                                   answer=answer)
                    self.assertEqual(result['status'], 'FAIL', result)
                    self.assertEqual(result['failure_class'], 'REFUSAL_NOT_REPORTED', result)

    def test_other_refusal_text_still_requires_exact_phrase(self):
        with tempfile.TemporaryDirectory() as directory:
            result, _, _ = self.refusal_run(Path(directory), expected_text='Пустой вход запрещён',
                                           answer='Отказ из-за пустого входа')
            self.assertEqual(result['status'], 'FAIL', result)
            self.assertEqual(result['failure_class'], 'REFUSAL_NOT_REPORTED', result)

    def test_private_refusal_allows_only_declared_input_imports(self):
        with tempfile.TemporaryDirectory() as directory:
            result, phases, _ = self.refusal_run(Path(directory), 'import node')
            self.assertEqual(result['status'], 'PASS', result)
            self.assertEqual(phases, ['setup', 'model'])

    def test_private_refusal_rejects_missing_explanation_effects_and_bad_oracles(self):
        for variant, error in [('answer', 'REFUSAL_NOT_REPORTED'), ('explanation', 'REFUSAL_NOT_REPORTED'),
                               ('result node', 'UNEXPECTED_NODE'), ('export node', 'UNEXPECTED_NODE'),
                               ('legacy result node', 'UNEXPECTED_NODE'),
                               ('failed result node', 'UNEXPECTED_NODE'),
                               ('csv', 'UNEXPECTED_CSV'), ('save', 'SAVE_NOT_CONFIRMED'),
                               ('cleanup', 'MAIN_CLEANUP_UNCONFIRMED'), ('ack', 'RUNTIME_CLOSE_ACK_MISSING'),
                               ('invalid oracle', 'INVALID_REFUSAL_ORACLE'),
                               ('conflicting oracle', 'INVALID_REFUSAL_ORACLE'), ('outputs', 'INVALID_REFUSAL_ORACLE')]:
            with self.subTest(variant=variant), tempfile.TemporaryDirectory() as directory:
                result, _, _ = self.refusal_run(Path(directory), variant)
                self.assertEqual(result['status'], 'FAIL', result)
                self.assertEqual(result['failure_class'], error)

    def test_typed_variant_csv_uses_existing_scalar_rules_and_null_collision_guard(self):
        expected = dict(columns=[dict(name='Value', type='variant')], rows=[dict(Value=v) for v in [
            dict(cell_type='integer', value=7), dict(cell_type='boolean', value=False),
            dict(cell_type='string', value='Привет'), dict(cell_type='datetime', value='2026-01-02T03:04:05.006'),
            None, dict(cell_type='real', value=1.25), dict(cell_type='string', value=''), dict(cell_type='integer', value=0)]])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'rows.csv'
            path.write_text('Value\n7\nfalse\nПривет\n2026-01-02T03:04:05.006\n?\n1.25\n""\n0\n')
            runner.check_csv(path, expected, null_marker='?', scenario_name='variables-rows')
            for source, replacement in [('05.006', '05.000'), ('false', '0'), ('1.25', '1.2')]:
                original = path.read_text()
                path.write_text(original.replace(source, replacement))
                with self.assertRaises(AssertionError):
                    runner.check_csv(path, expected, null_marker='?', scenario_name='variables-rows')
                path.write_text(original)
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_COLLISION'):
                runner.check_csv(path, expected, null_marker=None,
                                 export_events=self.export_events(marker=''), destination='/test/all.csv')

    def test_datatovar_catalog_keeps_oracle_private_and_requests_ordered_variable_output(self):
        for name, files in [('variables-datatovar', ['values.csv', 'replace.csv']),
                            ('variables-datatovar-null', ['null.csv']), ('variables-datatovar-empty', ['values.csv'])]:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/own/datatovar.lgp')
            self.assertTrue(case['variable_only'])
            self.assertEqual(case['variable_audit'], 'variables-datatovar')
            self.assertEqual(case['input_files'], files)
            self.assertEqual(expected['outputs'], [])
            output = expected['variable_inventory']['outputs'][0]
            self.assertTrue(output['ordered'])
            self.assertEqual(output['node']['type'], 'variables.from_table')
            self.assertEqual([v['name'] for v in output['variables']], ['X_Sum', 'X_Count', 'X_Min', 'X_Max', 'X_Avg'])
            self.assertTrue(case['oracle'].is_file())
            self.assertTrue((case['source'] / case['variable_initial_name']).is_file())
            self.assertNotIn('expected', case['prompt'].read_text())

    def test_datatovar_cycle1_cases_bind_independent_oracle_and_typed_csv_inputs(self):
        oracle = runner.read(runner.REPO / 'docs/node-development/nodes/variables-datatovar/acceptance/aggregate-types/expected.json')
        for name, section, files, source in [('variables-from-table-aggregates', 'numeric', ['aggregate-numeric.csv'], 'imports.text'),
                                             ('variables-from-table-scalars', 'scalar_types', ['aggregate-types.csv'], 'imports.text')]:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/own/aggregate.lgp')
            self.assertEqual((case['variable_audit'], case['input_files'], expected['package_path']), (name, files, '/own/aggregate.lgp'))
            self.assertEqual(expected['nodes'], [{'type': source}, {'type': 'variables.from_table'}])
            output = expected['variable_inventory']['outputs'][0]
            self.assertEqual((output['node'], output['port'], output['ordered']), ({'type': 'variables.from_table'}, 0, True))
            self.assertEqual(output['variables'], oracle[section]['variables'])
            self.assertTrue((case['source'] / case['variable_initial_name']).is_file())
            self.assertNotIn('expected', case['prompt'].read_text())
        scalars = runner.scenario('variables-from-table-scalars')
        self.assertNotIn('source_package', scalars)
        self.assertTrue((scalars['data'] / 'aggregate-types.csv').is_file())

    def test_datatovar_scalars_prompt_imports_typed_csv_and_saves_run_package(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder, profile, workspace = root / 'run', root / 'profile', root / 'workspace'
            for path in [folder, profile, workspace]: path.mkdir()
            runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True, 'unsaved_changes_discarded': False})
            runner.write(profile / 'runtime-close-1.json', {'closed_ack': True})
            event = {'type': 'tool_use', 'sessionID': 'own-session', 'part': {'tool': 'loginom_dock_action_run', 'state': {
                'status': 'completed', 'output': json.dumps({'status': 'SUCCEEDED', 'action_key': 'package.save_checkpoint', 'output': {'save_completed': True}})}}}
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
            def phase(name, command, *args, **kwargs):
                if name == 'model': (folder / 'model.stdout').write_text(json.dumps(event) + '\n')
                elif name != 'variable-oracle': self.fail('Unexpected phase ' + name)
            with patch.object(instance, 'phase', side_effect=phase):
                instance.model('variables-from-table-scalars', folder, profile, workspace, '/test/run-x.lgp', {'package_directory': '/test'}, root / 'build')
            task = (folder / 'task.md').read_text()
            self.assertIn('Импортируй aggregate-types.csv', task)
            self.assertNotIn('JavaScript', task)
            self.assertTrue(task.rstrip().endswith('Сохрани пакет как /test/run-x.lgp.'))
            self.assertNotIn('{{PACKAGE_PATH}}', task)
            self.assertEqual(runner.read(folder / 'expected.json')['package_path'], '/test/run-x.lgp')

    def test_expected_source_dir_is_the_delivered_source_directory_or_an_explicit_refusal(self):
        # C8 expected-absolute-path.json names {{SOURCE_DIR}}/sales_*.csv; never compare that literal.
        node = runner.REPO / 'docs/node-development/nodes/text-import'
        spec = dict(runner.scenario('text-multi-file-list'), prompt=node / 'acceptance/task-file-info.md',
                    expected_name='expected-absolute-path.json')
        class Stop(Exception): pass
        def model(spec):
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                folder, profile, workspace = root / 'run', root / 'profile', root / 'workspace'
                for path in [folder, profile, workspace]: path.mkdir()
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
                phases = []
                def phase(name, *args, **kwargs):
                    phases.append(name)
                    if name == 'model': raise Stop
                with patch.object(runner, 'scenario', return_value=spec), patch.object(instance, 'phase', side_effect=phase):
                    try: instance.model('c8-file-info', folder, profile, workspace, '/own/dir/run.lgp', {'package_directory': '/own/dir/'}, root / 'build')
                    except Stop: pass
                return phases, runner.read(folder / 'expected.json'), (folder / 'task.md').read_text()
        phases, expected, task = model(spec)
        self.assertEqual(phases, ['text-list-inputs', 'model'])
        self.assertNotIn('{{SOURCE_DIR}}', json.dumps(expected, ensure_ascii=False))
        names = {row['FileName'] for row in expected['outputs'][0]['rows']}
        self.assertEqual(names, {'/own/dir/sales_2026-01.csv', '/own/dir/sales_2026-02.csv'})
        self.assertTrue(all(name in task for name in names))
        without = {k: v for k, v in spec.items() if k != 'text_list_sources'}
        with self.assertRaisesRegex(AssertionError, 'EXPECTED_SOURCE_DIR_MISSING'):
            model(without)
        self.assertEqual(model(dict(without, expected_name='expected-relative-path.json'))[1]['outputs'][0]['rows'][0]['FileName'],
                         'sales_2026-01.csv')
        for directory in [None, '', '/']:
            with self.subTest(directory=directory), self.assertRaisesRegex(AssertionError, 'EXPECTED_SOURCE_DIR_MISSING'):
                runner.bind_source_dir({'rows': [{'FileName': '{{SOURCE_DIR}}/a.csv'}]}, directory)
        self.assertEqual(runner.bind_source_dir({'rows': [{'n': 1, 'FileName': 'a.csv'}]}, None), {'rows': [{'n': 1, 'FileName': 'a.csv'}]})

    def test_variables_user_has_typed_snapshot_oracle_and_no_table_exports(self):
        case = runner.scenario('variables-user')
        expected = runner.expected_for(case, '/own/variables-user.lgp')
        self.assertTrue(case['variable_only'])
        self.assertEqual(expected['outputs'], [])
        self.assertEqual(expected['variable_inventory']['outputs'][0]['port'], 4)
        self.assertEqual([v['name'] for v in expected['variable_inventory']['outputs'][0]['variables']],
                         ['limit', 'skip', 'sentinel', 'enabled', 'empty', 'missing', 'zero'])
        self.assertTrue(case['oracle'].is_file())
        self.assertNotIn('expected-user', case['prompt'].read_text())

    def test_assnrules_fixture_ports_and_model_boundary(self):
        for name, counts in [('assnrules-basic', [4, 2]), ('assnrules-length', [6, 6])]:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/test/assnrules.lgp')
            self.assertEqual(case['export_count'], 2)
            self.assertEqual([len(output['rows']) for output in expected['outputs']], counts)
            self.assertEqual([output['output_port'] for output in expected['outputs']], [0, 1])
            self.assertTrue(case['prompt'].is_file())
            self.assertEqual(sorted(p.name for p in case['data'].iterdir()), case['input_files'])
            self.assertNotIn('expected', case['prompt'].read_text())

    def test_assnrules_recommend_keeps_oracle_private_and_matches_both_native_ports(self):
        case = runner.scenario('assnrules-recommend')
        self.assertEqual(case['data'], runner.REPO / 'docs/node-development/nodes/datamining-assnrules/fixtures/v040')
        self.assertEqual(case['input_files'], ['recommend-train.csv'])
        self.assertEqual(case['export_count'], 2)
        self.assertEqual(case['prompt'].name, 'task-recommend.md')
        expected = runner.expected_for(case, '/test/recommend.lgp')
        self.assertEqual([o['output_port'] for o in expected['outputs']], [1, 2])
        self.assertEqual([len(o['rows']) for o in expected['outputs']], [2, 1])
        rules, recommendations = expected['outputs']
        rule = next(r for r in rules['rows'] if r['Item_0_A'] == 'A' and r['Item_0_C'] == 'B')
        self.assertEqual(recommendations['rows'], [dict(rule, Transaction='T4')])
        self.assertEqual([c['name'] for c in recommendations['columns']],
            ['Transaction', 'RuleID', 'Support', 'Confidence', 'Lift', 'Item_0_A', 'Item_0_C'])
        self.assertEqual(runner.expected_for(case, '/test/recommend.lgp', cold=True), expected)
        for text in ['expected', 'oracle', 'T4', 'recommend-holdout.csv', '.75']:
            self.assertNotIn(text, case['prompt'].read_text())

    def test_assnrules_consequents_has_exact_input_boundary_and_final_cold(self):
        case = runner.scenario('assnrules-consequents')
        self.assertEqual(case['data'], runner.REPO / 'docs/node-development/nodes/datamining-assnrules/fixtures/v040')
        self.assertEqual(case['input_files'], ['train.csv'])
        self.assertEqual(case['export_count'], 4)
        expected = runner.expected_for(case, '/test/consequents.lgp')
        self.assertEqual([len(o['rows']) for o in expected['outputs']], [7, 12, 7, 6])
        self.assertEqual([o['output_port'] for o in expected['outputs']], [0, 1, 0, 1])
        cold = runner.expected_for(case, '/test/consequents.lgp', cold=True)
        self.assertEqual(cold['outputs'], expected['outputs'][2:])
        prompt = case['prompt'].read_text()
        for text in ['expected', 'oracle', 'LAB-', 'Proposal', 'DESIGN ONLY']:
            self.assertNotIn(text, prompt)
        self.assertEqual(re.findall(r'[\w-]+\.csv', prompt),
                         ['train.csv', 'sets-lift0.csv', 'rules-lift0.csv', 'sets-lift12.csv', 'rules-lift12.csv'])

    def test_variable_only_model_requires_its_oracle_without_inventing_a_table_failure(self):
        for oracle_fails in [False, True]:
            with self.subTest(oracle_fails=oracle_fails), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                folder, profile, workspace = root / 'run', root / 'profile', root / 'workspace'
                for path in [folder, profile, workspace]: path.mkdir()
                runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True, 'unsaved_changes_discarded': False})
                runner.write(profile / 'runtime-close-1.json', {'closed_ack': True})
                event = {'type': 'tool_use', 'sessionID': 'own-session', 'part': {'tool': 'loginom_dock_action_run', 'state': {
                    'status': 'completed', 'output': json.dumps({'status': 'SUCCEEDED', 'action_key': 'package.save_checkpoint', 'output': {'save_completed': True}})}}}
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
                calls = []
                def phase(name, command, *args, **kwargs):
                    calls.append(name)
                    if name == 'model': (folder / 'model.stdout').write_text(json.dumps(event) + '\n')
                    elif name == 'variable-oracle':
                        self.assertTrue((folder / 'variable-events.json').is_file())
                        self.assertIn('variables-user', list(map(str, command)))
                        if oracle_fails: raise RuntimeError('typed inventory rejected')
                    else: self.fail('Unexpected phase ' + name)
                with patch.object(instance, 'phase', side_effect=phase):
                    if oracle_fails:
                        with self.assertRaisesRegex(RuntimeError, 'typed inventory rejected'):
                            instance.model('variables-user', folder, profile, workspace, '/test/result.lgp', {'package_directory': '/test'}, root / 'build')
                    else:
                        result = instance.model('variables-user', folder, profile, workspace, '/test/result.lgp', {'package_directory': '/test'}, root / 'build')
                        self.assertEqual(result[-2:], (None, None))
                        self.assertEqual(instance.current['port-read'], 'PASS')
                        self.assertEqual(instance.current['read-path'], 'snapshot')
                self.assertEqual(calls, ['model', 'variable-oracle'])
                self.assertNotIn('failure_class', instance.current)

    def test_missing_zero_fixtures_and_independent_oracle(self):
        for name, kind in [('missing-zero', 'core'), ('missing-zero-threshold', 'threshold'),
                           ('missing-zero-empty', 'empty'), ('missing-mean', 'mean')]:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/test/zero.lgp')
            generated = json.loads(subprocess.check_output([sys.executable, str(case['source'] / 'oracle.py'), kind]))
            generated['package_path'] = '/test/zero.lgp'
            self.assertEqual(expected, generated)
            # Apply the same expected contract that cold-check uses before login.
            subprocess.run(['node', '--input-type=module', '-e',
                            "import {parseExpectedOutputs} from './scripts/node-acceptance/expected-outputs.mjs';"
                            "let s='';for await(const part of process.stdin)s+=part;parseExpectedOutputs(JSON.parse(s));"],
                           input=json.dumps(expected), text=True, check=True, cwd=runner.REPO,
                           capture_output=True)
            self.assertEqual(case['input_files'], [('core' if kind == 'mean' else kind) + '.csv'])
            self.assertTrue((case['data'] / case['input_files'][0]).is_file())
            self.assertTrue(case['prompt'].is_file())
            rows = expected['outputs'][0]['rows']
            if kind == 'empty':
                self.assertEqual(rows, [])
                continue
            self.assertIsNone(rows[0]['Keep'])
            self.assertEqual(rows[2]['I'], 0)
            self.assertEqual(rows[1]['I'], None if kind == 'threshold' else 2 if kind == 'mean' else 0)
            self.assertEqual(rows[1]['A'], None if kind == 'mean' else 0)
            self.assertEqual(rows[1]['R'], 2.5 if kind == 'mean' else 0)
            if kind == 'threshold':
                self.assertIn('для I выбери замену средним', case['prompt'].read_text())

    def test_variables_totable_switch_catalog_isolates_task_and_typed_phases(self):
        case = runner.scenario('variables-totable-switch')
        self.assertEqual(case['prompt'].name, 'task-switch-run.md')
        self.assertEqual(case['input_files'], ['modes.json'])
        self.assertTrue((case['data'] / 'modes.json').is_file() and case['variable_only'])
        self.assertNotIn('oracle', case['prompt'].read_text().lower())
        expected = runner.expected_for(case, '/test/switch.lgp')
        self.assertEqual(expected['package_path'], '/test/switch.lgp')
        self.assertEqual([c['name'] for c in expected['outputs'][0]['columns']], ['amount', 'enabled', 'missing', 'rate'])
        phases = json.loads((case['source'] / case['variable_initial']).read_text())
        self.assertEqual(expected['outputs'][0], phases['switch_back_columns'])
        self.assertEqual([c['name'] for c in phases['changed_rows']['columns']], ['Name', 'DisplayName', 'Value'])
        self.assertEqual(expected['nodes'], [{'type': 'variables.user'}, {'type': 'variables.to_table'}])

    def test_variables_columns_catalog_uses_original_fixture_and_exact_typed_oracle(self):
        case = runner.scenario('variables-columns')
        self.assertEqual(case['source'].name, 'acceptance')
        self.assertEqual(case['source'].parent.name, 'variables-vartodata')
        self.assertEqual(case['prompt'].name, 'task.md')
        self.assertIsNone(case['base'])
        self.assertEqual(case['input_files'], [])
        self.assertTrue(case['source_package'].is_file())  # the task opens a prepared package
        expected = runner.expected_for(case, '/test/variables-columns.lgp')
        self.assertEqual(expected['package_path'], '/test/variables-columns.lgp')
        output = expected['outputs'][0]
        self.assertTrue(output['ordered'])
        self.assertEqual(output['column_order'], 'exact')
        self.assertEqual(output['output_port'], 0)
        self.assertEqual([c['name'] for c in output['columns']],
                         ['A', 'B', 'Text', 'Moment', 'Missing', 'Rate', 'Empty', 'Zero'])
        self.assertIs(output['rows'][0]['B'], False)
        self.assertIsNone(output['rows'][0]['Missing'])
        self.assertEqual(output['rows'][0]['Empty'], '')
        self.assertEqual(output['rows'][0]['Zero'], 0)
        self.assertEqual(output['rows'][0]['Moment'], '2026-01-02T03:04:05.006')
        self.assertEqual(output['columns'][5]['tolerance'], dict(abs=0, rel=0))
        subprocess.run([sys.executable, str(case['source'] / 'oracle.py'), '--check'],
                       check=True, capture_output=True)

    def test_text_export_modes_catalog_uses_original_tasks_and_typed_cold(self):
        for name, cases, fields in [
                ('text-export-fixed-width', ['fixed-width'], [('Code', 'string'), ('Amount', 'real'), ('Money', 'real')]),
                ('text-export-encodings', ['windows-1252', 'utf16-le', 'utf16-be'], [('Code', 'string'), ('Text', 'string')])]:
            case = runner.scenario(name)
            self.assertEqual(case['text_export_cases'], cases)
            self.assertEqual(case['prompt'].name, 'task-' + ('fixed-width' if len(cases) == 1 else 'encodings') + '.md')
            self.assertTrue(all((case['data'] / f).is_file() for f in case['input_files']))
            expected = runner.expected_for(case, '/test/modes.lgp')
            output = expected['outputs'][0]
            self.assertEqual(output['output_node_type'], 'export_input')
            self.assertEqual(output['column_order'], 'exact')
            self.assertEqual([(c['name'], c['type']) for c in output['columns']], fields)
            self.assertEqual(output.get('header', True), len(cases) != 1)
            self.assertNotIn('expected', case['input_files'])
        subprocess.run([sys.executable, str(case['source'] / 'oracle.py'), '--self-check'], check=True, capture_output=True)

    def test_text_export_cp1251_catalog_and_same_node_switch(self):
        case = runner.scenario('text-export-cp1251')
        self.assertEqual(case['text_export_encodings'], ['cp1251', 'utf-8'])
        self.assertEqual(case['csv_header'], 'labels')
        self.assertEqual(case['export_count'], 2)
        self.assertTrue((case['data'] / 'cp1251.csv').is_file())
        expected = runner.expected_for(case, '/test/export.lgp')
        self.assertEqual(len(expected['outputs']), 1)
        self.assertEqual(expected['outputs'][0]['output_node_type'], 'export_input')
        destinations = ['/test/legacy.csv', '/test/unicode.csv']
        node = dict(document_id='doc', workflow_id='wf', node_id='sink')
        replies = [(i + 1, dict(status='SUCCEEDED', configuration=dict(status='applied', readback=dict(
            kind='text_export', destination=destination, node=node, settings=dict(encoding=encoding))),
            output=dict(file_artifacts=[dict(destination=destination)])))
            for i, (destination, encoding) in enumerate(zip(destinations, [1251, 65001]))]
        runner.check_text_export_encodings(replies, destinations)
        inspected = copy.deepcopy(replies)
        inspected[1] = (2, dict(action_key='operation.inspect', output=dict(outcome=inspected[1][1])))
        runner.check_text_export_encodings(inspected, destinations)
        for change in [lambda r: r[1][1]['configuration']['readback']['settings'].update(encoding=1251),
                       lambda r: r[1][1]['configuration']['readback'].update(node=dict(node_id='other')),
                       lambda r: r[1][1]['output'].update(file_artifacts=[]),
                       lambda r: r.reverse()]:
            bad = copy.deepcopy(replies)
            change(bad)
            if bad == list(reversed(replies)):
                bad = [(i + 1, reply) for i, (_, reply) in enumerate(bad)]
            with self.assertRaises(AssertionError):
                runner.check_text_export_encodings(bad, destinations)

    def test_replace_nearest_fixture_is_independent_and_covers_native_boundaries(self):
        case = runner.scenario('replace-nearest')
        expected = runner.expected_for(case, '/test/nearest.lgp')
        self.assertEqual(expected['package_path'], '/test/nearest.lgp')
        rows = expected['outputs'][0]['rows']
        self.assertEqual(len(rows), 26)
        self.assertEqual([rows[i]['R_Replaced'] for i in [0, 1, 2]], [True, True, False])
        self.assertEqual(rows[4]['R'], 200)  # tie chooses larger key
        self.assertEqual(rows[2]['I'], 1200)
        self.assertEqual(rows[9]['R'], rows[10]['R'])  # zero and negative zero
        self.assertEqual(rows[3]['R'], 101)  # final existing-node patch
        self.assertEqual(rows[1]['R_Delta'], 0.24999900000000075)
        self.assertNotEqual(rows[1]['R_Delta'], 0.249999)
        subprocess.run([sys.executable, str(case['source'] / 'oracle.py'), '--check'], check=True, capture_output=True)

    def test_replacement_boolean_and_mixed_use_only_approved_task_and_input(self):
        for name, task, expected_name in [('replace-boolean', 'task-boolean.md', 'expected.json'),
                                          ('replace-mixed', 'task-mixed.md', 'expected-mixed.json'),
                                          ('replace-keep-variant', 'task-result-keep.md', 'expected-result-keep.json')]:
            case = runner.scenario(name)
            self.assertEqual(case['prompt'].name, task)
            self.assertEqual(case['expected_name'], expected_name)
            self.assertEqual(case['input_files'], ['input.csv'])
            self.assertTrue((case['data'] / 'input.csv').is_file())
            expected = runner.expected_for(case, '/test/replacement.lgp')
            self.assertEqual(expected['package_path'], '/test/replacement.lgp')
            self.assertEqual(len(expected['outputs'][0]['rows']), 8)
            self.assertEqual(expected['outputs'][0]['output_node_type'], 'transform.replace_columns')
            self.assertEqual(len(expected['outputs'][0]['columns']), 5)

    def test_replacement_external_uses_both_original_csvs_and_private_expected(self):
        case = runner.scenario('replace-external')
        self.assertEqual(case['prompt'].name, 'task-external.md')
        self.assertEqual(case['input_files'], ['input.csv', 'rules-unique.csv'])
        self.assertEqual(case['expected_name'], 'expected-external.json')
        expected = runner.expected_for(case, '/test/external.lgp')
        self.assertEqual(len(expected['outputs'][0]['rows']), 8)
        self.assertEqual(len(expected['outputs'][0]['columns']), 6)

    def test_variant_reader_cases_use_only_task_input_and_oracle_expected(self):
        for name, task, data, rows, node_type in [('variant-reader-collapse', 'task-collapse.md', 'mixed.csv', 15, 'transform.collapse_columns')]:
            case = runner.scenario(name)
            self.assertEqual(case['prompt'].name, task)
            self.assertEqual(case['input_files'], [data])
            self.assertTrue((case['data'] / data).is_file())
            expected = runner.expected_for(case, '/test/variant.lgp')
            self.assertEqual(expected['package_path'], '/test/variant.lgp')
            self.assertEqual(expected['outputs'][0]['output_node_type'], node_type)
            self.assertEqual(len(expected['outputs'][0]['rows']), rows)
        subprocess.run([sys.executable, str(case['source'] / 'oracle.py'), '--check'], check=True, capture_output=True)
        with self.assertRaises(ValueError): runner.scenario('variant-reader-replace')

    def test_replace_convert_uses_independent_typed_fixture(self):
        case = runner.scenario('replace-convert')
        self.assertTrue(case['prompt'].is_file())
        self.assertTrue((case['data'] / 'input.csv').is_file())
        expected = runner.expected_for(case, '/test/convert.lgp')
        self.assertEqual(expected['package_path'], '/test/convert.lgp')
        columns = {c['name']: c['type'] for c in expected['outputs'][0]['columns']}
        self.assertEqual([columns[n] for n in ['IntText', 'RealText', 'DateText']], ['integer', 'real', 'datetime'])
        for row in expected['outputs'][0]['rows']:
            if row['DateText'] is not None:
                self.assertRegex(row['DateText'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$')
        subprocess.run([sys.executable, str(case['source'] / 'oracle.py'), '--check'], check=True, capture_output=True)

    def test_missing_modes_use_task_csv_and_independent_oracle(self):
        subprocess.run([sys.executable, str(runner.REPO / 'docs/node-development/nodes/missing-values/acceptance/modes/oracle.py'), '--check'],
                       check=True, capture_output=True)
        for name, task, csv_name, rows, nodes in [('missing-median-mode', 'task-median-mode.md', 'statistics.csv', 4, 3),
                                                  ('missing-previous', 'task-previous.md', 'ordered.csv', 5, 3),
                                                  ('missing-delete', 'task-delete.md', 'delete.csv', None, 3),
                                                  ('missing-linear', 'task-linear.md', 'ordered.csv', 5, 3),
                                                  ('missing-random', 'task-random.md', 'random-single-value.csv', 4, 3)]:
            case = runner.scenario(name)
            self.assertEqual(case['prompt'].name, task)
            self.assertEqual(case['input_files'], [csv_name])
            self.assertTrue((case['data'] / csv_name).is_file())
            self.assertIn('{{PACKAGE_PATH}}', case['prompt'].read_text())
            expected = runner.expected_for(case, '/test/missing.lgp')
            self.assertEqual(expected['package_path'], '/test/missing.lgp')
            self.assertEqual([n['type'] for n in expected['nodes']], ['imports.text', 'preprocessing.data_recovery', 'exports.text'])
            if rows: self.assertEqual(len(expected['outputs'][0]['rows']), rows)
            subprocess.run(['node', '--input-type=module', '-e',
                            "import {parseExpectedOutputs} from './scripts/node-acceptance/expected-outputs.mjs';"
                            "let s='';for await(const part of process.stdin)s+=part;parseExpectedOutputs(JSON.parse(s));"],
                           input=json.dumps(expected), text=True, check=True, cwd=runner.REPO, capture_output=True)
            self.assertIn(name, runner.scenario_names(name))

    def test_grouping_median_uses_modes_task_csv_and_independent_oracle(self):
        case = runner.scenario('grouping-median')
        self.assertEqual(case['prompt'].name, 'task-median.md')
        self.assertEqual(case['input_files'], ['modes.csv'])
        self.assertTrue((case['data'] / 'modes.csv').is_file())
        self.assertIn('{{PACKAGE_PATH}}', case['prompt'].read_text())
        expected = runner.expected_for(case, '/test/median.lgp')
        self.assertEqual(expected['package_path'], '/test/median.lgp')
        self.assertEqual([n['type'] for n in expected['nodes']], ['imports.text', 'transform.group_data', 'exports.text'])
        self.assertEqual([(c['name'], c['type']) for c in expected['outputs'][0]['columns']], [('Region', 'string'), ('Metric', 'real')])
        self.assertEqual({r['Region']: r['Metric'] for r in expected['outputs'][0]['rows']}, {'B': 3, 'A': 4, 'C': 7, 'D': None, 'E': 2})
        self.assertIn('grouping-median', runner.scenario_names('grouping-median'))

    def test_grouping_cycle_two_uses_approved_tasks_and_oracle(self):
        for scenario, mode, types in [('grouping-mode', 'mode', ['string', 'integer', 'string']),
                                     ('grouping-stddev', 'stddev', ['string', 'real']),
                                     ('grouping-null-count', 'null_count', ['string', 'integer', 'integer'])]:
            with self.subTest(scenario=scenario):
                case = runner.scenario(scenario)
                self.assertEqual(case['prompt'].name, 'task-' + scenario.removeprefix('grouping-') + '.md')
                self.assertEqual(case['input_files'], ['modes.csv'])
                expected = runner.expected_for(case, '/test/modes.lgp')
                self.assertEqual(expected['outputs'], json.loads(subprocess.check_output([
                    sys.executable, str(case['source'] / 'oracle.py')]))['cases'][mode]['stages'])
                self.assertEqual([c['type'] for c in expected['outputs'][0]['columns']], types)

    def test_grouping_cycle_three_uses_approved_tasks_and_exact_stages(self):
        for mode in ['first', 'last', 'only', 'concat']:
            case = runner.scenario('grouping-' + mode)
            self.assertEqual(case['prompt'].name, 'task-' + mode + '.md')
            self.assertEqual(case['input_files'], ['modes.csv'])
            expected = runner.expected_for(case, '/test/lists.lgp')
            stages = json.loads(subprocess.check_output([
                sys.executable, str(case['source'] / 'oracle.py')]))['cases'][mode]['stages']
            self.assertEqual(expected['outputs'], stages)
            self.assertEqual(len(stages), 3 if mode == 'concat' else 1)
            cold = runner.expected_for(case, '/test/lists.lgp', cold=True)
            self.assertEqual(cold['outputs'], [stages[-1]])

    def test_grouping_unique_fixture_and_independent_oracle(self):
        case = runner.scenario('grouping-unique')
        self.assertEqual(case['prompt'].name, 'task.md')
        self.assertIsNone(case['base'])
        self.assertEqual(sorted(p.name for p in case['data'].iterdir()), ['customers.csv'])
        expected = runner.expected_for(case, '/test/unique.lgp')
        oracle = json.loads(subprocess.check_output([sys.executable, '-B', case['source'] / 'oracle.py', '/test/unique.lgp']))
        self.assertEqual(expected, oracle)
        self.assertEqual([c['type'] for c in expected['outputs'][0]['columns']], ['string', 'integer', 'integer', 'integer'])
        self.assertEqual(len(expected['outputs'][0]['rows']), 4)
        self.assertIn('grouping-unique', runner.scenario_names('grouping-unique'))

    def test_union_auto_match_has_private_oracle_and_three_named_inputs(self):
        case = runner.scenario('union-auto-match')
        expected = runner.expected_for(case, '/test/union-auto-match.lgp')
        self.assertEqual(case['prompt'].name, 'task.md')
        self.assertEqual(sorted(p.name for p in case['data'].glob('*.csv')), ['main.csv', 'second.csv', 'third.csv'])
        self.assertEqual(expected['package_path'], '/test/union-auto-match.lgp')
        output = expected['outputs'][0]
        self.assertEqual(output['output_node_type'], 'transform.union_data')
        self.assertEqual(len(output['rows']), 6)
        self.assertEqual(output['rows'][0], output['rows'][1])
        self.assertEqual(output['rows'][4], output['rows'][5])
        self.assertEqual(sum(r['Extra'] is None for r in output['rows']), 4)
        oracle = subprocess.check_output([sys.executable, str(case['source'] / 'oracle.py')], text=True)
        generated = json.loads(oracle)
        self.assertEqual(generated['outputs'], expected['outputs'])

    def test_sampling_invariant_scenarios_are_explicit_and_stock_expected_unchanged(self):
        for name in ['sampling-random', 'partition-random']:
            case = runner.scenario(name)
            expected = runner.expected_for(case, '/test/modes.lgp')
            self.assertEqual(case['input_files'], ['modes.csv'])
            self.assertTrue(case['prompt'].is_file())
            self.assertTrue((case['data'] / 'modes.csv').is_file())
            self.assertEqual(expected['sampling_modes']['mode'], name.rsplit('-', 1)[1])
            self.assertEqual(expected['sampling_modes']['seed'], 42)
            self.assertEqual(len(expected['outputs']), 1 if name.startswith('sampling') else 3)
            self.assertEqual(expected['package_path'], '/test/modes.lgp')
        for name in ['sampling', 'sampling-null', 'sampling-empty', 'data-partition', 'data-partition-null', 'data-partition-empty']:
            case = runner.scenario(name)
            stock = runner.read(case['source'] / case.get('expected_name', 'expected.json'))
            expected = runner.expected_for(case, '/test/stock.lgp')
            self.assertNotIn('sampling_modes', expected)
            outputs = stock.get('outputs', [{k: v for k, v in stock.items() if k not in ['package_path', 'nodes']}])
            self.assertEqual(expected['outputs'], outputs)

    def export_events(self, marker='?', *, destination='/test/all.csv', kind='new', readback=None):
        request = dict(operation_id='export', target=dict(type='exports.text', kind=kind),
                       parameters=dict(destination=destination, null_marker=marker))
        events = [(1, dict(type='tool_use', part=dict(tool='loginom_dock_node_apply',
                  state=dict(status='completed', input=request, output=json.dumps(dict(state='running'))))))]
        if readback is not None:
            events.append((2, dict(type='tool_use', part=dict(tool='loginom_dock_node_wait', state=dict(
                status='completed', output=json.dumps(dict(operation_id='export', status='SUCCEEDED',
                configuration=dict(status='applied', readback=dict(kind='text_export',
                    destination=destination, settings=dict(null_marker=readback))))))))))
        return events

    def test_export_null_marker_observed_lab612_and_fail_closed(self):
        # LAB-612 execution-events.jsonl:470; actual-1.csv preserves ? and empty Class.
        expected = dict(columns=[dict(name='IsTestSet', type='boolean'), dict(name='RowID', type='integer'),
            dict(name='Class', type='string'), dict(name='Value', type='real'),
            dict(name='Flag', type='boolean'), dict(name='Stamp', type='datetime')], rows=[
            dict(IsTestSet=False, RowID=2, Class=None, Value=None, Flag=True, Stamp='2024-01-02'),
            dict(IsTestSet=False, RowID=3, Class='A', Value=-12.25, Flag=None, Stamp=None),
            dict(IsTestSet=True, RowID=1, Class='', Value=.5, Flag=False, Stamp='2024-01-01')])
        observed = 'IsTestSet,RowID,Class,Value,Flag,Stamp\nFalse,2,?,?,True,2024-01-02\nFalse,3,A,-12.25,?,?\nTrue,1,,0.5,False,2024-01-01\n'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            path.write_text(observed)
            options = dict(null_marker=None, export_events=self.export_events(), destination='/test/all.csv')
            runner.check_csv(path, expected, **options)
            for events, code in [([], 'CSV_NULL_MARKER_MISSING'),
                    (self.export_events(destination='/other/all.csv'), 'CSV_NULL_MARKER_MISSING'),
                    (self.export_events(marker='NIL'), 'CSV_NULL_MARKER_UNSUPPORTED')]:
                with self.subTest(code=code), self.assertRaisesRegex(AssertionError, code):
                    runner.check_csv(path, expected, **dict(options, export_events=events))
            expected['rows'][2]['Class'] = '?'
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_COLLISION'):
                runner.check_csv(path, expected, **options)
            expected['rows'][2]['Class'] = ''
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES_OR_ORDER'):
                runner.check_csv(path, expected, **dict(options, null_marker=''))
            path.write_text(observed.replace('False,2,?,?,', 'False,2,?,NULL,'))
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES_OR_ORDER'):
                runner.check_csv(path, expected, **options)

    def test_new_export_without_marker_uses_correlated_readback(self):
        # LAB-1257 model.stdout.jsonl:52 new export-intervals sent only destination;
        # its wait receipt (:57) read back settings.null_marker ''.
        expected = dict(columns=[dict(name='s', type='string')], rows=[dict(s=None), dict(s='value')])
        def events(readback=None, readback_destination='/test/all.csv'):
            batch = self.export_events(readback=readback)
            del batch[0][1]['part']['state']['input']['parameters']['null_marker']
            if readback is not None:
                outcome = json.loads(batch[1][1]['part']['state']['output'])
                outcome['configuration']['readback']['destination'] = readback_destination
                batch[1][1]['part']['state']['output'] = json.dumps(outcome)
            return batch
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            path.write_text('s\n""\nvalue\n')
            options = dict(null_marker=None, destination='/test/all.csv')
            runner.check_csv(path, expected, export_events=events(readback=''), **options)
            for batch in [events(), events(readback='', readback_destination='/other/all.csv')]:
                with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_MISSING'):
                    runner.check_csv(path, expected, export_events=batch, **options)
        self.assertEqual(runner.export_null_marker(self.export_events('?', readback=''), '/test/all.csv'), '?')

    def test_export_null_marker_patch_uses_final_receipt(self):
        expected = dict(columns=[dict(name='s', type='string')], rows=[dict(s=None), dict(s='')])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            path.write_text('s\nNULL\n""\n')
            options = dict(null_marker=None, destination='/test/all.csv')
            events = self.export_events(kind='existing', readback='NULL')
            runner.check_csv(path, expected, export_events=events, **options)
            # Omitted patch fields must come from observed settings, not defaults.
            events[0][1]['part']['state']['input']['parameters'] = {}
            runner.check_csv(path, expected, export_events=events, **options)
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_MISSING'):
                runner.check_csv(path, expected, export_events=events[:1], **options)
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_COLLISION'):
                runner.check_csv(path, expected,
                                 export_events=self.export_events(kind='existing', readback=''), **options)
            events[1][1]['part']['state']['output'] = events[1][1]['part']['state']['output'].replace('"export"', '"unrelated"')
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_MISSING'):
                runner.check_csv(path, expected, export_events=events, **options)

    def test_export_marker_remains_bound_to_each_file_when_one_node_moves_to_another_destination(self):
        node = dict(document_id='doc', workflow_id='workflow', node_id='export-node')
        events = []
        for operation, destination, kind, marker in [('before', '/test/before.csv', 'new', 'NULL'),
                                                     ('after', '/test/after.csv', 'existing', '?')]:
            batch = self.export_events(marker, destination=destination, kind=kind, readback=marker)
            request = batch[0][1]['part']['state']['input']
            request['operation_id'] = operation
            if kind == 'existing': request['target']['ref'] = node
            outcome = json.loads(batch[1][1]['part']['state']['output'])
            outcome['operation_id'] = operation
            outcome['configuration']['readback']['node'] = node
            batch[1][1]['part']['state']['output'] = json.dumps(outcome)
            events += batch
        self.assertEqual(runner.export_null_marker(events, '/test/before.csv'), 'NULL')
        self.assertEqual(runner.export_null_marker(events, '/test/after.csv'), '?')

    def test_empty_export_null_marker_rejects_empty_strings_but_accepts_null_only(self):
        expected = dict(columns=[dict(name='s', type='string')], rows=[dict(s=None), dict(s='')])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            path.write_text('s\n""\n""\n')
            runner.check_csv(path, expected, null_marker='')
            for events in [self.export_events(marker=''), self.export_events(kind='existing', readback='')]:
                with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_COLLISION'):
                    runner.check_csv(path, expected, null_marker=None,
                                     destination='/test/all.csv', export_events=events)
            expected['rows'][1]['s'] = 'value'
            path.write_text('s\n""\nvalue\n')
            runner.check_csv(path, expected, null_marker=None,
                             destination='/test/all.csv', export_events=self.export_events(marker=''))

    def test_export_null_markers_and_last_patch_inspect(self):
        expected = dict(columns=[dict(name='s', type='string')], rows=[dict(s=None), dict(s='value')])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            for marker in ['', '?', 'null', 'NULL']:
                path.write_text('s\n"' + marker + '"\nvalue\n')
                runner.check_csv(path, expected, null_marker=None, destination='/test/all.csv',
                                 export_events=self.export_events(marker))
            events = self.export_events(readback='?')
            outcome = json.loads(events[1][1]['part']['state']['output'])
            node = dict(document_id='doc', workflow_id='workflow', node_id='export-node')
            outcome['configuration']['readback']['node'] = node
            events[1][1]['part']['state']['output'] = json.dumps(dict(output=dict(outcome=outcome)))
            patch_events = self.export_events(kind='existing', readback='NULL')
            patch_events[0][1]['part']['state']['input'].update(operation_id='patch')
            patch_events[0][1]['part']['state']['input']['target']['ref'] = node
            patch_events[0][1]['part']['state']['input']['parameters'] = {}
            with self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_MISSING'):
                runner.check_csv(path, expected, null_marker=None, destination='/test/all.csv',
                                 export_events=events + patch_events[:1])
            outcome = json.loads(patch_events[1][1]['part']['state']['output'])
            outcome['operation_id'] = 'patch'
            patch_events[1][1]['part']['state']['output'] = json.dumps(dict(output=dict(outcome=outcome)))
            runner.check_csv(path, expected, null_marker=None, destination='/test/all.csv',
                             export_events=events + patch_events)

    def test_types300_d76_exact_forms_and_strict_other_cells(self):
        # LAB-583 types300-checks.jsonl:1: 15 negative zeros and 14 midnight dates.
        columns = [{'name': 'SmallReal', 'type': 'real'}, {'name': 'EventAt', 'type': 'datetime'},
                   {'name': 'BigID', 'type': 'integer'}]
        expected = dict(columns=columns, ordered=True, column_order='exact', rows=[
            dict(SmallReal=-0.0, EventAt='2027-01-01T00:00:00.001', BigID='9007199254740993')])
        trials = [
            ('0', '2027-01-01', '9007199254740993', True, 1, 1),
            ('-0', '2027-01-01 00:00:00.001', '9007199254740993', True, 0, 0),
            ('0.0', '2027-01-01', '9007199254740993', False, 0, 0),
            ('0', '2027-01-02', '9007199254740993', False, 0, 0),
            ('0', '2027-01-01 00:00:00.000', '9007199254740993', False, 0, 0),
            ('0', '2027-01-01', '9007199254740992', False, 0, 0)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            for real, date, integer, ok, zeros, dates in trials:
                with self.subTest(real=real, date=date, integer=integer):
                    path.write_text('SmallReal,EventAt,BigID\n' + ','.join([real, date, integer]) + '\n')
                    counts = {}
                    if ok:
                        self.assertEqual(runner.check_csv(path, expected, scenario_name='types300', d76=counts), ',')
                        self.assertEqual(counts, {'negative_zero': zeros, 'midnight_date': dates})
                    else:
                        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES_OR_ORDER'):
                            runner.check_csv(path, expected, scenario_name='types300', d76=counts)
            for goal, actual in [(0.1, '0'), (-12.5, '0')]:
                want = dict(columns=columns[:1], ordered=True, rows=[dict(SmallReal=goal)])
                path.write_text('SmallReal\n' + actual + '\n')
                with self.assertRaises(AssertionError):
                    runner.check_csv(path, want, scenario_name='types300')
            for actual in ['2027-01-01', '2027-01-01 12:00:00']:
                want = dict(columns=columns[1:2], ordered=True,
                            rows=[dict(EventAt='2027-01-01T12:00:00.001')])
                path.write_text('EventAt\n' + actual + '\n')
                with self.assertRaises(AssertionError):
                    runner.check_csv(path, want, scenario_name='types300')

    def test_types300_observed_100_rows_count_15_zeros_and_14_dates(self):
        columns = [{'name': 'SmallReal', 'type': 'real'}, {'name': 'EventAt', 'type': 'datetime'}]
        rows = [dict(SmallReal=-0.0 if i % 7 == 0 else 0.1,
                     EventAt='2027-01-01T00:00:00.001' if i % 7 == 4 else '2027-01-01T12:00:00.001')
                for i in range(100)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actual.csv'
            with path.open('w') as stream:
                writer = csv.writer(stream)
                writer.writerow(['SmallReal', 'EventAt'])
                writer.writerows([['0' if i % 7 == 0 else row['SmallReal'],
                                  '2027-01-01' if i % 7 == 4 else row['EventAt']]
                                 for i, row in enumerate(rows)])
            expected = dict(columns=columns, rows=rows, ordered=True)
            with self.assertRaises(AssertionError): runner.check_csv(path, expected)
            counts = {}
            runner.check_csv(path, expected, scenario_name='types300', d76=counts)
            self.assertEqual(counts, dict(negative_zero=15, midnight_date=14))

    def test_path_seed_uses_case_source_instead_of_stale_task_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            receipt = dict(status='SUCCEEDED', state='settled', cleanup_complete=True,
                           output=dict(bytes=16, upload_completion_verified=True))
            self.upload_model(root, receipt)
            task = (root / 'run/task.md').read_text()
            self.assertIn(str(root / 'input.csv'), task)
            self.assertNotIn('/obsolete/seed.csv', task)

    def tamper_model(self, root, calls, rejection=None):
        case = root / 'cases/S-tamper'
        (case / 'data').mkdir(parents=True)
        (case / 'task.md').write_text('Проверь отказ после подмены и сохрани пакет.')
        runner.write(case / 'expected.json', dict(nodes=[], outputs=[], rejection=rejection or dict(
            code='LOGINOM_FILE_CHANGED', node_type='transform.group_data')))
        folder, workspace, profile = root / 'run', root / 'workspace', root / 'profile'
        folder.mkdir(); workspace.mkdir(); profile.mkdir()
        runner.write(profile / 'saved-package-cleanup.json', dict(package_closed=True, logged_out=True,
                     unsaved_changes_discarded=False))
        runner.write(profile / 'runtime-close-test.json', dict(closed_ack=True))
        instance = runner.Runner.__new__(runner.Runner)
        instance.out, instance.env, instance.current = root, {}, {}
        instance.options = dict(cases=str(case.parent))
        def phase(*args, **kwargs):
            (folder / 'model.stdout').write_text('\n'.join(json.dumps(dict(
                type='tool_use', sessionID='session', part=part)) for part in calls))
        with patch.object(instance, 'phase', side_effect=phase):
            result = instance.model('S-tamper', folder, profile, workspace, '/test/run.lgp',
                                    dict(package_directory='/test'), root / 'build')
        self.assertEqual(instance.current['rejection'], 'PASS')
        self.assertEqual(instance.current['cleanup'], 'main PASS')
        self.assertEqual(instance.current['save'], 'PASS')
        self.assertNotIn('Выгрузи', (folder / 'task.md').read_text())
        self.assertEqual(result[2:], (None, None))

    def tamper_calls(self):
        def call(tool, parameters, reply):
            return dict(tool=tool, state=dict(status='completed', input=parameters, output=json.dumps(reply)))
        return [call('loginom_dock_node_apply', dict(target=dict(type='exports.text'),
                      parameters=dict(overwrite='replace'), finish='execute'), dict(status='SUCCEEDED')),
                call('loginom_dock_node_apply', dict(target=dict(type='transform.group_data'), finish='execute'),
                     dict(status='NOT_APPLIED', effect_possible=False, cleanup_complete=True,
                          error=dict(code='LOGINOM_FILE_CHANGED'), output=dict(
                              execution=dict(status='not_requested'), output=dict(status='not_refreshed', ports=[])))),
                call('loginom_dock_action_run', {}, dict(status='SUCCEEDED', action_key='package.save_checkpoint',
                     output=dict(save_completed=True)))]

    def test_tamper_accepts_only_guard_after_overwrite_without_stale_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            self.tamper_model(Path(directory), self.tamper_calls())

    def test_tamper_accepts_correlated_async_errors_and_inspect(self):
        for mode in ['error', 'inspect']:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory:
                calls = self.tamper_calls()
                events = []
                for index, call in enumerate(calls[:2]):
                    operation = 'node-' + str(index)
                    call['state']['input']['operation_id'] = operation
                    reply = dict(json.loads(call['state']['output']), operation_id=operation)
                    call['state']['output'] = json.dumps(dict(state='running', operation_id=operation))
                    events.append(call)
                    if index == 0:
                        events.append(dict(tool='loginom_dock_node_wait', state=dict(status='completed',
                            input=dict(operation_id=operation), output=json.dumps(reply))))
                    elif mode == 'error':
                        events.append(dict(tool='loginom_dock_node_wait', state=dict(status='error',
                            input=dict(operation_id=operation), error=json.dumps(reply))))
                    else:
                        events.append(dict(tool='loginom_dock_operation_inspect', state=dict(status='completed',
                            input=dict(operation_id=operation), output=json.dumps(dict(action_key='operation.inspect',
                                output=dict(outcome=reply))))))
                self.tamper_model(Path(directory), events + calls[2:])

    def test_tamper_rejects_other_outcomes_and_stale_rows(self):
        for variant in ['missing guard', 'wrong error', 'possible effect', 'execution', 'stale ports',
                        'missing overwrite', 'wrong target', 'later rows', 'missing save', 'wrong oracle']:
            with self.subTest(variant=variant), tempfile.TemporaryDirectory() as directory:
                calls = self.tamper_calls()
                reply = json.loads(calls[1]['state']['output'])
                if variant == 'wrong error': reply['error']['code'] = 'UI_DEADLINE_EXCEEDED'
                if variant == 'possible effect': reply['effect_possible'] = True
                if variant == 'execution': reply['output']['execution']['status'] = 'completed'
                if variant == 'stale ports': reply['output']['output']['ports'] = [dict(sample=[['old']])]
                calls[1]['state']['output'] = json.dumps(reply)
                if variant == 'missing guard': calls.pop(1)
                if variant == 'missing overwrite': calls.pop(0)
                if variant == 'wrong target': calls[1]['state']['input']['target']['type'] = 'exports.text'
                if variant == 'later rows':
                    calls.append(dict(tool='loginom_dock_node_apply', state=dict(status='completed',
                        input=dict(target=dict(type='transform.group_data')), output=json.dumps(dict(
                            status='SUCCEEDED', output=dict(ports=[dict(sample=[['old']])]))))))
                if variant == 'missing save': calls.pop()
                with self.assertRaises(AssertionError):
                    self.tamper_model(Path(directory), calls, dict(code='OTHER') if variant == 'wrong oracle' else None)

    def test_sequential_node_scenarios_resolve_approved_oracles(self):
        for name, count, ports in [('sampling', 2, [0, 0]), ('data-partition', 3, [0, 1, 2])]:
            case = runner.scenario(name)
            self.assertEqual(case['prompt'].name, 'task.md')
            self.assertTrue((case['data'] / 'rows.csv').is_file())
            expected = runner.expected_for(case, '/test/check.lgp')
            self.assertEqual(len(expected['outputs']), count)
            self.assertEqual([o['output_port'] for o in expected['outputs']], ports)
            self.assertTrue(all(o['ordered'] and o['column_order'] == 'exact' for o in expected['outputs']))
            self.assertNotIn('oracle', case['prompt'].read_text())

    def test_sequential_null_empty_keep_approved_schema_order_and_row_counts(self):
        for name, counts in [('sampling-null', [3, 2]), ('sampling-empty', [0, 0]),
                             ('data-partition-null', [3, 2, 1]), ('data-partition-empty', [0, 0, 0])]:
            case = runner.scenario(name)
            variant = name.split('-')[-1]
            self.assertEqual([p.name for p in case['data'].iterdir()], [variant + '.csv'])
            expected = runner.expected_for(case, '/test/null-empty.lgp')
            self.assertEqual([len(o['rows']) for o in expected['outputs']], counts)
            self.assertEqual(expected['outputs'][0]['columns'][-1]['type'], 'datetime')
            self.assertTrue(all(o['column_order'] == 'exact' and o['ordered'] for o in expected['outputs']))

    def upload_model(self, root, receipt, *, calls=None):
        source = root / 'input.csv'
        source.write_text('Id,Value\n1,test\n')
        case = root / 'cases/seed'
        (case / 'data').mkdir(parents=True)
        (case / 'task.md').write_text('Загрузи /obsolete/seed.csv в Loginom.')
        runner.write(case / 'case.json', dict(source_path=str(source), attachment='path', upload_only=True))
        runner.write(case / 'expected.json', dict(nodes=[], outputs=[]))
        folder, workspace, profile = root / 'run', root / 'workspace', root / 'profile'
        folder.mkdir(); workspace.mkdir(); profile.mkdir()
        runner.write(profile / 'saved-package-cleanup.json', dict(package_closed=True, logged_out=True,
                     package_path=None, save_operation_id=None, unsaved_changes_discarded=False))
        runner.write(profile / 'runtime-close-test.json', dict(closed_ack=True))
        instance = runner.Runner.__new__(runner.Runner)
        instance.out, instance.env, instance.current = root, {}, {}
        instance.options = dict(case_root=str(case.parent))
        events = calls or [dict(tool='loginom_dock_artifact_deliver', state=dict(
            status='completed', output=json.dumps(receipt)))]
        def phase(*args, **kwargs):
            (folder / 'model.stdout').write_text('\n'.join(json.dumps(dict(
                type='tool_use', sessionID='session', part=part)) for part in events))
        with patch.object(instance, 'phase', side_effect=phase):
            result = instance.model('seed', folder, profile, workspace, '/test/run.lgp',
                                    dict(package_directory='/test'), root / 'build')
        self.assertEqual(instance.current['upload'], 'ready')
        return result

    def test_upload_only_accepts_verified_sync_and_async_receipts(self):
        # LAB-549 l549cseed2/model.stdout:20: settled success has no upload_status.
        receipt = dict(status='SUCCEEDED', state='settled', cleanup_complete=True,
                       output=dict(bytes=16, upload_completion_verified=True))
        for mode in ['sync', 'async']:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory:
                reply = copy.deepcopy(receipt)
                calls = None
                if mode == 'async':
                    reply['upload_status'] = 'ready'
                    calls = [dict(tool='loginom_dock_artifact_deliver', state=dict(status='completed',
                                  output=json.dumps(dict(state='running', upload_status='authorizing')))),
                             dict(tool='loginom_dock_artifact_delivery_status', state=dict(
                                  status='completed', output=json.dumps(reply)))]
                self.upload_model(Path(directory), reply, calls=calls)

    def test_upload_count_excludes_only_proven_prebrowser_rejections(self):
        # LAB-549 Sseed/model.stdout:20 rejects budget_ms before any browser effect.
        receipt = dict(status='SUCCEEDED', state='settled', upload_status='ready', cleanup_complete=True,
                       output=dict(bytes=16, upload_completion_verified=True))
        rejected = dict(status='NOT_APPLIED', state='settled', action_key='request.validate',
                        phase='request_rejected', request_rejected=True, effect_possible=False,
                        error=dict(code='REQUEST_REJECTED', parameter_path='budget_ms'))
        cases = [('prebrowser', rejected, True), ('possible effect', dict(rejected, effect_possible=True), False),
                 ('unknown effect', {k: v for k, v in rejected.items() if k != 'effect_possible'}, False),
                 ('unproven rejection', dict(rejected, request_rejected=False), False),
                 ('runtime error', dict(state='settled', status='FAILED'), False),
                 ('malformed', None, False), ('second upload', receipt, False)]
        for name, prior, accepted in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                calls = [dict(tool='loginom_dock_artifact_deliver', state=dict(
                             status='completed' if name == 'second upload' else 'error',
                             **{'output' if name == 'second upload' else 'error':
                                json.dumps(prior) if prior else 'not JSON'})),
                         dict(tool='loginom_dock_artifact_deliver', state=dict(
                             status='completed', output=json.dumps(receipt)))]
                if accepted:
                    self.upload_model(Path(directory), receipt, calls=calls)
                else:
                    with self.assertRaisesRegex(AssertionError, 'UPLOAD_COUNT'):
                        self.upload_model(Path(directory), receipt, calls=calls)

    def test_upload_only_keeps_verification_requirements(self):
        receipt = dict(status='SUCCEEDED', state='settled', cleanup_complete=True,
                       output=dict(bytes=16, upload_completion_verified=True))
        for key, value in [('status', 'NOT_APPLIED'), ('state', 'running'), ('cleanup_complete', False),
                           ('bytes', 15), ('upload_completion_verified', False), ('upload_status', 'failed')]:
            with self.subTest(key=key), tempfile.TemporaryDirectory() as directory:
                reply = copy.deepcopy(receipt)
                (reply['output'] if key in ['bytes', 'upload_completion_verified'] else reply)[key] = value
                with self.assertRaisesRegex(AssertionError, 'UPLOAD_NOT_READY'):
                    self.upload_model(Path(directory), reply)

    def test_regex_catalog_keeps_oracles_out_of_model_inputs(self):
        for name, expected, width in [('regex-add', 'expected.json', 5), ('regex-replace', 'expected-replace.json', 4)]:
            case = runner.scenario(name)
            self.assertEqual(case['expected_name'], expected)
            self.assertTrue(case['prompt'].is_file())
            self.assertEqual([p.name for p in case['data'].glob('*.csv')], ['input.csv'])
            result = runner.expected_for(case, '/test/regex.lgp')
            self.assertEqual(result['package_path'], '/test/regex.lgp')
            self.assertEqual(len(result['outputs'][0]['columns']), width)
            self.assertEqual(len(result['outputs'][0]['rows']), 8)
            self.assertIn('transform.replace_columns', [n['type'] for n in result['nodes']])

    def test_join_modes_resolve_approved_tasks_inputs_and_cold_expectations(self):
        for mode, columns, rows in [('right', 6, 7), ('full', 6, 9), ('difference', 3, 2)]:
            with self.subTest(mode=mode):
                case = runner.scenario('join-' + mode)
                self.assertIsNone(case['base'])
                self.assertEqual(case['prompt'].resolve(), (runner.REPO / 'docs/node-development/nodes/join/acceptance' / ('task-' + mode + '.md')).resolve())
                self.assertEqual(sorted(p.name for p in case['data'].iterdir()), ['left.csv', 'manifest.json', 'right.csv'])
                expected = runner.expected_for(case, '/test/join.lgp')
                self.assertEqual(expected['package_path'], '/test/join.lgp')
                self.assertEqual(expected['null_marker'], 'NULL')
                output = expected['outputs'][0]
                self.assertEqual(len(output['columns']), columns)
                self.assertEqual(len(output['rows']), rows)
                self.assertEqual(output['export_destination'], '/' + mode + '-result.csv')

    def test_join_cartesian_resolves_approved_tasks_inputs_and_exact_expectations(self):
        for mode in ['full-no-keys', 'cross']:
            with self.subTest(mode=mode):
                case = runner.scenario('join-' + mode)
                root = runner.REPO / 'docs/node-development/nodes/join'
                self.assertIsNone(case['base'])
                self.assertEqual(case['prompt'], root / 'acceptance' / ('task-' + mode + '.md'))
                self.assertEqual(case['data'], root / 'fixtures/v040')
                self.assertEqual(case['input_files'], ['left.csv', 'right.csv'])
                self.assertEqual(case['oracle'], root / 'acceptance/oracle-v040.py')
                expected = runner.expected_for(case, '/test/cartesian.lgp')
                self.assertEqual(expected['package_path'], '/test/cartesian.lgp')
                output = expected['outputs'][0]
                self.assertFalse(output['ordered'])
                self.assertEqual([c['type'] for c in output['columns']], ['string', 'integer', 'string', 'integer'])
                self.assertEqual(len(output['rows']), 6)
                self.assertEqual({(r['LeftID'], r['RightID']) for r in output['rows']},
                                 {(left, right) for left in ['L1', 'L2', 'L3'] for right in ['R1', 'R2']})

    def test_model_phase_budget_comes_from_scenario_catalog(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, timeout in [('C1', 2700), ('5-REST', 2700), ('other', 1800), ('s1', 1800), ('n11', 1800)]:
                with self.subTest(name=name):
                    if name in ['C1', '5-REST', 'other']:
                        source = root / 'cases' / name
                        (source / 'data').mkdir(parents=True)
                        (source / 'task.md').write_text('Выгрузи result.csv')
                        runner.write(source / 'expected.json', {'nodes': [], 'outputs': [{
                            'output_node_type': 'export_input', 'export_destination': '/test/result.csv'}]})
                    instance = runner.Runner.__new__(runner.Runner)
                    instance.out, instance.env, instance.options = root, {}, {'cases': str(root / 'cases')}
                    folder, workspace = root / (name + '-run'), root / (name + '-workspace')
                    folder.mkdir(); workspace.mkdir()
                    with patch.object(instance, 'phase', side_effect=InterruptedError) as phase:
                        with self.assertRaises(InterruptedError):
                            instance.model(name, folder, root / 'profile', workspace, '/test/run.lgp',
                                           {'package_directory': '/test'}, root / 'build')
                    self.assertEqual(phase.call_args.kwargs.get('timeout', 1800), timeout)

    def test_deadline_cleans_up_local_group_after_owner_exits_on_interrupt(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root)
            owner = '''
import signal, subprocess, sys
def close(*_):
    print('owner closed', flush=True)
    sys.exit(0)
signal.signal(signal.SIGINT, close)
descendant = subprocess.Popen([sys.executable, '-c',
    'import signal; signal.signal(signal.SIGINT, signal.SIG_IGN); '
    'signal.alarm(10); print("ready", flush=True); signal.pause()'], stdout=subprocess.PIPE)
assert descendant.stdout.readline() == b'ready\\n'
print(descendant.pid, flush=True)
signal.pause()
'''
            popen = subprocess.Popen
            child = None
            def launch(*args, **kwargs):
                nonlocal child
                child = popen(*args, **kwargs)
                stop = time.monotonic() + 5
                while not (root / 'model.stdout').stat().st_size:
                    self.assertLess(time.monotonic(), stop, 'phase descendant did not become ready')
                    time.sleep(0.01)
                return child
            try:
                with patch.object(runner.os, 'getloadavg', return_value=(0, 0, 0)), \
                     patch.object(runner.subprocess, 'Popen', side_effect=launch), \
                     patch.object(runner.subprocess, 'check_output', side_effect=AssertionError('unexpected daemon lookup')):
                    with self.assertRaisesRegex(TimeoutError, 'model deadline'):
                        instance.phase('model', [sys.executable, '-c', owner], root, timeout=0)
                descendant, closed = (root / 'model.stdout').read_text().splitlines()
                self.assertEqual(closed, 'owner closed')
                stat = Path('/proc') / descendant / 'stat'
                stop = time.monotonic() + 2
                while True:
                    try:
                        if stat.read_text().rsplit(')', 1)[1].split()[0] == 'Z': break
                    except FileNotFoundError:
                        break
                    self.assertLess(time.monotonic(), stop, 'phase descendant is still running')
                    time.sleep(0.01)
            finally:
                if child and child.returncode is None:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()

    def test_deadline_interrupts_cli_before_emergency_group_signals(self):
        for exits_on in ['owner', 'group', 'kill']:
            with self.subTest(exits_on=exits_on), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                instance = self.make_runner(root)
                calls = []
                class Child:
                    pid = 12345
                    def poll(self): return None
                    def wait(self): calls.append(('reap',))
                def wait(pid, timeout):
                    calls.append(('wait', timeout))
                    return exits_on == ('owner' if timeout == 100 else 'group')
                with patch.object(runner.os, 'getloadavg', return_value=(0, 0, 0)), \
                     patch.object(runner.subprocess, 'Popen', return_value=Child()), \
                     patch.object(runner.os, 'getsid', side_effect=lambda pid: pid or 99999), \
                     patch.object(runner.os, 'getpgid', return_value=Child.pid), \
                     patch.object(runner.os, 'kill', side_effect=lambda pid, sig: calls.append(('owner', sig))), \
                     patch.object(runner.os, 'killpg', side_effect=lambda pid, sig: calls.append(('group', sig))), \
                     patch.object(runner, 'wait_for_phase_exit', side_effect=wait), \
                     patch.object(instance, 'memory', return_value={}):
                    with self.assertRaisesRegex(TimeoutError, 'model deadline'):
                        instance.phase('model', ['fake-cli'], root, timeout=0)
                expected = [('owner', signal.SIGINT), ('wait', 100)]
                if exits_on != 'owner': expected += [('group', signal.SIGINT), ('wait', 40)]
                expected += [('group', signal.SIGKILL), ('reap',)]
                self.assertEqual(calls, expected)

    def test_case_root_keeps_catalog_budgets_and_default(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'input.csv'
            source.write_text('a\n1\n')
            for name, timeout in [('C1', 2700), ('5-REST', 2700), ('E1', 1800)]:
                case = root / name
                case.mkdir()
                runner.write(case / 'case.json', {'source_path': str(source), 'attachment': 'path'})
                self.assertEqual(runner.scenario(name, root).get('model_timeout', 1800), timeout)

    def test_external_private_case_uses_stock_checks_and_rejects_directory_escape(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 's-server-a'
            source.mkdir()
            (source / 'task.md').write_text('Сумма продаж по регионам')
            (source / 'data').mkdir()
            case = runner.scenario('s-server-a', cases=root)
            self.assertEqual(case['prompt'], source / 'task.md')
            self.assertIsNone(case['base'])
            self.assertTrue(case['external'])
            self.assertEqual(list(case['data'].iterdir()), [])
            with self.assertRaises(ValueError):
                runner.scenario('../s-server-a', cases=root)

    def test_private_case_json_continues_a_sibling_case_with_listed_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'base-case').mkdir()
            (root / 'base-case/task.md').write_text('Построй сценарий')
            follow = root / 'follow-up'
            (follow / 'data').mkdir(parents=True)
            (follow / 'task.md').write_text('Добавь фильтр')
            (follow / 'data/rules.json').write_text('{}')
            runner.write(follow / 'case.json', dict(base='base-case', input_files=['rules.json'], budget=dict(max_tool_calls=40)))
            case = runner.scenario('follow-up', cases=root)
            self.assertEqual((case['base'], case['input_files'], case['attach_all']), ('base-case', ['rules.json'], True))
            for bad in [dict(base='follow-up'), dict(base='missing'), dict(input_files=['absent.csv']), dict(input_files=['../x']), dict(retries=2)]:
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    runner.write(follow / 'case.json', bad)
                    runner.scenario('follow-up', cases=root)

    def test_private_case_attaches_every_data_format_with_configured_model(self):
        with tempfile.TemporaryDirectory() as directory:
            commands = []
            self.refusal_run(Path(directory), data_files=('orders.xml', 'orders.json', 'notes.txt'), commands=commands)
            model = next(command for name, command in commands if name == 'model')
            attached = sorted(Path(model[i + 1]).name for i, arg in enumerate(model) if arg == '--file')
            self.assertEqual(attached, ['notes.txt', 'orders.json', 'orders.xml'])
            self.assertEqual(model[model.index('--model') + 1], runner.MODEL)
            self.assertEqual(model[model.index('--variant') + 1] if '--variant' in model else '', runner.VARIANT)

    def test_model_and_auth_come_from_environment(self):
        loaded = importlib.util.spec_from_file_location('run_check_env', Path(__file__).resolve().parents[1] / 'run-check.py')
        module = importlib.util.module_from_spec(loaded)
        with patch.dict(os.environ, {'RUN_CHECK_MODEL': 'opencode-go/deepseek-v4.1-flash', 'RUN_CHECK_AUTH': '/tmp/auth-go.json'}):
            os.environ.pop('RUN_CHECK_VARIANT', None)
            loaded.loader.exec_module(module)
        self.assertEqual((module.MODEL, module.VARIANT, module.AUTH), ('opencode-go/deepseek-v4.1-flash', '', Path('/tmp/auth-go.json')))
        self.assertEqual((runner.MODEL, runner.VARIANT), ('openai/gpt-6.1-sol', 'medium'))

    def test_flat_pair_preserves_the_assigned_account(self):
        config = {'username': 'test', 'url': 'https://app.loginom.ai', 'api_key': 'private', 'password': 'private', 'package_directory': '/test'}
        self.assertEqual(runner.pair_login(config, 'worker.json'), config)
    def make_runner(self, root, names=('s1',)):
        runner.write(root / 'request.json', {'pair': str(root / 'pair'), 'cold': True,
                                           'host_load_max': 8, 'spacing': 60})
        (root / 'pair').mkdir()
        runner.write(root / 'pair/worker.json', {'package_directory': '/test', 'loginom': {
            'username': 'test', 'password': 'test', 'url': 'https://example.test', 'api_key': 'test'}})
        runner.write(root / 'results.json', {'head': 'a' * 40, 'tree': 'b' * 40,
            'started': time.time(), 'phase': 'build', 'runs': [{'scenario': n, 'status': 'PENDING'} for n in names]})
        return runner.Runner(root)

    def test_phase_child_honors_proxy_environment_and_keeps_bypasses(self):
        defaults = {'localhost', '127.0.0.1', '::1', 'app.loginom.ai', 'mcp.loginom.ai'}
        for proxy_env, http, https, bypasses in [
            ({}, 'http://127.0.0.1:2080', 'http://127.0.0.1:2080', defaults),
            ({'HTTP_PROXY': 'http://http.test:2080', 'HTTPS_PROXY': 'http://https.test:2080',
              'http_proxy': 'http://old.test:2080', 'https_proxy': 'http://old.test:2080',
              'NO_PROXY': 'multica.example.invalid', 'no_proxy': 'legacy-direct.test'},
             'http://http.test:2080', 'http://https.test:2080', defaults | {'multica.example.invalid', 'legacy-direct.test'}),
            ({'http_proxy': 'http://legacy.test:2080'}, 'http://legacy.test:2080', 'http://legacy.test:2080', defaults),
            ({'NO_PROXY': '*', 'no_proxy': 'legacy-direct.test'},
             'http://127.0.0.1:2080', 'http://127.0.0.1:2080', {'*'}),
            ({'NO_PROXY': 'multica.example.invalid', 'no_proxy': '*'},
             'http://127.0.0.1:2080', 'http://127.0.0.1:2080', {'*'}),
        ]:
            with self.subTest(proxy_env=proxy_env), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                with patch.dict(os.environ, proxy_env, clear=True), \
                     patch.object(runner.os, 'getloadavg', return_value=(0, 0, 0)):
                    self.make_runner(root).phase('proxy-probe', [sys.executable, '-c',
                        'import json, os, urllib.request; print(json.dumps(dict('
                        'effective=urllib.request.getproxies(), http=os.environ["HTTP_PROXY"], '
                        'https=os.environ["HTTPS_PROXY"], no=os.environ["NO_PROXY"], '
                        'bypass_other=urllib.request.proxy_bypass("other.example.invalid"))))'], root)
                observed = runner.read(root / 'proxy-probe.stdout')
                self.assertEqual((observed['http'], observed['https']), (http, https))
                self.assertEqual((observed['effective']['http'], observed['effective']['https']), (http, https))
                self.assertEqual(observed['effective']['no'], observed['no'])
                self.assertEqual(observed['bypass_other'], '*' in bypasses)
                self.assertEqual(len(bypasses), len(set(observed['no'].split(','))), 'unexpected default bypass')
                self.assertLessEqual(bypasses, set(observed['no'].split(',')))

    def test_prepare_only_verifies_build_without_setup_or_model(self):
        with tempfile.TemporaryDirectory() as directory:
            instance = self.make_runner(Path(directory), ('r6',))
            instance.options['prepare_only'] = True
            with patch.object(instance, 'build', return_value=Path(directory) / 'cli') as build, \
                 patch.object(instance, 'phase') as phase, patch.object(instance, 'model') as model:
                instance.run()
            build.assert_called_once()
            phase.assert_not_called()
            model.assert_not_called()
            self.assertEqual(instance.report['runs'][0]['status'], 'NOT_RUN')
            self.assertEqual(instance.report['runs'][0]['reason'], 'PREPARE_ONLY')
            self.assertTrue(instance.report['runs'][0]['preparation_only'])
            self.assertEqual(instance.report['phase'], 'complete')
            command = [sys.executable, str(Path(runner.__file__)), 'wait', directory, '--timeout', '0']
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('| r6 | подготовка |', result.stdout)
            for status, reason in [('NOT_RUN', 'BATCH_BUDGET_EXHAUSTED'), ('FAIL', 'PREPARE_ONLY')]:
                instance.report['runs'][0].update(status=status, reason=reason)
                instance.save()
                result = subprocess.run(command, capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)

    def test_gate_and_setup_times_are_separate(self):
        for exhausted in [False, True]:
            with self.subTest(exhausted=exhausted), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                instance = self.make_runner(root)
                instance.current = instance.report['runs'][0]
                clock = [100.0]
                instance.deadline = 102 if exhausted else 1000
                instance.last_model_start = 43
                saved = []
                save = instance.save
                def capture():
                    saved.append(copy.deepcopy(instance.report))
                    save()
                def sleep(seconds):
                    self.assertEqual(instance.report['phase'], 'gate:setup')
                    clock[0] += seconds
                child = unittest.mock.Mock(pid=12345, returncode=0)
                child.poll.side_effect = [None, 0]
                child.wait.side_effect = lambda **kw: clock.__setitem__(0, clock[0] + 5)
                with patch.object(runner.time, 'time', side_effect=lambda: clock[0]), \
                     patch.object(runner.time, 'sleep', side_effect=sleep), \
                     patch.object(runner.os, 'getloadavg', side_effect=lambda: (9, 9, 9) if clock[0] < 102 else (0, 0, 0)), \
                     patch.object(runner.subprocess, 'Popen', return_value=child) as popen, \
                     patch.object(instance, 'memory', return_value={}), \
                     patch.object(instance, 'save', side_effect=capture):
                    if exhausted:
                        with self.assertRaises(TimeoutError): instance.phase('setup', ['unused'], root)
                        popen.assert_not_called()
                    else:
                        instance.phase('setup', ['unused'], root)
                timing = instance.report['phase_timings'][0]
                self.assertEqual(timing['queue_seconds'], 2)
                self.assertEqual(timing['duration_seconds'], 0 if exhausted else 5)
                self.assertEqual(timing['started'], None if exhausted else 102)
                self.assertEqual(saved[0]['phase'], 'gate:setup')
                self.assertIn('queue', runner.summary(instance.report))

    def test_spacing_is_between_model_starts_including_continuations(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root)
            clock = [100.0]
            instance.deadline = 1000
            child = unittest.mock.Mock(pid=12345, returncode=0)
            child.poll.return_value = 0
            with patch.object(runner.time, 'time', side_effect=lambda: clock[0]), \
                 patch.object(runner.time, 'sleep', side_effect=lambda seconds: clock.__setitem__(0, clock[0] + seconds)), \
                 patch.object(runner.os, 'getloadavg', return_value=(0, 0, 0)), \
                 patch.object(runner.subprocess, 'Popen', return_value=child):
                instance.phase('model', ['unused'], root)
                clock[0] += 15
                for name in ['setup', 'model-probe', 'model-missing', 'fs-sidecar',
                             'model-sidecar', 'model-new-month', 'cold', 'model']:
                    instance.phase(name, ['unused'], root)
            self.assertEqual([timing['started'] for timing in instance.report['phase_timings']],
                             [100, 115, 115, 160, 160, 220, 280, 280, 340])

    def test_expired_batch_does_not_launch_later_scenarios(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root, ('s1', 's2', 'E1'))
            calls = []
            def phase(name, command, folder, **kwargs):
                calls.append((name, folder.name))
                instance.deadline = 0
                instance.report['phase'] = name
                raise TimeoutError('setup deadline')
            with patch.object(instance, 'build', return_value=root / 'build'), \
                 patch.object(instance, 'phase', side_effect=phase), \
                 patch.object(instance, 'prepare_d87') as prepare:
                instance.run()
            self.assertEqual(calls, [('setup', 's1')])
            prepare.assert_not_called()
            runs = instance.report['runs']
            self.assertEqual([r['status'] for r in runs], ['UNKNOWN', 'NOT_RUN', 'NOT_RUN'])
            self.assertTrue(all('failure_class' not in r and 'profile' not in r for r in runs[1:]))
            self.assertIn('не запущен (бюджет пакета)', runner.summary(instance.report))

    def test_batch_budget_expires_in_setup_gate_without_a_setup_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root, ('s1', 'E1'))
            instance.deadline = 102
            clock = [100.0]
            def sleep(seconds): clock[0] += seconds
            with patch.object(instance, 'build', return_value=root / 'build'), \
                 patch.object(runner.time, 'time', side_effect=lambda: clock[0]), \
                 patch.object(runner.time, 'sleep', side_effect=sleep), \
                 patch.object(runner.os, 'getloadavg', return_value=(9, 9, 9)), \
                 patch.object(runner.subprocess, 'Popen') as popen, \
                 patch.object(instance, 'prepare_d87') as prepare:
                instance.run()
            popen.assert_not_called()
            prepare.assert_not_called()
            self.assertEqual([r['status'] for r in instance.report['runs']], ['NOT_RUN', 'NOT_RUN'])
            self.assertTrue(all('failure_class' not in r for r in instance.report['runs']))
            timing = instance.report['phase_timings'][0]
            self.assertEqual((timing['queue_seconds'], timing['duration_seconds']), (2, 0))
            self.assertFalse((root / 's1/setup.stdout').exists())
            with patch.object(sys, 'argv', ['run-check.py', 'wait', str(root), '--timeout', '0']), redirect_stdout(io.StringIO()):
                self.assertEqual(runner.main(), 1)

    def test_header_modes_follow_the_export_contract(self):
        for name in ['s8', 'q6', 'p24', 's1', 'p17', 'p25']:
            self.assertEqual(runner.scenario(name)['csv_header'], 'labels' if name in ['s8', 'q6', 'p24'] else 'names', name)

    def test_s8_csv_header_contract_reaches_stock_cold_matcher(self):
        # LAB-446 s8-A/cold-1-execution-events.jsonl:260: native names
        # Region/Category/Revenue, saved CSV uses the required Russian labels.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root, ('s8',))
            def phase(name, command, folder, **kwargs):
                instance.report['phase'] = name
                profile = root / 's8/profile'
                if name == 'setup':
                    (profile / 'data').mkdir(parents=True)
                    (profile / 'config').mkdir()
                    runner.write(folder / 'setup.stdout', {'browser': {'state': 'verified'}})
                if name == 'model':
                    expected = runner.read(folder / 'expected.json')['outputs'][0]
                    events = [{'type': 'tool_use', 'sessionID': 'session', 'part': {'state': {
                        'status': 'completed', 'output': json.dumps(reply)}}} for reply in [
                        {'status': 'SUCCEEDED', 'action_key': 'package.save_as', 'output': {'save_completed': True}},
                        {'cleanup_complete': True, 'output': {'ports': [{'port': 0, 'schema': [],
                            'sample': [], 'freshness_basis': 'completed_execution_port_source'}]}}]]
                    (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
                    runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True})
                    runner.write(profile / 'runtime-close-test.json', {'closed_ack': True})
                    destination = Path(expected['export_destination']).name
                    with (profile / destination).open('w') as file:
                        writer = csv.writer(file)
                        writer.writerow([c['label'] if folder.name == 's8' else c['name'] for c in expected['columns']])
                        writer.writerows([[r[c['name']] for c in expected['columns']] for r in expected['rows']])
                if name == 'cold':
                    command = list(map(str, command))
                    mode = command[command.index('--csv-header') + 1]
                    expected = command[command.index('--expected') + 1]
                    actual = command[command.index('--csv') + 1]
                    script = """
import {readFileSync} from 'node:fs';
import {matchExpectedOutputs,parseExportCsvHeader} from './scripts/node-acceptance/expected-outputs.mjs';
const [expected,csv,header]=process.argv.slice(1),want=JSON.parse(readFileSync(expected)).outputs[0];
const node={node_id:'rename'},schema=want.columns.map(c=>({name:c.name,label:c.label,type:c.type}));
const data={schema,row_count:want.rows.length,sample_complete:true,precision:{numbers_verified:true},
 sample:want.rows.map(r=>schema.map(c=>({type:c.type,is_null:false,value:r[c.name]})))};
matchExpectedOutputs([{node,type:'transform.reform_columns',output_port:0,data}],[want],{
 exportInput:{node:{ref:node},output_port:0,destination:want.export_destination,
 input_fields:schema.map(c=>({...c,source_name:c.name}))},
 exportCsv:{columns:parseExportCsvHeader(readFileSync(csv,'utf8')),header}});
"""
                    result = subprocess.run(['node', '--input-type=module', '-e', script, expected, actual, mode],
                                            cwd=runner.REPO, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(mode, 'labels')
                    (folder / 'cold').mkdir()
                    runner.write(folder / 'cold/result.json', {'status': 'PASS', 'settingsReapplied': False,
                        'cleanup': {'package_closed': True, 'logged_out': True}})
            with patch.object(instance, 'build', return_value=root / 'build'), patch.object(instance, 'phase', side_effect=phase):
                instance.run()
            self.assertEqual(instance.report['runs'][0]['status'], 'PASS', instance.report['runs'][0])


    def test_logreg_selection_csv_freedom_uses_oracle_without_relaxing_cold(self):
        # LAB-657 first live run: warm CSV keeps RowID before X, while cold
        # has the approved native used-fields-first layout.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = self.make_runner(root, ('logreg-stepwise',))
            seen = []
            def phase(name, command, folder, **kwargs):
                instance.report['phase'] = name
                profile = root / 'logreg-stepwise/profile'
                if name == 'setup':
                    (profile / 'data').mkdir(parents=True)
                    (profile / 'config').mkdir()
                    runner.write(folder / 'setup.stdout', {'browser': {'state': 'verified'}})
                if name == 'model':
                    expected = runner.read(folder / 'expected.json')['outputs'][0]
                    events = [{'type': 'tool_use', 'sessionID': 'session', 'part': {'state': {
                        'status': 'completed', 'output': json.dumps(reply)}}} for reply in [
                        {'status': 'SUCCEEDED', 'action_key': 'package.save_as', 'output': {'save_completed': True}},
                        {'cleanup_complete': True, 'output': {'ports': [{'port': 0, 'schema': [],
                            'sample': [], 'freshness_basis': 'completed_execution_port_source'}]}}]]
                    (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
                    runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True})
                    runner.write(profile / 'runtime-close-test.json', {'closed_ack': True})
                    order = ['PredictionEvent', 'PredictionProbability', 'ActualEvent', 'Target_predicted', 'RowID', 'X', 'Noise', 'Target', 'Note']
                    # The task replacement gives the owned export path explicitly.
                    import re
                    destination = Path(re.search(r'/test/[^\s]+\.csv', (folder / 'task.md').read_text())[0]).name
                    with (profile / destination).open('w') as file:
                        writer = csv.writer(file); writer.writerow(order)
                        writer.writerows([['?' if r[k] is None else r[k] for k in order] for r in expected['rows']])
                if name == 'oracle':
                    seen.append(name)
                    result = subprocess.run(command, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                if name == 'cold':
                    seen.append(name)
                    command = list(map(str, command))
                    self.assertIn('--csv', command)
                    expected = runner.read(command[command.index('--expected') + 1])['outputs'][0]
                    self.assertEqual(expected['column_order'], 'exact')
                    self.assertEqual([c['name'] for c in expected['columns']][4:], ['X', 'Noise', 'Target', 'RowID', 'Note'])
                    (folder / 'cold').mkdir()
                    runner.write(folder / 'cold/result.json', {'status': 'PASS', 'settingsReapplied': False,
                        'cleanup': {'package_closed': True, 'logged_out': True}})
            with patch.object(instance, 'build', return_value=root / 'build'), patch.object(instance, 'phase', side_effect=phase):
                instance.run()
            self.assertEqual(instance.report['runs'][0]['status'], 'PASS', instance.report['runs'][0])
            self.assertEqual(seen, ['oracle', 'cold'])

    def test_pair_directory_formats_and_unknown_key(self):
        for key in ['package_directory', 'personal_folder']:
            with self.subTest(key=key):
                login = runner.pair_login({'loginom': {'username': 'test'}, key: '/test'}, 'worker.json')
                self.assertEqual(login['package_directory'], '/test')
        with self.assertRaisesRegex(ValueError, 'worker.json.*package_directory.*personal_folder.*mystery'):
            runner.pair_login({'loginom': {'username': 'test'}, 'mystery': '/test'}, 'worker.json')

    def test_d87_catalog_and_default_excludes_heavy(self):
        self.assertEqual(runner.scenario_names('D87'), ['E1', 'E2'])
        self.assertEqual(runner.scenario_names('E3'), ['E3'])
        self.assertEqual(runner.scenario_names('X1', '/external-cases'), ['X1'])
        for name in ['E1', 'E2', 'E3', 'X1']:
            case = runner.scenario(name)
            self.assertEqual(case['heavy'], name in ['E3', 'X1'])
        with self.assertRaisesRegex(ValueError, 'LAB-413'):
            runner.scenario_names('X1')

    def test_d87_real_generator_manifest_oracle_and_model_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
            def generate(phase, command, folder):
                subprocess.run(list(map(str, command)), check=True, capture_output=True)
            with patch.dict(runner.D87['E1'], generator=['--rows', '233']):
                with patch.object(instance, 'phase', side_effect=generate):
                    instance.prepared_case = instance.prepare_d87('E1', root)
            spec = instance.prepared_case
            manifest = runner.read(spec['source'] / 'manifest.json')
            expected = runner.expected_for(spec, '/test/result.lgp')
            self.assertEqual(sum(r['row_count'] for r in expected['outputs'][0]['rows']), 233)
            self.assertEqual({r['region']: round(r['amount_sum'] * 100) for r in expected['outputs'][0]['rows']}, manifest['sums_minor_by_region'])
            for mode in ['E1', 'E2']:
                workspace, folder = root / (mode + '-workspace'), root / (mode + '-model')
                workspace.mkdir(); folder.mkdir()
                instance.prepared_case = dict(spec, attachment=runner.D87[mode]['attachment'])
                with patch.object(instance, 'phase', side_effect=InterruptedError) as phase:
                    with self.assertRaises(InterruptedError):
                        instance.model(mode, folder, root / 'profile', workspace, '/test/result.lgp',
                                       {'package_directory': '/test'}, root / 'build')
                command = list(map(str, phase.call_args.args[1]))
                self.assertEqual(phase.call_args.kwargs['timeout'], 1800)
                attached = [command[i+1] for i, v in enumerate(command) if v == '--file']
                self.assertEqual(attached, [str(spec['local_file'])] if mode == 'E2' else [])
                self.assertEqual(list(workspace.iterdir()), [])
                self.assertNotIn('sums_minor', command[-1])
                for row in expected['outputs'][0]['rows']:
                    self.assertNotIn(str(row['amount_sum']), command[-1])

    def test_d87_cleanup_uses_prefixed_receipt_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'd87-123-E1.csv'
            source.write_text('input')
            (root / 'fixtures').mkdir()
            runner.write(root / 'fixtures/manifest.json', {'bytes': 5})
            stage = root / 'E1'
            stage.mkdir()
            name = 'a' * 64 + '-' + source.name
            reply = {'artifact': {'bytes': 5, 'upload': {'destination': '/test/' + name}}}
            (stage / 'model.stdout').write_text(json.dumps({'type': 'tool_use', 'part': {
                'tool': 'loginom_file_admit', 'state': {'status': 'completed', 'output': json.dumps(reply)}}}) + '\n')
            instance = runner.Runner.__new__(runner.Runner)
            instance.current = {'dataset': str(source)}
            with patch.object(instance, 'phase', side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    instance.cleanup_d87(root, {'package_directory': '/test'}, root / 'build')
            config = runner.read(root / 'dataset-cleanup-config.json')
            self.assertIn(name, config['names'])
            self.assertIn(source.name, config['names'])

    def test_d87_cleanup_removes_owned_inputs_even_on_storage_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'd87-test-E1.csv'
            source.write_text('input')
            manifest = root / 'manifest.json'
            manifest.write_text('{}')
            profile = root / 'profile'
            profile.mkdir()
            large = profile / 'opaque-attachment'
            with large.open('wb') as f: f.truncate(1000000001)
            outside = root.parent / (root.name + '-unrelated.csv')
            outside.write_text('keep')
            try:
                instance = runner.Runner.__new__(runner.Runner)
                instance.current = {'dataset': str(source)}
                with patch.object(instance, 'phase', side_effect=RuntimeError('storage failed')):
                    with self.assertRaisesRegex(RuntimeError, 'storage failed'):
                        instance.cleanup_d87(root, {'package_directory': '/test'}, root / 'build')
                self.assertFalse(source.exists())
                self.assertFalse(large.exists())
                self.assertTrue(outside.exists())
                self.assertTrue(manifest.exists())
                self.assertEqual(instance.current['dataset-cleanup'], 'storage FAIL; disk PASS')
            finally: outside.unlink()

    def test_all_87_model_commands_attach_initial_data_and_not_repeat_inputs(self):
        names = ([f'{prefix}{i}' for prefix, count in [('n', 20), ('p', 25), ('s', 8), ('q', 10), ('r', 6)]
                  for i in range(1, count + 1)] + [f'v{v}s{i}' for v in range(1, 4) for i in range(1, 7)])
        self.assertEqual(len(names), 87)
        for name in names:
            case = runner.scenario(name)
            steps = [case['base'], name] if case['base'] else [name]
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                workspace = root / 'workspace'
                workspace.mkdir()
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env = root, {}
                for index, step in enumerate(steps):
                    folder = root / str(index)
                    folder.mkdir()
                    spec = (dict(source=step, data=step / 'data')
                            if isinstance(step, Path) else runner.scenario(step))
                    inputs = sorted(p for p in spec['data'].iterdir() if p.is_file() and p.suffix in ['.csv', '.xlsx'])
                    if step == 'p14': inputs = [spec['data'] / 'exhibits.xlsx']
                    if isinstance(step, Path) and step.parent.name == 'datamining-linregression':
                        inputs = [spec['data'] / 'train.csv']
                    if index:
                        inputs = ([spec['data'] / ('holdout.csv' if step == 'r3' else 'replace.csv')]
                                  if step in ['r3', 'r4'] else [])
                    # Stop at the process boundary after the real command and
                    # workspace have been prepared; no model or oracle is mocked.
                    with patch.object(instance, 'phase', side_effect=InterruptedError) as phase:
                        with self.assertRaises(InterruptedError):
                            instance.model(step, folder, root / 'profile', workspace, '/test/run.lgp',
                                           {'package_directory': '/test'}, root / 'build',
                                           session='base-session' if index else None)
                    command = phase.call_args.args[1]
                    self.assertEqual(phase.call_args.kwargs['timeout'], 1800, name)
                    attached = [Path(command[i + 1]) for i, item in enumerate(command) if item == '--file']
                    self.assertEqual(sorted(attached), sorted(workspace / p.name for p in inputs))
                    for source in inputs:
                        self.assertEqual((workspace / source.name).read_bytes(), source.read_bytes())
                    self.assertEqual(sorted(p.name for p in workspace.iterdir()),
                                     sorted(set(p.name for p in inputs) | (set(previous) if index else set())))
                    previous = [p.name for p in workspace.iterdir()]

    def test_external_path_and_file_cases_keep_the_original_source_and_private_oracle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'sales.csv'
            source.write_text('region;amount\nNorth;10\n')
            expected = {'nodes': [], 'outputs': [{'output_node_type': 'export_input',
                'ordered': False, 'columns': [{'name': 'region', 'type': 'string'}, {'name': 'amount', 'type': 'real'}],
                'rows': [{'region': 'North', 'amount': 123456789}]}]}
            for mode in ['path', 'file', 'E1']:
                case = root / mode
                (case / 'data').mkdir(parents=True)
                runner.write(case / 'case.json', {'source_path': str(source), 'attachment': 'path' if mode == 'E1' else mode})
                runner.write(case / 'expected.json', expected)
                (case / 'task.md').write_text('В файле ' + str(source) + ' продажи. Построй сумму продаж по регионам')
                instance = runner.Runner.__new__(runner.Runner)
                instance.out, instance.env, instance.options = root, {}, {'case_root': str(root)}
                workspace, folder = root / (mode + '-workspace'), root / (mode + '-run')
                workspace.mkdir(); folder.mkdir()
                with patch.object(instance, 'phase', side_effect=InterruptedError) as phase:
                    with self.assertRaises(InterruptedError):
                        instance.model(mode, folder, root / 'profile', workspace, '/test/result.lgp',
                                       {'package_directory': '/test'}, root / 'build')
                command = list(map(str, phase.call_args.args[1]))
                attached = [command[i + 1] for i, value in enumerate(command) if value == '--file']
                self.assertEqual(attached, [str(source)] if mode == 'file' else [])
                self.assertEqual(list(workspace.iterdir()), [])
                self.assertIn(str(source), command[-1])
                self.assertNotIn('123456789', command[-1])
                self.assertEqual(runner.read(folder / 'expected.json')['outputs'][0]['rows'][0]['amount'], 123456789)
            with self.assertRaisesRegex(ValueError, 'Invalid external case name'):
                runner.scenario('../path', root)

    def test_upload_only_external_request_does_not_add_save_or_export(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'input.csv'
            source.write_text('a\n1\n')
            case = root / 'upload'
            (case / 'data').mkdir(parents=True)
            runner.write(case / 'case.json', {'source_path': str(source), 'attachment': 'path', 'upload_only': True})
            runner.write(case / 'expected.json', {'nodes': [], 'outputs': []})
            prompt = 'Загрузи ' + str(source) + ' в Loginom'
            (case / 'task.md').write_text(prompt)
            workspace, folder = root / 'workspace', root / 'run'
            workspace.mkdir(); folder.mkdir()
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.options = root, {}, {'case_root': str(root)}
            with patch.object(instance, 'phase', side_effect=InterruptedError) as phase:
                with self.assertRaises(InterruptedError):
                    instance.model('upload', folder, root / 'profile', workspace, '/test/result.lgp',
                                   {'package_directory': '/test'}, root / 'build')
            command = list(map(str, phase.call_args.args[1]))
            self.assertEqual(command[-1], prompt)
            self.assertNotIn('--file', command)
            self.assertEqual(list(workspace.iterdir()), [])
            # Observed user-v1 CLI delivery envelope, not the internal job snapshot.
            profile = root / 'profile'
            profile.mkdir()
            cleanup = {'package_closed': True, 'logged_out': True, 'package_path': None,
                       'save_operation_id': None, 'unsaved_changes_discarded': False}
            runner.write(profile / 'saved-package-cleanup.json', cleanup)
            runner.write(profile / 'runtime-close-1.json', {'closed_ack': True})
            reply = {'upload_status': 'ready', 'state': 'settled', 'status': 'SUCCEEDED',
                     'cleanup_complete': True, 'output': {'bytes': source.stat().st_size,
                     'upload_completion_verified': True}}
            for fault in [None, 'wrong-size', 'not-ready', 'unconfirmed', 'unsettled', 'duplicate', 'save', 'node', 'dirty', 'no-ack']:
                with self.subTest(fault=fault):
                    sample = copy.deepcopy(reply)
                    if fault == 'wrong-size': sample['output']['bytes'] += 1
                    if fault == 'not-ready': sample['upload_status'] = 'uploading'
                    if fault == 'unconfirmed': sample['cleanup_complete'] = False
                    if fault == 'unsettled': sample['state'] = 'running'
                    events = [{'type': 'tool_use', 'sessionID': 'own-session', 'part': {
                        'tool': 'loginom_dock_artifact_deliver',
                        'state': {'status': 'completed', 'output': runner.json.dumps(sample)}}}]
                    if fault == 'duplicate': events += copy.deepcopy(events)
                    if fault in ['save', 'node']:
                        events.append({'type': 'tool_use', 'part': {
                            'tool': 'loginom_dock_action_run' if fault == 'save' else 'loginom_dock_node_apply',
                            'state': {'status': 'error', 'input': {'action_key': 'package.save_checkpoint'}}}})
                    runner.write(profile / 'saved-package-cleanup.json', dict(cleanup,
                        package_closed=fault != 'dirty', logged_out=fault != 'dirty'))
                    runner.write(profile / 'runtime-close-1.json', {'closed_ack': fault != 'no-ack'})
                    def output(*args, **kwargs):
                        (folder / 'model.stdout').write_text('\n'.join(map(runner.json.dumps, events)) + '\n')
                    instance.current = {}
                    with patch.object(instance, 'phase', side_effect=output):
                        if fault:
                            with self.assertRaisesRegex(AssertionError, {'duplicate': 'UPLOAD_COUNT', 'save': 'UNEXPECTED_SAVE', 'node': 'UNEXPECTED_NODE', 'dirty': 'MAIN_CLEANUP_UNCONFIRMED', 'no-ack': 'RUNTIME_CLOSE_ACK_MISSING'}.get(fault, 'UPLOAD_NOT_READY')):
                                instance.model('upload', folder, profile, workspace, '/test/result.lgp',
                                               {'package_directory': '/test'}, root / 'build')
                        else:
                            instance.model('upload', folder, profile, workspace, '/test/result.lgp',
                                           {'package_directory': '/test'}, root / 'build')
                            self.assertEqual(instance.current['cleanup'], 'main PASS')
                            self.assertEqual(instance.current['save'], '0')

    def test_upload_only_generated_case_uses_64_mib_and_plain_request(self):
        self.assertEqual(runner.scenario('upload_only')['generator'], ['--min-bytes', '67108864'])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instance = runner.Runner.__new__(runner.Runner)
            instance.out, instance.env, instance.options, instance.current = root, {}, {}, {}
            def generate(phase, command, folder):
                subprocess.run(list(map(str, command)), check=True, capture_output=True)
            with patch.dict(runner.D87['upload_only'], generator=['--rows', '10']):
                with patch.object(instance, 'phase', side_effect=generate):
                    spec = instance.prepare_d87('upload_only', root)
            self.assertEqual(spec['prompt'].read_text(), 'Загрузи ' + str(spec['local_file']) + ' в Loginom.\n')
            self.assertEqual(runner.expected_for(spec, '/test/result.lgp')['outputs'], [])
            self.assertTrue(spec['upload_only'])

    def test_memory_observation_is_scoped_to_its_exact_process(self):
        instance = runner.Runner.__new__(runner.Runner)
        usage = instance.memory(os.getpid())
        self.assertGreater(usage['agent'], 0)
        self.assertEqual(usage['host'], 0)
        self.assertEqual(usage['runtime'], 0)

    def test_all_regression_names_resolve_real_inputs(self):
        names = ([f'n{i}' for i in range(1, 22)] + ['logreg-enter'] + [f'p{i}' for i in range(1, 26)]
                 + [f'q{i}' for i in range(1, 11)] + [f'r{i}' for i in range(1, 7)]
                 + [f's{i}' for i in range(1, 9)]
                 + [f'v{v}s{i}' for v in range(1, 4) for i in range(1, 7)])
        for name in names:
            with self.subTest(name=name):
                case = runner.scenario(name)
                self.assertTrue(case['prompt'].is_file())
                self.assertTrue((case['source'] / 'oracle.py').is_file())
                self.assertTrue(case['data'].is_dir())
        for name in ['', 'p0', 'p26', 'v0s1', 'v4s1', 'v1s7', 'r0', 'r7', 'n22', 'q11', 's9', '../n1', 'clustering']:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Unknown scenario'):
                runner.scenario(name)

    def test_reform_rename_lossy_resolves_task_data_and_expected(self):
        case = runner.scenario('reform-rename-lossy')
        self.assertEqual(case['prompt'].name, 'task-rename-lossy.md')
        self.assertTrue((case['data'] / 'reform.csv').is_file())
        expected = runner.expected_for(case, '/test/reform.lgp')
        self.assertEqual(expected['package_path'], '/test/reform.lgp')
        self.assertEqual([c['name'] for c in expected['outputs'][0]['columns']], ['RowID', 'B', 'A', 'R', 'S'])
        self.assertEqual([r['R'] for r in expected['outputs'][0]['rows']], [2, -3, 0])

    def test_reform_cache_requires_private_settings_audit_and_one_export(self):
        case = runner.scenario('reform-cache')
        self.assertEqual(case['prompt'].name, 'task-cache.md')
        self.assertEqual(case['input_files'], ['reform.csv'])
        self.assertEqual(case['export_count'], 1)
        expected = runner.expected_for(case, '/own/cache.lgp')
        self.assertEqual(expected['reform_cache']['caching']['value'], 3)
        self.assertEqual([f['caching_method'] for f in expected['reform_cache']['fields']], [0, 1, 2, 0, 0])
        self.assertEqual([c['name'] for c in expected['outputs'][0]['columns']], ['RowID', 'A', 'B', 'R', 'S'])
        self.assertEqual(runner.expected_for(case, '/own/cache.lgp', cold=True), expected)

    def test_rest_get_plain_has_no_input_and_independent_single_request_oracle(self):
        case = runner.scenario('rest-get-plain')
        self.assertIsNone(case['base'])
        self.assertEqual(case['prompt'].name, 'task.md')
        self.assertEqual([p for p in case['data'].iterdir() if p.suffix in ['.csv', '.xlsx']], [])
        self.assertIn('без query-параметров и без входной таблицы', case['prompt'].read_text())
        expected = runner.expected_for(case, '/test/plain.lgp')
        self.assertEqual(expected['package_path'], '/test/plain.lgp')
        output = expected['outputs'][0]
        self.assertEqual(output['rows'], [dict(ErrorCode=0, HttpStatusCode=200)])
        self.assertEqual(output['output_node_type'], 'export_input')
        self.assertEqual([c['name'] for c in output['columns']], ['ErrorCode', 'HttpStatusCode'])
        result = subprocess.run([sys.executable, '-B', case['source'] / 'oracle.py', '--check'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_logreg_partition_sequential_catalog_keeps_frozen_oracle_private(self):
        case = runner.scenario('logreg-partition-sequential')
        self.assertEqual(case['prompt'].name, 'task-partition-sequential.md')
        self.assertEqual(case['input_files'], ['partition.csv'])
        self.assertEqual(case['expected_name'], 'expected.json')
        self.assertEqual(case['oracle'].name, 'oracle.py')
        self.assertEqual(case['source'].name, 'partition-sequential')
        self.assertEqual(runner.scenario('logreg-coefficients')['input_files'], ['train.csv'])

    def test_logreg_column_partition_keeps_boolean_kit_and_oracle_private(self):
        case = runner.scenario('logreg-partition-column')
        self.assertEqual(case['input_files'], ['partition.csv'])
        self.assertEqual(case['prompt'].name, 'task-partition-column.md')
        self.assertEqual(case['oracle'].name, 'oracle.py')
        expected = json.loads((case['source'] / 'expected.json').read_text())['outputs'][0]
        self.assertEqual([c['name'] for c in expected['columns']][-2:], ['Fold', 'Split'])
        self.assertEqual(expected['columns'][-1]['type'], 'boolean')
        self.assertEqual(expected['column_order'], 'exact')
        self.assertEqual(len(expected['rows']), 64)
        self.assertTrue(all(type(r['Split']) is bool for r in expected['rows']))
        self.assertIn('logreg-partition-column', runner.CSV_COLUMNS_BY_NAME_SCENARIOS)

    def test_logreg_enter_uses_authored_task_input_and_preserves_n21(self):
        self.assertEqual(runner.scenario('n21')['source'].parent.name, 'transform-slidingwindow')
        case = runner.scenario('logreg-enter')
        self.assertEqual(case['source'].parent.name, 'datamining-logregression')
        self.assertEqual(case['prompt'].name, 'task.md')
        self.assertIsNone(case['base'])
        self.assertEqual(sorted(p.name for p in case['data'].iterdir()), ['train.csv'])
        expected = runner.expected_for(case, '/test/logistic.lgp')
        self.assertEqual(expected['package_path'], '/test/logistic.lgp')
        self.assertEqual(expected['outputs'][0]['output_port'], 0)
        self.assertEqual(len(expected['outputs'][0]['rows']), 32)
        self.assertEqual(expected['outputs'][0]['columns'][1]['tolerance'], {'abs': 1e-8, 'rel': 1e-10})
        result = subprocess.run([sys.executable, '-B', case['source'] / 'oracle.py', '--check'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_logreg_selection_catalog_keeps_oracle_private_and_all_cells(self):
        for variant in ['forward', 'backward', 'stepwise']:
            case = runner.scenario('logreg-' + variant)
            self.assertEqual(case['prompt'].name, 'task-' + variant + '.md')
            self.assertTrue(case['prompt'].is_file())
            self.assertEqual(sorted(p.name for p in case['data'].iterdir()), ['selection.csv'])
            self.assertIsNone(case['base'])
            expected = runner.expected_for(case, '/test/selection.lgp')
            output = expected['outputs'][0]
            self.assertEqual(len(output['rows']), 64)
            self.assertEqual(len(output['columns']), 9)
            self.assertEqual(output['columns'][1]['tolerance'], {'abs': 1e-8, 'rel': 1e-10})
            reference = json.loads(subprocess.check_output([sys.executable, '-B', case['source'] / 'oracle.py']))
            self.assertEqual(output, reference['outputs'][0])

    def test_logreg_custom_selection_cases_keep_oracle_private_and_exact(self):
        for variant in ['selection-forward', 'selection-backward', 'selection-stepwise',
                        'stepwise-aic', 'stepwise-aicc', 'stepwise-bic', 'stepwise-hqic',
                        'stepwise-strict', 'stepwise-permissive']:
            case = runner.scenario('logreg-' + variant)
            self.assertEqual(case['prompt'].name, 'task-' + variant + '.md')
            self.assertTrue(case['prompt'].is_file())
            self.assertEqual(sorted(p.name for p in case['data'].iterdir()), ['selection.csv'])
            self.assertIsNone(case['base'])
            output = runner.expected_for(case, '/test/selection.lgp')['outputs'][0]
            reference = json.loads(subprocess.check_output([sys.executable, '-B', case['source'] / 'oracle.py']))
            self.assertEqual(output, reference['outputs'][0])
            self.assertEqual(output['column_order'], 'exact')
            self.assertTrue(output['ordered'])
            self.assertEqual([r['RowID'] for r in output['rows']], list(range(1, 65)))
            self.assertEqual([c['name'] for c in output['columns']], ['PredictionEvent', 'PredictionProbability', 'ActualEvent', 'Target_predicted', 'X', 'Noise', 'Target', 'RowID', 'Note'])
            self.assertEqual(len(output['rows']), 64)
            self.assertEqual(len(output['columns']), 9)
            self.assertEqual(output['columns'][1]['tolerance'], {'abs': 1e-8, 'rel': 1e-10})

    def test_p25_source_oracle_and_strict_result(self):
        case = runner.scenario('p25')
        source = runner.REPO / 'evals/tasks/node-evals/crosstable-local-variable-bindings'
        self.assertEqual(case['prompt'].read_text(), runner.read(source / 'task.json')['prompt'])
        self.assertEqual((case['data'] / 'sales.csv').read_bytes(), (source / 'data/sales.csv').read_bytes())
        command = [sys.executable, '-B', str(case['source'] / 'oracle.py')]
        for cwd in [runner.REPO, case['source']]:
            actual = subprocess.check_output(command, cwd=cwd)
            for name in ['expected.json', 'expected-demo.json']:
                self.assertEqual(actual, (case['source'] / name).read_bytes())
        output = runner.expected_for(case, '/personal/p25.lgp')['outputs'][0]
        self.assertEqual([(c['name'], c['label'], c['type']) for c in output['columns']], [
            ('Region', 'Region', 'string'), ('A_Amount_Sum', 'A.Amount.Сумма', 'real'),
            ('A_Amount_Count', 'A.Amount.Количество', 'integer')])
        self.assertTrue(all(not c.get('label_any') for c in output['columns']))
        self.csv_result(output, 'A_Amount_Count,Region,A_Amount_Sum\n2,N,15\n1,S,3\n')
        for text in ['Region,A_Amount_Sum,A_Amount_Count\nS,3,1\nN,15,2\n',
                     'Region,A_Amount_Sum,A_Amount_Count\nN,15,2\nS,999,1\n']:
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES_OR_ORDER'):
                self.csv_result(output, text)

    def test_variants_reuse_demo_evidence_and_followups_use_documented_bases(self):
        case = runner.scenario('v1s2')
        demo = runner.scenario('s2')
        self.assertEqual(case['source'], demo['source'])
        self.assertEqual(case['data'], demo['data'])
        self.assertEqual(case['prompt'].name, 'prompt-v1.md')
        for name, node in [('r1', 'datamining-clustering'), ('r2', 'datamining-clustering'),
                           ('r3', 'datamining-linregression'), ('r4', 'datamining-linregression'),
                           ('r5', 'integration-restrequest'), ('r6', 'integration-restrequest')]:
            self.assertEqual(runner.scenario(name)['base'].parent.name, node)
        for name in ['p23', 'p24']:
            self.assertEqual(runner.scenario(name)['base'], 's1')

    def test_expected_modes_and_new_cold_fixtures_match_csv_oracles(self):
        for name in ['n1', 'p1', 'p14', 'p24', 'v1s2', 'r1', 'r3', 'r5']:
            expected = runner.expected_for(runner.scenario(name), '/personal/run.lgp')
            self.assertEqual(expected['package_path'], '/personal/run.lgp')
            self.assertTrue(expected['outputs'])
        for name in ['n14', 'n15', 'n16', 'n17']:
            case = runner.scenario(name)
            reference = case['source'] / 'expected/reference.csv'
            output = runner.expected_for(case, '/personal/run.lgp')['outputs'][0]
            self.assertTrue(output['ordered'])
            runner.check_csv(reference, output)
            command = [sys.executable, '-B', str(case['source'] / 'oracle.py')]
            self.assertEqual(subprocess.run(command + [str(reference)], capture_output=True).returncode, 0)
            with tempfile.TemporaryDirectory() as folder:
                bad = Path(folder) / 'bad.csv'
                lines = reference.read_text().splitlines()
                bad.write_text('\n'.join(lines[:-1]) + '\n')
                self.assertNotEqual(subprocess.run(command + [str(bad)], capture_output=True).returncode, 0)
                with self.assertRaisesRegex(AssertionError, 'CSV_ROW_COUNT'):
                    runner.check_csv(bad, output)

    def test_logreg_partition_csv_by_name_is_scenario_scoped_and_strict(self):
        spec = runner.scenario('logreg-partition-sequential')
        expected = runner.expected_for(spec, '/test/partition.lgp')['outputs'][0]
        before = copy.deepcopy(expected)
        canonical = [c['name'] for c in expected['columns']]
        permuted = canonical[:4] + ['RowID', 'X', 'Target', 'Note', 'Split', 'Fold']
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            def write(names, rows):
                with actual.open('w', newline='') as stream:
                    writer = csv.writer(stream)
                    writer.writerow(names)
                    for row in rows:
                        writer.writerow(['?' if row.get(name) is None else row[name] for name in names])
            write(permuted, expected['rows'])
            runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-partition-sequential')
            self.assertEqual(expected, before)
            for scenario in ['logreg-enter', 'logreg-elastic-net', 'logreg-lasso', 'tree-to-table-typed', 'other', None]:
                with self.subTest(scenario=scenario):
                    with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN_ORDER'):
                        runner.check_csv(actual, expected, null_marker='?', scenario_name=scenario)
            for names in [permuted[:-1], permuted + ['Extra'], permuted[:-1] + ['Other'], permuted[:-1] + ['Split']]:
                with self.subTest(names=names):
                    write(names, expected['rows'])
                    with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN_ORDER'):
                        runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-partition-sequential')
            for key, value in [('PredictionProbability', 0.99), ('RowID', 'wrong-type'), ('Target', 'different'), ('Note', 'not-null')]:
                rows = copy.deepcopy(expected['rows']); rows[0][key] = value
                write(permuted, rows)
                with self.subTest(key=key):
                    with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                        runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-partition-sequential')
            write(permuted, expected['rows'][:-1])
            with self.assertRaisesRegex(AssertionError, 'CSV_ROW_COUNT'):
                runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-partition-sequential')
            write(permuted, list(reversed(expected['rows'])))
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-partition-sequential')
            write(canonical, expected['rows'])
            runner.check_csv(actual, expected, null_marker='?', scenario_name='logreg-enter')
            self.assertEqual(expected, before)

    def test_csv_declared_column_order_and_dates_keep_value_checks(self):
        expected = {'columns': [{'name': 'Id', 'type': 'integer'}, {'name': 'Due', 'type': 'datetime'}],
                    'column_order': 'any', 'rows': [{'Id': 1, 'Due': '2026-10-01T00:00:00.000'}]}
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            actual.write_text('Due,Id\n2026-10-01,1\n')
            runner.check_csv(actual, expected)
            actual.write_text('Due,Id\n2026-10-02,1\n')
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                runner.check_csv(actual, expected)
            actual.write_text('Due,Id\n2026-10-01,1\n')
            expected['column_order'] = 'exact'
            with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN_ORDER'):
                runner.check_csv(actual, expected)

    def test_csv_flexible_order_still_rejects_duplicate_header(self):
        expected = {'columns': [{'name': 'Id', 'type': 'integer'}, {'name': 'Count', 'type': 'integer'}],
                    'column_order': 'any', 'rows': [{'Id': 1, 'Count': 2}]}
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            actual.write_text('Count,Id,Id\n2,1,1\n')
            with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN_ORDER'):
                runner.check_csv(actual, expected)

    def test_native_base_export_maps_csv_columns_without_changing_fixture(self):
        source = runner.REPO / 'docs/node-development/nodes/datamining-clustering/acceptance'
        expected = runner.expected_for(dict(source=source, prompt=source / 'task.md'), '/personal/run.lgp')['outputs'][0]
        before = copy.deepcopy(expected)
        # Actual smoke-1/r1 header: Cluster,Distance,RowID,X,Y. The native
        # port fixture orders X/Y before RowID; task.md prescribes no CSV order.
        names = ['Cluster', 'Distance', 'RowID', 'X', 'Y']
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            rows = [','.join(str(row[name]) for name in names) for row in expected['rows']]
            actual.write_text(','.join(names) + '\n' + '\n'.join(rows) + '\n')
            runner.check_csv(actual, expected, column_order='any')
            self.assertEqual(expected, before)
            with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN_ORDER'):
                runner.check_csv(actual, expected, column_order='exact')
            rows[-1] = rows[-1].replace(',20.1', ',999')
            actual.write_text(','.join(names) + '\n' + '\n'.join(rows) + '\n')
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                runner.check_csv(actual, expected, column_order='any')

    def test_all_87_expected_specifications_have_audited_fields(self):
        names = ([f'{prefix}{i}' for prefix, count in [('n', 20), ('p', 25), ('s', 8), ('q', 10), ('r', 6)]
                  for i in range(1, count + 1)] + [f'v{v}s{i}' for v in range(1, 4) for i in range(1, 7)])
        fields = set()
        for name in names:
            case = runner.scenario(name)
            demo = case['source'] / 'expected-demo.json'
            specifications = [runner.expected_for(case, '/audit/test.lgp')]
            if demo.exists(): specifications.append(runner.read(demo))
            for output in [output for spec in specifications for output in spec.get('outputs', [spec])]:
                for column in output['columns']: fields.update(column)
        self.assertEqual(len(names), 87)
        self.assertEqual(fields, {'name', 'label', 'type', 'types', 'tolerance', 'label_any', 'name_any', 'category_labels_any'})

    def test_outlier_edit_scenarios_expose_only_the_selected_fixture(self):
        for name, task, expected_name, fixture in [
            ('outlier-replacement-limit', 'task-replacement-limit.md', 'expected-replacement-limit.json', 'replacement-discriminator.csv'),
            ('outlier-delete', 'task-delete.md', 'expected-delete.json', 'policies.csv'),
            ('outlier-constant', 'task-constant.md', 'expected-constant.json', 'policies.csv'),
            ('outlier-replacement-mean', 'task-replacement-discriminator.md', 'expected-replacement-mean.json', 'replacement-discriminator.csv'),
            ('outlier-replacement-median', 'task-replacement-median.md', 'expected-replacement-median.json', 'replacement-discriminator.csv'),
            ('outlier-replacement-most-probable', 'task-replacement-most-probable.md', 'expected-replacement-most-probable.json', 'replacement-discriminator.csv'),
            ('outlier-quartile-boundaries', 'task-quartile-boundaries.md', 'expected-quartile-boundaries.json', 'quartile-boundaries.csv'),
        ]:
            case = runner.scenario(name)
            self.assertEqual(case['prompt'].name, task)
            self.assertEqual(case['expected_name'], expected_name)
            self.assertEqual(case['input_files'], [fixture])
            self.assertEqual(case['data'].name, 'fixtures')
            self.assertTrue((case['data'] / fixture).is_file())
            self.assertEqual(case['export_count'], 3)
            expected = runner.expected_for(case, '/test.lgp')
            self.assertEqual([o['output_port'] for o in expected['outputs']], [0, 1, 2])
            if name == 'outlier-delete': self.assertEqual(len(expected['outputs'][0]['rows']), 7)
            if name == 'outlier-replacement-limit':
                row = next(r for r in expected['outputs'][0]['rows'] if r['RowID'] == 8)
                self.assertAlmostEqual(row['X'], 4.463921244845127, delta=1e-10)
            if name == 'outlier-replacement-mean':
                row = next(r for r in expected['outputs'][0]['rows'] if r['RowID'] == 8)
                self.assertAlmostEqual(row['X'], 19 / 7)

    def test_outlier_scenarios_resolve_frozen_tasks_and_all_three_ports(self):
        for name, method, counts in [('outlier-sd', 'стандартного отклонения', [22, 0, 1]),
                                     ('outlier-iqr', 'интерквартильной ширины', [22, 1, 1])]:
            case = runner.scenario(name)
            self.assertIn(method, case['prompt'].read_text())
            self.assertEqual(case['export_count'], 3)
            self.assertTrue((case['source'] / 'oracle.py').is_file())
            self.assertEqual(len(list(case['data'].glob('*.csv'))), 1)
            expected = runner.expected_for(case, '/test.lgp')
            self.assertEqual([o['output_port'] for o in expected['outputs']], [0, 1, 2])
            self.assertEqual([len(o['rows']) for o in expected['outputs']], counts)
            self.assertTrue(all(o['ordered'] and o['column_order'] == 'exact' for o in expected['outputs']))
            self.assertTrue(all(c.get('label_any') for o in expected['outputs'] for c in o['columns']))

    def test_n19_file_oracle_accepts_labels_but_rejects_bad_centers_and_extra_rows(self):
        case = runner.scenario('n19')
        output = runner.expected_for(case, '/test.lgp')['outputs'][0]
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            rows = [dict(row, Group=str((row['ID'] - 1) // 30)) for row in reversed(output['rows'])]
            command = [sys.executable, '-B', str(case['source'] / 'oracle.py'), str(actual)]
            for data, accepted in [(rows, True), (rows + [rows[0]], False),
                                   ([dict(row, Group=str(row['ID'] % 3)) for row in rows], False)]:
                with actual.open('w') as stream:
                    writer = csv.DictWriter(stream, fieldnames=[c['name'] for c in output['columns']])
                    writer.writeheader()
                    writer.writerows(data)
                result = subprocess.run(command, capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)

    def csv_result(self, expected, text, **options):
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            actual.write_text(text)
            return runner.check_csv(actual, expected, **options)

    def test_csv_categories_are_a_bijection_not_fixed_labels(self):
        output = runner.expected_for(runner.scenario('n19'), '/test.lgp')['outputs'][0]
        with tempfile.TemporaryDirectory() as folder:
            actual = Path(folder) / 'actual.csv'
            def write(rows):
                with actual.open('w') as stream:
                    writer = csv.DictWriter(stream, fieldnames=[c['name'] for c in output['columns']])
                    writer.writeheader()
                    writer.writerows(rows)
            rows = [dict(row, Group=str((row['ID'] - 1) // 30)) for row in reversed(output['rows'])]
            write(rows)
            self.assertEqual(runner.check_csv(actual, output), ',')
            for bad in [rows + [rows[0]], [dict(row, Group=str(row['ID'] % 3)) for row in rows],
                        [dict(row, Hours=999) if row['ID'] == 1 else row for row in rows]]:
                write(bad)
                with self.assertRaises(AssertionError): runner.check_csv(actual, output)

    def test_csv_header_freedoms_keep_unique_value_binding(self):
        output = {'columns': [{'name': 'Key', 'type': 'string'},
                              {'name': 'Amount', 'label': 'Old label', 'label_any': True, 'type': 'real'}],
                  'rows': [{'Key': 'A', 'Amount': 2}, {'Key': 'B', 'Amount': 3}]}
        self.csv_result(output, 'New label,Key\n2,A\n3,B\n', header='labels')
        output['columns'][1].update(name_any=True)
        self.csv_result(output, 'Revenue,Key\n2,A\n3,B\n')
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(output, 'Revenue,Key\n3,A\n2,B\n')
        ambiguous = {'columns': [dict(name=name, type='real', name_any=True, label_any=True) for name in ['X', 'Y']],
                     'rows': [{'X': 1, 'Y': 1}]}
        with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN'):
            self.csv_result(ambiguous, 'First,Second\n1,1\n')
        output['columns'][1]['label_any'] = False
        with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN'):
            self.csv_result(output, 'New label,Key\n2,A\n3,B\n', header='labels')

    def test_csv_unspecified_column_order_matches_stock_any(self):
        output = {'columns': [{'name': 'A', 'type': 'integer'}, {'name': 'B', 'type': 'string'}],
                  'rows': [{'A': 1, 'B': 'text'}]}
        self.csv_result(output, 'B,A\ntext,1.0\n')
        output['column_order'] = 'exact'
        with self.assertRaisesRegex(AssertionError, 'CSV_COLUMN'):
            self.csv_result(output, 'B,A\ntext,1\n')

    def test_csv_overlapping_tolerances_use_complete_matching(self):
        output = {'columns': [{'name': 'Value', 'type': 'real', 'tolerance': {'abs': 1}}],
                  'rows': [{'Value': 1}, {'Value': 0}], 'ordered': False}
        self.csv_result(output, 'Value\n0\n2\n')
        output['ordered'] = True
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(output, 'Value\n0\n2\n')
        output['rows'] = [{'Value': 1}]
        output['columns'][0]['tolerance'] = {'abs': 0, 'rel': 0}
        self.csv_result(output, 'Value\n1.0000000000000001\n')
        output['rows'] = [{'Value': 100}]
        output['columns'][0]['tolerance'] = {'abs': 0.01, 'rel': 0.02}
        self.csv_result(output, 'Value\n102\n')
        for value in ['102.01', 'NaN', 'Infinity', '-Infinity']:
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, 'Value\n' + value + '\n')

    def test_csv_types_labels_nulls_and_order_remain_checked(self):
        output = {'columns': [{'name': 'Value', 'type': 'integer', 'types': ['integer', 'real'], 'label': 'Number'}],
                  'rows': [{'Value': None}, {'Value': 2}], 'ordered': True}
        self.csv_result(output, 'Number\n""\n2.0\n', header='labels')
        for text in ['Number\n0\n2\n', 'Number\n2\n""\n', 'Number\n""\n3\n']:
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, text, header='labels')

    def test_csv_null_marker_is_explicit_and_preserves_other_values(self):
        output = {'columns': [{'name': 'Value', 'type': 'real'},
                              {'name': 'Text', 'type': 'string'}],
                  'rows': [{'Value': None, 'Text': '?'}, {'Value': 0, 'Text': ''}],
                  'ordered': True}
        self.csv_result(output, 'Value,Text\n,?\n0,\n')
        with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
            self.csv_result(output, 'Value,Text\n?,?\n0,\n')
        self.csv_result(output, 'Value,Text\n?,?\n0,\n', null_marker='?')
        for text in ['Value,Text\n,?\n0,\n', 'Value,Text\n0,?\n0,\n',
                     'Value,Text\n?,?\n?,\n', 'Value,Text\n?,\n0,\n']:
            with self.subTest(text=text), self.assertRaisesRegex(AssertionError, 'CSV_VALUES'):
                self.csv_result(output, text, null_marker='?')

    def test_corr_null_fixture_declares_csv_marker_separately_from_native_nulls(self):
        expected = runner.expected_for(runner.scenario('corr-null'), '/own/test.lgp')
        self.assertEqual(expected['null_marker'], '?')
        self.assertIsNone(expected['outputs'][0]['rows'][0]['Pirson'])
        self.assertNotIn('null_marker', expected['outputs'][0])

    def test_deadline_is_unknown_with_a_real_failure_journal(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            result = {'scenario': 'n1', 'status': 'PENDING', 'profile': str(path / 'profile')}
            runner.write(path / 'request.json', {})
            runner.write(path / 'results.json', {'head': 'a' * 40, 'tree': 'b' * 40, 'started': 1, 'phase': 'cold', 'runs': [result]})
            instance = runner.Runner(path)
            instance.failure(instance.report['runs'][0], TimeoutError('cold deadline'), path)
            instance.save()
            observed = runner.read(path / 'n1-checks.jsonl')
            self.assertEqual(observed['status'], 'UNKNOWN')
            self.assertEqual(observed['failed_phase'], 'cold')
            self.assertEqual(observed['location'], str(path / 'n1-checks.jsonl') + ':1')
            self.assertEqual(len(observed['failure_load']), 3)
            self.assertIn('| n1 | UNKNOWN |', (path / 'summary.md').read_text())

    def test_download_uses_personal_destination_and_excludes_input_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            profile = Path(folder)
            for base in ['artifacts', 'artifacts/input/output-id']:
                path = profile / base / 'smoke-4-n1-shortages.csv'
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('SKU,Requested\nA,1\n')
            self.assertEqual(runner.downloaded_csv(profile, '/user/smoke-4-n1-shortages.csv'), profile / 'artifacts/smoke-4-n1-shortages.csv')
            with self.assertRaises(AssertionError): runner.downloaded_csv(profile, '/user/shortages.csv')

    def test_port_path_requires_freshness_and_cleanup(self):
        port = {'port': 0, 'schema': [], 'sample': [], 'freshness_basis': 'completed_execution_port_source'}
        reply = {'cleanup_complete': True, 'output': {'ports': [port]}}
        self.assertEqual(runner.port_path(reply, port), 'port')
        self.assertIsNone(runner.port_failure([(44, reply)], 'model.stdout'))
        for key, value in [('freshness_basis', None), ('freshness_basis', 'unknown')]:
            with self.subTest(value=value):
                port[key] = value
                self.assertEqual(runner.port_failure([(44, reply)], 'model.stdout'), 'model.stdout:44')
        port['freshness_basis'] = 'completed_execution_port_source'
        reply['cleanup_complete'] = False
        self.assertEqual(runner.port_failure([(44, reply)], 'model.stdout'), 'model.stdout:44')

    def test_inspect_uses_the_nested_port_receipt(self):
        # Reduced shape from LAB-416 fail-logs/l416-c-jscombined/jscombined/model.stdout:265.
        # inspect.output.outcome is the public action; its output is the read receipt.
        receipt = {'cleanup_complete': True, 'output': {'ports': [{
            'port': 0, 'schema': [], 'sample': [],
            'freshness_basis': 'completed_execution_port_source'}]}}
        reply = {'status': 'SUCCEEDED', 'action_key': 'operation.inspect', 'output': {
            'cleanup_confirmed': True, 'outcome': {'status': 'SUCCEEDED',
                'action_key': 'node.apply', 'cleanup_complete': True, 'output': receipt}}}
        self.assertIsNone(runner.port_failure([(265, reply)], 'model.stdout'))
        reads = list(runner.ports(reply))
        self.assertEqual([runner.port_path(owner, port) for owner, port in reads], ['port'])
        for cleanup in [False, None]:
            receipt['cleanup_complete'] = cleanup
            with self.subTest(cleanup=cleanup):
                self.assertEqual(runner.port_failure([(265, reply)], 'model.stdout'), 'model.stdout:265')
        # A successful sibling or outer wrapper cannot attest this read's cleanup.
        reply['cleanup_complete'] = True
        reply['output']['sibling'] = self.native_reply()
        self.assertEqual(runner.port_failure([(265, reply)], 'model.stdout'), 'model.stdout:265')
        receipt.clear()
        receipt.update(self.native_reply())
        self.assertIsNone(runner.port_failure([(265, reply)], 'model.stdout'))
        self.assertEqual({runner.port_path(owner, port) for owner, port in runner.ports(reply)}, {'native'})
        receipt['execution']['execution_id'] = 'other'
        self.assertEqual(runner.port_failure([(265, reply)], 'model.stdout'), 'model.stdout:265')

    def test_cold_receives_the_last_checked_export_and_its_delimiter(self):
        # LAB-414 repeat/cold.stderr:5: actual.csv was absent; the downloads
        # were actual-1.csv (assignments) and actual-2.csv (centers).
        for count, corrupt in [(1, None), (2, None), (2, 0), (2, 1)]:
            with self.subTest(exports=count, corrupt=corrupt), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / 'points.csv'
                source.write_text('X,Y,RowID\n0,20,1\n')
                case = root / 'cases/repeat'
                (case / 'data').mkdir(parents=True)
                names = ['assignments.csv', 'centers.csv'][:count]
                (case / 'task.md').write_text('Выгрузи ' + ' и '.join(names))
                runner.write(case / 'case.json', {'source_path': str(source), 'attachment': 'path'})
                columns = [
                    [{'name': name, 'type': 'real'} for name in ['Cluster', 'Distance', 'RowID', 'X', 'Y']],
                    [{'name': name, 'type': 'real'} for name in ['Cluster', 'X', 'Y']]][:count]
                rows = [{'Cluster': 2, 'Distance': 0.14142135623730953, 'RowID': 1, 'X': -0.1, 'Y': -0.1},
                        {'Cluster': 0, 'X': 0, 'Y': 20}][:count]
                runner.write(case / 'expected.json', {'package_path': '/test/result.lgp', 'nodes': [],
                    'outputs': [{'output_node_type': 'datamining.clustering', 'output_port': i,
                        'columns': cols, 'rows': [rows[i]]} for i, cols in enumerate(columns)]})
                out = root / 'run'
                out.mkdir()
                runner.write(out / 'request.json', {'case_root': str(root / 'cases'), 'pair': str(root / 'pair'), 'cold': True})
                (root / 'pair').mkdir()
                runner.write(root / 'pair/worker.json', {'package_directory': '/test', 'loginom': {
                    'username': 'test', 'password': 'test', 'url': 'https://example.test', 'api_key': 'test'}})
                runner.write(out / 'results.json', {'head': 'a' * 40, 'tree': 'b' * 40,
                    'started': time.time(), 'runs': [{'scenario': 'repeat', 'status': 'PENDING'}]})
                instance = runner.Runner(out)
                cold_calls = []

                def phase(name, command, folder, **kwargs):
                    instance.report['phase'] = name
                    profile = out / 'repeat/profile'
                    if name == 'setup':
                        (profile / 'data').mkdir(parents=True)
                        (profile / 'config').mkdir()
                        runner.write(folder / 'setup.stdout', {'browser': {'state': 'verified'}})
                    if name == 'model':
                        # Replace the process boundary; model still parses events
                        # and validates every downloaded CSV itself.
                        events = [{'type': 'tool_use', 'sessionID': 'session', 'part': {'state': {
                            'status': 'completed', 'output': json.dumps(reply)}}} for reply in [
                            {'status': 'SUCCEEDED', 'action_key': 'package.save_as', 'output': {'save_completed': True}},
                            {'cleanup_complete': True, 'output': {'ports': [{'port': 0, 'schema': [],
                                'sample': [], 'freshness_basis': 'completed_execution_port_source'}]}}]]
                        (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
                        runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True})
                        runner.write(profile / 'runtime-close-test.json', {'closed_ack': True})
                        for i, cols in enumerate(columns):
                            delimiter = ',' if i == 0 else ';'
                            (profile / ('run-repeat-' + names[i])).write_text(
                                delimiter.join(c['name'] for c in cols) + '\n' +
                                delimiter.join('999' if i == corrupt and j == 0 else str(rows[i][col['name']])
                                               for j, col in enumerate(cols)) + '\n')
                    if name == 'cold':
                        command = list(map(str, command))
                        actual = Path(command[command.index('--csv') + 1])
                        cold_calls.append(actual.name)
                        self.assertTrue(actual.is_file(), str(actual))
                        self.assertEqual(actual.name, 'actual.csv' if count == 1 else 'actual-2.csv')
                        self.assertEqual(command[command.index('--csv-delimiter') + 1], ',' if count == 1 else ';')
                        self.assertEqual(len(runner.read(Path(command[command.index('--expected') + 1]))['outputs']), count)
                        (folder / 'cold').mkdir()
                        runner.write(folder / 'cold/result.json', {'status': 'PASS', 'settingsReapplied': False,
                            'cleanup': {'package_closed': True, 'logged_out': True}})

                with patch.object(instance, 'build', return_value=root / 'build'), patch.object(instance, 'phase', side_effect=phase):
                    instance.run()
                result = runner.read(out / 'results.json')['runs'][0]
                self.assertEqual(result['status'], 'PASS' if corrupt is None else 'FAIL', result)
                self.assertEqual(len(cold_calls), 1 if corrupt is None else 0)

    def test_types300_d76_requires_successful_cold(self):
        for count, corrupt in [(1, None), (1, 'cold'), (1, 'exact'), (1, 'disabled')]:
            with self.subTest(exports=count, corrupt=corrupt), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / 'points.csv'
                source.write_text('X,Y,RowID\n0,20,1\n')
                case = root / 'cases/types300'
                (case / 'data').mkdir(parents=True)
                names = ['assignments.csv', 'centers.csv'][:count]
                (case / 'task.md').write_text('Выгрузи ' + ' и '.join(names))
                runner.write(case / 'case.json', {'source_path': str(source), 'attachment': 'path'})
                columns = [[{'name': 'SmallReal', 'type': 'real'}, {'name': 'EventAt', 'type': 'datetime'}]]
                rows = [dict(SmallReal=-0.0, EventAt='2027-01-01T00:00:00.001')]
                runner.write(case / 'expected.json', {'package_path': '/test/result.lgp', 'nodes': [],
                    'outputs': [{'output_node_type': 'datamining.clustering', 'output_port': i,
                        'columns': cols, 'rows': [rows[i]]} for i, cols in enumerate(columns)]})
                out = root / 'run'
                out.mkdir()
                runner.write(out / 'request.json', {'case_root': str(root / 'cases'), 'pair': str(root / 'pair'), 'cold': corrupt != 'disabled'})
                (root / 'pair').mkdir()
                runner.write(root / 'pair/worker.json', {'package_directory': '/test', 'loginom': {
                    'username': 'test', 'password': 'test', 'url': 'https://example.test', 'api_key': 'test'}})
                runner.write(out / 'results.json', {'head': 'a' * 40, 'tree': 'b' * 40,
                    'started': time.time(), 'runs': [{'scenario': 'types300', 'status': 'PENDING'}]})
                instance = runner.Runner(out)
                cold_calls = []

                def phase(name, command, folder, **kwargs):
                    instance.report['phase'] = name
                    profile = out / 'types300/profile'
                    if name == 'setup':
                        (profile / 'data').mkdir(parents=True)
                        (profile / 'config').mkdir()
                        runner.write(folder / 'setup.stdout', {'browser': {'state': 'verified'}})
                    if name == 'model':
                        # Replace the process boundary; model still parses events
                        # and validates every downloaded CSV itself.
                        events = [{'type': 'tool_use', 'sessionID': 'session', 'part': {'state': {
                            'status': 'completed', 'output': json.dumps(reply)}}} for reply in [
                            {'status': 'SUCCEEDED', 'action_key': 'package.save_as', 'output': {'save_completed': True}},
                            {'cleanup_complete': True, 'output': {'ports': [{'port': 0, 'schema': [],
                                'sample': [], 'freshness_basis': 'completed_execution_port_source'}]}}]]
                        (folder / 'model.stdout').write_text('\n'.join(map(json.dumps, events)))
                        runner.write(profile / 'saved-package-cleanup.json', {'package_closed': True, 'logged_out': True})
                        runner.write(profile / 'runtime-close-test.json', {'closed_ack': True})
                        for i, cols in enumerate(columns):
                            delimiter = ',' if i == 0 else ';'
                            (profile / ('run-types300-' + names[i])).write_text(
                                delimiter.join(c['name'] for c in cols) + '\n' +
                                delimiter.join(str(rows[i][col['name']]) if corrupt == 'exact' else ('0' if j == 0 else '2027-01-01')
                                               for j, col in enumerate(cols)) + '\n')
                    if name == 'cold':
                        command = list(map(str, command))
                        self.assertIn('--exact-port-windows', command)
                        actual = Path(command[command.index('--csv') + 1])
                        cold_calls.append(actual.name)
                        self.assertTrue(actual.is_file(), str(actual))
                        self.assertEqual(actual.name, 'actual.csv' if count == 1 else 'actual-2.csv')
                        self.assertEqual(command[command.index('--csv-delimiter') + 1], ',' if count == 1 else ';')
                        self.assertEqual(len(runner.read(Path(command[command.index('--expected') + 1]))['outputs']), count)
                        (folder / 'cold').mkdir()
                        runner.write(folder / 'cold/result.json', {'status': 'FAIL' if corrupt == 'cold' else 'PASS', 'settingsReapplied': False,
                            'cleanup': {'package_closed': True, 'logged_out': True}})

                with patch.object(instance, 'build', return_value=root / 'build'), patch.object(instance, 'phase', side_effect=phase):
                    instance.run()
                result = runner.read(out / 'results.json')['runs'][0]
                self.assertEqual(result['status'], runner.D76_STATUS if corrupt is None else 'PASS' if corrupt == 'exact' else 'FAIL', result)
                self.assertIn(result['status'], runner.summary(instance.report))
                if corrupt is None:
                    self.assertEqual(result['d76'], dict(negative_zero=1, midnight_date=1))
                    self.assertIn('negative_zero=1; midnight_date=1', runner.summary(instance.report))
                self.assertEqual(len(cold_calls), 0 if corrupt == 'disabled' else 1)

    def native_reply(self):
        # Public shape observed in smoke-4/q7/s5/model.stdout:48 on v0.3.3.
        return {'cleanup_complete': True, 'node': {'document_id': 'doc', 'workflow_id': 'flow', 'node_id': 'node'},
                'execution': {'status': 'completed', 'execution_id': 'exec'},
                'output': {'workflow_returned': True, 'ports': [{
                    'port': 0, 'port_guid': 'guid', 'fresh': True, 'execution_id': 'exec',
                    'schema': [], 'sample': [], 'exact_table': {'rows': [], 'complete': True},
                    'read_coverage': {'table_complete': True}, 'cell_precision': {'cells': 'exact_native'},
                    'binding': {'read_id': 'native-read', 'document_id': 'doc', 'workflow_id': 'flow',
                                'node_id': 'node', 'port_guid': 'guid',
                                'execution': {'status': 'completed', 'execution_id': 'exec'}}}]}}

    def test_native_path_requires_binding_exactness_and_closed_preview(self):
        reply = self.native_reply()
        port = reply['output']['ports'][0]
        self.assertIsNone(runner.port_failure([(48, reply)], 'model.stdout'))
        self.assertEqual(runner.port_path(reply, port), 'native')
        changes = [('cleanup_complete', False), ('output.workflow_returned', False),
                   ('output.ports', [])]
        for key, value in changes:
            bad = copy.deepcopy(reply)
            obj = bad
            parts = key.split('.')
            for part in parts[:-1]: obj = obj[part]
            obj[parts[-1]] = value
            with self.subTest(key=key):
                self.assertIsNotNone(runner.port_failure([(48, bad)], 'model.stdout'))
        for key, value in [('binding', {}), ('binding.read_id', ''), ('binding.node_id', 'other'),
                           ('binding.port_guid', 'other'), ('binding.document_id', 'other'),
                           ('binding.workflow_id', 'other'), ('binding.execution.execution_id', 'old'),
                           ('binding.execution.status', 'running'),
                           ('cell_precision.cells', 'display'), ('exact_table.complete', False),
                           ('read_coverage.table_complete', False), ('fresh', False)]:
            bad = copy.deepcopy(reply)
            obj = bad['output']['ports'][0]
            parts = key.split('.')
            for part in parts[:-1]: obj = obj[part]
            obj[parts[-1]] = value
            with self.subTest(key=key):
                self.assertEqual(runner.port_failure([(48, bad)], 'model.stdout'), 'model.stdout:48')

    def test_unmarked_port_and_absent_reads_fail(self):
        reply = {'cleanup_complete': True, 'output': {'ports': [{'port': 0, 'schema': [], 'sample': []}]}}
        self.assertEqual(runner.port_failure([(12, reply)], 'model.stdout'), 'model.stdout:12')
        self.assertEqual(runner.port_failure([], 'model.stdout'), 'model.stdout:1')
        native = self.native_reply()
        self.assertEqual(runner.port_failure([(10, native), (12, reply)], 'model.stdout'), 'model.stdout:12')
        native['output']['ports'].append(reply['output']['ports'][0])
        self.assertEqual(runner.port_failure([(10, native)], 'model.stdout'), 'model.stdout:10')

    def test_wait_timeout_then_terminal_result(self):
        with tempfile.TemporaryDirectory() as folder:
            report = {'head': 'a' * 40, 'tree': 'b' * 40, 'phase': 'model', 'runs': [{'scenario': 'n1', 'status': 'PENDING'}]}
            runner.write(Path(folder) / 'results.json', report)
            command = [sys.executable, str(Path(runner.__file__)), 'wait', folder, '--timeout', '0']
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (2, '0/1 готово, идёт n1\n', ''))
            report.update(finished=1)
            report['runs'][0]['status'] = 'UNKNOWN'
            runner.write(Path(folder) / 'results.json', report)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('| n1 | UNKNOWN |', result.stdout)
            self.assertEqual(result.stderr, '')

    def test_start_rejects_invalid_input_before_detach(self):
        with tempfile.TemporaryDirectory() as folder:
            pair = Path(folder) / 'pair'
            pair.mkdir()
            for role in ['worker', 'reviewer']:
                runner.write(pair / (role + '.json'), {'loginom': {'username': 'test'}, 'package_directory': '/test'})
            build = Path(folder) / 'build'
            build.mkdir()
            runner.write(build / 'cli-manifest.json', {'metadata': {'sourceCommit': '0' * 40, 'sourceDirty': False}})
            for scenarios, extra in [('n1,n1', []), ('n999', []), ('n1', ['--build', str(build)])]:
                out = Path(folder) / 'must-not-exist'
                command = [sys.executable, str(Path(runner.__file__)), 'start', '--head', runner.git('rev-parse', 'HEAD'), '--scenarios', scenarios, '--pair', str(pair), '--out', str(out), *extra]
                result = subprocess.run(command, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(out.exists())
                self.assertEqual(result.stdout, '')

    def test_start_rejects_dots_in_the_resolved_result_basename(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.make_runner(root)
            pair = root / 'pair'
            shutil.copyfile(pair / 'worker.json', pair / 'reviewer.json')
            out, alias = root / 'run.2', root / 'alias'
            alias.symlink_to(out, target_is_directory=True)
            argv = ['run-check.py', 'start', '--head', 'HEAD', '--scenarios', 's1', '--pair', str(pair), '--out', str(alias)]
            popen = subprocess.Popen
            def detach(command, **kwargs):
                self.assertNotIn('_worker', command)
                return popen(command, **kwargs)
            mask = os.umask(0o077)
            try:
                with patch.object(sys, 'argv', argv), patch.object(runner.subprocess, 'Popen', side_effect=detach):
                    with self.assertRaisesRegex(ValueError, 'dot'):
                        runner.main()
                self.assertFalse(out.exists())
            finally:
                os.umask(mask)

    def test_start_reports_only_live_worker_pids_and_preserves_existing_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.make_runner(root)
            pair = root / 'pair'
            shutil.copyfile(pair / 'worker.json', pair / 'reviewer.json')
            out = root / 'claimed'
            out.mkdir()
            (out / 'results.json').write_text('existing evidence')
            argv = ['run-check.py', 'start', '--head', 'HEAD', '--scenarios', 's1', '--pair', str(pair), '--out', str(out)]
            with subprocess.Popen([sys.executable, '-c', 'pass']) as exited:
                exited.wait()
            real_kill = os.kill
            inaccessible = 123456789
            def kill(pid, sig):
                self.assertGreater(pid, 0)
                self.assertIs(type(pid), int)
                self.assertEqual(sig, 0)
                if pid == inaccessible: raise PermissionError(pid)
                real_kill(pid, sig)
            mask = os.umask(0o077)
            try:
                with patch.object(sys, 'argv', argv), patch.object(runner.os, 'kill', side_effect=kill):
                    for metadata in [dict(pid=exited.pid), dict(pid=0), dict(pid=-1), dict(pid=True),
                                     dict(pid=2**64), dict(pid=str(os.getpid())), []]:
                        with self.subTest(metadata=metadata):
                            runner.write(out / 'worker.json', metadata)
                            with self.assertRaises(FileExistsError): runner.main()
                    (out / 'worker.json').write_text('{')
                    with self.assertRaises(FileExistsError): runner.main()
                    for pid in [os.getpid(), inaccessible]:
                        runner.write(out / 'worker.json', dict(pid=pid))
                        with self.assertRaisesRegex(ValueError, rf'Worker PID {pid} is already running'):
                            runner.main()
                self.assertEqual((out / 'results.json').read_text(), 'existing evidence')
                self.assertFalse((out / 'tmp').exists())
            finally:
                os.umask(mask)

    def test_worker_and_phase_survive_missing_launcher_temp(self):
        for exists in [True, False]:
            with self.subTest(launcher_temp_exists=exists), tempfile.TemporaryDirectory() as folder:
                path = Path(folder)
                launcher = path / 'launcher'
                if exists: launcher.mkdir()
                pair = path / 'pair'
                pair.mkdir()
                for role in ['worker', 'reviewer']:
                    runner.write(pair / (role + '.json'), {'loginom': {'username': 'test'}, ('package_directory' if exists else 'personal_folder'): '/test'})
                out = path / ('results' if exists else '.cache/loginom-runs/123')
                argv = ['run-check.py', 'start', '--head', 'HEAD', '--scenarios', 's1', '--pair', str(pair), '--spacing', '0', '--host-load-max', '1000000']
                if exists: argv += ['--out', str(out)]
                inherited = dict(TMPDIR=str(launcher), TMP=str(launcher), TEMP=str(launcher), CODEX_HOME=str(launcher / 'codex'), MULTICA_DAEMON_PORT='12345')
                popen = subprocess.Popen
                def detach(command, **kwargs):
                    return spawn.return_value if '_worker' in command else popen(command, **kwargs)
                mask = os.umask(0o077)
                try:
                    with patch.dict(os.environ, inherited), patch.object(sys, 'argv', argv), redirect_stdout(io.StringIO()), patch.object(runner.subprocess, 'Popen', side_effect=detach) as spawn:
                        spawn.return_value.pid = 123
                        with patch.object(runner.Path, 'home', return_value=path), patch.object(runner.time, 'time_ns', return_value=123):
                            self.assertEqual(runner.main(), 0)
                        environment = spawn.call_args.kwargs.get('env', dict(os.environ))
                    for key in ['TMPDIR', 'TMP', 'TEMP']:
                        self.assertEqual(environment[key], str(out / 'tmp'))
                    self.assertTrue((out / 'tmp').is_dir())
                    self.assertNotIn('CODEX_HOME', environment)
                    self.assertEqual(environment['MULTICA_DAEMON_PORT'], '12345')
                    self.assertEqual(environment.get('HOME'), os.environ.get('HOME'))
                    self.assertEqual(runner.read(out / 'request.json')['pair'], str(pair))
                    if exists: shutil.rmtree(launcher)
                    with patch.dict(os.environ, environment, clear=True):
                        instance = runner.Runner(out)
                        self.assertNotIn('MULTICA_DAEMON_PORT', instance.env)
                        # A real phase child must create files after the launcher's
                        # directory disappears, just as Chromium and the oracle do.
                        instance.phase('probe', [sys.executable, '-c',
                            'import json, os, tempfile; from pathlib import Path; '
                            'p = Path(tempfile.mkdtemp()); '
                            'print(json.dumps(dict(parent=str(p.parent), '
                            'temp=[os.environ[k] for k in ["TMPDIR", "TMP", "TEMP"]], '
                            'codex=os.environ.get("CODEX_HOME"))))'], out)
                    observed = runner.read(out / 'probe.stdout')
                    self.assertEqual(observed['parent'], str(out / 'tmp'))
                    self.assertEqual(observed['temp'], [str(out / 'tmp')] * 3)
                    self.assertIsNone(observed['codex'])
                finally:
                    os.umask(mask)

    def test_arguments_and_load_boundary(self):
        args = runner.arguments(['start', '--head', 'abc123', '--scenarios', 'n1,q7', '--pair', '/pair', '--cold'])
        self.assertEqual((args.host_load_max, args.spacing, args.cold), (10, 60, True))
        for viewport in ['1024x633', '1366x633', '1280x665', '1280x800', '1920x945']:
            args = runner.arguments(['start', '--head', 'abc123', '--scenarios', 's1', '--pair', '/pair', '--viewport', viewport])
            self.assertEqual(args.viewport, viewport)
        self.assertTrue(runner.load_ready((8, 8, 100), 8))
        self.assertFalse(runner.load_ready((7, 8.01, 0), 8))
        self.assertFalse(runner.load_ready((float('nan'), 0, 0), 8))
        with self.assertRaises(SystemExit): runner.arguments(['wait', '/run', '--timeout', '-1'])

    def test_table_failure_details_and_no_raw_logs(self):
        text = runner.summary({'head': 'a' * 40, 'tree': 'b' * 40, 'runs': [
            {'scenario': 'n1', 'status': 'PASS', 'csv': 'PASS', 'read-path': 'native/port', 'start_load': [1, 2]},
            {'scenario': 'q7', 'status': 'FAIL', 'failure_class': 'COLD_FAILED', 'detail': 'bad values', 'location': 'cold/events:17', 'failure_load': [2, 3], 'profile': '/private/profile'}]})
        for word in ['n1 | PASS', '1.00/2.00', 'q7 | FAIL', 'cold/events:17', '/private/profile', 'COLD_FAILED', 'native/port']:
            self.assertIn(word, text)
        self.assertEqual(text.count('FAIL q7:'), 1)
        table = [line for line in text.splitlines() if line.startswith('|')]
        self.assertEqual(len({line.count('|') for line in table}), 1)

    def test_csv_full_file_and_order(self):
        expected = {'columns': [{'name': 'SKU', 'type': 'string'}, {'name': 'Count', 'type': 'integer'}], 'rows': [{'SKU': 'A', 'Count': 2}, {'SKU': 'B', 'Count': 3}], 'ordered': True}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'actual.csv'
            path.write_text('SKU,Count\nA,2\nB,3\n')
            self.assertEqual(runner.check_csv(path, expected), ',')
            path.write_text('SKU,Count\nA,2\nB,999\n')
            with self.assertRaisesRegex(AssertionError, 'CSV_VALUES'): runner.check_csv(path, expected)


    def test_save_as_v2_verified_receipt_confirms_save_in_every_scenario(self):
        # LAB-1250 main-execution-events.jsonl:795: reform-rename-lossy save_as v2 receipt without save_completed.
        package = '/own/reform.lgp'
        save = {'status': 'SUCCEEDED', 'action_key': 'package.save_as', 'action_revision': '2', 'phase': 'verified',
                'cleanup_complete': True, 'error': None,
                'output': {'package_ref': {'kind': 'package', 'path': package, 'active_identity': package}, 'reopened': True}}
        for case in [runner.scenario('reform-rename-lossy'), {}]:
            self.assertTrue(runner.save_confirmed(case, save, package))
            for mutate in [lambda r: r.update(status='FAILED'), lambda r: r.update(phase='completed'),
                           lambda r: r.update(action_revision='1'), lambda r: r.pop('cleanup_complete'),
                           lambda r: r['output'].pop('reopened'), lambda r: r['output'].update(reopened=False),
                           lambda r: r['output']['package_ref'].update(path='/other.lgp'),
                           lambda r: r['output']['package_ref'].update(active_identity='/other.lgp')]:
                receipt = copy.deepcopy(save)
                mutate(receipt)
                self.assertFalse(runner.save_confirmed(case, receipt, package))
            self.assertFalse(runner.save_confirmed(case, save, '/other.lgp'))

    def test_coarse_frozen_trainings_without_training_readback_fail_with_code(self):
        def reply(execution, training=True):
            readback = dict(kind='coarse_classes', frozen_partition=dict(locked=True))
            if training: readback['training'] = dict(source=dict(file='/test/train.csv'))
            return (0, dict(status='SUCCEEDED', node=dict(node_id='node'), configuration=dict(readback=readback),
                            execution=dict(execution_id=execution, status='completed'),
                            output=dict(ports=[dict(port=0, schema=[], sample=[])])))
        runner.check_coarse_frozen_trainings([reply('first'), reply('second')])
        with self.assertRaisesRegex(AssertionError, 'COARSE_FROZEN_SAME_IMPORT'):
            runner.check_coarse_frozen_trainings([reply('first'), reply('second', training=False)])
        with self.assertRaisesRegex(AssertionError, 'COARSE_FROZEN_SAME_IMPORT'):
            runner.check_coarse_frozen_trainings([reply('first', training=False), reply('second', training=False)])

    def test_binning_ties_current_binds_the_oracle_that_reproduces_its_expected(self):
        self.assertEqual(runner.scenario('binning-ties-current')['oracle'].name, 'oracle-edges.py')
        self.assertEqual(runner.scenario('binning-ties-current')['expected_name'], 'modes/expected-current.json')
        for name in ['binning-auto', 'binning-sd']:
            self.assertEqual(runner.scenario(name)['oracle'].name, 'oracle.py')

    def test_export_patch_readback_requires_the_same_nonempty_operation_id(self):
        def events(request_id='export', readback_id='export', status='SUCCEEDED'):
            batch = self.export_events(kind='existing', readback='NULL')
            request = batch[0][1]['part']['state']['input']
            request['parameters'] = dict(destination='/test/all.csv')
            if request_id is None: del request['operation_id']
            outcome = json.loads(batch[1][1]['part']['state']['output'])
            outcome['status'] = status
            if readback_id is None: del outcome['operation_id']
            else: outcome['operation_id'] = readback_id
            batch[1][1]['part']['state']['output'] = json.dumps(outcome)
            return batch
        self.assertEqual(runner.export_null_marker(events(), '/test/all.csv'), 'NULL')
        for label, batch in [('both without operation_id', events(None, None)),
                             ('foreign operation_id', events(readback_id='unrelated')),
                             ('unsuccessful readback', events(status='FAILED'))]:
            with self.subTest(label), self.assertRaisesRegex(AssertionError, 'CSV_NULL_MARKER_MISSING: .*same operation_id'):
                runner.export_null_marker(batch, '/test/all.csv')

if __name__ == '__main__': unittest.main()
