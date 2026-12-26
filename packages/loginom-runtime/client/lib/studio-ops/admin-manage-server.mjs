export async function adminManageServer(api) {
  if (api.input.command.startsWith('server_settings_')) return settings(api);
  return dispatcher(api);

  async function dispatcher({ui, input, require, guard, ready, wait, matching, cmp, usable,
    field, set, select, form, click, button, closed, messageBox}) {
    const {command, mode, enabled, message} = input;
    const root = form('SessionsManagerForm');
    const tree = cmp(root, 'trpSessions');
    const table = tree?.getView?.();
    const store = tree?.getStore?.();
    const rowByKey = key => store?.getNodeById?.(key);
    const idOf = row => row?.getId?.();
    const activity = row => row?.data?.Executing === true || Number(row?.data?.Percent) > 0
      && Number(row?.data?.Percent) < 100;
    const pressed = element => element?.classList.contains('x-btn-pressed') === true;
    const adminButton = () => ui.one(ui.exact('MF;cntMain;tlbMainToolbar;btnAdmin'));
    const warning = () => adminButton()?.classList.contains('x-border-warning');

    if (command === 'session_stop' || command === 'session_close') {
      const row = rowByKey(input.session_key);
      const matches = candidate => idOf(candidate) === input.session_key && candidate.data.NodeType === input.node_type
        && candidate.childNodes?.length === input.child_count;
      require(matches(row), 'ADMIN_TARGET_UNVERIFIED');
      const selection = select(tree, row);
      const stop = command === 'session_stop';
      button(root, stop ? 'btnStop' : 'btnClose');
      const confirm = await messageBox(['yes', 'no']);
      const current = rowByKey(input.session_key);
      require(matches(current) && selection.getSelection()?.length === 1 && selection.getSelection()[0] === current,
        'ADMIN_TARGET_CHANGED');
      confirm.choose(mode === 'confirm' ? 'yes' : 'no', mode === 'confirm');
      await closed(confirm.modal);
      await wait(() => {
        const current = rowByKey(input.session_key);
        if (mode === 'cancel') return matches(current);
        if (!stop) return !current && store.isLoading?.() !== true;
        return matches(current) && !activity(current) && !current.childNodes.some(activity)
          && !table?.getNode?.(current)?.querySelector?.('.bg-manager-cell-executing');
      }, 'ADMIN_SESSION_ACTION_UNCONFIRMED', 6000);
      return {result: mode === 'cancel' ? 'cancelled' : 'applied'};
    }

    if (command === 'pool_clean') {
      const anchor = matching('colSession_Root>Пул_пакетов;TreeText', root);
      const row = anchor && table?.getRecord?.(anchor.closest('table[data-recordid]'));
      require(row && Array.isArray(row.childNodes) && ready(), 'ADMIN_POOL_UNAVAILABLE');
      select(tree, row);
      const menu = await openMenu(() => anchor.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2,
      })), 'mn;btnCleanPool');
      require(rowByKey(idOf(row)) === row && tree.getSelectionModel().getSelection()[0] === row, 'ADMIN_TARGET_CHANGED');
      click(menu.item, {menu: menu.root, effect: true});
      const next = await wait(() => ui.all('.x-message-box').length ? 'confirmation'
        : poolEmpty() && ready() ? 'empty' : null, 'ADMIN_POOL_UNCONFIRMED');
      if (next === 'confirmation') {
        const confirm = await messageBox(['yes', 'no']);
        require(rowByKey(idOf(row)) === row, 'ADMIN_TARGET_CHANGED');
        confirm.choose('yes', true);
        await closed(confirm.modal);
      }
      await wait(() => ready() && poolEmpty(), 'ADMIN_POOL_UNCONFIRMED');
      return {result: 'applied'};

      function poolEmpty() {
        return rowByKey(idOf(row))?.childNodes?.length === 0;
      }
    }

    async function openMenu(open, tid) {
      guard();
      require(ready(), 'ADMIN_PAGE_BUSY');
      open();
      return wait(() => {
        const item = matching(tid);
        const root = item?.closest('.x-menu,[role="menu"]');
        return root && ready(null, root) ? {item, root} : null;
      }, 'ADMIN_MENU_UNVERIFIED');
    }

    if (command === 'maintenance_set') {
      const toggle = matching('btnMaintenance', root);
      require(adminButton() && usable(toggle), 'ADMIN_MAINTENANCE_UNAVAILABLE');
      const wasEnabled = pressed(toggle);
      const unconfirmed = 'ADMIN_MAINTENANCE_STATE_UNCONFIRMED';
      const describe = () => unconfirmed + ' ' + JSON.stringify({
        pressed: pressed(toggle),
        warning: warning() ?? null,
        blockingMasks: ui.classifyOverlays().blockingMasks.length,
      });
      await wait(() => warning() === wasEnabled, unconfirmed, 3500, describe);
      if (wasEnabled === enabled) return {result: 'unchanged', enabled};
      click(toggle);
      const next = await wait(() => {
        if (ui.all('.x-message-box').length) return {direct: true};
        const item = matching('mn;mn.i');
        const menu = item?.closest('.x-menu,[role="menu"]');
        return menu && ready(null, menu) ? {item, menu} : null;
      }, 'ADMIN_MAINTENANCE_DIALOG_UNVERIFIED');
      if (!next.direct) click(next.item, {menu: next.menu});
      const confirm = await messageBox(enabled ? ['ok', 'cancel'] : ['yes', 'no']);
      if (enabled && message !== undefined) set(field(confirm.modal, 'msgbox;cnt;cnt;txtarea'), message);
      confirm.choose(enabled ? 'ok' : 'yes', true);
      await wait(() => !ui.visible(confirm.modal) && ready() && pressed(toggle) === enabled && warning() === enabled,
        unconfirmed, 15000, describe);
      return {result: 'applied', enabled};
    }

    button(root, 'btnSendMessageToAll');
    const confirm = await messageBox(['ok', 'cancel']);
    const editor = field(confirm.modal, 'msgbox;cnt;cnt;txtarea');
    set(editor, message);
    confirm.choose('ok', true);
    const notification = await wait(() => {
      const box = ui.one(ui.all('.x-message-box').filter(el =>
        ui.text(matching('msgbox;p.h;p.t', el)) === 'Сообщение от Администратора'
        && ui.text(matching('msgbox;cnt;cnt;cmp', el) ?? matching('msgbox;cnt;cnt', el)) === message.replace(/\s+/g, ' ').trim()));
      return box && ui.native(box)?.$className === 'Ext.window.MessageBox' && ready(box) ? box : null;
    }, 'ADMIN_BROADCAST_UNCONFIRMED', 6000);
    button(notification, 'msgbox;tlb;ok', {modal: notification});
    await closed(notification);
    return {result: 'applied'};
  }

  async function settings({ui, input, privateValue, require, guard, ready, wait, matching, cmp, usable,
    field, editable, valid, set, rows, unique, form, click, button, dialog, closed, mark, cleanup}) {
    const root = form('ServerSettingsForm');
    const grid = cmp(root, 'grdSettings');
    const {command, category, name, value, items, url_mode: urlMode, mode} = input;
    const norm = text => typeof text === 'string' ? text.replace(/^\u200B+/, '') : text;
    const get = (record, key) => record?.get?.(key) ?? record?.data?.[key];
    const column = (grid, id) => unique(grid?.getColumnManager?.()?.getColumns?.()
      .filter(col => col.getItemId?.() === id || col.itemId === id));
    const pluginFor = grid => grid?.findPlugin?.('cellediting')
      ?? grid?.getPlugins?.().find(plugin => plugin.$className === 'Ext.grid.plugin.CellEditing');
    const plugin = pluginFor(grid);
    require(!plugin?.editing, 'ADMIN_CELL_EDITOR_BUSY');

    if (command === 'server_settings_save') {
      const save = matching('btnSave', root);
      require(ui.native(save), 'ADMIN_SAVE_UNAVAILABLE');
      if (!usable(save)) return {result: 'unchanged'};
      click(save, {effect: true});
      await wait(() => ready() && !usable(save) && ui.visible(save) && rows(grid), 'ADMIN_SAVE_UNCONFIRMED', 7000);
      return {result: 'applied'};
    }

    const record = unique((await wait(() => rows(grid), 'ADMIN_SETTINGS_UNAVAILABLE'))
      .filter(row => norm(get(row, 'Category')) === norm(category) && get(row, 'Name') === name));
    const valueCol = column(grid, 'colValue');
    const view = grid.getView?.();

    if (command === 'server_settings_test') {
      grid.ensureVisible?.(record, {animate: false, expand: true});
      const cell = await wait(() => view?.getCell?.(record, valueCol, true), 'ADMIN_TEST_CELL_UNAVAILABLE');
      const trigger = ui.one(ui.all('.x-action-col-icon,button,a', cell)) ?? cell;
      click(trigger, {effect: true});
      const ldap = name === 'ldap-test';
      const formName = ldap ? 'LDAPTestForm' : 'OpenIDTestForm';
      const modal = await dialog(() => ui.one(ui.all('.x-window').filter(el =>
        ui.native(el)?.$className === 'bg.admin.view.' + formName)), 'p.h;close', 'bg.admin.view.' + formName);
      const result = await wait(() => {
        if (!ready(modal)) return null;
        const el = matching(ldap ? 'txtAuthResult' : 'txtToken', modal);
        return el ? {error_detected: !valid(modal, ui.native(el)) || !!el.getAttribute('data-errorqtip')
          || ui.all('.x-form-invalid-field[data-errorqtip]', el).length > 0} : null;
      }, 'ADMIN_TEST_UNCONFIRMED', 7000);
      button(modal, 'p.h;close', {modal});
      await closed(modal);
      return {result: 'test_observed', ...result};
    }

    const nestedNames = {
      UserRoleNameMap: ['RoleMapingForm', 'RoleMapingForm'],
      ClaimsToVariables: ['ClaimsToVariablesForm', 'StringListEditorForm'],
      PythonEnvs: ['StringListEditorForm', 'StringListEditorForm'],
      AllowedImageURLs: ['AllowURLsForm', 'AllowURLsForm'],
      AllowedLinkURLs: ['AllowURLsForm', 'AllowURLsForm'],
    };
    const nested = Object.hasOwn(nestedNames, name) ? nestedNames[name] : null;
    const edit = (editor, row, col, modal = null) => {
      guard();
      require(editor && ready(modal), 'ADMIN_CELL_EDITOR_UNAVAILABLE');
      if (!editor.editing) editor.startEdit(row, col);
      const active = editor.getActiveEditor?.() ?? editor.activeEditor;
      const ctx = active?.context ?? editor.context;
      require(editor.editing && active?.field && ctx?.record === row && ctx.column === col, 'ADMIN_CELL_EDITOR_UNAVAILABLE');
      cleanup.push(() => {
        if (editor.editing && (editor.getActiveEditor?.() ?? editor.activeEditor) === active) editor.cancelEdit();
      });
      return active.field;
    };
    const update = (editor, active, next, modal = null) => {
      require(editable(active) && ready(modal), 'ADMIN_CELL_EDITOR_UNAVAILABLE');
      if (active.isXType?.('numberfield')) {
        const precision = active.allowDecimals === false ? 0 : active.decimalPrecision;
        require(next === null && active.allowBlank !== false
          || typeof next === 'number' && (!Number.isInteger(precision) || next === Number(next.toFixed(precision))), 'ADMIN_NUMERIC_VALUE_REJECTED');
      }
      if (active.isXType?.('combobox')) {
        const option = unique(rows(active)?.filter(row => get(row, active.valueField) === next));
        require(typeof active.select === 'function', 'ADMIN_CELL_EDITOR_UNAVAILABLE');
        active.select(option);
        require(active.getValue() === next, 'ADMIN_VALUE_REJECTED');
      } else {
        set(active, next);
      }
      const top = active.el.dom.closest('.x-grid-editor') ?? active.el.dom;
      require(valid(top, active)
        && !active.inputEl?.dom?.classList.contains('x-form-invalid-field'), 'ADMIN_CELL_VALUE_INVALID');
      guard();
      if (!modal) mark();
      editor.completeEdit();
      require(!editor.editing, 'ADMIN_CELL_COMMIT_UNCONFIRMED');
    };

    require(command === 'server_settings_nested_edit' ? nested : !nested && !name.endsWith('-test'),
      'ADMIN_SETTING_EDITOR_MISMATCH');
    if (!nested) {
      const active = edit(plugin, record, valueCol);
      const next = privateValue ?? value;
      update(plugin, active, next);
      require(get(record, 'Value') === next, 'ADMIN_CELL_READBACK_UNVERIFIED');
      return {result: 'draft'};
    }

    const [tid, kind] = nested;
    const open = async () => {
      const active = edit(plugin, record, valueCol);
      click(matching('trg_roles', active.el.dom), {});
      return dialog(() => matching(tid), 'btnCancel', 'bg.admin.view.' + kind);
    };
    const modal = await open();
    const urls = kind === 'AllowURLsForm';
    const positions = kind === 'RoleMapingForm';
    const readList = target => cmp(target, positions ? 'grdPermissions' : 'grdList');
    const readValue = (row, col) => get(row, col.getDataIndex?.() ?? col.dataIndex) ?? '';
    const readNested = target => {
      if (urls) return {
        any: field(target, 'rbAny').getValue(), list: field(target, 'rbList').getValue(),
        text: urlMode === 'list' ? field(target, 'txtURLs').getValue() : null,
      };
      const list = readList(target);
      const col = column(list, 'colValue');
      const records = rows(list);
      return records?.map(row => readValue(row, col));
    };
    if (urls) {
      const radioTid = urlMode === 'any' ? 'rbAny' : 'rbList';
      if (field(modal, radioTid).getValue() !== true) click(matching(radioTid + ';DisplayEl', modal), {modal});
      if (urlMode === 'list') set(field(modal, 'txtURLs'), items.join('\n'));
    } else {
      const list = readList(modal);
      const cell = column(list, 'colValue');
      const listEditor = pluginFor(list);
      let current = await wait(() => rows(list), 'ADMIN_LIST_UNAVAILABLE');
      if (positions) require(current.length === items.length, 'ADMIN_ROLE_POSITIONS_UNVERIFIED');
      if (name === 'PythonEnvs') require(new Set(items).size === items.length, 'ADMIN_DUPLICATE_LIST_VALUE');
      for (let index = 0; index < items.length; index += 1) {
        if (index >= current.length) {
          require(!positions, 'ADMIN_ROLE_POSITIONS_UNVERIFIED');
          button(modal, 'btnAdd', {modal});
          current = await wait(() => {
            const next = rows(list);
            return next?.length === index + 1 ? next : null;
          }, 'ADMIN_LIST_ADD_UNCONFIRMED');
        }
        const row = current[index];
        if (readValue(row, cell) !== items[index] || listEditor?.editing)
          update(listEditor, edit(listEditor, row, cell, modal), items[index], modal);
      }
      for (let index = current.length - 1; index >= items.length; index -= 1) {
        const col = column(list, 'colDelete');
        const row = current[index];
        list.ensureVisible?.(row, {animate: false});
        const cell = await wait(() => list?.getView?.()?.getCell?.(row, col, true), 'ADMIN_LIST_CELL_UNAVAILABLE');
        click(ui.one(ui.all('.x-action-col-icon', cell)) ?? cell, {modal});
        await wait(() => rows(list)?.length === index, 'ADMIN_LIST_DELETE_UNCONFIRMED');
      }
    }
    const expected = urls ? {any: urlMode === 'any', list: urlMode === 'list',
      text: urlMode === 'list' ? items.join('\n') : null} : items;
    const equal = data => JSON.stringify(data) === JSON.stringify(expected);
    require(equal(readNested(modal)) && valid(modal), 'ADMIN_NESTED_VALUE_UNVERIFIED');
    button(modal, mode === 'cancel' ? 'btnCancel' : 'btnApply', {modal, effect: mode !== 'cancel'});
    await closed(modal);
    if (plugin.editing) {
      if (mode === 'cancel') plugin.cancelEdit();
      else plugin.completeEdit();
    }
    if (mode === 'cancel') return {result: 'cancelled'};
    const reopened = await open();
    await wait(() => equal(readNested(reopened)), 'ADMIN_NESTED_READBACK_UNVERIFIED');
    button(reopened, 'btnCancel', {modal: reopened});
    await closed(reopened);
    if (plugin.editing) plugin.cancelEdit();
    return {result: 'draft'};
  }
}
