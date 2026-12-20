export function statisticsSelector({rt, q, step, arg, find, overlays, form}) {
  const {all, one, native, hitPoint, readCompleteStoreRows} = rt;
  const tid = el => el.getAttribute('data-tid');
  const dialog = one(all('[data-tid]').filter(el => /(?:^|;)ModalWindow_RecordsSelector(?:-\d+)?$/.test(tid(el))),
    'Statistics selector');
  const overlay = dialog && overlays(dialog);
  if (!dialog || overlay.foreignDialogs.length || overlay.menus.length || overlay.errorDialogs.length
    || overlay.blockingMasks.some(mask => mask !== form || !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))) {
    return null;
  }
  const grid = native(find(dialog, 'RecordsSelector;grdRecords'));
  const store = grid?.getStore?.();
  const data = store?.getData?.();
  const filtered = Boolean(store?.isFiltered?.());
  const source = filtered ? data?.getSource?.()?.items : null;
  const members = new Set(source);
  const complete = filtered ? Array.isArray(source) && !store.isLoading()
    && Array.isArray(data.items) && data.items.length === store.getCount()
    && data.items.every(record => members.has(record))
    : readCompleteStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER}).complete;
  if (!complete) return null;
  const name = record => q.selector === 'fields' ? record.data.Name : record.data.EnumOrd;
  const allRecords = source ?? data.items;
  const records = allRecords.map(record => ({
    key: name(record),
    label: record.data.EnumItemDesctiption ?? record.data.DisplayName ?? record.data.Label ?? null,
    visible: record.data.Visible,
    ...(Number.isInteger(record.data.DataType) ? {type: record.data.DataType} : {}),
    ...(Number.isInteger(record.data.DataKind) ? {kind: record.data.DataKind} : {}),
  }));
  if (new Set(records.map(record => record.key)).size !== records.length
    || records.some(({key, visible}) => typeof visible !== 'boolean'
      || (q.selector === 'fields' ? typeof key !== 'string' || !key
        : !Number.isInteger(key) || key < 0 || key > 16))
    || q.selector === 'indicators' && records.length !== 17) return null;
  const filter = native(find(dialog, 'txtFilterField'));
  if (step === 'selector_state' || step === 'selector_filtered') {
    const search = filter?.getValue?.() ?? '';
    if (step === 'selector_filtered') {
      const labelFilters = store.getFilters?.()?.getRange?.()?.filter(candidate => {
        const property = candidate.getProperty?.();
        return property === 'DisplayName' || q.selector === 'indicators' && property === 'EnumItemDesctiption';
      });
      const applied = labelFilters?.[0];
      if (!filtered || search !== arg || labelFilters?.length !== 1
        || applied.getDisabled?.() !== false || applied.getValue?.() !== arg) return null;
    }
    return {records, visible_keys: data.items.map(name), search};
  }
  if (step === 'selector_button') return hitPoint(find(dialog, arg));
  if (step === 'selector_filter') return hitPoint(filter?.inputEl?.dom);
  if (step === 'selector_bulk') {
    const column = find(dialog, 'colSelectFlag');
    const header = column && one(all('.x-column-header-inner', column));
    return hitPoint(header);
  }
  if (step === 'selector_toggle') {
    const record = data.items.find(row => name(row) === arg.key);
    if (!record) return null;
    if (record.data.Visible === arg.visible) return {done: true};
    const cell = find(dialog, 'colSelectFlag_' + String(arg.key));
    if (!cell) {
      grid.ensureVisible?.(record);
      return null;
    }
    const check = one(all('.x-grid-checkcolumn', cell)) ?? cell;
    if (check.classList.contains('x-grid-checkcolumn-checked') !== record.data.Visible) return null;
    return hitPoint(check);
  }
  return null;
}

