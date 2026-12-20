import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

function fixture(options) {
  const ui = createStudioFixture(options);
  ui.page.evaluate = async expression => structuredClone(await runInNewContext(expression, ui.globals));
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const root = ui.addElement(ui.document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const states = new Map();
  const nodes = [];
  const links = [];
  const graph = { container: root, view: { getState: cell => states.get(cell) } };
  ui.controller.FController.FDiagram = {
    FmxGraph: graph, FNodes: { FCollection: nodes }, FLinks: { FCollection: links },
  };
  function addPort(nodeId, id, suffix, type, subtype, count) {
    let node = nodes.find(n => n.FGuid === nodeId);
    if (!node) {
      node = { FGuid: nodeId, FCell: {}, FPorts: [{ FCollection: [] }] };
      nodes.push(node);
    }
    const FCell = { parent: node.FCell, edges: [] };
    const port = { FGuid: id, FCell, FType: type, FSubType: subtype, parent: node };
    node.FPorts[0].FCollection.push(port);
    const tid = prefix + ';Graph;' + nodeId + ';' + suffix;
    states.set(FCell, { shape: { node: ui.addElement(root, 'circle', { tid }) } });
    if (count !== undefined) {
      port.Label = { FCell: {} };
      states.set(port.Label.FCell, { text: { node: ui.addElement(root, 'text', {
        tid: tid + ';PortLabel;Label', text: String(count),
      }) } });
    }
    return port;
  }
  function link(id, source, target) {
    const FCell = { source: source.FCell, target: target.FCell };
    links.push({ FGuid: id, FSourcePort: source, FTargetPort: target, FCell });
    source.FCell.edges.push(FCell);
    target.FCell.edges.push(FCell);
  }
  const runtime = createActionRuntime({
    ...ui.workspaceContext,
    pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code)(ui.page),
  });
  const run = (tool, fields = {}) => {
    const op = findStudioOp(tool);
    assert.ok(op, 'operation must be registered in Dock');
    return runtime.runStudioOp(op, {
      operation_id: 'ports-1', document_id: 'doc-1', workflow_id: 'wf-1', ...fields,
    });
  };
  return { ...ui, addPort, link, run };
}

test('SCNC-73,76,91,92 reads current sockets, both fan-out edges and zero distinctly from an absent count', async () => {
  const ui = fixture({ readOnly: true });
  const output = ui.addPort('source', 'out', 'Output_Data-0', 1, 1, 0);
  ui.addPort('source', 'tree', 'Output_Tree-0', 1, 2);
  ui.link('edge-a', output, ui.addPort('first', 'in-a', 'Input_Data-0', 0, 1));
  ui.link('edge-b', output, ui.addPort('second', 'in-b', 'Input_Data-2', 0, 1));
  ui.addPort('second', null, 'Input_Add', 0, 10);
  const result = await ui.run('dock_canvas_ports_read');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.ports.find(p => p.port_id === 'out').count, 0);
  assert.equal(result.output.ports.find(p => p.port_id === 'tree').count, null);
  assert.equal(result.output.ports.find(p => p.suffix === 'Input_Add').port_id, null);
  assert.deepEqual(result.output.links.map(link => [link.source_port_id, link.target_port_id]),
    [['out', 'in-a'], ['out', 'in-b']]);
});

test('SCNC-93,116 reports the count preference and the rendered autosync marker as separate observations', async () => {
  const ui = fixture();
  const output = ui.addPort('source', 'out', 'Output_Data-0', 1, 1, 2);
  const graph = ui.controller.FController.FDiagram.FmxGraph;
  const drawing = graph.view.getState(output.FCell).shape.node;
  ui.addElement(drawing, 'image', { attrs: { href: 'images/output_table_active_no_automapping.svg' } });
  ui.globals.bg.UserStorage = { getItem: key => key === 'ShowItemCount' ? 'true' : null };
  const result = await ui.run('dock_canvas_ports_read');
  assert.equal(result.output.count_preference, true);
  assert.equal(result.output.ports[0].autosync_off_marker, true);
});

test('SCNC-89 switches the reference-layer button without changing a data edge', async () => {
  const ui = fixture();
  const output = ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
  ui.link('edge', output, ui.addPort('consumer', 'in', 'Input_Data-0', 0, 1));
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const toolbar = ui.addElement(ui.document.body, 'div', { tid: prefix + ';ModelForm;tlbModel' });
  const button = ui.addElement(toolbar, 'button', { tid: prefix + ';ModelForm;btnShowReferenceNodes',
    ext: { pressed: false } });
  button.rect = { x: 240, y: 120, width: 40, height: 20 };
  const native = ui.components.get(button.id);
  ui.controller.FController.Items = { btnShowReferenceNodes: native };
  let clicks = 0;
  ui.page.mouse = { click: async (x, y) => {
    assert.equal(ui.document.elementFromPoint(x, y), button);
    native.pressed = true;
    clicks++;
  } };
  const result = await ui.run('dock_canvas_ports_service_visibility', { layer: 'references', enabled: true });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.enabled, true);
  assert.equal(clicks, 1);
});

