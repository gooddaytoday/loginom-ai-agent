import {studioObjectSchema} from './shared-browser.mjs';
import {canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';

const actions = ['inspect', 'graph', 'table', 'select_nodes', 'reveal_node', 'show_inspector', 'hide_inspector'];
const inspectorStates = ['closed', 'selection_unknown', 'no_selected_node', 'node_locked', 'node_selected'];
const viewButtons = {
  graph:'btnWorkFlow', table:'btnTable', show_inspector:'btnTogglePropInspector', hide_inspector:'btnTogglePropInspector',
};
const toolbar = ['btnSetup', 'btnToggleActivateCurrent', 'btnCut', 'btnCopy', 'btnPaste',
  'btnClone', 'btnRemoveSelected', 'btnCellsAlign', 'btnOrderNodes', 'btnLayout', 'btnShowOutline', 'btnHand', 'btnTogglePropInspector'];

export const canvasNodesViewOp = canvasOperation({
  name:'view', actions, writable:false,
  description:'Inspect the active prepared scenario view and visible commands, or switch between graph and table, select exact graph nodes, reveal one of them, or show/hide the property inspector. See references/studio/canvas-nodes.md.',
  inputs:{node_ids:canvasNodeIds},
  prepare({action, node_ids}) {
    if (action === 'select_nodes' || action === 'reveal_node') {
      if (!node_ids || new Set(node_ids).size !== node_ids.length || (action === 'reveal_node' && node_ids.length !== 1))
        throw Error('Supply explicit distinct node IDs, or one node ID to reveal');
    } else if (node_ids !== undefined) throw Error('Node IDs are accepted only for selecting or revealing nodes');
  },
  output:{
    selected_node_ids:canvasNodeIds, selection_known:{type:'boolean'}, node_revealed:{type:'boolean'},
    inspector:{enum:inspectorStates},
    view:{enum:['graph', 'table']}, read_only:{type:'boolean'},
    commands:studioObjectSchema(Object.fromEntries(
      toolbar.map(name => [name, {enum:['available', 'disabled', 'unavailable']}]),
    )),
  },
  runner:runView, extras:[viewSurface, toolbar, viewButtons],
});

async function runView(page, task, runtime, poll, _evaluate, canvasSurface, receipt, viewSurface, toolbar, viewButtons) {
  const {action, node_ids, ...ids} = task.parameters;
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  const read = (apply = false) => page.evaluate(
    `(${viewSurface})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, toolbar, viewButtons, apply})},${canvasSurface})`,
  );
  const toggleInspector = action === 'show_inspector' || action === 'hide_inspector';
  let clicked = false;
  try {
    let state = await read();
    if (!state) throw Error('The active scenario view is blocked or unavailable');
    if ((toggleInspector || action === 'inspect') && state.inspector === null)
      throw Error('The property inspector state is unconfirmed');
    if (action === 'select_nodes' || action === 'reveal_node') {
      if (!state.canSelect) throw Error('The requested graph selection is unavailable');
      const confirmed = next => next?.selection_known &&
        JSON.stringify(next.selected_node_ids) === JSON.stringify([...node_ids].sort()) &&
        (action !== 'reveal_node' || next.node_revealed);
      if (!confirmed(state)) {
        clicked = true;
        await read(true);
        state = await poll(page, task.deadline, async () => {
          const next = await read();
          return confirmed(next) ? next : null;
        }, {label:'requested node selection'});
      }
    } else if (action !== 'inspect') {
      const confirmed = next => next && (toggleInspector
        ? next.inspector !== null && (next.inspector !== 'closed') === (action === 'show_inspector')
        : next.view === action);
      if (!confirmed(state)) {
        if (!state.point) throw Error('The requested scenario view button is unavailable');
        clicked = true;
        await page.mouse.click(state.point.x, state.point.y);
        state = await poll(page, task.deadline, async () => {
          const after = await read();
          return confirmed(after) ? after : null;
        }, {label:'requested scenario view'});
      }
    }
    const {point, canSelect, inspector, ...output} = state;
    return finish('SUCCEEDED', {effectPossible:clicked, output:{...ids, ...output, inspector:inspector ?? 'selection_unknown'}});
  } catch (error) {
    return finish(clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function viewSurface(runtime, {task, toolbar, viewButtons, apply}, surface) {
  const state = surface(runtime, task);
  if (!state) return null;
  const {view, readOnly, control, point, graph, model, canvas} = state;
  const {action, node_ids} = task.parameters;
  const diagram = model.FDiagram;
  const nodes = diagram.FNodes?.FCollection;
  const graphSelection = view === 'graph' && Array.isArray(nodes) && nodes.length <= 200 &&
    typeof graph.getSelectionCells === 'function';
  const byCell = new Map(graphSelection ? nodes.map(node => [node.FCell, node]) : []);
  const matches = (node_ids ?? []).map(id => graphSelection ? nodes.filter(node => node.FGuid === id) : []);
  const reveal = action === 'reveal_node';
  const canSelect = graphSelection && node_ids && matches.every(nodes => nodes.length === 1 && nodes[0].FCell) &&
    typeof diagram.SelectItems === 'function' && (!reveal || typeof diagram.ScrollObjToVisible === 'function');
  if (apply) {
    runtime.need(canSelect, 'The requested graph selection changed');
    const chosen = matches.map(([node]) => node);
    diagram.SelectItems(chosen, []);
    if (reveal) diagram.ScrollObjToVisible(chosen[0]);
    return null;
  }

  const cells = graphSelection ? graph.getSelectionCells() : [];
  const selected = cells.map(cell => byCell.get(cell)?.FGuid).filter(id => typeof id === 'string').sort();
  const drawing = reveal && canSelect ? graph.view?.getState(matches[0][0].FCell)?.shape?.node : null;
  const rect = runtime.visible(drawing) && canvas.contains(drawing) ? drawing.getBoundingClientRect() : null;
  const frame = canvas.getBoundingClientRect();
  const nodeRevealed = Boolean(rect && rect.x < frame.x + frame.width && rect.x + rect.width > frame.x &&
    rect.y < frame.y + frame.height && rect.y + rect.height > frame.y);
  const commands = Object.fromEntries(toolbar.map(name => {
    const element = control(name);
    const cmp = runtime.native(element);
    const disabled = element?.disabled || cmp?.isDisabled?.() || cmp?.disabled || element?.closest(
      '.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]',
    );
    return [name, !cmp ? 'unavailable' : disabled ? 'disabled' : 'available'];
  }));
  const known = Boolean(graphSelection && selected.length === cells.length);
  const ownNode = known && selected.length === 1 ? byCell.get(cells[0]) : null;
  const toggle = runtime.native(control('btnTogglePropInspector'));
  const panel = control('PropertyInspector');
  const owner = model.FPropertyInspector;
  const ownedPanel = owner?.FView?.el?.dom;
  let inspector = null;
  if ((!toggle || toggle.pressed === false) && !panel && !runtime.visible(ownedPanel)) {
    inspector = 'closed';
  } else if (toggle?.pressed === true && panel && panel === ownedPanel) {
    const tree = control('PropertyInspector;trpInspector');
    const stub = control('PropertyInspector;cntStubView');
    const label = control('PropertyInspector;lblStubView');
    const treeVisible = Boolean(panel.contains(tree) && runtime.native(tree));
    const stubVisible = Boolean(panel.contains(stub) && stub.contains(label) && runtime.native(stub) && runtime.native(label));
    if (treeVisible !== stubVisible) {
      inspector = !known ? 'selection_unknown' : !ownNode ? 'no_selected_node' :
        ownNode.FLocked === true || ownNode.FRunning === true ? 'node_locked' :
        treeVisible && ownNode.data && owner.FModelNode === ownNode.data ? 'node_selected' : 'selection_unknown';
    }
  }
  return {
    view, read_only:readOnly, commands, selected_node_ids:selected, inspector,
    selection_known:known, node_revealed:nodeRevealed, canSelect:Boolean(canSelect),
    point:Object.hasOwn(viewButtons, action) ? point(viewButtons[action]) : null,
  };
}
