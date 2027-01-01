export function bindOdbc(task, runtime, bindWizard, bindDialogs, guid, spec) {
  const ui = runtime(task);
  const opts = { writable: task.writable };
  const session = ui.requireSession(opts);
  const { card, workflow, pkg, prefix } = session;
  const module = workflow.ParentNode, connections = module?.FConnectionsNode;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    session.model?.FDiagram?.FIsSubmodel !== true, 'ODBC_WORKSPACE_UNAVAILABLE');
  const vendorPath = ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const exact = (tid, root = document) => ui.inside(root, tid);
  const tid = el => el.getAttribute('data-tid') ?? '';
  const select = el => ui.visible(el) && !el.disabled && !ui.native(el)?.disabled &&
    !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') &&
    (el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el
      ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null);
  const cardId = async data => guid(await data?.Guid) ?? guid(await data?.FConnectionNode?.Guid);
  const unchanged = (before, after) => before.length === after.length && before.every((row, i) => row === after[i]);

  const wizard = bindWizard(task, ui, W, select);
  const ext = globalThis.bg.ext;
  const dialogs = bindDialogs(ui, select, spec);
  let target, configurationArmed, cardOpening, configureActive = false, deactivationDispatched = false;

  function completeRows(store, source) {
    if (!store || !source || store.isLoading?.() || source.isLoading?.() ||
        store.updating > 0 || store.isBufferedStore || source.isBufferedStore ||
        store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
    const complete = ui.readCompleteStoreRows(source);
    if (complete.complete) {
      return source === store || complete.items.length === store.getCount?.() ? complete.items : null;
    }
    // A client-populated ConnectionsViewWizard can expose an Ext collection without load flags.
    if (source === store || complete.reason !== 'store_not_loaded' || source.isLoaded !== undefined ||
        source.complete !== undefined || source.loadCount !== undefined || source.isFiltered?.()) return null;
    const rows = source.getRange?.();
    return Array.isArray(rows) && rows.length === source.getCount?.() && rows.length === store.getCount?.() &&
      rows.length <= 200 && !(store.getTotalCount?.() > rows.length) && !(source.getTotalCount?.() > rows.length)
      ? [...rows] : null;
  }

  async function state() {
    const controller = card.Controller;
    const active = controller?.Node?.data?.node;
    const view = controller?.FController;
    const ownerNode = active?.ParentNode;
    const where = active === workflow ? 'scenario' : active === module ? 'module'
      : active === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : configurationArmed && ownerNode?.ParentNode === connections && view?.FModelNode === ownerNode.FConnectionNode &&
        await cardId(ownerNode) === target ? 'wizard' : null;
    // Module and list are siblings of the prepared scenario. Recheck the bound tab and native session.
    const { prep, prepare, main, conn, owner, tab, app, path } = session;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.document === document && prep.id === task.documentId && prep.receipts.get(task.sourceOperation) === prepare &&
      prepare.packageNode === pkg && workflow.ParentNode === module && module.FConnectionsNode === connections &&
      !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom === tab &&
      ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === task.readOnly && (!task.writable || pkg.ReadOnly === false) &&
      (pkg.PackageFileName ? '/' + String(pkg.PackageFileName).replaceAll('\\', '/').replace(/^\/+/, '') : null) === path &&
      main.FReconnecting !== true && main.FMapTree.FServerConnection === conn &&
      conn.Connected === true && conn.UserName === task.account && conn.Session === owner.nativeSession &&
      conn.FRemoteSession === owner.remote && conn.FSession === owner.local, 'ODBC_WORKSPACE_UNAVAILABLE');
    // The view can change while the wizard GUID resolves. A bound session can wait for a fresh snapshot.
    if (card.Controller !== controller || controller?.Node?.data?.node !== active ||
        controller?.FController !== view) return { where: null };
    return { where, view, root: view?.FView?.el?.dom };
  }

  return async (command, value) => {
    const { where, view, root } = await state();
    const quiet = !ui.classifyOverlays().hasBlockingOverlay;
    if (command === 'where') return where;
    if (command === 'ready') return quiet && where === value;
    if (!where) return null;
    if (command === 'odbcNodes' && where === 'scenario' && quiet) {
      const nodes = view.FDiagram?.FNodes?.FCollection;
      if (!Array.isArray(nodes) || nodes.length > 200) return null;
      const ids = nodes.filter(node => node.FIconCls === spec.icon).map(node => guid(node.FGuid));
      return ids.every(Boolean) && new Set(ids).size === ids.length ? ids : null;
    }
    if (command === 'target' && where === 'list' && quiet) { target = value; return true; }
    if (command === 'arm') {
      if (value === 'configure') {
        configurationArmed = true;
        dialogs.arm('configure');
        deactivationDispatched ||= configureActive;
        return { deactivation: configureActive };
      }
      if (value === 'test') dialogs.arm('test', where === 'wizard' ? wizard('address', null, exact(W)) : cardOpening?.path);
      return wizard(command, value, where === 'wizard' ? exact(W) : null);
    }
    const activeRoot = where === 'wizard' ? exact(W) : root;
    if (command === 'markDetails') { dialogs.markDetails(); return true; }
    if (command === 'testResult' || command === 'control' && ['testOK', 'promptCancel', 'testDetails', 'deactivateYes'].includes(value)) {
      return dialogs.inspect(activeRoot, command, value);
    }
    if (where === 'wizard') {
      if (command === 'pathMatch') return Boolean(cardOpening &&
        wizard('address', null, activeRoot) === cardOpening.path);
      return wizard(command, value, activeRoot);
    }
    if (!quiet) return null;
    if (where === 'list' && ui.visible(root) && command === 'control') {
      if (value === 'vendor') {
        const node = exact(C + vendorPath + '>ODBC;TreeText', root);
        const row = node?.closest('[data-recordid]') ?? node?.parentElement;
        return node && ui.text(node) === 'ODBC' &&
          (node.classList.contains(spec.icon) || row && ui.all('.' + spec.icon, row).length === 1) && select(node);
      }
      if (value === 'vendorExpand') return select(exact(C + vendorPath + ';TreeExpander', root));
      if (value === 'vendorsToggle') return select(exact(C + ';tbrActions;btnShowVendors', root));
    }
    if (where === 'list' && ui.visible(root) && (['inventory', 'allIds', 'deleteScope', 'matchedCardStatus'].includes(command) ||
        command === 'control' && ['row', 'configure', 'listTest'].includes(value))) {
      const store = view.Store, source = ext.GetStoreSource?.(store) ?? store;
      const records = completeRows(store, source);
      if (!records) return null;
      const rows = await Promise.all(records.map(async record => {
        const data = record.data;
        return { connection_id: await cardId(data.Data), status: spec.statuses[data.ConnectionStatus],
          generated_title: data.GeneratedTitle, odbc: data.Group === 'ODBC' && data.IconCls === spec.icon };
      }));
      if ((await state()).view !== view || view.Store !== store || (ext.GetStoreSource?.(store) ?? store) !== source) return null;
      const after = completeRows(store, source);
      if (!after || !unchanged(records, after) ||
          rows.some(row => !row.connection_id) || new Set(rows.map(row => row.connection_id)).size !== rows.length ||
          rows.some(row => row.odbc && (!row.status || typeof row.generated_title !== 'boolean'))) return null;
      if (command === 'allIds') return rows.map(row => row.connection_id);
      if (command === 'inventory') return rows.filter(row => row.odbc).map(({ odbc, ...row }) => ({
        ...row, active: row.status === 'on', label_redacted: true,
      }));
      const index = rows.findIndex(row => row.odbc && row.connection_id === target);
      if (index < 0 || rows[index].status === 'on' &&
          (task.parameters.allow_deactivate !== true || value === 'listTest' || deactivationDispatched)) return null;
      const record = records[index], list = view.ListView, render = list?.getView?.() ?? list;
      if (command === 'deleteScope') {
        const entries = pkg.FSubNodes?.FItems, visibility = await record.data.Data?.Visibility;
        return Array.isArray(entries) && entries.includes(module) &&
          entries.every(node => !node.FWorkflowNode || node === module) &&
          [0, 1, 2].includes(visibility) && record.data.Deletable === true && (await state()).view === view;
      }
      if (command === 'matchedCardStatus') {
        return cardOpening && record.data.ConnectionPath === cardOpening.path &&
          record.data.Title === cardOpening.title && record.data.GeneratedTitle === cardOpening.generated
          ? rows[index].status : null;
      }
      if (value === 'row') {
        if (!ui.visible(render?.getNode?.(record))) list?.ensureVisible?.(record, { animate: false, select: false, focus: false });
        const node = render?.getNode?.(record);
        return node && root.contains(node) && render.getRecord?.(node) === record && select(node);
      }
      const selected = ext.GetSelectedGridRecords(list);
      if (selected?.length !== 1 || selected[0] !== record) return null;
      if (value === 'configure') configureActive = rows[index].status === 'on';
      if (typeof record.data.ConnectionPath !== 'string' || typeof record.data.Title !== 'string') return null;
      cardOpening = { path: record.data.ConnectionPath, title: record.data.Title, generated: record.data.GeneratedTitle };
      const button = value === 'listTest' ? 'btnTestConnection' : 'btnConfigConnection';
      return select(exact(C + ';tbrActions;' + button, root));
    }
    if (command !== 'control') return null;
    if (value === 'crumb') return select(ui.one(ui.all('[data-tid]').filter(el => tid(el).startsWith(prefix + ';cnrNaviMode;b.s_')
      && ui.native(el)?._node?.data?.node === module)));
    if (value === 'navigator' || value === 'navigatorRow') {
      const tree = exact('MF;MapTreeForm;tree');
      if (value === 'navigator') return !tree && select(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
      return tree && select(ui.one(ui.all('[data-tid]', tree).filter(el => tid(el).endsWith(';TreeText') &&
        render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
    }
    if (where !== 'module' || !root) return null;
    const caption = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий';
    return select(ui.one(ui.all('[data-tid]', root).filter(el => tid(el).includes(';ListView;headercontainer;title_')
      && ui.text(el) === caption)));
  };
}
