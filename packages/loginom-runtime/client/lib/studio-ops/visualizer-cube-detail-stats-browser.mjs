export async function cubeDetailStatsSurface({ base, root, clear, isPauseMask, rt, task, step, arg }, resolveCell, normalize, readCount, reveal, selectionAddress) {
  const { all, one, exact, inside, native, visible, hitPoint, text, classifyOverlays, readCompleteStoreRows } = rt;
  const q = task.parameters;
  const grid = base.FPivotGrid;
  const det = base.FDetailingController;
  const cellAt = ({ row_index, col_index }) =>
    grid.FCellEls?.[row_index - (grid.FromRow ?? 0)]?.[col_index - (grid.FromCol ?? 0)];
  const manager = det?.FViewManagers?.[2];
  const st = manager?.FController;
  const tag = el => el?.getAttribute('data-tid');
  const dom = cmp => cmp?.el?.dom;
  const cubeTag = tag(root);
  const statTag = cubeTag + ';EmbeddedStatView';
  const tagged = (el, end) => all('[data-tid]', el).filter(child => tag(child)?.endsWith(end));
  const suffix = (el, end) => el && one(tagged(el, ';' + end), end);
  const toolbar = inside(root, statTag + ';tlbTopToolBar');
  const tool = id => inside(toolbar, statTag + ';' + id) ?? inside(toolbar, statTag + ';tlbTopToolBar;' + id);
  const point = el => hitPoint(el) ?? { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' };
  const disabled = el => {
    const cmp = native(el);
    return cmp?.disabled || cmp?.isDisabled?.() || el?.disabled
      || el?.closest('.x-btn-disabled,[aria-disabled="true"]');
  };
  const dialog = one(exact(cubeTag + ';ModalWindow_RecordsSelector'));
  const panel = inside(root, statTag + ';pnlSideHistogram');
  const toggle = { stats_in_rows: 'btnStatisticsInRows', extract_unique: 'btnExtractUniqueValues',
    order_statistics: 'btnCalculateOrderStatistics' };

  if (step === 'detail_mode_item') {
    const item = one(tagged(document, ';dtStatistics').filter(el => tag(el).startsWith(cubeTag + ';')));
    if (!item) return null;
    const overlay = classifyOverlays();
    if (overlay.dialogs.length || overlay.blockingMasks.some(mask => !isPauseMask?.(mask))
      || overlay.menus.some(menu => !menu.contains(item))) return null;
    return point(item);
  }
  if (step.startsWith('detail_tune_') && step !== 'detail_tune_open') {
    if (step === 'detail_tune_closed') return !dialog && clear();
    if (!dialog) return step === 'detail_tune_cancel' && clear() ? true : null;
    const statRoot = dom(st?.FView);
    const maskSelector = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
    const ownedWizard = statRoot?.matches?.(maskSelector)
      ? statRoot
      : root.closest?.(maskSelector) ?? statRoot ?? root;
    const overlay = classifyOverlays({ expectedModal: dialog, ownedWizard });
    if (overlay.foreignDialogs.length || overlay.menus.length || overlay.errorDialogs.length
      || overlay.blockingMasks.some(mask => !isPauseMask?.(mask))) return null;
    if (step === 'detail_tune_apply') {
      const apply = suffix(dialog, 'btnApply');
      return point(disabled(apply) ? null : apply);
    }
    if (step === 'detail_tune_cancel') return point(suffix(dialog, 'btnCancel'));
    return tuneRecords();
  }
  if (!clear() || base.FStatus !== 4 || !det || !grid) return null;
  const detailingControl = suffix(root, 'btnDetailing');
  const detailingButton = native(detailingControl);
  const detailingPressed = detailingButton?.pressed === true;
  const detailingOpen = detailingPressed ? Boolean(suffix(root, 'pnlDetailing'))
    : !detailingButton?.enableToggle && det.FDetailing === true;
  const totals = {
    rows: base.FPivotDataSource?.RowHeaderStore?.ItemsCount,
    cols: base.FPivotDataSource?.ColHeaderStore?.ItemsCount,
  };
  const resolveTarget = () => resolveCell(grid, q, normalize, totals);
  const revealTarget = () => reveal(grid, root, q.cell, totals, null, clear, task.deadline - 8000);
  switch (step) {
    case 'detail_target': {
      if (!q.cell && !q.cell_path) return { cell: null };
      if (q.cell && !cellAt(q.cell) && !await revealTarget()) {
        return clear() ? { refusal: 'CUBE_CELL_NOT_FOUND' } : null;
      }
      if (!clear()) return null;
      const target = resolveTarget();
      return target.refusal ? target : { cell: target };
    }
    case 'detail_enable': return detailingOpen || (detailingPressed ? null : point(detailingControl));
    case 'detail_mode': return detailingOpen ? det.FDetailingType === 2 || point(suffix(root, 'btnDetailingType')) : null;
    case 'detail_cell': {
      if (q.cell && !cellAt(q.cell) && !await revealTarget()) {
        return clear() ? { refusal: 'CUBE_CELL_NOT_FOUND' } : null;
      }
      if (!clear()) return null;
      const current = resolveTarget();
      if (current.refusal) return current;
      if (current.row_index !== arg.row_index || current.col_index !== arg.col_index) return null;
      const element = cellAt(arg);
      if (!root.contains(element)) return null;
      if (!hitPoint(element)) element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return point(element);
    }
    case 'detail_height': {
      const detail = native(suffix(root, 'pnlDetailing'));
      if (typeof detail?.setHeight !== 'function') return { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' };
      if (Math.round(dom(detail).getBoundingClientRect().height) === arg) return true;
      detail.setHeight(arg);
      return { changed: true };
    }
  }

  if (!detailingOpen || det.FDetailingType !== 2 || det.FCoordsDirty || det.FShowDirty || det.FDetailingTypeDirty
    || !manager || manager.FDisposed || manager.FState !== manager.FAppliedState || manager.FAppliedState?.Status !== 4
    || (Number.isSafeInteger(det.FVersion) && manager.FAppliedState.Version !== det.FVersion)
    || st?.FStatus !== 4 || !root.contains(dom(st.FView)) || !toolbar) return null;
  const activeGrid = id => {
    const element = suffix(dom(st.FView), id);
    // ExtJS can move a grid offscreen while it still passes the visibility check.
    return element?.closest('.x-hidden-offsets,.x-hide-display,.x-hide-visibility') ? null : element;
  };
  const inColumns = activeGrid('grdStatisticsInColumns');
  const inRows = activeGrid('grdStatisticsInRows');
  const statsInRows = Boolean(inRows);
  if (Boolean(inColumns) === statsInRows) return null;

  if (step === 'detail_toggle') {
    const element = tool(toggle[arg.name]);
    if (arg.name === 'stats_in_rows') return arg.value === statsInRows || point(element);
    const button = native(element);
    if (button?.enableToggle && button.pressed === arg.value) return true;
    if (button && !disabled(element) && (button.enableToggle || arg.value)) return point(element);
    return { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' };
  }
  if (step === 'detail_tune_open') return point(tool(arg === 'fields' ? 'btnShowTuneColumns' : 'btnShowTuneStatistics'));
  if (step === 'detail_histogram_field') {
    if (!inColumns) return null;
    const columnGrid = native(inColumns);
    const store = columnGrid?.getStore?.();
    const record = rows(store)?.find(record => record.data?.Name === arg);
    if (!record) return { refusal: 'CUBE_FIELD_UNAVAILABLE' };
    const el = suffix(inColumns, 'colDisplayName_' + arg);
    if (!hitPoint(el)) {
      columnGrid.ensureVisible?.(record);
      return null;
    }
    return hitPoint(el);
  }
  if (step === 'detail_histogram_open') {
    const selected = native(inColumns)?.getSelectionModel?.().getSelection?.();
    if (selected?.length !== 1 || selected[0].data?.Name !== arg) return null;
    return panel ? true : point(tool('btnShowHistogram'));
  }
  if (step === 'detail_histogram_closed') return !panel;
  if (step === 'detail_histogram_close') return !panel || point(tool('btnShowHistogram'));
  if (step.startsWith('detail_histogram_')) {
    if (!panel) return step === 'detail_histogram_cancel' ? true : null;
    return histogramStep();
  }
  if (step === 'detail_snapshot') {
    if (arg) {
      const current = resolveTarget();
      const element = cellAt(arg);
      if (current.row_index !== arg.row_index || current.col_index !== arg.col_index
        || !element || !root.contains(element)) return null;
      const coords = det.FCoords, selection = grid.FSelection ?? coords;
      if (selection) {
        const address = selectionAddress(grid, selection);
        if (address?.col_index !== arg.col_index || address?.row_index !== arg.row_index
          || coords && (coords.x !== selection.x || coords.y !== selection.y)
          || (grid.FSelectedEl != null && grid.FSelectedEl !== element)) return null;
      } else {
        const selected = grid.FCurrentSelectedCell;
        const elOk = grid.FSelectedEl === element
          || element.classList?.contains?.('bg-viewers-cube-pivot-cell-item-selected')
          || selected === element || (selected?.[0] === arg.row_index && selected?.[1] === arg.col_index)
          || element.getAttribute?.('aria-selected') === 'true';
        if (!elOk) return null;
      }
    }
    return snapshot();
  }

  function rows(store, emptySearch = false) {
    const complete = readCompleteStoreRows(store, { maxItems: Number.MAX_SAFE_INTEGER });
    if (complete.complete) return complete.items;
    // The local Ext stores may be populated via setData rather than load.
    if (!store || store.isLoading?.() || store.isBufferedStore
      || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
    const source = store.getData?.()?.getSource?.()?.items;
    const records = source ?? store.getRange?.();
    if (!Array.isArray(records) || store.getTotalCount?.() > records.length) return null;
    if (source) return records;
    return records.length === store.getCount?.() && (!store.isFiltered?.() || emptySearch) ? records : null;
  }

  function scalar(value) {
    if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)) ? value : null;
    if (typeof value === 'boolean' || typeof value === 'string') return value;
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date && Number.isFinite(value.valueOf())) return value.toISOString();
    return null;
  }

  function snapshot() {
    const row_count = readCount(text(tool('lblRowCount')), st.FRowCount);
    const records = rows(st.FStatisticsStore) ?? (row_count === 0 ? [] : null);
    const config = st.FConfigController;
    const configRows = store => Array.isArray(store) ? store : rows(store)?.map(record => record.data);
    const indicators = configRows(config?.FStatIndicatorsConfig);
    const fields = config?.FStatViewColumns ?? config?.FColumnInfosConfig;
    const fieldConfig = fields == null ? [] : configRows(fields);
    if (row_count == null || !records || !indicators || !fieldConfig) return null;
    const statistics = indicators.filter(item => item.Visible === true).map(item => item.Index);
    const isShown = name => fieldConfig.find(item => item.Name === name)?.Visible !== false;
    const warnings = [];
    const metrics = ['HistogramArray', 'BoxPlot', 'Min', 'Max', 'Mean', 'StdDev', 'Disp', 'LowerQuartile', 'Median',
      'UpperQuartile', 'IQR', 'MedianAbsDev', 'Sum', 'Range', 'NullCount', 'NotNullCount', 'UniqueCount'];
    const calculated = (data, id) => !Array.isArray(data.Statuses) || data.Statuses[id] === 0;
    const field_stats = records.filter(record => record.data?.Name && isShown(record.data.Name)).map(({ data }) => {
      const variant = data.DataType === 6 || data.DataType === 'Variant';
      if (variant || data.HasConvertError) warnings.push((variant ? 'variant: ' : 'conversion: ')
        + data.Name + (data.ConvertErrorMsg ? ' — ' + data.ConvertErrorMsg : ''));
      const values = {};
      if (row_count && !variant && !data.HasConvertError) {
        for (const id of statistics) {
          const key = metrics[id];
          if (id === 0) values.histogram_available = calculated(data, id) && data.HasHistogram === true;
          if (id === 1) values.box_plot_available = calculated(data, id) && data.HasOrderStatistics === true;
          if (id > 1 && key && calculated(data, id) && (id >= 14 || (id >= 7 && id <= 11
            ? data.HasOrderStatistics === true : data.HasSimpleStatistics === true))) values[key] = scalar(data[key]);
        }
      }
      return { name: data.Name, data_type: scalar(data.DataType), data_kind: scalar(data.DataKind), values };
    });
    const checked = (name, flag) => {
      const button = native(tool(toggle[name]));
      if (button?.enableToggle && typeof button.pressed === 'boolean') return button.pressed;
      return records.some(record => flag(record.data));
    };
    const export_available = Boolean(suffix(toolbar, 'btnExport'));
    if (!row_count && export_available) return null;
    return {
      cell: arg ?? null, row_count, export_available, statistics_status: row_count ? 'computed' : 'not_computed',
      stats_in_rows: statsInRows, fields: field_stats.map(field => field.name), statistics,
      extract_unique: checked('extract_unique', data => data && (Array.isArray(data.Statuses) ? calculated(data, 16)
        : data.UniqueCount != null && data.UniqueCount >= 0)),
      order_statistics: checked('order_statistics', data => data?.HasOrderStatistics === true
        && [7, 8, 9, 10, 11].some(id => calculated(data, id))),
      splitter_height: Math.round(suffix(root, 'pnlDetailing')?.getBoundingClientRect().height || 0) || null,
      field_stats, field_stats_truncated: false, warnings,
    };
  }

  function tuneRecords() {
    const recordGrid = native(suffix(dialog, 'grdRecords'));
    const search = native(suffix(dialog, 'txtFilterField'));
    const records = rows(recordGrid?.getStore?.(), !search?.getValue?.());
    const column = recordGrid?.getColumnManager?.().getColumns().find(c => tag(dom(c))?.endsWith(';colSelectFlag'));
    const property = column?.getDataIndex?.() ?? column?.dataIndex;
    if (!records || !property) return null;
    const keys = records.map(record => String(record.getId()));
    if (step === 'detail_tune_confirm') {
      const record = records[keys.indexOf(arg.key)];
      return record != null && Boolean(record.get(property)) === arg.value;
    }
    const wanted = new Set(arg.values.map(String));
    if (new Set(keys).size !== records.length || [...wanted].some(key => !keys.includes(key))) {
      return { refusal: 'CUBE_FIELD_UNAVAILABLE' };
    }
    const findChange = value => records.findIndex((record, i) =>
      wanted.has(keys[i]) === value && Boolean(record.get(property)) !== value);
    let index = findChange(true);
    if (index < 0) index = findChange(false);
    if (index < 0) return true;
    const key = keys[index];
    const cell = one(tagged(dialog, ';colSelectFlag_' + key));
    const checkbox = cell?.querySelector?.('.x-grid-checkcolumn,[role="checkbox"],input[type="checkbox"]');
    const target = hitPoint(checkbox ?? cell);
    if (target) return { ...target, change: { key, value: wanted.has(key) } };
    recordGrid.ensureVisible?.(records[index]);
    return null;
  }

  function histogramStep() {
    const controller = st.FHistogramGridController;
    const histogramGrid = native(suffix(panel, 'grdHistogram'));
    const store = histogramGrid?.getStore?.();
    if (!controller || !store) return null;
    const fail = { refusal: 'CUBE_HISTOGRAM_UNAVAILABLE' };
    const cmp = tid => native(suffix(panel, tid));
    const apply = suffix(panel, 'btnModifyOk');
    const editable = button => visible(button) && !disabled(button);
    if (step === 'detail_histogram_apply' || step === 'detail_histogram_cancel') {
      const applying = step === 'detail_histogram_apply';
      const button = applying ? apply : suffix(panel, 'btnModifyCancel');
      if (applying && !arg) return editable(button) ? fail : true;
      if (!editable(button)) return applying ? fail : true;
      const initialPoint = hitPoint(button);
      if (initialPoint) return initialPoint;
      button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      const scrolledPoint = hitPoint(button);
      if (scrolledPoint) return scrolledPoint;

      const bottom = button.getBoundingClientRect().bottom;
      const overflow = Math.ceil(Math.max(bottom - panel.getBoundingClientRect().bottom, bottom - innerHeight));
      const detail = suffix(root, 'pnlDetailing');
      if (overflow > 0 && typeof native(detail)?.setHeight === 'function') {
        const height = Math.round(detail.getBoundingClientRect().height);
        const expanded = Math.min(Math.floor(innerHeight * 0.75), height + overflow + 48);
        if (expanded > height) return { expand_height: expanded };
      }
      return applying ? { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' } : null;
    }
    const widget = {
      min: cmp('chkBottomBound'), max: cmp('chkUpperBound'),
      bins: cmp('fldIntervalCount'), include_null: cmp('chkIncludeNullValue'),
    };
    const boundEditor = raw => typeof raw?.setValue === 'function' ? raw : raw?.CurrentEditor ?? raw?.FCurrentEditor ?? null;
    const editor = {
      min: () => boundEditor(controller.GetBottomBoundEditor?.()),
      max: () => boundEditor(controller.GetUpperBoundEditor?.()),
    };
    const numeric = value => value == null || value === '' ? NaN : Number(value);
    const read = () => ({
      min: widget.min?.getValue() ? numeric(editor.min()?.getValue?.()) : null,
      max: widget.max?.getValue() ? numeric(editor.max()?.getValue?.()) : null,
      bins: widget.bins ? numeric(widget.bins.getValue()) : null,
      include_null: widget.include_null ? Boolean(widget.include_null.getValue()) : null,
    });
    const params = ['min', 'max', 'bins', 'include_null'].filter(key => q[key] !== undefined);
    const columns = histogramGrid.getColumnManager?.().getColumns() ?? [];
    const column = id => columns.find(c => tag(dom(c))?.endsWith(';' + id) || c.getItemId?.() === id);
    const index = column('colHistogramIndex'), mark = column('colHistogramMark');
    const frequency = column('colHistogramCount'), percentage = column('colHistogramPercentage');
    const dataKey = c => c?.getDataIndex?.() ?? c?.dataIndex;
    const sortProperty = c => c?.getSortParam?.() ?? dataKey(c);
    const sorter = () => store.getSorters?.().getRange?.().find(s =>
      [sortProperty(mark), sortProperty(frequency)].includes(s.getProperty?.()));
    const [sortKey, direction] = (q.sort ?? '').split('_');
    const sortColumn = sortKey === 'value' ? mark : frequency;
    const confirmsSort = () => sorter()?.getProperty?.() === sortProperty(sortColumn)
      && sorter()?.getDirection?.() === direction?.toUpperCase();
    if (step === 'detail_histogram_edit') {
      if (params.some(key => !widget[key] || widget[key].disabled || typeof widget[key].setValue !== 'function'
        || key in editor && q[key] !== null && widget[key].getValue()
          && typeof editor[key]()?.setValue !== 'function')) return fail;
      if (q.sort && (!dataKey(sortColumn) || typeof sortColumn.sort !== 'function')) return fail;
      if (q.display && [frequency, percentage].some(c => typeof c?.setHidden !== 'function')) return fail;
      const before = read();
      const edits = params.filter(key => before[key] !== q[key]);
      for (const key of edits) {
        if (key in editor) {
          const enabled = q[key] !== null;
          if (widget[key].getValue() !== enabled) widget[key].setValue(enabled);
          if (enabled) {
            const field = editor[key]();
            if (typeof field?.setValue !== 'function') return fail;
            if (numeric(field.getValue?.()) !== q[key]) {
              if (field.disabled) return fail;
              field.setValue(q[key]);
            }
          }
        } else if (read()[key] !== q[key]) widget[key].setValue(q[key]);
      }
      const after = read();
      if (params.some(key => after[key] !== q[key] || widget[key].isValid?.() === false
        || key in editor && q[key] !== null && editor[key]()?.isValid?.() === false)) return fail;
      return { edited: edits.length > 0 };
    }
    if (editable(apply) || store.isLoading?.()) return null;
    const confirmed = read();
    if (params.some(key => confirmed[key] !== q[key])
      || [confirmed.min, confirmed.max, confirmed.bins].some(Number.isNaN)) return fail;
    if (step === 'detail_histogram_layout') {
      const sortChanged = Boolean(q.sort && !confirmsSort());
      if (sortChanged) sortColumn.sort(direction.toUpperCase());
      const setVisibility = (column, indicator) => {
        const hidden = !q.display.includes(indicator);
        if (column.isHidden?.() === hidden) return false;
        column.setHidden(hidden);
        return true;
      };
      const frequencyChanged = q.display && setVisibility(frequency, 'frequency');
      const percentageChanged = q.display && setVisibility(percentage, 'percentage');
      return { changed: sortChanged || Boolean(frequencyChanged || percentageChanged) };
    }
    if (q.sort && !confirmsSort()) return fail;
    const display = [!frequency?.isHidden?.() && 'frequency', !percentage?.isHidden?.() && 'percentage',
      q.display?.includes('cumulative') && 'cumulative'].filter(Boolean);
    const records = store.isBufferedStore ? [] : rows(store);
    if (store.isBufferedStore) {
      const count = store.getCount();
      if (!Number.isSafeInteger(count) || count < 0 || store.getTotalCount?.() > count) return null;
      for (let i = 0; i < count; i++) {
        const record = store.getAt(i);
        if (!record) return null;
        records.push(record);
      }
    }
    if (!records || ![index, mark, frequency, percentage].every(dataKey)) return null;
    const intervals = records.map(record => ({
      index: numeric(record.get(dataKey(index))), mark: scalar(record.get(dataKey(mark))),
      frequency: numeric(record.get(dataKey(frequency))),
      ...(display.includes('percentage') ? { percentage: scalar(record.get(dataKey(percentage))) } : {}),
    }));
    if (intervals.some((bin, rowIndex) => !Number.isSafeInteger(bin.index) || bin.index < -1
      || (bin.index === -1 && records[rowIndex].get('IsNull') !== true)
      || !Number.isSafeInteger(bin.frequency) || bin.frequency < 0)) return fail;
    if (display.includes('cumulative')) {
      let total = 0;
      for (const bin of [...intervals].sort((a, b) => a.index - b.index)) {
        total += bin.frequency;
        bin.cumulative = total;
      }
    }
    const activeSort = sorter();
    const by = activeSort?.getProperty?.() === sortProperty(mark) ? 'value' : 'frequency';
    const order = activeSort?.getDirection?.().toLowerCase();
    return { field: q.field, ...confirmed, sort: by && order ? by + '_' + order : null, display,
      intervals, intervals_total: intervals.length, intervals_truncated: false };
  }
}
