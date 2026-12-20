import {canvasCommandState, canvasNodeBody, canvasOperation} from './canvas-nodes-browser.mjs';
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
  runner:runCommands, extras:[commandsSurface, buttons, canvasCommandState, canvasNodeBody],
});

async function runCommands(page, task, runtime, poll, _evaluate, surface, receipt, readCommands, buttons, commandState, nodeBody) {
  const {action, ...ids} = task.parameters;
  const read = phase => page.evaluate(
    '(' + readCommands + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase, buttons}) + ',' + surface + ',' + commandState + ',' + nodeBody + ')',
  );
  let clicked = false;
  try {
    const before = await read('start');
    if (!before?.point) throw Error('The requested node body is not reachable');
    clicked = true;
    await page.mouse.click(before.point.x, before.point.y, {button:'right'});
    const {scheduler} = await poll(page, task.deadline, () => read('menu'), {label:'owned node context menu'});
    await page.keyboard.press('Escape');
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

function commandsSurface(rt, {task, phase, buttons}, surface, commandState, nodeBody) {
  const state = surface(rt, task, {allowMenus:phase === 'menu'});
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
  if (phase === 'menu') {
    if (!overlays.menus.length) return null;
    const menu = rt.one(overlays.menus, 'node context menu');
    const cells = graph.getSelectionCells();
    rt.need(menu === model.FNodeContextMenu?.el?.dom && cells.length === 1 &&
      (cells[0] === node.FCell || cells[0] === node.FLabel?.FCell), 'The context menu does not belong to the requested node');
    const item = rt.inside(menu, 'mn;mniAddSchedulerJobByNode');
    return {scheduler:rt.native(item) ? availability(item) : 'unavailable'};
  }
  const body = commandState(drawing, rt.native(drawing)) === 'available' ? nodeBody(rt, state, node, drawing) : null;
  return {
    point:body?.points.find(body.hits),
    node_buttons:Object.fromEntries(buttons.map(name => [name, availability(rt.inside(canvas, tid + ';' + name))])),
  };
}
