import assert from 'node:assert/strict';
import test from 'node:test';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const toolName = 'dock_visualizer_table_wizard_preview';
const request = {
  operation_id: 'wizard-preview-1', document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'node-1', action: 'read',
};

test('registers wizard preview with the guarded Studio action runtime', () => {
  const operation = findStudioOp(toolName);
  assert.equal(operation?.action.action_key, 'visualizer.table.wizard_preview');
  const studio = createStudioFixture();
  assert.equal(operation.prepare(request, studio.workspaceContext).browserTask.documentId, 'doc-1');
  assert.throws(() => operation.prepare(request, createStudioFixture({readOnly: true}).workspaceContext),
    /WIZARD_PREVIEW_SCENARIO_REQUIRED/);
});

function makePreview({
  startInWizard = false, active = false, noPreview = false, disabledPreview = false,
  scriptError = false, closeConfirm = false, lotsOfText = false, labels = ['ID', 'Precise amount', 'Event date', 'Category', 'Spare'],
} = {}) {
  const fixture = createStudioFixture();
  const {document, addElement, controller, components, workflow, globals} = fixture;
  const prefix = 'MF;TF-1';
  const base = prefix + ';WizrdMCF';
  const formTid = base + ';JavaScriptOutputPreviewForm';
  const graph = controller.FController;
  const node = {FGuid: request.node_id, data: {Status: active ? 4 : 0}};
  const events = [];
  let selection = [];
  graph.FDiagram = {
    FNodes: {FCollection: [node]},
    GetSelectedNodes: () => selection, GetSelectedAnnotations: () => [],
    SelectItems: nodes => { events.push('select'); selection = nodes; },
  };
  const button = (parent, tid, handler, text) => {
    const element = addElement(parent, 'button', {tid, text, ext: {}});
    element.click = handler;
    return element;
  };
  const records = Array.from({length: 120}, (_, i) => ({
    data: [i + 1, 123.456789, '2025-01-02T09:15:37', i ? '' : null, lotsOfText ? 'я"'.repeat(3700) : ''],
  })).slice(0, 100);
  let columns;
  let wizard, preview;
  const cmp = el => components.get(el.id);
  const closeWizard = () => {
    events.push('close-wizard');
    wizard.remove();
    controller.FController = graph;
    controller.Node.data.node = workflow;
  };

  function showPreview() {
    events.push('open-preview');
    if (!preview) {
      preview = addElement(document.body, 'div', {tid: formTid, className: 'x-window', ext: {}});
      button(preview, formTid + ';p.h;close', () => {
        events.push('close-preview');
        cmp(preview).hidden = true;
        preview.style.display = 'none';
      });
    }
    preview.style.display = 'block';
    Object.assign(cmp(preview), {hidden: false, Controller: {FLoaded: true}});
    if (scriptError) {
      events.push('error');
      const toast = addElement(document.body, 'div', {className: 'x-window bg-notify-msg-color-error',
        text: 'Script preview failed', ext: {$className: 'Ext.window.Toast'}});
      cmp(toast).close = () => { events.push('close-toast'); toast.remove(); };
      addElement(preview, 'div', {tid: formTid + ';PreviewPanel;cntErrorInfo', text: 'Script preview failed'});
      return;
    }
    const grid = addElement(preview, 'div', {tid: formTid + ';grdPreview', ext: {}});
    for (const previous of preview.children.filter(el => el !== grid && el.getAttribute('data-tid') === formTid + ';grdPreview')) {
      previous.remove();
    }
    columns = labels.map((text, index) => {
      const el = addElement(grid, 'div', {ext: {}});
      const cell = addElement(grid, 'td');
      const inner = addElement(cell, 'div', {className: 'x-grid-cell-inner'});
      return {id: el.id, text, dataIndex: String(index), el: {dom: el}, hidden: false, locked: false, cell, inner};
    });
    let row = records[0];
    const part = locked => {
      const getGridColumns = () => columns.filter(col => col.locked === locked);
      let anchor;
      const menu = {
        hide() { anchor = undefined; },
        getComponent(id) {
          assert.ok(anchor);
          if (id === 'columnItem') return {
            getMenu: () => ({items: {findBy: predicate => getGridColumns().map(col => ({
              headerId: col.id,
              setChecked(value) { events.push(value ? 'show' : 'hide'); col.hidden = !value; },
            })).find(predicate)}}),
          };
          const el = addElement(grid, 'button');
          el.click = () => { events.push(id); anchor.locked = id === 'lockItem'; el.remove(); };
          return {el: {dom: el}};
        },
      };
      return {
        headerCt: {
          getGridColumns, getVisibleGridColumns: () => getGridColumns().filter(col => !col.hidden),
          showMenuBy(_event, el, column) { assert.equal(el, column.el.dom); anchor = column; },
          getMenu: () => menu,
        },
        getView: () => ({
          getCell(record, column) {
            if (record !== row) return null;
            const display = [String(record.data[0]), '123,46', '02.01.2025, 09:15', '\u00a0',
              lotsOfText ? record.data[4] : '\u00a0'];
            column.inner.textContent = display[Number(column.dataIndex)];
            return column.cell;
          },
        }),
        ensureVisible(record) { row = record; },
      };
    };
    Object.assign(cmp(grid), {lockedGrid: part(true), normalGrid: part(false), getStore: () => store});
    const store = fixture.makeStore(records);
  }

  function showWizard() {
    events.push('open-wizard');
    wizard = fixture.addWizard();
    const owner = {FGuid: node.FGuid, FModelNode: node.data, ParentNode: workflow};
    controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode: owner});
    controller.FController = {FView: {el: {dom: wizard}}, FModelNode: node.data};
    button(wizard, base + ';btnClose', () => {
      if (!closeConfirm) return closeWizard();
      const confirmation = fixture.showCloseConfirm(wizard);
      confirmation.yesButton.click = () => {
        confirmation.mask.remove();
        confirmation.dialog.remove();
        fixture.WindowManager.front = null;
        fixture.WindowManager.mask = null;
        closeWizard();
      };
    });
    const first = addElement(wizard, 'div', {tid: base + ';JavaScriptColumnsWizard'});
    if (noPreview) return;
    const next = button(wizard, base + ';btnNext', () => {
      events.push('next');
      first.remove();
      next.remove();
      const code = addElement(wizard, 'div', {tid: base + ';JavaScriptCodeWizard'});
      button(code, base + ';JavaScriptCodeWizard;btnPreview', showPreview).disabled = disabledPreview;
    });
  }

  button(document.body, prefix + ';ModelForm;btnSetup', () => {
    events.push('setup');
    if (node.data.Status !== 4) return showWizard();
    const dialog = addElement(document.body, 'div', {className: 'x-window x-message-box', ext: {}});
    addElement(dialog, 'div', {tid: 'msgbox;cnt;cnt', text: 'Настройка узла приведет к его деактивации.'});
    button(dialog, 'msgbox;tlb;yes', () => {
      events.push('deactivate');
      node.data.Status = 0;
      dialog.remove();
      showWizard();
    }, 'Да');
  });
  if (startInWizard) showWizard();
  const run = async (args = {}) => {
    const operation = findStudioOp(toolName);
    const input = {...request, ...args};
    const prepared = operation.prepare(input, fixture.workspaceContext);
    const page = fixture.page;
    const task = {...prepared.browserTask, operationId: input.operation_id, deadline: Date.now() + 10_000};
    const result = await eval(operation.browserCode(task));
    if (result.status === 'SUCCEEDED') validateActionParameters(operation.action.output_schema, result.output);
    operation.validateReceipt(prepared, result);
    return result;
  };
  return {run, events, document, prefix: formTid, preview: () => preview, columns: () => columns, node};
}

