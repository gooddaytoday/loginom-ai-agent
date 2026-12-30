export async function activateWorkspacePackage({ui, input, before, state, wait, dispatch, sameWorkspace, sameEntry, sameList, samePackages}) {
  const {need} = ui;
  const surface = before.grid;
  const index = surface?.kind === 'packages' ? surface.values.findIndex(row => row.id === input.row_id) : -1;
  need(index >= 0, 'WORKSPACE_PACKAGE_ROW_UNAVAILABLE');
  const {package_index: packageIndex, name} = surface.values[index];
  const record = surface.records[index];
  const pkg = before.packages[packageIndex];
  const selection = surface.grid.getSelectionModel();
  const view = surface.grid.getView?.();
  const row = view?.getNode?.(record);
  const prefix = before.active.output.form_tid + ';colName_';
  const cell = row && ui.one(ui.all('[data-tid]', row).filter(element =>
    element.getAttribute('data-tid').startsWith(prefix)), 'Packages name cell');
  const ownsRow = () => ui.visible(row) && surface.element.contains(row) && view.getRecord(row) === record
    && cell && row.contains(cell) && ui.text(cell) === name && record.data.PackageNode === pkg;
  const isSelected = () => {
    const selected = selection.getSelection();
    return selected.length === 1 && selected[0] === record;
  };
  need(ownsRow() && ui.hitPoint(cell), 'WORKSPACE_PACKAGE_ROW_UNVERIFIED');
  const checkSelected = next => {
    need(sameWorkspace(before, next) && ownsRow() && isSelected()
      && next.grid?.grid === surface.grid && JSON.stringify(next.grid.values) === JSON.stringify(surface.values),
    'WORKSPACE_PACKAGE_LIST_CHANGED');
  };
  const doubleClick = input.gesture === 'double_click';
  const modifiers = {
    ctrl_enter: {ctrlKey: true}, alt_enter: {altKey: true}, shift_enter: {shiftKey: true},
  }[input.gesture];
  dispatch(() => {
    if (!isSelected()) selection.select(record);
    if (!doubleClick) {
      const column = ui.one((surface.grid.getColumns?.() ?? []).filter(candidate => candidate.dataIndex === 'Name'));
      if (column) surface.grid.getNavigationModel?.()?.setPosition?.(record, column);
      if (!row.contains(document.activeElement)) cell.focus({preventScroll: true});
    }
    const next = state.read();
    checkSelected(next);
    need(!next.output.blocked && (doubleClick || row.contains(document.activeElement)), 'WORKSPACE_PACKAGE_LIST_CHANGED');
    if (doubleClick) cell.dispatchEvent(new MouseEvent('dblclick', {detail: 2, bubbles: true, cancelable: true}));
    else document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...modifiers,
    }));
  });
  const settlesAt = Date.now() + 75;
  const scope = 'WORKSPACE_PACKAGE_LIST_CHANGED';
  const trackCreated = state.trackNewCard(scope);
  const homeTabs = modifiers ? [] : before.entries.filter(entry => entry !== before.active && !entry.pkg
    && entry.output.icon === 'maptree-icon-homepage' && entry.output.form_tid?.endsWith(';HomePage'));
  const after = await wait(next => {
    const survivors = next.entries.filter(entry => before.entries.some(old => old.card === entry.card));
    const added = next.entries.filter(entry => !survivors.includes(entry));
    const [created] = added;
    const optionalHome = created ? homeTabs : [];
    const keptHome = survivors.filter(entry => optionalHome.some(old => old.card === entry.card));
    const existingTarget = !modifiers ? before.entries.find(entry => entry.pkg === pkg && sameEntry(entry, next.active)) : null;
    const listAutoClosed = !created && [';PackageListForm', ';PackageForm', ';ModelForm']
      .some(suffix => existingTarget?.output.form_tid?.endsWith(suffix))
      && !survivors.some(entry => entry.card === before.active.card);
    const required = before.entries.filter(entry => !optionalHome.includes(entry)
      && !(listAutoClosed && entry === before.active));
    const packageCard = created && (created.pkg === pkg || !created.pkg && !created.node)
      && (!created.output.form_tid || [';PackageForm', ';ModelForm'].some(suffix =>
        created.output.form_tid === created.output.card_tid + suffix))
      && (!created.output.icon || ['maptree-icon-package', 'maptree-icon-workflow'].includes(created.output.icon));
    const atList = sameEntry(next.active, before.active);
    const replaced = next.entries.find(entry => state.sameCard(before.active, entry));
    const navigationPath = before.active.output.navigation_path;
    const listLoadingMasks = !modifiers && replaced && !replaced.pkg && before.active.node
      && replaced.node === before.active.node && navigationPath.length > 0 && replaced.output.navigation_path.length === 0
      && sameEntry(before.active, {...replaced, output: {...replaced.output, navigation_path: navigationPath}})
      ? next.overlays.blockingMasks.filter(mask => mask.isConnected && mask.ownerDocument === document
        && (mask === replaced.cardEl || replaced.cardEl.contains(mask))
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') && mask.getAttribute('role') === null)
      : [];
    const inPlace = !modifiers && !atList && replaced && replaced === next.active
      && (replaced.pkg === pkg || !replaced.pkg && !replaced.node || listLoadingMasks.length > 0)
      && (!replaced.output.form_tid || [';PackagesListForm', ';PackageListForm', ';PackageForm', ';ModelForm']
        .some(suffix => replaced.output.form_tid === replaced.output.card_tid + suffix))
      && (!replaced.output.icon || ['maptree-icon-packages', 'maptree-icon-package', 'maptree-icon-workflow']
        .includes(replaced.output.icon));
    const records = atList ? surface.readRows() : null;
    need(next.root === before.root && samePackages(before, next)
      && sameList(required, survivors.filter(entry => !keptHome.includes(entry)), (old, entry) =>
        inPlace && entry === replaced ? state.sameCard(old, entry) : sameEntry(old, entry))
      && keptHome.every(entry => optionalHome.some(old => sameEntry(old, entry)))
      && added.length <= (modifiers ? 0 : 1)
      && (!created || next.active === created && packageCard)
      && (atList || !modifiers && (inPlace || existingTarget || created))
      && (next.hash === before.hash || !atList && !next.hash)
      && (!atList || surface.element.isConnected && records.complete
        && sameList(surface.records, records.items, (a, b) => a === b) && isSelected() && record.data.PackageNode === pkg), scope);
    trackCreated(created);
    const roots = state.maskRoots(before.active, next.active);
    if (inPlace) for (const mask of listLoadingMasks) roots.add(mask);
    if (!state.quiet(next, roots, scope)) return false;
    const formTid = next.active?.output.form_tid;
    return modifiers ? Date.now() >= settlesAt : next.active?.pkg === pkg && !!formTid && !formTid.endsWith(';PackagesListForm');
  }, 'WORKSPACE_PACKAGE_LIST_ACTIVATION_UNCONFIRMED');
  return {after, packageListResult: {
    row_id: input.row_id, list_tab_tid: before.active.output.tab_tid, package_index: packageIndex, activated: !modifiers,
  }};
}
