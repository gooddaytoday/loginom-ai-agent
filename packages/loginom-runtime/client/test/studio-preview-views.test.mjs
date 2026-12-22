import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {previewWireSize} from '../lib/user-preview-budget.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {operation_id: 'preview', document_id: 'doc-1', workflow_id: 'wf-1', action: 'read'};

function previewFixture({window = false} = {}) {
  const ui = createStudioFixture({readOnly: true});
  const parent = ui.addElement(ui.document.body, 'div', {
    tid: window ? 'ModelForm;PreviewWindow' : 'ModelForm;pnlDown',
    className: window ? 'x-window' : '', ext: {},
  });
  const root = ui.addElement(parent, 'div', {tid: 'ModelForm;PreviewWindow;PreviewForm', ext: {}});
  const model = ui.controller.FController;
  model.FPreviewManager = {FPreviewForm: {FView: ui.components.get(root.id)}};
  return {...ui, root, parent};
}

async function invoke(ui, name, args = {}, verify = false) {
  const op = findStudioOp(name);
  assert.ok(op, name);
  assert.equal(op.mutates_package, false);
  const parameters = {...request, ...args};
  validateActionParameters(op.tool.inputSchema, parameters);
  const draft = op.prepare(parameters, ui.workspaceContext);
  const task = {...draft.browserTask, operationId: request.operation_id, deadline: Date.now() + 2000};
  const code = verify ? op.verifyCode(task) : `async page => ${op.browserCode(task)}`;
  const receipt = await runInNewContext(code, {})(ui.page);
  if (receipt.status === 'SUCCEEDED') {
    validateActionParameters(op.action.output_schema, receipt.output, 'output');
    assert.ok(previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) <= task.budget);
  }
  op.validateReceipt({parameters: draft.parameters}, receipt);
  return JSON.parse(JSON.stringify(receipt));
}

function mockClipboard(ui, readSelection) {
  let clipboard = 'fixture baseline';
  ui.page.context = () => ({async grantPermissions(grants) {
    assert.deepEqual(Array.from(grants), ['clipboard-read','clipboard-write']);
  }});
  const evaluate = ui.page.evaluate;
  ui.page.evaluate = async (...args) => args[0] === 'navigator.clipboard.readText()' ? clipboard : evaluate(...args);
  ui.page.keyboard = {async press(key) {
    assert.equal(key, 'ControlOrMeta+c');
    clipboard = readSelection();
  }};
  return () => clipboard;
}

async function checkLongCopy(ui, tool, args, text, readClipboard) {
  const result = await invoke(ui, tool, args);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.clipboard_changed, true);
  assert.equal(result.output.response_truncated, true);
  assert.equal(result.output.value_truncated, true);
  assert.equal(readClipboard(), text);
  for (const prefix of [result.output.display_text, result.output.copied_text]) {
    assert.ok(prefix.length > 0 && prefix.length < text.length && text.startsWith(prefix));
    assert.ok(prefix.isWellFormed());
  }
  assert.deepEqual(await invoke(ui, tool, args, true), result);
  assert.equal((await invoke(ui, tool)).status, 'SUCCEEDED');
}

function tableFixture(options) {
  const ui = previewFixture(options);
  const dataset = ui.addElement(ui.root, 'div', {tid: 'PreviewForm;DataSetForm', ext: {}});
  const grid = ui.addElement(dataset, 'div', {tid: 'DataSetForm;grdDataTable', ext: {}});
  const store = ui.makeStore([]);
  const locked = {testIdentifier: 'lockedHeaderCt'};
  const normal = {testIdentifier: 'normalHeaderCt'};
  const headers = [locked, normal].map((ownerCt, index) => {
    const header = ui.addElement(grid, 'div', {
      tid: 'DataSetForm;normalHeaderCt;' + (index ? 'other_key' : 'Probe'),
      ext: {dataIndex: index ? 'other_key' : 'Probe', text: 'Общая', ownerCt, locked: !index},
    });
    return ui.components.get(header.id);
  });
  const cmp = ui.components.get(grid.id);
  cmp.lockedGrid = {headerCt: locked};
  cmp.normalGrid = {headerCt: normal};
  cmp.getColumnManager = () => ({getColumns: () => headers});
  cmp.getStore = () => store;
  const modeButton = ui.addElement(dataset, 'button', {tid: 'DataSetForm;btnTable', className: 'x-btn-pressed'});
  modeButton.rect.y = 320;

  return {...ui, dataset, grid, headers};
}

