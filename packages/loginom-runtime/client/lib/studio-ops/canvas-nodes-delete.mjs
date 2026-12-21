import {canvasCommandState, canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';

export const canvasNodesDeleteOp = canvasOperation({
  name:'delete_selection', actions:['cancel', 'delete'], writable:true, destructive:true,
  description:'Cancel or explicitly confirm deletion of already selected graph nodes. Verifies the exact group prompt and both graph inventories. See references/studio/canvas-nodes-commands.md.',
  inputs:{node_ids:canvasNodeIds},
  prepare({node_ids}) {
    if (!node_ids || node_ids.length < 2) throw Error('Supply at least two explicit selected user node IDs');
  },
  output:{deleted_node_ids:canvasNodeIds, removed_incident_link_ids:canvasNodeIds},
  runner:runDelete, extras:[deleteSurface, layoutInventory, canvasCommandState],
});

async function runDelete(page, task, runtime, poll, _evaluate, surface, receipt, readDelete, inventory, commandState) {
  const {action, node_ids, ...ids} = task.parameters;
  const targets = new Set(node_ids);
  const read = step => page.evaluate(
    `(${readDelete})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step})},${surface},${inventory},${commandState})`,
  );
  let clicked = false;
  try {
    const before = await read('start');
    if (!before?.point && !before?.keyboard) throw Error('The group deletion command is unavailable');
    const [nodes, links, notes] = JSON.parse(before.graph.topology);
    const incident = ([, from, to]) => targets.has(from[0]) || targets.has(to[0]);
    const removed = links.filter(incident).map(([id]) => id);
    if (removed.length > 200) throw Error('Too many incident connections to verify');
    const deleting = action === 'delete';
    const expected = deleting ? {
      ...before.graph,
      positions:before.graph.positions.filter(node => !targets.has(node.node_id)),
      topology:JSON.stringify([nodes.filter(([id]) => !targets.has(id)), links.filter(link => !incident(link)), notes]),
    } : before.graph;
    if (before.keyboard) {
      const current = await read('start');
      if (!current?.keyboard || JSON.stringify(current.graph) !== JSON.stringify(before.graph))
        throw Error('The graph, selection or focus changed before Delete');
      clicked = true;
      await page.keyboard.press('Delete');
    } else {
      clicked = true;
      await page.mouse.click(before.point.x, before.point.y);
    }
    const confirmation = await poll(page, task.deadline, () => read('dialog'), {label:'exact group deletion confirmation'});
    if (JSON.stringify(confirmation.graph) !== JSON.stringify(before.graph))
      throw Error('The graph changed while opening the group confirmation');
    await page.mouse.click(confirmation.point.x, confirmation.point.y);
    let verified = false;
    await poll(page, task.deadline, async () => {
      const after = await read(deleting ? 'deleted' : 'cancelled');
      const matches = after !== null && JSON.stringify(after.graph) === JSON.stringify(expected);
      const stable = matches && verified;
      verified = matches;
      return stable;
    }, {label:'expected graph and selection after group confirmation'});
    return receipt(task, {
      actionKey:task.key, status:'SUCCEEDED', effectPossible:deleting,
      output:{...ids, deleted_node_ids:deleting ? node_ids : [], removed_incident_link_ids:deleting ? removed : []},
    });
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function deleteSurface(rt, {task, step}, surface, inventory, commandState) {
  const {node_ids, action} = task.parameters;
  let dialog = null;
  let point = null;
  if (step === 'dialog') {
    const {dialogs} = rt.classifyOverlays();
    if (dialogs.length === 0) return null;
    dialog = rt.one(dialogs, 'group deletion confirmation');
    const title = rt.native(dialog)?.getTitle?.();
    const message = rt.inside(dialog, 'msgbox;cnt;cnt;cmp') ?? rt.inside(dialog, 'msgbox;cnt;cnt');
    const count = /^Удалить выделенные объекты\?\s*•\s*Узлы:\s*(\d+)$/.exec(rt.text(message))?.[1];
    rt.need(title === 'Loginom 7.4.2' && count === String(node_ids.length),
      'The dialog does not confirm exactly the requested group of nodes');
    const button = action === 'delete'
      ? rt.control(dialog, 'msgbox;tlb;yes', 'Удалить')
      : rt.control(dialog, 'msgbox;tlb;no', 'Нет');
    point = rt.hitPoint(button);
    rt.need(point, 'The intended group confirmation button is unavailable');
  }

  const state = surface(rt, task, {expectedModal:dialog, allowFormLockMask:Boolean(dialog)});
  if (!state || state.view !== 'graph' || state.readOnly) return null;
  const diagram = state.model.FDiagram;
  const graph = inventory(rt, diagram, null);
  const cells = state.graph.getSelectionCells();
  if (step === 'deleted') {
    if (cells.length !== 0) return null;
  } else {
    const nodes = diagram.FNodes.FCollection.filter(node => node_ids.includes(node.FGuid));
    const selected = nodes.length === node_ids.length && cells.length === nodes.length &&
      nodes.every(node => cells.includes(node.FCell));
    rt.need(selected && !graph.positions.some(node => node_ids.includes(node.node_id) && (node.locked || node.system)),
      'The requested selection must contain only the exact unlocked user nodes');
  }
  if (step !== 'start') return {point, graph};
  point = state.point('btnRemoveSelected');
  const {canvas, form} = state;
  if (point || document.activeElement !== canvas) return {point, graph};
  const base = form.getAttribute('data-tid');
  const controls = form.querySelectorAll('[data-tid=' + JSON.stringify(base + ';btnRemoveSelected') + ']');
  const hidden = rt.one([...controls], 'group deletion command');
  const cmp = rt.native(hidden);
  const keyboard = Boolean(cmp && !rt.visible(hidden) && hidden.matches('a.x-btn.x-toolbar-item') &&
    commandState(hidden, cmp) === 'available' && hidden.getAttribute('data-qtip') === 'Удалить выбранное... (Delete)' &&
    hidden.parentElement?.closest('[data-tid]')?.getAttribute('data-tid') === base + ';tlbModel');
  return {keyboard, graph};
}
