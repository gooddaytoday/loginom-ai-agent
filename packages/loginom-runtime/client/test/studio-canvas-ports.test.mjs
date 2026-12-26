import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { mappingLiveLayout } from './mapping-layout.fixture.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

function fixture(options) {
  const ui = createStudioFixture(options);
  ui.page.evaluate = async expression => structuredClone(await runInNewContext(expression, { ...ui.globals, Date }));
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const root = ui.addElement(ui.document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const states = new Map();
  const nodes = [];
  const links = [];
  const graph = { container: root, view: { getState: cell => states.get(cell), setState: (cell, state) => states.set(cell, state) } };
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
    execute: code => runInNewContext(code, { Date })(ui.page),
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

function serviceLayerFixture(afterClick = () => {}, { layer = 'references', pressed = false } = {}) {
  const ui = fixture();
  const output = ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
  ui.link('edge', output, ui.addPort('consumer', 'in', 'Input_Data-0', 0, 1));
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const toolbar = ui.addElement(ui.document.body, 'div', { tid: prefix + ';ModelForm;tlbModel' });
  const control = layer === 'parents' ? 'btnShowDerivedNodes' : 'btnShowReferenceNodes';
  const button = ui.addElement(toolbar, 'button', { tid: prefix + ';ModelForm;' + control,
    ext: { pressed } });
  button.rect = { x: 240, y: 120, width: 40, height: 20 };
  const native = ui.components.get(button.id);
  ui.controller.FController.Items = { [control]: native };
  let clicks = 0;
  ui.page.mouse = { click: async (x, y) => {
    assert.equal(ui.document.elementFromPoint(x, y), button);
    native.pressed = !native.pressed;
    clicks++;
    afterClick();
  } };
  const toggle = (enabled = true, operationId = 'ports-1') =>
    ui.run('dock_canvas_ports_service_visibility', { operation_id: operationId, layer, enabled });
  return { ...ui, toggle, native, clicks: () => clicks };
}

test('SCNC-89 switches the reference-layer button without changing a data edge', async () => {
  const ui = serviceLayerFixture();
  const result = await ui.toggle();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.enabled, true);
  assert.equal(ui.clicks(), 1);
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

test('SCNC-98 verifies a Shift range and Ctrl toggle, preserving that selection under a filter', async () => {
  const ui = mappingFixture({ filterSelection: true });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'check_filter_selection', range_start: 'Item', range_end: 'Price', toggle_field: 'Qty',
    filter: 'Price', expected_visible: ['Price'] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.filtered_selection, { visible: ['Price'], selected: ['Item', 'Price'] });
  assert.deepEqual(result.output.columns.target.map(row => row.name), ['Item', 'Qty', 'Price']);
  assert.deepEqual(ui.gestures, ['open', 'table', 'filter', 'clear-filter', 'close']);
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

function mappingGraphFixture(options) {
  const ui = mappingFixture(options);
  const source = ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
  const otherSource = ui.addPort('other-source', 'out', 'Output_Data-0', 1, 1);
  const first = ui.addPort('consumer', 'first', 'Input_Data-0', 0, 1);
  const second = ui.addPort('consumer', 'second', 'Input_Data-1', 0, 1);
  ui.link('other', source, first);
  const { FLinks, FNodes, FmxGraph } = ui.controller.FController.FDiagram;
  for (const port of [source, otherSource, first, second]) {
    FmxGraph.view.getState(port.FCell).shape.node.rect.y += 440;
  }
  const retarget = (side, port) => {
    const link = FLinks.FCollection[0];
    const key = side === 'source' ? 'FSourcePort' : 'FTargetPort';
    const edges = link[key].FCell.edges;
    edges.splice(edges.indexOf(link.FCell), 1);
    link[key] = port;
    link.FCell[side] = port.FCell;
    port.FCell.edges.push(link.FCell);
  };
  return { ...ui, nodes: FNodes.FCollection, links: FLinks.FCollection, otherSource, second, retarget };
}

function afterGesture(ui, gesture, change) {
  const click = ui.page.mouse.click;
  ui.page.mouse.click = async (...args) => {
    const before = ui.gestures.length;
    await click(...args);
    if (ui.gestures.length > before && ui.gestures.at(-1) === gesture) change();
  };
}

function changeMappingSync(ui, disposition) {
  return ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'set_auto_sync', enabled: false, disposition,
  });
}

function addServiceLink(ui, kind, { layer = 'references', prefix = '' } = {}) {
  const suffix = kind === 'order' ? 'Order' : 'Inheritance';
  const source = ui.addPort(prefix + 'base', prefix + 'service-out', 'Output_' + suffix, 1, 9);
  const target = ui.addPort(prefix + 'derived', prefix + 'service-in', 'Input_' + suffix, 0, 9);
  for (const port of [source, target]) {
    port.parent.FPorts[0].FCollection.pop();
    const graph = ui.controller.FController.FDiagram.FmxGraph;
    graph.view.getState(port.FCell).shape.node.rect.y += 440;
  }
  const { FLinks } = ui.controller.FController.FDiagram;
  ui.link(prefix + 'service', source, target);
  const link = FLinks.FCollection.at(-1);
  if (kind === 'order') {
    source.parent.FOrderOutputPort = source;
    target.parent.FOrderInputPort = target;
    source.data = {};
    target.data = {};
    source.IsSource = target.IsTarget = true;
  } else {
    class InheritanceLink {}
    class InheritancePort {}
    class ReferenceNode {}
    class GenericInheritedNode {}
    Object.setPrototypeOf(target.parent, (layer === 'parents' ? GenericInheritedNode : ReferenceNode).prototype);
    Object.setPrototypeOf(link, InheritanceLink.prototype);
    for (const port of [source, target]) {
      Object.setPrototypeOf(port, InheritancePort.prototype);
      port.parent = {};
      delete port.FType;
      delete port.FSubType;
    }
  }
  return link;
}

function inheritanceDrawing(ui, link) {
  const { FmxGraph } = ui.controller.FController.FDiagram;
  const line = ui.addElement(FmxGraph.container, 'path');
  line.rect.y += 420;
  FmxGraph.view.setState(link.FCell, { shape: { node: line } });
  return line;
}

function serviceDrawings(ui, link) {
  const { FmxGraph } = ui.controller.FController.FDiagram;
  return [link.FSourcePort, link.FTargetPort].map(port => FmxGraph.view.getState(port.FCell).shape.node);
}

async function assertServiceInventory(kind, subtype) {
  const ui = fixture({ readOnly: true });
  const link = addServiceLink(ui, kind);
  if (kind === 'inheritance') ui.globals.mx = { link: { InheritanceLink: link.constructor } };
  const result = await ui.run('dock_canvas_ports_read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.links, [{
    link_id: 'service', source_node_id: 'base', source_port_id: 'service-out',
    target_node_id: 'derived', target_port_id: 'service-in',
  }]);
  assert.deepEqual(result.output.ports.map(({ node_id, port_id, direction, subtype }) =>
    [node_id, port_id, direction, subtype]), [
    ['base', 'service-out', 'output', subtype], ['derived', 'service-in', 'input', subtype],
  ]);
}

test('SCNC-86 reads both order endpoints outside FPorts', () => assertServiceInventory('order', 9));
test('SCNC-89 reads both inheritance endpoints by their cell owners', () => assertServiceInventory('inheritance', 0));

for (const kind of ['order', 'inheritance']) {
  for (const tree of [false, true]) {
    test(`Both wizards accept a valid ${kind} link (${tree ? 'tree' : 'columns'})`, async () => {
      const ui = mappingGraphFixture({ tree });
      addServiceLink(ui, kind);
      const result = await ui.run(tree ? 'dock_canvas_ports_tree' : 'dock_canvas_ports_columns', {
        node_id: 'sort', port_id: 'input', mode: tree ? 'inspect_tree' : 'inspect',
      });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(ui.gestures, ['open', 'close']);
    });
  }
}

test('A mismatched order endpoint or unknown inheritance-link type prevents opening', async t => {
  await t.test('order endpoint', async () => {
    const ui = mappingGraphFixture();
    const link = addServiceLink(ui, 'order');
    link.FTargetPort.parent.FOrderInputPort = { ...link.FTargetPort };
    const result = await changeMappingSync(ui, 'apply');
    assert.equal(result.status, 'NOT_APPLIED');
    assert.deepEqual(ui.gestures, []);
  });
  await t.test('unknown type', async () => {
    const ui = mappingGraphFixture();
    const link = addServiceLink(ui, 'inheritance');
    Object.setPrototypeOf(link, class UnknownLink {}.prototype);
    const result = await changeMappingSync(ui, 'apply');
    assert.equal(result.status, 'NOT_APPLIED');
    assert.deepEqual(ui.gestures, []);
  });
});

test('Replacing an inheritance endpoint after Done reports ambiguity even with the same GUID', async () => {
  const ui = mappingGraphFixture();
  const link = addServiceLink(ui, 'inheritance');
  afterGesture(ui, 'done', () => {
    const port = link.FTargetPort;
    link.FTargetPort = Object.assign(Object.create(Object.getPrototypeOf(port)), port, { FCell: { ...port.FCell } });
    link.FCell.target = link.FTargetPort.FCell;
  });
  const result = await changeMappingSync(ui, 'apply');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'done']);
});

test('Done reports ambiguity when an unrelated link changes ports on the same graph', async () => {
  const ui = mappingGraphFixture();
  afterGesture(ui, 'done', () => ui.retarget('target', ui.second));
  const result = await changeMappingSync(ui, 'apply');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'done']);
});

test('Done and Close are withheld when a node disappears before either gesture', async () => {
  const ui = mappingGraphFixture();
  afterGesture(ui, 'autosync', () => ui.nodes.splice(ui.nodes.indexOf(ui.otherSource.parent), 1));
  const result = await changeMappingSync(ui, 'apply');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, ['open', 'autosync']);
});

test('Close reports ambiguity when an unrelated link is removed', async () => {
  const ui = mappingGraphFixture();
  afterGesture(ui, 'close', () => {
    const [link] = ui.links.splice(0, 1);
    link.FSourcePort.FCell.edges.pop();
    link.FTargetPort.FCell.edges.pop();
  });
  const result = await ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'inspect',
  });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, ['open', 'close']);
});

test('Close confirmation is withheld if the link identifier changes after Close', async () => {
  const ui = mappingGraphFixture({ confirmClose: true });
  afterGesture(ui, 'close', () => { ui.links[0].FGuid = 'replacement'; });
  const result = await changeMappingSync(ui, 'cancel');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'close']);
});

test('Confirmed Close reports ambiguity when a link changes its source node with the same port ID', async () => {
  const ui = mappingGraphFixture({ confirmClose: true });
  afterGesture(ui, 'confirm-close', () => ui.retarget('source', ui.otherSource));
  const result = await changeMappingSync(ui, 'cancel');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'close', 'confirm-close']);
});

