// Internal XML/XSD acceptance observer. Unverifiable reads return null without a native diagnostic.
export async function readActiveXsdConnection(task, runtime, connectionId) {
  try {
    const ui = runtime(task);
    const { bg } = globalThis;
    const guidKey = value => {
      if (typeof value !== 'string') return null;
      const bare = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
      return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bare) ? bare.toLowerCase() : null;
    };
    const key = guidKey(connectionId);
    if (!key) return null;
    const cast = (value, type) => value && type ? globalThis.safeCast(value, type) : null;

    function sessionScope() {
      const session = ui.requireSession();
      const { conn, pkg } = session;
      return { ...session, nativeSession: conn.Session, remoteSession: conn.FRemoteSession,
        localSession: conn.FSession, packageFile: pkg.PackageFileName };
    }

    async function resolve({ workflow, pkg, model }) {
      const module = workflow.ParentNode, list = module?.FConnectionsNode;
      const rootBound = () => workflow.ParentNode === module && module.FWorkflowNode === workflow &&
        module.ParentNode === pkg && module.FConnectionsNode === list && model?.FDiagram?.FIsSubmodel !== true;
      if (!list || !rootBound()) return null;
      const cards = list.FSubNodes?.FItems;
      if (!Array.isArray(cards)) return null;
      const entries = await Promise.all([...cards].map(async card => {
        const node = card.FConnectionNode;
        const guid = await node.Guid;
        return { card, node, guid, key: guidKey(guid) };
      }));
      if (entries.some(entry => !entry.key)) return null;
      const stillBound = () => {
        const current = list.FSubNodes?.FItems;
        return rootBound() && Array.isArray(current) && current.length === entries.length &&
          entries.every(({ card, node }, i) => current[i] === card && card.ParentNode === list &&
            card.FConnectionNode === node);
      };
      // Check for aliases when counting matches, then require the exact native GUID.
      const [match, duplicate] = entries.filter(entry => entry.key === key);
      if (match?.guid !== connectionId || duplicate || !stillBound()) return null;
      const { card, node, guid } = match;
      const component = await node.Component;
      const engine = await component?.Engine;
      const nativeEngine = await cast(engine, bg.IBGModelConnectionComponentEngine);
      const connection = await nativeEngine?.Connection;
      const xsd = await cast(connection, bg.IBGXSDFilesConnection);
      const config = await cast(connection, bg.IBGXSDFilesConnectionConfigurator);
      const storage = await config?.RootFileStorage;
      const derived = await cast(storage, bg.IBGDerivedFileStorage);
      // Studio 7.4.2 reports native node status 4 for an active connection.
      if (!derived || await node.Status !== 4 || await xsd?.Connected !== true) return null;
      return { guid, config, derived, stillBound, identity: [
        module, list, card, node, component, engine, nativeEngine, connection, xsd, config, storage, derived,
      ] };
    }

    const session = sessionScope();
    const before = await resolve(session);
    if (!before?.stillBound()) return null;
    const nativeFiles = await before.config.XSDFiles;
    if (!Array.isArray(nativeFiles)) return null;
    const files = [...nativeFiles];
    if (!files.every(file => typeof file === 'string')) return null;
    const use_base_file_storage_icon = await before.derived.UseBaseFileStorage;
    if (typeof use_base_file_storage_icon !== 'boolean') return null;
    const after = await resolve(session);
    const current = sessionScope();
    if (!after?.stillBound() || !before.identity.every((value, i) => value === after.identity[i]) ||
        !Object.keys(session).every(key => session[key] === current[key])) return null;
    return { connection_id: before.guid, files, active: true, use_base_file_storage_icon, identity_confirmed: true };
  } catch {
    return null;
  }
}

