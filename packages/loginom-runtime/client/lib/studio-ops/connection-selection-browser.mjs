export async function runConnectionSelection(page, task, runtime, poll, _evaluate, bind, bindUi, receipt, guid, sensitive, spec) {
  const { action, document_id, workflow_id, mode, method, view_mode, menu_target, menu_ctrl,
    toggle_inspector_inputs } = task.parameters;
  let handle, initial, output, failure, restoring = false, clean = true, searchTouched = false, filterTouched = false;
  let step = 'bind';
  const read = (command, value) => handle.evaluate((dispatch, [name, arg]) => dispatch(name, arg), [command, value]);
  const deadline = () => Math.min(Date.now() + 2600, task.deadline - (restoring ? 0 : 14000));
  const until = (command, value) => {
    if (!restoring) step = command;
    return poll(page, deadline(), () => read(command, value), { label: command });
  };
  const click = async (command, value, options = {}, method = 'click') => {
    const target = await until(command, value);
    const locator = page.locator(target);
    await locator[method]({ ...options, trial: true, timeout: 1700 });
    if (await read(command, value) !== target) throw Error('CONNECTION_SELECTION_CONTROL_CHANGED');
    await locator[method]({ ...options, timeout: 1700 });
  };
  const button = name => click('button', name);
  const press = async (command, key, value) => {
    const target = await until(command, value);
    await page.locator(target).press(key, { timeout: 1700 });
  };
  const background = async (options = {}) => {
    const point = await until('background');
    if (!options.modifiers) return page.mouse.click(point.x, point.y, options);
    await page.keyboard.down('Control');
    try { await page.mouse.click(point.x, point.y, { button: options.button }); }
    finally { await page.keyboard.up('Control'); }
  };
  const dismiss = async () => {
    if (await read('armed', 'delete')) {
      const no = await poll(page, deadline(), async () =>
        await read('deleteNo') ?? (await read('quiet') ? 'quiet' : null));
      if (no !== 'quiet') await click('deleteNo');
    }
    await poll(page, deadline(), async () => {
      if (await read('quiet')) return true;
      const target = await read('menuEscape');
      if (target) await page.locator(target).press('Escape', { timeout: 1700 });
      return null;
    }, { label: 'close transient' });
    await read('disarm');
  };
  const enterModule = async () => {
    if (await read('crumb')) await click('crumb');
    else {
      if (await read('navigator')) await click('navigator');
      await click('navigatorRow');
    }
    await until('at', 'module');
  };
  const setView = async view => {
    if (await read('viewMode', view)) return;
    await button(view === 'tiles' ? 'btnMedium' : 'btnTable');
    await until('viewMode', view);
  };
  const inspector = async open => {
    if (await until('inspectorBaseline') === (open ? 'open' : 'closed')) return;
    await button('btnShowDescription');
    await until('inspectorVisible', open);
  };
  const menu = async (value, open) => {
    await until('arm', value);
    await open();
    const commands = await until('menu', value);
    await dismiss();
    return commands;
  };
  const requestForm = async (kind, shortcut) => {
    await until('arm', kind);
    if (shortcut) await press('listFocus', kind === 'search' ? 'Control+f' : 'Control+d');
    else await button(kind === 'search' ? 'btnFindConnection' : 'btnFilterConnections');
    return until('form', kind);
  };
  const choose = (kind, field) => until('chooseColumn', { kind, field });
  const fill = async (kind, value) => {
    const selector = await until('formControl', { kind, name: 'fldInput' });
    await page.locator(selector).fill(value, { timeout: 1700 });
  };
  const toggle = () => click('formControl', { kind: 'filter', name: 'chkItem' });
  const right = { button: 'right' };
  const probe = 'Dock draft';
  const actions = {
    async inspect_empty_menus() {
      await until('clearSelection');
      const empty = await until('isEmpty');
      const selection = await until('selection');
      const { menu: commands } = await menu('background', () => background(right));
      if (!(await until('verifySelection', []))) throw Error('CONNECTION_SELECTION_CHANGED');
      await until('captureTree');
      if (!initial.tree_visible) {
        await until('armBase', 'restoreCatalog');
        await button('btnShowVendors');
      }
      await until('provider', 'SQLite'); // Expands the existing catalog branches and tracks them for cleanup.
      await click('category');
      await press('category', 'Enter');
      await until('matchesInventory');
      await click('provider', 'SQLite');
      await until('matchesInventory');
      await until('verifySelection', []);
      await inspector(true);
      await until('placeholder');
      return { ...selection, empty: empty.value, menu: commands, menu_closed_by_escape: true, tree_filter_present: false,
        category_enter_no_op: true, leaf_click_no_op: true, inspector_placeholder: spec.placeholder };
    },
    async select_and_inspect_menus() {
      if (view_mode) await setView(view_mode);
      const plan = await until('selectionPlan', mode);
      const anchor = plan.targets[0];
      let commands;
      if (mode === 'right_click') {
        const options = menu_ctrl ? { ...right, modifiers: ['Control'] } : right;
        commands = await menu('selection', () => click('row', anchor, options));
      }
      if (mode === 'single' || mode === 'shift_range') await click('row', anchor);
      if (mode === 'shift_range') await click('row', plan.targets[1], { modifiers: ['Shift'] });
      if (mode === 'ctrl_toggle') {
        for (const id of plan.targets) await click('row', id, { modifiers: ['Control'] });
      }
      if (mode === 'ctrl_all' && plan.expected.length) {
        await click('row', await until('selectionAnchor'));
        await until('listHasFocus');
        await page.keyboard.press('Control+a');
      }
      if (mode === 'clear') await until('clearSelection');
      if (mode === 'click_empty_bottom') await background();
      const selection = await until('verifySelection', plan.expected);
      const context = menu_target ?? (selection.selected_connection_ids.length ? 'selection' : 'background');
      if (!commands || context !== 'selection') {
        const options = { ...right, ...(menu_ctrl ? { modifiers: ['Control'] } : {}) };
        commands = await menu(context, () => context === 'background'
          ? background(options) : click('row', selection.selected_connection_ids[0], options));
      }
      await until('verifySelection', plan.expected);
      let inspector_inputs = null;
      let inspector_inputs_toggled = false;
      if (toggle_inspector_inputs) {
        await inspector(true);
        inspector_inputs = await until('inputsExpanded');
        if (inspector_inputs.present) {
          await click('inspectorInputs', undefined, {}, 'dblclick');
          inspector_inputs = await until('inputsMatch', !inspector_inputs.expanded);
          inspector_inputs_toggled = true;
        }
      }
      return { ...selection, ...commands, view_mode: view_mode ?? initial.view_mode, inspector_inputs, inspector_inputs_toggled };
    },
    async inspect_view_controls() {
      const alternate = initial.view_mode === 'table' ? 'tiles' : 'table';
      await setView(alternate);
      const groups = await until('compareGroups');
      const selection = await until('selection');
      await setView('table');
      const { menu: column_menu } = await menu('column', async () => {
        await page.locator(await until('labelHeader')).hover({ timeout: 1700 });
        await click('labelTrigger');
      });
      const { menu: sort_menu } = await menu('sort', () => until('openSortMenu'));
      await setView(initial.view_mode);
      const grouping = await until('grouping');
      const beforeToggle = await until('selection');
      await button('btnGroupConnections');
      const toggled = await until('groupingChanged', grouping.pressed);
      const afterToggle = await until('selection');
      return { initial_view: initial.view_mode, alternate_view: alternate, groups_preserved: groups.equal,
        selection_preserved: selection.selected_connection_ids.length === initial.selected_connection_ids.length
          && selection.selected_connection_ids.every(id => initial.selected_connection_ids.includes(id)),
        grouping_pressed: toggled.pressed, grouping_field: toggled.field,
        grouping_selection_preserved: beforeToggle.selected_connection_ids.length === afterToggle.selected_connection_ids.length
          && beforeToggle.selected_connection_ids.every(id => afterToggle.selected_connection_ids.includes(id)),
        column_menu, sort_menu };
    },
    async inspect_search_filter_dialogs() {
      const filter = await requestForm('filter', true);
      await dismiss();
      const search = await requestForm('search', true);
      await until('rememberSearch');
      searchTouched = true;
      await choose('search', 'label');
      await fill('search', probe);
      const before = await until('selectionWhileForm');
      await press('formControl', 'ArrowDown', { kind: 'search', name: 'fldInput' });
      await press('formControl', 'ArrowUp', { kind: 'search', name: 'fldInput' });
      const after = await until('selectionWhileForm');
      await requestForm('filter', false);
      await choose('filter', 'path');
      filterTouched = true;
      if (!(await until('form', 'filter')).checked) await toggle();
      await fill('filter', probe);
      await toggle();
      const unchecked = await until('form', 'filter');
      const retained = await until('formValueMatches', { kind: 'filter', value: probe });
      await choose('filter', 'label');
      const label = await until('form', 'filter');
      const reopenedSearch = await requestForm('search', false);
      const searchDraft = await until('formValueMatches', { kind: 'search', value: probe });
      await until('restoreSearch');
      searchTouched = false;
      await dismiss();
      const reopenedFilter = await requestForm('filter', true);
      const reset = await until('filterRestored');
      await until('restoreFilterDraft');
      filterTouched = false;
      await dismiss();
      await until('matchesInventory');
      await until('verifySelection', initial.selected_connection_ids);
      return { search_scope: search.scope, search_scopes: search.scopes, filter_scope: filter.scope, filter_scopes: filter.scopes,
        search_input_focused: search.focused, search_draft_retained: searchDraft.equal,
        search_scope_reset: reopenedSearch.scope === search.scope, filter_unchecked_input_disabled: unchecked.disabled,
        filter_label_input_disabled: label.disabled, filter_unchecked_draft_retained: retained.equal, filter_draft_reset: reset.equal,
        filter_scope_reset: reopenedFilter.scope === filter.scope,
        search_arrows_preserved_selection: before.ids.join() === after.ids.join(), list_preserved: true, applied: false };
    },
    async preview_delete_prompt() {
      if (view_mode) await setView(view_mode);
      const ids = await until('targetIds');
      if (method === 'delete_key') {
        const selected = (await until('selection')).selected_connection_ids;
        if (selected.length !== ids.length || selected.some(id => !ids.includes(id))) {
          await click('row', ids[0]);
          for (const id of ids.slice(1)) await click('row', id, { modifiers: ['Control'] });
        }
        await until('verifySelection', ids);
      }
      const before = await until('selection');
      const focus = method === 'delete_key' ? await until('listFocus') : null;
      if (method === 'row_cross') await page.locator(await until('row', ids[0])).hover({ timeout: 1700 });
      await until('armDelete', ids);
      if (method === 'row_cross') await click('deleteCross', ids[0]);
      else await page.locator(focus).press('Delete', { timeout: 1700 });
      const targets = await until('deletePrompt');
      await click('deleteNo');
      await until('quiet');
      await read('disarm');
      await until('matchesInventory');
      await until('verifySelection', before.selected_connection_ids);
      return { method, targets, selected_connection_ids: before.selected_connection_ids,
        confirmed: false, deleted: false, inventory_preserved: true };
    },
  };
  try {
    handle = await page.evaluateHandle(
      `(${bind})(${JSON.stringify(task)},${runtime},${bindUi},${guid},${sensitive},${JSON.stringify(spec)})`,
    );
    await until('quiet');
    await enterModule();
    await click('tile', 'Подключения', {}, 'dblclick');
    initial = await until('capture');
    output = await actions[action]();
  } catch (error) {
    failure = /^CONNECTION_[A-Z_]+$/.test(error.message) ? error.message : 'CONNECTION_SELECTION_UNCONFIRMED';
  } finally {
    restoring = true;
    const attempt = async work => {
      try { await work(); } catch { clean = false; }
    };
    if (handle) {
      if (filterTouched) await attempt(async () => {
        if (!await read('form', 'filter')) {
          await dismiss();
          await requestForm('filter', false);
        }
        await until('restoreFilterDraft');
        await dismiss();
      });
      if (searchTouched) await attempt(async () => {
        if (!await read('form', 'search')) {
          await dismiss();
          await requestForm('search', false);
        }
        await until('restoreSearch');
      });
      await attempt(dismiss);
      if (initial) {
        await attempt(() => until('restoreInspectorInputs'));
        await attempt(() => setView(initial.view_mode));
        await attempt(async () => {
          if ((await until('grouping')).pressed !== initial.grouping_pressed) await button('btnGroupConnections');
          await until('restoreGrouping');
        });
        await attempt(() => until('restoreGroups'));
        await attempt(() => until('restoreSelection'));
        await attempt(() => inspector(initial.inspector === 'open'));
        await attempt(() => until('restoreTreeSelection'));
        await attempt(() => until('restoreCatalogBranches'));
        await attempt(async () => {
          if (await until('restoreCatalogState') === 'open') {
            await button('btnShowVendors');
            await until('restoreCatalogState', 'closed');
          }
        });
        await attempt(() => until('matchesInventory'));
      }
      await attempt(async () => {
        if (await read('at', 'list')) await enterModule();
        if (await read('at', 'module')) {
          await click('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', {}, 'dblclick');
        }
        await until('at', 'scenario');
        await until('quiet');
      });
      await handle.dispose().catch(() => {});
    }
  }
  return receipt(task, {
    actionKey: task.key,
    status: !clean ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    output: !failure && clean ? { document_id, workflow_id, action, ...output } : {},
    effectPossible: !clean,
    cleanupComplete: clean,
    code: failure ?? (clean ? null : 'CONNECTION_SELECTION_CLEANUP_UNCONFIRMED'),
    message: 'Connection selection operation could not be verified (step=' + step + ')',
  });
}

