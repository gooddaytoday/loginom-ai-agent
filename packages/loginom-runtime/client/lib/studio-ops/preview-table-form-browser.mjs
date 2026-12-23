export function tableFormSurface(rt, ui, context, {step, arg, task}) {
  const {dataset, formEl, grid, store, base, formInputs, anchor} = context;
  const {local, onScreen, point, value, dtype, disabled, resolveColumns, rowsFrom, cellFor, columnAction} = ui;
  const names = {colFormDisplayName: 'display_name', colFormName: 'name', colFormValue: 'value', Col0: 'position'};
  const columns = resolveColumns(grid, names);
  const fields = columns.filter(c => ['display_name','name'].includes(c.name));
  const show = name => fields.some(c => c.name === name && c.visible);
  if (['header_hover','header_trigger','menu','check_item'].includes(step)) return columnAction(fields, true);

  const getField = field => local(dataset, field === 'name' ? 'fldNameSearch' : 'fldDisplayNameSearch');
  const input = el => el && rt.one(rt.all('input', el), 'preview input');
  const chosenSearch = task.parameters.field ?? 'display_name';
  const search = getField(chosenSearch);
  const rowField = local(dataset, 'fldRowNumber');
  const rowInput = input(rowField);
  const rowCountLabel = rt.text(local(dataset, 'lblRowCount'));
  const button = name => local(dataset, 'btnSelect' + name[0].toUpperCase() + name.slice(1));
  const steps = ['first','prev','next','last'];
  const focusInput = (el, code) => {
    const hit = point(el, code);
    anchor.inputTarget = el;
    return hit;
  };
  if (step === 'input_focus') {
    const target = arg === 'row_input' ? rowInput : input(search);
    rt.need(target && target === anchor.inputTarget && document.activeElement === target,
      'PREVIEW_FOCUS_UNAVAILABLE');
    return true;
  }
  if (step === 'form_button') {
    rt.need(!disabled(button(arg)), 'PREVIEW_NAVIGATION_DISABLED');
    const hit = point(button(arg), 'PREVIEW_NAVIGATION_DISABLED');
    if (rowInput) formInputs.delete(rowInput);
    return hit;
  }
  if (step === 'row_input') {
    const hit = focusInput(rowInput);
    formInputs.delete(rowInput);
    return hit;
  }
  const searchInput = input(search);
  const spinner = name => search && rt.one(rt.all('.x-form-spinner-' + name, search).filter(onScreen), 'search spinner');
  const searchAvailable = () => show(chosenSearch) && onScreen(search) && Boolean(searchInput?.value.trim());
  if (step === 'search_input') {
    rt.need(show(chosenSearch), 'PREVIEW_SEARCH_UNAVAILABLE');
    return focusInput(searchInput, 'PREVIEW_SEARCH_UNAVAILABLE');
  }
  if (step === 'search_clear') {
    rt.need(show(chosenSearch), 'PREVIEW_SEARCH_UNAVAILABLE');
    return point(local(search, 'trg_ClearFilterTrigger'), 'PREVIEW_SEARCH_UNAVAILABLE');
  }

  const records = store?.getData?.().items;
  rt.need(Array.isArray(records) && records.length === store.getCount?.() && store.isLoading?.() !== true,
    'PREVIEW_TABLE_NOT_READY');
  if (step === 'field_position') return records.findIndex(r => r.data.Name === arg);
  if (step === 'form_field_names') return records.map(r => r.data.Name);
  const rows = rowsFrom(grid, formEl);
  const valueColumn = columns.find(c => c.name === 'value');
  const rendered = new Map(rows.map(row => [row.record, row]));
  const resolve = ({column}) => {
    const row = rows.find(r => r.record.data.Name === column);
    return {el: cellFor(row, valueColumn), record: row?.record, raw: row?.record.data.Value};
  };
  if (step === 'cell_point' || step === 'field_menu_point') {
    const hit = point(resolve(arg).el, 'PREVIEW_CELL_UNAVAILABLE');
    if (step === 'field_menu_point') ui.ownMenuFrom([formEl], 'form_field');
    return hit;
  }
  if (step === 'move_item') {
    const menu = ui.overlays.menus.includes(anchor.menuRoot) ? anchor.menuRoot : null;
    const up = arg === 'up';
    const item = menu && (local(menu, up ? 'mniMoveUp' : 'mniMoveDown') ?? local(menu, up ? 'mn.i' : 'mn.i-1'));
    return point(item, 'PREVIEW_FIELD_UNAVAILABLE');
  }
  const rowInputText = rowInput?.value ?? '';
  const rowNumber = rt.native(dataset)?.Controller?.FDataTable?.getSelectionModel?.()?.getCurrentPosition?.()?.row;
  const fieldComponent = rt.native(rowField);
  const applied = fieldComponent?.lastValue ?? fieldComponent?.getValue?.() ?? rowInputText;
  const actual = Number.isSafeInteger(rowNumber) ? rowNumber + 1 : Math.round(Number(applied));
  if (step === 'keep_input') {
    formInputs.set(rowInput, {text: rowInputText, committedRow: arg, nativeRow: actual});
    return true;
  }
  const pending = rowInput && formInputs.get(rowInput);
  const pendingActive = pending && document.activeElement === rowInput
    && pending.text === rowInputText && Object.is(pending.nativeRow, actual);
  if (pending && !pendingActive) formInputs.delete(rowInput);
  const row_number = pendingActive
    ? pending.committedRow
    : actual >= 1 && actual <= base.total_rows && Number.isInteger(actual) ? actual : null;
  const currentMatch = row => row.elements.some(el => el.classList.contains('bg-gridmenu-curmatch')
    || el.closest('.x-grid-item')?.classList.contains('bg-gridmenu-curmatch')
    || rt.all('.bg-gridmenu-curmatch', el).length > 0);
  const activeRow = rows.find(currentMatch) ?? null;
  const active = activeRow?.record.data.Name ?? null;
  const isMatch = row => row?.elements.some(el => rt.all('span.bg-gridmenu-searched', el).length > 0)
    || Boolean(row && currentMatch(row));
  const matches = rows.filter(isMatch);
  const matchPosition = activeRow ? matches.indexOf(activeRow) : -1;
  const currentMatchIndex = matchPosition >= 0 ? matchPosition + 1 : null;
  const activeRecordIndex = activeRow ? records.indexOf(activeRow.record) : -1;
  const needle = (searchInput?.value ?? '').toLowerCase();
  const matchKey = chosenSearch === 'name' ? 'Name' : 'DisplayName';
  const unrenderedMatch = record => !rendered.has(record) && Boolean(needle)
    && String(record?.data?.[matchKey] ?? '').toLowerCase().includes(needle);
  const hasUnrenderedBefore = activeRecordIndex > 0
    && records.slice(0, activeRecordIndex).some(unrenderedMatch);
  const hasUnrenderedAfter = activeRecordIndex >= 0
    && records.slice(activeRecordIndex + 1).some(unrenderedMatch);
  const atStart = currentMatchIndex === null || (currentMatchIndex === 1 && !hasUnrenderedBefore);
  const atEnd = currentMatchIndex !== null && currentMatchIndex === matches.length && !hasUnrenderedAfter;
  const spinnerUnavailable = dir => !searchAvailable() || !matches.length || disabled(spinner(dir));
  const spinnerDisabled = dir => spinnerUnavailable(dir) || (dir === 'up' ? atStart : atEnd);
  if (step === 'search_navigate') {
    const direction = arg === 'next' ? 'down' : 'up';
    rt.need(!spinnerUnavailable(direction), 'PREVIEW_SEARCH_UNAVAILABLE');
    if (direction === 'up' && currentMatchIndex === null) {
      throw Error('PREVIEW_SEARCH_UNAVAILABLE: no active match yet; navigate next to activate match 1 before prev');
    }
    if (direction === 'up' && atStart) {
      throw Error(`PREVIEW_SEARCH_UNAVAILABLE: already at first match (1/${matches.length}); navigate next to a later match before prev`);
    }
    if (direction === 'down' && atEnd) {
      throw Error(`PREVIEW_SEARCH_UNAVAILABLE: already at last match (${currentMatchIndex}/${matches.length})`);
    }
    return {active, hit: point(spinner(direction), 'PREVIEW_SEARCH_UNAVAILABLE')};
  }
  if (step === 'search_transition') {
    rt.need(searchAvailable() && active !== null && active !== arg, 'PREVIEW_SEARCH_UNAVAILABLE');
    return true;
  }
  const fieldData = ui.limited(records.slice(0, 50).map((record, index) => ({record,index})), ({record,index}) => {
    const d = record.data;
    const r = rendered.get(record);
    const cell = cellFor(r, valueColumn);
    const {display_text, ...flags} = value(cell, d.Value);
    return {position: index + 1, name: d.Name, label: d.DisplayName, data_type: dtype(d.DataType),
      display_value: cell ? display_text : null, highlighted: isMatch(r), ...flags};
  });
  const selected = rows.filter(r => cellFor(r, valueColumn)?.classList.contains('x-grid-cell-selected'));
  const selection = {type: grid.getSelectionModel?.()?.getSelected?.()?.type ?? (selected.length ? 'cells' : null),
    cells: selected.map(r => ({row: r.index, column: r.record.data.Name}))};
  if (step === 'selection_values') {
    rt.need(task.parameters.row === undefined || task.parameters.row === row_number, 'PREVIEW_CELL_UNAVAILABLE');
    return ui.selectionValues(anchor, arg, resolve, JSON.stringify(selection.cells) === JSON.stringify(arg.cells), row_number);
  }
  return {...base, selected_row: row_number, visible_rows_count: rows.length, row_number,
    total_label: rt.all('.bg-total-label-grid', dataset)[0]?.textContent ?? null,
    show_display_name: show('display_name'), show_name: show('name'),
    row_input_text: rowInputText, row_count_label: rowCountLabel,
    nav_buttons: Object.fromEntries(steps.map(name => [name + '_disabled', disabled(button(name))])),
    search: {display_name_query: input(getField('display_name'))?.value ?? '',
      name_query: input(getField('name'))?.value ?? '', matches_count: matches.length,
      current_match_index: currentMatchIndex, up_disabled: spinnerDisabled('up'), down_disabled: spinnerDisabled('down')},
    fields: fieldData, fields_total: records.length, fields_truncated: records.length > fieldData.length,
    ...(fieldData.length < Math.min(50, records.length) ? {response_truncated: true} : {}),
    selection};
}

