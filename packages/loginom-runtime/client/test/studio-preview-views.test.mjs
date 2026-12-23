import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {previewWireSize} from '../lib/user-preview-budget.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {document_id: 'doc-1', workflow_id: 'wf-1', action: 'read'};

function previewFixture({window = false} = {}) {
  const ui = createStudioFixture({readOnly: true});
  const parent = ui.addElement(ui.document.body, 'div', {
    tid: window ? 'ModelForm;PreviewWindow' : 'ModelForm;pnlDown',
    className: window ? 'x-window' : '', ext: {},
  });
  const root = ui.addElement(parent, 'div', {tid: 'ModelForm;PreviewWindow;PreviewForm', ext: {}});
  const model = ui.controller.FController;
  const activeTab = {};
  const view = ui.components.get(root.id);
  view.getActiveTab = () => activeTab;
  const manager = model.FPreviewManager = {FPreviewForm: {FView: view,
    FCurrentPreviewNode: {}, FCurrentPreviewPort: {}}};
  if (window) {
    const mask = ui.addElement(ui.document.body, 'div', {className: 'x-mask x-border-box'});
    mask.rect.x = 800;
    const cmp = ui.components.get(parent.id);
    Object.assign(cmp, {hidden: false, modal: true, zIndexManager: {getActive: () => cmp, mask: {dom: mask}}});
    manager.FPreviewWindow = {FView: cmp};
  }
  return {...ui, root, parent, manager};
}

