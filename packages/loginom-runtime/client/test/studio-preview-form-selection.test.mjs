import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_preview_form_selection';
const keyName = 'actual_key';

function formFixture(otherName = 'other_key') {
  const ui = createStudioFixture({readOnly: true});
  const panel = ui.addElement(ui.document.body, 'div', {tid: 'ModelForm;pnlDown'});
  const root = ui.addElement(panel, 'div', {tid: 'PreviewForm', ext: {}});
  const rootCmp = ui.components.get(root.id);
  const tab = {};
  rootCmp.getActiveTab = () => tab;
  ui.controller.FController.FPreviewManager = {FPreviewForm: {
    FView: rootCmp, FCurrentPreviewNode: {}, FCurrentPreviewPort: {},
  }};
  const dataset = ui.addElement(root, 'div', {tid: 'PreviewForm;DataSetForm', ext: {
    Controller: {FDataTable: {FTotalRowCount: 1}},
  }});
  const records = [otherName, keyName].map(Name => ({data: {Name, DisplayName: 'Одинаковая метка'}}));
  const store = ui.makeStore(records);
  const grid = ui.addElement(dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {getStore: () => store}});
  const header = id => ui.components.get(ui.addElement(grid, 'div', {
    tid: 'grdDataForm;headercontainer;' + id, ext: {},
  }).id);
  const columns = [header('Col0'), header('colFormValue')];
  const byRow = new Map();
  const view = ui.addElement(grid, 'div', {tid: 'DataSetForm;grdDataForm;tbl', ext: {
    getStore: () => store, getRecord: row => byRow.get(row),
  }});
  const state = {selection: null, keys: [], clicks: []};
  const gridCmp = ui.components.get(grid.id);
  gridCmp.getSelectionModel = () => ({getSelected: () => state.selection});
  gridCmp.getColumnManager = () => ({getColumns: () => columns});
  gridCmp.getView = () => ui.components.get(view.id);
  const entries = records.map((record, index) => {
    const row = ui.addElement(view, 'tr', {className: 'x-grid-row'});
    row.rect = {x: 400, y: 80 + index * 24, width: 240, height: 24};
    byRow.set(row, record);
    return columns.map((column, slot) => {
      const id = slot === 0 ? 'Col0' : 'colFormValue';
      const element = ui.addElement(row, 'td', {
        tid: 'DataSetForm;grdDataForm;' + id + '_' + (7 + index * 2),
        className: 'x-grid-cell',
      });
      element.rect = {...row.rect, x: row.rect.x + slot * 120, width: 120};
      return {element, record, column};
    });
  });
  ui.page.mouse = {async click(x, y) {
    const element = ui.document.elementFromPoint(x, y);
    const entry = entries.flat().find(candidate => candidate.element === element);
    assert.ok(entry);
    state.clicks.push(element);
    state.selection = entry.column === columns[0]
      ? {type: 'rows', eachRow: fn => fn(entry.record)}
      : {type: 'cells', eachCell: fn => fn(entry)};
    ui.document.activeElement = element;
  }};
  ui.page.keyboard = {async press(key) { state.keys.push(key); }};
  return {...ui, state, store, records, entries};
}

async function invoke(ui, parameters, verify = false) {
  const op = findStudioOp(tool);
  assert.ok(op, tool);
  const request = {document_id: 'doc-1', workflow_id: 'wf-1', key_name: keyName, ...parameters};
  validateActionParameters(op.tool.inputSchema, request);
  const draft = op.prepare(request, ui.workspaceContext);
  const task = {...draft.browserTask, operationId: request.operation_id, deadline: Date.now() + 2000};
  const code = verify ? op.verifyCode(task) : 'async page => ' + op.browserCode(task);
  const receipt = JSON.parse(JSON.stringify(await runInNewContext(code)(ui.page)));
  if (receipt.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, receipt.output, 'output');
  op.validateReceipt({parameters: draft.parameters}, receipt);
  return receipt;
}

