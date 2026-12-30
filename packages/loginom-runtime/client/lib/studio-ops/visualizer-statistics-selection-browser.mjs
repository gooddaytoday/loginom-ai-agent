export function statisticsSelectionSurface(rt, payload, statisticsSurface, viewContext, select, readMatrix, indicators) {
  const {task, step} = payload;
  const {prepare, model} = rt.requireSession({allowNested: true});
  const q = task.parameters;
  const port = prepare.statisticsTarget?.output.FGuid;
  if (!port || model?.FActiveViewGuid !== q.view_guid) {
    return step === 'before' ? {refusal: 'STATISTICS_OPEN_VIEW_REQUIRED'} : null;
  }
  return statisticsSurface(rt, {...payload, port, view: q.view_guid}, ctx => select({
    ...ctx, ...payload, port, prepare, readMatrix, indicators,
  }), (runtime, input) => ({...viewContext(runtime, input), root: input.root, form: input.form}));
}

export function selectStatistics(ctx) {
  const {rt, q, task, step, arg, prepare, port, root, form, base, clear, control, readMatrix, indicators} = ctx;
  const {all, one, native, hitPoint, visible, classifyOverlays, readCompleteStoreRows} = rt;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const fields = q.selector === 'fields';
  const selectorId = fields ? 'btnShowTuneColumns' : 'btnShowTuneStatistics';
  const nativeFields = () => readCompleteStoreRows(base.FStatisticsStore, {maxItems: Number.MAX_SAFE_INTEGER});
  const fieldKey = data => data?.Name ?? data?.fpName;
  let state = prepare.statisticsSelection;

  if (step === 'before') {
    if (!clear()) return null;
    const source = nativeFields();
    if (!source.complete) return null;
    state = {id: task.operationId, root, port, keys: fields
      ? source.items.map(record => fieldKey(record.data)) : indicators.map((_, i) => i)};
    prepare.statisticsSelection = state;
    return snapshot();
  }
  if (state?.id !== task.operationId || state.root !== root || state.port !== port) return null;
  if (step === 'recover') {
    return clear() && state.request === JSON.stringify(q) ? state.result : null;
  }
  if (step === 'remember') {
    if (!clear() || state.opening) return null;
    state.request = JSON.stringify(q);
    state.result = arg;
    delete state.baseline;
    return true;
  }
  if (step === 'after') return clear() && !state.opening ? snapshot() : null;
  if (step === 'open') {
    if (!clear() || state.opening) return null;
    const point = control(selectorId);
    if (point) state.opening = true;
    return point;
  }
  if (!state.opening) return null;
  if (step === 'closed') {
    if (!state.dialog || visible(state.dialog) || !clear()) return null;
    state.opening = false;
    state.dialog = null;
    return true;
  }

  const ownedTid = el => /(?:^|;)ModalWindow_RecordsSelector(?:-\d+)?$/.test(tid(el))
    && (!tid(el).includes(';') || tid(el).startsWith(tid(root) + ';') || tid(el).startsWith(tid(form) + ';'));
  const {dialogs, masks} = classifyOverlays();
  const dialog = state.dialog ?? (dialogs.length === 1 && ownedTid(dialogs[0]) ? dialogs[0] : null);
  const dialogCmp = native(dialog);
  if (!visible(dialog) || !dialogCmp || !ownedTid(dialog)) return null;
  const maskSelector = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
  const ownedWizard = [root, form].find(el => el.matches(maskSelector)
    && !all('.bg-mask-text', el).some(message => rt.text(message)));
  // The shared classifier can also allow a backdrop by parent. Require its usual modal check here.
  const hasLocalBackdrop = ownedWizard && masks.some(mask => mask.parentElement === ownedWizard && mask.matches('.x-mask'));
  if (hasLocalBackdrop && classifyOverlays({expectedModal: dialog}).blockingMasks.some(mask => mask !== ownedWizard)) {
    return null;
  }
  const overlays = classifyOverlays({expectedModal: dialog, ownedWizard});
  if (overlays.hasBlockingOverlay || overlays.errorDialogs.length || all('.bg-mask-slow').length) return null;
  state.dialog = dialog;
  const tagged = (scope, suffix) => one(all('[data-tid]', scope).filter(el => tid(el).endsWith(';' + suffix)), suffix);
  if (step === 'cancel') {
    const button = tagged(dialog, arg === 'close' ? 'close' : 'btnCancel');
    const point = hitPoint(button);
    if (point || arg !== 'verification') return point;
    const buttonCmp = native(button);
    if (!buttonCmp || buttonCmp.disabled || buttonCmp.isDisabled?.() || button.disabled
      || button.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    const {x, y, width, height} = button.getBoundingClientRect();
    const offscreen = width > 0 && height > 0
      && (x + width <= 0 || y + height <= 0 || x >= globalThis.innerWidth || y >= globalThis.innerHeight);
    const manager = dialogCmp.zIndexManager ?? globalThis.Ext?.WindowManager;
    // STAT-35 can put Cancel below the viewport after applying Minimum.
    return offscreen && dialogs.length === 1 && dialogs[0] === dialog && manager?.getActive?.() === dialogCmp
      ? {escape: true} : null;
  }

  const gridElement = tagged(dialog, 'RecordsSelector;grdRecords');
  const grid = native(gridElement);
  const store = grid?.getStore?.();
  const search = native(tagged(dialog, 'txtFilterField'));
  if (!store || search?.getValue?.()) return null;
  const {complete, items: loaded, reason} = readCompleteStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER});
  let items = loaded;
  if (!complete) {
    // RecordsSelector can fill a local store via setData. Exact key coverage below also checks this range.
    if (reason !== 'store_not_loaded') return null;
    items = store.getRange?.();
    if (!Array.isArray(items) || items.length !== store.getCount?.() || store.getTotalCount?.() > items.length) return null;
  }

  const catalog = items.map(({data}) => fields ? {
    key: data?.Name, label: data?.DisplayName ?? data?.Name,
    data_type: data?.DataType ?? null, data_kind: data?.DataKind ?? null, selected: data?.Visible,
  } : {key: data?.EnumOrd, label: data?.EnumItemDesctiption, selected: data?.Visible});
  const byKey = new Map(catalog.map((row, i) => [String(row.key), i]));
  if (byKey.size !== catalog.length || catalog.length !== state.keys.length
    || state.keys.some(key => !byKey.has(String(key))) || catalog.some(row =>
      (fields ? typeof row.key !== 'string' || row.key === '' : !Number.isInteger(row.key))
      || typeof row.selected !== 'boolean' || typeof row.label !== 'string')) {
    return {refusal: 'STATISTICS_SELECTOR_CATALOG_INVALID'};
  }
  const flags = new Map();
  for (const cell of all('[data-tid]', gridElement)) {
    const tag = tid(cell);
    const labelPrefix = ';colLabel_';
    const labelOffset = tag.indexOf(labelPrefix);
    if (fields && labelOffset >= 0) {
      const row = catalog[byKey.get(tag.slice(labelOffset + labelPrefix.length))];
      if (row) row.label = rt.text(cell) || row.label;
    }
    const prefix = ';colSelectFlag_';
    const offset = tag.indexOf(prefix);
    if (offset < 0) continue;
    const key = tag.slice(offset + prefix.length);
    if (!byKey.has(key)) continue;
    const checkbox = cell.matches('.x-grid-checkcolumn') ? cell : cell.querySelector('.x-grid-checkcolumn');
    if (!checkbox || flags.has(key)
      || checkbox.classList.contains('x-grid-checkcolumn-checked') !== catalog[byKey.get(key)].selected) {
      return null;
    }
    flags.set(key, checkbox);
  }
  if (step === 'catalog') return catalog;
  if (step === 'apply') {
    const wanted = new Set(arg);
    if (catalog.some(row => row.selected !== wanted.has(row.key))) return null;
    return hitPoint(tagged(dialog, 'btnApply'));
  }
  const index = byKey.get(String(arg.key));
  if (index === undefined) return {refusal: 'STATISTICS_SELECTOR_CATALOG_INVALID'};
  if (step === 'confirmed') return catalog[index].selected === arg.selected;
  if (catalog[index].selected === arg.selected) return null;
  const point = hitPoint(flags.get(String(arg.key)));
  if (point) return point;
  grid.ensureVisible?.(items[index]);
  return null;

  function snapshot() {
    const full = Boolean(q.cancel_with);
    const result = readMatrix({...ctx, q: {...q, field_offset: 0,
      max_fields: full ? Number.MAX_SAFE_INTEGER : 10}}, indicators);
    if (!result?.matrix || result.matrix.row_count == null) return null;
    const matrix = result.matrix;
    if (full) {
      const signature = JSON.stringify([matrix.orientation, matrix.row_count, matrix.shown_fields, matrix.visible_indicators,
        matrix.fields.map(row => row.indicators.map(cell => [cell.status, cell.value, cell.text]))]);
      if (step === 'before') state.baseline = signature;
      result.matrix_unchanged = state.baseline === signature;
      matrix.fields = matrix.fields.slice(0, 10);
      matrix.next_offset = matrix.fields.length < matrix.total ? matrix.fields.length : null;
    }
    return {port_guid: port, ...result};
  }
}
