export function regressionSurface(ui) {
  const {
    rt, args, q, provider, trained, reportRoot, dom, usable, item, button, val, data, safe,
    storeRows, columns, colId, cell, combo, unavailable, done,
  } = ui;
  const criterion = item('cbxStatParam');
  const model = item('cbxSelectedModel');
  const steps = item('trpSteps');
  const report = item('trpReport');
  const stepIndex = record => data(record, 'Index');
  const stepAgrees = (index, rows) => {
    if (!rt.visible(dom(steps)) || rows?.length === 0) return true;
    const selection = steps.getSelectionModel?.().getSelection?.();
    return rows && selection?.length === 1 && stepIndex(selection[0]) === index;
  };
  const selectedModel = () => {
    const selection = model?.getSelection?.();
    return stepIndex(selection) ?? val(model);
  };
  const criterionCode = value => typeof value === 'string' ? provider.criteria.indexOf(value) : value;
  const sortState = () => {
    const sorted = columns(report).map(col => ({
      column: colId(col), direction: (col.getSortState?.() ?? col.sortState)?.toLowerCase(),
    })).find(col => col.direction === 'asc' || col.direction === 'desc');
    if (sorted) return sorted;
    const sorter = report?.getStore?.().getSorters?.()?.getAt?.(0);
    const col = columns(report).find(col => col.dataIndex === sorter?.getProperty?.());
    return col && sorter ? {column: colId(col), direction: sorter.getDirection().toLowerCase()} : null;
  };
  if (args.step === 'option') {
    const field = args.field, value = q[field];
    if (field === 'criterion') {
      const code = criterionCode(value);
      return provider.criteria[code] ? combo(criterion, code) : {refusal: 'VISUALIZER_CRITERION_UNAVAILABLE'};
    }
    if (field === 'model_index') {
      if (selectedModel() === value) {
        return stepAgrees(value, storeRows(steps?.getStore?.())) ? done : null;
      }
      const records = storeRows(model?.getStore?.());
      if (!records) return null;
      const row = records.find(record => stepIndex(record) === value);
      const valueField = model.valueField ?? 'Index';
      return row ? combo(model, data(row, valueField), valueField) : unavailable;
    }
    if (field === 'layout') return button(item(value === 'tree' ? 'btnTreeView' : 'btnTableView'), true);
    if (field === 'sort') {
      const current = sortState();
      if (current?.column === value.column && current.direction === value.direction) return done;
      const col = columns(report).find(col => colId(col) === value.column);
      if (!usable(col) || col.sortable === false || !rt.visible(dom(report))
        || !reportRoot.contains(dom(report)) || typeof col.sort !== 'function') return unavailable;
      if (!args.apply) return {native: true};
      col.sort(value.direction.toUpperCase());
      return {applied: true};
    }
    const switchId = {
      show_model_info: 'btnShowModelInfo', show_model_steps: 'btnShowModelSteps', show_zero_values: 'btnShowZeroValues',
    }[field];
    return button(item(switchId), value);
  }

  const modelInfo = item('grdModelInfo');
  const eventInfo = item('grdEventInfo');
  const grids = [steps, modelInfo, report, ...(provider.kind === 'logistic' ? [eventInfo] : [])];
  const hideZeros = item('btnShowZeroValues')?.pressed === false;
  const rows = grids.map(grid => storeRows(grid?.getStore?.(), grid === report && hideZeros));
  if (trained && rows.some(list => !list)) return null;
  const [stepRows = [], metrics = [], coefficients = [], events = []] = rows.map(list => list ?? []);
  const selected = selectedModel();
  const code = val(criterion);
  if (trained && (selected === null || !provider.criteria[code] || !metrics.length
    || !stepAgrees(selected, stepRows))) return null;
  const fields = columns(report);
  const stat = fields.find(col => colId(col) === 'colRepWaldStat');
  const statistic = provider.kind === 'linear' ? 'TStat' : 'WaldStat';
  const statistics = ['Coefficient', 'StdErr', statistic, 'PValue', 'OddsRatio', 'OddsLowerBound', 'OddsUpperBound'];
  if (stat && stat.dataIndex !== statistic) return null;
  const offset = q.row_offset ?? 0;
  const records = coefficients.slice(offset, offset + (q.max_rows ?? 32));
  const selectFields = (row, keys) => Object.fromEntries(keys.map(key => [key, safe(data(row, key))]));
  const pressed = id => item(id)?.pressed ?? null;
  return {
    kind: provider.kind,
    layout: pressed('btnTreeView') ? 'tree' : pressed('btnTableView') ? 'table' : null,
    show_model_info: pressed('btnShowModelInfo'),
    show_model_steps: pressed('btnShowModelSteps'),
    show_zero_values: pressed('btnShowZeroValues'),
    model_index: selected,
    criterion: provider.criteria[code] ?? null,
    criterion_code: code,
    criteria: provider.criteria.map((name, value) => ({name, value})),
    sort_state: sortState(),
    steps: stepRows.slice(0, 100).map(row => {
      const rowView = steps.getView?.(), el = rowView?.getNode?.(row);
      const domRow = el?.dom ?? el;
      const progress = domRow ? rt.one(rt.all('.x-progress-text-back', domRow), 'step progress') : null;
      const rowClass = domRow?.className ?? rowView?.getRowClass?.(row);
      return {
        ...selectFields(row, ['Index', 'text', 'DisplayName', 'Percent', 'FactorChanged', 'Factors']),
        final: typeof rowClass === 'string' ? rowClass.split(/\s+/).includes('bg-regress-final') : null,
        selected: stepIndex(row) === selected,
        progress_text: progress ? rt.text(progress) : null,
      };
    }),
    steps_total: stepRows.length,
    model_info: metrics.map(row => selectFields(row, ['Name', 'Value'])),
    event_info: events.map(row => selectFields(row, ['IsEvent', 'Value', 'Percent', 'RefCounts'])),
    coefficients: {
      row_offset: offset, total_rows: coefficients.length, truncated: offset + records.length < coefficients.length,
      statistic,
      rows: records.map(row => {
        const rendered = {};
        const values = selectFields(row, ['text', 'Attribute', 'FactorIndex', 'FeatureIndex', 'IsNull']);
        const nullRow = values.IsNull === true;
        for (const col of fields) {
          const key = col.dataIndex, el = cell(report, row, col);
          const isNull = (nullRow && statistics.includes(key))
            || el?.matches?.('.bg-cell-null-value') || el?.querySelector?.('.bg-cell-null-value');
          if (el) rendered[key] = isNull ? null : rt.text(el);
          values[key] = isNull ? null : safe(data(row, key));
        }
        for (const key of statistics) {
          if (!Object.hasOwn(values, key)) values[key] = nullRow ? null : safe(data(row, key));
        }
        return {...values, rendered};
      }),
    },
  };
}