test('reads an active empty locked grid in the dock on a read-only package', async () => {
  const ui = tableFixture();
  const receipt = await invoke(ui, 'dock_preview_table');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.view_mode, 'grid');
  assert.equal(receipt.output.total_rows, 0);
  assert.equal(receipt.output.visible_rows_count, 0);
  assert.deepEqual(receipt.output.columns.map(({name, group}) => [name, group]),
    [['Probe', 'locked'], ['other_key', 'normal']]);
  assert.equal(receipt.output.package_saved, false);
});

test('reads an empty dataIndex row numberer with a schema-valid column name', async () => {
  const ui = tableFixture();
  const header = ui.addElement(ui.grid, 'div', {tid: 'DataSetForm;lockedHeaderCt;colRowNo',
    ext: {dataIndex: '', menuDisabled: true, ownerCt: ui.headers[0].ownerCt}});
  ui.headers.unshift(ui.components.get(header.id));
  const receipt = await invoke(ui, 'dock_preview_table');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.columns[0].name, '__row_number__');
});

test('probes grid edits only while focus is inside the grid', async t => {
  for (const [probe, canFocus] of [['delete', true], ['delete', false], ['paste', false]]) {
    await t.test(`${probe}, focus ${canFocus ? 'available' : 'unavailable'}`, async () => {
      const ui = tableFixture();
      const record = {data: {Probe: 'unchanged'}};
      const store = ui.makeStore([record]);
      ui.components.get(ui.grid.id).getStore = () => store;
      const view = ui.addElement(ui.grid, 'div', {tid: 'grdDataTable;tbl', ext: {getRecord: () => record}});
      const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
      const cell = ui.addElement(line, 'div', {tid: 'lockedHeaderCt;Probe_0',
        className: 'x-grid-cell', text: record.data.Probe});
      cell.rect.x = 400;
      ui.document.activeElement = ui.document.body;
      cell.focus = () => { if (canFocus) ui.document.activeElement = cell; };
      ui.page.mouse = {async click(x, y) {
        assert.equal(ui.document.elementFromPoint(x, y), cell);
        cell.classList.add('x-grid-cell-selected');
      }};
      const presses = [];
      let clipboard = 'fixture baseline';
      ui.page.context = () => ({async grantPermissions() {}});
      const evaluate = ui.page.evaluate;
      ui.page.evaluate = async (code, arg) => {
        if (code === 'navigator.clipboard.readText()') return clipboard;
        if (typeof code === 'function') { clipboard = arg; return; }
        return evaluate(code, arg);
      };
      ui.page.keyboard = {async press(key) { presses.push(key); }};
      const receipt = await invoke(ui, 'dock_preview_table', {action: 'select_and_copy', surface: 'grid',
        columns: ['Probe'], probe_readonly_edit: probe});
      assert.equal(clipboard, 'fixture baseline');
      if (canFocus) {
        assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
        assert.equal(receipt.output.readonly_edit_unchanged, true);
        assert.ok(ui.document.activeElement === cell);
        assert.deepEqual(presses, ['Delete']);
      } else {
        assert.deepEqual(presses, []);
        assert.equal(receipt.error?.code, 'PREVIEW_FOCUS_UNAVAILABLE');
      }
    });
  }
});

test('refuses the collapsed dock and the off-screen floated window', async () => {
  for (const window of [false, true]) {
    const ui = tableFixture({window});
    if (window) ui.parent.rect.x = -10000;
    else ui.components.get(ui.parent.id).collapsed = 'bottom';
    if (window) ui.root.rect.x = -10000;
    const receipt = await invoke(ui, 'dock_preview_table');
    assert.equal(receipt.status, 'NOT_APPLIED');
    assert.equal(receipt.error?.code, 'PREVIEW_NOT_OPEN');
  }
});

test('verification confirms the same visible result without replay', async () => {
  const ui = tableFixture({window: true});
  const first = await invoke(ui, 'dock_preview_table');
  assert.equal(first.status, 'SUCCEEDED');
  assert.deepEqual(await invoke(ui, 'dock_preview_table', {}, true), first);
  ui.headers[0].hidden = true;
  const changed = await invoke(ui, 'dock_preview_table', {}, true);
  assert.equal(changed.error?.code, 'PREVIEW_UNCONFIRMED');
});

test('mode changes leave the package clean and an unconfirmed gesture requires recovery', async () => {
  const ui = tableFixture();
  const args = {action: 'set_mode', view_mode: 'form'};
  const button = ui.addElement(ui.dataset, 'button', {tid: 'DataSetForm;btnForm'});
  button.rect.y = 370;
  ui.page.mouse = {async click() { throw Error('PREVIEW_UNCONFIRMED'); }};
  const uncertain = await invoke(ui, 'dock_preview_table', args);
  assert.equal(uncertain.status, 'AMBIGUOUS');
  assert.equal(uncertain.effect_possible, true);
  assert.equal(uncertain.cleanup_complete, false);

  ui.page.mouse = {async click(x, y) {
    assert.equal(ui.document.elementFromPoint(x, y), button);
    ui.grid.remove();
    ui.components.get(ui.dataset.id).Controller = {FDataTable: {FTotalRowCount: 0}};
    ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {
      getStore: () => ui.makeStore([]),
    }});
    button.classList.add('x-btn-pressed');
  }};
  const result = await invoke(ui, 'dock_preview_table', args);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await invoke(ui, 'dock_preview_table', args, true), result);
});