test('Confirmed Close reports success for unchanged topology and verifies the cancelled draft', async () => {
  const ui = mappingGraphFixture({ confirmClose: true });
  const result = await changeMappingSync(ui, 'cancel');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.columns.auto_sync, true);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'close', 'confirm-close', 'open', 'close']);
});

test('Reopening refuses to adopt a graph changed after cancellation settled', async () => {
  const ui = mappingGraphFixture();
  const evaluate = ui.page.evaluate;
  ui.page.evaluate = async expression => {
    const observed = await evaluate(expression);
    if (observed === 'graph') ui.retarget('target', ui.second);
    return observed;
  };
  const result = await changeMappingSync(ui, 'cancel');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, ['open', 'autosync', 'close']);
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

test('SCNC-99/101 adds a field with confirmed native defaults and clones a field without copying its pair', async () => {
  const ui = mappingFixture();
  const scope = { node_id: 'sort', port_id: 'input', disposition: 'apply' };
  const definition = { label: 'New label', type: 4, kind: 1, usage: 0, required: false };
  const added = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'add_field',
    new_field: { ...definition, name: 'Extra' } });
  assert.equal(added.status, 'SUCCEEDED', JSON.stringify(added));
  const clone = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'clone_field',
    field: 'Qty', new_field: { ...definition, name: 'Qty2', label: 'Copy' }, operation_id: 'clone' });
  assert.equal(clone.status, 'SUCCEEDED', JSON.stringify(clone));
  assert.deepEqual(clone.output.columns.target.map(row => [row.name, row.label, row.connected_to]), [
    ['Item', 'Item', 'Item'], ['Qty', 'Qty', 'Qty'], ['Price', 'Price', 'Price'],
    ['Extra', 'New label', null], ['Qty2', 'Copy', null],
  ]);
});

test('SCNC-103 deletes only the named mapping, disables autosync and verifies the reopened schema', async () => {
  const ui = mappingFixture();
  const scope = { node_id: 'sort', port_id: 'input' };
  const initial = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'inspect' });
  const result = await ui.run('dock_canvas_ports_columns', { ...scope, operation_id: 'remove-qty',
    mode: 'delete_field', field: 'Qty', expected: initial.output.columns, disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.columns.auto_sync, false);
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.connected_to]), [
    ['Item', 'Item'], ['Price', 'Price'],
  ]);
  assert.deepEqual(result.output.columns.source.map(row => [row.name, row.connected_to]), [
    ['Item', 'Item'], ['Qty', null], ['Price', 'Price'],
  ]);
  assert.equal(ui.gestures.filter(action => action === 'delete').length, 1);
});

test('SCNC-104 creates one output for the named unpaired source and leaves other pairs intact', async () => {
  const ui = mappingFixture({ missingQty: true, autosync: false });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'create_output', field: 'Qty', disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.connected_to]), [
    ['Item', 'Item'], ['Price', 'Price'], ['Qty', 'Qty'],
  ]);
  assert.equal(ui.gestures.filter(action => action === 'create').length, 1);
});

test('SCNC-105 declines or confirms creation of missing outputs without dropping a local field', async () => {
  const ui = mappingFixture({ missingQty: true, extra: true, autosync: false, deleteMask: true });
  const scope = { node_id: 'sort', port_id: 'input' };
  const initial = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'inspect' });
  const args = { ...scope, mode: 'create_all_outputs', expected: initial.output.columns };
  const declined = await ui.run('dock_canvas_ports_columns', { ...args, operation_id: 'decline', disposition: 'cancel' });
  assert.equal(declined.status, 'SUCCEEDED', JSON.stringify(declined));
  assert.deepEqual(declined.output.columns, initial.output.columns);
  const applied = await ui.run('dock_canvas_ports_columns', { ...args, operation_id: 'approve', disposition: 'apply' });
  assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied));
  assert.deepEqual(applied.output.columns.target.map(row => [row.name, row.connected_to]), [
    ['Item', 'Item'], ['Price', 'Price'], ['Extra', null], ['Qty', 'Qty'],
  ]);
  assert.deepEqual(ui.gestures.filter(action => ['yes', 'no'].includes(action)), ['no', 'yes']);
});

const fieldAtLimit = { name: 'Extra', label: 'New label', type: 4, kind: 1, usage: 0, required: false };
for (const [mode, input, additions] of [
  ['add_field', { new_field: fieldAtLimit }, ['Extra']],
  ['clone_field', { field: 'Qty', new_field: fieldAtLimit }, ['Extra']],
  ['create_output', { field: 'Qty' }, ['Qty']],
  ['create_all_outputs', {}, ['Qty', 'Price']],
]) {
  for (const projected of [200, 201]) {
    test(`${mode} with a projected ${projected} target fields`, async t => {
      t.mock.timers.enable({ apis: ['Date'] });
      const all = mode === 'create_all_outputs';
      const ui = mappingFixture({
        targetCount: projected - additions.length, missingQty: additions.includes('Qty'),
        missingPrice: all, autosync: false, confirmClose: projected === 201,
      });
      ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
      const run = (operation_id, args) =>
        ui.run('dock_canvas_ports_columns', { operation_id, node_id: 'sort', port_id: 'input', ...args });
      const initial = await run('before', { mode: 'inspect' });
      assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial));
      const before = initial.output.columns;
      assert.equal(before.target.length, projected - additions.length);
      ui.gestures.length = 0;
      const args = { mode, ...input, ...(all && { expected: before }) };
      const result = await run('change', { ...args, disposition: 'apply' });
      if (projected === 200) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.equal(result.cleanup_complete, true);
        assert.deepEqual(result.output.columns.target.slice(-additions.length).map(row => row.name), additions);
        assert.equal(result.output.columns.target.length, 200);
        assert.deepEqual(result.output.columns.target.slice(0, -additions.length), before.target);
        return;
      }
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify({ result, gestures: ui.gestures }));
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(ui.gestures, ['open', 'close', 'confirm-close']);
      assert.deepEqual((await run('after', { mode: 'inspect' })).output.columns, before);
      if (all) {
        const declined = await run('decline', { ...args, disposition: 'cancel' });
        assert.equal(declined.status, 'SUCCEEDED', JSON.stringify(declined));
        assert.equal(declined.cleanup_complete, true);
        assert.deepEqual(declined.output.columns, before);
        assert.deepEqual(ui.gestures.slice(-4), ['open', 'bulk-prompt', 'no', 'close']);
      }
    });
  }
}

test('SCNC-108/109 links only two free fields and refuses moving an already paired source by its row', async () => {
  const ui = mappingFixture({ linked: false, autosync: false });
  const args = { node_id: 'sort', port_id: 'input', mode: 'link_fields',
    source_field: 'Item', field: 'Item', disposition: 'apply' };
  const result = await ui.run('dock_canvas_ports_columns', args);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.target.map(row => row.connected_to), ['Item', null, null]);
  const rejected = await ui.run('dock_canvas_ports_columns', { ...args, field: 'Qty', operation_id: 'refuse-paired' });
  assert.equal(rejected.status, 'NOT_APPLIED');
  assert.equal(ui.gestures.filter(action => action === 'drag-pair').length, 1);
});

test('SCNC-248 clicks outside the delete zone and drags the selected endpoint in either direction', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ linked: false, autosync: false, svgRetarget: true });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const scope = { node_id: 'sort', port_id: 'input', disposition: 'apply' };
  const pair = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'link_fields',
    source_field: 'Item', field: 'Item' });
  assert.equal(pair.status, 'SUCCEEDED');
  const args = { ...scope, mode: 'retarget_fields', source_field: 'Item' };
  const moved = await ui.run('dock_canvas_ports_columns', { ...args, operation_id: 'move-end',
    previous_field: 'Item', field: 'Qty' });
  assert.equal(moved.status, 'SUCCEEDED', JSON.stringify(moved));
  assert.deepEqual(moved.output.columns.target.map(row => row.connected_to), [null, 'Item', null]);
  const returned = await ui.run('dock_canvas_ports_columns', { ...args, operation_id: 'return-end',
    previous_field: 'Qty', field: 'Item' });
  assert.equal(returned.status, 'SUCCEEDED', JSON.stringify(returned));
  assert.deepEqual(returned.output.columns.target.map(row => row.connected_to), ['Item', null, null]);
  assert.equal(ui.gestures.filter(action => action === 'select-link').length, 2);
  assert.equal(ui.gestures.filter(action => action === 'drag-endpoint').length, 2);
});

test('SCNC-248 rejects foreign and duplicate hit areas before hovering or dragging', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const svgHit of ['foreign', 'duplicate']) {
    const ui = mappingFixture({ linked: false, autosync: false, svgRetarget: true, svgHit });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const scope = { node_id: 'sort', port_id: 'input', disposition: 'apply', source_field: 'Item' };
    const pair = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'link_fields', field: 'Item' });
    assert.equal(pair.status, 'SUCCEEDED');
    const before = ui.gestures.length;
    const rejected = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'retarget_fields',
      operation_id: 'blocked-endpoint', previous_field: 'Item', field: 'Qty' });
    assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected));
    assert.deepEqual(ui.gestures.slice(before), ['open', 'close']);
  }
});

test('Owned wizard and graph masks can settle after four seconds within the original deadline', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const disposition of ['apply', 'cancel']) {
    const ui = mappingFixture({ delays: { open: 5000, edit: 5000, finish: 5000 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const started = Date.now();
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
      mode: 'set_label', field: 'Qty', label: 'Units', disposition });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.columns.target[1].label, disposition === 'apply' ? 'Units' : 'Qty');
    assert.ok(Date.now() - started >= 15_000);
    assert.deepEqual(ui.gestures, disposition === 'apply'
      ? ['open', 'edit', 'done', 'open', 'close'] : ['open', 'edit', 'close', 'open', 'close']);
  }
});

