export function readWorkspaceGrid(ui, task, state, {normalizePath, readRecentSourceRows}) {
  const active = state.active;
  const formTid = active?.output.form_tid;
  const packages = formTid?.endsWith(';PackagesListForm');
  if (!packages && (!formTid?.endsWith(';HomePage') || !task.packagesRoot)) return null;
  const root = ui.inside(active.card.el.dom, formTid);
  const element = ui.inside(root, formTid + (packages ? ';grdPackagesList' : ';grdRecentPackages'));
  const grid = ui.native(element);
  const store = grid?.getStore?.();
  if (grid?.$className !== 'Ext.grid.Panel' || store?.isLoading?.()) return null;

  if (packages) {
    const readRows = () => {
      if (grid.getStore() !== store) return {complete: false, items: []};
      const observed = ui.readCompleteStoreRows(store);
      if (observed.reason !== 'store_not_loaded' || store?.$className !== 'Ext.data.Store'
        || store.isLoading?.() !== false) return observed;
      // The local list can be populated without a load event. Match every
      // row to the independent, complete PackageNodes inventory below.
      return ui.readCompleteStoreRows({
        isLoaded: () => true,
        isFiltered: () => store.isFiltered?.(),
        getData: () => store.getData?.(),
        getCount: () => store.getCount?.(),
        getTotalCount: () => store.getTotalCount?.(),
      });
    };
    const data = readRows();
    if (!data.complete || data.items.length !== state.packages.length) return null;
    const scalar = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : null;
    const values = data.items.map(record => {
      const {id, Index, Name, Path, Version, Locale, Published, PackageNode} = record?.data ?? {};
      const packageIndex = state.packages.indexOf(PackageNode);
      const path = typeof Path === 'string' ? normalizePath(Path) : null;
      if (id == null || !Number.isSafeInteger(Index) || typeof Name !== 'string' || (Path != null && typeof Path !== 'string')
        || packageIndex < 0 || state.output.packages[packageIndex].name !== Name
        || state.output.packages[packageIndex].path !== path) return null;
      return {id: String(id), package_index: packageIndex, path, name: Name, index: Index,
        version: scalar(Version), locale: scalar(Locale), published: scalar(Published)};
    });
    const selected = grid.getSelectionModel?.()?.getSelection?.();
    if (values.some(row => !row) || new Set(values.map(row => row.id)).size !== values.length
      || new Set(values.map(row => row.package_index)).size !== values.length
      || !Array.isArray(selected) || selected.some(record => !data.items.includes(record))) return null;
    const controls = {};
    for (const name of ['btnCreate', 'btnOpen', 'btnAutoSave', 'btnPublish', 'btnEdit', 'btnSave', 'btnSaveAll', 'btnClose', 'btnCloseAll']) {
      const control = ui.inside(root, formTid + ';' + name);
      const cmp = ui.native(control);
      controls[name] = cmp ? !(cmp.isDisabled?.() || cmp.disabled || control.disabled
        || control.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) : null;
    }
    return {kind: 'packages', grid, element, readRows, records: data.items, values, output: {
      rows: values, selected_ids: selected.map(record => values[data.items.indexOf(record)].id), controls,
    }};
  }

  if (store?.$className !== 'Ext.data.ChainedStore') return null;
  const source = readRecentSourceRows(store.getSource?.());
  const shown = store.getRange?.();
  if (!source.complete || !Array.isArray(shown) || shown.length !== store.getCount?.()
    || new Set(shown).size !== shown.length || !shown.every(record => source.items.includes(record))) return null;

  const values = source.items.map(record => {
    const {id, UserName, Favorite, PackageName, FilePath, OpenDate} = record?.data ?? {};
    const openedAt = OpenDate instanceof Date && Number.isFinite(OpenDate.getTime()) ? OpenDate.toISOString() : OpenDate;
    return {id: String(id ?? ''), owner: UserName, favorite: Favorite, name: PackageName, path: FilePath, opened_at: openedAt};
  });
  if (values.some(row => !row.id || typeof row.owner !== 'string' || typeof row.favorite !== 'boolean'
    || typeof row.name !== 'string' || typeof row.path !== 'string' || typeof row.opened_at !== 'string')
    || new Set(values.map(row => row.id)).size !== values.length) return null;
  const output = shown.flatMap(record => {
    const {owner, ...row} = values[source.items.indexOf(record)];
    return owner === task.account && row.path.startsWith(task.packagesRoot + '/') ? [row] : [];
  });
  return {kind: 'recent', grid, element, records: source.items, values, shown, output};
}