test('reads localized grid cells from each half without duplicating row counts', async () => {
  const ui = tableFixture();
  const records = [{data: {Probe: null, other_key: false}}];
  const store = ui.makeStore(records, {totalCount: 60});
  ui.components.get(ui.grid.id).getStore = () => store;
  for (const [i, header] of ui.headers.entries()) {
    const view = ui.addElement(ui.grid, 'div', {tid: `grd-${i};tbl`, ext: {
      getStore: () => store, getRecord: () => records[0], indexOf: () => 0,
    }});
    const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
    ui.addElement(line, 'div', {tid: `normalHeaderCt;${header.dataIndex}_0`,
      className: 'x-grid-cell', text: i === 0 ? '<null>' : 'false'});
  }
  const receipt = await invoke(ui, 'dock_preview_table');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.total_rows, 60);
  assert.equal(receipt.output.visible_rows_count, 1);
  assert.deepEqual(receipt.output.sample[0].cells.map(c => [c.column, c.display_text, c.is_null]),
    [['Probe', '<null>', true], ['other_key', 'false', false]]);

  const truncated = 'я'.repeat(4997) + '\ufffd…';
  ui.grid.querySelectorAll('.x-grid-cell')[1].textContent = truncated;
  const result = await invoke(ui, 'dock_preview_table');
  const cell = result.output.sample[0].cells[1];
  assert.equal(cell.display_text, truncated);
  assert.equal(cell.contains_replacement, true);
  assert.equal(cell.value_truncated, true);
});

function formFixture(fieldCount, totalRows) {
  const ui = tableFixture();
  ui.grid.remove();
  const dataset = ui.components.get(ui.dataset.id);
  const dataTable = {FTotalRowCount: totalRows};
  dataset.Controller = {FDataTable: dataTable};
  const records = Array.from({length: fieldCount}, (_, i) => ({data: {
    Name: 'Column' + i, DisplayName: 'Метка', DataType: 5, Value: 'Value' + i,
  }}));
  const form = ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {
    getStore: () => ui.makeStore(records),
  }});
  const header = ui.addElement(form, 'div', {tid: 'grdDataForm;colFormValue', ext: {}});
  ui.components.get(form.id).getColumnManager = () => ({getColumns: () => [ui.components.get(header.id)]});
  const view = ui.addElement(form, 'div', {tid: 'grdDataForm;tbl', ext: {
    getRecord: line => records[view.children.indexOf(line)],
  }});
  const cells = records.map((record, i) => {
    const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
    const cell = ui.addElement(line, 'div', {
      tid: 'grdDataForm;colFormValue_' + i, className: 'x-grid-cell', text: record.data.Value,
    });
    cell.rect = line.rect = {x: 400, y: 80 + i * 12, width: 120, height: 12};
    return cell;
  });
  ui.addElement(ui.dataset, 'button', {tid: 'DataSetForm;btnForm', className: 'x-btn-pressed'});
  return {...ui, form, dataTable, cells, records};
}

test('moves a form field through the record context menu in both directions', async t => {
  for (const [direction, suffix, start] of [
    ['up', 'mniMoveUp', 1], ['down', 'mniMoveDown', 0], ['down', 'mn;mn.i-1', 0],
  ]) {
    await t.test(suffix, async () => {
      const ui = formFixture(2, 1);
      const label = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormDisplayName', ext: {}});
      const manager = ui.components.get(ui.form.id).getColumnManager();
      const columns = manager.getColumns();
      columns.unshift(ui.components.get(label.id));
      ui.components.get(ui.form.id).getColumnManager = () => ({getColumns: () => columns});
      const menu = ui.addElement(ui.document.body, 'div', {tid: 'DataSetForm;grdDataForm;mn', className: 'x-menu'});
      const item = ui.addElement(menu, 'div', {tid: 'DataSetForm;' + suffix});
      item.rect.x = 600;
      menu.style.display = item.style.display = 'none';
      ui.page.mouse = {async click(x, y, options) {
        const hit = ui.document.elementFromPoint(x, y);
        if (options?.button === 'right') {
          assert.equal(hit, ui.cells[start]);
          menu.style.display = item.style.display = '';
          return;
        }
        assert.equal(hit, item);
        ui.records.reverse();
        menu.style.display = item.style.display = 'none';
      }};
      ui.page.keyboard = {async press(key) {
        assert.equal(key, 'Escape');
        menu.style.display = item.style.display = 'none';
      }};
      const result = await invoke(ui, 'dock_preview_table', {
        action: 'form_configure', move_field: {name: 'Column' + start, direction},
      });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(result.output.fields.map(field => field.name), ['Column1', 'Column0']);
    });
  }
});