export async function runPreviewForm(driver, q, initial, configureColumns) {
  const {page, get, read, click, need, confirm} = driver;
  const requireFocus = async target => need(await get('input_focus', target) === true, 'PREVIEW_FOCUS_UNAVAILABLE');
  const enterText = async (target, text, paste) => {
    await click(await get(target));
    await requireFocus(target);
    await page.keyboard.press('ControlOrMeta+a');
    await requireFocus(target);
    if (!text) await page.keyboard.press('Backspace');
    else if (paste) await page.keyboard.insertText(text);
    else await page.keyboard.type(text);
  };
  if (q.action === 'form_navigate') {
    if (q.step) {
      const expected = {first: 1, prev: initial.row_number - 1, next: initial.row_number + 1,
        last: initial.total_rows}[q.step];
      await click(await get('form_button', q.step));
      await confirm(async () => (await read()).row_number === expected);
    } else {
      await enterText('row_input', q.row_input, false);
      const commit = q.commit ?? 'enter';
      await requireFocus('row_input');
      if (commit !== 'keep') await page.keyboard.press(commit === 'blur' ? 'Tab' : 'Enter');
      if (commit === 'keep') {
        await get('keep_input', initial.row_number);
        await confirm(async () => (await read()).row_number === initial.row_number);
      } else {
        const requested = Number(q.row_input);
        if (/^\d+$/.test(q.row_input) && requested >= 1 && requested <= initial.total_rows) {
          await confirm(async () => (await read()).row_number === requested);
        }
      }
    }
    return {};
  }
  if (q.action === 'form_search') {
    const key = (q.field ?? 'display_name') + '_query';
    if (q.query !== undefined && q.query !== initial.search[key]) {
      await enterText('search_input', q.query, true);
      await confirm(async () => (await read()).search[key] === q.query);
      await page.waitForTimeout(300);
    }
    if (q.clear && (await read()).search[key]) {
      await click(await get('search_clear'));
      await confirm(async () => (await read()).search[key] === '');
    }
    if (q.navigate) {
      const {active, hit} = await get('search_navigate', q.navigate);
      await click(hit);
      await driver.wait('search_transition', active);
    }
    return {};
  }
  const properties = ['display_name','name'];
  const formColumns = state => properties.map(name => ({name, visible: state['show_' + name]}));
  await configureColumns(driver, {
    show_columns: properties.filter(name => q['show_' + name] === true),
    hide_columns: properties.filter(name => q['show_' + name] === false),
  }, formColumns);
  if (!q.move_field) return {};
  const {name, direction, steps = 1} = q.move_field;
  const offset = direction === 'up' ? -1 : 1;
  const start = await get('field_position', name);
  const end = start + steps * offset;
  need(start >= 0 && end >= 0 && end < (await read()).fields_total, 'PREVIEW_FIELD_UNAVAILABLE');
  for (let i = 0; i < steps; i++) {
    const pos = start + i * offset;
    await driver.openMenu(await get('field_menu_point', {column: name}), {button: 'right'});
    await click(await get('move_item', direction));
    await driver.dismiss();
    await confirm(async () => await get('field_position', name) === pos + offset);
  }
  return {};
}

