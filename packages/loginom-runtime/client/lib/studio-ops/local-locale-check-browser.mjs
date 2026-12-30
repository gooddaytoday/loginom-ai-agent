export async function localLocaleCheckInStudio(api) {
  const {
    ui, task, context, entry, guard, wait, matching, ready, click, navigate, refuse, unavailable, readStoreRows,
  } = api;
  const {pkg, card, tab, controller, prefix, main} = context;
  const input = task.parameters;
  const workspace = main.Items.Workspace;
  const listNode = pkg.ParentNode;
  const listView = target => {
    const view = target?.FController?.FView?.el?.dom;
    return /(?:^|;)PackagesListForm$/.test(view?.getAttribute('data-tid') ?? '') ? view : null;
  };
  const packagesView = target => target?.Node?.data?.node === listNode ? listView(target) : null;
  const otherLists = (workspace.items?.items ?? []).filter(candidate => candidate !== card && listView(candidate.Controller));
  const listCards = otherLists.filter(candidate => packagesView(candidate.Controller));
  if (!listNode) refuse('ACCESS_LOCAL_LIST_UNAVAILABLE');
  if (listCards.length > 1 || (otherLists.length && !listCards.length)) refuse('ACCESS_LOCAL_LIST_UNVERIFIED');
  const [listCard] = listCards;
  let cancelPending;
  let restoreTab;
  entry.restoreView = async () => {
    if (cancelPending) await cancelPending();
    if (restoreTab) await restoreTab();
  };

  if (listCard) {
    const listTab = listCard.tab?.el?.dom;
    const listController = listCard.Controller;
    const originalRoutes = entry.routes;
    guard();
    if (!ready() || unavailable(listTab) || typeof workspace.setActiveTab !== 'function')
      refuse('ACCESS_LOCAL_LIST_UNAVAILABLE');
    const returnToScenario = async () => {
      await wait(() => ready(), 'ACCESS_LOCAL_TAB_RESTORE_UNCONFIRMED');
      guard();
      if (!ready() || !workspace.items?.items?.includes(card) || card.Controller !== controller
        || card.tab?.el?.dom !== tab || unavailable(tab) || controller.Node?.data?.node !== entry.returnTo)
        refuse('ACCESS_LOCAL_TAB_RESTORE_UNCONFIRMED');
      workspace.setActiveTab(card);
      if (workspace.getActiveTab() !== card) refuse('ACCESS_LOCAL_TAB_RESTORE_UNCONFIRMED');
      Object.assign(context, {card, tab, controller});
      entry.routes = originalRoutes;
      guard();
    };
    try {
      workspace.setActiveTab(listCard);
    } finally {
      if (workspace.getActiveTab() === listCard) {
        // Keep the access guard bound to the exact tab and route owned by this operation.
        Object.assign(context, {card: listCard, tab: listTab, controller: listController});
        entry.routes = new Set([listNode]);
        restoreTab = returnToScenario;
      }
    }
    if (!restoreTab) refuse('ACCESS_LOCAL_LIST_UNAVAILABLE');
  } else {
    await navigate(listNode);
  }
  const root = await wait(() => {
    const view = packagesView(context.controller);
    return ui.visible(view) && (listCard || matching(prefix + ';PackagesListForm') === view) && ready() ? view : null;
  }, 'ACCESS_LOCAL_LIST_UNAVAILABLE');

  const edit = () => matching('PackagesListForm;btnEdit', root);
  const normalizePath = path => '/' + path.replaceAll('\\', '/').replace(/^\/+/, '');
  const targetRow = async () => {
    const {grid, records} = await wait(() => {
      if (packagesView(context.controller) !== root || !ready()) return null;
      const grid = ui.native(matching('PackagesListForm;grdPackagesList', root));
      const rows = readStoreRows(grid?.getStore?.(), {maxItems: Number.MAX_SAFE_INTEGER});
      return rows.complete ? {grid, records: rows.items} : null;
    }, 'ACCESS_LOCAL_LIST_INCOMPLETE');
    const targets = records.filter(({data}) => input.package_name !== undefined
      ? data.Name === input.package_name
      : typeof data.Path === 'string' && data.Path !== '' && normalizePath(data.Path) === normalizePath(input.package_path));
    if (targets.length === 0) refuse('ACCESS_LOCAL_TARGET_MISSING');
    if (targets.length > 1) refuse('ACCESS_LOCAL_TARGET_AMBIGUOUS');
    const record = targets[0];
    if (record.data.PackageNode !== pkg) refuse('ACCESS_LOCAL_TARGET_FOREIGN');
    const view = grid.getView?.() ?? ui.native(matching('PackagesListForm;grdPackagesList;tbl', root));
    const selection = grid.getSelectionModel?.() ?? view?.getSelectionModel?.();
    const row = view?.getNode?.(record);
    if (!row || !root.contains(row) || !selection?.getSelection) refuse('ACCESS_LOCAL_ROW_UNVERIFIED');
    return {record, row, selection};
  };

  const selected = ({record, selection}) => {
    const current = selection.getSelection();
    return record.data.PackageNode === pkg && current.length === 1 && current[0] === record;
  };

  const selectRow = target => {
    const {record, row} = target;
    if (!selected(target)) {
      const cell = matching('colName_' + record.data.Name, row);
      if (unavailable(cell)) refuse('ACCESS_LOCAL_ROW_UNVERIFIED');
      click(cell);
    }
    if (!selected(target)) refuse('ACCESS_LOCAL_ROW_UNVERIFIED');
  };

  const readCell = ({record, row}) => {
    const cell = matching('colLocale_' + record.data.Name, row);
    if (!cell?.matches('td')) refuse('ACCESS_LOCAL_CELL_UNAVAILABLE');
    const hint = cell.getAttribute('data-qtip')?.replace(/&quot;|&#34;/g, '"');
    return {
      unset_style: cell.classList.contains('bg-locale-none'),
      deferred: Boolean(ui.one(ui.all('.x-grid-cell-inner.bg-grid-cell-invalid', cell))),
      current_locale_hint: hint?.match(/Текущая локаль "([^"<>\r\n]{1,200})"/)?.[1] ?? null,
    };
  };

  let ownedPicker = null;
  const form = () => matching('PackageForm');
  const open = async target => {
    selectRow(target);
    const button = await wait(() => {
      const button = edit();
      return ready() && !unavailable(button) ? button : null;
    }, 'ACCESS_LOCAL_PROPERTIES_UNAVAILABLE');
    if (!selected(target)) refuse('ACCESS_LOCAL_ROW_UNVERIFIED');
    if (form()) refuse('ACCESS_LOCAL_PROPERTIES_UNAVAILABLE');

    let ownedForm = null;
    let cancelStarted = false;
    const cancel = async () => {
      if (!ownedForm && packagesView(context.controller) === root && selected(target)) ownedForm = form();
      if (!ownedForm) return false;
      if (ui.visible(ownedForm) && !cancelStarted) {
        const cancelButton = await wait(() => {
          const button = matching('PackageForm;btnCancel', ownedForm);
          return ready(ownedForm) && !unavailable(button) ? button : null;
        }, 'ACCESS_LOCAL_CANCEL_UNCONFIRMED');
        cancelStarted = true;
        click(cancelButton, {modal: ownedForm});
      }
      await wait(() => !ui.visible(ownedForm) && !ui.visible(ownedPicker), 'ACCESS_LOCAL_CANCEL_UNCONFIRMED');
      ownedPicker = null;
      return cancelStarted;
    };

    cancelPending = cancel;
    click(button);
    ownedForm = await wait(form, 'ACCESS_LOCAL_PROPERTIES_UNAVAILABLE');
    await wait(() => ready(ownedForm), 'ACCESS_LOCAL_PROPERTIES_UNAVAILABLE');
    const name = ui.native(matching('PackageForm;edtName', ownedForm));
    if (name?.getValue?.() !== target.record.data.Name) refuse('ACCESS_LOCAL_FORM_UNVERIFIED');
    return {ownedForm, cancel};
  };

  const cancelEditor = async editor => {
    if (!await editor.cancel()) refuse('ACCESS_LOCAL_CANCEL_UNCONFIRMED');
    cancelPending = null;
  };

  const localeField = modal => ui.native(matching('PackageForm;cbxLocale', modal));
  const readSelection = modal => {
    guard();
    const field = localeField(modal);
    const key = field?.getValue?.();
    const label = field?.getRawValue?.();
    if (!ready(modal) || (key !== null && typeof key !== 'string') || typeof label !== 'string'
      || typeof field?.isDisabled !== 'function' || typeof field.readOnly !== 'boolean')
      refuse('ACCESS_LOCAL_FIELD_UNAVAILABLE');
    return {key, label, disabled: field.isDisabled(), read_only: field.readOnly};
  };

  const openCatalog = async modal => {
    const field = localeField(modal);
    const trigger = matching('PackageForm;cbxLocale;trg_picker', modal);
    if (unavailable(trigger) || field.isDisabled()) refuse('ACCESS_LOCAL_PICKER_UNAVAILABLE');
    click(trigger, {modal});
    const picker = await wait(() => {
      const shown = matching('PackageForm;cbxLocale;boundlist');
      return ready(modal) && shown && field.getPicker?.()?.el?.dom === shown ? shown : null;
    }, 'ACCESS_LOCAL_PICKER_UNAVAILABLE');
    ownedPicker = picker;
    const catalog = await wait(() => {
      if (!ready(modal) || !ui.visible(picker)) return null;
      const store = field.getStore?.();
      const rows = readStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER});
      if (!rows.complete || store.isLoading?.() !== false || rows.items.length === 0
        || store.getTotalCount?.() !== rows.items.length) return null;
      const choices = rows.items.map(record => ({key: record.data.Name, label: record.data.text, record}));
      if (choices.some(({key, label}) => typeof key !== 'string' || typeof label !== 'string' || !label)
        || new Set(choices.map(({key}) => key)).size !== choices.length) refuse('ACCESS_LOCAL_CATALOG_INCOMPLETE');
      return choices;
    }, 'ACCESS_LOCAL_CATALOG_INCOMPLETE');
    return {field, picker, catalog};
  };

  const tryUnknownLabel = async ({field, picker, catalog}, modal, selection, label) => {
    const normalized = label.trim().toLowerCase();
    if (catalog.some(choice => choice.label.trim().toLowerCase() === normalized)) refuse('ACCESS_LOCAL_LABEL_KNOWN');
    field.collapse();
    await wait(() => !ui.visible(picker), 'ACCESS_LOCAL_INPUT_UNVERIFIED');
    const editor = field.inputEl?.dom;
    if (!ready(modal) || unavailable(editor) || editor.readOnly || !modal.contains(editor))
      refuse('ACCESS_LOCAL_INPUT_UNVERIFIED');
    editor.focus();
    if (document.activeElement !== editor) refuse('ACCESS_LOCAL_INPUT_UNVERIFIED');
    editor.value = label;
    editor.dispatchEvent(new Event('input', {bubbles: true}));
    if (field.getRawValue() !== label) refuse('ACCESS_LOCAL_INPUT_UNVERIFIED');
    editor.blur();
    const restored = await wait(() => {
      if (!ready(modal) || document.activeElement === editor || ui.visible(picker) || editor.value !== selection.label)
        return null;
      const actual = readSelection(modal);
      return actual.key === selection.key && actual.label === selection.label ? actual : null;
    }, 'ACCESS_LOCAL_REVERT_UNVERIFIED');
    return {outcome: 'unknown_label_reverted', key: restored.key, label: restored.label};
  };

  const before_selection = !unavailable(edit());
  const target = await targetRow();
  const cell = readCell(target);
  const editor = await open(target);
  const selection = readSelection(editor.ownedForm);
  const result = {properties_available: {before_selection, after_selection: true}, selection, cell};

  if (input.action !== 'read') {
    if (input.action === 'probe' && (pkg.ReadOnly !== false || selection.disabled || selection.read_only))
      refuse('ACCESS_LOCAL_PROBE_READ_ONLY');
    const {field, picker, catalog} = await openCatalog(editor.ownedForm);
    if (input.action === 'catalog') {
      const offset = input.catalog_offset ?? 0;
      if (offset >= catalog.length) refuse('ACCESS_LOCAL_CATALOG_OFFSET');
      const encoder = new TextEncoder();
      // MCP sends each item as structured JSON and again inside a JSON string.
      const wireBytes = json => encoder.encode(json).length + encoder.encode(JSON.stringify(json)).length;
      let remaining = task.catalogWireBudget - wireBytes(JSON.stringify(result));
      const items = [];
      for (let index = offset; index < catalog.length; index++) {
        const {key, label} = catalog[index];
        const item = {key, label};
        remaining -= wireBytes(JSON.stringify(item)) + 2;
        if (remaining < 0) break;
        items.push(item);
      }
      if (!items.length) refuse('ACCESS_LOCAL_CATALOG_ENTRY_TOO_LARGE');
      const end = offset + items.length;
      result.catalog = items;
      result.catalog_page = {offset, total: catalog.length, next_offset: end < catalog.length ? end : null};
      field.collapse();
      await wait(() => !ui.visible(picker), 'ACCESS_LOCAL_CANCEL_UNCONFIRMED');
    } else if (input.unknown_label !== undefined) {
      result.probe = await tryUnknownLabel({field, picker, catalog}, editor.ownedForm, selection, input.unknown_label);
    } else {
      const candidate = catalog.find(({key}) => key === input.locale_key);
      if (!candidate) refuse('ACCESS_LOCAL_CHOICE_MISSING');
      const item = ui.native(picker)?.getNode?.(candidate.record);
      if (unavailable(item) || !picker.contains(item) || !item.matches('.x-boundlist-item')
        || ui.text(item) !== candidate.label.replace(/\s+/g, ' ').trim()) refuse('ACCESS_LOCAL_CHOICE_UNVERIFIED');
      click(item, {modal: editor.ownedForm});
      await wait(() => !ui.visible(picker), 'ACCESS_LOCAL_CHOICE_UNVERIFIED');
      const tried = readSelection(editor.ownedForm);
      if (tried.key !== candidate.key || tried.label !== candidate.label) refuse('ACCESS_LOCAL_CHOICE_UNVERIFIED');
      result.probe = {outcome: 'selected', key: tried.key, label: tried.label};
    }
  }

  await cancelEditor(editor);

  if (input.action === 'probe') {
    const afterTarget = await targetRow();
    const afterCell = readCell(afterTarget);
    const afterEditor = await open(afterTarget);
    const afterSelection = readSelection(afterEditor.ownedForm);
    await cancelEditor(afterEditor);
    if (JSON.stringify({selection, cell}) !== JSON.stringify({selection: afterSelection, cell: afterCell})) {
      entry.effect = true;
      refuse('ACCESS_LOCAL_READBACK_CHANGED');
    }
    result.after_cancel = {selection: afterSelection, cell: afterCell};
  }
  return result;
}
