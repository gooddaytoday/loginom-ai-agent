export async function selectWebMethodInStudio(ui, task, poll, commands) {
  const {need, all, exact, one, native, visible, hitPoint} = ui;
  const {parameters} = task;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const named = (el, name) => tid(el) === name || tid(el).endsWith(';' + name);
  const find = (root, name) => one(all('[data-tid]', root).filter(el => named(el, name)), name);
  const pathOf = value => typeof value === 'string' && value
    ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
  let refusalCode;
  const fail = code => {
    refusalCode = code;
    throw Error(code);
  };
  const messageAt = (code, stage) => stage ? code + ' (' + stage + ')' : code;
  const unknown = (code, stage) => ({
    status: 'AMBIGUOUS', cleanupComplete: false, code, message: messageAt(code, stage),
  });
  const listForm = 'PublishedPackagesListForm';
  const clear = () => !ui.classifyOverlays().hasBlockingOverlay;
  const session = () => ui.requireSession({writable: false});
  let source;
  try {
    source = session();
  } catch {
    return task.verifyOnly ? unknown('WEB_METHOD_SELECTION_UNCONFIRMED') :
      {status: 'NOT_APPLIED', code: 'WEB_METHOD_SCENARIO_UNAVAILABLE'};
  }
  const {prep, prepare, main, conn, owner, card, controller, active, pkg} = source;
  const workspace = main.Items.Workspace;
  const activeTab = () => workspace.getActiveTab();
  const hasTab = tab => workspace.items.items.includes(tab);
  const tabsRestored = ownedTab => activeTab() === card && hasTab(card) && (!ownedTab || !hasTab(ownedTab));
  const binding = {...parameters, prepare, workspace, card, controller, active, conn, owner,
    nativeSession: conn.Session, remote: conn.FRemoteSession, local: conn.FSession};
  if (task.verifyOnly) {
    const prior = prep.webMethodSelectionReceipt;
    if (prior?.operationId === task.operationId && clear() && tabsRestored(prior.ownedRegistryTab) &&
        Object.entries(binding).every(([key, ref]) => prior.binding?.[key] === ref)) {
      return prior.result;
    }
    return unknown('WEB_METHOD_SELECTION_UNCONFIRMED');
  }
  delete prep.webMethodSelectionReceipt;

  const tabsBefore = new Set(workspace.items.items);
  const viewOf = tab => tab?.Controller?.FController?.FView?.el?.dom;
  const guard = () => need(Date.now() < task.deadline && location.origin === task.origin &&
    location.pathname === task.pathname && globalThis.__loginomDockPreparationV1 === prep &&
    prep.document === document && prep.receipts.get(task.sourceOperation) === prepare &&
    !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
    main.FReconnecting !== true && main.FMapTree.FServerConnection === conn &&
    conn.Connected === true && conn.UserName === owner.account && conn.Session === owner.nativeSession &&
    conn.FRemoteSession === owner.remote && conn.FSession === owner.local && pathOf(pkg.PackageFileName) === task.packagePath &&
    hasTab(card) && controller.Node?.data?.node === active,
  'The original Studio session is unavailable');
  const timer = {waitForTimeout: ms => new Promise(resolve => setTimeout(resolve, ms))};
  const wait = (probe, label, reserve = 1500) => poll(timer,
    Math.min(task.deadline - reserve, Date.now() + 5000), () => {
      guard();
      return probe();
    }, {label});

  let registryTab;
  let registryView;
  let originalTree;
  let expandedByOperation;
  const registry = () => {
    if (!clear() || activeTab() !== registryTab || viewOf(registryTab) !== registryView || !visible(registryView)) return null;
    const tree = native(find(registryView, 'trpPublishedPackagesList;tree'));
    const grid = native(find(registryView, 'trpPublishedPackagesList')) ?? tree?.ownerGrid;
    const store = tree?.getStore?.();
    const roots = store?.getRoot?.()?.childNodes;
    const selection = tree?.getSelectionModel?.();
    if (store?.isLoading?.() !== false || !Array.isArray(roots) || !selection) return null;
    need(roots.every(record => record.data?.leaf === false && Array.isArray(record.childNodes)), 'Invalid publication roots');
    return {tree, grid, roots, selection};
  };
  const snapshot = ({roots}, ignoreExpansion) => JSON.stringify(roots.map(root => {
    const row = root.data;
    return [
      row.FileName, row.Name, row.FileAge, row.Namespace, row.Version, row.Comment, row.PublishMcpServer,
      row.AutoRefresh, row.IsFileAccess, row.iconCls, row.leaf, root === ignoreExpansion ? null : root.isExpanded(),
      root.childNodes.map(({data}) => [data.GlobalNodeID, data.Name, data.FileName, data.Label, data.Comment, data.leaf]),
    ];
  }));
  const target = ({roots}) => {
    const matches = roots.filter(root => pathOf(root.data.FileName) === parameters.file_name);
    if (matches.length !== 1) fail('WEB_PUBLICATION_TARGET_NOT_UNIQUE');
    const [root] = matches;
    const methods = root.childNodes.filter(node => node.data?.leaf === true &&
      String(node.data.GlobalNodeID) === parameters.global_node_id);
    if (methods.length !== 1) fail('WEB_METHOD_TARGET_NOT_UNIQUE');
    return {root, method: methods[0]};
  };
  const observe = ({roots, selection}) => ({
    selection: selection.getSelection().map(record => {
      const leaf = record.data?.leaf === true;
      const root = leaf ? roots.find(item => item.childNodes.includes(record)) :
        roots.find(item => item === record);
      need(root && pathOf(root.data.FileName), 'Selection is outside the publication tree');
      return {file_name: pathOf(root.data.FileName), leaf,
        global_node_id: leaf ? String(record.data.GlobalNodeID) : null};
    }),
    buttons: Object.fromEntries(commands.map(name => {
      const el = find(registryView, listForm + ';' + name);
      const cmp = native(el);
      const shown = visible(el) && cmp?.isHidden?.() !== true;
      const disabled = !shown || el.disabled === true || cmp?.isDisabled?.() === true || cmp?.disabled === true ||
        !!el.closest('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]');
      return [name, {visible: shown, disabled}];
    })),
  });

  let result;
  let entryAttempted = false;
  let stage;
  try {
    const entry = one(exact('MF;cntMain;tlbMainToolbar;btnWebService'), 'Web Services toolbar');
    if (!clear() || !hitPoint(entry) || native(entry)?.isDisabled?.() === true) fail('WEB_SERVICES_UNAVAILABLE');
    entryAttempted = true;
    entry.click();
    await wait(() => {
      const tab = activeTab();
      const view = viewOf(tab);
      if (tab === card || !named(view, listForm) || !visible(view)) return false;
      registryTab = tab;
      registryView = view;
      return true;
    }, 'Web Services tab');
    stage = 'wait_root';
    const before = await wait(registry, 'loaded publication tree');
    originalTree = before.tree;
    const {root, method} = target(before);
    const baseline = snapshot(before);
    if (!root.isExpanded()) {
      need(root.isExpandingOrCollapsing !== true && typeof before.tree.expand === 'function' &&
        typeof before.tree.collapse === 'function', 'Publication tree transition unavailable');
      expandedByOperation = root;
    }
    const gestureBaseline = snapshot(before, expandedByOperation);
    // Ext.tree.View sets the transition flag before dispatching to the record.
    if (expandedByOperation) before.tree.expand(root);
    const confirmedTree = () => {
      const state = registry();
      if (!state) return null;
      const current = target(state);
      if (state.tree !== before.tree || current.root !== root || current.method !== method ||
          snapshot(state, expandedByOperation) !== gestureBaseline) {
        fail('WEB_PUBLICATION_REGISTRY_CHANGED');
      }
      return root.isExpandingOrCollapsing === true ? null : state;
    };
    const readAfterClick = async record => {
      let scrolled = false;
      stage = 'wait_root';
      await wait(() => {
        const state = confirmedTree();
        if (!state || root.isExpanded() !== true) return false;
        const row = state.tree.getNode(record);
        const rendered = visible(row);
        const cell = rendered && one(all('[data-tid]', row).filter(el =>
          /(?:^|;)colLabel_Root(?:>\d+)+$/.test(tid(el))), 'publication label cell');
        if (hitPoint(cell)) {
          cell.click();
          return true;
        }
        if (!scrolled && !rendered && typeof state.grid?.ensureVisible === 'function') {
          scrolled = true;
          state.grid.ensureVisible(record, {animate: false, select: false, focus: false});
        } else if (cell && !scrolled) {
          scrolled = true;
          cell.scrollIntoView?.({block: 'nearest'});
        }
        return false;
      }, 'publication label cell');
      stage = 'observe_root';
      return observe(await wait(confirmedTree, 'selection and toolbar state'));
    };
    const after_method = await readAfterClick(method);
    const after_root = await readAfterClick(root);
    const [selected] = confirmedTree()?.selection.getSelection() ?? [];
    if (after_root.selection.length !== 1 || selected !== root || selected.data.leaf !== false) {
      fail('WEB_PUBLICATION_ROOT_NOT_SELECTED');
    }
    if (expandedByOperation) {
      stage = 'collapse';
      before.tree.collapse(root);
      stage = 'wait_collapse';
      await wait(() => confirmedTree() && root.isExpanded() === false, 'restored tree expansion');
    }
    stage = 'final_tree';
    const finalTree = registry();
    if (!finalTree || finalTree.tree !== originalTree || !finalTree.roots.includes(root) ||
        !root.childNodes.includes(method) || root.isExpandingOrCollapsing === true ||
        snapshot(finalTree) !== baseline) {
      fail('WEB_PUBLICATION_REGISTRY_CHANGED');
    }
    expandedByOperation = null;
    result = {status: 'SUCCEEDED', output: {...parameters, after_method, after_root,
      registry_unchanged: true, workflow_restored: true}};
  } catch {
    const code = refusalCode ?? 'WEB_METHOD_SELECTION_NOT_CONFIRMED';
    result = {status: 'NOT_APPLIED', code, message: messageAt(code, stage)};
  }

  const receipt = {operationId: task.operationId, result, binding, ownedRegistryTab: null};
  if (entryAttempted) {
    let canVerifyReturn = false;
    let cleanupStage;
    try {
      guard();
      // Capture the tab even if entry was still loading when the operation stopped.
      if (!registryTab && activeTab() !== card && named(viewOf(activeTab()), listForm)) {
        registryTab = activeTab();
        registryView = viewOf(registryTab);
      }
      need(activeTab() === card || activeTab() === registryTab, 'An unexpected Studio tab is active');
      await wait(clear, 'unblocked Studio workspace', 0);
      if (expandedByOperation) {
        const settledRoot = () => {
          const state = registry();
          if (!state) return null;
          need(state.tree === originalTree && state.roots.includes(expandedByOperation) &&
            pathOf(expandedByOperation.data.FileName) === parameters.file_name, 'Publication root changed during cleanup');
          return expandedByOperation.isExpandingOrCollapsing === true ? null : expandedByOperation;
        };
        cleanupStage = stage === 'wait_collapse' ? stage : 'wait_root';
        await wait(() => {
          const root = settledRoot();
          if (!root) return false;
          if (root.isExpanded() !== false) {
            cleanupStage = 'collapse';
            originalTree.collapse(root);
          }
          return true;
        }, 'publication root before cleanup', 0);
        cleanupStage = 'wait_collapse';
        await wait(() => settledRoot()?.isExpanded() === false, 'restored tree expansion', 0);
        cleanupStage = null;
      }
      if (activeTab() !== card) workspace.setActiveTab(card);
      await wait(() => activeTab() === card, 'original Studio tab', 0);
      if (registryTab && !tabsBefore.has(registryTab)) {
        receipt.ownedRegistryTab = registryTab;
        if (hasTab(registryTab)) {
          need(viewOf(registryTab) === registryView && named(registryView, listForm), 'Registry tab changed');
          if (typeof registryTab.Controller.Close === 'function') await registryTab.Controller.Close();
          else await registryTab.close();
          await wait(() => !hasTab(registryTab), 'registry tab closure', 0);
        }
      }
      canVerifyReturn = !!registryTab;
      await wait(() => {
        need(activeTab() === card, 'An unexpected Studio tab is active');
        return tabsRestored(receipt.ownedRegistryTab) && clear() && session();
      }, 'unblocked original Studio tab', 0);
    } catch {
      if (canVerifyReturn) prep.webMethodSelectionReceipt = receipt;
      return unknown('WEB_METHOD_SCENARIO_RETURN_UNCONFIRMED', cleanupStage);
    }
  }
  prep.webMethodSelectionReceipt = receipt;
  return result;
}