test('SCNC-74,95 inspects the connected table input and returns to the same graph', async () => {
  const ui = mappingFixture();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.label, row.connected_to]),
    [['Item', 'Item', 'Item'], ['Qty', 'Qty', 'Qty'], ['Price', 'Price', 'Price']]);
  assert.deepEqual(ui.gestures, ['open', 'close']);
});

test('SCNC-100 cancels a Qty label edit, then applies Units without changing the other pairs', async () => {
  const ui = mappingFixture();
  const target = { node_id: 'sort', port_id: 'input', mode: 'set_label', field: 'Qty', label: 'Units' };
  const cancel = await ui.run('dock_canvas_ports_columns', { ...target, disposition: 'cancel' });
  assert.equal(cancel.status, 'SUCCEEDED');
  assert.equal(cancel.effect_possible, false);
  assert.equal(cancel.output.columns.target[1].label, 'Qty');
  const apply = await ui.run('dock_canvas_ports_columns', { ...target, disposition: 'apply', operation_id: 'ports-2' });
  assert.equal(apply.status, 'SUCCEEDED');
  assert.deepEqual(apply.output.columns.target.map(row => [row.name, row.label, row.connected_to]),
    [['Item', 'Item', 'Item'], ['Qty', 'Units', 'Qty'], ['Price', 'Price', 'Price']]);
  assert.equal(ui.gestures.filter(action => action === 'done').length, 1);
});

test('SCNC-97 reads identical pairs in both representations and closes the wizard', async () => {
  const ui = mappingFixture();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'check_views' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.columns.target[1].connected_to, 'Qty');
  assert.deepEqual(ui.gestures, ['open', 'table', 'links', 'close']);
});

test('SCNC-115 applies an explicit autosync setting and confirms the same assignments after reopening', async () => {
  const ui = mappingFixture();
  const result = await ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'set_auto_sync', enabled: false, disposition: 'apply',
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.columns.auto_sync, false);
  assert.deepEqual(result.output.columns.target.map(row => row.connected_to), ['Item', 'Qty', 'Price']);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'done', 'open', 'close']);
});

test('SCNC-110 clears only links after matching both definitions and the disabled autosync flag', async () => {
  const ui = mappingFixture({ autosync: false });
  const descriptor = { node_id: 'sort', port_id: 'input' };
  const initial = await ui.run('dock_canvas_ports_columns', { ...descriptor, mode: 'inspect' });
  const rejected = await ui.run('dock_canvas_ports_columns', { ...descriptor, mode: 'clear_links', disposition: 'apply',
    expected: { ...initial.output.columns, auto_sync: true }, operation_id: 'ports-2' });
  assert.equal(rejected.status, 'NOT_APPLIED');
  assert.equal(ui.gestures.includes('clear'), false);
  const applied = await ui.run('dock_canvas_ports_columns', { ...descriptor, mode: 'clear_links', disposition: 'apply',
    expected: initial.output.columns, operation_id: 'ports-3' });
  assert.equal(applied.status, 'SUCCEEDED');
  for (const side of ['source', 'target']) {
    assert.deepEqual(applied.output.columns[side],
      initial.output.columns[side].map(row => ({ ...row, connected_to: null })));
  }
  assert.equal(ui.gestures.filter(action => action === 'clear').length, 1);
});

test('SCNC-112 adds matching unused pairs and leaves a second request unchanged', async () => {
  const ui = mappingFixture({ autosync: false, linked: false });
  const request = { node_id: 'sort', port_id: 'input', mode: 'auto_link', disposition: 'apply' };
  const first = await ui.run('dock_canvas_ports_columns', request);
  const second = await ui.run('dock_canvas_ports_columns', { ...request, operation_id: 'ports-2' });
  assert.equal(first.status, 'SUCCEEDED');
  assert.equal(second.status, 'SUCCEEDED');
  assert.deepEqual(first.output.columns.target.map(row => row.connected_to), ['Item', 'Qty', 'Price']);
  assert.deepEqual(second.output.columns, first.output.columns);
  assert.equal(second.effect_possible, false);
  assert.equal(ui.gestures.filter(action => action === 'autolink').length, 1);
});

