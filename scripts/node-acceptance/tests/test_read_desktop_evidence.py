import copy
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

    def check_case(self, kind):
        waiting = kind == 'read-wait-running'
        target = 'programming.javascript' if waiting else 'transform.filter_data'
        owner = dict(document_id='doc', workflow_id='flow', node_id='node')
        execution = dict(status='completed', execution_id='doc:root:1')
        model = dict(providerID='openai', modelID='gpt-6.1-terra', variant='high')
        messages = []
        for n, created, completed in [(1, 1000, 4000), (2, 5000, 12000)]:
            messages.extend([
                dict(info=dict(sessionID='chat', id=f'u{n}', role='user', time=dict(created=created), model=model),
                     parts=[]),
                dict(info=dict(sessionID='chat', id=f'a{n}', role='assistant', parentID=f'u{n}', finish='stop',
                               time=dict(completed=completed), **model),
                     parts=[dict(sessionID='chat', messageID=f'a{n}', type='text')]),
            ])

        def event(phase, t, op, **details):
            return dict(phase=phase, recorded_at=f'1970-01-01T00:00:{t:02d}Z', session_id='runtime',
                        operation_id=op, **details)

        process = dict(process_id='1.1', owner=dict(verified=True, source='native_process_model_identity', node_id='node'),
                       progress_state=dict(verified=True, source='native_progress_record', state='running'))
        snapshot = dict(verified=True, root_id='root', node_context=dict(verified=True, **owner), processes=[process])
        observed = event('node_observation_sample', 7, 'source', readiness=dict(condition='new node execution completed'),
                         outcome=dict(output=dict(node_processes=snapshot)))
        events = [
            event('node_apply_prepared', 2, 'source', request=dict(target=dict(type=target), finish='execute')),
            event('node_checkpoint', 8 if waiting else 3, 'source',
                  result=dict(status='SUCCEEDED', node=owner, execution=execution)),
            event('node_apply_prepared', 9, 'read', request=dict(
                target=dict(type=target), mode='read_existing_output', finish='done',
                parameters=dict(source_operation_id='source', execution_policy='existing'))),
        ]
        if waiting:
            events.insert(1, event('node_observation_sample', 3, 'source',
                                   readiness=dict(condition='new node execution completed'),
                                   outcome=observed['outcome']))
            events.append(observed)
        port = dict(port=0, row_count=3, sample_complete=True, fresh=True, precision=dict(numbers_verified=True),
                    schema=[dict(name=name, type='integer', label=name) for name in ['RowID', 'Amount']],
                    sample=[[dict(type='integer', value=str(v), is_null=False) for v in (i, i*2)] for i in [1, 2, 3]])
        events.append(event('node_checkpoint', 10, 'read', result=dict(
            status='SUCCEEDED', node=owner, execution=execution,
            output=dict(execution_id=execution['execution_id'], ports=[port]))))
        events.sort(key=lambda e: e['recorded_at'])

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            export, journal, warm, cold = (root/name for name in ['chat.json', 'journal.jsonl', 'warm.csv', 'cold.csv'])
            export.write_text(json.dumps(dict(info=dict(id='chat'), messages=messages)))
            csv = 'RowID;Amount\n1;2\n2;4\n3;6\n'
            warm.write_text(csv)
            cold.write_text(csv)

            def verify(rows):
                journal.write_text(''.join(json.dumps(e) + '\n' for e in rows))
                return subprocess.run([sys.executable, '-B', ROOT/'read-desktop-evidence.py', kind, export, journal,
                                       'source', warm, cold], capture_output=True, text=True)

            good = verify(events)
            self.assertEqual(good.returncode, 0, good.stderr)
            self.assertEqual(json.loads(good.stdout)['status'], 'PASS')
            for path in [warm, cold]:
                with self.subTest(actual=path.name):
                    path.write_text(csv.replace('3;6', '3;42'))
                    bad = verify(events)
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertIn('CSV_VALUES_OR_ORDER', bad.stderr)
                    path.write_text(csv)
            bad_rows = copy.deepcopy(events)
            bad_rows[-1]['result']['output']['ports'][0]['sample'][2][1]['value'] = '42'
            bad = verify(bad_rows)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn('COLD_OUTPUT_NOT_UNIQUELY_MATCHED', bad.stderr)
            if waiting:
                # The launch snapshot is still present. Only the dedicated
                # second-turn sample may prove that this native worker was pending.
                for change in [dict(recorded_at='1970-01-01T00:00:04Z'), dict(operation_id='foreign'),
                               dict(outcome=dict(output=dict(node_processes=dict(snapshot, root_id='other'))))]:
                    with self.subTest(change=list(change)):
                        bad = verify([dict(e, **change) if e is observed else e for e in events])
                        self.assertNotEqual(bad.returncode, 0)
                        self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', bad.stderr)
                terminal = dict(process, progress_state=dict(process['progress_state'], state='completed'))
                bad = verify([e if e is not observed else dict(
                    e, outcome=dict(output=dict(node_processes=dict(snapshot, processes=[terminal])))) for e in events])
                self.assertNotEqual(bad.returncode, 0)
                self.assertIn('DESKTOP_FRESH_PENDING_OBSERVATION_MISSING', bad.stderr)