export function xsdSurface(task, runtime, guid, statuses) {
  const ui = runtime(task);
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const ext = globalThis.bg.ext;
  const listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const tagged = root => root ? ui.all('[data-tid]', root) : [];
  const exact = tid => ui.one(ui.exact(tid));
  const tid = el => el?.getAttribute('data-tid');
  const within = (root, suffix) => ui.one(tagged(root).filter(el => tid(el).endsWith(';' + suffix)));
  const selector = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || cmp?.disabled || cmp?.readOnly ||
        el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el
      ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const id = async node => guid(node) ?? guid(await node?.Guid) ?? guid(await node?.FConnectionNode?.Guid);
  const selected = grid => ext.GetSelectedGridRecords?.(grid) ?? grid?.getSelectionModel?.()?.getSelection?.() ?? [];
  const ownedRow = (render, record, root) => {
    const node = record && render?.getNode?.(record);
    return node && root?.contains(node) && render.getRecord?.(node) === record && ui.visible(node) ? node : null;
  };
  let pendingScroll;
  const revealRow = (grid, render, record, root) => {
    const now = Date.now();
    if (pendingScroll && (pendingScroll.grid !== grid || pendingScroll.record !== record ||
        now - pendingScroll.at >= 1000)) pendingScroll = null;
    let row = ownedRow(render, record, root);
    if (!row && record && !pendingScroll && grid?.ensureVisible) {
      // Reissuing ensureVisible during layout can supersede the buffered scroll.
      const request = pendingScroll = { grid, record, at: now };
      try {
        grid.ensureVisible(record, {
          animate: false, select: false, focus: false,
          callback: () => { if (pendingScroll === request) pendingScroll = null; },
        });
      } catch (error) {
        if (pendingScroll === request) pendingScroll = null;
        throw error;
      }
      row = ownedRow(render, record, root);
    }
    if (row) pendingScroll = null;
    return row;
  };
  const lockQueueIdle = scopes => scopes.every(scope => !scope ||
    Object.getOwnPropertySymbols(scope).every(sym => sym.description !== 'LockQueue' || scope[sym]?.IsEmpty !== false));
  let targets = [], submission, listView, removal, resetMenu;
  const removeIcon = 'img.x-action-col-icon.x-action-col-0.bg-icon-delete.bg-hidable-gridicon';
  const fileFields = ['edtFileName', 'cbbPathKind', 'edtAdjustedFileName', 'cbxFileType'];
  const wizardFields = ['cbxConnectionTitleMode', 'fldLabel', 'fldDescription'];
  const tools = { add: 'btnAdd', edit: 'btnEdit', up: 'btnUp', down: 'btnDown', connect: 'btnExecute', finish: 'btnDone' };
  const toolbar = ['btnConfigConnection', 'btnTestConnection', 'btnConnect', 'btnDeleteConnection'];

  function inventory(view) {
    const store = view?.Store, source = store && ext.GetStoreSource(store);
    if (store?.updating > 0 || source?.updating > 0) return null;
    if (!source || store.isLoading?.() || source.isLoading?.() || store.isBufferedStore || source.isBufferedStore ||
        store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging || source.getRemoteFilter?.() ||
        source.getProxy?.()?.enablePaging) return null;
    const records = source.getRange?.();
    return Array.isArray(records) && records.length <= 200 && records.length === source.getCount?.() &&
      !(source.getTotalCount?.() > records.length) ? [...records] : null;
  }

  function fileRows(store) {
    const source = store && ext.GetStoreSource(store);
    if (store?.updating > 0 || source?.updating > 0) return null;
    const complete = ui.readCompleteStoreRows(store, { maxItems: Infinity });
    if (complete.complete) return complete.items;
    // Local Studio grid sources can expose getRange without load tracking.
    const rows = store?.getRange?.();
    return complete.reason === 'store_not_loaded' && store?.isLoaded === undefined &&
      store?.complete === undefined && store?.loadCount === undefined && !store?.isFiltered?.() &&
      Array.isArray(rows) && rows.length === store?.getCount?.() &&
      !(store?.getTotalCount?.() > rows.length) ? rows : null;
  }

  return async (phase, value) => {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && prepare.packageNode === pkg && !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === false && pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    const stable = () => card.Controller === controller && controller.Node?.data?.node === current && controller.FController === view;
    const parent = current?.ParentNode;
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : targets.length === 1 && parent?.ParentNode === connections && view?.FModelNode === parent.FConnectionNode &&
        await id(parent) === targets[0] ? 'wizard' : null;
    if (!stable()) return null;
    if (where === 'list') listView = view;

    const root = view?.FView?.el?.dom, wizard = where === 'wizard' ? exact(wizardTid) : null;
    const errorInstance = ext.errormessage?.ErrorMsg?.FInstance;
    const normal = globalThis.Ext.Msg, error = errorInstance?.FMessageBox;
    const overlay = ui.classifyOverlays();
    const armed = operation => submission?.operation === operation;
    const wm = globalThis.Ext?.WindowManager, activeWindow = wm?.getActive?.();
    const activeEl = activeWindow?.el?.dom;
    const pickerEl = exact('OpenDialogForm') ??
      (activeEl?.isConnected && tid(activeEl) === 'OpenDialogForm' ? activeEl : null);
    const fileForm = ui.native(pickerEl);
    const nativePicker = fileForm?.$className === 'bg.filedialog.view.OpenDialogForm' && fileForm.modal === true;
    const pickerHidden = nativePicker && fileForm.isVisible?.() === false;
    const pickerClosing = pickerHidden && activeWindow === fileForm;
    const hiddenPicker = pickerHidden && !pickerClosing ? pickerEl : null;
    const picker = wizard && !pickerHidden ? pickerEl : null;
    const pickerOwned = picker && nativePicker && ['file', 'fileSubmit'].includes(submission?.operation);
    const blocked = pickerClosing || overlay.foreignDialogs.some(el => el !== hiddenPicker) ||
      overlay.menus.length > 0 || overlay.blockingMasks.length > 0;
    const uncoveredWizard = !blocked && !picker ? wizard : null;
    const gridEl = within(uncoveredWizard, 'grdXsdFiles'), gridView = within(uncoveredWizard, 'grdXsdFiles;tbl');
    const nativeView = ui.native(gridView), gridCmp = ui.native(gridEl);
    const grid = gridCmp?.getStore ? gridCmp : nativeView?.ownerGrid ?? nativeView;
    const activeWizard = view?.FActiveWizard, nativeWizard = ui.native(wizard);
    const wizardScopes = wizard ? [controller, view, view?.FView, view?.View, view?.GetUserFormView?.(), activeWizard,
      activeWizard?.View, activeWizard?.GetUserFormView?.(), view?.FChildWizard, nativeWizard] : [];
    // Studio can defer toolbar updates on the same queue without showing a mask.
    for (let owner = grid; owner && owner !== nativeWizard; owner = owner.ownerCt) wizardScopes.push(owner);
    const quiet = !blocked && !picker && lockQueueIdle(wizardScopes);
    const allowed = dialog => {
      const classified = ui.classifyOverlays({ ownedWizard: wizard ?? root, expectedModal: dialog });
      return !classified.menus.length && classified.blockingMasks.every(mask =>
        mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') &&
        ((where === 'list' && (mask === root || (armed('configure') && (mask === tab || mask === card.el?.dom)))) ||
          (armed('fileSubmit') && mask === picker))) &&
        classified.foreignDialogs.every(el => el === hiddenPicker || (armed('fileSubmit') && pickerOwned && el === picker));
    };
    const box = [normal, error].find(cmp => cmp && overlay.dialogs.includes(cmp.el?.dom));
    const boxEl = box?.el?.dom;
    const boxOwned = boxEl && submission && box.cfg !== (box === normal ? submission.normal : submission.error) && allowed(boxEl);
    const title = box?.cfg?.title ?? box?.title;
    const msg = ui.text(box?.msg?.el?.dom ?? boxEl);
    const errorBody = box && box === error
      ? ui.text(errorInstance.FMessages?.el?.dom) || ui.text(box.promptContainer?.el?.dom) : '';
    const message = errorBody && msg && !errorBody.includes(msg) ? msg + ' ' + errorBody
      : errorBody || msg || (box === error ? ui.text(boxEl) : '');
    const duplicateMessage = boxOwned && armed('fileSubmit') && box === error && (
      errorInstance.FMessages?.el?.dom?.textContent?.trim() || box.promptContainer?.el?.dom?.textContent?.trim() ||
      box.msg?.el?.dom?.textContent?.trim() || boxEl.textContent?.trim());
    const duplicatePath = /^Файл с именем "(.+)" не может быть добавлен,\s*вероятно он уже есть в списке[.!]?$/
      .exec(duplicateMessage ?? '')?.[1];
    const duplicate = duplicatePath?.replaceAll('\\', '/') === submission?.expectedFile && Boolean(duplicatePath);
    const passed = boxOwned && armed('test') && box === normal &&
      ['Тестирование соединения', 'Loginom ' + task.build].includes(title) &&
      message === 'Тестирование соединения прошло успешно';
    let failed = false;
    if (boxOwned && box === error && activeWindow === error && ui.visible(boxEl) &&
        (armed('test') || armed('connect') || armed('disconnect')) && typeof title === 'string' &&
        title.trim() && message && targets.length && targets === submission.targets) {
      const records = inventory(listView);
      if (records) {
        const entries = await Promise.all(records.map(async record => ({ record, id: await id(record.data?.Data) })));
        const observed = targets.map(id => entries.find(entry => entry.id === id)?.record);
        const errors = observed.filter(record => statuses[record?.data?.ConnectionStatus] === 'error');
        const currentErrors = errors.length > 0 && errors.every(record => {
          const index = observed.indexOf(record);
          const before = submission.prior.get(targets[index]);
          return before && (before.status !== record.data.ConnectionStatus ||
            before.record !== record || before.generation !== record.generation);
        });
        const chosen = selected(listView.ListView);
        const currentRecords = inventory(listView);
        failed = stable() && error.el?.dom === boxEl && box.cfg !== submission.error &&
          wm.getActive?.() === error && ui.visible(boxEl) && allowed(boxEl) &&
          currentRecords?.length === records.length && records.every((record, i) => currentRecords[i] === record) &&
          observed.every(Boolean) &&
          currentErrors &&
          (submission.fromWizard || (chosen.length === observed.length && observed.every(record => chosen.includes(record))));
      }
    }
    const answer = (name, caption) => {
      const match = new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$');
      const el = ui.one(tagged(boxEl).filter(el => match.test(tid(el))));
      return ui.text(el) === caption && ui.native(el) ? selector(el) : null;
    };
    const [command, name, argument] = Array.isArray(value) ? value : [value];

    if (phase === 'where') return where;
    if (phase === 'quiet') {
      if (value !== 'list') return quiet;
      if (!quiet || where !== 'list' || !ui.visible(root)) return false;
      const scopes = [current, controller, view, view.FView, view.ListView, ui.native(root),
        ...(submission?.wizardScopes ?? [])];
      return Boolean(inventory(view)) && lockQueueIdle(scopes) && scopes.every(scope => !scope?.FRunning);
    }
    if (phase === 'consumers' && where === 'scenario' && !blocked) {
      const nodes = view?.FDiagram?.FNodes?.FCollection;
      const subItems = workflow.FSubNodes ? workflow.FSubNodes.FItems : [];
      if (!Array.isArray(nodes) || nodes.length > 200) return { ids: [], incomplete: true };
      const observedNodes = [...nodes];
      const isSubmodel = node => node?.FIsSubmodel === true || node?.FIconCls === 'bg-vendor-icon-modelgeneric';
      let incomplete = !Array.isArray(subItems) || observedNodes.some(isSubmodel) || subItems.some(item =>
        isSubmodel(item) || Boolean(item?.UnitTreeNode?.WorkflowNode)
        || (typeof app.ModelGenericNodeTreeNode === 'function' && item instanceof app.ModelGenericNodeTreeNode)
        || (typeof app.WorkFlowTreeNode === 'function' && item instanceof app.WorkFlowTreeNode));
      const ids = await Promise.all(observedNodes.map(async node => {
        try {
          const nativeData = await node.data;
          const data = (await node.GetData?.()) ?? nativeData;
          let source = (await data?.SourceNode) ?? (await nativeData?.SourceNode) ?? (await node.SourceNode);
          let reference;
          if (source == null) {
            const component = (await data?.Component) ?? (await nativeData?.Component);
            if (component) {
              ui.need(globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function',
                'Reference lookup unavailable');
              reference = await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent);
              if (reference) source = await (await reference.Engine)?.ReferencedNode;
            }
          }
          const sourceId = await id(source);
          if (!data || (source != null && !sourceId)) incomplete = true;
          const dependencyIds = [sourceId];
          let linkedReference = false;
          for (const method of ['GetInheritanceInputPort', 'GetReferenceInputPort']) {
            const port = (await node[method]?.()) ?? (await data?.[method]?.()) ??
              (nativeData !== data ? await nativeData?.[method]?.() : null);
            if (!port) continue;
            const modelPort = (await port.GetData?.()) ?? (await port.data) ?? port;
            if (!('InputLink' in modelPort)) {
              incomplete = true;
              continue;
            }
            const link = await modelPort.InputLink;
            if (link == null) continue;
            const sourcePort = await link.SourcePort;
            const parent = await sourcePort?.Parent;
            const linkedId = await id(await parent?.ParentNode);
            if (!linkedId) incomplete = true;
            if (method === 'GetReferenceInputPort' && linkedId) linkedReference = true;
            dependencyIds.push(linkedId);
          }
          if (reference && !sourceId && !linkedReference) incomplete = true;
          return dependencyIds.filter(Boolean);
        } catch {
          incomplete = true;
          return [];
        }
      }));
      return { ids: ids.flat(), incomplete: incomplete || !stable() || nodes !== view.FDiagram?.FNodes?.FCollection ||
        observedNodes.length !== nodes.length || observedNodes.some((node, i) => node !== nodes[i]) };
    }
    if (phase === 'targets') { targets = value; return true; }
    if (phase === 'arm') {
      const [operation, expectedFile] = Array.isArray(value) ? value : [value];
      const prior = new Map();
      if (['test', 'connect', 'disconnect'].includes(operation)) {
        const records = inventory(listView) ?? [];
        const entries = await Promise.all(records.map(async record => [await id(record.data?.Data), {
          record, status: record.data.ConnectionStatus, generation: record.generation,
        }]));
        for (const [connection, row] of entries) if (targets.includes(connection)) prior.set(connection, row);
        const currentRecords = inventory(listView);
        ui.need(stable() && prior.size === targets.length && currentRecords?.length === records.length &&
          records.every((record, i) => currentRecords[i] === record), 'XSD lifecycle targets changed before submission');
      }
      submission = { operation, expectedFile, normal: normal?.cfg, error: error?.cfg, targets, prior,
        fromWizard: where === 'wizard', wizardScopes: operation === 'connect' ? wizardScopes : [] };
      return true;
    }
    if (phase === 'result' && (passed || failed)) return { passed: Boolean(passed), message };
    if (phase === 'duplicatePath' && duplicate) return duplicatePath;
    if (phase === 'picker') return Boolean(pickerOwned && !boxEl && allowed(picker));

    const inPicker = pickerOwned && !boxEl && allowed(picker);
    if (phase === 'pickerDirectory') return inPicker ? fileForm.Controller?.FFilePath ?? fileForm.Controller?.FilePath ?? fileForm.FFilePath ?? null : null;
    const wizardReady = wizard && quiet;
    const field = name => fileFields.includes(name) && inPicker ? ui.native(within(picker, name))
      : wizardFields.includes(name) && wizardReady ? ui.native(within(wizard, name)) : null;
    if (phase === 'field') {
      const cmp = field(value), raw = cmp?.getValue?.();
      if (value === 'cbxFileType' && typeof raw === 'string') {
        if (/\.xsd\b/i.test(raw)) return 'MASK_XSD_FILES';
        if (raw.includes('*.*')) return 'MASK_ALL_FILES';
      }
      return raw ?? (cmp && value === 'fldDescription' ? '' : null);
    }
    if (phase === 'control') {
      if (inPicker && command === 'fileCancel') return selector(within(picker, 'btnCancel'));
      if (inPicker && command === 'fileOpen') return selector(within(picker, 'btnOpen'));
      if (command === 'input') {
        const input = field(name)?.inputEl?.dom;
        return input?.type !== 'password' ? selector(input, field(name)) : null;
      }
      if (command === 'picker') return selector(within(field(name)?.el?.dom, 'trg_picker'), field(name));
      if (command === 'option') {
        const cmp = field(name), picker = cmp?.isExpanded && cmp.getPicker?.();
        if (!picker) return null;
        const items = ui.all('.x-boundlist-item', picker.el?.dom);
        const option = ui.one(items.filter(item => {
          if (argument === 'xsd') return /\.xsd\b/i.test(ui.text(item));
          if (argument === 'all') return ui.text(item).includes('*.*');
          return ui.text(item) === argument;
        }));
        return selector(option);
      }
      if (command === 'answer' && boxOwned) {
        if ((duplicate || passed || failed) && name === 'ok') return answer(name, 'OK');
        if (box === normal && wizard && armed('clear') && title === 'Удаление' &&
            message === 'Вы действительно хотите удалить все?') return ['yes', 'no'].includes(name)
          ? answer(name, name === 'yes' ? 'Удалить' : 'Нет') : null;
        if (box === normal && wizard && armed('close') && title === 'Подтвердить' &&
            message.includes('Вы действительно хотите закрыть мастер настройки?')) return ['yes', 'no'].includes(name)
          ? answer(name, name === 'yes' ? 'Да' : 'Нет') : null;
        if (box === normal && where === 'list' && armed('configure') && title === 'Loginom ' + task.build &&
            message.includes('Настройка узла приведет к его деактивации.') && name === 'yes') return answer(name, 'Да');
      }
    }

    if (wizardReady) {
      const render = grid?.getView?.() ?? nativeView;
      const store = grid?.getStore?.() ?? render?.getStore?.();
      const records = fileRows(store);
      if (!records || records.some(record => typeof record.data?.FileName !== 'string')) return null;
      const files = records.map(record => record.data.FileName);
      const column = within(wizard, 'colRemoveFile'), header = within(wizard, 'colFileName');
      const col = ui.native(column), gridRoot = gridView ?? gridEl;
      if (phase === 'prepareRemove') {
        const [index, path] = value, record = records[index];
        if (!record || record.data.FileName !== path || !col) return null;
        if (removal?.record !== record) removal = { record, index, path };
        const row = revealRow(grid, render, record, gridRoot);
        if (!row) return null;
        row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const current = ownedRow(render, record, gridRoot);
        const cell = current && render.getCell?.(record, col);
        const cellDom = cell?.dom ?? cell;
        if (!cellDom || !current.contains(cellDom)) return null;
        const rect = cellDom.getBoundingClientRect();
        if (rect.left < 0 || rect.top < 0 || rect.right > globalThis.innerWidth || rect.bottom > globalThis.innerHeight) {
          cellDom.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
        if (ownedRow(render, record, gridRoot) !== current) return null;
        removal.row = current;
        return true;
      }
      const refreshTitle = within(wizard, 'fldLabel;trg_trgReturnDefaultConnectionTitle');
      if (phase === 'files') return files;
      if (phase === 'fileSelected') {
        const selectedRecords = selected(grid);
        return selectedRecords.length === 1 && selectedRecords[0] === records[value];
      }
      if (phase === 'snapshot') {
        const auto = field('cbxConnectionTitleMode')?.getValue?.();
        const title = field('fldLabel')?.getValue?.(), comment = field('fldDescription')?.getValue?.() ?? '';
        if (typeof auto !== 'boolean' || typeof title !== 'string' || typeof comment !== 'string' || !header) return null;
        return {
          settings: { label_mode: auto ? 'auto' : 'custom', title, comment, files,
            use_base_file_storage_icon: header.classList.contains('bg-usebasefilestorage-before') },
          enabled: {
            ...Object.fromEntries(Object.entries(tools).map(([key, name]) => [key, Boolean(selector(within(wizard, name)))])),
            clear_all: Boolean(selector(column)), refresh_title: Boolean(selector(refreshTitle)),
          },
        };
      }
      if (phase !== 'control') return null;
      if (command === 'clearAll') return selector(column);
      if (command === 'refreshTitle') return selector(refreshTitle);
      if (command === 'button' && [...Object.values(tools), 'btnClose'].includes(name)) return selector(within(wizard, name));
      if (command === 'fileRow') {
        const record = records[name];
        const row = revealRow(grid, render, record, gridRoot);
        row?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        return selector(ownedRow(render, record, gridRoot));
      }
      if (command === 'removeRow' || command === 'remove') {
        const record = records[name], row = ownedRow(render, record, gridRoot);
        if (!row || row !== removal?.row || record !== removal.record || removal.index !== name ||
            record.data.FileName !== removal.path) return null;
        const anchor = selector(row);
        if (command === 'removeRow' || !anchor) return anchor;
        const cell = col && render.getCell?.(record, col);
        const remove = ui.one([...row.querySelectorAll(removeIcon)]);
        if (!ui.visible(remove) || remove.disabled ||
            remove.closest('.x-action-col-disabled,.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') ||
            !(cell?.dom ?? cell)?.contains(remove) || Number(globalThis.getComputedStyle(remove).opacity) === 0) return null;
        const sel = anchor + ' ' + removeIcon;
        const matches = ui.all(sel);
        return matches.length === 1 && matches[0] === remove ? sel : null;
      }
      return null;
    }

    if (!blocked && !picker && phase === 'control') {
      if (['scenario', 'list'].includes(where)) {
        if (command === 'crumb') return selector(ui.one(tagged(document).filter(el =>
          tid(el).startsWith(prefix + ';cnrNaviMode;b.s_') && ui.native(el)?._node?.data?.node === module)));
        const tree = exact('MF;MapTreeForm;tree');
        if (command === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
        if (command === 'navigatorRow' && tree) {
          const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
          return selector(ui.one(tagged(tree).filter(el => tid(el).endsWith(';TreeText') &&
            render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
        }
      }
      if (where === 'module' && ['connections', 'scenario'].includes(command)) {
        const caption = command === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
        return selector(ui.one(tagged(root).filter(el => tid(el).includes(';ListView;headercontainer;title_') && ui.text(el) === caption)));
      }
    }

    if (where !== 'list' || !ui.visible(root)) return null;
    const records = inventory(view);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => {
      const xsd = data.IconCls === 'bg-vendor-icon-xsdfilesconnection' ||
        /^bg-vendor-icon-(?:xsd|xsdschema)(?:connection|set)?$/.test(data.IconCls);
      const status = statuses[data.ConnectionStatus];
      return { connection_id: await id(data.Data), xsd, label: data.Title, path: data.ConnectionPath,
        status, active: status === 'on', generated_title: data.GeneratedTitle, deletable: data.Deletable,
        blank: xsd && data.Title === 'Набор XSD-схем' && data.ConnectionPath === '' &&
          data.GeneratedTitle === true && status === 'untested' && data.Deletable === true };
    }));
    const currentRecords = inventory(view);
    if (!stable() || currentRecords?.length !== records.length || !records.every((record, i) => currentRecords[i] === record) ||
        rows.some(row => !row.connection_id || !row.status || typeof row.label !== 'string') ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (phase === 'rows') return !blocked ? rows : null;
    const list = view.ListView, render = list?.getView?.() ?? list;
    const chosen = selected(list).map(record => rows[records.indexOf(record)]?.connection_id ?? null);
    const selectionMatches = chosen.length === targets.length && targets.length > 0 &&
      targets.every(id => chosen.includes(id) && rows.some(row => row.connection_id === id && row.xsd));
    if (phase === 'selected') return chosen.includes(null) ? null : targets.filter(id => chosen.includes(id)).length === chosen.length
      ? targets.filter(id => chosen.includes(id)) : null;
    if (phase !== 'control') return null;
    if (command === 'answer' && boxOwned && armed('delete') && box === normal && selectionMatches &&
        title === 'Удаление подключения' &&
        box.msg?.el?.dom?.textContent?.trim() ===
          'Действительно удалить подключение ' + chosen.map(id => rows.find(row => row.connection_id === id).label).join(', ') + '?') {
      return ['yes', 'no'].includes(name) ? answer(name, name === 'yes' ? 'Удалить' : 'Нет') : null;
    }
    if (['resetLabels', 'resetMenu'].includes(command) && armed('menu') && selectionMatches && overlay.menus.length === 1 &&
        overlay.dialogs.every(el => el === hiddenPicker) && !overlay.blockingMasks.length) {
      const menu = overlay.menus[0];
      if (!/^mn(?:-\d+)?$/.test(tid(menu))) return null;
      if (command === 'resetMenu') return menu === resetMenu ? selector(menu) : null;
      if (targets.length === 1) {
        const el = within(menu, 'btnToggleGenerateTitleMode');
        if (ui.text(el) !== 'Автоматическая метка' || ui.native(el)?.checked !== false) return null;
        resetMenu = menu;
        return selector(el);
      }
      const el = within(menu, 'mniAutogenerateSelectedTitles');
      return ui.text(el) === 'Сгенерировать автоматические метки' ? selector(el) : null;
    }
    if (blocked) return null;
    if (command === 'vendor' && rows.length < 200) return selector(exact(listTid +
      ';pnlConnectionsTree;headercontainer;text_Источники_данных>Хранилища_данных>Набор_XSD-схем;TreeText'));
    if (command === 'row' && targets.includes(name)) {
      const index = rows.findIndex(row => row.xsd && row.connection_id === name);
      return selector(revealRow(list, render, records[index], root));
    }
    if (command === 'toolbar' && toolbar.includes(name) && selectionMatches) {
      if (name === 'btnConfigConnection' && !task.parameters.allow_deactivate &&
          rows.some(row => row.active && targets.includes(row.connection_id))) return null;
      const el = exact(listTid + ';tbrActions;' + name);
      const cmp = ui.native(el);
      if (name === 'btnConnect') {
        const disconnect = task.parameters.action === 'disconnect';
        if (cmp?.pressed !== disconnect ||
            rows.some(row => targets.includes(row.connection_id) && row.active !== disconnect)) return null;
      }
      return el && root.contains(el) && cmp ? selector(el) : null;
    }
    return null;
  };
}
