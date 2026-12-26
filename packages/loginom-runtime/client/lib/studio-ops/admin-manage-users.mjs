export async function adminManageUsers(api) {
  const {ui, input, task, privateValue, require, ready, wait, matching, cmp, field, editable, valid,
    set, rows, select, unique, form, click, button, dialog, closed, messageBox} = api;
  const user = input.command.startsWith('user_');
  const root = form(user ? 'UserListForm' : 'SharedDirectoriesForm');
  const list = cmp(root, user ? 'cntTile;ListView' : 'grdSharedDirectories');
  const read = () => rows(list);
  const targetName = user ? input.login.trim() : input.name;
  const creating = ['user_create', 'shared_dir_create'].includes(input.command);
  const norm = value => String(value ?? '').trim().toLowerCase();
  const data = (row, key) => row.get?.(key) ?? row.data?.[key];
  const column = (grid, id) => unique(grid?.getColumnManager?.()?.getColumns?.()
    .filter(col => col.getItemId?.() === id || col.itemId === id));
  const folderName = row => {
    const nameColumn = column(list, 'colDirName');
    const key = nameColumn.getDataIndex?.() ?? nameColumn.dataIndex;
    return key ? data(row, key) : ui.text(list.getView?.()?.getCell?.(row, nameColumn, true));
  };
  const names = (records, creating = false) => records?.filter(row => {
    const label = user ? data(row, 'Title') : folderName(row);
    return creating ? norm(label) === norm(targetName) : label === targetName;
  });
  const own = user && norm(targetName) === norm(task.account);
  if (input.command === 'user_delete') require(!own, 'ADMIN_SELF_DELETE_FORBIDDEN');

  const record = creating ? null : unique(names(await wait(read, 'ADMIN_LIST_UNAVAILABLE')));
  const selection = creating ? null : select(list, record);
  if (creating) require(names(await wait(read, 'ADMIN_LIST_UNAVAILABLE'), true).length === 0, 'ADMIN_TARGET_EXISTS');

  if (input.command.endsWith('_delete')) {
    button(root, 'btnDelete');
    const captions = user ? {
      yes: ['Да', 'Удалить пользователя и данные'],
      no: ['Нет', 'Удалить только пользователя'],
      cancel: ['Отмена'],
    } : undefined;
    const confirmation = await messageBox(['yes', 'no', 'cancel'], captions);
    const current = unique(names(read()));
    require(current === record && selection.getSelection()?.length === 1 && selection.getSelection()[0] === current,
      'ADMIN_TARGET_CHANGED');
    const answer = {cancel: 'cancel', user_only: 'no', unregister_only: 'no', user_and_data: 'yes', with_data: 'yes'}[input.mode];
    confirmation.choose(answer, answer !== 'cancel');
    await closed(confirmation.modal);
    const cancelled = answer === 'cancel';
    await wait(() => {
      const current = names(read());
      return current?.length === (cancelled ? 1 : 0);
    }, 'ADMIN_DELETE_UNCONFIRMED');
    return {result: cancelled ? 'cancelled' : 'applied'};
  }

  const modalTid = user ? 'UserListForm;UserForm' : 'SharedDirectoriesForm;SharedDirectoryForm';
  const open = async adding => {
    button(root, adding ? 'btnAdd' : 'btnEdit');
    return dialog(() => matching(modalTid), 'btnCancel', user ? 'bg.admin.view.UserForm' : 'bg.admin.view.SharedDirectoryForm');
  };
  const modal = await open(creating);
  const gatedSet = (fieldCmp, value) => {
    require(ready(modal), 'ADMIN_PAGE_BUSY');
    set(fieldCmp, value);
  };
  const apply = async target => {
    require(valid(target), 'ADMIN_FORM_INVALID');
    button(target, 'btnApply', {modal: target, effect: true});
    await wait(() => {
      require(!ui.visible(target) || valid(target), 'ADMIN_FORM_INVALID');
      return !ui.visible(target) && ready();
    }, 'ADMIN_APPLY_UNCONFIRMED', 6000);
  };
  const reopen = async () => {
    const current = await wait(() => {
      const results = names(read(), creating && user);
      return results?.length === 1 ? results[0] : null;
    }, 'ADMIN_APPLY_UNCONFIRMED');
    select(list, current);
    return open(false);
  };
  const cancel = async target => {
    button(target, 'btnCancel', {modal: target});
    await closed(target);
  };

  if (user) {
    const login = field(modal, 'edtLogin');
    if (creating) {
      require(targetName.length <= 127);
      gatedSet(login, targetName);
    } else {
      require((login.readOnly === true || login.inputEl?.dom?.readOnly === true) && login.getValue() === targetName,
        'ADMIN_TARGET_CHANGED');
    }
    const roleTids = {designer: 'chkDesigner', viewer: 'chkViewer', runner: 'chkRunner', admin: 'chkAdmin'};
    const permissionTids = {
      allow_publish: 'chkAllowPublish', allow_password_save: 'chkAllowPasswordSave',
      global_file_storage: 'chkGlobalFileStorage', scheduler_full_access: 'chkSchedulerFullAccess',
    };
    const flagTids = [...Object.values(roleTids), ...Object.values(permissionTids), 'chkBlocked', 'chkMustChangePassword'];
    const flags = target => Object.fromEntries(flagTids.map(tid => {
      const flag = field(target, tid);
      return [tid, {value: flag.getValue(), enabled: editable(flag)}];
    }));
    if (own) {
      require(!editable(field(modal, 'chkAdmin')) && !editable(field(modal, 'chkBlocked')), 'ADMIN_SELF_FLAGS_UNVERIFIED');
      require(input.roles?.admin === undefined && input.blocked === undefined && input.auth_mode !== 4,
        'ADMIN_SELF_EDIT_FORBIDDEN');
    }
    if (input.full_name !== undefined) gatedSet(field(modal, 'edtFullName'), input.full_name);
    if (input.auth_mode !== undefined) {
      const auth = field(modal, 'cbxAuthMode');
      const option = unique(rows(auth)?.filter(row => data(row, auth.valueField) === input.auth_mode));
      require(ready(modal) && editable(auth) && typeof auth.select === 'function', 'ADMIN_AUTH_MODE_UNAVAILABLE');
      auth.select(option);
      require(auth.getValue() === input.auth_mode && valid(modal, auth), 'ADMIN_AUTH_MODE_UNAVAILABLE');
    }
    if (input.external_name !== undefined) gatedSet(field(modal, 'edtExternName'), input.external_name);
    const requested = {
      ...Object.fromEntries(Object.entries(roleTids).filter(([key]) => Object.hasOwn(input.roles ?? {}, key))
        .map(([key, tid]) => [tid, input.roles[key]])),
      ...Object.fromEntries(Object.entries(permissionTids).filter(([key]) => Object.hasOwn(input.permissions ?? {}, key))
        .map(([key, tid]) => [tid, input.permissions[key]])),
      ...(input.blocked === undefined ? {} : {chkBlocked: input.blocked}),
      ...(input.must_change_password === undefined ? {} : {chkMustChangePassword: input.must_change_password}),
    };
    let observed = flags(modal);
    for (const [tid, value] of Object.entries(requested)) {
      if (observed[tid].value !== value) {
        require(observed[tid].enabled, 'ADMIN_FLAG_DISABLED');
        gatedSet(field(modal, tid), value);
        observed = flags(modal);
      }
    }
    require(Object.entries(requested).every(([tid, value]) => observed[tid].value === value), 'ADMIN_FLAGS_UNVERIFIED');
    const creatingAdmin = creating && observed.chkAdmin.value === true;
    if (creatingAdmin || privateValue !== null) {
      const local = field(modal, 'cbxAuthMode').getValue() === 1;
      if (creatingAdmin && local) require(privateValue !== null, 'ADMIN_PASSWORD_REQUIRED');
      if (privateValue !== null) {
        require(local, 'ADMIN_PASSWORD_REJECTED');
        gatedSet(field(modal, 'edtPassword'), privateValue);
      }
    }
    await apply(modal);
    const reopened = await reopen();
    const persisted = flags(reopened);
    require(field(reopened, 'edtLogin').getValue() === targetName
      || creating && norm(field(reopened, 'edtLogin').getValue()) === norm(targetName), 'ADMIN_TARGET_CHANGED');
    require(Object.entries(observed).every(([tid, state]) => persisted[tid].value === state.value)
      && (input.auth_mode === undefined || field(reopened, 'cbxAuthMode').getValue() === input.auth_mode)
      && (input.full_name === undefined || field(reopened, 'edtFullName').getValue() === input.full_name)
      && (input.external_name === undefined || field(reopened, 'edtExternName').getValue() === input.external_name),
    'ADMIN_USER_READBACK_UNVERIFIED');
    await cancel(reopened);
    return {result: 'applied'};
  }

  const name = field(modal, 'edtName');
  const path = field(modal, 'edtPath');
  if (creating) {
    gatedSet(name, targetName);
  } else {
    require(name.getValue() === targetName && !editable(name) && !editable(path), 'ADMIN_TARGET_CHANGED');
  }
  const accessGrid = target => cmp(target, 'grdUsers');
  const keyOf = row => data(row, 'Data')?.UserKind === 2 ? 'Everyone' : data(row, 'Title');
  const grants = input.grants ?? [];
  const snapshot = async target => {
    const access = accessGrid(target);
    const entries = await wait(() => rows(access), 'ADMIN_ACCESS_LIST_UNAVAILABLE');
    const everyone = unique(entries.filter(row => data(row, 'Data')?.UserKind === 2));
    return {access, entries, everyone, granted: data(everyone, 'Granted')};
  };
  const entryFor = (entries, login) => unique(entries.filter(row => keyOf(row) === login));
  const before = grants.length ? await snapshot(modal) : null;
  if (before) {
    const {access, entries, everyone, granted} = before;
    const targetRows = grants.map(change => ({...change, record: entryFor(entries, change.login)}));
    const col = column(access, 'colAccessGranted');
    for (const change of targetRows) {
      if (data(change.record, 'Granted') === change.granted) continue;
      access.ensureVisible?.(change.record, {animate: false});
      const cell = await wait(() => access.getView?.()?.getCell?.(change.record, col, true), 'ADMIN_ACCESS_CELL_UNAVAILABLE');
      const checker = ui.one(ui.all('.x-grid-checkcolumn', cell)) ?? cell;
      click(checker, {modal});
      require(data(change.record, 'Granted') === change.granted, 'ADMIN_ACCESS_UNVERIFIED');
    }
    require(data(everyone, 'Granted') === (grants.find(change => change.login === 'Everyone')?.granted ?? granted),
      'ADMIN_EVERYONE_CHANGED');
  }
  if (input.mode === 'cancel') {
    await cancel(modal);
    return {result: 'cancelled'};
  }
  await apply(modal);
  if (grants.length) {
    const reopened = await reopen();
    const after = await snapshot(reopened);
    require(grants.every(change => data(entryFor(after.entries, change.login), 'Granted') === change.granted)
      && after.granted === (grants.find(change => change.login === 'Everyone')?.granted ?? before.granted),
    'ADMIN_ACCESS_READBACK_UNVERIFIED');
    await cancel(reopened);
  } else {
    await wait(() => names(read())?.length === 1, 'ADMIN_APPLY_UNCONFIRMED');
  }
  return {result: 'applied'};
}
