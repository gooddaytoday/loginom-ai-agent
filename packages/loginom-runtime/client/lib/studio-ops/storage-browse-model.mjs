export function storageBrowseModel(ui, task, readFavorites, expectedOverlays, verify) {
  const {need, all, one, inside, exact, native, visible} = ui;
  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const connection = main?.FMapTree?.FServerConnection;
  const workspace = main?.Items?.Workspace;
  const card = workspace?.getActiveTab?.();
  const controller = card?.Controller;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  need(Date.now() < task.deadline && prep?.document === document && prep.id === task.documentId
    && location.origin === task.origin && location.pathname === task.pathname && app?.Version === task.build
    && prepared?.phase === 'verified' && JSON.parse(prepared.request ?? '{}').session === task.sessionId
    && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
    && connection?.Connected === true && connection.Session && main.FReconnecting !== true
    && connection.UserName === task.account && owner?.account === task.account
    && owner.connection === connection && owner.nativeSession === connection.Session
    && owner.remote === connection.FRemoteSession && owner.local === connection.FSession,
  'The prepared storage session changed');

  const tab = card?.tab?.el?.dom;
  const tabTid = tab?.getAttribute('data-tid');
  const match = /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-\d+)?$/.exec(tabTid ?? '');
  need(match && one(exact(tabTid)) === tab && tab.classList.contains('x-tab-active')
    && all('.x-tab-active[data-tid]').filter(el =>
      /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(el.getAttribute('data-tid'))).length === 1,
  'The active workspace tab is unverified');

  const prefix = 'MF;TF' + (match[1] ?? '');
  const filesTid = prefix + ';FileStorageForm';
  const form = controller?.FController;
  const formEl = form?.FView?.el?.dom ?? form?.View?.el?.dom;
  const sender = form?.FFileSenderManager;
  const filesRoot = one(exact(filesTid));
  const activeFilesEl = form?.constructor?.name === 'FileStorageForm' && filesRoot === formEl ? formEl : null;
  const favoritesRoot = one(exact(prefix + ';FavoritesForm'));
  const activeFavoritesEl = !filesRoot && (!formEl || favoritesRoot === formEl) ? favoritesRoot : null;
  const cardEl = card?.el?.dom;
  const activeTabFormEl = cardEl && one(exact(prefix)) === cardEl ? cardEl : null;
  const maskHosts = [activeFilesEl, activeFavoritesEl, activeTabFormEl];
  const overlays = ui.filesOverlays(activeFilesEl, {prep, ...expectedOverlays, maskHosts});
  need(overlays.foreignDialogs.length === 0 && overlays.menus.length === 0, 'Another Studio dialog or menu is open');
  const busy = overlays.blockingMasks.length > 0;
  const tabs = all('[data-tid]').filter(el =>
    /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(el.getAttribute('data-tid')));
  const scope = {tabs, prep, prepared, workspace, card, controller, tab, tabTid, prefix, filesTid, busy,
    preparedWorkflow: tab === prepared.tab && controller?.Node?.data?.node
      === (prepared.nodeTargetWorkflowNode ?? prepared.stepWorkflowNode)};
  const normalize = path => path === '/' ? path : path?.replace(/\/$/, '');
  const allowed = path => typeof path === 'string'
    && path.startsWith('/') && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
    && !/^\/(?:common|temp)(?:\/|$)/i.test(path)
    && task.roots.some(root => path === root || path.startsWith(root + '/'));
  if (task.parameters.command === 'open_package') {
    const inventory = main.FMapTree.PackageNodes;
    need(Number.isSafeInteger(inventory?.Count) && inventory.Count >= 0 && inventory.Count <= 10000
      && typeof inventory.Items === 'function', 'The package inventory is unavailable');
    const packages = Array.from({length: inventory.Count}, (_, index) => inventory.Items(index));
    const pathOf = pkg => typeof pkg?.PackageFileName === 'string' && pkg.PackageFileName
      ? '/' + pkg.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') : null;
    const matches = packages.filter(pkg => pkg instanceof app.PackageTreeNode && pathOf(pkg) === task.packagePath);
    need(matches.length <= 1, 'Multiple open packages share the requested path');
    const workflow = controller?.Node?.data?.node;
    let packageNode = workflow;
    for (let depth = 0; packageNode && !(packageNode instanceof app.PackageTreeNode) && depth < 32; depth++)
      packageNode = packageNode.ParentNode;
    const activePackage = workflow instanceof app.WorkFlowTreeNode && form instanceof app.ModelForm
      && packageNode === matches[0] && typeof matches[0]?.ReadOnly === 'boolean' ? matches[0] : null;
    Object.assign(scope, {packages, packageMatch: matches[0] ?? null, activePackage});
  }

  if (verify && ['favorites_open', 'favorite_add'].includes(task.parameters.command)) {
    const favoritesSurface = readFavorites(ui, prefix, allowed, null, true);
    if (favoritesSurface && !filesRoot) {
      const {root, store} = favoritesSurface;
      const controlsMounted = inside(root, prefix + ';FavoritesForm;btnTile')
        && inside(root, prefix + ';FavoritesForm;btnTable');
      if (busy || !controlsMounted || !store || store.isLoading?.() === true)
        return {...scope, allowed, favoritesSurface, busy: true};
    }
  }
  if (!busy) {
    const favorites = readFavorites(ui, prefix, allowed);
    if (favorites) {
      need(!filesRoot, 'Files and Favorites are both visible in the active tab');
      return {...scope, allowed, favorites};
    }
  }

  if (form?.constructor?.name !== 'FileStorageForm') return {...scope, allowed};

  need(filesRoot === formEl && sender?.constructor?.name === 'FileSenderManager',
    'The Files form is unverified');
  if (busy) return {...scope, form, allowed};
  const bar = one(exact(prefix + ';NavigationBar;NavigationPanel'));
  const directory = normalize(sender.CurrentDirectory);
  const crumbs = bar ? all('[data-tid]', bar).filter(el =>
    el.getAttribute('data-tid').startsWith(prefix + ';cnrNaviMode;b.s_')) : [];
  if (crumbs[0]?.getAttribute('data-tid') === prefix + ';cnrNaviMode;b.s_Сервер' && !ui.text(crumbs[0]))
    crumbs.shift();
  const labels = crumbs.map(crumb =>
    one(all('.x-btn-inner-default-toolbar-small', crumb), 'breadcrumb label')?.textContent.trim() ?? '');
  need(labels[0] === 'Файлы'
    && labels.slice(1).every(part => part && !/[\\/\x00-\x1f\x7f]/.test(part) && part !== '.' && part !== '..')
    && '/' + labels.slice(1).join('/') === directory && (directory === '/' || allowed(directory)),
  'The Files address is unverified or outside the assigned directories');

  const grid = inside(formEl, filesTid + ';pnlFileStorage;tbl');
  const view = native(grid);
  const store = view?.getStore?.();
  need(store?.$className === 'bg.filedialog.FileStore', 'The Files table is unverified');
  if (store.isLoading?.() === true) return {...scope, form, allowed, busy: true};
  const model = ui.readCompleteStoreRows(store, {maxItems: 10000});
  need(model.complete, 'The Files model is incomplete');
  const records = model.items;
  const selected = view.getSelectionModel?.()?.getSelection?.();
  const focus = view.getNavigationModel?.()?.getPosition?.()?.record ?? null;
  need(Array.isArray(selected) && selected.every(record => records.includes(record))
    && (!focus || records.includes(focus)), 'Selection or focus is outside the Files model');
  const nodes = view.getNodes?.();
  need(Array.isArray(nodes), 'Rendered Files rows are unverified');
  const rendered = new Map();
  for (const node of nodes.filter(visible)) {
    const record = view.getRecord(node);
    need(grid.contains(node) && records.includes(record) && !rendered.has(record),
      'A rendered row does not match the Files model');
    rendered.set(record, node);
  }

  const nameHeader = inside(formEl, filesTid + ';colName');
  const paths = new Set();
  const parent = directory.slice(0, directory.lastIndexOf('/')) || '/';
  const rows = records.map(record => {
    const data = record?.data;
    const name = data?.FileName;
    const kind = {0: 'file', 1: 'folder', 2: 'parent'}[data?.Type];
    need(record?.isModel === true && Number.isInteger(data?.Type) && kind && typeof name === 'string' && name
      && !/[\\/\x00-\x1f\x7f]/.test(name) && name !== '.' && (name === '..') === (kind === 'parent'),
    'A Files entry has no exact name or type');
    const path = kind === 'parent' ? parent : (directory === '/' ? '' : directory) + '/' + name;
    need(!paths.has(path) && (kind === 'file' ? data.FilePath : normalize(data.FilePath)) === path
      && typeof data.Checked === 'boolean' && (kind !== 'parent' || directory !== '/'),
    'A Files entry has an ambiguous path or check state');
    paths.add(path);
    const node = rendered.get(record);
    const tid = filesTid + ';colName_' + name.replace(/\s/g, '_').replaceAll(',', '');
    const nativeCell = node ? one(all('td.x-grid-cell-colName', node)) : null;
    const taggedCell = inside(node, tid);
    need(!nativeCell || !taggedCell || nativeCell === taggedCell, 'The Files name cell is ambiguous');
    const cell = nativeCell ?? taggedCell;
    const label = cell?.textContent.trim();
    need(cell ? label === name || (cell === nativeCell && !label) : !node || !nameHeader,
      'A visible name cell differs from its record');
    const timestamp = typeof data.Time === 'string' || typeof data.Time === 'number' || data.Time instanceof Date
      ? new Date(data.Time) : null;
    const entry = {path, name, kind, rendered: !!node, selected: selected.includes(record),
      checked: data.Checked, focused: record === focus, read_only: typeof data.ReadOnly === 'boolean' ? data.ReadOnly : null,
      size_bytes: Number.isSafeInteger(data.Size) && data.Size >= 0 ? data.Size : null,
      file_type: typeof data.FileType === 'string' ? data.FileType : null,
      modified_at: timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null};
    return {entry, cell, node, record};
  });

  const nativeSorters = store.getSorters?.()?.getRange?.();
  need(Array.isArray(nativeSorters), 'Native Files sorters unavailable');
  const sorters = nativeSorters.map(sorter => {
    const property = sorter.getProperty?.() ?? null;
    const direction = sorter.getDirection?.();
    need((property === null || typeof property === 'string') && ['ASC', 'DESC'].includes(direction),
      'A Files sorter is unverified');
    return {property, direction};
  });
  const headers = Object.entries(task.columns).flatMap(([column, [suffix, property, first]]) => {
    const element = inside(formEl, filesTid + ';' + suffix);
    if (!element) return [];
    const direction = ['ASC', 'DESC'].find(value => element.classList.contains('x-column-header-sort-' + value)) ?? null;
    return [{column, element, direction, property, first}];
  });

  const nav = one(exact(prefix + ';NavigationBar'));
  const controls = [
    ...['btnRefresh', 'btnUpload', 'btnCreateDirectory', 'btnCreatePackage', 'btnRename', 'btnCopy',
      'btnCut', 'btnPaste', 'btnDelete', 'btnDownload'].map(suffix => [formEl, filesTid + ';' + suffix, suffix]),
    ...['back', 'forward', 'up', 'share'].map(suffix => [nav, prefix + ';' + suffix, suffix]),
  ].flatMap(([root, tid, control]) => {
    const element = inside(root, tid);
    const component = native(element);
    if (!component) return [];
    return [{control, enabled: !component.disabled && !component.isDisabled?.()
      && !element.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')}];
  });

  let tree;
  if (task.parameters.command === 'inspect') {
    const localTree = one(exact(filesTid + ';MapTreeForm;tree'));
    need(!localTree || formEl.contains(localTree), 'The Files tree is outside the active form');
    const element = localTree ?? one(exact('MF;MapTreeForm;tree'));
    if (element) {
      const treeStore = native(element)?.getStore?.();
      need(treeStore?.$className === 'bg.app.MapTreeStore', 'The Files tree store is unverified');
      const root = treeStore.getRoot?.();
      need(typeof root?.cascadeBy === 'function', 'The Files tree model is unverified');
      tree = [];
      const seen = new Set();
      root.cascadeBy(node => {
        const parts = [];
        let current = node;
        while (current && parts.length < 32) {
          const label = current.get?.('text');
          if (label === 'Файлы' && current.parentNode?.get?.('text') === 'Сервер') {
            const path = '/' + parts.reverse().join('/');
            if (allowed(path)) {
              const expanded = node.isExpanded?.();
              const leaf = node.isLeaf?.();
              need(!seen.has(path) && typeof expanded === 'boolean' && typeof leaf === 'boolean',
                'The assigned Files tree is ambiguous');
              seen.add(path);
              tree.push({path, expanded, leaf});
            }
            return;
          }
          if (typeof label !== 'string' || !label || /[\\/\x00-\x1f\x7f]/.test(label)
            || label === '.' || label === '..') return;
          parts.push(label);
          current = current.parentNode;
        }
      });
    }
  }

  return {...scope, form, formEl, bar, crumbs, grid, view, store, directory, rows, allowed, headers, sorters, controls, tree,
    entries: rows.filter(({entry}) => entry.kind === 'parent' ? directory !== '/' : allowed(entry.path))
      .map(row => row.entry)};
}