test('reads all record keys for the count and refuses disabled navigation', async () => {
  const ui = formFixture(55, 1);
  const {cells} = ui;
  ui.addElement(ui.dataset, 'button', {tid: 'DataSetForm;tlbDataPreview;btnSelectLast', ext: {disabled: true}});
  const receipt = await invoke(ui, 'dock_preview_table');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.fields_total, 55);
  assert.equal(receipt.output.fields.length, 50);
  assert.equal(receipt.output.fields_truncated, true);
  const refused = await invoke(ui, 'dock_preview_table', {action: 'form_navigate', step: 'last'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.error?.code, 'PREVIEW_NAVIGATION_DISABLED');

  let pointer, start;
  const select = (first, last) => {
    for (const [i, cell] of cells.entries()) {
      cell.classList.remove('x-grid-cell-selected');
      if (i >= first && i <= last) cell.classList.add('x-grid-cell-selected');
    }
  };
  const indexAt = (x, y) => cells.indexOf(ui.document.elementFromPoint(x, y));
  ui.page.mouse = {
    async click(x, y) { const i = indexAt(x, y); select(i, i); },
    async move(x, y) { pointer = indexAt(x, y); },
    async down() { start = pointer; },
    async up() { select(start, pointer); },
  };
  const readClipboard = mockClipboard(ui, () => cells.filter(cell => cell.classList.contains('x-grid-cell-selected'))
    .map(cell => cell.textContent).join('\n'));
  for (const indexes of [[50], [54], [49, 50]]) {
    const result = await invoke(ui, 'dock_preview_table', {
      action: 'select_and_copy', surface: 'form', columns: indexes.map(i => 'Column' + i), copy: true,
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.copied_text, indexes.map(i => 'Value' + i).join('\n'));
  }
  const selection = {action: 'select_and_copy', surface: 'form', columns: ['Column54'], copy: false};
  const short = await invoke(ui, 'dock_preview_table', selection);
  assert.equal(short.status, 'SUCCEEDED', JSON.stringify(short));
  assert.equal(short.output.display_text, 'Value54');
  assert.equal(short.output.value_truncated, undefined);
  cells[54].textContent = 'a'.repeat(6000);
  const clipped = await invoke(ui, 'dock_preview_table', selection);
  assert.equal(clipped.status, 'SUCCEEDED', JSON.stringify(clipped));
  assert.equal(clipped.output.display_text, 'a'.repeat(4999) + '…');
  assert.equal(clipped.output.value_truncated, true);
  assert.equal(clipped.output.response_truncated, undefined);
  const longText = '界'.repeat(5000);
  cells[54].textContent = longText;
  await checkLongCopy(ui, 'dock_preview_table', {
    action: 'select_and_copy', surface: 'form', columns: ['Column54'], copy: true,
  }, longText, readClipboard);
});

test('reports the committed form row after search blurs a pending row input', async () => {
  const ui = formFixture(1, 10);
  const [valueCell] = ui.cells;
  const tool = 'dock_preview_table';
  let committedRow = 2;
  ui.dataTable.getSelectionModel = () => ({getCurrentPosition: () => ({row: committedRow - 1})});
  const addInput = (tid, x) => {
    const field = ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;' + tid});
    const input = ui.addElement(field, 'input');
    input.rect.x = x;
    input.value = '';
    return input;
  };
  const rowInput = addInput('fldRowNumber', 250);
  rowInput.value = '2';
  const searchInput = addInput('fldDisplayNameSearch', 400);
  const searchHeader = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormDisplayName', ext: {}});
  const form = ui.components.get(ui.form.id);
  const [valueHeader] = form.getColumnManager().getColumns();
  form.getColumnManager = () => ({getColumns: () => [valueHeader, ui.components.get(searchHeader.id)]});
  ui.page.mouse = {async click(x, y) {
    const target = ui.document.elementFromPoint(x, y);
    if (ui.document.activeElement === rowInput && target !== rowInput) {
      committedRow = Number(rowInput.value);
      valueCell.textContent = 'Value from row ' + committedRow;
    }
    ui.document.activeElement = target;
    if (target === valueCell) valueCell.classList.add('x-grid-cell-selected');
  }};
  ui.page.keyboard = {
    async press(key) { assert.equal(key, 'ControlOrMeta+a'); },
    async type(text) { rowInput.value = text; },
    async insertText(text) { searchInput.value = text; },
  };

  const kept = await invoke(ui, tool, {action: 'form_navigate', row_input: '5', commit: 'keep'});
  assert.equal(kept.status, 'SUCCEEDED', JSON.stringify(kept));
  assert.equal(kept.output.row_number, 2);
  assert.equal(kept.output.row_input_text, '5');

  const searched = await invoke(ui, tool, {action: 'form_search', query: 'Метка'});
  assert.equal(searched.status, 'SUCCEEDED', JSON.stringify(searched));
  const read = await invoke(ui, tool, {action: 'read'});
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.row_number, 5);
  assert.equal(read.output.selected_row, 5);

  const copy = await invoke(ui, tool, {action: 'select_and_copy', surface: 'form', row: 5});
  assert.equal(copy.status, 'SUCCEEDED', JSON.stringify(copy));
  assert.equal(copy.output.row_number, 5);
  assert.equal(copy.output.selected_row, 5);
  assert.equal(copy.output.display_text, 'Value from row 5');
});

