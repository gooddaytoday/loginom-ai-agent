import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createCandidateNodeSupport } from '../../lib/node-support.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

function inspectDiagram() {
  const active = globalThis.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
  const diagram = active.FController.FDiagram;
  const prepared = globalThis.__loginomDockPreparationV1.receipts.get('prepare');
  if (active.Node.data.node !== (prepared.nodeTargetWorkflowNode ?? prepared.stepWorkflowNode)) {
    throw Error('Expected the prepared scenario');
  }
  const graph = diagram.FmxGraph;
  const inventory = () => ({
    nodes: diagram.FNodes.FCollection.map(node => [node.FGuid, node.FCell.geometry.x, node.FCell.geometry.y]).sort(),
    links: diagram.FLinks.FCollection.map(link => [
      link.FGuid, link.FSourcePort?.parent?.FGuid ?? null, link.FSourcePort?.FSubType ?? null,
      link.FTargetPort?.parent?.FGuid ?? null, link.FTargetPort?.FSubType ?? null,
    ]).sort(),
  });
  const point = (id, suffix) => {
    const node = diagram.FNodes.FCollection.find(node => node.FGuid === id);
    for (const port of node.FPorts.flatMap(group => group.FCollection)) {
      const element = graph.view.getState(port.FCell)?.shape?.node;
      if (!element?.getAttribute('data-tid')?.endsWith(suffix)) continue;
      graph.scrollCellToVisible?.(port.FCell);
      const { x, y, width, height } = element.getBoundingClientRect();
      const position = { x: x + width / 2, y: y + height / 2 };
      if (width > 0 && height > 0 && element.contains(document.elementFromPoint(position.x, position.y))) return position;
    }
    throw Error('Expected a visible native port for the compatibility check');
  };
  return {
    inventory, point,
    dragging: () => Boolean(graph.isMouseDown && graph.connectionHandler?.first),
    idle: () => !graph.isMouseDown && !graph.connectionHandler?.first,
  };
}

// Run under run-cli-attempt.sh with the standard isolated studio-live environment.
export async function smokeRestScenario(sourceKind = 'reference') {
  assert.ok(['reference', 'derived'].includes(sourceKind), 'Use reference or derived');
  return runLive(async ({ page, state, execute }) => {
    const loginomUrl = page.url(), targetOrigin = new URL(loginomUrl).origin, targetBuild = '7.4.2';
    const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
      workspacePreparation: { operation_id: 'prepare', state } };
    const runtime = createActionRuntime({
      targetOrigin, targetBuild, execute, pinned: { actions: new Map(), selectors: new Map() }, allowCandidate: true,
      studioWorkspace: { metadata, loginomUrl }, ...createCandidateNodeSupport({ targetOrigin, targetBuild }),
    });
    const scope = { document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id };
    const passed = [];
    async function step(id, tool, args, code) {
      const result = await runtime.runStudioOp(findStudioOp(tool), { ...scope, operation_id: id, ...args });
      assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED', id + ' ' + (result.error?.code ?? ''));
      assert.equal(result.error?.code, code, id);
      assert.equal(result.cleanup_complete, true, id);
      passed.push(id);
      return result.output;
    }
    const card = await step('rest-card', 'dock_connection_rest', { action: 'create',
      settings: { base_url: 'https://example.invalid/items', label_mode: 'custom', title: 'REST scenario QA' } });
    const source = await step('rest-source', sourceKind === 'reference' ? 'dock_connection_card' : 'dock_connection_ui',
      { action: sourceKind === 'reference' ? 'add_reference' : 'add_derived', connection_id: card.connection_id });
    const consumer = async (id, x) => {
      const result = await runtime.runNodeTarget({
        document_id: scope.document_id, workflow_ref: state.workflow_ref,
        target: { kind: 'new', type: 'integration.rest_request', position: { x, y: 440 } }, inputs: [],
      }, { operationId: id });
      assert.equal(result.status, 'SUCCEEDED', id + ' ' + (result.error?.code ?? ''));
      return result.output.node.ref.node_id;
    };
    const first = await consumer('first-request', 280), second = await consumer('second-request', 600);
    const diagram = await page.evaluateHandle(inspectDiagram);
    const snapshot = () => diagram.evaluate(model => model.inventory());
    const link = (id, target, code) => step(id, 'dock_connection_rest_scenario', {
      action: 'link_consumer', source_node_id: source.node_id, target_node_id: target,
    }, code);

    try {
      const before = await snapshot();
      const expectedLinks = [...before.links];
      for (const [index, target] of [first, second].entries()) {
        const result = await link('link-rest-' + index, target);
        assert.equal(result.package_saved, false);
        expectedLinks.push([result.link_id, source.node_id, 6, target, 6]);
        assert.deepEqual(await snapshot(), { nodes: before.nodes, links: expectedLinks.sort() });
      }
      const linked = await snapshot();
      await link('occupied-rest-input', first, 'REST_CONSUMER_INPUT_OCCUPIED');
      assert.deepEqual(await snapshot(), linked);

      // REST-106 uses a native variables socket. The Dock action always selects the connection socket.
      const to = await diagram.evaluate((model, id) => model.point(id, ';Input_Var-0'), second);
      const from = await diagram.evaluate((model, id) => model.point(id, ';Output_Connection-0'), source.node_id);
      await page.mouse.move(from.x, from.y);
      try {
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 16 });
        assert.ok(await diagram.evaluate(model => model.dragging()), 'The incompatible-port gesture started');
      } finally {
        await page.mouse.up();
      }
      await page.waitForFunction(model => model.idle(), diagram, { timeout: 5000 });
      assert.deepEqual(await snapshot(), linked);
      passed.push('incompatible-rest-port');
      return passed;
    } finally {
      await diagram.dispose();
    }
  });
}

if (import.meta.main) {
  if (!process.env.ATTEMPT_DIR || !process.env.STUDIO_CONFIG || !process.env.LOGINOM_DOCK_TEST_BROWSER) {
    console.error('Studio REST scenario needs the isolated live attempt environment');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await smokeRestScenario(process.env.STUDIO_REST_SOURCE_KIND)));
    } catch (error) {
      const detail = error?.message?.match(/^[a-z0-9-]+[ ]+(?:REST|LINK|NODE|LOGINOM)_[A-Z0-9_]+$/)?.[0];
      console.error('Studio REST scenario failed', detail ?? '');
      process.exitCode = 1;
    }
  }
}
