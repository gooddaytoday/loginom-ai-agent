export function bindKafkaSurface(task, runtime, spec, guid, formFor, allowedPropertyFn, safePath, guard, binding, secrets) {
  const ui = runtime(task);
  const original = ui.requireSession();
  const { workflow, card, prefix, pkg, prep, app, conn, main, owner, tab } = original;
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    original.model?.FDiagram?.FIsSubmodel !== true, 'KAFKA_ROOT_REQUIRED');
  const ext = globalThis.bg.ext;
  const listTid = prefix + ';ConnectionsViewWizard';
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const innerTid = wizardTid + ';KafkaConnectionWizard';
  const treeTid = listTid + ';pnlConnectionsTree';
  const vendor = treeTid + ';headercontainer;text_Источники_данных>Веб-сервисы';
  const icon = 'bg-vendor-icon-kafkaconnection';
  const panelTid = 'MF;MapTreeForm';
  const navigatorTid = 'MF;cntMain;tlbMainToolbar;btnNavigator';
  const exact = (tid, root = document) => ui.inside(root, tid);
  const suffix = (root, end) => root && ui.one(ui.all('[data-tid]', root)
    .filter(el => el.getAttribute('data-tid')?.endsWith(end)));
  const select = (el, cmp = ui.native(el), scope) => {
    if (!ui.visible(el) || el.disabled || el.readOnly || cmp?.readOnly || cmp?.disabled ||
        el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    if (el.id) return '#' + CSS.escape(el.id) + ':visible';
    const tid = el.getAttribute('data-tid');
    const scopeId = scope?.id;
    if (!tid || exact(tid, scopeId ? scope : document) !== el) return null;
    const selector = '[data-tid=' + JSON.stringify(tid) + ']:visible';
    return scopeId ? '#' + CSS.escape(scopeId) + ' ' + selector : selector;
  };
  const nav = binding(task, runtime, guid, () => true, { label: 'Title', path: 'ConnectionPath', group: 'Group' }, () => null);
  const diagram = original.model.FDiagram;
  const bindForm = formFor(ui, spec, select, (name, value) => allowedPropertyFn(name, value, safePath));
  const id = async model => guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const samePairs = (a, b) => a && b && a.length === b.length &&
    a.every((pair, i) => pair[0] === b[i][0] && pair[1] === b[i][1]);
  const sameForm = (a, b) => a && b && samePairs(a.params, b.params) &&
    Object.keys(a.values).every(name => a.values[name] === b.values[name]);
  let target, dragBaseline, submission, gridMenuArmed, fileField, previousFilePath, otherFile, savedDraft, listDraft, initialForm, gridBefore, gridRecords, enteredPassword;

  let openingToggle, ownedNavigator, pendingNavigatorRow, reachedModule;

  function navigatorBackdrop(panel, tree, toggle, overlay) {
    const [mask] = overlay.blockingMasks;
    const nativePanel = ui.native(panel);
    // Studio 7.4.2 binds this sibling backdrop to the native Navigator panel.
    const owned = mask && overlay.blockingMasks.length === 1 && !overlay.dialogs.length && !overlay.menus.length &&
      ui.native(toggle)?.pressed === true && tree && panel?.contains(tree) &&
      nativePanel?.$className === 'bg.app.view.MapTreeForm' && mask === nativePanel.zIndexManager?.mask?.dom &&
      mask.matches('div.x-mask.x-border-box:not(.x-mask-msg):not(.bg-mask-message)') &&
      mask.getAttribute('data-tid') === null && !ui.text(mask) &&
      mask.parentElement === panel.parentElement && mask.parentElement === document.body &&
      document.body.getAttribute('data-tid') === 'MF';
    return owned ? mask : null;
  }

  function moduleCrumb() {
    return select(ui.one(ui.all('[data-tid]').filter(el =>
      el.getAttribute('data-tid')?.startsWith(prefix + ';cnrNaviMode;b.s_') &&
      ui.native(el)?._node?.data?.node === module)));
  }

  function availableNavigator() {
    if (exact(panelTid) || exact(panelTid + ';tree')) return null;
    const toggle = exact(navigatorTid), nativeToggle = ui.native(toggle);
    const selector = select(toggle, nativeToggle);
    return selector && nativeToggle?.pressed === false ? { selector, toggle, nativeToggle } : null;
  }

  function moduleNavigatorRow(overlay) {
    if (overlay.dialogs.length || overlay.menus.length) return null;
    const panel = exact(panelTid), tree = exact(panelTid + ';tree', panel);
    if (!tree) return null;
    const nativePanel = ui.native(panel);
    const owned = ownedNavigator?.surface;
    let mask;
    if (ownedNavigator) {
      const toggle = exact(navigatorTid), nativeToggle = ui.native(toggle);
      ui.need(toggle === ownedNavigator.toggle && nativeToggle === ownedNavigator.nativeToggle &&
        (!owned || panel === owned.panel && nativePanel === owned.nativePanel), 'KAFKA_CONTROL_CHANGED');
      if (nativeToggle.pressed !== true || nativePanel?.$className !== 'bg.app.view.MapTreeForm') return null;
      mask = navigatorBackdrop(panel, tree, toggle, overlay);
    }
    if (overlay.blockingMasks.length && (!mask || (owned?.mask && mask !== owned.mask))) return null;
    const nativeTree = ui.native(tree), render = nativeTree?.getView?.() ?? nativeTree;
    const candidate = ui.one(ui.all('[data-tid]', tree).flatMap(row => {
      const tid = row.getAttribute('data-tid');
      if (!tid?.startsWith(panelTid + ';colNavigation_') || !tid.endsWith(';TreeText')) return [];
      const item = render?.findItemByChild?.(row) ?? row.closest('[data-recordid]');
      const record = item && tree.contains(item) && render?.getRecord?.(item);
      return record?.data?.node === module ? [{ row, record }] : [];
    }));
    const selector = select(candidate?.row);
    if (!selector) return null;
    if (ownedNavigator) {
      ownedNavigator.surface ??= { panel, nativePanel };
      if (mask) ownedNavigator.surface.mask = mask;
    }
    return { ...candidate, selector, panel, tree, nativePanel, nativeTree };
  }

  function checkSession() {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.document === document && prep.receipts.get(task.sourceOperation) === original.prepare &&
      original.prepare.packageNode === pkg && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && card.tab?.el?.dom === tab &&
      tab.classList.contains('x-tab-active') && pkg.ReadOnly === false && pkg.PackageFileName === packageFile &&
      main.FReconnecting !== true && main.FMapTree.FServerConnection === conn &&
      conn.Connected === true && conn.UserName === task.account && conn.Session === owner.nativeSession &&
      conn.FRemoteSession === owner.remote && conn.FSession === owner.local, 'KAFKA_SESSION_CHANGED');
  }

  return async (command, value) => {
    checkSession();
    const controller = card.Controller, active = controller?.Node?.data?.node, view = controller?.FController;
    const root = view?.FView?.el?.dom;
    const screen = active === workflow ? 'scenario'
      : active === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list' : null;
    if (['moduleRoute', 'crumb', 'navigatorOpenReady', 'navigatorOpen', 'navigatorRow', 'navigatorRowClick'].includes(command)) {
      ui.need(prep.id === task.documentId && original.model.FDiagram === diagram, 'KAFKA_SESSION_CHANGED');
      if (!screen || screen !== value.screen || !ui.visible(root)) return null;
      const overlay = ui.classifyOverlays();
      // Navigation requires a clear screen even if the Kafka list can tolerate its own background mask.
      const quiet = !overlay.hasBlockingOverlay;
      if (command === 'moduleRoute' || command === 'crumb') {
        if (command === 'moduleRoute') openingToggle = ownedNavigator = pendingNavigatorRow = reachedModule = null;
        if (!quiet) return null;
        const crumb = moduleCrumb();
        if (command === 'crumb') return crumb;
        if (crumb) return ['crumb', crumb];
        const candidate = moduleNavigatorRow(overlay);
        if (candidate) {
          pendingNavigatorRow = { ...candidate, controller, view, root, active };
          return ['navigatorRow', candidate.selector];
        }
        const navigator = availableNavigator();
        if (!navigator) return null;
        openingToggle = { ...navigator, controller, view, root, active };
        return ['navigator', navigator.selector];
      }
      // Only the pinned connections list's own background mask can defer a prepared gesture.
      const listMasked = screen === 'list' && overlay.blockingMasks.includes(root) &&
        root.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
      if (command === 'navigatorOpenReady' || command === 'navigatorOpen') {
        const navigator = availableNavigator();
        ui.need(navigator && openingToggle && navigator.toggle === openingToggle.toggle &&
          navigator.nativeToggle === openingToggle.nativeToggle && navigator.selector === openingToggle.selector &&
          controller === openingToggle.controller && view === openingToggle.view && root === openingToggle.root &&
          active === openingToggle.active, 'KAFKA_CONTROL_CHANGED');
        const { selector, toggle } = navigator;
        if (command === 'navigatorOpenReady') return quiet ? selector : null;
        if (Date.now() >= value.deadline || selector !== value.selector) return null;
        if (!quiet) {
          return listMasked && overlay.blockingMasks.length === 1 && !overlay.dialogs.length && !overlay.menus.length
            ? 'list-masked' : null;
        }
        const crumb = moduleCrumb();
        if (crumb) return ['crumb', crumb];
        if (!ui.hitPoint(toggle)) return null;
        ownedNavigator = openingToggle;
        toggle.click();
        return true;
      }
      const waitingForList = command === 'navigatorRowClick' && listMasked;
      const candidate = moduleNavigatorRow(waitingForList
        ? { ...overlay, blockingMasks: overlay.blockingMasks.filter(mask => mask !== root) }
        : overlay);
      if (!candidate) return null;
      if (command === 'navigatorRow') {
        pendingNavigatorRow = { ...candidate, controller, view, root, active };
        return candidate.selector;
      }
      const pinned = pendingNavigatorRow;
      if (!pinned || Date.now() >= value.deadline || candidate.selector !== value.selector ||
          pinned.row !== candidate.row || pinned.record !== candidate.record || pinned.panel !== candidate.panel ||
          pinned.tree !== candidate.tree || pinned.nativePanel !== candidate.nativePanel ||
          pinned.nativeTree !== candidate.nativeTree || pinned.controller !== controller || pinned.view !== view ||
          pinned.root !== root || pinned.active !== active) return null;
      if (waitingForList) return 'list-masked';
      if (!ui.hitPoint(candidate.row)) return null;
      pendingNavigatorRow = null;
      candidate.row.click();
      return true;
    }
    const parent = active?.ParentNode;
    const sameView = () => controller === card.Controller && controller.Node?.data?.node === active &&
      controller.FController === view;
    const wizardId = parent?.ParentNode === connections && view?.FModelNode === parent.FConnectionNode
      ? await id(parent) : null;
    if (!sameView()) return null;
    if (!target && dragBaseline && wizardId && !dragBaseline.includes(wizardId) &&
        exact(innerTid, exact(wizardTid))) target = wizardId;
    const wizard = target && wizardId === target ? exact(wizardTid) : null;
    const inner = wizard && exact(innerTid, wizard);
    const where = screen ?? (active === module ? 'module' : inner ? 'wizard' : null);
    const overlay = ui.classifyOverlays({ ownedWizard: wizard });
    const blocks = el => ![document.body, wizard, inner, root].includes(el) ||
      !el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
    const quiet = !overlay.foreignDialogs.length && !overlay.menus.length && !overlay.blockingMasks.some(blocks);
    if (command === 'navigatorReturn') {
      ui.need(prep.id === task.documentId && original.model.FDiagram === diagram, 'KAFKA_SESSION_CHANGED');
      if (where !== 'module' || !ui.visible(root) || Date.now() >= value.deadline ||
          (reachedModule && (view !== reachedModule.view || root !== reachedModule.root))) return null;
      const panel = exact(panelTid), owned = ownedNavigator?.surface;
      const hidden = !panel && !ui.visible(owned?.panel);
      if (hidden && quiet && !value.settling) return 'done';
      const toggle = exact(navigatorTid);
      if (!owned || ui.native(owned.panel) !== owned.nativePanel ||
          toggle !== ownedNavigator.toggle || ui.native(toggle) !== ownedNavigator.nativeToggle) return null;
      if (hidden) {
        if (!owned.mask || !owned.panel.isConnected || overlay.dialogs.length || overlay.menus.length) return null;
        const { blockingMasks } = overlay;
        if (quiet && !blockingMasks.length) return 'done';
        if (blockingMasks.length !== 1 || blockingMasks[0] !== owned.mask ||
            owned.nativePanel?.zIndexManager?.mask?.dom !== owned.mask) return null;
        reachedModule ??= { view, root };
        return 'settling';
      }
      if (value.settling || panel !== owned.panel) return null;
      const mask = navigatorBackdrop(panel, exact(panelTid + ';tree', panel), toggle, overlay);
      if (!mask || (owned.mask && mask !== owned.mask)) return null;
      owned.mask ??= mask;
      const selector = select(toggle);
      if (!selector) return null;
      reachedModule ??= { view, root };
      if (!value.selector) return selector;
      if (selector !== value.selector || !ui.hitPoint(toggle)) return null;
      // Keep the final ownership check and the toggle in the same browser turn.
      toggle.click();
      return 'sent';
    }
    const form = inner && bindForm(inner, innerTid, wizard, blocks);
    if (command === 'where') return where;
    if (command === 'quiet') return quiet;
    if (command === 'dragCard' && form && quiet && dragBaseline) return target;
    if (command === 'busy') {
      return !overlay.dialogs.length && !overlay.menus.length &&
        overlay.blockingMasks.some(el => el.matches('.x-mask-msg'));
    }
    if (command === 'target' && where === 'list' && quiet) {
      target = value;
      return true;
    }

    const normal = globalThis.Ext.Msg, error = ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
    const [dialog] = overlay.dialogs;
    const box = ui.native(dialog);
    const front = globalThis.Ext.WindowManager?.getActive?.()?.el?.dom;
    const modalOverlay = dialog && ui.classifyOverlays({ ownedWizard: wizard, expectedModal: dialog });
    const modalReady = overlay.dialogs.length === 1 && (!front || front === dialog) &&
      !modalOverlay.foreignDialogs.length && !modalOverlay.menus.length &&
      modalOverlay.blockingMasks.every(el => !blocks(el) || el.matches('.x-mask-msg'));
    const freshNormal = modalReady && box && box === normal && submission && box.cfg !== submission.normal;
    const freshError = modalReady && box && box === error && submission && box.cfg !== submission.error;
    const pending = submission?.command;
    const message = () => ui.text(box?.msg?.el?.dom ?? suffix(dialog, ';cnt;cnt;cmp') ?? suffix(dialog, ';cnt;cnt') ?? dialog);
    const testPassed = freshNormal && pending === 'test' &&
      ['Тестирование соединения', 'Loginom ' + task.build].includes(box.cfg?.title ?? box.title) &&
      message() === 'Тестирование соединения прошло успешно';
    const response = testPassed ? { test_passed: true }
      : freshError && ['test', 'connect', 'disconnect', 'apply'].includes(pending) ? {
        diagnostic: (message() + ' ' + ui.text(dialog)).includes('Не удалось подключится к кластеру Kafka')
          ? 'KAFKA_TRANSPORT_ERROR' : 'KAFKA_STUDIO_REJECTED',
      } : null;
    const button = (name, caption) => {
      const el = suffix(dialog, ';tlb;' + name);
      return /^msgbox(?:-\d+)?;tlb;/.test(el?.getAttribute('data-tid') ?? '') &&
        ui.text(el) === caption && select(el);
    };

    if (pending === 'configure' && where === 'list' && freshNormal &&
        message().includes('Настройка узла приведет к его деактивации.')) {
      if (command === 'deactivateYes' && task.parameters.allow_deactivate) return button('yes', 'Да');
      if (command === 'deactivateNo') return button('cancel', 'Нет') || button('no', 'Нет');
    }
    if (command === 'result') return response;
    if (command === 'resultOK') return response && button('ok', 'OK');
    if ((command === 'closeYes' || command === 'closeNo') && freshNormal && pending === 'close' && wizard) {
      const close = ui.findCloseConfirmDialog({ prep, ownedWizard: wizard });
      if (close?.dialog !== dialog && message() !== 'Вы действительно хотите закрыть мастер настройки?') return null;
      if (command === 'closeYes') return close ? select(close.yesButton) : button('yes', 'Да');
      return button('no', 'Нет');
    }

    if (pending === 'gridClear' && freshNormal && form &&
        (box.cfg?.title ?? box.title) === 'Удаление' &&
        message() === 'Вы действительно хотите удалить все параметры?') {
      if (command === 'gridClearYes') return button('yes', 'Удалить') || button('yes', 'Да');
      if (command === 'gridClearNo') return button('no', 'Нет');
    }
    const gridMenu = overlay.menus[0];
    const menuReady = gridMenuArmed && form && overlay.menus.length === 1 &&
      !overlay.foreignDialogs.length && !overlay.blockingMasks.some(blocks);
    const menuClear = menuReady && select(suffix(gridMenu, ';btnDeleteAll'));
    if (command === 'gridMenuClear') return menuClear;
    if (command === 'gridMenuDelete') {
      return menuReady && form.selectedIndexes(value) && select(suffix(gridMenu, ';btnDelete'));
    }
    if (command === 'arm' && value === 'gridClear' && menuClear) {
      gridMenuArmed = false;
      submission = { command: value, normal: normal?.cfg, error: error?.cfg };
      return true;
    }

    const file = fileField && modalReady && dialog === exact('OpenDialogForm') &&
      box?.$className === 'bg.filedialog.view.OpenDialogForm' && box.modal === true ? dialog : null;
    if (file && command === 'fileName') return select(ui.native(exact('OpenDialogForm;edtFileName', file))?.inputEl?.dom);
    if (file && ['fileOpen', 'fileCancel'].includes(command)) {
      return select(exact('OpenDialogForm;' + (command === 'fileOpen' ? 'btnOpen' : 'btnCancel'), file));
    }
    if (command === 'option' && form) return form.control(['option', ...value]);
    const editorElement = ui.one(ui.all('.x-grid-editor'));
    if (form && quiet && editorElement && command === 'gridEditor') {
      return select(ui.one(ui.all('input[type="text"]', editorElement)));
    }
    if (!quiet || (form && editorElement)) return null;

    const listArm = command === 'arm' && !form && task.parameters.scope === 'list' &&
      ['test', 'connect'].includes(value);
    if (command === 'arm' && !listArm) {
      if (value === 'gridMenu') gridMenuArmed = true;
      if (value === 'configure') enteredPassword = undefined;
      if (['test', 'connect', 'apply'].includes(value)) {
        const problem = form ? form.submitError(guard, enteredPassword, value) : 'KAFKA_FORM_UNAVAILABLE';
        if (problem) throw Error(problem);
        if (!sameForm(savedDraft, form.snapshot())) return null;
      }
      submission = { command: value, normal: normal?.cfg, error: error?.cfg };
      return true;
    }
    if (form) {
      if (command === 'input' || command === 'picker') return form.control([command, value]);
      if (['resetTitle', 'test'].includes(command)) return form.control([command]);
      if (['apply', 'connect', 'close'].includes(command)) {
        const name = { apply: 'btnDone', connect: 'btnExecute', close: 'btnClose' }[command];
        return select(exact(wizardTid + ';' + name, wizard));
      }
      if (command === 'matches') return form.read(value[0]) === value[1];
      if (command === 'authoredSecret') {
        const input = form.secretInput(value);
        const wanted = secrets[value] ?? '';
        if (!input || input.value !== wanted) return false;
        if (value === 'password') enteredPassword = wanted || undefined;
        return true;
      }
      if (command === 'fileField') {
        fileField = value;
        previousFilePath = form.read(value);
        const other = value === 'cert_path' ? 'key_path' : 'cert_path';
        otherFile = [other, form.read(other)];
        return typeof previousFilePath === 'string' && typeof otherFile[1] === 'string';
      }
      if (command === 'fileApplied') {
        if (fileField !== value[0] || form.read(value[0]) !== (value[1] ?? previousFilePath) ||
            form.read(otherFile?.[0]) !== otherFile?.[1]) return false;
        fileField = null;
        return true;
      }
      const state = form.snapshot();
      if (command === 'snapshot' && state) {
        const { protocol, mechanism, label_mode, brokers, username, cert_path, key_path, comment } = state.values;
        if (value === 'initial') initialForm = state;
        if (value === 'draft') savedDraft = state;
        if (value === 'list') {
          if (protocol.startsWith('SASL')) throw Error('KAFKA_SASL_INCOMPLETE');
          listDraft = { id: target, state, passwordUnneeded: true };
        }
        if (value === 'applied' && !sameForm(savedDraft, state)) return null;
        if (value === 'discarded' && !sameForm(initialForm, state)) return null;
        return {
          protocol, mechanism, label_mode, brokers_set: Boolean(brokers.trim()), username_set: Boolean(username.trim()),
          cert_configured: Boolean(cert_path), key_configured: Boolean(key_path), comment_set: Boolean(comment),
          property_count: state.params.length, blocked_properties: state.blockedProperties,
        };
      }
      if (command === 'autoTitle') {
        const brokers = form.read('brokers');
        return form.read('label_mode') !== 'auto' ||
          (typeof brokers === 'string' && (brokers ? form.read('title')?.includes(brokers) : form.read('title') === 'Kafka'));
      }
      if (command === 'gridCount') return form.params?.length;
      if (command === 'gridBefore') {
        gridBefore = form.params;
        gridRecords = form.records?.slice();
        return Array.isArray(gridBefore);
      }
      if (command === 'gridCheck') {
        if (!gridBefore || !form.params) return null;
        if (value.action === 'clear') return form.params.length === 0;
        const expected = gridBefore.slice();
        if (value.action === 'add') {
          if (form.params.length !== gridBefore.length + 1) return false;
          if (!value.written) return samePairs(expected, form.params.slice(0, -1)) &&
            /^param\d+$/.test(form.params.at(-1)?.[0]);
          expected.push([value.name, value.value]);
        }
        if (value.action === 'edit' && !value.discard) expected[value.index] = [value.name, value.value];
        if (value.action === 'delete') expected.splice(value.index, 1);
        if (value.action === 'delete_selected') {
          const retained = (_, i) => !value.indices.includes(i);
          return samePairs(expected.filter(retained), form.params) &&
            gridRecords.filter(retained).every((record, i) => record === form.records[i]);
        }
        if (value.action === 'move') {
          const destination = value.index + (value.direction === 'up' ? -1 : 1);
          if (form.records[destination] !== gridRecords[value.index]) return false;
          const [row] = expected.splice(value.index, 1);
          expected.splice(destination, 0, row);
        }
        return samePairs(expected, form.params);
      }
      if (command === 'findCA') {
        const indexes = form.params?.flatMap(([name], i) => name === 'ssl.ca.location' ? [i] : []);
        if (indexes?.length > 1) throw Error('KAFKA_PROPERTY_BLOCKED');
        return indexes ? { index: indexes[0] ?? null } : null;
      }
      if (['gridAdd', 'gridDelete', 'gridCell', 'gridRow', 'gridDeleteSelected', 'gridMove', 'gridClear'].includes(command)) {
        return form.control([command, ...(value ?? [])]);
      }
      return null;
    }

    if (command === 'tile' && where) return nav(command, value);
    if (where !== 'list' || !ui.visible(root)) return null;
    const store = ext.GetStoreSource?.(view.Store) ?? view.Store;
    const inspected = ui.readCompleteStoreRows(store);
    const range = store?.getRange?.();
    const records = inspected.complete ? inspected.items : inspected.reason === 'store_not_loaded' &&
      store?.isLoaded === undefined && store?.loadCount === undefined && store?.complete === undefined &&
      Array.isArray(range) && range.length === store?.getCount?.() && range.length <= 200 &&
      !(store.getTotalCount?.() > range.length) && !store.isFiltered?.() ? range : null;
    if (!records) return null;
    const kafka = records.filter(record => record.data?.IconCls === icon && record.data.Group === 'Kafka');
    const ids = await Promise.all(kafka.map(record => id(record.data.Data)));
    checkSession();
    if ((ext.GetStoreSource?.(view.Store) ?? view.Store) !== store) return null;
    const refreshed = store?.getRange?.();
    const fresh = ui.classifyOverlays();
    if (!sameView() || fresh.foreignDialogs.length || fresh.menus.length || fresh.blockingMasks.some(blocks) || !ids.every(Boolean) ||
        new Set(ids).size !== ids.length || refreshed?.length !== records.length ||
        !records.every((record, i) => refreshed[i] === record)) return null;
    const rows = kafka.map(({ data }, i) => ({
      connection_id: ids[i], status: spec.statuses[data.ConnectionStatus],
      blank: data.Title === 'Kafka' && data.ConnectionPath === '' && data.GeneratedTitle === true && data.ConnectionStatus === 0,
    }));
    if (rows.some(row => !row.status)) return null;
    if (command === 'rows') return { total: records.length, rows };
    if (command === 'dragArm' && task.parameters.create_via === 'drag' && records.length < 200) {
      dragBaseline = ids;
      return true;
    }
    if (command === 'vendorDrop') return select(exact(listTid + ';cntTile;ListView', root));
    if (['catalog', 'vendor', 'vendorExpand', 'showVendors'].includes(command) && records.length < 200) {
      const treeEl = exact(treeTid, root);
      if (!treeEl) {
        const show = select(exact(listTid + ';tbrActions;btnShowVendors', root));
        if (command === 'showVendors') return show;
        return command === 'catalog' && show ? 'hidden' : null;
      }
      if (command === 'showVendors') return null;
      const tree = view.Items?.pnlConnectionsTree ?? view.FCustomItems?.pnlConnectionsTree ?? ui.native(treeEl);
      const treeStore = tree?.getStore?.();
      if (!treeStore || treeStore.isLoading?.()) return null;

      const leaves = ui.all('[data-tid=' + JSON.stringify(vendor + '>Kafka;TreeText') + ']', treeEl);
      if (leaves.length) {
        const [leaf] = leaves;
        const selector = leaves.length === 1 && ui.text(leaf) === 'Kafka' && select(leaf);
        if (!selector) return null;
        return command === 'vendor' ? selector : 'visible';
      }
      if (command === 'vendor') return null;
      const expander = exact(vendor + ';TreeExpander', treeEl);
      const selector = select(expander);
      if (!selector) return null;
      const render = tree.getView?.() ?? tree;
      const row = render.findItemByChild?.(expander) ?? expander.closest('tr,[role="row"]');
      const expanded = row && render.getRecord?.(row)?.isExpanded?.();
      const aria = expander.closest('tr[aria-expanded],[role="row"][aria-expanded]')?.getAttribute('aria-expanded');
      if (expanded === true || aria === 'true' || expander.closest('.x-grid-tree-node-expanded')) return null;
      if (expanded !== false && aria !== 'false') return null;
      return command === 'catalog' ? 'collapsed' : selector;
    }
    const index = ids.indexOf(target);
    const record = kafka[index];
    if (!record) return null;
    const data = record.data;
    const matches = expected => expected && data.ConnectionPath === expected.values.brokers &&
      data.Title === expected.values.title && data.GeneratedTitle === (expected.values.label_mode === 'auto') &&
      (data.LongDesc ?? '') === expected.values.comment;
    if (command === 'rowMatches' || command === 'networkRow') {
      const expected = value === 'list' ? listDraft?.state : savedDraft;
      if (command === 'rowMatches') return matches(expected);
      return !fresh.dialogs.length && (!value || matches(expected)) ? rows[index] : null;
    }
    const list = view.ListView, render = list?.getView?.() ?? list, element = render?.getNode?.(record);
    if (command === 'row') return root.contains(element) && render.getRecord?.(element) === record && select(element);
    const listControl = listArm ? (value === 'test' ? 'listTest' : 'listConnect') : command;
    const name = { open: 'btnConfigConnection', listTest: 'btnTestConnection', listConnect: 'btnConnect' }[listControl];
    if (!name) return null;
    if (task.parameters.scope === 'list' && task.parameters.action !== 'disconnect' &&
        ['listTest', 'listConnect'].includes(listControl) &&
        (listDraft?.id !== target || !matches(listDraft?.state))) return null;
    const selected = ext.GetSelectedGridRecords?.(list);
    const activeStatus = rows[index].status === 'on';
    if (selected?.length !== 1 || selected[0] !== record ||
        (listControl !== 'listConnect' && activeStatus &&
          !(listControl === 'open' && task.parameters.allow_deactivate)) ||
        (listControl === 'listConnect' && activeStatus !== (task.parameters.action === 'disconnect'))) return null;
    const selector = select(exact(listTid + ';tbrActions;' + name, root));
    if (!listArm) return selector;
    if (!selector || !listDraft.passwordUnneeded || listDraft.state.blockedProperties ||
        !listDraft.state.values.brokers.trim()) return null;
    submission = { command: value, normal: normal?.cfg, error: error?.cfg };
    return true;
  };
}
