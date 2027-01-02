export function qualityViewSurface(ctx, quality, planSelection, snapshot, project, validThreshold) {
  const {rt, task, step, arg, base, root, prepare, overlays} = ctx;
  const {need, visible, all, one, native, hitPoint, readCompleteStoreRows} = rt;
  const q = task.parameters;
  const refusal = code => ({refusal: code});
  const dom = cmp => cmp?.el?.dom;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const suffix = (el, id) => tid(el) === id || tid(el).endsWith(';' + id);
  const element = (scope, id, eligible) => scope ? one(all('[data-tid]', scope)
    .filter(el => suffix(el, id) && (!eligible || eligible(el))), id) : null;
  const component = (scope, id) => native(element(scope, id));
  const item = id => {
    const cmp = base.Items?.[id];
    return dom(cmp) && root.contains(dom(cmp)) ? cmp : component(root, id);
  };
  const id = cmp => cmp?.getItemId?.() ?? tid(dom(cmp)).split(';').at(-1);
  const usable = cmp => cmp && !cmp.disabled && !cmp.isDisabled?.();
  const button = cmp => usable(cmp) ? hitPoint(dom(cmp)) : null;
  const records = store => {
    if (!store || store.isLoading?.() || store.updating > 0) return null;
    const source = store.getSource?.();
    if (source) {
      // Discrete and continuous tabs are filtered projections of the overview.
      if (source.isFiltered?.() || !records(source)) return null;
      const items = store.getData?.()?.items;
      return Array.isArray(items) && items.length === store.getCount?.() ? items : null;
    }
    const check = readCompleteStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER});
    if (check.complete) return check.items;
    // Local quality stores can acquire their first records without a proxy load.
    if (check.reason !== 'store_not_loaded' || store.isFiltered?.()) return null;
    const collection = store.getData?.();
    const items = collection?.items;
    if (items?.length === 0 && (store === base.FColumnsStatsStore || store === grid('summary')?.getStore?.())
      && !store.isLoaded?.() && !(store.loadCount > 0)) return null;
    return Array.isArray(items) && items.length === store.getCount?.()
      && (store.getTotalCount?.() ?? items.length) <= items.length
      && (collection.getSource?.()?.items?.length ?? items.length) === items.length ? items : null;
  };
  const tab = Object.keys(quality.tabs).find(tab => item(quality.tabs[tab][0])?.pressed === true);
  const grid = tab => item(quality.tabs[tab][1]);
  const gridOnscreen = target => {
    const el = dom(target);
    if (!visible(el)) return false;
    // ExtJS can hide inactive cards by moving them far above the viewport.
    const {top, bottom, right} = el.getBoundingClientRect();
    return top >= 0 && bottom > 0 && right > 0;
  };
  const columns = tab => {
    const target = grid(tab);
    return target?.getColumnManager?.().getColumns() ?? target?.headerCt?.getGridColumns?.() ?? [];
  };
  const findColumn = (tab, key) => one(columns(tab).filter(col => id(col) === key || col.dataIndex === key), key);
  const metricColumnId = (tab, metric) => 'col' + (tab === 'discrete' ? 'Discrete' : 'Continue') + metric.slice(4);
  const visibleColumn = col => col && !col.hidden && !col.isHidden?.();
  const panelOpen = key => {
    const panel = item(key);
    return visible(dom(panel)) && !panel.collapsed;
  };
  const detailRoot = () => dom(item('pnlPreview'));
  const detailGrid = () => one([...detailRoot()?.querySelectorAll('[data-tid]') ?? []]
    .filter(el => /;EmbeddedBrowseView(?:-\d+)?;grdData$/.test(tid(el))));
  const histogramRoot = () => dom(item('pnlHistogram'));
  const detailControl = key => component(detailRoot(), key);
  const histogramControl = key => component(histogramRoot(), key);
  const pressed = cmp => cmp?.pressed ?? cmp?.checked ?? null;
  const modeButton = key => key === 'btnPreviewType' ? item(key) : histogramControl(key);
  const modeValues = key => key === 'btnPreviewType' ? quality.detailModes : quality.histogramModes;
  const modeMenu = cmp => cmp?.getMenu?.() ?? cmp?.menu;
  const modeItem = (key, mode) => modeValues(key)[mode];
  const modeValue = key => {
    const cmp = modeButton(key);
    const menuItems = modeMenu(cmp)?.items?.items ?? [];
    const active = cmp?.getActiveItem?.() ?? menuItems.find(item => item.checked === true);
    if (!active && key === 'btnPreviewType' && !visible(dom(cmp))
      && panelOpen('pnlPreview') && visible(detailGrid())) return 'table';
    return Object.keys(modeValues(key)).find(mode => modeItem(key, mode) === id(active)) ?? null;
  };
  const overlay = overlays();
  const settingsDialog = one(overlay.dialogs.filter(el => native(el)?.$className ===
    'bg.viewers.dataquality.view.QualityViewSettings'
    || /(?:^|;)(?:ModalWindow_)?QualityViewSettings(?:-\d+)?$/.test(tid(el))), 'Data Quality settings');
  const hasPendingIndicators = () => Boolean(base.FIndicatorsStore?.getModifiedRecords?.()?.length
    || base.FIndicatorsStore?.getData?.()?.items?.some(record => record.dirty));
  const searchMiss = el => /(?:не найден|нет совпад)/i.test(rt.text(el));
  const searchMessage = () => one(overlay.dialogs.filter(el => tid(el) === 'msgbox' && searchMiss(el)));
  const searchToast = () => overlay.infoToasts.find(el => searchMiss(el) && !prepare.qualitySearch?.toasts.has(el));
  const ownProgress = q.action === 'read' && base.FCalculating && !overlay.dialogs.length && !overlay.menus.length
    && overlay.blockingMasks.every(el => root.contains(el));
  if (step === 'cleanup_overlay') return cleanupOverlay();
  if (step === 'settings' || step === 'settings_button' || step === 'settings_closed') return settingsStep();
  if (['menu_mode', 'search_submit', 'search_state', 'search_cancel', 'search_closed'].includes(step)) return menuStep();
  if (step === 'ready' && arg && base.FCalculating === true) return {calculating: true};
  if (overlay.hasBlockingOverlay && !ownProgress || base.FStatus !== 4 || !tab) return null;

  if (step === 'plan') {
    if (base.FCalculating && q.action !== 'read') return null;
    const plan = {
      settings: q.action === 'read' && q.include_settings || q.action === 'configure'
        && (q.discard_dialog || q.indicators || q.outlier_method || Object.keys(quality.thresholds).some(key => q[key] !== undefined)),
      calculate: q.action === 'calculate' || q.action === 'configure' && !q.discard_dialog && q.calculate !== false,
      reset: q.action === 'calculate' && q.recalculate !== false && base.FReadyFlag === true,
    };
    if (q.action === 'configure' && ['selected_fields', 'select_fields', 'deselect_fields', 'select_all', 'deselect_all'].some(k => q[k])) {
      const rows = records(grid('summary')?.getStore?.());
      if (!rows) return null;
      plan.selected = planSelection(q, rows);
      if (!plan.selected) return refusal('DQ_FIELD_UNAVAILABLE');
      plan.selectionChanges = plan.selected.some(([, value], i) => value !== rows[i].data.Selected);
    }
    if (q.action === 'read' || q.action === 'configure' || q.action === 'calculate') return plan;
    plan.tab = q.tab ?? tab;
    if (q.action === 'inspect') {
      if (!base.FReadyFlag) return refusal('DQ_NOT_CALCULATED');
      if (q.detail_mode && q.detail_mode !== 'table' && q.detail_mode !== modeValue('btnPreviewType')) {
        const btn = modeButton('btnPreviewType');
        if (!usable(btn) || !visible(dom(btn))) return refusal('DQ_TAB_UNAVAILABLE');
      }
      if (q.field) {
        const rows = records(grid('summary')?.getStore?.());
        if (!rows) return null;
        const field = rows.find(row => row.data.Name === q.field)?.data;
        if (!field?.Selected) return refusal('DQ_FIELD_UNAVAILABLE');
        const fieldTab = {1: 'continuous', 2: 'discrete'}[field.DataKind];
        if (!fieldTab || q.tab && q.tab !== 'summary' && q.tab !== fieldTab) return refusal('DQ_TAB_UNAVAILABLE');
        plan.tab = fieldTab;
        plan.metric = q.metric ?? 'qvitHistogram';
        const rowsOfKind = records(grid(fieldTab)?.getStore?.());
        if (!rowsOfKind) return null;
        const result = rowsOfKind.find(row => row.data.Name === q.field)?.data;
        if (!result) return refusal('DQ_FIELD_UNAVAILABLE');
        plan.index = result.Index;
        plan.zero = metricEmpty(result, plan.metric);
      }
      plan.detailOpen = q.detail_open ?? (q.detail_mode || q.detail_search || q.detail_page || q.show_row_number !== undefined
        || q.show_record_number !== undefined ? true : undefined);
      plan.histogramOpen = q.histogram_open ?? (q.histogram_mode ? true : undefined);
      if (q.histogram_mode && plan.tab !== 'discrete') return refusal('DQ_TAB_UNAVAILABLE');
      if (plan.detailOpen === false && (q.detail_mode || q.detail_search || q.show_row_number !== undefined
        || q.show_record_number !== undefined) || plan.histogramOpen === false && q.histogram_mode)
        return refusal('DQ_SETTING_INVALID');
      if (q.metric === 'qvitHistogram' && (plan.detailOpen ?? panelOpen('pnlPreview'))
        && !visibleColumn(findColumn(plan.tab, q.metric) ?? findColumn(plan.tab, metricColumnId(plan.tab, q.metric)))) {
        return refusal('DQ_INDICATOR_INVALID');
      }
    }
    if (plan.tab !== tab && !usable(item(quality.tabs[plan.tab][0]))) {
      return refusal(base.FReadyFlag ? 'DQ_TAB_UNAVAILABLE' : 'DQ_NOT_CALCULATED');
    }
    if (q.sort || q.columns) {
      const keys = [...(q.columns?.show ?? []), ...(q.columns?.hide ?? [])];
      if (keys.some(key => !findColumn(plan.tab, key))) return refusal('DQ_INDICATOR_INVALID');
      if (q.sort?.column) {
        const col = findColumn(plan.tab, q.sort.column);
        if (!col || col.sortable !== true || !col.dataIndex) return refusal('DQ_INDICATOR_INVALID');
      }
    }
    plan.tabButton = quality.tabs[plan.tab][0];
    return plan;
  }
  if (step === 'ready') {
    const ready = base.FReadyFlag === true && !base.FCalculating;
    if (!arg) return ready;
    return {ready, point: base.FReadyFlag === false && !base.FCalculating ? button(item(arg)) : null};
  }
  if (step === 'reset') {
    need(!base.FCalculating, 'Data Quality is calculating');
    if (base.FReadyFlag) base.SetReadyFlag(false);
    need(base.FReadyFlag === false, 'Data Quality reset unconfirmed');
    return true;
  }
  if (step === 'control') return button(arg === 'btnHistogramDisplayType' ? modeButton(arg) : item(arg));
  if (step === 'open_mode') {
    const cmp = modeButton(arg);
    need(usable(cmp) && visible(dom(cmp)), 'Data Quality mode control unavailable');
    if (!visible(dom(modeMenu(cmp)))) cmp.showMenu();
    return visible(dom(modeMenu(cmp)));
  }
  if (step === 'tab') return tab === arg && gridOnscreen(grid(tab));
  if (step === 'units') return item('btnPercentAbsolute')?.pressed === (arg === 'absolute');
  if (step === 'collapsed') return Boolean(item('grdDataSetQuality')?.collapsed) === arg;
  if (step === 'splitter') {
    const splitter = element(root, 'cntOverview;bordersplitter');
    return splitter ? hitPoint(one(all('.x-collapse-el', splitter))) : null;
  }
  if (step === 'panel') return panelOpen(arg[0]) === arg[1];
  if (step === 'mode') return modeValue(arg[0]) === arg[1];
  if (step === 'mode_button_hidden') return !visible(dom(modeButton(arg)));
  if (step === 'detail_numbers_check') {
    const rowNo = pressed(detailControl('btnShowRowNo'));
    const recordNo = pressed(detailControl('btnShowRecNo'));
    if (rowNo === null || recordNo === null) return null;
    return (q.show_row_number ?? rowNo) || (q.show_record_number ?? recordNo)
      ? true : refusal('DQ_SETTING_INVALID');
  }
  if (step === 'detail_control') return button(detailControl(arg));
  if (step === 'detail_toggle') return pressed(detailControl(arg[0])) === arg[1];
  if (step === 'selection') return selectFields();
  if (step === 'layout') return changeLayout(arg);
  if (step === 'metric' || step === 'metric_selected') return metricStep();
  if (step === 'detail_paging' || step === 'detail_change_page') {
    if (!panelOpen('pnlPreview')) return {};
    const mode = modeValue('btnPreviewType');
    if (!mode) return null;
    if (mode !== 'table') return {};
    const state = detailState(selectedMetric());
    if (!state?.paging) return null;
    if (step === 'detail_paging') return state.paging;
    const {store, rows, paging} = state;
    const pager = embedded('FBrowseViewPagingPanel', store)?.FBrowseViewPagingPanel ?? all('[data-tid]', detailRoot())
      .map(el => native(el)).find(cmp => typeof cmp?.SetPageIndex === 'function');
    need(arg <= paging.page_count && typeof pager?.SetPageIndex === 'function', 'Data Quality paging unavailable');
    prepare.qualityPageLoad = {operation: task.operationId, store, count: store.loadCount, first: rows[0]};
    pager.SetPageIndex(arg - 1);
    return true;
  }
  if (step === 'set_search') {
    const input = detailControl('cbbHeaderSearch'), cmp = detailControl('btnHeaderSearch');
    if (!input || !cmp) return null;
    if (input.getValue() !== q.detail_search) input.setValue(q.detail_search);
    need(input.getValue() === q.detail_search, 'Data Quality detail search not set');
    if (!usable(cmp)) return null;
    if (prepare.qualitySearch?.operation !== task.operationId) {
      prepare.qualitySearch = {operation: task.operationId, toasts: new Set(overlay.infoToasts)};
    }
    if (!visible(dom(modeMenu(cmp)))) cmp.showMenu();
    return visible(dom(modeMenu(cmp)));
  }
  if (step === 'snapshot') {
    const out = snapshot({base, items: item, records, panelOpen, activeTab: tab,
      layout: arg.layout, plan: arg.plan, q, quality, project});
    if (!out || q.action !== 'inspect') return out;
    const selected = selectedMetric();
    if (out.detail_open) {
      const detail = readDetail(selected);
      if (!detail) return null;
      out.detail = detail;
    }
    if (out.histogram_open) {
      const store = histogramControl('grdHistogram')?.getStore?.();
      const rows = records(store);
      if (!rows) return null;
      out.histogram = {...makeWindow(rows, q.histogram_offset, q.histogram_max_rows, 'histogram'),
        mode: modeValue('btnHistogramDisplayType'), field: selected.field ?? null};
    }
    return out;
  }
  return null;

  function cleanupOverlay() {
    const search = modeMenu(detailControl('btnHeaderSearch'));
    const menus = [['btnHeaderSearch', search],
      ...['btnPreviewType', 'btnHistogramDisplayType'].map(key => [key, modeMenu(modeButton(key))])];
    if (overlay.menus.some(el => !menus.some(([, menu]) => dom(menu)?.contains(el)))) return null;

    const searching = prepare.qualitySearch?.operation === task.operationId;
    const miss = searching ? searchMessage() : null;
    const dismiss = (kind, point) => point && !arg.includes(kind) ? {kind, point} : null;
    const modal = miss ?? settingsDialog;
    if (modal) {
      const {foreignDialogs, blockingMasks} = overlays({expectedModal: modal, ownedWizard: root});
      if (foreignDialogs.length || blockingMasks.length) return null;
      if (miss) return dismiss('message', hitPoint(rt.inside(miss, 'msgbox;tlb;ok')));
      // Cancel rejects pending changes from earlier settings dialogs too.
      if (hasPendingIndicators()) return null;
      return dismiss('settings', button(component(settingsDialog, 'btnCancel')));
    }
    if (overlay.dialogs.length || overlay.blockingMasks.length && !ownProgress) return null;
    const cancelSearch = dismiss('search', button(component(dom(search), 'btnSearchCancel')));
    if (cancelSearch) return cancelSearch;
    for (const [key, menu] of menus) {
      if (!visible(dom(menu))) continue;
      if (arg.includes(key) || typeof menu.hide !== 'function') return null;
      menu.hide();
      return {kind: key};
    }
    const toast = searching ? searchToast() : null;
    return toast ? dismiss('toast', hitPoint(rt.inside(toast, 'toast;p.h;close'))) : true;
  }

  function settingsStep() {
    if (step === 'settings_closed') return !settingsDialog && !overlay.hasBlockingOverlay;
    if (!settingsDialog || base.FCalculating) return null;
    const own = overlays({expectedModal: settingsDialog, ownedWizard: root});
    if (own.hasBlockingOverlay || own.errorDialogs.length) return null;
    if (step === 'settings_button') return button(component(settingsDialog, arg));
    // The second tab's controls exist before ExtJS renders their DOM.
    const dialog = native(settingsDialog);
    const setting = (key, domKey = key) => one(dialog?.query?.('[itemId=' + key + ']') ?? [], key)
      ?? native(one([...settingsDialog.querySelectorAll('[data-tid]')].filter(el => suffix(el, domKey)), key));
    const checks = Object.fromEntries(quality.indicators.map(id => [id, setting(id, 'cntIndicators;' + id)]));
    const fields = Object.fromEntries(Object.entries(quality.thresholds).map(([key, id]) => [key, setting(id)]));
    const radios = {std: setting('rbDetectSko'), iqr: setting('rbDetectQuartile')};
    const controls = [...Object.values(checks), ...Object.values(fields), ...Object.values(radios)];
    if (controls.some(c => !c?.getValue)) return null;
    const read = () => ({
      indicators: Object.fromEntries(Object.entries(checks).map(([id, cmp]) => [id, cmp.getValue()])),
      outlier_method: Object.keys(radios).find(method => radios[method].getValue() === true),
      ...Object.fromEntries(Object.entries(fields).map(([key, cmp]) => [key, cmp.getValue()])),
    });
    const before = read();
    if (arg?.readOnly || q.action === 'read') return {before, after: before, changed: false};
    const originalValues = hasPendingIndicators() && controls.map(cmp => cmp.getValue());
    for (const [id, value] of Object.entries(q.indicators ?? {})) {
      if (checks[id].getValue() !== value) checks[id].setValue(value);
    }
    if (q.outlier_method && !radios[q.outlier_method].getValue()) radios[q.outlier_method].setValue(true);
    for (const [key, cmp] of Object.entries(fields)) {
      if (q[key] !== undefined && cmp.getValue() !== q[key]) cmp.setValue(q[key]);
    }
    const after = read();
    const invalid = !after.outlier_method || Object.entries(fields).some(([key]) => !validThreshold(key, after[key])
      || q[key] !== undefined && after[key] !== q[key])
      || Object.entries(q.indicators ?? {}).some(([id, value]) => after.indicators[id] !== value)
      || q.outlier_method && after.outlier_method !== q.outlier_method;
    if ((invalid || q.discard_dialog) && originalValues) {
      controls.forEach((cmp, i) => {
        if (!Object.is(cmp.getValue(), originalValues[i])) cmp.setValue(originalValues[i]);
      });
      need(controls.every((cmp, i) => Object.is(cmp.getValue(), originalValues[i])), 'Data Quality settings rollback unconfirmed');
      return {before, after: before, changed: false, restored: true, ...(invalid && refusal('DQ_SETTING_INVALID'))};
    }
    if (invalid) return refusal('DQ_SETTING_INVALID');
    return {before, after, changed: JSON.stringify(before) !== JSON.stringify(after)};
  }

  function selectFields() {
    const rows = records(grid('summary')?.getStore?.());
    const col = findColumn('summary', 'colOverviewSelected');
    if (!rows || !col || base.FCalculating) return null;
    const targets = new Map(arg);
    need(rows.length === targets.size && rows.every(row => targets.has(row.data.Name)), 'Data Quality fields changed');
    const edits = rows.filter(row => row.data.Selected !== targets.get(row.data.Name));
    for (const row of edits) {
      const value = targets.get(row.data.Name);
      const index = grid('summary').getStore().indexOf(row);
      need(index >= 0 && col.fireEvent('beforecheckchange', col, index, value, row) !== false, 'Data Quality field rejected');
      row.set('Selected', value);
      col.fireEvent('checkchange', col, index, value, row);
      need(row.data.Selected === value, 'Data Quality field selection unconfirmed');
    }
    if (edits.length && base.FReadyFlag) base.SetReadyFlag(false);
    return {changed: edits.length > 0};
  }

  function changeLayout(targetTab) {
    const target = grid(targetTab);
    if (tab !== targetTab || !gridOnscreen(target)) return null;
    const store = target.getStore();
    const sorters = store.getSorters();
    const visibleColumn = col => !(col.isHidden?.() ?? col.hidden);
    const changes = [['hide', false], ['show', true]].flatMap(([key, show]) =>
      (q.columns?.[key] ?? []).map(key => ({key, col: findColumn(tab, key), show})));
    const sortCol = q.sort?.column ? findColumn(tab, q.sort.column) : null;
    need(changes.every(({col}) => col) && (!q.sort?.column || sortCol), 'Data Quality columns changed');
    if (q.sort?.clear) {
      sorters.removeAll();
      store.sort('Index', 'ASC');
      sorters.removeAll();
      for (const col of columns(tab)) col.setSortState?.(null, true, true);
    } else if (sortCol) {
      const direction = q.sort.direction.toUpperCase();
      if (typeof sortCol.sort === 'function') sortCol.sort(direction);
      else store.sort(sortCol.dataIndex, direction);
    }
    for (const {col, show} of changes) if (visibleColumn(col) !== show) col.setHidden(!show);
    const current = sorters.getAt(0);
    const sorterKey = current?.getProperty?.() ?? current?.getId?.() ?? null;
    const sorted = current
      ? {column: q.sort?.column ?? sorterKey, direction: current.getDirection().toLowerCase()} : null;
    need(!q.sort || (q.sort.clear ? !current : (sorterKey === sortCol.dataIndex || sorterKey === id(sortCol))
      && sorted?.direction === q.sort.direction), 'Data Quality sort unconfirmed');
    need(changes.every(({col, show}) => visibleColumn(col) === show), 'Data Quality column visibility unconfirmed');
    const actualColumns = columns(tab).map(col => ({id: id(col), visible: visibleColumn(col)}));
    for (const {key, col, show} of changes) {
      if (!actualColumns.some(column => column.id === key)) actualColumns.push({id: key, visible: show});
    }
    return {sort: sorted, columns: actualColumns};
  }

  function metricEmpty(data, metric) {
    const bit = quality.indicators.indexOf(metric);
    const countMetric = /Count$/.test(metric) || metric === 'qvitSpaceEnding';
    return !(data.Calculated & (1 << bit)) || Boolean(data.NotAvailable & (1 << bit))
      || countMetric && data.StatisticValues?.[bit] === 0;
  }

  function metricStep() {
    const targetGrid = grid(tab);
    if (tab !== arg.tab || !gridOnscreen(targetGrid)) return null;
    const scope = dom(targetGrid);
    const metric = arg.metric;
    const row = targetGrid.getStore().getData().items.find(row => row.data.Name === q.field);
    if (!row || row.data.Index !== arg.index) return null;
    const columnId = metricColumnId(tab, metric);
    const metricColumn = findColumn(tab, metric) ?? findColumn(tab, columnId);
    const belowTop = el => el?.getBoundingClientRect().bottom > 0;
    const metricCell = element(scope, metric + '_' + arg.index, belowTop)
      ?? element(scope, columnId + '_' + arg.index, belowTop);
    const histogramOnly = !arg.detailOpen && !q.detail_mode && !q.detail_search && !q.detail_page;
    const fieldOnly = arg.histogramOpen && !metricCell && !visibleColumn(metricColumn)
      && (!q.metric || q.metric === 'qvitHistogram' && histogramOnly);
    const available = fieldOnly ? columns(tab).filter(visibleColumn) : [];
    const column = fieldOnly
      ? available.find(col => !col.locked) ?? available.find(col => col.dataIndex === 'DisplayName') ?? available[0]
      : metricColumn;
    const view = column?.getView?.() ?? targetGrid.getView?.();
    const candidate = metricCell ?? (column && (
      element(scope, id(column) + '_' + arg.index, belowTop)
      ?? element(scope, column.dataIndex + '_' + arg.index, belowTop)
      ?? view?.getCell?.(row, column, true)));
    const rawDom = candidate?.dom ?? candidate;
    const cell = belowTop(rawDom) ? rawDom : null;
    if (!cell && arg.zero && !panelOpen('pnlHistogram') && !arg.histogramOpen) {
      if (step === 'metric') return {empty: true};
      prepare.qualitySelection = {base, operation: task.operationId, field: q.field, metric, zero: true};
      return true;
    }
    if (step === 'metric') {
      const point = hitPoint(cell);
      if (point) return point;
      if (cell?.scrollIntoView) cell.scrollIntoView({block: 'nearest', inline: 'nearest'});
      else targetGrid.ensureVisible?.(row, {column});
      return null;
    }
    const position = view?.getNavigationModel?.()?.getPosition?.();
    const target = cell?.closest?.('td') ?? cell;
    const focused = target && (target.contains(document.activeElement)
      || target.matches('.x-grid-item-focused,.x-grid-cell-focused'));
    const matches = fieldOnly
      ? position?.record === row || targetGrid.getSelectionModel?.()?.getSelection?.()?.includes(row)
      : position?.record === row
        && (position.column?.dataIndex === metric || id(position.column)?.endsWith(metric.slice(4)));
    if (!focused && !matches) return null;
    const detailStaysOpen = fieldOnly && (arg.detailOpen === true || arg.detailOpen !== false && panelOpen('pnlPreview'));
    const clickedMetric = detailStaysOpen
      ? quality.indicators.find(ind => column?.dataIndex === ind || id(column)?.endsWith(ind.slice(4))) ?? null
      : null;
    prepare.qualitySelection = {base, operation: task.operationId, field: q.field,
      metric: fieldOnly ? clickedMetric : metric,
      zero: fieldOnly ? !detailStaysOpen || Boolean(clickedMetric && metricEmpty(row.data, clickedMetric)) : arg.zero};
    return true;
  }

  function makeWindow(rows, offset, limit, kind, cols, total = rows.length) {
    const window = rows.slice(offset, offset + limit).map(row => project(kind, row.data, cols));
    return {rows: window, row_offset: offset, row_count: total, rows_truncated: window.length < total};
  }

  function embedded(property, store = detailControl('grdData')?.getStore?.()) {
    const scope = detailRoot();
    const root = scope && one([...scope.querySelectorAll('[data-tid]')]
      .filter(el => /;EmbeddedBrowseView(?:-\d+)?$/.test(tid(el))));
    const cmp = native(root), preview = base.FPreviewController;
    const managers = preview?.FViewManagers ?? {};
    const active = managers[preview?.FDetailingType];
    const views = manager => [manager?.FController, manager?.FBrowseView, manager?.FView, manager?.FActiveView, manager];
    return [
      ...views(active), detailControl('grdData')?.ownerCt?.Controller,
      preview?.FBrowseView, preview?.FActiveView, preview?.FView, cmp, cmp?.Controller, cmp?.ownerCt,
      cmp?.getController?.(), cmp?.controller, cmp?.ownerCt?.controller,
      ...Object.values(managers).filter(manager => manager !== active).flatMap(views), store?.getProxy?.(),
    ].find(candidate => candidate?.[property]);
  }

  function selectedMetric() {
    const proof = prepare.qualitySelection;
    return proof?.base === base && proof.operation === task.operationId ? proof : {};
  }

  function detailState(selected) {
    const target = native(detailGrid()) ?? detailControl('grdData');
    const gridStore = target?.getStore?.();
    const source = embedded('FBrowseViewDataProxyController', gridStore);
    const store = gridStore ?? source?.FBrowseViewDataSourceController?.FDataStore;
    if (store?.isLoading?.() || store?.updating > 0 || store?.hasPendingLoad?.()) return null;
    const mode = modeValue('btnPreviewType');
    if (!mode) return null;
    let rows = selected.zero ? [] : store?.getData?.()?.items;
    let paging;
    if (mode === 'table' || store?.isBufferedStore && !selected.zero) {
      const proxy = source?.FBrowseViewDataProxyController ?? store?.getProxy?.();
      if (selected.zero) {
        paging = {page: 1, page_count: 1, page_size: proxy?.FPageSize ?? 0, row_offset: 0, row_count: 0};
      } else {
        if (!proxy || proxy.FRequiredPrepareViewData || proxy.FViewDataInvalid) return null;
        const {FTotalRowCount: row_count, FPageSize: page_size, FPageIndex: index} = proxy;
        if (![row_count, page_size, index].every(n => Number.isSafeInteger(n) && n >= 0) || !page_size) return null;
        const page_count = Math.max(1, Math.ceil(row_count / page_size));
        const row_offset = index * page_size;
        if (index >= page_count) return null;
        const pageLength = Math.min(page_size, row_count - row_offset);
        if (store?.isBufferedStore) {
          const storeCount = store.getTotalCount?.() ?? store.totalCount;
          if (pageLength && storeCount !== pageLength && storeCount !== row_count) return null;
          // Studio fills a page-local cache. A store spanning the result set uses absolute offsets.
          const start = storeCount === pageLength ? 0 : row_offset;
          rows = Array.from({length: Math.min(pageLength, q.detail_max_rows)}, (_, i) => store.getAt(start + i));
          if (rows.some(record => !record?.data)) return null;
        } else if (rows?.length !== pageLength) {
          return null;
        }
        if (mode === 'table') paging = {page: index + 1, page_count, page_size, row_offset, row_count};
      }
    }
    if (!Array.isArray(rows)) return null;
    return {target, store, rows, mode, paging};
  }

  function readDetail(selected) {
    const state = detailState(selected);
    if (!state) return null;
    const {target, store, rows, mode, paging} = state;
    if (paging && paging.page !== arg.detailPage) return null;
    const before = prepare.qualityPageLoad;
    if (before?.operation === task.operationId && store === before.store
      && rows.length && rows[0] === before.first && !(store.loadCount > before.count)) return null;
    const cols = (target?.getColumnManager?.().getColumns() ?? target?.headerCt?.getGridColumns?.() ?? [])
      .filter(col => typeof col.dataIndex === 'string' && col.dataIndex && !col.hidden).map(col => col.dataIndex);
    const limited = [...new Set(cols)].slice(0, q.detail_max_columns);
    const total = paging?.row_count ?? (selected.zero ? 0 : Math.max(store?.getTotalCount?.() ?? 0, rows.length));
    const window = makeWindow(rows, 0, q.detail_max_rows, 'detail', limited, total);
    return {
      ...window, ...paging,
      rows_truncated: (paging?.row_offset ?? 0) > 0 || window.rows_truncated,
      mode, field: selected.field ?? null, metric: selected.metric ?? null,
      columns: limited, columns_truncated: new Set(cols).size > limited.length,
      show_row_number: pressed(detailControl('btnShowRowNo')), show_record_number: pressed(detailControl('btnShowRecNo')),
      // A requested search already reached a confirmed hit or miss before the snapshot.
      search: q.detail_search ?? null,
    };
  }

  function menuStep() {
    const cmp = step === 'menu_mode' ? modeButton(arg[0]) : detailControl('btnHeaderSearch');
    const menu = dom(modeMenu(cmp));
    if (overlay.menus.some(el => el !== menu && !menu?.contains(el))) return null;
    if (step === 'search_state') {
      const miss = searchMessage();
      if (miss && !overlays({expectedModal: miss}).foreignDialogs.length) {
        const dismiss = hitPoint(rt.inside(miss, 'msgbox;tlb;ok'));
        if (dismiss) return {dismiss};
      }
    }
    if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
    if (step === 'menu_mode') return button(component(menu, modeItem(arg[0], arg[1])));
    if (step === 'search_submit') return button(component(menu, 'btnFind'));
    if (step === 'search_cancel') {
      if (!visible(menu)) return {};
      const point = button(component(menu, 'btnSearchCancel'));
      return point ? {point} : null;
    }
    if (step === 'search_closed') return !visible(menu) && !searchToast();
    const engine = embedded('FBrowseViewSearch')?.FBrowseViewSearch;
    const toast = searchToast();
    if (toast) {
      const dismiss = hitPoint(rt.inside(toast, 'toast;p.h;close'));
      return dismiss ? {dismiss} : null;
    }
    return engine?.FSearchParamsCached?.SearchText === q.detail_search ? {} : null;
  }
}