test('Columns and tree wait for the active tab frame mask and refuse a foreign modal', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const tree of [false, true]) {
    const ui = mappingFixture({ tree, delays: { tabFrame: 500 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const tool = tree ? 'dock_canvas_ports_tree' : 'dock_canvas_ports_columns';
    const args = { node_id: 'sort', port_id: 'input', mode: tree ? 'inspect_tree' : 'inspect' };
    const dialog = ui.addElement(ui.document.body, 'div', { className: 'x-window' });
    const refused = await ui.run(tool, { ...args, operation_id: 'foreign-modal' });
    assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
    assert.deepEqual(ui.gestures, []);
    dialog.remove();

    const started = Date.now();
    const result = await ui.run(tool, args);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.ok(Date.now() - started >= 500);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  }
});

test('Columns and tree wait for their own WizardTreeNode controller to load', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const tree of [false, true]) {
    const ui = mappingFixture({ tree, delays: { controller: 500 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const tool = tree ? 'dock_canvas_ports_tree' : 'dock_canvas_ports_columns';
    const result = await ui.run(tool, { node_id: 'sort', port_id: 'input', mode: tree ? 'inspect_tree' : 'inspect' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  }
});

for (const [tool, mode] of [
  ['dock_canvas_ports_columns', 'inspect'],
  ['dock_canvas_ports_tree', 'inspect_tree'],
]) {
  test(`${mode} waits for the original canvas after the wizard is hidden`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = mappingFixture({ tree: mode === 'inspect_tree', delays: { close: 1 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run(tool, { node_id: 'sort', port_id: 'input', mode });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(ui.controller.Node.data.node, ui.workflow);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  });

  test(`${mode} refuses a foreign visible wizard during close`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = mappingFixture({ tree: mode === 'inspect_tree', delays: { close: 500 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    let foreign;
    afterGesture(ui, 'close', () => { foreign = ui.addWizard(); });
    const started = Date.now();
    const result = await ui.run(tool, { node_id: 'sort', port_id: 'input', mode });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.cleanup_complete, false);
    assert.equal(foreign.isConnected, true);
    assert.equal(Date.now(), started);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  });
}

test('A loading port wizard is closed or verified absent after a read timeout', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const loadFailure of [false, true]) {
    const ui = mappingFixture({ delays: { controller: 30_250 }, loadFailure });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, loadFailure ? ['open'] : ['open', 'close']);
  }
});

test('A transitional mask does not permit reading or closing another port wizard', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ delays: { controller: 500 }, foreignWizard: true });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, ['open']);
});

test('Done can settle after the draft deadline and still verify the reopened mapping', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ delays: { open: 20_000, edit: 5_000, finish: 6_000 } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const started = Date.now();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.columns.target[1].label, 'Units');
  assert.ok(Date.now() - started >= 31_000 && Date.now() - started < 35_000);
  assert.deepEqual(ui.gestures, ['open', 'edit', 'done', 'open', 'close']);
});

test('A loading reopened mapping times out with time left to close the wizard', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ delays: { open: 15_000, edit: 5_000, finish: 6_000, reopenLoading: true } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const started = Date.now();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'apply' });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.deepEqual(ui.gestures, ['open', 'edit', 'done', 'open', 'close']);
  assert.equal(Date.now() - started, 30_540);
});

test('A port that becomes ready with less than one second left is not reopened', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ delays: { reopen: 34_500 } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const started = Date.now();
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'apply' });
  assert.deepEqual(ui.gestures, ['open', 'edit', 'done']);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.ok(Date.now() - started >= 34_500 && Date.now() - started < 35_000);
});

test('A reopen timeout before clicking reports the already closed wizard', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const disposition of ['apply', 'cancel']) await t.test(disposition, async () => {
    const ui = mappingFixture({ delays: { reopen: 36_000 } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const started = Date.now();
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
      mode: 'set_label', field: 'Qty', label: 'Units', disposition });
    assert.equal(result.cleanup_complete, true, JSON.stringify(result));
    assert.equal(result.status, disposition === 'apply' ? 'AMBIGUOUS' : 'NOT_APPLIED');
    assert.equal(result.effect_possible, disposition === 'apply');
    assert.equal(Date.now() - started, 35_000);
    assert.deepEqual(ui.gestures, ['open', 'edit', disposition === 'apply' ? 'done' : 'close']);
  });
});

test('Done stops at the original deadline or at a foreign graph mask without repeating the gesture', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const foreign of [false, true]) {
    const ui = mappingFixture({ delays: { finish: foreign ? 500 : 36_000, foreign } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const started = Date.now();
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
      mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'apply' });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
    assert.equal(Date.now() - started, foreign ? 0 : 35_000);
    assert.deepEqual(ui.gestures, ['open', 'edit', 'done']);
  }
});

test('A field editor that cannot confirm Apply is cancelled before closing the port wizard', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ confirmClose: true });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const started = Date.now();
  const result = await ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'add_field', disposition: 'apply',
    new_field: { name: 'Units', label: 'Units', type: 5, kind: 1, usage: 0, required: false },
  });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, ['open', 'add-editor', 'cancel-editor', 'close', 'confirm-close']);
  assert.ok(Date.now() - started < 35_000);
});

test('SCNC-111 reorders fully paired destinations in source order without changing the links', async () => {
  const ui = mappingFixture();
  const scope = { node_id: 'sort', port_id: 'input' };
  const moved = await ui.run('dock_canvas_ports_columns', { ...scope, mode: 'move_field', field: 'Price',
    direction: 'up', disposition: 'apply' });
  assert.equal(moved.status, 'SUCCEEDED');
  const result = await ui.run('dock_canvas_ports_columns', { ...scope, operation_id: 'resort',
    mode: 'resort_links', disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.connected_to]), [
    ['Item', 'Item'], ['Qty', 'Qty'], ['Price', 'Price'],
  ]);
  assert.equal(ui.gestures.filter(action => action === 'resort').length, 1);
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

test('SCNC-112 pairs exact names before considering an overlapping label', async () => {
  const ui = mappingFixture({
    autosync: false, linked: false, targetOverrides: { Price: { DisplayName: 'Qty' } },
  });
  const result = await ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'auto_link', disposition: 'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.target.map(row => [row.name, row.label, row.connected_to]), [
    ['Item', 'Item', 'Item'], ['Qty', 'Qty', 'Qty'], ['Price', 'Qty', 'Price'],
  ]);
  assert.deepEqual(ui.gestures, ['open', 'autolink', 'done', 'open', 'close']);
});

test('SCNC-112 refuses mixed exact and unsupported automatic matches before clicking', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const [kind, overrides] of [
    ['name case', { Name: 'qty', DisplayName: 'Quantity' }],
    ['label case', { Name: 'Units', DisplayName: 'qty' }],
    ['compatible type', { DataType: 3 }],
    ['ambiguous name', { Name: 'ITEM', DataType: 5 }],
  ]) await t.test(kind, async () => {
    const ui = mappingFixture({ autosync: false, linked: false, targetOverrides: { Qty: overrides } });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run('dock_canvas_ports_columns', {
      node_id: 'sort', port_id: 'input', mode: 'auto_link', disposition: 'apply',
    });
    assert.deepEqual(ui.gestures, ['open', 'close']);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.effect_possible, false);
  });
});

test('SCNC-112 closes and confirms the wizard after a draft polling timeout', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ autosync: false, linked: false, confirmClose: true, delays: { autoLink: 31_000 } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const started = Date.now();
  const result = await ui.run('dock_canvas_ports_columns', {
    node_id: 'sort', port_id: 'input', mode: 'auto_link', disposition: 'apply',
  });
  assert.equal(result.cleanup_complete, true, JSON.stringify(result));
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, ['open', 'autolink', 'close', 'confirm-close']);
  assert.ok(Date.now() - started >= 31_000 && Date.now() - started < 35_000);
  const inspection = await ui.run('dock_canvas_ports_columns', {
    operation_id: 'after-timeout', node_id: 'sort', port_id: 'input', mode: 'inspect',
  });
  assert.equal(inspection.status, 'SUCCEEDED', JSON.stringify(inspection));
  assert.deepEqual(inspection.output.columns.target.map(row => row.connected_to), [null, null, null]);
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

test('SCNC-131 enables tree autosync and confirms the same tree after reopening the mapping page', async () => {
  const ui = mappingFixture({ tree: true, autosync: false, treeMapping: true });
  const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input',
    mode: 'set_tree_auto_sync', enabled: true, disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tree.auto_sync, true);
  assert.deepEqual(result.output.tree.target.map(r => [r.name, r.parent, r.type]), [
    ['root', null, null], ['Qty', 0, 4],
  ]);
  assert.deepEqual(ui.gestures, ['open', 'tree_autosync', 'done', 'open', 'close']);
});

test('SCNC-123/124 appends a container child and an array sibling using the bound tree editor', async () => {
  const ui = mappingFixture({ tree: true, treeMapping: true, treeAdd: true, autosync: false, deleteMask: true });
  const scope = { node_id: 'sort', port_id: 'input', mode: 'add_tree_node', disposition: 'apply' };
  const branch = await ui.run('dock_canvas_ports_tree', { ...scope, node_path: ['root'], relation: 'child',
    new_node: { name: 'Branch', label: 'Branch', type: null, array: false, container: true } });
  assert.equal(branch.status, 'SUCCEEDED', JSON.stringify(branch));
  const peer = await ui.run('dock_canvas_ports_tree', { ...scope, operation_id: 'tree-peer',
    node_path: ['root', 'Branch'], relation: 'sibling',
    new_node: { name: 'Peer', label: 'Peer', type: 4, array: true, container: false } });
  assert.equal(peer.status, 'SUCCEEDED', JSON.stringify(peer));
  assert.deepEqual(peer.output.tree.target.map(r => [r.name, r.parent, r.type, r.array, r.container]), [
    ['root', null, null, false, true], ['Qty', 0, 4, false, false],
    ['Branch', 0, null, false, true], ['Peer', 0, 4, true, false],
  ]);
  assert.equal(ui.gestures.filter(action => action === 'tree-add').length, 2);
});

test('SCNC-125 waits for the tree order as well as native indices, preserving the moved siblings and subtrees', async () => {
  const ui = mappingFixture({ tree: true, treeMapping: true, treeSiblings: true });
  const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input',
    mode: 'move_tree_node', node_path: ['root', 'Peer'], direction: 'up', disposition: 'apply' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.tree.target.map(r => [r.name, r.parent, r.index]), [
    ['root', null, -1], ['Peer', 0, 0], ['Branch', 0, 1], ['Qty', 2, 0],
  ]);
  assert.deepEqual(ui.gestures, ['open', 'move-index', 'move-order', 'done', 'open', 'close']);
});

