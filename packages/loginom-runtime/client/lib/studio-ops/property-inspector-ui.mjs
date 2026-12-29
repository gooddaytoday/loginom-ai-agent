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
  actions:['inspect', 'resize', 'resize_column', 'toggle_from_menu', 'select_table_nodes', 'select', 'navigate',
    'copy', 'sort', 'menu', 'tooltip'],
  writable:false,
  description:'Operate the inspector panel, its columns, rendered cells and context menu. See references/studio/canvas-nodes-inspector.md.',
  inputs:{
    node_id:STUDIO_ID_SCHEMA, cell:cellAddress, end_cell:cellAddress, column, width_px:{type:'integer', minimum:1, maximum:4096},
    direction:{enum:['up', 'down', 'left', 'right']},
    menu_command:{enum:['expand', 'collapse']}, node_ids:canvasNodeIds,
  },
  prepare({action, node_id, node_ids, cell, end_cell, column, width_px, menu_command, direction}) {
    const tableAction = action === 'select_table_nodes';
    const panelAction = action === 'inspect' || action === 'resize' || action === 'toggle_from_menu' || tableAction;
    const rangeAction = action === 'select' || action === 'copy';
    const cellAction = rangeAction || action === 'menu' || action === 'tooltip';
    if ((panelAction ? node_id : !node_id) || (cellAction !== Boolean(cell)) || (end_cell && !rangeAction) ||
      ((action === 'sort') !== Boolean(column)) || ((action === 'resize' || action === 'resize_column') !== Boolean(width_px)) ||
      (menu_command && action !== 'menu') || tableAction !== Boolean(node_ids) ||
      ((action === 'navigate') !== Boolean(direction)))
      throw Error('Supply only the inspector arguments for the requested action');
  },
  output:{
    node_id:{...STUDIO_ID_SCHEMA, type:['string', 'null']},
    selected_node_ids:canvasNodeIds,
    card:{enum:['closed', 'tree', 'prompt', 'locked', 'unknown']},
    toggle_pressed:{type:['boolean', 'null']},
    toggle_available:{type:'boolean'},
    width_px:{type:['integer', 'null'], minimum:0},
    column_width_px:{type:['integer', 'null'], minimum:0},
    tree_ready:{type:'boolean'},
    tree_read_only:{type:['boolean', 'null']},
    selected_cells:{type:['integer', 'null'], minimum:0},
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
    inspectorCells, inspectorDisplay, createTextRedactor, backgroundPoint, inspectorColumnGrip, watchInspectorCopy,
  ],
});

