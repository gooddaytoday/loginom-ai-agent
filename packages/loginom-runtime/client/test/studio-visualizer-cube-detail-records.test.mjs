import assert from 'node:assert/strict';
import test from 'node:test';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createReadStream } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

test('Cube detail records is registered as an independent Studio operation', () => {
  const operation = findStudioOp('dock_visualizer_cube_detail_records');
  assert.ok(operation, 'Cube detail records must be discoverable through the Studio registry');
});

test('reads a native page of 50,000 rows and distinguishes a NULL record from an empty intersection', async () => {
  const f = fixture();
  const first = await f.success({ action: 'read', cell_path: { row_path: ['1:2:3:4'], col_path: ['Total'] } });
  assert.equal(first.rows_total, 50_001);
  assert.deepEqual(first.rows[0], [null, 'A']);
  assert.equal(first.rows_truncated, true);
  const last = await f.success({ action: 'read', page: 2 });
  assert.equal(last.page_count, 2);
  assert.deepEqual(last.rows, [['50001', 'A']]);
  assert.equal(last.rows_truncated, false);
  const empty = await f.success({ action: 'read', cell: { row_index: 0, col_index: 1 } });
  assert.equal(empty.rows_total, 0);
  assert.deepEqual(empty.rows, []);
});

test('finds both displays of the same fact by cell_path', async () => {
  const f = fixture();
  for (const display of [0, 1]) {
    const output = await f.success({ action: 'read', cell_path: {
      row_path: ['duplicate'], col_path: ['Total'], fact: 'Amount', agg: 1, display,
    } });
    assert.deepEqual(output.cell, { row_index: display, col_index: 0 });
  }
});

for (const byPath of [true, false]) {
  test('reads the horizontal share in Table by ' + (byPath ? 'path' : 'coordinates'), async () => {
    const f = fixture(1, undefined, true, { horizontalShare: true });
    const sum = await f.success({ action: 'read', cell_path: {
      row_path: ['North', 'A'], col_path: ['Amount', 'Сумма'], fact: 'Amount', agg: 0, display: 0,
    } });
    assert.deepEqual(sum.cell, { row_index: 0, col_index: 0 });
    const address = byPath ? { cell_path: {
      row_path: ['North', 'A'], col_path: ['Amount', 'Сумма'], fact: 'Amount', agg: 0, display: 1,
    } } : { cell: { row_index: 0, col_index: 1 } };
    const share = await f.success({ action: 'read', ...address });
    assert.deepEqual(share.cell, { row_index: 0, col_index: 1 });
    assert.deepEqual(share.rows, [['North', 'A', '12', '07.02.2025']]);
    const full = await f.success({ action: 'read', cell_path: {
      row_path: ['North', 'A'], col_path: ['Amount', 'Сумма', '% по горизонтали'], fact: 'Amount', agg: 0, display: 1,
    } });
    assert.deepEqual(full.cell, share.cell);
    assert.deepEqual(full.rows, share.rows);
    assert.deepEqual(f.gestures().filter(id => id.startsWith('pivot_')), ['pivot_0_1']);
    await f.refuse({ action: 'read', cell_path: {
      row_path: ['North', 'A'], col_path: ['Amount', 'Сумма', 'Несуществующее'], fact: 'Amount', agg: 0, display: 1,
    } }, 'CUBE_CELL_NOT_FOUND');
  });
}

test('refuses detail actions without enabling a disabled panel implicitly', async t => {
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const f = fixture(4, artifacts);
  await f.success({ action: 'configure', enabled: false });
  const before = f.gestures();
  for (const action of [{ action: 'sort', clear: true }, { action: 'format', columns: [{ column: 'Group', visible: false }] }, { action: 'format' },
    { action: 'search', query: 'A' }, { action: 'navigate', step: 'first' }, { action: 'export', format: 'html' }]) {
    await f.refuse(action, 'CUBE_DETAIL_DISABLED');
  }
  assert.deepEqual(f.gestures(), before);
});

test('scrolls through the Studio pivot scroller to detail R146 and refuses row 800', async () => {
  const f = fixture(4, undefined, true, { offscreen: true });
  const cell = { row_index: 145, col_index: 0 };
  const result = await f.success({ action: 'read', cell });
  assert.deepEqual(result.cell, cell);
  assert.deepEqual(result.rows, [['1460', 'R146']]);
  await f.refuse({ action: 'read', cell: { row_index: 800, col_index: 0 } }, 'CUBE_CELL_NOT_FOUND');
  assert.deepEqual(f.gestures().filter(id => id.startsWith('pivot_')), ['pivot_145_0']);
});

test('waits for the nonempty Cube grid to render before reading a target cell', async () => {
  const f = fixture(4, undefined, true, { fromScenario: true, delayGridRender: true });
  const cell = { row_index: 1, col_index: 0 };
  const result = await f.success({ action: 'read', cell });
  assert.deepEqual(result.cell, cell);
  assert.equal(result.rows_total, 4);
});

test('enables both numbering switches in safe order and refuses disabling the last one', async () => {
  const f = fixture();
  await f.refuse({ action: 'configure', show_row_number: false }, 'CUBE_DETAIL_NUMBERING_REQUIRED');
  const output = await f.success({ action: 'configure', show_row_number: false, show_record_number: true, wrap_headers: true });
  assert.deepEqual(output.flags, { show_row_number: false, show_record_number: true, show_type_icons: false,
    show_nulls: false, wrap_headers: true });
  assert.deepEqual(f.gestures().filter(id => id.startsWith('btn')), ['btnShowRecNo', 'btnHeaderWordWrap', 'btnShowRowNo']);
  const before = f.gestures().length;
  await f.success({ action: 'configure', show_row_number: false, show_record_number: true, wrap_headers: true });
  assert.equal(f.gestures().length, before);
  assert.equal((await f.success({ action: 'configure', enabled: false })).enabled, false);
  assert.equal((await f.success({ action: 'read', enabled: true })).enabled, true);
});

