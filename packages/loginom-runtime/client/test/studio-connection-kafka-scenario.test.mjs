import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

test('Kafka scenario proof requires the bound read-only address and exact reciprocal ports', async () => {
  const operation = findStudioOp('dock_connection_kafka_scenario');
  assert.ok(operation, 'Kafka scenario must be registered in the connections-services domain');
  const { workspaceContext } = createStudioFixture();
  const admitted = operation.prepare({
    operation_id: 'verify-link', document_id: 'doc-1', workflow_id: 'wf-1', action: 'inspect',
    source_node_id: 'source', target_node_id: 'target', consumer: 'export',
    connection_id: '11111111-1111-4111-8111-111111111111', brokers: 'kafka.example.invalid:9092',
  }, workspaceContext);
  assert.equal(Object.hasOwn(admitted.parameters, 'brokers'), false);
  const { kafkaPortProof, kafkaAddressProof } = await import('../lib/studio-ops/connection-kafka-scenario-browser.mjs');
  const source = { FCell: {} }, target = { FCell: {} };
  const output = { FCell: { parent: source.FCell }, parent: source, FType: 1, FSubType: 6, FPortIndex: 0 };
  const input = { FCell: { parent: target.FCell }, parent: target, FType: 0, FSubType: 6, FPortIndex: 0 };
  const edge = { FSourcePort: output, FTargetPort: input, FCell: { source: output.FCell, target: input.FCell } };
  const sourceTid = 'source;Output_Connection-0', targetTid = 'target;Input_Connection-0';
  assert.equal(kafkaPortProof(source, target, output, input, sourceTid, targetTid, edge), true);
  assert.equal(kafkaPortProof(source, target, output, input, sourceTid, 'target;Input_Data-1', edge), false);
  assert.equal(kafkaPortProof(source, target, output, input, sourceTid, targetTid, { ...edge, FCell: {} }), false);
  const address = 'kafka.example.invalid:9092';
  assert.equal(kafkaAddressProof({ readOnly: true, disabled: true, getValue: () => address }, address), true);
  assert.equal(kafkaAddressProof({ readOnly: true, disabled: true, getValue: () => 'Нет подключения' }, address), false);
  assert.equal(kafkaAddressProof({ readOnly: false, disabled: true, getValue: () => address }, address), false);
});

test('export inspection advances to the parameter page and verifies the address before discarding', async () => {
  const fixture = scenarioFixture();
  const result = await fixture.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, {
    link_id: 'edge-kafka', input_port: 'Input_Connection-0', output_port: 'Output_Connection-0',
    address_verified: true, activation_available: true, package_saved: false,
  });
  assert.equal(fixture.discarded(), 1);
  assert.doesNotMatch(JSON.stringify(result), /kafka\.example\.invalid/);
});

test('export inspection waits for a linked address to populate', async () => {
  const fixture = scenarioFixture({
    address: elapsed => elapsed < 160 ? 'Нет подключения' : 'kafka.example.invalid:9092',
  });
  const result = await fixture.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.address_verified, true);
  assert.equal(result.output.activation_available, true);
  assert.equal(fixture.discarded(), 1);
});

test('export refuses a different address throughout the verification window', async () => {
  let lastRead = 0;
  const fixture = scenarioFixture({
    address: elapsed => {
      lastRead = elapsed;
      return 'different.example.invalid:9092';
    },
  });
  const result = await fixture.run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_ADDRESS_MISMATCH');
  assert.equal(result.cleanup_complete, true);
  assert.ok(lastRead >= 4500 - 80 && lastRead < 4500, String(lastRead));
  assert.equal(fixture.discarded(), 1);
});

test('a linked address read exception interrupts verification and discards the wizard', async () => {
  const fixture = scenarioFixture({
    address: elapsed => {
      if (elapsed) throw Error('synthetic address read failure');
      return '';
    },
  });
  const result = await fixture.run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_SCENARIO_UNCONFIRMED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.discarded(), 1);
});

test('inspection rejects a changed connection GUID after closing the wizard', async () => {
  const fixture = scenarioFixture({ changeGuidOnClose: true });
  const result = await fixture.run();
  assert.equal(fixture.discarded(), 1);
  assert.deepEqual(fixture.links(), ['edge-data', 'edge-kafka']);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_SOURCE_UNAVAILABLE');
  assert.equal(result.cleanup_complete, true);
});

