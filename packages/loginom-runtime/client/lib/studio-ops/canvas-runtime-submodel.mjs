import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario,
  STUDIO_ID_SCHEMA as id, studioObjectSchema as shape,
} from './shared-browser.mjs';
import {readCanvasGraph, requireCanvas, wouldCollapseCycle} from './canvas-runtime-browser.mjs';

const key = 'canvas_runtime.submodel';
const mode = {enum: ['inspect_command', 'safe_collapse']};
const scope = {document_id: id, workflow_id: id, mode};
const ids = {type: 'array', uniqueItems: true, maxItems: 200, items: id};
const endpoint = shape({node: id, port: id, kind: {type: 'integer'}});
const path = shape({direction: {enum: ['input', 'output']}, outside: endpoint, kind: {type: 'integer'}});
const uncertainCode = 'CANVAS_RUNTIME_SUBMODEL_UNCONFIRMED';
const functions = [runCommand, requireCanvas, readCanvasGraph, wouldCollapseCycle, makeStudioReceipt, key, uncertainCode];

export const canvasRuntimeSubmodelOp = {
  tool: {
    name: 'dock_canvas_runtime_submodel',
    description: 'Inspect the compose/expand command or collapse selected nodes with cycle protection in a prepared Studio 7.4.2 scenario. See references/studio/canvas-runtime-submodel.md. The package is never saved.',
    inputSchema: shape({operation_id: id, ...scope, node_ids: ids}),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 30_000,
    output_schema: {
      oneOf: [
        shape({...scope, node_ids: ids, enabled: {type: 'boolean'}, tooltip: {type: 'string'},
          expected_action: {enum: ['collapse', 'expand', 'disabled']},
          would_cycle: {type: 'boolean'}, package_saved: {const: false}}),
        shape({...scope, node_ids: ids, submodel_id: id, boundary_paths: {type: 'array', items: path},
          package_saved: {const: false}}),
      ],
    },
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode,
  inspectInstruction: 'Inspect the original operation and its diagram before repeating the collapse gesture.',
  prepare(request, context) {
    if (request.mode === 'safe_collapse' && !request.node_ids.length) throw Error('Select at least one node');
    return prepareStudioScenario(request, context, {writable: request.mode === 'safe_collapse'});
  },
  browserCode: task => makeStudioBrowserCode(runSubmodel, task, ...functions),
  verifyCode: task => makeStudioVerifyCode(runSubmodel, task, ...functions),
  validateReceipt({parameters}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    if (o.document_id !== parameters.document_id || o.workflow_id !== parameters.workflow_id
      || o.mode !== parameters.mode || JSON.stringify(o.node_ids) !== JSON.stringify(parameters.node_ids)
      || (parameters.mode === 'safe_collapse'
        ? !o.submodel_id || o.node_ids.includes(o.submodel_id) || !outcome.effect_possible
        : o.expected_action === undefined || outcome.effect_possible)) {
      throw Error('The submodel receipt differs from the requested command');
    }
  },
};

async function runSubmodel(page, task, runtime, _poll, _evaluate, command, canvas, snapshot, cycle, receipt, key, uncertain) {
  return page.evaluate(
    `(${command})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${canvas},${snapshot},${cycle},${receipt},${JSON.stringify(key)},${JSON.stringify(uncertain)})`,
  );
}

async function runCommand(rt, task, canvas, snapshot, cycle, receipt, key, uncertain) {
  const {document_id, workflow_id, mode, node_ids} = task.parameters;
  const writable = mode === 'safe_collapse';
  const base = {document_id, workflow_id, mode, node_ids, package_saved: false};
  let effect = false;
  const outcome = (status, output, code) => receipt(task, {
    actionKey: key, status, output: {...base, ...output}, effectPossible: effect,
    cleanupComplete: status !== 'AMBIGUOUS', code,
  });
  const refuse = reason => outcome('NOT_APPLIED', {reason}, reason);
  const generic = node => node.FIconCls === 'bg-vendor-icon-modelgeneric';
  let attempt;
  try {
    const current = canvas(rt, writable);
    const {diagram, graph, form, model, prep, prefix, main, app, workflow} = current;
    const sameCanvas = () => {
      const active = canvas(rt, writable);
      rt.need(active.diagram === diagram && active.graph === graph && active.form === form, 'The diagram changed');
    };
    const pending = () => graph.isMouseDown || graph.cellEditor?.editingCell
      || model.FCreateDraggedNodeStarted || model.FDraggingOverGraph || model.FSynchronizeCount > 0
      || graph.model?.updateLevel > 0;
    const ready = () => {
      sameCanvas();
      const overlay = rt.classifyOverlays({prep});
      rt.need(!overlay.dialogs.length && !overlay.menus.length, 'A Studio window blocks the diagram');
      return !pending() && !overlay.blockingMasks.length;
    };
    const poll = async read => {
      while (Date.now() < task.deadline) {
        const value = await read();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      throw Error('The diagram did not settle');
    };
    const receipts = prep.canvasRuntimeSubmodelReceipts ??= new Map();
    const previous = receipts.get(task.operationId);
    if (task.verifyOnly) {
      effect = previous?.effect ?? true;
      if (previous?.result && previous.stamp === snapshot(rt, diagram).stamp
        && previous.diagram === diagram && previous.signature === JSON.stringify(task.parameters)) {
        return previous.result;
      }
      return outcome('AMBIGUOUS', {}, uncertain);
    }
    rt.need(!previous, 'The original command already exists');
    await poll(ready);
    const before = snapshot(rt, diagram);
    const nodes = node_ids.map(id => before.byId.get(id));
    if (nodes.some(node => !node)) return refuse('CANVAS_RUNTIME_NODE_UNAVAILABLE');

    const would_cycle = cycle(node_ids, before.edges);
    if (writable && would_cycle) return refuse('SUBMODEL_COLLAPSE_CYCLE_BLOCKED');
    if (writable && (!nodes.length || nodes.length === 1 && generic(nodes[0])
      || nodes.some(node => node.FLocked || node.FRunning || node === diagram.GenericInputNode
        || node === diagram.GenericOutputNode || node.FIconCls === 'bg-vendor-icon-modelvariables'
        || globalThis.mx?.Graph?.IsSideNode?.(node)))) {
      return refuse('SUBMODEL_COLLAPSE_SELECTION_REFUSED');
    }
    attempt = {diagram, signature: JSON.stringify(task.parameters), effect};
    receipts.set(task.operationId, attempt);
    const selectedCells = graph.getSelectionCells();
    const toolbarTid = prefix + ';ModelForm;btnComposeExpandGenericModel';
    const button = model.Items?.btnComposeExpandGenericModel;
    const control = () => {
      const el = rt.inside(form, toolbarTid);
      rt.need(el && button?.el?.dom === el && rt.native(el) === button, 'The compose command is unavailable');
      return el;
    };
    const unchanged = () => rt.need(before.stamp === snapshot(rt, diagram).stamp, 'The diagram changed');
    const exactSelection = () => {
      const selected = diagram.GetSelectedNodes();
      return selected.length === nodes.length && nodes.every(node => selected.includes(node))
        && graph.getSelectionCells().length === nodes.length;
    };
    const markEffect = () => { effect = attempt.effect = true; };
    control();
    if (!exactSelection()) {
      markEffect();
      diagram.SelectItems(nodes, []);
    }
    const el = await poll(() => {
      if (!ready() || !exactSelection()) return null;
      unchanged();
      return control();
    });
    const enabled = button.disabled === false && !el.disabled
      && !el.closest('.x-btn-disabled,[aria-disabled="true"]');
    const tooltip = String(button.getTooltip?.() ?? button.tooltip ?? '').slice(0, 400);

    const restoreSelection = async () => {
      if (!effect) return;
      graph.setSelectionCells(selectedCells);
      await poll(() => {
        if (!ready()) return false;
        unchanged();
        const restored = graph.getSelectionCells();
        return restored.length === selectedCells.length && selectedCells.every(cell => restored.includes(cell));
      });
      effect = attempt.effect = false;
    };

    let result;
    if (!writable || !enabled) {
      await restoreSelection();
      if (writable) return refuse('SUBMODEL_COLLAPSE_COMMAND_DISABLED');
      result = outcome('SUCCEEDED', {
        enabled, tooltip, would_cycle,
        expected_action: !enabled ? 'disabled' : nodes.length === 1 && generic(nodes[0]) ? 'expand' : 'collapse',
      });
    } else {
      rt.need(ready() && exactSelection() && rt.hitPoint(control()), 'The compose command is obstructed');
      unchanged();
      markEffect();
      el.click();

      const moved = new Set(node_ids);
      const boundary = (edges, inside) => edges
        .filter(edge => inside.has(edge.from.node) !== inside.has(edge.to.node))
        .map(edge => inside.has(edge.from.node)
          ? {direction: 'output', outside: edge.to, kind: edge.from.kind}
          : {direction: 'input', outside: edge.from, kind: edge.to.kind});
      const sorted = rows => rows.map(row => JSON.stringify(row)).sort().join('\n');
      const outsideEdges = (edges, inside) => edges.filter(edge => !inside.has(edge.from.node) && !inside.has(edge.to.node));
      const boundary_paths = boundary(before.edges, moved);
      const proof = await poll(async () => {
        if (!ready()) return null;
        const after = snapshot(rt, diagram);
        const additions = [...after.byId.values()].filter(node => !before.byId.has(node.FGuid));
        if (additions.length !== 1 || !generic(additions[0])) return null;
        const submodel_id = additions[0].FGuid;
        const expected = [...before.byId.keys()].filter(id => !moved.has(id));
        if (after.byId.size !== expected.length + 1 || !expected.every(id => after.byId.has(id))) return null;
        const composed = new Set([submodel_id]);
        if (sorted(boundary(after.edges, composed)) !== sorted(boundary_paths)
          || sorted(outsideEdges(after.edges, composed)) !== sorted(outsideEdges(before.edges, moved))) return null;
        const submodel = additions[0];
        const tree = main.FMapTree.FindInNodesLocator(submodel.data, app.ModelGenericNodeTreeNode);
        const inner = tree?.UnitTreeNode?.WorkflowNode;
        if (!(tree instanceof app.ModelGenericNodeTreeNode) || tree.ParentNode !== workflow
          || tree.FModelNode !== submodel.data || tree.FGuid !== submodel_id
          || !(inner instanceof app.WorkFlowTreeNode) || inner.ParentNode?.ParentNode !== tree) return null;
        const collection = await inner.FWorkFlow?.Nodes;
        if (await collection?.Count !== moved.size) return null;
        const innerIds = await Promise.all(node_ids.map(async (_, i) => (await collection.Items(i)).Guid));
        if (new Set(innerIds).size !== moved.size || !innerIds.every(id => moved.has(id))
          || !ready() || snapshot(rt, diagram).stamp !== after.stamp) return null;
        return {submodel_id, boundary_paths};
      });
      result = outcome('SUCCEEDED', proof);
    }
    attempt.result = result;
    attempt.stamp = snapshot(rt, diagram).stamp;
    return result;
  } catch {
    return effect || task.verifyOnly ? outcome('AMBIGUOUS', {}, uncertain) : refuse('CANVAS_RUNTIME_SUBMODEL_REFUSED');
  }
}
