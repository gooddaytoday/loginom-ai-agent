import {createTextRedactor} from '../redact.mjs';
import {canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';
import {
  inspectorDisplay, inspectorPanel, inspectorRecords, inspectorSelectedNode, inspectorTableNodes,
} from './canvas-nodes-inspector.mjs';
import {inspectorCells} from './property-inspector-cells.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const column = {enum:['property', 'value']};
const cellAddress = studioObjectSchema({
  path:{type:'array', maxItems:12, items:{type:'string', minLength:1, maxLength:200}},
  column,
});

export const propertyInspectorUiOp = canvasOperation({
  name:'inspector_ui',
  actions:['inspect', 'resize', 'toggle_from_menu', 'select_table_nodes', 'select', 'copy', 'sort', 'menu', 'tooltip'], writable:false,
  description:'Operate the inspector panel, its columns, rendered cells and context menu. See references/studio/canvas-nodes-inspector.md.',
  inputs:{
    node_id:STUDIO_ID_SCHEMA, cell:cellAddress, end_cell:cellAddress, column, width_px:{type:'integer', minimum:1, maximum:4096},
    menu_command:{enum:['expand', 'collapse']}, node_ids:canvasNodeIds,
  },
  prepare({action, node_id, node_ids, cell, end_cell, column, width_px, menu_command}) {
    const tableAction = action === 'select_table_nodes';
    const panelAction = action === 'inspect' || action === 'resize' || action === 'toggle_from_menu' || tableAction;
    const rangeAction = action === 'select' || action === 'copy';
    const cellAction = rangeAction || action === 'menu' || action === 'tooltip';
    if ((panelAction ? node_id : !node_id) || (cellAction !== Boolean(cell)) || (end_cell && !rangeAction) ||
      ((action === 'sort') !== Boolean(column)) || ((action === 'resize') !== Boolean(width_px)) ||
      (menu_command && action !== 'menu') || tableAction !== Boolean(node_ids))
      throw Error('Supply only the inspector arguments for the requested action');
  },
  output:{
    node_id:{...STUDIO_ID_SCHEMA, type:['string', 'null']},
    selected_node_ids:canvasNodeIds,
    card:{enum:['closed', 'tree', 'prompt', 'locked', 'unknown']},
    toggle_pressed:{type:['boolean', 'null']},
    toggle_available:{type:'boolean'},
    width_px:{type:['integer', 'null'], minimum:0},
    tree_ready:{type:'boolean'},
    tree_read_only:{type:['boolean', 'null']},
    selected_cells:{type:'integer', minimum:0},
    copy_dispatched:{type:'boolean'},
    sort:{enum:['none', 'asc', 'desc', null]},
    menu_expand:{type:['boolean', 'null']},
    menu_collapse:{type:['boolean', 'null']},
    overflow:{type:['boolean', 'null']},
    tooltip:{type:['string', 'null']},
  },
  runner:runInspectorUi,
  extras:[
    inspectorUi, inspectorPanel, inspectorRecords, inspectorSelectedNode, inspectorTableNodes,
    inspectorCells, inspectorDisplay, createTextRedactor, backgroundPoint,
  ],
});

async function runInspectorUi(page, task, runtime, poll, _evaluate, surface, receipt,
  inspect, panelFor, recordsFor, nodeFor, tableNodes, cellsFor, display, redactor, background) {
  const {action, document_id, workflow_id, column, width_px, menu_command, node_ids} = task.parameters;
  const read = (step, menuId) => page.evaluate(
    `(${inspect})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step, menuId})},${surface},
      ${panelFor},${recordsFor},${nodeFor},${tableNodes},${cellsFor},${display},${redactor},${background})`,
  );
  let effect = false;
  const drag = async (start, end) => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    try {
      await page.mouse.move(end.x, end.y, {steps:5});
    } finally {
      await page.mouse.up();
    }
  };
  try {
    const initial = await poll(page, task.deadline, () => read(), {label:'the active property inspector'});
    const success = (state, output = {}) => receipt(task, {
      actionKey:task.key, status:'SUCCEEDED', effectPossible:effect,
      output:{document_id, workflow_id, ...state.panel, selected_node_ids:[], selected_cells:0, copy_dispatched:false, sort:null,
        menu_expand:null, menu_collapse:null, overflow:null, tooltip:null, ...output},
    });
    if (action === 'inspect') return success(initial, {sort:initial.sort});
    if (action === 'select_table_nodes') {
      const expected = [...node_ids].sort();
      const matches = state => state?.ids && JSON.stringify(state.ids) === JSON.stringify(expected);
      if (matches(initial)) return success(initial, {selected_node_ids:expected});
      effect = true;
      if (!await read('select_rows')) {
        effect = false;
        throw Error('The active scenario table changed before selection');
      }
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return matches(next) ? next : null;
      }, {label:'the requested scenario table selection'});
      return success(result, {selected_node_ids:expected});
    }
    if (action === 'toggle_from_menu') {
      if (!initial.background) throw Error('There is no confirmed free area on the active diagram');
      effect = true;
      await page.mouse.click(initial.background.x, initial.background.y, {button:'right'});
      const {menu} = await poll(page, task.deadline, () => read('menu'), {label:'the scenario background inspector flag'});
      if (!menu.point) {
        await read('dismiss', menu.id);
        throw Error('The background inspector flag is unavailable');
      }
      if (menu.checked !== initial.panel.toggle_pressed) {
        await read('dismiss', menu.id);
        throw Error('The inspector state changed while opening its menu');
      }
      const open = !menu.checked;
      const confirmed = next => {
        const panel = next?.panel;
        if (!panel || panel.toggle_pressed !== open || panel.node_id !== initial.panel.node_id) return false;
        if (!open) return panel.card === 'closed';
        return panel.width_px > 0 && (panel.card === 'tree' ? panel.tree_ready :
          panel.card === 'locked' || panel.card === 'prompt' && panel.node_id === null);
      };
      await page.mouse.click(menu.point.x, menu.point.y);
      const result = await poll(page, task.deadline, async () => {
        const next = await read('verify_toggle', menu.id);
        return confirmed(next) && (!next.menu || next.menu.checked === open) ? next : null;
      }, {label:'the property inspector toggled by the background menu'});
      if (!result.menu) return success(result);
      // Check items can leave the menu open after applying the command.
      await read('dismiss', menu.id);
      const settled = await poll(page, task.deadline, async () => {
        const next = await read('verify_toggle');
        return confirmed(next) ? next : null;
      }, {label:'the changed inspector with the background menu closed'});
      return success(settled);
    }
    if (action === 'resize') {
      const current = initial.panel.width_px;
      if (current === width_px) return success(initial);
      if (!initial.drag) throw Error('The active inspector splitter is unavailable');
      effect = true;
      await drag(initial.drag.start, initial.drag.end);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        const width = next?.panel.width_px;
        return typeof width === 'number' && Math.sign(width - current) === Math.sign(width_px - current) &&
          Math.abs(width - current) <= Math.abs(width_px - current) + 1 ? next : null;
      }, {label:'the resized property inspector'});
      return success(result);
    }
    if (action === 'sort') {
      if (!initial.point || column === 'value' && initial.order.some(id => id == null))
        throw Error('The requested inspector column cannot be verified');
      const expected = column === 'property' ? {none:'asc', asc:'desc', desc:'none'}[initial.sort] : initial.sort;
      effect = true;
      await page.mouse.click(initial.point.x, initial.point.y);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next?.sort === expected && (column === 'property' || JSON.stringify(next.order) === JSON.stringify(initial.order))
          ? next : null;
      }, {label:'the native inspector sort order'});
      return success(result, {sort:result.sort});
    }
    if (action === 'menu') {
      if (!initial.start) throw Error('The requested inspector cell is outside the visible grid');
      effect = true;
      await page.mouse.click(initial.start.x, initial.start.y, {button:'right'});
      const {menu} = await poll(page, task.deadline, () => read('menu'), {label:'the selected cell’s inspector menu'});
      if (menu_command && menu.point) await page.mouse.click(menu.point.x, menu.point.y);
      else if (!await read('dismiss') || menu_command) throw Error('The requested inspector menu command is unavailable');
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next && (!menu_command || next.menuResult) ? next : null;
      }, {label:'the closed inspector menu and its result'});
      return success(result, {menu_expand:menu.expand, menu_collapse:menu.collapse, selected_cells:result.selected ? 1 : 0});
    }
    if (action === 'tooltip') {
      if (!initial.hover || initial.tipVisible) throw Error('The requested inspector tooltip cannot be isolated');
      await page.mouse.move(initial.hover.x, initial.hover.y);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next && (next.tooltip !== null || !next.tipExpected && !next.tipVisible) ? next : null;
      }, {label:'the requested inspector cell tooltip'});
      return success(result, {tooltip:result.tooltip, overflow:result.overflow});
    }
    const {start, end, size} = initial;
    const confirmRange = async () => {
      const state = await read();
      return state?.size === size && state.selected && state.focused ? state : null;
    };
    if (!initial.selected || !initial.focused || action === 'copy') {
      if (!start || !end) throw Error('The requested inspector cells are outside the visible grid');
      effect = true;
      if (size === 1) {
        await page.mouse.click(start.x, start.y);
      } else await drag(start, end);
      await poll(page, task.deadline, confirmRange, {label:'the exact focused inspector range'});
    }
    if (action === 'copy') {
      if (!await confirmRange()) throw Error('Inspector focus or selection changed before Copy');
      await page.keyboard.press('Control+c');
      const state = await poll(page, task.deadline, async () => {
        const next = await read();
        if (next?.size !== size || !next.selected || (!next.focused && !next.clipboardFocus))
          throw Error('Inspector focus or selection changed during Copy');
        return next.focused ? next : null;
      }, {label:'inspector focus to return after Copy'});
      return success(state, {selected_cells:size, copy_dispatched:true});
    }
    return success(initial, {selected_cells:size});
  } catch (error) {
    return receipt(task, {actionKey:task.key, status:effect ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible:effect, cleanupComplete:!effect, code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240)});
  }
}

