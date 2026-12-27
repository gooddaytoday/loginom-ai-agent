export function triggersBrowser(ui, {stage, task, input}, scheduler, schedule, grids, variables, readEditor) {
  const {need, all, one, native, visible, hitPoint} = ui;
  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const onCard = panel => card?.el?.dom?.contains(panel) || card?.Controller?.FView?.el?.dom?.contains(panel);
  const passiveSchedulerMask = (mask, panel) =>
    mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') &&
    (mask === panel || panel?.contains(mask) &&
      /;(?:pnlDetails|ActiveSessions|LogEntries)$/.test(mask.getAttribute('data-tid') ?? '')) &&
    !all('.bg-mask-text', mask).some(el => ui.text(el));
  const jobOverlays = options => {
    const overlays = ui.classifyOverlays(options);
    if (!overlays.blockingMasks.length) return overlays;
    const panel = one(all('[data-tid]').filter(el => el.getAttribute('data-tid').endsWith(';SchedulerForm') && onCard(el) &&
      [native(el), native(el)?.Controller].some(cmp => cmp?.$className === 'bg.app.scheduler.view.SchedulerForm')),
    'SchedulerForm');
    const masks = overlays.masks.filter(mask => !passiveSchedulerMask(mask, panel));
    const blockingMasks = overlays.blockingMasks.filter(mask => masks.includes(mask));
    return {...overlays, masks, blockingMasks,
      hasBlockingOverlay: Boolean(blockingMasks.length || overlays.foreignDialogs.length || overlays.menus.length)};
  };
  const runJobs = jobStage => scheduler({...ui, classifyOverlays: jobOverlays}, {...task, stage: jobStage});
  if (stage.startsWith('jobs:')) {
    return runJobs(stage.slice(5));
  }

  if (stage.startsWith('proof:')) {
    const selection = runJobs('selection');
    const row = selection.items[0];
    const proof = prep.schedulerTriggersProof;
    if (stage === 'proof:read') return proof?.id === task.operationId ? proof : null;
    // Studio clears next_start_time after a one-off run.
    need(row?.enabled === input.observed.main.enabled && row?.caption === input.observed.main.caption &&
      row?.node_key === input.observed.main.node_key && row?.package_path === input.observed.main.package_path,
    'The scheduler row changed after reading the editor');
    prep.schedulerTriggersProof = {id: task.operationId, ...input};
    return true;
  }
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const conn = main?.FMapTree?.FServerConnection;
  const state = prep?.schedulerJobs;
  const windowTid = 'MF;ModalWindow_JobEditor';
  const prefix = windowTid + ';JobEditor';
  need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
    app?.Version === task.build && prep?.document === document && prep.id === task.documentId &&
    prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id &&
    JSON.parse(prepared.request).session === task.sessionId && !prep.stepActivation &&
    !prep.connectionGuard?.get(task.sessionId)?.pending &&
    ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
    prepared.tab?.isConnected && prepared.tab.getAttribute('data-tid') === task.workflowRef.tab_tid &&
    (prepared.packageNode?.PackageFileName ? '/' + prepared.packageNode.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') : null)
      === task.packagePath &&
    owner?.account === task.account && owner.connection === conn && conn?.UserName === task.account &&
    conn.Connected === true && !main.FReconnecting && conn.Session && owner.nativeSession === conn.Session &&
    owner.remote === conn.FRemoteSession && owner.local === conn.FSession &&
    state?.operationId === task.operationId && visible(card?.tab?.el?.dom) && onCard(state.panel),
  'The addressed scheduler session changed');

  const exact = (tid, root = document) => one([...root.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')], tid);
  const bySuffix = (root, suffix) => one([...root.querySelectorAll('[data-tid]')].filter(el => {
    const tid = el.getAttribute('data-tid');
    return tid === suffix || tid.endsWith(';' + suffix);
  }), suffix);
  const modal = one(ui.exact(windowTid), 'task editor');
  const nested = state.nestedTid && one(ui.exact(state.nestedTid), 'variable editor');
  if (stage === 'editor:cancel') {
    state.destRefresh?.dispose();
    state.destRefresh = null;
  }
  const overlays = ui.classifyOverlays({expectedModal: nested || modal, ownedWizard: modal});
  const busy = overlays.blockingMasks.filter(mask => {
    if (passiveSchedulerMask(mask, state.panel)) return false;
    const parent = mask.parentElement;
    const cmp = native(parent);
    return !(modal?.contains(mask) && mask.matches('.x-mask:not(.x-mask-msg)') && !ui.text(mask) &&
      (parent?.getAttribute('data-tid') === prefix + ';pnlScheduleFilters' || cmp?.isDisabled?.() === true));
  });
  const foreign = overlays.foreignDialogs.filter(dialog => dialog !== modal);
  need(!overlays.menus.length, 'A Studio menu obstructs the scheduler editor');
  if (stage === 'apply:result' && foreign.length === 1 && modal && !nested && !state.refusal) {
    const box = foreign[0];
    const marker = one(all('[data-tid]', box).filter(el =>
      /^msgbox(?:-\d+)?;tlb;ok$/.test(el.getAttribute('data-tid'))), 'Apply refusal acknowledgement');
    const tid = marker?.getAttribute('data-tid').split(';')[0];
    const heading = tid && ui.text(ui.inside(box, tid + ';p.h;p.t'));
    const message = tid && ['cnt;cnt;MessagesView', 'cnt;cnt;cmp', 'cnt;cnt']
      .map(suffix => ui.text(ui.inside(box, tid + ';' + suffix))).find(Boolean);
    need(state.applying && state.modal === modal && box.matches('.x-message-box') &&
      (native(box)?.getXType?.() ?? native(box)?.xtype) === 'messagebox' && heading === 'Loginom 7.4.2' &&
      message && /^(Запускаемый пакет не указан|Не удалось найти запускаемый пакет|Ошибка проверки)/i.test(message),
    'An unrelated message appeared after Apply');
    const underBox = ui.classifyOverlays({expectedModal: box, ownedWizard: modal});
    need(underBox.foreignDialogs.every(dialog => dialog === modal), 'An unrelated dialog obstructs Apply');
    if (!hitPoint(marker)) return null;
    state.refusal = box;
    marker.click();
    return {refused: message};
  }
  if (foreign.length === 1 && foreign[0] === state.refusal && stage === 'editor:cancel') return null;
  need(!foreign.length, 'An unrelated Studio dialog is open');
  need(busy.every(mask => mask.matches('.x-mask:not(.x-mask-msg)') && !ui.text(mask) ||
    modal?.contains(mask) || nested?.contains(mask)), 'An unrelated overlay obstructs the scheduler');
  if (busy.length || all('.x-animating-size').length) return null;
  if (stage === 'editor:closed' || stage === 'apply:result') return modal ? null : {closed: true};
  if (!modal && stage === 'editor:ready') return null;
  if (!modal && stage === 'editor:cancel' && !nested) return true;
  need(modal && (state.opening || state.modal === modal), 'The opened task editor changed');
  const body = exact(prefix, modal);
  const isClass = (el, name) => [native(el), native(el)?.Controller].some(cmp => cmp?.$className === name);
  need(isClass(modal, 'bg.ext.view.ModalWindow') && isClass(body, 'bg.app.scheduler.view.JobEditor'),
  'The scheduler editor could not be verified');

  const element = id => exact(prefix + ';' + id, body) ?? bySuffix(body, id);
  const field = id => {
    const cmp = native(element(id)) ?? (/^\w+$/.test(id) ? native(body).down?.('#' + id) : null);
    need(cmp, 'Missing scheduler field: ' + id);
    return cmp;
  };
  const enabled = cmp => Boolean(cmp && cmp.isDisabled?.() !== true && cmp.disabled !== true);
  const stamp = value => {
    if (typeof value?.getTime !== 'function') return value ?? null;
    need(Number.isFinite(value.getTime()), 'The scheduler editor contains an invalid date');
    return value.toISOString();
  };
  const value = id => stamp(field(id).getValue());
  const point = el => {
    need(el, 'Scheduler control is absent');
    el.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
    return hitPoint(el);
  };
  const click = el => {
    need(el && enabled(native(el) ?? el) && !el.closest?.('.bg-trigger-disabled'), 'Scheduler control is disabled');
    if (!point(el)) {
      if (!visible(el)) return null;
      const {x, y, width, height} = el.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      if (hit?.closest('.x-mask:not(.x-mask-msg)') || overlays.infoToasts.some(toast => toast.contains(hit))) return null;
      throw Error('A foreign element obstructs the scheduler control');
    }
    el.click();
    return true;
  };
  const set = (cmp, desired, {focus = false} = {}) => {
    need(enabled(cmp) && cmp.readOnly !== true && typeof cmp.setValue === 'function', 'Scheduler field is disabled');
    const input = cmp.inputEl?.dom;
    if (focus) {
      cmp.focus?.();
      input?.focus?.();
    }
    cmp.setValue(desired);
    input?.blur?.();
    need(cmp.isValid?.() !== false && !cmp.getErrors?.().length &&
      JSON.stringify(stamp(cmp.getValue())) === JSON.stringify(stamp(desired)), 'Scheduler field rejected its value');
    return true;
  };
  const readLocalStore = (store, {maxItems, allowLocalFilter = false}) => {
    if (!store || store.isLoading?.() === true || store.isBufferedStore === true || store.getRemoteFilter?.() === true)
      return {complete: false, items: [], reason: 'store_loading_or_remote'};
    const collection = store.getData?.();
    const source = collection?.getSource?.();
    const count = store.getCount?.();
    const filtered = store.isFiltered?.() === true &&
      !(Array.isArray(source?.items) && source.items.length === count);
    if (filtered && !allowLocalFilter) return {complete: false, items: [], reason: 'store_filtered'};
    const expectedCount = filtered ? source?.items?.length : count;
    const total = typeof store.getTotalCount === 'function' ? store.getTotalCount() : undefined;
    if (total != null && total !== 0 && total !== expectedCount)
      return {complete: false, items: [], reason: 'store_total_mismatch'};

    const proxy = store.getProxy?.();
    if (filtered) {
      const items = collection?.items;
      if ((!proxy?.enablePaging || proxy.type === 'ajax') && Array.isArray(source?.items) &&
          source.items.length >= count && source.items.length <= maxItems && Array.isArray(items) &&
          items.length === count && Number.isInteger(count) && count >= 0 && count <= maxItems)
        return {complete: true, items};
      return {complete: false, items: [], reason: 'store_filtered'};
    }

    if (source && source.items?.length !== count) return {complete: false, items: [], reason: 'store_filtered'};
    const result = ui.readCompleteStoreRows(store, {maxItems});
    if (result.complete) return result;
    if (result.reason !== 'store_not_loaded' &&
        !(result.reason === 'store_loading_or_remote' && proxy?.type === 'ajax')) return result;
    const items = collection?.items ?? store.getRange?.();
    if (!Array.isArray(items) || items.length !== count || !Number.isInteger(count) || count < 0 || count > maxItems)
      return result;
    // Keep the shared source-collection checks for lists populated locally by Studio.
    return ui.readCompleteStoreRows({
      getData: () => ({items, getSource: () => source}),
      getCount: () => count,
      isLoaded: () => true,
    }, {maxItems});
  };
  const rows = (store, keys) => {
    const {complete, items} = readLocalStore(store, {maxItems: 100});
    if (store?.isLoading?.()) return null;
    need(complete, 'The scheduler store cannot be read in full');
    return items.map(({data}) => Object.fromEntries(keys.map(key => [key, stamp(data[key])])));
  };
  const picker = (cmp, listSuffix, key, wanted, tag = false) => {
    if (tag && cmp.getValue().includes(wanted)) return true;
    const list = cmp.getPicker?.();
    const el = list?.el?.dom;
    if (!visible(el)) return null;
    const tid = el.getAttribute('data-tid');
    need(tid?.replace(/-\d+$/, '').endsWith(listSuffix), 'Unexpected scheduler list');
    const store = list.getStore?.();
    const items = readLocalStore(store, {maxItems: 200});
    if (!items.complete && store?.isLoading?.()) return null;
    need(items.complete, 'The picker list is incomplete');
    const matches = data => key === 'Guid' ? String(data[key]).replace(/[{}]/g, '').toLowerCase() === wanted
      : key === 'Name' ? data.Value?.Name === wanted : data[key] === wanted;
    const record = one(items.items.filter(item => matches(item.data)), 'scheduler picker entry');
    need(record, 'Scheduler picker option is missing');
    if (!click(list.getNode?.(record))) return null;
    if (key === 'Name') return true;
    need(tag ? cmp.getValue().includes(wanted) : cmp.getValue() === record.data[key],
      'The picker did not accept the requested value');
    if (cmp.getRawValue && !tag && cmp.displayField)
      need(cmp.getRawValue() === record.data[cmp.displayField], 'The picker label differs from the selected value');
    return true;
  };
  const tabButton = id => {
    const cmp = native(element(id));
    return cmp?.tab?.el?.dom ?? cmp?.el?.dom;
  };
  const tab = id => {
    const button = tabButton(id);
    need(button && body.contains(button), 'Scheduler tab is unavailable: ' + id);
    return click(button);
  };
  const activeTab = tabs => Object.keys(tabs).find(key => tabButton(tabs[key])?.classList.contains('x-tab-active'));
  const windowButton = (window, tid, name) => exact(tid + ';btn' + name, window);
  const cancel = windowButton(modal, windowTid, 'Cancel');
  if (stage === 'editor:ready') {
    const mainTab = exact(prefix + ';t.br;tb', body);
    const cmp = native(mainTab);
    if (!hitPoint(cmp?.tab?.el?.dom ?? cmp?.el?.dom ?? mainTab) || !hitPoint(cancel)) return null;
    state.modal = modal;
    state.opening = false;
    return true;
  }
  if (stage === 'editor:cancel' && nested)
    return click(windowButton(nested, state.nestedTid, 'Cancel')) ? {nested: true} : null;
  if (stage === 'editor:cancel') return click(cancel);

  const ctx = {ui, task, state, input, modal, nested, body, prefix, exact, bySuffix, element, field, enabled, value,
    stamp, point, click, set, rows, readLocalStore, picker, tab, windowButton};
  if (stage === 'editor:tab') return tab(input);
  if (stage === 'editor:defaults') {
    const default_editor_tab = activeTab({
      main: 't.br;tb', triggers: 'tabTriggers', variables: 't.br;tb-1', execution: 't.br;tb-2',
    });
    if (!default_editor_tab) return null;
    const defaults = {default_editor_tab};
    if (default_editor_tab === 'triggers') {
      defaults.default_trigger_tab = activeTab({
        schedule: 'tabSchedule', dependencies: 'pnlTriggers;t.br;tb', startup: 'tabStartOnServerStartup',
      });
      if (!defaults.default_trigger_tab) return null;
      if (defaults.default_trigger_tab === 'schedule')
        Object.assign(defaults, schedule('default_filter_tab', {...ctx, activeTab}));
    }
    return defaults;
  }
  if (stage === 'editor:main' || stage === 'editor:execution')
    return readEditor(ui, {stage: 'read:' + stage.slice(7), modal, task}).value;
  if (stage === 'editor:startup') return {value: value('chkStartOnServerStartup')};
  if (stage === 'editor:set_startup') return set(field('chkStartOnServerStartup'), input);
  if (stage === 'apply:ready' || stage === 'apply:start') {
    need(prepared.packageNode?.ReadOnly === false && !nested, 'Apply requires a writable prepared package');
    const addr = task.parameters.jobs[0];
    need(addr?.user_name === task.account, 'Task does not belong to the authenticated owner');
    const tree = native(bySuffix(state.panel, 'trpJobs'));
    const selected = tree?.getSelectionModel?.().getSelection?.();
    need(selected?.length === 1 && selected[0].data.UserName === addr.user_name &&
      String(selected[0].data.Guid).replace(/[{}]/g, '').toLowerCase() === addr.guid.replace(/[{}]/g, '').toLowerCase() &&
      selected[0].data.Enabled === input.main.enabled, 'The scheduler task selection changed before Apply');
    const button = windowButton(modal, windowTid, 'Apply');
    if (button && !enabled(native(button) ?? button)) return {disabled: true};
    if (!hitPoint(button)) return null;
    if (stage === 'apply:ready') return true;
    const currentSchedule = schedule('read', ctx);
    currentSchedule.next_start_time = input.schedule.next_start_time;
    const main = {package_path: value('cbxPackageFileName') ?? '', node_key: value('edtNodeKey') ?? '',
      caption: value('edtCaption') ?? '', description: value('edtDescription') ?? '', enabled: value('chkEnabled')};
    const exactFields = (fields, expected) => Object.entries(fields).every(([key, val]) =>
      JSON.stringify(val) === JSON.stringify(expected[key]));
    const retainedDependencies = rows(field('grdStartAfterJobs').getStore(),
      ['$id', 'Index', 'JobGuid', 'JobGuid2', 'Statuses', 'StatusesArray'])
      ?.map((row, index) => ({...row, Index: typeof row.Index === 'number' ? row.Index : index}));
    const retainedVariables = rows(field('grdVariables').getStore(),
      ['Name', '$id', 'Index', 'DestDisplayName', 'Value', 'DestDataType', 'DataType'])
      ?.map((row, index) => ({...row, Index: typeof row.Index === 'number' ? row.Index : index}));
    const sameRows = (actual, expected) => actual?.length === expected.length &&
      actual.every((item, index) => exactFields(item, expected[index]));
    need(exactFields(currentSchedule, input.schedule) && value('chkStartOnServerStartup') === input.startup &&
      exactFields(main, input.main) && Object.entries(input.execution).every(([id, expected]) => value(id) === expected) &&
      sameRows(retainedDependencies, input.dependencies) && sameRows(retainedVariables, input.variables),
    'The verified scheduler settings changed before Apply');
    state.applying = true;
    button.click();
    return true;
  }
  if (stage.startsWith('schedule:')) return schedule(stage.slice(9), ctx);
  if (stage.startsWith('grid:')) return grids(stage.slice(5), ctx);
  if (stage.startsWith('variable:')) return variables(stage.slice(9), ctx);
  throw Error('Unknown scheduler editor step');
}
