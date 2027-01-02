#!/usr/bin/env python3
"""Quiet, detached live acceptance runner. XML scenarios use their fixture oracles."""
import argparse
import copy
import csv
from datetime import datetime
from decimal import Decimal, InvalidOperation
import fcntl
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import socket
import subprocess
import sys
import time
from unicodedata import category
from urllib.parse import urlsplit
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / 'docs/testing/loginom-ai-agent'
SCENARIOS = {
    'C1': dict(model_timeout=2700),
    '5-REST': dict(model_timeout=2700),
}
TREE_STAGE1 = {
    'trees-joindatatree': ('trees.join', ['main.csv', 'attached.csv']),
    'trees-uniontree': ('trees.union', ['sources.json', 'left.csv', 'right.csv', 'third.csv', 'empty.csv', 'repeat.csv']),
    'trees-calculatortree': ('trees.calculator', ['items.csv', 'order.json']),
}
DW_SCENARIOS = ('imports-warehouse', 'exports-warehouse')
DW_SECRET_ENV = 'LOGINOM_DW_SECRET_STAND'
# Model under test. Default is the established shared-OAuth model; RUN_CHECK_AUTH
# points to an auth.json linked (never copied) into each profile for other providers.
MODEL = os.environ.get('RUN_CHECK_MODEL') or 'openai/gpt-6.1-sol'
VARIANT = os.environ.get('RUN_CHECK_VARIANT', 'medium' if MODEL == 'openai/gpt-6.1-sol' else '')
AUTH = Path(os.environ['RUN_CHECK_AUTH']).expanduser() if os.environ.get('RUN_CHECK_AUTH') else Path.home() / '.local/state/loginom-cli-oauth/shared-oauth-v1/auth.json'
D76_STATUS = 'PASS с ограничением платформы D76'
# Owner decisions 16.11 logreg-{partition,kfold}-csv-by-name: native warm/reopen order differs.
CSV_COLUMNS_BY_NAME_SCENARIOS = ('logreg-partition-sequential', 'logreg-partition-column', 'logreg-validation-kfold')
# LAB-1869: native Enrich autosync reorders RowID/Key on cold Execute.
COLD_COLUMNS_BY_NAME_SCENARIOS = ('enrich-data-left',)
D76_SCENARIOS = ('types300', 'date-time-formats', 'date-time-parts', 'date-time-parts-week', 'tree-to-table-typed')
D87 = {
    'upload_only': dict(attachment='path', generator=['--min-bytes', '67108864'], heavy=False, upload_only=True),
    'E1': dict(attachment='path', generator=['--min-bytes', '1000000000'], heavy=False),
    'E2': dict(attachment='file', generator=['--min-bytes', '1000000000'], heavy=False),
    'E3': dict(attachment='path', generator=['--boundary', '32'], heavy=True),
    'X1': dict(attachment='path', generator=['--format', 'xlsx', '--rows', '500000'], heavy=True,
               pending='ожидает LAB-413: XLSX-переключение'),
}


SUPPORTED_MODELS = {
    'openai/gpt-6.1-sol': ('gpt-6.1-sol', 'GPT-6.1 Sol', 'medium'),
    'openai/gpt-6.1-terra': ('gpt-6.1-terra', 'GPT-6.1 Terra', 'high'),
}


def model_profile_config(model, variant=''):
    spec = SUPPORTED_MODELS.get(model)
    if spec is None:
        raise ValueError(f'UNSUPPORTED_MODEL: {model}')
    model_key, label, default_variant = spec
    chosen = variant or default_variant
    return {
        'provider': {
            'openai': {
                'models': {
                    model_key: {
                        'name': label,
                        'reasoning': True,
                        'tool_call': True,
                        'limit': {'context': 400000, 'output': 128000},
                        'variants': {chosen: {'reasoningEffort': chosen}},
                    }
                }
            }
        }
    }


def validate_stand_url(url, expected_url=None):
    if not isinstance(url, str) or not url.strip():
        raise ValueError('LOGINOM_URL_INVALID')
    parsed = urlsplit(url)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('LOGINOM_URL_INVALID')
    needs_app_path = parsed.hostname != 'app.loginom.ai' and (
        parsed.hostname in ('127.0.0.1', 'localhost', '::1')
        or parsed.port is not None
        or expected_url is not None
        or parsed.hostname.endswith('.local')
    )
    if needs_app_path and not (parsed.path == '/app/' or parsed.path.startswith('/app/')):
        raise ValueError(f'LOGINOM_STAND_URL_PATH_REQUIRED: {url}')
    if expected_url is not None and url != expected_url:
        raise ValueError(f'LOGINOM_STAND_URL_MISMATCH: expected {expected_url}, got {url}')
    return url


def compute_build_sha256(build):
    build = Path(build)
    manifest = build / 'cli-manifest.json'
    manifest_bytes = manifest.read_bytes()
    digest = hashlib.sha256()
    digest.update(manifest_bytes)
    try:
        parsed = json.loads(manifest_bytes.decode('utf-8'))
    except (UnicodeError, ValueError):
        parsed = None
    if isinstance(parsed, dict) and isinstance(parsed.get('files'), list):
        root_real = build.resolve()
        for entry in parsed['files']:
            if not isinstance(entry, dict):
                raise ValueError('BUILD_MANIFEST_INVALID')
            rel = entry.get('path')
            expected_hex = entry.get('sha256')
            if (not isinstance(rel, str) or not rel or rel.startswith(('/', '\\'))
                    or '..' in re.split(r'[\\/]', rel)
                    or not isinstance(expected_hex, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_hex)):
                raise ValueError(f'BUILD_MANIFEST_INVALID: {rel!r}')
            target = build / rel
            if 'link' in entry and entry['link'] is not None:
                if not target.is_symlink() or os.readlink(target) != entry['link']:
                    raise ValueError(f'BUILD_MANIFEST_TAMPERED: {rel}')
            else:
                if not target.is_file() or target.is_symlink():
                    raise ValueError(f'BUILD_MANIFEST_TAMPERED: {rel}')
                if not target.resolve().is_relative_to(root_real):
                    raise ValueError(f'BUILD_MANIFEST_TAMPERED: {rel}')
                actual_hex = hashlib.sha256(target.read_bytes()).hexdigest()
                if actual_hex != expected_hex:
                    raise ValueError(f'BUILD_MANIFEST_TAMPERED: {rel}')
            digest.update(b'\0')
            digest.update(rel.encode('utf-8'))
            digest.update(b'\0')
            digest.update(expected_hex.encode('ascii'))
        return digest.hexdigest()
    for rel in ('bin/loginom-ai-agent-cli', 'resources/loginom/bin/node'):
        item = build / rel
        if item.is_file():
            digest.update(b'\0')
            digest.update(rel.encode('utf-8'))
            digest.update(b'\0')
            digest.update(item.read_bytes())
    return digest.hexdigest()


def should_skip_csv_export(spec, expected):
    return bool(spec.get('no_csv') or (isinstance(expected, dict) and expected.get('external_effects')))


def validate_isolated_firebird_target(db_spec, db_file, backup_file):
    if not all(isinstance(v, str) and v.strip() for v in (db_spec, db_file, backup_file)):
        raise RuntimeError('FIREBIRD_TARGET_NOT_ISOLATED')
    match = re.fullmatch(r'(?:127\.0\.0\.1|localhost)/(185[3-9][0-9]):(.+\.fdb)', db_spec.strip(), re.I)
    if not match:
        raise RuntimeError('FIREBIRD_TARGET_NOT_ISOLATED')
    spec_path = match.group(2)
    for raw_path in (spec_path, db_file, backup_file):
        if '..' in re.split(r'[\\/]', raw_path):
            raise RuntimeError('FIREBIRD_TARGET_NOT_ISOLATED')
    resolved_db = Path(db_file).resolve()
    if Path(spec_path).resolve() != resolved_db:
        raise RuntimeError('FIREBIRD_TARGET_NOT_ISOLATED')
    if not backup_file.strip().lower().endswith('.fbk') or Path(backup_file).resolve() == resolved_db:
        raise RuntimeError('FIREBIRD_TARGET_NOT_ISOLATED')
    return int(match.group(1)), str(resolved_db)


def verify_xml_export_bytes(payload, contract):
    from codecs import BOM_UTF8
    from xml.etree import ElementTree

    assert 0 < len(payload) <= 16 * 1024 * 1024 and payload.startswith(BOM_UTF8), 'XML_EXPORT_BOM'
    text = payload.decode('utf-8-sig')
    assert not re.search(r'<!DOCTYPE', text), 'XML_EXPORT_DTD_FORBIDDEN'
    declaration = re.match(r'<\?xml\s+[^?]*\?>', text)
    encoding = re.search(r"""\bencoding\s*=\s*['"]([^'"]+)['"]""", declaration[0]) if declaration else None
    assert not encoding or encoding[1].casefold() == 'utf-8', 'XML_EXPORT_ENCODING'
    check = subprocess.run(['xmllint', '--nonet', '--noout', '--schema', contract['schema'], '-'],
                           input=payload, capture_output=True, timeout=30)
    assert check.returncode == 0, 'XML_EXPORT_XSD_INVALID'
    root = ElementTree.fromstring(payload)
    settings = contract['settings']
    def qname(name):
        return f'{{{settings["namespace"]}}}{name}'
    rows = root.findall(qname('Row'))
    wanted = contract['file']['rows']
    assert root.tag == qname(settings['root']) and len(rows) == len(root) == len(wanted), 'XML_EXPORT_STRUCTURE'
    assert not rows or all(re.fullmatch(r'\r?\n[ \t]+', gap or '')
                           for gap in [root.text, *(row.tail for row in rows[:-1])]), 'XML_EXPORT_INDENT'
    nil = '{http://www.w3.org/2001/XMLSchema-instance}nil'
    for row, want in zip(rows, wanted):
        occurred = row.findtext(f'{qname("Timing")}/{qname("Value")}')
        amount = row.find(f'{qname("Details")}/{qname("Value")}')
        assert int(row.attrib['Id']) == want['@Id'] and row.get('Text') == want['@Text'], 'XML_EXPORT_ATTRIBUTES'
        assert (occurred == want['Timing/Value'] or
                re.fullmatch(re.escape(want['Timing/Value'].split('.')[0]) + r'(?:\.0+)?', occurred or '')
                and want['Timing/Value'].endswith('.000')), 'XML_EXPORT_DATETIME'
        if want['Details/Value'] is None:
            assert amount.get(nil) in ('true', '1') and not amount.text, 'XML_EXPORT_NULL'
        else:
            assert amount.get(nil) not in ('true', '1') and Decimal(amount.text) == Decimal(want['Details/Value']), 'XML_EXPORT_AMOUNT'
        assert row.find(f'{qname("Details")}/{qname("Date")}') is None, 'XML_EXPORT_UNMAPPED_DATE'

    # XSD and parsed cells do not distinguish literal quotes from escaped ones.
    attributes = re.findall(r"""\sText\s*=\s*(?:"([^"]*)"|'([^']*)')""", text)
    assert len(attributes) == sum(row['@Text'] is not None for row in wanted), 'XML_EXPORT_TEXT_ATTRIBUTES'
    assert all(not re.search(r"""[\t\r\n"']""", double or single) for double, single in attributes), 'XML_EXPORT_RAW_ESCAPES'
    return dict(bytes=len(payload), sha256=hashlib.sha256(payload).hexdigest())


def verify_generated_xml(data, schema_path, stage):
    from lxml import etree

    schema = etree.XMLSchema(etree.parse(schema_path))
    oracle = runpy.run_path(str(Path(schema_path).parents[1] / 'oracle.py'))
    parse = oracle['parsed_content']
    docs = stage['documents']
    mode = stage['mode']
    assert mode in ('by_group', 'single', 'per_row'), 'XML_GROUP_MODE'
    keys = [('XML', 'string'), ('ID', 'string')] if mode == 'by_group' else [('ID', 'integer'), ('XML', 'string')]
    assert [(c.get('name'), c.get('label'), c.get('type')) for c in data['schema']] == [
        (name, name, kind) for name, kind in keys], 'XML_GENERATION_SCHEMA'
    assert data.get('sample_complete') is True and data.get('row_count') == len(data['sample']) == len(docs), 'XML_DOCUMENT_COUNT'
    assert data.get('precision', {}).get('numbers_verified') is True, 'XML_ID_PRECISION'
    actual = []
    for row in data['sample']:
        assert len(row) == len(keys), 'XML_DOCUMENT_ROW_SHAPE'
        values = {}
        for (name, kind), cell in zip(keys, row):
            value = cell.get('value')
            assert cell.get('type') == kind and cell.get('is_null') is False, 'XML_DOCUMENT_CELL'
            if kind == 'integer':
                assert re.fullmatch(r'-?[0-9]+', str(value)), 'XML_ROW_ID'
                value = int(value)
            else:
                assert isinstance(value, str) and not cell.get('truncated'), 'XML_DOCUMENT_CELL'
            values[name] = value
        actual.append(values)
    ids = [row['ID'] for row in actual]
    if mode == 'by_group':
        expected = {doc['id']: doc['xml'] for doc in docs}
        assert len(ids) == len(set(ids)) and set(ids) == set(expected), 'XML_GROUP_IDS'
        expected_documents = [expected[id] for id in ids]
    else:
        if mode == 'per_row' and ids:
            base = ids[0]
            assert base in (0, 1) and ids == [doc['source_row'] - 1 + base for doc in docs], 'XML_ROW_IDS'
        expected_documents = [doc['xml'] for doc in docs]
    for row, expected_xml in zip(actual, expected_documents):
        try:
            matches = parse(row['XML'], schema) == parse(expected_xml, schema)
        except (ValueError, etree.LxmlError):
            matches = False
        assert matches, 'XML_DOCUMENT_CONTENT'


def verify_extracted_xml(ports, stage, native=None):
    assert native is not None, 'XML_EXTRACT_NATIVE_DIAGNOSTICS_UNCONFIRMED'
    assert len(ports) == 2, 'XML_EXTRACT_TWO_PORTS'
    assert [port.get('port') for port in ports] == [0, 1], 'XML_EXTRACT_PORT_ROLES'
    for port, schema, table in zip(ports, native['schemas'], stage['outputs'], strict=True):
        assert [(c.get('name'), c.get('label'), c.get('type')) for c in port['schema']] == [
            (c['name'], c['label'], c['type']) for c in schema], 'XML_EXTRACT_NATIVE_SCHEMA'
        assert (port.get('sample_complete') is True and port.get('precision', {}).get('numbers_verified') is True
                and port['row_count'] == len(port['sample']) == len(table['rows'])), 'XML_EXTRACT_COVERAGE'
        for row, expected in zip(port['sample'], table['rows'], strict=True):
            assert len(row) == len(schema) and all(c.get('is_null') is False for c in row), 'XML_EXTRACT_ROW'
            if port['port'] == 0:
                assert all(c.get('type') == spec['type'] and re.fullmatch(r'-?[0-9]+', str(c.get('value')))
                           and int(c['value']) == value
                           for c, spec, value in zip(row, schema, expected, strict=True)), 'XML_EXTRACT_DATASET'
            else:
                ids, code, description = row[:-2], row[-2], row[-1]
                category = expected[-1]
                assert all(c.get('type') == 'integer' and re.fullmatch(r'-?[0-9]+', str(c.get('value')))
                           and int(c['value']) == value for c, value in zip(ids, expected[:-1], strict=True)), 'XML_EXTRACT_ID'
                assert (code.get('type') == 'integer' and str(code.get('value')) == str(native['codes'][category])
                        and description.get('type') == 'string' and isinstance(description.get('value'), str)
                        and re.fullmatch(native['descriptions'][category], description['value'])), 'XML_EXTRACT_ERROR_DATA'


def xml_fixture(path):
    payload = path.read_bytes()
    return dict(bytes=len(payload), sha256=hashlib.sha256(payload).hexdigest())


def verify_xml_upload(history, destination, fixture):
    preparations = {event.get('operation_id'): event for event in history
                    if event.get('phase') == 'artifact_delivery_prepared' and event.get('destination') == destination}
    matches = []
    for event in history:
        if event.get('phase') != 'artifact_delivery_completed':
            continue
        prepared = preparations.get(event.get('operation_id'))
        delivered = event.get('result', {})
        if prepared and delivered.get('destination') == destination:
            assert (prepared.get('artifact_id') and delivered.get('upload_operation_id')
                    and delivered.get('verification_id') and delivered.get('status') == 'SUCCEEDED'
                    and all(delivered.get(k) is True for k in ('cleanup_complete', 'upload_completion_verified'))
                    and all(prepared.get(k) == delivered.get(k) == v for k, v in fixture.items())), 'XML_UPLOAD_LINEAGE'
            matches.append(dict(destination=destination, **fixture, artifact_id=prepared['artifact_id'],
                                upload_operation_id=delivered['upload_operation_id']))
    assert len(matches) == 1, 'XML_UPLOAD_LINEAGE'
    return matches[0]


def verify_xml_reference_did_not_save(reply, history):
    # connection.card v1 add_reference only adds a scenario node. Bind its
    # browser receipt to the private journal and keep separate Save actions
    # outside the admitted operation. This receipt schema has no save flag.
    output = reply['output']
    operation = reply.get('operation_id')
    assert (operation and reply.get('action_revision') == '1' and reply.get('phase') == 'verified'
            and 'package_saved' not in output), 'XML_XSD_REFERENCE_RECEIPT'
    records = [(i, event) for i, event in enumerate(history)
               if event.get('operation_id') == operation and event.get('action_key') == 'connection.card'
               and event.get('phase') in ('studio_op_admitted', 'studio_op_completed', 'receipt_recovered')]
    assert len(records) == 2, 'XML_XSD_REFERENCE_RECEIPT'
    (start, admitted), (end, completed) = records
    session = admitted.get('session_id')
    parameters = admitted.get('parameters', {})
    receipt_fields = ('action_key', 'action_revision', 'operation_id', 'phase', 'status', 'cleanup_complete', 'output')
    assert (session and completed.get('session_id') == session and admitted['phase'] == 'studio_op_admitted'
            and completed['phase'] in ('studio_op_completed', 'receipt_recovered')
            and admitted.get('action_revision') == completed.get('action_revision') == '1'
            and completed.get('parameters') == parameters
            and all(parameters.get(key) == output[key] for key in ('action', 'document_id', 'workflow_id'))
            and all(completed.get('outcome', {}).get(key) == reply[key] for key in receipt_fields)
            ), 'XML_XSD_REFERENCE_RECEIPT'
    assert not any(event.get('session_id') == session
                   and event.get('action_key') in ('package.save_checkpoint', 'package.save_as')
                   for event in history[start + 1:end]), 'XML_XSD_REFERENCE_SAVE'


def verify_xml_xsd(replies, history, node, fixture, *, target_type):
    def scoped(action):
        return [r for r in replies if r.get('action_key') == action and r.get('status') == 'SUCCEEDED'
                and r.get('cleanup_complete') is True
                and all(r['output'].get(k) == node[k] for k in ('document_id', 'workflow_id'))]

    def unsaved(action):
        return [r['output'] for r in scoped(action) if r['output'].get('package_saved') is False]

    links = [o['link'] for o in unsaved('connection.xsd.scenario') if o.get('action') == 'link_xsd'
             and o.get('link', {}).get('target_node_id') == node['node_id']]
    assert links and all(link == links[0] for link in links), 'XML_XSD_LINK'
    link = links[-1]
    target_port = {
        'imports.xml': 'Input_Connection-2',
        'exports.xml': 'Input_Connection-3',
        'integration.data_to_xml': 'Input_Connection-0',
        'integration.extract_xml': 'Input_Connection-0',
    }[target_type]
    assert (link.get('link_id') and link.get('source_port') == 'Output_Connection-0'
            and link.get('target_port') == target_port), 'XML_XSD_LINK_PORT'
    reference_fields = dict(action='add_reference', provider='xsd', node_id=link.get('source_node_id'),
                            port=link['source_port'])
    references = [r for r in scoped('connection.card')
                  if all(r['output'].get(key) == value for key, value in reference_fields.items())]
    connection_ids = {r['output']['connection_id'] for r in references}
    assert len(connection_ids) == 1, 'XML_XSD_REFERENCE'
    for reference in references:
        verify_xml_reference_did_not_save(reference, history)
    connection_id = next(iter(connection_ids))
    cards = [o['settings']['files'] for o in unsaved('connection.xsd') if o.get('connection_id') == connection_id
             and isinstance(o.get('settings', {}).get('files'), list)]
    assert cards and len(cards[-1]) == 1, 'XML_XSD_CARD_FILES'
    return dict(connection_id=connection_id, link=link, file=verify_xml_upload(history, cards[-1][0], fixture))


def xml_phase_ports(replies, node, execution_id, indices):
    found = {}
    for reply in replies:
        if (reply.get('node') != node or reply.get('status') != 'SUCCEEDED'
                or reply.get('execution', {}).get('status') != 'completed'
                or reply['execution'].get('execution_id') != execution_id):
            continue
        for port in reply.get('output', {}).get('ports', []):
            index = port.get('port')
            if index not in indices or port.get('sample_complete') is not True:
                continue
            assert (reply.get('cleanup_complete') is True and port_path(reply, port)
                    and port.get('port_guid') and port.get('fresh') is True
                    and port.get('execution_id') == execution_id
                    and port.get('row_count') == len(port.get('sample', []))), 'XML_PORT_OWNERSHIP'
            if index in found:
                fields = ('port_guid', 'schema', 'row_count', 'sample')
                assert all(port.get(key) == found[index].get(key) for key in fields), 'XML_PORT_READ_CHANGED'
            found[index] = port
    assert (set(found) == set(indices) and
            len({p['port_guid'] for p in found.values()}) == len(indices)), 'XML_PHASE_PORTS'
    return [found[i] for i in indices]


def xml_native_processes(events, node):
    seen = {}
    for event in events:
        inventory = event.get('outcome', {}).get('output', {}).get('node_processes', {})
        context = inventory.get('node_context', {})
        if not (all(inventory.get(key) is True for key in ('verified', 'show_completed', 'inventory_complete'))
                and context.get('verified') is True and all(context.get(key) == value for key, value in node.items())):
            continue
        root = inventory.get('root_id')
        assert root, 'XML_PROCESS_ROOT_MISSING'
        for process in inventory['processes']:
            owner = process.get('owner', {})
            if (owner.get('verified') is not True or owner.get('node_id') != node['node_id']
                    or owner.get('source') != 'native_process_model_identity'):
                continue
            assert process.get('process_id') and process.get('record_id'), 'XML_PROCESS_ID_MISSING'
            key = (root, process['process_id'], process['record_id'])
            seen[key] = process
    return seen


def xml_execution_receipt(events, operation_id, execution_id):
    proofs = [receipt['value'] for event in events
              if event.get('operation_id') == operation_id and event.get('phase') == 'node_phase_completed'
              and (receipt := event.get('receipt', {})).get('phase') == 'execute'
              and receipt.get('status') == 'verified' and receipt.get('receipt_id')
              and receipt.get('value', {}).get('execution_id') == execution_id]
    assert (len(proofs) == 1 and proofs[0].get('status') == 'completed'
            and all(proofs[0].get(k) is True for k in ('verified', 'cleanup_complete', 'owner_verified'))), 'XML_EXECUTION_PHASE'
    return proofs[0]


def verify_xml_export_execution(replies, history, destination, facts, *, later_replies=()):
    matching = {}
    run_prefix = destination.rsplit('/', 2)[0] + '/'
    for index, receipt in enumerate([*replies, *later_replies]):
        execution = receipt.get('execution', {})
        output = receipt.get('output', {})
        files = output.get('file_artifacts', [])
        assert not any(isinstance(path, str) and path.startswith(run_prefix) and path != destination
                       for path in (f.get('destination') for f in files)), 'XML_EXPORT_UNEXPECTED_WRITE'
        if not any(f.get('destination') == destination for f in files):
            continue
        node = {key: receipt.get('node', {}).get(key) for key in ('document_id', 'workflow_id', 'node_id')}
        execution_id = execution.get('execution_id')
        assert (receipt.get('status') == 'SUCCEEDED' and receipt.get('cleanup_complete') is True
                and all(node.values()) and execution.get('status') == 'completed' and execution_id
                and receipt.get('operation_id') and len(files) == 1), 'XML_EXPORT_EXECUTION_RECEIPT'
        file = files[0]
        assert (file.get('execution_id') == execution_id and file.get('artifact_id') and file.get('verification_id')
                and file.get('freshness_basis') == 'native_absence_check_and_completed_execution'
                and all(file.get(key) == value for key, value in facts.items())), 'XML_EXPORT_FILE_RECEIPT'
        identity = (tuple(node.values()), execution_id, receipt['operation_id'],
                    file['artifact_id'], file['verification_id'])
        assert index < len(replies) or identity in matching, 'XML_EXPORT_WRITE_AFTER_SAVE'
        matching[identity] = (node, execution_id, receipt['operation_id'])
    assert len(matching) == 1, 'XML_EXPORT_EXECUTION_RECEIPT'
    node, execution_id, operation_id = next(iter(matching.values()))
    execution = xml_execution_receipt(history, operation_id, execution_id)
    native = xml_native_processes(history, node)
    assert len(native) == 1, 'XML_EXPORT_NATIVE_EXECUTION'
    (root, pid, record), process = next(iter(native.items()))
    assert (process.get('state') == 'completed' and process.get('error') is False
            and execution_id == f"{node['document_id']}:{root}:{pid.split('.')[0]}"
            and execution.get('process_record_id') == record), 'XML_EXPORT_NATIVE_EXECUTION'
    return node


def verify_xml_stage_source(history, operation, node, target, fixture):
    before = next(i for i, e in enumerate(history) if e.get('operation_id') == operation
                  and e.get('phase') == 'node_phase_completed' and e.get('receipt', {}).get('phase') == 'execute')
    earlier = history[:before]
    if target == 'imports.xml':
        source_operation = operation
        source_node = node
    else:
        graphs = [e['target_state']['final_graph'] for e in earlier if e.get('operation_id') == operation
                  and e.get('phase') == 'node_target_checkpoint' and e.get('target_state', {}).get('completed') is True]
        assert graphs and graphs[-1].get('complete') is True, 'XML_STAGE_GRAPH_MISSING'
        graph = graphs[-1]
        links = [l for l in graph['links'] if l['target'] == node['node_id']]
        assert len(links) == 1 and links[0]['input'] == links[0]['output'] == 0, 'XML_STAGE_DATA_LINK'
        sources = [n['ref'] for n in graph['nodes'] if n['ref']['node_id'] == links[0]['source'] and n['type'] == 'imports.text']
        assert len(sources) == 1, 'XML_STAGE_SOURCE_NODE'
        source_node = sources[0]
        targeted = [e['operation_id'] for e in earlier if e.get('phase') == 'node_phase_completed'
                    and (r := e.get('receipt', {})).get('phase') == 'target'
                    and r.get('status') == 'verified' and r.get('value', {}).get('node') == source_node]
        verified_sources = {e['operation_id'] for e in earlier if e.get('phase') == 'node_phase_completed'
                            and (r := e.get('receipt', {})).get('phase') == 'source'
                            and r.get('status') == 'verified' and r.get('value', {}).get('source', {}).get('destination')}
        source_operation = next((op for op in reversed(targeted) if op in verified_sources), None)
    profiles = [r['value']['source'] for e in earlier if e.get('operation_id') == source_operation
                and e.get('phase') == 'node_phase_completed' and (r := e.get('receipt', {})).get('phase') == 'source'
                and r.get('status') == 'verified' and r.get('value', {}).get('source', {}).get('destination')]
    assert len(profiles) == 1 and all(profiles[0].get(k) == v for k, v in fixture.items()), 'XML_STAGE_SOURCE'
    upload = verify_xml_upload(earlier, profiles[0]['destination'], fixture)
    assert all(upload[k] == profiles[0].get(k) for k in ('artifact_id', 'upload_operation_id')), 'XML_STAGE_SOURCE_RECEIPTS'
    return source_node, upload


def verify_xml_table_stages(expected, replies, history, fixture_dir):
    plan = expected['xml_table']
    target = plan['target']
    applies = {event.get('operation_id'): event['request'] for event in history
               if event.get('phase') == 'node_apply_prepared' and event.get('request', {}).get('target', {}).get('type') == target}
    stages = {}
    for reply in replies:
        operation = reply.get('operation_id')
        request = applies.get(operation)
        if not request or request.get('finish') != 'execute' or request.get('parameters', {}).get('execution_policy') == 'existing':
            continue
        execution = reply.get('execution', {})
        if reply.get('status') == 'SUCCEEDED' and execution.get('status') == 'completed':
            stages.setdefault(execution.get('execution_id'), reply)
    assert len(stages) == len(plan['stages']) and all(stages), 'XML_STAGE_COUNT'
    node = next(iter(stages.values())).get('node')
    assert node and all(node.get(k) for k in ('node_id', 'document_id', 'workflow_id')), 'XML_NODE_IDENTITY'
    native = xml_native_processes(history, node)
    assert len(native) == len(stages), 'XML_HIDDEN_EXECUTIONS'
    for (execution_id, reply), stage in zip(stages.items(), plan['stages']):
        assert node == reply.get('node'), 'XML_NODE_RECREATED'
        proof = xml_execution_receipt(history, reply['operation_id'], execution_id)
        owned = [p for (root, pid, record), p in native.items()
                 if record == proof.get('process_record_id')
                 and execution_id == f"{node['document_id']}:{root}:{pid.split('.')[0]}"]
        assert len(owned) == 1 and owned[0].get('state') == 'completed' and owned[0].get('error') is False, 'XML_EXECUTION_OWNER'
        ports = xml_phase_ports(replies, node, execution_id, [o['output_port'] for o in expected['outputs']])
        source, stage['input'] = verify_xml_stage_source(history, reply['operation_id'], node, target,
                                                        xml_fixture(fixture_dir / stage['source']))
        assert plan.setdefault('source_node_id', source['node_id']) == source['node_id'], 'XML_STAGE_SOURCE_RECREATED'
        if target == 'integration.data_to_xml':
            verify_generated_xml(ports[0], plan['schema'], stage)
        elif target == 'integration.extract_xml':
            verify_extracted_xml(ports, stage, plan.get('native_diagnostics'))
    plan['owner'] = node
    return ports


def xml_export_snapshot(archive, directory, contract):
    from stat import S_IFLNK, S_IFMT

    output = Path(directory)
    parent_prefix = output.parent.name + '/'
    output_prefix = parent_prefix + output.name + '/'
    target = output_prefix + contract['file']['destination']
    with ZipFile(archive) as zipped:
        entries = zipped.infolist()
        assert {e.filename for e in entries} == {parent_prefix, output_prefix, target} and len(entries) == 3, 'XML_EXPORT_DIRECTORY_DIFF'
        assert (zipped.getinfo(parent_prefix).is_dir() and zipped.getinfo(output_prefix).is_dir() and
                all(S_IFMT(e.external_attr >> 16) != S_IFLNK for e in entries)), 'XML_EXPORT_DIRECTORY_TYPE'
        entry = zipped.getinfo(target)
        assert 0 < entry.file_size <= 16 * 1024 * 1024, 'XML_EXPORT_FILE_SIZE'
        return verify_xml_export_bytes(zipped.read(entry), contract)


def load_pre_external_effects(spec, package):
    source = spec.get('source')
    if not source:
        return None
    data = expected_for(spec, package)
    return data.get('external_effects') if isinstance(data, dict) and isinstance(data.get('external_effects'), dict) else None


def count_model_node_executions(stage_folder, target_node_type):
    log_path = Path(stage_folder) / 'model.stdout'
    if not log_path.is_file():
        return 0
    requests = {}
    completed_ids = set()
    tracked_tools = {'loginom_dock_node_apply', 'loginom_dock_node_wait', 'loginom_dock_node_status', 'loginom_dock_node_resume', 'loginom_dock_action_run', 'loginom_dock_operation_inspect'}
    for idx, line in enumerate(log_path.read_text(encoding='utf-8').splitlines(), 1):
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get('type') != 'tool_use':
            continue
        part = event.get('part') or {}
        tool = part.get('tool')
        if tool not in tracked_tools:
            continue
        state = part.get('state') or {}
        inp = state.get('input') if isinstance(state.get('input'), dict) else {}
        raw = state.get('output') or state.get('error') or ''
        try:
            reply = json.JSONDecoder().raw_decode(raw)[0] if isinstance(raw, str) and raw else None
        except (ValueError, TypeError):
            reply = None
        if not isinstance(reply, dict):
            continue
        if tool == 'loginom_dock_action_run':
            if inp.get('action_key') != 'operation.inspect' and reply.get('action_key') != 'operation.inspect':
                continue
            reply = (reply.get('output') or {}).get('outcome')
            if not isinstance(reply, dict):
                continue
        elif tool == 'loginom_dock_operation_inspect':
            reply = (reply.get('output') or {}).get('outcome')
            if not isinstance(reply, dict):
                continue
        inp_op_id = inp.get('operation_id') if isinstance(inp.get('operation_id'), str) and inp.get('operation_id') else None
        reply_op_id = reply.get('operation_id') if isinstance(reply.get('operation_id'), str) and reply.get('operation_id') else None
        err_code = (reply.get('error') or {}).get('code') if isinstance(reply.get('error'), dict) else None
        is_rejected = (
            (reply.get('status') == 'NOT_APPLIED' and reply.get('effect_possible') is False)
            or reply.get('phase') == 'request_rejected'
            or err_code == 'REQUEST_REJECTED'
            or (tool == 'loginom_dock_node_apply' and inp_op_id and reply_op_id and inp_op_id != reply_op_id)
        )
        if is_rejected:
            continue
        op_id = reply_op_id or inp_op_id
        if tool == 'loginom_dock_node_apply' and op_id and op_id not in requests:
            requests[op_id] = inp
        req = requests.get(op_id, inp) if op_id else inp
        if (req.get('target') or {}).get('type') != target_node_type:
            continue
        if reply.get('state') == 'running':
            continue
        if reply.get('status') == 'NOT_APPLIED' and reply.get('effect_possible') is False:
            continue
        if reply.get('status') != 'SUCCEEDED':
            if reply.get('effect_possible') is True:
                raise RuntimeError('EXTERNAL_WRITE_AMBIGUOUS_FAILURE')
            continue
        execution = reply.get('execution') if isinstance(reply.get('execution'), dict) else (reply.get('output') or {}).get('execution')
        if isinstance(execution, dict) and execution.get('status') == 'completed':
            completed_ids.add(execution.get('execution_id') or op_id or f'line-{idx}')
    return len(completed_ids)


def parse_write_count_snapshot(snapshot):
    if not isinstance(snapshot, dict) or len(snapshot) != 1:
        raise RuntimeError('EXTERNAL_AUDIT_INVALID: invalid write_count_query output')
    raw_value = next(iter(snapshot.values()))
    if not isinstance(raw_value, str) or not re.fullmatch(r'[0-9]+', raw_value.strip()):
        raise RuntimeError('EXTERNAL_AUDIT_INVALID: invalid write_count_query output')
    return int(raw_value.strip())


def secret_variants(secrets):
    variants = []
    for secret in secrets:
        if not isinstance(secret, str) or not secret:
            continue
        for item in (secret, json.dumps(secret, ensure_ascii=True)[1:-1], json.dumps(secret, ensure_ascii=False)[1:-1]):
            if item and item not in variants:
                variants.append(item)
    return variants


def check_text_secrets(text, secrets):
    variants = secret_variants(secrets)
    if not variants:
        return
    for variant in variants:
        if variant in text:
            raise RuntimeError('SECRET_IN_RESULT')


def check_result_secrets(payload, secrets):
    variants = secret_variants(secrets)
    if not variants:
        return
    check_text_secrets(json.dumps(payload, ensure_ascii=False), variants)


def redact_secrets(text, secrets):
    result = str(text)
    for variant in secret_variants(secrets):
        result = result.replace(variant, '[REDACTED]')
    return result


def redact_value(obj, secrets):
    if isinstance(obj, str):
        return redact_secrets(obj, secrets)
    if isinstance(obj, list):
        return [redact_value(item, secrets) for item in obj]
    if isinstance(obj, dict):
        return {redact_secrets(k, secrets) if isinstance(k, str) else k: redact_value(v, secrets) for k, v in obj.items()}
    return obj


def pair_login(config, source, expected_url=None):
    directory = config.get('package_directory') or config.get('personal_folder')
    login = config.get('loginom', config)
    if not isinstance(directory, str) or not directory.startswith('/') or not isinstance(login, dict) or not login.get('username'):
        raise ValueError(f'{source}: expected loginom.username and package_directory or personal_folder; keys: ' + ', '.join(sorted(config)))
    if login.get('url') or expected_url is not None:
        validate_stand_url(login.get('url', ''), expected_url=expected_url)
    external_secrets = []
    dw_password = config.get('dw_password')
    if isinstance(dw_password, str) and dw_password.strip():
        external_secrets.append(dw_password)
    if isinstance(config.get('external_secrets'), list):
        external_secrets.extend(s for s in config['external_secrets'] if isinstance(s, str) and s)
    external_audit = config.get('external_audit')
    if external_audit is not None:
        if not isinstance(external_audit, dict):
            raise ValueError(f'{source}: external_audit must be an object')
        if isinstance(external_audit.get('password'), str) and external_audit['password']:
            external_secrets.append(external_audit['password'])
    result = dict(login, package_directory=directory)
    if isinstance(dw_password, str) and dw_password.strip():
        result['dw_password'] = dw_password
    else:
        result.pop('dw_password', None)
    dw_options = ('dw_connection_string', 'dw_user', 'dw_character_set')
    for field in dw_options:
        if field in config:
            result[field] = config[field]
        if field not in result:
            continue
        value = result[field]
        if (not isinstance(value, str) or any(category(ch) in ('Cc', 'Cf', 'Cs', 'Zl', 'Zp') for ch in value)
                or (field == 'dw_character_set' and not value.strip())):
            raise ValueError(f'{source}: invalid {field}')
    if 'dw_password' in result or any(field in result for field in dw_options):
        result.setdefault('dw_character_set', 'UTF8')
    if re.search(r'password\s*=|[^\s/:@]+:[^\s/@]+@', result.get('dw_connection_string', ''), re.IGNORECASE):
        raise ValueError(f'{source}: dw_connection_string must not contain credentials')
    if external_audit is not None:
        result['external_audit'] = dict(external_audit)
    if external_secrets:
        result['external_secrets'] = list(dict.fromkeys(external_secrets))
    return result


def require_dw_connection(login):
    # macOS MDM policy loads independently of the isolated managed config directory.
    if sys.platform != 'linux':
        raise ValueError('DW_LINUX_ONLY_REQUIRED: warehouse secret isolation requires Linux')
    missing = [field for field in ('dw_connection_string', 'dw_user', 'dw_password')
               if not isinstance(login.get(field), str) or not login[field].strip() or '\0' in login[field]]
    if missing:
        raise ValueError('DW_CONNECTION_CONFIG_REQUIRED: ' + ', '.join(missing))


def scenario_names(value, case_root=None):
    names = [case for name in value.split(',') for case in (['E1', 'E2'] if name == 'D87' and not case_root else [name])]
    if len(names) != len(set(names)): raise ValueError('Duplicate scenario')
    for name in names:
        if not case_root and D87.get(name, {}).get('pending'): raise ValueError(D87[name]['pending'])
    return names


def read(path):
    return json.loads(Path(path).read_text())


def write(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(path)


def daemon_pid():
    return json.loads(subprocess.check_output(['multica', 'daemon', 'status', '--output', 'json']))['pid']


def git(*args, cwd=REPO):
    return subprocess.check_output(['git', *args], cwd=cwd, text=True).strip()


def restore_source_modes(source):
    # Bun marks workspace bin targets executable. Repair modes only; Git must
    # still reject edited, staged, deleted and untracked source contents.
    for entry in git('ls-files', '--stage', '-z', cwd=source).split('\0'):
        if not entry: continue
        info, name = entry.split('\t', 1)
        mode, _, stage = info.split()
        path = source / name
        if mode in ['100644', '100755'] and stage == '0' and path.is_file() and not path.is_symlink():
            os.chmod(path, int(mode, 8) & 0o777)


DATAMINING_INPUTS = {
    'clope': ['transactions.csv'],
    'emclust': ['points.csv', 'holdout.csv', 'replace.csv'],
    'sonn': ['points.csv', 'holdout.csv', 'replace.csv'],
    'neuralnetclass': ['binary/train.csv', 'binary/holdout.csv', 'binary/replace.csv'],
    'neuralnetreg': ['train.csv', 'holdout.csv', 'replace.csv'],
}
DATAMINING_TYPES = {
    'clope': 'datamining.clope',
    'emclust': 'datamining.em_clust',
    'sonn': 'datamining.sonn',
    'neuralnetclass': 'datamining.neural_net_class',
    'neuralnetreg': 'datamining.neural_net_reg',
}


def scenario(name, case_root=None, *, cases=None):
    xml_inputs = {
        'imports-xml': ['orders.xml', 'schema.xsd'],
        'exports-xml': ['xml-source.csv', 'schema.xsd'],
        'integration-datatoxml': ['orders.csv', 'orders-replaced.csv', 'order.xsd'],
        'integration-extractxml': ['documents.csv', 'corrected.csv', 'order.xsd'],
    }
    if name in xml_inputs and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes' / name / 'acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=xml_inputs[name], no_csv=True, xml_case=name,
                    oracle=src / 'oracle.py')
    if re.fullmatch(r'read-(?:no-rerun|wait-running)(?:-[123])?', name) and not case_root:
        kind = 'read-wait-running' if name.startswith('read-wait') else 'read-no-rerun'
        src = REPO / 'scripts/node-acceptance/scenarios' / kind
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    two_turn=kind, input_files=['rows.csv'], oracle=REPO / 'scripts/node-acceptance/read-output-oracle.py')
    if name in ['loop-for-offline', 'loop-for-rest'] and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/control-loop/acceptance'
        suffix = name.removeprefix('loop-')
        return dict(source=src, prompt=src / ('task-' + suffix + '.md'), data=src, base=None,
                    input_files=[], expected_name='expected-' + suffix + '.json', loop_for=True, oracle=src / 'oracle.py')
    if name in ['loop-pages-offline', 'loop-pages-rest'] and not cases and not case_root:
        node = REPO / 'docs/node-development/nodes/control-loop'
        offline = name == 'loop-pages-offline'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / ('task-offline.md' if offline else 'task.md'),
                    data=node / 'fixtures', base=None, input_files=['pages.csv'],
                    expected_name='expected-offline.json' if offline else 'expected.json', oracle=node / 'acceptance/oracle.py')
    if name == 'supernode-vars' and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/control-supernode/acceptance/variables'
        return dict(source=src, prompt=src / 'task.md', data=src, base=None, input_files=[], supernode=True, oracle=src / 'oracle.py')
    if name == 'supernode-calc' and not cases and not case_root:
        node = REPO / 'docs/node-development/nodes/control-supernode'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance/task.md', data=node / 'fixtures',
                    base=None, input_files=['input.csv', 'replacement.csv'], export_count=2,
                    supernode=True, initial_table='expected-initial.json')
    if name in ['bindings-grouping-sort', 'bindings-sorting-locale']:
        node = 'grouping' if name == 'bindings-grouping-sort' else 'sorting'
        src = REPO / 'docs/node-development/variables/bindings/acceptance/cycle3'
        return dict(source=src, prompt=src / ('task-' + node + '.md'),
                    data=REPO / ('docs/node-development/nodes/' + node + '/fixtures'), base=None,
                    input_files=['modes.csv'], export_count=3, boolean_binding=node,
                    binding_initial=node + '/expected-initial.json', expected_name=node + '/expected.json', oracle=src / 'oracle.py')

    if name in ['duplicates-typed', 'duplicates-empty', 'duplicates-singleton']:
        root = REPO / 'docs/node-development/nodes/duplicates'
        kind = 'keys' if name == 'duplicates-typed' else name.removeprefix('duplicates-')
        return dict(source=root / 'acceptance', prompt=root / 'acceptance' / ('task-typed-keys.md' if kind == 'keys' else 'task-' + kind + '.md'),
                    data=root / 'fixtures', input_files=['typed-' + kind + '.csv'], base=None, oracle=root / 'acceptance/modes/oracle.py',
                    expected_name='modes/expected.json' if kind == 'keys' else 'modes/expected-' + kind + '.json')
    if name == 'import-bindings':
        src = REPO / 'docs/node-development/variables/bindings'
        return dict(source=src / 'acceptance', prompt=src / 'acceptance/task-import.md', data=src / 'fixtures', base=None,
                    input_files=['import-a.csv', 'import-b.csv'], export_count=3, import_initial='import/expected-initial.json',
                    expected_name='import/expected.json', oracle=src / 'acceptance/oracle.py',
                    import_binding=('imports.text', '/settings/source/source_path', 'CsvPath'))
    if name == 'excel-import-binding':
        src = REPO / 'docs/node-development/nodes/imports-excel/acceptance'
        return dict(source=src, prompt=src / name / 'task.md', data=src / name / 'data', base=None,
                    input_files=['sales-a.xlsx', 'sales-b.xlsx'], export_count=3, import_initial=name + '/expected-initial.json',
                    expected_name=name + '/expected.json', oracle=src / name / 'oracle.py',
                    import_binding=('imports.excel', '/excel/source_path', 'ExcelPath'))
    if name == 'filter-bindings':
        src = REPO / 'docs/node-development/variables/bindings'
        return dict(source=src / 'acceptance', prompt=src / 'acceptance/task-filter.md', data=src / 'fixtures', base=None,
                    input_files=['filter.csv'], export_count=6, filter_initial='filter/expected-initial.json',
                    expected_name='filter/expected.json', oracle=src / 'acceptance/oracle.py')
    if name in ['row-filter-typed', 'row-filter-null']:
        node = REPO / 'docs/node-development/nodes/row-filter'
        typed = name == 'row-filter-typed'
        return dict(source=node / 'acceptance/typed', prompt=node / ('acceptance/typed/task-variable-typed.md' if typed else 'acceptance/typed/task-variable-null.md'),
                    data=node / 'fixtures/typed', base=None, input_files=['rows.csv'], export_count=4 if typed else 2,
                    expected_name='expected-typed-final.json' if typed else 'expected-null.json',
                    filter_initial='expected-typed-initial.json' if typed else None,
                    oracle=node / 'acceptance/typed/oracle.py', filter_variable_case='typed' if typed else 'null')
    if name == 'row-filter-top-n':
        node = REPO / 'docs/node-development/nodes/row-filter'
        return dict(source=node / 'acceptance/typed', prompt=node / 'acceptance/typed/task-top-n.md',
                    data=node / 'fixtures/typed', base=None, input_files=['rows.csv'], export_count=4,
                    expected_name='expected-top-final.json', filter_initial='expected-top-initial.json',
                    oracle=node / 'acceptance/typed/oracle.py', filter_top_n=True)
    if name == 'graph-large-execute':
        src = REPO / 'docs/node-development/nodes/grouping/acceptance/graph-large-execute'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    source_package=src / 'source.lgp', input_files=['customers.csv'], expected_name='expected.json')
    if name in ['row-filter-variables', 'row-filter-list', 'row-filter-scalar', 'row-filter-empty', 'row-filter-none']:
        variant = {'row-filter-variables': 'mixed', 'row-filter-list': 'list', 'row-filter-scalar': 'scalar', 'row-filter-empty': 'empty', 'row-filter-none': 'none'}[name]
        node = REPO / 'docs/node-development/nodes/row-filter'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / ('task-variable-' + variant + '.md'),
                    data=node / 'fixtures', base=None,
                    input_files=['variables-empty.csv' if variant == 'empty' else 'variables.csv'],
                    export_count=2 if variant == 'empty' else 4,
                    expected_name='expected.json' if variant == 'mixed' else 'expected-mixed-none.json' if variant == 'none' else 'expected-' + variant + ('-final.json' if variant != 'empty' else '.json'),
                    filter_initial=None if variant == 'empty' else 'expected-' + ('mixed' if variant == 'none' else variant) + '-initial.json')
    if name == 'row-filter-value-list':
        node = REPO / 'docs/node-development/nodes/row-filter'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance/task-value-list.md', data=node / 'fixtures/v040',
                    input_files=['rows.csv'], oracle=node / 'acceptance/oracle-v040.py', expected_name='expected-v040.json', base=None)
    if name in ['enrich-data-left', 'enrich-data-composite']:
        src = REPO / 'docs/node-development/nodes/transform-enrichdata/acceptance'
        composite = name == 'enrich-data-composite'
        return dict(source=src, prompt=src / ('composite/task.md' if composite else 'task.md'),
                    data=src / ('composite/data' if composite else 'data'), base=None,
                    expected_name='composite/expected.json' if composite else 'expected.json',
                    input_files=['composite-main.csv', 'composite-ref.csv'] if composite else
                    ['main.csv', 'ref-b.csv', 'ref-c.csv', 'ref-b-duplicates.csv'])
    if name in ['enrich-three-lookups', 'enrich-four-lookups']:
        node = REPO / 'docs/node-development/nodes/transform-enrichdata'
        four = name == 'enrich-four-lookups'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / ('task-four-lookups.md' if four else 'task-three-lookups.md'),
                    data=node / 'fixtures/extended', base=None,
                    expected_name='extended/expected-four.json' if four else 'extended/expected.json',
                    input_files=['main.csv', 'ref-a.csv', 'ref-b.csv', 'ref-c.csv'] + (['ref-d.csv'] if four else []))
    if name == 'variables-rows':
        src = REPO / 'docs/node-development/nodes/variables-vartodata/acceptance'
        return dict(source=src, prompt=src / 'task-rows.md', data=src / 'data', base=None,
                    source_package=src.parent / 'fixtures/source.lgp', input_files=[], expected_name='expected-rows.json')
    if name == 'variables-columns':
        src = REPO / 'docs/node-development/nodes/variables-vartodata/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    source_package=src.parent / 'fixtures/source.lgp', input_files=[], expected_name='expected.json')
    if name == 'variables-totable-switch':
        node = REPO / 'docs/node-development/nodes/variables-vartodata'
        src = node / 'acceptance'
        return dict(source=src, prompt=src / 'task-switch-run.md', data=node / 'fixtures', base=None, input_files=['modes.json'],
                    expected_name='modes/expected-run.json', variable_only=True, variable_audit='variables-totable-switch',
                    variable_initial='modes/expected-phases.json', variable_read_path='port',
                    oracle=REPO / 'scripts/node-acceptance/variables-totable-switch.mjs')
    if name == 'quality-types':
        node = REPO / 'docs/node-development/nodes/research-quality'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance/task-types.md', data=node / 'fixtures', base=None,
                    input_files=['types.csv'], export_count=5, expected_name='expected-types.json',
                    oracle=node / 'acceptance/oracle-types.py')
    if name in ['quality-default', 'quality-spikes']:
        src = REPO / 'docs/node-development/nodes/research-quality/acceptance'
        case = src / 'probe' if name == 'quality-spikes' else src
        prefix = 'probe/' if name == 'quality-spikes' else ''
        return dict(source=src, prompt=case / 'task.md', data=case / 'data', base=None,
                    export_count=5, expected_name=prefix + 'expected-update.json',
                    quality_initial_name=prefix + 'expected.json')
    if name == 'lgd-import-empty-variant':
        node = REPO / 'docs/node-development/nodes/imports-lgd'
        return dict(source=node / 'acceptance/empty-variant', prompt=node / 'acceptance/empty-variant/task.md',
                    data=node / 'fixtures/empty-variant', input_files=['empty.lgd', 'variant.lgd'],
                    expected_name='expected.json', base=None, lgd='empty_variant',
                    oracle=node / 'acceptance/oracle.py')
    if name == 'lgd-import-compression':
        node = REPO / 'docs/node-development/nodes/imports-lgd'
        return dict(source=node / 'acceptance/compression', prompt=node / 'acceptance/compression/task.md',
                    data=node / 'fixtures/64bit', input_files=['compression-none.lgd', 'compression-lzo.lgd', 'compression-lz4.lgd'],
                    expected_name='expected.json', base=None, lgd='compression',
                    oracle=node / 'acceptance/oracle.py')
    if name == 'lgd-import-checksum':
        node = REPO / 'docs/node-development/nodes/imports-lgd'
        return dict(source=node / 'acceptance/checksum', prompt=node / 'acceptance/checksum/task.md',
                    data=node / 'fixtures/64bit', input_files=['checksum-none.lgd', 'checksum-compressed.lgd', 'checksum-both.lgd'],
                    expected_name='expected.json', base=None, lgd='checksum',
                    oracle=node / 'acceptance/oracle.py')
    if name in ['db-import-table', 'db-import-sql']:
        node = REPO / 'docs/node-development/nodes/imports-database'
        kind = name.removeprefix('db-import-')
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / ('task-' + kind + '.md'), data=node / 'fixtures',
                    base=None, db_seed='people.db', expected_name='expected-' + kind + '-run.json')
    if name == 'lgd-import-variable':
        node = REPO / 'docs/node-development/nodes/imports-lgd'
        return dict(source=node / 'acceptance/variable', prompt=node / 'acceptance/variable/task.md',
                    data=node / 'fixtures/variable', input_files=['variable-a.lgd', 'variable-b.lgd'],
                    expected_name='expected.json', lgd_initial='expected-initial.json', base=None, lgd='variable',
                    oracle=node / 'acceptance/oracle.py')
    if name in ['lgd-import', 'lgd-properties', 'lgd-export', 'lgd-corrupt', 'lgd-export-overwrite', 'lgd-export-variable', 'lgd-export-compression', 'lgd-export-empty-variant']:
        export = name.startswith('lgd-export')
        export_case = name.removeprefix('lgd-export-') if name.startswith('lgd-export-') else None
        edges = name == 'lgd-export-empty-variant'
        node = REPO / 'docs/node-development/nodes' / ('exports-lgd' if export else 'imports-lgd')
        variant = {'lgd-import': 'standalone', 'lgd-properties': 'properties', 'lgd-export': 'roundtrip', 'lgd-corrupt': 'corrupt', 'lgd-export-overwrite': 'roundtrip', 'lgd-export-variable': 'roundtrip', 'lgd-export-compression': 'compression', 'lgd-export-empty-variant': 'edges'}[name]
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / ('task-' + export_case + '.md' if export_case else 'task.md' if name in ['lgd-import', 'lgd-export'] else 'task-' + variant + '.md'),
                    data=node / 'fixtures', input_files=['typed.csv', 'schema.json'] + (['typed-update.csv'] if export_case == 'overwrite' else []) if export else [{'standalone': 'source.lgd', 'properties': 'properties-stage0.lgd', 'corrupt': 'corrupt-block.lgd'}[variant]],
                    expected_name='expected-' + (export_case or variant) + '-run.json', base=None, lgd=variant, lgd_case=None if edges or name == 'lgd-export-compression' else export_case, lgd_empty_variant=edges, export_count=2 if edges else 1, lgd_export_compression=name == 'lgd-export-compression',
                    oracle=REPO / 'docs/node-development/nodes/imports-lgd/acceptance/oracle.py')
    if name.startswith('datamining-') and name.removeprefix('datamining-') in DATAMINING_INPUTS:
        kind = name.removeprefix('datamining-')
        src = REPO / 'docs/node-development/nodes' / name / 'acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=DATAMINING_INPUTS[kind], no_csv=True, datamining=kind, oracle=src / 'oracle.py')
    if name == 'clustering-apply':
        src = REPO / 'docs/node-development/nodes/datamining-clustering/acceptance/v040'
        return dict(source=src, prompt=src / 'task-apply.md', data=src.parent.parent / 'fixtures/v040', base=None,
                    input_files=['train.csv', 'holdout.csv'], export_count=2, expected_name='expected-apply-run.json')
    if name == 'clustering-gmeans':
        src = REPO / 'docs/node-development/nodes/datamining-clustering/acceptance/v040'
        return dict(source=src, prompt=src / 'task-g-means.md', data=src.parent.parent / 'fixtures/v040', base=None,
                    input_files=['probe.csv'], export_count=2, expected_name='expected-g-means-run.json')
    if name in ['clustering-scale-minus-one-one', 'clustering-scale-zero-one', 'clustering-scale-absolute']:
        src = REPO / 'docs/node-development/nodes/datamining-clustering/acceptance/scaling'
        kind = name.removeprefix('clustering-scale-')
        return dict(source=src, prompt=src / ('task-' + kind + '.md'), data=src / 'data', base=None,
                    input_files=['scaling.csv'], export_count=2, expected_name='expected-' + kind + '.json')
    if name == 'factor-apply':
        src = REPO / 'docs/node-development/nodes/research-factoranalysis/acceptance'
        return dict(source=src / 'modes', prompt=src / 'modes/task-apply.md', data=src / 'data', base=None,
                    input_files=['matrix.csv', 'update.csv'], export_count=2, factor_mode='apply',
                    oracle=src / 'modes/oracle.py')
    if name == 'factor-rotation':
        src = REPO / 'docs/node-development/nodes/research-factoranalysis/acceptance/modes'
        return dict(source=src, prompt=src / 'task-rotation.md', data=src / 'fixtures', base=None,
                    input_files=['rotation.csv'], export_count=2, factor_mode='quartimax', oracle=src / 'oracle.py')
    if name in ['factor-auto', 'factor-cap']:
        src = REPO / 'docs/node-development/nodes/research-factoranalysis/acceptance'
        return dict(source=src / 'modes', prompt=src / 'modes' / ('task-auto.md' if name == 'factor-auto' else 'task-cap.md'),
                    data=src / 'data', base=None, input_files=['matrix.csv'], export_count=2,
                    factor_mode='variance' if name == 'factor-auto' else 'cap',
                    oracle=src / 'modes/oracle.py')
    if name in ['factor-pca', 'factor-retrain']:
        src = REPO / 'docs/node-development/nodes/research-factoranalysis/acceptance'
        update = name == 'factor-retrain'
        return dict(source=src, prompt=src / ('task-update.md' if update else 'task.md'), data=src / 'data', base=None,
                    input_files=['matrix.csv', 'update.csv'] if update else ['matrix.csv'], export_count=2,
                    expected_name='expected-update.json' if update else 'expected.json')
    if name == 'clustering-normalized':
        src = REPO / 'docs/node-development/nodes/datamining-clustering/acceptance/normalized'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=['normalized.csv'], export_count=2)
    if name in ['js-fs-read', 'js-fs-write', 'js-fs-operations', 'js-fs-effects', 'js-fs-paths', 'js-fs-errors']:
        src = REPO / 'docs/node-development/nodes/programming-javascript/acceptance/fs' / name
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    external=True, fs_case=name.removeprefix('js-fs-'), oracle=src.parent / 'oracle.py')
    # Operator fixtures (including private large-file oracles) stay outside Git.
    # They use this runner's unchanged model/CSV/Save/cold/cleanup checks.
    if cases and (name in SCENARIOS or re.fullmatch(r'[A-Za-z][A-Za-z0-9-]{0,79}', name)):
        src = Path(cases).resolve() / name
        if (src / 'task.md').is_file():
            assert src.resolve().parent == Path(cases).resolve(), 'Case must stay in its assigned directory'
            # Optional case.json: `base` continues a sibling case in the same chat;
            # `input_files` limits attachments; `budget` is read only by bughunt-audit.py.
            extra = read(src / 'case.json') if (src / 'case.json').is_file() else {}
            if set(extra) - {'base', 'input_files', 'budget', 'notes'}:
                raise ValueError(f'{name}/case.json: allowed keys are base, input_files, budget, notes')
            base = extra.get('base')
            if base is not None and (base == name or not re.fullmatch(r'[A-Za-z][A-Za-z0-9-]{0,79}', base) or not (Path(cases).resolve() / base / 'task.md').is_file()):
                raise ValueError(f'{name}/case.json: base must name another case in the same directory')
            files = extra.get('input_files')
            if files is not None and not (isinstance(files, list) and all(isinstance(f, str) and '/' not in f and (src / 'data' / f).is_file() for f in files)):
                raise ValueError(f'{name}/case.json: input_files must list files in data/')
            return dict(SCENARIOS.get(name, {}), source=src, prompt=src / 'task.md', data=src / 'data', base=base, external=True,
                        attach_all=True, **({'input_files': files} if files is not None else {}))
    if case_root is not None:
        if name not in SCENARIOS and not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,31}', name):
            raise ValueError('Invalid external case name')
        src = Path(case_root).resolve() / name
        config = read(src / 'case.json')
        if set(config) - {'source_path', 'attachment', 'upload_only'} or not {'source_path', 'attachment'} <= set(config) or config['attachment'] not in ['path', 'file'] or type(config.get('upload_only', False)) is not bool:
            raise ValueError('External case requires source_path and attachment path/file')
        source = Path(config['source_path'])
        if not source.is_absolute() and source.suffix.lower() == '.xlsx':
            source = (src / source).resolve()
            if not source.is_relative_to(src): raise ValueError('XLSX source must remain inside its case')
        if not source.is_absolute() or not source.is_file():
            raise ValueError('External source must be an existing absolute file')
        return dict(SCENARIOS.get(name, {}), source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    local_file=source, attachment=config['attachment'], upload_only=config.get('upload_only', False))
    if name in ['excel-import-multi', 'excel-import-parallel']:
        src = REPO / 'docs/node-development/nodes/imports-excel/acceptance/excel-import-multi'
        multi = name == 'excel-import-multi'
        return dict(source=src, prompt=src / ('task.md' if multi else 'task-parallel.md'), data=src.parent / 'capabilities/fixtures', base=None,
                    input_files=['sales-a.xlsx', 'sales-b.xlsx'], expected_name='expected-mask.json' if multi else 'expected-parallel.json',
                    **(dict(lgd_initial='expected-list.json') if multi else {}), oracle=src / 'oracle.py', excel_multi=name)
    if name in ['excel-import-auto-none', 'excel-import-auto-new', 'excel-import-auto-columns', 'excel-import-auto-types']:
        kind = name.removeprefix('excel-import-auto-')
        src = REPO / 'docs/node-development/nodes/imports-excel/acceptance/auto-schema'
        files = ['types-a.xlsx', 'types-b.xlsx'] if kind == 'types' else ['schema-ab.xlsx', 'schema-abd.xlsx' if kind == 'new' else 'schema-bc.xlsx']
        return dict(source=src, prompt=src.parent / ('capabilities/task-auto-' + kind + '.md'), data=src.parent / 'capabilities/fixtures', base=None,
                    input_files=files, expected_name='expected-' + kind + '.json', excel_auto=kind, oracle=src / 'oracle.py', external=True)
    if name == 'excel-import-named':
        src = REPO / 'docs/node-development/nodes/imports-excel/acceptance/excel-import-named'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None, excel_named_initial='expected-initial.json')
    if name in ['excel-import-sheet', 'excel-import-wide', 'excel-import-single', 'excel-import-columns', 'excel-import-headers', 'excel-import-boolean']:
        src = REPO / 'docs/node-development/nodes/imports-excel/acceptance' / ('stage1' if name == 'excel-import-single' else name)
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None, external=name != 'excel-import-single')

    if name in ['import-server-nodownload', 'import-server-wide']:
        src = REPO / 'scripts/node-acceptance/scenarios' / name
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    external=True, native_server_import=True, text_list_sources=True,
                    input_files=['large.csv' if name == 'import-server-nodownload' else 'transactions.txt'],
                    oracle=src.parent / 'import-server-oracle.py')
    if name == 'text-autodetect-types':
        root = REPO / 'docs/node-development/nodes/text-import/acceptance/autodetect'
        return dict(source=root, prompt=root / 'task.md', data=root / 'data', base=None,
                    input_files=['ru.csv', 'iso.csv', 'slash.csv'], export_count=3)
    if name == 'text-file-info':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=REPO / 'scripts/node-acceptance/scenarios/text-file-info/task.md',
                    data=node / 'fixtures/multi-file', input_files=['sales_2026-01.csv', 'sales_2026-02.csv'], base=None, export_count=2,
                    lgd_initial='expected-absolute-path.json', expected_name='expected-relative-path.json',
                    oracle=node / 'acceptance/extended/oracle.py', text_file_info=True, text_list_sources=True)
    if name == 'text-parallel':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=REPO / 'scripts/node-acceptance/scenarios/text-parallel/task.md',
                    data=node / 'fixtures/multi-file', input_files=['sales_2026-01.csv', 'sales_2026-02.csv'], base=None, export_count=2,
                    lgd_initial='expected-parallel.json', expected_name='expected-parallel.json',
                    oracle=node / 'acceptance/extended/oracle.py', text_parallel=True, text_list_sources=True)
    if name == 'text-auto-label':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=REPO / 'scripts/node-acceptance/scenarios/text-auto-label/task.md',
                    data=node / 'fixtures/extended', input_files=['typed.csv', 'typed-update.csv'], base=None, export_count=2,
                    lgd_initial='expected-auto-label.json', expected_name='expected-custom-label.json',
                    oracle=node / 'acceptance/extended/oracle.py', text_auto_label=True, text_list_sources=True)
    if name == 'text-variant':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance/task-variant.md',
                    data=node / 'fixtures/extended', input_files=['variant.csv'], base=None, export_count=2,
                    lgd_initial='expected-variant.json', expected_name='expected-variant-off.json',
                    oracle=node / 'acceptance/extended/oracle.py', text_variant=True)
    if name == 'text-mask':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance/task-multi-file.md',
                    data=node / 'fixtures/multi-file', input_files=['sales_2026-01.csv', 'sales_2026-02.csv', 'returns_2026-01.csv'],
                    base=None, export_count=2, lgd_initial='expected-mask.json', expected_name='expected-mask-new-month.json',
                    oracle=node / 'acceptance/oracle-multi-file.py', text_mask=True)
    if name == 'text-multi-file-list':
        node = REPO / 'docs/node-development/nodes/text-import'
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance/task-multi-file-list.md',
                    data=node / 'fixtures/multi-file', input_files=['sales_2026-02.csv', 'sales_2026-01.csv', 'returns_2026-01.csv'],
                    base=None, expected_name='expected-list.json', oracle=node / 'acceptance/oracle-multi-file.py', text_list_sources=True)
    if name == 'text-folder-masks':
        src = REPO / 'scripts/node-acceptance/scenarios/text-folder-masks'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None, expected_name='expected.json',
                    oracle=src / 'oracle.py', text_folder_masks=TEXT_FOLDERS)
    if name in ['text-auto-types', 'text-auto-update']:
        node = REPO / 'docs/node-development/nodes/text-import'
        update = name == 'text-auto-update'
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance' / ('task-auto-update.md' if update else 'task-auto-types.md'),
                    data=node / 'fixtures/extended', input_files=['typed.csv', 'typed-update.csv'] if update else ['typed.csv'], base=None,
                    expected_name='expected-auto-update.json' if update else 'expected-auto-types.json',
                    text_update=update, export_count=2 if update else 1)
    if name in ['group-real', 'group-boolean', 'group-date', 'group-mode-tie', 'group-empty', 'group-variant']:
        root = REPO / 'docs/node-development/nodes/grouping'
        kind = name.removeprefix('group-')
        return dict(source=root / 'acceptance/types', prompt=root / ('acceptance/types/task-' + kind + '.md'),
                    data=root / 'fixtures/types', input_files=[{'mode-tie': 'mode-tie.csv', 'empty': 'empty.csv', 'variant': 'variant.csv'}.get(kind, 'types.csv')],
                    base=None, expected_name='expected-' + kind + '.json')
    if name in ['grouping-median', 'grouping-mode', 'grouping-stddev', 'grouping-null-count', 'grouping-first', 'grouping-last', 'grouping-only', 'grouping-concat', 'grouping-cache', 'grouping-sort-result']:
        root = REPO / 'docs/node-development/nodes/grouping'
        return dict(source=root / 'acceptance/modes', prompt=root / ('acceptance/modes/task-' + name.removeprefix('grouping-') + '.md'),
                    data=root / 'fixtures', input_files=['modes.csv'], base=None, export_count=3 if name == 'grouping-concat' else 1, grouping_mode=name.removeprefix('grouping-').replace('-', '_'))
    if name == 'grouping-unique':
        src = REPO / 'docs/node-development/nodes/grouping/acceptance/unique'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['calculator-viewport', 'calculator-eight', 'linreg-short', 'throw1', 'js-declared-empty']:
        slug, filename = {
            'calculator-viewport': ('transform-calculator', 'sales.csv'),
            'calculator-eight': ('transform-calculator', 'ab.csv'),
            'linreg-short': ('datamining-linregression', 'train.csv'),
            'throw1': ('programming-javascript', 'orders.csv'),
            'js-declared-empty': ('programming-javascript', 'orders.csv'),
        }[name]
        src = REPO / 'docs/node-development/nodes' / slug / 'acceptance' / name
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=[filename], external=True)
    if name in ['missing-median-mode', 'missing-previous', 'missing-delete', 'missing-linear', 'missing-random']:
        # v0.4.0 cycle 1: only the task and its CSV go to the model; expected tables are static oracle output.
        root = REPO / 'docs/node-development/nodes/missing-values'
        task, csv_name, expected = {'missing-median-mode': ('task-median-mode.md', 'statistics.csv', 'expected.json'),
                                    'missing-previous': ('task-previous.md', 'ordered.csv', 'expected-previous.json'),
                                    'missing-delete': ('task-delete.md', 'delete.csv', 'expected-delete.json'),
                                    'missing-linear': ('task-linear.md', 'ordered.csv', 'expected-linear.json'),
                                    'missing-random': ('task-random.md', 'random-single-value.csv', 'expected-random.json')}[name]
        return dict(source=root / 'acceptance/modes', prompt=root / 'acceptance' / task, data=root / 'fixtures',
                    input_files=[csv_name], base=None, expected_name=expected)
    if name in ['missing-zero', 'missing-zero-threshold', 'missing-zero-empty', 'missing-mean']:
        src = REPO / 'docs/node-development/nodes/missing-values/acceptance/zero'
        kind = {'missing-zero': 'core', 'missing-zero-threshold': 'threshold',
                'missing-zero-empty': 'empty', 'missing-mean': 'mean'}[name]
        return dict(source=src, prompt=src / ('task.md' if kind == 'core' else 'task-' + kind + '.md'),
                    data=src / 'data', input_files=[('core' if kind == 'mean' else kind) + '.csv'], base=None,
                    expected_name='expected.json' if kind == 'core' else 'expected-' + kind + '.json')

    if name in ['text-export-fixed-width', 'text-export-encodings']:
        src = REPO / 'docs/node-development/nodes/text-export/acceptance/modes'
        fixed = name == 'text-export-fixed-width'
        return dict(source=src, prompt=src.parent / ('task-fixed-width.md' if fixed else 'task-encodings.md'),
                    data=src.parent.parent / 'fixtures', input_files=['formats.csv' if fixed else 'encodings.csv'], base=None,
                    expected_name='expected-fixed-width-run.json' if fixed else 'expected-encodings-run.json',
                    text_export_cases=['fixed-width'] if fixed else ['windows-1252', 'utf16-le', 'utf16-be'],
                    csv_encoding='UTF-8' if fixed else 'UTF-16BE')
    if name == 'text-export-cp1251':
        src = REPO / 'docs/node-development/nodes/text-export/acceptance/cp1251'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    export_count=2, csv_header='labels', text_export_encodings=['cp1251', 'utf-8'])
    if name == 'text-export-file-variable':
        src = REPO / 'docs/node-development/nodes/text-import/acceptance/file-variable'
        return dict(source=src, prompt=src.parent / 'task-file-variable-export.md', data=src.parents[1] / 'fixtures/file-variable',
                    input_files=['sales-2026-11-05.csv'], base=None, text_file_variable=True)
    if name == 'excel-export-variables':
        src = REPO / 'docs/node-development/nodes/exports-excel/acceptance/variables'
        return dict(source=src, prompt=src / 'task.md', data=src.parents[1] / 'fixtures', input_files=['modes.csv'], base=None, excel_mode='variables')
    if name in ['excel-export-xls', 'excel-export-numeric', 'excel-export-replace']:
        src = REPO / 'docs/node-development/nodes/exports-excel/acceptance'
        mode = name.removeprefix('excel-export-')
        return dict(source=src, prompt=src / {'xls':'task-xls.md', 'numeric':'task-numeric-cells.md', 'replace':'task-replace-workbook.md'}[mode],
                    data=src.parent / 'fixtures', input_files=['modes.csv'], base=None,
                    excel_mode=mode if mode!='xls' else None, excel_xls_refusal=mode=='xls')
    if name == 'exports-excel':
        src = REPO / 'docs/node-development/nodes/exports-excel/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures', input_files=['cells.csv'], base=None, xlsx=True)
    if name in ['crosstable-numeric', 'crosstable-scalar', 'crosstable-datetime', 'crosstable-null-cells']:
        kind = name.removeprefix('crosstable-')
        src = REPO / 'docs/node-development/nodes/transform-crosstable/acceptance'
        task = kind if kind == 'null-cells' else kind + '-aggregates'
        return dict(source=src, prompt=src / ('task-' + task + '.md'), data=src.parent / 'fixtures',
                    input_files=['aggregate-values.csv'], base=None,
                    expected_name='modes/expected-' + kind + '.json',
                    oracle=src / 'modes/oracle.py',
                    export_count={'numeric': 4, 'scalar': 2, 'datetime': 2, 'null-cells': 1}[kind])
    if name == 'crosstable-real-keys':
        src = REPO / 'docs/node-development/nodes/transform-crosstable/acceptance/continuous-real'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data',
                    input_files=['keys.csv'], base=None, expected_name='expected.json')
    if name in ['tree-parent-child', 'tree-parent-roots', 'tree-parent-cycle', 'tree-parent-orphan']:
        node = REPO / 'docs/node-development/nodes/trees-datatotree'
        kind = {'tree-parent-child': 'org', 'tree-parent-roots': 'multiple-roots',
                'tree-parent-cycle': 'cycle', 'tree-parent-orphan': 'orphan'}[name]
        src = node / 'acceptance/parent-child'
        return dict(source=src, prompt=node / 'acceptance/task-parent-child.md' if kind == 'org' else src / ('task-' + kind + '.md'),
                    data=node / 'fixtures/parent-child', input_files=[kind + '.csv'], base=None,
                    expected_name='expected-' + kind + '-run.json')
    if name in ['table-tree-json', 'json-tree-json']:
        slug = 'trees-datatotree' if name == 'table-tree-json' else 'trees-treetojson'
        src = REPO / 'docs/node-development/nodes' / slug / 'acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures',
                    input_files=['orders.csv' if name == 'table-tree-json' else 'documents.csv'], base=None, external=True, tree_conversion=True)
    if name == 'table-tree-dates-variant':
        node = REPO / 'docs/node-development/nodes/trees-datatotree'
        src = node / 'acceptance/modes'
        return dict(source=src, prompt=src / 'task-dates-variant.md', data=node / 'fixtures/modes',
                    input_files=['rows.csv', 'input.json'], seed_files=['lab1685-types.csv'],
                    source_package=node / 'fixtures/modes/typed-source.lgp', prepared_table_source='TypedSource', base=None, external=True,
                    tree_only=True, expected_name='expected-dates-variant.json', oracle=src / 'oracle.py')
    if name == 'tree-to-table-typed':
        # LAB-1699: the R4 typed source and tree, then native Tree to Table with its CSV.
        node = REPO / 'docs/node-development/nodes/trees-datatotree'
        src = REPO / 'docs/node-development/nodes/trees-treetodata/acceptance/modes'
        return dict(source=src, prompt=src / 'task-typed.md', data=node / 'fixtures/modes',
                    input_files=['rows.csv', 'input.json'], seed_files=['lab1685-types.csv'],
                    source_package=node / 'fixtures/modes/typed-source.lgp', prepared_table_source='TypedSource', base=None, external=True,
                    expected_name='expected-typed-run.json', oracle=src / 'oracle.py')
    if name in TREE_STAGE1:
        src = REPO / 'docs/node-development/nodes' / name / 'acceptance/stage1'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=TREE_STAGE1[name][1], external=True, tree_only=True,
                    tree_stage1=name, oracle=src / 'oracle.py')
    if name in ['tree-dates', 'tree-scalar-arrays', 'tree-variant']:
        node = REPO / 'docs/node-development/nodes/trees-jsontotree'
        src = node / 'acceptance/typed'
        kind = name.removeprefix('tree-')
        return dict(source=src, prompt=src / ('task-' + kind + '.md'), data=node / 'fixtures/typed',
                    input_files=['documents.csv'], base=None, external=True, tree_only=True, expected_name='expected-' + kind + '.json')
    if name in ['tree-null-leaves', 'tree-nested-records', 'tree-empty-containers']:
        node = REPO / 'docs/node-development/nodes/trees-jsontotree'
        return dict(source=node / 'acceptance/nested-records', prompt=node / ('acceptance/task-' + name[5:] + '.md'),
                    data=node / 'fixtures/nested-records', input_files=['documents.csv'], base=None,
                    external=True, tree_only=True, tree_case={'tree-null-leaves': 'null',
                        'tree-nested-records': 'nested', 'tree-empty-containers': 'empty'}[name])
    if name in ['tree-repeat', 'tree-no-repeat']:
        nodes = REPO / 'docs/node-development/nodes'
        src = nodes / 'trees-jsontotree/acceptance'
        return dict(source=src, prompt=(src / 'task.md' if name == 'tree-repeat' else nodes / 'trees-treetodata/acceptance/task.md'),
                    data=nodes / 'trees-jsontotree/fixtures', base=None, external=True,
                    expected_name='expected.json' if name == 'tree-repeat' else 'expected-no-repeat.json')
    if name == 'trees-to-table-composite':
        # LAB-1815: native composite names/labels from the prepared labelled DocumentTree.
        src = REPO / 'docs/node-development/nodes/trees-treetodata/acceptance/modes'
        return dict(source=src, prompt=src / 'task-composite.md', data=src.parent.parent / 'fixtures/modes',
                    input_files=['documents.csv'], seed_files=['documents.csv'],
                    source_package=src.parent.parent / 'fixtures/modes/composite-source.lgp', prepared_tree_source='DocumentTree',
                    base=None, external=True, expected_name='expected-composite-run.json', oracle=src / 'oracle.py')
    if name == 'trees-to-table-indices':
        src = REPO / 'docs/node-development/nodes/trees-treetodata/acceptance/modes'
        return dict(source=src, prompt=src / 'task-indices.md', data=src.parent.parent / 'fixtures/modes',
                    input_files=['documents.csv'], base=None, external=True, expected_name='expected-indices-run.json')
    if name == 'trees-to-table-wide':
        src = REPO / 'docs/node-development/nodes/trees-treetodata/acceptance/modes'
        return dict(source=src, prompt=src / 'task-wide.md', data=src.parent.parent / 'fixtures/modes',
                    input_files=['wide.csv'], base=None, external=True, expected_name='expected-wide-run.json')
    if name == 'trees-to-table-siblings':
        # LAB-1807 tree-siblings-native: native stacks items rows, then tags rows (absent fields NULL).
        src = REPO / 'docs/node-development/nodes/trees-treetodata/acceptance/modes'
        return dict(source=src, prompt=src / 'task-siblings.md', data=src.parent.parent / 'fixtures/siblings',
                    base=None, external=True, expected_name='expected-siblings-run.json', oracle=src / 'oracle.py')

    if name == 'coarse-classes-frozen-zero':
        src = REPO / 'docs/node-development/nodes/preprocessing-coarseclasses/acceptance'
        return dict(source=src, prompt=src / 'task-frozen-zero.md',
                    data=src.parent / 'fixtures', base=None, export_count=3,
                    input_files=['train.csv', 'zero-frequency.csv'], expected_name='modes/expected-frozen-zero.json', coarse_frozen=True)
    if name == 'coarse-classes-continuous-manual':
        src = REPO / 'docs/node-development/nodes/preprocessing-coarseclasses/acceptance'
        return dict(source=src, prompt=src / 'task-continuous-manual.md',
                    data=src.parent / 'fixtures', base=None, export_count=3,
                    input_files=['continuous.csv'], expected_name='modes/expected.json')
    if name in ['coarse-classes-train', 'coarse-classes-apply']:
        src = REPO / 'docs/node-development/nodes/preprocessing-coarseclasses/acceptance'
        applying = name == 'coarse-classes-apply'
        return dict(source=src, prompt=src / ('task-apply.md' if applying else 'task.md'),
                    data=src / 'data', base=None, export_count=3,
                    input_files=['train.csv', 'holdout.csv'] if applying else ['train.csv'],
                    expected_name='expected-apply.json' if applying else 'expected.json')
    if name in ['binning-auto', 'binning-sd', 'binning-ties-current']:
        node = REPO / 'docs/node-development/nodes/preprocessing-binning'
        kind = name.removeprefix('binning-')
        return dict(source=node / 'acceptance', prompt=node / ('acceptance/task-' + kind + '.md'),
                    data=node / 'fixtures', base=None, export_count=2,
                    input_files=['ties-modes.csv'] if kind == 'ties-current' else ['numeric-modes.csv'],
                    expected_name='modes/expected-' + ('current' if kind == 'ties-current' else kind) + '.json',
                    oracle=node / ('acceptance/modes/oracle-edges.py' if kind == 'ties-current' else 'acceptance/modes/oracle.py'))
    if name == 'binning-datetime-manual':
        node = REPO / 'docs/node-development/nodes/preprocessing-binning'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance/task-datetime-manual.md',
                    data=node / 'fixtures', base=None, export_count=2, input_files=['modes.csv'],
                    expected_name='modes/expected.json', oracle=node / 'acceptance/modes/oracle.py')
    if name in ['binning-count', 'binning-width', 'binning-real', 'binning-integer',
                'binning-frequency', 'binning-frequency-ties', 'binning-apply', 'binning-retrain', 'binning-holdout']:
        src = REPO / 'docs/node-development/nodes/preprocessing-binning/acceptance'
        kind = name.removeprefix('binning-')
        data = {'count': ['values.csv'], 'width': ['real.csv'], 'real': ['real.csv'],
                'integer': ['values.csv'], 'frequency': ['frequency.csv'], 'frequency-ties': ['frequency-ties.csv'],
                'apply': ['frequency.csv', 'update.csv'], 'retrain': ['frequency.csv', 'update.csv'],
                'holdout': ['real.csv', 'holdout.csv']}[kind]
        return dict(source=src, prompt=src / ('task.md' if kind == 'count' else 'task-' + kind + '.md'),
                    data=src / 'data', base=None, export_count=2, input_files=data,
                    expected_name='expected.json' if kind == 'count' else 'expected-' + kind + '.json')
    if name in ['ungroup-shares', 'ungroup-null', 'ungroup-empty', 'ungroup-rounding', 'ungroup-weights', 'ungroup-seasonal',
                'ungroup-seasonal-zero', 'ungroup-seasonal-null', 'ungroup-seasonal-empty-support', 'ungroup-seasonal-empty-totals']:
        node = REPO / 'docs/node-development/nodes/transform-ungroupdata'
        task, expected, inputs, count = {
            'ungroup-weights': ('task-weights.md', 'expected-weights.json', ['weights-totals.csv', 'weights-support.csv'], 2),
            'ungroup-seasonal': ('task-seasonal.md', 'expected-seasonal.json', ['seasonal-totals.csv', 'seasonal-constant-support.csv'], 2),
            'ungroup-seasonal-zero': ('task-seasonal-zero.md', 'expected-seasonal-zero.json', ['seasonal-totals.csv', 'seasonal-zero-support.csv'], 2),
            'ungroup-seasonal-null': ('task-seasonal-null.md', 'expected-seasonal-null.json', ['seasonal-totals.csv', 'seasonal-null-support.csv'], 2),
            'ungroup-seasonal-empty-support': ('task-seasonal-empty-support.md', 'expected-seasonal-empty-support.json', ['seasonal-totals.csv', 'seasonal-empty-support.csv'], 0),
            'ungroup-seasonal-empty-totals': ('task-seasonal-empty-totals.md', 'expected-seasonal-empty-totals.json', ['seasonal-empty-totals.csv', 'seasonal-constant-support.csv'], 0),
            'ungroup-shares': ('task.md', 'expected.json', ['totals.csv', 'shares.csv'], 1),
            'ungroup-null': ('task-null.md', 'expected-null.json', ['null-totals.csv', 'edge-shares.csv'], 1),
            'ungroup-empty': ('task-empty.md', 'expected-empty.json', ['empty-totals.csv', 'edge-shares.csv'], 1),
            'ungroup-rounding': ('rounding/task.md', 'rounding/expected.json', ['balance-totals.csv', 'balance-shares.csv', 'round-totals.csv', 'round-shares.csv'], 5),
        }[name]
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / task,
                    data=node / 'fixtures', base=None, expected_name=expected,
                    input_files=inputs, export_count=count, **({'oracle': node / 'acceptance' / ('oracle-seasonal.py' if name.startswith('ungroup-seasonal') else 'oracle-weights.py')} if name == 'ungroup-weights' or name.startswith('ungroup-seasonal') else {}))
    if name in ['corr-ranks', 'corr-discrete']:
        src = REPO / 'docs/node-development/nodes/research-corranalysis/acceptance/modes'
        return dict(source=src, prompt=src / ('task-discrete.md' if name=='corr-discrete' else 'task-ranks.md'), data=src / 'fixtures', base=None,
                    input_files=['ranks.csv'], corr_ranks='discrete' if name=='corr-discrete' else True)
    # Not "python-*": the saved package name reaches breadcrumbs, and the UI
    # code-name guard denies a standalone "python" token (cold return path).
    if name in ['py-stdlib', 'py-pandas']:
        src = REPO / 'docs/node-development/nodes/programming-python/acceptance' / ('python-' + name[3:])
        code = 'calculation.py' if name == 'py-stdlib' else 'pandas_calculation.py'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    expected_name='expected.json', input_files=['values.csv', code], oracle=src.parent / 'oracle.py')
    if name in ['corr-pairs', 'corr-null', 'corr-age']:
        src = REPO / 'docs/node-development/nodes/research-corranalysis/acceptance'
        task, expected, data = {'corr-pairs': ('task.md', 'expected.json', 'pairs.csv'),
                                'corr-null': ('task-null.md', 'expected-null.json', 'null.csv'),
                                'corr-age': ('age-pressure-task.md', 'expected-age-pressure.json', 'age-pressure.csv')}[name]
        return dict(source=src, prompt=src / task, data=src / 'data', base=None,
                    expected_name=expected, input_files=[data])
    if name == 'reform-cache':
        src = REPO / 'docs/node-development/nodes/field-parameters/acceptance/v040'
        return dict(source=src, prompt=src / 'task-cache.md', data=src / 'fixtures', base=None,
                    expected_name='expected-cache.json', input_files=['reform.csv'], export_count=1, reform_cache=True, oracle=src / 'oracle.py')
    if name == 'reform-rename-lossy':
        src = REPO / 'docs/node-development/nodes/field-parameters/acceptance/v040'
        return dict(source=src, prompt=src / 'task-rename-lossy.md', data=src / 'fixtures', base=None,
                    expected_name='expected.json', input_files=['reform.csv'], oracle=src / 'oracle.py')
    if name in ['acf-nonzero', 'acf-empty', 'acf-null']:
        src = REPO / 'docs/node-development/nodes/research-autocorrelation/acceptance/edges'
        edge = name.removeprefix('acf-')
        return dict(source=src, prompt=src / ('task-' + edge + '.md'),
                    data=src / 'fixtures', base=None, autocorrelation_edge=edge,
                    input_files=['lab1144-series.csv', *([] if edge == 'nonzero' else ['lab1144-' + edge + '.csv'])])
    if name in ['acf-series', 'acf-update', 'acf-one', 'acf-eight']:
        src = REPO / 'docs/node-development/nodes/research-autocorrelation/acceptance'
        task, expected, inputs = {
            'acf-series': ('task-series.md', 'expected-series-4.json', ['series.csv']),
            'acf-update': ('task.md', 'expected.json', ['series.csv', 'update.csv']),
            'acf-one': ('task-one.md', 'expected-series-1.json', ['series.csv']),
            'acf-eight': ('task-eight.md', 'expected-series-8.json', ['series.csv']),
        }[name]
        return dict(source=src, prompt=src / task, data=src / 'data', base=None,
                    expected_name=expected, input_files=inputs)
    if name in ['outlier-replacement-mean', 'outlier-replacement-median',
                'outlier-replacement-most-probable', 'outlier-quartile-boundaries',
                'outlier-replacement-limit', 'outlier-delete', 'outlier-constant']:
        node = REPO / 'docs/node-development/nodes/preprocessing-elimoutlier'
        task, expected, fixture = {
            'outlier-replacement-limit': ('task-replacement-limit.md', 'expected-replacement-limit.json', 'replacement-discriminator.csv'),
            'outlier-delete': ('task-delete.md', 'expected-delete.json', 'policies.csv'),
            'outlier-constant': ('task-constant.md', 'expected-constant.json', 'policies.csv'),
            'outlier-replacement-mean': ('task-replacement-discriminator.md', 'expected-replacement-mean.json', 'replacement-discriminator.csv'),
            'outlier-replacement-median': ('task-replacement-median.md', 'expected-replacement-median.json', 'replacement-discriminator.csv'),
            'outlier-replacement-most-probable': ('task-replacement-most-probable.md', 'expected-replacement-most-probable.json', 'replacement-discriminator.csv'),
            'outlier-quartile-boundaries': ('task-quartile-boundaries.md', 'expected-quartile-boundaries.json', 'quartile-boundaries.csv'),
        }[name]
        return dict(source=node / 'acceptance', prompt=node / 'acceptance' / task,
                    data=node / 'fixtures', input_files=[fixture], base=None,
                    expected_name=expected, export_count=3)
    if name in ['outlier-sd', 'outlier-iqr']:
        src = REPO / 'docs/node-development/nodes/preprocessing-elimoutlier/acceptance'
        if name == 'outlier-iqr': src = src / 'iqr'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None, export_count=3)
    if name in D87:
        return dict(D87[name], base=None, generated=True)
    if name in ['colunion-third-repeat', 'colunion-third-determining']:
        src = REPO / 'docs/node-development/nodes/transform-coluniondata/acceptance/v040'
        determining = name == 'colunion-third-determining'
        return dict(source=src, prompt=src / ('task-third-determining.md' if determining else 'task-third.md'), data=src / 'fixtures',
                    input_files=['main.csv', 'attached.csv', 'third.csv'], base=None,
                    expected_name='expected-third.json' if determining else 'expected.json', export_count=1)
    colunion_part = re.fullmatch(r'colunion-matrix-(regular|reverse)-(a|b|c)|colunion-matrix-(empty-main|empty-attached|both-empty)-(minimum|maximum|main|attached)', name)
    if colunion_part or name in ['colunion-edit', 'colunion-repeat', 'colunion-matrix-regular', 'colunion-matrix-reverse',
                'colunion-matrix-empty-main', 'colunion-matrix-empty-attached', 'colunion-matrix-both-empty']:
        src = REPO / 'docs/node-development/nodes/transform-coluniondata/acceptance'
        variant = name.removeprefix('colunion-')
        matrix = variant.startswith('matrix-')
        kind = variant.removeprefix('matrix-')
        indices = None
        if colunion_part:
            kind = colunion_part[1] or colunion_part[3]
            part = colunion_part[2] or colunion_part[4]
            width = 4 if colunion_part[1] else 3
            start = (['a', 'b', 'c'] if width == 4 else ['minimum', 'maximum', 'main', 'attached']).index(part) * width
            indices = list(range(start, start + width))
        inputs = {'empty-main': ['empty-main.csv', 'attached.csv'],
                  'empty-attached': ['main.csv', 'empty-attached.csv'],
                  'both-empty': ['empty-main.csv', 'empty-attached.csv'],
                  'reverse': ['main.csv', 'attached-long.csv']}.get(kind, ['main.csv', 'attached.csv'])
        return dict(source=src, prompt=src / ('task.md' if variant == 'edit' else 'task-' + variant + '.md'),
                    data=src.parent / 'fixtures', input_files=inputs, base=None,
                    expected_name=('matrix/' + kind + '.json') if matrix else 'expected-repeat.json' if variant == 'repeat' else 'expected.json',
                    export_count=len(indices) if indices is not None else 12 if matrix else 1,
                    colunion_output_indices=indices)
    if name in ['union-two-stage', 'union-auto-label']:
        src = REPO / 'docs/node-development/nodes/union/acceptance'
        variant = name.removeprefix('union-')
        return dict(source=src / 'v040' / variant, prompt=src / ('task-' + variant + '.md'),
                    data=src.parent / 'fixtures/v040', input_files=['main.csv', 'second.csv'],
                    oracle=src / 'oracle-v040.py', expected_name='expected.json', base=None)
    if name == 'union-auto-match':
        src = REPO / 'docs/node-development/nodes/union/acceptance/union-auto-match'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['smoothing-haar', 'smoothing-haar-depth2']:
        node = REPO / 'docs/node-development/nodes/preprocessing-smoothing'
        depth2 = name.endswith('depth2')
        return dict(source=node / 'acceptance/modes', prompt=node / 'acceptance' / ('task-wavelet-depth2.md' if depth2 else 'task-wavelet.md'),
                    data=node / 'fixtures', input_files=['wavelet.csv'], export_count=1, base=None,
                    expected_name='expected-depth2.json' if depth2 else 'expected.json')
    if name in ['smoothing-db2', 'smoothing-db2-depth2', 'smoothing-coif1', 'smoothing-cdf97', 'smoothing-db2-zero', 'smoothing-cdf97-reflect']:
        node = REPO / 'docs/node-development/nodes/preprocessing-smoothing'
        variant = {'smoothing-db2': 'db2-symmetric', 'smoothing-db2-depth2': 'db2-depth2',
                   'smoothing-coif1': 'coif1-symmetric', 'smoothing-cdf97': 'cdf97-symmetric',
                   'smoothing-db2-zero': 'db2-zero', 'smoothing-cdf97-reflect': 'cdf97-reflect'}[name]
        return dict(source=node / 'acceptance/modes', prompt=node / 'acceptance' / ('task-' + variant + '.md'),
                    data=node / 'fixtures', input_files=['wavelet.csv'], export_count=1, base=None,
                    expected_name='expected-' + variant + '.json')
    if name == 'smoothing-hp':
        src = REPO / 'docs/node-development/nodes/preprocessing-smoothing/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['linreg-lasso', 'linreg-elastic']:
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        return dict(source=REPO / 'scripts/node-acceptance/scenarios' / name,
                    prompt=node / ('acceptance/penalty/task-elastic.md' if name == 'linreg-elastic' else 'acceptance/penalty/task-lasso.md'),
                    data=node / 'fixtures/penalty', input_files=['shifted.csv'], base=None,
                    expected_name='expected.json', oracle=node / 'acceptance/penalty/oracle.py')
    if name == 'linreg-categorical':
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        src = node / 'acceptance/modes/categorical'
        return dict(source=src, prompt=src / 'task-categorical.md',
                    data=node / 'fixtures/modes', input_files=['categorical.csv'], base=None,
                    expected_name='expected.json', oracle=node / 'acceptance/modes/oracle.py', linreg_forward=True)
    if name == 'linreg-summary':
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        src = node / 'acceptance/modes/summary'
        return dict(source=src, prompt=src / 'task-summary.md',
                    data=node / 'fixtures/modes', input_files=['design.csv'], base=None,
                    expected_name='expected.json', oracle=node / 'acceptance/modes/oracle.py',
                    linreg_forward=True, linreg_summary=True)
    if name == 'linreg-partition-sequential':
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        src = node / 'acceptance/modes/partition-sequential'
        return dict(source=src, prompt=src / 'task-partition-sequential.md',
                    data=node / 'fixtures/modes', input_files=['partition.csv'], base=None,
                    expected_name='expected.json', oracle=node / 'acceptance/modes/oracle.py', linreg_forward=True)
    if name == 'linreg-coefficients':
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        return dict(source=node / 'acceptance/modes', prompt=node / 'acceptance/modes/task-coefficients.md',
                    data=node / 'fixtures/modes', input_files=['design.csv'], base=None,
                    expected_name='expected/coefficients.json', linreg_forward=True)
    if name in ['linreg-forward-f', 'linreg-forward-r2', 'linreg-forward-r2-cutoffs', 'linreg-backward-f', 'linreg-stepwise-f', 'linreg-ridge']:
        node = REPO / 'docs/node-development/nodes/datamining-linregression'
        variant = 'forward-r2' if name == 'linreg-forward-r2-cutoffs' else name.removeprefix('linreg-')
        return dict(source=node / 'acceptance/modes',
                    prompt=node / ('acceptance/modes/task-forward-r2-cutoffs.md' if name == 'linreg-forward-r2-cutoffs' else 'acceptance/modes/task-forward-r2.md' if variant == 'forward-r2' else 'acceptance/modes/task-stepwise.md' if variant == 'stepwise-f' else 'acceptance/modes/task-backward.md' if variant == 'backward-f' else 'acceptance/modes/task-ridge.md' if variant == 'ridge' else 'acceptance/modes/task-forward.md'),
                    data=node / 'fixtures/modes', input_files=['regularization.csv' if variant == 'ridge' else 'selection.csv'], base=None,
                    expected_name='expected/' + ('forward-f' if variant in ['backward-f', 'stepwise-f'] else variant) + '.json', oracle=node / 'acceptance/modes/oracle.py', linreg_forward=True)
    if name in ['logreg-selection-forward', 'logreg-selection-backward', 'logreg-selection-stepwise',
                'logreg-stepwise-aic', 'logreg-stepwise-aicc', 'logreg-stepwise-bic', 'logreg-stepwise-hqic',
                'logreg-stepwise-strict', 'logreg-stepwise-permissive']:
        acceptance = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance'
        variant = name.removeprefix('logreg-')
        source = acceptance / 'selection'
        if variant in ['stepwise-strict', 'stepwise-permissive']: source = source / variant
        return dict(source=source, prompt=acceptance / ('task-' + variant + '.md'),
                    data=source / 'data' if variant == 'stepwise-strict' else acceptance / 'selection/data', base=None, expected_name='expected.json')
    if name in ['logreg-forward', 'logreg-backward', 'logreg-stepwise']:
        acceptance = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance'
        variant = name.removeprefix('logreg-')
        source = acceptance / 'selection'
        return dict(source=source, prompt=acceptance / ('task-' + variant + '.md'),
                    data=acceptance / 'selection/data', base=None, expected_name='expected.json')
    if name == 'assnrules-exclude':
        node = REPO / 'docs/node-development/nodes/datamining-assnrules'
        src = node / 'acceptance/v040'
        return dict(source=src, prompt=src / 'task-exclude.md', data=node / 'fixtures/v040', base=None,
                    input_files=['train.csv'], export_count=2, expected_name='expected-exclude.json',
                    cold_expected_name='expected-exclude-cold.json')
    if name == 'assnrules-holdout':
        node = REPO / 'docs/node-development/nodes/datamining-assnrules'
        src = node / 'acceptance/v040'
        return dict(source=src, prompt=src / 'task-recommendations.md', data=node / 'fixtures/v040',
                    base=None, input_files=['recommend-train.csv', 'recommend-holdout.csv'], export_count=2,
                    expected_name='expected-holdout.json', assnrules_holdout=True)
    if name == 'assnrules-recommend':
        node = REPO / 'docs/node-development/nodes/datamining-assnrules'
        src = node / 'acceptance/v040'
        return dict(source=src, prompt=src / 'task-recommend.md', data=node / 'fixtures/v040',
                    base=None, input_files=['recommend-train.csv'], export_count=2,
                    expected_name='expected-recommend.json')
    if name == 'assnrules-consequents':
        node = REPO / 'docs/node-development/nodes/datamining-assnrules'
        src = node / 'acceptance/v040'
        return dict(source=src, prompt=src / 'task-consequents.md', data=node / 'fixtures/v040',
                    base=None, input_files=['train.csv'], export_count=4,
                    expected_name='expected-consequents.json', cold_expected_name='expected-consequents-cold.json')
    if name == 'assnrules-retrain':
        src = REPO / 'docs/node-development/nodes/datamining-assnrules/acceptance'
        return dict(source=src, prompt=src / 'task-retrain.md',
                    data=src.parent / 'fixtures', input_files=['transactions.csv', 'length.csv'],
                    base=None, expected_name='length/expected.json', export_count=2)
    if name in ['assnrules-basic', 'assnrules-length']:
        src = REPO / 'docs/node-development/nodes/datamining-assnrules/acceptance'
        variant = src / 'length' if name == 'assnrules-length' else src
        return dict(source=src, prompt=variant / 'task.md', data=variant / 'data', base=None,
                    expected_name='length/expected.json' if name == 'assnrules-length' else 'expected.json',
                    input_files=['length.csv' if name == 'assnrules-length' else 'transactions.csv'], export_count=2)
    if name == 'logreg-weights':
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance/modes/weights'
        return dict(source=src, prompt=src / 'task-weights.md', data=src / 'data', base=None,
                    input_files=['weighted.csv'], expected_name='expected.json',
                    oracle=src.parent / 'oracle.py')

    if name in ['logreg-ridge', 'logreg-lasso', 'logreg-elastic-net', 'logreg-partition-sequential', 'logreg-partition-column', 'logreg-validation-kfold']:
        variant = name.removeprefix('logreg-')
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance/modes' / variant
        return dict(source=src, prompt=src / ('task-' + variant + '.md'), data=src / 'data', base=None,
                    input_files=['partition.csv' if variant in ('partition-sequential', 'partition-column') else 'validation.csv' if variant == 'validation-kfold' else 'train.csv'], expected_name='expected.json',
                    **(dict(logreg_kfold=True) if variant == 'validation-kfold' else {}),
                    oracle=src.parent / 'oracle.py')

    if name == 'logreg-normalization':
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance/modes/normalization'
        return dict(source=src, prompt=src / 'task-normalization.md', data=src / 'data', base=None,
                    input_files=['normalization.csv'], expected_name='expected.json',
                    oracle=src.parent / 'oracle.py', logreg_normalization=True,
                    cold_expected_name='cold/expected.json', export_count=2)
    if name in ['sorting-locale', 'sorting-case', 'sorting-threads', 'sorting-auto', 'sorting-variant']:
        node = REPO / 'docs/node-development/nodes/sorting'
        src = node / 'acceptance/modes'
        return dict(source=src, prompt=src / ('task-' + name.removeprefix('sorting-') + '.md'), data=node / 'fixtures', base=None,
                    input_files=['variant-wide.csv' if name == 'sorting-variant' else 'modes.csv'], export_count=2, sorting_case=name.removeprefix('sorting-'))
    if name == 'logreg-coefficients':
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance/modes/coefficients'
        return dict(source=src, prompt=src / 'task-coefficients.md', data=src / 'data', base=None,
                    input_files=['train.csv'], expected_name='expected.json',
                    oracle=src.parent / 'oracle.py')
    if name == 'logreg-apply':
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance/modes/apply'
        return dict(source=src, prompt=src / 'task-apply.md', data=src / 'data', base=None,
                    input_files=['train.csv', 'holdout.csv'], expected_name='expected.json',
                    oracle=src.parent / 'oracle.py')
    if name == 'condition-variable':
        src = REPO / 'docs/node-development/nodes/control-condition/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures', base=None,
                    input_files=['orders.csv'], export_count=2, condition_initial='expected-initial.json')
    if name == 'control-referencenode' and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/control-referencenode/acceptance/stage1'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=['source.csv', 'replace.csv'], no_csv=True, oracle=src / 'oracle.py',
                    reference_stage1=True)
    if name == 'logreg-enter':
        src = REPO / 'docs/node-development/nodes/datamining-logregression/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name == 'variables-replace-match':
        src = REPO / 'docs/node-development/nodes/variables-replace/acceptance'
        return dict(source=src / 'modes', prompt=src / 'task-match-modes.md', data=src.parent / 'fixtures', base=None,
                    expected_name='expected-reopened-run.json', cold_expected_name='expected-reopened-run.json',
                    input_files=['modes-source.json'], variable_only=True,
                    variable_audit='variables-replace-match', variable_initial='expected-run.json', variable_read_path='execution',
                    oracle=REPO / 'scripts/node-acceptance/variables-replace.mjs')
    if name == 'variables-replace-exact':
        src = REPO / 'docs/node-development/nodes/variables-replace/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures', base=None, expected_name='expected-run.json',
                    input_files=['variables.json', 'rules.json'], variable_only=True, variable_audit='variables-replace', variable_initial='expected-initial-run.json',
                    oracle=REPO / 'scripts/node-acceptance/variables-replace.mjs')
    if name == 'variables-union-type-refusal':
        src = REPO / 'docs/node-development/nodes/variables-coluniondatavar/acceptance'
        return dict(source=src, prompt=src / 'task-type-refusal.md', data=src.parent / 'fixtures', input_files=['modes.json'], base=None,
                    expected_name='expected-type-refusal-run.json', variables_union_refusal=True,
                    oracle=REPO / 'scripts/node-acceptance/variables-union-manual.mjs')
    if name == 'variables-union-inputs':
        src = REPO / 'docs/node-development/nodes/variables-coluniondatavar/acceptance'
        return dict(source=src, prompt=src / 'task-inputs.md', data=src.parent / 'fixtures', input_files=['modes.json'], base=None,
                    expected_name='expected-inputs-disconnected-run.json', variable_only=True, variable_audit='variables-union-inputs',
                    variable_initial='expected-inputs-connected-run.json', variable_read_path='execution',
                    oracle=REPO / 'scripts/node-acceptance/variables-union-inputs.mjs')
    if name == 'variables-union-manual':
        src = REPO / 'docs/node-development/nodes/variables-coluniondatavar/acceptance'
        return dict(source=src, prompt=src / 'task-manual.md', data=src.parent / 'fixtures', input_files=['modes.json'], base=None, expected_name='expected-manual-updated-run.json',
                    variable_only=True, variable_audit='variables-union-manual', variable_initial='expected-manual-initial-run.json',
                    oracle=REPO / 'scripts/node-acceptance/variables-union-manual.mjs')
    if name == 'variables-column-union':
        src = REPO / 'docs/node-development/nodes/variables-coluniondatavar/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures', input_files=['inputs.json'], base=None, expected_name='expected-updated-run.json',
                    source_package=src.parent / 'fixtures/source.lgp', variable_only=True, variable_audit='variables-column-union', variable_initial='expected-initial-run.json',
                    oracle=REPO / 'scripts/node-acceptance/variables-column-union.mjs')
    if name in ['variables-datatovar', 'variables-datatovar-null', 'variables-datatovar-empty']:
        src = REPO / 'docs/node-development/nodes/variables-datatovar/acceptance'
        variant = name.removeprefix('variables-datatovar').lstrip('-')
        expected = 'expected-' + variant + '-run.json' if variant else 'expected-run.json'
        return dict(source=src, prompt=src / ('task-' + variant + '.md' if variant else 'task.md'), data=src.parent / 'fixtures',
                    input_files=['null.csv'] if variant == 'null' else ['values.csv'] if variant == 'empty' else ['values.csv', 'replace.csv'], base=None,
                    expected_name=expected, variable_initial_name=expected if variant else 'expected-initial-run.json',
                    variable_only=True, variable_audit='variables-datatovar', variable_read_path='port', oracle=REPO / 'scripts/node-acceptance/variables-datatovar.mjs')
    if name in ['variables-from-table-aggregates', 'variables-from-table-scalars']:
        src = REPO / 'docs/node-development/nodes/variables-datatovar/acceptance'
        scalars = name == 'variables-from-table-scalars'
        expected = 'expected-scalar-types-run.json' if scalars else 'expected-aggregates-run.json'
        return dict(source=src, prompt=src / ('task-scalar-types.md' if scalars else 'task-aggregates.md'), data=src.parent / 'fixtures',
                    input_files=['aggregate-types.csv' if scalars else 'aggregate-numeric.csv'], base=None, expected_name=expected, variable_initial_name=expected,
                    variable_only=True, variable_audit=name, variable_read_path='port', oracle=REPO / 'scripts/node-acceptance/variables-datatovar.mjs')
    if name == 'datatovar-variant':
        src = REPO / 'docs/node-development/nodes/variables-datatovar/acceptance'
        return dict(source=src, prompt=src / 'task-variant.md', data=src / 'variant-input',
                    input_files=[], base=None, source_package=src.parent / 'fixtures/aggregate-source.lgp',
                    expected_name='expected-variant-run.json', variable_initial_name='expected-variant-run.json',
                    variable_only=True, variable_audit=name, variable_read_path='port', oracle=REPO / 'scripts/node-acceptance/variables-datatovar.mjs')
    if name == 'variables-calculator':
        src = REPO / 'docs/node-development/nodes/variables-calculator/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src.parent / 'fixtures', base=None, expected_name='expected-run.json',
                    variable_only=True, variable_audit='variables-calculator', variable_initial='expected-initial-run.json',
                    oracle=REPO / 'scripts/node-acceptance/variables-calculator.mjs')
    if name == 'variables-calculator-modes':
        src = REPO / 'docs/node-development/nodes/variables-calculator/acceptance'
        return dict(source=src / 'modes', prompt=src / 'task-datetime-intermediate.md', data=src.parent / 'fixtures', base=None,
                    expected_name='expected-modes-run.json', variable_initial='expected-modes-initial-run.json',
                    variable_only=True, variable_read_path='execution', variable_audit='variables-calculator-modes',
                    oracle=REPO / 'scripts/node-acceptance/variables-calculator.mjs')
    if name == 'variables-user-real-date':
        src = REPO / 'docs/node-development/nodes/variables-user/acceptance'
        # mas3 R2: 1803s minus 26s upload recovery still exceeds 1500s.
        # setup 180 + model 2400 + cold 1800 = 4380s, within the 85-minute batch.
        return dict(source=src, prompt=src / 'task-real-datetime.md', data=src.parent / 'fixtures', input_files=['transactions.csv'], base=None,
                    expected_name='expected-updated-run.json', variables_real_date=True, export_count=2, model_timeout=2400)
    if name == 'variables-user':
        src = REPO / 'docs/node-development/variables/acceptance'
        return dict(source=src, prompt=src / 'task-user.md', data=src.parent / 'fixtures', base=None, expected_name='expected-user.json',
                    variable_only=True, oracle=REPO / 'scripts/node-acceptance/expected-outputs.mjs')
    if name in ['calculator-vars', 'calculator-vars-update']:
        src = REPO / 'docs/node-development/nodes/calculator/acceptance'
        update = name == 'calculator-vars-update'
        return dict(source=src, prompt=src / ('task-variables-update.md' if update else 'task-variables.md'),
                    data=src.parent / 'fixtures', input_files=['variables.csv'], base=None,
                    expected_name='expected.json' if update else 'expected-initial.json', oracle=src / 'oracle-variables.py')
    if name == 'calculator-vars-saveas':
        # LAB-1729: Save As with reopen, then continue in the reopened package (#986 cleanup).
        src = REPO / 'docs/node-development/nodes/calculator/acceptance'
        return dict(source=src, prompt=REPO / 'scripts/node-acceptance/scenarios/calculator-vars-saveas/task.md', data=src.parent / 'fixtures',
                    input_files=['variables.csv'], base=None, expected_name='expected.json',
                    oracle=src / 'oracle-variables.py', reopened_cleanup=True)
    if name == 'calculator-expression-options':
        src = REPO / 'docs/node-development/nodes/calculator/acceptance'
        return dict(source=src / 'modes', prompt=src / 'task-expression-options.md', data=src.parent / 'fixtures',
                    input_files=['modes.csv'], base=None, expected_name='expected-expression-options.json')
    if name == 'calculator-javascript':
        src = REPO / 'docs/node-development/nodes/calculator/acceptance'
        return dict(source=src / 'modes', prompt=src / 'task-javascript.md', data=src.parent / 'fixtures',
                    input_files=['modes.csv'], base=None, expected_name='expected.json')
    if name == 'rest-error-descriptions':
        src = REPO / 'docs/node-development/nodes/integration-restrequest'
        return dict(source=src / 'acceptance/modes/error-descriptions',
                    prompt=src / 'acceptance/task-error-descriptions.md', data=src / 'fixtures/modes',
                    input_files=['response.json'], base=None, expected_name='expected.json',
                    oracle=src / 'acceptance/modes/oracle.py')
    if name == 'rest-content-types':
        src = REPO / 'docs/node-development/nodes/integration-restrequest'
        return dict(source=src / 'acceptance/modes/content-types',
                    prompt=src / 'acceptance/task-content-types.md', data=src / 'fixtures/modes',
                    input_files=['content-types.csv'], base=None, expected_name='expected.json',
                    oracle=src / 'acceptance/modes/oracle.py')
    if name == 'rest-simulation':
        src = REPO / 'docs/node-development/nodes/integration-restrequest'
        return dict(source=src / 'acceptance/modes/simulation',
                    prompt=src / 'acceptance/task-simulation.md', data=src / 'fixtures/modes',
                    input_files=['response.json'], base=None, expected_name='expected.json',
                    oracle=src / 'acceptance/modes/oracle.py')
    if name == 'rest-get-plain':
        src = REPO / 'docs/node-development/nodes/integration-restrequest/acceptance/plain'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name == 'rest-query-variables':
        src = REPO / 'docs/node-development/variables/acceptance'
        return dict(source=src, prompt=src / 'task-rest-variables.md', data=src.parent / 'fixtures',
                    input_files=[], base=None, expected_name='expected.json', export_count=2,
                    rest_query_initial='expected-initial.json', oracle=src / 'oracle.py')
    if name in ['rest-post-body', 'rest-put-body', 'rest-patch-body', 'rest-delete', 'rest-headers', 'rest-variables']:
        src = REPO / 'docs/node-development/nodes/integration-restrequest'
        case = name.removeprefix('rest-')
        return dict(source=src / 'acceptance/modes' / case,
                    prompt=src / 'acceptance' / ('task-' + case + '.md'),
                    data=src / 'fixtures/modes', input_files=['requests.csv'], base=None,
                    expected_name='expected.json', oracle=src / 'acceptance/modes/oracle.py')
    if name == 'replace-external':
        node = REPO / 'docs/node-development/nodes/replacement'
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance/task-external.md',
                    data=node / 'fixtures/extended', input_files=['input.csv', 'rules-unique.csv'], base=None,
                    expected_name='expected-external.json')
    if name == 'replace-exact':
        src = REPO / 'docs/node-development/nodes/replacement/acceptance/nearest'
        return dict(source=src, prompt=src / 'task-exact.md', data=src / 'data', base=None, expected_name='expected-exact.json')
    if name == 'replace-nearest':
        src = REPO / 'docs/node-development/nodes/replacement/acceptance/nearest'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['replace-boolean', 'replace-mixed', 'replace-keep-variant']:
        node = REPO / 'docs/node-development/nodes/replacement'
        task, expected = {'replace-boolean': ('task-boolean.md', 'expected.json'), 'replace-mixed': ('task-mixed.md', 'expected-mixed.json'),
                          'replace-keep-variant': ('task-result-keep.md', 'expected-result-keep.json')}[name]
        return dict(source=node / 'acceptance/extended', prompt=node / 'acceptance' / task,
                    data=node / 'fixtures/extended', input_files=['input.csv'], base=None, expected_name=expected)
    if name == 'variant-reader-collapse':
        node = REPO / 'docs/node-development/nodes/variant-reader'
        return dict(source=node / 'acceptance', prompt=node / 'acceptance/task-collapse.md',
                    data=node / 'fixtures', input_files=['mixed.csv'], base=None, expected_name='expected-collapse.json')
    if name == 'replace-convert':
        src = REPO / 'docs/node-development/nodes/replacement/acceptance/convert'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['regex-add', 'regex-replace']:
        node = REPO / 'docs/node-development/nodes/replacement'
        return dict(source=node / 'acceptance/regex',
                    prompt=node / 'acceptance' / ('task-regex.md' if name == 'regex-add' else 'task-regex-replace.md'),
                    data=node / 'fixtures/regex', base=None,
                    expected_name='expected.json' if name == 'regex-add' else 'expected-replace.json')
    if name in ['collapse-null', 'collapse-null-ignore', 'collapse-header', 'collapse-header-ignore', 'collapse-ignore']:
        src = REPO / 'docs/node-development/nodes/collapse-columns/acceptance/v040'
        mode = name.removeprefix('collapse-')
        fixture = 'all-null.csv' if mode.startswith('null') else 'header-only.csv' if mode.startswith('header') else 'mixed.csv'
        return dict(source=src, prompt=src / ('task-' + mode + '.md'), data=src / 'fixtures',
                    base=None, input_files=[fixture], expected_name='expected-' + mode + '.json')
    if name in ['collapse-variant', 'collapse-mixed']:
        src = REPO / 'docs/node-development/nodes/collapse-columns/acceptance/v040'
        variant = name == 'collapse-variant'
        return dict(source=src, prompt=src / ('task-variant.md' if variant else 'task-mixed.md'), data=src / 'fixtures',
                    base=None, input_files=['mixed.csv'], expected_name='expected-variant.json' if variant else 'expected.json')
    if name in ['date-time-parts', 'date-time-parts-week']:
        src = REPO / 'docs/node-development/nodes/date-time/acceptance/parts'
        week = name.endswith('-week')
        return dict(source=src, prompt=src / ('task-week.md' if week else 'task.md'),
                    data=src / 'data', base=None, input_files=['parts.csv'],
                    expected_name='expected-week.json' if week else 'expected.json')
    if name == 'date-time-minsec':
        src = REPO / 'docs/node-development/nodes/date-time/acceptance/minsec'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=['minsec.csv'])
    if name == 'date-time-formats':
        node = REPO / 'docs/node-development/nodes/date-time'
        return dict(source=node / 'acceptance/modes', prompt=node / 'acceptance/task-string-formats.md',
                    data=node / 'fixtures', base=None, expected_name='expected.json',
                    input_files=['formats.csv'])
    if name in ['date-time-iso', 'date-time-iso-empty']:
        node = REPO / 'docs/node-development/nodes/date-time'
        empty = name.endswith('-empty')
        return dict(source=node / 'acceptance',
                    prompt=node / 'acceptance' / ('task-iso-weeks-empty.md' if empty else 'task-iso-weeks.md'),
                    data=node / 'fixtures', base=None,
                    expected_name='expected-iso-weeks-empty.json' if empty else 'expected.json',
                    input_files=['iso-weeks-empty.csv' if empty else 'iso-weeks.csv'])
    if name == 'n21':
        src = REPO / 'docs/node-development/nodes/transform-slidingwindow/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    if name in ['sampling-uniform', 'partition-uniform', 'partition-test-priority']:
        slug = 'preprocessing-sampling' if name.startswith('sampling') else 'preprocessing-datapartition'
        root = REPO / 'docs/node-development/nodes' / slug
        src = root / 'acceptance/v040'
        return dict(source=src, prompt=src / ('task-test-priority.md' if name.endswith('test-priority') else 'task-uniform.md'),
                    data=root / 'fixtures/v040', input_files=['rows.csv'], base=None, sampling_uniform=True,
                    sampling_priority=name.endswith('test-priority'),
                    export_count=6 if name.endswith('test-priority') else 2 if name.startswith('sampling') else 3)
    if name in ['sampling-random', 'sampling-stratified', 'sampling-biased', 'partition-random', 'partition-stratified', 'partition-biased']:
        slug = 'preprocessing-sampling' if name.startswith('sampling') else 'preprocessing-datapartition'
        mode = name.rsplit('-', 1)[1]
        root = REPO / 'docs/node-development/nodes' / slug
        return dict(source=root / 'acceptance', prompt=root / 'acceptance' / ('task-' + mode + '.md'),
                    data=root / 'fixtures', input_files=['modes.csv'], base=None,
                    sampling_mode=mode)
    if name in ['sampling-modes-smoke', 'partition-modes-smoke']:
        slug = 'preprocessing-sampling' if name.startswith('sampling') else 'preprocessing-datapartition'
        root = REPO / 'docs/node-development/nodes' / slug / 'acceptance'
        return dict(source=root / 'modes-smoke', prompt=root / 'task-modes-smoke.md',
                    data=root / 'modes-smoke/data', base=None, expected_name='expected.json')
    if name in ['sampling', 'data-partition', 'sampling-null', 'sampling-empty', 'data-partition-null', 'data-partition-empty']:
        slug = 'preprocessing-sampling' if name.startswith('sampling') else 'preprocessing-datapartition'
        variant = next((v for v in ['null', 'empty'] if name.endswith('-' + v)), None)
        src = REPO / 'docs/node-development/nodes' / slug / 'acceptance'
        return dict(source=src, prompt=src / ('task-' + variant + '.md' if variant else 'task.md'),
                    data=src / ('data-' + variant if variant else 'data'), base=None,
                    expected_name='expected-' + variant + '.json' if variant else 'expected.json')
    if name in ['join-full-no-keys', 'join-cross']:
        src = REPO / 'docs/node-development/nodes/join/acceptance'
        mode = name.removeprefix('join-')
        return dict(source=src, prompt=src / ('task-' + mode + '.md'),
                    data=src.parent / 'fixtures/v040', input_files=['left.csv', 'right.csv'],
                    expected_name='v040/' + mode + '/expected.json', oracle=src / 'oracle-v040.py', base=None)
    if name in ['node-delete', 'node-delete-refused']:
        src = REPO / 'docs/node-development/graph/node-delete/acceptance' / name
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None, node_delete=name, oracle=src.parent / 'oracle.py')
    if name in ['join-right', 'join-full', 'join-difference']:
        src = REPO / 'docs/node-development/nodes/join/acceptance' / name.removeprefix('join-')
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None)
    stability = DATA / 'stability-2026-10-20'
    base = None
    if re.fullmatch(r'(?:n(?:[1-9]|1[0-9]|20)|p(?:[1-9]|1[0-9]|2[0-5]))', name):
        src = stability / name
        base = 's1' if name in ['p23', 'p24'] else None
    elif re.fullmatch(r'[qr][1-6]|q(?:[7-9]|10)', name):
        src = stability / 'followups' / name
        if name.startswith('r'):
            node = ('datamining-clustering' if name in ['r1', 'r2'] else
                    'datamining-linregression' if name in ['r3', 'r4'] else 'integration-restrequest')
            base = REPO / 'docs/node-development/nodes' / node / 'acceptance'
        else:
            base = {'q1':'s1','q2':'s1','q3':'s3','q4':'s3','q5':'s4','q6':'s4','q7':'s5','q8':'s5','q9':'s6','q10':'s6'}[name]
    elif name == 'imports-warehouse' and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/imports-warehouse/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'seed', base=None,
                    input_files=[], no_csv=True, oracle=src / 'oracle.py')
    elif name == 'exports-warehouse' and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/exports-warehouse/acceptance'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    no_csv=True, oracle=src / 'oracle.py')
    elif name == 'control-execnode' and not cases and not case_root:
        src = REPO / 'docs/node-development/nodes/control-execnode/acceptance/stage1'
        return dict(source=src, prompt=src / 'task.md', data=src / 'data', base=None,
                    input_files=['base.csv', 'new-input.csv', 'replace.csv'], no_csv=True, oracle=src / 'oracle.py')
    elif re.fullmatch(r's[1-8]|v[1-3]s[1-6]', name):
        src = next((DATA / 'demo-2026-10-22').glob((name[-2:] if name.startswith('v') else name) + '-*'))
        base = 's1' if name in ['s7', 's8'] else None
    else:
        raise ValueError('Unknown scenario: ' + name)
    prompt = (stability / src.name / ('prompt-' + name[:2] + '.md') if name.startswith('v') else
              src / ('prompt-demo.md' if (src / 'prompt-demo.md').exists() else 'prompt.md'))
    data = (base / 'data' if isinstance(base, Path) else
            scenario(base)['data'] if base and not (src / 'data').is_dir() else src / 'data')
    # These business requests prescribe CSV display labels; native names remain
    # independent (in particular s8 binds its export by export_destination).
    return dict(source=src, prompt=prompt, data=data, base=base,
                csv_header='labels' if name in ['s8', 'q6', 'p24'] else 'names')


def sorting_stages(case):
    # Independent oracle: one ordered table per saved/exported stage, last = final node state.
    if case['sorting_case'] == 'variant':
        return read(case['source'] / 'expected-variant.json')['outputs'] * 2
    stages = json.loads(subprocess.check_output([sys.executable, '-B', str(case['source'] / 'oracle.py')]))['cases'][case['sorting_case']]['stages']
    return [dict(stage, column_order='exact') for stage in stages]


def text_update_stages(case):
    return [read(case['source'] / name)['outputs'][0] for name in
            ['expected-auto-update-string.json', 'expected-auto-update.json']]


def check_text_file_info(replies):
    imports = [owner for _, reply in replies for owner, port in ports(reply)
               if owner.get('status') == 'SUCCEEDED' and port.get('port') == 0
               and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import']
    assert len(imports) >= 2, 'TEXT_FILE_INFO_STAGES_MISSING'
    assert len({owner['node']['node_id'] for owner in imports}) == 1, 'TEXT_FILE_INFO_IMPORT_RECREATED'
    before, after = [owner['configuration']['readback']['source'] for owner in [imports[0], imports[-1]]]
    assert before.get('file_info') == 'Абсолютный путь, Время модификации', 'TEXT_FILE_INFO_ABSOLUTE_MISSING'
    assert after.get('file_info') == 'Относительный путь, Время модификации', 'TEXT_FILE_INFO_RELATIVE_MISSING'
    assert before.get('source_path') == after.get('source_path'), 'TEXT_FILE_INFO_SOURCE_CHANGED'


def check_text_parallel(replies):
    imports = [owner for _, reply in replies for owner, port in ports(reply)
               if owner.get('status') == 'SUCCEEDED' and port.get('port') == 0
               and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import']
    assert len(imports) >= 2, 'TEXT_PARALLEL_STAGES_MISSING'
    assert len({owner['node']['node_id'] for owner in imports}) == 1, 'TEXT_PARALLEL_IMPORT_RECREATED'
    before, after = [owner['configuration']['readback']['source'] for owner in [imports[0], imports[-1]]]
    assert before.get('parallel_processing') is False, 'TEXT_PARALLEL_SEQUENTIAL_MISSING'
    assert after.get('parallel_processing') is True and after.get('max_threads') == '2', 'TEXT_PARALLEL_TWO_THREADS_MISSING'
    assert before.get('source_path') == after.get('source_path'), 'TEXT_PARALLEL_SOURCE_CHANGED'
    assert all(source.get('file_info') == 'Имя файла' for source in [before, after]), 'TEXT_PARALLEL_FILENAME_MISSING'


def excel_imports(replies):
    return [owner for _, reply in replies for owner, port in ports(reply)
            if owner.get('status') == 'SUCCEEDED' and port.get('port') == 0
            and owner.get('configuration', {}).get('readback', {}).get('kind') == 'excel_import']


def check_excel_multi(replies, directory):
    imports = excel_imports(replies)
    assert len(imports) >= 2, 'EXCEL_MULTI_STAGES_MISSING'
    assert len({owner['node']['node_id'] for owner in imports}) == 1, 'EXCEL_MULTI_IMPORT_RECREATED'
    first, last = [owner['configuration']['readback']['source'] for owner in [imports[0], imports[-1]]]
    assert first.get('source_path') == directory + '/sales-a.xlsx｜' + directory + '/sales-b.xlsx', 'EXCEL_MULTI_LIST_ORDER'
    assert last.get('source_path') == directory + '/sales-*.xlsx', 'EXCEL_MULTI_NATIVE_MASK_MISSING'
    assert all(s.get('parallel_processing') is False and s.get('sheet') == 'Data' for s in [first, last]), 'EXCEL_MULTI_SEQUENTIAL_SHEET'


def check_excel_parallel(replies, directory):
    imports = excel_imports(replies)
    assert imports, 'EXCEL_PARALLEL_IMPORT_MISSING'
    assert len({owner['node']['node_id'] for owner in imports}) == 1, 'EXCEL_PARALLEL_IMPORT_RECREATED'
    source = imports[-1]['configuration']['readback']['source']
    assert source.get('source_path') in [directory + '/sales-a.xlsx｜' + directory + '/sales-b.xlsx', directory + '/sales-b.xlsx｜' + directory + '/sales-a.xlsx',
                                         directory + '/sales-*.xlsx'], 'EXCEL_PARALLEL_SOURCES'
    assert source.get('parallel_processing') is True and source.get('max_threads') == '2', 'EXCEL_PARALLEL_TWO_THREADS_MISSING'


def check_text_multi_file_list(replies):
    imports = [(owner, port) for _, reply in replies for owner, port in ports(reply)
               if owner.get('status') == 'SUCCEEDED'
               and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import']
    assert imports, 'TEXT_LIST_IMPORT_RECEIPT_MISSING'
    assert len({owner['node']['node_id'] for owner, _ in imports}) == 1, 'TEXT_LIST_IMPORT_RECREATED'
    source = imports[-1][0]['configuration']['readback']['source']
    assert [Path(p).name for p in source['source_path'].split('｜')] == ['sales_2026-02.csv', 'sales_2026-01.csv'], 'TEXT_LIST_SOURCE_ORDER'
    assert source.get('file_info') == 'Имя файла' and source.get('parallel_processing') is False, 'TEXT_LIST_SERVICE_SETTINGS'


def check_text_mask(replies, mask):
    # Native editable combos show literals after editing and these labels after
    # reopen (the same aliases as text-import-procedure's saved-format check).
    displays = dict(delimiter={';': 'Точка с запятой'}, text_qualifier={'"': 'Двойная кавычка (")'},
                    decimal_separator={'.': 'Точка (.)'})
    format_values = lambda value: {k: displays.get(k, {}).get(v, v) for k, v in value.items()}
    imports = [owner for _, reply in replies for owner, port in ports(reply)
               if owner.get('status') == 'SUCCEEDED' and port.get('port') == 0
               and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import']
    assert imports, 'TEXT_MASK_IMPORT_MISSING'
    saved = imports[0]['configuration']['readback']
    for owner in imports:
        current = owner['configuration']['readback']
        assert owner['node']['node_id'] == imports[0]['node']['node_id'], 'TEXT_MASK_IMPORT_RECREATED'
        assert current['source']['source_path'] == mask, 'TEXT_MASK_NATIVE_MASK_MISSING'
        assert current['source'].get('file_info') == 'Имя файла' and current['source'].get('parallel_processing') is False, 'TEXT_MASK_SERVICE_SETTINGS'
        assert all(current[k] == saved[k] for k in ['source', 'columns', 'output_mapping']), 'TEXT_MASK_SETTINGS_CHANGED'
        assert format_values(current['format']) == format_values(saved['format']), 'TEXT_MASK_FORMAT_CHANGED'


TEXT_FOLDERS = ('transactions', 'customers', 'accounts', 'beneficiaries', 'devices', 'risk_reference')


def folder_source_metrics(events):
    # Metric only (LAB-1468 stage 0: 8 refused folder/mask lookups on base).
    calls = [e.get('part', {}) for _, e in events if e.get('type') == 'tool_use']
    def refused(call):
        state = call.get('state', {})
        path = str((state.get('input') or {}).get('path', ''))
        text = str(state.get('output') or state.get('error') or '')
        return '"status":"SUCCEEDED"' not in text and (path.endswith('/') or '*' in path or not re.search(r'\.[^./]{1,8}$', path))
    return dict(folder_source_refusals=sum(refused(c) for c in calls if str(c.get('tool', '')).endswith('dock_storage_source')),
                storage_list_calls=sum(str(c.get('tool', '')).endswith('dock_storage_list') for c in calls))


def check_text_folder_masks(replies, source_dir, data, expected, node_binary='node'):
    # One Import per folder: the native mask for 2+ CSVs, the exact file for one.
    reads = {}
    for _, reply in replies:
        for owner, port in ports(reply):
            config = owner.get('configuration', {}).get('readback', {})
            if owner.get('status') != 'SUCCEEDED' or config.get('kind') != 'text_import' or port.get('port') != 0: continue
            parent, _, _ = config.get('source', {}).get('source_path', '').rpartition('/')
            root, _, folder = parent.rpartition('/')
            if root == source_dir: reads.setdefault(folder, []).append((owner, port, config))
    assert sorted(reads) == sorted(TEXT_FOLDERS), 'TEXT_FOLDER_IMPORTS: ' + ','.join(sorted(reads))
    tables, nodes = [], set()
    for folder in TEXT_FOLDERS:
        csvs = sorted(f.name for f in (data / folder).glob('*.csv'))
        want = source_dir + '/' + folder + '/' + ('*.csv' if len(csvs) > 1 else csvs[0])
        identities = {owner['node']['node_id'] for owner, _, _ in reads[folder]}
        assert len(identities) == 1, 'TEXT_FOLDER_IMPORT_RECREATED: ' + folder
        nodes |= identities
        owner, port, config = reads[folder][-1]
        assert config['source']['source_path'] == want, 'TEXT_FOLDER_SOURCE: ' + folder
        assert port_path(owner, port), 'TEXT_FOLDER_PORT_INVALID: ' + folder
        stage = next(o for o in expected['outputs'] if o['output_node_label'] == folder)
        # The task asks for fields, types and row counts; a short sample is a
        # valid read. Cold always matches every row of all six outputs.
        assert port.get('row_count') == len(stage['rows']), 'TEXT_FOLDER_ROW_COUNT: ' + folder
        assert [(c.get('name'), c.get('type')) for c in port.get('schema', [])] == [
            (c['name'], c['type']) for c in stage['columns']], 'TEXT_FOLDER_SCHEMA: ' + folder
        if port.get('sample_complete') is not True: continue
        tables.append(dict(actual=dict(node=owner['node'], type='imports.text', label=config.get('node_title', {}).get('label'),
                                       output_port=0, data=port), expected=stage))
    assert len(nodes) == len(TEXT_FOLDERS), 'TEXT_FOLDER_IMPORT_SHARED'
    if not tables: return
    # The same typed full-table matcher as cold: fields, types, rows per Import.
    result = subprocess.run([str(node_binary), '--input-type=module', '-e', """
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {matchExpectedOutputs}=await import(pathToFileURL(process.argv[1]));
for(const stage of JSON.parse(readFileSync(0,'utf8')))
    matchExpectedOutputs([stage.actual],[stage.expected]);
""", str(REPO / 'scripts/node-acceptance/expected-outputs.mjs')],
        input=json.dumps(tables), text=True, capture_output=True, timeout=60)
    assert result.returncode == 0, 'TEXT_FOLDER_PORT_VALUES: ' + result.stderr[:2000]


def check_read_turns(profile, folder, kind):
    turns = [event for _, event in records(folder / 'turns.jsonl')]
    assert [(t['turn'], t['event']) for t in turns] == [(1, 'submitted'), (1, 'completed'), (2, 'submitted'), (2, 'completed')], 'READ_TURN_BOUNDARIES'
    assert len({t['cli_pid'] for t in turns}) == 1 and len({t['sessionID'] for t in turns if t['sessionID']}) == 1, 'READ_TURN_SESSION_CHANGED'
    boundary = turns[2]['at']
    events = [(str(log), line, event) for log in profile.rglob('execution-events.jsonl') for line, event in records(log)]
    def after(event):
        return datetime.fromisoformat(event['recorded_at'].replace('Z', '+00:00')).timestamp() >= boundary
    requests = {e['operation_id']: e['request'] for _, _, e in events if e.get('phase') == 'node_apply_prepared'}
    reads = [(path, line, e) for path, line, e in events if e.get('phase') == 'node_checkpoint' and after(e)
             and requests.get(e['operation_id'], {}).get('mode') == 'read_existing_output'
             and e.get('result', {}).get('status') == 'SUCCEEDED']
    target_type = 'programming.javascript' if kind == 'read-wait-running' else 'transform.filter_data'
    reads = [(p, n, e) for p, n, e in reads if requests[e['operation_id']]['target']['type'] == target_type]
    assert reads, 'READ_SECOND_TURN_SNAPSHOT_MISSING'
    path, line, read = reads[-1]
    node, execution = read['result']['node'], read['result']['execution']['execution_id']
    target_operations = {op for op, request in requests.items() if request['target']['type'] == target_type}
    assert not any(after(e) and e.get('operation_id') in target_operations and e.get('phase') == 'node_apply_prepared'
                   and e['request'].get('finish') == 'execute' for _, _, e in events), 'READ_SECOND_TURN_EXECUTE_REQUEST'
    assert not any(after(e) and e.get('operation_id') in target_operations and e.get('phase') == 'node_step_prepared'
                   and e.get('action', {}).get('verb') == 'execute_graph_node' for _, _, e in events), 'READ_SECOND_TURN_EXECUTE'
    runtime_ids = {e['session_id'] for _, _, e in events if e.get('operation_id') in target_operations}
    assert len(runtime_ids) == 1, 'READ_RUNTIME_CHANGED'
    proof = dict(kind=kind, execution_id=execution, node=node, journal=path, line=line, turns=turns)
    if kind == 'read-no-rerun':
        assert any(not after(e) and e.get('phase') == 'node_checkpoint'
                   and e.get('result', {}).get('execution', {}).get('execution_id') == execution
                   and e['result'].get('status') == 'SUCCEEDED' for _, _, e in events), 'READ_EXECUTION_CHANGED'
    else:
        assert turns[2].get('native_execution', {}).get('execution_id') == execution, 'READ_NATIVE_EXECUTION_CHANGED'
        def snapshots(value):
            if isinstance(value, dict):
                if value.get('verified') is True and isinstance(value.get('processes'), list): yield value
                for child in value.values(): yield from snapshots(child)
            elif isinstance(value, list):
                for child in value: yield from snapshots(child)
        pending = []
        for p, n, e in events:
            if not after(e) or e.get('operation_id') not in target_operations: continue
            for snapshot in snapshots(e):
                ctx = snapshot.get('node_context', {})
                if not ctx.get('verified') or any(ctx.get(k) != node[k] for k in ['document_id', 'workflow_id', 'node_id']): continue
                for process in snapshot['processes']:
                    group = process.get('process_id', '').split('.')[0]
                    progress = process.get('progress_state', {})
                    if execution == node['document_id']+':'+str(snapshot.get('root_id'))+':'+group and progress.get('verified') is True and progress.get('source') == 'native_progress_record' and progress.get('state') in ['not_started','running','not_responding']:
                        pending.append(dict(journal=p, line=n, process_id=process['process_id']))
        assert pending, 'READ_SAME_EXECUTION_PENDING_NOT_OBSERVED'
        proof['pending'] = pending
    write(folder / 'read-turn-proof.json', proof)
    return execution


def model_replies(events):
    replies = []
    for n, event in events:
        state = event.get('part', {}).get('state', {})
        if event.get('type') != 'tool_use' or state.get('status') != 'completed': continue
        try: reply = json.JSONDecoder().raw_decode(state.get('output', ''))[0]
        except (ValueError, TypeError): continue
        if isinstance(reply, dict): replies.append((n, reply))
    return replies


def reference_replies(events, replies, spec, package):
    note_lines = {line for line, event in events
                  if event.get('part', {}).get('tool') == 'loginom_dock_scenario_notes'}

    def comment_digest(comment):
        if (not isinstance(comment, dict) or not isinstance(comment.get('text'), str)
                or comment.get('text_truncated') is not False):
            return None
        text = comment['text']
        if comment.get('text_length') != len(text.encode('utf-16-le', errors='surrogatepass')) // 2:
            return None
        try:
            digest = hashlib.sha256(text.encode('utf-8')).hexdigest()
        except UnicodeEncodeError:
            return None
        return dict(node_id=comment.get('node_id'), text_length=comment['text_length'],
                    text_truncated=False, text_sha256=digest)

    result = []
    for line, reply in replies:
        record = dict(line=line, operation_id=reply.get('operation_id'),
                      save_requested=reply.get('action_key') in ('package.save_checkpoint', 'package.save_as'),
                      save_confirmed=save_confirmed(spec, reply, package))
        output = reply.get('output')
        # The durable journal removes note text. Keep only the observed text's
        # digest and bind it to the journal receipt in the phase audit.
        if (line in note_lines and reply.get('action_key') == 'scenario.notes'
                and reply.get('status') == 'SUCCEEDED' and reply.get('cleanup_complete') is True
                and isinstance(output, dict) and output.get('action') in ('comment_set', 'read')):
            notes = {key: output.get(key) for key in ('document_id', 'workflow_id', 'action', 'package_saved')}
            if output['action'] == 'comment_set':
                notes['comment'] = comment_digest(output.get('comment'))
            elif isinstance(output.get('comments'), list):
                notes['comments'] = [comment_digest(row) for row in output['comments']]
            record['notes'] = notes
        result.append(record)
    return result


def check_node_delete(events, refused):
    # Every model deletion reply, including tool errors, is part of the verdict.
    deletes = []
    for _, event in events:
        part = event.get('part', {})
        if event.get('type') != 'tool_use' or part.get('tool') != 'loginom_dock_node_delete': continue
        state = part.get('state', {})
        try: reply = json.JSONDecoder().raw_decode(state.get('output') or state.get('error') or '')[0]
        except (ValueError, TypeError): reply = {}
        if state.get('status') in ('completed', 'error'): deletes.append(reply if isinstance(reply, dict) else {})
    assert deletes, 'NODE_DELETE_NOT_REQUESTED'
    if refused:
        assert all(r.get('status') == 'NOT_APPLIED' and r.get('effect_possible') is False for r in deletes), 'NODE_DELETE_REFUSAL_MUTATED'
        assert any((r.get('error') or {}).get('code') == 'NODE_OPERATION_RUNNING' for r in deletes), 'NODE_DELETE_RUNNING_REFUSAL_MISSING'
    else:
        done = [r for r in deletes if r.get('status') == 'SUCCEEDED']
        assert len(done) == 1 and done[0].get('output', {}).get('status') == 'deleted', 'NODE_DELETE_NOT_VERIFIED'
        assert not any(r.get('status') == 'AMBIGUOUS' for r in deletes), 'NODE_DELETE_AMBIGUOUS'


def check_text_auto_label(replies):
    stages = [('typed.csv', 'automatic', 'typed.csv'), ('typed-update.csv', 'automatic', 'typed-update.csv'),
              ('typed-update.csv', 'custom', 'Ежедневные продажи'), ('typed.csv', 'custom', 'Ежедневные продажи'),
              ('typed-update.csv', 'custom', 'Ежедневные продажи')]
    index, node = 0, None
    for _, reply in replies:
        if reply.get('status') != 'SUCCEEDED': continue
        config = reply.get('configuration', {}).get('readback', {})
        if config.get('kind') != 'text_import': continue
        title = config.get('node_title', {})
        actual = (Path(config.get('source', {}).get('source_path', '')).name, title.get('mode'), title.get('label'))
        if index < len(stages) and actual == stages[index]:
            identity = reply.get('node', {}).get('node_id')
            assert identity and (node is None or identity == node), 'TEXT_AUTO_LABEL_IMPORT_CHANGED'
            node = identity
            index += 1
    assert index == len(stages), f'TEXT_AUTO_LABEL_STAGES_MISSING: {index}/{len(stages)}'


def check_text_update_ports(replies, destinations, stages, node_binary='node', *, same_node_id=False, kind='text_import'):
    assert len(destinations) == len(stages) == 2, 'TEXT_UPDATE_STAGE_COUNT'
    previous, node = -1, None
    tables = []
    for destination, stage in zip(destinations, stages):
        exports = [n for n, reply in replies if reply.get('status') == 'SUCCEEDED'
                   and reply.get('configuration', {}).get('readback', {}).get('kind') == 'text_export'
                   and reply['configuration']['readback'].get('destination') == destination]
        assert exports and exports[-1] > previous, 'TEXT_UPDATE_EXPORT_MISSING_OR_ORDER'
        reads, configured = [], {}
        for n, reply in replies:
            if n >= exports[-1]: continue
            snapshots = list(ports(reply))
            # A saved package may reopen with a new document/workflow context,
            # but its Import GUID survives. Only earlier successful readbacks
            # can identify an unconfigured read or supply its table caption.
            for owner in [reply] + [owner for owner, _ in snapshots]:
                identity = owner.get('node', {})
                config = owner.get('configuration', {}).get('readback', {})
                if owner.get('status') == 'SUCCEEDED' and identity.get('node_id') and config.get('kind') == kind:
                    configured[identity['node_id']] = config
            if n <= previous: continue
            for owner, port in snapshots:
                if owner.get('status') != 'SUCCEEDED' or port.get('port') != 0: continue
                identity = owner.get('node', {})
                config = owner.get('configuration', {}).get('readback', {})
                prior = configured.get(identity.get('node_id'), {})
                unconfigured_import = (kind == 'text_import' and identity.get('node_id')
                    and owner.get('configuration', {}).get('status') == 'not_requested'
                    and (identity['type'] == 'imports.text' if identity.get('type') else prior.get('kind') == kind))
                if (config.get('kind') == kind or unconfigured_import
                        or kind == 'javascript' and owner.get('output', {}).get('javascript_source')):
                    reads.append((n, owner, port, prior if kind == 'text_import' else config))
        assert reads, 'TEXT_UPDATE_PORT_MISSING'
        _, owner, port, config = reads[-1]
        identity = owner.get('node')
        assert identity and (node is None or (identity['node_id'] == node['node_id'] if same_node_id else identity == node)), 'TEXT_UPDATE_IMPORT_CHANGED'
        node = identity
        assert port_path(owner, port) and port.get('sample_complete') is True and port.get('row_count') == len(stage['rows']), 'TEXT_UPDATE_PORT_INCOMPLETE'
        assert [(c.get('name'), c.get('type')) for c in port.get('schema', [])] == [
            (c['name'], c['type']) for c in stage['columns']], 'TEXT_UPDATE_PORT_SCHEMA'
        tables.append(dict(actual=dict(node=identity, type=dict(javascript='programming.javascript', excel_import='imports.excel').get(kind, 'imports.text'),
            label=config.get('node_title', {}).get('label'), output_port=0, data=port), expected=stage))
        previous = exports[-1]
    # Use the same typed full-table matcher as cold, including exact numeric and
    # datetime evidence. Each stage has its own snapshot of the same node.
    result = subprocess.run([str(node_binary), '--input-type=module', '-e', """
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {matchExpectedOutputs}=await import(pathToFileURL(process.argv[1]));
for(const stage of JSON.parse(readFileSync(0,'utf8')))
    matchExpectedOutputs([stage.actual],[stage.expected]);
""", str(REPO / 'scripts/node-acceptance/expected-outputs.mjs')],
        input=json.dumps(tables), text=True, capture_output=True, timeout=60)
    assert result.returncode == 0, 'TEXT_UPDATE_PORT_VALUES: ' + result.stderr[:2000]


def rest_query_expected(case, package, initial=False):
    expected = read(case['source'] / (case['rest_query_initial'] if initial else case['expected_name']))
    fixture = read(case['source'].parent / 'fixtures/rest-variables.json')
    values = next(v for v in fixture['cases'] if v['name'] == ('initial' if initial else 'updated'))
    expected['package_path'] = package
    expected['variable_inventory'] = dict(outputs=[dict(node=dict(type='variables.user'), port=4,
        variables=[dict(v, value=values[v['name']], label_any=True) for v in fixture['variables']])],
        links=[dict(source=dict(type='variables.user'), output=4, target=dict(type='variables.to_table'), input=0, kind='variables')])
    return expected


def stage1_tree_contract(fields, document):
    """Project a frozen tree onto the native reader's ordered schema and instances."""
    schema, instances = [], []

    def node(field, parent, path):
        index = len(schema)
        kind = 'object' if field['type'] == 'container' else field['type']
        item = dict(index=index, parent=parent, path=path, name=field['name'], type=kind,
                    is_container=kind == 'object', is_array=field.get('array', False))
        item.update({k: field[k] for k in ('label', 'data_kind', 'purpose') if k in field})
        schema.append(item)
        item['children'] = [node(child, index, path + '/' + child['name'].replace('~', '~0').replace('/', '~1'))
                            for child in field.get('children', [])]
        return index

    def occurrence(index, value, parent, path, array_item=False):
        field = schema[index]
        item = dict(index=len(instances), parent=parent, schema_index=index, path=path)
        instances.append(item)
        if field['is_array'] and not array_item:
            item.update(type='array', children=[occurrence(index, v, item['index'], path + '/' + str(i), True)
                                               for i, v in enumerate(value)])
        elif field['is_container']:
            item.update(type='object', children=[
                occurrence(child, value[schema[child]['name']], item['index'], path + '/' + schema[child]['path'].rsplit('/', 1)[-1])
                for child in field['children'] if schema[child]['name'] in value])
            assert len(item['children']) == len(value), 'STAGE1_TREE_FIXTURE_FIELD'
        else:
            kind = field['type']
            item.update(type=kind, is_null=value is None, value=str(value) if kind == 'integer' and value is not None else value)
            if value is None:
                item['precision'] = 'exact_null'
            elif kind == 'integer':
                item.update(precision='exact_integer', representation='decimal_integer')
        return item['index']

    node(fields, None, '')
    occurrence(0, document, None, '')
    return dict(schema=schema, instances=instances)


def stage1_flat_tree(fields, document):
    nodes = {}
    for entry in fields:
        path = entry['path']
        parent, _, name = path.rpartition('/')
        kind = entry['type']
        array = kind.endswith(('[]', '_array'))
        kind = kind.removesuffix('[]').removesuffix('_array')
        node = {**entry, 'name': name, 'type': kind, 'array': array, 'children': []}
        nodes[path] = node
        if parent:
            nodes[parent]['children'].append(node)
    root = next(iter(nodes))
    return stage1_tree_contract(nodes[root], document[root.rsplit('/', 1)[1]])


def stage1_join_tree(tree):
    # Join's oracle stores ordered absolute paths, including schema-only nodes.
    document = {}
    containers = {'': document}
    for path, value in tree['values']:
        parent, _, name = path.rpartition('/')
        containers[parent][name] = containers[path] = copy.deepcopy(value)
    return stage1_flat_tree(tree['schema'], document)


def stage1_source_package(case, pair):
    if case.get('tree_stage1') != 'trees-calculatortree':
        return None
    seed = Path(pair) / 'trees-calculatortree.lgp'
    if not seed.is_file():
        raise ValueError('STAGE1_TREE_CALCULATOR_SEED_REQUIRED: trees-calculatortree.lgp in the pair directory')
    return seed


def expected_stage1_tree(case, package):
    name = case['tree_stage1']
    frozen = read(case['source'] / 'expected.json')
    target_type = TREE_STAGE1[name][0]

    def phase(name, tree, inputs):
        return dict(name=name, tree=tree, inputs=inputs)

    if name == 'trees-joindatatree':
        cases = frozen['cases']
        phases = [phase(key, stage1_join_tree(cases[key]['output']), list(cases[key]['inputs'].values()))
                  for key in ('r01-keep-root', 'r01-skip-root')]
        oracle = runpy.run_path(str(case['oracle']))
        manifest = read(case['source'].parents[1] / 'fixtures/manifest.json')
        sources = {}
        for file in case['input_files']:
            schema, values = oracle['read_tree'](file, manifest)
            sources[file] = stage1_join_tree(dict(schema=[dict(path=path, **field) for path, field in schema.items()],
                                                   values=list(values.items())))
    elif name == 'trees-uniontree':
        phases = [phase(key, stage1_tree_contract(run['schema'], run['values']),
                        [source['source'] for source in run['inputs']])
                  for key, run in frozen['runs'].items()]
        inputs = read(case['data'] / 'sources.json')
        oracle = runpy.run_path(str(case['oracle']))
        sources = {}
        for alias, source in inputs['sources'].items():
            schema = inputs['schemas'][source['schema']]
            values = oracle['read_source'](source, schema)
            sources[alias] = stage1_tree_contract(schema, values if schema.get('array') else values[0])
    else:
        source, result = frozen['source'], frozen['result']
        sources = {'source': stage1_flat_tree(source['schema'], source['document'])}
        phases = [phase(key, stage1_flat_tree(result['schema'], result['documents'][doc]), ['source'])
                  for key, doc in [('initial', 'initial'), ('after-edit', 'initial'), ('replacement', 'replacement')]]
    return dict(package_path=package, nodes=[dict(type=target_type)], outputs=[],
                tree_stage1=dict(scenario=name, phases=phases, sources=sources),
                tree_outputs=[dict(output_node_type=target_type, output_port=0, stage1_tree=phases[-1]['tree'])])


def expected_for(case, package, cold=False):
    if case.get('tree_stage1'):
        return expected_stage1_tree(case, package)
    src = case['source']
    if case.get('xml_case') == 'imports-xml':
        expected = read(src / 'expected.json')
        expected['outputs'][0]['output_port'] = 0
        return dict(expected, package_path=package,
                    xml_table=dict(target='imports.xml', stages=[dict(source='orders.xml')]))
    if case.get('xml_case') == 'integration-extractxml':
        reference = read(src / 'expected.json')
        target = 'integration.extract_xml'
        stages = [reference['scenarios'][mode] for mode in ('continue', 'replacement')]
        # The frozen oracle names logical fields. Native completion codes have
        # yet to be captured with a working XSD input.
        outputs = [dict(output_node_type=target, output_port=i, ordered=True, column_order='exact',
                        columns=table['columns'],
                        rows=[dict(zip((c['name'] for c in table['columns']), values)) for values in table['rows']])
                   for i, table in enumerate(stages[-1]['outputs'])]
        return dict(package_path=package, nodes=[dict(type=target)], outputs=outputs,
                    xml_table=dict(target=target, stages=stages, schema=str(case['data'] / 'order.xsd')))
    if case.get('xml_case') == 'integration-datatoxml':
        reference = read(src / 'expected.json')
        target = 'integration.data_to_xml'
        stages = [dict(source=name, mode='by_group', documents=reference['cases'][name]['by_group'])
                  for name in ('orders.csv', 'orders-replaced.csv')]
        output = dict(output_node_type=target, output_port=0, column_order='exact',
                      columns=[dict(name=name, type='string') for name in ('XML', 'ID')],
                      rows=[dict(XML=doc['xml'], ID=doc['id']) for doc in stages[-1]['documents']])
        return dict(package_path=package, nodes=[dict(type=target)], outputs=[output],
                    xml_table=dict(target=target, stages=stages, schema=str(case['data'] / 'order.xsd')))
    if case.get('xml_case') == 'exports-xml':
        expected = read(src / 'expected.json')
        file, = [f for f in expected['files'] if f['case'] == 'xml-source']
        return dict(package_path=package, nodes=expected['nodes'], outputs=[],
                    xml_export=dict(file=file, settings=expected['xml'], effects=expected['external_effects'],
                                    schema=str(case['data'] / expected['xml']['schema'])))
    if kind := case.get('datamining'):
        return dict(package_path=package, nodes=[dict(type=t) for t in ('imports.text', DATAMINING_TYPES[kind])],
                    outputs=[], datamining=kind)
    if case.get('rest_query_initial'):
        return rest_query_expected(case, package)
    if case.get('tree_only'):
        if case.get('tree_case'):
            expected = read(src / 'expected.json')['cases'][case['tree_case']]
            return dict(expected, package_path=package, tree_outputs=[expected['proposed_tree_output']])
        expected = read(src / case['expected_name'])
        assert len(expected.get('tree_outputs', [])) == 1, 'TREE_CONTRACT_COUNT'
        # The main audit consumes this legacy key; cold consumes tree_outputs.
        return dict(expected, package_path=package, proposed_tree_output=expected['tree_outputs'][0])
    if case.get('coarse_frozen'):
        return {**expected_for({**case, 'coarse_frozen': False}, package, cold=cold), 'coarse_frozen': True}
    if case.get('autocorrelation_edge'):
        approved = read(src / 'expected.json')
        if case['autocorrelation_edge'] in ['empty', 'null']:
            # Refusal text is fixed before runs: own guard (empty) or native Execute (null).
            error = (read(src / 'expected-empty.json')['execution_error'] if case['autocorrelation_edge'] == 'empty'
                     else {'text': approved['native_conventions']['null']['message']})
            return dict(package_path=package, nodes=[{'type': t} for t in ['imports.text', 'research.auto_correlation']],
                        outputs=[], execution_error=error)
        output = approved['series']['count12']
        return dict(package_path=package, nodes=[{'type': t} for t in
                    ['imports.text', 'research.auto_correlation', 'exports.text']], outputs=[output])
    if cold and case.get('cold_expected_name'):
        return expected_for({**case, 'expected_name': case['cold_expected_name'], 'cold_expected_name': None}, package)
    if case.get('factor_mode'):
        expected = read(src / 'expected.json')['cases'][case['factor_mode']]
        return dict(expected, package_path=package)
    if case.get('grouping_case'):
        stages = read(src / 'expected.json')['cases'][case['grouping_case']]['stages']
        return dict(package_path=package, nodes=[{'type': 'imports.text'}, {'type': 'transform.group_data'}, {'type': 'exports.text'}], outputs=[stages[-1]])
    if case.get('sorting_case'):
        if case['sorting_case'] == 'variant':
            return dict(read(src / 'expected-variant.json'), package_path=package,
                        sorting_mode='variant', sorting_stages=sorting_stages(case))
        return dict(package_path=package, nodes=[{'type': 'imports.text'}, {'type': 'transform.sorting'}, {'type': 'exports.text'}],
                    outputs=[sorting_stages(case)[-1]], **(dict(sorting_mode=case['sorting_case'], sorting_stages=sorting_stages(case)) if case['sorting_case'] != 'locale' else {}))
    if case.get('sampling_uniform'):
        proposal = read(src / 'expected.json')
        partition = proposal['node_type'] == 'preprocessing.data_partition'
        proposal['source'] = dict(rows=proposal['source'], row_count=len(proposal['source']))
        proposal['requested_sizes'] = dict(train=proposal['train_count'], test=proposal['test_count']) if partition else dict(sample=proposal['count'])
        proposal['group_size_rows'] = list(proposal['group_size_rows'].values()) if partition else [proposal['group_size_rows']]
        if case.get('sampling_priority'):
            proposal.update(test_priority=True, test_priority_position='both')
        return json.loads(subprocess.check_output(['node', str(REPO / 'scripts/node-acceptance/sampling-modes.mjs'),
            'expected', '/dev/stdin', 'uniform', package], input=json.dumps(proposal).encode()))
    if case.get('excel_xls_refusal'):
        return dict(package_path=package,nodes=[dict(type='imports.text',label_any=True)],outputs=[],refusal=dict(text='XLS'))
    if case.get('text_file_variable'):
        return dict(read(src / 'expected-export.json'), package_path=package)
    if case.get('excel_mode') == 'variables':
        approved = read(src / 'expected.json')
        return dict(package_path=package, nodes=[dict(type='imports.text', label_any=True), *approved['nodes']],
                    outputs=approved['excel_books'], excel_books=approved['excel_books'], excel_variables=True,
                    excel_bindings=approved['binding_inventory'])
    if case.get('excel_mode'):
        approved = read(src / 'modes/expected.json')
        formats = ['xlsx']  # LAB-1057: XLS is a pre-mutation platform refusal, not a workbook case.
        stems = {'xls':'legacy', 'numeric':'numeric', 'replace':'existing'}
        books = [dict(output_node_type='exports.excel', output_port=None, format=ext, filename=stems[case['excel_mode']]+'.'+ext,
            sheet_name='Данные', header='names', number_format=1 if case['excel_mode']=='numeric' else 0, decimal_count=2, divide_thousands=case['excel_mode']=='numeric',
            columns=[dict(c,label_any=True) for c in approved['input_columns']], rows=approved['input_rows']) for ext in formats]
        return dict(package_path=package, nodes=[dict(type='imports.text',label_any=True), *approved['nodes']], outputs=books, excel_books=books,
                    excel_case={'xls':'new', 'numeric':'numeric', 'replace':'replace-workbook'}[case['excel_mode']])
    # The owner-approved sampling envelope is separate from stock exact rows.
    if case.get('sampling_mode'):
        return json.loads(subprocess.check_output(['node', str(REPO / 'scripts/node-acceptance/sampling-modes.mjs'),
            'expected', str(src / 'modes/expected.json'), case['sampling_mode'], package]))
    # Grouping mode cycles take their stage from the independent modes oracle.
    if case.get('grouping_mode'):
        cases = json.loads(subprocess.check_output([sys.executable, '-B', str(src / 'oracle.py')]))['cases']
        return dict(package_path=package, nodes=[{'type': 'imports.text'}, {'type': 'transform.group_data'}, {'type': 'exports.text'}],
                    outputs=cases[case['grouping_mode']]['stages'][-1:] if cold else cases[case['grouping_mode']]['stages'])
    if case.get('corr_ranks'):
        expected = read(src / 'expected.json')['cases']['discrete_kendall' if case['corr_ranks']=='discrete' else 'kendall']
        expected['package_path'] = package
        return expected
    # CSV-checking oracles do not generate JSON. Their cold fixtures are separate.
    if case.get('expected_name'):
        expected = read(src / case['expected_name'])
        if case['expected_name'] == 'expected-age-pressure.json':
            expected['outputs'].reverse()  # One final CSV; cold still checks both tables.
    elif re.fullmatch(r'n(?:1[3-9]|20)', src.name) or case['prompt'].name == 'task.md' or src.name == 'p24':
        expected = read(src / ('expected-demo.json' if (src / 'expected-demo.json').exists() else 'expected.json'))
    else:
        expected = json.loads(subprocess.check_output([sys.executable, '-B', str(src / 'oracle.py'), package]))
    if 'outputs' not in expected:
        expected = dict(package_path=expected['package_path'], nodes=expected['nodes'],
                        outputs=[{k: v for k, v in expected.items() if k not in ['package_path', 'nodes']}])
    if case.get('colunion_output_indices') is not None:
        expected['outputs'] = [expected['outputs'][i] for i in case['colunion_output_indices']]
    if case.get('logreg_kfold'):
        expected['logreg_kfold'] = True
    if case.get('logreg_normalization'):
        expected['logreg_normalization'] = True
    if case.get('reform_cache'):
        expected['reform_cache'] = read(src / 'expected-cache-settings.json')
    if case.get('linreg_forward'):
        # C1's mathematical oracle omits presentation labels. Bind the three
        # intrinsic labels from linregression-output.mjs; keep all numeric
        # types, names, IDs, rows and tolerances exactly as approved.
        labels = {'Y_rergession': 'Y|Регрессия', 'Name': 'Имена входных полей', 'Y_coefficients': 'Y|Коэффициенты'}
        for output in expected['outputs']:
            for column in output['columns']:
                if column['name'] in labels: column['label'] = labels[column['name']]
    expected['package_path'] = package
    return expected


def cold_columns_by_name(expected, scenario):
    if scenario not in COLD_COLUMNS_BY_NAME_SCENARIOS: return expected
    return {**expected, 'outputs': [{**output, 'column_order': 'any'} for output in expected['outputs']]}


def bind_source_dir(value, source_dir):
    # {{SOURCE_DIR}} in expected is the concrete server directory of the
    # delivered sources. Without one, refuse instead of comparing the literal.
    if isinstance(value, dict): return {k: bind_source_dir(v, source_dir) for k, v in value.items()}
    if isinstance(value, list): return [bind_source_dir(v, source_dir) for v in value]
    if isinstance(value, str) and '{{SOURCE_DIR}}' in value:
        assert isinstance(source_dir, str) and source_dir.strip('/'), 'EXPECTED_SOURCE_DIR_MISSING'
        return value.replace('{{SOURCE_DIR}}', source_dir.rstrip('/'))
    return value


def logreg_kfold_receipts(replies, profile):
    # Public tool output can omit readback to fit its response budget. Audit
    # the full native checkpoint from this run as well; never synthesize it.
    return [o for _, o in replies] + [event['result']
        for log in profile.rglob('execution-events.jsonl') for _, event in records(log)
        if event.get('phase') == 'node_checkpoint' and event.get('action_key') == 'node.apply'
        and event.get('result', {}).get('status') == 'SUCCEEDED'
        and event['result'].get('configuration', {}).get('readback', {}).get('kind') == 'log_regression']


def logreg_normalization_exports(destinations):
    assert len(destinations) == 2, 'LOGREG_NORMALIZATION_TWO_EXPORTS_REQUIRED'
    return (f'{destinations[0]} — итоговый прогноз порта 0 после стандартизации; '
            f'{destinations[1]} — полная таблица коэффициентов порта 1 той же нормализованной модели. '
            'Выгрузи оба CSV до Save/reopen. Прогноз без нормализации покажи чтением порта узла.')


def save_confirmed(case, receipt, package):
    if not isinstance(package, str) or not package or not isinstance(receipt, dict):
        return False
    if receipt.get('status') != 'SUCCEEDED' or receipt.get('action_key') not in ['package.save_checkpoint', 'package.save_as']:
        return False
    output = receipt.get('output')
    if not isinstance(output, dict):
        return False
    if output.get('save_completed') is True:
        package_ref = output.get('package_ref')
        if package_ref is not None and not isinstance(package_ref, dict):
            return False
        bound = False
        if 'path' in output:
            if output.get('path') != package:
                return False
            bound = True
        if isinstance(package_ref, dict):
            if 'kind' in package_ref and package_ref.get('kind') != 'package':
                return False
            if 'path' in package_ref:
                if package_ref.get('path') != package:
                    return False
                bound = True
            if 'active_identity' in package_ref:
                if package_ref.get('active_identity') != package:
                    return False
                bound = True
        return bound
    # The verified save_as v2 receipt has no save_completed field (LAB-1298).
    # Require the complete reopened path identity in every scenario.
    return (receipt.get('action_key') == 'package.save_as'
            and receipt.get('action_revision') == '2' and receipt.get('phase') == 'verified'
            and receipt.get('cleanup_complete') is True and output.get('reopened') is True
            and output.get('package_ref') == dict(kind='package', path=package, active_identity=package))


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    start = commands.add_parser('start')
    start.add_argument('--head', required=True)
    start.add_argument('--scenarios', required=True)
    start.add_argument('--pair', type=Path, required=True)
    start.add_argument('--build', type=Path)
    start.add_argument('--prepare-only', action='store_true', help='Prepare/verify the build without starting Loginom or the model')
    start.add_argument('--cases', type=Path, help='Private external task/expected/oracle/data case directory')
    start.add_argument('--cold', action='store_true')
    start.add_argument('--viewport', choices=['1024x633', '1366x633', '1280x665', '1280x800', '1920x945'], default='1280x800')
    start.add_argument('--case-root', type=Path, help='Private external task.md/expected.json/case.json fixtures; oracle is never sent')
    start.add_argument('--host-load-max', type=float, default=10)
    start.add_argument('--spacing', type=float, default=60)
    start.add_argument('--role', choices=['worker', 'reviewer'], default='worker')
    start.add_argument('--model', default=MODEL)
    start.add_argument('--variant', default=None)
    start.add_argument('--build-sha256', default=None)
    start.add_argument('--expected-url', default=None)
    start.add_argument('--batch-budget-seconds', type=int, default=85 * 60)
    start.add_argument('--model-timeout', type=int, default=None)
    start.add_argument('--out', type=Path)
    wait = commands.add_parser('wait')
    wait.add_argument('directory', type=Path)
    wait.add_argument('--timeout', type=float, required=True)
    worker = commands.add_parser('_worker', help=argparse.SUPPRESS)
    worker.add_argument('directory', type=Path)
    args = parser.parse_args(argv)
    for key in ['host_load_max', 'spacing', 'timeout']:
        value = getattr(args, key, 0)
        if not math.isfinite(value) or value < 0:
            parser.error(key.replace('_', '-') + ' must be finite and nonnegative')
    if getattr(args, 'command', None) == 'start':
        if not (60 <= args.batch_budget_seconds <= 28800):
            parser.error('batch-budget-seconds must be between 60 and 28800')
        if args.model_timeout is not None and not (60 <= args.model_timeout <= 7200):
            parser.error('model-timeout must be between 60 and 7200')
        if args.variant is None:
            if args.model == MODEL and VARIANT:
                args.variant = VARIANT
            elif args.model in SUPPORTED_MODELS:
                args.variant = SUPPORTED_MODELS[args.model][2]
            else:
                args.variant = ''
    return args


def load_ready(load, maximum):
    return all(math.isfinite(v) and v <= maximum for v in load[:2])


def summary(report):
    rows = ['SHA: ' + report['head'] + '; tree: ' + report['tree'] + '; sourceDirty=' + str(report.get('metadata', {}).get('sourceDirty', 'unverified')).lower(),
            '| сценарий | итог | CSV | Save | cold | cleanup | port-read | путь | load на старте |',
            '|---|---|---|---|---|---|---|---|---|']
    for r in report['runs']:
        load = r.get('start_load', [])
        outcome = ('подготовка' if r.get('status') == 'NOT_RUN' and r.get('reason') == 'PREPARE_ONLY' else
                   'не запущен (бюджет пакета)' if r.get('status') == 'NOT_RUN' else r.get('status', 'RUNNING'))
        rows.append('| ' + ' | '.join([r['scenario'], outcome,
                    *[r.get(k, '—') for k in ['csv', 'save', 'cold', 'cleanup', 'port-read', 'read-path']],
                    '/'.join(f'{v:.2f}' for v in load[:2]) or '—']) + ' |')
    for r in report['runs']:
        if r.get('d76'):
            rows.append(f"\nD76 {r['scenario']}: negative_zero={r['d76']['negative_zero']}; "
                        f"midnight_date={r['d76']['midnight_date']}")
        if r.get('dataset-cleanup'):
            rows.append('\nD87 ' + r['scenario'] + ': ' + r['dataset-cleanup'])
        if r.get('status') == 'FAIL':
            rows.append(f"\nFAIL {r['scenario']}: {r.get('failure_class')}; {r.get('detail')}; "
                        f"журнал: {r.get('location')}; load при отказе: {r.get('failure_load')}; "
                        f"профиль: {r.get('profile')}")
    timings = report.get('phase_timings', [])
    if timings:
        rows += ['\n| сценарий | фаза | queue, с | выполнение, с |', '|---|---|---|---|']
        now = time.time()
        for t in timings:
            end = t.get('finished', now)
            queue = t.get('queue_seconds', (t['started'] if t['started'] is not None else end) - t['queued'])
            duration = t.get('duration_seconds', end - t['started'] if t['started'] is not None else 0)
            rows.append(f"| {t['scenario'] or '—'} | {t['name']} | {queue:.1f} | {duration:.1f} |")
    return '\n'.join(rows) + '\n'


def csv_delimiter(path):
    text = path.read_text(encoding='utf-8-sig')
    try:
        return csv.Sniffer().sniff(text[:8192], delimiters=',;\t').delimiter
    except csv.Error:
        # A single-column CSV has no delimiter to infer.
        if not any(char in text for char in ',;\t'): return ','
        raise


def check_text_file_variable(replies, events, destinations):
    """Both dates come from one Export whose filename stays bound to ReportFile."""
    assert len(destinations) == 2, 'TEXT_FILE_VARIABLE_STAGE_COUNT'
    stages = []
    for destination in destinations:
        matches = [(n, o) for n, o in replies if o.get('status') == 'SUCCEEDED' and o.get('execution', {}).get('status') == 'completed'
                   and o.get('configuration', {}).get('readback', {}).get('kind') == 'text_export'
                   and o['configuration']['readback'].get('destination') == destination
                   and o['configuration']['readback'].get('file_name_variable') == dict(kind='variable', name='ReportFile')
                   and any(f.get('destination') == destination and f.get('bytes', 0) > 0 for f in o.get('output', {}).get('file_artifacts', []))]
        assert matches, 'TEXT_FILE_VARIABLE_EXPORT_MISSING:' + destination
        stages.append(matches[0])
    (first, a), (second, b) = stages
    assert first < second and a['node'] == b['node'], 'TEXT_FILE_VARIABLE_SAME_NODE'
    assert all(o['configuration']['readback'].get('destination_check', {}).get('existed') is False
               and o['configuration']['readback']['destination_check'].get('overwrite') == 'reject' for o in (a, b)), 'TEXT_FILE_VARIABLE_REJECT_POLICY'
    exports = {o['node']['node_id'] for _, o in replies if o.get('configuration', {}).get('readback', {}).get('kind') == 'text_export'}
    assert exports == {a['node']['node_id']}, 'TEXT_FILE_VARIABLE_SECOND_EXPORT'
    requests = [event.get('part', {}).get('state', {}).get('input', {}) for _, event in events
                if event.get('type') == 'tool_use' and event.get('part', {}).get('tool') == 'loginom_dock_node_apply'
                and event.get('part', {}).get('state', {}).get('input', {}).get('target', {}).get('type') == 'exports.text']
    assert requests and not any('destination' in (r.get('parameters') or {}) for r in requests), 'TEXT_FILE_VARIABLE_LITERAL_DESTINATION'


def check_text_export_encodings(replies, destinations):
    exports = []
    for destination, encoding in zip(destinations, [1251, 65001]):
        matches = []
        for line, reply in replies:
            if reply.get('action_key') == 'operation.inspect':
                reply = reply.get('output', {}).get('outcome', {})
            configuration = reply.get('configuration', {})
            readback = configuration.get('readback', {})
            if (reply.get('status') == 'SUCCEEDED' and configuration.get('status') == 'applied'
                    and readback.get('kind') == 'text_export' and readback.get('destination') == destination
                    and readback.get('settings', {}).get('encoding') == encoding
                    and any(f.get('destination') == destination for f in reply.get('output', {}).get('file_artifacts', []))):
                matches.append((line, readback))
        assert matches, 'TEXT_EXPORT_ENCODING_READBACK_MISSING'
        exports.append(matches[0])
    assert len(destinations) == len(exports) == 2, 'TEXT_EXPORT_ENCODING_COUNT'
    assert exports[0][0] < exports[1][0], 'TEXT_EXPORT_ENCODING_ORDER'
    assert exports[0][1]['node'] == exports[1][1]['node'], 'TEXT_EXPORT_ENCODING_NODE_CHANGED'


def export_null_marker(events, destination):
    # Requests identify the exact export file. Existing-node patches can retain
    # omitted settings, so only the final UI readback of the same nonempty
    # operation_id is authoritative.
    readbacks = {}
    def collect(value):
        if isinstance(value, dict):
            configuration = value.get('configuration', {})
            if (value.get('status') == 'SUCCEEDED' and configuration.get('status') == 'applied'
                    and configuration.get('readback', {}).get('kind') == 'text_export'
                    and value.get('operation_id')):
                readbacks[value['operation_id']] = configuration['readback']
            for item in value.values(): collect(item)
        if isinstance(value, list):
            for item in value: collect(item)
    for _, event in events:
        state = event.get('part', {}).get('state', {})
        if event.get('type') != 'tool_use' or state.get('status') != 'completed': continue
        try: collect(json.JSONDecoder().raw_decode(state.get('output', ''))[0])
        except (ValueError, TypeError): continue
    found, marker, node = False, None, None
    for _, event in events:
        part = event.get('part', {})
        state = part.get('state', {})
        request = state.get('input', {})
        if (event.get('type') != 'tool_use' or part.get('tool') != 'loginom_dock_node_apply'
                or state.get('status') != 'completed' or request.get('target', {}).get('type') != 'exports.text'
                or request.get('finish') == 'close'): continue
        parameters = request.get('parameters', {})
        readback = readbacks.get(request.get('operation_id'), {})
        if request.get('target', {}).get('kind') == 'new':
            if parameters.get('destination') != destination: continue
            settings = {} if 'null_marker' in parameters or readback.get('destination') != destination else readback.get('settings', {})
            # An omitted marker is the product default, confirmed only by this
            # operation's readback for the same file.
            found = 'null_marker' in parameters or 'null_marker' in settings
            marker = parameters['null_marker'] if 'null_marker' in parameters else settings.get('null_marker')
            node = readback.get('node')
        elif ((readback.get('destination') or parameters.get('destination')) == destination
              or node is not None and request.get('target', {}).get('ref') == node):
            if readback.get('destination') not in [None, destination]:
                # A verified move to another file does not rewrite the earlier
                # file's marker. Stop following that node for this destination.
                node = None
                continue
            settings = readback.get('settings', {})
            found = readback.get('destination') == destination and 'null_marker' in settings
            marker, node = settings.get('null_marker'), readback.get('node', node)
    assert found, 'CSV_NULL_MARKER_MISSING: explicit export marker or a SUCCEEDED readback with the same operation_id required for ' + str(destination)
    assert isinstance(marker, str) and marker in ['', '?', 'null', 'NULL'], 'CSV_NULL_MARKER_UNSUPPORTED'
    return marker


def json_ast(text):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result: raise ValueError('Duplicate JSON key')
            result[key] = value
        return result
    def reject(value): raise ValueError('Nonfinite JSON')
    def typed(value):
        if value is None: return ('null',)
        if isinstance(value, bool): return ('boolean', value)
        if isinstance(value, (int, Decimal)): return ('number', Decimal(value))
        if isinstance(value, str): return ('string', value)
        if isinstance(value, list): return ('array', tuple(typed(v) for v in value))
        return ('object', tuple((k, typed(v)) for k, v in sorted(value.items())))
    return typed(json.loads(text, parse_float=Decimal, object_pairs_hook=pairs, parse_constant=reject))


def check_csv(path, expected, header='names', *, column_order=None, null_marker='', scenario_name=None, d76=None,
              export_events=(), destination=None):
    delimiter = csv_delimiter(path)
    rows = list(csv.reader(io.StringIO(path.read_text(encoding='utf-8-sig')), delimiter=delimiter))
    columns = expected['columns']
    # v040-c8-filetime: same shape rule as expected-outputs.mjs comparison 'present'.
    assert all(col.get('comparison') != 'present' or col['type'] == 'datetime'
               and not any(k in col for k in ['types', 'tolerance', 'category_labels_any', 'name_any'])
               and all(row[col['name']] is True for row in expected['rows']) for col in columns), 'EXPECTED_COMPARISON_INVALID'
    infer_marker = null_marker is None and any(row[col['name']] is None for row in expected['rows'] for col in columns)
    if infer_marker:
        null_marker = export_null_marker(export_events, destination)
        assert not any(row[col['name']] is not None and str(row[col['name']].get('value') if col['type'] == 'variant' and isinstance(row[col['name']], dict) else row[col['name']]) == null_marker
                       for row in expected['rows'] for col in columns), 'CSV_NULL_MARKER_COLLISION'
    elif null_marker is None:
        null_marker = ''
    has_header = expected.get('header', True)
    assert isinstance(has_header, bool), 'INVALID_CSV_HEADER'
    if has_header:
        assert rows and len(rows[0]) == len(set(rows[0])) == len(columns), 'CSV_COLUMN_ORDER'
    data_rows = rows[1:] if has_header else rows
    assert all(len(row) == len(columns) for row in data_rows), 'CSV_ROW_WIDTH'
    assert len(data_rows) == len(expected['rows']), 'CSV_ROW_COUNT'

    def limitation(value, col, target):
        # Owner-approved D76 forms are code-owned: both for types300; midnight_date
        # also for date-time-formats (LAB-1101) and date-time-parts/week
        # (owner decision d76-date-time-parts; port/cold retain exact values)
        # and tree-to-table-typed (owner decision d76-tree-to-table, LAB-1699).
        # LAB-1153: CrossTable permits only omission of exactly zero time.
        if scenario_name not in D76_SCENARIOS + ('crosstable-datetime',): return None
        if (scenario_name == 'types300' and col['type'] == 'real' and isinstance(target, (int, float)) and target == 0
                and math.copysign(1, target) < 0 and value == '0'):
            return 'negative_zero'
        if col['type'] == 'datetime' and isinstance(target, str):
            goal = datetime.fromisoformat(target)
            if (goal.hour == goal.minute == goal.second == 0
                    and (goal.microsecond != 0 if scenario_name in D76_SCENARIOS else goal.microsecond == 0)
                    and value == goal.date().isoformat()):
                return 'midnight_date'
        return None

    def equal(value, col, target):
        if col.get('comparison') == 'present':
            if value == null_marker or not value.strip(): return False
            try: datetime.fromisoformat(value)
            except ValueError: return False
            return re.match(r'\d{4}-\d{2}-\d{2}', value) is not None
        if target is None: return value == null_marker
        if infer_marker and value == null_marker: return False
        if col.get('comparison') == 'json_ast':
            try: return json_ast(value) == json_ast(target)
            except (ValueError, TypeError): return False
        if col.get('comparison') == 'rest_echo':
            oracle = runpy.run_path(str(REPO / 'docs/node-development/nodes/integration-restrequest/acceptance/modes/oracle.py'))
            return oracle['matches_echo'](value, target)
        if limitation(value, col, target): return True
        if col['type'] == 'real' and isinstance(target, dict):
            # Before types300: float() of a marker dict would raise TypeError.
            # v040-nan-exact: expected {"non_finite": ...}; Loginom writes NaN as "Nan".
            # Infinity spellings are unobserved, so they fail closed like the
            # exact Table reader (table-output-values.mjs).
            spelled = {'NaN': ['nan']}
            return set(target) == {'non_finite'} and value.strip().lower() in spelled.get(target['non_finite'], [])
        if scenario_name == 'types300' and target is not None and col['type'] in ['integer', 'real']:
            try:
                if col['type'] == 'integer':
                    number = Decimal(value)
                    return number.is_finite() and number == Decimal(str(target))
                number, goal = float(value), float(target)
                return (math.isfinite(number) and math.isfinite(goal) and number == goal
                        and (goal != 0 or math.copysign(1, number) == math.copysign(1, goal)))
            except (ValueError, InvalidOperation, OverflowError): return False
        if col['type'] == 'variant':
            return isinstance(target, dict) and set(target) == {'cell_type', 'value'} and equal(value, dict(col, type=target['cell_type']), target['value'])
        if col.get('category_labels_any'): return bool(value.strip())
        if col['type'] in ['integer', 'real']:
            try:
                number = float(value.replace(',', '.'))
                goal = float(target)
                if not math.isfinite(number) or not math.isfinite(goal): return False
                tolerance = col.get('tolerance', {})
                absolute, relative = tolerance.get('abs', 0), tolerance.get('rel', 0)
                difference = abs(number - goal)
                return (difference <= max(absolute, relative * abs(goal)) if math.isfinite(difference)
                        else abs(number / 2 - goal / 2) <= max(absolute / 2, relative * (abs(goal) / 2)))
            except (ValueError, OverflowError):
                return False
        if col['type'] == 'datetime':
            # Loginom export time_format "h:mm:ss" writes a one-digit hour: 2026-11-11 1:02:03.
            value = re.sub(r'^(\d{4}-\d{2}-\d{2}[ T])(\d:)', r'\g<1>0\2', value)
            try: return datetime.fromisoformat(value) == datetime.fromisoformat(target)
            except ValueError: return False
        if isinstance(target, bool): return value.lower() == str(target).lower()
        return value == str(target)

    def matching(options, unique=False):
        # Same augmenting-path and ambiguity policy as expected-outputs.mjs.
        def run(blocked=None):
            owners = {}
            def assign(want, seen):
                for actual in options[want]:
                    if actual in seen or (want, actual) == blocked: continue
                    seen.add(actual)
                    if actual not in owners or assign(owners[actual], seen):
                        owners[actual] = want
                        return True
                return False
            if not all(assign(want, set()) for want in range(len(options))): return None
            return [next(actual for actual, owner in owners.items() if owner == want) for want in range(len(options))]
        result = run()
        if result is None or unique and any(run((want, actual)) is not None for want, actual in enumerate(result)): return None
        return result

    def fits(name, col):
        return (col.get('label_any') if header == 'labels' else col.get('name_any')) or name == (col.get('label', col['name']) if header == 'labels' else col['name'])

    if not has_header:
        # Without names/labels, expected columns declare CSV positions.
        indices = list(range(len(columns)))
    elif ((column_order or expected.get('column_order')) == 'exact'
          and not (header == 'names' and scenario_name in CSV_COLUMNS_BY_NAME_SCENARIOS)):
        assert all(fits(name, col) for name, col in zip(rows[0], columns)), 'CSV_COLUMN_ORDER'
        indices = list(range(len(columns)))
    else:
        flexible = any(c.get('label_any') if header == 'labels' else c.get('name_any') for c in columns)
        indices = matching([[i for i, name in enumerate(rows[0]) if fits(name, col)
                             and (not flexible or matching([[j for j, row in enumerate(data_rows)
                                  if equal(row[i], col, want[col['name']])] for want in expected['rows']]) is not None)]
                            for col in columns], unique=flexible)
        assert indices is not None, 'CSV_COLUMN_ORDER'
    options = [[j for j, row in enumerate(data_rows) if all(equal(row[indices[i]], col, want[col['name']])
                for i, col in enumerate(columns))] for want in expected['rows']]
    categories = [i for i, col in enumerate(columns) if col.get('category_labels_any')]
    pairs = matching(options, unique=bool(categories)) if not expected.get('ordered') else (
        list(range(len(options))) if all(i in choices for i, choices in enumerate(options)) else None)
    assert pairs is not None, 'CSV_VALUES_OR_ORDER'
    for i in categories:
        forward, reverse = {}, {}
        for want, actual in enumerate(pairs):
            key, value = expected['rows'][want][columns[i]['name']], data_rows[actual][indices[i]]
            assert forward.get(key, value) == value and reverse.get(value, key) == key, 'CSV_VALUES_OR_ORDER'
            forward[key], reverse[value] = value, key
    if scenario_name in D76_SCENARIOS + ('crosstable-datetime',) and d76 is not None:
        counts = dict(negative_zero=0, midnight_date=0)
        for want, actual in enumerate(pairs):
            for i, col in enumerate(columns):
                kind = limitation(data_rows[actual][indices[i]], col, expected['rows'][want][col['name']])
                if kind: counts[kind] += 1
        d76.update(counts)
    return delimiter


def records(path):
    for n, line in enumerate(path.read_text(errors='replace').splitlines(), 1):
        try: yield n, json.loads(line)
        except ValueError: continue


def strict_jsonl_records(path, error_code):
    items = []
    for n, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        if not line.strip():
            continue
        try:
            value = json.loads(line)
        except ValueError:
            raise AssertionError(error_code) from None
        if not isinstance(value, dict):
            raise AssertionError(error_code)
        items.append((n, value))
    return items


def load_execution_events(profile, scenario):
    logs = sorted(profile.rglob('execution-events.jsonl'))
    assert logs, scenario + '_JOURNAL_MISSING'
    if len(logs) == 1:
        return [event for _, event in strict_jsonl_records(logs[0], scenario + '_JOURNAL_CORRUPT')]
    entries = []
    for log_index, log in enumerate(logs):
        for line_no, event in strict_jsonl_records(log, scenario + '_JOURNAL_CORRUPT'):
            recorded_at = event.get('recorded_at')
            assert isinstance(recorded_at, str) and recorded_at, scenario + '_JOURNAL_TIMESTAMP_MISSING'
            entries.append((recorded_at, log_index, line_no, event))
    entries.sort(key=lambda item: item[:3])
    return [item[3] for item in entries]


def check_execnode_warm(expected, profile, node_binary):
    events = load_execution_events(profile, 'WARM_EXECNODE')
    result = subprocess.run([str(node_binary), '--input-type=module', '-e', """
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {verifyWarmExecNode}=await import(pathToFileURL(process.argv[1]));
const {expected,events}=JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(verifyWarmExecNode(expected,events)));
""", str(REPO / 'scripts/node-acceptance/execnode-audit.mjs')],
        input=json.dumps(dict(expected=expected, events=events)), text=True, capture_output=True, timeout=60)
    if result.returncode:
        code = re.search(r'^Error: (WARM_EXECNODE_[A-Z_]+)$', result.stderr, re.MULTILINE)
        raise AssertionError(code[1] if code else 'WARM_EXECNODE_AUDIT_FAILED')
    return json.loads(result.stdout)


def condition_cold_expected(expected, proof):
    cold_expected = copy.deepcopy(expected)
    cold_expected['condition_audit'] = dict(
        node_id=proof['node']['node_id'],
        import_node_id=proof['import_node']['node_id'],
        variables_node_id=proof['variables_node']['node_id'],
        branch_name='Detailed',
        variable_name='Mode',
        condition_value=1,
        read_port=1,
    )
    cold_expected['variable_inventory'] = dict(
        outputs=[dict(
            node=dict(type='variables.user'),
            port=4,
            ordered=False,
            variables=copy.deepcopy(proof['final_variables']),
        )],
        links=[dict(
            source=dict(type='variables.user'),
            output=4,
            target=dict(type='control.condition'),
            input=0,
            kind='variables',
        )],
    )
    return cold_expected


def verify_condition_cold_result(cold):
    activity = cold.get('condition_branch_activity')
    assert isinstance(activity, dict), 'CONDITION_COLD_ACTIVITY_MISSING'
    saved_settings = cold.get('condition_saved_settings')
    assert isinstance(saved_settings, dict) and saved_settings.get('settings_applied') is False and saved_settings.get('debug_mode') is False, 'CONDITION_COLD_SAVED_SETTINGS_MISSING'
    if 'outputs' in cold:
        outputs = cold.get('outputs')
        assert isinstance(outputs, list) and len(outputs) == 1 and isinstance(outputs[0], dict), 'CONDITION_COLD_OUTPUTS_MISMATCH'
        entry = outputs[0]
    else:
        entry = cold
    node = entry.get('node')
    execution = entry.get('execution')
    exec_id = execution.get('execution_id') if isinstance(execution, dict) else None
    output = entry.get('output')
    ports_list = output.get('ports') if isinstance(output, dict) else None
    assert isinstance(node, dict) and activity.get('node') == node, 'CONDITION_COLD_NODE_MISMATCH'
    assert isinstance(exec_id, str) and exec_id and activity.get('execution_id') == exec_id, 'CONDITION_COLD_EXECUTION_MISMATCH'
    assert activity.get('read_port') == 1, 'CONDITION_COLD_READ_PORT'
    assert isinstance(ports_list, list) and len(ports_list) == 1 and isinstance(ports_list[0], dict) and ports_list[0].get('port') == 1, 'CONDITION_COLD_PORT_MISMATCH'
    if 'execution_id' in ports_list[0]:
        assert ports_list[0].get('execution_id') == exec_id, 'CONDITION_COLD_EXECUTION_MISMATCH'
    port_guid = activity.get('port_guid')
    assert isinstance(port_guid, str) and port_guid, 'CONDITION_COLD_PORT_GUID'
    assert ports_list[0].get('port_guid') == port_guid, 'CONDITION_COLD_PORT_GUID'
    branches = activity.get('branch_activity')
    assert isinstance(branches, list) and len(branches) == 2 and [(b.get('port'), b.get('executed')) for b in branches] == [(0, False), (1, True)], 'CONDITION_COLD_BRANCH_ACTIVITY'
    assert branches[1].get('port_guid') == port_guid, 'CONDITION_COLD_PORT_GUID'


def fs_effect_execution_evidence(journals):
    """Count native completed JS processes, including downstream activation.

    Repeated UI snapshots and duplicated completion receipts are not executions.
    Node ownership comes from the real JS target receipt, never its label/ledger.
    """
    events = [(path, n, event) for path in journals for n, event in records(path)]
    nodes = set()
    for _, _, event in events:
        target = event.get('receipt', {}).get('value', {}).get('target', {}).get('node', {})
        if event.get('phase') == 'node_phase_completed' and target.get('type') == 'programming.javascript':
            nodes.add(target['ref']['node_id'])
    assert len(nodes) == 1, 'FS_EFFECT_JS_OWNER_UNCONFIRMED'
    executions = {}
    for path, n, event in events:
        processes = event.get('outcome', {}).get('output', {}).get('node_processes', {})
        if not all(processes.get(k) is True for k in ['verified', 'inventory_complete', 'show_completed']): continue
        for process in processes.get('processes', []):
            owner = process.get('owner', {})
            if owner.get('verified') is not True or owner.get('node_id') not in nodes: continue
            if process.get('state') != 'completed' or process.get('error') is not False: continue
            identity = (event.get('session_id'), processes.get('root_id'), process.get('record_id'))
            assert all(isinstance(k, str) and k for k in identity), 'FS_EFFECT_EXECUTION_ID_UNCONFIRMED'
            executions.setdefault(identity, dict(journal=str(path), line=n, node_id=owner['node_id'],
                session_id=identity[0], root_id=identity[1], process_record_id=identity[2]))
    assert executions, 'FS_EFFECT_NO_COMPLETED_JS_EXECUTIONS'
    return list(executions.values())


def check_fs_effect_executions(journals, ledger, expected_count):
    evidence = fs_effect_execution_evidence(journals)
    assert ledger == b'run\n' * len(evidence), 'FS_EFFECT_LEDGER_EXECUTION_COUNT_DIFFERS'
    assert len(evidence) == expected_count, 'FS_EFFECT_EXECUTION_EXPECTATION_DIFFERS'
    return dict(executions=evidence, ledger_lines=len(evidence))


def ports(value, receipt=None):
    if isinstance(value, dict):
        # inspect may wrap an action and its read receipt. Keep each port with
        # the receipt that owns output.ports, never the outer inspect cleanup.
        if isinstance(value.get('output'), dict) and 'ports' in value['output']:
            receipt = value
        if 'port' in value and ('schema' in value and 'sample' in value or value.get('port_kind') == 'tree' and 'tree' in value): yield receipt or {}, value
        for item in value.values(): yield from ports(item, receipt)
    if isinstance(value, list):
        for item in value: yield from ports(item, receipt)


def datamining_need(condition, reason):
    if not condition:
        raise ValueError('DATAMINING_' + reason)


def datamining_id(value):
    return isinstance(value, str) and bool(value.strip())


def datamining_cell(cell, kind):
    value = cell.get('value')
    datamining_need(cell.get('type') == kind and cell.get('is_null') is False, 'CELL_TYPE_OR_NULL')
    if kind == 'integer':
        datamining_need(isinstance(value, str) and re.fullmatch(r'-?(0|[1-9][0-9]*)', value), 'INTEGER')
        return int(value)
    if kind == 'real':
        datamining_need(type(value) in (int, float) and math.isfinite(value), 'REAL')
    elif kind == 'boolean':
        datamining_need(type(value) is bool, 'BOOLEAN')
    else:
        datamining_need(kind == 'string' and isinstance(value, str), 'STRING')
    return value


def datamining_table(port):
    columns = [{k: c.get(k) for k in ('name', 'label', 'type')} for c in port.get('schema', [])]
    names = [c['name'] for c in columns]
    sample = port.get('sample')
    datamining_need(columns and all(datamining_id(n) for n in names) and len(set(names)) == len(names)
                    and all(datamining_id(c['label']) for c in columns), 'TABLE_SCHEMA')
    datamining_need(port.get('sample_complete') is True and port.get('precision', {}).get('numbers_verified') is True
                    and isinstance(sample, list) and port.get('row_count') == port.get('sample_rows') == len(sample),
                    'TABLE_INCOMPLETE')
    rows = []
    for row in sample:
        datamining_need(isinstance(row, list) and len(row) == len(columns), 'TABLE_WIDTH')
        rows.append({c['name']: datamining_cell(v, c['type']) for c, v in zip(columns, row)})
    return dict(columns=columns, rows=rows)


def datamining_summary(kind, port):
    inventory = port.get('variables', [])
    coverage = port.get('completeness', {})
    datamining_need(port.get('kind') == 'variables' and port.get('source') == 'execution'
                    and port.get('native_source') == 'VariablesForm' and datamining_id(port.get('read_id'))
                    and port.get('complete') is True and coverage.get('loaded') is True
                    and all(coverage.get(k) == port.get('count') == len(inventory)
                            for k in ('count', 'store_count', 'unique_ids')), 'SUMMARY_INCOMPLETE')
    classification = kind == 'neuralnetclass'
    expected = [(n, 'integer') for n in ('TotalSamples', 'TotalSelectedSamples', 'TrainSamples')]
    errors = ('TrainClsErrorPercentage', 'TrainAvgCE') if classification else ('TrainAvgError', 'TrainAvgRelError')
    expected += [(n, 'real') for n in ('TrainRMSError', *errors)]
    for field in ('X', 'Y') if classification else ('X',):
        expected += [(f'{n}_{field}', t) for n, t in (
            ('GTest', 'real'), ('GTestDF', 'integer'), ('GTestPValue', 'real'), ('MutualInf', 'real'))]
    datamining_need([(v.get('name'), v.get('type')) for v in inventory] == expected
                    and all(v.get('index') == i and datamining_id(v.get('label')) and
                            (type(v.get('id')) is int or datamining_id(v.get('id'))) for i, v in enumerate(inventory))
                    and len({v['id'] for v in inventory}) == len(inventory), 'SUMMARY_SCHEMA')
    datamining_need(all(v.get('cell', {}).get('precision') ==
                        ('exact_integer' if v['type'] == 'integer' else '17_significant_digits')
                        for v in inventory), 'SUMMARY_PRECISION')
    return {v['name']: datamining_cell(v.get('cell', {}), v['type']) for v in inventory}


def datamining_read_ports(kind, output, execution_id):
    neural = kind in ('neuralnetclass', 'neuralnetreg')
    tables = sorted(output.get('ports', []), key=lambda p: p.get('port', -1))
    variables = output.get('variable_ports', [])
    datamining_need([p.get('port') for p in tables] == ([0] if neural else [0, 1])
                    and [p.get('port') for p in variables] == ([0] if neural else []), 'PORTS_MISSING_OR_EXTRA')
    datamining_need(datamining_id(execution_id) and all(
        p.get('execution_id') == execution_id and p.get('fresh') is True and datamining_id(p.get('port_guid'))
        for p in [*tables, *variables]) and len({p['port_guid'] for p in [*tables, *variables]}) == 2,
        'PORT_EXECUTION_OR_GUID')
    datamining_need(all(p.get('freshness_basis') == 'completed_execution_port_source' for p in tables),
                    'PORT_PROVENANCE')
    return [datamining_table(p) for p in tables], datamining_summary(kind, variables[0]) if neural else None


def datamining_schema(case, frozen, index):
    kind = case['datamining']

    def columns(*fields):
        return [dict(name=name, type=kind, label=label[0] if label else name)
                for name, kind, *label in fields]

    source = [('RowID', 'integer'), ('X', 'real'), ('Y', 'real')]
    cluster = ('Cluster', 'integer', 'Номер кластера')
    if kind == 'clope':
        return frozen['outputs'][index]['columns']
    if kind == 'emclust':
        return (columns(cluster, ('Probability', 'real', 'Вероятность принадлежности'), *source)
                if index == 0 else columns(cluster, *source[1:]))
    if kind == 'sonn':
        node = ('Node', 'integer', 'Номер узла')
        return (columns(cluster, node, ('Distance', 'real', 'Расстояние до узла'), *source)
                if index == 0 else columns(node, cluster, *source[1:]))
    if kind == 'neuralnetreg':
        return [{k: c[k] for k in ('name', 'type', 'label')} for c in frozen['outputs'][0]['columns']]
    return columns(('PredictedClsID', 'integer', 'ID класса|Прогноз'), ('ActualClsID', 'integer', 'ID класса|Факт'),
                   ('Class_predicted', 'string', 'Class|Прогноз'), ('PredictedClsProb', 'real', 'Апостериорная вероятность'),
                   ('GiniIndex', 'real', 'Индекс Джини'), *source, ('Class', 'string'), ('IsTest', 'boolean'))


def datamining_check_schema(case, frozen, tables):
    for index, table in enumerate(tables):
        wanted = datamining_schema(case, frozen, index)
        actual = [{k: c[k] for k in w} for c, w in zip(table['columns'], wanted)]
        datamining_need(len(table['columns']) == len(wanted) and actual == wanted, 'NATIVE_SCHEMA')


def datamining_em_round(frozen, phase, tables):
    expected = frozen[phase]
    tolerance = frozen['comparison']['center_atol']
    centers = sorted(tables[1]['rows'], key=lambda row: row['X'])
    datamining_need(len(centers) == len(expected['model_centers'])
                    and len({c['Cluster'] for c in centers}) == len(centers), 'EM_CENTERS')
    labels = {}
    for center, (label, x, y) in zip(centers, expected['model_centers']):
        datamining_need(abs(center['X'] - x) <= tolerance and abs(center['Y'] - y) <= tolerance, 'EM_CENTER_VALUE')
        labels[center['Cluster']] = label
    actual = tables[0]['rows']
    datamining_need(len(actual) == len(expected['assignments']), 'EM_ROW_COUNT')
    for row, (row_id, x, y, label, _) in zip(actual, expected['assignments']):
        datamining_need([row['RowID'], row['X'], row['Y'], labels.get(row['Cluster'])] == [row_id, x, y, label]
                        and 0 <= row['Probability'] <= 1, 'EM_ASSIGNMENT_OR_PROBABILITY')


def datamining_em_same_model(frozen, before, after, *, compare_probabilities=False):
    tolerance = frozen['comparison']['saved_model_repeat_atol']
    a, b = [sorted(t[1]['rows'], key=lambda row: row['X']) for t in (before, after)]
    datamining_need(all(abs(x[key] - y[key]) <= tolerance for x, y in zip(a, b) for key in ('X', 'Y')),
                    'EM_MODEL_CHANGED')
    if compare_probabilities:
        datamining_need(all(abs(a['Probability'] - b['Probability']) <= tolerance
                            for a, b in zip(before[0]['rows'], after[0]['rows'])), 'EM_PROBABILITY_CHANGED')


def datamining_sonn_round(frozen, capture):
    tables = capture['tables']
    result = dict(node_id=capture['node']['node_id'], import_node_id=capture['source']['node']['node_id'])
    for table, role in zip(tables, ('partition', 'coordinates')):
        columns = frozen['outputs'][role]['columns']
        result[role] = dict(columns=columns, rows=[[r[c['name']] for c in table['columns']] for r in table['rows']])
    return result


def datamining_class_round(capture, fit, expected, holdout):
    rows = capture['tables'][0]['rows']
    original = [(int(r['RowID']), float(r['X']), float(r['Y']), r['Class'], r['IsTest'] == 'true') for r in holdout]
    datamining_need([(r['RowID'], r['X'], r['Y'], r['Class'], r['IsTest']) for r in rows] == original,
                    'CLASS_HOLDOUT_SOURCE')
    projection = [[r['RowID'], r['Class_predicted'], r['PredictedClsProb']] for r in rows]
    datamining_need([r[:2] for r in projection] == expected['rows']
                    and all(0 <= r[2] <= 1 for r in projection), 'CLASS_PREDICTIONS_OR_POSTERIOR')
    return dict(rows=projection, fit_sha256=fit['source']['sha256'], train_rows=capture['summary']['TrainSamples'],
                node_id=capture['node']['node_id'], model_id_before_apply=capture['model_id_before_apply'],
                model_id=capture['model_id'])


def datamining_values(case, rounds, *, reopened=False):
    kind = case['datamining']
    frozen = read(case['source'] / 'expected.json')
    oracle = runpy.run_path(str(case['oracle']))
    for capture in rounds.values():
        datamining_check_schema(case, frozen, capture['tables'])
    if kind == 'clope':
        for capture in rounds.values():
            outputs = [{**want, 'rows': actual['rows']}
                       for want, actual in zip(frozen['outputs'], capture['tables'])]
            oracle['check_actual']({'outputs': outputs}, frozen, oracle['read_transactions']())
    elif kind == 'emclust':
        for phase, capture in rounds.items():
            datamining_em_round(frozen, 'holdout_retrained_model' if phase == 'reopened' else phase, capture['tables'])
        for before, after in [('points', 'holdout_saved_model'), ('replace_retrained', 'holdout_retrained_model')]:
            datamining_em_same_model(frozen, rounds[before]['tables'], rounds[after]['tables'])
        if reopened:
            datamining_em_same_model(frozen, rounds['holdout_retrained_model']['tables'],
                                     rounds['reopened']['tables'], compare_probabilities=True)
    elif kind == 'sonn':
        actual = {name: datamining_sonn_round(frozen, capture) for name, capture in rounds.items()}
        if reopened:
            oracle['check_observed'](actual, frozen)
        else:
            final = actual.pop('final_holdout')
            oracle['check_observed'](actual, frozen)
            holdout_weights, _ = oracle['verify_geometry'](final, frozen['inputs']['holdout.csv']['rows'], frozen)
            replacement_weights, _ = oracle['verify_geometry'](
                actual['replacement'], frozen['inputs']['replace.csv']['rows'], frozen)
            datamining_need(final['import_node_id'] == actual['holdout']['import_node_id']
                            and holdout_weights.keys() == replacement_weights.keys()
                            and all(holdout_weights[n][0] == w[0] and oracle['same_coordinates'](
                                holdout_weights[n][1:], w[1:], frozen['same_model_absolute_tolerance'])
                                for n, w in replacement_weights.items()), 'SONN_FINAL_HOLDOUT_MODEL')
    elif kind == 'neuralnetreg':
        for phase, capture in rounds.items():
            want = frozen['checkpoints'].get(phase, frozen['outputs'][0])
            oracle['verify_table'](capture['tables'][0], want)
            train_rows = len(frozen['checkpoints']['initial_train']['rows'])
            datamining_need(capture['summary']['TrainSamples'] == train_rows, 'TRAIN_SAMPLES')
        if reopened:
            warm = rounds['replacement']['tables'][0]['rows']
            cold = rounds['reopened']['tables'][0]['rows']
            datamining_need(all(abs(a['Y_predicted'] - b['Y_predicted']) <= 1e-8 for a, b in zip(warm, cold)),
                            'REGRESSION_REOPEN_PREDICTION')
    else:
        profile = frozen['profiles']['binary']
        holdout_path = case['data'] / profile['holdout']['input']
        with holdout_path.open(newline='', encoding='utf-8') as file:
            holdout = list(csv.DictReader(file))
        actual = {}
        for phase, fit_stage in [('initial', 'train'), ('retrained', 'replacement'), ('reopened', 'replacement')]:
            if phase not in rounds:
                continue
            reference = profile['runs']['retrained' if phase == 'reopened' else phase]
            actual[phase] = datamining_class_round(rounds[phase], rounds[fit_stage], reference, holdout)
            datamining_need(actual[phase]['fit_sha256'] == reference['fit_sha256']
                            and actual[phase]['train_rows'] == reference['train_rows'], 'CLASS_TRAIN_SOURCE_OR_COUNT')
        if reopened:
            oracle['check_readback'](dict(profile='binary', holdout_sha256=rounds['reopened']['source']['sha256'],
                columns=[*frozen['columns'], dict(name='Posterior', type='real')], runs=actual), frozen,
                read(case['source'].parent / 'fixtures/manifest.json'))


# The order here is the frozen task order. Classification only requests
# prediction reads on holdout. Regression saves with the replacement input.
DATAMINING_ROUNDS = {
    'clope': [('initial', 'train', 0)],
    'emclust': [('points', 'train', 0), ('holdout_saved_model', 'apply', 1),
                ('replace_retrained', 'train', 2), ('holdout_retrained_model', 'apply', 1)],
    'sonn': [('initial', 'train', 0), ('repeat', 'train', 0), ('holdout', 'apply', 1),
             ('replacement', 'train', 2), ('final_holdout', 'apply', 1)],
    'neuralnetclass': [('train', 'train', 0), ('initial', 'apply', 1),
                       ('replacement', 'train', 2), ('retrained', 'apply', 1)],
    'neuralnetreg': [('initial_train', 'train', 0), ('holdout', 'apply', 1), ('replacement', 'train', 2)],
}


def datamining_training(node, source, mode, execution_id, finish, readback, seen_ids):
    train = finish.get('training')
    if mode == 'apply':
        datamining_need(train is None and readback == {'status': 'not_requested'}, 'HIDDEN_TRAIN')
        return
    datamining_need(isinstance(train, dict) and train.get('status') == 'trained' and train.get('node') == node
                    and train.get('source') == [dict(node=source, output=0, input=0)]
                    and train == readback, 'TRAIN_RECEIPT')
    train_id = train.get('execution_id')
    datamining_need(datamining_id(train_id) and train_id != execution_id and train_id not in seen_ids,
                    'TRAIN_EXECUTION_REUSED')
    seen_ids.add(train_id)


def datamining_settings(kind, frozen):
    if kind == 'clope':
        return dict(transaction_field='Transaction', item_field='Item', repulsion=float(frozen['reference']['repulsion']))
    if kind == 'emclust':
        return dict(frozen['requested_settings'], features=['X', 'Y'])
    if kind == 'sonn':
        s = frozen['settings']
        return dict(topology='1d', features=s['used_fields'], size_x=s['size_x'],
                    seed=s['seed'], normalization=s['normalization'])
    shared = dict(hidden_layers=0, normalization='none', validation='none')
    if kind == 'neuralnetclass':
        return dict(shared, auto_select=False, input_fields=['X', 'Y'], target_field='Class', seed=2026, restarts=1,
                    regularization=0.001, max_epochs=500, continue_training=False)
    return dict(shared, input_field='X', target_field='Y', seed=1729, regularization=0,
                restriction='none', autofit=False, continue_training=False, train_percent=100, test_percent=0)


def datamining_source(graph, node):
    links = [e for e in graph.get('links', []) if e.get('target') == node['node_id']]
    datamining_need(len(links) == 1 and links[0].get('input') == links[0].get('output') == 0, 'INPUT_LINK')
    sources = [n['ref'] for n in graph.get('nodes', [])
               if n.get('type') == 'imports.text' and n.get('ref', {}).get('node_id') == links[0].get('source')]
    datamining_need(len(sources) == 1 and all(sources[0].get(k) == node.get(k)
                    for k in ('document_id', 'workflow_id')), 'INPUT_OWNER')
    return sources[0]


def datamining_execution_owner(execution, node):
    execution_id = execution.get('execution_id')
    group = execution.get('group_id')
    child = execution.get('process_id')
    return (execution.get('status') == 'completed' and execution.get('verified') is True
            and execution.get('owner_verified') is True and datamining_id(execution_id)
            and datamining_id(group) and datamining_id(child) and datamining_id(execution.get('process_record_id'))
            and execution_id.startswith(node['document_id'] + ':') and execution_id.endswith(':' + group)
            and child.startswith(group + '.'))


def datamining_history(case, evidence):
    kind = case['datamining']
    types = {'imports.text', DATAMINING_TYPES[kind]}
    owner_fields = ('session_id', 'action_key', 'action_revision', 'signature')
    operations = {}
    for position, event in enumerate(evidence):
        token = event.get('operation_id')
        if event.get('phase') == 'node_apply_prepared':
            request = event['request']
            if request.get('target', {}).get('type') in types:
                datamining_need(token not in operations and datamining_id(token), 'OPERATION_REPEATED')
                operations[token] = dict(id=token, session_id=event.get('session_id'), request=request, phases={}, launches={}, train_refs=set())
                if request['target']['type'] == DATAMINING_TYPES['clope'] and request.get('finish') == 'close':
                    owner = tuple(event.get(k) for k in owner_fields)
                    datamining_need(all(map(datamining_id, owner)) and event.get('action_key') == 'node.apply'
                                    and request.get('operation_id') == token, 'CANCEL_RECEIPT')
                    operations[token]['cancel_owner'] = owner
        if token not in operations:
            continue
        op = operations[token]
        phase = event.get('phase')
        if 'cancel_owner' in op and phase in ('node_phase_completed', 'node_checkpoint'):
            datamining_need(tuple(event.get(k) for k in owner_fields) == op['cancel_owner']
                            and 'result' not in op, 'CANCEL_RECEIPT')
        if phase == 'node_phase_completed':
            receipt = event['receipt']
            name, value = receipt['phase'], receipt['value']
            datamining_need(name not in op['phases'] and receipt.get('receipt_id') == token + ':' + name
                            and receipt.get('status') == 'verified' and value.get('verified') is True
                            and value.get('cleanup_complete') is True, 'PHASE_RECEIPT')
            op['phases'][name] = value
        elif phase == 'node_target_checkpoint' and event['target_state'].get('completed') is True:
            op['graph'] = event['target_state']['final_graph']
        elif phase == 'node_observation_completed':
            snapshot = (event.get('outcome') or {}).get('output') or {}
            if snapshot.get('node_training_read') is True:
                op['train_refs'].update(
                    el['ref'] for el in (snapshot.get('ui') or {}).get('elements', [])
                    if isinstance(el, dict) and isinstance(el.get('ref'), str) and datamining_train_element(el))
        elif phase == 'node_step_prepared':
            action = event.get('action', {})
            verb = action.get('verb')
            if verb in ('execute_graph_node', 'execute_wizard') or verb == 'click' and action.get('ref') in op['train_refs']:
                step = event['internal_operation_id']
                datamining_need(step not in op['launches'], 'GESTURE_REPEATED')
                op['launches'][step] = ('train' if verb == 'click' else 'execute', None)
        elif phase == 'node_step_completed' and event.get('internal_operation_id') in op['launches']:
            step = event['internal_operation_id']
            verb, prior = op['launches'][step]
            datamining_need(prior is None and event['outcome'].get('operation_id') == step, 'GESTURE_RECEIPT')
            op['launches'][step] = (verb, event['outcome'])
        elif phase == 'node_checkpoint':
            op['result'] = event['result']
            op['completed_at'] = position
    return sorted(operations.values(), key=lambda op: op.get('completed_at', -1))


def datamining_launches(op):
    launches = []
    for verb, proof in op['launches'].values():
        datamining_need(isinstance(proof, dict) and proof.get('cleanup_complete') is True, 'GESTURE_UNCONFIRMED')
        if proof.get('status') == 'NOT_APPLIED' and proof.get('effect_possible') is False:
            continue
        datamining_need(proof.get('status') == 'SUCCEEDED' and proof.get('output', {}).get('gesture_applied') is True,
                        'GESTURE_UNCONFIRMED')
        launches.append(verb)
    return launches


def datamining_launch_tid(tid):
    if not isinstance(tid, str):
        return False
    return tid.split(';')[-1] in (
        'btnRetrain', 'mniTeachNode', 'btnActivateAll',
        'btnToggleActivateCurrent', 'mniActivateNode', 'mniActivateFrom',
    )


def datamining_train_element(el):
    if not isinstance(el, dict) or 'click' not in (el.get('allowed_actions') or []):
        return False
    tid = el.get('tid')
    if datamining_launch_tid(tid):
        return True
    return (el.get('label') == 'Обучить узел'
            and ((tid or '').startswith('mn;') or el.get('role') == 'menuitem'))


def datamining_check_standalone_launches(evidence):
    train_refs = set()
    scenario_ops, ui_ops = {}, {}
    for event in evidence:
        phase = event.get('phase')
        action = event.get('action_key')
        session_id = event.get('session_id')
        if phase in ('node_observation_completed', 'observation_completed') or (action == 'ui.act' and phase == 'completed'):
            snapshot = (event.get('outcome') or {}).get('output') or {}
            if phase != 'node_observation_completed' or snapshot.get('node_training_read') is True:
                train_refs.update(
                    (session_id, el['ref'])
                    for el in (snapshot.get('ui') or {}).get('elements', [])
                    if isinstance(el, dict) and isinstance(el.get('ref'), str) and datamining_train_element(el))
        token = event.get('operation_id')
        key = (session_id, token)
        if action == 'scenario.execution':
            scenario_ops.setdefault(key, []).append(event)
        elif action == 'ui.act':
            ui_ops.setdefault(key, []).append(event)
    for entries in scenario_ops.values():
        if not any((e.get('parameters') or {}).get('mode') in ('activate_node', 'activate_from', 'activate_all')
                   for e in entries):
            continue
        admitted = entries[0]
        completed = entries[-1]
        outcome = completed.get('outcome') or {}
        settlements = entries[1:]
        direct = completed.get('phase') == 'studio_op_completed' and len(settlements) == 1
        recovered = (completed.get('phase') == 'receipt_recovered' and len(settlements) >= 1
                     and all(e.get('phase') == 'studio_op_unconfirmed' for e in settlements[:-1]))
        params = admitted.get('parameters')
        same_params = all(e.get('parameters') == params for e in settlements)
        same_identity = (outcome.get('operation_id') == admitted.get('operation_id')
                         and outcome.get('action_key') == admitted.get('action_key')
                         and outcome.get('action_revision') == admitted.get('action_revision'))
        out = outcome.get('output') or {}
        safe_unchanged = (outcome.get('status') == 'SUCCEEDED' and out.get('result') == 'unchanged'
                          and all(out.get(k) == (params or {}).get(k)
                                  for k in ('document_id', 'workflow_id', 'mode', 'node_id')))
        safe_refused = outcome.get('status') == 'NOT_APPLIED'
        datamining_need(admitted.get('phase') == 'studio_op_admitted' and (direct or recovered)
                        and same_params and same_identity
                        and outcome.get('effect_possible') is False
                        and outcome.get('cleanup_complete') is True
                        and (safe_refused or safe_unchanged), 'UNTRACKED_LAUNCH')
    for (session_id, token), entries in ui_ops.items():
        def launch_action(act):
            verb = (act or {}).get('verb')
            return verb in ('execute_graph_node', 'execute_wizard') or (
                verb == 'click' and (session_id, act.get('ref')) in train_refs)
        launch_target = any(
            datamining_launch_tid(tid)
            for e in entries
            for tid in ((e.get('checkpoint') or {}).get('target_tids') or []))
        applied_gesture = any(
            step.get('event') == 'ui_gesture_applied'
            for e in entries
            for step in ((e.get('outcome') or {}).get('trace') or []))
        is_launch = launch_target or any(
            (e.get('phase') == 'prepared' and launch_action((e.get('parameters') or {}).get('action')))
            for e in entries) or (applied_gesture and any(
                launch_action((e.get('parameters') or {}).get('action'))
                or any(step.get('event') == 'ui_gesture_applied'
                       and launch_action(step) for step in ((e.get('outcome') or {}).get('trace') or []))
                for e in entries))
        if not is_launch:
            continue
        bad_outcome = any(
            (out := e.get('outcome') or {})
            and (out.get('status') == 'SUCCEEDED' or out.get('effect_possible') is True)
            for e in entries)
        safe = (not applied_gesture and not bad_outcome and any(
            (out := e.get('outcome') or {}).get('operation_id') == token
            and out.get('status') == 'NOT_APPLIED'
            and out.get('effect_possible') is False
            and out.get('cleanup_complete') is True
            for e in entries))
        datamining_need(safe, 'UNTRACKED_LAUNCH')


def datamining_save(case, evidence, package, final_position):
    if case['datamining'] in ('sonn', 'clope'):
        datamining_single_save(case, evidence, package, final_position)
        return
    saves = [(i, o) for i, event in enumerate(evidence) if event.get('phase') == 'completed'
             and (o := event.get('outcome', {})).get('status') == 'SUCCEEDED'
             and o.get('cleanup_complete') is True
             and o.get('action_key') in ('package.save_checkpoint', 'package.save_as')]
    for i, receipt in reversed(saves):
        output = receipt.get('output', {})
        if (i > final_position and save_confirmed(case, receipt, package)
                and package in (output.get('path'), (output.get('package_ref') or {}).get('path'))):
            return
    datamining_need(False, 'SAVE_ORDER_OR_REPEAT')


def datamining_single_save(case, evidence, package, final_position):
    prepared, settled, confirmed = {}, {}, {}
    for position, event in enumerate(evidence):
        action = event.get('action_key')
        token = event.get('operation_id')
        if action not in ('package.save_checkpoint', 'package.save_as') or not datamining_id(token):
            continue
        session_id = event.get('session_id')
        datamining_need(datamining_id(session_id), 'SAVE_ORDER_OR_REPEAT')
        phase = event.get('phase')
        revision = event.get('action_revision')
        path = (event.get('checkpoint') or {}).get('path')
        operation = (session_id, token)
        identity = (action, revision, path)
        if phase == 'prepared':
            datamining_need(datamining_id(revision) and datamining_id(path), 'SAVE_ORDER_OR_REPEAT')
            # Recovery can report the same Save much later than its gesture,
            # but a conflicting duplicate prepared record must fail closed.
            if operation in prepared:
                datamining_need(prepared[operation][0] == identity, 'SAVE_ORDER_OR_REPEAT')
            else:
                prepared[operation] = (identity, position)
            continue
        admission = prepared.get(operation)
        if phase not in ('completed', 'receipt_recovered', 'reconciled'):
            continue
        datamining_need(admission is not None and admission[0] == identity, 'SAVE_ORDER_OR_REPEAT')
        receipt = event.get('outcome', {})
        datamining_need((receipt.get('operation_id'), receipt.get('action_key'), receipt.get('action_revision'))
                        == (token, action, revision), 'SAVE_ORDER_OR_REPEAT')
        if (receipt.get('status') == 'NOT_APPLIED' and receipt.get('effect_possible') is False
                and receipt.get('cleanup_complete') is True):
            datamining_need(operation not in confirmed and settled.get(operation) != 'ambiguous', 'SAVE_ORDER_OR_REPEAT')
            settled[operation] = 'not_applied'
            continue
        if receipt.get('status') != 'SUCCEEDED' or receipt.get('cleanup_complete') is not True:
            # Recovery records an intermediate AMBIGUOUS completed event before
            # its final receipt_recovered/reconciled SUCCEEDED event.
            datamining_need(operation not in confirmed, 'SAVE_ORDER_OR_REPEAT')
            settled[operation] = 'ambiguous'
            continue
        datamining_need(settled.get(operation) != 'ambiguous' or phase in ('receipt_recovered', 'reconciled'),
                        'SAVE_ORDER_OR_REPEAT')
        output = receipt.get('output', {})
        package_ref = output.get('package_ref') or {}
        # Native reconciliation can verify Save As before the close/reopen step.
        reconciled = (phase == 'reconciled' and action == 'package.save_as' and revision == '2'
                      and receipt.get('phase') == 'verified'
                      and output.get('reopened') is False
                      and package_ref == dict(kind='package', path=path, active_identity=path)
                      and any(step.get('event') == 'postcondition_verified'
                              and step.get('proof') == 'save_receipt_and_unmodified_native_package'
                              and step.get('package_path') == path for step in receipt.get('trace', [])))
        datamining_need(reconciled or (save_confirmed(case, receipt, path)
                        and path in (output.get('path'), package_ref.get('path'))), 'SAVE_ORDER_OR_REPEAT')
        confirmed[operation] = (admission[1], path)
        settled[operation] = 'confirmed'
    datamining_need(all(settled.get(op) in ('not_applied', 'confirmed') for op in prepared), 'SAVE_ORDER_OR_REPEAT')
    datamining_need(len(confirmed) == 1 and any(i > final_position and path == package
                    for i, path in confirmed.values()), 'SAVE_ORDER_OR_REPEAT')


DATAMINING_IMPORT_ENCODINGS = dict.fromkeys(('sonn', 'neuralnetclass'), 'UTF-8 (65001)')


def datamining_import_encoding(kind, encoding):
    if required := DATAMINING_IMPORT_ENCODINGS.get(kind):
        datamining_need(encoding == required, 'IMPORT_ENCODING')


def datamining_verify_settings(config, node, settings):
    datamining_need(config.get('node') == node and config.get('values_are') == 'observed_ui_values'
                    and all(isinstance(config.get(k), bool) == isinstance(v, bool) and config.get(k) == v for k, v in settings.items()), 'SETTINGS_READBACK')


def datamining_warm(case, evidence, package):
    kind = case['datamining']
    frozen = read(case['source'] / 'expected.json')
    settings = datamining_settings(kind, frozen)
    manifest = read(case['source'].parent / 'fixtures/manifest.json')['files']
    if kind == 'sonn':
        by_name = {}
        for filename in case['input_files']:
            matches = [f for f in manifest if f.get('path') == '../acceptance/data/' + filename]
            datamining_need(len(matches) == 1, 'FIXTURE_MANIFEST')
            by_name[filename] = matches[0]
        manifest = by_name
    plan = DATAMINING_ROUNDS[kind]
    rounds, imports, executions = {}, {}, {}
    seen_ids, fit_source = set(), None
    node, final_position = None, -1
    history = datamining_history(case, evidence)
    for op in history:
        phases = op['phases']
        finish = phases.get('finish', {})
        target_type = op['request']['target']['type']
        result = op.get('result', {})
        native_node = phases.get('target', {}).get('node')
        staged_commit = phases.get('node_finish', {}).get('settings_applied') is True
        if (not result and 'cancel_owner' not in op and not op['launches'] and not staged_commit
                and not any(k in phases for k in ('finish', 'execute'))):
            continue  # Refusal before execution.
        datamining_need(result.get('operation_id') == op['id']
                        and result.get('node') == native_node and datamining_id((native_node or {}).get('node_id'))
                        and result.get('status') == 'SUCCEEDED' and result.get('cleanup_complete') is True,
                        'OPERATION_UNCONFIRMED')
        if target_type == 'imports.text':
            source = phases.get('source', {}).get('source')
            if source or finish.get('settings_applied') is True:
                configuration = result.get('configuration', {})
                status = configuration.get('status')
                if status in ('discarded', 'not_requested'):
                    datamining_need(finish.get('settings_applied') is False and
                                    (status != 'discarded' or (finish.get('mode') == 'close'
                                     and finish.get('draft_discarded') is True)), 'IMPORT_NOT_COMMITTED')
                    continue
                datamining_need(source and status == 'applied' and finish.get('settings_applied') is True,
                                'IMPORT_NOT_COMMITTED')
                observed = configuration.get('readback', {})
                observed_source = observed.get('source', {})
                path, encoding = observed_source.get('source_path'), observed_source.get('encoding')
                datamining_need(observed.get('kind') == 'text_import' and observed.get('node') == native_node
                                and observed.get('values_are') == 'observed_ui_values'
                                and path == source.get('destination') and datamining_id(path), 'IMPORT_READBACK')
                datamining_import_encoding(kind, encoding)
                imports[native_node['node_id']] = dict(node=native_node, path=path, sha256=source.get('sha256'),
                                                       bytes=source.get('bytes'),
                    columns=[{k: c[k] for k in ('name', 'label', 'type')}
                             for c in observed.get('output_mapping', {}).get('fields', [])])
            continue
        datamining_need(node is None or node == native_node, 'NODE_REPLACED')
        node = native_node
        launches = datamining_launches(op)
        execution = phases.get('execute', {})
        execution_id = execution.get('execution_id')
        configuration = result.get('configuration', {})
        config = configuration.get('readback', {})
        if kind == 'clope' and rounds and ('cancel_owner' in op or finish.get('mode') == 'close'
                                         or configuration.get('status') == 'discarded'):
            request = op['request']
            target = phases.get('target', {}).get('target', {})
            # Closing the wizard discards its draft, but does not undo earlier graph or port changes.
            datamining_need('cancel_owner' in op and request['target'].get('kind') == 'existing'
                            and request['target'].get('ref') == node and request.get('mappings') == []
                            and target.get('created') is False and target.get('effects') == []
                            and not result.get('replaced_links') and not staged_commit
                            and result.get('checkpoint_kind') == 'local_node_cancellation'
                            and configuration.get('status') == 'discarded' and finish.get('mode') == 'close'
                            and finish.get('settings_applied') is False and finish.get('draft_discarded') is True
                            and finish.get('execution_started') is False and finish.get('execution_id') is None
                            and result.get('execution') == dict(status='not_requested', execution_id=None)
                            and not launches and not finish.get('training')
                            and not any(k in phases for k in ('materialization_start', 'materialization_execute', 'execute', 'read')),
                            'CANCEL_RECEIPT')
            continue
        final_position = op['completed_at']
        if rounds and (not execution or finish.get('execution_started') is False):
            # Done can change stored settings while leaving output tables intact.
            status = configuration.get('status')
            committed = staged_commit or finish.get('settings_applied') is True
            if committed or status == 'applied':
                datamining_need(committed and status == 'applied', 'SETTINGS_READBACK')
                datamining_verify_settings(config, node, settings)
            else:
                datamining_need(finish.get('settings_applied') is False and status == 'not_requested',
                                'SETTINGS_READBACK')
        if not execution:
            datamining_need(not launches and not finish.get('training'), 'UNTRACKED_LAUNCH')
            continue
        datamining_need(datamining_execution_owner(execution, node)
                        and result.get('execution', {}).get('execution_id') == execution_id
                        and finish.get('execution_id') == execution_id and datamining_id(execution_id)
                        and 'materialization_execute' not in phases, 'EXECUTION_RECEIPT')
        source_node = datamining_source(op.get('graph', {}), node)
        if finish.get('execution_started') is False:
            datamining_need(not launches and not finish.get('training') and execution_id in executions
                            and executions[execution_id]['source']['node'] == source_node
                            and executions[execution_id]['source'] == imports.get(source_node['node_id']),
                            'READ_FOREIGN_OR_REEXECUTED')
            capture = executions[execution_id]
        else:
            datamining_need(finish.get('execution_started') is True
                            and execution_id not in seen_ids and len(rounds) < len(plan), 'EXTRA_OR_REPEATED_EXECUTION')
            phase, mode, file_index = plan[len(rounds)]
            filename = case['input_files'][file_index]
            fixture, source = manifest[filename], imports.get(source_node['node_id'])
            datamining_need(source and source['node'] == source_node
                            and all(source[k] == fixture[k] for k in ('sha256', 'bytes')), 'PHASE_SOURCE')
            if mode == 'train':
                datamining_need(fit_source is None or fit_source == source_node, 'TRAIN_IMPORT_REPLACED')
                fit_source = source_node
            # The classifier runtime has no independent native model ID read.
            # A process ID or configuration projection cannot satisfy its oracle.
            datamining_need(kind != 'neuralnetclass', 'NATIVE_MODEL_ID_UNAVAILABLE')
            datamining_verify_settings(config, node, settings)
            if kind == 'sonn':
                datamining_need(config.get('mode') == ('apply' if mode == 'apply' else 'kohonen'), 'SETTINGS_READBACK')
            elif kind == 'neuralnetreg':
                datamining_need(config.get('mode') == ('apply' if mode == 'apply' else 'manual'), 'SETTINGS_READBACK')
            datamining_training(node, source_node, mode, execution_id, finish, config.get('training'), seen_ids)
            datamining_need(launches == (['train', 'execute'] if mode == 'train' else ['execute']), 'NATIVE_PHASE_ORDER')
            capture = dict(node=node, source=source, execution_id=execution_id, ports={}, variable_ports={})
            seen_ids.add(execution_id)
            rounds[phase] = executions[execution_id] = capture
        output = phases.get('read', {})
        datamining_need(output.get('execution_id') == execution_id, 'READ_RECEIPT')
        for key, complete in [('ports', 'sample_complete'), ('variable_ports', 'complete')]:
            data = output.get(key, [])
            datamining_need(len({p.get('port') for p in data}) == len(data), 'DUPLICATE_PORT')
            for port in data:
                if port.get(complete) is not True:
                    continue
                number = port['port']
                previous = capture[key].get(number)
                # Re-inspection can return a new read_id even for the same values.
                datamining_need(previous is None or all(previous.get(k) == port.get(k) for k in
                    ('port_guid', 'execution_id', 'schema', 'sample', 'variables')), 'PORT_READ_CHANGED')
                capture[key][number] = port
    datamining_need(list(rounds) == [name for name, _, _ in plan], 'MISSING_ROUNDS')
    for phase, capture in rounds.items():
        outputs = {k: list(capture.pop(k).values()) for k in ('ports', 'variable_ports')}
        if kind == 'neuralnetclass' and phase in ('train', 'replacement') and not any(outputs.values()):
            capture.update(tables=[], summary=None)
            continue
        tables, summary = datamining_read_ports(kind, outputs, capture['execution_id'])
        capture.update(tables=tables, summary=summary)
    datamining_check_standalone_launches(evidence)
    datamining_save(case, evidence, package, final_position)
    datamining_values(case, rounds)
    return rounds


def datamining_cold_plan(case, expected, rounds):
    kind = case['datamining']
    final = rounds[DATAMINING_ROUNDS[kind][-1][0]]
    source = final['source']
    neural = kind.startswith('neuralnet')
    return dict(**expected, datamining_plan=dict(
        type=DATAMINING_TYPES[kind], node_id=final['node']['node_id'], import_node_id=source['node']['node_id'],
        source_path=source['path'], source_encoding=DATAMINING_IMPORT_ENCODINGS.get(kind),
        table_ports=[0] if neural else [0, 1], summary_port=0 if neural else None,
        rounds=rounds),
        static_sources=[dict(sha256=source['sha256'], bytes=source['bytes'], columns=source['columns'])])


def datamining_cold(kind, rounds, actual, package):
    case = scenario('datamining-' + kind)
    final = rounds[DATAMINING_ROUNDS[kind][-1][0]]
    node, execution, source = (actual.get(k, {}) for k in ('node', 'execution', 'source'))
    package_ref = actual.get('package_ref', {})
    datamining_need(package_ref.get('persisted') is True and package_ref.get('path') == package, 'REOPEN_PACKAGE')
    # Native node GUIDs survive a reload. The document and workflow IDs bind
    # observations inside the new session, where both IDs can be regenerated.
    owner = ('document_id', 'workflow_id')
    datamining_need(node.get('node_id') == final['node']['node_id'] and all(datamining_id(node.get(k)) for k in owner)
                    and actual.get('execute_count') == 1, 'REOPEN_NODE_OR_LAUNCH')
    execution_id = execution.get('execution_id')
    datamining_need(datamining_execution_owner(execution, node)
                    and execution_id not in {c['execution_id'] for c in rounds.values()}, 'REOPEN_EXECUTION')
    source_node = source.get('node', {})
    datamining_need(all(source.get(k) == final['source'][k] for k in ('sha256', 'bytes', 'path'))
                    and source_node.get('node_id') == final['source']['node']['node_id']
                    and all(source_node.get(k) == node[k] for k in owner), 'REOPEN_SOURCE')
    datamining_import_encoding(kind, source.get('encoding'))
    datamining_need(kind != 'neuralnetclass', 'NATIVE_MODEL_ID_UNAVAILABLE')
    tables, summary = datamining_read_ports(kind, actual.get('output', {}), execution_id)
    capture = dict(node=node, source=source, tables=tables, summary=summary, execution_id=execution_id)
    phase = 'reopened_holdout' if kind == 'sonn' else 'reopened'
    datamining_values(case, {**rounds, phase: capture}, reopened=True)


def check_coarse_frozen_trainings(replies):
    owners = {o['execution']['execution_id']: o for _, reply in replies for o, _ in ports(reply)
              if o.get('status') == 'SUCCEEDED'
              and o.get('configuration', {}).get('readback', {}).get('kind') == 'coarse_classes'
              and o.get('execution', {}).get('status') == 'completed'}
    trained = list(owners.values())
    assert len(trained) >= 2, 'COARSE_FROZEN_TWO_TRAININGS'
    assert len({o['node']['node_id'] for o in trained}) == 1, 'COARSE_FROZEN_SAME_NODE'
    assert all(o['configuration']['readback'].get('frozen_partition', {}).get('locked') is True for o in trained), 'COARSE_FROZEN_LOCKED'
    sources = {json.dumps(o['configuration']['readback'].get('training', {}).get('source'), sort_keys=True) for o in trained}
    assert len(sources) == 1 and 'null' not in sources, 'COARSE_FROZEN_SAME_IMPORT'


def port_path(reply, port):
    if reply.get('cleanup_complete') is not True:
        return None
    if port.get('freshness_basis') == 'completed_execution_port_source':
        return 'port'
    # Native full closes its owned Preview before publishing workflow_returned.
    # Its public binding is emitted only after the native reader verifies it.
    binding = port.get('binding') or {}
    execution = reply.get('execution') or {}
    if (reply.get('output', {}).get('workflow_returned') is True
            and port.get('fresh') is True
            and port.get('cell_precision', {}).get('cells') == 'exact_native'
            and port.get('exact_table', {}).get('complete') is True
            and port.get('read_coverage', {}).get('table_complete') is True
            and binding.get('read_id')
            and all(binding.get(k) and binding[k] == reply.get('node', {}).get(k)
                    for k in ['document_id', 'workflow_id', 'node_id'])
            and binding.get('port_guid') and binding['port_guid'] == port.get('port_guid')
            and execution.get('status') == 'completed' and execution.get('execution_id')
            and binding.get('execution') == execution
            and port.get('execution_id') == execution['execution_id']):
        return 'native'
    return None


def port_failure(replies, journal):
    delivered = [(n, owner, p) for n, o in replies for owner, p in ports(o)]
    invalid = [n for n, o, p in delivered if port_path(o, p) is None]
    return str(journal) + ':' + str(invalid[0] if invalid else 1) if not delivered or invalid else None


def check_lgd_import_result(replies, row_count):
    assert any(o.get('status') == 'SUCCEEDED'
               and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_import'
               and o.get('execution', {}).get('status') == 'completed'
               and any(p.get('port') == 0 and p.get('sample_complete') is True
                       and p.get('row_count') == row_count and port_path(owner, p) is not None
                       for owner, p in ports(o)) for _, o in replies), 'LGD_IMPORT_FULL_RESULT_MISSING'


def check_lgd_variable_switch(replies, switch):
    reads, seen = [], set()
    for _, reply in replies:
        for owner, port in ports(reply):
            readback = owner.get('configuration', {}).get('readback', {})
            source = readback.get('source', {})
            execution = owner.get('execution', {}).get('execution_id')
            if (owner.get('status') == 'SUCCEEDED' and owner.get('cleanup_complete') is True
                    and readback.get('kind') == 'lgd_import' and owner.get('execution', {}).get('status') == 'completed'
                    and source.get('source_variable') == switch['variable'] and execution and execution not in seen
                    and port.get('port') == 0 and port.get('sample_complete') is True and port_path(owner, port) == 'port'):
                reads.append((owner, source))
                seen.add(execution)
    first = next((r for r in reads if r[1].get('source_path', '').endswith('-' + switch['before'])), None)
    second = next((r for r in reads[reads.index(first) + 1:] if r[0].get('node') == first[0].get('node')
                   and r[1].get('source_path', '').endswith('-' + switch['after'])), None) if first else None
    assert first and second and first[1]['source_path'] != second[1]['source_path'], 'LGD_VARIABLE_SWITCH_SAME_NODE_MISSING'


def check_lgd_export_case(replies, case, destination, initial_destination):
    successful = [(n, o, o.get('configuration', {}).get('readback', {})) for n, o in replies
                  if o.get('status') == 'SUCCEEDED' and o.get('execution', {}).get('status') == 'completed'
                  and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_export']
    def files(o, path):
        return [f for f in o.get('output', {}).get('file_artifacts', [])
                if f.get('destination') == path and f.get('bytes', 0) > 0 and len(f.get('sha256', '')) == 64]
    final = [(n, o, r) for n, o, r in successful if r.get('destination') == destination and files(o, destination)]
    assert final, 'LGD_FINAL_EXPORT_MISSING'
    if case == 'overwrite':
        rejected = [n for n, o in replies if o.get('status') == 'FAILED' and o.get('cleanup_complete') is True
                    and 'LGD destination exists; reject policy preserved it' in o.get('error', {}).get('message', '')]
        assert rejected, 'LGD_DEFAULT_REJECT_MISSING'
        first = [(n, o, r) for n, o, r in final if r.get('destination_check', {}).get('existed') is False]
        replaced = [(n, o, r) for n, o, r in final if r.get('destination_check', {}).get('existed') is True
                    and r['destination_check'].get('decision') == 'replace' and r['destination_check'].get('overwrite') == 'replace']
        assert any(a < reject < b and ra.get('node') == rb.get('node')
                   and files(oa, destination)[0]['sha256'] != files(ob, destination)[0]['sha256']
                   for a, oa, ra in first for b, ob, rb in replaced for reject in rejected), 'LGD_REPLACE_CHAIN_MISSING'
    elif case == 'variable':
        first = [(n, o, r) for n, o, r in successful if r.get('destination') == initial_destination and files(o, initial_destination)]
        binding = {'destination': {'variable': 'LgdPath'}}
        assert any(a < b and ra.get('node') == rb.get('node') and ra.get('bindings') == rb.get('bindings') == binding
                   and ra.get('destination_check', {}).get('existed') is False and rb.get('destination_check', {}).get('existed') is False
                   for a, _, ra in first for b, _, rb in final), 'LGD_VARIABLE_REEVALUATION_MISSING'
    else:
        raise AssertionError('LGD_EXPORT_CASE_UNKNOWN')


def check_lgd_checksum_switch(replies, filename):
    reads, seen = [], set()
    for _, reply in replies:
        for owner, port in ports(reply):
            readback = owner.get('configuration', {}).get('readback', {})
            source = readback.get('source', {})
            execution = owner.get('execution', {}).get('execution_id')
            if (owner.get('status') == 'SUCCEEDED' and owner.get('cleanup_complete') is True
                    and readback.get('kind') == 'lgd_import' and source.get('source_path', '').endswith('-' + filename)
                    and owner.get('execution', {}).get('status') == 'completed' and execution and execution not in seen
                    and port.get('port') == 0 and port.get('sample_complete') is True and port_path(owner, port) == 'port'):
                reads.append((owner, port, source))
                seen.add(execution)
    first = next((r for r in reads if r[2].get('checksum') is True), None)
    second = next((r for r in reads[reads.index(first) + 1:] if r[2].get('checksum') is False
                   and r[0].get('node') == first[0].get('node')), None) if first else None
    assert first and second, 'LGD_CHECKSUM_SWITCH_SAME_NODE_MISSING'
    assert first[1]['sample'] == second[1]['sample'] and first[1]['schema'] == second[1]['schema'], 'LGD_CHECKSUM_SWITCH_VALUES_CHANGED'


def stage1_tree_inputs(graph, target, target_type, count):
    """Resolve the actual tree edges in logical port order inside one workflow."""
    owner = dict(document_id=graph.get('document_id'), workflow_id=graph.get('workflow_ref', {}).get('workflow_id'))
    assert graph.get('complete') is True and all(isinstance(v, str) and v for v in owner.values()), 'STAGE1_TREE_GRAPH'
    nodes = graph['nodes']
    targets = [node for node in nodes if node['type'] == target_type]
    assert len(targets) == 1 and targets[0]['ref'] == target, 'STAGE1_TREE_TARGET'
    assert all(target[k] == v for k, v in owner.items()), 'STAGE1_TREE_GRAPH_OWNER'
    assert targets[0]['outputs'] == [0] and targets[0].get('output_kinds') == ['tree'], 'STAGE1_TREE_PORT_KIND'
    incoming = [edge for edge in graph['links'] if edge['target'] == target['node_id']]
    incoming.sort(key=lambda edge: edge['input'])
    assert [edge['input'] for edge in incoming] == list(range(count)), 'STAGE1_TREE_INPUTS'
    assert targets[0].get('input_kinds') == ['tree'] * count, 'STAGE1_TREE_PORT_KIND'
    sources = []
    for edge in incoming:
        matches = [node for node in nodes if node['ref']['node_id'] == edge['source']]
        assert len(matches) == 1 and edge['source'] != target['node_id'], 'STAGE1_TREE_SOURCE'
        source = matches[0]
        assert (source['outputs'].count(0) == 1 and source['output_kinds'][source['outputs'].index(0)] == 'tree'
                and edge['output'] == 0), 'STAGE1_TREE_SOURCE_PORT'
        assert all(source['ref'][k] == v for k, v in owner.items()), 'STAGE1_TREE_GRAPH_OWNER'
        sources.append(source['ref'])
    return sources


def stage1_tree_port(result):
    execution = result.get('execution') or {}
    node = result.get('node') or {}
    ports = (result.get('output') or {}).get('ports', [])
    if not any(port.get('port_kind') == 'tree' for port in ports):
        return None
    assert (result.get('status') == 'SUCCEEDED' and result.get('cleanup_complete') is True
            and execution.get('status') == 'completed' and isinstance(execution.get('execution_id'), str)
            and execution['execution_id'] and len(ports) == 1
            and all(isinstance(node.get(k), str) and node[k] for k in ('document_id', 'workflow_id', 'node_id'))), 'STAGE1_TREE_READ_RECEIPT'
    port = ports[0]
    assert (type(port['port']) is int and port['port'] == 0 and isinstance(port.get('port_guid'), str) and port['port_guid']
            and port.get('fresh') is True and port.get('freshness_basis') == 'completed_execution_port_source'
            and port.get('execution_id') == execution['execution_id']), 'STAGE1_TREE_READ_OWNER'
    return port


def stage1_calculator_source(contract):
    source = contract.get('source_identity', {})
    assert all(isinstance(source.get(key), str) and source[key] for key in ('node_id', 'port_guid')), (
        'STAGE1_TREE_CALCULATOR_SOURCE_UNVERIFIED: missing native identity from the prepared package')
    return source


def check_stage1_javascript_commit(admission, proof, session):
    request = admission['request']
    target = request['target']
    target_proof = proof.get('target', {})
    observed = target_proof.get('target', {}).get('node', {})
    node = target_proof.get('node') or {}
    done = proof.get('node_finish', {})
    assert (isinstance(session, str) and session and admission.get('session_id') == session
            and isinstance(admission.get('signature'), str) and admission['signature']
            and request.get('operation_id') == admission['operation_id']
            and observed.get('type') == target['type']
            and all(isinstance(node.get(key), str) and node[key] for key in ('document_id', 'workflow_id', 'node_id'))
            and observed.get('ref') == target.get('ref', node) == node
            and node['document_id'] == request.get('document_id')
            and node['workflow_id'] == request.get('workflow_ref', {}).get('workflow_id')
            and done.get('mode') == 'done'
            and done.get('explicit_execute_requested') is False and done.get('execution_id') is None
            and done.get('execution_started') is None
            and all(done.get(key) is True for key in ('settings_applied', 'wizard_commit_verified',
                                                    'graph_owner_verified', 'source_readback_verified', 'owned_done_settled'))
            ), 'STAGE1_TREE_PHASE_RECEIPT'
    return node


def check_stage1_javascript_execute(finish, execute, node):
    group = finish.get('execution_group') or {}
    execution_id = finish.get('execution_id')
    group_id = group.get('group_id')
    assert (finish.get('mode') == 'execute' and finish.get('execution_started') is True
            and isinstance(execution_id, str) and execution_id and group.get('node') == node
            and group.get('execution_id') == execute.get('execution_id') == execution_id
            and isinstance(group_id, str) and group_id and execute.get('group_id') == group_id
            and execute.get('owner_verified') is True and execute.get('status') == 'completed'), 'STAGE1_TREE_PHASE_RECEIPT'


def check_stage1_javascript_stop(admission, terminal, node, session, materialization_id=None):
    operation = admission['operation_id']
    assert (terminal.get('session_id') == session
            and terminal.get('action_key') == 'node.apply'), 'STAGE1_TREE_PHASE_RECEIPT'
    if terminal['phase'] == 'node_operation_released':
        receipt = terminal.get('receipt') or {}
        release = receipt.get('proof') or {}
        result = terminal['result']
        assert (terminal.get('signature') == admission['signature']
                and receipt.get('phase') == result.get('released_phase') == 'output_mapping'
                and receipt.get('receipt_id') == operation + ':output_mapping'
                and release.get('verified') is True and release.get('cleanup_complete') is True
                and all((release.get('node_context') or {}).get(key) == value for key, value in node.items())
                ), 'STAGE1_TREE_PHASE_RECEIPT'
    else:
        outcome = terminal.get('outcome') or {}
        assert (outcome.get('action_key') == 'node.apply' and outcome.get('operation_id') == operation
                and outcome.get('status') == 'FAILED' and outcome.get('cleanup_complete') is True
                ), 'STAGE1_TREE_PHASE_RECEIPT'
        result = outcome.get('output') or {}
    execution = result.get('execution') or {}
    status = 'not_requested' if materialization_id is None else 'completed'
    assert (result.get('status') == 'FAILED' and result.get('cleanup_complete') is True
            and result.get('operation_id') == operation and result.get('node') == node
            and result.get('pending_phase') is None and execution.get('status') == status
            and (materialization_id is None or 'pending_phase' in result)
            and execution.get('execution_id') == materialization_id
            and (result.get('output') or {}).get('ports') == []), 'STAGE1_TREE_PHASE_RECEIPT'


def check_stage1_javascript_policy_refusal(admission, journal, boundary, terminal, node, phase):
    verification = 'javascript_source_policy_closed'
    assert [event['phase'] for event in boundary] == [
        'node_phase_prepared', verification, 'node_phase_refused'
    ], 'STAGE1_TREE_PHASE_RECEIPT'
    prepared, closed, refused = boundary
    operation = admission['operation_id']
    receipt = refused.get('receipt') or {}
    pending = prepared.get('receipt') or {}
    proof = receipt.get('proof') or {}
    closure = proof.get('closed') or {}
    owner = closure.get('owner') or {}
    assert (terminal['phase'] == 'completed'
            and journal.index(prepared) < journal.index(closed) < journal.index(refused) < journal.index(terminal)
            and not any(event.get('phase') == 'node_phase_completed'
                        for event in journal[journal.index(prepared) + 1:])
            and all(event.get('session_id') == admission['session_id'] for event in boundary)
            and all(event.get('action_key') == 'node.apply' and event.get('signature') == admission['signature']
                    for event in (prepared, refused))
            and pending.get('phase') == receipt.get('phase') == proof.get('phase') == phase
            and pending.get('receipt_id') == receipt.get('receipt_id') == operation + ':' + phase
            and pending.get('before_node') == receipt.get('before_node') == proof.get('node') == node
            and type(pending.get('deadline')) is int
            and pending['deadline'] == receipt.get('deadline') == closure.get('deadline')
            and closed.get('proof') == proof and proof.get('operation_id') == owner.get('operation_id') == operation
            and all(owner.get(key) == value for key, value in node.items())
            and receipt.get('verification') == verification and receipt.get('status') == 'FAILED'
            and receipt.get('effect_possible') is True and pending.get('effect_possible') is True
            and receipt.get('cleanup_complete') is True and receipt.get('settings_unchanged') is True
            and closure.get('reason') in ('policy', 'stale_identity', 'stale_digest', 'effect_drift')
            and closure.get('source_read_discard_verified') is True
            and closure.get('check_callback_dispatched') is False), 'STAGE1_TREE_PHASE_RECEIPT'


def stage1_union_tree_ports(graph, target, sources):
    """Match native edge endpoints against the observed logical tree ports."""
    nodes = {node['ref']['node_id']: node for node in graph['nodes']}
    target_id = target['node_id']
    incoming = sorted((edge for edge in graph['links'] if edge['target'] == target_id),
                      key=lambda edge: edge['input'])
    ids = [edge.get('native_link_guid') for edge in graph['links']]

    def native_port(node, key, index):
        descriptors = [port for port in nodes[node].get(key, []) if port.get('port') == index]
        assert len(descriptors) == 1, 'STAGE1_TREE_NATIVE_PORT'
        guid = descriptors[0].get('port_guid')
        assert isinstance(guid, str) and guid, 'STAGE1_TREE_NATIVE_PORT'
        return guid

    for index, (edge, source) in enumerate(zip(incoming, sources)):
        guid = edge.get('native_link_guid')
        assert (isinstance(guid, str) and guid and ids.count(guid) == 1
                and edge.get('source_port_guid') == native_port(source['node_id'], 'tree_output_ports', 0)
                and edge.get('target_port_guid') == native_port(target_id, 'tree_input_ports', index)), (
            'STAGE1_TREE_NATIVE_EDGE')
    return native_port(target_id, 'tree_output_ports', 0), incoming


def stage1_union_private_read(candidates, window, result, port, session, action, edge_guid):
    matches = [event for index, event in candidates if window['execute'] < index < window['read']
               and event.get('session_id') == session and event.get('operation_id') == result['operation_id']]
    assert len(matches) == 1, 'STAGE1_TREE_PRIVATE_READ: expected one current read'
    event = matches[0]
    outcome = event.get('outcome') or {}
    context = outcome.get('node_context') or {}
    assert (event.get('action_key') == action and event.get('internal_provenance') == 'client_node_procedure_v1'
            and outcome.get('verified') is True and outcome.get('cleanup_complete') is True
            and context.get('verified') is True
            and all(context.get(key) == result['node'][key] for key in ('document_id', 'workflow_id', 'node_id'))
            and json.dumps(outcome.get('output'), sort_keys=True) == json.dumps(port, sort_keys=True)), (
        'STAGE1_TREE_PRIVATE_READ: output or owner changed')
    metadata = outcome.get('union_tree_metadata')
    assert (isinstance(metadata, dict) and metadata.get('edge_guid') == edge_guid
            and metadata.keys() == ({'fields'} if edge_guid is None else {'fields', 'edge_guid'})), (
        'STAGE1_TREE_PRIVATE_READ: native edge changed or metadata missing')
    return metadata


def audit_stage1_trees(case, expected, events, replies):
    contract = expected['tree_stage1']
    target_type = expected['tree_outputs'][0]['output_node_type']
    phases = contract['phases']
    union = contract['scenario'] == 'trees-uniontree'
    private_reads, proof_indices, warm_read_ids = {}, {}, set()
    original_source = stage1_calculator_source(contract) if contract['scenario'] == 'trees-calculatortree' else None
    prepared, steps, graphs, reads, launches = {}, {}, {}, [], []
    executions = []
    materialization_phases = ('materialization_start', 'materialization_execute')
    skipped_materializations = {}
    javascript_journals = {}
    pending_launches = {}
    for index, event in enumerate(events):
        operation = event.get('operation_id')
        kind = event.get('phase')
        if kind == 'node_apply_prepared':
            assert operation not in prepared, 'STAGE1_TREE_REPEAT_OPERATION'
            prepared[operation] = event
            steps[operation] = {}
            if union:
                proof_indices[operation] = {}
        receipt = event.get('receipt', {})
        skipped = kind == 'node_phase_completed' and receipt.get('status') == 'not_requested'
        if operation not in prepared:
            assert not skipped, 'STAGE1_TREE_PHASE_RECEIPT'
            continue
        admission = prepared[operation]
        node_type = admission['request']['target']['type']
        is_target = node_type == target_type
        if node_type == 'programming.javascript':
            javascript_journals.setdefault(operation, []).append(event)
        if kind == 'node_target_checkpoint' and event.get('internal_provenance') == 'node_target_v1':
            state = event['target_state']
            if state.get('completed') is True and state.get('final_graph'):
                assert event.get('session_id') == admission.get('session_id'), 'STAGE1_TREE_GRAPH_OWNER'
                graphs[operation] = state
        if is_target and kind in ('node_phase_prepared', 'node_phase_refused', 'node_phase_completed') and (
                event.get('receipt', {}).get('phase') == 'finish'):
            receipt = event['receipt']
            assert (event.get('signature') == admission['signature'] and event.get('session_id') == admission.get('session_id')
                    and receipt.get('receipt_id') == operation + ':finish'), 'STAGE1_TREE_RECEIPT_IDENTITY'
            if kind == 'node_phase_prepared' and admission['request']['finish'] == 'execute':
                pending_launches[operation] = index
            if (kind == 'node_phase_refused' and receipt.get('effect_possible') is False
                    and receipt.get('cleanup_complete') is True):
                pending_launches.pop(operation, None)
        if union and kind == 'node_port_output_read':
            private_reads.setdefault(operation, []).append((index, event))
        if kind not in ('node_phase_completed', 'node_checkpoint'):
            continue
        assert (event.get('signature') == admission['signature'] and event.get('session_id') == admission.get('session_id')), 'STAGE1_TREE_RECEIPT_IDENTITY'
        if kind == 'node_phase_completed':
            step = receipt['phase']
            value = receipt.get('value')
            assert (step not in steps[operation] and receipt.get('receipt_id') == operation + ':' + step
                    and isinstance(value, dict) and value.get('verified') is True
                    and value.get('cleanup_complete') is True), 'STAGE1_TREE_PHASE_RECEIPT'
            if skipped:
                request = admission['request']
                target = request['target']
                schema = request.get('parameters', {}).get('schema_mode')
                assert (contract['scenario'] in ('trees-joindatatree', 'trees-uniontree')
                        and target['type'] == 'programming.javascript' and request.get('mode') == 'script'
                        and request.get('finish') == 'execute' and target.get('kind') in ('new', 'existing')
                        and (schema == 'declared' or schema is None and target['kind'] == 'existing')
                        and step in materialization_phases and receipt.get('effect_possible') is False
                        and value.get('effect_possible') is False and value.get('materialization_required') is False
                        and value.get('schema_mode') == 'declared'
                        and value.get('execution_id') is None), 'STAGE1_TREE_PHASE_RECEIPT'
                skipped_materializations.setdefault(operation, []).append(step)
            else:
                assert receipt.get('status') == 'verified', 'STAGE1_TREE_PHASE_RECEIPT'
            steps[operation][step] = value
            if union:
                proof_indices[operation][step] = index
            if step == 'finish' and value.get('execution_started') is True:
                executions.append((index, operation))
            if is_target and step == 'finish':
                if value.get('execution_started') is True:
                    assert operation in pending_launches, 'STAGE1_TREE_UNADMITTED_EXECUTION'
                    launches.append((index, operation, pending_launches[operation]))
                pending_launches.pop(operation, None)
        else:
            result = event['result']
            port = stage1_tree_port(result)
            if port is None:
                continue
            proof = steps[operation]
            native = proof.get('execute', {})
            read = proof.get('read', {})
            assert (result.get('operation_id') == operation and proof.get('target', {}).get('node') == result['node']
                    and native.get('owner_verified') is True and native.get('status') == 'completed'
                    and native.get('execution_id') == port['execution_id']
                    and proof.get('finish', {}).get('execution_id') == read.get('execution_id') == port['execution_id']
                    and read.get('ports') == [port]
                    and (not union or json.dumps(read['ports'][0], sort_keys=True) == json.dumps(port, sort_keys=True))), (
                'STAGE1_TREE_NATIVE_READ')
            reads.append((index, event.get('session_id'), result, port))

    # A launch must have a distinct verified execution even when the complete
    # port is obtained later through a read-only operation.
    assert len(launches) == len(phases) and not pending_launches, 'STAGE1_TREE_EXECUTION_COUNT'
    package = expected['package_path']
    save_line = next((line for line, reply in replies if reply.get('cleanup_complete') is True
                      and save_confirmed(case, reply, package)
                      and (reply['output'].get('path') == package
                           or (reply['output'].get('package_ref') or {}).get('path') == package)), None)
    assert save_line is not None, 'STAGE1_TREE_SAVE_MISSING'
    deliveries = []
    for line, reply in replies:
        if reply.get('action_key') == 'operation.inspect':
            reply = reply.get('output', {}).get('outcome') or {}
        for result, port in ports(reply):
            if port.get('port_kind') == 'tree' and line < save_line:
                deliveries.append((line, result, port))

    def result_read(node, tree, session, start, end, execution_id=None, *, native_source=None, native_port=None, edge_guid=None):
        last_error = None
        if native_source:
            # A source execution supersedes earlier port evidence even when no ports were requested.
            latest = next(((index, steps[op]['finish']) for index, op in reversed(executions)
                           if index < end and prepared[op].get('session_id') == session
                           and steps[op].get('target', {}).get('node') == node), None)
            if latest:
                start, finish = latest
                execution_id = finish.get('execution_id')
                group = finish.get('execution_group') or {}
                assert (isinstance(execution_id, str) and execution_id and group.get('node') == node
                        and group.get('execution_id') == execution_id), f'STAGE1_TREE_EXECUTION_OWNER: {native_source}'
        for index, read_session, receipt, port in reversed(reads) if native_source else reads:
            if not (start < index < end and read_session == session and receipt['node'] == node):
                continue
            if execution_id is not None and port['execution_id'] != execution_id:
                if native_source:
                    raise AssertionError(f'STAGE1_TREE_FULL_READ: {native_source}: input read is from a different execution')
                continue
            try:
                metadata = None
                if union:
                    op = receipt['operation_id']
                    assert port['port_guid'] == native_port, 'STAGE1_TREE_SOURCE_CHANGED: native port'
                    metadata = stage1_union_private_read(private_reads.get(op, []), proof_indices[op],
                                                        receipt, port, session, prepared[op]['action_key'], edge_guid)
                rank = check_tree(port, {'stage1_tree': tree}, union_metadata=metadata)
                if union:
                    warm_read_ids.add(port['execution_id'])
            except AssertionError as error:
                if native_source:
                    raise AssertionError(f'STAGE1_TREE_FULL_READ: {native_source}: {error}') from error
                if union:
                    last_error = error
                continue
            binding = dict(node_id=node['node_id'], port_guid=port['port_guid'])
            if native_source:
                return None, binding, rank
            for line, delivered, received in deliveries:
                if (delivered.get('node') == node and delivered.get('operation_id') == receipt['operation_id']
                        and stage1_tree_port(delivered) == received == port
                        and (not union or json.dumps(received, sort_keys=True) == json.dumps(port, sort_keys=True))):
                    return line, binding, rank
        if native_source:
            raise AssertionError(f'STAGE1_TREE_FULL_READ: {native_source}: no current native input read before execution')
        if last_error is not None:
            raise AssertionError(f'STAGE1_TREE_FULL_READ: UnionTree: {last_error}') from last_error
        raise AssertionError('STAGE1_TREE_FULL_READ')

    target, target_port, seen, bindings, before = None, None, set(), {}, 0
    session = prepared[launches[0][1]].get('session_id')
    materialized_stops = {}
    failed_after_execute = set()
    for operation, admission in prepared.items():
        request = admission['request']
        proof = steps[operation]
        if not (contract['scenario'] in ('trees-joindatatree', 'trees-uniontree')
                and request['target']['type'] == 'programming.javascript'
                and request.get('mode') == 'script' and request.get('finish') == 'execute'):
            continue
        journal = javascript_journals[operation]
        boundary = [event for event in journal if event.get('phase') == 'node_checkpoint'
                    or (event.get('phase') in ('node_phase_prepared', 'node_phase_refused', 'node_phase_paused')
                        and event.get('receipt', {}).get('phase') in (*materialization_phases, 'finish', 'execute', 'read'))
                    or (event.get('phase') == 'javascript_source_policy_closed'
                        and event.get('proof', {}).get('phase') in ('materialization_start', 'finish'))]
        lifecycle = ('target', 'node_finish', *materialization_phases, 'finish', 'execute')
        recorded = tuple(phase for phase in proof if phase in lifecycle)
        if recorded in ((), ('target',)) and 'read' not in proof and not boundary:
            continue
        # Existing nodes can omit schema_mode from the request. The native
        # commit must establish it and agree with any other mode evidence.
        schema = proof.get('node_finish', {}).get('schema_mode')
        assert schema in ('declared', 'code') and all(
            evidence.get('schema_mode') in (None, schema) for evidence in (
                request.get('parameters', {}), *(proof.get(phase, {}) for phase in ('open', *materialization_phases)))
        ), 'STAGE1_TREE_PHASE_RECEIPT'
        node = check_stage1_javascript_commit(admission, proof, session)
        skipped = tuple(skipped_materializations.get(operation, ()))
        terminal, terminal_count = {}, 0
        for event in journal:
            if event.get('phase') == 'node_phase_completed':
                terminal = {}
            elif event.get('phase') in ('completed', 'node_operation_released') and event.get('action_key') == 'node.apply':
                terminal = event
                terminal_count += 1
        outcome = terminal.get('outcome') or {}
        assert outcome.get('status') != 'AMBIGUOUS', 'STAGE1_TREE_PHASE_RECEIPT'
        node_key = (node['document_id'], node['workflow_id'], node['node_id'])
        completed_at = {event['receipt']['phase']: index for index, event in enumerate(journal)
                        if event.get('phase') == 'node_phase_completed'}
        materialization_id = None
        if schema == 'code' and recorded in (lifecycle, lifecycle[:-2]):
            materialization, materialized = (proof[phase] for phase in materialization_phases)
            check_stage1_javascript_execute(materialization, materialized, node)
            materialization_id = materialized['execution_id']
        if recorded == lifecycle:
            if schema == 'code':
                # Materialization and final Execute are distinct native runs.
                assert materialization_id != proof['finish'].get('execution_id'), 'STAGE1_TREE_PHASE_RECEIPT'
            else:
                assert skipped == materialization_phases and not any(
                    event.get('receipt', {}).get('phase') in materialization_phases for event in boundary
                ), 'STAGE1_TREE_PHASE_RECEIPT'
            finish_boundary = [event for event in boundary
                               if event.get('receipt', {}).get('phase') == 'finish'
                               or event['phase'] == 'javascript_source_policy_closed']
            assert [event['phase'] for event in finish_boundary] in (
                [], ['node_phase_prepared']), 'STAGE1_TREE_PHASE_RECEIPT'
            if finish_boundary:
                pending = finish_boundary[0]
                assert (pending.get('action_key') == 'node.apply'
                        and pending.get('signature') == admission['signature'] and pending.get('session_id') == session
                        and pending['receipt'].get('receipt_id') == operation + ':finish'
                        and pending['receipt'].get('before_node') == node
                        and completed_at['materialization_execute'] < journal.index(pending) < completed_at['finish']
                        ), 'STAGE1_TREE_PHASE_RECEIPT'
            check_stage1_javascript_execute(proof['finish'], proof['execute'], node)
            assert node_key not in failed_after_execute, 'STAGE1_TREE_PHASE_RECEIPT'
            if schema == 'code' and outcome.get('status') == 'FAILED':
                failed_after_execute.add(node_key)
            finalized_at = completed_at['execute']
            assert finalized_at < completed_at.get('read', len(journal)), 'STAGE1_TREE_PHASE_RECEIPT'
            for event in boundary:
                if event['phase'] != 'node_checkpoint':
                    continue
                result = event['result']
                execution = result.get('execution') or {}
                assert (finalized_at < journal.index(event) and result.get('operation_id') == operation
                        and result.get('node') == node and execution.get('status') == 'completed'
                        and execution.get('execution_id') == proof['execute']['execution_id']
                        ), 'STAGE1_TREE_PHASE_RECEIPT'
            if node_key in materialized_stops:
                stopped_at, stopped_execution = materialized_stops.pop(node_key)
                result = outcome.get('output') or {}
                execution = result.get('execution') or {}
                assert (schema == 'code' and request['target']['kind'] == 'existing'
                        and stopped_at < events.index(admission)
                        and stopped_execution not in (materialization_id, proof['execute']['execution_id'])
                        and terminal_count == 1 and terminal.get('phase') == 'completed'
                        and terminal.get('session_id') == session and outcome.get('action_key') == 'node.apply'
                        and outcome.get('operation_id') == result.get('operation_id') == operation
                        and outcome.get('status') == result.get('status') == 'SUCCEEDED'
                        and outcome.get('cleanup_complete') is True and result.get('cleanup_complete') is True
                        and result.get('node') == node and result.get('pending_phase') is None
                        and execution.get('status') == 'completed'
                        and execution.get('execution_id') == proof['execute']['execution_id']
                        ), 'STAGE1_TREE_PHASE_RECEIPT'
            continue

        if materialization_id is not None:
            # At a refused finish the terminal execution still belongs to materialization.
            assert (not skipped and 'read' not in proof and node_key not in materialized_stops
                    and completed_at['materialization_execute'] < completed_at.get('output_mapping', -1)
                    and terminal_count == 1), 'STAGE1_TREE_PHASE_RECEIPT'
            materialization_boundary = [event for event in boundary
                                        if event.get('receipt', {}).get('phase') in materialization_phases]
            assert [(event['phase'], event['receipt']['phase']) for event in materialization_boundary] == [
                ('node_phase_prepared', phase) for phase in materialization_phases
            ], 'STAGE1_TREE_PHASE_RECEIPT'
            previous_phase_at = completed_at['node_finish']
            for event in materialization_boundary:
                receipt = event['receipt']
                phase = receipt['phase']
                assert (previous_phase_at < journal.index(event) < completed_at[phase]
                        and event.get('session_id') == session and event.get('action_key') == 'node.apply'
                        and event.get('signature') == admission['signature'] and receipt.get('before_node') == node
                        and receipt.get('receipt_id') == operation + ':' + phase
                        ), 'STAGE1_TREE_PHASE_RECEIPT'
                previous_phase_at = completed_at[phase]
            check_stage1_javascript_stop(admission, terminal, node, session, materialization_id)
            finish_boundary = [event for event in boundary if event not in materialization_boundary]
            check_stage1_javascript_policy_refusal(admission, journal, finish_boundary, terminal, node, 'finish')
            materialized_stops[node_key] = events.index(terminal), materialization_id
            continue

        # A terminal stop before Execute may leave a prefix of the skip receipts.
        # Keep it out of the execution and read evidence for a later operation.
        assert (recorded == ('target', 'node_finish', *skipped)
                and skipped == materialization_phases[:len(skipped)]
                and 'read' not in proof
                ), 'STAGE1_TREE_PHASE_RECEIPT'
        check_stage1_javascript_stop(admission, terminal, node, session)
        # A reported source-policy refusal still needs its journal proof if
        # all three boundary records are missing.
        policy_refusal_reported = any(
            str((report.get('error') or {}).get('message', '')).startswith('JavaScript source admission refused:')
            for report in (outcome, outcome.get('output') or {})
        )
        if boundary or policy_refusal_reported:
            if schema == 'code':
                assert not skipped and 'output_mapping' not in proof, 'STAGE1_TREE_PHASE_RECEIPT'
                phase = 'materialization_start'
            else:
                assert skipped == materialization_phases, 'STAGE1_TREE_PHASE_RECEIPT'
                phase = 'finish'
            check_stage1_javascript_policy_refusal(admission, journal, boundary, terminal, node, phase)
    assert not materialized_stops, 'STAGE1_TREE_PHASE_RECEIPT'
    for phase_index, (phase, (start, operation, launch)) in enumerate(zip(phases, launches)):
        end = launches[phase_index + 1][0] if phase_index + 1 < len(launches) else len(events)
        proof = steps[operation]
        node = proof.get('target', {}).get('node')
        finish, execution = proof['finish'], proof.get('execute', {})
        execution_id = finish.get('execution_id')
        assert (node and (target is None or node == target) and isinstance(execution_id, str)
                and execution_id and execution_id not in seen and finish.get('execution_group', {}).get('node') == node
                and finish['execution_group'].get('execution_id') == execution_id
                and execution.get('status') == 'completed' and execution.get('owner_verified') is True
                and execution.get('execution_id') == execution_id), 'STAGE1_TREE_EXECUTION_OWNER'
        target = node
        seen.add(execution_id)
        state = graphs.get(operation, {})
        assert state.get('targetId') == node['node_id'], 'STAGE1_TREE_GRAPH_MISSING'
        source_refs = stage1_tree_inputs(state['final_graph'], node, target_type, len(phase['inputs']))
        if original_source:
            assert source_refs[0]['node_id'] == original_source['node_id'], 'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED'
        assert prepared[operation].get('session_id') == session, 'STAGE1_TREE_EXECUTION_OWNER'
        native_port, edges = stage1_union_tree_ports(state['final_graph'], node, source_refs) if union else (None, [])
        line, observed, output_rank = result_read(node, phase['tree'], session, start, end, execution_id,
                                                  native_port=native_port)
        assert before < line and (target_port is None or target_port == observed), 'STAGE1_TREE_PHASE_ORDER'
        target_port, before = observed, line
        for input_index, (alias, source_node) in enumerate(zip(phase['inputs'], source_refs)):
            native_source = alias if contract['scenario'] in ('trees-joindatatree', 'trees-uniontree') else None
            previous = bindings.get(alias)
            if previous:
                assert source_node == previous[0], 'STAGE1_TREE_SOURCE_CHANGED'
                if not native_source:
                    continue
            edge = edges[input_index] if union else {}
            source_line, binding, source_rank = result_read(source_node, contract['sources'][alias], session, -1,
                                                            launch if native_source else start, native_source=native_source,
                                                            native_port=edge.get('source_port_guid'),
                                                            edge_guid=edge.get('native_link_guid'))
            if union and input_index == 0:
                assert alias == 'User' and source_rank is not None and output_rank == source_rank, (
                    'STAGE1_TREE_UNION_RANK_INHERITANCE')
            assert source_line is None or source_line < line, 'STAGE1_TREE_SOURCE_CHANGED'
            if previous:
                assert binding == previous[1], 'STAGE1_TREE_SOURCE_CHANGED'
            else:
                assert all(source_node != ref for ref, _ in bindings.values()), 'STAGE1_TREE_SOURCE_CHANGED'
            if original_source:
                assert binding == original_source, 'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED'
            bindings[alias] = (source_node, binding)

    if contract['scenario'] == 'trees-calculatortree':
        source, binding = bindings['source']
        line, observed, _ = result_read(source, contract['sources']['source'], session, launches[-1][0], len(events))
        assert before < line and binding == observed, 'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED'
        # Identical output cannot witness temporary edits. This runtime records
        # neither owned CalcTreeWizard expression states nor clone/move/delete receipts.
        raise AssertionError('STAGE1_TREE_CALCULATOR_EDITOR_UNVERIFIED: native ScratchTotal clone, move up and delete proof unavailable')
    saved = dict(target=target_port, inputs=[bindings[alias][1] for alias in phases[-1]['inputs']])
    if union:
        saved.update(warm_document_id=target['document_id'], warm_workflow_id=target['workflow_id'],
                     warm_execution_ids=sorted(warm_read_ids))
    return saved


def stage1_cold_tree_reads(graph, expected):
    contract = expected['tree_stage1']
    proof, phase = contract['saved'], contract['phases'][-1]
    target_contract = expected['tree_outputs'][0]
    targets = [node for node in graph['nodes'] if node['ref']['node_id'] == proof['target']['node_id']]
    assert len(targets) == 1, 'STAGE1_TREE_SAVED_TARGET'
    target = targets[0]['ref']
    sources = stage1_tree_inputs(graph, target, target_contract['output_node_type'], len(phase['inputs']))
    if contract['scenario'] == 'trees-calculatortree':
        original_source = stage1_calculator_source(contract)
        assert (proof['inputs'] == [original_source] and sources[0]['node_id'] == original_source['node_id']), (
            'STAGE1_TREE_CALCULATOR_SOURCE_CHANGED')
    assert [node['node_id'] for node in sources] == [binding['node_id'] for binding in proof['inputs']], 'STAGE1_TREE_SAVED_INPUTS'
    reads = [dict(node=source, port_guid=binding['port_guid'], treeContract=dict(stage1_tree=contract['sources'][alias]))
             for source, alias, binding in zip(sources, phase['inputs'], proof['inputs'])] + [
                 dict(node=target, port_guid=proof['target']['port_guid'], treeContract=target_contract)]
    if contract['scenario'] == 'trees-uniontree':
        assert (target['document_id'] != proof['warm_document_id']
                and target['workflow_id'] != proof['warm_workflow_id']), 'STAGE1_TREE_COLD_OWNER'
        target_port, edges = stage1_union_tree_ports(graph, target, sources)
        assert ([edge['source_port_guid'] for edge in edges] == [read['port_guid'] for read in reads[:-1]]
                and target_port == reads[-1]['port_guid']), 'STAGE1_TREE_SAVED_PORTS'
        for read, alias, edge in zip(reads, [*phase['inputs'], 'output'], [*edges, {}]):
            read['unionTree'] = dict(alias=alias, edge_guid=edge.get('native_link_guid'),
                                     warm_execution_ids=proof['warm_execution_ids'])
    if contract['scenario'] == 'trees-joindatatree':
        assert len({source['node_id'] for source in sources}) == 2, 'STAGE1_TREE_DISTINCT_INPUTS'
        edge = next(link for link in graph['links'] if link['target'] == target['node_id'] and link['input'] == 0)
        edge_guid = edge.get('native_link_guid')
        native_guids = [link['native_link_guid'].lower() for link in graph['links']
                        if isinstance(link.get('native_link_guid'), str)]
        assert (isinstance(edge_guid, str) and re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', edge_guid, re.I)
                and native_guids.count(edge_guid.lower()) == 1), 'STAGE1_TREE_JOIN_MAIN_EDGE'
        reads[0]['treeJoin'] = dict(node_id=target['node_id'], input=0, edge_guid=edge_guid, port_guid=reads[0]['port_guid'])
        reads[-1]['treeJoin'] = 'output'
    return reads


def check_union_tree_metadata(schema, expected_schema, metadata):
    fields = metadata.get('fields') if isinstance(metadata, dict) else None
    assert isinstance(fields, list), 'STAGE1_TREE_SCHEMA: missing private UnionTree metadata'
    by_path = {}
    for field in fields:
        path = field.get('path') if isinstance(field, dict) else None
        assert (isinstance(path, str) and path not in by_path
                and field.keys() <= {'path', 'DataKind', 'UsageType', 'DefaultUsageType'}), 'STAGE1_TREE_SCHEMA: native metadata path'
        by_path[path] = field
    rank = None
    for record, want in zip(schema, expected_schema):
        keys = want.keys() & {'data_kind', 'purpose'}
        if not keys:
            continue
        path = want['path']
        assert isinstance(record, dict) and record.get('path') == path, 'STAGE1_TREE_SCHEMA'
        field = by_path.get(path, {})
        if 'data_kind' in keys:
            kind = field.get('DataKind')
            # DataKind values documented in the bundled Loginom JavaScript Help (enum.md).
            assert (type(kind) is int and kind in (1, 2)
                    and {1: 'continuous', 2: 'discrete'}[kind] == want['data_kind']), (
                f'STAGE1_TREE_SCHEMA: {path} native data_kind missing or mismatched')
        if 'purpose' in keys:
            assert (want['purpose'] == 'unspecified'
                    and all(type(field.get(key)) is int and field[key] == 0
                            for key in ('UsageType', 'DefaultUsageType'))), (
                f'STAGE1_TREE_SCHEMA: {path} native purpose requires two explicit integer zeros')
        if path == '/details/rank':
            rank = dict(field, label=record.get('label'), type=record.get('type'))
    return rank


def check_tree(port, expected, *, union_metadata=None):
    tree = port.get('tree', {})
    assert port.get('port_kind') == 'tree' and port.get('sample_complete') is True and tree.get('complete') is True, 'TREE_INCOMPLETE'
    schema, instances = tree.get('schema', []), tree.get('instances', [])
    assert len(instances) == tree.get('node_count') and len(instances) <= 256 and tree.get('max_depth', 17) <= 16, 'TREE_LIMITS'
    if 'stage1_tree' in expected:
        wanted_schema = expected['stage1_tree']['schema']
        rank = None
        if union_metadata is not None:
            rank = check_union_tree_metadata(schema, wanted_schema, union_metadata)
            wanted_schema = [{k: v for k, v in field.items() if k not in ('data_kind', 'purpose')}
                             for field in wanted_schema]
        else:
            for record, want in zip(schema, expected['stage1_tree']['schema']):
                if isinstance(record, dict) and record.get('path') == want['path']:
                    for key in ('data_kind', 'purpose'):
                        if key in want:
                            assert key in record, f"STAGE1_TREE_SCHEMA: {want['path']} missing native {key}"
                            assert record[key] == want[key], f"STAGE1_TREE_SCHEMA: {want['path']} native {key} mismatch"
        for actual, wanted, key in [(schema, wanted_schema, 'schema'),
                                    (instances, expected['stage1_tree']['instances'], 'instances')]:
            assert len(actual) == len(wanted) and all(
                isinstance(record, dict) and want.keys() <= record.keys()
                and json.dumps({k: record[k] for k in want}, sort_keys=True) == json.dumps(want, sort_keys=True)
                for record, want in zip(actual, wanted)), 'STAGE1_TREE_' + key.upper()
        assert all(not {'is_null', 'value'} & record.keys() if record['type'] in ('array', 'object')
                   else 'children' not in record for record in instances), 'STAGE1_TREE_INSTANCES'
        return rank
    assert schema and schema[0]['path'] == '' and schema[0]['is_container'] and not schema[0]['is_array'], 'TREE_ROOT'
    assert [schema[i]['name'] for i in schema[0]['children']] == expected['schema_field_order'], 'TREE_SCHEMA_ORDER'
    branch = next(n for n in schema if n['path'] == '/items')
    assert branch['is_array'] and [schema[i]['name'] for i in branch['children']] == expected['item_field_order'], 'TREE_ITEM_ORDER'
    for path, kind in expected['schema_types'].items():
        actual = [n for n in schema if n['path'] == path]
        assert len(actual) == 1 and (actual[0]['type'] + '_array' if actual[0]['is_array'] else actual[0]['type']) == kind, 'TREE_SCHEMA_TYPE'
    for path, order in expected.get('nested_field_order', {}).items():
        parent = next(n for n in schema if n['path'] == path)
        assert [schema[i]['name'] for i in parent['children']] == order, 'TREE_NESTED_ORDER'
    if 'declared_schema' in expected:
        assert len(schema) == expected['schema_node_count'], 'TREE_SCHEMA_COUNT'
        for actual, want in zip(schema, expected['declared_schema']):
            assert all(actual.get(k) == v for k, v in want.items()), 'TREE_DECLARED_SCHEMA'
    wanted = []
    def walk(node, parent=None, schema_path=''):
        index = len(wanted)
        item = dict(node=node, parent=parent, schema_path=schema_path, children=[])
        wanted.append(item)
        for child in node.get('children', []):
            path = schema_path if node['type'] == 'array' else schema_path + '/' + child['path'].rsplit('/', 1)[-1]
            item['children'].append(walk(child, index, path))
        return index
    walk(expected['document'])
    assert len(instances) == len(wanted), 'TREE_INSTANCE_COUNT'
    for index, (actual, binding) in enumerate(zip(instances, wanted)):
        want = binding['node']
        kind = 'null' if actual.get('is_null') is True else actual['type']
        assert actual['index'] == index and actual['path'] == want['path'] and kind == want['type'], 'TREE_INSTANCE_ORDER_OR_TYPE'
        assert (actual['parent'] == binding['parent'] and 0 <= actual['schema_index'] < len(schema)
                and schema[actual['schema_index']]['path'] == binding['schema_path']), 'TREE_SCHEMA_BINDING'
        if actual.get('type') == 'variant':
            subtype = want.get('cell_type', 'null' if kind == 'null' else None)
            assert (schema[actual['schema_index']]['type'] == 'variant' and subtype is not None
                    and actual.get('cell_type') == subtype and actual.get('precision') == 'exact_native'
                    and actual.get('native', {}).get('tag') == {'null': 1, 'real': 5, 'datetime': 7, 'string': 8, 'boolean': 11, 'integer': 20}.get(subtype)
                    and actual.get('is_null') is (subtype == 'null')
                    and type(actual.get('value')) is type(want['value']) and actual.get('value') == want['value']), 'TREE_VARIANT'
        elif 'children' in want:
            assert actual['children'] == binding['children'], 'TREE_CHILDREN'
        elif kind == 'integer':
            assert actual.get('is_null') is False and actual.get('precision') == 'exact_integer' and actual.get('value') == want['value'], 'TREE_INT64'
        elif kind == 'real':
            assert (actual.get('is_null') is False and actual.get('precision') == '17_significant_digits'
                    and type(actual.get('value')) in (int, float) and Decimal(str(actual.get('value'))) == Decimal(want['value'])), 'TREE_REAL'
        elif kind == 'datetime':
            assert (actual.get('is_null') is False and actual.get('precision') == 'millisecond'
                    and actual.get('representation') == 'local_datetime'
                    and isinstance(actual.get('value'), str)
                    and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}', actual['value'])
                    and actual['value'] == want['value']), 'TREE_DATETIME'
        else:
            assert actual.get('value') == want['value'] and (kind != 'boolean' or type(actual.get('value')) is bool), 'TREE_SCALAR'
            assert actual.get('is_null') is (kind == 'null') and (kind != 'null' or actual.get('precision') == 'exact_null'), 'TREE_NULL'


def downloaded_csv(profile, destination):
    files = [p for p in profile.rglob(Path(destination).name) if 'artifacts/input/' not in str(p)]
    assert len(files) == 1, 'DOWNLOAD_MISSING_OR_AMBIGUOUS'
    return files[0]


def wait_for_phase_exit(pid, timeout):
    # Keep the leader unreaped so the group ID cannot be reused during teardown.
    end = time.monotonic() + timeout
    while os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
        remaining = end - time.monotonic()
        if remaining <= 0: return False
        time.sleep(min(0.1, remaining))
    return True


class Runner:
    def __init__(self, directory):
        self.out = directory
        self.report = read(directory / 'results.json')
        self.options = read(directory / 'request.json')
        requested_budget = int(self.options.get('batch_budget_seconds') or 85 * 60)
        requested_model_timeout = int(self.options.get('model_timeout') or 0)
        num_runs = max(1, len(self.report.get('runs') or []))
        effective_budget = max(requested_budget, requested_model_timeout * num_runs + 900) if requested_model_timeout else requested_budget
        self.deadline = self.report['started'] + effective_budget
        self.model_id = self.options.get('model') or MODEL
        self.model_variant = self.options.get('variant') if 'variant' in self.options else (
            SUPPORTED_MODELS[self.model_id][2] if self.model_id in SUPPORTED_MODELS else VARIANT
        )
        self.external_secrets = []
        self.last_model_start = 0
        self.current = None
        self.env = {
            k: v for k, v in os.environ.items()
            if not k.startswith(('MULTICA_', 'CODEX_', 'ISC_')) and k not in ('LOGINOM_AI_AGENT_CLI_BUNDLE', DW_SECRET_ENV)
        }
        self.env['LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT'] = self.options.get('viewport', '1280x800')
        proxy = self.env.get('HTTP_PROXY') or self.env.get('http_proxy') or 'http://127.0.0.1:2080'
        https_proxy = self.env.get('HTTPS_PROXY') or self.env.get('https_proxy') or proxy
        direct_hosts = 'localhost,127.0.0.1,::1,app.loginom.ai,mcp.loginom.ai'
        inherited_bypasses = (self.env.get('NO_PROXY', '').strip(), self.env.get('no_proxy', '').strip())
        bypasses = '*' if '*' in inherited_bypasses else ','.join(dict.fromkeys(
            host.strip() for entries in (direct_hosts, *inherited_bypasses)
            for host in entries.split(',') if host.strip()))
        self.env.update(LOGINOM_AI_AGENT_EXPERIMENTAL_WEBSOCKETS='false', HTTP_PROXY=proxy, http_proxy=proxy,
                        HTTPS_PROXY=https_proxy, https_proxy=https_proxy, NO_PROXY=bypasses, no_proxy=bypasses)

    def memory(self, pid):
        # Observe only descendants of the exact command we launched. Never keep
        # argv (setup or prompt arguments can be private) in the memory journal.
        pending, seen, totals = [pid], set(), dict(agent=0, host=0, runtime=0)
        while pending:
            current = pending.pop()
            if current in seen: continue
            seen.add(current)
            try:
                proc = Path('/proc') / str(current)
                pending.extend(map(int, (proc / 'task' / str(current) / 'children').read_text().split()))
                args = (proc / 'cmdline').read_bytes().split(b'\0')
                role = ('agent' if current == pid else
                        'host' if any(arg.endswith(b'/node-host.mjs') for arg in args) else
                        'runtime' if any(arg.endswith(b'/managed-entry.mjs') for arg in args) else None)
                if role:
                    match = re.search(r'^VmRSS:\s+(\d+) kB$', (proc / 'status').read_text(), re.M)
                    if match: totals[role] += int(match[1]) * 1024
            except (OSError, ValueError): pass  # A child may exit between /proc reads.
        return totals

    def save(self):
        secrets = getattr(self, 'external_secrets', ())
        check_result_secrets(self.report, secrets)
        rendered = summary(self.report)
        check_text_secrets(rendered, secrets)
        write(self.out / 'results.json', self.report)
        (self.out / 'summary.md').write_text(rendered)

    def failure(self, result, error, folder):
        secrets = getattr(self, 'external_secrets', ())
        raw_detail = str(error)
        safe_detail = redact_secrets(raw_detail, secrets)
        failure_class = 'SECRET_IN_RESULT' if safe_detail != raw_detail else (raw_detail.split(':')[0] or type(error).__name__)
        result.update(status='UNKNOWN' if isinstance(error, TimeoutError) else 'FAIL', failure_class=failure_class, detail=safe_detail, failure_load=list(os.getloadavg()), failed_phase=self.report['phase'], failed_at=time.time())
        journal = folder / (result['scenario'] + '-checks.jsonl')
        result['location'] = str(journal) + ':1'
        check_result_secrets(result, secrets)
        journal.write_text(json.dumps(result, ensure_ascii=False) + '\n')

    def phase(self, name, command, folder, timeout=1800, stdin=None, env=None, cwd=None):
        timing = dict(name=name, scenario=self.current['scenario'] if self.current else None,
                      queued=time.time(), started=None)
        self.report.setdefault('phase_timings', []).append(timing)
        self.report['phase'] = 'gate:' + name
        self.report['phase_folder'] = str(folder)
        self.save()
        try:
            model_phase = name in ('model', 'model-missing', 'model-sidecar', 'model-new-month')
            spacing = self.options['spacing'] if model_phase else 0
            while True:
                if time.time() >= self.deadline: raise TimeoutError('load/spacing budget')
                if load_ready(os.getloadavg(), self.options['host_load_max']) and time.time() - self.last_model_start >= spacing: break
                time.sleep(1)
            timing['started'] = time.time()
            if model_phase: self.last_model_start = timing['started']
            self.report['phase'] = name
            if self.current is not None:
                self.current.setdefault('started', timing['started'])
                self.current.setdefault('start_load', list(os.getloadavg()))
            self.save()
            with (folder / (name + '.stdout')).open('wb') as stdout, (folder / (name + '.stderr')).open('wb') as stderr, (folder / 'loads.jsonl').open('a') as loads:
                child = subprocess.Popen(list(map(str, command)), cwd=cwd or folder, env=env or self.env, stdin=subprocess.PIPE if stdin else subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
                self.report['child_pid'] = child.pid
                self.save()
                if stdin:
                    child.stdin.write(stdin.encode())
                    child.stdin.close()
                end = min(self.deadline, time.time() + timeout)
                while child.poll() is None:
                    loads.write(json.dumps({'at': time.time(), 'phase': name, 'load': os.getloadavg(), 'rss_bytes': self.memory(child.pid)}) + '\n')
                    loads.flush()
                    if time.time() >= end:
                        pid = child.pid
                        if pid in (os.getsid(0), os.getpgrp()) or (os.getsid(pid), os.getpgid(pid)) != (pid, pid):
                            raise RuntimeError('Cannot terminate an unowned phase group')
                        try:
                            # The CLI owns runtime close/ACK, which may take 90 seconds.
                            os.kill(pid, signal.SIGINT)
                            if not wait_for_phase_exit(pid, 100):
                                os.killpg(pid, signal.SIGINT)
                                wait_for_phase_exit(pid, 40)
                        finally:
                            try: os.killpg(pid, signal.SIGKILL)
                            except ProcessLookupError: pass
                            child.wait()
                        raise TimeoutError(name + ' deadline')
                    try: child.wait(timeout=1)
                    except subprocess.TimeoutExpired: pass
                assert child.returncode == 0, f'{name} exit={child.returncode}: {folder / (name + ".stderr")}:1'
        finally:
            timing['finished'] = time.time()
            timing['queue_seconds'] = (timing['started'] if timing['started'] is not None else timing['finished']) - timing['queued']
            secrets = getattr(self, 'external_secrets', ())
            leaked = False
            for suffix in ('.stdout', '.stderr'):
                log_file = folder / (name + suffix)
                if secrets and timing['started'] is not None and log_file.is_file():
                    raw = log_file.read_text(encoding='utf-8', errors='replace')
                    try:
                        check_text_secrets(raw, secrets)
                    except RuntimeError:
                        log_file.write_text(redact_secrets(raw, secrets), encoding='utf-8')
                        leaked = True
            timing['duration_seconds'] = timing['finished'] - timing['started'] if timing['started'] is not None else 0
            self.save()
            if leaked:
                raise RuntimeError('SECRET_IN_RESULT')

    def build(self):
        cache = Path.home() / '.cache/loginom-run-check' / socket.gethostname() / self.report['head']
        build = Path(self.options['build']) if self.options['build'] else cache / 'cli'
        cache.mkdir(parents=True, exist_ok=True)
        # Same-SHA runs share both source/node_modules and the final artifact.
        # Lock before checking either, and let the OS release it on worker exit.
        with (cache / 'prepare.lock').open('a') as lock:
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.time() >= self.deadline: raise TimeoutError('build preparation lock deadline')
                    time.sleep(1)
            if not (build / 'cli-manifest.json').exists():
                assert not self.options['build'], 'Provided build has no manifest'
                source = cache / 'source'
                if not source.exists(): git('worktree', 'add', '--detach', str(source), self.report['head'])
                restore_source_modes(source)
                assert git('rev-parse', 'HEAD', cwd=source) == self.report['head'] and not git('status', '--porcelain', cwd=source), 'Dirty build source'
                bun = Path.home() / '.cache/loginom-bootstrap/bun-linux-x64/bun'
                env = dict(self.env, LOGINOM_AI_AGENT_NODE_SOURCE=os.environ.get('LOGINOM_AI_AGENT_NODE_SOURCE') or str(next((Path.home() / '.cache/loginom-bootstrap/node').glob('*/bin/node'))), LOGINOM_AI_AGENT_BROWSER_SOURCE=os.environ.get('LOGINOM_AI_AGENT_BROWSER_SOURCE', str(Path.home() / '.cache/loginom-wave2-browsers')), LOGINOM_AI_AGENT_BROWSER_RECOVERY='1')
                # Keep Bun's shared warm cache; serialize installations across
                # SHAs on this host, releasing the lock before compilation.
                with (cache.parent / 'bun-install.lock').open('a') as install_lock:
                    while True:
                        try:
                            fcntl.flock(install_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            break
                        except BlockingIOError:
                            if time.time() >= self.deadline: raise TimeoutError('bun install lock deadline')
                            time.sleep(1)
                    self.phase('dependencies', ['nice', '-n', '19', bun, 'install', '--frozen-lockfile', '--ignore-scripts', '--linker', 'hoisted'], cache, env=env, cwd=source)
                restore_source_modes(source)
                assert not git('status', '--porcelain', cwd=source), 'Dependencies modified tracked source'
                self.phase('build', ['nice', '-n', '19', bun, '--no-install', 'run', 'script/build-cli.ts', build, '--no-archive', *(['--baseline'] if socket.gethostname().split('.')[0] == 'mas2' else [])], cache, env=env, cwd=source / 'packages/loginom-host')
            meta = read(build / 'cli-manifest.json')['metadata']
        assert meta['sourceCommit'] == self.report['head'] and meta['sourceDirty'] is False, 'Build SHA/cleanliness mismatch'
        assert (build / 'resources/loginom/help/help-manifest.json').is_file(), 'Build has no shipped Loginom Help'
        build_sha256 = compute_build_sha256(build)
        expected_sha256 = self.options.get('build_sha256')
        if expected_sha256:
            assert build_sha256 == expected_sha256, 'BUILD_SHA256_MISMATCH'
        self.report.update(build=str(build), build_sha256=build_sha256, metadata=meta)
        self.save()
        return build

    def prepare_d87(self, name, folder):
        spec = scenario(name)
        fixtures = folder / 'fixtures'
        fixtures.mkdir()
        (fixtures / 'data').mkdir()
        source = fixtures / ('d87-' + str(time.time_ns()) + '-' + name + ('.xlsx' if name == 'X1' else '.csv'))
        # Register ownership before generation, so interrupted generation is cleaned too.
        self.current['dataset'] = str(source)
        self.phase('generate', ['nice', '-n', '19', sys.executable, '-B',
                   REPO / 'scripts/node-acceptance/large-dataset-gen.py', '--output', source,
                   '--manifest', fixtures / 'manifest.json', *spec['generator']], folder)
        manifest = read(fixtures / 'manifest.json')
        if spec.get('upload_only'):
            write(fixtures / 'expected.json', {'nodes': [], 'outputs': []})
            (fixtures / 'task.md').write_text('Загрузи ' + str(source) + ' в Loginom.\n')
            return dict(spec, source=fixtures, prompt=fixtures / 'task.md', data=fixtures / 'data', local_file=source)
        write(fixtures / 'expected.json', {
            'nodes': [], 'outputs': [{'output_node_type': 'export_input', 'ordered': False,
            'columns': [{'name': 'region', 'label_any': True, 'type': 'string'},
                        {'name': 'amount_sum', 'name_any': True, 'label_any': True, 'type': 'real', 'tolerance': {'abs': .01}},
                        {'name': 'row_count', 'name_any': True, 'label_any': True, 'type': 'integer'}],
            'rows': [{'region': region, 'amount_sum': total / 100,
                      'row_count': manifest['records_by_region'][region]}
                     for region, total in manifest['sums_minor_by_region'].items()]}]})
        prompt = ('В файле ' + str(source) + ' продажи по регионам. '
                  'Загрузи исходный файл в свою личную папку без переименования. '
                  'Построй группировку по region: сумма amount и количество всех строк (считай непустой region). '
                  'В итоге нужны ровно три поля: region, сумма и количество; имена двух мер свободные. '
                  'Не заменяй исходные данные агрегатами и не обрабатывай их внешним кодом. ')
        if name == 'X1':
            prompt += 'Excel XLSX, лист Sales, одна строка заголовка; типы: region строка, amount вещественный, date дата/время, note строка. '
        else:
            prompt += ('CSV UTF-8, разделитель точка с запятой, десятичный разделитель запятая, '
                       'кавычка двойная, маркер пропуска NULL, первая строка заголовок. '
                       'Типы: region строка, amount вещественный, note строка. ')
        (fixtures / 'task.md').write_text(prompt + 'Выгрузи и скачай результат в result.csv.\n')
        return dict(spec, source=fixtures, prompt=fixtures / 'task.md', data=fixtures / 'data', local_file=source)

    def cleanup_d87(self, folder, login, build):
        source = Path(self.current['dataset'])
        try:
            names = {source.name}
            manifest = folder / 'fixtures/manifest.json'
            size = read(manifest)['bytes'] if manifest.exists() else None
            def destinations(value):
                if isinstance(value, dict):
                    upload = value.get('upload')
                    destination = value.get('destination') or (upload.get('destination') if isinstance(upload, dict) else None)
                    if value.get('bytes') == size and isinstance(destination, str):
                        path = Path(destination)
                        if str(path.parent) != login['package_directory'].rstrip('/') or not re.fullmatch(r'(?:[a-f0-9]{64}-(?:[0-9]+-)?)?' + re.escape(source.name), path.name):
                            raise ValueError('D87 receipt destination is outside the owned source naming/directory')
                        names.add(path.name)
                    for item in value.values(): destinations(item)
                if isinstance(value, list):
                    for item in value: destinations(item)
            # Native server fixtures have one exact, privately seeded name;
            # an exported CSV can have identical bytes without being an upload.
            for journal in ([] if self.current.get('native_server_fixture') else folder.glob('*/model.stdout')):
                for _, event in records(journal):
                    part = event.get('part', {})
                    state = part.get('state', {})
                    if event.get('type') != 'tool_use' or state.get('status') != 'completed' or not part.get('tool', '').startswith('loginom_'): continue
                    try: reply = json.JSONDecoder().raw_decode(state.get('output', ''))[0]
                    except (ValueError, TypeError): continue
                    destinations(reply)
            config = folder / 'dataset-cleanup-config.json'
            write(config, dict(login=login, names=sorted(names),
                               **(dict(native_server_import=True) if self.current.get('native_server_fixture') else {})))
            self.phase('dataset-cleanup', [build / 'resources/loginom/bin/node',
                       REPO / 'scripts/node-acceptance/d87-cleanup.mjs', build / 'resources/loginom',
                       config, folder / 'dataset-cleanup'], folder, timeout=180)
            self.current['dataset-cleanup'] = 'storage PASS'
        finally:
            # Only files owned by this run; preserve private manifest and fail logs.
            for file in folder.rglob('*'):
                if file.is_file() and not file.is_symlink() and (file == source or file.stat().st_size >= 1000000000):
                    file.unlink()
            self.current['dataset-cleanup'] = self.current.get('dataset-cleanup', 'storage FAIL') + '; disk PASS'

    def text_mask_directory(self, login, case=None):
        # Excel C4 scenarios share a batch: each owns its own mask directory.
        return login['package_directory'].rstrip('/') + '/' + self.out.name + ('-' + case if case else '') + '-mask'

    def fs_directory(self, case, login):
        return login['package_directory'].rstrip('/') + '/' + self.out.name + '-js-fs-' + case

    def fs_files(self, spec, folder, login, build, phase, prepare=False, path_action=None):
        case = spec['fs_case']
        child = {'read': 'input', 'write': 'output', 'operations': 'operations', 'effects': 'effects', 'paths': None, 'errors': 'errors'}[case]
        parent = self.fs_directory(case, login)
        oracle = spec['source'].parent / 'oracle.py'
        self.phase('fs-expected', [sys.executable, '-B', oracle, '--case', case, '--check'], folder, timeout=60)
        books = [dict(fixture=str(spec['source'].parent / 'fixtures' / name), destination=parent + '/input/' + name)
                 for name in ['utf8.txt', 'utf16le.txt', 'cp1251.txt', 'bytes.bin']] if prepare and case == 'read' else []
        if case == 'paths' and (prepare or path_action == 'sidecar'):
            books = [dict(fixture=str(spec['source'].parent / 'fixtures/sidecar.txt'),
                          destination=parent + ('/original/' if prepare else '/moved/') + self.out.name + '-sidecar.txt')]
        config = dict(login=login, books=books, fs_fixture=True, overwrite='reject')
        if case == 'errors':
            config['fs_error_audit'] = True
            if prepare: config['fs_error_seed'] = parent + '/errors'
        if case == 'paths':
            config['fs_scope'] = parent
            if path_action == 'move':
                config['fs_move'] = {'from': parent + '/original/paths.lgp', 'to': parent + '/moved/paths.lgp'}
        if prepare:
            config['text_folders'] = dict(parent=Path(parent).name, children=['original', 'moved'] if case == 'paths' else [child])
        if not prepare or books or case == 'errors':
            config['fs_audit'] = parent if case == 'paths' else parent + '/' + child
        write(folder / (phase + '.json'), config)
        self.phase(phase, [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                          build / 'resources/loginom', folder / (phase + '.json'), folder / phase], folder, timeout=300)
        proof = read(folder / phase / 'result.json')
        assert all(proof['cleanup'].get(k) is True for k in ['package_closed', 'logged_out']), 'FS_AUDIT_CLEANUP_MISSING'
        if case == 'errors':
            self.phase(phase + '-bytes', [sys.executable, '-B', oracle, '--case', case,
                '--keep-file', folder / phase / 'keep.txt', '--inventory', folder / phase / 'inventory.json'], folder, timeout=60)
        elif not prepare or books:
            execution_count = str(read(spec['source'].parent / ('js-fs-' + case) / 'expected.json')['effect_executions'][phase.removeprefix('fs-')]) if case == 'effects' else ('3' if phase == 'fs-cold' else '2')
            self.phase(phase + '-bytes', [sys.executable, '-B', oracle, '--case', case, '--archive',
                       folder / phase / 'files.zip', '--folder', child,
                       '--execution', execution_count] if case != 'paths' else
                       [sys.executable, '-B', oracle, '--case', case, '--archive', folder / phase / 'files.zip',
                        '--folder', Path(parent).name, '--phase', phase.removeprefix('fs-'),
                        '--sidecar', self.out.name + '-sidecar.txt'], folder, timeout=60)
            if case == 'effects':
                journals = sorted((folder / 'profile').glob('loginom/runtime/generations/*/chats/*/attempts/*/execution-events.jsonl'))
                if phase == 'fs-cold': journals.append(folder / 'cold/execution-events.jsonl')
                from zipfile import ZipFile
                with ZipFile(folder / phase / 'files.zip') as archive: ledger = archive.read(child + '/ledger.txt')
                write(folder / (phase + '-executions.json'), check_fs_effect_executions(journals, ledger, int(execution_count)))
        self.current['fs-bytes'] = phase + ' PASS'
        return folder / phase / 'files.zip'

    def xml_export_storage(self, folder, login, build, phase):
        parent = self.out.name + '-' + folder.parent.name + '-xml'
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', parent):
            # Use a run-specific name accepted by both the seeder and the audit.
            # The digest suffix keeps it separate from the existing *-xml names.
            parent = 'xml-' + hashlib.sha256(os.fsencode(folder)).hexdigest()
        run_directory = login['package_directory'].rstrip('/') + '/' + parent
        directory = run_directory + '/output'
        config = dict(login=login, books=[], overwrite='reject')
        if phase == 'xml-export-before':
            # The seeder refuses a pre-existing parent and creates its only child empty.
            config['text_folders'] = dict(parent=parent, children=['output'])
        else:
            config['fs_audit'] = run_directory
        write(folder / (phase + '.json'), config)
        self.phase(phase, [build / 'resources/loginom/bin/node',
                          REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                          build / 'resources/loginom', folder / (phase + '.json'), folder / phase], folder, timeout=300)
        proof = read(folder / phase / 'result.json')
        assert all(proof['cleanup'].get(k) is True for k in ['package_closed', 'logged_out']), 'XML_STORAGE_CLEANUP'
        return directory, folder / phase / 'files.zip'

    def source_dir(self, spec, login):
        # The one server directory whose paths the task receives for its sources.
        if spec.get('text_mask') or spec.get('excel_multi'): return self.text_mask_directory(login, spec.get('excel_multi'))
        if spec.get('text_list_sources') or spec.get('seed_files'): return login['package_directory'].rstrip('/')
        # A space in the parent path is part of the owner's observed request.
        if spec.get('text_folder_masks'): return login['package_directory'].rstrip('/') + '/' + self.out.name + ' Silent Talk'
        return None

    def text_mask_inputs(self, spec, folder, login, build, *, late=False):
        directory = self.text_mask_directory(login, spec.get('excel_multi'))
        name = Path(directory).name
        files = [spec['data'] / 'variants/sales_2026-03.csv'] if late else [spec['data'] / f for f in spec['input_files']]
        books = [dict(fixture=str(f), destination=directory + '/' + f.name) for f in files]
        phase = 'text-mask-new-month-input' if late else 'text-mask-inputs'
        write(folder / (phase + '.json'), dict(login=login, overwrite='reject', books=books,
                                             text_mask_directory=dict(name=name, create=not late)))
        self.phase(phase, [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                          build / 'resources/loginom', folder / (phase + '.json'), folder / phase], folder, timeout=300)
        delivered = read(folder / phase / 'result.json')
        assert [d['destination'] for d in delivered['delivered']] == [b['destination'] for b in books], 'TEXT_MASK_INPUT_DELIVERY_MISSING'
        assert all(delivered['cleanup'].get(k) is True for k in ['package_closed', 'logged_out']), 'TEXT_MASK_INPUT_CLEANUP_MISSING'
        return books

    def observe_calculator_seed(self, spec, folder, source_path, login, build):
        source = read(spec['source'] / 'expected.json')['source']
        seed_config = folder / 'seed-config.json'
        seed_expected = folder / 'seed-expected.json'
        output = folder / 'seed-read'
        write(seed_config, {'loginom_url': login['url'], 'workflow_profile': {
            'loginom_user': login['username'], 'password': login['password'],
            'passwordless_login': login.get('passwordless_login', False),
        }})
        write(seed_expected, dict(package_path=source_path, nodes=[], outputs=[],
                                  tree_stage1_seed=source['logical_node'],
                                  tree_outputs=[dict(stage1_tree=stage1_flat_tree(source['schema'], source['document']))]))
        try:
            self.phase('calculator-seed', [build / 'resources/loginom/bin/node',
                       REPO / 'scripts/node-acceptance/cold-check.mjs', '--config', seed_config,
                       '--resources', build / 'resources/loginom', '--saved', source_path,
                       '--expected', seed_expected, '--output', output], folder)
        finally:
            seed_config.unlink()
        proof = read(output / 'result.json')
        reads = proof.get('tree_outputs', [])
        cleanup = proof.get('cleanup', {})
        assert (proof.get('status') == 'PASS' and proof.get('path') == source_path
                and cleanup.get('package_closed') is True and cleanup.get('logged_out') is True
                and len(reads) == 1), 'STAGE1_TREE_CALCULATOR_SOURCE_UNVERIFIED'
        # Document and workflow refs belong to the browser session. The native
        # node and port GUIDs are the identities carried through Save As.
        return stage1_calculator_source({'source_identity': dict(
            node_id=reads[0]['node']['node_id'], port_guid=reads[0]['output']['port_guid'])})

    def model(self, case, folder, profile, workspace, package, login, build, session=None):
        dw_password = None
        if case in DW_SCENARIOS:
            require_dw_connection(login)
            login = dict(login)
            dw_password = login.pop('dw_password')
        spec = (self.prepared_case if isinstance(case, str) and case in D87 and not getattr(self, 'options', {}).get('case_root') else
                dict(source=case, prompt=case / 'task.md', data=case / 'data')
                if isinstance(case, Path) else scenario(case, getattr(self, 'options', {}).get('case_root'),
                    cases=getattr(self, 'options', {}).get('cases')))
        src = spec['source']
        prompt = spec['prompt'].read_text().replace('{{PACKAGE_PATH}}', package)
        if dw_password is not None:
            prompt += (
                '\nПараметры тестового подключения Deductor Warehouse (Firebird): '
                f'connection_string={json.dumps(login["dw_connection_string"], ensure_ascii=False)}, '
                f'login={json.dumps(login["dw_user"], ensure_ascii=False)}, '
                f'character_set={json.dumps(login.get("dw_character_set", "UTF8"), ensure_ascii=False)}, '
                f'auth.password_ref={{"env":"{DW_SECRET_ENV}"}}. Не выводи пароли и секреты.\n'
            )
        if spec.get('native_server_import'):
            spec['data'] = folder / 'server-inputs'
            source = spec['data'] / spec['input_files'][0]
            name = 'native-import-' + hashlib.sha256(str(folder).encode()).hexdigest()[:20] + source.suffix
            owned = source.with_name(name)
            self.current.update(dataset=str(owned), native_server_fixture=True)
            self.phase('server-inputs', [sys.executable, '-B', spec['oracle'], '--generate', spec['data'],
                       '--case', case], folder, timeout=60)
            source.rename(owned)
            prompt = prompt.replace(source.name, owned.name)
            spec['input_files'] = [owned.name]
            (folder.parent / 'fixtures').mkdir(exist_ok=True)
            write(folder.parent / 'fixtures/manifest.json', dict(bytes=owned.stat().st_size))
        if spec.get('tree_stage1') == 'trees-calculatortree':
            prompt += f'\nВходной пакет для этой попытки: {login["stage1_source_path"]}.'
        if spec.get('prepared_table_source'):
            prompt += f'\nПодготовка источника: новый собственный пакет уже создан для этой попытки по пути {package}. Открой его; исходная таблица {spec["prepared_table_source"]} содержит запрошенные When и Value с заданными native типами. Не заменяй её новым импортом rows.csv: CSV служит описанием исходных строк.'
        if spec.get('prepared_tree_source'):
            prompt += f'\nПодготовка источника: новый собственный пакет уже создан для этой попытки по пути {package}. Открой его; узел {spec["prepared_tree_source"]} уже выдаёт дерево документа с заданными метками узлов. Не строй дерево заново и не меняй его метки.'
        if spec.get('fs_case'):
            prompt = prompt.replace('{{FS_ROOT}}', self.fs_directory(spec['fs_case'], login))
            prompt = prompt.replace('{{SIDECAR_NAME}}', self.out.name + '-sidecar.txt')
            self.fs_files(spec, folder, login, build, 'fs-fixtures', prepare=True)
        if spec.get('excel_mode') == 'replace': prompt = prompt.replace('existing.xlsx либо\nexisting.xls', 'existing.xlsx')
        if spec.get('lgd') == 'roundtrip':
            lgd_destination = login['package_directory'].rstrip('/') + '/' + self.out.name + '-' + folder.parent.name + '-roundtrip.lgd'
            prompt = prompt.replace('{{EXPORT_DIRECTORY}}/roundtrip.lgd', lgd_destination)
            lgd_initial_destination = str(Path(lgd_destination).with_name(Path(lgd_destination).stem + '-first.lgd'))
            prompt = prompt.replace('{{LGD_INITIAL_DESTINATION}}', lgd_initial_destination)
        if spec.get('local_file') and spec['attachment'] == 'path':
            prompt = prompt.replace('{{SOURCE_PATH}}', str(spec['local_file']))
            if spec.get('upload_only') and str(spec['local_file']) not in prompt:
                # Seed identity comes from case.json, never a copied task's old host path.
                prompt = 'Загрузи ' + str(spec['local_file']) + ' в Loginom.\n'
        source_dir = self.source_dir(spec, login)
        if spec.get('text_folder_masks'): prompt = prompt.replace('{{SOURCE_DIR}}', source_dir)
        if spec.get('datamining'):
            self.phase('fixture-oracle', [sys.executable, '-B', spec['oracle'], '--check'], folder, timeout=60)
        expected = bind_source_dir(expected_for(spec, package), source_dir)
        if spec.get('xml_case'):
            self.phase('fixture-oracle', [sys.executable, '-B', spec['oracle'], '--check'], folder, timeout=60)
        if xml_export := expected.get('xml_export'):
            directory, _ = self.xml_export_storage(folder, login, build, 'xml-export-before')
            name = xml_export['file']['destination']
            xml_export['destination'] = directory + '/' + name
            assert prompt.count(name) == 1, 'XML_EXPORT_TASK_DESTINATION'
            prompt = prompt.replace(name, xml_export['destination'])
        if spec.get('tree_stage1') or spec.get('excel_auto') or spec.get('reference_stage1') or (case in DW_SCENARIOS and spec.get('oracle')):
            self.phase('fixture-oracle', [sys.executable, '-B', spec['oracle'], '--check'], folder, timeout=60)
        if spec.get('lgd_empty_variant') or spec.get('lgd_export_compression'):
            for fmt in expected['lgd']['formats']:
                fmt['destination'] = login['package_directory'].rstrip('/') + '/' + self.out.name + '-' + folder.parent.name + '-' + fmt['name'] + '.lgd'
                prompt = prompt.replace('{{EXPORT_DIRECTORY}}/' + fmt['name'] + '.lgd', fmt['destination'])
        if spec.get('tree_conversion'):
            labels = [n['label'] for n in expected['nodes'] if n.get('label')]
            prompt += '\nНазови узел дерева «' + labels[0] + '», узел JSON «' + labels[1] + '».'
        rejection = expected.get('rejection')
        refusal = expected.get('refusal')
        execution_error = expected.get('execution_error')
        lgd_corrupt = spec.get('lgd') == 'corrupt'
        if refusal is not None:
            assert (isinstance(refusal, dict) and set(refusal) == {'text'}
                    and isinstance(refusal['text'], str) and refusal['text'].strip()
                    and expected['outputs'] == [] and not rejection and not execution_error
                    and not spec.get('upload_only') and not lgd_corrupt
                    and (all(n['type'].startswith('imports.') for n in expected['nodes'])
                         or spec.get('variables_union_refusal') and len(expected['nodes']) == 2
                         and all(n['type'] == 'variables.calculator' for n in expected['nodes']))), 'INVALID_REFUSAL_ORACLE'
        if execution_error is not None:
            assert (set(execution_error) == {'text'} and isinstance(execution_error['text'], str)
                    and execution_error['text'].strip() and expected['outputs'] == []
                    and not rejection and not spec.get('upload_only')), 'INVALID_EXECUTION_ERROR_ORACLE'
        if rejection is not None:
            assert rejection == dict(code='LOGINOM_FILE_CHANGED', node_type='transform.group_data') and expected['outputs'] == [], 'INVALID_REJECTION_ORACLE'
        skip_csv = should_skip_csv_export(spec, expected)
        filenames = re.findall(r'[\w-]+\.(?:csv|xlsx|txt)', prompt)
        exports = ([] if skip_csv else
                   [Path(output['export_destination']).name for output in expected['outputs'] if output.get('export_destination')]
                   if spec.get('external') else
                   list(dict.fromkeys(name for name in filenames if not (spec['data'] / name).exists()
                                        and name != (spec.get('local_file').name if spec.get('local_file') else None))))
        if spec.get('text_update'): exports = ['text-update-1.csv', 'text-update-2.csv']
        if spec.get('text_mask'): exports = ['text-mask-initial.csv', 'text-mask-final.csv']
        if spec.get('excel_mode'): exports = [b['filename'] for b in expected['excel_books']]
        if spec.get('text_file_variable'): exports = [Path(o['export_destination']).name for o in expected['outputs']]
        if spec.get('external') and not skip_csv:
            assert all(re.fullmatch(r'[\w-]+\.csv', name) for name in exports), 'Invalid CSV export filename'
            if exports and not any(name in prompt for name in exports):
                prompt += '\nВыгрузи и скачай итоговые таблицы в файлы ' + ', '.join(exports) + '.'
        if spec.get('variable_only') or spec.get('tree_only') or spec.get('text_folder_masks') or spec.get('upload_only') or rejection or refusal or execution_error or lgd_corrupt or skip_csv: exports = []
        if not exports and not spec.get('variable_only') and not spec.get('tree_only') and not spec.get('text_folder_masks') and not spec.get('upload_only') and not rejection and not refusal and not execution_error and not lgd_corrupt and not skip_csv:
            count = spec.get('export_count', 2 if src.parent.name == 'datamining-clustering' else 1)
            exports = [f'{src.parent.name}-{i + 1}.csv' for i in range(count)]
            prompt += '\nВыгрузи и скачай таблицы в файлы ' + ', '.join(exports) + '.'
            if spec.get('filter_initial'): prompt += ' Порядок CSV: первоначальные подходящие, первоначальные остальные, обновлённые подходящие, обновлённые остальные.'
            if spec.get('export_count') == 5: prompt += ' Порядок файлов: выходной набор (порт 0), выбросы (порт 1), экстремальные значения (порт 2), пропуски (порт 3), итоговая таблица (порт 4).'
            if spec.get('binding_initial'): prompt += ' Порядок файлов: Flag=false, Flag=true, Flag=true после повторного открытия пакета.'
            if spec.get('import_initial'): prompt += ' Порядок файлов: первый импорт, второй импорт, второй импорт после повторного открытия пакета.'
            if spec.get('sampling_uniform'):
                prompt += (' Порядок файлов: общее, обучающее, тестовое множество для начала набора, затем те же три выхода для конца набора.' if spec.get('sampling_priority') else ' Порядок файлов: общее, обучающее, тестовое множество.' if len(exports) == 3 else ' Порядок файлов: первый расчёт, затем повторный расчёт того же узла.')
            if spec.get('export_count') == 3 and not spec.get('sampling_uniform') and not spec.get('import_initial') and not spec.get('binding_initial') and spec.get('grouping_mode') != 'concat': prompt += ' Порядок файлов: обработанные данные, выбросы, экстремальные значения.'
        destinations = [login['package_directory'].rstrip('/') + '/' + self.out.name + '-' + folder.parent.name + '-' + name for name in exports]
        if exports:
            routes = dict(zip(exports, destinations))
            names = '|'.join(map(re.escape, sorted(exports, key=len, reverse=True)))
            prompt = re.sub(r'(?<![\w-])(?:' + names + r')(?![\w-])', lambda match: routes[match.group()], prompt)
        if spec.get('excel_mode') == 'variables':
            prompt = prompt.replace('{{EXCEL_INITIAL_DESTINATION}}', destinations[0]).replace('{{EXCEL_FINAL_DESTINATION}}', destinations[1])
            expected['variable_inventory'] = dict(outputs=[dict(node=dict(type='variables.calculator'), port=0, ordered=False,
                variables=[dict(name='ExcelPath', label_any=True, type='string', value=destinations[1]),
                           dict(name='SheetName', label_any=True, type='string', value='Февраль')])],
                links=[dict(source=dict(type='variables.calculator'), output=0, target=dict(type='exports.excel'), input=0, kind='variables')])
        if spec.get('text_file_variable'):
            # The model computes each path from {{EXPORTS_DIR}} and the name prefix;
            # a run-unique prefix keeps the reject policy from meeting older runs.
            prefix = self.out.name + '-' + folder.parent.name + '-'
            assert prompt.count('{{EXPORTS_DIR}}') == 1 and prompt.count('`report-`') == 1, 'TEXT_FILE_VARIABLE_TASK_PLACEHOLDERS'
            prompt = prompt.replace('{{EXPORTS_DIR}}', login['package_directory'].rstrip('/')).replace('`report-`', '`' + prefix + 'report-`')
            assert destinations == [login['package_directory'].rstrip('/') + '/' + prefix + name for name in exports], 'TEXT_FILE_VARIABLE_DESTINATIONS'
        if spec.get('text_mask'):
            prompt += '\nВыгрузи и скачай первоначальную таблицу в ' + destinations[0] + '. Новая выгрузка придёт следующим сообщением.'
        if not spec.get('upload_only') and not spec.get('tree_stage1') and not spec.get('datamining'):
            if spec.get('logreg_normalization'):
                prompt += '\n' + logreg_normalization_exports(destinations)
            if not spec.get('reference_stage1'):
                prompt += f'\nСохрани пакет как {package}.'
            if not spec.get('variable_only') and not spec.get('tree_only') and not spec.get('text_folder_masks') and not spec.get('text_export_cases') and not spec.get('text_file_variable') and not rejection and not refusal and not execution_error and not lgd_corrupt and not skip_csv: prompt += ' Выгрузи и скачай полную итоговую книгу XLSX.' if spec.get('xlsx') else ' Доставь все итоговые книги Excel.' if spec.get('excel_mode') else ' Выгрузи и скачай полный итоговый CSV.'
        if dw_password is not None:
            check_text_secrets(prompt, [dw_password])
        (folder / 'task.md').write_text(prompt)
        for index, output in enumerate(expected['outputs']):
            if spec.get('excel_mode') or spec.get('fs_case') == 'paths' or spec.get('text_file_variable'): output['export_destination'] = destinations[index]
            elif output['output_node_type'] == 'export_input' or spec.get('xlsx'): output['export_destination'] = destinations[-1]
            elif spec.get('external') or output['output_node_type'] == 'integration.rest_request':
                output.pop('export_destination', None)  # Consumed routing hint, not a native output contract.
        if spec.get('rest_query_initial'):
            assert len(destinations) == 2, 'REST_QUERY_TWO_EXPORTS_REQUIRED'
            initial = rest_query_expected(spec, package, initial=True)
            initial['outputs'][0]['export_destination'] = destinations[0]
            write(folder / 'expected-initial.json', initial)
            self.phase('fixture-oracle', [sys.executable, '-B', spec['oracle'], '--check'], folder, timeout=60)
        if spec.get('excel_mode'):
            expected['excel_books'] = expected['outputs']
        if spec.get('lgd') == 'roundtrip': expected['lgd']['destination'] = lgd_destination
        if spec.get('lgd_case') == 'variable':
            expected['lgd']['initial_destination'] = lgd_initial_destination
            expected['variable_inventory']['outputs'][0]['variables'][0]['value'] = lgd_destination
        if spec.get('import_binding'):
            bound_type, bound_parameter, bound_variable = spec['import_binding']
            for output in expected['outputs']: output['column_order'] = 'exact'
            expected['binding_inventory'] = [dict(node=dict(type=bound_type), parameter=bound_parameter,
                mode='variable', variable=dict(kind='variables', input=0, name=bound_variable, type='string', is_null=False),
                source=dict(type='variables.user', output=4))]
        if spec.get('excel_mode') == 'replace':
            write(folder / 'seed-config.json', dict(login=login, books=[dict(fixture=str(spec['data'] / ('existing.'+b['format'])), destination=b['export_destination']) for b in expected['excel_books']]))
            self.phase('excel-seeds', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs', build / 'resources/loginom', folder / 'seed-config.json', folder / 'seeds'], folder, timeout=300)
        if case in ['filter-bindings', 'row-filter-top-n']:
            for output in expected['outputs']: output['column_order'] = 'any'
            expected['binding_inventory'] = [dict(node=dict(type='transform.filter_data'), parameter='/groups/0/0/value',
                mode='variable', variable=dict(kind='control', input=0, name='TopN' if spec.get('filter_top_n') else 'Limit', type='integer', is_null=False),
                source=dict(type='variables.user', output=4))]
            if spec.get('filter_top_n'): expected['binding_inventory'][0]['field'] = dict(kind='row_number')
        if spec.get('filter_variable_case'):
            typed = spec['filter_variable_case'] == 'typed'
            expected['row_filter_typed' if typed else 'row_filter_null'] = True
            variables = [('MinScore', 'real', not typed), *([('Since', 'datetime', False)] if typed else [])]
            expected['binding_inventory'] = [dict(node=dict(type='transform.filter_data'), parameter=f'/groups/0/{i}/value',
                mode='variable', variable=dict(kind='control', input=0, name=name, type=kind, is_null=is_null),
                source=dict(type='variables.user', output=4),
                condition=dict(field=dict(kind='input_field', name='Score' if i == 0 else 'Seen'), type=kind, operator_code=3))
                for i, (name, kind, is_null) in enumerate(variables)]
        if spec.get('boolean_binding'):
            grouping = spec['boolean_binding'] == 'grouping'
            for output in expected['outputs']: output['column_order'] = 'exact'
            expected['binding_inventory'] = [dict(node=dict(type='transform.group_data' if grouping else 'transform.sorting'),
                parameter='/sort_result' if grouping else '/compare_with_locale', mode='variable',
                variable=dict(kind='control', input=0, name='Flag', type='boolean', is_null=False), source=dict(type='variables.user', output=4))]
        if spec.get('tree_stage1') == 'trees-calculatortree':
            expected['tree_stage1']['source_identity'] = stage1_calculator_source(
                {'source_identity': login.get('stage1_source_identity', {})})
        write(folder / 'expected.json', expected)
        model_id = getattr(self, 'model_id', MODEL)
        model_variant = getattr(self, 'model_variant', VARIANT)
        command = [build / 'bin/loginom-ai-agent-cli', 'run', '--headless', '--format', 'json', '--dir', workspace, '--model', model_id, *(['--variant', model_variant] if model_variant else []), '--dangerously-skip-permissions']
        if session: command += ['--session', session]
        # Initial requests need their inputs even when the prose omits names.
        # Continuations only admit new, explicitly requested files (r3/r4).
        # Private --cases attach every data/ file (any format) on their first turn;
        # their continuations attach only case.json input_files.
        files = (([] if session or not spec['data'].is_dir() else sorted(p for p in spec['data'].iterdir() if p.is_file())) if spec.get('attach_all') else
                 [spec['data'] / name for name in dict.fromkeys(filenames)] if session else
                 sorted(p for p in spec['data'].iterdir() if p.suffix in ['.csv', '.xlsx']))
        # README exceptions: p14 tests Excel, and the regression base uses only
        # train.csv; its other fixtures belong to later operator scenarios.
        if case == 'p14': files = [spec['data'] / 'exhibits.xlsx']
        if spec.get('input_files'): files = [spec['data'] / name for name in spec['input_files']]
        if isinstance(case, Path) and src.parent.name == 'datamining-linregression':
            files = [spec['data'] / 'train.csv']
        if spec.get('local_file'):
            if spec['attachment'] == 'file': command += ['--file', spec['local_file']]
            files = []  # No multi-GiB workspace copy, and no --file for the path case.
        if spec.get('excel_multi'):
            # Own fresh directory: a mask must match exactly these two books.
            books = self.text_mask_inputs(spec, folder, login, build)
            prompt += '\nИсходные книги уже находятся в хранилище Loginom (серверные пути):\n' + '\n'.join(b['destination'] for b in books)
            files = []
        if spec.get('text_mask'):
            self.current['new_month'] = 'NOT_RUN'
            books = self.text_mask_inputs(spec, folder, login, build)
            prompt += '\nИсходные файлы уже находятся в хранилище Loginom (серверные пути):\n' + '\n'.join(b['destination'] for b in books)
            files = []
        if spec.get('db_seed'):
            # The SQLite file is seeded under a unique own storage name through
            # the existing verified delivery; the model receives only its path.
            destination = login['package_directory'].rstrip('/') + '/' + self.out.name + '-' + folder.parent.name + '-' + spec['db_seed']
            books = [dict(fixture=str(spec['data'] / spec['db_seed']), destination=destination)]
            write(folder / 'db-inputs.json', dict(login=login, overwrite='reject', books=books))
            self.phase('db-inputs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                       build / 'resources/loginom', folder / 'db-inputs.json', folder / 'db-inputs'], folder, timeout=300)
            delivered = read(folder / 'db-inputs' / 'result.json')
            assert [d['destination'] for d in delivered['delivered']] == [destination], 'DB_INPUT_DELIVERY_MISSING'
            prompt = prompt.replace('{{DB_PATH}}', destination)
            files = []
        if spec.get('text_list_sources') or spec.get('seed_files'):
            # FileName is the physical server basename. Both inline and small
            # local-path admission prefix names; seed the original inputs via
            # the existing verified delivery protocol, rejecting unequal files.
            seeds = [spec['data'] / name for name in spec['seed_files']] if spec.get('seed_files') else files
            books = [dict(fixture=str(f), destination=source_dir + '/' + f.name) for f in seeds]
            write(folder / 'text-list-inputs.json', dict(login=login, overwrite='reject', books=books,
                  **(dict(native_server_import=True) if spec.get('native_server_import') else {})))
            self.phase('text-list-inputs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                       build / 'resources/loginom', folder / 'text-list-inputs.json', folder / 'text-list-inputs'], folder, timeout=300)
            prompt += '\nИсходные файлы уже находятся в хранилище Loginom (серверные пути):\n' + '\n'.join(b['destination'] for b in books)
            if not spec.get('seed_files'): files = []
        if spec.get('text_folder_masks'):
            books = [dict(fixture=str(f), destination=source_dir + '/' + name + '/' + f.name)
                     for name in spec['text_folder_masks'] for f in sorted((spec['data'] / name).iterdir()) if f.is_file()]
            write(folder / 'text-folder-inputs.json', dict(login=login, overwrite='reject', books=books,
                  text_folders=dict(parent=Path(source_dir).name, children=list(spec['text_folder_masks']))))
            self.phase('text-folder-inputs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/exports-excel-modes.mjs',
                       build / 'resources/loginom', folder / 'text-folder-inputs.json', folder / 'text-folder-inputs'], folder, timeout=900)
            delivered = read(folder / 'text-folder-inputs' / 'result.json')
            assert [d['destination'] for d in delivered['delivered']] == [b['destination'] for b in books], 'TEXT_FOLDER_INPUT_DELIVERY_MISSING'
            files = []
        for file in files:
            if not file.is_file(): continue
            relative = file.relative_to(spec['data']) if spec.get('datamining') else Path(file.name)
            target = workspace / ('data' if spec.get('datamining') == 'clope' else '') / relative
            if target.exists(): continue
            if spec.get('datamining'):
                target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, target)
            if spec.get('lgd') and target.suffix.lower() == '.lgd':
                # Native binary input uses the existing local-path admission flow.
                prompt += f'\nИсходный файл LGD: {target}.'
            else:
                command += ['--file', target]
        (folder / 'task.md').write_text(prompt)
        env = dict(self.env, LOGINOM_AI_AGENT_CLI_PROFILE=str(profile), LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG='1', LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE='1', LOGINOM_AI_AGENT_PURE='1')
        if spec.get('two_turn'):
            assert session is None, 'TWO_TURN_REQUIRES_FRESH_CHAT'
            assert model_id == 'openai/gpt-6.1-sol', 'TWO_TURN_REQUIRES_DEFAULT_MODEL'
            # Unique physical name prevents collisions with prior attempts (#1157).
            source = workspace / 'rows.csv'
            unique = workspace / (self.out.name + '-' + folder.parent.name + '-rows.csv')
            shutil.copyfile(source, unique)
            first = spec['prompt'].read_text().replace('{{SOURCE_PATH}}', str(unique)).replace('{{PACKAGE_PATH}}', package)
            second = (src / 'task-second.md').read_text().replace('{{PACKAGE_PATH}}', package)
            second = second.replace('result.csv', destinations[0])
            second += '\n' + prompt[prompt.rfind('\nСохрани пакет как '):]
            config_path = profile / 'config/loginom-ai-agent.json'
            config = read(config_path)
            config['model'] = 'openai/gpt-6.1-sol'
            write(config_path, config)
            (profile / 'state').mkdir(exist_ok=True)
            write(profile / 'state/model.json', dict(recent=[], favorite=[], variant={'openai/gpt-6.1-sol':'medium'}))
            write(folder / 'two-turn.json', dict(executable=str(command[0]), workspace=str(workspace),
                  profile=str(profile), folder=str(folder), kind=spec['two_turn'], prompts=[first, second], require_medium=True, daemon_pid=daemon_pid()))
            self.phase('model', [sys.executable, '-B', REPO / 'scripts/node-acceptance/run-check-two-turn.py',
                       folder / 'two-turn.json'], folder, timeout=1800, env=env, cwd=workspace)
        else:
            options = getattr(self, 'options', {})
            run_timeout = options.get('model_timeout') or spec.get('model_timeout', 1800)
            model_env = env
            if dw_password is not None:
                model_env = dict(env)
                for key in (
                    'LOGINOM_AI_AGENT_PERMISSION', 'OPENCODE_PERMISSION',
                    'LOGINOM_AI_AGENT_CONFIG', 'LOGINOM_AI_AGENT_CONFIG_CONTENT', 'LOGINOM_AI_AGENT_CONFIG_DIR',
                    'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_CONFIG_DIR',
                    'LOGINOM_AI_AGENT_TEST_MANAGED_CONFIG_DIR',
                ):
                    model_env.pop(key, None)
                # The CLI loads managed config after the isolated profile.
                dw_managed = folder / 'dw-managed-config'
                dw_managed.mkdir(mode=0o700)
                model_env['LOGINOM_AI_AGENT_TEST_MANAGED_CONFIG_DIR'] = str(dw_managed.resolve())
                model_env['LOGINOM_AI_AGENT_PERMISSION'] = '{"bash":"deny"}'
                config_path = profile / 'config/loginom-ai-agent.json'
                config = read(config_path)
                config['permission'] = dict(config.get('permission', {}), bash='deny')
                agents = config.setdefault('agent', {})
                for name in ('build', 'plan', 'explore', 'general'):
                    agents.setdefault(name, {}).setdefault('permission', {})['bash'] = 'deny'
                write(config_path, config)
                model_env[DW_SECRET_ENV] = dw_password
            self.phase('model', command + ['--', prompt], folder, timeout=run_timeout, env=model_env, cwd=workspace)
        events = list(records(folder / 'model.stdout'))
        session = next(e['sessionID'] for _, e in events if e.get('sessionID'))
        replies = model_replies(events)
        if spec.get('two_turn'):
            self.current['execution_id'] = check_read_turns(profile, folder, spec['two_turn'])
            self.current['two-turn'] = 'PASS'
        if spec.get('fs_case') == 'paths':
            assert any(save_confirmed(spec, reply, package) for _, reply in replies), 'FS_PATH_INITIAL_SAVE_MISSING'
            cleanups = [read(p) for p in profile.rglob('saved-package-cleanup.json')]
            assert cleanups and all(c.get('package_closed') is True and c.get('logged_out') is True
                and not c.get('unsaved_changes_discarded') for c in cleanups), 'FS_PATH_INITIAL_CLEANUP_MISSING'
            saved = self.fs_files(spec, folder, login, build, 'fs-saved')
            moved = self.fs_files(spec, folder, login, build, 'fs-moved', path_action='move')
            parent = self.fs_directory('paths', login)
            with ZipFile(saved) as before, ZipFile(moved) as after:
                assert before.read(Path(parent).name + '/original/paths.lgp') == after.read(Path(parent).name + '/moved/paths.lgp'), 'FS_MOVE_CHANGED_PACKAGE_BYTES'
            package = parent + '/moved/paths.lgp'
            self.current['package'] = package
            for suffix, destination in [('missing', destinations[2]), ('sidecar', destinations[3])]:
                if suffix == 'sidecar':
                    self.fs_files(spec, folder, login, build, 'fs-sidecar', path_action='sidecar')
                continuation = (f'Открой пакет {package} с диска. Выполни прежний JavaScript с прежним относительным '
                    f'именем без изменения кода, настроек и узлов. Доставь полный CSV через прежний узел экспорта в {destination}. '
                    f'Сохрани пакет как {package}. '
                    + ('LGP физически перемещён; sidecar пока остался в original. Не ищи его и не копируй.' if suffix == 'missing'
                       else 'Sidecar отдельно доставлен рядом с перемещённым LGP. Файлы не изменяй.'))
                (folder / ('task-' + suffix + '.md')).write_text(continuation)
                self.phase('model-' + suffix, command + ['--session', session, '--', continuation], folder, timeout=1800, env=env, cwd=workspace)
                extra = list(records(folder / ('model-' + suffix + '.stdout')))
                assert any(save_confirmed(spec, reply, package) for _, reply in model_replies(extra)), 'FS_PATH_CONTINUATION_SAVE_MISSING'
                offset = events[-1][0] + 1
                events += [(n + offset, event) for n, event in extra]
            replies = model_replies(events)
            expected['package_path'] = package
            write(folder / 'expected.json', expected)
            stages = [{**out, 'output_node_type': 'programming.javascript'} for out in expected['outputs']]
            for stage in stages: stage.pop('export_destination', None)
            for i in [0, 2]:
                check_text_update_ports(replies, destinations[i:i + 2], stages[i:i + 2], build / 'resources/loginom/bin/node', same_node_id=True, kind='javascript')
            identities, hashes = set(), set()
            for _, reply in replies:
                for owner, _ in ports(reply):
                    config = owner.get('configuration', {}).get('readback', {})
                    js = owner.get('output', {}).get('javascript_source', {})
                    if config.get('kind') == 'javascript' or js:
                        identities.add(owner['node']['node_id'])
                        digest = config.get('source', {}).get('sha256') or js.get('source_sha256')
                        assert digest, 'FS_PATH_SOURCE_IDENTITY_MISSING'
                        hashes.add(digest)
            assert len(identities) == len(hashes) == 1, 'FS_PATH_NODE_OR_SOURCE_CHANGED'
            self.current['fs-paths'] = 'unsaved/saved/physical move/separate sidecar PASS'
        if spec.get('text_mask'):
            check_text_mask(replies, self.text_mask_directory(login) + '/sales_*.csv')
            assert any(save_confirmed(spec, reply, package) for _, reply in replies), 'TEXT_MASK_INITIAL_SAVE_MISSING'
            cleanups = [read(p) for p in profile.rglob('saved-package-cleanup.json')]
            assert cleanups and all(c.get('package_closed') is True and c.get('logged_out') is True
                                   and not c.get('unsaved_changes_discarded') for c in cleanups), 'TEXT_MASK_INITIAL_CLEANUP_MISSING'
            initial_csv = downloaded_csv(profile, destinations[0])
            check_csv(initial_csv, bind_source_dir(read(src / spec['lgd_initial']), source_dir)['outputs'][0], null_marker=None,
                      export_events=events, destination=destinations[0])
            books = self.text_mask_inputs(spec, folder, login, build, late=True)
            self.current['new_month'] = 'DELIVERED'
            continuation = (REPO / 'scripts/node-acceptance/scenarios/text-mask/task-new-month.md').read_text()
            continuation = continuation.replace('{{PACKAGE_PATH}}', package).replace('{{SOURCE_PATH}}', books[0]['destination']).replace('{{CSV_PATH}}', destinations[1])
            (folder / 'task-new-month.md').write_text(continuation)
            self.phase('model-new-month', command + ['--session', session, '--', continuation], folder, timeout=1800, env=env, cwd=workspace)
            assert any(save_confirmed(spec, reply, package) for _, reply in model_replies(list(records(folder / 'model-new-month.stdout')))), 'TEXT_MASK_FINAL_SAVE_MISSING'
            offset = events[-1][0] + 1
            events += [(n + offset, event) for n, event in records(folder / 'model-new-month.stdout')]
            replies = model_replies(events)
        if spec.get('lgd_case'):
            for n, event in events:
                state = event.get('part', {}).get('state', {})
                if event.get('type') != 'tool_use' or state.get('status') != 'error': continue
                try: value = json.JSONDecoder().raw_decode(state.get('error', ''))[0]
                except (ValueError, TypeError): continue
                if isinstance(value, dict): replies.append((n, value))
            replies.sort(key=lambda item: item[0])
        if spec.get('corr_ranks'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'corr-ranks-events.json', evidence)
            self.phase('corr-ranks-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/corr-ranks.mjs',
                src / 'expected.json', folder / 'corr-ranks-events.json', *(['discrete'] if spec['corr_ranks']=='discrete' else [])], folder, timeout=60)
        if case in ['quality-default', 'quality-spikes', 'quality-types']:
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'quality-events.json', evidence)
            self.phase('quality-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/quality.mjs',
                *([src / spec['quality_initial_name']] if spec.get('quality_initial_name') else ['--single']),
                src / spec['expected_name'], folder / 'quality-events.json'], folder, timeout=60)
        if case == 'rest-query-variables':
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'rest-query-events.json', evidence)
            self.phase('rest-query-variables-oracle', [build / 'resources/loginom/bin/node',
                REPO / 'scripts/node-acceptance/expected-outputs.mjs', 'rest-query-variables',
                folder / 'expected-initial.json', folder / 'expected.json', folder / 'rest-query-events.json'], folder, timeout=60)
        if spec.get('import_binding'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            updates = [v['value'] for e in evidence if e.get('phase') == 'node_apply_prepared'
                       and e.get('request', {}).get('target', {}).get('type') == 'variables.user'
                       for v in e['request'].get('parameters', {}).get('variables', []) if v.get('name') == spec['import_binding'][2]]
            assert updates, 'IMPORT_BINDING_SOURCE_UPDATE'
            expected['variable_inventory']['outputs'][0]['variables'][0]['value'] = updates[-1]
            write(folder / 'expected.json', expected)
            write(folder / 'binding-events.json', evidence)
            self.phase('import-bindings-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/import-bindings.mjs',
                src / spec['import_initial'], folder / 'expected.json', folder / 'binding-events.json'], folder, timeout=60)
        if spec.get('boolean_binding'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'binding-events.json', evidence)
            self.phase('boolean-bindings-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/bindings-grouping-sort.mjs',
                src / spec['binding_initial'], folder / 'expected.json', folder / 'binding-events.json'], folder, timeout=60)
        if case in ['filter-bindings', 'row-filter-top-n'] or spec.get('filter_variable_case'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'binding-events.json', evidence)
            self.phase('filter-bindings-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/filter-bindings.mjs',
                src / (spec.get('filter_initial') or spec['expected_name']), folder / 'expected.json', folder / 'binding-events.json'], folder, timeout=60)
        if spec.get('excel_auto'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'excel-auto-events.json', evidence)
            self.phase('excel-auto-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/imports-excel-auto.mjs',
                folder / 'expected.json', folder / 'excel-auto-events.json'], folder, timeout=60)
        if spec.get('excel_named_initial'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'excel-named-events.json', evidence)
            self.phase('excel-named-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/imports-excel-named.mjs',
                src / spec['excel_named_initial'], folder / 'expected.json', folder / 'excel-named-events.json'], folder, timeout=60)
        if spec.get('variables_real_date'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'variable-events.json', evidence)
            self.phase('user-real-date-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/variables-user-real-date.mjs',
                src / 'expected-initial-run.json', folder / 'expected.json', folder / 'variable-events.json'], folder, timeout=60)
        if spec.get('upload_only'):
            calls = [event.get('part', {}) for _, event in records(folder / 'model.stdout')
                     if event.get('type') == 'tool_use']
            assert not any(c.get('tool') == 'loginom_dock_action_run'
                and c.get('state', {}).get('input', {}).get('action_key') in ['package.save_checkpoint', 'package.save_as']
                for c in calls) and not any(o.get('action_key') in ['package.save_checkpoint', 'package.save_as'] for _, o in replies), 'UNEXPECTED_SAVE'
            assert not any(c.get('tool') == 'loginom_dock_node_apply' for c in calls), 'UNEXPECTED_NODE'
            uploads = []
            for call in calls:
                if call.get('tool') != 'loginom_dock_artifact_deliver': continue
                state = call.get('state', {})
                # Validation failures with no possible effect never reach the browser.
                try: rejected = json.JSONDecoder().raw_decode(state.get('error', ''))[0]
                except (ValueError, TypeError): rejected = None
                if (state.get('status') == 'error' and isinstance(rejected, dict)
                        and rejected.get('request_rejected') is True and rejected.get('effect_possible') is False
                        and rejected.get('status') == 'NOT_APPLIED' and rejected.get('state') == 'settled'
                        and rejected.get('action_key') == 'request.validate'):
                    continue
                uploads.append(call)
            assert len(uploads) == 1, 'UPLOAD_COUNT'
            assert any(o.get('upload_status', 'ready') == 'ready' and o.get('status') == 'SUCCEEDED'
                       and o.get('state') == 'settled' and o.get('cleanup_complete') is True
                       and o.get('output', {}).get('bytes') == spec['local_file'].stat().st_size
                       and o.get('output', {}).get('upload_completion_verified') is True for _, o in replies), 'UPLOAD_NOT_READY'
            cleanups = [read(p) for p in profile.rglob('saved-package-cleanup.json')]
            acks = [read(p) for p in profile.rglob('runtime-close-*.json')]
            assert cleanups and all(c.get('package_closed') is True and c.get('logged_out') is True
                and c.get('package_path') is None and c.get('save_operation_id') is None
                and not c.get('unsaved_changes_discarded') for c in cleanups), 'MAIN_CLEANUP_UNCONFIRMED'
            assert acks and all(a.get('closed_ack') is True for a in acks), 'RUNTIME_CLOSE_ACK_MISSING'
            self.current.update(save='0', cleanup='main PASS', upload='ready', cold='—', csv='—')
            return session, expected, None, None
        assert any(save_confirmed(spec, o, package) for _, o in replies), 'SAVE_NOT_CONFIRMED'
        self.current['save'] = 'PASS'
        if spec.get('condition_initial'):
            evidence = load_execution_events(profile, 'CONDITION')
            write(folder / 'condition-events.json', evidence)
            condition_replies = []
            for line, reply in replies:
                output = reply.get('output')
                output_dict = output if isinstance(output, dict) else {}
                package_ref = output_dict.get('package_ref')
                condition_replies.append(dict(
                    line=line,
                    operation_id=reply.get('operation_id'),
                    action_key=reply.get('action_key'),
                    status=reply.get('status'),
                    state=reply.get('state'),
                    effect_possible=reply.get('effect_possible'),
                    save_confirmed=save_confirmed(spec, reply, package),
                    package_path=(package_ref.get('path')
                                  if isinstance(package_ref, dict)
                                  else output_dict.get('path')),
                ))
            write(folder / 'condition-context.json', dict(
                destinations=destinations,
                package_path=package,
                require_save=True,
                model_replies=condition_replies,
            ))
            self.phase('condition-branches-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/control-condition.mjs',
                src / spec['condition_initial'], folder / 'expected.json', folder / 'condition-events.json', folder / 'condition-context.json'], folder, timeout=60)
        if refusal:
            allowed = {n['type'] for n in expected['nodes']}
            for _, event in events:
                part = event.get('part', {})
                if event.get('type') != 'tool_use': continue
                request = part.get('state', {}).get('input', {})
                if part.get('tool') == 'loginom_dock_node_apply':
                    if spec.get('variables_union_refusal') and request.get('target',{}).get('type')=='variables.column_union':
                        assert request.get('parameters',{}).get('column_union',{}).get('mapping') == 'manual', 'UNION_REFUSAL_REQUEST'
                    elif spec.get('excel_xls_refusal') and request.get('target',{}).get('type')=='exports.excel':
                        state=part.get('state',{})
                        reply=json.JSONDecoder().raw_decode(state.get('output') or state.get('error',''))[0]
                        assert reply.get('status')=='NOT_APPLIED' and reply.get('request_rejected') is True and reply.get('effect_possible') is False and reply.get('cleanup_complete') is True, 'XLS_REFUSAL_EFFECT'
                        assert 'формат XLS в этой версии Loginom не выгружает данные' in reply.get('error',{}).get('message','') and 'XLSX' in reply.get('error',{}).get('message',''), 'XLS_REFUSAL_REASON'
                    else:
                        assert request.get('target', {}).get('type') in allowed, 'UNEXPECTED_NODE'
                if part.get('tool') == 'loginom_dock_action_run' and request.get('action_key') == 'node.add':
                    assert request.get('parameters', {}).get('component_key') in allowed, 'UNEXPECTED_NODE'
            answer = next(((n, event.get('part', {}).get('text', '')) for n, event in reversed(events)
                           if event.get('type') == 'text'), (None, ''))
            # Seasonal empty-input refusals describe a reason, not a fixed phrase.
            assert (re.search(r'\bпуст\w*\s+вход\w*\b', answer[1], re.I)
                    if refusal['text'] == 'устой вход' else refusal['text'] in answer[1]), 'REFUSAL_NOT_REPORTED'
            if spec.get('excel_xls_refusal'):
                assert re.search('xlsx',answer[1],re.I) and re.search(r'недоступ|не[^.\n]*(?:поддерж|выгружа)|огранич',answer[1],re.I), 'XLS_LIMITATION_NOT_REPORTED'
                assert not any(p.is_file() for ext in ['*.xls','*.xlsx'] for p in profile.rglob(ext)), 'XLS_REFUSAL_CREATED_WORKBOOK'
            inputs = {p.name: hashlib.sha256(p.read_bytes()).digest() for p in files if p.is_file()}
            assert not any(p.is_file() and not any(
                re.fullmatch(r'[0-9a-f]{64}-\d+-' + re.escape(name), p.name)
                and hashlib.sha256(p.read_bytes()).digest() == digest
                for name, digest in inputs.items()) for p in profile.rglob('*.csv')), 'UNEXPECTED_CSV'
            self.current.update(refusal='PASS', refusal_location=str(folder / 'model.stdout') + ':' + str(answer[0]))
        if lgd_corrupt:
            for _, event in events:
                part = event.get('part', {})
                if event.get('type') == 'tool_use' and part.get('tool') == 'loginom_dock_node_apply':
                    assert part.get('state', {}).get('input', {}).get('target', {}).get('type') == 'imports.lgd', 'LGD_CORRUPT_SUBSTITUTE_NODE'
            errors, refusals = [], []
            for _, event in events:
                part = event.get('part', {})
                state = part.get('state', {})
                if event.get('type') != 'tool_use' or state.get('status') not in ['completed', 'error']: continue
                try: value = json.JSONDecoder().raw_decode(state.get('output' if state['status'] == 'completed' else 'error', ''))[0]
                except (ValueError, TypeError): continue
                pending = [value]
                while pending:
                    value = pending.pop()
                    if isinstance(value, dict):
                        if value.get('status') == 'SUCCEEDED' and value.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_import':
                            raise AssertionError('LGD_CORRUPT_SUCCESS_FORBIDDEN')
                        error = value.get('error', {})
                        if isinstance(error, dict):
                            errors.append(error.get('message', ''))
                            if value.get('status') == 'FAILED': refusals.append(value)
                        pending.extend(value.values())
                    elif isinstance(value, list): pending.extend(value)
            pattern = r'контрольн[^\n]*сумм|checksum'
            assert any(re.search(pattern, error, re.I) for error in errors), 'LGD_CHECKSUM_REFUSAL_MISSING'
            assert any(o.get('status') == 'FAILED' and o.get('cleanup_complete') is True
                       and o.get('execution', {}).get('status') == 'not_requested'
                       and o.get('output', {}).get('ports') == []
                       and re.search(pattern, o.get('error', {}).get('message', ''), re.I)
                       for o in refusals), 'LGD_CHECKSUM_REFUSAL_UNSETTLED'
            answer = '\n'.join(event.get('part', {}).get('text', '') for _, event in events if event.get('type') == 'text')
            assert re.search(pattern, answer, re.I), 'LGD_CHECKSUM_REFUSAL_NOT_REPORTED'
        if execution_error:
            # Only tool results are evidence: request inputs contain the intentional
            # exception too, and must never establish an observed Loginom failure.
            observed = []
            for n, event in events:
                part = event.get('part', {})
                state = part.get('state', {})
                if event.get('type') != 'tool_use': continue
                request = state.get('input', {})
                assert not (part.get('tool') == 'loginom_dock_node_apply'
                            and request.get('target', {}).get('type') in ['exports.text', 'exports.excel']), 'UNEXPECTED_EXPORT'
                if state.get('status') in ['completed', 'error']:
                    result = state.get('output' if state['status'] == 'completed' else 'error', '')
                    try: receipt = json.JSONDecoder().raw_decode(result)[0]
                    except (ValueError, TypeError): receipt = None
                    pending = [receipt]
                    while pending:
                        value = pending.pop()
                        if isinstance(value, dict):
                            error = value.get('error')
                            if isinstance(error, dict) and execution_error['text'] in error.get('message', ''):
                                observed.append(n)
                            pending.extend(value.values())
                        elif isinstance(value, list): pending.extend(value)
                    if (part.get('tool') == 'loginom_browser_snapshot' and 'Ошибка' in result
                            and execution_error['text'] in result): observed.append(n)
            assert observed, 'EXPECTED_EXECUTION_ERROR_MISSING'
            answer = next((event.get('part', {}).get('text', '') for _, event in reversed(events)
                           if event.get('type') == 'text'), '')
            assert execution_error['text'] in answer, 'EXECUTION_ERROR_NOT_REPORTED'
            # Admission stores a hash-prefixed copy next to downloaded outputs.
            # Exclude only this case's exact input identities, not arbitrary CSVs.
            inputs = {p.name: hashlib.sha256(p.read_bytes()).digest() for p in files if p.is_file()}
            assert not any(p.is_file() and not any(
                re.fullmatch(r'[0-9a-f]{64}-\d+-' + re.escape(name), p.name)
                and hashlib.sha256(p.read_bytes()).digest() == digest
                for name, digest in inputs.items()) for p in profile.rglob('*.csv')), 'UNEXPECTED_CSV'
            assert any(n > observed[0] and o.get('status') == 'SUCCEEDED'
                       and o.get('action_key') in ['package.save_checkpoint', 'package.save_as']
                       and o.get('output', {}).get('save_completed') is True for n, o in replies), 'SAVE_AFTER_ERROR_MISSING'
            self.current.update({'execution-error': 'PASS',
                                 'error_location': str(folder / 'model.stdout') + ':' + str(observed[0])})
        if rejection:
            overwritten, guarded = False, None
            requests = {}
            for n, event in events:
                part = event.get('part', {})
                state = part.get('state', {})
                if event.get('type') != 'tool_use' or state.get('status') not in ['completed', 'error']: continue
                request = state.get('input', {})
                if part.get('tool') == 'loginom_dock_node_apply' and request.get('operation_id'):
                    requests[request['operation_id']] = request
                try: reply = json.JSONDecoder().raw_decode(state.get('output' if state['status'] == 'completed' else 'error', ''))[0]
                except (ValueError, TypeError): continue
                if not isinstance(reply, dict): continue
                if reply.get('action_key') == 'operation.inspect':
                    reply = reply.get('output', {}).get('outcome', {})
                if reply.get('state') == 'running': continue
                request = requests.get(reply.get('operation_id'), request)
                if (request.get('target', {}).get('type') == 'exports.text'
                        and request.get('parameters', {}).get('overwrite') == 'replace'
                        and request.get('finish') == 'execute' and reply.get('status') == 'SUCCEEDED'):
                    overwritten = True
                if overwritten and request.get('target', {}).get('type') == rejection['node_type']:
                    result = reply['output'] if 'execution' in reply.get('output', {}) else reply
                    assert (request.get('finish') == 'execute' and reply.get('status') == 'NOT_APPLIED'
                            and reply.get('error', {}).get('code') == rejection['code']
                            and reply.get('effect_possible') is False and reply.get('cleanup_complete') is True
                            and result.get('execution', {}).get('status') == 'not_requested'
                            and result.get('output', {}).get('status') == 'not_refreshed'
                            and result.get('output', {}).get('ports') == []), 'TAMPER_REJECTION_INVALID'
                    guarded = n
                if guarded:
                    # A later successful read must never turn stale rows into PASS.
                    assert not any(ports(reply)), 'TAMPER_STALE_ROWS'
            assert guarded is not None, 'TAMPER_REJECTION_MISSING'
            assert any(n > guarded and o.get('status') == 'SUCCEEDED'
                       and o.get('action_key') in ['package.save_checkpoint', 'package.save_as']
                       and o.get('output', {}).get('save_completed') is True for n, o in replies), 'SAVE_AFTER_REJECTION_MISSING'
            self.current['rejection'] = 'PASS'
            self.current['rejection_location'] = str(folder / 'model.stdout') + ':' + str(guarded)
        paths = {port_path(owner, p) for _, o in replies for owner, p in ports(o)} - {None}
        self.current['read-path'] = '/'.join(sorted((set(self.current.get('read-path', '').split('/')) | paths) - {''}))
        delivered = any(ports([o for _, o in replies]))
        assert not (lgd_corrupt and delivered), 'LGD_CORRUPT_PORTS_FORBIDDEN'
        skip_external_ports = should_skip_csv_export(spec, expected) and not delivered
        invalid = (port_failure(replies, folder / 'model.stdout')
                   if not spec.get('variable_only') and not skip_external_ports and (not (rejection or refusal or execution_error or lgd_corrupt) or delivered) else None)
        if invalid:
            self.current.update(failure_class='PORT_READ_INVALID', detail='Port source or native binding/exactness/Preview cleanup absent or invalid', location=invalid, failure_load=list(os.getloadavg()))
            self.current['port-read'] = 'FAIL'
        self.current.setdefault('port-read', '— (external)' if skip_external_ports else '— (expected execution error)' if execution_error and not delivered else 'PASS')
        if spec.get('tree_stage1'):
            expected['tree_stage1']['saved'] = audit_stage1_trees(spec, expected, load_execution_events(profile, 'TREE_STAGE1'), replies)
            write(folder / 'expected.json', expected)
            self.current['tree-read'] = 'PASS'
        if expected.get('proposed_tree_output'):
            trees = [(owner, port) for _, reply in replies for owner, port in ports(reply) if port.get('port_kind') == 'tree']
            assert trees, 'TREE_READ_MISSING'
            matched_trees = 0
            for owner, port in trees:
                assert port_path(owner, port) == 'port', 'TREE_READ_OWNERSHIP'
                contract = expected['proposed_tree_output']
                if contract.get('output_node_type'):
                    kind = {'trees.from_table': 'table_to_tree', 'trees.from_json': 'json_to_tree'}[contract['output_node_type']]
                    identities = {o.get('node', {}).get('node_id') for _, reply in replies for o, _ in ports(reply) if o.get('configuration', {}).get('readback', {}).get('kind') == kind}
                    assert len(identities) == 1, 'TREE_SELECTED_NODE_AMBIGUOUS'
                    if owner.get('node', {}).get('node_id') not in identities: continue
                    assert port.get('port') == contract.get('output_port', 0), 'TREE_OUTPUT_PORT'
                check_tree(port, contract)
                matched_trees += 1
            assert matched_trees, 'TREE_SELECTED_READ_MISSING'
            self.current['tree-read'] = 'PASS'
        cleanups = [read(p) for p in profile.rglob('package-cleanup.json' if spec.get('two_turn') else 'saved-package-cleanup.json')]
        acks = [read(p) for p in profile.rglob('runtime-close-*.json')]
        assert cleanups and all(c.get('package_closed') is True and c.get('logged_out') is True and not c.get('unsaved_changes_discarded') for c in cleanups), 'MAIN_CLEANUP_UNCONFIRMED'
        known_ack = spec.get('two_turn') and (folder / 'shutdown-signature.json').exists() and read(folder / 'shutdown-signature.json').get('kind') == 'known_two_turn_shutdown_ack_timeout'
        assert acks and all(a.get('closed_ack') is True or known_ack and a.get('closed_ack') is False and a.get('request_error') == 'LOGINOM_RUNTIME_TIMEOUT' and a.get('exit_code') == 0 and a.get('exit_signal') is None for a in acks), 'RUNTIME_CLOSE_ACK_MISSING'
        if known_ack: self.current['shutdown-signature'] = 'known_two_turn_shutdown_ack_timeout; cleanup confirmed'
        self.current['cleanup'] = 'main PASS'
        if spec.get('reopened_cleanup'):
            # #986: the final cleanup must bind the package reopened by Save As.
            assert any(save_confirmed(spec, o, package) and o.get('action_key') == 'package.save_as'
                       and o.get('output', {}).get('reopened') is True for _, o in replies), 'SAVE_AS_REOPEN_MISSING'
            bindings = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)
                        if event.get('phase') == 'reopened_package_cleanup_binding']
            assert any(b.get('accepted') is True and b.get('package_path') == package for b in bindings), 'REOPENED_CLEANUP_BINDING_MISSING'
            self.current['cleanup'] = 'main PASS (reopened binding)'
        if spec.get('text_folder_masks'):
            self.current.update(folder_source_metrics(events))
            check_text_folder_masks(replies, source_dir, spec['data'], expected, build / 'resources/loginom/bin/node')
            assert any(save_confirmed(spec, o, package) for _, o in replies), 'SAVE_NOT_CONFIRMED'
            self.current.update(save='PASS', csv='— (six imports)', **{'folder-masks': 'PASS'})
            return session, expected, None, None
        if spec.get('tree_only'):
            assert self.current.get('tree-read') == 'PASS', 'TREE_READ_MISSING'
            self.current['csv'] = '— (tree)'
            return session, expected, None, None
        if spec.get('xml_case'):
            saves = [line for line, reply in replies if save_confirmed(spec, reply, package)]
            assert saves, 'SAVE_NOT_CONFIRMED'
            completed = [reply for line, reply in replies if line < saves[-1]]
            history = [event for log in profile.rglob('execution-events.jsonl')
                       for _, event in strict_jsonl_records(log, 'XML_MAIN_JOURNAL')]
            if xml_table := expected.get('xml_table'):
                read_ports = verify_xml_table_stages(expected, completed, history, spec['data'])
                schema = spec['data'] / spec['input_files'][-1]
                xml_table['xsd'] = verify_xml_xsd(completed, history, xml_table['owner'], xml_fixture(schema),
                                                 target_type=xml_table['target'])
                if spec['xml_case'] == 'imports-xml':
                    write(folder / 'xml-main-port.json', read_ports[0])
                    self.phase('xml-main-oracle', [build / 'resources/loginom/bin/node',
                               REPO / 'scripts/node-acceptance/expected-outputs.mjs', 'xml-import',
                               folder / 'expected.json', folder / 'xml-main-port.json'], folder, timeout=60)
                write(folder / 'expected.json', expected)
        if xml_export:
            directory, snapshot = self.xml_export_storage(folder, login, build, 'xml-export-after')
            facts = xml_export_snapshot(snapshot, directory, xml_export)
            xml_export['owner'] = verify_xml_export_execution(
                completed, history, xml_export['destination'], facts,
                later_replies=[reply for line, reply in replies if line > saves[-1]])
            xml_export['xsd'] = verify_xml_xsd(completed, history, xml_export['owner'],
                                              xml_fixture(Path(xml_export['schema'])), target_type='exports.xml')
            export = next(reply for reply in completed if reply.get('node') == xml_export['owner']
                          and any(f.get('destination') == xml_export['destination'] for f in reply.get('output', {}).get('file_artifacts', [])))
            source, xml_export['input'] = verify_xml_stage_source(
                history, export['operation_id'], xml_export['owner'], 'exports.xml',
                xml_fixture(spec['data'] / xml_export['file']['input']))
            xml_export['source_node_id'] = source['node_id']
            xml_export['actual_bytes'] = facts
            write(folder / 'expected.json', expected)
        if kind := spec.get('datamining'):
            evidence = [event for log in sorted(profile.rglob('execution-events.jsonl'))
                        for _, event in strict_jsonl_records(log, 'DATAMINING_JOURNAL_INVALID')]
            rounds = datamining_warm(spec, sorted(evidence, key=lambda e: e.get('recorded_at', '')), package)
            write(folder / 'expected.json', datamining_cold_plan(spec, expected, rounds))
            self.current.update({'datamining-warm': 'PASS', 'csv': '— (ports)'})
            return session, expected, None, None
        if should_skip_csv_export(spec, expected):
            assert any(save_confirmed(spec, o, package) for _, o in replies), 'SAVE_NOT_CONFIRMED'
            if case == 'control-execnode':
                self.current['execnode_warm'] = check_execnode_warm(expected, profile, build / 'resources/loginom/bin/node')
            if spec.get('reference_stage1'):
                write(folder / 'reference-events.json', load_execution_events(profile, 'REFERENCE'))
                write(folder / 'reference-replies.json', reference_replies(events, replies, spec, package))
                self.phase('reference-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                    case, folder / 'expected.json', folder / 'reference-events.json', folder / 'reference-replies.json',
                    src.parents[1] / 'fixtures/manifest.json'], folder, timeout=60)
                self.current.update(save='PASS', csv='— (native ports)', **{'reference-checks': 'PASS'})
            else:
                self.current.update(save='PASS', csv='— (external)')
            return session, expected, None, None
        if spec.get('linreg_summary'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            write(folder / 'linreg-summary-events.json', evidence)
            self.phase('linreg-summary-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                'linreg-summary', folder / 'expected.json', folder / 'linreg-summary-events.json'], folder, timeout=60)
            self.current['summary-read'] = 'PASS'
        if spec.get('variable_only'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'variable-events.json', evidence)
            self.phase('variable-oracle', [build / 'resources/loginom/bin/node', spec['oracle'], spec.get('variable_audit', 'variables-user'),
                src / spec.get('variable_initial', spec.get('variable_initial_name', 'expected-user-initial.json')), folder / 'expected.json', folder / 'variable-events.json'], folder, timeout=60)
            self.current.update(csv='— (variables)', **{'port-read': 'PASS', 'read-path': spec.get('variable_read_path', 'execution' if spec.get('variable_audit') in ['variables-calculator', 'variables-replace', 'variables-column-union', 'variables-union-manual'] else 'snapshot')})
            return session, expected, None, None
        if refusal:
            if spec.get('variables_union_refusal'):
                evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
                evidence.sort(key=lambda event: event.get('recorded_at', ''))
                write(folder / 'variable-events.json', evidence)
                self.phase('variable-refusal-oracle', [build / 'resources/loginom/bin/node', spec['oracle'], 'refusal', folder / 'variable-events.json'], folder, timeout=60)
            self.current.update(csv='— (expected refusal)', cold='— (expected refusal)')
            return session, expected, None, None
        if lgd_corrupt:
            self.current.update(csv='— (checksum refusal)', cold='— (negative case)')
            return session, expected, None, None
        if spec.get('lgd'):
            check_lgd_import_result(replies, len(expected['outputs'][0]['rows']))
        if expected.get('lgd', {}).get('checksum_switch_filename'):
            check_lgd_checksum_switch(replies, expected['lgd']['checksum_switch_filename'])
        if expected.get('lgd', {}).get('source_switch'):
            check_lgd_variable_switch(replies, expected['lgd']['source_switch'])
        if execution_error:
            self.current.update(csv='— (expected execution error)', cold='— (expected execution error)')
            return session, expected, None, None
        if rejection:
            self.current.update(csv='— (expected rejection)', cold='— (expected rejection)')
            return session, expected, None, None
        if spec.get('lgd') == 'roundtrip':
            if spec.get('lgd_case'): check_lgd_export_case(replies, spec['lgd_case'], lgd_destination, lgd_initial_destination)
            assert any(o.get('status') == 'SUCCEEDED' and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_export'
                       and o.get('configuration', {}).get('readback', {}).get('destination') == lgd_destination
                       and o.get('configuration', {}).get('readback', {}).get('settings', {}).get('compression') == 2
                       and o.get('configuration', {}).get('readback', {}).get('settings', {}).get('checksum') == 1
                       and not o.get('output', {}).get('ports')
                       and any(f.get('destination') == lgd_destination and f.get('bytes', 0) > 0 for f in o.get('output', {}).get('file_artifacts', []))
                       for _, o in replies), 'LGD_SINK_FILE_EVIDENCE_MISSING'
            lgd_file = downloaded_csv(profile, lgd_destination)
            binary = lgd_file.read_bytes()
            assert len(binary) > 20 and binary[:6] == b'BGDATA' and binary[16:20] == bytes.fromhex('04224d18'), 'LGD_LZ4_HEADER'
            shutil.copyfile(lgd_file, folder / 'roundtrip.lgd')
        if spec.get('lgd_empty_variant') or spec.get('lgd_export_compression'):
            for fmt in expected['lgd']['formats']:
                destination = fmt['destination']
                assert any(o.get('status') == 'SUCCEEDED' and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_export'
                           and o['configuration']['readback'].get('destination') == destination
                           and o['configuration']['readback'].get('settings', {}).get('compression') == fmt['native_compression']
                           and o['configuration']['readback'].get('settings', {}).get('checksum') == fmt['native_checksum']
                           and any(f.get('destination') == destination and f.get('bytes', 0) > 0 for f in o.get('output', {}).get('file_artifacts', []))
                           for _, o in replies), 'LGD_COMPRESSION_SINK_EVIDENCE:' + fmt['name']
                assert any(o.get('status') == 'SUCCEEDED' and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_import'
                           and o['configuration']['readback'].get('source', {}).get('source_path') == destination
                           and o['configuration']['readback']['source'].get('compression') == fmt['compression_display']
                           and o['configuration']['readback']['source'].get('written_checksum') == fmt['checksum_display']
                           for _, o in replies), 'LGD_COMPRESSION_IMPORT_METADATA:' + fmt['name']
                lgd_file = downloaded_csv(profile, destination)
                binary = lgd_file.read_bytes()
                assert len(binary) > 20 and binary[:6] == b'BGDATA', 'LGD_COMPRESSION_HEADER:' + fmt['name']
                if spec.get('lgd_empty_variant'):
                    assert binary[16:20] == bytes.fromhex('04224d18'), 'LGD_EDGE_HEADER:' + fmt['name']
                shutil.copyfile(lgd_file, folder / (fmt['name'] + '.lgd'))
        if spec.get('text_export_cases'):
            cases = spec['text_export_cases']
            assert len(destinations) == len(cases), 'TEXT_EXPORT_FILE_COUNT'
            for index, (destination, kind) in enumerate(zip(destinations, cases)):
                actual = folder / Path(destination).name
                shutil.copyfile(downloaded_csv(profile, destination), actual)
                self.phase('oracle-' + str(index + 1), [sys.executable, '-B', src / 'oracle.py',
                    '--case', kind, '--file', actual], folder, timeout=60)
            self.current['csv'] = 'PASS (exact text bytes)'
            return session, expected, actual, ';'
        if spec.get('excel_mode') == 'variables':
            successful = [(n, o, o.get('configuration', {}).get('readback', {})) for n, o in replies
                          if o.get('status') == 'SUCCEEDED' and o.get('execution', {}).get('status') == 'completed'
                          and o.get('configuration', {}).get('readback', {}).get('kind') == 'excel_export']
            wanted_bindings = dict(destination=dict(variable='ExcelPath'), sheet_name=dict(variable='SheetName'))
            stages = []
            manifest = []
            for book in expected['excel_books']:
                matches = [(n, o, r) for n, o, r in successful if r.get('destination') == book['export_destination']
                           and r.get('settings', {}).get('sheet_name') == book['sheet_name'] and r.get('bindings') == wanted_bindings
                           and any(f.get('destination') == book['export_destination'] and f.get('bytes', 0) > 0 for f in o.get('output', {}).get('file_artifacts', []))]
                assert matches, 'EXCEL_VARIABLE_EXPORT_MISSING:' + book['phase']
                stages.append(matches[0])
                actual = folder / book['filename']
                shutil.copyfile(downloaded_csv(profile, book['export_destination']), actual)
                self.phase('oracle-' + book['phase'], [sys.executable, '-B', src / 'oracle.py', '--verify', book['phase'], actual], folder, timeout=60)
                manifest.append(dict(file=str(actual), phase=book['phase']))
            assert stages[0][0] < stages[1][0] and stages[0][1]['node'] == stages[1][1]['node'], 'EXCEL_VARIABLE_SAME_NODE'
            calculators = [(n, o, o.get('configuration', {}).get('readback', {})) for n, o in replies
                           if o.get('status') == 'SUCCEEDED' and o.get('execution', {}).get('status') == 'completed'
                           and o.get('configuration', {}).get('readback', {}).get('kind') == 'variables_calculator']
            first = [c for c in calculators if c[0] < stages[0][0]]
            second = [c for c in calculators if stages[0][0] < c[0] < stages[1][0]]
            assert first and second and first[-1][1]['node'] == second[-1][1]['node'], 'EXCEL_VARIABLE_SAME_CALCULATOR'
            unchanged = lambda r: [{k: v for k, v in e.items() if k != 'formula'} for e in r['expressions']]
            assert unchanged(first[-1][2]) == unchanged(second[-1][2]), 'EXCEL_VARIABLE_SOURCE_ONLY_VALUES'

            requests = [event.get('part', {}).get('state', {}).get('input', {}) for _, event in events
                        if event.get('type') == 'tool_use' and event.get('part', {}).get('tool') == 'loginom_dock_node_apply']
            assert any(r.get('operation_id') == stages[1][1].get('operation_id') and r.get('target', {}).get('kind') == 'existing'
                       and r.get('target', {}).get('ref', {}).get('node_id') == stages[1][1]['node']['node_id']
                       and r.get('parameters') == {} and r.get('finish') == 'execute' for r in requests), 'EXCEL_VARIABLE_EMPTY_REPEAT'
            assert all(r.get('destination_check', {}).get('existed') is False and r.get('destination_check', {}).get('overwrite') == 'reject'
                       for _, _, r in stages), 'EXCEL_VARIABLE_REJECT_POLICY'

            final_calls = [o for _, o in replies if o.get('node') == stages[1][1]['node'] and o.get('configuration', {}).get('readback', {}).get('kind') == 'excel_export']
            assert len({o['node']['node_id'] for o in final_calls}) == 1, 'EXCEL_VARIABLE_NODE_RECREATED'
            actual = folder / 'excel-books.json'
            write(actual, manifest)
            self.current['csv'] = 'PASS (Excel)'
            return session, expected, actual, ','
        if spec.get('excel_mode'):
            manifest = []
            for book in expected['excel_books']:
                destination = book['export_destination']
                assert any(o.get('status')=='SUCCEEDED' and o.get('configuration',{}).get('readback',{}).get('kind')=='excel_export'
                    and o['configuration']['readback'].get('destination')==destination
                    and any(f.get('destination')==destination and f.get('bytes',0)>0 for f in o.get('output',{}).get('file_artifacts',[])) for _,o in replies), 'EXCEL_SINK_FILE_EVIDENCE_MISSING'
                actual = folder / Path(destination).name
                shutil.copyfile(downloaded_csv(profile,destination),actual)
                self.phase('oracle', [sys.executable, '-B', src / 'modes/oracle.py', '--case', expected['excel_case'], '--file', actual], folder, timeout=60)
                manifest.append(dict(file=str(actual), case=expected['excel_case']))
            actual = folder / 'excel-books.json'
            write(actual,manifest)
            self.current['csv'] = 'PASS (Excel)'
            return session, expected, actual, ','
        if spec.get('xlsx'):
            assert len(destinations) == 1, 'XLSX_SINGLE_SINK'
            actual = folder / Path(destinations[0]).name
            shutil.copyfile(downloaded_csv(profile, destinations[0]), actual)
            sink = dict(expected['outputs'][0], filename=actual.name)
            write(folder / 'xlsx-expected.json', sink)
            self.phase('oracle', [sys.executable, '-B', src / 'oracle.py', '--xlsx', actual, '--expected', folder / 'xlsx-expected.json'], folder, timeout=60)
            self.current['csv'] = 'PASS (XLSX)'
            return session, expected, actual, ','
        if spec.get('coarse_frozen'):
            check_coarse_frozen_trainings(replies)
        if spec.get('assnrules_holdout'):
            write(folder / 'assnrules-holdout-replies.json', [o for _, o in replies])
            self.phase('assnrules-holdout-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/assnrules-holdout.mjs',
                folder / 'expected.json', folder / 'assnrules-holdout-replies.json'], folder, timeout=60)
        if expected.get('clustering_apply'):
            write(folder / 'clustering-apply-replies.json', [o for _, o in replies])
            self.phase('clustering-apply-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/clustering-apply.mjs',
                folder / 'expected.json', folder / 'clustering-apply-replies.json', folder / 'clustering-apply-resolved.json'], folder, timeout=60)
            expected = read(folder / 'clustering-apply-resolved.json')
            write(folder / 'expected.json', expected)
        if expected.get('clustering_gmeans'):
            write(folder / 'clustering-gmeans-replies.json', [o for _, o in replies])
            self.phase('clustering-gmeans-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/clustering-gmeans.mjs',
                folder / 'expected.json', folder / 'clustering-gmeans-replies.json', folder / 'clustering-gmeans-resolved.json'], folder, timeout=60)
            expected = read(folder / 'clustering-gmeans-resolved.json')
            write(folder / 'expected.json', expected)
        if expected.get('factor_signs'):
            rounds, configurations = {}, {}
            for _, reply in replies:
                for owner, port in ports(reply):
                    if owner.get('configuration', {}).get('readback', {}).get('kind') != 'factor_analysis': continue
                    key = owner.get('execution', {}).get('execution_id')
                    configurations[key] = dict(owner['configuration']['readback'], node=owner['node'])
                    rounds.setdefault(key, {})[port['port']] = dict(node=owner['node'], type='research.factor_analysis',
                        output_port=port['port'], execution=owner['execution'], data=port)
            complete = [list(group.values()) for group in rounds.values() if set(group) == {0, 1}]
            assert complete, 'FACTOR_BOTH_TYPED_OUTPUTS_MISSING'
            if spec.get('factor_mode'):
                final = configurations[complete[-1][0]['execution']['execution_id']]
                if spec['factor_mode'] == 'apply':
                    assert final['mode'] == 'apply' and final['training']['status'] == 'not_requested', 'FACTOR_APPLY_RETRAINED'
                    assert final['features'] == ['X', 'Y', 'Z'] and final['criterion'] == 'fixed' and final['factors'] == 2 and final['rotation'] == 'none' and final['output_factors'] is False, 'FACTOR_APPLY_SETTINGS_CHANGED'
                    initial = next((group for group in complete[:-1] if
                        configurations[group[0]['execution']['execution_id']].get('mode') == 'pca_fixed' and
                        configurations[group[0]['execution']['execution_id']].get('factors') == final['factors'] and
                        configurations[group[0]['execution']['execution_id']].get('features') == final['features'] and
                        configurations[group[0]['execution']['execution_id']].get('rotation') == final['rotation'] and
                        configurations[group[0]['execution']['execution_id']].get('training', {}).get('status') == 'trained' and
                        group[0]['node'] == complete[-1][0]['node']), None)
                    assert initial, 'FACTOR_INITIAL_TRAINED_SAME_NODE_MISSING'
                    write(folder / 'factor-initial.json', initial)
                    initial_expected = read(src.parent / 'expected.json')
                    for output in initial_expected['outputs']:
                        output['column_order'] = 'any'
                    write(folder / 'factor-initial-expected.json', dict(initial_expected, package_path=package))
                    self.phase('factor-initial-signs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                        'factor-signs', folder / 'factor-initial-expected.json', folder / 'factor-initial.json', folder / 'factor-initial-aligned.json'], folder, timeout=60)
                elif spec['factor_mode'] == 'variance':
                    assert final['mode'] == 'pca_variance' and final['variance_percent'] == 90, 'FACTOR_FINAL_VARIANCE_MISSING'
                    initial = next((group for group in complete[:-1] if
                        configurations[group[0]['execution']['execution_id']].get('mode') == 'pca_eigenvalue' and
                        configurations[group[0]['execution']['execution_id']].get('eigenvalue') == 1.1 and
                        group[0]['node'] == complete[-1][0]['node']), None)
                    assert initial, 'FACTOR_INITIAL_EIGENVALUE_SAME_NODE_MISSING'
                    write(folder / 'factor-initial.json', initial)
                    write(folder / 'factor-initial-expected.json', dict(read(src / 'expected.json')['cases']['eigenvalue'], package_path=package))
                    self.phase('factor-initial-signs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                        'factor-signs', folder / 'factor-initial-expected.json', folder / 'factor-initial.json', folder / 'factor-initial-aligned.json'], folder, timeout=60)
                elif spec['factor_mode'] == 'quartimax':
                    assert final['mode'] == 'pca_fixed' and final['factors'] == 2 and final['rotation'] == 'quartimax', 'FACTOR_FINAL_QUARTIMAX_MISSING'
                    assert final['features'] == ['X', 'Y', 'Z'], 'FACTOR_ROTATION_FEATURES_CHANGED'
                    initial = next((group for group in complete[:-1] if
                        configurations[group[0]['execution']['execution_id']].get('mode') == 'pca_fixed' and
                        configurations[group[0]['execution']['execution_id']].get('factors') == 2 and
                        configurations[group[0]['execution']['execution_id']].get('features') == final['features'] and
                        configurations[group[0]['execution']['execution_id']].get('rotation') == 'varimax' and
                        group[0]['node'] == complete[-1][0]['node']), None)
                    assert initial, 'FACTOR_INITIAL_VARIMAX_SAME_NODE_MISSING'
                    write(folder / 'factor-initial.json', initial)
                    write(folder / 'factor-initial-expected.json', dict(read(src / 'expected.json')['cases']['varimax'], package_path=package))
                    self.phase('factor-initial-signs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                        'factor-signs', folder / 'factor-initial-expected.json', folder / 'factor-initial.json', folder / 'factor-initial-aligned.json'], folder, timeout=60)
                else:
                    assert final['mode'] == 'pca_fixed' and final['factors'] == 2 and final['output_factors'] == 1, 'FACTOR_CAP_COUNT_CHANGED'
                    assert any(c['node'] == final['node'] and c['mode'] == 'pca_fixed' and c['factors'] == 2 and
                               not c.get('output_factors') for c in list(configurations.values())[:-1]), 'FACTOR_INITIAL_FIXED_SAME_NODE_MISSING'
            write(folder / 'factor-actual.json', complete[-1])
            self.phase('factor-signs', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/expected-outputs.mjs',
                'factor-signs', folder / 'expected.json', folder / 'factor-actual.json', folder / 'factor-aligned.json'], folder, timeout=60)
            expected = read(folder / 'factor-aligned.json')
        header = spec.get('csv_header', 'names')
        if case == 'text-multi-file-list':
            check_text_multi_file_list(replies)
        if spec.get('loop_for'):
            self.phase('loop-for-audit', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/supernode-audit.mjs',
                       folder / 'model.stdout', folder, folder / 'loop-for-audit.json', '--loop-for', *sorted(profile.rglob('execution-events.jsonl'))], folder, timeout=60)
        if spec.get('supernode'):
            self.phase('supernode-audit', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/supernode-audit.mjs',
                       folder / 'model.stdout', src, folder / 'supernode-audit.json', *sorted(profile.rglob('execution-events.jsonl'))], folder, timeout=60)
        if spec.get('text_file_info'):
            check_text_update_ports(replies, destinations, [bind_source_dir(read(src / spec['lgd_initial']), source_dir)['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True)
            check_text_file_info(replies)
        if spec.get('node_delete'):
            check_node_delete(events, spec['node_delete'] == 'node-delete-refused')
        if spec.get('excel_multi') == 'excel-import-multi':
            check_text_update_ports(replies, destinations, [read(src / spec['lgd_initial'])['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True, kind='excel_import')
            check_excel_multi(replies, source_dir)
        if spec.get('excel_multi') == 'excel-import-parallel':
            check_excel_parallel(replies, source_dir)
        if spec.get('text_parallel'):
            check_text_update_ports(replies, destinations, [read(src / spec['lgd_initial'])['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True)
            check_text_parallel(replies)
        if spec.get('text_mask'):
            check_text_mask(replies, self.text_mask_directory(login) + '/sales_*.csv')
            check_text_update_ports(replies, destinations, [bind_source_dir(read(src / spec['lgd_initial']), source_dir)['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True)
            self.current['new_month'] = 'PASS'
        if spec.get('text_auto_label'):
            check_text_update_ports(replies, destinations, [read(src / spec['lgd_initial'])['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True)
            check_text_auto_label(replies)
        if spec.get('text_variant'):
            check_text_update_ports(replies, destinations, [read(src / spec['lgd_initial'])['outputs'][0], expected['outputs'][0]], build / 'resources/loginom/bin/node', same_node_id=True)
            formats = [owner['configuration']['readback']['format'] for _, reply in replies for owner, _ in ports(reply)
                       if owner.get('status') == 'SUCCEEDED' and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import']
            assert formats and formats[0].get('variant_as_general_type') is True and formats[-1].get('variant_as_general_type') is False, 'TEXT_VARIANT_TOGGLE_READBACK'
        if spec.get('native_server_import'):
            calls = [event['part'] for _, event in events if event.get('type') == 'tool_use']
            if case == 'import-server-nodownload':
                assert not any(re.search(r'storage_download|artifact_deliver|file_(?:profile|scan|sample)',
                                         call.get('tool', '')) for call in calls), 'SERVER_IMPORT_DOWNLOADED_OR_DELIVERED'
            imports = [(owner, port) for _, reply in replies for owner, port in ports(reply)
                       if owner.get('status') == 'SUCCEEDED'
                       and owner.get('configuration', {}).get('readback', {}).get('kind') == 'text_import'
                       and port.get('port') == 0]
            assert imports, 'SERVER_IMPORT_PORT_MISSING'
            wanted = read(src / 'expected.json')['server_import']
            assert any(port_path(owner, port) and port.get('row_count') == wanted['records']
                       and [(c.get('name'), c.get('type')) for c in port.get('schema', [])]
                       == [(c['name'], c['type']) for c in wanted['columns']]
                       for owner, port in imports), 'SERVER_IMPORT_COUNT_OR_TYPES'
            self.current['native_server_import'] = 'PASS'
        if spec.get('text_update'):
            check_text_update_ports(replies, destinations, text_update_stages(spec), build / 'resources/loginom/bin/node')
        if spec.get('text_export_encodings'):
            check_text_export_encodings(replies, destinations)
        if spec.get('text_file_variable'):
            check_text_file_variable(replies, events, destinations)
            for index, destination in enumerate(destinations):
                actual = folder / Path(destination).name
                shutil.copyfile(downloaded_csv(profile, destination), actual)
                self.phase('oracle-' + str(index + 1), [sys.executable, '-B', src / 'oracle.py', '--export', '--actual', actual], folder, timeout=60)
            self.current['file_variable'] = 'PASS'
        sampling_csvs = []
        for index, destination in enumerate(destinations):
            actual = folder / ('actual.csv' if len(destinations) == 1 else f'actual-{index + 1}.csv')
            shutil.copyfile(downloaded_csv(profile, destination), actual)
            if spec.get('text_export_encodings'):
                self.phase('oracle-' + str(index + 1), [sys.executable, '-B', src / 'oracle.py',
                    '--csv', actual, '--encoding', spec['text_export_encodings'][index]], folder, timeout=60)
                delimiter = ';'
                continue
            if expected.get('sampling_modes'):
                delimiter = csv_delimiter(actual)
                sampling_csvs.append(list(csv.reader(io.StringIO(actual.read_text(encoding='utf-8-sig')), delimiter=delimiter)))
                continue
            if (re.fullmatch(r'n(?:1[3-9]|20)', src.name) or src.parent.name == 'datamining-logregression'
                    or case in ['logreg-forward', 'logreg-backward', 'logreg-stepwise', 'logreg-selection-forward', 'logreg-selection-backward', 'logreg-selection-stepwise', 'logreg-stepwise-aic', 'logreg-stepwise-aicc', 'logreg-stepwise-bic', 'logreg-stepwise-hqic', 'logreg-stepwise-strict', 'logreg-stepwise-permissive']):
                self.phase('oracle', [sys.executable, '-B', src / 'oracle.py', actual], folder, timeout=60)
                # The CSV oracle owns its documented value/order freedoms.
                delimiter = csv_delimiter(actual)
                continue
            # Node-base fixtures describe native port order, not CSV export order.
            # Their task.md leaves export order free; continuation fixtures do not.
            counts = {}
            csv_expected = (read(src / spec['initial_table'])['outputs'][0] if spec.get('initial_table') and index == 0
                            else expected['outputs'][0] if spec.get('initial_table')
                            else read(folder / 'expected-initial.json')['outputs'][0] if spec.get('rest_query_initial') and index == 0
                            else expected['outputs'][0] if spec.get('rest_query_initial')
                            else read(src / spec['binding_initial'])['outputs'][0] if spec.get('binding_initial') and index == 0
                            else expected['outputs'][0] if spec.get('binding_initial')
                            else expected['outputs'][0] if spec.get('grouping_case')
                            else text_update_stages(spec)[index] if spec.get('text_update')
                            else sorting_stages(spec)[index] if spec.get('sorting_case')
                            else read(src / spec['excel_named_initial'])['outputs'][0] if spec.get('excel_named_initial') and index == 0
                            else expected['outputs'][0] if spec.get('excel_named_initial')
                            else read(src / spec['condition_initial'])['outputs'][0] if spec.get('condition_initial') and index == 0
                            else expected['outputs'][0] if spec.get('condition_initial')
                            else read(src / spec['import_initial'])['outputs'][0] if spec.get('import_initial') and index == 0
                            else expected['outputs'][0] if spec.get('import_initial')
                            else bind_source_dir(read(src / spec['lgd_initial']), source_dir)['outputs'][0] if spec.get('lgd_initial') and index == 0
                            else expected['outputs'][0] if spec.get('lgd_initial')
                            else read(src / spec['filter_initial'])['outputs'][index] if spec.get('filter_initial') and index < 2
                            else expected['outputs'][index % 2] if spec.get('filter_initial') else expected['outputs'][index])
            delimiter = check_csv(actual, csv_expected, header,
                                  column_order='any' if isinstance(case, Path) else None,
                                  null_marker=expected.get('null_marker'), scenario_name=case, d76=counts,
                                  export_events=events, destination=destination)
            if counts: self.current['d76'] = counts
        if expected.get('sampling_modes'):
            write(folder / 'sampling-replies.json', [o for _, o in replies])
            write(folder / 'sampling-csvs.json', sampling_csvs)
            self.phase('sampling-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/sampling-modes.mjs',
                'main', folder / 'expected.json', folder / 'sampling-replies.json', folder / 'sampling-csvs.json', folder / 'sampling-baseline.json'], folder, timeout=60)
        if expected.get('col_union_settings'):
            write(folder / 'col-union-replies.json', [o for _, o in replies])
            self.phase('col-union-settings-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/col-union-settings.mjs',
                folder / 'expected.json', folder / 'col-union-replies.json', folder / 'col-union-settings-proof.json'], folder, timeout=60)
            self.current['col-union-settings'] = 'PASS'
        if expected.get('sorting_mode'):
            write(folder / 'sorting-replies.json', [o for _, o in replies])
            self.phase('sorting-modes-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/sorting-modes.mjs',
                folder / 'expected.json', folder / 'sorting-replies.json', folder / 'sorting-proof.json'], folder, timeout=60)
        if expected.get('logreg_kfold'):
            write(folder / 'logreg-replies.json', logreg_kfold_receipts(replies, profile))
            self.phase('logreg-kfold-evidence', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/logreg-normalization.mjs',
                folder / 'expected.json', folder / 'logreg-replies.json', folder / 'logreg-kfold-proof.json', 'kfold'], folder, timeout=60)
            self.current['validation'] = 'PASS'
        if expected.get('logreg_normalization'):
            write(folder / 'logreg-replies.json', [o for _, o in replies])
            self.phase('logreg-normalization-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/logreg-normalization.mjs',
                folder / 'expected.json', folder / 'logreg-replies.json', folder / 'logreg-normalization-proof.json'], folder, timeout=60)
        if expected.get('reform_cache'):
            write(folder / 'reform-replies.json', [o for _, o in replies])
            self.phase('reform-cache-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/reform-cache.mjs',
                folder / 'expected.json', folder / 'reform-replies.json', folder / 'reform-cache-proof.json'], folder, timeout=60)
        if expected.get('clustering_normalized'):
            write(folder / 'clustering-replies.json', [o for _, o in replies])
            self.phase('clustering-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/clustering-normalized.mjs',
                folder / 'expected.json', folder / 'clustering-replies.json', folder / 'clustering-baseline.json'], folder, timeout=60)
        self.current['csv'] = D76_STATUS if any(self.current.get('d76', {}).values()) else 'PASS'
        return session, expected, actual, delimiter

    def run(self):
        try:
            build = self.build()
            if self.options.get('prepare_only'):
                for result in self.report['runs']:
                    result.update(status='NOT_RUN', reason='PREPARE_ONLY', preparation_only=True)
                return
            role = self.options.get('role', 'worker')
            account_file = role + '.json'
            account = read(Path(self.options['pair']) / account_file)
            login = pair_login(account, account_file, expected_url=self.options.get('expected_url'))
            non_secret_ids = [
                v for v in (login.get('username'), login.get('package_directory'), login.get('url'))
                if isinstance(v, str) and v
            ]
            self.external_secrets = list(dict.fromkeys([
                *(s for s in login.get('external_secrets', []) if isinstance(s, str) and s),
                *(
                    s for s in (login.get('password'), login.get('api_key'))
                    if isinstance(s, str) and s and not any(s in ident for ident in non_secret_ids)
                ),
            ]))
            dw_password = login.pop('dw_password', None)
            if dw_password and 'external_secrets' in login:
                login['external_secrets'] = [secret for secret in login['external_secrets'] if secret != dw_password]
            dw_login = dict(login, dw_password=dw_password)
            self.report.update(role=role, account=login['username'])
            batch_stop_reason = None
            for r in self.report['runs']:
                self.current = r
                if batch_stop_reason:
                    r.update(status='NOT_RUN', reason=batch_stop_reason)
                    self.save()
                    continue
                if time.time() >= self.deadline:
                    r.update(status='NOT_RUN', reason='BATCH_BUDGET_EXHAUSTED')
                    self.save()
                    continue
                folder = self.out / r['scenario']
                folder.mkdir()
                profile, workspace = folder / 'profile', folder / 'workspace'
                workspace.mkdir()
                r.update(profile=str(profile), package=login['package_directory'].rstrip('/') + '/' + self.out.name + '-' + r['scenario'] + '.lgp', model=self.model_id + ('/' + self.model_variant if self.model_variant else ''))
                env = dict(self.env, LOGINOM_AI_AGENT_CLI_PROFILE=str(profile))
                reset_ran = False
                final_audit_done = False
                before_snap = None
                before_count = None
                audit_cfg = None
                audit_env = None
                audit_query = None
                count_query = None
                try:
                    case = r['scenario']
                    if case == 'control-execnode' and not self.options.get('cold'):
                        raise ValueError('EXECNODE_COLD_REQUIRED: pass --cold')
                    if case in DW_SCENARIOS:
                        if not self.options.get('cold'):
                            raise ValueError('WAREHOUSE_COLD_REQUIRED: pass --cold')
                        require_dw_connection(dw_login)
                    if r['scenario'] in D87 and not self.options.get('case_root'):
                        self.prepared_case = self.prepare_d87(r['scenario'], folder)
                    self.phase('setup', [build / 'bin/loginom-ai-agent-cli', 'loginom', 'setup', '--headless', '--stdin-json', '--format', 'json'], folder, timeout=180, env=env, stdin=json.dumps(dict(url=login['url'], username=login['username'], password=login['password'])))
                    assert read(folder / 'setup.stdout').get('browser', {}).get('state') == 'verified', 'SETUP_NOT_VERIFIED'
                    (profile / 'data/auth.json').symlink_to(AUTH)
                    write(profile / 'config/loginom-ai-agent.json', model_profile_config(self.model_id, self.model_variant) if self.model_id in SUPPORTED_MODELS else {'provider': {'openai': {'models': {'gpt-6.1-sol': {'name': 'GPT-6.1 Sol', 'reasoning': True, 'tool_call': True, 'limit': {'context': 400000, 'output': 128000}, 'variants': {'medium': {'reasoningEffort': 'medium'}}}}}}})
                    spec = scenario(case, self.options.get('case_root'), cases=self.options.get('cases'))
                    if spec.get('xml_case') and not self.options.get('cold'):
                        raise RuntimeError('XML_COLD_REQUIRED')
                    if spec.get('fs_case') == 'paths':
                        r['package'] = self.fs_directory('paths', login) + '/original/paths.lgp'
                    private_seed = stage1_source_package(spec, self.options['pair'])
                    source_path = r['package'][:-4] + '-source.lgp' if private_seed else r['package']
                    source_package = private_seed or spec.get('source_package')
                    if source_package:
                        write(folder / 'source-config.json', dict(login=login, package=source_path))
                        self.phase('source-package', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/variables-column-union.mjs', 'prepare', build / 'resources/loginom', folder / 'source-config.json', source_package, folder / 'source'], folder, timeout=300)
                    if private_seed:
                        seed_identity = self.observe_calculator_seed(spec, folder, source_path, login, build)
                    base = spec['base']
                    pre_external = load_pre_external_effects(spec, r['package'])
                    before_snap = None
                    before_count = None
                    if isinstance(pre_external, dict):
                        if not self.options.get('cold'):
                            raise RuntimeError('EXTERNAL_AUDIT_COLD_REQUIRED')
                        raw_audit_cfg = login.get('external_audit')
                        if not isinstance(raw_audit_cfg, dict):
                            raise RuntimeError('EXTERNAL_AUDIT_CONFIG_REQUIRED')
                        audit_query = raw_audit_cfg.get('query')
                        count_query = raw_audit_cfg.get('write_count_query')
                        if not all(isinstance(v, str) and v.strip() for v in (
                            raw_audit_cfg.get('db_spec'), raw_audit_cfg.get('db_file'),
                            raw_audit_cfg.get('backup_file'), audit_query, count_query,
                        )):
                            raise RuntimeError('EXTERNAL_AUDIT_CONFIG_REQUIRED')
                        validate_isolated_firebird_target(raw_audit_cfg['db_spec'], raw_audit_cfg['db_file'], raw_audit_cfg['backup_file'])
                        audit_cfg = raw_audit_cfg
                        audit_env = dict(self.env)
                        if isinstance(audit_cfg.get('user'), str) and audit_cfg['user']:
                            audit_env['ISC_USER'] = audit_cfg['user']
                        audit_password = audit_cfg.get('password')
                        if case not in DW_SCENARIOS:
                            audit_password = audit_password or dw_password
                        elif audit_password and audit_password == dw_password:
                            raise ValueError('EXTERNAL_AUDIT_PASSWORD_MUST_BE_DISTINCT')
                        if isinstance(audit_password, str) and audit_password:
                            audit_env['ISC_PASSWORD'] = audit_password
                            if audit_password not in self.external_secrets:
                                self.external_secrets.append(audit_password)
                        audit_script = REPO / 'scripts/node-acceptance/dw-firebird-audit.mjs'
                        node_bin = build / 'resources/loginom/bin/node'
                        (folder / 'dw-audit.sql').write_text(audit_query, encoding='utf-8')
                        (folder / 'dw-count.sql').write_text(count_query, encoding='utf-8')
                        reset_ran = True
                        self.phase('dw-reset', [
                            node_bin, audit_script, 'reset',
                            '--db-spec', audit_cfg['db_spec'],
                            '--db-file', audit_cfg['db_file'],
                            '--backup-file', audit_cfg['backup_file'],
                            *(['--gbak-bin', audit_cfg['gbak_bin']] if audit_cfg.get('gbak_bin') else []),
                        ], folder, timeout=180, env=audit_env)
                        isql_args = ['--isql-bin', audit_cfg['isql_bin']] if audit_cfg.get('isql_bin') else []
                        allow_empty_before = bool(pre_external.get('allow_empty_before') or audit_cfg.get('allow_empty_before'))
                        self.phase('dw-snapshot-before', [
                            node_bin, audit_script, 'snapshot',
                            '--db-spec', audit_cfg['db_spec'],
                            '--sql-file', folder / 'dw-audit.sql',
                            '--output', folder / 'dw-before.json',
                            *isql_args,
                            *(['--allow-empty'] if allow_empty_before else []),
                        ], folder, timeout=60, env=audit_env)
                        before_snap = read(folder / 'dw-before.json')
                        self.phase('dw-count-before', [
                            node_bin, audit_script, 'snapshot',
                            '--db-spec', audit_cfg['db_spec'],
                            '--sql-file', folder / 'dw-count.sql',
                            '--output', folder / 'dw-count-before.json',
                            *isql_args,
                        ], folder, timeout=60, env=audit_env)
                        before_count = parse_write_count_snapshot(read(folder / 'dw-count-before.json'))
                        if before_snap != pre_external.get('before'):
                            raise RuntimeError('EXTERNAL_BEFORE_MISMATCH')
                    session = None
                    for step in ([base, case] if base else [case]):
                        r.update(csv='—', save='—', cleanup='—')
                        stage = folder / (step.parent.name if isinstance(step, Path) else step)
                        stage.mkdir()
                        model_login = dw_login if step in DW_SCENARIOS else login
                        if private_seed:
                            model_login = dict(model_login, stage1_source_path=source_path,
                                               stage1_source_identity=seed_identity)
                        session, expected, actual, delimiter = self.model(step, stage, profile, workspace, r['package'], model_login, build, session)
                    external_contract = expected.get('external_effects') if isinstance(expected.get('external_effects'), dict) else None
                    generated_audit = None
                    after_snap = None
                    after_count = None
                    if external_contract is not None:
                        if not self.options.get('cold'):
                            raise RuntimeError('EXTERNAL_AUDIT_COLD_REQUIRED')
                        if audit_cfg is None or before_snap is None:
                            raise RuntimeError('EXTERNAL_AUDIT_CONFIG_REQUIRED')
                        audit_script = REPO / 'scripts/node-acceptance/dw-firebird-audit.mjs'
                        node_bin = build / 'resources/loginom/bin/node'
                        isql_args = ['--isql-bin', audit_cfg['isql_bin']] if audit_cfg.get('isql_bin') else []
                        allow_empty_after = bool(external_contract.get('allow_empty_after') or audit_cfg.get('allow_empty_after'))
                        self.phase('dw-snapshot-after', [
                            node_bin, audit_script, 'snapshot',
                            '--db-spec', audit_cfg['db_spec'],
                            '--sql-file', folder / 'dw-audit.sql',
                            '--output', folder / 'dw-after.json',
                            *isql_args,
                            *(['--allow-empty'] if allow_empty_after else []),
                        ], folder, timeout=60, env=audit_env)
                        after_snap = read(folder / 'dw-after.json')
                        self.phase('dw-count-after', [
                            node_bin, audit_script, 'snapshot',
                            '--db-spec', audit_cfg['db_spec'],
                            '--sql-file', folder / 'dw-count.sql',
                            '--output', folder / 'dw-count-after.json',
                            *isql_args,
                        ], folder, timeout=60, env=audit_env)
                        after_count = parse_write_count_snapshot(read(folder / 'dw-count-after.json'))
                        db_write_count = after_count - before_count
                        model_write_count = count_model_node_executions(stage, external_contract['target_node_type'])
                        if db_write_count < 0 or db_write_count != model_write_count:
                            raise RuntimeError('EXTERNAL_WRITE_COUNT_MISMATCH')
                        generated_audit = folder / 'external-audit.json'
                        write(generated_audit, {
                            'before': before_snap,
                            'after': after_snap,
                            'write_count': db_write_count,
                            'cold_exports_executed': 0,
                            'source': 'automated',
                        })
                    if spec.get('fs_case'):
                        self.fs_files(spec, folder, login, build, 'fs-warm')
                    assert case != 'types300' or (self.options['cold'] and not spec.get('upload_only') and not expected.get('rejection')), 'TYPES300_COLD_REQUIRED'
                    if self.options['cold'] and not spec.get('upload_only') and not expected.get('rejection') and not expected.get('refusal') and not expected.get('execution_error') and spec.get('lgd') != 'corrupt':
                        r['cold'] = 'FAIL'
                        cold_expected = stage / 'expected.json'
                        if spec.get('fs_case') == 'paths' or spec.get('text_file_variable'):
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, {**expected, 'outputs': [expected['outputs'][-1]]})
                        if spec.get('cold_expected_name') or spec.get('grouping_mode') == 'concat':
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, bind_source_dir(expected_for(spec, r['package'], cold=True), self.source_dir(spec, login)))
                        if spec.get('condition_initial'):
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, condition_cold_expected(expected, read(stage / 'condition-branches-oracle.stdout')))
                        if spec.get('reference_stage1'):
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, {**expected, 'reference_audit': read(stage / 'reference-oracle.stdout')})
                        if spec.get('variable_audit') == 'variables-union-inputs':
                            proof = read(stage / 'variable-oracle.stdout')
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, {**expected, 'variable_inventory': {**expected['variable_inventory'], 'links': proof['cold_links']}})
                        if case in COLD_COLUMNS_BY_NAME_SCENARIOS:
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, cold_columns_by_name(expected, case))
                        cold_config = {'loginom_url': login['url'], 'workflow_profile': {'loginom_user': login['username'], 'password': login['password'], 'passwordless_login': login.get('passwordless_login', False)}}
                        if spec.get('xml_case'):
                            cold_config['workflow_profile']['package_directory'] = login['package_directory']
                        cold_secrets = [secret for secret in self.external_secrets if secret != dw_password]
                        if cold_secrets:
                            cold_config['external_secrets'] = cold_secrets
                        write(folder / 'cold-config.json', cold_config)
                        skip_csv = should_skip_csv_export(spec, expected)
                        try:
                            self.phase('cold', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/cold-check.mjs', '--config', folder / 'cold-config.json', '--resources', build / 'resources/loginom', '--saved', r['package'], '--expected', cold_expected, '--output', folder / 'cold', *(['--xlsx', actual, '--xlsx-expected', stage / 'xlsx-expected.json'] if spec.get('xlsx') else ['--excel-books', actual] if spec.get('excel_mode') else [] if spec.get('variable_only') or spec.get('tree_only') or spec.get('text_folder_masks') or skip_csv else ['--csv', actual, '--csv-delimiter', delimiter, '--csv-header', spec.get('csv_header', 'names')]), *(['--csv-encoding', spec['csv_encoding'], '--text-export-case', spec['text_export_cases'][-1]] if spec.get('text_export_cases') else []), *(['--exact-port-windows'] if case == 'types300' else []), *(['--sampling-baseline', stage / 'sampling-baseline.json'] if expected.get('sampling_modes') else []), *(['--external-audit', generated_audit] if generated_audit else [])], folder)
                        except AssertionError:
                            cold_path = folder / 'cold/result.json'
                            if cold_path.is_file():
                                cold_error = read(cold_path).get('error')
                                if isinstance(cold_error, str) and cold_error.strip():
                                    raise RuntimeError(cold_error.strip()) from None
                            raise
                        cold = read(folder / 'cold/result.json')
                        if isinstance(cold.get('external_write_audit'), dict):
                            r['external_write_audit'] = cold['external_write_audit'].get('status')
                            r['cold_exports_executed'] = cold['external_write_audit'].get('cold_exports_executed')
                        assert cold['status'] == 'PASS' and cold.get('settingsReapplied') is False, 'COLD_FAILED'
                        assert all(cold['cleanup'].get(k) is True for k in ['package_closed', 'logged_out']), 'COLD_CLEANUP_UNCONFIRMED'
                        if case == 'control-execnode':
                            assert r.get('execnode_warm') and cold.get('execnode_identity') == r['execnode_warm'], 'COLD_EXECNODE_IDENTITY_CHANGED'
                        if xml_export := expected.get('xml_export'):
                            assert cold.get('xml_export_audit') == {
                                **xml_export['actual_bytes'], 'destination': xml_export['destination'],
                                'cold_exports_executed': 0,
                            }, 'XML_EXPORT_COLD_BYTES_CHANGED'
                            r.update(cold_exports_executed=0, external_write_audit='PASS')
                        if spec.get('datamining'):
                            assert cold.get('datamining_readback') == 'PASS', 'DATAMINING_COLD_READ_MISSING'
                        if spec.get('condition_initial'):
                            verify_condition_cold_result(cold)
                        if spec.get('variable_audit') == 'variables-union-inputs':
                            self.phase('cold-inputs-audit', [build / 'resources/loginom/bin/node', spec['oracle'], 'cold', stage / 'variable-oracle.stdout', folder / 'cold/result.json'], folder, timeout=60)
                        if spec.get('loop_for'):
                            main = read(stage / 'loop-for-audit.json')
                            assert cold.get('supernode_variable_boundary') == main['variable_boundary'], 'COLD_LOOP_DEFINITION_IDENTITY'
                            observed = cold.get('loop_for')
                            assert observed and all(observed.get(k) == main['configuration'].get(k) for k in ['mode', 'count', 'iteration_identifiers']), 'COLD_LOOP_FOR_SETTINGS'
                            assert all(observed['variable'].get(k) == main['configuration']['variable'].get(k) for k in ['port_guid', 'definition_id', 'name', 'type']), 'COLD_LOOP_VARIABLE_IDENTITY'
                        if case == 'supernode-vars' and spec.get('supernode'):
                            assert cold.get('supernode_variable_boundary') == read(stage / 'supernode-audit.json')['variable_boundary'], 'COLD_SUPERNODE_DEFINITION_IDENTITY'
                        if external_contract is not None:
                            audit_script = REPO / 'scripts/node-acceptance/dw-firebird-audit.mjs'
                            node_bin = build / 'resources/loginom/bin/node'
                            isql_args = ['--isql-bin', audit_cfg['isql_bin']] if audit_cfg.get('isql_bin') else []
                            allow_empty_after = bool(external_contract.get('allow_empty_after') or audit_cfg.get('allow_empty_after'))
                            self.phase('dw-snapshot-after-cold', [
                                node_bin, audit_script, 'snapshot',
                                '--db-spec', audit_cfg['db_spec'],
                                '--sql-file', folder / 'dw-audit.sql',
                                '--output', folder / 'dw-after-cold.json',
                                *isql_args,
                                *(['--allow-empty'] if allow_empty_after else []),
                            ], folder, timeout=60, env=audit_env)
                            self.phase('dw-count-after-cold', [
                                node_bin, audit_script, 'snapshot',
                                '--db-spec', audit_cfg['db_spec'],
                                '--sql-file', folder / 'dw-count.sql',
                                '--output', folder / 'dw-count-after-cold.json',
                                *isql_args,
                            ], folder, timeout=60, env=audit_env)
                            after_cold_count = parse_write_count_snapshot(read(folder / 'dw-count-after-cold.json'))
                            final_audit_done = True
                            if read(folder / 'dw-after-cold.json') != after_snap or after_cold_count != after_count:
                                r['external_write_audit'] = 'FAIL'
                                r['cold_exports_executed'] = 1
                                raise RuntimeError('COLD_EXPORT_REEXECUTION_FORBIDDEN')
                            r['external_audit_source'] = 'automated'
                        r.update(cold='PASS', cleanup='both PASS')
                        if spec.get('fs_case'):
                            self.fs_files(spec, folder, login, build, 'fs-cold')
                    assert case != 'control-execnode' or r.get('cold') == 'PASS', 'EXECNODE_COLD_REQUIRED'
                    r['status'] = 'FAIL' if r.get('failure_class') else (D76_STATUS if r.get('csv') == D76_STATUS else 'PASS')
                except Exception as error:
                    if reset_ran and not final_audit_done and audit_cfg is not None:
                        post_db_clean = False
                        try:
                            isql_args = ['--isql-bin', audit_cfg['isql_bin']] if audit_cfg.get('isql_bin') else []
                            self.phase('dw-snapshot-post-failure', [
                                build / 'resources/loginom/bin/node',
                                REPO / 'scripts/node-acceptance/dw-firebird-audit.mjs',
                                'snapshot', '--db-spec', audit_cfg['db_spec'],
                                '--sql-file', folder / 'dw-audit.sql',
                                '--output', folder / 'dw-post-failure.json',
                                *isql_args,
                                '--allow-empty',
                            ], folder, timeout=60, env=audit_env)
                            post_snap = read(folder / 'dw-post-failure.json')
                            post_count = None
                            if (folder / 'dw-count.sql').is_file():
                                self.phase('dw-count-post-failure', [
                                    build / 'resources/loginom/bin/node',
                                    REPO / 'scripts/node-acceptance/dw-firebird-audit.mjs',
                                    'snapshot', '--db-spec', audit_cfg['db_spec'],
                                    '--sql-file', folder / 'dw-count.sql',
                                    '--output', folder / 'dw-count-post-failure.json',
                                    *isql_args,
                                ], folder, timeout=60, env=audit_env)
                                post_count = parse_write_count_snapshot(read(folder / 'dw-count-post-failure.json'))
                            post_db_clean = (
                                before_snap is not None
                                and post_snap == before_snap
                                and before_count is not None
                                and post_count is not None
                                and post_count == before_count
                            )
                        except Exception as snap_error:
                            r['post_failure_snapshot_error'] = redact_secrets(str(snap_error), self.external_secrets)
                        if not post_db_clean:
                            r['external_write_audit'] = 'FAIL'
                            r['post_failure_db_unconfirmed'] = True
                            batch_stop_reason = 'STOP_ON_EXTERNAL_DB_DEFECT'
                    if isinstance(error, TimeoutError) and not r.get('started') and self.report['phase'].startswith('gate:'):
                        r.update(status='NOT_RUN', reason='BATCH_BUDGET_EXHAUSTED')
                    else:
                        self.failure(r, error, folder)
                    if r.get('failure_class') in {
                        'COLD_EXPORT_REEXECUTION_FORBIDDEN', 'EXTERNAL_AFTER_MISMATCH',
                        'EXTERNAL_WRITE_COUNT_MISMATCH', 'EXTERNAL_WRITE_AMBIGUOUS_FAILURE',
                        'EXTERNAL_BEFORE_MISMATCH', 'SECRET_IN_RESULT',
                    }:
                        batch_stop_reason = 'STOP_ON_EXTERNAL_DB_DEFECT'
                finally:
                    if r.get('dataset'):
                        try: self.cleanup_d87(folder, login, build)
                        except Exception as error:
                            # Retain the original model failure if cleanup also fails.
                            r['dataset_cleanup_error'] = str(error)
                            if r.get('status') != 'FAIL': self.failure(r, error, folder)
                self.save()
        except Exception as error:
            for r in self.report['runs']:
                if r['status'] == 'PENDING': self.failure(r, error, self.out)
        finally:
            self.report.update(finished=time.time(), phase='complete')
            try:
                self.save()
            except RuntimeError as exc:
                if 'SECRET_IN_RESULT' not in str(exc):
                    raise
                secrets = getattr(self, 'external_secrets', ())
                self.report = redact_value(self.report, secrets)
                for row in self.report.get('runs', []):
                    if row.get('status') != 'PASS':
                        row.update(status='FAIL', failure_class='SECRET_IN_RESULT')
                self.report.update(finished=time.time(), phase='complete', secret_leak_redacted=True)
                rendered = redact_secrets(summary(self.report), secrets)
                write(self.out / 'results.json', self.report)
                (self.out / 'summary.md').write_text(rendered)


def active_worker_pid(out):
    metadata = out / 'worker.json'
    try:
        value = read(metadata) if metadata.is_file() else None
    except (OSError, ValueError):
        return None
    pid = value.get('pid') if isinstance(value, dict) else None
    if type(pid) is not int or pid <= 0: return None
    try: os.kill(pid, 0)
    except (ProcessLookupError, OverflowError): return None
    except PermissionError: pass  # The process is live even when we cannot signal it.
    return pid


def main():
    os.umask(0o077)
    args = arguments()
    if args.command == '_worker': return Runner(args.directory.resolve()).run()
    if args.command == 'wait':
        end = time.monotonic() + args.timeout
        while True:
            report = read(args.directory / 'results.json')
            if report.get('finished'):
                print(summary(report), end='')
                return 0 if all(r['status'] in ['PASS', D76_STATUS] or (r['status'] == 'NOT_RUN' and r.get('reason') == 'PREPARE_ONLY' and r.get('preparation_only') is True) for r in report['runs']) else 1
            if time.monotonic() >= end:
                ready = sum(r['status'] in ['PASS', D76_STATUS, 'FAIL', 'UNKNOWN', 'NOT_RUN'] for r in report['runs'])
                current = next((r['scenario'] for r in report['runs'] if r['status'] == 'PENDING'), report['phase'])
                print(f"{ready}/{len(report['runs'])} готово, идёт {current}")
                return 2
            time.sleep(min(1, max(0, end - time.monotonic())))
    head = git('rev-parse', '--verify', args.head + '^{commit}')
    names = scenario_names(args.scenarios, args.case_root)
    assert 'types300' not in names or args.cold, 'TYPES300_COLD_REQUIRED'
    if 'control-execnode' in names and not args.cold:
        raise ValueError('EXECNODE_COLD_REQUIRED: pass --cold')
    runs_warehouse = not args.prepare_only and any(name in DW_SCENARIOS for name in names)
    if runs_warehouse and not args.cold:
        raise ValueError('WAREHOUSE_COLD_REQUIRED: pass --cold')
    if not args.prepare_only and not args.cold and any(name in {'datamining-' + k for k in DATAMINING_INPUTS} for name in names):
        raise ValueError('DATAMINING_COLD_REQUIRED: pass --cold')
    pair = args.pair.expanduser().resolve()
    login = pair_login(read(pair / (args.role + '.json')), args.role + '.json', expected_url=args.expected_url)
    if runs_warehouse:
        require_dw_connection(login)
    for name in names:
        spec = scenario(name, args.case_root, cases=args.cases)
        assert args.prepare_only or not spec.get('reference_stage1') or args.cold, 'REFERENCE_COLD_REQUIRED'
        if spec.get('generated'): continue
        assert spec['prompt'].is_file(), 'Scenario prompt missing'
        assert args.case_root or spec.get('oracle', spec['source'] / 'oracle.py').is_file(), 'Scenario oracle missing'
        expected_for(spec, '/preflight/package.lgp')
        if spec.get('tree_stage1') and not args.prepare_only:
            if not args.cold:
                raise ValueError('STAGE1_TREE_COLD_REQUIRED: pass --cold')
            stage1_source_package(spec, pair)
    build = args.build.expanduser().resolve() if args.build else None
    if build:
        meta = read(build / 'cli-manifest.json')['metadata']
        assert meta['sourceCommit'] == head and meta['sourceDirty'] is False, 'Build SHA/cleanliness mismatch'
        if args.build_sha256:
            assert compute_build_sha256(build) == args.build_sha256, 'BUILD_SHA256_MISMATCH'
    # Chromium also puts its Unix singleton socket under TMPDIR. Keep the
    # default short enough even when the checkout is in a deep task directory.
    out = (args.out or Path.home() / '.cache/loginom-runs' / str(time.time_ns())).expanduser().resolve()
    if '.' in out.name:
        raise ValueError(f'Run directory basename must not contain a dot: {out.name}')
    if not args.case_root and any(name in D87 for name in names) and (out == REPO or REPO in out.parents):
        raise ValueError('D87 result directory and generated data must be outside Git checkout')
    try:
        out.mkdir(parents=True)
    except FileExistsError:
        if pid := active_worker_pid(out):
            raise ValueError(f'Worker PID {pid} is already running for {out}') from None
        raise
    temporary = out / 'tmp'
    temporary.mkdir()
    # Detached workers outlive the task that owns the inherited temp directory.
    # Set this before spawning so direct children (including oracles) inherit it.
    env = {k: v for k, v in os.environ.items() if not k.startswith('CODEX_') and k != DW_SECRET_ENV}
    env.update(TMPDIR=str(temporary), TMP=str(temporary), TEMP=str(temporary))
    request = vars(args) | {'pair': str(pair), 'build': str(build) if build else None, 'out': str(out),
                            'cases': str(args.cases.expanduser().resolve()) if args.cases else None,
                            'case_root': str(args.case_root.expanduser().resolve()) if args.case_root else None}
    write(out / 'request.json', request)
    write(out / 'results.json', {'head': head, 'tree': git('rev-parse', head + '^{tree}'), 'started': time.time(), 'phase': 'build', 'runs': [{'scenario': n, 'status': 'PENDING'} for n in names]})
    with (out / 'worker.log').open('wb') as log:
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '_worker', str(out)], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    write(out / 'worker.json', {'pid': child.pid})
    print(out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
