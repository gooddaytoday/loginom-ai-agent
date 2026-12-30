import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = {
  operation_id: 'mssql-consumer', document_id: 'doc-1', workflow_id: 'wf-1',
  node_id: 'node-1', kind: 'import',
};
const sourceId = 'reference-1';
const address = 'db.example.test:1433:demo';

function fixture({
  path = address, linked = false, kind = 'import', activationFails = false,
  exportFromVariable = false, exportMode = 0,
} = {}) {
  const f = createStudioFixture();
  const { document, controller, globals, workflow } = f;
  const { prefix } = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const model = controller.FController;
  const canvas = f.addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const drawing = f.addElement(canvas, 'rect', { tid: prefix + ';Graph;Import' });
  const node = { FGuid: request.node_id, FIconCls: 'bg-vendor-icon-db' + kind, FCell: {}, FPorts: [] };
  const source = { FGuid: sourceId, FIconCls: 'bg-vendor-icon-mssqloledbunidacdbconnection', FCell: {}, FPorts: [] };
  const names = [prefix + ';Graph;↶Source', prefix + ';Graph;Import'];
  f.addElement(canvas, 'div', { tid: names[0] + ';ReferenceInfo' });
  const port = (parent, name, tid, x) => {
    const rendered = f.addElement(canvas, 'rect', { tid: tid + ';' + name });
    rendered.rect = { x, y: 120, width: 10, height: 10 };
    const contact = { parent, FCell: { rendered } };
    parent.FPorts = [{ FCollection: [contact] }];
    return contact;
  };
  const output = port(source, 'Output_Connection-0', names[0], 200);
  const input = port(node, 'Input_Connection-0', names[1], 300);
  let selected = node.FCell;
  const graph = {
    connectionHandler: { first: {}, previous: { cell: output.FCell, }, marker: { validState: { cell: input.FCell } } },
    container: canvas, view: { getState: cell => ({ shape: { node: cell.rendered ?? drawing } }) },
    getSelectionCells: () => [selected] };
  const edges = [];
  const drawLink = () => {
    const rendered = f.addElement(canvas, 'path', {
      tid: names[0] + '|Output_Connection-0|Import|Input_Connection-0',
    });
    rendered.rect = { x: 210, y: 123, width: 90, height: 4 };
    edges.push({ FGuid: 'link-1', FSourcePort: output, FTargetPort: input,
      FCell: { rendered, edge: true, source: output.FCell, target: input.FCell } });
  };
  if (linked) drawLink();
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: [node, source] }, FLinks: { FCollection: edges } };
  const menu = f.addElement(document.body, 'div', { className: 'x-menu' });
  menu.style.display = 'none';
  model.FNodeContextMenu = { el: { dom: menu } };
  const setup = f.addElement(menu, 'button', { tid: 'mn;mniSetupNode' });
  const steps = [];
  let tick = Date.now(), sequence = 0, wizard;
  globals.Date = { now: () => tick };
  const actions = new Map([
    [drawing, options => { assert.equal(options.button, 'right'); menu.style.display = ''; }],
    [setup, () => {
      menu.style.display = 'none';
      wizard = f.addWizard();
      const name = { script: 'SQLScriptQueryWizard', export: 'DBExportParamsWizard', import: 'DBImportWizard' }[kind];
      const base = prefix + ';WizrdMCF;' + name + ';';
      const pane = f.addElement(wizard, 'div', { tid: base.slice(0, -1) });
      let connectionPath = path;
      f.addElement(pane, 'input', { tid: base + 'edtConnection',
        ext: { readOnly: true, getValue: () => connectionPath } });
      const connect = f.addElement(pane, 'button', { tid: base + 'btnConnect', text: 'Активировать',
        ext: { disabled: path === 'Нет подключения' } });
      if (activationFails) actions.set(connect, () => { connectionPath = 'Ошибка'; });
      if (kind === 'import') {
        let tableName = '';
        const table = f.addElement(pane, 'div', { tid: base + 'pedTableName;ValueControl',
          ext: { getValue: () => tableName } });
        const tableInput = f.addElement(table, 'input', { tid: base + 'pedTableName;ValueControl;InputEl' });
        f.components.get(table.id).inputEl = { dom: tableInput };
        actions.set(tableInput, value => { tableName = value; });
        const next = f.addElement(wizard, 'button', { tid: prefix + ';WizrdMCF;btnNext' });
        actions.set(next, () => {
          assert.equal(tableName, 'ProbeTable');
          pane.remove();
          next.remove();
          const filter = f.addElement(wizard, 'div', { tid: prefix + ';WizrdMCF;DBImportFilterWizard' });
          f.addElement(filter, 'div', { tid: prefix + ';WizrdMCF;DBImportFilterWizard;FilterDataPanel' });
          f.addElement(filter, 'button', { tid: prefix + ';WizrdMCF;DBImportFilterWizard;btnConnect', text: 'Подключить' });
        });
        let sql = false;
        for (const [mode, isSql] of [['rbTable', false], ['rbSQL', true]]) {
          const radio = f.addElement(pane, 'div', { tid: base + mode, ext: { getValue: () => sql === isSql } });
          const toggle = f.addElement(radio, 'button', { tid: base + mode + ';DisplayEl' });
          actions.set(toggle, () => { sql = isSql; });
        }
      }
      if (kind === 'script') {
        let runForEach = true;
        const field = f.addElement(pane, 'div', {
          tid: base + 'pedRun4EachRow;ValueControl', ext: { getValue: () => runForEach },
        });
        const toggle = f.addElement(field, 'button', { tid: base + 'pedRun4EachRow;ValueControl;DisplayEl' });
        actions.set(toggle, () => { runForEach = !runForEach; });
        f.addElement(pane, 'div', {
          tid: base + 'pedTransactionBlockSize;ValueControl', ext: { getRawValue: () => 'Управляется скриптом' },
        });
      }
      let exportDirty = false;
      if (kind === 'export') {
        let manual = exportMode, variable = exportFromVariable, picked = variable ? 'mode2' : '', picker;
        let manualReadyAt = 0;
        const exportType = f.addElement(pane, 'div', { tid: base + 'pedExportType' });
        const radio = f.addElement(exportType, 'div', { tid: base + 'pedExportType;rbgExportType' });
        for (let i = 0; i < 6; i++) {
          const field = f.addElement(radio, 'div', {
            tid: radio.getAttribute('data-tid') + ';radiofield' + (i ? '-' + i : ''),
            ext: { inputValue: String(i), getValue: () => !variable && manual === i },
          });
          const component = f.components.get(field.id);
          Object.defineProperty(component, 'disabled', { get: () => variable || tick < manualReadyAt });
          const toggle = f.addElement(field, 'button', { tid: field.getAttribute('data-tid') + ';DisplayEl' });
          actions.set(toggle, () => {
            assert.equal(component.disabled, false);
            manual = i;
            exportDirty = true;
          });
        }
        const switcher = f.addElement(exportType, 'button', { tid: base + 'pedExportType;SwitchButton' });
        const variableField = f.addElement(exportType, 'div', {
          tid: base + 'pedExportType;VariableContainer;VariableControl',
          ext: { getPicker: () => ({ el: { dom: picker } }), getRawValue: () => picked },
        });
        const showSource = () => {
          switcher.className = variable ? 'x-btn-pressed' : '';
          variableField.style.display = variable ? '' : 'none';
        };
        showSource();
        const trigger = f.addElement(variableField, 'button', { tid: variableField.getAttribute('data-tid') + ';trg_picker' });
        actions.set(switcher, () => {
          variable = !variable;
          if (!variable) manualReadyAt = tick + 160;
          showSource();
          exportDirty = true;
        });
        actions.set(trigger, () => {
          picker = f.addElement(wizard, 'div', { tid: variableField.getAttribute('data-tid') + ';boundlist' });
          const item = f.addElement(picker, 'div', { tid: picker.getAttribute('data-tid') + ';mode2', className: 'x-boundlist-item', text: 'mode2' });
          actions.set(item, () => { picked = 'mode2'; picker.remove(); exportDirty = true; });
        });
        f.addElement(pane, 'div', { tid: base + 'pedMaxParamSets;ValueControl', ext: { getValue: () => 1000 } });
        f.addElement(pane, 'div', { tid: base + 'pedRecordCountForCommit;ValueControl', ext: { getValue: () => 0 } });
        f.addElement(pane, 'button', { tid: base + 'btnCreateTable', ext: { disabled: true } });
      }
      let ignored = false;
      const silent = f.addElement(pane, 'div', { tid: base + 'pedSilentActivation;ValueControl',
        ext: { getValue: () => ignored } });
      const ignore = f.addElement(silent, 'button', { tid: base + 'pedSilentActivation;ValueControl;DisplayEl' });
      actions.set(ignore, () => { ignored = !ignored; });
      const close = f.addElement(wizard, 'button', { tid: prefix + ';WizrdMCF;btnClose' });
      const returnToCanvas = () => {
        wizard.remove();
        controller.Node.data.node = workflow;
        controller.FController = model;
      };
      actions.set(close, () => {
        if (!exportDirty) return returnToCanvas();
        const { mask, dialog, yesButton } = f.showCloseConfirm(wizard);
        actions.set(yesButton, () => {
          mask.remove();
          dialog.remove();
          returnToCanvas();
        });
      });
      const owner = { FGuid: request.node_id, ParentNode: workflow, FModelNode: node };
      controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), { ParentNode: owner });
      controller.FController = { FModelNode: node, FView: { el: { dom: wizard } } };
    }],
  ]);
  const toolbar = f.addElement(document.body, 'button', { tid: prefix + ';ModelForm;btnRemoveSelected' });
  actions.set(toolbar, () => {
    const { dialog, mask, yesButton } = f.showCloseConfirm(null, { message: 'Удалить выделенную связь?' });
    yesButton.textContent = 'Удалить';
    const no = f.addElement(dialog, 'button', { tid: 'msgbox;tlb;no', text: 'Нет' });
    const close = () => { dialog.remove(); mask.remove(); };
    actions.set(no, close);
    actions.set(yesButton, () => {
      edges.pop().FCell.rendered.remove();
      close();
    });
  });
  const page = {
    mouse: {
      async click() {
        selected = edges[0].FCell;
        for (const end of ['SourceBend', 'TargetBend']) {
          f.addElement(canvas, 'div', { tid: selected.rendered.getAttribute('data-tid') + ';' + end });
        }
      },
      async move() {},
      async down() { graph.isMouseDown = true; },
      async up() { graph.isMouseDown = false; drawLink(); },
    },
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const element = document.querySelectorAll(selector.replace(/:visible$/, '')).find(el => el.checkVisibility());
      return { async fill(value) { element.value = value; },
        async press(key) { assert.equal(key, 'Tab'); actions.get(element)(element.value); },
        async click(options) {
        assert.ok(element, selector);
        if (!options?.trial) {
          steps.push(element.getAttribute('data-tid'));
          assert.ok(actions.has(element), selector);
          actions.get(element)(options);
        }
      } };
    },
  };
  const op = findStudioOp('dock_connection_mssql_consumer');
  assert.ok(op);
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute: code => runInNewContext(code, { Date: globals.Date })(page), redactor: value => value,
  });
  return { steps, async run(args) {
    const operation_id = request.operation_id + '-' + ++sequence;
    const result = await runtime.runStudioOp(op, { ...request, ...args, operation_id });
    if (result.cleanup_complete) assert.equal(controller.Node.data.node, workflow);
    return result;
  } };
}