test('linking validates and drops one Kafka edge, then verifies export readback', async () => {
  const fixture = scenarioFixture({ existing: false });
  const result = await fixture.run('link');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.link_id, 'edge-kafka');
  assert.equal(fixture.discarded(), 2);
  assert.deepEqual(fixture.links(), ['edge-data', 'edge-kafka']);
});

test('native rejection cancels the link gesture and preserves the data edge', async () => {
  const fixture = scenarioFixture({ existing: false, allowed: false });
  const result = await fixture.run('link');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_PORT_REJECTED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(fixture.links(), ['edge-data']);
});

test('a failed drag cancellation releases the mouse once and reports a possible effect', async () => {
  const fixture = scenarioFixture({ existing: false, allowed: false, cancelDragFails: true });
  const result = await fixture.run('link');
  assert.equal(fixture.mouseUps(), 1);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.error.code, 'KAFKA_SCENARIO_UNCONFIRMED');
});

test('a placeholder output cannot be treated as an available Kafka port', async () => {
  const fixture = scenarioFixture({ broken: true });
  const result = await fixture.run('link');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_PORT_UNAVAILABLE');
  assert.equal(fixture.discarded(), 0);
});

function scenarioFixture({
  address = 'kafka.example.invalid:9092', existing = true, allowed = true, broken = false,
  cancelDragFails = false, changeGuidOnClose = false,
} = {}) {
  const f = createStudioFixture();
  const { controller, workflow, globals, document, components } = f;
  const model = controller.FController;
  const prefix = 'MF;TF-1';
  const base = prefix + ';WizrdMCF';
  const innerTid = base + ';KafkaExportWizard';
  const definition = '11111111-1111-4111-8111-111111111111';
  const canvas = f.addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const shapes = new Map(), clicks = new Map();
  let tick = Date.now(), discarded = 0, mouseUps = 0, selected = null, wizard, menu;
  const labels = {
    export: { type: 'export' },
    ref: { Component: { Engine: { ReferencedNode: { Guid: definition } } } },
  };
  class ConnectionReference {}
  class WizardModelComponentForm {}
  const node = (nodeId, x, data, native = {}) => {
    const element = f.addElement(canvas, 'div', { tid: 'Graph;' + nodeId });
    element.rect = { x, y: 30, width: 40, height: 35 };
    const cell = { geometry: { x, y: 30 } };
    shapes.set(cell, element);
    return Object.assign(native, { FGuid: nodeId, FCell: cell, FPorts: [{ FCollection: [] }], GetData: () => data });
  };
  const port = (node, id, type, subtype, index) => {
    const element = f.addElement(shapes.get(node.FCell), 'span', { tid: 'Graph;' + node.FGuid + ';' + id });
    const FCell = { parent: node.FCell, id: node.FGuid + '-' + id };
    element.rect = { x: shapes.get(node.FCell).rect.x + 3, y: index ? 54 : 31, width: 5, height: 5 };
    shapes.set(FCell, element);
    const port = { parent: node, FType: type, FSubType: subtype, FPortIndex: index, FCell, FGuid: node.FGuid + '-' + id };
    node.FPorts[0].FCollection.push(port);
    return port;
  };
  const source = node('reference', 20, labels.ref, new ConnectionReference());
  source.FIconCls = 'bg-vendor-icon-kafkaconnection';
  const target = node('consumer', 140, labels.export);
  const dataset = node('dataset', 260, {});
  const from = port(source, broken ? 'Output_Undefined-0' : 'Output_Connection-0', 1, 6, 0), to = port(target, 'Input_Connection-0', 0, 6, 0);
  const data = port(dataset, 'Output_Data-0', 1, 1, 0), input = port(target, 'Input_Data-1', 0, 1, 1);
  const edge = (FGuid, FSourcePort, FTargetPort) => ({
    FGuid, FSourcePort, FTargetPort, FCell: { source: FSourcePort.FCell, target: FTargetPort.FCell },
  });
  const links = [edge('edge-data', data, input)];
  if (existing) links.push(edge('edge-kafka', from, to));
  const handler = {
    reset() {
      if (cancelDragFails) throw Error('synthetic drag reset failure');
      this.first = null;
    },
  };
  const graph = {
    container: canvas, connectionHandler: handler,
    view: { getState: cell => ({ shape: { node: shapes.get(cell) } }) },
    getSelectionCells: () => [],
    setSelectionCells: () => { selected = null; },
  };
  model.FDiagram = {
    FmxGraph: graph, FNodes: { FCollection: [source, target, dataset] },
    FLinks: { FCollection: links },
    FValidatedConnectionsCache: { FCache: { [from.FCell.id]: { [to.FCell.id]: allowed } } },
  };
  model.GetOneSelectedNode = () => selected;
  globals.bg.IBGReferenceNodeComponent = {};
  globals.safeCast = value => value;
  globals.CSS = { escape: value => value };
  globals.Date = { now: () => tick };

  function button(root, tid, handler) {
    const element = f.addElement(root, 'button', { tid, ext: {} });
    clicks.set(element, handler);
    return element;
  }
  function showMenu() {
    selected = target;
    menu = f.addElement(document.body, 'div', { tid: 'mn', className: 'x-menu' });
    model.FNodeContextMenu = { el: { dom: menu } };
    button(menu, 'mn;mniSetupNode', open);
  }
  function open() {
    menu.remove();
    wizard = f.addWizard(base);
    const columns = f.addElement(wizard, 'div', { tid: base + ';TuneDataSourceInputPortWizard' });
    controller.Node.data.node = { ParentNode: { ParentNode: workflow } };
    controller.FController = Object.assign(new WizardModelComponentForm(), {
      FModelNode: labels.export, FView: { el: { dom: wizard } },
    });
    let next;
    next = button(wizard, base + ';btnNext', () => {
      next.remove();
      columns.remove();
      const inner = f.addElement(wizard, 'div', { tid: innerTid });
      const openedAt = tick;
      const getValue = () => {
        if (links.length < 2) return 'Нет подключения';
        return typeof address === 'function' ? address(tick - openedAt) : address;
      };
      f.addElement(inner, 'div', { tid: innerTid + ';edtConnection;ValueControl',
        ext: { getValue, readOnly: true, disabled: true } });
      button(inner, innerTid + ';btnConnect', () => assert.fail('Unexpected activation'));
    });
    button(wizard, base + ';btnClose', () => {
      wizard.remove();
      controller.Node.data.node = workflow;
      controller.FController = model;
      discarded++;
      if (changeGuidOnClose) labels.ref.Component.Engine.ReferencedNode.Guid = '22222222-2222-4222-8222-222222222222';
    });
  }
  const page = {
    mouse: {
      async move() {},
      async down() {
        graph.isMouseDown = true;
        handler.first = {};
        handler.previous = { cell: from.FCell };
        handler.marker = { validState: { cell: to.FCell } };
      },
      async up() {
        mouseUps++;
        if (handler.first && allowed) links.push(edge('edge-kafka', from, to));
        handler.first = null;
        graph.isMouseDown = false;
      },
      async click(x, y, options) {
        const { rect } = shapes.get(target.FCell);
        assert.equal(x, rect.x + rect.width / 2);
        assert.equal(y, rect.y + rect.height / 2);
        assert.equal(options.button, 'right');
        showMenu();
      },
    },
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { async evaluate(fn, value) { return structuredClone(await fn(dispatch, value)); }, async dispose() {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const el = components.get(selector.slice(1).replace(/:visible$/, ''))?.el.dom;
      assert.ok(el?.checkVisibility(), selector);
      return { async click(options) { if (!options.trial) await clicks.get(el)(); } };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page),
  });
  return { discarded: () => discarded, mouseUps: () => mouseUps, links: () => links.map(link => link.FGuid),
    run: (action = 'inspect') => runtime.runStudioOp(findStudioOp('dock_connection_kafka_scenario'), {
      operation_id: 'inspect-export', document_id: 'doc-1', workflow_id: 'wf-1', action, consumer: 'export',
      source_node_id: 'reference', target_node_id: 'consumer', connection_id: definition, brokers: 'kafka.example.invalid:9092',
    }),
  };
}
