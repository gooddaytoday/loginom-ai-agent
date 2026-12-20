export function storageBrowseMenu(ui, before, request, task) {
  const {need, one, exact, inside, native, control, visible, classifyOverlays, text} = ui;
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
  let output;
  return {
    perform() {
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2,
        clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2}));
      const overlay = classifyOverlays();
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
        const publish = request.service === 'publish';
        const tid = publish ? 'mn;btnPublish' : 'mn;btnAddSchedulerJob';
        const item = control(menu, tid);
        need(!native(item)?.isDisabled?.() && (!publish || !inside(menu, 'mn;btnShowInPublished')),
          'The requested service entry is unavailable');
        item.click();
        const fieldTid = publish ? before.prefix + ';PublishedPackagesAddForm;cbxPackage'
          : 'MF;ModalWindow_JobEditor;JobEditor;cbxPackageFileName';
        const cancelTid = publish ? before.prefix + ';PublishedPackagesAddForm;btnClose' : 'MF;ModalWindow_JobEditor;btnCancel';
        const field = one(exact(fieldTid));
        const cancel = one(exact(cancelTid));
        const component = native(field);
        const value = component?.getRawValue?.();
        const path = typeof value === 'string'
          ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
        const dialog = field?.closest('.x-window,.bg-dialog,[role="dialog"]');
        const seen = classifyOverlays({expectedModal: dialog});
        need(sameFiles() && path === task.packagePath && cancel && (!publish || component.readOnly || component.disabled)
          && seen.menus.length === 0 && seen.blockingMasks.length === 0
          && (dialog ? seen.dialogs.length === 1 && dialog.contains(cancel) && seen.foreignDialogs.length === 0
            : publish && seen.dialogs.length === 0)
          && control(dialog ?? document, cancelTid) === cancel && !native(cancel)?.isDisabled?.(),
        'The exact service form and its cancel control are unverified');
        cancel.click();
        output = {service_cancelled: request.service};
      } finally {
        if (visible(menu) && native(menu) === component) component.hide();
      }
    },
    verified: after => output && JSON.stringify(after.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      === JSON.stringify(before.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      && (request.name !== undefined || JSON.stringify(after.entries.filter(entry => entry.selected).map(entry => entry.path))
        === JSON.stringify(before.entries.filter(entry => entry.selected).map(entry => entry.path))),
    result: () => output,
  };
}

export function storageBrowseColumn(ui, before, request) {
  const {need, native, inside, visible, classifyOverlays} = ui;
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
      const overlays = classifyOverlays();
      need(element?.getAttribute('data-tid') === menuTid && native(element) === menu
        && overlays.menus.length === 1 && overlays.menus[0] === element
        && overlays.dialogs.length === 0 && overlays.blockingMasks.length === 0,
      'The exact Files header menu could not be verified');
      try {
        const submenuTid = menuTid + ';columnItem';
        const launcher = ui.control(element, submenuTid);
        const submenu = native(launcher).menu;
        const subElement = submenu?.el?.dom;
        need(subElement?.getAttribute('data-tid') === submenuTid + ';mn' && native(subElement) === submenu
          && typeof submenu.showBy === 'function', 'The Columns submenu is unverified');
        submenu.showBy(launcher);
        const state = classifyOverlays();
        need(visible(subElement) && state.menus.length === 2 && state.menus.includes(subElement)
          && state.menus.includes(element) && state.dialogs.length === 0 && state.blockingMasks.length === 0
          && before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller,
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
        if (visible(element) && native(element) === menu) menu.hide();
      }
    },
    verified: after => after.headers.length === expected.size && after.headers.every(item => expected.has(item.column))
      && JSON.stringify(after.entries.map(entry => entry.path)) === JSON.stringify(before.entries.map(entry => entry.path)),
  };
}

export function storageBrowseShare(ui, before, request, task) {
  const {need, one, exact, native, control, all, visible, classifyOverlays} = ui;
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
      const overlay = classifyOverlays();
      need(component?.$className === 'Ext.menu.Menu' && overlay.menus.length === 1 && overlay.menus[0] === menu
        && overlay.dialogs.length === 0 && overlay.blockingMasks.length === 0, 'The Files Share popup is unverified');
      try {
        const getField = suffix => {
          const field = one(all('[data-tid]', menu).filter(el => el.getAttribute('data-tid').endsWith(';ShareForm;' + suffix)));
          if (!field) return null;
          const value = native(field)?.getValue?.();
          need(typeof value === 'string' && value.length <= 2048 && value === value.trim(), 'The Share link is unavailable');
          const url = new URL(value, task.origin + task.pathname);
          const fragment = decodeURIComponent(url.hash);
          need(url.origin === task.origin && url.pathname === task.pathname && !url.search && !url.username && !url.password
            && fragment && !/[?=&\x00-\x1f\x7f]/.test(fragment), 'The Share link is outside the prepared Studio page');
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