test('SCNC-95 an unconnected input exposes its target definitions and no source schema', async () => {
  const ui = mappingFixture({ hasSource: false });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.columns.source, []);
  assert.deepEqual(result.output.columns.target.map(row => row.connected_to), [null, null, null]);
});

test('SCNC-135 opens the selected tree input and reads its root, typed descendant and sync flag', async () => {
  const ui = mappingFixture({ tree: true });
  const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input', mode: 'inspect_tree' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.tree.auto_sync, true);
  assert.deepEqual(result.output.tree.target.map(r => [r.name, r.parent, r.type]), [
    ['root', null, null], ['Qty', 0, 4],
  ]);
  assert.deepEqual(ui.gestures, ['open', 'close']);
});

test('SCNC-102 moves one selected field and preserves linked peers', async () => {
  const ui = mappingFixture();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'move_field', field: 'Price', direction: 'up', disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.connected_to]),
    [['Item', 'Item'], ['Price', 'Price'], ['Qty', 'Qty']]);
});

test('A running or active node is refused before a port wizard can deactivate it', async () => {
  const ui = mappingFixture({ status: 4 });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, []);
});

function mappingFixture({ autosync = true, linked = true, hasSource = true, tree = false, status = 2 } = {}) {
  const ui = fixture();
  const graphModel = ui.controller.FController;
  const port = ui.addPort('sort', 'input', tree ? 'Input_DataTree-0' : 'Input_Data-0', 0, tree ? 2 : 1);
  port.parent.FLocked = false;
  port.parent.data = { Status: status };
  port.data = {};
  const root = graphModel.FDiagram.FmxGraph.container;
  const socket = graphModel.FDiagram.FmxGraph.view.getState(port.FCell).shape.node;
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const wizardTid = prefix + ';WizrdMCF';
  const base = wizardTid + (tree ? ';TuneDataTreeInputPortWizard'
    : hasSource ? ';TuneDataSourceMappingWizard' : ';TuneDataSourceInputPortWizard');
  const gestures = [];
  let wizard;
  let mode = 'links';
  let appliedSync = autosync;
  let appliedPairs = linked;
  let appliedLabels = { Item: 'Item', Qty: 'Qty', Price: 'Price' };
  const fieldIds = Object.keys(appliedLabels);

  const handlers = new Map();
  const addControl = (parent, tid, x, y, handler, ext = {}) => {
    const element = ui.addElement(parent, 'button', { tid, ext });
    element.rect = { x, y, width: 40, height: 20 };
    if (handler) handlers.set(element, handler);
    return element;
  };
  const close = () => {
    wizard.remove();
    ui.controller.FController = graphModel;
    ui.controller.Node.data.node = ui.workflow;
    root.style.display = '';
  };
  const open = () => {
    gestures.push('open');
    root.style.display = 'none';
    wizard = ui.addWizard();
    const form = ui.addElement(wizard, 'div', { tid: base });
    const nativeWizard = { ParentNode: { FModelNodePort: port.data, ParentNode: {
      ParentNode: { FGuid: 'sort', FModelNode: port.parent.data, ParentNode: ui.workflow },
    } } };
    ui.controller.Node.data.node = nativeWizard;
    ui.controller.FController = Object.assign(new (class WizardModelComponentForm {})(), {
      FModelSocket: {}, FView: { el: { dom: wizard } },
    });
    if (tree) {
      for (const side of ['Source', 'Target']) {
        const owner = { childNodes: [] };
        const root = { isModel: true, parentNode: owner, childNodes: [], data: {
          Name: 'root', DisplayName: 'root', IsArray: false, IsContainer: true,
        } };
        owner.childNodes.push(root);
        root.childNodes.push({ isModel: true, parentNode: root, childNodes: [], data: {
          Name: 'Qty', DisplayName: 'Qty', IsArray: false, IsContainer: false, DataType: 4,
        } });
        const store = { isLoading: () => false, isLoaded: () => true, getRoot: () => owner };
        ui.addElement(form, 'div', { tid: base + ';trp' + side + 'Tree;tree', ext: { getStore: () => store } });
      }
      addControl(form, base + ';btnAutoSync', 260, 145, null, { pressed: appliedSync });
      addControl(wizard, wizardTid + ';btnClose', 180, 90, () => { gestures.push('close'); close(); });
      return;
    }
    const makeRows = labels => Object.entries(labels).map(([name, label], index) => ({ isModel: true, data: {
      ID: fieldIds.indexOf(name), Index: index, Name: name, DisplayName: label, DataType: index === 0 ? 5 : 4,
      DataKind: 1, Required: false, UsageType: 0, Broken: false, ReverseBroken: false,
    } }));
    const sources = makeRows({ Item: 'Item', Qty: 'Qty', Price: 'Price' });
    const targets = makeRows(appliedLabels);
    if (hasSource && appliedPairs) sources.forEach(source => {
      const target = targets.find(row => row.data.Name === source.data.Name);
      source.data.ConnectedRecord = target;
      target.data.ConnectedRecord = source;
    });
    let selected;
    for (const [side, rows] of [['Source', sources], ['Target', targets]]) {
      if (side === 'Source' && !hasSource) continue;
      const rowElements = new Map();
      const grid = ui.addElement(form, 'div', { tid: base + ';grd' + side + 'Columns;tbl',
        ext: { getStore: () => ui.makeStore(rows), getNode: row => rowElements.get(row),
          getRecord: el => rows.find(row => rowElements.get(row) === el),
          getSelectionModel: () => ({ getSelection: () => selected ? [selected] : [] }) } });
      if (side === 'Target') rows.forEach((row, i) => rowElements.set(row,
        addControl(grid, base + ';colDisplayName_' + row.data.Name, 380, 40 + i * 30, () => { selected = row; })));

    }
    for (const [name, x] of [['links', 160], ['table', 220]]) {
      addControl(form, base + ';rb' + (name === 'links' ? 'Links' : 'Table'), x, 40,
        () => { gestures.push(name); mode = name; }, { getValue: () => mode === name });
    }
    addControl(form, base + ';btnEditMappingColumn', 330, 120, () => {
      const dialog = ui.addElement(ui.document.body, 'div', { tid: 'EditTuneColumnDefForm', className: 'x-window',
        ext: { Controller: { Records: [selected] } } });
      let value = selected.data.DisplayName;
      const name = ui.addElement(dialog, 'div', { tid: 'EditTuneColumnDefForm;edtName',
        ext: { getValue: () => selected.data.Name } });
      name.rect = { x: 510, y: 120, width: 40, height: 20 };
      const field = ui.addElement(dialog, 'div', { tid: 'EditTuneColumnDefForm;edtDisplayName',
        ext: { getValue: () => value } });
      const input = ui.addElement(field, 'input', { attrs: { id: 'target-label' } });
      input.rect = { x: 530, y: 140, width: 40, height: 20 };
      ui.components.get(field.id).inputEl = { dom: input };
      ui.page.locator = () => ({ fill: async label => { value = label; } });
      addControl(dialog, 'EditTuneColumnDefForm;btnApply', 570, 190, () => {
        selected.data.DisplayName = value;
        gestures.push('edit');
        dialog.remove();
      });
      addControl(dialog, 'EditTuneColumnDefForm;btnCancel', 620, 190, () => dialog.remove());
    });
    const auto = addControl(form, base + ';btnAutoSyncThroughColumns', 260, 145, () => {
      const component = ui.components.get(auto.id);
      component.pressed = !component.pressed;
      gestures.push('autosync');
    }, { pressed: appliedSync });
    addControl(form, base + ';btnClearLinks', 260, 185, () => {
      gestures.push('clear');
      [...sources, ...targets].forEach(row => { row.data.ConnectedRecord = null; });
    });
    addControl(form, base + ';btnAutoLink', 260, 210, () => {
      gestures.push('autolink');
      sources.forEach((source, i) => {
        source.data.ConnectedRecord = targets[i];
        targets[i].data.ConnectedRecord = source;
      });
    });
    for (const [direction, offset, x] of [['Up', -1, 320], ['Down', 1, 370]]) {
      addControl(form, base + ';btnMoveMappingColumn' + direction, x, 215, () => {
        const pos = targets.indexOf(selected);
        targets.splice(pos, 1);
        targets.splice(pos + offset, 0, selected);
      });
    }
    addControl(wizard, wizardTid + ';btnClose', 180, 90, () => { gestures.push('close'); close(); });
    addControl(wizard, wizardTid + ';btnDone', 240, 90, () => {
      gestures.push('done');
      appliedSync = ui.components.get(auto.id).pressed;
      appliedPairs = sources.some(row => row.data.ConnectedRecord);
      appliedLabels = Object.fromEntries(targets.map(r => [r.data.Name, r.data.DisplayName]));
      close();
    });
  };
  handlers.set(socket, open);
  ui.page.mouse = { click: async (x, y) => {
    const handler = handlers.get(ui.document.elementFromPoint(x, y));
    assert.ok(handler, 'click must target an owned control');
    handler();
  } };
  return { ...ui, gestures };
}
