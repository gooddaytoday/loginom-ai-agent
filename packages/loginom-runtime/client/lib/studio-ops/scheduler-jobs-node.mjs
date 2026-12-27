export function schedulerNodeSelector(ui, {stage, modal, selector, task, state}) {
  const {need, native, one, all, visible, hitPoint} = ui;
  const tid = 'MF;ModalWindow_NodeSelector';
  const guid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const {node_selector_mode = 'tree', node_filter, named_only, sort_by_guid, node_guid, node_name} = task.parameters;
  const click = el => {
    need(hitPoint(el), 'The scheduler node selector control is obscured');
    el.click();
  };
  if (stage === 'open') {
    need(!selector, 'A scheduler node picker is already open');
    const editorTid = 'MF;ModalWindow_JobEditor;JobEditor';
    const trigger = one(ui.exact(editorTid + ';edtNodeKey;trg_trgSelectNode', modal), 'node picker trigger');
    const packageField = native(ui.inside(modal, editorTid + ';cbxPackageFileName'));
    need(trigger && packageField?.getValue?.(), 'The selected package does not offer a node picker');
    if (trigger.closest('.bg-select-node-trigger-disabled,.x-form-trigger-disabled')) return null;
    click(trigger);
    return true;
  }
  if (!selector && stage === 'closed') {
    const editorTid = 'MF;ModalWindow_JobEditor';
    const main = ui.inside(modal, editorTid + ';JobEditor;t.br;tb');
    const cmp = native(main);
    const tab = cmp?.tab?.el?.dom ?? cmp?.el?.dom ?? main;
    const cancel = ui.inside(modal, editorTid + ';btnCancel');
    return hitPoint(tab) && hitPoint(cancel) ? true : null;
  }
  if (!selector) return null;
  need(!state.selector || state.selector === selector, 'The scheduler node picker was replaced');
  const body = one(all('[data-tid]', selector).filter(el => {
    const cmp = native(el);
    return [cmp, cmp?.Controller].some(value => value?.$className === 'bg.app.scheduler.view.NodeSelector');
  }), 'NodeSelector');
  if (!body) return null;
  state.selector = selector;
  if (stage === 'closed') return null;
  if (stage === 'cancel') {
    click(ui.control(selector, tid + ';btnCancel'));
    return true;
  }

  const suffix = (root, id) => one(all('[data-tid]', root).filter(el =>
    el.getAttribute('data-tid').endsWith(';' + id)), id);
  const modeButton = mode => suffix(body, mode === 'table' ? 'btnTableMode' : 'btnTreeMode');
  const pressed = el => el?.classList.contains('x-btn-pressed') === true;
  if (stage === 'tree' || stage === 'table') {
    const button = modeButton(stage);
    need(native(button), 'The requested scheduler node picker mode is unavailable');
    if (!pressed(button)) click(button);
    return pressed(button) || null;
  }
  const mode = pressed(modeButton('table')) ? 'table' : pressed(modeButton('tree')) ? 'tree' : null;
  if (!mode) return null;
  const table = mode === 'table';
  const gridElement = table ? one(all('[data-tid]', body).filter(el => {
    const cmp = native(el);
    return [cmp, cmp?.Controller].some(value => value?.$className === 'bg.app.scheduler.view.GridNodeSelector');
  }), 'scheduler node table') :
    suffix(body, 'TreeNodeSelector');
  const grid = native(gridElement);
  const view = grid?.getView?.();
  const store = grid?.getStore?.();
  // Studio adds the flat records before showing this card. Store.add() leaves isLoaded() false.
  const flatTable = table && store?.getModel?.()?.$className === 'bg.app.scheduler.ModelItemFlatNodeModel';
  const checkingTreeMark = !table && node_selector_mode === 'table' && task.parameters.verify_mode_switch === true &&
    (stage === 'switched' || stage === 'apply');
  if (!view || !store || store.isLoading?.() === true ||
      !flatTable && !checkingTreeMark && store.isLoaded?.() === false) return null;

  const column = key => {
    const name = 'col' + (table ? '' : 'Tree') + key;
    const columns = grid.getColumns?.() ?? grid.getColumnManager?.()?.getColumns() ?? [];
    return one(columns.filter(col => col.getItemId?.() === name || col.getReference?.() === name ||
      col.el?.dom?.getAttribute('data-tid')?.endsWith(';' + name)),
      'scheduler node column ' + name);
  };
  const guidColumn = column('Guid');
  const guidField = guidColumn?.getDataIndex?.() ?? guidColumn?.dataIndex;
  const nameColumn = column('Name');
  const nameField = nameColumn?.getDataIndex?.() ?? nameColumn?.dataIndex;
  if (!guidField || !nameField || table && (!column('DisplayName') || !column('Path'))) return null;
  const named = suffix(body, 'btnNamedOnly');
  const filterElement = suffix(body, 'edtNodeFilter');
  const filter = native(filterElement);
  const filterValue = () => filter?.getValue?.() ?? '';
  const direction = mode === node_selector_mode ? sort_by_guid : undefined;
  const sortField = guidColumn?.getSortParam?.() ?? guidField;
  const sorted = () => {
    const sorters = store.getSorters?.();
    const sorter = sorters?.first?.() ?? sorters?.getAt?.(0);
    return sorter?.getProperty?.() === sortField && sorter?.getDirection?.() === direction;
  };
  if (stage === 'configure') {
    if (named_only !== undefined) {
      need(native(named), 'The named-only node picker control is unavailable');
      if (pressed(named) !== named_only) click(named);
      if (pressed(named) !== named_only) return null;
    }
    if (node_filter !== undefined) {
      need(typeof filter?.getValue === 'function', 'The node picker search field is unavailable');
      if (filterValue() !== (node_filter ?? '')) {
        if (typeof store.on === 'function' && typeof store.un === 'function' && !state.searchPending) {
          state.searchPending = store;
          const settle = () => {
            store.un('datachanged', settle);
            store.un('filterchange', settle);
            state.searchPending = null;
            state.dispose = undefined;
          };
          store.on('datachanged', settle);
          store.on('filterchange', settle);
          state.dispose = settle;
        }
        if (node_filter) filter.setValue(node_filter);
        else click(suffix(body, 'edtNodeFilter;trg_ClearFilterTrigger'));
        if (filterValue() !== (node_filter ?? '')) return null;
      }
      if (state.searchPending === store) return null;
      state.dispose?.();
    }
    if (direction && !sorted()) {
      need(guidColumn.sortable !== false && store.getRemoteSort?.() !== true, 'The GUID column cannot be sorted locally');
      if (typeof guidColumn.sort === 'function') guidColumn.sort(direction);
      else store.sort(sortField, direction, 'replace');
      return sorted() || null;
    }
    return true;
  }

  const readField = (record, field) => record.get?.(field) ?? record.data?.[field];
  const isNodeCell = (el, key) =>
    new RegExp(';col' + (table ? '' : 'Tree') + key + '(?:_|$)').test(el.getAttribute('data-tid'));
  if (checkingTreeMark) {
    // The complete table already proved uniqueness. The tree only has to confirm that exact mark.
    const markedCell = one(all('[data-tid]', gridElement).filter(el =>
      isNodeCell(el, 'Guid') && guid(ui.text(el)) === guid(node_guid)), 'rendered scheduler GUID');
    const row = markedCell?.closest('.x-grid-item');
    const record = row ? view.getRecord(row) : store.getRoot?.()?.findChildBy?.(
      item => guid(readField(item, guidField)) === guid(node_guid), null, true);
    if (!record) return null;
    need(guid(readField(record, guidField)) === guid(node_guid), 'The scheduler tree row GUID changed');
    need((readField(record, nameField) ?? '') === node_name, 'The node name does not match the requested GUID');
    return nodeAction(record);
  }

  const collection = store.getData?.();
  const visibleRows = collection?.items;
  const source = collection?.getSource?.()?.items;
  const maxItems = 10000;
  const rowStore = flatTable ? {
    isLoaded: () => true,
    isBufferedStore: store.isBufferedStore,
    getProxy: () => store.getProxy?.(),
    getRemoteFilter: () => store.getRemoteFilter?.(),
    isFiltered: () => store.isFiltered?.(),
    getData: () => collection,
    getCount: () => store.getCount?.(),
    getTotalCount: () => store.getTotalCount?.(),
  } : store;
  let loaded = ui.readCompleteStoreRows(rowStore, {maxItems});
  // Only an explicitly requested local filter may reduce the visible result.
  if (!loaded.complete && ['store_filtered', 'store_count_or_limit'].includes(loaded.reason) &&
      (node_filter !== undefined || named_only !== undefined) && store.isFiltered?.() === true &&
      Array.isArray(source) && Array.isArray(visibleRows) && store.getCount?.() === visibleRows.length &&
      [0, visibleRows.length, source.length].includes(store.getTotalCount?.() ?? source.length)) {
    const full = new Set(source);
    need(new Set(visibleRows).size === visibleRows.length && visibleRows.every(record => full.has(record)),
      'The filtered node picker list does not match its source');
    loaded = ui.readCompleteStoreRows({
      getData: () => ({items: source}), getCount: () => source.length, isLoaded: () => true,
    }, {maxItems});
  }
  need(loaded.complete, 'The scheduler node picker list is incomplete');
  const pool = new Set(loaded.items);
  if (!table && store.getRoot?.()) {
    const visit = record => {
      if (!record.isRoot?.()) pool.add(record);
      if (record.isLeaf?.() ?? record.data?.leaf === true) return true;
      return (record.isLoaded?.() ?? record.data?.loaded) === true &&
        Array.isArray(record.childNodes) && record.childNodes.every(visit);
    };
    need(visit(store.getRoot()) && pool.size <= maxItems, 'The scheduler node tree is incomplete');
  }
  const hasGuid = record => {
    const value = guid(readField(record, guidField));
    return value !== '' && value !== '00000000-0000-0000-0000-000000000000';
  };
  const records = [...pool].filter(hasGuid);
  need(!table || records.length === pool.size, 'The scheduler node table contains incomplete rows');
  const guids = records.map(record => guid(readField(record, guidField)));
  need(new Set(guids).size === guids.length, 'The scheduler node picker contains duplicate GUIDs');
  if (mode === node_selector_mode &&
      (named_only !== undefined && pressed(named) !== named_only || node_filter !== undefined && filterValue() !== (node_filter ?? '') ||
        direction && !sorted())) return null;
  const visibleNodes = visibleRows.filter(hasGuid);
  if (named_only === true && mode === node_selector_mode &&
      visibleNodes.some(record => !readField(record, nameField))) return null;
  const snapshot = {
    mode, total_rows: visibleNodes.length,
    complete: true, truncated: false, named_only: pressed(named), filter: filterValue(),
    sort_by_guid: direction ?? null, checked_guid: node_guid ?? null, preserved_after_switch: null,
  };
  if (stage === 'read') return snapshot;
  const record = one(records.filter(record => guid(readField(record, guidField)) === guid(node_guid)), 'scheduler GUID');
  need(record, 'The requested node GUID is absent from the complete picker');
  if (table) need(visibleNodes.includes(record), 'The requested node GUID is excluded by the picker filter');
  need((readField(record, nameField) ?? '') === node_name, 'The node name does not match the requested GUID');
  need(!node_name || records.filter(record => readField(record, nameField) === node_name).length === 1,
    'The requested node name is ambiguous');
  return nodeAction(record, snapshot);

  function nodeAction(record, snapshot) {
    const row = view.getNode?.(record);
    if (!visible(row)) {
      grid.ensureVisible?.(record, {select: false, focus: false});
      return null;
    }
    need(gridElement.contains(row) && view.getRecord(row) === record, 'The scheduler node cell has no verified record');
    const cell = key => one(all('[data-tid]', row).filter(el => isNodeCell(el, key)), 'scheduler node ' + key + ' cell');
    const match = cell('Guid');
    need(guid(ui.text(match)) === guid(node_guid) && ui.text(cell('Name')) === node_name,
      'The rendered scheduler node does not match its record');
    const icon = one(all('img.x-action-col-icon[role="button"]', match), 'scheduler node checkmark');
    need(icon, 'The node selection checkmark is unavailable');
    if (stage === 'select') {
      if (!icon.classList.contains('bg-node-checked')) {
        need(icon.classList.contains('bg-node-unchecked'), 'The node selection state cannot be verified');
        if (!hitPoint(icon)) {
          icon.scrollIntoView({block: 'nearest', inline: 'nearest'});
          return null;
        }
        icon.click();
      }
      return true;
    }
    need(['checked', 'switched', 'apply'].includes(stage), 'Unknown scheduler node selector stage');
    if (stage === 'switched')
      need(mode !== node_selector_mode && icon.classList.contains('bg-node-checked'),
        'The checked node GUID was lost when switching picker modes');
    if (icon.classList.contains('bg-node-unchecked')) return null;
    need(icon.classList.contains('bg-node-checked'), 'The selected node changed');
    const apply = ui.inside(selector, tid + ';btnApply');
    const component = native(apply);
    if (!apply || apply.disabled || component?.isDisabled?.() === true || component?.disabled === true ||
        apply.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    if (stage !== 'apply') return snapshot ?? true;
    click(ui.control(selector, tid + ';btnApply'));
    return true;
  }
}
