import copy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class DesktopReadEvidenceTests(unittest.TestCase):
    def test_requires_fresh_pending_snapshot_bound_to_read_source(self):
        self.check_case('read-wait-running')

    def test_retained_read_checks_real_warm_and_cold_values(self):
        self.check_case('read-no-rerun')

    def test_retained_execute_must_complete_by_first_final_reply(self):
        self.check_case('read-no-rerun', 'after-first-reply')
        for regression in ('tied-first-reply', 'tied-with-result', 'tied-with-second-turn-result'):
            with self.subTest(regression=regression):
                self.check_case('read-no-rerun', regression)

    def test_refuses_journal_from_another_chat(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            with self.subTest(kind=kind):
                self.check_case(kind, 'foreign-chat')

    def test_accepts_managed_startup_retry_but_still_checks_working_runtime(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            with self.subTest(kind=kind):
                self.check_case(kind, 'startup-retry')

    def test_refuses_csv_without_a_second_acquisition(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            with self.subTest(kind=kind):
                self.check_case(kind, 'one-acquisition')

    def test_requires_save_tab_and_same_studio_connection(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            for regression in ('foreign-save-tab', 'foreign-export-tab', 'foreign-open-tab', 'foreign-host', 'foreign-base-path'):
                with self.subTest(kind=kind, regression=regression):
                    self.check_case(kind, regression)

    def test_requires_each_reply_to_follow_its_own_user_message(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            for regression in ('future-parent', 'reply-out-of-order', 'reply-spans-turns'):
                with self.subTest(kind=kind, regression=regression):
                    self.check_case(kind, regression)

    def test_requires_all_replies_to_complete_before_their_turn_final(self):
        for kind in ('read-no-rerun', 'read-wait-running'):
            for regression in ('unfinished-tool', 'late-tool'):
                with self.subTest(kind=kind, regression=regression):
                    self.check_case(kind, regression)

    def check_case(self, kind, regression=None):
        waiting = kind == 'read-wait-running'
        target = 'programming.javascript' if waiting else 'transform.filter_data'
        owner = dict(document_id='doc', workflow_id='flow', node_id='node')
        workflow = dict(workflow_id='flow', tab_tid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix='MF;TF-1')
        execution = dict(status='completed', execution_id='doc:root:1')
        model = dict(providerID='openai', modelID='gpt-6.1-terra', variant='high')
        messages = []
        for n, created, completed in [(1, 1000, 4000), (2, 5000, 24000)]:
            messages.extend([
                dict(info=dict(sessionID='chat', id=f'u{n}', role='user', time=dict(created=created), model=model),
                     parts=[]),
                dict(info=dict(sessionID='chat', id=f'a{n}', role='assistant', parentID=f'u{n}', finish='stop',
                               time=dict(created=created+500, completed=completed), **model),
                     parts=[dict(sessionID='chat', messageID=f'a{n}', type='text')]),
            ])
        tool = dict(info=dict(sessionID='chat', id='tool', role='assistant', parentID='u1', finish='stop',
                              time=dict(created=1200, completed=1400), **model),
                    parts=[dict(sessionID='chat', messageID='tool', type='tool', state=dict(status='completed'))])
        messages.insert(1, tool)
        second_tool = copy.deepcopy(tool)
        second_tool['info'].update(id='tool-2', parentID='u2', time=dict(created=5200, completed=5400))
        second_tool['parts'][0]['messageID'] = 'tool-2'
        messages.insert(-1, second_tool)
        if regression == 'unfinished-tool':
            second_tool['info']['time'].pop('completed')
        if regression == 'late-tool':
            second_tool['info']['time']['completed'] = 25000
        if regression == 'future-parent':
            tool['info']['parentID'] = 'u2'
        if regression == 'reply-out-of-order':
            tool['info']['parentID'] = 'u2'
            messages.insert(3, messages.pop(1))
        if regression == 'reply-spans-turns':
            tool['info']['time']['completed'] = 5500

        def event(phase, t, op, *, runtime='runtime', **details):
            return dict(phase=phase, recorded_at=f'1970-01-01T00:00:{t:02d}Z', session_id=runtime,
                        operation_id=op, **details)

        progress = dict(verified=True, source='native_progress_record', state='running', terminal=False)
        group = dict(process_id='1', record_id='rg', parent_id=None, progress_state=progress)
        process = dict(process_id='1.1', record_id='rp', parent_id='1', progress_state=progress,
                       owner=dict(verified=True, source='native_process_model_identity', node_id='node'))
        snapshot = dict(verified=True, show_completed=True, inventory_complete=True, root_id='root',
                        node_context=dict(verified=True, surface='graph', **owner), processes=[group, process])
        procedure = dict(internal_provenance='client_node_procedure_v1', action_key='node.apply', action_revision='1')
        condition = 'new node execution completed'
        anchor = event('node_observation_timeout', 6, 'source', step=10, internal_operation_id='source:n10',
                       condition=condition, effect_possible=False, attempts=8, **procedure)
        observed = event('node_observation_sample', 7, 'source', step=11, internal_operation_id='source:n11',
                         sample=0, attempts=1, readiness=dict(condition=condition, policy='semantic_condition_v2', satisfied=False),
                         outcome=dict(status='SUCCEEDED', output=dict(node_processes=snapshot)), **procedure)
        events = [
            event('node_apply_prepared', 2, 'source', request=dict(target=dict(type=target), finish='execute')),
            event('node_checkpoint', 8 if waiting else 3, 'source',
                  result=dict(status='SUCCEEDED', node=owner, execution=execution)),
            event('node_apply_prepared', 9, 'read', request=dict(
                target=dict(type=target), mode='read_existing_output', finish='done', workflow_ref=workflow,
                parameters=dict(source_operation_id='source', execution_policy='existing'))),
        ]
        execute_checkpoint = events[1]
        if regression == 'after-first-reply':
            execute_checkpoint['recorded_at'] = '1970-01-01T00:00:04.500Z'
        if regression in ('tied-first-reply', 'tied-with-result', 'tied-with-second-turn-result'):
            execute_checkpoint['recorded_at'] = '1970-01-01T00:00:04.000Z'
        if regression in ('tied-with-result', 'tied-with-second-turn-result'):
            earlier = regression == 'tied-with-result'
            message = tool if earlier else second_tool
            ended = 4000 if earlier else 5400
            message['info']['time']['completed'] = ended
            receipt = dict(execute_checkpoint['result'], result_version='user-v1', operation_id='source',
                           state='settled', action_key='node.apply', phase='node_ready', cleanup_complete=True)
            message['parts'][0].update(tool='loginom_dock_node_wait', state=dict(status='completed',
                input=dict(operation_id='source'), output=json.dumps(receipt), time=dict(start=message['info']['time']['created'], end=ended)))
        if waiting:
            events.extend([dict(observed, step=10, internal_operation_id='source:n10', recorded_at='1970-01-01T00:00:03Z'),
                           anchor, observed])
        port = dict(port=0, row_count=3, sample_complete=True, fresh=True, precision=dict(numbers_verified=True),
                    schema=[dict(name=name, type='integer', label=name) for name in ['RowID', 'Amount']],
                    sample=[[dict(type='integer', value=str(v), is_null=False) for v in (i, i*2)] for i in [1, 2, 3]])
        events.append(event('node_checkpoint', 10, 'read', result=dict(
            status='SUCCEEDED', node=owner, execution=execution,
            output=dict(execution_id=execution['execution_id'], ports=[port]))))
        events.sort(key=lambda e: e['recorded_at'])

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            export, cold_export, warm, cold = (root/name for name in ['chat.json', 'cold-chat.json', 'warm.csv', 'cold.csv'])
            export.write_text(json.dumps(dict(info=dict(id='chat'), messages=messages)))
            cold_messages = copy.deepcopy([m for m in messages if m['info']['id'] in ('u1', 'a1')])
            for item in cold_messages:
                item['info']['sessionID'] = 'cold-chat'
                for part in item['parts']:
                    part['sessionID'] = 'cold-chat'
            cold_messages[0]['info']['time']['created'] = 29000
            cold_messages[1]['info']['time']['created'] = 30000
            cold_messages[1]['info']['time']['completed'] = 45000
            cold_export.write_text(json.dumps(dict(info=dict(id='cold-chat'), messages=cold_messages)))

            def journal_path(chat, runtime, url='https://studio.example.test/studio'):
                folder = root/'runtime'/'generations'/'1'/'chats'/sha256(chat.encode()).hexdigest()/'attempts'/'one'
                folder.mkdir(parents=True)
                (folder/'session.json').write_text(json.dumps(dict(
                    sessionId=runtime, loginomUrl=url, profile=str(folder/'browser-profile'), artifacts=str(folder/'artifacts'))))
                return folder/'execution-events.jsonl'

            cold_url = {'foreign-host': 'https://other.example.test/studio',
                        'foreign-base-path': 'https://studio.example.test/other'}.get(regression, 'https://studio.example.test/studio')
            journal, cold_journal = journal_path('chat', 'runtime'), journal_path('cold-chat', 'cold-runtime', cold_url)
            csv = 'RowID;Amount\n1;2\n2;4\n3;6\n'
            warm.write_text(csv)
            cold.write_text(csv)
            package = '/owned/package.lgp'
            cold_owner = dict(owner, document_id='cold-doc', workflow_id='cold-flow')
            cold_workflow = dict(workflow, workflow_id='cold-flow')
            cold_execution = dict(status='completed', execution_id='cold-doc:root:1')
            cold_base = [
                event('prepare', 30, 'open', runtime='cold-runtime', event='workspace_prepared', state=dict(
                    status='READY', target_verified=True, authenticated=True, document_id='cold-doc',
                    workflow_ref=cold_workflow, session_id='cold-runtime', loginom_account='test-user',
                    created_draft=False, replayed=False, effect_possible=True, package_ref=dict(path=package, persisted=True),
                    trace=[dict(condition='open_package_dialog', satisfied=True)])),
                event('node_apply_prepared', 31, 'cold-execute', runtime='cold-runtime',
                      request=dict(target=dict(type=target, kind='existing', ref=cold_owner), finish='execute', workflow_ref=cold_workflow,
                                   inputs=[], mappings=[], parameters={})),
                event('node_checkpoint', 32, 'cold-execute', runtime='cold-runtime', result=dict(
                    status='SUCCEEDED', node=cold_owner, execution=cold_execution,
                    output=dict(execution_id=cold_execution['execution_id'], ports=[port]))),
            ]

            def acquisition(data, *, replay=False):
                runtime = 'cold-runtime' if replay else 'runtime'
                t = 34 if replay else 12
                context = cold_owner if replay else owner
                reference = cold_workflow if replay else workflow
                node = dict(context, node_id='export-node')
                op = 'cold-export' if replay else 'warm-export'
                execution_id = f"{context['document_id']}:root:2"
                destination = '/owned/result.csv'
                binding = dict(node, session_id=runtime, execution_id=execution_id, destination=destination)
                proof = dict(artifact_id=op+'-artifact', destination=destination, execution_id=execution_id,
                             verification_id=op+'-download', sha256=sha256(data).hexdigest(), bytes=len(data),
                             freshness_basis='native_absence_check_and_completed_execution')
                graph = dict(complete=True, document_id=context['document_id'],
                             workflow_ref=reference,
                             links=[dict(source=context['node_id'], output=0, target='export-node', input=0)])
                return [
                    event('node_apply_prepared', t, op, runtime=runtime, request=dict(
                        target=dict(type='exports.text', kind='existing' if replay else 'new', ref=node),
                        finish='execute', workflow_ref=reference, inputs=[], mappings=[], parameters={})),
                    event('node_target_checkpoint', t+1, op, runtime=runtime, internal_provenance='node_target_v1',
                          target_state=dict(completed=True, baseline=graph, final_graph=graph)),
                    event('export_file_download_completed', t+2, op, runtime=runtime, id=proof['verification_id'],
                          outcome=dict(action_key='artifact.download', operation_id=proof['verification_id'],
                                       status='SUCCEEDED', cleanup_complete=True, output=dict(
                                           download_completed=True, artifact_id=proof['artifact_id'],
                                           destination=destination, output_binding=dict(binding, directory='/owned')))),
                    event('export_file_bytes_verified', t+3, op, runtime=runtime, binding=binding, result=proof),
                    event('export_file_read_completed', t+4, op, runtime=runtime, workflow_return_verified=True, result=proof),
                    event('node_checkpoint', t+5, op, runtime=runtime, result=dict(
                        status='SUCCEEDED', cleanup_complete=True, node=node,
                        execution=dict(status='completed', execution_id=execution_id), output=dict(file_artifacts=[proof]))),
                ]

            other_tab = dict(tab_tid=workflow['tab_tid'][:-1]+'2', prefix='MF;TF-2')
            save_workflow = dict(workflow, **other_tab) if regression == 'foreign-save-tab' else workflow
            checkpoint = dict(path=package, workflow_ref={k: save_workflow[k] for k in ('tab_tid', 'prefix')},
                              continuations=[dict(document_id='doc', workflow_ref=workflow)])
            package_ref = dict(kind='package', path=package, active_identity=package)
            save_action = 'package.save_as' if waiting else 'package.save_checkpoint'
            save_result = (dict(action_revision='2', phase='verified', output=dict(package_ref=package_ref, reopened=True))
                           if waiting else dict(output=dict(save_completed=True, package_ref=package_ref)))
            saves = [
                event('completed', 21, 'save', action_key=save_action, checkpoint=checkpoint, outcome=dict(
                    action_key=save_action, status='SUCCEEDED', cleanup_complete=True, **save_result)),
                event('saved_package_state_observed', 22, 'save', state=dict(
                    session_id='runtime', document_id='doc', account='test-user', package_path=package, modified=False,
                    observation='after_confirmed_save', read_only=True)),
            ]
            warm_receipts = acquisition(csv.encode())
            cold_receipts = acquisition(csv.encode(), replay=True)
            if regression == 'foreign-export-tab':
                warm_receipts[0]['request']['workflow_ref'] = dict(workflow, **other_tab)
            if regression == 'foreign-open-tab':
                cold_base[0]['state']['workflow_ref'] = dict(cold_workflow, **other_tab)

            def verify(rows, warm_file=warm, cold_file=cold, *, cold_rows=None, warm_rows=None, save_rows=None):
                def write_events(path, events):
                    path.write_text(''.join(json.dumps(e)+'\n' for e in events))

                write_events(journal, rows + (warm_receipts if warm_rows is None else warm_rows)
                             + (saves if save_rows is None else save_rows))
                write_events(cold_journal, cold_base + cold_receipts if cold_rows is None else cold_rows)
                return subprocess.run([sys.executable, '-B', ROOT/'read-desktop-evidence.py', kind, export, journal,
                                       'source', warm_file, cold_file, '--cold-export', cold_export,
                                       '--cold-journal', cold_journal], capture_output=True, text=True)

            if regression == 'startup-retry':
                retry = dict(phase='login_retry', attempt=2, reason='LOGINOM_LOGIN_UNAVAILABLE', login=dict(phase='goto'),
                             session_id=sha256(b'chat').hexdigest(), recorded_at='1970-01-01T00:00:00Z',
                             runtime_revision='a'*64, manifest_sha256='b'*64, target=None)
                cold_retry = dict(retry, session_id=sha256(b'cold-chat').hexdigest(), recorded_at='1970-01-01T00:00:29Z')
                theme = dict(phase='theme_reload', session_id=retry['session_id'], reason='theme_stylesheet_rules_missing',
                             recorded_at='1970-01-01T00:00:00.500Z')
                valid = verify([retry, theme, *events], cold_rows=[cold_retry, *cold_base, *cold_receipts])
                self.assertEqual(valid.returncode, 0, valid.stderr)
                for rows in ([dict(retry, session_id='foreign'), *events],
                             [retry, dict(events[0], session_id='foreign-runtime'), *events[1:]],
                             [events[0], retry, *events[1:]]):
                    invalid = verify(rows)
                    self.assertNotEqual(invalid.returncode, 0)
                    self.assertIn('DESKTOP_JOURNAL_RUNTIME_CHANGED', invalid.stderr)
                return
            if regression == 'foreign-chat':
                for chat_export, chat in [(export, 'chat'), (cold_export, 'cold-chat')]:
                    original = chat_export.read_text()
                    chat_export.write_text(original.replace(json.dumps(chat), '"foreign"'))
                    verdict = verify(events)
                    self.assertNotEqual(verdict.returncode, 0, 'foreign chat reproduced the same journal verdict')
                    self.assertIn('DESKTOP_JOURNAL_CHAT_CHANGED', verdict.stderr)
                    chat_export.write_text(original)
                return
            if regression == 'one-acquisition':
                wrong_open = copy.deepcopy(cold_base)
                wrong_open[0]['state']['package_ref']['path'] = '/owned/other.lgp'
                wrong_link = copy.deepcopy(cold_receipts)
                wrong_link[1]['target_state']['baseline']['links'][0]['output'] = 1
                for verdict, error in [
                    (verify(events, cold_file=warm), 'DESKTOP_COLD_ACQUISITION_REUSED'),
                    (verify(events, cold_rows=cold_base), 'DESKTOP_CSV_ACQUISITION_UNPROVED'),
                    (verify(events, cold_rows=cold_base[1:] + cold_receipts), 'DESKTOP_COLD_OPEN_UNPROVED'),
                    (verify(events, cold_rows=wrong_open + cold_receipts), 'DESKTOP_COLD_OPEN_UNPROVED'),
                    (verify(events, cold_rows=cold_base + wrong_link), 'DESKTOP_CSV_ACQUISITION_UNPROVED'),
                    (verify(events, save_rows=[]), 'DESKTOP_OWN_SAVE_UNPROVED'),
                ]:
                    self.assertNotEqual(verdict.returncode, 0, error)
                    self.assertIn(error, verdict.stderr)
                return
            if regression == 'tied-with-result':
                valid = verify(events)
                self.assertEqual(valid.returncode, 0, valid.stderr)
                return
            if regression:
                verdict = verify(events)
                self.assertNotEqual(verdict.returncode, 0, 'incorrect ownership passed Desktop evidence')
                self.assertIn({
                    'foreign-save-tab': 'DESKTOP_OWN_SAVE_UNPROVED',
                    'foreign-export-tab': 'DESKTOP_CSV_ACQUISITION_UNPROVED',
                    'foreign-open-tab': 'DESKTOP_COLD_OPEN_UNPROVED',
                    'foreign-host': 'DESKTOP_COLD_CONNECTION_CHANGED',
                    'foreign-base-path': 'DESKTOP_COLD_CONNECTION_CHANGED',
                    'future-parent': 'TWO_TURN_ASSISTANT_PARENT_MISSING',
                    'reply-out-of-order': 'TWO_TURN_MESSAGE_ORDER',
                    'reply-spans-turns': 'TWO_TURN_ASSISTANT_OVERLAP',
                    'unfinished-tool': 'DESKTOP_TWO_COMPLETED_TURNS_REQUIRED',
                    'late-tool': 'DESKTOP_TWO_COMPLETED_TURNS_REQUIRED',
                    'after-first-reply': 'DESKTOP_RETAINED_EXECUTION_NOT_COMPLETED_BEFORE_READ',
                    'tied-first-reply': 'DESKTOP_RETAINED_EXECUTION_NOT_COMPLETED_BEFORE_READ',
                    'tied-with-second-turn-result': 'DESKTOP_RETAINED_EXECUTION_NOT_COMPLETED_BEFORE_READ',
                }[regression], verdict.stderr)
                return
            good = verify(events)
            self.assertEqual(good.returncode, 0, good.stderr)
            evidence = json.loads(good.stdout)
            self.assertEqual(evidence['status'], 'PASS')
            self.assertEqual([a['id'] for a in evidence['turns'][0]['assistants']], ['tool', 'a1'])
            self.assertEqual([a['id'] for a in evidence['turns'][1]['assistants']], ['tool-2', 'a2'])
            if waiting:
                pending = evidence['pending_observation']
                self.assertEqual((pending['after_phase'], pending['after_step'], pending['sample_step']),
                                 ('node_observation_timeout', 'source:n10', 'source:n11'))
                self.assertEqual(pending['progress']['state'], 'running')
            for path in [warm, cold]:
                with self.subTest(actual=path.name):
                    wrong = csv.replace('3;6', '3;42').encode()
                    path.write_bytes(wrong)
                    bad = verify(events)
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertIn('DESKTOP_CSV_ACQUISITION_UNPROVED', bad.stderr)
                    bad = (verify(events, warm_rows=acquisition(wrong)) if path == warm
                           else verify(events, cold_rows=cold_base+acquisition(wrong, replay=True)))
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertIn('CSV_VALUES_OR_ORDER', bad.stderr)
                    path.write_text(csv)
            bad_rows = copy.deepcopy(events)
            bad_rows[-1]['result']['output']['ports'][0]['sample'][2][1]['value'] = '42'
            bad = verify(bad_rows)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn('COLD_OUTPUT_NOT_UNIQUELY_MATCHED', bad.stderr)
            if waiting:
                # The published sample was captured before turn two. Only its queued write moved past turn two.
                for change in (dict(recorded_at='1970-01-01T00:00:04Z'),
                               dict(recorded_at='1970-01-01T00:00:05.000Z'),
                               dict(operation_id='foreign', internal_operation_id='foreign:n10'),
                               dict(step=9, internal_operation_id='source:n9')):
                    with self.subTest(anchor=change):
                        bad = verify([dict(e, **change) if e is anchor else e for e in events])
                        self.assertNotEqual(bad.returncode, 0, 'unproved lower bound accepted')
                        self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', bad.stderr)
                # The last unchanged observation is stored by observe() on its timeout.
                first = dict(observed, recorded_at=anchor['recorded_at'])
                deduplicated = dict(observed, phase='node_observation_timeout', condition=condition,
                                    effect_possible=False, sample=1, attempts=4)
                dedup = verify([first if e is anchor else deduplicated if e is observed else e for e in events])
                with self.subTest(sample='deduplicated'):
                    self.assertEqual(dedup.returncode, 0, dedup.stderr)
                    self.assertEqual(json.loads(dedup.stdout)['pending_observation']['sample_phase'], 'node_observation_timeout')
                # The launch snapshot is still present. Only the dedicated
                # second-turn sample may prove that this native worker was pending.
                changes = {'early': dict(recorded_at='1970-01-01T00:00:04Z'), 'foreign-operation': dict(operation_id='foreign')}
                for reason, state in [('foreign-root', dict(snapshot, root_id='other')),
                                      ('hidden-completed', dict(snapshot, show_completed=False))]:
                    changes[reason] = dict(outcome=dict(observed['outcome'], output=dict(node_processes=state)))
                for reason, change in changes.items():
                    with self.subTest(sample=reason):
                        bad = verify([dict(e, **change) if e is observed else e for e in events])
                        self.assertNotEqual(bad.returncode, 0)
                        self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', bad.stderr)
                tied = dict(execute_checkpoint, recorded_at=observed['recorded_at'])
                for first, second in [(observed, tied), (tied, observed)]:
                    with self.subTest(observation_before_checkpoint=first is observed):
                        same_ms = verify([first if e is observed else second if e is execute_checkpoint else e for e in events])
                        if first is observed:
                            self.assertEqual(same_ms.returncode, 0, same_ms.stderr)
                        else:
                            self.assertNotEqual(same_ms.returncode, 0)
                            self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', same_ms.stderr)
                terminal = dict(process, progress_state=dict(process['progress_state'], state='completed'))
                bad = verify([e if e is not observed else dict(
                    e, outcome=dict(output=dict(node_processes=dict(snapshot, processes=[group, terminal])))) for e in events])
                self.assertNotEqual(bad.returncode, 0)
                self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', bad.stderr)
