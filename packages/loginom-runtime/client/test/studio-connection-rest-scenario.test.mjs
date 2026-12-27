import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_connection_rest_scenario');
const request = {
  operation_id: 'rest-link', document_id: 'doc-1', workflow_id: 'wf-1', action: 'link_consumer',
  source_node_id: 'source', target_node_id: 'first',
};

function scenarioFixture({ derived = false, orphaned = false, incompatible = false, dragFailure, extraDelta } = {}) {
  const { controller, workflow, pkg, document, globals, addElement, workspaceContext } = createStudioFixture();
  const model = controller.FController;
  const { prefix } = workspaceContext.studioWorkspace.metadata.workflowRef;
  workflow.ParentNode = { ParentNode: pkg, FWorkflowNode: workflow };
  const canvas = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  canvas.rect = { x: 0, y: 120, width: 900, height: 500 };

  class ConnectionReference {}
  class InheritedNode {}
  class InheritanceLink {}
  globals.mx = { link: { InheritanceLink } };
  const referenceType = globals.bg.IBGReferenceNodeComponent = {};
  globals.safeCast = (component, type) => component.type === type ? component : null;
  let clock = Date.now();
  globals.Date = { now: () => clock };

  const cells = new Map(), nodes = [], links = [Object.assign(new InheritanceLink(), { FGuid: 'inheritance' })];
  const makeNode = (node, id, type, direction, x) => {
    Object.assign(node, {
      FGuid: id, FIconCls: 'bg-vendor-icon-' + type, FCell: { geometry: { x, y: 200 } },
    });
    const FCell = { id, parent: node.FCell };
    const port = { parent: node, FType: direction, FSubType: 6, FCell };
    node.FPorts = [{ FCollection: [port] }];
    const socket = direction ? 'Output_Connection-0' : 'Input_Connection-0';
    const element = addElement(canvas, 'div', { tid: prefix + ';Graph;' + id + ';' + socket });
    element.rect = { x, y: 240, width: 20, height: 20 };
    cells.set(FCell, { element, port });
    nodes.push(node);
    return port;
  };
  const source = derived ? new InheritedNode() : new ConnectionReference();
  source.GetData = () => ({ Component: { type: referenceType, Engine: { ReferencedNode: orphaned ? null : {
    Guid: '00000000-0000-4000-8000-000000000001',
  } } } });
  const from = makeNode(source, 'source', 'restclientconnection', 1, 100);
  if (derived && orphaned) from.FSubType = 0;
  makeNode({}, 'first', 'restclient', 0, 360);
  makeNode({}, 'second', 'restclient', 0, 660);
  const marker = {};
  const handler = { marker, reset() { this.first = this.previous = marker.validState = null; } };
  const graph = {
    container: canvas,
    connectionHandler: handler,
    view: { getState: cell => ({ shape: { node: cells.get(cell)?.element } }) },
  };
  const validation = { source: {} };
  model.FDiagram = {
    FNodes: { FCollection: nodes }, FLinks: { FCollection: links }, FmxGraph: graph,
    FValidatedConnectionsCache: { FCache: validation },
  };

  let pointer, finishValidation, releases = 0, targetMoved = false;
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return {
        async evaluate(fn, args) { return structuredClone(await fn(dispatch, args)); },
        async dispose() {},
      };
    },
    waitForTimeout(ms) {
      clock += ms;
      finishValidation?.();
      finishValidation = null;
    },
    mouse: {
      move(x, y) {
        pointer = [...cells.values()].find(({ element }) => element === document.elementFromPoint(x, y));
        if (!graph.isMouseDown || pointer?.port.FType !== 0) return;
        if (dragFailure) {
          if (dragFailure === 'changed') nodes[2].FCell.geometry.x++;
          throw Error('fixture interrupted mouse move');
        }
        const { element, port } = pointer;
        const id = port.FCell.id;
        if (validation.source[id] === undefined) {
          finishValidation = () => {
            element.rect.x += 45;
            targetMoved = true;
            validation.source[id] = !incompatible;
          };
        } else if (validation.source[id]) {
          marker.validState = { cell: port.FCell };
        }
      },
      down() {
        assert.equal(pointer?.port, from);
        graph.isMouseDown = true;
        handler.first = {};
        handler.previous = { cell: from.FCell };
      },
      up() {
        releases++;
        const target = pointer?.port;
        if (target && marker.validState?.cell === target.FCell) {
          links.push({ FGuid: 'link-' + target.parent.FGuid, FSourcePort: from, FTargetPort: target,
            FCell: { source: from.FCell, target: target.FCell } });
          if (extraDelta) links.shift();
        }
        graph.isMouseDown = false;
        handler.reset();
      },
    },
  };
  const runtime = createActionRuntime({
    ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => clock, execute: code => runInNewContext(code, { Date: globals.Date })(page),
  });
  return {
    run: args => runtime.runStudioOp(op(), { ...request, ...args }),
    graph: () => ({
      nodes: nodes.map(node => [node.FGuid, node.FCell.geometry.x]),
      links: links.map(link => [link.FGuid, link.FSourcePort?.parent.FGuid, link.FTargetPort?.parent.FGuid]),
    }),
    releases: () => releases, targetMoved: () => targetMoved,
  };
}