test('SCNC-128 imports a JSON string only after matching the old schema and verifies the replacement', async () => {
  const ui = mappingFixture({ tree: true, treeMapping: true, autosync: false, jsonImport: true, deleteMask: true });
  const scope = { node_id: 'sort', port_id: 'input' };
  const initial = await ui.run('dock_canvas_ports_tree', { ...scope, mode: 'inspect_tree' });
  assert.equal(initial.status, 'SUCCEEDED');
  const expected_target = [['root', null, null, false, true], ['values', 0, null, true, true],
    ['Qty', 1, 4, false, false], ['Name', 1, 5, false, false]]
    .map(([name, parent, type, array, container]) => ({ name, label: name, parent, type, array, container }));
  const args = { ...scope, mode: 'replace_tree_from_json', json: '{"values":[{"Qty":3,"Name":"x"}]}',
    expected_target, disposition: 'apply' };
  const stale = await ui.run('dock_canvas_ports_tree', { ...args, operation_id: 'stale',
    expected: { ...initial.output.tree, auto_sync: true } });
  assert.equal(stale.status, 'NOT_APPLIED');
  assert.equal(ui.gestures.includes('json'), false);
  const unchanged = initial.output.tree.target.map(({ index, ...row }) => row);
  const mismatch = await ui.run('dock_canvas_ports_tree', { ...args, operation_id: 'json-mismatch',
    expected: initial.output.tree, expected_target: unchanged });
  assert.equal(mismatch.status, 'NOT_APPLIED', JSON.stringify(mismatch));
  assert.deepEqual(ui.gestures.slice(-3), ['open', 'json', 'close']);
  const afterMismatch = await ui.run('dock_canvas_ports_tree', {
    ...scope, mode: 'inspect_tree', operation_id: 'inspect-after-mismatch',
  });
  assert.deepEqual(afterMismatch.output.tree, initial.output.tree);

  const canceled = await ui.run('dock_canvas_ports_tree', { ...args, operation_id: 'json-cancel',
    expected: initial.output.tree, disposition: 'cancel' });
  assert.equal(canceled.status, 'SUCCEEDED', JSON.stringify(canceled));
  assert.deepEqual(canceled.output.tree, initial.output.tree);
  assert.deepEqual(ui.gestures.slice(-5), ['open', 'json', 'close', 'open', 'close']);

  const applied = await ui.run('dock_canvas_ports_tree', { ...args, operation_id: 'json',
    expected: initial.output.tree });
  assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied));
  assert.deepEqual(applied.output.tree.target.map(r => [r.name, r.parent, r.type, r.array]), [
    ['root', null, null, false], ['values', 0, null, true], ['Qty', 1, 4, false], ['Name', 1, 5, false],
  ]);
  assert.equal(ui.gestures.filter(action => action === 'json').length, 3);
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

test('A connected table view reads the hidden source store and preserves reciprocal pairs', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ hiddenTableSource: true });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.columns.source.map(row => [row.name, row.connected_to]),
    [['Item', 'Item'], ['Qty', 'Qty'], ['Price', 'Price']]);
  assert.deepEqual(ui.gestures, ['open', 'close']);
});

for (const hiddenSourceCollision of ['tid', 'store', 'view']) {
  test(`A connected table view refuses a hidden source grid ${hiddenSourceCollision} collision`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = mappingFixture({ hiddenTableSource: true, hiddenSourceCollision });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_COLUMNS_UNAVAILABLE');
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  });
}

test('A hidden mask message on the disabled delete header permits column editing and confirmed Close', async () => {
  const ui = mappingFixture({ deleteMask: true, confirmClose: true });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'cancel' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.ok(ui.gestures.includes('edit'));
  assert.ok(ui.gestures.includes('confirm-close'));
});

for (const [deleteMask, label] of [
  ['uncached', 'no ExtJS mask reference'],
  ['message', 'a visible .x-mask-msg'],
  ['busy', 'visible text'],
  ['dialog', 'a visible nested dialog'],
]) {
  test(`A delete header mask with ${label} blocks the wizard`, async () => {
    const ui = mappingFixture({ deleteMask });
    const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input', mode: 'inspect' });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, false);
    assert.deepEqual(ui.gestures, ['open']);
  });
}

test('An unconnected tree accepts empty unloaded containers and the empty native filter', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ tree: true, hasSource: false, treeFilter: { id: 'filterfield_treecolumn-1',
    property: 'text', value: '' } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input', mode: 'inspect_tree' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.tree.source, []);
  assert.deepEqual(result.output.tree.target.map(r => [r.name, r.parent, r.container]), [['root', null, true]]);
});

for (const [label, treeFilter] of [
  ['active native', { id: 'filterfield_treecolumn-1', property: 'text', value: 'abc' }],
  ['foreign custom', { id: 'custom-filter' }],
]) {
  test(`Tree inspection refuses a ${label} filter`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = mappingFixture({ tree: true, treeFilter });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input', mode: 'inspect_tree' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  });
}

const nativeTreeFilters = [
  { id: 'filterfield_treecolumn-1543', property: 'text', value: '', disabled: true },
  { id: 'ext-filter-987', disabled: false },
];

test('A connected mapping tree reads the source with the built-in ExtJS filter', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = mappingFixture({ tree: true, treeMapping: true, mappingTreeFilters: { Source: nativeTreeFilters } });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input', mode: 'inspect_tree' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.tree.source.map(row => [row.name, row.parent]), [['root', null], ['Qty', 0]]);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, ['open', 'close']);
});

for (const [label, options] of [
  ['the invalid relations filter', { invalidTreeRelations: true }],
  ['a foreign active filter', { mappingTreeFilters: { Source: [...nativeTreeFilters, { id: 'custom-filter' }] } }],
  ['a built-in filter with a value', { mappingTreeFilters: { Source: [{ ...nativeTreeFilters[1], value: 'Qty' }] } }],
  ['a built-in filter on the target', { mappingTreeFilters: { Target: nativeTreeFilters } }],
  ['a nonempty source filter field', { sourceTreeFilterValue: 'Qty' }],
  ['a hidden source node', { hiddenTreeSourceNode: true }],
]) {
  test(`A connected mapping tree refuses ${label}`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = mappingFixture({
      tree: true, treeMapping: true, mappingTreeFilters: { Source: nativeTreeFilters }, ...options,
    });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.run('dock_canvas_ports_tree', { node_id: 'sort', port_id: 'input', mode: 'inspect_tree' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_TREE_UNAVAILABLE');
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, ['open', 'close']);
  });
}

test('A changed schema on reopen after Cancel leaves the effect ambiguous', async () => {
  const ui = mappingFixture({ cancelLabel: 'Unexpected' });
  const result = await ui.run('dock_canvas_ports_columns', { node_id: 'sort', port_id: 'input',
    mode: 'set_label', field: 'Qty', label: 'Units', disposition: 'cancel' });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, ['open', 'edit', 'close', 'open', 'close']);
});

