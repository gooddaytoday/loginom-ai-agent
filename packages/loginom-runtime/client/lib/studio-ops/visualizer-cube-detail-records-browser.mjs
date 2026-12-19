export async function detailRecordsSurface(ctx, resolveCell, normalize, readPage, editSort, editFields, search, editFormat, formatKeys, reveal) {
  const { base, root, clear, isPauseMask, rt, task, step, arg } = ctx;
  const { all, one, native, visible, hitPoint, classifyOverlays, readCompleteStoreRows, need } = rt;
  const q = task.parameters, cube = base.FPivotGrid, detail = base.FDetailingController;
  if (base.FStatus !== 4 || !cube || !detail) return null;
  const dom = cmp => cmp?.el?.dom;
  const tag = el => el?.getAttribute('data-tid') ?? '';
  const cubeTag = tag(root);
  const end = (scope, suffix) => scope && one(all('[data-tid]', scope).filter(el => tag(el).endsWith(';' + suffix)), suffix);
  const cmp = (scope, id) => native(end(scope, id));
  const usable = component => component && !component.disabled && !component.isDisabled?.();
  const button = (scope, id) => {
    const el = end(scope, id);
    return usable(native(el)) ? hitPoint(rt.control(scope, tag(el))) : null;
  };
  const unavailable = { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' };
  const disabled = { refusal: 'CUBE_DETAIL_DISABLED' };
  const modeRequired = { refusal: 'CUBE_DETAIL_MODE_REQUIRED' };
  const range = { refusal: 'CUBE_DETAIL_RANGE' };
  const cellRequired = { refusal: 'CUBE_DETAIL_CELL_REQUIRED' };
  const overlays = expectedModal => {
    const o = classifyOverlays({ expectedModal, ownedWizard: root });
    const blockingMasks = o.blockingMasks.filter(mask => !isPauseMask?.(mask));
    return { ...o, blockingMasks, hasBlockingOverlay: Boolean(o.foreignDialogs.length || o.menus.length || blockingMasks.length) };
  };
  const detailButton = cmp(root, 'btnDetailing'), enabled = detailButton?.pressed;
  const typeButton = cmp(root, 'btnDetailingType');
  const panelMode = ['table', 'form', 'statistics'][detail.FDetailingType];
  const mode = panelMode === 'statistics' ? null : panelMode ?? null;
  const form = mode === 'form';
  const manager = mode && detail.FViewManagers?.[form ? 1 : 0];
  const browse = form ? manager?.FBrowseManager?.FController : manager?.FController;
  const panel = form ? end(root, 'EmbeddedBrowseForm') : dom(browse?.FView);
  const scope = panel && root.contains(panel) && visible(panel)
    && tag(panel).startsWith(cubeTag + ';') && tag(panel).endsWith(form ? ';EmbeddedBrowseForm' : ';EmbeddedBrowseView') ? panel : null;
  const toolbar = end(scope, form ? 'tlbTop' : 'tbrBrowseViewTop');
  const coords = detail.FCoords;
  const cell = coords && Number.isSafeInteger(coords.x) && coords.x >= 0 && Number.isSafeInteger(coords.y) && coords.y >= 0
    ? { row_index: coords.y, col_index: coords.x } : null;
  const sameCell = (left, right) => left?.row_index === right?.row_index && left?.col_index === right?.col_index;
  const element = address => cube.FCellEls?.[address.row_index - (cube.FromRow ?? 0)]?.[address.col_index - (cube.FromCol ?? 0)];
  const selected = el => cube.FSelectedEl === el || el?.classList?.contains('bg-viewers-cube-pivot-cell-item-selected');
  const pivotSelection = cube.FSelection;
  const selectedCell = Number.isSafeInteger(pivotSelection?.x) && pivotSelection.x >= 0
    && Number.isSafeInteger(pivotSelection?.y) && pivotSelection.y >= 0
    ? { row_index: pivotSelection.y, col_index: pivotSelection.x } : cell;
  const rowsTotal = base.FPivotDataSource?.RowHeaderStore?.ItemsCount;
  const colsTotal = base.FPivotDataSource?.ColHeaderStore?.ItemsCount;
  const totals = { rows: rowsTotal, cols: colsTotal };
  const resolve = () => resolveCell(cube, q, normalize, totals);
  const clean = () => clear() && !overlays().hasBlockingOverlay;

  const revealAddress = (address, restoring = false) => reveal(cube, root, address, totals, null, clean,
    task.deadline - (restoring ? 0 : 5000));
  const editorName = kind => kind === 'sort' ? 'BrowseSorting' : 'BrowseFormat';
  const dialog = kind => one(overlays().dialogs.filter(el => tag(el) === cubeTag + ';ModalWindow_' + editorName(kind)));
  const menuPoint = (owner, suffix) => {
    const item = one(all('[data-tid]').filter(el => tag(el).startsWith(cubeTag + ';') && tag(el).endsWith(';' + suffix)));
    const o = overlays();
    const menu = dom(owner?.getMenu?.() ?? owner?.menu);
    if (!item || o.dialogs.length || o.blockingMasks.length || !o.menus.includes(menu)
      || o.menus.some(el => !el.contains(item)) || !menu?.contains(item)) return null;
    return hitPoint(item);
  };
  const formatMenu = () => form && one(rt.exact('mnContextDataDetail'));
  const exportControl = () => cmp(toolbar, form ? 'b.s' : 'btnExport');
  if (step === 'mode_item')
    return menuPoint(typeButton, { table: 'dtBrowse', form: 'dtForm', statistics: 'dtStatistics' }[arg]);
  if (step === 'cleanup_editor') {
    if (arg === 'mode' || arg === 'export') {
      const owner = arg === 'mode' ? typeButton : exportControl();
      const o = overlays(), menu = owner?.getMenu?.() ?? owner?.menu;
      if (o.dialogs.length || o.blockingMasks.length || o.menus.some(el => el !== dom(menu))) return null;
      if (o.menus.length) menu.hide();
      return {};
    }
    if (arg === 'format') {
      const menu = formatMenu();
      if (menu) {
        const o = overlays(dialog(arg));
        const component = native(menu);
        if (o.menus.length !== 1 || o.menus[0] !== menu || o.foreignDialogs.length || o.blockingMasks.length
          || typeof component?.hide !== 'function') return null;
        component.hide();
      }
    }
    if (arg !== 'search') {
      const dlg = dialog(arg);
      if (!dlg) return clean() ? {} : null;
      const point = !overlays(dlg).hasBlockingOverlay && button(dlg, 'btnCancel');
      return point ? { point } : null;
    }
  }
  if (step === 'editor_closed' && arg !== 'search') return clean();
  if (step === 'resolve_cell') {
    if (!clean()) return null;
    if (!q.cell && !q.cell_path) return { cell: null };
    if (q.cell && !element(q.cell) && !await revealAddress(q.cell)) {
      if (!clean()) return null;
      if (!cube.FCellEls?.[0]?.length && q.cell.row_index < rowsTotal && q.cell.col_index < colsTotal) {
        return { rendering: true };
      }
      return { refusal: 'CUBE_CELL_NOT_FOUND' };
    }
    if (!clean() || q.cell_path && rowsTotal > 0 && colsTotal > 0 && !cube.FCellEls?.[0]?.length) return null;
    const address = resolve();
    return address.refusal ? address : { cell: address };
  }
  if (step === 'panel_state') {
    if (!clean() || typeof enabled !== 'boolean' || !panelMode || detail.FDetailingTypeDirty) return null;
    return !arg || arg.enabled === enabled && arg.mode === panelMode ? { enabled, mode: panelMode } : null;
  }
  if (step === 'enable') return clean() && typeof enabled === 'boolean'
    ? enabled === arg || button(root, 'btnDetailing') || unavailable : null;
  if (step === 'enabled') return clean() && enabled === arg;
  if (step === 'mode') {
    if (!clean() || !enabled) return null;
    const want = arg ?? mode ?? 'table';
    if (want === panelMode) return { want };
    const point = button(root, 'btnDetailingType');
    return point ? { want, point } : unavailable;
  }
  if (step === 'mode_ready') return clean() && panelMode === arg && !detail.FDetailingTypeDirty;
  if (step === 'selection_state') {
    if (!clean() || arg && !sameCell(selectedCell, arg.cell)) return null;
    if (selectedCell && mode && enabled && (detail.FCoordsDirty || !sameCell(cell, selectedCell))) return null;
    if (!selectedCell || !enabled || !mode) return { cell: selectedCell, record_index: null, page: null };
  }
  if (step === 'select_cell' || step === 'restore_cell') {
    if (!clean()) return null;
    if (step === 'select_cell' && (!enabled || !mode)) return null;
    if (!element(arg) && (q.cell || step === 'restore_cell') && !await revealAddress(arg, step === 'restore_cell')) {
      return clean() ? { refusal: 'CUBE_CELL_NOT_FOUND' } : null;
    }
    if (!clean()) return null;
    if (step === 'select_cell') {
      const target = resolve();
      if (target.refusal) return target;
      if (!sameCell(target, arg)) return null;
    }
    const el = element(arg);
    if (!el || !root.contains(el)) return unavailable;
    if (sameCell(selectedCell, arg) && selected(el)) return true;
    if (!hitPoint(el)) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return hitPoint(el) ?? unavailable;
  }
  if ((step === 'detail_ready' || step === 'snapshot') && clean()) {
    if (enabled === false) return { enabled, mode: null, cell: null };
    if (enabled && !cell && end(root, 'pnlDetailing;StubView;lblStubView'))
      return q.action === 'read' || q.action === 'configure' && !Object.keys(flagNames()).some(k => k in q) && !q.display_mode
        ? { enabled, mode, cell, flags: {}, rows_total: 0, rows_truncated: false } : cellRequired;
  }
  if (!enabled) return step === 'detail_ready' ? disabled : null;
  if (!scope || !toolbar || browse?.FStatus !== 4 || detail.FCoordsDirty || detail.FShowDirty || detail.FDetailingTypeDirty
    || (form && manager.FAppliedState && manager.FAppliedState.Status !== 4) || manager.FDisposed) return null;
  const flagIds = flagNames();
  const flags = Object.fromEntries(Object.entries(flagIds).map(([key, id]) => [key, cmp(toolbar, id)?.pressed]));
  const grid = cmp(scope, form ? 'grdDataDetail' : 'grdData');
  const header = id => (grid?.getColumnManager?.().getColumns?.() ?? []).find(column =>
    (column.getItemId?.() ?? column.itemId) === id || tag(dom(column)).endsWith(';' + id)) ?? cmp(scope, id);
  const hidden = col => col.isHidden?.() ?? col.hidden;
  const display = () => {
    const label = header('colDetailName'), technical = header('colName');
    if (!label || !technical) return null;
    if (hidden(label)) return hidden(technical) ? null : 'name';
    return hidden(technical) ? 'label' : 'both';
  };
  const page = readPage(browse);
  const sortController = browse.FBrowseViewSortingController;
  const readSort = (store, locale) => {
    const keys = rows(store, true);
    if (!keys || typeof locale !== 'boolean') return null;
    return { keys: keys.map(({ data }) => ({ column: data.Name, direction: data.SortDirection === 1 ? 'desc' : 'asc',
      case_sensitive: Boolean(data.CaseSensitive) && [5, 6].includes(data.DataType
        ?? browse.ViewColumnsStore?.findRecord?.('Name', data.Name, 0, false, true, true)?.data?.DataType) })),
    locale_aware: locale };
  };
  const sort = () => readSort(sortController?.FSortingStore, sortController?.FLocaleAware);
  const metadata = () => rows(browse.ViewColumnsStore ?? (form ? grid?.getStore?.() : null))?.map(({ data }) => data)
    .sort((a, b) => a.Index - b.Index);
  const field = data => ({ name: data.Name, label: data.DisplayName ?? data.Name,
    visible: Boolean(form ? data.InDetail ?? data.InGrid : data.InGrid),
    width: data.Width > 0 ? data.Width : null, display_format: data.DisplayFormat || null });
  const selection = () => browse.FBrowseViewDataGrid?.FCurrentSelectedCell;
  const recordIndex = () => {
    if (!page?.rows_total) return null;
    const index = selection()?.[0];
    const start = (page.page - 1) * page.page_size;
    return Number.isSafeInteger(index) && index >= 0 && start + index < page.rows_total ? start + index + 1 : null;
  };
  if (step === 'selection_state') {
    if (!form) return page && { cell: selectedCell, record_index: null, page: page.page };
    const record = recordIndex();
    return page && (record || page.rows_total === 0) ? { cell: selectedCell, record_index: record, page: null } : null;
  }

  if (step.startsWith('search_') || step === 'cleanup_editor' || step === 'editor_closed' && arg === 'search') {
    if (form) return modeRequired;
    const searchStep = step === 'cleanup_editor' ? 'search_cleanup' : step === 'editor_closed' ? 'search_closed' : step;
    const nav = { rt, task, step: searchStep, arg, base: browse,
      tableRoot: toolbar, button, component: cmp, tableOverlays: overlays };
    if (step === 'search_selection') {
      const [row, column] = selection() ?? [];
      return arg && Number.isSafeInteger(row) && typeof column === 'string' ? { row_index: row, column }
        : arg ? null : { row_index: null, column: null };
    }
    if (!['search_settings', 'search_submit', 'search_result', 'search_closed'].includes(searchStep)) return search(nav);

    const { prepare } = rt.requireSession({ allowNested: true });
    if (searchStep === 'search_closed') {
      delete prepare.cubeDetailSearch;
      return search(nav);
    }
    if (prepare.cubeDetailSearch?.operation !== task.operationId) {
      prepare.cubeDetailSearch = { operation: task.operationId };
    }
    const state = prepare.cubeDetailSearch;
    const menu = dom(cmp(toolbar, 'btnHeaderSearch')?.menu);
    const o = overlays();
    const quiet = visible(menu) && o.menus.every(el => el === menu)
      && !o.blockingMasks.length && !o.dialogs.length && !o.infoToasts.length && !all('[data-tid="toast"]').length;
    const engine = browse.FBrowseViewSearch;
    const cached = engine?.FSearchParamsCached, results = engine?.FSearchResults;
    const snapshot = () => [menu, engine, cached, results, JSON.stringify(selection()),
      JSON.stringify(Object.keys(results ?? {})), ...Object.entries(cached ?? {}).flat()];
    if (state.before && !state.started) {
      const current = quiet ? snapshot() : [];
      state.started = current.length !== state.before.length || current.some((value, i) => value !== state.before[i]);
    }
    if (step === 'search_result') return state.started ? search(nav) : { idle: true };
    // Recheck the original click before touching the menu on a retry.
    if (arg && state.started) return { started: true };
    if (step === 'search_settings') return quiet ? search(nav) : null;

    const column = q.search.column && cmp(menu, 'cbxSearchColumn');
    const ready = quiet && engine && cmp(toolbar, 'cbbHeaderSearch')?.getValue() === q.search.query
      && (!q.search.column || usable(column) && column.getValue() === q.search.column);
    const point = ready ? search(nav) : null;
    const last = state.point;
    state.point = point;
    if (!point || last?.x !== point.x || last.y !== point.y) return null;
    state.before = snapshot();
    state.point = null;
    return point;
  }

  const formatButton = () => cmp(toolbar, 'btnDataGridFormat') ?? one(all('[data-tid]', toolbar).map(native).filter(c =>
    typeof c?.isXType === 'function' && c.isXType('button') && /^(?:Формат|Формат полей)$/u.test(c.getText?.() || c.tooltip || '')));
  if (step === 'open_editor' && clean()) {
    const control = arg === 'sort' ? cmp(toolbar, 'btnDataGridSort') : formatButton();
    if (arg === 'format' && form && !control) {
      const gridRoot = dom(grid);
      if (!gridRoot) return unavailable;
      for (const row of all('.x-grid-row', gridRoot)) {
        const point = hitPoint(row);
        if (point) return { ...point, button: 'right' };
      }
      return unavailable;
    }
    return usable(control) && hitPoint(dom(control)) || unavailable;
  }
  if (step === 'format_menu_item') {
    const menu = formatMenu(), o = overlays();
    if (!menu || o.menus.length !== 1 || o.menus[0] !== menu || o.dialogs.length || o.blockingMasks.length
      || o.infoToasts.length || all('[data-tid="toast"]').length) return null;
    const item = cmp(menu, 'btnDataGridFormat');
    return usable(item) && hitPoint(dom(item)) || unavailable;
  }
  if (['edit_sort', 'edit_format', 'apply_editor', 'cancel_editor'].includes(step)) {
    const kind = step === 'edit_sort' ? 'sort' : step === 'edit_format' ? 'format' : arg;
    const dlg = dialog(kind);
    if (!dlg || overlays(dlg).hasBlockingOverlay) return null;
    if (step === 'edit_sort') return editSort({ q, dlg, cmp, rows, rt, readSort, current: sort() });
    if (step === 'edit_format') return editFields({ q, dlg, cmp, rows, rt, editFormat, formatKeys });
    return button(dlg, step === 'apply_editor' ? 'btnApply' : 'btnCancel');
  }
  if (step === 'export_format') {
    const control = exportControl(), menu = dom(control?.getMenu?.() ?? control?.menu);
    const o = overlays();
    if (!menu || o.menus.length !== 1 || o.menus[0] !== menu || o.dialogs.length || o.blockingMasks.length) return null;
    const item = cmp(menu, arg === 'xlsx' ? 'mn.ch' : 'mn.ch-1')
      ?? one(all('[data-tid]', menu).map(native).filter(c => c?.isXType?.('menuitem')
        && [arg, 'экспорт в ' + arg].includes(c.text?.trim()?.toLowerCase())));
    return usable(item) ? hitPoint(dom(item)) : null;
  }
  if (!clean()) return null;
  if (step === 'enter_view') return true;
  if (step === 'export_button') return { disabled: !usable(exportControl()), repeat_headers: false };
  if (step === 'export_menu') {
    const control = exportControl();
    if (!usable(control) || typeof control.showMenu !== 'function') return unavailable;
    control.showMenu();
    return true;
  }
  if (step === 'export_state') return cell && (!arg || sameCell(cell, arg)) ? { enabled, mode, cell } : null;
  if (!page || !grid) return null;
  if (step === 'detail_ready' || step === 'snapshot') {
    if (!cell || arg && (!sameCell(cell, arg) || !selected(element(arg))
      || cube.FSelection && (cube.FSelection.x !== arg.col_index || cube.FSelection.y !== arg.row_index))) return null;
    if (step === 'detail_ready' && arg?.restoring) return clean();
    if (Object.values(flags).some(value => typeof value !== 'boolean')) return null;
    if (form && (q.page || q.row_offset !== undefined || q.wrap_headers !== undefined) || !form && q.display_mode)
      return modeRequired;
    if (!(q.show_row_number ?? flags.show_row_number) && !(q.show_record_number ?? flags.show_record_number))
      return { refusal: 'CUBE_DETAIL_NUMBERING_REQUIRED' };
    if (step === 'detail_ready') {
      if (q.page > page.page_count) return range;
      if (q.search?.column) {
        const columns = metadata();
        if (!columns) return null;
        if (!columns.some(row => row.Name === q.search.column && row.InGrid)) return { refusal: 'VISUALIZER_FIELD_UNAVAILABLE' };
      }
      return { enabled, mode, flags, page: page.page };
    }
    const data = metadata();
    if (!data) return null;
    const info = { enabled, mode, flags, cell };
    if (!form) {
      const visibleFields = data.filter(row => row.InGrid).map(field);
      const columns = visibleFields.slice(0, q.max_cols);
      const preview = readPage(browse, q.max_rows, q.row_offset ?? 0, columns);
      if (preview?.refusal || !preview) return preview;
      return { ...info, ...preview, columns, cols_total: visibleFields.length, cols_truncated: columns.length < visibleFields.length,
        ...(sort() && { sorting: sort() }) };
    }
    const record = recordIndex(), display_mode = display(), shown = data.filter(row => row.InDetail ?? row.InGrid);
    if (!display_mode || page.rows_total && !record) return null;
    const source = record && browse.FBrowseViewDataSourceController?.FDataStore?.getAt((record - 1) % page.page_size)?.data;
    const fields = shown.slice(0, q.max_cols).map(data => {
      const raw = source?.[data.Name];
      const element = end(dom(grid), 'colDetailValue_' + data.Name);
      const inner = element?.querySelector?.('.x-grid-cell-inner');
      const value = !record || raw?.IsNull ? null
        : raw && typeof raw === 'object' ? raw.ValueText ?? null : inner?.textContent ?? element?.textContent;
      return { ...field(data), value: value == null ? value : String(value) };
    });
    if (fields.some(field => field.value === undefined)) return null;
    return { ...info, display_mode, fields, record_index: record, record_count: page.rows_total,
      rows_total: page.rows_total, rows_truncated: false, cols_total: shown.length, cols_truncated: fields.length < shown.length };
  }
  if (step === 'flag_ready') return flags[arg.flag] === arg.value;
  if (step === 'flag') return flags[arg.flag] === arg.value || button(toolbar, flagIds[arg.flag]) || unavailable;
  if (step === 'display_mode') {
    const label = header('colDetailName'), technical = header('colName');
    if (typeof label?.setVisible !== 'function' || typeof technical?.setVisible !== 'function') return unavailable;
    if (display() === arg) return true;
    if (arg !== 'name' && hidden(label)) label.setVisible(true);
    if (arg !== 'label' && hidden(technical)) technical.setVisible(true);
    if (arg === 'name' && !hidden(technical) && !hidden(label)) label.setVisible(false);
    if (arg === 'label' && !hidden(label) && !hidden(technical)) technical.setVisible(false);
    return true;
  }
  if (step === 'display_ready') return display() === arg;
  if (step === 'verify_sort') return JSON.stringify(sort()) === JSON.stringify(arg);
  if (step === 'verify_format') {
    const data = metadata();
    return data?.length === arg.length && arg.every((want, i) => {
      const row = field(data[i]);
      return ['name', 'visible', 'width', 'display_format'].every(key => want[key] === row[key]);
    });
  }
  if (step === 'change_page') {
    if (arg > page.page_count) return range;
    const pager = browse.FBrowseViewPagingPanel;
    if (pager?.Owner !== browse || typeof pager.SetPageIndex !== 'function') return unavailable;
    const store = browse.FBrowseViewDataSourceController.FDataStore;
    rt.requireSession({ allowNested: true }).prepare.cubeDetailPage = { store, load: store.loadCount, first: store.getAt(0) };
    pager.SetPageIndex(arg - 1);
    return true;
  }
  if (step === 'page_ready') {
    const old = rt.requireSession({ allowNested: true }).prepare.cubeDetailPage;
    const store = browse.FBrowseViewDataSourceController.FDataStore;
    return Boolean(old && page.page === arg && (store !== old.store || store.loadCount > old.load || store.getAt(0) !== old.first));
  }
  if (step === 'navigation_goal') {
    if (!form) return modeRequired;
    if (!page.rows_total) return q.step === 'goto' ? range : { move: false };
    const record = recordIndex();
    if (!record) return null;
    const targets = { first: 1, prev: Math.max(1, record - 1), next: Math.min(page.rows_total, record + 1),
      last: page.rows_total, goto: q.record_index };
    const index = targets[q.step], move = index !== record;
    if (index > page.rows_total) return range;
    if (move && q.step === 'goto' && typeof browse.FBrowseViewDataGrid?.SelectRow !== 'function') return unavailable;
    return { index, move };
  }
  if (step === 'record_ready') return clean() && recordIndex() === arg;
  if (step === 'goto_record') {
    if (!clean()) return null;
    const dataGrid = browse.FBrowseViewDataGrid;
    if (typeof dataGrid?.SelectRow !== 'function') return unavailable;
    dataGrid.SelectRow(arg - 1);
    return true;
  }
  if (step === 'navigate') return button(toolbar, 'btnSelect' + arg[0].toUpperCase() + arg.slice(1)) ?? unavailable;

  function flagNames() {
    return form ? { show_row_number: 'btnBrowseDataGridShowRowNo', show_record_number: 'btnBrowseDataGridShowRecNo',
      show_type_icons: 'btnBrowseDataGridDataTypeIcon', show_nulls: 'btnFormDataGridShowNulls' }
      : { show_row_number: 'btnShowRowNo', show_record_number: 'btnShowRecNo',
        show_type_icons: 'btnDataGridDataTypeIcon', show_nulls: 'btnDataGridShowNulls', wrap_headers: 'btnHeaderWordWrap' };
  }

  function rows(store, filtered = false) {
    const checked = readCompleteStoreRows(store, { maxItems: 10000 });
    if (checked.complete) return checked.items;
    if (!store || store.isLoading?.() || store.isBufferedStore || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging)
      return null;
    const records = store.getRange?.();
    const source = store.getData?.()?.getSource?.()?.items;
    return Array.isArray(records) && records.length === store.getCount?.() && records.length <= 10000
      && (filtered || (!source || source.length === records.length) && !store.isFiltered?.()) ? records : null;
  }
}
