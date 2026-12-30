export function workspaceTabsState(ui, task) {
  const {need, text, visible, exact, one} = ui;
  const workspaceTid = 'MF;cntMain;cntWorkspace;Workspace';
  const barTid = workspaceTid + ';t.br';
  const tabPattern = /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-[1-9][0-9]*)?$/;
  const tid = el => el?.getAttribute('data-tid') ?? null;
  const allTid = root => [...root.querySelectorAll('[data-tid]')];
  const normalizePath = value => value ? '/' + value.replaceAll('\\', '/').replace(/^\/+/, '') : null;
  const pathOf = pkg => normalizePath(pkg?.PackageFileName);
  const readRecentSourceRows = (source, {maxItems = 10000} = {}) => {
    const observed = ui.readCompleteStoreRows(source, {maxItems});
    if (observed.complete || observed.reason !== 'store_count_or_limit') return observed;
    if (source?.$className !== 'Ext.data.Store' || source.isLoaded?.() !== true || source.isLoading?.() !== false
      || source.isBufferedStore || source.remoteFilter !== false || source.remoteSort !== false
      || source.getProxy?.()?.type !== 'localstorage' || source.getPageSize?.() !== 0) return observed;
    const items = source.getData?.()?.items;
    const count = source.getCount?.();
    const totalCount = source.getTotalCount?.();
    if (!Array.isArray(items) || !Number.isSafeInteger(count) || count < 0 || items.length !== count || count > maxItems
      || !Number.isSafeInteger(totalCount) || totalCount <= count || totalCount > maxItems) return observed;
    // A synchronized local removal updates count but leaves totalCount at its load-time value.
    return ui.readCompleteStoreRows({
      isLoaded: () => source.isLoaded?.(),
      isLoading: () => source.isLoading?.(),
      isFiltered: () => source.isFiltered?.(),
      getData: () => source.getData?.(),
      getCount: () => count,
      getTotalCount: () => count,
    }, {maxItems});
  };
  // Studio leaves the cleanup column masked after Home is ready.
  const isRecentCleanMask = (entry, mask) => {
    const formTid = entry?.output.form_tid;
    if (!formTid?.endsWith(';HomePage') || entry.pkg || entry.output.icon !== 'maptree-icon-homepage'
      || task.parameters.command === 'recent_remove') return false;
    const owner = mask.closest('[data-tid]');
    const form = ui.inside(entry.card.el.dom, formTid);
    if (tid(mask) !== null || form !== entry.form || !form?.contains(owner) || tid(owner) !== formTid + ';colActionClean'
      || !mask.matches('.x-mask.x-border-box:not(.x-mask-msg):not(.bg-mask-message)')
      || mask.getAttribute('role') !== 'presentation') return false;
    const grid = ui.native(ui.inside(form, formTid + ';grdRecentPackages'));
    const store = grid?.getStore?.();
    const source = store?.getSource?.();
    return store?.isLoading?.() === false && source?.isLoading?.() === false
      && readRecentSourceRows(source).complete;
  };
  const withoutRecentCleanMask = (entry, masks) => {
    const localMasks = masks.filter(mask => isRecentCleanMask(entry, mask));
    return localMasks.length === 1 ? masks.filter(mask => mask !== localMasks[0]) : masks;
  };

  const isMainBackdrop = (mask, pinned) => mask && mask.isConnected && mask.ownerDocument === document
    && mask.matches('.x-mask:not(.bg-mask-message):not(.x-mask-msg)') && !text(mask)
    && (pinned ? mask === pinned : mask.parentElement === mainRoot
      && tid(mask) === null && mask.getAttribute('role') === 'presentation' && mask.matches('.x-border-box'));
  const readyAfterMask = (masks, allowedRoots, code) => {
    if (!masks.length) return true;
    need(new Set(masks).size === masks.length
      && masks.every(mask => allowedRoots.has(mask) && mask.isConnected && mask.ownerDocument === document
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') && mask.getAttribute('role') === null), code);
    need(masks.every((a, index) => masks.slice(index + 1).every(b => a.contains(b) || b.contains(a))), code);
    return false;
  };
  const maskRoots = (...entries) => {
    const roots = new Set(mainRoot ? [mainRoot] : []);
    for (const entry of entries) {
      if (!entry) continue;
      roots.add(entry.cardEl);
      if (entry.output.form_tid && entry.cardEl.contains(entry.form)) roots.add(entry.form);
    }
    return roots;
  };
  const quiet = (next, roots, code) => {
    const {dialogs, menus, blockingMasks} = next.overlays;
    need(!dialogs.length && !menus.length, code);
    return readyAfterMask(withoutRecentCleanMask(next.active, blockingMasks), roots, code);
  };
  const sameCard = (a, b) => !!a && !!b && a.card === b.card && a.tab === b.tab && a.el === b.el && a.cardEl === b.cardEl
    && a.output.tab_tid === b.output.tab_tid;
  const trackNewCard = code => {
    let first;
    return entry => {
      need(!first || (sameCard(first, entry) && (!first.output.active || entry.output.active)
        && (!first.output.form_tid || first.form === entry.form && first.output.form_tid === entry.output.form_tid)
        && (!first.output.icon || first.output.icon === entry.output.icon)
        && (!first.pkg || first.pkg === entry.pkg) && (!first.node || first.node === entry.node)), code);
      first = entry;
    };
  };

  const mainRoot = one(exact('MF'));
  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const map = main?.FMapTree;
  const conn = map?.FServerConnection;
  const workspace = main?.Items?.Workspace;
  const source = prep?.receipts?.get(task.sourceOperation);
  const owner = source?.stepSession;
  const guard = () => {
    // The prepared session still owns the strip when its original card is hidden or closed.
    need(Date.now() < task.deadline && globalThis.__loginomDockPreparationV1 === prep
      && globalThis.bg?.app === app && app.Application?.FInstance?.FMainForm === main
      && prep?.document === document && prep.id === task.documentId && app?.Version === task.build
      && location.origin === task.origin && location.pathname === task.pathname
      && source?.phase === 'verified' && prep.receipts.get(task.sourceOperation) === source
      && (source.workflowId ?? null) === (task.workflowRef.workflow_id ?? null)
      && JSON.parse(source.request ?? '{}').session === task.sessionId
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && main.Items.Workspace === workspace && main.FMapTree === map && map.FServerConnection === conn
      && conn?.Connected === true && conn.Session && !main.FReconnecting && conn.UserName === task.account
      && owner?.account === task.account && owner.connection === conn && owner.nativeSession === conn.Session
      && owner.remote === conn.FRemoteSession && owner.local === conn.FSession,
    'WORKSPACE_SESSION_CHANGED');
  };
  const read = () => {
    guard();
    const bar = workspace.getTabBar?.() ?? workspace.tabBar;
    const tagged = allTid(document);
    need(one(exact('MF')) === mainRoot, 'WORKSPACE_TAB_CHANGED');
    const shell = one(tagged.filter(el => tid(el) === workspaceTid));
    const root = one(tagged.filter(el => tid(el) === barTid));
    const items = bar?.items?.items;
    need(shell && shell === workspace.el?.dom && root && root === bar.el?.dom
      && shell.contains(root) && Array.isArray(items), 'WORKSPACE_TAB_BAR_UNVERIFIED');
    const domTabs = tagged.filter(el => tabPattern.test(tid(el) ?? ''));
    const activeCard = workspace.getActiveTab() || null;
    const inventory = map.PackageNodes;
    need(Number.isSafeInteger(inventory?.Count) && inventory.Count >= 0
      && typeof inventory.Items === 'function', 'WORKSPACE_PACKAGE_LIST_UNVERIFIED');
    const packages = Array.from({length: inventory.Count}, (_, index) => inventory.Items(index));
    need(packages.every(pkg => pkg instanceof app.PackageTreeNode)
      && new Set(packages).size === packages.length, 'WORKSPACE_PACKAGE_LIST_UNVERIFIED');
    const scroller = one(ui.all('.x-box-inner.x-box-scroller-body-horizontal', root));
    const bounds = (scroller ?? root).getBoundingClientRect();

    const entries = items.map(tab => {
      const el = tab?.el?.dom;
      const tabTid = tid(el);
      const match = tabPattern.exec(tabTid ?? '');
      const card = tab?.card;
      const cardEl = card?.el?.dom;
      const cardTid = 'MF;TF' + (match?.[1] ?? '');
      const controller = card?.Controller;
      const model = controller?.FController;
      const node = controller?.Node?.data?.node;
      const active = card === activeCard;
      need(match && domTabs.includes(el) && root.contains(el) && card?.tab === tab
        && cardEl?.isConnected && shell.contains(cardEl) && tid(cardEl) === cardTid
        && active === el.classList.contains('x-tab-active'),
      'WORKSPACE_TAB_CARD_UNVERIFIED');
      const cardItems = allTid(cardEl);
      const observedForms = ['HomePage', 'About', 'PackagesListForm', 'PackageListForm', 'ListViewForm', 'FileStorageForm'];
      const form = model?.FView?.el?.dom ?? model?.View?.el?.dom
        ?? one(cardItems.filter(e => observedForms.some(name => tid(e) === cardTid + ';' + name)));
      const formTid = form && cardEl.contains(form) && tid(form)?.startsWith(cardTid + ';') ? tid(form) : null;
      need(!active || (visible(cardEl) && (!formTid || visible(form))), 'WORKSPACE_ACTIVE_FORM_UNVERIFIED');
      const chain = [];
      for (let current = node; current && chain.length < 32 && !chain.includes(current); current = current.ParentNode) {
        chain.push(current);
        if (current instanceof app.PackageTreeNode) break;
      }
      const pkg = chain.at(-1) instanceof app.PackageTreeNode ? chain.at(-1) : null;
      const packageIndex = packages.indexOf(pkg);
      need(!pkg || packageIndex >= 0, 'WORKSPACE_TAB_OWNER_UNVERIFIED');
      const crumbs = cardItems.filter(e => tid(e).startsWith(cardTid + ';cnrNaviMode;b.s_'));
      const label = one([...el.querySelectorAll('.x-tab-inner')]);
      need(label, 'WORKSPACE_TAB_LABEL_UNVERIFIED');
      const close = one([...el.querySelectorAll('.x-tab-close-btn')]);
      const icons = [el, ...el.querySelectorAll('[class]')].flatMap(e =>
        (e.getAttribute('class') ?? '').split(/\s+/).filter(name => name.startsWith('maptree-icon-')));
      const x = el.getBoundingClientRect();
      const visibility = x.x >= bounds.x + bounds.width || x.x + x.width <= bounds.x ? 'clipped'
        : x.x < bounds.x || x.x + x.width > bounds.x + bounds.width ? 'partial' : 'full';
      return {tab, el, card, cardEl, node, pkg, chain, model, form, output: {
        tab_tid: tabTid, card_tid: cardTid, title: label.textContent.trim(), icon: icons[0] ?? null, form_tid: formTid,
        active, focused: el.classList.contains('x-tab-focus'),
        closable: !!close, close_label: text(close) || null, visibility,
        tooltip: el.getAttribute('title') ?? el.getAttribute('data-qtip'),
        package_index: pkg ? packageIndex : null, package_path: pathOf(pkg),
        navigation_path: crumbs.map(e => ({tid: tid(e), label: text(e)})),
      }};
    });
    const active = entries.filter(entry => entry.output.active);
    need(entries.length === domTabs.length && new Set(entries.map(entry => entry.output.tab_tid)).size === entries.length
      && active.length === (activeCard ? 1 : 0), 'WORKSPACE_TAB_INVENTORY_UNVERIFIED');
    const overlays = ui.classifyOverlays({prep});
    const [current] = active;
    const focus = document.activeElement;
    const activeFocus = focus && current?.el.contains(focus) ? 'header'
      : focus && current?.model?.FDiagram?.FmxGraph?.container?.contains(focus) ? 'diagram'
      : focus && current?.card.el.dom.contains(focus) ? 'card' : 'outside';
    return {root, scroller, entries, packages, active: current ?? null, overlays, hash: location.hash ?? '', output: {
      tabs: entries.map(entry => entry.output), packages: packages.map(pkg => ({
        name: pkg.PackageName ?? '', path: pathOf(pkg), read_only: typeof pkg.ReadOnly === 'boolean' ? pkg.ReadOnly : null,
      })),
      active_tab_tid: active[0]?.output.tab_tid ?? null, document_title: document.title,
      active_focus: activeFocus,
      scroll_left: scroller?.scrollLeft ?? 0,
      blocked: !!(overlays.dialogs.length || overlays.menus.length
        || withoutRecentCleanMask(current, overlays.blockingMasks).length),
    }};
  };
  guard();
  return {read, guard, prep, source, map, conn, normalizePath, readRecentSourceRows, withoutRecentCleanMask,
    isMainBackdrop, maskRoots, readyAfterMask, quiet, sameCard, trackNewCard};
}
