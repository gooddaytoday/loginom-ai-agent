export function storageFilesTable(rt, main, parent, guardSession) {
  const {need, inside, native, readCompleteStoreRows} = rt;
  const maxItems = 10_000;
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const form = card?.Controller?.FController;
  const sender = form?.FFileSenderManager;
  const root = form?.FView?.el?.dom;
  const prefix = root?.getAttribute?.('data-tid');

  function guard({allowArchiveLoader = false} = {}) {
    guardSession();
    need(main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom?.classList.contains('x-tab-active')
      && card.Controller?.FController === form && form.constructor?.name === 'FileStorageForm'
      && form.FView?.el?.dom === root && rt.visible(root) && /^MF;TF(?:-\d+)?;FileStorageForm$/.test(prefix)
      && form.FFileSenderManager === sender && sender?.CurrentDirectory === parent + '/',
      'Open the exact parent in the active Files tab');
    const expectedLoaders = allowArchiveLoader && sender.FCurrentArchivingCount === 1 ? 1 : 0;
    need(sender.constructor?.name === 'FileSenderManager' && sender.FActiveLoadersCount === expectedLoaders
      && sender.FLastConflictResult === undefined && !Object.keys(sender.FCurrentUploadFilePaths ?? {}).length,
      'The Files tab has an active upload or unresolved conflict');
  }

  function view(options) {
    guard(options);
    return native(inside(root, prefix + ';pnlFileStorage;tbl'));
  }

  function store(options) {
    const fileStore = view(options)?.getStore?.();
    need(fileStore?.$className === 'bg.filedialog.FileStore', 'The Files table is unavailable');
    return fileStore;
  }

  function contents(waiting = false, options) {
    const fileStore = store(options);
    if (waiting && fileStore.isLoading?.() === true) return null;
    const observed = readCompleteStoreRows(fileStore, {maxItems});
    const data = fileStore.getData?.();
    // Native FileStore exposes loadCount; it need not publish a complete flag.
    const items = observed.complete ? observed.items : data?.items;
    const range = fileStore.getRange?.();
    const source = data?.getSource?.();
    const sameRows = rows => Array.isArray(rows) && rows.length === items.length && new Set(rows).size === rows.length
      && rows.every(record => recordSet.has(record));
    const recordSet = new Set(items);
    const loaded = observed.complete || observed.reason === 'store_not_loaded' && fileStore.complete === undefined
      && Number.isSafeInteger(fileStore.loadCount) && fileStore.loadCount > 0
      && (typeof fileStore.isLoaded !== 'function' || fileStore.isLoaded() === true);
    need(loaded && Array.isArray(items) && items.length <= maxItems && recordSet.size === items.length
      && fileStore.isLoading?.() === false && fileStore.isFiltered?.() === false
      && items.length === fileStore.getTotalCount?.() && items.length === fileStore.getCount?.()
      && sameRows(range) && (!source || sameRows(source.items)), 'The Files table is incomplete');
    const names = new Set();
    return items.filter(record => {
      const row = record?.data;
      need(record?.isModel === true && typeof row?.FileName === 'string'
        && [0, 1, 2].includes(row.Type) && !names.has(row.FileName), 'An entry cannot be identified in the Files table');
      names.add(row.FileName);
      if (row.Type === 2) {
        need(row.FileName === '..' && row.FilePath === parent.slice(0, parent.lastIndexOf('/') + 1),
          'Unexpected parent entry');
        return false;
      }
      need(row.FileName && row.FileName !== '.' && row.FileName !== '..' && !/[\/\\]/.test(row.FileName)
        && row.FilePath === parent + '/' + row.FileName + (row.Type === 1 ? '/' : ''),
        'A Files entry belongs to a different directory');
      return true;
    });
  }

  return {guard, root, prefix, view, store, contents, maxItems};
}