test('switches mode, reports current form position after a pivot click, and reads technical names', async () => {
  const f = fixture(4);
  const output = await f.success({ action: 'configure', mode: 'form', display_mode: 'name', show_nulls: true });
  assert.equal(output.record_index, 1);
  assert.equal(output.display_mode, 'name');
  assert.deepEqual(output.fields.map(({ name, label, value }) => [name, label, value]),
    [['Amount', 'Сумма', null], ['Group', 'Группа', 'A']]);
  for (const [step, record_index, expected] of [['last', undefined, 4], ['prev', undefined, 3], ['first', undefined, 1],
    ['next', undefined, 2], ['goto', 3, 3]]) {
    const patch = record_index === undefined ? {} : { record_index };
    assert.equal((await f.success({ action: 'navigate', step, ...patch })).record_index, expected);
  }
  await f.refuse({ action: 'navigate', step: 'goto', record_index: 5 }, 'CUBE_DETAIL_RANGE');
  assert.equal((await f.success({ action: 'configure', display_mode: 'both' })).display_mode, 'both');
  assert.equal((await f.success({ action: 'read' })).display_mode, 'both');
  const before = f.gestures();
  assert.equal((await f.success({ action: 'configure', display_mode: 'both' })).display_mode, 'both');
  assert.deepEqual(f.gestures(), before);
  assert.equal((await f.success({ action: 'configure', display_mode: 'label' })).display_mode, 'label');
  assert.deepEqual(f.gestures().filter(event => event.startsWith('column')), [
    'columnshow:colName', 'columnhide:colDetailName', 'columnshow:colDetailName', 'columnhide:colName',
  ]);
  assert.equal((await f.success({ action: 'read', cell: { row_index: 0, col_index: 1 } })).record_index, null);
  assert.equal((await f.success({ action: 'read', mode: 'table' })).mode, 'table');
});

test('out-of-range goto restores the open Form and allows the next read', async () => {
  const f = fixture(4);
  const cell = { row_index: 0, col_index: 0 };
  await f.success({ action: 'navigate', step: 'goto', record_index: 3, cell });
  const goto = { action: 'navigate', step: 'goto', record_index: 999, return_to_scenario: false };
  const before = f.gestures().length;

  const sameCell = await f.run({ ...goto, cell });
  assert.equal(sameCell.status, 'NOT_APPLIED', JSON.stringify(sameCell));
  assert.equal(sameCell.error?.code, 'CUBE_DETAIL_RANGE');
  assert.equal(sameCell.effect_possible, false);
  assert.deepEqual(f.gestures().slice(before), []);
  assert.equal((await f.success({ action: 'read' })).record_index, 3);

  const nextCell = { row_index: 1, col_index: 0 };
  const changedCell = await f.run({ ...goto, cell: nextCell });
  assert.equal(changedCell.status, 'NOT_APPLIED', JSON.stringify(changedCell));
  assert.equal(changedCell.error?.code, 'CUBE_DETAIL_RANGE');
  assert.equal(changedCell.effect_possible, false);
  assert.equal(changedCell.cleanup_complete, true);
  assert.ok(f.cubeOpen());
  const restored = await f.success({ action: 'read' });
  assert.deepEqual(restored.cell, cell);
  assert.equal(restored.record_index, 3);
});

for (const initial of ['form', 'table', 'disabled']) {
  test(`out-of-range goto from the scenario restores ${initial} and allows the next read`, async () => {
    const f = fixture(2, undefined, true, { fromScenario: true });
    const cell = { row_index: 0, col_index: 0 };
    if (initial !== 'table') {
      await f.success({ action: 'read', ...(initial === 'form' ? { mode: 'form', cell } : { enabled: false }),
        return_to_scenario: true });
    }
    const result = await f.run({ action: 'navigate', step: 'goto', record_index: 999,
      cell, return_to_scenario: true });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'CUBE_DETAIL_RANGE');
    assert.match(result.error?.message, /CUBE_DETAIL_RANGE \(stage=navigation_goal\)/);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);

    const beforeRead = f.gestures().length;
    const restored = await f.success({ action: 'read', ...(initial === 'disabled' ? { enabled: false } : { cell }),
      return_to_scenario: true });
    assert.equal(restored.mode, initial === 'disabled' ? null : initial);
    assert.equal(restored.enabled, initial !== 'disabled');
    assert.ok(!f.gestures().slice(beforeRead).includes('btnDetailing'), 'Read finds the original panel state');
    if (initial === 'disabled') assert.equal((await f.success({ action: 'read', cell })).mode, 'table');
  });
}

test('goto selects record 25001 of 50001 through a single native call', async () => {
  const f = fixture(50_001, undefined, true, { expectNativeGoto: true });
  await f.success({ action: 'read', mode: 'form' });
  const before = f.gestures().length;
  const output = await f.success({ action: 'navigate', step: 'goto', record_index: 25001 });
  assert.equal(output.record_count, 50_001);
  assert.equal(output.record_index, 25_001);
  assert.deepEqual(f.gestures().slice(before), ['SelectRow:25000']);
});

test('refuses invalid addresses and action options before changing the Cube', async () => {
  const f = fixture();
  await f.refuse({ action: 'read', cell: { row_index: 9, col_index: 9 } }, 'CUBE_CELL_NOT_FOUND');
  await f.refuse({ action: 'read', cell_path: { row_path: ['duplicate'], col_path: ['Total'] } }, 'CUBE_CELL_AMBIGUOUS');
  await f.refuse({ action: 'read', page: 3 }, 'CUBE_DETAIL_RANGE');
  for (const [patch, code] of [
    [{ action: 'read', enabled: false, mode: 'form' }, 'CUBE_DETAIL_INVALID'],
    [{ action: 'configure', show_row_number: false, show_record_number: false }, 'CUBE_DETAIL_NUMBERING_REQUIRED'],
    [{ action: 'search', query: 'A', scope: 'in_column' }, 'CUBE_DETAIL_INVALID'],
    [{ action: 'format', order: ['Amount'], restore_order: true }, 'CUBE_DETAIL_INVALID'],
    [{ action: 'sort', keys: [{ column: 'Amount', direction: 'asc' }], clear: true }, 'CUBE_DETAIL_INVALID'],
    [{ action: 'navigate', mode: 'table', step: 'prev' }, 'CUBE_DETAIL_MODE_REQUIRED'],
    [{ action: 'export' }, 'CUBE_EXPORT_FORMAT_INVALID'],
    [{ action: 'read', document_id: 'changed' }, 'VISUALIZER_PREFLIGHT'],
  ]) await assert.rejects(f.run(patch), new RegExp(code));
});