let operationNumber = 0;
const lastOperation = new WeakMap();
async function invoke(ui, name, args = {}, verify = false) {
  const op = findStudioOp(name);
  assert.ok(op, name);
  assert.equal(op.mutates_package, false);
  const operation_id = verify ? lastOperation.get(ui) : 'preview-' + ++operationNumber;
  lastOperation.set(ui, operation_id);
  const parameters = {operation_id, ...request, ...args};
  validateActionParameters(op.tool.inputSchema, parameters);
  const draft = op.prepare(parameters, ui.workspaceContext);
  const task = {...draft.browserTask, operationId: operation_id, deadline: Date.now() + (name === 'dock_preview_panel' ? 5000 : 2000)};
  const code = verify ? op.verifyCode(task) : `async page => ${op.browserCode(task)}`;
  const receipt = await runInNewContext(code, {})(ui.page);
  if (receipt.status === 'SUCCEEDED') {
    validateActionParameters(op.action.output_schema, receipt.output, 'output');
    if (task.budget) assert.ok(previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) <= task.budget);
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

async function checkLongCopy(ui, tool, args, text, readClipboard, responseTruncated = true) {
  const result = await invoke(ui, tool, args);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.clipboard_changed, true);
  assert.equal(result.output.response_truncated, responseTruncated ? true : undefined);
  assert.equal(result.output.value_truncated, true);
  assert.equal(readClipboard(), text);
  const wire = JSON.stringify(result);
  assert.doesNotMatch(wire, /"(?:full_text|expected_copy)"\s*:/);
  assert.ok(!wire.includes(text));
  for (const preview of [result.output.display_text, result.output.copied_text]) {
    assert.ok(preview.length > 0 && preview.length <= 5000 && text.startsWith(preview.replace(/…$/u, '')));
    assert.ok(preview.isWellFormed());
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

function probeFixture(options) {
  const ui = tableFixture(options);
  const record = {data: {Probe: 'unchanged'}};
  const store = ui.makeStore([record]);
  ui.components.get(ui.grid.id).getStore = () => store;
  const view = ui.addElement(ui.grid, 'div', {tid: 'grdDataTable;tbl', ext: {getRecord: () => record}});
  const line = ui.addElement(view, 'div', {className: 'x-grid-row'});
  const cell = ui.addElement(line, 'div', {tid: 'lockedHeaderCt;Probe_0',
    className: 'x-grid-cell', text: record.data.Probe});
  cell.rect.x = 400;
  ui.document.activeElement = ui.document.body;
  cell.focus = () => { ui.document.activeElement = cell; };
  const gestures = [];
  ui.page.mouse = {async click(x, y) {
    gestures.push('click');
    assert.equal(ui.document.elementFromPoint(x, y), cell);
    cell.classList.add('x-grid-cell-selected');
  }};
  let clipboard = 'fixture baseline';
  ui.page.context = () => ({async grantPermissions() {}});
  const evaluate = ui.page.evaluate;
  ui.page.evaluate = async (code, arg) => {
    if (code === 'navigator.clipboard.readText()') return clipboard;
    if (typeof code === 'function') { clipboard = arg; return; }
    return evaluate(code, arg);
  };
  ui.page.keyboard = {async press(key) { gestures.push(key); }};
  return {...ui, cell, record, gestures, clipboard: () => clipboard};
}

test('copies a single grid cell with one sustained click when selection succeeds', async () => {
  const ui = probeFixture({window: true});
  const readClipboard = mockClipboard(ui, () => ui.cell.textContent);
  const click = ui.page.mouse.click;
  const clicks = [];
  ui.page.mouse.click = async (x, y, options) => {
    clicks.push(options?.delay);
    await click(x, y);
  };
  const result = await invoke(ui, 'dock_preview_table', {
    action: 'select_and_copy', surface: 'grid', row: 1, columns: ['Probe'], copy: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.copied_text, ui.cell.textContent);
  assert.equal(readClipboard(), ui.cell.textContent);
  assert.deepEqual(clicks, [80]);
});

test('copies after a micro-drag restores selection on the first opening of the preview window', async () => {
  const ui = probeFixture({window: true});
  const readClipboard = mockClipboard(ui, () => {
    assert.ok(ui.cell.classList.contains('x-grid-cell-selected'));
    return ui.cell.textContent;
  });
  const clicks = [];
  const drag = [];
  ui.cell.classList.add('x-grid-cell-selected');
  ui.page.mouse = {
    async click(x, y, options) {
      clicks.push(options?.delay);
      assert.equal(ui.document.elementFromPoint(x, y), ui.cell);
      ui.cell.classList.remove('x-grid-cell-selected');
    },
    async move(x, y, options) {
      const rect = ui.cell.getBoundingClientRect();
      assert.equal(rect.x, 550);
      assert.ok(x > rect.x && x < rect.x + rect.width);
      assert.ok(y > rect.y && y < rect.y + rect.height);
      assert.equal(ui.document.elementFromPoint(x, y), ui.cell);
      drag.push(['move', x, y, options?.steps]);
    },
    async down() { drag.push(['down']); },
    async up() {
      drag.push(['up']);
      ui.cell.classList.add('x-grid-cell-selected');
    },
  };
  ui.page.waitForTimeout = async ms => {
    if (ms === 150) ui.cell.rect.x = 550;
  };
  const result = await invoke(ui, 'dock_preview_table', {
    action: 'select_and_copy', surface: 'grid', row: 1, columns: ['Probe'], copy: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.copied_text, ui.cell.textContent);
  assert.equal(readClipboard(), ui.cell.textContent);
  assert.deepEqual(clicks, [80]);
  assert.deepEqual(drag.map(([event]) => event), ['move', 'down', 'move', 'up']);
  const [, fromX, fromY, fromSteps] = drag[0];
  const [, toX, toY, toSteps] = drag[2];
  assert.equal(fromSteps, undefined);
  assert.equal(toSteps, 12);
  assert.ok(fromX !== toX || fromY !== toY);
});

test('stops single-cell grid copy when selection cannot be confirmed', async t => {
  for (const [fault, code] of [
    ['wrong cell', 'PREVIEW_UNCONFIRMED'],
    ['form mode', 'PREVIEW_UNCONFIRMED'],
    ['cell disappears during the wait', 'PREVIEW_CELL_UNAVAILABLE'],
    ['only the cell center is hittable', 'PREVIEW_CELL_UNAVAILABLE'],
  ]) {
    await t.test(fault, async () => {
      const ui = probeFixture({window: true});
      const readClipboard = mockClipboard(ui, () => assert.fail('Copy ran without confirmed selection'));
      const waits = [];
      ui.cell.classList.add('x-grid-cell-selected');
      ui.page.mouse.move = async () => { ui.gestures.push('move'); };
      ui.page.mouse.down = async () => { ui.gestures.push('down'); };
      ui.page.mouse.up = async () => { ui.gestures.push('up'); };
      ui.page.mouse.click = async (_x, _y, options) => {
        ui.gestures.push(['click', options?.delay]);
        ui.cell.classList.remove('x-grid-cell-selected');
        if (fault === 'wrong cell') {
          ui.addElement(ui.cell.parentElement, 'div', {tid: 'normalHeaderCt;other_key_0',
            className: 'x-grid-cell x-grid-cell-selected', text: 'wrong'});
        } else if (fault === 'form mode') {
          ui.grid.remove();
          ui.components.get(ui.dataset.id).Controller = {FDataTable: {FTotalRowCount: 1}};
          ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {
            getStore: () => ui.makeStore([]),
          }});
        }
      };
      ui.page.waitForTimeout = async ms => {
        if (ms !== 150) return;
        waits.push(ms);
        if (fault === 'cell disappears during the wait') ui.cell.remove();
        if (fault === 'only the cell center is hittable') {
          const hitTest = ui.document.elementFromPoint.bind(ui.document);
          const {x, y, width, height} = ui.cell.getBoundingClientRect();
          ui.document.elementFromPoint = (px, py) => {
            const hit = hitTest(px, py);
            return hit === ui.cell && (px !== x + width / 2 || py !== y + height / 2)
              ? ui.grid : hit;
          };
        }
      };
      const result = await invoke(ui, 'dock_preview_table', {
        action: 'select_and_copy', surface: 'grid', row: 1, columns: ['Probe'], copy: true,
      });
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.error?.code, code);
      assert.deepEqual(ui.gestures, [['click', 80]]);
      assert.deepEqual(waits, code === 'PREVIEW_CELL_UNAVAILABLE' ? [150] : []);
      assert.equal(readClipboard(), 'fixture baseline');
    });
  }
});

test('copies a grid cell longer than 5000 characters', async () => {
  const ui = probeFixture();
  const text = 'a'.repeat(6000);
  ui.cell.textContent = text;
  const readClipboard = mockClipboard(ui, () => ui.cell.textContent);
  await checkLongCopy(ui, 'dock_preview_table', {
    action: 'select_and_copy', surface: 'grid', columns: ['Probe'], copy: true,
  }, text, readClipboard, false);
});

test('accepts a grid copy after Ctrl+C remounts the same selected cell', async t => {
  for (const fault of [null, 'record', 'data-tid', 'text', 'selection', 'before copy']) {
    await t.test(fault ?? 'same selection', async () => {
      const ui = probeFixture();
      const line = ui.cell.parentElement;
      const text = ui.cell.textContent;
      const replaceCell = () => {
        const view = line.parentElement;
        const record = fault === 'record' ? {data: {...ui.record.data}} : ui.record;
        const replacements = ui.makeStore([record]);
        ui.components.get(view.id).getRecord = () => record;
        ui.components.get(ui.grid.id).getStore = () => replacements;
        const newLine = ui.addElement(view, 'tr', {className: 'x-grid-row'});
        const newCell = ui.addElement(newLine, 'td', {
          tid: fault === 'data-tid' ? 'differentHeaderCt;Probe_0' : ui.cell.getAttribute('data-tid'),
          className: fault === 'selection' ? 'x-grid-cell' : 'x-grid-cell x-grid-cell-selected',
          text: fault === 'text' ? 'changed' : text,
        });
        newCell.rect = {...ui.cell.rect};
        line.remove();
      };
      let copied = false;
      const readClipboard = mockClipboard(ui, () => {
        copied = true;
        replaceCell();
        return text;
      });
      if (fault === 'before copy') {
        const grant = ui.page.context;
        ui.page.context = () => ({async grantPermissions(...args) {
          await grant().grantPermissions(...args);
          replaceCell();
        }});
      }
      const args = {action: 'select_and_copy', surface: 'grid', columns: ['Probe'], copy: true};
      const result = await invoke(ui, 'dock_preview_table', args);
      assert.equal(ui.cell.isConnected, false);
      assert.equal(copied, fault !== 'before copy');
      if (fault) {
        assert.equal(result.error?.code, 'PREVIEW_CELL_UNAVAILABLE');
        return;
      }
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.copied_text, text);
      assert.equal(readClipboard(), text);
      assert.deepEqual(await invoke(ui, 'dock_preview_table', args, true), result);
    });
  }
});

