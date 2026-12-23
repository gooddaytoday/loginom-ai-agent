export function regressionSurface(ui) {
  const {
    rt, args, q, base, provider, trained, reportRoot, dom, usable, item, button, val, data, safe,
    storeRows, columns, colId, cell, combo, click, unavailable, done,
  } = ui;
  const criterion = item('cbxStatParam');
  const model = item('cbxSelectedModel');
  const steps = item('trpSteps');
  const report = item('trpReport');
  const stepIndex = record => data(record, 'Index');
  const modelField = model?.valueField ?? 'Value';
  const visibleControl = cmp => rt.visible(dom(cmp)) && reportRoot.contains(dom(cmp));
  const stepFor = (index, rows) => {
    const matches = rows.filter(row => stepIndex(row) === index);
    return matches.length === 1 ? matches[0] : null;
  };
  const stepAgrees = (index, rows) => {
    if (!rows.length) return true;
    const row = stepFor(index, rows);
    if (!row) return false;
    if (!visibleControl(steps)) return true;
    const selection = steps.getSelectionModel?.()?.getSelection?.();
    return selection?.length === 1 && selection[0] === row;
  };
  const selectedModel = () => {
    const value = val(model), selection = model?.getSelection?.();
    return Number.isInteger(value) && (!selection || data(selection, modelField) === value) ? value : null;
  };
  const useSteps = () => !args.verify && item('btnShowModelSteps')?.pressed === false
    ? {temporarySteps: true} : unavailable;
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
    const field = args.field, value = args.value ?? q[field];
    if (field === 'criterion') {
      const code = criterionCode(value);
      if (!provider.criteria[code]) return {refusal: 'VISUALIZER_CRITERION_UNAVAILABLE'};
      if (val(criterion) !== code && !visibleControl(criterion)) return useSteps();
      return combo(criterion, code);
    }
    if (field === 'model_index') {
      const rows = storeRows(steps?.getStore?.());
      if (!rows) return null;
      const selected = selectedModel();
      if (visibleControl(steps)) {
        const row = stepFor(value, rows);
        if (!row) return unavailable;
        if (stepAgrees(value, rows)) return selected === value ? done : null;
        if (args.verify) return unavailable;
        if (usable(steps)) {
          const view = steps.getView?.(), node = view?.getNode?.(row);
          const el = node?.dom ?? node;
          if (el && dom(steps).contains(el) && (!view.getRecord || view.getRecord(el) === row)) {
            const control = click(el);
            if (control.point) return control;
          }
        }
        return visibleControl(model) ? combo(model, value, modelField) : unavailable;
      }
      if (visibleControl(model)) return combo(model, value, modelField);
      if (args.verify) {
        const confirmed = selected === value && stepAgrees(value, rows)
          && (rows.length > 0 || combo(model, value, modelField).done);
        return confirmed ? done : unavailable;
      }
      return useSteps();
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
  if (trained && (base.FStatus !== 4
    || grids.some(grid => grid?.isLoading?.() || grid?.updating > 0))) return null;
  const rows = grids.map(grid => grid === report ? coefficientRows(grid?.getStore?.()) : storeRows(grid?.getStore?.()));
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
  const hasFinalClass = value => typeof value === 'string' && value.split(/\s+/).includes('bg-regress-final');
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
      const iconCls = data(row, 'iconCls');
      const factors = data(row, 'Factors');
      const final = hasFinalClass(rowClass) || Boolean(domRow?.querySelector?.('.bg-regress-final'))
        || hasFinalClass(iconCls);
      return {
        ...selectFields(row, ['Index', 'text', 'DisplayName', 'Percent', 'FactorChanged']),
        Factors: Array.isArray(factors) ? factors.slice(0, 32).map(safe) : safe(factors),
        final: domRow || typeof rowClass === 'string' || typeof iconCls === 'string' ? final : null,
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

  function coefficientRows(store) {
    if (!store || store.isLoading?.() || store.updating > 0 || store.isBufferedStore
      || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
    const root = store.getRoot?.() ?? store.getRootNode?.();
    const rows = store.getRange?.() ?? store.getData?.()?.items;
    if (!root || (root.getTreeStore && root.getTreeStore() !== store)
      || !Array.isArray(rows) || rows.length !== store.getCount?.()) return null;

    // TreeStore's range is a projection of the expanded, locally filtered tree.
    let index = 0;
    const rootVisible = store.getRootVisible?.() ?? store.rootVisible === true;
    const agrees = node => {
      if (node !== root && data(node, 'visible') === false) return true;
      if ((node !== root || rootVisible) && rows[index++] !== node) return false;
      if (!Array.isArray(node.childNodes)) return false;
      const expanded = node.isExpanded?.();
      if (!node.childNodes.length || expanded === false) return true;
      return expanded === true && node.childNodes.every(child => child.parentNode === node && agrees(child));
    };
    return agrees(root) && index === rows.length ? rows : null;
  }
}
