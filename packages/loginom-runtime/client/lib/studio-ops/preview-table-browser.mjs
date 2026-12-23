export function previewSurface(rt, payload, tableForm, structured) {
  const {task, step, arg} = payload;
  const {parameters: q} = task;
  const session = rt.requireSession({writable: false, allowNested: true});
  const manager = session.model?.FPreviewManager;
  const form = manager?.FPreviewForm;
  const winCmp = manager?.FPreviewWindow?.FView;
  const winEl = winCmp?.el?.dom;
  const root = form?.FView?.el?.dom;
  const tid = el => el?.getAttribute('data-tid')?.split(';').at(-1);
  const local = (parent, name) => rt.one(rt.all('[data-tid]', parent).filter(el => tid(el) === name), name);
  const onScreen = el => {
    if (!rt.visible(el)) return false;
    const rect = el.getBoundingClientRect();
    for (let node = el; node; node = node.parentElement) {
      const cmp = rt.native(node);
      if (cmp?.hidden || cmp?.collapsed || node.matches('.x-hidden-offsets,.x-collapsed')) return false;
    }
    return rect.width > 0 && rect.height > 0 && rect.x + rect.width > 0 && rect.y + rect.height > 0
      && rect.x < (globalThis.innerWidth ?? Infinity) && rect.y < (globalThis.innerHeight ?? Infinity);
  };
  const deleteCode = 'PREVIEW_DELETE_REQUIRES_MODAL';
  const deletePreflight = step === 'read' && arg?.deletePreflight === true;
  const deleteProof = q.probe_readonly_edit === 'delete'
    && (step === 'edit_focus' || step === 'edit_proof' && !arg.verify);
  const isolatedModal = () => {
    for (let parent = root?.parentElement; parent; parent = parent.parentElement) {
      if (tid(parent) === 'pnlDown') return false;
    }
    const zIndex = winCmp?.zIndexManager;
    return onScreen(root) && onScreen(winEl) && winEl.contains(root) && root.closest('.x-window') === winEl
      && winCmp.modal === true && winCmp.hidden === false && zIndex?.getActive?.() === winCmp
      && onScreen(zIndex.mask?.dom);
  };
  if (deletePreflight || deleteProof) rt.need(isolatedModal(), deleteCode);
  rt.need(onScreen(root), 'PREVIEW_NOT_OPEN');
  const anchors = session.prepare.previewViews ??= new Map();
  const formInputs = session.prepare.previewRowInputs ??= new WeakMap();
  const anchor = anchors.get(task.actionKey);
  const tab = form.FView.getActiveTab?.();
  if (deletePreflight || deleteProof) rt.need(tab && form.FCurrentPreviewNode && form.FCurrentPreviewPort, deleteCode);
  const bound = anchor?.id === task.operationId;
  if (bound) rt.need(anchor.root === root && anchor.tab === tab && anchor.node === form.FCurrentPreviewNode
    && anchor.port === form.FCurrentPreviewPort, deleteProof ? deleteCode : 'PREVIEW_TARGET_CHANGED');
  else {
    rt.need(step === 'read' && !task.verifyOnly, 'PREVIEW_UNCONFIRMED');
    anchors.set(task.actionKey, {id: task.operationId, root, tab, node: form.FCurrentPreviewNode,
      port: form.FCurrentPreviewPort});
  }
  const overlays = rt.classifyOverlays({prep: session.prep, expectedModal: root.closest('.x-window')});
  overlays.foreignDialogs = overlays.foreignDialogs.filter(el =>
    !(el === winEl && winCmp?.hidden === true && !onScreen(el)));
  overlays.menus = overlays.menus.filter(onScreen);
  if (step === 'clipboard_status') {
    const dialog = rt.one(overlays.foreignDialogs, 'clipboard dialog');
    const message = dialog && rt.inside(dialog, 'msgbox;cnt;cnt;MessagesView');
    if (message && rt.text(message).endsWith('Write permission denied.')) {
      const ok = rt.control(dialog, 'msgbox;tlb;ok');
      return {denied: true, point: rt.hitPoint(ok)};
    }
  }
  rt.need(!overlays.foreignDialogs.length && !overlays.blockingMasks.length, deleteProof ? deleteCode : 'PREVIEW_BLOCKED');
  const menuStep = ['menu', 'check_item', 'move_item'].includes(step);
  if (menuStep && overlays.menus.length) {
    const menuTid = el => el.getAttribute('data-tid');
    const formFieldMenu = anchor.menuKind === 'form_field';
    const isFormMenu = el => formFieldMenu && menuTid(el) === 'mn'
      && local(el, 'btnTable') && local(el, 'btnForm')
      && (local(el, 'mniMoveUp') || local(el, 'mn.i'))
      && (local(el, 'mniMoveDown') || local(el, 'mn.i-1'));
    if (formFieldMenu) rt.need(overlays.menus.length === 1, 'PREVIEW_MENU_OPEN');
    anchor.menuRoot ??= rt.one(overlays.menus.filter(el => (anchor.menuOwners ?? []).some(owner =>
      menuTid(el) === owner + ';mn') || isFormMenu(el)), 'preview menu');
    const owned = anchor.menuRoot;
    rt.need(owned && overlays.menus.every(el => el === owned || !formFieldMenu && (owned.contains(el)
      || menuTid(el) === menuTid(owned) + ';columnItem;mn')), 'PREVIEW_MENU_OPEN');
  }
  rt.need(!overlays.menus.length || menuStep, deleteProof ? deleteCode : 'PREVIEW_MENU_OPEN');
  if (step === 'clipboard_status') return {denied: false};
  if (step === 'menu' && arg.open) return overlays.menus.length > 0;
  if (step === 'save') {
    anchor.proof = arg;
    return true;
  }

  const menuItem = name => rt.one([...new Set(overlays.menus.flatMap(menu =>
    rt.all('[data-tid]', menu).filter(el => tid(el) === name && onScreen(el))))], name);
  const ownMenuFrom = (elements, kind = null) => {
    anchor.menuOwners = elements.map(el => el?.getAttribute('data-tid')).filter(Boolean);
    anchor.menuKind = kind;
    anchor.menuRoot = null;
  };
  const point = (el, code = 'PREVIEW_CONTROL_UNAVAILABLE') => {
    const hit = el && rt.hitPoint(el);
    rt.need(hit, code);
    return hit;
  };
  const display = cell => {
    const text = cell?.textContent ?? '';
    return text.length > 5000 ? text.slice(0, 4999).replace(/[\uD800-\uDBFF]$/u, '\ufffd') + '…' : text;
  };
  const value = (cell, raw) => {
    const display_text = raw === '' && display(cell) === '\u00a0' ? '' : display(cell);
    return {display_text, is_null: raw === null || raw === undefined && display_text === '<null>',
      value_truncated: display_text.endsWith('…')
        && (display_text.length >= 5000 || display_text.length >= 4999 && display_text.endsWith('\ufffd…')),
      contains_replacement: display_text.includes('\ufffd')};
  };
  const selectionValue = (cell, raw) => {
    const {display_text: text, value_truncated: truncated} = value(cell, raw);
    const rendered = cell.textContent ?? '';
    const full_text = raw === '' && rendered === '\u00a0' ? '' : rendered;
    return {text, truncated, full_text};
  };
  const selectionValues = (anchor, {phase, cells, clipboardText}, resolve, selected, rowNumber) => {
    const targets = cells.map(resolve);
    const valid = targets.every(target => target?.record && onScreen(target.el));
    rt.need(valid, 'PREVIEW_CELL_UNAVAILABLE');
    const snapshot = () => targets.map(target => ({...target, tid: target.el.getAttribute('data-tid')}));
    if (phase === 'pin') {
      anchor.selectionTargets = snapshot();
      return true;
    }
    const original = anchor.selectionTargets;
    // Studio can remount the selected grid cells after Ctrl+C.
    const allowRemount = phase === 'verify' && q.surface === 'grid';
    const sameTargets = !original || original.length === targets.length && targets.every((target, i) => {
      const previous = original[i];
      if (target.record !== previous.record) return false;
      if (previous.el.isConnected !== false) return target.el === previous.el;
      return allowRemount && previous.tid && target.el.getAttribute('data-tid') === previous.tid;
    });
    rt.need(sameTargets && selected, 'PREVIEW_CELL_UNAVAILABLE');
    const values = targets.map(({el, raw}) => selectionValue(el, raw));
    if (phase === 'capture') {
      anchor.selectionTargets = snapshot();
      anchor.selectionText = JSON.stringify([rowNumber, values]);
    } else {
      rt.need(anchor.selectionText === JSON.stringify([rowNumber, values]), 'PREVIEW_CELL_UNAVAILABLE');
      if (allowRemount) anchor.selectionTargets = snapshot();
      if (clipboardText !== undefined) anchor.clipboardText = clipboardText;
    }
    return phase === 'capture' ? values : true;
  };
  const dtype = code => ({1: 'boolean', 2: 'datetime', 3: 'real', 4: 'integer', 5: 'string', 6: 'variant'})[code] ?? null;
  const disabled = el => !el || rt.native(el)?.disabled === true || el.disabled
    || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const limited = (items, project) => {
    let remaining = task.budget;
    const result = [];
    for (const item of items) {
      const row = project(item);
      for (const char of JSON.stringify(JSON.stringify(row))) {
        const code = char.codePointAt(0);
        remaining -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      }
      if (remaining < 0) break;
      result.push(row);
    }
    return result;
  };
  const resolveColumns = (grid, names) => {
    const headers = [grid.lockedGrid?.headerCt, grid.normalGrid?.headerCt].filter(Boolean);
    const cmps = (headers.length === 2 && headers.every(h => h.getGridColumns)
      ? headers.flatMap(h => h.getGridColumns()) : grid.getColumnManager?.().getColumns?.()) ?? [];
    return cmps.flatMap(cmp => {
      const el = cmp.el?.dom;
      const id = tid(el) ?? cmp.itemId ?? cmp.getItemId?.();
      const name = names ? names[id] : cmp.dataIndex;
      if (!name && id !== 'colRowNo') return [];
      const owner = cmp.ownerCt;
      const ownerType = tid(owner?.el?.dom);
      const locked = Boolean(owner && (owner === grid.lockedGrid?.headerCt || ownerType === 'lockedHeaderCt')
        || cmp.locked && owner !== grid.normalGrid?.headerCt && ownerType !== 'normalHeaderCt');
      return [{cmp, el, name: name || '__row_number__', label: cmp.text ?? '',
        visible: cmp.hidden !== true && rt.visible(el), locked}];
    });
  };
  const rowsFrom = (grid, el, explicitView) => {
    const rows = new Map();
    const viewElements = explicitView
      ? [explicitView.el?.dom].filter(node => node && el.contains(node) && onScreen(node))
      : rt.all('[data-tid]', el).filter(node => tid(node) === 'tbl');
    for (const viewEl of viewElements) {
      const view = explicitView ?? rt.native(viewEl);
      const store = view?.getStore?.() ?? grid.getStore?.();
      for (const row of rt.all('.x-grid-row', viewEl).filter(onScreen)) {
        const item = explicitView && row.closest('.x-grid-item');
        const record = view?.getRecord?.(row) ?? (item ? view.getRecord?.(item) : null);
        if (!record) continue;
        const index = explicitView
          ? store?.indexOf?.(record) ?? store?.getData?.().items?.indexOf(record)
          : view.indexOf?.(row) ?? store?.indexOf?.(record) ?? store?.getData?.().items?.indexOf(record);
        if (!Number.isInteger(index) || index < 0) continue;
        if (!rows.has(index)) rows.set(index, {index: index + 1, record, elements: []});
        rows.get(index).elements.push(row);
      }
    }
    return [...rows.values()].sort((a, b) => a.index - b.index);
  };
  const cellFor = (row, column) => {
    if (!row || !column) return null;
    const id = column.cmp.getItemId?.() ?? column.cmp.itemId;
    const fullId = column.cmp.id;
    const tidName = tid(column.el);
    return row.elements.flatMap(el => [...el.querySelectorAll('.x-grid-cell')]).find(cell => {
      const prefix = tid(cell)?.split('_').slice(0, -1).join('_');
      return fullId && cell.classList.contains('x-grid-cell-' + fullId)
        || id && cell.classList.contains('x-grid-cell-' + id) || tidName && prefix === tidName;
    }) ?? null;
  };

  const columnAction = (columns, formHeader = false) => {
    const col = arg?.name === undefined
      ? columns.find(c => c.visible && c.name !== '__row_number__' && c.cmp.menuDisabled !== true)
      : columns.find(c => c.name === arg.name);
    const unavailable = 'PREVIEW_COLUMN_UNAVAILABLE';
    if (step === 'check_item') {
      rt.need(col, unavailable);
      const checks = overlays.menus.flatMap(menu => rt.all('[data-tid]', menu).filter(el =>
        /^mn\.ch(?:-\d+)?$/.test(tid(el) ?? '') && el.getAttribute('data-tid').includes(';columnItem;')));
      const item = checks.find(el => {
        const cmp = rt.native(el);
        return cmp?.headerId === col.cmp.id || cmp?.header === col.cmp || cmp?.column === col.cmp;
      }) ?? checks.filter(el => (rt.native(el)?.text ?? rt.text(el)) === col.label)
        .find((el, _, matches) => matches.length === 1 && columns.filter(c => c.label === col.label).length === 1);
      const checked = rt.native(item)?.checked ?? item?.classList.contains('x-menu-item-checked');
      rt.need(checked === col.visible, unavailable);
      return point(item, unavailable);
    }
    if (step === 'menu') {
      const item = menuItem(arg.item);
      return point(item, unavailable);
    }
    rt.need(col?.visible && col.cmp.menuDisabled !== true, unavailable);
    const area = rt.all('.x-column-header-text', col.el)[0] ?? col.el;
    if (step === 'header_hover') {
      if (!formHeader || area !== col.el) return point(area, unavailable);
      const {x, y, width, height} = area.getBoundingClientRect();
      const p = {x: x + width / 2, y: y + height / 4};
      rt.need(area.contains(document.elementFromPoint(p.x, p.y)), unavailable);
      return p;
    }
    const hit = point(local(col.el, 'HeaderTrg') ?? rt.all('.x-column-header-trigger', col.el)[0], unavailable);
    ownMenuFrom(columns.map(c => c.el));
    return hit;
  };
  const ui = {local, tid, onScreen, point, value, selectionValue, display, dtype, disabled, resolveColumns, rowsFrom, cellFor,
    columnAction, overlays, limited, ownMenuFrom, selectionValues, anchor};
  const dataset = local(root, 'DataSetForm');
  const gridEl = dataset && local(dataset, 'grdDataTable');
  const formEl = dataset && local(dataset, 'grdDataForm');
  let result;
  if (task.actionKey === 'preview.structured') result = structured(rt, ui, root, payload);
  else {
    if (deletePreflight) {
      rt.need(gridEl && !formEl, deleteCode);
      anchors.get(task.actionKey).deleteTarget = {gridEl, winCmp, modalMask: winCmp.zIndexManager.mask.dom};
    }
    if (deleteProof) {
      const expected = anchor.deleteTarget;
      rt.need(gridEl && !formEl && expected?.gridEl === gridEl && expected.winCmp === winCmp
        && expected.modalMask === winCmp.zIndexManager.mask.dom, deleteCode);
    }
    rt.need(dataset && Boolean(gridEl) !== Boolean(formEl), 'PREVIEW_TABLE_REQUIRED');
    const view_mode = gridEl ? 'grid' : 'form';
    const modeButton = mode => local(dataset, mode === 'grid' ? 'btnTable' : 'btnForm');
    if (step === 'mode_point') return point(modeButton(arg));
    const grid = rt.native(gridEl ?? formEl);
    const controller = rt.native(dataset)?.Controller;
    const store = grid?.getStore?.() ?? grid?.normalGrid?.getStore?.();
    const dataGrid = gridEl ? grid : rt.native(
      [...dataset.querySelectorAll('[data-tid]')].find(el => tid(el) === 'grdDataTable'));
    const total_rows = controller?.FDataTable?.FTotalRowCount
      ?? (dataGrid?.getStore?.() ?? dataGrid?.normalGrid?.getStore?.())?.getTotalCount?.();
    rt.need(grid && Number.isSafeInteger(total_rows) && total_rows >= 0, 'PREVIEW_TABLE_NOT_READY');
    const base = {view_mode, total_rows, mode_pressed: Boolean(modeButton(view_mode)?.classList.contains('x-btn-pressed'))};
    if (step === 'toolbar_focus') {
      const el = modeButton(view_mode);
      point(el);
      (rt.native(el)?.getFocusEl?.()?.dom ?? el).focus();
      rt.need(el.contains(document.activeElement), 'PREVIEW_CONTROL_UNAVAILABLE');
      return true;
    }
    if (formEl) result = tableForm(rt, ui, {dataset, formEl, grid, store, base, formInputs, anchor: anchors.get(task.actionKey)}, payload);
    else {
      const columns = resolveColumns(grid);
      if (['header_hover','header_trigger','menu','check_item'].includes(step)) return columnAction(columns);
      if (step === 'drag') {
        const source = columns.find(c => c.name === arg.column);
        const target = columns.find(c => c.name === arg.target);
        rt.need(source?.visible && target?.visible && source.cmp.draggable !== false, 'PREVIEW_COLUMN_UNAVAILABLE');
        const rect = target.el.getBoundingClientRect();
        const to = {x: rect.x + rect.width * (arg.position === 'before' ? .2 : .8), y: rect.y + rect.height / 2};
        rt.need(target.el.contains(document.elementFromPoint(to.x, to.y)), 'PREVIEW_COLUMN_UNAVAILABLE');
        return {from: point(source.el), to};
      }
      const rows = rowsFrom(grid, gridEl);
      const visible = columns.filter(c => c.visible);
      const dataColumns = controller?.FColumnInfosStore?.getData?.().items ?? [];
      const metadata = new Map(dataColumns.map(record => [record.data.Name, record.data]));
      const nav = grid.getSelectionModel?.() ?? grid.normalGrid?.getSelectionModel?.();
      const rowSelection = rows.filter(r => nav?.isRowSelected?.(r.record));
      const selected = rows.flatMap(row => visible.filter(c =>
        cellFor(row, c)?.classList.contains('x-grid-cell-selected')).map(c => ({row: row.index, column: c.name})));
      const selectionType = nav?.getSelected?.()?.type ?? (selected.length ? 'cells' : null);
      const resolve = ({row, column}) => {
        const rendered = rows.find(r => r.index === row);
        return {el: cellFor(rendered, visible.find(c => c.name === column)), record: rendered?.record,
          raw: rendered?.record.data?.[column]};
      };
      const matchesSelection = cells => {
        const actual = cells.every(c => c.column === '__row_number__') && rowSelection.length
          ? rowSelection.map(row => ({row: row.index, column: '__row_number__'})) : selected;
        return JSON.stringify(actual) === JSON.stringify(cells);
      };
      const view = grid.getView?.();
      const position = view?.getNavigationModel?.()?.getPosition?.();
      const editFocused = cells => {
        const focus = document.activeElement;
        if (!gridEl.contains(focus)) return false;
        if (!deleteProof) return true;
        return cells.some(target => {
          const {el, record} = resolve(target);
          return el && (el.contains(focus) || focus === view?.el?.dom
            && position?.record === record && visible.some(c => c.name === target.column && c.cmp === position.column));
        });
      };
      if (step === 'cell_point') {
        const {el} = resolve(arg);
        const from = point(el, 'PREVIEW_CELL_UNAVAILABLE');
        if (arg.drag !== true) return from;
        const {x, y, width, height} = el.getBoundingClientRect();
        const right = x + width;
        const bottom = y + height;
        const maxX = globalThis.innerWidth ?? Infinity;
        const maxY = globalThis.innerHeight ?? Infinity;
        const to = [
          {x: Math.min(right - 1, from.x + 2), y: from.y},
          {x: Math.max(x + 1, from.x - 2), y: from.y},
          {x: from.x, y: Math.min(bottom - 1, from.y + 2)},
          {x: from.x, y: Math.max(y + 1, from.y - 2)},
        ].find(p => (p.x !== from.x || p.y !== from.y)
          && p.x >= x && p.x < right && p.y >= y && p.y < bottom
          && p.x >= 0 && p.x < maxX && p.y >= 0 && p.y < maxY
          && el.contains(document.elementFromPoint(p.x, p.y)));
        rt.need(to, 'PREVIEW_CELL_UNAVAILABLE');
        return {from, to};
      }
      if (step === 'selection_values') return selectionValues(anchor, arg, resolve, matchesSelection(arg.cells));
      if (step === 'edit_focus') {
        if (!editFocused(arg.cells)) {
          resolve(arg.cells[0]).el?.focus?.();
          if (!gridEl.contains(document.activeElement)) (grid.getFocusEl?.()?.dom ?? gridEl).focus?.();
        }
        rt.need(gridEl.contains(document.activeElement), deleteProof ? deleteCode : 'PREVIEW_FOCUS_UNAVAILABLE');
        return true;
      }
      if (step === 'edit_proof') {
        const targets = arg.cells.map(resolve);
        const sameTargets = anchor.selectionTargets?.length === targets.length && targets.every(({el, record}, i) =>
          onScreen(el) && el === anchor.selectionTargets[i].el && record === anchor.selectionTargets[i].record);
        const matches = sameTargets && matchesSelection(arg.cells);
        if (!arg.verify) rt.need(matches && editFocused(arg.cells),
          deleteProof ? deleteCode : 'PREVIEW_FOCUS_UNAVAILABLE');
        const captured = JSON.stringify(targets.map(({el, raw}) => [raw, display(el)]),
          (_key, v) => typeof v === 'bigint' ? String(v) : v);
        if (arg.verify) return matches && captured === anchor.editProof;
        anchor.editProof = captured;
        return true;
      }
      const sampleRows = rows.slice(0, q.sample_rows ?? 10);
      const sample = limited(sampleRows, row => ({row: row.index,
        cells: visible.filter(c => cellFor(row, c)).map(c => {
          const raw = row.record.data?.[c.name];
          return {column: c.name, ...value(cellFor(row, c), raw)};
        }),
      }));
      result = {...base, visible_rows_count: rows.length, selected_row: selected[0]?.row ?? rowSelection[0]?.index
        ?? (Number.isInteger(position?.rowIdx) ? position.rowIdx + 1 : null),
        total_label: rt.all('.bg-total-label-grid', gridEl)[0]?.textContent ?? null,
        columns: columns.map(({name, label, visible, locked}, index) => ({index, name, label,
          data_type: dtype(metadata.get(name)?.DataType), visible, locked, group: locked ? 'locked' : 'normal'})),
        sample, ...(sample.length < sampleRows.length ? {response_truncated: true} : {}),
        selection: {type: selectionType, cells: selected},
        visible_row_numbers: rows.map(row => row.index), selected_row_numbers: rowSelection.map(row => row.index)};
    }
  }
  if (step === 'recover') {
    rt.need(anchor.proof && JSON.stringify(result) === JSON.stringify(anchor.proof.state), 'PREVIEW_UNCONFIRMED');
    return {completed: anchor.proof.completed, clipboardText: anchor.clipboardText};
  }
  return result;
}

