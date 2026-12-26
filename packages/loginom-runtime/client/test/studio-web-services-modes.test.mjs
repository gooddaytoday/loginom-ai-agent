import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { USER_PREVIEW_WIRE_BUDGET } from '../lib/user-preview-budget.mjs';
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
  const loadingMasks = new Map();
  const modelForm = addElement(document.body, 'div', { tid: 'MF;TF-1;ModelForm' });
  modelForm.rect = { x: 200, y: 120, width: 640, height: 480 };
  const graphRoot = addElement(modelForm, 'div', { tid: 'MF;TF-1;ModelForm;cmpDiagram' });
  graphRoot.rect = { ...modelForm.rect };
  graphRoot.scrollLeft = graphRoot.scrollTop = 0;
  if (options?.canvasLoadingPolls) {
    modelForm.setAttribute('class', 'bg-mask-message');
    loadingMasks.set(modelForm, options.canvasLoadingPolls);
    const elementFromPoint = document.elementFromPoint.bind(document);
    document.elementFromPoint = (x, y) => modelForm.matches('.bg-mask-message') ? modelForm : elementFromPoint(x, y);
  }
  const cell = {};
  const node = { data: {}, FGuid: 'model-1', FCell: cell, FIconCls: 'bg-vendor-icon-modelvariables', FPorts: [] };
  const body = addElement(graphRoot, 'div', { tid: 'MF;TF-1;Graph;Переменные_сценария' });
  body.rect = { x: 400, y: 260, width: 80, height: 40 };
  const shapes = new Map([[cell, body]]);
  const overlays = [];
  let selection = [cell];
  if (options?.nodeControls) {
    const controls = addElement(graphRoot, 'div', { tid: body.getAttribute('data-tid') + ';NodesControls' });
    controls.rect = options.nodeControls === 'full'
      ? { ...body.rect, width: 40 }
      : { x: 430, y: 270, width: 20, height: 20 };
    shapes.set({ parent: cell }, controls);
    if (options.nodeControls === 'full') {
      const vertex = addElement(graphRoot, 'div', { tid: body.getAttribute('data-tid') + ';Vertex' });
      vertex.rect = { ...controls.rect, x: 440 };
      shapes.set({ parent: cell }, vertex);
      overlays.push(controls, vertex);
    }
  }
  const graph = {
    container: graphRoot,
    view: { getState: vertex => ({ shape: { node: shapes.get(vertex) } }) },
    getSelectionCells: () => selection,
    setSelectionCells(cells) {
      selection = [...cells];
      for (const overlay of overlays) overlay.style.display = cells.length ? '' : 'none';
    },
    clearSelection() {
      events.push('clear_selection');
      graph.setSelectionCells([]);
    },
    getCellAt: (x, y) => [...shapes].findLast(([, el]) => {
      const box = el.rect;
      return el.checkVisibility() && x + graphRoot.rect.x >= box.x && x + graphRoot.rect.x < box.x + box.width &&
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
    let remainingPolls = options?.batchLoadingPolls ?? 0;
    let ready;
    field(form, batchForm + ';chbRunBatchMode', () => {
      ready = remainingPolls-- <= 0;
      return ready && draft.run_batch_mode;
    }, value => { draft.run_batch_mode = value; });
    field(form, batchForm + ';chbTeachBatchMode', () => ready && draft.teach_batch_mode,
      value => { draft.teach_batch_mode = value; });
    for (const [mode, tid] of Object.entries(ownModes)) {
      field(form, batchForm + ';' + tid, () => ready && draft.own_mode === mode, () => { draft.own_mode = mode; });
    }
    button(form, batchForm + ';btnApply', () => {
      events.push('apply_batch');
      batch = draft;
      form.remove();
      options?.afterBatchApply?.();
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
    const previewForm = addElement(window, 'div', { tid: previewTid + ';PreviewForm' });
    previewForm.rect = { x: 250, y: 120, width: 640, height: 400 };
    if (portName === 'session' && options?.sessionLoadingPolls) {
      previewForm.setAttribute('class', 'bg-preview-form bg-mask-message');
      loadingMasks.set(previewForm, options.sessionLoadingPolls);
    }
    const rowData = [
      { Index: portName === 'common' ? 11 : 2, Name: 'RequestId', ValueVariant: requestId },
      ...pathRows,
    ];
    const records = rowData.map(row => ({ data: { DataType: 5, Description: '', DisplayName: row.Name, ...row } }));
    const store = ui.makeStore(records);
    const form = addElement(previewForm, 'div', {
      tid: previewTid + ';PreviewForm;VariablesForm',
      ext: { Controller: { FModelNode: node.data, FVariablesStore: store } },
    });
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
      const waitForPoll = (callback, ms) => setTimeout(() => {
        for (const [mask, polls] of loadingMasks) {
          if (polls > 1) {
            loadingMasks.set(mask, polls - 1);
          } else {
            mask.setAttribute('class', '');
            loadingMasks.delete(mask);
          }
        }
        callback();
      }, ms);
      return structuredClone(await runInNewContext(code, { ...ui.globals, setTimeout: waitForPoll }));
    },
    mouse: {
      async move(x, y) {
        assert.equal(document.elementFromPoint(x, y), graphRoot);
        assert.equal(graph.getCellAt(x - graphRoot.rect.x, y - graphRoot.rect.y), undefined);
        events.push('move_to_empty_canvas');
      },
      async click(x, y, { button: mouseButton }) {
        assert.equal(mouseButton, 'right');
        const target = document.elementFromPoint(x, y);
        if (target?.getAttribute('data-tid') === body.getAttribute('data-tid')) {
          const hitCell = graph.getCellAt(x - graphRoot.rect.x, y - graphRoot.rect.y);
          if (graph.getSelectionCells().length < 2) graph.setSelectionCells([hitCell]);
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
    }), { page });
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

test('waits for loaded batch modes on read, before editing and after reopening', async () => {
  const ui = setup({ batchLoadingPolls: 2 });
  const input = { node_id: 'model-1' };
  const read = await ui.run('batch_modes_read', input);
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.equal(read.output.run_batch_mode, true);
  assert.equal(read.output.teach_batch_mode, true);
  assert.equal(read.output.own_mode, 'command_line');

  const set = await ui.run('batch_modes_set', { ...input, run_batch_mode: false, own_mode: 'always_teach' });
  assert.equal(set.status, 'SUCCEEDED', JSON.stringify(set.error));
  assert.equal(set.output.run_batch_mode, false);
  assert.equal(set.output.teach_batch_mode, true);
  assert.equal(set.output.own_mode, 'always_teach');
  assert.equal(set.output.verified_reopen, true);
  assert.deepEqual(ui.events, ['open_batch', 'cancel_batch', 'open_batch', 'apply_batch', 'open_batch', 'cancel_batch']);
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

test('reads RequestId without TextEncoder and enforces the UTF-8 preview budget', async () => {
  const ui = setup();
  const input = { port: 'session' };
  ui.ports[1].requestId = 'éЖ😀';
  const receipt = await ui.run('read_request_id', input);
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  assert.equal(receipt.output.previews[0].request_id, 'éЖ😀');

  // The result includes RequestId twice, with four UTF-8 bytes per emoji.
  ui.ports[1].requestId = '😀'.repeat(Math.ceil(USER_PREVIEW_WIRE_BUDGET / 8));
  const oversized = await ui.run('read_request_id', input);
  assert.equal(oversized.status, 'NOT_APPLIED');
  assert.equal(oversized.error.code, 'VARIABLES_PREVIEW_BUDGET');
  assert.equal(oversized.cleanup_complete, true);
  assert.deepEqual(ui.events, ['open_session', 'close_session', 'open_session', 'close_session']);
});

for (const [port, row_count] of [['common', 3], ['session', 1]]) {
  test(`journals the ${port} RequestId receipt and releases the next Dock operation`, async () => {
    const ui = setup({ readOnly: true });
    const records = [];
    const runtime = createActionRuntime({
      pinned: { actions: new Map(), selectors: new Map() },
      studioWorkspace: ui.workspaceContext.studioWorkspace,
      execute: code => runInNewContext(`(${code})(page)`, { page: ui.page }),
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

test('waits for the session preview loading mask on session and both', async () => {
  for (const [port, events] of [
    ['session', ['open_session', 'close_session']],
    ['both', ['open_common', 'close_common', 'open_session', 'close_session']],
  ]) {
    const ui = setup({ sessionLoadingPolls: 2 });
    const receipt = await ui.run('read_request_id', { port });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(ui.model.FPreviewManager.FPreviewVisible, false);
    assert.deepEqual(ui.events, events);
  }
});

test('closes the owned preview when reading times out under its loading mask', async () => {
  const ui = setup({ sessionLoadingPolls: Infinity });
  const receipt = await ui.run('read_request_id', { port: 'session' });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt.error));
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(ui.model.FPreviewManager.FPreviewVisible, false);
  assert.deepEqual(ui.events, ['open_session', 'close_session']);
});

test('waits for the read-only ModelForm mask before opening the menu of an active port', async () => {
  const ui = setup({ readOnly: true, canvasLoadingPolls: 2 });
  const receipt = await ui.run('read_request_id', { port: 'common' });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  assert.deepEqual(ui.events, ['open_common', 'close_common']);
});

test('opens the context menu on the node body when NodesControls covers the center', async () => {
  const ui = setup({ nodeControls: true });
  const receipt = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  assert.deepEqual(ui.events, ['open_batch', 'cancel_batch']);
});

test('opens the owned batch menu when moving away leaves all 25 body points covered', async () => {
  const ui = setup({ nodeControls: 'full' });
  const receipt = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  assert.deepEqual(ui.events, ['move_to_empty_canvas', 'clear_selection', 'open_batch', 'cancel_batch']);
  assert.deepEqual(ui.graph.getSelectionCells(), [ui.node.FCell]);
});

for (const kind of ['foreign', 'multiple']) {
  test(`rejects ${kind} selection before interacting with an exposed batch node body`, async t => {
    const ui = setup();
    const other = { id: 'other' };
    const selected = kind === 'foreign' ? [other] : [ui.node.FCell, other];
    ui.graph.setSelectionCells(selected);
    const rightClick = t.mock.method(ui.page.mouse, 'click');

    const receipt = await ui.run('batch_modes_read', { node_id: 'model-1' });
    assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt.error));
    assert.equal(receipt.error.code, 'WEB_SERVICES_TARGET_UNAVAILABLE');
    assert.equal(receipt.effect_possible, false);
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(rightClick.mock.callCount(), 0);
    assert.equal(ui.model.FNodeContextMenu, undefined);
    assert.deepEqual(ui.events, []);
    assert.deepEqual(ui.graph.getSelectionCells(), selected);
  });

  test(`keeps ${kind} selection when all batch node body points are covered`, async () => {
    const ui = setup({ nodeControls: 'full' });
    const other = {};
    const selected = kind === 'foreign' ? [other] : [ui.node.FCell, other];
    ui.graph.setSelectionCells(selected);
    const receipt = await ui.run('batch_modes_read', { node_id: 'model-1' });
    assert.equal(receipt.status, 'NOT_APPLIED');
    assert.equal(receipt.error.code, 'WEB_SERVICES_TARGET_UNAVAILABLE');
    assert.deepEqual(ui.events, []);
    assert.deepEqual(ui.graph.getSelectionCells(), selected);
  });
}

test('restores the original label selection when the batch menu gesture fails', async () => {
  const ui = setup({ nodeControls: 'full' });
  const labelCell = {};
  ui.node.FLabel = { FCell: labelCell };
  ui.graph.setSelectionCells([labelCell]);
  ui.page.mouse.click = async () => { throw Error('Right click failed'); };
  const receipt = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(receipt.status, 'NOT_APPLIED');
  assert.equal(receipt.error.code, 'WEB_SERVICES_TARGET_UNAVAILABLE');
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(ui.events, ['move_to_empty_canvas', 'clear_selection']);
  assert.deepEqual(ui.graph.getSelectionCells(), [labelCell]);
});

for (const change of ['shape', 'node and cell']) {
  test(`verifies all three batch values after Apply replaces the ${change}`, async () => {
    const ui = setup({
      nodeControls: change === 'shape' ? 'full' : undefined,
      afterBatchApply() {
        const oldCell = ui.node.FCell;
        const oldShape = ui.shapes.get(oldCell);
        const tid = oldShape.getAttribute('data-tid');
        const newShape = ui.addElement(ui.graphRoot, 'div', { tid });
        newShape.rect = { ...oldShape.rect };
        const cell = change === 'shape' ? oldCell : {};
        oldShape.remove();
        if (cell !== oldCell) {
          ui.shapes.delete(oldCell);
          ui.model.FDiagram.FNodes.FCollection = [{ ...ui.node, FCell: cell }];
        }
        ui.shapes.set(cell, newShape);
        for (const overlay of ui.graphRoot.querySelectorAll(`[data-tid="${tid};NodesControls"],[data-tid="${tid};Vertex"]`)) {
          ui.graphRoot.appendChild(overlay);
        }
        ui.graph.setSelectionCells([cell]);
      },
    });
    const desired = { run_batch_mode: false, teach_batch_mode: false, own_mode: 'always_run' };
    const receipt = await ui.run('batch_modes_set', { node_id: 'model-1', ...desired });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
    for (const [field, value] of Object.entries(desired)) assert.equal(receipt.output[field], value);
    assert.equal(receipt.output.verified_reopen, true);
    const uncover = change === 'shape' ? ['move_to_empty_canvas', 'clear_selection'] : [];
    assert.deepEqual(ui.events, [...uncover, 'open_batch', 'apply_batch', ...uncover, 'open_batch', 'cancel_batch']);
  });
}

for (const change of ['missing', 'duplicate']) {
  test(`reports uncertainty without reapplying when the Applied node is ${change}`, async () => {
    const ui = setup({ afterBatchApply() {
      ui.model.FDiagram.FNodes.FCollection = change === 'missing' ? [] : [ui.node, { ...ui.node }];
    } });
    const receipt = await ui.run('batch_modes_set', { node_id: 'model-1', run_batch_mode: false });
    assert.equal(receipt.status, 'AMBIGUOUS');
    assert.equal(receipt.error.code, 'WEB_SERVICES_NODE_UNAVAILABLE');
    assert.equal(receipt.effect_possible, true);
    assert.deepEqual(ui.events, ['open_batch', 'apply_batch']);
  });
}

test('refuses a masked canvas before opening a node context menu', async () => {
  const ui = setup();
  const mask = ui.addElement(ui.document.body, 'div', { className: 'x-mask' });
  const result = await ui.run('batch_modes_read', { node_id: 'model-1' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WEB_SERVICES_FORM_BLOCKED');
  assert.equal(mask.isConnected, true);
  assert.deepEqual(ui.events, []);
});
