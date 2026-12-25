export function adminData({stage, ui, state, request, section, form, suffix, disabled, click, clickable, idle, overlay, account}) {
  const {need, all, one, native, text, visible, readCompleteStoreRows} = ui;
  const {command} = request;
  const expectedDialogs = {
    UserForm: 'UserForm',
    SharedDirectoryForm: 'SharedDirectoryForm',
    RoleMapingForm: 'RoleMapingForm',
    ClaimsToVariablesForm: 'StringListEditorForm',
    AllowURLsForm: 'AllowURLsForm',
    StringListEditorForm: 'StringListEditorForm',
  };
  const findDialog = () => {
    const expected = state.dialogExpected;
    return one(overlay(null).dialogs.filter(el => {
      if (expected === 'message') return el.matches('.x-message-box') &&
        Boolean(suffix(el, 'msgbox;cnt;cnt;txtarea'));
      const tid = el.getAttribute('data-tid')?.split(';').at(-1);
      return tid === expected && native(el)?.$className === 'bg.admin.view.' + expectedDialogs[expected];
    }), 'administration dialog');
  };
  if (stage === 'owned_dialog') return findDialog();
  if (state.dialogExpected) state.dialog ??= findDialog();
  need(({users: /^user/, shared_directories: /^shared_dir/, dispatcher: /^(session|send_message)/,
    server_settings: /^server_settings/})[section]?.test(command), 'Open the requested administration section first');

  const read = (record, field) => record?.get ? record.get(field) : record?.data?.[field];
  const keyOf = record => String(record?.getId?.() ?? read(record, 'id') ?? '');
  const scalar = value => {
    if (typeof value === 'string') return /[\u0000-\u001f\u007f]/.test(value) ? null : value;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    return typeof value === 'boolean' || Number.isFinite(value) ? value : null;
  };
  const pick = (record, fields) => Object.fromEntries(fields.map(field => [field, scalar(read(record, field))]));
  const cmp = (root, tid) => native(suffix(root, tid));
  const choose = (rows, predicate) => {
    const record = one(rows.filter(predicate), 'administration record');
    need(record, 'The requested administration record was not found');
    return record;
  };
  const select = (grid, record) => {
    const selection = grid?.getSelectionModel?.();
    need(selection?.getSelection && selection.select, 'The administration selection model is unavailable');
    if (selection.getSelection().length === 1 && selection.getSelection()[0] === record) return true;
    if (!state.selected) {
      state.selected = record;
      selection.select(record);
    } else {
      need(state.selected === record, 'The requested record changed');
    }
    return false;
  };
  const getGrid = name => {
    const grid = cmp(form, name);
    need(grid?.getStore, 'The administration table is unavailable');
    return grid;
  };
  const each = (grid, map) => {
    const result = readCompleteStoreRows(grid?.getStore?.(), {maxItems: 5000});
    return result.complete ? result.items.map(map) : null;
  };
  const field = (root, name, includeValue = false) => {
    const el = suffix(root, name);
    const model = native(el);
    if (!model) return null;
    return {read_only: model.readOnly === true, disabled: disabled(el),
      ...(includeValue && {value: scalar(model.getValue?.())})};
  };
  const openDialog = (type, button, header = false) => {
    if (!state.dialogExpected) {
      clickable(button);
      state.dialogExpected = type;
      state.dismissWithHeader = header;
      button.click();
      return null;
    }
    state.dialog ??= findDialog();
    return state.dialog && visible(state.dialog) && idle(state.dialog) ? state.dialog : null;
  };
  const accepted = contains => typeof contains === 'string' &&
    contains.toLocaleLowerCase().includes(request.query?.toLocaleLowerCase() ?? '');
  const users = record => pick(record, ['Title', 'DisplayName', 'AuthMode', 'Roles', 'Blocked', 'AllowPublish',
    'UseGlobalFileStorage', 'SchedulerFullAccess', 'AllowPasswordSave', 'MustChangePassword']);
  const permissions = record => ({
    ...pick(record, ['Title', 'DisplayName', 'Granted']),
    UserKind: scalar(read(record, 'Data')?.UserKind ?? read(record, 'UserKind')),
  });

  if (section === 'users') {
    const grid = getGrid('cntTile;ListView');
    if (command === 'users_search') {
      if (!state.searchOpened) {
        if (!idle(null)) return null;
        state.searchOpened = true;
        click(suffix(form, 'tbrActions;btnSearch'));
        return null;
      }
      if (!state.search) {
        const panel = one(all('.bg-buttonmenu-form').filter(el => suffix(el, 'fldInput')), 'user search');
        if (!panel) return null;
        state.search = panel;
      }
      const panel = state.search;
      const column = request.column ?? 'all';
      if (!state.searchSubmitted) {
        const menu = panel.closest('.x-menu,[role="menu"]');
        if (!idle(null, menu)) return null;
        const input = cmp(panel, 'fldInput');
        const columns = cmp(panel, 'cbxColumns');
        const label = {all: 'Везде', login: 'Логин', full_name: 'Полное имя'}[column];
        const option = one((columns?.getStore?.().getRange?.() ?? []).filter(record =>
          String(read(record, columns.displayField) ?? '').replaceAll('_', ' ') === label), 'user search column');
        need(option && input?.setValue && columns?.select, 'The user search controls are unavailable');
        columns.select(option);
        const value = read(option, columns.valueField);
        need(columns.getSelection?.() === option || (value != null && columns.getValue?.() === value),
          'The user search column was not selected');
        input.setValue(request.query);
        need(input.getValue?.() === request.query, 'The user search query was not entered');
        state.searchSubmitted = true;
        click(suffix(panel, 'btnApply'));
        return null;
      }
      if (visible(panel) || !idle(null)) return null;
      const selected = grid.getSelectionModel?.().getSelection?.()[0];
      const marked = all('.bg-gridmenu-searched', form).filter(el => accepted(text(el)));
      const matches = record => (column !== 'full_name' && accepted(read(record, 'Title'))) ||
        (column !== 'login' && accepted(read(record, 'DisplayName')));
      return {search: {column, highlighted_count: marked.length, selected: scalar(read(selected, 'Title')),
        selection_matches: !!selected && matches(selected)}};
    }
    if ((state.dialogExpected && !state.dialog) || !idle(visible(state.dialog) ? state.dialog : null)) return null;
    const records = each(grid, record => record);
    if (!records) return null;
    if (command === 'users_list') return {items: records.map(users)};
    const record = choose(records, row => read(row, 'Title') === request.login);
    if (!select(grid, record)) return null;
    const deleteDisabled = disabled(suffix(form, 'btnDelete'));
    need(request.login !== account || deleteDisabled === true, 'Own-user deletion must be disabled');
    const dialog = openDialog('UserForm', suffix(form, 'btnEdit'));
    if (!dialog) return null;
    const login = field(dialog, 'edtLogin', true);
    const auth = field(dialog, 'cbxAuthMode', true);
    if (!login || !auth) return null;
    need(login.value === request.login && login.read_only, 'The user dialog does not match the selected login');
    return {item: users(record), controls: {btnDelete: deleteDisabled},
      editor: {login, auth_mode: auth, password: field(dialog, 'edtPassword')}};
  }

  if (section === 'shared_directories') {
    if ((state.dialogExpected && !state.dialog) || !idle(visible(state.dialog) ? state.dialog : null)) return null;
    const directories = getGrid('grdSharedDirectories');
    const nameColumn = directories.getColumnManager?.().getColumns().find(column =>
      column.el?.dom?.getAttribute('data-tid')?.endsWith(';colDirName'));
    const nameOf = record => scalar(read(record, nameColumn?.dataIndex ?? 'Title') ?? read(record, 'Name'));
    const entries = each(directories, record => record);
    if (!entries) return null;
    if (command === 'shared_dirs_list') {
      const current = directories.getSelectionModel?.().getSelection?.()[0];
      const rights = current ? each(getGrid('grdPermissions'), permissions) : [];
      return rights && {items: entries.map(record => ({name: nameOf(record)})),
        editor: {selected_directory: nameOf(current), permissions: rights}};
    }
    const record = choose(entries, row => nameOf(row) === request.directory);
    if (!select(directories, record)) return null;
    const dialog = openDialog('SharedDirectoryForm', suffix(form, 'btnEdit'));
    if (!dialog) return null;
    const name = field(dialog, 'edtName', true);
    const path = field(dialog, 'edtPath');
    const usersGrid = cmp(dialog, 'grdUsers');
    if (!name || !path || !usersGrid) return null;
    need(name.value === request.directory && name.read_only && path.read_only, 'The shared directory dialog does not match');
    const store = usersGrid.getStore();
    if (!state.permissionRows) {
      state.permissionRows = each(usersGrid, permissions);
      if (!state.permissionRows) return null;
      state.filters = [];
    }
    const filters = [
      ['txtLoginFilterField', request.login_filter, 'Title'],
      ['txtFullNameFilterField', request.full_name_filter, 'DisplayName'],
    ];
    const next = filters[state.filters.length];
    if (next) {
      const [tid, query, property] = next;
      const el = suffix(dialog, tid);
      const input = native(el);
      need(input?.setValue && input.getValue, 'The directory filter is unavailable');
      if (!state.filterPhase) {
        need(!input.getValue(), 'A directory filter is already active');
        const sample = state.permissionRows.find(row => row.UserKind !== 2 && row[property]);
        state.filterPhase = 'applied';
        const value = query ?? sample?.[property] ?? 'Все';
        state.filterValue = value;
        input.setValue(value);
        return null;
      }
      if (store.isLoading?.()) return null;
      if (state.filterPhase === 'applied') {
        const clear = suffix(el, 'trg_ClearFilterTrigger') ?? suffix(dialog, tid + ';trg_ClearFilterTrigger');
        if (!clear || input.getValue() !== state.filterValue) return null;
        const rows = store.getRange?.() ?? store.getData?.().items;
        need(Array.isArray(rows), 'The filtered permissions are unavailable');
        const folded = state.filterValue.toLocaleLowerCase();
        if (rows.map(permissions).some(row => row.UserKind !== 2 &&
          !row[property]?.toLocaleLowerCase().includes(folded))) return null;
        state.filterCount = rows.length;
        state.filterPhase = 'cleared';
        click(clear);
        return null;
      }
      const restored = each(usersGrid, permissions);
      if (input.getValue() || JSON.stringify(restored) !== JSON.stringify(state.permissionRows)) return null;
      state.filters.push({field: property, filtered_count: state.filterCount, restored_count: restored.length});
      state.filterPhase = null;
      return null;
    }
    return {item: {name: request.directory}, editor: {name, path, permissions: state.permissionRows,
      everyone_present: state.permissionRows.some(row => row.UserKind === 2), filters: state.filters}};
  }
  if (section === 'dispatcher') {
    const grid = getGrid('trpSessions');
    const store = grid.getStore();
    if (store.isLoading?.()) return null;
    const root = store.getRoot?.();
    if (!root || root.isLoading?.() || !Array.isArray(root.childNodes)) return null;
    const view = grid.getView?.();
    const found = new Map();
    const walk = (record, parent, inherited) => {
      const key = scalar(keyOf(record));
      need(key && !found.has(key) && found.size < 5000, 'The dispatcher tree keys or size are invalid');
      const render = view?.getNode?.(record);
      const classes = String(read(record, 'iconCls') ?? '');
      const icon = '.bg-TBGManagedSessionType-mstSelf,.bg-TBGManagedSessionType-mstClient';
      const client = parent === null && (/\bbg-TBGManagedSessionType-mst(?:Self|Client)\b/.test(classes) ||
        render && (render.matches(icon) || all(icon, render).length > 0));
      const item = {key, parent_key: parent, ...pick(record, ['NodeType', 'SessionType', 'Role', 'Executing',
        'Percent', 'PendingDisconnect', 'Version', 'CreateTime', 'ModifyTime', 'Path']),
        title: scalar(read(record, 'text')), is_session: Boolean(client),
        effective_executing: inherited || read(record, 'Executing') === true};
      found.set(key, {item, record, render});
      for (const child of record.childNodes ?? []) walk(child, key, item.effective_executing);
    };
    root.childNodes.forEach(record => walk(record, null, false));
    if (command === 'sessions_list' || command === 'sessions_search') {
      if (!idle(null)) return null;
      const items = [...found.values()].map(({item}) => item);
      return {items: command === 'sessions_list' ? items :
        items.filter(row => [row.key, row.title, row.Path].some(accepted))};
    }
    const target = found.get(request.target_session);
    need(target, 'The dispatcher target is unavailable');
    const {item, record, render} = target;
    const sending = command === 'send_message';
    need(!sending || item.is_session && !item.PendingDisconnect, 'Private messages require a connected user session');
    if (!state.menuOpened) {
      if (!idle(null)) return null;
      if (!select(grid, record)) return null;
      if (!render || !visible(render)) {
        if (!state.revealed) {
          state.revealed = true;
          record.parentNode?.expand?.();
          grid.ensureVisible?.(record);
        }
        return null;
      }
      need(view.getRecord?.(render) === record && ui.hitPoint(render), 'The selected dispatcher row is unavailable');
      state.menuOpened = true;
      state.messageTarget = record;
      render.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2}));
      return null;
    }
    const selected = grid.getSelectionModel?.().getSelection?.() ?? [];
    need(record === state.messageTarget && selected.length === 1 && selected[0] === record,
      'The selected dispatcher target changed');
    if (!state.dialogExpected) {
      const menu = one(overlay(null).menus.filter(el => suffix(el, 'mn;btnSendMessage')), 'dispatcher menu');
      if (!menu || !idle(null, menu)) return null;
      state.menu = menu;
      const addressButton = suffix(menu, 'mn;btnSendMessage');
      if (!sending) {
        const controls = Object.fromEntries(['btnStop', 'btnClose', 'btnSendMessage', 'btnSendMessageToAll', 'btnMaintenance']
          .map(name => [name, disabled(suffix(menu, 'mn;' + name) ?? suffix(form, name))]));
        return {item, controls};
      }
      openDialog('message', addressButton);
      return null;
    }
    const dialog = state.dialog;
    if (!dialog || !idle(dialog)) return null;
    const title = text(suffix(dialog, 'p.h;p.t'));
    need(/сообщени/i.test(title) && !/всем|рассыл/i.test(title), 'The private message dialog did not open');
    const input = cmp(dialog, 'msgbox;cnt;cnt;txtarea');
    need(input?.setValue && input.getValue, 'The private message input is unavailable');
    input.setValue(request.text);
    need(input.getValue() === request.text, 'The private message text was not entered');
    const confirmed = request.mode === 'send';
    if (confirmed) {
      const ok = suffix(dialog, 'msgbox;tlb;ok');
      need(ok && disabled(ok) === false && ui.hitPoint(ok), 'The private message confirmation is unavailable');
      state.dispatched = true;
      state.dialogClosing = true;
      click(ok);
    }
    return {message: {target_session: item.key, mode: request.mode,
      character_count: request.text.length, confirmed}};
  }

  if (section === 'server_settings') {
    if ((state.dialogExpected && !state.dialog) || !idle(visible(state.dialog) ? state.dialog : null)) return null;
    const grid = getGrid('grdSettings');
    const saveDisabled = disabled(suffix(form, 'btnSave'));
    need(saveDisabled === true, 'Inspect a clean server settings table');
    const categoryOf = value => String(value ?? '').replace(/^\u200b+/, '');
    const setting = record => {
      const name = scalar(read(record, 'Name'));
      const label = scalar(read(record, 'DisplayName'));
      const category = scalar(categoryOf(read(record, 'Category')));
      const value = read(record, 'Value');
      const disabled = read(record, 'Disabled') === true || read(record, 'ReadOnly') === true ||
        read(record, 'Enabled') === false;
      const base = {name, category, display_name: label, disabled};
      // Arbitrary strings and collections can carry credentials, including values in URLs or paths.
      const secret = /^(?:Password|OpenIDSecret|LogFileName|Bind|UnixSocket|SSLCertificateFile|SSLPrivateKeyFile)$/i.test(name)
        || /secret|credential|password$/i.test(name) || /token/i.test(name) && typeof value !== 'boolean';
      const safeString = name === 'LocaleName' && /^(?:root|[a-z]{2}(?:_[A-Z]{2})?)$/.test(value)
        || name === 'PythonPyEnvUsageType' && ['image', 'venv'].includes(value)
        || name === 'PythonContainerCLI' && ['podman', 'docker'].includes(value);
      if (secret || (value != null && typeof value !== 'boolean' && !Number.isFinite(value) && !safeString))
        return {...base, present: value != null && value !== '' && (!Array.isArray(value) || value.length > 0)};
      return {...base, value: scalar(value)};
    };
    const records = each(grid, row => row);
    if (!records) return null;
    const controls = {btnSave: saveDisabled};
    if (command === 'server_settings_list') return {items: records.map(setting), controls};
    if (command === 'server_settings_search') {
      const column = request.column ?? 'all';
      const items = records.map(setting).filter(row => (!request.category || categoryOf(request.category) === row.category) &&
        (column !== 'value' && (accepted(row.name) || accepted(row.display_name)) ||
          column !== 'name' && row.value != null && accepted(String(row.value))));
      return {items, controls, search: {column}};
    }
    const record = choose(records, row => read(row, 'Name') === request.name &&
      categoryOf(read(row, 'Category')) === categoryOf(request.category));
    const item = setting(record);
    if (stage === 'settings_clean') {
      need(state.setting === record && JSON.stringify(state.output.item) === JSON.stringify(item),
        'The inspected setting changed');
      return true;
    }
    const nestedType = {
      UserRoleNameMap: 'RoleMapingForm',
      ClaimsToVariables: 'ClaimsToVariablesForm',
      AllowedImageURLs: 'AllowURLsForm',
      AllowedLinkURLs: 'AllowURLsForm',
      PythonEnvs: 'StringListEditorForm',
    }[request.name];
    if (item.disabled || !nestedType && ('present' in item || /-test$/.test(request.name)))
      return {item, controls, editor: {opened: false}};
    if (!state.cellEditor) {
      const plugin = grid.findPlugin?.('cellediting');
      const column = grid.getColumnManager?.().getColumns().find(col => col.dataIndex === 'Value');
      need(plugin?.startEdit && plugin.cancelEdit && !plugin.editing && column,
        'The server setting cell editor is unavailable');
      state.cellEditor = plugin;
      state.setting = record;
      plugin.startEdit(record, column);
      return null;
    }
    const plugin = state.cellEditor;
    const cell = one(all('[data-tid]').filter(el => el.getAttribute('data-tid') ===
      form.getAttribute('data-tid') + ';grdSettings;tbl;celleditor'));
    if (!cell || !plugin.editing) return null;
    need(plugin.context?.record === record && state.setting === record, 'The server setting editor target changed');
    if (!nestedType) {
      const input = one(['num', 'txt', 'cbx', 'chb'].map(tid => field(cell, tid)).filter(Boolean));
      return input && {item, controls, editor: {opened: true, ...input}};
    }
    const trigger = one(all('[data-tid]', cell).filter(el => el.getAttribute('data-tid').endsWith(';trg_roles')));
    const dialog = openDialog(nestedType, trigger, true);
    if (!dialog) return null;
    const gridName = nestedType === 'RoleMapingForm' ? 'grdPermissions' : 'grdList';
    const rows = nestedType === 'AllowURLsForm' ? [] : each(cmp(dialog, gridName), () => null);
    if (!rows) return null;
    return {item, controls, editor: {opened: true, kind: nestedType, row_count: rows.length,
      ...(nestedType === 'AllowURLsForm' && {allow_any: field(dialog, 'rbAny', true)?.value ?? null})}};
  }
  return null;
}