test('refuses to copy a different form row committed by the selection click', async () => {
  const ui = formFixture(1, 10);
  const [valueCell] = ui.cells;
  const tool = 'dock_preview_table';
  let committedRow = 2;
  ui.dataTable.getSelectionModel = () => ({getCurrentPosition: () => ({row: committedRow - 1})});
  const field = ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;fldRowNumber'});
  const rowInput = ui.addElement(field, 'input');
  rowInput.rect.x = 250;
  rowInput.value = '2';
  ui.page.mouse = {async click(x, y) {
    const target = ui.document.elementFromPoint(x, y);
    if (target === valueCell) {
      if (ui.document.activeElement === rowInput) {
        committedRow = Number(rowInput.value);
        valueCell.textContent = 'Value from row ' + committedRow;
      }
      valueCell.classList.add('x-grid-cell-selected');
    }
    ui.document.activeElement = target;
  }};
  const readClipboard = mockClipboard(ui, () => valueCell.textContent);
  const press = ui.page.keyboard.press;
  ui.page.keyboard = {
    async press(key) { if (key !== 'ControlOrMeta+a') await press(key); },
    async type(text) { rowInput.value = text; },
  };
  const keepRow = row_input => invoke(ui, tool, {action: 'form_navigate', row_input, commit: 'keep'});
  const copy = {action: 'select_and_copy', surface: 'form', columns: ['Column0'], copy: true};

  const kept = await keepRow('5');
  assert.equal(kept.status, 'SUCCEEDED', JSON.stringify(kept));
  assert.equal(kept.output.row_number, 2);
  assert.equal(kept.output.row_input_text, '5');

  const refused = await invoke(ui, tool, {...copy, row: 2});
  assert.equal(committedRow, 5);
  assert.equal(refused.error?.code, 'PREVIEW_CELL_UNAVAILABLE', JSON.stringify(refused));
  assert.equal(readClipboard(), 'fixture baseline');

  const matching = await invoke(ui, tool, {...copy, row: 5});
  assert.equal(matching.status, 'SUCCEEDED', JSON.stringify(matching));
  assert.equal(matching.output.display_text, 'Value from row 5');
  assert.equal(matching.output.copied_text, 'Value from row 5');
  assert.equal(readClipboard(), 'Value from row 5');

  const next = await keepRow('6');
  assert.equal(next.status, 'SUCCEEDED', JSON.stringify(next));
  assert.equal(next.output.row_number, 5);
  const implicit = await invoke(ui, tool, copy);
  assert.equal(implicit.status, 'SUCCEEDED', JSON.stringify(implicit));
  assert.equal(implicit.output.row_number, 6);
  assert.equal(implicit.output.display_text, 'Value from row 6');
  assert.equal(implicit.output.copied_text, 'Value from row 6');
  assert.equal(readClipboard(), 'Value from row 6');
});