export function bindConnectionSelection(task, runtime, bindUi, guid, sensitive, spec) {
  const ui = runtime(task);
  const { card, prefix, pkg } = ui.requireSession({ writable: task.writable });
  const nav = bindUi(task, runtime, guid, sensitive, spec.fields, () => false);
  const base = prefix + ';ConnectionsViewWizard';
  const labelHeader = base + ';cntTile;ListView;headercontainer;title';
  const ext = globalThis.bg.ext;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const gridFormName = /^GridMenuItemController(?:-\d+)?$/;
  const isGridForm = el => tid(el).startsWith(base + ';')
    && gridFormName.test(tid(el).slice(base.length + 1));
  const end = (root, name) => root && ui.one(ui.all('[data-tid]', root).filter(el => tid(el).endsWith(';' + name)));
  const disabled = el => !ui.visible(el) || el.disabled || ui.native(el)?.disabled === true
    || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const selector = el => {
    if (disabled(el)) return null;
    if (el.id) return '#' + CSS.escape(el.id) + ':visible';
    const name = tid(el);
    return name && ui.one(ui.exact(name)) === el ? '[data-tid=' + JSON.stringify(name) + ']:visible' : null;
  };
  const component = cmp => cmp?.el?.dom;
  const orderedSame = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
  const sameSet = (a, b) => a.length === b.length && a.every(value => b.includes(value));
  const normalize = s => String(s ?? '').replace(/\s+/gu, ' ').trim();
  const idOf = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const treeTitle = record => record.data?.DisplayName ?? record.data?.Title ?? record.data?.text ?? record.data?.Name;
  const idle = scope => Object.getOwnPropertySymbols(scope ?? {})
    .filter(symbol => symbol.description === 'LockQueue' || symbol.description === 'LockDeferred')
    .every(symbol => scope[symbol]?.IsEmpty !== false && !scope[symbol]?.FLast);
  const treeNodes = tree => {
    const rows = [];
    tree?.getStore?.()?.getRoot?.()?.cascadeBy(record => { if (record.parentNode) rows.push(record); });
    return rows;
  };
  const renderedRow = (grid, record, reveal = false) => {
    if (!record) return null;
    const render = grid.getView?.() ?? grid;
    let node = render.getNode?.(record);
    if (!ui.visible(node) && reveal) {
      grid.ensureVisible?.(record, { select: false, focus: false, animate: false });
      node = render.getNode?.(record);
    }
    return ui.visible(node) && component(grid)?.contains(node) && render.getRecord?.(node) === record ? node : null;
  };
  const label = row => {
    const path = row.path.trim();
    const title = row.title;
    if (sensitive(title) || title.length > 5000 || /\p{Cc}/u.test(title)
      || (path && (row.generated || title.toLowerCase().includes(path.toLowerCase())))) return { label_redacted: true };
    return { label: title };
  };

  let armed, menuOwner, modalBefore, deleteTargets, saved, savedGroups, savedGrouping, catalogSelection, searchBaseline;
  let filterDraftBefore, inspectorInput;
  const menuNames = new Map(Object.entries({
    'По возрастанию': 'sort_ascending', 'По убыванию': 'sort_descending',
    'Сортировать по возрастанию': 'sort_ascending', 'Сортировать по убыванию': 'sort_descending',
    'Сброс сортировки': 'reset_sort', 'Сбросить сортировку': 'reset_sort',
    'Группировать по этому полю': 'group_by_field',
    'Группировать по полю': 'group_by_field', 'Показать по группам': 'show_in_groups',
    'Показывать по группам': 'show_in_groups', 'Отображать по группам': 'show_in_groups', 'Фильтр': 'filter', 'Поиск': 'search',
    'Фильтровать': 'filter', 'Найти': 'search', 'Столбцы': 'columns',
  }));
  const backgroundCommands = ['btnShowVendors', 'btnGroupConnections', 'btnSortConnections', 'btnMedium', 'btnTable',
    'btnShowDescription', 'btnDeactivateAll', 'mniAutogenerateSelectedTitles'];
  const groupCommands = [...Object.values(spec.buttons), 'btnRenameConnection', 'btnToggleGenerateTitleMode',
    'btnDeactivateAll', 'mniAutogenerateSelectedTitles'];
  const menuIds = new Set([...backgroundCommands, ...groupCommands, 'btnFilterConnections', 'btnFindConnection']);
  const sortCommands = new Map(Object.entries({
    ascItem: 'sort_ascending', descItem: 'sort_descending', clearItem: 'reset_sort', 'mn.i': 'reset_sort',
    columnItem: 'columns', groupMenuItem: 'group_by_field', groupToggleMenuItem: 'show_in_groups',
  }));
  const menuMetadata = (key, value) => {
    if (!value) return {};
    if (value.length > 200 || sensitive(value) || /\p{Cc}/u.test(value)) return { [key + '_redacted']: true };
    return { [key]: value };
  };
  const menuCommands = (el, allowUnknown) => {
    const nativeItems = ui.native(el)?.items?.items;
    const elements = Array.isArray(nativeItems) ? nativeItems.map(component).filter(ui.visible)
      : ui.all('.x-menu-item,[role="menuitem"],[role="menuitemcheckbox"]', el);
    return elements.filter(item => {
      const id = tid(item).split(';').at(-1);
      return !item.matches('.x-menu-item-separator,[role="separator"]') && id !== 'columnItemSeparator'
        && !/^mn\.sep(?:-\d+)?$/.test(id) && !isGridForm(item);
    }).map(item => {
      const dataTid = tid(item);
      const id = dataTid.split(';').at(-1);
      const caption = ui.text(item.querySelector('.x-menu-item-text') ?? item);
      const checked = ui.native(item)?.checked;
      const command = menuIds.has(id) ? id : sortCommands.get(id) ?? menuNames.get(caption);
      const state = { enabled: !disabled(item), ...(typeof checked === 'boolean' ? { checked } : {}) };
      if (command) return { command, ...state };
      if (!allowUnknown) return null;
      return { command: 'unknown', ...state, ...menuMetadata('data_tid', dataTid), ...menuMetadata('caption', caption) };
    });
  };

  return async (command, value) => {
    const inList = await nav('at', 'list');
    if (!inList) {
      if (['armed', 'deleteNo', 'menuEscape', 'form'].includes(command)) return null;
      if (command === 'disarm') { armed = null; return true; }
      return nav(command, value);
    }
    const view = card.Controller.FController, root = component(view?.FView), list = view?.ListView, store = view?.Store;
    if (view?.constructor?.name !== 'ConnectionsViewWizard' || !ui.visible(root) || !list || !store) return null;
    const render = list.getView?.() ?? list, listRoot = component(render);
    const toolbar = name => ui.inside(root, base
      + (['btnMedium', 'btnTable', 'btnShowDescription'].includes(name) ? ';' : ';tbrActions;') + name);
    const selected = () => ext.GetSelectedGridRecords(list) ?? [];
    const tree = () => view.Items?.pnlConnectionsTree ?? view.FCustomItems?.pnlConnectionsTree
      ?? ui.native(ui.inside(root, base + ';pnlConnectionsTree'));
    const groups = () => {
      const grouper = store.getGrouper?.();
      if (!grouper || list.isGrouping === false) return [];
      const feature = list.groupingFeature ?? render.findFeature?.('grouping');
      const collection = store.getGroups?.()?.items;
      if (!Array.isArray(collection) || !collection.length && store.getCount?.()) return null;
      return collection.map(group => {
        const key = String(group.getGroupKey?.() ?? group.getKey?.() ?? '');
        const expanded = feature?.isExpanded?.(key);
        ui.need(typeof expanded === 'boolean', 'Group state was unavailable');
        const header = feature?.getHeaderNode?.(key);
        const title = ui.text(header?.querySelector?.('.x-grid-group-title') ?? header);
        return { key, expanded, title, feature };
      });
    };
    const inventory = async () => {
      const source = ext.GetStoreSource(store);
      const candidate = source?.getRange?.(), filtered = store.getRange?.();
      const complete = ui.readCompleteStoreRows(store);
      if (!Array.isArray(candidate) || !Array.isArray(filtered) || candidate.length > 200
        || candidate.length !== source.getCount?.() || source.getTotalCount?.() > candidate.length
        || source.getSource?.() || source.isLoading?.() || source.isBufferedStore || filtered.length !== store.getCount?.()
        || !complete.complete && !['store_not_loaded', 'store_filtered'].includes(complete.reason)
        || store.isLoading?.() || store.isBufferedStore || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
      const records = [...candidate];
      const rows = await Promise.all(records.map(async record => {
        const data = record.data, id = await idOf(data?.Data);
        ui.need(id && typeof data.Title === 'string' && typeof data.ConnectionPath === 'string'
          && [0, 1, 2, 3].includes(data.ConnectionStatus), 'Connection snapshot is unavailable');
        return { id, record, title: data.Title, path: data.ConnectionPath, generated: data.GeneratedTitle,
          status: data.ConnectionStatus };
      }));
      if (!await nav('at', 'list') || card.Controller.FController !== view
        || ext.GetStoreSource(store) !== source || !orderedSame(records, source.getRange?.() ?? [])
        || !orderedSame(filtered, store.getRange?.() ?? []) || new Set(rows.map(row => row.id)).size !== rows.length
        || filtered.some(record => !records.includes(record))) return null;
      const byRecord = new Map(rows.map(row => [row.record, row]));
      const picks = selected();
      if (!Array.isArray(picks) || picks.some(record => !byRecord.has(record))) return null;
      return { rows, filtered: filtered.map(record => byRecord.get(record).id), selection: picks.map(record => byRecord.get(record).id) };
    };
    const findTargets = state => task.targets.map(target => {
      const matches = state.rows.filter(row => (task.byId ? row.id : row.title) === target);
      if (matches.length > 1) throw Error('CONNECTION_SELECTION_LABEL_AMBIGUOUS');
      if (matches.length !== 1) throw Error('CONNECTION_SELECTION_TARGET_NOT_FOUND');
      return matches[0].id;
    });
    const selection = ids => {
      const controls = Object.entries(spec.buttons).map(([name, id]) => [name, toolbar(id)]);
      if (controls.some(([, el]) => !ui.native(el))) return null;
      return { selected_connection_ids: ids,
        buttons: Object.fromEntries(controls.map(([name, el]) => [name, !disabled(el)])),
        activate_pressed: ui.native(toolbar('btnConnect'))?.pressed === true };
    };

    const formAnchors = ui.all('[data-tid]').filter(el => tid(el).startsWith(base + ';')
      && gridFormName.test(tid(el).slice(base.length + 1).split(';', 1)[0]));
    const box = globalThis.Ext?.Msg, boxRoot = component(box);
    const title = box?.cfg?.title ?? box?.title;
    const overlay = ui.classifyOverlays({ ownedWizard: root, expectedModal: armed === 'delete' ? boxRoot : null });
    const quiet = !formAnchors.length && !overlay.dialogs.length && !overlay.menus.length && !overlay.blockingMasks.length;
    const ownedDelete = armed === 'delete' && pkg.ReadOnly === false && box?.cfg !== modalBefore
      && title === 'Удаление подключения' && ui.native(boxRoot) === box
      && overlay.dialogs.length === 1 && overlay.dialogs[0] === boxRoot
      && !overlay.menus.length && !overlay.blockingMasks.length;
    if (command === 'armed') return armed === value;
    if (command === 'quiet') return quiet && idle(view.FView);
    if (command === 'deleteNo') {
      const no = ownedDelete && (end(boxRoot, 'no') ?? end(boxRoot, 'btnNo'));
      return no && ui.text(no) === 'Нет' ? selector(no) : null;
    }
    if (command === 'deletePrompt') {
      if (!ownedDelete) return null;
      const message = end(boxRoot, 'cnt;cnt;cmp')?.textContent ?? box.cfg?.message ?? box.cfg?.msg;
      const titles = deleteTargets.map(row => normalize(row.title)).join(', ');
      return normalize(message) === 'Действительно удалить подключение ' + titles + '?'
        ? deleteTargets.map(row => ({ connection_id: row.id, ...label(row) })) : null;
    }

    const onlyMenu = !overlay.dialogs.length && !overlay.blockingMasks.length && overlay.menus.length === 1
      ? overlay.menus[0] : null;
    const labelColumn = () => (list.getColumns?.() ?? list.headerCt?.getGridColumns?.() ?? [])
      .find(column => (column.getDataIndex?.() ?? column.dataIndex) === 'Title');
    const expectedMenu = armed === 'column'
      ? ui.one(ui.exact(labelHeader + ';mn')) ?? component(labelColumn()?.getOwnerHeaderCt?.()?.getMenu?.())
      : armed === 'sort' ? ui.one(ui.exact(base + ';tbrActions;btnSortConnections;mn'))
        ?? component(ui.native(toolbar('btnSortConnections'))?.getMenu?.()) : null;
    if (!ui.visible(menuOwner)) menuOwner = null;
    if (onlyMenu && (expectedMenu === onlyMenu || (['selection', 'background'].includes(armed)
      && /^mn(?:-\d+)?$/.test(tid(onlyMenu))))) menuOwner = onlyMenu;
    const formItemId = el => {
      const cmp = ui.native(el);
      return cmp?.getItemId?.() ?? cmp?.itemId;
    };
    // The toolbar can replace one standalone form with the other while a swap is armed.
    const activeForm = ['search', 'filter'].includes(armed) && !overlay.dialogs.length
      && !overlay.blockingMasks.length && !overlay.menus.length && tid(document.body) === 'MF'
      ? ui.one(formAnchors.filter(el => isGridForm(el) && el.parentElement === document.body
        && el.matches('div.x-panel.bg-buttonmenu-form.x-layer')
        && ['bg-search-menu', 'bg-filter-menu'].includes(formItemId(el))))
      : null;
    const formOwned = activeForm && formAnchors.every(el => activeForm.contains(el));
    if (command === 'menuEscape') {
      if (formOwned) {
        const focus = document.activeElement;
        return activeForm.contains(focus) ? selector(focus) : null;
      }
      if (menuOwner && menuOwner === onlyMenu) return selector(menuOwner);
      return null;
    }
    if (command === 'menu') {
      if (!menuOwner || onlyMenu !== menuOwner || armed !== value
        || formAnchors.some(el => value !== 'column' || !menuOwner.contains(el))) return null;
      const commands = menuCommands(menuOwner, value === 'column');
      if (!commands.length || !commands.every(Boolean)) return null;
      if (value === 'background') {
        const observed = new Set(commands.map(item => item.command));
        const matches = expected => commands.length === expected.length && expected.every(name => observed.has(name));
        if (matches(backgroundCommands)) return { menu: commands, menu_kind: 'background' };
        if (selected().length > 1 && matches(groupCommands)) return { menu: commands, menu_kind: 'group' };
        return null;
      }
      if (value === 'selection') {
        const single = selected().length === 1;
        return commands.length === (single ? 9 : 10) ? { menu: commands, menu_kind: single ? 'single' : 'group' } : null;
      }
      if (value === 'sort' && (commands.length !== 1 || commands[0].command !== 'reset_sort')) return null;
      return { menu: commands };
    }
    if (command === 'arm' && (quiet || formOwned && ['search', 'filter'].includes(value))) {
      armed = value;
      return true;
    }
    if (command === 'disarm' && quiet) {
      armed = menuOwner = null;
      return true;
    }
    if (formOwned) {
      const kind = armed;
      if (command === 'button' && value === (kind === 'search' ? 'btnFindConnection' : 'btnFilterConnections')) {
        return selector(toolbar(value));
      }
      if (formItemId(activeForm) !== 'bg-' + kind + '-menu') return null;
      const caption = kind === 'search' ? 'Найти' : 'Фильтровать';
      const control = name => ui.inside(activeForm, tid(activeForm) + ';' + name);
      const comboRoot = control('cbxColumns'), fieldRoot = control('fldInput'), apply = control('btnApply');
      const checkRoot = control('chkItem'), checkbox = control('chkItem;InputEl');
      const comboInput = comboRoot && ui.one(ui.all('input[role="combobox"]', comboRoot));
      const input = fieldRoot && ui.one(ui.all('input[role="textbox"]', fieldRoot));
      if (!comboInput || !input || !apply || normalize(ui.native(apply)?.getText?.() ?? ui.text(apply)) !== caption) return null;
      if (kind === 'filter' && (!checkbox?.matches('input[role="checkbox"]') || !checkRoot?.contains(checkbox))) return null;
      if (kind === 'search' && checkbox) return null;
      const combo = ui.native(comboRoot), field = ui.native(fieldRoot), check = ui.native(checkRoot);
      const raw = field?.getRawValue?.(), checked = check?.getValue?.();
      if (kind === 'filter' && typeof checked !== 'boolean') return null;
      const scopeFor = caption => Object.keys(spec.captions).find(name => spec.captions[name] === caption);
      const scope = scopeFor(combo?.getRawValue?.() || combo?.getValue?.()?.DisplayText);
      const choices = combo?.getStore?.()?.getRange?.();
      const captionFor = record => record.get?.(combo.displayField) ?? record.data?.[combo.displayField] ?? record.data?.DisplayText;
      const chooseScope = name => {
        if (scope === name) return true;
        const record = ui.one((choices ?? []).filter(option => scopeFor(captionFor(option)) === name));
        if (record) {
          combo.select(record);
          const next = record.get?.(combo.valueField) ?? record.data?.[combo.valueField];
          if (next !== undefined && combo.getValue?.() !== next) combo.setValue?.(next);
        }
        return null;
      };
      if (command === 'selectionWhileForm') {
        const state = await inventory();
        return state && { ids: state.selection };
      }
      if (!scope || !Array.isArray(choices) || typeof raw !== 'string') return null;
      if (command === 'form' && value === kind) {
        const scopes = choices.map(option => scopeFor(captionFor(option)));
        if (scopes.some(name => !name)) return null;
        return { scope, scopes, checked, disabled: disabled(input) || field.disabled === true,
          focused: document.activeElement === input };
      }
      if (command === 'chooseColumn' && value.kind === kind) {
        if (kind === 'filter' && value.field === 'path' && scope === 'path') filterDraftBefore ??= { raw, checked };
        return chooseScope(value.field);
      }
      if (command === 'formControl' && value.kind === kind) {
        return selector(value.name === 'fldInput' ? input : checkbox);
      }
      if (command === 'formValueMatches' && value.kind === kind) return { equal: raw === value.value };
      if (kind === 'search' && command === 'rememberSearch') {
        searchBaseline = { scope, raw };
        return true;
      }
      if (kind === 'search' && command === 'restoreSearch') {
        if (!chooseScope(searchBaseline.scope)) return null;
        if (raw !== searchBaseline.raw) field.setRawValue(searchBaseline.raw);
        return field.getRawValue() === searchBaseline.raw;
      }
      if (kind === 'filter' && ['filterRestored', 'restoreFilterDraft'].includes(command)) {
        if (!chooseScope('path')) return null;
        const equal = raw === filterDraftBefore?.raw && checked === filterDraftBefore?.checked;
        if (command === 'filterRestored') return { equal };
        if (equal) return true;
        if (checked !== filterDraftBefore.checked) check.setValue(filterDraftBefore.checked);
        if (field.getRawValue() !== filterDraftBefore.raw) field.setRawValue(filterDraftBefore.raw);
        return null;
      }
    }

    if (!quiet || !idle(view.FView) || !idle(list)) return null;
    if (command === 'armBase') return nav('arm', value);
    if (command === 'button') return selector(toolbar(value));
    if (command === 'labelHeader') return selector(ui.inside(root, labelHeader) ?? component(labelColumn()));
    if (command === 'labelTrigger') {
      const column = labelColumn();
      return selector(ui.inside(root, labelHeader + ';HeaderTrg')
        ?? column?.triggerEl?.dom ?? component(column)?.querySelector('.x-column-header-trigger'));
    }
    const grouper = () => store.getGrouper?.();
    const grouping = () => {
      const property = grouper()?.getProperty?.();
      return { pressed: ui.native(toolbar('btnGroupConnections'))?.pressed === true,
        field: !property || list.isGrouping === false ? 'none'
          : Object.keys(spec.fields).find(key => key !== 'path' && spec.fields[key] === property) ?? 'other' };
    };
    if (command === 'grouping' || command === 'groupingChanged') {
      const state = grouping();
      return command === 'grouping' || state.pressed !== value ? state : null;
    }
    if (command === 'restoreGrouping') {
      if (grouping().pressed !== savedGrouping.pressed) return null;
      if (list.isGrouping === savedGrouping.enabled
        && grouper()?.getProperty?.() === savedGrouping.grouper?.getProperty?.()) return true;
      list.isGrouping = savedGrouping.enabled;
      if (savedGrouping.grouper) store.group(savedGrouping.grouper);
      else store.clearGrouping();
      return null;
    }
    if (command === 'background') {
      const viewport = listRoot?.getBoundingClientRect();
      if (!viewport) return null;
      const x = Math.floor(viewport.left + viewport.width / 2);
      for (const offset of [8, 24, 48]) {
        const y = Math.floor(viewport.bottom - offset);
        const hit = document.elementFromPoint(x, y);
        if (listRoot.contains(hit)) {
          if (!hit.closest('.x-grid-item,.x-grid-row,.x-dataview-item,.x-grid-group-hd,[data-recordid]')) return { x, y };
        }
      }
      return null;
    }
    if (command === 'captureTree') {
      const model = tree()?.getSelectionModel?.();
      catalogSelection = model && { ids: model.getSelection().slice(), model };
      return true;
    }
    if (command === 'restoreTreeSelection') {
      if (!catalogSelection) return true;
      const { ids, model } = catalogSelection;
      if (model !== tree()?.getSelectionModel?.()) return null;
      if (orderedSame(ids, model.getSelection())) return true;
      model.deselectAll();
      if (ids.length) model.select(ids);
      return null;
    }
    if (command === 'category') {
      const catalog = tree();
      if (!catalog || ui.all('input:not([type="hidden"])', component(catalog)).length) return null;
      const row = ui.one(treeNodes(catalog).filter(record => !record.isLeaf?.() && treeTitle(record) === 'Базы данных'));
      return selector(renderedRow(catalog, row));
    }
    if (command === 'inspectorVisible') return await nav('inspectorBaseline') === (value ? 'open' : 'closed');
    if (command === 'placeholder') {
      return ui.text(ui.inside(root, base + ';PropertyInspector;lblStubView')) === spec.placeholder;
    }
    if (command.startsWith('inputs') || ['inspectorInputs', 'restoreInspectorInputs'].includes(command)) {
      if (command === 'restoreInspectorInputs' && !inspectorInput) return true;
      const property = view.FPropertyInspector;
      if (!idle(property) || !idle(property?.View)) return null;
      const tree = property?.Items?.trpInspector ?? ui.native(ui.inside(root, base + ';PropertyInspector;trpInspector'));
      const store = tree?.getStore?.(), treeRoot = store?.getRoot?.();
      if (!ui.visible(component(tree))) return null;
      if (!treeRoot?.cascadeBy || treeRoot.isLoading?.() || store.isLoading?.() || store.updating) return null;
      const rows = treeNodes(tree);
      if (command === 'inputsExpanded') {
        const picks = selected();
        const model = picks[0]?.data?.Data;
        const inspectorModel = property?.FModelNode;
        if (!idle(view.FView) || property?.View?.getLayout?.()?.getActiveItem?.() !== tree
          || picks.length !== 1 || !model || !inspectorModel
          || (inspectorModel !== model && globalThis.bg.ObjectEqualsCached?.(inspectorModel, model) !== true)
          || !rows.length || rows.some(record => record.isLoading?.())) return null;
      }
      const branch = ui.one(rows.filter(record => record.isLeaf?.() === false
        && ['Входные порты', 'Входы'].includes(normalize(treeTitle(record)))));
      const expanded = branch?.isExpanded?.() ?? branch?.get?.('expanded');
      if (command === 'restoreInspectorInputs') {
        const { record, initial } = inspectorInput;
        if (branch !== record) return null;
        if (expanded === initial) return true;
        if (!record.isLoading?.()) record[initial ? 'expand' : 'collapse']?.(false);
        return null;
      }
      if (command === 'inputsExpanded' && !branch) return { present: false };
      if (typeof expanded !== 'boolean') return null;
      if (command === 'inputsExpanded') {
        inspectorInput = { record: branch, initial: expanded };
        return { present: true, expanded };
      }
      if (command === 'inputsMatch') {
        return branch === inspectorInput?.record && expanded === value ? { present: true, expanded } : null;
      }
      return branch === inspectorInput?.record ? selector(renderedRow(tree, branch)) : null;
    }
    if (command === 'compareGroups' || command === 'restoreGroups') {
      const current = groups();
      if (!current) return null;
      const equal = orderedSame(current.map(({ key, expanded, title }) => JSON.stringify([key, expanded, title])), savedGroups);
      if (command === 'compareGroups') return { equal };
      if (equal) return true;
      if (!sameSet(current.map(group => group.key), savedGroups.map(entry => JSON.parse(entry)[0]))) return null;
      for (const entry of savedGroups) {
        const [key, expanded] = JSON.parse(entry);
        const actual = current.find(group => group.key === key);
        if (actual.expanded !== expanded) actual.feature[expanded ? 'expand' : 'collapse'](key);
      }
      return null;
    }

    if (command === 'listHasFocus') {
      const focused = document.activeElement;
      return listRoot?.contains(focused) && !focused.isContentEditable && !focused.matches('input,textarea');
    }
    const inventoryCommands = ['capture', 'isEmpty', 'matchesInventory', 'selection', 'verifySelection', 'restoreSelection',
      'clearSelection', 'selectionPlan', 'selectionAnchor', 'targetIds', 'listFocus', 'row', 'armDelete', 'deleteCross'];
    if (!inventoryCommands.includes(command)) return nav(command, value);
    const state = await inventory();
    if (!state) return null;
    if (command === 'capture') {
      const report = await nav('inventory'), inspector = await nav('inspectorBaseline'), groupState = groups();
      if (!report || !inspector || !groupState) return null;
      saved = state;
      savedGrouping = { pressed: grouping().pressed, enabled: list.isGrouping, grouper: grouper() };
      savedGroups = groupState.map(({ key, expanded, title }) => JSON.stringify([key, expanded, title]));
      return { view_mode: report.view_mode, tree_visible: report.tree_visible, inspector,
        grouping_pressed: savedGrouping.pressed, selected_connection_ids: state.selection };
    }
    if (command === 'matchesInventory') {
      const fingerprint = ({ rows }) => rows.map(({ record, ...data }) => JSON.stringify(data)).sort();
      return orderedSame(fingerprint(state), fingerprint(saved)) && sameSet(state.filtered, saved.filtered);
    }
    if (command === 'isEmpty') return { value: !state.rows.length };
    if (command === 'selection') return selection(state.selection);
    if (command === 'verifySelection') return sameSet(state.selection, value) ? selection(state.selection) : null;
    if (command === 'clearSelection' || command === 'restoreSelection') {
      const targets = command === 'clearSelection' ? [] : saved.selection;
      if (orderedSame(targets, state.selection)) return true;
      const model = list.getSelectionModel?.();
      const records = targets.map(id => state.rows.find(row => row.id === id)?.record);
      if (!model || records.some(record => !record)) return null;
      model.deselectAll();
      if (records.length) model.select(records);
      return null;
    }
    if (command === 'targetIds') return findTargets(state);
    if (command === 'selectionPlan') {
      const targets = findTargets(state);
      const [first, last] = targets.map(id => state.filtered.indexOf(id));
      const expected = {
        single: targets,
        right_click: state.selection.includes(targets[0]) ? state.selection
          : task.parameters.menu_ctrl ? [...state.selection, ...targets] : targets,
        ctrl_toggle: [...state.selection.filter(id => !targets.includes(id)), ...targets.filter(id => !state.selection.includes(id))],
        shift_range: state.filtered.slice(Math.min(first, last), Math.max(first, last) + 1),
        ctrl_all: state.filtered,
        clear: [],
        click_empty_bottom: state.selection,
      }[value];
      return { targets, expected };
    }
    if (command === 'selectionAnchor') {
      return state.filtered.find(id => renderedRow(list, state.rows.find(row => row.id === id)?.record));
    }
    if (command === 'listFocus') {
      const focused = document.activeElement;
      if (listRoot?.contains(focused) && selector(focused)) return selector(focused);
      const focusEl = render.getFocusEl?.()?.dom;
      if (listRoot?.contains(focusEl) && selector(focusEl)) return selector(focusEl);
      const focus = state.rows.find(row => row.id === (state.selection[0] ?? state.filtered[0]));
      return selector(renderedRow(list, focus?.record) ?? listRoot);
    }
    if (command === 'row' || command === 'deleteCross') {
      const record = state.rows.find(row => row.id === value)?.record;
      const item = renderedRow(list, record, true);
      const rowSelector = selector(item);
      const rowClass = 'tr.x-grid-row.bg-listview-connection';
      const row = item?.matches(rowClass) ? item : item && ui.one(ui.all(rowClass, item));
      const target = row === item ? rowSelector : row && rowSelector + ' ' + rowClass + ':visible';
      if (command === 'row') return target;
      if (armed !== 'delete' || deleteTargets?.[0]?.record !== record || !target || pkg.ReadOnly !== false) return null;
      const icon = 'img.x-action-col-icon[data-qtip="Удалить"]';
      const cross = ui.one(ui.all(icon, row).filter(el =>
        /^delete_\d+$/.test(tid(el.closest('[data-tid]')).split(';').at(-1))));
      return cross && !disabled(cross) ? target + ' ' + icon + ':visible' : null;
    }
    if (command === 'armDelete' && pkg.ReadOnly === false) {
      const targets = task.parameters.method === 'delete_key' ? state.selection : value;
      if (!sameSet(targets, value) || !sameSet(targets, findTargets(state))) return null;
      deleteTargets = targets.map(id => state.rows.find(row => row.id === id));
      if (deleteTargets.some(row => row.record.data.Deletable !== true)) return null;
      modalBefore = box?.cfg;
      armed = 'delete';
      return true;
    }
    return null;
  };
}
