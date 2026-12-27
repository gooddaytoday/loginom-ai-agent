export function schedulerSurface(ui, {stage, expected, ...task}, editor, nodeSelector, destination, deletion, entry) {
  const {need, all, one, native, visible, classifyOverlays} = ui;
  const prep = globalThis.__loginomDockPreparationV1;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const tab = card?.tab?.el?.dom;
  const packagePath = prepared?.packageNode?.PackageFileName;
  const path = packagePath ? '/' + packagePath.replaceAll('\\', '/').replace(/^\/+/, '') : null;

  // Scheduler is a separate workspace card. The prepared scenario still owns the session.
  // A timed-out observation still needs to release its store hooks.
  need((stage === 'release' || Date.now() < task.deadline) && location.origin === task.origin && location.pathname === task.pathname &&
    app?.Version === task.build && prep?.document === document && prep.id === task.documentId &&
    prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id &&
    JSON.parse(prepared.request).session === task.sessionId && !prep.stepActivation &&
    !prep.connectionGuard?.get(task.sessionId)?.pending &&
    ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
    prepared.tab?.isConnected && prepared.tab.getAttribute('data-tid') === task.workflowRef.tab_tid &&
    path === task.packagePath && owner?.account === task.account && owner.connection === conn &&
    conn?.UserName === task.account && conn.Connected === true && main.FReconnecting !== true &&
    conn.Session && owner.nativeSession === conn.Session && owner.remote === conn.FRemoteSession &&
    owner.local === conn.FSession && visible(tab) && tab.classList.contains('x-tab-active'),
  'The original prepared Studio session is unavailable');

  if (stage === 'release') {
    if (prep.schedulerJobs?.operationId === task.operationId) {
      prep.schedulerJobs.dispose?.();
      delete prep.schedulerJobs;
    }
    return true;
  }
  if (stage === 'return') {
    need(!classifyOverlays().hasBlockingOverlay, 'An overlay blocks the prepared scenario');
    if (tab === prepared.tab) return {};
    const point = ui.hitPoint(prepared.tab);
    need(point, 'The prepared scenario tab is blocked');
    return {point};
  }
  if (stage === 'returned') {
    if (tab !== prepared.tab) return null;
    ui.requireSession({writable: false, allowNested: true});
    need(!classifyOverlays().hasBlockingOverlay, 'An overlay blocks the prepared scenario');
    return true;
  }
  const verifying = stage === 'verify';
  const remembering = stage === 'remember';
  const prior = prep.schedulerJobsProof?.operationId === task.operationId ? prep.schedulerJobsProof : null;
  const proof = remembering ? expected : prior?.receipt;
  const remember = inventory => { prep.schedulerJobsProof = {operationId: task.operationId, receipt: proof, inventory}; };
  if ((verifying || remembering) && (proof?.output.destination || proof?.output.command === 'return')) {
    if (proof.output.destination) {
      const observed = destination(ui, {card, app, overlays: classifyOverlays(),
        target: proof.output.items[0], request: task.parameters});
      need(JSON.stringify(observed) === JSON.stringify(proof.output.destination), 'The scheduler destination changed');
    } else {
      ui.requireSession({writable: false, allowNested: true});
      need(!classifyOverlays().hasBlockingOverlay, 'An overlay blocks the prepared scenario');
    }
    if (remembering) {
      remember(null);
      return true;
    }
    return {verified: proof};
  }
  const entryState = prep.schedulerJobs?.operationId === task.operationId ? prep.schedulerJobs : null;
  const navigator = entryState?.navigatorOpened ? one(ui.exact('MF;MapTreeForm'), 'Navigator') : null;
  let sourceForm = entryState?.sourceForm;
  if (stage === 'entry:begin' && task.parameters.entry_source === 'canvas_node' && tab === prepared.tab) {
    const model = card.Controller?.FController;
    const canvas = model instanceof app.ModelForm && model.FDiagram?.FmxGraph?.container;
    const formTid = task.workflowRef.prefix + ';ModelForm';
    sourceForm = canvas?.closest?.('[data-tid=' + JSON.stringify(formTid) + ']');
  }
  const schedulerOverlays = (expectedModal, ownedWizard, confirmationPanel) => {
    const overlays = classifyOverlays({expectedModal, ownedWizard});
    const navigatorBackdrop = native(navigator)?.zIndexManager?.mask?.dom;
    const windowBackdrop = globalThis.Ext?.WindowManager?.mask?.dom;
    const blockingMasks = overlays.masks.filter(mask => {
      // Only a plain marker on the bound form is structural. A loading mask there still blocks.
      if (mask === sourceForm || mask === confirmationPanel)
        return !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
      if (!overlays.blockingMasks.includes(mask)) return false;
      if (!mask.matches('.x-mask:not(.x-mask-msg)') || ui.text(mask)) return true;
      const parent = mask.parentElement;
      const parentTid = parent?.getAttribute('data-tid');
      if (navigator && (mask === navigatorBackdrop || mask === windowBackdrop || parentTid === 'MF')) return false;
      if (!ownedWizard?.contains(mask)) return true;
      const component = native(parent);
      return !(parentTid === 'MF;ModalWindow_JobEditor;JobEditor;pnlScheduleFilters' ||
        component?.isDisabled?.() === true || component?.disabled === true);
    });
    const dialogs = overlays.dialogs.filter(dialog => dialog !== navigator);
    const foreignDialogs = overlays.foreignDialogs.filter(dialog => dialog !== navigator);
    return {...overlays, dialogs, foreignDialogs, blockingMasks,
      hasBlockingOverlay: Boolean(blockingMasks.length || foreignDialogs.length || overlays.menus.length)};
  };
  if (stage === 'entry:close_navigator') {
    if (!navigator) return true;
    const overlays = schedulerOverlays();
    if (overlays.dialogs.some(dialog => dialog === entryState.modal || dialog === entryState.entryRefusal?.box))
      return null;
    need(!overlays.hasBlockingOverlay, 'Studio is busy before closing the Navigator');
    if (!entryState.navigatorClosing) {
      const toggle = ui.control(document.body, 'MF;cntMain;tlbMainToolbar;btnNavigator');
      need(ui.hitPoint(toggle), 'The Navigator toggle is obscured');
      entryState.navigatorClosing = true;
      toggle.click();
    }
    return null;
  }
  const messageBoxTid = box => {
    const cmp = native(box);
    if (!box?.matches('.x-message-box') || (cmp?.xtype !== 'messagebox' && cmp?.getXType?.() !== 'messagebox'))
      return null;
    const tid = box.getAttribute('data-tid');
    if (tid !== null) return /^msgbox(?:-\d+)?$/.test(tid) ? tid : null;
    const markers = all('[data-tid]', box).map(el => el.getAttribute('data-tid')).filter(id =>
      /^msgbox(?:-\d+)?;(?:p\.h;p\.t|tlb;(?:ok|cancel))$/.test(id));
    const prefixes = new Set(markers.map(id => id.split(';', 1)[0]));
    return prefixes.size === 1 && new Set(markers).size === markers.length ? prefixes.values().next().value : null;
  };
  const dismissOk = (box, dialogTid, ownedWizard, accepts) => {
    const overlays = schedulerOverlays(box, ownedWizard);
    const message = ['cnt;cnt;MessagesView', 'cnt;cnt;cmp', 'cnt;cmp', 'cnt;cnt']
      .map(suffix => ui.text(ui.inside(box, dialogTid + ';' + suffix))).find(Boolean);
    need(message &&
      accepts(message) && !overlays.blockingMasks.length && !overlays.menus.length &&
      overlays.foreignDialogs.every(dialog => dialog === ownedWizard), 'Unexpected scheduler message box');
    const ok = ui.control(box, dialogTid + ';tlb;ok');
    need(ui.hitPoint(ok), 'The scheduler message acknowledgement is blocked');
    ok.click();
    return message;
  };
  if (stage.startsWith('entry:')) return entry(ui, {stage: stage.slice(6), task, prep, prepared, card, app, sourceForm, messageBoxTid, dismissOk, schedulerOverlays});
  if (stage === 'apply_result' || stage === 'apply_dismissed') {
    const state = prep.schedulerJobs;
    const modal = one(ui.exact('MF;ModalWindow_JobEditor'), 'scheduler editor');
    const overlays = schedulerOverlays(modal, modal);
    need(state?.operationId === task.operationId && (!modal || modal === state.modal),
      'The editor changed after Apply');
    if (stage === 'apply_dismissed') {
      need(modal && overlays.foreignDialogs.every(dialog => dialog === state.applyRefusal),
        'The editor or validation dialog changed');
      return overlays.hasBlockingOverlay ? null : true;
    }
    if (!modal) return {closed: true};
    if (!overlays.foreignDialogs.length) return null;
    const box = one(overlays.foreignDialogs, 'scheduler validation message');
    const dialogTid = messageBoxTid(box);
    need(dialogTid && ui.text(ui.inside(box, dialogTid + ';p.h;p.t')) === 'Loginom 7.4.2',
    'Unexpected dialog after scheduler Apply');
    state.applyRefusal = box;
    return {refused: dismissOk(box, dialogTid, modal, message => /^(Запускаемый пакет не указан|Не удалось найти запускаемый пакет)/i.test(message))};
  }
  const nodeStage = stage.startsWith('node:');
  const fileStage = stage.startsWith('file:');
  if (stage === 'arrived') return destination(ui, {card, app, overlays: classifyOverlays(),
    target: expected, request: task.parameters});
  const editorStage = stage.startsWith('editor:') || nodeStage || fileStage;
  const modal = editorStage ? one(ui.exact('MF;ModalWindow_JobEditor'), 'scheduler editor') : null;
  const selector = nodeStage ? one(ui.exact('MF;ModalWindow_NodeSelector'), 'scheduler node picker') :
    fileStage ? one(ui.exact('OpenDialogForm'), 'scheduler package picker') : null;
  const deleteStage = ['cancel_delete', 'confirm_delete', 'delete_closed'].includes(stage);
  const confirmation = deleteStage ? one(all('.x-message-box'), 'scheduler deletion confirmation') : null;
  const state = prep.schedulerJobs;
  const contextualEditor = state?.operationId === task.operationId && state.contextEditor &&
    (editorStage || ['inventory', 'closed', 'remember'].includes(stage));
  const candidates = verifying || contextualEditor ? [...document.querySelectorAll('[data-tid]')] : all('[data-tid]');
  const panel = one(candidates.filter(el => el.getAttribute('data-tid').endsWith(';SchedulerForm') &&
    (verifying || contextualEditor && el === state.panel || card.el?.dom?.contains(el) || card.Controller?.FView?.el?.dom?.contains(el)) &&
    [native(el), native(el)?.Controller].some(cmp => cmp?.$className === 'bg.app.scheduler.view.SchedulerForm')),
    'SchedulerForm');
  const confirmationPanel = confirmation && state?.operationId === task.operationId && state.panel === panel
    ? panel : null;
  const overlays = schedulerOverlays(selector ?? modal ?? confirmation, modal, confirmationPanel);
  if (deleteStage && stage !== 'delete_closed' && !confirmation && !overlays.dialogs.length) return null;
  if (stage === 'delete_closed' && confirmation && overlays.dialogs.length === 1 &&
      prep.schedulerJobs?.confirmation === confirmation) return null;
  if ((stage === 'details' || task.parameters.command === 'delete' && (stage === 'select' || stage === 'selection')) &&
      panel && !overlays.dialogs.length && !overlays.menus.length && overlays.blockingMasks.length &&
      overlays.blockingMasks.every(mask => panel.contains(mask))) return null;
  if (['opened', 'refreshed', 'group_changed', 'delete_closed', 'updated_inventory',
    'active_tab', 'watch_active', 'idle'].includes(stage) &&
      !overlays.dialogs.length && !overlays.menus.length && overlays.blockingMasks.length) return null;
  if ((nodeStage || fileStage) && !['node:cancel', 'file:cancel'].includes(stage) &&
      overlays.blockingMasks.length && !overlays.menus.length &&
      overlays.foreignDialogs.every(dialog => dialog === modal)) return null;
  if (stage === 'editor:wait' && !modal && !overlays.dialogs.length) return null;
  if (stage === 'closed' && overlays.dialogs.length === 1 &&
      overlays.dialogs[0] === prep.schedulerJobs?.entryRefusal?.box) return null;
  if (stage === 'closed' && !overlays.errorDialogs.length) {
    if (ui.exact('MF;ModalWindow_JobEditor').length && overlays.dialogs.length === 1 ||
        !overlays.dialogs.length && overlays.blockingMasks.length) return null;
  }
  const menuStage = stage === 'set_enabled' || stage === 'navigate';
  if (['enabled_changed', 'cloned'].includes(stage) &&
      !overlays.dialogs.length && (overlays.menus.length || overlays.blockingMasks.length)) return null;
  need(!(menuStage ? overlays.dialogs.length || overlays.blockingMasks.length :
    overlays.blockingMasks.length || overlays.menus.length ||
    overlays.foreignDialogs.some(dialog => !selector || dialog !== modal)), 'Studio is busy or another dialog is open');
  if (verifying && !prior) ui.requireSession({writable: false, allowNested: true});
  const point = el => {
    const location = ui.hitPoint(el);
    need(location, 'The scheduler control is blocked');
    return location;
  };
  if (stage === 'entry' && !panel) {
    ui.requireSession({writable: false, allowNested: true});
    const find = id => one(ui.exact(id), id);
    const el = find('MF;cntMain;tlbMainToolbar;btnScheduler') ??
      find('MF;MapTreeForm;colNavigation_Сервер>Планировщик;TreeText');
    return el ? {point: point(el)} : {unavailable: true};
  }
  if (stage === 'opened' && !panel) return null;
  need(panel, 'The active workspace card is not the scheduler');
  const tid = panel.getAttribute('data-tid');
  if (stage === 'opened' && state?.operationId === task.operationId && state.sourceTab) {
    state.panel = panel;
    state.schedulerTab = tab;
  }
  const tree = native(verifying || contextualEditor ? one([...panel.querySelectorAll(`[data-tid=${JSON.stringify(tid + ';trpJobs')}]`)], 'scheduler tree') :
    ui.inside(panel, tid + ';trpJobs'));
  const store = tree?.getStore?.();
  const root = store?.getRoot?.();
  const pendingLoad = ['opened', 'closed', 'refreshed', 'group_changed', 'delete_closed', 'updated_inventory'].includes(stage);
  if (pendingLoad && (!root || store.isLoading?.() === true)) return null;
  need(root?.isRoot?.() === true && store.isLoading?.() === false && !store.isFiltered?.() &&
    !store.getRemoteFilter?.() && !store.isBufferedStore && !store.getProxy?.()?.enablePaging,
  'The scheduler tree is loading, filtered, or unavailable');

  const records = [];
  function visit(record) {
    if (record.data?.leaf === true) {
      records.push(record);
      return true;
    }
    if (!Array.isArray(record.childNodes) || record.data?.loading === true ||
        (record.isLoaded?.() ?? record.data?.loaded) !== true) return false;
    return record.childNodes.every(visit);
  }
  if (!visit(root)) {
    if (pendingLoad) return null;
    throw Error('An unloaded scheduler branch prevents a complete read');
  }

  const stamp = value => value && typeof value.toISOString === 'function' &&
    Number.isFinite(value.getTime()) && value.getTime() !== 0 ? value.toISOString() : null;
  const identity = (user, guid) => JSON.stringify([user, guid.replace(/[{}]/g, '').toLowerCase()]);
  const entries = new Map();
  for (const record of records) {
    const {Guid, UserName, Caption, PackageFileName, NodeKey, NodeGuid, NodeName, Enabled,
      Missing, LastStartTime, NextStartTime} = record.data;
    need(typeof Guid === 'string' && /^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(Guid) &&
      typeof UserName === 'string' && UserName.length > 0 && UserName.length <= 256 &&
      typeof Enabled === 'boolean' && typeof Missing === 'boolean', 'A scheduler address or row is incomplete');
    const id = identity(UserName, Guid);
    need(!entries.has(id), 'Duplicate owner and GUID in the scheduler tree');
    entries.set(id, {record, item: {
      guid: Guid, user_name: UserName, caption: Caption ?? '', package_path: PackageFileName ?? '',
      node_key: NodeKey ?? '', node_guid: NodeGuid ?? '', node_name: NodeName ?? '',
      enabled: Enabled, missing: Missing, last_start_time: stamp(LastStartTime), next_start_time: stamp(NextStartTime),
    }});
  }

  const {jobs, package_path} = task.parameters;
  const requested = jobs?.map(({user_name, guid}) => identity(user_name, guid));
  const command = task.parameters.command;
  const click = el => { point(el); el.click(); };
  const button = name => ui.control(panel, tid + ';btn' + name);
  if (stage === 'refresh') {
    const refresh = button('Refresh');
    point(refresh);
    const state = {operationId: task.operationId, panel, store, root, loadCount: store.loadCount, loaded: false};
    prep.schedulerJobs?.dispose?.();
    prep.schedulerJobs = state;
    const onLoad = (_store, _records, successful) => { state.loaded = successful === true; };
    if (typeof store.on === 'function' && typeof store.un === 'function') {
      store.on('load', onLoad);
      state.dispose = () => store.un('load', onLoad);
    }
    refresh.click();
    return true;
  }
  if (stage === 'refreshed') {
    const state = prep.schedulerJobs;
    need(state?.operationId === task.operationId && state.panel === panel, 'The refreshing scheduler tab changed');
    if (!state.loaded && state.root === root &&
        !(state.store === store && Number.isInteger(state.loadCount) && store.loadCount > state.loadCount)) return null;
  }
  const inventory = [...entries.values()].map(({item}) => item);
  const unchanged = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const expanded = root.isExpanded?.() ?? root.data?.expanded === true;
  if (remembering) {
    const matches = item => unchanged(item, entries.get(identity(item.user_name, item.guid))?.item);
    const affected = proof.output.affected ?? [];
    need(proof.output.total_observed === inventory.length && proof.output.items.every(matches) &&
      affected.every(item => command === 'delete' ? !entries.has(identity(item.user_name, item.guid)) : matches(item)),
    'The scheduler result changed before receipt verification');
    remember(inventory);
    return true;
  }
  if (verifying && prior && unchanged(prior.inventory, inventory) && expanded === proof.output.expanded)
    return {verified: proof};
  if (stage === 'group') {
    if (expanded === (command === 'expand')) return true;
    tree.getView?.()?.ensureVisible?.(root);
    const expander = one(all('[data-tid]', panel).filter(el =>
      el.getAttribute('data-tid').endsWith(';colCaption_Все_задачи;TreeExpander')), 'All tasks expander');
    expander?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
    click(expander);
    return true;
  }
  if (stage === 'group_changed' && expanded !== (command === 'expand')) return null;
  const selectionModel = tree.getSelectionModel?.();
  const view = tree.getView?.();
  const selected = selectionModel?.getSelection?.() ?? [];
  const selectedEntries = [...entries.values()].filter(({record}) => selected.includes(record));
  const targets = requested?.map(id => entries.get(id));
  const rowOf = record => {
    const row = view?.getNode?.(record);
    return visible(row) && view.getRecord(row) === record ? row : null;
  };
  const exactSelection = () => {
    need(targets?.length === selected.length && targets.every(entry => entry && selected.includes(entry.record) &&
      rowOf(entry.record)?.classList.contains('x-grid-item-selected')), 'The actual scheduler selection changed');
  };
  if (stage === 'inventory' || stage === 'updated_inventory') return inventory;
  if (['details', 'active_tab', 'watch_active', 'idle', 'open_delete', 'cancel_delete', 'confirm_delete'].includes(stage))
    return deletion(ui, {stage, task, prep, panel, tid, expected, inventory, targets, selectionModel, exactSelection, confirmation, messageBoxTid, click, button});
  if (stage === 'open_add' || stage === 'open_edit') {
    const adding = stage === 'open_add';
    if (!adding) exactSelection();
    const trigger = button(adding ? 'Add' : 'Edit');
    point(trigger);
    prep.schedulerJobs = {operationId: task.operationId, panel, opening: true, entryClicked: Date.now()};
    trigger.click();
    return true;
  }
  if (editorStage) {
    const state = prep.schedulerJobs;
    need(modal && state?.operationId === task.operationId && state.panel === panel &&
      (state.opening || state.modal === modal), 'The owned scheduler editor was replaced');
    if (!['create', 'cancel_add'].includes(command)) exactSelection();
    if (['editor:apply', 'editor:check'].includes(stage)) {
      need(prepared.packageNode?.ReadOnly === false, 'The prepared package became read-only');
      need(unchanged(inventory, expected.inventory), 'The scheduler inventory changed before Apply');
    }
    if (nodeStage) return nodeSelector(ui, {stage: stage.slice(5), modal, selector, task, state});
    const answer = editor(ui, {
      stage: fileStage ? stage : stage.slice(7), modal, task, expected: expected?.properties, selector, state,
    });
    if (stage === 'editor:wait' && answer) {
      state.modal = modal;
      state.opening = false;
    }
    return answer;
  }
  if (stage === 'plan' || stage === 'select') {
    const valid = targets?.length && new Set(requested).size === targets.length &&
      targets.every(entry => entry && rowOf(entry.record) &&
        (command === 'select' || entry.item.user_name === task.account) &&
        (package_path === undefined || entry.item.package_path === package_path));
    if (!valid && stage === 'plan') return {refused: 'Select unique visible scheduler rows. Changes require the signed-in owner.'};
    need(valid, 'The planned scheduler selection changed');
    if (stage === 'select') {
      const next = targets.map(({record}) => record);
      if (command === 'delete' && next.length === selected.length && next.every(record => selected.includes(record)))
        selectionModel.deselectAll();
      selectionModel.select(next, false);
    }
  }
  if (['selection', 'context', 'set_enabled', 'clone', 'navigate'].includes(stage)) {
    exactSelection();
  }
  if (stage === 'context') {
    const row = rowOf(targets.at(-1).record);
    const caption = one(all('td[data-tid]', row).filter(el => /;colCaption_[^;]+$/.test(el.getAttribute('data-tid'))),
      'scheduler caption cell');
    return {point: point(caption ?? row)};
  }
  if (stage === 'navigate') {
    const menu = one(overlays.menus, 'scheduler context menu');
    if (!menu) return null;
    need(targets.length === 1 && unchanged(targets[0].item, expected) && expected.user_name === task.account,
      'The selected scheduler destination changed');
    const label = {open_package: 'Открыть пакет', open_node: 'Открыть узел в пакете',
      show_file: 'Показать пакет в папке'}[command];
    const el = one(all('[data-tid]', menu).filter(el =>
      /^mn;mn\.i(?:-[12])?$/.test(el.getAttribute('data-tid')) && ui.text(el) === label), 'scheduler destination');
    need(el, 'The requested scheduler destination is unavailable');
    click(ui.control(menu, el.getAttribute('data-tid'), label));
    return true;
  }
  if (stage === 'set_enabled' || stage === 'clone') {
    need(prepared.packageNode?.ReadOnly === false, 'The prepared package became read-only');
    need(unchanged(inventory, expected) && targets.every(({item}) => item.user_name === task.account &&
      (stage === 'clone' || item.enabled === (command === 'disable'))), 'The addressed rows changed before the gesture');
    if (stage === 'clone') {
      need(targets.length === 1, 'Clone needs one exact definition');
      click(button('Clone'));
      return true;
    }
    const menu = one(overlays.menus, 'scheduler context menu');
    if (!menu) return null;
    const enabling = command === 'enable';
    const name = enabling ? 'Enable' : 'Disable';
    const label = enabling ? 'Разрешить' : 'Запретить';
    const el = one(all('[data-tid]', menu).filter(item => {
      const itemTid = item.getAttribute('data-tid');
      return (itemTid === 'SchedulerForm;mni' + name || /^mn;mn\.i(?:-\d+)?$/.test(itemTid)) &&
        [label, label + ' выполнение'].includes(ui.text(item));
    }), 'scheduler permission menu item');
    need(el, 'The expected permission menu item is unavailable');
    click(ui.control(menu, el.getAttribute('data-tid'), ui.text(el)));
    return true;
  }
  if (stage === 'enabled_changed') {
    const desired = command === 'enable';
    const matches = targets?.every(entry => entry?.item.user_name === task.account && entry.item.enabled === desired);
    if (!matches) return null;
    need(inventory.length === expected.length && expected.every(item => {
      const id = identity(item.user_name, item.guid);
      const actual = entries.get(id)?.item;
      return unchanged(actual, requested.includes(id) ? {...item, enabled: desired, next_start_time: actual?.next_start_time ?? null} : item);
    }), 'The permission command changed other scheduler properties');
  }
  if (stage === 'cloned') {
    const previousIds = new Set(expected.map(item => identity(item.user_name, item.guid)));
    const extras = inventory.filter(item => !previousIds.has(identity(item.user_name, item.guid)));
    if (!extras.length) return null;
    const [copy] = extras;
    const source = expected.find(item => requested.includes(identity(item.user_name, item.guid)));
    need(extras.length === 1 && inventory.length === expected.length + 1 &&
      expected.every(item => unchanged(item, entries.get(identity(item.user_name, item.guid))?.item)) &&
      copy.user_name === task.account && copy.enabled === source.enabled && !copy.next_start_time &&
      copy.package_path === source.package_path && copy.node_key === source.node_key &&
      copy.node_guid === source.node_guid && copy.node_name === source.node_name, 'The new task identity or target is unverified');
    return copy;
  }
  const result = Array.from(entries).filter(([id, {item}]) => (!requested || requested.includes(id)) &&
    (package_path === undefined || item.package_path === package_path)).map(([, {item}]) => item);
  const items = [];
  let size = 0;
  for (const row of result) {
    size += JSON.stringify(row).length;
    if (size > 4600 || items.length === 50) break;
    items.push(row);
  }
  const controls = Object.fromEntries(['Add', 'Edit', 'Clone', 'Run', 'Stop', 'Delete', 'Refresh'].map(name => {
    const el = ui.inside(panel, tid + ';btn' + name);
    const enabled = el && native(el) && native(el).isDisabled?.() !== true && native(el).disabled !== true &&
      !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
    return [name.toLowerCase(), Boolean(enabled)];
  }));
  const selection = selectedEntries.map(({item: {user_name, guid}}) => ({user_name, guid}));
  return {source_panel: 'SchedulerForm;trpJobs', total_observed: records.length, selection, controls,
    complete: items.length === result.length, truncated: items.length !== result.length,
    expanded, items};
}
