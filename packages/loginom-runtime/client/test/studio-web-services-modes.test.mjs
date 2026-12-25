import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const opName = 'dock_web_services_modes';
const batchForm = 'ConfigureBatchProcModesForm';
const ownModes = {
  command_line: 'rbDefinesByCommandLine',
  always_run: 'rbAlwaysRun',
  always_teach: 'rbAlwaysTeach',
};

function setup(options) {
  const ui = createStudioFixture(options);
  const { addElement, document, components, controller, prepReceipt } = ui;
  const model = controller.FController;
  const graphRoot = addElement(document.body, 'div', { tid: 'MF;TF-1;ModelForm;cmpDiagram' });
  graphRoot.rect = { x: 200, y: 120, width: 640, height: 480 };
  const cell = {};
  const node = { data: {}, FGuid: 'model-1', FCell: cell, FIconCls: 'bg-vendor-icon-modelvariables', FPorts: [] };
  const body = addElement(graphRoot, 'div', { tid: 'MF;TF-1;Graph;Переменные_сценария' });
  body.rect = { x: 400, y: 260, width: 80, height: 40 };
  const shapes = new Map([[cell, body]]);
  const graph = {
    container: graphRoot,
    view: { getState: vertex => ({ shape: { node: shapes.get(vertex) } }) },
    getSelectionCells: () => [cell],
    getCellAt: (x, y) => [...shapes].find(([, el]) => {
      const box = el.rect;
      return x + graphRoot.rect.x >= box.x && x + graphRoot.rect.x < box.x + box.width &&
        y + graphRoot.rect.y >= box.y && y + graphRoot.rect.y < box.y + box.height;
    })?.[0],
  };
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: [node] } };

  let batch = { run_batch_mode: true, teach_batch_mode: true, own_mode: 'command_line' };
  const events = [];
  const modal = tid => addElement(document.body, 'div', { tid, className: 'x-window', ext: {} });
  const button = (root, tid, click, ext = {}) => {
    const count = root.children.filter(el => el.tagName === 'BUTTON').length;
    const el = addElement(root, 'button', { tid, ext });
    el.rect = { x: 25 + count * 100, y: 58, width: 96, height: 24 };
    el.click = click;
    return el;
  };
  const field = (root, tid, getValue, setValue) => {
    addElement(root, 'div', { tid, ext: { getValue, setValue } });
  };
  const openBatch = () => {
    events.push('open_batch');
    const form = modal(batchForm);
    const draft = { ...batch };
    field(form, batchForm + ';chbRunBatchMode', () => draft.run_batch_mode, value => { draft.run_batch_mode = value; });
    field(form, batchForm + ';chbTeachBatchMode', () => draft.teach_batch_mode, value => { draft.teach_batch_mode = value; });
    for (const [mode, tid] of Object.entries(ownModes)) {
      field(form, batchForm + ';' + tid, () => draft.own_mode === mode, () => { draft.own_mode = mode; });
    }
    button(form, batchForm + ';btnApply', () => {
      events.push('apply_batch');
      batch = draft;
      form.remove();
    });
    button(form, batchForm + ';btnCancel', () => {
      events.push('cancel_batch');
      form.remove();
    });
  };
  const packageForm = 'PackageForm';
  let deactivation = 0;
  const openPackage = () => {
    events.push('open_package');
    const form = modal(packageForm);
    let draft = deactivation;
    field(form, packageForm + ';cbxDeactivateUpstreamOnCompletion',
      () => draft, value => { draft = value; });
    button(form, packageForm + ';btnApply', () => {
      events.push('apply_package');
      deactivation = draft;
      form.remove();
    });
    button(form, packageForm + ';btnCancel', () => {
      events.push('cancel_package');
      form.remove();
    });
  };
  const packageList = {};
  ui.pkg.ParentNode = packageList;
  const packageRow = { data: { PackageNode: ui.pkg } };
  const records = new Map([[packageList, { data: { node: packageList } }], [ui.workflow, controller.Node]]);
  let picked;
  let listRoot;
  controller.FMapStore = { GetNodeByRef: target => records.get(target) };
  controller.DoShowNode = record => {
    listRoot?.remove();
    controller.Node = record;
    controller.FController = model;
    if (record.data.node !== packageList) return;
    listRoot = addElement(document.body, 'div', { tid: 'MF;TF-1;PackagesListForm' });
    controller.FController = {
      FView: { el: { dom: listRoot } },
      Items: { grdPackagesList: {
        getStore: () => ({ getRange: () => [packageRow] }),
        getSelectionModel: () => ({
          select: row => { picked = row; },
          getSelection: () => [picked],
        }),
      } },
    };
    button(listRoot, 'MF;TF-1;PackagesListForm;btnEdit', () => {
      assert.equal(picked, packageRow);
      openPackage();
    });
  };
  const contextMenu = (id, onClick, disabled = false) => {
    const menu = addElement(document.body, 'div', { tid: 'mn', className: 'x-menu', ext: {} });
    const cmp = components.get(menu.id);
    cmp.hide = () => menu.remove();
    button(menu, 'mn;' + id, () => {
      cmp.hide();
      onClick();
    }, { disabled });
    return cmp;
  };
  const previewTid = 'MF;TF-1;ModelForm;PreviewWindow';
  const ports = new Map();
  for (const [index, portName, requestId, pathRows] of [
    [0, 'common', null, [
      { Index: 20, Name: 'PackageFileName', ValueVariant: '' },
      { Index: 21, Name: 'PackageFilePath', ValueVariant: '' },
    ]],
    [2, 'session', '', []],
  ]) {
    const portCell = { parent: cell };
    const port = { parent: node, FCell: portCell, FType: 1, FSubType: 3, FStatus: 1 };
    const marker = addElement(graphRoot, 'div', { tid: body.getAttribute('data-tid') + ';Output_Var-' + index });
    marker.rect = { x: 490, y: 260 + index * 10, width: 10, height: 10 };
    shapes.set(portCell, marker);
    ports.set(marker, { port, portName, requestId, pathRows });
  }
  node.FPorts.push({ FCollection: [...ports.values()].map(({ port }) => port) });
  const openPreview = ({ port, portName, requestId, pathRows }) => {
    events.push('open_' + portName);
    const window = modal(previewTid);
    const rowData = [
      { Index: portName === 'common' ? 11 : 2, Name: 'RequestId', ValueVariant: requestId },
      ...pathRows,
    ];
    const records = rowData.map(row => ({ data: { DataType: 5, Description: '', DisplayName: row.Name, ...row } }));
    const store = ui.makeStore(records);
    addElement(window, 'div', {
      tid: previewTid + ';PreviewForm;VariablesForm',
      ext: { Controller: { FModelNode: node.data, FVariablesStore: store } },
    });
    const form = window.children[0];
    addElement(form, 'div', {
      tid: previewTid + ';PreviewForm;VariablesForm;grdValuePreview',
      ext: { getStore: () => store },
    });
    model.FPreviewManager = {
      FPreviewVisible: true,
      FPreviewWindow: { FView: { el: { dom: window } } },
      FPreviewForm: { FCurrentPreviewNode: node, FCurrentPreviewPort: port },
    };
    button(window, previewTid + ';p.h;close', () => {
      events.push('close_' + portName);
      model.FPreviewManager.FPreviewVisible = false;
      window.remove();
    });
  };
  const page = {
    ...ui.page,
    async evaluate(code) {
      return structuredClone(await runInNewContext(code, { ...ui.globals, setTimeout }));
    },
    mouse: {
      async click(x, y, { button: mouseButton }) {
        assert.equal(mouseButton, 'right');
        const target = document.elementFromPoint(x, y);
        if (target === body) {
          model.FNodeContextMenu = contextMenu('mniNodeBatchMode', openBatch);
          return;
        }
        const entry = ports.get(target);
        assert.ok(entry);
        model.FCurrentPortMenu = entry.port;
        model.FPortContextMenu = contextMenu('mniShowDataPreview', () => openPreview(entry), entry.disabled);
      },
    },
  };
  let operation = 0;
  async function run(action, input = {}) {
    const op = findStudioOp(opName);
    assert.ok(op, 'The tool must be registered with Dock');
    const operationId = 'modes-' + ++operation;
    const request = { operation_id: operationId, document_id: 'doc-1', workflow_id: 'wf-1', action, ...input };
    validateActionParameters(op.tool.inputSchema, request);
    const task = op.prepare(request, ui.workspaceContext);
    const receipt = await runInNewContext(op.browserCode({
      ...task.browserTask, operationId, deadline: Date.now() + 2_000,
    }), { page, TextEncoder });
    if (receipt.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, receipt.output);
    assert.equal(receipt.output.package_saved, false);
    op.validateReceipt(task, receipt);
    return receipt;
  }
  return { ...ui, model, graph, graphRoot, shapes, prepReceipt, node, events, page, run, ports: [...ports.values()] };
}

