#!/usr/bin/env python3
"""Quiet, detached live acceptance runner. Python 3 standard library only."""
import argparse
from contextlib import contextmanager
import csv
from datetime import datetime, timezone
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
from tempfile import NamedTemporaryFile, mkdtemp
import time
from uuid import uuid4
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / 'docs/testing/loginom-ai-agent'
ACK_DIR_ENV = 'LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR'
MODEL_CLOSE_TIMEOUT = 60
SCENARIOS = {
    'C1': dict(model_timeout=2700),
    '5-REST': dict(model_timeout=2700),
}
D76_STATUS = 'PASS с ограничением платформы D76'
EVIDENCE_UNMOVED = 'EVIDENCE_UNMOVED'
PENDING_PORT_READBACK = 'pending native port readback'
FINAL_SAVED_PACKAGE_PORT_MATCH = 'FINAL_SAVED_PACKAGE_PORT_MATCH'
MAX_CASE_TURNS = 8
# Owner decisions 16.11 logreg-{partition,kfold}-csv-by-name: native warm/reopen order differs.
CSV_COLUMNS_BY_NAME_SCENARIOS = ('logreg-partition-sequential', 'logreg-partition-column', 'logreg-validation-kfold')
# LAB-1869: native Enrich autosync reorders RowID/Key on cold Execute.
COLD_COLUMNS_BY_NAME_SCENARIOS = ('enrich-data-left',)
D76_SCENARIOS = ('types300', 'date-time-formats', 'date-time-parts', 'date-time-parts-week', 'tree-to-table-typed')
MODEL = 'deepseek/deepseek-flash'
D87 = {
    'upload_only': dict(attachment='path', generator=['--min-bytes', '67108864'], heavy=False, upload_only=True),
    'E1': dict(attachment='path', generator=['--min-bytes', '1000000000'], heavy=False),
    'E2': dict(attachment='file', generator=['--min-bytes', '1000000000'], heavy=False),
    'E3': dict(attachment='path', generator=['--boundary', '32'], heavy=True),
    'X1': dict(attachment='path', generator=['--format', 'xlsx', '--rows', '500000'], heavy=True,
               pending='ожидает LAB-413: XLSX-переключение'),
}


def pair_login(config, source):
    directory = config.get('package_directory') or config.get('personal_folder')
    login = config.get('loginom', config)
    if not isinstance(directory, str) or not directory.startswith('/') or not isinstance(login, dict) or not login.get('username'):
        raise ValueError(f'{source}: expected loginom.username and package_directory or personal_folder; keys: ' + ', '.join(sorted(config)))
    return dict(login, package_directory=directory)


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


def saved_file_version(receipt):
    version = receipt.get('file_version') if isinstance(receipt, dict) else None
    if not isinstance(version, dict):
        return None
    mtime, size, digest = (version.get(key) for key in ('mtime', 'size', 'hash'))
    if (isinstance(mtime, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z', mtime)
            and type(size) is int and size > 0 and isinstance(digest, str) and re.fullmatch(r'[0-9a-f]{64}', digest)):
        return dict(mtime=mtime, size=size, hash=digest)


def case_port_expected(package, targets, expected, *, save_index=None):
    contract = dict(package_path=package, outputs=[target['output'] for target in targets],
                    case_port_node_ids=[target['node_id'] for target in targets])
    if save_index is not None:
        # Later turns may rename the output or remove unrelated graph nodes.
        outputs = [{key: value for key, value in output.items() if key != 'output_node_label'}
                   for output in contract['outputs']]
        return dict(contract, outputs=outputs, nodes=[], save_index=save_index)
    return dict(contract, **{key: expected[key] for key in ('nodes', 'n18_javascript_step') if key in expected})


def saved_port_settings_unchanged(node_ids, saves):
    targets = {node_id.strip('{}').lower() for node_id in node_ids}
    if not targets or len(saves) < 2:
        return False
    before = None
    for save in saves:
        nodes = {}
        snapshot = save.get('node_settings')
        if not isinstance(snapshot, list):
            return False
        for node in snapshot:
            if not isinstance(node, dict) or not isinstance(node.get('node_id'), str):
                return False
            node_id = node['node_id'].strip('{}').lower()
            if node_id not in targets:
                continue
            hashes = (node.get('component_sha256'), node.get('engine_sha256'))
            if node_id in nodes or not all(isinstance(digest, str) and re.fullmatch(r'[0-9a-f]{64}', digest)
                                           for digest in hashes):
                return False
            nodes[node_id] = hashes
        if nodes.keys() != targets or before is not None and nodes != before:
            return False
        before = nodes
    return True


@contextmanager
def cold_config(folder, login):
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=folder, prefix='cold-config-', suffix='.json') as config:
        json.dump(dict(loginom_url=login['url'], workflow_profile=dict(loginom_user=login['username'],
            password=login['password'], passwordless_login=login.get('passwordless_login', False))), config)
        config.flush()
        yield config.name


def daemon_pid():
    return json.loads(subprocess.check_output([os.environ.get('MULTICA_CLI_PATH', 'multica'), 'daemon', 'status', '--output', 'json']))['pid']


def stop_phase(child):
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


