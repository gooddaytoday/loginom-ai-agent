// Functions below run inside the authenticated Studio document.
export function cubeSelectionAddress(grid, selection) {
  if (!Number.isSafeInteger(selection?.x) || selection.x < 0
    || !Number.isSafeInteger(selection?.y) || selection.y < 0) return null;
  // Studio stores the intersection and the displayed subfunction separately.
  const { RowIdx, ColIdx } = typeof grid.GetSelectionPos === 'function'
    ? grid.GetSelectionPos(selection) : { RowIdx: selection.y, ColIdx: selection.x };
  return Number.isSafeInteger(RowIdx) && RowIdx >= 0 && Number.isSafeInteger(ColIdx) && ColIdx >= 0
    ? { row_index: RowIdx, col_index: ColIdx } : null;
}

export function resolveDetailCell(grid, q, normalize, totals = {}) {
  const fromRow = grid.FromRow ?? 0, fromCol = grid.FromCol ?? 0;
  const cells = grid.FCellEls;
  const rendered = (row, col) => Boolean(cells?.[row - fromRow]?.[col - fromCol]);
  const missing = { refusal: 'CUBE_CELL_NOT_FOUND' };
  if (q.cell) return rendered(q.cell.row_index, q.cell.col_index) ? q.cell : missing;
  const path = q.cell_path;
  const axis = (headers, wanted, from, visible, total = 0) => {
    const origin = total <= headers.length && headers.length >= from + visible ? 0 : from;
    return headers.flatMap((parts, index) => {
      const names = parts.filter(part => part.Level >= 0 || part.Caption || part.Total);
      const matches = names => names.length === wanted.length && names.every((part, i) =>
        part.Caption === wanted[i] || String(normalize(part.HeaderID) ?? '') === wanted[i]);
      // Accept the complete layout path and the existing path that omits the leaf fact caption.
      return matches(names) || matches(names.filter(part => part.Level >= 0 || !part.CaseNode))
        ? [{ parts, index: index + origin }] : [];
    });
  };
  const rows = axis(grid.FRowHeadersRaw ?? [], path.row_path, fromRow, cells?.length ?? 0, totals.rows);
  const cols = axis(grid.FColHeadersRaw ?? [], path.col_path, fromCol, cells?.[0]?.length ?? grid.FColumnWidths?.length ?? 0, totals.cols);
  const fact = ({ CaseNode: node }) => node && (path.fact === undefined || node.CaseName === path.fact)
    && (path.agg === undefined || (node.DisplayFunctionType ?? node.FunctionType) === path.agg)
    && (path.display === undefined || (node.Type ?? node.SubFunctionType) === path.display);
  const withFact = ['fact', 'agg', 'display'].some(k => path[k] !== undefined);
  let result;
  for (const row of rows) {
    for (const col of cols) {
      if (!rendered(row.index, col.index) || withFact && !row.parts.some(fact) && !col.parts.some(fact)) continue;
      if (result) return { refusal: 'CUBE_CELL_AMBIGUOUS' };
      result = { row_index: row.index, col_index: col.index };
    }
  }
  return result ?? missing;
}

