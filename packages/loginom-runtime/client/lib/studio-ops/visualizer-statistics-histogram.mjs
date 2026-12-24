export function statisticsHistogram(ctx, state) {
  const {rt, q, step, arg, component, control, prepare, task, base} = ctx;
  const {matrix, grid, axisRows, displayedRows, fieldForColumn} = state;
  const button = component('btnShowHistogram');
  const panel = component('pnlSideHistogram');
  const histogramGrid = component('grdHistogram');
  const store = histogramGrid?.getStore?.();
  const shown = button?.pressed === true;
  const field = matrix.selected_field;
  const target = q.field ?? field;
  const own = prepare.statisticsHistogram;
  const bounds = {
    lower: ['chkBottomBound', 'fcBottomBound'],
    upper: ['chkUpperBound', 'fcUpperBound'],
  };
  const settingIds = {include_null: 'chkIncludeNullValue', intervals: 'fldIntervalCount'};
  const fieldControl = name => {
    const cmp = component(name);
    return cmp?.el?.dom?.closest('.x-hidden-offsets') ? null : cmp;
  };
  const disabled = cmp => cmp?.isDisabled?.() || cmp?.disabled === true;
  const boundField = key => {
    const [, name] = bounds[key];
    return fieldControl(name + ';num') ?? fieldControl(name + ';Int64Field');
  };
  const enabledBoundField = key => disabled(fieldControl(bounds[key][1])) ? null : boundField(key);
  const get = name => fieldControl(name)?.getValue?.() ?? null;
  const params = () => {
    if (fieldControl('cntDiscreteParams') && fieldControl('chkIncludeNullValue')) {
      return {type: 'discrete', include_null: get('chkIncludeNullValue')};
    }
    if (!fieldControl('cntContinuousParams')) return {type: null};
    const lower = get(bounds.lower[0]), upper = get(bounds.upper[0]);
    const slider = get('sldBottomUpperBounds');
    return {type: 'continuous', lower: lower === true ? boundField('lower')?.getValue?.() ?? null : null,
      upper: upper === true ? boundField('upper')?.getValue?.() ?? null : null, intervals: get('fldIntervalCount'),
      slider: Array.isArray(slider) ? slider : null};
  };
  const scalar = value => typeof value === 'bigint' ? String(value)
    : typeof value === 'number' && !Number.isFinite(value) ? String(value) : value ?? null;
  const signature = candidate => {
    const record = !candidate?.isBufferedStore || candidate.rangeCached?.(0, 0)
      ? candidate?.getAt?.(0) ?? null : null;
    const data = record?.data;
    return {store: candidate, loadCount: candidate?.loadCount, total: candidate?.getTotalCount?.(), record,
      first: data ? [data.Index, data.Mark, data.CountOf, data.IsNull].map(scalar) : null};
  };
  const stamp = () => signature(store ?? base.Items?.grdHistogram?.getStore?.());
  const stale = before => {
    if (!before?.store) return false;
    const now = stamp();
    if (before.store !== now.store || before.loadCount !== now.loadCount || before.total !== now.total) return false;
    if (!own.shown && (own.before?.total ?? 0) === 0 && now.total === 0 && !now.store?.isLoading?.()) return false;
    if (before.first !== null && now.first !== null && before.record !== now.record) return false;
    if (before.first === null && now.first !== null) return false;
    return now.first === null || JSON.stringify(before.first) === JSON.stringify(now.first);
  };
  const columnIds = {Index: 'colHistogramIndex', Mark: 'colHistogramMark',
    CountOf: 'colHistogramCount', Percentage: 'colHistogramPercentage'};
  const columns = histogramGrid?.getColumnManager?.()?.getColumns?.() ?? [];
  const columnFor = key => columns.find(column =>
    column.getItemId?.() === columnIds[key] || column.dataIndex === key);
  const sorters = () => store?.getSorters?.()?.getRange?.() ?? [];
  const sorterFor = column => sorters().find(sorter => sorter.getProperty?.() === (column?.getSortParam?.() ?? column?.dataIndex));
  const hidden = column => column.isHidden?.() ?? column.hidden === true;
  if (step === 'histogram_target') {
    if (!button || typeof button.pressed !== 'boolean') return null;
    if (q.show !== false && q.field && !matrix.shown_fields.includes(q.field)) {
      return {refusal: 'STATISTICS_FIELD_NOT_SHOWN'};
    }
    prepare.statisticsHistogram = {
      operation: task.operationId, base, field, target, shown, before: stamp(), requested: null,
    };
    return {field, target, shown, hasField: matrix.shown_fields.includes(field)};
  }
  if (own?.operation !== task.operationId || own.base !== base) return null;
  if (step === 'histogram_select') {
    if (field === target) return {done: true};
    if (!matrix.shown_fields.includes(target)) return null;
    const columns = grid.getColumnManager().getColumns().filter(column => column.hidden !== true);
    const transposed = matrix.orientation === 'rows';
    const column = transposed ? columns.find(column => fieldForColumn(column.dataIndex) === target)
      : columns.find(column => ['DisplayName', 'fpDisplayName'].includes(column.dataIndex));
    const record = transposed ? axisRows.items[0] : displayedRows[matrix.shown_fields.indexOf(target)];
    if (!column || !record) return null;
    const part = column.getView?.() ?? grid.lockedGrid?.getView?.() ?? grid.getView?.();
    const renderedCell = candidate => candidate?.getNode?.(record)
      ? candidate.getCell?.(record, column, true) : null;
    const cell = renderedCell(part) ?? renderedCell(grid.normalGrid?.getView?.());
    const point = rt.hitPoint(cell?.dom ?? cell);
    if (!point) grid.ensureVisible?.(record, {column, select: false, focus: false});
    return point;
  }
  if (step === 'histogram_selected') return field === own.target && matrix.shown_fields.includes(field);
  if (step === 'histogram_clear_header' || step === 'histogram_clear_menu' || step === 'histogram_clear_item') {
    const column = columnFor(q.sort.key);
    if (!shown || !panel || field !== own.target || !column || !store || !sorterFor(column)) return null;
    if (step !== 'histogram_clear_item') {
      const el = column.el?.dom;
      if (!rt.visible(el) || !histogramGrid.el.dom.contains(el)) return null;
      if (step === 'histogram_clear_header') return rt.hitPoint(el);
      const trigger = ctx.find(el, 'HeaderTrg') ?? rt.one(rt.all('.x-column-header-trigger', el));
      const point = rt.hitPoint(trigger);
      if (point) own.sortedFrom = stamp();
      return point;
    }
    const header = column.getOwnerHeaderCt?.() ?? histogramGrid.headerCt;
    const headerMenu = header?.getMenu?.();
    const menu = rt.visible(headerMenu?.el?.dom) ? headerMenu : null;
    const overlay = ctx.overlays();
    const suffix = `;${columnIds[q.sort.key]};mn`;
    const menuRoot = menu?.el?.dom ?? overlay.menus.find(el => el.getAttribute('data-tid')?.endsWith(suffix));
    if (!menuRoot || overlay.dialogs.length || overlay.blockingMasks.length
      || overlay.menus.some(el => el !== menuRoot)) return null;
    const item = menu?.getComponent?.('clearItem') ?? rt.native(ctx.find(menuRoot, 'clearItem'));
    return item && !item.isDisabled?.() ? rt.hitPoint(item.el?.dom) : null;
  }
  if (step === 'histogram_layout' || step === 'histogram_layout_apply' || step === 'histogram_layout_ready') {
    if (!shown || !panel || field !== own.target || !matrix.shown_fields.includes(field) || !store || store.isLoading?.()) return null;
    const column = q.sort ? columnFor(q.sort.key) : null;
    const percent = columnFor('Percentage');
    const clear = q.sort?.direction === 'clear';
    const direction = q.sort?.direction.toUpperCase();
    const sortChanged = q.sort ? clear ? Boolean(sorterFor(column)) : sorterFor(column)?.getDirection?.() !== direction : false;
    const percentChanged = q.percentage !== undefined && percent ? hidden(percent) === q.percentage : false;
    if (q.sort && (!column || !clear && typeof column.sort !== 'function' || column.sortable === false)
      || q.percentage !== undefined && (!percent || typeof percent.setHidden !== 'function')) {
      return {refusal: 'STATISTICS_HISTOGRAM_LAYOUT_UNAVAILABLE'};
    }
    if (step === 'histogram_layout') return {changed: Boolean(sortChanged || percentChanged), clear: clear && sortChanged,
      native: !clear && sortChanged || percentChanged};
    if (step === 'histogram_layout_apply') {
      if (sortChanged && !clear) {
        own.sortedFrom = stamp();
        column.sort(direction);
      }
      if (percentChanged) percent.setHidden(!q.percentage);
      return true;
    }
    return !sortChanged && !percentChanged && (!own.sortedFrom || !stale(own.sortedFrom)) ? {ready: true} : null;
  }
  if (step === 'histogram_settings') {
    if (!shown || !panel || field !== own.target || !matrix.shown_fields.includes(field) || store?.isLoading?.()) return null;
    if (!own.shown && (own.before?.total ?? 0) === 0
      && (control('btnModifyOk') || control('btnModifyCancel'))) return null;
    const settings = params();
    if (own.field !== field && settings.type !== null && stale(own.before)) return null;
    return settings;
  }
  if (step === 'histogram_setting' || step === 'histogram_setting_matches') {
    if (!shown || !panel || field !== own.target || !matrix.shown_fields.includes(field)) return null;
    const {key, value, part} = arg;
    const bound = bounds[key];
    const cmp = bound && part === 'input' ? enabledBoundField(key) : fieldControl(bound?.[0] ?? settingIds[key]);
    if (!cmp || part === 'input' && disabled(cmp)) return null;
    const expected = bound && part === 'check' ? value !== null : value;
    if (cmp.getValue?.() === expected) return {done: true};
    if (step === 'histogram_setting_matches') return null;
    if (part === 'check') return rt.hitPoint(cmp.displayEl?.dom
      ?? ctx.find(cmp.el.dom, 'DisplayEl') ?? cmp.el.dom);
    return rt.hitPoint(cmp.inputEl?.dom);
  }
  if (step === 'histogram_settled') {
    if (!shown || !panel || field !== own.target || !matrix.shown_fields.includes(field) || store?.isLoading?.()) return null;
    const settings = params();
    return !control('btnModifyOk') && !control('btnModifyCancel')
      && Object.keys(arg).filter(key => key !== 'slider').every(key => arg[key] === settings[key]);
  }
  if (step === 'histogram_validation') {
    const settings = params();
    const inputs = [...Object.keys(bounds).map(enabledBoundField), fieldControl(settingIds.intervals)];
    const errors = inputs.flatMap(cmp => cmp && !disabled(cmp) ? cmp.getErrors?.() ?? [] : []);
    return {settings, errors};
  }

  if (step !== 'histogram_rows') return null;
  if (q.show === false && shown || q.show !== false && !shown) return null;
  const offset = q.histogram_offset;
  const result = (status, total = 0, rows = []) => ({histogram: {
    status, field: status === 'hidden' || status === 'no_selection' ? null : field,
    offset, total, next_offset: offset + rows.length < total ? offset + rows.length : null, rows,
    settings: shown && panel && field ? params() : null,
    columns: columns.filter(column => typeof column.dataIndex === 'string')
      .map(column => ({key: column.dataIndex, hidden: hidden(column), sort: sorterFor(column)?.getDirection?.()
        ?? column.sortState ?? null})),
  }});
  if (!shown || !field || !matrix.shown_fields.includes(field)) {
    if (offset > 0) return {refusal: 'STATISTICS_OFFSET_OUT_OF_RANGE'};
    return result(shown ? 'no_selection' : 'hidden');
  }
  if (!panel || field !== own.target || !store || store.isLoading?.()) return null;
  // BufferedStore can have the requested page cached while isLoaded() is false.
  if (!store.isBufferedStore && store.isLoaded?.() === false) return null;
  const total = store.getTotalCount?.();
  if (!Number.isSafeInteger(total) || total < 0 || !total && store.isLoaded?.() !== true) return null;
  if (own.field !== field && stale(own.before)) return null;
  if (offset > total) return {refusal: 'STATISTICS_OFFSET_OUT_OF_RANGE'};
  const size = Math.min(q.max_bins, total - offset);
  const end = offset + size - 1;
  if (size && store.isBufferedStore && !store.rangeCached?.(offset, end)) {
    if (own.requested?.store !== store || own.requested?.offset !== offset) {
      own.requested = {store, offset};
      try { store.getRange(offset, end); } catch { return null; }
    }
    return null;
  }
  const rows = [];
  for (let i = offset; i <= end; i++) {
    const record = store.getAt?.(i)?.data;
    if (!record || !['Index', 'Mark', 'IsNull', 'Weight', 'CountOf', 'Percentage'].every(key => Object.hasOwn(record, key))
      || typeof record.IsNull !== 'boolean') return null;
    rows.push(Object.fromEntries(['Index', 'Mark', 'IsNull', 'Weight', 'CountOf', 'Percentage']
      .map(key => [key, scalar(record[key])])));
  }
  return result('ready', total, rows);
}

