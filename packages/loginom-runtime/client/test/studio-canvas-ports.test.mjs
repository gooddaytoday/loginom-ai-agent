import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const tool = 'dock_canvas_ports_read';

function fixture(options) {
  const ui = createStudioFixture(options);
  ui.page.evaluate = async expression => structuredClone(await runInNewContext(expression, { ...ui.globals, Date }));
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
    const edge = { FGuid: id, FSourcePort: source, FTargetPort: target, FCell };
    links.push(edge);
    source.FCell.edges.push(FCell);
    target.FCell.edges.push(FCell);
    return edge;
  }
  const runtime = createActionRuntime({
    ...ui.workspaceContext,
    pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date })(ui.page),
  });
  const run = (fields = {}) => {
    const op = findStudioOp(tool);
    assert.ok(op, 'operation must be registered in Dock');
    return runtime.runStudioOp(op, {
      operation_id: 'ports-1', document_id: 'doc-1', workflow_id: 'wf-1', ...fields,
    });
  };
  return { ...ui, graph, nodes, links, addPort, link, run };
}

test('SCNC-73,76,91,92 reads current sockets, both fan-out edges and zero distinctly from an absent count', async () => {
  const ui = fixture({ readOnly: true });
  const output = ui.addPort('source', 'out', 'Output_Data-0', 1, 1, 0);
  ui.addPort('source', 'tree', 'Output_Tree-0', 1, 2);
  ui.link('edge-a', output, ui.addPort('first', 'in-a', 'Input_Data-0', 0, 1));
  ui.link('edge-b', output, ui.addPort('second', 'in-b', 'Input_Data-2', 0, 1));
  ui.addPort('second', null, 'Input_Add', 0, 10);
  const before = structuredClone({ nodes: ui.nodes, links: ui.links });
  const result = await ui.run();
  assert.equal(findStudioOp(tool).mutates_package, false);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual({ nodes: ui.nodes, links: ui.links }, before);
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
  const drawing = ui.graph.view.getState(output.FCell).shape.node;
  ui.addElement(drawing, 'image', { attrs: { href: 'images/output_table_active_no_automapping.svg' } });
  const normal = ui.addPort('source', 'normal', 'Output_Data-1', 1, 1);
  const normalDrawing = ui.graph.view.getState(normal.FCell).shape.node;
  ui.addElement(normalDrawing, 'image', { attrs: { href: 'images/output_table_active.svg' } });
  ui.globals.bg.UserStorage = { getItem: key => key === 'ShowItemCount' ? 'false' : null };
  const result = await ui.run();
  assert.equal(result.output.count_preference, false);
  assert.deepEqual(result.output.ports.map(port => port.autosync_off_marker), [true, false]);
});

test('Reads the canvas after a completed drag leaves FDraggedNode behind', async () => {
  const ui = fixture();
  ui.controller.FController.FDraggedNode = {};
  const result = await ui.run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
});

function addOrderPort(ui, type) {
  const output = type === 1;
  const port = ui.addPort('node', output ? 'order-out' : 'order-in', output ? 'Output_Order' : 'Input_Order', type, 9);
  const node = port.parent;
  node.FPorts[0].FCollection.pop();
  node[output ? 'FOrderOutputPort' : 'FOrderInputPort'] = port;
  Object.assign(port, { data: {}, IsSource: output, IsTarget: !output });
  return port;
}

for (const visible of [true, false]) {
  test(`Reads unlinked order ports outside FPorts when ${visible ? 'visible' : 'hidden'}`, async () => {
    const ui = fixture();
    for (const type of [1, 0]) {
      const port = addOrderPort(ui, type);
      if (!visible) ui.graph.view.getState(port.FCell).shape.node.style.display = 'none';
    }
    const result = await ui.run();
    assert.equal(result.status, 'SUCCEEDED');
    assert.deepEqual(result.output.links, []);
    assert.deepEqual(result.output.ports.map(({ port_id, direction, subtype, visible }) =>
      [port_id, direction, subtype, visible]), [
      ['order-out', 'output', 9, visible], ['order-in', 'input', 9, visible],
    ]);
  });
}