test('reads displayed cells across the entire capped preview and returns to the graph', async () => {
  const studio = makePreview({closeConfirm: true});
  const result = await studio.run({max_rows: 100});
  assert.equal(result.status, 'SUCCEEDED');
  const output = result.output;
  assert.equal(output.row_cap, 100);
  assert.equal(output.row_count, 100);
  assert.equal(output.rows.length, 100);
  assert.equal(output.rows_truncated, false);
  assert.deepEqual(output.rows[0], ['1', '123,46', '02.01.2025, 09:15', null, '']);
  assert.deepEqual(output.rows[99], ['100', '123,46', '02.01.2025, 09:15', '', '']);
  assert.deepEqual(output.capabilities, {
    sort: false, filter: false, format: false, search: false, column_visibility: true, column_pin: true,
  });
  assert.equal(output.returned_to_scenario, true);
  assert.equal(output.wizard_open, false);
  assert.equal(output.package_saved, false);
  assert.deepEqual(studio.events, ['select', 'setup', 'open-wizard', 'next', 'open-preview', 'close-preview', 'close-wizard']);
  assert.equal(studio.preview().isConnected, true);
  assert.equal(studio.preview().style.display, 'none');
});

test('uses the header menu to hide, show, pin and unpin by exact label or index', async () => {
  const studio = makePreview({startInWizard: true});
  const first = await studio.run({
    action: 'columns', columns: {hide: ['Spare'], pin: ['1']}, close_preview: false,
  });
  assert.equal(first.status, 'SUCCEEDED');
  assert.equal(first.output.preview_open, true);
  assert.deepEqual(first.output.columns[0], {index: '1', label: 'Precise amount', visible: true, pinned: true});
  assert.equal(first.output.columns.find(c => c.index === '4').visible, false);
  assert.deepEqual(first.output.rows[0], ['123,46', '1', '02.01.2025, 09:15', null]);

  const second = await studio.run({
    operation_id: 'wizard-preview-2', action: 'columns', columns: {show: ['4'], unpin: ['Precise amount']},
  });
  assert.equal(second.status, 'SUCCEEDED');
  assert.ok(second.output.columns.every(c => c.visible && !c.pinned));
  assert.equal(second.output.rows[0].length, 5);
  assert.equal(second.output.wizard_open, true);
  assert.deepEqual(studio.events.filter(e => ['show', 'hide', 'lockItem', 'unlockItem'].includes(e)),
    ['lockItem', 'hide', 'show', 'unlockItem']);
});