export async function inspectStatisticsHistogram(q, wait, click, mouse, page, markEffect, setDraftPending) {
  const initial = await wait('histogram_target');
  if (initial.refusal) return initial;
  if (q.show !== false && initial.target && initial.target !== initial.field) {
    const point = await wait('histogram_select');
    if (!point.done) await mouse(point);
    await wait('histogram_selected');
  }
  if (initial.shown !== (q.show !== false)) await click('control', 'btnShowHistogram', true);
  let edit;
  if (q.settings) {
    const before = await wait('histogram_settings');
    const entries = Object.entries(q.settings);
    if (before.type === null || entries.some(([name]) => !Object.hasOwn(before, name))) {
      return {refusal: 'STATISTICS_HISTOGRAM_SETTING_UNAVAILABLE'};
    }
    for (const [key, value] of entries) {
      if (key !== 'intervals') {
        const check = {key, value, part: 'check'};
        const point = await wait('histogram_setting', check);
        if (!point.done) {
          setDraftPending(true);
          await mouse(point);
          await wait('histogram_setting_matches', check);
        }
      }
      if (key === 'include_null' || key !== 'intervals' && value === null) continue;
      const input = {key, value, part: 'input'};
      const point = await wait('histogram_setting', input);
      if (point.done) continue;
      await mouse(point);
      await page.keyboard.press('ControlOrMeta+a');
      setDraftPending(true);
      if (value === null) await page.keyboard.press('Backspace');
      else await page.keyboard.insertText(String(value).replace('.', ','));
      await page.keyboard.press('Tab');
      await wait('histogram_setting_matches', input);
    }
    const {settings, errors} = await wait('histogram_validation');
    if (settings.lower != null && settings.upper != null && settings.lower > settings.upper) {
      errors.push('Минимум больше максимума');
    }
    const cancel = q.cancel || errors.length > 0;
    const changed = entries.some(([key]) => before[key] !== settings[key]);
    if (changed) await click('control', cancel ? 'btnModifyCancel' : 'btnModifyOk', !cancel);
    const expected = cancel ? before : settings;
    if (await wait('histogram_settled', expected) !== true) throw Error('Histogram settings unconfirmed');
    setDraftPending(false);
    edit = {outcome: errors.length ? 'invalid' : cancel ? 'cancelled' : 'applied', errors};
  }
  if (q.sort || q.percentage !== undefined) {
    const plan = await wait('histogram_layout');
    if (plan.refusal) return plan;
    if (plan.changed) {
      if (plan.clear) {
        const header = await wait('histogram_clear_header');
        await page.mouse.move(header.x, header.y);
        const menuPoint = await wait('histogram_clear_menu');
        setDraftPending(true);
        await mouse(menuPoint);
        await click('histogram_clear_item', null, true);
      }
      if (plan.native) {
        markEffect();
        await wait('histogram_layout_apply');
      }
      const verified = await wait('histogram_layout_ready');
      if (verified.refusal) return verified;
      if (plan.clear) setDraftPending(false);
    }
  }
  const result = await wait('histogram_rows');
  return edit && result.histogram ? {...result, histogram: {...result.histogram, edit}} : result;
}
