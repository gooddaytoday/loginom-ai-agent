export function storageBrowseMenu(ui, before, request, task) {
  const {need, one, exact, inside, native, control, visible, filesOverlays, text} = ui;
  const row = before.rows.find(row => row.entry.name === request.name && before.entries.includes(row.entry));
  const selected = before.rows.filter(row => row.entry.selected);
  const target = request.name !== undefined ? row?.cell
    : request.group ? selected.find(row => row.cell)?.cell : before.grid;
  need(target && !target.closest('.x-item-disabled,[aria-disabled="true"]')
    && (!request.group || selected.length > 1 && selected.every(row => before.allowed(row.entry.path))),
  'The exact context row or selection is unavailable');
  const service = request.command === 'cancel_service';
  if (service) {
    need(task.packagePath && row?.entry.kind === 'file' && row.entry.path === task.packagePath
      && selected.length === 1 && selected[0] === row && !request.group
      && before.rows.every(entry => !entry.entry.checked || entry === row),
    'A single exact LGP must already be selected');
  }
  const sameFiles = () => before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller
    && before.controller.FController === before.form && before.form.FFileSenderManager.CurrentDirectory.replace(/\/$/, '')
      === (before.directory === '/' ? '' : before.directory);
  const availableCommands = [
    'mn.i', 'btnUpload', 'btnCreateDirectory', 'btnCreatePackage', 'btnRefresh', 'btnDownload',
    'mniDownloadAsArchive', 'btnRename', 'btnDelete', 'btnExtract', 'btnCopyFullPath', 'btnAddToFavorites',
    'btnPublish', 'btnShowInPublished', 'btnAddSchedulerJob', 'btnPaste',
  ];
  const publish = request.service === 'publish';
  const formTid = publish ? before.prefix + ';PublishedPackagesAddForm' : 'MF;ModalWindow_JobEditor';
  const fieldTid = formTid + (publish ? ';cbxPackage' : ';JobEditor;cbxPackageFileName');
  const cancelTid = formTid + (publish ? ';btnClose' : ';btnCancel');
  let output;
  let cancelledDialog;
  return {
    perform() {
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2,
        clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2}));
      const overlay = filesOverlays(before.formEl);
      const menu = one(exact('mn'));
      const component = native(menu);
      need(component?.$className === 'Ext.menu.Menu' && overlay.menus.length === 1 && overlay.menus[0] === menu
        && overlay.dialogs.length === 0 && overlay.blockingMasks.length === 0 && sameFiles(),
      'A unique Files context menu was not proven');
      try {
        if (!service) {
          output = {menu: availableCommands.flatMap(command => {
            const element = inside(menu, 'mn;' + command);
            const item = native(element);
            if (!item) return [];
            return [{command, label: text(element),
              enabled: !item.disabled && !item.isDisabled?.()
                && !element.closest('.x-menu-item-disabled,.x-item-disabled,[aria-disabled="true"]')}];
          })};
          return;
        }
        const tid = publish ? 'mn;btnPublish' : 'mn;btnAddSchedulerJob';
        const item = control(menu, tid);
        need(!native(item)?.isDisabled?.() && (!publish || !inside(menu, 'mn;btnShowInPublished')),
          'The requested service entry is unavailable');
        item.click();
      } finally {
        if (visible(menu) && native(menu) === component) component.hide();
      }
    },
    dialog() {
      if (!service) return null;
      if (visible(cancelledDialog)) return cancelledDialog;
      const anchor = one(exact(formTid)) ?? one(exact(fieldTid)) ?? one(exact(cancelTid));
      const dialog = anchor?.closest('.x-window,.bg-dialog,[role="dialog"]');
      return dialog && !dialog.matches('.x-message-box,.bg-notify-msg-color-error,[role="alertdialog"]')
        ? dialog : null;
    },
    advance(_after, dialog) {
      if (!service || output) return false;
      const field = one(exact(fieldTid));
      const cancel = one(exact(cancelTid));
      if (!field || !cancel) return false;
      const component = native(field);
      const value = component?.getRawValue?.();
      const path = typeof value === 'string'
        ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
      const seen = filesOverlays(before.formEl, {expectedModal: dialog});
      need(sameFiles() && path === task.packagePath && (!publish || component.readOnly || component.disabled)
        && seen.menus.length === 0 && seen.blockingMasks.length === 0
        && (dialog ? seen.dialogs.length === 1 && seen.dialogs[0] === dialog
          && dialog.contains(field) && dialog.contains(cancel) : publish && seen.dialogs.length === 0)
        && control(dialog ?? document, cancelTid) === cancel && !native(cancel)?.isDisabled?.(),
      'The exact service form and its cancel control are unverified');
      cancelledDialog = dialog;
      cancel.click();
      output = {service_cancelled: request.service};
      return true;
    },
    verified: after => output && (!service || !one(exact(formTid)) && !one(exact(fieldTid)) && !one(exact(cancelTid)))
      && JSON.stringify(after.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      === JSON.stringify(before.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      && (request.name !== undefined || JSON.stringify(after.entries.filter(entry => entry.selected).map(entry => entry.path))
        === JSON.stringify(before.entries.filter(entry => entry.selected).map(entry => entry.path))),
    result: () => output,
  };
}