test('reads the two batch flags and the original own mode through Dock', async () => {
  const ui = setup();
  const result = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.run_batch_mode, true);
  assert.equal(result.output.teach_batch_mode, true);
  assert.equal(result.output.own_mode, 'command_line');
  assert.deepEqual(ui.events, ['open_batch', 'cancel_batch']);
});

test('sets each batch flag independently, reads all own modes and verifies cancel', async () => {
  const ui = setup();
  const set = async (input, expected) => {
    const result = await ui.run('batch_modes_set', { node_id: 'model-1', ...input });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual([result.output.run_batch_mode, result.output.teach_batch_mode,
      result.output.own_mode, result.output.applied, result.output.verified_reopen], expected);
    return result.output;
  };
  await set({ run_batch_mode: false, own_mode: 'always_teach' }, [false, true, 'always_teach', true, true]);
  await set({ teach_batch_mode: false, own_mode: 'always_run' }, [false, false, 'always_run', true, true]);
  const canceled = await set({ run_batch_mode: true, own_mode: 'command_line', apply: false },
    [false, false, 'always_run', false, true]);
  assert.deepEqual(canceled.previous, { run_batch_mode: false, teach_batch_mode: false, own_mode: 'always_run' });
  await set({ own_mode: 'command_line', verify_reopen: false }, [false, false, 'command_line', true, false]);
  assert.equal(ui.events.filter(event => event === 'open_batch').length, 7);
  assert.equal(ui.events.filter(event => event === 'apply_batch').length, 3);
});

