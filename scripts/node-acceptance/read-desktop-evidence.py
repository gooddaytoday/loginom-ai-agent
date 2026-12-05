"""Verify Desktop read evidence from the GUI export and the same runtime attempt."""
import argparse
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import runpy
import subprocess


ROOT = Path(__file__).resolve().parent
OWNER_KEYS = ('document_id', 'workflow_id', 'node_id')


def at(event):
    return datetime.fromisoformat(event['recorded_at'].replace('Z', '+00:00')).timestamp()


def desktop_journal(journal, chat):
    # host-port.ts keys the real Desktop attempt by SHA-256 of the chat ID.
    path = journal.resolve(strict=True)
    suffix = path.parts[-8:]
    assert (len(suffix) == 8 and suffix[:2] == ('runtime', 'generations') and suffix[3:6] ==
            ('chats', sha256(chat.encode()).hexdigest(), 'attempts') and suffix[-1] == 'execution-events.jsonl'), 'DESKTOP_JOURNAL_CHAT_CHANGED'
    metadata = json.loads(path.with_name('session.json').read_text())
    assert all(Path(metadata[key]).resolve() == path.parent / name for key, name in
               (('profile', 'browser-profile'), ('artifacts', 'artifacts'))), 'DESKTOP_JOURNAL_ATTEMPT_CHANGED'
    runtime = metadata['sessionId']
    events = [(n, json.loads(line)) for n, line in enumerate(path.read_text().splitlines(), 1) if line.strip()]
    assert isinstance(runtime, str) and runtime and events and all(e.get('session_id') == runtime for _, e in events), 'DESKTOP_JOURNAL_RUNTIME_CHANGED'
    address = metadata.get('loginomUrl')
    assert isinstance(address, str) and address, 'DESKTOP_CONNECTION_UNPROVED'
    return events, runtime, address


def workflow_key(ref):
    return tuple(ref.get(k) for k in ('workflow_id', 'tab_tid', 'prefix'))


def workspace_matches(state, owner, workflow):
    return (state.get('status') == 'READY' and state.get('target_verified') is True
            and state.get('authenticated') is True and state.get('document_id') == owner['document_id']
            and workflow_key(state.get('workflow_ref', {})) == workflow)