export async function copyPreviewSelection(driver, q, state, target = null) {
  const {page, get, read, click, confirm, need} = driver;
  let cells;
  if (target) {
    cells = [target];
  } else {
    need(state.view_mode === q.surface, 'PREVIEW_VIEW_MISMATCH');
    if (q.surface === 'grid') {
      const available = state.columns.filter(c => c.visible).map(c => c.name);
      const selectedRow = q.row ?? state.selected_row ?? state.visible_row_numbers[0];
      const [first, last] = q.rows ?? [selectedRow, selectedRow];
      const visibleRows = state.visible_row_numbers.filter(row => row >= first && row <= last);
      const columns = q.columns ?? available.filter(c => c !== '__row_number__');
      const indexes = columns.map(c => available.indexOf(c)).sort((a,b) => a - b);
      need(visibleRows.length > 0 && visibleRows.length === last - first + 1
        && indexes[0] >= 0 && indexes.at(-1) - indexes[0] + 1 === indexes.length,
      'PREVIEW_CELL_UNAVAILABLE');
      cells = visibleRows.flatMap(row => indexes.map(i => ({row, column: available[i]})));
    } else {
      need(q.row === undefined || q.row === state.row_number, 'PREVIEW_CELL_UNAVAILABLE');
      const available = await get('form_field_names');
      const positions = (q.columns ?? available.slice(0, 1))
        .map(name => available.indexOf(name)).sort((a,b) => a - b);
      need(positions[0] >= 0 && positions.at(-1) - positions[0] + 1 === positions.length,
        'PREVIEW_CELL_UNAVAILABLE');
      cells = positions.map(i => ({row: i + 1, column: available[i]}));
    }
  }
  const exact = candidate => JSON.stringify(candidate) === JSON.stringify(cells);
  const rowNumbers = cells.every(c => c.column === '__row_number__');
  const selectedCells = s => rowNumbers && s.selected_row_numbers?.length
    ? s.selected_row_numbers.map(row => ({row, column: '__row_number__'})) : s.selection?.cells;
  const selection = () => read().then(selectedCells);
  if (target || q.surface === 'grid') await get('selection_values', {cells, phase: 'pin'});
  const from = await get('cell_point', cells[0]);
  if (cells.length > 1) {
    await driver.drag({from, to: await get('cell_point', cells.at(-1))});
  } else if (!target && q.surface === 'grid') {
    // Studio can clear the initial selection when the grid opens with focus on the row number.
    await click(from, {delay: 80});
    if (q.probe_readonly_edit !== 'delete') {
      const after = await read();
      if (after.view_mode === 'grid' && !selectedCells(after)?.length) {
        await page.waitForTimeout(150);
        const settled = await read();
        if (settled.view_mode === 'grid' && !selectedCells(settled)?.length) {
          // On first open, NavigationModel sends repeat clicks to colRowNo.
          // Moving within the cell selects it through SpreadsheetModel drag-select.
          await driver.drag(await get('cell_point', {...cells[0], drag: true}));
        }
      }
    }
  } else await click(from);
  if (q.probe_readonly_edit === 'delete') {
    need(await get('edit_focus', {cells}) === true, 'PREVIEW_DELETE_REQUIRES_MODAL');
    need(await get('edit_proof', {cells}) === true, 'PREVIEW_DELETE_REQUIRES_MODAL');
    await page.keyboard.press('Delete');
  }
  if (!target && q.probe_readonly_edit !== 'delete') await confirm(async () => exact(await selection()));
  const values = await get('selection_values', {cells, phase: 'capture'});
  const verifySelection = clipboardText => get('selection_values', {cells, phase: 'verify', clipboardText});
  const joinSelection = textFor => values.map((entry, i) => {
    const separator = i === 0 ? '' : cells[i].row === cells[i - 1].row ? '\t' : '\n';
    return separator + textFor(entry);
  }).join('');
  const display_text = joinSelection(entry => entry.text);
  const extra = {display_text, copied_text: null, clipboard_changed: false};
  if (values.some(entry => entry.truncated)) extra.value_truncated = true;
  if (q.copy || target || q.probe_readonly_edit === 'paste') {
    try {
      await page.context().grantPermissions(['clipboard-read','clipboard-write'], {origin: driver.origin});
    } catch { throw Error('PREVIEW_CLIPBOARD_DENIED'); }
  }
  const readClipboard = async () => {
    try { return await page.evaluate('navigator.clipboard.readText()'); }
    catch { throw Error('PREVIEW_CLIPBOARD_DENIED'); }
  };
  if (q.probe_readonly_edit) {
    if (q.probe_readonly_edit === 'paste') {
      const previous = await readClipboard();
      const write = text => page.evaluate(s => navigator.clipboard.writeText(s), text);
      try {
        await write('preview-readonly-probe');
        need(await get('edit_focus', {cells}) === true, 'PREVIEW_FOCUS_UNAVAILABLE');
        need(await get('edit_proof', {cells}) === true, 'PREVIEW_FOCUS_UNAVAILABLE');
        await page.keyboard.press('ControlOrMeta+v');
      } finally {
        await write(previous);
        need(await readClipboard() === previous, 'PREVIEW_CLIPBOARD_UNEXPECTED');
      }
    }
    await page.waitForTimeout(150);
    need(exact(await selection()) && await get('edit_proof', {cells, verify: true}) === true, 'PREVIEW_READONLY_EDIT_CHANGED');
    extra.readonly_edit_unchanged = true;
  }
  if (!q.copy && !target) return extra;
  const before = await readClipboard();
  if (q.focus_toolbar) await get('toolbar_focus');
  await get('selection_values', {cells, phase: 'verifyBeforeCopy'});
  await page.keyboard.press('ControlOrMeta+c');
  await page.waitForTimeout(250);
  const status = await get('clipboard_status');
  if (status.denied) {
    need(status.point, 'PREVIEW_CLIPBOARD_DENIED');
    await click(status.point);
    await confirm(async () => !(await get('clipboard_status')).denied);
    throw Error('PREVIEW_CLIPBOARD_DENIED');
  }
  const after = await readClipboard();
  extra.clipboard_changed = after !== before;
  const expected_copy = joinSelection(entry => entry.full_text);
  const matchesCopy = !q.focus_toolbar && after === expected_copy;
  // Keep the full clipboard proof in the browser so recovery can verify the exact copy.
  await verifySelection(extra.clipboard_changed && matchesCopy ? after : undefined);
  need(!extra.clipboard_changed || matchesCopy, 'PREVIEW_CLIPBOARD_UNEXPECTED');
  if (extra.clipboard_changed) {
    extra.copied_text = joinSelection(({text, full_text}) => full_text.length > text.length
      ? full_text.slice(0, text.length).replace(/[\uD800-\uDBFF]$/u, '') : full_text);
  }
  return extra;
}