test('reads deactivation codes 0, 2 and 1, and verifies that canceling 0 keeps 1', async () => {
  const ui = setup();
  const read = await ui.run('deactivation_read');
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.equal(read.output.code, 0);
  assert.equal(read.output.mode, 'server_default');
  for (const [mode, apply, previous, code, observed] of [
    ['disabled', true, 0, 2, 'disabled'],
    ['enabled', true, 2, 1, 'enabled'],
    ['server_default', false, 1, 1, 'enabled'],
  ]) {
    const result = await ui.run('deactivation_set', { mode, apply });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual([result.output.previous_code, result.output.code, result.output.mode, result.output.applied],
      [previous, code, observed, apply]);
    assert.equal(ui.controller.Node.data.node, ui.workflow);
  }
  assert.equal(ui.events.filter(event => event === 'open_package').length, 7);
  assert.equal(ui.events.filter(event => event === 'apply_package').length, 2);
});

test('reads RequestId on both named outputs of the prepared read-only workflow', async () => {
  const ui = setup({ readOnly: true });
  const receipt = await ui.run('read_request_id', { port: 'both' });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  const [common, session] = receipt.output.previews;
  assert.equal(common.port, 'common');
  assert.equal(common.request_id, null);
  assert.equal(common.package_file_name, '');
  assert.equal(common.package_file_path, '');
  assert.deepEqual(common.rows[0], {
    Index: 11, Name: 'RequestId', DisplayName: 'RequestId', DataType: 5, ValueVariant: null, Description: '',
  });
  assert.equal(session.port, 'session');
  assert.equal(session.request_id, '');
  assert.equal(session.rows[0].Index, 2);
  assert.equal(Object.hasOwn(session, 'package_file_name'), false);
  assert.deepEqual(ui.events, ['open_common', 'close_common', 'open_session', 'close_session']);
});

for (const [port, row_count] of [['common', 3], ['session', 1]]) {
  test(`journals the ${port} RequestId receipt and releases the next Dock operation`, async () => {
    const ui = setup({ readOnly: true });
    const records = [];
    const runtime = createActionRuntime({
      pinned: { actions: new Map(), selectors: new Map() },
      studioWorkspace: ui.workspaceContext.studioWorkspace,
      execute: code => runInNewContext(`(${code})(page)`, { page: ui.page, TextEncoder }),
      onRecord: record => { records.push(record); },
    });
    const op = findStudioOp(opName);
    const target = { document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'model-1' };
    const receipt = await runtime.runStudioOp(op, {
      ...target, operation_id: 'request-id', action: 'read_request_id', port,
    });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
    assert.equal(receipt.output.previews[0].rows.length, row_count);
    const completed = records.find(record => record.phase === 'studio_op_completed');
    assert.deepEqual(completed?.outcome, {
      ...receipt, output: { ...receipt.output, previews: [{ port, row_count }] },
    });

    const next = await runtime.runStudioOp(op, {
      ...target, operation_id: 'next-operation', action: 'batch_modes_read',
    });
    assert.equal(next.status, 'SUCCEEDED', JSON.stringify(next.error));
  });
}

test('refuses inactive ports and unavailable preview commands without activating a node', async () => {
  const ui = setup();
  ui.ports[0].port.FStatus = 0;
  ui.ports[1].disabled = true;
  for (const [port, code] of [['common', 'VARIABLES_PORT_NOT_ACTIVE'], ['session', 'PREVIEW_UNAVAILABLE']]) {
    const receipt = await ui.run('read_request_id', { port, node_id: 'model-1' });
    assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt.error));
    assert.equal(receipt.error.code, code);
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(receipt.effect_possible, false);
  }
  assert.deepEqual(ui.events, []);
  assert.equal(ui.document.querySelectorAll('.x-menu').length, 0);
});

test('rejects both mutation actions before touching a read-only package', async () => {
  const ui = setup({ readOnly: true });
  await assert.rejects(ui.run('batch_modes_set', { node_id: 'model-1', run_batch_mode: false }), /writable/);
  await assert.rejects(ui.run('deactivation_set', { mode: 'enabled' }), /writable/);
  assert.deepEqual(ui.events, []);
});

test('closes the owned preview when a variable row cannot be read', async () => {
  const ui = setup();
  ui.ports[0].requestId = undefined;
  const receipt = await ui.run('read_request_id', { port: 'common' });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt.error));
  assert.equal(receipt.error.code, 'VARIABLES_PREVIEW_ROW_UNAVAILABLE');
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(ui.events, ['open_common', 'close_common']);
});

test('refuses a masked canvas before opening a node context menu', async () => {
  const ui = setup();
  const mask = ui.addElement(ui.document.body, 'div', { className: 'x-mask' });
  const result = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WEB_SERVICES_FORM_BLOCKED');
  assert.equal(mask.isConnected, true);
  assert.deepEqual(ui.events, []);
});