test('applies multi-sort priorities, case sensitivity, locale and clear', async () => {
  const f = fixture(4);
  const keys = [{ column: 'Group', direction: 'desc', case_sensitive: true }, { column: 'Amount', direction: 'asc' }];
  const output = await f.success({ action: 'sort', keys, locale_aware: true });
  assert.deepEqual(output.sorting, { keys: [keys[0], { ...keys[1], case_sensitive: false }], locale_aware: true });
  const result = await f.success({ action: 'sort', clear: true });
  assert.deepEqual(result.sorting, { keys: [], locale_aware: true });
});

test('starts and continues native search while preserving the substring comparison', async () => {
  const f = fixture(4);
  for (const [trigger, row] of [[{ step: 'first' }, 0], [{ step: 'next' }, 1],
    [{ from_start: true }, 0], [{ from_start: false }, 1], [{ match: 'whole' }, 0]]) {
    const found = await f.success({ action: 'search', query: 'A', scope: 'in_column', column: 'Group',
      case_sensitive: true, ...trigger });
    assert.deepEqual(found.search, { matched: true, row_index: row, column: 'Group', visible_match_count: 1 });
  }
  assert.deepEqual(f.gestures().filter(id => id.startsWith('btnFind')),
    ['btnFind', 'btnFindAgain', 'btnFind', 'btnFindAgain', 'btnFind']);
  for (const [step, from_start] of [['first', false], ['next', true]])
    await assert.rejects(f.run({ action: 'search', query: 'A', step, from_start }), /CUBE_DETAIL_INVALID/);
  await f.refuse({ action: 'search', query: 'A', scope: 'in_column', column: 'Unknown' }, 'VISUALIZER_FIELD_UNAVAILABLE');
});

test('retries a lost Find click when the search menu and engine stay idle', async () => {
  const f = fixture(4, undefined, true, { loseFirstFindClick: true });
  const found = await f.success({ action: 'search', query: 'A', scope: 'in_column', column: 'Group' });
  assert.deepEqual(found.search, { matched: true, row_index: 0, column: 'Group', visible_match_count: 1 });
  assert.deepEqual(f.gestures().filter(id => id.startsWith('btnFind')), ['btnFind', 'btnFind']);
});

test('waits for the search column to enable before clicking Find', async () => {
  const f = fixture(4, undefined, true, { delaySearchColumn: true });
  const found = await f.success({ action: 'search', query: 'A', scope: 'in_column', column: 'Group' });
  assert.equal(found.search.matched, true);
  assert.deepEqual(f.gestures().filter(id => id.startsWith('btnFind')), ['btnFind']);
});

for (const searchStartedWith of ['mask', 'cache']) {
  test(`does not click Find again after observing search start via ${searchStartedWith}`, async () => {
    const f = fixture(4, undefined, true, { searchStartedWith });
    const found = await f.success({ action: 'search', query: 'A', scope: 'in_column', column: 'Group' });
    assert.deepEqual(found.search, { matched: true, row_index: 0, column: 'Group', visible_match_count: 1 });
    assert.deepEqual(f.gestures().filter(id => id.startsWith('btnFind')), ['btnFind']);
  });
}

test('applies native format order and restores source order', async () => {
  const f = fixture(4);
  const ordered = await f.success({ action: 'format', order: ['Group', 'Amount'] });
  assert.deepEqual(ordered.columns.map(col => col.name), ['Group', 'Amount']);
  const restored = await f.success({ action: 'format', restore_order: true, reset_all_widths: true, reset_all_formats: true });
  assert.deepEqual(restored.columns.map(col => col.name), ['Amount', 'Group']);
});

test('formats and reorders form fields through the grid context menu', async () => {
  const f = fixture(4, undefined, true, { formFormatFixture: true });
  const ordered = await f.success({ action: 'format', mode: 'form', order: ['Group', 'Amount'] });
  assert.deepEqual(ordered.fields.map(field => field.name), ['Group', 'Amount']);
  const hidden = await f.success({ action: 'format', columns: [{ column: 'Amount', visible: false }] });
  assert.deepEqual(hidden.fields.map(field => field.name), ['Group']);
  assert.deepEqual((await f.success({ action: 'read', mode: 'table' })).columns.map(column => column.name), ['Amount']);
});

test('closes the form context menu when its format command is unavailable', async () => {
  const f = fixture(4, undefined, true, { formFormatDisabled: true });
  const result = await f.run({ action: 'format', mode: 'form', order: ['Group', 'Amount'] });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'CUBE_DETAIL_CONTROL_UNAVAILABLE');
  assert.match(result.error?.message, /stage=format_menu_item/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal((await f.success({ action: 'read' })).mode, 'table');
});

test('exports XLSX and HTML from both CheckedMenus and replays verified receipts', async t => {
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const f = fixture(4, artifacts);
  for (const mode of ['table', 'form']) {
    for (const format of ['xlsx', 'html']) {
      const request = { operation_id: 'download-' + mode + '-' + format, action: 'export', mode, format, file_name: mode };
      const out = await f.success(request);
      assert.equal(out.export.relative_path, 'cube-exports/' + mode + '.' + format);
      assert.equal(out.export.signature_verified, true);
      assert.equal(out.export.temp_cleaned, true);
      if (format === 'html') assert.match(await readFile(join(artifacts, out.export.relative_path), 'utf8'), /Detail/);
      const gestures = f.gestures();
      assert.deepEqual(await f.success(request), out);
      assert.deepEqual(f.gestures(), gestures);
    }
  }
  assert.deepEqual(f.gestures().filter(id => id.startsWith('mn.ch')), ['mn.ch', 'mn.ch-1', 'mn.ch', 'mn.ch-1']);
  assert.equal((await fixture(4, artifacts, false).success({ action: 'export', format: 'html' })).export.format, 'html');
});