const probe = (ui, kind) => invoke(ui, 'dock_preview_table', {action: 'select_and_copy', surface: 'grid',
  columns: ['Probe'], probe_readonly_edit: kind});

test('rejects Delete before the click in pnlDown, even with a stale PreviewWindow prefix', async () => {
  for (const window of [false, true]) {
    const ui = probeFixture({window});
    if (window) {
      const pnlDown = ui.addElement(ui.document.body, 'div', {tid: 'ModelForm;pnlDown'});
      pnlDown.appendChild(ui.root);
      ui.manager.FPreviewWindow.FView.hidden = true;
      ui.manager.FPreviewWindow.FView.zIndexManager.mask.dom.style.display = 'none';
      ui.parent.rect.y = -10000;
      ui.parent.classList.add('x-hidden-offsets');
    }
    const result = await probe(ui, 'delete');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'PREVIEW_DELETE_REQUIRES_MODAL');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(ui.gestures, []);
  }
});

test('rejects Delete when the modal grid loses focus or switches to the form after selection', async () => {
  for (const fault of ['body_focus', 'mode_change', 'nonboolean']) {
    const ui = probeFixture({window: true});
    if (fault !== 'nonboolean') ui.cell.focus = () => {};
    if (fault === 'nonboolean') {
      const evaluate = ui.page.evaluate;
      ui.page.evaluate = async (...args) => typeof args[0] === 'string'
        && args[0].includes('"step":"edit_proof"') ? {view_mode: 'form'} : evaluate(...args);
    }
    const click = ui.page.mouse.click;
    ui.page.mouse.click = async (x, y) => {
      await click(x, y);
      if (fault !== 'mode_change') return;
      ui.grid.remove();
      ui.components.get(ui.dataset.id).Controller = {FDataTable: {FTotalRowCount: 1}};
      ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;grdDataForm', ext: {
        getStore: () => ui.makeStore([]),
      }});
    };
    const result = await probe(ui, 'delete');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'PREVIEW_DELETE_REQUIRES_MODAL');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(ui.gestures, ['click']);
    if (fault !== 'nonboolean') assert.equal(ui.document.activeElement, ui.document.body);
  }
});

test('probes Delete in the isolated modal and restores the clipboard after Paste', async () => {
  const ui = probeFixture({window: true});
  const {FCurrentPreviewNode: node, FCurrentPreviewPort: port} = ui.manager.FPreviewForm;
  const graphNodes = [node];
  ui.controller.FController.FDiagram = {FNodes: {FCollection: graphNodes}};
  const press = ui.page.keyboard.press;
  ui.page.keyboard.press = async key => {
    if (key === 'ControlOrMeta+v') assert.equal(ui.clipboard(), 'preview-readonly-probe');
    await press(key);
  };
  for (const [kind, key] of [['delete', 'Delete'], ['paste', 'ControlOrMeta+v']]) {
    const result = await probe(ui, kind);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.readonly_edit_unchanged, true);
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(ui.gestures.splice(0), ['click', key]);
    assert.equal(ui.document.activeElement, ui.cell);
    assert.equal(ui.clipboard(), 'fixture baseline');
    assert.equal(ui.record.data.Probe, 'unchanged');
    assert.equal(ui.manager.FPreviewForm.FCurrentPreviewNode, node);
    assert.equal(ui.manager.FPreviewForm.FCurrentPreviewPort, port);
    assert.deepEqual(graphNodes, [node]);
    assert.deepEqual(ui.document.querySelectorAll('.x-message-box'), []);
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
    getRecord: line => records[view.children.indexOf(line.parentElement)],
  }});
  const cells = records.map((record, i) => {
    const item = ui.addElement(view, 'table', {className: 'x-grid-item'});
    const line = ui.addElement(item, 'tr', {className: 'x-grid-row'});
    const cell = ui.addElement(line, 'td', {
      tid: 'grdDataForm;colFormValue_' + i, className: 'x-grid-cell', text: record.data.Value,
    });
    cell.rect = line.rect = {x: 400, y: 80 + i * 12, width: 120, height: 12};
    return cell;
  });
  ui.addElement(ui.dataset, 'button', {tid: 'DataSetForm;btnForm', className: 'x-btn-pressed'});
  return {...ui, form, dataTable, cells, records};
}

test('moves a form field through the record context menu in both directions', async t => {
  for (const [direction, suffix, start, menuTid, fault] of [
    ['up', 'mniMoveUp', 1, 'DataSetForm;grdDataForm;mn'],
    ['down', 'mniMoveDown', 0, 'DataSetForm;grdDataForm;mn'],
    ['down', 'mn.i-1', 0, 'DataSetForm;grdDataForm;mn'],
    ['up', 'mn.i', 1, 'mn'],
    ['down', 'mn.i-1', 0, 'mn'],
    ['down', 'mn.i-1', 0, 'mn', 'missing signature'],
    ['down', 'mn.i-1', 0, 'mn', 'second menu'],
  ]) {
    await t.test(fault ?? menuTid + ';' + suffix, async () => {
      const ui = formFixture(2, 1);
      const label = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormDisplayName', ext: {}});
      const manager = ui.components.get(ui.form.id).getColumnManager();
      const columns = manager.getColumns();
      columns.unshift(ui.components.get(label.id));
      ui.components.get(ui.form.id).getColumnManager = () => ({getColumns: () => columns});
      const menu = ui.addElement(ui.document.body, 'div', {tid: menuTid, className: 'x-menu'});
      const item = ui.addElement(menu, 'div', {tid: menuTid + ';' + suffix});
      item.rect.x = 600;
      const elements = [menu, item];
      if (menuTid === 'mn' && fault !== 'missing signature') {
        for (const name of ['btnTable', 'btnForm', direction === 'up' ? 'mn.i-1' : 'mn.i']) {
          elements.push(ui.addElement(menu, 'div', {tid: 'mn;' + name}));
        }
      }
      if (fault === 'second menu') {
        elements.push(ui.addElement(ui.document.body, 'div', {tid: 'Graph;mn', className: 'x-menu'}));
      }
      const showMenu = visible => elements.forEach(el => { el.style.display = visible ? '' : 'none'; });
      showMenu(false);
      const gestures = [];
      ui.page.mouse = {async click(x, y, options) {
        const hit = ui.document.elementFromPoint(x, y);
        if (options?.button === 'right') {
          assert.equal(hit, ui.cells[start]);
          gestures.push('open');
          showMenu(true);
          return;
        }
        gestures.push('move');
        assert.equal(hit, item);
        ui.records.reverse();
        showMenu(false);
      }};
      ui.page.keyboard = {async press(key) {
        assert.equal(key, 'Escape');
        gestures.push(key);
        showMenu(false);
      }};
      const result = await invoke(ui, 'dock_preview_table', {
        action: 'form_configure', move_field: {name: 'Column' + start, direction},
      });
      if (fault) {
        assert.equal(result.error?.code, 'PREVIEW_MENU_OPEN');
        assert.deepEqual(gestures, ['open']);
        return;
      }
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(result.output.fields.map(field => field.name), ['Column1', 'Column0']);
    });
  }
});

