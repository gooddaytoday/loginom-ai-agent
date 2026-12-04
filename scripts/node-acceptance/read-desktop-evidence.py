"""Verify Desktop read evidence from the GUI export and the same runtime attempt."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import runpy
import subprocess


ROOT = Path(__file__).resolve().parent


def verify(kind, session_export, journal, source, downloaded, cold_csv, node):
    transport = runpy.run_path(str(ROOT / 'run-check-two-turn.py'))
    runner = runpy.run_path(str(ROOT / 'run-check.py'))
    export = runner['read'](session_export)
    events = list(runner['records'](journal))
    session = export['info']['id']
    turns = transport['verified_turns']([m['info'] for m in export['messages']], session,
                                       'openai', 'gpt-6.1-terra', 'high')
    parts = [part for m in export['messages'] for part in m['parts']]
    assert transport['completed_turn'](turns, 2, parts), 'DESKTOP_TWO_COMPLETED_TURNS_REQUIRED'
    start = turns[0][0]['time']['created'] / 1000
    first_reply = turns[0][1][-1]['time']['completed'] / 1000
    boundary = turns[1][0]['time']['created'] / 1000
    end = turns[1][1][-1]['time']['completed'] / 1000
    assert start <= first_reply <= boundary <= end, 'DESKTOP_TURN_ORDER'

    def at(event):
        return datetime.fromisoformat(event['recorded_at'].replace('Z', '+00:00')).timestamp()

    expected = runner['read'](ROOT / 'scenarios' / kind / 'expected.json')
    target = expected['outputs'][0]['output_node_type']
    source_requests = [(line, e) for line, e in events if e.get('phase') == 'node_apply_prepared'
                       and start <= at(e) < boundary
                       and e['request']['target']['type'] == target and e['request']['finish'] == 'execute']
    assert len(source_requests) == 1 and source_requests[0][1]['operation_id'] == source, 'DESKTOP_FIRST_EXECUTE_UNPROVED'
    source_line, original = source_requests[0]
    window = [(line, e) for line, e in events if boundary <= at(e) <= end]
    requests = [(line, e) for line, e in window if e.get('phase') == 'node_apply_prepared'
                and e['request']['target']['type'] == target]
    assert requests and all(e['session_id'] == original['session_id']
                           and e['request'].get('mode') == 'read_existing_output'
                           and e['request'].get('finish') == 'done'
                           and e['request']['parameters'].get('source_operation_id') == source
                           and e['request']['parameters'].get('execution_policy') == 'existing'
                           for _, e in requests), 'DESKTOP_READ_SOURCE_CHANGED_OR_REEXECUTED'
    read_lines = {e['operation_id']: line for line, e in requests}
    target_ids = read_lines.keys() | {source}
    assert not any(e.get('phase') == 'node_step_prepared' and e.get('operation_id') in target_ids
                   and e.get('action', {}).get('verb') == 'execute_graph_node' for _, e in window), 'DESKTOP_SECOND_EXECUTE'
    reads = [(line, e) for line, e in window if e.get('phase') == 'node_checkpoint'
             and e.get('operation_id') in read_lines and e['result'].get('status') == 'SUCCEEDED']
    assert reads, 'DESKTOP_SECOND_READ_MISSING'
    read_line, read = reads[-1]
    result = read['result']
    owner, execution = result['node'], result['execution']['execution_id']
    assert read['session_id'] == original['session_id'] and result['execution']['status'] == 'completed', 'DESKTOP_READ_SESSION_OR_EXECUTION'
    owner_keys = ('document_id', 'workflow_id', 'node_id')
    original_checkpoints = [(line, e) for line, e in events if source_line < line < read_lines[read['operation_id']] < read_line
                            and e.get('phase') == 'node_checkpoint' and e.get('operation_id') == source
                            and e['session_id'] == original['session_id'] and e['result'].get('status') == 'SUCCEEDED'
                            and all(e['result']['node'].get(key) == owner[key] for key in owner_keys)
                            and e['result']['execution'].get('status') == 'completed'
                            and e['result']['execution'].get('execution_id') == execution]
    assert original_checkpoints, 'DESKTOP_ORIGINAL_EXECUTION_CHANGED'
    checkpoint_line, checkpoint = original_checkpoints[-1]
    lines = dict(source=source_line, original_checkpoint=checkpoint_line, read=read_line)
    if kind == 'read-wait-running':
        # A new observation window samples the original worker again even when its state is unchanged.
        pending = []
        for line, event in window:
            if not (source_line < line < checkpoint_line and event.get('operation_id') == source
                    and event.get('phase') == 'node_observation_sample'
                    and event.get('readiness', {}).get('condition') == 'new node execution completed'
                    and event['session_id'] == original['session_id']):
                continue
            snapshot = event.get('outcome', {}).get('output', {}).get('node_processes', {})
            context = snapshot.get('node_context', {})
            if not (snapshot.get('verified') is True and context.get('verified') is True and
                    all(context.get(key) == owner[key] for key in owner_keys)):
                continue
            for process in snapshot.get('processes', []):
                progress = process.get('progress_state', {})
                native_owner = process.get('owner', {})
                if (native_owner.get('verified') is True and native_owner.get('source') == 'native_process_model_identity'
                        and native_owner.get('node_id') == owner['node_id']
                        and progress.get('verified') is True and progress.get('source') == 'native_progress_record'
                        and progress.get('state') in ('not_started', 'running', 'not_responding')
                        and execution == f"{owner['document_id']}:{snapshot['root_id']}:{process['process_id'].split('.')[0]}"):
                    pending.append(line)
        assert pending, 'DESKTOP_FRESH_PENDING_OBSERVATION_MISSING'
        lines['pending'] = pending[0]
    else:
        assert at(checkpoint) < boundary, 'DESKTOP_RETAINED_EXECUTION_NOT_COMPLETED_BEFORE_READ'

    output = result['output']
    assert output['execution_id'] == execution and all(p.get('fresh') is True for p in output['ports']), 'DESKTOP_PORT_EXECUTION_CHANGED'
    actual = [dict(node=owner, type=target, output_port=p['port'], data=p) for p in output['ports']]
    subprocess.run([node, '--input-type=module', '-e', '''
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const { matchExpectedOutputs } = await import(pathToFileURL(process.argv[1]))
const {actual, expected} = JSON.parse(readFileSync(0, 'utf8'))
matchExpectedOutputs(actual, expected)
''', str(ROOT / 'expected-outputs.mjs')], input=json.dumps(dict(actual=actual, expected=expected['outputs'])),
                   text=True, check=True, timeout=60)
    for path in (downloaded, cold_csv):
        assert runner['csv_delimiter'](path) == ';', 'DESKTOP_CSV_DELIMITER'
        runner['check_csv'](path, expected['outputs'][0], null_marker=expected['null_marker'])
    return dict(status='PASS', case=kind, lines=lines, sessionID=session, source_operation_id=source,
                read_operation_id=read['operation_id'], execution_id=execution, node=owner,
                turns=[dict(user=transport['model_evidence'](user),
                            assistants=[transport['model_evidence'](m) for m in assistants])
                       for user, assistants in turns])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=['read-no-rerun', 'read-wait-running'])
    parser.add_argument('export', type=Path)
    parser.add_argument('journal', type=Path)
    parser.add_argument('source_operation_id')
    parser.add_argument('downloaded_csv', type=Path)
    parser.add_argument('cold_csv', type=Path)
    parser.add_argument('--node', default='node')
    args = parser.parse_args()
    print(json.dumps(verify(args.case, args.export, args.journal, args.source_operation_id,
                            args.downloaded_csv, args.cold_csv, args.node)))