def scenario(name, case_root=None, *, cases=None):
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
            if src.resolve().parent != Path(cases).resolve():
                raise ValueError('Case must stay in its assigned directory')
            declaration = src / 'intervention.json'
            if declaration.is_file():
                raise ValueError(f'{declaration}: case requires an external intervention')

            # Optional case.json: `base` continues a sibling case in the same chat;
            # `input_files` limits attachments; `budget` is read only by bughunt-audit.py.
            extra = read(src / 'case.json') if (src / 'case.json').is_file() else {}
            if not isinstance(extra, dict) or set(extra) - {'base', 'input_files', 'budget', 'notes', 'manual_edit', 'output_mode', 'cold_port_windows'}:
                raise ValueError(f'{name}/case.json: allowed keys are base, input_files, budget, notes, cold_port_windows, manual_edit, output_mode')
            if 'manual_edit' in extra:
                validate_manual_edit(extra['manual_edit'], name)
            if 'output_mode' in extra and extra['output_mode'] != 'ports':
                raise ValueError(f'{name}/case.json: output_mode must be ports')
            cold_port_windows = extra.get('cold_port_windows', False)
            if type(cold_port_windows) is not bool:
                raise ValueError(f'{name}/case.json: cold_port_windows must be a boolean')
            base = extra.get('base')
            if base == name:
                raise ValueError(f'Case base cycle: {name} → {name}')
            if base is not None and (not isinstance(base, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9-]{0,79}', base) or not (Path(cases).resolve() / base / 'task.md').is_file()):
                raise ValueError(f'{name}/case.json: base must name another case in the same directory')
            files = extra.get('input_files')
            if files is not None and not (isinstance(files, list) and all(isinstance(f, str) and '/' not in f and (src / 'data' / f).is_file() for f in files)):
                raise ValueError(f'{name}/case.json: input_files must list files in data/')
            return dict(SCENARIOS.get(name, {}), source=src, prompt=src / 'task.md', data=src / 'data', base=base, external=True,
                        attach_all=True, manual_edit=extra.get('manual_edit'), output_mode=extra.get('output_mode'),
                        cold_port_windows=cold_port_windows,
                        **({'input_files': files} if files is not None else {}))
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
                expected_name='expected-demo.json' if name in ['s1', 's3', 's5'] else None,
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


def model_replies(events, session):
    replies = []
    for n, event in events:
        state = event.get('part', {}).get('state', {})
        if event.get('sessionID') not in (None, session) or event.get('type') != 'tool_use' or state.get('status') != 'completed':
            continue
        try: reply = json.JSONDecoder().raw_decode(state.get('output', ''))[0]
        except (ValueError, TypeError): continue
        if isinstance(reply, dict): replies.append((n, reply))
    return replies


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


def scenario_steps(name, case_root=None, *, cases=None):
    """Resolve private cases root-first, retaining the built-in Path-based pairs."""
    def resolve(step, spec, trail):
        if step in trail:
            raise ValueError('Case base cycle: ' + ' → '.join((*trail, step)))
        if len(trail) >= MAX_CASE_TURNS:
            raise ValueError(f'Case chain exceeds {MAX_CASE_TURNS} turns: {name}')
        base = spec.get('base')
        if base is None:
            return [(step, spec)]
        if isinstance(base, Path):
            return [(base, dict(source=base, prompt=base / 'task.md', data=base / 'data')), (step, spec)]
        return [*resolve(base, scenario(base, case_root, cases=cases), (*trail, step)), (step, spec)]

    steps = resolve(name, scenario(name, case_root, cases=cases), ())
    if steps[-1][1].get('manual_edit'):
        raise ValueError(f'{name}/case.json: manual_edit requires a following turn')
    return steps


def expected_for(case, package, cold=False):
    src = case['source']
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
    if case.get('attach_all') and 'graph' in expected:
        validate_graph_contract(expected['graph'])
        expected.setdefault('nodes', [])
        if 'columns' not in expected:
            expected.setdefault('outputs', [])
    if case.get('output_mode') == 'ports' and 'graph' not in expected:
        raise ValueError('CASE_PORT_GRAPH_REQUIRED')
    if 'outputs' not in expected:
        expected = dict(package_path=expected['package_path'], nodes=expected['nodes'],
                        outputs=[{k: v for k, v in expected.items() if k not in ['package_path', 'nodes', 'graph']}],
                        **({'graph': expected['graph']} if 'graph' in expected else {}))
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
    if receipt.get('status') != 'SUCCEEDED' or receipt.get('action_key') not in ['package.save_checkpoint', 'package.save_as']:
        return False
    output = receipt.get('output', {})
    if output.get('save_completed') is True:
        package_ref = output.get('package_ref')
        return package_ref is None or (isinstance(package_ref, dict) and package_ref.get('path') == package)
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
    start.add_argument('--pair', type=Path, default=os.environ.get('LOGINOM_PAIR') or None,
                       help='Directory with worker.json and reviewer.json (defaults to LOGINOM_PAIR)')
    start.add_argument('--build', type=Path)
    start.add_argument('--prepare-only', action='store_true', help='Prepare/verify the build without starting Loginom or the model')
    start.add_argument('--cases', type=Path, help='Private external task/expected/oracle/data case directory')
    start.add_argument('--cold', action='store_true')
    start.add_argument('--live-chain', action='store_true', help='Keep a CLI and browser open across --cases turns')
    start.add_argument('--viewport', choices=['1024x633', '1366x633', '1280x665', '1280x800', '1920x945'], default='1280x800')
    start.add_argument('--case-root', type=Path, help='Private external task.md/expected.json/case.json fixtures; oracle is never sent')
    start.add_argument('--host-load-max', type=float, default=10)
    start.add_argument('--spacing', type=float, default=60)
    start.add_argument('--out', type=Path)
    wait = commands.add_parser('wait')
    wait.add_argument('directory', type=Path)
    wait.add_argument('--timeout', type=float, required=True)
    worker = commands.add_parser('_worker', help=argparse.SUPPRESS)
    worker.add_argument('directory', type=Path)
    args = parser.parse_args(argv)
    if args.command == 'start' and args.pair is None:
        start.error('--pair or LOGINOM_PAIR is required')
    for key in ['host_load_max', 'spacing', 'timeout']:
        value = getattr(args, key, 0)
        if not math.isfinite(value) or value < 0:
            parser.error(key.replace('_', '-') + ' must be finite and nonnegative')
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
        if r.get('failure_category'):
            outcome += f" ({r['failure_category']})"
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
        if r.get('status') == EVIDENCE_UNMOVED:
            rows.append(f"\n{EVIDENCE_UNMOVED} {r['scenario']}: {r['live_evidence_error']}; журнал: {r['live_evidence']}")
        for turn in r.get('turns', ()):
            if turn.get('readback_reason') == FINAL_SAVED_PACKAGE_PORT_MATCH:
                rows.append(f"\n{turn['case']}: {FINAL_SAVED_PACKAGE_PORT_MATCH}")
    failed_edits = [(r['scenario'], turn['case'], edit)
                    for r in report['runs'] for turn in r.get('turns', [])
                    if (edit := turn.get('manual_edit')) and edit.get('failure_category')]
    if failed_edits:
        rows += ['\n### Сбои ручных правок', '', '| Сценарий | После хода | Правка | Итог | Класс | Код | Журнал |',
                 '|---|---|---|---|---|---|---|']
        for scenario, case, edit in failed_edits:
            values = [scenario, case, *[edit[key] for key in ('kind', 'status', 'failure_category', 'failure_class')],
                      edit.get('journal', edit['location'])]
            rows.append('| ' + ' | '.join(values) + ' |')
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


def model_finish_times(path, session=None, *, two_turn=False):
    """Poll new complete JSON lines for the CLI's final turn boundary."""
    offset = 0
    scale = 1 if two_turn else 1000
    while True:
        finished = None
        if path.is_file():
            with path.open('rb') as log:
                log.seek(offset)
                for line in log:
                    if not line.endswith(b'\n'):
                        break
                    offset += len(line)
                    try: event = json.loads(line)
                    except ValueError: continue
                    if not isinstance(event, dict):
                        continue
                    timestamp = None
                    if two_turn:
                        if event.get('event') == 'completed' and event.get('turn') == 2:
                            timestamp = event.get('at')
                    else:
                        session = session or event.get('sessionID')
                        status = event.get('status')
                        if (session and event.get('sessionID') == session and event.get('type') == 'session.status'
                                and isinstance(status, dict) and status.get('type') == 'idle'):
                            timestamp = event.get('timestamp')
                    if type(timestamp) in (int, float):
                        finished = timestamp / scale
                        break
        yield finished


def node_journal_refused(path):
    with path.open(encoding='utf-8', errors='replace') as lines:
        for line in lines:
            if 'node_phase_refused' not in line and ('"completed"' not in line or '"node.' not in line):
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get('phase') == 'node_phase_refused' or (
                    event.get('phase') == 'completed' and (event.get('action_key') or '').startswith('node.')
                    and (event.get('outcome') or {}).get('status') in ('FAILED', 'NOT_APPLIED', 'AMBIGUOUS')):
                return True
    return False


def validate_manual_edit(edit, case):
    fields = {
        'create': {'type'}, 'rename': {'node', 'label'}, 'move': {'node', 'position'},
        'remove_link': {'source', 'target', 'output', 'input'},
        'connect': {'source', 'target', 'output', 'input'},
        'filter_threshold': {'node', 'field', 'value'}, 'delete_node': {'node'},
    }

    def need(condition, message):
        if not condition:
            raise ValueError(f'{case}/case.json: manual_edit {message}')

    def text(value):
        return isinstance(value, str) and 0 < len(value) <= 200 and value == value.strip() and value.isprintable()

    def selector(value):
        return (isinstance(value, dict) and bool(value) and not set(value) - {'label', 'type'}
                and all(text(item) for item in value.values()))

    need(isinstance(edit, dict) and isinstance(edit.get('kind'), str) and edit['kind'] in fields, 'has an invalid kind')
    kind = edit['kind']
    required = fields[kind] | {'kind'}
    optional = {'position'} if kind == 'create' else set()
    need(required <= edit.keys() <= required | optional, f'has invalid fields for {kind}')
    for key in edit.keys() & {'type', 'label', 'field'}:
        need(text(edit[key]), f'{key} must be nonempty printable text')
    for key in edit.keys() & {'node', 'source', 'target'}:
        need(selector(edit[key]), f'{key} must have an exact label, a type, or both')
    for key in edit.keys() & {'input', 'output'}:
        need(type(edit[key]) is int and 0 <= edit[key] <= 99, f'{key} must be a zero-based port')
    if 'position' in edit:
        position = edit['position']
        need(isinstance(position, dict) and position.keys() == {'x', 'y'}
             and all(type(a) is int and 64 <= a <= 10000 for a in position.values()),
             'position must have integer x and y between 64 and 10000')
    if 'value' in edit:
        value = edit['value']
        need(type(value) in (int, float) and abs(value) <= (2**53 - 1) and math.isfinite(value),
             'value must be a finite numeric threshold')


def validate_graph_contract(graph):
    def nonempty(value):
        return isinstance(value, str) and bool(value.strip())

    if (not isinstance(graph, dict) or set(graph) - {'nodes', 'links', 'exact', 'retain'}
            or not isinstance(graph.get('nodes'), list) or not graph['nodes']
            or not isinstance(graph.get('links', []), list)
            or type(graph.get('exact', False)) is not bool):
        raise ValueError('CASE_GRAPH_INVALID: expected nodes and optional links')
    ids = set()
    for node in graph['nodes']:
        if (not isinstance(node, dict) or set(node) - {'id', 'type', 'label', 'label_contains'}
                or not all(nonempty(node.get(k)) for k in ('id', 'type')) or node['id'] in ids
                or ('label' in node and 'label_contains' in node)
                or any(not nonempty(node[k]) for k in ('label', 'label_contains') if k in node)):
            raise ValueError(f'CASE_GRAPH_INVALID_NODE: {node!r}')
        ids.add(node['id'])
    retain = graph.get('retain', [])
    if not isinstance(retain, list) or any(not nonempty(item) or item not in ids for item in retain) or len(set(retain)) != len(retain):
        raise ValueError('CASE_GRAPH_INVALID_RETAIN')
    links_seen = set()
    for link in graph.get('links', []):
        if (not isinstance(link, dict) or set(link) - {'source', 'target', 'output', 'input'}
                or not all(nonempty(link.get(k)) and link[k] in ids for k in ('source', 'target'))
                or any(type(link[k]) is not int or link[k] < 0 for k in ('output', 'input') if k in link)
                or graph.get('exact') and not {'output', 'input'} <= link.keys()):
            raise ValueError(f'CASE_GRAPH_INVALID_LINK: {link!r}')
        key = (link['source'], link.get('output'), link['target'], link.get('input'))
        if graph.get('exact') and key in links_seen:
            raise ValueError(f'CASE_GRAPH_INVALID_LINK: duplicate {link!r}')
        links_seen.add(key)


def native_case_graph(graph, location):
    return dict(location=location,
                nodes={n['ref']['node_id']: dict(type=n['type'], label=n.get('label') or '', **({'position': n['position']} if 'position' in n else {}))
                       for n in graph['nodes']},
                links=[*graph['links'], *graph.get('variable_links', []), *graph.get('foreign_links', [])])


def observed_case_graph(profile, since):
    """Read the latest complete graph already observed during this turn."""
    observations = []
    for path in sorted(profile.rglob('execution-events.jsonl')):
        for line, event in records(path):
            observed_at = event.get('recorded_at', '')
            if event.get('phase') == 'node_target_checkpoint':
                state = event['target_state']
                graph = state.get('final_graph') or state.get('last_graph') or {}
                if graph.get('complete') is True:
                    observations.append((observed_at, path, line, True, graph))
            elif observed_at >= since and event.get('phase') in {'observation_completed', 'node_observation_completed'}:
                outcome = event.get('outcome', {})
                graph = outcome.get('output', {})
                if (outcome.get('status') == 'SUCCEEDED' and graph.get('scan', {}).get('complete') is True
                        and graph.get('graph_identity', {}).get('status') == 'observed'
                        and not graph.get('observation_filter') and isinstance(graph.get('nodes'), list)
                        and len(graph['nodes']) < 200 and isinstance(graph.get('links'), list)):
                    observations.append((observed_at, path, line, False, graph))
    known_nodes = {}
    evidence = None
    for observed_at, path, line, native, graph in sorted(observations):
        if native:
            projected = native_case_graph(graph, f'{path.relative_to(profile)}:{line}')
            nodes, links = projected['nodes'], projected['links']
            known_nodes.update(nodes)
        else:
            captions = {n['node_label']: n['label_text'] for element in graph.get('ui', {}).get('elements', [])
                        if (n := element.get('graph_node') or {}).get('part') == 'label' and n.get('label_text')}
            labels = {}
            nodes = {}
            variable_ports = {}
            for node in graph['nodes']:
                if node_id := node.get('node_id'):
                    key = node['node_ref']['node_label']
                    labels[key] = node_id
                    known = known_nodes.get(node_id, {})
                    native_label = known.get('label', '')
                    caption = captions.get(key)
                    # SVG text can omit a space at a line break. Preserve the
                    # native caption when the control key and visible text agree.
                    if (native_label and re.sub(r'\s', '_', native_label) == key
                            and (not caption or re.sub(r'\s', '', caption) == re.sub(r'\s', '', native_label))):
                        caption = native_label
                    nodes[node_id] = dict(type=node.get('type') or known.get('type'), label=caption or key)
                    for direction in ('input', 'output'):
                        for port in node.get('variable_' + direction + 's', []):
                            variable_ports[node_id, direction, port['native_index']] = port['port']
            links = []
            prefix = graph['graph_identity']['native_prefix']
            for raw in graph['links']:
                match = re.fullmatch(r'([^|]+)\|Output_([^|]+?)-(\d+)\|([^|]+)\|Input_([^|]+?)-(\d+)',
                                     raw.removeprefix(prefix))
                if match and (source := labels.get(match[1])) and (target := labels.get(match[4])):
                    output, input_port = int(match[3]), int(match[6])
                    if match[2] == 'Var':
                        output = variable_ports.get((source, 'output', output))
                    if match[5] == 'Var':
                        input_port = variable_ports.get((target, 'input', input_port))
                    links.append(dict(source=source, output=output, target=target, input=input_port))
                else:
                    links.append(raw)
        if observed_at >= since:
            evidence = dict(location=f'{path.relative_to(profile)}:{line}', nodes=nodes, links=links)
    if evidence is None:
        raise AssertionError('CASE_GRAPH_EVIDENCE_MISSING: no complete graph observation during this turn')
    return evidence


def check_case_graph(expected, observed, baseline=None, *, defer_position=False):
    def match(want, have):
        return (have['type'] == want['type']
                and ('label' not in want or want['label'] == have['label'])
                and ('label_contains' not in want or want['label_contains'] in have['label']))

    bindings = {}
    location = observed['location']
    for want in expected['nodes']:
        candidates = [node_id for node_id, node in observed['nodes'].items() if match(want, node)]
        assert candidates, f'CASE_GRAPH_NODE_MISSING: {want!r} at {location}'
        assert len(candidates) == 1 and candidates[0] not in bindings.values(), f'CASE_GRAPH_NODE_AMBIGUOUS: {want!r} at {location}'
        node_id = candidates[0]
        bindings[want['id']] = node_id
        if want['id'] in expected.get('retain', []):
            assert baseline is not None, 'CASE_GRAPH_BASELINE_MISSING'
            prior = [key for key, node in baseline['nodes'].items() if match(want, node)]
            assert prior == [node_id], f'CASE_GRAPH_NODE_REPLACED: {want!r} at {location}'
            old, new = baseline['nodes'][node_id], observed['nodes'][node_id]
            moved = baseline.get('moved_node_id') == node_id
            if 'position' in new and 'position' in old or moved and not defer_position:
                assert old.get('position') == new.get('position'), f'CASE_GRAPH_POSITION_CHANGED: {want!r} at {location}'
    for link in expected.get('links', []):
        want = dict(link, source=bindings[link['source']], target=bindings[link['target']])
        assert any(isinstance(have, dict) and all(have.get(k) == value for k, value in want.items())
                   for have in observed['links']), f'CASE_GRAPH_LINK_MISSING: {link!r} at {location}'
    if expected.get('exact'):
        assert len(bindings) == len(observed['nodes']), f'CASE_GRAPH_UNEXPECTED_NODE: at {location}'
        assert len(expected.get('links', [])) == len(observed['links']), f'CASE_GRAPH_UNEXPECTED_LINK: at {location}'
    return bindings


def graph_only(spec, expected):
    return (spec.get('attach_all') and 'graph' in expected and not expected.get('outputs')
            and not any(expected.get(key) is not None for key in ('refusal', 'execution_error', 'rejection')))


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
        rejected = [(n, o) for n, o in replies if o.get('status') == 'FAILED' and o.get('cleanup_complete') is True
                    and 'LGD destination exists; reject policy preserved it' in (o.get('error') or {}).get('message', '')]
        assert rejected, 'LGD_DEFAULT_REJECT_MISSING'
        first = [(n, o, r) for n, o, r in final if r.get('destination_check', {}).get('existed') is False]
        replaced = [(n, o, r) for n, o, r in final if r.get('destination_check', {}).get('existed') is True
                    and r['destination_check'].get('decision') == 'replace' and r['destination_check'].get('overwrite') == 'replace']
        confirmed = [refusal for reject, refusal in rejected
                     if any(a < reject < b and ra.get('node') and ra['node'] == rb.get('node') == refusal.get('node')
                            and files(oa, destination)[0]['sha256'] != files(ob, destination)[0]['sha256']
                            for a, oa, ra in first for b, ob, rb in replaced)]
        assert confirmed, 'LGD_REPLACE_CHAIN_MISSING'
        return {op: refusal['node'] for refusal in confirmed if isinstance(op := refusal.get('operation_id'), str) and op}
    elif case == 'variable':
        first = [(n, o, r) for n, o, r in successful if r.get('destination') == initial_destination and files(o, initial_destination)]
        binding = {'destination': {'variable': 'LgdPath'}}
        assert any(a < b and ra.get('node') == rb.get('node') and ra.get('bindings') == rb.get('bindings') == binding
                   and ra.get('destination_check', {}).get('existed') is False and rb.get('destination_check', {}).get('existed') is False
                   for a, _, ra in first for b, _, rb in final), 'LGD_VARIABLE_REEVALUATION_MISSING'
    else:
        raise AssertionError('LGD_EXPORT_CASE_UNKNOWN')
    return {}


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


def check_tree(port, expected):
    tree = port.get('tree', {})
    assert port.get('port_kind') == 'tree' and port.get('sample_complete') is True and tree.get('complete') is True, 'TREE_INCOMPLETE'
    schema, instances = tree.get('schema', []), tree.get('instances', [])
    assert len(instances) == tree.get('node_count') and len(instances) <= 256 and tree.get('max_depth', 17) <= 16, 'TREE_LIMITS'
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


def receipt_start_mtime(profile):
    runtime = profile / 'loginom/runtime'
    # File creation and receipts must use the same filesystem's clock, even
    # when the shared CLI profile and the run's ACK directory are on separate mounts.
    for directory in (runtime / 'generations', runtime, profile):
        if directory.is_dir():
            break
    with NamedTemporaryFile(dir=directory, prefix='.receipt-start-') as marker:
        return os.fstat(marker.fileno()).st_mtime_ns


def current_runtime_paths(profile, name, session, started_ns):
    generations = profile / 'loginom/runtime/generations'
    if generations.is_dir():
        # Loginom Host stores the SHA-256 of the chat ID in managed paths.
        chat = hashlib.sha256(session.encode()).hexdigest()
        paths = (*generations.glob(f'*/chats/{chat}/attempts/*/{name}'),
                 *generations.glob(f'*/chats/{chat}/{name}'))
    else:
        paths = profile.rglob(name)
    return [path for path in paths if path.stat().st_mtime_ns >= started_ns]


def check_export_conflicts(profile, session, started_ns, model_started_at, expected_operations, *, lgd_destination=None):
    journals = current_runtime_paths(profile, 'execution-events.jsonl', session, started_ns)
    # A live chain can append to a journal that also holds earlier turns.
    conflicts = set()
    for journal in journals:
        requests, native_destinations = {}, {}
        for _, event in records(journal):
            if event.get('recorded_at', '') < model_started_at:
                continue
            operation, phase = event.get('operation_id'), event.get('phase')
            if operation in expected_operations:
                if phase == 'node_apply_prepared':
                    requests[operation] = event['request']
                elif phase == 'lgd_export_native_read':
                    configuration = event['configuration']
                    # The first native read can precede a change to the path.
                    native_destinations[operation] = (
                        configuration['values']['destination']['value'] if configuration.get('verified') is True else None)
            receipt = event.get('receipt') or {}
            if phase != 'node_phase_refused' or receipt.get('verification') != 'text_export_conflict_rejected':
                continue
            conflicts.add(operation)
            if lgd_destination is not None and operation in expected_operations:
                request = requests.get(operation, {})
                target = request.get('target', {})
                settings = request.get('parameters', {}).get('lgd_export', {})
                assert (target.get('kind') == 'existing' and target.get('type') == 'exports.lgd'
                        and target.get('ref') == receipt.get('before_node') == expected_operations[operation]
                        and settings.get('destination', lgd_destination) == lgd_destination
                        and native_destinations.get(operation) == lgd_destination), 'TEXT_EXPORT_CONFLICT_REJECTED'
    assert len(conflicts) <= 1 and conflicts.issubset(expected_operations), 'TEXT_EXPORT_CONFLICT_REJECTED'
    assert lgd_destination is None or conflicts, 'LGD_REJECT_PROOF_MISSING'


def close_record(path):
    try:
        value = read(path)
    except InterruptedError:
        raise
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def invocation_close_acks(directory):
    attempts = {path.stem.removeprefix('runtime-attempt-') for path in directory.glob('runtime-attempt-*.expected')}
    acks = [close_record(path) for path in directory.glob('runtime-close-*.json')]
    if len(acks) != len(attempts) or not all(
            type(ack.get('closed_ack')) is bool and isinstance(ack.get('attempt_id'), str) for ack in acks):
        return []
    return acks if {ack['attempt_id'] for ack in acks} == attempts else []


def acknowledged_cleanups(paths, acks):
    sessions = {ack['session_id'] for ack in acks if isinstance(ack.get('session_id'), str) and ack['session_id']}
    if not sessions:
        return []
    return [receipt for receipt in map(close_record, paths)
            if isinstance(receipt.get('session_id'), str) and receipt['session_id'] in sessions]


def cleanup_confirmed(receipts, package):
    return bool(receipts) and all(receipt.get('status') == 'SUCCEEDED'
        and receipt.get('package_closed') is True and receipt.get('logged_out') is True
        and receipt.get('package_path') == package
        and not receipt.get('unsaved_changes_discarded') for receipt in receipts)


class PackageCloseUnconfirmed(AssertionError):
    pass


class CasePortReadbackMismatch(AssertionError):
    pass


def require_cli_close(cleanups, acks, package):
    if not acks:
        raise PackageCloseUnconfirmed('RUNTIME_CLOSE_ACK_MISSING')
    if not cleanup_confirmed(cleanups, package):
        raise PackageCloseUnconfirmed('MANUAL_EDIT_CLI_PACKAGE_CLOSE_UNCONFIRMED')
    if len(acks) < len(cleanups) or not all(a.get('closed_ack') is True for a in acks):
        raise PackageCloseUnconfirmed('MANUAL_EDIT_CLI_CLOSE_ACK_MISSING')


def check_case_excel_artifact(replies, profile, folder, artifact, output, started_ns):
    destination = artifact['destination']
    assert any(reply.get('status') == 'SUCCEEDED'
               and any(file.get('destination') == destination and file.get('bytes', 0) > 0
                       for file in reply.get('output', {}).get('file_artifacts', []))
               for _, reply in replies), 'CASE_EXCEL_ARTIFACT_MISSING'
    actual = folder / Path(destination).name
    shutil.copyfile(downloaded_csv(profile, destination, started_ns), actual)
    oracle = runpy.run_path(str(REPO / 'docs/node-development/nodes/exports-excel/acceptance/oracle.py'))
    columns = output['columns']
    default_order = 'exact' if artifact['header'] == 'none' else output.get('column_order', 'any')
    oracle['verify'](actual, dict(artifact, filename=actual.name, output_port=None, ordered=output['ordered'],
        column_order=artifact.get('column_order', default_order),
        columns=columns, rows=[[row[col['name']] for col in columns] for row in output['rows']], row_count=len(output['rows'])))


def downloaded_csv(profile, destination, started_ns, replies=()):
    name = Path(destination).name
    files = [p for p in profile.rglob(name) if p.is_file() and p.stat().st_mtime_ns >= started_ns
             and 'artifacts/input/' not in p.relative_to(profile).as_posix()]
    if files or not replies:
        assert len(files) == 1, 'DOWNLOAD_MISSING_OR_AMBIGUOUS'
        return files[0]

    # A native export can keep its original name in the retained output slot
    # even when the separately delivered copy has a different name.
    receipts = {(f.get('artifact_id'), f.get('bytes'), f.get('sha256'))
                for _, reply in replies if reply.get('status') == 'SUCCEEDED' and reply.get('cleanup_complete') is True
                for f in reply.get('output', {}).get('file_artifacts', []) if f.get('destination') == destination}
    assert len(receipts) == 1, 'DOWNLOAD_MISSING_OR_AMBIGUOUS'
    artifact_id, size, digest = receipts.pop()
    assert isinstance(artifact_id, str) and re.fullmatch(r'[\w-]+', artifact_id), 'DOWNLOAD_MISSING_OR_AMBIGUOUS'
    files = [p / name for p in profile.glob(f'**/artifacts/input/output-{artifact_id}')
             if (p / name).is_file() and (p / name).stat().st_mtime_ns >= started_ns]
    assert len(files) == 1 and files[0].resolve().is_relative_to(profile.resolve()), 'DOWNLOAD_MISSING_OR_AMBIGUOUS'
    assert files[0].stat().st_size == size and hashlib.sha256(files[0].read_bytes()).hexdigest() == digest, 'DOWNLOAD_RECEIPT_MISMATCH'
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
    def __init__(self, directory, *, auth_source=None):
        self.out = directory
        self.report = read(directory / 'results.json')
        self.options = read(directory / 'request.json')
        self.deadline = self.report['started'] + 85 * 60
        self.last_model_start = 0
        self.current = None
        self.closing_live = self.cancel_requested = False
        self.auth_source = auth_source
        self.env = {k: v for k, v in os.environ.items() if k != 'RUN_CHECK_AUTH' and not k.startswith(('MULTICA_', 'CODEX_'))}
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
            except InterruptedError: raise  # SIGTERM must reach the live-chain handler.
            except (OSError, ValueError): pass  # A child may exit between /proc reads.
        return totals

    def save(self):
        write(self.out / 'results.json', self.report)
        (self.out / 'summary.md').write_text(summary(self.report))

    def failure(self, result, error, folder, *, manual_edit=None):
        detail = str(error)
        phase = 'manual-edit' if manual_edit is not None else self.report['phase']
        result.update(status='UNKNOWN' if isinstance(error, TimeoutError) else 'FAIL',
                      failure_class=detail.split(':')[0] or type(error).__name__, detail=detail,
                      failure_load=list(os.getloadavg()), failed_phase=phase, failed_at=time.time())
        if isinstance(error, PackageCloseUnconfirmed):
            result['failure_category'] = 'product'
        elif manual_edit is not None:
            result['failure_category'] = 'runner/setup'
        journal = folder / (result['scenario'] + '-checks.jsonl')
        result['location'] = str(journal) + ':1'
        if manual_edit is not None:
            manual_edit.update({key: result[key] for key in ('status', 'failure_category', 'failure_class', 'detail', 'location')})
            if not Path(manual_edit['journal']).is_file():
                manual_edit.pop('journal')
        journal.write_text(json.dumps(result, ensure_ascii=False) + '\n')

    @contextmanager
    def timed_phase(self, name, folder, spacing=True):
        timing = dict(name=name, scenario=self.current['scenario'] if self.current else None,
                      case_folder=str(folder), queued=time.time(), started=None)
        self.report.setdefault('phase_timings', []).append(timing)
        self.report['phase'] = 'gate:' + name
        self.report['phase_folder'] = str(folder)
        self.save()
        child = None
        try:
            model_phase = name in ('model', 'model-missing', 'model-sidecar', 'model-new-month')
            spacing = self.options['spacing'] if model_phase else 0
            while True:
                if time.time() >= self.deadline: raise TimeoutError('load/spacing budget')
                if load_ready(os.getloadavg(), self.options['host_load_max']) and time.time() - self.last_model_start >= spacing: break
                time.sleep(1)
            timing['started'] = time.time()
            timing['load1'] = os.getloadavg()[0]
            if model_phase: self.last_model_start = timing['started']
            self.report['phase'] = name
            if self.current is not None:
                self.current.setdefault('started', timing['started'])
                self.current.setdefault('start_load', list(os.getloadavg()))
            self.save()
            yield
        finally:
            timing['finished'] = time.time()
            timing['queue_seconds'] = (timing['started'] if timing['started'] is not None else timing['finished']) - timing['queued']
            timing['duration_seconds'] = timing['finished'] - timing['started'] if timing['started'] is not None else 0
            self.save()

    def phase(self, name, command, folder, timeout=1800, stdin=None, env=None, cwd=None, check_exit=True,
              on_start=None, model_finishes=None):
        child = None
        try:
            with self.timed_phase(name, folder), (folder / (name + '.stdout')).open('wb') as stdout, \
                    (folder / (name + '.stderr')).open('wb') as stderr, (folder / 'loads.jsonl').open('a') as loads:
                if on_start is not None:
                    on_start()
                launched = time.time()
                child = subprocess.Popen(list(map(str, command)), cwd=cwd or folder, env=env or self.env, stdin=subprocess.PIPE if stdin else subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
                self.report['child_pid'] = child.pid
                self.save()
                if stdin:
                    try:
                        with child.stdin:
                            child.stdin.write(stdin.encode())
                    except BrokenPipeError:
                        pass  # Read the command exit status and masked stderr below.
                end = min(self.deadline, (launched if model_finishes is not None else time.time()) + timeout)
                closing = False
                while True:
                    exited = child.poll() is not None
                    if exited and model_finishes is None:
                        break
                    if not exited:
                        loads.write(json.dumps({'at': time.time(), 'phase': name, 'load': os.getloadavg(), 'rss_bytes': self.memory(child.pid)}) + '\n')
                        loads.flush()
                    # A deadline observed here must include evidence already written to the journal.
                    now = time.time()
                    finished = next(model_finishes) if model_finishes is not None and not closing else None
                    if finished is not None and int(launched * 1000) / 1000 <= finished <= end:
                        end = min(self.deadline, finished + MODEL_CLOSE_TIMEOUT)
                        closing = True
                    if now >= end:
                        # Polling can resume after the close deadline even if the CLI has exited.
                        if closing and child.poll() is not None:
                            break
                        # The CLI owns runtime close/ACK. Let it close children
                        # before interrupting the whole process group.
                        if not exited:
                            stop_phase(child)
                        raise TimeoutError(name + (' close deadline' if closing else ' deadline'))
                    if exited:
                        break
                    try: child.wait(timeout=min(1, end - now))
                    except subprocess.TimeoutExpired: pass
                if check_exit:
                    assert child.returncode == 0, f'{name} exit={child.returncode}: {folder / (name + ".stderr")}:1'
                return child.returncode
        except (InterruptedError, SystemExit):
            if child is not None and child.poll() is None:
                stop_phase(child)
            raise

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
                bun = shutil.which('bun')
                assert bun, 'Bun is required on PATH'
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
                build_args = ['--baseline'] if sys.platform == 'linux' and os.uname().machine == 'x86_64' else []
                env.pop('LOGINOM_CLI_BASELINE_CHILD', None)
                self.phase('build', ['nice', '-n', '19', bun, '--no-install', 'run', 'script/build-cli.ts',
                                     build, '--no-archive', *build_args], cache, env=env, cwd=source / 'packages/loginom-host')
            meta = read(build / 'cli-manifest.json')['metadata']
        assert meta['sourceCommit'] == self.report['head'] and meta['sourceDirty'] is False, 'Build SHA/cleanliness mismatch'
        assert (build / 'resources/loginom/help/help-manifest.json').is_file(), 'Build has no shipped Loginom Help'
        self.report.update(build=str(build), metadata=meta)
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

    def model(self, case, folder, profile, workspace, package, login, build, session=None, baseline=None, live=None):
        spec = (self.prepared_case if isinstance(case, str) and case in D87 and not getattr(self, 'options', {}).get('case_root') else
                dict(source=case, prompt=case / 'task.md', data=case / 'data')
                if isinstance(case, Path) else scenario(case, getattr(self, 'options', {}).get('case_root'),
                    cases=getattr(self, 'options', {}).get('cases')))
        src = spec['source']
        prompt = spec['prompt'].read_text().replace('{{PACKAGE_PATH}}', package)
        export_prefix = f'{self.out.name}-{folder.parent.name}-{uuid4().hex}-'
        if spec.get('attach_all') and folder.name != folder.parent.name:
            export_prefix += folder.name + '-'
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
            lgd_destination = login['package_directory'].rstrip('/') + '/' + export_prefix + 'roundtrip.lgd'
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
        expected = bind_source_dir(expected_for(spec, package), source_dir)
        if case in ('tree-repeat', 'tree-no-repeat'):
            expected['tree_outputs'] = [expected['proposed_tree_output']]
        if spec.get('excel_auto'):
            self.phase('fixture-oracle', [sys.executable, '-B', spec['oracle'], '--check'], folder, timeout=60)
        if spec.get('lgd_empty_variant') or spec.get('lgd_export_compression'):
            for fmt in expected['lgd']['formats']:
                fmt['destination'] = login['package_directory'].rstrip('/') + '/' + export_prefix + fmt['name'] + '.lgd'
                prompt = prompt.replace('{{EXPORT_DIRECTORY}}/' + fmt['name'] + '.lgd', fmt['destination'])
        if spec.get('tree_conversion'):
            labels = [n['label'] for n in expected['nodes'] if n.get('label')]
            prompt += '\nНазови узел дерева «' + labels[0] + '», узел JSON «' + labels[1] + '».'
        rejection = expected.get('rejection')
        refusal = expected.get('refusal')
        execution_error = expected.get('execution_error')
        only_graph = graph_only(spec, expected)
        port_output = spec.get('output_mode') == 'ports' and bool(expected['outputs'])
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
        filenames = re.findall(r'[\w-]+\.(?:csv|xlsx|txt)', prompt)
        exports = [] if port_output else ([Path(output['export_destination']).name for output in expected['outputs']]
                   if spec.get('external') else
                   list(dict.fromkeys(name for name in filenames if not (spec['data'] / name).exists()
                                        and name != (spec.get('local_file').name if spec.get('local_file') else None))))
        if spec.get('text_update'): exports = ['text-update-1.csv', 'text-update-2.csv']
        if spec.get('text_mask'): exports = ['text-mask-initial.csv', 'text-mask-final.csv']
        if spec.get('excel_mode'): exports = [b['filename'] for b in expected['excel_books']]
        if spec.get('text_file_variable'): exports = [Path(o['export_destination']).name for o in expected['outputs']]
        if (artifact := expected.get('excel_artifact')):
            assert port_output, 'CASE_EXCEL_PORT_OUTPUT_REQUIRED'
            filename = artifact['filename']
            assert re.fullmatch(r'[\w-]+\.xlsx', filename) and filename in prompt, 'CASE_EXCEL_FILENAME_INVALID'
            destination = package.removesuffix('.lgp') + '-' + filename
            prompt = prompt.replace(filename, destination)
            artifact['destination'] = destination
        if spec.get('external'):
            assert all(re.fullmatch(r'[\w-]+\.csv', name) for name in exports), 'Invalid CSV export filename'
            if exports and not any(name in prompt for name in exports):
                prompt += '\nВыгрузи и скачай итоговые таблицы в файлы ' + ', '.join(exports) + '.'
        if only_graph or spec.get('variable_only') or spec.get('tree_only') or spec.get('text_folder_masks') or spec.get('upload_only') or rejection or refusal or execution_error or lgd_corrupt: exports = []
        if not exports and not port_output and not only_graph and not spec.get('variable_only') and not spec.get('tree_only') and not spec.get('text_folder_masks') and not spec.get('upload_only') and not rejection and not refusal and not execution_error and not lgd_corrupt:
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
        destinations = [login['package_directory'].rstrip('/') + '/' + export_prefix + name for name in exports]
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
            assert prompt.count('{{EXPORTS_DIR}}') == 1 and prompt.count('`report-`') == 1, 'TEXT_FILE_VARIABLE_TASK_PLACEHOLDERS'
            prompt = prompt.replace('{{EXPORTS_DIR}}', login['package_directory'].rstrip('/')).replace('`report-`', '`' + export_prefix + 'report-`')
        if spec.get('text_mask'):
            prompt += '\nВыгрузи и скачай первоначальную таблицу в ' + destinations[0] + '. Новая выгрузка придёт следующим сообщением.'
        if not spec.get('upload_only'):
            if spec.get('logreg_normalization'):
                prompt += '\n' + logreg_normalization_exports(destinations)
            prompt += f'\nСохрани пакет как {package}.'
            if not only_graph and not port_output and not spec.get('variable_only') and not spec.get('tree_only') and not spec.get('text_folder_masks') and not spec.get('text_export_cases') and not spec.get('text_file_variable') and not rejection and not refusal and not execution_error and not lgd_corrupt: prompt += ' Выгрузи и скачай полную итоговую книгу XLSX.' if spec.get('xlsx') else ' Доставь все итоговые книги Excel.' if spec.get('excel_mode') else ' Выгрузи и скачай полный итоговый CSV.'
        for index, output in enumerate(expected['outputs'] if not port_output else []):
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
        write(folder / 'expected.json', expected)
        model_id = self.env.get('RUN_CHECK_MODEL') or MODEL
        variant = self.env.get('RUN_CHECK_VARIANT')
        command = [build / 'bin/loginom-ai-agent-cli', 'run', '--headless', '--format', 'json', '--dir', workspace, '--model', model_id, '--dangerously-skip-permissions']
        if variant: command += ['--variant', variant]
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
        attachments = []
        for file in files:
            if not file.is_file(): continue
            target = workspace / file.name
            if target.exists():
                if not spec.get('attach_all'):
                    continue
                # Preserve paths admitted by earlier turns when filenames recur.
                target = workspace / '.turn-inputs' / folder.name / file.name
                target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, target)
            if spec.get('lgd') and target.suffix.lower() == '.lgd':
                # Native binary input uses the existing local-path admission flow.
                prompt += f'\nИсходный файл LGD: {target}.'
            else:
                command += ['--file', target]
                attachments.append(target)
        (folder / 'task.md').write_text(prompt)
        env = dict(self.env, LOGINOM_AI_AGENT_CLI_PROFILE=str(profile), LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG='1', LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE='1', LOGINOM_AI_AGENT_PURE='1')
        graph_start = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        cleanup_name = 'package-cleanup.json' if spec.get('two_turn') else 'saved-package-cleanup.json'

        def cli_phase(name, args, **options):
            # Each process owns its ACK directory, even when it reuses a chat and profile.
            ack_dir = Path(mkdtemp(prefix=name + '-close-', dir=folder.resolve()))
            cleanup_started_ns = None

            def mark_start():
                nonlocal cleanup_started_ns
                cleanup_started_ns = receipt_start_mtime(profile)

            two_turn = bool(spec.get('two_turn'))
            finish_log = folder / ('turns.jsonl' if two_turn else name + '.stdout')
            status = self.phase(name, args, folder, env=dict(env, **{ACK_DIR_ENV: str(ack_dir)}),
                                cwd=workspace, on_start=mark_start,
                                model_finishes=model_finish_times(finish_log, session, two_turn=two_turn), **options)
            return status, (cleanup_started_ns, ack_dir)

        def current_close_evidence(invocation):
            cleanup_started_ns, ack_dir = invocation
            acks = invocation_close_acks(ack_dir)
            paths = current_runtime_paths(profile, cleanup_name, session, cleanup_started_ns)
            return acknowledged_cleanups(paths, acks), acks

        def check_cli_close(invocation, package, *, cleanup_error='MAIN_CLEANUP_UNCONFIRMED', known_ack=False):
            cleanups, acks = current_close_evidence(invocation)
            assert acks, 'RUNTIME_CLOSE_ACK_MISSING'
            assert cleanup_confirmed(cleanups, package), cleanup_error
            assert len(acks) >= len(cleanups) and all(a.get('closed_ack') is True or known_ack
                and a.get('closed_ack') is False and a.get('request_error') == 'LOGINOM_RUNTIME_TIMEOUT'
                and a.get('exit_code') == 0 and a.get('exit_signal') is None for a in acks), 'RUNTIME_CLOSE_ACK_MISSING'
            return cleanups

        exit_status = 0
        if live:
            self.current['cleanup'] = 'pending live shutdown'
            timeout = spec.get('model_timeout', 1800)
            with self.timed_phase('model', folder, spacing=live.child is None):
                started_ns = receipt_start_mtime(profile)
                deadline = time.monotonic() + max(0, min(timeout, self.deadline - time.time()))
                session = live.turn(folder, command[0], env, session, prompt, attachments, deadline)
        elif spec.get('two_turn'):
            assert not variant, 'TWO_TURN_VARIANT_UNSUPPORTED'
            assert session is None, 'TWO_TURN_REQUIRES_FRESH_CHAT'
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
            config['model'] = model_id
            write(config_path, config)
            (profile / 'state').mkdir(exist_ok=True)
            write(profile / 'state/model.json', dict(recent=[], favorite=[], variant={}))
            write(folder / 'two-turn.json', dict(executable=str(command[0]), workspace=str(workspace),
                  profile=str(profile), folder=str(folder), package=package, kind=spec['two_turn'],
                  prompts=[first, second], model=model_id, daemon_pid=daemon_pid()))
            _, invocation = cli_phase('model', [sys.executable, '-B', REPO / 'scripts/node-acceptance/run-check-two-turn.py',
                                               folder / 'two-turn.json'])
        else:
            exit_status, invocation = cli_phase('model', command + ['--', prompt],
                                                timeout=spec.get('model_timeout', 1800),
                                                **({'check_exit': False} if port_output else {}))
        if not live:
            started_ns, _ = invocation
        if getattr(self, 'auth_source', None):
            try:
                (profile / 'data/auth.json').unlink(missing_ok=True)
            except OSError as error:
                self.current['oauth_cleanup_error'] = str(error)
                raise
        events = list(records(folder / 'model.stdout'))
        if exit_status:
            cli_error = next((line for line, event in reversed(events)
                              if event.get('type') == 'error' and (event.get('error') or {}).get('name') == 'CLI_TOOL_FAILED'), None)
            assert port_output and exit_status == 1 and cli_error is not None, f'model exit={exit_status}: {folder / "model.stderr"}:1'
        observed_session = next((e['sessionID'] for _, e in events if e.get('sessionID')), None)
        assert observed_session, 'MODEL_SESSION_MISSING'
        assert not (spec.get('attach_all') and session and observed_session != session), 'CASE_SESSION_CHANGED'
        session = observed_session
        events = [(line, event) for line, event in events if event.get('sessionID') in (None, session)]

        if live:
            terminal = next(((line, event['error']['name']) for line, event in reversed(events)
                             if event.get('source') == 'standalone_tool_outcome'), None)
            if terminal:
                line, code = terminal
                location = f'{folder / "model.stdout"}:{line}'
                if not (port_output and code == 'CLI_TOOL_FAILED' and live.turn_saved):
                    raise RuntimeError(f'{code}: {location}')
                self.current['cli_exit'] = dict(code=code, location=location)
                self.close_live(live)
        if exit_status:
            self.current['cli_exit'] = dict(code='CLI_TOOL_FAILED', location=f'{folder / "model.stdout"}:{cli_error}')
            # A nonzero CLI exit remains a failed turn. Later checks may prove
            # the requested work and its saved, closed package are usable.
            cleanups, acks = current_close_evidence(invocation)
            require_cli_close(cleanups, acks, package)
        replies = model_replies(events, session)
        if spec.get('attach_all') and 'graph' in expected:
            self.current['graph'] = 'FAIL'
            observed = observed_case_graph(profile, graph_start)
            write(folder / 'graph-observed.json', observed)
            browser_followup = spec.get('manual_edit') or (
                port_output and self.options.get('cold') and case == self.current['scenario'])
            check_case_graph(expected['graph'], observed, baseline, defer_position=bool(browser_followup))
            self.current['graph'] = 'PASS'
        if spec.get('two_turn'):
            self.current['execution_id'] = check_read_turns(profile, folder, spec['two_turn'])
            self.current['two-turn'] = 'PASS'
        if spec.get('fs_case') == 'paths':
            assert any(save_confirmed(spec, reply, package) for _, reply in replies), 'FS_PATH_INITIAL_SAVE_MISSING'
            check_cli_close(invocation, package, cleanup_error='FS_PATH_INITIAL_CLEANUP_MISSING')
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
                _, continuation_run = cli_phase('model-' + suffix, command + ['--session', session, '--', continuation])
                extra = list(records(folder / ('model-' + suffix + '.stdout')))
                assert any(save_confirmed(spec, reply, package) for _, reply in model_replies(extra, session)), 'FS_PATH_CONTINUATION_SAVE_MISSING'
                check_cli_close(continuation_run, package)
                offset = events[-1][0] + 1
                events += [(n + offset, event) for n, event in extra]
            replies = model_replies(events, session)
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
            check_cli_close(invocation, package, cleanup_error='TEXT_MASK_INITIAL_CLEANUP_MISSING')
            initial_csv = downloaded_csv(profile, destinations[0], started_ns)
            check_csv(initial_csv, bind_source_dir(read(src / spec['lgd_initial']), source_dir)['outputs'][0], null_marker=None,
                      export_events=events, destination=destinations[0])
            books = self.text_mask_inputs(spec, folder, login, build, late=True)
            self.current['new_month'] = 'DELIVERED'
            continuation = (REPO / 'scripts/node-acceptance/scenarios/text-mask/task-new-month.md').read_text()
            continuation = continuation.replace('{{PACKAGE_PATH}}', package).replace('{{SOURCE_PATH}}', books[0]['destination']).replace('{{CSV_PATH}}', destinations[1])
            (folder / 'task-new-month.md').write_text(continuation)
            _, continuation_run = cli_phase('model-new-month', command + ['--session', session, '--', continuation])
            extra = list(records(folder / 'model-new-month.stdout'))
            assert any(save_confirmed(spec, reply, package) for _, reply in model_replies(extra, session)), 'TEXT_MASK_FINAL_SAVE_MISSING'
            check_cli_close(continuation_run, package)
            offset = events[-1][0] + 1
            events += [(n + offset, event) for n, event in extra]
            replies = model_replies(events, session)
        expected_conflicts = {}
        if spec.get('lgd_case'):
            for n, event in events:
                state = event.get('part', {}).get('state', {})
                if event.get('type') != 'tool_use' or state.get('status') != 'error': continue
                try: value = json.JSONDecoder().raw_decode(state.get('error', ''))[0]
                except (ValueError, TypeError): continue
                if isinstance(value, dict): replies.append((n, value))
            replies.sort(key=lambda item: item[0])
            expected_conflicts = check_lgd_export_case(replies, spec['lgd_case'], lgd_destination, lgd_initial_destination)
        check_export_conflicts(profile, session, started_ns, graph_start, expected_conflicts,
                               lgd_destination=lgd_destination if spec.get('lgd_case') == 'overwrite' else None)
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
        if spec.get('condition_initial'):
            evidence = [event for log in profile.rglob('execution-events.jsonl') for _, event in records(log)]
            evidence.sort(key=lambda event: event.get('recorded_at', ''))
            write(folder / 'condition-events.json', evidence)
            self.phase('condition-branches-oracle', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/control-condition.mjs',
                src / spec['condition_initial'], folder / 'expected.json', folder / 'condition-events.json'], folder, timeout=60)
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
            cleanups = check_cli_close(invocation, None)
            assert all(c.get('save_operation_id') is None for c in cleanups), 'MAIN_CLEANUP_UNCONFIRMED'
            self.current.update(save='0', cleanup='main PASS', upload='ready', cold='—', csv='—')
            return session, expected, None, None
        assert any(save_confirmed(spec, o, package) for _, o in replies), 'SAVE_NOT_CONFIRMED'
        self.current['save'] = 'PASS'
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
        # Some graph turns assert native tables without exporting them as CSV.
        graph_without_tables = only_graph and not expected.get('tables')
        port_optional = graph_without_tables or rejection or refusal or execution_error or lgd_corrupt
        invalid = (port_failure(replies, folder / 'model.stdout')
                   if not spec.get('variable_only') and (delivered or not port_optional) else None)
        if invalid:
            self.current.update(failure_class='PORT_READ_INVALID', detail='Port source or native binding/exactness/Preview cleanup absent or invalid', location=invalid, failure_load=list(os.getloadavg()))
            self.current['port-read'] = 'FAIL'
        elif graph_without_tables and not delivered:
            self.current.setdefault('port-read', '— (graph only)')
        elif self.current.get('port-read') in (None, '— (graph only)'):
            self.current['port-read'] = '— (expected execution error)' if execution_error and not delivered else 'PASS'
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
        if live:
            if live.child is not None:
                self.current['cleanup'] = 'pending live shutdown'
        else:
            if not (spec.get('fs_case') == 'paths' or spec.get('text_mask')):
                known_ack = spec.get('two_turn') and (folder / 'shutdown-signature.json').exists() and read(folder / 'shutdown-signature.json').get('kind') == 'known_two_turn_shutdown_ack_timeout'
                check_cli_close(invocation, package, known_ack=known_ack)
                if known_ack: self.current['shutdown-signature'] = 'known_two_turn_shutdown_ack_timeout; cleanup confirmed'
            self.current['cleanup'] = 'main PASS'
        if spec.get('reopened_cleanup'):
            # #986: the final cleanup must bind the package reopened by Save As.
            assert any(save_confirmed(spec, o, package) and o.get('action_key') == 'package.save_as'
                       and o.get('output', {}).get('reopened') is True for _, o in replies), 'SAVE_AS_REOPEN_MISSING'
            bindings = [event for log in current_runtime_paths(profile, 'execution-events.jsonl', session, started_ns)
                        for _, event in records(log) if event.get('recorded_at', '') >= graph_start
                        and event.get('phase') == 'reopened_package_cleanup_binding']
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
        if artifact:
            check_case_excel_artifact(replies, profile, folder, artifact, expected['outputs'][0], started_ns)
        if port_output:
            candidates = []
            parts = {line: event.get('part', {}) for line, event in events}
            # Wait/status receipts keep the operation ID but omit the original read options.
            zero_row_operations = set()
            for line, reply in replies:
                part = parts[line]
                if (part.get('tool') in ('loginom_dock_node_apply', 'loginom_dock_node_read')
                        and not reply.get('request_rejected')
                        and (reply.get('state') == 'running' or reply.get('status') == 'SUCCEEDED')):
                    request = part['state'].get('input') or {}
                    operation = reply.get('operation_id')
                    sample_rows = (request.get('read') or {}).get('sample_rows')
                    if operation and request.get('operation_id') == operation and sample_rows == 0 and sample_rows is not False:
                        zero_row_operations.add(operation)
                for owner, port in ports(reply):
                    node_id = owner.get('node', {}).get('node_id')
                    node = observed['nodes'].get(node_id)
                    if node and port_path(owner, port) and owner.get('status') == 'SUCCEEDED':
                        candidate = dict(node_id=node_id, type=node['type'], label=node['label'], port=port.get('port'), data=port)
                        if owner.get('operation_id') in zero_row_operations:
                            candidate['requested_sample_rows'] = 0
                        candidates.append(candidate)
            write(folder / 'case-port-evidence.json', candidates)
            live_turn = live and live.child is not None
            before_next_turn = live_turn and folder.name != self.current.get('scenario')
            intermediate = before_next_turn and not spec.get('manual_edit')
            oracle = [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/case-ports.mjs',
                      *(['--all'] if intermediate else []),
                      folder / 'expected.json', folder / 'case-port-evidence.json']
            self.phase('case-port-oracle', oracle, folder, timeout=60)
            targets = read(folder / 'case-port-oracle.stdout')

            if intermediate:
                write(folder / 'case-port-final-expected.json', case_port_expected(package, targets, expected,
                      save_index=len(live.save_history) - 1))
            readback = [target for target in targets if target.get('partial', True)]
            check_original = readback or (before_next_turn and expected.get('nodes'))
            if check_original:
                write(folder / 'case-port-expected.json', case_port_expected(package, readback, expected))
            if (check_original or intermediate) and live_turn:
                self.current['csv'] = PENDING_PORT_READBACK
                live.port_readbacks.append((folder, package, login, build, saved_file_version(live.turn_saved)))
                return session, expected, None, None
            if readback:
                if live:
                    version = saved_file_version(live.turn_saved)
                else:
                    from run_check_live import package_save_states
                    journals = sorted((event for log in current_runtime_paths(profile, 'execution-events.jsonl', session, started_ns)
                                       for _, event in records(log) if event.get('phase') == 'saved_package_state_observed'),
                                      key=lambda event: event.get('recorded_at', ''))
                    saves = [save for save in package_save_states(journals, graph_start,
                             (event['part'] for _, event in events if event.get('type') == 'tool_use'))
                             if save.get('account') == login['username'] and save.get('package_path') == package]
                    version = saved_file_version(saves[-1]) if saves else None
                reason = self.case_port_readback(folder, package, login, build, version=version)
                if reason:
                    self.current.update(csv='UNKNOWN', readback_reason=reason)
                    return session, expected, None, None
            self.current['csv'] = '— (native outputs PASS)'
            return session, expected, None, None
        if only_graph:
            self.current.update(csv='— (graph only)', cold='— (graph only)')
            return session, expected, None, None
        if spec.get('lgd') == 'roundtrip':
            assert any(o.get('status') == 'SUCCEEDED' and o.get('configuration', {}).get('readback', {}).get('kind') == 'lgd_export'
                       and o.get('configuration', {}).get('readback', {}).get('destination') == lgd_destination
                       and o.get('configuration', {}).get('readback', {}).get('settings', {}).get('compression') == 2
                       and o.get('configuration', {}).get('readback', {}).get('settings', {}).get('checksum') == 1
                       and not o.get('output', {}).get('ports')
                       and any(f.get('destination') == lgd_destination and f.get('bytes', 0) > 0 for f in o.get('output', {}).get('file_artifacts', []))
                       for _, o in replies), 'LGD_SINK_FILE_EVIDENCE_MISSING'
            lgd_file = downloaded_csv(profile, lgd_destination, started_ns)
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
                lgd_file = downloaded_csv(profile, destination, started_ns)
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
                shutil.copyfile(downloaded_csv(profile, destination, started_ns), actual)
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
                shutil.copyfile(downloaded_csv(profile, book['export_destination'], started_ns), actual)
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
                shutil.copyfile(downloaded_csv(profile, destination, started_ns), actual)
                self.phase('oracle', [sys.executable, '-B', src / 'modes/oracle.py', '--case', expected['excel_case'], '--file', actual], folder, timeout=60)
                manifest.append(dict(file=str(actual), case=expected['excel_case']))
            actual = folder / 'excel-books.json'
            write(actual,manifest)
            self.current['csv'] = 'PASS (Excel)'
            return session, expected, actual, ','
        if spec.get('xlsx'):
            assert len(destinations) == 1, 'XLSX_SINGLE_SINK'
            actual = folder / Path(destinations[0]).name
            shutil.copyfile(downloaded_csv(profile, destinations[0], started_ns), actual)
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
                    write(folder / 'factor-initial-expected.json', dict(read(src.parent / 'expected.json'), package_path=package))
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
                shutil.copyfile(downloaded_csv(profile, destination, started_ns), actual)
                self.phase('oracle-' + str(index + 1), [sys.executable, '-B', src / 'oracle.py', '--export', '--actual', actual], folder, timeout=60)
            self.current['file_variable'] = 'PASS'
        sampling_csvs = []
        for index, destination in enumerate(destinations):
            actual = folder / ('actual.csv' if len(destinations) == 1 else f'actual-{index + 1}.csv')
            shutil.copyfile(downloaded_csv(profile, destination, started_ns, replies), actual)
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

    def manual_edit(self, edit, stage, profile, package, login, build, before, *, prior=None, expected_graph=None, live=None):
        if live:
            self.close_live(live)
        else:
            ack_dirs = list(stage.glob('model-close-*'))
            acks = invocation_close_acks(ack_dirs[0]) if len(ack_dirs) == 1 else []
            cleanups = acknowledged_cleanups(set(profile.rglob('saved-package-cleanup.json')) - before, acks)
            require_cli_close(cleanups, acks, package)
        output = stage / 'manual'
        output.mkdir()
        config = dict(login=login, packagePath=package, edit=edit)
        if prior and prior.get('moved_node_id') and expected_graph and expected_graph.get('retain'):
            bindings = check_case_graph(expected_graph, read(stage / 'graph-observed.json'), prior, defer_position=True)
            moved = prior['moved_node_id']
            if moved in (bindings[local_id] for local_id in expected_graph['retain']):
                config['positionProof'] = dict(node_id=moved, position=prior['nodes'][moved]['position'])
        self.phase('manual-edit', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/manual-edit.mjs',
                   build / 'resources/loginom', output], stage, timeout=300, stdin=json.dumps(config))
        result = read(output / 'result.json')
        assert result['status'] == 'PASS' and all(
            proof.get('package_closed') is True and proof.get('logged_out') is True and not proof.get('unsaved_changes_discarded')
            for proof in (result['cleanup'], result['reopen_cleanup'])), 'MANUAL_EDIT_PERSISTENCE_UNCONFIRMED'
        baseline = native_case_graph(result['persisted'], str(output / 'result.json'))
        if edit['kind'] == 'move':
            baseline['moved_node_id'] = result['delta']['changed_nodes'][0]['node_id']
        return baseline

    def case_port_readback(self, folder, package, login, build, *, version, final=False):
        if version is None:
            return 'CASE_PORT_SAVE_VERSION_UNKNOWN'
        node = build / 'resources/loginom/bin/node'
        prefix = 'case-port-final' if final else 'case-port'
        saved = folder / (prefix + '-save-version.json')
        expected = folder / (prefix + '-expected.json')
        output = folder / (prefix + '-readback')
        write(saved, dict(path=package, file_version=version))
        with cold_config(folder, login) as config:
            exit_code = self.phase(prefix + '-readback', [node, REPO / 'scripts/node-acceptance/cold-check.mjs',
                '--config', config, '--resources', build / 'resources/loginom', '--saved', saved,
                '--expected', expected, '--output', output], folder, check_exit=False)
        result = output / 'result.json'
        if exit_code and not result.is_file():
            raise AssertionError(f'{prefix}-readback exit={exit_code}: {folder / (prefix + "-readback.stderr")}:1')
        verified = read(result)
        assert verified.get('path') == package and all(verified['cleanup'].get(key) is True
            for key in ('package_closed', 'logged_out')), 'CASE_PORT_READBACK_UNCONFIRMED'
        observed = saved_file_version(verified)
        if verified['status'] == 'FAIL' and observed == version:
            error = verified.get('error') or 'CASE_PORT_READBACK_UNCONFIRMED'
            if error.partition(':')[0] == 'COLD_NODE_TYPE_MISSING' or not read(expected)['case_port_node_ids']:
                # Graph requirements belong to this Save even if port verification uses a later one.
                raise AssertionError(error)
            raise CasePortReadbackMismatch(error)
        assert not exit_code and verified['status'] in ('PASS', 'UNKNOWN'), 'CASE_PORT_READBACK_UNCONFIRMED'
        if observed is None:
            return 'CASE_PORT_OPENED_FILE_VERSION_UNKNOWN'
        if observed != version:
            return 'CASE_PORT_OPENED_FILE_VERSION_CHANGED'
        assert verified['status'] == 'PASS', 'CASE_PORT_READBACK_UNCONFIRMED'
        node_ids = read(expected)['case_port_node_ids']
        if not node_ids:
            assert verified['correspondence'] == [], 'CASE_PORT_READBACK_NODE_CHANGED'
            return
        if [match['node']['node_id'] for match in verified['correspondence']] != node_ids:
            raise CasePortReadbackMismatch('CASE_PORT_READBACK_NODE_CHANGED')
        try:
            self.phase(prefix + '-sample-oracle', [node, REPO / 'scripts/node-acceptance/case-ports.mjs',
                *(['--all'] if final else []), folder / 'expected.json', folder / 'case-port-evidence.json', result],
                folder, timeout=60)
        except AssertionError as error:
            raise CasePortReadbackMismatch(str(error)) from error

    def checkpoint_live_port_readback(self, live):
        stage, package, login, build, version = live.port_readbacks[-1]
        if version is not None:
            self.close_live(live, defer_ports=True)
        try:
            outcome = self.case_port_readback(stage, package, login, build, version=version)
        except InterruptedError:
            raise
        except CasePortReadbackMismatch as error:
            # The reader closed cleanly. Keep its failure in case this version is needed.
            outcome = error
        except Exception as error:
            turn = next(turn for turn in self.current['turns'] if turn['case'] == stage.name)
            self.fail_live_port_readback(turn, error)
            self.finish_pending_port_readbacks(self.current, 'CASE_PORT_READBACK_SKIPPED')
            raise
        live.port_checkpoints[stage] = outcome

    @staticmethod
    def fail_live_port_readback(turn, error):
        turn.update(status='UNKNOWN' if isinstance(error, TimeoutError) else 'FAIL', csv='FAIL',
                    failure_class=str(error).split(':')[0] or type(error).__name__)

    def close_live(self, live, *, verify_ports=True, defer_ports=False):
        if live.child is None:
            return
        cancellation_pending = getattr(self, 'cancel_requested', False)
        self.closing_live = True
        cleanup = 'FAIL'
        cleanup_errors = []
        try:
            close_error = None
            try:
                live.close()
            except InterruptedError:
                raise
            except (AssertionError, OSError) as error:
                if live.child is not None:
                    raise PackageCloseUnconfirmed(str(error)) from error
                close_error = 'LIVE_CHAIN_CLI_CLOSE_UNCONFIRMED'

            def close_evidence(path):
                try:
                    value = read(path)
                except (OSError, ValueError):
                    return {}
                return value if isinstance(value, dict) else {}

            attempts = live.segment_attempts()
            acks = [close_evidence(path) for path in (live.profile / 'loginom/runtime').glob('runtime-close-*.json')
                    if path not in live.previous_acks]
            ack = len(acks) >= len(attempts) and all(
                item.get('closed_ack') is True and item.get('exit_code') == 0 and item.get('exit_signal') is None
                for item in acks)
            try:
                end = time.monotonic() + 5
                remaining = live.remaining_browsers()
                while remaining and time.monotonic() < end:
                    time.sleep(0.1)
                    remaining = live.remaining_browsers()
                chromium_exited = not remaining and (not attempts or bool(live.browsers_seen) or ack)
            except OSError:
                chromium_exited = False

            package_closed = logged_out = None
            if attempts:
                package_closed = logged_out = True
                for attempt in attempts:
                    path = attempt / 'saved-package-cleanup.json'
                    receipt = close_evidence(path)
                    owned = (receipt.get('account') == live.account and receipt.get('package_path') == live.package
                             and bool(receipt.get('document_id')))
                    if live.saved and live.browser and attempt == live.browser[2]:
                        owned = owned and receipt.get('document_id') == live.saved.get('document_id')
                    package_closed &= (owned and receipt.get('package_closed') is True
                                       and receipt.get('unsaved_changes_discarded') is False)
                    logged_out &= owned and receipt.get('logged_out') is True and receipt.get('status') == 'SUCCEEDED'

            proof = dict(cli_exited=True, cli_shutdown_confirmed=close_error is None, chromium_exited=chromium_exited,
                         package_closed=package_closed, logged_out=logged_out,
                         runtime_ack=ack if acks or attempts else None, attempts=len(attempts))
            with live.turn_log.open('a') as log:
                print(json.dumps(dict(event='cleanup_verified', at=time.time(), **proof)), file=log)
            if not chromium_exited:
                cleanup_errors.append('LIVE_CHAIN_CHROMIUM_EXIT_UNCONFIRMED')
            if package_closed is False or logged_out is False:
                cleanup_errors.append('LIVE_CHAIN_PACKAGE_CLEANUP_UNCONFIRMED')
            if not ack:
                cleanup_errors.append('LIVE_CHAIN_RUNTIME_ACK_MISSING')
            if close_error:
                cleanup_errors.append(close_error)
            if cleanup_errors:
                raise PackageCloseUnconfirmed(cleanup_errors[0])
            cleanup = 'main PASS' if attempts else 'no workspace started'
        except PackageCloseUnconfirmed as error:
            self.current['live_cleanup_error'] = str(error)
            self.current['live_cleanup_errors'] = cleanup_errors or [str(error)]
            raise
        finally:
            self.current['cleanup'] = cleanup
            for turn in self.current['turns']:
                if turn.get('cleanup') == 'pending live shutdown':
                    turn['cleanup'] = cleanup
                    if cleanup == 'FAIL' and turn['status'] == 'PASS':
                        turn.update(status='UNKNOWN', failure_class='LIVE_CHAIN_SHUTDOWN_UNCONFIRMED')
            self.closing_live = False
            cancelled = getattr(self, 'cancel_requested', False)
            if cancelled or cleanup == 'FAIL' or not verify_ports:
                reason = ('LIVE_CHAIN_CANCELLED' if cancelled else 'CASE_PORT_READBACK_CLOSE_UNCONFIRMED'
                          if cleanup == 'FAIL' else 'CASE_PORT_READBACK_SKIPPED')
                self.finish_pending_port_readbacks(self.current, reason)
                live.port_readbacks.clear()
            if cancelled and not cancellation_pending:
                raise InterruptedError('LIVE_CHAIN_CANCELLED')

        if not defer_ports:
            self.complete_live_port_readbacks(live)

    @staticmethod
    def finish_port_readback(turn, reason, *, final=False):
        if reason is None:
            turn['csv'] = '— (native outputs PASS)'
            if final:
                turn['readback_reason'] = FINAL_SAVED_PACKAGE_PORT_MATCH
            return
        outcome = dict(csv='UNKNOWN', readback_reason=reason)
        if turn['status'] in ('PASS', 'PENDING') or turn.get('failure_class') == 'LIVE_CHAIN_CANCELLED':
            outcome.update(status='UNKNOWN', failure_class=reason)
        turn.update(outcome)

    def finish_pending_port_readbacks(self, result, reason):
        for turn in result.get('turns', ()):
            if turn.get('csv') == PENDING_PORT_READBACK:
                self.finish_port_readback(turn, reason)
        if result.get('csv') == PENDING_PORT_READBACK:
            result['csv'] = 'UNKNOWN'

    def complete_live_port_readbacks(self, live):
        if not live.port_readbacks:
            live.save_history.clear()
            return
        turns = self.current['turns']
        turns_by_case = {turn['case']: turn for turn in turns}

        try:
            final_version = saved_file_version(live.saved)
            for stage, package, login, build, version in live.port_readbacks:
                turn = turns_by_case[stage.name]
                final = False
                final_expected = stage / 'case-port-final-expected.json'
                intermediate = final_expected.is_file()
                try:
                    checkpoint = live.port_checkpoints.get(stage)
                    types_unverified = (isinstance(checkpoint, str)
                                        and read(stage / 'case-port-expected.json').get('nodes'))
                    if intermediate and not types_unverified and version is not None and final_version is not None:
                        evidence = read(final_expected)
                        start = evidence['save_index']
                        saves = live.save_history[start:] if start >= 0 else []
                        final = (len(saves) > 1 and saved_file_version(saves[0]) == version
                                 and saved_file_version(saves[-1]) == final_version
                                 and saved_port_settings_unchanged(evidence['case_port_node_ids'], saves))
                    if final:
                        reason = self.case_port_readback(stage, package, login, build, version=final_version, final=True)
                    elif intermediate and stage in live.port_checkpoints:
                        reason = checkpoint
                        if isinstance(reason, CasePortReadbackMismatch):
                            raise reason
                    elif intermediate and not (stage / 'case-port-expected.json').is_file():
                        reason = None  # The complete native port already passed on this turn.
                    elif version is None or final_version is None:
                        reason = 'CASE_PORT_SAVE_VERSION_UNKNOWN'
                    elif version != final_version:
                        reason = 'CASE_PORT_SAVE_VERSION_CHANGED'
                    else:
                        reason = self.case_port_readback(stage, package, login, build, version=version)
                except InterruptedError:
                    raise
                except Exception as error:
                    self.fail_live_port_readback(turn, error)
                    raise
                self.finish_port_readback(turn, reason, final=final)
        finally:
            # A cancelled or failed cold reader may have left a lock on the package.
            reason = 'LIVE_CHAIN_CANCELLED' if getattr(self, 'cancel_requested', False) else 'CASE_PORT_READBACK_SKIPPED'
            self.finish_pending_port_readbacks(self.current, reason)
            if live.port_readbacks[-1][0].name == turns[-1]['case']:
                self.current['csv'] = turns[-1]['csv']
            live.port_readbacks.clear()
            live.port_checkpoints.clear()
            live.save_history.clear()

    def preserve_live_evidence(self, profile, folder, *, journals_only=False, keep_profile=False):
        runtime = profile / 'loginom/runtime'
        destination = folder / ('private-receipts' if journals_only else 'live-evidence')
        key = 'private_receipts' if journals_only else 'live_evidence'
        patterns = ('execution-events.jsonl',) if journals_only else (
            'execution-events.jsonl', '*-cleanup.json', 'runtime-close-*.json')
        evidence = {path for pattern in patterns for path in runtime.rglob(pattern)
                    if not path.is_symlink() and path.is_file()}
        if journals_only:
            if not evidence or (self.current['status'] not in ('FAIL', 'UNKNOWN')
                                and not any(node_journal_refused(path) for path in evidence)):
                return
            if keep_profile:
                self.current[key] = str(runtime)
                return
        elif not evidence:
            destination.rmdir()
            return
        keep_dirs = {parent for path in evidence for parent in path.parents}

        def prune(directory):
            for entry in directory.iterdir():
                if entry in keep_dirs:
                    prune(entry)
                elif entry not in evidence:
                    if entry.is_symlink() or not entry.is_dir():
                        entry.unlink()
                    else:
                        shutil.rmtree(entry)

        try:
            if journals_only:
                runtime.chmod(0o700)
                destination.mkdir(mode=0o700)
            prune(runtime)
            runtime.rename(destination)
        except InterruptedError:
            raise
        except OSError as error:
            # A failed rename leaves the only receipts in place. Remove the rest of the profile.
            self.current.update(status=EVIDENCE_UNMOVED, status_before_evidence_failure=self.current.get('status'),
                                live_evidence=str(runtime), live_evidence_error=str(error))
            self.current.setdefault('failure_class', EVIDENCE_UNMOVED)
            prune(profile)
            if destination.is_dir():
                destination.rmdir()
        else:
            self.current[key] = str(destination)

    def run(self):
        try:
            build = self.build()
            if self.options.get('prepare_only'):
                for result in self.report['runs']:
                    result.update(status='NOT_RUN', reason='PREPARE_ONLY', preparation_only=True)
                return
            account = read(Path(self.options['pair']) / 'worker.json')
            login = pair_login(account, 'worker.json')
            model_id = self.env.get('RUN_CHECK_MODEL') or MODEL
            variant = self.env.get('RUN_CHECK_VARIANT')
            auth = self.auth_source
            live_chain = self.options.get('live_chain')
            for r in self.report['runs']:
                self.current = r
                if time.time() >= self.deadline:
                    r.update(status='NOT_RUN', reason='BATCH_BUDGET_EXHAUSTED')
                    self.save()
                    continue
                folder = self.out / r['scenario']
                folder.mkdir()
                profile, workspace = folder / 'profile', folder / 'workspace'
                auth_path = profile / 'data/auth.json'
                workspace.mkdir()
                package_name = f"{self.out.name}-{r['scenario']}-{uuid4().hex}.lgp"
                r.update(profile=str(profile), package=login['package_directory'].rstrip('/') + '/' + package_name, model=model_id)
                if variant: r['variant'] = variant
                env = dict(self.env, LOGINOM_AI_AGENT_CLI_PROFILE=str(profile))
                active_turn = live = None
                try:
                    if auth and live_chain:
                        (folder / 'live-evidence').mkdir(mode=0o700)
                    case = r['scenario']
                    steps = scenario_steps(case, self.options.get('case_root'), cases=self.options.get('cases'))
                    spec = steps[-1][1]
                    r['turns'] = [dict(turn=number, case=step.parent.name if isinstance(step, Path) else step, status='NOT_RUN')
                                  for number, (step, _) in enumerate(steps, 1)]
                    if r['scenario'] in D87 and not self.options.get('case_root'):
                        self.prepared_case = self.prepare_d87(r['scenario'], folder)
                    self.phase('setup', [build / 'bin/loginom-ai-agent-cli', 'loginom', 'setup', '--headless', '--stdin-json', '--format', 'json'], folder, timeout=180, env=env, stdin=json.dumps(dict(url=login['url'], username=login['username'], password=login['password'])))
                    assert read(folder / 'setup.stdout').get('browser', {}).get('state') == 'verified', 'SETUP_NOT_VERIFIED'
                    if auth:
                        with auth.open('rb') as source, os.fdopen(
                            os.open(auth_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb'
                        ) as target:
                            shutil.copyfileobj(source, target)
                    selected = f'{model_id}#{variant}' if live_chain and variant else model_id
                    config = dict(model=selected)
                    if live_chain:
                        config['agents'] = {'title': {'model': selected}}
                    write(profile / 'config/loginom-ai-agent.json', config)
                    if spec.get('fs_case') == 'paths':
                        r['package'] = self.fs_directory('paths', login) + '/original/paths.lgp'
                    if spec.get('source_package'):
                        write(folder / 'source-config.json', dict(login=login, package=r['package']))
                        self.phase('source-package', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/variables-column-union.mjs', 'prepare', build / 'resources/loginom', folder / 'source-config.json', spec['source_package'], folder / 'source'], folder, timeout=300)
                    session = None
                    if live_chain:
                        from run_check_live import LiveChain
                        resources = build / 'resources/loginom'
                        browser_executable = (resources / read(resources / 'resource-manifest.json')['browser']).resolve(strict=True)
                        live = LiveChain(profile, workspace, folder, login['username'], r['package'],
                                         model_id, variant or '', daemon_pid, browser_executable)
                    baseline = None
                    for (step, step_spec), turn in zip(steps, r['turns']):
                        active_turn = turn
                        turn['status'] = 'PENDING'
                        r.update(csv='—', save='—', cleanup='—')
                        r.pop('graph', None)
                        r.pop('cli_exit', None)
                        r.pop('readback_reason', None)
                        stage = folder / turn['case']
                        stage.mkdir()
                        prior = baseline
                        manual = step_spec.get('manual_edit')
                        cli_before = set(profile.rglob('saved-package-cleanup.json')) if manual and not live else None
                        model_options = {}
                        if baseline is not None:
                            model_options['baseline'] = baseline
                        if live:
                            model_options['live'] = live
                        session, expected, actual, delimiter = self.model(step, stage, profile, workspace, r['package'],
                            login, build, session, **model_options)
                        observed_graph = stage / 'graph-observed.json'
                        if observed_graph.is_file():
                            baseline = read(observed_graph)
                        turn.update({k: r[k] for k in ('csv', 'save', 'cleanup', 'graph', 'failure_class', 'failure_category', 'cli_exit') if k in r},
                                    status='FAIL' if r.get('failure_class') or r.get('cli_exit') else 'PASS')
                        if 'cli_exit' in turn:
                            turn.setdefault('failure_class', turn['cli_exit']['code'])
                        if r.get('readback_reason'):
                            turn['readback_reason'] = r['readback_reason']
                            if turn['status'] == 'PASS':
                                turn.update(status='UNKNOWN', failure_class=r['readback_reason'])
                        active_turn = None
                        if manual and not r.get('failure_class'):
                            edit_result = turn['manual_edit'] = dict(kind=manual['kind'], status='PENDING',
                                journal=str(stage / 'manual/execution-events.jsonl'))
                            try:
                                baseline = self.manual_edit(manual, stage, profile, r['package'], login, build, cli_before,
                                    prior=prior, expected_graph=expected.get('graph'), live=live)
                            except InterruptedError:
                                raise
                            except Exception as error:
                                self.failure(r, error, folder, manual_edit=edit_result)
                                break
                            edit_result['status'] = 'PASS'
                        elif (live and (stage / 'case-port-final-expected.json').is_file()
                              and (stage / 'case-port-expected.json').is_file()):
                            self.checkpoint_live_port_readback(live)
                        if spec.get('attach_all') and r.get('failure_class'):
                            break
                    if live:
                        self.close_live(live)
                    if spec.get('attach_all') and r.get('failure_class'):
                        if r['status'] == 'PENDING':
                            r['status'] = 'FAIL'
                        self.save()
                        continue
                    if spec.get('fs_case'):
                        self.fs_files(spec, folder, login, build, 'fs-warm')
                    assert case != 'types300' or (self.options['cold'] and not spec.get('upload_only') and not expected.get('rejection')), 'TYPES300_COLD_REQUIRED'
                    if self.options['cold'] and not graph_only(spec, expected) and not spec.get('upload_only') and not expected.get('rejection') and not expected.get('refusal') and not expected.get('execution_error') and spec.get('lgd') != 'corrupt':
                        r['cold'] = 'FAIL'
                        cold_expected = stage / 'expected.json'
                        if spec.get('fs_case') == 'paths' or spec.get('text_file_variable'):
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, {**expected, 'outputs': [expected['outputs'][-1]]})
                        if spec.get('cold_expected_name') or spec.get('grouping_mode') == 'concat':
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, bind_source_dir(expected_for(spec, r['package'], cold=True), self.source_dir(spec, login)))
                        if spec.get('variable_audit') == 'variables-union-inputs':
                            proof = read(stage / 'variable-oracle.stdout')
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, {**expected, 'variable_inventory': {**expected['variable_inventory'], 'links': proof['cold_links']}})
                        if case in COLD_COLUMNS_BY_NAME_SCENARIOS:
                            cold_expected = stage / 'expected-cold.json'
                            write(cold_expected, cold_columns_by_name(expected, case))
                        read_windows = spec.get('cold_port_windows') or case == 'types300'
                        with cold_config(folder, login) as config:
                            self.phase('cold', [build / 'resources/loginom/bin/node', REPO / 'scripts/node-acceptance/cold-check.mjs', '--config', config, '--resources', build / 'resources/loginom', '--saved', r['package'], '--expected', cold_expected, '--output', folder / 'cold', *(['--xlsx', actual, '--xlsx-expected', stage / 'xlsx-expected.json'] if spec.get('xlsx') else ['--excel-books', actual] if spec.get('excel_mode') else [] if spec.get('variable_only') or spec.get('tree_only') or spec.get('text_folder_masks') or spec.get('output_mode') == 'ports' else ['--csv', actual, '--csv-delimiter', delimiter, '--csv-header', spec.get('csv_header', 'names')]), *(['--csv-encoding', spec['csv_encoding'], '--text-export-case', spec['text_export_cases'][-1]] if spec.get('text_export_cases') else []), *(['--exact-port-windows'] if read_windows else []), *(['--sampling-baseline', stage / 'sampling-baseline.json'] if expected.get('sampling_modes') else [])], folder)
                        cold = read(folder / 'cold/result.json')
                        assert cold['status'] == 'PASS' and cold.get('settingsReapplied') is False, 'COLD_FAILED'
                        assert all(cold['cleanup'].get(k) is True for k in ['package_closed', 'logged_out']), 'COLD_CLEANUP_UNCONFIRMED'
                        if spec.get('output_mode') == 'ports' and expected.get('graph', {}).get('exact'):
                            check_case_graph(expected['graph'], native_case_graph(cold['case_graph'], 'cold/result.json'), prior)
                        if spec.get('variable_audit') == 'variables-union-inputs':
                            self.phase('cold-inputs-audit', [build / 'resources/loginom/bin/node', spec['oracle'], 'cold', stage / 'variable-oracle.stdout', folder / 'cold/result.json'], folder, timeout=60)
                        if spec.get('loop_for'):
                            main = read(stage / 'loop-for-audit.json')
                            assert cold.get('supernode_variable_boundary') == main['variable_boundary'], 'COLD_LOOP_DEFINITION_IDENTITY'
                            observed = cold.get('loop_for')
                            assert observed and all(observed.get(k) == main['configuration'].get(k) for k in ['mode', 'count', 'iteration_identifiers']), 'COLD_LOOP_FOR_SETTINGS'
                            assert all(observed['variable'].get(k) == main['configuration']['variable'].get(k) for k in ['port_guid', 'definition_id', 'name', 'type']), 'COLD_LOOP_VARIABLE_IDENTITY'
                        if case == 'supernode-vars':
                            assert cold.get('supernode_variable_boundary') == read(stage / 'supernode-audit.json')['variable_boundary'], 'COLD_SUPERNODE_DEFINITION_IDENTITY'
                        r.update(cold='PASS', cleanup='both PASS')
                        if spec.get('fs_case'):
                            self.fs_files(spec, folder, login, build, 'fs-cold')
                    cli_failures = [turn['cli_exit'] for turn in r['turns'] if 'cli_exit' in turn]
                    if cli_failures and not r.get('failure_class'):
                        r.update(failure_class=cli_failures[0]['code'], location=cli_failures[0]['location'],
                                 detail='CLI returned a nonzero exit after the validated turn')
                    unknown_readback = next((turn for turn in r['turns'] if turn['status'] == 'UNKNOWN'), None)
                    if r.get('failure_class'):
                        r['status'] = 'FAIL'
                    elif unknown_readback:
                        r.update(status='UNKNOWN', failure_class=unknown_readback['failure_class'])
                    else:
                        r['status'] = D76_STATUS if r.get('csv') == D76_STATUS else 'PASS'
                except Exception as error:
                    if isinstance(error, TimeoutError) and not r.get('started') and self.report['phase'].startswith('gate:'):
                        r.update(status='NOT_RUN', reason='BATCH_BUDGET_EXHAUSTED')
                    else:
                        self.failure(r, error, folder)
                    if active_turn is not None:
                        active_turn.update({k: r[k] for k in ('csv', 'save', 'cleanup', 'graph', 'failure_class', 'failure_category', 'cli_exit') if k in r},
                                           status='UNKNOWN' if isinstance(error, PackageCloseUnconfirmed) else r['status'])
                    if isinstance(error, InterruptedError):
                        raise
                finally:
                    try:
                        if live and live.child is not None:
                            try:
                                self.close_live(live, verify_ports=False)
                            except InterruptedError as error:
                                self.failure(r, error, folder)
                                raise
                            except Exception as error:
                                r['live_cleanup_error'] = str(error)
                                if r['status'] not in ('FAIL', 'UNKNOWN'):
                                    self.failure(r, error, folder)
                                if live.child is not None:
                                    raise  # Do not start another scenario with a live CLI.
                    finally:
                        if live:
                            reason = ('LIVE_CHAIN_CANCELLED' if getattr(self, 'cancel_requested', False)
                                      else 'CASE_PORT_READBACK_SKIPPED')
                            self.finish_pending_port_readbacks(r, reason)
                        if auth or not live_chain:
                            try:
                                safe_to_remove_profile = False
                                try:
                                    if not live_chain:
                                        self.preserve_live_evidence(profile, folder, journals_only=True, keep_profile=not auth)
                                    elif (folder / 'live-evidence').is_dir():
                                        self.preserve_live_evidence(profile, folder)
                                    safe_to_remove_profile = not r.get('live_evidence_error')
                                finally:
                                    if auth and profile.exists():
                                        try:
                                            auth_path.unlink(missing_ok=True)
                                        finally:
                                            if safe_to_remove_profile:
                                                shutil.rmtree(profile)
                                            elif auth_path.parent.is_dir():
                                                shutil.rmtree(auth_path.parent)
                            except InterruptedError:
                                raise
                            except OSError as error:
                                r['oauth_cleanup_error'] = str(error)
                                if r['status'] not in ('FAIL', EVIDENCE_UNMOVED): self.failure(r, error, folder)
                            else:
                                if auth and not r.get('live_evidence_error'):
                                    r.pop('profile', None)
                    if r.get('dataset'):
                        try: self.cleanup_d87(folder, login, build)
                        except Exception as error:
                            # Retain the original model failure if cleanup also fails.
                            r['dataset_cleanup_error'] = str(error)
                            if r.get('status') not in ('FAIL', EVIDENCE_UNMOVED): self.failure(r, error, folder)
                self.save()
        except Exception as error:
            for r in self.report['runs']:
                if r['status'] == 'PENDING': self.failure(r, error, self.out)
        finally:
            if getattr(self, 'cancel_requested', False):
                for r in self.report['runs']:
                    self.finish_pending_port_readbacks(r, 'LIVE_CHAIN_CANCELLED')
            self.report.update(finished=time.time(), phase='complete')
            self.save()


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
    if args.command == '_worker':
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
        source = sys.stdin.buffer.read()
        runner = Runner(args.directory.resolve(), auth_source=Path(os.fsdecode(source)) if source else None)
        if runner.options.get('live_chain'):
            def interrupted(signum, frame):
                if not runner.cancel_requested:
                    runner.cancel_requested = True
                    if not runner.closing_live:
                        raise InterruptedError('LIVE_CHAIN_CANCELLED')

            signal.signal(signal.SIGINT, interrupted)
            signal.signal(signal.SIGTERM, interrupted)
        return runner.run()
    if args.command == 'wait':
        end = time.monotonic() + args.timeout
        while True:
            report = read(args.directory / 'results.json')
            if report.get('finished'):
                print(summary(report), end='')
                for run in report['runs']:
                    if run.get('private_receipts'):
                        print(f"Приватный журнал {run['scenario']}: {run['private_receipts']}")
                return 0 if all(r['status'] in ['PASS', D76_STATUS] or (r['status'] == 'NOT_RUN' and r.get('reason') == 'PREPARE_ONLY' and r.get('preparation_only') is True) for r in report['runs']) else 1
            if time.monotonic() >= end:
                ready = sum(r['status'] in ['PASS', D76_STATUS, 'FAIL', 'UNKNOWN', EVIDENCE_UNMOVED, 'NOT_RUN'] for r in report['runs'])
                current = next((r['scenario'] for r in report['runs'] if r['status'] == 'PENDING'), report['phase'])
                print(f"{ready}/{len(report['runs'])} готово, идёт {current}")
                return 2
            time.sleep(min(1, max(0, end - time.monotonic())))
    # Chromium also puts its Unix singleton socket under TMPDIR. Keep the
    # default short enough even when the checkout is in a deep task directory.
    out = (args.out or Path.home() / '.cache/loginom-runs' / str(time.time_ns())).expanduser().resolve()
    if any((parent / '.git').exists() for parent in (out, *out.parents)):
        raise ValueError('Result directory must be outside Git checkout')
    auth = os.environ.pop('RUN_CHECK_AUTH', None)
    if auth:
        auth_path = Path(auth).expanduser().resolve()
        if not auth_path.is_file() or not os.access(auth_path, os.R_OK):
            raise ValueError('RUN_CHECK_AUTH must point to a readable file')
    variant = os.environ.get('RUN_CHECK_VARIANT')
    head = git('rev-parse', '--verify', args.head + '^{commit}')
    names = scenario_names(args.scenarios, args.case_root)
    assert not args.live_chain or args.cases and not args.case_root, 'LIVE_CHAIN_REQUIRES_CASES'
    assert 'types300' not in names or args.cold, 'TYPES300_COLD_REQUIRED'
    for name in names:
        for step, spec in scenario_steps(name, args.case_root, cases=args.cases):
            if variant and spec.get('two_turn'):
                raise ValueError('TWO_TURN_VARIANT_UNSUPPORTED')
            if spec.get('generated') or isinstance(step, Path): continue
            assert spec['prompt'].is_file(), 'Scenario prompt missing'
            assert args.case_root or spec.get('oracle', spec['source'] / 'oracle.py').is_file(), 'Scenario oracle missing'
            expected_for(spec, '/preflight/package.lgp')
    pair = args.pair.expanduser().resolve()
    for role in ['worker', 'reviewer']:
        pair_login(read(pair / (role + '.json')), role + '.json')
    build = args.build.expanduser().resolve() if args.build else None
    if build:
        meta = read(build / 'cli-manifest.json')['metadata']
        assert meta['sourceCommit'] == head and meta['sourceDirty'] is False, 'Build SHA/cleanliness mismatch'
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
    env = {k: v for k, v in os.environ.items() if not k.startswith('CODEX_')}
    env.update(TMPDIR=str(temporary), TMP=str(temporary), TEMP=str(temporary))
    if auth:
        print('Warning: do not run scenarios in parallel with the same OAuth file. '
              'Refresh-token rotation can invalidate copies; the source is not updated.', file=sys.stderr)
    request = vars(args) | {'pair': str(pair), 'build': str(build) if build else None, 'out': str(out),
                            'cases': str(args.cases.expanduser().resolve()) if args.cases else None,
                            'case_root': str(args.case_root.expanduser().resolve()) if args.case_root else None}
    write(out / 'request.json', request)
    write(out / 'results.json', {'head': head, 'tree': git('rev-parse', head + '^{tree}'), 'started': time.time(), 'phase': 'build', 'runs': [{'scenario': n, 'status': 'PENDING'} for n in names]})
    with (out / 'worker.log').open('wb') as log:
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '_worker', str(out)], env=env, stdin=subprocess.PIPE if auth else subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
        if auth:
            with child.stdin as channel: channel.write(os.fsencode(auth_path))
    write(out / 'worker.json', {'pid': child.pid})
    print(out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