export async function changeStatisticsSelection(q, wait, click, mouse, page, setDraftPending = () => {}) {
  const opener = q.selector === 'fields' ? 'btnShowTuneColumns' : 'btnShowTuneStatistics';
  const open = () => click('control', opener);
  const edit = point => {
    if (q.decision === 'cancel') setDraftPending(true);
    return mouse(point);
  };
  const close = async (id, effect = false) => {
    await click('selector_button', id, effect);
    await wait('snapshot');
  };
  await open();
  const before = await wait('selector_state');
  const requested = [...(q.select ?? []), ...(q.deselect ?? [])];
  if (requested.some(key => !before.records.some(record => record.key === key))) {
    await close('btnCancel');
    return {refusal: 'STATISTICS_SELECTOR_KEY_UNAVAILABLE'};
  }
  let scope = before;
  if (q.search !== undefined) {
    await click('selector_filter');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(q.search);
    scope = await wait('selector_filtered', q.search);
  }
  const visible = new Set(scope.visible_keys);
  const scopeSize = q.search !== undefined ? visible.size : before.records.length;
  if (q.selector_offset > scopeSize) {
    await close('btnCancel');
    return {refusal: 'STATISTICS_OFFSET_OUT_OF_RANGE'};
  }
  if (requested.some(key => !visible.has(key))) {
    await close('btnCancel');
    return {refusal: 'STATISTICS_SELECTOR_KEY_FILTERED'};
  }
  if (q.select_all !== undefined && scope.records.some(record =>
    visible.has(record.key) && record.visible !== q.select_all)) {
    const keys = scope.visible_keys;
    const hidden = scope.records.filter(record => !visible.has(record.key))
      .map(record => [record.key, record.visible]);
    const target = scope.records.some(record => visible.has(record.key) && record.visible === q.select_all)
      ? undefined : q.select_all;
    await edit(await wait('selector_bulk'));
    const {checked} = await wait('selector_bulk_settled', {keys, hidden, target});
    if (checked !== q.select_all) {
      await click('selector_bulk');
      await wait('selector_bulk_settled', {keys, hidden, target: q.select_all});
    }
  }
  const plan = [...(q.select ?? []).map(key => [key, true]), ...(q.deselect ?? []).map(key => [key, false])];
  for (const [key, visible] of plan) {
    const point = await wait('selector_toggle', {key, visible});
    if (!point.done) await edit(point);
    await wait('selector_matches', [[key, visible]]);
  }
  const draft = await wait('selector_state');
  if (q.select_all !== undefined) {
    const flags = new Map(draft.records.map(record => [record.key, record.visible]));
    if (flags.size !== before.records.length || before.records.some(record =>
      flags.get(record.key) !== (visible.has(record.key) ? q.select_all : record.visible))) {
      await close('btnCancel');
      throw Error('Statistics bulk selection differs from the requested scope');
    }
  }
  const apply = q.decision === 'apply';
  const expected = apply ? draft.records : before.records;
  await close(apply ? 'btnApply' : 'btnCancel', apply);
  if (q.decision !== 'inspect') {
    await open();
    const actual = await wait('selector_state');
    await close('btnCancel');
    if (actual.search || JSON.stringify(actual.records) !== JSON.stringify(expected)) {
      throw Error('Statistics selector readback does not match');
    }
    if (q.decision === 'cancel') setDraftPending(false);
  }
  const records = (q.decision === 'inspect' || q.search !== undefined
    ? expected.filter(record => visible.has(record.key)) : expected);
  const offset = q.selector_offset;
  const window = records.slice(offset, offset + q.max_fields);
  return {
    selection: {selector: q.selector, outcome: apply ? 'applied' : q.decision === 'cancel' ? 'cancelled' : 'inspected',
      total: records.length, offset, next_offset: offset + window.length < records.length ? offset + window.length : null,
      records: window},
    expected: q.decision === 'inspect' ? null : expected.filter(record => record.visible).map(record => record.key),
    flags: expected.map(({key, visible}) => [key, visible]),
  };
}