test('selects one whole form row through its number using the exact technical key', async () => {
  const ui = formFixture();
  const request = {operation_id: 'select-row', action: 'select', target: 'row'};
  const result = await invoke(ui, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.selection, {type: 'rows', rows: [keyName], cells: []});
  assert.deepEqual(ui.state.clicks, [ui.entries[1][0].element]);
  assert.deepEqual(ui.state.keys, []);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(await invoke(ui, request, true), result);
  assert.equal(ui.state.clicks.length, 1);
  const probe = await invoke(ui, {operation_id: 'probe-row', action: 'probe_ctrl_down', target: 'row'});
  assert.equal(probe.status, 'SUCCEEDED', JSON.stringify(probe));
  assert.deepEqual(probe.output.selection, result.output.selection);
  assert.equal(probe.output.key_order_unchanged, true);
  assert.deepEqual(ui.state.keys, ['Control+ArrowDown']);
});

test('probes Ctrl+Down separately after selecting a value cell', async () => {
  const ui = formFixture();
  const pick = await invoke(ui, {operation_id: 'select-cell', action: 'select', target: 'cell'});
  assert.equal(pick.status, 'SUCCEEDED', JSON.stringify(pick));
  assert.deepEqual(pick.output.selection, {type: 'cells', rows: [], cells: [{key_name: keyName, column: 'value'}]});
  const request = {operation_id: 'probe-cell', action: 'probe_ctrl_down', target: 'cell'};
  const result = await invoke(ui, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.selection, pick.output.selection);
  assert.equal(result.output.key_order_unchanged, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(ui.state.clicks, [ui.entries[1][1].element]);
  assert.deepEqual(await invoke(ui, request, true), result);
  assert.deepEqual(ui.state.keys, ['Control+ArrowDown']);
});

test('reports the observed key order comparison even if the shortcut changes it', async () => {
  const ui = formFixture();
  const pick = await invoke(ui, {operation_id: 'select-cell', action: 'select', target: 'cell'});
  assert.equal(pick.status, 'SUCCEEDED', JSON.stringify(pick));
  const press = ui.page.keyboard.press;
  ui.page.keyboard.press = async key => {
    await press(key);
    ui.store.getData().items.reverse();
  };
  const request = {operation_id: 'probe-reorder', action: 'probe_ctrl_down', target: 'cell'};
  const result = await invoke(ui, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.key_order_unchanged, false);
  assert.deepEqual(await invoke(ui, request, true), result);
  assert.deepEqual(ui.state.keys, ['Control+ArrowDown']);
});

test('refuses duplicate technical names before clicking or sending keys', async () => {
  const ui = formFixture(keyName);
  for (const action of ['select', 'probe_ctrl_down']) {
    const result = await invoke(ui, {operation_id: 'ambiguous-' + action, action, target: 'row'});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'PREVIEW_FORM_KEY_AMBIGUOUS');
    assert.equal(result.effect_possible, false);
  }
  assert.deepEqual(ui.state.clicks, []);
  assert.deepEqual(ui.state.keys, []);
});

test('requires a single matching native selection and focus in the form before sending keys', async () => {
  const ui = formFixture();
  const pick = await invoke(ui, {operation_id: 'select-cell', action: 'select', target: 'cell'});
  assert.equal(pick.status, 'SUCCEEDED', JSON.stringify(pick));
  const request = {operation_id: 'probe-multiple', action: 'probe_ctrl_down', target: 'cell'};
  const selected = ui.state.selection;
  ui.state.selection = {type: 'cells', eachCell(fn) {
    if (fn(ui.entries[1][1]) !== false) fn(ui.entries[0][1]);
  }};
  const mismatch = await invoke(ui, request);
  assert.equal(mismatch.status, 'NOT_APPLIED', JSON.stringify(mismatch));
  assert.equal(mismatch.error.code, 'PREVIEW_FORM_SELECTION_MISMATCH');
  ui.state.selection = selected;
  ui.document.activeElement = ui.document.body;
  const unfocused = await invoke(ui, {...request, operation_id: 'probe-unfocused'});
  assert.equal(unfocused.status, 'NOT_APPLIED', JSON.stringify(unfocused));
  assert.equal(unfocused.error.code, 'PREVIEW_FORM_FOCUS_UNAVAILABLE');
  assert.deepEqual(ui.state.keys, []);
  assert.equal(ui.state.clicks.length, 1);
});
