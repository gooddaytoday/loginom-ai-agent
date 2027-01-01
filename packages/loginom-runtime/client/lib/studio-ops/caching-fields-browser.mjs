export async function cachingFieldsSurface(rt, q, canvasSurface, labels, maxUsageType, maxFields) {
  const {prep, active, workflow, model, app, prefix} = rt.requireSession({writable:true, allowNested:true});
  const base = prefix + ';WizrdMCF';
  const wizards = rt.all('[data-tid]').filter(el => el.getAttribute('data-tid').endsWith(';WizrdMCF'));
  const root = rt.one(wizards, 'visible setup wizard');
  const overlays = rt.classifyOverlays({prep});
  const message = (owner, tid) => {
    const el = rt.inside(owner, tid);
    return el?.innerText?.replace(/\s+/g, ' ').trim() ?? rt.text(el);
  };
  const point = (owner, tid) => {
    const el = rt.inside(owner, tid);
    return rt.native(el) ? rt.hitPoint(el) : null;
  };

  if (active === workflow) {
    if (q.kind === 'opening' && !root && overlays.dialogs.length === 1) {
      const [dialog] = overlays.dialogs;
      if (message(dialog, 'msgbox;cnt;cnt;cmp') ===
        'Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?' &&
        message(dialog, 'msgbox;tlb;cancel') === 'Нет' &&
        !rt.classifyOverlays({prep, expectedModal:dialog}).hasBlockingOverlay) {
        const cancel = point(dialog, 'msgbox;tlb;cancel');
        return cancel ? {stage:'deactivation', point:cancel} : null;
      }
    }
    if (root || !['graph', 'closed', 'closing'].includes(q.kind)) return null;
    const state = canvasSurface(rt, {writable:true});
    if (state?.view !== 'graph') return null;
    const node = rt.one((model.FDiagram?.FNodes?.FCollection ?? []).filter(n => n.FGuid === q.nodeId), 'graph node');
    rt.need(node?.data && node.FCell && node.FRunning === false &&
      node.FIconCls === 'bg-vendor-icon-reformcolumns', 'Select one idle Parameters of Fields node');
    if ((q.kind === 'closed' || q.kind === 'closing') && node.FLocked) return null;
    rt.need(!node.FLocked, 'Select one idle Parameters of Fields node');
    const status = await node.data.Status;
    const current = rt.requireSession({writable:true});
    rt.need(current.model === model && Number.isInteger(status) && status >= 0 && status < 4,
      'The original node must be inactive');
    const selection = state.graph.getSelectionCells();
    const viewport = [state.graph.view?.scale, state.graph.view?.translate?.x, state.graph.view?.translate?.y,
      state.canvas.scrollLeft, state.canvas.scrollTop];
    rt.need(viewport.every(Number.isFinite), 'The original graph viewport is unavailable');
    if (q.kind !== 'graph') return {viewport, status};
    rt.need(selection.length === 1 && selection[0] === node.FCell, 'Select only the requested node on the graph');
    return {viewport, status, point:state.point('btnSetup')};
  }

  rt.need(q.kind !== 'graph', 'Return to the scenario graph and close any open wizard first');
  const tree = active?.ParentNode;
  // Studio can detach the wizard model before the workflow becomes active.
  const returningToGraph = !root && (q.kind === 'closed' || q.kind === 'closing');
  rt.need(active instanceof app.WizardTreeNode && tree?.FGuid === q.nodeId && tree.ParentNode === workflow &&
    tree.FModelNode && (returningToGraph || tree.FModelNode === model?.FModelNode),
    'The visible wizard belongs to another node');
  if (!root) return null;
  rt.need(root.getAttribute('data-tid') === base && model.FView?.el?.dom === root && rt.native(root) &&
    (!q.rootId || root.id === q.rootId), 'The opened wizard owner changed');

  const inputTid = base + ';TuneDataSourceInputPortWizard';
  const fieldTid = base + ';ReformColumnsWizard';
  const onInputPage = () => {
    const title = rt.inside(root, base + ';cardWizardPanel;p.h;p.t');
    return (title?.getAttribute('title') || rt.text(title)) === 'Настройка входных столбцов';
  };
  const inputHeaderMask = mask => {
    const header = mask.parentElement;
    const tid = header?.getAttribute('data-tid');
    return [inputTid + ';colDelete', inputTid + ';colTargetDelete'].includes(tid) &&
      root.contains(header) && rt.native(header)?.disabled === true &&
      mask.matches('.x-mask.x-border-box') && !rt.text(mask) &&
      !rt.all('.x-mask-msg,.bg-mask-message,[role="dialog"]', mask).length;
  };
  if (q.kind === 'closing') {
    if (overlays.dialogs.length !== 1 || overlays.menus.length) return null;
    const [dialog] = overlays.dialogs;
    const overlay = rt.classifyOverlays({prep, ownedWizard:root, expectedModal:dialog});
    // The disabled input headers stay masked behind the discard confirmation.
    if (overlay.blockingMasks.some(mask => !inputHeaderMask(mask))) return null;
    const question = message(dialog, 'msgbox;cnt;cnt') || message(dialog, 'msgbox;cnt;cnt;cmp');
    const yesButton = rt.inside(dialog, 'msgbox;tlb;yes');
    const yes = rt.text(yesButton) === 'Да' && rt.hitPoint(yesButton);
    return question === 'Вы действительно хотите закрыть мастер настройки?' && yes ? {confirm:yes} : null;
  }
  if (q.kind === 'closed') return null;

  const editorName = 'EditReformColumnDefForm';
  const editor = rt.one([...rt.exact(editorName), ...rt.exact(base + ';' + editorName)], 'field editor');
  const wantsEditor = ['editor', 'editor_picker', 'editor_option', 'editor_finish'].includes(q.kind);
  if (wantsEditor !== Boolean(editor)) return null;
  if (editor && q.editorId && editor.id !== q.editorId) throw Error('The opened field editor changed');
  const overlay = rt.classifyOverlays({prep, ownedWizard:root, expectedModal:editor ?? root});
  const foreignDialogs = overlay.foreignDialogs.filter(dialog => dialog !== root);
  // Studio leaves the owned input page masked behind this warning after Next.
  if (q.kind === 'opening' && q.afterInputNext && q.rootId && foreignDialogs.length) {
    const dialog = rt.one(foreignDialogs, 'input-column transition dialog');
    const heading = rt.inside(dialog, 'msgbox;p.h;p.t') ?? rt.one(rt.all('.x-title-text', dialog), 'dialog title');
    const body = rt.one(rt.all('.x-message-box-text', dialog), 'message text') ??
      rt.one(rt.all('.x-window-body', dialog), 'message body');
    const warning = body?.innerText?.replace(/\s+/g, ' ').trim();
    const buttons = rt.all('a.x-btn,button', dialog);
    rt.need(onInputPage() && !rt.inside(root, fieldTid) && !rt.inside(root, base + ';btnError') &&
      rt.native(dialog)?.$className === 'Ext.window.MessageBox' && rt.text(heading) === 'Loginom 7.4.2' &&
      warning === 'Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить?' &&
      buttons.length === 3 && rt.text(buttons[0]) === 'Удалить и продолжить' &&
      rt.text(buttons[1]) === 'Не удалять и продолжить' && rt.text(buttons[2]) === 'Отмена',
    'Unexpected dialog after advancing from input columns');
    if (overlay.menus.length || overlay.blockingMasks.length) return null;
    const cancel = rt.hitPoint(buttons[2]);
    return cancel ? {stage:'lost_links', point:cancel} : null;
  }
  if (rt.all('.bg-mask-message').some(mask => mask !== root || !editor)) return null;
  if (foreignDialogs.length || overlay.menus.length ||
    overlay.blockingMasks.some(mask => !inputHeaderMask(mask))) return null;
  if (q.kind === 'close') {
    const close = point(root, base + ';btnClose');
    return close ? {point:close} : null;
  }

  const fields = rt.inside(root, fieldTid);
  if (q.kind === 'opening') {
    if (fields) return {stage:'fields', rootId:root.id};
    if (!onInputPage()) return null;
    const input = rt.native(rt.inside(root, inputTid + ';grdTargetColumns'));
    const store = input?.getStore?.();
    const inputRows = rt.readCompleteStoreRows(store, {maxItems:maxFields});
    if (exceedsFieldLimit(store, inputRows)) return {stage:'field_limit', rootId:root.id};
    if (!inputRows.complete || !inputRows.items.length) return null;
    const next = point(root, base + ';btnNext');
    return next ? {stage:'input', rootId:root.id, point:next} : null;
  }
  if (q.kind === 'advance' || q.kind === 'done') {
    const done = rt.inside(root, base + ';DoneWizard');
    const output = rt.inside(root, base + ';DerivedDataSourceMappingEngineOutputPortWizard');
    if (q.kind === 'done') {
      const finish = done && !fields && !output && point(root, base + ';btnDone');
      return finish ? {point:finish} : null;
    }
    const error = rt.inside(root, base + ';btnError');
    const next = !done && (fields || output) && !error && point(root, base + ';btnNext');
    return done ? {stage:'done'} : next ? {stage:fields ? 'fields' : 'output', point:next} : null;
  }
  if (!fields) return null;

  const modeTid = fieldTid + ';pedDataSourceCachingMethod;ValueControl';
  const modeEl = rt.inside(fields, modeTid);
  const combo = rt.native(modeEl);
  const mode = combo?.getValue?.();
  const choosingMode = q.kind === 'mode_option';
  rt.need(!rt.inside(fields, fieldTid + ';pedDataSourceCachingMethod;VariableControl') &&
    rt.native(rt.inside(fields, fieldTid + ';pedDataSourceCachingMethod;SwitchButton'))?.pressed !== true &&
    [0, 1, 2, 3].includes(mode) && combo.isDisabled?.() === false && combo.readOnly === false,
  'A verified manual caching mode is required');
  if (!choosingMode && (combo.isExpanded || combo.getRawValue?.() !== labels[mode])) return null;

  const option = (control, tid) => {
    const picker = control.isExpanded && control.getPicker?.();
    const list = picker?.el?.dom;
    const listTid = list?.getAttribute('data-tid');
    const boundlist = tid + ';boundlist';
    if (!rt.visible(list) || picker.pickerField !== control ||
      !(listTid === boundlist || listTid?.startsWith(boundlist + '-'))) return null;
    const item = rt.one(rt.all('.x-boundlist-item', list).filter(el => rt.text(el) === labels[q.value]),
      'requested caching option');
    const hit = rt.hitPoint(item);
    return hit ? {point:hit} : null;
  };
  if (choosingMode) return option(combo, modeTid);

  const pickerPoint = (owner, tid) => {
    const hit = rt.hitPoint(rt.inside(owner, tid + ';trg_picker'));
    return hit ? {point:hit} : null;
  };
  if (q.kind === 'mode_picker') return pickerPoint(fields, modeTid);

  const grid = rt.native(rt.inside(fields, fieldTid + ';grdTargetColumns'));
  const store = grid?.getStore?.();
  const inventory = rt.readCompleteStoreRows(store, {maxItems:maxFields});
  if (q.checkFieldLimit && exceedsFieldLimit(store, inventory)) return {stage:'field_limit'};
  if (!inventory.complete) return null;
  const records = inventory.items;
  rt.need(records.length > 0, 'Connect a source with a ready schema before configuring caching');
  const rows = records.map(record => {
    const {Name, CachingMethod, Required, UsageType, IsDerived} = record.data ?? {};
    rt.need(record.isModel && typeof Name === 'string' && Name.trim() && Name.length <= 128 &&
      [0, 1, 2].includes(CachingMethod) && typeof Required === 'boolean' &&
      Number.isInteger(UsageType) && UsageType >= 0 && UsageType <= maxUsageType &&
      typeof IsDerived === 'boolean', 'The field record is incomplete');
    const cell = rt.inside(fields, fieldTid + ';colCachingMethod_' + Name);
    const row = grid.getView?.()?.getNode?.(record);
    rt.need(!cell || row?.contains(cell) && cell.classList.contains('x-grid-cell-colCachingMethod'),
      'The rendered caching cell belongs to another record');
    const inner = cell && rt.one(rt.all('.x-grid-cell-inner', cell), 'caching cell content');
    rt.need(!cell || inner, 'The rendered field has no caching cell content');
    const cell_editable = inner ? !inner.classList.contains('bg-grid-cell-inner-disabled') : null;
    rt.need(cell_editable === null || cell_editable === (mode === 3), 'Caching cell availability differs from the general mode');
    return {name:Name, method:CachingMethod, required:Required, usage_type:UsageType, is_derived:IsDerived, cell_editable};
  });
  rt.need(new Set(rows.map(row => row.name)).size === rows.length, 'Duplicate field names in the ready schema');
  const properties = records.map(({data}) =>
    [data.Name, data.DisplayName, data.DataType, data.DataKind, data.Excluded, data.DefaultUsageType]);
  if (q.kind === 'snapshot') return {current:{mode, fields:rows}, properties};

  const selection = grid.getSelectionModel?.()?.getSelection?.();
  rt.need(Array.isArray(selection) && selection.every(record => records.includes(record)),
    'The field grid selection is unavailable');
  const selected = rows.filter((_, i) => selection.includes(records[i])).map(row => row.name);
  if (q.kind === 'select' || q.kind === 'reveal') {
    const index = rows.findIndex(row => row.name === q.name);
    if (q.kind === 'reveal') {
      rt.need(index >= 0 && typeof grid.ensureVisible === 'function', 'The exact field row cannot be revealed');
      const remaining = q.deadline - Date.now();
      const timeout = 'Timed out waiting for the owned grid scroll for ' + q.name;
      rt.need(remaining > 0, timeout);
      let timer;
      try {
        const revealed = await new Promise(resolve => {
          timer = setTimeout(() => resolve(false), remaining);
          grid.ensureVisible(records[index], {
            animate:false, select:false, focus:false, callback:() => resolve(true),
          });
        });
        rt.need(revealed && Date.now() < q.deadline, timeout);
      } finally {
        clearTimeout(timer);
      }
      return {revealing:true};
    }
    const row = index >= 0 && grid.getView?.()?.getNode?.(records[index]);
    const cell = row && fields.contains(row) && rows[index].cell_editable !== null &&
      rt.one(rt.all('[data-tid]', row).filter(el => el.getAttribute('data-tid').startsWith(fieldTid + ';colName_') &&
        rt.text(el) === q.name), 'rendered name cell');
    return {selected, point:rt.hitPoint(cell)};
  }

  const exactSelection = selected.length === q.fields.length && selection.length === selected.length &&
    selected.every(name => q.fields.includes(name));
  if (!exactSelection) return null;
  if (q.kind === 'open_editor') {
    const hit = point(fields, fieldTid + ';btnEditMappingColumn');
    return hit ? {point:hit} : null;
  }

  const tid = editor.getAttribute('data-tid');
  const owner = rt.native(editor)?.Controller;
  rt.need(owner?.FView?.el?.dom === editor && owner.FAddMode === false &&
    Array.isArray(owner.Records) && owner.Records.length === selection.length &&
    new Set(owner.Records).size === selection.length && owner.Records.every(record => selection.includes(record)),
  'The field editor does not own exactly the selected records');
  const methodTid = tid + ';cntMain;cbxCachingMethod';
  const method = rt.native(rt.inside(editor, methodTid));
  if (!method) return null;
  const value = method.getValue?.();
  const text = method.getRawValue?.();
  const disabled = method.isDisabled?.();
  rt.need(disabled === (mode !== 3) && method.readOnly === false, 'The field editor availability differs from the general mode');
  if (q.kind === 'editor_option') return !disabled ? option(method, methodTid) : null;
  if (method.isExpanded) return null;
  rt.need(value === null ? text === '' : [0, 1, 2].includes(value) && text === labels[value],
    'The field editor value and displayed text could not be verified');
  if (q.kind === 'editor_picker') return !disabled ? pickerPoint(editor, methodTid) : null;
  if (q.kind === 'editor_finish') {
    if (q.expected !== undefined && value !== q.expected) return null;
    const hit = point(editor, tid + (q.apply ? ';btnApply' : ';btnCancel'));
    return hit ? {point:hit} : null;
  }
  return {editorId:editor.id, editor:{value, text, disabled}};

  function exceedsFieldLimit(store, inventory) {
    if (inventory.reason !== 'store_count_or_limit') return false;
    const count = store.getCount?.();
    if (!Number.isSafeInteger(count) || count <= maxFields || store.getRemoteSort?.() === true ||
      (typeof store.getTotalCount === 'function' && store.getTotalCount() !== count)) return false;
    // Reuse the completeness checks at the observed size solely to prove the refusal.
    const proof = rt.readCompleteStoreRows(store, {maxItems:count});
    return proof.complete && proof.items.length === count;
  }
}