test('reads truncation flags in VariablesForm and enforces headless clipboard access', async () => {
  const ui = previewFixture();
  const record = {data: {Name: 'Expr1', DisplayName: 'Результат', DataType: 3, ValueVariant: 1234.5, Description: ''}};
  const store = ui.makeStore([record]);
  const grid = ui.addElement(ui.root, 'div', {tid: 'VariablesForm;grdValuePreview', ext: {getStore: () => store}});
  const header = ui.addElement(grid, 'div', {tid: 'VariablesForm;colValue', ext: {dataIndex: 'Value', text: 'Значение'}});
  ui.components.get(grid.id).getColumnManager = () => ({getColumns: () => [ui.components.get(header.id)]});
  const view = ui.addElement(grid, 'div', {tid: 'VariablesForm;grdValuePreview;tbl', ext: {getRecord: () => record}});
  const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
  const cell = ui.addElement(line, 'div', {
    tid: 'VariablesForm;colValue_Expr1', className: 'x-grid-cell', text: '1\u00a0234,50',
  });
  const receipt = await invoke(ui, 'dock_preview_structured');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.kind, 'variables');
  assert.equal(receipt.output.rows[0].display_value, '1\u00a0234,50');
  assert.equal(receipt.output.rows[0].value_truncated, false);
  assert.equal(receipt.output.rows[0].contains_replacement, false);
  const e8012 = 'a'.repeat(4997) + '\ufffd…';
  for (const [text, expected, replacement] of [
    ['a'.repeat(6000), 'a'.repeat(4999) + '…', false],
    [e8012, e8012, true],
  ]) {
    cell.textContent = text;
    const result = await invoke(ui, 'dock_preview_structured', {action: 'read', kind: 'variables'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.rows[0].display_value, expected);
    assert.equal(result.output.rows[0].value_truncated, true);
    assert.equal(result.output.rows[0].contains_replacement, replacement);
    assert.equal(result.output.response_truncated, undefined);
  }
  ui.workspaceContext.studioWorkspace.metadata.browserWindowMode = 'headed';
  await assert.rejects(invoke(ui, 'dock_preview_structured', {action: 'copy_cell', row: 1}),
    /requires an isolated headless CLI browser/);
});

test('uses the visible shared columns menu and targets duplicate labels by technical name', async () => {
  const ui = tableFixture();
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'normalHeaderCt;Probe;mn', className: 'x-menu'});
  const item = ui.addElement(menu, 'div', {tid: 'Probe;mn;columnItem'});
  const submenu = ui.addElement(menu, 'div', {tid: 'Probe;mn;columnItem;mn', className: 'x-menu'});
  const headers = ui.headers.map(c => c.el.dom);
  headers.forEach((el, i) => { el.rect.x = 20 + i * 150; });
  const trigger = ui.addElement(headers[0], 'div', {className: 'x-column-header-trigger'});
  trigger.rect = {x: 120, y: 20, width: 15, height: 28};
  const checks = ui.headers.map((c, i) => ui.addElement(submenu, 'div', {
    tid: 'Probe;mn;columnItem;mn;mn.ch' + (i ? '-1' : ''),
    text: 'Общая', ext: {checked: true, headerId: c.id},
  }));
  [menu, item, submenu, ...checks].forEach((el, i) => { el.rect.x = 340 + i * 150; });
  function closeMenu() {
    for (const el of [menu, item, submenu, ...checks]) el.style.display = 'none';
  }
  closeMenu();
  const gestures = [];
  ui.page.mouse = {
    async move(x) {
      if (x === item.rect.x + item.rect.width / 2) {
        for (const el of [submenu, ...checks]) el.style.display = 'block';
      }
    },
    async click(x, y) {
      const hit = ui.document.elementFromPoint(x, y);
      if (hit === trigger) {
        gestures.push('open');
        for (const el of [menu, item]) el.style.display = 'block';
      } else {
        const i = checks.indexOf(hit);
        assert.equal(i, 1);
        gestures.push('other_key');
        ui.components.get(hit.id).checked = false;
        ui.components.get(headers[i].id).hidden = true;
        headers[i].style.display = 'none';
      }
    },
  };
  ui.page.keyboard = {async press(key) { assert.equal(key, 'Escape'); closeMenu(); }};
  const move = {column: 'Probe', target: 'other_key', position: 'after'};
  for (const changes of [
    {hide_columns: ['other_key'], move_column: move},
    {hide_columns: ['other_key'], move_column: {...move, column: 'other_key', target: 'Probe'}},
    {hide_columns: ['Probe', 'other_key']},
    {hide_columns: ['other_key'], move_column: {...move, target: '__row_number__'}},
    {hide_columns: ['other_key'], move_column: {...move, target: 'unknown'}},
    {hide_columns: ['other_key'], lock_columns: ['other_key']},
    {hide_columns: ['Probe'], lock_columns: ['other_key']},
  ]) {
    const result = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', ...changes});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'PREVIEW_COLUMN_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(gestures, []);
  }
  const rowNo = ui.addElement(ui.grid, 'div', {tid: 'DataSetForm;lockedHeaderCt;colRowNo',
    ext: {dataIndex: '', menuDisabled: true, ownerCt: ui.headers[0].ownerCt}});
  rowNo.rect.x = 800;
  const disabledHeader = ui.addElement(ui.grid, 'div', {tid: 'DataSetForm;lockedHeaderCt;fixed',
    ext: {dataIndex: 'fixed', text: 'Технический', menuDisabled: true, ownerCt: ui.headers[0].ownerCt}});
  disabledHeader.rect.x = 950;
  ui.headers.unshift(ui.components.get(rowNo.id), ui.components.get(disabledHeader.id));
  const result = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', hide_columns: ['other_key']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output.columns.map(({name, visible}) => [name, visible]),
    [['__row_number__', true], ['fixed', true], ['Probe', true], ['other_key', false]]);
  assert.deepEqual(gestures, ['open','other_key']);
  const refused = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', hide_columns: ['Probe', 'fixed']});
  assert.equal(refused.error?.code, 'PREVIEW_COLUMN_UNAVAILABLE');
  assert.equal(refused.effect_possible, false);
  assert.deepEqual(gestures, ['open','other_key']);
});

