import {canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA} from './shared-browser.mjs';

export const canvasNodesClipboardOp = canvasOperation({
  name:'clipboard', actions:['copy', 'cut', 'paste'], writable:true, destructive:true,
  description:'Stage an exact selection of user nodes for cross-graph copy or cut. Paste requires the original operation and source workflow IDs and a prepared destination. See references/studio/canvas-nodes-commands.md.',
  inputs:{node_ids:canvasNodeIds, source_workflow_id:STUDIO_ID_SCHEMA, clipboard_operation_id:STUDIO_ID_SCHEMA},
  prepare({action, node_ids, source_workflow_id, clipboard_operation_id}) {
    if (!node_ids?.length) throw Error('Supply explicit node IDs from the source graph');
    if (action === 'paste' ? !source_workflow_id || !clipboard_operation_id : source_workflow_id || clipboard_operation_id)
      throw Error('Paste alone requires both the original clipboard operation and the source workflow');
  },
  output:{node_ids:canvasNodeIds, pasted_node_ids:canvasNodeIds, cut:{type:'boolean'}},
  runner:runClipboard, extras:[clipboardSurface, layoutInventory, clipboardInventory],
});

async function runClipboard(page, task, runtime, poll, _evaluate, surface, receipt, readClipboard, inventory, group) {
  const {action, node_ids, document_id, workflow_id} = task.parameters;
  const read = phase => page.evaluate(
    '(' + readClipboard + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase}) + ',' + surface + ',' + inventory + ',' + group + ')',
  );
  let clicked = false;
  try {
    const start = await read('start');
    if (!start?.point) throw Error('The exact selection or the intended clipboard command is unavailable');
    clicked = true;
    await page.mouse.click(start.point.x, start.point.y);
    const result = await poll(page, task.deadline, () => read('verify'), {label:'verified clipboard and graph state'});
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:true,
      output:{document_id, workflow_id, node_ids, ...result}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function clipboardSurface(rt, {task, phase}, surface, inventory, group) {
  const state = surface(rt, task);
  if (!state || state.view !== 'graph' || state.readOnly) return null;
  const session = rt.requireSession();
  const {model, graph} = state;
  const {app, prep, prepare, pkg, tab, controller, active, conn} = session;
  const {action, node_ids, source_workflow_id, clipboard_operation_id} = task.parameters;
  const diagram = model.FDiagram;
  const clipboard = app.ModelNodesClipboard;
  const flow = model.FWorkFlow;
  rt.need(flow && typeof clipboard?.IsPastable === 'function' && typeof clipboard.GetBuffer === 'function' &&
    typeof clipboard.SetBuffer === 'function', 'The native clipboard is unavailable');

  const peek = () => {
    if (!clipboard.IsPastable()) return null;
    const buffer = clipboard.GetBuffer();
    // In Studio 7.4.2 a GetBuffer read consumes Cut, so restore it before returning.
    if (buffer?.Cut) clipboard.SetBuffer(buffer);
    return buffer;
  };
  const ids = [...node_ids].sort();
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const selectedIds = () => {
    const byCell = new Map(diagram.FNodes.FCollection.map(node => [node.FCell, node.FGuid]));
    return graph.getSelectionCells().map(cell => byCell.get(cell) ?? null).sort();
  };
  const current = inventory(rt, diagram, null);
  const ready = prep.canvasNodeClipboard;
  const matchesBuffer = (buffer, record) => buffer?.WorkFlow === record.flow && Boolean(buffer.Cut) === record.cut &&
    buffer.Annotations?.length === 0 && buffer.Nodes?.length === record.data.length &&
    new Set(buffer.Nodes).size === record.data.length && record.data.every(item => buffer.Nodes.includes(item));

  if (action !== 'paste') {
    rt.need(equal(selectedIds(), ids), 'Select only the exact requested nodes first');
    if (phase === 'start') {
      const picked = current.positions.filter(node => ids.includes(node.node_id));
      rt.need(picked.length === ids.length && picked.every(node => !node.locked && !node.system),
        'Only unlocked user nodes can be staged');
      const topology = group(rt, diagram, current, ids);
      const data = ids.map(id => diagram.FNodes.FCollection.find(node => node.FGuid === id)?.GetData?.());
      rt.need(data.every(Boolean) && new Set(data).size === ids.length, 'Native clipboard references are unavailable');
      const cut = action === 'cut';
      const point = state.point(cut ? 'btnCut' : 'btnCopy');
      if (!point) return null;
      prep.canvasNodeClipboard = null;
      prep.canvasNodeClipboardPending = {
        op:task.operationId, ids, data, cut, flow, diagram, graph, model, pkg, file:pkg.PackageFileName, tab, prepare, controller, active, conn,
        before:current, topology, workflowId:task.workflowRef.workflow_id,
      };
      return {point};
    }
    const staged = prep.canvasNodeClipboardPending;
    rt.need(staged?.op === task.operationId && staged.graph === graph && equal(current, staged.before),
      'The original graph or its inventory changed while staging nodes');
    const buffer = peek();
    if (!matchesBuffer(buffer, staged)) return null;
    prep.canvasNodeClipboard = {...staged, bufferNodes:buffer.Nodes};
    delete prep.canvasNodeClipboardPending;
    return {cut:staged.cut, pasted_node_ids:[]};
  }

  rt.need(ready?.op === clipboard_operation_id && ready.workflowId === source_workflow_id && equal(ready.ids, ids),
    'The requested source clipboard operation is unavailable');
  const sameGraph = graph === ready.graph;
  rt.need((sameGraph || flow !== ready.flow) && ready.conn === conn && ready.tab.isConnected &&
    ready.controller.FController === ready.model && ready.controller.Node.data.node === ready.active &&
    ready.model.FWorkFlow === ready.flow && ready.model.FDiagram === ready.diagram &&
    [...prep.receipts.values()].includes(ready.prepare) &&
    (ready.cut ? ready.pkg.ReadOnly === false : true) &&
    ready.pkg.PackageFileName === ready.file,
    'The original clipboard source tab or package changed');
  const source = sameGraph ? current : inventory(rt, ready.diagram, null);

  if (phase === 'start') {
    rt.need(prep.canvasNodePastePending?.ready !== ready, 'Inspect the original uncertain paste before another attempt');
    rt.need(equal(source, ready.before) && !ready.graph.isMouseDown && !ready.graph.isEditing?.() &&
      !(ready.model.FSynchronizeCount > 0) && !source.positions.some(pos => ids.includes(pos.node_id) && pos.locked),
      'The source graph changed or is busy');
    rt.need(ready.cut || !sameGraph, 'Use dock_scenario_clipboard for copy and paste within one graph');
    if (!sameGraph) {
      const [, internalLinks] = ready.topology.signature;
      rt.need(current.positions.length + ids.length <= 200 &&
        diagram.FLinks.FCollection.length + internalLinks.length <= 400,
        'The paste would exceed the graph inventory limit of 200 nodes or 400 links');
    }
    for (let ancestor = active, depth = 0; ancestor; ancestor = ancestor.ParentNode, depth += 1) {
      rt.need(depth < 32 && !ready.data.includes(ancestor.FModelNode), 'Cannot paste into a descendant of a selected source node');
    }
    const point = state.point('btnPaste');
    if (!point) return null;
    const buffer = peek();
    rt.need(matchesBuffer(buffer, ready) && ready.bufferNodes === buffer.Nodes, 'Studio clipboard was replaced');
    prep.canvasNodePastePending = {op:task.operationId, before:current, graph, ready};
    return {point};
  }

  const paste = prep.canvasNodePastePending;
  rt.need(paste?.op === task.operationId && paste.graph === graph && paste.ready === ready,
    'The paste no longer owns the target graph');
  const pasted = selectedIds();
  if (pasted.length !== ids.length || pasted.some(id => !id)) return null;
  if (ready.cut && clipboard.IsPastable()) return null;
  if (!ready.cut) {
    const buffer = peek();
    rt.need(matchesBuffer(buffer, ready) && ready.bufferNodes === buffer.Nodes, 'The copied selection changed during paste');
  }
  const old = new Set(paste.before.positions.map(node => node.node_id));
  if (!sameGraph && pasted.some(id => old.has(id))) return null;
  if (sameGraph && pasted.some(id => old.has(id) && !ids.includes(id))) return null;
  const survivors = sameGraph ? ready.topology.rest : paste.before;
  const result = group(rt, diagram, current, pasted);
  if (!equal(result.rest, survivors) || !equal(result.signature, ready.topology.signature)) return null;
  if (!sameGraph && !equal(source, ready.cut ? ready.topology.rest : ready.before)) return null;
  if (ready.cut) delete prep.canvasNodeClipboard;
  delete prep.canvasNodePastePending;
  return {cut:ready.cut, pasted_node_ids:pasted};
}

function clipboardInventory(rt, diagram, graph, ids) {
  const included = new Set(ids);
  const [nodes, links, notes] = JSON.parse(graph.topology);
  const positions = graph.positions.filter(node => included.has(node.node_id))
    .sort((a, b) => a.x - b.x || a.y - b.y || a.node_id.localeCompare(b.node_id));
  rt.need(positions.length === ids.length && !positions.some((pos, i) => i &&
    pos.x === positions[i - 1].x && pos.y === positions[i - 1].y), 'The selected group has indistinguishable positions');
  const byId = new Map(positions.map((node, i) => [node.node_id, i]));
  const [anchor] = positions;
  const types = new Map(nodes.map(([id, , type]) => [id, type]));
  const signature = positions.map(node => [types.get(node.node_id), node.x - anchor.x, node.y - anchor.y]);
  const internal = links.filter(([, from, to]) => included.has(from[0]) || included.has(to[0]));
  const nativePort = port => {
    const parent = port?.parent;
    const index = port?.FPortIndex ?? parent?.FPorts?.[port?.FType]?.FCollection?.indexOf(port);
    rt.need(byId.has(parent?.FGuid), 'A selected node has a link crossing the clipboard selection');
    const identity = port === parent.FOrderInputPort ? 'order-input' : port === parent.FOrderOutputPort ? 'order-output' : index;
    rt.need(typeof identity === 'string' || (Number.isInteger(identity) && identity >= 0),
      'The clipboard link port index is unavailable');
    return [byId.get(parent.FGuid), port.FType, port.FSubType, identity];
  };
  const wiring = internal.map(([id]) => {
    const link = diagram.FLinks.FCollection.find(link => link.FGuid === id);
    return JSON.stringify([nativePort(link.FSourcePort), nativePort(link.FTargetPort)]);
  }).sort();
  return {
    signature:[signature, wiring],
    rest:{
      ...graph,
      positions:graph.positions.filter(node => !included.has(node.node_id)),
      topology:JSON.stringify([
        nodes.filter(([id]) => !included.has(id)),
        links.filter(([, from]) => !included.has(from[0])),
        notes,
      ]),
    },
  };
}