test('reopens the preview with reset columns and keeps the original wizard open', async () => {
  const studio = makePreview({startInWizard: true});
  const result = await studio.run({
    node_id: undefined, action: 'columns', columns: {hide: ['Spare'], pin: ['ID']},
    reopen_preview: true, return_to_scenario: false,
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.node_id, request.node_id);
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.wizard_open, true);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, false);
  assert.ok(result.output.columns.every(col => col.visible && !col.pinned));
  assert.equal(studio.events.filter(e => e === 'open-preview').length, 2);
  assert.equal(studio.events.filter(e => e === 'close-preview').length, 2);
});

test('returns from a pre-existing wizard only on explicit request', async () => {
  const studio = makePreview({startInWizard: true, closeConfirm: true});
  const result = await studio.run({return_to_scenario: true, close_preview: false, max_rows: 0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.wizard_open, false);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.rows.length, 0);
  assert.equal(result.output.rows_truncated, true);
  assert.ok(studio.events.includes('close-wizard'));
});

test('refuses an active graph node before selection and deactivates only with opt-in', async () => {
  const studio = makePreview({active: true});
  const refused = await studio.run();
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'WIZARD_DEACTIVATION_REQUIRED');
  assert.equal(refused.effect_possible, false);
  assert.equal(studio.node.data.Status, 4);
  assert.deepEqual(studio.events, []);

  const result = await studio.run({allow_deactivate: true, max_rows: 1});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(studio.node.data.Status, 0);
  assert.equal(studio.events.filter(e => e === 'deactivate').length, 1);
});

test('script failure closes the error toast and preview, then cancels the tool-owned wizard', async () => {
  const studio = makePreview({scriptError: true});
  const result = await studio.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.match(result.error.message, /Script preview failed/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(studio.events.slice(-4), ['error', 'close-toast', 'close-preview', 'close-wizard']);
});

test('refuses missing and disabled Preview buttons and closes the tool-owned wizard', async () => {
  for (const options of [{noPreview: true}, {disabledPreview: true}]) {
    const studio = makePreview(options);
    const result = await studio.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_UNAVAILABLE');
    assert.equal(studio.events.includes('open-preview'), false);
    assert.equal(studio.events.at(-1), 'close-wizard');
  }
});

test('refuses a mismatched wizard owner and a missing graph node id', async () => {
  for (const [options, node_id] of [[{startInWizard: true}, 'wrong-node'], [{}, undefined]]) {
    const studio = makePreview(options);
    const before = [...studio.events];
    const result = await studio.run({node_id});
    assert.equal(result.error.code, 'WIZARD_PREVIEW_SCENARIO_REQUIRED');
    assert.deepEqual(studio.events, before);
  }
});

test('rejects invalid column plans before any menu command', async () => {
  for (const [columns, suffix] of [
    [{hide: ['missing']}, 'COLUMN_UNAVAILABLE'],
    [{hide: ['Category']}, 'COLUMN_AMBIGUOUS'],
    [{hide: ['1', 'ID', '2', '3', '4']}, 'INVALID'],
    [{hide: ['Precise amount'], pin: ['1']}, 'INVALID'],
    [{hide: ['1', 'Precise amount']}, 'INVALID'],
  ]) {
    const studio = makePreview({labels: ['ID', 'Precise amount', 'Event date', 'Category', 'Category']});
    const result = await studio.run({action: 'columns', columns});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_' + suffix);
    assert.ok(studio.columns().every(c => !c.hidden && !c.locked));
  }
  const op = findStudioOp(toolName);
  const context = createStudioFixture().workspaceContext;
  for (const columns of [{pin: ['ID'], unpin: ['ID']}, {hide: ['ID'], show: ['ID']},
    {hide: ['ID'], pin: ['ID']}, {show: ['ID', 'ID']}]) {
    assert.throws(() => op.prepare({...request, action: 'columns', columns}, context), /WIZARD_PREVIEW_INVALID/);
  }
  assert.throws(() => op.prepare({...request, columns: {hide: ['ID']}}, context), /WIZARD_PREVIEW_INVALID/);
});

test('truncates the UTF-8 wire receipt with whole rows and consistent column limits', async () => {
  const studio = makePreview({lotsOfText: true});
  const result = await studio.run({max_rows: 100});
  assert.equal(result.status, 'SUCCEEDED');
  assert.ok(previewWireSize(result) + Buffer.byteLength(JSON.stringify(result)) <= USER_PREVIEW_WIRE_BUDGET - 1000);
  assert.equal(result.output.rows.length, 1);
  assert.equal(result.output.rows[0][4], 'я"'.repeat(3700));
  assert.equal(result.output.rows_truncated, true);

  const limited = await makePreview().run({max_rows: 1, max_columns: 2});
  assert.equal(limited.output.columns_total, 5);
  assert.equal(limited.output.columns_truncated, true);
  assert.equal(limited.output.columns.length, 2);
  assert.deepEqual(limited.output.rows, [['1', '123,46']]);
});