function addServiceLink(ui, kind) {
  const subtype = kind === 'order' ? 9 : 0;
  const source = ui.addPort('base', 'service-out', null, 1, subtype);
  const target = ui.addPort('derived', 'service-in', null, 0, subtype);
  for (const port of [source, target]) port.parent.FPorts[0].FCollection.pop();
  const link = ui.link('service', source, target);
  if (kind === 'order') {
    source.parent.FOrderOutputPort = source;
    target.parent.FOrderInputPort = target;
    source.data = {};
    target.data = {};
    source.IsSource = target.IsTarget = true;
  } else {
    class InheritanceLink {}
    class InheritancePort {}
    ui.globals.mx = { link: { InheritanceLink } };
    Object.setPrototypeOf(link, InheritanceLink.prototype);
    for (const port of [source, target]) {
      Object.setPrototypeOf(port, InheritancePort.prototype);
      delete port.parent;
      delete port.FType;
      delete port.FSubType;
    }
  }
  return link;
}

for (const [kind, subtype] of [['order', 9], ['inheritance', 0]]) {
  test(`Reads both ${kind} endpoints outside FPorts`, async () => {
    const ui = fixture();
    addServiceLink(ui, kind);
    const result = await ui.run();
    assert.equal(result.status, 'SUCCEEDED');
    assert.deepEqual(result.output.links, [{
      link_id: 'service', source_node_id: 'base', source_port_id: 'service-out',
      target_node_id: 'derived', target_port_id: 'service-in',
    }]);
    assert.deepEqual(result.output.ports.map(({ node_id, port_id, direction, subtype }) =>
      [node_id, port_id, direction, subtype]), [
      ['base', 'service-out', 'output', subtype], ['derived', 'service-in', 'input', subtype],
    ]);
  });
}

for (const [reason, configure] of [
  ['an invalid unlinked order input', ui => { addOrderPort(ui, 0).IsTarget = false; }],
  ['an invalid order target', ui => {
    const { FTargetPort: target } = addServiceLink(ui, 'order');
    target.parent.FOrderInputPort = { ...target };
  }],
  ['an invalid inheritance source owner', ui => {
    addServiceLink(ui, 'inheritance').FSourcePort.FCell.parent = {};
  }],
  ['an unknown inheritance link type', ui => {
    Object.setPrototypeOf(addServiceLink(ui, 'inheritance'), class UnknownLink {}.prototype);
  }],
  ['a duplicate node ID', ui => {
    ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
    ui.nodes.push({ ...ui.nodes[0] });
  }],
  ['a duplicate port ID within one node', ui => {
    ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
    ui.addPort('source', 'out', 'Output_Data-1', 1, 1);
  }],
  ['a duplicate link ID', ui => {
    addServiceLink(ui, 'order');
    const { FGuid, FSourcePort, FTargetPort } = ui.links[0];
    ui.link(FGuid, FSourcePort, FTargetPort);
  }],
  ['a foreign dialog', ui => ui.showErrorDialog()],
  ['an open menu', ui => ui.addElement(ui.document.body, 'div', { className: 'x-menu' })],
  ['an active graph gesture', ui => { ui.graph.isMouseDown = true; }],
  ['an active node drag', ui => {
    ui.controller.FController.FDraggedNode = {};
    ui.controller.FController.FDraggingOverGraph = true;
  }],
]) {
  test(`Declines to read with ${reason}`, async () => {
    const ui = fixture();
    configure(ui);
    const result = await ui.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'CANVAS_PORTS_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
  });
}

test('Waits for a blocking mask to clear before reading the graph', async () => {
  const ui = fixture();
  const mask = ui.addElement(ui.document.body, 'div', { className: 'x-mask' });
  let waits = 0;
  ui.page.waitForTimeout = async () => {
    waits++;
    ui.addPort('source', 'out', 'Output_Data-0', 1, 1);
    mask.remove();
  };
  const result = await ui.run();
  assert.equal(waits, 1);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.ports[0].port_id, 'out');
});

test('Rejects mismatched preparation and receipt identities', async () => {
  const ui = fixture();
  const op = findStudioOp(tool);
  assert.ok(op);
  const parameters = { document_id: 'doc-1', workflow_id: 'wf-1' };
  const result = await ui.run();
  assert.equal(result.status, 'SUCCEEDED');
  for (const key of Object.keys(parameters)) {
    await assert.rejects(ui.run({ [key]: 'other' }), /matching prepared Studio scenario/);
    const foreign = { ...result, output: { ...result.output, [key]: 'other' } };
    assert.throws(() => op.validateReceipt({ parameters }, foreign), /belongs to a different scenario/);
  }
});