test('rejects the unqualified DataSetForm menu for a column action', async () => {
  const ui = tableFixture();
  const header = ui.headers[0].el.dom;
  const trigger = ui.addElement(header, 'div', {className: 'x-column-header-trigger'});
  ui.headers[1].el.dom.rect.x = 170;
  trigger.rect = {x: 120, y: 20, width: 15, height: 28};
  const gestures = [];
  ui.page.mouse = {async move() {}, async click(x, y) {
    assert.equal(ui.document.elementFromPoint(x, y), trigger);
    gestures.push('open');
    const menu = ui.addElement(ui.document.body, 'div', {tid: 'mn', className: 'x-menu'});
    for (const name of ['btnTable', 'btnForm', 'mn.i', 'mn.i-1']) {
      ui.addElement(menu, 'div', {tid: 'mn;' + name});
    }
  }};
  ui.page.keyboard = {async press(key) { gestures.push(key); }};
  const result = await invoke(ui, 'dock_preview_table', {action: 'configure_columns', unlock_columns: ['Probe']});
  assert.equal(result.error?.code, 'PREVIEW_MENU_OPEN');
  assert.deepEqual(gestures, ['open']);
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
  const longText = '界'.repeat(6000);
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
  const example = [
    ['simple', 'simple'], [1, '1'], ['Alpha', 'Alpha'], ['', '\u00a0'], [null, '<null>'],
    ['a'.repeat(6000), 'a'.repeat(6000)], [1234.5, '1\u00a0234,50'],
  ];
  const records = example.map(([ValueVariant], i) => ({data: {Name: 'Expr_' + i, DisplayName: 'Результат',
    DataType: 3, ValueVariant, Value: {}, Description: ''}}));
  const store = ui.makeStore(records);
  const grid = ui.addElement(ui.root, 'div', {tid: 'VariablesForm;grdValuePreview', ext: {getStore: () => store}});
  const header = ui.addElement(grid, 'div', {tid: 'VariablesForm;colValue',
    ext: {itemId: 'colValue', dataIndex: 'ValueVariant', text: 'Значение'}});
  ui.components.get(grid.id).getColumnManager = () => ({getColumns: () => [ui.components.get(header.id)]});
  const view = ui.addElement(grid, 'div', {tid: 'VariablesForm;grdValuePreview;tbl', ext: {
    getRecord: line => records[view.children.indexOf(line)],
  }});
  const cells = example.map(([, text], i) => {
    const line = ui.addElement(view, 'tr', {className: 'x-grid-row'});
    const cell = ui.addElement(line, 'td', {tid: 'VariablesForm;colValue_' + records[i].data.Name,
      className: 'x-grid-cell x-grid-cell-colValue', text});
    cell.rect.y = 70 + i * 40;
    return cell;
  });
  const receipt = await invoke(ui, 'dock_preview_structured');
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.output.kind, 'variables');
  assert.deepEqual(receipt.output.columns.map(c => c.name), ['Value']);
  assert.deepEqual(receipt.output.rows.map(row => [row.display_value, row.is_null, row.value_truncated]), [
    ['simple', false, false], ['1', false, false], ['Alpha', false, false], ['', false, false],
    ['<null>', true, false], ['a'.repeat(4999) + '…', false, true], ['1\u00a0234,50', false, false],
  ]);
  const e8012 = 'a'.repeat(4997) + '\ufffd…';
  cells[5].textContent = e8012;
  const marked = await invoke(ui, 'dock_preview_structured', {kind: 'variables'});
  assert.equal(marked.output.rows[5].display_value, e8012);
  assert.equal(marked.output.rows[5].contains_replacement, true);

  let selected;
  ui.page.mouse = {async click(x, y) {
    selected?.classList.remove('x-grid-cell-selected');
    selected = ui.document.elementFromPoint(x, y);
    selected.classList.add('x-grid-cell-selected');
  }};
  const readClipboard = mockClipboard(ui, () => selected.textContent);
  for (const [i, column] of ['Value', 'ValueVariant'].entries()) {
    const copy = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', column, row: i + 1});
    assert.equal(copy.status, 'SUCCEEDED', JSON.stringify(copy));
    assert.equal(copy.output.copied_text, example[i][1]);
    const sort = await invoke(ui, 'dock_preview_structured', {action: 'sort', kind: 'variables', direction: 'clear', column});
    assert.equal(sort.status, 'SUCCEEDED', JSON.stringify(sort));
    const show = await invoke(ui, 'dock_preview_structured', {action: 'configure_columns', show_columns: [column]});
    assert.equal(show.status, 'SUCCEEDED', JSON.stringify(show));
  }
  const longText = '界'.repeat(6000);
  cells[5].textContent = longText;
  await checkLongCopy(ui, 'dock_preview_structured', {action: 'copy_cell', column: 'Value', row: 6},
    longText, readClipboard);
  const conflict = await invoke(ui, 'dock_preview_structured', {
    action: 'configure_columns', show_columns: ['Value'], hide_columns: ['ValueVariant'],
  });
  assert.equal(conflict.error?.code, 'PREVIEW_COLUMN_UNAVAILABLE');
  assert.equal(conflict.effect_possible, false);
  ui.workspaceContext.studioWorkspace.metadata.browserWindowMode = 'headed';
  await assert.rejects(invoke(ui, 'dock_preview_structured', {action: 'copy_cell', row: 1}),
    /requires an isolated headless CLI browser/);
});

