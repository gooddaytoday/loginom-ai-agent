import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {operation_id: 'preview', document_id: 'doc-1', workflow_id: 'wf-1', action: 'read'};

function previewFixture({window = false} = {}) {
  const ui = createStudioFixture({readOnly: true});
  ui.globals.TextEncoder = TextEncoder;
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
  const receipt = verify
    ? await runInNewContext(op.verifyCode(task))(ui.page)
    : await runInNewContext(op.browserCode(task), {page: ui.page, TextEncoder});
  if (receipt.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, receipt.output, 'output');
  op.validateReceipt({parameters: draft.parameters}, receipt);
  return JSON.parse(JSON.stringify(receipt));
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
});

test('reads all record keys for the count and refuses disabled navigation', async () => {
  const ui = tableFixture();
  ui.grid.remove();
  const dataset = ui.components.get(ui.dataset.id);
  dataset.Controller = {FDataTable: {FTotalRowCount: 1}};
  const records = Array.from({length: 55}, (_, i) => ({data: {
    Name: 'Column' + i, DisplayName: 'Метка', DataType: 5, Value: '',
  }}));
  ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {
    getStore: () => ui.makeStore(records), getColumnManager: () => ({getColumns: () => []}),
  }});
  ui.addElement(ui.dataset, 'button', {tid: 'DataSetForm;btnForm', className: 'x-btn-pressed'});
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
});

test('autodetects VariablesForm and enforces headless clipboard access', async () => {
  const ui = previewFixture();
  const record = {data: {Name: 'Expr1', DisplayName: 'Результат', DataType: 3, ValueVariant: 1234.5, Description: ''}};
  const store = ui.makeStore([record]);
  const grid = ui.addElement(ui.root, 'div', {tid: 'VariablesForm;grdValuePreview', ext: {getStore: () => store}});
  const header = ui.addElement(grid, 'div', {tid: 'VariablesForm;colValue', ext: {dataIndex: 'Value', text: 'Значение'}});
  ui.components.get(grid.id).getColumnManager = () => ({getColumns: () => [ui.components.get(header.id)]});
  const view = ui.addElement(grid, 'div', {tid: 'VariablesForm;grdValuePreview;tbl', ext: {getRecord: () => record}});
  const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
  ui.addElement(line, 'div', {tid: 'VariablesForm;colValue_Expr1', className: 'x-grid-cell', text: '1\u00a0234,50'});
  const receipt = await invoke(ui, 'dock_preview_structured');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.kind, 'variables');
  assert.equal(receipt.output.rows[0].display_value, '1\u00a0234,50');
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
        ui.headers[i].hidden = true;
        headers[i].style.display = 'none';
      }
    },
  };
  ui.page.keyboard = {async press(key) { assert.equal(key, 'Escape'); closeMenu(); }};
  const result = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', hide_columns: ['other_key']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.map(c => c.visible), [true, false]);
  assert.deepEqual(gestures, ['open','other_key']);
  const refused = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', hide_columns: ['Probe']});
  assert.equal(refused.error?.code, 'PREVIEW_COLUMN_UNAVAILABLE');
  assert.equal(refused.effect_possible, false);
  assert.deepEqual(gestures, ['open','other_key']);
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

test('reacquires a tree path and copies rendered text without altering its characters', async () => {
  const ui = treeFixture();
  const expander = ui.addElement(ui.lines[0].children[1], 'span', {className: 'x-tree-expander'});
  expander.rect = {...ui.lines[0].children[1].rect};
  let clipboard = 'fixture baseline';
  let clicked;
  ui.page.mouse = {async click(x, y) {
    clicked = ui.document.elementFromPoint(x, y);
    if (clicked === expander) ui.lines[0].classList.add('x-grid-tree-node-expanded');
  }};
  ui.page.context = () => ({async grantPermissions(grants) {
    assert.deepEqual(Array.from(grants), ['clipboard-read','clipboard-write']);
  }});
  const evaluate = ui.page.evaluate;
  ui.page.evaluate = async (...args) => args[0] === 'navigator.clipboard.readText()' ? clipboard : evaluate(...args);
  ui.page.keyboard = {async press(key) {
    assert.equal(key, 'ControlOrMeta+c');
    clipboard = clicked.textContent;
  }};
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
  assert.equal(result.output.columns[1].sort, 'DESC');
  assert.deepEqual(result.output.visible_nodes.map(node => node.path_id), ['Root','Root>1','Root>0']);
});