test('reads the import connection path and activation control without connecting or applying', async () => {
  const ui = fixture();
  const result = await ui.run({ action: 'inspect', expected_address: address });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.connection, { state: 'configured', address_matches: true, connect_enabled: true });
  assert.equal(result.output.package_saved, false);
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$/.test(tid)));
});

test('connects the MSSQL reference output to a free Connection input and verifies the new edge', async () => {
  const ui = fixture();
  const result = await ui.run({ action: 'link', source_node_id: sourceId });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.link_id, 'link-1');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(ui.steps, []);
});

test('cancels the removal of one Connection edge without removing the card or edge', async () => {
  const ui = fixture({ linked: true });
  const result = await ui.run({ action: 'preview_unlink', source_node_id: sourceId, link_id: 'link-1' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.link_id, 'link-1');
  assert.equal(result.output.removed, false);
  assert.equal(ui.steps.length, 2);
  assert.ok(ui.steps[0].endsWith(';ModelForm;btnRemoveSelected'));
  assert.equal(ui.steps[1], 'msgbox;tlb;no');
});

test('checks the script row-wise toggle and transaction policy without executing the script', async () => {
  const ui = fixture({ kind: 'script' });
  const result = await ui.run({ kind: 'script', action: 'inspect', run_for_each_row: false });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.script, { run_for_each_row: false, script_controls_transactions: true });
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$|;btnExecute$/.test(tid)));
});

