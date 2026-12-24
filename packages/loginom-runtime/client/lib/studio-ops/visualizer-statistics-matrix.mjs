export const STAT_INDICATORS = [
  'Histogram', 'BoxPlot', 'Min', 'Max', 'Mean', 'StdDev', 'Disp', 'LowerQuartile', 'Median',
  'UpperQuartile', 'IQR', 'MedianAbsDev', 'Sum', 'Range', 'NullCount', 'NotNullCount', 'UniqueCount',
];

export function statisticsMatrix(ctx, indicators) {
  const {rt, base, q, component} = ctx;
  const axis = component('btnStatisticsInRows')?.pressed;
  const grid = component(axis ? 'grdStatisticsInRows' : 'grdStatisticsInColumns');
  const source = rt.readCompleteStoreRows(base.FStatisticsStore, {maxItems: Number.MAX_SAFE_INTEGER});
  if (typeof axis !== 'boolean' || !grid || !source.complete || base.FStatisticsStore.isFiltered?.() === true) return null;
  const columns = grid.getColumnManager?.()?.getColumns?.();
  if (!Array.isArray(columns)) return null;
  const keyOf = data => data?.Name ?? data?.fpName;
  const names = source.items.map(record => keyOf(record.data));
  const fieldKeys = new Set(names);
  if (names.some(name => typeof name !== 'string' || name === '') || fieldKeys.size !== names.length) return null;

  const matrixStore = grid.getStore?.();
  let axisRows = matrixStore === base.FStatisticsStore ? source
    : rt.readCompleteStoreRows(matrixStore, {maxItems: Number.MAX_SAFE_INTEGER});
  if (axis) {
    // Studio hides the chart ordinals and disabled indicators in the row grid.
    if (axisRows.reason !== 'store_filtered') return null;
    const collection = matrixStore.getData?.();
    const allRows = collection?.getSource?.()?.items;
    if (!Array.isArray(allRows) || allRows.length !== indicators.length) return null;
    const ordinals = new Set();
    const expected = new Set();
    for (const row of allRows) {
      const {IndicatorType: ordinal, Hidden, StatisticsStore} = row.data ?? {};
      if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= indicators.length || ordinals.has(ordinal)
        || typeof Hidden !== 'boolean' || StatisticsStore !== base.FStatisticsStore) return null;
      ordinals.add(ordinal);
      if (ordinal >= 2 && !Hidden) expected.add(row);
    }
    const items = collection.items;
    if (items.length !== expected.size || !items.every(row => expected.delete(row))) return null;
    axisRows = {complete: true, items};
  } else if (matrixStore !== base.FStatisticsStore && axisRows.reason === 'store_filtered') {
    // The column grid filters hidden fields out of its own collection, including when all are hidden.
    const collection = matrixStore.getData?.();
    const allRows = collection?.getSource?.()?.items;
    if (!Array.isArray(allRows) || allRows.length !== names.length) return null;
    const sourceByName = new Map(source.items.map((row, index) => [names[index], row]));
    const seen = new Set();
    const expected = new Set();
    for (const row of allRows) {
      const {Hidden, Statistics} = row?.data ?? {};
      const fieldKey = keyOf(row?.data) ?? keyOf(Statistics?.data);
      if (!fieldKeys.has(fieldKey) || seen.has(fieldKey) || typeof Hidden !== 'boolean') return null;
      const field = sourceByName.get(fieldKey);
      if (Statistics !== undefined && Statistics !== field && Statistics?.data !== field.data) return null;
      seen.add(fieldKey);
      if (!Hidden) expected.add(row);
    }
    const items = collection.items;
    if (!Array.isArray(items) || items.length !== expected.size || !items.every(row => expected.delete(row))) return null;
    axisRows = {complete: true, items};
  } else if (!axisRows.complete) return null;

  const fieldForColumn = index => index !== '$StatIndicators' && fieldKeys.has(index) ? index : null;
  const views = columns.filter(column => column.hidden !== true);
  const displayedRows = axisRows.items.filter(record => record.data?.Hidden !== true);
  const fieldNames = axis ? views.map(column => fieldForColumn(column.dataIndex)).filter(Boolean)
    : displayedRows.map(record => keyOf(record.data) ?? keyOf(record.data?.Statistics?.data));
  if (fieldNames.some(name => !names.includes(name))) return null;
  const indicatorFor = column => {
    const keys = [column.dataIndex, column.getItemId?.()].filter(key => typeof key === 'string');
    return indicators.findIndex((key, index) => {
      const prefix = index < 2 ? ['col' + key, 'svit' + key] : ['svit' + key];
      return keys.some(value => prefix.some(start => value === start || value.startsWith(start + '_')));
    });
  };
  const visibleIndicators = axis
    ? axisRows.items.map(record => record.data?.IndicatorType)
    : views.map(indicatorFor).filter(value => value >= 0);
  if (visibleIndicators.some(value => !Number.isInteger(value) || value < 0 || value >= indicators.length)) return null;
  const selectionModel = grid.getSelectionModel?.();
  const position = selectionModel?.getPosition?.();
  let selectedField = !position ? null : axis ? fieldForColumn(position.column?.dataIndex)
    : keyOf(axisRows.items[position.rowIdx]?.data) ?? keyOf(axisRows.items[position.rowIdx]?.data?.Statistics?.data) ?? null;
  if (!axis && position == null) {
    const selection = selectionModel?.getSelection?.();
    if (Array.isArray(selection) && selection.length === 1) {
      const field = keyOf(selection[0]?.data) ?? keyOf(selection[0]?.data?.Statistics?.data);
      if (fieldNames.includes(field)) selectedField = field;
    }
  }
  const label = component('lblRowCount');
  const scalar = value => {
    if (typeof value === 'bigint') return String(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'boolean' || typeof value === 'string') return value;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    return null;
  };
  const rowCount = !label ? null
    : scalar(base.FRowCount) ?? (base.FRowCount != null ? bg.IntToString?.(base.FRowCount) ?? null : null);
  const offset = q.field_offset;
  if (offset > names.length) return {refusal: 'STATISTICS_OFFSET_OUT_OF_RANGE'};

  const enabled = id => {
    const cmp = component(id);
    return cmp ? !cmp.isDisabled?.() && cmp.disabled !== true : null;
  };
  const calculation = {
    order_available: enabled('btnCalculateOrderStatistics'),
    unique_available: enabled('btnExtractUniqueValues'),
  };
  const pending = (key, data, status, hasConvertError) => {
    if ((status === null || status === 0 || status === 1)
      && ['BoxPlot', 'LowerQuartile', 'Median', 'UpperQuartile', 'IQR', 'MedianAbsDev'].includes(key)
      && calculation.order_available && !(key === 'MedianAbsDev' ? data.HasMedianAbsDev : data.HasOrderStatistics)) return 'order';
    if ((status === null || status === 0 || status === 2 && !hasConvertError)
      && calculation.unique_available && data.HasHistogram === false
      && (key === 'Histogram' || key === 'UniqueCount'
        || (data.DataType === 5 || data.fpDataType === 5 || data.HasSimpleStatistics === false)
        && ['Min', 'Max', 'Mean', 'StdDev', 'Disp', 'Sum', 'Range', 'NullCount', 'NotNullCount'].includes(key))) return 'unique';
    return null;
  };
  const render = (record, column) => {
    if (!record || !column) return null;
    const view = column.getView?.() ?? grid.getView?.();
    const renderedCell = candidate => candidate?.getNode?.(record)
      ? candidate.getCell?.(record, column, true) : null;
    const cell = renderedCell(view) ?? renderedCell(grid.normalGrid?.getView?.());
    const el = cell?.dom ?? cell;
    if (!rt.visible(el) || !grid.el.dom.contains(el)) return null;
    const message = rt.all('.cell-msg-status,.cell-msg-too-many-values,.cell-widget-stub', el)[0];
    const markers = ['cell-calc-notice-order-statistics', 'cell-calc-notice-unique-values'];
    const waiting = markers.findIndex(marker => el.classList.contains(marker) || rt.all('.' + marker, el).length);
    return {message: message ? rt.text(message) : null,
      waiting: waiting < 0 ? null : ['order', 'unique'][waiting]};
  };
  const renderedRows = new Map(displayedRows.map(row => [keyOf(row.data) ?? keyOf(row.data?.Statistics?.data), row]));
  const renderedColumns = new Map(views.map(column => [axis ? fieldForColumn(column.dataIndex) : indicatorFor(column), column]));
  const fields = source.items.slice(offset, offset + q.max_fields).map(record => {
    const data = record.data.Statistics?.data ?? record.data;
    const field = record.data;
    const hasConvertError = data.HasConvertError === true
      || typeof data.ConvertErrorMsg === 'string' && data.ConvertErrorMsg.trim() !== '';
    const name = keyOf(field);
    const cells = indicators.map((key, ordinal) => {
      const status = Number.isInteger(data.Statuses?.[ordinal]) ? data.Statuses[ordinal] : null;
      const formatted = typeof data.Strings?.[ordinal] === 'string' ? data.Strings[ordinal] : null;
      const raw = data[key];
      const nativeValue = scalar(raw) ?? (raw != null && data.DataType === bg.TBGDataType?.dtInteger
        ? bg.IntToString?.(raw) ?? null : null);
      const chartReady = ordinal === 0 ? data.HasHistogram : ordinal === 1 ? data.HasOrderStatistics : null;
      const evidence = render(axis ? axisRows.items.find(row => row.data?.IndicatorType === ordinal) : renderedRows.get(name),
        renderedColumns.get(axis ? name : ordinal));
      const waiting = evidence?.waiting ?? pending(key, data, status, hasConvertError);
      const value = status === 0 && !evidence?.waiting
        ? nativeValue ?? (formatted?.trim() ? formatted : null) : null;
      const state = status === 3 ? 'unavailable' : status === 4 ? 'all_null'
        : status === 2 && hasConvertError ? 'conversion_error'
        : waiting && (value === null || chartReady === false) ? 'pending'
        : status === 2 ? 'conversion_error'
        : chartReady === true || status === 0 && value !== null ? 'ready'
        : status === 0 ? 'empty' : 'unknown';
      return {state, status, value, text: formatted,
        ...(evidence?.message ? {message: evidence.message} : {}),
        ...(state === 'pending' ? {waiting_for: waiting} : {})};
    });
    const graphs = q.include_graphs ? {
      frequencies: data.HistogramArray == null ? null : Array.from(data.HistogramArray, scalar),
      marks: data.HistogramMarksArray == null ? null : Array.from(data.HistogramMarksArray, scalar),
    } : undefined;
    return {
      name, label: field.fpDisplayName ?? field.DisplayName ?? name,
      type: field.fpDataType ?? data.DataType ?? null, kind: field.fpDataKind ?? data.DataKind ?? null,
      shown: fieldNames.includes(name), indicators: cells, ...(graphs ? {histogram: graphs} : {}),
      flags: Object.fromEntries(['HasSimpleStatistics', 'HasHistogram', 'HasOrderStatistics',
        'HasMedianAbsDev', 'HasConvertError'].map(key => [key, typeof data[key] === 'boolean' ? data[key] : null])),
      conversion_warning: typeof data.ConvertErrorMsg === 'string' ? data.ConvertErrorMsg : null,
    };
  });
  return {
    matrix: {
      orientation: axis ? 'rows' : 'columns', row_count: rowCount, row_count_text: label ? rt.text(label.el.dom) : null,
      total: names.length, offset, next_offset: offset + fields.length < names.length ? offset + fields.length : null,
      fields, shown_fields: fieldNames, visible_indicators: [...new Set(visibleIndicators)],
      selected_field: selectedField,
    },
    grid, source, axisRows, displayedRows, calculation, fieldForColumn,
  };
}