test('connects two REST requests to the same reference or derived output', async t => {
  for (const derived of [false, true]) {
    await t.test(derived ? 'derived' : 'reference', async () => {
      assert.ok(op(), 'the Dock operation is registered');
      const f = scenarioFixture({ derived });
      const before = f.graph();
      const first = await f.run();
      const second = await f.run({ operation_id: 'rest-link-second', target_node_id: 'second' });
      for (const [result, target] of [[first, 'first'], [second, 'second']]) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.deepEqual(result.output, {
          document_id: 'doc-1', workflow_id: 'wf-1', action: 'link_consumer',
          source_node_id: 'source', target_node_id: target, link_id: 'link-' + target, package_saved: false,
        });
      }
      assert.equal(f.targetMoved(), true, 'Studio moved the target during asynchronous validation');
      assert.deepEqual(f.graph(), { nodes: before.nodes, links: [
        ...before.links, ['link-first', 'source', 'first'], ['link-second', 'source', 'second'],
      ] });
    });
  }
});

test('refuses an occupied REST input and preserves both links', async () => {
  const f = scenarioFixture();
  assert.equal((await f.run()).status, 'SUCCEEDED');
  assert.equal((await f.run({ operation_id: 'second-link', target_node_id: 'second' })).status, 'SUCCEEDED');
  const before = f.graph();
  const result = await f.run({ operation_id: 'occupied' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'REST_CONSUMER_INPUT_OCCUPIED');
  assert.equal(f.releases(), 2);
  assert.deepEqual(f.graph(), before);
});

test('cancels a natively rejected connection without creating a line', async () => {
  const f = scenarioFixture({ incompatible: true });
  const before = f.graph();
  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'REST_LINK_REJECTED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.releases(), 1);
  assert.deepEqual(f.graph(), before);
});

test('confirms an interrupted gesture only if the graph settled unchanged', async t => {
  for (const dragFailure of ['interrupted', 'changed']) {
    await t.test(dragFailure, async () => {
      const f = scenarioFixture({ dragFailure });
      const before = f.graph();
      const result = await f.run();
      const unchanged = dragFailure === 'interrupted';
      assert.equal(result.status, unchanged ? 'NOT_APPLIED' : 'AMBIGUOUS');
      assert.equal(result.error.code, unchanged ? 'REST_SCENARIO_UNCONFIRMED' : 'REST_LINK_DRAG_UNCONFIRMED');
      assert.equal(result.cleanup_complete, unchanged);
      assert.equal(f.releases(), 1);
      const after = f.graph();
      if (unchanged) assert.deepEqual(after, before);
      else {
        assert.notDeepEqual(after.nodes, before.nodes);
        assert.deepEqual(after.links, before.links);
      }
    });
  }
});

test('reports an unexpected graph change even when the new line was created', async () => {
  const f = scenarioFixture({ extraDelta: true });
  const result = await f.run();
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'REST_UNEXPECTED_GRAPH_DELTA');
  assert.equal(result.cleanup_complete, false);
});

test('refuses orphaned REST sources or a missing consumer before dragging', async () => {
  for (const [fixture, args, expected] of [
    [{ orphaned: true }, {}, 'REST_SOURCE_UNAVAILABLE'],
    [{ derived: true, orphaned: true }, {}, 'REST_SOURCE_UNAVAILABLE'],
    [{}, { target_node_id: 'missing' }, 'REST_CONSUMER_NOT_FOUND'],
  ]) {
    const f = scenarioFixture(fixture);
    const before = f.graph();
    const result = await f.run(args);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, expected);
    assert.equal(f.releases(), 0);
    assert.deepEqual(f.graph(), before);
  }
});

test('admits only link_consumer with both exact endpoints in a writable prepared scenario', async () => {
  const { workspaceContext } = createStudioFixture();
  assert.equal(op().action.action_key, 'connection.rest.scenario');
  assert.equal(op().enabled({ userProfile: true }), true);
  assert.equal(op().enabled({ userProfile: false }), false);
  assert.ok(op().prepare(request, workspaceContext));
  const readOnly = createStudioFixture({ readOnly: true }).workspaceContext;
  assert.throws(() => op().prepare(request, readOnly), /writable prepared/);
  const f = scenarioFixture();
  for (const extra of ['connection_id', 'connection_ids', 'settings', 'auth', 'label', 'variable_bindings', 'accept_empty']) {
    await assert.rejects(f.run({ [extra]: {} }), /unknown field/i);
  }
  for (const action of ['inspect_scenario', 'add_derived', 'retarget_reference', 'read_derived', 'update_derived',
    'cancel_derived', 'restore_derived', 'update_derived_from_base', 'unlink_consumer', 'replace_consumer_link', 'force_delete']) {
    await assert.rejects(f.run({ action }), /required constant/i);
  }
  for (const key of Object.keys(request)) {
    const incomplete = { ...request };
    delete incomplete[key];
    assert.throws(() => op().prepare(incomplete, workspaceContext), new RegExp('missing ' + key));
  }
  assert.equal(f.releases(), 0);
});

test('rejects a successful receipt with a different scope, endpoints, or missing link identity', () => {
  const { operation_id, ...parameters } = request;
  const output = { ...parameters, package_saved: false, link_id: 'link' };
  const validate = changes => op().validateReceipt({ parameters }, { status: 'SUCCEEDED', output: { ...output, ...changes } });
  assert.doesNotThrow(() => validate({}));
  for (const field of Object.keys(parameters)) {
    assert.throws(() => validate({ [field]: 'other' }), /receipt differs/);
  }
  for (const changes of [{ package_saved: true }, { package_saved: undefined }, { link_id: '' }, { link_id: ' ' }, { link_id: null }]) {
    assert.throws(() => validate(changes), /receipt differs/);
  }
});

test('the REST scenario adapter does not depend on wizard or secret handling', () => {
  for (const file of ['connection-rest-scenario.mjs', 'connection-rest-scenario-browser.mjs']) {
    const source = readFileSync(new URL('../lib/studio-ops/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /connection-rest-wizard|wizardAction|wizardSurface|readSecret/);
  }
});