def csv_acquisition(events, owner, path, *, after_line, workflow, saved_export=None):
    requests = {e['operation_id']: (n, e['request']) for n, e in events if n > after_line
                and e.get('phase') == 'node_apply_prepared' and e['request']['target']['type'] == 'exports.text'
                and e['request'].get('finish') == 'execute'
                and workflow_key(e['request'].get('workflow_ref', {})) == workflow}
    data = path.read_bytes()
    digest = sha256(data).hexdigest()
    matches = []
    for line, event in events:
        op = event.get('operation_id')
        if event.get('phase') != 'node_checkpoint' or op not in requests:
            continue
        prepared_line, request = requests[op]
        if line <= prepared_line:
            continue
        result = event['result']
        export_node = result.get('node', {})
        execution = result.get('execution', {})
        if not (result.get('status') == 'SUCCEEDED' and result.get('cleanup_complete') is True
                and all(export_node.get(k) == owner[k] for k in OWNER_KEYS[:2])
                and execution.get('status') == 'completed' and execution.get('execution_id')):
            continue
        if saved_export is not None and (request['target'].get('kind') != 'existing'
                or request['target'].get('ref') != export_node or export_node.get('node_id') != saved_export
                or request.get('inputs') != [] or request.get('mappings') != [] or request.get('parameters') != {}):
            continue
        graphs = [e['target_state'] for n, e in events if prepared_line < n < line and e.get('operation_id') == op
                  and e.get('phase') == 'node_target_checkpoint' and e.get('internal_provenance') == 'node_target_v1'
                  and e.get('target_state', {}).get('completed') is True]
        if not graphs:
            continue
        def linked(graph):
            return (graph.get('complete') is True and graph.get('document_id') == owner['document_id']
                    and workflow_key(graph['workflow_ref']) == workflow
                    and any(edge.get('source') == owner['node_id'] and edge.get('output') == 0
                            and edge.get('target') == export_node.get('node_id') and edge.get('input') == 0
                            for edge in graph['links']))
        if not linked(graphs[-1]['final_graph']) or (saved_export is not None and not linked(graphs[-1]['baseline'])):
            continue
        for file in result.get('output', {}).get('file_artifacts', []):
            verification = file.get('verification_id')
            keys = ('artifact_id', 'destination', 'execution_id', 'verification_id')
            freshness = file.get('freshness_basis')
            if freshness != 'native_absence_check_and_completed_execution' and (
                    saved_export is not None or freshness != 'explicit_replace_and_completed_native_execution'):
                continue
            if not (all(file.get(k) for k in keys) and file['execution_id'] == execution['execution_id']
                    and file.get('sha256') == digest and file.get('bytes') == len(data)):
                continue
            binding = dict(session_id=event['session_id'], execution_id=file['execution_id'], destination=file['destination'],
                           **{key: export_node[key] for key in OWNER_KEYS})
            chain = [(n, e) for n, e in events if prepared_line < n < line and e.get('operation_id') == op]
            verified = [n for n, e in chain if e.get('phase') == 'export_file_bytes_verified'
                        and e.get('binding') == binding and e.get('result') == file]
            completed = [n for n, e in chain if e.get('phase') == 'export_file_read_completed'
                         and e.get('workflow_return_verified') is True and e.get('result') == file]
            for n, e in chain:
                download = e.get('outcome', {})
                output = download.get('output', {})
                if (e.get('phase') == 'export_file_download_completed' and e.get('id') == verification
                        and download.get('action_key') == 'artifact.download' and download.get('operation_id') == verification
                        and download.get('status') == 'SUCCEEDED' and download.get('cleanup_complete') is True
                        and output.get('download_completed') is True and output.get('artifact_id') == file['artifact_id']
                        and output.get('destination') == file['destination']
                        and all(output.get('output_binding', {}).get(k) == v for k, v in binding.items())
                        and any(n < v < c for v in verified for c in completed)):
                    matches.append(dict(line=line, download_line=n, operation_id=op, node=export_node,
                                        **{k: file[k] for k in (*keys, 'sha256')}))
    assert len(matches) == 1, 'DESKTOP_CSV_ACQUISITION_UNPROVED'
    return matches[0]