test('uses the visible shared columns menu and targets duplicate labels by technical name', async () => {
  const ui = tableFixture();
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'DataSetForm;normalHeaderCt;Probe;mn', className: 'x-menu'});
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
  const view = ui.addElement(grid, 'div', {ext: {}});
  const byLine = new Map();
  const viewCmp = ui.components.get(view.id);
  viewCmp.getNodes = () => view.children.map(table => table.children[0]);
  viewCmp.indexOf = line => records.indexOf(byLine.get(line));
  viewCmp.getRecord = line => byLine.get(line);
  gridCmp.getView = () => viewCmp;
  gridCmp.getStore = () => ({...ui.makeStore(records), indexOf: record => records.indexOf(record)});
  const lines = records.map((record, i) => {
    const path = i ? 'Root>' + (i - 1) : 'Root';
    const table = ui.addElement(view, 'table', {className: 'x-grid-item'});
    const line = ui.addElement(table, 'tr', {className: 'x-grid-row'});
    byLine.set(line, record);
    line.rect.y += (i + 1) * 80;
    headers.forEach((h, j) => {
      const header = h.text;
      const text = [record.data.Index, i === 0 ? 'Root' : 'Итог', i === 0 ? '' : i === 1 ? 'a\u00a0&lt;\u00adb' : 'Sibling'][j];
      const cell = ui.addElement(line, 'td', {tid: 'DataTreeForm;' + header + '_' + path, className: 'x-grid-cell', text});
      if (j === 1) ui.addElement(cell, 'span', {tid: 'TreeText', text});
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
    if (clicked === expander) {
      const {classList} = ui.lines[0];
      if (classList.contains('x-grid-tree-node-expanded')) classList.remove('x-grid-tree-node-expanded');
      else classList.add('x-grid-tree-node-expanded');
    }
    else clicked.classList.add('x-grid-cell-selected');
  }};
  const readClipboard = mockClipboard(ui, () => clicked.textContent);
  const expanded = await invoke(ui, 'dock_preview_structured', {action: 'toggle_tree_node', path_id: 'Root', expanded: true});
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.equal(expanded.output.visible_nodes[0].expanded, true);
  const toggle = {action: 'toggle_tree_node', path_id: 'Root', expanded: false};
  await assert.rejects(invoke(ui, 'dock_preview_structured', {...toggle, kind: 'variables'}),
    /PREVIEW_INVALID_ARGUMENTS/);
  const collapsed = await invoke(ui, 'dock_preview_structured', {...toggle, kind: 'tree'});
  assert.equal(collapsed.status, 'SUCCEEDED', JSON.stringify(collapsed));
  assert.equal(collapsed.output.visible_nodes[0].expanded, false);
  const reopened = await invoke(ui, 'dock_preview_structured', {...toggle, kind: 'tree', expanded: true});
  assert.equal(reopened.status, 'SUCCEEDED', JSON.stringify(reopened));
  assert.equal(reopened.output.visible_nodes[0].expanded, true);
  const copied = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'});
  assert.equal(copied.status, 'SUCCEEDED', JSON.stringify(copied));
  assert.equal(copied.output.clipboard_changed, true);
  assert.equal(copied.output.copied_text, 'a\u00a0&lt;\u00adb');
  assert.equal(copied.output.display_text, copied.output.copied_text);
  const same = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', path_id: 'Root>0'});
  assert.equal(same.output.clipboard_changed, false);
  assert.equal(same.output.copied_text, null);
  const longText = '界🙂'.repeat(2000);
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
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'DataTreeForm;colTreeNumber;mn', className: 'x-menu'});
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
      ui.view.appendChild(ui.lines[1].parentElement);
      header.classList.add('x-column-header-sort-DESC');
      menuVisible(false);
    }
  }};
  const result = await invoke(ui, 'dock_preview_structured', {action: 'sort', kind: 'tree', direction: 'desc'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.columns[1].sort, 'DESC');
  assert.deepEqual(result.output.visible_nodes.map(node => [node.path_id, node.index_label, node.label]), [
    ['Root', '1', 'Root'], ['Root>1', '1.2', 'Итог'], ['Root>0', '1.1', 'Итог'],
  ]);
  let selected;
  ui.page.mouse.click = async (x, y) => {
    selected = ui.document.elementFromPoint(x, y);
    selected.classList.add('x-grid-cell-selected');
  };
  mockClipboard(ui, () => selected.textContent);
  const copy = await invoke(ui, 'dock_preview_structured', {action: 'copy_cell', index_label: '1.2'});
  assert.equal(copy.output.copied_text, 'Sibling');
});