test('prevalidates a move against the requested column groups', async t => {
  const move = {column: 'latin_key', target: 'Probe', position: 'before'};
  for (const [label, changes, initial] of [
    ['move would undo unlock', {unlock_columns: ['latin_key'], lock_columns: ['Probe']}, 'source_locked'],
    ['move would undo lock', {lock_columns: ['latin_key'], unlock_columns: ['Probe']}, 'target_locked'],
    ['last visible free column', {}, 'last_free'],
    ['another visible free column', {}, 'target_locked'],
  ]) {
    await t.test(label, async () => {
      const ui = tableFixture();
      const [probe, other] = ui.headers;
      const locked = probe.ownerCt;
      const normal = other.ownerCt;
      const sourceLocked = initial === 'source_locked';
      probe.locked = !sourceLocked;
      probe.ownerCt = sourceLocked ? normal : locked;
      other.hidden = initial === 'last_free';
      const header = ui.addElement(ui.grid, 'div', {tid: 'DataSetForm;normalHeaderCt;latin_key',
        ext: {dataIndex: 'latin_key', ownerCt: sourceLocked ? locked : normal, locked: sourceLocked}});
      const latin = ui.components.get(header.id);
      ui.headers.push(latin);
      for (const [index, column] of ui.headers.entries()) {
        const el = column.el.dom;
        el.rect.x = 20 + index * 150;
        const trigger = ui.addElement(el, 'div', {className: 'x-column-header-trigger'});
        trigger.rect = {x: el.rect.x + 80, y: 20, width: 15, height: 28};
      }
      const gestures = [];
      ui.page.mouse = {
        async move() { gestures.push('move'); },
        async click() { gestures.push('click'); },
        async down() { gestures.push('down'); },
        async up() {
          gestures.push('up');
          latin.ownerCt = probe.ownerCt;
          latin.locked = probe.locked;
          ui.headers.unshift(ui.headers.pop());
        },
      };
      const result = await invoke(ui, 'dock_preview_table', {
        action: 'configure_columns', ...changes, move_column: move,
      });
      if (label === 'another visible free column') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.deepEqual(result.output.columns.map(({name, group}) => [name, group]),
          [['latin_key', 'locked'], ['Probe', 'locked'], ['other_key', 'normal']]);
        assert.deepEqual(gestures, ['move', 'down', 'move', 'up']);
      } else {
        assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
        assert.equal(result.error?.code, 'PREVIEW_COLUMN_UNAVAILABLE');
        assert.equal(result.effect_possible, false);
        assert.deepEqual(gestures, []);
      }
    });
  }
});

function treeFixture() {
  const ui = previewFixture();
  const rootRecord = {data: {Index: '1'}};
  const leafRecord = {data: {Index: '1.1'}, parentNode: rootRecord};
  const sibling = {data: {Index: '1.2'}, parentNode: rootRecord};
  const grid = ui.addElement(ui.root, 'div', {tid: 'DataTreeForm;trpTreePreview', ext: {}});
  const gridCmp = ui.components.get(grid.id);
  const records = [rootRecord, leafRecord, sibling];
  gridCmp.getStore = () => ui.makeStore(records);
  const headers = ['colTreeNumber','colTreeNode','colTreeValue'].map((tid, i) => {
    const header = ui.addElement(grid, 'div', {tid: 'DataTreeForm;' + tid, ext: {text: tid}});
    header.rect.x = i * 150 + 20;
    return ui.components.get(header.id);
  });
  gridCmp.getColumnManager = () => ({getColumns: () => headers});
  const view = ui.addElement(grid, 'div', {tid: 'DataTreeForm;trpTreePreview;tbl', ext: {}});
  const byLine = new Map();
  const viewCmp = ui.components.get(view.id);
  viewCmp.getNodes = () => view.children;
  viewCmp.indexOf = line => records.indexOf(byLine.get(line));
  viewCmp.getRecord = line => byLine.get(line);
  gridCmp.getView = () => viewCmp;
  gridCmp.getStore = () => ({...ui.makeStore(records), indexOf: record => records.indexOf(record)});
  const lines = records.map((record, i) => {
    const path = i ? 'Root>' + (i - 1) : 'Root';
    const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
    byLine.set(line, record);
    line.rect.y += (i + 1) * 80;
    headers.forEach((h, j) => {
      const header = h.text;
      const text = [record.data.Index, ['Root', 'Итог', 'Элемент'][i], i === 0 ? '' : 'a\u00a0&lt;\u00adb'][j];
      const cell = ui.addElement(line, 'div', {tid: 'DataTreeForm;' + header + '_' + path, className: 'x-grid-cell', text});
      cell.rect = {...h.el.dom.rect, y: line.rect.y};
    });
    return line;
  });
  return {...ui, lines, records, headers, view};
}