function mappingFixture({ autosync = true, linked = true, hasSource = true, tree = false, status = 2, missingQty = false, extra = false, treeMapping = false, svgRetarget = false, svgHit = 'own', treeSiblings = false, jsonImport = false, filterSelection = false, treeAdd = false, delays = {}, confirmClose = false, missingPrice = false, targetCount, targetOverrides = {},
  hiddenTableSource = false, hiddenSourceCollision, deleteMask = false, treeFilter, cancelLabel, loadFailure = false,
  foreignWizard = false, mappingTreeFilters = {}, invalidTreeRelations = false, sourceTreeFilterValue = '',
  hiddenTreeSourceNode = false } = {}) {
  const ui = fixture();
  const graphModel = ui.controller.FController;
  const port = ui.addPort('sort', 'input', tree ? 'Input_DataTree-0' : 'Input_Data-0', 0, tree ? 2 : 1);
  port.parent.FLocked = false;
  port.parent.data = { Status: status };
  port.data = {};
  const root = graphModel.FDiagram.FmxGraph.container;
  const maskUntil = new Map();
  const maskFor = (element, duration) => {
    if (!duration) return;
    element.classList.add('bg-mask-message');
    maskUntil.set(element, Date.now() + duration);
  };
  const evaluate = ui.page.evaluate;
  let portVisibleAt = 0;
  let controllerReadyAt = 0;
  let graphReadyAt = 0;
  let pendingController;
  ui.page.evaluate = expression => {
    for (const [element, until] of maskUntil) {
      if (Date.now() < until) continue;
      element.classList.remove('bg-mask-message');
      maskUntil.delete(element);
    }
    if (controllerReadyAt && Date.now() >= controllerReadyAt) {
      controllerReadyAt = 0;
      if (loadFailure) close();
      else {
        wizard.style.display = '';
        ui.controller.FController = pendingController;
      }
    }
    if (portVisibleAt && Date.now() >= portVisibleAt) {
      socket.style.visibility = '';
      portVisibleAt = 0;
    }
    if (graphReadyAt && Date.now() >= graphReadyAt) {
      graphReadyAt = 0;
      finishClose();
    }
    return evaluate(expression);
  };
  const socket = graphModel.FDiagram.FmxGraph.view.getState(port.FCell).shape.node;
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const wizardTid = prefix + ';WizrdMCF';
  const tabFrame = ui.addElement(ui.document.body, 'div', { tid: prefix });
  const graphForm = ui.addElement(tabFrame, 'div', { tid: prefix + ';ModelForm' });
  graphForm.appendChild(root);
  maskFor(tabFrame, delays.tabFrame);
  const foreignMask = ui.addElement(ui.document.body, 'div');
  foreignMask.rect = { x: 700, y: 300, width: 120, height: 28 };
  const base = wizardTid + (tree ? treeMapping ? ';TuneDataTreeMappingWizard' : ';TuneDataTreeInputPortWizard'
    : hasSource ? ';TuneDataSourceMappingWizard' : ';TuneDataSourceInputPortWizard');
  const gestures = [];
  let wizard;
  let mode = hiddenTableSource ? 'table' : 'links';
  let appliedSync = autosync;
  let targetSiblings = ['Branch', 'Peer'];
  let imported = false;
  let addedTree = [];
  let appliedPairs = linked ? new Map(['Item', 'Qty', 'Price'].map(name => [name, name])) : new Map();
  let appliedLabels = { Item: 'Item', Qty: 'Qty', Price: 'Price' };
  if (extra) appliedLabels.Extra = 'Extra';
  const fieldIds = Object.keys(appliedLabels);
  if (missingQty) {
    delete appliedLabels.Qty;
    appliedPairs.delete('Qty');
  }
  if (missingPrice) {
    delete appliedLabels.Price;
    appliedPairs.delete('Price');
  }
  for (let count = Object.keys(appliedLabels).length; count < (targetCount ?? 0); count++) {
    const name = 'Padding' + count;
    appliedLabels[name] = name;
    fieldIds.push(name);
  }

  const handlers = new Map();
  const cells = new Map();
  const handles = new Map();
  const addControl = (parent, tid, x, y, handler, ext = {}) => {
    const element = ui.addElement(parent, 'button', { tid, ext });
    element.rect = { x, y, width: 40, height: 20 };
    if (handler) handlers.set(element, handler);
    return element;
  };
  const finishClose = () => {
    wizard.remove();
    ui.controller.FController = graphModel;
    ui.controller.Node.data.node = ui.workflow;
    root.style.display = '';
    if (gestures.includes('edit') && gestures.filter(action => action === 'open').length === 1)
      maskFor(delays.foreign ? foreignMask : graphForm, delays.finish);
    if (delays.reopen) {
      socket.style.visibility = 'hidden';
      portVisibleAt = Date.now() + delays.reopen;
    }
  };
  const close = () => {
    if (!delays.close) return finishClose();
    wizard.style.display = 'none';
    ui.controller.FController = null;
    graphReadyAt = Date.now() + delays.close;
  };
  const requestClose = () => {
    gestures.push('close');
    if (cancelLabel && gestures.includes('edit')) appliedLabels.Qty = cancelLabel;
    if (!confirmClose || gestures.includes('confirm-close')) return close();
    const dialog = ui.addElement(ui.document.body, 'div', { tid: 'msgbox', className: 'x-window' });
    ui.addElement(dialog, 'div', { tid: 'msgbox;cnt;cnt',
      text: 'Вы действительно хотите закрыть мастер настройки?' });
    addControl(dialog, 'msgbox;tlb;yes', 520, 285, () => {
      gestures.push('confirm-close');
      dialog.remove();
      close();
    }).textContent = 'Да';
  };
  const open = () => {
    const reopening = gestures.includes('open');
    gestures.push('open');
    root.style.display = 'none';
    wizard = ui.addWizard();
    if (gestures.length === 1) maskFor(wizard, delays.open);
    const form = ui.addElement(wizard, 'div', { tid: base });
    if (deleteMask) {
      const header = ui.addElement(form, 'div', { tid: base + (tree ? ';colDelete' : ';colTargetDelete'),
        ext: { disabled: true } });
      header.rect = { x: 915, y: 120, width: 40, height: 24 };
      const mask = ui.addElement(header, 'div', { className: 'x-mask x-border-box' });
      mask.rect = { ...header.rect };
      const message = ui.addElement(mask, 'div', { className: 'x-mask-msg' });
      if (deleteMask !== 'message') message.style.display = 'none';
      const inner = ui.addElement(message, 'div', { className: 'x-mask-msg-inner' });
      ui.addElement(inner, 'div', { className: 'x-mask-msg-text' });
      if (deleteMask !== 'uncached') header._extData = { maskEl: { dom: mask } };
      if (deleteMask === 'busy') mask.textContent = 'Загрузка';
      if (deleteMask === 'dialog') ui.addElement(mask, 'div', { attrs: { role: 'dialog' } });
    }
    const nativeWizard = new ui.globals.bg.app.WizardTreeNode();
    nativeWizard.ParentNode = { FModelNodePort: foreignWizard ? {} : port.data, ParentNode: {
      ParentNode: { FGuid: 'sort', FModelNode: port.parent.data, ParentNode: ui.workflow },
    } };
    ui.controller.Node.data.node = nativeWizard;
    pendingController = Object.assign(new (class WizardModelComponentForm {})(), {
      FModelSocket: {}, FView: { el: { dom: wizard } },
    });
    ui.controller.FController = pendingController;
    if (delays.controller) {
      ui.controller.FController = null;
      if (tree) wizard.style.display = 'none';
      controllerReadyAt = Date.now() + delays.controller;
      maskFor(tabFrame, delays.controller);
      maskFor(graphForm, delays.controller);
    }
    if (tree) {
      if (treeMapping) addControl(form, base + ';btnShowInvalidRelations', 380, 15, null,
        { pressed: invalidTreeRelations });
      let selection;
      let targetRoot, draftImported = imported;
      let loadJson, createChild, newNodes = [...addedTree];
      for (const side of ['Source', 'Target']) {
        if (side === 'Source' && !hasSource) continue;
        const owner = { childNodes: [] };
        const root = { isModel: true, parentNode: owner, childNodes: [], data: {
          Name: 'root', DisplayName: 'root', IsArray: false, IsContainer: true, Index: -1,
        } };
        owner.childNodes.push(root);
        const child = (parent, name, index) => {
          const branch = name === 'Branch';
          const record = { isModel: true, parentNode: parent, childNodes: [], data: {
            Name: name, DisplayName: name, IsArray: name === 'Peer', IsContainer: branch, DataType: 4, Index: index,
          } };
          parent.childNodes.push(record);
          return record;
        };
        if (side === 'Target') {
          createChild = child;
          const buildJson = () => {
            root.childNodes = [];
            const values = child(root, 'values', 0);
            Object.assign(values.data, { IsArray: true, IsContainer: true });
            child(values, 'Qty', 0);
            child(values, 'Name', 1).data.DataType = 5;
          };
          loadJson = buildJson;
          if (imported) buildJson();
          else if (treeSiblings) {
            targetRoot = root;
            targetSiblings.forEach((name, index) => {
              const record = child(root, name, index);
              if (name === 'Branch') child(record, 'Qty', 0);
            });
          } else if (!treeFilter) child(root, 'Qty', 0);
          if (treeAdd) {
            targetRoot = root;
            for (const data of addedTree) Object.assign(child(root, data.Name, root.childNodes.length).data, data);
          }
        } else {
          const record = child(root, 'Qty', 0);
          if (hiddenTreeSourceNode) record.data.visible = false;
        }
        const rows = new Map();
        const store = { isLoading: () => false, isLoaded: () => !treeFilter, getRoot: () => owner };
        if (treeFilter && side === 'Target') {
          root.isLoaded = () => false;
          root.isLeaf = () => false;
          store.isFiltered = () => true;
          store.getFilters = () => ({ items: [{ ...treeFilter, getFilterFn: () => () => true }] });
          ui.addElement(form, 'div', { tid: base + ';TargetFilter', ext: { getValue: () => '' } });
        }
        if (mappingTreeFilters[side]) {
          store.isFiltered = () => true;
          store.getFilters = () => ({ items: mappingTreeFilters[side] });
          ui.addElement(form, 'div', { tid: base + ';' + side + 'Filter',
            ext: { getValue: () => side === 'Source' ? sourceTreeFilterValue : '' } });
        }
        const view = { getNode: record => rows.get(record), getRecord: el => [...rows].find(([, row]) => row === el)?.[0] };
        const panelTid = base + ';trp' + side + 'Tree' + (treeMapping && side === 'Source' ? '' : ';tree');
        const panel = ui.addElement(form, 'div', { tid: panelTid, ext: {
          getStore: () => store, getView: () => view,
          getSelectionModel: () => ({ getSelection: () => selection ? [selection] : [] }),
        } });
        const listed = treeAdd ? [root, ...root.childNodes] : root.childNodes;
        for (const [index, record] of listed.entries()) {
          const tid = base + ';colTargetNode_0>root>' + record.data.Name + ';TreeText';
          rows.set(record, addControl(panel, tid, side === 'Source' ? 350 : 410, 40 + index * 30,
            () => { selection = record; }));
        }
      }
      if (treeAdd) {
        const openEditor = relation => {
          assert.equal(selection, relation === 'child' ? targetRoot : targetRoot.childNodes.at(-1));
          const tid = 'EditDataTreeNodeDefForm';
          const dialog = ui.addElement(ui.document.body, 'div', { tid, className: 'x-window', ext: {} });
          const values = {};
          for (const [key, x] of [['edtName', 520], ['edtDisplayName', 565]]) {
            const field = ui.addElement(dialog, 'div', { tid: tid + ';' + key, ext: { getValue: () => values[key] } });
            const input = ui.addElement(field, 'input', { attrs: { id: key } });
            input.rect = { x, y: 120, width: 40, height: 20 };
            ui.components.get(field.id).inputEl = { dom: input };
          }
          ui.page.locator = selector => ({ fill: async text => {
            values[selector.includes('edtName') ? 'edtName' : 'edtDisplayName'] = text;
          } });
          const type = ui.addElement(dialog, 'div', { tid: tid + ';cbxDataType', ext: { getValue: () => 4 } });
          for (const [key, x] of [['chbIsArray', 515], ['chbIsContainer', 565]]) {
            const field = ui.addElement(dialog, 'div', { tid: tid + ';' + key, ext: { getValue: () => !!values[key] } });
            addControl(field, tid + ';' + key + ';DisplayEl', x, 205, () => {
              values[key] = !values[key];
              if (key === 'chbIsContainer') ui.components.get(type.id).disabled = values[key];
            });
          }
          addControl(dialog, tid + ';btnApply', 570, 245, () => {
            const data = createChild(targetRoot, values.edtName, targetRoot.childNodes.length).data;
            Object.assign(data, { DisplayName: values.edtDisplayName, IsArray: !!values.chbIsArray,
              IsContainer: !!values.chbIsContainer });
            newNodes.push(data);
            gestures.push('tree-add');
            dialog.remove();
          });
          addControl(dialog, tid + ';btnCancel', 620, 245, () => dialog.remove());
        };
        addControl(form, base + ';btnAddChild', 480, 200, () => openEditor('child'));
        addControl(form, base + ';btnAddSibling', 530, 200, () => openEditor('sibling'));
      }
      if (treeSiblings) addControl(form, base + ';btnMoveUp', 440, 190, () => {
        const index = targetRoot.childNodes.indexOf(selection);
        assert.ok(index > 0);
        const previous = targetRoot.childNodes[index - 1];
        selection.data.Index--;
        previous.data.Index++;
        gestures.push('move-index');
        ui.page.waitForTimeout = async () => {
          targetRoot.childNodes.sort((a, b) => a.data.Index - b.data.Index);
          if (!gestures.includes('move-order')) gestures.push('move-order');
        };
      });
      if (jsonImport) addControl(form, base + ';btnLoadByXSD', 500, 220, () => {
        const menu = ui.addElement(ui.document.body, 'div', { className: 'x-menu' });
        addControl(menu, base + ';mniLoadByJSON', 520, 245, () => {
          menu.remove();
          const tid = wizardTid + ';JSONLoadingDialog';
          const dialog = ui.addElement(ui.document.body, 'div', { tid, className: 'x-window', ext: {} });
          let value = '';
          addControl(dialog, tid + ';pnlSource;t.br;tb-1', 535, 260, () => {
            const field = ui.addElement(dialog, 'div', { tid: tid + ';txtJSONText', ext: { getValue: () => value } });
            const textarea = ui.addElement(field, 'textarea', { attrs: { id: 'json-source' } });
            textarea.rect = { x: 550, y: 306, width: 40, height: 20 };
            ui.components.get(field.id).inputEl = { dom: textarea };
            ui.page.locator = () => ({ fill: async text => { value = text; } });
          });
          addControl(dialog, tid + ';btnApply', 570, 370, () => {
            assert.deepEqual(JSON.parse(value), { values: [{ Qty: 3, Name: 'x' }] });
            loadJson();
            draftImported = true;
            gestures.push('json');
            dialog.remove();
          });
          addControl(dialog, tid + ';btnCancel', 620, 370, () => dialog.remove());
        });
      });
      const control = addControl(form, base + ';btnAutoSync', 260, 145, () => {
        const button = ui.components.get(control.id);
        button.pressed = !button.pressed;
        gestures.push('tree_autosync');
      }, { pressed: appliedSync });
      addControl(wizard, wizardTid + ';btnDone', 240, 90, () => {
        appliedSync = ui.components.get(control.id).pressed;
        imported = draftImported;
        addedTree = newNodes;
        if (targetRoot) targetSiblings = targetRoot.childNodes.map(record => record.data.Name);
        gestures.push('done');
        close();
      });
      addControl(wizard, wizardTid + ';btnClose', 180, 90, () => { gestures.push('close'); close(); });
      return;
    }
    const makeRows = labels => Object.entries(labels).map(([name, label], index) => ({ isModel: true, data: {
      ID: fieldIds.indexOf(name), Index: index, Name: name, DisplayName: label, DataType: name === 'Item' ? 5 : 4,
      DataKind: 1, Required: false, UsageType: 0, Broken: false, ReverseBroken: false,
    } }));
    const sources = makeRows({ Item: 'Item', Qty: 'Qty', Price: 'Price' });
    const targets = makeRows(appliedLabels);
    for (const target of targets) Object.assign(target.data, targetOverrides[target.data.Name]);
    if (hasSource) sources.filter(row => appliedPairs.has(row.data.Name)).forEach(source => {
      const target = targets.find(row => row.data.Name === appliedPairs.get(source.data.Name));
      source.data.ConnectedRecord = target;
      target.data.ConnectedRecord = source;
    });
    let selected, selectedSource;
    let selectedTargets = [];
    let modifier;
    let filter = '';
    ui.page.keyboard = {
      down: async key => { modifier = key; },
      up: async key => { assert.equal(key, modifier); modifier = undefined; },
      press: async key => {
        assert.equal(key, 'Delete');
        assert.ok(targets.includes(selected));
        targets.splice(targets.indexOf(selected), 1);
        const source = selected.data.ConnectedRecord;
        if (source) source.data.ConnectedRecord = null;
        ui.components.get(auto.id).pressed = false;
        gestures.push('delete');
      },
    };
    let hiddenSourceElements = [];
    for (const [side, rows] of [['Source', sources], ['Target', targets]]) {
      if (side === 'Source' && !hasSource) continue;
      const rowElements = new Map();
      const tid = base + ';grd' + side + 'Columns';
      const ext = {
        getStore: () => {
          const visible = side === 'Target' && filter ? rows.filter(row => row.data.Name.includes(filter)) : rows;
          const store = ui.makeStore(visible, { loading: side === 'Target' && reopening && delays.reopenLoading });
          if (side === 'Target' && filter) {
            store.getData = () => ({ items: visible, getSource: () => ({ items: rows }) });
          }
          return store;
        },
        getNode: row => rowElements.get(row),
        getRecord: el => rows.find(row => rowElements.get(row) === el),
        getSelectionModel: () => ({ getSelection: () => side === 'Target' ? selectedTargets : [selectedSource].filter(Boolean) }),
      };
      const hideSource = side === 'Source' && hiddenTableSource;
      const parent = hideSource ? ui.addElement(form, 'div', { tid, ext }) : form;
      const grid = ui.addElement(parent, 'div', { tid: tid + ';tbl', ext });
      if (hideSource) {
        const panel = ui.components.get(parent.id);
        const view = ui.components.get(grid.id);
        const store = panel.getStore();
        const viewStore = hiddenSourceCollision === 'store' ? view.getStore() : store;
        panel.getStore = () => store;
        panel.getView = () => hiddenSourceCollision === 'view' ? {} : view;
        view.getStore = () => viewStore;
        hiddenSourceElements = [parent, grid];
        if (hiddenSourceCollision === 'tid') hiddenSourceElements.push(ui.addElement(parent, 'div', { tid }));
        for (const element of hiddenSourceElements) element.style.display = mode === 'table' ? 'none' : '';
      }
      rows.forEach((row, i) => {
        const target = side === 'Target';
        const tid = base + (target ? filterSelection ? ';colName_' : ';colDisplayName_' : ';colSourceName_') + row.data.Name;
        const element = addControl(grid, tid, target ? 380 : svgRetarget ? 40 : 500, 40 + i * 30, () => {
          if (target) {
            if (modifier === 'Shift') {
              const anchor = rows.indexOf(selected);
              selectedTargets = rows.slice(Math.min(i, anchor), Math.max(i, anchor) + 1);
            } else if (modifier === 'Control') {
              selectedTargets = selectedTargets.includes(row) ? selectedTargets.filter(record => record !== row)
                : [...selectedTargets, row];
            } else selectedTargets = [row];
            selected = row;
          } else selectedSource = row;
          ui.document.activeElement = element;
        });
        rowElements.set(row, element);
        cells.set(element, { row, target });
      });

    }
    if (svgRetarget) {
      const draw = ui.addElement(form, 'svg', { tid: base + ';draw' });
      draw.rect = { x: 90, y: 30, width: 280, height: 110 };
      const areas = [];
      const computedStyle = ui.globals.getComputedStyle;
      ui.globals.getComputedStyle = element => ({ ...computedStyle(element), ...element.style });
      for (const [element, { row, target }] of cells) {
        if (target || !form.contains(element) || !row.data.ConnectedRecord) continue;
        const to = [...cells].find(([el, cell]) => form.contains(el) && cell.row === row.data.ConnectedRecord)[0];
        const fromY = element.rect.y + 10, toY = to.rect.y + 10;
        const recorded = mappingLiveLayout.draws[0].svgs[0].paths;
        const horizontal = fromY === toY;
        const line = recorded[horizontal ? 8 : 4];
        const area = recorded[horizontal ? 14 : 12];
        const y = horizontal ? 166.5 : 70.5;
        const slope = horizontal ? 0 : 48;
        const scaleY = horizontal ? 1 : (toY - fromY) / slope;
        const path = ui.addElement(draw, 'path', { attrs: { d: line.d } });
        path.rect = { x: 90, y: Math.min(fromY, toY) - 5, width: 280, height: Math.abs(toY - fromY) + 10 };
        path.getTotalLength = () => 100;
        path.getPointAtLength = x => ({ x, y: y + slope * Math.max(0, Math.min(1, (x - 20) / 60)) });
        path.getScreenCTM = () => ({ a: 2.8, b: 0, c: 0, d: scaleY, e: 90, f: fromY - scaleY * y });
        const arrow = ui.addElement(draw, 'path');
        arrow.rect = { x: 366, y: toY - 6, width: 10, height: 12 };
        to.rect.height = 24;
        const reveal = x => {
          assert.ok(x < 188 || x > 272, 'Selection must avoid the delete button at 35–65% of the connector');
          if ([...handles.keys()].some(el => draw.contains(el))) return;
          const handle = ui.addElement(draw, 'path');
          handle.rect = { x: 366, y: toY - 4, width: 8, height: 8 };
          handles.set(handle, { row, endpoint: true, height: toY });
          gestures.push('select-link');
        };
        handlers.set(path, reveal);
        areas.push(() => {
          const addArea = capture => {
            const hit = ui.addElement(draw, 'path', { attrs: { d: capture.d } });
            hit.rect = path.rect;
            hit.getScreenCTM = path.getScreenCTM;
            Object.assign(hit.style, capture.style);
            handlers.set(hit, reveal);
          };
          if (svgHit !== 'line') addArea(svgHit === 'foreign' ? recorded[10] : area);
          if (svgHit === 'duplicate') addArea(area);
        });
      }
      areas.forEach(add => add());
      ui.document.elementsFromPoint = (x, y) => [...draw.querySelectorAll('path')].reverse().filter(path => {
        const rect = path.getBoundingClientRect();
        return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
      });
    }
    for (const [name, x] of [['links', 160], ['table', 220]]) {
      addControl(form, base + ';rb' + (name === 'links' ? 'Links' : 'Table'), x, svgRetarget ? 10 : 40,
        () => {
          gestures.push(name);
          mode = name;
          for (const element of hiddenSourceElements) element.style.display = mode === 'table' ? 'none' : '';
        }, { getValue: () => mode === name });
    }
    const openEditor = operation => {
      if (operation !== 'edit') gestures.push(operation + '-editor');
      const dialog = ui.addElement(ui.document.body, 'div', { tid: 'EditTuneColumnDefForm', className: 'x-window',
        ext: { Controller: { Records: operation === 'add' ? [] : [selected] } } });
      let value = operation === 'add' ? '' : selected.data.DisplayName;
      let technical = operation === 'add' ? '' : selected.data.Name + (operation === 'clone' ? '2' : '');
      const name = ui.addElement(dialog, 'div', { tid: 'EditTuneColumnDefForm;edtName',
        ext: { getValue: () => technical } });
      name.rect = { x: 510, y: 120, width: 40, height: 20 };
      const field = ui.addElement(dialog, 'div', { tid: 'EditTuneColumnDefForm;edtDisplayName',
        ext: { getValue: () => value } });
      const input = ui.addElement(field, 'input', { attrs: { id: 'target-label' } });
      input.rect = { x: 530, y: 140, width: 40, height: 20 };
      ui.components.get(field.id).inputEl = { dom: input };
      const nameInput = ui.addElement(name, 'input', { attrs: { id: 'target-name' } });
      nameInput.rect = name.rect;
      ui.components.get(name.id).inputEl = { dom: nameInput };
      for (const [key, val] of [['cbxDataType', 4], ['cbxDataKind', 1], ['cbxUsageType', 0]])
        ui.addElement(dialog, 'div', { tid: 'EditTuneColumnDefForm;' + key, ext: { getValue: () => val } });
      ui.page.locator = selector => ({ fill: async label => {
        if (selector.includes('target-name')) technical = label;
        else value = label;
      } });
      addControl(dialog, 'EditTuneColumnDefForm;btnApply', 570, 190, () => {
        if (operation === 'edit') selected.data.DisplayName = value;
        else {
          if (!fieldIds.includes(technical)) fieldIds.push(technical);
          targets.push(...makeRows({ [technical]: value }));
        }
        gestures.push(operation);
        dialog.remove();
        maskFor(wizard, delays.edit);
      });
      addControl(dialog, 'EditTuneColumnDefForm;btnCancel', 620, 190, () => {
        gestures.push('cancel-editor');
        dialog.remove();
      });
    };
    addControl(form, base + ';btnEditMappingColumn', 330, 120, () => openEditor('edit'));
    addControl(form, base + ';btnAddMappingColumn', 480, 160, () => openEditor('add'));
    addControl(form, base + ';btnCloneMappingColumn', 530, 160, () => openEditor('clone'));
    const auto = addControl(form, base + ';btnAutoSyncThroughColumns', 260, 145, () => {
      const component = ui.components.get(auto.id);
      component.pressed = !component.pressed;
      gestures.push('autosync');
    }, { pressed: appliedSync });
    addControl(form, base + ';btnCreateMapping', 480, 210, () => {
      assert.ok(sources.includes(selectedSource));
      assert.ok(!selectedSource.data.ConnectedRecord);
      const output = { isModel: true, data: { ...selectedSource.data, ConnectedRecord: selectedSource } };
      selectedSource.data.ConnectedRecord = output;
      targets.push(output);
      gestures.push('create');
    });
    addControl(form, base + ';btnCreateMappingToAll', 480, 250, () => {
      gestures.push('bulk-prompt');
      const dialog = ui.addElement(ui.document.body, 'div', { tid: 'msgbox', className: 'x-window' });
      ui.addElement(dialog, 'div', { tid: 'msgbox;cnt;cnt',
        text: 'Вы действительно хотите создать выходные столбцы для всех входных?' });
      addControl(dialog, 'msgbox;tlb;yes', 520, 285, () => {
        for (const source of sources.filter(row => !row.data.ConnectedRecord)) {
          const output = { isModel: true, data: { ...source.data, ConnectedRecord: source } };
          source.data.ConnectedRecord = output;
          targets.push(output);
        }
        gestures.push('yes');
        dialog.remove();
      }, { text: 'Да' }).textContent = 'Да';
      addControl(dialog, 'msgbox;tlb;no', 570, 285, () => {
        gestures.push('no');
        dialog.remove();
      }).textContent = 'Нет';
    });
    if (filterSelection) {
      const field = ui.addElement(form, 'div', { tid: base + ';TargetFilter', ext: { getValue: () => filter } });
      const entry = ui.addElement(field, 'input', { attrs: { id: 'target-filter' } });
      entry.rect = { x: 540, y: 180, width: 40, height: 20 };
      ui.components.get(field.id).inputEl = { dom: entry };
      ui.page.locator = () => ({ fill: async value => { filter = value; gestures.push('filter'); } });
      addControl(field, base + ';TargetFilter;trg_ClearFilterTrigger', 595, 180, () => {
        filter = '';
        gestures.push('clear-filter');
      });
    }
    addControl(form, base + ';btnClearLinks', 260, 185, () => {
      gestures.push('clear');
      [...sources, ...targets].forEach(row => { row.data.ConnectedRecord = null; });
    });
    addControl(form, base + ';btnResortLinks', 430, 250, () => {
      targets.sort((a, b) => sources.indexOf(a.data.ConnectedRecord) - sources.indexOf(b.data.ConnectedRecord));
      gestures.push('resort');
    });
    addControl(form, base + ';btnAutoLink', 260, 210, () => {
      gestures.push('autolink');
      if (delays.autoLink) {
        maskFor(wizard, delays.autoLink);
        return;
      }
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
    addControl(wizard, wizardTid + ';btnClose', 180, 90, requestClose);
    addControl(wizard, wizardTid + ';btnDone', 240, 90, () => {
      gestures.push('done');
      appliedSync = ui.components.get(auto.id).pressed;
      appliedPairs = new Map(sources.filter(row => row.data.ConnectedRecord)
        .map(row => [row.data.Name, row.data.ConnectedRecord.data.Name]));
      appliedLabels = Object.fromEntries(targets.map(r => [r.data.Name, r.data.DisplayName]));
      close();
    });
  };
  handlers.set(socket, open);
  let pointed, from;
  ui.page.mouse = {
    click: async (x, y) => {
      const handler = handlers.get(ui.document.elementFromPoint(x, y));
      assert.ok(handler, 'click must target an owned control');
      handler(x);
    },
    move: async (x, y) => {
      const element = ui.document.elementFromPoint(x, y);
      pointed = cells.get(element) ?? handles.get(element);
    },
    down: async () => {
      if (svgRetarget) gestures.push('mouse-down');
      from = pointed;
    },
    up: async () => {
      if (from && !from.target && pointed?.target) {
        const old = from.row.data.ConnectedRecord;
        const source = from.row, target = pointed.row;
        if (old) old.data.ConnectedRecord = null;
        source.data.ConnectedRecord = null;
        const connect = () => {
          target.data.ConnectedRecord = source;
          source.data.ConnectedRecord = target;
        };
        if (from.endpoint) {
          ui.page.waitForTimeout = async () => connect();
          gestures.push('drag-endpoint');
        } else {
          connect();
          gestures.push('drag-pair');
        }
      }
      from = null;
    },
  };
  return { ...ui, gestures };
}

function addOutputFixture(afterClick = () => {}) {
  const ui = fixture();
  const first = ui.addPort('script', 'first', 'Output_Data-0', 1, 1);
  first.parent.FLocked = false;
  first.parent.data = { Status: 2 };
  first.data = {};
  const button = ui.addPort('script', null, 'Output_Add', 1, 10);
  const graph = ui.controller.FController.FDiagram.FmxGraph;
  const drawing = graph.view.getState(button.FCell).shape.node;
  drawing.rect.x += 120;
  let clicks = 0;
  ui.page.mouse = { click: async (x, y) => {
    assert.equal(ui.document.elementFromPoint(x, y), drawing);
    assert.equal(++clicks, 1);
    const newPort = ui.addPort('script', 'added', 'Output_Data-1', 1, 1);
    newPort.data = {};
    graph.view.getState(newPort.FCell).shape.node.rect.x += 60;
    afterClick();
  } };
  const args = { node_id: 'script', expected_output_count: 1 };
  const addOutput = fields => ui.run('dock_canvas_ports_add_output', { ...args, ...fields });
  return { ...ui, addOutput, clicks: () => clicks };
}

test('SCNC-80 clicks Output_Add once and confirms one new native table output', async () => {
  const ui = addOutputFixture();
  const result = await ui.addOutput();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.port_id, 'added');
  assert.equal(result.output.suffix, 'Output_Data-1');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(await ui.addOutput(), result);
  const stale = await ui.addOutput({ operation_id: 'stale-add' });
  assert.equal(stale.status, 'NOT_APPLIED');
  assert.equal(ui.clicks(), 1);
});

test('SCNC-80 adds an output on selected writable nodes, including active nodes', async t => {
  for (const [label, status] of [['inactive', 2], ['active', 4]]) {
    await t.test(label, async () => {
      const ui = addOutputFixture(() => { owner.data.Status = 2; });
      const { FmxGraph: graph, FNodes } = ui.controller.FController.FDiagram;
      const [owner] = FNodes.FCollection;
      owner.data.Status = status;
      graph.getSelectionCells = () => [owner.FCell];
      const result = await ui.addOutput();
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.port_id, 'added');
      assert.equal(ui.clicks(), 1);
    });
  }
});