test('refuses a nonempty tree when rendered rows cannot be associated with native records', async () => {
  const ui = treeFixture();
  ui.components.get(ui.view.id).getRecord = () => null;
  const result = await invoke(ui, 'dock_preview_structured', {kind: 'tree'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'PREVIEW_STRUCTURED_NOT_READY');
  assert.equal(result.effect_possible, false);
});

test('navigates form search matches without clicking past either boundary', async t => {
  for (const [field, virtualized] of [['display_name', false], ['name', false], ['name', true]]) {
    await t.test(virtualized ? 'virtualized ' + field : field, async () => {
      const ui = formFixture(2, 1);
      const header = field === 'name' ? 'colFormName' : 'colFormDisplayName';
      const title = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;' + header, ext: {}});
      const form = ui.components.get(ui.form.id);
      const [value] = form.getColumnManager().getColumns();
      form.getColumnManager = () => ({getColumns: () => [value, ui.components.get(title.id)]});
      const search = field === 'name' ? 'fldNameSearch' : 'fldDisplayNameSearch';
      const searchField = ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;' + search});
      const input = ui.addElement(searchField, 'input');
      input.value = '';
      input.rect.x = 480;
      const lines = ui.cells.map(cell => cell.parentElement);
      const items = lines.map(line => line.parentElement);
      const view = items[0].parentElement;
      if (virtualized) ui.components.get(view.id).getRecord = line => ui.records[lines.indexOf(line)];
      const arrows = ['up', 'down'].map((dir, i) => {
        const arrow = ui.addElement(searchField, 'div', {className: 'x-form-spinner-' + dir});
        arrow.rect.x = 630 + 130 * i;
        return arrow;
      });
      let active = -1, clicks = 0;
      const renderMatch = index => {
        for (const item of items) item.remove();
        view.appendChild(items[index]);
      };
      ui.page.mouse = {async click(x, y) {
        ++clicks;
        const target = ui.document.elementFromPoint(x, y);
        if (target === input) {
          ui.document.activeElement = input;
          return;
        }
        assert.ok(arrows.includes(target));
        const next = active + (target === arrows[0] ? -1 : 1);
        if (next < 0 || next >= items.length) return;
        items[active]?.classList.remove('bg-gridmenu-curmatch');
        active = next;
        if (virtualized) renderMatch(active);
        items[active].classList.add('bg-gridmenu-curmatch');
      }};
      ui.page.keyboard = {
        async press(key) { assert.equal(key, 'ControlOrMeta+a'); },
        async insertText(text) {
          input.value = text;
          for (const line of lines) ui.addElement(line, 'span', {className: 'bg-gridmenu-searched'});
          if (virtualized) renderMatch(0);
        },
      };
      const searchForm = args => invoke(ui, 'dock_preview_table', {action: 'form_search', field, ...args});
      const navigate = direction => searchForm({navigate: direction});
      const checkSearch = (receipt, count, index, up, down) => {
        assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
        const {matches_count, current_match_index, up_disabled, down_disabled} = receipt.output.search;
        assert.deepEqual([matches_count, current_match_index, up_disabled, down_disabled], [count, index, up, down]);
      };
      const checkBoundary = async (direction, message) => {
        const before = clicks;
        const receipt = await navigate(direction);
        assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
        assert.equal(receipt.effect_possible, false);
        assert.equal(receipt.cleanup_complete, true);
        assert.deepEqual(receipt.error, {code: 'PREVIEW_SEARCH_UNAVAILABLE',
          message: 'PREVIEW_SEARCH_UNAVAILABLE: ' + message});
        assert.equal(clicks, before);
      };
      const empty = await navigate('next');
      assert.equal(empty.error?.code, 'PREVIEW_SEARCH_UNAVAILABLE');
      assert.equal(clicks, 0);

      const query = field === 'name' ? 'Column' : 'Метка';
      const queried = await searchForm({query});
      await checkBoundary('prev', 'no active match yet; navigate next to activate match 1 before prev');
      checkSearch(queried, virtualized ? 1 : 2, null, true, false);
      const first = await navigate('next');
      assert.equal(active, 0);
      if (virtualized) {
        checkSearch(first, 1, 1, true, false);
        checkSearch(await navigate('next'), 1, 1, false, true);
        assert.equal(active, 1);
        checkSearch(await navigate('prev'), 1, 1, true, false);
      } else {
        checkSearch(first, 2, 1, true, false);
        await checkBoundary('prev', 'already at first match (1/2); navigate next to a later match before prev');
        checkSearch(await navigate('next'), 2, 2, false, true);
        assert.equal(active, 1);
        await checkBoundary('next', 'already at last match (2/2)');
        checkSearch(await navigate('prev'), 2, 1, true, false);
      }
      assert.equal(active, 0);
    });
  }
});

test('uses the active form query to decide whether search can move beyond the viewport', async t => {
  for (const field of ['display_name', 'name']) {
    await t.test(field, async () => {
      const ui = formFixture(64, 1);
      const viewport = ui.globals;
      const height = Object.getOwnPropertyDescriptor(viewport, 'innerHeight');
      viewport.innerHeight = 800;
      try {
        const byName = field === 'name';
        const header = byName ? 'colFormName' : 'colFormDisplayName';
        const title = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;' + header, ext: {}});
        const form = ui.components.get(ui.form.id);
        const [value] = form.getColumnManager().getColumns();
        form.getColumnManager = () => ({getColumns: () => [value, ui.components.get(title.id)]});
        const searchField = ui.addElement(ui.dataset, 'div', {
          tid: byName ? 'DataSetForm;fldNameSearch' : 'DataSetForm;fldDisplayNameSearch',
        });
        const input = ui.addElement(searchField, 'input');
        input.value = '';
        input.rect.x = 480;
        const [up, down] = ['up', 'down'].map((direction, i) => {
          const arrow = ui.addElement(searchField, 'div', {className: 'x-form-spinner-' + direction});
          arrow.rect.x = 630 + 130 * i;
          return arrow;
        });
        const lines = ui.cells.map(cell => cell.parentElement);
        lines[0].rect.y = -20;
        const originalY = lines.map(line => line.rect.y);
        for (const index of [0, 1, 2, 63]) {
          const data = ui.records[index].data;
          const middle = index === 1 || index === 2;
          data.Name = (byName && !middle ? 'tArGeT.' : 'CenterTarget.') + index;
          data.DisplayName = !byName && !middle ? 'tArGeT.' : 'CenterTarget.';
        }

        let matches = [], highlights = [], active = -1, clicks = 0;
        const markActive = index => {
          if (active >= 0) {
            lines[active].classList.remove('bg-gridmenu-curmatch');
            lines[active].rect.y = originalY[active];
          }
          active = index;
          if (active < 0) return;
          const line = lines[active];
          if (line.rect.y < 0 || line.rect.y >= viewport.innerHeight) line.rect.y = 120;
          line.classList.add('bg-gridmenu-curmatch');
        };
        ui.page.mouse = {async click(x, y) {
          const target = ui.document.elementFromPoint(x, y);
          if (target === input) {
            ui.document.activeElement = input;
            return;
          }
          assert.ok(target === up || target === down);
          clicks++;
          const next = matches[matches.indexOf(active) + (target === down ? 1 : -1)];
          if (next !== undefined) markActive(next);
        }};
        ui.page.keyboard = {
          async press(key) { assert.equal(key, 'ControlOrMeta+a'); },
          async insertText(text) {
            input.value = text;
            markActive(-1);
            for (const highlight of highlights) highlight.remove();
            matches = text === 'Center' ? [1, 2] : [0, 1, 2, 63];
            highlights = matches.map(index => ui.addElement(lines[index], 'span',
              {className: 'bg-gridmenu-searched'}));
          },
        };
        const search = args => invoke(ui, 'dock_preview_table', {action: 'form_search', field, ...args});
        const navigate = direction => search({navigate: direction});
        const moved = async (direction, expected) => {
          const receipt = await navigate(direction);
          assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
          assert.equal(active, expected);
          return receipt.output;
        };
        const boundary = async (direction, disabled) => {
          const before = clicks;
          const receipt = await navigate(direction);
          return {
            disabled, status: receipt.status, code: receipt.error?.code,
            effect: receipt.effect_possible, cleanup: receipt.cleanup_complete, clicks: clicks - before,
          };
        };

        assert.equal((await search({query: 'Center'})).status, 'SUCCEEDED');
        const first = await moved('next', 1);
        assert.ok(first.visible_rows_count < ui.records.length);
        const beforeFirst = await boundary('prev', first.search.up_disabled);
        const last = await moved('next', 2);
        const afterLast = await boundary('next', last.search.down_disabled);
        const blocked = {
          disabled: true, status: 'NOT_APPLIED', code: 'PREVIEW_SEARCH_UNAVAILABLE',
          effect: false, cleanup: true, clicks: 0,
        };
        assert.deepEqual({beforeFirst, afterLast}, {beforeFirst: blocked, afterLast: blocked});

        assert.equal((await search({query: 'target.'})).status, 'SUCCEEDED');
        await moved('next', 0);
        assert.equal((await moved('next', 1)).search.up_disabled, false);
        await moved('prev', 0);
        await moved('next', 1);
        assert.equal((await moved('next', 2)).search.down_disabled, false);
        await moved('next', 63);
      } finally {
        if (height) Object.defineProperty(viewport, 'innerHeight', height);
        else delete viewport.innerHeight;
      }
    });
  }
});

test('omits arbitrary browser details from a preview search error', async () => {
  const ui = formFixture(1, 1);
  ui.page.evaluate = async () => { throw Error('page.evaluate: PREVIEW_SEARCH_UNAVAILABLE: raw browser detail'); };
  const result = await invoke(ui, 'dock_preview_table', {action: 'form_search', navigate: 'next'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.deepEqual(result.error, {code: 'PREVIEW_SEARCH_UNAVAILABLE', message: 'PREVIEW_SEARCH_UNAVAILABLE'});
});

test('shows a form Name column without an element and waits for the column submenu trigger', async () => {
  const ui = formFixture(1, 1);
  const header = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormDisplayName', ext: {}});
  const displayName = ui.components.get(header.id);
  const name = {id: 'form-name', itemId: 'colFormName', dataIndex: 'Name', hidden: true};
  const form = ui.components.get(ui.form.id);
  const [value] = form.getColumnManager().getColumns();
  form.getColumnManager = () => ({getColumns: () => [displayName, name, value]});
  const text = ui.addElement(header, 'span', {className: 'x-column-header-text'});
  const trigger = ui.addElement(header, 'div', {tid: 'colFormDisplayName;HeaderTrg'});
  text.rect.x = 180;
  trigger.rect.x = 320;
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'grdDataForm;colFormDisplayName;mn', className: 'x-menu'});
  const item = ui.addElement(menu, 'div', {tid: 'colFormDisplayName;mn;columnItem'});
  const submenu = ui.addElement(menu, 'div', {tid: 'grdDataForm;colFormDisplayName;mn;columnItem;mn', className: 'x-menu'});
  const check = ui.addElement(submenu, 'div', {tid: 'colFormDisplayName;mn;columnItem;mn;mn.ch-1',
    ext: {checked: false, headerId: name.id}});
  const offscreen = ui.addElement(ui.document.body, 'div', {tid: 'another;mn', className: 'x-menu'});
  offscreen.rect.y = -10000;
  ui.addElement(offscreen, 'div', {tid: 'another;mn;columnItem'});
  const menus = [menu, item, submenu, check];
  menus.forEach((el, i) => { el.rect.x = 500 + i * 130; el.style.display = 'none'; });
  ui.page.waitForTimeout = async () => { if (menu.style.display === '') item.style.display = ''; };
  ui.page.mouse = {async move(x, y) {
    const hit = ui.document.elementFromPoint(x, y);
    if (hit === item) submenu.style.display = check.style.display = '';
    else assert.equal(hit, text);
  }, async click(x, y) {
    const hit = ui.document.elementFromPoint(x, y);
    if (hit === trigger) { menu.style.display = ''; return; }
    assert.equal(hit, check);
    const nameEl = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormName'});
    Object.assign(name, {hidden: false, el: {dom: nameEl}});
    menus.forEach(el => { el.style.display = 'none'; });
  }};
  const result = await invoke(ui, 'dock_preview_table', {action: 'form_configure', show_name: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.show_name, true);
});

test('does not send form input keystrokes to a substituted focus target', async () => {
  for (const stage of ['click', 'select', 'type']) {
    const ui = formFixture(1, 10);
    const field = ui.addElement(ui.dataset, 'div', {tid: 'DataSetForm;fldRowNumber'});
    const input = ui.addElement(field, 'input');
    input.value = '2';
    input.rect.x = 250;
    const presses = [];
    ui.page.mouse = {async click() { ui.document.activeElement = stage === 'click' ? ui.document.body : input; }};
    ui.page.keyboard = {
      async press(key) {
        presses.push(key);
        if (stage === 'select') ui.document.activeElement = ui.document.body;
      },
      async type() {
        presses.push('type');
        if (stage === 'type') ui.document.activeElement = ui.document.body;
      },
    };
    const result = await invoke(ui, 'dock_preview_table', {action: 'form_navigate', row_input: '3'});
    assert.equal(result.error?.code, 'PREVIEW_FOCUS_UNAVAILABLE');
    assert.deepEqual(presses, {click: [], select: ['ControlOrMeta+a'], type: ['ControlOrMeta+a', 'type']}[stage]);
  }
});

test('refuses disappeared copy targets and unrelated clipboard text', async () => {
  for (const fault of ['disappear', 'deselect', 'clipboard']) {
    const ui = probeFixture();
    const sharedPrefix = 'a'.repeat(5000);
    ui.cell.textContent = sharedPrefix + ' selected';
    let copied = false;
    const otherText = sharedPrefix + ' unrelated clipboard';
    const clipboard = mockClipboard(ui, () => { copied = true; return otherText; });
    const grant = ui.page.context;
    ui.page.context = () => ({async grantPermissions(...args) {
      await grant().grantPermissions(...args);
      if (fault === 'disappear') ui.cell.remove();
      if (fault === 'deselect') ui.cell.classList.remove('x-grid-cell-selected');
    }});
    const result = await invoke(ui, 'dock_preview_table', {
      action: 'select_and_copy', surface: 'grid', columns: ['Probe'], copy: true,
    });
    assert.equal(result.error?.code, fault === 'clipboard' ? 'PREVIEW_CLIPBOARD_UNEXPECTED' : 'PREVIEW_CELL_UNAVAILABLE');
    assert.equal(copied, fault === 'clipboard');
    assert.equal(clipboard(), fault === 'clipboard' ? otherText : 'fixture baseline');
  }
});

test('does not dismiss a foreign menu that replaces the preview context menu', async () => {
  const ui = formFixture(2, 1);
  const title = ui.addElement(ui.form, 'div', {tid: 'grdDataForm;colFormDisplayName', ext: {}});
  const form = ui.components.get(ui.form.id);
  const [value] = form.getColumnManager().getColumns();
  form.getColumnManager = () => ({getColumns: () => [value, ui.components.get(title.id)]});
  const menu = ui.addElement(ui.document.body, 'div', {tid: 'DataSetForm;grdDataForm;mn', className: 'x-menu'});
  const item = ui.addElement(menu, 'div', {tid: 'grdDataForm;mn;mniMoveDown'});
  item.rect.x = 640;
  menu.style.display = item.style.display = 'none';
  const foreign = ui.addElement(ui.document.body, 'div', {tid: 'Graph;mn', className: 'x-menu'});
  foreign.style.display = 'none';
  ui.page.mouse = {async click(_x, _y, options) {
    if (options?.button === 'right') { menu.style.display = item.style.display = ''; return; }
    menu.style.display = item.style.display = 'none';
    foreign.style.display = '';
  }};
  const keys = [];
  ui.page.keyboard = {async press(key) {
    keys.push(key);
    foreign.style.display = 'none';
  }};
  const result = await invoke(ui, 'dock_preview_table', {
    action: 'form_configure', move_field: {name: 'Column0', direction: 'down'},
  });
  assert.equal(result.error?.code, 'PREVIEW_MENU_OPEN');
  assert.deepEqual(keys, []);
  assert.equal(foreign.style.display, '');
});

test('reads the table across the panel tool window, docking, close and splitter reopen', async () => {
  const ui = tableFixture({window: true});
  const {document, manager, parent: window, root, components} = ui;
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix + ';ModelForm;';
  const add = (parent, tid, options) => ui.addElement(parent, 'div', {tid: prefix + tid, ...options});
  window.setAttribute('data-tid', prefix + 'PreviewWindow');
  root.setAttribute('data-tid', prefix + 'PreviewWindow;PreviewForm');
  const panel = add(document.body, 'pnlDown', {ext: {collapsed: 'bottom'}});
  const canvas = add(document.body, 'cmpDiagram');
  canvas.rect.x = 1000;
  const shape = add(canvas, 'Graph;node;Output_Data-0');
  const node = {FGuid: 'node', data: {}, FCell: {}};
  const port = {FGuid: 'port', FSubType: 1, FType: 1, parent: node, FCell: {parent: node.FCell}};
  node.FPorts = [{FCollection: [port]}];
  ui.controller.FController.FDiagram = {
    FmxGraph: {container: canvas, getSelectionCells: () => [node.FCell],
      view: {getState: () => ({shape: {node: shape}})}},
    FNodes: {FCollection: [node]},
  };
  Object.assign(manager.FPreviewForm, {FCurrentPreviewNode: node, FCurrentPreviewPort: port});
  components.get(ui.dataset.id).Controller = {FModelNode: node.data,
    FDataTable: {FTotalRowCount: 0}, FColumnInfosStore: ui.makeStore(ui.headers.map(c => ({data: {Name: c.dataIndex}})))};
  add(root, 'PreviewWindow;PreviewForm;p.h;t.br;tb', {className: 'x-tab-active', text: 'Port'});
  const down = add(window, 'PreviewWindow;p.h;btnDown');
  down.rect.x = 600;
  const splitter = add(document.body, 'pnlWorkarea;bordersplitter-1');
  splitter.rect.x = 800;
  const button = ui.addElement(splitter, 'div', {className: 'x-collapse-el'});
  button.rect.x = 800;
  const mask = manager.FPreviewWindow.FView.zIndexManager.mask.dom;
  const mount = placement => {
    const floating = placement === 'window';
    const docked = placement === 'docked_bottom';
    manager.FPreviewVisible = floating || docked;
    manager.FPreviewPosition = floating ? 0 : 2;
    (floating ? window : panel).appendChild(root);
    components.get(panel.id).collapsed = docked ? false : 'bottom';
    components.get(window.id).hidden = !floating;
    window.rect.y = floating ? 20 : -10000;
    if (floating) window.classList.remove('x-hidden-offsets');
    else window.classList.add('x-hidden-offsets');
    mask.style.display = floating ? '' : 'none';
  };
  Object.assign(ui.globals, {innerWidth: 1280, innerHeight: 800});
  ui.page.evaluate = async expression => {
    try { return structuredClone(await runInNewContext(expression, ui.globals)); }
    catch (error) { throw Error('page.evaluate: Error: ' + error.message); }
  };
  mount('window');
  ui.page.mouse = {async click(x, y) {
    const hit = document.elementFromPoint(x, y);
    if (hit === down) mount('docked_bottom');
    else {
      assert.equal(hit, button);
      mount(components.get(panel.id).collapsed ? 'docked_bottom' : 'closed');
    }
  }};
  const panelAction = async (args, placement) => {
    const result = await invoke(ui, 'dock_preview_panel', args);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.placement, placement);
  };
  const table = () => invoke(ui, 'dock_preview_table');
  await panelAction({action: 'inspect'}, 'window');
  assert.equal((await table()).status, 'SUCCEEDED');
  await panelAction({action: 'set_placement', placement: 'dock_bottom'}, 'docked_bottom');
  const docked = await table();
  assert.equal(docked.status, 'SUCCEEDED', JSON.stringify(docked));
  const other = add(document.body, 'OtherWindow', {className: 'x-window', ext: {hidden: false}});
  assert.equal((await table()).error?.code, 'PREVIEW_BLOCKED');
  other.remove();
  await panelAction({action: 'set_placement', placement: 'collapse_splitter'}, 'closed');
  assert.equal((await table()).error?.code, 'PREVIEW_NOT_OPEN');
  await panelAction({action: 'open', trigger: 'splitter'}, 'docked_bottom');
  assert.deepEqual((await table()).output, docked.output);
});