test('attempts import activation only for a matching synthetic MSSQL binding and observes the failure', async () => {
  const ui = fixture({ linked: true, activationFails: true });
  const result = await ui.run({ action: 'activate_import', source_node_id: sourceId, expected_address: address });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.initial_connection.address_matches, true);
  assert.equal(result.output.connection.state, 'error');
  assert.equal(result.output.connection.connect_enabled, true);
  assert.equal(ui.steps.filter(tid => tid.endsWith(';btnConnect')).length, 1);
});

test('checks manual export mode and batch settings without invoking an export or creating a table', async () => {
  const ui = fixture({ kind: 'export' });
  const result = await ui.run({ kind: 'export', action: 'inspect', export_mode: 2 });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.export, { mode: 2, max_param_sets: 1000, commit_count: 0, create_table_enabled: false });
  assert.ok(ui.steps.every(tid => !/;btnCreateTable$|;btnDone$|;btnExecute$/.test(tid)));
});

test('selects an export variable and verifies all manual export modes are disabled and cleared', async () => {
  const ui = fixture({ kind: 'export' });
  const result = await ui.run({ kind: 'export', action: 'inspect', export_variable: 'mode2' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.export.mode, null);
  assert.equal(result.output.export.variable_matches, true);
  assert.equal(result.output.export.create_table_enabled, false);
  assert.equal(ui.steps.filter(tid => tid.endsWith(';SwitchButton')).length, 1);
});

for (const restoredMode of [2, 0]) {
  test('inspects manual export code 0 from variable mode with restored code ' + restoredMode, async () => {
    const ui = fixture({ kind: 'export', exportFromVariable: true, exportMode: restoredMode });
    const args = { kind: 'export', action: 'inspect' };
    const result = await ui.run({ ...args, export_mode: 0 });

    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.export.mode, 0);
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.effect_possible, false);
    assert.deepEqual(ui.steps.filter(tid => /;SwitchButton$|;radiofield;DisplayEl$|;btnClose$|^msgbox;tlb;yes$/.test(tid))
      .map(tid => tid.split(';').at(-1)),
    restoredMode === 0 ? ['SwitchButton', 'btnClose', 'yes'] : ['SwitchButton', 'DisplayEl', 'btnClose', 'yes']);

    const reopened = await ui.run({ ...args, export_variable: 'mode2' });
    assert.equal(reopened.status, 'SUCCEEDED', JSON.stringify(reopened));
    assert.equal(reopened.output.export.mode, null);
    assert.equal(reopened.output.export.variable_matches, true);
    assert.equal(ui.steps.filter(tid => tid.endsWith(';SwitchButton')).length, 1);
    assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnCreateTable$|;btnDone$|;btnExecute$|;btnSave(?:As)?$/.test(tid)));
  });
}