export function readDetailPage(browse, maxRows, offset, visibleColumns) {
  const store = browse.FBrowseViewDataSourceController?.FDataStore;
  const proxy = browse.FBrowseViewDataProxyController;
  if (store?.isLoading?.() !== false || proxy?.FRequiredPrepareViewData !== false || proxy?.FViewDataInvalid !== false)
    return null;
  const { FTotalRowCount: total, FPageSize: size, FPageIndex: index } = proxy;
  if (![total, size, index].every(n => Number.isSafeInteger(n) && n >= 0) || !size) return null;
  const rowCount = Math.min(size, Math.max(0, total - index * size));
  const pageCount = Math.max(1, Math.ceil(total / size));
  if (index >= pageCount || store.totalCount !== rowCount) return null;
  const page = { rows_total: total, page: index + 1, page_count: pageCount, page_size: size };
  if (visibleColumns === undefined) return page;
  if ((rowCount === 0 && offset > 0) || (rowCount > 0 && offset >= rowCount)) return { refusal: 'CUBE_DETAIL_RANGE' };
  const length = Math.min(maxRows, rowCount - offset);
  const records = Array.from({ length }, (_, i) => store.getAt(offset + i));
  if (records.some(record => !record?.data)) {
    if (length && store.isBufferedStore && !store.rangeCached?.(offset, offset + length - 1))
      store.getRange(offset, offset + length - 1);
    return null;
  }
  const absolute = records[0]?.data.$RowIndex === index * size + offset;
  if (records.some(({ data }, i) => data.$RowIndex !== (absolute ? index * size : 0) + offset + i)) return null;
  const present = (data, name) => Object.hasOwn(data, name) && data[name] && typeof data[name] === 'object';
  if (records.some(({ data }) => visibleColumns.some(({ name }) => !present(data, name)))) return null;
  return { ...page, row_offset: offset, rows_truncated: offset > 0 || offset + length < rowCount,
    rows: records.map(({ data }) => visibleColumns.map(({ name }) => {
      const cell = data[name];
      return cell.IsNull || cell.ValueText == null ? null : String(cell.ValueText);
    })) };
}

export async function editDetailSort({ q, dlg, cmp, rows, rt, readSort, current }) {
  const invalid = { refusal: 'CUBE_DETAIL_INVALID' };
  const grid = cmp(dlg, 'grdSorting'), fields = cmp(dlg, 'grdFields'), draftStore = grid?.getStore?.();
  const box = cmp(dlg, 'chkLocaleAware');
  const read = () => readSort(draftStore, box?.getValue?.());
  const draft = read(), source = rows(fields?.getStore?.(), true);
  if (!draft || !source || !current) return null;
  const needed = q.clear ? [] : q.keys ?? draft.keys;
  const types = new Map([...source, ...rows(draftStore)].map(({ data }) => [data.Name, data.DataType]));
  if (needed.some(k => !types.has(k.column))) return { refusal: 'VISUALIZER_FIELD_UNAVAILABLE' };
  const keys = needed.map(k => ({
    column: k.column, direction: k.direction, case_sensitive: Boolean(k.case_sensitive),
  }));
  if (keys.some(k => k.case_sensitive && ![5, 6].includes(types.get(k.column)))) return invalid;
  const expected = { keys, locale_aware: q.locale_aware ?? draft.locale_aware };
  const row = column => rows(draftStore)?.find(record => record.data.Name === column);
  const click = async (record, column) => {
    const view = grid.getView();
    if (!view.getNode(record) && grid.ensureVisible)
      await new Promise(resolve => grid.ensureVisible(record, { callback: resolve }));
    const icon = view.getNode(record)?.querySelector(`td[data-columnid="${column}"] .x-action-col-icon`);
    rt.need(rt.hitPoint(icon), 'Sort action unavailable');
    icon.click();
  };
  if (JSON.stringify(current) === JSON.stringify(expected)) return { expected, unchanged: true };
  if (JSON.stringify(draft.keys) !== JSON.stringify(keys)) {
    for (const record of [...rows(draftStore)].reverse()) await click(record, 'colActionDelete');
    for (const key of keys) {
      const record = rows(fields.getStore(), true)?.find(row => row.data.Name === key.column);
      const selection = fields.getSelectionModel(), add = cmp(dlg, 'btnSortingAdd');
      rt.need(record && add, 'Sort field unavailable');
      selection.select(record);
      rt.need(selection.getSelection()[0] === record && rt.hitPoint(add.el.dom), 'Sort Add unavailable');
      add.el.dom.click();
      const entry = () => read().keys.find(k => k.column === key.column);
      rt.need(entry(), 'Sort key not added');
      if (entry().direction !== key.direction) await click(row(key.column), 'colSortDirection');
      if (entry().case_sensitive !== key.case_sensitive) await click(row(key.column), 'colCaseSensitive');
    }
  }
  if (box.getValue() !== expected.locale_aware) box.setValue(expected.locale_aware);
  rt.need(JSON.stringify(read()) === JSON.stringify(expected), 'Sort draft changed');
  return { expected };
}