async function runInspectorUi(page, task, runtime, poll, _evaluate, surface, receipt,
  inspect, panelFor, recordsFor, nodeFor, tableNodes, cellsFor, display, redactor, background, columnGrip, watchCopy) {
  const {action, document_id, workflow_id, column, width_px, menu_command, node_ids, direction} = task.parameters;
  const read = (step, menuId) => page.evaluate(
    `(${inspect})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step, menuId})},${surface},
      ${panelFor},${recordsFor},${nodeFor},${tableNodes},${cellsFor},${display},${redactor},${background},${columnGrip},${watchCopy})`,
  );
  let effect = false;
  let watchingCopy = false;
  let denialClosed = false;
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
    if (action === 'copy') {
      try {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin:task.origin});
      } catch {
        throw Error('Inspector clipboard permissions could not be granted');
      }
    }
    const initial = await poll(page, task.deadline, () => read(), {label:'the active property inspector'});
    const success = (state, output = {}) => receipt(task, {
      actionKey:task.key, status:'SUCCEEDED', effectPossible:effect,
      output:{document_id, workflow_id, ...state.panel, column_width_px:null, selected_node_ids:[], selected_cells:0,
        copy_dispatched:false, sort:null,
        menu_expand:null, menu_collapse:null, overflow:null, tooltip:null, ...output},
    });
    if (action === 'inspect') return success(initial, {sort:initial.sort, selected_cells:initial.selectedCells});
    if (action === 'select_table_nodes') {
      const expected = [...node_ids].sort();
      const matches = state => state?.ids && JSON.stringify(state.ids) === JSON.stringify(expected);
      if (matches(initial) && initial.panelSettled) return success(initial, {selected_node_ids:expected});
      if (!matches(initial)) {
        effect = true;
        if (!await read('select_rows')) {
          effect = false;
          throw Error('The active scenario table changed before selection');
        }
      }
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return matches(next) && next.panelSettled ? next : null;
      }, {label:'the requested scenario table selection and inspector panel'});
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
    if (action === 'resize_column') {
      const {layout, drag:gesture} = initial;
      if (Math.round(layout.property) === width_px) return success(initial, {column_width_px:width_px});
      if (!gesture) throw Error('The property column boundary is unavailable');
      await page.mouse.move(gesture.start.x, gesture.start.y);
      const hovered = await read();
      if (!hovered?.resizeCursor || JSON.stringify(hovered.drag) !== JSON.stringify(gesture) ||
        JSON.stringify(hovered.layout) !== JSON.stringify(layout))
        throw Error('The property column resize cursor is unavailable');
      effect = true;
      await drag(gesture.start, gesture.end);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        const resized = next?.layout;
        if (!resized || resized.panel !== layout.panel || resized.tree !== layout.tree ||
          Math.sign(resized.value - layout.value) !== Math.sign(layout.property - width_px) ||
          Math.abs(resized.property - width_px) > 1 || resized.property === layout.property) return null;
        return next;
      }, {label:'the resized column with the same inspector width'});
      return success(result, {column_width_px:Math.round(result.layout.property)});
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
      if (menu_command && menu.point) {
        await page.mouse.click(menu.point.x, menu.point.y);
        const confirmed = await poll(page, task.deadline, async () => {
          const next = await read('menu_result', menu.id);
          return next?.menuResult ? next : null;
        }, {label:'the inspector menu command result'});
        if (confirmed.menuOpen) await read('dismiss', menu.id);
      } else if (!await read('dismiss') || menu_command) {
        throw Error('The requested inspector menu command is unavailable');
      }
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next && (!menu_command || next.menuResult) ? next : null;
      }, {label:'the closed inspector menu and its result'});
      return success(result, {menu_expand:menu.expand, menu_collapse:menu.collapse, selected_cells:result.selected ? 1 : 0});
    }
    if (action === 'tooltip') {
      const isolationError = 'The requested inspector tooltip cannot be isolated';
      let target = initial;
      if (initial.tipVisible) {
        const waitUntil = Math.min(task.deadline, Date.now() + 1500);
        target = await poll(page, waitUntil, async () => {
          const next = await read();
          if (!next?.hover) throw Error(isolationError);
          return next.tipVisible ? null : next;
        }, {label:'the previous inspector tooltip to disappear'}).catch(() => null);
        if (Date.now() >= waitUntil) throw Error(isolationError);
      }
      if (!target?.hover || target.tipVisible) throw Error(isolationError);
      await page.mouse.move(target.hover.x, target.hover.y);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next && (next.tooltip !== null || !next.tipExpected && !next.tipVisible) ? next : null;
      }, {label:'the requested inspector cell tooltip'});
      return success(result, {tooltip:result.tooltip, overflow:result.overflow});
    }
    if (action === 'navigate') {
      if (!initial.position || !initial.destination) throw Error('There is no confirmed adjacent cell from the current inspector focus');
      const key = {up:'ArrowUp', down:'ArrowDown', left:'ArrowLeft', right:'ArrowRight'}[direction];
      effect = true;
      await page.keyboard.press(key);
      const result = await poll(page, task.deadline, async () => {
        const next = await read();
        return next?.selected && next.selectedCells === 1 &&
          JSON.stringify(next.position) === JSON.stringify(initial.destination) ? next : null;
      }, {label:'the exact focused inspector cell after the arrow key'});
      return success(result, {selected_cells:1});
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
      watchingCopy = true;
      if (await read('watch_copy') !== size) throw Error('Inspector focus or selection changed before Copy');
      await page.keyboard.press('Control+c');
      // Studio can report a rejected asynchronous write after the first clean snapshot.
      const confirmAfter = Date.now() + 250;
      let observed = false;
      const state = await poll(page, task.deadline, async () => {
        const confirming = observed && Date.now() >= confirmAfter;
        const next = await read('verify_copy');
        if (next?.denied) return next;
        if (next?.size !== size || !next.selected)
          throw Error('Inspector focus or selection changed during Copy');
        observed = true;
        return confirming && next.focused && Date.now() < task.deadline ? next : null;
      }, {label:'inspector focus to return after Copy'});
      if (state.denied) {
        if (state.point && Date.now() < task.deadline) {
          await page.mouse.click(state.point.x, state.point.y);
          await poll(page, task.deadline, () => read('copy_cleared'), {label:'the clipboard denial dialog to close'});
          denialClosed = true;
        }
        throw Error('Studio denied the inspector clipboard write');
      }
      return success(state, {selected_cells:size, copy_dispatched:true});
    }
    return success(initial, {selected_cells:size});
  } catch (error) {
    return receipt(task, {actionKey:task.key, status:effect ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible:effect, cleanupComplete:!effect || denialClosed,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240)});
  } finally {
    if (watchingCopy) await read('stop_copy').catch(() => {});
  }
}

