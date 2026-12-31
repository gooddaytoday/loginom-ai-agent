export async function runConnectionUi(page, task, runtime, poll, _evaluate, bind, receipt, guid, sensitive, fields, safePropertyValue) {
  const args = task.parameters;
  const { action, document_id, workflow_id } = args;
  const scenarioAction = ['inspect_scenario_connections', 'add_derived', 'repair_reference'].includes(action);
  let handle, changed = false, clean = false, output, failure, restoring = false, stage = 'prepare';
  const read = (command, value) => handle.evaluate((dispatch, [name, arg]) => dispatch(name, arg), [command, value]);
  const deadline = (restoreMs = 1800) => Math.min(Date.now() + (restoring ? restoreMs : 4500),
    task.deadline - (restoring ? 0 : 14000));
  const atStage = command => { if (!restoring) stage = command; };
  const until = (command, value) => {
    atStage(command);
    return poll(page, deadline(command === 'restoreInspectorState' ? 3000 : undefined),
      () => read(command, value), { label: command });
  };
  const click = async (command, value, { method = 'click', options, edit = false, arm } = {}) => {
    atStage(command === 'button' ? value : command);
    const end = deadline();
    const target = await poll(page, end, () => read(command, value), { label: command });
    if (method === 'point') {
      if (arm) await read('arm', arm);
      const point = await read(command, value);
      if (!point || point.x !== target.x || point.y !== target.y || Date.now() >= end) throw Error('Studio control changed');
      await page.mouse.click(point.x, point.y, options);
      return;
    }
    const locator = page.locator(target);
    if (method === 'click' || method === 'dblclick') {
      await locator[method]({ ...options, trial: true, timeout: end - Date.now() });
    }
    if (await read(command, value) !== target || Date.now() >= end) throw Error('Studio control changed');
    if (arm) await read('arm', arm);
    if (edit) changed = true;
    if (method === 'fill' || method === 'press') await locator[method](options, { timeout: end - Date.now() });
    else await locator[method]({ ...options, timeout: end - Date.now() });
  };
  const button = (name, options) => click('button', name, options);
  const closeTransient = async () => {
    // Cleanup is intentionally independent of the owned wizard's LockQueue.
    if (await read('renameCancel')) await click('renameCancel');
    if (await read('transient')) await click('transient', undefined, { method: 'press', options: 'Escape' });
    if (await read('wizardClose')) {
      await click('wizardClose', undefined, { arm: 'closeWizard' });
      const next = await poll(page, deadline(), async () =>
        await read('quiet') ? 'closed' : await read('closeConfirm') ? 'confirm' : null);
      if (next === 'confirm') await click('closeConfirm');
    } else if (await read('closeConfirm')) await click('closeConfirm');
    await until('quiet');
  };
  const enterModule = async () => {
    if (await read('crumb')) await click('crumb');
    else {
      if (await read('navigator')) await click('navigator');
      await click('navigatorRow');
    }
    await until('at', 'module');
  };
  const openMenu = async (command, value, item, { edit, arm, method } = {}) => {
    await click(command, value, { method, options: { button: 'right' }, arm: { menuItem: item } });
    await click('menuItem', item, { edit, arm });
  };
  const readField = async (kind, field, setting, edit = false) => {
    const filter = kind === 'filter';
    if (!await read('formOpen', kind)) await button(filter ? 'btnFilterConnections' : 'btnFindConnection', { arm: kind });
    await until('formOpen', kind);
    await until('chooseColumn', { kind, field });
    if (!setting) return until('filterState', field);
    const toggleFilter = () => click('formControl', { kind, name: 'chkItem' });
    const editable = setting.enabled || setting.value !== undefined;
    if (filter && (await until('filterState', field)).enabled !== editable) await toggleFilter();
    if (setting.value !== undefined) {
      await click('formControl', { kind, name: 'fldInput' }, { method: 'fill', options: setting.value });
    }
    if (filter && (await until('filterState', field)).enabled !== setting.enabled) await toggleFilter();
    if (!filter) await until('searchBaseline');
    if (filter) await until('filterInputMatches', { field, ...setting });
    await click('formControl', { kind, name: 'btnApply' }, { edit });
    await closeTransient();
  };
  const readFilters = async () => {
    const filters = [];
    for (const field of Object.keys(fields)) filters.push(await readField('filter', field));
    await closeTransient();
    return filters;
  };
  const listActions = {
    async inspect_workbench() {
      const inventory = await until('inventory');
      return { ...inventory, catalog: await until('catalog'), buttons: await until('cardButtons'), filters: await readFilters() };
    },
    async create_blank() {
      const inventory = await until('inventory');
      if (inventory.total_count >= 200) throw Error('CONNECTION_CAPACITY');
      await until('prepareCreate');
      const hidden = !inventory.tree_visible;
      if (hidden) await button('btnShowVendors', { arm: 'restoreCatalog' });
      if (args.label) await until('saveSelection');
      await click('provider', args.provider_name, { method: 'dblclick', edit: true });
      let card = await until('created');
      if (args.label) {
        await until('exposeCard');
        await click('cardRow');
        await until('selectedCard');
        await openMenu('cardRow', undefined, 'btnRenameConnection', { arm: 'rename' });
        await click('renameField', undefined, { method: 'fill', options: args.label });
        await click('renameApply');
        await until('quiet');
        card = await until('renamed');
      }
      return { ...card, provider_name: args.provider_name };
    },
    async inspect_properties() {
      const selection = await until('targetCard');
      await until('saveSelection');
      const inspector = await until('inspectorBaseline');
      await until('exposeCard');
      await click('cardRow');
      await until('selectedCard');
      if (inspector === 'closed') await button('btnShowDescription', { arm: 'restoreInspector' });
      return { connection_id: selection.connection_id, properties: await until('properties') };
    },
    async configure_view() {
      if (args.view_mode && args.view_mode !== (await until('inventory')).view_mode) {
        await button(args.view_mode === 'table' ? 'btnTable' : 'btnMedium', { edit: true });
        await until('viewMode', args.view_mode);
      }
      if (args.tree_visible !== undefined && args.tree_visible !== (await until('inventory')).tree_visible) {
        await button('btnShowVendors', { edit: true });
      }
      if (args.group_by !== undefined) {
        let { group_by } = await until('inventory');
        if (group_by !== args.group_by && group_by !== 'none') {
          await button('btnGroupConnections', { edit: true });
          if (group_by === 'label') group_by = await until('afterLabelGrouping', args.group_by);
          else {
            await until('verifyGrouping', 'none');
            group_by = 'none';
          }
        }
        if (group_by !== args.group_by && args.group_by === 'group') {
          await button('btnGroupConnections', { edit: true });
          await until('verifyGrouping', 'group');
        }
      }
      if (args.sort === 'reset' && (await until('inventory')).sort) {
        await until('openSortMenu');
        await click('sortReset', undefined, { edit: true });
        await until('sortResetApplied');
      } else if (args.sort && args.sort !== 'reset') {
        const { view_mode } = await until('inventory');
        if (view_mode === 'tiles') {
          await button('btnTable', { edit: true, arm: 'restoreTiles' });
          await until('viewMode', 'table');
        }
        changed = true;
        await until('setSort', args.sort);
        if (view_mode === 'tiles') {
          await button('btnMedium');
          await until('restoreTilesState', 'tiles');
        }
      }
      if (args.collapsed_groups || args.expand_all_groups) {
        const requested = await until('groupChanges');
        for (const index of requested) await click('groupHeader', index, { edit: true });
      }
      return until('verifyView');
    },
    async search() {
      await readField('search', args.scope, { value: args.query });
      return until('searchResult');
    },
    async filter() {
      const enabled = !args.clear_all && args.enabled;
      for (const field of args.clear_all ? Object.keys(fields) : [args.field]) {
        await readField('filter', field, { enabled, value: enabled ? args.value : '' }, true);
      }
      const filters = await readFilters();
      const f = filters.find(entry => entry.field === args.field);
      if (args.clear_all ? filters.some(entry => entry.enabled || entry.active) : f?.enabled !== args.enabled)
        throw Error('CONNECTION_FILTER_UNCONFIRMED');
      const { visible_count, total_count, hidden_count, visible_connections } = await until('verifyFilters');
      return { filters, visible_count, total_count, hidden_count, visible_connections };
    },
  };
  const scenarioActions = {
    async inspect_scenario_connections() {
      await until('openPalette');
      const connections = await until('paletteInventory');
      return until('scenarioInventory', connections);
    },
    async add_derived() {
      await until('graphBaseline');
      await until('openPalette');
      await until('paletteTarget');
      await openMenu('paletteRow', undefined, 'mniAddConnectionInheritedNode', { edit: true });
      return until('verifyDerived');
    },
    async repair_reference() {
      await until('openPalette');
      await until('paletteTarget');
      await until('restorePalette');
      if (await until('repairBaseline') === 'unchanged') return until('verifyRepair');
      await openMenu('graphNode', undefined, 'mniSetupNode', { arm: 'wizard', method: 'point' });
      if (!(await until('wizardTarget')).checked) await click('wizardCheckbox');
      if (await until('wizardAdvance') === 'next') await click('wizardNext');
      await click('wizardDone', undefined, { edit: true });
      return until('verifyRepair');
    },
  };
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid},${sensitive},${JSON.stringify(fields)},${safePropertyValue})`);
    await until('quiet');
    stage = action;
    if (scenarioAction) output = await scenarioActions[action]();
    else {
      await enterModule();
      await click('tile', 'Подключения', { method: 'dblclick' });
      output = await listActions[action]();
    }
  } catch (error) {
    failure = /^CONNECTION_[A-Z_]+$/.test(error.message) ? error.message : 'CONNECTION_UI_UNCONFIRMED';
  } finally {
    restoring = true;
    if (handle) {
      clean = true;
      const attempt = async (command, work = () => until(command)) => {
        try {
          await work();
        } catch {
          if (!failure && clean) stage = command;
          clean = false;
        }
      };
      await attempt('closeTransient', closeTransient);
      if (scenarioAction) await attempt('restorePalette');
      else {
        await attempt('restoreList', async () => {
          if (!await read('at', 'list')) return;
          await attempt('restoreInspector', async () => {
            if (await until('restoreInspectorState') === 'open') {
              await button('btnShowDescription');
              await until('restoreInspectorState', 'closed');
            }
          });
          await attempt('restoreExposure');
          await attempt('restoreSelection');
          await attempt('restoreCatalogBranches');
          await attempt('restoreCatalog', async () => {
            if (await until('restoreCatalogState') === 'open') {
              await button('btnShowVendors');
              await until('restoreCatalogState', 'closed');
            }
          });
          await attempt('restoreTiles', async () => {
            if (await until('restoreTilesState') === 'table') {
              await button('btnMedium');
              await until('restoreTilesState', 'tiles');
            }
          });
          await attempt('listCleanup');
        });
        await attempt('restoreScenario', async () => {
          if (await read('at', 'list')) await enterModule();
          if (await read('at', 'module')) {
            await click('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', { method: 'dblclick' });
          }
        });
      }
      await attempt('scenario', () => until('at', 'scenario'));
      await attempt('quiet');
      if (!clean) failure ??= 'CONNECTION_UI_CLEANUP_UNCONFIRMED';
      await handle.dispose().catch(() => {});
    } else clean = true;
  }
  return receipt(task, {
    actionKey: task.key,
    status: !failure && clean ? 'SUCCEEDED' : changed || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    output: !failure && clean ? { document_id, workflow_id, action, ...output } : {},
    effectPossible: changed, cleanupComplete: clean,
    code: failure, message: failure && 'Connection UI operation could not be confirmed (stage=' + stage + ')',
  });
}

export function bindConnectionUi(task, runtime, guid, sensitive, fields, safePropertyValue) {
  const ui = runtime(task);
  const session = ui.requireSession({ writable: task.writable });
  const { card, main, workflow, pkg, model, prefix, prep, prepare, owner, conn, app, tab } = session;
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode;
  const args = task.parameters, base = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizrdMCF';
  const ext = globalThis.bg.ext;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg
    && model?.FDiagram && model.FDiagram.FIsSubmodel !== true, 'A prepared root scenario is required');
  const packageFile = pkg.PackageFileName, readOnly = pkg.ReadOnly;
  ui.need(typeof readOnly === 'boolean', 'Studio package access could not be verified');
  const statuses = ['untested', 'on', 'off', 'error'];
  const captions = { everywhere: 'Везде', group: 'Группа', label: 'Метка', path: 'Путь подключения' };
  const names = { configure: 'btnConfigConnection', access_modifier: 'btnAccessModification',
    clone: 'btnCloneConnection', test: 'btnTestConnection', activate: 'btnConnect', delete: 'btnDeleteConnection' };
  const tid = el => el?.getAttribute('data-tid');
  const exact = (name, root) => ui.one(ui.exact(name, root));
  const ending = (root, suffix) => root ? ui.one(ui.all('[data-tid]', root).filter(el => tid(el).endsWith(suffix))) : null;
  const cmp = (name, root) => ui.native(exact(name, root));
  const hiddenCmp = (name, root) => ui.native(ui.one([...root.querySelectorAll('[data-tid=' + JSON.stringify(name) + ']')]));
  const backgroundMask = el => el.classList.contains('bg-mask-message')
    && !el.classList.contains('x-mask') && !el.classList.contains('x-mask-msg');
  const menuName = el => /^mn(?:-\d+)?$/.test(tid(el) ?? '');
  const enabled = el => ui.visible(el) && !el.disabled && !ui.native(el)?.disabled
    && !el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  const selector = el => enabled(el) ? el.id ? '#' + CSS.escape(el.id) + ':visible'
    : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null : null;
  const label = (value, redact = false) => typeof value === 'string' && value.length <= 5000 && !redact && !sensitive(value)
    && !/\p{Cc}/u.test(value) ? { label: value } : { label_redacted: true };
  const safeName = value => typeof value === 'string' && value.trim() && value.length <= 200 && !sensitive(value)
    && !/\p{Cc}/u.test(value) ? value : '[redacted]';
  const idOf = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const treeId = async data => await idOf(data.modelNode) ?? await idOf(data.node) ?? await idOf(data.Data)
    ?? [data.guid, data.Guid, data.FGuid, data.connectionGuid, data.ConnectionGuid, data.id].map(guid).find(Boolean) ?? null;
  const treeText = data => data.DisplayName ?? data.Title ?? data.text;
  const sourceContains = (value, query) => String(value ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const storeSource = store => ext.GetStoreSource(store);
  const selected = list => ext.GetSelectedGridRecords(list) ?? [];
  const titlePath = record => record.data?.ConnectionPath;
  const cardLabel = record => label(record.data.Title, Boolean(titlePath(record)?.trim())
    && (record.data.GeneratedTitle || sourceContains(record.data.Title, titlePath(record).trim())));
  const display = (record, id) => ({
    connection_id: id, provider: safeName(record.data.Group || record.data.IconCls),
    group: record.data.Group === '' ? '' : safeName(record.data.Group), status: statuses[record.data.ConnectionStatus],
    active: record.data.ConnectionStatus === 1, generated_title: record.data.GeneratedTitle, ...cardLabel(record),
  });
  const bySymbol = (object, name) => object?.[Object.getOwnPropertySymbols(object).find(key => key.description === name)];
  const queueIdle = queue => !queue || (queue.IsEmpty === true && !queue.FLast);
  const lockIdle = root => queueIdle(root && bySymbol(root, 'LockQueue'));
  const modelIdle = () => {
    const form = model.GetUserFormView?.() ?? model.View ?? model.FView;
    const queues = form && bySymbol(form, 'LockQueues');
    const queue = queues && bySymbol(queues, 'ModelFormQueue');
    return lockIdle(form) && queue?.IsEmpty !== false && !queue?.FLast;
  };

  let armed, pendingMenu, menuOwned, wizardArmed, wizardRoot, renameOwner, renameArmed, closeRequest;
  let catalogRestore, inspectorRestore, inspectorStore, inspectorRoot, savedSelection, exposure, palette, creation, target, targetId;
  let restoreTiles, sortMenuButton;
  const catalogBranches = new Map(), inspectorExpanded = new Set();
  const diagram = model.FDiagram;
  const sameProxy = (a, b) => a != null && b != null && (a === b || globalThis.bg.ObjectEqualsCached?.(a, b) === true);
  let searchBaseline, graphBefore, repairNode, repairId, repairRecord, repairTree, repairData, repairPorts, repairBroken;
  let filterRead = new Map(), expectedFilters = new Map(), requestedGroups = [], groupChanges = [];
  let sortApplied;
  const ownerCheck = () => {
    const ctrl = card.Controller, active = ctrl?.Node?.data?.node;
    const wizardNode = wizardArmed && repairNode && active?.ParentNode?.ParentNode === workflow
      && guid(active.ParentNode.FGuid) === guid(repairNode.FGuid)
      && typeof app.WizardTreeNode === 'function' && active instanceof app.WizardTreeNode;
    ui.need(Date.now() < task.deadline && globalThis.bg?.app === app && app.Version === task.build
      && globalThis.__loginomDockPreparationV1 === prep && prep.document === document && prep.id === task.documentId
      && location.origin === task.origin && location.pathname === task.pathname
      && prep.receipts.get(task.sourceOperation) === prepare && prepare.packageNode === pkg
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active')
      && card.tab?.el?.dom === tab && (active === workflow || active === module || active === connections || wizardNode)
      && pkg.PackageFileName === packageFile && pkg.ReadOnly === readOnly && main.FReconnecting !== true
      && main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account
      && conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
    ui.need(model.FDiagram === diagram, 'The original scenario diagram was replaced');
    return { where: active === workflow ? 'scenario' : active === module ? 'module' : active === connections ? 'list' : 'wizard',
      view: ctrl.FController };
  };
  const catalogTree = view => view.Items?.pnlConnectionsTree ?? view.FCustomItems?.pnlConnectionsTree
    ?? hiddenCmp(base + ';pnlConnectionsTree', view.FView.el.dom);
  const inspectTree = root => cmp(base + ';PropertyInspector;trpInspector', root);
  const inspectorState = (view, root) => {
    const panel = view.Items?.cntDescription;
    if (!panel) return inspectTree(root) ? 'open' : 'closed';
    if (panel.getCollapsed()) return 'closed';
    return ui.visible(panel.el?.dom) ? 'open' : null;
  };
  const propertyValue = data => data.TuneVariable ? data.TuneVariableDisplayName ?? data.DisplayValue ?? null
    : data.TuneValue ?? data.DisplayValue ?? data.Value ?? data.value ?? null;
  const propertyValueAllowed = async record => {
    const data = record.data ?? {};
    const names = Object.entries(data)
      .filter(([key, text]) => key !== 'TuneVariableDisplayName'
        && /name|title|^text$|^id$|^key$|caption|label/i.test(key) && text != null && text !== '')
      .map(([, text]) => text);
    if (data.node) {
      try {
        const info = await data.node.PropertyInfo;
        const name = await info?.PropertyName;
        if (typeof name !== 'string' || !name.trim()) return false;
        names.push(name);
      } catch {
        return false;
      }
    }
    if (!record.parentNode && !data.node && !names.length) return true;
    return safePropertyValue(names, propertyValue(data));
  };
  const realList = view => view?.constructor?.name === 'ConnectionsViewWizard' && ui.visible(view.FView?.el?.dom);
  const toolbar = (root, name) => exact(base
    + (['btnMedium', 'btnTable', 'btnShowDescription'].includes(name) ? ';' : ';tbrActions;') + name, root);
  const rowDom = (grid, record) => {
    if (!record) return null;
    const view = grid.getView?.() ?? grid;
    let node = view.getNode?.(record);
    if (!ui.visible(node) || view.getRecord?.(node) !== record) {
      grid.ensureVisible?.(record, { select: false, focus: false, animate: false });
      node = view.getNode?.(record);
    }
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    node = view.getNode?.(record);
    return ui.visible(node) && grid.el?.dom?.contains(node) && view.getRecord?.(node) === record ? node : null;
  };
  const withoutTreeAnimation = (tree, fn) => {
    const render = tree.getView?.();
    if (!render) return fn();
    const animate = render.animate;
    render.animate = false;
    try {
      return fn();
    } finally {
      render.animate = animate;
    }
  };
  const treeRows = tree => {
    const store = tree?.getStore?.(), root = store?.getRoot?.();
    if (!root || store.isLoading?.() || !Array.isArray(root.childNodes)
      || (store.getProxy?.()?.type !== 'memory' && root.isLoaded?.() === false)) return null;
    const rows = [];
    root.cascadeBy(record => { if (record !== root) rows.push(record); });
    return rows;
  };
  const expandedTreeRows = (tree, remember, rows = treeRows(tree)) => {
    if (!rows || rows.some(record => record.isLoading?.())) return null;
    const branches = rows.filter(record => !(record.isLeaf?.() ?? record.data.leaf === true));
    const collapsed = branches.filter(record => record.isExpanded?.() === false);
    if (collapsed.length) {
      withoutTreeAnimation(tree, () => {
        for (const record of collapsed) {
          remember?.set(record, tree);
          record.expand(false);
        }
      });
      return null;
    }
    return tree.getStore().getProxy?.()?.type !== 'memory' && branches.some(record => record.isLoaded?.() === false)
      ? null : rows;
  };
  const wizardRows = tree => {
    const store = tree.getStore?.(), root = store?.getRoot?.();
    if (!root || store.isLoading?.() || !Array.isArray(root.childNodes) || root.isLoaded?.() === false) return null;
    const branch = ui.one(root.childNodes.filter(({ data }) =>
      data?.nodeType === 3 || (data && treeText(data) === 'Текущий модуль')), 'current module');
    if (!branch) return expandedTreeRows(tree);
    if (branch.isLoading?.()) return null;
    if (branch.isExpanded?.() === false || branch.isLoaded?.() === false) {
      withoutTreeAnimation(tree, () => branch.expand(false));
      return null;
    }
    const rows = [];
    branch.cascadeBy(record => { if (record !== branch) rows.push(record); });
    return expandedTreeRows(tree, undefined, rows);
  };
  const catalog = view => {
    const rows = expandedTreeRows(catalogTree(view), catalogBranches);
    if (!rows) return null;
    return rows.filter(record => record.isLeaf?.() ?? record.data.leaf === true).map(record => ({
      record, provider_name: treeText(record.data), family: treeText(record.parentNode.data),
      icon_cls: record.data.iconCls ?? record.data.IconCls,
    }));
  };

  const inventory = async view => {
    const store = view.Store, source = store && storeSource(store), list = view.ListView;
    if (!list || !source || !lockIdle(view.FView) || store.isLoading?.() || source.isLoading?.()
      || store.isBufferedStore || source.isBufferedStore || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
    const all = source.getRange?.(), filtered = store.getRange?.() ?? store.getData?.()?.items;
    if (!Array.isArray(all) || !Array.isArray(filtered) || all.length !== source.getCount?.()
      || source.getTotalCount?.() > all.length || source.getSource?.() || filtered.length !== store.getCount?.()
      || filtered.some(record => !all.includes(record))) return null;
    if (all.length > 200) throw Error('CONNECTION_CAPACITY');
    // Studio fills this client store with add(), without a load cycle.
    const fullStore = ui.readCompleteStoreRows(store);
    if (!store.isFiltered?.() && !fullStore.complete && fullStore.reason !== 'store_not_loaded') return null;
    const ids = await Promise.all(all.map(record => idOf(record.data.Data)));
    const same = (left, right) => left?.length === right.length && right.every((record, i) => left[i] === record);
    if (ownerCheck().view !== view || storeSource(view.Store) !== source || !same(source.getRange(), all)
      || !same(store.getRange?.() ?? store.getData?.()?.items, filtered)) return null;
    ui.need(ids.every(Boolean) && new Set(ids).size === all.length && all.every(({ data }) =>
      statuses[data.ConnectionStatus] && typeof data.Title === 'string' && typeof data.ConnectionPath === 'string'
      && typeof data.Group === 'string' && typeof data.IconCls === 'string' && typeof data.GeneratedTitle === 'boolean'),
    'Connection list has unavailable fields');
    return { all, ids: new Map(all.map((record, index) => [record, ids[index]])), filtered, store, list };
  };
  const fieldFor = name => Object.keys(fields).find(field => fields[field] === name);
  const viewState = (view, list, store) => {
    const root = view.FView.el.dom;
    const table = ui.native(toolbar(root, 'btnTable'))?.pressed;
    const tableMode = globalThis.bg?.listview?.ViewMode?.Table;
    const isTable = typeof table === 'boolean' ? table : tableMode !== undefined && list.viewMode === tableMode;
    const group = list.isGrouping === false ? null : store.getGrouper?.()?.getProperty?.();
    const sorter = store.getSorters?.()?.first?.() ?? store.getSorters?.()?.items?.[0];
    const sortField = fieldFor(sorter?.getProperty?.());
    const direction = sorter?.getDirection?.()?.toLowerCase();
    const tree = catalogTree(view);
    return { view_mode: isTable ? 'table' : 'tiles',
      tree_visible: ui.visible(tree?.el?.dom) && !tree?.hidden && !tree?.collapsed,
      group_by: group ? fieldFor(group) === 'path' ? 'other' : fieldFor(group) ?? 'other' : 'none',
      sort: sortField && ['asc', 'desc'].includes(direction) ? { field: sortField, direction } : null };
  };
  const groupsOf = (view, list, store) => {
    const grouped = store.getGrouper?.();
    if (list.isGrouping === false || !grouped) return [];
    const render = list.getView?.() ?? list;
    const isGrouping = feature => feature.ftype === 'grouping' || typeof feature.isExpanded === 'function';
    const feature = list.groupingFeature ?? render.findFeature?.('grouping')
      ?? render.getFeatures?.()?.find?.(isGrouping) ?? render.features?.find?.(isGrouping);
    const headers = ui.all('.x-grid-group-hd', list.el?.dom ?? view.FView.el.dom);
    const groups = store.getGroups?.()?.items ?? [];
    if (!groups.length && store.getCount?.()) return null;
    const caption = captions[fieldFor(grouped.getProperty?.())];
    const result = groups.map(group => {
      const key = String(group.getGroupKey?.() ?? group.getKey?.() ?? '');
      const records = group.getRange?.() ?? group.items;
      const header = feature?.getHeaderNode?.(key) ?? headers.find(el => {
        const text = ui.text(el.querySelector?.('.x-grid-group-title') ?? el);
        return el.getAttribute('data-groupname') === key || text === key || (caption && text === caption + ': ' + key);
      });
      const expanded = feature?.isExpanded?.(key);
      if (!Array.isArray(records) || (!header && typeof expanded !== 'boolean')) return null;
      const collapsed = typeof expanded === 'boolean' ? !expanded : header.getAttribute('aria-expanded') === 'false'
        || header.classList?.contains?.('x-grid-group-hd-collapsed')
        || Boolean(header.closest('.x-grid-group-collapsed'));
      return { key, records, header, collapsed, feature };
    });
    return result.every(Boolean) ? result : null;
  };
  const workbench = (view, data) => {
    const { all, filtered, ids, store, list } = data;
    const state = viewState(view, list, store);
    const groups = groupsOf(view, list, store);
    if (!groups) return null;
    const ordered = groups.length ? groups.filter(group => !group.collapsed).flatMap(group => group.records) : filtered;
    const grouped = groups.flatMap(group => group.records);
    if (groups.length && (grouped.length !== filtered.length || new Set(grouped).size !== filtered.length
      || grouped.some(record => !filtered.includes(record)))) return null;
    return { state, groups, ordered, output: { ...state, total_count: all.length, visible_count: ordered.length,
      hidden_count: all.length - ordered.length, visible_connections: ordered.map(record => display(record, ids.get(record))) } };
  };
  const pick = (rows, selectorId, selectorLabel, getId, getLabel) => {
    const matches = rows.filter(row => selectorId ? getId(row) === guid(selectorId) : getLabel(row) === selectorLabel);
    if (!matches.length) throw Error('CONNECTION_NOT_FOUND');
    if (matches.length > 1) throw Error('CONNECTION_LABEL_AMBIGUOUS');
    return matches[0];
  };

  const form = (kind, root) => {
    const expected = kind === 'filter' ? 'Фильтровать' : 'Найти';
    const forms = ui.all('[data-tid]').filter(el => tid(el).startsWith(base + ';GridMenuItemController')
      && /^GridMenuItemController(?:-\d+)?$/.test(tid(el).split(';').at(-1)));
    return ui.one(forms.filter(el => (root.contains(el) || ui.native(el))
      && ui.text(ending(el, ';btnApply')) === expected && (kind !== 'filter' || ending(el, ';chkItem'))));
  };
  const filterSetting = (panel, field) => {
    const check = ui.native(ending(panel, ';chkItem')), input = ui.native(ending(panel, ';fldInput'));
    const enabled = check?.getValue?.(), value = input?.getRawValue?.();
    return typeof enabled === 'boolean' && typeof value === 'string' ? { field, enabled, value } : null;
  };
  const columnName = combo => combo?.getRawValue?.() || combo?.getValue?.()?.DisplayText;
  const expandAncestors = (tree, record) => {
    const parents = [];
    for (let parent = record.parentNode; parent; parent = parent.parentNode) parents.unshift(parent);
    const collapsed = parents.find(parent => parent.isExpanded?.() === false);
    if (!collapsed) return true;
    if (!collapsed.isLoading?.()) withoutTreeAnimation(tree, () => collapsed.expand(false));
    return false;
  };
  const catalogLeaf = (tree, record) => {
    if (!expandAncestors(tree, record)) return null;
    const row = rowDom(tree, record);
    return row && (ending(row, ';TreeText') ?? row);
  };
  const jsonEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sortMatches = (actual, expected) => expected === 'reset' ? actual === null
    : actual?.field === expected.field && actual?.direction === expected.direction;
  const portIndex = (nodes, node, port, direction) => {
    if (!node?.FCell || !nodes.includes(node) || port?.parent !== node || port.FCell?.parent !== node.FCell
      || port.FType !== direction || !Number.isInteger(port.FSubType) || port.FSubType < 0) return;
    const groups = node.FPorts;
    if (!Array.isArray(groups) || !groups.every(group => Array.isArray(group?.FCollection))) return;
    const sameEndpoint = candidate => candidate === port || candidate?.FCell === port.FCell;
    if (port.FSubType === 9) {
      // Studio keeps native order ports outside FPorts.
      const orderPort = direction === 0 ? node.FOrderInputPort : node.FOrderOutputPort;
      const oppositePort = direction === 0 ? node.FOrderOutputPort : node.FOrderInputPort;
      if (port !== orderPort || sameEndpoint(oppositePort)
        || groups.some(group => group.FCollection.some(sameEndpoint))) return;
      const nativeIndex = port.FPortIndex;
      return nativeIndex == null || nativeIndex === 0 ? 0 : undefined;
    }
    const collection = groups[direction]?.FCollection;
    if (!collection?.includes(port)
      || groups.flatMap(group => group.FCollection).filter(sameEndpoint).length !== 1) return;
    const nativeIndex = port.FPortIndex;
    // Other port types can have explicit indexes that differ from their subtype ordinals.
    if (nativeIndex != null && port.FSubType !== 6) {
      return Number.isInteger(nativeIndex) && nativeIndex >= 0 ? nativeIndex : undefined;
    }
    const peers = collection.filter(candidate => candidate?.FType === direction && candidate.FSubType === port.FSubType);
    const index = peers.indexOf(port);
    if (index >= 0 && (nativeIndex == null || nativeIndex === index)) return index;
  };
  const portNames = node => {
    const graph = model.FDiagram.FmxGraph;
    return (node.FPorts ?? []).flatMap(group => group.FCollection ?? []).map(port => {
      if (port.parent !== node || port.FCell?.parent !== node.FCell) return null;
      const drawing = graph?.view.getState(port.FCell)?.shape?.node;
      if (port.FType === 0 && port.FSubType === 4) return 'Input_ControlVar';
      const name = tid(drawing)?.split(';').at(-1);
      if (port.FType === 1 && port.FSubType === 6) {
        const index = portIndex(diagram.FNodes.FCollection, node, port, 1);
        ui.need(Number.isInteger(index), 'Scenario graph identities unavailable');
        if (index === 0) return 'Output_Connection-0';
        if (name !== 'Output_Connection-' + index) return null;
      }
      return graph?.container?.contains(drawing) && /^(?:(?:Input|Output)_[a-z]+-\d+|Input_ControlVar)$/i.test(name ?? '')
        ? name : null;
    }).filter(Boolean);
  };
  const derivedPorts = ports => ports.includes('Output_Connection-0')
    && (ports.includes('Input_Var-0') || ports.includes('Input_ControlVar'));
  const graphState = () => {
    const nodes = diagram.FNodes?.FCollection, links = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
      'Scenario graph unavailable');
    const ids = nodes.map(node => guid(node.FGuid)).sort();
    const edges = links.map(edge => ({
      link_id: guid(edge.FGuid), source: guid(edge.FSourcePort?.parent?.FGuid), node_id: guid(edge.FTargetPort?.parent?.FGuid),
      output_index: portIndex(nodes, edge.FSourcePort?.parent, edge.FSourcePort, 1),
      input_index: portIndex(nodes, edge.FTargetPort?.parent, edge.FTargetPort, 0),
      output_type: edge.FSourcePort?.FType, output_subtype: edge.FSourcePort?.FSubType,
      input_type: edge.FTargetPort?.FType, input_subtype: edge.FTargetPort?.FSubType,
    })).sort((a, b) => (a.link_id ?? '').localeCompare(b.link_id ?? ''));
    ui.need(ids.every(Boolean) && new Set(ids).size === ids.length && edges.every(edge =>
      edge.link_id && ids.includes(edge.source) && ids.includes(edge.node_id)
      && Number.isInteger(edge.input_index) && Number.isInteger(edge.output_index)), 'Scenario graph identities unavailable');
    ui.need(new Set(edges.map(edge => edge.link_id)).size === edges.length, 'Scenario link identities are ambiguous');
    return { nodes: nodes.slice(), ids, edges };
  };
  const sameGraph = (a, b) => jsonEqual(a.ids, b.ids) && jsonEqual(a.edges, b.edges);
  const sameNodes = (a, b) => a.nodes.length === b.nodes.length && a.nodes.every(node => b.nodes.includes(node));
  const genericIo = node => ['GenericInputNode', 'GenericOutputNode'].some(name => {
    const Type = globalThis.mx?.node?.[name];
    return typeof Type === 'function' && node instanceof Type || node.constructor?.name === name;
  });
  const derivedSource = async node => {
    if (genericIo(node) || !derivedPorts(portNames(node))) return null;
    const data = await node.GetData?.();
    const vendor = await data?.Vendor;
    const type = globalThis.bg.IBGVendorInfo;
    const nativeVendor = vendor && type && await globalThis.safeCast(vendor, type);
    return guid(await nativeVendor?.Guid);
  };
  const nodeBinding = async node => {
    if (genericIo(node)) return null;
    const data = await node.GetData?.() ?? node.data;
    const component = await data?.Component;
    ui.need(component && globalThis.bg.IBGModelConnectionReferenceComponent && typeof globalThis.safeCast === 'function',
      'Scenario node component unavailable');
    const reference = await globalThis.safeCast(component, globalThis.bg.IBGModelConnectionReferenceComponent);
    if (!reference) return null;
    const engine = await reference.Engine;
    ui.need(engine, 'Reference engine unavailable');
    const source = await engine.ReferencedNode;
    const id = await idOf(source);
    ui.need(source == null || id, 'Reference source identity unavailable');
    return { node_id: guid(node.FGuid), source_connection_id: id, broken: source == null };
  };
  const currentModuleRows = async tree => {
    const rows = treeRows(tree);
    if (!rows) return null;
    const groups = rows.filter(record => !record.isLeaf?.() && treeText(record.data) === 'Текущий модуль');
    if (!groups.length) return [];
    ui.need(groups.length === 1, 'Current module group is ambiguous');
    const [group] = groups;
    if (group.isLoading?.()) return null;
    if (group.isLoaded?.() === false) {
      if (palette?.tree === tree && group.isExpanded?.() === false) palette.expanded.add(group);
      withoutTreeAnimation(tree, () => group.expand(false));
      return null;
    }
    const candidates = [];
    group.cascadeBy(record => { if (record !== group) candidates.push(record); });
    const identified = await Promise.all(candidates.filter(record => record.isLeaf?.() ?? record.data.leaf === true)
      .map(async record => ({ record, id: await treeId(record.data), title: treeText(record.data) })));
    const current = new Set(treeRows(tree));
    if (ownerCheck().where === 'module' || !current.has(group) || identified.some(({ record }) => !current.has(record))) return null;
    if (identified.some(({ id }) => !id) || new Set(identified.map(({ id }) => id)).size !== identified.length) {
      throw Error('CONNECTION_PALETTE_IDENTITIES');
    }
    return identified;
  };

  function managePalette(command) {
    const items = model.Items ?? {};
    const { pnlConnections: tree, pnlVendorsAccordeon: accordion, pnlConnectionsContainer: section } = items;
    if (command === 'restorePalette') {
      if (!palette) return true;
      if (palette.tree !== tree || palette.accordion !== accordion || palette.section !== section) return null;
      withoutTreeAnimation(tree, () => {
        for (const record of [...palette.expanded].reverse()) if (record.isExpanded?.()) record.collapse(false);
      });
      if (palette.active?.collapsed) palette.active.expand(false);
      if (palette.sectionClosed && !section.collapsed) section.collapse(null, false);
      if (palette.accordionClosed && !accordion.collapsed) accordion.collapse(null, false);
      const selection = tree.getSelectionModel?.();
      const picked = selection?.getSelection() ?? [];
      if (selection && (picked.length !== palette.selection.length || picked.some((record, i) => record !== palette.selection[i]))) {
        selection.deselectAll();
        if (palette.selection.length) selection.select(palette.selection);
      }
      if (palette.position) palette.scroll?.scrollTo?.(palette.position.x, palette.position.y, false);
      const restored = Boolean(section.collapsed) === palette.sectionClosed && Boolean(accordion.collapsed) === palette.accordionClosed
        && (!palette.active || !palette.active.collapsed) && [...palette.expanded].every(record => !record.isExpanded?.());
      if (restored) palette = null;
      return restored;
    }
    if (!tree || !accordion || !section) return null;
    if (!palette) {
      const scroll = tree.getView?.().getScrollable?.();
      palette = { tree, accordion, section, accordionClosed: Boolean(accordion.collapsed), sectionClosed: Boolean(section.collapsed),
        active: [items.pnlVendorsContainer, items.pnlDerivedVendorsContainer, section].find(pane => pane?.collapsed === false),
        selection: tree.getSelectionModel?.().getSelection?.() ?? [], expanded: new Set(), scroll, position: scroll?.getPosition() };
    }
    if (accordion.collapsed) accordion.expand(false);
    if (section.collapsed) section.expand(false);
    const active = section.ownerCt?.getLayout?.()?.getActiveItem?.();
    const box = tree.el?.dom?.getBoundingClientRect?.();
    return ui.visible(tree.el?.dom) && !accordion.collapsed && !section.collapsed && (!active || active === section)
      && box?.width > 0 && box?.height > 0;
  }
  const positionDerived = (node, existing) => {
    const graph = model.FDiagram.FmxGraph;
    const geometry = current => current.FCell?.geometry;
    const position = geometry(node), occupied = existing.map(geometry);
    ui.need([position, ...occupied].every(g => g && [g.x, g.y, g.width, g.height].every(Number.isFinite)),
      'Scenario geometry unavailable');
    const inBounds = value => value >= 64 && value <= 10000;
    const free = (x, y) => inBounds(x) && inBounds(y)
      && occupied.every(r => x + position.width + 16 <= r.x || r.x + r.width + 16 <= x
        || y + position.height + 16 <= r.y || r.y + r.height + 16 <= y);
    if (free(position.x, position.y)) return true;
    const x = Math.ceil(Math.max(64, ...occupied.map(r => r.x + r.width + 32)) / 8) * 8;
    const y = Math.ceil(Math.max(64, ...occupied.map(r => r.y + r.height + 32)) / 8) * 8;
    const clamp = value => Math.min(10000, Math.max(64, value));
    let next = [[x, clamp(position.y)], [clamp(position.x), y]].find(([nx, ny]) => free(nx, ny));
    if (!next) {
      const columns = [64, ...occupied.map(r => r.x + r.width + 16)].filter(inBounds);
      const rows = [64, ...occupied.map(r => r.y + r.height + 16)].filter(inBounds);
      for (const ny of rows) {
        const nx = columns.find(nx => free(nx, ny));
        if (nx !== undefined) {
          next = [nx, ny];
          break;
        }
      }
    }
    ui.need(next && graph?.isCellMovable(node.FCell), 'No free position for the connection node');
    graph.moveCells([node.FCell], next[0] - position.x, next[1] - position.y);
    return false;
  };

  return async (command, value) => {
    const { where, view } = ownerCheck();
    const root = view?.FView?.el?.dom;
    const wizard = wizardArmed && (exact(wizardTid) ?? exact('WizrdMCF'));
    if (wizard && (where === 'wizard' || where === 'scenario') && ui.native(wizard)) {
      ui.need(!wizardRoot || wizard === wizardRoot, 'Reference wizard was replaced');
      if (where === 'wizard' && view?.constructor?.name === 'WizardModelComponentForm' && view.FView?.el?.dom === wizard) {
        if (sameProxy(view.FModelNode, repairData)) wizardRoot = wizard;
      }
    }
    const box = globalThis.Ext?.Msg, boxRoot = box?.el?.dom;
    const msgTitle = box?.cfg?.title ?? box?.title;
    const msgText = box?.cfg?.message ?? box?.cfg?.msg ?? box?.msg?.el?.dom?.textContent?.trim() ?? box?.msg;
    const modal = where === 'list' && renameArmed
      && (box !== renameArmed.box || box?.cfg !== renameArmed.cfg || !renameArmed.visible)
      && msgTitle === 'Переименование подключения' && msgText === 'Метка:'
      && ui.native(boxRoot) === box && ui.visible(boxRoot) ? boxRoot : null;
    if (modal) {
      ui.need(!renameOwner || renameOwner.cfg === box.cfg && renameOwner.box === box && renameOwner.root === modal,
        'Rename dialog was replaced');
      renameOwner ??= { cfg: box.cfg, box, root: modal };
    }
    const expectedModal = modal ?? (ui.visible(wizardRoot) ? wizardRoot : null);
    const overlay = ui.classifyOverlays({ ownedWizard: wizardRoot, expectedModal });
    const isOwnedMask = mask => backgroundMask(mask)
      && (mask === card.el?.dom || mask === model.FView?.el?.dom || mask === root);
    const blocks = overlay.blockingMasks.filter(mask => !expectedModal || !isOwnedMask(mask));
    const quiet = !blocks.length && !overlay.foreignDialogs.length && !overlay.menus.length && !expectedModal;
    if (menuOwned && !ui.visible(menuOwned)) menuOwned = null;
    const openedSort = (sortMenuButton?.getMenu?.() ?? sortMenuButton?.menu)?.el?.dom;
    if (sortMenuButton && ui.visible(openedSort) && overlay.menus.includes(openedSort)) menuOwned = openedSort;
    if (pendingMenu && !menuOwned && overlay.menus.length === 1 && !blocks.length && !overlay.dialogs.length) {
      const [candidate] = overlay.menus;
      const graphMenu = pendingMenu === 'mniSetupNode' && candidate === model.FNodeContextMenu?.el?.dom;
      if ((graphMenu || (pendingMenu !== 'mniSetupNode' && menuName(candidate)))
        && ending(candidate, ';' + pendingMenu)) {
        menuOwned = candidate;
        pendingMenu = null;
      }
    }
    if (command === 'quiet') return quiet;
    if (command === 'at') return where === value;
    if (command === 'arm') {
      if (value === 'wizard') wizardArmed = true;
      if (value?.menuItem) pendingMenu = value.menuItem;
      if (value === 'rename') renameArmed = { box, cfg: box?.cfg, visible: ui.visible(boxRoot) };
      if (value === 'closeWizard') closeRequest = wizardRoot;
      if (value === 'restoreCatalog') catalogRestore = true;
      if (value === 'restoreInspector') inspectorRestore = true;
      if (value === 'restoreTiles') restoreTiles = true;
      if (value === 'search' || value === 'filter') armed = value;
      return true;
    }
    const messageControl = (dialog, name) => {
      const pattern = new RegExp('^msgbox(?:-\\d+)?;' + name + '$');
      return ui.one(ui.all('[data-tid]', dialog).filter(el => pattern.test(tid(el))));
    };
    const messageButton = (dialog, name) => {
      const el = (box?.getButton?.(name) ?? box?.msgButtons?.[name])?.el?.dom
        ?? messageControl(dialog, 'tlb;' + name);
      return el && dialog.contains(el) ? selector(el) : null;
    };
    if (command === 'closeConfirm') {
      if (!closeRequest || closeRequest !== wizardRoot
        || overlay.dialogs.length !== 1 || overlay.menus.length) return null;
      const [dialog] = overlay.dialogs;
      if (dialog !== boxRoot || ui.native(dialog) !== box
        || !String(msgText ?? ui.text(dialog)).includes('Вы действительно хотите закрыть мастер настройки?')) return null;
      const verified = ui.classifyOverlays({ prep, ownedWizard: wizardRoot, expectedModal: dialog });
      if (verified.foreignDialogs.length || verified.blockingMasks.some(mask => !isOwnedMask(mask))) return null;
      return messageButton(dialog, 'yes');
    }
    if (command === 'wizardClose') {
      if (overlay.foreignDialogs.length || blocks.length || overlay.menus.length) return null;
      return selector(ui.visible(wizardRoot) && ending(wizardRoot, ';btnClose'));
    }
    if (command === 'transient') {
      if (overlay.foreignDialogs.length || blocks.length || expectedModal) return null;
      const panel = where === 'list' && armed ? form(armed, root) : null;
      const owned = panel?.closest('.x-menu,[role="menu"]') ?? menuOwned;
      return overlay.menus.length === 1 && overlay.menus[0] === owned
        ? selector(panel ? ending(panel, ';btnApply') : owned) : null;
    }
    if (command === 'menuItem') {
      if (!menuOwned || overlay.menus.length !== 1 || overlay.menus[0] !== menuOwned
        || blocks.length || overlay.dialogs.length || !lockIdle(view.FView)) return null;
      if (where === 'list' && value === 'btnRenameConnection'
        && (!target || selected(view.ListView).length !== 1 || selected(view.ListView)[0] !== target)) return null;
      if (value === 'mniSetupNode' && (!modelIdle() || model.GetOneSelectedNode?.(false) !== repairNode
        || model.FNodeContextMenu?.el?.dom !== menuOwned)) return null;
      if (value === 'mniAddConnectionInheritedNode' && (!modelIdle()
        || palette?.tree.getSelectionModel?.().getSelection?.()[0] !== target)) return null;
      return selector(ending(menuOwned, ';' + value));
    }
    if (['renameField', 'renameApply', 'renameCancel'].includes(command)) {
      if (!modal || overlay.foreignDialogs.length || overlay.menus.length || blocks.length) return null;
      if (command === 'renameCancel') return messageButton(modal, 'cancel') ?? messageButton(modal, 'no');
      const field = box.textField?.inputEl?.dom ?? messageControl(modal, 'cnt;cnt;txt');
      const input = ui.native(field)?.inputEl?.dom ?? field?.querySelector?.('input') ?? field;
      if (!input || !modal.contains(input)) return null;
      if (command === 'renameField') return selector(input);
      return input.value === args.label ? messageButton(modal, 'ok') : null;
    }
    if (command === 'crumb' && quiet) {
      return selector(ui.one(ui.all('[data-tid]').filter(el => tid(el).startsWith(prefix + ';cnrNaviMode;b.s_')
        && ui.native(el)?._node?.data?.node === module)));
    }
    if ((command === 'navigator' || command === 'navigatorRow') && quiet) {
      const tree = exact('MF;MapTreeForm;tree');
      if (command === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      const native = ui.native(tree), render = native?.getView?.() ?? native;
      return tree && selector(ui.one(ui.all('[data-tid]', tree).filter(el => tid(el).endsWith(';TreeText')
        && render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
    }
    if (command === 'tile') {
      return quiet && where === 'module' && root && selector(ui.one(ui.all('[data-tid]', root)
        .filter(el => tid(el).includes(';ListView;headercontainer;title_') && ui.text(el) === value)));
    }
    if (command === 'listCleanup') {
      return quiet && !catalogRestore && !inspectorRestore && !savedSelection && !exposure && !restoreTiles && !catalogBranches.size;
    }

    if (command.startsWith('wizard')) {
      if (where !== 'wizard' || !wizardRoot || wizard !== wizardRoot || !ui.visible(wizardRoot)
        || blocks.length || overlay.foreignDialogs.length || overlay.menus.length
        || !lockIdle(ui.native(wizardRoot)) || !lockIdle(view.FView)) return null;

      const referenceWizard = ui.one(view.FWizardItems?.FItems?.map(item => item.FWizard)
        .filter(wizard => wizard?.constructor?.name === 'ConnectionReferenceComponentWizard') ?? []);
      if (!referenceWizard) return null;
      const pane = ending(wizardRoot, ';ConnectionReferenceComponentWizard;pnlNodesTree');
      const native = ui.native(pane);
      const isTree = cmp => typeof cmp?.getStore === 'function' && typeof cmp?.getView === 'function';
      const tree = pane ? (isTree(native) ? native : ui.one((native?.query?.('treepanel') ?? [])
        .filter(tree => isTree(tree) && ui.visible(tree.el?.dom) && pane.contains(tree.el.dom)))) : repairTree;
      if (!tree) return null;
      const rows = pane && wizardRows(tree);
      if (pane && !rows) return null;
      const choices = rows?.filter(record => typeof record.data.checked === 'boolean' && record.data.disabled !== true
        && record.data.visible !== false && (record.data.modelNode || record.data.node || record.data.Data));
      const matches = choices && (await Promise.all(choices.map(async row => ({ row, id: await treeId(row.data) }))))
        .filter(entry => entry.id === repairId);
      const row = matches ? ui.one(matches.map(entry => entry.row), 'reference target') : repairRecord;
      if (!row) return null;
      const rowData = row.data;
      const data = await repairNode.GetData?.();
      if (await treeId(rowData) !== repairId || row.data !== rowData) return null;
      const current = ownerCheck();
      if (current.where !== 'wizard' || current.view !== view || !sameProxy(data, repairData)
        || !sameProxy(view.FModelNode, data) || !ui.visible(wizardRoot) || !graphState().nodes.includes(repairNode)
        || (pane && (!ui.visible(pane) || !treeRows(tree)?.includes(row)))) return null;
      const overlays = ui.classifyOverlays({ ownedWizard: wizardRoot, expectedModal: wizardRoot });
      if (overlays.foreignDialogs.length || overlays.menus.length
        || overlays.blockingMasks.some(mask => !isOwnedMask(mask))) return null;
      ui.need(!repairRecord || (repairRecord === row && tree === repairTree), 'Reference target row changed');
      repairRecord = row;
      repairTree = tree;
      if (command === 'wizardTarget') return { checked: row.data.checked === true };
      if (command === 'wizardCheckbox') {
        if (row.data.checked || !pane || !expandAncestors(tree, row)) return null;
        const rowEl = rowDom(tree, row);
        if (!rowEl?.id) return null;
        const tagged = ending(rowEl, ';TreeCheckbox');
        const checkbox = tagged ?? ui.one(ui.all('.x-tree-checkbox', rowEl));
        if (!enabled(checkbox)) return null;
        const checkboxSelector = tagged ? '[data-tid$=";TreeCheckbox"]' : '.x-tree-checkbox';
        return '#' + CSS.escape(rowEl.id) + ' ' + checkboxSelector + ':visible';
      }
      const checked = tree.getChecked?.();
      if (row.data.checked !== true || checked?.length !== 1 || checked[0] !== row) return null;
      const next = selector(ending(wizardRoot, ';btnNext')), done = selector(ending(wizardRoot, ';btnDone'));
      if (command === 'wizardNext') return next;
      if (command === 'wizardAdvance') return next ? 'next' : done ? 'done' : null;
      if (command === 'wizardDone' && (!pane || !next)) return done;
      return null;
    }

    if (where === 'scenario' && quiet && modelIdle()) {
      if (command === 'openPalette' || command === 'restorePalette') return managePalette(command);
      if (command === 'paletteInventory' || command === 'paletteTarget' || command === 'paletteRow') {
        const tree = palette?.tree;
        const rows = await currentModuleRows(tree);
        if (!rows) return null;
        if (command === 'paletteInventory') return rows.map(({ record, id, title }) => ({
          connection_id: id, ...label(title, record.data.ConnectionPath !== '' || typeof title !== 'string'),
        }));
        const repair = args.action === 'repair_reference';
        const chosen = pick(rows, repair ? args.target_connection_id : args.connection_id,
          repair ? args.target_label : args.label, row => row.id, row => row.title);
        if (command === 'paletteTarget') {
          target = chosen.record;
          targetId = chosen.id;
          return { connection_id: chosen.id };
        }
        if (chosen.record !== target || chosen.id !== targetId) return null;
        for (let parent = target.parentNode; parent; parent = parent.parentNode) {
          if (parent.isExpanded?.() === false) palette.expanded.add(parent);
        }
        return selector(catalogLeaf(tree, target));
      }
      if (command === 'scenarioInventory') {
        const before = graphState(), { nodes, edges } = before;
        const bindings = await Promise.all(nodes.map(nodeBinding));
        const derived = await Promise.all(nodes.map((node, i) => bindings[i] ? null : derivedSource(node)));
        const after = graphState();
        if (ownerCheck().where !== 'scenario' || !sameGraph(before, after) || !sameNodes(before, after)) return null;
        const references = bindings.filter(Boolean).map(binding => ({ ...binding,
          consumers: edges.filter(edge => edge.source === binding.node_id)
            .map(({ link_id, node_id, input_index }) => ({ link_id, node_id, input_index })),
        }));
        const derived_nodes = nodes.filter((node, index) => derived[index]).map(node => ({
          node_id: guid(node.FGuid), ports: portNames(node),
        }));
        return { references, derived_nodes, palette: value };
      }
      if (command === 'graphBaseline') {
        graphBefore = graphState();
        ui.need(graphBefore.ids.length < 200, 'CONNECTION_NODE_CAPACITY');
        return true;
      }
      if (command === 'verifyDerived') {
        const before = graphState(), { nodes, ids, edges } = before;
        if (ids.length === graphBefore.ids.length) return null;
        const extra = nodes.filter(node => !graphBefore.ids.includes(guid(node.FGuid)));
        ui.need(extra.length === 1 && ids.length === graphBefore.ids.length + 1
          && jsonEqual(edges, graphBefore.edges) && graphBefore.ids.every(id => ids.includes(id)), 'Unexpected graph delta');
        const [node] = extra;
        const source = await derivedSource(node);
        const after = graphState();
        if (ownerCheck().where !== 'scenario' || !modelIdle() || ui.classifyOverlays().hasBlockingOverlay
          || !sameGraph(before, after) || !sameNodes(before, after)) return null;
        if (!source) return null;
        if (source !== targetId) throw Error('CONNECTION_DERIVED_SOURCE_MISMATCH');
        const ports = portNames(node);
        return derivedPorts(ports) && positionDerived(node, nodes.filter(other => other !== node))
          ? { node_id: guid(node.FGuid), ports, source_connection_id: source } : null;
      }
      if (command === 'repairBaseline') {
        graphBefore = graphState();
        repairNode = graphBefore.nodes.find(node => guid(node.FGuid) === guid(args.node_id));
        repairId = targetId;
        if (!repairNode || !repairId) throw Error('CONNECTION_NOT_FOUND');
        repairData = await repairNode.GetData?.();
        const binding = await nodeBinding(repairNode);
        if (!binding || !repairData) throw Error('CONNECTION_REFERENCE_REQUIRED');
        const after = graphState();
        if (ownerCheck().where !== 'scenario' || !sameGraph(graphBefore, after) || !sameNodes(graphBefore, after)) return null;
        repairPorts = portNames(repairNode);
        repairBroken = binding.broken;
        return binding.source_connection_id === repairId ? 'unchanged' : 'ready';
      }
      if (command === 'graphNode') {
        const graph = model.FDiagram.FmxGraph, canvas = graph?.container;
        const node = graph?.view.getState(repairNode.FCell)?.shape?.node;
        if (!graphState().nodes.includes(repairNode) || !ui.visible(node) || !canvas?.contains(node)) return null;
        node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const box = node.getBoundingClientRect(), bounds = canvas.getBoundingClientRect();
        for (const [dx, dy] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75]]) {
          const x = box.x + box.width * dx, y = box.y + box.height * dy;
          if (!(x > bounds.x && x < bounds.x + bounds.width && y > bounds.y && y < bounds.y + bounds.height)) continue;
          const hit = document.elementFromPoint(x, y);
          if (!hit || !canvas.contains(hit)) continue;
          if (node.contains(hit) || (node.ownerSVGElement && node.ownerSVGElement === hit.ownerSVGElement
            && graph.getCellAt?.(x - bounds.x + canvas.scrollLeft, y - bounds.y + canvas.scrollTop) === repairNode.FCell)) {
            return { x, y };
          }
        }
        return null;
      }
      if (command === 'verifyRepair') {
        const before = graphState();
        const node = before.nodes.find(node => guid(node.FGuid) === guid(args.node_id));
        if (!node || !sameGraph(graphBefore, before)) throw Error('CONNECTION_CONSUMERS_CHANGED');
        const binding = await nodeBinding(node);
        const after = graphState();
        if (ownerCheck().where !== 'scenario' || !modelIdle() || ui.classifyOverlays().hasBlockingOverlay) return null;
        const ports = portNames(node);
        const portsPreserved = repairBroken ? repairPorts.every(port => ports.includes(port)) : jsonEqual(repairPorts, ports);
        if (!sameGraph(graphBefore, after) || !sameNodes(before, after) || !portsPreserved) {
          throw Error('CONNECTION_CONSUMERS_CHANGED');
        }
        return binding?.source_connection_id === repairId
          && { node_id: binding.node_id, target_connection_id: repairId, consumers_preserved: true };
      }
    }

    if (where !== 'list' || !realList(view)) return null;
    const list = view.ListView, store = view.Store;
    const panel = armed && form(armed, root);
    const sortButton = ui.native(toolbar(root, 'btnSortConnections'));
    const sortMenu = (sortButton?.getMenu?.() ?? sortButton?.menu)?.el?.dom;
    const ownedMenu = panel?.closest('.x-menu,[role="menu"]') ?? sortMenu;
    const ownedFormReady = !overlay.foreignDialogs.length && !overlay.blockingMasks.length && !expectedModal
      && overlay.menus.every(el => el === ownedMenu || panel?.contains(el) || el.contains(panel))
      && lockIdle(view.FView);
    if (command === 'sortReset') {
      if (!ownedFormReady || !ui.visible(sortMenu) || menuOwned !== sortMenu) return null;
      const reset = (ui.native(sortMenu)?.items?.items ?? []).map(item => item.el?.dom)
        .find(el => ui.text(el) === 'Сброс сортировки')
        ?? ui.one(ui.all('.x-menu-item,[data-tid]', sortMenu).filter(el => ui.text(el) === 'Сброс сортировки'));
      return selector(reset);
    }
    if (['formOpen', 'chooseColumn', 'formControl', 'filterState', 'filterInputMatches'].includes(command)) {
      if (!panel || !ownedFormReady) return null;
      const combo = ui.native(ending(panel, ';cbxColumns'));
      const field = typeof value === 'string' ? value : value?.field;
      if (command === 'formOpen') return value === armed;
      if (command === 'chooseColumn') {
        if (columnName(combo) === captions[field]) return true;
        const matches = combo?.getStore?.()?.getRange?.()?.filter(record =>
          (record.get?.(combo.displayField) ?? record.data?.[combo.displayField] ?? record.data?.DisplayText) === captions[field]);
        const match = ui.one(matches ?? [], 'connection column');
        if (match) {
          combo.select(match);
          const columnValue = match.get?.(combo.valueField) ?? match.data?.[combo.valueField];
          if (columnValue !== undefined && combo.getValue?.() !== columnValue) combo.setValue?.(columnValue);
        }
        return null;
      }
      if (command === 'filterInputMatches') {
        const setting = columnName(combo) === captions[field] && filterSetting(panel, field);
        return setting && setting.enabled === value.enabled && (value.value === undefined || setting.value === value.value);
      }
      if (command === 'filterState') {
        const setting = columnName(combo) === captions[field] && filterSetting(panel, field);
        if (!setting) return null;
        filterRead.set(field, setting);
        return { field, enabled: setting.enabled, active: setting.enabled && setting.value !== '' };
      }
      const el = ending(panel, ';' + value.name);
      if (value.name === 'btnApply' && armed === 'filter') {
        const current = Object.keys(fields).find(field => columnName(combo) === captions[field]);
        const setting = current && filterSetting(panel, current);
        if (!setting) return null;
        expectedFilters.set(current, setting);
      }
      if (value.name === 'fldInput') return selector(ui.native(el)?.inputEl?.dom ?? el?.querySelector?.('input') ?? el);
      return selector(el);
    }
    if (command === 'searchBaseline') {
      if (!panel || !ownedFormReady || columnName(ui.native(ending(panel, ';cbxColumns'))) !== captions[args.scope]) return null;
      const data = await inventory(view);
      if (!data) return null;
      searchBaseline = data.filtered.slice();
      return true;
    }
    if (!quiet || !lockIdle(view.FView)) return null;
    if (command === 'button') {
      if (value === 'btnShowDescription') {
        const state = inspectorState(view, root);
        if (inspectorRestore ? state !== 'open'
          : state !== 'closed' || selected(list).length !== 1 || selected(list)[0] !== target) return null;
      }
      return selector(toolbar(root, value));
    }
    if (command === 'cardButtons') return Object.fromEntries(Object.entries(names)
      .map(([name, control]) => [name, Boolean(selector(toolbar(root, control)))]));
    if (command === 'inspectorBaseline') return inspectorState(view, root);
    if (command === 'restoreTilesState') {
      const table = restoreTiles && viewState(view, list, store).view_mode === 'table';
      if (!table) restoreTiles = false;
      return table ? value === 'tiles' ? null : 'table' : 'tiles';
    }
    if (command === 'restoreCatalogState') {
      const open = catalogRestore && viewState(view, list, store).tree_visible;
      if (!open) catalogRestore = false;
      return open ? value === 'closed' ? null : 'open' : 'closed';
    }
    if (command === 'restoreInspectorState') {
      if (!inspectorRestore) return 'closed';
      const state = inspectorState(view, root);
      if (state === 'closed') inspectorRestore = false;
      return value === 'closed' && state === 'open' ? null : state;
    }
    if (command === 'restoreCatalogBranches') {
      for (const [record, tree] of [...catalogBranches].reverse()) {
        if (tree !== catalogTree(view)) return null;
        if (record.isExpanded?.()) withoutTreeAnimation(tree, () => record.collapse(false));
        if (!record.isExpanded?.()) catalogBranches.delete(record);
      }
      return catalogBranches.size === 0;
    }
    if (command === 'properties') {
      const inspector = view.FPropertyInspector;
      const tree = inspectTree(root), propertyStore = tree?.getStore?.();
      const propertyRoot = propertyStore?.getRoot?.();
      const ready = () => selected(list).length === 1 && selected(list)[0] === target
        && lockIdle(view.FView) && inspectorState(view, root) === 'open'
        && (!inspector || lockIdle(inspector) && lockIdle(inspector.View)
          && inspector.View?.getLayout?.()?.getActiveItem?.() === tree
          && (!target.data?.Data || sameProxy(inspector.FModelNode, target.data.Data)));
      if (!tree || !ready()) return null;
      if (propertyStore !== inspectorStore || propertyRoot !== inspectorRoot) {
        inspectorExpanded.clear();
        inspectorStore = propertyStore;
        inspectorRoot = propertyRoot;
      }
      const rows = treeRows(tree);
      if (!rows?.length || rows.length > 400 || rows.some(record => record.isLoading?.())) return null;
      const collapsed = rows.find(record => !(record.isLeaf?.() ?? record.data.leaf === true)
        && record.isExpanded?.() === false && !inspectorExpanded.has(record));
      if (collapsed) {
        inspectorExpanded.add(collapsed);
        withoutTreeAnimation(tree, () => collapsed.expand(false));
        return null;
      }
      const allowedValues = new Map();
      const properties = await Promise.all(rows.map(async record => {
        const data = record.data, name = treeText(data) ?? data.Name ?? data.name;
        const type = safeName(data.PortType ?? data.NodeType ?? data.Type ?? data.type ?? (data.leaf ? 'property' : 'section'));
        const value = propertyValue(data);
        let depth = 0, allowed = true;
        for (let parent = record; parent; parent = parent.parentNode) {
          if (!allowedValues.has(parent)) allowedValues.set(parent, propertyValueAllowed(parent));
          allowed = await allowedValues.get(parent) && allowed;
          if (parent.parentNode) depth++;
        }
        return { name: safeName(name), depth: depth - 1, type,
          ...(allowed ? { value } : { value_redacted: true }),
        };
      }));
      const current = ownerCheck();
      if (current.where !== 'list' || current.view !== view || !ready()
        || view.FPropertyInspector !== inspector || inspectTree(root) !== tree
        || tree.getStore?.() !== propertyStore || propertyStore.getRoot?.() !== propertyRoot
        || ui.classifyOverlays().hasBlockingOverlay) return null;
      return properties;
    }
    if (command === 'catalog' || command === 'provider') {
      const leaves = catalog(view);
      if (!leaves) return null;
      if (command === 'catalog') {
        return leaves.map(({ family, provider_name, icon_cls }) => ({
          family: safeName(family), provider_name: safeName(provider_name), icon_cls: safeName(icon_cls),
        }));
      }
      const provider = pick(leaves, null, value, () => null, entry => entry.provider_name);
      if (catalogTree(view).getStore().isLoading?.()) return null;
      return selector(catalogLeaf(catalogTree(view), provider.record));
    }
    if (command === 'viewMode') return viewState(view, list, store).view_mode === value;
    if (command === 'verifyGrouping') return viewState(view, list, store).group_by === value;
    if (command === 'afterLabelGrouping') {
      if (store.getGrouper?.()?.getProperty?.() === fields.label) {
        list.isGrouping = value === 'group';
        if (list.isGrouping) store.group(fields.group);
        else store.clearGrouping();
        return null;
      }
      const { group_by } = viewState(view, list, store);
      return group_by === 'none' || group_by === value ? group_by : null;
    }
    if (command === 'openSortMenu') {
      if (!sortButton?.showMenu || sortButton.disabled) return null;
      sortMenuButton = sortButton;
      sortButton.showMenu();
      return true;
    }
    if (command === 'sortResetApplied') return viewState(view, list, store).sort === null;
    if (command === 'setSort') {
      if (sortMatches(viewState(view, list, store).sort, value)) return true;
      if (!sortApplied) {
        sortApplied = true;
        const column = (list.getColumns?.() ?? list.headerCt?.getGridColumns?.() ?? [])
          .find(column => (column.getDataIndex?.() ?? column.dataIndex) === fields[value.field]);
        if (column?.sort) column.sort(value.direction.toUpperCase());
        else store.sort(fields[value.field], value.direction.toUpperCase());
      }
      return null;
    }

    if ((command === 'restoreExposure' && !exposure) || (command === 'restoreSelection' && !savedSelection)) return true;
    const data = await inventory(view);
    if (!data) return null;
    const { all, ids, filtered } = data;
    if (command === 'saveSelection') {
      const selection = selected(list).map(record => ids.get(record));
      if (!selection.every(Boolean)) return null;
      savedSelection = selection;
      return true;
    }
    if (command === 'restoreSelection') {
      if (!savedSelection) return true;
      const selection = list.getSelectionModel?.();
      if (!selection) return null;
      const current = selected(list).map(record => ids.get(record));
      if (!jsonEqual(savedSelection, current)) {
        const original = savedSelection.map(id => all.find(record => ids.get(record) === id));
        if (!original.every(Boolean)) return null;
        selection.deselectAll();
        if (original.length) selection.select(original);
        return null;
      }
      savedSelection = null;
      return true;
    }
    if (command === 'prepareCreate') {
      if (all.length >= 200) throw Error('CONNECTION_CAPACITY');
      const leaves = catalog(view);
      if (!leaves) return null;
      const provider = pick(leaves, null, args.provider_name, () => null, entry => entry.provider_name);
      creation = { ids: new Set(ids.values()), icon: provider.icon_cls };
      return true;
    }
    if (command === 'created' || command === 'renamed') {
      const added = all.filter(record => !creation.ids.has(ids.get(record)));
      if (!added.length) return null;
      ui.need(added.length === 1 && all.length === creation.ids.size + 1
        && [...creation.ids].every(id => [...ids.values()].includes(id)), 'Unexpected connection inventory delta');
      const [record] = added;
      const providerMatches = creation.icon ? record.data.IconCls === creation.icon : record.data.Title === args.provider_name;
      ui.need(record.data.ConnectionStatus === 0 && record.data.ConnectionPath === ''
        && (command === 'renamed' ? target === record : providerMatches), 'Added card is not the requested blank provider');
      if (command === 'created') targetId = ids.get(record);
      else if (ids.get(record) !== targetId) return null;
      target = record;
      if (command === 'renamed' && (record.data.Title !== args.label || record.data.GeneratedTitle)) return null;
      return display(record, ids.get(record));
    }
    if (command === 'targetCard') {
      const record = pick(all, args.connection_id, args.label, record => ids.get(record), record => record.data.Title);
      if (target !== record) inspectorExpanded.clear();
      target = record;
      return display(target, ids.get(target));
    }
    if (command === 'selectedCard') return selected(list).length === 1 && selected(list)[0] === target;
    if (command === 'cardRow') return selector(rowDom(list, target));
    const state = workbench(view, data);
    if (!state) return null;
    if (command === 'restoreExposure') {
      if (!exposure) return true;
      if (exposure.store !== store) return null;
      const { group, filters, visible } = exposure;
      if (group) {
        const currentGroup = state.groups.find(item => item.key === group.key);
        if (!currentGroup?.collapsed) {
          currentGroup?.feature?.collapse?.(group.key);
          return null;
        }
        // Confirm the group before a restored filter can hide it.
        exposure.group = null;
      }
      let restored = true;
      const collection = filters.length ? store.getFilters?.() : null;
      collection?.beginUpdate?.();
      try {
        for (const filter of filters) {
          try {
            if (filter.getDisabled?.() !== false) filter.setDisabled(false);
          } catch {
            restored = false;
          }
        }
      } finally {
        collection?.endUpdate?.();
      }
      const originalRows = rows => creation ? rows.filter(id => id !== targetId) : rows;
      if (!restored || filters.some(filter => !(store.getFilters?.()?.items ?? []).includes(filter) || filter.getDisabled?.() !== false)
        || !jsonEqual(originalRows(filtered.map(record => ids.get(record))), originalRows(exposure.filtered))
        || !jsonEqual(originalRows(state.ordered.map(record => ids.get(record))), originalRows(visible))) return null;
      exposure = null;
      return true;
    }
    if (command === 'exposeCard') {
      exposure ??= { store, filters: [], group: null,
        visible: state.ordered.map(record => ids.get(record)), filtered: filtered.map(record => ids.get(record)) };
      if (!filtered.includes(target)) {
        const collection = store.getFilters?.();
        const active = (collection?.items ?? []).filter(filter => filter.getDisabled?.() === false);
        if (!active.length || exposure.filters.length || active.some(filter => !filter.setDisabled))
          throw Error('CONNECTION_HIDDEN_BY_FILTER');
        exposure.filters = active;
        collection?.beginUpdate?.();
        try {
          for (const filter of active) filter.setDisabled(true);
        } finally {
          collection?.endUpdate?.();
        }
        return null;
      }
      const collapsed = state.groups.find(group => group.collapsed && group.records.includes(target));
      if (!collapsed) return true;
      if (!collapsed.feature?.expand || !collapsed.feature?.collapse || exposure.group)
        throw Error('CONNECTION_GROUP_COLLAPSED');
      exposure.group = collapsed;
      collapsed.feature.expand(collapsed.key);
      return null;
    }
    if (command === 'inventory') return state.output;
    if (command === 'groupChanges') {
      requestedGroups = args.collapsed_groups ?? [];
      if (requestedGroups.some(name => !state.groups.some(group => group.key === name))) throw Error('CONNECTION_GROUP_NOT_FOUND');
      groupChanges = state.groups.filter(group => args.expand_all_groups ? group.collapsed
        : !group.collapsed && requestedGroups.includes(group.key)).map(group => group.key);
      return groupChanges.map((_, index) => index);
    }
    if (command === 'groupHeader') {
      const header = state.groups.find(group => group.key === groupChanges[value])?.header;
      if (!ui.visible(header)) return null;
      const direct = selector(header);
      if (direct) return direct;
      const container = list.el?.dom;
      const index = container && ui.all('.x-grid-group-hd', container).indexOf(header);
      return container?.id && index >= 0
        ? '#' + CSS.escape(container.id) + ' .x-grid-group-hd:visible >> nth=' + index : null;
    }
    if (command === 'verifyView') {
      const { state: actual, groups } = state;
      if (args.view_mode && actual.view_mode !== args.view_mode
        || args.tree_visible !== undefined && actual.tree_visible !== args.tree_visible
        || args.group_by && actual.group_by !== args.group_by
        || args.sort && !sortMatches(actual.sort, args.sort)
        || args.expand_all_groups && groups.some(group => group.collapsed)
        || requestedGroups.some(name => !groups.some(group => group.key === name && group.collapsed))) return null;
      const order = new Map(state.ordered.map((record, index) => [record, index]));
      const render = list.getView?.() ?? list;
      const rendered = (render.getNodes?.() ?? []).filter(ui.visible).map(node => render.getRecord(node))
        .filter(record => record?.isCollapsedPlaceholder !== true);
      if (rendered.some((record, index) => !order.has(record)
        || index && order.get(record) <= order.get(rendered[index - 1]))) return null;
      return { ...state.output, groups: groups.map(group => ({
        ...label(group.key, actual.group_by === 'other'
          || (actual.group_by === 'label' && group.records.some(record => cardLabel(record).label_redacted))),
        collapsed: group.collapsed,
      })) };
    }
    if (command === 'searchResult') {
      if (!searchBaseline || searchBaseline.length !== filtered.length
        || searchBaseline.some((record, index) => record !== filtered[index])) return null;
      const records = selected(list), record = records.length === 1 ? records[0] : null;
      const scopes = args.scope === 'everywhere' ? Object.values(fields) : [fields[args.scope]];
      const matches = item => scopes.some(field => sourceContains(item.data[field], args.query));
      const candidates = filtered.filter(matches);
      const hidden = item => state.groups.some(group => group.collapsed && group.records.includes(item));
      const selectedMatch = candidates.includes(record);
      const hiddenMatch = records.length === 0 && candidates.length > 0 && hidden(candidates[0]);
      if (!selectedMatch && !hiddenMatch && candidates.length) return null;
      const id = selectedMatch ? ids.get(record) : null;
      return { matched: selectedMatch || hiddenMatch, ...(id ? { selected_connection_id: id } : {}),
        hidden_in_collapsed_group: hiddenMatch || Boolean(record && hidden(record)),
        visible_count: state.output.visible_count,
      };
    }
    if (command === 'verifyFilters') {
      if ([...expectedFilters].some(([field, setting]) => {
        const after = filterRead.get(field);
        return after?.enabled !== setting.enabled || after?.value !== setting.value;
      })) return null;
      const expected = all.filter(record => [...filterRead.values()].every(({ field, enabled, value }) =>
        !enabled || (value !== '' && sourceContains(record.data[fields[field]], value))));
      return expected.length === filtered.length && expected.every(record => filtered.includes(record)) ? state.output : null;
    }
    return null;
  };
}