test('SCNC-80 refuses to add an output on locked or read-only active nodes', async t => {
  for (const [label, readOnly] of [['locked', false], ['read-only', true]]) {
    await t.test(label, async () => {
      const ui = addOutputFixture();
      const model = ui.controller.FController;
      const [owner] = model.FDiagram.FNodes.FCollection;
      owner.data.Status = 4;
      owner.FLocked = !readOnly;
      model.ReadOnly = readOnly;
      const result = await ui.addOutput();
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, false);
      assert.equal(ui.clicks(), 0);
    });
  }
});

test('SCNC-80 adds an output only when the port inventory has room', async t => {
  for (const count of [799, 800]) await t.test(`with ${count} ports including Output_Add`, async () => {
    const ui = addOutputFixture();
    for (let index = 0; index < count - 2; index++) {
      ui.addPort('consumer', 'input-' + index, 'Input_Data-' + index, 0, 1);
    }
    const result = await ui.addOutput();
    const fits = count === 799;
    assert.equal(result.status, fits ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, fits);
    assert.equal(ui.clicks(), fits ? 1 : 0);
    const inventory = await ui.run('dock_canvas_ports_read', { operation_id: 'inspect-after-add' });
    assert.equal(inventory.status, 'SUCCEEDED', JSON.stringify(inventory));
    assert.equal(inventory.output.ports.length, 800);
  });
});