test('switches the import mode in the draft and discards it without running SQL', async () => {
  const ui = fixture();
  const result = await ui.run({ action: 'inspect', import_mode: 'sql' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.import.mode, 'sql');
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$|;btnPreview$/.test(tid)));
});

test('opens the import filter with an explicit table on the disconnected wizard without connecting', async () => {
  const ui = fixture({ path: 'Нет подключения' });
  const result = await ui.run({ action: 'inspect', import_table_name: 'ProbeTable' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.import_filter, { visible_rows: 0, connect_enabled: true });
  assert.equal(result.output.connection.state, 'none');
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$/.test(tid)));
});

test('reads back the ignore-errors draft setting without activating the import', async () => {
  const ui = fixture();
  const result = await ui.run({ action: 'inspect', ignore_errors: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.ignore_errors, true);
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$|;mniActivateNode$/.test(tid)));
});

test('removes only the specified Connection edge after an explicit unlink request', async () => {
  const ui = fixture({ linked: true });
  const result = await ui.run({ action: 'unlink', source_node_id: sourceId, link_id: 'link-1' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.removed, true);
  assert.equal(ui.steps.at(-1), 'msgbox;tlb;yes');
});

test('refuses an occupied Connection input or a mismatched activation address without mutating', async () => {
  const ui = fixture({ linked: true, activationFails: true });
  const occupied = await ui.run({ action: 'link', source_node_id: sourceId });
  assert.equal(occupied.status, 'NOT_APPLIED');
  const mismatch = await ui.run({
    action: 'activate_import', source_node_id: sourceId, expected_address: 'another.invalid:1433:demo',
  });
  assert.equal(mismatch.status, 'NOT_APPLIED', JSON.stringify(mismatch));
  assert.ok(ui.steps.every(tid => !/;btnConnect$|;btnDone$/.test(tid)));
});