function inspectorUi(rt, {task, step, menuId}, surface, panelFor, recordsFor, nodeFor, tableNodes, cellsFor, display, redactor,
  background, columnGrip, watchCopy) {
  const {action, node_id, node_ids, column, width_px} = task.parameters;
  const prep = action === 'copy' ? globalThis.__loginomDockPreparationV1 : null;
  const watch = prep?.inspectorCopy?.id === task.operationId ? prep.inspectorCopy : null;
  if (step === 'stop_copy') {
    if (watch) {
      watch.stop();
      delete prep.inspectorCopy;
    }
    return true;
  }
  if (step === 'verify_copy' || step === 'copy_cleared') {
    rt.requireSession({writable:task.writable});
    rt.need(watch, 'Inspector Copy observation is unavailable');
    const overlays = rt.classifyOverlays({prep});
    if (step === 'copy_cleared') {
      rt.need(!overlays.menus.length && overlays.dialogs.every(dialog => dialog === watch.denial),
        'Inspector focus or selection changed during Copy');
      return !overlays.hasBlockingOverlay && !rt.visible(watch.denial);
    }
    // The usual canvas preflight blocks modals before it can read the inspector.
    const box = overlays.dialogs.length === 1 && overlays.dialogs[0];
    const messageView = box && rt.inside(box, 'msgbox;cnt;cnt;MessagesView');
    const message = box && rt.text(messageView ?? rt.inside(box, 'msgbox;cnt;cnt;cmp') ?? box);
    const denied = box && box.getAttribute('data-tid')?.split(';').at(-1) === 'msgbox' &&
      rt.native(box)?.$className === 'Ext.window.MessageBox' &&
      (Boolean(messageView && message.endsWith('Write permission denied.')) ||
        /clipboard|буфер обмена/i.test(message) &&
        /denied|notallowederror|failed to execute ['"]write|не удалось запис|отказ/i.test(message));
    if (denied && !rt.classifyOverlays({prep, expectedModal:box}).hasBlockingOverlay && watch.intact(box)) {
      watch.denial = box;
      return {denied:true, point:rt.hitPoint(rt.inside(box, 'msgbox;tlb;ok'))};
    }
  }
  const state = surface(rt, task, {
    allowMenus:step === 'menu' || step === 'dismiss' ||
      (step === 'verify_toggle' || step === 'menu_result') && Boolean(menuId),
  });
  if (!state) return null;
  const panel = panelFor(rt, state);
  if (!panel && action !== 'inspect') return null;
  const tableAction = action === 'select_table_nodes';
  let selected;
  if (tableAction) {
    rt.need(state.view === 'table', 'Switch to the active scenario table first');
    selected = tableNodes(rt, state, {ids:node_ids, apply:step === 'select_rows'});
    if (step === 'select_rows' || !selected) return selected;
  }
  const node = tableAction
    ? selected.nodes?.length === 1 ? selected.nodes[0] : null
    : nodeFor(rt, state, tableNodes);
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
  let selectedCells = null;
  if (action === 'inspect' || action === 'navigate') {
    if (ready) {
      const selection = panel.tree.getSelectionModel?.();
      if (typeof selection?.getSelected === 'function') {
        const selected = selection.getSelected();
        const count = selected == null ? 0 : selected.getCount?.();
        if (Number.isSafeInteger(count) && count >= 0) selectedCells = count;
      }
    } else if (['closed', 'locked', 'prompt'].includes(info.card)) selectedCells = 0;
    if (action === 'inspect') return {panel:info, sort, selectedCells};
  }
  if (tableAction) {
    const panelSettled = info.card === 'closed' || (node
      ? info.tree_ready || info.card === 'locked' &&
        (node.FLocked === true || node.FRunning === true || node.data && panel.owner.FModelNode === node.data)
      : info.card === 'prompt');
    return {panel:info, ids:selected.ids, panelSettled};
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
  if (action === 'resize_column') {
    const layout = columnGrip(rt, panel.element, right ?? panel.owner.FView.el.dom, property, value, width_px);
    return layout && {panel:info, ...layout};
  }
  if (action === 'sort') {
    const header = column === 'property' ? property : value;
    rt.need(property && value && !(asc && desc) && !(value.classList.contains('x-column-header-sort-ASC') ||
      value.classList.contains('x-column-header-sort-DESC')), 'The inspector sort indicator is unconfirmed');
    const native = rt.native(header);
    rt.need(native && (native.getSortable?.() ?? native.sortable) === (header === property),
      'The selected inspector column has unexpected sorting behavior');
    return {panel:info, point:rt.hitPoint(header), sort, order:ready.records.map(record => record.getId?.())};
  }
  const {copyCells, ...cells} = cellsFor(rt, state, panel, ready, task.parameters, display, redactor);
  if (step === 'watch_copy') {
    if (!cells.focused || !cells.selected || !document.hasFocus()) return null;
    prep.inspectorCopy = watchCopy(task.operationId, panel.element, copyCells);
    return cells.size;
  }
  if (step === 'verify_copy') {
    const intact = watch.element === panel.element && watch.cells.size === copyCells.size &&
      [...copyCells].every(cell => watch.cells.has(cell)) && watch.intact();
    rt.need(intact, 'Inspector focus or selection changed during Copy');
  }
  if (step === 'menu_result' && state.overlays.menus.length === 0)
    return {panel:info, selectedCells, ...cells, menuOpen:false};
  if (step === 'menu' || step === 'dismiss' || step === 'menu_result') {
    const menu = rt.one(state.overlays.menus, 'inspector context menu');
    const component = rt.native(menu);
    if (!component || menu.getAttribute('data-tid') !== 'mnInspector' || (menuId && menu.id !== menuId)) return null;
    if (step === 'menu_result') return {panel:info, selectedCells, ...cells, menuOpen:true};
    if (!menuId && !cells.selected) return null;
    if (step === 'dismiss') {
      component.hide();
      return true;
    }
    const items = Object.fromEntries(['expand', 'collapse'].map(command => {
      const item = rt.inside(menu, 'mnInspector;mni' + (command === 'expand' ? 'Expand' : 'Collapse'));
      return [command, rt.native(item) && rt.hitPoint(item)];
    }));
    return {menu:{id:menu.id, expand:Boolean(items.expand), collapse:Boolean(items.collapse),
      point:items[task.parameters.menu_command]}};
  }
  return {panel:info, selectedCells, ...cells};
}

function watchInspectorCopy(id, element, cells) {
  const departures = new Set();
  // Preserve the existing allowance for ExtJS's temporary offscreen clipboard textarea.
  const inside = active => element.contains(active) || active?.tagName === 'TEXTAREA' &&
    active.parentElement === document.body && active.tabIndex === -1 &&
    active.style.position === 'absolute' && active.style.top === '-1000px' &&
    active.style.width === '1px' && active.style.height === '1px';
  const recordFocus = event => {
    const target = event.type === 'focusout' ? event.relatedTarget : event.target;
    if (!inside(target)) departures.add(target);
  };
  const blur = () => departures.add(null);
  let rangeChanged = false;
  const selectedClass = 'x-grid-cell-selected';
  const recordSelection = changes => {
    rangeChanged ||= changes.some(({type, target, oldValue, removedNodes, addedNodes}) => {
      if (type === 'childList') {
        return [...removedNodes].some(node => [...cells].some(cell => node.contains(cell))) ||
          [...addedNodes].some(node => node.classList?.contains(selectedClass) || node.querySelector?.('.' + selectedClass));
      }
      const selectedBefore = oldValue?.split(/\s+/).includes(selectedClass) ?? false;
      const selectedNow = target.classList.contains(selectedClass);
      return target.classList.contains('x-grid-cell') &&
        (selectedBefore !== cells.has(target) || selectedNow !== cells.has(target));
    });
  };
  const observer = new MutationObserver(recordSelection);
  observer.observe(element, {subtree:true, childList:true, attributeFilter:['class'], attributeOldValue:true});
  document.addEventListener('focusin', recordFocus);
  document.addEventListener('focusout', recordFocus);
  globalThis.addEventListener('blur', blur);
  return {
    id, element, cells,
    intact(dialog) {
      recordSelection(observer.takeRecords());
      const active = document.activeElement;
      return !rangeChanged && element.isConnected && document.hasFocus() &&
        [...cells].every(cell => element.contains(cell) && cell.classList.contains(selectedClass)) &&
        [...departures].every(target => dialog?.contains(target)) && (inside(active) || dialog?.contains(active));
    },
    stop() {
      observer.disconnect();
      document.removeEventListener('focusin', recordFocus);
      document.removeEventListener('focusout', recordFocus);
      globalThis.removeEventListener('blur', blur);
    },
  };
}

function inspectorColumnGrip(rt, tree, panel, property, value, width) {
  const treeBounds = tree.getBoundingClientRect();
  if (!property || !value || !tree.contains(property) || !tree.contains(value)) return null;
  const propertyBounds = property.getBoundingClientRect();
  const valueBounds = value.getBoundingClientRect();
  for (const [header, bounds] of [[property, propertyBounds], [value, valueBounds]]) {
    const nativeWidth = rt.native(header)?.getWidth?.();
    if (!Number.isFinite(nativeWidth) || bounds.width <= 0 || Math.abs(nativeWidth - bounds.width) > 1 / 64) return null;
  }
  const layout = {
    panel:panel.getBoundingClientRect().width, tree:treeBounds.width,
    property:propertyBounds.width, value:valueBounds.width,
  };
  const start = {x:propertyBounds.x + propertyBounds.width - 1, y:propertyBounds.y + propertyBounds.height / 2};
  const end = {x:start.x + width - layout.property, y:start.y};
  const hit = document.elementFromPoint(start.x, start.y);
  const drag = hit && property.contains(hit) && end.x > treeBounds.x &&
    end.x < Math.min(treeBounds.x + treeBounds.width, globalThis.innerWidth ?? Infinity) ? {start, end} : null;
  return {layout, drag, resizeCursor:Boolean(drag && globalThis.getComputedStyle?.(hit)?.cursor === 'col-resize')};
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