test('reports truncation and replacement on visible tree values', async () => {
  const ui = treeFixture();
  const e8012 = 'a'.repeat(4997) + '\ufffd…';
  ui.lines[1].children[2].textContent = 'a'.repeat(6000);
  ui.lines[2].children[2].textContent = e8012;
  const result = await invoke(ui, 'dock_preview_structured', {action: 'read', kind: 'tree'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.visible_nodes.map(node => [node.value, node.value_truncated, node.contains_replacement]), [
    ['', false, false],
    ['a'.repeat(4999) + '…', true, false],
    [e8012, true, true],
  ]);
});

test('reacquires a tree path and copies rendered text without altering its characters', async () => {
  const ui = treeFixture();
  const expander = ui.addElement(ui.lines[0].children[1], 'span', {className: 'x-tree-expander'});
  expander.rect = {...ui.lines[0].children[1].rect};
  let clicked;
  ui.page.mouse = {async click(x, y) {
    clicked = ui.document.elementFromPoint(x, y);
    if (clicked === expander) ui.lines[0].classList.add('x-grid-tree-node-expanded');
  }};
  const readClipboard = mockClipboard(ui, () => clicked.textContent);
  const expanded = await invoke(ui, 'dock_preview_structured', {action: 'toggle_tree_node', path_id: 'Root', expanded: true});
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.equal(expanded.output.visible_nodes[0].expanded, true);
  const copied = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'});
  assert.equal(copied.status, 'SUCCEEDED', JSON.stringify(copied));
  assert.equal(copied.output.clipboard_changed, true);
  assert.equal(copied.output.copied_text, 'a\u00a0&lt;\u00adb');
  assert.equal(copied.output.display_text, copied.output.copied_text);
  const same = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'});
  assert.equal(same.output.clipboard_changed, false);
  assert.equal(same.output.copied_text, null);
  const longText = '界🙂'.repeat(1666) + '界界';
  ui.lines[1].children[2].textContent = longText;
  await checkLongCopy(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'}, longText, readClipboard);
  ui.page.context = () => ({async grantPermissions() { throw Error('Clipboard permission denied'); }});
  const denied = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'});
  assert.equal(denied.status, 'FAILED');
  assert.equal(denied.error?.code, 'PREVIEW_CLIPBOARD_DENIED');
  assert.equal(denied.effect_possible, false);
  assert.equal(denied.cleanup_complete, true);
});

test('sorts a tree from a shared menu carrying the first header prefix', async () => {
  const ui = treeFixture();
  const header = ui.headers[1].el.dom;
  const trigger = ui.addElement(header, 'div', {className: 'x-column-header-trigger'});
  trigger.rect = {x: 273, y: 20, width: 15, height: 28};
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'colTreeNumber;mn', className: 'x-menu'});
  const desc = ui.addElement(menu, 'div', {tid: 'colTreeNumber;mn;descItem'});
  menu.rect.x = desc.rect.x = 475;
  const menuVisible = visible => {
    menu.style.display = desc.style.display = visible ? 'block' : 'none';
  };
  menuVisible(false);
  ui.page.mouse = {async move() {}, async click(x, y) {
    const hit = ui.document.elementFromPoint(x, y);
    if (hit === trigger) menuVisible(true);
    else {
      assert.equal(hit, desc);
      [ui.records[1], ui.records[2]] = [ui.records[2], ui.records[1]];
      ui.view.appendChild(ui.lines[1]);
      header.classList.add('x-column-header-sort-DESC');
      menuVisible(false);
    }
  }};
  const result = await invoke(ui, 'dock_preview_structured', {action: 'sort', kind: 'tree', direction: 'desc'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.columns[1].sort, 'DESC');
  assert.deepEqual(result.output.visible_nodes.map(node => node.path_id), ['Root','Root>1','Root>0']);
});