function inspectorUi(rt, {task, step, menuId}, surface, panelFor, recordsFor, nodeFor, tableNodes, cellsFor, display, redactor, background) {
  const state = surface(rt, task, {allowMenus:step === 'menu' || step === 'dismiss' || step === 'verify_toggle' && Boolean(menuId)});
  if (!state) return null;
  const {action, node_id, node_ids, column, width_px} = task.parameters;
  const panel = panelFor(rt, state);
  if (!panel && action !== 'inspect') return null;
  const node = nodeFor(rt, state, tableNodes);
  const ready = panel && node && recordsFor(panel, node);
  const prefix = 'PropertyInspector;trpInspector;headercontainer;';
  const property = state.control(prefix + 'text');
  const value = state.control(prefix + 'DisplayValue');
  const asc = property?.classList.contains('x-column-header-sort-ASC');
  const desc = property?.classList.contains('x-column-header-sort-DESC');
  const sort = !ready || !property || asc && desc ? null : asc ? 'asc' : desc ? 'desc' : 'none';
  const right = state.control('pnlRight');
  const width = panel?.open ? Math.round((right ?? panel.owner.FView.el.dom).getBoundingClientRect().width) : null;
  const editing = panel?.tree?.editingPlugin;
  const toggle = state.control('btnTogglePropInspector');
  const pressed = rt.native(toggle)?.pressed;
  const info = {
    node_id:node?.FGuid ?? null, card:panel?.card ?? 'unknown', width_px:width, tree_ready:Boolean(ready),
    tree_read_only:ready && editing !== undefined ? editing === null : null,
    toggle_pressed:typeof pressed === 'boolean' ? pressed : null, toggle_available:Boolean(rt.native(toggle) && rt.hitPoint(toggle)),
  };
  if (action === 'inspect') return {panel:info, sort};
  if (action === 'select_table_nodes') {
    rt.need(state.view === 'table', 'Switch to the active scenario table first');
    const selected = tableNodes(rt, state, {ids:node_ids, apply:step === 'select_rows'});
    return step === 'select_rows' ? selected : selected && {panel:info, ...selected};
  }
  if (action === 'toggle_from_menu') {
    if (state.view !== 'graph' || typeof pressed !== 'boolean' || toggle.classList.contains('x-btn-pressed') !== pressed)
      return null;
    if (!step) return {panel:info, background:background(state)};
    if (step === 'verify_toggle' && state.overlays.menus.length === 0) return {panel:info};
    const menu = rt.one(state.overlays.menus, 'scenario background menu');
    const component = rt.native(menu);
    if (!component || (menuId && menu.id !== menuId)) return null;
    const item = menu?.getAttribute('data-tid') === 'mn' && rt.inside(menu, 'mn;btnTogglePropInspector');
    const checked = rt.native(item)?.checked;
    if (typeof checked !== 'boolean') return null;
    if (step === 'dismiss') {
      rt.need(typeof component.hide === 'function', 'The scenario background menu cannot be dismissed');
      component.hide();
      return true;
    }
    return {panel:info, menu:{id:menu.id, checked, point:rt.hitPoint(item)}};
  }
  if (action === 'resize') {
    rt.need(panel.open && right, 'Open the right property inspector before resizing');
    const splitter = state.control('pnlWorkarea;bordersplitter');
    const start = splitter?.classList.contains('x-splitter-vertical') && rt.native(splitter) && rt.hitPoint(splitter);
    const end = start && {x:start.x - (width_px - width), y:start.y};
    const bounds = state.form.getBoundingClientRect();
    const drag = end && end.x > bounds.x && end.x < Math.min(bounds.x + bounds.width, globalThis.innerWidth ?? Infinity)
      ? {start, end} : null;
    return {panel:info, drag};
  }
  if (node === null) return null;
  rt.need(node?.FGuid === node_id, 'The requested node is not the sole selected node');
  rt.need(panel.open, 'Open the property inspector in the active form first');
  if (!ready) return null;
  if (action === 'sort') {
    const header = column === 'property' ? property : value;
    rt.need(property && value && !(asc && desc) && !(value.classList.contains('x-column-header-sort-ASC') ||
      value.classList.contains('x-column-header-sort-DESC')), 'The inspector sort indicator is unconfirmed');
    const native = rt.native(header);
    rt.need(native && (native.getSortable?.() ?? native.sortable) === (header === property),
      'The selected inspector column has unexpected sorting behavior');
    return {panel:info, point:rt.hitPoint(header), sort, order:ready.records.map(record => record.getId?.())};
  }
  const cells = cellsFor(rt, state, panel, ready, task.parameters, display, redactor);
  if (step === 'menu' || step === 'dismiss') {
    const menu = rt.one(state.overlays.menus, 'inspector context menu');
    if (!cells.selected || menu?.getAttribute('data-tid') !== 'mnInspector' || !rt.native(menu)) return null;
    if (step === 'dismiss') {
      rt.native(menu).hide();
      return true;
    }
    const items = Object.fromEntries(['expand', 'collapse'].map(command => {
      const item = rt.inside(menu, 'mnInspector;mni' + (command === 'expand' ? 'Expand' : 'Collapse'));
      return [command, rt.native(item) && rt.hitPoint(item)];
    }));
    return {menu:{expand:Boolean(items.expand), collapse:Boolean(items.collapse), point:items[task.parameters.menu_command]}};
  }
  return {panel:info, ...cells};
}

function backgroundPoint({view, canvas, graph}) {
  if (view !== 'graph' || typeof graph.getCellAt !== 'function') return null;
  const box = canvas.getBoundingClientRect();
  for (const x of [0.5, 0.2, 0.8]) {
    for (const y of [0.5, 0.2, 0.8]) {
      const point = {x:box.x + box.width * x, y:box.y + box.height * y};
      const hit = document.elementFromPoint(point.x, point.y);
      const tid = hit?.closest('[data-tid]')?.getAttribute('data-tid');
      if (canvas.contains(hit) && !tid?.includes(';Graph;') && graph.getCellAt(point.x - box.x + canvas.scrollLeft,
        point.y - box.y + canvas.scrollTop) == null) return point;
    }
  }
  return null;
}