export function storageBrowseColumn(ui, before, request) {
  const {need, native, inside, visible, filesOverlays} = ui;
  const slots = ['checked', 'name', 'type', 'size', 'modified', 'read_only', 'path', 'delete'];
  const slot = slots.indexOf(request.column);
  need(slot >= 0 && typeof request.visible === 'boolean', 'Choose one Files column and its visibility');
  const current = before.headers.some(item => item.column === request.column);
  if (current === request.visible) return {};
  need(request.visible || before.headers.length > 1, 'The last visible Files column must remain available');
  const anchor = before.headers.find(item => item.column === 'name' && item.column !== request.column)
    ?? before.headers.find(item => item.column !== request.column && item.column !== 'delete');
  const header = native(inside(before.formEl, before.filesTid + ';pnlFileStorage;headercontainer'));
  const column = native(anchor?.element);
  need(column && typeof header?.showMenuBy === 'function' && typeof header?.getMenu === 'function',
    'The Files column menu is unavailable');
  const expected = new Set(before.headers.map(item => item.column));
  if (request.visible) expected.add(request.column);
  else expected.delete(request.column);
  return {
    perform() {
      const menuTid = anchor.element.getAttribute('data-tid') + ';mn';
      header.showMenuBy(null, anchor.element, column);
      const menu = header.getMenu();
      const element = menu?.el?.dom;
      const submenuTid = menuTid + ';columnItem';
      let submenu;
      try {
        const overlays = filesOverlays(before.formEl);
        need(element?.getAttribute('data-tid') === menuTid && native(element) === menu
          && overlays.menus.length === 1 && overlays.menus[0] === element
          && overlays.dialogs.length === 0 && overlays.blockingMasks.length === 0,
        'The exact Files header menu could not be verified');
        const launcher = ui.control(element, submenuTid);
        submenu = native(launcher).menu;
        need(typeof submenu?.showBy === 'function', 'The Columns submenu is unverified');
        submenu.showBy(launcher);
        const subElement = submenu.el?.dom;
        const state = filesOverlays(before.formEl);
        need(subElement?.getAttribute('data-tid') === submenuTid + ';mn' && native(subElement) === submenu
          && visible(subElement) && state.menus.length === 2 && state.menus.includes(subElement)
          && state.menus.includes(element) && state.dialogs.length === 0 && state.blockingMasks.length === 0
          && before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller
          && before.controller.FController === before.form,
        'The Columns submenu or its Files tab changed');
        const itemTid = submenuTid + ';mn;mn.ch' + (slot === 0 ? '' : '-' + slot);
        const itemEl = ui.control(subElement, itemTid);
        const check = native(itemEl);
        need(check.$className === 'Ext.menu.CheckItem' && check.checked === current
          && itemEl.classList.contains('x-menu-item-checked') === current && !check.isDisabled?.()
          && typeof check.setChecked === 'function', 'The column menu check differs from its visible header');
        check.setChecked(request.visible);
        need(check.checked === request.visible, 'The column check did not change');
      } finally {
        const subElement = submenu?.el?.dom;
        try {
          if (visible(subElement) && native(subElement) === submenu) submenu.hide();
        } finally {
          if (visible(element) && native(element) === menu) menu.hide();
        }
      }
    },
    verified: after => after.headers.length === expected.size && after.headers.every(item => expected.has(item.column))
      && JSON.stringify(after.entries.map(entry => entry.path)) === JSON.stringify(before.entries.map(entry => entry.path)),
  };
}

export function storageBrowseShare(ui, before, request, task) {
  const {need, one, exact, native, control, all, visible, filesOverlays} = ui;
  const navigationTid = before.prefix + ';NavigationBar';
  const navigation = one(exact(navigationTid));
  const tid = navigationTid + ';share';
  const button = control(navigation, tid);
  let share;
  return {
    perform() {
      button.click();
      const menu = one(exact(tid + ';mn'));
      const component = native(menu);
      const overlay = filesOverlays(before.formEl);
      need(component?.$className === 'Ext.menu.Menu' && overlay.menus.length === 1 && overlay.menus[0] === menu
        && overlay.dialogs.length === 0 && overlay.blockingMasks.length === 0, 'The Files Share popup is unverified');
      try {
        const getField = suffix => {
          const field = one(all('[data-tid]', menu).filter(el => el.getAttribute('data-tid').endsWith(';ShareForm;' + suffix)));
          if (!field) return null;
          const value = native(field)?.getValue?.();
          need(typeof value === 'string' && value.length <= 2048 && value === value.trim(), 'The Share link is unavailable');
          const url = new URL(value, task.origin + task.pathname);
          const route = '#files/';
          need(url.origin === task.origin && url.pathname === task.pathname && !url.search && !url.username && !url.password
            && (url.hash === '#files' || url.hash.startsWith(route)), 'The Share link is outside the prepared Files page');
          const encodedPath = url.hash.slice(route.length).replace(/\/$/, '');
          const parts = encodedPath ? encodedPath.split('/').map(decodeURIComponent) : [];
          if (suffix === 'txtRelativeUrl' && parts[0] === '.') parts[0] = task.account;
          need(parts.every(part => part && part !== '.' && part !== '..' && !/[\\/?=&\x00-\x1f\x7f]/.test(part)),
            'The Share link contains an invalid Files path');
          const path = '/' + parts.join('/');
          need(path === before.directory && (path === '/' || before.allowed(path)),
            'The Share link does not match the current Files directory');
          return value;
        };
        const absolute = getField('txtAbsoluteUrl');
        const relative = getField('txtRelativeUrl');
        need(/^https?:\/\//.test(absolute ?? '') && (before.directory === '/' ? relative === null : !!relative),
          'The Share form does not match the current Files location');
        share = {absolute, relative};
      } finally {
        if (visible(menu) && native(menu) === component) component.hide();
      }
    },
    verified: after => share && after.form === before.form && after.directory === before.directory,
    result: () => ({share}),
  };
}
