export async function collaborationWorkspaceInStudio(ctx) {
  const {ui, input, pkg, main, session, find, toolbar, disabled, controls, stat, clear, wait,
    guard, click, close, readMenu, onNode, observeTab, cleanups, refuse, verifyWith} = ctx;
  const {command} = input;
  const map = main.FMapTree;
  const appButtons = ['btnLock', 'btnChangePassword', 'btnLogOut'];
  const packageButtons = ['btnOpenPackage', 'btnSavePackage', 'btnSaveAsPackage', 'btnSaveAllPackages',
    'btnClosePackage', 'btnCloseAllPackages'];
  const scoped = (root, name) => root ? find(name, root) : null;

  const packageNodes = () => {
    const list = map.PackageNodes;
    ui.need(Number.isSafeInteger(list?.Count) && list.Count >= 0 && typeof list.Items === 'function',
      'COLLABORATION_PACKAGES_UNAVAILABLE');
    return Array.from({length: list.Count}, (_, index) => list.Items(index));
  };
  const packageState = node => {
    const path = node.PackageFileName ? '/' + node.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') : null;
    const name = node.PackageName ?? node.Text ?? node.Name ?? path?.split('/').at(-1) ?? '';
    const read_only = node.ReadOnly;
    const has_running_nodes = node.HasRunningNodes?.();
    ui.need(typeof name === 'string' && typeof read_only === 'boolean' && typeof has_running_nodes === 'boolean'
      && node.Package, 'COLLABORATION_PACKAGE_STATE_UNAVAILABLE');
    return {path, name, persisted: path !== null, read_only, has_running_nodes, is_active: node === pkg};
  };
  const modified = async node => {
    const value = await session.IsPackageModified(node.Package);
    ui.need(typeof value === 'boolean', 'COLLABORATION_PACKAGE_STATE_UNAVAILABLE');
    return value;
  };

  const toasts = () => ui.all('[data-tid]').flatMap(el => {
    const tid = el.getAttribute('data-tid');
    if (!/^toast(?:-\d+)?$/.test(tid) || !ui.isInfoToast(el)
      && ui.native(el)?.$className !== 'Ext.window.Toast') return [];
    const severity = ['warning', 'info', 'error'].find(level => el.classList.contains('bg-notify-msg-color-' + level))
      ?? 'unknown';
    const title = ui.text(find(tid + ';p.h;p.t', el));
    const text = ui.text(find(tid + ';cnt;cnt;cmp', el)) || ui.text(find(tid + ';cnt;cnt;MessagesView', el))
      || ui.text(el).replace(title, '').trim();
    return [{el, tid, output: {title, text, severity}}];
  });
  const dismiss = async toast => {
    const button = find(toast.tid + ';p.h;close', toast.el);
    click(button);
    await wait(() => !ui.visible(toast.el), 'COLLABORATION_TOAST_OPEN');
  };

  if (command === 'inspect_state') {
    const roots = new Set();
    try {
      guard();
      const storage = await session.get_FileStorage();
      const account = map.FServerConnection.UserName;
      const pairs = [['/Common', '/common'], ['/Temp', '/temp']];
      if (account && !/[\\/]/.test(account) && account !== '.' && account !== '..') pairs.unshift(['/' + account]);
      for (const variants of pairs) {
        for (const root of variants) {
          guard();
          const exists = roots.has(root) || await storage.DirectoryExists(root) === true;
          guard();
          if (exists) {
            roots.add(root);
            break;
          }
        }
      }
    } catch {
      guard();
      refuse('COLLABORATION_STORAGE_ROOTS_UNAVAILABLE');
    }
    const packages = await Promise.all(packageNodes().map(async node => ({...packageState(node), modified: await modified(node)})));
    const visibleToasts = toasts();
    if (input.dismiss_read_only_toast) {
      for (const toast of visibleToasts) {
        const {severity, title, text} = toast.output;
        if (severity === 'warning' && title === 'Предупреждение'
          && /^Пакет ".+" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение\. Сохранение возможно только под другим именем\.$/.test(text)) {
          await dismiss(toast);
        }
      }
    }
    const toolbarState = controls(['btnPackagesMenu', 'btnNavigator', 'btnFilestorage', 'btnWebService', 'btnAvatar'], toolbar);
    const package_menu = await readMenu('btnPackagesMenu', 'MainMenuForm', root =>
      controls(packageButtons, name => scoped(root, name)));
    const app_menu = await readMenu('btnAvatar', 'AppMenuForm', root =>
      controls(appButtons, name => scoped(root, name)));
    return {packages, package_menu, app_menu, toolbar: toolbarState, toasts: visibleToasts.map(t => t.output),
      storage_roots: [...roots]};
  }
  if (command === 'inspect_publish') {
    const button = toolbar('btnWebService');
    if (disabled(button)) return {web_services_available: false, can_publish: false};
    return observeTab(button, 'PublishedPackagesListForm', async view => {
      const buttons = controls(['btnAdd', 'btnUpdatePublication', 'btnEdit', 'btnFinish', 'btnRefresh'],
        name => find(name, view));
      const publication_count = await wait(() => {
        const store = ui.native(find('trpPublishedPackagesList', view))?.getStore?.();
        if (!store || store.isLoading?.() === true) return null;
        const count = typeof store.getRoot === 'function' ? store.getRoot()?.childNodes?.length : store.getCount?.();
        return Number.isSafeInteger(count) && count >= 0 ? {count} : null;
      }, 'COLLABORATION_PUBLICATION_LIST_UNAVAILABLE');
      return {web_services_available: true, can_publish: !buttons.btnAdd.disabled, buttons,
        publication_count: publication_count.count};
    });
  }
  if (command === 'inspect_password_dialog') {
    const dialog = () => find('ChangePasswordForm', document, {exact: true});
    cleanups.push(() => close(dialog()));
    await readMenu('btnAvatar', 'AppMenuForm', root => {
      const button = scoped(root, 'btnChangePassword');
      if (disabled(button)) refuse('CHANGE_PASSWORD_UNAVAILABLE');
      click(button, {menu: root});
    }, {closesMenu: true, expectedModal: dialog});
    const view = await wait(dialog, 'CHANGE_PASSWORD_DIALOG_UNAVAILABLE');
    const readField = name => {
      const el = find(name, view);
      const cmp = ui.native(el);
      const inputEl = cmp?.inputEl?.dom;
      return {visible: ui.visible(el) && ui.visible(inputEl), html_readonly: inputEl?.readOnly ?? null,
        cmp_readonly: cmp?.readOnly ?? null, max_length: inputEl?.maxLength ?? null, is_valid: cmp?.isValid?.() ?? null};
    };
    const fields = Object.fromEntries(['edtOldPassword', 'edtNewPassword1', 'edtNewPassword2']
      .map(name => [name, readField(name)]));
    const result = {fields, apply_disabled: disabled(find('btnApply', view)), cancel_disabled: disabled(find('btnCancel', view))};
    if (input.probe_focus) {
      guard();
      ui.need(clear(view), 'CHANGE_PASSWORD_DIALOG_BLOCKED');
      const field = ui.native(find('edtNewPassword1', view))?.inputEl?.dom;
      ui.need(ui.visible(field), 'CHANGE_PASSWORD_FIELD_UNAVAILABLE');
      field.focus();
      result.focus_probe = await wait(() => {
        if (document.activeElement !== field || field.readOnly !== false) return null;
        return readField('edtNewPassword1');
      }, 'CHANGE_PASSWORD_FOCUS_UNCONFIRMED');
    }
    await close(view);
    return result;
  }
  if (command === 'inspect_library_candidates') {
    const references = (pkg.FSubNodes?.FItems ?? []).filter(node => node.constructor.name === 'ReferencesTreeNode');
    ui.need(references.length === 1, 'COLLABORATION_REFERENCES_UNAVAILABLE');
    return onNode(references[0], 'ReferencesListForm', async root => {
      const rows = (view, name) => {
        const cmp = ui.native(find(name, view));
        return completeClientRows(ui, cmp?.getStore?.());
      };
      const snapshot = () => {
        const records = rows(root, 'ListView');
        return records && {rows: records.map(({data}) => [data.Title, data.HintPath, data.VersionMask])};
      };
      const before = await wait(snapshot, 'COLLABORATION_REFERENCES_INCOMPLETE');
      const dialog = () => find('AddPackageLinkForm', document, {exact: true});
      cleanups.push(() => close(dialog()));
      click(find('btnAdd', root));
      const view = await wait(dialog, 'COLLABORATION_LIBRARY_DIALOG_UNAVAILABLE');
      const candidates = await wait(() => clear(view) && rows(view, 'grdOpenPackages'),
        'COLLABORATION_LIBRARY_STORE_INCOMPLETE');
      let nodes;
      const candidateName = (value, text) => {
        if (typeof value === 'string') return value;
        if (value && typeof value === 'object') {
          nodes ??= packageNodes();
          const match = nodes.find(node => node.Package === value);
          if (match) return packageState(match).name;
          for (const field of ['PackageName', 'DisplayName', 'Name', 'Text']) {
            if (typeof value[field] === 'string' && value[field]) return value[field];
          }
        }
        return text.replace(/ \(только чтение\)$/, '');
      };
      const output = candidates.map(({data}) => {
        const filename = typeof data.filename === 'string' ? data.filename : null;
        const text = typeof data.text === 'string' ? data.text : '';
        return {text, package_name: candidateName(data.package, text), filename,
          selectable_path: Boolean(filename)};
      });
      await close(view);
      const after = await wait(snapshot, 'COLLABORATION_REFERENCES_INCOMPLETE');
      ui.need(JSON.stringify(before) === JSON.stringify(after), 'COLLABORATION_REFERENCES_CHANGED');
      return {candidates: output};
    });
  }

  const nodes = packageNodes();
  ui.need(nodes.includes(pkg), 'SAVE_ALL_PACKAGE_IDENTITY_UNVERIFIED');
  const baseline = nodes.map(node => ({node, native: node.Package, state: packageState(node)}));
  if (baseline.some(item => item.state.has_running_nodes)) refuse('SAVE_ALL_PACKAGE_RUNNING');
  if (baseline.some(item => !item.state.persisted)) refuse('SAVE_ALL_UNSAVED_DRAFT_PRESENT');
  ui.need(baseline.every(({state}) => /\.lgp$/i.test(state.path))
    && new Set(baseline.map(({state}) => state.path)).size === baseline.length, 'SAVE_ALL_PACKAGE_IDENTITY_UNVERIFIED');
  const samePackages = () => {
    const current = packageNodes();
    return current.length === baseline.length && baseline.every(({node, native, state}) => {
      if (!current.includes(node) || node.Package !== native) return false;
      const now = packageState(node);
      return now.path === state.path && now.read_only === state.read_only && !now.has_running_nodes;
    });
  };
  const storage = await session.get_FileStorage();
  const timestamp = async (item, observe = stat) => {
    const info = await observe(storage, item.state.path);
    ui.need(info, 'SAVE_ALL_FILE_UNVERIFIED');
    return JSON.stringify(info);
  };
  for (const item of baseline) {
    item.modified = await modified(item.node);
    item.file = await timestamp(item);
  }
  const expectedNotices = baseline.filter(({state}) => state.read_only).map(({state}) =>
    ('Нельзя сохранить пакет "' + state.name + '", открытый только на чтение, без изменения имени').replace(/\s+/g, ' '));
  const oldToasts = new Map(toasts().map(({el, output}) => [el, JSON.stringify(output)]));
  const notices = new Map();
  const collectNotices = () => {
    for (const toast of toasts()) {
      const {severity, title, text} = toast.output;
      if (severity === 'info' && title === 'Информация' && expectedNotices.includes(text)
        && oldToasts.get(toast.el) !== JSON.stringify(toast.output)) {
        notices.set(toast.el, toast);
      }
    }
  };
  await readMenu('btnPackagesMenu', 'MainMenuForm', root => {
    const button = scoped(root, 'btnSaveAllPackages');
    if (disabled(button)) refuse('SAVE_ALL_UNAVAILABLE');
    ui.need(input.confirm_save === true && samePackages(), 'SAVE_ALL_PACKAGE_IDENTITY_UNVERIFIED');
    click(button, {menu: root, effect: true});
    collectNotices();
  }, {closesMenu: true});
  const verifyState = async (proof = {guard, clear, stat}) => {
    proof.guard();
    if (!proof.clear() || !samePackages()) return null;
    const saved = [];
    const skipped = [];
    for (const item of baseline) {
      const {state} = item;
      const dirty = await modified(item.node);
      if (!state.read_only && dirty) return null;
      const file = await timestamp(item, proof.stat);
      const changed = file !== item.file;
      const summary = {path: state.path, name: state.name};
      if (state.read_only) {
        ui.need(!changed && dirty === item.modified, 'SAVE_ALL_READ_ONLY_CHANGED');
        skipped.push(summary);
      } else if (changed || item.modified) {
        saved.push(summary);
      }
    }
    proof.guard();
    return samePackages() && proof.clear() && {saved, skipped};
  };
  const {saved, skipped} = await wait(async () => {
    collectNotices();
    const result = await verifyState();
    collectNotices();
    const confirmed = Array.from(notices.values(), ({output}) => output.text);
    for (const expected of expectedNotices) {
      const index = confirmed.indexOf(expected);
      if (index === -1) return null;
      confirmed.splice(index, 1);
    }
    return result;
  }, 'SAVE_ALL_UNCONFIRMED', 10_000);
  for (const toast of notices.values()) {
    if (ui.visible(toast.el) && toasts().some(current => current.el === toast.el
      && JSON.stringify(current.output) === JSON.stringify(toast.output))) await dismiss(toast);
  }
  verifyWith(async proof => {
    const now = await verifyState(proof);
    return now && JSON.stringify(now) === JSON.stringify({saved, skipped});
  });
  return {saved_packages: saved, skipped_read_only_packages: skipped,
    notices: Array.from(notices.values(), toast => toast.output), package_saved: saved.length > 0};

  function completeClientRows(ui, store) {
    const shared = ui.readCompleteStoreRows(store, {maxItems: Infinity});
    if (shared.complete) return shared.items;
    // These local grids may be populated without a store load.
    if (shared.reason !== 'store_not_loaded' || store.isLoaded?.() !== false
      || store.loadCount !== 0 || store.isLoading?.() !== false) return null;
    const data = store.getData?.();
    const items = data?.items;
    const count = store.getCount?.();
    const total = store.getTotalCount?.();
    if (!Array.isArray(items) || items.length !== count || !(total >= 0 && total <= count)) return null;
    const source = data.getSource?.();
    if (!source) return store.isFiltered?.() === true ? null : items;
    if (!Array.isArray(source.items) || source.items.length !== count) return null;
    const remaining = new Set(source.items);
    return items.every(item => remaining.delete(item)) && remaining.size === 0 ? items : null;
  }
}
