export async function cubeMeasuresSurface({ base, root, clear, isPauseMask, rt, task, step, arg }, tools) {
  const { summary, aggregations, displays, types } = tools;
  const { all, one, inside, native, need, hitPoint, text, classifyOverlays, readCompleteStoreRows } = rt;
  const cache = base.FCachedCubeView;
  const prefix = root.getAttribute('data-tid');
  const tune = one(rt.exact(prefix + ';CasesTunePanel'));
  const calc = one(rt.exact(prefix + ';CasesCalcPanel'));
  const end = (parent, suffix) => parent && one(all('[data-tid]', parent)
    .filter(element => element.getAttribute('data-tid').endsWith(';' + suffix)), suffix);
  const overlay = expectedModal => classifyOverlays({ expectedModal, ownedWizard: tune });
  const clean = (top, ...under) => {
    const { dialogs, blockingMasks, menus } = overlay(top);
    return (!top || dialogs.includes(top)) && dialogs.every(dialog => dialog === top || under.includes(dialog))
      && blockingMasks.every(mask => isPauseMask?.(mask)) && !menus.length;
  };
  const msg = () => one(all('.x-message-box'), 'Cube message');
  const aggregationNames = ['Sum', 'Count', 'Avg', 'Min', 'Max', 'StdDev', 'SumSq', 'UniqueCount', 'NullCount',
    'First', 'Last', 'CustomValue'];
  const displayNames = ['Value', 'PercentByRow', 'PercentByCol', 'PercentByRowParent', 'PercentByColParent',
    'PercentByGrandTotal'];
  const icon = (record, prefix, names, keys) => keys[names.findIndex(name => prefix + name === record.data.iconCls)];
  const ag = record => icon(record, 'bg-TBGCubeFunctionType-cf', aggregationNames, aggregations);
  const ds = record => icon(record, 'bg-TBGCubeSubFunctionType-csf', displayNames, displays);
  const panel = base.FCasesTunePanel;
  const tree = native(end(tune, 'CasesTunePanel;pnlCases'));
  const store = panel?.FCaseStore;
  const treeRoot = store && tree?.getStore() === store ? store.getRoot() : null;
  const factKey = ({ data }) => data.NodeType + ':' + data.SourceName;
  const calcField = name => native(end(calc, 'CasesCalcPanel;' + name));
  const buttons = {
    up: 'CasesTunePanel;btnUp', add_calc: 'CasesTunePanel;btnAddCalc', edit_calc: 'CasesTunePanel;btnEditCalc',
    delete: 'CasesTunePanel;btnDelete', apply: 'CasesTunePanel;btnApply', cancel: 'CasesTunePanel;btnCancel',
  };
  const point = (dialog, button) => hitPoint(end(dialog, button));

  if (step === 'open_tune') return clear() && base.FStatus === 4 && cache ? point(root, 'btnTuneCase') : null;
  if (step === 'settled') {
    if (!clear() || base.FStatus !== 4 || !base.FPivotGrid) return null;
    const state = await summary(base);
    if (!state.ready || !clear() || base.FCachedCubeView !== cache || base.FStatus !== 4) return null;
    const grid = base.FPivotGrid;
    const rows = grid.FRowHeadersRaw ?? [], cols = grid.FColHeadersRaw ?? [];
    const fromRow = Number.isInteger(grid.FromRow) && grid.FromRow > 0 ? grid.FromRow : 0;
    const fromCol = Number.isInteger(grid.FromCol) && grid.FromCol > 0 ? grid.FromCol : 0;
    const elements = grid.FCellEls;
    const source = base.FPivotDataSource;
    // Raw headers can cover the whole axis or just the viewport.
    const rawAxis = (length, from, visible, storeCount) => {
      const count = Number.isSafeInteger(storeCount) ? storeCount : 0;
      const full = count <= length && (visible > 0 ? length >= from + visible : count > 0 && count === length);
      const start = full ? 0 : from;
      return { start, total: Math.max(start + length, count) };
    };
    const { start: rawFromRow, total: rows_total } = rawAxis(rows.length, fromRow,
      elements?.length, source?.RowHeaderStore?.ItemsCount);
    const { start: rawFromCol, total: cols_total } = rawAxis(cols.length, fromCol,
      elements?.[0]?.length ?? grid.FColumnWidths?.length, source?.ColHeaderStore?.ItemsCount);
    const readCell = (r, c) => {
      const elRow = rawFromRow + r - fromRow, elCol = rawFromCol + c - fromCol;
      return {
        element: elRow >= 0 && elCol >= 0 ? elements?.[elRow]?.[elCol] : undefined,
        raw: grid.FCellRawData?.[r]?.[c],
      };
    };
    const factAt = (row, col) => (row.at(-1)?.CaseNode ?? col.at(-1)?.CaseNode)?.CaseName ?? null;
    const headerNodes = [...rows, ...cols].flatMap(parts => parts.flatMap(part => part.CaseNode ?? []));
    const nativeMeasures = source?.CaseStore?.SubFunctions ?? headerNodes;
    const sampledRows = Math.min(rows.length, 5), sampledCols = Math.min(cols.length, 8);
    const matrix = {
      rows_total, cols_total,
      rows_truncated: rawFromRow > 0 || sampledRows < rows_total || rawFromCol > 0 || sampledCols < cols_total,
      sample: [],
    };
    for (let r = 0; r < sampledRows; r++) {
      for (let c = 0; c < sampledCols; c++) {
        const { element, raw } = readCell(r, c);
        const value = element?.textContent ?? raw;
        if (value != null) matrix.sample.push({
          row: rawFromRow + r, column: rawFromCol + c, fact: factAt(rows[r], cols[c]), text: String(value),
        });
      }
    }
    const proof = arg?.facts.filter(fact => fact.aggregations.some(agg => agg.displays.some(d => d.enabled))) ?? [];
    if (!cache.FSuspendUpdate && rows.length && cols.length && proof.some(fact =>
      !nativeMeasures.some(measure => measure.CaseName === fact.name))) return null;
    if (arg?.calculated && rows.length && cols.length) {
      const confirmed = nativeMeasures.filter(measure => measure.CaseName === arg.calculated.name);
      const enabled = arg.calculated.aggregations.flatMap(agg => agg.displays.filter(d => d.enabled));
      if (enabled.some(d => !confirmed.some(measure => measure.DisplayFunctionType === aggregations.indexOf(arg.calculated.agg_icon)
        && measure.Type === displays.indexOf(d.display)))) return null;
      if (headerNodes.some(node => node.CaseName === arg.calculated.name) && !rows.some((row, r) => cols.some((col, c) => {
        if (factAt(row, col) !== arg.calculated.name) return false;
        const { element, raw } = readCell(r, c);
        return element || raw !== undefined;
      }))) return null;
    }
    const { case_filter, hidden_fact_filter, hide_single_fact, auto_calculate, warnings } = state;
    return { case_filter, hidden_fact_filter, hide_single_fact, auto_calculate, warnings,
      ...(task.parameters.include_matrix ? { matrix } : {}) };
  }

  if (step === 'delete_result' || step === 'calc_result') {
    const dialog = msg();
    const inCalc = step === 'calc_result';
    if (!dialog) return inCalc ? !calc && clean(tune) && { closed: true } : clean(tune)
      && !treeRoot?.childNodes.some(record => factKey(record) === arg) && { closed: true };
    if (!clean(dialog, tune, ...(inCalc && calc ? [calc] : []))) return null;
    // Studio can omit the delete dialog's TID while keeping the msgbox button prefix.
    const messageTid = dialog.getAttribute('data-tid') ?? (inCalc ? '' : 'msgbox');
    if (!/^msgbox(?:-\d+)?$/.test(messageTid)) return null;
    const body = inside(dialog, messageTid + ';cnt;cnt;cmp') ?? inside(dialog, messageTid + ';cnt;cnt') ?? dialog;
    const message = text(body).replace(/\s+/g, ' ').trim();
    if (inCalc) {
      if (!calc) return null;
      const button = inside(dialog, messageTid + ';tlb;ok');
      const code = /Факт с именем .+ уже существует/i.test(message)
        ? 'CUBE_CASE_NAME_CONFLICT' : 'CUBE_FORMULA_INVALID';
      const target = hitPoint(button);
      return target && { target, code, message };
    }
    if (!/При удалении .*факта произойдут следующие изменения состояния Куба:/i.test(message)
      || !message.includes('Продолжить действие?')) return null;
    const yes = inside(dialog, messageTid + ';tlb;yes');
    const no = inside(dialog, messageTid + ';tlb;no');
    if (!yes || !no) return null;
    const target = hitPoint(task.parameters.confirm_dependants ? yes : no);
    return target && { target, code: 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED', message };
  }

  if (step.startsWith('calc_')) {
    if (!calc || !clean(calc, tune)) return null;
    if (step === 'calc_cancel') return point(calc, 'CasesCalcPanel;btnCancel');
    if (step === 'calc_apply') return point(calc, 'CasesCalcPanel;btnApply');
    const controls = {
      name: calcField('edtName'), label: calcField('edtDisplayName'),
      data_type: calcField('cbbDataType'), agg_icon: calcField('cbbFunctionType'),
    };
    const expression = end(calc, 'CubeCalcWizard;CubeCalcWizard;cmpExpression');
    const cm = expression && one(all('.CodeMirror', expression))?.CodeMirror;
    if (!cm || Object.values(controls).some(control => !control?.getValue)) return null;
    const read = () => ({
      name: controls.name.getValue(), label: controls.label.getValue(),
      data_type: types[controls.data_type.getValue()], agg_icon: aggregations[controls.agg_icon.getValue()],
      formula: cm.getValue(),
    });
    if (step === 'calc_fill') {
      for (const [key, value] of Object.entries(arg)) {
        if (key === 'formula') {
          if (cm.getValue() !== value) cm.setValue(value);
          continue;
        }
        const ctrl = controls[key];
        const values = key === 'data_type' ? types : key === 'agg_icon' ? aggregations : null;
        const nativeValue = values ? values.indexOf(value) : value;
        if (ctrl.getValue() === nativeValue) continue;
        if (values) {
          const combo = ctrl.getStore();
          const item = combo.findRecord(ctrl.valueField, nativeValue, 0, false, true, true);
          need(item, 'Unavailable Cube editor selection');
          ctrl.setValue(nativeValue);
          ctrl.fireEvent('select', ctrl, item);
        } else ctrl.setValue(nativeValue);
      }
    }
    const state = read();
    return state.agg_icon && state.data_type && state;
  }

  if (!tune || !clean(tune) || !Array.isArray(treeRoot?.childNodes) || panel.FCachedCubeView !== cache) return null;
  const records = treeRoot.childNodes;
  if (step === 'tune_ready') return true;
  if (step === 'cancel' || step === 'apply' || step === 'add_calc') return point(tune, buttons[step]);
  const find = (key, agg, display) => {
    const fact = one(records.filter(record => factKey(record) === key), 'Cube fact');
    if (!fact || agg === undefined) return fact;
    const row = one(fact.childNodes.filter(record => ag(record) === agg), 'Cube aggregation');
    return display === undefined ? row : one(row?.childNodes.filter(record => ds(record) === display) ?? [],
      'Cube display');
  };

  if (step === 'inventory_facts') {
    const n = await cache.Cases.get_Count();
    need(Number.isSafeInteger(n) && n >= 1, 'Cube case inventory unavailable');
    const model = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const record = await cache.Cases.getItem(i);
      return { name: await record.get_Name(), source: await record.get_SourceName(), custom: await record.get_IsCustomCase() };
    }));
    if (!clean(tune) || store.getRoot() !== treeRoot || records.length !== model.length) return null;
    return records.map(record => {
      const { NodeType, SourceName, text: label, iconCls } = record.data;
      const is_custom = NodeType === 2;
      const matched = one(model.filter(cs => {
        // Studio 7.4.2 reports the built-in CountCase as custom in the cache.
        if (NodeType === 3) return cs.name === 'CountCase';
        return cs.custom === is_custom
          && (is_custom ? cs.name === SourceName && cs.name !== 'CountCase' : cs.source === SourceName);
      }), 'cached Cube fact');
      // The calculator renames the cached case before OK refreshes the tree's SourceName.
      const renamed = !matched && is_custom && arg && SourceName === arg.from
        && records.filter(row => row.data.NodeType === 2 && row.data.SourceName === arg.from).length === 1
        && !records.some(row => row.data.NodeType === 2 && row.data.SourceName === arg.to);
      const item = matched ?? (renamed
        ? one(model.filter(cs => cs.custom && cs.name !== 'CountCase' && cs.name === arg.to), 'renamed Cube fact')
        : null);
      need(item && [1, 2, 3].includes(NodeType), 'Cube fact differs from model');
      const name = item.name, source_name = NodeType === 3 ? 'CountCase' : item.source ?? null;
      const data_type = NodeType === 3 ? 'integer'
        : types[['None', 'Boolean', 'DateTime', 'Float', 'Integer', 'String', 'Variant']
          .findIndex(type => 'bg-TBGDataType-dt' + type === iconCls)];
      need(data_type, 'Cube fact type unavailable');
      const aggregations = record.childNodes.map(group => {
        const agg = ag(group);
        need(group.data.NodeType === 4 && agg, 'Cube aggregation unavailable');
        const displays = group.childNodes.map(leaf => {
          const display = ds(leaf);
          need(leaf.data.NodeType === 5 && display && typeof leaf.data.checked === 'boolean', 'Cube display unavailable');
          return { display, enabled: leaf.data.checked };
        });
        return { agg, displays };
      });
      return { key: NodeType + ':' + (is_custom ? name : SourceName), tree_key: factKey(record),
        name, source_name, label, is_custom, data_type,
        agg_icon: NodeType === 3 ? 'count' : null, formula: null, aggregations };
    });
  }

  if (step === 'fields' || step === 'add_field') {
    const fieldStore = base.FColumnsStore;
    const witness = readCompleteStoreRows(fieldStore, { maxItems: 10_000 });
    const data = fieldStore?.getData?.();
    const items = witness.complete ? witness.items
      : !fieldStore?.isLoading?.() && !fieldStore?.isBufferedStore && !fieldStore?.getRemoteFilter?.()
        && !fieldStore?.getProxy?.()?.enablePaging
        ? data?.getSource?.()?.items ?? (!fieldStore?.isFiltered?.() && fieldStore?.getRange?.())
        : null;
    if (!Array.isArray(items)) return null;
    if (step === 'fields') return items.map(({ data }) => ({ name: data.Name, type: data.DataType, free: data.IsFreeColumn }));
    const field = one(items.filter(({ data }) => data.Name === arg), 'Cube input field');
    need(field && !find('1:' + arg) && typeof panel.OnAddMenuSelect === 'function', 'Cube input field unavailable');
    await panel.OnAddMenuSelect(null, field);
    return true;
  }

  const record = find(arg.tree_key, arg.agg, arg.display);
  if (!record) return null;
  if (step === 'check') {
    if (record.data.checked !== arg.enabled) {
      record.set('checked', arg.enabled);
      tree.fireEvent('checkchange', record, arg.enabled);
    }
    return record.data.checked === arg.enabled;
  }
  if (step === 'position') return { index: record.parentNode.childNodes.indexOf(record) };
  if (step === 'reorder' || step === 'edit_calc' || step === 'delete') {
    for (let ancestor = record.parentNode; ancestor && ancestor !== treeRoot; ancestor = ancestor.parentNode) {
      if (!ancestor.isExpanded?.()) ancestor.expand?.(false);
    }
    const selection = tree.getSelectionModel();
    selection.select(record);
    need(selection.getSelection().length === 1 && selection.getSelection()[0] === record, 'Cube row not selected');
    return point(tune, buttons[step === 'reorder' ? 'up' : step]);
  }
  return null;
}
