import {canvasNodeBody, canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const alignment = {
  align_left:['mniVerticalAlignLeft', 'x', 'width', 0],
  align_center:['mniVerticalAlighCenter', 'x', 'width', 0.5],
  align_right:['mniVerticalAlignRight', 'x', 'width', 1],
  align_top:['mniHorizontalAlignTop', 'y', 'height', 0],
  align_middle:['mniHorizontalAlignCenter', 'y', 'height', 0.5],
  align_bottom:['mniHorizontalAlignBottom', 'y', 'height', 1],
};
const actions = [...Object.keys(alignment), 'auto_layout', 'bring_front', 'send_back', 'move_node'];
const menuActions = {
  ...Object.fromEntries(Object.entries(alignment).map(([action, [item]]) => [action, ['btnCellsAlign', item]])),
  bring_front:['btnOrderNodes', 'btnOrderNodesFront'],
  send_back:['btnOrderNodes', 'btnOrderNodesBack'],
};
const coordinate = {type:'number', minimum:0, maximum:10000};
const position = studioObjectSchema({node_id:STUDIO_ID_SCHEMA, x:{type:'number'}, y:{type:'number'}});

export const canvasNodesLayoutOp = canvasOperation({
  name:'layout', actions, writable:true,
  description:'Align explicit nodes by an edge or center, change their stacking order, run automatic layout, or move one selected node to model coordinates x/y (8 px grid). Verify model positions and connections. See references/studio/canvas-nodes.md.',
  inputs:{node_ids:canvasNodeIds, x:coordinate, y:coordinate},
  output:{
    positions:{type:'array', maxItems:200, items:position},
    links_preserved:{const:true}, draw_order:canvasNodeIds,
  },
  prepare({action, node_ids = [], x, y}) {
    if (action === 'move_node') {
      if (node_ids.length !== 1 || x === undefined || y === undefined)
        throw Error('Supply one selected node ID and model coordinates x and y');
      return;
    }
    if (x !== undefined || y !== undefined) throw Error('Coordinates are accepted only for moving one node');
    if (action === 'auto_layout') {
      if (node_ids.length) throw Error('Automatic layout applies to the whole graph');
      return;
    }
    if (node_ids.length < (Object.hasOwn(alignment, action) ? 2 : 1) || new Set(node_ids).size !== node_ids.length)
      throw Error('Supply distinct node IDs (at least two for alignment)');
  },
  runner:runLayout, extras:[layoutSurface, layoutInventory, menuActions, alignment, canvasNodeBody],
});

async function runLayout(page, task, runtime, poll, _evaluate, surface, receipt, readLayout, inventory, menuActions, alignment, nodeBody) {
  const {action, node_ids, x, y, ...ids} = task.parameters;
  const read = (step, before, allowDismiss = false) => page.evaluate(
    `(${readLayout})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step, before, menuActions, movedTo, allowDismiss,
      openingAttempted:step === 'open' && effect})},${surface},${inventory},${nodeBody})`,
  );
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  const targets = new Set(node_ids ?? []);
  const auto = action === 'auto_layout';
  const [alignmentItem, axis, size, offset] = alignment[action] ?? [];
  const align = Boolean(alignmentItem);
  const move = action === 'move_node';
  const movedTo = move ? {x:Math.round(x / 8) * 8, y:Math.round(y / 8) * 8} : null;
  let effect = false;
  try {
    const before = await read('read');
    if (!before) throw Error('The active graph is unavailable');
    const chosen = before.positions.filter(node => auto || targets.has(node.node_id));
    if ((!auto && chosen.length !== targets.size) || chosen.some(node => node.locked || (!auto && node.system)))
      throw Error('Select existing unlocked user nodes');
    const selectedOrder = before.drawOrder.filter(id => targets.has(id));
    const remainingOrder = before.drawOrder.filter(id => !targets.has(id));
    const expectedOrder = action === 'send_back'
      ? [...selectedOrder, ...remainingOrder] : [...remainingOrder, ...selectedOrder];
    const aligned = state => {
      const values = state.positions.filter(node => targets.has(node.node_id))
        .map(node => node[axis] + offset * node[size]);
      return values.length === chosen.length && values.every(value => Math.abs(value - values[0]) < 1e-6);
    };
    const ordered = state => JSON.stringify(state.drawOrder) === JSON.stringify(expectedOrder);
    const moved = state => state.positions.some(node => targets.has(node.node_id) &&
      node.x === movedTo.x && node.y === movedTo.y);
    const reached = align ? aligned : move ? moved : ordered;
    if (auto && chosen.some(node => !node.system)) {
      const point = await read('auto', before);
      if (!point) throw Error('The automatic layout command is unavailable');
      effect = true;
      await page.mouse.click(point.x, point.y);
    } else if (move && !moved(before)) {
      let plan = await read('move', before, true);
      if (plan?.dismiss) {
        try {
          effect = true;
          await page.mouse.click(plan.dismiss.x, plan.dismiss.y);
          await poll(page, Math.min(task.deadline, Date.now() + 1000), () => read('uncovered', before),
            {label:'uncovered node body'});
        } finally {
          if (!await read('restore', before)) throw Error('The original node selection could not be restored');
          effect = false;
        }
        plan = await read('move', before);
      }
      if (!plan) throw Error('The one selected node and its destination must be reachable inside the active graph');
      await page.mouse.move(plan.from.x, plan.from.y);
      const hovered = await read('hover', before);
      if (!hovered) throw Error('The drag target changed before mouse down');
      if (JSON.stringify(hovered) !== JSON.stringify(plan)) {
        plan = hovered;
        await page.mouse.move(plan.from.x, plan.from.y);
        if (!await read('check', before)) throw Error('The drag target changed before mouse down');
      }
      effect = true;
      await page.mouse.down();
      try {
        await page.mouse.move(plan.to.x, plan.to.y, {steps:12});
      } finally {
        await page.mouse.up();
      }
    } else if (!auto && !move && !reached(before)) {
      await poll(page, task.deadline, async () => {
        const opened = await read('open', before).catch(error => {
          effect = true;
          throw error;
        });
        if (opened?.waiting) return null;
        if (opened?.refused) throw Error(opened.refused);
        effect = true;
        return opened === true ? true : null;
      }, {label:'the owned layout menu'});
      const point = await poll(page, task.deadline, () => read('menu', before), {label:'the owned layout menu item'});
      await page.mouse.click(point.x, point.y);
    }
    let last = null;
    const after = await poll(page, task.deadline, async () => {
      const current = await read('read');
      if (!current) {
        last = null;
        return null;
      }
      if (current.topology !== before.topology) throw Error('The graph inventory or connections changed');
      if (!auto && !reached(current)) return null;
      if (current.positions.some((node, i) => {
        const old = before.positions[i];
        if (auto) return node.system && (node.x !== old.x || node.y !== old.y);
        if (move && targets.has(node.node_id)) return false;
        if (align && targets.has(node.node_id)) return axis === 'x' ? node.y !== old.y : node.x !== old.x;
        return node.x !== old.x || node.y !== old.y;
      }))
        throw Error('An unrelated coordinate changed');
      const stamp = JSON.stringify(current);
      const stable = stamp === last;
      last = stamp;
      return stable ? current : null;
    }, {label:'stable positions and preserved connections'});
    const positions = after.positions.filter(node => auto || targets.has(node.node_id))
      .map(({node_id, x, y}) => ({node_id, x, y}));
    return finish('SUCCEEDED', {effectPossible:effect, output:{...ids, positions, links_preserved:true, draw_order:after.drawOrder}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function layoutSurface(rt, {task, step, before, menuActions, movedTo, allowDismiss, openingAttempted}, surface, inventory, nodeBody) {
  let selectedOrOpened = false;
  try {
    const state = surface(rt, task, {allowMenus:step === 'menu' || openingAttempted});
    if (!state && step === 'read') return null;
    if (!state || state.view !== 'graph' || state.readOnly) throw Error('The writable active graph is unavailable');
    const {graph, model, control, overlays} = state;
    const diagram = model.FDiagram;
    const layer = task.parameters.action === 'send_back' || task.parameters.action === 'bring_front';
    if (['move', 'hover', 'check', 'uncovered', 'restore'].includes(step)) {
      const {canvas} = state;
      const {prepare} = rt.requireSession();
      const previous = prepare.canvasNodeMove;
      const [id] = task.parameters.node_ids;
      const node = diagram.FNodes.FCollection.find(node => node.FGuid === id);
      const cell = node?.FCell;
      const sameNode = previous?.op === task.operationId && previous.graph === graph &&
        previous.node === node && previous.cell === cell;
      const cells = graph.getSelectionCells();
      const selected = cells.length === 1 && cells[0] === cell;
      if (step === 'restore') {
        delete prepare.canvasNodeMove;
        if (!sameNode || !previous.dismiss) return null;
        if (selected) return true;
        if (cells.length !== 0) return null;
        diagram.SelectItems([node], []);
        const restored = graph.getSelectionCells();
        return restored.length === 1 && restored[0] === cell;
      }
      const current = inventory(rt, diagram);
      rt.need(JSON.stringify(current) === JSON.stringify(before), 'The graph changed before the drag');
      const shape = graph.view?.getState(cell)?.shape?.node;
      const body = nodeBody(rt, state, node, shape);
      if (step === 'uncovered') {
        if (!sameNode || !previous.dismiss || cells.length !== 0 || !body || body.overlayVisible()) return null;
        return body.points.some(body.hits);
      }
      delete prepare.canvasNodeMove;
      const scale = graph.view?.scale;
      const position = current.positions.find(node => node.node_id === id);
      if (!selected || !body || !position || !Number.isFinite(scale) || scale <= 0 ||
        position.locked || position.system ||
        (typeof graph.isCellMovable === 'function' && !graph.isCellMovable(cell))) return null;
      const box = canvas.getBoundingClientRect();
      const insideCanvas = point => point.x > box.x + 8 && point.x < box.x + box.width - 8 &&
        point.y > box.y + 8 && point.y < box.y + box.height - 8;
      const planAt = from => {
        if (!insideCanvas(from) || !body.hits(from)) return null;
        const to = {x:from.x + (movedTo.x - position.x) * scale, y:from.y + (movedTo.y - position.y) * scale};
        return insideCanvas(to) && canvas.contains(document.elementFromPoint(to.x, to.y)) ? {from, to} : null;
      };
      if (step !== 'move') {
        if (!sameNode || !previous.plan || previous.shape !== shape) return null;
        const plan = planAt(previous.plan.from);
        if (JSON.stringify(plan) === JSON.stringify(previous.plan)) return plan;
        if (step === 'check') return null;
      }
      for (const point of body.points) {
        const plan = planAt(point);
        if (!plan) continue;
        prepare.canvasNodeMove = {op:task.operationId, graph, node, cell, shape, plan};
        return plan;
      }
      if (allowDismiss && typeof diagram.SelectItems === 'function') {
        const dismiss = body.emptyPoint();
        if (dismiss) {
          prepare.canvasNodeMove = {op:task.operationId, graph, node, cell, dismiss};
          return {dismiss};
        }
      }
      return null;
    }
    const current = inventory(rt, diagram, layer ? state.canvas : null);
    if (step === 'read') return current;
    rt.need(JSON.stringify(current) === JSON.stringify(before), 'The graph changed before alignment');

    if (step === 'auto') return state.point('btnLayout');
    const [buttonName, itemName] = menuActions[task.parameters.action];
    const button = control(buttonName);
    const cmp = rt.native(button);
    const menuCmp = cmp?.getMenu?.() ?? cmp?.menu;
    const menu = menuCmp?.el?.dom;
    const nodes = task.parameters.node_ids.map(id => diagram.FNodes.FCollection.find(node => node.FGuid === id));
    const selected = () => {
      const cells = graph.getSelectionCells();
      return cells.length === nodes.length && nodes.every(node => cells.includes(node.FCell));
    };
    if (step === 'open') {
      if (openingAttempted) {
        rt.need(nodes.every(Boolean) && selected(), 'The original layout selection is unavailable');
        if (overlays.menus.length) {
          rt.need(overlays.menus.length === 1 && overlays.menus[0] === menu, 'A different layout menu is visible');
          return true;
        }
      }
      rt.need(button && cmp && typeof cmp.showMenu === 'function' && typeof diagram.SelectItems === 'function' &&
        !rt.visible(menu) && nodes.every(Boolean), 'The owned layout command is unavailable');
      const buffer = Number.isFinite(menuCmp?.menuClickBuffer) ? menuCmp.menuClickBuffer : 0;
      if (buffer > 0 && Number.isFinite(menuCmp?.lastHide) && Date.now() - menuCmp.lastHide < buffer)
        return {waiting:true};
      // Selection is a Studio effect even if the command later becomes disabled.
      selectedOrOpened = true;
      diagram.SelectItems(nodes, []);
      if (!selected() || !rt.hitPoint(button)) return null;
      cmp.showMenu();
      return rt.visible(menuCmp?.el?.dom) ? true : null;
    }

    rt.need(selected(), 'The original layout menu and selection are unavailable');
    if (!overlays.menus.length) return null;
    rt.need(overlays.menus.length === 1 && overlays.menus[0] === menu,
      'The original layout menu and selection are unavailable');
    const item = rt.one(rt.all('[data-tid]', menu).filter(el => {
      const tid = el.getAttribute('data-tid');
      return tid === itemName || tid.endsWith(';' + itemName);
    }), 'layout menu item');
    return rt.native(item) && rt.hitPoint(item);
  } catch (error) {
    if (step === 'open' && !selectedOrOpened) return {refused:String(error.message).slice(0, 240)};
    throw error;
  }
}

export function layoutInventory(rt, diagram, canvas, mutableLabelId) {
  const nodes = diagram.FNodes?.FCollection;
  const links = diagram.FLinks?.FCollection;
  const annotations = diagram.FAnnotation?.FCollection;
  rt.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400 &&
    Array.isArray(annotations) && annotations.length <= 200, 'The native diagram inventory is incomplete');
  const port = endpoint => {
    const node = endpoint?.parent;
    rt.need(nodes.includes(node), 'An endpoint does not belong to the active graph');
    const index = endpoint.FPortIndex ?? node.FPorts?.[endpoint.FType]?.FCollection?.indexOf(endpoint);
    const identity = endpoint.FGuid || (
      endpoint === node.FOrderInputPort ? 'order-input' : endpoint === node.FOrderOutputPort ? 'order-output' :
      Number.isInteger(index) && index >= 0 ? [endpoint.FType, endpoint.FSubType, index] : null
    );
    rt.need(identity, 'Native port identity is unavailable');
    return [node.FGuid, identity];
  };
  const idOrder = (a, b) => a[0].localeCompare(b[0]);
  const geometry = cell => {
    const rect = cell?.geometry;
    rt.need(rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite), 'Model geometry is unavailable');
    return rect;
  };
  const records = nodes.map(node => {
    const {x, y, width, height} = geometry(node.FCell);
    rt.need(typeof node.FGuid === 'string' && node.FGuid.length, 'Native node identity is unavailable');
    return {
      node_id:node.FGuid, x, y, width, height, label:node.FLabel?.FRawValue ?? null, icon:node.FIconCls ?? null,
      locked:node.FLocked === true || node.FRunning === true,
      system:node === diagram.GenericInputNode || node === diagram.GenericOutputNode ||
        node.FIconCls === 'bg-vendor-icon-modelvariables' || globalThis.mx?.Graph?.IsSideNode?.(node) === true,
    };
  }).sort((a, b) => a.node_id.localeCompare(b.node_id));
  rt.need(new Set(records.map(node => node.node_id)).size === records.length, 'Native node identities are ambiguous');
  const connections = links.map(link => {
    rt.need(typeof link.FGuid === 'string' && link.FGuid.length, 'Native link identity is unavailable');
    return [link.FGuid, port(link.FSourcePort), port(link.FTargetPort)];
  }).sort(idOrder);
  rt.need(new Set(connections.map(([id]) => id)).size === connections.length, 'Native link identities are ambiguous');
  const notes = annotations.map(note => {
    const {x, y, width, height} = geometry(note.FCell);
    return [note.FGuid, note.FRawValue, note.FStyleNum, x, y, width, height];
  }).sort();
  const positions = records.map(({node_id, x, y, width, height, locked, system}) => ({node_id, x, y, width, height, locked, system}));
  const topology = JSON.stringify([
    records.map(({node_id, label, icon, width, height}) => [node_id, node_id === mutableLabelId ? null : label, icon, width, height]),
    connections, notes,
  ]);
  let drawOrder = [];
  if (canvas) {
    const view = diagram.FmxGraph.view;
    const drawings = new Map(nodes.map(node => [view?.getState(node.FCell)?.shape?.node, node.FGuid]));
    drawOrder = [...canvas.querySelectorAll('g')].filter(el => drawings.has(el)).map(el => drawings.get(el));
    rt.need(drawOrder.length === nodes.length, 'The rendered stacking order is incomplete');
  }
  return {positions, topology, drawOrder};
}
