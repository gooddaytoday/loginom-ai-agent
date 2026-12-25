import { canvasNodeBody } from './canvas-nodes-browser.mjs';
import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'studio.canvas.ports.select';
const input = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_ID_SCHEMA, port_id: STUDIO_ID_SCHEMA,
  order: { enum: ['port_then_node', 'node_then_port'] },
  modifier: { enum: ['Control', 'Shift'] },
};

export const canvasPortsSelectOp = {
  tool: {
    name: 'dock_canvas_ports_select',
    description: 'Select a normal port and its node in the specified order using Control or Shift. Reports mxGraph selection order without opening an editor. See references/studio/canvas-ports-actions.md.',
    inputSchema: studioObjectSchema({ operation_id: STUDIO_ID_SCHEMA, ...input }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 10_000,
    output_schema: studioObjectSchema({
      ...input, selection: { type: 'array', minItems: 2, maxItems: 2, items: { enum: ['port', 'node'] } },
      package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: (request, context) => prepareStudioScenario(request, context, { writable: false }),
  browserCode: task => makeStudioBrowserCode(runSelection, task, selectionSurface, makeStudioReceipt, actionKey, canvasNodeBody),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const { selection } = outcome.output;
    if (Object.keys(input).some(key => outcome.output[key] !== parameters[key])
      || selection.join('_then_') !== parameters.order)
      throw Error('The confirmed selection differs from the requested order');
  },
  uncertainCode: 'CANVAS_PORT_SELECTION_UNCONFIRMED',
  inspectInstruction: 'Check the active canvas selection before using an editing command.',
};

async function runSelection(page, task, runtime, poll, _evaluate, surface, receipt, actionKey, nodeBody) {
  const { parameters, operationId } = task;
  const order = parameters.order.split('_then_');
  const observe = phase => page.evaluate(
    `(${surface})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({ parameters, operationId, phase, order })},${nodeBody})`,
  );
  const wait = (phase, predicate = Boolean) => poll(page, Math.min(task.deadline, Date.now() + 1500), async () => {
    const state = await observe(phase);
    return predicate(state) ? state : null;
  }, { label: 'owned canvas selection' });
  let attempted = false;
  try {
    const before = await wait('bind', state => state?.points.every(Boolean) || state?.dismiss);
    attempted = true;
    if (before.dismiss) await page.mouse.click(before.dismiss.x, before.dismiss.y);
    const { points: [first] } = before.dismiss
      ? await wait('read', state => state?.selection.length === 0 && state.points.every(Boolean)) : before;
    await page.mouse.click(first.x, first.y);
    await wait('read', state => state?.selection.join() === order[0]);
    try {
      await page.keyboard.down(parameters.modifier);
      const now = await wait('read', state => state?.selection.join() === order[0] && state.points[1]);
      await page.mouse.click(now.points[1].x, now.points[1].y);
    } finally {
      await page.keyboard.up(parameters.modifier);
    }
    const confirmed = state => state?.selection.join() === order.join();
    if (parameters.order === 'node_then_port' && parameters.modifier === 'Control') {
      const after = await wait('read', state => confirmed(state) || state?.selection.join() === 'port');
      if (!confirmed(after)) await observe('restore_order');
    }
    const { selection } = await wait('read', confirmed);
    return receipt(task, { actionKey, status: 'SUCCEEDED', effectPossible: true, output: { ...parameters, selection } });
  } catch {
    return receipt(task, { actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      code: attempted ? 'CANVAS_PORT_SELECTION_UNCONFIRMED' : 'CANVAS_PORT_SELECTION_UNAVAILABLE',
      message: 'Studio did not verify the ordered selection.' });
  } finally {
    await observe('release').catch(() => undefined);
  }
}

function selectionSurface(rt, { parameters, operationId, phase, order }, nodeBody) {
  const { prep, prefix, model, app } = rt.requireSession({ writable: false });
  const records = prep.canvasPortSelection ??= new Map();
  if (phase === 'release') return records.delete(operationId);
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const root = rt.one(rt.exact(prefix + ';ModelForm;cmpDiagram'), 'active canvas');
  rt.need(model instanceof app.ModelForm && root && graph?.container === root
    && !graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode,
    'The prepared canvas is unavailable or busy');
  if (rt.classifyOverlays({ prep }).hasBlockingOverlay) return null;
  const node = rt.one(diagram.FNodes.FCollection.filter(node => node.FGuid === parameters.node_id), 'node');
  const port = node && rt.one(node.FPorts.flatMap(group => group.FCollection)
    .filter(port => port.FGuid === parameters.port_id), 'port');
  rt.need(port && port.FSubType !== 10 && port.parent === node && port.FCell?.parent === node.FCell,
    'The requested normal port is unavailable');
  const cells = { node: node.FCell, port: port.FCell };
  if (phase === 'bind') records.set(operationId, { graph, node, port, cells });
  else {
    const saved = records.get(operationId);
    rt.need(saved?.graph === graph && saved.node === node && saved.port === port
      && saved.cells.node === cells.node && saved.cells.port === cells.port, 'The selection owner changed');
  }
  const selected = graph.getSelectionCells();
  if (phase === 'restore_order') {
    rt.need(selected.length === 1 && selected[0] === cells.port, 'The port selection changed');
    // Studio can replace the selected node on Ctrl+port. Restore the verified pair in order.
    graph.setSelectionCells([cells.node, cells.port]);
    return true;
  }
  let dismiss = null;
  const points = order.map((kind, index) => {
    const shape = graph.view.getState(cells[kind])?.shape?.node;
    if (!root.contains(shape ?? null) || !shape?.getAttribute('data-tid')?.startsWith(prefix + ';Graph;')) return null;
    if (kind === 'port') {
      const point = rt.hitPoint(shape);
      if (point && document.elementFromPoint(point.x, point.y)?.closest('[data-tid]') === shape) return point;
    }
    const body = nodeBody(rt, { graph, canvas: root }, kind === 'port' ? port : node, shape);
    const point = body?.points.find(body.hits);
    if (!point && phase === 'bind' && index === 0 && kind === 'node') dismiss = body?.emptyPoint() ?? null;
    return point ?? null;
  });
  const selection = selected.map(cell => cell === cells.port ? 'port' : cell === cells.node ? 'node' : 'other');
  return { points, selection, dismiss };
}