export async function editDetailFormat({ q, dlg, cmp, rows, rt, editFormat, formatKeys }) {
  const grid = cmp(dlg, 'grdFields'), store = grid?.getStore?.(), records = rows(store);
  const ctrl = rt.native(dlg)?.Controller?.FModalWindowContent;
  if (!records || !ctrl?.FFormatPanelController) return null;
  const invalid = { refusal: 'CUBE_DETAIL_FORMAT_INVALID' };
  const requests = q.columns ?? [], names = records.map(r => r.data.Name);
  const byName = name => records.find(r => r.data.Name === name);
  if ([...requests.map(r => r.column), ...q.order ?? []].some(name => !byName(name)))
    return { refusal: 'VISUALIZER_FIELD_UNAVAILABLE' };
  if (q.order && (q.order.length !== names.length || new Set(q.order).size !== names.length)) return invalid;
  const visible = new Map(requests.filter(p => p.visible !== undefined).map(p => [p.column, p.visible]));
  if (visible.size && !records.some(({ data }) => visible.get(data.Name) ?? data.InGrid)) return invalid;
  const run = (handler, ...args) => {
    rt.need(typeof ctrl[handler] === 'function', 'Format command unavailable');
    return ctrl[handler](...args);
  };
  const select = record => {
    const selection = grid.getSelectionModel();
    selection.select(record, false);
    rt.need(selection.getSelection()[0] === record, 'Format field unavailable');
  };
  if (q.restore_order) await run('RestoreFieldOrderHandler');
  if (q.order) for (const [index, name] of q.order.entries()) {
    const record = byName(name);
    let at = store.indexOf(record);
    while (at > index) {
      select(record);
      await run('MoveSelectedRecords', [record], -1);
      rt.need(store.indexOf(record) === --at, 'Format move unconfirmed');
    }
  }
  for (const [name, show] of visible) {
    const record = byName(name);
    if (record.data.InGrid === show) continue;
    const view = grid.getView();
    if (!view.getNode(record) && grid.ensureVisible)
      await new Promise(resolve => grid.ensureVisible(record, { callback: resolve }));
    const icon = view.getNode(record)?.querySelector('td[data-columnid="colInAll"] .x-action-col-icon');
    rt.need(rt.hitPoint(icon), 'Format visibility switch unavailable');
    icon.click();
    rt.need(record.data.InGrid === show, 'Format visibility unconfirmed');
  }
  if (q.reset_all_widths) await run('ResetWidthsHandler');
  if (q.reset_all_formats) await run('ResetFormatsHandler');
  const edited = new Map();
  for (const patch of requests) {
    if (!['width', 'reset_width', 'custom_mask', 'reset_format'].some(k => k in patch)) continue;
    const record = byName(patch.column);
    if ((patch.custom_mask || patch.reset_format) && ![2, 3, 4].includes(record.data.DataType)) return invalid;
    try {
      const { expected } = editFormat({
        cmp: (id, parent) => cmp(dlg, parent ? parent + ';' + id : id), record, select,
        set(field, value) {
          if (!field || field.disabled || typeof field.setValue !== 'function') throw Error('TABLE_FORMAT_INVALID');
          field.setValue(value);
          if (field.getValue() !== value) throw Error('TABLE_FORMAT_INVALID');
        },
        resetFormat(record) {
          const panel = ctrl.FFormatPanelController, reset = () => record.set('DisplayFormat', '');
          if (typeof panel.GridUpdateContext === 'function') panel.GridUpdateContext(reset);
          else reset();
          ctrl.UpdateDisabledResetFormats?.();
        },
      }, patch, formatKeys);
      edited.set(patch.column, expected);
    } catch (error) {
      if (error.message !== 'TABLE_FORMAT_INVALID') throw error;
      return invalid;
    }
  }
  const expected = store.getRange().map(({ data }) => ({
    name: data.Name, visible: data.InGrid, width: q.reset_all_widths ? null : data.Width > 0 ? data.Width : null,
    display_format: q.reset_all_formats ? null : data.DisplayFormat || null, ...edited.get(data.Name),
  }));
  return { expected, unchanged: !requests.length && !q.order && !q.restore_order && !q.reset_all_widths && !q.reset_all_formats };
}