export async function changePreviewColumns(driver, changes, readColumns) {
  const columns = readColumns(await driver.read()).filter(c => c.name !== '__row_number__');
  const desired = new Map(columns.map(c => [c.name, {...c}]));
  const show = changes.show_columns ?? [];
  const hide = changes.hide_columns ?? [];
  const lock = changes.lock_columns ?? [];
  const unlock = changes.unlock_columns ?? [];
  const move = changes.move_column;
  const unavailable = 'PREVIEW_COLUMN_UNAVAILABLE';
  for (const name of [...show, ...hide, ...lock, ...unlock]) {
    driver.need(desired.has(name), unavailable);
  }
  for (const name of show) desired.get(name).visible = true;
  for (const name of hide) desired.get(name).visible = false;
  const visible = [...desired.values()].filter(c => c.visible);
  driver.need(visible.length > 0, unavailable);
  for (const [names, value] of [[unlock, false], [lock, true]]) {
    for (const name of names) {
      const column = desired.get(name);
      if (column.locked === value) continue;
      driver.need(column.visible && (!value || visible.some(c => c !== column && !c.locked)), unavailable);
      column.locked = value;
    }
  }
  if (move) {
    const source = desired.get(move.column);
    const target = desired.get(move.target);
    driver.need(source !== target && source?.visible && target?.visible, unavailable);
    driver.need(!unlock.includes(move.column) || !target.locked, unavailable);
    driver.need(!lock.includes(move.column) || target.locked, unavailable);
    driver.need(!target.locked || source.locked || visible.some(c => c !== source && !c.locked), unavailable);
  }
  for (const [names, value] of [[show, true], [hide, false]]) {
    for (const name of names) {
      const columns = readColumns(await driver.read());
      if (columns.find(c => c.name === name).visible === value) continue;
      await driver.header();
      await driver.hover(await driver.wait('menu', {item: 'columnItem'}));
      await driver.click(await driver.wait('check_item', {name}));
      await driver.dismiss();
      await driver.confirm(async () => readColumns(await driver.read()).find(c => c.name === name)?.visible === value);
    }
  }
  for (const [names, value] of [[unlock, false], [lock, true]]) {
    for (const name of names) {
      const column = readColumns(await driver.read()).find(c => c.name === name);
      if (column.locked === value) continue;
      await driver.header(name);
      await driver.click(await driver.get('menu', {item: value ? 'lockItem' : 'unlockItem'}));
      await driver.dismiss();
      await driver.confirm(async () => readColumns(await driver.read()).find(c => c.name === name)?.locked === value);
    }
  }
}