test('SCNC-89 switches the layer with a valid order link', async () => {
  const ui = serviceLayerFixture();
  addServiceLink(ui, 'order');
  const before = await ui.run('dock_canvas_ports_read', { operation_id: 'before' });
  assert.equal(before.status, 'SUCCEEDED');
  const result = await ui.toggle();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.enabled, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(ui.clicks(), 1);
  const after = await ui.run('dock_canvas_ports_read', { operation_id: 'after' });
  assert.equal(after.status, 'SUCCEEDED');
  assert.deepEqual(after.output, before.output);
});

for (const layer of ['parents', 'references']) {
  test(`SCNC-89 shows and hides both ${layer} endpoints with one click per transition`, async () => {
    const ui = serviceLayerFixture(() => {
      for (const drawing of drawings) drawing.style.visibility = ui.native.pressed ? '' : 'hidden';
    }, { layer });
    const other = layer === 'parents' ? 'references' : 'parents';
    addServiceLink(ui, 'inheritance', { layer: other, prefix: 'other-' });
    addServiceLink(ui, 'order', { prefix: 'order-' });
    const link = addServiceLink(ui, 'inheritance', { layer });
    const endpoints = serviceDrawings(ui, link);
    const drawings = [...endpoints, inheritanceDrawing(ui, link)];
    for (const drawing of drawings) {
      drawing.style.visibility = 'hidden';
      ui.addElement(drawing, 'image', { attrs: { href: 'images/inheritance_port.svg' } });
    }
    const read = operation_id => ui.run('dock_canvas_ports_read', { operation_id });
    const before = await read('before');
    assert.equal(before.status, 'SUCCEEDED');
    assert.deepEqual(before.output.ports.slice(-2).map(port => [port.visible, port.suffix]), [[false, null], [false, null]]);
    const shown = await ui.toggle(true);
    assert.equal(shown.status, 'SUCCEEDED', JSON.stringify(shown));
    assert.equal(shown.output.package_saved, false);
    assert.equal(ui.native.pressed, true);
    assert.equal(ui.clicks(), 1);
    const after = await read('shown');
    assert.deepEqual(after.output.links, before.output.links);
    assert.deepEqual(after.output.ports.slice(0, -2), before.output.ports.slice(0, -2));
    assert.deepEqual(after.output.ports.slice(-2).map(port => [port.visible, port.suffix]),
      [[true, 'Output_Inheritance'], [true, 'Input_Inheritance']]);

    const hidden = await ui.toggle(false, 'hide');
    assert.equal(hidden.status, 'SUCCEEDED', JSON.stringify(hidden));
    assert.equal(ui.native.pressed, false);
    assert.equal(ui.clicks(), 2);
    assert.deepEqual((await read('hidden')).output, before.output);
  });
}

for (const ownership of ['unknown layer', 'endpoint shared between layers']) {
  test(`SCNC-89 refuses ${ownership} before clicking`, async () => {
    const ui = serviceLayerFixture();
    const link = addServiceLink(ui, 'inheritance');
    if (ownership === 'unknown layer') {
      const { FNodes } = ui.controller.FController.FDiagram;
      const owner = FNodes.FCollection.find(node => node.FCell === link.FTargetPort.FCell.parent);
      Object.setPrototypeOf(owner, Object.prototype);
    } else {
      const other = addServiceLink(ui, 'inheritance', { layer: 'parents', prefix: 'other-' });
      other.FSourcePort = link.FSourcePort;
      other.FCell.source = link.FCell.source;
      link.FCell.source.edges.push(other.FCell);
    }
    const result = await ui.toggle();
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(ui.clicks(), 0);
  });
}

