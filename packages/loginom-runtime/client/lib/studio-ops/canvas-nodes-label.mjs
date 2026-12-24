import {canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA} from './shared-browser.mjs';

const label = {type:'string', maxLength:5000};
const actions = ['inspect', 'set_auto', 'set_manual', 'refresh'];

export const canvasNodesLabelOp = canvasOperation({
  name:'label', actions, writable:true,
  description:'Inspect or set the automatic title mode of one node. Refresh an automatic title only with the expected new label. The node GUID and connections must survive title redraw. For a standard manual rename use dock_scenario_rename. See references/studio/canvas-nodes.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA, expected_label:label},
  output:{node_id:STUDIO_ID_SCHEMA, label, automatic:{type:'boolean'}},
  prepare({action, node_id, expected_label}) {
    if (!node_id || (action === 'refresh' ? !expected_label?.trim() : expected_label !== undefined))
      throw Error('Supply one node ID and, only for refresh, the expected automatic title');
  },
  runner:runLabel, extras:[labelSurface, layoutInventory],
});

async function runLabel(page, task, runtime, poll, _evaluate, surface, receipt, readLabel, inventory) {
  const {action, node_id, expected_label, ...ids} = task.parameters;
  const read = step => page.evaluate(
    `(${readLabel})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step})},${surface},${inventory})`,
  );
  const settle = (step, label) => poll(page, task.deadline, () => read(step), {label});
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  const same = (before, after) => before.stamp === after.stamp;
  let effect = false;
  try {
    const before = await read('drawing');
    if (!before?.point) throw Error('The active node label is not reachable');
    const open = async state => {
      effect = true;
      await page.mouse.click(state.point.x, state.point.y, {button:'right'});
      return settle('menu', 'the selected node label menu');
    };
    const close = async () => {
      if (!await read('close')) throw Error('The owned label menu could not be closed');
      return settle('drawing', 'unblocked node label');
    };
    let menu = await open(before);
    if (!same(before, menu) || menu.label !== before.label) throw Error('The node or graph changed before the label command');
    const desired = action === 'set_manual' ? false : action === 'inspect' ? menu.automatic : true;
    const change = action === 'refresh' || menu.automatic !== desired;
    if (change) {
      if (!menu.command || (action === 'refresh' && !menu.automatic)) {
        const after = await close();
        if (!same(before, after) || after.label !== before.label) throw Error('The graph changed while closing the label menu');
        return finish('FAILED', {effectPossible:true, cleanupComplete:true, code:'CANVAS_NODES_LABEL_UNAVAILABLE'});
      }
      await page.mouse.click(menu.command.x, menu.command.y);
      const refreshed = await settle('drawing', 'the refreshed label drawing');
      if (!same(before, refreshed) || !refreshed.point) throw Error('The label command changed another graph field');
      menu = await open(refreshed);
    }
    const after = await close();
    if (!same(before, after) || menu.automatic !== desired || menu.label !== after.label ||
      (action === 'set_manual' && after.label !== before.label) ||
      (action === 'refresh' && after.label !== expected_label))
      throw Error('The requested title mode or label could not be verified');
    return finish('SUCCEEDED', {effectPossible:effect, output:{...ids, node_id, automatic:menu.automatic, label:after.label}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function labelSurface(rt, {task, step}, surface, inventory) {
  const onMenu = step === 'menu' || step === 'close';
  const state = surface(rt, task, {allowMenus:onMenu});
  if (!state || state.view !== 'graph' || state.readOnly) return null;
  const {graph, model, canvas, overlays} = state;
  const diagram = model.FDiagram;
  const {node_id, action} = task.parameters;
  const node = rt.one(diagram.FNodes.FCollection.filter(node => node.FGuid === node_id), 'label node');
  const label = node?.FLabel;
  rt.need(node && !node.FLocked && !node.FRunning && node !== diagram.GenericInputNode &&
    node !== diagram.GenericOutputNode && node.FIconCls !== 'bg-vendor-icon-modelvariables' &&
    label?.parent === node && label.FCell?.parent === node.FCell && typeof label.FRawValue === 'string',
    'The original unlocked node label is unavailable');
  const stamp = JSON.stringify(inventory(rt, diagram, null, node_id));
  if (!onMenu) {
    const drawing = graph.view?.getState(label.FCell)?.text?.node;
    const point = drawing && canvas.contains(drawing) ? rt.hitPoint(drawing) : null;
    return {point, stamp, label:label.FRawValue};
  }

  if (!overlays.menus.length) return null;
  const menu = rt.one(overlays.menus, 'node label menu');
  const items = graph.getSelectionCells();
  rt.need(items.length === 1 && (items[0] === node.FCell || items[0] === label.FCell),
    'The node label menu does not match the live selection');
  const toggle = rt.inside(menu, 'mn;mniGenerateNodeTitle');
  const automatic = rt.native(toggle)?.checked;
  rt.need(typeof automatic === 'boolean', 'The original automatic title toggle is unavailable');
  if (step === 'close') {
    const cmp = rt.native(menu);
    rt.need(typeof cmp?.hide === 'function', 'The original title menu cannot be dismissed');
    cmp.hide();
    return true;
  }
  const item = action === 'refresh' ? rt.inside(menu, 'mn;mniRefreshGeneratedTitle') : toggle;
  return {automatic, stamp, label:label.FRawValue, command:rt.native(item) && rt.hitPoint(item)};
}