export async function runPreviewTable(driver, q, runForm, configureColumns, copySelection) {
  const initial = q.probe_readonly_edit === 'delete'
    ? await driver.get('read', {deletePreflight: true}) : await driver.read();
  if (q.action === 'read') return {};
  if (q.action === 'set_mode') {
    if (initial.view_mode !== q.view_mode) {
      await driver.click(await driver.get('mode_point', q.view_mode));
      await driver.confirm(async () => {
        const state = await driver.read();
        return state.view_mode === q.view_mode && state.mode_pressed;
      });
    }
    driver.need((await driver.read()).mode_pressed, 'PREVIEW_UNCONFIRMED');
    return {};
  }
  if (q.action === 'configure_columns') {
    driver.need(initial.view_mode === 'grid', 'PREVIEW_GRID_REQUIRED');
    await configureColumns(driver, q, s => s.columns);
    if (!q.move_column) return {};
    const move = q.move_column;
    const columns = (await driver.read()).columns;
    const source = columns.find(c => c.name === move.column);
    const target = columns.find(c => c.name === move.target);
    driver.need(source?.visible && target?.visible && source !== target
      && source.name !== '__row_number__' && target.name !== '__row_number__', 'PREVIEW_COLUMN_UNAVAILABLE');
    const inPlace = cs => {
      const a = cs.findIndex(c => c.name === move.column), b = cs.findIndex(c => c.name === move.target);
      return a >= 0 && b >= 0 && cs[a].group === cs[b].group && a === b + (move.position === 'before' ? -1 : 1);
    };
    if (!inPlace(columns.filter(c => c.visible))) {
      await driver.drag(await driver.get('drag', move));
      await driver.confirm(async () => inPlace((await driver.read()).columns.filter(c => c.visible)));
    }
    return {};
  }
  if (q.action === 'select_and_copy') return copySelection(driver, q, initial);
  driver.need(initial.view_mode === 'form', 'PREVIEW_FORM_REQUIRED');
  return runForm(driver, q, initial, configureColumns);
}