test('inspect recovers a lost export reply without downloading again and unblocks reads', async t => {
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const f = fixture(4, artifacts, true, { disconnect: true });
  const operation_id = 'interrupted-detail-export';
  const result = await f.run({ operation_id, action: 'export', mode: 'form', format: 'html' });
  assert.equal(result.error?.code, 'CUBE_DETAIL_RECORDS_UNCONFIRMED');
  const { output: { state, outcome } } = await f.runtime.inspect({ operationId: operation_id });
  assert.equal(state, 'resolved', JSON.stringify(outcome));
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output.export.temp_cleaned, true);
  assert.match(await readFile(join(artifacts, outcome.output.export.relative_path), 'utf8'), /Detail/);
  assert.equal(f.gestures().filter(id => id === 'mn.ch-1').length, 1);
  assert.equal((await f.success({ action: 'read' })).mode, 'form');
});

test('refusing an oversized export restores the Cube detail panel', async t => {
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const f = fixture(4, artifacts, true, { oversized: true });
  for (const mode of ['table', 'form']) {
    const result = await f.run({ action: 'export', mode, format: 'html' });
    assert.equal(result.error?.code, 'CUBE_EXPORT_INVALID_SIGNATURE');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(Object.hasOwn(result, 'panelMutated'), false);
    assert.deepEqual(await readdir(join(artifacts, 'cube-exports')), []);
  }
  assert.equal(f.gestures().filter(id => id === 'dtForm').length, 1);
  assert.equal((await f.success({ action: 'read' })).mode, 'table');
});

for (const mode of ['form', 'table']) {
  test(`refusing an oversized ${mode} export restores the open Form selection and allows the next read`, async t => {
    const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
    t.after(() => rm(artifacts, { recursive: true, force: true }));
    const f = fixture(4, artifacts, true, { oversized: true });
    const cell = { row_index: 0, col_index: 0 };
    await f.success({ action: 'navigate', step: 'goto', record_index: 3, cell });

    const result = await f.run({ action: 'export', format: 'html', mode,
      cell: { row_index: 1, col_index: 0 }, return_to_scenario: false });
    assert.equal(result.error?.code, 'CUBE_EXPORT_INVALID_SIGNATURE');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(await readdir(join(artifacts, 'cube-exports')), []);
    assert.ok(f.cubeOpen());
    const restored = await f.success({ action: 'read' });
    assert.equal(restored.mode, 'form');
    assert.deepEqual(restored.cell, cell);
    assert.equal(restored.record_index, 3);
  });
}

for (const [request, code] of [
  [{ action: 'export', format: 'html' }, 'CUBE_EXPORT_INVALID_SIGNATURE'],
  [{ action: 'navigate', step: 'goto', record_index: 99_999 }, 'CUBE_DETAIL_RANGE'],
]) {
  test(`refusing ${request.action} restores page 2 of the open Table and allows the next read`, async t => {
    const artifacts = await mkdtemp(join(tmpdir(), 'cube-detail-'));
    t.after(() => rm(artifacts, { recursive: true, force: true }));
    const f = fixture(50_001, artifacts, true, { oversized: true });
    const cell = { row_index: 0, col_index: 0 };
    const setup = await f.success({ action: 'read', mode: 'table', cell, page: 2 });
    assert.equal(setup.page, 2);

    const result = await f.run({ ...request, cell: { row_index: 1, col_index: 0 }, return_to_scenario: false });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, code);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.ok(f.cubeOpen());
    const restored = await f.success({ action: 'read' });
    assert.equal(restored.mode, 'table');
    assert.deepEqual(restored.cell, cell);
    assert.equal(restored.page, 2);
    assert.deepEqual(restored.rows, [['50001', 'A']]);
  });
}

const workbook = new URL('../../../../docs/node-development/nodes/imports-excel/acceptance/excel-import-binding/data/sales-a.xlsx',
  import.meta.url);

