import {canvasCommandState, canvasNodeBody, canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const buttons = ['Setting', 'Visualizers', 'Actions', 'Info'];
const availability = {enum:['available', 'disabled', 'unavailable']};

export const canvasNodesCommandsOp = canvasOperation({
  name:'commands', actions:['inspect'], writable:false,
  description:'Inspect visible commands on an exact graph node and availability of its scheduler menu item. See references/studio/canvas-nodes-commands.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA},
  prepare({node_id}) {
    if (!node_id) throw Error('Supply one graph node ID');
  },
  output:{
    node_id:STUDIO_ID_SCHEMA, scheduler:availability,
    node_buttons:studioObjectSchema(Object.fromEntries(buttons.map(name => [name, availability]))),
  },
  runner:runCommands, extras:[commandsSurface, buttons, canvasCommandState, canvasNodeBody, layoutInventory],
});

async function runCommands(page, task, runtime, poll, _evaluate, surface, receipt, readCommands, buttons, commandState, nodeBody, inventory) {
  const {action, ...ids} = task.parameters;
  const read = (phase, graphBefore) => page.evaluate(
    '(' + readCommands + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase, buttons, graphBefore}) + ',' + surface + ',' + commandState + ',' + nodeBody +
      ',' + inventory + ')',
  );
  let clicked = false;
  try {
    const before = await read('start');
    let point = before?.point;
    if (before?.dismiss) {
      clicked = true;
      await page.mouse.click(before.dismiss.x, before.dismiss.y);
      point = await poll(page, Math.min(task.deadline, Date.now() + 1000),
        () => read('uncovered', before.graphBefore), {label:'uncovered node body'});
    }
    if (!point) throw Error('The requested node body is not reachable');
    clicked = true;
    await page.mouse.click(point.x, point.y, {button:'right'});
    const {scheduler} = await poll(page, task.deadline, () => read('menu'), {label:'owned node context menu'});
    if (!await read('close')) throw Error('The owned node context menu could not be closed');
    await poll(page, task.deadline, () => read('settled'), {label:'closed node context menu'});
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:clicked,
      output:{...ids, scheduler, node_buttons:before.node_buttons}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function commandsSurface(rt, {task, phase, buttons, graphBefore}, surface, commandState, nodeBody, inventory) {
  const state = surface(rt, task, {allowMenus:phase === 'menu' || phase === 'close'});
  if (!state || state.view !== 'graph') return null;
  const {model, graph, canvas, overlays} = state;
  const node = rt.one(model.FDiagram.FNodes.FCollection.filter(node => node.FGuid === task.parameters.node_id), 'command owner');
  const drawing = graph.view?.getState(node?.FCell)?.shape?.node;
  const tid = drawing?.getAttribute('data-tid');
  rt.need(rt.visible(drawing) && canvas.contains(drawing) && tid?.includes(';Graph;'), 'The requested node is not visible');
  const availability = el => {
    const status = commandState(el, rt.native(el));
    return status === 'available' && !rt.hitPoint(el) ? 'unavailable' : status;
  };
  if (phase === 'menu' || phase === 'close') {
    if (!overlays.menus.length) return null;
    const menu = rt.one(overlays.menus, 'node context menu');
    const cells = graph.getSelectionCells();
    rt.need(menu === model.FNodeContextMenu?.el?.dom && menu.getAttribute('data-tid') === 'mn' &&
      cells.length === 1 && cells[0] === node.FCell, 'The context menu does not belong to the requested node');
    if (phase === 'close') {
      const cmp = rt.native(menu);
      rt.need(typeof cmp?.hide === 'function', 'The node context menu cannot be dismissed');
      cmp.hide();
      return true;
    }
    const item = rt.inside(menu, 'mn;mniAddSchedulerJobByNode');
    return {scheduler:rt.native(item) ? availability(item) : 'unavailable'};
  }
  if (phase === 'settled') return true;
  const body = commandState(drawing, rt.native(drawing)) === 'available' ? nodeBody(rt, state, node, drawing) : null;
  if (phase === 'uncovered') {
    rt.need(JSON.stringify(inventory(rt, model.FDiagram)) === graphBefore, 'The graph changed before opening the menu');
    return body && !body.overlayVisible() ? body.points.find(body.hits) : null;
  }
  const node_buttons = Object.fromEntries(buttons.map(name => [name, availability(rt.inside(canvas, tid + ';' + name))]));
  const point = body?.points.find(body.hits);
  if (point) return {point, node_buttons};
  const dismiss = body?.emptyPoint();
  return dismiss ? {dismiss, node_buttons, graphBefore:JSON.stringify(inventory(rt, model.FDiagram))} : null;
}