for (const effect of ['hidden inheritance line', 'only one endpoint', 'changed parents drawing', 'changed order drawing', 'changed data drawing']) {
  test(`SCNC-89 reports AMBIGUOUS without retry for ${effect}`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = serviceLayerFixture(() => {
      endpoints[0].style.visibility = '';
      if (effect === 'only one endpoint') return;
      endpoints[1].style.visibility = '';
      if (effect === 'hidden inheritance line') return;
      line.style.visibility = '';
      otherDrawings[effect].style.visibility = 'hidden';
    });
    const link = addServiceLink(ui, 'inheritance');
    const endpoints = serviceDrawings(ui, link);
    const line = inheritanceDrawing(ui, link);
    for (const drawing of [...endpoints, line]) drawing.style.visibility = 'hidden';
    const { FLinks } = ui.controller.FController.FDiagram;
    const otherDrawings = {
      'changed data drawing': serviceDrawings(ui, FLinks.FCollection[0])[0],
      'changed parents drawing': serviceDrawings(ui,
        addServiceLink(ui, 'inheritance', { layer: 'parents', prefix: 'other-' }))[0],
      'changed order drawing': serviceDrawings(ui, addServiceLink(ui, 'order', { prefix: 'order-' }))[0],
    };
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await ui.toggle();
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_SERVICE_VISIBILITY_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.deepEqual(await ui.toggle(), result);
    assert.equal(ui.clicks(), 1);
  });
}

for (const kind of ['order', 'inheritance']) {
  test(`SCNC-80 adds one output with a valid ${kind} link`, async () => {
    const ui = addOutputFixture();
    addServiceLink(ui, kind);
    ui.link('data', ui.addPort('source', 'out', 'Output_Data-0', 1, 1),
      ui.addPort('consumer', 'in', 'Input_Data-0', 0, 1));
    const before = await ui.run('dock_canvas_ports_read', { operation_id: 'before' });
    assert.equal(before.status, 'SUCCEEDED');
    const result = await ui.addOutput();
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.port_id, 'added');
    assert.equal(result.output.package_saved, false);
    assert.equal(ui.clicks(), 1);
    const after = await ui.run('dock_canvas_ports_read', { operation_id: 'after' });
    assert.equal(after.status, 'SUCCEEDED');
    assert.deepEqual(after.output.links, before.output.links);
    assert.equal(after.output.ports.length, before.output.ports.length + 1);
    assert.deepEqual(after.output.ports.filter(port => port.port_id !== 'added'), before.output.ports);
  });
}

for (const [operation, create, invoke] of [
  ['layer toggle', serviceLayerFixture, ui => ui.toggle()],
  ['Output_Add', addOutputFixture, ui => ui.addOutput()],
]) {
  for (const [defect, kind, corrupt] of [
    ['foreign order owner', 'order', (_, link) => { link.FSourcePort.parent = { ...link.FSourcePort.parent }; }],
    ['unknown inheritance port', 'inheritance', (_, link) => { Object.setPrototypeOf(link.FTargetPort, {}); }],
    ['ambiguous inheritance owner cell', 'inheritance', (ui, link) => {
      const { FNodes } = ui.controller.FController.FDiagram;
      FNodes.FCollection.push({
        FGuid: 'ambiguous', FPorts: [], FCell: link.FTargetPort.FCell.parent,
      });
    }],
  ]) {
    test(`${operation} refuses ${defect} before any click`, async () => {
      const ui = create();
      corrupt(ui, addServiceLink(ui, kind));
      const result = await invoke(ui);
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, false);
      assert.equal(ui.clicks(), 0);
    });
  }

  for (const [kind, endpoint] of [['order', 'FSourcePort'], ['inheritance', 'FTargetPort']]) {
    test(`${operation} reports AMBIGUOUS after replacement of ${kind} ${endpoint}`, async () => {
      const ui = create(() => {
        const port = link[endpoint];
        const replacement = Object.assign(Object.create(Object.getPrototypeOf(port)), port);
        link[endpoint] = replacement;
        if (kind === 'order') port.parent.FOrderOutputPort = replacement;
      });
      const link = addServiceLink(ui, kind);
      const result = await invoke(ui);
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.effect_possible, true);
      assert.deepEqual(await invoke(ui), result);
      assert.equal(ui.clicks(), 1);
    });
  }
}

for (const scenario of ['redrawn Output_Add', 'own hit', 'foreign hit', 'ambiguous hit', 'changed prior binding']) {
  test(`SCNC-80 alternate SVG with ${scenario}`, async t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const ui = fixture();
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const first = ui.addPort('script', 'first', 'Output_Data-0', 1, 1);
    first.parent.FLocked = false;
    first.parent.data = { Status: 2 };
    first.data = {};
    const button = ui.addPort('script', null, 'Output_Add', 1, 10);
    const graph = ui.controller.FController.FDiagram.FmxGraph;
    const drawing = graph.view.getState(button.FCell).shape.node;
    graph.container.scrollLeft = 17;
    graph.container.scrollTop = 13;
    drawing.rect.x += 120;
    let clicks = 0;
    ui.page.mouse = { click: async (x, y) => {
      assert.equal(ui.document.elementFromPoint(x, y), drawing);
      assert.equal(++clicks, 1);
      const newPort = ui.addPort('script', 'added', 'Output_Data-7', 1, 1);
      newPort.data = {};
      const state = graph.view.getState(newPort.FCell);
      const tagged = state.shape.node;
      tagged.rect.x += 60;
      const alternate = ui.addElement(graph.container, 'svg');
      alternate.rect = { ...tagged.rect };
      state.shape.node = alternate;
      if (scenario === 'ambiguous hit') {
        const duplicate = ui.addElement(graph.container, 'svg', {
          tid: tagged.getAttribute('data-tid').replace(/-7$/, '-8'),
        });
        duplicate.rect = { ...tagged.rect };
      }
      if (scenario === 'changed prior binding') first.data = {};
      if (scenario === 'redrawn Output_Add') {
        const redraw = ui.addElement(graph.container, 'g');
        redraw.rect = { ...drawing.rect };
        graph.view.getState(button.FCell).shape.node = redraw;
      }
      graph.getCellAt = (localX, localY) => {
        if (localX === 197 && localY === 27) return button.FCell;
        if (localX === 137 && localY === 27) return scenario === 'foreign hit' ? first.FCell : newPort.FCell;
        return null;
      };
    } };
    const args = { node_id: 'script', expected_output_count: 1 };
    const result = await ui.run('dock_canvas_ports_add_output', args);
    if (scenario === 'own hit' || scenario === 'redrawn Output_Add') {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.port_id, 'added');
      assert.equal(result.output.suffix, 'Output_Data-7');
      assert.equal(result.output.package_saved, false);
    } else {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.effect_possible, true);
    }
    assert.deepEqual(await ui.run('dock_canvas_ports_add_output', args), result);
    assert.equal(clicks, 1);
  });
}

test('SCNC-75 retains the ordered Ctrl selection when a port click drops the node', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const ui = fixture();
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const port = ui.addPort('script', 'table', 'Output_Data-0', 1, 1);
  const { FmxGraph: graph } = ui.controller.FController.FDiagram;
  const root = graph.container;
  root.rect = { x: 10, y: 10, width: 350, height: 150 };
  root.scrollLeft = 8;
  root.scrollTop = 4;
  const nodeShape = ui.addElement(root, 'g', { tid: 'MF;TF-1;Graph;script' });
  nodeShape.rect = { x: 150, y: 20, width: 56, height: 56 };
  const portShape = graph.view.getState(port.FCell).shape.node;
  portShape.rect = { x: 200, y: 20, width: 14, height: 18 };
  const controls = ui.addElement(root, 'g', { tid: 'MF;TF-1;Graph;script;NodesControls' });
  controls.rect = { x: 163, y: 33, width: 30, height: 30 };
  controls.style.display = 'none';
  const portCover = ui.addElement(root, 'g', { tid: 'MF;TF-1;Graph;script;NodesControls;Vertex' });
  portCover.rect = { x: 203, y: 24, width: 8, height: 10 };
  portCover.style.display = 'none';
  const getState = graph.view.getState;
  graph.view.getState = cell => cell === port.parent.FCell ? { shape: { node: nodeShape } } : getState(cell);
  graph.getCellAt = (x, y) => {
    const drawing = ui.document.elementFromPoint(x + root.rect.x - root.scrollLeft, y + root.rect.y - root.scrollTop);
    if (drawing === portShape) return port.FCell;
    if (drawing === nodeShape || drawing === controls) return port.parent.FCell;
    return null;
  };
  let modifier, selection = [];
  graph.getSelectionCells = () => selection;
  const repairs = [];
  graph.setSelectionCells = cells => {
    repairs.push([...cells]);
    selection = [...cells];
  };
  ui.page.keyboard = {
    down: async key => { modifier = key; },
    up: async key => { assert.equal(key, modifier); modifier = undefined; },
  };
  const gestures = [];
  ui.page.mouse = { click: async (x, y) => {
    const drawing = ui.document.elementFromPoint(x, y);
    assert.ok([nodeShape, portShape, root].includes(drawing));
    const kind = drawing === portShape ? 'port' : drawing === nodeShape ? 'node' : 'canvas';
    gestures.push([kind, modifier]);
    if (drawing === root) {
      selection = [];
      controls.style.display = 'none';
      portCover.style.display = 'none';
      return;
    }
    const cell = kind === 'port' ? port.FCell : port.parent.FCell;
    // Studio 7.4.2 can replace the selected node even when Ctrl is held on the port.
    selection = modifier === 'Control' && kind === 'node' ? [...selection, cell] : [cell];
    controls.style.display = '';
    portCover.style.display = kind === 'node' ? '' : 'none';
  } };
  const args = { node_id: 'script', port_id: 'table', modifier: 'Control' };
  const first = await ui.run('dock_canvas_ports_select', { ...args, order: 'port_then_node' });
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first));
  assert.deepEqual(first.output.selection, ['port', 'node']);
  assert.deepEqual(gestures.splice(0), [['port', undefined], ['node', 'Control']]);
  assert.deepEqual(repairs, []);
  const second = await ui.run('dock_canvas_ports_select', { ...args, order: 'node_then_port', operation_id: 'select-reverse' });
  assert.equal(second.status, 'SUCCEEDED', JSON.stringify(second));
  assert.deepEqual(second.output.selection, ['node', 'port']);
  assert.deepEqual(gestures.splice(0), [['node', undefined], ['port', 'Control']]);
  assert.deepEqual(repairs.splice(0), [[port.parent.FCell, port.FCell]]);

  controls.rect = { ...nodeShape.rect };
  const covered = await ui.run('dock_canvas_ports_select', { ...args, order: 'node_then_port', operation_id: 'select-covered' });
  assert.equal(covered.status, 'SUCCEEDED', JSON.stringify(covered));
  assert.deepEqual(covered.output.selection, ['node', 'port']);
  assert.deepEqual(gestures, [['canvas', undefined], ['node', undefined], ['port', 'Control']]);
  assert.deepEqual(repairs, [[port.parent.FCell, port.FCell]]);
  assert.equal(modifier, undefined);
});