function fixture(total = 50_001, artifacts, nativeExportIds = true,
  { disconnect = false, expectNativeGoto = false, oversized = false, loseFirstFindClick = false,
    delaySearchColumn = false, searchStartedWith, fromScenario = false,
    formFormatFixture = false, formFormatDisabled = false, delayGridRender = false, offscreen = false, horizontalShare = false } = {}) {
  const f = createStudioFixture();
  const { globals, document, addElement, components, controller, workflow, workspaceContext, makeStore } = f;
  const { metadata } = workspaceContext.studioWorkspace;
  metadata.artifacts = artifacts;
  const prefix = metadata.workflowRef.prefix, viewsTid = prefix + ';ViewsForm';
  const cubeTid = viewsTid + ';CubeView';
  const guid = '11111111-1111-4111-8111-111111111111', port = '22222222-2222-4222-8222-222222222222';
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const output = { FGuid: port, parent: node, FCell: { parent: node.FCell }, data: { Socket: socket } };
  node.FPorts = [{ FCollection: [output] }];
  globals.__loginomDockPreparationV1.receipts.get('prep-1').cubeTarget = { node, output, socket, outputTid: prefix + ';Graph;Source;Output_Data-0' };
  const scenario = controller.FController;
  const graph = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  graph.style.display = 'none';
  const views = addElement(document.body, 'div', { tid: viewsTid });
  const panel = { el: { dom: addElement(views, 'div', { tid: viewsTid + ';cntPorts;' + port }) } };
  const root = addElement(views, 'div', { tid: cubeTid });
  let y = 35, download;
  const history = [];
  const control = (parent, name, ext = {}, click) => {
    const el = addElement(parent, 'button', { tid: parent.getAttribute('data-tid') + ';' + name, ext });
    el.rect = { x: 200, y: y += 14, width: 120, height: 12 };
    el.click = click && (() => { history.push(name); click(); });
    return components.get(el.id);
  };
  const detail = { FDetailingType: 0, FViewManagers: [] };
  const pivot = {
    FRowHeadersRaw: [[{ Caption: 'duplicate', Level: 0, HeaderID: { DW0: 1, DW1: 2, DW2: 3, DW3: 4 },
      CaseNode: { CaseName: 'Amount', DisplayFunctionType: 1, Type: 0 } }],
      [{ Caption: 'duplicate', Level: 0, CaseNode: { CaseName: 'Amount', DisplayFunctionType: 1, Type: 1 } }]],
    FColHeadersRaw: [[{ Caption: 'Total', Level: 0, Total: true }], [{ Caption: 'West', Level: 0 }]],
  };
  if (horizontalShare) {
    pivot.FRowHeadersRaw = [['North', 'A'], ['South', 'A']].map(parts =>
      parts.map((Caption, Level) => ({ Caption, Level })));
    pivot.FColHeadersRaw = ['Значение', '% по горизонтали'].map((Caption, Type) => [
      { Caption: 'Amount', Level: -1 }, { Caption: 'Сумма', Level: -2 },
      { Caption, Level: -3, CaseNode: { CaseName: 'Amount', DisplayFunctionType: 0, Type } },
    ]);
    pivot.GetSelectionPos = ({ x, y, SubFunctionIdx }) => ({ ColIdx: x * 2 + SubFunctionIdx, RowIdx: y });
    detail.FVersion = 2;
  }
  const browseVersion = { Version: 2, Status: 4 };
  let staleBrowse = false;
  let position = 0, pageIndex = 0, count = total, loads = 0;
  const pane = offscreen ? addElement(root, 'div', { tid: cubeTid + ';cmpPivotGrid' }) : root;
  const inner = offscreen ? addElement(pane, 'div', { className: 'bg-viewers-cube-pivot-cells' }) : root;
  const cells = Array.from({ length: offscreen ? 161 : 2 }, (_, row) =>
    (offscreen ? [0] : [0, 1]).map(col => control(inner, 'pivot_' + row + '_' + col, {}, () => {
    pivot.FSelectedEl = pivot.FCellEls[row - (pivot.FromRow ?? 0)][col];
    if (horizontalShare) {
      pivot.FSelection = { x: 0, y: row, SubFunctionIdx: col };
      // The detail slice keeps the previous display when the caseless coordinates agree.
      staleBrowse = true;
      return;
    }
    detail.FCoords = pivot.FSelection = { x: col, y: row };
    count = offscreen ? 1 : col ? 0 : total;
    pageIndex = position = 0;
    loads++;
  }).el.dom));
  pivot.FCellEls = offscreen ? cells.slice(0, 28) : cells;
  if (offscreen) {
    const scroller = addElement(pane, 'div', { className: 'bg-viewers-cube-pivot-cells-scroller' });
    Object.assign(scroller, { scrollTop: 0, clientHeight: 700, scrollHeight: 4179 });
    Object.assign(inner, { scrollTop: 0, clientHeight: 700, scrollHeight: 722, dispatchEvent() {} });
    scroller.style.overflowY = 'auto';
    inner.style.overflowY = 'hidden';
    const style = globals.getComputedStyle;
    globals.getComputedStyle = el => ({ ...style(el), overflowY: el.style.overflowY });
    globals.Event = Event;
    let render;
    globals.setTimeout = callback => { render?.(); render = undefined; callback(); };
    pivot.SetScrollPos = () => {};
    scroller.dispatchEvent = () => {
      pivot.FromRow = Math.round(scroller.scrollTop * 133 / 3479);
      render = () => { pivot.FCellEls = cells.slice(pivot.FromRow, pivot.FromRow + 28); };
    };
  }
  detail.FCoords = pivot.FSelection = { x: 0, y: 0 };
  if (horizontalShare) detail.FCoords.SubFunctionIdx = 0;
  pivot.FSelectedEl = pivot.FCellEls[0][0];
  const enable = control(root, 'btnDetailing', { pressed: true }, () => { enable.pressed = !enable.pressed; });
  const type = control(root, 'btnDetailingType', {}, () => { type.menu.el.dom.style.display = 'block'; });
  const modeMenu = control(root, 'modeMenu');
  modeMenu.el.dom.className = 'x-menu';
  type.menu = { el: modeMenu.el, hide: () => { modeMenu.el.dom.style.display = 'none'; } };
  for (const [index, id] of ['dtBrowse', 'dtForm'].entries()) control(modeMenu.el.dom, id, {}, () => {
    detail.FDetailingType = index;
    modeMenu.el.dom.style.display = 'none';
    browseRoots.forEach((root, n) => { root.style.display = n === index ? 'block' : 'none'; });
  });
  type.menu.hide();
  const columns = [{ Name: 'Amount', DisplayName: 'Сумма', InGrid: true, InDetail: true, Index: 0, DataType: 3 },
    { Name: 'Group', DisplayName: 'Группа', InGrid: !formFormatFixture, InDetail: true, Index: 1, DataType: 5 }];
  if (horizontalShare) {
    columns[0].Index = 2;
    columns.push(
      { Name: 'Region', DisplayName: 'Регион', InGrid: true, Index: 0, DataType: 5 },
      { Name: 'Day', DisplayName: 'Дата', InGrid: true, Index: 3, DataType: 2 },
    );
  }
  const columnStore = makeStore(columns.map(data => ({ data })));
  const localStore = records => ({
    ...makeStore(records), getRange: () => [...records], indexOf: row => records.indexOf(row),
    getCount: () => records.length, getTotalCount: () => records.length,
    getData: () => ({ items: records }), findRecord: (property, value) => records.find(r => r.data[property] === value),
  });
  const sortable = [];
  const sortStore = localStore(sortable);
  const store = {
    isLoading: () => false,
    get loadCount() { return loads; },
    get totalCount() { return Math.min(50_000, Math.max(0, count - pageIndex * 50_000)); },
    getAt(i) {
      if (i < 0 || i >= this.totalCount) return null;
      if (horizontalShare) return { data: {
        $RowIndex: i, Amount: { ValueText: staleBrowse ? '99' : '12' }, Group: { ValueText: 'A' },
        Region: { ValueText: 'North' }, Day: { ValueText: '07.02.2025' },
      } };
      if (offscreen) {
        const row = detail.FCoords.y + 1;
        return { data: { $RowIndex: i, Amount: { ValueText: String(row * 10) }, Group: { ValueText: 'R' + row } } };
      }
      const index = i + pageIndex * 50_000;
      return { data: { $RowIndex: index, Amount: index ? { ValueText: String(index + 1) } : { HorizontalAlignment: 2, Style: 2 },
        Group: { ValueText: 'A' } } };
    },
  };
  const browseRoots = [];
  for (const form of [false, true]) {
    const rootView = addElement(root, 'div', { tid: cubeTid + (form ? ';EmbeddedBrowseForm' : ';EmbeddedBrowseView') });
    browseRoots.push(rootView);
    const toolbar = addElement(rootView, 'div', { tid: rootView.getAttribute('data-tid') + (form ? ';tlbTop' : ';tbrBrowseViewTop') });
    const grid = control(rootView, form ? 'grdDataDetail' : 'grdData', { getStore: () => columnStore });
    const browse = {
      FStatus: 4, FView: { el: { dom: browseRoots[0] } }, ViewColumnsStore: columnStore,
      FBrowseViewDataSourceController: { FDataStore: store },
      FBrowseViewDataProxyController: {
        FRequiredPrepareViewData: false, FViewDataInvalid: false, FPageSize: 50_000,
        get FTotalRowCount() { return count; }, get FPageIndex() { return pageIndex; },
      },
      FBrowseViewDataGrid: { get FCurrentSelectedCell() { return [position, 'Amount']; } },
      FBrowseViewSortingController: { FSortingStore: sortStore, FLocaleAware: false },
    };
    browse.FBrowseViewPagingPanel = { Owner: browse, SetPageIndex(index) { pageIndex = index; loads++; } };
    const flag = (id, pressed) => {
      const component = control(toolbar, id, { pressed }, () => { component.pressed = !component.pressed; });
    };
    for (const [id, on] of form ? [['btnBrowseDataGridShowRowNo', true], ['btnBrowseDataGridShowRecNo', false],
      ['btnBrowseDataGridDataTypeIcon', false], ['btnFormDataGridShowNulls', false]]
      : [['btnShowRowNo', true], ['btnShowRecNo', false], ['btnDataGridDataTypeIcon', false],
        ['btnDataGridShowNulls', false], ['btnHeaderWordWrap', false]]) flag(id, on);
    if (form) {
      detail.FViewManagers.push({ FBrowseManager: { FController: browse } });
      browse.FBrowseViewDataGrid.SelectRow = index => {
        history.push('SelectRow:' + index);
        position = index;
      };
      rootView.style.display = 'none';
      const label = control(grid.el.dom, 'colDetailName', { itemId: 'colDetailName', hidden: false });
      const technical = control(grid.el.dom, 'colName', { itemId: 'colName', hidden: true });
      for (const column of [label, technical]) {
        column.setVisible = visible => {
          assert.notEqual(column.hidden, !visible, 'Do not write unchanged visibility');
          column.hidden = !visible;
          column.el.dom.style.display = visible ? 'block' : 'none';
          assert.ok(!label.hidden || !technical.hidden, 'Keep at least one name column visible');
          history.push((visible ? 'columnshow:' : 'columnhide:') + column.itemId);
        };
        column.el.dom.click = () => assert.fail('Form column headers do not toggle visibility');
      }
      const row = control(grid.el.dom, 'form-row').el.dom;
      row.className = 'x-grid-row';
      const menu = control(document.body, 'mnContextDataDetail', {
        hide() { menu.el.dom.style.display = 'none'; },
      });
      menu.el.dom.setAttribute('data-tid', 'mnContextDataDetail');
      menu.el.dom.className = 'x-menu';
      menu.hide();
      row.contextmenu = () => { menu.el.dom.style.display = 'block'; };
      addFormat(menu.el.dom, menu);
      const amount = control(grid.el.dom, 'colDetailValue_Amount');
      amount.el.dom.textContent = '<Null>';
      technical.el.dom.style.display = 'none';
      grid.getColumnManager = () => ({ getColumns: () => [label, technical] });
      for (const [id, move] of [['First', () => 0], ['Prev', () => position - 1], ['Next', () => position + 1], ['Last', () => count - 1]])
        control(toolbar, 'btnSelect' + id, {}, () => {
          assert.ok(!expectNativeGoto, 'goto must select the indexed row directly');
          position = move();
        });
    } else {
      detail.FViewManagers.push({
        FController: browse,
        get FAppliedState() {
          if (horizontalShare) return staleBrowse ? { ...browseVersion, Version: 1 } : browseVersion;
        },
      });
      addSort(toolbar, browse);
      addFormat(toolbar);
      addSearch(toolbar, rootView, browse);
    }
    const exportMenu = control(toolbar, (form ? 'b.s' : 'btnExport') + ';CheckedMenu');
    exportMenu.el.dom.className = 'x-menu';
    const hide = () => { exportMenu.el.dom.style.display = 'none'; };
    hide();
    control(toolbar, form ? 'b.s' : 'btnExport', {
      showMenu: () => { exportMenu.el.dom.style.display = 'block'; }, menu: { el: exportMenu.el, hide },
    });
    const html = '<!DOCTYPE html><html><title>Detail</title><table></table></html>';
    const oversizedLength = 25 * 1024 * 1024 + 1;
    for (const [id, format, saveAs, stream] of [
      ['mn.ch', 'XLSX', path => copyFile(workbook, path), () => createReadStream(workbook)],
      ['mn.ch-1', 'HTML', async path => {
        await writeFile(path, html);
        if (oversized) await truncate(path, oversizedLength);
      }, () => Readable.from((function* () {
        yield Buffer.from(html);
        if (oversized) {
          const chunk = Buffer.alloc(1024 * 1024);
          for (let remaining = oversizedLength - Buffer.byteLength(html); remaining > 0; remaining -= chunk.length) {
            yield chunk.subarray(0, remaining);
          }
        }
      })())],
    ]) control(exportMenu.el.dom, nativeExportIds ? id : format, {
      xtype: 'menucheckitem', isXType: t => ['menucheckitem', 'menuitem'].includes(t), text: 'Экспорт в ' + format,
    }, () => {
      hide();
      download({ saveAs, createReadStream: stream, failure: async () => null, delete: async () => {} });
    });
  }

  function modal(name, extra = {}) {
    const dlg = addElement(document.body, 'div', { tid: cubeTid + ';ModalWindow_' + name,
      className: 'x-window', attrs: { role: 'dialog', 'aria-modal': 'true' }, ext: { modal: true, ...extra } });
    const mask = addElement(document.body, 'div', { className: 'x-mask x-border-box' });
    return { dlg, close() { dlg.remove(); mask.remove(); } };
  }
  function modelSelection() {
    let selected;
    return { select: record => { selected = record; }, getSelection: () => selected ? [selected] : [] };
  }
  function addSort(toolbar, browse) {
    control(toolbar, 'btnDataGridSort', {}, () => {
      const { dlg, close } = modal('BrowseSorting');
      const draft = sortable.map(r => ({ data: { ...r.data } }));
      const selection = modelSelection();
      const offered = localStore(columns.map(data => ({ data })));
      control(dlg, 'grdFields', { getStore: () => offered, getSelectionModel: () => selection });
      const rowElements = new Map();
      const render = record => {
        const icons = {
          colActionDelete: () => { draft.splice(draft.indexOf(record), 1); },
          colSortDirection: () => { record.data.SortDirection = 1 - record.data.SortDirection; },
          colCaseSensitive: () => { record.data.CaseSensitive = !record.data.CaseSensitive; },
        };
        const points = Object.fromEntries(Object.entries(icons).map(([id, click]) => [id, control(dlg, id, {}, click).el.dom]));
        rowElements.set(record, { querySelector: selector => points[selector.split('"')[1]] });
      };
      for (const record of draft) render(record);
      control(dlg, 'grdSorting', { getStore: () => localStore(draft), getView: () => ({ getNode: row => rowElements.get(row) }) });
      control(dlg, 'btnSortingAdd', {}, () => {
        const record = { data: { ...selection.getSelection()[0].data, SortDirection: 0, CaseSensitive: false } };
        draft.push(record);
        render(record);
      });
      const ctrl = browse.FBrowseViewSortingController;
      let locale = ctrl.FLocaleAware;
      control(dlg, 'chkLocaleAware', { getValue: () => locale, setValue: value => { locale = value; } });
      control(dlg, 'btnApply', {}, () => {
        sortable.splice(0, sortable.length, ...draft);
        ctrl.FLocaleAware = locale;
        close();
      });
      control(dlg, 'btnCancel', {}, close);
    });
  }
  function addFormat(parent, menu) {
    control(parent, 'btnDataGridFormat', { disabled: Boolean(menu && formFormatDisabled) }, () => {
      menu?.hide();
      const draft = columns.map(data => ({ data: { ...data, InGrid: menu ? data.InDetail ?? data.InGrid : data.InGrid } }))
        .sort((a, b) => a.data.Index - b.data.Index);
      const selection = modelSelection();
      const format = {
        FFormatPanelController: {},
        RestoreFieldOrderHandler() { draft.sort((a, b) => columns.findIndex(c => c.Name === a.data.Name)
          - columns.findIndex(c => c.Name === b.data.Name)); },
        MoveSelectedRecords([record], delta) {
          const index = draft.indexOf(record);
          draft.splice(index, 1);
          draft.splice(index + delta, 0, record);
        },
        ResetWidthsHandler() { for (const { data } of draft) data.Width = 0; },
        ResetFormatsHandler() { for (const { data } of draft) data.DisplayFormat = ''; },
      };
      const { dlg, close } = modal('BrowseFormat', { Controller: { FModalWindowContent: format } });
      const icons = new Map(draft.map(record => [record, control(dlg, 'visibility-' + record.data.Name, {}, () => {
        record.data.InGrid = !record.data.InGrid;
      }).el.dom]));
      control(dlg, 'grdFields', { getStore: () => localStore(draft), getSelectionModel: () => selection,
        getView: () => ({ getNode: record => ({ querySelector: () => icons.get(record) }) }) });
      control(dlg, 'btnApply', {}, () => {
        draft.forEach(({ data: { InGrid, ...data } }, Index) =>
          Object.assign(columns.find(c => c.Name === data.Name), data, { Index, [menu ? 'InDetail' : 'InGrid']: InGrid }));
        close();
      });
      control(dlg, 'btnCancel', {}, close);
    });
  }
  function addSearch(toolbar, rootView, browse) {
    const menu = control(rootView, 'searchMenu').el.dom;
    menu.className = 'x-menu';
    menu.style.display = 'none';
    const value = (name, initial, extra = {}) => {
      let current = initial;
      return { name, getValue: () => current, setValue: next => { current = next; }, ...extra };
    };
    const mode = [0, 1, 2].map(inputValue => value('mode', false, { inputValue }));
    let enableColumnAt = 0;
    const setColumnMode = mode[2].setValue;
    mode[2].setValue = checked => {
      setColumnMode(checked);
      if (checked && delaySearchColumn) enableColumnAt = elapsed + 160;
    };
    const searchText = control(toolbar, 'cbbHeaderSearch', value('query', '', { inputEl: { dom: {} } }));
    const scope = control(menu, 'cbxSearchColumn', value('column', '', {
      valueField: 'Name', getStore: () => localStore(columns.map(data => ({ data }))), fireEvent() {},
      isDisabled: () => elapsed < enableColumnAt,
    }));
    control(menu, 'rgpSearchMode', { items: { items: mode } });
    const compareGroup = control(menu, 'rgpSearchCompareType');
    let compareType = 0;
    compareGroup.items = { items: ['содержит', 'с начала', 'точное совпадение'].map((boxLabel, inputValue) =>
      control(compareGroup.el.dom, 'radiofield-' + inputValue, {
        boxLabel, inputValue, getValue: () => compareType === inputValue,
        setValue: checked => { if (checked) compareType = inputValue; },
      })) };
    const sensitive = control(menu, 'chbSearchCaseSensitive', value('case', false));
    browse.FBrowseViewSearch = {};
    let selectedColumn = 'Amount';
    Object.defineProperty(browse.FBrowseViewDataGrid, 'FCurrentSelectedCell',
      { get: () => [position, selectedColumn] });
    const searchParams = () => ({ SearchText: searchText.getValue(), CaseSensitive: sensitive.getValue(),
      CompareType: compareType, SearchMode: mode[1].getValue() ? 1 : 0 });
    const submit = fromStart => {
      position = fromStart ? 0 : position + 1;
      selectedColumn = scope.getValue();
      Object.assign(browse.FBrowseViewSearch, {
        FSearchParamsCached: searchParams(),
        FSearchResults: { [selectedColumn + '%' + position]: true },
      });
    };
    control(menu, 'btnFind', { text: 'Искать с начала' }, () => {
      if (loseFirstFindClick) {
        loseFirstFindClick = false;
        return;
      }
      if (scope.isDisabled()) return;
      if (!searchStartedWith) return submit(true);

      const mask = searchStartedWith === 'mask' ? addElement(rootView, 'div', { className: 'x-mask' }) : null;
      if (!mask) browse.FBrowseViewSearch.FSearchParamsCached = searchParams();
      const finishAt = elapsed + 4000;
      searchTick = () => {
        mask?.remove();
        if (elapsed < finishAt) return;
        searchTick = null;
        submit(true);
      };
    });
    control(menu, 'btnFindAgain', { text: 'Поиск' }, () => submit(false));
    control(menu, 'btnSearchCancel', {}, () => { menu.style.display = 'none'; });
    control(toolbar, 'btnHeaderSearch', { menu: { el: { dom: menu } }, showMenu: () => { menu.style.display = 'block'; } });
  }
  class CubeViewVendor {}
  class CubeView {}
  class ViewsForm {}
  const view = Object.assign(new CubeView(), { FStatus: 4, FView: { el: { dom: root } },
    FPivotGrid: pivot, FDetailingController: detail,
    FPivotDataSource: { RowHeaderStore: { ItemsCount: cells.length }, ColHeaderStore: { ItemsCount: cells[0].length } } });
  const active = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
  const viewsModel = Object.assign(new ViewsForm(), {
    FView: { el: { dom: views } }, FModelNode: node.data, FActiveViewGuid: guid,
    FPortList: { [port]: { Type: 0, Panel: panel } },
    FCardsContextMenu: {}, Items: { pnlVendors: { el: { dom: addElement(views, 'div') } } },
    FViewDescList: { [guid]: { BaseView: view, PortPanel: panel, Vendor: new CubeViewVendor() } },
  });
  const nodeTid = prefix + ';Graph;Source';
  const drawing = addElement(graph, 'div', { tid: nodeTid });
  output.FType = 1;
  scenario.FDiagram = {
    FNodes: { FCollection: [node] }, TestIdentifier: { GetId: () => nodeTid + ';Output_Data-0' },
    FmxGraph: { container: graph, getSelectionCells: () => [node.FCell],
      view: { getState: () => ({ shape: { node: drawing } }) } },
  };
  const launch = control(graph, 'launcher', {}, () => {
    controller.FController = viewsModel;
    controller.Node.data.node = active;
    viewsModel.FActiveViewGuid = null;
    root.style.display = graph.style.display = 'none';
    views.style.display = 'block';
  });
  launch.el.dom.setAttribute('data-tid', nodeTid + ';Visualizers');
  const viewerCard = control(panel.el.dom, 'ViewerCard', {}, () => {
    viewsModel.FActiveViewGuid = guid;
    root.style.display = 'block';
    if (delayGridRender) pivot.FCellEls = [];
  });
  viewsModel.FViewDescList[guid].ViewerCard = { FView: viewerCard };
  const crumbTid = prefix + ';Navigation>Scenario';
  metadata.workspacePreparation.state.workflow_ref.navigation_path = [{ tid: crumbTid }];
  const crumb = control(views, 'crumb', { _node: { data: { node: workflow } } }, () => {
    controller.FController = scenario;
    controller.Node.data.node = workflow;
    graph.style.display = 'block';
    views.style.display = 'none';
    if (fromScenario) detail.FCoords = pivot.FSelection = pivot.FSelectedEl = null;
  });
  crumb.el.dom.setAttribute('data-tid', crumbTid);
  controller.FController = viewsModel;
  controller.Node.data.node = active;
  if (fromScenario) crumb.el.dom.click();
  let stage, elapsed = 0, searchTick;
  class FixtureDate extends Date {
    static now() { return Date.now() + elapsed; }
  }
  const page = {
    async evaluate(source) {
      const state = [...source.matchAll(/,"step":"([^"]+)"/g)];
      stage = state.at(-1)?.[1] ?? stage;
      return structuredClone(await runInNewContext(source, globals));
    },
    waitForTimeout(ms) {
      if (horizontalShare && staleBrowse && stage === 'detail_ready') {
        staleBrowse = false;
        return;
      }
      if (stage === 'resolve_cell' && delayGridRender && !pivot.FCellEls.length) {
        pivot.FCellEls = cells;
        return;
      }
      if (stage?.startsWith('search_')) {
        elapsed += ms;
        searchTick?.();
        return;
      }
      throw Error('Fixture unexpectedly waited at ' + stage);
    },
    waitForEvent() { return new Promise(resolve => { download = resolve; }); },
    mouse: { click: (x, y2, options) => {
      const target = document.elementFromPoint(x, y2);
      if (options?.button === 'right') target.contextmenu();
      else target.click();
    } },
  };
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    execute: async code => {
      const result = structuredClone(await runInNewContext(code, { Date: FixtureDate })(page));
      if (disconnect && result.phase === 'downloaded') {
        disconnect = false;
        throw Error('Lost download response');
      }
      return result;
    } });
  let id = 0;
  const run = patch => {
    elapsed = 0;
    if (!fromScenario) {
      controller.FController = viewsModel;
      controller.Node.data.node = active;
      graph.style.display = 'none';
      views.style.display = 'block';
    }
    return runtime.runStudioOp(findStudioOp('dock_visualizer_cube_detail_records'), {
    operation_id: 'detail-' + (++id), document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'source',
    output_port: 'Output_Data-0', return_to_scenario: false, ...patch,
    });
  };
  return { run, runtime, gestures: () => [...history],
    cubeOpen: () => controller.FController === viewsModel && viewsModel.FActiveViewGuid === guid,
    async success(patch) {
      const result = await run(patch);
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.package_saved, false);
      return result.output;
    },
    async refuse(patch, code, { status = 'NOT_APPLIED' } = {}) {
      const result = await run(patch);
      assert.equal(result.status, status, JSON.stringify(result));
      assert.equal(result.error?.code, code);
      assert.equal(result.cleanup_complete, true);
    },
  };
}
