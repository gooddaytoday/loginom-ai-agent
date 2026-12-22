export function schedulerSessionsSurface(ui, {stage, expected, ...task}, stores, editor, execution, actions) {
  const {need, all, one, native, inside, text, visible, hitPoint} = ui;
  const prep = globalThis.__loginomDockPreparationV1;
  const state = prep?.schedulerSessions;
  const ours = state?.id === task.operationId;
  if (stage === 'release') {
    if (ours) {
      state.watch?.dispose();
      delete prep.schedulerSessions;
    }
    return true;
  }
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const tab = card?.tab?.el?.dom;
  const file = prepared?.packageNode?.PackageFileName;
  const path = file ? '/' + file.replaceAll('\\', '/').replace(/^\/+/, '') : null;
  need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
    app?.Version === task.build && prep?.document === document && prep.id === task.documentId &&
    prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id &&
    JSON.parse(prepared.request).session === task.sessionId && !prep.stepActivation &&
    !prep.connectionGuard?.get(task.sessionId)?.pending &&
    ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
    prepared.tab?.isConnected && prepared.tab.getAttribute('data-tid') === task.workflowRef.tab_tid &&
    path === task.packagePath && (prepared.boundPackagePath === undefined || path === prepared.boundPackagePath) &&
    (!task.writable || prepared.packageNode?.ReadOnly === false) &&
    owner?.account === task.account && owner.connection === conn && conn.UserName === task.account &&
    conn.Connected === true && main.FReconnecting !== true && conn.Session && owner.nativeSession === conn.Session &&
    owner.remote === conn.FRemoteSession && owner.local === conn.FSession &&
    visible(tab) && tab.classList.contains('x-tab-active'), 'The original prepared Studio session is unavailable');

  const panel = one(all('[data-tid]').filter(el => el.getAttribute('data-tid').endsWith(';SchedulerForm') &&
    (card.el?.dom?.contains(el) || card.Controller?.FView?.el?.dom?.contains(el)) &&
    [native(el), native(el)?.Controller].some(cmp => cmp?.$className === 'bg.app.scheduler.view.SchedulerForm')), 'SchedulerForm');
  const tid = panel?.getAttribute('data-tid');
  const wizard = one(ui.exact('MF;ModalWindow_JobEditor'), 'scheduler editor');
  const box = one(all('.x-message-box'), 'scheduler message box');
  const modal = ours && (state.wizard === wizard || state.opening === 'editor') ? wizard : null;
  const messageBox = ours && (state.box === box ||
    ['confirm', 'error', 'apply'].includes(state.opening)) ? box : null;
  const expectedModal = messageBox ?? modal;
  const overlays = ui.classifyOverlays({expectedModal, ownedWizard: modal});
  const menuStage = ['row:menu', 'row:menu_closed'].includes(stage);
  need(overlays.foreignDialogs.every(dialog => messageBox && dialog === modal) &&
    (menuStage ? overlays.menus.length <= 1 : !overlays.menus.length), 'Another Studio dialog or menu is open');
  need(!messageBox || /^box:|^editor:applied/.test(stage), 'An unexpected scheduler message box is open');
  need(!modal || stage.startsWith('editor:') || stage === 'box:closed', 'An unexpected scheduler editor is open');
  const modalComponent = native(expectedModal);
  const backdrop = (modalComponent?.zIndexManager ?? globalThis.Ext?.WindowManager)?.mask?.dom;
  if (overlays.masks.some(mask => {
    if (expectedModal && mask === backdrop && !overlays.blockingMasks.includes(mask)) return false;
    if (mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) {
      const bound = mask === panel || panel?.contains(mask) &&
        /;(?:pnlDetails|ActiveSessions|LogEntries)$/.test(mask.getAttribute('data-tid') ?? '');
      return !bound || all('.bg-mask-text', mask).some(el => text(el));
    }
    if (!mask.matches('.x-mask:not(.x-mask-msg)') || text(mask) || !modal?.contains(mask)) return true;
    const parent = mask.parentElement;
    const component = native(parent);
    return !(parent?.getAttribute('data-tid') === 'MF;ModalWindow_JobEditor;JobEditor;pnlScheduleFilters' ||
      component?.isDisabled?.() === true || component?.disabled === true);
  })) return null;

  if (stage === 'verify') {
    const proof = prep.schedulerSessionsProof;
    need(proof?.id === task.operationId && proof.tab === tab, 'No verified scheduler receipt is available.');
    return proof.receipt;
  }
  if (stage === 'remember') {
    prep.schedulerSessionsProof = {id: task.operationId, tab, receipt: expected};
    return true;
  }
  if (stage === 'return' || stage === 'returned') {
    if (tab === prepared.tab) {
      ui.requireSession({writable: false, allowNested: true});
      return {};
    }
    if (stage === 'returned') return null;
    const point = hitPoint(prepared.tab);
    return point ? {point} : null;
  }
  if (stage === 'entry' && !panel) {
    ui.requireSession({writable: false, allowNested: true});
    const el = one(ui.exact('MF;cntMain;tlbMainToolbar;btnScheduler')) ??
      one(ui.exact('MF;MapTreeForm;colNavigation_Сервер>Планировщик;TreeText'));
    need(el, 'No scheduler entry is available.');
    const point = hitPoint(el);
    return point ? {point} : null;
  }
  if (!panel) return null;
  const tree = native(inside(panel, tid + ';trpJobs'));
  const treeStore = tree?.getStore?.();
  const root = treeStore?.getRoot?.();
  if (!root || treeStore.isLoading?.()) return null;
  need(root.isRoot?.() === true && !treeStore.isFiltered?.() && !treeStore.getRemoteFilter?.() &&
    !treeStore.isBufferedStore && !treeStore.getProxy?.()?.enablePaging, 'The scheduler tree is filtered or unavailable');
  if (stage === 'opened' || stage === 'entry') {
    if (!ours) {
      need(!state, 'A previous scheduler operation still owns the surface');
      prep.schedulerSessions = {id: task.operationId, panel, tab, inspected: new Map()};
    }
    return {};
  }
  need(ours && state.panel === panel && state.tab === tab, 'The scheduler tab changed');

  const norm = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const keyOf = (user, guid) => JSON.stringify([user, norm(guid)]);
  const entries = new Map();
  function visit(record) {
    if (record.data?.leaf !== true) {
      return Array.isArray(record.childNodes) && !record.data?.loading &&
        (record.isLoaded?.() ?? record.data?.loaded) === true && record.childNodes.every(visit);
    }
    const {UserName, Guid, Enabled, Caption, PackageFileName, NodeKey, LastStartTime} = record.data;
    const id = keyOf(UserName, Guid);
    need(typeof UserName === 'string' && UserName && typeof Guid === 'string' && Guid &&
      typeof Enabled === 'boolean' && !entries.has(id), 'A scheduler address is missing or duplicated');
    const item = {user_name: UserName, guid: Guid, enabled: Enabled, caption: Caption ?? '',
      package_path: PackageFileName ?? '', node_key: NodeKey ?? '',
      last_start_time: Number.isFinite(LastStartTime?.getTime?.()) && LastStartTime.getTime() !== 0 ?
        LastStartTime.toISOString() : null};
    entries.set(id, {record, item});
    return true;
  }
  if (!visit(root)) return null;
  const inventory = [...entries.values()];
  const {jobs} = task.parameters;
  const ids = jobs?.map(({user_name, guid}) => keyOf(user_name, guid));
  const targets = ids?.map(id => entries.get(id));
  const selection = tree.getSelectionModel?.();
  const selected = () => selection?.getSelection?.() ?? [];
  const matches = records => {
    const current = selected();
    return records.length === current.length && records.every(record => current.includes(record));
  };
  const expectedRecords = () => {
    need(!ids || ids.length === new Set(ids).size && targets.every(Boolean), 'The exact scheduler job selection is unavailable');
    return targets ? targets.map(entry => entry.record) : [root];
  };
  const own = () => need(targets?.length && targets.every(entry => entry?.item.user_name === task.account),
    'The action requires exact tasks owned by the signed-in user');
  const exact = () => need(matches(expectedRecords()), 'The scheduler selection changed');
  const button = name => inside(panel, tid + ';btn' + name);
  const click = el => {
    if (!hitPoint(el)) return null;
    el.click();
    return true;
  };
  const detailsTid = tid + ';pnlDetails';
  const details = one([...panel.querySelectorAll('[data-tid=' + JSON.stringify(detailsTid) + ']')], 'details panel');
  const detailsVisible = visible(details);
  const tabTid = kind => detailsTid + ';p.h;t.br;tb' + (kind === 'log' ? '-1' : '');
  const activeTab = ['active', 'log'].find(kind => inside(details, tabTid(kind))?.classList.contains('x-tab-active')) ?? null;
  const detailsCmp = native(details);
  const panelState = () => {
    const height = detailsVisible ? detailsCmp?.getHeight?.() : 0;
    const min_height = detailsCmp?.getMinHeight?.() ?? detailsCmp?.minHeight;
    return Number.isFinite(height) && Number.isFinite(min_height) && (!detailsVisible || activeTab)
      ? {visible: detailsVisible, height, min_height, active_tab: activeTab} : null;
  };
  if (stage === 'panel:state') return panelState();
  if (stage === 'panel:show') return detailsVisible || click(button('Details'));
  if (stage === 'panel:hide') return !detailsVisible || click(inside(details, detailsTid + ';p.h;btnCloseDetails'));
  if (stage === 'panel:shown') return detailsVisible ? panelState() : null;
  if (stage === 'panel:hidden') return detailsVisible ? null : panelState();
  if (stage === 'panel:tab') return activeTab === expected || click(inside(details, tabTid(expected)));

  if (stage === 'inventory') return inventory.map(({item}) => item);
  if (stage === 'targets') return targets?.length && targets.every(Boolean) ? {items: targets.map(({item}) => item)} : {missing: true};
  if (stage === 'owned') {
    own();
    return targets.map(({item}) => item);
  }
  if (stage === 'select') {
    const records = expectedRecords();
    // Refresh the detail scope even when the caller selects the same rows again.
    if (matches(records) && !expected?.force) return true;
    if (matches(records)) {
      need(typeof selection.deselectAll === 'function', 'The detail scope cannot be refreshed');
      selection.deselectAll();
    }
    need(typeof selection?.select === 'function', 'The scheduler selection is unavailable');
    selection.select(records, false);
    return matches(records) ? true : null;
  }
  if (stage === 'refresh') {
    const refresh = button('Refresh');
    if (!hitPoint(refresh)) return null;
    const watch = {store: treeStore, root, count: treeStore.loadCount, loaded: false};
    need(typeof treeStore.on === 'function' && typeof treeStore.un === 'function', 'The tree cannot be refreshed safely');
    const load = (_store, _records, success) => { watch.loaded = success === true; };
    state.watch?.dispose();
    treeStore.on('load', load);
    watch.dispose = () => treeStore.un('load', load);
    state.watch = watch;
    return click(refresh);
  }
  if (stage === 'refreshed') {
    const watch = state.watch;
    return watch && (watch.loaded || watch.store === treeStore && Number.isInteger(watch.count) &&
      treeStore.loadCount > watch.count || root !== watch.root) ? inventory.map(({item}) => item) : null;
  }

  if (stage === 'editor:open') {
    own();
    exact();
    if (!hitPoint(button('Edit'))) return null;
    state.opening = 'editor';
    return click(button('Edit'));
  }
  if (stage === 'editor:closed') {
    if (modal) return null;
    state.opening = null;
    state.wizard = null;
    return true;
  }
  if (stage.startsWith('editor:') && stage !== 'editor:applied') {
    own();
    exact();
    if (!modal) return null;
    state.wizard ??= modal;
    need(state.wizard === modal, 'The scheduler editor changed');
    const step = stage.slice(7);
    if (['patch', 'apply', 'remember_run'].includes(step))
      return execution(ui, {step, modal, task, expected, state, target: targets[0], click});
    return editor(ui, {stage: step, modal, task});
  }

  const context = {stage, task, expected, state, activeTab, panel, details, tid, box: messageBox, modal,
    overlays, entries, targets, inventory, selection, selected, matches, expectedRecords, own, exact, button, click, norm, keyOf};
  if (stage.startsWith('store:')) return stores(ui, context);
  return actions(ui, context);
}