def verify(kind, session_export, journal, source, downloaded, cold_csv, node, cold_export, cold_journal):
    transport = runpy.run_path(str(ROOT / 'run-check-two-turn.py'))
    runner = runpy.run_path(str(ROOT / 'run-check.py'))
    export = runner['read'](session_export)
    session = export['info']['id']
    events, runtime, address = desktop_journal(journal, session)
    turns = transport['verified_turns']([m['info'] for m in export['messages']], session,
                                       'openai', 'gpt-6.1-terra', 'high')
    parts = [part for m in export['messages'] for part in m['parts']]
    assert transport['completed_turn'](turns, 2, parts), 'DESKTOP_TWO_COMPLETED_TURNS_REQUIRED'
    start = turns[0][0]['time']['created'] / 1000
    first_reply = turns[0][1][-1]['time']['completed'] / 1000
    boundary = turns[1][0]['time']['created'] / 1000
    end = turns[1][1][-1]['time']['completed'] / 1000
    assert start <= first_reply <= boundary <= end, 'DESKTOP_TURN_ORDER'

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
    workflow = workflow_key(next(e['request']['workflow_ref'] for _, e in requests
                                 if e['operation_id'] == read['operation_id']))
    assert all(workflow) and workflow[0] == owner['workflow_id'], 'DESKTOP_READ_WORKFLOW_UNPROVED'
    assert read['session_id'] == original['session_id'] and result['execution']['status'] == 'completed', 'DESKTOP_READ_SESSION_OR_EXECUTION'
    original_checkpoints = [(line, e) for line, e in events if source_line < line < read_lines[read['operation_id']] < read_line
                            and e.get('phase') == 'node_checkpoint' and e.get('operation_id') == source
                            and e['session_id'] == original['session_id'] and e['result'].get('status') == 'SUCCEEDED'
                            and all(e['result']['node'].get(key) == owner[key] for key in OWNER_KEYS)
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
                    all(context.get(key) == owner[key] for key in OWNER_KEYS)):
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

    warm = csv_acquisition(window, owner, downloaded, after_line=read_line, workflow=workflow)
    saves = [(n, e) for n, e in window if n > warm['line'] and e.get('phase') == 'completed'
             and e.get('action_key') in ('package.save_checkpoint', 'package.save_as')]
    saved = []
    for n, e in saves:
        outcome = e.get('outcome', {})
        path = outcome.get('output', {}).get('package_ref', {}).get('path')
        checkpoint = e.get('checkpoint', {})
        if not (isinstance(path, str) and path.startswith('/') and path.endswith('.lgp')
                and outcome.get('cleanup_complete') is True and runner['save_confirmed']({}, outcome, path)
                and checkpoint.get('path') == path and workflow_key(checkpoint.get('workflow_ref', {}))[1:] == workflow[1:]
                and any(c.get('document_id') == owner['document_id'] and workflow_key(c['workflow_ref']) == workflow
                        for c in checkpoint.get('continuations', []))):
            continue
        for state_line, state_event in window:
            state = state_event.get('state', {})
            if (state_line > n and state_event.get('phase') == 'saved_package_state_observed'
                    and state_event.get('operation_id') == e['operation_id'] and state.get('session_id') == runtime
                    and state.get('document_id') == owner['document_id'] and state.get('package_path') == path
                    and state.get('observation') == 'after_confirmed_save' and state.get('read_only') is True
                    and state.get('modified') is False and isinstance(state.get('account'), str)
                    and state['account'] not in ('', '[redacted]')):
                saved.append((n, path, state['account']))
    assert saved, 'DESKTOP_OWN_SAVE_UNPROVED'
    save_line, package, account = saved[-1]

    cold_chat = runner['read'](cold_export)
    cold_session = cold_chat['info']['id']
    assert cold_session != session and not downloaded.samefile(cold_csv), 'DESKTOP_COLD_ACQUISITION_REUSED'
    cold_events, cold_runtime, cold_address = desktop_journal(cold_journal, cold_session)
    assert cold_runtime != runtime, 'DESKTOP_COLD_RUNTIME_REUSED'
    assert cold_address == address, 'DESKTOP_COLD_CONNECTION_CHANGED'
    cold_turns = transport['verified_turns']([m['info'] for m in cold_chat['messages']], cold_session,
                                            'openai', 'gpt-6.1-terra', 'high')
    assert transport['completed_turn'](cold_turns, 1, [p for m in cold_chat['messages'] for p in m['parts']]), 'DESKTOP_COLD_TURN_UNPROVED'
    cold_user, cold_answers = cold_turns[0]
    cold_start = cold_user['time']['created'] / 1000
    cold_end = cold_answers[-1]['time']['completed'] / 1000
    assert end < cold_start <= cold_end, 'DESKTOP_COLD_TURN_ORDER'
    cold_events = [(n, e) for n, e in cold_events if cold_start <= at(e) <= cold_end]
    cold_runs = [(n, e) for n, e in cold_events if e.get('phase') == 'node_apply_prepared'
                 and e['request']['target']['type'] == target and e['request']['target'].get('kind') == 'existing'
                 and e['request']['finish'] == 'execute' and e['request']['target']['ref']['node_id'] == owner['node_id']
                 and e['request'].get('inputs') == [] and e['request'].get('mappings') == []
                 and e['request'].get('parameters') == {}]
    assert len(cold_runs) == 1, 'DESKTOP_COLD_EXECUTE_UNPROVED'
    cold_run_line, cold_run = cold_runs[0]
    cold_owner = cold_run['request']['target']['ref']
    cold_workflow = workflow_key(cold_run['request']['workflow_ref'])
    assert all(cold_workflow) and cold_workflow[0] == cold_owner['workflow_id'], 'DESKTOP_COLD_EXECUTE_UNPROVED'
    opened = [(n, e) for n, e in cold_events if n < cold_run_line and at(e) > end
              and e.get('event') == 'workspace_prepared' and workspace_matches(e['state'], cold_owner, cold_workflow)
              and e['state'].get('session_id') == cold_runtime and e['state'].get('loginom_account') == account
              and e['state']['document_id'] != owner['document_id'] and e['state'].get('created_draft') is False
              and e['state'].get('replayed') is False and e['state'].get('effect_possible') is True
              and e['state']['package_ref'].get('persisted') is True and e['state']['package_ref'].get('path') == package
              and any(s.get('condition') == 'open_package_dialog' and s.get('satisfied') is True for s in e['state']['trace'])]
    assert len(opened) == 1, 'DESKTOP_COLD_OPEN_UNPROVED'
    cold_reads = [(n, e['result']) for n, e in cold_events if n > cold_run_line and e.get('phase') == 'node_checkpoint'
                  and e.get('operation_id') == cold_run['operation_id'] and e['result'].get('status') == 'SUCCEEDED'
                  and all(e['result']['node'].get(k) == cold_owner[k] for k in OWNER_KEYS)
                  and e['result']['execution'].get('status') == 'completed']
    assert len(cold_reads) == 1, 'DESKTOP_COLD_EXECUTE_UNPROVED'
    cold_read_line, cold_read = cold_reads[0]
    cold = csv_acquisition(cold_events, cold_owner, cold_csv, after_line=cold_read_line,
                           workflow=cold_workflow, saved_export=warm['node']['node_id'])
    assert (cold['node']['node_id'] == warm['node']['node_id'] and cold['destination'] == warm['destination']
            and all(cold[key] != warm[key] for key in ('operation_id', 'execution_id', 'artifact_id', 'verification_id'))), 'DESKTOP_COLD_ACQUISITION_REUSED'
    lines.update(save=save_line, warm_download=warm['download_line'], cold_open=opened[0][0],
                 cold_execute=cold_read_line, cold_download=cold['download_line'])

    actual = []
    for receipt in (result, cold_read):
        output = receipt['output']
        assert output['execution_id'] == receipt['execution']['execution_id'] and all(
            p.get('fresh') is True for p in output['ports']), 'DESKTOP_PORT_EXECUTION_CHANGED'
        actual.append([dict(node=receipt['node'], type=target, output_port=p['port'], data=p) for p in output['ports']])
    subprocess.run([node, '--input-type=module', '-e', '''
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const { matchExpectedOutputs } = await import(pathToFileURL(process.argv[1]))
const {actual, expected} = JSON.parse(readFileSync(0, 'utf8'))
for (const ports of actual) matchExpectedOutputs(ports, expected)
''', str(ROOT / 'expected-outputs.mjs')], input=json.dumps(dict(actual=actual, expected=expected['outputs'])),
                   text=True, check=True, timeout=60)
    for path in (downloaded, cold_csv):
        assert runner['csv_delimiter'](path) == ';', 'DESKTOP_CSV_DELIMITER'
        runner['check_csv'](path, expected['outputs'][0], null_marker=expected['null_marker'])
    return dict(status='PASS', case=kind, lines=lines, sessionID=session, source_operation_id=source,
                read_operation_id=read['operation_id'], execution_id=execution, node=owner,
                warm=warm, cold=cold, package=package, cold_sessionID=cold_session,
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
    parser.add_argument('--cold-export', type=Path, required=True)
    parser.add_argument('--cold-journal', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(verify(args.case, args.export, args.journal, args.source_operation_id,
                            args.downloaded_csv, args.cold_csv, args.node, args.cold_export, args.cold_journal)))
